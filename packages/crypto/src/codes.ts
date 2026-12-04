import {
  ByteWriter,
  asBytes,
  copyBytes,
  equalBytes,
  fromBase32,
  isUint,
  label,
  toBase32,
  toDigitGroups,
  toHex,
  type Bytes
} from './bytes';
import { E2eeError } from './errors';
import { HASH_BYTES, isEnvelopeId } from './header';
import { P256_PUBLIC_KEY_BYTES } from './keys';
import {
  KEY_BYTES,
  isOperationStop,
  primitivesFor,
  sha256,
  subtle,
  systemRandom,
  type GuardOptions,
  type RandomSource
} from './primitives';

// --- Asset de-duplication -------------------------------------------------

/**
 * A fresh random per-project dedupe secret. It is not derived from the
 * project key, so dedupe hashes stay stable across key epochs: carry it
 * into each new epoch wrapped under that epoch's project key
 * (`wrapKey`, purpose `dedupe-secret`).
 */
export function generateAssetDedupeSecret(): Bytes {
  return systemRandom(KEY_BYTES);
}

/** The HMAC-SHA256 key for a project's dedupe secret (non-extractable). */
export async function importAssetDedupeSecret(
  secret: Uint8Array
): Promise<CryptoKey> {
  if (!(secret instanceof Uint8Array) || secret.byteLength !== KEY_BYTES) {
    throw new E2eeError('invalid-argument', 'A dedupe secret is 32 bytes');
  }
  return subtle().importKey(
    'raw',
    asBytes(secret),
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign']
  );
}

/**
 * Lowercase hex HMAC-SHA256 of an asset's plaintext: an index value stored
 * beside the content blob, never inside an envelope. Equal content in one
 * project dedupes across epochs; the server cannot test for a known file.
 */
export async function assetDedupeHash(
  dedupeKey: CryptoKey,
  content: Uint8Array
): Promise<string> {
  // WebCrypto uses the hash bound into the key, so a SHA-1 HMAC key would
  // silently yield a different, incompatible index.
  const algorithm = dedupeKey?.algorithm as HmacKeyAlgorithm | undefined;
  if (
    algorithm?.name !== 'HMAC' ||
    algorithm.hash?.name !== 'SHA-256' ||
    // A shorter key would let the server enumerate the secret and test
    // for known files; require the 256 bits importAssetDedupeSecret uses.
    algorithm.length !== KEY_BYTES * 8 ||
    !dedupeKey.usages.includes('sign')
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a 256-bit HMAC-SHA-256 signing key from importAssetDedupeSecret'
    );
  }
  return toHex(
    new Uint8Array(await subtle().sign('HMAC', dedupeKey, asBytes(content)))
  );
}

// --- Key hashes and the codes people compare ------------------------------

/**
 * A raw key people will verify must be a real P-256 point: otherwise a
 * fingerprint or approval code could vouch for bytes that no import accepts.
 * WebCrypto checks that the point lies on the curve. Returns the snapshot
 * it validated (copied before the first `await`), which is what callers
 * hash, so a caller editing its array meanwhile cannot slip other bytes in.
 */
async function validPublicKey(
  raw: Uint8Array,
  what = 'Public key',
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  const refuse = (cause?: unknown): never => {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError(
      'invalid-argument',
      `${what} must be a 65-byte uncompressed P-256 point`,
      cause === undefined ? undefined : { cause }
    );
  };
  if (
    !(raw instanceof Uint8Array) ||
    raw.byteLength !== P256_PUBLIC_KEY_BYTES ||
    raw[0] !== 0x04
  ) {
    refuse();
  }
  const bytes = copyBytes(raw);
  try {
    await p.subtle.importKey(
      'raw',
      bytes,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );
  } catch (cause) {
    refuse(cause);
  }
  return bytes;
}

/**
 * The full 256-bit hash of one or more raw public keys: a member's
 * encryption and signing keys in that order, or one device key. This is
 * what a QR code carries, what a verified pin records, and,
 * through `formatComparisonCode`, what people compare. It is never
 * shortened: a truncated hash of a key the server can see invites grinding.
 */
