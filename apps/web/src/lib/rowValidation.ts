import type { ProjectDocument } from '@openzcad/shared';
import {
  isWorkerDown,
  isWorkerQueued,
  isWorkerQueuedBehindStarted,
  type ForegroundWork
} from './backgroundWork';
import type {
  ConfigurationRowHealth,
  EvaluateRowHealth
} from './configurationRowHealth';
import { rowContentKey, sheetNamedRows } from './drawing/viewConfigurations';

/**
 * F06 (#2463): the background check of configuration rows after an edit.
 * Loaded with the configuration rows' own chunk (`ConfigurationRowsHost`),
 * so it stays out of the entry chunk.
 */

/**
 * The rows checked in the background: every row but the active one, which
 * is the model itself, built as it is. The rows something shows come first
 * (an assembly part is pinned to it, a drawing view names it, View shows
 * it), then the others, each group in the table's order.
 */
export function configurationRowsToValidate(
  document: ProjectDocument | null,
  viewerRowId: string | null = null
): string[] {
  const set = document?.configurations;
  if (!document || !set) return [];
  const named = new Set<string>();
  for (const component of document.assembly?.components ?? [])
    if (component.configurationId) named.add(component.configurationId);
  for (const sheet of document.drawings?.sheets ?? [])
    for (const rowId of sheetNamedRows(sheet, document)) named.add(rowId);
  if (viewerRowId) named.add(viewerRowId);
  const rows = set.rows
    .map((row) => row.id)
    .filter((rowId) => rowId !== set.activeRowId);
  return [
    ...rows.filter((rowId) => named.has(rowId)),
    ...rows.filter((rowId) => !named.has(rowId))
  ];
}

export interface RowValidationOptions {
  evaluate: EvaluateRowHealth;
  /** What `health` answers changed: the view reads it again. */
  onChange(): void;
  /**
   * The model content a row's build reads, hashed (`rowContentKey` unless
   * given). Read once per quiet spell, never on every edit.
   */
  contentKeyOf?(document: ProjectDocument): string;
  /** How long the model must stay unchanged before rows are built. */
  debounceMs?: number;
  /** The most results kept, oldest dropped first. */
  cacheLimit?: number;
  /**
   * The user's own solves (`ForegroundWork`): while one is under way no row
   * is built, and the row being built gives way at once (`attach`).
   */
  foreground?: ForegroundWork;
}

export const ROW_VALIDATION_DEBOUNCE_MS = 750;
/** A table holds at most 100 rows: a few edits' worth of every row. */
export const ROW_VALIDATION_CACHE_LIMIT = 400;

const CHECKING: ConfigurationRowHealth = { kind: 'checking' };

/** A row whose build the geometry worker went down during. */
export const WORKER_DOWN: ConfigurationRowHealth = {
  kind: 'unchecked',
  reason:
    'the geometry worker stopped while building it. It is checked again after the next change to the model.'
};

/**
 * When a row whose build the worker went down ahead of, by the host's hint
 * (`isWorkerQueued`: still queued behind other work), is taken as
 * `WORKER_DOWN` (#2550). A build that was queued could not have taken the
 * worker down, so it is built again once the worker is back rather than
 * left unchecked until the next edit. The hint can be wrong (a build that
 * crashed before its first word arrived), so each such outage counts
 * `QUEUED_DOWN`, or `QUEUED_DOWN_BEHIND_STARTED` when the worker had last
 * said another job was under way (`isWorkerQueuedBehindStarted`), and the
 * row is held once the count for its content reaches this: a row the hint
 * wrongly spares restarts the worker at most four times, and someone
 * else's job that keeps crashing it must do so four times to hold the row.
 * As `useConfigurationRowGeometry` bounds its rows.
 */
const QUEUED_DOWNS_BEFORE_HOLD = 4;
const QUEUED_DOWN = 2;
const QUEUED_DOWN_BEHIND_STARTED = 1;

/**
 * A row's answer that another try may change with nothing edited: a
 * stand-in that waited on a text font or an imported file. It is shown,
 * since it is what the row builds to for now, but never taken as the row's
 * verdict: the row is built again on the next quiet spell, and a font or a
 * file landing (`resources`) asks for one.
 */
