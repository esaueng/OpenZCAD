/**
 * ADR-024 stage (b), wave 4B: the commit phase of the per-account switch,
 * per-credential migration, the historical unlock and anti-downgrade on the
 * client, against the real Worker (sqlite D1). A thin layer in front of it
 * records the client's version 4 appends and can replay an old account
 * record, rewrite one, or lose an append on the way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  EnvelopeKey,
  accountKeyCommitment,
  accountRecordContentHash,
  accountKeySequences,
  decodeProjectPreferences,
  decryptProjectEnvelope,
  encryptProjectEnvelope,
  signProjectEnvelope,
  unwrapKey,
  verifyAuthoredLogRecord,
  verifyVersionLog,
  versionHash,
  versionLogRecord,
  exportPublicKey,
  fromBase64Url,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateRecoveryKey,
  generateSymmetricKey,
  publicKeyHash,
  signAccountRecordWrite,
  verifyAccountRecordWrite,
  toBase64Url,
  toHex,
  wrapKey
} from '@openzcad/crypto';
import {
  SEAL_VERSION_2,
  decodeHybridIdentityTransition,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  pqPublicKeyHash,
  signHybridAccountRecordWrite,
  signPqKeyAnnouncement,
  verifyHybridAccountRecordWrite
} from '@openzcad/crypto/post-quantum';
import type * as PostQuantum from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountResponse,
  E2eeAppendDeviceListRequest
} from '@openzcad/shared';
import { admitDevelopmentE2eeWrite } from '../apps/web/worker/e2eeWriteAuthorization';

/**
 * #2622 review: a later rotation (K₃) the floor append's reload already
 * shows. One-shot: the next verified list that carries a floor gains a
 * following entry that commits to another key.
 */
const laterRotation = vi.hoisted(() => ({ armed: false }));
vi.mock('@openzcad/crypto/post-quantum', async (importOriginal) => {
  const actual = await importOriginal<typeof PostQuantum>();
  return {
    ...actual,
    verifyPqDeviceList: async (
      ...args: Parameters<typeof actual.verifyPqDeviceList>
    ) => {
      const list = await actual.verifyPqDeviceList(...args);
      if (!laterRotation.armed || !list.floor) return list;
      laterRotation.armed = false;
      const last = list.entries.at(-1)!;
      const k3 = {
        ...last,
        entry: {
          ...last.entry,
          sequence: last.entry.sequence + 1,
          accountKeyCommitment: new Uint8Array(32).fill(3)
        }
      };
      return { ...list, entries: [...list.entries, k3], head: k3.entry };
    }
  };
});
import * as mlsStores from '../apps/web/src/lib/e2ee/mls/sessionStore';
import { LOCKED_CANCELLATION_TIMEOUT_MS } from '../apps/web/src/lib/e2ee/approvalCancellation';
import { invitationStore } from '../apps/web/src/lib/e2ee/invitationStore';
import { handleE2eeRequest } from '../apps/web/worker/e2ee';
import {
  addPasskey,
  advanceApprovalAsNewDevice,
  approveDevice,
  awaitingApprovalGrant,
  beginCompareApproval,
  cancelApprovalRequest,
  canForgetEarlierAccountTrust,
  checkPqDeviceKeys,
  earlierAccountTrustOffer,
  confirmApprovalCode,
  enrollWithPasskey,
  enrollWithRecoveryKey,
  forgetEarlierAccountTrust,
  isPqPendingDevice,
  loadEncryption,
  needsPqCredentialUnlock,
  pqDeviceKeysLost,
  unlockedByCredentialOnly,
  lockAccount,
  operationContext,
  removeDevice,
  removePasskey,
  replaceRecoveryKey,
  replaceThisDevice,
  requestApproval,
  setUpEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from '../apps/web/src/lib/e2ee/accountKeys';
import {
  createE2eeApi,
  E2eeApiError,
  type E2eeApi
} from '../apps/web/src/lib/e2ee/e2eeApi';
import {
  memoryDeviceStore,
  type StoredDevice
} from '../apps/web/src/lib/e2ee/deviceStore';
import {
  contactsContext,
  createContactsApi,
  inspectContact,
  inspectContactReadOnly,
  loadContacts,
  type ContactsBook,
  type ContactsContext
} from '../apps/web/src/lib/e2ee/contacts';
import { memoryContactPins } from '../apps/web/src/lib/e2ee/contactPins';
import {
  allowKeySession,
  beginKeySessionTeardown,
  confirmKeySessionEnded,
  getKeySessionRevision
} from '../apps/web/src/lib/e2ee/keySession';
import {
  heldHistoricalKey,
  holdHistoricalKey
} from '../apps/web/src/lib/e2ee/historicalAccess';
import { eraseAccountWithKeyCleanup } from '../apps/web/src/lib/e2ee/accountErasure';
import {
  isPqSwitchedAccount,
  localStoragePqFloorMarkers,
  PqDowngradeError,
  recordPqFloorMarker,
  refuseClassicalAfterFloor,
  setPqFloorMarkersForTesting,
  type PqFloorMarkerStore
} from '../apps/web/src/lib/e2ee/pqFloorMarker';
import {
  commitPqSwitch,
  forgetHistoricalAccount,
  heldHistoricalAccount,
  historicalProjectGroupAccount,
  historicalProjectKeys,
  isSwitchedList,
  migratePqCredential,
  openHistoricalAccount,
  openHistoricalAccountKey,
  openTargetIdentityPq,
  PqSwitchError,
  PqSwitchUnansweredError,
  PQ_SWITCH_CLOSED_CODE,
  readBackPqSwitch,
  readPqAccountStatus,
  readPqContactsFence,
  reachableFromHistorical,
  type E2eePqDeviceListAppendRequest,
  type PqContactsFence,
  type PqCredential,
  type PqFloorSlot
} from '../apps/web/src/lib/e2ee/pqSwitch';
import type { PreparedPqSwitch } from '../apps/web/src/lib/e2ee/pqSwitchPrepare';
import { memoryPqKeyStore } from '../apps/web/src/lib/e2ee/pqKeyStore';
import {
  createKeychainDeviceKeys,
  keychainDeviceStore,
  keychainKeyIdOf,
  type KeychainHost
} from '../apps/web/src/lib/e2ee/keychainDeviceKeys';
import {
  ensurePqDeviceKeys,
  getOrCreatePqDeviceKeys
} from '../apps/web/src/lib/e2ee/pqDeviceKeys';
import { pagePqSwitchActions } from '../apps/web/src/lib/e2ee/pagePqSwitch';
import { attachSendCheck, runSendCheck } from '../apps/web/src/lib/sendChecks';
import type { PasskeySecret } from '../apps/web/src/lib/e2ee/passkeys';
import {
  openProjectKeyWrap,
  requireEpochWrapKey,
  type ProjectGroupContext
} from '../apps/web/src/lib/e2ee/projectGroups';
import {
  currentAccountKeyId,
  loadProjectPreference,
  memoryPreferencePins,
  olderAccountKeys,
  type ProjectPreferenceApi
} from '../apps/web/src/lib/e2ee/projectPreferences';
import type { AccountRecordWriteSigner } from '../apps/web/src/lib/e2ee/accountRecordSigning';
import {
  invalidateAccountKeyReads,
  rememberUnlockedAccount,
  unlockedAccount
} from '../apps/web/src/lib/e2ee/unlockedKeys';
import { d1Database, migratedDatabase } from './d1-sqlite';
import { mlDsa65 } from '../packages/crypto/src/ml-dsa';
import { mlKem768 } from '../packages/crypto/src/ml-kem';
import { everyLockPoint } from '../packages/crypto/src/test-support';

const USER = 'user_alice';
const NOW = 1_760_000_000_000;
const KEEP = 'pk_keep';
const OLD = 'pk_old';
const passkeySecret = (id: string) =>
  new Uint8Array(32).fill(id === KEEP ? 0x72 : 0x71);

let markers: PqFloorMarkerStore;

beforeEach(() => {
  allowKeySession(getKeySessionRevision());
  forgetHistoricalAccount(USER);
  // localStorage that holds what is written: a marker only this page holds
  // offers no reset (#2660).
  markers = localStoragePqFloorMarkers(sharedStorage());
  setPqFloorMarkersForTesting(markers);
});

/**
 * The real Worker (sqlite D1), with the switch's gate set as the deployment
 * would, and a thin layer that records the client's version 4 appends and
 * can replay an old account record or lose an append on the way.
 */
interface PqServer {
  db: DatabaseSync;
  fetcher: (path: string, init?: RequestInit) => Promise<Response>;
  real: E2eeApi;
  /** E2EE_PQ_SWITCH_ENABLED for this account. */
  pqEnabled: boolean;
  /** Every version 4 append the client sent, refused or not. */
  appends: E2eePqDeviceListAppendRequest[];
  /** Serve this account record instead (the server replays an old list). */
  replay: E2eeAccountResponse | null;
  /** Errors for the next appends, thrown before they reach the Worker. */
  failAppends: Error[];
  /** Appends whose answer is lost after the Worker stored them. */
  dropResponses: number;
  /** Rewrites the account record served (a replayed wrap, say). */
  rewrite: ((response: E2eeAccountResponse) => E2eeAccountResponse) | null;
}

function pqServer(db: DatabaseSync): PqServer {
  const DB = d1Database(db);
  const env = { DB, AUTH_MODE: 'development', ENVIRONMENT: 'development' };
  const srv = {
    db,
    pqEnabled: true,
    appends: [],
    replay: null,
    failAppends: [],
    dropResponses: 0,
    rewrite: null
  } as unknown as PqServer;
  srv.fetcher = async (path: string, init?: RequestInit) => {
    const session = { userId: USER };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(init?.method ?? 'GET'))
      await admitDevelopmentE2eeWrite(DB, session);
    return handleE2eeRequest(
      new Request(`https://zcad.test${path}`, init),
      env,
      session,
      true,
      false,
      undefined,
      false,
      false,
      false,
      false,
      false,
      srv.pqEnabled
    );
  };
  srv.real = createE2eeApi(srv.fetcher);
  return srv;
}

const isVersion4 = (entry: string) => fromBase64Url(entry)[3] === 4;

function pqApi(srv: PqServer): E2eeApi {
  return {
    ...srv.real,
    account: async () => {
      const response = srv.replay
        ? structuredClone(srv.replay)
        : await srv.real.account();
      return srv.rewrite ? srv.rewrite(response) : response;
    },
    appendDeviceList: async (input: E2eeAppendDeviceListRequest) => {
      const request = input as E2eePqDeviceListAppendRequest;
      if (isVersion4(request.entry)) srv.appends.push(structuredClone(request));
      const failure = srv.failAppends.shift();
      if (failure) throw failure;
      const response = await srv.real.appendDeviceList(input);
      if (srv.dropResponses > 0) {
        srv.dropResponses--;
        throw new TypeError('Failed to fetch');
      }
      return response;
    }
  };
}

/** A device's PQ key announcement, through the Worker's route. */
async function announce(
  srv: PqServer,
  account: AccountView,
  device: StoredDevice
) {
  const mlDsa = await generateMlDsa65KeyPair();
  const mlKem = await generateMlKem768KeyPair();
  const signed = await signPqKeyAnnouncement(device.signing.privateKey, {
    userId: USER,
    identityKeyHash: account.list.identityKeyHash,
    deviceId: device.deviceId,
    signingKeyHash: await publicKeyHash(device.signingPublicKey),
    mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', mlDsa.publicKey),
    mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey),
    issuedAt: NOW
  });
  const response = await srv.fetcher('/api/e2ee/pq-key-announcements', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      generation: account.generation,
      statement: toBase64Url(signed.statement),
      signature: toBase64Url(signed.signature),
      mlDsaKey: toBase64Url(
        encodePqPublicKeyRecord('ML-DSA-65', mlDsa.publicKey)
      ),
      mlKemKey: toBase64Url(
        encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey)
      )
    })
  });
  if (!response.ok) throw new Error(await response.text());
  return { mlDsa, mlKem };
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
 * A classical account with a recovery key and two passkeys, whose laptop
 * announced post-quantum keys; the switch layer in front of it.
 */
