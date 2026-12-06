/**
 * The commit phase of an account's post-quantum switch, per-credential
 * migration and the read-only historical unlock (ADR-024 amendment
 * 2026-12-02, stage b: Per-account switch and the PQ floor; Per-credential
 * migration; Anti-downgrade). Behind `E2EE_PQ_SWITCH_ENABLED`, which every
 * Seal 2 write here checks: the ADR forbids writing any Seal 2 record until
 * all five of its open issues for stage (b) are closed.
 *
 * - `commitPqSwitch` takes a `PreparedPqSwitch` (the prepare phase:
 *   recovery key verified first, every project caught up and its K₁ wraps
 *   read back) and, in one device-list append, writes the account's PQ
 *   floor: the identity's new ML-DSA-65 half, the version 4 floor entry
 *   (hybrid signed; certifying the identity ML-DSA key, every announced
 *   device's PQ keys and each credential migrated in the ceremony; naming
 *   the contacts inner head and the historical wraps), the rotation to K₂
 *   delivered only by Seal 2 to certified PQ keys, `previous-account-key`
 *   K₁ under K₂, and the identity's two halves sealed with Seal 2 to each
 *   migrated target. Nothing is appended until a recovery test opens the
 *   staged Seal 2 records from scratch.
 * - `migratePqCredential` migrates one more passkey after the floor, in a
 *   ceremony with its own secret and a migrated credential's identity.
 * - `openHistoricalAccount` is the one Seal 1 read the floor admits: an
 *   un-migrated credential's retained `account-key` record, K₁, checked
 *   against the last pre-floor entry, read-only and never the identity.
 *   `historicalProjectKeys` states what it reaches (open issue 4).
 * - `verifyAccountDeviceListPq` and the Seal checks are the receive side of
 *   anti-downgrade, used by `accountKeys.ts` through a dynamic import, so a
 *   classical account never loads ML-KEM or ML-DSA.
 *
 * This module imports `@openzcad/crypto/post-quantum` statically; nothing
 * on a page's start path imports it statically.
 */

import {
  accountKeyCommitment,
  accountKeySequence,
  accountKeySequences,
  decodeDeviceListEntry,
  deviceListEntryHash,
  exportPrivateKey,
  exportPublicKey,
  fromBase64Url,
  fromHex,
  generateEncryptionKeyPair,
  generateSymmetricKey,
  importEncryptionPrivateKey,
  importSigningPrivateKey,
  isE2eeError,
  nextDeviceListEntry,
  openSealedKey,
  primitivesFor,
  publicKeyHash,
  publicKeyOfPrivateKey,
  toBase64Url,
  toHex,
  unwrapKey,
  wrapKey,
  type Bytes,
  type DeviceListPin,
  type GuardOptions,
  type SignedDeviceListEntry,
  type UnlockTarget,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import {
  IDENTITY_TRANSITION_VERSION_2,
  SEAL_VERSION_2,
  certifiedPqDevice,
  decodeHybridIdentityTransition,
  decodePqDeviceListEntry,
  checkHistoricalAccountKey,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  historicalWrapHash,
  isPqDeviceListEntry,
  mlDsa65PublicKey,
  mlKem768PublicKey,
  openSealedKeyV2,
  pqPublicKeyHash,
  sealKeyV2,
  signPqDeviceListEntry,
  unwrapUnlockTargetKeyV2,
  verifyHistoricalWrap,
  verifyPqDeviceList,
  verifyPqKeyAnnouncement,
  verifyPqPublicKeyRecord,
  wrapUnlockTargetKeyV2,
  type PqContactsHead,
  type PqDeviceKeyHashes,
  type PqDeviceListEntry,
  type PqFloorMarker,
  type PqIdentityReplacement,
  type PqKeyAlgorithm,
  type PqListedDevice,
  type PqUnlockTarget,
  type SealV2Context,
  type SealV2Recipient,
  type UnlockTargetKeyV2Context,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountKeyHistoryInput,
  E2eeAccountKeyHistoryRecord,
  E2eeAccountResponse,
  E2eeAppendDeviceListRequest,
  E2eeConfigResponse,
  E2eeIdentityRecord,
  E2eeReplacedIdentityRecord,
  E2eeSignedStatementRecord,
  E2eeWrapInput,
  E2eeWrapPurpose,
  E2eeWrapRecord
} from '@openzcad/shared';
import { inDeviceListRealm } from '../deploymentRealm';
import {
  EncryptionFlowError,
  loadEncryption,
  operationContext,
  writeRequest,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from './accountKeys';
import type { ContactsApi } from './contacts';
import { DeviceListPinConflict, type StoredDevice } from './deviceStore';
import {
  forgetHistoricalKey,
  heldHistoricalKey,
  holdHistoricalKey,
  type HistoricalAccess
} from './historicalAccess';
import type { AccountRecordWriteSigner } from './accountRecordSigning';
import type { ProjectGroupAccount } from './projectGroups';
import type {
  PreferencePinStore,
  ProjectPreferenceApi
} from './projectPreferences';
import type { PreparedPqSwitch } from './pqSwitchPrepare';
import {
  PqDowngradeError,
  pqFloorMarkers,
  recordPqFloorMarker,
  type PqFloorMarkerStore,
  type StoredPqFloorMarker
} from './pqFloorMarker';
import {
  beforeAccountKeyRotation,
  clearCachedAccountKeys,
  keyOperationGuard,
  rememberUnlockedAccount,
  unlockedAccount,
  type UnlockedAccount
} from './unlockedKeys';

const b64 = toBase64Url;
const sameBytes = (a: Uint8Array, b: Uint8Array) => toHex(a) === toHex(b);

// --- Errors ------------------------------------------------------------------

export type PqSwitchErrorCode =
  /** `E2EE_PQ_SWITCH_ENABLED` is off for this account. */
  | 'disabled'
  /** The preparation is for another account, list head or K₁, or has gaps. */
  | 'stale-preparation'
  /** The existing recovery key was not presented (ADR open issue 5). */
  | 'recovery-key-required'
  /** The staged records did not open from scratch: nothing was committed. */
  | 'recovery-test-failed'
  /** The account has already switched. */
  | 'already-switched'
  /** The account has not switched. */
  | 'not-switched'
  /** The contacts list kept changing while the floor was restaged. */
  | 'contacts-conflict'
  /**
   * The credential was not migrated: it has only the historical unlock
   * (`openHistoricalAccount`), and re-enrollment needs a migrated one.
   */
  | 'historical-only'
  /** The credential is migrated or no historical wrap names it. */
  | 'no-historical-unlock'
  /** A migrated credential is needed in the same session. */
  | 'migrated-credential-required'
  /** A record the floor forbids on receive (Seal 1, version 1). */
  | 'downgrade';

export class PqSwitchError extends Error {
  constructor(
    readonly code: PqSwitchErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'PqSwitchError';
  }
}

/**
 * The switch's append was sent and may have been stored, but the commit
 * cannot say: the answer never came (a dropped connection, a timeout, a
 * server error, a native transport that rejected without a status, an
 * abort after the request left), or it came (`stored`) and a step after it
 * failed on this device, a lock included. Only a read-back that verifies
 * the floor (`readBackPqSwitch`), or the Worker refusing a later attempt,
 * settles it.
 */
export class PqSwitchUnansweredError extends Error {
  constructor(
    /** The Worker answered the append: the floor is stored. */
    readonly stored: boolean,
    override readonly cause: unknown
  ) {
    super(
      stored
        ? 'The switch was stored, but this device could not finish it.'
        : 'The connection dropped before the server answered.'
    );
    this.name = 'PqSwitchUnanswered';
  }
}

/**
 * Whether a failed append was certainly not stored: refused by the Worker
 * with a 4xx (but a timeout), or stopped here before it was dispatched (an
 * abort, a lock, the session ending). Anything else may have reached the
 * Worker, whatever shape the transport rejected with (the macOS host
 * rejects with a string), an abort after dispatch included: Offline mode
 * aborts the shared cloud signal of a request already sent.
 */
function appendRefused(error: unknown, dispatched: boolean): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'AbortError' || name === 'EncryptionFlowError')
    return !dispatched;
  if (name !== 'E2eeApiError') return false;
  const status = (error as { status?: unknown }).status;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 408
  );
}

// --- The flag ----------------------------------------------------------------

/**
 * Whether the Worker opens the post-quantum switch to this account
 * (`E2EE_PQ_SWITCH_ENABLED`; `/api/e2ee/config` reports `pqSwitchEnabled`).
 * Anything but a clear yes is no.
 */
export async function pqSwitchEnabled(api: {
  config(): Promise<E2eeConfigResponse>;
}): Promise<boolean> {
  try {
    const config = await api.config();
    return config.enabled === true && config.pqSwitchEnabled === true;
  } catch {
    return false;
  }
}

/**
 * The commit (the only write that creates a floor) calls this first. A
 * switched account's own Seal 2 writes do not: closing the rollout never
 * pushes it back to classical writes (see `migratePqCredential`).
 */
async function requirePqSwitchEnabled(api: {
  config(): Promise<E2eeConfigResponse>;
}): Promise<void> {
  if (!(await pqSwitchEnabled(api))) {
    throw new PqSwitchError(
      'disabled',
      'Post-quantum protection is not available for this account yet.'
    );
  }
}

// --- The prepare phase's contract ----------------------------------------------

export type { PreparedPqSwitch };

/** `PQ_SWITCH_PREPARE_VERSION`, kept literal so this chunk never loads the prepare phase. */
const PREPARE_VERSION = 1;

/**
 * The commit extends exactly what preparation read: the same identity and
 * device-list head, the same K₁, every project committable. A `gap` blocks
 * it; a `not-covered` project needs the user's acknowledgement first. The
 * contacts head is read again at commit (it may move), not taken from the
 * preparation.
 */
function requireFreshPreparation(
  prepared: PreparedPqSwitch,
  account: AccountView,
  acknowledgedNotCovered: boolean
): void {
  const stale = (why: string): never => {
    throw new PqSwitchError('stale-preparation', why);
  };
  if (prepared?.version !== PREPARE_VERSION) {
    stale('This preparation is from another version. Prepare again.');
  }
  if (prepared.recovery?.verified !== true) {
    stale('The recovery key was not verified first.');
  }
  if (
    prepared.userId !== account.userId ||
    prepared.generation !== account.generation ||
    !sameBytes(
      prepared.deviceListHead.identityKeyHash,
      account.list.identityKeyHash
    )
  ) {
    stale('The preparation is for another account or identity.');
  }
  const head = account.list.entries.at(-1)!;
  if (
    prepared.deviceListHead.sequence !== head.entry.sequence ||
    !sameBytes(prepared.deviceListHead.entryHash, head.hash)
  ) {
    stale('The device list changed after preparation. Prepare again.');
  }
  if (
    prepared.preSwitchKey.generation !== account.generation ||
    prepared.preSwitchKey.keySequence !==
      accountKeySequences(account.list).at(-1) ||
    !sameBytes(
      prepared.preSwitchKey.commitment,
      account.list.head.accountKeyCommitment
    )
  ) {
    stale('The account key changed after preparation. Prepare again.');
  }
  for (const project of prepared.projects) {
    if (project.outcome === 'gap') {
      stale(`Project ${project.projectId} still has a gap in its keys.`);
    }
    if (project.outcome === 'not-covered' && !acknowledgedNotCovered) {
      stale(
        'Some projects are not covered; confirm them before switching (only migrated credentials will read their later changes).'
      );
    }
  }
  if (prepared.ready !== true) {
    stale('Preparation did not finish. Prepare again.');
  }
}

// --- Wire shapes (the Worker side is waves 3A and 3B) ----------------------------

/** A post-quantum public-key record as the Worker serves it. */
export interface PqPublicKeyRecordText {
  /** Lowercase hex `pqPublicKeyHash`. */
  readonly keyHash: string;
  /** base64url `encodePqPublicKeyRecord`. */
  readonly record: string;
}

/** What a switched identity's record carries beside its entries. */
export interface PqIdentityKeys {
  readonly announcements: readonly {
    readonly deviceId: string;
    readonly statement: string;
    readonly signature: string;
  }[];
  readonly keys: readonly PqPublicKeyRecordText[];
}

