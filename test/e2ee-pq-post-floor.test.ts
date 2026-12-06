/**
 * ADR-024 stage (b), wave 6B: the account flows after a switched account's
 * PQ floor that were refused before (account-key rotation on removal, a
 * new passkey, a new recovery key, the approver's access for a version 3
 * approval, the contacts list under the floor rule). A classical account
 * is set up against the real Worker and switched by `commitPqSwitch`; the
 * version 4 writes then go to a thin in-memory layer that stores what the
 * stage (b) Worker would (waves 3A, 3B and 6A own the real routes), so
 * these tests exercise exactly what the client writes and accepts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  accountKeyCommitment,
  accountKeySequences,
  fromBase64Url,
  generateRecoveryKey,
  generateSymmetricKey,
  nextContactsEntry,
  publicKeyHash,
  sealContactsEntries,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import {
  SEAL_VERSION_2,
  decodeHybridIdentityTransition,
  decodePqDeviceListEntry,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  openSealedKeyV2,
  pqPublicKeyHash,
  sealContactsEntriesHybrid,
  signPqKeyAnnouncement,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountKeyHistoryRecord,
  E2eeAccountResponse,
  E2eeAppendDeviceListRequest,
  E2eeContactsEntryRecord,
  E2eeReplacedIdentityRecord,
  E2eeReplaceIdentityRequest,
  E2eeRevocationCutoffsResponse
} from '@openzcad/shared';
import { admitDevelopmentE2eeWrite } from '../apps/web/worker/e2eeWriteAuthorization';
import { handleE2eeRequest } from '../apps/web/worker/e2ee';
import {
  addPasskey,
  enrollWithRecoveryKey,
  loadEncryption,
  lockAccount,
  needsPqCredentialUnlock,
  openHybridIdentity,
  removeDevice,
  removePasskey,
  replaceRecoveryKey,
  setUpEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState,
  type RemovalParticipantStep
} from '../apps/web/src/lib/e2ee/accountKeys';
import {
  createE2eeApi,
  E2eeApiError,
  type E2eeApi
} from '../apps/web/src/lib/e2ee/e2eeApi';
import { memoryDeviceStore } from '../apps/web/src/lib/e2ee/deviceStore';
import {
  memoryPendingCutoffs,
  removalParticipant
} from '../apps/web/src/lib/e2ee/deviceRemoval';
import {
  allowKeySession,
  getKeySessionRevision
} from '../apps/web/src/lib/e2ee/keySession';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting,
  type PqFloorMarkerStore
} from '../apps/web/src/lib/e2ee/pqFloorMarker';
import { memoryPqKeyStore } from '../apps/web/src/lib/e2ee/pqKeyStore';
import {
  getOrCreatePqDeviceKeys,
  storedPqDeviceRecipient
} from '../apps/web/src/lib/e2ee/pqDeviceKeys';
import {
  commitPqSwitch,
  markerText,
  openDeviceAccountKeyPq,
  openTargetIdentityPq,
  PqSwitchError,
  type E2eePqDeviceListAppendRequest,
  type PqCredential
} from '../apps/web/src/lib/e2ee/pqSwitch';
import {
  addPasskeyPq,
  grantNamesOtherIdentity,
  replaceRecoveryKeyPq,
  rotateAccountKeysPq
} from '../apps/web/src/lib/e2ee/pqPostFloor';
import { pagePqApprovalAccess } from '../apps/web/src/lib/e2ee/pqApprovalPage';
import {
  hybridCertification,
  signHybridApprovalGrant,
  signHybridCertification
} from '../apps/web/src/lib/e2ee/pqDeviceApproval';
import {
  contactsContext,
  ContactsError,
  loadContacts,
  untrustContact,
  type ContactsApi
} from '../apps/web/src/lib/e2ee/contacts';
import {
  EMPTY_CONTACTS_HASH,
  EMPTY_CONTACTS_SEQUENCE,
  memoryContactPins
} from '../apps/web/src/lib/e2ee/contactPins';
import {
  clearCachedAccountKeys,
  rememberUnlockedAccount,
  unlockedAccount
} from '../apps/web/src/lib/e2ee/unlockedKeys';
import { mlDsa65 } from '../packages/crypto/src/ml-dsa';
import { mlKem768 } from '../packages/crypto/src/ml-kem';
import { everyLockPoint } from '../packages/crypto/src/test-support';
import { attachSendCheck, runSendCheck } from '../apps/web/src/lib/sendChecks';
import type { PreparedPqSwitch } from '../apps/web/src/lib/e2ee/pqSwitchPrepare';
import type { PasskeySecret } from '../apps/web/src/lib/e2ee/passkeys';
import { d1Database, migratedDatabase } from './d1-sqlite';

const USER = 'user_alice';
const NOW = 1_760_000_000_000;
const KEEP = 'pk_keep';
const OLD = 'pk_old';
const NEW = 'pk_new';
const THIRD = 'pk_third';
const passkeySecret = (id: string) =>
  new Uint8Array(32).fill(id === KEEP ? 0x72 : id === NEW ? 0x73 : 0x71);

let markers: PqFloorMarkerStore;

beforeEach(() => {
  allowKeySession(getKeySessionRevision());
  markers = localStoragePqFloorMarkers(null);
  setPqFloorMarkersForTesting(markers);
});

function realFetcher(db: DatabaseSync) {
  const DB = d1Database(db);
  const env = { DB, AUTH_MODE: 'development', ENVIRONMENT: 'development' };
  return async (path: string, init?: RequestInit) => {
    const session = { userId: USER };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(init?.method ?? 'GET'))
      await admitDevelopmentE2eeWrite(DB, session);
    return handleE2eeRequest(
      new Request(`https://zcad.test${path}`, init),
      env,
      session,
      true
    );
  };
}

/** What the stage (b) Worker stores for one account, after the floor. */
interface PqServer {
  real: E2eeApi;
  pqEnabled: boolean;
  snapshot: E2eeAccountResponse | null;
  history: E2eeAccountKeyHistoryRecord[];
  announcements: { deviceId: string; statement: string; signature: string }[];
  keys: { keyHash: string; record: string }[];
  appends: E2eePqDeviceListAppendRequest[];
  replacements: (E2eeReplaceIdentityRequest & { pqKeys: string[] })[];
  /** What the fake keeps for `replacements`: one per replacement. */
  replacementChain: E2eeReplacedIdentityRecord[];
  /** Serve the replaced generation beside a version 2 transition (6A). */
  serveReplaced: boolean;
  /** Serve every retained replaced generation (`replacements`, #2614). */
  serveReplacements: boolean;
  /** A Worker before migration 0075: a seed repair is unavailable (503). */
  refuseSeedRepairs: boolean;
  /** Runs as a refused seed repair's 503 goes back. */
  onRefusedRepair?: () => void;
  /**
   * Runs where the transport hands a write off, after the request was
   * built: its send check (`writeRequest`) runs right after.
   */
  beforeSend?: () => void;
  /**
   * Runs once a version 4 append or a replacement is stored, before the
   * answer goes back.
   */
  afterCommit?: () => Promise<void>;
}

/**
 * The transport's handoff, as `e2eeApi.ts` and the desktop bridge make it:
 * the send check is attached while the request is built, and run right
 * before it leaves, after the transport's own awaits.
 */
async function handOff(hook: (() => void) | undefined): Promise<void> {
  const init = attachSendCheck({});
  await Promise.resolve();
  hook?.();
  runSendCheck(init);
}

const isVersion4 = (entry: string) => fromBase64Url(entry)[3] === 4;

async function keyRecord(record: string) {
  const bytes = fromBase64Url(record);
  const algorithm = bytes[4] === 1 ? 'ML-DSA-65' : 'ML-KEM-768';
  return {
    keyHash: toHex(await pqPublicKeyHash(algorithm, bytes.slice(5))),
    record
  };
}

