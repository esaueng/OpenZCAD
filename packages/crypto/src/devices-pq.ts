/**
 * ADR-024 stage (b) account records (Hybrid signatures; Per-account switch
 * and the PQ floor; Per-credential migration; README, Post-quantum account
 * records): device-list format version 4, content-addressed post-quantum
 * public-key records, the PQ key announcement, the hybrid forms of the
 * account-scoped `devices.ts` statements, and the floor rule that decides
 * which form a reader accepts.
 *
 * Its own module, reached only through `@openzcad/crypto/post-quantum`,
 * because it verifies hybrid signatures and so imports ML-DSA; the package
 * index keeps the version 1 formats only. Nothing in the application calls
 * it yet, and every existing format is unchanged.
 */

import {
  ByteReader,
  ByteWriter,
  concatBytes,
  copyBytes,
  equalBytes,
  isUint,
  label,
  snapshotBytes,
  toHex,
  utf8,
  type Bytes
} from './bytes';
import { publicKeyHash } from './codes';
import {
  DEVICE_LIST_MAGIC,
  GRANT_MAGIC,
  MAX_DEVICE_LIST_ENTRIES,
  MAX_DEVICE_LIST_ENTRY_BYTES,
  MAX_DEVICE_LIST_SIGNATURE_BYTES,
  MAX_U32,
  MAX_UNLOCK_TARGETS,
  REVOCATION_CODES,
  TARGET_CODES,
  TRANSITION_MAGIC,
  broken,
  byId,
  captureSignedEntries,
  checkEntry,
  checkPin,
  checkRevocationCutoffsContext,
  decodeDeviceListEntry,
  decodeRevocationCutoffs,
  encodeRevocationCutoffs,
  isHash,
  isRawPublicKey,
  kindFor,
  readDeviceLabel,
  readId,
  readOptionalHash,
  signStatement,
  statementValid,
  verifyDeviceApprovalGrant,
  verifyDeviceListChain,
  verifyIdentityTransition,
  verifyRevocationCutoffs,
  verifyingKey,
  writeId,
  writeOptionalHash,
  type DeviceApprovalContactsHead,
  type DeviceApprovalGrant,
  type DeviceListChainFormat,
  type DeviceListEntry,
  type DeviceListPin,
  type DeviceRecord,
  type IdentityTransition,
  type ListedDevice,
  type RevocationCutoffs,
  type SignedDeviceListEntry,
  type SignedStatement,
  type UnlockTarget,
  type VerifiedDeviceList
} from './devices';
import { E2eeError, type E2eeErrorCode } from './errors';
import type { SigningPrivateKey } from './external-keys';
import { HASH_BYTES, isEnvelopeId } from './header';
import {
  signHybrid,
  verifyHybrid,
  type HybridSigningKey,
  type HybridVerifyingKeys
} from './hybrid-signature';
import { P256_PUBLIC_KEY_BYTES } from './keys';
import { ML_DSA_65_PUBLIC_KEY_BYTES, snapshotMlDsaPublicKey } from './ml-dsa';
import { ML_KEM_768_PUBLIC_KEY_BYTES } from './ml-kem';
import { sha256 } from './primitives';

// --- Post-quantum public-key records ---------------------------------------

/** The post-quantum public keys a device list certifies by hash. */
export type PqKeyAlgorithm = 'ML-DSA-65' | 'ML-KEM-768';

export const PQ_PUBLIC_KEY_RECORD_VERSION_1 = 1;
const PQ_KEY_MAGIC = Uint8Array.of(0x4f, 0x5a, 0x51); // "OZQ"
const PQ_KEY_CODES: Record<PqKeyAlgorithm, number> = {
  'ML-DSA-65': 1,
  'ML-KEM-768': 2
};
const PQ_KEY_BYTES: Record<PqKeyAlgorithm, number> = {
  'ML-DSA-65': ML_DSA_65_PUBLIC_KEY_BYTES,
  'ML-KEM-768': ML_KEM_768_PUBLIC_KEY_BYTES
};
/** The 384·k bytes of the ML-KEM-768 encapsulation key's polynomials. */
const ML_KEM_768_POLYNOMIAL_BYTES = 384 * 3;
const ML_KEM_Q = 3329;

function isPqKeyAlgorithm(value: unknown): value is PqKeyAlgorithm {
  return typeof value === 'string' && Object.hasOwn(PQ_KEY_CODES, value);
}

/**
 * FIPS 203 §7.2 modulus check: every 12-bit coefficient of the
 * encapsulation key is below q, so `ByteEncode12(ByteDecode12(ek)) = ek`.
 */
function mlKemKeyCanonical(key: Uint8Array): boolean {
  for (let i = 0; i < ML_KEM_768_POLYNOMIAL_BYTES; i += 3) {
    const b0 = key[i]!;
    const b1 = key[i + 1]!;
    const b2 = key[i + 2]!;
    if ((b0 | ((b1 & 0x0f) << 8)) >= ML_KEM_Q) return false;
    if (((b1 >> 4) | (b2 << 4)) >= ML_KEM_Q) return false;
  }
  return true;
}

/** A copy of a public key of `algorithm`, checked before any await. */
function snapshotPqKey(
  algorithm: PqKeyAlgorithm,
  value: unknown,
  code: E2eeErrorCode
): Bytes {
  if (!(value instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'A public key is a Uint8Array');
  }
  if (value.byteLength !== PQ_KEY_BYTES[algorithm]) {
    throw new E2eeError(
      code,
      `An ${algorithm} public key is ${PQ_KEY_BYTES[algorithm]} bytes`
    );
  }
  const key = copyBytes(value);
  if (algorithm === 'ML-KEM-768' && !mlKemKeyCanonical(key)) {
    throw new E2eeError(
      code,
      'ML-KEM public key is not a valid ML-KEM-768 encapsulation key'
    );
  }
  return key;
}

/**
 * What a device list certifies and a record is addressed by:
 * `SHA-256(label "v1 <algorithm> public key hash" | public key)`, the
 * algorithm being `ML-DSA-65` or `ML-KEM-768`.
 */
export async function pqPublicKeyHash(
  algorithm: PqKeyAlgorithm,
  publicKey: Uint8Array
): Promise<Bytes> {
  if (!isPqKeyAlgorithm(algorithm)) {
    throw new E2eeError('invalid-argument', 'Unknown post-quantum algorithm');
  }
  const key = snapshotPqKey(algorithm, publicKey, 'invalid-argument');
  return pqKeyHashOf(algorithm, key);
}

function pqKeyHashOf(algorithm: PqKeyAlgorithm, key: Bytes): Promise<Bytes> {
  return sha256(concatBytes(label(`v1 ${algorithm} public key hash`), key));
}

/**
 * A post-quantum public key as stored and served:
 * `"OZQ" | u8 1 | u8 algorithm (1 ML-DSA-65, 2 ML-KEM-768) | public key`.
 * Content-addressed by `pqPublicKeyHash` of its key, the hash a device-list
 * entry or announcement names. An ML-KEM key must pass the FIPS 203
 * modulus check.
 */
export function encodePqPublicKeyRecord(
  algorithm: PqKeyAlgorithm,
  publicKey: Uint8Array
): Bytes {
  if (!isPqKeyAlgorithm(algorithm)) {
    throw new E2eeError('invalid-argument', 'Unknown post-quantum algorithm');
  }
  const key = snapshotPqKey(algorithm, publicKey, 'invalid-argument');
  return new ByteWriter()
    .bytes(PQ_KEY_MAGIC)
    .u8(PQ_PUBLIC_KEY_RECORD_VERSION_1)
    .u8(PQ_KEY_CODES[algorithm])
    .bytes(key)
    .finish();
}

/**
 * Checks a fetched record against the hash a verified list or announcement
 * certified and returns its public key. A record of another algorithm or
 * whose key hashes to anything else is `context-mismatch`: the server
 * served a key nobody certified. A record of the wrong length, or an ML-KEM
 * key that fails the modulus check, is `malformed`.
 */
export async function verifyPqPublicKeyRecord(
  record: Uint8Array,
  expected: { readonly algorithm: PqKeyAlgorithm; readonly keyHash: Uint8Array }
): Promise<Bytes> {
  if (!(record instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'A record is a Uint8Array');
  }
  const algorithm = expected?.algorithm;
  if (!isPqKeyAlgorithm(algorithm) || !isHash(expected.keyHash)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an algorithm and a 32-byte key hash'
    );
  }
  const keyHash = copyBytes(expected.keyHash);
  if (record.byteLength > 5 + ML_DSA_65_PUBLIC_KEY_BYTES) {
    throw new E2eeError('malformed', 'Post-quantum key record is too long');
  }
  const reader = new ByteReader(copyBytes(record), 'Post-quantum key record');
  if (!equalBytes(reader.bytes(3), PQ_KEY_MAGIC)) {
    throw new E2eeError('malformed', 'Not a post-quantum key record');
  }
  const version = reader.u8();
  if (version !== PQ_PUBLIC_KEY_RECORD_VERSION_1) {
    throw new E2eeError(
      'unsupported-version',
      `Post-quantum key record version ${version} is not supported`
    );
  }
  const found = kindFor(PQ_KEY_CODES, reader.u8(), 'post-quantum key');
  if (found !== algorithm) {
    throw new E2eeError(
      'context-mismatch',
      `The record holds an ${found} key, not ${algorithm}`
    );
  }
  const key = snapshotPqKey(
    algorithm,
    reader.bytes(PQ_KEY_BYTES[algorithm]),
    'malformed'
  );
  reader.end();
  if (!equalBytes(await pqKeyHashOf(algorithm, key), keyHash)) {
    throw new E2eeError(
      'context-mismatch',
      'The post-quantum key is not the certified one'
    );
  }
  return key;
}

/**
 * `pk_new` version 2, for a device approval after the floor: what the
 * comparison code and a version 3 grant cover, all four public keys of the
 * new device. `SHA-256(label "v2 device keys hash" | publicKeyHash(signing
 * key, unlock key) | pqPublicKeyHash(ML-DSA key) | pqPublicKeyHash(ML-KEM
 * key))`, so the two post-quantum hashes are the ones its list entry
 * certifies.
 */
