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
 */

export const RECOVERY_COPIES_STORAGE_KEY = 'openzcad:recovery-copies:v1';

/** Copies remembered at most; the oldest are forgotten first. */
export const RECOVERY_COPIES_LIMIT = 500;

/** Recovery copy project id → the project id it was made from. */
export type RecoveryCopies = ReadonlyMap<string, string>;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The recorded copies; empty when nothing is recorded or storage is unreadable. */
export function readRecoveryCopies(
  store: Storage | null = storage()
): RecoveryCopies {
  let raw: string | null;
  try {
    raw = store?.getItem(RECOVERY_COPIES_STORAGE_KEY) ?? null;
  } catch {
    return new Map();
  }
  if (!raw) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Map();
  }
  const copies = new Map<string, string>();
  if (!Array.isArray(parsed)) return copies;
  for (const entry of parsed) {
    if (
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      typeof entry[1] === 'string' &&
      entry[0] !== entry[1]
    )
      copies.set(entry[0], entry[1]);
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
  const copies = new Map(readRecoveryCopies(store));
  if (copyProjectId === sourceProjectId) return copies;
  copies.delete(copyProjectId);
  copies.set(copyProjectId, sourceProjectId);
  while (copies.size > RECOVERY_COPIES_LIMIT) {
    const oldest = copies.keys().next().value;
    if (oldest === undefined) break;
    copies.delete(oldest);
  }
  try {
    store?.setItem(RECOVERY_COPIES_STORAGE_KEY, JSON.stringify([...copies]));
  } catch {
    // Unrecorded, the copy is shown as an ordinary project.
  }
  return copies;
}
