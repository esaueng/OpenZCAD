import {
  publicKeyHash,
  toBase64Url,
  toHex,
  type Bytes
} from '@openzcad/crypto';
import {
  ML_DSA_65_SEED_BYTES,
  ML_KEM_768_SEED_BYTES,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  pqPublicKeyHash,
  signPqKeyAnnouncement,
  type HybridSigningKey,
  type SealV2Recipient
} from '@openzcad/crypto/post-quantum';
import type { AccountView, E2eeContext } from './accountKeys';
import type { E2eeApi } from './e2eeApi';
import type { StoredDevice } from './deviceStore';
import type { PqDeviceRecipient } from './pqSwitch';
import { keychainKeyIdOf, type KeychainHost } from './keychainDeviceKeys';
import {
  pqKeyStore,
  type PqDeviceKeyRecord,
  type PqKeyStore
} from './pqKeyStore';

/**
 * Per-device post-quantum keys (ADR-024, Per-account switch and the PQ
 * floor, "Before the switch (stage a)"): every device on an updated client
 * holds an ML-KEM-768 unlock key and an ML-DSA-65 signing key beside its
 * P-256 pair, and announces them in a PQ key announcement signed by its
 * ECDSA device key. The switch certifies announced keys by hash; a device
 * with none at the switch is listed as pending.
 *
 * Browsers keep the seeds encrypted under a non-extractable AES-GCM key
 * (`pqKeyStore.ts`); the macOS app keeps them in the Keychain under the
 * device's key id (PR #2585) and only their public keys reach the WebView.
 *
 * Everything here is idempotent and safe on every start: an existing
 * record for this device is reused, and an announcement already stored
 * under the account's identity is not sent again.
 */

/** What these functions need from the page's encryption context. */
export type PqDeviceContext = Pick<
  E2eeContext,
  'userId' | 'store' | 'isCurrent' | 'now'
> & {
  readonly api: Pick<E2eeApi, 'publishPqKeyAnnouncement'>;
  /** This browser's PQ key store (`pqKeyStore()` by default). */
  readonly pqKeys?: PqKeyStore;
  /** The macOS host, for a device whose keys live in the Keychain. */
  readonly keychainHost?: KeychainHost;
};

export interface DevicePqPublicKeys {
  readonly mlKemPublicKey: Bytes;
  readonly mlDsaPublicKey: Bytes;
}

/**
 * Whether this page can hold and use this device's PQ keys: not for a
 * Keychain-backed Mac until the host opens Seal 2 itself (wave 6C).
 */
export function pqKeysUsableOn(device: StoredDevice): boolean {
  return keychainKeyIdOf(device) === null;
}

/** A Keychain-backed device asked for PQ keys (see `createRecord`). */
function keychainUnsupported(): PqDeviceKeysError {
  return new PqDeviceKeysError(
    'This Mac keeps its keys in the Keychain, and this version of OpenZCAD cannot use post-quantum keys there yet. Unlock it with your recovery key or a passkey.'
  );
}

export class PqDeviceKeysError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PqDeviceKeysError';
  }
}

const pqStoreOf = (ctx: PqDeviceContext) => ctx.pqKeys ?? pqKeyStore();

function requireCurrent(ctx: PqDeviceContext): void {
  if (ctx.isCurrent && !ctx.isCurrent())
    throw new PqDeviceKeysError('The account session ended.');
}

/** The additional data binding sealed seeds to their account and device. */
function seedBinding(userId: string, deviceId: string): Bytes {
  return new TextEncoder().encode(
    `openzcad pq device seeds v1\0${userId}\0${deviceId}`
  );
}

async function sealSeeds(
  userId: string,
  deviceId: string,
  mlKemSeed: Uint8Array,
  mlDsaSeed: Uint8Array
): Promise<PqDeviceKeyRecord['secret']> {
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array(ML_KEM_768_SEED_BYTES + ML_DSA_65_SEED_BYTES);
  plain.set(mlKemSeed, 0);
  plain.set(mlDsaSeed, ML_KEM_768_SEED_BYTES);
  try {
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: seedBinding(userId, deviceId)
        },
        key,
        plain
      )
    );
    return { kind: 'sealed', key, iv, sealed };
  } finally {
    plain.fill(0);
  }
}

