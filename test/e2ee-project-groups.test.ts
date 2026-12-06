/**
 * Solo MLS groups for encrypted projects (ADR-024 Phase 4, slice 4-4): two
 * Node devices of one owner run the real client module
 * (`apps/web/src/lib/e2ee/projectGroups.ts`) and the in-process MLS engine
 * against the real Worker routes over SQLite with every migration applied.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import worker from '../apps/web/worker/index';
import {
  accountKeyCommitment,
  deviceListEntryHash,
  exportPublicKey,
  fromBase64Url,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  signDeviceListEntry,
  signMlsCommitSubmission,
  toBase64Url,
  toHex,
  verifyDeviceList,
  verifyMlsCommitSubmission,
  type DeviceListEntry,
  type ListedDevice,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import {
  createProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { inProcessMls } from '../packages/mls/src/test-support';
import {
  catchUpProjectGroup,
  commitProjectGroup,
  createProjectGroup,
  ProjectGroupError,
  resetEpochWrapMarkersForTests,
  createProjectGroupsApi,
  joinProjectGroup,
  projectKeyForEpoch,
  recoverProjectGroup,
  type ProjectGroupContext
} from '../apps/web/src/lib/e2ee/projectGroups';
import { MlsProjectSessions } from '../apps/web/src/lib/e2ee/mls/projectSessions';
import { createMlsLoader } from '../apps/web/src/lib/e2ee/mls/loader';
import {
  memoryMlsSessionStore,
  type MlsSessionStore
} from '../apps/web/src/lib/e2ee/mls/sessionStore';
import type { CertifyingDevice } from '../apps/web/src/lib/e2ee/mls/certify';
import {
  forgetAllProjectKeys,
  unlockedProjectKey
} from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';
import { expireOwnerSessions, racingDb, withDb } from './support/e2ee-races';
import {
  encodePqDeviceListEntry,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';

const OWNER = 'user_owner';
const OTHER = 'user_other';
const NOW = '2026-10-24T00:00:00.000Z';
const ADDED_AT = 1_700_000_000_000;

afterEach(() => {
  forgetAllProjectKeys();
  vi.useRealTimers();
});

// --- Accounts --------------------------------------------------------------

interface Account {
  userId: string;
  list: VerifiedDeviceList;
  devices: Map<string, CertifyingDevice>;
  accountKey: Uint8Array;
  /** Rows the Worker reads the device list from. */
  seed(db: DatabaseSync): void;
}

const ecdhPublic = async () =>
  exportPublicKey((await generateEncryptionKeyPair()).publicKey);

async function makeAccount(
  userId: string,
  certified: readonly string[],
  readOnly: readonly string[] = []
): Promise<Account> {
  const identity = await generateSigningKeyPair(false);
  const identityRaw = await exportPublicKey(identity.publicKey);
  const devices = new Map<string, CertifyingDevice>();
  const listed: ListedDevice[] = [];
  for (const deviceId of [...certified, ...readOnly]) {
    const signing = await generateSigningKeyPair(false);
    devices.set(deviceId, { userId, deviceId, signing });
    if (!certified.includes(deviceId)) continue;
    listed.push({
      deviceId,
      label: deviceId,
      signingKey: await exportPublicKey(signing.publicKey),
      unlockKey: await ecdhPublic(),
      addedAt: ADDED_AT
    });
  }
  const accountKey = generateSymmetricKey();
  const genesis: DeviceListEntry = {
    userId,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: ADDED_AT,
    previousIdentityKeyHash: null,
    encryptionKey: await ecdhPublic(),
    accountKeyCommitment: await accountKeyCommitment(accountKey),
    devices: listed,
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'rk_1',
        publicKey: await ecdhPublic(),
        addedAt: ADDED_AT
      }
    ],
    revoked: []
  };
  const signed = await signDeviceListEntry(identity.privateKey, genesis);
  const entryHash = toHex(await deviceListEntryHash(signed.entry));
  return {
    userId,
    list: await verifyDeviceList(identityRaw, [signed]),
    devices,
    accountKey,
    seed(db) {
      db.prepare(
        `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
         VALUES (?, 1, ?, ?)`
      ).run(userId, toBase64Url(identityRaw), NOW);
      db.prepare(
        `INSERT INTO e2ee_device_list_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         VALUES (?, 1, 0, ?, ?, ?, ?)`
      ).run(
        userId,
        toBase64Url(signed.entry),
        toBase64Url(signed.signature),
        entryHash,
        NOW
      );
    }
  };
}

let owner: Account;
let other: Account;

beforeAll(async () => {
  owner = await makeAccount(
    OWNER,
    ['owner_laptop', 'owner_desktop'],
    ['owner_tablet']
  );
  other = await makeAccount(OTHER, ['other_laptop']);
});

// --- Server ----------------------------------------------------------------

interface Server {
  db: DatabaseSync;
  env: Record<string, unknown>;
  statements: string[];
  call(
    method: string,
    path: string,
    options?: { user?: string; body?: unknown }
  ): Promise<Response>;
}

function objectBucket() {
  const objects = new Map<string, ArrayBuffer>();
  return {
    put: vi.fn(async (key: string, body: ArrayBuffer | Uint8Array) => {
      objects.set(key, new Uint8Array(body).slice().buffer);
    }),
    get: vi.fn(async (key: string) => {
      const body = objects.get(key);
      return body
        ? { arrayBuffer: async () => body.slice(0), size: body.byteLength }
        : null;
    }),
    head: vi.fn(async (key: string) => {
      const body = objects.get(key);
      return body ? { size: body.byteLength } : null;
    }),
    delete: vi.fn(async (key: string | string[]) => {
      for (const item of typeof key === 'string' ? [key] : key)
        objects.delete(item);
    }),
    list: vi.fn(async ({ prefix = '' }: { prefix?: string } = {}) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false
    }))
  };
}

let projects = 0;

function newServer(
  db: DatabaseSync = migratedDatabase(),
  extraEnv: Record<string, unknown> = {}
): Server {
  for (const user of [OWNER, OTHER]) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)'
    ).run(user, NOW);
  }
  owner.seed(db);
  other.seed(db);
  const statements: string[] = [];
  const bucket = objectBucket();
  const room = vi.fn(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
  );
  const env: Record<string, unknown> = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: sqliteD1(db, { onStatement: (sql) => statements.push(sql) }),
    PROJECT_STORAGE: bucket,
    ARTIFACTS: bucket,
    PROJECT_SHARING_ENABLED: 'true',
    PROJECT_PERSONAL_SYNC_ENABLED: 'true',
    PROJECT_ROOM: { getByName: vi.fn(() => ({ fetch: room })) },
    E2EE_KEYS_ENABLED: 'true',
    E2EE_PROJECTS_ENABLED: 'true',
    ...extraEnv
  };
  const call: Server['call'] = (method, path, options = {}) =>
    worker.fetch(
      new Request(`https://example.com${path}`, {
        method,
        headers: {
          'x-openzcad-development-user': options.user ?? OWNER,
          ...(options.body === undefined
            ? {}
            : { 'content-type': 'application/json' })
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) })
      }),
      env
    );
  return { db, env, statements, call };
}

/** No API path creates a format-2 project yet (slice 4-5): seed one. */
function seedProject(
  srv: Server,
  userId = OWNER,
  storageFormat: 1 | 2 = 2
): string {
  const id = `proj_groups_${++projects}`;
  srv.db
    .prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
       VALUES (?, ?, 'Encrypted project', ?, ?, ?)`
    )
    .run(
      id,
      userId,
      storageFormat === 2 ? 'e2ee-v1:opaque' : '{}',
      NOW,
      storageFormat
    );
  return id;
}

type Hook = (
  path: string,
  init: RequestInit,
  /** A copy of the Worker's answer (after hooks only). */
  response?: Response
) => Promise<void>;

interface Device {
  ctx: ProjectGroupContext;
  sessions: MlsProjectSessions;
  store: MlsSessionStore;
  /** Runs before a request reaches the Worker. */
  before?: Hook;
  /** Runs after the Worker answered, before the device sees the answer. */
  after?: Hook;
  /** Replaces the answer the device sees. */
  rewrite?: (path: string, response: Response) => Promise<Response>;
}

/** One device: its own engine and session store over the shared server. */
function device(
  srv: Server,
  account: Account,
  deviceId: string | null,
  store: MlsSessionStore = memoryMlsSessionStore()
): Device {
  const sessions = new MlsProjectSessions(
    store,
    createMlsLoader(async () => inProcessMls())
  );
  const result = { store, sessions } as Device;
  const fetcher = async (path: string, init: RequestInit = {}) => {
    await result.before?.(path, init);
    const response = await worker.fetch(
      new Request(`https://example.com${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          'x-openzcad-development-user': account.userId
        }
      }),
      srv.env
    );
    await result.after?.(path, init, response.clone());
    return result.rewrite ? result.rewrite(path, response) : response;
  };
  result.ctx = {
    api: createProjectGroupsApi(fetcher),
    sessions,
    account: {
      userId: account.userId,
      list: account.list,
      currentAccountKey: async () => ({
        key: new Uint8Array(account.accountKey),
        generation: 1,
        keySequence: 0
      }),
      openAccountKey: async () => {
        throw new Error('no older account key in this test');
      }
    },
    device: deviceId ? account.devices.get(deviceId)! : null
  };
  return result;
}

/** A device reloaded: a new page and engine over the same storage. */
const reload = (srv: Server, account: Account, deviceId: string, old: Device) =>
  device(srv, account, deviceId, old.store);

const hex = (bytes: Uint8Array) => toHex(bytes);
const isCommitPost = (path: string, init: RequestInit) =>
  init.method === 'POST' && path.endsWith('/mls/commits');