async function fixture(
  options: { announce?: boolean; keychain?: KeychainHost } = {}
) {
  const db = migratedDatabase();
  db.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).run(
    USER,
    'alice@example.com',
    '2026-10-20T00:00:00.000Z'
  );
  const srv = pqServer(db);
  const recovery = await generateRecoveryKey();
  const passkeys = fakePasskeys();
  const laptop: E2eeContext = {
    userId: USER,
    api: pqApi(srv),
    // A Mac keeps its device keys in the Keychain (`keychainDeviceKeys.ts`).
    store: options.keychain
      ? keychainDeviceStore(memoryDeviceStore(), options.keychain)
      : memoryDeviceStore(),
    ...(options.keychain
      ? {
          createDeviceKeys: createKeychainDeviceKeys(options.keychain),
          keychainHost: options.keychain
        }
      : {}),
    now: () => NOW,
    passkeys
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
  account = ready(await addPasskey(laptop, account, recovery.secret));
  const device = (await laptop.store.loadDevice(USER))!;
  const laptopPq =
    options.announce === false ? null : await announce(srv, account, device);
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
  const keepCredential = (): PqCredential => ({
    kind: 'passkey',
    targetId: KEEP,
    secret: passkeySecret(KEEP)
  });
  return {
    srv,
    laptop,
    account,
    device,
    laptopPq,
    recovery,
    prepared,
    recoveryCredential,
    keepCredential
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function commit(
  f: Fixture,
  overrides: Partial<Parameters<typeof commitPqSwitch>[1]> = {}
) {
  return commitPqSwitch(f.prepared, {
    ctx: f.laptop,
    account: f.account,
    credentials: [f.recoveryCredential(), f.keepCredential()],
    recoveryTest: async () => f.recoveryCredential(),
    readContactsFence: () =>
      readPqContactsFence(
        f.laptop,
        f.account,
        createContactsApi(f.srv.fetcher)
      ),
    markers,
    ...overrides
  });
}

const wrapOf = (
  response: E2eeAccountResponse,
  purpose: string,
  targetId: string
) =>
  response.current!.wraps.find(
    (w) => w.purpose === purpose && w.targetId === targetId
  );

/** A contacts head the Worker does not hold. */
const staleFence: PqContactsFence = {
  head: { sequence: 0, entryHash: new Uint8Array(32).fill(9) },
  recordHash: 'ab'.repeat(32)
};

async function switched() {
  const f = await fixture();
  const committed = await commit(f);
  return { ...f, committed, account: ready(committed.state) };
}

function recoveryTargetId(account: AccountView) {
  return account.list.unlockTargets.find((t) => t.kind === 'recovery-key')!
    .targetId;
}

/**
 * A lock or session end after the Worker stored the floor: the commit
 * reports the switch as stored but unfinished, so the page reads it back.
 */
const LOCKED_AFTER_FLOOR = {
  name: 'PqSwitchUnanswered',
  stored: true,
  cause: { name: 'AbortError' }
};
describe('commitPqSwitch', () => {
  it('refuses while E2EE_PQ_SWITCH_ENABLED is off and writes nothing', async () => {
    const f = await fixture();
    f.srv.pqEnabled = false;
    await expect(commit(f)).rejects.toMatchObject({ code: 'disabled' });
    expect(f.srv.appends).toHaveLength(0);
  });

  it('reports the Worker closing the switch after the config was read as disabled', async () => {
    const f = await fixture();
    // The rollout paused (or dropped this account) between the page's config
    // read and the floor append: the Worker refuses and stores nothing.
    Object.assign(f.laptop.api, {
      appendDeviceList: async () => {
        throw new E2eeApiError(
          403,
          'Post-quantum protection is not available for this account yet.',
          PQ_SWITCH_CLOSED_CODE
        );
      }
    });
    await expect(commit(f)).rejects.toMatchObject({ code: 'disabled' });
    expect(f.srv.appends).toHaveLength(0);
    expect(markers.load(USER)).toBeNull();
  });

  it('requires the recovery key', async () => {
    const f = await fixture();
    await expect(
      commit(f, { credentials: [f.keepCredential()] })
    ).rejects.toMatchObject({ code: 'recovery-key-required' });
    expect(f.srv.appends).toHaveLength(0);
  });

  it('refuses a stale preparation or one with a gap', async () => {
    const f = await fixture();
    await expect(
      commitPqSwitch(
        {
          ...f.prepared,
          deviceListHead: { ...f.prepared.deviceListHead, sequence: 0 }
        },
        {
          ctx: f.laptop,
          account: f.account,
          credentials: [f.recoveryCredential()],
          recoveryTest: async () => f.recoveryCredential(),
          readContactsFence: () =>
            readPqContactsFence(
              f.laptop,
              f.account,
              createContactsApi(f.srv.fetcher)
            ),
          markers
        }
      )
    ).rejects.toMatchObject({ code: 'stale-preparation' });
    await expect(
      commitPqSwitch(
        {
          ...f.prepared,
          ready: false,
          projects: [
            {
              projectId: 'p1',
              outcome: 'gap',
              reason: 'upload-failed',
              missingKeyEpochs: [2],
              detail: 'refused',
              firstKeyEpoch: 0,
              caughtUpKeyEpoch: 2
            }
          ]
        },
        {
          ctx: f.laptop,
          account: f.account,
          credentials: [f.recoveryCredential()],
          recoveryTest: async () => f.recoveryCredential(),
          readContactsFence: () =>
            readPqContactsFence(
              f.laptop,
              f.account,
              createContactsApi(f.srv.fetcher)
            ),
          markers
        }
      )
    ).rejects.toMatchObject({ code: 'stale-preparation' });
    expect(f.srv.appends).toHaveLength(0);
  });

  it('appends nothing when the recovery test does not open the staged records', async () => {
    const f = await fixture();
    // A credential left un-migrated cannot open anything Seal 2.
    await expect(
      commit(f, {
        recoveryTest: async () => ({
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        })
      })
    ).rejects.toMatchObject({ code: 'recovery-test-failed' });
    // A mistyped recovery key.
    await expect(
      commit(f, {
        recoveryTest: async () => ({
          kind: 'recovery-key',
          secret: generateSymmetricKey()
        })
      })
    ).rejects.toMatchObject({ code: 'recovery-test-failed' });
    expect(f.srv.appends).toHaveLength(0);
    expect(markers.load(USER)).toBeNull();
  });

  it('writes the floor in one append: Seal 2 only to certified keys, K₁ under K₂', async () => {
    const f = await fixture();
    const k1 = f.account.list.head.accountKeyCommitment;
    const recoveryId = recoveryTargetId(f.account);
    const before = await f.srv.real.account();
    const committed = await commit(f);
    expect(f.srv.appends).toHaveLength(1);
    const request = f.srv.appends[0]!;
    expect(request.contactsRecordHash).toBeNull();
    expect(request.history).toMatchObject({ generation: f.account.generation });
    // Every account-key, identity and target-key record written is Seal 2
    // or version 2; nothing goes to the un-migrated passkey.
    for (const wrap of request.wraps) {
      expect(wrap.targetId).not.toBe(OLD);
      if (wrap.purpose === 'encryption-key') continue;
      if (wrap.purpose === 'unlock-target-key') continue;
      expect(fromBase64Url(wrap.wrapped)[0]).toBe(SEAL_VERSION_2);
    }
    const purposes = (id: string) =>
      request.wraps
        .filter((w) => w.targetId === id)
        .map((w) => w.purpose as string)
        .sort();
    for (const id of [recoveryId, KEEP]) {
      expect(purposes(id)).toEqual([
        'account-key',
        'identity-key',
        'identity-pq-key',
        'unlock-target-key'
      ]);
    }
    expect(purposes(f.device.deviceId)).toEqual(['account-key']);
    expect(request.pqKeys).toHaveLength(3); // identity ML-DSA + two ML-KEM
    // The un-migrated passkey keeps its Seal 1 K₁ record: the historical wrap.
    expect(wrapOf(await f.srv.real.account(), 'account-key', OLD)).toEqual(
      wrapOf(before, 'account-key', OLD)
    );
    const account = ready(committed.state);
    expect(toHex(account.list.head.accountKeyCommitment)).not.toBe(toHex(k1));
    expect(markers.load(USER)).toMatchObject({
      floorSequence: committed.floorSequence,
      floorEntryHash: committed.floorEntryHash
    });
    const status = readPqAccountStatus(account, markers);
    expect(status).toMatchObject({
      switched: true,
      marked: true,
      floorSequence: committed.floorSequence,
      floorEntryHash: committed.floorEntryHash,
      devices: [{ deviceId: f.device.deviceId, postQuantum: true }]
    });
    expect(
      [...status.credentials].sort((a, b) => (a.targetId < b.targetId ? -1 : 1))
    ).toEqual(
      [
        { targetId: recoveryId, kind: 'recovery-key', state: 'migrated' },
        { targetId: KEEP, kind: 'passkey', state: 'migrated' },
        { targetId: OLD, kind: 'passkey', state: 'pending' }
      ].sort((a, b) => (a.targetId < b.targetId ? -1 : 1))
    );
  });

  it('lists a device without a valid announcement as pending and sends it nothing', async () => {
    const f = await fixture({ announce: false });
    const committed = await commit(f);
    const request = f.srv.appends[0]!;
    expect(
      request.wraps.filter((w) => w.targetId === f.device.deviceId)
    ).toEqual([]);
    expect(committed.summary.pendingDeviceIds).toEqual([f.device.deviceId]);
    expect(
      readPqAccountStatus(ready(committed.state), markers).devices
    ).toEqual([{ deviceId: f.device.deviceId, postQuantum: false }]);
  });

  it('restages on a contacts conflict without a new ceremony', async () => {
    const f = await fixture();
    // The first fence names a contacts head the Worker does not hold (a
    // contacts append landed after it was read): the real Worker refuses
    // the floor with E2EE_CONTACTS_CONFLICT, and the commit reads again.
    let reads = 0;
    const fences = vi.fn(async () =>
      reads++ === 0
        ? staleFence
        : readPqContactsFence(
            f.laptop,
            f.account,
            createContactsApi(f.srv.fetcher)
          )
    );
    const tests = vi.fn(async () => f.recoveryCredential());
    const committed = await commit(f, {
      readContactsFence: fences,
      recoveryTest: tests
    });
    expect(fences).toHaveBeenCalledTimes(2);
    expect(tests).toHaveBeenCalledTimes(1);
    expect(f.srv.appends).toHaveLength(2);
    expect(f.srv.appends[1]!.contactsRecordHash).toBeNull();
    expect(committed.floorSequence).toBe(
      f.prepared.deviceListHead.sequence + 1
    );
  });

  it('gives up with contacts-conflict when the list keeps moving', async () => {
    const f = await fixture();
    const before = (await f.srv.real.account()).current!.entries.length;
    await expect(
      commit(f, {
        contactsAttempts: 2,
        readContactsFence: async () => staleFence
      })
    ).rejects.toMatchObject({ code: 'contacts-conflict' });
    expect(f.srv.appends).toHaveLength(2);
    expect((await f.srv.real.account()).current!.entries).toHaveLength(before);
    expect(markers.load(USER)).toBeNull();
  });

  it('reports a moved historical wrap as a stale preparation', async () => {
    const f = await fixture();
    const api = f.laptop.api;
    const ctx: E2eeContext = {
      ...f.laptop,
      api: {
        ...api,
        appendDeviceList: async () => {
          throw new E2eeApiError(
            409,
            'Historical wrap changed.',
            'E2EE_HISTORICAL_WRAP_CONFLICT'
          );
        }
      }
    };
    await expect(commit(f, { ctx })).rejects.toMatchObject({
      code: 'stale-preparation'
    });
    expect(markers.load(USER)).toBeNull();
  });

  it('refuses a second switch', async () => {
    const f = await switched();
    await expect(
      commitPqSwitch(f.prepared, {
        ctx: f.laptop,
        account: f.account,
        credentials: [f.recoveryCredential()],
        recoveryTest: async () => f.recoveryCredential(),
        markers
      })
    ).rejects.toMatchObject({ code: 'already-switched' });
  });
});

describe('after the floor', () => {
  it('opens a migrated credential by version 2 and Seal 2 only', async () => {
    const f = await switched();
    const target = f.account.list.unlockTargets.find(
      (t) => t.targetId === KEEP
    )!;
    const opened = await openTargetIdentityPq(
      f.laptop,
      f.account,
      target,
      passkeySecret(KEEP)
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(f.account.list.head.accountKeyCommitment)
    );
  });

  it('gives an un-migrated passkey only the read-only historical unlock of K₁', async () => {
    const f = await switched();
    const target = f.account.list.unlockTargets.find(
      (t) => t.targetId === OLD
    )!;
    await expect(
      openTargetIdentityPq(f.laptop, f.account, target, passkeySecret(OLD))
    ).rejects.toMatchObject({ code: 'historical-only' });
    const historical = await openHistoricalAccount(f.laptop, f.account, {
      kind: 'passkey',
      targetId: OLD,
      secret: passkeySecret(OLD)
    });
    const k1 = await openHistoricalAccountKey(f.laptop, historical, historical);
    expect(toHex(await accountKeyCommitment(k1))).toBe(
      toHex(f.prepared.preSwitchKey.commitment)
    );
    // K₂ is never reachable from K₁.
    const k2 = {
      generation: f.account.generation,
      keySequence: f.committed.floorSequence
    };
    expect(reachableFromHistorical(historical, k2)).toBe(false);
    await expect(
      openHistoricalAccountKey(f.laptop, historical, k2)
    ).rejects.toMatchObject({ code: 'historical-only' });
    // A migrated credential has no historical unlock.
    await expect(
      openHistoricalAccount(f.laptop, f.account, {
        kind: 'passkey',
        targetId: KEEP,
        secret: passkeySecret(KEEP)
      })
    ).rejects.toMatchObject({ code: 'no-historical-unlock' });
  });

  it('unlocks an un-migrated passkey read-only from "Unlock with passkey", and offers re-enrollment', async () => {
    const f = await switched();
    const headBefore = (await f.srv.real.account()).current!.entries.length;
    // A fresh browser (no device, no pin), unlocking with the old passkey.
    const passkeys = fakePasskeys();
    passkeys.use(OLD);
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      passkeys
    };
    const locked = ready(await loadEncryption(phone));
    expect(locked.unlocked).toBe(false);
    expect(locked.historical ?? null).toBeNull();
    const after = ready(await enrollWithPasskey(phone, locked, 'Phone'));
    // Not a failure and not an enrollment: K₁, read-only.
    expect(after.unlocked).toBe(false);
    expect(after.device).toBeNull();
    expect(after.historical).toMatchObject({
      userId: USER,
      targetId: OLD,
      keySequence: f.prepared.preSwitchKey.keySequence
    });
    expect((await f.srv.real.account()).current!.entries.length).toBe(
      headBefore
    );
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    // The re-enrollment offer is the error's own text where one is shown.
    await expect(
      openTargetIdentityPq(
        phone,
        after,
        after.list.unlockTargets.find((t) => t.targetId === OLD)!,
        passkeySecret(OLD)
      )
    ).rejects.toThrow(/re-enrolled/);

    // The project store's view: K₁'s wraps open, K₂'s read as unreachable,
    // and nothing is ever wrapped.
    const historical = heldHistoricalAccount(USER)!;
    expect(historical).toBe(after.historical);
    const account = historicalProjectGroupAccount(phone, historical);
    const k1 = await openHistoricalAccountKey(phone, historical, historical);
    const projectKey = new Uint8Array(32).fill(0x44);
    const wrapUnder = async (
      key: Uint8Array,
      id: { generation: number; keySequence: number }
    ) =>
      ({
        purpose: 'project-key',
        keyEpoch: 2,
        accountKeyGeneration: id.generation,
        accountKeySequence: id.keySequence,
        wrapped: toBase64Url(
          await wrapKey(key, projectKey, {
            purpose: 'project-key',
            userId: USER,
            projectId: 'p1',
            keyEpoch: 2
          })
        )
      }) as Parameters<typeof openProjectKeyWrap>[2];
    const groups = { account } as ProjectGroupContext;
    expect(
      toHex(
        (await openProjectKeyWrap(
          groups,
          'p1',
          await wrapUnder(k1, historical)
        ))!
      )
    ).toBe(toHex(projectKey));
    const k2Id = {
      generation: f.account.generation,
      keySequence: f.committed.floorSequence
    };
    expect(
      await openProjectKeyWrap(
        groups,
        'p1',
        await wrapUnder(generateSymmetricKey(), k2Id)
      )
    ).toBeNull();
    expect(() => requireEpochWrapKey(account, k2Id)).toThrow(
      expect.objectContaining({ code: 'account-key-stale' })
    );

    // Locking forgets K₁.
    lockAccount(USER);
    expect(ready(await loadEncryption(phone)).historical ?? null).toBeNull();
    expect(heldHistoricalAccount(USER)).toBeNull();
  });

  it('reaches epochs by K₁ reachability, including an archive reachable only through K₁', async () => {
    const f = await switched();
    const historical = await openHistoricalAccount(f.laptop, f.account, {
      kind: 'passkey',
      targetId: OLD,
      secret: passkeySecret(OLD)
    });
    const k1 = await openHistoricalAccountKey(f.laptop, historical, historical);
    const k2Id = {
      generation: f.account.generation,
      keySequence: f.committed.floorSequence
    };
    const epochKey = (epoch: number) => new Uint8Array(32).fill(epoch + 1);
    const wrapped = async (key: Uint8Array, epoch: number) =>
      toBase64Url(
        await wrapKey(key, epochKey(epoch), {
          purpose: 'project-key',
          userId: USER,
          projectId: 'p1',
          keyEpoch: epoch
        })
      );
    const k2 = generateSymmetricKey();
    const wraps = [
      // Epoch 1 under K₁: reached directly.
      {
        keyEpoch: 1,
        accountKeyGeneration: historical.generation,
        accountKeySequence: historical.keySequence,
        wrapped: await wrapped(k1, 1)
      },
      // Epoch 3 under K₂ only (processed after the floor): never reached.
      {
        keyEpoch: 3,
        accountKeyGeneration: k2Id.generation,
        accountKeySequence: k2Id.keySequence,
        wrapped: await wrapped(k2, 3)
      }
    ];
    // Epoch 0 has no wrap of its own: only epoch 1's archive carries it.
    // Epoch 3's archive carries 0–2 but is never opened.
    const archives = new Map<number, { keyEpoch: number; key: Uint8Array }[]>([
      [1, [{ keyEpoch: 0, key: epochKey(0) }]],
      [3, [0, 1, 2].map((keyEpoch) => ({ keyEpoch, key: epochKey(keyEpoch) }))]
    ]);
    const opened: number[] = [];
    const reach = await historicalProjectKeys(f.laptop, historical, 'p1', {
      projectKeyWraps: async () => wraps,
      archivedKeys: async (_projectId, keyEpoch, key) => {
        expect(toHex(key)).toBe(toHex(epochKey(keyEpoch)));
        opened.push(keyEpoch);
        return archives.get(keyEpoch) ?? null;
      }
    });
    expect(reach.epochs).toEqual([0, 1]);
    expect(reach.throughArchives).toEqual([0]);
    expect(opened).not.toContain(3);
    expect(toHex(reach.keys.get(0)!)).toBe(toHex(epochKey(0)));
  });

  it('migrates an un-migrated passkey in its own ceremony', async () => {
    const f = await switched();
    const state = await migratePqCredential({
      ctx: f.laptop,
      account: f.account,
      migrated: f.recoveryCredential(),
      credential: { kind: 'passkey', targetId: OLD, secret: passkeySecret(OLD) }
    });
    const account = ready(state);
    const status = readPqAccountStatus(account, markers);
    expect(status.credentials).toContainEqual({
      targetId: OLD,
      kind: 'passkey',
      state: 'migrated'
    });
    const target = account.list.unlockTargets.find((t) => t.targetId === OLD)!;
    const opened = await openTargetIdentityPq(
      f.laptop,
      account,
      target,
      passkeySecret(OLD)
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
  });

  it('repairs a migrated target’s missing ML-DSA seed in the next migration', async () => {
    const f = await switched();
    // A floor a Worker without migration 0075 accepted kept no seed for KEEP.
    f.srv.db
      .prepare(
        `DELETE FROM e2ee_key_wraps
         WHERE user_id = ? AND purpose = 'identity-pq-key' AND target_id = ?`
      )
      .run(USER, KEEP);
    const account = ready(await loadEncryption(f.laptop));
    const keepTarget = account.list.unlockTargets.find(
      (t) => t.targetId === KEEP
    )!;
    await expect(
      openTargetIdentityPq(f.laptop, account, keepTarget, passkeySecret(KEEP))
    ).rejects.toBeTruthy();
    const appends = f.srv.appends.length;
    const repaired = ready(
      await migratePqCredential({
        ctx: f.laptop,
        account,
        migrated: f.recoveryCredential(),
        credential: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        }
      })
    );
    const sent = f.srv.appends[appends]!.wraps.filter(
      (w) => w.purpose === 'identity-pq-key'
    );
    expect(sent.map((w) => w.targetId).sort()).toEqual([KEEP, OLD].sort());
    // KEEP opens both identity halves again.
    const opened = await openTargetIdentityPq(
      f.laptop,
      repaired,
      repaired.list.unlockTargets.find((t) => t.targetId === KEEP)!,
      passkeySecret(KEEP)
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(repaired.list.head.accountKeyCommitment)
    );
  });

  it('keeps migrating credentials after the rollout closes', async () => {
    const f = await switched();
    // E2EE_PQ_SWITCH_ENABLED off, or the account dropped from the canary
    // list: no new switches, but a switched account is never stranded.
    f.srv.pqEnabled = false;
    const state = await migratePqCredential({
      ctx: f.laptop,
      account: f.account,
      migrated: f.recoveryCredential(),
      credential: { kind: 'passkey', targetId: OLD, secret: passkeySecret(OLD) }
    });
    expect(
      readPqAccountStatus(ready(state), markers).credentials
    ).toContainEqual({ targetId: OLD, kind: 'passkey', state: 'migrated' });
    // Every append after the floor stays version 4: nothing went classical.
    expect(f.srv.appends.every((a) => isVersion4(a.entry))).toBe(true);
  });

  it('decrypts nothing of the older passkey once the account locks during the migrated identity’s last import (#2618 review)', async () => {
    const f = await switched();
    const subtle = crypto.subtle;
    const importKey = subtle.importKey.bind(subtle);
    const decrypts = vi.spyOn(subtle, 'decrypt');
    const derives = vi.spyOn(subtle, 'deriveKey');
    let ecdsaImports = 0;
    let atLock: { decrypt: number; deriveKey: number } | null = null;
    const imports = vi.spyOn(subtle, 'importKey').mockImplementation(((
      ...args: Parameters<SubtleCrypto['importKey']>
    ) => {
      const [format, , algorithm] = args;
      // The migrated identity's PKCS #8 is imported twice: for the
      // public-key check, then as its signing key, the open's last step.
      // The account locks during the second.
      if (
        format === 'pkcs8' &&
        (algorithm as { name?: string }).name === 'ECDSA' &&
        ++ecdsaImports === 2
      ) {
        atLock = {
          decrypt: decrypts.mock.calls.length,
          deriveKey: derives.mock.calls.length
        };
        lockAccount(USER);
      }
      return importKey(...args);
    }) as SubtleCrypto['importKey']);
    const appends = f.srv.appends.length;
    let error: unknown;
    try {
      error = await migratePqCredential({
        ctx: operationContext(f.laptop),
        account: f.account,
        migrated: f.recoveryCredential(),
        credential: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        }
      }).then(
        () => null,
        (e: unknown) => e
      );
      // From the lock on, the older passkey's target key is neither
      // derived for nor decrypted.
      expect(atLock).not.toBeNull();
      expect({
        decrypt: decrypts.mock.calls.length,
        deriveKey: derives.mock.calls.length
      }).toEqual(atLock);
    } finally {
      imports.mockRestore();
      decrypts.mockRestore();
      derives.mockRestore();
    }
    expect(f.srv.appends).toHaveLength(appends);
    expect((error as Error | null)?.message).toMatch(/session ended/);
  });

  it('needs a migrated credential to migrate another', async () => {
    const f = await switched();
    await expect(
      migratePqCredential({
        ctx: f.laptop,
        account: f.account,
        migrated: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        },
        credential: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        }
      })
    ).rejects.toMatchObject({ code: 'migrated-credential-required' });
  });

  it('refuses classical account-scoped writes', async () => {
    await switched();
    // Every classical account-scoped signer goes through this guard; the
    // flows that have a hybrid form after the floor are `pqPostFloor.ts`.
    expect(() =>
      refuseClassicalAfterFloor(USER, 'a device-list change')
    ).toThrow(PqDowngradeError);
  });

  it('reports a replayed pre-floor list as a fork, from the marker alone', async () => {
    const f = await fixture();
    const preFloor = await f.srv.real.account();
    await commit(f);
    // A fresh browser profile without the pin, but with the marker.
    const fresh: E2eeContext = { ...f.laptop, store: memoryDeviceStore() };
    f.srv.replay = preFloor;
    const state = await loadEncryption(fresh);
    expect(state.kind).toBe('fork');
    // The pinned browser refuses it as well.
    expect((await loadEncryption(f.laptop)).kind).toBe('fork');
  });

  it('refuses a Seal 1 account-key record served after the floor', async () => {
    const f = await switched();
    const { refuseSeal1AfterFloor } =
      await import('../apps/web/src/lib/e2ee/pqSwitch');
    const seal1 = fromBase64Url(
      wrapOf(await f.srv.real.account(), 'account-key', OLD)!.wrapped
    );
    expect(() =>
      refuseSeal1AfterFloor(USER, f.account.list, seal1, 'account key', markers)
    ).toThrow(PqSwitchError);
  });
});

/** The account's confirmed erasure through the real Worker route. */
/** The Worker's profile erasure of the account, as the route runs it. */
async function workerErasure(f: Fixture) {
  const { deleteAccountData } =
    await import('../apps/web/worker/accountDeletion');
  return deleteAccountData(
    { userId: USER as never, displayName: 'Alice', mode: 'development' },
    { scope: 'profile', confirmation: 'DELETE CLOUD PROFILE' },
    {
      DB: d1Database(f.srv.db),
      PROJECT_STORAGE: {
        put: async () => {},
        get: async () => null,
        delete: async () => {}
      } as never,
      PROJECT_ROOM: {} as never
    },
    { deleteOwnedProjects: async () => [] } as never
  );
}

function eraseWith(f: Fixture, erase: () => Promise<{ signedOut: boolean }>) {
  return eraseAccountWithKeyCleanup({
    userId: USER,
    store: f.laptop.store,
    isCurrentSession: () => true,
    erase,
    onSignedOut: () => {}
  });
}

/** The offer Settings shows for the account's state now, and that state. */
async function offerNow(ctx: E2eeContext) {
  const state = await loadEncryption(ctx);
  return { state, offer: await earlierAccountTrustOffer(ctx, state) };
}

/** localStorage as two tabs of one browser share it. */
function sharedStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => void items.set(name, value),
    removeItem: (name: string) => void items.delete(name)
  };
}

/** A fork of a switched account: the server replays its pre-floor list. */
async function preFloorFork() {
  const f = await fixture();
  const preFloor = await f.srv.real.account();
  const preFloorList = f.account.list;
  const committed = await commit(f);
  f.srv.replay = preFloor;
  lockAccount(USER);
  return {
    ...f,
    preFloor,
    preFloorList,
    switchedList: ready(committed.state).list
  };
}