export async function deviceKeysHashV2(keys: {
  readonly signingKey: Uint8Array;
  readonly unlockKey: Uint8Array;
  readonly mlDsaPublicKey: Uint8Array;
  readonly mlKemPublicKey: Uint8Array;
}): Promise<Bytes> {
  // Read every input before the first await.
  const mlDsa = snapshotPqKey(
    'ML-DSA-65',
    keys?.mlDsaPublicKey,
    'invalid-argument'
  );
  const mlKem = snapshotPqKey(
    'ML-KEM-768',
    keys.mlKemPublicKey,
    'invalid-argument'
  );
  const classical = publicKeyHash([keys.signingKey, keys.unlockKey]);
  return sha256(
    concatBytes(
      label('v2 device keys hash'),
      await classical,
      await pqKeyHashOf('ML-DSA-65', mlDsa),
      await pqKeyHashOf('ML-KEM-768', mlKem)
    )
  );
}

// --- Device-list format version 4 ------------------------------------------

/** Device-list format version 4: hybrid signed, with post-quantum hashes. */
export const DEVICE_LIST_VERSION_4 = 4;

/** The hashes of a device's post-quantum keys (`pqPublicKeyHash`). */
export interface PqDeviceKeyHashes {
  readonly mlDsaKeyHash: Uint8Array;
  readonly mlKemKeyHash: Uint8Array;
}

/** A device of a version 4 entry. */
export interface PqListedDevice extends ListedDevice {
  /**
   * Its post-quantum key hashes, or null for a **pending** device: one
   * that had not announced post-quantum keys at the switch. A pending
   * device stays listed and keeps what it holds, receives nothing new, and
   * its classical signatures of account-scoped kinds are refused for new
   * data.
   */
  readonly pq: PqDeviceKeyHashes | null;
}

/** An unlock target of a version 4 entry. */
export interface PqUnlockTarget extends UnlockTarget {
  /**
   * `pqPublicKeyHash` of the target's ML-KEM-768 key, or null for an
   * un-migrated credential (never the recovery key), which has only the
   * historical unlock.
   */
  readonly mlKemKeyHash: Uint8Array | null;
}

/** A head of the account's inner contacts chain, as pins name it. */
export interface PqContactsHead {
  readonly sequence: number;
  /** The inner entry hash, not the sealed outer record's. */
  readonly entryHash: Uint8Array;
}

/**
 * An un-migrated credential's Seal 1 `account-key` record that the floor
 * append retained: it holds the last pre-floor account key K₁.
 */
export interface HistoricalWrap {
  readonly targetId: string;
  /** `historicalWrapHash` of the retained Seal 1 record. */
  readonly recordHash: Uint8Array;
}

/** What only the floor entry (the first version 4 entry) carries. */
export interface PqFloorFields {
  /**
   * The account's contacts-list head at the switch; null when the list is
   * empty. Every later contacts entry must be hybrid signed.
   */
  readonly contactsHead: PqContactsHead | null;
  /** One per un-migrated unlock target, bound to the last pre-floor entry. */
  readonly historicalWraps: readonly HistoricalWrap[];
}

export interface PqDeviceListEntry extends DeviceListEntry {
  /** `pqPublicKeyHash` of the identity's ML-DSA-65 key; fixed per identity. */
  readonly identityMlDsaKeyHash: Uint8Array;
  readonly devices: readonly PqListedDevice[];
  readonly unlockTargets: readonly PqUnlockTarget[];
  /** Present exactly on the PQ floor, the identity's first version 4 entry. */
  readonly floor: PqFloorFields | null;
}

export function isPqDeviceListEntry(
  entry: DeviceListEntry
): entry is PqDeviceListEntry {
  return Object.hasOwn(entry, 'identityMlDsaKeyHash');
}

const FLOOR_ABSENT = 0;
const FLOOR_PRESENT = 1;
const ABSENT = 0;
const PRESENT = 1;

function checkPqEntry(entry: PqDeviceListEntry, code: E2eeErrorCode): void {
  const fail = (message: string): never => {
    throw new E2eeError(code, message);
  };
  checkEntry(entry, code);
  if (!isHash(entry.identityMlDsaKeyHash)) {
    fail('identityMlDsaKeyHash must be 32 bytes');
  }
  const pqHashes = new Set<string>([toHex(entry.identityMlDsaKeyHash)]);
  const claim = (hash: unknown, what: string): void => {
    if (!isHash(hash)) fail(`${what} must be 32 bytes`);
    const hex = toHex(hash as Uint8Array);
    if (pqHashes.has(hex)) fail('Every post-quantum key must be distinct');
    pqHashes.add(hex);
  };
  for (const device of entry.devices) {
    // The shared UTF-8 decoder drops a leading byte-order mark, so such a
    // label would not survive the canonical round trip a verifier makes.
    if (device.label.startsWith('\uFEFF')) {
      fail('A device label does not start with a byte-order mark');
    }
    if (device.pq === null) {
      if (entry.sequence === 0) fail('A first entry lists no pending device');
      continue;
    }
    if (typeof device.pq !== 'object') fail('Device pq must be hashes or null');
    claim(device.pq.mlDsaKeyHash, 'mlDsaKeyHash');
    claim(device.pq.mlKemKeyHash, 'mlKemKeyHash');
  }
  const unmigrated = new Set<string>();
  for (const target of entry.unlockTargets) {
    if (target.mlKemKeyHash === null) {
      if (target.kind === 'recovery-key') {
        fail('The recovery-key target is migrated at the floor');
      }
      if (entry.sequence === 0)
        fail('A first entry lists no un-migrated target');
      unmigrated.add(target.targetId);
      continue;
    }
    claim(target.mlKemKeyHash, 'mlKemKeyHash');
  }
  const floor = entry.floor;
  if (floor === null) {
    if (entry.sequence === 0) fail('A version 4 first entry is a PQ floor');
    return;
  }
  if (typeof floor !== 'object') fail('floor must be floor fields or null');
  const head = floor.contactsHead;
  if (head !== null) {
    if (entry.sequence === 0) {
      fail('A new identity starts with an empty contacts list');
    }
    if (
      typeof head !== 'object' ||
      !isUint(head.sequence, MAX_U32) ||
      !isHash(head.entryHash)
    ) {
      fail('A contacts head is a u32 sequence and a 32-byte hash');
    }
  }
  if (
    !Array.isArray(floor.historicalWraps) ||
    floor.historicalWraps.length > MAX_UNLOCK_TARGETS
  ) {
    fail('Too many historical wraps');
  }
  const wrapped = new Set<string>();
  for (const wrap of floor.historicalWraps) {
    if (!isEnvelopeId(wrap?.targetId)) fail('Historical wrap id is not an id');
    if (!isHash(wrap.recordHash)) fail('recordHash must be 32 bytes');
    if (!unmigrated.has(wrap.targetId) || wrapped.has(wrap.targetId)) {
      fail('A historical wrap names an un-migrated target once');
    }
    wrapped.add(wrap.targetId);
  }
  if (wrapped.size !== unmigrated.size) {
    fail('The floor names a historical wrap for every un-migrated target');
  }
}

function writePresence(writer: ByteWriter, hash: Uint8Array | null): void {
  writer.u8(hash === null ? ABSENT : PRESENT);
  if (hash !== null) writer.bytes(hash);
}

function readPresence(reader: ByteReader): Bytes | null {
  const flag = reader.u8();
  if (flag === ABSENT) return null;
  if (flag !== PRESENT) {
    throw new E2eeError('malformed', 'Presence flag is not 0 or 1');
  }
  return copyBytes(reader.bytes(HASH_BYTES));
}

/**
 * Canonical version 4 bytes: `"OZD" | u8 4 | u32 sequence | u8 (0|32) +
 * previous entry hash | u8 length + user id | u8 length + realm (0 for
 * none) | u64 issuedAt | u8 (0|32) + replaced identity key hash | 65-byte
 * encryption key | 32-byte account key commitment | 32-byte identity ML-DSA
 * key hash | u16 count + devices by id (u8 length + id, u8 length + UTF-8
 * label, 65-byte signing key, 65-byte unlock key, u64 addedAt, u8 0 pending
 * or 1 + 32-byte ML-DSA key hash + 32-byte ML-KEM key hash) | u16 count +
 * unlock targets by id (u8 kind, u8 length + id, 65-byte key, u64 addedAt,
 * u8 0 un-migrated or 1 + 32-byte ML-KEM key hash) | u16 count +
 * revocations by kind then id (u8 kind, u8 length + id, u8 length +
 * replacement device id, 0 for none) | u8 0, or 1 on the floor + u8 0 empty
 * contacts or 1 + u32 contacts sequence + 32-byte inner entry hash + u16
 * count + historical wraps by target id (u8 length + id, 32-byte record
 * hash)`.
 */
export function encodePqDeviceListEntry(entry: PqDeviceListEntry): Bytes {
  checkPqEntry(entry, 'invalid-argument');
  const writer = new ByteWriter()
    .bytes(DEVICE_LIST_MAGIC)
    .u8(DEVICE_LIST_VERSION_4)
    .u32(entry.sequence);
  writeOptionalHash(writer, entry.previousEntryHash);
  writeId(writer, entry.userId);
  writeId(writer, entry.realm ?? '');
  writer.u64(entry.issuedAt);
  writeOptionalHash(writer, entry.previousIdentityKeyHash);
  writer
    .bytes(entry.encryptionKey)
    .bytes(entry.accountKeyCommitment)
    .bytes(entry.identityMlDsaKeyHash)
    .u16(entry.devices.length);
  for (const device of [...entry.devices].sort((a, b) =>
    byId(a.deviceId, b.deviceId)
  )) {
    const labelBytes = utf8(device.label);
    writeId(writer, device.deviceId);
    writer
      .u8(labelBytes.byteLength)
      .bytes(labelBytes)
      .bytes(device.signingKey)
      .bytes(device.unlockKey)
      .u64(device.addedAt)
      .u8(device.pq === null ? ABSENT : PRESENT);
    if (device.pq !== null) {
      writer.bytes(device.pq.mlDsaKeyHash).bytes(device.pq.mlKemKeyHash);
    }
  }
  writer.u16(entry.unlockTargets.length);
  for (const target of [...entry.unlockTargets].sort((a, b) =>
    byId(a.targetId, b.targetId)
  )) {
    writer.u8(TARGET_CODES[target.kind]);
    writeId(writer, target.targetId);
    writer.bytes(target.publicKey).u64(target.addedAt);
    writePresence(writer, target.mlKemKeyHash);
  }
  writer.u16(entry.revoked.length);
  for (const revocation of [...entry.revoked].sort(
    (a, b) =>
      REVOCATION_CODES[a.kind] - REVOCATION_CODES[b.kind] || byId(a.id, b.id)
  )) {
    writer.u8(REVOCATION_CODES[revocation.kind]);
    writeId(writer, revocation.id);
    writeId(writer, revocation.replacedBy ?? '');
  }
  const floor = entry.floor;
  writer.u8(floor === null ? FLOOR_ABSENT : FLOOR_PRESENT);
  if (floor !== null) {
    writer.u8(floor.contactsHead === null ? ABSENT : PRESENT);
    if (floor.contactsHead !== null) {
      writer
        .u32(floor.contactsHead.sequence)
        .bytes(floor.contactsHead.entryHash);
    }
    writer.u16(floor.historicalWraps.length);
    for (const wrap of [...floor.historicalWraps].sort((a, b) =>
      byId(a.targetId, b.targetId)
    )) {
      writeId(writer, wrap.targetId);
      writer.bytes(wrap.recordHash);
    }
  }
  const bytes = writer.finish();
  if (bytes.byteLength > MAX_DEVICE_LIST_ENTRY_BYTES) {
    throw new E2eeError('limit-exceeded', 'Device list entry is too large');
  }
  return bytes;
}

