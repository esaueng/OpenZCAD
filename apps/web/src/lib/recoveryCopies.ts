/**
 * Which projects on this device are recovery copies, and of what.
 *
 * A recovery copy is the separate project an edit becomes when it cannot be
 * written to the project it was made in: another tab took the project over,
 * or editing left a project this tab no longer holds (`departureRecoveryCopy`).
 * The Library marks such a copy, links it to the project it came from, and
 * gathers it under Needs attention, so the user can find the preserved edit
 * after the announcement is gone (#2152).
 *
 * The relationship is recorded when the copy is made, never read from a
 * name: a project the user calls "Bracket (Recovery)" is an ordinary
 * project, and a copy named "Bracket (copy)" may be one (#2148). Only
 * project ids are kept, on this device, like the shelf's other local state.
 *
 * Every fact is one key of its own, written once and never rewritten: two
 * tabs recording at once cannot overwrite each other. A project saved to the
 * account gets a new id; that move is recorded as another such fact before
 * the project moves, and resolved when reading, so a copy or an original is
 * known by its old id and its new one alike (the old one can stay listed in
 * another account, and a move cut short leaves the old one in place).
 */

export const RECOVERY_COPY_KEY_PREFIX = 'openzcad:recovery-copy:v1:';
export const RECOVERY_MOVE_KEY_PREFIX = 'openzcad:recovery-move:v1:';

/** Moves followed from one id at most, so a damaged record cannot loop. */
const MAX_MOVES = 16;

/**
 * Recovery copy project id → the ids of the project it was made from, first
 * the one recorded with it, then the ids that project moved to. Every id the
 * copy itself has had is a key.
 */
export type RecoveryCopies = ReadonlyMap<string, readonly string[]>;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether a `storage` event's key is one of these records (null: cleared). */
export function isRecoveryCopyKey(key: string | null): boolean {
  return (
    key === null ||
    key.startsWith(RECOVERY_COPY_KEY_PREFIX) ||
    key.startsWith(RECOVERY_MOVE_KEY_PREFIX)
  );
}

/** The recorded copies; empty when nothing is recorded or storage is unreadable. */
export function readRecoveryCopies(
  store: Storage | null = storage()
): RecoveryCopies {
  const recorded = new Map<string, string>();
  const moves = new Map<string, string>();
  if (!store) return new Map();
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key) continue;
      const value = store.getItem(key);
      if (key.startsWith(RECOVERY_COPY_KEY_PREFIX)) {
        const copy = key.slice(RECOVERY_COPY_KEY_PREFIX.length);
        if (copy && value && value !== copy) recorded.set(copy, value);
      } else if (key.startsWith(RECOVERY_MOVE_KEY_PREFIX)) {
        const from = key.slice(RECOVERY_MOVE_KEY_PREFIX.length);
        if (from && value && value !== from) moves.set(from, value);
      }
    }
  } catch {
    return new Map();
  }
  const ids = (id: string): string[] => {
    const seen = [id];
    for (let next = moves.get(id); next !== undefined; next = moves.get(next)) {
      if (seen.includes(next) || seen.length > MAX_MOVES) break;
      seen.push(next);
    }
    return seen;
  };
  const copies = new Map<string, readonly string[]>();
  for (const [copy, source] of recorded) {
    const sources = ids(source).filter((id) => id !== copy);
    if (sources.length === 0) continue;
    for (const id of ids(copy)) copies.set(id, sources);
  }
  return copies;
}

function write(store: Storage | null, key: string, value: string): void {
  try {
    store?.setItem(key, value);
  } catch {
    // Unrecorded, a copy is shown as an ordinary project.
  }
}

/**
 * Records `copyProjectId` as a recovery copy of `sourceProjectId` and
 * returns every recorded copy. Recording is best effort: a copy whose record
 * cannot be written is still a durable project, only shown as an ordinary
 * one.
 */
export function recordRecoveryCopy(
  copyProjectId: string,
  sourceProjectId: string,
  store: Storage | null = storage()
): RecoveryCopies {
  if (copyProjectId !== sourceProjectId)
    write(store, RECOVERY_COPY_KEY_PREFIX + copyProjectId, sourceProjectId);
  return readRecoveryCopies(store);
}

/**
 * Records that a project is moving to a new id (saving it to the account
 * gives it the account's id), when it is a recovery copy or the original of
 * one. Recorded before the move: a move that never lands leaves the old id,
 * which still resolves.
 */
export function recordRecoveryProjectMove(
  fromProjectId: string,
  toProjectId: string,
  store: Storage | null = storage()
): RecoveryCopies {
  const copies = readRecoveryCopies(store);
  const involved =
    copies.has(fromProjectId) ||
    [...copies.values()].some((sources) => sources.includes(fromProjectId));
  if (!involved || fromProjectId === toProjectId) return copies;
  write(store, RECOVERY_MOVE_KEY_PREFIX + fromProjectId, toProjectId);
  return readRecoveryCopies(store);
}