describe('forgetting an earlier version of the account on this browser (#2618)', () => {
  it('erase, sign in, setup refused, the user forgets the old keys, set up, reload', async () => {
    const f = await switched();
    expect((await eraseWith(f, () => workerErasure(f))).signedOut).toBe(true);
    // The erasure answer forgets no anti-downgrade trust by itself.
    expect(markers.load(USER)).not.toBeNull();
    expect(await f.laptop.store.loadPin(USER)).not.toBeNull();

    // Signing in again reopens the key session; the account is gone, which
    // the pin this browser holds reads as an omitted list.
    allowKeySession(getKeySessionRevision());
    const { state: before, offer } = await offerNow(f.laptop);
    expect(before.kind).toBe('fork');
    expect(offer).not.toBeNull();
    const recovery = await generateRecoveryKey();
    await expect(
      setUpEncryption(f.laptop, {
        recoverySecret: recovery.secret,
        label: 'Same browser'
      })
    ).rejects.toThrow();

    // The user confirms the reset in Settings.
    const reset = await forgetEarlierAccountTrust(f.laptop, offer!);
    expect(reset.kind).toBe('not-set-up');
    expect(canForgetEarlierAccountTrust(USER, reset)).toBe(false);
    expect(markers.load(USER)).toBeNull();
    expect(await f.laptop.store.loadPin(USER)).toBeNull();
    expect(await f.laptop.store.loadDevice(USER)).toBeNull();

    const fresh = ready(
      await setUpEncryption(f.laptop, {
        recoverySecret: recovery.secret,
        label: 'Same browser'
      })
    );
    expect(fresh.unlocked).toBe(true);
    expect(toHex(fresh.list.identityKeyHash)).not.toBe(
      toHex(f.account.list.identityKeyHash)
    );
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(f.laptop));
    expect(reloaded.unlocked).toBe(true);
    expect(reloaded.fingerprint).toBe(fresh.fingerprint);
  });

  it('is not offered, and refuses, while the current list verifies', async () => {
    const f = await switched();
    lockAccount(USER);
    const { state, offer } = await offerNow(f.laptop);
    expect(state.kind).toBe('ready');
    expect(offer).toBeNull();
    const marker = markers.load(USER);
    const pin = await f.laptop.store.loadPin(USER);
    const stored = (await f.laptop.store.loadDevice(USER))!;
    const device = {
      deviceId: stored.deviceId,
      signingPublicKey: stored.signingPublicKey
    };
    await expect(
      forgetEarlierAccountTrust(f.laptop, { userId: USER, pin, marker, device })
    ).rejects.toThrow('still match');
    expect(markers.load(USER)).toEqual(marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    expect(await f.laptop.store.loadDevice(USER)).not.toBeNull();
    // No account and nothing remembered: nothing to offer either.
    expect(
      canForgetEarlierAccountTrust('user_other', {
        kind: 'not-set-up',
        previous: []
      } as unknown as EncryptionState)
    ).toBe(false);
  });

  // Re-check finding 2: an erasure answer retires nothing, so a false one
  // leaves the live account verifiable and recoverable here.
  it('forgets no trust on any erasure answer: the old list stays refused, and the live account comes back', async () => {
    const f = await fixture();
    const preFloor = await f.srv.real.account();
    await commit(f);
    const marker = markers.load(USER);
    const pin = await f.laptop.store.loadPin(USER);
    expect(marker).not.toBeNull();
    // A success-shaped answer for an erasure the server did not perform,
    // an answer that signs nothing out, and a failure.
    await eraseWith(f, async () => ({
      ok: true as const,
      scope: 'profile' as const,
      deletedProjectIds: [],
      signedOut: true
    }));
    await eraseWith(f, async () => ({ signedOut: false }));
    await expect(
      eraseWith(f, async () => {
        throw new Error('Server unavailable');
      })
    ).rejects.toThrow('Server unavailable');
    expect(markers.load(USER)).toEqual(marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    // The server, which kept the account, replays the pre-floor list.
    allowKeySession(getKeySessionRevision());
    f.srv.replay = preFloor;
    expect((await loadEncryption(f.laptop)).kind).toBe('fork');
    expect(markers.load(USER)).toEqual(marker);
    // Then serves the genuine list again: it verifies, offers no reset, and
    // the recovery key brings this browser back as a device.
    f.srv.replay = null;
    const { state, offer } = await offerNow(f.laptop);
    const account = ready(state);
    expect(offer).toBeNull();
    expect(account.device).toBeNull();
    expect(isSwitchedList(account.list)).toBe(true);
    const enrolled = ready(
      await enrollWithRecoveryKey(
        { ...f.laptop, pqKeys: memoryPqKeyStore() },
        account,
        f.recovery.secret,
        'Same browser'
      )
    );
    expect(enrolled.unlocked).toBe(true);
    expect(enrolled.device).not.toBeNull();
    expect(markers.load(USER)).toEqual(marker);
  });

  // The trade-off the user accepts by confirming: afterwards this browser
  // trusts what the server shows on first sight, like a new browser.
  it('trusts the next list on first sight after the user’s reset', async () => {
    const f = await preFloorFork();
    const { state: forked, offer } = await offerNow(f.laptop);
    expect(forked.kind).toBe('fork');
    expect(offer).not.toBeNull();
    const after = await forgetEarlierAccountTrust(f.laptop, offer!);
    expect(after.kind).toBe('ready');
    const account = ready(after);
    expect(isSwitchedList(account.list)).toBe(false);
    expect(account.device).toBeNull();
    expect(markers.load(USER)).toBeNull();
    expect(toHex((await f.laptop.store.loadPin(USER))!.identityKeyHash)).toBe(
      toHex(f.account.list.identityKeyHash)
    );
  });

  // Re-check finding 1: a tab that recorded the old floor must not judge
  // the recreated account by its own page's copy of it.
  it('leaves the recreated account alone in a tab that held the old floor', async () => {
    const storage = sharedStorage();
    const staleTab = localStoragePqFloorMarkers(storage);
    const resetTab = localStoragePqFloorMarkers(storage);
    markers = staleTab;
    setPqFloorMarkersForTesting(staleTab);
    const f = await switched();
    expect(staleTab.load(USER)).not.toBeNull();
    await eraseWith(f, () => workerErasure(f));
    allowKeySession(getKeySessionRevision());
    // The stale tab shows the offer, and the user leaves it open.
    const stale = await offerNow(f.laptop);
    expect(stale.offer).not.toBeNull();

    // In another tab the user resets and sets the account up again.
    setPqFloorMarkersForTesting(resetTab);
    const { offer } = await offerNow(f.laptop);
    await forgetEarlierAccountTrust(f.laptop, offer!);
    const recovery = await generateRecoveryKey();
    const fresh = ready(
      await setUpEncryption(f.laptop, {
        recoverySecret: recovery.secret,
        label: 'Same browser'
      })
    );
    const pin = await f.laptop.store.loadPin(USER);
    const device = await f.laptop.store.loadDevice(USER);

    // Back in the stale tab: the recreated account verifies, nothing is
    // offered, and the offer it still shows forgets nothing.
    setPqFloorMarkersForTesting(staleTab);
    lockAccount(USER);
    const now = await offerNow(f.laptop);
    expect(ready(now.state).fingerprint).toBe(fresh.fingerprint);
    expect(now.offer).toBeNull();
    await expect(
      forgetEarlierAccountTrust(f.laptop, stale.offer!)
    ).rejects.toThrow('another tab');
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    expect(await f.laptop.store.loadDevice(USER)).toEqual(device);
  });

  // Re-check finding 3: a list another tab adopts between the marker's
  // removal and the pin's.
  it('keeps the floor when another tab moves the pin during the reset', async () => {
    const f = await preFloorFork();
    // This browser still holds the pre-floor pin beside the floor marker.
    const switchedPin = await f.laptop.store.loadPin(USER);
    expect(await f.laptop.store.forgetPinIfCurrent(USER, switchedPin)).toBe(
      true
    );
    await f.laptop.store.savePin(USER, f.preFloorList);
    const marker = markers.load(USER);
    const { state, offer } = await offerNow(f.laptop);
    expect(state.kind).toBe('fork');
    expect(offer).toMatchObject({ marker });

    // Another tab adopts the switched list after the marker went, before
    // its own marker write lands.
    const inner = f.laptop.store;
    const racing: E2eeContext = {
      ...f.laptop,
      store: {
        ...inner,
        forgetPinIfCurrent: async (userId, expected) => {
          expect(markers.load(USER)).toBeNull();
          await inner.savePin(USER, f.switchedList);
          return inner.forgetPinIfCurrent(userId, expected);
        }
      }
    };
    await expect(
      forgetEarlierAccountTrust(racing, offer!)
    ).rejects.toMatchObject({ code: 'invalid-request' });
    expect(markers.load(USER)).toEqual(marker);
    expect(await inner.loadPin(USER)).toEqual(switchedPin);
    // That tab's own marker write then lands on the same floor.
    recordPqFloorMarker(f.switchedList);
    expect(markers.load(USER)).toEqual(marker);
    // The pre-floor replay is still refused.
    expect((await loadEncryption(f.laptop)).kind).toBe('fork');
  });

  // Re-check finding 4: a failed deletion leaves the trust and the offer.
  it('keeps the trust and the offer when deleting the device fails, and a retry completes', async () => {
    const f = await preFloorFork();
    const { offer } = await offerNow(f.laptop);
    const marker = markers.load(USER);
    const pin = await f.laptop.store.loadPin(USER);
    const failing: E2eeContext = {
      ...f.laptop,
      store: {
        ...f.laptop.store,
        deleteDevice: async () => {
          throw new Error('Keychain refused the removal');
        }
      }
    };
    await expect(forgetEarlierAccountTrust(failing, offer!)).rejects.toThrow(
      'Keychain refused'
    );
    expect(markers.load(USER)).toEqual(marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    const again = await offerNow(f.laptop);
    expect(again.state.kind).toBe('fork');
    expect(again.offer).toEqual(offer);
    expect((await forgetEarlierAccountTrust(f.laptop, again.offer!)).kind).toBe(
      'ready'
    );
    expect(markers.load(USER)).toBeNull();
    expect(await f.laptop.store.loadDevice(USER)).toBeNull();
  });

  // A refused reset says nothing was forgotten, so nothing may be: this
  // device's sealed project state and invited addresses included.
  it.each([
    ['the pin moved before it held the locks', 'another tab'],
    ['its approval request could not be cancelled', 'Failed to fetch']
  ])('keeps the project state when %s', async (_, refusal) => {
    const f = await preFloorFork();
    const device = (await f.laptop.store.loadDevice(USER))!;
    await f.laptop.store.saveDevice({
      ...device,
      approval: { id: 'apr_pending', nonce: null }
    });
    const mls = mlsStores.memoryMlsSessionStore();
    const stateKey = await mls.getOrCreateStateKey(
      USER,
      await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt'
      ])
    );
    const opened = vi
      .spyOn(mlsStores, 'indexedDbMlsSessionStore')
      .mockReturnValue(mls);
    const invited = {
      projectId: 'proj_a',
      invitationId: 'inv_reset',
      email: 'guest@example.com'
    };
    await invitationStore().rememberEmail(USER, invited);
    try {
      const { offer } = await offerNow(f.laptop);
      const cancelApproval = vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      });
      const refused: E2eeContext = {
        ...f.laptop,
        api: { ...f.laptop.api, cancelApproval },
        store: {
          ...f.laptop.store,
          withTrustLock: async (userId, run) => {
            // Another tab's refresh lands just ahead of the reset.
            if (refusal === 'another tab')
              await f.laptop.store.forgetPinIfCurrent(USER, offer!.pin);
            return f.laptop.store.withTrustLock(userId, run);
          }
        }
      };
      await expect(forgetEarlierAccountTrust(refused, offer!)).rejects.toThrow(
        refusal
      );
      expect(cancelApproval).toHaveBeenCalledTimes(
        refusal === 'another tab' ? 0 : 1
      );
      expect((await f.laptop.store.loadDevice(USER))?.deviceId).toBe(
        device.deviceId
      );
      expect(await mls.loadStateKey(USER)).toBe(stateKey);
      expect(await invitationStore().emails(USER)).toEqual([invited]);
      expect(markers.load(USER)).toEqual(offer!.marker);
    } finally {
      opened.mockRestore();
      await invitationStore().forgetEmails(USER);
    }
  });

  // The reset holds the lock every project operation of the account takes,
  // in every tab, while it waits for the server.
  it.each(['cancellation', 'confirming read'] as const)(
    'gives up a stalled %s, freeing the projects with everything kept',
    async (stalled) => {
      const f = await preFloorFork();
      await f.laptop.store.saveDevice({
        ...(await f.laptop.store.loadDevice(USER))!,
        approval: { id: 'apr_pending', nonce: null }
      });
      const device = await f.laptop.store.loadDevice(USER);
      const mls = mlsStores.memoryMlsSessionStore();
      const stateKey = await mls.getOrCreateStateKey(
        USER,
        await crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt']
        )
      );
      const opened = vi
        .spyOn(mlsStores, 'indexedDbMlsSessionStore')
        .mockReturnValue(mls);
      const invited = {
        projectId: 'proj_a',
        invitationId: 'inv_stalled',
        email: 'guest@example.com'
      };
      await invitationStore().rememberEmail(USER, invited);
      const gone = new E2eeApiError(404, 'Approval unavailable');
      const signal = () => {
        let open!: () => void;
        const wait = new Promise<void>((resolve) => (open = resolve));
        return { wait, open };
      };
      const sent = signal();
      const late = signal();
      const cancelApproval = vi.fn(async () => {
        if (stalled === 'cancellation') {
          sent.open();
          await late.wait;
        }
        return { ok: true as const };
      });
      const getApproval = vi.fn(async (): Promise<never> => {
        if (stalled === 'confirming read') {
          sent.open();
          await late.wait;
        }
        throw gone;
      });
      try {
        const { offer } = await offerNow(f.laptop);
        const everythingKept = async () => {
          expect(await f.laptop.store.loadDevice(USER)).toEqual(device);
          expect(await mls.loadStateKey(USER)).toBe(stateKey);
          expect(await invitationStore().emails(USER)).toEqual([invited]);
          expect(markers.load(USER)).toEqual(offer!.marker);
          expect(await f.laptop.store.loadPin(USER)).toEqual(offer!.pin);
        };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const reset = forgetEarlierAccountTrust(
          {
            ...f.laptop,
            api: { ...f.laptop.api, cancelApproval, getApproval }
          },
          offer!
        );
        const refused = expect(reset).rejects.toThrow('took too long');
        await sent.wait;
        let ran = false;
        const project = mls.withAccountLock(USER, 'shared', async () => {
          ran = true;
        });
        await vi.advanceTimersByTimeAsync(LOCKED_CANCELLATION_TIMEOUT_MS - 1);
        expect(ran).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await refused;
        await project;
        expect(ran).toBe(true);
        await everythingKept();

        // The stalled request answers after all: nothing goes on from it.
        vi.useRealTimers();
        late.open();
        await turns();
        await everythingKept();
        expect(getApproval).toHaveBeenCalledTimes(
          stalled === 'cancellation' ? 0 : 1
        );

        // A retry the server answers completes the reset.
        const again = await offerNow(f.laptop);
        await forgetEarlierAccountTrust(
          {
            ...f.laptop,
            api: {
              ...f.laptop.api,
              cancelApproval: async () => ({ ok: true }),
              getApproval: async () => {
                throw gone;
              }
            }
          },
          again.offer!
        );
        expect(await f.laptop.store.loadDevice(USER)).toBeNull();
        expect(await mls.loadStateKey(USER)).toBeNull();
        expect(await invitationStore().emails(USER)).toEqual([]);
        expect(markers.load(USER)).toBeNull();
      } finally {
        vi.useRealTimers();
        late.open();
        opened.mockRestore();
        await invitationStore().forgetEmails(USER);
      }
    }
  );

  // Re-check finding 5: the open request's id survives a failed cancel.
  it('keeps the approval request and everything else when its cancellation fails', async () => {
    const f = await preFloorFork();
    const device = (await f.laptop.store.loadDevice(USER))!;
    await f.laptop.store.saveDevice({
      ...device,
      approval: { id: 'apr_pending', nonce: null }
    });
    const { offer } = await offerNow(f.laptop);
    const marker = markers.load(USER);
    const offline: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        cancelApproval: async () => {
          throw new TypeError('Failed to fetch');
        }
      }
    };
    await expect(forgetEarlierAccountTrust(offline, offer!)).rejects.toThrow(
      'Failed to fetch'
    );
    expect((await f.laptop.store.loadDevice(USER))?.approval?.id).toBe(
      'apr_pending'
    );
    expect(markers.load(USER)).toEqual(marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(offer!.pin);
  });
});

/** A fork in which the pin is the pre-floor list's, beside the floor marker. */
async function prePinFork() {
  const f = await preFloorFork();
  const switchedPin = await f.laptop.store.loadPin(USER);
  expect(await f.laptop.store.forgetPinIfCurrent(USER, switchedPin)).toBe(true);
  await f.laptop.store.savePin(USER, f.preFloorList);
  return { ...f, switchedPin };
}

const turns = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('the user’s reset against concurrent trust writes (#2660 final re-check)', () => {
  // Sub-item 1: a marker whose write failed lives only in this page, so
  // another tab's reset cannot clear it, and its setup replaces the pin
  // and device every tab shares.
  it('offers no reset, and runs none, from a marker only this page holds', async () => {
    const storage = sharedStorage();
    const fullTab = localStoragePqFloorMarkers({
      ...storage,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
    });
    const resetTab = localStoragePqFloorMarkers(storage);
    markers = fullTab;
    setPqFloorMarkersForTesting(fullTab);
    const f = await switched();
    const stale = fullTab.load(USER);
    expect(stale).not.toBeNull();
    expect(resetTab.load(USER)).toBeNull();
    await eraseWith(f, () => workerErasure(f));
    allowKeySession(getKeySessionRevision());

    // In another tab the user resets and sets the account up again.
    setPqFloorMarkersForTesting(resetTab);
    const { offer } = await offerNow(f.laptop);
    await forgetEarlierAccountTrust(f.laptop, offer!);
    const recovery = await generateRecoveryKey();
    ready(
      await setUpEncryption(f.laptop, {
        recoverySecret: recovery.secret,
        label: 'Same browser'
      })
    );
    const pin = await f.laptop.store.loadPin(USER);
    const device = (await f.laptop.store.loadDevice(USER))!;

    // Back in the full tab, its own old marker still refuses the account,
    // and no reset is offered or run from it.
    setPqFloorMarkersForTesting(fullTab);
    lockAccount(USER);
    const now = await offerNow(f.laptop);
    expect(now.state.kind).toBe('fork');
    expect(now.offer).toBeNull();
    await expect(
      forgetEarlierAccountTrust(f.laptop, {
        userId: USER,
        pin,
        marker: stale,
        device: {
          deviceId: device.deviceId,
          signingPublicKey: device.signingPublicKey
        }
      })
    ).rejects.toThrow('Reload');
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    expect(await f.laptop.store.loadDevice(USER)).toEqual(device);
  });

  // Sub-item 2: an ordinary refresh in another tab advances the pin while
  // the reset deletes this device's keys.
  it('never deletes the device and then refuses because a refresh moved the pin, and the refresh does not undo the reset', async () => {
    const f = await prePinFork();
    const { state, offer } = await offerNow(f.laptop);
    expect(state.kind).toBe('fork');
    const marker = markers.load(USER);
    expect(offer).toMatchObject({ marker });
    let refresh: Promise<EncryptionState> | undefined;
    const racing: E2eeContext = {
      ...f.laptop,
      store: {
        ...f.laptop.store,
        deleteDevice: async (userId) => {
          // The server stops replaying, and another tab's refresh verifies
          // the switched list against the pre-floor pin.
          f.srv.replay = null;
          refresh = loadEncryption(f.laptop);
          await turns();
          return f.laptop.store.deleteDevice(userId);
        }
      }
    };
    const reset = await forgetEarlierAccountTrust(racing, offer!);
    expect(reset.kind).toBe('ready');
    expect(await f.laptop.store.loadDevice(USER)).toBeNull();
    // The refresh waited for the reset, and the pin it verified against is
    // gone: it reads as a fork and pins nothing. Only the reset's own read
    // afterwards trusts the server on first sight, as the user chose.
    expect((await refresh!).kind).toBe('fork');
    expect(await f.laptop.store.loadPin(USER)).toEqual(f.switchedPin);
    expect(markers.load(USER)).toEqual(marker);
  });

  // Review finding: a list verified against the trust the user forgot
  // must not put it back once the reset releases its lock.
  it('refuses a list verified before the reset against the pin it forgot', async () => {
    const f = await preFloorFork();
    const { offer } = await offerNow(f.laptop);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const atLock = new Promise<void>((resolve) => (reached = resolve));
    // Another tab verifies the old account's list against the old pin, and
    // reaches its pin write only after the reset.
    f.srv.replay = null;
    const refresh = loadEncryption({
      ...f.laptop,
      store: {
        ...f.laptop.store,
        withTrustLock: async (userId, run) => {
          reached();
          await held;
          return f.laptop.store.withTrustLock(userId, run);
        }
      }
    });
    await atLock;
    f.srv.replay = f.preFloor;
    // The reset completes; its own read afterwards never reaches the server.
    let reads = 0;
    const resetting: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        account: async () => {
          if (++reads > 1) throw new TypeError('Failed to fetch');
          return f.laptop.api.account();
        }
      }
    };
    await expect(forgetEarlierAccountTrust(resetting, offer!)).rejects.toThrow(
      'Failed to fetch'
    );
    expect(await f.laptop.store.loadDevice(USER)).toBeNull();
    expect(await f.laptop.store.loadPin(USER)).toBeNull();
    expect(markers.load(USER)).toBeNull();
    release();
    // Refused (in this one page the reset's lock also ends the read, so the
    // refusal is thrown rather than reported as a fork).
    await expect(refresh).rejects.toHaveProperty(
      'name',
      'DeviceListPinConflict'
    );
    expect(await f.laptop.store.loadPin(USER)).toBeNull();
    expect(markers.load(USER)).toBeNull();
  });

  // Sub-item 2: the offer remembers the device it would delete.
  it('keeps a device set up since the offer was shown', async () => {
    const f = await preFloorFork();
    const { offer } = await offerNow(f.laptop);
    const old = (await f.laptop.store.loadDevice(USER))!;
    const other = await generateSigningKeyPair(true);
    const replaced = {
      ...old,
      deviceId: 'dev_set_up_since',
      signingPublicKey: await exportPublicKey(other.publicKey)
    };
    await f.laptop.store.saveDevice(replaced);
    await expect(forgetEarlierAccountTrust(f.laptop, offer!)).rejects.toThrow(
      'another tab'
    );
    expect(await f.laptop.store.loadDevice(USER)).toEqual(replaced);
    expect(markers.load(USER)).toEqual(offer!.marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(offer!.pin);
  });

  // Sub-item 3: the pin transaction aborts after the marker went.
  it('puts the marker back when the pin transaction fails, and a retry completes', async () => {
    const f = await preFloorFork();
    const { offer } = await offerNow(f.laptop);
    const marker = markers.load(USER);
    const aborting: E2eeContext = {
      ...f.laptop,
      store: {
        ...f.laptop.store,
        forgetPinIfCurrent: async () => {
          throw new DOMException('Transaction aborted', 'AbortError');
        }
      }
    };
    await expect(forgetEarlierAccountTrust(aborting, offer!)).rejects.toThrow(
      'Transaction aborted'
    );
    expect(markers.load(USER)).toEqual(marker);
    expect(await f.laptop.store.loadPin(USER)).toEqual(offer!.pin);
    const again = await offerNow(f.laptop);
    expect(again.state.kind).toBe('fork');
    expect(again.offer).toMatchObject({ marker, device: null });
    expect((await forgetEarlierAccountTrust(f.laptop, again.offer!)).kind).toBe(
      'ready'
    );
    expect(markers.load(USER)).toBeNull();
  });
});

describe('a co-member reading a switched account', () => {
  const BOB = 'user_bob';

  /** BOB, who shares a project with USER, inspecting USER as a co-member. */
  function coMember(f: Fixture) {
    f.srv.db
      .prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`)
      .run(BOB, 'bob@example.com', '2026-10-20T00:00:00.000Z');
    f.srv.db
      .prepare(
        `INSERT INTO projects (id, user_id, name, document_json, updated_at)
         VALUES ('proj_shared', ?, 'Shared', '{}', '2026-10-28')`
      )
      .run(USER);
    f.srv.db
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES ('proj_shared', ?, 'editor', ?, 1, 1)`
      )
      .run(BOB, USER);
    const DB = d1Database(f.srv.db);
    const env = { DB, AUTH_MODE: 'development', ENVIRONMENT: 'development' };
    let answer = (response: Response) => Promise.resolve(response);
    const fetcher = async (path: string, init?: RequestInit) =>
      answer(
        await handleE2eeRequest(
          new Request(`https://zcad.test${path}`, init),
          env,
          { userId: BOB },
          true,
          false,
          undefined,
          false,
          false,
          false,
          false,
          false,
          true
        )
      );
    const ctx: ContactsContext = {
      keys: { userId: BOB } as E2eeContext,
      api: createContactsApi(fetcher),
      pins: memoryContactPins()
    };
    const book: ContactsBook = {
      userId: BOB,
      generation: null,
      list: null,
      listConfirmed: false,
      people: [],
      contacts: []
    };
    return {
      ctx,
      book,
      inspect: () => inspectContact(ctx, book, USER),
      rewrite: (change: (body: Record<string, unknown>) => void) => {
        answer = async (response) => {
          const body = (await response.json()) as Record<string, unknown>;
          change(body);
          return Response.json(body, { status: response.status });
        };
      }
    };
  }

  it('verifies the switched list hybrid, from the pin it saw before the floor', async () => {
    const f = await fixture();
    const bob = coMember(f);
    const before = await bob.inspect();
    expect(before.status).toBe('seen');
    const { floorSequence } = await commit(f);
    const after = await bob.inspect();
    expect(after.status).toBe('seen');
    expect(after.keyChanged).toBe(false);
    expect(after.list && isSwitchedList(after.list)).toBe(true);
    expect(after.list!.pin.sequence).toBe(floorSequence);
    expect(await bob.ctx.pins.readContact(BOB, USER)).toMatchObject({
      sequence: floorSequence
    });
  });

  it('keeps a seen identity’s floor across an identity change, refusing its pre-floor list', async () => {
    const f = await fixture();
    const bob = coMember(f);
    // The server's answer before the switch: USER's classical list.
    let preFloor: unknown = null;
    bob.rewrite((body) => {
      preFloor = structuredClone(body.identity);
    });
    await bob.inspect();
    bob.rewrite(() => undefined);
    await commit(f);
    expect((await bob.inspect()).list && true).toBe(true);
    // Another classical identity for USER (a reset, or the server's
    // substitute): flagged, and it replaces the seen pin.
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    const other = await fixture();
    setPqFloorMarkersForTesting(markers);
    const otherCurrent = (await other.srv.real.account()).current!;
    bob.rewrite((body) => {
      body.identity = {
        generation: otherCurrent.generation,
        identityKey: otherCurrent.identityKey,
        entries: otherCurrent.entries
      };
    });
    expect(await bob.inspect()).toMatchObject({
      status: 'seen',
      keyChanged: true
    });
    // The original identity's list from before its floor, replayed.
    bob.rewrite((body) => {
      body.identity = structuredClone(preFloor);
    });
    await expect(bob.inspect()).rejects.toMatchObject({ code: 'fork' });
  });

  it('records the floor a historical read verified, refusing the pre-floor list after it', async () => {
    const f = await fixture();
    const bob = coMember(f);
    // The server's answer from before the switch, read without pinning it.
    const preFloor = (await bob.ctx.api.deviceList(USER)).identity;
    const { floorSequence } = await commit(f);
    const list = await inspectContactReadOnly(bob.ctx, USER);
    expect(list && isSwitchedList(list)).toBe(true);
    expect(await bob.ctx.pins.readContact(BOB, USER)).toMatchObject({
      sequence: floorSequence,
      pqFloors: [expect.objectContaining({ floorSequence })]
    });
    bob.rewrite((body) => {
      body.identity = structuredClone(preFloor);
    });
    await expect(inspectContactReadOnly(bob.ctx, USER)).rejects.toMatchObject({
      code: 'fork'
    });
  });

  it('refuses a switched list served without the identity’s ML-DSA key', async () => {
    const f = await fixture();
    const bob = coMember(f);
    await commit(f);
    bob.rewrite((body) => {
      (body.identity as { pqKeys?: unknown }).pqKeys = [];
    });
    await expect(bob.inspect()).rejects.toMatchObject({ code: 'invalid' });
    expect(await bob.ctx.pins.readContact(BOB, USER)).toBeNull();
  });
});