/**
 * An identity record as the Worker answers it after migration 0075: beside
 * a version 2 transition, `replaced` carries the replaced generation's full
 * signed chain and stored PQ key records (`E2eeReplacedIdentityRecord`), so
 * a marked client can find the signer's keys and check a device signer
 * through its pin.
 */
export type PqIdentityRecord = E2eeIdentityRecord & { pq?: PqIdentityKeys };

/** `POST /api/e2ee/device-list` with a version 4 entry. */
export interface E2eePqDeviceListAppendRequest extends E2eeAppendDeviceListRequest {
  /** base64url records of every PQ public key the entry certifies anew. */
  pqKeys?: string[];
  /**
   * The floor only: hex `entry_hash` of the stored contacts head row (the
   * sealed outer record whose inner entry the floor names), or null for an
   * empty list. The Worker fences the floor on it (ADR open issue 1).
   */
  contactsRecordHash?: string | null;
}

/** The Worker's refusal when the contacts list moved (wave 3A). */
export const CONTACTS_CONFLICT_CODE = 'E2EE_CONTACTS_CONFLICT';
/** The Worker's refusal when a retained historical wrap moved (wave 3B). */
export const HISTORICAL_WRAP_CONFLICT_CODE = 'E2EE_HISTORICAL_WRAP_CONFLICT';
/**
 * The Worker's refusal of a floor the deployment has not opened to this
 * account (`E2EE_PQ_SWITCH_ENABLED` and its canary list): the rollout was
 * paused, or the account removed from it, after this page read the config.
 */
export const PQ_SWITCH_CLOSED_CODE = 'E2EE_PQ_SWITCH_CLOSED';

/**
 * The contacts list as the floor names it: its inner head (sequence and
 * inner entry hash, what pins name) and the stored outer head record.
 */
export interface PqContactsFence {
  readonly head: PqContactsHead | null;
  /** Lowercase hex `entry_hash` of the stored head row; null when empty. */
  readonly recordHash: string | null;
}

/**
 * Reads the fence from the account's own verified contacts list, through
 * `contactsApi` (the page's default when absent).
 */
export async function readPqContactsFence(
  ctx: E2eeContext,
  account: AccountView,
  contactsApi?: ContactsApi
): Promise<PqContactsFence> {
  const contacts = await import('./contacts');
  const book = await contacts.loadContacts(
    contacts.contactsContext(ctx, contactsApi),
    account
  );
  const list = book.list;
  if (!list) return { head: null, recordHash: null };
  if (!list.sealed) {
    throw new PqSwitchError(
      'contacts-conflict',
      'Your contacts list must be resealed before switching. Open Contacts once and try again.'
    );
  }
  return {
    head: { sequence: list.head.sequence, entryHash: list.headHash },
    recordHash: toHex(list.sealed.recordHash)
  };
}

function apiCode(error: unknown): string | undefined {
  return (error as { code?: unknown } | null)?.code as string | undefined;
}

// --- Credentials and targets ----------------------------------------------------

/** A credential presented in this ceremony, with its secret. */
export type PqCredential =
  | { readonly kind: 'recovery-key'; readonly secret: Uint8Array }
  | {
      readonly kind: 'passkey';
      readonly targetId: string;
      readonly secret: Uint8Array;
    };

function targetMethod(target: Pick<UnlockTarget, 'kind'>) {
  return target.kind === 'recovery-key'
    ? ('recovery-key' as const)
    : ('passkey-prf' as const);
}

function targetOf(
  list: VerifiedDeviceList,
  credential: PqCredential
): UnlockTarget {
  const target =
    credential.kind === 'recovery-key'
      ? list.unlockTargets.find((t) => t.kind === 'recovery-key')
      : list.unlockTargets.find(
          (t) => t.kind === 'passkey' && t.targetId === credential.targetId
        );
  if (!target) {
    throw new EncryptionFlowError(
      credential.kind === 'passkey' ? 'wrong-passkey' : 'wrong-recovery-key',
      credential.kind === 'passkey'
        ? 'That passkey is not certified for this identity.'
        : 'This identity has no recovery key.'
    );
  }
  return target;
}

function wrapBytes(
  wraps: readonly Pick<E2eeWrapRecord, 'purpose' | 'targetId' | 'wrapped'>[],
  purpose: E2eeWrapPurpose,
  targetId: string
): Bytes {
  const wrap = wraps.find(
    (w) => (w.purpose as string) === purpose && w.targetId === targetId
  );
  if (!wrap) {
    throw new EncryptionFlowError(
      'missing-wrap',
      `The server has no ${purpose} for ${targetId}.`
    );
  }
  return fromBase64Url(wrap.wrapped);
}

/**
 * A credential's classical target: its `unlock-target-key` version 1 wrap
 * opened with the secret, checked against the certified public key. The
 * PKCS #8 bytes are the caller's to zero.
 */
async function openClassicalTarget(
  userId: string,
  list: VerifiedDeviceList,
  wraps: readonly E2eeWrapRecord[],
  target: UnlockTarget,
  secret: Uint8Array,
  /**
   * The operation's guard: throws to stop. The unwrap and the public-key
   * check run their primitives under it (`GuardOptions`).
   */
  assertActive?: () => void
): Promise<Bytes> {
  const guard: GuardOptions = assertActive ? { assertActive } : {};
  let pkcs8: Bytes;
  try {
    pkcs8 = await unwrapKey(
      secret,
      wrapBytes(wraps, 'unlock-target-key', target.targetId),
      {
        purpose: 'unlock-target-key',
        userId,
        method: targetMethod(target),
        unlockId: target.targetId,
        identityKeyHash: toHex(list.identityKeyHash)
      },
      guard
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
  let publicKey: Bytes;
  try {
    publicKey = await publicKeyOfPrivateKey(pkcs8, 'ECDH', guard);
  } catch (error) {
    pkcs8.fill(0);
    throw error;
  }
  if (!sameBytes(publicKey, target.publicKey)) {
    pkcs8.fill(0);
    throw new EncryptionFlowError(
      'key-mismatch',
      'The unlock target does not match the device list.'
    );
  }
  return pkcs8;
}

function v2Context(
  userId: string,
  list: Pick<VerifiedDeviceList, 'identityKeyHash'>,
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
    identityKeyHash: toHex(list.identityKeyHash),
    identityMlDsaKeyHash: toHex(identityMlDsaKeyHash),
    floorEntryHash: toHex(floorEntryHash)
  };
}

function sealContext(
  purpose: 'account-key' | 'identity-key' | 'identity-pq-key',
  userId: string,
  method: 'device' | 'recovery-key' | 'passkey-prf' | 'device-approval',
  unlockId: string
): SealV2Context {
  return { purpose, userId, method, unlockId } as SealV2Context;
}

// --- Device-list verification (receive side) -------------------------------------

/** A marker as the library takes it. */
function markerBytes(marker: StoredPqFloorMarker): PqFloorMarker {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: fromHex(marker.floorEntryHash),
    identityKeyHash: fromHex(marker.identityKeyHash),
    identityMlDsaKeyHash: fromHex(marker.identityMlDsaKeyHash)
  };
}

export function markerText(marker: PqFloorMarker): StoredPqFloorMarker {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: toHex(marker.floorEntryHash),
    identityKeyHash: toHex(marker.identityKeyHash),
    identityMlDsaKeyHash: toHex(marker.identityMlDsaKeyHash)
  };
}

const isVersion4 = (entry: Uint8Array) => entry[3] === 4;

/**
 * A stored PQ public key, checked against the certified hash: the server
 * serves keys, the list certifies them.
 */
export async function certifiedKey(
  keys: readonly PqPublicKeyRecordText[] | undefined,
  algorithm: PqKeyAlgorithm,
  keyHash: Uint8Array,
  guard?: GuardOptions
): Promise<Bytes> {
  const hex = toHex(keyHash);
  const record = keys?.find((key) => key.keyHash === hex);
  if (!record) {
    throw new EncryptionFlowError(
      'missing-wrap',
      `The server has no ${algorithm} key the device list certifies.`
    );
  }
  return verifyPqPublicKeyRecord(
    fromBase64Url(record.record),
    { algorithm, keyHash },
    guard
  );
}

/**
 * The proof of an identity change a marked client needs (ADR-024,
 * Anti-downgrade; `checkPqIdentityReplacement`), read from the record: its
 * version 2 transition, the signer's keys from the replaced generation the
 * record carries, and that generation's raw chain for a device signer.
 * Untrusted throughout: the library checks every part. Undefined when the
 * record carries no version 2 transition or no replaced generation, which
 * the library then refuses.
 */
export async function identityReplacementProof(
  record: PqIdentityRecord
): Promise<PqIdentityReplacement | undefined> {
  return replacementProofOf(
    record.transition,
    record.replaced,
    record.generation
  );
}

/**
 * The proof that `transition` replaced the generation `replaced` with the
 * later generation `generation`: one step of `identityReplacementProof`.
 */
async function replacementProofOf(
  transition: E2eeSignedStatementRecord | null | undefined,
  replaced: E2eeReplacedIdentityRecord | undefined,
  generation: number
): Promise<PqIdentityReplacement | undefined> {
  if (!transition || !replaced) return undefined;
  // The replaced generation is older than the one that names it.
  if (replaced.generation >= generation) return undefined;
  try {
    const statement = fromBase64Url(transition.statement);
    if (statement[3] !== IDENTITY_TRANSITION_VERSION_2) return undefined;
    const named = decodeHybridIdentityTransition(statement);
    const oldIdentityKey = fromBase64Url(replaced.identityKey);
    const chain: SignedDeviceListEntry[] = replaced.entries.map((row) => ({
      entry: fromBase64Url(row.entry),
      signature: fromBase64Url(row.signature)
    }));
    const mlDsaPublicKey = await certifiedKey(
      replaced.pqKeys,
      'ML-DSA-65',
      named.signerMlDsaKeyHash
    );
    const signed = {
      statement,
      signature: fromBase64Url(transition.signature)
    };
    if (named.signer === 'identity') {
      return {
        transition: signed,
        signer: { ecdsaPublicKey: oldIdentityKey, mlDsaPublicKey }
      };
    }
    // A device signer: its ECDSA key from the replaced chain (any entry
    // that lists it; the library checks it is live at the head), and the
    // chain itself, which the library verifies through this client's pin.
    let signingKey: Uint8Array | undefined;
    let identityMlDsaKeyHash: Uint8Array | undefined;
    for (const { entry } of chain) {
      const decoded = isVersion4(entry)
        ? decodePqDeviceListEntry(entry)
        : decodeDeviceListEntry(entry);
      if (isVersion4(entry)) {
        identityMlDsaKeyHash ??= (decoded as PqDeviceListEntry)
          .identityMlDsaKeyHash;
      }
      for (const device of decoded.devices) {
        if (
          !signingKey &&
          sameBytes(await publicKeyHash(device.signingKey), named.signerKeyHash)
        ) {
          signingKey = device.signingKey;
        }
      }
    }
    if (!signingKey || !identityMlDsaKeyHash) return undefined;
    return {
      transition: signed,
      signer: { ecdsaPublicKey: signingKey, mlDsaPublicKey },
      previousList: {
        identityKey: oldIdentityKey,
        identityMlDsaPublicKey: await certifiedKey(
          replaced.pqKeys,
          'ML-DSA-65',
          identityMlDsaKeyHash
        ),
        chain
      }
    };
  } catch (error) {
    if (isMissingRecord(error)) throw replacedRecordMissing();
    return undefined;
  }
}

/** `certifiedKey`'s refusal when the server served no record at all. */
function isMissingRecord(error: unknown): boolean {
  return error instanceof EncryptionFlowError && error.code === 'missing-wrap';
}

/**
 * A replaced generation's record that a step of the check needs (its
 * identity's ML-DSA key, or the one that signed the transition replacing
 * it) is not among those served. The Worker reads them after the account
 * itself, so a replacement landing in between can prune them: the reload
 * reads a consistent answer. Not a fork: nothing was shown that this
 * browser refuses.
 */
function replacedRecordMissing(): EncryptionFlowError {
  return new EncryptionFlowError(
    'missing-wrap',
    'Your account’s keys changed while this page read them. Reload this page and try again.'
  );
}

/** The pin of a verified list's head. */
function headPin(list: VerifiedPqDeviceList): DeviceListPin {
  const head = list.entries.at(-1)!;
  return {
    identityKeyHash: list.identityKeyHash,
    sequence: head.entry.sequence,
    entryHash: head.hash
  };
}

