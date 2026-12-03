/**
 * ADR-024 stage (b), wave 4B: the commit phase of the per-account switch,
 * per-credential migration, the historical unlock and anti-downgrade on the
 * client. A classical account is set up against the real Worker; the
 * version 4 appends then go to a thin in-memory layer that stores what the
 * stage (b) Worker would (waves 3A and 3B own the real routes), so these
 * tests exercise exactly what the client writes and accepts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  accountKeyCommitment,
  accountKeySequences,
  fromBase64Url,
  generateRecoveryKey,
  generateSymmetricKey,
  publicKeyHash,
  toBase64Url,
  toHex,
  wrapKey
} from '@openzcad/crypto';
import {
  SEAL_VERSION_2,
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  pqPublicKeyHash,
  signPqKeyAnnouncement
} from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountKeyHistoryRecord,
  E2eeAccountResponse,
  E2eeAppendDeviceListRequest
} from '@openzcad/shared';
import { admitDevelopmentE2eeWrite } from '../apps/web/worker/e2eeWriteAuthorization';
import { handleE2eeRequest } from '../apps/web/worker/e2ee';
import {
  addPasskey,
  loadEncryption,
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
import { memoryDeviceStore } from '../apps/web/src/lib/e2ee/deviceStore';
import {
  allowKeySession,
  getKeySessionRevision
} from '../apps/web/src/lib/e2ee/keySession';
import {
  localStoragePqFloorMarkers,
  PqDowngradeError,
  setPqFloorMarkersForTesting,
  type PqFloorMarkerStore
} from '../apps/web/src/lib/e2ee/pqFloorMarker';
import {
  CONTACTS_CONFLICT_CODE,
  commitPqSwitch,
  historicalProjectKeys,
  migratePqCredential,
  openHistoricalAccount,
  openHistoricalAccountKey,
  openTargetIdentityPq,
  PqSwitchError,
  readPqAccountStatus,
  reachableFromHistorical,
  type E2eePqDeviceListAppendRequest,
  type PqContactsFence,
  type PqCredential
} from '../apps/web/src/lib/e2ee/pqSwitch';
import type { PreparedPqSwitch } from '../apps/web/src/lib/e2ee/pqSwitchPrepare';
import type { PasskeySecret } from '../apps/web/src/lib/e2ee/passkeys';
import { d1Database, migratedDatabase } from './d1-sqlite';

const USER = 'user_alice';
const NOW = 1_760_000_000_000;
const KEEP = 'pk_keep';
const OLD = 'pk_old';
const passkeySecret = (id: string) =>
  new Uint8Array(32).fill(id === KEEP ? 0x72 : 0x71);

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
  contactsConflicts: number;
  snapshot: E2eeAccountResponse | null;
  history: E2eeAccountKeyHistoryRecord[];
  announcements: { deviceId: string; statement: string; signature: string }[];
  keys: { keyHash: string; record: string }[];
  appends: E2eePqDeviceListAppendRequest[];
  /** Serve this record instead (a replay). */
  replay: E2eeAccountResponse | null;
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
    account: async () =>
      withPq(srv.replay ?? srv.snapshot ?? (await srv.real.account())),
    accountKeyHistory: async () =>
      srv.snapshot
        ? { history: structuredClone(srv.history) }
        : srv.real.accountKeyHistory(),
    appendDeviceList: async (input: E2eeAppendDeviceListRequest) => {
      const request = input as E2eePqDeviceListAppendRequest;
      if (!isVersion4(request.entry) && !srv.snapshot) {
        return srv.real.appendDeviceList(input);
      }
      if (srv.contactsConflicts > 0) {
        srv.contactsConflicts--;
        throw new E2eeApiError(
          409,
          'The contacts list changed.',
          CONTACTS_CONFLICT_CODE
        );
      }
      srv.appends.push(structuredClone(request));
      srv.snapshot ??= await srv.real.account();
      if (srv.history.length === 0) {
        srv.history = (await srv.real.accountKeyHistory()).history;
      }
      const current = srv.snapshot.current!;
      const sequence = current.entries.length;
      current.entries.push({
        sequence,
        entry: request.entry,
        signature: request.signature
      });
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
      return withPq(srv.snapshot);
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
 * A classical account with a recovery key and two passkeys, whose laptop
 * announced post-quantum keys; the switch layer in front of it.
 */
async function fixture(options: { announce?: boolean } = {}) {
  const db = migratedDatabase();
  db.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).run(
    USER,
    'alice@example.com',
    '2026-10-20T00:00:00.000Z'
  );
  const srv: PqServer = {
    real: createE2eeApi(realFetcher(db)),
    pqEnabled: true,
    contactsConflicts: 0,
    snapshot: null,
    history: [],
    announcements: [],
    keys: [],
    appends: [],
    replay: null
  };
  const recovery = await generateRecoveryKey();
  const passkeys = fakePasskeys();
  const laptop: E2eeContext = {
    userId: USER,
    api: pqApi(srv),
    store: memoryDeviceStore(),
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
  let laptopPq = null;
  if (options.announce !== false) {
    const mlDsa = await generateMlDsa65KeyPair();
    const mlKem = await generateMlKem768KeyPair();
    const announcement = await signPqKeyAnnouncement(
      device.signing.privateKey,
      {
        userId: USER,
        identityKeyHash: account.list.identityKeyHash,
        deviceId: device.deviceId,
        signingKeyHash: await publicKeyHash(device.signingPublicKey),
        mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', mlDsa.publicKey),
        mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey),
        issuedAt: NOW
      }
    );
    srv.announcements.push({
      deviceId: device.deviceId,
      statement: toBase64Url(announcement.statement),
      signature: toBase64Url(announcement.signature)
    });
    srv.keys.push(
      await keyRecord(
        toBase64Url(encodePqPublicKeyRecord('ML-DSA-65', mlDsa.publicKey))
      ),
      await keyRecord(
        toBase64Url(encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey))
      )
    );
    laptopPq = { mlDsa, mlKem };
  }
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
  const fence: PqContactsFence = { head: null, recordHash: null };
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
    fence,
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
    readContactsFence: async () => f.fence,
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
    (w) => (w.purpose as string) === purpose && w.targetId === targetId
  );