export async function publicKeyHash(
  publicKeys: Uint8Array | readonly Uint8Array[],
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  const keys =
    publicKeys instanceof Uint8Array ? [publicKeys] : [...publicKeys];
  if (keys.length === 0 || keys.length > 255) {
    throw new E2eeError(
      'invalid-argument',
      'A key hash covers 1..255 public keys'
    );
  }
  const writer = new ByteWriter()
    .bytes(label('v1 public key hash'))
    .u8(keys.length);
  // Start every validation now: each copies its key before its first
  // await, so no key can be swapped while an earlier one is checked.
  for (const key of await Promise.all(
    keys.map((key) => validPublicKey(key, undefined, p))
  )) {
    writer.bytes(key);
  }
  return sha256(writer.finish(), p);
}

/**
 * A 256-bit hash as 40 digits in eight groups of five (132.9 bits), the
 * form shown for fingerprints and project state codes.
 */
export function formatComparisonCode(hash: Uint8Array): string {
  if (!(hash instanceof Uint8Array) || hash.byteLength !== HASH_BYTES) {
    throw new E2eeError(
      'invalid-argument',
      'Comparison codes come from a 32-byte hash'
    );
  }
  return toDigitGroups(hash);
}

/**
 * The fingerprint people verify for a user: the hash of their long-term
 * identity key, which survives device changes and key rotation. Show
 * `code`; `hash` is the QR form and the value a verified pin records.
 */
export async function identityFingerprint(
  identityPublicKey: Uint8Array
): Promise<{ hash: Bytes; code: string }> {
  const hash = await publicKeyHash(identityPublicKey);
  return { hash, code: formatComparisonCode(hash) };
}

/**
 * What two people compare to verify a contact: the contact's identity key
 * together with their current device-list head, so a server cannot pair the
 * right identity with an old device list. Show `code`; `hash` is the QR
 * payload. The verifier pins the head with the identity.
 */
export async function contactVerificationCode(
  identityPublicKey: Uint8Array,
  deviceListHead: Uint8Array
): Promise<{ hash: Bytes; code: string }> {
  if (
    !(deviceListHead instanceof Uint8Array) ||
    deviceListHead.byteLength !== HASH_BYTES
  ) {
    throw new E2eeError('invalid-argument', 'deviceListHead must be 32 bytes');
  }
  const head = copyBytes(deviceListHead);
  const hash = await sha256(
    new ByteWriter()
      .bytes(label('v1 contact verification'))
      .bytes(await publicKeyHash(identityPublicKey))
      .bytes(head)
      .finish()
  );
  return { hash, code: formatComparisonCode(hash) };
}

export interface ProjectStateInput {
  /** `versionHash` of the newest version. */
  readonly versionHash: Uint8Array;
  readonly documentVersion: number;
  /** Identity key hash of the member who signed that version. */
  readonly signerKeyHash: Uint8Array;
}

/**
 * The project state code members compare outside OpenZCAD to detect a
 * split view or rollback, which version chains alone cannot (they give
 * fork consistency only). Show `code`; `hash` is the QR form.
 */
export async function projectStateCode(
  input: ProjectStateInput
): Promise<{ hash: Bytes; code: string }> {
  for (const [name, value] of [
    ['versionHash', input.versionHash],
    ['signerKeyHash', input.signerKeyHash]
  ] as const) {
    if (!(value instanceof Uint8Array) || value.byteLength !== HASH_BYTES) {
      throw new E2eeError('invalid-argument', `${name} must be 32 bytes`);
    }
  }
  if (!isUint(input.documentVersion, Number.MAX_SAFE_INTEGER)) {
    throw new E2eeError(
      'invalid-argument',
      'documentVersion must be a safe integer'
    );
  }
  const hash = await sha256(
    new ByteWriter()
      .bytes(label('v1 project state'))
      .bytes(input.versionHash)
      .u64(input.documentVersion)
      .bytes(input.signerKeyHash)
      .finish()
  );
  return { hash, code: formatComparisonCode(hash) };
}

/** RFC 9420 §8.7: the KDF's output size, 32 bytes on SHA-256 suites. */
export const MIN_EPOCH_AUTHENTICATOR_BYTES = 32;
export const MAX_EPOCH_AUTHENTICATOR_BYTES = 64;

