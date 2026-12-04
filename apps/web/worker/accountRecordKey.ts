import { fromBase64Url, toHex } from '@openzcad/crypto';
import { currentAccountKey } from './sealedRecordSequence';

/**
 * Account records sealed under the account key (share link names and
 * cancelled invitations here; settings and folder sets check the same in
 * `sealedRecordSequence.ts`) are stored only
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
  // The settings write's own check (`sealedRecordSequence.ts`).
  const key = await currentAccountKey(db, userId);
  if (key.commitment === null || key.commitment !== commitment) return null;
  const { sql, binds } = key.fence;
  return {
    sql,
    binds,
    moved: async () => {
      const row = await db
        .prepare(`SELECT (${sql}) AS same`)
        .bind(...binds)
        .first<{ same: number | null }>();
      return row?.same !== 1;
    }
  };
}
