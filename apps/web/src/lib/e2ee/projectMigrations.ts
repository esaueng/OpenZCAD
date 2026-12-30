/**
 * This page's runs of the migration engine (ADR-024 Phase 7, slice 7-2):
 * Settings › Encryption › "Encrypt existing projects" drives it, and the
 * shelf reads which projects are being encrypted (`migrationStatus.ts`).
 *
 * - **One tab at a time.** A run holds the Web Lock
 *   `openzcad-e2ee-migration:<user>`; another tab that asks while it is
 *   held is told so and does nothing.
 * - **Oldest first**, one project after another; a project that fails is
 *   reported and the run moves on to the next.
 * - **Pause** stops after the step in flight; the staging stays locked and
 *   resumes from its journal (`projectMigrationEngine.ts`), in this tab or
 *   after a reload: the lease is kept in this browser's storage, so a
 *   reloaded page resumes at once instead of waiting for it to lapse.
 * - **Shared projects** (slice 7-4): a project whose members are not all
 *   ready waits (phase `members`, with the list) and the run moves on;
 *   running again checks once more. After a shared project's cutover, the
 *   page offers encrypted links and invitations in place of the plaintext
 *   ones it revoked (`reissueLinks`, `reinvite`).
 * - **Unfinished switches.** Just before the cutover is asked for, this
 *   device pins the project as encrypted and records that the cutover's
 *   outcome is unknown (`beginEncryptCutover`). Both stay whatever the
 *   answer, so a project whose cutover failed, even once its staging is
 *   cancelled, stays held as encrypted here and its row says the switch
 *   did not finish on this device (`unresolved`): retrying finishes it,
 *   and only the owner's confirmed "Treat as not encrypted on this device"
 *   (`treatAsNotEncrypted`) drops the pin. The record is cleared only when
 *   this device's own cutover call answers success in the same run; a
 *   status that says the migration is cut over, purging or done does not
 *   clear it (`finishEncryptCutover` says why nothing else can).
 */
import type { ProjectSummary } from '@openzcad/shared';
import {
  beginEncryptCutover,
  encryptCutoverUnresolved,
  finishEncryptCutover,
  noteEncryptCutoverFound,
  subscribeEncryptedPins,
  treatProjectAsNotEncrypted,
  type OwnerConfirmation
} from '../api';
import { desktopFetch } from '../desktopBridge';
import { migrationRun } from '../projectWriteGate';
import { flushProjectEdits, setMigratingProjects } from '../migrationStatus';
import type { InvitationContext } from './invitations';
import { getKeySessionRevision } from './keySession';
import {
  parseApprovalReceipt,
  reinviteToEncryptedProject,
  reissuePlaintextShareLinks,
  type MigrationApprovalReceipts,
  type MigrationMemberApproval
} from './migrationMembers';
import {
  createMigrationPlaintextSource,
  type MigrationPlaintextSource
} from './migrationPlaintextSource';
import {
  MigrationPausedError,
  createProjectMigrationEngine,
  plaintextCommentCount,
  migratableProjects,
  ownedProject,
  migrationErrorOf,
  type MigrationAttempt,
  type MigrationLeaseStore,
  type MigrationProgress,
  type MigrationStagingClients,
  type ProjectMigrationEngine
} from './projectMigrationEngine';
import {
  createProjectMigrationsApi,
  type ProjectMigrationsApi
} from './projectMigrationsApi';
import type { CreatedShareLink, ShareLinksContext } from './shareLinks';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface MigrationRunState {
  /** A run is working (or pausing) in this tab. */
  readonly running: boolean;
  /** Pause was asked for; the step in flight finishes first. */
  readonly pausing: boolean;
  /** Another tab of this browser holds the run. */
  readonly otherTab: boolean;
  /** The account's plaintext projects and what happened to each here. */
  readonly projects: readonly MigrationProgress[];
  /** Listing the projects failed. */
  readonly error: string | null;
}