function isFinal(health: ConfigurationRowHealth): boolean {
  return !(health.kind === 'stand-in' && health.waiting);
}

/**
 * Builds a document's checked rows in the background, one at a time, once
 * the model has stayed unchanged for `debounceMs`. Results are cached by the
 * model's content key and the row, so a row is built once per content: an
 * edit that leaves the geometry alone (moving a part, renaming a sheet), or
 * an undo back to a state already checked, builds nothing.
 *
 * An answer is only ever given for the document it is of: `health` takes
 * the document asked about, and a document whose content key has not been
 * read yet (an edit still settling, or its rebuild) answers `checking` for
 * every row, never the previous content's answer.
 *
 * The model being built (`ready: false`, an edit's own rebuild) cancels the
 * row under way at once, so a check never holds up that rebuild in the
 * worker; the rows still owed start again after the next quiet spell. So
 * does one of the user's own solves starting (`foreground`), and a quiet
 * spell that settles on other content or other rows. A row's build that
 * rejects for another reason than the abort (the worker restarted, say) is
 * not cached, and is tried again with the next change.
 */
export class RowValidationScheduler {
  private readonly cache = new Map<
    string,
    { health: ConfigurationRowHealth; final: boolean }
  >();
  /** Each row's queued worker-down outages, by content (`cacheKey`). */
  private readonly queuedDowns = new Map<string, number>();
  /** Each document's content key, once a quiet spell has read it. */
  private readonly keys = new WeakMap<ProjectDocument, string>();
  private readonly options: Required<Omit<RowValidationOptions, 'foreground'>> &
    Pick<RowValidationOptions, 'foreground'>;
  /** The newest model asked about, while it waits for quiet. */
  private pending: {
    document: ProjectDocument;
    rowIds: readonly string[];
    resources: string;
  } | null = null;
  /** The model the rows are built for, once it settled. */
  private current: {
    document: ProjectDocument;
    contentKey: string;
    rowIds: readonly string[];
    resources: string;
  } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: AbortController | null = null;

  constructor(options: RowValidationOptions) {
    this.options = {
      contentKeyOf: rowContentKey,
      debounceMs: ROW_VALIDATION_DEBOUNCE_MS,
      cacheLimit: ROW_VALIDATION_CACHE_LIMIT,
      ...options
    };
  }

  /**
   * `rowId`'s health in `document`: the answer for its content, or
   * `checking` while that content's key is unread or the row is owed.
   */
  health(
    document: ProjectDocument | null,
    rowId: string
  ): ConfigurationRowHealth {
    const contentKey = document ? this.keys.get(document) : undefined;
    if (contentKey === undefined) return CHECKING;
    return this.cache.get(cacheKey(contentKey, rowId))?.health ?? CHECKING;
  }

  /**
   * Asks for `rowIds` of `document` to be checked once it stays the model
   * for `debounceMs`. The same document, rows and `resources` again change
   * nothing; other `resources` (a text font landed in the worker) build the
   * rows whose answer was not final again. `ready: false` (the model itself
   * is being built) cancels the row being built and waits until it is
   * ready again. A document with no row to build is still settled, so its
   * answers for rows built before can be read.
   */
  schedule(
    document: ProjectDocument | null,
    rowIds: readonly string[],
    ready: boolean,
    resources = ''
  ): void {
    if (!document) {
      this.cancel();
      this.current = null;
      return;
    }
    if (!ready) {
      this.cancel();
      return;
    }
    if (
      this.pending?.document === document &&
      this.pending.resources === resources &&
      sameRows(this.pending.rowIds, rowIds)
    )
      return;
    this.pending = { document, rowIds, resources };
    this.wait();
  }

  /**
   * Stops the build under way and the wait before the next one; the next
   * `schedule` starts over, whatever it asks for.
   */
  cancel(): void {
    this.pending = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.running?.abort();
    this.running = null;
  }

  /**
   * Follows `foreground`: the row under way gives way as the user's first
   * solve starts, before that solve is posted, and the rows still owed
   * start again a quiet spell after the last one settles. Returns the way
   * to stop following it.
   */
  attach(): () => void {
    const foreground = this.options.foreground;
    if (!foreground) return () => undefined;
    return foreground.subscribe(() => {
      if (foreground.busy()) {
        this.running?.abort();
        this.running = null;
      } else if (this.pending) this.wait();
    });
  }