/**
 * What a project envelope's header carries as `epochBindingHash`:
 * `SHA-256(label "v1 epoch binding" | u8 length + project id | u32 key epoch
 * | u8 length + epoch authenticator)`. The authenticator is the MLS
 * `epoch_authenticator` of the epoch whose exported project key the version
 * is written under, so a version names one epoch of one group, and a reader
 * holding that epoch's record recomputes the binding.
 */
export async function epochBinding(
  projectId: string,
  keyEpoch: number,
  epochAuthenticator: Uint8Array
): Promise<Bytes> {
  if (!isEnvelopeId(projectId)) {
    throw new E2eeError(
      'invalid-argument',
      'projectId must be a printable ASCII id'
    );
  }
  if (!isUint(keyEpoch, 0xffffffff)) {
    throw new E2eeError('invalid-argument', 'keyEpoch must be a u32');
  }
  if (
    !(epochAuthenticator instanceof Uint8Array) ||
    epochAuthenticator.byteLength < MIN_EPOCH_AUTHENTICATOR_BYTES ||
    epochAuthenticator.byteLength > MAX_EPOCH_AUTHENTICATOR_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      `An epoch authenticator is ${MIN_EPOCH_AUTHENTICATOR_BYTES}..${MAX_EPOCH_AUTHENTICATOR_BYTES} bytes`
    );
  }
  const id = new TextEncoder().encode(projectId);
  return sha256(
    new ByteWriter()
      .bytes(label('v1 epoch binding'))
      .u8(id.byteLength)
      .bytes(id)
      .u32(keyEpoch)
      .u8(epochAuthenticator.byteLength)
      .bytes(copyBytes(epochAuthenticator))
      .finish()
  );
}

// --- Device approval ------------------------------------------------------

/**
 * The keys a device approval authenticates. A new device has two public
 * keys, its signing key and its unlock key, and both must be bound together:
 * binding only one would let a server swap the other. Pass them as an array
 * (signing key first) and the exchange covers `pk_new =
 * publicKeyHash([signing, unlock])`, the full 256-bit hash; a single raw key
 * is covered as itself.
 */
export type DeviceApprovalKeys =
  Uint8Array | readonly Uint8Array[] | DeviceApprovalKeysHash;

/**
 * A precomputed `pk_new` for a device whose keys are not all P-256: after
 * the PQ floor, the version 2 `deviceKeysHash` (`deviceKeysHashV2` of
 * `@openzcad/crypto/post-quantum`) over its signing, unlock, ML-DSA and
 * ML-KEM public keys (ADR-024, Per-account switch and the PQ floor). It is
 * bound exactly as the 32-byte hash of a key array is; its own domain label
 * keeps the two from colliding.
 */
export interface DeviceApprovalKeysHash {
  readonly keysHash: Uint8Array;
}

function isKeysHashForm(keys: unknown): keys is DeviceApprovalKeysHash {
  return (
    typeof keys === 'object' &&
    keys !== null &&
    !Array.isArray(keys) &&
    !(keys instanceof Uint8Array) &&
    'keysHash' in keys
  );
}

/** A private copy of a precomputed 32-byte `pk_new`. */
function validKeysHash(keys: DeviceApprovalKeysHash, what: string): Bytes {
  const hash = keys.keysHash;
  if (!(hash instanceof Uint8Array) || hash.byteLength !== HASH_BYTES) {
    throw new E2eeError('invalid-argument', `${what} hash must be 32 bytes`);
  }
  return copyBytes(hash);
}

/**
 * The bytes an approval exchange binds for `keys`: a single raw key as
 * itself (65 bytes), the 32-byte `publicKeyHash` of a key array, or a
 * precomputed 32-byte `pk_new`. A raw key's length differs from a hash's,
 * so those never collide; the two hash forms carry distinct domain labels.
 */
async function approvalKeyBytes(
  keys: DeviceApprovalKeys,
  what: string
): Promise<Bytes> {
  if (keys instanceof Uint8Array) return validPublicKey(keys, what);
  if (isKeysHashForm(keys)) return validKeysHash(keys, what);
  if (!Array.isArray(keys)) {
    throw new E2eeError(
      'invalid-argument',
      `${what} must be a public key or an array of them`
    );
  }
  return publicKeyHash(keys);
}