type Preference = {
  record: string;
  recordMac: string;
  encryptNewProjects: boolean;
  sequence: number;
  updatedAt: string;
};

/**
 * The preference route: keeps the last record, refuses a lower one, and,
 * as the Worker does (#2667 question 4), one not signed for exactly that
 * record by the laptop: version 1 before the floor, hybrid with the
 * laptop's ML-DSA key after it (`ctx`'s stored keys when it has a store,
 * the fixture's announced ones otherwise).
 */
function preferenceServer(f: Fixture, ctx: E2eeContext = f.laptop) {
  let preference: Preference | null = null;
  const verify = async (body: {
    record: string;
    recordMac: string;
    recordSignature?: { statement: string; signature: string };
  }) => {
    if (!body.recordSignature) throw new Error('unsigned preference write');
    const signed = {
      statement: fromBase64Url(body.recordSignature.statement),
      signature: fromBase64Url(body.recordSignature.signature)
    };
    const device = (await ctx.store.loadDevice(USER))!;
    const write = isPqSwitchedAccount(USER)
      ? await verifyHybridAccountRecordWrite(
          signed,
          device.signingPublicKey,
          ctx.pqKeys
            ? (await ctx.pqKeys.loadKeys(USER))!.mlDsaPublicKey
            : f.laptopPq!.mlDsa.publicKey
        )
      : await verifyAccountRecordWrite(signed, device.signingPublicKey);
    const content = await accountRecordContentHash(
      fromBase64Url(body.record),
      fromBase64Url(body.recordMac)
    );
    if (
      write.userId !== USER ||
      write.record !== 'project-preferences' ||
      toHex(write.contentHash) !== toHex(content)
    ) {
      throw new Error('signed for another write');
    }
  };
  const api = {
    load: async () => ({ preference }),
    save: async (body: {
      record: string;
      recordMac: string;
      recordSignature?: { statement: string; signature: string };
    }) => {
      await verify(body);
      const decoded = decodeProjectPreferences(fromBase64Url(body.record));
      if (preference && decoded.sequence <= preference.sequence)
        throw new Error('sequence not above the stored one');
      preference = {
        ...body,
        encryptNewProjects: decoded.encryptNewProjects,
        sequence: decoded.sequence,
        updatedAt: '2026-12-03T00:00:00.000Z'
      };
      return { preference };
    }
  } as unknown as ProjectPreferenceApi;
  return { api, stored: () => preference };
}

/**
 * The laptop's signature over a preference write: version 1 before the
 * floor, hybrid with its announced ML-DSA key after it, as
 * `accountRecordSigning.ts` signs.
 */
function laptopSigner(f: Fixture): AccountRecordWriteSigner {
  return async (write) => {
    const device = (await f.laptop.store.loadDevice(USER))!;
    const value = {
      userId: write.userId,
      record: write.record,
      expectedRevision: write.expectedRevision,
      contentHash: await accountRecordContentHash(write.content, write.mac),
      signerKeyHash: await publicKeyHash(device.signingPublicKey),
      accountKeyCommitment: write.accountKeyCommitment
    };
    const signed = isPqSwitchedAccount(USER)
      ? await signHybridAccountRecordWrite(
          {
            ecdsaPrivateKey: device.signing.privateKey,
            mlDsaSeed: f.laptopPq!.mlDsa.seed.slice()
          },
          value
        )
      : await signAccountRecordWrite(device.signing.privateKey, value);
    return {
      statement: toBase64Url(signed.statement),
      signature: toBase64Url(signed.signature)
    };
  };
}

/** The opt-in as this browser saves it, under the current account key. */
async function choose(
  f: Fixture,
  srv: ReturnType<typeof preferenceServer>,
  encryptNewProjects: boolean
) {
  const { saveProjectPreference } =
    await import('../apps/web/src/lib/e2ee/projectPreferences');
  return saveProjectPreference(
    {
      userId: USER,
      accountKey: unlockedAccount(USER)!.accountKey,
      api: srv.api,
      pins: memoryPreferencePins(),
      signWrite: laptopSigner(f)
    },
    encryptNewProjects,
    0
  );
}

describe('a key session that ends while unlocking', () => {
  /** The laptop's Seal 2 recipient: its ECDH unlock key and announced ML-KEM key. */
  function laptopRecipient(f: Fixture): E2eeContext['pqDeviceRecipient'] {
    return async () => ({
      ecdhPrivateKey: f.device.unlock.privateKey,
      ecdhPublicKey: f.device.unlockPublicKey,
      mlKemSeed: f.laptopPq!.mlKem.seed.slice(),
      mlKemPublicKey: f.laptopPq!.mlKem.publicKey
    });
  }

  it('reopens K₂ on reload with the device’s post-quantum keys (the recipient these tests use)', async () => {
    const f = await switched();
    lockAccount(USER);
    const account = ready(
      await loadEncryption({
        ...f.laptop,
        pqDeviceRecipient: laptopRecipient(f)
      })
    );
    expect(account.unlocked).toBe(true);
    expect(unlockedAccount(USER)?.commitment).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
  });

  it('caches no K₂ while a sign-out is under way, whatever revision the reload captured', async () => {
    const f = await switched();
    lockAccount(USER);
    // Sign-out starts; a reload (the preference refresh, say) then captures
    // the revision already blocked and compares only that.
    beginKeySessionTeardown();
    const revision = getKeySessionRevision();
    await loadEncryption({
      ...f.laptop,
      pqDeviceRecipient: laptopRecipient(f),
      isCurrent: () => getKeySessionRevision() === revision
    }).catch(() => null);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('holds no K₁ while a sign-out is under way', () => {
    beginKeySessionTeardown();
    const key = new Uint8Array(32).fill(7);
    expect(() =>
      holdHistoricalKey(
        { userId: USER, generation: 1, keySequence: 1, targetId: OLD },
        key
      )
    ).toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(heldHistoricalKey(USER)).toBeUndefined();
    expect(key.every((byte) => byte === 0)).toBe(true);
  });

  it('keeps no K₂ when the account locks while the preference is resealed', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const ctx: E2eeContext = {
      ...f.laptop,
      pqDeviceRecipient: laptopRecipient(f)
    };
    const api: ProjectPreferenceApi = {
      ...prefs.api,
      load: async () => {
        // Locked (or signed out here) after the floor landed.
        lockAccount(USER);
        return prefs.api.load();
      }
    };
    await expect(
      commit(f, {
        ctx,
        preferences: {
          api,
          pins: memoryPreferencePins(),
          signWrite: laptopSigner(f)
        }
      })
    ).rejects.toMatchObject(LOCKED_AFTER_FLOOR);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('sends no resealed preference after a lock during its read (#2619 final 2a)', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const ctx: E2eeContext = {
      ...f.laptop,
      pqDeviceRecipient: laptopRecipient(f)
    };
    let saves = 0;
    const api: ProjectPreferenceApi = {
      ...prefs.api,
      load: async () => {
        // The read is pending as the account locks; it then answers.
        const answer = await prefs.api.load();
        lockAccount(USER);
        return answer;
      },
      save: async (input) => {
        saves++;
        return prefs.api.save(input);
      }
    };
    await expect(
      commit(f, {
        ctx,
        preferences: {
          api,
          pins: memoryPreferencePins(),
          signWrite: laptopSigner(f)
        }
      })
    ).rejects.toMatchObject(LOCKED_AFTER_FLOOR);
    expect(saves).toBe(0);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('keeps no K₂ when the account locks during a credential migration', async () => {
    const f = await switched();
    lockAccount(USER);
    const ctx: E2eeContext = {
      ...f.laptop,
      pqDeviceRecipient: laptopRecipient(f),
      api: {
        ...f.laptop.api,
        appendDeviceList: async (input) => {
          const response = await f.laptop.api.appendDeviceList(input);
          confirmKeySessionEnded();
          allowKeySession(getKeySessionRevision());
          return response;
        }
      }
    };
    await expect(
      migratePqCredential({
        ctx,
        account: f.account,
        migrated: f.recoveryCredential(),
        credential: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        }
      })
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('leaves a newer view’s K₂ in place when its own view closed after the floor', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const scope = {};
    let newer: ReturnType<typeof unlockedAccount> = undefined;
    const api: ProjectPreferenceApi = {
      ...prefs.api,
      load: async () => {
        // The view that started the switch closes during the reseal; a new
        // view loads and caches K₂ before the old commit resumes.
        if (!newer) {
          invalidateAccountKeyReads(USER, scope);
          const k2 = unlockedAccount(USER)!;
          newer = { ...k2, accountKey: k2.accountKey.slice() };
          rememberUnlockedAccount(USER, newer);
        }
        return prefs.api.load();
      }
    };
    await expect(
      commit(f, {
        ctx: { ...f.laptop, readScope: scope },
        preferences: {
          api,
          pins: memoryPreferencePins(),
          signWrite: laptopSigner(f)
        }
      })
    ).rejects.toMatchObject(LOCKED_AFTER_FLOOR);
    expect(unlockedAccount(USER)).toBe(newer);
  });

  it('leaves a newer view’s K₂ in place when the floor answer comes back stale', async () => {
    const f = await fixture();
    let newer: ReturnType<typeof unlockedAccount> = undefined;
    const store = f.laptop.store;
    const ctx: E2eeContext = {
      ...f.laptop,
      store: {
        ...store,
        // The append's answer arrives late: a newer view already pinned a
        // later head and unlocked K₂, so this pin is refused as stale.
        savePin: async (userId, list) => {
          newer = {
            generation: 1,
            commitment: toHex(list.head.accountKeyCommitment),
            accountKey: new Uint8Array(32).fill(7),
            encryptionPrivateKey: unlockedAccount(USER)!.encryptionPrivateKey
          };
          rememberUnlockedAccount(USER, newer);
          throw new Error('A newer pin is stored.');
        }
      }
    };
    // Stored on the Worker: the page reads the account back.
    const error = await commit(f, { ctx }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PqSwitchUnansweredError);
    expect(error).toMatchObject({ stored: true });
    expect((error as PqSwitchUnansweredError).cause).toHaveProperty(
      'message',
      'A newer pin is stored.'
    );
    expect(unlockedAccount(USER)).toBe(newer);
  });

  it('keeps no K₂ when the settings view closes during the commit', async () => {
    const f = await fixture();
    const scope = {};
    const ctx: E2eeContext = {
      ...f.laptop,
      readScope: scope,
      api: {
        ...f.laptop.api,
        appendDeviceList: async (input) => {
          const response = await f.laptop.api.appendDeviceList(input);
          invalidateAccountKeyReads(USER, scope);
          return response;
        }
      }
    };
    await expect(commit(f, { ctx })).rejects.toMatchObject(LOCKED_AFTER_FLOOR);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('holds no K₁ when the settings view closes during a historical unlock', async () => {
    const f = await switched();
    const scope = {};
    const work = openHistoricalAccount(
      { ...f.laptop, readScope: scope },
      f.account,
      {
        kind: 'passkey',
        targetId: OLD,
        secret: passkeySecret(OLD)
      }
    );
    invalidateAccountKeyReads(USER, scope);
    await expect(work).rejects.toHaveProperty('name', 'AbortError');
    expect(heldHistoricalKey(USER)).toBeUndefined();
  });

  it('drops a K₁ this tab cached before another tab’s switch on the next reload', async () => {
    const f = await fixture();
    const k1 = unlockedAccount(USER)!;
    const stale = { ...k1, accountKey: k1.accountKey.slice() };
    await commit(f);
    // This tab never saw the commit: it still caches K₁.
    rememberUnlockedAccount(USER, stale);
    const account = ready(await loadEncryption({ ...f.laptop }));
    expect(unlockedAccount(USER)?.commitment ?? null).not.toBe(
      stale.commitment
    );
    expect(isSwitchedList(account.list)).toBe(true);
  });

  it('keeps no K₂ when the session ends during the commit, though the floor lands', async () => {
    const f = await fixture();
    const ctx: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        appendDeviceList: async (input) => {
          const response = await f.laptop.api.appendDeviceList(input);
          // Signed out in another tab while the append was in flight; a
          // later sign-in must not revive this page's commit.
          confirmKeySessionEnded();
          allowKeySession(getKeySessionRevision());
          return response;
        }
      }
    };
    await expect(commit(f, { ctx })).rejects.toMatchObject(LOCKED_AFTER_FLOOR);
    expect(unlockedAccount(USER)).toBeUndefined();
    // The floor is on the Worker; the next unlock adopts it.
    expect(f.srv.appends).toHaveLength(1);
  });

  it('holds no K₁ when the session ends during a historical unlock', async () => {
    const f = await switched();
    const work = openHistoricalAccount(f.laptop, f.account, {
      kind: 'passkey',
      targetId: OLD,
      secret: passkeySecret(OLD)
    });
    confirmKeySessionEnded();
    allowKeySession(getKeySessionRevision());
    await expect(work).rejects.toHaveProperty('name', 'AbortError');
    expect(heldHistoricalKey(USER)).toBeUndefined();
  });
});

describe('an interrupted switch', () => {
  const v4Entries = async (srv: PqServer) =>
    (await srv.real.account()).current!.entries.filter((row) =>
      isVersion4(row.entry)
    ).length;

  it('loses the network before the append: nothing is written, and a retry completes it', async () => {
    const f = await fixture();
    f.srv.failAppends.push(new TypeError('Failed to fetch'));
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
    expect(await v4Entries(f.srv)).toBe(0);
    expect(markers.load(USER)).toBeNull();
    // Resumed with the same preparation: the head has not moved.
    const resumed = await commit(f);
    expect(isSwitchedList(ready(resumed.state).list)).toBe(true);
    expect(await v4Entries(f.srv)).toBe(1);
  });

  it('loses the answer after the Worker stored the floor (a killed browser): a reload adopts it', async () => {
    const f = await fixture();
    f.srv.dropResponses = 1;
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
    expect(await v4Entries(f.srv)).toBe(1);
    // The page that died never kept the marker; the reload (same device
    // store, so the pre-floor pin) verifies the floor and keeps it.
    expect(markers.load(USER)).toBeNull();
    const restarted: E2eeContext = { ...f.laptop };
    const account = ready(await loadEncryption(restarted));
    expect(isSwitchedList(account.list)).toBe(true);
    expect(markers.load(USER)).not.toBeNull();
    // Nothing to resume: the switch is done, and is not run twice.
    await expect(
      commit({ ...f, account, laptop: restarted })
    ).rejects.toMatchObject({ code: 'already-switched' });
    // The recovery key the switch migrated opens K₂ by Seal 2.
    const opened = await openTargetIdentityPq(
      restarted,
      account,
      account.list.unlockTargets.find((t) => t.kind === 'recovery-key')!,
      f.recovery.secret
    );
    expect(toHex(await accountKeyCommitment(opened.accountKey))).toBe(
      toHex(account.list.head.accountKeyCommitment)
    );
  });

  it('reads back a floor stored behind a lost answer on the same page, and adopts it', async () => {
    const f = await fixture();
    f.srv.dropResponses = 1;
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
    expect(markers.load(USER)).toBeNull();
    // What Settings runs after a commit with no answer.
    const state = await readBackPqSwitch(f.laptop, f.account);
    expect(isSwitchedList(state.account.list)).toBe(true);
    expect(markers.load(USER)).not.toBeNull();
  });

  it('reads back no floor, with the slot the lost append needs still open', async () => {
    const f = await fixture();
    f.srv.failAppends.push(new TypeError('Failed to fetch'));
    const slots: PqFloorSlot[] = [];
    await expect(
      commit(f, { onAppend: (slot) => slots.push(slot) })
    ).rejects.toMatchObject({ name: 'PqSwitchUnanswered', stored: false });
    expect(slots).toEqual([
      {
        generation: f.account.generation,
        sequence: f.account.list.head.sequence + 1
      }
    ]);
    const state = await readBackPqSwitch(f.laptop, f.account);
    expect(isSwitchedList(state.account.list)).toBe(false);
    // The head is still the one it extends: it may yet be stored, so this
    // read-back settles nothing.
    expect(state.account.generation).toBe(slots[0]!.generation);
    expect(state.account.list.head.sequence).toBe(slots[0]!.sequence - 1);
    expect(markers.load(USER)).toBeNull();
  });

  it('closes a lost append’s slot once another append moves the head', async () => {
    const f = await fixture();
    f.srv.failAppends.push(new TypeError('Failed to fetch'));
    const slots: PqFloorSlot[] = [];
    await expect(
      commit(f, { onAppend: (slot) => slots.push(slot) })
    ).rejects.toMatchObject({ name: 'PqSwitchUnanswered' });
    // Another browser certifies a passkey: the Worker's fence now refuses
    // any copy of the lost append, which extends the old head.
    const racer: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      passkeys: fakePasskeys()
    };
    (racer.passkeys as ReturnType<typeof fakePasskeys>).use('pk_racer');
    await addPasskey(
      racer,
      ready(await loadEncryption(racer)),
      f.recovery.secret
    );
    const state = await readBackPqSwitch(f.laptop, f.account);
    expect(isSwitchedList(state.account.list)).toBe(false);
    expect(state.account.list.head.sequence).toBe(slots[0]!.sequence);
    expect(
      await f.srv.real
        .appendDeviceList(f.srv.appends[0]!)
        .catch((caught: unknown) => caught)
    ).toMatchObject({ status: 409, code: 'E2EE_DEVICE_LIST_CONFLICT' });
  });

  it('rejects the read-back when the account cannot be read, so the outcome stays unknown', async () => {
    const f = await fixture();
    f.srv.dropResponses = 1;
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
    const offline: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        account: async () => {
          throw new TypeError('Failed to fetch');
        }
      }
    };
    await expect(readBackPqSwitch(offline, f.account)).rejects.toThrow(
      'Failed to fetch'
    );
  });

  /** An append whose transport runs the send check, as `desktopFetch` does. */
  const transport =
    (then: () => never, dispatch = true) =>
    (input: E2eeAppendDeviceListRequest) => {
      void input;
      const init = attachSendCheck({});
      return (async () => {
        await Promise.resolve();
        if (dispatch) runSendCheck(init);
        return then();
      })();
    };
  const aborted = () => {
    throw new DOMException('The operation was aborted.', 'AbortError');
  };

  it('counts an abort after the request left as unanswered (Offline mode)', async () => {
    const f = await fixture();
    const ctx: E2eeContext = {
      ...f.laptop,
      api: { ...f.laptop.api, appendDeviceList: transport(aborted) }
    };
    await expect(commit(f, { ctx })).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false,
      cause: { name: 'AbortError' }
    });
  });

  it('keeps an abort before the request left as a refusal', async () => {
    const f = await fixture();
    const ctx: E2eeContext = {
      ...f.laptop,
      api: { ...f.laptop.api, appendDeviceList: transport(aborted, false) }
    };
    await expect(commit(f, { ctx })).rejects.toHaveProperty(
      'name',
      'AbortError'
    );
  });

  it('keeps a lock before the request left as a refusal', async () => {
    const f = await fixture();
    const ctx: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        appendDeviceList: (input) => {
          lockAccount(USER);
          return transport(() => {
            throw new Error('not sent');
          })(input);
        }
      }
    };
    const error = await commit(f, { ctx }).catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(PqSwitchUnansweredError);
    expect(f.srv.appends).toHaveLength(0);
  });

  it('settles an unanswered switch that landed when the retry is refused', async () => {
    const f = await fixture();
    f.srv.dropResponses = 1;
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
    // Try again from the same, now stale, view: refused (here before its
    // append; the Worker's head fence refuses any that is sent), and no
    // second floor lands…
    const retry = await commit(f).catch((caught: unknown) => caught);
    expect(retry).toBeInstanceOf(Error);
    expect(retry).not.toBeInstanceOf(PqSwitchUnansweredError);
    expect(await v4Entries(f.srv)).toBe(1);
    // …and the read-back that follows verifies the first one.
    const state = await readBackPqSwitch(f.laptop, f.account);
    expect(isSwitchedList(state.account.list)).toBe(true);
  });

  it('treats a native transport rejecting with a string as unanswered (the macOS host)', async () => {
    const f = await fixture();
    f.srv.failAppends.push('error sending request: connection closed' as never);
    const error = await commit(f).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PqSwitchUnansweredError);
    expect(error).toMatchObject({ stored: false });
  });

  it('reports a device-side failure after the Worker stored the floor as stored, and the read-back adopts it', async () => {
    const f = await fixture();
    const savePin = f.laptop.store.savePin.bind(f.laptop.store);
    let failed = false;
    f.laptop.store.savePin = async (userId, list, options) => {
      if (!failed && isSwitchedList(list)) {
        failed = true;
        throw new Error('QuotaExceededError');
      }
      return savePin(userId, list, options);
    };
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: true
    });
    f.laptop.store.savePin = savePin;
    const state = await readBackPqSwitch(f.laptop, f.account);
    expect(isSwitchedList(state.account.list)).toBe(true);
  });

  it('keeps a Worker refusal as it is: only an unanswered append is read back', async () => {
    const f = await fixture();
    f.srv.failAppends.push(
      new E2eeApiError(403, 'Forbidden', 'E2EE_FORBIDDEN')
    );
    await expect(commit(f)).rejects.toBeInstanceOf(E2eeApiError);
    f.srv.failAppends.push(new E2eeApiError(503, 'Unavailable'));
    await expect(commit(f)).rejects.toMatchObject({
      name: 'PqSwitchUnanswered',
      stored: false
    });
  });

  it('loses to a device that appends during the commit: nothing lands, and the preparation is stale', async () => {
    const f = await fixture();
    // Another browser certifies a passkey between staging and the append.
    const racer: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      passkeys: fakePasskeys()
    };
    (racer.passkeys as ReturnType<typeof fakePasskeys>).use('pk_racer');
    const entries = (await f.srv.real.account()).current!.entries.length;
    const raced = await commit(f, {
      recoveryTest: async () => {
        await addPasskey(
          racer,
          ready(await loadEncryption(racer)),
          f.recovery.secret
        );
        return f.recoveryCredential();
      }
    }).catch((error: unknown) => error);
    // The Worker refuses the floor: it does not extend the head any more.
    expect(raced).toBeInstanceOf(E2eeApiError);
    expect(raced).toMatchObject({ status: 409 });
    // The racer's entry landed; the floor, built on the old head, did not.
    const after = (await f.srv.real.account()).current!;
    expect(after.entries.length).toBe(entries + 1);
    expect(after.wraps.some((w) => w.targetId === 'pk_racer')).toBe(true);
    expect(await v4Entries(f.srv)).toBe(0);
    expect(markers.load(USER)).toBeNull();
    // The reloaded account no longer matches the preparation.
    const account = ready(await loadEncryption(f.laptop));
    await expect(commit({ ...f, account })).rejects.toMatchObject({
      code: 'stale-preparation'
    });
  });
});