async function switched() {
  const f = await fixture();
  const committed = await commit(f);
  return { ...f, committed, account: ready(committed.state) };
}

function recoveryTargetId(account: AccountView) {
  return account.list.unlockTargets.find((t) => t.kind === 'recovery-key')!
    .targetId;
}

describe('commitPqSwitch', () => {
  it('refuses while E2EE_PQ_SWITCH_ENABLED is off and writes nothing', async () => {
    const f = await fixture();
    f.srv.pqEnabled = false;
    await expect(commit(f)).rejects.toMatchObject({ code: 'disabled' });
    expect(f.srv.appends).toHaveLength(0);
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
          readContactsFence: async () => f.fence,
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
          readContactsFence: async () => f.fence,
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
    expect(wrapOf(f.srv.snapshot!, 'account-key', OLD)).toEqual(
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
    f.srv.contactsConflicts = 1;
    const fences = vi.fn(async () => f.fence);
    const tests = vi.fn(async () => f.recoveryCredential());
    await commit(f, { readContactsFence: fences, recoveryTest: tests });
    expect(fences).toHaveBeenCalledTimes(2);
    expect(tests).toHaveBeenCalledTimes(1);
    expect(f.srv.appends).toHaveLength(1);
  });

  it('gives up with contacts-conflict when the list keeps moving', async () => {
    const f = await fixture();
    f.srv.contactsConflicts = 5;
    await expect(commit(f, { contactsAttempts: 2 })).rejects.toMatchObject({
      code: 'contacts-conflict'
    });
    expect(f.srv.appends).toHaveLength(0);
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
    const f = await switched();
    (f.laptop.passkeys as ReturnType<typeof fakePasskeys>).use('pk_new');
    await expect(
      addPasskey(f.laptop, f.account, f.recovery.secret)
    ).rejects.toBeInstanceOf(PqDowngradeError);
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
      wrapOf(f.srv.snapshot!, 'account-key', OLD)!.wrapped
    );
    expect(() =>
      refuseSeal1AfterFloor(USER, f.account.list, seal1, 'account key', markers)
    ).toThrow(PqSwitchError);
  });
});
