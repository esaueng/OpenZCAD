/**
 * The Worker's half of identity and device enrolment after an account's PQ
 * floor (ADR-024 amendment 2026-12-02: Hybrid signatures; Per-account switch
 * and the PQ floor, "After the floor" and "Anti-downgrade"; Per-credential
 * migration; roadmap L20, wave 6A):
 *
 * - **Device approval, version 3.** The request carries the new device's
 *   ML-KEM-768 and ML-DSA-65 public keys, which the Worker checks and relays
 *   to the approver. Such a request is a hybrid exchange and takes only a
 *   version 3 grant, hybrid signed by a certified, non-pending approver and
 *   naming the account's floor and a head that certifies all four keys. K₂
 *   reaches the new device only by the Seal 2 `account-key` wrap of the
 *   append that certifies it, never by a read-only approval copy.
 * - **A version 4 genesis.** A first setup may start at its own floor, and a
 *   switched account's replacement identity must: every device and target
 *   of it has post-quantum keys, nothing is pending or historical, and every
 *   target receives the identity's ML-DSA seed (`identity-pq-key`).
 * - **A version 2 identity transition.** A switched identity is replaced
 *   only under a hybrid transition, signed by the marked identity pair or a
 *   live device of it with certified post-quantum keys, naming the new
 *   genesis and its identity ML-DSA key.
 *
 * Migration 0075 (with 0074) stores all of this; until it is applied these
 * paths answer 503 and every classical path works as before.
 */
import {
  E2eeError,
  fromBase64Url,
  publicKeyHash,
  toBase64Url,
  toHex,
  type SignedStatement
} from '@openzcad/crypto';
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  certifiedPqDevice,
  decodeHybridDeviceApprovalGrant,
  decodeHybridIdentityTransition,
  deviceKeysHashV2,
  encodePqPublicKeyRecord,
  isPqDeviceListEntry,
  pqPublicKeyHash,
  verifyDeviceApprovalGrantForFloor,
  verifyIdentityTransitionForFloor,
  verifyPqPublicKeyRecord,
  type HybridDeviceApprovalGrant,
  type HybridIdentityTransition,
  type PqDeviceRecord,
  type PqKeyAlgorithm,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import {
  PQ_FLOOR_HYBRID_REQUIRED_CODE,
  PqKeysError,
  isE2eePqKeyStorageReady,
  parsePqKeyRecord
} from './e2eePqKeys';

function refuse(status: number, code: string, message: string): never {
  throw new PqKeysError(status, code, message);
}

function invalid(message: string): never {
  refuse(400, 'E2EE_REQUEST_INVALID', message);
}

// --- Storage -----------------------------------------------------------------

/**
 * Migration 0075 is installed: `e2ee_key_wraps` takes `identity-pq-key`,
 * `e2ee_device_approvals` has the request's PQ key columns and the wider
 * grant checks, and `e2ee_identities` the version 2 transition columns.
 */
export const isE2eePqIdentityColumnsReady = cachedSchemaProbe(
  `SELECT
     (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
        AND name = 'e2ee_key_wraps' AND sql LIKE '%''identity-pq-key''%') AS wraps,
     (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
        AND name = 'e2ee_device_approvals' AND sql LIKE '%ml_dsa_key%') AS approvals,
     (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
        AND name = 'e2ee_identities' AND sql LIKE '%pq_transition_signature%') AS identities`,
  (row) => row?.wraps === 1 && row.approvals === 1 && row.identities === 1
);

/** Both stage (b) migrations (0074 and 0075) are installed. */
export async function isE2eePqIdentityStorageReady(
  db: D1Database
): Promise<boolean> {
  return (
    (await isE2eePqKeyStorageReady(db)) &&
    (await isE2eePqIdentityColumnsReady(db))
  );
}

/** Refuses a stage (b) write until migrations 0074 and 0075 are applied. */
export async function requirePqIdentityStorage(db: D1Database): Promise<void> {
  if (!(await isE2eePqIdentityStorageReady(db))) {
    refuse(
      503,
      'E2EE_UNAVAILABLE',
      'Post-quantum keys are unavailable until the database is updated.'
    );
  }
}

/**
 * The ML-DSA-65 key a record of `generation` holds for `keyHash`, checked
 * against it, or null when none is stored.
 */
