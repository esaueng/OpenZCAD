import type {
  ArtifactId,
  DerivedBodyRepresentation,
  ProjectDocument,
  ProjectId
} from '@openzcad/shared';
import type { ProjectThumbnailRecord } from './localProjectStore';
import { thumbnailRecordDescribes } from './projectShelf';
import { thumbnailHasBakedGround } from './thumbnailGround';

/**
 * How long input and regeneration must stay quiet before the card is drawn.
 * Every pointer, key and wheel event restarts it, so it waits out a gesture
 * in progress; shorter means the account copy (and another tab's shelf) catches
 * up sooner, and a leave more often finds the card already written.
 */
const DEFAULT_IDLE_MS = 2000;

export interface StagedThumbnail {
  projectId: ProjectId;
  version: number;
  updatedAt: string;
  /** The bodies geometry reported ready for `version`, unconsumed only. */
  bodies: DerivedBodyRepresentation[];
  sketchDocument?: ProjectDocument;
}

export interface CapturedThumbnail {
  projectId: ProjectId;
  version: number;
  updatedAt: string;
  source: string | null;
  /** Present when the record this capture settled on was already published. */
  artifactId?: ArtifactId;
}

export interface ThumbnailCaptureHost {
  /**
   * Draws the card synchronously from geometry already in memory. Synchronous
   * on purpose: a leave-time flush has to finish before the shelf reads the
   * store, and nothing asynchronous may sit between "the user left" and "the
   * record exists" or the card is a placeholder until the next visit.
   */
  render(
    bodies: DerivedBodyRepresentation[],
    sketchDocument?: ProjectDocument
  ): string | null;
  /**
   * Optional work off the main thread before an idle capture draws, such as
   * preparing dense meshes in a worker. A leave-time flush skips it and draws
   * at once, and stops an idle capture's wait for it. Must not reject.
   */
  prepare?(bodies: DerivedBodyRepresentation[]): Promise<void>;
  load(projectId: string): Promise<ProjectThumbnailRecord | null>;
  save(
    projectId: string,
    thumbnail: { source: string | null; version: number; updatedAt: string }
  ): Promise<void>;
  /**
   * Serialises renders. Browsers keep WebGL contexts alive for a while after
   * disposal, so two cards drawn back to back can evict the live viewport.
   * Only synchronous render work may go through it: a network call in the
   * queue stalls every capture behind it, including the one a recovery copy
   * waits on.
   */
  queue<T>(work: () => T): Promise<T>;
}

export interface ThumbnailCapture {
  /** Defer background rendering until the user has stopped interacting. */
  activity(): void;
  /** Exact work takes priority over background card rendering. */
  setBusy(busy: boolean): void;
  /**
   * Records what the workspace currently shows and arms the idle timer. The
   * routine path: a part left alone for a few seconds gets its card without
   * anyone leaving.
   */
  stage(input: StagedThumbnail, host: ThumbnailCaptureHost): void;
  /**
   * Captures whatever is staged and unwritten, now. Called on every path that
   * leaves the document; resolves once the record is on disk, so a shelf that
   * loads next reads the card. Never rejects.
   */
  flush(): Promise<void>;
  /** Forgets the staged entry so a later flush cannot write it back. */
  discard(): void;
  subscribe(listener: (captured: CapturedThumbnail) => void): () => void;
}

/**
 * The one place a card preview is captured from an open document.
 *
 * Before this existed the only capture was an idle timer inside the
 * workspace, and a project opened, modelled and left within four seconds of
 * its last edit never got a card at all. Worse, the empty workspace had
 * already recorded "no geometry" for its first version, and because the
 * shelf never renders — it must stay reachable for a part whose source is too
 * large to load — nothing could ever replace that record until the project
 * was reopened and left idle. Keeping the staged state here, outside React,
 * lets the leave paths in App flush it regardless of which components are
 * mounted at the time (the sync agent unmounts during every rebuild).
 *
 * Records are keyed by document version. A capture writes only the version it
 * was staged with, so a late write after the document moved on is harmless,
 * and a version already on disk is never rendered twice.
 */
