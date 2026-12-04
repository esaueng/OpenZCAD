import {
  deviceKeysHash,
  fromBase64Url,
  fromHex,
  publicKeyHash,
  toBase64Url,
  toHex,
  type Bytes,
  type GuardOptions,
  type DeviceApprovalContactsHead,
  type DeviceApprovalKeys,
  type SignedDeviceListEntry,
  type SignedStatement
} from '@openzcad/crypto';
import {
  DEVICE_APPROVAL_GRANT_VERSION_3,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  certifiedPqDevice,
  decodeHybridDeviceApprovalGrant,
  deviceKeysHashV2,
  encodePqPublicKeyRecord,
  isPqDeviceListEntry,
  pqFloorMarkerFromGrant,
  pqPublicKeyHash,
  sealKeyV2,
  signHybridDeviceApprovalGrant,
  signPqDeviceListEntry,
  verifyDeviceApprovalGrantForFloor,
  type HybridDeviceApprovalGrant,
  type HybridSigningKey,
  type PqDeviceListEntry,
  type PqFloorMarker,
  type PqListedDevice,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type { E2eeApprovalRecord } from '@openzcad/shared';
import { EncryptionFlowError } from './accountKeys';
import type { StoredPqFloorMarker } from './pqFloorMarker';
import type { DevicePqPublicKeys } from './pqDeviceKeys';

/**
 * Device approval after the PQ floor (ADR-024, Per-account switch and the
 * PQ floor, "After the floor"; Hybrid signatures). The request carries the
 * new device's ML-KEM-768 and ML-DSA-65 public keys beside its P-256 pair;
 * the commitment, the scan code and the six digits bind all four through
 * the version 2 `deviceKeysHash`; the approver certifies the device in a
 * hybrid-signed version 4 entry, delivers the account key K₂ by Seal 2
 * only and answers with a version 3 grant, hybrid signed by its own pair
 * and carrying its floor.
 *
 * The exchange's version is fixed by the request: one that carries PQ keys
 * is a **hybrid exchange** and accepts only a version 3 grant; one without
 * is a classical exchange and accepts only versions 1 and 2. Before the
 * floor (and with `E2EE_PQ_SWITCH_ENABLED` off) the classical exchange is
 * today's flow, unchanged.
 */

export type ApprovalExchange = 'classical' | 'hybrid';

/** `pqFloorMarkers()`'s hex form, as the floor checks take it. */
export function markerBytes(marker: StoredPqFloorMarker): PqFloorMarker {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: fromHex(marker.floorEntryHash),
    identityKeyHash: fromHex(marker.identityKeyHash),
    identityMlDsaKeyHash: fromHex(marker.identityMlDsaKeyHash)
  };
}

/** A verified floor, as `pqFloorMarkers()` keeps it. */
export function storedMarker(marker: PqFloorMarker): StoredPqFloorMarker {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: toHex(marker.floorEntryHash),
    identityKeyHash: toHex(marker.identityKeyHash),
    identityMlDsaKeyHash: toHex(marker.identityMlDsaKeyHash)
  };
}

/** The keys a request names: the P-256 pair, and the PQ pair if hybrid. */
export interface ApprovalDeviceKeys {
  readonly signingKey: Uint8Array;
  readonly unlockKey: Uint8Array;
  readonly pq: DevicePqPublicKeys | null;
}

export const exchangeOf = (keys: Pick<ApprovalDeviceKeys, 'pq'>) =>
  keys.pq ? ('hybrid' as const) : ('classical' as const);

/**
 * `pk_new` of the exchange: version 1 (`deviceKeysHash` of the P-256 pair)
 * for a classical exchange, version 2 (`deviceKeysHashV2`, all four keys)
 * for a hybrid one. The scan code carries it; a grant names it.
 */
export async function approvalKeysHash(
  keys: ApprovalDeviceKeys,
  /** The operation's guard, around each hash (`GuardOptions`). */
  guard?: GuardOptions
): Promise<Bytes> {
  return keys.pq
    ? deviceKeysHashV2(
        {
          signingKey: keys.signingKey,
          unlockKey: keys.unlockKey,
          mlDsaPublicKey: keys.pq.mlDsaPublicKey,
          mlKemPublicKey: keys.pq.mlKemPublicKey
        },
        guard
      )
    : deviceKeysHash(keys.signingKey, keys.unlockKey, guard);
}

