/**
 * The account's post-quantum floor, as the Worker reads it back from the
 * stored device list (ADR-024, Per-account switch and the PQ floor). The
 * floor is the identity's first device-list entry of format version 4; it
 * names the inner contacts head the account had at the switch.
 *
 * Shared contract (stage (b) waves 3A and 3B): `readPqFloor(db, userId,
 * generation)` answers `{ sequence, entryHash, contactsHead }` or null for
 * a generation that has not switched. Hashes are lowercase hex, as
 * `e2ee_device_list_entries.entry_hash` stores them.
 */
import { fromBase64Url, toHex } from '@openzcad/crypto';
import { decodePqDeviceListEntry } from '@openzcad/crypto/post-quantum';

export interface StoredPqFloor {
  /** The floor entry's device-list sequence. */
  sequence: number;
  /** Its stored `entry_hash` (hex). */
  entryHash: string;
  /**
   * The inner contacts-chain head the floor names: its sequence and inner
   * entry hash (hex). Null when the account's contacts list was empty at
   * the switch.
   */
  contactsHead: { sequence: number; entryHash: string } | null;
}

/**
 * Base64url of `"OZD" | u8 4`, to five characters: the stored text of
 * every version 4 entry starts with it, and no version 1–3 entry does (the
 * fifth character carries the version byte's top six bits, 0 below 4).
 */
export const PQ_DEVICE_LIST_ENTRY_PREFIX = 'T1pEB';

/** The generation's PQ floor, or null when it has no version 4 entry. */
export async function readPqFloor(
  db: D1Database,
  userId: string,
  generation: number
): Promise<StoredPqFloor | null> {
  const row = await db
    .prepare(
      `SELECT sequence, entry, entry_hash FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ? AND substr(entry, 1, 5) = ?
       ORDER BY sequence LIMIT 1`
    )
    .bind(userId, generation, PQ_DEVICE_LIST_ENTRY_PREFIX)
    .first<{ sequence: number; entry: string; entry_hash: string }>();
  if (!row) return null;
  const entry = decodePqDeviceListEntry(fromBase64Url(row.entry));
  if (!entry.floor) {
    // Every version 4 entry after the floor carries no floor fields, so
    // the first one must.
    throw new Error('The first version 4 entry is not a PQ floor');
  }
  const head = entry.floor.contactsHead;
  return {
    sequence: row.sequence,
    entryHash: row.entry_hash,
    contactsHead: head
      ? { sequence: head.sequence, entryHash: toHex(head.entryHash) }
      : null
  };
}
