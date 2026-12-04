import {
  ByteReader,
  ByteWriter,
  concatBytes,
  copyBytes,
  equalBytes,
  isUint,
  type Bytes
} from './bytes';
import { publicKeyHash } from './codes';
import {
  isHash,
  isRawPublicKey,
  readId,
  signStatement,
  statementValid,
  verifyingKey,
  writeId,
  type SignedStatement
} from './devices';
import { E2eeError, type E2eeErrorCode } from './errors';
import { HASH_BYTES, MAX_ID_BYTES, isEnvelopeId } from './header';
import { sha256 } from './primitives';
import type { SigningPrivateKey } from './external-keys';

/**
 * A certified device's consent to one write of an account record the
 * Worker stores but cannot open (#2667 questions 4 and 9): the sealed
 * settings record, or the "Encrypt new projects" preference record and its
 * MAC. Both are authenticated under the account key, which the Worker
 * never holds, so before this statement a session alone could store any
 * bytes shaped like one, a forged maximum-sequence record included. Now
 * the Worker stores such a record only with this statement, signed by a
 * device its newest device list certifies (version 1 before the account's
 * post-quantum floor, hybrid after it, as for every account-scoped kind).
 *
 * The statement is a write-time authorization and is not stored: readers
 * still authenticate the record itself under the account key. It binds the
 * exact bytes stored (`contentHash`), the account, which record, and for
 * settings the Worker revision the write replaces, so a signature that
 * leaked once cannot land again after anything else was written. It also
 * binds the commitment of the account key the record is authenticated
 * under, which the Worker checks against its newest device list: a write
 * signed before an account-key rotation cannot land after it, even when
 * its signer is still certified and the record names no key of its own (a
 * classical preference record).
 */

export const ACCOUNT_RECORD_WRITE_VERSION_1 = 1;

const MAGIC = Uint8Array.of(0x4f, 0x5a, 0x55); // "OZU"

/** Which stored account record a write replaces. */
export type AccountRecordWriteTarget = 'settings' | 'project-preferences';

const TARGET_CODES: Readonly<Record<AccountRecordWriteTarget, number>> = {
  settings: 1,
  'project-preferences': 2
};

export interface AccountRecordWrite {
  readonly userId: string;
  readonly record: AccountRecordWriteTarget;
  /**
   * The Worker revision the write replaces: the settings row's
   * `expectedRevision`. Always 0 for project preferences, whose record
   * carries its own sequence.
   */
  readonly expectedRevision: number;
  /**
   * An explicit, user-confirmed reset of the account's sealed settings
   * (question 9): it may replace a stored record of any sequence. Settings
   * only.
   */
  readonly reset: boolean;
  /** `accountRecordContentHash` of exactly what is stored. */
  readonly contentHash: Uint8Array;
  /** `publicKeyHash` of the signing device's P-256 key. */
  readonly signerKeyHash: Uint8Array;
  /**
   * `accountKeyCommitment` of the account key the record is sealed or
   * MAC'd under: the key the newest device list names when it is stored.
   */
  readonly accountKeyCommitment: Uint8Array;
}

/** Largest canonical statement. */
export const MAX_ACCOUNT_RECORD_WRITE_BYTES =
  3 + 1 + 1 + MAX_ID_BYTES + 1 + 8 + 1 + HASH_BYTES + HASH_BYTES + HASH_BYTES;

/**
 * What a write statement names as its content: SHA-256 of the sealed
 * settings record, or of the preference record followed by its 32-byte MAC
 * (the record is canonical and the MAC fixed-length, so the split is
 * unambiguous).
 */
export async function accountRecordContentHash(
  record: Uint8Array,
  mac?: Uint8Array
): Promise<Bytes> {
  if (
    !(record instanceof Uint8Array) ||
    (mac !== undefined && !(mac instanceof Uint8Array))
  ) {
    throw new E2eeError('invalid-argument', 'Expected record bytes');
  }
  return sha256(mac === undefined ? record : concatBytes(record, mac));
}

function check(value: AccountRecordWrite, code: E2eeErrorCode): void {
  const fail: (message: string) => never = (message) => {
    throw new E2eeError(code, message);
  };
  if (value === null || typeof value !== 'object') {
    fail('Expected an account record write');
  }
  if (!isEnvelopeId(value.userId)) fail('userId is not an id');
  if (!Object.prototype.hasOwnProperty.call(TARGET_CODES, value.record)) {
    fail('record must be settings or project-preferences');
  }
  if (!isUint(value.expectedRevision, Number.MAX_SAFE_INTEGER)) {
    fail('expectedRevision must be a non-negative integer');
  }
  if (typeof value.reset !== 'boolean') fail('reset must be a boolean');
  if (
    value.record === 'project-preferences' &&
    (value.expectedRevision !== 0 || value.reset)
  ) {
    fail('A preference write names no revision and is never a reset');
  }
  if (!isHash(value.contentHash)) fail('contentHash must be 32 bytes');
  if (!isHash(value.signerKeyHash)) fail('signerKeyHash must be 32 bytes');
  if (!isHash(value.accountKeyCommitment)) {
    fail('accountKeyCommitment must be 32 bytes');
  }
}