/** What the commitment and the six digits bind for the exchange. */
export async function approvalBindingKeys(
  keys: ApprovalDeviceKeys
): Promise<DeviceApprovalKeys> {
  return keys.pq
    ? { keysHash: await approvalKeysHash(keys) }
    : [keys.signingKey, keys.unlockKey];
}

/** The PQ fields of a version 3 approval request, base64url. */
export function approvalRequestPqFields(pq: DevicePqPublicKeys): {
  readonly mlKemKey: string;
  readonly mlDsaKey: string;
} {
  return {
    mlKemKey: toBase64Url(pq.mlKemPublicKey),
    mlDsaKey: toBase64Url(pq.mlDsaPublicKey)
  };
}

/**
 * The PQ keys an approval record carries, or null for a classical request.
 * One key without the other, or a key of the wrong length, is refused: the
 * relay changed the request.
 */
export function approvalRecordPqKeys(
  record: Pick<E2eeApprovalRecord, 'mlKemKey' | 'mlDsaKey'>
): DevicePqPublicKeys | null {
  const kem = record.mlKemKey ?? null;
  const dsa = record.mlDsaKey ?? null;
  if (kem === null && dsa === null) return null;
  try {
    if (kem === null || dsa === null) throw new Error('half');
    return {
      mlKemPublicKey: fromBase64Url(kem, ML_KEM_768_PUBLIC_KEY_BYTES),
      mlDsaPublicKey: fromBase64Url(dsa, ML_DSA_65_PUBLIC_KEY_BYTES)
    };
  } catch {
    throw new EncryptionFlowError(
      'commitment-mismatch',
      'The new device’s post-quantum keys are malformed. Do not approve it.'
    );
  }
}

export const sameOptionalPqKeys = (
  a: DevicePqPublicKeys | null,
  b: DevicePqPublicKeys | null
) =>
  a === null || b === null
    ? a === b
    : toHex(a.mlKemPublicKey) === toHex(b.mlKemPublicKey) &&
      toHex(a.mlDsaPublicKey) === toHex(b.mlDsaPublicKey);

/** The grant format version byte (`"OZG" | u8 version`). */
export function grantVersion(statement: Uint8Array): number {
  return statement.byteLength > 3 ? statement[3]! : 0;
}

/**
 * A grant's version must match the exchange: a hybrid exchange never
 * accepts a classical grant, and a classical exchange never a version 3
 * one, whose `pk_new` covers keys that exchange did not bind.
 */
export function requireGrantForExchange(
  exchange: ApprovalExchange,
  statement: Uint8Array
): void {
  const hybrid = grantVersion(statement) === DEVICE_APPROVAL_GRANT_VERSION_3;
  if (exchange === 'hybrid' && !hybrid)
    throw new EncryptionFlowError(
      'grant-invalid',
      'This post-quantum approval was answered without post-quantum protection. Do not use it; ask again from an updated device.'
    );
  if (exchange === 'classical' && hybrid)
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval does not match this request. Cancel it and ask again.'
    );
}

// --- The approving device --------------------------------------------------

/** The approving device's hybrid pair. */
export interface HybridApprover {
  readonly signingPublicKey: Uint8Array;
  readonly mlDsaPublicKey: Uint8Array;
  readonly signer: HybridSigningKey;
}

/** A new device's version 3 request, as the approver read it. */
export interface HybridApprovalRequest {
  readonly deviceId: string;
  readonly label: string;
  readonly keys: ApprovalDeviceKeys & { readonly pq: DevicePqPublicKeys };
}

/**
 * The approver's checks before anything is signed: the account must have
 * switched, the approving device must be certified with post-quantum keys
 * (not pending) and be using exactly those, and the request must be
 * hybrid. A classical request after the floor is refused: approving it
 * would deliver nothing (K₂ never has a Seal 1 copy) and certify a device
 * without post-quantum keys.
 */