function pqApi(srv: PqServer): E2eeApi {
  const withPq = (response: E2eeAccountResponse): E2eeAccountResponse => {
    const copy = structuredClone(response);
    if (copy.current) {
      Object.assign(copy.current, {
        pq: { announcements: srv.announcements, keys: srv.keys }
      });
    }
    return copy;
  };
  return {
    ...srv.real,
    config: async () => ({
      ...(await srv.real.config()),
      ...(srv.pqEnabled ? { pqSwitchEnabled: true } : {})
    }),
    account: async () => withPq(srv.snapshot ?? (await srv.real.account())),
    accountKeyHistory: async () =>
      srv.snapshot
        ? { history: structuredClone(srv.history) }
        : srv.real.accountKeyHistory(),
    appendDeviceList: async (input: E2eeAppendDeviceListRequest) => {
      await handOff(srv.beforeSend);
      const request = input as E2eePqDeviceListAppendRequest;
      if (!isVersion4(request.entry) && !srv.snapshot) {
        return srv.real.appendDeviceList(input);
      }
      srv.snapshot ??= await srv.real.account();
      if (srv.history.length === 0) {
        srv.history = (await srv.real.accountKeyHistory()).history;
      }
      const current = srv.snapshot.current!;
      if (request.generation !== current.generation) {
        throw new E2eeApiError(409, 'Stale generation.', 'E2EE_CONFLICT');
      }
      const repairing = request.wraps.some(
        (w) =>
          w.purpose === 'identity-pq-key' &&
          current.wraps.some(
            (held) =>
              held.purpose === 'unlock-target-key' &&
              held.targetId === w.targetId
          )
      );
      if (repairing && srv.refuseSeedRepairs) {
        srv.onRefusedRepair?.();
        throw new E2eeApiError(
          503,
          'Encryption is temporarily unavailable.',
          'E2EE_UNAVAILABLE'
        );
      }
      srv.appends.push(structuredClone(request));
      const sequence = current.entries.length;
      current.entries.push({
        sequence,
        entry: request.entry,
        signature: request.signature
      });
      if (request.history) {
        // A rotation deletes every current account-key wrap first.
        current.wraps = current.wraps.filter(
          (w) => w.purpose !== 'account-key' && w.purpose !== 'encryption-key'
        );
      }
      for (const wrap of request.wraps) {
        current.wraps = current.wraps.filter(
          (w) => !(w.purpose === wrap.purpose && w.targetId === wrap.targetId)
        );
        current.wraps.push({ ...wrap, keySequence: sequence });
      }
      if (request.history) {
        srv.history.push({ ...request.history, createdAt: 'now' });
      }
      for (const record of request.pqKeys ?? []) {
        srv.keys.push(await keyRecord(record));
      }
      const after = srv.afterCommit;
      srv.afterCommit = undefined;
      await after?.();
      return withPq(srv.snapshot);
    },
    replaceIdentity: async (input) => {
      await handOff(srv.beforeSend);
      const request = input as E2eeReplaceIdentityRequest & {
        pqKeys: string[];
      };
      if (!isVersion4(request.entry)) return srv.real.replaceIdentity(input);
      srv.replacements.push(structuredClone(request));
      const previous = srv.snapshot?.current;
      if (!previous) throw new Error('No identity to replace.');
      // 6A's shape: the replaced generation beside a version 2 transition.
      // Only the records the check needs (#2614): the replaced identity's
      // ML-DSA key and the one that signed the transition replacing it.
      const floor = previous.entries
        .map((row) => fromBase64Url(row.entry))
        .find((entry) => entry[3] === 4)!;
      const needed = new Set([
        toHex(decodePqDeviceListEntry(floor).identityMlDsaKeyHash),
        toHex(
          decodeHybridIdentityTransition(
            fromBase64Url(request.transition.statement)
          ).signerMlDsaKeyHash
        )
      ]);
      const replaced: E2eeReplacedIdentityRecord = {
        generation: previous.generation,
        identityKey: previous.identityKey,
        entries: structuredClone(previous.entries),
        pqKeys: structuredClone(srv.keys.filter((k) => needed.has(k.keyHash)))
      };
      // Every generation version 2 transitions lead here from, oldest
      // first, each with the transition that replaced it.
      const replacements = [
        ...structuredClone(srv.replacementChain),
        { ...replaced, replacedBy: request.transition }
      ];
      srv.replacementChain = replacements;
      srv.keys = await Promise.all(request.pqKeys.map(keyRecord));
      srv.announcements = [];
      srv.history.push({ ...request.history, createdAt: 'now' });
      const snapshot: E2eeAccountResponse = {
        current: {
          generation: request.generation,
          identityKey: request.identityKey,
          createdAt: 'now',
          entries: [
            { sequence: 0, entry: request.entry, signature: request.signature }
          ],
          transition: request.transition,
          wraps: request.wraps.map((w) => ({ ...w, keySequence: 0 })),
          ...(srv.serveReplaced ? { replaced } : {}),
          ...(srv.serveReplaced && srv.serveReplacements
            ? { replacements: structuredClone(replacements) }
            : {})
        },
        previous: []
      };
      srv.snapshot = snapshot;
      const after = srv.afterCommit;
      srv.afterCommit = undefined;
      await after?.();
      return withPq(snapshot);
    }
  };
}

function fakePasskeys() {
  const select = async (id: string): Promise<PasskeySecret> => ({
    targetId: id,
    secret: passkeySecret(id),
    enrollmentLabel: `OpenZCAD encryption ${id}`
  });
  let next = OLD;
  return {
    create: vi.fn(async () => select(next)),
    get: vi.fn(async () => select(next)),
    use(id: string) {
      next = id;
    }
  };
}

function ready(state: EncryptionState): AccountView {
  if (state.kind !== 'ready')
    throw new Error(`Expected ready, got ${state.kind}`);
  return state.account;
}

/**
 * A classical account (recovery key, passkeys `OLD` and `KEEP`, a laptop
 * with stored PQ keys it announced, a tablet that never did), switched:
 * the recovery key and `KEEP` migrated, `OLD` left un-migrated, the tablet
 * pending.
 */
async function switched() {
  const db = migratedDatabase();
  db.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).run(
    USER,
    'alice@example.com',
    '2026-10-20T00:00:00.000Z'
  );
  const srv: PqServer = {
    real: createE2eeApi(realFetcher(db)),
    pqEnabled: true,
    snapshot: null,
    history: [],
    announcements: [],
    keys: [],
    appends: [],
    replacements: [],
    replacementChain: [],
    serveReplaced: true,
    serveReplacements: true,
    refuseSeedRepairs: false
  };
  const recovery = await generateRecoveryKey();
  const passkeys = fakePasskeys();
  const laptop: E2eeContext = {
    userId: USER,
    api: pqApi(srv),
    store: memoryDeviceStore(),
    now: () => NOW,
    passkeys,
    pqKeys: memoryPqKeyStore()
  };
  let account = ready(
    await setUpEncryption(laptop, {
      recoverySecret: recovery.secret,
      label: 'Laptop'
    })
  );
  passkeys.use(OLD);
  account = ready(await addPasskey(laptop, account, recovery.secret));
  passkeys.use(KEEP);
  ready(await addPasskey(laptop, account, recovery.secret));
  const tablet: E2eeContext = {
    userId: USER,
    api: pqApi(srv),
    store: memoryDeviceStore(),
    now: () => NOW
  };
  const tabletView = (await loadEncryption(tablet)) as {
    account: AccountView;
  };
  ready(
    await enrollWithRecoveryKey(
      tablet,
      tabletView.account,
      recovery.secret,
      'Tablet'
    )
  );
  account = ready(await loadEncryption(laptop));
  const device = (await laptop.store.loadDevice(USER))!;
  const tabletId = (await tablet.store.loadDevice(USER))!.deviceId;
  const laptopPq = await getOrCreatePqDeviceKeys(
    { ...laptop, api: laptop.api },
    device
  );
  const announcement = await signPqKeyAnnouncement(device.signing.privateKey, {
    userId: USER,
    identityKeyHash: account.list.identityKeyHash,
    deviceId: device.deviceId,
    signingKeyHash: await publicKeyHash(device.signingPublicKey),
    mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', laptopPq.mlDsaPublicKey),
    mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', laptopPq.mlKemPublicKey),
    issuedAt: NOW
  });
  srv.announcements.push({
    deviceId: device.deviceId,
    statement: toBase64Url(announcement.statement),
    signature: toBase64Url(announcement.signature)
  });
  srv.keys.push(
    await keyRecord(
      toBase64Url(encodePqPublicKeyRecord('ML-DSA-65', laptopPq.mlDsaPublicKey))
    ),
    await keyRecord(
      toBase64Url(
        encodePqPublicKeyRecord('ML-KEM-768', laptopPq.mlKemPublicKey)
      )
    )
  );
  const head = account.list.entries.at(-1)!;
  const prepared: PreparedPqSwitch = {
    version: 1,
    userId: USER,
    generation: account.generation,
    preparedAt: NOW,
    recovery: {
      verified: true,
      targetId: account.list.unlockTargets.find(
        (t) => t.kind === 'recovery-key'
      )!.targetId
    },
    preSwitchKey: {
      generation: account.generation,
      keySequence: accountKeySequences(account.list).at(-1)!,
      commitment: account.list.head.accountKeyCommitment
    },
    deviceListHead: {
      identityKeyHash: account.list.identityKeyHash,
      sequence: head.entry.sequence,
      entryHash: head.hash
    },
    contactsHead: null,
    projects: [],
    ready: true
  };
  const recoveryCredential = (): PqCredential => ({
    kind: 'recovery-key',
    secret: new Uint8Array(recovery.secret)
  });
  const committed = await commitPqSwitch(prepared, {
    ctx: laptop,
    account,
    credentials: [
      recoveryCredential(),
      { kind: 'passkey', targetId: KEEP, secret: passkeySecret(KEEP) }
    ],
    recoveryTest: async () => recoveryCredential(),
    readContactsFence: async () => ({ head: null, recordHash: null }),
    markers
  });
  srv.appends.length = 0;
  return {
    srv,
    laptop,
    passkeys,
    recovery,
    device,
    tabletId,
    laptopPq,
    tablet,
    account: ready(committed.state)
  };
}

type Switched = Awaited<ReturnType<typeof switched>>;

const recoveryTargetOf = (account: AccountView) =>
  account.list.unlockTargets.find((t) => t.kind === 'recovery-key')!;

const accountKeyWraps = (request: E2eePqDeviceListAppendRequest) =>
  request.wraps.filter((w) => w.purpose === 'account-key');

/** K as the page holds it, checked against the list's commitment. */
async function pageKeyMatches(account: AccountView): Promise<boolean> {
  const cached = unlockedAccount(USER);
  if (!cached) return false;
  return (
    toHex(await accountKeyCommitment(cached.accountKey)) ===
    toHex(account.list.head.accountKeyCommitment)
  );
}