/**
 * Walks a marker several replacements behind up to the generation `record`
 * replaced (ADR-024, Anti-downgrade): `record.replacements` lists every
 * retained generation reached by version 2 transitions, oldest first, each
 * with the transition that replaced it (`replacedBy`). Each step is one
 * `checkPqIdentityReplacement` inside `verifyPqDeviceList`, under the
 * marker the step before kept and, for a device-signed transition, the pin
 * of the head of the list it just verified. Returns the marker and pin the
 * last step (`record`'s own transition) is checked under; the marker and
 * pin given when the marked identity is the one `record` replaced, or is
 * not retained (the last step then refuses).
 */
async function catchUpMarker(
  record: PqIdentityRecord,
  marker: PqFloorMarker,
  pin: DeviceListPin | undefined
): Promise<{ marker: PqFloorMarker; pin: DeviceListPin | undefined }> {
  const steps = record.replacements ?? [];
  const marked = toHex(marker.identityKeyHash);
  let start = -1;
  for (const [index, step] of steps.entries()) {
    const hash = toHex(await publicKeyHash(fromBase64Url(step.identityKey)));
    if (hash === marked) start = index;
  }
  let current = { marker, pin };
  for (let index = start; index >= 0 && index < steps.length - 1; index++) {
    const from = steps[index]!;
    const to = steps[index + 1]!;
    const chain: SignedDeviceListEntry[] = to.entries.map((row) => ({
      entry: fromBase64Url(row.entry),
      signature: fromBase64Url(row.signature)
    }));
    const floorBytes = chain.find(({ entry }) => isVersion4(entry))?.entry;
    if (!floorBytes) break;
    const replacement = await replacementProofOf(
      from.replacedBy,
      from,
      to.generation
    );
    const list = await verifyPqDeviceList(
      fromBase64Url(to.identityKey),
      chain,
      inDeviceListRealm({
        marker: current.marker,
        ...(replacement ? { replacement } : {}),
        ...(current.pin ? { markedIdentityPin: current.pin } : {}),
        identityMlDsaPublicKey: await certifiedKey(
          to.pqKeys,
          'ML-DSA-65',
          decodePqDeviceListEntry(floorBytes).identityMlDsaKeyHash
        ).catch((error: unknown) => {
          throw isMissingRecord(error) ? replacedRecordMissing() : error;
        })
      })
    );
    if (!list.marker) break;
    current = { marker: list.marker, pin: headPin(list) };
  }
  return current;
}

/**
 * Verifies the account's own device list against this browser's pin and
 * PQ floor marker (ADR-024, Anti-downgrade), fetching the identity's
 * ML-DSA key from the record's PQ keys when the chain has switched. It
 * records nothing: whoever adopts the list records its marker with the pin
 * (`recordPqFloorMarker`). A list that does not extend the
 * marked floor (a replayed pre-floor list, a fork, a replacement identity
 * that does not start at a floor) fails with `PqDowngradeError`, which the
 * caller reports as a fork.
 */
export async function verifyAccountDeviceListPq(
  userId: string,
  record: E2eeIdentityRecord,
  options: {
    readonly pin?: DeviceListPin;
    /**
     * This browser's pin of the marked identity, when `record` may be a
     * replacement identity: a device-signed transition needs it.
     */
    readonly markedIdentityPin?: DeviceListPin;
  } = {},
  markers: PqFloorMarkerStore = pqFloorMarkers()
): Promise<VerifiedPqDeviceList> {
  const identityKey = fromBase64Url(record.identityKey);
  const chain: SignedDeviceListEntry[] = record.entries.map((row) => ({
    entry: fromBase64Url(row.entry),
    signature: fromBase64Url(row.signature)
  }));
  const stored = markers.load(userId);
  const floorBytes = chain.find(({ entry }) => isVersion4(entry))?.entry;
  let identityMlDsaPublicKey: Bytes | undefined;
  if (floorBytes) {
    const floor = decodePqDeviceListEntry(floorBytes);
    identityMlDsaPublicKey = await certifiedKey(
      (record as PqIdentityRecord).pq?.keys,
      'ML-DSA-65',
      floor.identityMlDsaKeyHash
    );
  }
  const identityKeyHash = await publicKeyHash(identityKey);
  const replaced = stored && toHex(identityKeyHash) !== stored.identityKeyHash;
  const replacement = replaced
    ? await identityReplacementProof(record)
    : undefined;
  let markedIdentityPin =
    options.markedIdentityPin &&
    stored &&
    toHex(options.markedIdentityPin.identityKeyHash) === stored.identityKeyHash
      ? options.markedIdentityPin
      : undefined;
  let marker = stored ? markerBytes(stored) : undefined;
  const pinOfOtherIdentity =
    options.pin !== undefined &&
    !sameBytes(options.pin.identityKeyHash, identityKeyHash);
  let list: VerifiedPqDeviceList;
  try {
    // A pin of another identity fails below as an identity change, which
    // the caller retries with it as `markedIdentityPin`.
    if (replaced && marker && !pinOfOtherIdentity) {
      // A marker more than one replacement behind catches up first.
      const caught = await catchUpMarker(record, marker, markedIdentityPin);
      marker = caught.marker;
      markedIdentityPin = caught.pin;
    }
    list = await verifyPqDeviceList(
      identityKey,
      chain,
      inDeviceListRealm({
        ...(options.pin ? { pin: options.pin } : {}),
        ...(marker ? { marker } : {}),
        ...(replacement ? { replacement } : {}),
        ...(markedIdentityPin ? { markedIdentityPin } : {}),
        ...(identityMlDsaPublicKey ? { identityMlDsaPublicKey } : {})
      })
    );
  } catch (error) {
    // Without the marker the pin's own rules decide (chain-broken for a
    // rollback, context-mismatch for another identity). A pin of another
    // identity decides too: the caller retries without it, as for any
    // identity change, and only then does the marker judge the proof.
    // With the marker, a list that verifies alone but not against it is a
    // downgrade.
    if (stored && isE2eeError(error) && !pinOfOtherIdentity) {
      const alone = await verifyPqDeviceList(
        identityKey,
        chain,
        inDeviceListRealm({
          ...(identityMlDsaPublicKey ? { identityMlDsaPublicKey } : {})
        })
      ).catch(() => null);
      if (alone) {
        throw new PqDowngradeError(
          'The server showed a device list that does not extend this account’s post-quantum floor.'
        );
      }
    }
    throw error;
  }
  if (list.userId !== userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The device list belongs to another account.'
    );
  }
  // The marker is the adopting caller's to record (`recordPqFloorMarker`),
  // with the pin, once every check it needs has passed.
  return list;
}

/** Whether a verified list is a switched account's (has a PQ floor). */
export function isSwitchedList(
  list: VerifiedDeviceList
): list is VerifiedPqDeviceList {
  return Boolean((list as Partial<VerifiedPqDeviceList>).floor);
}

/**
 * Refuses a Seal 1 record of a switched account on receive (ADR-024,
 * Anti-downgrade): only the historical unlock opens one, and only through
 * `openHistoricalAccount`.
 */
export function refuseSeal1AfterFloor(
  userId: string,
  list: VerifiedDeviceList,
  record: Uint8Array,
  what: string,
  markers: PqFloorMarkerStore = pqFloorMarkers()
): void {
  const switched = isSwitchedList(list) || markers.load(userId) !== null;
  if (switched && record[0] !== SEAL_VERSION_2) {
    throw new PqSwitchError(
      'downgrade',
      `The server served a classical ${what} for an account that uses post-quantum keys.`
    );
  }
}

/**
 * Refuses a classical (version 1) account-scoped write for an account this
 * browser knows has switched: Seal 1 deliveries and version 1 signatures of
 * device-list entries, contacts, approval grants, identity transitions and
 * revocation cutoffs (ADR-024, After the floor). Project-scoped records are
 * not account-scoped and stay version 1 in stage (b).
 */
export function refuseClassicalWriteAfterFloor(
  userId: string,
  list: VerifiedDeviceList,
  what: string,
  markers: PqFloorMarkerStore = pqFloorMarkers()
): void {
  if (isSwitchedList(list) || markers.load(userId) !== null) {
    throw new PqSwitchError(
      'downgrade',
      `This account uses post-quantum keys: ${what} needs the post-quantum flow.`
    );
  }
}

// --- Staging the floor ------------------------------------------------------------

interface MigratingTarget {
  readonly target: UnlockTarget;
  readonly secret: Bytes;
  readonly ecdhPkcs8: Bytes;
  readonly mlKem: { readonly seed: Bytes; readonly publicKey: Bytes };
  readonly mlKemKeyHash: Bytes;
}

interface CertifiedDevicePq {
  readonly hashes: PqDeviceKeyHashes;
  readonly mlKemPublicKey: Bytes;
}

/** What the switch holds in memory between staging and the append. */
interface SwitchKeys {
  readonly identityPkcs8: Bytes;
  readonly identity: CryptoKey;
  readonly identityMlDsa: { readonly seed: Bytes; readonly publicKey: Bytes };
  readonly identityMlDsaKeyHash: Bytes;
  readonly previousKey: Bytes;
  readonly previousKeySequence: number;
  readonly accountKey: Bytes;
  readonly encryption: CryptoKeyPair;
  readonly encryptionKey: Bytes;
  readonly targets: ReadonlyMap<string, MigratingTarget>;
  readonly devices: ReadonlyMap<string, CertifiedDevicePq>;
}

/** The staged append, built from `SwitchKeys` and a contacts fence. */
interface StagedFloor {
  readonly entry: PqDeviceListEntry;
  readonly signed: SignedDeviceListEntry;
  readonly entryHash: Bytes;
  readonly request: E2eePqDeviceListAppendRequest;
}

/** What a recovery test sees of the staging; no secret. */
export interface StagedPqSwitchSummary {
  readonly floorSequence: number;
  /** Lowercase hex of the staged floor entry hash. */
  readonly floorEntryHash: string;
  /** Credentials migrated in this ceremony, by target id. */
  readonly migratedTargetIds: readonly string[];
  /** Devices certified with PQ keys; the rest are pending. */
  readonly certifiedDeviceIds: readonly string[];
  readonly pendingDeviceIds: readonly string[];
  /** Passkeys left un-migrated, with only the historical unlock. */
  readonly unmigratedTargetIds: readonly string[];
}

function zeroKeys(keys: SwitchKeys): void {
  keys.identityPkcs8.fill(0);
  keys.identityMlDsa.seed.fill(0);
  keys.previousKey.fill(0);
  keys.accountKey.fill(0);
  for (const target of keys.targets.values()) {
    target.secret.fill(0);
    target.ecdhPkcs8.fill(0);
    target.mlKem.seed.fill(0);
  }
}

/**
 * The devices that announced PQ keys before the switch, each announcement
 * verified against the pre-floor list and each key against its record.
 * A device without a valid announcement is pending at the floor.
 */
async function announcedDevices(
  record: PqIdentityRecord,
  list: VerifiedDeviceList
): Promise<Map<string, CertifiedDevicePq>> {
  const devices = new Map<string, CertifiedDevicePq>();
  const pq = record.pq;
  if (!pq) return devices;
  // The library checks announcements against its own list type; the
  // pre-floor chain verifies the same under it.
  const pqList = await verifyPqDeviceList(
    fromBase64Url(record.identityKey),
    record.entries.map((row) => ({
      entry: fromBase64Url(row.entry),
      signature: fromBase64Url(row.signature)
    })),
    inDeviceListRealm({ pin: list.pin })
  );
  for (const signed of pq.announcements) {
    try {
      const value = await verifyPqKeyAnnouncement(
        {
          statement: fromBase64Url(signed.statement),
          signature: fromBase64Url(signed.signature)
        },
        pqList
      );
      if (value.deviceId !== signed.deviceId) continue;
      await certifiedKey(pq.keys, 'ML-DSA-65', value.mlDsaKeyHash);
      const mlKemPublicKey = await certifiedKey(
        pq.keys,
        'ML-KEM-768',
        value.mlKemKeyHash
      );
      devices.set(value.deviceId, {
        hashes: {
          mlDsaKeyHash: value.mlDsaKeyHash,
          mlKemKeyHash: value.mlKemKeyHash
        },
        mlKemPublicKey
      });
    } catch {
      // Unverifiable: the device is pending, never certified on it.
    }
  }
  return devices;
}