/** The private seeds of a browser device's PQ keys. */
export interface PqDeviceSeeds {
  readonly mlKemSeed: Bytes;
  readonly mlDsaSeed: Bytes;
}

/**
 * Opens a browser record's seeds. The caller zeroes them when done. A
 * desktop record has none to open: its seeds never leave the Keychain.
 */
export async function openPqDeviceSeeds(
  record: PqDeviceKeyRecord
): Promise<PqDeviceSeeds> {
  const secret = record.secret;
  if (secret.kind !== 'sealed')
    throw new PqDeviceKeysError(
      'This device keeps its post-quantum keys in the Keychain, and this version of OpenZCAD cannot use them for this step yet.'
    );
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: secret.iv,
          additionalData: seedBinding(record.userId, record.deviceId)
        },
        secret.key,
        secret.sealed
      )
    );
  } catch {
    throw new PqDeviceKeysError(
      'This device’s post-quantum keys could not be opened.'
    );
  }
  if (plain.byteLength !== ML_KEM_768_SEED_BYTES + ML_DSA_65_SEED_BYTES) {
    plain.fill(0);
    throw new PqDeviceKeysError(
      'This device’s post-quantum keys are malformed.'
    );
  }
  const seeds = {
    mlKemSeed: plain.slice(0, ML_KEM_768_SEED_BYTES),
    mlDsaSeed: plain.slice(ML_KEM_768_SEED_BYTES)
  };
  plain.fill(0);
  return seeds;
}

/** The hybrid signing key of a browser device, for an approval grant. */
export function hybridDeviceSigningKey(
  device: StoredDevice,
  seeds: PqDeviceSeeds
): HybridSigningKey {
  return {
    ecdsaPrivateKey: device.signing.privateKey,
    mlDsaSeed: seeds.mlDsaSeed
  };
}

/** The Seal 2 recipient of a browser device, to open its account key. */
export function sealV2DeviceRecipient(
  device: StoredDevice,
  record: PqDeviceKeyRecord,
  seeds: PqDeviceSeeds
): SealV2Recipient {
  return {
    ecdhPrivateKey: device.unlock.privateKey,
    ecdhPublicKey: device.unlockPublicKey,
    mlKemSeed: seeds.mlKemSeed,
    mlKemPublicKey: record.mlKemPublicKey
  };
}

/** Whether `record` holds the PQ keys of exactly this device. */
export async function pqRecordBelongsTo(
  record: PqDeviceKeyRecord | null,
  device: StoredDevice
): Promise<boolean> {
  if (!record) return false;
  return (
    record.userId === device.userId &&
    record.deviceId === device.deviceId &&
    record.signingKeyHash ===
      toHex(await publicKeyHash(device.signingPublicKey))
  );
}

/** This device's stored PQ keys, or null when it has none yet. */
export async function loadPqDeviceKeys(
  ctx: Pick<PqDeviceContext, 'pqKeys'>,
  device: StoredDevice
): Promise<PqDeviceKeyRecord | null> {
  const record = await (ctx.pqKeys ?? pqKeyStore()).loadKeys(device.userId);
  return (await pqRecordBelongsTo(record, device)) ? record : null;
}

