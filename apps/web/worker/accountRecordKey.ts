import { fromBase64Url, toHex } from '@openzcad/crypto';
import { decodeStoredEntry } from './e2eePqAccountKeys';
import { deviceListMoved, deviceListUnchanged } from './e2eeProjects';

/**
 * Account records sealed under the account key (settings, share link
 * names, cancelled invitations: the sealed-records layout) are stored only
 * under the key the account's device list certifies now (#2618). A device
 * a removal dropped, or anyone holding a key the post-quantum switch
 * replaced (K₁ has Seal 1 copies), could otherwise write a record under
 * its old key at the next sequence. Browsers refuse such a record anyway;
 * refusing it here keeps it from blocking the account's devices.
 *
 * The Worker cannot check the seal, only the header's commitment, which
 * names the key that sealed it. It compares it with the device-list head's
 * account-key commitment and fences the write on that head, so a rotation
 * landing in between makes the write conflict instead of storing a record
 * under the key it replaced.
 */
export const ACCOUNT_RECORD_KEY_CHANGED_CODE = 'E2EE_ACCOUNT_KEY_CHANGED';
export const ACCOUNT_RECORD_KEY_CHANGED_MESSAGE =
  'Your account key changed. Reload, then save again.';

const COMMITMENT_OFFSET = 1;
const COMMITMENT_BYTES = 32;

interface AccountKeyHead {
  readonly generation: number;
  readonly headSequence: number;
  readonly commitment: string;
}

/** The commitment in a sealed record's header (hex), or null if malformed. */
export function sealedRecordCommitment(record: string): string | null {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(record);
  } catch {
    return null;
  }
  if (bytes.byteLength < COMMITMENT_OFFSET + COMMITMENT_BYTES) return null;
  return toHex(
    bytes.subarray(COMMITMENT_OFFSET, COMMITMENT_OFFSET + COMMITMENT_BYTES)
  );
}

/** The newest identity's device-list head and its account-key commitment. */
async function currentAccountKeyHead(
  db: D1Database,
  userId: string
): Promise<AccountKeyHead | null> {
  const row = await db
    .prepare(
      `SELECT generation, sequence, entry FROM e2ee_device_list_entries
       WHERE user_id = ?
         AND generation = (SELECT MAX(generation) FROM e2ee_identities
                           WHERE user_id = ?)
       ORDER BY sequence DESC LIMIT 1`
    )
    .bind(userId, userId)
    .first<{ generation: number; sequence: number; entry: string }>();
  if (!row) return null;
  try {
    return {
      generation: row.generation,
      headSequence: row.sequence,
      commitment: toHex(
        decodeStoredEntry(fromBase64Url(row.entry)).accountKeyCommitment
      )
    };
  } catch {
    return null;
  }
}

export interface AccountRecordKeyFence {
  readonly sql: string;
  readonly binds: (string | number)[];
  /** After a write the fence refused: whether the device list moved. */
  moved(): Promise<boolean>;
}

/**
 * The fence for storing `record`, or null when it is not sealed under the
 * account's current key (or the account has no device list to name one).
 */
export async function accountRecordKeyFence(
  db: D1Database,
  userId: string,
  record: string
): Promise<AccountRecordKeyFence | null> {
  const commitment = sealedRecordCommitment(record);
  if (commitment === null) return null;
  const head = await currentAccountKeyHead(db, userId);
  if (!head || head.commitment !== commitment) return null;
  const fence = deviceListUnchanged(userId, head);
  return {
    sql: fence.sql,
    binds: fence.binds,
    moved: () => deviceListMoved(db, userId, head)
  };
}