/** Decodes canonical version 4 bytes; anything else is `malformed`. */
export function decodePqDeviceListEntry(bytes: Uint8Array): PqDeviceListEntry {
  if (!(bytes instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'Entry must be a Uint8Array');
  }
  if (bytes.byteLength > MAX_DEVICE_LIST_ENTRY_BYTES) {
    throw new E2eeError('limit-exceeded', 'Device list entry is too large');
  }
  const reader = new ByteReader(bytes, 'Device list entry');
  if (!equalBytes(reader.bytes(3), DEVICE_LIST_MAGIC)) {
    throw new E2eeError('malformed', 'Not a device list entry');
  }
  const version = reader.u8();
  if (version !== DEVICE_LIST_VERSION_4) {
    throw new E2eeError(
      'unsupported-version',
      `Device list version ${version} is not version 4`
    );
  }
  const sequence = reader.u32();
  const previousEntryHash = readOptionalHash(reader);
  const userId = readId(reader);
  const realm = readId(reader);
  const issuedAt = reader.u64();
  const previousIdentityKeyHash = readOptionalHash(reader);
  const encryptionKey = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
  const accountKeyCommitment = copyBytes(reader.bytes(HASH_BYTES));
  const identityMlDsaKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const devices: PqListedDevice[] = [];
  for (let count = reader.u16(); count > 0; count -= 1) {
    const deviceId = readId(reader);
    const deviceLabel = readDeviceLabel(reader);
    const signingKey = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
    const unlockKey = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
    const addedAt = reader.u64();
    const mlDsaKeyHash = readPresence(reader);
    devices.push({
      deviceId,
      label: deviceLabel,
      signingKey,
      unlockKey,
      addedAt,
      pq:
        mlDsaKeyHash === null
          ? null
          : { mlDsaKeyHash, mlKemKeyHash: copyBytes(reader.bytes(HASH_BYTES)) }
    });
  }
  const unlockTargets: PqUnlockTarget[] = [];
  for (let count = reader.u16(); count > 0; count -= 1) {
    const kind = kindFor(TARGET_CODES, reader.u8(), 'unlock target');
    unlockTargets.push({
      kind,
      targetId: readId(reader),
      publicKey: copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES)),
      addedAt: reader.u64(),
      mlKemKeyHash: readPresence(reader)
    });
  }
  const revoked: DeviceListEntry['revoked'][number][] = [];
  for (let count = reader.u16(); count > 0; count -= 1) {
    const kind = kindFor(REVOCATION_CODES, reader.u8(), 'revocation');
    const id = readId(reader);
    const replacedBy = readId(reader);
    revoked.push(replacedBy ? { kind, id, replacedBy } : { kind, id });
  }
  let floor: PqFloorFields | null = null;
  const floorFlag = reader.u8();
  if (floorFlag === FLOOR_PRESENT) {
    const headFlag = reader.u8();
    if (headFlag !== ABSENT && headFlag !== PRESENT) {
      throw new E2eeError('malformed', 'Contacts head flag is not 0 or 1');
    }
    const contactsHead =
      headFlag === PRESENT
        ? {
            sequence: reader.u32(),
            entryHash: copyBytes(reader.bytes(HASH_BYTES))
          }
        : null;
    const historicalWraps: HistoricalWrap[] = [];
    for (let count = reader.u16(); count > 0; count -= 1) {
      historicalWraps.push({
        targetId: readId(reader),
        recordHash: copyBytes(reader.bytes(HASH_BYTES))
      });
    }
    floor = { contactsHead, historicalWraps };
  } else if (floorFlag !== FLOOR_ABSENT) {
    throw new E2eeError('malformed', 'Floor flag is not 0 or 1');
  }
  reader.end();
  const entry: PqDeviceListEntry = {
    userId,
    ...(realm === '' ? {} : { realm }),
    sequence,
    previousEntryHash,
    issuedAt,
    previousIdentityKeyHash,
    encryptionKey,
    accountKeyCommitment,
    identityMlDsaKeyHash,
    devices,
    unlockTargets,
    revoked,
    floor
  };
  checkPqEntry(entry, 'malformed');
  if (!equalBytes(encodePqDeviceListEntry(entry), bytes)) {
    throw new E2eeError(
      'malformed',
      'Device list entry is not in canonical form'
    );
  }
  return entry;
}

/** The identity pair signs a version 4 entry with a hybrid signature. */
export async function signPqDeviceListEntry(
  identity: HybridSigningKey,
  entry: PqDeviceListEntry
): Promise<SignedDeviceListEntry> {
  const bytes = encodePqDeviceListEntry(entry);
  return {
    entry: bytes,
    signature: await signHybrid('device list', bytes, identity)
  };
}

/**
 * `SHA-256(label "v1 historical wrap hash" | sealed record)`: how the floor
 * names a retained Seal 1 `account-key` record.
 */
export async function historicalWrapHash(record: Uint8Array): Promise<Bytes> {
  if (!(record instanceof Uint8Array) || record.byteLength === 0) {
    throw new E2eeError('invalid-argument', 'A sealed record is a Uint8Array');
  }
  return sha256(
    concatBytes(label('v1 historical wrap hash'), copyBytes(record))
  );
}

// --- Verified device lists with a PQ floor ---------------------------------

/** A live device of a verified list, with its post-quantum key hashes. */
export interface PqDeviceRecord extends DeviceRecord {
  /** Null before the floor, and for a pending device after it. */
  readonly pq: PqDeviceKeyHashes | null;
}

/** The account's PQ floor, as a verified list holds it. */
export interface PqFloor extends PqFloorFields {
  readonly sequence: number;
  /** `deviceListEntryHash` of the floor entry. */
  readonly entryHash: Bytes;
  /**
   * The last pre-floor entry, whose account key commitment is K₁'s: what a
   * historical unlock checks. Null when the floor is the identity's first
   * entry (a new or replacement identity).
   */
  readonly preFloor: {
    readonly sequence: number;
    readonly entryHash: Bytes;
    readonly accountKeyCommitment: Bytes;
  } | null;
}

/**
 * What a client persists once it has seen an account's floor (ADR-024,
 * Anti-downgrade): kept apart from the device-list pin, and keyed by user
 * id, not identity.
 */
export interface PqFloorMarker {
  readonly userId: string;
  readonly floorSequence: number;
  readonly floorEntryHash: Uint8Array;
  readonly identityKeyHash: Uint8Array;
  readonly identityMlDsaKeyHash: Uint8Array;
}

export interface VerifiedPqDeviceList extends VerifiedDeviceList {
  readonly devices: readonly PqDeviceRecord[];
  /** Before the floor every target's `mlKemKeyHash` is null. */
  readonly unlockTargets: readonly PqUnlockTarget[];
  /** Null for a list that has not switched. */
  readonly floor: PqFloor | null;
  /** The identity's certified ML-DSA-65 public key; null before the floor. */
  readonly identityMlDsaKey: Bytes | null;
  readonly identityMlDsaKeyHash: Bytes | null;
  /** The marker to persist; null before the floor. */
  readonly marker: PqFloorMarker | null;
}

export interface VerifyPqDeviceListOptions {
  readonly pin?: DeviceListPin;
  readonly realm?: string;
  /**
   * The account's persisted marker: the list must contain that floor, or,
   * for a replacement identity, start at a floor of its own and come with
   * `replacement`.
   */
  readonly marker?: PqFloorMarker;
  /**
   * With `marker`, the proof of an identity change: required when the list
   * belongs to another identity than the marked one
   * (`checkPqIdentityReplacement`). Untrusted, usually from the server. Its
   * bytes are copied within fixed ceilings before the first await, but it
   * is decoded and checked only on that path: a proof that cannot be read
   * never affects a list of the marked identity.
   */
  readonly replacement?: PqIdentityReplacement;
  /**
   * This client's persisted device-list pin of the marked identity, kept
   * next to `marker`: trusted local state, never taken from the proof. Used
   * only on an identity change, where a device-signed transition needs it
   * (`checkPqIdentityReplacement`). `pin` is the pin of the list verified,
   * which for a replacement is another identity's.
   */
  readonly markedIdentityPin?: DeviceListPin;
  /**
   * The identity's ML-DSA-65 public key, fetched from its record. Required
   * when the chain has a version 4 entry; checked against the certified
   * hash.
   */
  readonly identityMlDsaPublicKey?: Uint8Array;
}

function samePq(a: PqDeviceKeyHashes, b: PqDeviceKeyHashes): boolean {
  return (
    equalBytes(a.mlDsaKeyHash, b.mlDsaKeyHash) &&
    equalBytes(a.mlKemKeyHash, b.mlKemKeyHash)
  );
}

/**
 * The post-quantum rules between consecutive entries, beyond the classical
 * ones: version 4 never reverts, its first entry is the floor and rotates
 * the account key, the identity's ML-DSA key is fixed, a key once certified
 * never changes or moves, and only devices and targets carried over from
 * before the floor may lack post-quantum keys (a pending device or an
 * un-migrated target can upgrade, never the reverse).
 */