/**
 * Canonical bytes: `"OZU" | u8 1 | u8 length + user id | u8 record (1
 * settings, 2 project preferences) | u64 expectedRevision | u8 reset (0|1)
 * | 32-byte content hash | 32-byte signer key hash | 32-byte account key
 * commitment`.
 */
export function encodeAccountRecordWrite(value: AccountRecordWrite): Bytes {
  check(value, 'invalid-argument');
  const writer = new ByteWriter()
    .bytes(MAGIC)
    .u8(ACCOUNT_RECORD_WRITE_VERSION_1);
  writeId(writer, value.userId);
  return writer
    .u8(TARGET_CODES[value.record])
    .u64(value.expectedRevision)
    .u8(value.reset ? 1 : 0)
    .bytes(value.contentHash)
    .bytes(value.signerKeyHash)
    .bytes(value.accountKeyCommitment)
    .finish();
}

/** Decodes canonical statement bytes; anything else is `malformed`. */
export function decodeAccountRecordWrite(
  bytes: Uint8Array
): AccountRecordWrite {
  if (!(bytes instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'Statement must be a Uint8Array');
  }
  if (bytes.byteLength > MAX_ACCOUNT_RECORD_WRITE_BYTES) {
    throw new E2eeError('limit-exceeded', 'Account record write is too large');
  }
  const reader = new ByteReader(bytes, 'Account record write');
  if (!equalBytes(reader.bytes(3), MAGIC)) {
    throw new E2eeError('malformed', 'Not an account record write');
  }
  const version = reader.u8();
  if (version !== ACCOUNT_RECORD_WRITE_VERSION_1) {
    throw new E2eeError(
      'unsupported-version',
      `Account record write version ${version} is not supported`
    );
  }
  const userId = readId(reader);
  const code = reader.u8();
  const record = (Object.keys(TARGET_CODES) as AccountRecordWriteTarget[]).find(
    (target) => TARGET_CODES[target] === code
  );
  if (!record) {
    throw new E2eeError('malformed', 'Unknown account record');
  }
  const expectedRevision = reader.u64();
  const resetByte = reader.u8();
  if (resetByte > 1) throw new E2eeError('malformed', 'reset is 0 or 1');
  const contentHash = copyBytes(reader.bytes(HASH_BYTES));
  const signerKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const accountKeyCommitment = copyBytes(reader.bytes(HASH_BYTES));
  reader.end();
  const value: AccountRecordWrite = {
    userId,
    record,
    expectedRevision,
    reset: resetByte === 1,
    contentHash,
    signerKeyHash,
    accountKeyCommitment
  };
  check(value, 'malformed');
  if (!equalBytes(encodeAccountRecordWrite(value), bytes)) {
    throw new E2eeError(
      'malformed',
      'Account record write is not in canonical form'
    );
  }
  return value;
}

/**
 * Signs a write with a device's P-256 key (version 1), for an account
 * before its post-quantum floor. After the floor the hybrid form
 * (`signHybridAccountRecordWrite`, post-quantum entry) is required.
 */
export async function signAccountRecordWrite(
  deviceKey: SigningPrivateKey,
  value: AccountRecordWrite
): Promise<SignedStatement> {
  const statement = encodeAccountRecordWrite(value);
  return {
    statement,
    signature: await signStatement(deviceKey, 'account record write', statement)
  };
}

/**
 * Checks a version 1 write statement against the device key it names:
 * `signingKey` (the certified device's raw P-256 key) must hash to
 * `signerKeyHash`, and the signature must verify. Returns the decoded
 * statement; throws `E2eeError` otherwise (`context-mismatch` for another
 * key, `malformed` or `unsupported-version` for bytes, and a false
 * signature as `context-mismatch` too).
 */
export async function verifyAccountRecordWrite(
  signed: SignedStatement,
  signingKey: Uint8Array
): Promise<AccountRecordWrite> {
  if (
    signed === null ||
    typeof signed !== 'object' ||
    !(signed.statement instanceof Uint8Array) ||
    !(signed.signature instanceof Uint8Array)
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Not a signed account record write'
    );
  }
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const value = decodeAccountRecordWrite(statement);
  if (!isRawPublicKey(signingKey)) {
    throw new E2eeError('invalid-argument', 'Expected a raw P-256 key');
  }
  if (!equalBytes(await publicKeyHash(signingKey), value.signerKeyHash)) {
    throw new E2eeError('context-mismatch', 'Signed by another device');
  }
  const { key } = await verifyingKey(signingKey);
  if (
    !(await statementValid(key, 'account record write', statement, signature))
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The account record write signature is not valid'
    );
  }
  return value;
}