/** Minimal Web Locks, as `navigator.locks` offers them. */
export interface MigrationLocks {
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<T>
  ): Promise<T>;
}

export interface MigrationControllerDeps {
  readonly userId: string;
  readonly fetcher?: Fetch;
  readonly migrations?: ProjectMigrationsApi;
  readonly plaintext?: MigrationPlaintextSource;
  /** This device and the clients a staging writes through. */
  openStaging(): Promise<{
    deviceId: string;
    open: (fetcher: Fetch) => MigrationStagingClients;
  }>;
  readonly locks?: MigrationLocks | null;
  readonly leases?: MigrationLeaseStore;
  readonly approvalReceipts?: MigrationApprovalReceipts;
  readonly renewEveryMs?: number;
  /**
   * Slice 7-4: the page's share links and invitations of encrypted
   * projects, with which a migrated project's revoked plaintext links and
   * invitations are reissued.
   */
  readonly followUps?: {
    shareLinks(): Promise<ShareLinksContext>;
    invitations(): Promise<InvitationContext>;
  };
  /** Builds the engine to drive instead of the page's own (tests). */
  createEngine?(
    onProgress: (progress: MigrationProgress) => void
  ): ProjectMigrationEngine;
}

export interface MigrationController {
  getState(): MigrationRunState;
  subscribe(listener: () => void): () => void;
  /** Lists the account's plaintext projects. */
  refresh(): Promise<void>;
  /** Encrypts every listed project, or only `projectIds`, oldest first. */
  run(
    projectIds?: readonly string[],
    signal?: AbortSignal,
    /** Automatic starts leave stops from this page's own runs to the user. */
    options?: { readonly resumeStopped?: boolean }
  ): Promise<void>;
  pause(): void;
  /**
   * Slice 7-4: the owner's approval of a shared project's members as shown
   * (contact code and signed role of each), for the migration attempt that
   * showed them (`MigrationProgress.attempt`), which the next run of that
   * project adds back exactly; a changed roster asks again, and so does
   * any other attempt (one another tab started, cancelled or restarted).
   */
  approveMembers(
    projectId: string,
    approval: readonly MigrationMemberApproval[],
    attempt: MigrationAttempt | undefined
  ): void;
  /**
   * L08 (plan decision 5): the owner confirms that encrypting the project
   * deletes `count` plaintext comments, as the row showed. It holds in this
   * page until the project is encrypted or cancelled; a project that has
   * gained comments since asks again.
   */
  approveCommentDeletion(projectId: string, count: number): void;
  /**
   * Drops a project's staging and unlocks its plaintext, and forgets any
   * approval of its members not yet spent: a new staging asks again. A
   * project whose cutover was asked for stays held as encrypted on this
   * device (`unresolved`) until it is retried or reset.
   */
  cancel(projectId: string): Promise<void>;
  /**
   * The owner's confirmed "Treat as not encrypted on this device" for a
   * project whose switch did not finish here: drops its pin and record.
   * Whether it did: false, with nothing changed, when the reset could not
   * be saved on this device (browser storage full or blocked) or a run is
   * still going.
   */
  treatAsNotEncrypted(
    projectId: string,
    confirmation: OwnerConfirmation
  ): boolean;
  /**
   * Slice 7-4 (decision M8): new encrypted links, of the same modes, for
   * the plaintext links a migrated project's cutover revoked.
   */
  reissueLinks(projectId: string): Promise<CreatedShareLink[]>;
  /**
   * Slice 7-4: encrypted invitations, with the same roles, to the people
   * whose plaintext invitations the cutover revoked.
   */
  reinvite(projectId: string): Promise<{
    invited: string[];
    failed: { email: string; error: unknown }[];
  }>;
}

/** Leases kept in this browser's storage, per account and project. */
/**
 * Slice 7-4: this browser's record of the owner's approval of each
 * staging's members, by account and project, in local storage (the server
 * never supplies it). One that cannot be read or written is absent: the
 * owner is asked again.
 */