/**
 * The floor append from the staged keys. Every primitive runs under
 * `guard`, the commit's (#2646 final re-check): nothing is signed, sealed
 * or wrapped after a lock.
 */
async function buildFloor(
  ctx: E2eeContext,
  account: AccountView,
  keys: SwitchKeys,
  fence: PqContactsFence,
  guard: GuardOptions
): Promise<StagedFloor> {
  const p = primitivesFor(guard);
  const userId = ctx.userId;
  const list = account.list;
  const base = nextDeviceListEntry(list, {
    issuedAt: (ctx.now ?? Date.now)(),
    encryptionKey: keys.encryptionKey,
    accountKeyCommitment: await accountKeyCommitment(keys.accountKey, p)
  });
  const historicalWraps = [];
  for (const target of base.unlockTargets) {
    if (keys.targets.has(target.targetId)) continue;
    // The un-migrated credential's current Seal 1 record holds K₁; the
    // floor append retains it as a historical wrap.
    historicalWraps.push({
      targetId: target.targetId,
      recordHash: await historicalWrapHash(
        wrapBytes(account.wraps, 'account-key', target.targetId),
        p
      )
    });
  }
  historicalWraps.sort((a, b) => (a.targetId < b.targetId ? -1 : 1));
  const entry: PqDeviceListEntry = {
    ...base,
    identityMlDsaKeyHash: keys.identityMlDsaKeyHash,
    devices: base.devices.map((device): PqListedDevice => ({
      ...device,
      pq: keys.devices.get(device.deviceId)?.hashes ?? null
    })),
    unlockTargets: base.unlockTargets.map((target): PqUnlockTarget => ({
      ...target,
      mlKemKeyHash: keys.targets.get(target.targetId)?.mlKemKeyHash ?? null
    })),
    floor: { contactsHead: fence.head, historicalWraps }
  };
  const signed = await signPqDeviceListEntry(
    {
      ecdsaPrivateKey: keys.identity,
      mlDsaSeed: keys.identityMlDsa.seed,
      ...(p.assertActive ? { assertActive: p.assertActive } : {})
    },
    entry
  );
  const entryHash = await deviceListEntryHash(signed.entry, p);
  const wraps: E2eeWrapInput[] = [];
  // K₂ only by Seal 2, only to certified PQ keys; a pending device and an
  // un-migrated credential receive nothing new.
  for (const device of entry.devices) {
    const pq = keys.devices.get(device.deviceId);
    if (!device.pq || !pq) continue;
    wraps.push({
      purpose: 'account-key',
      targetId: device.deviceId,
      wrapped: b64(
        await sealKeyV2(
          {
            ecdhPublicKey: device.unlockKey,
            mlKemPublicKey: pq.mlKemPublicKey
          },
          keys.accountKey,
          sealContext('account-key', userId, 'device', device.deviceId),
          p
        )
      )
    });
  }
  const pqKeys = [
    b64(encodePqPublicKeyRecord('ML-DSA-65', keys.identityMlDsa.publicKey))
  ];
  for (const migrating of keys.targets.values()) {
    const { target } = migrating;
    const method = targetMethod(target);
    const recipient = {
      ecdhPublicKey: target.publicKey,
      mlKemPublicKey: migrating.mlKem.publicKey
    };
    pqKeys.push(
      b64(encodePqPublicKeyRecord('ML-KEM-768', migrating.mlKem.publicKey))
    );
    wraps.push(
      {
        purpose: 'account-key',
        targetId: target.targetId,
        wrapped: b64(
          await sealKeyV2(
            recipient,
            keys.accountKey,
            sealContext('account-key', userId, method, target.targetId),
            p
          )
        )
      },
      {
        purpose: 'identity-key',
        targetId: target.targetId,
        wrapped: b64(
          await sealKeyV2(
            recipient,
            keys.identityPkcs8,
            sealContext('identity-key', userId, method, target.targetId),
            p
          )
        )
      },
      {
        purpose: 'identity-pq-key',
        targetId: target.targetId,
        wrapped: b64(
          await sealKeyV2(
            recipient,
            keys.identityMlDsa.seed,
            sealContext('identity-pq-key', userId, method, target.targetId),
            p
          )
        )
      },
      {
        purpose: 'unlock-target-key',
        targetId: target.targetId,
        wrapped: b64(
          await wrapUnlockTargetKeyV2(
            migrating.secret,
            {
              ecdhPrivateKey: migrating.ecdhPkcs8,
              mlKemSeed: migrating.mlKem.seed
            },
            v2Context(
              userId,
              list,
              target,
              keys.identityMlDsaKeyHash,
              entryHash
            ),
            p
          )
        )
      }
    );
  }
  const pkcs8 = await exportPrivateKey(keys.encryption.privateKey, p);
  try {
    wraps.push({
      purpose: 'encryption-key',
      targetId: 'current',
      wrapped: b64(
        await wrapKey(
          keys.accountKey,
          pkcs8,
          {
            purpose: 'encryption-private-key',
            userId,
            keyId: toHex(await publicKeyHash(keys.encryptionKey, p))
          },
          p
        )
      )
    });
  } finally {
    pkcs8.fill(0);
  }
  // `previous-account-key`: K₁ under K₂, new over old, so nothing opens K₂
  // from K₁ and everything wrapped under K₁ stays reachable from K₂.
  const history: E2eeAccountKeyHistoryInput = {
    generation: account.generation,
    keySequence: keys.previousKeySequence,
    wrapped: b64(
      await wrapKey(
        keys.accountKey,
        keys.previousKey,
        {
          purpose: 'previous-account-key',
          userId,
          generation: account.generation,
          keySequence: keys.previousKeySequence
        },
        p
      )
    )
  };
  return {
    entry,
    signed,
    entryHash,
    request: {
      generation: account.generation,
      entry: b64(signed.entry),
      signature: b64(signed.signature),
      wraps,
      history,
      pqKeys,
      contactsRecordHash: fence.recordHash
    }
  };
}

/** A credential's own records in a staging or a stored account. */
interface TargetRecords {
  readonly unlockTargetKey: Uint8Array;
  readonly accountKey: Uint8Array;
  readonly identityKey: Uint8Array;
  readonly identityPqKey: Uint8Array;
}

function recordsOf(
  wraps: readonly Pick<E2eeWrapRecord, 'purpose' | 'targetId' | 'wrapped'>[],
  targetId: string
): TargetRecords {
  return {
    unlockTargetKey: wrapBytes(wraps, 'unlock-target-key', targetId),
    accountKey: wrapBytes(wraps, 'account-key', targetId),
    identityKey: wrapBytes(wraps, 'identity-key', targetId),
    identityPqKey: wrapBytes(wraps, 'identity-pq-key', targetId)
  };
}

/** A migrated credential's keys, opened from its records alone. */
export interface OpenedPqCredential {
  readonly identityPrivateKey: CryptoKey;
  /** PKCS #8; the caller zeroes it. */
  readonly identityPkcs8: Bytes;
  /** The 32-byte ML-DSA-65 seed; the caller zeroes it. */
  readonly identityMlDsaSeed: Bytes;
  /** The account key; the caller zeroes it. */
  readonly accountKey: Bytes;
}

/**
 * Opens a migrated credential's records with its secret and nothing else:
 * `unlock-target-key` version 2 (bound to the floor and the identity's
 * ML-DSA key), then the Seal 2 account key, identity key and ML-DSA seed,
 * each checked against what the list certifies or the caller expects.
 */
async function openPqCredentialRecords(
  userId: string,
  list: Pick<VerifiedDeviceList, 'identityKey' | 'identityKeyHash'>,
  target: UnlockTarget,
  mlKemKeyHash: Uint8Array,
  floorEntryHash: Uint8Array,
  identityMlDsaKeyHash: Uint8Array,
  expectedCommitment: Uint8Array,
  records: TargetRecords,
  secret: Uint8Array,
  exportIdentity = false,
  /**
   * The operation's guard: throws to stop. Every helper below runs its
   * primitives under it (`GuardOptions`), so a lock at any point imports,
   * derives, opens or expands nothing after it.
   */
  assertActive?: () => void
): Promise<OpenedPqCredential> {
  const method = targetMethod(target);
  const guard: GuardOptions = assertActive ? { assertActive } : {};
  let halves: { ecdhPrivateKey: Bytes; mlKemSeed: Bytes };
  try {
    halves = await unwrapUnlockTargetKeyV2(
      secret,
      records.unlockTargetKey,
      v2Context(userId, list, target, identityMlDsaKeyHash, floorEntryHash),
      guard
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
  const opened: Bytes[] = [];
  try {
    const mlKemPublicKey = await mlKem768PublicKey(halves.mlKemSeed, guard);
    if (
      !sameBytes(
        await pqPublicKeyHash('ML-KEM-768', mlKemPublicKey, guard),
        mlKemKeyHash
      ) ||
      !sameBytes(
        await publicKeyOfPrivateKey(halves.ecdhPrivateKey, 'ECDH', guard),
        target.publicKey
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The unlock target does not match the device list.'
      );
    }
    const recipient: SealV2Recipient = {
      ecdhPrivateKey: await importEncryptionPrivateKey(
        halves.ecdhPrivateKey,
        false,
        guard
      ),
      ecdhPublicKey: target.publicKey,
      mlKemSeed: halves.mlKemSeed,
      mlKemPublicKey
    };
    const accountKey = await openSealedKeyV2(
      recipient,
      records.accountKey,
      sealContext('account-key', userId, method, target.targetId),
      guard
    );
    opened.push(accountKey);
    if (
      !sameBytes(
        await accountKeyCommitment(accountKey, guard),
        expectedCommitment
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The account key does not match the one your device list certifies.'
      );
    }
    const identityPkcs8 = await openSealedKeyV2(
      recipient,
      records.identityKey,
      sealContext('identity-key', userId, method, target.targetId),
      guard
    );
    opened.push(identityPkcs8);
    if (
      !sameBytes(
        await publicKeyOfPrivateKey(identityPkcs8, 'ECDSA', guard),
        list.identityKey
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The identity key does not match the device list.'
      );
    }
    const identityMlDsaSeed = await openSealedKeyV2(
      recipient,
      records.identityPqKey,
      sealContext('identity-pq-key', userId, method, target.targetId),
      guard
    );
    opened.push(identityMlDsaSeed);
    if (
      !sameBytes(
        await pqPublicKeyHash(
          'ML-DSA-65',
          await mlDsa65PublicKey(identityMlDsaSeed, guard),
          guard
        ),
        identityMlDsaKeyHash
      )
    ) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The identity’s post-quantum key does not match the device list.'
      );
    }
    const identityPrivateKey = await importSigningPrivateKey(
      identityPkcs8,
      exportIdentity,
      guard
    );
    opened.length = 0;
    return { identityPrivateKey, identityPkcs8, identityMlDsaSeed, accountKey };
  } finally {
    halves.ecdhPrivateKey.fill(0);
    halves.mlKemSeed.fill(0);
    for (const bytes of opened) bytes.fill(0);
  }
}

/**
 * The recovery test (ADR-024, Per-credential migration): a credential that
 * survives device loss, presented again in a new ceremony, opens the
 * staged Seal 2 records from scratch, with no secret cached from the
 * staging, and yields K₂ (checked against the staged commitment) and both
 * identity halves (checked against the staged keys).
 */
async function recoveryTest(
  ctx: E2eeContext,
  account: AccountView,
  keys: SwitchKeys,
  staged: StagedFloor,
  credential: PqCredential
): Promise<void> {
  const target = targetOf(account.list, credential);
  const migrating = keys.targets.get(target.targetId);
  if (!migrating) {
    throw new PqSwitchError(
      'recovery-test-failed',
      'The recovery test needs a credential migrated in this switch.'
    );
  }
  try {
    const opened = await openPqCredentialRecords(
      ctx.userId,
      account.list,
      target,
      migrating.mlKemKeyHash,
      staged.entryHash,
      keys.identityMlDsaKeyHash,
      staged.entry.accountKeyCommitment,
      recordsOf(staged.request.wraps, target.targetId),
      credential.secret,
      false,
      ctx.assertActive
    );
    opened.identityPkcs8.fill(0);
    opened.identityMlDsaSeed.fill(0);
    opened.accountKey.fill(0);
  } catch (error) {
    if (error instanceof EncryptionFlowError) {
      throw new PqSwitchError(
        'recovery-test-failed',
        `The recovery test did not open the new keys: ${error.message} Nothing was changed.`
      );
    }
    throw error;
  }
}