function ref(account: Account, deviceId: string, projectId: string) {
  return { userId: account.userId, deviceId, projectId };
}

async function currentKey(
  d: Device,
  account: Account,
  deviceId: string,
  projectId: string
) {
  return hex(await d.sessions.projectKey(ref(account, deviceId, projectId)));
}

function count(srv: Server, table: string, projectId: string): number {
  return (
    srv.db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`)
      .get(projectId) as { n: number }
  ).n;
}

function groupEpoch(srv: Server, projectId: string): number {
  return (
    srv.db
      .prepare('SELECT epoch FROM e2ee_project_groups WHERE project_id = ?')
      .get(projectId) as { epoch: number }
  ).epoch;
}

const isCreatePost = (path: string, init: RequestInit) =>
  init.method === 'POST' && path.endsWith('/mls/group-info');

/** The leaf keys the server registered for one device in a project. */
function registeredLeaves(
  srv: Server,
  projectId: string,
  deviceId: string
): string[] {
  return (
    srv.db
      .prepare(
        'SELECT leaf_key FROM e2ee_project_leaves WHERE project_id = ? AND device_id = ? ORDER BY created_at, leaf_key'
      )
      .all(projectId, deviceId) as { leaf_key: string }[]
  ).map((row) => row.leaf_key);
}

/**
 * Two Commit submissions race: both read the group before either batch
 * runs, then the batches run one after the other. In 'fence' mode the
 * second batch finds the epoch fence moved, as SQLite reports it; in
 * 'constraint' mode it fails on the Commit log's (project_id, epoch)
 * primary key instead, with the error SQLite raises for that row, as a
 * store that checks the key first would answer.
 */
function raceCommitBatches(srv: Server, mode: 'fence' | 'constraint') {
  const db = srv.env.DB as D1Database;
  const held: (() => void)[] = [];
  let arrivals = 0;
  srv.env.DB = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const first = statements[0] as unknown as {
        sql: string;
        bindings: SQLInputValue[];
      };
      if (arrivals >= 2 || !/INSERT INTO e2ee_mls_commits/.test(first.sql)) {
        return db.batch(statements);
      }
      const order = arrivals++;
      await new Promise<void>((resolve) => {
        held.push(resolve);
        if (held.length === 2) for (const release of held) release();
      });
      if (order === 1 && mode === 'constraint') {
        const [projectId, epoch] = first.bindings;
        try {
          srv.db
            .prepare(
              `INSERT INTO e2ee_mls_commits (project_id, epoch, kind, message, created_at)
               VALUES (?, ?, 'commit', 'AAAA', ?)`
            )
            .run(projectId!, epoch!, NOW);
        } catch (error) {
          throw new Error(
            `D1_ERROR: ${(error as Error).message}: SQLITE_CONSTRAINT`,
            { cause: error }
          );
        }
        throw new Error('The first Commit did not land before the second.');
      }
      return db.batch(statements);
    }
  };
}

// --- Scenarios -------------------------------------------------------------

describe('solo MLS groups', () => {
  it.each([false, true])(
    'rechecks an unknown own-device leaf without admitting it from a stale directory (observer throws: %s)',
    async (observerThrows) => {
      const srv = newServer();
      const projectId = seedProject(srv);
      const laptop = device(srv, owner, 'owner_laptop');
      const desktop = device(srv, owner, 'owner_desktop');
      await createProjectGroup(laptop.ctx, projectId);
      await joinProjectGroup(desktop.ctx, projectId);
      const recheck = vi.fn(async () => {
        if (observerThrows) throw new Error('Account recheck unavailable');
      });
      // Model the directory snapshot before the sibling was certified.
      const staleList = {
        ...owner.list,
        devices: owner.list.devices.filter((d) => d.deviceId === 'owner_laptop')
      };
      laptop.ctx = {
        ...laptop.ctx,
        account: { ...laptop.ctx.account, list: staleList },
        onDeviceListChanged: recheck
      };
      await expect(
        catchUpProjectGroup(laptop.ctx, projectId)
      ).rejects.toMatchObject({
        code: 'device-unknown'
      });
      expect(recheck).toHaveBeenCalled();
      expect(
        (
          await laptop.ctx.sessions.status(
            ref(owner, 'owner_laptop', projectId)
          )
        ).epoch
      ).toBe(0);
      // Only a replacement client with the verified complete list can catch up.
      laptop.ctx = {
        ...laptop.ctx,
        account: { ...laptop.ctx.account, list: owner.list }
      };
      expect(await catchUpProjectGroup(laptop.ctx, projectId)).toEqual({
        epoch: 1,
        keyEpoch: 1
      });
    }
  );

  it('discovers member lists once per authority publication and refreshes on the next operation', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const lists = vi.fn(async () => []);
    laptop.ctx = { ...laptop.ctx, members: { lists } };

    await createProjectGroup(laptop.ctx, projectId);
    expect(lists).toHaveBeenCalledTimes(1);
    expect(lists).toHaveBeenCalledWith(projectId, undefined);

    // No cross-operation cache: a subsequent join/catch-up must discover
    // current membership again instead of inheriting the solo snapshot.
    const desktop = device(srv, owner, 'owner_desktop');
    desktop.ctx = { ...desktop.ctx, members: { lists } };
    await joinProjectGroup(desktop.ctx, projectId);
    expect(lists.mock.calls.length).toBeGreaterThan(1);
  });

  it('creates no group once the session that asked has expired', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    // Let in, then the session expires before the group's statement runs.
    const refused = await withDb(
      srv,
      racingDb(srv, 'INSERT INTO e2ee_project_groups', () =>
        expireOwnerSessions(srv)
      ),
      () => createProjectGroup(laptop.ctx, projectId)
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 401 });
    for (const table of [
      'e2ee_project_groups',
      'e2ee_project_leaves',
      'e2ee_project_keys',
      'e2ee_key_archives'
    ]) {
      expect(
        srv.db
          .prepare(`SELECT 1 FROM ${table} WHERE project_id = ?`)
          .all(projectId)
      ).toEqual([]);
    }
  });

  it('create, join by external Commit while the first device is offline, then catch up', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');

    expect(await createProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 0,
      keyEpoch: 0
    });
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(1);
    expect(count(srv, 'e2ee_project_leaves', projectId)).toBe(1);
    expect(count(srv, 'e2ee_project_keys', projectId)).toBe(2);
    expect(count(srv, 'e2ee_key_archives', projectId)).toBe(1);
    const epoch0 = await currentKey(laptop, owner, 'owner_laptop', projectId);

    // The laptop is offline from here: the desktop joins on its own.
    expect(await joinProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
    expect(
      srv.db
        .prepare(
          'SELECT epoch, kind, sender_user_id, sender_device_id FROM e2ee_mls_commits WHERE project_id = ?'
        )
        .all(projectId)
    ).toEqual([
      {
        epoch: 0,
        kind: 'external',
        sender_user_id: OWNER,
        sender_device_id: 'owner_desktop'
      }
    ]);
    // The new leaf is certified from the epoch it joined at.
    const leaves = srv.db
      .prepare(
        'SELECT device_id, certification FROM e2ee_project_leaves WHERE project_id = ? ORDER BY device_id'
      )
      .all(projectId) as { device_id: string; certification: string }[];
    expect(leaves.map((leaf) => leaf.device_id)).toEqual([
      'owner_desktop',
      'owner_laptop'
    ]);

    // The desktop reads epoch 0 back through its account-key wrap.
    forgetAllProjectKeys();
    expect(hex(await projectKeyForEpoch(desktop.ctx, projectId, 0))).toBe(
      epoch0
    );

    // The laptop comes back and processes the external Commit.
    expect(await catchUpProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
    const epoch1 = await currentKey(laptop, owner, 'owner_laptop', projectId);
    expect(await currentKey(desktop, owner, 'owner_desktop', projectId)).toBe(
      epoch1
    );
    expect(epoch1).not.toBe(epoch0);
    expect(
      hex(
        await laptop.sessions
          .epochMaterial(ref(owner, 'owner_laptop', projectId))
          .then((m) => m.epochAuthenticator)
      )
    ).toBe(
      hex(
        await desktop.sessions
          .epochMaterial(ref(owner, 'owner_desktop', projectId))
          .then((m) => m.epochAuthenticator)
      )
    );

    // Either device moves the group on; the other follows.
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    await catchUpProjectGroup(desktop.ctx, projectId);
    expect(await currentKey(desktop, owner, 'owner_desktop', projectId)).toBe(
      await currentKey(laptop, owner, 'owner_laptop', projectId)
    );
    // Every epoch's key opens from the wraps, on either device.
    forgetAllProjectKeys();
    for (const keyEpoch of [0, 1, 2]) {
      expect(
        hex(await projectKeyForEpoch(desktop.ctx, projectId, keyEpoch))
      ).toBe(hex(await projectKeyForEpoch(laptop.ctx, projectId, keyEpoch)));
    }
    // Creating a group the project already has joins it instead (a device
    // that lost its state here); the server keeps its one group.
    const groupId = srv.db
      .prepare('SELECT group_id FROM e2ee_project_groups WHERE project_id = ?')
      .get(projectId);
    const rival = device(srv, owner, 'owner_desktop');
    expect(await createProjectGroup(rival.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(
      srv.db
        .prepare(
          'SELECT group_id FROM e2ee_project_groups WHERE project_id = ?'
        )
        .all(projectId)
    ).toEqual([groupId]);
    expect(count(srv, 'e2ee_key_archives', projectId)).toBe(4);
    await catchUpProjectGroup(laptop.ctx, projectId);
    expect(await currentKey(rival, owner, 'owner_desktop', projectId)).toBe(
      await currentKey(laptop, owner, 'owner_laptop', projectId)
    );
  });

  it('refuses a duplicate epoch, and the loser rebases onto the winner', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);

    // The laptop's Commit lands between the desktop's catch-up and its send.
    let raced = false;
    desktop.before = async (path, init) => {
      if (raced || !isCommitPost(path, init)) return;
      raced = true;
      expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
        epoch: 2,
        keyEpoch: 2
      });
    };
    const posted: number[] = [];
    desktop.after = async (path, init) => {
      if (isCommitPost(path, init))
        posted.push(
          (JSON.parse(init.body as string) as { epoch: number }).epoch
        );
    };
    expect(await commitProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    // First for epoch 1 (refused: taken by the laptop), then rebuilt on 2.
    expect(posted).toEqual([1, 2]);
    const senders = srv.db
      .prepare(
        'SELECT epoch, sender_device_id FROM e2ee_mls_commits WHERE project_id = ? ORDER BY epoch'
      )
      .all(projectId);
    expect(senders).toEqual([
      { epoch: 0, sender_device_id: 'owner_desktop' },
      { epoch: 1, sender_device_id: 'owner_laptop' },
      { epoch: 2, sender_device_id: 'owner_desktop' }
    ]);
    await catchUpProjectGroup(laptop.ctx, projectId);
    expect(await currentKey(laptop, owner, 'owner_laptop', projectId)).toBe(
      await currentKey(desktop, owner, 'owner_desktop', projectId)
    );

    // On the wire: a second Commit for a taken epoch gets the winner back.
    const winner = srv.db
      .prepare(
        'SELECT message FROM e2ee_mls_commits WHERE project_id = ? AND epoch = 1'
      )
      .get(projectId) as { message: string };
    const late = await srv.call(
      'POST',
      `/api/e2ee/projects/${projectId}/mls/commits`,
      {
        body: {
          epoch: 1,
          kind: 'commit',
          deviceId: 'owner_desktop',
          message: 'AAAA',
          groupInfo: 'AAAA',
          wraps: [],
          archive: {},
          // The head the desktop built from (#913): only the epoch is taken.
          deviceList: srv.db
            .prepare(
              'SELECT generation, MAX(sequence) AS headSequence FROM e2ee_device_list_entries WHERE user_id = ? AND generation = (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)'
            )
            .get(OWNER, OWNER) as { generation: number; headSequence: number }
        }
      }
    );
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({
      code: 'EPOCH_TAKEN',
      winner: {
        epoch: 1,
        message: winner.message,
        senderDeviceId: 'owner_laptop'
      }
    });
    // Nothing moved.
    expect(groupEpoch(srv, projectId)).toBe(3);
  });

  it.each(['fence', 'constraint'] as const)(
    'answers the loser of two concurrent Commits for one epoch with EPOCH_TAKEN and the winner, and it rebases (%s)',
    async (mode) => {
      const srv = newServer();
      const projectId = seedProject(srv);
      const laptop = device(srv, owner, 'owner_laptop');
      const desktop = device(srv, owner, 'owner_desktop');
      await createProjectGroup(laptop.ctx, projectId);
      await joinProjectGroup(desktop.ctx, projectId);
      await catchUpProjectGroup(laptop.ctx, projectId);

      raceCommitBatches(srv, mode);
      const answers = new Map<string, { status: number; body: unknown }[]>();
      for (const [name, d] of [
        ['owner_laptop', laptop],
        ['owner_desktop', desktop]
      ] as const) {
        answers.set(name, []);
        d.after = async (path, init, response) => {
          if (isCommitPost(path, init))
            answers.get(name)!.push({
              status: response!.status,
              body: await response!.json()
            });
        };
      }
      const [fromLaptop, fromDesktop] = await Promise.all([
        commitProjectGroup(laptop.ctx, projectId),
        commitProjectGroup(desktop.ctx, projectId)
      ]);
      expect([fromLaptop.epoch, fromDesktop.epoch].sort()).toEqual([2, 3]);
      const [winner, loser] =
        fromLaptop.epoch === 2
          ? ['owner_laptop', 'owner_desktop']
          : ['owner_desktop', 'owner_laptop'];
      const stored = srv.db
        .prepare(
          'SELECT message FROM e2ee_mls_commits WHERE project_id = ? AND epoch = 1'
        )
        .get(projectId) as { message: string };
      expect(answers.get(winner)!.map((a) => a.status)).toEqual([200]);
      // The loser's first Commit (for epoch 1) is told who won, then its
      // rebuilt Commit for epoch 2 lands.
      const lost = answers.get(loser)!;
      expect(lost.map((a) => a.status)).toEqual([409, 200]);
      expect(lost[0]!.body).toMatchObject({
        code: 'EPOCH_TAKEN',
        winner: {
          epoch: 1,
          message: stored.message,
          senderDeviceId: winner
        }
      });
      expect(
        srv.db
          .prepare(
            'SELECT epoch, sender_device_id FROM e2ee_mls_commits WHERE project_id = ? ORDER BY epoch'
          )
          .all(projectId)
      ).toEqual([
        { epoch: 0, sender_device_id: 'owner_desktop' },
        { epoch: 1, sender_device_id: winner },
        { epoch: 2, sender_device_id: loser }
      ]);
      expect(groupEpoch(srv, projectId)).toBe(3);
      const late = winner === 'owner_laptop' ? laptop : desktop;
      await catchUpProjectGroup(late.ctx, projectId);
      expect(await currentKey(laptop, owner, 'owner_laptop', projectId)).toBe(
        await currentKey(desktop, owner, 'owner_desktop', projectId)
      );
    }
  );

  it('confirms a Commit the server accepted before a crash, after reload', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, projectId);

    // The server stores the Commit; the answer never reaches the device.
    laptop.after = async (path, init) => {
      if (isCommitPost(path, init)) throw new TypeError('connection reset');
    };
    await expect(commitProjectGroup(laptop.ctx, projectId)).rejects.toThrow(
      'connection reset'
    );
    expect(groupEpoch(srv, projectId)).toBe(1);
    const stuck = ref(owner, 'owner_laptop', projectId);
    expect((await laptop.sessions.status(stuck)).pendingCommit).toBe(true);

    const restarted = reload(srv, owner, 'owner_laptop', laptop);
    expect(await recoverProjectGroup(restarted.ctx, projectId)).toBe(
      'confirmed'
    );
    const status = await restarted.sessions.status(stuck);
    expect(status).toMatchObject({ epoch: 1, pendingCommit: false });
    forgetAllProjectKeys();
    expect(hex(await projectKeyForEpoch(restarted.ctx, projectId, 1))).toBe(
      await currentKey(restarted, owner, 'owner_laptop', projectId)
    );
    expect(await recoverProjectGroup(restarted.ctx, projectId)).toBe('none');
  });

  it('discards a pending Commit another device beat, and processes the winner', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);

    // The laptop's Commit is built and stored, then the page dies before
    // sending it; the desktop takes the epoch meanwhile.
    laptop.before = async (path, init) => {
      if (isCommitPost(path, init)) throw new TypeError('page closed');
    };
    await expect(commitProjectGroup(laptop.ctx, projectId)).rejects.toThrow(
      'page closed'
    );
    await commitProjectGroup(desktop.ctx, projectId);

    const restarted = reload(srv, owner, 'owner_laptop', laptop);
    expect(await recoverProjectGroup(restarted.ctx, projectId)).toBe(
      'discarded'
    );
    expect(await catchUpProjectGroup(restarted.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    expect(await currentKey(restarted, owner, 'owner_laptop', projectId)).toBe(
      await currentKey(desktop, owner, 'owner_desktop', projectId)
    );

    // A pending Commit nobody ruled on is sent again.
    restarted.before = async (path, init) => {
      if (isCommitPost(path, init)) {
        restarted.before = undefined;
        throw new TypeError('offline');
      }
    };
    await expect(commitProjectGroup(restarted.ctx, projectId)).rejects.toThrow(
      'offline'
    );
    const again = reload(srv, owner, 'owner_laptop', restarted);
    expect(await recoverProjectGroup(again.ctx, projectId)).toBe('resent');
    expect(groupEpoch(srv, projectId)).toBe(3);
    await catchUpProjectGroup(desktop.ctx, projectId);
    expect(await currentKey(desktop, owner, 'owner_desktop', projectId)).toBe(
      await currentKey(again, owner, 'owner_laptop', projectId)
    );
  });

  it('rebuilds a rejoin whose GroupInfo went stale, and refuses an inconsistent one', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);

    // The desktop read epoch 0's GroupInfo; the laptop commits before the
    // desktop's external Commit arrives.
    let raced = false;
    const attempts: number[] = [];
    desktop.before = async (path, init) => {
      if (!isCommitPost(path, init)) return;
      attempts.push(
        (JSON.parse(init.body as string) as { epoch: number }).epoch
      );
      if (raced) return;
      raced = true;
      await commitProjectGroup(laptop.ctx, projectId);
    };
    expect(await joinProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    expect(attempts).toEqual([0, 1]);
    await catchUpProjectGroup(laptop.ctx, projectId);
    expect(await currentKey(laptop, owner, 'owner_laptop', projectId)).toBe(
      await currentKey(desktop, owner, 'owner_desktop', projectId)
    );

    // A server whose GroupInfo lags its epoch is refused before anything is
    // built, and one serving an old GroupInfo as current fails the join.
    const late = seedProject(srv);
    const creator = device(srv, owner, 'owner_laptop');
    await createProjectGroup(creator.ctx, late);
    await commitProjectGroup(creator.ctx, late);
    srv.db
      .prepare(
        'UPDATE e2ee_project_groups SET group_info_epoch = 0 WHERE project_id = ?'
      )
      .run(late);
    const joiner = device(srv, owner, 'owner_desktop');
    await expect(joinProjectGroup(joiner.ctx, late)).rejects.toMatchObject({
      code: 'server-mismatch'
    });
    srv.db
      .prepare(
        `UPDATE e2ee_project_groups
         SET group_info = initial_group_info, group_info_epoch = 1 WHERE project_id = ?`
      )
      .run(late);
    // The join archive ends at epoch 1; the old GroupInfo cannot match it.
    const refused = await joinProjectGroup(joiner.ctx, late).catch(
      (error: unknown) => error as Error
    );
    expect(refused).toMatchObject({
      name: 'ProjectGroupError',
      code: 'archive-invalid'
    });
    expect((refused as Error).message).toContain('GroupInfo differs');
    expect(
      await joiner.sessions.leaf(ref(owner, 'owner_desktop', late))
    ).toBeNull();
    expect(groupEpoch(srv, late)).toBe(1);
    expect(count(srv, 'e2ee_mls_commits', late)).toBe(1);
  });

  it('sequences only a Commit the device it names signed, for its group and epoch', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);
    const start = groupEpoch(srv, projectId);
    type Body = Record<string, unknown> & {
      epoch: number;
      kind: 'commit' | 'external';
      deviceId: string;
      message: string;
      groupInfo: string;
    };
    const keyOf = (id: string) => owner.devices.get(id)!.signing.privateKey;
    // Signs the body as it now reads, with `signer`'s key.
    const sign = async (body: Body, signer: string) => {
      body.signature = toBase64Url(
        await signMlsCommitSubmission(keyOf(signer), {
          userId: OWNER,
          projectId,
          deviceId: body.deviceId,
          kind: body.kind,
          epoch: body.epoch,
          keyEpoch: body.epoch + 1,
          message: fromBase64Url(body.message),
          groupInfo: fromBase64Url(body.groupInfo)
        })
      );
    };
    const cases: [string, (body: Body) => unknown, string][] = [
      // A page older than the signatures.
      [
        'unsigned',
        (body) => delete body.signature,
        'E2EE_COMMIT_SIGNATURE_REQUIRED'
      ],
      [
        'mis-signed',
        (body) => {
          const bytes = fromBase64Url(body.signature as string);
          bytes[10] = bytes[10]! ^ 1;
          body.signature = toBase64Url(bytes);
        },
        'E2EE_COMMIT_SIGNATURE_INVALID'
      ],
      // Another certified device of the account, named but not signing.
      [
        'naming another device',
        (body) => {
          body.deviceId = 'owner_desktop';
        },
        'E2EE_COMMIT_SIGNATURE_INVALID'
      ],
      // A device the list does not certify (one removed, say) cannot
      // speak for a listed one, whatever session it holds.
      [
        'signed by an uncertified device',
        (body) => sign(body, 'owner_tablet'),
        'E2EE_COMMIT_SIGNATURE_INVALID'
      ],
      [
        'with another GroupInfo',
        (body) => {
          body.groupInfo = toBase64Url(new Uint8Array([0, 1, 0, 4, 9]));
        },
        'E2EE_COMMIT_SIGNATURE_INVALID'
      ],
      // Signed by its device, but not a Commit of this group's epoch.
      [
        'framed for another epoch',
        async (body) => {
          const bytes = fromBase64Url(body.message);
          // MLSMessage header: version, wire format, group id vector, epoch.
          const idLength = bytes[4]!;
          const last = 5 + idLength + 7;
          bytes[last] = bytes[last]! ^ 1;
          body.message = toBase64Url(bytes);
          await sign(body, 'owner_laptop');
        },
        'E2EE_REQUEST_INVALID'
      ],
      [
        'with a GroupInfo of another epoch',
        async (body) => {
          const { group_info } = srv.db
            .prepare(
              'SELECT group_info FROM e2ee_project_groups WHERE project_id = ?'
            )
            .get(projectId) as { group_info: string };
          body.groupInfo = group_info;
          await sign(body, 'owner_laptop');
        },
        'E2EE_REQUEST_INVALID'
      ]
    ];
    for (const [name, edit, code] of cases) {
      laptop.before = async (path, init) => {
        if (!isCommitPost(path, init)) return;
        const body = JSON.parse(init.body as string) as Body;
        await edit(body);
        init.body = JSON.stringify(body);
      };
      await expect(
        commitProjectGroup(laptop.ctx, projectId),
        name
      ).rejects.toMatchObject({ code });
      expect(groupEpoch(srv, projectId), name).toBe(start);
    }

    // Unaltered, the same device's signed Commit lands, with its signature.
    laptop.before = undefined;
    await commitProjectGroup(laptop.ctx, projectId);
    const end = groupEpoch(srv, projectId);
    expect(end).toBeGreaterThan(start);
    const row = srv.db
      .prepare(
        `SELECT c.kind, c.sender_device_id, c.message, c.sender_signature,
                g.group_info
         FROM e2ee_mls_commits c JOIN e2ee_project_groups g USING (project_id)
         WHERE c.project_id = ? AND c.epoch = ?`
      )
      .get(projectId, end - 1) as Record<string, string>;
    expect(row.sender_device_id).toBe('owner_laptop');
    expect(
      await verifyMlsCommitSubmission(
        owner.list.devices.find((d) => d.deviceId === 'owner_laptop')!
          .signingKey,
        {
          userId: OWNER,
          projectId,
          deviceId: 'owner_laptop',
          kind: 'commit',
          epoch: end - 1,
          keyEpoch: end,
          message: fromBase64Url(row.message!),
          groupInfo: fromBase64Url(row.group_info!)
        },
        fromBase64Url(row.sender_signature!)
      )
    ).toBe(true);
    // The External Commit that joined the desktop was signed as well.
    expect(
      srv.db
        .prepare(
          'SELECT COUNT(*) AS n FROM e2ee_mls_commits WHERE project_id = ? AND sender_signature IS NULL'
        )
        .get(projectId)
    ).toEqual({ n: 0 });
  });

  it('lets a read-only approved device read keys but refuses its leaf', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, projectId);
    await commitProjectGroup(laptop.ctx, projectId);
    const keys = [
      hex(await projectKeyForEpoch(laptop.ctx, projectId, 0)),
      hex(await projectKeyForEpoch(laptop.ctx, projectId, 1))
    ];
    forgetAllProjectKeys();

    // Decision D4: account-key wraps only; it holds no leaf.
    const reader = device(srv, owner, null);
    expect(hex(await projectKeyForEpoch(reader.ctx, projectId, 0))).toBe(
      keys[0]
    );
    expect(hex(await projectKeyForEpoch(reader.ctx, projectId, 1))).toBe(
      keys[1]
    );

    const tablet = device(srv, owner, 'owner_tablet');
    const requests: string[] = [];
    tablet.before = async (path) => {
      requests.push(path);
    };
    await expect(joinProjectGroup(tablet.ctx, projectId)).rejects.toMatchObject(
      {
        code: 'device-not-certified'
      }
    );
    expect(requests).toEqual([]);

    // A client that skips that check is refused by the Worker as well.
    const leaf = {
      leafKey: toBase64Url(new Uint8Array(65).fill(4)),
      certification: toBase64Url(new Uint8Array(73).fill(2))
    };
    const forged = await srv.call(
      'POST',
      `/api/e2ee/projects/${projectId}/mls/commits`,
      {
        body: {
          epoch: 1,
          kind: 'external',
          deviceId: 'owner_tablet',
          message: 'AAAA',
          groupInfo: 'AAAA',
          leaf,
          wraps: [],
          archive: {}
        }
      }
    );
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({
      code: 'E2EE_DEVICE_NOT_CERTIFIED'
    });
    const fresh = seedProject(srv);
    const create = await srv.call(
      'POST',
      `/api/e2ee/projects/${fresh}/mls/group-info`,
      {
        body: {
          groupId: 'grp_x',
          deviceId: 'owner_tablet',
          groupInfo: 'AAAA',
          leaf,
          wraps: [],
          archive: {}
        }
      }
    );
    expect(create.status).toBe(403);
    expect(count(srv, 'e2ee_project_leaves', projectId)).toBe(1);
    expect(groupEpoch(srv, projectId)).toBe(1);
  });

  it('never serves wraps to anyone but their user', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, projectId);
    // A row for another user in this project, however it got there.
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_keys
           (user_id, project_id, key_epoch, purpose, account_key_generation,
            account_key_sequence, wrapped, created_at)
         VALUES (?, ?, 0, 'project-key', 1, 0, ?, ?)`
      )
      .run(OTHER, projectId, 'B'.repeat(55), NOW);
    const mine = (await (
      await srv.call('GET', `/api/e2ee/projects/${projectId}/keys`)
    ).json()) as { wraps: { purpose: string }[] };
    expect(mine.wraps.map((w) => w.purpose).sort()).toEqual([
      'project-key',
      'rejoin-psk'
    ]);
    const ownWrapped = srv.db
      .prepare('SELECT wrapped FROM e2ee_project_keys WHERE user_id = ?')
      .all(OWNER)
      .map((row) => (row as { wrapped: string }).wrapped);
    expect(JSON.stringify(mine)).not.toContain('B'.repeat(55));

    const routes = [
      'keys',
      'keys/archives',
      'mls/leaves',
      'mls/commits',
      'mls/group-info'
    ];
    for (const route of routes) {
      const outsider = await srv.call(
        'GET',
        `/api/e2ee/projects/${projectId}/${route}`,
        {
          user: OTHER
        }
      );
      expect(outsider.status, route).toBe(404);
      const text = await outsider.text();
      for (const wrapped of ownWrapped) expect(text).not.toContain(wrapped);
    }
    // A member (slice 5-2) reads the group, but gets only its own wraps.
    srv.db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'editor', ?, 1, 1)`
      )
      .run(projectId, OTHER, OWNER);
    const member = await srv.call(
      'GET',
      `/api/e2ee/projects/${projectId}/keys`,
      {
        user: OTHER
      }
    );
    expect(member.status).toBe(200);
    const memberWraps = (await member.json()) as {
      wraps: { wrapped: string }[];
    };
    expect(memberWraps.wraps.map((w) => w.wrapped)).toEqual(['B'.repeat(55)]);
    // The other user's own project lists only their own wraps.
    const theirs = seedProject(srv, OTHER);
    const otherLaptop = device(srv, other, 'other_laptop');
    await createProjectGroup(otherLaptop.ctx, theirs);
    const listed = (await (
      await srv.call('GET', `/api/e2ee/projects/${theirs}/keys`, {
        user: OTHER
      })
    ).json()) as { wraps: { wrapped: string }[] };
    expect(listed.wraps).toHaveLength(2);
    for (const wrap of listed.wraps)
      expect(ownWrapped).not.toContain(wrap.wrapped);
  });

  it('refuses non-owners, plaintext projects, and runs only behind the flag', async () => {
    const srv = newServer();
    const plaintext = seedProject(srv, OWNER, 1);
    for (const [method, route] of [
      ['GET', 'mls/group-info'],
      ['POST', 'mls/group-info'],
      ['GET', 'keys']
    ] as const) {
      const response = await srv.call(
        method,
        `/api/e2ee/projects/${plaintext}/${route}`,
        {
          ...(method === 'POST' ? { body: {} } : {})
        }
      );
      expect(response.status, route).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'E2EE_PROJECT_NOT_ENCRYPTED'
      });
    }
    const encrypted = seedProject(srv);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${encrypted}/mls/group-info`))
        .status
    ).toBe(404);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${encrypted}/mls/elsewhere`))
        .status
    ).toBe(404);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/proj_missing/keys`)).status
    ).toBe(404);
    // A trashed project is read by its owner, as in plaintext (slice
    // 4-8), and written to by nobody.
    srv.db
      .prepare("UPDATE projects SET status = 'deleted' WHERE id = ?")
      .run(encrypted);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${encrypted}/keys`)).status
    ).toBe(200);
    expect(
      (
        await srv.call(
          'POST',
          `/api/e2ee/projects/${encrypted}/mls/group-info`,
          {
            body: {}
          }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await srv.call('GET', `/api/e2ee/projects/${encrypted}/keys`, {
          user: 'user_other'
        })
      ).status
    ).toBe(404);

    // Without E2EE_PROJECTS_ENABLED (or the key routes) nothing opens.
    const closed = newServer(migratedDatabase(), {
      E2EE_PROJECTS_ENABLED: undefined
    });
    const closedProject = seedProject(closed);
    const off = await closed.call(
      'GET',
      `/api/e2ee/projects/${closedProject}/keys`
    );
    expect(off.status).toBe(501);
    expect(await (await closed.call('GET', '/api/e2ee/config')).json()).toEqual(
      {
        enabled: true,
        projectsEnabled: false,
        invitationTombstones: true
      }
    );
    const keysOff = newServer(migratedDatabase(), {
      E2EE_KEYS_ENABLED: undefined
    });
    expect(
      (
        await keysOff.call(
          'GET',
          `/api/e2ee/projects/${seedProject(keysOff)}/keys`
        )
      ).status
    ).toBe(501);
    expect(await (await srv.call('GET', '/api/e2ee/config')).json()).toEqual({
      enabled: true,
      projectsEnabled: true,
      invitationTombstones: true
    });
  });

  it('refuses a tampered key archive before joining', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, projectId);
    await commitProjectGroup(laptop.ctx, projectId);
    // Swap epoch 1's signature for epoch 0's: valid bytes, wrong envelope.
    const signature = (
      srv.db
        .prepare(
          'SELECT signature FROM e2ee_key_archives WHERE project_id = ? AND key_epoch = 0'
        )
        .get(projectId) as { signature: string }
    ).signature;
    srv.db
      .prepare(
        'UPDATE e2ee_key_archives SET signature = ? WHERE project_id = ? AND key_epoch = 1'
      )
      .run(signature, projectId);
    forgetAllProjectKeys();
    const desktop = device(srv, owner, 'owner_desktop');
    await expect(
      joinProjectGroup(desktop.ctx, projectId)
    ).rejects.toMatchObject({
      code: 'archive-invalid'
    });
    expect(groupEpoch(srv, projectId)).toBe(1);
  });

  it('removes group rows with project purge and account erasure', async () => {
    const srv = newServer();
    const purged = seedProject(srv);
    const kept = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, purged);
    await createProjectGroup(laptop.ctx, kept);
    srv.db
      .prepare(
        "UPDATE projects SET status = 'deleted', deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?"
      )
      .run(purged);
    expect((await srv.call('POST', '/api/projects/purge')).status).toBe(200);
    for (const table of [
      'e2ee_project_groups',
      'e2ee_mls_commits',
      'e2ee_project_leaves',
      'e2ee_project_keys',
      'e2ee_key_archives'
    ]) {
      expect(count(srv, table, purged), table).toBe(0);
    }
    expect(count(srv, 'e2ee_project_keys', kept)).toBe(2);

    // Erasure fences every late write, from any writer.
    srv.db
      .prepare(
        "INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, 'all', 1, 1)"
      )
      .run(OWNER);
    expect(() =>
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_keys (user_id, project_id, key_epoch, purpose,
             account_key_generation, account_key_sequence, wrapped, created_at)
           VALUES (?, ?, 5, 'project-key', 1, 0, ?, ?)`
        )
        .run(OWNER, kept, 'C'.repeat(55), NOW)
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    expect(() =>
      srv.db
        .prepare(
          'UPDATE e2ee_project_groups SET epoch = epoch + 1 WHERE project_id = ?'
        )
        .run(kept)
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    srv.db
      .prepare('DELETE FROM account_erasure_requests WHERE user_id = ?')
      .run(OWNER);

    // A profile erasure takes the wraps and leaves, and keeps the project.
    const profile = await srv.call('POST', '/api/account/delete-data', {
      body: {
        scope: 'profile',
        confirmation: 'DELETE CLOUD PROFILE',
        acknowledgedEncryptedProjectCount: 1
      }
    });
    expect(profile.status).toBe(200);
    expect(count(srv, 'e2ee_project_keys', kept)).toBe(0);
    expect(count(srv, 'e2ee_project_leaves', kept)).toBe(0);
    expect(count(srv, 'e2ee_project_groups', kept)).toBe(1);

    const all = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(all.status).toBe(200);
    for (const table of [
      'e2ee_project_groups',
      'e2ee_mls_commits',
      'e2ee_key_archives'
    ]) {
      expect(count(srv, table, kept), table).toBe(0);
    }
  });

  it('clears the sender of Commits in projects the erased account does not own', async () => {
    const srv = newServer();
    const projectId = seedProject(srv, OTHER);
    const otherLaptop = device(srv, other, 'other_laptop');
    await createProjectGroup(otherLaptop.ctx, projectId);
    await commitProjectGroup(otherLaptop.ctx, projectId);
    // Phase 5 will let members commit; here a row stands in for one.
    srv.db
      .prepare(
        `UPDATE e2ee_mls_commits SET sender_user_id = NULL, sender_device_id = NULL WHERE project_id = ?`
      )
      .run(projectId);
    expect(() =>
      srv.db
        .prepare(
          `UPDATE e2ee_mls_commits SET message = 'x' WHERE project_id = ?`
        )
        .run(projectId)
    ).toThrow(/E2EE_COMMIT_IMMUTABLE/);
    srv.db.exec('DROP TRIGGER e2ee_mls_commit_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_mls_commits SET sender_user_id = ?, sender_device_id = 'owner_laptop' WHERE project_id = ?`
      )
      .run(OWNER, projectId);
    const erased = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(erased.status).toBe(200);
    expect(
      srv.db
        .prepare(
          'SELECT sender_user_id, sender_device_id FROM e2ee_mls_commits WHERE project_id = ?'
        )
        .all(projectId)
    ).toEqual([{ sender_user_id: null, sender_device_id: null }]);
  });
});