function checkPqStep(
  previous: DeviceListEntry | undefined,
  next: DeviceListEntry,
  owners: Map<string, string>
): void {
  const at = `Device list entry ${next.sequence}`;
  if (!isPqDeviceListEntry(next)) {
    if (previous && isPqDeviceListEntry(previous)) {
      broken(`${at} is a classical entry after the PQ floor`);
    }
    return;
  }
  const claim = (hash: Uint8Array, owner: string): void => {
    const hex = toHex(hash);
    const was = owners.get(hex);
    if (was !== undefined && was !== owner) {
      broken(`${at} reuses a post-quantum key`);
    }
    owners.set(hex, owner);
  };
  claim(next.identityMlDsaKeyHash, 'identity');
  for (const device of next.devices) {
    if (device.pq) {
      claim(device.pq.mlDsaKeyHash, `device ${device.deviceId}`);
      claim(device.pq.mlKemKeyHash, `device ${device.deviceId}`);
    }
  }
  for (const target of next.unlockTargets) {
    if (target.mlKemKeyHash) {
      claim(target.mlKemKeyHash, `target ${target.targetId}`);
    }
  }
  if (!previous) return;
  const before = isPqDeviceListEntry(previous) ? previous : null;
  if (!before) {
    if (!next.floor) broken(`${at} is the first version 4 entry but no floor`);
    if (equalBytes(previous.accountKeyCommitment, next.accountKeyCommitment)) {
      broken(`${at} is the PQ floor but does not rotate the account key`);
    }
  } else {
    if (next.floor) broken(`${at} names a second PQ floor`);
    if (!equalBytes(before.identityMlDsaKeyHash, next.identityMlDsaKeyHash)) {
      broken(`${at} changes the identity's ML-DSA key`);
    }
  }
  const previousDevices = new Map(previous.devices.map((d) => [d.deviceId, d]));
  for (const device of next.devices) {
    const kept = previousDevices.get(device.deviceId);
    if (!kept) {
      if (!device.pq) broken(`${at} adds a device without post-quantum keys`);
      continue;
    }
    const keptPq = before ? (kept as PqListedDevice).pq : null;
    if (keptPq && !(device.pq && samePq(keptPq, device.pq))) {
      broken(`${at} changes a device's post-quantum keys`);
    }
  }
  const previousTargets = new Map(
    previous.unlockTargets.map((t) => [t.targetId, t])
  );
  for (const target of next.unlockTargets) {
    const kept = previousTargets.get(target.targetId);
    if (!kept) {
      if (!target.mlKemKeyHash) {
        broken(`${at} adds an unlock target without an ML-KEM key`);
      }
      continue;
    }
    const keptHash = before ? (kept as PqUnlockTarget).mlKemKeyHash : null;
    if (
      keptHash &&
      !(target.mlKemKeyHash && equalBytes(keptHash, target.mlKemKeyHash))
    ) {
      broken(`${at} changes an unlock target's ML-KEM key`);
    }
  }
}

function snapshotMarker(marker: PqFloorMarker): PqFloorMarker {
  if (
    marker === null ||
    typeof marker !== 'object' ||
    !isEnvelopeId(marker.userId) ||
    !isUint(marker.floorSequence, MAX_U32) ||
    !isHash(marker.floorEntryHash) ||
    !isHash(marker.identityKeyHash) ||
    !isHash(marker.identityMlDsaKeyHash)
  ) {
    throw new E2eeError('invalid-argument', 'Not a PQ floor marker');
  }
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: copyBytes(marker.floorEntryHash),
    identityKeyHash: copyBytes(marker.identityKeyHash),
    identityMlDsaKeyHash: copyBytes(marker.identityMlDsaKeyHash)
  };
}

/**
 * Verifies a whole device list that may have switched (ADR-024, Per-account
 * switch and the PQ floor): `verifyDeviceList`'s rules, with entries before
 * the floor in versions 1–3 under version 1 signatures and every entry
 * from the floor on in version 4 under a hybrid signature by the identity
 * pair. A client whose pin predates the floor therefore checks its pin to
 * the floor classically and the rest hybrid.
 *
 * Refused: a classical entry or signature after the floor
 * (`chain-broken`, `unsupported-version`), a stripped or wrong hybrid half
 * (`malformed`, `authentication-failed`), an identity ML-DSA key that is
 * not the certified one (`context-mismatch`), and, with `marker`, a list
 * that does not contain that floor or, for another identity, comes without
 * a verified transition (`chain-broken`, see `checkPqIdentityReplacement`).
 */
export async function verifyPqDeviceList(
  identityPublicKey: Uint8Array | CryptoKey,
  chain: readonly SignedDeviceListEntry[],
  options: VerifyPqDeviceListOptions = {}
): Promise<VerifiedPqDeviceList> {
  // Read every caller input before the first await.
  if (!Array.isArray(chain) || chain.length === 0) {
    broken('Device list is empty');
  }
  if (chain.length > MAX_DEVICE_LIST_ENTRIES) {
    throw new E2eeError(
      'limit-exceeded',
      `A device list holds at most ${MAX_DEVICE_LIST_ENTRIES} entries`
    );
  }
  // Every length is checked before anything is copied.
  const captured = captureSignedEntries(chain);
  const identity =
    identityPublicKey instanceof Uint8Array
      ? copyBytes(identityPublicKey)
      : identityPublicKey;
  const pin = options.pin === undefined ? undefined : snapshotPin(options.pin);
  const realm = options.realm;
  const marker =
    options.marker === undefined ? undefined : snapshotMarker(options.marker);
  const markedPin =
    options.markedIdentityPin === undefined
      ? undefined
      : snapshotPin(options.markedIdentityPin);
  // Copied now, within fixed ceilings; decoded only if the identity changed.
  const replacement = captureReplacement(() => options.replacement);
  const mlDsaKey =
    options.identityMlDsaPublicKey === undefined
      ? null
      : snapshotMlDsaPublicKey(options.identityMlDsaPublicKey);
  const mlDsaKeyHash = mlDsaKey && (await pqKeyHashOf('ML-DSA-65', mlDsaKey));
  const owners = new Map<string, string>();
  const format: DeviceListChainFormat = {
    decode: (bytes) =>
      bytes.byteLength > 3 && bytes[3] === DEVICE_LIST_VERSION_4
        ? decodePqDeviceListEntry(bytes)
        : decodeDeviceListEntry(bytes),
    async signatureValid(entry, bytes, signature, key) {
      if (!isPqDeviceListEntry(entry)) {
        return statementValid(key, 'device list', bytes, signature);
      }
      if (!mlDsaKey || !mlDsaKeyHash) {
        throw new E2eeError(
          'invalid-argument',
          "The list has a PQ floor: pass the identity's ML-DSA public key"
        );
      }
      if (!equalBytes(mlDsaKeyHash, entry.identityMlDsaKeyHash)) {
        throw new E2eeError(
          'context-mismatch',
          "The ML-DSA key is not the identity's certified key"
        );
      }
      return verifyHybrid('device list', bytes, signature, {
        ecdsaPublicKey: key,
        mlDsaPublicKey: mlDsaKey
      });
    },
    step: (previous, next) => checkPqStep(previous, next, owners)
  };
  const list = await verifyDeviceListChain(
    identity,
    captured,
    { ...(pin ? { pin } : {}), ...(realm === undefined ? {} : { realm }) },
    format
  );
  const floorIndex = list.entries.findIndex(({ entry }) =>
    isPqDeviceListEntry(entry)
  );
  let floor: PqFloor | null = null;
  if (floorIndex >= 0) {
    const { entry, hash } = list.entries[floorIndex]!;
    const fields = (entry as PqDeviceListEntry).floor!;
    const before = floorIndex > 0 ? list.entries[floorIndex - 1]! : null;
    floor = {
      sequence: entry.sequence,
      entryHash: hash,
      contactsHead: fields.contactsHead,
      historicalWraps: fields.historicalWraps,
      preFloor: before
        ? {
            sequence: before.entry.sequence,
            entryHash: before.hash,
            accountKeyCommitment: copyBytes(before.entry.accountKeyCommitment)
          }
        : null
    };
  }
  const identityMlDsaKeyHash = floor ? mlDsaKeyHash : null;
  const result: VerifiedPqDeviceList = {
    ...list,
    devices: list.devices.map((device) => ({
      ...device,
      pq: (device as Partial<PqDeviceRecord>).pq ?? null
    })),
    unlockTargets: list.unlockTargets.map((target) => ({
      ...target,
      mlKemKeyHash: (target as Partial<PqUnlockTarget>).mlKemKeyHash ?? null
    })),
    floor,
    identityMlDsaKey: floor ? mlDsaKey : null,
    identityMlDsaKeyHash,
    marker:
      floor && identityMlDsaKeyHash
        ? {
            userId: list.userId,
            floorSequence: floor.sequence,
            floorEntryHash: copyBytes(floor.entryHash),
            identityKeyHash: copyBytes(list.identityKeyHash),
            identityMlDsaKeyHash: copyBytes(identityMlDsaKeyHash)
          }
        : null
  };
  if (marker) {
    await checkCapturedReplacement(result, marker, markedPin, replacement);
  }
  return result;
}

/**
 * Checks a verified list of the marked identity against the account's
 * persisted marker and returns the marker to keep. The list must be the
 * marker's user's (`context-mismatch`) and must contain the marked floor,
 * by sequence and hash, with the same identity ML-DSA key; a replayed
 * pre-floor list or a fork fails with `chain-broken` even when the pin is
 * lost. A list of another identity is refused here too (`chain-broken`):
 * an identity change needs its transition (`checkPqIdentityReplacement`).
 */
export function checkPqFloorMarker(
  list: VerifiedPqDeviceList,
  marker: PqFloorMarker
): PqFloorMarker {
  const own = snapshotMarker(marker);
  if (list.userId !== own.userId) {
    throw new E2eeError('context-mismatch', 'The marker is for another user');
  }
  if (!equalBytes(list.identityKeyHash, own.identityKeyHash)) {
    broken(
      'The identity changed under a PQ floor: its transition must be verified'
    );
  }
  const floor = list.floor;
  if (
    !floor ||
    !list.marker ||
    floor.sequence !== own.floorSequence ||
    !equalBytes(floor.entryHash, own.floorEntryHash) ||
    !equalBytes(list.marker.identityMlDsaKeyHash, own.identityMlDsaKeyHash)
  ) {
    broken('The device list does not extend the PQ floor this client saw');
  }
  return list.marker;
}

/**
 * What proves an identity change to a client that holds a marker (ADR-024,
 * Identity replacement and Anti-downgrade).
 */
export interface PqIdentityReplacement {
  /** The version 2 identity transition naming the new list's first entry. */
  readonly transition: SignedStatement;
  /** The signer's pair: the marked identity's, or a device's it certified. */
  readonly signer: {
    readonly ecdsaPublicKey: Uint8Array | CryptoKey;
    readonly mlDsaPublicKey: Uint8Array;
  };
  /**
   * For a device signer: the marked identity's device list as raw signed
   * data, the input `verifyPqDeviceList` takes, never a verified result.
   * The check verifies it itself, under the marked identity, and reads the
   * signer's status from that result.
   */
  readonly previousList?: PqPreviousDeviceList;
}