export function localStorageApprovalReceipts(
  userId: string
): MigrationApprovalReceipts {
  const key = (projectId: string) =>
    `openzcad-e2ee-migration-approval:${userId}:${projectId}`;
  return {
    get(projectId) {
      try {
        const stored = globalThis.localStorage?.getItem(key(projectId));
        return stored
          ? parseApprovalReceipt(JSON.parse(stored), projectId)
          : null;
      } catch {
        return null;
      }
    },
    set(receipt) {
      try {
        globalThis.localStorage?.setItem(
          key(receipt.projectId),
          JSON.stringify(receipt)
        );
      } catch {
        // The owner is then asked again after a reload.
      }
    },
    delete(projectId) {
      try {
        globalThis.localStorage?.removeItem(key(projectId));
      } catch {
        // Nothing to forget.
      }
    }
  };
}

export function localStorageLeases(userId: string): MigrationLeaseStore {
  const key = (projectId: string) =>
    `openzcad-e2ee-migration-lease:${userId}:${projectId}`;
  return {
    get(projectId) {
      try {
        return globalThis.localStorage?.getItem(key(projectId)) ?? null;
      } catch {
        return null;
      }
    },
    set(projectId, leaseId) {
      try {
        globalThis.localStorage?.setItem(key(projectId), leaseId);
      } catch {
        // The lease then lapses before a reloaded page resumes.
      }
    },
    delete(projectId) {
      try {
        globalThis.localStorage?.removeItem(key(projectId));
      } catch {
        // Nothing to forget.
      }
    }
  };
}

const ACTIVE = new Set([
  'starting',
  'readding',
  'revisions',
  'head',
  'details',
  'checking',
  'cutover',
  'purging'
]);

/**
 * Read-only in the editor: being encrypted, or paused or stopped while the
 * Worker holds its plaintext locked, or cut over with its purge unfinished.
 * Edits made meanwhile would be refused by the account and missing from
 * the encrypted copy that replaces it.
 */
function lockedForEditing(progress: MigrationProgress): boolean {
  return (
    progress.phase !== 'done' &&
    (ACTIVE.has(progress.phase) ||
      progress.plaintextLocked === true ||
      progress.cutOver === true)
  );
}

/**
 * Encrypted projects one refresh asks about, and how many at once, when
 * this page has no record of them (judgment: a shelf of hundreds settles
 * over a few refreshes without a burst of requests).
 */
const DISCOVERY_CAP = 24;
const DISCOVERY_CONCURRENCY = 4;

function waiting(project: ProjectSummary): MigrationProgress {
  return {
    projectId: project.projectId,
    name: project.name,
    phase: 'waiting',
    revisionsDone: 0,
    revisionsTotal: project.revisionCount,
    bytesDone: 0,
    bytesTotal: 0
  };
}

/**
 * The row with whether this device asked for its cutover and has not seen
 * it complete, whatever its phase.
 */
function withPin(progress: MigrationProgress): MigrationProgress {
  // Also once done: a status that says so does not resolve it here.
  const unresolved = encryptCutoverUnresolved(progress.projectId);
  if (unresolved === (progress.unresolved === true)) return progress;
  if (unresolved) return { ...progress, unresolved: true };
  const { unresolved: _resolved, ...rest } = progress;
  return rest;
}