export async function requireHybridApprover(
  list: VerifiedPqDeviceList,
  approver: Pick<HybridApprover, 'signingPublicKey' | 'mlDsaPublicKey'>,
  request: { readonly keys: ApprovalDeviceKeys }
): Promise<void> {
  if (!list.floor)
    throw new EncryptionFlowError(
      'invalid-request',
      'This account has not switched to post-quantum protection.'
    );
  if (!request.keys.pq)
    throw new EncryptionFlowError(
      'invalid-request',
      'Your account uses post-quantum protection, and the device asking to join cannot. Update OpenZCAD on that device and ask again.'
    );
  let listed;
  try {
    listed = certifiedPqDevice(
      list,
      await publicKeyHash(approver.signingPublicKey)
    );
  } catch {
    throw new EncryptionFlowError(
      'not-certified',
      'This device has not finished its post-quantum upgrade. Approve from an upgraded device, or upgrade this one first.'
    );
  }
  if (
    toHex(listed.pq.mlDsaKeyHash) !==
    toHex(await pqPublicKeyHash('ML-DSA-65', approver.mlDsaPublicKey))
  )
    throw new EncryptionFlowError(
      'key-mismatch',
      'This device’s post-quantum keys are not the ones your device list holds. Reload and try again.'
    );
}

/** The new device as a version 4 entry lists it. */
async function listedPqDevice(
  request: HybridApprovalRequest,
  addedAt: number,
  guard?: GuardOptions
): Promise<PqListedDevice> {
  return {
    deviceId: request.deviceId,
    label: request.label,
    signingKey: request.keys.signingKey,
    unlockKey: request.keys.unlockKey,
    addedAt,
    pq: {
      mlDsaKeyHash: await pqPublicKeyHash(
        'ML-DSA-65',
        request.keys.pq.mlDsaPublicKey,
        guard
      ),
      mlKemKeyHash: await pqPublicKeyHash(
        'ML-KEM-768',
        request.keys.pq.mlKemPublicKey,
        guard
      )
    }
  };
}

export type HybridCertification =
  /** Already listed with exactly these four keys: nothing to append. */
  | { readonly kind: 'certified' }
  /** A new device, or a pending device returning with its PQ keys. */
  | {
      readonly kind: 'append';
      readonly entry: PqDeviceListEntry;
      /** `encodePqPublicKeyRecord` of the device's ML-KEM and ML-DSA keys. */
      readonly records: readonly Bytes[];
    };

/**
 * What certifying the requested device takes. A device listed with other
 * keys is refused; a **pending** device (listed without PQ keys) returning
 * on an updated client gets its PQ keys in place of its pending row, not a
 * second row (ADR-024, Offline and un-upgraded devices).
 */
export async function hybridCertification(
  list: VerifiedPqDeviceList,
  request: HybridApprovalRequest,
  issuedAt: number,
  /** The operation's guard, around each key hash (`GuardOptions`). */
  guard?: GuardOptions
): Promise<HybridCertification> {
  const head = list.head;
  if (!isPqDeviceListEntry(head))
    throw new EncryptionFlowError(
      'invalid-request',
      'This account has not switched to post-quantum protection.'
    );
  const wanted = await listedPqDevice(request, issuedAt, guard);
  const current = list.devices.find((d) => d.deviceId === request.deviceId);
  if (current) {
    if (
      toHex(current.signingKey) !== toHex(request.keys.signingKey) ||
      toHex(current.unlockKey) !== toHex(request.keys.unlockKey)
    )
      throw new EncryptionFlowError(
        'key-mismatch',
        'The device list already holds different keys for this device. Do not approve it.'
      );
    if (current.pq) {
      if (
        toHex(current.pq.mlDsaKeyHash) !== toHex(wanted.pq!.mlDsaKeyHash) ||
        toHex(current.pq.mlKemKeyHash) !== toHex(wanted.pq!.mlKemKeyHash)
      )
        throw new EncryptionFlowError(
          'key-mismatch',
          'The device list already holds different post-quantum keys for this device. Do not approve it.'
        );
      return { kind: 'certified' };
    }
  }
  const devices = current
    ? head.devices.map((d) =>
        d.deviceId === request.deviceId ? { ...d, pq: wanted.pq } : d
      )
    : [...head.devices, wanted];
  return {
    kind: 'append',
    entry: {
      ...head,
      sequence: head.sequence + 1,
      previousEntryHash: list.headHash,
      previousIdentityKeyHash: null,
      issuedAt,
      devices,
      revoked: [],
      floor: null
    },
    records: [
      encodePqPublicKeyRecord('ML-KEM-768', request.keys.pq.mlKemPublicKey),
      encodePqPublicKeyRecord('ML-DSA-65', request.keys.pq.mlDsaPublicKey)
    ]
  };
}