function summaryOf(
  account: AccountView,
  keys: SwitchKeys,
  staged: StagedFloor
): StagedPqSwitchSummary {
  return {
    floorSequence: staged.entry.sequence,
    floorEntryHash: toHex(staged.entryHash),
    migratedTargetIds: [...keys.targets.keys()],
    certifiedDeviceIds: staged.entry.devices
      .filter((d) => d.pq)
      .map((d) => d.deviceId),
    pendingDeviceIds: staged.entry.devices
      .filter((d) => !d.pq)
      .map((d) => d.deviceId),
    unmigratedTargetIds: account.list.unlockTargets
      .filter((t) => !keys.targets.has(t.targetId))
      .map((t) => t.targetId)
  };
}

// --- Commit ---------------------------------------------------------------------

/** Where a floor append's entry goes: its generation and sequence. */
export interface PqFloorSlot {
  readonly generation: number;
  readonly sequence: number;
}

export interface CommitPqSwitchOptions {
  readonly ctx: E2eeContext;
  /** The unlocked account view the preparation ran on. */
  readonly account: AccountView;
  /**
   * The recovery key (required) and every passkey the user still has, each
   * with its secret from this ceremony. The commit zeroes its own copies.
   */
  readonly credentials: readonly PqCredential[];
  /**
   * The recovery test: asks for a credential that survives device loss
   * (the recovery key typed again, or a passkey in a new ceremony) and
   * returns it. It must not hand back a secret cached from `credentials`.
   */
  readonly recoveryTest: (
    staged: StagedPqSwitchSummary
  ) => Promise<PqCredential>;
  /** The user confirmed the projects the preparation could not cover. */
  readonly acknowledgedNotCovered?: boolean;
  /** Reads the contacts fence; the account's own verified list by default. */
  readonly readContactsFence?: () => Promise<PqContactsFence>;
  /** How often a contacts conflict restages the floor (default 3). */
  readonly contactsAttempts?: number;
  /**
   * Called right before each append is sent, with where its entry goes:
   * the Worker stores it only while the head is `sequence - 1` in that
   * identity generation (the page records it to settle a lost answer).
   */
  readonly onAppend?: (slot: PqFloorSlot) => void;
  readonly markers?: PqFloorMarkerStore;
  /**
   * Where the "Encrypt new projects" record is carried over to K₂ right
   * after the floor: this page's route and pins by default, null to skip.
   */
  readonly preferences?: {
    readonly api: ProjectPreferenceApi;
    readonly pins: PreferencePinStore;
    /**
     * Signs the carried-over record (#2667 question 4): this device through
     * the switch's key context by default. Injectable for regression tests.
     */
    readonly signWrite?: AccountRecordWriteSigner;
  } | null;
}

export interface CommittedPqSwitch {
  readonly floorSequence: number;
  /** Lowercase hex. */
  readonly floorEntryHash: string;
  readonly summary: StagedPqSwitchSummary;
  /** The account as it loads after the switch. */
  readonly state: EncryptionState;
}

/**
 * The commit phase of the per-account switch (ADR-024 steps 1–4), in one
 * device-list append after a passing recovery test. See the module notes.
 *
 * Refused, with nothing written, when the flag is off, the preparation is
 * stale or has a gap, the recovery key is not presented, the account has
 * already switched, or the recovery test fails. A contacts append or
 * reseal that lands between staging and the append makes the Worker
 * refuse the floor (`E2EE_CONTACTS_CONFLICT`); the commit re-reads the
 * list and restages the floor with the new head, with no new ceremony,
 * while the staged keys are still in memory.
 */
export async function commitPqSwitch(
  prepared: PreparedPqSwitch,
  options: CommitPqSwitchOptions
): Promise<CommittedPqSwitch> {
  const { account } = options;
  // Every step and write request checks the lock (`writeRequest`).
  const ctx = operationContext(options.ctx);
  const markers = options.markers ?? pqFloorMarkers();
  // A sign-out, a lock or closing the view that started it, while the
  // commit runs (here or in another tab), must not leave K₂ cached on this
  // page afterwards.
  const requireSession = keyOperationGuard(ctx.userId, ctx.readScope);
  await requirePqSwitchEnabled(ctx.api);
  // The account's records as they are under K₁, so this page carries over
  // what the account holds to K₂ (#2618). Best effort, bounded.
  await beforeAccountKeyRotation(ctx.userId);
  if (account.userId !== ctx.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  if (isSwitchedList(account.list) || markers.load(ctx.userId)) {
    throw new PqSwitchError(
      'already-switched',
      'This account already uses post-quantum keys.'
    );
  }
  requireFreshPreparation(
    prepared,
    account,
    options.acknowledgedNotCovered === true
  );
  const recovery = options.credentials.find((c) => c.kind === 'recovery-key');
  if (!recovery) {
    throw new PqSwitchError(
      'recovery-key-required',
      'Find your recovery key to turn on post-quantum protection.'
    );
  }
  const seen = new Set<string>();
  for (const credential of options.credentials) {
    const id = targetOf(account.list, credential).targetId;
    if (seen.has(id)) {
      throw new EncryptionFlowError(
        'invalid-request',
        'Present each credential once.'
      );
    }
    seen.add(id);
  }
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    ctx.assertActive?.();
    // Every primitive that opens, makes or uses a key, up to the append,
    // runs under the operation's guard (#2646 final re-check): a lock stops
    // the next one, and a result produced after it is wiped.
    const guard = guardOf(ctx);
    const keys = await stageKeys(ctx, account, options.credentials, guard);
    try {
      const readFence =
        options.readContactsFence ?? (() => readPqContactsFence(ctx, account));
      let staged = await buildFloor(
        ctx,
        account,
        keys,
        await readFence(),
        guard
      );
      ctx.assertActive?.();
      // Nothing is appended before a credential that survives device loss
      // opens the staged records from scratch.
      const tested = await options.recoveryTest(
        summaryOf(account, keys, staged)
      );
      try {
        await recoveryTest(ctx, account, keys, staged, tested);
      } finally {
        tested.secret.fill(0);
      }
      ctx.assertActive?.();
      await requirePqSwitchEnabled(ctx.api);
      const attempts = Math.max(1, options.contactsAttempts ?? 3);
      let response: E2eeAccountResponse | null = null;
      for (let attempt = 1; ; attempt++) {
        // Set where the transport's send check passes: the request left.
        let dispatched = false;
        try {
          options.onAppend?.({
            generation: account.generation,
            sequence: staged.entry.sequence
          });
          response = await writeRequest(
            ctx,
            () => ctx.api.appendDeviceList(staged.request),
            () => {
              dispatched = true;
            }
          );
          break;
        } catch (error) {
          if (apiCode(error) === PQ_SWITCH_CLOSED_CODE) {
            // Nothing was stored: the account is still classical.
            throw new PqSwitchError(
              'disabled',
              'Post-quantum protection is not available for this account yet.'
            );
          }
          if (apiCode(error) === HISTORICAL_WRAP_CONFLICT_CODE) {
            // A retained K₁ record moved: the account changed under the
            // preparation (a rotation or a removed credential).
            throw new PqSwitchError(
              'stale-preparation',
              'Your account changed while switching. Prepare again.'
            );
          }
          if (apiCode(error) !== CONTACTS_CONFLICT_CODE) {
            throw appendRefused(error, dispatched)
              ? error
              : new PqSwitchUnansweredError(false, error);
          }
          if (attempt >= attempts) {
            throw new PqSwitchError(
              'contacts-conflict',
              'Your contacts list kept changing. Try again in a moment.'
            );
          }
          // Restage with the new head: same keys, same ceremony.
          ctx.assertActive?.();
          staged = await buildFloor(
            ctx,
            account,
            keys,
            await readFence(),
            guard
          );
        }
      }
      // The Worker stored the floor: a failure from here on is this
      // device's, and the account has switched whatever it says.
      const answered = response;
      try {
        const list = await acceptFloor(
          ctx,
          account,
          answered,
          staged,
          keys,
          markers
        );
        const encryptionPrivateKey = await importEncryptionPrivateKey(
          await exportPrivateKey(keys.encryption.privateKey),
          false
        );
        // K₂ as the floor entry introduced it: the reloaded list may already
        // show a later rotation (K₃), whose commitment and key sequence do not
        // name the bytes this switch staged (#2622).
        const floorAt = list.entries.findIndex(
          ({ entry }) => entry.sequence === staged.entry.sequence
        );
        const k2Id = {
          generation: account.generation,
          keySequence: accountKeySequence(list, floorAt)
        };
        const cachedK2: UnlockedAccount = {
          generation: account.generation,
          commitment: toHex(staged.entry.accountKeyCommitment),
          accountKey: new Uint8Array(keys.accountKey),
          encryptionPrivateKey
        };
        // The floor has landed, so K₁ is no longer the account's key: a
        // session that ended meanwhile keeps neither K₁ nor the K₂ this
        // commit cached, and the next unlock adopts the floor from the
        // Worker. A K₂ a newer view of this account cached itself stays.
        const requireSessionAfterFloor = () => {
          try {
            requireSession();
          } catch (error) {
            dropSupersededKey(ctx.userId, account, cachedK2);
            cachedK2.accountKey.fill(0);
            throw error;
          }
        };
        requireSessionAfterFloor();
        // This page holds K₂ now; K₁ is no longer current anywhere.
        rememberUnlockedAccount(ctx.userId, cachedK2);
        // K₁ has Seal 1 copies: carry the opt-in over to K₂ now, so browsers
        // find a record no quantum forger can make. Best effort: the switch
        // has landed, and a later load reseals an "on" it finds.
        await resealPreferenceAtFloor(
          ctx,
          keys.previousKey,
          keys.accountKey,
          options.preferences,
          k2Id,
          requireSessionAfterFloor
        );
        const summary = summaryOf(account, keys, staged);
        // The reload reopens K₂ from this device's Seal 2 record: only while
        // the session that started the commit still holds.
        requireSessionAfterFloor();
        const state = await loadEncryption({
          ...ctx,
          assertActive: () => {
            // First: a lock drops the K₂ this commit cached.
            requireSessionAfterFloor();
            ctx.assertActive?.();
          }
        });
        return {
          floorSequence: staged.entry.sequence,
          floorEntryHash: toHex(staged.entryHash),
          summary,
          state
        };
      } catch (error) {
        // A lock included: the floor is stored, and the page records the
        // switch as unsettled until a read-back. The guard has already
        // dropped any K₂ this commit cached, and `keys` are zeroed below.
        throw new PqSwitchUnansweredError(true, error);
      }
    } finally {
      zeroKeys(keys);
    }
  });
}

/**
 * Reads the account back after a commit whose answer never came (a lost
 * connection or a server error): the Worker may have stored the floor
 * anyway. The same verified load a page reload runs, so a floor it finds
 * is adopted as a reload would adopt it (marker, then pin). Resolves the
 * verified state, switched or not; rejects when the list cannot be read or
 * verified, and the outcome stays unknown.
 */
export async function readBackPqSwitch(
  ctx: E2eeContext,
  account: AccountView
): Promise<Extract<EncryptionState, { kind: 'ready' }>> {
  const state = await loadEncryption(operationContext(ctx));
  if (state.kind !== 'ready' || state.account.userId !== account.userId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'Your account could not be read back. Refresh to check it.'
    );
  }
  return state;
}

/**
 * `identity-pq-key` wraps for the targets `entry` lists as migrated that
 * hold none on the server (`account.wraps`), sealed to their certified
 * ECDH and ML-KEM keys. `skip` names targets the append keys anyway, so no
 * target gets two. `keys` are the current record's PQ key records, read
 * from the server when not given. The one repair every version 4 append
 * uses: a credential's migration here, and the post-floor flows
 * (`pqPostFloor.ts`).
 */