describe('creating a group again', () => {
  it('leaves no MLS state behind when the upload fails, and a retry creates the group', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const stateRef = ref(owner, 'owner_laptop', projectId);

    // Offline from the upload on: nothing reaches the server.
    let offline = false;
    laptop.before = async (path, init) => {
      if (isCreatePost(path, init)) offline = true;
      if (offline) throw new TypeError('offline');
    };
    await expect(createProjectGroup(laptop.ctx, projectId)).rejects.toThrow(
      'offline'
    );
    expect(await laptop.store.loadSession(OWNER, projectId)).toBeNull();
    expect(await laptop.sessions.leaf(stateRef)).toBeNull();

    // The server refuses the upload (encrypted projects off for the
    // account): nothing stays either.
    offline = false;
    laptop.before = async (path, init) => {
      if (isCreatePost(path, init)) srv.env.E2EE_PROJECTS_ENABLED = 'false';
    };
    laptop.after = async () => {
      srv.env.E2EE_PROJECTS_ENABLED = 'true';
    };
    await expect(
      createProjectGroup(laptop.ctx, projectId)
    ).rejects.toMatchObject({ status: 501, code: 'FEATURE_DISABLED' });
    expect(await laptop.store.loadSession(OWNER, projectId)).toBeNull();
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(0);

    // The retry starts clean and the group works.
    laptop.before = laptop.after = undefined;
    expect(await createProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 0,
      keyEpoch: 0
    });
    expect(registeredLeaves(srv, projectId, 'owner_laptop')).toEqual([
      toBase64Url((await laptop.sessions.leaf(stateRef))!.signatureKey)
    ]);
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
  });

  it('counts a creation whose answer was lost as created', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    laptop.after = async (path, init) => {
      if (isCreatePost(path, init)) {
        laptop.after = undefined;
        throw new TypeError('connection reset');
      }
    };
    expect(await createProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 0,
      keyEpoch: 0
    });
    expect(
      await laptop.sessions.status(ref(owner, 'owner_laptop', projectId))
    ).toMatchObject({ inGroup: true, epoch: 0 });
    expect(hex(await projectKeyForEpoch(laptop.ctx, projectId, 0))).toBe(
      await currentKey(laptop, owner, 'owner_laptop', projectId)
    );
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
  });

  it('discards its own group when another device created one first, and joins the winner’s', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');

    // The desktop built its group; the laptop's creation lands first.
    const created: { status: number; body: unknown }[] = [];
    desktop.before = async (path, init) => {
      if (!isCreatePost(path, init)) return;
      desktop.before = undefined;
      await createProjectGroup(laptop.ctx, projectId);
    };
    desktop.after = async (path, init, response) => {
      if (isCreatePost(path, init))
        created.push({
          status: response!.status,
          body: await response!.json()
        });
    };
    expect(await createProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
    expect(created).toMatchObject([
      { status: 409, body: { code: 'E2EE_GROUP_EXISTS' } }
    ]);
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(1);
    expect(
      srv.db
        .prepare(
          'SELECT epoch, kind, sender_device_id FROM e2ee_mls_commits WHERE project_id = ?'
        )
        .all(projectId)
    ).toEqual([
      { epoch: 0, kind: 'external', sender_device_id: 'owner_desktop' }
    ]);
    expect(registeredLeaves(srv, projectId, 'owner_desktop')).toEqual([
      toBase64Url(
        (await desktop.sessions.leaf(ref(owner, 'owner_desktop', projectId)))!
          .signatureKey
      )
    ]);
    await catchUpProjectGroup(laptop.ctx, projectId);
    expect(await currentKey(desktop, owner, 'owner_desktop', projectId)).toBe(
      await currentKey(laptop, owner, 'owner_laptop', projectId)
    );
  });

  it('discards state a crash left before the upload settled, then creates or joins', async () => {
    const srv = newServer();
    const store = memoryMlsSessionStore();
    /** The page dies with the upload in flight: nothing is cleaned up. */
    const crash = async (projectId: string) => {
      const dying = device(srv, owner, 'owner_desktop', {
        ...store,
        deleteSessionIfCurrent: async () => {
          throw new TypeError('page closed');
        }
      });
      dying.before = async (path, init) => {
        if (isCreatePost(path, init)) throw new TypeError('page closed');
      };
      await expect(createProjectGroup(dying.ctx, projectId)).rejects.toThrow(
        'page closed'
      );
      const left = await store.loadSession(OWNER, projectId);
      expect(left).not.toBeNull();
      return left!;
    };

    // No group on the server: the next creation discards the leftover.
    const lonely = seedProject(srv);
    const leftover = await crash(lonely);
    const retry = device(srv, owner, 'owner_desktop', store);
    expect(await createProjectGroup(retry.ctx, lonely)).toEqual({
      epoch: 0,
      keyEpoch: 0
    });
    const fresh = (await retry.sessions.leaf(
      ref(owner, 'owner_desktop', lonely)
    ))!;
    expect(hex(fresh.signatureKey)).not.toBe(hex(leftover.leaf.signatureKey));
    expect(registeredLeaves(srv, lonely, 'owner_desktop')).toEqual([
      toBase64Url(fresh.signatureKey)
    ]);

    // Another device created the group meanwhile: the leftover is never
    // caught up or committed from, and joining replaces it.
    const contested = seedProject(srv);
    await crash(contested);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, contested);
    const stale = device(srv, owner, 'owner_desktop', store);
    await expect(
      commitProjectGroup(stale.ctx, contested)
    ).rejects.toMatchObject({ code: 'no-session' });
    expect(count(srv, 'e2ee_mls_commits', contested)).toBe(0);
    expect(await store.loadSession(OWNER, contested)).toBeNull();
    expect(await joinProjectGroup(stale.ctx, contested)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });

    // The same leftover reached through join directly is replaced too.
    const third = seedProject(srv);
    await crash(third);
    await createProjectGroup(laptop.ctx, third);
    const joiner = device(srv, owner, 'owner_desktop', store);
    expect(await joinProjectGroup(joiner.ctx, third)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
    await catchUpProjectGroup(laptop.ctx, third);
    expect(await currentKey(joiner, owner, 'owner_desktop', third)).toBe(
      await currentKey(laptop, owner, 'owner_laptop', third)
    );
    expect(registeredLeaves(srv, third, 'owner_desktop')).toEqual([
      toBase64Url(
        (await joiner.sessions.leaf(ref(owner, 'owner_desktop', third)))!
          .signatureKey
      )
    ]);
  });
});