export async function storedMlDsaPublicKey(
  db: D1Database,
  userId: string,
  generation: number,
  keyHash: Uint8Array
): Promise<Uint8Array | null> {
  const row = await db
    .prepare(
      `SELECT record FROM e2ee_pq_public_keys
       WHERE user_id = ? AND generation = ? AND key_hash = ?
         AND algorithm = 'ML-DSA-65'`
    )
    .bind(userId, generation, toHex(keyHash))
    .first<{ record: string }>();
  if (!row) return null;
  return verifyPqPublicKeyRecord(fromBase64Url(row.record), {
    algorithm: 'ML-DSA-65',
    keyHash
  });
}

// --- Approval requests -------------------------------------------------------

/** A version 3 request's post-quantum public keys, checked. */
export interface ApprovalPqKeys {
  /** Canonical base64url, as stored and relayed. */
  readonly mlKemKey: string;
  readonly mlDsaKey: string;
  readonly mlKemPublicKey: Uint8Array;
  readonly mlDsaPublicKey: Uint8Array;
}

const base64UrlChars = (bytes: number) => Math.ceil((bytes * 4) / 3);

/**
 * One public key of a request: base64url of exactly its algorithm's length,
 * canonical, and a valid key (`parsePqKeyRecord` runs the FIPS 203 modulus
 * check on an ML-KEM key).
 */
async function approvalPqKey(
  value: unknown,
  field: string,
  algorithm: PqKeyAlgorithm
): Promise<{ text: string; key: Uint8Array }> {
  const bytes =
    algorithm === 'ML-KEM-768'
      ? ML_KEM_768_PUBLIC_KEY_BYTES
      : ML_DSA_65_PUBLIC_KEY_BYTES;
  if (typeof value !== 'string' || value.length !== base64UrlChars(bytes)) {
    invalid(`${field} must be a ${bytes}-byte ${algorithm} public key`);
  }
  let key: Uint8Array;
  try {
    key = fromBase64Url(value);
  } catch {
    invalid(`${field} is not base64url`);
  }
  if (key.byteLength !== bytes || toBase64Url(key) !== value) {
    invalid(`${field} must be a ${bytes}-byte ${algorithm} public key`);
  }
  let record: Uint8Array;
  try {
    record = encodePqPublicKeyRecord(algorithm, key);
  } catch (error) {
    if (error instanceof E2eeError) {
      invalid(`${field} is not a valid ${algorithm} key: ${error.message}`);
    }
    throw error;
  }
  await parsePqKeyRecord(toBase64Url(record), field);
  return { text: value, key };
}

/**
 * The post-quantum keys of an approval request (`mlKemKey`, `mlDsaKey`):
 * both or neither. Null for a classical request.
 */
export async function parseApprovalPqKeys(
  body: Record<string, unknown>
): Promise<ApprovalPqKeys | null> {
  const kem = body.mlKemKey;
  const dsa = body.mlDsaKey;
  if (kem === undefined && dsa === undefined) return null;
  if (kem === undefined || dsa === undefined) {
    invalid('A post-quantum approval request carries mlKemKey and mlDsaKey');
  }
  const mlKem = await approvalPqKey(kem, 'mlKemKey', 'ML-KEM-768');
  const mlDsa = await approvalPqKey(dsa, 'mlDsaKey', 'ML-DSA-65');
  return {
    mlKemKey: mlKem.text,
    mlDsaKey: mlDsa.text,
    mlKemPublicKey: mlKem.key,
    mlDsaPublicKey: mlDsa.key
  };
}

/** Refuses a classical approval request for an account past its floor. */
export function refuseClassicalApprovalRequest(): never {
  refuse(
    400,
    PQ_FLOOR_HYBRID_REQUIRED_CODE,
    'This account uses post-quantum keys: ask for approval with this device’s post-quantum keys. Update OpenZCAD and try again.'
  );
}

// --- Approval grants, version 3 ------------------------------------------------

/** What a version 3 grant is checked against: the stored request. */
export interface HybridApprovalRequestRow {
  readonly userId: string;
  readonly deviceId: string;
  readonly signingKey: Uint8Array;
  readonly unlockKey: Uint8Array;
  readonly mlKemPublicKey: Uint8Array;
  readonly mlDsaPublicKey: Uint8Array;
}

/**
 * Verifies a version 3 grant for a hybrid request against the current,
 * switched list. Refused: a grant that is not version 3 or not hybrid
 * signed, one that names another account, device, `pk_new` (version 2
 * `deviceKeysHash` of the request's four keys), identity or floor; an
 * approver that is not a live device of the list with certified PQ keys
 * (`E2EE_APPROVER_UNKNOWN`), or whose ML-DSA key is not the one the grant
 * names; and a signature that does not verify under both halves.
 *
 * Returns the grant, its approver and whether the list's head already
 * certifies the device with exactly the four keys. The caller checks the
 * head, `certified` and the batch fence as for older grants.
 */