describe('project history across the switch', () => {
  const PROJECT = 'proj_mixed';

  async function version(
    device: StoredDevice,
    projectKey: Uint8Array,
    documentVersion: number,
    keyEpoch: number,
    previous: Uint8Array | null
  ) {
    const key = EnvelopeKey.generate();
    const envelope = await encryptProjectEnvelope(
      key,
      {
        kind: 'document',
        projectId: PROJECT,
        documentVersion,
        previousVersionHash: previous,
        epochBindingHash: new Uint8Array(32).fill(keyEpoch + 1),
        schemaVersion: 1,
        keyEpoch
      },
      new TextEncoder().encode(`version ${documentVersion}`)
    );
    const hash = await versionHash(envelope);
    const wrappedVersionKey = await wrapKey(projectKey, key.bytes, {
      purpose: 'version-key',
      projectId: PROJECT,
      keyEpoch,
      kind: 'document',
      versionId: toHex(hash)
    });
    const signature = await signProjectEnvelope(
      device.signing.privateKey,
      envelope,
      NOW + documentVersion
    );
    return {
      envelope,
      hash,
      wrappedVersionKey,
      record: await versionLogRecord(envelope, signature)
    };
  }

  it('keeps version 1 project records after the switch, verifies the mixed log as one chain, and lets K₁ read a version saved after it', async () => {
    const f = await fixture();
    const epoch1 = new Uint8Array(32).fill(0x31);
    const k1 = unlockedAccount(USER)!.accountKey.slice();
    const k1Id = {
      generation: f.account.generation,
      keySequence: accountKeySequences(f.account.list).at(-1)!
    };
    // Epoch 1's key wrapped under K₁ before the switch (as catch-up did).
    const epoch1Wrap = {
      keyEpoch: 1,
      accountKeyGeneration: k1Id.generation,
      accountKeySequence: k1Id.keySequence,
      wrapped: toBase64Url(
        await wrapKey(k1, epoch1, {
          purpose: 'project-key',
          userId: USER,
          projectId: PROJECT,
          keyEpoch: 1
        })
      )
    };
    const before = await version(f.device, epoch1, 1, 1, null);
    const account = ready((await commit(f)).state);
    // The same device, after the floor, in the same epoch (no Commit since).
    const after = await version(f.device, epoch1, 2, 1, before.hash);
    // Stage (b) leaves project records version 1: u8 1 | signedAt | r || s.
    expect(before.record.signature[0]).toBe(1);
    expect(after.record.signature[0]).toBe(1);
    // One chain, and each authored by a device the switched list certifies.
    const log = await verifyVersionLog([before.record, after.record], {
      projectId: PROJECT,
      resolveSigningKey: () => f.device.signingPublicKey
    });
    expect(log.head.header.documentVersion).toBe(2);
    for (const record of [before.record, after.record]) {
      const author = await verifyAuthoredLogRecord(record, {
        deviceLists: [account.list]
      });
      expect(author.deviceId).toBe(f.device.deviceId);
    }
    // The historical unlock reaches epoch 1, so it reads the version saved
    // after the switch too.
    const historical = await openHistoricalAccount(f.laptop, account, {
      kind: 'passkey',
      targetId: OLD,
      secret: passkeySecret(OLD)
    });
    const reach = await historicalProjectKeys(f.laptop, historical, PROJECT, {
      projectKeyWraps: async () => [epoch1Wrap],
      archivedKeys: async () => null
    });
    expect(reach.epochs).toEqual([1]);
    const versionKey = await unwrapKey(
      reach.keys.get(1)!,
      after.wrappedVersionKey,
      {
        purpose: 'version-key',
        projectId: PROJECT,
        keyEpoch: 1,
        kind: 'document',
        versionId: toHex(after.hash)
      }
    );
    const opened = await decryptProjectEnvelope(versionKey, after.envelope);
    expect(new TextDecoder().decode(opened.plaintext)).toBe('version 2');
  });
});

describe('downgrade replay on the recovery path', () => {
  it('refuses the pre-floor Seal 1 recovery records replayed beside the switched list', async () => {
    const f = await fixture();
    const preFloor = await f.srv.real.account();
    const oldRecovery = recoveryTargetId(f.account);
    const switchedAccount = ready((await commit(f)).state);
    const newRecovery = recoveryTargetId(switchedAccount);
    // The server keeps the switched list but serves the recovery key's
    // pre-floor records in place of its Seal 2 ones.
    f.srv.rewrite = (response) => {
      const copy = structuredClone(response);
      copy.current!.wraps = copy.current!.wraps.map((w) => {
        const old = wrapOf(preFloor, w.purpose, oldRecovery);
        return w.targetId === newRecovery &&
          (w.purpose === 'account-key' || w.purpose === 'identity-key') &&
          old
          ? { ...w, wrapped: old.wrapped }
          : w;
      });
      return copy;
    };
    const entries = (await f.srv.real.account()).current!.entries.length;
    // A fresh browser with the marker, recovering with the recovery key.
    const fresh: E2eeContext = { ...f.laptop, store: memoryDeviceStore() };
    const account = ready(await loadEncryption(fresh));
    await expect(
      enrollWithRecoveryKey(fresh, account, f.recovery.secret, 'Phone')
    ).rejects.toMatchObject({ code: 'downgrade' });
    expect((await f.srv.real.account()).current!.entries.length).toBe(entries);
    // And the whole pre-floor record replayed is a fork, not a recovery.
    f.srv.rewrite = null;
    f.srv.replay = preFloor;
    expect((await loadEncryption(fresh)).kind).toBe('fork');
  });
});

describe('the "Encrypt new projects" record across key rotations', () => {
  /** A fresh browser's load (no pin), through the real account-key history. */
  const freshLoad = (f: Fixture, srv: ReturnType<typeof preferenceServer>) =>
    loadProjectPreference({
      userId: USER,
      accountKey: unlockedAccount(USER)!.accountKey,
      api: srv.api,
      pins: memoryPreferencePins(),
      signWrite: laptopSigner(f),
      olderAccountKeys: () => olderAccountKeys(USER, f.laptop),
      // After the floor a reseal names the current key (#2618).
      accountKeyId: () =>
        currentAccountKeyId(USER, unlockedAccount(USER)!.accountKey, f.laptop)
    });

  it('signs the carry-over with this device’s stored keys through the switch’s own context (#2667 question 4)', async () => {
    // No injected signer: the production one, loading the laptop's
    // certified ML-DSA key from the switch context's own key store.
    const f = await fixture({ announce: false });
    const laptop: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    expect(
      await ensurePqDeviceKeys(laptop, f.account, { switched: false })
    ).toMatchObject({ kind: 'announced' });
    const prefs = preferenceServer(f, laptop);
    await choose(f, prefs, false);
    const committed = await commit(f, {
      ctx: laptop,
      preferences: { api: prefs.api, pins: memoryPreferencePins() }
    });
    // Stored only because the route verified the hybrid signature against
    // the laptop's stored ML-DSA key.
    expect(
      decodeProjectPreferences(fromBase64Url(prefs.stored()!.record))
    ).toMatchObject({
      encryptNewProjects: false,
      sequence: 2,
      accountKey: {
        generation: f.account.generation,
        keySequence: committed.floorSequence
      }
    });
  });

  it('is MAC’d again under K₂ by the switch itself, "off" included', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const committed = await commit(f, {
      preferences: {
        api: prefs.api,
        pins: memoryPreferencePins(),
        signWrite: laptopSigner(f)
      }
    });
    // Version 2, naming K₂: the floor entry introduces it (#2618).
    expect(
      decodeProjectPreferences(fromBase64Url(prefs.stored()!.record))
    ).toMatchObject({
      encryptNewProjects: false,
      accountKey: {
        generation: f.account.generation,
        keySequence: committed.floorSequence
      }
    });
    // K₂ alone verifies it: no older key is needed.
    expect(
      await loadProjectPreference({
        userId: USER,
        accountKey: unlockedAccount(USER)!.accountKey,
        api: prefs.api,
        pins: memoryPreferencePins(),
        signWrite: laptopSigner(f)
      })
    ).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 2
    });
  });

  it('names K₂, which MACs it, when the reload after the floor already shows a later key (#2622)', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const floorSequence = f.account.list.head.sequence + 1;
    // Once the floor append has committed, the list the switch reloads
    // already shows a later rotation to K₃.
    const ctx: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        appendDeviceList: async (input) => {
          const response = await f.laptop.api.appendDeviceList(input);
          laterRotation.armed = true;
          return response;
        }
      }
    };
    // The page then holds a list this test made up: what follows the
    // reseal may refuse it, which is not what this test is about.
    await commit(f, {
      ctx,
      preferences: {
        api: prefs.api,
        pins: memoryPreferencePins(),
        signWrite: laptopSigner(f)
      }
    }).catch(() => undefined);
    expect(laterRotation.armed).toBe(false);
    expect(
      decodeProjectPreferences(fromBase64Url(prefs.stored()!.record))
    ).toMatchObject({
      encryptNewProjects: false,
      accountKey: {
        generation: f.account.generation,
        keySequence: floorSequence
      }
    });
  });

  it('after the floor, fails safe on a K₁-only "off": encrypted by default, not pinned', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    // The carry-over at the switch never happened (a lost answer, say).
    await commit(f, { preferences: null });
    const state = await freshLoad(f, prefs);
    expect(state).toMatchObject({
      kind: 'refused',
      reason: 'unverified',
      encryptByDefault: true
    });
    expect(prefs.stored()!.sequence).toBe(1);
  });

  it('after the floor, accepts a K₁-only "on" and MACs it under K₂', async () => {
    const f = await fixture();
    const prefs = preferenceServer(f);
    await choose(f, prefs, true);
    await commit(f, { preferences: null });
    expect(await freshLoad(f, prefs)).toMatchObject({
      kind: 'verified',
      encryptNewProjects: true,
      sequence: 2
    });
    expect(
      await loadProjectPreference({
        userId: USER,
        accountKey: unlockedAccount(USER)!.accountKey,
        api: prefs.api,
        pins: memoryPreferencePins(),
        signWrite: laptopSigner(f)
      })
    ).toMatchObject({ kind: 'verified', encryptNewProjects: true });
  });

  it('on a classical account, verifies a record from before a passkey removal through the history', async () => {
    const f = await fixture({ announce: false });
    const prefs = preferenceServer(f);
    await choose(f, prefs, false);
    const before = toHex(unlockedAccount(USER)!.accountKey);
    await removePasskey(f.laptop, f.account, OLD, f.recovery.secret);
    expect(toHex(unlockedAccount(USER)!.accountKey)).not.toBe(before);
    // What main showed before this fix: the current key alone refuses it.
    expect(
      await loadProjectPreference({
        userId: USER,
        accountKey: unlockedAccount(USER)!.accountKey,
        api: prefs.api,
        pins: memoryPreferencePins(),
        signWrite: laptopSigner(f)
      })
    ).toMatchObject({ kind: 'refused', reason: 'unverified' });
    // No floor: "off" under the replaced key is trusted, and resealed.
    expect(await freshLoad(f, prefs)).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 2
    });
  });
});

describe('a pending device returning after the switch (wave 4C)', () => {
  /**
   * The laptop never announced post-quantum keys, so the switch listed it
   * pending; a fresh page on it then has no way to open K₂ by device.
   */
  async function returning() {
    const f = await fixture({ announce: false });
    const committed = await commit(f);
    expect(committed.summary.pendingDeviceIds).toEqual([f.device.deviceId]);
    lockAccount(USER);
    const passkeys = fakePasskeys();
    const laptop: E2eeContext = {
      ...f.laptop,
      passkeys,
      pqKeys: memoryPqKeyStore()
    };
    const locked = ready(await loadEncryption(laptop));
    expect(locked.deviceStatus).toBe('certified');
    expect(locked.unlocked).toBe(false);
    expect(isPqPendingDevice(locked)).toBe(true);
    return { ...f, committed, laptop, passkeys, locked };
  }

  const listedPq = (account: AccountView, deviceId: string) =>
    (
      account.list.devices.find((d) => d.deviceId === deviceId) as {
        pq?: { mlKemKeyHash: Uint8Array; mlDsaKeyHash: Uint8Array } | null;
      }
    ).pq;

  it('falls back to the read-only K₁ view on "Unlock with passkey" with an un-migrated passkey', async () => {
    const f = await returning();
    const entries = (await f.srv.real.account()).current!.entries.length;
    f.passkeys.use(OLD);
    const after = ready(await enrollWithPasskey(f.laptop, f.locked, 'Laptop'));
    expect(after.unlocked).toBe(false);
    expect(after.historical).toMatchObject({
      userId: USER,
      targetId: OLD,
      keySequence: f.prepared.preSwitchKey.keySequence
    });
    // Nothing written, and still pending: the upgrade needs a migrated
    // credential, which the status line offers.
    expect((await f.srv.real.account()).current!.entries.length).toBe(entries);
    expect(isPqPendingDevice(after)).toBe(true);
    expect(f.passkeys.get).toHaveBeenCalledTimes(1);
  });

  it('upgrades in place with the recovery key: its own row gains its PQ keys and K₂ by Seal 2', async () => {
    const f = await returning();
    f.passkeys.use(OLD);
    const historical = ready(
      await enrollWithPasskey(f.laptop, f.locked, 'Laptop')
    );
    const devices = historical.list.devices.length;
    const upgraded = ready(
      await enrollWithRecoveryKey(
        f.laptop,
        historical,
        new Uint8Array(f.recovery.secret),
        'Laptop'
      )
    );
    expect(upgraded.unlocked).toBe(true);
    expect(upgraded.historical ?? null).toBeNull();
    expect(isPqPendingDevice(upgraded)).toBe(false);
    // The same row, not a second one, now with this device's stored keys.
    expect(upgraded.list.devices).toHaveLength(devices);
    const own = (await f.laptop.pqKeys!.loadKeys(USER))!;
    const pq = listedPq(upgraded, f.device.deviceId)!;
    expect(toHex(pq.mlKemKeyHash)).toBe(
      toHex(await pqPublicKeyHash('ML-KEM-768', own.mlKemPublicKey))
    );
    expect(toHex(pq.mlDsaKeyHash)).toBe(
      toHex(await pqPublicKeyHash('ML-DSA-65', own.mlDsaPublicKey))
    );
    const append = f.srv.appends.at(-1)!;
    expect(append.wraps.map((w) => [w.purpose, w.targetId])).toEqual([
      ['account-key', f.device.deviceId]
    ]);
    expect(readPqAccountStatus(upgraded, markers).devices).toEqual([
      { deviceId: f.device.deviceId, postQuantum: true }
    ]);

    // The next page unlocks by device, through Seal 2.
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(f.laptop));
    expect(reloaded.unlocked).toBe(true);
    expect(reloaded.unlockError).toBeNull();
  });

  it('still upgrades after the rollout flag closes again, as the Worker allows a switched account (#2619 review 5)', async () => {
    const f = await returning();
    // The gate closes after the account switched: the Worker keeps a
    // switched account's version 4 writes, so the panel's offer holds.
    f.srv.pqEnabled = false;
    const upgraded = ready(
      await enrollWithRecoveryKey(
        f.laptop,
        f.locked,
        new Uint8Array(f.recovery.secret),
        'Laptop'
      )
    );
    expect(upgraded.unlocked).toBe(true);
    expect(isPqPendingDevice(upgraded)).toBe(false);
  });

  it('upgrades in place with a passkey migrated at the switch', async () => {
    const f = await returning();
    f.passkeys.use(KEEP);
    const upgraded = ready(
      await enrollWithPasskey(f.laptop, f.locked, 'Laptop')
    );
    expect(upgraded.unlocked).toBe(true);
    expect(isPqPendingDevice(upgraded)).toBe(false);
    expect(listedPq(upgraded, f.device.deviceId)).not.toBeNull();
  });
});

/**
 * The laptop announces its own stored PQ keys (`ensurePqDeviceKeys`, as
 * Settings does in passing), then switches through Settings' page
 * actions: prepare over the real Worker's routes, then commit.
 */
async function switchedByPage() {
  const f = await fixture({ announce: false });
  const laptop: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
  expect(
    await ensurePqDeviceKeys(laptop, f.account, { switched: false })
  ).toMatchObject({ kind: 'announced' });
  // The same Worker and database, with encrypted projects on, as a
  // deployment that offers the switch has them.
  const DB = d1Database(f.srv.db);
  const env = { DB, AUTH_MODE: 'development', ENVIRONMENT: 'development' };
  const pageFetcher = async (input: URL | RequestInfo, init?: RequestInit) => {
    const path =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const session = { userId: USER };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(init?.method ?? 'GET'))
      await admitDevelopmentE2eeWrite(DB, session);
    return handleE2eeRequest(
      new Request(`https://zcad.test${path}`, init),
      env,
      session,
      true,
      true,
      undefined,
      false,
      false,
      false,
      false,
      false,
      f.srv.pqEnabled
    );
  };
  const actions = pagePqSwitchActions(laptop, pageFetcher);
  const prepared = await actions.prepare(
    f.account,
    new Uint8Array(f.recovery.secret),
    { onProgress: () => {}, signal: new AbortController().signal }
  );
  const state = await actions.commit(f.account, prepared, {
    credentials: [f.recoveryCredential(), f.keepCredential()],
    recoveryTest: async () => f.recoveryCredential(),
    acknowledgedNotCovered: false
  });
  const account = ready(state);
  expect(isSwitchedList(account.list)).toBe(true);
  expect(readPqAccountStatus(account, markers).devices).toEqual([
    { deviceId: f.device.deviceId, postQuantum: true }
  ]);
  return { ...f, laptop, account };
}

describe('reloading after the switch, through the page actions (#2618 item 1)', () => {
  /** A new page on the same browser: nothing held in memory. */
  const reload = (ctx: E2eeContext) => {
    lockAccount(USER);
    return { ...ctx };
  };

  it('the committing laptop reloads unlocked, by device through Seal 2', async () => {
    const f = await switchedByPage();
    const page = reload(f.laptop);
    const reloaded = ready(await loadEncryption(page));
    expect(reloaded.unlockError).toBeNull();
    expect(reloaded.unlocked).toBe(true);
  });

  it('the laptop unlocks with its migrated passkey after a reload', async () => {
    const f = await switchedByPage();
    const page = reload(f.laptop);
    (page.passkeys as ReturnType<typeof fakePasskeys>).use(KEEP);
    const locked = ready(await loadEncryption(page));
    const after = ready(await enrollWithPasskey(page, locked, 'Laptop'));
    expect(after.unlocked).toBe(true);
  });

  it('the laptop unlocks with the recovery key after a reload', async () => {
    const f = await switchedByPage();
    const page = reload(f.laptop);
    const locked = ready(await loadEncryption(page));
    const after = ready(
      await enrollWithRecoveryKey(
        page,
        locked,
        new Uint8Array(f.recovery.secret),
        'Laptop'
      )
    );
    expect(after.unlocked).toBe(true);
  });
});