// --- Migration 0032 --------------------------------------------------------

/** Every tracked migration before `number`, as `pnpm deploy:beta` may leave D1. */
function databaseBefore(number: number) {
  const dir = new URL('../apps/web/migrations/', import.meta.url);
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(dir)
    .filter(
      (name) =>
        name.endsWith('.sql') && Number.parseInt(name.slice(0, 4), 10) < number
    )
    .sort()) {
    db.exec(readFileSync(new URL(file, dir), 'utf8'));
  }
  return db;
}

const GROUP_TABLES =
  /e2ee_project_groups|e2ee_mls_commits|e2ee_project_leaves|e2ee_project_keys|e2ee_key_archives/;

/** The only statements allowed to name the new tables are the schema probes. */
function expectOnlyProbes(statements: string[]) {
  for (const sql of statements.filter((s) => GROUP_TABLES.test(s))) {
    expect(sql, sql).toMatch(/FROM sqlite_master/);
  }
}

/**
 * Merging deploys to the live beta, which applies migrations. If 0032 fails
 * or is delayed, ordinary traffic and erasure must not notice; only the new
 * encrypted-project routes answer 503.
 */
describe('without migration 0032', () => {
  it('keeps ordinary project traffic, purge and erasure working', async () => {
    const srv = newServer(databaseBefore(32));
    const created = await srv.call('POST', '/api/projects', {
      body: {
        name: 'Bracket',
        initialDocument: withoutDerivedProjection(
          createProjectDocument('Bracket', toUserId(OWNER))
        )
      }
    });
    expect(created.status).toBe(201);
    const { document } = (await created.json()) as {
      document: { projectId: string; version: number };
    };
    expect(
      (await srv.call('GET', `/api/projects/${document.projectId}`)).status
    ).toBe(200);
    expect(
      (
        await srv.call('PUT', `/api/projects/${document.projectId}/document`, {
          body: {
            projectId: document.projectId,
            expectedVersion: document.version,
            document: { ...document, version: document.version + 1 }
          }
        })
      ).status
    ).toBe(200);
    expect((await srv.call('GET', '/api/projects')).status).toBe(200);
    srv.db
      .prepare(
        "UPDATE projects SET status = 'deleted', deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?"
      )
      .run(document.projectId);
    expect((await srv.call('POST', '/api/projects/purge')).status).toBe(200);
    expect(
      srv.db
        .prepare('SELECT COUNT(*) AS n FROM projects WHERE id = ?')
        .get(document.projectId)
    ).toEqual({ n: 0 });
    seedProject(srv);
    const profile = await srv.call('POST', '/api/account/delete-data', {
      body: {
        scope: 'profile',
        confirmation: 'DELETE CLOUD PROFILE',
        acknowledgedEncryptedProjectCount: 1
      }
    });
    expect(profile.status).toBe(200);
    const all = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(all.status).toBe(200);
    expect(srv.db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({
      n: 0
    });
    expectOnlyProbes(srv.statements);
  });

  it('answers 503 on the encrypted-project routes and reports projects off', async () => {
    const srv = newServer(databaseBefore(32));
    const projectId = seedProject(srv);
    for (const [method, route] of [
      ['GET', 'mls/group-info'],
      ['POST', 'mls/group-info'],
      ['GET', 'mls/commits'],
      ['POST', 'mls/commits'],
      ['GET', 'mls/leaves'],
      ['GET', 'keys'],
      ['GET', 'keys/archives']
    ] as const) {
      const response = await srv.call(
        method,
        `/api/e2ee/projects/${projectId}/${route}`,
        {
          ...(method === 'POST' ? { body: {} } : {})
        }
      );
      expect(response.status, `${method} ${route}`).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'E2EE_UNAVAILABLE' });
    }
    expect(await (await srv.call('GET', '/api/e2ee/config')).json()).toEqual({
      enabled: true,
      projectsEnabled: false,
      invitationTombstones: true
    });
    expectOnlyProbes(srv.statements);
  });

  it('notices the tables once the migration lands, without a redeploy', async () => {
    const db = databaseBefore(32);
    const srv = newServer(db);
    const projectId = seedProject(srv);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/keys`)).status
    ).toBe(503);
    db.exec(
      readFileSync(
        new URL(
          '../apps/web/migrations/0032_e2ee_project_groups.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/keys`)).status
    ).toBe(200);
  });
});

