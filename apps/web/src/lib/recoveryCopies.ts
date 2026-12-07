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
 * A record names the ids the two projects had when the copy was made. A
 * project that later takes another id (saving it to the account) is no
 * longer matched by it: a copy then shows as an ordinary project, and an
 * original no longer counts it. Nothing else changes; both still open.
 * Project ids are random and never reused, so a record whose project is
 * gone can never attach to a different project.
 *
 * Each copy has a key of its own, written once: two tabs recording copies
 * at once never overwrite each other's record.
 */

export const RECOVERY_COPY_KEY_PREFIX = 'openzcad:recovery-copy:v1:';

/** Recovery copy project id → the project id it was made from. */
export type RecoveryCopies = ReadonlyMap<string, string>;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether a `storage` event's key is one of these records (null: cleared). */
export function isRecoveryCopyKey(key: string | null): boolean {
  return key === null || key.startsWith(RECOVERY_COPY_KEY_PREFIX);
}

/** The recorded copies; empty when nothing is recorded or storage is unreadable. */
export function readRecoveryCopies(
  store: Storage | null = storage()
): RecoveryCopies {
  const copies = new Map<string, string>();
  if (!store) return copies;
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key?.startsWith(RECOVERY_COPY_KEY_PREFIX)) continue;
      const copy = key.slice(RECOVERY_COPY_KEY_PREFIX.length);
      const source = store.getItem(key);
      if (copy && source && source !== copy) copies.set(copy, source);
    }
  } catch {
    return new Map();
  }
  return copies;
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
  if (copyProjectId !== sourceProjectId) {
    try {
      store?.setItem(RECOVERY_COPY_KEY_PREFIX + copyProjectId, sourceProjectId);
    } catch {
      // Unrecorded, the copy is shown as an ordinary project.
    }
  }
  return readRecoveryCopies(store);
}