describe('a version 3 approval after a page switch (#2619 review 2)', () => {
  it('approves a second browser through the page’s own post-quantum access', async () => {
    const f = await switchedByPage();
    expect(f.laptop.pqApproval).toBeUndefined();
    // A second browser on the same account, with its own key stores and
    // no post-quantum access injected either.
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore()
    };
    const asking = await requestApproval(phone, null, 'Phone');
    if (asking.step !== 'waiting') throw new Error('waiting');
    expect(asking.scanCode.startsWith('OZD2:')).toBe(true);
    const laptop = ready(await loadEncryption(f.laptop));
    expect(laptop.unlocked).toBe(true);
    const { approvals } = await f.laptop.api.listApprovals();
    expect(approvals).toHaveLength(1);
    const approved = ready(
      await approveDevice(
        f.laptop,
        laptop,
        approvals[0]!,
        { kind: 'scan', code: asking.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    );
    const phoneDevice = (await phone.store.loadDevice(USER))!;
    const own = (await phone.pqKeys!.loadKeys(USER))!;
    const listed = approved.list.devices.find(
      (d) => d.deviceId === phoneDevice.deviceId
    ) as { pq?: { mlKemKeyHash: Uint8Array } | null } | undefined;
    expect(toHex(listed!.pq!.mlKemKeyHash)).toBe(
      toHex(await pqPublicKeyHash('ML-KEM-768', own.mlKemPublicKey))
    );
    // The phone verifies the version 3 grant and unlocks K₂ by Seal 2.
    lockAccount(USER);
    const done = await advanceApprovalAsNewDevice(phone);
    expect(done.step).toBe('done');
    const unlocked = ready(await loadEncryption(phone));
    expect(unlocked.unlocked).toBe(true);
    expect(unlocked.deviceStatus).toBe('certified');
  });
});

describe('a version 3 approval across a replaced identity (#2619 re-check 2)', () => {
  /**
   * The phone and the laptop are two browsers: each has its own floor
   * markers, swapped in around its own calls.
   */
  const twoBrowsers = (laptopMarkers: typeof markers) => {
    const phoneMarkers = localStoragePqFloorMarkers(null);
    const as = async <T>(
      which: 'phone' | 'laptop',
      run: () => Promise<T>
    ): Promise<T> => {
      setPqFloorMarkersForTesting(
        which === 'phone' ? phoneMarkers : laptopMarkers
      );
      try {
        return await run();
      } finally {
        setPqFloorMarkersForTesting(markers);
      }
    };
    return { phoneMarkers, as };
  };

  /** A phone pinned to identity A, asking to join switched identity B. */
  async function replacedIdentityRequest() {
    const old = await fixture();
    const f = await switchedByPage();
    const { phoneMarkers, as } = twoBrowsers(markers);
    const phone: E2eeContext = {
      ...f.laptop,
      store: old.laptop.store,
      pqKeys: memoryPqKeyStore()
    };
    const before = await as('phone', () => loadEncryption(phone));
    if (before.kind !== 'identity-changed') throw new Error(before.kind);
    // A read that only found another identity records nothing of it.
    expect(phoneMarkers.load(USER)).toBeNull();
    const request = await as('phone', () =>
      requestApproval(phone, before.account, 'Phone')
    );
    if (request.step !== 'waiting') throw new Error(request.step);
    const approver = ready(await as('laptop', () => loadEncryption(f.laptop)));
    return { f, phone, phoneMarkers, as, request, approver };
  }

  /** Runs the compare form up to the phone's confirmation. */
  async function compared(
    r: Awaited<ReturnType<typeof replacedIdentityRequest>>
  ) {
    const { f, phone, as, request, approver } = r;
    await as('laptop', () =>
      beginCompareApproval(f.laptop, approver, request.approval.id)
    );
    const shown = await as('phone', () => advanceApprovalAsNewDevice(phone));
    if (shown.step !== 'compare') throw new Error(`got ${shown.step}`);
    const revealed = await f.laptop.api.getApproval(request.approval.id);
    await as('laptop', () =>
      approveDevice(
        f.laptop,
        approver,
        revealed,
        { kind: 'compare' },
        new Uint8Array(f.recovery.secret)
      )
    );
    lockAccount(USER);
    return shown;
  }

  it('re-approves a browser pinned to a replaced identity by comparing codes', async () => {
    const r = await replacedIdentityRequest();
    const shown = await compared(r);
    const confirmed = await r.as('phone', () =>
      confirmApprovalCode(r.phone, shown.approval)
    );
    if (confirmed.step !== 'done') throw new Error(`got ${confirmed.step}`);
    const done = ready(confirmed.state);
    expect(done.unlocked).toBe(true);
    expect(done.fingerprint).toBe(r.approver.fingerprint);
    // The floor is recorded once the grant verified.
    expect(r.phoneMarkers.load(USER)?.identityKeyHash).toBe(
      toHex(r.approver.list.identityKeyHash)
    );
  });

  it('records no floor from a list whose compared grant is rejected', async () => {
    const r = await replacedIdentityRequest();
    const shown = await compared(r);
    // The completed record's grant arrives altered.
    const getApproval = r.phone.api.getApproval;
    const phone: E2eeContext = {
      ...r.phone,
      api: {
        ...r.phone.api,
        getApproval: async (id) => {
          const record = await getApproval(id);
          if (!record.grant) return record;
          const signature = fromBase64Url(record.grant.signature);
          signature[signature.length - 1]! ^= 1;
          return {
            ...record,
            grant: { ...record.grant, signature: toBase64Url(signature) }
          };
        }
      }
    };
    await expect(
      r.as('phone', () => confirmApprovalCode(phone, shown.approval))
    ).rejects.toMatchObject({ code: 'grant-invalid' });
    expect(r.phoneMarkers.load(USER)).toBeNull();
    // The pin still names identity A.
    expect(
      toHex((await r.phone.store.loadPin(USER))!.identityKeyHash)
    ).not.toBe(toHex(r.approver.list.identityKeyHash));
  });

  it('refuses the same replacement by a scan, which authenticates only the phone', async () => {
    const r = await replacedIdentityRequest();
    await r.as('laptop', async () =>
      approveDevice(
        r.f.laptop,
        r.approver,
        await r.f.laptop.api.getApproval(r.request.approval.id),
        { kind: 'scan', code: r.request.scanCode },
        new Uint8Array(r.f.recovery.secret)
      )
    );
    lockAccount(USER);
    await expect(
      r.as('phone', () => advanceApprovalAsNewDevice(r.phone))
    ).rejects.toMatchObject({ code: 'grant-invalid' });
    expect(r.phoneMarkers.load(USER)).toBeNull();
  });
});

describe('a compared re-approval after a device-signed recovery-key replacement (#2618)', () => {
  /**
   * A switched account whose phone (its own browser: device, pin and floor
   * marker of identity A) was approved before the laptop replaced the
   * recovery key without the old one, so a device of A signed the
   * transition to identity B.
   */
  async function phoneHeldAThenReplaced() {
    const f = await switchedByPage();
    const phoneMarkers = localStoragePqFloorMarkers(null);
    const as = async <T>(
      which: 'phone' | 'laptop',
      run: () => Promise<T>
    ): Promise<T> => {
      setPqFloorMarkersForTesting(which === 'phone' ? phoneMarkers : markers);
      try {
        return await run();
      } finally {
        setPqFloorMarkersForTesting(markers);
      }
    };
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore()
    };
    const asking = await as('phone', () =>
      requestApproval(phone, null, 'Phone')
    );
    if (asking.step !== 'waiting') throw new Error(asking.step);
    const laptopA = ready(await as('laptop', () => loadEncryption(f.laptop)));
    const { approvals } = await f.laptop.api.listApprovals();
    await as('laptop', () =>
      approveDevice(
        f.laptop,
        laptopA,
        approvals[0]!,
        { kind: 'scan', code: asking.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    );
    lockAccount(USER);
    const joined = await as('phone', () => advanceApprovalAsNewDevice(phone));
    if (joined.step !== 'done') throw new Error(joined.step);
    const identityA = toHex(laptopA.list.identityKeyHash);
    expect(phoneMarkers.load(USER)?.identityKeyHash).toBe(identityA);
    expect(toHex((await phone.store.loadPin(USER))!.identityKeyHash)).toBe(
      identityA
    );

    // The new recovery key, without the old one: the laptop signs.
    const accountA = await f.srv.real.account();
    const fresh = await generateRecoveryKey();
    const laptopBefore = ready(
      await as('laptop', () => loadEncryption(f.laptop))
    );
    const replaced = ready(
      await as('laptop', () =>
        replaceRecoveryKey(f.laptop, laptopBefore, fresh.secret, null)
      )
    );
    const current = (await f.srv.real.account()).current!;
    expect(
      decodeHybridIdentityTransition(
        fromBase64Url(current.transition!.statement)
      ).signer
    ).toBe('device');
    expect(toHex(replaced.list.identityKeyHash)).not.toBe(identityA);
    lockAccount(USER);
    return { f, phone, phoneMarkers, as, identityA, accountA, fresh };
  }

  async function replacedWhilePhoneHeldA() {
    const { f, phone, phoneMarkers, as, identityA, fresh } =
      await phoneHeldAThenReplaced();
    const before = await as('phone', () => loadEncryption(phone));
    if (before.kind !== 'identity-changed') throw new Error(before.kind);
    // A read that only found identity B records nothing of it.
    expect(phoneMarkers.load(USER)?.identityKeyHash).toBe(identityA);
    const request = await as('phone', () =>
      requestApproval(phone, before.account, 'Phone')
    );
    if (request.step !== 'waiting') throw new Error(request.step);
    const approver = ready(await as('laptop', () => loadEncryption(f.laptop)));
    await as('laptop', () =>
      beginCompareApproval(f.laptop, approver, request.approval.id)
    );
    const shown = await as('phone', () => advanceApprovalAsNewDevice(phone));
    if (shown.step !== 'compare') throw new Error(`got ${shown.step}`);
    const revealed = await f.laptop.api.getApproval(request.approval.id);
    await as('laptop', () =>
      approveDevice(
        f.laptop,
        approver,
        revealed,
        { kind: 'compare' },
        new Uint8Array(fresh.secret)
      )
    );
    lockAccount(USER);
    return { f, phone, phoneMarkers, as, shown, approver, identityA };
  }

  it('re-approves the phone by comparing codes, then adopts identity B', async () => {
    const r = await replacedWhilePhoneHeldA();
    const confirmed = await r.as('phone', () =>
      confirmApprovalCode(r.phone, r.shown.approval)
    );
    if (confirmed.step !== 'done') throw new Error(`got ${confirmed.step}`);
    const done = ready(confirmed.state);
    expect(done.unlocked).toBe(true);
    expect(done.fingerprint).toBe(r.approver.fingerprint);
    const identityB = toHex(r.approver.list.identityKeyHash);
    // The pin and the floor move to identity B once the grant verified.
    expect(toHex((await r.phone.store.loadPin(USER))!.identityKeyHash)).toBe(
      identityB
    );
    expect(r.phoneMarkers.load(USER)?.identityKeyHash).toBe(identityB);
    // And the phone reloads into identity B.
    lockAccount(USER);
    const reloaded = ready(await r.as('phone', () => loadEncryption(r.phone)));
    expect(reloaded.unlocked).toBe(true);
    expect(toHex(reloaded.list.identityKeyHash)).toBe(identityB);
  });

  it('refuses a tampered identity transition on the compared retry', async () => {
    const r = await replacedWhilePhoneHeldA();
    r.f.srv.rewrite = (response) => {
      const copy = structuredClone(response);
      const transition = copy.current!.transition!;
      const signature = fromBase64Url(transition.signature);
      signature[signature.length - 1]! ^= 1;
      transition.signature = toBase64Url(signature);
      return copy;
    };
    try {
      await expect(
        r.as('phone', () => confirmApprovalCode(r.phone, r.shown.approval))
      ).rejects.toThrow();
    } finally {
      r.f.srv.rewrite = null;
    }
    expect(r.phoneMarkers.load(USER)?.identityKeyHash).toBe(r.identityA);
    expect(toHex((await r.phone.store.loadPin(USER))!.identityKeyHash)).toBe(
      r.identityA
    );
  });

  it('keeps a certified phone unmarked when it lost its floor marker and asks under an unpinned identity (#2664 final re-check)', async () => {
    const r = await phoneHeldAThenReplaced();
    expect((await r.phone.store.loadDevice(USER))?.awaitingGrant).toBe(false);
    // localStorage cleared on the phone: the pin of identity A stays, the
    // marker that would check a transition from A is gone, so identity B's
    // list verifies on its own word.
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    try {
      const shown = await loadEncryption(r.phone);
      if (shown.kind !== 'identity-changed') throw new Error(shown.kind);
      const request = await requestApproval(r.phone, shown.account, 'Phone');
      expect(request.step).toBe('waiting');
      expect((await r.phone.store.loadDevice(USER))?.awaitingGrant).toBe(false);
      await cancelApprovalRequest(r.phone);
      const cancelled = (await r.phone.store.loadDevice(USER))!;
      expect(cancelled.approval).toBeNull();
      expect(cancelled.awaitingGrant).toBe(false);
      // The server shows identity A again (identity B was its word alone):
      // the phone is certified there as before, not relocked.
      r.f.srv.replay = r.accountA;
      lockAccount(USER);
      expect(ready(await loadEncryption(r.phone)).deviceStatus).toBe(
        'certified'
      );
    } finally {
      r.f.srv.replay = null;
      setPqFloorMarkersForTesting(markers);
    }
  });

  it('keeps identity A’s pin and floor when the compared grant is rejected', async () => {
    const r = await replacedWhilePhoneHeldA();
    const getApproval = r.phone.api.getApproval;
    const phone: E2eeContext = {
      ...r.phone,
      api: {
        ...r.phone.api,
        getApproval: async (id) => {
          const record = await getApproval(id);
          if (!record.grant) return record;
          const signature = fromBase64Url(record.grant.signature);
          signature[signature.length - 1]! ^= 1;
          return {
            ...record,
            grant: { ...record.grant, signature: toBase64Url(signature) }
          };
        }
      }
    };
    await expect(
      r.as('phone', () => confirmApprovalCode(phone, r.shown.approval))
    ).rejects.toMatchObject({ code: 'grant-invalid' });
    expect(r.phoneMarkers.load(USER)?.identityKeyHash).toBe(r.identityA);
    expect(toHex((await r.phone.store.loadPin(USER))!.identityKeyHash)).toBe(
      r.identityA
    );
  });
});

describe('a lock while a credential write is in flight (#2619 review 1)', () => {
  /** Locks the account as the append leaves, before its answer returns. */
  const lockDuringAppend = (ctx: E2eeContext): E2eeContext => ({
    ...ctx,
    api: {
      ...ctx.api,
      appendDeviceList: async (request) => {
        const response = await ctx.api.appendDeviceList(request);
        lockAccount(USER);
        return response;
      }
    }
  });

  it('a pending device upgraded by recovery key does not cache K₂ after the lock', async () => {
    const f = await fixture({ announce: false });
    await commit(f);
    lockAccount(USER);
    const laptop: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(laptop));
    expect(isPqPendingDevice(locked)).toBe(true);
    await expect(
      enrollWithRecoveryKey(
        lockDuringAppend(laptop),
        locked,
        new Uint8Array(f.recovery.secret),
        'Laptop'
      )
    ).rejects.toThrow(/session ended/);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it('a classical recovery-key enrollment does not cache the account key after the lock', async () => {
    const f = await fixture();
    lockAccount(USER);
    const phone: E2eeContext = { ...f.laptop, store: memoryDeviceStore() };
    const locked = ready(await loadEncryption(phone));
    await expect(
      enrollWithRecoveryKey(
        lockDuringAppend(phone),
        locked,
        new Uint8Array(f.recovery.secret),
        'Phone'
      )
    ).rejects.toThrow(/session ended/);
    expect(unlockedAccount(USER)).toBeUndefined();
  });
});

describe('a lock between the last check and a credential write (#2619 re-check 3)', () => {
  /** Counts the writes, and locks the account as the `nth` config read returns. */
  /** Locks the account as the `nth` read of `read` returns. */
  const lockOnRead = (
    ctx: E2eeContext,
    nth: number,
    read: 'config' | 'account' = 'config'
  ) => {
    const writes = { append: 0 };
    let reads = 0;
    const locking: E2eeContext = {
      ...ctx,
      api: {
        ...ctx.api,
        [read]: async () => {
          const answer = await ctx.api[read]();
          if (++reads === nth) lockAccount(USER);
          return answer;
        },
        appendDeviceList: async (request) => {
          writes.append++;
          return ctx.api.appendDeviceList(request);
        }
      }
    };
    return { ctx: locking, writes };
  };
  const lockOnConfig = (ctx: E2eeContext, nth: number) =>
    lockOnRead(ctx, nth, 'config');

  it('a classical scan approval sends no completion after a lock', async () => {
    const f = await fixture();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore()
    };
    const request = await requestApproval(phone, null, 'Phone');
    if (request.step !== 'waiting') throw new Error(request.step);
    const approver = ready(await loadEncryption(f.laptop));
    // The last await before the completion: the approver's contacts pin.
    const pins = memoryContactPins();
    let completions = 0;
    const laptop: E2eeContext = {
      ...f.laptop,
      contactPins: {
        ...pins,
        readList: async (userId) => {
          const pin = await pins.readList(userId);
          lockAccount(USER);
          return pin;
        }
      },
      api: {
        ...f.laptop.api,
        completeApproval: async (id, body) => {
          completions++;
          return f.laptop.api.completeApproval(id, body);
        }
      }
    };
    await expect(
      approveDevice(
        laptop,
        approver,
        await f.laptop.api.getApproval(request.approval.id),
        { kind: 'scan', code: request.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    ).rejects.toThrow(/session ended/);
    expect(completions).toBe(0);
  });

  it('the floor commit appends nothing when the lock lands during its flag read', async () => {
    const f = await fixture();
    const { ctx, writes } = lockOnConfig(f.laptop, 2);
    await expect(commit(f, { ctx })).rejects.toThrow(/session ended/);
    expect(writes.append).toBe(0);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  // Since #2626 the migration reads no rollout flag, and here it makes no
  // request before its append: the lock lands as it dates its entry, after
  // the credential opened and before anything is sent.
  it('a credential migration appends nothing when the lock lands as it builds its entry', async () => {
    const f = await switched();
    const { ctx, writes } = lockOnRead(f.laptop, 0);
    let dated = 0;
    await expect(
      migratePqCredential({
        ctx: {
          ...ctx,
          now: () => {
            if (++dated === 1) lockAccount(USER);
            return Date.now();
          }
        },
        account: f.account,
        migrated: f.recoveryCredential(),
        credential: {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        }
      })
    ).rejects.toThrow(/session ended/);
    expect(dated).toBeGreaterThan(0);
    expect(writes.append).toBe(0);
  });
});

/**
 * A stand-in for the desktop host, as in `e2ee-account-keys.test.ts`: it
 * holds non-extractable WebCrypto keys and hands back only public keys,
 * signatures and shared secrets. It can make PQ keys, as the host from
 * PR #2585 can, but this page cannot open Seal 2 with them.
 */
/**
 * A Keychain host. Without `pq` it predates the post-quantum commands
 * beyond `createPq`, so this page cannot open Seal 2 through it; with
 * `pq` it keeps the seeds and decapsulates and signs, as the wave 6C host.
 */
function fakeKeychainHost(options: { pq?: boolean } = {}) {
  const keys = new Map<string, { signing: CryptoKey; unlock: CryptoKey }>();
  const pq = new Map<
    string,
    {
      mlKemPublicKey: Uint8Array;
      mlDsaPublicKey: Uint8Array;
      mlKemSeed: Uint8Array;
      mlDsaSeed: Uint8Array;
    }
  >();
  const calls = { createPq: 0, decapsulate: 0, signPq: 0 };
  let next = 0;
  const host: KeychainHost = {
    create: async () => {
      const signing = await generateSigningKeyPair(false);
      const unlock = await generateEncryptionKeyPair(false);
      const keyId = `dk_${(++next).toString(16).padStart(32, '0')}`;
      keys.set(keyId, {
        signing: signing.privateKey,
        unlock: unlock.privateKey
      });
      return {
        keyId,
        signingPublicKey: await exportPublicKey(signing.publicKey),
        unlockPublicKey: await exportPublicKey(unlock.publicKey)
      };
    },
    sign: async (keyId, message) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          keys.get(keyId)!.signing,
          new Uint8Array(message)
        )
      ),
    derive: async (keyId, peer) => {
      const peerKey = await crypto.subtle.importKey(
        'raw',
        new Uint8Array(peer),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      return new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'ECDH', public: peerKey },
          keys.get(keyId)!.unlock,
          256
        )
      );
    },
    remove: async (keyId) => {
      keys.delete(keyId);
    },
    createPq: async (keyId) => {
      calls.createPq++;
      let made = pq.get(keyId);
      if (!made) {
        const kem = await generateMlKem768KeyPair();
        const dsa = await generateMlDsa65KeyPair();
        made = {
          mlKemPublicKey: kem.publicKey,
          mlDsaPublicKey: dsa.publicKey,
          mlKemSeed: kem.seed,
          mlDsaSeed: dsa.seed
        };
        pq.set(keyId, made);
      }
      return {
        mlKemPublicKey: made.mlKemPublicKey,
        mlDsaPublicKey: made.mlDsaPublicKey
      };
    },
    ...(options.pq
      ? {
          pqPublicKeys: async (keyId: string) => {
            const made = pq.get(keyId);
            return made
              ? {
                  mlKemPublicKey: made.mlKemPublicKey,
                  mlDsaPublicKey: made.mlDsaPublicKey
                }
              : null;
          },
          decapsulate: async (keyId: string, ciphertext: Uint8Array) => {
            calls.decapsulate++;
            return mlKem768.decapsulate(ciphertext, pq.get(keyId)!.mlKemSeed);
          },
          signPq: async (
            keyId: string,
            message: Uint8Array,
            context: Uint8Array
          ) => {
            calls.signPq++;
            return mlDsa65.sign(
              pq.get(keyId)!.mlDsaSeed,
              message,
              context,
              crypto.getRandomValues(new Uint8Array(32))
            );
          }
        }
      : {})
  };
  return { host, calls, pq };
}

describe('a device that cannot open Seal 2 itself, after the switch (#2619 re-check 1)', () => {
  it('a Keychain Mac left pending unlocks K₂ with the recovery key, and makes no PQ keys', async () => {
    const keychain = fakeKeychainHost();
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(mac));
    expect(isPqPendingDevice(locked)).toBe(true);
    const appends = f.srv.appends.length;
    const after = ready(
      await enrollWithRecoveryKey(
        mac,
        locked,
        new Uint8Array(f.recovery.secret),
        'Mac'
      )
    );
    expect(after.unlocked).toBe(true);
    expect(unlockedAccount(USER)).toBeDefined();
    // Nothing written and no PQ keys made: it stays pending until a host
    // with the post-quantum commands can open Seal 2.
    expect(f.srv.appends).toHaveLength(appends);
    expect(keychain.calls.createPq).toBe(0);
    expect(await mac.pqKeys!.loadKeys(USER)).toBeNull();
    expect(isPqPendingDevice(after)).toBe(true);
    expect(unlockedByCredentialOnly(after)).toBe(true);
  });

  it('a Keychain Mac left pending unlocks K₂ with a migrated passkey', async () => {
    const keychain = fakeKeychainHost();
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    (mac.passkeys as ReturnType<typeof fakePasskeys>).use(KEEP);
    const locked = ready(await loadEncryption(mac));
    const after = ready(await enrollWithPasskey(mac, locked, 'Mac'));
    expect(after.unlocked).toBe(true);
    expect(keychain.calls.createPq).toBe(0);
  });

  it('a Keychain Mac on a host with the post-quantum commands upgrades in place and then opens K₂ through the host (wave 6C)', async () => {
    const keychain = fakeKeychainHost({ pq: true });
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(mac));
    expect(isPqPendingDevice(locked)).toBe(true);
    const appends = f.srv.appends.length;
    const after = ready(
      await enrollWithRecoveryKey(
        mac,
        locked,
        new Uint8Array(f.recovery.secret),
        'Mac'
      )
    );
    expect(after.unlocked).toBe(true);
    // Certified with Keychain PQ keys: one append, no seed in the WebView.
    expect(f.srv.appends).toHaveLength(appends + 1);
    expect(keychain.calls.createPq).toBe(1);
    expect(isPqPendingDevice(after)).toBe(false);
    const record = await mac.pqKeys!.loadKeys(USER);
    expect(record?.secret.kind).toBe('keychain');
    // After a reload the host decapsulates its own Seal 2: no credential.
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(mac));
    expect(reloaded.unlocked).toBe(true);
    expect(unlockedByCredentialOnly(reloaded)).toBe(false);
    expect(keychain.calls.decapsulate).toBeGreaterThan(0);
  });

  it('a pending Keychain Mac whose cached PQ record the Keychain lost certifies the keys the host holds (#2637 review 2)', async () => {
    const keychain = fakeKeychainHost({ pq: true });
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    // A record made earlier stays in IndexedDB; the Keychain item goes.
    const device = (await mac.store.loadDevice(USER))!;
    const stale = await getOrCreatePqDeviceKeys(
      { ...mac, api: mac.api },
      device
    );
    keychain.pq.clear();
    const locked = ready(await loadEncryption(mac));
    expect(isPqPendingDevice(locked)).toBe(true);
    const after = ready(
      await enrollWithRecoveryKey(
        mac,
        locked,
        new Uint8Array(f.recovery.secret),
        'Mac'
      )
    );
    expect(after.unlocked).toBe(true);
    expect(isPqPendingDevice(after)).toBe(false);
    const record = (await mac.pqKeys!.loadKeys(USER))!;
    expect(record.mlKemPublicKey).not.toEqual(stale.mlKemPublicKey);
    // Certified with keys the host can open: the reload needs no credential.
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(mac));
    expect(reloaded.unlocked).toBe(true);
    expect(unlockedByCredentialOnly(reloaded)).toBe(false);
  });

  it('a device certified at the floor from keys it cannot open falls through to its credential', async () => {
    // Announced from keys this page does not hold (a Keychain record from
    // before this fix, or browser keys since lost): certified with PQ
    // keys, so its own Seal 2 open fails after a reload.
    const f = await fixture();
    await commit(f);
    lockAccount(USER);
    const laptop: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(laptop));
    expect(locked.unlocked).toBe(false);
    expect(isPqPendingDevice(locked)).toBe(false);
    expect(needsPqCredentialUnlock(locked)).toBe(true);
    const appends = f.srv.appends.length;
    const after = ready(
      await enrollWithRecoveryKey(
        laptop,
        locked,
        new Uint8Array(f.recovery.secret),
        'Laptop'
      )
    );
    expect(after.unlocked).toBe(true);
    expect(f.srv.appends).toHaveLength(appends);
    // Settings keeps saying the next load asks again (#2619 final note).
    expect(unlockedByCredentialOnly(after)).toBe(true);
    lockAccount(USER);
    expect(unlockedByCredentialOnly(after)).toBe(false);
  });

  it('a device that opens K₂ by itself is not credential-only (#2619 final note)', async () => {
    const f = await fixture();
    await commit(f);
    const own = ready(await loadEncryption(f.laptop));
    expect(own.unlocked).toBe(true);
    expect(unlockedByCredentialOnly(own)).toBe(false);
  });
});

