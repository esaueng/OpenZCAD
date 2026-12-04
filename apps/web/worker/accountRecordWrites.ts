/**
 * Signed writes of the account records the Worker stores but cannot open
 * (#2667 questions 4 and 9): the sealed settings record and the "Encrypt
 * new projects" preference record. Each is authenticated under the account
 * key, which the Worker never holds, so a session alone could once store
 * any bytes shaped like one, a forged maximum-sequence record included,
 * and leave the account unable to write a successor.
 *
 * Every such write now carries an account record write statement
 * (`@openzcad/crypto` "OZU") signed by a device the account's newest device
 * list certifies: version 1 (P-256) before the account's post-quantum
 * floor, and hybrid after it, by a device whose post-quantum keys that list
 * certifies, as every post-floor account-scoped statement is. The
 * statement binds the account, which record, the exact bytes stored and,
 * for settings, the revision replaced, and the commitment of the account
 * key the record is authenticated under, which must be the one the newest
 * device list names. It is checked here and not stored; readers still
 * authenticate the record under the account key.
 *
 * The caller puts the returned `fence` in its write, so a removal of the
 * signing device (or any other device-list change) landing between this
 * check and the write refuses it. Checked again under a newer list (a
 * caller's retry), a write signed before an account-key rotation is
 * refused as stale: its record is authenticated under the retired key.
 */
import {
  accountRecordContentHash,
  decodeAccountRecordWrite,
  fromBase64Url,
  isE2eeError,
  toHex,
  verifyAccountRecordWrite,
  type AccountRecordWrite,
  type AccountRecordWriteTarget
} from '@openzcad/crypto';
import {
  HYBRID_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_VERSION,
  verifyHybridAccountRecordWrite
} from '@openzcad/crypto/post-quantum';
import {
  ACCOUNT_RECORD_KEY_STALE_CODE,
  ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE,
  type E2eeSignedStatementRecord
} from '@openzcad/shared';
import {
  deviceListUnchanged,
  requireCertifiedAccountSigner
} from './e2eeProjects';
import { PQ_FLOOR_HYBRID_REQUIRED_CODE } from './e2eePqKeys';
import { STALE_PREFERENCE_KEY } from './e2eePqAccountKeys';
import { storedMlDsaPublicKey } from './e2eePqIdentity';

/** A refused write: the answer the route returns. */
export interface AccountRecordWriteRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/** An admitted write. */
export interface AdmittedAccountRecordWrite {
  /** The statement asked for an explicit reset (settings only). */
  readonly reset: boolean;
  /** SQL the write must hold: the signer's device list is unchanged. */
  readonly fence: { sql: string; binds: (string | number)[] };
}

/** The most base64url characters a statement or signature may take. */
const MAX_STATEMENT_CHARS = 512;
const MAX_SIGNATURE_CHARS = Math.ceil((HYBRID_SIGNATURE_BYTES * 4) / 3);

function refusal(
  status: number,
  code: string,
  message: string
): { refusal: AccountRecordWriteRefusal } {
  return { refusal: { status, code, message } };
}

const SIGNATURE_REQUIRED = refusal(
  400,
  ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE,
  'Encrypted account settings are now saved with this device’s signature. Reload OpenZCAD to save them.'
);

const SIGNATURE_INVALID = refusal(
  400,
  'E2EE_SIGNATURE_INVALID',
  'The write is not signed for this change by one of your devices.'
);

function bytesOf(value: unknown, maxChars: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.length > maxChars) return null;
  try {
    return fromBase64Url(value);
  } catch {
    return null;
  }
}

/** The `recordSignature` a request body carries, if any. */
export function recordSignatureOf(body: unknown): unknown {
  return body !== null && typeof body === 'object'
    ? (body as Record<string, unknown>).recordSignature
    : undefined;
}

/**
 * Checks `input` (the request's `recordSignature`) for a write of
 * `expected.record` storing `content` (the sealed settings record, or the
 * preference record and its MAC), replacing `expected.expectedRevision`.
 */
