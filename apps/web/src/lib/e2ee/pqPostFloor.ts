/**
 * The account flows of a switched account after its PQ floor (ADR-024
 * amendment 2026-12-02, Per-account switch and the PQ floor, "After the
 * floor"; Hybrid signatures; Per-credential migration; Anti-downgrade).
 * Before this module these were refused once an account switched:
 *
 * - `rotateAccountKeysPq`: removing a device or passkey, or revoking the
 *   read-only devices. A hybrid-signed version 4 entry rotates the account
 *   key; the new key goes by Seal 2 only, to devices and migrated targets
 *   with certified PQ keys (a pending device and an un-migrated passkey get
 *   nothing new), `previous-account-key` wraps new over old, the cutoffs
 *   are hybrid signed, and this page holds the new key at once, so every
 *   project epoch processed from here on is wrapped under it only.
 * - `addPasskeyPq`: a new passkey target with an ML-KEM-768 key,
 *   `unlock-target-key` version 2, and K, the identity key and its ML-DSA
 *   seed by Seal 2, certified in a hybrid entry.
 * - `replaceRecoveryKeyPq`: the recovery-key target is fixed for the life
 *   of an identity, so a new recovery key is a new identity. For a
 *   switched account its first entry is version 4 and a PQ floor of its
 *   own, its recovery target migrated in it, and the transition is version
 *   2, hybrid signed by the old identity pair or this device's pair.
 * - `certifyOwnDevicePq`: this browser enrolled (or a pending device
 *   upgraded in place) by the recovery key or a passkey, with its own PQ
 *   keys, K by Seal 2.
 * - `createPqApprovalAccess`: the `PqApprovalAccess` a version 3 device
 *   approval needs, over the account's own routes.
 *
 * Every write checks `E2EE_PQ_SWITCH_ENABLED` first. Loaded lazily by
 * `accountKeys.ts`: this module imports `@openzcad/crypto/post-quantum`
 * statically, so a classical account never loads ML-KEM or ML-DSA.
 */

import {
  accountKeyCommitment,
  accountKeySequence,
  deviceListEntryHash,
  exportPrivateKey,
  exportPublicKey,
  fromBase64Url,
  fromHex,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  importEncryptionPrivateKey,
  nextDeviceListEntry,
  publicKeyHash,
  toBase64Url,
  toHex,
  wrapKey,
  type Bytes,
  type DeviceListPin,
  type SignedDeviceListEntry,
  type UnlockTarget
} from '@openzcad/crypto';
import {
  certifiedPqDevice,
  decodeHybridDeviceApprovalGrant,
  decodePqDeviceListEntry,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  isPqDeviceListEntry,
  pqPublicKeyHash,
  sealKeyV2,
  signHybridIdentityTransition,
  signPqDeviceListEntry,
  verifyPqDeviceList,
  wrapUnlockTargetKeyV2,
  type HybridSigningKey,
  type PqDeviceListEntry,
  type PqKeyAlgorithm,
  type PqListedDevice,
  type PqUnlockTarget,
  type SealV2Context,
  type SealV2PublicKeys,
  type UnlockTargetKeyV2Context,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountKeyHistoryInput,
  E2eeAccountResponse,
  E2eeReplaceIdentityRequest,
  E2eeSignedStatementRecord,
  E2eeWrapInput
} from '@openzcad/shared';
import { DEVICE_LIST_REALM, inDeviceListRealm } from '../deploymentRealm';
import {
  EncryptionFlowError,
  loadEncryption,
  openHybridIdentity,
  postFloorInternals,
  type AccountView,
  type E2eeContext,
  type EncryptionState,
  type RemovalParticipantStep,
  type SignedRemovalStep,
  type UnlockAuthorization
} from './accountKeys';
import { E2eeApiError } from './e2eeApi';
import type { StoredDevice } from './deviceStore';
import { browserPasskeys, failedPasskeyEnrollment } from './passkeys';
import type { PqApprovalAccess } from './pqApprovalAccess';
import {
  hybridCertification,
  signHybridCertification
} from './pqDeviceApproval';
import {
  devicePqPublicKeys,
  getOrCreatePqDeviceKeys,
  hybridDeviceSigningKey,
  loadPqDeviceKeys,
  openPqDevicePrivateKeys,
  storedPqDeviceRecipient,
  type PqDevicePrivateKeys
} from './pqDeviceKeys';
import { pqFloorMarkers } from './pqFloorMarker';
import {
  certifiedKey,
  markerText,
  openDeviceAccountKeyPq,
  pqSwitchEnabled,
  requirePqSwitchEnabled,
  seedRepairs,
  verifyAccountDeviceListPq,
  type E2eePqDeviceListAppendRequest,
  type PqIdentityRecord,
  type PqWrapInput
} from './pqSwitch';
import { rememberUnlockedAccount, unlockedAccount } from './unlockedKeys';

const b64 = toBase64Url;
const sameBytes = (a: Uint8Array, b: Uint8Array) => toHex(a) === toHex(b);
const now = (ctx: E2eeContext) => (ctx.now ?? Date.now)();
const {
  afterIdentityKey,
  listed,
  passkeyContext,
  persistDeviceList,
  pinEmptyContacts,
  requireActiveKeyContext
} = postFloorInternals;

