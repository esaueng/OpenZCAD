import {
  accountKeyCommitment,
  accountKeySequence,
  accountKeySequences,
  commitDeviceApproval,
  createApprovalNonce,
  decodeDeviceApprovalGrant,
  decodeDeviceListEntry,
  deviceApprovalCode,
  deviceKeysHash,
  deviceListEntryHash,
  exportPrivateKey,
  exportPublicKey,
  formatComparisonCode,
  fromBase32,
  fromBase64Url,
  fromHex,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  importEncryptionPrivateKey,
  importSigningPrivateKey,
  isE2eeError,
  nextDeviceListEntry,
  openSealedKey,
  publicKeyHash,
  publicKeyOfPrivateKey,
  recoveryTarget,
  sealKey,
  signDeviceApprovalGrant,
  signDeviceListEntry,
  signGroupReset,
  signIdentityTransition,
  toBase32,
  toBase64Url,
  toHex,
  unwrapKey,
  verifyDeviceApprovalCommitment,
  verifyDeviceApprovalGrant,
  verifyDeviceList,
  verifyScannedDeviceKey,
  wrapKey,
  type Bytes,
  type GuardOptions,
  type DeviceApprovalContactsHead,
  type DeviceApprovalGrant,
  type DeviceApprovalKeys,
  type DeviceListEntry,
  type DeviceListPin,
  type SignedDeviceListEntry,
  type ListedDevice,
  type SigningPrivateKey,
  type GroupReset,
  type SignedStatement,
  type UnlockTarget,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import { deviceApprovalCodeFromLink } from './deviceApprovalLink';
import { realmStorageName } from '../deploymentRealm';
import type {
  E2eeAccountKeyHistoryInput,
  E2eeAccountKeyHistoryRecord,
  E2eeAccountResponse,
  E2eeApprovedDeviceRecord,
  E2eeDeviceLastUsed,
  E2eeApprovalRecord,
  E2eeIdentityRecord,
  E2eeSignedStatementRecord,
  E2eeWrapInput,
  E2eeWrapPurpose,
  E2eeWrapRecord
} from '@openzcad/shared';
import { DEVICE_LIST_REALM, inDeviceListRealm } from '../deploymentRealm';
import { E2eeApiError, type E2eeApi } from './e2eeApi';
import {
  LOCKED_CANCELLATION_TIMEOUT_MS,
  confirmApprovalCancellation
} from './approvalCancellation';
import {
  EMPTY_CONTACTS_HASH,
  EMPTY_CONTACTS_SEQUENCE,
  contactPins,
  type ContactPinStore
} from './contactPins';
import {
  browserPasskeys,
  failedPasskeyEnrollment,
  type PasskeyPrf
} from './passkeys';
import {
  DeviceListPinConflict,
  deviceAwaitsGrant,
  type DeviceKeyStore,
  type DeviceSigningKeys,
  type DeviceUnlockKeys,
  type PinUpdateOptions,
  type StoredDevice
} from './deviceStore';
import type { PqKeyStore } from './pqKeyStore';
import type { KeychainHost } from './keychainDeviceKeys';
import type { PqApprovalAccess } from './pqApprovalAccess';
import type {
  HybridSigningKey,
  VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import { sendingWith } from '../sendChecks';
import {
  beforeAccountKeyRotation,
  keyOperationGuard,
  lockAccount,
  captureAccountKeyRead,
  clearCachedAccountKeys,
  rememberUnlockedAccount,
  unlockedAccount,
  type UnlockedAccount
} from './unlockedKeys';
import {
  PqDowngradeError,
  isPqSwitchedAccount,
  pqFloorMarkers,
  recordPqFloorMarker,
  refuseClassicalAfterFloor,
  type StoredPqFloorMarker
} from './pqFloorMarker';
import type { PqDeviceRecipient } from './pqSwitch';
import {
  HistoricalUnlock,
  historicalAccess,
  type HistoricalAccess
} from './historicalAccess';

/**
 * Account-level key material for end-to-end encryption (ADR-024 Phase 3,
 * first slice). Everything here runs in the browser: the Worker stores what
 * these functions produce and relays the device-approval exchange.
 *
 * - A long-term identity key (ECDSA P-256) signs the device list. It is
 *   sealed only to recovery-key and passkey certified targets, never to a
 *   device, and is opened only briefly.
 * - Each device has a signing key and an unlock key, both non-extractable.
 * - A random account key is sealed to every certified unlock target: each
 *   device's unlock key and the recovery-key target. The device list
 *   commits to it, so a substituted key is caught on unlock.
 * - The encryption key pair is wrapped under the account key.
 *
 * No project data is encrypted yet, and MLS is not wired in: project-key
 * epochs on device removal arrive with Phases 4 and 5. Desktop Keychain
 * storage is a follow-up through `DeviceKeyStore`.
 */

export type EncryptionFlowErrorCode =
  | 'wrong-recovery-key'
  | 'wrong-passkey'
  | 'not-unlocked'
  | 'not-certified'
  | 'scan-mismatch'
  | 'commitment-mismatch'
  | 'grant-invalid'
  | 'key-mismatch'
  | 'missing-wrap'
  | 'approval-gone'
  | 'certification-required'
  /** A setup's answer was lost and the account could not be read back. */
  | 'setup-unknown'
  | 'invalid-request';

export class EncryptionFlowError extends Error {
  constructor(
    readonly code: EncryptionFlowErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'EncryptionFlowError';
  }
}

export interface DeviceKeyPairs {
  readonly signing: DeviceSigningKeys;
  readonly unlock: DeviceUnlockKeys;
}

export interface E2eeContext {
  readonly userId: string;
  /** Cancelling one settings view leaves independent migration reads alive. */
  readonly readScope?: object;
  readonly api: E2eeApi;
  readonly store: DeviceKeyStore;
  readonly now?: () => number;
  /** The initiating settings/account view still owns this operation. */
  readonly isCurrent?: () => boolean;
  /** Browser WebAuthn PRF; injectable for regression tests. */
  readonly passkeys?: PasskeyPrf;
  /** Reject continuation after the session that started a passkey flow ends. */
  readonly assertActive?: () => void;
  /**
   * Makes this device's key pairs; non-extractable by default. Tests and
   * Playwright fixtures inject extractable pairs to seed a browser.
   */
  readonly createDeviceKeys?: (
    /** The operation's guard: nothing is made once it fails. */
    guard?: GuardOptions
  ) => Promise<DeviceKeyPairs>;
  /**
   * This browser's contact pins (`contactPins()` by default): setup and
   * device approval write where its contacts-list trust starts.
   */
  readonly contactPins?: ContactPinStore;
  /**
   * L11 (D4): runs once an action the identity key authorized has
   * succeeded on the server, with the account as the action left it (the
   * page renews its share delegation here). Best effort: it never fails the
   * action. It never holds the key itself: `useIdentityKey` hands it over
   * for one call, and refuses once the action has returned (the wait timed
   * out) or its session ended.
   */
  readonly afterIdentityKey?: (step: IdentityKeyFollowUp) => Promise<unknown>;
  /**
   * This device's post-quantum keys (`pqKeyStore()` by default; ADR-024,
   * Per-device PQ keys). The floor marker is `pqFloorMarkers()`.
   */
  readonly pqKeys?: PqKeyStore;
  /**
   * The macOS Keychain host a desktop device's keys live in
   * (`tauriKeychainHost` by default): it makes, decapsulates and signs with
   * the device's post-quantum keys. Injectable for regression tests.
   */
  readonly keychainHost?: KeychainHost;
  /**
   * The switched account's post-quantum reads and writes, for a version 3
   * device approval. Absent while `E2EE_PQ_SWITCH_ENABLED` is off: a
   * classical approval then runs as before, and a post-quantum one is
   * refused.
   */
  readonly pqApproval?: PqApprovalAccess;
  /**
   * ADR-024 stage (b): this device's post-quantum unlock keys, for Seal 2
   * account-key records after the floor; null when it has none (pending).
   */
  readonly pqDeviceRecipient?: PqDeviceRecipient;
}

/**
 * Every classical device-list signature goes through here: after the floor
 * the account's entries are version 4 and hybrid signed (`pqSwitch.ts`).
 */
function signClassicalDeviceListEntry(
  identityPrivateKey: CryptoKey,
  entry: DeviceListEntry
): Promise<SignedDeviceListEntry> {
  refuseClassicalAfterFloor(entry.userId, 'a device-list change');
  return signDeviceListEntry(identityPrivateKey, entry);
}

const hasVersion4Entry = (chain: readonly SignedDeviceListEntry[]) =>
  chain.some(({ entry }) => entry.byteLength > 3 && entry[3] === 4);

/**
 * Verifies the account's own device list. A classical account (no PQ floor
 * marker in this browser and no version 4 entry) takes the classical path
 * and never loads ML-DSA; otherwise `pqSwitch.ts` verifies it hybrid,
 * against the marker as well as the pin (ADR-024, Anti-downgrade).
 */
async function verifyAccountList(
  userId: string,
  current: E2eeIdentityRecord,
  identityKey: Uint8Array,
  chain: SignedDeviceListEntry[],
  pin?: DeviceListPin,
  /**
   * After an identity change: this browser's pin of the identity it knew,
   * which a marked client needs to accept a device-signed replacement.
   */
  markedIdentityPin?: DeviceListPin
): Promise<VerifiedDeviceList> {
  if (!pqFloorMarkers().load(userId) && !hasVersion4Entry(chain)) {
    return verifyDeviceList(
      identityKey,
      chain,
      inDeviceListRealm(pin ? { pin } : {})
    );
  }
  const { verifyAccountDeviceListPq } = await import('./pqSwitch');
  return verifyAccountDeviceListPq(userId, current, {
    ...(pin ? { pin } : {}),
    ...(markedIdentityPin ? { markedIdentityPin } : {})
  });
}

/** What `E2eeContext.afterIdentityKey` gets from the action it follows. */
export interface IdentityKeyFollowUp {
  readonly account: AccountView;
  /** Aborted once the action has returned. */
  readonly signal: AbortSignal;
  /**
   * Calls `withKey` with the identity key at once, after checking that the
   * action has not returned and its session is live; otherwise throws
   * without calling it. `withKey` must start its signature in that call.
   */
  useIdentityKey<T>(
    withKey: (identityPrivateKey: CryptoKey) => Promise<T>
  ): Promise<T>;
  /**
   * Throws once the action has returned or its session ended: checked
   * immediately before each upload of what the key signed.
   */
  readonly assertActive?: () => void;
}

/**
 * How long an action waits for `afterIdentityKey` before it returns anyway
 * (judgment). The follow-up is aborted then, and can no longer use the key.
 */
export const AFTER_IDENTITY_KEY_TIMEOUT_MS = 5_000;

/**
 * `ctx.afterIdentityKey` for an action whose write has succeeded, before it
 * returns: the key is never used once the action has returned. Never throws.
 */
async function afterIdentityKey(
  ctx: E2eeContext,
  state: EncryptionState | AccountView,
  identityPrivateKey: CryptoKey
): Promise<void> {
  const account =
    'kind' in state ? (state.kind === 'ready' ? state.account : null) : state;
  if (!ctx.afterIdentityKey || !account || account.userId !== ctx.userId)
    return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    requireActiveKeyContext(ctx);
    await Promise.race([
      ctx.afterIdentityKey({
        account,
        signal,
        assertActive: () => {
          if (signal.aborted)
            throw new DOMException('The action has finished.', 'AbortError');
          requireActiveKeyContext(ctx);
        },
        useIdentityKey: (withKey) => {
          // Checked and handed over in one synchronous step, so nothing
          // can end the action between the check and the signature.
          if (signal.aborted)
            throw new DOMException('The action has finished.', 'AbortError');
          requireActiveKeyContext(ctx);
          return withKey(identityPrivateKey);
        }
      }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, AFTER_IDENTITY_KEY_TIMEOUT_MS);
      })
    ]);
  } catch {
    // The action itself succeeded; what follows it is optional.
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

const contactPinsOf = (ctx: E2eeContext): ContactPinStore =>
  ctx.contactPins ?? contactPins();

/**
 * A browser that creates an identity saw its contacts list empty, so its
 * contacts pin starts confirmed: nothing could have been signed before.
 */
async function pinEmptyContacts(
  ctx: E2eeContext,
  list: VerifiedDeviceList
): Promise<void> {
  await contactPinsOf(ctx).advanceList(ctx.userId, {
    identityKeyHash: toHex(list.identityKeyHash),
    sequence: EMPTY_CONTACTS_SEQUENCE,
    entryHash: EMPTY_CONTACTS_HASH,
    confirmed: true
  });
}

export type DeviceStatus =
  /** Listed in the newest device list: unlocks and may sign. */
  | 'certified'
  /** Approved by another device without certification: reads only. */
  | 'approved'
  /** Waiting on an approval request. */
  | 'pending'
  /** Removed from the device list; its keys are dead. */
  | 'removed'
  /** No keys for this account on this device. */
  | 'none';

export interface PreviousKeySet {
  readonly generation: number;
  readonly createdAt: string;
  readonly devices: readonly Pick<
    ListedDevice,
    'deviceId' | 'label' | 'addedAt'
  >[];
}

export interface AccountView {
  readonly userId: string;
  readonly generation: number;
  readonly createdAt: string;
  readonly list: VerifiedDeviceList;
  /** Persistence snapshot this view accepted, or retained on identity change. */
  readonly persistedPin: DeviceListPin | null;
  /** The identity fingerprint people compare, 40 digits. */
  readonly fingerprint: string;
  readonly wraps: readonly E2eeWrapRecord[];
  /** Informational labels; never a source of keys for sealing or signing. */
  readonly approvedDevices: readonly E2eeApprovedDeviceRecord[];
  readonly device: StoredDevice | null;
  readonly deviceStatus: DeviceStatus;
  readonly unlocked: boolean;
  /**
   * The read-only historical unlock this page holds, when not unlocked:
   * an un-migrated passkey opened K₁ after the post-quantum switch
   * (ADR-024, Per-credential migration). It reads what K₁ reaches and
   * writes nothing; re-enrolling the passkey ends it.
   */
  readonly historical?: HistoricalAccess | null;
  /** Why this certified or approved device could not unlock, if it failed. */
  readonly unlockError: string | null;
  /**
   * Devices of replaced identities, to help approve them again. Read
   * without verification: a replaced identity is not trusted.
   */
  readonly previous: readonly PreviousKeySet[];
  /**
   * The day each device was last unlocked, as the Worker reports it
   * (migration 0069). Unsigned and shown only; null from an older Worker.
   */
  readonly lastUsed?: E2eeDeviceLastUsed | null;
}

export type EncryptionState =
  | {
      readonly kind: 'not-set-up';
      readonly previous: readonly PreviousKeySet[];
    }
  | { readonly kind: 'ready'; readonly account: AccountView }
  /** The identity differs from the one this device pinned. */
  | { readonly kind: 'identity-changed'; readonly account: AccountView }
  /** The server showed an older or forked device list. */
  | { readonly kind: 'fork'; readonly message: string };

interface CompareApproval {
  readonly id: string;
  readonly deviceId: string;
  readonly signingKey: Bytes;
  readonly unlockKey: Bytes;
  /** A version 3 request's post-quantum keys, or null. */
  readonly pq: PqRequestKeys | null;
  readonly commitment: Bytes;
  readonly approverId: string;
  readonly approverKey: Bytes;
  readonly nonce: Bytes;
  readonly assertActive: () => void;
}

/** Private, session-bound observations made before releasing our nonce. */
const compareApprovals = new Map<string, CompareApproval>();
const comparisonId = (ctx: E2eeContext, id: string) =>
  JSON.stringify([ctx.userId, id]);

/**
 * A version 3 approval request's post-quantum public keys, base64url
 * (ADR-024, After the floor). Their presence makes the exchange hybrid:
 * the commitment, scan code and six digits then bind all four keys
 * through the version 2 `deviceKeysHash`, and only a version 3 grant is
 * accepted.
 */
export interface PqRequestKeys {
  readonly mlKemKey: string;
  readonly mlDsaKey: string;
}

const ML_KEM_768_KEY_BYTES = 1184;
const ML_DSA_65_KEY_BYTES = 1952;

/** The PQ keys an approval record names, checked for length, or null. */
function recordPqKeys(
  record: Pick<E2eeApprovalRecord, 'mlKemKey' | 'mlDsaKey'>
): PqRequestKeys | null {
  const mlKemKey = record.mlKemKey ?? null;
  const mlDsaKey = record.mlDsaKey ?? null;
  if (mlKemKey === null && mlDsaKey === null) return null;
  if (mlKemKey === null || mlDsaKey === null) throw new Error('half');
  return {
    mlKemKey: b64(fromBase64Url(mlKemKey, ML_KEM_768_KEY_BYTES)),
    mlDsaKey: b64(fromBase64Url(mlDsaKey, ML_DSA_65_KEY_BYTES))
  };
}

const samePqKeys = (
  a: PqRequestKeys | null | undefined,
  b: PqRequestKeys | null | undefined
) =>
  !a || !b ? !a === !b : a.mlKemKey === b.mlKemKey && a.mlDsaKey === b.mlDsaKey;

const pqPublicKeys = (pq: PqRequestKeys) => ({
  mlKemPublicKey: fromBase64Url(pq.mlKemKey, ML_KEM_768_KEY_BYTES),
  mlDsaPublicKey: fromBase64Url(pq.mlDsaKey, ML_DSA_65_KEY_BYTES)
});

/**
 * Runs `open` with this browser's stored PQ device keys as the Seal 2
 * recipient after the floor, unless the page supplied its own, and zeroes
 * every seed it opened once `open` settles.
 */
async function withPqRecipient<T>(
  ctx: E2eeContext,
  open: (ctx: E2eeContext) => Promise<T>
): Promise<T> {
  if (ctx.pqDeviceRecipient) return open(ctx);
  const { storedPqDeviceRecipient } = await import('./pqDeviceKeys');
  const stored = storedPqDeviceRecipient(ctx);
  try {
    return await open({ ...ctx, pqDeviceRecipient: stored.recipient });
  } finally {
    stored.wipe();
  }
}

/**
 * What the commitment, the scan code and the six digits bind: the P-256
 * pair for a classical request, the version 2 `deviceKeysHash` over all
 * four keys for a version 3 one. Only the latter loads post-quantum code.
 */
async function approvalBindingOf(
  signingKey: Uint8Array,
  unlockKey: Uint8Array,
  pq: PqRequestKeys | null | undefined
): Promise<DeviceApprovalKeys> {
  if (!pq) return [signingKey, unlockKey];
  const { approvalBindingKeys } = await import('./pqDeviceApproval');
  return approvalBindingKeys({
    signingKey,
    unlockKey,
    pq: pqPublicKeys(pq)
  });
}

async function pqKeyStoreOf(ctx: E2eeContext): Promise<PqKeyStore> {
  return ctx.pqKeys ?? (await import('./pqKeyStore')).pqKeyStore();
}

export { lockAccount };

/**
 * The unlocked encryption private key, for the phases that receive project
 * keys. Null while locked.
 */
export function unlockedEncryptionKey(userId: string): CryptoKey | null {
  return unlockedAccount(userId)?.encryptionPrivateKey ?? null;
}

const b64 = toBase64Url;
const now = (ctx: E2eeContext) => (ctx.now ?? Date.now)();

function randomId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}${toHex(bytes)}`;
}

async function defaultDeviceKeys(
  guard?: GuardOptions
): Promise<DeviceKeyPairs> {
  return {
    signing: await generateSigningKeyPair(false, guard),
    unlock: await generateEncryptionKeyPair(false, guard)
  };
}

export { defaultDeviceLabel } from '../deviceLabel';

/** Trims a typed label to what a device list accepts (1–64 bytes). */
export function normalizeDeviceLabel(label: string): string {
  // eslint-disable-next-line no-control-regex
  let text = label.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  const encoder = new TextEncoder();
  while (encoder.encode(text).byteLength > 64) {
    text = Array.from(text).slice(0, -1).join('').trimEnd();
  }
  return text || 'This device';
}

/**
 * Makes this device's keys and hands the new device record to `persist`,
 * whose first step must be the store write that takes it.
 *
 * Until that write, nothing holds the private keys but this call: on desktop
 * they are Keychain items reachable only through the key id in memory here.
 * So if the flow stops first (the settings close or the session changes
 * while the keys are being created or imported, or the public keys fail to
 * export), the store discards them. From the write on, the store owns them:
 * it keeps them only if its record holds them, whatever the write's outcome.
 */
async function withNewDevice<T>(
  ctx: E2eeContext,
  label: string,
  requireCurrent: () => void,
  persist: (candidate: StoredDevice) => Promise<T>
): Promise<T> {
  // Each key, and the host's command on desktop, starts only while the
  // operation is current (#2646 final re-check).
  const guard: GuardOptions = { assertActive: requireCurrent };
  const keys = await (ctx.createDeviceKeys ?? defaultDeviceKeys)(guard);
  let candidate: StoredDevice;
  try {
    candidate = {
      userId: ctx.userId,
      deviceId: randomId('dev_'),
      label: normalizeDeviceLabel(label),
      signing: keys.signing,
      unlock: keys.unlock,
      signingPublicKey: await exportPublicKey(keys.signing.publicKey, guard),
      unlockPublicKey: await exportPublicKey(keys.unlock.publicKey, guard),
      createdAt: now(ctx),
      approval: null
    };
    requireCurrent();
  } catch (error) {
    await ctx.store.discardCandidate({ userId: ctx.userId, ...keys });
    throw error;
  }
  return persist(candidate);
}

function listed(device: StoredDevice, addedAt: number): ListedDevice {
  return {
    deviceId: device.deviceId,
    label: device.label,
    signingKey: device.signingPublicKey,
    unlockKey: device.unlockPublicKey,
    addedAt
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => toHex(a) === toHex(b);

// --- Wraps ----------------------------------------------------------------

function wrapOf(
  account: Pick<AccountView, 'wraps'>,
  purpose: E2eeWrapPurpose,
  targetId: string
): Bytes {
  const wrap = account.wraps.find(
    (w) => w.purpose === purpose && w.targetId === targetId
  );
  if (!wrap) {
    throw new EncryptionFlowError(
      'missing-wrap',
      `The server has no ${purpose} for ${targetId}.`
    );
  }
  return fromBase64Url(wrap.wrapped);
}

function targetMethod(target: UnlockTarget) {
  return target.kind === 'recovery-key'
    ? ('recovery-key' as const)
    : ('passkey-prf' as const);
}

async function encryptionKeyId(
  encryptionPublicKey: Uint8Array,
  guard?: GuardOptions
) {
  return toHex(await publicKeyHash(encryptionPublicKey, guard));
}

/**
 * The account key sealed to every certified unlock target of `head`, and the
 * encryption private key wrapped under it: what a rotation writes.
 */
async function accountWraps(
  userId: string,
  accountKey: Uint8Array,
  encryption: CryptoKeyPair,
  head: Pick<DeviceListEntry, 'devices' | 'unlockTargets' | 'encryptionKey'>
): Promise<E2eeWrapInput[]> {
  const wraps: E2eeWrapInput[] = [];
  for (const device of head.devices) {
    wraps.push({
      purpose: 'account-key',
      targetId: device.deviceId,
      wrapped: b64(
        await sealKey(device.unlockKey, accountKey, {
          purpose: 'account-key',
          userId,
          method: 'device',
          unlockId: device.deviceId
        })
      )
    });
  }
  for (const target of head.unlockTargets) {
    wraps.push({
      purpose: 'account-key',
      targetId: target.targetId,
      wrapped: b64(
        await sealKey(target.publicKey, accountKey, {
          purpose: 'account-key',
          userId,
          method: targetMethod(target),
          unlockId: target.targetId
        })
      )
    });
  }
  const pkcs8 = await exportPrivateKey(encryption.privateKey);
  wraps.push({
    purpose: 'encryption-key',
    targetId: 'current',
    wrapped: b64(
      await wrapKey(accountKey, pkcs8, {
        purpose: 'encryption-private-key',
        userId,
        keyId: await encryptionKeyId(head.encryptionKey)
      })
    )
  });
  pkcs8.fill(0);
  return wraps;
}

/** Names an account key: its identity generation and `accountKeySequence`. */
interface AccountKeyId {
  readonly generation: number;
  readonly keySequence: number;
}

const compareKeyIds = (a: AccountKeyId, b: AccountKeyId) =>
  a.generation - b.generation || a.keySequence - b.keySequence;

/**
 * The account-key history a rotation writes: the replaced key, named by
 * `replaced`, wrapped under its successor (ADR-024 Key lifecycle; the
 * `previous-account-key` purpose), so whatever was wrapped under it stays
 * reachable from the new key and never the other way round.
 */
async function historyWrap(
  userId: string,
  replaced: AccountKeyId,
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

/** A fresh identity with its recovery target, account key and encryption key. */
async function newIdentity(
  ctx: E2eeContext,
  recoverySecret: Uint8Array,
  devices: readonly ListedDevice[],
  previousIdentityKeyHash: Uint8Array | null,
  /** For a replacement: the replaced identity's current account key. */
  replaced: { readonly id: AccountKeyId; readonly key: Uint8Array } | null
) {
  const identity = await generateSigningKeyPair(true);
  const identityKey = await exportPublicKey(identity.publicKey);
  const identityKeyHash = await publicKeyHash(identityKey);
  const target = await generateEncryptionKeyPair(true);
  const targetKey = await exportPublicKey(target.publicKey);
  const targetId = randomId('rk_');
  const accountKey = generateSymmetricKey();
  const encryption = await generateEncryptionKeyPair(true);
  const issuedAt = now(ctx);
  const entry: DeviceListEntry = {
    userId: ctx.userId,
    // Binds the new identity to this deployment (deploymentRealm.ts).
    ...(DEVICE_LIST_REALM === undefined ? {} : { realm: DEVICE_LIST_REALM }),
    sequence: 0,
    previousEntryHash: null,
    issuedAt,
    previousIdentityKeyHash,
    encryptionKey: await exportPublicKey(encryption.publicKey),
    accountKeyCommitment: await accountKeyCommitment(accountKey),
    devices,
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId,
        publicKey: targetKey,
        addedAt: issuedAt
      }
    ],
    revoked: []
  };
  const signed = await signClassicalDeviceListEntry(identity.privateKey, entry);
  const targetPkcs8 = await exportPrivateKey(target.privateKey);
  const identityPkcs8 = await exportPrivateKey(identity.privateKey);
  const wraps: E2eeWrapInput[] = [
    {
      purpose: 'unlock-target-key',
      targetId,
      wrapped: b64(
        await wrapKey(recoverySecret, targetPkcs8, {
          purpose: 'unlock-target-key',
          userId: ctx.userId,
          method: 'recovery-key',
          unlockId: targetId,
          identityKeyHash: toHex(identityKeyHash)
        })
      )
    },
    {
      purpose: 'identity-key',
      targetId,
      wrapped: b64(
        await sealKey(targetKey, identityPkcs8, {
          purpose: 'identity-key',
          userId: ctx.userId,
          method: 'recovery-key',
          unlockId: targetId
        })
      )
    },
    ...(await accountWraps(ctx.userId, accountKey, encryption, entry))
  ];
  const history = replaced
    ? await historyWrap(ctx.userId, replaced.id, replaced.key, accountKey)
    : null;
  targetPkcs8.fill(0);
  identityPkcs8.fill(0);
  accountKey.fill(0);
  return { identityKey, signed, wraps, history };
}

// --- Loading and unlocking ------------------------------------------------

function decodeChain(record: E2eeIdentityRecord) {
  return record.entries.map((row) => ({
    entry: fromBase64Url(row.entry),
    signature: fromBase64Url(row.signature)
  }));
}

function previousKeySets(response: E2eeAccountResponse): PreviousKeySet[] {
  return response.previous.flatMap((record) => {
    try {
      const head = decodeDeviceListEntry(fromBase64Url(record.head.entry));
      return [
        {
          generation: record.generation,
          createdAt: record.createdAt,
          devices: head.devices.map(({ deviceId, label, addedAt }) => ({
            deviceId,
            label,
            addedAt
          }))
        }
      ];
    } catch {
      return [];
    }
  });
}

function statusOf(
  list: VerifiedDeviceList,
  device: StoredDevice | null,
  wraps: readonly E2eeWrapRecord[]
): DeviceStatus {
  if (!device) return 'none';
  const live = list.devices.find((d) => d.deviceId === device.deviceId);
  if (live) {
    if (
      !sameBytes(live.signingKey, device.signingPublicKey) ||
      !sameBytes(live.unlockKey, device.unlockPublicKey)
    )
      return 'removed';
    // Listed by an approval that has not finished here (#2618): the
    // approver certified this device, but its grant has not verified and
    // the contacts head it carries is not adopted yet.
    return deviceAwaitsGrant(device) ? 'pending' : 'certified';
  }
  if (
    list.revoked.some(
      (r) =>
        r.id === device.deviceId ||
        (r.device && sameBytes(r.device.signingKey, device.signingPublicKey))
    )
  ) {
    return 'removed';
  }
  if (
    wraps.some(
      (w) =>
        w.purpose === 'account-key-approval' && w.targetId === device.deviceId
    )
  ) {
    return 'approved';
  }
  return device.approval ? 'pending' : 'none';
}

/**
 * Checks an opened account key against the commitment the identity
 * certified, opens the encryption key and keeps both for this page.
 */
async function rememberAccountKey(
  userId: string,
  generation: number,
  list: VerifiedDeviceList,
  wraps: readonly E2eeWrapRecord[],
  accountKey: Bytes,
  requireCurrent: () => void,
  byCredential = false
): Promise<void> {
  // Every hash, unwrap and import below runs under the guard, so a lock
  // at any point opens no encryption key.
  const guard: GuardOptions = { assertActive: requireCurrent };
  const commitment = await accountKeyCommitment(accountKey, guard);
  if (!sameBytes(commitment, list.head.accountKeyCommitment)) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The account key does not match the one your device list certifies.'
    );
  }
  const pkcs8 = await unwrapKey(
    accountKey,
    wrapOf({ wraps }, 'encryption-key', 'current'),
    {
      purpose: 'encryption-private-key',
      userId,
      keyId: await encryptionKeyId(list.head.encryptionKey, guard)
    },
    guard
  );
  try {
    if (
      !sameBytes(
        await publicKeyOfPrivateKey(pkcs8, 'ECDH', guard),
        list.head.encryptionKey
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The encryption key does not match the one your device list certifies.'
      );
    }
    const encryptionPrivateKey = await importEncryptionPrivateKey(
      pkcs8,
      false,
      guard
    );
    requireCurrent();
    rememberUnlockedAccount(userId, {
      generation,
      commitment: toHex(commitment),
      accountKey,
      encryptionPrivateKey,
      ...(byCredential ? { byCredential: true as const } : {})
    });
  } finally {
    pkcs8.fill(0);
  }
}

async function unlockThisDevice(
  ctx: E2eeContext,
  generation: number,
  list: VerifiedDeviceList,
  wraps: readonly E2eeWrapRecord[],
  device: StoredDevice,
  status: 'certified' | 'approved',
  requireCurrent: () => void
): Promise<void> {
  requireCurrent();
  const cached = unlockedAccount(ctx.userId);
  if (
    cached?.generation === generation &&
    cached.commitment === toHex(list.head.accountKeyCommitment)
  ) {
    return;
  }
  const certified = status === 'certified';
  const sealed = wrapOf(
    { wraps },
    certified ? 'account-key' : 'account-key-approval',
    device.deviceId
  );
  // The load's guard (the view, the session and the caller's own) reaches
  // the stored recipient, the open and every primitive under them.
  const guarded: E2eeContext = { ...ctx, assertActive: requireCurrent };
  const accountKey = isPqSwitchedAccount(ctx.userId, list)
    ? // After the floor: Seal 2 to a certified PQ device only (ADR-024).
      await withPqRecipient(guarded, async (pqCtx) =>
        (await import('./pqSwitch')).openDeviceAccountKeyPq(
          pqCtx,
          list,
          device,
          sealed,
          certified ? 'device' : 'device-approval'
        )
      )
    : await openSealedKey(
        {
          privateKey: device.unlock.privateKey,
          publicKey: device.unlockPublicKey
        },
        sealed,
        {
          purpose: 'account-key',
          userId: ctx.userId,
          method: certified ? 'device' : 'device-approval',
          unlockId: device.deviceId
        },
        { assertActive: requireCurrent }
      );
  let remembered = false;
  try {
    await rememberAccountKey(
      ctx.userId,
      generation,
      list,
      wraps,
      accountKey,
      requireCurrent
    );
    remembered = true;
  } finally {
    if (!remembered) accountKey.fill(0);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pins `list` and records its floor marker under the account's trust lock
 * (#2660), so the user's reset never runs between its check and its
 * deletion while a list is adopted; `andThen` runs under the same lock.
 * A list verified against a pin (`verifiedAgainst`) or a floor marker
 * (`verifiedMarker`) the user's reset has forgotten since is refused as a
 * fork, so the reset is never undone by a verification that predates it.
 */
async function persistDeviceList(
  ctx: E2eeContext,
  list: VerifiedDeviceList,
  options: PinUpdateOptions & {
    readonly verifiedMarker?: StoredPqFloorMarker | null;
  } = {},
  isCurrent: () => boolean = () => ctx.isCurrent?.() !== false,
  andThen?: () => void
): Promise<void> {
  const { verifiedMarker, ...pinOptions } = options;
  await ctx.store.withTrustLock(ctx.userId, async () => {
    try {
      requireActiveKeyContext(ctx);
      if (verifiedMarker && pqFloorMarkers().load(ctx.userId) === null)
        throw new DeviceListPinConflict('chain');
      await ctx.store.savePin(ctx.userId, list, pinOptions);
      // A switched list's floor moves with its pin, never before.
      recordPqFloorMarker(list);
    } catch (error) {
      if (isCurrent()) clearCachedAccountKeys(ctx.userId);
      throw error;
    }
    andThen?.();
  });
}

/**
 * Fetches the account's key material, verifies the device list against the
 * pin this browser holds, and unlocks this device when it can. A rolled-back
 * or forked list is reported as `fork`, a replaced identity as
 * `identity-changed`, and neither unlocks anything.
 */
export async function loadEncryption(
  ctx: E2eeContext
): Promise<EncryptionState> {
  const readCurrent = captureAccountKeyRead(ctx.userId, ctx.readScope);
  const isCurrent = () => readCurrent() && ctx.isCurrent?.() !== false;
  const requireCurrent = () => {
    ctx.assertActive?.();
    if (!isCurrent())
      throw new EncryptionFlowError(
        'invalid-request',
        'The account session ended. Reopen encryption settings to retry.'
      );
  };
  requireCurrent();
  const response = await ctx.api.account();
  requireCurrent();
  const previous = previousKeySets(response);
  const current = response.current;
  const pin = await ctx.store.loadPin(ctx.userId);
  // What the list is verified against, so a reset since is never undone.
  const marker = pqFloorMarkers().load(ctx.userId);
  requireCurrent();
  if (!current) {
    clearCachedAccountKeys(ctx.userId);
    return pin
      ? {
          kind: 'fork',
          message:
            'The server omitted the device list this browser already trusts. Reload or recover the existing identity.'
        }
      : { kind: 'not-set-up', previous };
  }
  const identityKey = fromBase64Url(current.identityKey);
  const chain = decodeChain(current);
  let list: VerifiedDeviceList;
  let identityChanged = false;
  try {
    list = await verifyAccountList(
      ctx.userId,
      current,
      identityKey,
      chain,
      pin ?? undefined
    );
    if (list.userId !== ctx.userId) {
      throw new EncryptionFlowError(
        'invalid-request',
        'The device list belongs to another account.'
      );
    }
    requireCurrent();
    await persistDeviceList(
      ctx,
      list,
      { verifiedAgainst: pin, verifiedMarker: marker },
      isCurrent
    );
    requireCurrent();
  } catch (error) {
    if (!isCurrent()) throw error;
    if (
      (pin && isE2eeError(error, 'context-mismatch')) ||
      (error instanceof DeviceListPinConflict && error.reason === 'identity')
    ) {
      try {
        list = await verifyAccountList(
          ctx.userId,
          current,
          identityKey,
          chain,
          undefined,
          pin ?? undefined
        );
      } catch (retryError) {
        // A marked account's identity changed without a transition this
        // browser accepts (`checkPqIdentityReplacement`): a downgrade.
        if (!(retryError instanceof PqDowngradeError)) throw retryError;
        clearCachedAccountKeys(ctx.userId);
        return {
          kind: 'fork',
          message:
            'The server showed this device another identity for your account without a post-quantum transition from the one it trusts.'
        };
      }
      identityChanged = true;
    } else if (
      error instanceof PqDowngradeError ||
      (pin && isE2eeError(error, 'chain-broken')) ||
      (error instanceof DeviceListPinConflict && error.reason === 'chain')
    ) {
      clearCachedAccountKeys(ctx.userId);
      return {
        kind: 'fork',
        message:
          'The server showed this device an older or different device list than it has already seen.'
      };
    } else {
      throw error;
    }
  }
  if (list.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The device list belongs to another account.'
    );
  }
  ctx.assertActive?.();
  const device = await ctx.store.loadDevice(ctx.userId);
  requireCurrent();
  const deviceStatus = statusOf(list, device, current.wraps);
  let unlocked = false;
  let unlockError: string | null = null;
  if (
    !identityChanged &&
    device &&
    (deviceStatus === 'certified' || deviceStatus === 'approved')
  ) {
    try {
      await unlockThisDevice(
        ctx,
        current.generation,
        list,
        current.wraps,
        device,
        deviceStatus,
        requireCurrent
      );
      unlocked = true;
    } catch (error) {
      if (!isCurrent()) throw error;
      clearCachedAccountKeys(ctx.userId);
      unlockError = describe(error);
    }
  } else {
    clearCachedAccountKeys(ctx.userId);
  }
  const approvedMetadata = new Map(
    (current.approvedDevices ?? []).map((item) => [item.deviceId, item])
  );
  const approvedDevices = current.wraps
    .filter((wrap) => wrap.purpose === 'account-key-approval')
    .map((wrap) => ({
      deviceId: wrap.targetId,
      label: approvedMetadata.get(wrap.targetId)?.label ?? 'Read-only device',
      approvedAt:
        approvedMetadata.get(wrap.targetId)?.approvedAt ?? current.createdAt
    }));
  const account: AccountView = {
    userId: ctx.userId,
    generation: current.generation,
    createdAt: current.createdAt,
    list,
    persistedPin: identityChanged ? pin : list.pin,
    fingerprint: formatComparisonCode(list.identityKeyHash),
    wraps: current.wraps,
    approvedDevices,
    device,
    deviceStatus,
    unlocked,
    historical:
      unlocked || identityChanged
        ? null
        : historicalAccess(ctx.userId, current.generation),
    unlockError,
    previous,
    lastUsed: response.lastUsed ?? null
  };
  // An unlocked device reports its day, at most once a day (migration
  // 0069), beside the load: it never delays or fails it.
  if (unlocked && device) void reportDeviceUse(ctx, device.deviceId);
  // The Keychain item of a device this one replaced goes once its entry
  // has (#2618), beside the load as well.
  if (deviceStatus === 'certified' && device?.replacedKeychainKeyId)
    void forgetReplacedDeviceKeys(ctx, list).catch(() => undefined);
  return identityChanged
    ? { kind: 'identity-changed', account }
    : { kind: 'ready', account };
}

const DEVICE_USE_PREFIX = realmStorageName('openzcad:e2ee-device-used:v1');
/** Reports in flight, so parallel loads at startup send one. */
const reportingDeviceUse = new Set<string>();

/**
 * Tells the Worker this device was used today (ADR-024 amendment
 * 2026-11-25): once per device per UTC day, stamped in this browser's
 * storage, with the id in the request body rather than in any URL. The
 * Worker writes at most once a day anyway; a failure is retried on a
 * later load.
 */
export async function reportDeviceUse(
  ctx: Pick<E2eeContext, 'api' | 'userId'>,
  deviceId: string
): Promise<void> {
  const send = ctx.api.recordDeviceUse;
  if (!send) return;
  const today = new Date().toISOString().slice(0, 10);
  const key = `${DEVICE_USE_PREFIX}:${ctx.userId}:${deviceId}`;
  try {
    if (globalThis.localStorage?.getItem(key) === today) return;
  } catch {
    // Blocked storage: the Worker's own once-a-day check still holds.
  }
  if (reportingDeviceUse.has(key)) return;
  reportingDeviceUse.add(key);
  try {
    await send.call(ctx.api, deviceId);
    try {
      globalThis.localStorage?.setItem(key, today);
    } catch {
      // As above.
    }
  } catch {
    // Shown days are best effort; the next load tries again.
  } finally {
    reportingDeviceUse.delete(key);
  }
}

/** A recovery secret or a fresh, user-verified passkey ceremony. */
export type UnlockAuthorization = Uint8Array | 'passkey';

/**
 * A certified device of a switched account that has not unlocked by
 * device: pending (`isPqPendingDevice`), or certified with PQ keys this page
 * cannot open (a Keychain record, keys since lost). It unlocks by recovery
 * key or passkey instead, which opens K₂ for this page; only a pending
 * device whose keys this page can hold also upgrades. Reads the verified
 * list only; loads no post-quantum code.
 */
export function needsPqCredentialUnlock(
  account: Pick<AccountView, 'list' | 'device' | 'deviceStatus' | 'unlocked'>
): boolean {
  if (account.unlocked || account.deviceStatus !== 'certified') return false;
  const device = account.device;
  if (!device || !(account.list as { readonly floor?: unknown }).floor)
    return false;
  return account.list.devices.some((d) => d.deviceId === device.deviceId);
}

/**
 * This page holds the account key only because a credential opened it
 * (`needsPqCredentialUnlock`): the device still cannot open it by itself, so
 * its next page load asks for the passkey or recovery key again.
 */
export function unlockedByCredentialOnly(
  account: Pick<AccountView, 'userId' | 'unlocked' | 'deviceStatus'>
): boolean {
  return (
    account.unlocked &&
    account.deviceStatus === 'certified' &&
    unlockedAccount(account.userId)?.byCredential === true
  );
}

/**
 * This device is listed in a switched account's list without post-quantum
 * keys (pending, ADR-024 Offline and un-upgraded devices): K₂ never reaches
 * it by device, so it unlocks by recovery key or passkey, which upgrades it.
 * Reads the verified list only; loads no post-quantum code.
 */
export function isPqPendingDevice(
  account: Pick<AccountView, 'list' | 'device' | 'deviceStatus'>
): boolean {
  const list = account.list as { readonly floor?: unknown };
  if (account.deviceStatus !== 'certified' || !account.device || !list.floor)
    return false;
  const deviceId = account.device.deviceId;
  const listed = account.list.devices.find((d) => d.deviceId === deviceId) as
    { readonly pq?: unknown } | undefined;
  return listed?.pq === null;
}

/**
 * This device is listed, but joined by an approval whose grant it has not
 * verified yet (#2618): the approver's certifying entry and Seal 2 wrap
 * landed, and its grant did not. It stays `pending` and locked until the
 * grant verifies and its contacts head is adopted (`advanceApprovalAsNewDevice`
 * resumes that), or a recovery key or passkey enrolls it instead. Nothing
 * is read meanwhile, contacts included: the first contacts head this
 * device pins must be the approver's, not one the server picks.
 */
export function awaitingApprovalGrant(
  account: Pick<AccountView, 'list' | 'device'>
): boolean {
  const device = account.device;
  return (
    !!device &&
    deviceAwaitsGrant(device) &&
    account.list.devices.some(
      (d) =>
        d.deviceId === device.deviceId &&
        sameBytes(d.signingKey, device.signingPublicKey)
    )
  );
}

/**
 * Where this device of a switched account stands with the post-quantum
 * keys its listed row certifies (`checkCertifiedPqKeys`, #2618): `lost`
 * when this browser no longer holds them (its PQ key store was cleared
 * while its device record stayed), so it can neither open K₂ by itself nor
 * be approved again under its device id: approval would certify other PQ
 * keys under an id the list already binds, and `replaceThisDevice` gives
 * it a new id instead. `restored` when a desktop device's cache was
 * rebuilt from keys the Keychain still holds: a reload opens K₂ by device.
 * Loads the post-quantum code only for a switched account's listed device
 * (certified, or awaiting its approval grant).
 */
export async function checkPqDeviceKeys(
  ctx: E2eeContext,
  account: Pick<AccountView, 'list' | 'device' | 'deviceStatus'>
): Promise<'none' | 'held' | 'restored' | 'lost'> {
  const device = account.device;
  if (
    !device ||
    (account.deviceStatus !== 'certified' && !awaitingApprovalGrant(account)) ||
    !(account.list as { readonly floor?: unknown }).floor
  )
    return 'none';
  const { checkCertifiedPqKeys } = await import('./pqDeviceKeys');
  // The operation's guard reaches every hash and the Keychain's answer,
  // before the desktop cache is rebuilt.
  return checkCertifiedPqKeys(ctx, account.list, device, {
    assertActive: () => requireActiveKeyContext(ctx)
  });
}

/** Whether `checkPqDeviceKeys` finds this device's PQ keys lost. */
export async function pqDeviceKeysLost(
  ctx: E2eeContext,
  account: Pick<AccountView, 'list' | 'device' | 'deviceStatus'>
): Promise<boolean> {
  return (await checkPqDeviceKeys(ctx, account)) === 'lost';
}

/**
 * `ctx` for one credential-authorized key operation: it ends when the view
 * or the cross-tab session does, or when the account is locked meanwhile
 * (`lockAccount` invalidates the read captured here). Every step, and the
 * reload the operation ends with, asserts it, so a lock during a pending
 * write never lets that reload cache the account key again. Whatever the
 * credential: a recovery key carries the same guard as a passkey prompt.
 */
export function operationContext(ctx: E2eeContext): E2eeContext {
  const guard = keyOperationGuard(ctx.userId, ctx.readScope);
  return {
    ...ctx,
    assertActive: () => {
      requireActiveKeyContext(ctx);
      guard();
    }
  };
}

/**
 * Sends one write request of a key operation. The operation's checks
 * (`operationContext`: the view, the cross-tab session and the lock) run
 * synchronously as the request leaves, after every await that preceded it,
 * so a lock during any earlier step starts no write. Every credential-
 * authorized write goes through here.
 */
export function writeRequest<T>(
  ctx: E2eeContext,
  send: () => Promise<T>,
  /** Called once the transport's check passed: the request is leaving. */
  onDispatch?: () => void
): Promise<T> {
  const check = () => requireActiveKeyContext(ctx);
  check();
  // And again where the transport hands the request off, after its own
  // awaits (the desktop bridge loads Tauri and reads the body first).
  return sendingWith(
    onDispatch
      ? () => {
          check();
          onDispatch();
        }
      : check,
    send
  );
}

async function openIdentity(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  exportIdentity = false,
  historicalFallback = false
): Promise<{ identityPrivateKey: CryptoKey; accountKey: Bytes }> {
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  if (authorization !== 'passkey') {
    return openTargetIdentity(
      ctx,
      account,
      recoveryTarget(account.list),
      authorization,
      exportIdentity
    );
  }
  const selected = await (ctx.passkeys ?? browserPasskeys).get();
  try {
    ctx.assertActive?.();
    const target = account.list.unlockTargets.find(
      (item) => item.kind === 'passkey' && item.targetId === selected.targetId
    );
    if (!target) {
      throw new EncryptionFlowError(
        'wrong-passkey',
        'That passkey is not certified for this identity. Use another passkey or your recovery key.'
      );
    }
    let opened: { identityPrivateKey: CryptoKey; accountKey: Bytes };
    try {
      opened = await openTargetIdentity(
        ctx,
        account,
        target,
        selected.secret,
        exportIdentity
      );
    } catch (error) {
      // An un-migrated passkey after the switch: the same ceremony's
      // secret opens K₁ read-only instead (ADR-024 open issue 4), before
      // the finally below zeroes it.
      if (
        !historicalFallback ||
        !(error instanceof Error) ||
        error.name !== 'PqSwitchError' ||
        (error as { code?: unknown }).code !== 'historical-only'
      ) {
        throw error;
      }
      const { openHistoricalAccount } = await import('./pqSwitch');
      ctx.assertActive?.();
      const historical = await openHistoricalAccount(ctx, account, {
        kind: 'passkey',
        targetId: selected.targetId,
        secret: selected.secret
      });
      throw new HistoricalUnlock(historical);
    }
    try {
      ctx.assertActive?.();
      return opened;
    } catch (error) {
      opened.accountKey.fill(0);
      throw error;
    }
  } finally {
    selected.secret.fill(0);
  }
}

/**
 * Opens the identity key with the recovery key or a fresh passkey ceremony
 * for one signature outside the device list (a contacts entry, ADR-024
 * Phase 5), hands it to `sign`, and forgets it. The account key opened
 * alongside is zeroed at once: a contacts entry needs only the identity.
 * `afterIdentityKey` runs once `sign` resolves, so `sign` must include the
 * write the signature is for (the contacts append does).
 */
export async function withIdentityKey<T>(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  sign: (identityPrivateKey: CryptoKey) => Promise<T>
): Promise<T> {
  const scoped = operationContext(ctx);
  requireActiveKeyContext(scoped);
  const { identityPrivateKey, accountKey } = await openIdentity(
    scoped,
    account,
    authorization
  );
  accountKey.fill(0);
  requireActiveKeyContext(scoped);
  const signed = await sign(identityPrivateKey);
  await afterIdentityKey(scoped, account, identityPrivateKey);
  return signed;
}

/**
 * A switched account's identity pair and current account key K₂, opened
 * through a migrated credential: the recovery key, or a fresh passkey
 * ceremony (ADR-024, After the floor). An un-migrated credential is refused
 * (`historical-only`). The caller zeroes `identityPkcs8`,
 * `identity.mlDsaSeed` and `accountKey`.
 */
export interface OpenedHybridIdentity {
  readonly identityPrivateKey: CryptoKey;
  /** The identity's ML-DSA half is always a seed: it opens from a wrap. */
  readonly identity: HybridSigningKey & { readonly mlDsaSeed: Bytes };
  readonly identityPkcs8: Bytes;
  readonly accountKey: Bytes;
}

/**
 * `signer` with `guard` checked too, as each signature starts and between
 * its halves, after any guard the signer already carries.
 */
function withGuard<S extends HybridSigningKey>(
  signer: S,
  guard: () => void
): S {
  const own = signer.assertActive;
  return {
    ...signer,
    assertActive:
      own && own !== guard
        ? () => {
            own();
            guard();
          }
        : guard
  };
}

export async function openHybridIdentity(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization
): Promise<OpenedHybridIdentity> {
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  const { openCredentialPq } = await import('./pqApprovalPage');
  const opened = await openCredentialPq(ctx, account, authorization, {
    historicalFallback: false
  });
  return {
    identityPrivateKey: opened.identityPrivateKey,
    identity: {
      ecdsaPrivateKey: opened.identityPrivateKey,
      mlDsaSeed: opened.identityMlDsaSeed,
      // Every signature with this pair checks the operation, as it starts
      // and between its halves (`signHybrid`).
      assertActive: () => requireActiveKeyContext(ctx)
    },
    identityPkcs8: opened.identityPkcs8,
    accountKey: opened.accountKey
  };
}

/**
 * `withIdentityKey` for a switched account: `sign` gets both identity
 * halves (a hybrid contacts entry, ADR-024 Hybrid signatures) and the
 * operation's context, whose checks its write carries (`writeRequest`).
 * The seed and the account key are zeroed once `sign` settles.
 */
export async function withHybridIdentityKey<T>(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  sign: (identity: HybridSigningKey, operation: E2eeContext) => Promise<T>
): Promise<T> {
  const scoped = operationContext(ctx);
  requireActiveKeyContext(scoped);
  const opened = await openHybridIdentity(scoped, account, authorization);
  try {
    opened.accountKey.fill(0);
    opened.identityPkcs8.fill(0);
    requireActiveKeyContext(scoped);
    const signed = await sign(opened.identity, scoped);
    await afterIdentityKey(scoped, account, opened.identityPrivateKey);
    return signed;
  } finally {
    opened.identity.mlDsaSeed.fill(0);
  }
}

/**
 * Checks the account's existing recovery key by opening its target end to
 * end, the way a recovery unlock does: the target key under the secret,
 * the identity key and the current account key sealed to it, each checked
 * against the verified list (ADR-024, Per-credential migration; open issue
 * 5: the post-quantum switch verifies it before anything else). Nothing it
 * opens is kept. Resolves the recovery target's id; refuses with
 * `wrong-recovery-key`, or `key-mismatch` when what it opens does not match
 * the list.
 */
export async function verifyRecoveryKey(
  ctx: E2eeContext,
  account: AccountView,
  recoverySecret: Uint8Array
): Promise<{ readonly targetId: string }> {
  requireActiveKeyContext(ctx);
  const target = recoveryTarget(account.list);
  if (!target) {
    throw new EncryptionFlowError(
      'wrong-recovery-key',
      'This account has no recovery key.'
    );
  }
  const { accountKey } = await openTargetIdentity(
    ctx,
    account,
    target,
    recoverySecret
  );
  accountKey.fill(0);
  requireActiveKeyContext(ctx);
  return { targetId: target.targetId };
}

/** Opens identity material for one operation; the target wrap binds its hash. */
async function openTargetIdentity(
  ctx: E2eeContext,
  account: AccountView,
  target: UnlockTarget,
  secret: Uint8Array,
  exportIdentity = false
): Promise<{ identityPrivateKey: CryptoKey; accountKey: Bytes }> {
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  const { list } = account;
  if (isPqSwitchedAccount(ctx.userId, list)) {
    // After the floor a migrated credential opens version 2 and Seal 2
    // only; an un-migrated one is refused (`historical-only`).
    const { openTargetIdentityPq } = await import('./pqSwitch');
    const opened = await openTargetIdentityPq(
      ctx,
      account,
      target,
      secret,
      exportIdentity
    );
    opened.identityPkcs8.fill(0);
    opened.identityMlDsaSeed.fill(0);
    return {
      identityPrivateKey: opened.identityPrivateKey,
      accountKey: opened.accountKey
    };
  }
  let targetPkcs8: Bytes;
  try {
    targetPkcs8 = await unwrapKey(
      secret,
      wrapOf(account, 'unlock-target-key', target.targetId),
      {
        purpose: 'unlock-target-key',
        userId: ctx.userId,
        method: targetMethod(target),
        unlockId: target.targetId,
        identityKeyHash: toHex(list.identityKeyHash)
      }
    );
  } catch (error) {
    if (isE2eeError(error, 'authentication-failed')) {
      throw new EncryptionFlowError(
        target.kind === 'passkey' ? 'wrong-passkey' : 'wrong-recovery-key',
        target.kind === 'passkey'
          ? 'That passkey does not open these keys.'
          : 'That recovery key does not open these keys.'
      );
    }
    throw error;
  }
  try {
    if (
      !sameBytes(
        await publicKeyOfPrivateKey(targetPkcs8, 'ECDH'),
        target.publicKey
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The unlock target does not match the device list.'
      );
    }
    const recipient = {
      privateKey: await importEncryptionPrivateKey(targetPkcs8, false),
      publicKey: target.publicKey
    };
    const identityPkcs8 = await openSealedKey(
      recipient,
      wrapOf(account, 'identity-key', target.targetId),
      {
        purpose: 'identity-key',
        userId: ctx.userId,
        method: targetMethod(target),
        unlockId: target.targetId
      }
    );
    try {
      if (
        !sameBytes(
          await publicKeyOfPrivateKey(identityPkcs8, 'ECDSA'),
          list.identityKey
        )
      ) {
        throw new EncryptionFlowError(
          'key-mismatch',
          'The identity key does not match the device list.'
        );
      }
      const identityPrivateKey = await importSigningPrivateKey(
        identityPkcs8,
        exportIdentity
      );
      const accountKey = await openSealedKey(
        recipient,
        wrapOf(account, 'account-key', target.targetId),
        {
          purpose: 'account-key',
          userId: ctx.userId,
          method: targetMethod(target),
          unlockId: target.targetId
        }
      );
      if (
        !sameBytes(
          await accountKeyCommitment(accountKey),
          list.head.accountKeyCommitment
        )
      ) {
        accountKey.fill(0);
        throw new EncryptionFlowError(
          'key-mismatch',
          'The account key does not match the one your device list certifies.'
        );
      }
      return { identityPrivateKey, accountKey };
    } finally {
      identityPkcs8.fill(0);
    }
  } finally {
    targetPkcs8.fill(0);
  }
}

/**
 * Accepts the device list a write returned, never on the server's word: it
 * must be under the identity this browser expects, contain the pin the
 * write was built on (so it cannot be an older prefix), and hold the exact
 * entry this browser just signed. Only then does the pin move.
 */
async function acceptWrite(
  ctx: E2eeContext,
  response: E2eeAccountResponse,
  expected: {
    readonly identityKey: Uint8Array;
    /** The verified head the write extended; absent for a new identity. */
    readonly pin?: DeviceListPin;
    /** Snapshot bound to an explicitly authorized identity change. */
    readonly replaceIdentityFrom?: DeviceListPin | null;
    /** The canonical entry bytes this browser signed and sent. */
    readonly written: Uint8Array;
  }
): Promise<VerifiedDeviceList> {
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
  const list = await verifyAccountList(
    ctx.userId,
    current,
    expected.identityKey,
    decodeChain(current),
    expected.pin
  );
  const writtenHash = await deviceListEntryHash(expected.written);
  if (!list.entries.some((entry) => sameBytes(entry.hash, writtenHash))) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the device-list entry just written.'
    );
  }
  // The write is committed: its pin moves whatever happens to the key
  // session meanwhile (a removal's follow-up depends on it).
  await persistDeviceList(committedWriteContext(ctx), list, {
    replaceIdentityFrom: expected.replaceIdentityFrom,
    verifiedAgainst: expected.pin
  });
  return list;
}

/**
 * `ctx` for the bookkeeping of a write the Worker already committed: without
 * the operation's lock and view checks (`operationContext`), which end what
 * needs the account key, not what records a write that landed. A signed-out
 * account (`isCurrent`) still stops it.
 */
function committedWriteContext(ctx: E2eeContext): E2eeContext {
  const { assertActive: _ended, ...committed } = ctx;
  return committed;
}

// --- Setup, enrolment, removal and replacement ----------------------------

function requireActiveKeyContext(ctx: E2eeContext): void {
  ctx.assertActive?.();
  if (ctx.isCurrent && !ctx.isCurrent())
    throw new EncryptionFlowError(
      'invalid-request',
      'The account session ended.'
    );
}

/**
 * The identities a caller's setups sent, kept across its retries. A setup
 * whose answer is lost may still have committed, so a later read-back
 * recognises any of them as this caller's own (L11 slice 5 review).
 */
export interface SetupAttempts {
  readonly sent: {
    readonly identityKey: Uint8Array;
    readonly entry: Uint8Array;
  }[];
  /**
   * What the last call proved about these writes, if anything: the server
   * took one (`committed`, set before any follow-up that may still fail),
   * or a read-back found none of them (`not-committed`). An outright
   * refusal or a failed read-back proves nothing and leaves it unset.
   */
  proved?: 'committed' | 'not-committed';
}

export const SETUP_OUTCOME_UNKNOWN =
  'Couldn’t tell whether encryption was turned on: the server didn’t answer. Check your connection and try again. Your recovery key stays the same.';

/**
 * First setup: a new identity, recovery target, account key and encryption
 * key, with this device certified in a fresh device list. The recovery key
 * must have been shown to the user and confirmed before this is called.
 *
 * A failure that may hide a commit (no answer, a server error, or "already
 * set up") reads the account back. An identity listed in `attempts` is
 * this caller's: its write is accepted as if the answer had arrived. No
 * identity, or another one, rethrows the failure. A read-back that fails
 * throws `setup-unknown`.
 */
export async function setUpEncryption(
  ctx: E2eeContext,
  options: {
    recoverySecret: Uint8Array;
    label: string;
    attempts?: SetupAttempts;
  }
): Promise<EncryptionState> {
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    return setUpEncryptionLocked(ctx, options);
  });
}

/** Refusals that prove the server wrote nothing. */
function refusedOutright(error: unknown): boolean {
  return (
    error instanceof E2eeApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.code !== 'E2EE_ALREADY_SET_UP'
  );
}

async function setUpEncryptionLocked(
  ctx: E2eeContext,
  options: {
    recoverySecret: Uint8Array;
    label: string;
    attempts?: SetupAttempts;
  }
): Promise<EncryptionState> {
  const attempts = options.attempts ?? { sent: [] };
  attempts.proved = undefined;
  const persistedPin = await ctx.store.loadPin(ctx.userId);
  if (persistedPin && attempts.sent.length === 0) {
    lockAccount(ctx.userId);
    throw new EncryptionFlowError(
      'invalid-request',
      'This browser already trusts an encryption identity. Recover it instead of setting up a replacement.'
    );
  }
  // An earlier attempt was accepted here before its follow-up failed.
  if (persistedPin) return adoptSetUpAttempt(ctx, attempts, null);
  const device = await withNewDevice(
    ctx,
    options.label,
    () => requireActiveKeyContext(ctx),
    (candidate) => ctx.store.getOrCreateDevice(candidate)
  );
  const created = await newIdentity(
    ctx,
    options.recoverySecret,
    [listed(device, now(ctx))],
    null,
    null
  );
  // Keys first: a setup that reaches the server without them still opens
  // with the recovery key, while the reverse would strand this device.
  requireActiveKeyContext(ctx);
  attempts.sent.push({
    identityKey: created.identityKey,
    entry: created.signed.entry
  });
  let response: E2eeAccountResponse;
  try {
    response = await writeRequest(ctx, () =>
      ctx.api.setup({
        identityKey: b64(created.identityKey),
        entry: b64(created.signed.entry),
        signature: b64(created.signed.signature),
        wraps: created.wraps
      })
    );
  } catch (error) {
    if (refusedOutright(error)) throw error;
    return adoptSetUpAttempt(
      ctx,
      attempts,
      error instanceof Error
        ? error
        : new EncryptionFlowError(
            'invalid-request',
            'Encryption could not be set up.'
          )
    );
  }
  // The keys exist now, whatever the follow-up below does.
  attempts.proved = 'committed';
  const list = await acceptWrite(ctx, response, {
    identityKey: created.identityKey,
    replaceIdentityFrom: persistedPin,
    written: created.signed.entry
  });
  await pinEmptyContacts(ctx, list);
  return loadEncryption(ctx);
}

/**
 * Reads the account back after a setup whose outcome is unknown, and
 * accepts the write if the identity there is one this caller sent.
 */
async function adoptSetUpAttempt(
  ctx: E2eeContext,
  attempts: SetupAttempts,
  cause: Error | null
): Promise<EncryptionState> {
  requireActiveKeyContext(ctx);
  let current: E2eeAccountResponse;
  try {
    current = await ctx.api.account();
  } catch {
    throw new EncryptionFlowError('setup-unknown', SETUP_OUTCOME_UNKNOWN);
  }
  requireActiveKeyContext(ctx);
  const identity = current.current
    ? fromBase64Url(current.current.identityKey)
    : null;
  const ours = identity
    ? attempts.sent.find((sent) => sameBytes(sent.identityKey, identity))
    : undefined;
  if (!ours) {
    attempts.proved = 'not-committed';
    if (cause !== null) throw cause;
    lockAccount(ctx.userId);
    throw new EncryptionFlowError(
      'invalid-request',
      'This browser already trusts an encryption identity. Recover it instead of setting up a replacement.'
    );
  }
  attempts.proved = 'committed';
  const pin = await ctx.store.loadPin(ctx.userId);
  const list = await acceptWrite(ctx, current, {
    identityKey: ours.identityKey,
    ...(pin ? { pin } : { replaceIdentityFrom: null }),
    written: ours.entry
  });
  await pinEmptyContacts(ctx, list);
  return loadEncryption(ctx);
}

/**
 * Certifies this device with the recovery key: a new device, a device
 * approved read-only, or one whose identity was replaced elsewhere.
 */
export function enrollWithRecoveryKey(
  ctx: E2eeContext,
  account: AccountView,
  recoverySecret: Uint8Array,
  label: string
): Promise<EncryptionState> {
  return enrollWithUnlockMethod(ctx, account, recoverySecret, label);
}

/** Certifies this browser with a passkey; identity material is never cached. */
export function enrollWithPasskey(
  ctx: E2eeContext,
  account: AccountView,
  label: string
): Promise<EncryptionState> {
  return enrollWithUnlockMethod(ctx, account, 'passkey', label);
}

/**
 * Enrolls a discoverable PRF passkey, authorized by the recovery key or by
 * a passkey already certified for this identity (one ceremony to open the
 * identity, a second to create the new credential).
 */
export async function addPasskey(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization
): Promise<EncryptionState> {
  ctx = operationContext(ctx);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    return addPasskeyLocked(ctx, account, authorization);
  });
}

async function addPasskeyLocked(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization
): Promise<EncryptionState> {
  if (isPqSwitchedAccount(ctx.userId, account.list)) {
    // After the floor: an ML-KEM target key and Seal 2 records only.
    const { addPasskeyPq } = await import('./pqPostFloor');
    return addPasskeyPq(ctx, account, authorization);
  }
  const opened = await openIdentity(ctx, account, authorization, true);
  let secret: Bytes | undefined;
  let targetPkcs8: Bytes | undefined;
  let identityPkcs8: Bytes | undefined;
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
    const target = await generateEncryptionKeyPair(true);
    const publicKey = await exportPublicKey(target.publicKey);
    const targetId = selected.targetId;
    const entry = nextDeviceListEntry(account.list, {
      issuedAt: now(ctx),
      addUnlockTargets: [
        { kind: 'passkey', targetId, publicKey, addedAt: now(ctx) }
      ]
    });
    targetPkcs8 = await exportPrivateKey(target.privateKey);
    identityPkcs8 = await exportPrivateKey(opened.identityPrivateKey);
    const wraps: E2eeWrapInput[] = [
      {
        purpose: 'unlock-target-key',
        targetId,
        wrapped: b64(
          await wrapKey(secret, targetPkcs8, {
            purpose: 'unlock-target-key',
            userId: ctx.userId,
            method: 'passkey-prf',
            unlockId: targetId,
            identityKeyHash: toHex(account.list.identityKeyHash)
          })
        )
      },
      {
        purpose: 'identity-key',
        targetId,
        wrapped: b64(
          await sealKey(publicKey, identityPkcs8, {
            purpose: 'identity-key',
            userId: ctx.userId,
            method: 'passkey-prf',
            unlockId: targetId
          })
        )
      },
      {
        purpose: 'account-key',
        targetId,
        wrapped: b64(
          await sealKey(publicKey, opened.accountKey, {
            purpose: 'account-key',
            userId: ctx.userId,
            method: 'passkey-prf',
            unlockId: targetId
          })
        )
      }
    ];
    const signed = await signClassicalDeviceListEntry(
      opened.identityPrivateKey,
      entry
    );
    const response = await writeRequest(ctx, () =>
      ctx.api.appendDeviceList({
        generation: account.generation,
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps
      })
    );
    await acceptWrite(ctx, response, {
      identityKey: account.list.identityKey,
      pin: account.list.pin,
      written: signed.entry
    });
    const next = await loadEncryption(ctx);
    await afterIdentityKey(ctx, next, opened.identityPrivateKey);
    return next;
  } catch (error) {
    throw enrollment
      ? failedPasskeyEnrollment(error, enrollment.label, enrollment.targetId)
      : error;
  } finally {
    opened.accountKey.fill(0);
    secret?.fill(0);
    targetPkcs8?.fill(0);
    identityPkcs8?.fill(0);
  }
}

async function enrollWithUnlockMethod(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  label: string
): Promise<EncryptionState> {
  ctx = operationContext(ctx);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    return enrollWithUnlockMethodLocked(ctx, account, authorization, label);
  });
}

async function enrollWithUnlockMethodLocked(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  label: string
): Promise<EncryptionState> {
  // After the floor a new device is certified with its own PQ keys
  // (ADR-024, After the floor); a pending one upgrades in place below.
  const switchedAccount = isPqSwitchedAccount(ctx.userId, account.list);
  if (
    account.deviceStatus === 'certified' &&
    account.persistedPin &&
    sameBytes(
      account.persistedPin.identityKeyHash,
      account.list.identityKeyHash
    )
  ) {
    if (needsPqCredentialUnlock(account)) {
      // After the switch this device cannot open K₂ by device: the
      // credential opens it for this page, and a pending device whose keys
      // this page can hold also upgrades in place. An un-migrated passkey
      // opens the read-only K₁ view (ADR-024, Offline and un-upgraded
      // devices).
      const { unlockSwitchedDevice } = await import('./pqPendingDevice');
      try {
        return await unlockSwitchedDevice(
          ctx,
          account,
          authorization,
          (accountKey) =>
            rememberAccountKey(
              ctx.userId,
              account.generation,
              account.list,
              account.wraps,
              accountKey,
              () => requireActiveKeyContext(ctx),
              true
            )
        );
      } catch (error) {
        if (error instanceof HistoricalUnlock) return loadEncryption(ctx);
        throw error;
      }
    }
    return loadEncryption(ctx);
  }
  let opened: { identityPrivateKey: CryptoKey; accountKey: Bytes };
  // After the floor both identity halves: this device is certified with its
  // own PQ keys in a hybrid entry (`certifyOwnDevicePq`).
  let pq: { identityPkcs8: Bytes; mlDsaSeed: Bytes } | undefined;
  try {
    if (switchedAccount) {
      if (account.userId !== ctx.userId) {
        throw new EncryptionFlowError(
          'invalid-request',
          'These keys belong to another account.'
        );
      }
      const { openCredentialPq } = await import('./pqApprovalPage');
      const credential = await openCredentialPq(ctx, account, authorization, {
        historicalFallback: true
      });
      opened = credential;
      pq = {
        identityPkcs8: credential.identityPkcs8,
        mlDsaSeed: credential.identityMlDsaSeed
      };
    } else {
      opened = await openIdentity(ctx, account, authorization, false, true);
    }
  } catch (error) {
    // An un-migrated passkey after the post-quantum switch enrolls nothing:
    // it unlocked K₁ read-only, and the reloaded view says so.
    if (error instanceof HistoricalUnlock) return loadEncryption(ctx);
    throw error;
  }
  const { identityPrivateKey, accountKey } = opened;
  const certifyPq = async (device: StoredDevice) => {
    const { certifyOwnDevicePq } = await import('./pqPostFloor');
    return certifyOwnDevicePq(
      ctx,
      account,
      device,
      {
        identityPrivateKey,
        identity: {
          ecdsaPrivateKey: identityPrivateKey,
          mlDsaSeed: pq!.mlDsaSeed
        },
        accountKey
      },
      // Only once this credential's own certification committed (#2618).
      () => endEnrollmentByCredential(ctx, device)
    );
  };
  // Listed by an approval whose grant never arrived (#2618): the credential
  // enrolls it instead, as it would a fresh browser, with no new entry.
  const awaitedGrant = awaitingApprovalGrant(account);
  try {
    if (account.deviceStatus === 'certified' || awaitedGrant) {
      try {
        // A replacement may have reached the server while its local pin CAS
        // lost a race. The saved recovery key can explicitly trust that new
        // identity without trying to certify this already-listed device again.
        await persistDeviceList(ctx, account.list, {
          replaceIdentityFrom: account.persistedPin
        });
        if (awaitedGrant && account.device)
          await endEnrollmentByCredential(ctx, account.device);
        const next = await loadEncryption(ctx);
        await afterIdentityKey(ctx, next, identityPrivateKey);
        return next;
      } finally {
        accountKey.fill(0);
      }
    }
    let stored = await ctx.store.loadDevice(ctx.userId);
    requireActiveKeyContext(ctx);
    if (stored?.approval) {
      await confirmApprovalCancellation(ctx.api, stored.approval.id, () =>
        requireActiveKeyContext(ctx)
      );
      await ctx.store.clearApprovalIfCurrent(ctx.userId, stored.approval.id);
      stored = await ctx.store.loadDevice(ctx.userId);
    }
    // A device still waiting for a grant keeps its mark until the entry
    // this credential writes commits (#2618): if that append loses to an
    // approver's certification of the same device, the grant is still the
    // only way in, or this credential again from a fresh view.
    let device = stored;
    if (
      stored &&
      account.deviceStatus === 'removed' &&
      account.device?.deviceId === stored.deviceId
    ) {
      device = await withNewDevice(
        ctx,
        label,
        () => requireActiveKeyContext(ctx),
        async (candidate) =>
          (await ctx.store.replaceDeviceIfCurrent(stored, candidate))
            ? candidate
            : null
      );
      if (!device)
        throw new EncryptionFlowError(
          'invalid-request',
          'The device changed in another tab. Refresh and try again.'
        );
    } else if (!device) {
      device = await withNewDevice(
        ctx,
        label,
        () => requireActiveKeyContext(ctx),
        (candidate) => ctx.store.getOrCreateDevice(candidate)
      );
    }
    if (pq) return await certifyPq(device);
    const entry = nextDeviceListEntry(account.list, {
      issuedAt: now(ctx),
      addDevices: [listed(device, now(ctx))]
    });
    const signed = await signClassicalDeviceListEntry(
      identityPrivateKey,
      entry
    );
    const wraps: E2eeWrapInput[] = [
      {
        purpose: 'account-key',
        targetId: device.deviceId,
        wrapped: b64(
          await sealKey(device.unlockPublicKey, accountKey, {
            purpose: 'account-key',
            userId: ctx.userId,
            method: 'device',
            unlockId: device.deviceId
          })
        )
      }
    ];
    accountKey.fill(0);
    const response = await writeRequest(ctx, () =>
      ctx.api.appendDeviceList({
        generation: account.generation,
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps
      })
    );
    await acceptWrite(ctx, response, {
      identityKey: account.list.identityKey,
      pin: account.list.pin,
      replaceIdentityFrom: account.persistedPin,
      written: signed.entry
    });
    // This credential's own entry lists the device: it is enrolled.
    await endEnrollmentByCredential(ctx, device);
    // This device is in the list now, so a renewal names it too.
    const next = await loadEncryption(ctx);
    await afterIdentityKey(ctx, next, identityPrivateKey);
    return next;
  } finally {
    accountKey.fill(0);
    pq?.identityPkcs8.fill(0);
    pq?.mlDsaSeed.fill(0);
  }
}

/**
 * Removes another device: revokes it in a new identity-signed entry and
 * rotates the account key and encryption key in the same entry, sealing the
 * new account key to every surviving device and unlock target taken from
 * that verified list, never to a key the server offers. The removed device
 * keeps no wrap. A recovery key or passkey opens the identity key to sign
 * the entry. The replaced account key is wrapped under the new one (the
 * account-key history), and when this device is certified the revocation
 * names it as the removed device's replacement.
 *
 * Encrypted projects (ADR-024 Phase 4, slice 4-10): a `participant`
 * (`deviceRemoval.ts`) first refuses a removal it could not finish, then,
 * with the identity key this removal opened, signs each project's
 * revocation cutoff, which the revoking entry's append carries, and
 * rotates every project past the removal.
 */
export function removeDevice(
  ctx: E2eeContext,
  account: AccountView,
  deviceId: string,
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  return rotateAccountKeys(
    operationContext(ctx),
    account,
    [deviceId],
    'device',
    authorization,
    participant
  );
}

/**
 * Removes several devices at once (Settings › Encryption's clean-up of
 * devices unused for 30 days): one device-list entry revokes them all,
 * with one rotation of the account and encryption keys and one passkey
 * touch or recovery key, instead of one of each per device. The new
 * account key is wrapped only to the devices and unlock targets the entry
 * keeps, every revocation names this device as the replacement, and the
 * encrypted projects' cutoffs and rotations follow the one entry, as for a
 * single removal. Refuses an empty set, a repeated id, an id the list does
 * not name, and this device.
 */
export function removeDevices(
  ctx: E2eeContext,
  account: AccountView,
  deviceIds: readonly string[],
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  return rotateAccountKeys(
    operationContext(ctx),
    account,
    deviceIds,
    'device',
    authorization,
    participant
  );
}

export function removePasskey(
  ctx: E2eeContext,
  account: AccountView,
  targetId: string,
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  return rotateAccountKeys(
    operationContext(ctx),
    account,
    [targetId],
    'passkey',
    authorization,
    participant
  );
}

/** Rotate even when the server omits every read-only approval wrap. */
export function revokeReadOnlyDevices(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  return rotateAccountKeys(
    operationContext(ctx),
    account,
    [], // Aggregate rotation does not remove a certified id.
    'read-only',
    authorization,
    participant
  );
}

/** A removal's signed device-list entry, before and after it is appended. */
export interface SignedRemovalStep {
  readonly kind: 'device' | 'passkey' | 'read-only';
  readonly identityPrivateKey: CryptoKey;
  /**
   * After the floor: the identity's ML-DSA seed, so cutoffs are hybrid
   * signed (ADR-024, Hybrid signatures). Valid only during the step.
   */
  readonly identityMlDsaSeed?: Uint8Array;
  readonly userId: string;
  readonly generation: number;
  readonly written: { readonly sequence: number; readonly hash: Bytes };
  /** The device list the write returned, once accepted (`written` only). */
  readonly list?: VerifiedDeviceList;
  /**
   * The removal's lock guard, checked after every await and immediately
   * before each signature in `cutoffsFor` and `written`.
   */
  readonly assertActive: () => void;
}

/**
 * What a removal asks of encrypted projects (`removalParticipant` in
 * `deviceRemoval.ts`, loaded lazily by the caller): `prepare` runs before
 * the identity key is opened and may refuse; `complete` runs once the new
 * device list is accepted, with the identity key still open, and reports
 * rather than throws.
 */
export interface RemovalParticipantStep {
  prepare(account: AccountView): Promise<void>;
  /**
   * Right before the new device list is written: the signed cutoff
   * statement of the entry about to be appended, which the append carries
   * so the Worker stores the revocation and its statement together.
   * Undefined when there is none to sign. Never throws.
   */
  cutoffsFor?(
    step: SignedRemovalStep
  ): Promise<E2eeSignedStatementRecord | undefined>;
  /**
   * Right after the new device list is written, before the account is
   * read again: signs and keeps what can be signed without a request, so
   * a failed reload loses nothing. Never throws.
   */
  written?(step: SignedRemovalStep): Promise<void>;
  complete(step: {
    readonly kind: 'device' | 'passkey' | 'read-only';
    readonly identityPrivateKey: CryptoKey;
    /** As for `SignedRemovalStep`. */
    readonly identityMlDsaSeed?: Uint8Array;
    readonly account: AccountView;
    /** The device-list entry this removal signed and appended. */
    readonly written: { readonly sequence: number; readonly hash: Bytes };
    /**
     * The removal's lock guard, for the follow-up to check immediately
     * before each signature, key use and upload.
     */
    readonly assertActive?: () => void;
  }): Promise<unknown>;
}

async function rotateAccountKeys(
  ctx: E2eeContext,
  account: AccountView,
  ids: readonly string[],
  kind: 'device' | 'passkey' | 'read-only',
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  // The account's records as they are under the key this replaces, so this
  // page carries over what the account holds (#2618). Best effort, bounded.
  await beforeAccountKeyRotation(ctx.userId);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    return rotateAccountKeysLocked(
      ctx,
      account,
      ids,
      kind,
      authorization,
      participant
    );
  });
}

async function rotateAccountKeysLocked(
  ctx: E2eeContext,
  account: AccountView,
  ids: readonly string[],
  kind: 'device' | 'passkey' | 'read-only',
  authorization: UnlockAuthorization,
  participant?: RemovalParticipantStep
): Promise<EncryptionState> {
  if (kind === 'device' && ids.some((id) => id === account.device?.deviceId)) {
    throw new EncryptionFlowError(
      'invalid-request',
      'Remove this device by signing out and removing its keys.'
    );
  }
  if (
    kind !== 'read-only' &&
    (ids.length === 0 || new Set(ids).size !== ids.length)
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'Name each device or passkey to remove once.'
    );
  }
  if (
    kind === 'device' &&
    ids.some((id) => !account.list.devices.some((d) => d.deviceId === id))
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'That device is not on your device list.'
    );
  }
  if (isPqSwitchedAccount(ctx.userId, account.list)) {
    // After the floor: a hybrid entry, the new key by Seal 2 only.
    const { rotateAccountKeysPq } = await import('./pqPostFloor');
    return rotateAccountKeysPq(
      ctx,
      account,
      ids,
      kind,
      authorization,
      participant
    );
  }
  await participant?.prepare(account);
  requireActiveKeyContext(ctx);
  const { identityPrivateKey, accountKey: oldAccountKey } = await openIdentity(
    ctx,
    account,
    authorization
  );
  const accountKey = generateSymmetricKey();
  try {
    if (
      kind === 'passkey' &&
      !ids.every((id) =>
        account.list.unlockTargets.some(
          (t) => t.kind === 'passkey' && t.targetId === id
        )
      )
    ) {
      throw new EncryptionFlowError(
        'invalid-request',
        'That passkey is not certified.'
      );
    }
    // This certified device stays in the list and takes over from the
    // removed one: where that device was a project's only leaf of this
    // user, the replacement may rejoin (the MLS last-leaf exception).
    const replacement =
      kind === 'device' &&
      account.deviceStatus === 'certified' &&
      account.device &&
      account.list.devices.some((d) => d.deviceId === account.device!.deviceId)
        ? account.device.deviceId
        : undefined;
    const encryption = await generateEncryptionKeyPair(true);
    const entry = nextDeviceListEntry(account.list, {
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
    const signed = await signClassicalDeviceListEntry(
      identityPrivateKey,
      entry
    );
    const wraps = await accountWraps(ctx.userId, accountKey, encryption, entry);
    const history = await historyWrap(
      ctx.userId,
      {
        generation: account.generation,
        keySequence: accountKeySequence(account.list)
      },
      oldAccountKey,
      accountKey
    );
    oldAccountKey.fill(0);
    accountKey.fill(0);
    // Known before the append: the cutoffs name this entry, and the Worker
    // stores a device revocation only together with them.
    const written = {
      sequence: entry.sequence,
      hash: await deviceListEntryHash(signed.entry)
    };
    const step: SignedRemovalStep = {
      kind,
      identityPrivateKey,
      userId: ctx.userId,
      generation: account.generation,
      written,
      assertActive: () => requireActiveKeyContext(ctx)
    };
    const append = async () => {
      const cutoffs =
        kind === 'device'
          ? await participant?.cutoffsFor?.(step).catch(() => undefined)
          : undefined;
      return writeRequest(ctx, () =>
        ctx.api.appendDeviceList({
          generation: account.generation,
          entry: b64(signed.entry),
          signature: b64(signed.signature),
          wraps,
          history,
          ...(cutoffs ? { cutoffs } : {})
        })
      );
    };
    const response = await append().catch((error: unknown) => {
      // A project was created, shared or committed to between the listing
      // and the append, and nothing was written: sign once more.
      if (
        (error as { code?: string } | null)?.code ===
          'E2EE_CUTOFFS_INCOMPLETE' &&
        participant?.cutoffsFor
      ) {
        return append();
      }
      throw error;
    });
    const accepted = await acceptWrite(ctx, response, {
      identityKey: account.list.identityKey,
      pin: account.list.pin,
      written: signed.entry
    });
    // Signed and kept before anything that can end at a lock, as the
    // committed write's bookkeeping: with the account key gone, the next
    // removal or page open stores what was kept (`storePendingCutoffs`,
    // `storePendingShareDelegation`), and the next writer rotates.
    await participant
      ?.written?.({ ...step, list: accepted })
      .catch(() => undefined);
    const state = await loadEncryption(ctx);
    if (participant && state.kind === 'ready' && state.account.unlocked) {
      await participant.complete({
        kind,
        identityPrivateKey,
        account: state.account,
        // Not the reloaded head: another device may have appended since.
        written,
        assertActive: () => requireActiveKeyContext(ctx)
      });
    }
    // After the removal: what follows signs for the surviving list only.
    await afterIdentityKey(ctx, state, identityPrivateKey);
    return state;
  } finally {
    oldAccountKey.fill(0);
    accountKey.fill(0);
  }
}

/**
 * This certified device's current account key, from the page's unlocked
 * copy or its own account-key wrap, checked against the commitment the
 * identity certified. The caller zeroes it.
 */
async function openDeviceAccountKey(
  ctx: E2eeContext,
  account: AccountView,
  device: StoredDevice
): Promise<Bytes> {
  const commitment = toHex(account.list.head.accountKeyCommitment);
  const cached = unlockedAccount(ctx.userId);
  if (
    cached?.generation === account.generation &&
    cached.commitment === commitment
  ) {
    return new Uint8Array(cached.accountKey);
  }
  const accountKey = await openSealedKey(
    { privateKey: device.unlock.privateKey, publicKey: device.unlockPublicKey },
    wrapOf(account, 'account-key', device.deviceId),
    {
      purpose: 'account-key',
      userId: ctx.userId,
      method: 'device',
      unlockId: device.deviceId
    }
  );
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
 * Signs one solo group reset (decision D9) with the identity key, opened by
 * the recovery key or a passkey for this signature alone and then dropped.
 * The caller (`resetProjectGroup`) has checked the group and the owner's
 * plain-words confirmation; this only binds the reset to the current
 * device-list head the account view verified.
 */
export async function signGroupResetWithIdentity(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  reset: GroupReset
): Promise<SignedStatement> {
  const opContext = operationContext(ctx);
  return opContext.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(opContext);
    const { identityPrivateKey, accountKey } = await openIdentity(
      opContext,
      account,
      authorization
    );
    accountKey.fill(0);
    requireActiveKeyContext(opContext);
    // No `afterIdentityKey`: the reset is written only after this returns,
    // and the Worker may still refuse it.
    return signGroupReset(identityPrivateKey, {
      ...reset,
      generation: account.generation
    });
  });
}

/**
 * Replaces the recovery key, which always replaces the identity key: a new
 * identity with a fresh device list holding only this device and the new
 * recovery key, a new account key and encryption key, and a transition
 * statement signed by the old identity (when the old recovery key is given)
 * or by this device's certified key. Every other device must be approved
 * again, and contacts must verify the new fingerprint. The replaced
 * identity's account key is wrapped under the new one (the account-key
 * history), so keys wrapped under it stay reachable.
 *
 * Holds the same device lock as the other rotations, so it never races a
 * removal or another replacement from this browser. It runs no
 * `afterIdentityKey`: the old identity's share delegation retires with it.
 */
export async function replaceRecoveryKey(
  ctx: E2eeContext,
  account: AccountView,
  newRecoverySecret: Uint8Array,
  oldRecoverySecret: Uint8Array | null
): Promise<EncryptionState> {
  // After the floor, one key operation from the start: captured before the
  // wait for the device lock, so a lock during that wait stops it too.
  const operation = operationContext(ctx);
  // As for `rotateAccountKeys`: the records under the key this replaces.
  await beforeAccountKeyRotation(ctx.userId);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    return replaceRecoveryKeyLocked(
      ctx,
      operation,
      account,
      newRecoverySecret,
      oldRecoverySecret
    );
  });
}

async function replaceRecoveryKeyLocked(
  ctx: E2eeContext,
  operation: E2eeContext,
  account: AccountView,
  newRecoverySecret: Uint8Array,
  oldRecoverySecret: Uint8Array | null
): Promise<EncryptionState> {
  const device = account.device;
  if (!device || account.deviceStatus !== 'certified') {
    throw new EncryptionFlowError(
      'not-certified',
      'Only a certified device can replace the recovery key.'
    );
  }
  if (isPqSwitchedAccount(ctx.userId, account.list)) {
    // A switched account's new identity starts at its own PQ floor, with a
    // hybrid transition (ADR-024, Anti-downgrade).
    const { replaceRecoveryKeyPq } = await import('./pqPostFloor');
    return replaceRecoveryKeyPq(
      ctx,
      operation,
      account,
      newRecoverySecret,
      oldRecoverySecret
    );
  }
  let signer: {
    key: SigningPrivateKey;
    raw: Uint8Array;
    kind: 'identity' | 'device';
  };
  let oldAccountKey: Bytes;
  if (oldRecoverySecret) {
    const opened = await openIdentity(ctx, account, oldRecoverySecret);
    oldAccountKey = opened.accountKey;
    signer = {
      key: opened.identityPrivateKey,
      raw: account.list.identityKey,
      kind: 'identity'
    };
  } else {
    oldAccountKey = await openDeviceAccountKey(ctx, account, device);
    signer = {
      key: device.signing.privateKey,
      raw: device.signingPublicKey,
      kind: 'device'
    };
  }
  let created: Awaited<ReturnType<typeof newIdentity>>;
  try {
    created = await newIdentity(
      ctx,
      newRecoverySecret,
      [listed(device, now(ctx))],
      account.list.identityKeyHash,
      {
        id: {
          generation: account.generation,
          keySequence: accountKeySequence(account.list)
        },
        key: oldAccountKey
      }
    );
  } finally {
    oldAccountKey.fill(0);
  }
  refuseClassicalAfterFloor(ctx.userId, 'an identity transition');
  const transition = await signIdentityTransition(signer.key, {
    userId: ctx.userId,
    oldIdentityKeyHash: account.list.identityKeyHash,
    newIdentityKey: created.identityKey,
    newGenesisHash: await deviceListEntryHash(created.signed.entry),
    signer: signer.kind,
    signerKeyHash: await publicKeyHash(signer.raw),
    signedAt: now(ctx)
  });
  const response = await writeRequest(ctx, () =>
    ctx.api.replaceIdentity({
      generation: account.generation + 1,
      identityKey: b64(created.identityKey),
      entry: b64(created.signed.entry),
      signature: b64(created.signed.signature),
      wraps: created.wraps,
      transition: {
        statement: b64(transition.statement),
        signature: b64(transition.signature)
      },
      history: created.history!
    })
  );
  const list = await acceptWrite(ctx, response, {
    identityKey: created.identityKey,
    replaceIdentityFrom: account.persistedPin,
    written: created.signed.entry
  });
  // The new identity starts a new, empty contacts list.
  await pinEmptyContacts(ctx, list);
  return loadEncryption(ctx);
}

// --- Account-key history ----------------------------------------------------

/**
 * Opens an older account key of this account from the unlocked current one
 * by walking back through the account-key history: each replaced key is
 * wrapped under its successor, so the walk only ever goes from newer to
 * older. `keySequence` and `generation` name the key (`accountKeySequence`
 * within that identity's device list; the current generation by default).
 *
 * Keys of the current identity are checked against the commitments its
 * verified device list certifies. Keys of replaced identities are
 * authenticated by the wraps themselves: only a holder of the newer key
 * could have made them. Returns a copy the caller must zero.
 */
export async function openAccountKeyChain(
  ctx: E2eeContext,
  account: AccountView,
  keySequence: number,
  generation: number = account.generation
): Promise<Bytes> {
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  requireActiveKeyContext(ctx);
  const unlocked = unlockedAccount(ctx.userId);
  if (
    unlocked?.generation !== account.generation ||
    unlocked.commitment !== toHex(account.list.head.accountKeyCommitment)
  ) {
    throw new EncryptionFlowError(
      'not-unlocked',
      'Unlock this device before opening older account keys.'
    );
  }
  const target: AccountKeyId = { generation, keySequence };
  const sequences = accountKeySequences(account.list);
  const current: AccountKeyId = {
    generation: account.generation,
    keySequence: sequences.at(-1)!
  };
  if (
    !Number.isSafeInteger(generation) ||
    !Number.isSafeInteger(keySequence) ||
    compareKeyIds(target, current) > 0 ||
    (generation === account.generation && !sequences.includes(keySequence))
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'That is not an account key of this account.'
    );
  }
  // Copy before any await: a lock or rotation meanwhile zeroes the cache.
  let key: Bytes = new Uint8Array(unlocked.accountKey);
  if (compareKeyIds(target, current) === 0) return key;
  try {
    const { history } = await ctx.api.accountKeyHistory();
    requireActiveKeyContext(ctx);
    const rows = new Map<string, E2eeAccountKeyHistoryRecord>();
    for (const row of history) {
      if (compareKeyIds(row, current) < 0) {
        rows.set(`${row.generation}:${row.keySequence}`, row);
      }
    }
    // Older identities' keys follow from the rows' order alone.
    const ordered = [...rows.values()].sort(compareKeyIds);
    let step = current;
    for (;;) {
      const index =
        step.generation === account.generation
          ? sequences.indexOf(step.keySequence)
          : -1;
      const previous: AccountKeyId | undefined =
        index > 0
          ? { generation: step.generation, keySequence: sequences[index - 1]! }
          : ordered.filter((row) => compareKeyIds(row, step) < 0).at(-1);
      const row =
        previous && rows.get(`${previous.generation}:${previous.keySequence}`);
      if (!previous || !row || compareKeyIds(previous, target) < 0) {
        throw new EncryptionFlowError(
          'missing-wrap',
          'The server has no account-key history for that key.'
        );
      }
      let opened: Bytes;
      try {
        opened = await unwrapKey(key, fromBase64Url(row.wrapped), {
          purpose: 'previous-account-key',
          userId: ctx.userId,
          generation: previous.generation,
          keySequence: previous.keySequence
        });
      } catch (error) {
        if (!isE2eeError(error)) throw error;
        throw new EncryptionFlowError(
          'key-mismatch',
          'The account-key history does not open with the newer key.'
        );
      }
      key.fill(0);
      key = opened;
      if (previous.generation === account.generation) {
        const certified =
          account.list.entries[previous.keySequence]?.entry
            .accountKeyCommitment;
        if (
          !certified ||
          !sameBytes(await accountKeyCommitment(key), certified)
        ) {
          throw new EncryptionFlowError(
            'key-mismatch',
            'An older account key does not match the one your device list certified.'
          );
        }
      }
      requireActiveKeyContext(ctx);
      if (compareKeyIds(previous, target) === 0) return key;
      step = previous;
    }
  } catch (error) {
    key.fill(0);
    throw error;
  }
}

/**
 * Runs `run` holding the account's MLS lock exclusively, under the device
 * lock the caller holds. It waits for project operations already running in
 * any tab, and those that start meanwhile wait for `run`: the device record
 * goes inside it too, so none of them makes new state for that device.
 *
 * `run` calls `forgetState` once nothing can refuse the removal any more. It
 * deletes the account's MLS state (its state key and every sealed project
 * session) and the addresses this browser invited, before the device keys
 * they belong to: a failure keeps the device record, to retry with.
 */
async function removingDeviceState(
  ctx: E2eeContext,
  run: (forgetState: () => Promise<void>) => Promise<void>
): Promise<void> {
  const [{ indexedDbMlsSessionStore }, { invitationStore }] = await Promise.all(
    [import('./mls/sessionStore'), import('./invitationStore')]
  );
  requireActiveKeyContext(ctx);
  await indexedDbMlsSessionStore().deleteAccount(ctx.userId, (forgetMls) =>
    run(async () => {
      requireActiveKeyContext(ctx);
      await forgetMls();
      requireActiveKeyContext(ctx);
      await invitationStore().forgetEmails(ctx.userId);
      requireActiveKeyContext(ctx);
    })
  );
}

/**
 * Removes this browser's device for the account: its keys, its MLS state
 * and its journals. The projects saved on this device are not touched.
 */
export async function forgetThisDevice(ctx: E2eeContext): Promise<void> {
  lockAccount(ctx.userId);
  await ctx.store.withDeviceLock(ctx.userId, async () => {
    requireActiveKeyContext(ctx);
    const device = await ctx.store.loadDevice(ctx.userId);
    requireActiveKeyContext(ctx);
    if (device?.approval)
      await confirmApprovalCancellation(ctx.api, device.approval.id, () =>
        requireActiveKeyContext(ctx)
      );
    requireActiveKeyContext(ctx);
    await (
      await import('./shareWorkStore')
    )
      .shareWorkStore()
      .deleteAccount(ctx.userId);
    requireActiveKeyContext(ctx);
    await (
      await import('./projectAuthorityStore')
    )
      .projectAuthorityStore()
      .deleteAccount(ctx.userId);
    requireActiveKeyContext(ctx);
    await removingDeviceState(ctx, async (forgetState) => {
      await forgetState();
      // This device's PQ keys (ADR-024) go with the keys they belong to.
      await (await pqKeyStoreOf(ctx)).deleteKeys(ctx.userId);
      requireActiveKeyContext(ctx);
      await ctx.store.deleteDevice(ctx.userId);
    });
  });
}

/**
 * Replaces this browser's device after it lost its post-quantum keys
 * (`pqDeviceKeysLost`, #2618): a new device id with new P-256 keys takes
 * the place of the stored record, and its PQ keys are made when it asks to
 * join. It then joins as any new device does: by approval from another
 * device (certified as a new row, never under the old id) or by recovery
 * key or passkey. The device-list pin and the post-quantum floor marker
 * stay as they are, so the replacement verifies the same list from the
 * same trust. The old entry stays listed until it is removed through the
 * usual device removal (`removeDevice`); `replacesDeviceId` names it.
 * On desktop the old device's Keychain item is kept, not deleted, until
 * that entry is gone (`forgetReplacedDeviceKeys`): keys a listed row
 * certifies are never removed here, and a Keychain that still holds the
 * certified PQ keys is never replaced at all (`checkPqDeviceKeys`).
 * Writes nothing to the server but withdrawing an open request.
 *
 * The old device's MLS sessions are kept here too: each project's is
 * replaced only once the new device joins that project
 * (`MlsProjectSessions`), so nothing is lost if it never does.
 */
export async function replaceThisDevice(
  ctx: E2eeContext,
  account: AccountView,
  label: string
): Promise<EncryptionState> {
  const requireCurrent = () => {
    if (ctx.isCurrent && !ctx.isCurrent())
      throw new EncryptionFlowError(
        'invalid-request',
        'The account session ended.'
      );
  };
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    requireCurrent();
    const stored = await ctx.store.loadDevice(ctx.userId);
    requireCurrent();
    if (
      !stored ||
      stored.deviceId !== account.device?.deviceId ||
      !sameBytes(stored.signingPublicKey, account.device.signingPublicKey)
    )
      throw new EncryptionFlowError(
        'invalid-request',
        'The device changed in another tab. Refresh and try again.'
      );
    if (!(await pqDeviceKeysLost(ctx, { ...account, device: stored })))
      throw new EncryptionFlowError(
        'invalid-request',
        'This device still holds its keys. Reload and unlock it instead of replacing it.'
      );
    const { keychainKeyIdOf } = await import('./keychainDeviceKeys');
    requireCurrent();
    if (stored.approval)
      await confirmApprovalCancellation(
        ctx.api,
        stored.approval.id,
        requireCurrent
      );
    const replacement = await withNewDevice(
      ctx,
      label,
      requireCurrent,
      async (candidate) => {
        const next: StoredDevice = {
          ...candidate,
          // A new device: enrolled only by a grant or a credential, never by
          // anything it finds on the server before then.
          awaitingGrant: true,
          replacesDeviceId: stored.deviceId,
          replacedKeychainKeyId: keychainKeyIdOf(stored)
        };
        return (await ctx.store.replaceDeviceIfCurrent(stored, next, {
          keepReplacedKeys: true
        }))
          ? next
          : null;
      }
    );
    if (!replacement)
      throw new EncryptionFlowError(
        'invalid-request',
        'The device changed in another tab. Refresh and try again.'
      );
    // The old id's PQ record (if any is left) can never open anything.
    await (await pqKeyStoreOf(ctx)).deleteKeys(ctx.userId, stored.deviceId);
    // A recovery key or passkey may have opened K₂ for this page; it now
    // belongs to no device this browser holds.
    lockAccount(ctx.userId);
    return loadEncryption(ctx);
  });
}

/**
 * Removes the Keychain item of the device this one replaced
 * (`replaceThisDevice`) once its entry is no longer listed and this device
 * is certified (#2618). Best effort, under the device lock: a failure
 * leaves the record naming the item for the next load.
 */
async function forgetReplacedDeviceKeys(
  ctx: E2eeContext,
  list: VerifiedDeviceList
): Promise<void> {
  await ctx.store.withDeviceLock(ctx.userId, async () => {
    const current = await ctx.store.loadDevice(ctx.userId);
    const keyId = current?.replacedKeychainKeyId;
    if (
      !current ||
      !keyId ||
      !list.devices.some(
        (d) =>
          d.deviceId === current.deviceId &&
          sameBytes(d.signingKey, current.signingPublicKey)
      ) ||
      list.devices.some((d) => d.deviceId === current.replacesDeviceId)
    )
      return;
    const { keychainKeyIdOf, tauriKeychainHost } =
      await import('./keychainDeviceKeys');
    // Never this device's own keys.
    if (keychainKeyIdOf(current) === keyId) return;
    await (ctx.keychainHost ?? tauriKeychainHost).remove(keyId);
    await ctx.store.replaceDeviceIfCurrent(current, {
      ...current,
      replacedKeychainKeyId: null
    });
  });
}

/**
 * What the user's reset offer was made for: the device-list pin, the
 * post-quantum floor marker and this browser's device this browser held
 * when Settings showed it, all read from storage. The reset clears exactly
 * these or nothing; a device set up since the offer is never deleted.
 */
export interface EarlierAccountTrust {
  readonly userId: string;
  readonly pin: DeviceListPin | null;
  readonly marker: StoredPqFloorMarker | null;
  /** The device record the offer would delete, by id and signing key. */
  readonly device: {
    readonly deviceId: string;
    readonly signingPublicKey: Uint8Array;
  } | null;
}

/**
 * Whether Settings offers to forget the encryption keys this browser
 * remembers from an earlier version of the account: only while that trust
 * cannot be satisfied, so never for a list that still verifies against it.
 * That is a `fork` (the server shows a list the pin or floor marker
 * refuses, or no list at all while this browser holds a pin, as after an
 * erasure), or no account on the server while this browser still holds the
 * account's post-quantum floor.
 */
export function canForgetEarlierAccountTrust(
  userId: string,
  state: EncryptionState
): boolean {
  // A marker only this page holds may be stale against another tab's
  // reset and setup, so the reset is offered only after a reload
  // (#2660 final re-check).
  if (pqFloorMarkers().heldOnlyByThisPage(userId)) return false;
  if (state.kind === 'fork') return true;
  return state.kind === 'not-set-up' && pqFloorMarkers().load(userId) !== null;
}

/** The trust the reset would forget, read from storage now. */
async function readEarlierAccountTrust(
  ctx: E2eeContext
): Promise<EarlierAccountTrust> {
  const pin = await ctx.store.loadPin(ctx.userId);
  const device = await ctx.store.loadDevice(ctx.userId);
  return {
    userId: ctx.userId,
    pin,
    marker: pqFloorMarkers().load(ctx.userId),
    device: device
      ? {
          deviceId: device.deviceId,
          signingPublicKey: new Uint8Array(device.signingPublicKey)
        }
      : null
  };
}

/**
 * The offer Settings shows for `state`, or null: the trust it was made
 * for, read when the notice is shown, for `forgetEarlierAccountTrust`.
 */
export async function earlierAccountTrustOffer(
  ctx: E2eeContext,
  state: EncryptionState
): Promise<EarlierAccountTrust | null> {
  if (!canForgetEarlierAccountTrust(ctx.userId, state)) return null;
  return readEarlierAccountTrust(ctx);
}

function sameMarker(
  a: StoredPqFloorMarker | null,
  b: StoredPqFloorMarker | null
): boolean {
  if (!a || !b) return a === b;
  return (
    a.userId === b.userId &&
    a.floorSequence === b.floorSequence &&
    a.floorEntryHash === b.floorEntryHash &&
    a.identityKeyHash === b.identityKeyHash &&
    a.identityMlDsaKeyHash === b.identityMlDsaKeyHash
  );
}

/**
 * Whether the device stored `now` is the one `offer` was made for, or none:
 * a device the reset (or a failed earlier try of it) already deleted.
 */
function sameOrNoDevice(
  offer: EarlierAccountTrust['device'],
  now: EarlierAccountTrust['device']
): boolean {
  if (!now) return true;
  return (
    !!offer &&
    offer.deviceId === now.deviceId &&
    sameBytes(offer.signingPublicKey, now.signingPublicKey)
  );
}

/** Whether the trust stored `now` is still what `offer` was made for. */
function sameTrust(
  now: EarlierAccountTrust,
  offer: EarlierAccountTrust
): boolean {
  if (now.userId !== offer.userId || !sameMarker(now.marker, offer.marker))
    return false;
  if (!sameOrNoDevice(offer.device, now.device)) return false;
  if (!now.pin || !offer.pin) return now.pin === offer.pin;
  return (
    now.pin.sequence === offer.pin.sequence &&
    sameBytes(now.pin.identityKeyHash, offer.pin.identityKeyHash) &&
    sameBytes(now.pin.entryHash, offer.pin.entryHash)
  );
}

const trustMoved = () =>
  new EncryptionFlowError(
    'invalid-request',
    'Your encryption keys changed in another tab, so nothing was forgotten. Reload and check again.'
  );

const markerOnlyInThisPage = () =>
  new EncryptionFlowError(
    'invalid-request',
    'This tab could not save its encryption state, so nothing was forgotten. Reload and check again.'
  );

/**
 * The user's explicit reset, in this browser only, of what it remembers of
 * the account: the device-list pin, the post-quantum floor marker and this
 * browser's device and post-quantum keys for it (ADR-024, Anti-downgrade).
 * Only a click in Settings, after a confirmation, calls it; nothing a server
 * answers does. Afterwards whatever the server shows is trusted on first
 * sight, as in a new browser: the user accepts that by confirming.
 *
 * It clears exactly the trust `offer` was shown for, read from storage then
 * (pin, marker and device); it re-reads it from storage before checking the
 * account again and under its locks, and refuses if any of it changed
 * (another tab adopted a new list, or reset and set the account up again),
 * if the account's list now verifies against it, or while the marker is one
 * only this page holds (its write failed, so it may be stale against
 * another tab's reset). It holds the device lock, and inside it the trust
 * lock every pin and marker writer takes (#2660), so no list is adopted and
 * no device set up between its check and its deletion. Under both, in this
 * order, so a failure at any step leaves the offer standing and the reset
 * retryable. Between the two it takes the account's MLS lock: project
 * operations hold that one while they wait for the trust lock to save a
 * pin, so it is never asked for under the trust lock. Under all three:
 *
 * 1. this device's open approval request is canceled, confirmed by the
 *    server (a failure, or no answer in time, keeps the request and its id
 *    on the device record);
 * 2. the account's MLS state and the addresses invited here, then its
 *    post-quantum keys and its device record (and native keys) go;
 * 3. the marker, compared and removed in one step;
 * 4. the pin, compared and removed in one IndexedDB transaction. If that
 *    transaction refuses or fails, the marker is put back (unless another
 *    writer recorded one) and the reset fails, so trust is never left half
 *    cleared.
 */
export async function forgetEarlierAccountTrust(
  ctx: E2eeContext,
  offer: EarlierAccountTrust
): Promise<EncryptionState> {
  requireActiveKeyContext(ctx);
  const unchanged = async () => {
    if (!sameTrust(await readEarlierAccountTrust(ctx), offer))
      throw trustMoved();
    requireActiveKeyContext(ctx);
  };
  if (pqFloorMarkers().heldOnlyByThisPage(ctx.userId))
    throw markerOnlyInThisPage();
  await unchanged();
  const state = await loadEncryption(ctx);
  requireActiveKeyContext(ctx);
  if (!canForgetEarlierAccountTrust(ctx.userId, state)) {
    throw new EncryptionFlowError(
      'invalid-request',
      'This browser’s encryption keys still match your account, so nothing was forgotten.'
    );
  }
  await unchanged();
  lockAccount(ctx.userId);
  // The device lock, the MLS lock, then the trust lock: never another way
  // round, and nothing under the trust lock asks for either of the others.
  await ctx.store.withDeviceLock(ctx.userId, () =>
    removingDeviceState(ctx, (forgetState) =>
      ctx.store.withTrustLock(ctx.userId, async () => {
        if (pqFloorMarkers().heldOnlyByThisPage(ctx.userId))
          throw markerOnlyInThisPage();
        await unchanged();
        // A request this device left open answers to keys it no longer has.
        const device = await ctx.store.loadDevice(ctx.userId);
        requireActiveKeyContext(ctx);
        // Bounded: every project operation in every tab waits meanwhile.
        if (device?.approval)
          await confirmApprovalCancellation(
            ctx.api,
            device.approval.id,
            () => requireActiveKeyContext(ctx),
            { timeoutMs: LOCKED_CANCELLATION_TIMEOUT_MS }
          );
        // Nothing was removed so far: every check and the cancellation can
        // still refuse the reset with all of it in place.
        await forgetState();
        await (await pqKeyStoreOf(ctx)).deleteKeys(ctx.userId);
        requireActiveKeyContext(ctx);
        await ctx.store.deleteDevice(ctx.userId);
        requireActiveKeyContext(ctx);
        await unchanged();
        const markers = pqFloorMarkers();
        if (offer.marker && !markers.forgetIfCurrent(ctx.userId, offer.marker))
          throw trustMoved();
        let forgotten: boolean;
        try {
          forgotten = await ctx.store.forgetPinIfCurrent(ctx.userId, offer.pin);
        } catch (error) {
          // An aborted transaction kept the pin: so the marker stays too.
          if (offer.marker) markers.restoreIfAbsent(offer.marker);
          throw error;
        }
        if (!forgotten) {
          if (offer.marker) markers.restoreIfAbsent(offer.marker);
          throw trustMoved();
        }
      })
    )
  );
  requireActiveKeyContext(ctx);
  return loadEncryption(ctx);
}

// --- Device approval: the new device --------------------------------------

const SCAN_PREFIX = 'OZD1:';
/** A version 3 request's scan code: `pk_new` version 2, all four keys. */
const SCAN_PREFIX_V2 = 'OZD2:';

/**
 * What the new device shows as a QR code (and as text to type): the full
 * 256-bit `pk_new`, the hash of both its public keys, in Crockford base32.
 * A version 3 request shows the version 2 hash, which also covers its
 * ML-KEM and ML-DSA keys.
 */
export async function deviceScanCode(device: StoredDevice): Promise<string> {
  const pq = device.approval?.pq;
  if (pq) {
    const { approvalKeysHash } = await import('./pqDeviceApproval');
    return `${SCAN_PREFIX_V2}${toBase32(
      await approvalKeysHash({
        signingKey: device.signingPublicKey,
        unlockKey: device.unlockPublicKey,
        pq: pqPublicKeys(pq)
      })
    )}`;
  }
  return `${SCAN_PREFIX}${toBase32(
    await deviceKeysHash(device.signingPublicKey, device.unlockPublicKey)
  )}`;
}

/**
 * The 32-byte hash in a scanned or typed code, or null if it is not one.
 * Accepts the bare code, `OZD1:…`, or the approval link the new device's QR
 * code carries (`deviceApprovalLink`).
 */
export function parseScanCode(text: string): Bytes | null {
  const linked = deviceApprovalCodeFromLink(text);
  const compact = (linked ?? text).replace(/[\s-]/g, '').toUpperCase();
  const body =
    compact.startsWith(SCAN_PREFIX) || compact.startsWith(SCAN_PREFIX_V2)
      ? compact.slice(SCAN_PREFIX.length)
      : compact;
  try {
    return fromBase32(body, 32);
  } catch {
    return null;
  }
}

export type NewDeviceApprovalStep =
  | {
      readonly step: 'waiting';
      readonly approval: E2eeApprovalRecord;
      readonly scanCode: string;
    }
  | {
      readonly step: 'compare';
      readonly approval: E2eeApprovalRecord;
      readonly code: string;
      /** The user confirmed on this device that both codes match. */
      readonly confirmed: boolean;
    }
  | { readonly step: 'done'; readonly state: EncryptionState }
  | { readonly step: 'expired' };

/**
 * Asks another device to approve this one. The request carries both public
 * keys and a commitment to a secret nonce, so the approver can use either
 * form: scan the full key hash, or compare six digits.
 */
export async function requestApproval(
  ctx: E2eeContext,
  account:
    | (Pick<AccountView, 'deviceStatus'> &
        Partial<Pick<AccountView, 'device' | 'list'>>)
    | null,
  label: string,
  /**
   * Whether this is a version 3 request (ADR-024, After the floor), which
   * carries this device's post-quantum public keys:
   * - `'auto'` (the default): exactly when this browser has seen the
   *   account's PQ floor, with this device's own stored PQ keys (made now
   *   if it has none), which later open its Seal 2 account key;
   * - `null`: a classical request, refused once the floor was seen;
   * - explicit keys: a version 3 request naming them as given (tests, and
   *   callers that already hold this device's keys).
   */
  pq:
    | 'auto'
    | {
        readonly mlKemPublicKey: Uint8Array;
        readonly mlDsaPublicKey: Uint8Array;
      }
    | null = 'auto'
): Promise<NewDeviceApprovalStep> {
  const requestKeys = (keys: {
    readonly mlKemPublicKey: Uint8Array;
    readonly mlDsaPublicKey: Uint8Array;
  }): PqRequestKeys => {
    const encoded = {
      mlKemKey: b64(keys.mlKemPublicKey),
      mlDsaKey: b64(keys.mlDsaPublicKey)
    };
    pqPublicKeys(encoded);
    return encoded;
  };
  let pqKeys: PqRequestKeys | null =
    pq && pq !== 'auto' ? requestKeys(pq) : null;
  // The session as the request starts, before its first await (#2646
  // final re-check): a sign-out, a lock or closing the view that asked
  // stops it before the next key it makes, the native host's included.
  const session = keyOperationGuard(ctx.userId, ctx.readScope);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    const requireCurrent = () => {
      if (ctx.isCurrent && !ctx.isCurrent())
        throw new EncryptionFlowError(
          'invalid-request',
          'The account session ended.'
        );
      session();
    };
    requireCurrent();
    const floorSeen = pqFloorMarkers().load(ctx.userId) !== null;
    // A device that saw the floor never asks classically again (ADR-024,
    // Anti-downgrade): a classical grant would be refused anyway.
    if (pq === null && floorSeen)
      throw new EncryptionFlowError(
        'invalid-request',
        'Your account uses post-quantum protection. Reload this page to ask for approval with it.'
      );
    const pinAtRequest = await ctx.store.loadPin(ctx.userId);
    let stored = await ctx.store.loadDevice(ctx.userId);
    if (stored && account?.deviceStatus === 'removed' && !account.device)
      throw new EncryptionFlowError(
        'invalid-request',
        'Refresh the removed device before asking for approval.'
      );
    const replacingRemoved =
      !!stored &&
      account?.deviceStatus === 'removed' &&
      account.device?.deviceId === stored.deviceId;
    // The account as the server shows it now, not as the view that asked
    // saw it (#2618): another tab may have finished this device's approval,
    // or an approver may have certified it, since that view loaded. Read
    // before anything changes: a list that fails this browser's pin
    // refuses the request with the device record and its request intact.
    const shownForStored =
      stored && !replacingRemoved ? await readShownDevice(ctx, stored) : null;
    requireCurrent();
    if (stored?.approval) {
      await confirmApprovalCancellation(
        ctx.api,
        stored.approval.id,
        requireCurrent
      );
      await ctx.store.clearApprovalIfCurrent(ctx.userId, stored.approval.id);
      stored = await ctx.store.loadDevice(ctx.userId);
      if (stored?.approval)
        throw new EncryptionFlowError(
          'invalid-request',
          'The approval changed in another tab. Refresh and try again.'
        );
    }
    requireCurrent();
    // A device made here joins only by a grant, even if a request whose
    // record never committed got it listed (#2618).
    const awaiting = (candidate: StoredDevice): StoredDevice => ({
      ...candidate,
      awaitingGrant: true
    });
    let device = stored;
    if (stored && replacingRemoved) {
      device = await withNewDevice(
        ctx,
        label,
        requireCurrent,
        async (candidate) =>
          (await ctx.store.replaceDeviceIfCurrent(stored, awaiting(candidate)))
            ? awaiting(candidate)
            : null
      );
      if (!device)
        throw new EncryptionFlowError(
          'invalid-request',
          'The device changed in another tab. Refresh and try again.'
        );
    } else if (!device) {
      device = await withNewDevice(ctx, label, requireCurrent, (candidate) =>
        ctx.store.getOrCreateDevice(awaiting(candidate))
      );
    }
    // Withdrawing the old request leaves the device's keys and its mark as
    // they were, so the read above still describes `device`.
    const shown =
      device === stored && shownForStored && stored.deviceId === device.deviceId
        ? shownForStored
        : null;
    const withDeviceKeys = async () => {
      const {
        certifiedPqKeysLost,
        devicePqPublicKeys,
        getOrCreatePqDeviceKeys
      } = await import('./pqDeviceKeys');
      // A device certified with PQ keys this browser lost never asks again
      // under its id with new ones (#2618): the approver refuses that, and
      // it would bind other keys to a listed id. It is replaced instead.
      const list = shown?.list ?? account?.list;
      const guard = {
        assertActive: () => {
          requireCurrent();
          requireActiveKeyContext(ctx);
        }
      };
      if (list && (await certifiedPqKeysLost(ctx, list, device, guard)))
        throw new EncryptionFlowError(
          'key-mismatch',
          'This device lost its post-quantum keys, so it can’t be approved under its old name. Replace this device to ask as a new one.'
        );
      requireCurrent();
      pqKeys = requestKeys(
        devicePqPublicKeys(await getOrCreatePqDeviceKeys(ctx, device, guard))
      );
      requireCurrent();
    };
    if (pq === 'auto' && floorSeen) await withDeviceKeys();
    // Stage the only private keys before publishing their public halves.
    // The cross-tab lock serializes requests; CAS also detects explicit key
    // deletion and other device-state changes outside that lock.
    const create = async () => {
      const staged = await commitDeviceApproval(
        await approvalBindingOf(
          device.signingPublicKey,
          device.unlockPublicKey,
          pqKeys
        )
      );
      requireCurrent();
      const created = await ctx.api.createApproval({
        deviceId: device.deviceId,
        label: normalizeDeviceLabel(label),
        signingKey: b64(device.signingPublicKey),
        unlockKey: b64(device.unlockPublicKey),
        commitment: b64(staged.commitment),
        ...(pqKeys ?? {})
      });
      return { ...staged, approval: created };
    };
    let created;
    try {
      created = await create();
    } catch (error) {
      // A browser that has not seen the account's floor yet asks
      // classically; a Worker past the floor refuses that, and the request
      // is made again, once, as version 3 with this device's own PQ keys.
      // The server's word decides only the request's form: the grant is
      // still verified against the list and its floor.
      if (
        pqKeys &&
        error instanceof E2eeApiError &&
        error.code === 'E2EE_PQ_SWITCH_CLOSED'
      ) {
        // The Worker says the account has no floor and its switch is
        // closed. Never fall back to a classical request: after a floor
        // this browser saw, that answer is a downgrade.
        if (floorSeen)
          throw new PqDowngradeError(
            'The server says this account never switched to post-quantum protection, but this browser saw it switch. Do not continue on this device.'
          );
        throw new EncryptionFlowError(
          'invalid-request',
          'Post-quantum protection is not available for this account yet. Ask for approval without it.'
        );
      }
      if (!(
        pq === 'auto' &&
        !pqKeys &&
        error instanceof E2eeApiError &&
        error.code === 'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
      ))
        throw error;
      await withDeviceKeys();
      created = await create();
    }
    const { nonce, commitment, approval } = created;
    let relayed: PqRequestKeys | null;
    try {
      relayed = recordPqKeys(approval);
    } catch {
      relayed = null;
    }
    if (!samePqKeys(relayed, pqKeys)) {
      // An older Worker drops the post-quantum keys: the approver could
      // then never answer this request as its exchange requires.
      await confirmApprovalCancellation(ctx.api, approval.id);
      throw new EncryptionFlowError(
        'invalid-request',
        'The server cannot relay a post-quantum approval request yet. Try again later.'
      );
    }
    // A device that is not already enrolled joins by this approval: it
    // stays pending until the grant verifies, even once the approver's
    // entry lists it (#2618). One already enrolled is only asking to have
    // its contacts head confirmed, or to upgrade. Decided from the stored
    // record this request replaces (compare-and-set below) and the list
    // read under this lock (`readShownDevice`), never from the view.
    const requested: StoredDevice = {
      ...device,
      label: normalizeDeviceLabel(label),
      awaitingGrant: shown?.awaitingGrant ?? true,
      approval: {
        id: approval.id,
        nonce,
        confirmedApproverKey: null,
        pinAtRequest,
        ...(pqKeys ? { pq: pqKeys } : {}),
        comparison: {
          commitment: b64(commitment),
          responder: null,
          confirmed: false
        }
      }
    };
    if (
      (ctx.isCurrent && !ctx.isCurrent()) ||
      !(await ctx.store.replaceDeviceIfCurrent(device, requested))
    ) {
      await confirmApprovalCancellation(ctx.api, approval.id);
      throw new EncryptionFlowError(
        'invalid-request',
        'The device changed while approval was starting. Refresh and try again.'
      );
    }
    return {
      step: 'waiting',
      approval,
      scanCode: await deviceScanCode(requested)
    };
  });
}

/**
 * The account's current device list as the server shows it, for a request
 * by `device` (#2618), without persisting anything, and whether the
 * request leaves `device` waiting for a grant.
 *
 * Only a list verified under this browser's pin that lacks `device` (its
 * id with both keys) marks it waiting; one marked already stays so.
 * Nothing unverified counts (an `account-key-approval` wrap is the
 * server's word only), so nothing the server omits or shows unpinned
 * relocks a certified device (#2664 final re-check):
 * - a read without the current identity refuses the request;
 * - a list that fails the pin refuses it, as `loadEncryption` shows a
 *   fork: an older or forked list must not reopen a device's enrolment;
 * - an identity this browser has not pinned yet (`context-mismatch`) is
 *   verified through the marked-identity path and the request goes on (the
 *   re-approval that follows compares codes), keeping the stored mark. That
 *   list may be the server's word alone (this browser lost its floor
 *   marker, so no transition is checked); and until a verified grant moves
 *   the pin, the device loads as an identity change and stays locked
 *   whatever its mark.
 */
async function readShownDevice(
  ctx: E2eeContext,
  device: StoredDevice
): Promise<{
  readonly list: VerifiedDeviceList;
  readonly awaitingGrant: boolean;
}> {
  const current = (await ctx.api.account()).current;
  if (!current)
    throw new EncryptionFlowError(
      'invalid-request',
      'The server showed no device list for this account. Reload before asking for approval.'
    );
  const identityKey = fromBase64Url(current.identityKey);
  const pin = (await ctx.store.loadPin(ctx.userId)) ?? undefined;
  const verify = async (
    withPin: DeviceListPin | undefined,
    markedIdentityPin?: DeviceListPin
  ): Promise<VerifiedDeviceList> => {
    const list = await verifyAccountList(
      ctx.userId,
      current,
      identityKey,
      decodeChain(current),
      withPin,
      markedIdentityPin
    );
    if (list.userId !== ctx.userId)
      throw new EncryptionFlowError(
        'invalid-request',
        'The device list belongs to another account.'
      );
    return list;
  };
  let pinned: VerifiedDeviceList;
  try {
    pinned = await verify(pin);
  } catch (error) {
    if (
      (pin && isE2eeError(error, 'context-mismatch')) ||
      (error instanceof DeviceListPinConflict && error.reason === 'identity')
    )
      return {
        list: await verify(undefined, pin),
        awaitingGrant: deviceAwaitsGrant(device)
      };
    if (
      error instanceof PqDowngradeError ||
      error instanceof EncryptionFlowError
    )
      throw error;
    throw new EncryptionFlowError(
      'invalid-request',
      'The server showed this device an older or different device list than it has already seen. Reload before asking for approval.'
    );
  }
  const listed = pinned.devices.some(
    (d) =>
      d.deviceId === device.deviceId &&
      sameBytes(d.signingKey, device.signingPublicKey) &&
      sameBytes(d.unlockKey, device.unlockPublicKey)
  );
  return {
    list: pinned,
    awaitingGrant: deviceAwaitsGrant(device) || !listed
  };
}

/**
 * One poll of this device's approval request. When the approver has
 * answered, reveals the nonce and returns the six digits to compare; when it
 * has completed, verifies the signed grant and finishes.
 */
export async function advanceApprovalAsNewDevice(
  ctx: E2eeContext
): Promise<NewDeviceApprovalStep> {
  const guard = requesterOperationGuard(ctx);
  return ctx.store.withDeviceLock(ctx.userId, () =>
    advanceRequesterApproval(ctx, guard)
  );
}

function requesterOperationGuard(ctx: E2eeContext): () => void {
  const session = keyOperationGuard(ctx.userId, ctx.readScope);
  const guard = () => {
    session();
    requireActiveKeyContext(ctx);
  };
  guard();
  return guard;
}

function requesterDeviceSnapshot(
  device: StoredDevice | null
): StoredDevice | null {
  if (!device) return null;
  const pending = device.approval;
  return {
    ...device,
    signingPublicKey: device.signingPublicKey.slice(),
    unlockPublicKey: device.unlockPublicKey.slice(),
    approval: pending
      ? {
          ...pending,
          nonce: pending.nonce?.slice() ?? null,
          pinAtRequest: pending.pinAtRequest
            ? {
                ...pending.pinAtRequest,
                identityKeyHash: pending.pinAtRequest.identityKeyHash.slice(),
                entryHash: pending.pinAtRequest.entryHash.slice()
              }
            : pending.pinAtRequest,
          comparison: pending.comparison
            ? {
                ...pending.comparison,
                responder:
                  pending.comparison.responder === null
                    ? null
                    : { ...pending.comparison.responder }
              }
            : pending.comparison
        }
      : null
  };
}

function requesterRecordSnapshot(
  approval: E2eeApprovalRecord
): E2eeApprovalRecord {
  return { ...approval, grant: approval.grant ? { ...approval.grant } : null };
}

function requesterApprovalChanged(): never {
  throw new EncryptionFlowError(
    'grant-invalid',
    'The device comparison changed. Cancel this request and ask again.'
  );
}

/** Every response must refer to the local request and its first responder. */
function requireRequesterRecord(
  device: StoredDevice,
  approval: E2eeApprovalRecord
): void {
  const pending = device.approval;
  try {
    if (
      !pending ||
      approval.id !== pending.id ||
      approval.deviceId !== device.deviceId ||
      !sameBytes(
        fromBase64Url(approval.signingKey, 65),
        device.signingPublicKey
      ) ||
      !sameBytes(
        fromBase64Url(approval.unlockKey, 65),
        device.unlockPublicKey
      ) ||
      !samePqKeys(recordPqKeys(approval), pending.pq)
    )
      requesterApprovalChanged();
    const comparison = pending.comparison;
    if (comparison && typeof comparison.confirmed !== 'boolean')
      requesterApprovalChanged();
    if (pending.confirmedApproverKey && !comparison?.responder)
      requesterApprovalChanged();
    if (
      comparison &&
      (!approval.commitment ||
        !sameBytes(
          fromBase64Url(approval.commitment, 32),
          fromBase64Url(comparison.commitment, 32)
        ))
    )
      requesterApprovalChanged();
    const responder = comparison?.responder;
    if (responder) {
      if (!['responded', 'revealed', 'completed'].includes(approval.state))
        requesterApprovalChanged();
      if (
        !approval.approverKey ||
        !approval.approverNonce ||
        !sameBytes(
          fromBase64Url(approval.approverKey, 65),
          fromBase64Url(responder.key, 65)
        ) ||
        !sameBytes(
          fromBase64Url(approval.approverNonce, 32),
          fromBase64Url(responder.nonce, 32)
        )
      )
        requesterApprovalChanged();
      if (
        (approval.state === 'revealed' || approval.state === 'completed') &&
        (!pending.nonce ||
          !approval.deviceNonce ||
          !sameBytes(fromBase64Url(approval.deviceNonce, 32), pending.nonce))
      )
        requesterApprovalChanged();
    } else if (approval.approverKey || approval.approverNonce) {
      if (
        !comparison ||
        comparison.responder !== null ||
        !pending.nonce ||
        approval.state !== 'responded'
      )
        requesterApprovalChanged();
      fromBase64Url(approval.approverKey ?? '', 65);
      fromBase64Url(approval.approverNonce ?? '', 32);
    } else if (
      approval.state === 'responded' ||
      approval.state === 'revealed'
    ) {
      requesterApprovalChanged();
    }
  } catch {
    requesterApprovalChanged();
  }
}

async function advanceRequesterApproval(
  ctx: E2eeContext,
  guard: () => void
): Promise<NewDeviceApprovalStep> {
  guard();
  let device = requesterDeviceSnapshot(await ctx.store.loadDevice(ctx.userId));
  guard();
  if (!device) return { step: 'expired' };
  if (device.userId !== ctx.userId) requesterApprovalChanged();
  if (!device.approval) return completedApprovalElsewhere(ctx, guard);
  let approval: E2eeApprovalRecord;
  try {
    approval = requesterRecordSnapshot(
      await ctx.api.getApproval(device.approval.id)
    );
    guard();
  } catch (error) {
    guard();
    if ((error as { status?: number }).status === 404) {
      await ctx.store.clearApprovalIfCurrent(ctx.userId, device.approval.id);
      guard();
      return completedApprovalElsewhere(ctx, guard);
    }
    throw error;
  }
  requireRequesterRecord(device, approval);
  if (
    approval.state === 'responded' &&
    device.approval.comparison?.responder === null
  ) {
    const pinned: StoredDevice = {
      ...device,
      approval: {
        ...device.approval,
        comparison: {
          ...device.approval.comparison,
          responder: {
            key: b64(fromBase64Url(approval.approverKey!, 65)),
            nonce: b64(fromBase64Url(approval.approverNonce!, 32))
          }
        }
      }
    };
    guard();
    if (!(await ctx.store.replaceDeviceIfCurrent(device, pinned)))
      requesterApprovalChanged();
    guard();
    device = pinned;
  }
  const pending = device.approval;
  if (!pending) requesterApprovalChanged();
  const nonce = pending.nonce;
  if (approval.state === 'responded' && nonce) {
    guard();
    approval = requesterRecordSnapshot(
      await ctx.api.revealApproval(pending.id, { nonce: b64(nonce) })
    );
    guard();
    requireRequesterRecord(device, approval);
  }
  // The compare form: until the user confirms the digits here, a completed
  // approval waits too, because the key that answered could be anyone's.
  const compareForm = approval.approverKey !== null;
  const confirmed = compareForm && pending.comparison?.confirmed === true;
  if (
    nonce &&
    (approval.state === 'revealed' ||
      (approval.state === 'completed' && compareForm && !confirmed))
  ) {
    const code = await newDeviceCode(device, nonce);
    guard();
    return {
      step: 'compare',
      approval,
      code,
      confirmed
    };
  }
  if (approval.state === 'completed') {
    return {
      step: 'done',
      state: await finishApproval(ctx, device, approval, guard)
    };
  }
  const scanCode = await deviceScanCode(device);
  guard();
  return { step: 'waiting', approval, scanCode };
}

async function completedApprovalElsewhere(
  ctx: E2eeContext,
  guard: () => void
): Promise<NewDeviceApprovalStep> {
  // Another tab can verify and clear the shared approval before this poll.
  // Refresh verified account state instead of leaving that tab falsely expired.
  guard();
  const state = await loadEncryption(ctx);
  guard();
  if (
    state.kind === 'ready' &&
    state.account.unlocked &&
    (state.account.deviceStatus === 'certified' ||
      state.account.deviceStatus === 'approved')
  )
    return { step: 'done', state };
  return { step: 'expired' };
}

async function newDeviceCode(
  device: StoredDevice,
  nonce: Uint8Array
): Promise<string> {
  const responder = device.approval?.comparison?.responder;
  if (!responder) requesterApprovalChanged();
  return deviceApprovalCode({
    newDevicePublicKey: await approvalBindingOf(
      device.signingPublicKey,
      device.unlockPublicKey,
      device.approval?.pq
    ),
    approverPublicKey: fromBase64Url(responder.key, 65),
    newDeviceNonce: nonce,
    approverNonce: fromBase64Url(responder.nonce, 32)
  });
}

/**
 * The user confirmed, on this new device, that both screens show the same
 * six digits: from now on only the approver key behind them may complete.
 */
export async function confirmApprovalCode(
  ctx: E2eeContext,
  displayed: E2eeApprovalRecord
): Promise<NewDeviceApprovalStep> {
  if (!displayed) {
    throw new EncryptionFlowError(
      'approval-gone',
      'Display and compare the codes before confirming.'
    );
  }
  const observed = requesterRecordSnapshot(displayed);
  const guard = requesterOperationGuard(ctx);
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    guard();
    const device = requesterDeviceSnapshot(
      await ctx.store.loadDevice(ctx.userId)
    );
    guard();
    if (!device?.approval) return { step: 'expired' };
    if (device.userId !== ctx.userId) requesterApprovalChanged();
    requireRequesterRecord(device, observed);
    const approval = requesterRecordSnapshot(
      await ctx.api.getApproval(device.approval.id)
    );
    guard();
    requireRequesterRecord(device, approval);
    const comparison = device.approval.comparison;
    if (
      !comparison?.responder ||
      !approval.approverKey ||
      (approval.state !== 'revealed' && approval.state !== 'completed')
    ) {
      throw new EncryptionFlowError(
        'approval-gone',
        'There is no code to confirm yet.'
      );
    }
    if (
      !(await ctx.store.replaceDeviceIfCurrent(device, {
        ...device,
        approval: {
          ...device.approval,
          confirmedApproverKey: comparison.responder.key,
          comparison: { ...comparison, confirmed: true }
        }
      }))
    )
      throw new EncryptionFlowError(
        'invalid-request',
        'The approval changed in another tab. Refresh and try again.'
      );
    guard();
    return advanceRequesterApproval(ctx, guard);
  });
}

async function finishApproval(
  ctx: E2eeContext,
  device: StoredDevice,
  approval: E2eeApprovalRecord,
  guard: () => void
): Promise<EncryptionState> {
  guard();
  requireRequesterRecord(device, approval);
  if (!approval.grant) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval has no grant.'
    );
  }
  if (approval.approverKey && device.approval?.comparison?.confirmed !== true) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'Confirm on this device that the codes match first.'
    );
  }
  const signed = {
    statement: fromBase64Url(approval.grant.statement),
    signature: fromBase64Url(approval.grant.signature)
  };
  const pqRequest = device.approval?.pq ?? null;
  if (pqRequest)
    return finishHybridApproval(
      ctx,
      device,
      approval,
      signed,
      pqRequest,
      guard
    );
  // A classical exchange accepts only a classical grant (a version 3 one
  // covers keys it never bound), and never on a device that has seen the
  // account's PQ floor (ADR-024, Anti-downgrade).
  if (signed.statement[3] === 3) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval does not match this request. Cancel it and ask again.'
    );
  }
  if (pqFloorMarkers().load(ctx.userId)) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'Your account uses post-quantum protection, and this approval has none. Cancel it and ask again.'
    );
  }
  guard();
  const response = await ctx.api.account();
  guard();
  const current = response.current;
  if (!current) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'Encryption is not set up for this account.'
    );
  }
  const identityKey = fromBase64Url(current.identityKey);
  const chain = decodeChain(current);
  const pin = await ctx.store.loadPin(ctx.userId);
  guard();
  let list: VerifiedDeviceList;
  try {
    list = await verifyDeviceList(
      identityKey,
      chain,
      inDeviceListRealm(pin ? { pin } : {})
    );
    guard();
  } catch (error) {
    // A device re-approved after its identity was replaced pins the new one
    // only on the approver's signed word, below.
    if (!(pin && isE2eeError(error, 'context-mismatch'))) throw error;
    // The scan form authenticates only this device to the approver: the
    // approver's key would come from the very list being trusted, which a
    // server could fabricate together with a new identity. Replacing a
    // pinned identity needs the compare form, whose six digits authenticate
    // the approver here, or the new recovery key.
    if (!approval.approverKey) {
      await ctx.api.cancelApproval(approval.id).catch(() => undefined);
      await ctx.store.clearApprovalIfCurrent(ctx.userId, device.approval!.id);
      throw new EncryptionFlowError(
        'grant-invalid',
        'This device trusted different encryption keys, and a scanned approval cannot replace them. Enter the new recovery key here, or ask again and choose Compare codes on the other device.'
      );
    }
    list = await verifyDeviceList(identityKey, chain, inDeviceListRealm({}));
    guard();
  }
  // In the compare form the six digits authenticated the approver's key; in
  // the scan form only the approver checked us, so its key comes from the
  // device list, with the same first-sight trust as any fresh browser.
  let claimedApprover: Uint8Array;
  try {
    claimedApprover = decodeDeviceApprovalGrant(
      signed.statement
    ).approverKeyHash;
  } catch {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval is malformed.'
    );
  }
  const approverKey = approval.approverKey
    ? fromBase64Url(approval.approverKey)
    : list.devices.find((d) => sameBytes(d.signingKeyHash, claimedApprover))
        ?.signingKey;
  if (!approverKey) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approving device is not in your device list.'
    );
  }
  const grant = await verifyDeviceApprovalGrant(signed, approverKey).catch(
    () => {
      throw new EncryptionFlowError(
        'grant-invalid',
        'The approval was not signed by the approving device.'
      );
    }
  );
  guard();
  const pinned = list.entries[grant.headSequence];
  if (
    grant.userId !== ctx.userId ||
    grant.deviceId !== device.deviceId ||
    !sameBytes(
      grant.deviceKeysHash,
      await deviceKeysHash(device.signingPublicKey, device.unlockPublicKey)
    ) ||
    !sameBytes(grant.identityKeyHash, list.identityKeyHash) ||
    !pinned ||
    !sameBytes(pinned.hash, grant.headHash)
  ) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval does not match this device or its device list.'
    );
  }
  if (
    grant.certified &&
    !list.devices.some((d) => d.deviceId === device.deviceId)
  ) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'The approval claims a certification the device list does not hold.'
    );
  }
  guard();
  await persistDeviceList(ctx, list, {
    replaceIdentityFrom: device.approval?.pinAtRequest
  });
  return completeRequesterApproval(ctx, device, approval, grant, guard);
}

/**
 * The end of an approval on the new device, after its grant verified and
 * the list it names is pinned: the approver's contacts head, then the
 * request is cleared and the account reloaded.
 */
async function completeRequesterApproval(
  ctx: E2eeContext,
  device: StoredDevice,
  approval: E2eeApprovalRecord,
  grant: Pick<DeviceApprovalGrant, 'identityKeyHash' | 'contacts'>,
  guard: () => void
): Promise<EncryptionState> {
  guard();
  // ADR-024: the approver's newest contacts head arrives inside the
  // authenticated exchange, so this device cannot be shown an older list.
  // A version 1 grant (an older build) carries none: this device then
  // starts from the server's list, unconfirmed, like a passkey enrolment.
  if (grant.contacts) {
    const head = grant.contacts.head;
    const accepted = await contactPinsOf(ctx).advanceList(
      ctx.userId,
      {
        identityKeyHash: toHex(grant.identityKeyHash),
        sequence: head ? head.sequence : EMPTY_CONTACTS_SEQUENCE,
        entryHash: head ? toHex(head.entryHash) : EMPTY_CONTACTS_HASH,
        confirmed: grant.contacts.confirmed
      },
      { fromApproval: true }
    );
    guard();
    if (!accepted) {
      throw new EncryptionFlowError(
        'grant-invalid',
        'This device and the approving device have conflicting contacts lists. Approval could not be completed. Keep your existing keys and compare contacts on both devices.'
      );
    }
  }
  // Only now does this device count as enrolled (#2618): the request and
  // its `awaitingGrant` mark go in one write.
  await finishApprovalEnrollment(ctx, device.approval!.id, guard);
  guard();
  await ctx.api.cancelApproval(approval.id).catch(() => undefined);
  guard();
  const state = await loadEncryption(ctx);
  guard();
  return state;
}

/**
 * Clears this device's approval request `approvalId` once its grant was
 * accepted, together with the `awaitingGrant` mark that kept a listed
 * device pending until then. Another tab that finished first leaves
 * nothing to do.
 */
async function finishApprovalEnrollment(
  ctx: E2eeContext,
  approvalId: string,
  guard: () => void
): Promise<void> {
  const current = await ctx.store.loadDevice(ctx.userId);
  guard();
  if (current?.approval?.id !== approvalId) return;
  if (
    !(await ctx.store.replaceDeviceIfCurrent(current, {
      ...current,
      approval: null,
      awaitingGrant: false
    }))
  )
    throw new EncryptionFlowError(
      'invalid-request',
      'The approval changed in another tab. Refresh and try again.'
    );
}

/**
 * A recovery key or passkey enrolls a device whose approval never finished
 * (#2618): its open request is withdrawn, and the device counts as enrolled
 * by that credential, as a fresh browser enrolled by one would.
 */
async function endEnrollmentByCredential(
  ctx: E2eeContext,
  enrolled: Pick<
    StoredDevice,
    'deviceId' | 'signingPublicKey' | 'unlockPublicKey'
  >
): Promise<void> {
  const check = () => requireActiveKeyContext(ctx);
  // Only the device this credential enrolled (#2618): a view of another
  // device, replaced since in this or another tab, clears nothing.
  const same = (device: StoredDevice | null): device is StoredDevice =>
    !!device &&
    device.deviceId === enrolled.deviceId &&
    sameBytes(device.signingPublicKey, enrolled.signingPublicKey) &&
    sameBytes(device.unlockPublicKey, enrolled.unlockPublicKey);
  const changed = () =>
    new EncryptionFlowError(
      'invalid-request',
      'The device changed in another tab. Refresh and try again.'
    );
  let current = await ctx.store.loadDevice(ctx.userId);
  check();
  if (!same(current)) throw changed();
  if (current.approval) {
    await confirmApprovalCancellation(ctx.api, current.approval.id, check);
    current = await ctx.store.loadDevice(ctx.userId);
    check();
    if (!same(current)) throw changed();
  }
  if (current.awaitingGrant === false && !current.approval) return;
  if (
    !(await ctx.store.replaceDeviceIfCurrent(current, {
      ...current,
      approval: null,
      awaitingGrant: false
    }))
  )
    throw new EncryptionFlowError(
      'invalid-request',
      'The device changed in another tab. Refresh and try again.'
    );
}

/**
 * A version 3 approval on the new device (ADR-024, After the floor): the
 * grant must be version 3, hybrid signed by a certified, non-pending device
 * of the switched list, cover this device's four keys and carry the floor.
 * The floor marker it carries is persisted, so this device starts with it.
 */
async function finishHybridApproval(
  ctx: E2eeContext,
  device: StoredDevice,
  approval: E2eeApprovalRecord,
  signed: SignedStatement,
  pq: PqRequestKeys,
  guard: () => void
): Promise<EncryptionState> {
  const access = await pqApprovalOf(ctx);
  const markers = pqFloorMarkers();
  const known = markers.load(ctx.userId);
  const { markerBytes, storedMarker, verifyHybridApprovalGrant } =
    await import('./pqDeviceApproval');
  let list: VerifiedPqDeviceList;
  try {
    list = await access.verifiedList();
  } catch (error) {
    // As in the classical completion: a device re-approved after its
    // identity was replaced pins the new one only on the approver's signed
    // word, and only in the compare form, whose six digits authenticated
    // the approver's key. A scan authenticates only this device.
    const pin = await ctx.store.loadPin(ctx.userId);
    if (!(pin && isE2eeError(error, 'context-mismatch'))) throw error;
    if (!approval.approverKey) {
      await ctx.api.cancelApproval(approval.id).catch(() => undefined);
      await ctx.store.clearApprovalIfCurrent(ctx.userId, device.approval!.id);
      throw new EncryptionFlowError(
        'grant-invalid',
        'This device trusted different encryption keys, and a scanned approval cannot replace them. Enter the new recovery key here, or ask again and choose Compare codes on the other device.'
      );
    }
    guard();
    // Without the pin as the list's own check, but with it as the marked
    // identity's: a device-signed transition from the identity this
    // browser's floor marker names verifies only through that pin. Nothing
    // moves until the grant verifies below.
    list = await access.verifiedList({
      withoutPin: true,
      markedIdentityPin: pin
    });
  }
  guard();
  const { grantNamesOtherIdentity } = await import('./pqPostFloor');
  if (grantNamesOtherIdentity(signed.statement, list)) {
    // The identity was replaced while this device waited: the grant
    // certifies it under an identity that is no longer current.
    await ctx.api.cancelApproval(approval.id).catch(() => undefined);
    await ctx.store.clearApprovalIfCurrent(ctx.userId, device.approval!.id);
    throw new EncryptionFlowError(
      'grant-invalid',
      'Your account’s encryption keys were replaced while this device waited for approval. Ask again from a device that uses the new keys, or enter the new recovery key here.'
    );
  }
  const { grant, marker } = await verifyHybridApprovalGrant({
    userId: ctx.userId,
    signed,
    list,
    device: {
      deviceId: device.deviceId,
      keys: {
        signingKey: device.signingPublicKey,
        unlockKey: device.unlockPublicKey,
        pq: pqPublicKeys(pq)
      }
    },
    approverKey: approval.approverKey
      ? fromBase64Url(approval.approverKey, 65)
      : null,
    publicKey: (algorithm, keyHash) => access.publicKey(algorithm, keyHash),
    marker: known ? markerBytes(known) : null
  });
  guard();
  await persistDeviceList(
    ctx,
    list,
    { replaceIdentityFrom: device.approval?.pinAtRequest },
    undefined,
    () => {
      guard();
      markers.save(storedMarker(marker));
    }
  );
  return completeRequesterApproval(ctx, device, approval, grant, guard);
}

/** Withdraws this device's approval request. */
export async function cancelApprovalRequest(ctx: E2eeContext): Promise<void> {
  const device = await ctx.store.loadDevice(ctx.userId);
  if (!device?.approval) return;
  await confirmApprovalCancellation(ctx.api, device.approval.id);
  await ctx.store.clearApprovalIfCurrent(ctx.userId, device.approval.id);
}

// --- Device approval: the approving device --------------------------------

function requireUnlockedApprover(
  ctx: E2eeContext,
  account: AccountView
): { device: StoredDevice; unlocked: UnlockedAccount } {
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The account session ended.'
    );
  }
  const unlocked = unlockedAccount(ctx.userId);
  if (!account.device || account.deviceStatus !== 'certified') {
    throw new EncryptionFlowError(
      'not-certified',
      'Only a certified device can approve another one.'
    );
  }
  if (
    !unlocked ||
    unlocked.commitment !== toHex(account.list.head.accountKeyCommitment)
  ) {
    throw new EncryptionFlowError(
      'not-unlocked',
      'Unlock this device before approving another one.'
    );
  }
  return { device: account.device, unlocked };
}

function changedApproval(): never {
  throw new EncryptionFlowError(
    'commitment-mismatch',
    'The new device’s keys changed after it committed to them. Do not approve it.'
  );
}

function approvalBinding(approval: E2eeApprovalRecord) {
  try {
    if (
      typeof approval.id !== 'string' ||
      typeof approval.deviceId !== 'string' ||
      !approval.deviceId ||
      !approval.commitment
    )
      return changedApproval();
    return {
      id: approval.id,
      deviceId: approval.deviceId,
      signingKey: fromBase64Url(approval.signingKey, 65),
      unlockKey: fromBase64Url(approval.unlockKey, 65),
      pq: recordPqKeys(approval),
      commitment: fromBase64Url(approval.commitment, 32)
    };
  } catch {
    return changedApproval();
  }
}

function requireApprovalBinding(
  approval: E2eeApprovalRecord,
  exchange: CompareApproval
): void {
  const binding = approvalBinding(approval);
  if (
    binding.id !== exchange.id ||
    binding.deviceId !== exchange.deviceId ||
    !sameBytes(binding.signingKey, exchange.signingKey) ||
    !sameBytes(binding.unlockKey, exchange.unlockKey) ||
    !samePqKeys(binding.pq, exchange.pq) ||
    !sameBytes(binding.commitment, exchange.commitment)
  )
    changedApproval();
}

function requireCurrentComparison(
  ctx: E2eeContext,
  account: AccountView,
  exchange: CompareApproval
): void {
  requireActiveKeyContext(ctx);
  const { device } = requireUnlockedApprover(ctx, account);
  if (
    compareApprovals.get(comparisonId(ctx, exchange.id)) !== exchange ||
    exchange.approverId !== device.deviceId ||
    !sameBytes(exchange.approverKey, device.signingPublicKey)
  ) {
    throw new EncryptionFlowError(
      'approval-gone',
      'This comparison was started elsewhere. Start it again.'
    );
  }
}

function requireComparisonResponse(
  approval: E2eeApprovalRecord,
  exchange: CompareApproval
): void {
  if (
    !approval.approverKey ||
    !sameBytes(fromBase64Url(approval.approverKey, 65), exchange.approverKey) ||
    !approval.approverNonce ||
    !sameBytes(fromBase64Url(approval.approverNonce, 32), exchange.nonce)
  ) {
    throw new EncryptionFlowError(
      'approval-gone',
      'This comparison was started elsewhere. Start it again.'
    );
  }
}

/** Whether this page can resume the already-started comparison in the list. */
export function canResumeCompareApproval(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord
): boolean {
  if (approval.state !== 'responded' && approval.state !== 'revealed')
    return false;
  const exchange = compareApprovals.get(comparisonId(ctx, approval.id));
  if (!exchange) return false;
  try {
    exchange.assertActive();
    requireCurrentComparison(ctx, account, exchange);
    requireApprovalBinding(approval, exchange);
    requireComparisonResponse(approval, exchange);
    return true;
  } catch {
    return false;
  }
}

/** Pins before nonce release, or resumes an unchanged local comparison. */
export async function beginCompareApproval(
  ctx: E2eeContext,
  account: AccountView,
  approvalId: string
): Promise<E2eeApprovalRecord> {
  const { device } = requireUnlockedApprover(ctx, account);
  const guard = keyOperationGuard(ctx.userId, ctx.readScope);
  const sessionGuard = keyOperationGuard(ctx.userId);
  requireActiveKeyContext(ctx);
  const initial = { ...(await ctx.api.getApproval(approvalId)) };
  guard();
  requireActiveKeyContext(ctx);
  if (initial.id !== approvalId) changedApproval();
  const key = comparisonId(ctx, approvalId);
  let exchange = compareApprovals.get(key);
  if (exchange) {
    requireCurrentComparison(ctx, account, exchange);
    requireApprovalBinding(initial, exchange);
    try {
      exchange.assertActive();
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'AbortError')
        throw error;
      if (initial.state !== 'requested') {
        throw new EncryptionFlowError(
          'approval-gone',
          'This comparison ended when the account was locked. Use Scan code, or deny this request and ask again on the new device.'
        );
      }
      // Restart only under the current unlocked session. A failed send may
      // have reached the relay: preserve every pinned field and the original
      // response nonce even when the relay still reports `requested`.
      exchange = { ...exchange, assertActive: sessionGuard };
      compareApprovals.set(key, exchange);
    }
    if (initial.state === 'responded' || initial.state === 'revealed') {
      requireComparisonResponse(initial, exchange);
      return initial;
    }
  } else {
    exchange = {
      ...approvalBinding(initial),
      approverId: device.deviceId,
      approverKey: device.signingPublicKey.slice(),
      nonce: createApprovalNonce(),
      assertActive: sessionGuard
    };
    // Retain even if the response is lost: the relay may have seen the nonce.
    // Concurrent/duplicate starts must never replace this observation.
    compareApprovals.set(key, exchange);
  }
  exchange.assertActive();
  requireCurrentComparison(ctx, account, exchange);
  const response = await ctx.api.respondApproval(approvalId, {
    approverKey: b64(exchange.approverKey),
    approverNonce: b64(exchange.nonce)
  });
  guard();
  requireCurrentComparison(ctx, account, exchange);
  requireApprovalBinding(response, exchange);
  return response;
}

/**
 * The six digits for a revealed compare-form approval, after checking the
 * new device's revealed nonce against its commitment. Null until revealed.
 */
export async function approverComparisonCode(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord
): Promise<string | null> {
  approval = { ...approval };
  const guard = keyOperationGuard(ctx.userId, ctx.readScope);
  const exchange = compareApprovals.get(comparisonId(ctx, approval.id));
  if (!exchange) {
    throw new EncryptionFlowError(
      'approval-gone',
      'This comparison was started elsewhere. Start it again.'
    );
  }
  exchange.assertActive();
  requireCurrentComparison(ctx, account, exchange);
  requireApprovalBinding(approval, exchange);
  if (approval.state !== 'revealed') return null;
  requireComparisonResponse(approval, exchange);
  if (!approval.deviceNonce) {
    throw new EncryptionFlowError(
      'approval-gone',
      'This comparison was started elsewhere. Start it again.'
    );
  }
  const keys = await approvalBindingOf(
    exchange.signingKey,
    exchange.unlockKey,
    exchange.pq
  );
  const deviceNonce = fromBase64Url(approval.deviceNonce, 32);
  if (
    !(await verifyDeviceApprovalCommitment(
      keys,
      deviceNonce,
      exchange.commitment
    ))
  ) {
    changedApproval();
  }
  const code = await deviceApprovalCode({
    newDevicePublicKey: keys,
    approverPublicKey: exchange.approverKey,
    newDeviceNonce: deviceNonce,
    approverNonce: exchange.nonce
  });
  guard();
  requireCurrentComparison(ctx, account, exchange);
  return code;
}

/**
 * The account's device list as the server holds it now, verified to extend
 * `account`'s list under the same identity and key generation.
 */
async function currentDeviceList(
  ctx: E2eeContext,
  account: AccountView
): Promise<VerifiedDeviceList> {
  const current = (await ctx.api.account()).current;
  if (
    !current ||
    current.generation !== account.generation ||
    !sameBytes(fromBase64Url(current.identityKey), account.list.identityKey)
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'Your encryption keys changed since this page loaded. Reload and approve again.'
    );
  }
  const list = await verifyDeviceList(
    account.list.identityKey,
    decodeChain(current),
    inDeviceListRealm({ pin: account.list.pin })
  );
  await persistDeviceList(ctx, list, { verifiedAgainst: account.list.pin });
  return list;
}

export type ApprovalProof =
  | { readonly kind: 'scan'; readonly code: string }
  /** The user confirmed both screens show the same six digits. */
  | { readonly kind: 'compare' };

/**
 * Whether `approval` comes from a device already certified with exactly
 * these keys, asking again only to have its contacts head confirmed. Such
 * an approval needs no identity authorization.
 */
export function approvalIsReconfirmation(
  account: AccountView,
  approval: Pick<
    E2eeApprovalRecord,
    'deviceId' | 'signingKey' | 'unlockKey' | 'mlKemKey' | 'mlDsaKey'
  >
): boolean {
  // A version 3 request may be a pending device's upgrade, which certifies
  // its post-quantum keys: always confirmed with a credential.
  if (approval.mlKemKey || approval.mlDsaKey) return false;
  let signingKey: Bytes;
  let unlockKey: Bytes;
  try {
    signingKey = fromBase64Url(approval.signingKey);
    unlockKey = fromBase64Url(approval.unlockKey);
  } catch {
    return false;
  }
  return account.list.devices.some(
    (d) =>
      d.deviceId === approval.deviceId &&
      sameBytes(d.signingKey, signingKey) &&
      sameBytes(d.unlockKey, unlockKey)
  );
}

/**
 * Approves a new device once its keys are authenticated: by the scanned
 * full hash, or by a compare-form code the user confirmed. The approver
 * opens the identity key with a passkey or the recovery key, certifies the
 * device in a new entry and seals the account key to its unlock key, so an
 * approved device can always save (ADR-024 amendment 2026-11-16). Only a
 * device already certified with the same keys, asking to have its contacts
 * head confirmed, is approved without `authorization`. Either way the new
 * device receives a grant signed by this device naming the head to pin.
 */
export async function approveDevice(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord,
  proof: ApprovalProof,
  authorization: UnlockAuthorization | null
): Promise<EncryptionState> {
  if (authorization === null && !approvalIsReconfirmation(account, approval)) {
    throw new EncryptionFlowError(
      'certification-required',
      'Confirm with your passkey or recovery key to approve this device.'
    );
  }
  return approveDeviceWith(
    operationContext(ctx),
    account,
    approval,
    proof,
    authorization
  );
}

/**
 * Whether a scanned code or approval link names exactly the keys of this
 * approval request. The link a phone's camera opened is matched this way
 * before it is offered for approval; `approveDevice` checks it again.
 */
export async function approvalMatchesScanCode(
  approval: Pick<
    E2eeApprovalRecord,
    'signingKey' | 'unlockKey' | 'mlKemKey' | 'mlDsaKey'
  >,
  code: string
): Promise<boolean> {
  const scanned = parseScanCode(code);
  if (!scanned) return false;
  try {
    return await verifyScannedDeviceKey(
      await approvalBindingOf(
        fromBase64Url(approval.signingKey),
        fromBase64Url(approval.unlockKey),
        recordPqKeys(approval)
      ),
      scanned
    );
  } catch {
    return false;
  }
}

/**
 * The read-only approval the product no longer offers: the account key is
 * sealed for the device without certifying it, so it can read but not
 * save. Kept only to build legacy fixtures until the Worker stops accepting
 * read-only grants (L11 plan, T1); readers of existing read-only devices
 * are unchanged.
 */
export function legacyApproveReadOnly(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord,
  proof: ApprovalProof
): Promise<EncryptionState> {
  return approveDeviceWith(ctx, account, approval, proof, null);
}

async function approveDeviceWith(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord,
  proof: ApprovalProof,
  authorization: UnlockAuthorization | null
): Promise<EncryptionState> {
  approval = { ...approval };
  const { device, unlocked } = requireUnlockedApprover(ctx, account);
  const started = compareApprovals.get(comparisonId(ctx, approval.id));
  const exchange =
    started?.approverId === device.deviceId ? started : undefined;
  const guard = keyOperationGuard(ctx.userId, ctx.readScope);
  const assertComparison = () => {
    // Every approval, scanned or compared, ends at a lock.
    guard();
    if (!exchange) return;
    // A fresh full-hash scan authenticates independently of the old nonce.
    // Its current operation must still preserve the pin and session lifetime.
    requireCurrentComparison(ctx, account, exchange);
    requireApprovalBinding(approval, exchange);
  };
  assertComparison();
  const signingKey = fromBase64Url(approval.signingKey);
  const unlockKey = fromBase64Url(approval.unlockKey);
  let pqRequest: PqRequestKeys | null;
  try {
    pqRequest = recordPqKeys(approval);
  } catch {
    changedApproval();
  }
  if (proof.kind === 'scan') {
    const scanned = parseScanCode(proof.code);
    if (
      !scanned ||
      !(await verifyScannedDeviceKey(
        await approvalBindingOf(signingKey, unlockKey, pqRequest),
        scanned
      ))
    ) {
      throw new EncryptionFlowError(
        'scan-mismatch',
        'That code does not match the device asking for approval. Do not approve it.'
      );
    }
  } else if ((await approverComparisonCode(ctx, account, approval)) === null) {
    throw new EncryptionFlowError(
      'approval-gone',
      'Compare the codes before approving.'
    );
  }
  assertComparison();
  // After the floor every approval is version 3 (ADR-024, After the
  // floor); before it a version 3 request cannot be answered as it needs.
  const switched = await switchedApproverList(ctx);
  assertComparison();
  if (switched)
    return approveHybridDevice(ctx, account, approval, switched, {
      device,
      signingKey,
      unlockKey,
      pq: pqRequest,
      authorization,
      exchange,
      assertComparison
    });
  if (pqRequest) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The device asking to join expects post-quantum protection, which your account has not turned on. Ask again from that device.'
    );
  }
  let list = account.list;
  let certified = false;
  let sealedAccountKey: string | undefined;
  // Open only while this approval runs (`afterIdentityKey` below).
  let identityKey: CryptoKey | null = null;
  // A device already certified with exactly these keys asks again to have
  // its contacts head confirmed (ADR-024, verified pins): approve it as
  // certified, with no new certification and no sealed account key. (With
  // the recovery key the branch below finds it in the current list.)
  if (
    !authorization &&
    list.devices.some(
      (d) =>
        d.deviceId === approval.deviceId &&
        sameBytes(d.signingKey, signingKey) &&
        sameBytes(d.unlockKey, unlockKey)
    )
  ) {
    certified = true;
  }
  if (authorization) {
    // An earlier attempt may have certified the device and then failed
    // before `completeApproval` reached the Worker. Resume from the current
    // list with that certification instead of conflicting on a second append.
    const current = await currentDeviceList(ctx, account);
    const listed = current.devices.find(
      (d) => d.deviceId === approval.deviceId
    );
    if (listed) {
      if (
        !sameBytes(listed.signingKey, signingKey) ||
        !sameBytes(listed.unlockKey, unlockKey)
      ) {
        throw new EncryptionFlowError(
          'key-mismatch',
          'The device list already holds different keys for this device. Do not approve it.'
        );
      }
      list = current;
      certified = true;
    } else if (!sameBytes(current.headHash, account.list.headHash)) {
      // A newer entry may have rotated the account key, and this view's
      // wraps would seal the old one to the new device.
      throw new EncryptionFlowError(
        'key-mismatch',
        'Your device list changed since this page loaded. Reload and approve again.'
      );
    }
  }
  if (authorization && !certified) {
    const { identityPrivateKey, accountKey } = await openIdentity(
      ctx,
      account,
      authorization
    );
    const entry = nextDeviceListEntry(list, {
      issuedAt: now(ctx),
      addDevices: [
        {
          deviceId: approval.deviceId,
          label: approval.label,
          signingKey,
          unlockKey,
          addedAt: now(ctx)
        }
      ]
    });
    identityKey = identityPrivateKey;
    const signed = await signClassicalDeviceListEntry(
      identityPrivateKey,
      entry
    );
    const wrapped = await sealKey(unlockKey, accountKey, {
      purpose: 'account-key',
      userId: ctx.userId,
      method: 'device',
      unlockId: approval.deviceId
    });
    accountKey.fill(0);
    assertComparison();
    const response = await writeRequest(ctx, () =>
      ctx.api.appendDeviceList({
        generation: account.generation,
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps: [
          {
            purpose: 'account-key',
            targetId: approval.deviceId,
            wrapped: b64(wrapped)
          }
        ]
      })
    );
    list = await acceptWrite(ctx, response, {
      identityKey: list.identityKey,
      pin: list.pin,
      written: signed.entry
    });
    certified = true;
  } else if (!certified) {
    assertComparison();
    sealedAccountKey = b64(
      await sealKey(unlockKey, unlocked.accountKey, {
        purpose: 'account-key',
        userId: ctx.userId,
        method: 'device-approval',
        unlockId: approval.deviceId
      })
    );
  }
  refuseClassicalAfterFloor(ctx.userId, 'a device approval grant', list);
  const grant = await signDeviceApprovalGrant(device.signing.privateKey, {
    userId: ctx.userId,
    deviceKeysHash: await deviceKeysHash(signingKey, unlockKey),
    deviceId: approval.deviceId,
    identityKeyHash: list.identityKeyHash,
    headSequence: list.head.sequence,
    headHash: list.headHash,
    certified,
    approverKeyHash: await publicKeyHash(device.signingPublicKey),
    issuedAt: now(ctx),
    contacts: await approverContactsHead(ctx, list)
  });
  assertComparison();
  await writeRequest(ctx, () =>
    ctx.api.completeApproval(approval.id, {
      grant: {
        statement: b64(grant.statement),
        signature: b64(grant.signature)
      },
      ...(sealedAccountKey ? { sealedAccountKey } : {})
    })
  );
  if (compareApprovals.get(comparisonId(ctx, approval.id)) === exchange) {
    compareApprovals.delete(comparisonId(ctx, approval.id));
  }
  const next = await loadEncryption(ctx);
  // The approved device is certified now, so a renewal names it too.
  if (identityKey) await afterIdentityKey(ctx, next, identityKey);
  return next;
}

/**
 * What a version 3 approval reads and writes of a switched account: the
 * context's own (tests, other hosts), else this page's over the real
 * Worker. Loads the post-quantum code.
 */
async function pqApprovalOf(ctx: E2eeContext): Promise<PqApprovalAccess> {
  return (
    ctx.pqApproval ??
    (await import('./pqApprovalPage')).pagePqApprovalAccess(ctx)
  );
}

/**
 * The approving account's list when it has switched (its PQ floor), else
 * null. Without the post-quantum access (the switch closed) an account this
 * device has seen switch is refused rather than approved classically.
 */
async function switchedApproverList(
  ctx: E2eeContext
): Promise<VerifiedPqDeviceList | null> {
  const marker = pqFloorMarkers().load(ctx.userId);
  // Without a marker this browser has not seen the account switch: a
  // classical approval loads no post-quantum code.
  const list =
    ctx.pqApproval || marker
      ? await (await pqApprovalOf(ctx)).verifiedList()
      : null;
  if (list?.floor) return list;
  if (marker) {
    throw new EncryptionFlowError(
      'invalid-request',
      'Your account uses post-quantum protection. Reload this page and approve again.'
    );
  }
  return null;
}

/**
 * A version 3 approval by this device (ADR-024, After the floor): the
 * request must carry the new device's PQ keys; this device must be
 * certified with its own; the new device (or a pending device returning)
 * is certified in a hybrid-signed version 4 entry and receives K₂ by
 * Seal 2 only; the grant is version 3, hybrid signed by this device's
 * pair. Nothing is ever sealed with Seal 1 here.
 */
async function approveHybridDevice(
  ctx: E2eeContext,
  account: AccountView,
  approval: E2eeApprovalRecord,
  list: VerifiedPqDeviceList,
  input: {
    readonly device: StoredDevice;
    readonly signingKey: Bytes;
    readonly unlockKey: Bytes;
    readonly pq: PqRequestKeys | null;
    readonly authorization: UnlockAuthorization | null;
    readonly exchange: CompareApproval | undefined;
    readonly assertComparison: () => void;
  }
): Promise<EncryptionState> {
  const access = await pqApprovalOf(ctx);
  const { device, assertComparison } = input;
  const pqApproval = await import('./pqDeviceApproval');
  const pqKeys = await import('./pqDeviceKeys');
  const keys = {
    signingKey: input.signingKey,
    unlockKey: input.unlockKey,
    pq: input.pq ? pqPublicKeys(input.pq) : null
  };
  const own = await pqKeys.loadPqDeviceKeys(ctx, device);
  if (!own) {
    throw new EncryptionFlowError(
      'not-certified',
      'This device has no post-quantum keys. Approve from an upgraded device.'
    );
  }
  await pqApproval.requireHybridApprover(
    list,
    {
      signingPublicKey: device.signingPublicKey,
      mlDsaPublicKey: own.mlDsaPublicKey
    },
    { keys }
  );
  const request = {
    deviceId: approval.deviceId,
    label: approval.label,
    keys: { ...keys, pq: keys.pq! }
  };
  const certification = await pqApproval.hybridCertification(
    list,
    request,
    now(ctx),
    { assertActive: assertComparison }
  );
  let current = list;
  if (certification.kind === 'append') {
    if (!input.authorization) {
      throw new EncryptionFlowError(
        'certification-required',
        'Confirm with your passkey or recovery key to approve this device.'
      );
    }
    // The approval's guard reaches each key the credential opens, both
    // signature halves and the Seal 2 wrap after them.
    assertComparison();
    const opened = await access.openHybridIdentity(
      account,
      input.authorization,
      assertComparison
    );
    try {
      const { signed, wrapped } = await pqApproval.signHybridCertification(
        ctx.userId,
        request,
        certification.entry,
        withGuard(opened.identity, assertComparison),
        opened.accountKey
      );
      assertComparison();
      current = await access.appendHybrid({
        generation: account.generation,
        signed,
        wraps: [
          { purpose: 'account-key', targetId: approval.deviceId, wrapped }
        ],
        records: certification.records
      });
    } finally {
      opened.accountKey.fill(0);
      // A host-held key (desktop) has no seed here to zero.
      if (opened.identity.mlDsaSeed instanceof Uint8Array)
        opened.identity.mlDsaSeed.fill(0);
    }
  }
  const contacts = await approverContactsHead(ctx, current);
  // After the contacts read: a lock meanwhile opens no stored seed. The
  // seeds' decryption (or the host call) runs under the guard too.
  assertComparison();
  const ownKeys = await pqKeys.openPqDevicePrivateKeys(ctx, device, own, {
    assertActive: assertComparison
  });
  let grant: SignedStatement;
  try {
    grant = await pqApproval.signHybridApprovalGrant(
      ctx.userId,
      current,
      request,
      {
        signingPublicKey: device.signingPublicKey,
        mlDsaPublicKey: own.mlDsaPublicKey,
        signer: pqKeys.hybridDeviceSigningKey(device, ownKeys, assertComparison)
      },
      contacts,
      now(ctx)
    );
  } finally {
    ownKeys.wipe();
  }
  assertComparison();
  // No `sealedAccountKey`: K₂ reaches the device only through its Seal 2
  // wrap in the certifying entry.
  await writeRequest(ctx, () =>
    ctx.api.completeApproval(approval.id, {
      grant: {
        statement: b64(grant.statement),
        signature: b64(grant.signature)
      }
    })
  );
  if (compareApprovals.get(comparisonId(ctx, approval.id)) === input.exchange) {
    compareApprovals.delete(comparisonId(ctx, approval.id));
  }
  return loadEncryption(ctx);
}

/**
 * The newest contacts head this approving browser accepted under `list`'s
 * identity, for the grant. With none (it never loaded the list under this
 * identity) the grant says so, unconfirmed: the approved device then
 * starts from the server's list, as a passkey enrolment does.
 */
async function approverContactsHead(
  ctx: E2eeContext,
  list: VerifiedDeviceList
): Promise<DeviceApprovalContactsHead> {
  const stored = await contactPinsOf(ctx).readList(ctx.userId);
  if (!stored || stored.identityKeyHash !== toHex(list.identityKeyHash)) {
    return { head: null, confirmed: false };
  }
  if (stored.pendingApproval) {
    throw new EncryptionFlowError(
      'grant-invalid',
      'Check the newest contacts list in Settings › Encryption › Contacts before approving another device. An earlier approval head is still unresolved.'
    );
  }
  return {
    head:
      stored.sequence === EMPTY_CONTACTS_SEQUENCE
        ? null
        : { sequence: stored.sequence, entryHash: fromHex(stored.entryHash) },
    confirmed: stored.confirmed
  };
}

/** Refuses a pending request from the approving side. */
export async function denyApproval(
  ctx: E2eeContext,
  approvalId: string
): Promise<void> {
  compareApprovals.delete(comparisonId(ctx, approvalId));
  await ctx.api.cancelApproval(approvalId);
}

/**
 * What the post-floor flows (`pqPostFloor.ts`, loaded lazily) share with
 * this module. Not for other callers.
 */
export const postFloorInternals = {
  afterIdentityKey,
  listed,
  persistDeviceList,
  pinEmptyContacts,
  requireActiveKeyContext,
  openDeviceAccountKey
};