describe('migration 0032', () => {
  it('cascades with the project and never moves the sequencer backwards', () => {
    const db = migratedDatabase();
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)'
    ).run(OWNER, NOW);
    db.prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
       VALUES ('proj_m', ?, 'n', 'x', ?, 2)`
    ).run(OWNER, NOW);
    db.prepare(
      `INSERT INTO e2ee_project_groups (project_id, group_id, generation, epoch,
         initial_group_info, group_info, group_info_epoch, updated_at)
       VALUES ('proj_m', 'grp', 0, 3, 'AA', 'AA', 3, ?)`
    ).run(NOW);
    db.prepare(
      `INSERT INTO e2ee_mls_commits (project_id, epoch, kind, sender_user_id, sender_device_id, message, created_at)
       VALUES ('proj_m', 2, 'commit', ?, 'd', 'AA', ?)`
    ).run(OWNER, NOW);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_mls_commits (project_id, epoch, kind, message, created_at)
           VALUES ('proj_m', 2, 'commit', 'BB', ?)`
        )
        .run(NOW)
    ).toThrow(/UNIQUE|PRIMARY/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_mls_commits (project_id, epoch, kind, message, created_at)
           VALUES ('proj_m', 3, 'welcome', 'BB', ?)`
        )
        .run(NOW)
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "UPDATE e2ee_project_groups SET epoch = 2 WHERE project_id = 'proj_m'"
        )
        .run()
    ).toThrow(/E2EE_GROUP_EPOCH/);
    db.prepare("DELETE FROM projects WHERE id = 'proj_m'").run();
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM e2ee_project_groups').get()
    ).toEqual({ n: 0 });
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM e2ee_mls_commits').get()
    ).toEqual({ n: 0 });
  });
});

// --- After the post-quantum floor (ADR-024 stage (b), open issue 2) ---------

/**
 * The account's PQ floor as the device-list wave stores it: entry 1, a
 * version 4 entry that rotates K₁ to K₂ (K₁ goes into the account-key
 * history), with `pending` devices listed without post-quantum keys.
 */
function seedFloor(srv: Server, account: Account, pending: string[] = []) {
  const genesis = account.list.entries[0]!.entry;
  const random32 = () => crypto.getRandomValues(new Uint8Array(32));
  const floor: PqDeviceListEntry = {
    ...genesis,
    sequence: 1,
    previousEntryHash: account.list.headHash,
    issuedAt: ADDED_AT + 1,
    accountKeyCommitment: random32(),
    identityMlDsaKeyHash: random32(),
    devices: genesis.devices.map((d) => ({
      ...d,
      pq: pending.includes(d.deviceId)
        ? null
        : { mlDsaKeyHash: random32(), mlKemKeyHash: random32() }
    })),
    unlockTargets: genesis.unlockTargets.map((t) => ({
      ...t,
      mlKemKeyHash: random32()
    })),
    floor: { contactsHead: null, historicalWraps: [] }
  };
  insertListEntry(srv, account, 1, encodePqDeviceListEntry(floor));
  insertHistory(srv, account, 0);
  return floor;
}

function insertListEntry(
  srv: Server,
  account: Account,
  sequence: number,
  entry: Uint8Array
): void {
  srv.db
    .prepare(
      `INSERT INTO e2ee_device_list_entries
         (user_id, generation, sequence, entry, signature, entry_hash, created_at)
       VALUES (?, 1, ?, ?, ?, ?, ?)`
    )
    .run(
      account.userId,
      sequence,
      toBase64Url(entry),
      toBase64Url(new Uint8Array(65)),
      hex(crypto.getRandomValues(new Uint8Array(32))),
      NOW
    );
}

function insertHistory(srv: Server, account: Account, keySequence: number) {
  srv.db
    .prepare(
      `INSERT INTO e2ee_account_key_history
         (user_id, generation, key_sequence, wrapped, created_at)
       VALUES (?, 1, ?, ?, ?)`
    )
    .run(
      account.userId,
      keySequence,
      toBase64Url(Uint8Array.of(2, ...new Uint8Array(40))),
      NOW
    );
}

/**
 * Sends a Commit as a browser that knows the floor would: built against
 * the floor's head, its wraps under the account key of `keySequence` (1
 * for K₂, 0 for K₁). The wraps' bytes are not the Worker's to open.
 */
const asOfFloor =
  (keySequence: number): Hook =>
  async (path, init) => {
    if (!isCommitPost(path, init)) return;
    const body = JSON.parse(init.body as string) as {
      deviceList: { generation: number; headSequence: number };
      wraps: { accountKeySequence: number }[];
    };
    body.deviceList = { ...body.deviceList, headSequence: 1 };
    body.wraps = body.wraps.map((w) => ({
      ...w,
      accountKeySequence: keySequence
    }));
    init.body = JSON.stringify(body);
  };

/** Runs `hook` right before the next Commit batch. */
function beforeCommitBatch(srv: Server, hook: () => void): void {
  const db = srv.env.DB as D1Database;
  let fired = false;
  srv.env.DB = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const first = statements[0] as unknown as { sql: string };
      if (!fired && /INSERT INTO e2ee_mls_commits/.test(first.sql)) {
        fired = true;
        hook();
      }
      return db.batch(statements);
    }
  };
}

function keySequences(srv: Server, projectId: string, keyEpoch: number) {
  return (
    srv.db
      .prepare(
        `SELECT account_key_sequence AS s FROM e2ee_project_keys
         WHERE user_id = ? AND project_id = ? AND key_epoch = ? ORDER BY purpose`
      )
      .all(OWNER, projectId, keyEpoch) as { s: number }[]
  ).map((row) => row.s);
}

const apiCode = (error: unknown) => (error as { code?: string }).code;

describe('after the post-quantum floor', () => {
  it('lands no Commit whose epoch keys are wrapped under K₁, and lands it under K₂', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    await createProjectGroup(laptop.ctx, projectId);
    seedFloor(srv, owner);

    laptop.before = asOfFloor(0);
    const stale = await commitProjectGroup(laptop.ctx, projectId).catch(
      (error: unknown) => error
    );
    expect(apiCode(stale)).toBe('E2EE_ACCOUNT_KEY_STALE');
    expect(groupEpoch(srv, projectId)).toBe(0);
    expect(count(srv, 'e2ee_mls_commits', projectId)).toBe(0);
    expect(keySequences(srv, projectId, 1)).toEqual([]);

    laptop.before = asOfFloor(1);
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 1,
      keyEpoch: 1
    });
    expect(keySequences(srv, projectId, 1)).toEqual([1, 1]);
  });

  it('refuses a Commit when a rotation races it, and lands none of it', async () => {
    for (const rotation of ['history-only', 'appended'] as const) {
      const srv = newServer();
      const projectId = seedProject(srv);
      const laptop = device(srv, owner, 'owner_laptop');
      await createProjectGroup(laptop.ctx, projectId);
      const floor = seedFloor(srv, owner);
      laptop.before = asOfFloor(1);
      beforeCommitBatch(srv, () => {
        // K₂ is replaced: the rotation stores it in the history, beside
        // the entry that commits to K₃. The fence alone holds the first
        // case; the device-list fence also holds the second.
        insertHistory(srv, owner, 1);
        if (rotation === 'appended') {
          insertListEntry(
            srv,
            owner,
            2,
            encodePqDeviceListEntry({
              ...floor,
              sequence: 2,
              accountKeyCommitment: crypto.getRandomValues(new Uint8Array(32)),
              floor: null
            })
          );
        }
      });
      const refused = await commitProjectGroup(laptop.ctx, projectId).catch(
        (error: unknown) => error
      );
      expect(apiCode(refused), rotation).toBe(
        rotation === 'appended'
          ? 'E2EE_DEVICE_LIST_CHANGED'
          : 'E2EE_ACCOUNT_KEY_STALE'
      );
      expect(groupEpoch(srv, projectId)).toBe(0);
      expect(count(srv, 'e2ee_mls_commits', projectId)).toBe(0);
      expect(count(srv, 'e2ee_key_archives', projectId)).toBe(1);
      expect(keySequences(srv, projectId, 1)).toEqual([]);
    }
  });

  it('lets a pending device make no Commit', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    seedFloor(srv, owner, ['owner_desktop']);
    for (const keySequence of [0, 1]) {
      desktop.before = asOfFloor(keySequence);
      const refused = await commitProjectGroup(desktop.ctx, projectId).catch(
        (error: unknown) => error
      );
      expect(apiCode(refused)).toBe('E2EE_PQ_UPGRADE_REQUIRED');
    }
    expect(groupEpoch(srv, projectId)).toBe(1);
  });

  /**
   * The owner's laptop commits key epoch 2 after the floor; as the desktop
   * sees it, a co-member sent that Commit and stored no wraps of this
   * account, so only the desktop can wrap key epoch 2 for it, and the
   * desktop still holds K₁ as its current key.
   */
  async function refusedEpochTwo() {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);
    seedFloor(srv, owner);
    laptop.before = asOfFloor(1);
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    desktop.rewrite = async (path, response) => {
      if (!/\/mls\/commits(\?|$)/.test(path)) return response;
      const page = (await response.json()) as {
        commits: { epoch: number; senderUserId: string | null }[];
      };
      for (const commit of page.commits ?? []) {
        if (commit.epoch === 1) commit.senderUserId = OTHER;
      }
      return new Response(JSON.stringify(page), {
        status: response.status,
        headers: { 'content-type': 'application/json' }
      });
    };
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_keys WHERE user_id = ? AND project_id = ? AND key_epoch = 2'
      )
      .run(OWNER, projectId);
    const desktopRef = ref(owner, 'owner_desktop', projectId);
    /** Refused as stale, the desktop still at epoch 2 and none stored. */
    const expectKept = async (attempt: Promise<unknown>) => {
      const stopped = await attempt.catch((error: unknown) => error);
      expect(stopped).toBeInstanceOf(ProjectGroupError);
      expect((stopped as ProjectGroupError).code).toBe('account-key-stale');
      expect((await desktop.sessions.status(desktopRef)).epoch).toBe(2);
      expect(keySequences(srv, projectId, 2)).toEqual([]);
    };
    /** The desktop reloads its account key (K₂) and the floor's head. */
    const reloadKey = () => {
      desktop.before = asOfFloor(1);
      desktop.ctx = {
        ...desktop.ctx,
        account: {
          ...desktop.ctx.account,
          currentAccountKey: async () => ({
            key: new Uint8Array(owner.accountKey),
            generation: 1,
            keySequence: 1
          }),
          openAccountKey: async () => new Uint8Array(owner.accountKey)
        }
      };
    };
    return { srv, projectId, laptop, desktop, expectKept, reloadKey };
  }

  it('commits nothing locally while an epoch at the head keeps its wraps unstored', async () => {
    const { srv, projectId, desktop, expectKept, reloadKey } =
      await refusedEpochTwo();
    // Epoch 2 is the server's latest: catch-up processes it, is refused,
    // and stops there.
    await expectKept(catchUpProjectGroup(desktop.ctx, projectId));
    // A local Commit retries the wraps first and sends nothing while they
    // are refused (the page of Commits after epoch 2 is empty).
    await expectKept(commitProjectGroup(desktop.ctx, projectId));
    expect(
      srv.db
        .prepare(
          'SELECT MAX(epoch) AS e FROM e2ee_mls_commits WHERE project_id = ?'
        )
        .get(projectId)
    ).toEqual({ e: 1 });
    // Under the reloaded key the wraps go first, then the Commit.
    reloadKey();
    expect(await commitProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(keySequences(srv, projectId, 2)).toEqual([1, 1]);
  });

  it('finds a refused epoch again after a reload forgot it', async () => {
    const { srv, projectId, desktop, expectKept, reloadKey } =
      await refusedEpochTwo();
    await expectKept(catchUpProjectGroup(desktop.ctx, projectId));
    // A reload forgets the page's marker; the server holding no wraps for
    // the session's epoch brings it back before anything moves on.
    resetEpochWrapMarkersForTests();
    await expectKept(commitProjectGroup(desktop.ctx, projectId));
    resetEpochWrapMarkersForTests();
    await expectKept(catchUpProjectGroup(desktop.ctx, projectId));
    resetEpochWrapMarkersForTests();
    reloadKey();
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    expect(keySequences(srv, projectId, 2)).toEqual([1, 1]);
  });

  /**
   * The desktop at key epoch 2 and the laptop at 3; the server holds no
   * wraps of this account for epoch 2 (a refusal a reload forgot), and the
   * page has just been reloaded.
   */
  async function missingEpochTwo() {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);
    await commitProjectGroup(laptop.ctx, projectId);
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    await commitProjectGroup(laptop.ctx, projectId);
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_keys WHERE user_id = ? AND project_id = ? AND key_epoch = 2'
      )
      .run(OWNER, projectId);
    resetEpochWrapMarkersForTests();
    const desktopRef = ref(owner, 'owner_desktop', projectId);
    const isKeys = (path: string, init: RequestInit, method: string) =>
      (init.method ?? 'GET') === method &&
      /\/keys(\?|$)/.test(path) &&
      (method === 'POST' || /[?&]keyEpoch=2(&|$)/.test(path));
    return { srv, projectId, desktop, desktopRef, isKeys };
  }

  it('posts and caches nothing as a refused epoch’s once another tab moved the session on', async () => {
    const { srv, projectId, desktop, isKeys } = await missingEpochTwo();
    // Another tab of the same device, over the same session storage, that
    // posts no wraps of its own: it only moves the session to epoch 3.
    const otherTab = reload(srv, owner, 'owner_desktop', desktop);
    otherTab.ctx = {
      ...otherTab.ctx,
      api: { ...otherTab.ctx.api, postKeys: undefined }
    };
    let raced = false;
    const posted: string[] = [];
    desktop.before = async (path, init) => {
      if (isKeys(path, init, 'POST')) posted.push(path);
    };
    // While this tab awaits the server's answer for epoch 2, the other
    // tab processes the Commit to epoch 3.
    desktop.after = async (path, init) => {
      if (raced || !isKeys(path, init, 'GET')) return;
      raced = true;
      await catchUpProjectGroup(otherTab.ctx, projectId);
    };
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(raced).toBe(true);
    expect(posted).toEqual([]);
    expect(keySequences(srv, projectId, 2)).toEqual([]);
  });

  it('caches an uploaded epoch key only when the server holds a wrap of that key', async () => {
    const { srv, projectId, desktop } = await missingEpochTwo();
    // The server keeps a project-key wrap of epoch 2 that is not this
    // key's (here: epoch 1's bytes, which open under no epoch-2 context).
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_keys
           (user_id, project_id, key_epoch, purpose, account_key_generation,
            account_key_sequence, wrapped, created_at)
         SELECT user_id, project_id, 2, purpose, account_key_generation,
                account_key_sequence, wrapped, created_at
         FROM e2ee_project_keys
         WHERE user_id = ? AND project_id = ? AND key_epoch = 1
           AND purpose = 'project-key'`
      )
      .run(OWNER, projectId);
    forgetAllProjectKeys();
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    // The rejoin PSK was stored beside it; the key stayed out of the page.
    expect(keySequences(srv, projectId, 2)).toEqual([0, 0]);
    expect(unlockedProjectKey(OWNER, projectId, 2)).toBeUndefined();
  });

  it('keeps an epoch outstanding when the lookup after a reload fails, and settles it next time', async () => {
    const { srv, projectId, desktop, desktopRef, isKeys } =
      await missingEpochTwo();
    let failed = false;
    desktop.before = async (path, init) => {
      if (failed || !isKeys(path, init, 'GET')) return;
      failed = true;
      throw new TypeError('Failed to fetch');
    };
    await expect(catchUpProjectGroup(desktop.ctx, projectId)).rejects.toThrow(
      'Failed to fetch'
    );
    expect((await desktop.sessions.status(desktopRef)).epoch).toBe(2);
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(keySequences(srv, projectId, 2)).toEqual([0, 0]);
  });

  it('keeps an epoch outstanding when its upload after a reload fails, and settles it next time', async () => {
    const { srv, projectId, desktop, desktopRef, isKeys } =
      await missingEpochTwo();
    let failed = false;
    desktop.before = async (path, init) => {
      if (failed || !isKeys(path, init, 'POST')) return;
      failed = true;
      throw new TypeError('Failed to fetch');
    };
    await expect(catchUpProjectGroup(desktop.ctx, projectId)).rejects.toThrow(
      'Failed to fetch'
    );
    expect(failed).toBe(true);
    expect((await desktop.sessions.status(desktopRef)).epoch).toBe(2);
    expect(keySequences(srv, projectId, 2)).toEqual([]);
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(keySequences(srv, projectId, 2)).toEqual([0, 0]);
  });

  it('keeps an epoch whose wraps were refused until a later upload stores them', async () => {
    const srv = newServer();
    const projectId = seedProject(srv);
    const laptop = device(srv, owner, 'owner_laptop');
    const desktop = device(srv, owner, 'owner_desktop');
    await createProjectGroup(laptop.ctx, projectId);
    await joinProjectGroup(desktop.ctx, projectId);
    await catchUpProjectGroup(laptop.ctx, projectId);
    seedFloor(srv, owner);

    laptop.before = asOfFloor(1);
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 2,
      keyEpoch: 2
    });
    // As the desktop sees it, a co-member sent this Commit and stored no
    // wraps of this account: only the desktop can wrap key epoch 2 for it.
    desktop.rewrite = async (path, response) => {
      if (!/\/mls\/commits(\?|$)/.test(path)) return response;
      const page = (await response.json()) as {
        commits: { epoch: number; senderUserId: string | null }[];
      };
      for (const commit of page.commits ?? []) {
        if (commit.epoch === 1) commit.senderUserId = OTHER;
      }
      return new Response(JSON.stringify(page), {
        status: response.status,
        headers: { 'content-type': 'application/json' }
      });
    };
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_keys WHERE user_id = ? AND project_id = ? AND key_epoch = 2'
      )
      .run(OWNER, projectId);
    expect(await commitProjectGroup(laptop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });

    // The desktop still holds K₁ as its current key: its wraps are
    // refused, and it stops at epoch 2 instead of dropping that epoch.
    const desktopRef = ref(owner, 'owner_desktop', projectId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const stopped = await catchUpProjectGroup(desktop.ctx, projectId).catch(
        (error: unknown) => error
      );
      expect(stopped).toBeInstanceOf(ProjectGroupError);
      expect((stopped as ProjectGroupError).code).toBe('account-key-stale');
      expect((await desktop.sessions.status(desktopRef)).epoch).toBe(2);
      expect(keySequences(srv, projectId, 2)).toEqual([]);
    }

    // It reloads its account key (K₂) and catches up: epoch 2's wraps go
    // first, then it moves on. (This fixture's wraps all use one key's
    // bytes; only their labels tell K₁ from K₂.)
    desktop.ctx = {
      ...desktop.ctx,
      account: {
        ...desktop.ctx.account,
        currentAccountKey: async () => ({
          key: new Uint8Array(owner.accountKey),
          generation: 1,
          keySequence: 1
        }),
        openAccountKey: async () => new Uint8Array(owner.accountKey)
      }
    };
    expect(await catchUpProjectGroup(desktop.ctx, projectId)).toEqual({
      epoch: 3,
      keyEpoch: 3
    });
    expect(keySequences(srv, projectId, 2)).toEqual([1, 1]);
  });
});