function randomId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}${toHex(bytes)}`;
}

function targetMethod(target: Pick<UnlockTarget, 'kind'>) {
  return target.kind === 'recovery-key'
    ? ('recovery-key' as const)
    : ('passkey-prf' as const);
}

function sealContext(
  purpose: 'account-key' | 'identity-key' | 'identity-pq-key',
  userId: string,
  method: 'device' | 'recovery-key' | 'passkey-prf',
  unlockId: string
): SealV2Context {
  return { purpose, userId, method, unlockId } as SealV2Context;
}

function v2Context(
  userId: string,
  identityKeyHash: Uint8Array,
  target: Pick<UnlockTarget, 'kind' | 'targetId'>,
  identityMlDsaKeyHash: Uint8Array,
  floorEntryHash: Uint8Array
): UnlockTargetKeyV2Context {
  return {
    purpose: 'unlock-target-key',
    version: 2,
    userId,
    method: targetMethod(target),
    unlockId: target.targetId,
    identityKeyHash: toHex(identityKeyHash),
    identityMlDsaKeyHash: toHex(identityMlDsaKeyHash),
    floorEntryHash: toHex(floorEntryHash)
  };
}

/** A switched account's verified list, its floor and its version 4 head. */
interface SwitchedList {
  readonly list: VerifiedPqDeviceList;
  readonly head: PqDeviceListEntry;
  readonly floorEntryHash: Bytes;
  readonly identityMlDsaKeyHash: Bytes;
}

function requireSwitched(account: AccountView): SwitchedList {
  const list = account.list as VerifiedPqDeviceList;
  if (
    !list.floor ||
    !list.identityMlDsaKeyHash ||
    !isPqDeviceListEntry(list.head)
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'This page has an out-of-date view of your post-quantum keys. Reload and try again.'
    );
  }
  return {
    list,
    head: list.head,
    floorEntryHash: list.floor.entryHash,
    identityMlDsaKeyHash: list.identityMlDsaKeyHash
  };
}

/**
 * `base` (from `nextDeviceListEntry`, which keeps devices and targets as
 * the head lists them) as a version 4 entry: every kept device and target
 * keeps its PQ hashes, an added target gets `addedTargets`' hash.
 */
function pqEntry(
  switched: SwitchedList,
  base: ReturnType<typeof nextDeviceListEntry>,
  addedTargets: ReadonlyMap<string, Uint8Array> = new Map()
): PqDeviceListEntry {
  const devices = new Map(switched.head.devices.map((d) => [d.deviceId, d]));
  const targets = new Map(
    switched.head.unlockTargets.map((t) => [t.targetId, t])
  );
  return {
    ...base,
    identityMlDsaKeyHash: switched.identityMlDsaKeyHash,
    devices: base.devices.map((device): PqListedDevice => ({
      ...device,
      pq: devices.get(device.deviceId)?.pq ?? null
    })),
    unlockTargets: base.unlockTargets.map((target): PqUnlockTarget => ({
      ...target,
      mlKemKeyHash:
        addedTargets.get(target.targetId) ??
        targets.get(target.targetId)?.mlKemKeyHash ??
        null
    })),
    floor: null
  };
}

/** The four records of a migrated (or new) target, all but its secret's by Seal 2. */
async function targetRecords(
  userId: string,
  target: Pick<UnlockTarget, 'kind' | 'targetId' | 'publicKey'>,
  keys: {
    readonly secret: Uint8Array;
    readonly ecdhPkcs8: Uint8Array;
    readonly mlKemSeed: Uint8Array;
    readonly mlKemPublicKey: Uint8Array;
  },
  identity: {
    readonly identityKeyHash: Uint8Array;
    readonly identityPkcs8: Uint8Array;
    readonly mlDsaSeed: Uint8Array;
    readonly mlDsaKeyHash: Uint8Array;
  },
  accountKey: Uint8Array,
  floorEntryHash: Uint8Array
): Promise<PqWrapInput[]> {
  const method = targetMethod(target);
  const recipient: SealV2PublicKeys = {
    ecdhPublicKey: target.publicKey,
    mlKemPublicKey: keys.mlKemPublicKey
  };
  const seal = async (
    purpose: 'account-key' | 'identity-key' | 'identity-pq-key',
    key: Uint8Array
  ): Promise<PqWrapInput> => ({
    purpose,
    targetId: target.targetId,
    wrapped: b64(
      await sealKeyV2(
        recipient,
        key,
        sealContext(purpose, userId, method, target.targetId)
      )
    )
  });
  return [
    await seal('account-key', accountKey),
    await seal('identity-key', identity.identityPkcs8),
    await seal('identity-pq-key', identity.mlDsaSeed),
    {
      purpose: 'unlock-target-key',
      targetId: target.targetId,
      wrapped: b64(
        await wrapUnlockTargetKeyV2(
          keys.secret,
          { ecdhPrivateKey: keys.ecdhPkcs8, mlKemSeed: keys.mlKemSeed },
          v2Context(
            userId,
            identity.identityKeyHash,
            target,
            identity.mlDsaKeyHash,
            floorEntryHash
          )
        )
      )
    }
  ];
}

/** The encryption private key wrapped under the account key. */
async function encryptionWrap(
  userId: string,
  accountKey: Uint8Array,
  encryption: CryptoKeyPair
): Promise<PqWrapInput> {
  const pkcs8 = await exportPrivateKey(encryption.privateKey);
  try {
    return {
      purpose: 'encryption-key',
      targetId: 'current',
      wrapped: b64(
        await wrapKey(accountKey, pkcs8, {
          purpose: 'encryption-private-key',
          userId,
          keyId: toHex(
            await publicKeyHash(await exportPublicKey(encryption.publicKey))
          )
        })
      )
    };
  } finally {
    pkcs8.fill(0);
  }
}

/**
 * A rotation's account-key wraps (ADR-024, After the floor): Seal 2 only,
 * to every device and target of `entry` with certified PQ keys, each
 * ML-KEM key fetched from the account's records and checked against the
 * hash the entry certifies. A pending device and an un-migrated target
 * receive nothing; the latter keeps its historical wrap.
 */
async function rotationWraps(
  userId: string,
  record: PqIdentityRecord,
  entry: PqDeviceListEntry,
  accountKey: Uint8Array,
  encryption: CryptoKeyPair
): Promise<PqWrapInput[]> {
  const keys = record.pq?.keys;
  const wraps: PqWrapInput[] = [];
  for (const device of entry.devices) {
    if (!device.pq) continue;
    wraps.push({
      purpose: 'account-key',
      targetId: device.deviceId,
      wrapped: b64(
        await sealKeyV2(
          {
            ecdhPublicKey: device.unlockKey,
            mlKemPublicKey: await certifiedKey(
              keys,
              'ML-KEM-768',
              device.pq.mlKemKeyHash
            )
          },
          accountKey,
          sealContext('account-key', userId, 'device', device.deviceId)
        )
      )
    });
  }
  for (const target of entry.unlockTargets) {
    if (!target.mlKemKeyHash) continue;
    wraps.push({
      purpose: 'account-key',
      targetId: target.targetId,
      wrapped: b64(
        await sealKeyV2(
          {
            ecdhPublicKey: target.publicKey,
            mlKemPublicKey: await certifiedKey(
              keys,
              'ML-KEM-768',
              target.mlKemKeyHash
            )
          },
          accountKey,
          sealContext(
            'account-key',
            userId,
            targetMethod(target),
            target.targetId
          )
        )
      )
    });
  }
  wraps.push(await encryptionWrap(userId, accountKey, encryption));
  return wraps;
}

async function historyWrap(
  userId: string,
  replaced: { readonly generation: number; readonly keySequence: number },
  replacedKey: Uint8Array,
  successorKey: Uint8Array
): Promise<E2eeAccountKeyHistoryInput> {
  return {
    generation: replaced.generation,
    keySequence: replaced.keySequence,
    wrapped: b64(
      await wrapKey(successorKey, replacedKey, {
        purpose: 'previous-account-key',
        userId,
        generation: replaced.generation,
        keySequence: replaced.keySequence
      })
    )
  };
}

/** The current account record, for its PQ key records. */
async function currentRecord(
  ctx: E2eeContext,
  account: AccountView
): Promise<PqIdentityRecord> {
  const response = await ctx.api.account();
  const current = response.current;
  if (
    !current ||
    current.generation !== account.generation ||
    !sameBytes(fromBase64Url(current.identityKey), account.list.identityKey)
  ) {
    throw identityChanged();
  }
  return current;
}

function identityChanged(): EncryptionFlowError {
  return new EncryptionFlowError(
    'invalid-request',
    'Your account’s encryption identity changed meanwhile. Reload this page and try again.'
  );
}

/**
 * Accepts a hybrid write the way `acceptWrite` accepts a classical one:
 * under the expected identity, through the pin it was built on and the
 * floor marker, holding the exact entry signed. Only then does the pin move.
 */
async function acceptHybridWrite(
  ctx: E2eeContext,
  response: E2eeAccountResponse,
  expected: {
    readonly identityKey: Uint8Array;
    readonly pin?: DeviceListPin;
    readonly written: Uint8Array;
    readonly replaceIdentityFrom?: DeviceListPin | null;
  }
): Promise<VerifiedPqDeviceList> {
  const current = response.current;
  if (
    !current ||
    !sameBytes(fromBase64Url(current.identityKey), expected.identityKey)
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered with a different identity than the one written.'
    );
  }
  const list = await verifyAccountDeviceListPq(
    ctx.userId,
    current,
    expected.pin ? { pin: expected.pin } : {}
  );
  const writtenHash = await deviceListEntryHash(expected.written);
  if (!list.entries.some((entry) => sameBytes(entry.hash, writtenHash))) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the device-list entry just written.'
    );
  }
  await persistDeviceList(
    ctx,
    list,
    expected.replaceIdentityFrom !== undefined
      ? { replaceIdentityFrom: expected.replaceIdentityFrom }
      : {}
  );
  return list;
}

/**
 * The identity's ML-DSA seed, open for this append, to seal to a migrated
 * target that holds none yet; `record` is the current record when the
 * caller already has it.
 */
interface SeedRepair {
  readonly mlDsaSeed: Uint8Array;
  readonly record?: PqIdentityRecord;
}

/**
 * The `identity-pq-key` wraps an append adds for targets the entry lists
 * with an ML-KEM key but the server holds no ML-DSA seed for (a target
 * migrated before the Worker stored it), through the one repair every
 * version 4 append uses (`seedRepairs`); a target the append already seals
 * the seed to is skipped, so none gets two. Best effort: any failure (a
 * target's key record missing among them) yields none, so a rotation never
 * waits on a repair; a later append tries again.
 */
async function seedRepairWraps(
  ctx: E2eeContext,
  generation: number,
  entryBytes: Uint8Array,
  offered: readonly PqWrapInput[],
  repair: SeedRepair
): Promise<PqWrapInput[]> {
  try {
    if (!isVersion4Entry(entryBytes)) return [];
    const record = repair.record ?? (await ctx.api.account()).current;
    if (record?.generation !== generation) return [];
    return await seedRepairs(
      ctx,
      record,
      decodePqDeviceListEntry(entryBytes),
      repair.mlDsaSeed,
      offered
        .filter((wrap) => wrap.purpose === 'identity-pq-key')
        .map((wrap) => wrap.targetId),
      (record as PqIdentityRecord).pq?.keys ?? []
    );
  } catch {
    return [];
  }
}

const isVersion4Entry = (entry: Uint8Array) => entry[3] === 4;

/**
 * Appends a hybrid entry and accepts it. A refusal because the identity
 * moved on (a replacement landed meanwhile: the generation is stale) says
 * so rather than reporting a bare conflict. With `repair`, the append also
 * seals the identity's ML-DSA seed to every migrated target that lacks it
 * (`seedRepairWraps`); a Worker that cannot store it yet (503) or refuses
 * it (400, another tab repaired first) gets the append once more without.
 */
async function appendHybrid(
  ctx: E2eeContext,
  base: {
    readonly generation: number;
    readonly list: VerifiedPqDeviceList;
    /** An enrolment that also accepts an identity change (`acceptWrite`). */
    readonly replaceIdentityFrom?: DeviceListPin | null;
  },
  request: Omit<E2eePqDeviceListAppendRequest, 'generation'>,
  repair?: SeedRepair
): Promise<VerifiedPqDeviceList> {
  await requirePqSwitchEnabled(ctx.api);
  requireActiveKeyContext(ctx);
  const repairs = repair
    ? await seedRepairWraps(
        ctx,
        base.generation,
        fromBase64Url(request.entry),
        request.wraps,
        repair
      )
    : [];
  const send = (extra: readonly PqWrapInput[]) =>
    ctx.api.appendDeviceList({
      ...request,
      wraps: [...request.wraps, ...extra] as E2eeWrapInput[],
      generation: base.generation
    });
  let response: E2eeAccountResponse;
  try {
    response = await send(repairs).catch((error: unknown) => {
      if (
        repairs.length > 0 &&
        error instanceof E2eeApiError &&
        (error.status === 503 || error.status === 400)
      ) {
        return send([]);
      }
      throw error;
    });
  } catch (error) {
    if (error instanceof E2eeApiError && error.status === 409) {
      const current = await ctx.api
        .account()
        .then((answer) => answer.current)
        .catch(() => undefined);
      if (current !== undefined && current?.generation !== base.generation) {
        throw identityChanged();
      }
    }
    throw error;
  }
  return acceptHybridWrite(ctx, response, {
    identityKey: base.list.identityKey,
    pin: base.list.pin,
    written: fromBase64Url(request.entry),
    ...(base.replaceIdentityFrom !== undefined
      ? { replaceIdentityFrom: base.replaceIdentityFrom }
      : {})
  });
}

/**
 * Keeps the account key and encryption key a write just made as this
 * page's unlocked keys, as the switch does: a device that does not open
 * its own Seal 2 copy yet still wraps every later epoch under the new key.
 */
async function rememberNewKeys(
  userId: string,
  generation: number,
  list: VerifiedPqDeviceList,
  accountKey: Uint8Array,
  encryption: CryptoKeyPair
): Promise<void> {
  const pkcs8 = await exportPrivateKey(encryption.privateKey);
  try {
    rememberUnlockedAccount(userId, {
      generation,
      commitment: toHex(list.head.accountKeyCommitment),
      accountKey: new Uint8Array(accountKey),
      encryptionPrivateKey: await importEncryptionPrivateKey(pkcs8, false)
    });
  } finally {
    pkcs8.fill(0);
  }
}

// --- Account-key rotation -------------------------------------------------------

/**
 * `rotateAccountKeys` after the floor (device removal, passkey removal,
 * read-only revocation). The caller (`accountKeys.ts`) has checked the ids.
 */
export async function rotateAccountKeysPq(
  ctx: E2eeContext,
  account: AccountView,
  ids: readonly string[],
  kind: 'device' | 'passkey' | 'read-only',
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  await requirePqSwitchEnabled(ctx.api);
  const switched = requireSwitched(account);
  const { list } = switched;
  if (
    kind === 'passkey' &&
    !ids.every((id) =>
      list.unlockTargets.some((t) => t.kind === 'passkey' && t.targetId === id)
    )
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'That passkey is not certified.'
    );
  }
  await participant?.prepare(account);
  requireActiveKeyContext(ctx);
  const opened = await openHybridIdentity(ctx, account, authorization);
  opened.identityPkcs8.fill(0);
  const accountKey = generateSymmetricKey();
  try {
    const replacement =
      kind === 'device' &&
      account.deviceStatus === 'certified' &&
      account.device &&
      list.devices.some((d) => d.deviceId === account.device!.deviceId)
        ? account.device.deviceId
        : undefined;
    const encryption = await generateEncryptionKeyPair(true);
    const base = nextDeviceListEntry(list, {
      issuedAt: now(ctx),
      ...(kind === 'device'
        ? {
            removeDeviceIds: ids,
            ...(replacement ? { replacedBy: replacement } : {})
          }
        : kind === 'passkey'
          ? { removeUnlockTargetIds: ids }
          : {}),
      encryptionKey: await exportPublicKey(encryption.publicKey),
      accountKeyCommitment: await accountKeyCommitment(accountKey)
    });
    const entry = pqEntry(switched, base);
    const signed = await signPqDeviceListEntry(opened.identity, entry);
    const record = await currentRecord(ctx, account);
    const wraps = await rotationWraps(
      ctx.userId,
      record,
      entry,
      accountKey,
      encryption
    );
    const history = await historyWrap(
      ctx.userId,
      {
        generation: account.generation,
        keySequence: accountKeySequence(list)
      },
      opened.accountKey,
      accountKey
    );
    opened.accountKey.fill(0);
    const written = {
      sequence: entry.sequence,
      hash: await deviceListEntryHash(signed.entry)
    };
    const step: SignedRemovalStep = {
      kind,
      identityPrivateKey: opened.identityPrivateKey,
      identityMlDsaSeed: opened.identity.mlDsaSeed,
      userId: ctx.userId,
      generation: account.generation,
      written
    };
    const append = async () => {
      const cutoffs =
        kind === 'device'
          ? await participant?.cutoffsFor?.(step).catch(() => undefined)
          : undefined;
      return appendHybrid(
        ctx,
        { generation: account.generation, list },
        {
          entry: b64(signed.entry),
          signature: b64(signed.signature),
          wraps: wraps,
          history,
          ...(cutoffs ? { cutoffs } : {})
        },
        { mlDsaSeed: opened.identity.mlDsaSeed, record }
      );
    };
    const accepted = await append().catch((error: unknown) => {
      // A project changed between the listing and the append, and nothing
      // was written: sign the cutoffs once more.
      if (
        (error as { code?: string } | null)?.code ===
          'E2EE_CUTOFFS_INCOMPLETE' &&
        participant?.cutoffsFor
      ) {
        return append();
      }
      throw error;
    });
    // Every epoch this page processes from now on wraps under the new key.
    await rememberNewKeys(
      ctx.userId,
      account.generation,
      accepted,
      accountKey,
      encryption
    );
    await participant?.written?.(step).catch(() => undefined);
    const state = await loadEncryption(ctx);
    if (participant && state.kind === 'ready' && state.account.unlocked) {
      await participant.complete({
        kind,
        identityPrivateKey: opened.identityPrivateKey,
        identityMlDsaSeed: opened.identity.mlDsaSeed,
        account: state.account,
        written
      });
    }
    await afterIdentityKey(ctx, state, opened.identityPrivateKey);
    return state;
  } finally {
    opened.accountKey.fill(0);
    opened.identity.mlDsaSeed.fill(0);
    accountKey.fill(0);
  }
}

// --- This device, enrolled by a credential -------------------------------------

/**
 * Enrolment of this browser with the recovery key or a passkey after the
 * floor (ADR-024, After the floor; Offline and un-upgraded devices): the
 * device is certified with its own ML-KEM and ML-DSA keys (made now if it
 * has none) in a hybrid entry, and K reaches it by Seal 2 only. A device
 * the floor lists as pending gets its PQ keys in its own row, not a
 * second one (`hybridCertification`).
 */
export async function certifyOwnDevicePq(
  ctx: E2eeContext,
  account: AccountView,
  device: StoredDevice,
  opened: {
    readonly identityPrivateKey: CryptoKey;
    readonly identity: HybridSigningKey;
    readonly accountKey: Uint8Array;
  }
): Promise<EncryptionState> {
  await requirePqSwitchEnabled(ctx.api);
  const { list } = requireSwitched(account);
  const record = await getOrCreatePqDeviceKeys(
    { ...ctx, api: ctx.api },
    device
  );
  const request = {
    deviceId: device.deviceId,
    label: device.label,
    keys: {
      signingKey: device.signingPublicKey,
      unlockKey: device.unlockPublicKey,
      pq: devicePqPublicKeys(record)
    }
  };
  const certification = await hybridCertification(list, request, now(ctx));
  if (certification.kind === 'append') {
    const { signed, wrapped } = await signHybridCertification(
      ctx.userId,
      request,
      certification.entry,
      opened.identity,
      opened.accountKey
    );
    await appendHybrid(
      ctx,
      {
        generation: account.generation,
        list,
        replaceIdentityFrom: account.persistedPin
      },
      {
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps: [
          {
            purpose: 'account-key',
            targetId: device.deviceId,
            wrapped: b64(wrapped)
          }
        ],
        pqKeys: certification.records.map((r) => b64(r))
      },
      opened.identity.mlDsaSeed instanceof Uint8Array
        ? { mlDsaSeed: opened.identity.mlDsaSeed }
        : undefined
    );
  } else {
    await persistDeviceList(ctx, list, {
      replaceIdentityFrom: account.persistedPin
    });
  }
  const next = await loadEncryption(ctx);
  await afterIdentityKey(ctx, next, opened.identityPrivateKey);
  return next;
}

// --- A new passkey ------------------------------------------------------------------

/**
 * `addPasskey` after the floor: one ceremony (or the recovery key) opens
 * both identity halves and K through a migrated credential, a second
 * creates the passkey, whose new target gets an ML-KEM-768 key, its
 * `unlock-target-key` version 2 wrap under the passkey's secret, and K,
 * the identity key and its ML-DSA seed by Seal 2, certified in a hybrid
 * entry. Nothing is ever sealed with Seal 1.
 */
export async function addPasskeyPq(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization
): Promise<EncryptionState> {
  await requirePqSwitchEnabled(ctx.api);
  const switched = requireSwitched(account);
  const { list } = switched;
  const opened = await openHybridIdentity(ctx, account, authorization);
  let secret: Bytes | undefined;
  let targetPkcs8: Bytes | undefined;
  let mlKemSeed: Bytes | undefined;
  let enrollment: { label: string; targetId: string } | undefined;
  try {
    requireActiveKeyContext(ctx);
    const selected = await (ctx.passkeys ?? browserPasskeys).create();
    secret = selected.secret;
    if (selected.enrollmentLabel) {
      enrollment = {
        label: selected.enrollmentLabel,
        targetId: selected.targetId
      };
    }
    ctx.assertActive?.();
    const targetId = selected.targetId;
    const pair = await generateEncryptionKeyPair(true);
    const publicKey = await exportPublicKey(pair.publicKey);
    targetPkcs8 = await exportPrivateKey(pair.privateKey);
    const mlKem = await generateMlKem768KeyPair();
    mlKemSeed = mlKem.seed;
    const mlKemKeyHash = await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey);
    const issuedAt = now(ctx);
    const base = nextDeviceListEntry(list, {
      issuedAt,
      addUnlockTargets: [
        { kind: 'passkey', targetId, publicKey, addedAt: issuedAt }
      ]
    });
    const entry = pqEntry(switched, base, new Map([[targetId, mlKemKeyHash]]));
    const signed = await signPqDeviceListEntry(opened.identity, entry);
    const wraps = await targetRecords(
      ctx.userId,
      { kind: 'passkey', targetId, publicKey },
      {
        secret,
        ecdhPkcs8: targetPkcs8,
        mlKemSeed: mlKem.seed,
        mlKemPublicKey: mlKem.publicKey
      },
      {
        identityKeyHash: list.identityKeyHash,
        identityPkcs8: opened.identityPkcs8,
        mlDsaSeed: opened.identity.mlDsaSeed,
        mlDsaKeyHash: switched.identityMlDsaKeyHash
      },
      opened.accountKey,
      switched.floorEntryHash
    );
    await appendHybrid(
      ctx,
      { generation: account.generation, list },
      {
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps: wraps,
        pqKeys: [b64(encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey))]
      },
      { mlDsaSeed: opened.identity.mlDsaSeed }
    );
    const next = await loadEncryption(ctx);
    await afterIdentityKey(ctx, next, opened.identityPrivateKey);
    return next;
  } catch (error) {
    throw enrollment
      ? failedPasskeyEnrollment(error, enrollment.label, enrollment.targetId)
      : error;
  } finally {
    opened.accountKey.fill(0);
    opened.identityPkcs8.fill(0);
    opened.identity.mlDsaSeed.fill(0);
    secret?.fill(0);
    targetPkcs8?.fill(0);
    mlKemSeed?.fill(0);
  }
}

// --- A new recovery key: identity replacement of a switched account ----------------

/**
 * This certified device's own PQ keys, as the list certifies them: a
 * replacement identity's first entry lists no pending device, so a device
 * without them (pending, or keys in another store) cannot start one.
 */
async function ownCertifiedPqKeys(
  ctx: E2eeContext,
  list: VerifiedPqDeviceList,
  device: NonNullable<AccountView['device']>
) {
  const own = await loadPqDeviceKeys(ctx, device);
  let hashes;
  try {
    hashes = certifiedPqDevice(
      list,
      await publicKeyHash(device.signingPublicKey)
    ).pq;
  } catch {
    hashes = null;
  }
  if (
    !own ||
    !hashes ||
    !sameBytes(
      await pqPublicKeyHash('ML-DSA-65', own.mlDsaPublicKey),
      hashes.mlDsaKeyHash
    ) ||
    !sameBytes(
      await pqPublicKeyHash('ML-KEM-768', own.mlKemPublicKey),
      hashes.mlKemKeyHash
    )
  ) {
    throw new EncryptionFlowError(
      'not-certified',
      'This device has not finished its post-quantum upgrade. Replace the recovery key from an upgraded device.'
    );
  }
  return { own, hashes };
}

/** This device's current account key K: the page's copy, or its Seal 2 wrap. */
async function currentAccountKeyPq(
  ctx: E2eeContext,
  account: AccountView,
  device: NonNullable<AccountView['device']>
): Promise<Bytes> {
  const commitment = toHex(account.list.head.accountKeyCommitment);
  const cached = unlockedAccount(ctx.userId);
  if (
    cached?.generation === account.generation &&
    cached.commitment === commitment
  ) {
    return new Uint8Array(cached.accountKey);
  }
  const wrap = account.wraps.find(
    (w) => w.purpose === 'account-key' && w.targetId === device.deviceId
  );
  if (!wrap) {
    throw new EncryptionFlowError(
      'missing-wrap',
      `The server has no account-key for ${device.deviceId}.`
    );
  }
  const stored = ctx.pqDeviceRecipient ? null : storedPqDeviceRecipient(ctx);
  let accountKey: Bytes;
  try {
    accountKey = await openDeviceAccountKeyPq(
      {
        ...ctx,
        pqDeviceRecipient: ctx.pqDeviceRecipient ?? stored!.recipient
      },
      account.list,
      device,
      fromBase64Url(wrap.wrapped),
      'device'
    );
  } finally {
    stored?.wipe();
  }
  if (toHex(await accountKeyCommitment(accountKey)) !== commitment) {
    accountKey.fill(0);
    throw new EncryptionFlowError(
      'key-mismatch',
      'The account key does not match the one your device list certifies.'
    );
  }
  return accountKey;
}

/**
 * `replaceRecoveryKey` for a switched account. The new identity's first
 * entry is version 4 and a PQ floor of its own (no contacts head, no
 * historical wraps: a new identity starts an empty contacts list and has
 * no un-migrated credential), listing this device with its certified PQ
 * keys and the new recovery target with an ML-KEM-768 key. The target
 * gets `unlock-target-key` version 2 bound to that floor, and K', the new
 * identity key and its ML-DSA seed by Seal 2; this device gets K' by Seal
 * 2; K (the replaced key) is wrapped under K'. The version 2 transition is
 * hybrid signed by the old identity pair (old recovery key given) or by
 * this device's pair. The answer is accepted only through
 * `checkPqIdentityReplacement` against this browser's marker and pin.
 */
export async function replaceRecoveryKeyPq(
  ctx: E2eeContext,
  account: AccountView,
  newRecoverySecret: Uint8Array,
  oldRecoverySecret: Uint8Array | null
): Promise<EncryptionState> {
  await requirePqSwitchEnabled(ctx.api);
  const { list, identityMlDsaKeyHash } = requireSwitched(account);
  const device = account.device!;
  const userId = ctx.userId;
  const { own, hashes } = await ownCertifiedPqKeys(ctx, list, device);
  // Bytes to zero, and the wipe of this device's opened PQ keys (a Keychain
  // device's handles hold none: its seeds stay with the host).
  const cleanup: Uint8Array[] = [];
  let deviceKeys: PqDevicePrivateKeys | null = null;
  try {
    // The signer of the transition, and K, the key being replaced.
    let signer: HybridSigningKey;
    let signerKey: Uint8Array;
    let signerMlDsaKeyHash: Uint8Array;
    let signerKind: 'identity' | 'device';
    let oldAccountKey: Bytes;
    if (oldRecoverySecret) {
      const opened = await openHybridIdentity(ctx, account, oldRecoverySecret);
      cleanup.push(
        opened.identityPkcs8,
        opened.identity.mlDsaSeed,
        opened.accountKey
      );
      signer = opened.identity;
      signerKey = list.identityKey;
      signerMlDsaKeyHash = identityMlDsaKeyHash;
      signerKind = 'identity';
      oldAccountKey = opened.accountKey;
    } else {
      deviceKeys = await openPqDevicePrivateKeys(ctx, device, own);
      signer = hybridDeviceSigningKey(device, deviceKeys);
      signerKey = device.signingPublicKey;
      signerMlDsaKeyHash = hashes.mlDsaKeyHash;
      signerKind = 'device';
      oldAccountKey = await currentAccountKeyPq(ctx, account, device);
      cleanup.push(oldAccountKey);
    }
    // A device signer is checked against the replaced chain as signed. The
    // server must still hold the head this view verified: a replayed or
    // diverged chain (a pre-floor list among them) gets nothing signed.
    const previous = await currentRecord(ctx, account);
    const verifiedHead = list.entries.at(-1)!;
    const servedHead = previous.entries.at(-1);
    if (
      servedHead?.sequence !== verifiedHead.entry.sequence ||
      !sameBytes(
        await deviceListEntryHash(fromBase64Url(servedHead.entry)),
        verifiedHead.hash
      )
    ) {
      throw identityChanged();
    }

    const identity = await generateSigningKeyPair(true);
    const identityKey = await exportPublicKey(identity.publicKey);
    const identityKeyHash = await publicKeyHash(identityKey);
    const identityPkcs8 = await exportPrivateKey(identity.privateKey);
    cleanup.push(identityPkcs8);
    const identityMlDsa = await generateMlDsa65KeyPair();
    cleanup.push(identityMlDsa.seed);
    const newMlDsaKeyHash = await pqPublicKeyHash(
      'ML-DSA-65',
      identityMlDsa.publicKey
    );
    const target = await generateEncryptionKeyPair(true);
    const targetKey = await exportPublicKey(target.publicKey);
    const targetPkcs8 = await exportPrivateKey(target.privateKey);
    cleanup.push(targetPkcs8);
    const targetMlKem = await generateMlKem768KeyPair();
    cleanup.push(targetMlKem.seed);
    const targetId = randomId('rk_');
    const accountKey = generateSymmetricKey();
    cleanup.push(accountKey);
    const encryption = await generateEncryptionKeyPair(true);
    const issuedAt = now(ctx);
    const entry: PqDeviceListEntry = {
      userId,
      // Binds the new identity to this deployment (deploymentRealm.ts).
      ...(DEVICE_LIST_REALM === undefined ? {} : { realm: DEVICE_LIST_REALM }),
      sequence: 0,
      previousEntryHash: null,
      issuedAt,
      previousIdentityKeyHash: list.identityKeyHash,
      encryptionKey: await exportPublicKey(encryption.publicKey),
      accountKeyCommitment: await accountKeyCommitment(accountKey),
      identityMlDsaKeyHash: newMlDsaKeyHash,
      devices: [{ ...listed(device, issuedAt), pq: hashes }],
      unlockTargets: [
        {
          kind: 'recovery-key',
          targetId,
          publicKey: targetKey,
          addedAt: issuedAt,
          mlKemKeyHash: await pqPublicKeyHash(
            'ML-KEM-768',
            targetMlKem.publicKey
          )
        }
      ],
      revoked: [],
      floor: { contactsHead: null, historicalWraps: [] }
    };
    const newIdentity: HybridSigningKey = {
      ecdsaPrivateKey: identity.privateKey,
      mlDsaSeed: identityMlDsa.seed
    };
    const signed = await signPqDeviceListEntry(newIdentity, entry);
    const genesisHash = await deviceListEntryHash(signed.entry);
    const wraps: PqWrapInput[] = [
      ...(await targetRecords(
        userId,
        { kind: 'recovery-key', targetId, publicKey: targetKey },
        {
          secret: newRecoverySecret,
          ecdhPkcs8: targetPkcs8,
          mlKemSeed: targetMlKem.seed,
          mlKemPublicKey: targetMlKem.publicKey
        },
        {
          identityKeyHash,
          identityPkcs8,
          mlDsaSeed: identityMlDsa.seed,
          mlDsaKeyHash: newMlDsaKeyHash
        },
        accountKey,
        // The new identity's floor is its first entry.
        genesisHash
      )),
      {
        purpose: 'account-key',
        targetId: device.deviceId,
        wrapped: b64(
          await sealKeyV2(
            {
              ecdhPublicKey: device.unlockPublicKey,
              mlKemPublicKey: own.mlKemPublicKey
            },
            accountKey,
            sealContext('account-key', userId, 'device', device.deviceId)
          )
        )
      },
      await encryptionWrap(userId, accountKey, encryption)
    ];
    const history = await historyWrap(
      userId,
      {
        generation: account.generation,
        keySequence: accountKeySequence(list)
      },
      oldAccountKey,
      accountKey
    );
    const transition = await signHybridIdentityTransition(signer, {
      userId,
      oldIdentityKeyHash: list.identityKeyHash,
      newIdentityKey: identityKey,
      newGenesisHash: genesisHash,
      signer: signerKind,
      signerKeyHash: await publicKeyHash(signerKey),
      signedAt: issuedAt,
      newIdentityMlDsaKeyHash: newMlDsaKeyHash,
      signerMlDsaKeyHash
    });
    const transitionRecord: E2eeSignedStatementRecord = {
      statement: b64(transition.statement),
      signature: b64(transition.signature)
    };
    requireActiveKeyContext(ctx);
    await requirePqSwitchEnabled(ctx.api);
    const request: E2eeReplaceIdentityRequest & { pqKeys: string[] } = {
      generation: account.generation + 1,
      identityKey: b64(identityKey),
      entry: b64(signed.entry),
      signature: b64(signed.signature),
      wraps: wraps,
      transition: transitionRecord,
      history,
      pqKeys: [
        b64(encodePqPublicKeyRecord('ML-DSA-65', identityMlDsa.publicKey)),
        b64(encodePqPublicKeyRecord('ML-KEM-768', targetMlKem.publicKey)),
        b64(encodePqPublicKeyRecord('ML-DSA-65', own.mlDsaPublicKey)),
        b64(encodePqPublicKeyRecord('ML-KEM-768', own.mlKemPublicKey))
      ]
    };
    const response = await ctx.api.replaceIdentity(request);
    const accepted = await acceptReplacement(ctx, account, response, {
      identityKey,
      identityMlDsaPublicKey: identityMlDsa.publicKey,
      written: signed.entry,
      transition,
      signer: {
        ecdsaPublicKey: signerKey,
        mlDsaPublicKey:
          signerKind === 'identity'
            ? await certifiedKey(
                previous.pq?.keys,
                'ML-DSA-65',
                identityMlDsaKeyHash
              )
            : own.mlDsaPublicKey
      },
      previous
    });
    await rememberNewKeys(
      userId,
      account.generation + 1,
      accepted,
      accountKey,
      encryption
    );
    // The new identity starts a new, empty contacts list.
    await pinEmptyContacts(ctx, accepted);
    return loadEncryption(ctx);
  } finally {
    for (const bytes of cleanup) bytes.fill(0);
    deviceKeys?.wipe();
  }
}

/**
 * Accepts this browser's own replacement the way any marked client would
 * (`verifyPqDeviceList` with the marker, the proof and the pin of the
 * replaced identity), then keeps the new floor's marker before the pin.
 */
async function acceptReplacement(
  ctx: E2eeContext,
  account: AccountView,
  response: E2eeAccountResponse,
  expected: {
    readonly identityKey: Uint8Array;
    readonly identityMlDsaPublicKey: Uint8Array;
    readonly written: Uint8Array;
    readonly transition: { statement: Uint8Array; signature: Uint8Array };
    readonly signer: {
      readonly ecdsaPublicKey: Uint8Array;
      readonly mlDsaPublicKey: Uint8Array;
    };
    readonly previous: PqIdentityRecord;
  }
): Promise<VerifiedPqDeviceList> {
  const current = response.current;
  if (
    !current ||
    !sameBytes(fromBase64Url(current.identityKey), expected.identityKey)
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered with a different identity than the one written.'
    );
  }
  const markers = pqFloorMarkers();
  const stored = markers.load(ctx.userId);
  const old = account.list as VerifiedPqDeviceList;
  const marker = stored
    ? {
        userId: stored.userId,
        floorSequence: stored.floorSequence,
        floorEntryHash: fromHex(stored.floorEntryHash),
        identityKeyHash: fromHex(stored.identityKeyHash),
        identityMlDsaKeyHash: fromHex(stored.identityMlDsaKeyHash)
      }
    : old.marker!;
  const list = await verifyPqDeviceList(
    expected.identityKey,
    current.entries.map((row) => ({
      entry: fromBase64Url(row.entry),
      signature: fromBase64Url(row.signature)
    })),
    inDeviceListRealm({
      identityMlDsaPublicKey: expected.identityMlDsaPublicKey,
      marker,
      markedIdentityPin: old.pin,
      replacement: {
        transition: expected.transition,
        signer: expected.signer,
        previousList: {
          identityKey: old.identityKey,
          identityMlDsaPublicKey: await certifiedKey(
            expected.previous.pq?.keys,
            'ML-DSA-65',
            old.identityMlDsaKeyHash!
          ),
          chain: expected.previous.entries.map(
            (row): SignedDeviceListEntry => ({
              entry: fromBase64Url(row.entry),
              signature: fromBase64Url(row.signature)
            })
          )
        }
      }
    })
  );
  const writtenHash = await deviceListEntryHash(expected.written);
  if (
    !list.marker ||
    !list.entries.some((entry) => sameBytes(entry.hash, writtenHash))
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the device-list entry just written.'
    );
  }
  // The marker first: it must outlive any pin trouble.
  markers.save(markerText(list.marker));
  await persistDeviceList(ctx, list, {
    replaceIdentityFrom: account.persistedPin
  });
  return list;
}

// --- Device approval after the floor ----------------------------------------------

/**
 * The `PqApprovalAccess` of a version 3 device approval, over this
 * context's own account routes (ADR-024, After the floor). Both sides use
 * it: the approver to certify the new device and deliver K by Seal 2, the
 * new device to verify the grant against the switched list.
 */
export function createPqApprovalAccess(ctx: E2eeContext): PqApprovalAccess {
  let record: PqIdentityRecord | null = null;
  let verified: { list: VerifiedPqDeviceList; generation: number } | null =
    null;
  // The identity seed the approver opened for this grant: the caller zeroes
  // it once the append settles, and the append seals it to a migrated
  // target that lacks it (`seedRepairWraps`). No copy is kept.
  let openedSeed: Uint8Array | null = null;
  return {
    async verifiedList() {
      const response = await ctx.api.account();
      const current = response.current;
      if (!current) {
        throw new EncryptionFlowError(
          'invalid-request',
          'Encryption is not set up for this account.'
        );
      }
      const pin = (await ctx.store.loadPin(ctx.userId)) ?? undefined;
      const identityKeyHash = await publicKeyHash(
        fromBase64Url(current.identityKey)
      );
      // A pin of another identity: this device waits on an approval under
      // a replacement identity, which the marker accepts only with its
      // transition (`checkPqIdentityReplacement`).
      const samePin = pin && sameBytes(pin.identityKeyHash, identityKeyHash);
      const list = await verifyAccountDeviceListPq(ctx.userId, current, {
        ...(samePin ? { pin } : {}),
        ...(pin && !samePin ? { markedIdentityPin: pin } : {})
      });
      record = current;
      verified = { list, generation: current.generation };
      return list;
    },
    async publicKey(algorithm: PqKeyAlgorithm, keyHash: Uint8Array) {
      if (!record) {
        record = (await ctx.api.account()).current;
      }
      return certifiedKey(record?.pq?.keys, algorithm, keyHash);
    },
    async openHybridIdentity(account, authorization) {
      const opened = await openHybridIdentity(
        authorization === 'passkey' ? passkeyContext(ctx) : ctx,
        account,
        authorization
      );
      opened.identityPkcs8.fill(0);
      openedSeed = opened.identity.mlDsaSeed;
      return { identity: opened.identity, accountKey: opened.accountKey };
    },
    async appendHybrid(request) {
      const base = verified;
      if (!base || base.generation !== request.generation) {
        throw identityChanged();
      }
      if (!request.wraps.every((w) => w.wrapped[0] === 2)) {
        throw new EncryptionFlowError(
          'invalid-request',
          'After the post-quantum upgrade an account key is delivered by Seal 2 only.'
        );
      }
      const list = await appendHybrid(
        ctx,
        base,
        {
          entry: b64(request.signed.entry),
          signature: b64(request.signed.signature),
          wraps: request.wraps.map((w) => ({
            purpose: w.purpose,
            targetId: w.targetId,
            wrapped: b64(w.wrapped)
          })),
          pqKeys: request.records.map((r) => b64(r))
        },
        openedSeed?.some((byte) => byte !== 0)
          ? { mlDsaSeed: openedSeed }
          : undefined
      );
      openedSeed = null;
      record = null;
      verified = { list, generation: base.generation };
      return list;
    }
  };
}

/**
 * The page's approval access while `E2EE_PQ_SWITCH_ENABLED` is on; null
 * while it is off, when a switched account's approval stays refused.
 */
export async function pageApprovalAccess(
  ctx: E2eeContext
): Promise<PqApprovalAccess | null> {
  return (await pqSwitchEnabled(ctx.api)) ? createPqApprovalAccess(ctx) : null;
}

/**
 * Whether a version 3 grant names another identity than `list`: the
 * account's identity was replaced while this device waited for approval.
 * Its grant certifies the device under an identity that is no longer
 * current, so it is refused and the device asks again.
 */
export function grantNamesOtherIdentity(
  statement: Uint8Array,
  list: VerifiedPqDeviceList
): boolean {
  try {
    const grant = decodeHybridDeviceApprovalGrant(statement);
    return !sameBytes(grant.identityKeyHash, list.identityKeyHash);
  } catch {
    // Malformed: the grant check reports it.
    return false;
  }
}