export async function verifyHybridApprovalGrant(
  db: D1Database,
  generation: number,
  list: VerifiedPqDeviceList,
  request: HybridApprovalRequestRow,
  signed: SignedStatement
): Promise<{
  grant: HybridDeviceApprovalGrant;
  approver: PqDeviceRecord;
  certifiedHere: boolean;
}> {
  const floor = list.floor;
  if (!floor || !list.identityMlDsaKeyHash) {
    invalid("A version 3 grant needs the account's post-quantum floor");
  }
  let grant: HybridDeviceApprovalGrant;
  try {
    grant = decodeHybridDeviceApprovalGrant(signed.statement);
  } catch (error) {
    if (error instanceof E2eeError) {
      invalid(`The grant is not a version 3 grant: ${error.message}`);
    }
    throw error;
  }
  const mlDsaKeyHash = await pqPublicKeyHash(
    'ML-DSA-65',
    request.mlDsaPublicKey
  );
  const mlKemKeyHash = await pqPublicKeyHash(
    'ML-KEM-768',
    request.mlKemPublicKey
  );
  const keysHash = await deviceKeysHashV2({
    signingKey: request.signingKey,
    unlockKey: request.unlockKey,
    mlDsaPublicKey: request.mlDsaPublicKey,
    mlKemPublicKey: request.mlKemPublicKey
  });
  if (
    grant.userId !== request.userId ||
    grant.deviceId !== request.deviceId ||
    toHex(grant.deviceKeysHash) !== toHex(keysHash) ||
    toHex(grant.identityKeyHash) !== toHex(list.identityKeyHash)
  ) {
    invalid('The grant does not describe this approval');
  }
  if (
    grant.floor.sequence !== floor.sequence ||
    toHex(grant.floor.entryHash) !== toHex(floor.entryHash) ||
    toHex(grant.floor.identityMlDsaKeyHash) !== toHex(list.identityMlDsaKeyHash)
  ) {
    invalid('The grant carries another post-quantum floor');
  }
  const approverUnknown = (): never =>
    refuse(
      403,
      'E2EE_APPROVER_UNKNOWN',
      'Only a device in the current device list with post-quantum keys can approve.'
    );
  let approver: PqDeviceRecord & {
    readonly pq: NonNullable<PqDeviceRecord['pq']>;
  };
  try {
    approver = certifiedPqDevice(list, grant.approverKeyHash);
  } catch (error) {
    if (error instanceof E2eeError) approverUnknown();
    throw error;
  }
  if (toHex(approver.pq.mlDsaKeyHash) !== toHex(grant.approverMlDsaKeyHash)) {
    approverUnknown();
  }
  const approverMlDsa = await storedMlDsaPublicKey(
    db,
    request.userId,
    generation,
    approver.pq.mlDsaKeyHash
  );
  if (!approverMlDsa) {
    // The append that certified it stored the record; never expected.
    throw new Error("The approver's certified ML-DSA key has no record");
  }
  try {
    await verifyDeviceApprovalGrantForFloor(
      signed,
      { ecdsaPublicKey: approver.signingKey, mlDsaPublicKey: approverMlDsa },
      { marker: null, exchange: 'hybrid', deviceKeysHash: keysHash }
    );
  } catch (error) {
    if (error instanceof E2eeError) {
      refuse(403, 'E2EE_APPROVER_UNKNOWN', 'The grant signature is not valid.');
    }
    throw error;
  }
  const certifiedHere = list.devices.some(
    (d) =>
      d.deviceId === request.deviceId &&
      toHex(d.signingKey) === toHex(request.signingKey) &&
      toHex(d.unlockKey) === toHex(request.unlockKey) &&
      d.pq !== null &&
      toHex(d.pq.mlDsaKeyHash) === toHex(mlDsaKeyHash) &&
      toHex(d.pq.mlKemKeyHash) === toHex(mlKemKeyHash)
  );
  return { grant, approver, certifiedHere };
}

// --- A version 4 genesis -------------------------------------------------------

/**
 * A new identity that starts at its own floor (a first setup, or a switched
 * account's replacement): its first entry is the floor, with an empty
 * contacts head (a new generation's contacts list starts empty) and no
 * historical wraps (no credential predates it); every device and target has
 * post-quantum keys; and every target receives the identity's ML-DSA seed.
 * The other wraps are checked as for any genesis, Seal 2 by the caller.
 */