  /** Whether a row is being built now. */
  get busy(): boolean {
    return this.running !== null;
  }

  private wait(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.settle();
    }, this.options.debounceMs);
  }

  private settle(): void {
    const pending = this.pending;
    if (!pending) return;
    let contentKey = this.keys.get(pending.document);
    const fresh = contentKey === undefined;
    if (contentKey === undefined) {
      contentKey = this.options.contentKeyOf(pending.document);
      this.keys.set(pending.document, contentKey);
    }
    const previous = this.current;
    const changed =
      !previous ||
      previous.contentKey !== contentKey ||
      !sameRows(previous.rowIds, pending.rowIds);
    this.current = { ...pending, contentKey };
    if (changed || previous?.resources !== pending.resources) {
      this.running?.abort();
      this.running = null;
    }
    // A document whose key is new answers now from the cache.
    if (fresh) this.options.onChange();
    if (!this.running && !this.options.foreground?.busy()) void this.run();
  }

  private async run(): Promise<void> {
    const request = this.current;
    if (!request) return;
    const abort = new AbortController();
    this.running = abort;
    try {
      for (const rowId of request.rowIds) {
        if (this.options.foreground?.busy()) return;
        const key = cacheKey(request.contentKey, rowId);
        if (this.cache.get(key)?.final) continue;
        let health: ConfigurationRowHealth;
        try {
          health = await this.options.evaluate(
            // The newest document of this content: the same geometry.
            this.current?.contentKey === request.contentKey
              ? this.current.document
              : request.document,
            rowId,
            abort.signal
          );
        } catch (error) {
          // The worker went down while the row waited behind other work
          // (#2550): someone else's job took it down. Nothing is cached, so
          // the row is built again once the restarted worker has built the
          // model (`ready` again), and says `checking` until then.
          if (
            isWorkerQueued(error) &&
            this.spareQueuedDown(
              key,
              isWorkerQueuedBehindStarted(error)
                ? QUEUED_DOWN_BEHIND_STARTED
                : QUEUED_DOWN
            )
          ) {
            if (abort.signal.aborted) return;
            continue;
          }
          // The worker went down while this row was being built: it may be
          // what took it down, so it is not built again for this content.
          // Built again on every restart, a row that crashes the worker would
          // restart it for ever. Never the row's failure: nothing is known.
          if (isWorkerDown(error)) {
            this.remember(key, WORKER_DOWN);
            this.options.onChange();
            if (abort.signal.aborted) return;
            continue;
          }
          // Cancelled, or the worker could not take it: nothing is cached,
          // and the next change tries the row again.
          if (abort.signal.aborted) return;
          continue;
        }
        if (abort.signal.aborted) return;
        this.remember(key, health);
        this.options.onChange();
      }
    } finally {
      if (this.running === abort) this.running = null;
    }
  }

  /**
   * Counts a queued worker-down outage of `key`'s build; whether the row is
   * still built again for it (`QUEUED_DOWNS_BEFORE_HOLD`).
   */
  private spareQueuedDown(key: string, weight: number): boolean {
    const downs = (this.queuedDowns.get(key) ?? 0) + weight;
    this.queuedDowns.delete(key);
    if (downs >= QUEUED_DOWNS_BEFORE_HOLD) return false;
    this.queuedDowns.set(key, downs);
    while (this.queuedDowns.size > this.options.cacheLimit) {
      const oldest = this.queuedDowns.keys().next().value;
      if (oldest === undefined) break;
      this.queuedDowns.delete(oldest);
    }
    return true;
  }

  private remember(key: string, health: ConfigurationRowHealth) {
    this.queuedDowns.delete(key);
    this.cache.delete(key);
    this.cache.set(key, { health, final: isFinal(health) });
    while (this.cache.size > this.options.cacheLimit) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

/** Row ids are opaque: the pair is joined by a character no hash holds. */
function cacheKey(contentKey: string, rowId: string): string {
  return `${contentKey}\u0000${rowId}`;
}

function sameRows(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((rowId, i) => rowId === b[i]);
}
