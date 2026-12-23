/**
 * `DELETE /api/projects/:id` with an expected document version (#3159): the
 * real Worker over SQLite with every migration applied. The version is
 * checked by the statement that starts the deletion, so a save landing
 * anywhere before it is kept, whole, and none lands after it.
 */
import { beforeAll, describe, expect, it, type Mock } from 'vitest';
import worker from '../apps/web/worker/index';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import {
  addPrimitiveFeature,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  toUserId,
  type CreateProjectResponse,
  type ProjectDocument
} from '@openzcad/shared';
import {
  createEncrypted,
  device,
  edited,
  initialDocument,
  makeAccount,
  newServer,
  OTHER,
  OWNER,
  rows,
  type Account,
  type Server
} from './support/e2ee-documents';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

let owner: Account;
let other: Account;
beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop']);
  other = await makeAccount(OTHER, ['other_laptop']);
});

const CLAIM = 'INSERT OR IGNORE INTO project_copy_cleanup_claims';

/** A server whose statements `action` sees just before each one runs. */
function watchedServer(action: (sql: string) => void): Server {
  const db = migratedDatabase();
  return newServer([owner], db, {
    DB: sqliteD1(db, { onStatement: action })
  });
}

function withBox(document: ProjectDocument): ProjectDocument {
  return withoutDerivedProjection(
    addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    })
  );
}