describe('account-key rotation after the floor', () => {
  it('removes an un-migrated passkey: hybrid entry, the new key by Seal 2 only to certified keys, old under new', async () => {
    const f = await switched();
    const before = f.account.list.head.accountKeyCommitment;
    const account = ready(
      await removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    );
    const append = f.srv.appends.at(-1)!;
    expect(fromBase64Url(append.entry)[3]).toBe(4);
    // Seal 2 only, to the laptop and the migrated targets; the pending
    // tablet and the removed passkey receive nothing.
    const targets = accountKeyWraps(append)
      .map((w) => w.targetId)
      .sort();
    expect(targets).toEqual(
      [f.device.deviceId, recoveryTargetOf(account).targetId, KEEP].sort()
    );
    for (const wrap of accountKeyWraps(append)) {
      expect(fromBase64Url(wrap.wrapped)[0]).toBe(SEAL_VERSION_2);
    }
    expect(append.wraps.some((w) => w.targetId === f.tabletId)).toBe(false);
    expect(append.history).toBeDefined();
    expect(account.list.unlockTargets.some((t) => t.targetId === OLD)).toBe(
      false
    );
    expect(toHex(account.list.head.accountKeyCommitment)).not.toBe(
      toHex(before)
    );
    // The page wraps every later epoch under the new key.
    expect(await pageKeyMatches(account)).toBe(true);
    expect(account.unlocked).toBe(true);
    // A migrated credential opens the new key from its own records.
    const opened = await openTargetIdentityPq(
      f.laptop,
      account,
      recoveryTargetOf(account),
      f.recovery.secret
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
  });

  it('removes the pending device and hands the participant the ML-DSA seed for hybrid cutoffs', async () => {
    const f = await switched();
    const seeds: number[] = [];
    const participant: RemovalParticipantStep = {
      prepare: async () => undefined,
      cutoffsFor: async (step) => {
        seeds.push(step.identityMlDsaSeed?.byteLength ?? 0);
        return undefined;
      },
      complete: async (step) => {
        seeds.push(step.identityMlDsaSeed?.byteLength ?? 0);
      }
    };
    const account = ready(
      await removeDevice(
        f.laptop,
        f.account,
        f.tabletId,
        f.recovery.secret,
        participant
      )
    );
    expect(seeds).toEqual([32, 32]);
    expect(account.list.devices.map((d) => d.deviceId)).toEqual([
      f.device.deviceId
    ]);
    const entry = decodePqDeviceListEntry(
      fromBase64Url(f.srv.appends.at(-1)!.entry)
    );
    expect(entry.revoked).toEqual([
      expect.objectContaining({ id: f.tabletId, replacedBy: f.device.deviceId })
    ]);
    expect(await pageKeyMatches(account)).toBe(true);
  });

  it('still rotates with E2EE_PQ_SWITCH_ENABLED off: closing the gate never reaches a switched account', async () => {
    const f = await switched();
    f.srv.pqEnabled = false;
    const account = ready(
      await removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    );
    expect(f.srv.appends).toHaveLength(1);
    // A version 4 entry: the decoder refuses any other.
    expect(
      decodePqDeviceListEntry(fromBase64Url(f.srv.appends[0]!.entry)).sequence
    ).toBeGreaterThan(0);
    expect(account.list.unlockTargets.some((t) => t.targetId === OLD)).toBe(
      false
    );
  });

  it('refuses an un-migrated passkey as the authorization', async () => {
    const f = await switched();
    f.passkeys.use(OLD);
    await expect(
      removeDevice(f.laptop, f.account, f.tabletId, 'passkey')
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof PqSwitchError && e.code === 'historical-only'
    );
    expect(f.srv.appends).toHaveLength(0);
  });
});

describe('enrolling a device by credential after the floor', () => {
  it('certifies a new browser with its own PQ keys and delivers K by Seal 2 only', async () => {
    const f = await switched();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore()
    };
    lockAccount(USER);
    const view = await loadEncryption(phone);
    if (view.kind !== 'ready') throw new Error(view.kind);
    const account = ready(
      await enrollWithRecoveryKey(
        phone,
        view.account,
        f.recovery.secret,
        'Phone'
      )
    );
    const append = f.srv.appends.at(-1)!;
    expect(fromBase64Url(append.entry)[3]).toBe(4);
    expect(append.history).toBeUndefined();
    expect(append.pqKeys).toHaveLength(2);
    const id = (await phone.store.loadDevice(USER))!.deviceId;
    expect(append.wraps).toEqual([
      expect.objectContaining({ purpose: 'account-key', targetId: id })
    ]);
    expect(fromBase64Url(append.wraps[0]!.wrapped)[0]).toBe(SEAL_VERSION_2);
    const listed = (account.list as VerifiedPqDeviceList).devices.find(
      (d) => d.deviceId === id
    )!;
    expect(listed.pq).not.toBeNull();
    expect(account.deviceStatus).toBe('certified');
    expect(account.unlocked).toBe(true);
  });

  it('upgrades the pending device in its own row by its own recovery-key unlock', async () => {
    const f = await switched();
    const tablet: E2eeContext = { ...f.tablet, pqKeys: memoryPqKeyStore() };
    // Another browser: none of the laptop's unlocked keys.
    lockAccount(USER);
    const view = await loadEncryption(tablet);
    if (view.kind !== 'ready') throw new Error(view.kind);
    expect(view.account.unlocked).toBe(false);
    const account = ready(
      await enrollWithRecoveryKey(
        tablet,
        view.account,
        f.recovery.secret,
        'Tablet'
      )
    );
    const devices = (account.list as VerifiedPqDeviceList).devices;
    expect(devices).toHaveLength(2);
    expect(devices.find((d) => d.deviceId === f.tabletId)?.pq).not.toBeNull();
    expect(account.unlocked).toBe(true);
  });
});

describe('the identity seed of a target migrated without it', () => {
  it('is sealed by the next version 4 append, once, and left out where the Worker cannot store it', async () => {
    const f = await switched();
    const lacksSeed = () => {
      const current = f.srv.snapshot!.current!;
      current.wraps = current.wraps.filter(
        (w) => !(w.purpose === 'identity-pq-key' && w.targetId === KEEP)
      );
    };
    // A floor accepted before the Worker stored ML-DSA seeds kept none.
    lacksSeed();
    f.srv.refuseSeedRepairs = true;
    let account = ready(
      await removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    );
    // Refused once (503), then appended without the repair.
    expect(
      f.srv.appends.at(-1)!.wraps.some((w) => w.purpose === 'identity-pq-key')
    ).toBe(false);
    f.srv.refuseSeedRepairs = false;
    f.passkeys.use(NEW);
    account = ready(await addPasskey(f.laptop, account, f.recovery.secret));
    const repaired = f.srv.appends
      .at(-1)!
      .wraps.filter((w) => w.purpose === 'identity-pq-key')
      .map((w) => w.targetId)
      .sort();
    expect(repaired).toEqual([KEEP, NEW].sort());
    // The repaired passkey opens the identity's ML-DSA seed, the same one
    // the recovery key opens.
    const keep = account.list.unlockTargets.find((t) => t.targetId === KEEP)!;
    const byPasskey = await openTargetIdentityPq(
      f.laptop,
      account,
      keep,
      passkeySecret(KEEP)
    );
    const byRecovery = await openTargetIdentityPq(
      f.laptop,
      account,
      recoveryTargetOf(account),
      f.recovery.secret
    );
    expect(toHex(byPasskey.identityMlDsaSeed)).toBe(
      toHex(byRecovery.identityMlDsaSeed)
    );
    // Held now: the next append seals it to the new passkey alone.
    f.passkeys.use(THIRD);
    ready(await addPasskey(f.laptop, account, f.recovery.secret));
    expect(
      f.srv.appends
        .at(-1)!
        .wraps.filter((w) => w.purpose === 'identity-pq-key')
        .map((w) => w.targetId)
    ).toEqual([THIRD]);
  });
});

