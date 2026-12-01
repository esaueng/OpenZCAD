import type { ProjectDocument } from '@openzcad/shared';
import type {
  ConfigurationRowHealth,
  EvaluateRowHealth
} from './configurationRowHealth';
import { rowContentKey, sheetNamedRows } from './drawing/viewConfigurations';

/**
 * F06 (#2463): the background check of configuration rows after an edit.
 * Loaded on its own the first time a model with a configuration table is
 * open (`useConfigurationRowHealth`), so it stays out of the entry chunk.
 */

/**
 * The rows checked in the background: every row an assembly part is pinned
 * to, every row a drawing view names, and the row View shows, in the
 * table's order. The active row is the model itself, built as it is.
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
  return set.rows
    .map((row) => row.id)
    .filter((rowId) => rowId !== set.activeRowId && named.has(rowId));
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
}

export const ROW_VALIDATION_DEBOUNCE_MS = 750;
/** A table holds at most 100 rows: a few edits' worth of every row. */
export const ROW_VALIDATION_CACHE_LIMIT = 400;

/**
 * Builds a document's checked rows in the background, one at a time, once
 * the model has stayed unchanged for `debounceMs`. Results are cached by the
 * model's content key and the row, so a row is built once per content: an
 * edit that leaves the geometry alone (moving a part, renaming a sheet), or
 * an undo back to a state already checked, builds nothing.
 *
 * The model being built (`ready: false`, an edit's own rebuild) cancels the
 * row under way at once, so a check never holds up that rebuild in the
 * worker; the rows still owed start again after the next quiet spell. So
 * does a quiet spell that settles on other content or other rows. A row's
 * build that rejects for another reason than the abort (the worker
 * restarted, say) is not cached, and is tried again with the next change.
 */
export class RowValidationScheduler {
  private readonly cache = new Map<string, ConfigurationRowHealth>();
  private readonly options: Required<RowValidationOptions>;
  /** The newest model asked about, while it waits for quiet. */
  private pending: {
    document: ProjectDocument;
    rowIds: readonly string[];
  } | null = null;
  /** The model the answers are of, once it settled. */
  private current: {
    document: ProjectDocument;
    contentKey: string;
    rowIds: readonly string[];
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
   * `rowId`'s health for the model as it last settled: the cached result,
   * or `checking` while it is owed.
   */
  health(rowId: string): ConfigurationRowHealth {
    const current = this.current;
    if (!current || !current.rowIds.includes(rowId))
      return { kind: 'checking' };
    return (
      this.cache.get(cacheKey(current.contentKey, rowId)) ?? {
        kind: 'checking'
      }
    );
  }

  /** Every checked row's `health`, as a new map each time. */
  answers(): Map<string, ConfigurationRowHealth> {
    return new Map(
      (this.current?.rowIds ?? []).map((rowId) => [rowId, this.health(rowId)])
    );
  }

  /**
   * Asks for `rowIds` of `document` to be checked once it stays the model
   * for `debounceMs`. The same document and rows again change nothing.
   * `ready: false` (the model itself is being built) cancels the row being
   * built and waits until it is ready again.
   */
  schedule(
    document: ProjectDocument | null,
    rowIds: readonly string[],
    ready: boolean
  ): void {
    if (!document || rowIds.length === 0) {
      this.cancel();
      if (this.current) {
        this.current = null;
        this.options.onChange();
      }
      return;
    }
    if (!ready) {
      this.cancel();
      return;
    }
    if (
      this.pending?.document === document &&
      sameRows(this.pending.rowIds, rowIds)
    )
      return;
    this.pending = { document, rowIds };
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.settle();
    }, this.options.debounceMs);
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

  /** Whether a row is being built now. */
  get busy(): boolean {
    return this.running !== null;
  }

  private settle(): void {
    const pending = this.pending;
    if (!pending) return;
    const contentKey = this.options.contentKeyOf(pending.document);
    const previous = this.current;
    const changed =
      !previous ||
      previous.contentKey !== contentKey ||
      !sameRows(previous.rowIds, pending.rowIds);
    this.current = { ...pending, contentKey };
    if (changed) {
      this.running?.abort();
      this.running = null;
      this.options.onChange();
    }
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    const request = this.current;
    if (!request) return;
    const abort = new AbortController();
    this.running = abort;
    try {
      for (const rowId of request.rowIds) {
        const key = cacheKey(request.contentKey, rowId);
        if (this.cache.has(key)) continue;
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
        } catch {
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

  private remember(key: string, health: ConfigurationRowHealth) {
    this.cache.delete(key);
    this.cache.set(key, health);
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