/**
 * `pk_new` for a new device: the full hash of its signing and unlock public
 * keys, what its QR code carries and what the approver checks.
 */
export async function deviceKeysHash(
  signingPublicKey: Uint8Array,
  unlockPublicKey: Uint8Array,
  options?: GuardOptions
): Promise<Bytes> {
  return publicKeyHash([signingPublicKey, unlockPublicKey], options);
}

/**
 * Scan form: the new device shows `publicKeyHash` of its keys as a QR code;
 * the approving device wraps the account key only if the keys the server
 * delivered hash to the scanned value. Pass the device's key array, or a
 * single key for a one-key device.
 */
export async function verifyScannedDeviceKey(
  deviceKeys: DeviceApprovalKeys,
  scannedHash: Uint8Array
): Promise<boolean> {
  if (!(scannedHash instanceof Uint8Array)) {
    throw new E2eeError(
      'invalid-argument',
      'Scanned hash must be a Uint8Array'
    );
  }
  // A scan of the wrong length can never match; copy only a real one.
  const scanned =
    scannedHash.byteLength === HASH_BYTES ? copyBytes(scannedHash) : null;
  const hash = isKeysHashForm(deviceKeys)
    ? validKeysHash(deviceKeys, 'Device key')
    : await publicKeyHash(
        deviceKeys instanceof Uint8Array ? deviceKeys : [...deviceKeys]
      );
  return scanned !== null && equalBytes(hash, scanned);
}

/**
 * Compare form, a commitment-based short authentication string:
 *
 * 1. New device: `commitDeviceApproval(newDeviceKeys)`; sends its keys and
 *    `commitment`, keeps `nonce` back.
 * 2. Approving device: sends its own public key and `createApprovalNonce()`.
 * 3. New device: having received those, reveals `nonce`.
 * 4. Approving device: `verifyDeviceApprovalCommitment` must hold.
 * 5. Both show `deviceApprovalCode(...)`; the user approves only if equal.
 *
 * The commitment fixes the new side's keys and nonce before the server sees
 * the approver's, so it cannot grind; a substituted key matches with
 * probability 10⁻⁶ per visible attempt.
 */
export interface DeviceApprovalCommitment {
  readonly nonce: Bytes;
  readonly commitment: Bytes;
}

/** A private copy of a 32-byte nonce. */
function validNonce(nonce: Uint8Array, what: string): Bytes {
  if (!(nonce instanceof Uint8Array) || nonce.byteLength !== KEY_BYTES) {
    throw new E2eeError('invalid-argument', `${what} must be 32 bytes`);
  }
  return copyBytes(nonce);
}

async function commitmentFor(
  newDeviceKeys: DeviceApprovalKeys,
  nonce: Uint8Array
): Promise<Bytes> {
  const nonceBytes = validNonce(nonce, 'New device nonce');
  const key = await approvalKeyBytes(newDeviceKeys, 'New device key');
  return sha256(
    new ByteWriter()
      .bytes(label('v1 device approval commitment'))
      .bytes(key)
      .bytes(nonceBytes)
      .finish()
  );
}

/** @internal Tests inject the nonce; production uses `commitDeviceApproval`. */
export async function commitDeviceApprovalWith(
  newDeviceKeys: DeviceApprovalKeys,
  random: RandomSource
): Promise<DeviceApprovalCommitment> {
  const nonce = random(KEY_BYTES);
  return { nonce, commitment: await commitmentFor(newDeviceKeys, nonce) };
}

export async function commitDeviceApproval(
  newDeviceKeys: DeviceApprovalKeys
): Promise<DeviceApprovalCommitment> {
  return commitDeviceApprovalWith(newDeviceKeys, systemRandom);
}

export function createApprovalNonce(): Bytes {
  return systemRandom(KEY_BYTES);
}