export async function seedRepairs(
  ctx: E2eeContext,
  account: {
    readonly wraps: readonly Pick<E2eeWrapRecord, 'purpose' | 'targetId'>[];
  },
  entry: PqDeviceListEntry,
  identityMlDsaSeed: Uint8Array,
  skip: readonly string[],
  keys?: readonly PqPublicKeyRecordText[]
): Promise<E2eeWrapInput[]> {
  const missing = entry.unlockTargets.filter(
    (t) =>
      t.mlKemKeyHash &&
      !skip.includes(t.targetId) &&
      !account.wraps.some(
        (w) => w.purpose === 'identity-pq-key' && w.targetId === t.targetId
      )
  );
  if (missing.length === 0) return [];
  // Every seal runs its primitives under the operation's guard.
  const guard = guardOf(ctx);
  const records = keys ?? (await ctx.api.account()).current?.pq?.keys;
  const repairs: E2eeWrapInput[] = [];
  for (const target of missing) {
    const mlKemPublicKey = await certifiedKey(
      records,
      'ML-KEM-768',
      target.mlKemKeyHash!,
      guard
    );
    repairs.push({
      purpose: 'identity-pq-key',
      targetId: target.targetId,
      wrapped: b64(
        await sealKeyV2(
          { ecdhPublicKey: target.publicKey, mlKemPublicKey },
          identityMlDsaSeed,
          sealContext(
            'identity-pq-key',
            ctx.userId,
            targetMethod(target),
            target.targetId
          ),
          guard
        )
      )
    });
  }
  return repairs;
}

/** The guard of `ctx` as the crypto helpers take it (`GuardOptions`). */
function guardOf(ctx: { readonly assertActive?: () => void }): GuardOptions {
  return ctx.assertActive ? { assertActive: ctx.assertActive } : {};
}

/**
 * `resealProjectPreference` from K₁ to K₂; never throws. The record names
 * K₂ (`accountKeyId`, #2618): the floor entry introduces it.
 */
async function resealPreferenceAtFloor(
  ctx: E2eeContext,
  previousKey: Bytes,
  accountKey: Bytes,
  preferences: CommitPqSwitchOptions['preferences'],
  accountKeyId: { generation: number; keySequence: number },
  assertActive: () => void
): Promise<void> {
  if (preferences === null) return;
  const userId = ctx.userId;
  try {
    const [module, signing] = await Promise.all([
      import('./projectPreferences'),
      import('./accountRecordSigning')
    ]);
    await module.resealProjectPreference(
      {
        userId,
        accountKey,
        // Signed by this device through the switch's own key context, now
        // past the floor: hybrid (#2667 question 4).
        signWrite:
          preferences?.signWrite ??
          ((write) => signing.signAccountRecordWrite(write, ctx)),
        accountKeyId: async () => accountKeyId,
        api: preferences?.api ?? module.createProjectPreferenceApi(),
        pins: preferences?.pins ?? module.localStoragePreferencePins(),
        // A lock meanwhile sends nothing (the caller then drops its keys).
        assertActive
      },
      previousKey
    );
  } catch {
    // Nothing to undo: the floor stands either way.
  }
}

/**
 * Opens what the switch needs from the presented credentials, and makes
 * the replacement keys. Every primitive runs under `guard`, the commit's
 * (#2646 final re-check): nothing is opened or made after a lock, and what
 * was is zeroed.
 */
async function stageKeys(
  ctx: E2eeContext,
  account: AccountView,
  credentials: readonly PqCredential[],
  guard: GuardOptions
): Promise<SwitchKeys> {
  const p = primitivesFor(guard);
  const userId = ctx.userId;
  const list = account.list;
  const targets = new Map<string, MigratingTarget>();
  const cleanup: Bytes[] = [];
  try {
    let identityPkcs8: Bytes | null = null;
    let previousKey: Bytes | null = null;
    for (const credential of credentials) {
      const target = targetOf(list, credential);
      const secret = new Uint8Array(credential.secret);
      cleanup.push(secret);
      const ecdhPkcs8 = await openClassicalTarget(
        userId,
        list,
        account.wraps,
        target,
        secret,
        p.assertActive
      );
      cleanup.push(ecdhPkcs8);
      if (target.kind === 'recovery-key') {
        // The identity and K₁ from the recovery key's own records.
        const recipient = {
          privateKey: await importEncryptionPrivateKey(ecdhPkcs8, false, p),
          publicKey: target.publicKey
        };
        identityPkcs8 = await openSealedKey(
          recipient,
          wrapBytes(account.wraps, 'identity-key', target.targetId),
          {
            purpose: 'identity-key',
            userId,
            method: 'recovery-key',
            unlockId: target.targetId
          },
          p
        );
        cleanup.push(identityPkcs8);
        if (
          !sameBytes(
            await publicKeyOfPrivateKey(identityPkcs8, 'ECDSA', p),
            list.identityKey
          )
        ) {
          throw new EncryptionFlowError(
            'key-mismatch',
            'The identity key does not match the device list.'
          );
        }
        previousKey = await openSealedKey(
          recipient,
          wrapBytes(account.wraps, 'account-key', target.targetId),
          {
            purpose: 'account-key',
            userId,
            method: 'recovery-key',
            unlockId: target.targetId
          },
          p
        );
        cleanup.push(previousKey);
        if (
          !sameBytes(
            await accountKeyCommitment(previousKey, p),
            list.head.accountKeyCommitment
          )
        ) {
          throw new EncryptionFlowError(
            'key-mismatch',
            'The account key does not match the one your device list certifies.'
          );
        }
      }
      const mlKem = await generateMlKem768KeyPair(p);
      cleanup.push(mlKem.seed);
      targets.set(target.targetId, {
        target,
        secret,
        ecdhPkcs8,
        mlKem,
        mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey, p)
      });
    }
    if (!identityPkcs8 || !previousKey) {
      throw new PqSwitchError(
        'recovery-key-required',
        'Find your recovery key to turn on post-quantum protection.'
      );
    }
    const identityMlDsa = await generateMlDsa65KeyPair(p);
    cleanup.push(identityMlDsa.seed);
    p.check();
    const accountKey = generateSymmetricKey();
    cleanup.push(accountKey);
    const encryption = await generateEncryptionKeyPair(true, p);
    // Public data only (the devices' announcements), checked once read.
    const devices = await announcedDevices(
      (await ctx.api.account()).current as PqIdentityRecord,
      list
    );
    p.check();
    const keys: SwitchKeys = {
      identityPkcs8,
      identity: await importSigningPrivateKey(identityPkcs8, false, p),
      identityMlDsa,
      identityMlDsaKeyHash: await pqPublicKeyHash(
        'ML-DSA-65',
        identityMlDsa.publicKey,
        p
      ),
      previousKey,
      previousKeySequence: accountKeySequences(list).at(-1)!,
      accountKey,
      encryption,
      encryptionKey: await exportPublicKey(encryption.publicKey, p),
      targets,
      devices
    };
    cleanup.length = 0;
    return keys;
  } finally {
    for (const bytes of cleanup) bytes.fill(0);
  }
}

/**
 * Accepts the floor the Worker answered with, never on its word: the
 * identity it was written under, a list that contains the pin and the
 * exact floor this browser signed, verified hybrid from the floor on.
 * Moves the pin and keeps the marker.
 */
async function acceptFloor(
  ctx: E2eeContext,
  account: AccountView,
  response: E2eeAccountResponse,
  staged: StagedFloor,
  keys: SwitchKeys,
  markers: PqFloorMarkerStore
): Promise<VerifiedPqDeviceList> {
  const current = response.current;
  if (
    !current ||
    !sameBytes(fromBase64Url(current.identityKey), account.list.identityKey)
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered with a different identity than the one written.'
    );
  }
  const list = await verifyPqDeviceList(
    account.list.identityKey,
    current.entries.map((row) => ({
      entry: fromBase64Url(row.entry),
      signature: fromBase64Url(row.signature)
    })),
    inDeviceListRealm({
      pin: account.list.pin,
      identityMlDsaPublicKey: keys.identityMlDsa.publicKey
    })
  );
  if (
    !list.floor ||
    !sameBytes(list.floor.entryHash, staged.entryHash) ||
    !list.marker
  ) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the post-quantum floor just written.'
    );
  }
  const marker = list.marker;
  // Under the trust lock, so the user's reset never runs between them.
  await ctx.store.withTrustLock(ctx.userId, async () => {
    // The user's reset forgot the pin this floor was built on: leave
    // what it cleared cleared (#2660 final re-check).
    if (!(await ctx.store.loadPin(ctx.userId))) {
      dropSupersededKey(ctx.userId, account);
      throw new DeviceListPinConflict('chain');
    }
    // The marker first: it must outlive any pin trouble.
    markers.save(markerText(marker));
    try {
      await ctx.store.savePin(ctx.userId, list, {
        verifiedAgainst: account.list.pin
      });
    } catch (error) {
      dropSupersededKey(ctx.userId, account);
      throw error;
    }
  });
  return list;
}

/**
 * Once the floor has landed, drops from this page's cache only what the
 * operation answers for: the K₁ the floor superseded, or the K₂ it cached
 * itself (`own`). A key a newer view of the account cached stays.
 */
function dropSupersededKey(
  userId: string,
  account: AccountView,
  own?: UnlockedAccount
): void {
  const held = unlockedAccount(userId);
  if (
    held &&
    (held === own ||
      held.commitment === toHex(account.list.head.accountKeyCommitment))
  )
    clearCachedAccountKeys(userId);
}

// --- Per-credential migration after the floor ------------------------------------

export interface MigratePqCredentialOptions {
  readonly ctx: E2eeContext;
  readonly account: AccountView;
  /** A credential already migrated, for both identity halves. */
  readonly migrated: PqCredential;
  /** The un-migrated passkey to migrate, with its own secret. */
  readonly credential: PqCredential;
}

/**
 * Migrates one passkey after the floor (ADR-024, Per-credential
 * migration): in a ceremony with that credential's secret it gets an
 * ML-KEM-768 target key, certified in a hybrid device-list entry, and the
 * current account key, the identity key and its ML-DSA seed by Seal 2.
 * Certifying needs both identity halves, so a migrated credential must
 * be presented in the same session. The Worker then drops the target's
 * historical wrap.
 */