describe('a new passkey after the floor', () => {
  it('certifies an ML-KEM target key and seals K, the identity and its ML-DSA seed by Seal 2', async () => {
    const f = await switched();
    f.passkeys.use(NEW);
    const account = ready(
      await addPasskey(f.laptop, f.account, f.recovery.secret)
    );
    const append = f.srv.appends.at(-1)!;
    expect(fromBase64Url(append.entry)[3]).toBe(4);
    expect(append.history).toBeUndefined();
    const purposes = append.wraps
      .filter((w) => w.targetId === NEW)
      .map((w) => w.purpose as string)
      .sort();
    expect(purposes).toEqual([
      'account-key',
      'identity-key',
      'identity-pq-key',
      'unlock-target-key'
    ]);
    for (const wrap of append.wraps.filter(
      (w) => w.purpose !== 'unlock-target-key'
    )) {
      expect(fromBase64Url(wrap.wrapped)[0]).toBe(SEAL_VERSION_2);
    }
    expect(append.pqKeys).toHaveLength(1);
    const target = (account.list as VerifiedPqDeviceList).unlockTargets.find(
      (t) => t.targetId === NEW
    )!;
    expect(target.mlKemKeyHash).not.toBeNull();
    // The new passkey alone opens both identity halves and the current key.
    const opened = await openTargetIdentityPq(
      f.laptop,
      account,
      target,
      passkeySecret(NEW)
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
    expect(opened.identityMlDsaSeed.byteLength).toBe(32);
  });
});

/** Another browser that saw the switched identity: its own pin and marker. */
async function observer(f: Switched) {
  const ctx: E2eeContext = {
    userId: USER,
    api: pqApi(f.srv),
    store: memoryDeviceStore(),
    pqKeys: memoryPqKeyStore(),
    now: () => NOW
  };
  await ctx.store.savePin(USER, f.account.list);
  const own = localStoragePqFloorMarkers(null);
  own.save(markerText((f.account.list as VerifiedPqDeviceList).marker!));
  const as = async <T>(run: () => Promise<T>): Promise<T> => {
    setPqFloorMarkersForTesting(own);
    try {
      return await run();
    } finally {
      setPqFloorMarkersForTesting(markers);
    }
  };
  return {
    ctx,
    markers: own,
    as,
    load: (): Promise<EncryptionState> => as(() => loadEncryption(ctx)),
    /**
     * Adopts the replacing identity, as this browser's user would: a read
     * that only finds another identity records nothing of it, so the
     * marker and the pin move only with an enrolment (ADR-024, After the
     * floor; `persistDeviceList`).
     */
    adopt: (secret: Uint8Array): Promise<EncryptionState> =>
      as(async () => {
        const view = await loadEncryption(ctx);
        if (view.kind !== 'identity-changed') throw new Error(view.kind);
        return enrollWithRecoveryKey(ctx, view.account, secret, 'Observer');
      })
  };
}

describe('a new recovery key after the floor (identity replacement)', () => {
  it('starts the new identity at its own version 4 floor, with a version 2 transition by the old identity pair', async () => {
    const f = await switched();
    const other = await observer(f);
    const fresh = await generateRecoveryKey();
    const account = ready(
      await replaceRecoveryKey(
        f.laptop,
        f.account,
        fresh.secret,
        f.recovery.secret
      )
    );
    const request = f.srv.replacements.at(-1)!;
    const genesis = decodePqDeviceListEntry(fromBase64Url(request.entry));
    expect(genesis.sequence).toBe(0);
    expect(genesis.floor).toEqual({ contactsHead: null, historicalWraps: [] });
    expect(genesis.devices.map((d) => d.pq !== null)).toEqual([true]);
    expect(genesis.unlockTargets[0]!.mlKemKeyHash).not.toBeNull();
    const transition = decodeHybridIdentityTransition(
      fromBase64Url(request.transition.statement)
    );
    expect(transition.signer).toBe('identity');
    expect(request.pqKeys).toHaveLength(4);
    for (const wrap of request.wraps.filter(
      (w) => w.purpose !== 'unlock-target-key' && w.purpose !== 'encryption-key'
    )) {
      expect(fromBase64Url(wrap.wrapped)[0]).toBe(SEAL_VERSION_2);
    }
    // This browser moved its marker to the new floor.
    expect(markers.load(USER)?.identityKeyHash).toBe(
      toHex(account.list.identityKeyHash)
    );
    expect(markers.load(USER)?.floorSequence).toBe(0);
    expect(account.generation).toBe(f.account.generation + 1);
    expect(await pageKeyMatches(account)).toBe(true);
    // The new recovery key opens the new identity's records.
    const opened = await openTargetIdentityPq(
      f.laptop,
      account,
      recoveryTargetOf(account),
      fresh.secret
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
    // Another marked browser accepts it as an identity change, not a fork.
    expect((await other.load()).kind).toBe('identity-changed');
  });

  it('accepts a device-signed transition on a marked browser only through its pin', async () => {
    const f = await switched();
    const other = await observer(f);
    const fresh = await generateRecoveryKey();
    ready(await replaceRecoveryKey(f.laptop, f.account, fresh.secret, null));
    const request = f.srv.replacements.at(-1)!;
    expect(
      decodeHybridIdentityTransition(
        fromBase64Url(request.transition.statement)
      ).signer
    ).toBe('device');
    expect((await other.load()).kind).toBe('identity-changed');
  });

  it('is a fork for a marked browser when the replaced generation is not served', async () => {
    const f = await switched();
    const other = await observer(f);
    f.srv.serveReplaced = false;
    const fresh = await generateRecoveryKey();
    ready(
      await replaceRecoveryKey(
        f.laptop,
        f.account,
        fresh.secret,
        f.recovery.secret
      )
    );
    expect((await other.load()).kind).toBe('fork');
  });

  it('is a fork for marked browsers when a pre-floor list or the replaced identity is replayed', async () => {
    const f = await switched();
    const other = await observer(f);
    const floored = structuredClone(f.srv.snapshot);
    const flooredPq = structuredClone({
      keys: f.srv.keys,
      announcements: f.srv.announcements
    });
    // The pre-floor classical account, as the server held it before the
    // switch (the stage (b) layer never wrote it to the real Worker).
    f.srv.snapshot = null;
    lockAccount(USER);
    expect((await loadEncryption(f.laptop)).kind).toBe('fork');
    expect((await other.load()).kind).toBe('fork');
    // A recovery-key replacement from the last good view writes nothing.
    const fresh = await generateRecoveryKey();
    await expect(
      replaceRecoveryKey(f.laptop, f.account, fresh.secret, f.recovery.secret)
    ).rejects.toThrow();
    expect(f.srv.replacements).toHaveLength(0);

    // After a replacement both browsers accepted, the replaced identity
    // served again (its own floor and all) is a fork too.
    f.srv.snapshot = floored;
    ready(
      await replaceRecoveryKey(
        f.laptop,
        ready(await loadEncryption(f.laptop)),
        fresh.secret,
        f.recovery.secret
      )
    );
    expect((await other.load()).kind).toBe('identity-changed');
    // Only a read: the replaced identity is still the one it trusts.
    expect(other.markers.load(USER)?.identityKeyHash).toBe(
      toHex(f.account.list.identityKeyHash)
    );
    lockAccount(USER);
    ready(await other.adopt(fresh.secret));
    // The replaced identity's own record, PQ keys included.
    f.srv.snapshot = floored;
    f.srv.keys = flooredPq.keys;
    f.srv.announcements = flooredPq.announcements;
    lockAccount(USER);
    expect((await loadEncryption(f.laptop)).kind).toBe('fork');
    expect((await other.load()).kind).toBe('fork');
  });

  it('catches a marker two replacements behind up one transition at a time', async () => {
    const f = await switched();
    const other = await observer(f);
    const stale = await observer(f);
    // Two device-signed replacements: the second step's signer is checked
    // through the head of the list the first step verified.
    const first = await generateRecoveryKey();
    const middle = ready(
      await replaceRecoveryKey(f.laptop, f.account, first.secret, null)
    );
    const second = await generateRecoveryKey();
    const account = ready(
      await replaceRecoveryKey(f.laptop, middle, second.secret, null)
    );
    const current = f.srv.snapshot!.current!;
    expect(current.replacements?.map((r) => r.generation)).toEqual([
      f.account.generation,
      middle.generation
    ]);
    expect((await other.load()).kind).toBe('identity-changed');
    // The read records nothing; the enrolment that adopts the new identity
    // moves the marker two replacements on.
    expect(other.markers.load(USER)?.identityKeyHash).toBe(
      toHex(f.account.list.identityKeyHash)
    );
    lockAccount(USER);
    ready(await other.adopt(second.secret));
    expect(other.markers.load(USER)?.identityKeyHash).toBe(
      toHex(account.list.identityKeyHash)
    );
    // Shown only the last transition, the same browser state cannot tell
    // the replacement from a fork.
    expect(current.replacements?.every((r) => r.pqKeys.length <= 2)).toBe(true);
    f.srv.serveReplacements = false;
    current.replacements = undefined;
    expect((await stale.load()).kind).toBe('fork');
    expect(stale.markers.load(USER)?.identityKeyHash).toBe(
      toHex(f.account.list.identityKeyHash)
    );
  });

  it('asks for a reload, not a fork, when a replaced generation’s needed record is missing', async () => {
    const f = await switched();
    const other = await observer(f);
    const first = await generateRecoveryKey();
    const middle = ready(
      await replaceRecoveryKey(f.laptop, f.account, first.secret, null)
    );
    const second = await generateRecoveryKey();
    const account = ready(
      await replaceRecoveryKey(f.laptop, middle, second.secret, null)
    );
    const current = f.srv.snapshot!.current!;
    // A concurrent replacement pruned the oldest step's records between
    // the Worker's reads.
    const kept = current.replacements![0]!.pqKeys;
    current.replacements![0]!.pqKeys = [];
    await expect(other.load()).rejects.toThrow(/Reload this page/);
    expect(other.markers.load(USER)?.identityKeyHash).toBe(
      toHex(f.account.list.identityKeyHash)
    );
    // The middle step's record missing is the same.
    current.replacements![0]!.pqKeys = kept;
    const middleKeys = current.replacements![1]!.pqKeys;
    current.replacements![1]!.pqKeys = [];
    await expect(other.load()).rejects.toThrow(/Reload this page/);
    // The reload reads a consistent answer and catches up.
    current.replacements![1]!.pqKeys = middleKeys;
    expect((await other.load()).kind).toBe('identity-changed');
    lockAccount(USER);
    ready(await other.adopt(second.secret));
    expect(other.markers.load(USER)?.identityKeyHash).toBe(
      toHex(account.list.identityKeyHash)
    );
  });

  it('refuses on a pending device, which a new floor cannot list', async () => {
    const f = await switched();
    const bare: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const fresh = await generateRecoveryKey();
    await expect(
      replaceRecoveryKey(bare, f.account, fresh.secret, f.recovery.secret)
    ).rejects.toThrow(/post-quantum upgrade/);
    expect(f.srv.replacements).toHaveLength(0);
  });
});

describe('the approver’s post-quantum access', () => {
  it('certifies a new device in a hybrid entry and delivers K by Seal 2 the device opens', async () => {
    const f = await switched();
    const access = pagePqApprovalAccess(f.laptop);
    const list = await access.verifiedList();
    expect(list.floor).not.toBeNull();
    // A certified key comes back checked against its hash.
    const laptopListed = list.devices.find(
      (d) => d.deviceId === f.device.deviceId
    )!;
    expect(
      toHex(await access.publicKey('ML-DSA-65', laptopListed.pq!.mlDsaKeyHash))
    ).toBe(toHex(f.laptopPq.mlDsaPublicKey));
    const phone = {
      signing: await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      ),
      unlock: await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      ),
      mlKem: await generateMlKem768KeyPair(),
      mlDsa: await generateMlDsa65KeyPair()
    };
    const raw = async (key: CryptoKey) =>
      new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const request = {
      deviceId: 'dev_phone',
      label: 'Phone',
      keys: {
        signingKey: await raw(phone.signing.publicKey),
        unlockKey: await raw(phone.unlock.publicKey),
        pq: {
          mlKemPublicKey: phone.mlKem.publicKey,
          mlDsaPublicKey: phone.mlDsa.publicKey
        }
      }
    };
    const certification = await hybridCertification(list, request, NOW + 5);
    if (certification.kind !== 'append') throw new Error('Expected an append');
    const opened = await access.openHybridIdentity(
      f.account,
      f.recovery.secret
    );
    const { signed, wrapped } = await signHybridCertification(
      USER,
      request,
      certification.entry,
      opened.identity,
      opened.accountKey
    );
    const after = await access.appendHybrid({
      generation: f.account.generation,
      signed,
      wraps: [{ purpose: 'account-key', targetId: 'dev_phone', wrapped }],
      records: certification.records
    });
    expect(
      after.devices.find((d) => d.deviceId === 'dev_phone')?.pq
    ).not.toBeNull();
    const k = await openSealedKeyV2(
      {
        ecdhPrivateKey: phone.unlock.privateKey,
        ecdhPublicKey: request.keys.unlockKey,
        mlKemSeed: phone.mlKem.seed,
        mlKemPublicKey: phone.mlKem.publicKey
      },
      fromBase64Url(
        f.srv.appends.at(-1)!.wraps.find((w) => w.targetId === 'dev_phone')!
          .wrapped
      ),
      {
        purpose: 'account-key',
        userId: USER,
        method: 'device',
        unlockId: 'dev_phone'
      }
    );
    expect(toHex(await accountKeyCommitment(k))).toBe(
      toHex(after.head.accountKeyCommitment)
    );
    opened.accountKey.fill(0);
    (opened.identity.mlDsaSeed as Uint8Array).fill(0);

    // An identity replacement that lands before the new device finishes:
    // its grant names the replaced identity, which it refuses.
    const seeds = await (
      await import('../apps/web/src/lib/e2ee/pqDeviceKeys')
    ).openPqDeviceSeeds(f.laptopPq);
    const grant = await signHybridApprovalGrant(
      USER,
      after,
      request,
      {
        signingPublicKey: f.device.signingPublicKey,
        mlDsaPublicKey: f.laptopPq.mlDsaPublicKey,
        signer: {
          ecdsaPrivateKey: f.device.signing.privateKey,
          mlDsaSeed: seeds.mlDsaSeed
        }
      },
      { head: null, confirmed: false },
      NOW + 6
    );
    expect(grantNamesOtherIdentity(grant.statement, after)).toBe(false);
    const fresh = await generateRecoveryKey();
    const replaced = ready(
      await replaceRecoveryKey(
        f.laptop,
        ready(await loadEncryption(f.laptop)),
        fresh.secret,
        f.recovery.secret
      )
    );
    expect(
      grantNamesOtherIdentity(
        grant.statement,
        replaced.list as VerifiedPqDeviceList
      )
    ).toBe(true);
    // The approver's stale view writes nothing: the Worker refuses the
    // replaced generation.
    const appended = f.srv.appends.length;
    await expect(
      access.appendHybrid({
        generation: f.account.generation,
        signed,
        wraps: [{ purpose: 'account-key', targetId: 'dev_phone', wrapped }],
        records: certification.records
      })
    ).rejects.toThrow(/Stale generation/);
    expect(f.srv.appends).toHaveLength(appended);
  });
});