/** The marked identity's device list, as fetched: untrusted. */
export interface PqPreviousDeviceList {
  /** The marked identity's raw ECDSA public key (65 bytes). */
  readonly identityKey: Uint8Array;
  /** The marked identity's ML-DSA-65 public key (1952 bytes). */
  readonly identityMlDsaPublicKey: Uint8Array;
  /** Its signed entries from the first. */
  readonly chain: readonly SignedDeviceListEntry[];
}

/**
 * This client's own persisted state for the marked identity: trusted
 * inputs, kept apart from the untrusted `PqIdentityReplacement`.
 */
export interface PqMarkedIdentityState {
  readonly marker: PqFloorMarker;
  /**
   * This client's device-list pin of the marked identity. The marker says
   * nothing about how fresh a list is, so without the pin a server could
   * show the prefix ending at the floor, before a later entry that revoked
   * the signer. A device-signed transition is accepted only when
   * `previousList` verifies through the pinned entry, so the signer is live
   * at a head at or after it. Without a pin only the marked identity itself may
   * sign; the user re-verifies the account out of band otherwise.
   */
  readonly pin?: DeviceListPin;
}

/**
 * Ceilings on a replacement proof's caller bytes, checked before copying:
 * above every identity transition version (a version 2 transition with a
 * 255-byte user id is under 800 bytes) and every signature version.
 */
const MAX_TRANSITION_STATEMENT_BYTES = 1024;

/** A replacement proof's caller bytes, copied before the first await. */
interface CapturedProof {
  readonly statement: Bytes;
  readonly signature: Bytes;
  readonly ecdsaPublicKey: unknown;
  readonly mlDsaPublicKey: unknown;
  readonly previousList: CapturedPreviousList | undefined;
}

/** A previous list's caller bytes, copied before the first await. */
interface CapturedPreviousList {
  readonly identityKey: Bytes;
  readonly identityMlDsaPublicKey: Bytes;
  readonly chain: SignedDeviceListEntry[];
}

/** Copies an untrusted previous list within the device-list limits. */
function capturePreviousList(value: unknown): CapturedPreviousList {
  if (value === null || typeof value !== 'object') {
    throw new E2eeError('invalid-argument', 'Not a device list');
  }
  const { identityKey, identityMlDsaPublicKey, chain } =
    value as PqPreviousDeviceList;
  // A verified result is not a signed list: it has no chain to verify.
  if (!Array.isArray(chain)) {
    throw new E2eeError('invalid-argument', 'Not a signed device list');
  }
  if (chain.length === 0) broken('Device list is empty');
  if (chain.length > MAX_DEVICE_LIST_ENTRIES) {
    throw new E2eeError(
      'limit-exceeded',
      `A device list holds at most ${MAX_DEVICE_LIST_ENTRIES} entries`
    );
  }
  return {
    identityKey: snapshotBytes(
      identityKey,
      'Identity key',
      P256_PUBLIC_KEY_BYTES,
      'malformed'
    ),
    identityMlDsaPublicKey: snapshotBytes(
      identityMlDsaPublicKey,
      'ML-DSA public key',
      ML_DSA_65_PUBLIC_KEY_BYTES,
      'malformed'
    ),
    chain: captureSignedEntries(chain)
  };
}

/** A captured proof, or why it could not be read. */
type CapturedReplacement =
  { readonly proof: CapturedProof } | { readonly error: unknown };

/**
 * Reads an untrusted replacement proof once, synchronously: every length
 * is checked against a fixed ceiling before it is copied. Any failure,
 * a throwing getter included, is kept rather than thrown, since it matters
 * only if the identity changed. Undefined when there is no proof.
 */
function captureReplacement(
  read: () => unknown
): CapturedReplacement | undefined {
  try {
    const replacement = read();
    if (replacement === undefined) return undefined;
    if (replacement === null || typeof replacement !== 'object') {
      throw new E2eeError('invalid-argument', 'Not an identity replacement');
    }
    // Only these fields are read: a proof carries no pin.
    const { transition, signer, previousList } =
      replacement as PqIdentityReplacement;
    if (
      transition === null ||
      typeof transition !== 'object' ||
      signer === null ||
      typeof signer !== 'object'
    ) {
      throw new E2eeError('invalid-argument', 'Not an identity replacement');
    }
    const statement = snapshotBytes(
      transition.statement,
      'Identity transition',
      MAX_TRANSITION_STATEMENT_BYTES,
      'limit-exceeded'
    );
    const signature = snapshotBytes(
      transition.signature,
      'Identity transition signature',
      MAX_DEVICE_LIST_SIGNATURE_BYTES,
      'limit-exceeded'
    );
    const ecdsa: unknown = signer.ecdsaPublicKey;
    const mlDsa: unknown = signer.mlDsaPublicKey;
    return {
      proof: {
        statement,
        signature,
        ecdsaPublicKey:
          ecdsa instanceof Uint8Array
            ? snapshotBytes(
                ecdsa,
                'ECDSA public key',
                P256_PUBLIC_KEY_BYTES,
                'malformed'
              )
            : ecdsa,
        mlDsaPublicKey:
          mlDsa instanceof Uint8Array
            ? snapshotBytes(
                mlDsa,
                'ML-DSA public key',
                ML_DSA_65_PUBLIC_KEY_BYTES,
                'malformed'
              )
            : mlDsa,
        previousList:
          previousList === undefined
            ? undefined
            : capturePreviousList(previousList)
      }
    };
  } catch (error) {
    return { error };
  }
}

function snapshotPin(pin: DeviceListPin): DeviceListPin {
  checkPin(pin);
  return {
    identityKeyHash: copyBytes(pin.identityKeyHash),
    sequence: pin.sequence,
    entryHash: copyBytes(pin.entryHash)
  };
}

/**
 * Checks a verified list against the account's marker when the identity
 * may have changed, and returns the marker to keep. For the marked
 * identity this is `checkPqFloorMarker`. A list of another identity is
 * accepted only with `replacement`: a version 2 identity transition, hybrid
 * signed under the marked floor (`verifyIdentityTransitionForFloor`), that
 * replaces the marked identity and names this list's first entry, identity
 * key and identity ML-DSA key. Its signer is the marked identity pair or,
 * with `previousList` (the marked identity's raw signed list, verified here
 * under the marker's identity and the trusted pin: it must pass the marker
 * check) and the trusted `pin` of the marked identity, a device live with
 * certified post-quantum keys at that list's head, which must contain the
 * pinned entry. Without a trusted pin a device-signed transition is
 * refused: the marker gives no freshness, so a server could show a prefix
 * from before the device's revocation. The pin comes only from `trusted`,
 * this client's own state; the proof is untrusted and carries none (a
 * `pin` field on it is ignored). The new list must itself start at a
 * floor. Anything less is `chain-broken`, so a server cannot roll a client
 * back to a retired identity's authentic list. The proof's byte lengths
 * are checked against fixed ceilings before it is copied
 * (`limit-exceeded`), and it is decoded only for a list of another
 * identity: a proof that cannot be read never affects the marked one.
 */
export async function checkPqIdentityReplacement(
  list: VerifiedPqDeviceList,
  trusted: PqMarkedIdentityState,
  replacement?: PqIdentityReplacement
): Promise<PqFloorMarker> {
  // Read every caller input before the first await.
  if (trusted === null || typeof trusted !== 'object') {
    throw new E2eeError('invalid-argument', 'Expected the marker and pin');
  }
  const own = snapshotMarker(trusted.marker);
  const pin = trusted.pin === undefined ? undefined : snapshotPin(trusted.pin);
  return checkCapturedReplacement(
    list,
    own,
    pin,
    captureReplacement(() => replacement)
  );
}

/** `checkPqIdentityReplacement` on inputs already snapshotted. */
async function checkCapturedReplacement(
  list: VerifiedPqDeviceList,
  own: PqFloorMarker,
  pin: DeviceListPin | undefined,
  captured: CapturedReplacement | undefined
): Promise<PqFloorMarker> {
  if (list.userId !== own.userId) {
    throw new E2eeError('context-mismatch', 'The marker is for another user');
  }
  if (equalBytes(list.identityKeyHash, own.identityKeyHash)) {
    return checkPqFloorMarker(list, own);
  }
  if (captured === undefined) {
    broken('The identity changed under a PQ floor without a transition');
  }
  if ('error' in captured) {
    if (captured.error instanceof E2eeError) throw captured.error;
    throw new E2eeError(
      'chain-broken',
      'The identity replacement could not be read',
      { cause: captured.error }
    );
  }
  const proof = captured.proof;
  const signer = snapshotSigner({
    ecdsaPublicKey: proof.ecdsaPublicKey as Uint8Array | CryptoKey,
    mlDsaPublicKey: proof.mlDsaPublicKey as Uint8Array | undefined
  });
  if (
    !list.floor ||
    list.floor.sequence !== 0 ||
    !list.marker ||
    !list.identityMlDsaKeyHash
  ) {
    broken(
      'A replacement identity of a switched account must start at a PQ floor'
    );
  }
  // A device signer must be live, with certified post-quantum keys, in a
  // list of the marked identity that extends the marked floor.
  let deviceMlDsaKeyHash: Uint8Array | null = null;
  const statement = proof.statement;
  if (statement[3] === IDENTITY_TRANSITION_VERSION_2) {
    const named = decodeHybridIdentityTransition(statement);
    if (named.signer === 'device') {
      const raw = proof.previousList;
      if (!raw) {
        broken("A device-signed transition needs the marked identity's list");
      }
      if (!pin) {
        broken(
          "A device-signed transition needs this client's pin of the marked identity"
        );
      }
      // The list is server data: verify it here, under the marked identity
      // (its key and ML-DSA key hashes, the marked floor) and through the
      // trusted pin, so the signer is live at a head at or after what this
      // client has seen, and read the signer only from this result.
      let previous: VerifiedPqDeviceList;
      try {
        previous = await verifyPqDeviceList(raw.identityKey, raw.chain, {
          identityMlDsaPublicKey: raw.identityMlDsaPublicKey,
          pin,
          marker: own
        });
      } catch (cause) {
        throw new E2eeError(
          'chain-broken',
          "The marked identity's list does not verify through this client's pin",
          { cause }
        );
      }
      if (
        !equalBytes(previous.identityKeyHash, own.identityKeyHash) ||
        !previous.identityMlDsaKeyHash ||
        !equalBytes(previous.identityMlDsaKeyHash, own.identityMlDsaKeyHash)
      ) {
        broken("The list shown is not the marked identity's");
      }
      let device: PqDeviceRecord & { readonly pq: PqDeviceKeyHashes };
      try {
        device = certifiedPqDevice(previous, named.signerKeyHash);
      } catch (cause) {
        throw new E2eeError(
          'chain-broken',
          'The transition is signed by no live, switched device of the marked identity',
          { cause }
        );
      }
      deviceMlDsaKeyHash = copyBytes(device.pq.mlDsaKeyHash);
    }
  }
  let value: HybridIdentityTransition;
  try {
    value = (await verifyIdentityTransitionForFloor(
      { statement: proof.statement, signature: proof.signature },
      { ecdsaPublicKey: signer.ecdsa, mlDsaPublicKey: signer.mlDsa },
      own
    )) as HybridIdentityTransition;
  } catch (cause) {
    if (cause instanceof E2eeError && cause.code === 'invalid-argument') {
      throw cause;
    }
    throw new E2eeError(
      'chain-broken',
      'The identity change has no valid transition from the marked identity',
      { cause }
    );
  }
  if (
    deviceMlDsaKeyHash &&
    !equalBytes(deviceMlDsaKeyHash, value.signerMlDsaKeyHash)
  ) {
    broken("The transition names another ML-DSA key than the device's");
  }
  if (
    !equalBytes(value.newGenesisHash, list.entries[0]!.hash) ||
    !equalBytes(value.newIdentityKey, list.identityKey) ||
    !equalBytes(value.newIdentityMlDsaKeyHash, list.identityMlDsaKeyHash)
  ) {
    broken('The transition names another identity than this list');
  }
  return list.marker;
}

