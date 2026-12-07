/**
 * ADR-024 stage (b), #2618: once an account has a post-quantum floor (the
 * first version 4 entry of its device list), the Worker stores no new
 * plaintext project for it — create, adopt or copy — unless its stored
 * "Encrypt new projects" record is an "off" that names the current
 * post-floor account key (version 2 of the record). The browser's decision
 * can be wrong (the session and config unreadable, another tab recording
 * the floor after it decided, a tab still holding K₁); the Worker is the
 * guarantee, and the insert carries the check so a floor committed after
 * it still refuses.
 *
 * Over the real Worker and SQLite; a classical account keeps its plaintext
 * creates whatever its preference.
 */
import { describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  adoptProjectDocument,
  createProjectDocument,
  reidentifyProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { encodeProjectPreferences, toBase64Url } from '@openzcad/crypto';
import {
  E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
  ENCRYPTED_PROJECTS_REQUIRED_CODE,
  toProjectId,
  toUserId
} from '@openzcad/shared';
import {
  PQ_PREFERENCE_KEY_STALE_CODE,
  pqAccountKeyState
} from '../apps/web/worker/e2eePqAccountKeys';
import { newServer, type Server } from './support/e2ee-documents';
import { signedPreference } from './support/account-record-writes';
import {
  announcementBody,
  appendPq,
  contactsChain,
  floorFor,
  nextPqEntry,
  seedClassicalAccount
} from './support/e2ee-pq';

const USER = 'user_pq_create';
const ANNOUNCE = '/api/e2ee/pq-key-announcements';
const PREFERENCES = '/api/e2ee/project-preferences';

async function classical(extraEnv: Record<string, unknown> = {}) {
  const srv = newServer([], undefined, {
    E2EE_PQ_SWITCH_ENABLED: 'true',
    // The switch's canary allowlist (#2626): '*' admits every account.
    E2EE_PQ_SWITCH_CANARY_EMAILS: '*',
    ...extraEnv
  });
  const account = await seedClassicalAccount(srv.db, USER, ['dev_a']);
  signers.set(srv, account.devices.get('dev_a')!);
  return { srv, account };
}

/** Each server's signing device, `dev_a`. */
const signers = new WeakMap<Server, Parameters<typeof signedPreference>[2]>();

/**
 * `body` signed by `dev_a` (#2667 question 4): hybrid once the account is
 * past its floor, as the Worker requires.
 */
const signed = (srv: Server, body: ReturnType<typeof preferenceBody>) =>
  signedPreference(srv.db, USER, signers.get(srv)!, body);

/** Switches the account: records its post-quantum floor. */
async function recordFloor(
  srv: Server,
  account: Awaited<ReturnType<typeof seedClassicalAccount>>
): Promise<void> {
  const announced = await srv.call('POST', ANNOUNCE, {
    user: USER,
    body: await announcementBody(account, 'dev_a')
  });
  expect(announced.status, await announced.clone().text()).toBe(201);
  const floor = await appendPq(
    srv,
    account,
    await nextPqEntry(account, { floor: await floorFor(contactsChain()) })
  );
  expect(floor.status, await floor.clone().text()).toBe(200);
}

/** The current post-floor account key, as the Worker reads it. */
async function currentKey(
  srv: Server
): Promise<{ generation: number; keySequence: number }> {
  const state = await pqAccountKeyState(srv.env.DB as D1Database, USER);
  expect(state?.keySequence).not.toBeNull();
  return { generation: state!.generation, keySequence: state!.keySequence! };
}

/** A preference write as a browser sends it; the Worker cannot check the MAC. */
const preferenceBody = (
  sequence: number,
  encryptNewProjects: boolean,
  accountKey?: { generation: number; keySequence: number }
) => ({
  record: toBase64Url(
    encodeProjectPreferences({
      userId: USER,
      encryptNewProjects,
      sequence,
      ...(accountKey ? { accountKey } : {})
    })
  ),
  recordMac: 'A'.repeat(43)
});

/**
 * Stores a record directly, bypassing the write route (as an older Worker
 * would have), at `updatedAt`.
 */
function storeRecord(
  srv: Server,
  body: { record: string; recordMac: string },
  encryptNewProjects: boolean,
  sequence: number,
  updatedAt: string
): void {
  srv.db
    .prepare(
      `INSERT INTO e2ee_project_preferences
         (user_id, encrypt_new_projects, record, record_mac, sequence, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         encrypt_new_projects = excluded.encrypt_new_projects,
         record = excluded.record,
         sequence = excluded.sequence,
         updated_at = excluded.updated_at`
    )
    .run(
      USER,
      encryptNewProjects ? 1 : 0,
      body.record,
      body.recordMac,
      sequence,
      updatedAt
    );
}

const projectCount = (srv: Server): number =>
  (
    srv.db
      .prepare('SELECT COUNT(*) AS n FROM projects WHERE user_id = ?')
      .get(USER) as { n: number }
  ).n;

/**
 * Lifts the account's floor rows so the Worker's check reads it unswitched;
 * `land()` puts them back, as a switch committing mid-request would.
 */
function liftFloor(srv: Server): { land(): void } {
  const rows = srv.db
    .prepare(
      `SELECT * FROM e2ee_device_list_entries
       WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
    )
    .all(USER) as Record<string, string | number>[];
  expect(rows.length).toBeGreaterThan(0);
  srv.db
    .prepare(
      `DELETE FROM e2ee_device_list_entries
       WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
    )
    .run(USER);
  return {
    land() {
      for (const row of rows) {
        srv.db
          .prepare(
            `INSERT INTO e2ee_device_list_entries
               (user_id, generation, sequence, entry, signature, entry_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            row.user_id!,
            row.generation!,
            row.sequence!,
            row.entry!,
            row.signature!,
            row.entry_hash!,
            row.created_at!
          );
      }
    }
  };
}

/** Project-storage objects (`project-storage/…`) the bucket holds. */
const storedProjectObjects = (srv: Server): string[] =>
  [...srv.bucket.objects.keys()].filter((key) =>
    key.startsWith('project-storage/')
  );

const createBody = () => ({
  name: 'New part',
  initialDocument: withoutDerivedProjection(
    createProjectDocument('New part', toUserId(USER))
  )
});

const adoptBody = () => ({
  name: 'Adopted',
  adoptionProtocolVersion: 2,
  localProjectId: `proj_local_${crypto.randomUUID()}`,
  document: withoutDerivedProjection(
    adoptProjectDocument(
      reidentifyProjectDocument(
        createProjectDocument('Adopted', toUserId(USER)),
        toProjectId(`proj_${crypto.randomUUID()}`)
      ),
      toUserId(USER),
      'Adopted'
    )
  )
});

/** A new project whose imports the Worker stores as separate assets. */
const importedCreateBody = () => {
  const manager = new CommandManager(
    createProjectDocument('Imported', toUserId(USER))
  );
  manager.execute(
    commandFactories.importStep({
      name: 'Bracket STEP',
      artifactId: `artifact_step_${crypto.randomUUID()}`,
      sourceName: 'bracket.step',
      stepText: `ISO-10303-21;\n${'CLOSED_SHELL'.repeat(20_000)}\nEND-ISO-10303-21;`
    })
  );
  manager.execute(
    commandFactories.importMesh({
      name: 'Bracket mesh',
      artifactId: `artifact_mesh_${crypto.randomUUID()}`,
      sourceName: 'bracket.stl',
      triangleCount: 2,
      vertices: [0, 0, 0, 10, 0, 0, 0, 5, 0, 0, 0, 3],
      indices: [0, 1, 2, 0, 2, 3]
    })
  );
  return {
    name: 'Imported',
    initialDocument: withoutDerivedProjection(manager.document)
  };
};

/**
 * Every project-storage object not in `before` that neither a row names
 * nor a pending record tracks: bytes nothing will ever remove.
 */
function untracked(srv: Server, before: readonly string[]): string[] {
  return storedProjectObjects(srv).filter(
    (key) =>
      !before.includes(key) &&
      !srv.db
        .prepare(
          `SELECT 1 FROM r2_pending_objects WHERE object_key = ?1
           UNION ALL SELECT 1 FROM project_document_objects WHERE object_key = ?1
           UNION ALL SELECT 1 FROM project_storage_assets WHERE object_key = ?1`
        )
        .get(key)
  );
}

/** A promise and its resolver. */
function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

const settle = () => new Promise((done) => setTimeout(done, 25));

/** A plaintext project the account holds, to copy. */
async function plaintextSource(srv: Server): Promise<string> {
  const response = await srv.call('POST', '/api/projects', {
    user: USER,
    body: createBody()
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { project: { projectId: string } }).project
    .projectId;
}

/** Create, adopt and copy, each as its own plaintext request. */
const plaintextCreates = (sourceId: string) =>
  [
    ['create', '/api/projects', createBody()],
    ['adopt', '/api/projects', adoptBody()],
    ['copy', `/api/projects/${sourceId}/duplicate`, {}]
  ] as const;

async function expectAll(
  srv: Server,
  sourceId: string,
  status: number,
  code?: string
): Promise<void> {
  const before = projectCount(srv);
  for (const [label, path, body] of plaintextCreates(sourceId)) {
    const response = await srv.call('POST', path, { user: USER, body });
    const text = await response.text();
    expect(response.status, `${label}: ${text}`).toBe(status);
    if (code) expect(JSON.parse(text), label).toMatchObject({ code });
  }
  if (status !== 201) expect(projectCount(srv)).toBe(before);
}

describe('plaintext project creates after the post-quantum floor (#2618)', () => {
  it('still creates, adopts and copies in plaintext for a classical account', async () => {
    const { srv } = await classical();
    await expectAll(srv, await plaintextSource(srv), 201);
  });

  it('still creates in plaintext for a classical account that opted out', async () => {
    const { srv } = await classical();
    const off = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(srv, preferenceBody(1, false))
    });
    expect(off.status, await off.clone().text()).toBe(200);
    await expectAll(srv, await plaintextSource(srv), 201);
  });

  it('keeps classical records version 1: one naming a key is refused before the floor', async () => {
    const { srv } = await classical();
    const named = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(
        srv,
        preferenceBody(1, false, { generation: 1, keySequence: 0 })
      )
    });
    expect(named.status).toBe(400);
  });

  it('refuses plaintext create, adopt and copy for a switched account with no stored preference', async () => {
    // The browser could not read the session or the config (both failed
    // while the cookie still worked) and decided "plaintext".
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    await expectAll(srv, sourceId, 409, E2EE_PQ_ENCRYPTION_REQUIRED_CODE);
  });

  it('refuses when the stored "off" predates the floor', async () => {
    // A K₁-era "off" the switch never carried over to K₂.
    const { srv, account } = await classical();
    const off = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(srv, preferenceBody(1, false))
    });
    expect(off.status).toBe(200);
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    await expectAll(srv, sourceId, 409, E2EE_PQ_ENCRYPTION_REQUIRED_CODE);
  });

  it('refuses an "off" a stale tab writes after the floor without naming the current key', async () => {
    // Review finding 1: a tab still holding K₁ saves a newer "off" after
    // another tab switched. Its time of storage proves nothing.
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const key = await currentKey(srv);
    for (const body of [
      preferenceBody(2, false),
      preferenceBody(2, false, { ...key, keySequence: key.keySequence - 1 }),
      preferenceBody(2, false, { ...key, generation: key.generation + 1 })
    ]) {
      const write = await srv.call('PUT', PREFERENCES, { user: USER, body });
      expect(write.status).toBe(409);
      expect(await write.json()).toMatchObject({
        code: PQ_PREFERENCE_KEY_STALE_CODE
      });
    }
    // Stored anyway (an older Worker took it), after the floor: still no
    // answer for a plaintext create.
    storeRecord(
      srv,
      preferenceBody(3, false),
      false,
      3,
      new Date(Date.now() + 60_000).toISOString()
    );
    await expectAll(srv, sourceId, 409, E2EE_PQ_ENCRYPTION_REQUIRED_CODE);
  });

  it('keeps plaintext creates for a switched account whose "off" names the current key', async () => {
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const write = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(srv, preferenceBody(1, false, await currentKey(srv)))
    });
    expect(write.status, await write.clone().text()).toBe(200);
    await expectAll(srv, sourceId, 201);
  });

  it('does not tie the answer to when the device list was stored (pruned or rewritten rows)', async () => {
    // Review finding 5: pruning a replaced identity moves the earliest
    // stored entry later than the "off"; the key it names still decides.
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const write = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(srv, preferenceBody(1, false, await currentKey(srv)))
    });
    expect(write.status).toBe(200);
    srv.db
      .prepare(
        `UPDATE e2ee_device_list_entries SET created_at = '2999-01-01T00:00:00.000Z'
         WHERE user_id = ?`
      )
      .run(USER);
    await expectAll(srv, sourceId, 201);
  });

  it('answers an opted-in switched account with the opt-in refusal, as before', async () => {
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const on = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: await signed(srv, preferenceBody(1, true, await currentKey(srv)))
    });
    expect(on.status).toBe(200);
    await expectAll(srv, sourceId, 409, ENCRYPTED_PROJECTS_REQUIRED_CODE);
  });

  it('refuses whatever the rollout flags say once the floor exists', async () => {
    // The flags decide who may start the switch and use encrypted projects,
    // not what a switched account may store: closing them again must not
    // reopen plaintext (the browser refuses to create then, too).
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    srv.env.E2EE_PQ_SWITCH_CANARY_EMAILS = '';
    srv.env.E2EE_PROJECTS_ENABLED = 'false';
    await expectAll(srv, sourceId, 409, E2EE_PQ_ENCRYPTION_REQUIRED_CODE);
  });

  it('refuses in the insert itself when the floor commits after the check', async () => {
    // Review finding 2: the create passes the Worker's check, then the
    // switch commits while the body is parsed and stored.
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const floor = srv.db
      .prepare(
        `SELECT * FROM e2ee_device_list_entries
         WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
      )
      .all(USER) as Record<string, string | number>[];
    expect(floor.length).toBeGreaterThan(0);
    const restore = () => {
      for (const row of floor) {
        srv.db
          .prepare(
            `INSERT INTO e2ee_device_list_entries
               (user_id, generation, sequence, entry, signature, entry_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            row.user_id!,
            row.generation!,
            row.sequence!,
            row.entry!,
            row.signature!,
            row.entry_hash!,
            row.created_at!
          );
      }
    };
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      // Not switched as the check reads it.
      srv.db
        .prepare(
          `DELETE FROM e2ee_device_list_entries
           WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
        )
        .run(USER);
      // The floor lands once the check has passed: the project count is
      // read on the way to the insert.
      const push = srv.statements.push.bind(srv.statements);
      let armed = true;
      srv.statements.push = (...sql: string[]) => {
        if (
          armed &&
          sql.some((text) =>
            text.includes('SELECT COUNT(*) AS project_count FROM projects')
          )
        ) {
          armed = false;
          restore();
        }
        return push(...sql);
      };
      const before = projectCount(srv);
      try {
        const response = await srv.call('POST', path, { user: USER, body });
        const text = await response.text();
        expect(armed, `${label}: the floor landed mid-request`).toBe(false);
        expect(response.status, `${label}: ${text}`).toBe(409);
        expect(JSON.parse(text), label).toMatchObject({
          code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
        });
      } finally {
        srv.statements.push = push;
      }
      expect(projectCount(srv), label).toBe(before);
    }
  });

  it('writes no plaintext object for a create the floor refuses before its upload (#2622)', async () => {
    // Re-check finding 1: the floor commits after the Worker's check but
    // before the document is uploaded. Nothing readable may reach R2.
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const floor = liftFloor(srv);
      const push = srv.statements.push.bind(srv.statements);
      let armed = true;
      srv.statements.push = (...sql: string[]) => {
        if (
          armed &&
          sql.some((text) =>
            text.includes('SELECT COUNT(*) AS project_count FROM projects')
          )
        ) {
          armed = false;
          floor.land();
        }
        return push(...sql);
      };
      const before = storedProjectObjects(srv);
      vi.mocked(srv.bucket.put).mockClear();
      try {
        const response = await srv.call('POST', path, { user: USER, body });
        const text = await response.text();
        expect(armed, `${label}: the floor landed mid-request`).toBe(false);
        expect(response.status, `${label}: ${text}`).toBe(409);
        expect(JSON.parse(text), label).toMatchObject({
          code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
        });
      } finally {
        srv.statements.push = push;
      }
      expect(vi.mocked(srv.bucket.put).mock.calls, label).toEqual([]);
      expect(storedProjectObjects(srv), label).toEqual(before);
    }
  });

  it('leaves a refused upload pending until it is removed, even when its own delete fails (#2622)', async () => {
    // Re-check finding 1: the floor commits while the document uploads, so
    // the insert refuses it after the bytes are in R2. The write's own
    // cleanup fails; the record the upload left makes the sweep remove it.
    const { drainPendingObjects } =
      await import('@openzcad/cloudflare-adapters');
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const floor = liftFloor(srv);
      const before = storedProjectObjects(srv);
      const { put, delete: remove } = srv.bucket;
      srv.bucket.put = vi.fn(
        async (key: string, value: ArrayBuffer | Uint8Array) => {
          srv.bucket.objects.set(key, new Uint8Array(value).slice().buffer);
          if (key.includes('/documents/')) floor.land();
        }
      );
      srv.bucket.delete = vi.fn(async () => {
        throw new Error('R2 is down');
      });
      try {
        const response = await srv.call('POST', path, { user: USER, body });
        const text = await response.text();
        expect(response.status, `${label}: ${text}`).toBe(409);
        expect(JSON.parse(text), label).toMatchObject({
          code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
        });
      } finally {
        srv.bucket.put = put;
        srv.bucket.delete = remove;
      }
      const left = storedProjectObjects(srv).filter(
        (key) => !before.includes(key)
      );
      expect(
        left.length,
        `${label}: its upload is still there`
      ).toBeGreaterThan(0);
      // The scheduled sweep, once the grace has passed.
      srv.db.prepare('UPDATE r2_pending_objects SET created_at = 0').run();
      await drainPendingObjects(
        srv.env.DB as D1Database,
        { 'project-storage': srv.bucket as never },
        null,
        { olderThanMs: 60 * 60 * 1000 }
      );
      expect(storedProjectObjects(srv), label).toEqual(before);
    }
  });

  it('stores no preference the floor or a rotation overtook between its check and its write (#2622)', async () => {
    // Re-check finding 3: a version 1 "off" passes the check just before
    // the floor, which commits before the record is written.
    const { srv, account } = await classical();
    await recordFloor(srv, account);
    const floor = liftFloor(srv);
    const push = srv.statements.push.bind(srv.statements);
    let armed = true;
    srv.statements.push = (...sql: string[]) => {
      if (
        armed &&
        sql.some((text) =>
          text.includes('INSERT INTO e2ee_project_preferences')
        )
      ) {
        armed = false;
        floor.land();
      }
      return push(...sql);
    };
    try {
      const write = await srv.call('PUT', PREFERENCES, {
        user: USER,
        body: await signed(srv, preferenceBody(1, false))
      });
      expect(armed).toBe(false);
      expect(write.status).toBe(409);
      expect(await write.json()).toMatchObject({
        code: PQ_PREFERENCE_KEY_STALE_CODE
      });
    } finally {
      srv.statements.push = push;
    }
    expect(
      srv.db
        .prepare(
          'SELECT COUNT(*) AS n FROM e2ee_project_preferences WHERE user_id = ?'
        )
        .get(USER)
    ).toEqual({ n: 0 });
  });

  it('waits for every upload before it cleans up, leaving no object untracked (#2622)', async () => {
    // Re-check 2, finding 1: one asset's put fails while another is still
    // in flight. Cleanup must not run, and drop records, before that one
    // has landed, or its bytes stay in R2 with nothing to remove them.
    const { srv } = await classical();
    const before = storedProjectObjects(srv);
    const slow = deferred();
    let assetPuts = 0;
    let slowStarted = false;
    const { put } = srv.bucket;
    srv.bucket.put = vi.fn(
      async (key: string, value: ArrayBuffer | Uint8Array) => {
        if (key.includes('/assets/')) {
          assetPuts += 1;
          if (assetPuts === 1) throw new Error('R2 put failed');
          slowStarted = true;
          await slow.promise;
        }
        srv.bucket.objects.set(key, new Uint8Array(value).slice().buffer);
      }
    );
    try {
      const pending = srv.call('POST', '/api/projects', {
        user: USER,
        body: importedCreateBody()
      });
      await vi.waitFor(() => expect(slowStarted).toBe(true));
      // Long enough for a cleanup that does not wait to finish.
      await settle();
      slow.resolve();
      const response = await pending;
      expect(response.status).toBeGreaterThanOrEqual(500);
      await settle();
    } finally {
      srv.bucket.put = put;
    }
    expect(assetPuts).toBe(2);
    expect(projectCount(srv)).toBe(0);
    expect(untracked(srv, before)).toEqual([]);
  });

  it('commits nothing once the sweep has settled its upload, and the sweep never deletes a committed object (#2622)', async () => {
    // Re-check 2, finding 2, as far as this PR goes: the commit requires
    // its pending records, so once a sweep has reclaimed the upload and
    // settled its record the stalled request commits nothing. A commit
    // landing between the sweep's delete and its settle is the stalled-
    // over-grace race shared with encrypted writers, tracked in #2628.
    const { drainPendingObjects } =
      await import('@openzcad/cloudflare-adapters');
    const { srv } = await classical();
    const stall = deferred();
    let stored = false;
    const { put } = srv.bucket;
    srv.bucket.put = vi.fn(
      async (key: string, value: ArrayBuffer | Uint8Array) => {
        srv.bucket.objects.set(key, new Uint8Array(value).slice().buffer);
        if (key.includes('/documents/')) {
          stored = true;
          await stall.promise;
        }
      }
    );
    try {
      const pending = srv.call('POST', '/api/projects', {
        user: USER,
        body: createBody()
      });
      await vi.waitFor(() => expect(stored).toBe(true));
      // An hour on: the sweep takes the stalled write's record.
      srv.db.prepare('UPDATE r2_pending_objects SET created_at = 0').run();
      await drainPendingObjects(
        srv.env.DB as D1Database,
        { 'project-storage': srv.bucket as never },
        null,
        { olderThanMs: 60 * 60 * 1000 }
      );
      expect(storedProjectObjects(srv)).toEqual([]);
      stall.resolve();
      const response = await pending;
      const text = await response.text();
      expect(response.status, text).toBe(503);
      expect(JSON.parse(text)).toMatchObject({
        code: 'PROJECT_STORAGE_CLEANUP_PENDING'
      });
    } finally {
      srv.bucket.put = put;
    }
    expect(projectCount(srv)).toBe(0);

    // A write that commits first keeps its objects through a later sweep.
    const created = await srv.call('POST', '/api/projects', {
      user: USER,
      body: createBody()
    });
    expect(created.status).toBe(201);
    const kept = storedProjectObjects(srv);
    expect(kept.length).toBeGreaterThan(0);
    srv.db.prepare('UPDATE r2_pending_objects SET created_at = 0').run();
    await drainPendingObjects(
      srv.env.DB as D1Database,
      { 'project-storage': srv.bucket as never },
      null,
      { olderThanMs: 60 * 60 * 1000 }
    );
    expect(storedProjectObjects(srv)).toEqual(kept);
  });

  it('uploads nothing for an account erased while its create was in flight (#2622)', async () => {
    // Re-check 2, finding 3: the create authenticated before a full account
    // deletion finished; by its first pending record the users row is gone.
    const { srv } = await classical();
    const push = srv.statements.push.bind(srv.statements);
    let armed = true;
    srv.statements.push = (...sql: string[]) => {
      if (
        armed &&
        sql.some((text) =>
          text.includes('SELECT COUNT(*) AS project_count FROM projects')
        )
      ) {
        armed = false;
        srv.db.exec('PRAGMA foreign_keys = OFF');
        srv.db.prepare('DELETE FROM users WHERE id = ?').run(USER);
        srv.db.exec('PRAGMA foreign_keys = ON');
      }
      return push(...sql);
    };
    vi.mocked(srv.bucket.put).mockClear();
    try {
      const response = await srv.call('POST', '/api/projects', {
        user: USER,
        body: createBody()
      });
      expect(armed).toBe(false);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      srv.statements.push = push;
    }
    expect(vi.mocked(srv.bucket.put).mock.calls).toEqual([]);
    expect(storedProjectObjects(srv)).toEqual([]);
    expect(projectCount(srv)).toBe(0);
  });

  it('stores a preference across a device-list append that keeps the key, and refuses one a rotation overtook (#2622)', async () => {
    // Re-check 2, finding 4: another device appends between the check and
    // the write. The same key is no reason to refuse (nor to answer 401);
    // a rotation is, with the retryable stale-key answer.
    const { srv, account } = await classical();
    await recordFloor(srv, account);
    const lands = async (rotate: boolean) => {
      const head = (
        srv.db
          .prepare(
            'SELECT MAX(sequence) AS head FROM e2ee_device_list_entries WHERE user_id = ?'
          )
          .get(USER) as { head: number }
      ).head;
      const appended = await appendPq(
        srv,
        account,
        await nextPqEntry(account, { rotate })
      );
      expect(appended.status, await appended.clone().text()).toBe(200);
      const rows = srv.db
        .prepare(
          'SELECT * FROM e2ee_device_list_entries WHERE user_id = ? AND sequence > ?'
        )
        .all(USER, head) as Record<string, string | number>[];
      srv.db
        .prepare(
          'DELETE FROM e2ee_device_list_entries WHERE user_id = ? AND sequence > ?'
        )
        .run(USER, head);
      return () => {
        for (const row of rows) {
          srv.db
            .prepare(
              `INSERT INTO e2ee_device_list_entries
                 (user_id, generation, sequence, entry, signature, entry_hash, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              row.user_id!,
              row.generation!,
              row.sequence!,
              row.entry!,
              row.signature!,
              row.entry_hash!,
              row.created_at!
            );
        }
      };
    };
    const putRacing = async (
      land: () => void,
      body: ReturnType<typeof preferenceBody>
    ) => {
      const push = srv.statements.push.bind(srv.statements);
      let armed = true;
      srv.statements.push = (...sql: string[]) => {
        if (
          armed &&
          sql.some((text) =>
            text.includes('INSERT INTO e2ee_project_preferences')
          )
        ) {
          armed = false;
          land();
        }
        return push(...sql);
      };
      try {
        const write = await srv.call('PUT', PREFERENCES, { user: USER, body });
        expect(armed).toBe(false);
        return write;
      } finally {
        srv.statements.push = push;
      }
    };

    const key = await currentKey(srv);
    const same = await putRacing(
      await lands(false),
      await signed(srv, preferenceBody(1, false, key))
    );
    expect(same.status, await same.clone().text()).toBe(200);

    const rotated = await putRacing(
      await lands(true),
      await signed(srv, preferenceBody(2, false, await currentKey(srv)))
    );
    expect(rotated.status).toBe(409);
    expect(await rotated.json()).toMatchObject({
      code: PQ_PREFERENCE_KEY_STALE_CODE
    });
    expect(
      (
        srv.db
          .prepare(
            'SELECT sequence FROM e2ee_project_preferences WHERE user_id = ?'
          )
          .get(USER) as { sequence: number }
      ).sequence
    ).toBe(1);
  });

  it('creates nothing inline for an account erased while its create was in flight, without object storage (#2622)', async () => {
    // Re-check 3, finding 2: a deployment with neither bucket stores the
    // document in D1 and records no pending objects; the insert itself
    // must refuse an owner whose users row is gone.
    const { srv } = await classical();
    srv.env.PROJECT_STORAGE = undefined;
    srv.env.ARTIFACTS = undefined;
    const push = srv.statements.push.bind(srv.statements);
    let armed = true;
    srv.statements.push = (...sql: string[]) => {
      if (
        armed &&
        sql.some((text) =>
          text.includes('SELECT COUNT(*) AS project_count FROM projects')
        )
      ) {
        armed = false;
        srv.db.exec('PRAGMA foreign_keys = OFF');
        srv.db.prepare('DELETE FROM users WHERE id = ?').run(USER);
        srv.db.exec('PRAGMA foreign_keys = ON');
      }
      return push(...sql);
    };
    try {
      const response = await srv.call('POST', '/api/projects', {
        user: USER,
        body: createBody()
      });
      const text = await response.text();
      expect(armed).toBe(false);
      expect(response.status, text).toBe(401);
      expect(JSON.parse(text)).toMatchObject({ code: 'AUTH_REQUIRED' });
    } finally {
      srv.statements.push = push;
    }
    expect(projectCount(srv)).toBe(0);
  });

  it('answers the retryable cleanup code when an asset key is being removed as the insert commits (#2622)', async () => {
    // Re-check 3, finding 3: migration 0050's asset guard refuses the
    // insert while a cleanup claims one of its keys; the client retries
    // PROJECT_STORAGE_CLEANUP_PENDING, not PROJECT_DOCUMENT_UNAVAILABLE.
    const { srv } = await classical();
    const before = new Set(srv.bucket.objects.keys());
    const push = srv.statements.push.bind(srv.statements);
    let armed = true;
    srv.statements.push = (...sql: string[]) => {
      if (
        armed &&
        sql.some((text) => /^\s*INSERT INTO projects\b/.test(text))
      ) {
        armed = false;
        for (const key of srv.bucket.objects.keys()) {
          if (before.has(key) || !key.includes('/assets/')) continue;
          srv.db
            .prepare(
              `INSERT INTO r2_key_tombstones (object_key, token, created_at)
               VALUES (?, 'cleanup_elsewhere', ?)`
            )
            .run(key, Date.now());
        }
      }
      return push(...sql);
    };
    try {
      const response = await srv.call('POST', '/api/projects', {
        user: USER,
        body: importedCreateBody()
      });
      const text = await response.text();
      expect(armed).toBe(false);
      expect(response.status, text).toBe(503);
      expect(JSON.parse(text)).toMatchObject({
        code: 'PROJECT_STORAGE_CLEANUP_PENDING'
      });
    } finally {
      srv.statements.push = push;
    }
    expect(projectCount(srv)).toBe(0);
  });
});

describe('the shared pending-object sweep (#2622)', () => {
  it('retries a project-scoped purge whose delete failed, and reports it unfinished until the object is gone', async () => {
    // Re-check 3: a project's purge drains its pending records young and
    // old. A delete that fails must leave the record where the next pass
    // of the same purge finds it, so the purge never reports complete
    // while the bytes remain.
    const { drainPendingObjects, recordPendingObject } =
      await import('@openzcad/cloudflare-adapters');
    const { srv } = await classical();
    const db = srv.env.DB as D1Database;
    const projectId = `proj_${crypto.randomUUID()}`;
    const key = `e2ee/${projectId}/v/blob.${crypto.randomUUID()}`;
    expect(
      await recordPendingObject(db, {
        key,
        attempt: 'attempt_purge',
        projectId,
        ownerUserId: USER,
        bytes: 4,
        bucket: 'artifacts'
      })
    ).toBe('recorded');
    srv.bucket.objects.set(key, new Uint8Array(4).buffer);
    const buckets = { artifacts: srv.bucket as never };
    const { delete: remove } = srv.bucket;
    srv.bucket.delete = vi.fn(async () => {
      throw new Error('R2 is down');
    });
    try {
      expect(
        await drainPendingObjects(db, buckets, projectId, { olderThanMs: 0 })
      ).toBe(true);
    } finally {
      srv.bucket.delete = remove;
    }
    expect(srv.bucket.objects.has(key)).toBe(true);
    // The same purge, once R2 recovers.
    await drainPendingObjects(db, buckets, projectId, { olderThanMs: 0 });
    expect(srv.bucket.objects.has(key)).toBe(false);
  });
});

describe('the pending-object commit deadline (#2628)', () => {
  /** Every pending record, aged to exactly `ms` by D1's clock. */
  const age = (srv: Server, ms: number) => {
    srv.db
      .prepare(
        `UPDATE r2_pending_objects
         SET created_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ?`
      )
      .run(ms);
  };

  async function sweep(srv: Server): Promise<void> {
    const { drainPendingObjects, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    await drainPendingObjects(
      srv.env.DB as D1Database,
      { 'project-storage': srv.bucket as never },
      null,
      { olderThanMs: PENDING_OBJECT_GRACE_MS }
    );
  }

  /** Runs `meanwhile` just before the write's commit batch. */
  function atCommit(srv: Server, meanwhile: () => Promise<void> | void) {
    const db = srv.env.DB as D1Database;
    const batch = db.batch.bind(db);
    let armed = true;
    db.batch = async (statements: D1PreparedStatement[]) => {
      if (
        armed &&
        statements.some((statement) =>
          (statement as unknown as { sql?: string }).sql?.includes(
            'INSERT INTO projects'
          )
        )
      ) {
        armed = false;
        await meanwhile();
      }
      return batch(statements);
    };
    return {
      fired: () => !armed,
      restore: () => {
        db.batch = batch;
      }
    };
  }

  it('refuses a plaintext create, adoption or copy stalled to its deadline, and the sweep reclaims its upload', async () => {
    const { PENDING_OBJECT_COMMIT_DEADLINE_MS, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const { srv } = await classical();
    const sourceId = await plaintextSource(srv);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const before = storedProjectObjects(srv);
      const projects = projectCount(srv);
      // Its own cleanup fails too, so only the sweep can remove the upload.
      const { delete: remove } = srv.bucket;
      srv.bucket.delete = vi.fn(async () => {
        throw new Error('R2 is down');
      });
      const stall = atCommit(srv, () =>
        age(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS)
      );
      try {
        const response = await srv.call('POST', path, { user: USER, body });
        const text = await response.text();
        expect(stall.fired(), label).toBe(true);
        expect(response.status, `${label}: ${text}`).toBe(503);
        expect(JSON.parse(text), label).toMatchObject({
          code: 'PROJECT_STORAGE_CLEANUP_PENDING'
        });
      } finally {
        stall.restore();
        srv.bucket.delete = remove;
      }
      expect(projectCount(srv), label).toBe(projects);
      const left = storedProjectObjects(srv).filter(
        (key) => !before.includes(key)
      );
      expect(
        left.length,
        `${label}: its upload is still there`
      ).toBeGreaterThan(0);
      expect(untracked(srv, before), label).toEqual([]);
      // Past the deadline but inside the grace: nobody may commit it and
      // the sweep does not take it yet.
      age(srv, PENDING_OBJECT_GRACE_MS - 60_000);
      await sweep(srv);
      expect(storedProjectObjects(srv), label).toEqual([...before, ...left]);
      // At the grace, the sweep removes it.
      age(srv, PENDING_OBJECT_GRACE_MS);
      await sweep(srv);
      expect(storedProjectObjects(srv), label).toEqual(before);
      expect(
        srv.db.prepare('SELECT COUNT(*) AS n FROM r2_pending_objects').get(),
        label
      ).toEqual({ n: 0 });
    }
  });

  it('commits a plaintext create, adoption or copy before its deadline, though the sweep runs between its upload and its commit and right after', async () => {
    const { PENDING_OBJECT_COMMIT_DEADLINE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const { srv } = await classical();
    const sourceId = await plaintextSource(srv);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const before = storedProjectObjects(srv);
      let uploaded: string[] = [];
      const stall = atCommit(srv, async () => {
        // A minute short of the deadline, the sweep runs: it takes nothing.
        age(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS - 60_000);
        uploaded = storedProjectObjects(srv);
        await sweep(srv);
        expect(storedProjectObjects(srv), label).toEqual(uploaded);
      });
      try {
        const response = await srv.call('POST', path, { user: USER, body });
        const text = await response.text();
        expect(stall.fired(), label).toBe(true);
        expect(response.status, `${label}: ${text}`).toBe(201);
      } finally {
        stall.restore();
      }
      expect(uploaded.length, label).toBeGreaterThan(before.length);
      // Right after the commit, a sweep of everything aged keeps it.
      srv.db.prepare('UPDATE r2_pending_objects SET created_at = 0').run();
      await sweep(srv);
      for (const key of uploaded) {
        expect(srv.bucket.objects.has(key), `${label}: ${key}`).toBe(true);
      }
    }
  });
});