export function createThumbnailCapture(
  options: { idleMs?: number } = {}
): ThumbnailCapture {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  let staged: { entry: StagedThumbnail; host: ThumbnailCaptureHost } | null =
    null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<void> | null = null;
  let flushing: Promise<void> | null = null;
  let lastActivityAt = -Infinity;
  let busy = false;
  let forceCapture = false;
  /** Ends an idle capture's wait for `host.prepare`, for a leave. */
  let stopPreparing: (() => void) | null = null;
  const written = new Map<string, number>();
  const listeners = new Set<(captured: CapturedThumbnail) => void>();

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function isWritten(entry: StagedThumbnail): boolean {
    return written.get(entry.projectId) === entry.version;
  }

  function armIdle(delay = idleMs) {
    if (timer !== null || busy || !staged || isWritten(staged.entry)) return;
    timer = setTimeout(() => {
      timer = null;
      const remaining = idleMs - (Date.now() - lastActivityAt);
      if (remaining > 0) armIdle(remaining);
      else void run();
    }, delay);
  }

  function notify(captured: CapturedThumbnail) {
    for (const listener of listeners) {
      listener(captured);
    }
  }

  async function captureOnce(
    entry: StagedThumbnail,
    host: ThumbnailCaptureHost
  ): Promise<void> {
    const cached = await host.load(entry.projectId).catch(() => null);
    if (staged?.entry !== entry) return;
    const matching =
      cached &&
      thumbnailRecordDescribes(cached, { documentVersion: entry.version })
        ? cached
        : null;
    if (
      matching &&
      // Redrawn once, on this device alone: the account's own picture is
      // replaced with the next edit, as it always was.
      (matching.artifactId || !thumbnailHasBakedGround(matching.source)) &&
      // Cards saved before sketch previews treated a sketch-only model as empty.
      (matching.source !== null ||
        !entry.sketchDocument?.sketchOrder.length ||
        !Object.values(entry.sketchDocument.nodes).some(
          (node) => node.kind === 'sketch' && node.objectIds.length > 0
        ))
    ) {
      // Another tab, or an earlier idle capture, already drew this version.
      written.set(entry.projectId, entry.version);
      notify({
        projectId: entry.projectId,
        version: entry.version,
        updatedAt: entry.updatedAt,
        source: matching.source,
        ...(matching.artifactId ? { artifactId: matching.artifactId } : {})
      });
      return;
    }
    if (!forceCapture && host.prepare) {
      // A leave never waits on a worker: flush() ends the wait and the card
      // is drawn at once from whatever is prepared by then.
      const prepare = host.prepare;
      await new Promise<void>((resolve) => {
        stopPreparing = resolve;
        prepare(entry.bodies).then(resolve, resolve);
      });
      stopPreparing = null;
      if (staged?.entry !== entry) return;
    }
    let source: string | null;
    try {
      const result = await host.queue(() => {
        // Loading storage or waiting on the render queue can outlive this
        // version or receive new input. Check again before synchronous GL.
        if (
          staged?.entry !== entry ||
          (!forceCapture && (busy || Date.now() - lastActivityAt < idleMs))
        )
          return { rendered: false as const };
        return {
          rendered: true as const,
          source: host.render(entry.bodies, entry.sketchDocument)
        };
      });
      if (!result.rendered) return;
      source = result.source;
    } catch {
      // No context, or a driver that refused: keep whatever record exists
      // rather than recording "no geometry" for a part that has some. Left
      // unwritten so the next flush tries once more.
      return;
    }
    try {
      if (source !== null || !matching) {
        await host.save(entry.projectId, {
          source,
          version: entry.version,
          updatedAt: entry.updatedAt
        });
      }
    } catch {
      return;
    }
    written.set(entry.projectId, entry.version);
    notify({
      projectId: entry.projectId,
      version: entry.version,
      updatedAt: entry.updatedAt,
      source
    });
  }

  function run(): Promise<void> {
    if (inflight) {
      return inflight;
    }
    inflight = (async () => {
      // A stage() that lands while a capture is in flight leaves a newer
      // version pending; loop until the staged entry is the one written, and
      // stop after one attempt at any entry that failed so a dead render
      // cannot spin.
      for (;;) {
        const current = staged;
        if (!current || isWritten(current.entry)) {
          return;
        }
        await captureOnce(current.entry, current.host);
        if (staged === current) {
          return;
        }
      }
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    activity() {
      lastActivityAt = Date.now();
      // Keep one timer; motion/typing updates only the deadline, not a timer
      // allocation on every event. The timer rechecks the deadline when due.
      armIdle();
    },
    setBusy(next) {
      if (busy === next) return;
      busy = next;
      clearTimer();
      if (!busy) {
        lastActivityAt = Date.now();
        armIdle();
      }
    },
    stage(entry, host) {
      staged = { entry, host };
      lastActivityAt = Date.now();
      clearTimer();
      if (isWritten(entry)) {
        return;
      }
      armIdle();
    },
    flush() {
      clearTimer();
      if (flushing) return flushing;
      forceCapture = true;
      stopPreparing?.();
      const pending = inflight;
      flushing = (async () => {
        // An idle attempt may already have decided to skip its render before
        // this flush arrives. Wait for it, then try any unwritten entry once
        // with forceCapture still set. Concurrent flushes share this attempt.
        if (pending) await pending;
        await run();
      })().finally(() => {
        forceCapture = false;
        flushing = null;
      });
      return flushing;
    },
    discard() {
      clearTimer();
      staged = null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