async function createRecord(
  ctx: PqDeviceContext,
  device: StoredDevice
): Promise<PqDeviceKeyRecord> {
  const base = {
    userId: device.userId,
    deviceId: device.deviceId,
    signingKeyHash: toHex(await publicKeyHash(device.signingPublicKey)),
    announcedFor: null,
    createdAt: (ctx.now ?? Date.now)()
  };
  // Fail closed on the Keychain until the host opens Seal 2 itself (wave
  // 6C): a desktop device certified with PQ keys this page cannot reopen
  // would lose K₂ after the switch. It unlocks by recovery key or passkey.
  if (!pqKeysUsableOn(device)) throw keychainUnsupported();
  const kem = await generateMlKem768KeyPair();
  const dsa = await generateMlDsa65KeyPair();
  try {
    return {
      ...base,
      mlKemPublicKey: kem.publicKey,
      mlDsaPublicKey: dsa.publicKey,
      secret: await sealSeeds(
        device.userId,
        device.deviceId,
        kem.seed,
        dsa.seed
      )
    };
  } finally {
    kem.seed.fill(0);
    dsa.seed.fill(0);
  }
}

/** A Seal 2 recipient over stored keys, and the wipe of what it opened. */
export interface StoredPqDeviceRecipient {
  readonly recipient: PqDeviceRecipient;
  /** Zeroes every seed `recipient` opened. Call it once the open is done. */
  wipe(): void;
}

/**
 * `E2eeContext.pqDeviceRecipient` over this browser's stored keys (the
 * Seal 2 unlock after the floor): null for a device without them. The
 * ML-DSA seed is zeroed at once (opening Seal 2 never needs it), the ML-KEM
 * seed by `wipe`. Keychain seeds never leave the macOS host, and the Seal 2
 * library takes the raw seed, so a desktop device is null here too until
 * the host can open Seal 2 itself; it then unlocks by recovery key or
 * passkey.
 */
export function storedPqDeviceRecipient(
  ctx: Pick<PqDeviceContext, 'pqKeys'>
): StoredPqDeviceRecipient {
  const opened: Bytes[] = [];
  return {
    recipient: async (device) => {
      const record = await loadPqDeviceKeys(ctx, device);
      if (!record || record.secret.kind !== 'sealed') return null;
      const seeds = await openPqDeviceSeeds(record);
      seeds.mlDsaSeed.fill(0);
      opened.push(seeds.mlKemSeed);
      return sealV2DeviceRecipient(device, record, seeds);
    },
    wipe: () => {
      for (const seed of opened.splice(0)) seed.fill(0);
    }
  };
}

/**
 * This device's PQ keys, made on first use. A record for another device
 * (keys replaced, or another device's leftovers) is replaced. Concurrent
 * callers in other tabs converge on whichever record was stored first.
 */
export async function getOrCreatePqDeviceKeys(
  ctx: PqDeviceContext,
  device: StoredDevice
): Promise<PqDeviceKeyRecord> {
  const store = pqStoreOf(ctx);
  for (let attempt = 0; attempt < 3; attempt++) {
    requireCurrent(ctx);
    const stored = await store.loadKeys(device.userId);
    if (await pqRecordBelongsTo(stored, device)) return stored!;
    const created = await createRecord(ctx, device);
    requireCurrent(ctx);
    if (await store.replaceKeysIfCurrent(stored, created)) return created;
  }
  throw new PqDeviceKeysError(
    'This device’s post-quantum keys changed in another tab. Reload and try again.'
  );
}

export type PqAnnouncementOutcome =
  /** Stored now, or already stored under this identity. */
  | { readonly kind: 'announced'; readonly record: PqDeviceKeyRecord }
  /** Not this device's turn: not certified, or the account switched. */
  | { readonly kind: 'skipped'; readonly reason: PqAnnouncementSkip }
  /** The server has no announcement route (an older Worker). */
  | { readonly kind: 'unavailable'; readonly record: PqDeviceKeyRecord };

export type PqAnnouncementSkip =
  | 'no-device'
  | 'not-certified'
  | 'switched'
  | 'identity-changed'
  /** A Keychain-backed desktop device: no PQ keys until wave 6C. */
  | 'keychain';

/**
 * Makes this device's PQ keys if needed and announces them (stage a). Only
 * a certified device of an account that has not switched announces: the
 * announcement is a version 1 statement by a listed device, accepted only
 * before the floor (`verifyPqKeyAnnouncement`). After the floor a pending
 * device upgrades through approval or its own unlock instead.
 *
 * `switched` comes from the account's post-quantum status. Safe to call on
 * every start: it runs under the device lock, reuses stored keys and skips
 * an announcement already stored under this identity.
 */