describe('an approval interrupted between its certification and its grant (#2618)', () => {
  /**
   * A phone asks to join; the laptop certifies it (the version 4 entry and
   * its Seal 2 wrap land) and loses its connection before the grant.
   */
  async function interrupted() {
    const f = await switchedByPage();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const asking = await requestApproval(phone, null, 'Phone');
    if (asking.step !== 'waiting') throw new Error(asking.step);
    const laptop = ready(await loadEncryption(f.laptop));
    const [approval] = (await f.laptop.api.listApprovals()).approvals;
    const dropped: E2eeContext = {
      ...f.laptop,
      api: {
        ...f.laptop.api,
        completeApproval: async () => {
          throw new TypeError('Failed to fetch');
        }
      }
    };
    const appends = f.srv.appends.length;
    await expect(
      approveDevice(
        dropped,
        laptop,
        approval!,
        { kind: 'scan', code: asking.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    ).rejects.toThrow('Failed to fetch');
    expect(f.srv.appends).toHaveLength(appends + 1);
    const phoneDevice = (await phone.store.loadDevice(USER))!;
    return { f, phone, phoneDevice, asking, approval: approval! };
  }

  it('keeps the reloaded phone pending and locked, pinning no contacts head, until the grant arrives', async () => {
    const r = await interrupted();
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(r.phone));
    // Listed, with its Seal 2 wrap, yet not enrolled.
    expect(
      reloaded.list.devices.some((d) => d.deviceId === r.phoneDevice.deviceId)
    ).toBe(true);
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(reloaded.unlockError).toBeNull();
    expect(unlockedAccount(USER)).toBeUndefined();
    expect(awaitingApprovalGrant(reloaded)).toBe(true);
    expect(needsPqCredentialUnlock(reloaded)).toBe(false);
    expect(reloaded.device?.approval?.id).toBe(r.approval.id);
    // The contacts head the server shows is not pinned meanwhile.
    await expect(
      loadContacts(
        contactsContext(r.phone, createContactsApi(r.f.srv.fetcher)),
        reloaded
      )
    ).rejects.toMatchObject({ code: 'locked' });
    expect(await r.phone.contactPins!.readList(USER)).toBeNull();
    // Resuming polls the open request: still waiting for its grant.
    expect((await advanceApprovalAsNewDevice(r.phone)).step).toBe('waiting');
    expect(ready(await loadEncryption(r.phone)).unlocked).toBe(false);
  });

  it('completes once the laptop sends the grant again, with no second certification, and adopts its contacts head', async () => {
    const r = await interrupted();
    lockAccount(USER);
    ready(await loadEncryption(r.phone));
    const laptop = ready(await loadEncryption(r.f.laptop));
    const appends = r.f.srv.appends.length;
    await approveDevice(
      r.f.laptop,
      laptop,
      await r.f.laptop.api.getApproval(r.approval.id),
      { kind: 'scan', code: r.asking.scanCode },
      new Uint8Array(r.f.recovery.secret)
    );
    // Already certified with exactly these keys: only the grant is sent.
    expect(r.f.srv.appends).toHaveLength(appends);
    lockAccount(USER);
    const done = await advanceApprovalAsNewDevice(r.phone);
    if (done.step !== 'done') throw new Error(done.step);
    const account = ready(done.state);
    expect(account.deviceStatus).toBe('certified');
    expect(account.unlocked).toBe(true);
    expect(awaitingApprovalGrant(account)).toBe(false);
    const stored = (await r.phone.store.loadDevice(USER))!;
    expect(stored.approval).toBeNull();
    expect(stored.awaitingGrant).toBe(false);
    // The grant's contacts head is this browser's first.
    expect((await r.phone.contactPins!.readList(USER))?.identityKeyHash).toBe(
      toHex(account.list.identityKeyHash)
    );
    lockAccount(USER);
    expect(ready(await loadEncryption(r.phone)).unlocked).toBe(true);
  });

  it('enrolls by the recovery key instead, withdrawing the request, with no new entry', async () => {
    const r = await interrupted();
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(r.phone));
    const appends = r.f.srv.appends.length;
    const after = ready(
      await enrollWithRecoveryKey(
        r.phone,
        reloaded,
        new Uint8Array(r.f.recovery.secret),
        'Phone'
      )
    );
    expect(after.deviceStatus).toBe('certified');
    expect(after.unlocked).toBe(true);
    expect(r.f.srv.appends).toHaveLength(appends);
    expect((await r.phone.store.loadDevice(USER))?.approval).toBeNull();
    expect((await r.f.laptop.api.listApprovals()).approvals).toHaveLength(0);
  });

  it('keeps a certified device unlocking while it asks another to confirm its contacts head', async () => {
    const f = await switchedByPage();
    const laptop = ready(await loadEncryption(f.laptop));
    const asking = await requestApproval(f.laptop, laptop, 'Laptop');
    expect(asking.step).toBe('waiting');
    expect((await f.laptop.store.loadDevice(USER))?.awaitingGrant).toBe(false);
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(f.laptop));
    expect(reloaded.deviceStatus).toBe('certified');
    expect(reloaded.unlocked).toBe(true);
  });
});

/** A phone approved after the switch, which then loses its PQ keys. */
async function lostPqStore() {
  const f = await switchedByPage();
  const phone: E2eeContext = {
    ...f.laptop,
    store: memoryDeviceStore(),
    pqKeys: memoryPqKeyStore(),
    contactPins: memoryContactPins()
  };
  const approveAs = async (who: E2eeContext, view: AccountView | null) => {
    const asking = await requestApproval(who, view, 'Phone');
    if (asking.step !== 'waiting') throw new Error(asking.step);
    const laptop = ready(await loadEncryption(f.laptop));
    await approveDevice(
      f.laptop,
      laptop,
      await f.laptop.api.getApproval(asking.approval.id),
      { kind: 'scan', code: asking.scanCode },
      new Uint8Array(f.recovery.secret)
    );
    lockAccount(USER);
    const done = await advanceApprovalAsNewDevice(who);
    if (done.step !== 'done') throw new Error(done.step);
    return ready(done.state);
  };
  expect((await approveAs(phone, null)).unlocked).toBe(true);
  const old = (await phone.store.loadDevice(USER))!;
  // IndexedDB's PQ key store is gone; the device record stays.
  const lost: E2eeContext = { ...phone, pqKeys: memoryPqKeyStore() };
  lockAccount(USER);
  const locked = ready(await loadEncryption(lost));
  return { f, lost, old, locked, approveAs };
}

describe('a device that lost only its post-quantum key store (#2618)', () => {
  it('detects the loss and refuses to ask again under the certified id', async () => {
    const { f, lost, locked } = await lostPqStore();
    expect(locked.deviceStatus).toBe('certified');
    expect(locked.unlocked).toBe(false);
    expect(needsPqCredentialUnlock(locked)).toBe(true);
    expect(await pqDeviceKeysLost(lost, locked)).toBe(true);
    await expect(requestApproval(lost, locked, 'Phone')).rejects.toMatchObject({
      code: 'key-mismatch'
    });
    // No request was made, and no PQ keys were made under the old id.
    expect((await f.laptop.api.listApprovals()).approvals).toHaveLength(0);
    expect(await lost.pqKeys!.loadKeys(USER)).toBeNull();
    // The page-only recovery still works, and still offers the replacement.
    const page = ready(
      await enrollWithRecoveryKey(
        lost,
        locked,
        new Uint8Array(f.recovery.secret),
        'Phone'
      )
    );
    expect(unlockedByCredentialOnly(page)).toBe(true);
    expect(await pqDeviceKeysLost(lost, page)).toBe(true);
  });

  it('replaces the device: a new id certified by approval, pin and floor marker kept, the old id never reused', async () => {
    const { f, lost, old, locked, approveAs } = await lostPqStore();
    const pin = await lost.store.loadPin(USER);
    const marker = markers.load(USER);
    expect(marker).not.toBeNull();
    const replaced = ready(await replaceThisDevice(lost, locked, 'Phone'));
    const fresh = (await lost.store.loadDevice(USER))!;
    expect(fresh.deviceId).not.toBe(old.deviceId);
    expect(toHex(fresh.signingPublicKey)).not.toBe(toHex(old.signingPublicKey));
    expect(fresh.replacesDeviceId).toBe(old.deviceId);
    expect(replaced.deviceStatus).toBe('none');
    expect(replaced.unlocked).toBe(false);
    // The trust this browser had is kept as it was.
    expect(await lost.store.loadPin(USER)).toEqual(pin);
    expect(markers.load(USER)).toEqual(marker);
    const oldRow = replaced.list.devices.find(
      (d) => d.deviceId === old.deviceId
    ) as { pq?: { mlKemKeyHash: Uint8Array } | null } | undefined;
    const approved = await approveAs(lost, replaced);
    expect(approved.deviceStatus).toBe('certified');
    expect(approved.unlocked).toBe(true);
    expect(approved.device?.deviceId).toBe(fresh.deviceId);
    const own = (await lost.pqKeys!.loadKeys(USER))!;
    expect(own.deviceId).toBe(fresh.deviceId);
    const rows = approved.list.devices as readonly {
      deviceId: string;
      pq?: { mlKemKeyHash: Uint8Array } | null;
    }[];
    expect(
      toHex(rows.find((d) => d.deviceId === fresh.deviceId)!.pq!.mlKemKeyHash)
    ).toBe(toHex(await pqPublicKeyHash('ML-KEM-768', own.mlKemPublicKey)));
    // The old id still holds the keys it was certified with.
    expect(
      toHex(rows.find((d) => d.deviceId === old.deviceId)!.pq!.mlKemKeyHash)
    ).toBe(toHex(oldRow!.pq!.mlKemKeyHash));
    // The usual removal takes the old entry out.
    const removed = ready(
      await removeDevice(
        lost,
        approved,
        old.deviceId,
        new Uint8Array(f.recovery.secret)
      )
    );
    expect(removed.list.devices.some((d) => d.deviceId === old.deviceId)).toBe(
      false
    );
    expect(removed.unlocked).toBe(true);
  });

  it('refuses to replace a device that still holds its keys', async () => {
    const f = await switchedByPage();
    const laptop = ready(await loadEncryption(f.laptop));
    await expect(
      replaceThisDevice(f.laptop, laptop, 'Laptop')
    ).rejects.toMatchObject({ code: 'invalid-request' });
    expect((await f.laptop.store.loadDevice(USER))?.deviceId).toBe(
      f.device.deviceId
    );
  });
});

describe('review fixes on #2664 (#2618)', () => {
  /** A phone's request certified by the laptop, whose grant never left. */
  async function certifiedWithoutGrant(options: { staleView?: boolean } = {}) {
    const f = await switchedByPage();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const asking = await requestApproval(phone, null, 'Phone');
    if (asking.step !== 'waiting') throw new Error(asking.step);
    // What the phone's Settings showed before the certification landed.
    const stale = options.staleView ? ready(await loadEncryption(phone)) : null;
    const laptop = ready(await loadEncryption(f.laptop));
    await expect(
      approveDevice(
        {
          ...f.laptop,
          api: {
            ...f.laptop.api,
            completeApproval: async () => {
              throw new TypeError('Failed to fetch');
            }
          }
        },
        laptop,
        await f.laptop.api.getApproval(asking.approval.id),
        { kind: 'scan', code: asking.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    ).rejects.toThrow('Failed to fetch');
    lockAccount(USER);
    return { f, phone, asking, stale };
  }

  it('1. keeps the mark when a recovery key from a stale view loses to the certification', async () => {
    const r = await certifiedWithoutGrant({ staleView: true });
    expect(r.stale!.deviceStatus).toBe('pending');
    expect(awaitingApprovalGrant(r.stale!)).toBe(false);
    await expect(
      enrollWithRecoveryKey(
        r.phone,
        r.stale!,
        new Uint8Array(r.f.recovery.secret),
        'Phone'
      )
    ).rejects.toThrow();
    expect((await r.phone.store.loadDevice(USER))?.awaitingGrant).toBe(true);
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(r.phone));
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(unlockedAccount(USER)).toBeUndefined();
    expect(await r.phone.contactPins!.readList(USER)).toBeNull();
    // From the fresh view the recovery key enrolls it, with no new entry.
    const appends = r.f.srv.appends.length;
    const after = ready(
      await enrollWithRecoveryKey(
        r.phone,
        reloaded,
        new Uint8Array(r.f.recovery.secret),
        'Phone'
      )
    );
    expect(after.unlocked).toBe(true);
    expect(r.f.srv.appends).toHaveLength(appends);
  });

  it('2. keeps a request from a build before the mark waiting for its grant', async () => {
    const r = await certifiedWithoutGrant();
    // As the previous build stored it: no `awaitingGrant` field.
    const { awaitingGrant: _, ...legacy } =
      (await r.phone.store.loadDevice(USER))!;
    await r.phone.store.saveDevice(legacy);
    const reloaded = ready(await loadEncryption(r.phone));
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(awaitingApprovalGrant(reloaded)).toBe(true);
    // Withdrawing the request records the wait instead of dropping it.
    await cancelApprovalRequest(r.phone);
    expect((await r.phone.store.loadDevice(USER))?.awaitingGrant).toBe(true);
    lockAccount(USER);
    const after = ready(await loadEncryption(r.phone));
    expect(after.deviceStatus).toBe('pending');
    expect(after.unlocked).toBe(false);
  });

  it('4. refuses to make new PQ keys under an id an approver certified since the view loaded', async () => {
    const r = await certifiedWithoutGrant({ staleView: true });
    const lost: E2eeContext = { ...r.phone, pqKeys: memoryPqKeyStore() };
    await expect(requestApproval(lost, r.stale, 'Phone')).rejects.toMatchObject(
      { code: 'key-mismatch' }
    );
    expect(await lost.pqKeys!.loadKeys(USER)).toBeNull();
    expect((await r.f.laptop.api.listApprovals()).approvals).toHaveLength(0);
  });

  it('5. does not relock a device another tab finished, from a stale pending view', async () => {
    const r = await certifiedWithoutGrant();
    const pendingView = ready(await loadEncryption(r.phone));
    expect(pendingView.deviceStatus).toBe('pending');
    // Tab B: the laptop sends the grant again and the phone completes.
    const laptop = ready(await loadEncryption(r.f.laptop));
    await approveDevice(
      r.f.laptop,
      laptop,
      await r.f.laptop.api.getApproval(r.asking.approval.id),
      { kind: 'scan', code: r.asking.scanCode },
      new Uint8Array(r.f.recovery.secret)
    );
    lockAccount(USER);
    const done = await advanceApprovalAsNewDevice(r.phone);
    if (done.step !== 'done') throw new Error(done.step);
    // Tab A, still showing the pending view, asks again.
    const again = await requestApproval(r.phone, pendingView, 'Phone');
    expect(again.step).toBe('waiting');
    expect((await r.phone.store.loadDevice(USER))?.awaitingGrant).toBe(false);
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(r.phone));
    expect(reloaded.deviceStatus).toBe('certified');
    expect(reloaded.unlocked).toBe(true);
  });

  /** A Mac certified with Keychain PQ keys at its in-place upgrade. */
  async function upgradedMac() {
    const keychain = fakeKeychainHost({ pq: true });
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    const locked = ready(await loadEncryption(mac));
    const upgraded = ready(
      await enrollWithRecoveryKey(
        mac,
        locked,
        new Uint8Array(f.recovery.secret),
        'Mac'
      )
    );
    expect(isPqPendingDevice(upgraded)).toBe(false);
    const device = (await mac.store.loadDevice(USER))!;
    const remove = vi.spyOn(keychain.host, 'remove');
    // IndexedDB's cache of the PQ public keys is gone.
    const cacheLost: E2eeContext = { ...mac, pqKeys: memoryPqKeyStore() };
    lockAccount(USER);
    return { f, keychain, device, remove, cacheLost };
  }

  it('3. rebuilds a lost desktop cache from the Keychain instead of replacing the device', async () => {
    const m = await upgradedMac();
    const locked = ready(await loadEncryption(m.cacheLost));
    expect(locked.unlocked).toBe(false);
    expect(await checkPqDeviceKeys(m.cacheLost, locked)).toBe('restored');
    expect(await pqDeviceKeysLost(m.cacheLost, locked)).toBe(false);
    await expect(
      replaceThisDevice(m.cacheLost, locked, 'Mac')
    ).rejects.toMatchObject({ code: 'invalid-request' });
    expect(m.remove).not.toHaveBeenCalled();
    expect((await m.cacheLost.store.loadDevice(USER))?.deviceId).toBe(
      m.device.deviceId
    );
    // The reload opens K₂ by device through the host.
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(m.cacheLost));
    expect(reloaded.unlocked).toBe(true);
    expect(unlockedByCredentialOnly(reloaded)).toBe(false);
  });

  it('3. stops the Keychain probe at a lock, before it rebuilds the cache (#2646)', async () => {
    const m = await upgradedMac();
    const locked = ready(await loadEncryption(m.cacheLost));
    let ended = false;
    const probe = m.keychain.host.pqPublicKeys!.bind(m.keychain.host);
    // The session ends while the host answers.
    m.keychain.host.pqPublicKeys = async (keyId, guard) => {
      const keys = await probe(keyId, guard);
      ended = true;
      return keys;
    };
    const guarded: E2eeContext = {
      ...m.cacheLost,
      assertActive: () => {
        if (ended) throw new Error('The encryption session ended.');
      }
    };
    await expect(checkPqDeviceKeys(guarded, locked)).rejects.toThrow(
      'session ended'
    );
    expect(await m.cacheLost.pqKeys!.loadKeys(USER)).toBeNull();
    // Unlocked again, the same check rebuilds it.
    m.keychain.host.pqPublicKeys = probe;
    expect(await checkPqDeviceKeys(m.cacheLost, locked)).toBe('restored');
    expect(await m.cacheLost.pqKeys!.loadKeys(USER)).not.toBeNull();
  });

  it('3. keeps the old Keychain item through a replacement until its entry is removed', async () => {
    const m = await upgradedMac();
    // The Keychain lost the PQ keys too: the loss is real.
    m.keychain.pq.clear();
    const oldKeyId = keychainKeyIdOf(m.device)!;
    const locked = ready(await loadEncryption(m.cacheLost));
    expect(await checkPqDeviceKeys(m.cacheLost, locked)).toBe('lost');
    const replaced = ready(await replaceThisDevice(m.cacheLost, locked, 'Mac'));
    const fresh = (await m.cacheLost.store.loadDevice(USER))!;
    expect(fresh.deviceId).not.toBe(m.device.deviceId);
    expect(fresh.replacedKeychainKeyId).toBe(oldKeyId);
    expect(m.remove).not.toHaveBeenCalledWith(oldKeyId);
    // Certified by the recovery key, the old row still listed: kept.
    const enrolled = ready(
      await enrollWithRecoveryKey(
        m.cacheLost,
        replaced,
        new Uint8Array(m.f.recovery.secret),
        'Mac'
      )
    );
    expect(enrolled.deviceStatus).toBe('certified');
    expect(enrolled.unlocked).toBe(true);
    expect(m.remove).not.toHaveBeenCalledWith(oldKeyId);
    // Once the old entry is removed, the next load lets its keys go.
    const removed = ready(
      await removeDevice(
        m.cacheLost,
        enrolled,
        m.device.deviceId,
        new Uint8Array(m.f.recovery.secret)
      )
    );
    expect(
      removed.list.devices.some((d) => d.deviceId === m.device.deviceId)
    ).toBe(false);
    await vi.waitFor(() => expect(m.remove).toHaveBeenCalledWith(oldKeyId));
    await vi.waitFor(async () =>
      expect(
        (await m.cacheLost.store.loadDevice(USER))?.replacedKeychainKeyId
      ).toBeNull()
    );
  });
});