/** Arms `srv.beforeSend` to lock the account at the next write's handoff. */
function lockAtNextHandoff(srv: PqServer): void {
  srv.beforeSend = () => {
    srv.beforeSend = undefined;
    lockAccount(USER);
  };
}

/** Wraps the store's `savePin` once: `around` runs in place of the write. */
function aroundNextPinWrite(
  ctx: E2eeContext,
  around: (save: () => Promise<void>) => Promise<void>
): void {
  const store = ctx.store as { savePin: E2eeContext['store']['savePin'] };
  const savePin = store.savePin.bind(store);
  store.savePin = (...args) => {
    store.savePin = savePin;
    return around(() => savePin(...args));
  };
}

describe('a lock or a race during a post-floor write (#2632 review)', () => {
  it('carries the lock guard to the transport handoff of every hybrid write', async () => {
    const f = await switched();
    const refused = async (write: () => Promise<unknown>) => {
      lockAtNextHandoff(f.srv);
      const error: unknown = await write().then(
        () => null,
        (e: unknown) => e
      );
      // Nothing left, and the lock is what stopped it.
      expect(f.srv.appends).toHaveLength(0);
      expect(f.srv.replacements).toHaveLength(0);
      expect((error as Error | null)?.message).toMatch(/session ended/);
    };
    await refused(() =>
      removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    );
    f.passkeys.use(NEW);
    await refused(() => addPasskey(f.laptop, f.account, f.recovery.secret));
    const fresh = await generateRecoveryKey();
    await refused(() =>
      replaceRecoveryKey(f.laptop, f.account, fresh.secret, f.recovery.secret)
    );
  });

  it('starts no retry once the account locks while a refused seed repair comes back', async () => {
    const f = await switched();
    const current = f.srv.snapshot!.current!;
    current.wraps = current.wraps.filter(
      (w) => !(w.purpose === 'identity-pq-key' && w.targetId === KEEP)
    );
    f.srv.refuseSeedRepairs = true;
    f.srv.onRefusedRepair = () => lockAccount(USER);
    await expect(
      removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    ).rejects.toThrow(/session ended/);
    expect(f.srv.appends).toHaveLength(0);
  });

  it('caches no key once the account locks after the rotation kept its pin', async () => {
    const f = await switched();
    aroundNextPinWrite(f.laptop, async (save) => {
      await save();
      lockAccount(USER);
    });
    await removePasskey(f.laptop, f.account, OLD, f.recovery.secret).catch(
      () => undefined
    );
    // Written, but the lock that followed keeps the page locked.
    expect(f.srv.appends).toHaveLength(1);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('keeps the floor marker with the pin when a replacement’s pin write fails', async () => {
    const f = await switched();
    aroundNextPinWrite(f.laptop, () =>
      Promise.reject(new Error('The pin store is full.'))
    );
    const fresh = await generateRecoveryKey();
    await expect(
      replaceRecoveryKey(f.laptop, f.account, fresh.secret, f.recovery.secret)
    ).rejects.toThrow(/pin store is full/);
    expect(f.srv.replacements).toHaveLength(1);
    // Neither moved: both still name the replaced identity, which verifies
    // the replacement on the next load.
    expect(markers.load(USER)?.identityKeyHash).toBe(
      toHex(f.account.list.identityKeyHash)
    );
    lockAccount(USER);
    expect((await loadEncryption(f.laptop)).kind).toBe('identity-changed');
  });

  it.each([
    ['the old recovery key', true],
    ['this device’s stored keys', false]
  ])(
    'opens and signs nothing once the account locks while a replacement by %s waits for the device lock',
    async (_signer, withOldKey) => {
      const f = await switched();
      let release!: () => void;
      let held!: Promise<void>;
      await new Promise<void>((started) => {
        held = f.laptop.store.withDeviceLock(
          USER,
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
              started();
            })
        );
      });
      const fresh = await generateRecoveryKey();
      const replacing = replaceRecoveryKey(
        f.laptop,
        f.account,
        fresh.secret,
        withOldKey ? f.recovery.secret : null
      ).then(
        () => null,
        (e: unknown) => e
      );
      lockAccount(USER);
      // From the lock on: no stored seed opened (AES-GCM), no signature.
      const decrypts = vi.spyOn(crypto.subtle, 'decrypt');
      const signs = vi.spyOn(crypto.subtle, 'sign');
      try {
        release();
        await held;
        const error = await replacing;
        expect(f.srv.replacements).toHaveLength(0);
        expect(decrypts).not.toHaveBeenCalled();
        expect(signs).not.toHaveBeenCalled();
        expect((error as Error | null)?.message).toMatch(/session ended/);
      } finally {
        decrypts.mockRestore();
        signs.mockRestore();
      }
    }
  );

  it('signs no revocation cutoffs once the removal locks while the hybrid signer loads', async () => {
    const f = await switched();
    const opened = await openHybridIdentity(
      f.laptop,
      f.account,
      f.recovery.secret
    );
    opened.accountKey.fill(0);
    opened.identityPkcs8.fill(0);
    let listing = 0;
    const participant = removalParticipant({
      api: {
        list: async () =>
          ({
            projects:
              listing++ === 0
                ? []
                : [
                    {
                      projectId: 'prj_a',
                      groupGeneration: 1,
                      keyEpochBase: 0,
                      epoch: 1,
                      head: null
                    }
                  ]
          }) as unknown as E2eeRevocationCutoffsResponse,
        store: async () => {
          throw new Error('Nothing is stored here.');
        },
        ownsEncryptedProjects: async () => false
      },
      // No project is rotated here: prepare lists none.
      groups: () => ({}) as never,
      pending: memoryPendingCutoffs()
    });
    await participant.prepare(f.account);
    let checks = 0;
    const signs = vi.spyOn(crypto.subtle, 'sign');
    try {
      const statement = await participant.cutoffsFor!({
        kind: 'device',
        identityPrivateKey: opened.identityPrivateKey,
        identityMlDsaSeed: opened.identity.mlDsaSeed,
        userId: USER,
        generation: f.account.generation,
        written: { sequence: 9, hash: new Uint8Array(32) },
        // The account locks while the hybrid signer's module loads: every
        // check after the first fails.
        assertActive: () => {
          if (++checks > 1) {
            throw new DOMException(
              'The encryption session ended. Sign in again.',
              'AbortError'
            );
          }
        }
      });
      expect(checks).toBe(2);
      expect(statement).toBeUndefined();
      expect(signs).not.toHaveBeenCalled();
    } finally {
      signs.mockRestore();
      opened.identity.mlDsaSeed.fill(0);
    }
  });

  it('keeps the pin and marker of a replacement committed just before a lock, and caches no key', async () => {
    const f = await switched();
    const contactPins = memoryContactPins();
    const laptop: E2eeContext = { ...f.laptop, contactPins };
    f.srv.afterCommit = async () => lockAccount(USER);
    const fresh = await generateRecoveryKey();
    const error: unknown = await replaceRecoveryKey(
      laptop,
      f.account,
      fresh.secret,
      f.recovery.secret
    ).then(
      () => null,
      (e: unknown) => e
    );
    expect(f.srv.replacements).toHaveLength(1);
    const replacing = toHex(
      await publicKeyHash(fromBase64Url(f.srv.snapshot!.current!.identityKey))
    );
    // The public bookkeeping of the committed write: the pin, then the marker.
    const pin = await f.laptop.store.loadPin(USER);
    expect(toHex(pin!.identityKeyHash)).toBe(replacing);
    expect(markers.load(USER)?.identityKeyHash).toBe(replacing);
    // And the new identity's empty contacts list, pinned as this browser's
    // own trusted start (#2618 follow-up).
    expect(await contactPins.readList(USER)).toEqual({
      identityKeyHash: replacing,
      sequence: EMPTY_CONTACTS_SEQUENCE,
      entryHash: EMPTY_CONTACTS_HASH,
      confirmed: true
    });
    // Nothing secret after the lock.
    expect(unlockedAccount(USER)).toBeUndefined();
    expect((error as Error | null)?.message).toMatch(/session ended/);
    expect((await loadEncryption(f.laptop)).kind).toBe('ready');
  });

  it('keeps no key under the commitment of a rotation that raced past its own', async () => {
    const f = await switched();
    const other = await observer(f);
    // Another browser rotates between this append and the Worker's re-read,
    // so the answer carries both entries, the other one at the head.
    f.srv.afterCommit = async () => {
      const view = await other.load();
      if (view.kind !== 'ready') throw new Error(view.kind);
      ready(
        await other.as(() =>
          removePasskey(other.ctx, view.account, KEEP, f.recovery.secret)
        )
      );
    };
    const account = ready(
      await removePasskey(f.laptop, f.account, OLD, f.recovery.secret)
    );
    expect(f.srv.appends).toHaveLength(2);
    expect(account.list.unlockTargets.map((t) => t.targetId)).not.toContain(
      KEEP
    );
    // Unlocked with the head's key, not this rotation's under its label.
    expect(account.unlocked).toBe(true);
    const cached = unlockedAccount(USER)!;
    expect(toHex(await accountKeyCommitment(cached.accountKey))).toBe(
      cached.commitment
    );
    expect(await pageKeyMatches(account)).toBe(true);
  });
});