/**
 * Signs the certifying entry with the identity pair and seals K₂ to the
 * device by Seal 2, the only way K₂ is ever delivered. The pair's guard
 * (`assertActive`) is checked by the signature and again before the seal.
 */
export async function signHybridCertification(
  userId: string,
  request: HybridApprovalRequest,
  entry: PqDeviceListEntry,
  identity: HybridSigningKey,
  accountKey: Uint8Array
): Promise<{
  readonly signed: SignedDeviceListEntry;
  readonly wrapped: Bytes;
}> {
  const signed = await signPqDeviceListEntry(identity, entry);
  // After the signature's await: once the operation ended, K₂ is sealed to
  // nobody.
  identity.assertActive?.();
  const wrapped = await sealKeyV2(
    {
      ecdhPublicKey: request.keys.unlockKey,
      mlKemPublicKey: request.keys.pq.mlKemPublicKey
    },
    accountKey,
    {
      purpose: 'account-key',
      userId,
      method: 'device',
      unlockId: request.deviceId
    },
    // And after each of the seal's awaits, before K₂ is encrypted.
    identity.assertActive ? { assertActive: identity.assertActive } : {}
  );
  return { signed, wrapped };
}

/**
 * The version 3 grant, hybrid signed by the approving device's pair, naming
 * `list`'s head (which certifies the device) and its floor.
 */
export async function signHybridApprovalGrant(
  userId: string,
  list: VerifiedPqDeviceList,
  request: HybridApprovalRequest,
  approver: HybridApprover,
  contacts: DeviceApprovalContactsHead,
  issuedAt: number
): Promise<SignedStatement> {
  const floor = list.floor;
  if (!floor || !list.identityMlDsaKeyHash)
    throw new EncryptionFlowError(
      'invalid-request',
      'This account has not switched to post-quantum protection.'
    );
  if (
    !list.devices.some((d) => d.deviceId === request.deviceId && d.pq !== null)
  )
    throw new EncryptionFlowError(
      'grant-invalid',
      'The device list does not certify the device being approved.'
    );
  // The signer's guard (the approval's) runs around every hash below too,
  // so a lock while the grant is prepared starts nothing after it.
  const guard: GuardOptions = approver.signer.assertActive
    ? { assertActive: approver.signer.assertActive }
    : {};
  const grant: HybridDeviceApprovalGrant = {
    userId,
    deviceKeysHash: await approvalKeysHash(request.keys, guard),
    deviceId: request.deviceId,
    identityKeyHash: list.identityKeyHash,
    headSequence: list.head.sequence,
    headHash: list.headHash,
    certified: true,
    approverKeyHash: await publicKeyHash(approver.signingPublicKey, guard),
    issuedAt,
    contacts,
    floor: {
      sequence: floor.sequence,
      entryHash: floor.entryHash,
      identityMlDsaKeyHash: list.identityMlDsaKeyHash
    },
    approverMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      approver.mlDsaPublicKey,
      guard
    )
  };
  return signHybridDeviceApprovalGrant(approver.signer, grant);
}

// --- The new device ---------------------------------------------------------

/**
 * Verifies a version 3 grant on the requesting device against the account's
 * list, verified under the floor rule (and this device's marker, if it has
 * one), and returns the marker to persist. The approver must be a
 * certified, non-pending device of that list whose ML-DSA key is the one
 * the grant names; the grant must cover this device's four keys, name a
 * head of the list that certifies them, and carry the list's floor.
 */