export async function migratePqCredential(
  options: MigratePqCredentialOptions
): Promise<EncryptionState> {
  const { account } = options;
  // Every step and write request checks the lock (`writeRequest`).
  const ctx = operationContext(options.ctx);
  // The reload at the end reopens the account key: only while the session
  // and view that started the migration still hold.
  const requireSession = keyOperationGuard(ctx.userId, ctx.readScope);
  // Not gated on the rollout flag: the account already switched (checked
  // next), and pausing the rollout must not strand its un-migrated
  // credentials, which receive no account key after the floor.
  const list = account.list;
  if (!isSwitchedList(list) || !list.floor || !list.identityMlDsaKeyHash) {
    throw new PqSwitchError(
      'not-switched',
      'Turn on post-quantum protection before migrating a credential.'
    );
  }
  const floor = list.floor;
  const identityMlDsaKeyHash = list.identityMlDsaKeyHash;
  const target = targetOf(list, options.credential);
  const migratedTarget = targetOf(list, options.migrated);
  const pqTarget = list.unlockTargets.find(
    (t) => t.targetId === target.targetId
  )!;
  const pqMigrated = list.unlockTargets.find(
    (t) => t.targetId === migratedTarget.targetId
  )!;
  if (pqTarget.mlKemKeyHash) {
    throw new EncryptionFlowError(
      'invalid-request',
      'That credential is already migrated.'
    );
  }
  if (!pqMigrated.mlKemKeyHash) {
    throw new PqSwitchError(
      'migrated-credential-required',
      'Use a credential set up after the upgrade to re-enroll this one.'
    );
  }
  return ctx.store.withDeviceLock(ctx.userId, async () => {
    // Every key open, hash, seal and wrap below runs its primitives under
    // the operation's guard, so a lock at any point starts nothing after it.
    const guard = guardOf(ctx);
    const identity = await openPqCredentialRecords(
      ctx.userId,
      list,
      migratedTarget,
      pqMigrated.mlKemKeyHash!,
      floor.entryHash,
      identityMlDsaKeyHash,
      list.head.accountKeyCommitment,
      recordsOf(account.wraps, migratedTarget.targetId),
      options.migrated.secret,
      false,
      ctx.assertActive
    );
    const secret = new Uint8Array(options.credential.secret);
    let ecdhPkcs8: Bytes | null = null;
    let mlKemSeed: Bytes | null = null;
    try {
      const mlKem = await generateMlKem768KeyPair(guard);
      mlKemSeed = mlKem.seed;
      // The ceremony with this credential's own secret.
      ecdhPkcs8 = await openClassicalTarget(
        ctx.userId,
        list,
        account.wraps,
        target,
        secret,
        ctx.assertActive
      );
      const mlKemKeyHash = await pqPublicKeyHash(
        'ML-KEM-768',
        mlKem.publicKey,
        guard
      );
      const head = list.head;
      if (!isPqDeviceListEntry(head)) {
        throw new PqSwitchError('not-switched', 'The head is not version 4.');
      }
      const base = nextDeviceListEntry(list, {
        issuedAt: (ctx.now ?? Date.now)()
      });
      const entry: PqDeviceListEntry = {
        ...base,
        identityMlDsaKeyHash,
        devices: head.devices.map((device) => ({ ...device })),
        unlockTargets: head.unlockTargets.map((t) =>
          t.targetId === target.targetId ? { ...t, mlKemKeyHash } : { ...t }
        ),
        floor: null
      };
      const signed = await signPqDeviceListEntry(
        {
          ecdsaPrivateKey: identity.identityPrivateKey,
          mlDsaSeed: identity.identityMlDsaSeed,
          ...(ctx.assertActive ? { assertActive: ctx.assertActive } : {})
        },
        entry
      );
      const method = targetMethod(target);
      const recipient = {
        ecdhPublicKey: target.publicKey,
        mlKemPublicKey: mlKem.publicKey
      };
      const wraps: E2eeWrapInput[] = [
        {
          purpose: 'account-key',
          targetId: target.targetId,
          wrapped: b64(
            await sealKeyV2(
              recipient,
              identity.accountKey,
              sealContext('account-key', ctx.userId, method, target.targetId),
              guard
            )
          )
        },
        {
          purpose: 'identity-key',
          targetId: target.targetId,
          wrapped: b64(
            await sealKeyV2(
              recipient,
              identity.identityPkcs8,
              sealContext('identity-key', ctx.userId, method, target.targetId),
              guard
            )
          )
        },
        {
          purpose: 'identity-pq-key',
          targetId: target.targetId,
          wrapped: b64(
            await sealKeyV2(
              recipient,
              identity.identityMlDsaSeed,
              sealContext(
                'identity-pq-key',
                ctx.userId,
                method,
                target.targetId
              ),
              guard
            )
          )
        },
        {
          purpose: 'unlock-target-key',
          targetId: target.targetId,
          wrapped: b64(
            await wrapUnlockTargetKeyV2(
              secret,
              { ecdhPrivateKey: ecdhPkcs8, mlKemSeed: mlKem.seed },
              v2Context(
                ctx.userId,
                list,
                target,
                identityMlDsaKeyHash,
                floor.entryHash
              ),
              guard
            )
          )
        }
      ];
      // Repair (wave 6A): a migrated target with no `identity-pq-key` (one
      // a Worker without migration 0075 accepted) gets the ML-DSA seed now,
      // once; the Worker takes it in any version 4 append.
      wraps.push(
        ...(await seedRepairs(ctx, account, entry, identity.identityMlDsaSeed, [
          target.targetId
        ]))
      );
      ctx.assertActive?.();
      const request: E2eePqDeviceListAppendRequest = {
        generation: account.generation,
        entry: b64(signed.entry),
        signature: b64(signed.signature),
        wraps,
        pqKeys: [b64(encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey))]
      };
      const response = await writeRequest(ctx, () =>
        ctx.api.appendDeviceList(request)
      );
      const accepted = await verifyAccountDeviceListPq(
        ctx.userId,
        response.current!,
        { pin: list.pin }
      );
      const writtenHash = await deviceListEntryHash(signed.entry);
      if (!accepted.entries.some((e) => sameBytes(e.hash, writtenHash))) {
        throw new EncryptionFlowError(
          'key-mismatch',
          'The server answered without the device-list entry just written.'
        );
      }
      await ctx.store.withTrustLock(ctx.userId, async () => {
        await ctx.store.savePin(ctx.userId, accepted, {
          verifiedAgainst: list.pin
        });
        recordPqFloorMarker(accepted);
      });
      requireSession();
      return await loadEncryption({
        ...ctx,
        assertActive: () => {
          ctx.assertActive?.();
          requireSession();
        }
      });
    } finally {
      secret.fill(0);
      ecdhPkcs8?.fill(0);
      mlKemSeed?.fill(0);
      identity.identityPkcs8.fill(0);
      identity.identityMlDsaSeed.fill(0);
      identity.accountKey.fill(0);
    }
  });
}

// --- Unlock after the floor (receive side) --------------------------------------

/**
 * A recovery-key or passkey unlock of a switched account: a migrated
 * credential opens its `unlock-target-key` version 2 and the Seal 2
 * records; an un-migrated one is refused with `historical-only`, and
 * gets only `openHistoricalAccount`. Never a Seal 1 record.
 */
export async function openTargetIdentityPq(
  ctx: E2eeContext,
  account: AccountView,
  target: UnlockTarget,
  secret: Uint8Array,
  exportIdentity = false
): Promise<OpenedPqCredential> {
  const list = account.list;
  if (!isSwitchedList(list) || !list.floor || !list.identityMlDsaKeyHash) {
    throw new PqSwitchError('not-switched', 'The account has not switched.');
  }
  const pqTarget = list.unlockTargets.find(
    (t) => t.targetId === target.targetId
  );
  if (!pqTarget?.mlKemKeyHash) {
    throw new PqSwitchError(
      'historical-only',
      'This passkey was set up before the post-quantum upgrade. It can still read what was saved before it, and can be re-enrolled with a credential set up after.'
    );
  }
  const records = recordsOf(account.wraps, target.targetId);
  for (const [what, record] of [
    ['account key', records.accountKey],
    ['identity key', records.identityKey],
    ['identity post-quantum key', records.identityPqKey]
  ] as const) {
    refuseSeal1AfterFloor(ctx.userId, list, record, what);
  }
  return openPqCredentialRecords(
    ctx.userId,
    list,
    target,
    pqTarget.mlKemKeyHash,
    list.floor.entryHash,
    list.identityMlDsaKeyHash,
    list.head.accountKeyCommitment,
    records,
    secret,
    exportIdentity,
    ctx.assertActive
  );
}

/**
 * A device's post-quantum unlock keys, as its key store holds them
 * (wave 4C adds them); null for a device without them (pending).
 */
export type PqDeviceRecipient = (
  device: StoredDevice
) => Promise<SealV2Recipient | null>;

/**
 * Opens this device's account key after the floor: Seal 2 only, to a
 * device the list certifies with PQ keys. A pending device has none, and
 * a Seal 1 record is a downgrade.
 */
export async function openDeviceAccountKeyPq(
  ctx: E2eeContext & { readonly pqDeviceRecipient?: PqDeviceRecipient },
  list: VerifiedDeviceList,
  device: StoredDevice,
  sealed: Uint8Array,
  method: 'device' | 'device-approval'
): Promise<Bytes> {
  refuseSeal1AfterFloor(ctx.userId, list, sealed, 'account key');
  // Every primitive below runs under the operation's guard.
  const guard = guardOf(ctx);
  if (method === 'device' && isSwitchedList(list)) {
    // Pending devices receive nothing new (`context-mismatch` from the
    // library), so they unlock by recovery key or passkey until upgraded.
    certifiedPqDevice(
      list,
      await publicKeyHash(device.signingPublicKey, guard)
    );
  }
  const recipient = await ctx.pqDeviceRecipient?.(device);
  if (!recipient) {
    throw new EncryptionFlowError(
      'not-certified',
      'This device has no post-quantum keys yet. Unlock it with your recovery key or a passkey.'
    );
  }
  // The open checks the guard as it starts, after the recipient's awaits
  // (a device-record read, a seed open), and around each of its primitives.
  return openSealedKeyV2(
    recipient,
    sealed,
    {
      purpose: 'account-key',
      userId: ctx.userId,
      method,
      unlockId: device.deviceId
    },
    guard
  );
}

// --- The historical unlock ---------------------------------------------------------

/**
 * K₁, opened by an un-migrated credential's historical unlock: read-only,
 * never the current key, never used to wrap anything.
 */
export interface HistoricalAccount extends HistoricalAccess {
  readonly list: VerifiedPqDeviceList;
}

/**
 * Forgets an account's historical key. It is held in
 * `historicalAccess.ts`, never in `unlockedKeys.ts`, and goes whenever the
 * key session leaves 'ready' or the account locks.
 */
export function forgetHistoricalAccount(userId: string): void {
  forgetHistoricalKey(userId);
}

/** The historical unlock this page holds for the account, if any. */
export function heldHistoricalAccount(
  userId: string
): HistoricalAccount | null {
  return (heldHistoricalKey(userId)?.access as HistoricalAccount) ?? null;
}

/**
 * The read-only historical unlock of an un-migrated passkey after the
 * floor (ADR-024, Per-credential migration). It opens only its target's
 * retained Seal 1 `account-key` record, the historical wrap the floor
 * names, and checks the key against the `accountKeyCommitment` of the last
 * pre-floor entry (not the head's). It never opens the `identity-key`
 * record, so it gives no identity signing. The returned account opens
 * project keys by `historicalProjectKeys` only.
 *
 * This is the one Seal 1 record the floor admits on receive; it needs no
 * flag, because it writes nothing.
 */
export async function openHistoricalAccount(
  ctx: E2eeContext,
  account: AccountView,
  credential: Extract<PqCredential, { kind: 'passkey' }>
): Promise<HistoricalAccount> {
  // Closing the view that asked, a lock or a sign-out ends the unlock, and
  // so does the caller's own guard (a credential unlock's operation).
  const session = keyOperationGuard(ctx.userId, ctx.readScope);
  const requireSession = () => {
    ctx.assertActive?.();
    session();
  };
  // Every hash, import, open and check below runs under it.
  const guard: GuardOptions = { assertActive: requireSession };
  const list = account.list;
  if (!isSwitchedList(list) || !list.floor?.preFloor) {
    throw new PqSwitchError(
      'no-historical-unlock',
      'This account has no keys from before a post-quantum upgrade.'
    );
  }
  const target = targetOf(list, credential);
  const live = list.unlockTargets.find((t) => t.targetId === target.targetId);
  if (live?.mlKemKeyHash) {
    throw new PqSwitchError(
      'no-historical-unlock',
      'This credential is migrated: unlock with it normally.'
    );
  }
  const record = wrapBytes(account.wraps, 'account-key', target.targetId);
  let expected: { preFloorSequence: number; accountKeyCommitment: Bytes };
  try {
    expected = await verifyHistoricalWrap(list, target.targetId, record, guard);
  } catch (error) {
    if (isE2eeError(error, 'context-mismatch')) {
      throw new PqSwitchError(
        'no-historical-unlock',
        'This credential has no historical unlock: it is migrated or was removed.'
      );
    }
    throw error;
  }
  const pkcs8 = await openClassicalTarget(
    ctx.userId,
    list,
    account.wraps,
    target,
    credential.secret,
    requireSession
  );
  let key: Bytes;
  try {
    key = await openSealedKey(
      {
        privateKey: await importEncryptionPrivateKey(pkcs8, false, guard),
        publicKey: target.publicKey
      },
      record,
      {
        purpose: 'account-key',
        userId: ctx.userId,
        method: 'passkey-prf',
        unlockId: target.targetId
      },
      guard
    );
  } finally {
    pkcs8.fill(0);
  }
  try {
    await checkHistoricalAccountKey(key, expected.accountKeyCommitment, guard);
  } catch (error) {
    key.fill(0);
    if (isE2eeError(error, 'authentication-failed')) {
      throw new EncryptionFlowError(
        'key-mismatch',
        'The historical account key does not match the one your device list certified before the upgrade.'
      );
    }
    throw error;
  }
  const historical: HistoricalAccount = {
    userId: ctx.userId,
    generation: account.generation,
    keySequence: accountKeySequences({
      entries: list.entries.slice(0, expected.preFloorSequence + 1)
    }).at(-1)!,
    targetId: target.targetId,
    list
  };
  try {
    requireSession();
  } catch (error) {
    key.fill(0);
    throw error;
  }
  holdHistoricalKey(historical, key);
  return historical;
}