/**
 * Whether a device of a verified list may sign new account-scoped data: it
 * must be live and, after the floor, have certified post-quantum keys. A
 * pending device is refused (`context-mismatch`).
 */
export function certifiedPqDevice(
  list: VerifiedPqDeviceList,
  signingKeyHash: Uint8Array
): PqDeviceRecord & { readonly pq: PqDeviceKeyHashes } {
  const device = list.devices.find((d) =>
    equalBytes(d.signingKeyHash, signingKeyHash)
  );
  if (!device) {
    throw new E2eeError('context-mismatch', 'The device is not live');
  }
  if (!device.pq) {
    throw new E2eeError(
      'context-mismatch',
      list.floor
        ? 'The device is pending: it has no post-quantum keys'
        : 'The account has not switched'
    );
  }
  return device as PqDeviceRecord & { readonly pq: PqDeviceKeyHashes };
}

/**
 * The historical unlock of an un-migrated credential (ADR-024,
 * Per-credential migration): checks a fetched Seal 1 record against the
 * historical wrap the floor names for `targetId`, which must still be a
 * live, un-migrated target, and returns the commitment the opened K₁ must
 * match: the last pre-floor entry's, not the head's.
 */
export async function verifyHistoricalWrap(
  list: VerifiedPqDeviceList,
  targetId: string,
  record: Uint8Array
): Promise<{
  readonly preFloorSequence: number;
  readonly accountKeyCommitment: Bytes;
}> {
  if (!(record instanceof Uint8Array) || record[0] !== 1) {
    throw new E2eeError('malformed', 'A historical wrap is a Seal 1 record');
  }
  const own = copyBytes(record);
  const floor = list.floor;
  if (!floor?.preFloor) {
    throw new E2eeError('context-mismatch', 'The list has no pre-floor key');
  }
  const wrap = floor.historicalWraps.find((w) => w.targetId === targetId);
  const target = list.unlockTargets.find((t) => t.targetId === targetId);
  if (!wrap || !target || target.mlKemKeyHash !== null) {
    throw new E2eeError(
      'context-mismatch',
      'The credential has no historical unlock'
    );
  }
  if (!equalBytes(await historicalWrapHash(own), wrap.recordHash)) {
    throw new E2eeError(
      'context-mismatch',
      'The record is not the historical wrap the floor names'
    );
  }
  return {
    preFloorSequence: floor.preFloor.sequence,
    accountKeyCommitment: copyBytes(floor.preFloor.accountKeyCommitment)
  };
}

// --- PQ key announcement ---------------------------------------------------

export const PQ_KEY_ANNOUNCEMENT_VERSION_1 = 1;
const ANNOUNCEMENT_MAGIC = Uint8Array.of(0x4f, 0x5a, 0x50); // "OZP"

/**
 * A device's post-quantum keys, announced before the switch and signed by
 * its existing ECDSA key (classical by design: accepted on the assumption
 * that the switch happens before a CRQC exists).
 */
export interface PqKeyAnnouncement {
  readonly userId: string;
  readonly identityKeyHash: Uint8Array;
  readonly deviceId: string;
  /** `publicKeyHash` of the announcing device's signing key. */
  readonly signingKeyHash: Uint8Array;
  readonly mlDsaKeyHash: Uint8Array;
  readonly mlKemKeyHash: Uint8Array;
  readonly issuedAt: number;
}

/**
 * Canonical bytes: `"OZP" | u8 1 | u8 length + user id | 32-byte identity
 * key hash | u8 length + device id | 32-byte signing key hash | 32-byte
 * ML-DSA key hash | 32-byte ML-KEM key hash | u64 issuedAt`.
 */
export function encodePqKeyAnnouncement(value: PqKeyAnnouncement): Bytes {
  if (
    !isEnvelopeId(value?.userId) ||
    !isHash(value.identityKeyHash) ||
    !isEnvelopeId(value.deviceId) ||
    !isHash(value.signingKeyHash) ||
    !isHash(value.mlDsaKeyHash) ||
    !isHash(value.mlKemKeyHash) ||
    equalBytes(value.mlDsaKeyHash, value.mlKemKeyHash) ||
    !isUint(value.issuedAt, Number.MAX_SAFE_INTEGER)
  ) {
    throw new E2eeError('invalid-argument', 'Not a PQ key announcement');
  }
  const writer = new ByteWriter()
    .bytes(ANNOUNCEMENT_MAGIC)
    .u8(PQ_KEY_ANNOUNCEMENT_VERSION_1);
  writeId(writer, value.userId);
  writer.bytes(value.identityKeyHash);
  writeId(writer, value.deviceId);
  return writer
    .bytes(value.signingKeyHash)
    .bytes(value.mlDsaKeyHash)
    .bytes(value.mlKemKeyHash)
    .u64(value.issuedAt)
    .finish();
}

export function decodePqKeyAnnouncement(bytes: Uint8Array): PqKeyAnnouncement {
  const reader = new ByteReader(bytes, 'PQ key announcement');
  if (!equalBytes(reader.bytes(3), ANNOUNCEMENT_MAGIC)) {
    throw new E2eeError('malformed', 'Not a PQ key announcement');
  }
  const version = reader.u8();
  if (version !== PQ_KEY_ANNOUNCEMENT_VERSION_1) {
    throw new E2eeError(
      'unsupported-version',
      `PQ key announcement version ${version} is not supported`
    );
  }
  const value: PqKeyAnnouncement = {
    userId: readId(reader),
    identityKeyHash: copyBytes(reader.bytes(HASH_BYTES)),
    deviceId: readId(reader),
    signingKeyHash: copyBytes(reader.bytes(HASH_BYTES)),
    mlDsaKeyHash: copyBytes(reader.bytes(HASH_BYTES)),
    mlKemKeyHash: copyBytes(reader.bytes(HASH_BYTES)),
    issuedAt: reader.u64()
  };
  reader.end();
  try {
    encodePqKeyAnnouncement(value);
  } catch (cause) {
    throw new E2eeError('malformed', 'Not a PQ key announcement', { cause });
  }
  return value;
}

/** The announcing device signs with its existing ECDSA key (version 1). */
export async function signPqKeyAnnouncement(
  deviceSigningKey: SigningPrivateKey,
  value: PqKeyAnnouncement
): Promise<SignedStatement> {
  const statement = encodePqKeyAnnouncement(value);
  return {
    statement,
    signature: await signStatement(
      deviceSigningKey,
      'PQ key announcement',
      statement
    )
  };
}

/**
 * Checks an announcement against a verified list that has **not** switched:
 * for its user and identity, by a live device with that id and signing key,
 * under a version 1 signature by that key. After the floor an announcement
 * is refused (`context-mismatch`): a pending device upgrades through
 * approval or its own unlock, both hybrid, so a classical signature never
 * chooses post-quantum keys for new data.
 */
export async function verifyPqKeyAnnouncement(
  signed: SignedStatement,
  list: VerifiedPqDeviceList
): Promise<PqKeyAnnouncement> {
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const value = decodePqKeyAnnouncement(statement);
  if (list.floor) {
    throw new E2eeError(
      'context-mismatch',
      'The account has switched: announcements are accepted only before the floor'
    );
  }
  if (
    value.userId !== list.userId ||
    !equalBytes(value.identityKeyHash, list.identityKeyHash)
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The announcement is for another account'
    );
  }
  const device = list.devices.find((d) => d.deviceId === value.deviceId);
  if (!device || !equalBytes(device.signingKeyHash, value.signingKeyHash)) {
    throw new E2eeError(
      'context-mismatch',
      'The announcement names a device the list does not hold'
    );
  }
  const { key } = await verifyingKey(device.signingKey);
  if (
    !(await statementValid(key, 'PQ key announcement', statement, signature))
  ) {
    throw new E2eeError(
      'authentication-failed',
      'PQ key announcement signature is not valid'
    );
  }
  return value;
}

// --- The floor rule for account-scoped statements --------------------------

/** The hybrid signature's version byte (`HYBRID_SIGNATURE_VERSION`). */
const SIGNATURE_VERSION_2 = 2;

function refuseClassical(kind: string): never {
  throw new E2eeError(
    'authentication-failed',
    `A version 1 ${kind} signature is refused after the PQ floor`
  );
}

interface SignerSnapshot {
  readonly ecdsa: Uint8Array | CryptoKey;
  readonly mlDsa: Bytes;
}

/** A hybrid signer's public keys, copied before any await. */
function snapshotSigner(keys: {
  readonly ecdsaPublicKey: Uint8Array | CryptoKey;
  readonly mlDsaPublicKey?: Uint8Array;
}): SignerSnapshot {
  if (keys?.mlDsaPublicKey === undefined) {
    throw new E2eeError(
      'invalid-argument',
      "A hybrid statement needs the signer's ML-DSA public key"
    );
  }
  return {
    ecdsa:
      keys.ecdsaPublicKey instanceof Uint8Array
        ? snapshotBytes(
            keys.ecdsaPublicKey,
            'ECDSA public key',
            P256_PUBLIC_KEY_BYTES,
            'malformed'
          )
        : keys.ecdsaPublicKey,
    mlDsa: snapshotMlDsaPublicKey(keys.mlDsaPublicKey)
  };
}