export async function ensurePqDeviceKeys(
  ctx: PqDeviceContext,
  account: AccountView,
  options: { readonly switched: boolean; readonly identityChanged?: boolean }
): Promise<PqAnnouncementOutcome> {
  const device = account.device;
  if (!device || device.userId !== ctx.userId)
    return { kind: 'skipped', reason: 'no-device' };
  if (options.identityChanged)
    return { kind: 'skipped', reason: 'identity-changed' };
  const listed = account.list.devices.find(
    (d) => d.deviceId === device.deviceId
  );
  if (
    account.deviceStatus !== 'certified' ||
    !listed ||
    toHex(listed.signingKey) !== toHex(device.signingPublicKey)
  )
    return { kind: 'skipped', reason: 'not-certified' };
  if (options.switched) return { kind: 'skipped', reason: 'switched' };
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireCurrent(ctx);
    // The device may have changed since the view was read.
    const current = await ctx.store.loadDevice(ctx.userId);
    if (
      !current ||
      current.deviceId !== device.deviceId ||
      toHex(current.signingPublicKey) !== toHex(device.signingPublicKey)
    )
      return { kind: 'skipped', reason: 'no-device' } as const;
    if (keychainKeyIdOf(current) !== null)
      return { kind: 'skipped', reason: 'keychain' } as const;
    const record = await getOrCreatePqDeviceKeys(ctx, current);
    const identity = toHex(account.list.identityKeyHash);
    if (record.announcedFor === identity)
      return { kind: 'announced', record } as const;
    if (!ctx.api.publishPqKeyAnnouncement)
      return { kind: 'unavailable', record } as const;
    const signed = await signPqKeyAnnouncement(current.signing.privateKey, {
      userId: ctx.userId,
      identityKeyHash: account.list.identityKeyHash,
      deviceId: current.deviceId,
      signingKeyHash: await publicKeyHash(current.signingPublicKey),
      mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', record.mlDsaPublicKey),
      mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', record.mlKemPublicKey),
      issuedAt: (ctx.now ?? Date.now)()
    });
    requireCurrent(ctx);
    try {
      await ctx.api.publishPqKeyAnnouncement({
        generation: account.generation,
        statement: toBase64Url(signed.statement),
        signature: toBase64Url(signed.signature),
        mlKemKey: toBase64Url(
          encodePqPublicKeyRecord('ML-KEM-768', record.mlKemPublicKey)
        ),
        mlDsaKey: toBase64Url(
          encodePqPublicKeyRecord('ML-DSA-65', record.mlDsaPublicKey)
        )
      });
    } catch (error) {
      const { status, code } = error as { status?: number; code?: string };
      // The account switched meanwhile: its devices get PQ keys by
      // approval or their credential instead.
      if (status === 409 && code === 'E2EE_PQ_SWITCHED')
        return { kind: 'skipped', reason: 'switched' } as const;
      // An older Worker, or its database not migrated yet: try again later.
      if (
        status === 404 ||
        status === 405 ||
        status === 501 ||
        (status === 503 && code === 'E2EE_UNAVAILABLE')
      )
        return { kind: 'unavailable', record } as const;
      throw error;
    }
    requireCurrent(ctx);
    const announced = { ...record, announcedFor: identity };
    // Another tab may have announced first; either way it is stored.
    await pqStoreOf(ctx).replaceKeysIfCurrent(record, announced);
    return { kind: 'announced', record: announced } as const;
  });
}

/** The public keys a version 3 approval request carries for this device. */
export function devicePqPublicKeys(
  record: PqDeviceKeyRecord
): DevicePqPublicKeys {
  return {
    mlKemPublicKey: record.mlKemPublicKey.slice(),
    mlDsaPublicKey: record.mlDsaPublicKey.slice()
  };
}