async function createPlain(srv: Server): Promise<ProjectDocument> {
  const response = await srv.call('POST', '/api/projects', {
    body: { name: 'spline', initialDocument: initialDocument('spline') }
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as CreateProjectResponse).document;
}

async function save(srv: Server, document: ProjectDocument, from: number) {
  return srv.call('PUT', `/api/projects/${document.projectId}/document`, {
    body: { projectId: document.projectId, expectedVersion: from, document }
  });
}

const path = (projectId: string) => `/api/projects/${projectId}`;

const destroy = (
  srv: Server,
  projectId: string,
  body?: unknown,
  user: string = OWNER
) => srv.call('DELETE', path(projectId), { user, body });

/** Every row of every table but the request counters, and every object. */
function stored(srv: Server) {
  const tables = rows<{ name: string }>(
    srv,
    `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%rate_limit%'
     ORDER BY name`
  );
  return {
    rows: Object.fromEntries(
      tables.map(({ name }) => [name, rows(srv, `SELECT * FROM "${name}"`)])
    ),
    objects: [...srv.bucket.objects.keys()].sort()
  };
}

function roomFetch(srv: Server) {
  const room = srv.env.PROJECT_ROOM as {
    getByName: () => { fetch: Mock<() => Promise<Response>> };
  };
  return room.getByName().fetch;
}

/** The refusal, and that it touched nothing: rows, objects or the room. */
async function expectKept(
  srv: Server,
  response: Response,
  projectId: string,
  currentVersion: number,
  before: ReturnType<typeof stored>
) {
  expect(response.status).toBe(409);
  // The body a save at a stale version gets.
  await expect(response.json()).resolves.toEqual({
    error: `Project ${projectId} has a newer remote revision.`,
    code: 'REVISION_CONFLICT',
    currentVersion
  });
  expect(stored(srv)).toEqual(before);
  expect(srv.bucket.delete).not.toHaveBeenCalled();
  expect(roomFetch(srv)).not.toHaveBeenCalled();
}

function expectGone(srv: Server, projectId: string) {
  expect(rows(srv, 'SELECT id FROM projects WHERE id = ?', projectId)).toEqual(
    []
  );
  expect(rows(srv, 'SELECT * FROM project_copy_cleanup_claims')).toEqual([]);
  expect([...srv.bucket.objects.keys()]).toEqual([]);
}

describe('a deletion that expects a version', () => {
  it('destroys a project still at that version', async () => {
    const srv = newServer([owner]);
    const { projectId, version } = await createPlain(srv);
    expect(srv.bucket.objects.size).toBeGreaterThan(0);
    const response = await destroy(srv, projectId, {
      expectedVersion: version
    });
    expect(response.status).toBe(204);
    expectGone(srv, projectId);
  });

  it('refuses a project saved since, and removes nothing', async () => {
    const srv = newServer([owner]);
    const made = await createPlain(srv);
    const boxed = withBox(made);
    expect((await save(srv, boxed, made.version)).status).toBe(200);
    srv.bucket.delete.mockClear();
    const before = stored(srv);
    await expectKept(
      srv,
      await destroy(srv, made.projectId, { expectedVersion: made.version }),
      made.projectId,
      boxed.version,
      before
    );
    // Still the owner's to edit: the refusal left no fence behind.
    const again = withBox(boxed);
    expect((await save(srv, again, boxed.version)).status).toBe(200);
  });

  it('refuses when a save lands between its owner check and the deletion', async () => {
    let before: ReturnType<typeof stored> | undefined;
    const srv = watchedServer((sql) => {
      if (before || !sql.includes(CLAIM)) return;
      // The other device's save, at the last moment one is possible.
      srv.db
        .prepare(
          'UPDATE projects SET document_version = document_version + 1 WHERE id = ?'
        )
        .run(projectId);
      before = stored(srv);
    });
    const { projectId, version } = await createPlain(srv);
    const response = await destroy(srv, projectId, {
      expectedVersion: version
    });
    expect(before).toBeDefined();
    await expectKept(srv, response, projectId, version + 1, before!);
  });

  it('lets no save land once it has begun', async () => {
    const srv = newServer([owner]);
    const made = await createPlain(srv);
    const saves: number[] = [];
    roomFetch(srv).mockImplementation(async () => {
      saves.push((await save(srv, withBox(made), made.version)).status);
      return new Response(null, { status: 204 });
    });
    const response = await destroy(srv, made.projectId, {
      expectedVersion: made.version
    });
    expect(response.status).toBe(204);
    expect(saves).toEqual([404]);
    expectGone(srv, made.projectId);
  });

  it('resumes its own deletion after a storage failure', async () => {
    const srv = newServer([owner]);
    const { projectId, version } = await createPlain(srv);
    srv.bucket.delete.mockRejectedValueOnce(new Error('R2 is down'));
    expect(
      (await destroy(srv, projectId, { expectedVersion: version })).status
    ).toBeGreaterThanOrEqual(500);
    expect(
      rows(srv, 'SELECT id FROM projects WHERE id = ?', projectId)
    ).toHaveLength(1);
    const retried = await destroy(srv, projectId, {
      expectedVersion: version
    });
    expect(retried.status).toBe(204);
    expectGone(srv, projectId);
  });

  it('does not join a deletion already begun at another version', async () => {
    const srv = newServer([owner]);
    const { projectId, version } = await createPlain(srv);
    srv.db
      .prepare(
        `INSERT INTO project_copy_cleanup_claims (project_id, claimed_at)
         VALUES (?, '2026-12-01T00:00:00.000Z')`
      )
      .run(projectId);
    srv.bucket.delete.mockClear();
    const before = stored(srv);
    await expectKept(
      srv,
      await destroy(srv, projectId, { expectedVersion: version + 1 }),
      projectId,
      version,
      before
    );
  });

  it('holds before the encrypted share-link tables exist', async () => {
    const srv = newServer([owner]);
    const { projectId, version } = await createPlain(srv);
    srv.db.exec('ALTER TABLE e2ee_share_links RENAME TO e2ee_share_links_off');
    const before = stored(srv);
    srv.bucket.delete.mockClear();
    await expectKept(
      srv,
      await destroy(srv, projectId, { expectedVersion: version + 1 }),
      projectId,
      version,
      before
    );
  });
});

describe('a deletion that expects no version', () => {
  it.each([
    ['no body', undefined],
    ['an empty object', {}]
  ])('destroys whatever is stored, with %s', async (_label, body) => {
    const srv = newServer([owner]);
    const made = await createPlain(srv);
    expect((await save(srv, withBox(made), made.version)).status).toBe(200);
    expect((await destroy(srv, made.projectId, body)).status).toBe(204);
    expectGone(srv, made.projectId);
  });
});

describe('a deletion that is not allowed', () => {
  it.each([
    ['a string', '{"expectedVersion":"1"}'],
    ['a negative number', '{"expectedVersion":-1}'],
    ['a fraction', '{"expectedVersion":1.5}'],
    ['null', '{"expectedVersion":null}'],
    ['a body that is no object', '[1]'],
    ['a body that is no JSON', 'expectedVersion=1']
  ])('answers 400 to %s and removes nothing', async (_label, body) => {
    const srv = newServer([owner]);
    const { projectId } = await createPlain(srv);
    srv.bucket.delete.mockClear();
    const before = stored(srv);
    const response = await worker.fetch(
      new Request(`https://example.com${path(projectId)}`, {
        method: 'DELETE',
        headers: { 'x-openzcad-development-user': OWNER },
        body
      }),
      srv.env
    );
    expect(response.status).toBe(400);
    expect(stored(srv)).toEqual(before);
    expect(srv.bucket.delete).not.toHaveBeenCalled();
  });

  it('answers a stranger, a member and a missing project alike, whatever version they name', async () => {
    const srv = newServer([owner, other]);
    const { projectId, version } = await createPlain(srv);
    const before = stored(srv);
    const answers = async (id: string, user: string) =>
      Promise.all(
        [
          undefined,
          { expectedVersion: version },
          { expectedVersion: version + 1 }
        ].map(async (body) => {
          const response = await destroy(srv, id, body, user);
          const text = await response.text();
          return [response.status, text.replace(id, 'the project')];
        })
      );
    const missing = await answers('proj_missing', OWNER);
    expect(missing.map(([status]) => status)).toEqual([404, 404, 404]);
    expect(new Set(missing.map((row) => JSON.stringify(row))).size).toBe(1);
    const stranger = await answers(projectId, OTHER);
    expect(stranger).toEqual(missing);
    expect(stored(srv)).toEqual(before);
    // An editor sees the project, and still may not delete it.
    srv.db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'editor', ?, 0, 0)`
      )
      .run(projectId, OTHER, OWNER);
    expect(await answers(projectId, OTHER)).toEqual(missing);
    expect(
      rows(srv, 'SELECT id FROM projects WHERE id = ?', projectId)
    ).toHaveLength(1);
  });
});

describe('an end-to-end encrypted project', () => {
  it('is kept with its versions, keys and bodies once saved again, and destroyed at the version expected', async () => {
    const srv = newServer([owner]);
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const next = edited(document, 'Renamed elsewhere');
    await laptop.store.saveProjectDocument({
      projectId: document.projectId,
      expectedVersion: document.version,
      document: next
    });
    srv.bucket.delete.mockClear();
    roomFetch(srv).mockClear();
    const before = stored(srv);
    expect(before.rows.e2ee_project_versions).not.toEqual([]);
    await expectKept(
      srv,
      await destroy(srv, document.projectId, {
        expectedVersion: document.version
      }),
      document.projectId,
      next.version,
      before
    );
    const response = await destroy(srv, document.projectId, {
      expectedVersion: next.version
    });
    expect(response.status).toBe(204);
    expectGone(srv, document.projectId);
    expect(rows(srv, 'SELECT * FROM e2ee_project_versions')).toEqual([]);
  });

  it('is kept when an encrypted save lands just before the deletion begins', async () => {
    const srv = newServer([owner]);
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const next = edited(document, 'Renamed elsewhere');
    const db = srv.env.DB as D1Database;
    let saved = false;
    // The deletion alone goes through this binding: its claim waits for the
    // other device's whole save.
    const service = new D1R2PersistenceService({
      ...srv.env,
      DB: new Proxy(db, {
        get(target, key) {
          if (key !== 'prepare') {
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function'
              ? (value as (...args: unknown[]) => unknown).bind(target)
              : value;
          }
          return (sql: string) => {
            const statement = target.prepare(sql);
            if (!sql.includes(CLAIM)) return statement;
            return {
              bind: (...values: unknown[]) => ({
                run: async () => {
                  await laptop.store.saveProjectDocument({
                    projectId: document.projectId,
                    expectedVersion: document.version,
                    document: next
                  });
                  saved = true;
                  return statement.bind(...values).run();
                }
              })
            };
          };
        }
      })
    });
    await expect(
      service.deleteProject(
        toUserId(OWNER),
        document.projectId,
        document.version
      )
    ).rejects.toMatchObject({
      name: 'RevisionConflictError',
      currentVersion: next.version
    });
    expect(saved).toBe(true);
    await expect(
      laptop.store.loadProject(document.projectId)
    ).resolves.toMatchObject({ name: 'Renamed elsewhere' });
  });
});

describe('the in-memory account store', () => {
  it('checks the expected version too', async () => {
    const env = {
      ENVIRONMENT: 'development' as const,
      AUTH_MODE: 'development' as const
    };
    const send = (method: string, url: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://example.com${url}`, {
          method,
          headers: { 'x-openzcad-development-user': 'user_memory_delete' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        }),
        env
      );
    const created = await send('POST', '/api/projects', { name: 'Memory' });
    const { document } = (await created.json()) as CreateProjectResponse;
    const refused = await send('DELETE', path(document.projectId), {
      expectedVersion: document.version + 1
    });
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      code: 'REVISION_CONFLICT',
      currentVersion: document.version
    });
    expect((await send('GET', path(document.projectId))).status).toBe(200);
    expect(
      (
        await send('DELETE', path(document.projectId), {
          expectedVersion: document.version
        })
      ).status
    ).toBe(204);
    expect((await send('GET', path(document.projectId))).status).toBe(404);
  });
});