describe('re-check fixes on #2664 (#2618)', () => {
  /** The laptop certifies `asking` and loses its connection before the grant. */
  async function certifyWithoutGrant(
    f: Awaited<ReturnType<typeof switchedByPage>>,
    approvalId: string,
    scanCode: string
  ) {
    const laptop = ready(await loadEncryption(f.laptop));
    await expect(
      approveDevice(
        {
          ...f.laptop,
          api: {
            ...f.laptop.api,
            completeApproval: async () => {
              throw new TypeError('Failed to fetch');
            }
          }
        },
        laptop,
        await f.laptop.api.getApproval(approvalId),
        { kind: 'scan', code: scanCode },
        new Uint8Array(f.recovery.secret)
      )
    ).rejects.toThrow('Failed to fetch');
  }

  it('1. counts no unverified approval wrap as enrolment: a replacement stays pending until its grant', async () => {
    const { f, lost, locked } = await lostPqStore();
    const replaced = ready(await replaceThisDevice(lost, locked, 'Phone'));
    const fresh = (await lost.store.loadDevice(USER))!;
    expect(fresh.awaitingGrant).toBe(true);
    // The server shows an `account-key-approval` wrap for the new id that
    // no verified entry backs.
    f.srv.rewrite = (response) => {
      const copy = structuredClone(response);
      copy.current!.wraps.push({
        ...copy.current!.wraps[0]!,
        purpose: 'account-key-approval',
        targetId: fresh.deviceId
      });
      return copy;
    };
    const asking = await requestApproval(lost, replaced, 'Phone');
    if (asking.step !== 'waiting') throw new Error(asking.step);
    expect((await lost.store.loadDevice(USER))?.awaitingGrant).toBe(true);
    f.srv.rewrite = null;
    await certifyWithoutGrant(f, asking.approval.id, asking.scanCode);
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(lost));
    expect(
      reloaded.list.devices.some((d) => d.deviceId === fresh.deviceId)
    ).toBe(true);
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(awaitingApprovalGrant(reloaded)).toBe(true);
    expect(unlockedAccount(USER)).toBeUndefined();
  });

  it("2. a credential from a stale view of a replaced device leaves the replacement's mark", async () => {
    const f = await switchedByPage();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const first = await requestApproval(phone, null, 'Phone');
    if (first.step !== 'waiting') throw new Error(first.step);
    await certifyWithoutGrant(f, first.approval.id, first.scanCode);
    lockAccount(USER);
    // Tab A shows device A listed and waiting for its grant.
    const viewA = ready(await loadEncryption(phone));
    expect(awaitingApprovalGrant(viewA)).toBe(true);
    const deviceA = viewA.device!;
    // Tab B: A's PQ keys are gone, so it is replaced by B, which is
    // certified in turn without a grant.
    const lost: E2eeContext = { ...phone, pqKeys: memoryPqKeyStore() };
    expect(await checkPqDeviceKeys(lost, viewA)).toBe('lost');
    const replaced = ready(await replaceThisDevice(lost, viewA, 'Phone'));
    const second = await requestApproval(lost, replaced, 'Phone');
    if (second.step !== 'waiting') throw new Error(second.step);
    await certifyWithoutGrant(f, second.approval.id, second.scanCode);
    const deviceB = (await lost.store.loadDevice(USER))!;
    expect(deviceB.deviceId).not.toBe(deviceA.deviceId);
    expect(deviceB.awaitingGrant).toBe(true);
    // Tab A enters the recovery key on its view of A.
    await expect(
      enrollWithRecoveryKey(
        lost,
        viewA,
        new Uint8Array(f.recovery.secret),
        'Phone'
      )
    ).rejects.toMatchObject({ code: 'invalid-request' });
    const after = (await lost.store.loadDevice(USER))!;
    expect(after.deviceId).toBe(deviceB.deviceId);
    expect(after.awaitingGrant).toBe(true);
    expect(after.approval?.id).toBe(second.approval.id);
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(lost));
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(awaitingApprovalGrant(reloaded)).toBe(true);
  });

  it('3. a certification that lands after the re-read, under PQ keys since lost, routes to "Replace this device"', async () => {
    const f = await switchedByPage();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const first = await requestApproval(phone, null, 'Phone');
    if (first.step !== 'waiting') throw new Error(first.step);
    const view = ready(await loadEncryption(phone));
    // The laptop answers the first request; its certification is still in
    // flight (and its grant will be lost) when the phone asks again.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached = false;
    let landed!: () => void;
    const appended = new Promise<void>((resolve) => (landed = resolve));
    const inFlight = approveDevice(
      {
        ...f.laptop,
        api: {
          ...f.laptop.api,
          appendDeviceList: async (input) => {
            reached = true;
            await gate;
            try {
              return await f.laptop.api.appendDeviceList(input);
            } finally {
              landed();
            }
          },
          completeApproval: async () => {
            throw new TypeError('Failed to fetch');
          }
        }
      },
      ready(await loadEncryption(f.laptop)),
      await f.laptop.api.getApproval(first.approval.id),
      { kind: 'scan', code: first.scanCode },
      new Uint8Array(f.recovery.secret)
    ).catch((error: unknown) => error);
    await vi.waitFor(() => expect(reached).toBe(true));
    // The phone asks again with its PQ key store gone. The certification
    // lands after it read the list, withdrew the first request and made
    // new PQ keys: the worst case for any check before the request.
    const lost: E2eeContext = {
      ...phone,
      pqKeys: memoryPqKeyStore(),
      api: {
        ...phone.api,
        createApproval: async (input) => {
          release();
          await appended;
          return phone.api.createApproval(input);
        }
      }
    };
    const second = await requestApproval(lost, view, 'Phone');
    if (second.step !== 'waiting') throw new Error(second.step);
    expect(await inFlight).toBeInstanceOf(Error);
    const device = (await lost.store.loadDevice(USER))!;
    // Listed with the first request's PQ keys, which this browser lost.
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(lost));
    expect(
      reloaded.list.devices.some((d) => d.deviceId === device.deviceId)
    ).toBe(true);
    expect(reloaded.deviceStatus).toBe('pending');
    expect(reloaded.unlocked).toBe(false);
    expect(await checkPqDeviceKeys(lost, reloaded)).toBe('lost');
    // The laptop cannot certify other PQ keys under the listed id.
    const laptop = ready(await loadEncryption(f.laptop));
    const appends = f.srv.appends.length;
    await expect(
      approveDevice(
        f.laptop,
        laptop,
        await f.laptop.api.getApproval(second.approval.id),
        { kind: 'scan', code: second.scanCode },
        new Uint8Array(f.recovery.secret)
      )
    ).rejects.toThrow();
    expect(f.srv.appends).toHaveLength(appends);
    // Asking again is refused; replacing the device recovers it.
    await expect(
      requestApproval(lost, reloaded, 'Phone')
    ).rejects.toMatchObject({ code: 'key-mismatch' });
    const replaced = ready(await replaceThisDevice(lost, reloaded, 'Phone'));
    const fresh = (await lost.store.loadDevice(USER))!;
    expect(fresh.deviceId).not.toBe(device.deviceId);
    expect(fresh.awaitingGrant).toBe(true);
    const third = await requestApproval(lost, replaced, 'Phone');
    if (third.step !== 'waiting') throw new Error(third.step);
    await approveDevice(
      f.laptop,
      ready(await loadEncryption(f.laptop)),
      await f.laptop.api.getApproval(third.approval.id),
      { kind: 'scan', code: third.scanCode },
      new Uint8Array(f.recovery.secret)
    );
    lockAccount(USER);
    const done = await advanceApprovalAsNewDevice(lost);
    if (done.step !== 'done') throw new Error(done.step);
    expect(ready(done.state).deviceStatus).toBe('certified');
    expect(ready(done.state).unlocked).toBe(true);
  });

  it("the user's reset after a replacement removes the old Keychain item it kept, with the device (#2660)", async () => {
    const keychain = fakeKeychainHost({ pq: true });
    const f = await fixture({ announce: false, keychain: keychain.host });
    const preFloor = await f.srv.real.account();
    await commit(f);
    lockAccount(USER);
    const mac: E2eeContext = { ...f.laptop, pqKeys: memoryPqKeyStore() };
    ready(
      await enrollWithRecoveryKey(
        mac,
        ready(await loadEncryption(mac)),
        new Uint8Array(f.recovery.secret),
        'Mac'
      )
    );
    const old = (await mac.store.loadDevice(USER))!;
    // Keychain and cache both lost the PQ keys: replaced, old item kept.
    keychain.pq.clear();
    const lost: E2eeContext = { ...mac, pqKeys: memoryPqKeyStore() };
    lockAccount(USER);
    ready(
      await replaceThisDevice(lost, ready(await loadEncryption(lost)), 'Mac')
    );
    const fresh = (await lost.store.loadDevice(USER))!;
    const oldKeyId = keychainKeyIdOf(old)!;
    const freshKeyId = keychainKeyIdOf(fresh)!;
    expect(fresh.replacedKeychainKeyId).toBe(oldKeyId);
    const remove = vi.spyOn(keychain.host, 'remove');
    // The server then shows a list this browser's trust refuses, and the
    // user confirms the reset before the old entry was ever removed.
    f.srv.replay = preFloor;
    const state = await loadEncryption(lost);
    expect(state.kind).toBe('fork');
    const offer = await earlierAccountTrustOffer(lost, state);
    expect(offer).not.toBeNull();
    await forgetEarlierAccountTrust(lost, offer!);
    expect(await lost.store.loadDevice(USER)).toBeNull();
    expect(remove).toHaveBeenCalledWith(oldKeyId);
    expect(remove).toHaveBeenCalledWith(freshKeyId);
  });

  it('4. refuses a request on a list older than the pin, leaving the mark and the request alone', async () => {
    const f = await switchedByPage();
    const older = await f.srv.real.account();
    // The list moves on: a phone is approved.
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const asking = await requestApproval(phone, null, 'Phone');
    if (asking.step !== 'waiting') throw new Error(asking.step);
    await approveDevice(
      f.laptop,
      ready(await loadEncryption(f.laptop)),
      await f.laptop.api.getApproval(asking.approval.id),
      { kind: 'scan', code: asking.scanCode },
      new Uint8Array(f.recovery.secret)
    );
    // The laptop asks another device to confirm its contacts head, then a
    // stale tab asks again while the server replays the older list.
    const view = ready(await loadEncryption(f.laptop));
    const open = await requestApproval(f.laptop, view, 'Laptop');
    if (open.step !== 'waiting') throw new Error(open.step);
    const before = (await f.laptop.store.loadDevice(USER))!;
    expect(before.awaitingGrant).toBe(false);
    const pin = await f.laptop.store.loadPin(USER);
    f.srv.replay = older;
    // A rollback past the pin (here a downgrade below the floor it carries).
    await expect(requestApproval(f.laptop, view, 'Laptop')).rejects.toThrow(
      'The server showed'
    );
    const after = (await f.laptop.store.loadDevice(USER))!;
    expect(after.awaitingGrant).toBe(false);
    expect(after.approval?.id).toBe(open.approval.id);
    expect(await f.laptop.store.loadPin(USER)).toEqual(pin);
    expect(
      (await f.laptop.api.listApprovals()).approvals.map((a) => a.id)
    ).toEqual([open.approval.id]);
    f.srv.replay = null;
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(f.laptop));
    expect(reloaded.deviceStatus).toBe('certified');
    expect(reloaded.unlocked).toBe(true);
  });
});

describe('a certified device asking to confirm its contacts head (#2664 final re-check)', () => {
  /** The laptop, certified, has its device unlocking and no request open. */
  async function certified() {
    const f = await switchedByPage();
    const view = ready(await loadEncryption(f.laptop));
    const before = (await f.laptop.store.loadDevice(USER))!;
    expect(before.awaitingGrant).not.toBe(true);
    expect(before.approval).toBeNull();
    return { f, view, before };
  }

  async function stillUnlocks(f: Awaited<ReturnType<typeof switchedByPage>>) {
    lockAccount(USER);
    const reloaded = ready(await loadEncryption(f.laptop));
    expect(reloaded.deviceStatus).toBe('certified');
    expect(reloaded.unlocked).toBe(true);
  }

  it('refuses the request when the account read omits the current identity, leaving the mark alone', async () => {
    const { f, view, before } = await certified();
    f.srv.rewrite = (response) => ({ ...response, current: null });
    await expect(requestApproval(f.laptop, view, 'Laptop')).rejects.toThrow(
      'The server showed no device list'
    );
    expect(await f.laptop.store.loadDevice(USER)).toEqual(before);
    expect((await f.laptop.api.listApprovals()).approvals).toHaveLength(0);
    f.srv.rewrite = null;
    await stillUnlocks(f);
  });

  it('keeps the mark when this browser kept its pin but lost its floor marker', async () => {
    const { f, view } = await certified();
    // localStorage cleared: the marker is gone, the IndexedDB pin stays.
    const pin = await f.laptop.store.loadPin(USER);
    expect(pin).not.toBeNull();
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    const asking = await requestApproval(f.laptop, view, 'Laptop');
    expect(asking.step).toBe('waiting');
    const after = (await f.laptop.store.loadDevice(USER))!;
    expect(after.awaitingGrant).toBe(false);
    // Cancelling the request keeps it unmarked too.
    await cancelApprovalRequest(f.laptop);
    expect((await f.laptop.store.loadDevice(USER))?.awaitingGrant).toBe(false);
    await stillUnlocks(f);
  });
});

describe('a lock at every primitive of a migration or historical unlock (#2618)', () => {
  class Locked extends Error {}
  class Blocked extends Error {}

  it('migrates a credential, locked at each primitive before the append', async () => {
    const f = await switched();
    let locked = false;
    // The append is where the operation commits: an unlocked run stops
    // there, so every run starts from the same account.
    const api = Object.create(f.laptop.api, {
      appendDeviceList: {
        value: async () => {
          throw new Blocked('The test blocks the append.');
        }
      }
    }) as E2eeApi;
    const appends = f.srv.appends.length;
    const report = await everyLockPoint({
      lock: () => {
        locked = true;
      },
      reset: () => {
        locked = false;
      },
      isLockError: (error) => error instanceof Locked,
      isBoundary: (error) => error instanceof Blocked,
      run: () =>
        migratePqCredential({
          ctx: {
            ...f.laptop,
            api,
            assertActive: () => {
              if (locked) throw new Locked('The encryption session ended.');
            }
          },
          account: f.account,
          migrated: f.recoveryCredential(),
          credential: {
            kind: 'passkey',
            targetId: OLD,
            secret: passkeySecret(OLD)
          }
        })
    });
    // The migrated credential's open, the new ML-KEM key, the older
    // passkey's target, the entry's signature, three seals and a wrap.
    expect(report.primitives).toHaveLength(80);
    expect(f.srv.appends).toHaveLength(appends);
  });

  it('opens K₁ by the historical unlock, locked at each of its primitives', async () => {
    const f = await switched();
    const report = await everyLockPoint({
      // Its guard is the session as the unlock starts.
      guardFromStart: true,
      lock: () => lockAccount(USER),
      reset: () => undefined,
      isLockError: (error) =>
        error instanceof DOMException &&
        error.name === 'AbortError' &&
        /session ended/.test(error.message),
      run: () =>
        openHistoricalAccount(f.laptop, f.account, {
          kind: 'passkey',
          targetId: OLD,
          secret: passkeySecret(OLD)
        })
    });
    // The floor's wrap hash, the target's unwrap and check, the ECDH
    // import, the Seal 1 open and the commitment.
    expect(report.primitives).toHaveLength(14);
    forgetHistoricalAccount(USER);
  });
});

describe('key work that continues after a lock (#2646 final re-check)', () => {
  class Locked extends Error {}
  class Blocked extends Error {}
  /** The error, or the one a refused commit reports as its cause. */
  const is =
    (type: new (...args: never[]) => Error) =>
    (error: unknown): boolean =>
      error instanceof type ||
      (error instanceof Error && error.cause instanceof type);

  it('1. the switch stages no key after a lock: locked at each primitive before the append', async () => {
    // No device announced, and none served: the device announcements'
    // signatures (public data, verified without the guard) are not read,
    // so every primitive counted opens, makes or uses a key.
    const f = await fixture({ announce: false });
    f.srv.rewrite = (response) => {
      const { pq: _, ...current } = response.current! as NonNullable<
        E2eeAccountResponse['current']
      > & { pq?: unknown };
      return { ...response, current };
    };
    let locked = false;
    const api = Object.create(f.laptop.api, {
      appendDeviceList: {
        value: async () => {
          throw new Blocked('The test blocks the append.');
        }
      }
    }) as E2eeApi;
    const report = await everyLockPoint({
      lock: () => {
        locked = true;
      },
      reset: () => {
        locked = false;
      },
      isLockError: is(Locked),
      isBoundary: is(Blocked),
      run: () =>
        commit(f, {
          ctx: {
            ...f.laptop,
            api,
            assertActive: () => {
              if (locked) throw new Locked('The encryption session ended.');
            }
          }
        })
    });
    expect(report.primitives.length).toBeGreaterThan(0);
    expect(f.srv.appends).toHaveLength(0);
  });

  it('2. copies no K₁ and opens no older key once the account locks during the history read', async () => {
    const f = await switched();
    const historical = await openHistoricalAccount(f.laptop, f.account, {
      kind: 'passkey',
      targetId: OLD,
      secret: passkeySecret(OLD)
    });
    // An older account key, wrapped under K₁ in the identity generation
    // before this one: the history walk opens it with a copy of K₁.
    const k1 = await openHistoricalAccountKey(f.laptop, historical, historical);
    const older = generateSymmetricKey();
    const id = { generation: historical.generation - 1, keySequence: 0 };
    const row = {
      ...id,
      wrapped: toBase64Url(
        await wrapKey(k1, older, {
          purpose: 'previous-account-key',
          userId: USER,
          ...id
        })
      )
    };
    k1.fill(0);
    let lockOnRead = false;
    const ctx: E2eeContext = {
      ...f.laptop,
      api: Object.create(f.laptop.api, {
        accountKeyHistory: {
          value: async () => {
            if (lockOnRead) lockAccount(USER);
            return { history: [row] };
          }
        }
      }) as E2eeApi
    };
    // Unlocked, the walk reaches it.
    expect(toHex(await openHistoricalAccountKey(ctx, historical, id))).toBe(
      toHex(older)
    );
    // The account locks while the history is read.
    lockOnRead = true;
    const decrypts = vi.spyOn(crypto.subtle, 'decrypt');
    const imports = vi.spyOn(crypto.subtle, 'importKey');
    try {
      await expect(
        openHistoricalAccountKey(ctx, historical, id)
      ).rejects.toThrow(/session ended/);
      expect(decrypts).not.toHaveBeenCalled();
      expect(imports).not.toHaveBeenCalled();
    } finally {
      decrypts.mockRestore();
      imports.mockRestore();
    }
    expect(heldHistoricalKey(USER)).toBeUndefined();
  });

  it('3. a desktop requester asks its host for no post-quantum keys after a sign-out', async () => {
    const keychain = fakeKeychainHost({ pq: true });
    const f = await fixture({ announce: false, keychain: keychain.host });
    await commit(f);
    lockAccount(USER);
    // A second Mac of the account, which has seen the floor.
    const pqKeys = memoryPqKeyStore();
    const mac: E2eeContext = {
      ...f.laptop,
      store: keychainDeviceStore(memoryDeviceStore(), keychain.host),
      contactPins: memoryContactPins(),
      pqKeys: {
        ...pqKeys,
        loadKeys: async (userId) => {
          const record = await pqKeys.loadKeys(userId);
          // Sign-out starts while the PQ key cache is read.
          beginKeySessionTeardown();
          return record;
        }
      }
    };
    const created = keychain.calls.createPq;
    await expect(requestApproval(mac, null, 'Mac')).rejects.toThrow(
      /session ended/
    );
    expect(keychain.calls.createPq).toBe(created);
    expect(await pqKeys.loadKeys(USER)).toBeNull();
    expect((await f.laptop.api.listApprovals()).approvals).toHaveLength(0);
  });

  it('3. a requester makes no second device key, and keeps no Keychain keys, once the session ends (#2776 review 1)', async () => {
    const f = await switched();
    lockAccount(USER);
    // A browser: the session ends while its ECDSA pair is generated.
    const browser: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      pqKeys: memoryPqKeyStore(),
      contactPins: memoryContactPins()
    };
    const subtle = crypto.subtle;
    const generateKey = subtle.generateKey.bind(subtle) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const generated = vi.spyOn(subtle, 'generateKey').mockImplementation(((
      ...args: unknown[]
    ) => {
      beginKeySessionTeardown();
      return generateKey(...args);
    }) as typeof subtle.generateKey);
    try {
      await expect(requestApproval(browser, null, 'Phone')).rejects.toThrow(
        /session ended/
      );
      // The unlock pair was never started.
      expect(generated).toHaveBeenCalledTimes(1);
    } finally {
      generated.mockRestore();
    }
    expect(await browser.store.loadDevice(USER)).toBeNull();

    // A Mac: no command is dispatched once the guard fails, and keys the
    // host made as the session ended are removed again.
    allowKeySession(getKeySessionRevision());
    const keychain = fakeKeychainHost();
    const create = vi.spyOn(keychain.host, 'create');
    const remove = vi.spyOn(keychain.host, 'remove');
    const make = createKeychainDeviceKeys(keychain.host);
    await expect(
      make({
        assertActive: () => {
          throw new Error('The encryption session ended.');
        }
      })
    ).rejects.toThrow('session ended');
    expect(create).not.toHaveBeenCalled();
    let ended = false;
    create.mockImplementation(async (guard) => {
      guard?.();
      const made = await fakeKeychainHost().host.create();
      ended = true;
      return made;
    });
    await expect(
      make({
        assertActive: () => {
          if (ended) throw new Error('The encryption session ended.');
        }
      })
    ).rejects.toThrow('session ended');
    expect(create).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('3. a requester stores no post-quantum key record once the session ends as it writes (#2776 review 2)', async () => {
    const f = await switched();
    lockAccount(USER);
    const pqKeys = memoryPqKeyStore();
    const phone: E2eeContext = {
      ...f.laptop,
      store: memoryDeviceStore(),
      contactPins: memoryContactPins(),
      pqKeys: {
        ...pqKeys,
        replaceKeysIfCurrent: (expected, next, assertActive) => {
          // Sign-out starts while the write waits for its read.
          beginKeySessionTeardown();
          return pqKeys.replaceKeysIfCurrent(expected, next, assertActive);
        }
      }
    };
    await expect(requestApproval(phone, null, 'Phone')).rejects.toThrow(
      /session ended/
    );
    expect(await pqKeys.loadKeys(USER)).toBeNull();
    expect((await f.laptop.api.listApprovals()).approvals).toHaveLength(0);
  });
});
