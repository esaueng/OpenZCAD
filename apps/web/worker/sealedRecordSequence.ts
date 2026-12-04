import {
  ACCOUNT_SETTINGS_RECORD,
  fromBase64Url,
  readLibraryFoldersHeader,
  readSealedRecordHeader,
  toHex,
  type SealedRecordHeader
} from '@openzcad/crypto';
import { decodeStoredEntry } from './e2eePqAccountKeys';

/**
 * The cleartext header of an account-key-sealed record: the commitment of
 * the account key that sealed it (hex) and its sequence.
 */
export interface SealedRecordStamp {
  readonly commitment: string;
  readonly sequence: number;
}

/**
 * How far one write may move a sealed record's sequence past the stored
 * one. A browser seals one past the highest sequence it has seen, so an
 * honest write moves it by one; the slack covers a device whose pin ran
 * ahead of a restored database. The header is not authenticated to the
 * Worker, so without a bound one forged write could take the sequence to
 * its 32-bit maximum and leave no successor any device could write
 * (review of audit csf_6a502f01).
 */
export const SEALED_SEQUENCE_STEP = 65_536;

/**
 * The highest sequence a record may start at when nothing under the
 * current account key is stored (the first sealed record, or the first
 * one after a rotation). Far above any sequence an honest device reaches,
 * and far below the maximum, so a forged first record leaves room too.
 */
export const SEALED_SEQUENCE_RESET_CEILING = 0x7fffffff;

function stamp(header: SealedRecordHeader): SealedRecordStamp {
  return { commitment: toHex(header.commitment), sequence: header.sequence };
}

/**
 * The header a sealed settings record carries, readable without the key,
 * or null for bytes that are not such a record. The Worker cannot open the
 * record, but it can keep the sequence moving forward: a session alone can
 * replay an older, authentic record, and a fresh device (one with no
 * sequence pinned yet) would accept it as current. Share-link names keep
 * the same rule (`shareLinkNames.ts`).
 */
export function sealedSettingsHeader(record: string): SealedRecordStamp | null {
  try {
    return stamp(
      readSealedRecordHeader(ACCOUNT_SETTINGS_RECORD, fromBase64Url(record))
    );
  } catch {
    return null;
  }
}

/** `sealedSettingsHeader` for a format 2 library folder set. */
export function sealedFolderSetHeader(
  record: string
): SealedRecordStamp | null {
  try {
    return stamp(readLibraryFoldersHeader(fromBase64Url(record)));
  } catch {
    return null;
  }
}

/**
 * The account's current account key, as its newest identity-signed
 * device-list entry names it: `commitment` (hex; null when it has no entry
 * the Worker can read) and `fence`, SQL that holds only while that entry
 * is still the newest. A write that checked a record against `commitment`
 * puts `fence` in its own statement, so a rotation landing between the
 * check and the write cannot store a record under the key it retired.
 */
export async function currentAccountKey(
  db: D1Database,
  userId: string
): Promise<{
  commitment: string | null;
  fence: { sql: string; binds: (string | number)[] };
}> {
  const row = await db
    .prepare(
      `SELECT generation, sequence, entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation =
         (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)
       ORDER BY sequence DESC LIMIT 1`
    )
    .bind(userId, userId)
    .first<{ generation: number; sequence: number; entry: string }>();
  if (!row) {
    return {
      commitment: null,
      fence: {
        sql: `NOT EXISTS (SELECT 1 FROM e2ee_device_list_entries
                          WHERE user_id = ?)`,
        binds: [userId]
      }
    };
  }
  const fence = {
    sql: `(SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
          AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
               WHERE user_id = ? AND generation = ?) = ?`,
    binds: [userId, row.generation, userId, row.generation, row.sequence]
  };
  try {
    return {
      commitment: toHex(
        decodeStoredEntry(fromBase64Url(row.entry)).accountKeyCommitment
      ),
      fence
    };
  } catch {
    return { commitment: null, fence };
  }
}

/**
 * Whether `next` may replace `stored` (null: no sealed record stored), with
 * `current` the account key's commitment (`currentAccountKey`,
 * null when unknown).
 *
 * - A record sealed under a key other than the current one is refused: an
 *   older key's record is a replay, or a device that has not picked up a
 *   rotation, which reloads and seals under the new key.
 * - Nothing stored under the current key (none at all, or the stored one
 *   is from before the latest rotation): the floor starts again. That is
 *   safe, as no record under the new key exists to replay, and it is what
 *   lets a rotation recover an account whose sequence was pushed to the
 *   top. The start is capped at `SEALED_SEQUENCE_RESET_CEILING`.
 * - Otherwise the sequence must rise, by at most `SEALED_SEQUENCE_STEP`.
 */
export function sealedSuccessorAllowed(
  stored: SealedRecordStamp | null,
  next: SealedRecordStamp,
  current: string | null
): boolean {
  if (current !== null && next.commitment !== current) return false;
  const restart =
    stored === null || (current !== null && stored.commitment !== current);
  if (restart) return next.sequence <= SEALED_SEQUENCE_RESET_CEILING;
  return (
    next.sequence > stored.sequence &&
    next.sequence <= stored.sequence + SEALED_SEQUENCE_STEP
  );
}

/**
 * How many sequences a reset band spans (`SETTINGS_RESET_BAND` in the
 * browser): "Reset cloud settings" starts the sealed settings record at
 * the next band's start, and an ordinary write never leaves its band.
 */
export const SEALED_SETTINGS_RESET_BAND = 0x1000000;

/**
 * `sealedSuccessorAllowed` for a record that can be reset (the sealed
 * settings record, #2667 question 9): an ordinary write also stays at or
 * below `SEALED_SEQUENCE_RESET_CEILING` and in the band of the record it
 * replaces under the same key. Every honest record then lies below the
 * next band's start, where a reset from any device lands above all of
 * them (never read as a rollback), and the ceiling is never reached by a
 * save a reset could not follow. A band holds 2²⁴ saves.
 */
export function sealedResettableSuccessorAllowed(
  stored: SealedRecordStamp | null,
  next: SealedRecordStamp,
  current: string | null
): boolean {
  if (next.sequence > SEALED_SEQUENCE_RESET_CEILING) return false;
  if (!sealedSuccessorAllowed(stored, next, current)) return false;
  // A first record under the current key starts anywhere below the
  // ceiling, as `sealedSuccessorAllowed` lets it.
  if (stored === null || (current !== null && stored.commitment !== current)) {
    return true;
  }
  return (
    Math.floor(next.sequence / SEALED_SETTINGS_RESET_BAND) ===
    Math.floor(stored.sequence / SEALED_SETTINGS_RESET_BAND)
  );
}

/**
 * Whether a signed, user-confirmed reset (`next`, "Reset cloud settings",
 * #2667 question 9) may replace whatever record is stored: it must be
 * sealed under the current account key and start at or below
 * `SEALED_SEQUENCE_RESET_CEILING`, as the first record under a new key
 * does. The stored record's sequence does not matter, so a record pushed
 * to the top of the range, or one no device can open, does not stay.
 */
export function sealedResetAllowed(
  next: SealedRecordStamp,
  current: string | null
): boolean {
  if (current !== null && next.commitment !== current) return false;
  return next.sequence <= SEALED_SEQUENCE_RESET_CEILING;
}