/** The snapshot's key hashes and its keys, ready for `verifyHybrid`. */
async function signerHashes(snapshot: SignerSnapshot): Promise<{
  ecdsaHash: Bytes;
  mlDsaHash: Bytes;
  keys: HybridVerifyingKeys;
}> {
  const { key, raw } = await verifyingKey(snapshot.ecdsa);
  return {
    ecdsaHash: await publicKeyHash(raw),
    mlDsaHash: await pqKeyHashOf('ML-DSA-65', snapshot.mlDsa),
    keys: { ecdsaPublicKey: key, mlDsaPublicKey: snapshot.mlDsa }
  };
}

// --- Identity transition, version 2 ----------------------------------------

export const IDENTITY_TRANSITION_VERSION_2 = 2;

/** An identity transition of a switched account, hybrid signed. */
export interface HybridIdentityTransition extends IdentityTransition {
  /** `pqPublicKeyHash` of the new identity's ML-DSA key. */
  readonly newIdentityMlDsaKeyHash: Uint8Array;
  /** `pqPublicKeyHash` of the signer's ML-DSA key. */
  readonly signerMlDsaKeyHash: Uint8Array;
}

/**
 * Canonical bytes: version 1's fields (`"OZT" | u8 2 | u8 length + user id
 * | 32-byte old identity key hash | 65-byte new identity key | 32-byte new
 * genesis hash | u8 signer 1 identity / 2 device | 32-byte signer key hash
 * | u64 signedAt`) then `32-byte new identity ML-DSA key hash | 32-byte
 * signer ML-DSA key hash`.
 */
export function encodeHybridIdentityTransition(
  value: HybridIdentityTransition
): Bytes {
  if (
    !isEnvelopeId(value?.userId) ||
    !isHash(value.oldIdentityKeyHash) ||
    !isRawPublicKey(value.newIdentityKey) ||
    !isHash(value.newGenesisHash) ||
    (value.signer !== 'identity' && value.signer !== 'device') ||
    !isHash(value.signerKeyHash) ||
    !isUint(value.signedAt, Number.MAX_SAFE_INTEGER) ||
    !isHash(value.newIdentityMlDsaKeyHash) ||
    !isHash(value.signerMlDsaKeyHash)
  ) {
    throw new E2eeError('invalid-argument', 'Not an identity transition');
  }
  const writer = new ByteWriter()
    .bytes(TRANSITION_MAGIC)
    .u8(IDENTITY_TRANSITION_VERSION_2);
  writeId(writer, value.userId);
  return writer
    .bytes(value.oldIdentityKeyHash)
    .bytes(value.newIdentityKey)
    .bytes(value.newGenesisHash)
    .u8(value.signer === 'identity' ? 1 : 2)
    .bytes(value.signerKeyHash)
    .u64(value.signedAt)
    .bytes(value.newIdentityMlDsaKeyHash)
    .bytes(value.signerMlDsaKeyHash)
    .finish();
}

export function decodeHybridIdentityTransition(
  bytes: Uint8Array
): HybridIdentityTransition {
  const reader = new ByteReader(bytes, 'Identity transition');
  if (!equalBytes(reader.bytes(3), TRANSITION_MAGIC)) {
    throw new E2eeError('malformed', 'Not an identity transition');
  }
  const version = reader.u8();
  if (version !== IDENTITY_TRANSITION_VERSION_2) {
    throw new E2eeError(
      'unsupported-version',
      `Identity transition version ${version} is not version 2`
    );
  }
  const userId = readId(reader);
  const oldIdentityKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const newIdentityKey = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
  const newGenesisHash = copyBytes(reader.bytes(HASH_BYTES));
  const signerCode = reader.u8();
  const signerKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const signedAt = reader.u64();
  const newIdentityMlDsaKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const signerMlDsaKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  reader.end();
  if (signerCode !== 1 && signerCode !== 2) {
    throw new E2eeError('malformed', 'Unknown transition signer');
  }
  const value: HybridIdentityTransition = {
    userId,
    oldIdentityKeyHash,
    newIdentityKey,
    newGenesisHash,
    signer: signerCode === 1 ? 'identity' : 'device',
    signerKeyHash,
    signedAt,
    newIdentityMlDsaKeyHash,
    signerMlDsaKeyHash
  };
  try {
    encodeHybridIdentityTransition(value);
  } catch (cause) {
    throw new E2eeError('malformed', 'Not an identity transition', { cause });
  }
  return value;
}

/** The old identity pair, or a device pair it certified, signs a version 2 transition. */
export async function signHybridIdentityTransition(
  signer: HybridSigningKey,
  value: HybridIdentityTransition
): Promise<SignedStatement> {
  const statement = encodeHybridIdentityTransition(value);
  return {
    statement,
    signature: await signHybrid('identity transition', statement, signer)
  };
}

/**
 * Verifies an identity transition under the floor rule. `oldMarker` is the
 * replaced identity's floor marker, or null when it never switched.
 *
 * - Without a floor: only version 1, under a version 1 signature by
 *   `signer.ecdsaPublicKey` (`verifyIdentityTransition`).
 * - After the floor: only version 2, hybrid signed by `signer`'s pair,
 *   for the marker's user and old identity; an identity signer must be the
 *   marked identity pair. Which device may sign stays the caller's choice.
 *
 * A version 1 transition after the floor and a version 2 one without it are
 * refused (`authentication-failed`, `context-mismatch`).
 */
export async function verifyIdentityTransitionForFloor(
  signed: SignedStatement,
  signer: {
    readonly ecdsaPublicKey: Uint8Array | CryptoKey;
    readonly mlDsaPublicKey?: Uint8Array;
  },
  oldMarker: PqFloorMarker | null
): Promise<IdentityTransition | HybridIdentityTransition> {
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const marker = oldMarker === null ? null : snapshotMarker(oldMarker);
  if (statement[3] !== IDENTITY_TRANSITION_VERSION_2) {
    if (marker) refuseClassical('identity transition');
    return verifyIdentityTransition(
      { statement, signature },
      signer.ecdsaPublicKey
    );
  }
  const value = decodeHybridIdentityTransition(statement);
  if (!marker) {
    throw new E2eeError(
      'context-mismatch',
      'A hybrid transition needs the old identity to have switched'
    );
  }
  const keys = snapshotSigner(signer);
  if (
    value.userId !== marker.userId ||
    !equalBytes(value.oldIdentityKeyHash, marker.identityKeyHash)
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The transition replaces another identity'
    );
  }
  if (
    value.signer === 'identity' &&
    (!equalBytes(value.signerKeyHash, marker.identityKeyHash) ||
      !equalBytes(value.signerMlDsaKeyHash, marker.identityMlDsaKeyHash))
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The transition names a signer that is not the old identity'
    );
  }
  const { ecdsaHash, mlDsaHash, keys: verifying } = await signerHashes(keys);
  if (
    !equalBytes(ecdsaHash, value.signerKeyHash) ||
    !equalBytes(mlDsaHash, value.signerMlDsaKeyHash)
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The transition names a different signer'
    );
  }
  if (
    !(await verifyHybrid(
      'identity transition',
      statement,
      signature,
      verifying
    ))
  ) {
    throw new E2eeError(
      'authentication-failed',
      'Identity transition signature is not valid'
    );
  }
  return value;
}

// --- Device approval grant, version 3 --------------------------------------

export const DEVICE_APPROVAL_GRANT_VERSION_3 = 3;

/** The approver's PQ floor, which the approved device starts with. */
export interface GrantFloor {
  readonly sequence: number;
  readonly entryHash: Uint8Array;
  readonly identityMlDsaKeyHash: Uint8Array;
}

/**
 * A device approval after the floor: version 2's fields with a
 * `deviceKeysHashV2` as `deviceKeysHash`, the approver's floor and the
 * approver's ML-DSA key hash, hybrid signed by the approving device's pair.
 */
export interface HybridDeviceApprovalGrant extends DeviceApprovalGrant {
  readonly contacts: DeviceApprovalContactsHead;
  readonly floor: GrantFloor;
  /** `pqPublicKeyHash` of the approver's ML-DSA key. */
  readonly approverMlDsaKeyHash: Uint8Array;
}

const GRANT_CONTACTS_HEAD = 1;
const GRANT_CONTACTS_CONFIRMED = 2;

/**
 * Canonical bytes: version 2's (`"OZG" | u8 3 | u8 length + user id |
 * 32-byte pk_new v2 | u8 length + device id | 32-byte identity key hash |
 * u32 head sequence | 32-byte head hash | u8 certified | 32-byte approver
 * key hash | u64 issuedAt | u8 contacts flags (1 head, 2 confirmed) | head
 * only: u32 contacts sequence | 32-byte contacts entry hash`) then `u32
 * floor sequence | 32-byte floor entry hash | 32-byte identity ML-DSA key
 * hash | 32-byte approver ML-DSA key hash`. The floor is at or before the
 * head.
 */
export function encodeHybridDeviceApprovalGrant(
  value: HybridDeviceApprovalGrant
): Bytes {
  const contacts = value?.contacts;
  const floor = value?.floor;
  if (
    !isEnvelopeId(value?.userId) ||
    !isHash(value.deviceKeysHash) ||
    !isEnvelopeId(value.deviceId) ||
    !isHash(value.identityKeyHash) ||
    !isUint(value.headSequence, MAX_U32) ||
    !isHash(value.headHash) ||
    typeof value.certified !== 'boolean' ||
    !isHash(value.approverKeyHash) ||
    !isUint(value.issuedAt, Number.MAX_SAFE_INTEGER) ||
    contacts === null ||
    typeof contacts !== 'object' ||
    typeof contacts.confirmed !== 'boolean' ||
    !(
      contacts.head === null ||
      (typeof contacts.head === 'object' &&
        isUint(contacts.head.sequence, MAX_U32) &&
        isHash(contacts.head.entryHash))
    ) ||
    floor === null ||
    typeof floor !== 'object' ||
    !isUint(floor.sequence, MAX_U32) ||
    floor.sequence > value.headSequence ||
    !isHash(floor.entryHash) ||
    !isHash(floor.identityMlDsaKeyHash) ||
    !isHash(value.approverMlDsaKeyHash)
  ) {
    throw new E2eeError('invalid-argument', 'Not a device approval grant');
  }
  const writer = new ByteWriter()
    .bytes(GRANT_MAGIC)
    .u8(DEVICE_APPROVAL_GRANT_VERSION_3);
  writeId(writer, value.userId);
  writer.bytes(value.deviceKeysHash);
  writeId(writer, value.deviceId);
  writer
    .bytes(value.identityKeyHash)
    .u32(value.headSequence)
    .bytes(value.headHash)
    .u8(value.certified ? 1 : 0)
    .bytes(value.approverKeyHash)
    .u64(value.issuedAt)
    .u8(
      (contacts.head ? GRANT_CONTACTS_HEAD : 0) |
        (contacts.confirmed ? GRANT_CONTACTS_CONFIRMED : 0)
    );
  if (contacts.head) {
    writer.u32(contacts.head.sequence).bytes(contacts.head.entryHash);
  }
  return writer
    .u32(floor.sequence)
    .bytes(floor.entryHash)
    .bytes(floor.identityMlDsaKeyHash)
    .bytes(value.approverMlDsaKeyHash)
    .finish();
}