/** The account's contacts list in memory, as the Worker stores it. */
function memoryContacts(generation: number) {
  const entries: E2eeContactsEntryRecord[] = [];
  const hooks: { beforeSend?: () => void } = {};
  const response = () => ({
    generation,
    entries: structuredClone(entries),
    people: []
  });
  const api: ContactsApi = {
    contacts: async () => response(),
    appendContacts: async (request) => {
      await handOff(hooks.beforeSend);
      entries.push({
        sequence: entries.length,
        entry: request.entry,
        signature: request.signature
      });
      return response();
    },
    resealContacts: async () => {
      throw new Error('No reseal after the floor');
    },
    deviceList: async (userId) => ({ userId, identity: null })
  };
  return { api, entries, hooks };
}

describe('the contacts list after the floor', () => {
  it('accepts hybrid records, refuses a classical one, and signs new entries hybrid', async () => {
    const f = await switched();
    const bob = 'user_bob';
    const bobKey = generateSymmetricKey();
    const memory = memoryContacts(f.account.generation);
    const ctx = contactsContext(f.laptop, memory.api, memoryContactPins());
    const opened = await openHybridIdentity(
      f.laptop,
      f.account,
      f.recovery.secret
    );
    const entry = nextContactsEntry(null, USER, {
      issuedAt: NOW,
      action: 'verify',
      contactUserId: bob,
      identityKeyHash: bobKey,
      deviceListHead: { sequence: 0, entryHash: generateSymmetricKey() }
    });
    const keySequence = accountKeySequences(f.account.list).at(-1)!;
    const [hybrid] = await sealContactsEntriesHybrid(
      opened.identity,
      opened.accountKey,
      {
        userId: USER,
        accountKeySequence: keySequence,
        previous: null,
        entries: [entry]
      }
    );
    const [classical] = await sealContactsEntries(
      opened.identityPrivateKey,
      opened.accountKey,
      {
        userId: USER,
        accountKeySequence: keySequence,
        previous: null,
        entries: [entry]
      }
    );
    opened.accountKey.fill(0);
    opened.identityPkcs8.fill(0);
    opened.identity.mlDsaSeed.fill(0);

    // A classical record after a floor naming no head: refused.
    memory.entries.push({
      sequence: 0,
      entry: toBase64Url(classical!.entry),
      signature: toBase64Url(classical!.signature)
    });
    const refusal: unknown = await loadContacts(ctx, f.account).catch(
      (e: unknown) => e
    );
    expect(refusal).toBeInstanceOf(ContactsError);
    expect((refusal as Error).message).toMatch(/version 1 signature/);

    memory.entries.length = 0;
    memory.entries.push({
      sequence: 0,
      entry: toBase64Url(hybrid!.entry),
      signature: toBase64Url(hybrid!.signature)
    });
    const book = await loadContacts(ctx, f.account);
    expect(book.list?.contacts.get(bob)?.status).toBe('verified');

    // A lock while the entry is sealed and handed off starts no write: the
    // send carries the operation's lock guard (#2632 review).
    memory.hooks.beforeSend = () => {
      memory.hooks.beforeSend = undefined;
      lockAccount(USER);
    };
    const stopped: unknown = await untrustContact(
      ctx,
      f.account,
      book,
      bob,
      f.recovery.secret
    ).then(
      () => null,
      (e: unknown) => e
    );
    expect(memory.entries).toHaveLength(1);
    expect((stopped as Error | null)?.message).toMatch(/session ended/);
    // Unlocked again for the change below.
    ready(await loadEncryption(f.laptop));

    // A lock right after the list key is copied, before the identity is
    // asked for, stops the change too: the operation began before the copy
    // (#2632 re-check).
    const cached = unlockedAccount(USER)!;
    const key = new Uint8Array(cached.accountKey);
    let armed = true;
    rememberUnlockedAccount(USER, {
      generation: cached.generation,
      commitment: cached.commitment,
      encryptionPrivateKey: cached.encryptionPrivateKey,
      get accountKey() {
        if (armed) {
          armed = false;
          queueMicrotask(() => lockAccount(USER));
        }
        return key;
      }
    });
    const afterCopy: unknown = await untrustContact(
      ctx,
      f.account,
      book,
      bob,
      f.recovery.secret
    ).then(
      () => null,
      (e: unknown) => e
    );
    expect(armed).toBe(false);
    expect(memory.entries).toHaveLength(1);
    expect((afterCopy as Error | null)?.message).toMatch(/session ended/);
    ready(await loadEncryption(f.laptop));

    // A lock and an unlock while the change's first step (the hybrid
    // module) loads: the change began before both, so it copies no key,
    // signs nothing and appends nothing (#2632 re-check 2).
    const unlocked = unlockedAccount(USER)!;
    const relocked = {
      generation: unlocked.generation,
      commitment: unlocked.commitment,
      accountKey: new Uint8Array(unlocked.accountKey),
      encryptionPrivateKey: unlocked.encryptionPrivateKey
    };
    const signs = vi.spyOn(crypto.subtle, 'sign');
    try {
      const pending = untrustContact(
        ctx,
        f.account,
        book,
        bob,
        f.recovery.secret
      ).then(
        () => null,
        (e: unknown) => e
      );
      lockAccount(USER);
      rememberUnlockedAccount(USER, relocked);
      const duringImport = await pending;
      expect(memory.entries).toHaveLength(1);
      expect(signs).not.toHaveBeenCalled();
      expect((duringImport as Error | null)?.message).toMatch(/session ended/);
    } finally {
      signs.mockRestore();
    }

    // A change is sealed and hybrid signed, and verifies coming back.
    const after = await untrustContact(
      ctx,
      f.account,
      book,
      bob,
      f.recovery.secret
    );
    expect(memory.entries).toHaveLength(2);
    expect(fromBase64Url(memory.entries[1]!.signature)[0]).toBe(2);
    expect(after.list?.contacts.get(bob)?.status).not.toBe('verified');
  });
});

/**
 * Spies on the key primitives and counts the calls each makes from `lock`
 * on: `lock()` locks the account and starts the count. `importKey` counts
 * secret keys only.
 */
function primitivesAfterLock() {
  const subtle = crypto.subtle;
  const original = {
    decrypt: subtle.decrypt.bind(subtle),
    deriveBits: subtle.deriveBits.bind(subtle)
  };
  const spies = {
    decrypt: vi.spyOn(subtle, 'decrypt'),
    deriveBits: vi.spyOn(subtle, 'deriveBits'),
    importKey: vi.spyOn(subtle, 'importKey'),
    sign: vi.spyOn(subtle, 'sign'),
    mlDsaSign: vi.spyOn(mlDsa65, 'sign')
  };
  let at: Record<keyof typeof spies, number> | null = null;
  // A raw P-256 key is always public: only secret keys count as imports.
  const secretImport = ([format, , algorithm]: unknown[]) =>
    !(
      format === 'raw' &&
      ['ECDH', 'ECDSA'].includes((algorithm as { name?: string })?.name ?? '')
    );
  const count = () =>
    Object.fromEntries(
      Object.entries(spies).map(([name, spy]) => [
        name,
        name === 'importKey'
          ? spy.mock.calls.filter((call) => secretImport(call)).length
          : spy.mock.calls.length
      ])
    ) as Record<keyof typeof spies, number>;
  return {
    spies,
    original,
    lock: () => {
      at ??= count();
      lockAccount(USER);
    },
    locked: () => at !== null,
    /** Calls since the lock, per primitive. */
    since: () => {
      const now = count();
      return Object.fromEntries(
        Object.entries(now).map(([name, n]) => [
          name,
          n - (at?.[name as keyof typeof spies] ?? n)
        ])
      );
    },
    restore: () => {
      for (const spy of Object.values(spies)) spy.mockRestore();
    }
  };
}

const NOTHING_AFTER_LOCK = {
  decrypt: 0,
  deriveBits: 0,
  importKey: 0,
  sign: 0,
  mlDsaSign: 0
};