export async function verifyDeviceApprovalCommitment(
  newDeviceKeys: DeviceApprovalKeys,
  newDeviceNonce: Uint8Array,
  commitment: Uint8Array
): Promise<boolean> {
  if (!(commitment instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'Commitment must be a Uint8Array');
  }
  // A commitment of the wrong length can never match; copy only a real one.
  const expected =
    commitment.byteLength === HASH_BYTES ? copyBytes(commitment) : null;
  const actual = await commitmentFor(newDeviceKeys, newDeviceNonce);
  return expected !== null && equalBytes(actual, expected);
}

export interface DeviceApprovalCodeInput {
  /** The new device's key array (signing, unlock), or a single raw key. */
  readonly newDevicePublicKey: DeviceApprovalKeys;
  readonly approverPublicKey: Uint8Array;
  readonly newDeviceNonce: Uint8Array;
  readonly approverNonce: Uint8Array;
}

/** Six digits from H(pk_new ‖ pk_app ‖ n_new ‖ n_app), shown as `123 456`. */
export async function deviceApprovalCode(
  input: DeviceApprovalCodeInput
): Promise<string> {
  const newDeviceNonce = validNonce(input.newDeviceNonce, 'New device nonce');
  const approverNonce = validNonce(input.approverNonce, 'Approver nonce');
  const newDeviceKey = approvalKeyBytes(
    input.newDevicePublicKey,
    'New device key'
  );
  const approverKey = validPublicKey(input.approverPublicKey, 'Approver key');
  // Every key is copied above, before anything is awaited.
  const [newKey, approver] = await Promise.all([newDeviceKey, approverKey]);
  const digest = await sha256(
    new ByteWriter()
      .bytes(label('v1 device approval code'))
      .bytes(newKey)
      .bytes(approver)
      .bytes(newDeviceNonce)
      .bytes(approverNonce)
      .finish()
  );
  const value = new DataView(digest.buffer).getUint32(0) % 1_000_000;
  const digits = value.toString().padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

// --- Recovery key ---------------------------------------------------------

const RECOVERY_CHECKSUM_BYTES = 3;

/**
 * Formats a 32-byte recovery secret as 56 Crockford base32 characters in
 * hyphenated groups of four: 256 secret bits and a 24-bit SHA-256 checksum
 * that catches typing mistakes before an unlock attempt.
 */
export async function formatRecoveryKey(secret: Uint8Array): Promise<string> {
  if (!(secret instanceof Uint8Array) || secret.byteLength !== KEY_BYTES) {
    throw new E2eeError('invalid-argument', 'Recovery secret must be 32 bytes');
  }
  // Checksum and encode one copy: an edit mid-hash must not yield a key
  // that `parseRecoveryKey` rejects.
  secret = copyBytes(secret);
  const checksum = (await sha256(secret)).subarray(0, RECOVERY_CHECKSUM_BYTES);
  const payload = new Uint8Array(KEY_BYTES + RECOVERY_CHECKSUM_BYTES);
  payload.set(secret);
  payload.set(checksum, KEY_BYTES);
  return toBase32(payload).match(/.{4}/g)!.join('-');
}

/** Parses a typed recovery key; spaces, hyphens and case do not matter. */
export async function parseRecoveryKey(text: string): Promise<Bytes> {
  if (typeof text !== 'string') {
    throw new E2eeError('invalid-argument', 'Recovery key must be text');
  }
  // A key is 69 characters (14 groups of four); allow generous spacing,
  // but refuse anything far longer before normalising it.
  if (text.length > 256) {
    throw new E2eeError('malformed', 'Recovery key is too long');
  }
  const payload = fromBase32(
    text.replace(/[\s-]/g, ''),
    KEY_BYTES + RECOVERY_CHECKSUM_BYTES
  );
  const secret = payload.slice(0, KEY_BYTES);
  const checksum = (await sha256(secret)).subarray(0, RECOVERY_CHECKSUM_BYTES);
  if (!equalBytes(checksum, payload.subarray(KEY_BYTES))) {
    throw new E2eeError('malformed', 'Recovery key checksum does not match');
  }
  return secret;
}

export async function generateRecoveryKey(): Promise<{
  secret: Bytes;
  formatted: string;
}> {
  const secret = systemRandom(KEY_BYTES);
  return { secret, formatted: await formatRecoveryKey(secret) };
}