interface AccountKeyId {
  readonly generation: number;
  readonly keySequence: number;
}

const compareKeyIds = (a: AccountKeyId, b: AccountKeyId) =>
  a.generation - b.generation || a.keySequence - b.keySequence;

/**
 * Whether `id` is reachable from K₁ (ADR open issue 4): K₁ itself and every
 * account key older than it, through `previous-account-key` (each replaced
 * key wrapped under its successor, so the walk only goes from newer to
 * older). K₂ and every later key are never reachable.
 */
export function reachableFromHistorical(
  historical: Pick<HistoricalAccount, 'generation' | 'keySequence'>,
  id: AccountKeyId
): boolean {
  return compareKeyIds(id, historical) <= 0;
}

/**
 * Opens an account key reachable from K₁, by walking the account-key
 * history down from K₁. Keys of the current identity are checked against
 * the commitments the verified list certifies. Returns a copy.
 *
 * Runs under the session as it starts (#2646 final re-check): a lock, a
 * sign-out, closing the view that asked or forgetting the historical
 * unlock stops it before the next primitive, and K₁ is copied only once
 * the history is read, so no copy outlives the unlock.
 */
export async function openHistoricalAccountKey(
  ctx: Pick<E2eeContext, 'userId' | 'api'> &
    Partial<Pick<E2eeContext, 'readScope'>>,
  historical: HistoricalAccount,
  target: AccountKeyId
): Promise<Bytes> {
  const session = keyOperationGuard(ctx.userId, ctx.readScope);
  const held = (): Uint8Array => {
    const current = heldHistoricalKey(ctx.userId);
    if (!current || current.access !== historical) {
      throw new EncryptionFlowError(
        'not-unlocked',
        'Unlock with the passkey again to read older projects.'
      );
    }
    return current.key;
  };
  held();
  if (!reachableFromHistorical(historical, target)) {
    throw new PqSwitchError(
      'historical-only',
      'That key was made after the post-quantum upgrade: this passkey cannot open it.'
    );
  }
  const requireHeld = () => {
    session();
    held();
  };
  const guard: GuardOptions = { assertActive: requireHeld };
  requireHeld();
  if (compareKeyIds(target, historical) === 0) return held().slice();
  const list = historical.list;
  const sequences = accountKeySequences(list).filter(
    (s) => s <= historical.keySequence
  );
  const { history } = await ctx.api.accountKeyHistory();
  requireHeld();
  let key: Bytes = held().slice();
  try {
    const rows = new Map<string, E2eeAccountKeyHistoryRecord>();
    for (const row of history) {
      if (compareKeyIds(row, historical) < 0) {
        rows.set(`${row.generation}:${row.keySequence}`, row);
      }
    }
    const ordered = [...rows.values()].sort(compareKeyIds);
    let step: AccountKeyId = historical;
    for (;;) {
      const index =
        step.generation === historical.generation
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
      const opened = await unwrapKey(
        key,
        fromBase64Url(row.wrapped),
        {
          purpose: 'previous-account-key',
          userId: ctx.userId,
          generation: previous.generation,
          keySequence: previous.keySequence
        },
        guard
      );
      key.fill(0);
      key = opened;
      if (previous.generation === historical.generation) {
        const certified =
          list.entries[previous.keySequence]?.entry.accountKeyCommitment;
        if (
          !certified ||
          !sameBytes(await accountKeyCommitment(key, guard), certified)
        ) {
          throw new EncryptionFlowError(
            'key-mismatch',
            'An older account key does not match the one your device list certified.'
          );
        }
      }
      if (compareKeyIds(previous, target) === 0) {
        requireHeld();
        return key;
      }
      step = previous;
    }
  } catch (error) {
    key.fill(0);
    throw error;
  }
}

/**
 * The project-group view of a historical unlock, for the page's read-only
 * project store: its "current" key is K₁, it opens only keys reachable
 * from K₁, and `historical` makes `requireEpochWrapKey` refuse every wrap.
 * A key after K₁ reads as `missing-wrap`, so a wrap under K₂ is skipped
 * like one the history no longer reaches, and archives of reached epochs
 * still open the epochs they carry. Pair it with no certifying device.
 */
export function historicalProjectGroupAccount(
  ctx: Pick<E2eeContext, 'userId' | 'api'>,
  historical: HistoricalAccount
): ProjectGroupAccount {
  const open = async (target: AccountKeyId) => {
    try {
      return await openHistoricalAccountKey(ctx, historical, target);
    } catch (error) {
      if (error instanceof PqSwitchError && error.code === 'historical-only') {
        throw new EncryptionFlowError(
          'missing-wrap',
          'That key was made after the post-quantum upgrade: re-enroll this passkey to read it.'
        );
      }
      throw error;
    }
  };
  return {
    userId: historical.userId,
    list: historical.list,
    generation: historical.generation,
    historical: true,
    currentAccountKey: async () => ({
      key: await open(historical),
      generation: historical.generation,
      keySequence: historical.keySequence
    }),
    openAccountKey: (generation, keySequence) =>
      open({ generation, keySequence })
  };
}

/** What a historical unlock reaches in one project. */
export interface HistoricalProjectReach {
  /** Key epochs whose project key K₁ reaches, ascending. */
  readonly epochs: readonly number[];
  /** Of those, the epochs reached only through a key archive. */
  readonly throughArchives: readonly number[];
}

/** The project-key wrap and archive reads `historicalProjectKeys` needs. */
export interface HistoricalProjectSource {
  /** Every `project-key` wrap of this account in the project. */
  projectKeyWraps(projectId: string): Promise<
    readonly {
      readonly keyEpoch: number;
      readonly accountKeyGeneration: number;
      readonly accountKeySequence: number;
      readonly wrapped: string;
    }[]
  >;
  /**
   * The earlier epochs' keys the key archive of `keyEpoch` carries, opened
   * with that epoch's project key and verified (signer, binding); null
   * when the epoch has no archive.
   */
  archivedKeys(
    projectId: string,
    keyEpoch: number,
    projectKey: Uint8Array
  ): Promise<
    readonly { readonly keyEpoch: number; readonly key: Uint8Array }[] | null
  >;
  /** Keeps an opened project key for this page's reads. */
  remember?(projectId: string, keyEpoch: number, key: Uint8Array): void;
}

/**
 * The historical unlock's reach in one project (ADR-024 open issue 4,
 * stated by K₁ reachability, not by floor time):
 *
 * 1. Account keys: K₁ and every older key (`reachableFromHistorical`).
 * 2. Epoch keys: every key epoch with a `project-key` wrap under one of
 *    those keys. A wrap under K₂ or a later key is never opened.
 * 3. Archives: the key archive of a reached epoch, opened with that
 *    epoch's key, reaches the earlier epochs it carries, repeated until
 *    nothing new is reached. An epoch whose own wrap is missing or under
 *    K₂ is reached when a reached epoch's archive carries it.
 * 4. Versions: every version under a reached epoch, including one saved
 *    after the switch in such an epoch (each version key is wrapped under
 *    its epoch's project key).
 *
 * Nothing else: an epoch processed after the floor is wrapped under K₂
 * only, and archives carry only earlier epochs, so it is unreachable from
 * K₁ whatever its time. The historical unlock never opens a rejoin PSK
 * (it makes no MLS state) and never wraps anything.
 */
export async function historicalProjectKeys(
  ctx: Pick<E2eeContext, 'userId' | 'api'>,
  historical: HistoricalAccount,
  projectId: string,
  source: HistoricalProjectSource
): Promise<
  HistoricalProjectReach & { readonly keys: ReadonlyMap<number, Bytes> }
> {
  const keys = new Map<number, Bytes>();
  const direct = new Set<number>();
  const opened = new Map<string, Bytes>();
  try {
    for (const wrap of await source.projectKeyWraps(projectId)) {
      const id = {
        generation: wrap.accountKeyGeneration,
        keySequence: wrap.accountKeySequence
      };
      if (!reachableFromHistorical(historical, id)) continue;
      if (keys.has(wrap.keyEpoch)) continue;
      const name = `${id.generation}:${id.keySequence}`;
      let accountKey = opened.get(name);
      if (!accountKey) {
        try {
          accountKey = await openHistoricalAccountKey(ctx, historical, id);
        } catch {
          continue; // No history down to it: not reachable.
        }
        opened.set(name, accountKey);
      }
      try {
        keys.set(
          wrap.keyEpoch,
          await unwrapKey(accountKey, fromBase64Url(wrap.wrapped), {
            purpose: 'project-key',
            userId: ctx.userId,
            projectId,
            keyEpoch: wrap.keyEpoch
          })
        );
        direct.add(wrap.keyEpoch);
      } catch {
        // A wrap that does not open under the key it names reaches nothing.
      }
    }
    // Archives, newest first, until closed.
    const visited = new Set<number>();
    for (;;) {
      const next = [...keys.keys()]
        .filter((epoch) => !visited.has(epoch))
        .sort((a, b) => b - a)[0];
      if (next === undefined) break;
      visited.add(next);
      let carried: Awaited<ReturnType<HistoricalProjectSource['archivedKeys']>>;
      try {
        carried = await source.archivedKeys(projectId, next, keys.get(next)!);
      } catch {
        continue; // An archive that does not verify reaches nothing.
      }
      for (const archived of carried ?? []) {
        if (archived.keyEpoch >= next || keys.has(archived.keyEpoch)) continue;
        keys.set(archived.keyEpoch, new Uint8Array(archived.key));
      }
    }
    for (const [epoch, key] of keys) source.remember?.(projectId, epoch, key);
    const epochs = [...keys.keys()].sort((a, b) => a - b);
    return {
      epochs,
      throughArchives: epochs.filter((epoch) => !direct.has(epoch)),
      keys
    };
  } finally {
    for (const key of opened.values()) key.fill(0);
  }
}

// --- Status ----------------------------------------------------------------------

export type PqCredentialState =
  /** Has an ML-KEM target certified after the floor. */
  | 'migrated'
  /** Live but un-migrated: only the historical unlock. */
  | 'pending'
  /** Named by the floor's historical wraps and since removed. */
  | 'retired';

export interface PqAccountStatus {
  readonly switched: boolean;
  /** This browser has the account's floor marker. */
  readonly marked: boolean;
  readonly floorSequence: number | null;
  /** Lowercase hex, or null before the floor. */
  readonly floorEntryHash: string | null;
  readonly credentials: readonly {
    readonly targetId: string;
    readonly kind: UnlockTarget['kind'];
    readonly state: PqCredentialState;
  }[];
  readonly devices: readonly {
    readonly deviceId: string;
    /** Certified with PQ keys; false for a pending device. */
    readonly postQuantum: boolean;
  }[];
}

/**
 * The account's post-quantum status, from its verified list and this
 * browser's marker, for Settings › Encryption: whether it switched, its
 * floor, each credential as migrated, pending or retired, and each device
 * as post-quantum or pending. Reads only.
 */
export function readPqAccountStatus(
  account: Pick<AccountView, 'userId' | 'list'>,
  markers: PqFloorMarkerStore = pqFloorMarkers()
): PqAccountStatus {
  const list = account.list;
  const marked = markers.load(account.userId) !== null;
  if (!isSwitchedList(list) || !list.floor) {
    return {
      switched: false,
      marked,
      floorSequence: null,
      floorEntryHash: null,
      credentials: list.unlockTargets.map((t) => ({
        targetId: t.targetId,
        kind: t.kind,
        state: 'pending' as const
      })),
      devices: list.devices.map((d) => ({
        deviceId: d.deviceId,
        postQuantum: false
      }))
    };
  }
  const live = new Set(list.unlockTargets.map((t) => t.targetId));
  return {
    switched: true,
    marked,
    floorSequence: list.floor.sequence,
    floorEntryHash: toHex(list.floor.entryHash),
    credentials: [
      ...list.unlockTargets.map((t) => ({
        targetId: t.targetId,
        kind: t.kind,
        state: t.mlKemKeyHash ? ('migrated' as const) : ('pending' as const)
      })),
      ...list.floor.historicalWraps
        .filter((w) => !live.has(w.targetId))
        .map((w) => ({
          targetId: w.targetId,
          kind: 'passkey' as const,
          state: 'retired' as const
        }))
    ],
    devices: list.devices.map((d) => ({
      deviceId: d.deviceId,
      postQuantum: d.pq !== null
    }))
  };
}