export async function admitAccountRecordWrite(
  db: D1Database,
  userId: string,
  input: unknown,
  expected: {
    readonly record: AccountRecordWriteTarget;
    readonly content: Uint8Array;
    readonly mac?: Uint8Array;
    readonly expectedRevision: number;
  }
): Promise<
  AdmittedAccountRecordWrite | { refusal: AccountRecordWriteRefusal }
> {
  if (input === undefined || input === null) return SIGNATURE_REQUIRED;
  const signed = input as Partial<E2eeSignedStatementRecord>;
  const statement = bytesOf(signed.statement, MAX_STATEMENT_CHARS);
  const signature = bytesOf(signed.signature, MAX_SIGNATURE_CHARS);
  if (typeof input !== 'object' || !statement || !signature) {
    return refusal(
      400,
      'E2EE_REQUEST_INVALID',
      'recordSignature must be a base64url statement and signature.'
    );
  }
  let write: AccountRecordWrite;
  try {
    write = decodeAccountRecordWrite(statement);
  } catch {
    return SIGNATURE_INVALID;
  }
  if (
    write.userId !== userId ||
    write.record !== expected.record ||
    write.expectedRevision !== expected.expectedRevision ||
    toHex(write.contentHash) !==
      toHex(await accountRecordContentHash(expected.content, expected.mac))
  ) {
    return SIGNATURE_INVALID;
  }
  let signer: Awaited<ReturnType<typeof requireCertifiedAccountSigner>>;
  try {
    signer = await requireCertifiedAccountSigner(
      db,
      userId,
      write.signerKeyHash
    );
  } catch (error) {
    const routeError = error as { status?: unknown; code?: unknown };
    if (
      typeof routeError.status === 'number' &&
      typeof routeError.code === 'string'
    ) {
      return refusal(
        403,
        'E2EE_DEVICE_NOT_CERTIFIED',
        'Only a device certified in your device list can save encrypted account settings.'
      );
    }
    throw error;
  }
  const hybrid =
    signature.byteLength === HYBRID_SIGNATURE_BYTES &&
    signature[0] === HYBRID_SIGNATURE_VERSION;
  try {
    if (signer.postFloor) {
      // After the floor an account-scoped statement is hybrid signed by a
      // device whose post-quantum keys the list certifies; a pending device
      // (none certified) cannot sign one.
      if (!hybrid) {
        return refusal(
          400,
          PQ_FLOOR_HYBRID_REQUIRED_CODE,
          'This account uses post-quantum keys: this change must be signed with this device’s post-quantum key. Reload OpenZCAD and try again.'
        );
      }
      if (!signer.pq) {
        return refusal(
          403,
          'E2EE_DEVICE_NOT_CERTIFIED',
          'This device has no post-quantum keys in your device list, so it cannot save encrypted account settings.'
        );
      }
      const mlDsaPublicKey = await storedMlDsaPublicKey(
        db,
        userId,
        signer.generation,
        signer.pq.mlDsaKeyHash
      );
      if (!mlDsaPublicKey) {
        // The append that certified it stored the record; never expected.
        throw new Error("The signer's certified ML-DSA key has no record");
      }
      await verifyHybridAccountRecordWrite(
        { statement, signature },
        signer.signingKey,
        mlDsaPublicKey
      );
    } else {
      if (hybrid) {
        return refusal(
          400,
          'E2EE_REQUEST_INVALID',
          'A write is hybrid signed only after the account switches to post-quantum keys.'
        );
      }
      await verifyAccountRecordWrite(
        { statement, signature },
        signer.signingKey
      );
    }
  } catch (error) {
    if (isE2eeError(error)) {
      return SIGNATURE_INVALID;
    }
    throw error;
  }
  // Signed for the account key the newest list names: one a rotation has
  // since retired is stale, whoever signed it.
  if (
    toHex(write.accountKeyCommitment) !== toHex(signer.accountKeyCommitment)
  ) {
    return expected.record === 'project-preferences'
      ? { refusal: STALE_PREFERENCE_KEY }
      : refusal(
          409,
          ACCOUNT_RECORD_KEY_STALE_CODE,
          'Your account key changed since this was saved. Reload and try again.'
        );
  }
  return { reset: write.reset, fence: deviceListUnchanged(userId, signer) };
}