export function checkPqGenesis(
  list: VerifiedPqDeviceList,
  wraps: readonly { purpose: string; targetId: string }[]
): void {
  const head = list.head;
  if (!isPqDeviceListEntry(head) || !list.floor || head.sequence !== 0) {
    invalid('A post-quantum identity starts at its own floor');
  }
  const floor = head.floor;
  if (!floor || floor.contactsHead !== null) {
    invalid("A new identity's floor names an empty contacts list");
  }
  if (floor.historicalWraps.length > 0) {
    invalid("A new identity's floor keeps no historical wraps");
  }
  for (const device of head.devices) {
    if (!device.pq) {
      invalid(`${device.deviceId} has no post-quantum keys`);
    }
  }
  for (const target of head.unlockTargets) {
    if (!target.mlKemKeyHash) {
      invalid(`${target.targetId} has no ML-KEM key`);
    }
    if (
      !wraps.some(
        (w) => w.purpose === 'identity-pq-key' && w.targetId === target.targetId
      )
    ) {
      invalid(`The identity's ML-DSA seed is not sealed to ${target.targetId}`);
    }
  }
}

// --- A version 2 identity transition -------------------------------------------

/**
 * Verifies a switched identity's replacement under its version 2
 * transition: for the marked user and old identity, naming the new genesis,
 * identity key and identity ML-DSA key, hybrid signed by the old identity
 * pair or by a live device of the old list with certified post-quantum
 * keys (its ML-DSA key read from the old generation's records).
 */
export async function verifyHybridReplacement(
  db: D1Database,
  input: {
    readonly userId: string;
    readonly oldGeneration: number;
    readonly oldIdentityKey: Uint8Array;
    readonly oldList: VerifiedPqDeviceList;
    readonly newList: VerifiedPqDeviceList;
    readonly newIdentityKey: Uint8Array;
    readonly transition: SignedStatement;
  }
): Promise<HybridIdentityTransition> {
  const { oldList, newList } = input;
  const marker = oldList.marker;
  if (!marker || !oldList.identityMlDsaKey) {
    invalid(
      'A version 2 identity transition replaces only a switched identity'
    );
  }
  const unauthorized = (): never =>
    refuse(
      403,
      'E2EE_TRANSITION_UNAUTHORIZED',
      'Only the old identity or one of its post-quantum devices can replace it.'
    );
  let decoded: HybridIdentityTransition;
  try {
    decoded = decodeHybridIdentityTransition(input.transition.statement);
  } catch (error) {
    if (error instanceof E2eeError) {
      invalid(`The identity transition is malformed: ${error.message}`);
    }
    throw error;
  }
  if (
    decoded.userId !== input.userId ||
    toHex(decoded.oldIdentityKeyHash) !==
      toHex(await publicKeyHash(input.oldIdentityKey)) ||
    toHex(decoded.newIdentityKey) !== toHex(input.newIdentityKey) ||
    toHex(decoded.newGenesisHash) !== toHex(newList.headHash) ||
    !newList.identityMlDsaKeyHash ||
    toHex(decoded.newIdentityMlDsaKeyHash) !==
      toHex(newList.identityMlDsaKeyHash)
  ) {
    invalid('The identity transition does not describe this replacement');
  }
  let signer: { ecdsaPublicKey: Uint8Array; mlDsaPublicKey: Uint8Array };
  if (decoded.signer === 'identity') {
    signer = {
      ecdsaPublicKey: input.oldIdentityKey,
      mlDsaPublicKey: oldList.identityMlDsaKey
    };
  } else {
    let device: PqDeviceRecord & {
      readonly pq: NonNullable<PqDeviceRecord['pq']>;
    };
    try {
      device = certifiedPqDevice(oldList, decoded.signerKeyHash);
    } catch (error) {
      if (error instanceof E2eeError) unauthorized();
      throw error;
    }
    const mlDsa = await storedMlDsaPublicKey(
      db,
      input.userId,
      input.oldGeneration,
      device.pq.mlDsaKeyHash
    );
    if (!mlDsa)
      throw new Error("A certified device's ML-DSA key has no record");
    signer = { ecdsaPublicKey: device.signingKey, mlDsaPublicKey: mlDsa };
  }
  try {
    await verifyIdentityTransitionForFloor(input.transition, signer, marker);
  } catch (error) {
    if (error instanceof E2eeError) unauthorized();
    throw error;
  }
  return decoded;
}
