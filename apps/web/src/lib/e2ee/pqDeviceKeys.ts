import {
  isOperationStop,
  primitivesFor,
  publicKeyHash,
  toBase64Url,
  toHex,
  type Bytes,
  type GuardOptions,
  type ExternalDecapsulationKey,
  type ExternalMlDsaSigningKey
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
import {
  keychainKeyIdOf,
  keychainPqKeys,
  tauriKeychainHost,
  type KeychainHost
} from './keychainDeviceKeys';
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
 * device's key id (PR #2585) and only their public keys reach the WebView:
 * the host decapsulates and signs with them (`openPqDevicePrivateKeys`),
 * as it does with the device's P-256 keys.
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
 * Whether this page can hold and use this device's PQ keys: always in a
 * browser; on a Keychain-backed Mac only when the host can make,
 * decapsulate and sign with them (wave 6C). The bundled web app ships
 * with its host, so an older host is a stand-in, and stays fail-closed.
 */
export function pqKeysUsableOn(
  device: StoredDevice,
  ctx: Pick<PqDeviceContext, 'keychainHost'> = {}
): boolean {
  if (keychainKeyIdOf(device) === null) return true;
  const host = ctx.keychainHost ?? tauriKeychainHost;
  return !!(
    host.createPq &&
    host.decapsulate &&
    host.signPq &&
    host.pqPublicKeys
  );
}

/** A Keychain-backed device on a host without PQ commands. */
function keychainUnsupported(): PqDeviceKeysError {
  return new PqDeviceKeysError(
    'This Mac keeps its keys in the Keychain, and this version of the OpenZCAD app cannot use post-quantum keys there. Update the app, or unlock it with your recovery key or a passkey.'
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
  mlDsaSeed: Uint8Array,
  guard?: GuardOptions
): Promise<PqDeviceKeyRecord['secret']> {
  const p = primitivesFor(guard);
  const key = await p.subtle.generateKey(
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
      await p.subtle.encrypt(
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
 * desktop record has none to open: its seeds never leave the Keychain, and
 * `openPqDevicePrivateKeys` returns handles the host uses them through.
 */
export async function openPqDeviceSeeds(
  record: PqDeviceKeyRecord,
  /** The operation's guard, around the decryption (`GuardOptions`). */
  guard?: GuardOptions
): Promise<PqDeviceSeeds> {
  const p = primitivesFor(guard);
  const secret = record.secret;
  if (secret.kind !== 'sealed')
    throw new PqDeviceKeysError(
      'This device keeps its post-quantum keys in the Keychain, where only the app can use them.'
    );
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await p.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: secret.iv,
          additionalData: seedBinding(record.userId, record.deviceId)
        },
        secret.key,
        secret.sealed
      )
    );
  } catch (error) {
    if (isOperationStop(error)) throw error;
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

/**
 * A device's PQ private keys for one operation: a browser record's opened
 * seeds, or a desktop device's Keychain handles, which decapsulate and sign
 * in the macOS host. `wipe` zeroes opened seeds; handles hold none.
 */
export interface PqDevicePrivateKeys {
  readonly mlKem: Uint8Array | ExternalDecapsulationKey;
  readonly mlDsa: Uint8Array | ExternalMlDsaSigningKey;
  wipe(): void;
}

const OUTDATED_HOST =
  'Update the OpenZCAD app to use this device’s post-quantum keys.';

/**
 * The Keychain handles of a desktop record, or null for a host built
 * before it could decapsulate and sign. The record must name the Keychain
 * key the device's own P-256 keys live under, and the host must still hold
 * the PQ keys the record (and the announcement) carries.
 */
async function keychainPrivateKeys(
  ctx: Pick<PqDeviceContext, 'keychainHost'>,
  device: StoredDevice,
  record: PqDeviceKeyRecord,
  keychainKeyId: string,
  guard?: GuardOptions
): Promise<PqDevicePrivateKeys | null> {
  if (keychainKeyIdOf(device) !== keychainKeyId)
    throw new PqDeviceKeysError(
      'This device’s post-quantum keys belong to another Keychain key.'
    );
  const host = ctx.keychainHost ?? tauriKeychainHost;
  if (!host.decapsulate || !host.signPq || !host.pqPublicKeys) return null;
  const p = primitivesFor(guard);
  const handles = await p.step(() =>
    keychainPqKeys(host, keychainKeyId, p.hostGuard)
  );
  if (
    !handles ||
    toHex(handles.decapsulation.publicKey) !== toHex(record.mlKemPublicKey) ||
    toHex(handles.mlDsa.publicKey) !== toHex(record.mlDsaPublicKey)
  )
    throw new PqDeviceKeysError(
      'This device’s post-quantum keys are no longer in the Keychain. Unlock it with your recovery key or a passkey.'
    );
  return {
    mlKem: handles.decapsulation,
    mlDsa: handles.mlDsa,
    wipe: () => undefined
  };
}

/**
 * This device's PQ private keys from its own `record` (see
 * `loadPqDeviceKeys`). The caller wipes them when done. A desktop host
 * too old to use its Keychain seeds is refused with an update message.
 */
export async function openPqDevicePrivateKeys(
  ctx: Pick<PqDeviceContext, 'keychainHost'>,
  device: StoredDevice,
  record: PqDeviceKeyRecord,
  /** The operation's guard, around each host call or decryption. */
  guard?: GuardOptions
): Promise<PqDevicePrivateKeys> {
  const secret = record.secret;
  if (secret.kind === 'keychain') {
    const keys = await keychainPrivateKeys(
      ctx,
      device,
      record,
      secret.keychainKeyId,
      guard
    );
    if (!keys) throw new PqDeviceKeysError(OUTDATED_HOST);
    return keys;
  }
  const seeds = await openPqDeviceSeeds(record, guard);
  return {
    mlKem: seeds.mlKemSeed,
    mlDsa: seeds.mlDsaSeed,
    wipe: () => {
      seeds.mlKemSeed.fill(0);
      seeds.mlDsaSeed.fill(0);
    }
  };
}

/**
 * The hybrid signing key of this device, for an approval grant. `assertActive`
 * (the operation's guard) is checked as each signature starts and between
 * its halves.
 */
export function hybridDeviceSigningKey(
  device: StoredDevice,
  keys: PqDevicePrivateKeys,
  assertActive?: () => void
): HybridSigningKey {
  return {
    ecdsaPrivateKey: device.signing.privateKey,
    mlDsaSeed: keys.mlDsa,
    ...(assertActive ? { assertActive } : {})
  };
}

/** The Seal 2 recipient of this device, to open its account key. */
export function sealV2DeviceRecipient(
  device: StoredDevice,
  record: PqDeviceKeyRecord,
  keys: PqDevicePrivateKeys
): SealV2Recipient {
  return {
    ecdhPrivateKey: device.unlock.privateKey,
    ecdhPublicKey: device.unlockPublicKey,
    mlKemSeed: keys.mlKem,
    mlKemPublicKey: record.mlKemPublicKey
  };
}

/** Whether `record` holds the PQ keys of exactly this device. */
export async function pqRecordBelongsTo(
  record: PqDeviceKeyRecord | null,
  device: StoredDevice,
  guard?: GuardOptions
): Promise<boolean> {
  if (!record) return false;
  return (
    record.userId === device.userId &&
    record.deviceId === device.deviceId &&
    record.signingKeyHash ===
      toHex(await publicKeyHash(device.signingPublicKey, guard))
  );
}

/** This device's stored PQ keys, or null when it has none yet. */
export async function loadPqDeviceKeys(
  ctx: Pick<PqDeviceContext, 'pqKeys'>,
  device: StoredDevice,
  /** The operation's guard, around the record's key check. */
  guard?: GuardOptions
): Promise<PqDeviceKeyRecord | null> {
  const record = await (ctx.pqKeys ?? pqKeyStore()).loadKeys(device.userId);
  return (await pqRecordBelongsTo(record, device, guard)) ? record : null;
}

async function createRecord(
  ctx: PqDeviceContext,
  device: StoredDevice,
  guard?: GuardOptions
): Promise<PqDeviceKeyRecord> {
  const p = primitivesFor(guard);
  const base = {
    userId: device.userId,
    deviceId: device.deviceId,
    signingKeyHash: toHex(await publicKeyHash(device.signingPublicKey, p)),
    announcedFor: null,
    createdAt: (ctx.now ?? Date.now)()
  };
  // Fail closed on a host that cannot use Keychain PQ keys: a desktop
  // device certified with keys this page cannot reopen would lose K₂ after
  // the switch. It unlocks by recovery key or passkey instead.
  if (!pqKeysUsableOn(device, ctx)) throw keychainUnsupported();
  const keyId = keychainKeyIdOf(device);
  if (keyId !== null) {
    // The seeds stay in the Keychain under the device's key id; only the
    // public halves reach the WebView.
    const host = ctx.keychainHost ?? tauriKeychainHost;
    const keys = await p.step(() => host.createPq!(keyId, p.hostGuard));
    return {
      ...base,
      mlKemPublicKey: new Uint8Array(keys.mlKemPublicKey),
      mlDsaPublicKey: new Uint8Array(keys.mlDsaPublicKey),
      secret: { kind: 'keychain', keychainKeyId: keyId }
    };
  }
  const kem = await generateMlKem768KeyPair(p);
  let dsaSeed: Uint8Array | null = null;
  try {
    const dsa = await generateMlDsa65KeyPair(p);
    dsaSeed = dsa.seed;
    return {
      ...base,
      mlKemPublicKey: kem.publicKey,
      mlDsaPublicKey: dsa.publicKey,
      secret: await sealSeeds(
        device.userId,
        device.deviceId,
        kem.seed,
        dsa.seed,
        p
      )
    };
  } finally {
    kem.seed.fill(0);
    dsaSeed?.fill(0);
  }
}

/** A Seal 2 recipient over stored keys, and the wipe of what it opened. */
export interface StoredPqDeviceRecipient {
  readonly recipient: PqDeviceRecipient;
  /** Zeroes every seed `recipient` opened. Call it once the open is done. */
  wipe(): void;
}

/**
 * `E2eeContext.pqDeviceRecipient` over this device's stored keys (the
 * Seal 2 unlock after the floor): null for a device without them. A
 * browser's ML-DSA seed is zeroed at once (opening Seal 2 never needs it),
 * its ML-KEM seed by `wipe`. On desktop the Keychain host decapsulates, so
 * its seeds never reach the WebView and there is nothing to wipe; a host
 * too old to is null too, and the device unlocks by recovery key or
 * passkey as before.
 */
export function storedPqDeviceRecipient(
  ctx: Pick<PqDeviceContext, 'pqKeys' | 'keychainHost'> & {
    /**
     * The operation's guard: throws to stop. The record's key check, the
     * seed decryption and the host calls run under it (`GuardOptions`),
     * and it is checked again before the recipient is handed back, so a
     * lock at any point opens no account key.
     */
    readonly assertActive?: () => void;
  }
): StoredPqDeviceRecipient {
  const opened: PqDevicePrivateKeys[] = [];
  const guard: GuardOptions = ctx.assertActive
    ? { assertActive: ctx.assertActive }
    : {};
  return {
    recipient: async (device) => {
      const record = await loadPqDeviceKeys(ctx, device, guard);
      if (!record) return null;
      ctx.assertActive?.();
      const keys =
        record.secret.kind === 'keychain'
          ? await keychainPrivateKeys(
              ctx,
              device,
              record,
              record.secret.keychainKeyId,
              guard
            )
          : await openPqDevicePrivateKeys(ctx, device, record, guard);
      if (!keys) return null;
      opened.push(keys);
      if (keys.mlDsa instanceof Uint8Array) keys.mlDsa.fill(0);
      // `wipe` zeroes what was opened even when this throws.
      ctx.assertActive?.();
      return sealV2DeviceRecipient(device, record, keys);
    },
    wipe: () => {
      for (const keys of opened.splice(0)) keys.wipe();
    }
  };
}

/**
 * Whether a Keychain record's keys are still the ones the host holds under
 * this device's key id. The record is only a cache of their public halves:
 * the Keychain item can go (restored from a backup, cleared by hand) while
 * IndexedDB keeps it, and announcing or certifying those public keys would
 * seal K₂ to a key nothing can open (#2637 review 2). A browser record
 * holds its own seeds, so it always counts.
 */
async function recordKeysHeld(
  ctx: Pick<PqDeviceContext, 'keychainHost'>,
  device: StoredDevice,
  record: PqDeviceKeyRecord,
  guard?: GuardOptions
): Promise<boolean> {
  const keyId = keychainKeyIdOf(device);
  if (record.secret.kind !== 'keychain') return keyId === null;
  if (keyId === null || record.secret.keychainKeyId !== keyId) return false;
  const host = ctx.keychainHost ?? tauriKeychainHost;
  // Without the command there is nothing to check against, and such a
  // host is refused before any announcement (`pqKeysUsableOn`).
  if (!host.pqPublicKeys) return false;
  const p = primitivesFor(guard);
  const held = await p.step(() => host.pqPublicKeys!(keyId, p.hostGuard));
  return (
    held !== null &&
    toHex(held.mlKemPublicKey) === toHex(record.mlKemPublicKey) &&
    toHex(held.mlDsaPublicKey) === toHex(record.mlDsaPublicKey)
  );
}

/**
 * This device's PQ keys, made on first use. A record for another device
 * (keys replaced, or another device's leftovers) is replaced, and so is a
 * Keychain record whose keys the host no longer holds: the host makes or
 * returns the keys it does hold. Concurrent callers in other tabs converge
 * on whichever record was stored first.
 */
export async function getOrCreatePqDeviceKeys(
  ctx: PqDeviceContext,
  device: StoredDevice,
  /**
   * The operation's guard (`GuardOptions`), around every hash, key
   * generation, seed sealing and Keychain call.
   */
  guard?: GuardOptions
): Promise<PqDeviceKeyRecord> {
  const store = pqStoreOf(ctx);
  for (let attempt = 0; attempt < 3; attempt++) {
    requireCurrent(ctx);
    const stored = await store.loadKeys(device.userId);
    if (
      (await pqRecordBelongsTo(stored, device, guard)) &&
      (await recordKeysHeld(ctx, device, stored!, guard))
    )
      return stored!;
    const created = await createRecord(ctx, device, guard);
    requireCurrent(ctx);
    if (
      await store.replaceKeysIfCurrent(
        stored,
        created,
        primitivesFor(guard).assertActive
      )
    )
      return created;
  }
  throw new PqDeviceKeysError(
    'This device’s post-quantum keys changed in another tab. Reload and try again.'
  );
}

/**
 * Where this page stands with the post-quantum keys `list` certifies for
 * `device` (#2618):
 * - `none`: not certified with PQ keys (pending: it upgrades in place), or
 *   on a host that cannot hold PQ keys at all (`pqKeysUsableOn`);
 * - `held`: its stored record holds exactly the certified keys;
 * - `restored`: a desktop device whose record was missing or stale while
 *   the Keychain still holds the certified keys: the record is rebuilt
 *   from the host, and the next load opens K₂ by device;
 * - `lost`: nothing here holds them (the browser's store was cleared, keys
 *   were made again under the same id, or the Keychain lost them). Such a
 *   device never opens its Seal 2 wrap and its id cannot be certified
 *   again with new keys: it needs replacing.
 */
export async function checkCertifiedPqKeys(
  ctx: Pick<PqDeviceContext, 'pqKeys' | 'keychainHost' | 'now'>,
  list: AccountView['list'],
  device: StoredDevice,
  /**
   * The operation's guard (`GuardOptions`): around every hash, the record's
   * key check and the host's answer, before the cache is rebuilt.
   */
  guard?: GuardOptions
): Promise<'none' | 'held' | 'restored' | 'lost'> {
  const listed = list.devices.find(
    (d) =>
      d.deviceId === device.deviceId &&
      toHex(d.signingKey) === toHex(device.signingPublicKey)
  ) as
    | {
        readonly pq?: {
          readonly mlKemKeyHash: Uint8Array;
          readonly mlDsaKeyHash: Uint8Array;
        } | null;
      }
    | undefined;
  const pq = listed?.pq;
  if (!pq || !pqKeysUsableOn(device, ctx)) return 'none';
  const p = primitivesFor(guard);
  const certifies = async (keys: DevicePqPublicKeys) =>
    toHex(await pqPublicKeyHash('ML-KEM-768', keys.mlKemPublicKey, p)) ===
      toHex(pq.mlKemKeyHash) &&
    toHex(await pqPublicKeyHash('ML-DSA-65', keys.mlDsaPublicKey, p)) ===
      toHex(pq.mlDsaKeyHash);
  const record = await loadPqDeviceKeys(ctx, device, p);
  if (
    record &&
    (await recordKeysHeld(ctx, device, record, p)) &&
    (await certifies(record))
  )
    return 'held';
  // Desktop: IndexedDB only caches the public halves of Keychain keys. A
  // lost or stale cache is not lost keys; ask the host before saying so.
  const keyId = keychainKeyIdOf(device);
  const host = ctx.keychainHost ?? tauriKeychainHost;
  if (keyId === null || !host.pqPublicKeys) return 'lost';
  const held = await p.step(() => host.pqPublicKeys!(keyId, p.hostGuard));
  if (!held) return 'lost';
  const publics = {
    mlKemPublicKey: new Uint8Array(held.mlKemPublicKey),
    mlDsaPublicKey: new Uint8Array(held.mlDsaPublicKey)
  };
  if (!(await certifies(publics))) return 'lost';
  const store = ctx.pqKeys ?? pqKeyStore();
  const cached = await store.loadKeys(device.userId);
  await store.replaceKeysIfCurrent(
    cached,
    {
      userId: device.userId,
      deviceId: device.deviceId,
      signingKeyHash: toHex(await publicKeyHash(device.signingPublicKey, p)),
      ...publics,
      secret: { kind: 'keychain', keychainKeyId: keyId },
      announcedFor: null,
      createdAt: (ctx.now ?? Date.now)()
    },
    p.assertActive
  );
  // Another tab wrote meanwhile: it holds the same host keys or newer
  // ones, and the next check sees which.
  return 'restored';
}

/** Whether `checkCertifiedPqKeys` finds this device's PQ keys lost. */
export async function certifiedPqKeysLost(
  ctx: Pick<PqDeviceContext, 'pqKeys' | 'keychainHost' | 'now'>,
  list: AccountView['list'],
  device: StoredDevice,
  guard?: GuardOptions
): Promise<boolean> {
  return (await checkCertifiedPqKeys(ctx, list, device, guard)) === 'lost';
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
  /** A Keychain-backed desktop device on a host without PQ commands. */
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
    if (!pqKeysUsableOn(current, ctx))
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