describe('a lock inside a post-floor key open or signature (#2618)', () => {
  it('signs no contacts entry once the account locks while the entry is sealed', async () => {
    const f = await switched();
    const bob = 'user_bob';
    const memory = memoryContacts(f.account.generation);
    const ctx = contactsContext(f.laptop, memory.api, memoryContactPins());
    const opened = await openHybridIdentity(
      f.laptop,
      f.account,
      f.recovery.secret
    );
    const [first] = await sealContactsEntriesHybrid(
      opened.identity,
      opened.accountKey,
      {
        userId: USER,
        accountKeySequence: accountKeySequences(f.account.list).at(-1)!,
        previous: null,
        entries: [
          nextContactsEntry(null, USER, {
            issuedAt: NOW,
            action: 'verify',
            contactUserId: bob,
            identityKeyHash: generateSymmetricKey(),
            deviceListHead: { sequence: 0, entryHash: generateSymmetricKey() }
          })
        ]
      }
    );
    opened.accountKey.fill(0);
    opened.identityPkcs8.fill(0);
    opened.identity.mlDsaSeed.fill(0);
    memory.entries.push({
      sequence: 0,
      entry: toBase64Url(first!.entry),
      signature: toBase64Url(first!.signature)
    });
    const book = await loadContacts(ctx, f.account);

    const probe = primitivesAfterLock();
    const subtle = crypto.subtle;
    const encrypt = subtle.encrypt.bind(subtle);
    // The account locks while the new record's AES-GCM encryption runs,
    // the seal's await before its signature.
    const encrypts = vi
      .spyOn(subtle, 'encrypt')
      .mockImplementation((...args) => {
        if (!probe.locked()) probe.lock();
        return encrypt(...args);
      });
    let error: unknown;
    try {
      error = await untrustContact(
        ctx,
        f.account,
        book,
        bob,
        f.recovery.secret
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect(probe.locked()).toBe(true);
      // Neither signature half started, so nothing was signed or sent.
      expect(probe.since()).toMatchObject({ sign: 0, mlDsaSign: 0 });
      expect(probe.spies.sign).not.toHaveBeenCalled();
      expect(probe.spies.mlDsaSign).not.toHaveBeenCalled();
    } finally {
      encrypts.mockRestore();
      probe.restore();
    }
    expect(memory.entries).toHaveLength(1);
    expect((error as Error | null)?.message).toMatch(/session ended/);

    // Unlocked again, the same change seals and signs: the spies above
    // watched the primitives it uses.
    ready(await loadEncryption(f.laptop));
    const mlDsaSigns = vi.spyOn(mlDsa65, 'sign');
    try {
      await untrustContact(ctx, f.account, book, bob, f.recovery.secret);
      expect(mlDsaSigns).toHaveBeenCalledTimes(1);
    } finally {
      mlDsaSigns.mockRestore();
    }
    expect(memory.entries).toHaveLength(2);
  });

  it('opens no stored seed or account key once the account locks while a device-signed replacement reads the device record', async () => {
    const f = await switched();
    // No cached account key: the replacement opens K from its Seal 2 wrap.
    clearCachedAccountKeys(USER);
    const probe = primitivesAfterLock();
    const pqKeys = f.laptop.pqKeys!;
    let loads = 0;
    const laptop: E2eeContext = {
      ...f.laptop,
      pqKeys: {
        ...pqKeys,
        loadKeys: async (userId) => {
          const record = await pqKeys.loadKeys(userId);
          // The first read finds the certified keys; the second is the
          // stored recipient's, for K's wrap. The account locks during it.
          if (++loads === 2) probe.lock();
          return record;
        }
      }
    };
    const fresh = await generateRecoveryKey();
    let error: unknown;
    try {
      error = await replaceRecoveryKey(
        laptop,
        f.account,
        fresh.secret,
        null
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect(loads).toBe(2);
      // From the lock on: no stored seed decrypted, no ML-KEM or ECDH
      // decapsulation of K's wrap, nothing signed.
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
    } finally {
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('reads nothing more once the account locks while the uncached account key’s commitment is hashed (#2646 final re-check)', async () => {
    const f = await switched();
    // No cached account key: the replacement opens K from its Seal 2 wrap.
    clearCachedAccountKeys(USER);
    const subtle = crypto.subtle;
    const decrypt = subtle.decrypt.bind(subtle);
    const digest = subtle.digest.bind(subtle);
    let opened = false;
    let locked = false;
    // K's Seal 2 open decrypts 48 bytes (32 and the tag); the next hash is
    // K's commitment. The account locks while it runs.
    const decrypts = vi
      .spyOn(subtle, 'decrypt')
      .mockImplementation(async (algorithm, key, data) => {
        const out = await decrypt(algorithm, key, data);
        if ((data as ArrayBufferView).byteLength === 48) opened = true;
        return out;
      });
    const digests = vi
      .spyOn(subtle, 'digest')
      .mockImplementation((algorithm, data) => {
        if (opened && !locked) {
          locked = true;
          lockAccount(USER);
        }
        return digest(algorithm, data);
      });
    let readsAfterLock = 0;
    const laptop: E2eeContext = {
      ...f.laptop,
      api: Object.create(f.laptop.api, {
        account: {
          value: () => {
            if (locked) readsAfterLock++;
            return f.laptop.api.account();
          }
        }
      }) as E2eeApi
    };
    const fresh = await generateRecoveryKey();
    let error: unknown;
    try {
      error = await replaceRecoveryKey(
        laptop,
        f.account,
        fresh.secret,
        null
      ).then(
        () => null,
        (e: unknown) => e
      );
    } finally {
      decrypts.mockRestore();
      digests.mockRestore();
    }
    expect(locked).toBe(true);
    // K went no further: the replacement did not read the account record
    // its signature checks against.
    expect(readsAfterLock).toBe(0);
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('opens neither identity half once the account locks while the old recovery key’s account-key wrap opens', async () => {
    const f = await switched();
    const probe = primitivesAfterLock();
    // The credential opens its target key, then its account-key wrap (a
    // 32-byte key: 48 bytes with the tag), then the identity key and its
    // ML-DSA seed.
    const decrypt = probe.original.decrypt;
    const decrypts = probe.spies.decrypt.mockImplementation(
      (algorithm, key, data) => {
        // The spy has recorded this call already, so the count from the
        // lock on starts after the account key's own decryption.
        if (!probe.locked() && (data as ArrayBufferView).byteLength === 48)
          probe.lock();
        return decrypt(algorithm, key, data);
      }
    );
    const fresh = await generateRecoveryKey();
    let error: unknown;
    try {
      error = await replaceRecoveryKey(
        f.laptop,
        f.account,
        fresh.secret,
        f.recovery.secret
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect(probe.locked()).toBe(true);
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
      // Only the target key and the account key were ever decrypted.
      expect(decrypts).toHaveBeenCalledTimes(2);
    } finally {
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  /**
   * Runs a replacement by the old recovery key, locking the account inside
   * the first primitive call `lockOn` picks; resolves with its error.
   */
  async function replaceLockingOn(
    f: Switched,
    probe: ReturnType<typeof primitivesAfterLock>,
    lockOn: (call: { decrypt?: number; ecdh?: boolean }) => boolean
  ): Promise<unknown> {
    const decrypt = probe.original.decrypt;
    probe.spies.decrypt.mockImplementation((algorithm, key, data) => {
      if (
        !probe.locked() &&
        lockOn({ decrypt: (data as ArrayBufferView).byteLength })
      )
        probe.lock();
      return decrypt(algorithm, key, data);
    });
    const deriveBits = probe.original.deriveBits;
    probe.spies.deriveBits.mockImplementation((algorithm, key, length) => {
      if (
        !probe.locked() &&
        (algorithm as { name?: string }).name === 'ECDH' &&
        lockOn({ ecdh: true })
      )
        probe.lock();
      return deriveBits(algorithm, key, length);
    });
    const fresh = await generateRecoveryKey();
    return replaceRecoveryKey(
      f.laptop,
      f.account,
      fresh.secret,
      f.recovery.secret
    ).then(
      () => null,
      (e: unknown) => e
    );
  }

  it('imports no identity key once the account locks while its wrap opens (review fix)', async () => {
    const f = await switched();
    const probe = primitivesAfterLock();
    let error: unknown;
    try {
      // The identity key's PKCS #8 (154 bytes with the tag) is the
      // credential's third decryption.
      error = await replaceLockingOn(f, probe, (call) => call.decrypt === 154);
      expect(probe.locked()).toBe(true);
      // Not even the extractable import for the public-key check, nor the
      // ML-DSA seed's open after it.
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
    } finally {
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('expands no ML-DSA key once the account locks while the seed’s wrap opens (review fix)', async () => {
    const f = await switched();
    const probe = primitivesAfterLock();
    const keygen = vi.spyOn(mlDsa65, 'keygen');
    let seen = 0;
    let keygenAtLock = -1;
    let error: unknown;
    try {
      // The ML-DSA seed is the second 32-byte key (48 bytes with the tag)
      // the credential decrypts, after the account key.
      error = await replaceLockingOn(f, probe, (call) => {
        if (call.decrypt !== 48 || ++seen < 2) return false;
        keygenAtLock = keygen.mock.calls.length;
        return true;
      });
      expect(probe.locked()).toBe(true);
      expect(keygen.mock.calls.length).toBe(keygenAtLock);
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
    } finally {
      keygen.mockRestore();
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('decapsulates nothing once the account locks during a credential’s Seal 2 ECDH agreement (review fix)', async () => {
    const f = await switched();
    const probe = primitivesAfterLock();
    const decapsulate = vi.spyOn(mlKem768, 'decapsulate');
    let error: unknown;
    try {
      // The account key's Seal 2 is the credential's first ECDH agreement.
      error = await replaceLockingOn(f, probe, (call) => call.ecdh === true);
      expect(probe.locked()).toBe(true);
      expect(decapsulate).not.toHaveBeenCalled();
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
    } finally {
      decapsulate.mockRestore();
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('decapsulates nothing once the account locks during the stored device key’s ECDH agreement (review fix)', async () => {
    const f = await switched();
    // No cached account key: the replacement opens K from its Seal 2 wrap,
    // through the stored device recipient.
    clearCachedAccountKeys(USER);
    const probe = primitivesAfterLock();
    const decapsulate = vi.spyOn(mlKem768, 'decapsulate');
    const deriveBits = probe.original.deriveBits;
    probe.spies.deriveBits.mockImplementation((algorithm, key, length) => {
      if (!probe.locked() && (algorithm as { name?: string }).name === 'ECDH')
        probe.lock();
      return deriveBits(algorithm, key, length);
    });
    const fresh = await generateRecoveryKey();
    let error: unknown;
    try {
      error = await replaceRecoveryKey(
        f.laptop,
        f.account,
        fresh.secret,
        null
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect(probe.locked()).toBe(true);
      expect(decapsulate).not.toHaveBeenCalled();
      expect(probe.since()).toEqual(NOTHING_AFTER_LOCK);
    } finally {
      decapsulate.mockRestore();
      probe.restore();
    }
    expect(f.srv.replacements).toHaveLength(0);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });
});

describe('a lock at every primitive of a post-floor key path (#2618)', () => {
  class Locked extends Error {}
  /** The operation's guard, as `ctx.assertActive`: throws once locked. */
  const lockable = () => {
    let locked = false;
    return {
      assertActive: () => {
        if (locked) throw new Locked('The encryption session ended.');
      },
      lock: () => {
        locked = true;
      },
      reset: () => {
        locked = false;
      },
      isLockError: (error: unknown) => error instanceof Locked
    };
  };

  it('opens a migrated credential’s keys, locked at each of its primitives', async () => {
    const f = await switched();
    const lock = lockable();
    const report = await everyLockPoint({
      ...lock,
      run: async () => {
        const opened = await openTargetIdentityPq(
          { ...f.laptop, assertActive: lock.assertActive },
          f.account,
          recoveryTargetOf(f.account),
          f.recovery.secret
        );
        opened.identityPkcs8.fill(0);
        opened.identityMlDsaSeed.fill(0);
        opened.accountKey.fill(0);
      }
    });
    // The unlock-target unwrap, the target's checks, three Seal 2 opens,
    // the commitment, both identity checks and the signing key's import.
    expect(report.primitives).toHaveLength(41);
  });

  it('opens the device’s account key through its stored recipient, locked at each of its primitives', async () => {
    const f = await switched();
    const wrap = f.account.wraps.find(
      (w) => w.purpose === 'account-key' && w.targetId === f.device.deviceId
    )!;
    const lock = lockable();
    const report = await everyLockPoint({
      ...lock,
      run: async () => {
        const ctx = { ...f.laptop, assertActive: lock.assertActive };
        const stored = storedPqDeviceRecipient(ctx);
        try {
          const key = await openDeviceAccountKeyPq(
            { ...ctx, pqDeviceRecipient: stored.recipient },
            f.account.list,
            f.device,
            fromBase64Url(wrap.wrapped),
            'device'
          );
          key.fill(0);
        } finally {
          stored.wipe();
        }
      }
    });
    // Two device key hashes, the stored seeds' decryption and the Seal 2
    // open.
    expect(report.primitives).toHaveLength(14);
  });

  it('signs a certification and seals K₂ to the new device, locked at each of their primitives', async () => {
    const f = await switched();
    const access = pagePqApprovalAccess(f.laptop);
    const list = await access.verifiedList();
    const unlock = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const signing = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const raw = async (key: CryptoKey) =>
      new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const request = {
      deviceId: 'dev_phone',
      label: 'Phone',
      keys: {
        signingKey: await raw(signing.publicKey),
        unlockKey: await raw(unlock.publicKey),
        pq: {
          mlKemPublicKey: (await generateMlKem768KeyPair()).publicKey,
          mlDsaPublicKey: (await generateMlDsa65KeyPair()).publicKey
        }
      }
    };
    const certification = await hybridCertification(list, request, NOW + 5);
    if (certification.kind !== 'append') throw new Error('Expected an append');
    const opened = await access.openHybridIdentity(
      f.account,
      f.recovery.secret
    );
    const lock = lockable();
    try {
      const report = await everyLockPoint({
        ...lock,
        run: () =>
          signHybridCertification(
            USER,
            request,
            certification.entry,
            { ...opened.identity, assertActive: lock.assertActive },
            opened.accountKey
          )
      });
      // Both signature halves, then the Seal 2.
      expect(report.primitives).toHaveLength(11);
    } finally {
      opened.accountKey.fill(0);
    }
  });

  it('unlocks this device on a Settings load, locked at each primitive of the unlock (#2618 re-check)', async () => {
    const f = await switched();
    // The load verifies the device list (public data, no key opened) and
    // then reads this device's record: the unlock is everything after.
    let counting = false;
    const base = f.laptop.store;
    const store = Object.create(base, {
      loadDevice: {
        value: async (userId: string) => {
          const device = await base.loadDevice(userId);
          counting = true;
          return device;
        }
      }
    }) as typeof base;
    const report = await everyLockPoint({
      // The load's guard is the read it captures as it starts.
      guardFromStart: true,
      counting: () => counting,
      lock: () => lockAccount(USER),
      reset: () => {
        counting = false;
        clearCachedAccountKeys(USER);
      },
      isLockError: (error) =>
        error instanceof Error && /session ended/.test(error.message),
      run: async () => {
        const state = ready(await loadEncryption({ ...f.laptop, store }));
        if (!state.unlocked) throw new Error('The device did not unlock');
      }
    });
    // The stored record's key check, the seeds' decryption, the Seal 2
    // open and the account key's checks with the encryption key's unwrap.
    expect(report.primitives).toHaveLength(23);
  });

  it('unlocks by credential a device that cannot open K₂, locked at each primitive of the unlock (#2618 re-check)', async () => {
    const f = await switched();
    lockAccount(USER);
    // Certified with PQ keys this page does not hold.
    const laptop: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(laptop));
    expect(needsPqCredentialUnlock(locked)).toBe(true);
    // The unlock ends with a reload, which verifies the device list again
    // (public data) and finds K₂ in this page's cache: counted up to there.
    let counting = true;
    let ended = false;
    const api = Object.create(laptop.api, {
      account: {
        value: () => {
          counting = false;
          return laptop.api.account();
        }
      }
    }) as E2eeApi;
    const report = await everyLockPoint({
      counting: () => counting,
      lock: () => {
        ended = true;
      },
      reset: () => {
        ended = false;
        counting = true;
        clearCachedAccountKeys(USER);
      },
      isLockError: (error) => error instanceof Locked,
      run: async () => {
        const after = ready(
          await enrollWithRecoveryKey(
            {
              ...laptop,
              api,
              assertActive: () => {
                if (ended) throw new Locked('The encryption session ended.');
              }
            },
            locked,
            new Uint8Array(f.recovery.secret),
            'Laptop'
          )
        );
        if (!after.unlocked) throw new Error('The credential did not unlock');
      }
    });
    // The credential's open and checks, then the account key's checks and
    // the encryption key's unwrap and import.
    expect(report.primitives).toHaveLength(50);
  });

  it('prepares and signs an approval grant, locked at each of its primitives (#2618 re-check)', async () => {
    const f = await switched();
    const access = pagePqApprovalAccess(f.laptop);
    const list = await access.verifiedList();
    const phone = {
      unlock: await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      ),
      signing: await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      )
    };
    const raw = async (key: CryptoKey) =>
      new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const request = {
      deviceId: 'dev_phone',
      label: 'Phone',
      keys: {
        signingKey: await raw(phone.signing.publicKey),
        unlockKey: await raw(phone.unlock.publicKey),
        pq: {
          mlKemPublicKey: (await generateMlKem768KeyPair()).publicKey,
          mlDsaPublicKey: (await generateMlDsa65KeyPair()).publicKey
        }
      }
    };
    // The list certifies the phone first, as an approval does.
    const certification = await hybridCertification(list, request, NOW + 5);
    if (certification.kind !== 'append') throw new Error('Expected an append');
    const opened = await access.openHybridIdentity(
      f.account,
      f.recovery.secret
    );
    const { signed, wrapped } = await signHybridCertification(
      USER,
      request,
      certification.entry,
      opened.identity,
      opened.accountKey
    );
    opened.accountKey.fill(0);
    const after = await access.appendHybrid({
      generation: f.account.generation,
      signed,
      wraps: [{ purpose: 'account-key', targetId: 'dev_phone', wrapped }],
      records: certification.records
    });
    const seeds = await (
      await import('../apps/web/src/lib/e2ee/pqDeviceKeys')
    ).openPqDeviceSeeds(f.laptopPq);
    const lock = lockable();
    try {
      const report = await everyLockPoint({
        ...lock,
        run: () =>
          signHybridApprovalGrant(
            USER,
            after,
            request,
            {
              signingPublicKey: f.device.signingPublicKey,
              mlDsaPublicKey: f.laptopPq.mlDsaPublicKey,
              signer: {
                ecdsaPrivateKey: f.device.signing.privateKey,
                mlDsaSeed: seeds.mlDsaSeed,
                assertActive: lock.assertActive
              }
            },
            { head: null, confirmed: false },
            NOW + 6
          )
      });
      // The requester's four-key hash, the approver's key hash (its
      // import) and ML-DSA key hash, then both signature halves.
      expect(report.primitives).toHaveLength(11);
    } finally {
      seeds.mlKemSeed.fill(0);
      seeds.mlDsaSeed.fill(0);
    }
  });

  describe('a post-floor write, locked at each primitive up to its handoff (#2618 final)', () => {
    class Boundary extends Error {}
    /**
     * Each run stops at its write's handoff: the primitives before it are
     * what counts, and a run that reached it wrote nothing.
     */
    const blockedWrites = (srv: PqServer) => {
      srv.beforeSend = () => {
        throw new Boundary('The test blocks the write.');
      };
    };
    const isBoundary = (error: unknown) => error instanceof Boundary;

    it('rotates the account key', async () => {
      const f = await switched();
      blockedWrites(f.srv);
      const lock = lockable();
      const report = await everyLockPoint({
        ...lock,
        isBoundary,
        run: () =>
          rotateAccountKeysPq(
            { ...f.laptop, assertActive: lock.assertActive },
            f.account,
            [OLD],
            'passkey',
            f.recovery.secret
          )
      });
      expect(f.srv.appends).toHaveLength(0);
      // The credential's open, the new encryption key and K's commitment,
      // the entry's hybrid signature, then a Seal 2 to each certified
      // recipient, the encryption key's and the history wrap.
      expect(report.primitives).toHaveLength(88);
    });

    it('adds a passkey', async () => {
      const f = await switched();
      f.passkeys.use(NEW);
      blockedWrites(f.srv);
      const lock = lockable();
      const report = await everyLockPoint({
        ...lock,
        isBoundary,
        run: () =>
          addPasskeyPq(
            { ...f.laptop, assertActive: lock.assertActive },
            f.account,
            f.recovery.secret
          )
      });
      expect(f.srv.appends).toHaveLength(0);
      // The credential's open, the new target's ECDH and ML-KEM keys, the
      // entry's hybrid signature, then the target's four records.
      expect(report.primitives).toHaveLength(78);
    });

    it('replaces the recovery key', async () => {
      const f = await switched();
      const fresh = await generateRecoveryKey();
      blockedWrites(f.srv);
      const lock = lockable();
      const report = await everyLockPoint({
        ...lock,
        isBoundary,
        run: () => {
          const ctx = { ...f.laptop, assertActive: lock.assertActive };
          return replaceRecoveryKeyPq(
            ctx,
            ctx,
            f.account,
            fresh.secret,
            f.recovery.secret
          );
        }
      });
      expect(f.srv.replacements).toHaveLength(0);
      // The old recovery key's open, the device's own key check, the new
      // identity and target keys, both signatures and every wrap.
      expect(report.primitives).toHaveLength(120);
    });

    it('replaces the recovery key, signed by this device', async () => {
      const f = await switched();
      const fresh = await generateRecoveryKey();
      blockedWrites(f.srv);
      const lock = lockable();
      const report = await everyLockPoint({
        ...lock,
        isBoundary,
        run: () => {
          const ctx = { ...f.laptop, assertActive: lock.assertActive };
          return replaceRecoveryKeyPq(ctx, ctx, f.account, fresh.secret, null);
        }
      });
      expect(f.srv.replacements).toHaveLength(0);
      // The device's own key check, its seeds and K, the new identity and
      // target keys, both signatures and every wrap.
      expect(report.primitives).toHaveLength(80);
    });
  });
});