export function decodeHybridDeviceApprovalGrant(
  bytes: Uint8Array
): HybridDeviceApprovalGrant {
  const reader = new ByteReader(bytes, 'Device approval grant');
  if (!equalBytes(reader.bytes(3), GRANT_MAGIC)) {
    throw new E2eeError('malformed', 'Not a device approval grant');
  }
  const version = reader.u8();
  if (version !== DEVICE_APPROVAL_GRANT_VERSION_3) {
    throw new E2eeError(
      'unsupported-version',
      `Device approval grant version ${version} is not version 3`
    );
  }
  const userId = readId(reader);
  const deviceKeysHash = copyBytes(reader.bytes(HASH_BYTES));
  const deviceId = readId(reader);
  const identityKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const headSequence = reader.u32();
  const headHash = copyBytes(reader.bytes(HASH_BYTES));
  const certifiedCode = reader.u8();
  const approverKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  const issuedAt = reader.u64();
  const flags = reader.u8();
  if (flags & ~(GRANT_CONTACTS_HEAD | GRANT_CONTACTS_CONFIRMED)) {
    throw new E2eeError('malformed', 'Unknown grant contacts flags');
  }
  const head =
    flags & GRANT_CONTACTS_HEAD
      ? {
          sequence: reader.u32(),
          entryHash: copyBytes(reader.bytes(HASH_BYTES))
        }
      : null;
  const floor = {
    sequence: reader.u32(),
    entryHash: copyBytes(reader.bytes(HASH_BYTES)),
    identityMlDsaKeyHash: copyBytes(reader.bytes(HASH_BYTES))
  };
  const approverMlDsaKeyHash = copyBytes(reader.bytes(HASH_BYTES));
  reader.end();
  if (certifiedCode > 1) {
    throw new E2eeError('malformed', 'Grant certified flag is not 0 or 1');
  }
  const value: HybridDeviceApprovalGrant = {
    userId,
    deviceKeysHash,
    deviceId,
    identityKeyHash,
    headSequence,
    headHash,
    certified: certifiedCode === 1,
    approverKeyHash,
    issuedAt,
    contacts: { head, confirmed: (flags & GRANT_CONTACTS_CONFIRMED) !== 0 },
    floor,
    approverMlDsaKeyHash
  };
  try {
    encodeHybridDeviceApprovalGrant(value);
  } catch (cause) {
    throw new E2eeError('malformed', 'Not a device approval grant', { cause });
  }
  return value;
}

/** The approving device's pair signs a version 3 grant. */
export async function signHybridDeviceApprovalGrant(
  approver: HybridSigningKey,
  value: HybridDeviceApprovalGrant
): Promise<SignedStatement> {
  const statement = encodeHybridDeviceApprovalGrant(value);
  return {
    statement,
    signature: await signHybrid('device approval grant', statement, approver)
  };
}

/** The marker an approved device starts with, from its verified grant. */
export function pqFloorMarkerFromGrant(
  grant: HybridDeviceApprovalGrant
): PqFloorMarker {
  return snapshotMarker({
    userId: grant.userId,
    floorSequence: grant.floor.sequence,
    floorEntryHash: grant.floor.entryHash,
    identityKeyHash: grant.identityKeyHash,
    identityMlDsaKeyHash: grant.floor.identityMlDsaKeyHash
  });
}

/** What the receiving device knows of its own approval. */
export interface DeviceApprovalGrantContext {
  /** The receiving device's own floor marker (a returning pending device has one), or null. */
  readonly marker: PqFloorMarker | null;
  /**
   * The version of the authenticated approval exchange: `hybrid` when it
   * committed to all four public keys (`deviceKeysHashV2`), `classical`
   * when it committed to the signing and unlock keys (`deviceKeysHash`).
   */
  readonly exchange: 'classical' | 'hybrid';
  /** The `pk_new` that exchange committed to; the grant must name it. */
  readonly deviceKeysHash: Uint8Array;
}

/**
 * Verifies a device approval grant under the floor rule. The grant's
 * version must match the approval exchange's, whatever the marker: a
 * hybrid exchange takes only a version 3 grant (`authentication-failed`
 * otherwise), so a forger of the approver's ECDSA key alone cannot answer
 * it with a classical grant; a classical exchange takes only versions 1
 * and 2 (`context-mismatch`). The grant must name the exchange's `pk_new`
 * (`context-mismatch`).
 *
 * - Version 3: hybrid signed by `approver`'s pair, which must be the keys
 *   the grant names (`context-mismatch`), and, with a marker for the same
 *   identity, carrying that floor (`chain-broken`). Its floor is the marker
 *   to persist (`pqFloorMarkerFromGrant`).
 * - Versions 1 and 2: version 1 signatures (`verifyDeviceApprovalGrant`),
 *   also refused when the receiver has a marker (`authentication-failed`).
 *
 * Whether the approver is a certified, non-pending device of the list the
 * grant names is checked once that list is verified (`certifiedPqDevice`).
 */
export async function verifyDeviceApprovalGrantForFloor(
  signed: SignedStatement,
  approver: {
    readonly ecdsaPublicKey: Uint8Array | CryptoKey;
    readonly mlDsaPublicKey?: Uint8Array;
  },
  context: DeviceApprovalGrantContext
): Promise<DeviceApprovalGrant | HybridDeviceApprovalGrant> {
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const exchange = context?.exchange;
  if (
    (exchange !== 'classical' && exchange !== 'hybrid') ||
    !isHash(context.deviceKeysHash) ||
    context.marker === undefined
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected the approval exchange, its pk_new and the marker'
    );
  }
  const pkNew = copyBytes(context.deviceKeysHash);
  const own = context.marker === null ? null : snapshotMarker(context.marker);
  const namesPkNew = (grant: DeviceApprovalGrant): void => {
    if (!equalBytes(grant.deviceKeysHash, pkNew)) {
      throw new E2eeError(
        'context-mismatch',
        'The grant names another device than the approval exchange'
      );
    }
  };
  if (statement[3] !== DEVICE_APPROVAL_GRANT_VERSION_3) {
    if (exchange === 'hybrid') {
      throw new E2eeError(
        'authentication-failed',
        'A hybrid approval exchange takes only a hybrid grant'
      );
    }
    if (own) refuseClassical('device approval grant');
    const classical = await verifyDeviceApprovalGrant(
      { statement, signature },
      approver.ecdsaPublicKey
    );
    namesPkNew(classical);
    return classical;
  }
  if (exchange !== 'hybrid') {
    throw new E2eeError(
      'context-mismatch',
      'A hybrid grant answers only a hybrid approval exchange'
    );
  }
  const value = decodeHybridDeviceApprovalGrant(statement);
  namesPkNew(value);
  const keys = snapshotSigner(approver);
  if (
    own &&
    own.userId === value.userId &&
    equalBytes(own.identityKeyHash, value.identityKeyHash) &&
    (own.floorSequence !== value.floor.sequence ||
      !equalBytes(own.floorEntryHash, value.floor.entryHash) ||
      !equalBytes(own.identityMlDsaKeyHash, value.floor.identityMlDsaKeyHash))
  ) {
    broken('The grant carries another PQ floor than this device saw');
  }
  const { ecdsaHash, mlDsaHash, keys: verifying } = await signerHashes(keys);
  if (
    !equalBytes(ecdsaHash, value.approverKeyHash) ||
    !equalBytes(mlDsaHash, value.approverMlDsaKeyHash)
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The grant names a different approver'
    );
  }
  if (
    !(await verifyHybrid(
      'device approval grant',
      statement,
      signature,
      verifying
    ))
  ) {
    throw new E2eeError(
      'authentication-failed',
      'Device approval grant signature is not valid'
    );
  }
  return value;
}

// --- Revocation cutoffs ----------------------------------------------------

/**
 * The identity pair signs a removal's cutoffs. The statement bytes are
 * those of `encodeRevocationCutoffs`, unchanged; only the signature is
 * hybrid.
 */
export async function signHybridRevocationCutoffs(
  identity: HybridSigningKey,
  value: RevocationCutoffs
): Promise<SignedStatement> {
  const statement = encodeRevocationCutoffs(value);
  return {
    statement,
    signature: await signHybrid('revocation cutoffs', statement, identity)
  };
}

/**
 * Verifies revocation cutoffs against a verified list under the floor
 * rule: a hybrid signature by the identity pair once the list has a floor;
 * a version 1 signature only for cutoffs naming an entry before the floor
 * (`authentication-failed` otherwise). A hybrid signature on a list without
 * a floor has no certified ML-DSA key (`context-mismatch`). The list,
 * generation and revoking-entry checks are `verifyRevocationCutoffs`'s.
 */
export async function verifyRevocationCutoffsForFloor(
  signed: SignedStatement,
  list: VerifiedPqDeviceList,
  expected: { readonly generation: number }
): Promise<RevocationCutoffs> {
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const value = decodeRevocationCutoffs(statement);
  if (signature[0] !== SIGNATURE_VERSION_2) {
    if (list.floor && value.entrySequence >= list.floor.sequence) {
      refuseClassical('revocation cutoffs');
    }
    return verifyRevocationCutoffs({ statement, signature }, list, expected);
  }
  if (!list.floor || !list.identityMlDsaKey) {
    throw new E2eeError(
      'context-mismatch',
      'The account has not switched: its identity has no ML-DSA key'
    );
  }
  if (
    !(await verifyHybrid('revocation cutoffs', statement, signature, {
      ecdsaPublicKey: list.identityKey,
      mlDsaPublicKey: list.identityMlDsaKey
    }))
  ) {
    throw new E2eeError(
      'authentication-failed',
      'Revocation cutoffs are not signed by the identity pair'
    );
  }
  checkRevocationCutoffsContext(value, list, expected);
  return value;
}