export async function verifyHybridApprovalGrant(input: {
  readonly userId: string;
  readonly signed: SignedStatement;
  readonly list: VerifiedPqDeviceList;
  readonly device: {
    readonly deviceId: string;
    readonly keys: ApprovalDeviceKeys & { readonly pq: DevicePqPublicKeys };
  };
  /** The compare form's authenticated key, or null for the scan form. */
  readonly approverKey: Uint8Array | null;
  /** Fetches a certified PQ public key by its hash. */
  readonly publicKey: (
    algorithm: 'ML-DSA-65',
    keyHash: Uint8Array
  ) => Promise<Bytes>;
  readonly marker: PqFloorMarker | null;
}): Promise<{
  readonly grant: HybridDeviceApprovalGrant;
  readonly marker: PqFloorMarker;
}> {
  const { list, signed } = input;
  requireGrantForExchange('hybrid', signed.statement);
  const invalid = (message: string): never => {
    throw new EncryptionFlowError('grant-invalid', message);
  };
  let claimed: HybridDeviceApprovalGrant;
  try {
    claimed = decodeHybridDeviceApprovalGrant(signed.statement);
  } catch {
    return invalid('The approval is malformed.');
  }
  const approverRow = list.devices.find(
    (d) => toHex(d.signingKeyHash) === toHex(claimed.approverKeyHash) && d.pq
  );
  if (!approverRow?.pq)
    return invalid(
      'The approving device has not finished its post-quantum upgrade.'
    );
  if (
    input.approverKey &&
    toHex(await publicKeyHash(input.approverKey)) !==
      toHex(approverRow.signingKeyHash)
  )
    return invalid('The approval was not signed by the device you compared.');
  if (
    toHex(approverRow.pq.mlDsaKeyHash) !== toHex(claimed.approverMlDsaKeyHash)
  )
    return invalid('The approval names other post-quantum keys.');
  const approverMlDsa = await input.publicKey(
    'ML-DSA-65',
    approverRow.pq.mlDsaKeyHash
  );
  const keysHash = await approvalKeysHash(input.device.keys);
  let grant: HybridDeviceApprovalGrant;
  try {
    grant = (await verifyDeviceApprovalGrantForFloor(
      signed,
      {
        ecdsaPublicKey: approverRow.signingKey,
        mlDsaPublicKey: approverMlDsa
      },
      { marker: input.marker, exchange: 'hybrid', deviceKeysHash: keysHash }
    )) as HybridDeviceApprovalGrant;
  } catch {
    return invalid('The approval was not signed by the approving device.');
  }
  const head = list.entries[grant.headSequence];
  const floor = list.floor;
  const listed = list.devices.find((d) => d.deviceId === input.device.deviceId);
  const mlDsaHash = await pqPublicKeyHash(
    'ML-DSA-65',
    input.device.keys.pq.mlDsaPublicKey
  );
  const mlKemHash = await pqPublicKeyHash(
    'ML-KEM-768',
    input.device.keys.pq.mlKemPublicKey
  );
  if (
    grant.userId !== input.userId ||
    grant.deviceId !== input.device.deviceId ||
    toHex(grant.deviceKeysHash) !== toHex(keysHash) ||
    toHex(grant.identityKeyHash) !== toHex(list.identityKeyHash) ||
    !head ||
    toHex(head.hash) !== toHex(grant.headHash) ||
    !floor ||
    grant.floor.sequence !== floor.sequence ||
    toHex(grant.floor.entryHash) !== toHex(floor.entryHash) ||
    !list.identityMlDsaKeyHash ||
    toHex(grant.floor.identityMlDsaKeyHash) !== toHex(list.identityMlDsaKeyHash)
  )
    return invalid(
      'The approval does not match this device or its device list.'
    );
  if (
    !grant.certified ||
    !listed?.pq ||
    toHex(listed.signingKey) !== toHex(input.device.keys.signingKey) ||
    toHex(listed.unlockKey) !== toHex(input.device.keys.unlockKey) ||
    toHex(listed.pq.mlDsaKeyHash) !== toHex(mlDsaHash) ||
    toHex(listed.pq.mlKemKeyHash) !== toHex(mlKemHash)
  )
    return invalid(
      'The approval claims a certification the device list does not hold.'
    );
  return { grant, marker: pqFloorMarkerFromGrant(grant) };
}