export function createMigrationController(
  deps: MigrationControllerDeps
): MigrationController {
  // This run is what resolves an unfinished switch, so its own requests
  // pass the project write gate (`projectWriteGate.ts`): only those for
  // the project it is encrypting or cancelling now, to that project's
  // encrypted routes.
  const run = migrationRun('encrypt');
  const fetcher = deps.fetcher ?? run.fetch(desktopFetch);
  const migrations = deps.migrations ?? createProjectMigrationsApi(fetcher);
  const plaintext = deps.plaintext ?? createMigrationPlaintextSource(fetcher);
  const locks =
    deps.locks === undefined
      ? ((globalThis.navigator as { locks?: MigrationLocks } | undefined)
          ?.locks ?? null)
      : deps.locks;
  const leases = deps.leases ?? localStorageLeases(deps.userId);
  const approvalReceipts =
    deps.approvalReceipts ?? localStorageApprovalReceipts(deps.userId);
  const listeners = new Set<() => void>();
  let summaries: ProjectSummary[] = [];
  let state: MigrationRunState = {
    running: false,
    pausing: false,
    otherTab: false,
    projects: [],
    error: null
  };
  let pause: AbortController | null = null;
  let engine: ProjectMigrationEngine | null = null;

  function set(change: Partial<MigrationRunState>) {
    state = {
      ...state,
      ...change,
      ...(change.projects ? { projects: change.projects.map(withPin) } : {})
    };
    setMigratingProjects(
      state.projects
        .filter((progress) => ACTIVE.has(progress.phase))
        .map((progress) => progress.projectId),
      state.projects
        .filter(lockedForEditing)
        .map((progress) => progress.projectId)
    );
    for (const listener of listeners) listener();
  }

  /**
   * Projects this page's runs reported on (its engine, a run that failed
   * before the engine started, a cancel), as opposed to rows a refresh
   * only listed.
   */
  const driven = new Set<string>();
  /**
   * The owner's approval of each shared project's members, as shown, and
   * the attempt it was given for, until a run spends it (records it for
   * the staging it went ahead with, or drops that staging), finds the
   * attempt changed (another tab started, cancelled or restarted it while
   * this one waited for the lock) or the owner cancels here: it never
   * carries over to a staging begun afterwards.
   */
  const approvals = new Map<
    string,
    {
      readonly members: readonly MigrationMemberApproval[];
      readonly attempt: MigrationAttempt | undefined;
    }
  >();
  /** L08: comments the owner confirmed encrypting deletes, by project. */
  const commentDeletions = new Map<string, number>();

  /**
   * A sequence bumped on every {@link update}, and its value when each
   * project's row last changed: a refresh that began before a row changed
   * answers with what it found then, which must not overwrite the newer
   * row (a slow status that still said "staging" turning a run's later
   * cut-over stop back into "paused").
   */
  let updates = 0;
  const updatedAt = new Map<string, number>();

  function update(progress: MigrationProgress) {
    driven.add(progress.projectId);
    updatedAt.set(progress.projectId, ++updates);
    const projects = state.projects.some(
      (p) => p.projectId === progress.projectId
    )
      ? state.projects.map((p) =>
          p.projectId === progress.projectId ? progress : p
        )
      : [...state.projects, progress];
    set({ projects });
  }

  async function engineFor(): Promise<ProjectMigrationEngine> {
    if (engine) return engine;
    if (deps.createEngine) return (engine = deps.createEngine(update));
    // The device is known before the first start names it.
    const opened = await deps.openStaging();
    engine = createProjectMigrationEngine({
      deviceId: opened.deviceId,
      fetcher,
      migrations,
      plaintext,
      loadSource: async (checksum) =>
        (await import('../localProjectStore')).loadSourceBlob(checksum),
      leases,
      approvalReceipts,
      createStaging: (leased) => opened.open(leased),
      flushProject: flushProjectEdits,
      // The pin must outlive this page and any lost answer: save it, with
      // the cutover's outcome unknown, before asking for the cutover, and
      // keep both whatever the answer, since a failed answer does not
      // prove the cutover did not happen.
      beforeCutover: beginEncryptCutover,
      // Only this run's own cutover answer resolves the switch; a resume
      // that finds it cut over only pins it.
      onCutover: finishEncryptCutover,
      onCutoverFound: noteEncryptCutoverFound,
      onProgress: update,
      commentCount: (projectId) => plaintextCommentCount(fetcher, projectId),
      ...(deps.renewEveryMs ? { renewEveryMs: deps.renewEveryMs } : {})
    });
    return engine;
  }

  /**
   * Format-2 projects whose migration is known to be finished, or absent,
   * or not this account's to ask about: no later refresh asks again.
   */
  const settled = new Set<string>();

  /**
   * What this page's own runs know of a project's migration: a row its
   * runs reported, unless it only waits. A row a refresh listed (waiting,
   * a staging found paused, a cutover found unfinished) is no record: what
   * happens to that project happens elsewhere (#924 review).
   */
  function recordOf(
    known: ReadonlyMap<string, MigrationProgress>,
    projectId: string
  ): MigrationProgress | undefined {
    const progress = known.get(projectId);
    return progress && driven.has(projectId) && progress.phase !== 'waiting'
      ? progress
      : undefined;
  }

  /**
   * Whether a project's migration is cut over with its purge unfinished;
   * null when that could not be found out for one this page's runs have no
   * record of (asked again on the next refresh).
   */
  async function cutOverUnpurged(
    projectId: string,
    record: MigrationProgress | undefined,
    listedRow: MigrationProgress | undefined
  ): Promise<boolean | null> {
    try {
      const { migration } = await migrations.status(projectId);
      const unfinished =
        migration?.state === 'cutover' || migration?.state === 'purging';
      if (!unfinished) settled.add(projectId);
      return unfinished;
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (record === undefined && (status === 404 || status === 403)) {
        // Someone else's project (a share), or gone: nothing to finish.
        settled.add(projectId);
        return false;
      }
      // Kept while it may be unfinished: a retry finds out.
      if ((record ?? listedRow)?.cutOver === true) return true;
      return record === undefined ? null : false;
    }
  }

  /**
   * Projects that left the plaintext listing (cut over, so no longer
   * format 1) while their migration is unfinished: the plaintext copy
   * stays until the purge completes, so they stay listed and a retry
   * resumes the purge instead of reading as encrypted. Those this page's
   * runs worked on are known. Any other encrypted project of the account
   * may be one a reloaded or crashed page, or another device, left cut
   * over, so those are asked about too, including one an earlier refresh
   * listed as waiting or found unfinished (it left the plaintext listing,
   * or is still unfinished, by another's hand): those first, then newest
   * first, {@link DISCOVERY_CONCURRENCY} at a time and at most
   * {@link DISCOVERY_CAP} per refresh, each until its answer settles.
   */
  async function unfinishedCutovers(
    listed: readonly ProjectSummary[],
    migratable: readonly ProjectSummary[],
    known: ReadonlyMap<string, MigrationProgress>
  ): Promise<ProjectSummary[]> {
    const plaintextIds = new Set(migratable.map((p) => p.projectId));
    // A switch this device has not seen finish is asked about first, as
    // one its runs worked on.
    const worked = listed.filter((project) => {
      const record = recordOf(known, project.projectId);
      return (
        !plaintextIds.has(project.projectId) &&
        ((record !== undefined && record.phase !== 'done') ||
          (project.storageFormat === 2 &&
            encryptCutoverUnresolved(project.projectId)))
      );
    });
    const unrecorded = listed
      .filter(
        (project) =>
          project.storageFormat === 2 &&
          ownedProject(project) &&
          (project.organization?.status ?? 'active') !== 'deleted' &&
          recordOf(known, project.projectId) === undefined &&
          !settled.has(project.projectId) &&
          !encryptCutoverUnresolved(project.projectId)
      )
      .sort(
        (a, b) =>
          Number(known.has(b.projectId)) - Number(known.has(a.projectId)) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.projectId.localeCompare(b.projectId)
      )
      .slice(0, DISCOVERY_CAP);
    const candidates = [...worked, ...unrecorded];
    const unfinished: (boolean | null)[] = [];
    let next = 0;
    await Promise.all(
      Array.from(
        { length: Math.min(DISCOVERY_CONCURRENCY, candidates.length) },
        async () => {
          while (next < candidates.length) {
            const index = next++;
            const { projectId } = candidates[index]!;
            unfinished[index] = await cutOverUnpurged(
              projectId,
              recordOf(known, projectId),
              known.get(projectId)
            );
          }
        }
      )
    );
    return candidates.filter((_project, index) => unfinished[index] === true);
  }

  /** Refreshes begun, and the latest one whose answer was applied. */
  let refreshesBegun = 0;
  let refreshApplied = 0;

  async function refresh() {
    const refreshId = ++refreshesBegun;
    const since = updates;
    /**
     * Whether this refresh's answer is still the newest one: an answer
     * from a refresh that began before one already applied is dropped.
     */
    const newest = () => {
      if (refreshId < refreshApplied) return false;
      refreshApplied = refreshId;
      return true;
    };
    /** A row this page's runs changed after this refresh began. */
    const changedSince = (projectId: string) =>
      (updatedAt.get(projectId) ?? 0) > since;
    try {
      const listed = await plaintext.listProjects();
      const migratable = migratableProjects(listed);
      const known = new Map(state.projects.map((p) => [p.projectId, p]));
      const finishing = await unfinishedCutovers(listed, migratable, known);
      // A staging this page does not know of (a reload, another device's
      // lapsed one) reads as paused: resuming carries on from its journal.
      const staged = new Set<string>();
      await Promise.all(
        migratable
          .filter((project) => !known.has(project.projectId))
          .map(async (project) => {
            try {
              const { migration } = await migrations.status(project.projectId);
              if (migration?.state === 'staging') staged.add(project.projectId);
            } catch {
              // Shown as not encrypted; a run finds out.
            }
          })
      );
      if (!newest()) return;
      // Unfinished purges first: their plaintext copies still remain.
      summaries = [...finishing, ...migratable];
      const inSummaries = new Set<string>(summaries.map((p) => p.projectId));
      // A switch this device never saw finish keeps its row whatever the
      // account says of it (encrypted and done, or not listed at all), so
      // the confirmed reset its refusals point to stays in Settings. One
      // the account reports finished reads as done: retrying cannot
      // resolve it, only the reset can.
      const unresolvedRows: MigrationProgress[] = [
        ...listed
          .filter(
            (project) =>
              !inSummaries.has(project.projectId) &&
              encryptCutoverUnresolved(project.projectId)
          )
          .map((project) => ({
            ...(known.get(project.projectId) ?? waiting(project)),
            phase: 'done' as const,
            cutOver: true
          })),
        ...state.projects.filter(
          (progress) =>
            !inSummaries.has(progress.projectId) &&
            !listed.some((p) => p.projectId === progress.projectId) &&
            encryptCutoverUnresolved(progress.projectId)
        )
      ];
      const kept = new Set(unresolvedRows.map((p) => p.projectId));
      const found: MigrationProgress[] = [
        ...finishing.map((project) => ({
          // One this page's runs have no record of stopped before its
          // purge finished (a reload, a crash, another device): it is
          // retried, as a stop this page saw is.
          ...(recordOf(known, project.projectId) ?? {
            ...waiting(project),
            phase: 'error' as const
          }),
          cutOver: true
        })),
        ...migratable.map(
          (project) =>
            known.get(project.projectId) ??
            (staged.has(project.projectId)
              ? {
                  ...waiting(project),
                  phase: 'paused' as const,
                  plaintextLocked: true
                }
              : waiting(project))
        ),
        // Slice 7-4: an encrypted project keeps its row while it still
        // offers encrypted links or invitations in place of revoked ones.
        ...unresolvedRows,
        ...state.projects.filter(
          (progress) =>
            progress.phase === 'done' &&
            !inSummaries.has(progress.projectId) &&
            !kept.has(progress.projectId) &&
            ((progress.revoked?.shareLinks.length ?? 0) > 0 ||
              (progress.revoked?.invitations.length ?? 0) > 0)
        )
      ];
      // A row a run changed while this refresh was out is newer than
      // what the refresh found: it stays as it is now, listed or not.
      const now = new Map(state.projects.map((p) => [p.projectId, p]));
      const projects = found.map((progress) =>
        changedSince(progress.projectId)
          ? (now.get(progress.projectId) ?? progress)
          : progress
      );
      for (const progress of state.projects) {
        if (
          changedSince(progress.projectId) &&
          !projects.some((p) => p.projectId === progress.projectId)
        ) {
          projects.push(progress);
        }
      }
      set({ error: null, projects });
    } catch (error) {
      if (newest()) set({ error: migrationErrorOf(error).message });
    }
  }

  async function work(
    projectIds?: readonly string[],
    external?: AbortSignal,
    options?: { readonly resumeStopped?: boolean }
  ) {
    if (external?.aborted) return;
    const stop = (pause = new AbortController());
    const signal = stop.signal;
    const abort = () => stop.abort();
    external?.addEventListener('abort', abort, { once: true });
    set({ running: true, pausing: false, otherTab: false });
    try {
      await refresh();
      const wanted = projectIds ? new Set(projectIds) : null;
      for (const project of summaries) {
        if (signal.aborted) break;
        if (wanted && !wanted.has(project.projectId)) continue;
        const progress = state.projects.find(
          (p) => p.projectId === project.projectId
        );
        if (progress?.phase === 'done') continue;
        // Recheck after the lock and refresh: a manual run may have stopped
        // since automatic discovery. Rows merely discovered after reload are
        // not driven here and still resume their staging or unfinished purge.
        if (
          options?.resumeStopped === false &&
          driven.has(project.projectId) &&
          (progress?.phase === 'paused' || progress?.phase === 'error')
        )
          continue;
        // A project that failed waits for its own retry (one waiting for
        // its members is checked again on every run).
        if (!wanted && progress?.phase === 'error') continue;
        const approval = approvals.get(project.projectId);
        // Spent once: recorded for the staging it went ahead with, or
        // dropped with it. A newer approval given meanwhile stays.
        const spent = () => {
          if (approvals.get(project.projectId) === approval) {
            approvals.delete(project.projectId);
          }
        };
        const commentDeletion = commentDeletions.get(project.projectId);
        try {
          await run.during(project.projectId, async () =>
            (await engineFor()).migrate(project, signal, {
              ...(approval
                ? {
                    approvedMembers: approval.members,
                    // Checked against the attempt as it stands now that
                    // this tab holds the lock: another attempt asks again.
                    ...(approval.attempt !== undefined
                      ? { approvedFor: approval.attempt }
                      : {}),
                    onApprovalSpent: spent
                  }
                : {}),
              ...(commentDeletion !== undefined
                ? { approvedCommentDeletion: commentDeletion }
                : {})
            })
          );
          spent();
          commentDeletions.delete(project.projectId);
        } catch (error) {
          if (error instanceof MigrationPausedError) break;
          // Reported on the project by the engine (an error, or members
          // not ready yet); or, before it ran:
          const reported = state.projects.find(
            (p) => p.projectId === project.projectId
          )?.phase;
          if (
            reported !== 'error' &&
            reported !== 'members' &&
            reported !== 'comments'
          ) {
            update({
              ...waiting(project),
              phase: 'error',
              error: migrationErrorOf(error)
            });
          }
        }
      }
    } finally {
      external?.removeEventListener('abort', abort);
      pause = null;
      set({ running: false, pausing: false });
    }
  }

  const followUps = deps.followUps ?? {
    shareLinks: async () =>
      (await (await import('./encryptedProjects')).encryptedShareLinks()).ctx,
    invitations: async () =>
      (await import('./encryptedProjects')).encryptedInvitations()
  };

  /** The project's revoked lists, after a change to one of them. */
  function setRevoked(
    projectId: string,
    change: Partial<NonNullable<MigrationProgress['revoked']>>
  ) {
    const progress = state.projects.find((p) => p.projectId === projectId);
    if (!progress?.revoked) return;
    update({ ...progress, revoked: { ...progress.revoked, ...change } });
  }

  // A reset or another tab's change re-reads every row's record.
  subscribeEncryptedPins(() => set({ projects: state.projects }));

  return {
    approveMembers(projectId, approval, attempt) {
      approvals.set(projectId, { members: [...approval], attempt });
    },
    approveCommentDeletion(projectId, count) {
      commentDeletions.set(projectId, count);
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    async run(projectIds, signal, options) {
      if (state.running || signal?.aborted) return;
      if (!locks) return work(projectIds, signal, options);
      await locks.request(
        `openzcad-e2ee-migration:${deps.userId}`,
        { ifAvailable: true },
        async (lock) => {
          if (signal?.aborted) return;
          if (!lock) {
            set({ otherTab: true });
            return;
          }
          await work(projectIds, signal, options);
        }
      );
    },
    pause() {
      if (!pause) return;
      set({ pausing: true });
      pause.abort();
    },
    async reissueLinks(projectId) {
      const revoked = state.projects.find(
        (p) => p.projectId === projectId
      )?.revoked;
      if (!revoked?.shareLinks.length) return [];
      const created = await reissuePlaintextShareLinks(
        await followUps.shareLinks(),
        projectId,
        revoked.shareLinks
      );
      setRevoked(projectId, { shareLinks: [] });
      return created;
    },
    async reinvite(projectId) {
      const revoked = state.projects.find(
        (p) => p.projectId === projectId
      )?.revoked;
      if (!revoked?.invitations.length) return { invited: [], failed: [] };
      const result = await reinviteToEncryptedProject(
        await followUps.invitations(),
        projectId,
        revoked.invitations
      );
      const failed = new Set(result.failed.map((failure) => failure.email));
      setRevoked(projectId, {
        invitations: revoked.invitations.filter((invitation) =>
          failed.has(invitation.email)
        )
      });
      return result;
    },
    treatAsNotEncrypted(projectId, confirmation) {
      if (state.running) return false;
      const reset = treatProjectAsNotEncrypted(projectId, confirmation);
      set({ projects: state.projects });
      return reset;
    },
    async cancel(projectId) {
      if (state.running) return;
      // Whatever the owner approved belonged to the staging being dropped.
      approvals.delete(projectId);
      commentDeletions.delete(projectId);
      const project = summaries.find((p) => p.projectId === projectId);
      try {
        await run.during(projectId, async () =>
          (await engineFor()).cancel(projectId)
        );
        if (project) update(waiting(project));
      } catch (error) {
        if (project) {
          update({
            ...waiting(project),
            phase: 'error',
            error: migrationErrorOf(error)
          });
        }
      }
    }
  };
}

const controllers = new Map<
  string,
  { controller: MigrationController; revision: number }
>();

/**
 * This page's controller for the signed-in account: a run outlives the
 * Settings dialog that started it, so the shelf keeps its badges. A new
 * key session (another unlock, a sign-out) gets a new one once the old
 * one is idle, so no later run uses keys the session dropped.
 */
export function pageMigrationController(userId: string): MigrationController {
  const revision = getKeySessionRevision();
  const known = controllers.get(userId);
  let controller =
    known &&
    (known.revision === revision || known.controller.getState().running)
      ? known.controller
      : undefined;
  if (!controller) {
    controller = createMigrationController({
      userId,
      openStaging: async () =>
        (await import('./encryptedProjects')).openMigrationStaging(userId)
    });
    controllers.set(userId, { controller, revision });
  }
  return controller;
}
