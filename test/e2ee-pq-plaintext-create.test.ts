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
    ...extraEnv
  });
  const account = await seedClassicalAccount(srv.db, USER, ['dev_a']);
  return { srv, account };
}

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
      body: preferenceBody(1, false)
    });
    expect(off.status, await off.clone().text()).toBe(200);
    await expectAll(srv, await plaintextSource(srv), 201);
  });

  it('keeps classical records version 1: one naming a key is refused before the floor', async () => {
    const { srv } = await classical();
    const named = await srv.call('PUT', PREFERENCES, {
      user: USER,
      body: preferenceBody(1, false, { generation: 1, keySequence: 0 })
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
      body: preferenceBody(1, false)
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
      body: preferenceBody(1, false, await currentKey(srv))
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
      body: preferenceBody(1, false, await currentKey(srv))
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
      body: preferenceBody(1, true, await currentKey(srv))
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
        body: preferenceBody(1, false)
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
});
