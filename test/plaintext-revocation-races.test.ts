/**
 * Access withdrawn while an admitted plaintext request is still in flight
 * (security audit group A1). A route checks access, then awaits something
 * the caller or storage paces — the request body, an R2 object, quota work —
 * and only then writes or returns content. Each test holds a request in that
 * gap, withdraws access, lets it finish, and requires that nothing lands and
 * nothing leaves:
 *
 * - comment and measurement writes by a member removed or demoted, or whose
 *   owner switched sharing off (csf_cfeebc99d0a96758e04326df,
 *   csf_23cb5b19b6decf3a89b2732c);
 * - a commenter link revoked, or its owner's sharing switched off
 *   (csf_b7f0f6460968e4025670d546);
 * - settings and personal AI credential writes across profile deletion
 *   (csf_620cd27ec8c87f25197ae2fd);
 * - REST document saves by an editor with edit leases off
 *   (csf_44d7e5e165466c1caa54f8d2);
 * - project, revision, artifact and raw-storage reads
 *   (csf_6113af53646c1486bab07f70).
 *
 * The independent review of the first fix added: writes whose admitting
 * session ended (sign-out, expiry by the database clock) while the body was
 * paced; a refused settings save that still dropped the AI credential, or
 * answered 409 for an ended session; comment reads returning rows after
 * access ended; and a commenter link expiring while its visitor paced the
 * body. Its scoped re-check added: a provider change that lost a race to a
 * concurrent save in the same millisecond still dropped the credential;
 * comment reads and the rows a comment write returns leaving after the
 * session ended, access ended or the project was encrypted; and a refused
 * R2 save whose cleanup delete failed leaving its object untracked.
 *
 * Everything runs over real SQLite with every migration applied, and the
 * same requests complete for a member whose access did not change.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import worker from '../apps/web/worker/index';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  frozenShareDocument
} from '@openzcad/document-core';
import { ProjectNotFoundError } from '@openzcad/persistence';
import {
  DEFAULT_APP_SETTINGS,
  encodeImportedMeshPayload,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import { readLegacyProjectStorage } from '../apps/web/worker/legacyProjectReads';
import { ACCOUNT_STATISTICS_VERSION } from '../apps/web/worker/glimpseContract';
import { ProjectCollaborationRoom } from '../apps/web/worker/e2eeRoom';
import { LIBRARY_FOLDERS_ROUTE } from '../apps/web/worker/libraryFolderSets';
import { SHARE_LINK_NAMES_ROUTE } from '../apps/web/worker/shareLinkNames';
import {
  createInvitation,
  hashProjectInvitationToken
} from '../apps/web/worker/sharing';
import {
  createRoomContext,
  installWorkerSocketGlobals
} from './collaboration-room-harness';
import { objectBucket } from './support/e2ee-documents';
import { seedClassicalAccount } from './support/e2ee-pq';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const OWNER = toUserId('user_race_owner');
const EDITOR = toUserId('user_race_editor');
const STAMP = '2026-12-04T00:00:00.000Z';

/**
 * A request body that sends `head`, then waits: `reached` resolves once the
 * Worker asks for more (it passed its access check and is reading), and
 * `release` sends `tail` and ends the body.
 */
function stalledBody(head: string, tail: string) {
  const encoder = new TextEncoder();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reachedResolve!: () => void;
  const reached = new Promise<void>((resolve) => {
    reachedResolve = resolve;
  });
  let sentHead = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentHead) {
        sentHead = true;
        controller.enqueue(encoder.encode(head));
        return;
      }
      reachedResolve();
      await released;
      controller.enqueue(encoder.encode(tail));
      controller.close();
    }
  });
  return { body, reached, release };
}

/** Sends `body` split in two, withdrawing access between the halves. */
async function racedRequest(
  env: Record<string, unknown>,
  url: string,
  init: { method: string; headers: Record<string, string> },
  body: string,
  withdraw: () => void
): Promise<Response> {
  const split = Math.floor(body.length / 2);
  const stalled = stalledBody(body.slice(0, split), body.slice(split));
  const pending = worker.fetch(
    new Request(`https://example.com${url}`, {
      ...init,
      body: stalled.body,
      duplex: 'half'
    } as RequestInit & { duplex: 'half' }),
    env
  );
  await stalled.reached;
  withdraw();
  stalled.release();
  return pending;
}

interface Fixture {
  db: DatabaseSync;
  document: ProjectDocument;
  env: Record<string, unknown> & { DB: D1Database };
  /** Runs before each statement, as another writer committing first. */
  hook: { before: ((sql: string) => void) | null };
}

function fixture(extra: Record<string, unknown> = {}): Fixture {
  const db = migratedDatabase();
  for (const user of [OWNER, EDITOR])
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(user, `${user}@example.com`, STAMP);
  const document = createProjectDocument('Bracket', OWNER);
  db.prepare(
    `INSERT INTO projects
       (id, user_id, name, document_json, document_version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    document.projectId,
    OWNER,
    document.name,
    JSON.stringify(document),
    document.version,
    STAMP
  );
  db.prepare(
    `INSERT INTO project_members
       (project_id, user_id, role, added_by_user_id, created_at, updated_at)
     VALUES (?, ?, 'editor', ?, ?, ?)`
  ).run(document.projectId, EDITOR, OWNER, STAMP, STAMP);
  const hook: Fixture['hook'] = { before: null };
  const env = {
    ENVIRONMENT: 'development' as const,
    AUTH_MODE: 'development' as const,
    PROJECT_SHARING_ENABLED: 'true',
    // Measurement sync, whose routes these are.
    PROJECT_PERSONAL_SYNC_ENABLED: 'true',
    DB: sqliteD1(db, { onStatement: (sql) => hook.before?.(sql) }),
    ...extra
  };
  return { db, document, env, hook };
}

const withdrawals = {
  removed: (db: DatabaseSync) =>
    db.prepare('DELETE FROM project_members WHERE user_id = ?').run(EDITOR),
  demoted: (db: DatabaseSync) =>
    db
      .prepare("UPDATE project_members SET role = 'viewer' WHERE user_id = ?")
      .run(EDITOR),
  'sharing switched off': (db: DatabaseSync) =>
    db
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
         VALUES (?, '{"collaboration":{"enabled":false}}', 1, ?)`
      )
      .run(OWNER, STAMP)
};

function member(user: string) {
  return {
    'content-type': 'application/json',
    'x-openzcad-development-user': user
  };
}

function measurementBody(projectId: string, expectedRevision = 0): string {
  return JSON.stringify({
    expectedRevision,
    record: {
      projectId,
      version: 1,
      updatedAt: STAMP,
      display: { unit: 'mm', precision: 2, radialDisplay: 'diameter' },
      measurements: []
    }
  });
}

const anchor = { point: [1, 2, 3], documentVersion: 1 };

describe('a stalled measurement write', () => {
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    it(`lands nothing once the editor is ${name}`, async () => {
      const { db, document, env } = fixture();
      const response = await racedRequest(
        env,
        `/api/projects/${document.projectId}/measurements`,
        { method: 'PUT', headers: member(EDITOR) },
        measurementBody(document.projectId),
        () => withdraw(db)
      );
      expect(response.status).toBe(404);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM project_measurements').get()
      ).toEqual({ n: 0 });
    });
  }

  it('deletes nothing once the editor is removed', async () => {
    const { db, document, env } = fixture();
    const created = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${document.projectId}/measurements`,
        {
          method: 'PUT',
          headers: member(EDITOR),
          body: measurementBody(document.projectId)
        }
      ),
      env
    );
    expect(created.status).toBe(200);
    const response = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'DELETE', headers: member(EDITOR) },
      JSON.stringify({ expectedRevision: 1 }),
      () => withdrawals.removed(db)
    );
    expect(response.status).toBe(404);
    expect(
      db.prepare('SELECT revision FROM project_measurements').get()
    ).toEqual({ revision: 1 });
  });

  it('still lands, and still reports a stale revision, for a current editor', async () => {
    const { db, document, env } = fixture();
    const saved = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'PUT', headers: member(EDITOR) },
      measurementBody(document.projectId),
      () => undefined
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: 1 });
    const stale = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'PUT', headers: member(EDITOR) },
      measurementBody(document.projectId),
      () => undefined
    );
    expect(stale.status).toBe(409);
    expect(
      db.prepare('SELECT revision FROM project_measurements').get()
    ).toEqual({ revision: 1 });
  });
});

describe('a stalled member comment', () => {
  for (const name of ['removed', 'sharing switched off'] as const) {
    it(`lands nothing once the member is ${name === 'removed' ? name : `cut off (${name})`}`, async () => {
      const { db, document, env } = fixture();
      const response = await racedRequest(
        env,
        `/api/projects/${document.projectId}/comments`,
        { method: 'POST', headers: member(EDITOR) },
        JSON.stringify({ anchor, text: 'After my access ended' }),
        () => withdrawals[name](db)
      );
      expect(response.status).toBe(404);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
      ).toEqual({ n: 0 });
    });
  }

  it('resolves nothing once an editor resolving another’s thread is demoted', async () => {
    const { db, document, env } = fixture();
    const posted = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${document.projectId}/comments`,
        {
          method: 'POST',
          headers: member(OWNER),
          body: JSON.stringify({ anchor, text: 'Owner thread' })
        }
      ),
      env
    );
    const { comment } = (await posted.json()) as {
      comment: { commentId: string };
    };
    const response = await racedRequest(
      env,
      `/api/projects/${document.projectId}/comments/${comment.commentId}`,
      { method: 'PATCH', headers: member(EDITOR) },
      JSON.stringify({ resolved: true }),
      () => withdrawals.demoted(db)
    );
    expect(response.status).toBe(404);
    expect(
      db.prepare('SELECT resolved_at FROM project_comments').get()
    ).toEqual({ resolved_at: null });
  });

  it('still lands for a current member', async () => {
    const { db, document, env } = fixture();
    const response = await racedRequest(
      env,
      `/api/projects/${document.projectId}/comments`,
      { method: 'POST', headers: member(EDITOR) },
      JSON.stringify({ anchor, text: 'Still a member' }),
      () => undefined
    );
    expect(response.status).toBe(201);
    expect(
      db.prepare('SELECT author_user_id FROM project_comments').get()
    ).toEqual({ author_user_id: EDITOR });
  });
});

describe('a stalled commenter-link comment', () => {
  const linkToken = 'c'.repeat(43);

  async function withLink() {
    const fixed = fixture();
    await new D1R2PersistenceService(fixed.env).createProjectShareLink(
      OWNER,
      fixed.document.projectId,
      {
        shareLinkId: 'share_race',
        mode: 'tweak',
        tokenHash: await hashProjectInvitationToken(linkToken),
        createdAt: Math.floor(Date.now() / 1000),
        comments: true
      }
    );
    return fixed;
  }

  const post = (env: Fixture['env'], withdraw: () => void) =>
    racedRequest(
      env,
      '/api/share/comments',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-openzcad-share-token': linkToken
        }
      },
      JSON.stringify({ name: 'Sam', anchor, text: 'Through the link' }),
      withdraw
    );

  it('lands nothing once the link is revoked', async () => {
    const { db, env } = await withLink();
    const response = await post(env, () =>
      db
        .prepare(
          "UPDATE project_share_links SET revoked_at = created_at WHERE id = 'share_race'"
        )
        .run()
    );
    expect(response.status).toBe(404);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
    ).toEqual({ n: 0 });
  });

  it('lands nothing once the owner switches sharing off', async () => {
    const { db, env } = await withLink();
    const response = await post(env, () =>
      withdrawals['sharing switched off'](db)
    );
    expect(response.status).toBe(404);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
    ).toEqual({ n: 0 });
  });

  it('lands nothing once the project is trashed', async () => {
    const { db, document, env } = await withLink();
    const response = await post(env, () =>
      db
        .prepare("UPDATE projects SET status = 'deleted' WHERE id = ?")
        .run(document.projectId)
    );
    expect(response.status).toBe(404);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
    ).toEqual({ n: 0 });
  });

  it('lands, recorded against its link in the same row, while the link is live', async () => {
    const { db, env } = await withLink();
    const response = await post(env, () => undefined);
    expect(response.status).toBe(201);
    expect(
      db
        .prepare('SELECT author_user_id, share_link_id FROM project_comments')
        .get()
    ).toEqual({ author_user_id: null, share_link_id: 'share_race' });
  });
});

describe('a stalled settings or credential write across profile deletion', () => {
  // A well-formed session cookie: 43 base64url characters.
  const sessionToken = 'race-session-token'.padEnd(43, '0');
  const sessionHash = createHash('sha256').update(sessionToken).digest('hex');

  function signedIn() {
    const fixed = fixture({
      AUTH_MODE: 'email-code',
      SETTINGS_ENCRYPTION_KEY: btoa(
        String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))
      )
    });
    fixed.db
      .prepare(
        `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        sessionHash,
        OWNER,
        Math.floor(Date.now() / 1000),
        Math.floor(Date.now() / 1000) + 86_400
      );
    return fixed;
  }

  /** What the profile-scope deletion batch does to these rows. */
  function deleteProfile(db: DatabaseSync) {
    db.prepare('DELETE FROM user_settings WHERE user_id = ?').run(OWNER);
    db.prepare('DELETE FROM user_ai_credentials WHERE user_id = ?').run(OWNER);
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(OWNER);
    db.prepare('UPDATE users SET email = NULL WHERE id = ?').run(OWNER);
  }

  const headers = {
    'content-type': 'application/json',
    origin: 'https://example.com',
    cookie: `__Host-openzcad_session=${sessionToken}`
  };
  const settings = JSON.stringify({
    settings: DEFAULT_APP_SETTINGS,
    expectedRevision: 0
  });
  const credential = JSON.stringify({
    token: 'sk-race-credential-0000',
    expectedRevision: 0,
    provider: DEFAULT_APP_SETTINGS.assistant.provider
  });

  it('recreates no settings row', async () => {
    const { db, env } = signedIn();
    const response = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers },
      settings,
      () => deleteProfile(db)
    );
    expect(response.status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_settings').get()).toEqual(
      { n: 0 }
    );
  });

  it('recreates no personal AI credential', async () => {
    const { db, env } = signedIn();
    const response = await racedRequest(
      env,
      '/api/settings/assistant-credential',
      { method: 'PUT', headers },
      credential,
      () => deleteProfile(db)
    );
    expect(response.status).toBe(401);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 0 });
  });

  it('still saves both for a live session', async () => {
    const { db, env } = signedIn();
    const saved = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers },
      settings,
      () => undefined
    );
    expect(saved.status).toBe(200);
    const stored = await racedRequest(
      env,
      '/api/settings/assistant-credential',
      { method: 'PUT', headers },
      // Bound to the settings revision just saved (#2641).
      JSON.stringify({ ...JSON.parse(credential), expectedRevision: 1 }),
      () => undefined
    );
    expect(stored.status).toBe(200);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 1 });
    expect(db.prepare('SELECT revision FROM user_settings').get()).toEqual({
      revision: 1
    });
  });
});

describe('a REST save by an editor with edit leases off', () => {
  /** The next head an editor sends. */
  const next = (document: ProjectDocument) => ({
    ...document,
    name: 'Changed after access ended',
    version: document.version + 1
  });

  for (const [name, withdraw] of Object.entries(withdrawals)) {
    it(`replaces no head once the editor is ${name}`, async () => {
      const { db, document, env, hook } = fixture();
      const service = new D1R2PersistenceService(env);
      hook.before = (sql) => {
        if (/UPDATE projects SET document_json/.test(sql)) {
          hook.before = null;
          withdraw(db);
        }
      };
      await expect(
        service.saveDocument(EDITOR, {
          projectId: document.projectId,
          document: next(document),
          expectedVersion: document.version
        })
      ).rejects.toBeInstanceOf(ProjectNotFoundError);
      expect(
        db.prepare('SELECT name, document_version FROM projects').get()
      ).toEqual({ name: document.name, document_version: document.version });
    });
  }

  it('stores no revision once the editor is removed', async () => {
    const { db, document, env, hook } = fixture();
    const service = new D1R2PersistenceService(env);
    hook.before = (sql) => {
      if (/UPDATE projects SET document_json/.test(sql)) {
        hook.before = null;
        withdrawals.removed(db);
      }
    };
    await expect(
      service.saveRevision(EDITOR, {
        projectId: document.projectId,
        document: next(document),
        expectedVersion: document.version,
        reason: 'After removal'
      })
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual({
      n: 0
    });
    expect(db.prepare('SELECT document_version FROM projects').get()).toEqual({
      document_version: document.version
    });
  });

  it('still saves for a current editor and the owner, and keeps version conflicts', async () => {
    const { db, document, env } = fixture();
    const service = new D1R2PersistenceService(env);
    await service.saveDocument(EDITOR, {
      projectId: document.projectId,
      document: next(document),
      expectedVersion: document.version
    });
    await expect(
      service.saveDocument(OWNER, {
        projectId: document.projectId,
        document: next(document),
        expectedVersion: document.version
      })
    ).rejects.toMatchObject({ name: 'RevisionConflictError' });
    expect(db.prepare('SELECT document_version FROM projects').get()).toEqual({
      document_version: document.version + 1
    });
  });
});

describe('a read in flight when access ends', () => {
  it('returns no project head', async () => {
    const { db, document, env, hook } = fixture();
    const service = new D1R2PersistenceService(env);
    hook.before = (sql) => {
      if (/SELECT document_json, document_object_id FROM projects/.test(sql)) {
        hook.before = null;
        withdrawals.removed(db);
      }
    };
    expect(await service.loadProject(EDITOR, document.projectId)).toBeNull();
    // The owner's reads are untouched.
    expect(
      (await service.loadProject(OWNER, document.projectId))?.projectId
    ).toBe(document.projectId);
  });

  it('returns no revision and lists none', async () => {
    const { db, document, env, hook } = fixture();
    const service = new D1R2PersistenceService(env);
    const saved = await service.saveRevision(OWNER, {
      projectId: document.projectId,
      document: { ...document, version: document.version + 1 },
      expectedVersion: document.version,
      reason: 'Named'
    });
    const revisionId = saved.revisions.at(-1)!.revisionId;
    hook.before = (sql) => {
      if (/FROM revisions/.test(sql)) withdrawals['sharing switched off'](db);
    };
    await expect(
      service.loadRevision(EDITOR, document.projectId, revisionId)
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    hook.before = null;
    db.prepare('DELETE FROM user_settings WHERE user_id = ?').run(OWNER);
    hook.before = (sql) => {
      if (/FROM revisions/.test(sql)) {
        hook.before = null;
        withdrawals.removed(db);
      }
    };
    await expect(
      service.listRevisions(EDITOR, document.projectId)
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('returns no artifact list and no artifact stream', async () => {
    let cancelled = false;
    const bucket = {
      get: async () => {
        withdrawals.removed(fixed.db);
        return {
          size: 3,
          body: new ReadableStream({
            cancel() {
              cancelled = true;
            }
          })
        };
      }
    };
    const fixed = fixture({ ARTIFACTS: bucket });
    const { db, document, env, hook } = fixed;
    db.prepare(
      `INSERT INTO artifacts
         (id, project_id, kind, name, object_key, content_type, bytes,
          metadata_json, created_at)
       VALUES ('art_race', ?, 'thumbnail', 'thumb.png', 'objects/art_race',
               'image/png', 3, '{}', ?)`
    ).run(document.projectId, STAMP);
    const service = new D1R2PersistenceService(env);
    await expect(
      service.downloadArtifact(EDITOR, 'art_race')
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(cancelled).toBe(true);

    db.prepare(
      `INSERT INTO project_members
         (project_id, user_id, role, added_by_user_id, created_at, updated_at)
       VALUES (?, ?, 'viewer', ?, ?, ?)`
    ).run(document.projectId, EDITOR, OWNER, STAMP, STAMP);
    hook.before = (sql) => {
      if (/FROM artifacts WHERE project_id = \?/.test(sql)) {
        hook.before = null;
        withdrawals.removed(db);
      }
    };
    await expect(
      service.listArtifacts(EDITOR, document.projectId)
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('returns no raw project storage', async () => {
    const { db, document, env, hook } = fixture();
    const service = new D1R2PersistenceService(env);
    hook.before = (sql) => {
      if (/FROM project_copy_source_archives/.test(sql)) {
        hook.before = null;
        withdrawals.removed(db);
      }
    };
    await expect(
      readLegacyProjectStorage(
        env as never,
        service,
        EDITOR,
        document.projectId
      )
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    // A current member still gets it.
    db.prepare(
      `INSERT INTO project_members
         (project_id, user_id, role, added_by_user_id, created_at, updated_at)
       VALUES (?, ?, 'viewer', ?, ?, ?)`
    ).run(document.projectId, EDITOR, OWNER, STAMP, STAMP);
    const response = await readLegacyProjectStorage(
      env,
      service,
      EDITOR,
      document.projectId
    );
    expect(response?.status).toBe(200);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SESSION_TOKEN = 'race-session-token'.padEnd(43, '0');
const SESSION_HASH = createHash('sha256').update(SESSION_TOKEN).digest('hex');

/** A fixture signed in through a real session row for `user`. */
function signedInAs(user: string) {
  const fixed = fixture({
    AUTH_MODE: 'email-code',
    SETTINGS_ENCRYPTION_KEY: btoa(
      String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))
    )
  });
  const now = Math.floor(Date.now() / 1000);
  fixed.db
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(SESSION_HASH, user, now, now + 86_400);
  return fixed;
}

const sessionHeaders = {
  'content-type': 'application/json',
  origin: 'https://example.com',
  cookie: `__Host-openzcad_session=${SESSION_TOKEN}`
};

/** How the admitting session ends while the body is paced. */
const sessionEndings = {
  'signed out': (db: DatabaseSync) =>
    db
      .prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
      .run(SESSION_HASH),
  // Judged by the database's clock as the statement runs.
  expired: (db: DatabaseSync) =>
    db
      .prepare(
        'UPDATE auth_sessions SET expires_at = unixepoch() - 1 WHERE token_hash = ?'
      )
      .run(SESSION_HASH)
};

describe.each([
  [
    'invitations',
    { email: 'invitee@example.com', role: 'viewer' },
    'project_invitations'
  ],
  ['share-links', { mode: 'view' }, 'project_share_links']
] as const)(
  'plaintext %s creation at the session boundary',
  (route, body, table) => {
    it.each(['profile deletion', 'expiry at the insert'] as const)(
      'refuses the write after %s',
      async (ending) => {
        const { db, document, env, hook } = signedInAs(OWNER);
        const send = vi.fn().mockResolvedValue(undefined);
        Object.assign(env, {
          EMAIL: { send },
          PROJECT_INVITATION_EMAIL_FROM: 'sharing@example.com',
          PUBLIC_APP_ORIGIN: 'https://example.com'
        });
        const url = `/api/projects/${document.projectId}/${route}`;
        const init = { method: 'POST', headers: sessionHeaders };
        const payload = JSON.stringify(body);
        let response: Response;
        if (ending === 'profile deletion') {
          response = await racedRequest(env, url, init, payload, () => {
            sessionEndings['signed out'](db);
            db.prepare('UPDATE users SET email = NULL WHERE id = ?').run(OWNER);
          });
        } else {
          const { expires_at: expiresAt } = db
            .prepare(
              'SELECT expires_at FROM auth_sessions WHERE token_hash = ?'
            )
            .get(SESSION_HASH) as { expires_at: number };
          let reachedInsert = false;
          hook.before = (sql) => {
            if (!sql.includes(`INSERT INTO ${table}`)) return;
            reachedInsert = true;
            hook.before = null;
            db.function('unixepoch', () => expiresAt + 1);
          };
          response = await worker.fetch(
            new Request(`https://example.com${url}`, {
              ...init,
              body: payload
            }),
            env
          );
          expect(reachedInsert).toBe(true);
        }

        expect(response.status).toBe(401);
        expect(db.prepare(`SELECT id FROM ${table}`).all()).toEqual([]);
        expect(send).not.toHaveBeenCalled();
      }
    );
  }
);

describe('a stalled project write whose session ended', () => {
  for (const [name, end] of Object.entries(sessionEndings)) {
    it(`stores no measurement once the session is ${name}`, async () => {
      const { db, document, env } = signedInAs(EDITOR);
      const response = await racedRequest(
        env,
        `/api/projects/${document.projectId}/measurements`,
        { method: 'PUT', headers: sessionHeaders },
        measurementBody(document.projectId),
        () => end(db)
      );
      expect(response.status).toBe(401);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM project_measurements').get()
      ).toEqual({ n: 0 });
    });

    it(`stores no comment once the session is ${name}`, async () => {
      const { db, document, env } = signedInAs(EDITOR);
      const response = await racedRequest(
        env,
        `/api/projects/${document.projectId}/comments`,
        { method: 'POST', headers: sessionHeaders },
        JSON.stringify({ anchor, text: 'After sign-out' }),
        () => end(db)
      );
      expect(response.status).toBe(401);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
      ).toEqual({ n: 0 });
    });

    it(`replaces no head once the session is ${name}`, async () => {
      const { db, document, env } = signedInAs(EDITOR);
      const response = await racedRequest(
        env,
        `/api/projects/${document.projectId}/document`,
        { method: 'PUT', headers: sessionHeaders },
        JSON.stringify({
          projectId: document.projectId,
          expectedVersion: document.version,
          document: {
            ...document,
            name: 'Saved after sign-out',
            version: document.version + 1
          }
        }),
        () => end(db)
      );
      expect(response.status).toBe(401);
      expect(
        db.prepare('SELECT name, document_version FROM projects').get()
      ).toEqual({ name: document.name, document_version: document.version });
    });
  }

  it('deletes no measurement once the session ends', async () => {
    const { db, document, env } = signedInAs(EDITOR);
    const created = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'PUT', headers: sessionHeaders },
      measurementBody(document.projectId),
      () => undefined
    );
    expect(created.status).toBe(200);
    const response = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'DELETE', headers: sessionHeaders },
      JSON.stringify({ expectedRevision: 1 }),
      () => sessionEndings['signed out'](db)
    );
    expect(response.status).toBe(401);
    expect(
      db.prepare('SELECT revision FROM project_measurements').get()
    ).toEqual({ revision: 1 });
  });

  it('still saves the head, a comment and measurements for a live session', async () => {
    const { db, document, env } = signedInAs(EDITOR);
    const saved = await racedRequest(
      env,
      `/api/projects/${document.projectId}/document`,
      { method: 'PUT', headers: sessionHeaders },
      JSON.stringify({
        projectId: document.projectId,
        expectedVersion: document.version,
        document: { ...document, version: document.version + 1 }
      }),
      () => undefined
    );
    expect(saved.status).toBe(200);
    const commented = await racedRequest(
      env,
      `/api/projects/${document.projectId}/comments`,
      { method: 'POST', headers: sessionHeaders },
      JSON.stringify({ anchor, text: 'Signed in' }),
      () => undefined
    );
    expect(commented.status).toBe(201);
    const measured = await racedRequest(
      env,
      `/api/projects/${document.projectId}/measurements`,
      { method: 'PUT', headers: sessionHeaders },
      measurementBody(document.projectId),
      () => undefined
    );
    expect(measured.status).toBe(200);
    expect(db.prepare('SELECT document_version FROM projects').get()).toEqual({
      document_version: document.version + 1
    });
  });
});

describe('a stalled settings save refused after its session ended', () => {
  /** Settings that move the assistant to another provider. */
  const otherProvider = (expectedRevision: number) =>
    JSON.stringify({
      settings: {
        ...DEFAULT_APP_SETTINGS,
        assistant: { ...DEFAULT_APP_SETTINGS.assistant, provider: 'openai' }
      },
      expectedRevision
    });

  async function withCredential() {
    const fixed = signedInAs(OWNER);
    const stored = await racedRequest(
      fixed.env,
      '/api/settings/assistant-credential',
      { method: 'PUT', headers: sessionHeaders },
      JSON.stringify({
        token: 'sk-race-credential-0000',
        expectedRevision: 0,
        provider: DEFAULT_APP_SETTINGS.assistant.provider
      }),
      () => undefined
    );
    expect(stored.status).toBe(200);
    return fixed;
  }

  it('keeps the AI credential when a provider change is refused', async () => {
    const { db, env } = await withCredential();
    const response = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers: sessionHeaders },
      otherProvider(0),
      () => sessionEndings['signed out'](db)
    );
    expect(response.status).toBe(401);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_settings').get()).toEqual(
      { n: 0 }
    );
  });

  it('answers 401, not a revision conflict, once the profile is deleted', async () => {
    const { db, env } = await withCredential();
    const first = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers: sessionHeaders },
      JSON.stringify({ settings: DEFAULT_APP_SETTINGS, expectedRevision: 0 }),
      () => undefined
    );
    expect(first.status).toBe(200);
    const response = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers: sessionHeaders },
      otherProvider(1),
      () => {
        db.prepare('DELETE FROM user_settings WHERE user_id = ?').run(OWNER);
        db.prepare('DELETE FROM user_ai_credentials WHERE user_id = ?').run(
          OWNER
        );
        db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(OWNER);
      }
    );
    expect(response.status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_settings').get()).toEqual(
      { n: 0 }
    );
  });

  it('still drops the credential when a live session changes provider', async () => {
    const { db, env } = await withCredential();
    const response = await racedRequest(
      env,
      '/api/settings',
      { method: 'PATCH', headers: sessionHeaders },
      otherProvider(0),
      () => undefined
    );
    expect(response.status).toBe(200);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 0 });
  });
});

describe('a comment read in flight when access ends', () => {
  const linkToken = 'r'.repeat(43);
  const commentsRead =
    /FROM project_comments\s+WHERE project_id = \?\s+(?:AND \(created_at, id\) > \(\?, \?\)\s+)?ORDER BY/;

  async function withComment(createdAt = Math.floor(Date.now() / 1000)) {
    const fixed = fixture();
    await new D1R2PersistenceService(fixed.env).createProjectShareLink(
      OWNER,
      fixed.document.projectId,
      {
        shareLinkId: 'share_read',
        mode: 'tweak',
        tokenHash: await hashProjectInvitationToken(linkToken),
        createdAt,
        comments: true
      }
    );
    const posted = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        {
          method: 'POST',
          headers: member(OWNER),
          body: JSON.stringify({ anchor, text: 'Private remark' })
        }
      ),
      fixed.env
    );
    expect(posted.status).toBe(201);
    return fixed;
  }

  const readAsMember = (fixed: Fixture) =>
    worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        { headers: member(EDITOR) }
      ),
      fixed.env
    );
  const readViaLink = (fixed: Fixture) =>
    worker.fetch(
      new Request('https://example.com/api/share/comments', {
        headers: { 'x-openzcad-share-token': linkToken }
      }),
      fixed.env
    );

  for (const [name, withdraw] of Object.entries(withdrawals)) {
    if (name === 'demoted') continue; // A viewer still reads comments.
    it(`returns no comments to a member ${name}`, async () => {
      const fixed = await withComment();
      fixed.hook.before = (sql) => {
        if (commentsRead.test(sql)) {
          fixed.hook.before = null;
          withdraw(fixed.db);
        }
      };
      const response = await readAsMember(fixed);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('Private remark');
    });
  }

  it('returns no comments through a link revoked during the read', async () => {
    const fixed = await withComment();
    fixed.hook.before = (sql) => {
      if (commentsRead.test(sql)) {
        fixed.hook.before = null;
        fixed.db
          .prepare(
            "UPDATE project_share_links SET revoked_at = created_at WHERE id = 'share_read'"
          )
          .run();
      }
    };
    const response = await readViaLink(fixed);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('still returns them to a current member and through a live link', async () => {
    const fixed = await withComment();
    const asMember = await readAsMember(fixed);
    expect(asMember.status).toBe(200);
    expect(await asMember.text()).toContain('Private remark');
    const viaLink = await readViaLink(fixed);
    expect(viaLink.status).toBe(200);
    expect(await viaLink.text()).toContain('Private remark');
  });
});

describe('a stalled commenter-link comment as the link expires', () => {
  const linkToken = 'e'.repeat(43);

  it('lands nothing once the database clock passes the link lifetime', async () => {
    const realNow = Date.now();
    const fixed = fixture();
    // Created long enough ago that the link expired ten seconds back…
    await new D1R2PersistenceService(fixed.env).createProjectShareLink(
      OWNER,
      fixed.document.projectId,
      {
        shareLinkId: 'share_expiring',
        mode: 'tweak',
        tokenHash: await hashProjectInvitationToken(linkToken),
        createdAt:
          Math.floor(realNow / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS - 10,
        comments: true
      }
    );
    // …but admitted a minute earlier, while it was still live; the visitor
    // then paces the body past its expiry.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow - 60_000);
    const response = await racedRequest(
      fixed.env,
      '/api/share/comments',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-openzcad-share-token': linkToken
        }
      },
      JSON.stringify({ name: 'Sam', anchor, text: 'Too late' }),
      () => clock.mockRestore()
    );
    expect(response.status).toBe(404);
    expect(
      fixed.db.prepare('SELECT COUNT(*) AS n FROM project_comments').get()
    ).toEqual({ n: 0 });
  });
});

describe('a provider change racing a settings save in the same millisecond', () => {
  it('keeps the AI credential when the other save wins the revision', async () => {
    const fixed = fixture({
      SETTINGS_ENCRYPTION_KEY: btoa(
        String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))
      )
    });
    const headers = { ...member(OWNER), origin: 'https://example.com' };
    const send = (method: string, url: string, body: unknown) =>
      worker.fetch(
        new Request(`https://example.com${url}`, {
          method,
          headers,
          body: JSON.stringify(body)
        }),
        fixed.env
      );
    expect(
      (
        await send('PUT', '/api/settings/assistant-credential', {
          token: 'sk-race-credential-0000',
          expectedRevision: 0,
          provider: DEFAULT_APP_SETTINGS.assistant.provider
        })
      ).status
    ).toBe(200);
    expect(
      (
        await send('PATCH', '/api/settings', {
          settings: DEFAULT_APP_SETTINGS,
          expectedRevision: 0
        })
      ).status
    ).toBe(200);
    // Both saves start from revision 1 in the same millisecond; the
    // settings-only one commits first, at revision 2 with that timestamp.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(STAMP) + 1 });
    try {
      fixed.hook.before = (sql) => {
        if (/UPDATE user_settings/.test(sql)) {
          fixed.hook.before = null;
          fixed.db
            .prepare(
              'UPDATE user_settings SET revision = 2, updated_at = ? WHERE user_id = ?'
            )
            .run(new Date().toISOString(), OWNER);
        }
      };
      const lost = await send('PATCH', '/api/settings', {
        settings: {
          ...DEFAULT_APP_SETTINGS,
          assistant: { ...DEFAULT_APP_SETTINGS.assistant, provider: 'openai' }
        },
        expectedRevision: 1
      });
      expect(lost.status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
    expect(
      fixed.db.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 1 });
  });
});

describe('a member comment read or returned after authorization ended', () => {
  const commentsRead =
    /FROM project_comments\s+WHERE project_id = \?\s+(?:AND \(created_at, id\) > \(\?, \?\)\s+)?ORDER BY/;
  const rowRead = /FROM project_comments\s+WHERE id = \? AND project_id = \?/;

  async function post(fixed: Fixture, headers: Record<string, string>) {
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ anchor, text: 'Private remark' })
        }
      ),
      fixed.env
    );
    expect(response.status).toBe(201);
    return ((await response.json()) as { comment: { commentId: string } })
      .comment.commentId;
  }

  it.each(['first', 'second'] as const)(
    'returns no comments once the session ends during the %s page',
    async (page) => {
      const fixed = signedInAs(EDITOR);
      const commentId = await post(fixed, sessionHeaders);
      if (page === 'second') {
        const copy = fixed.db.prepare(
          `INSERT INTO project_comments
             (id, project_id, author_user_id, author_name, body_text, anchor_json, created_at)
           SELECT ?, project_id, author_user_id, author_name, body_text, anchor_json, created_at
           FROM project_comments WHERE id = ?`
        );
        for (let i = 0; i < 32; i++) copy.run(`page_fixture_${i}`, commentId);
      }
      fixed.hook.before = (sql) => {
        if (
          commentsRead.test(sql) &&
          (page === 'first' || sql.includes('(created_at, id) >'))
        ) {
          fixed.hook.before = null;
          sessionEndings['signed out'](fixed.db);
        }
      };
      const response = await worker.fetch(
        new Request(
          `https://example.com/api/projects/${fixed.document.projectId}/comments`,
          { headers: sessionHeaders }
        ),
        fixed.env
      );
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('Private remark');
    }
  );

  it('returns no comments once the session ends during the post-read check', async () => {
    // Signed out after the session is judged but before access and format
    // are: one statement judges all three, so nothing leaves.
    const fixed = signedInAs(EDITOR);
    await post(fixed, sessionHeaders);
    let read = false;
    fixed.hook.before = (sql) => {
      if (commentsRead.test(sql)) read = true;
      else if (read && /AS plaintext/.test(sql)) {
        fixed.hook.before = null;
        sessionEndings['signed out'](fixed.db);
      }
    };
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        { headers: sessionHeaders }
      ),
      fixed.env
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('returns no resolved thread once the session ends during the post-read check', async () => {
    const fixed = signedInAs(EDITOR);
    const commentId = await post(fixed, sessionHeaders);
    let updated = false;
    fixed.hook.before = (sql) => {
      if (/UPDATE project_comments SET resolved_at/.test(sql)) updated = true;
      else if (updated && /AS plaintext/.test(sql)) {
        fixed.hook.before = null;
        sessionEndings['signed out'](fixed.db);
      }
    };
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments/${commentId}`,
        {
          method: 'PATCH',
          headers: sessionHeaders,
          body: JSON.stringify({ resolved: true })
        }
      ),
      fixed.env
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('returns no comments once the project is encrypted during the read', async () => {
    const fixed = fixture();
    await post(fixed, member(OWNER));
    fixed.hook.before = (sql) => {
      if (commentsRead.test(sql)) {
        fixed.hook.before = null;
        fixed.db
          .prepare('UPDATE projects SET storage_format = 2 WHERE id = ?')
          .run(fixed.document.projectId);
      }
    };
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        { headers: member(OWNER) }
      ),
      fixed.env
    );
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('returns no resolved thread to an editor removed after the update landed', async () => {
    const fixed = fixture();
    const commentId = await post(fixed, member(OWNER));
    let updated = false;
    fixed.hook.before = (sql) => {
      if (/UPDATE project_comments SET resolved_at/.test(sql)) updated = true;
      else if (updated && rowRead.test(sql)) {
        fixed.hook.before = null;
        withdrawals.removed(fixed.db);
      }
    };
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments/${commentId}`,
        {
          method: 'PATCH',
          headers: member(EDITOR),
          body: JSON.stringify({ resolved: true })
        }
      ),
      fixed.env
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('returns no posted comment to a member removed after the insert landed', async () => {
    const fixed = fixture();
    let inserted = false;
    fixed.hook.before = (sql) => {
      if (/INSERT INTO project_comments/.test(sql)) inserted = true;
      else if (inserted && rowRead.test(sql)) {
        fixed.hook.before = null;
        withdrawals.removed(fixed.db);
      }
    };
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        {
          method: 'POST',
          headers: member(EDITOR),
          body: JSON.stringify({ anchor, text: 'Private remark' })
        }
      ),
      fixed.env
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('returns no posted comment through a link revoked after the insert landed', async () => {
    const fixed = fixture();
    const token = 'p'.repeat(43);
    await new D1R2PersistenceService(fixed.env).createProjectShareLink(
      OWNER,
      fixed.document.projectId,
      {
        shareLinkId: 'share_posted',
        mode: 'tweak',
        tokenHash: await hashProjectInvitationToken(token),
        createdAt: Math.floor(Date.now() / 1000),
        comments: true
      }
    );
    let inserted = false;
    fixed.hook.before = (sql) => {
      if (/INSERT INTO project_comments/.test(sql)) inserted = true;
      else if (inserted && rowRead.test(sql)) {
        fixed.hook.before = null;
        fixed.db
          .prepare(
            "UPDATE project_share_links SET revoked_at = created_at WHERE id = 'share_posted'"
          )
          .run();
      }
    };
    const response = await worker.fetch(
      new Request('https://example.com/api/share/comments', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-openzcad-share-token': token
        },
        body: JSON.stringify({ name: 'Sam', anchor, text: 'Private remark' })
      }),
      fixed.env
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Private remark');
  });

  it('still returns them to a live session', async () => {
    const fixed = signedInAs(EDITOR);
    await post(fixed, sessionHeaders);
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${fixed.document.projectId}/comments`,
        { headers: sessionHeaders }
      ),
      fixed.env
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Private remark');
  });
});

describe('a refused R2 save whose cleanup delete fails', () => {
  it('hands its object to the pending-object sweep', async () => {
    const bucket = objectBucket();
    const fixed = fixture({ PROJECT_STORAGE: bucket });
    const service = new D1R2PersistenceService(fixed.env);
    fixed.hook.before = (sql) => {
      if (/UPDATE projects\s+SET document_json/.test(sql)) {
        fixed.hook.before = null;
        withdrawals.removed(fixed.db);
      }
    };
    bucket.delete.mockRejectedValue(new Error('R2 unavailable'));
    await expect(
      service.saveDocument(EDITOR, {
        projectId: fixed.document.projectId,
        document: {
          ...fixed.document,
          name: 'Refused',
          version: fixed.document.version + 1
        },
        expectedVersion: fixed.document.version
      })
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    const keys = [...bucket.objects.keys()];
    expect(keys).toHaveLength(1);
    expect(
      fixed.db
        .prepare(
          `SELECT object_key, project_id, owner_user_id, bucket
           FROM r2_pending_objects`
        )
        .all()
    ).toEqual([
      {
        object_key: keys[0],
        project_id: fixed.document.projectId,
        owner_user_id: OWNER,
        bucket: 'project-storage'
      }
    ]);
    expect(
      fixed.db
        .prepare('SELECT COUNT(*) AS n FROM project_document_objects')
        .get()
    ).toEqual({ n: 0 });
  });
});

/** One mutating route, held while its body is read or at its final write. */
interface GuardedRoute {
  name: string;
  /** Sends no body, so only its final statement can be raced. */
  bodyless?: true;
  user?: string;
  env?: Record<string, unknown>;
  /** Stores what the request builds on, then names the request. */
  prepare(fixed: GuardedFixture): Promise<{
    method: string;
    url: string;
    /** Absent when the request has none to hold it at. */
    body?: string;
  }>;
  /** The statement that commits the write. */
  commit: RegExp;
  status: number;
  /** What the live request must have changed. */
  landed(fixed: GuardedFixture): unknown;
}

interface GuardedFixture extends Fixture {
  bucket: ReturnType<typeof objectBucket>;
  /** A complete request under the signed-in session. */
  send(method: string, url: string, body?: unknown): Promise<Response>;
}

function guardedFixture(route: Pick<GuardedRoute, 'user' | 'env'>) {
  const bucket = objectBucket();
  const fixed = signedInAs(route.user ?? OWNER);
  Object.assign(fixed.env, { ARTIFACTS: bucket, ...route.env });
  return {
    ...fixed,
    bucket,
    async send(method: string, url: string, body?: unknown) {
      const response = await worker.fetch(
        new Request(`https://example.com${url}`, {
          method,
          headers: sessionHeaders,
          ...(body === undefined
            ? {}
            : { body: typeof body === 'string' ? body : JSON.stringify(body) })
        }),
        fixed.env
      );
      expect(response.ok, await response.clone().text()).toBe(true);
      return response;
    }
  } satisfies GuardedFixture;
}

/**
 * Every row stored, apart from the session the test itself ends and the
 * bookkeeping of refused work: request counters, the record that leaves an
 * uncommitted object to the pending-object sweep, and the storage limits,
 * which any request brings up to the plan.
 */
function storedRows(db: DatabaseSync): Record<string, unknown[]> {
  const skipped =
    /^(auth_sessions|r2_pending_objects|.*rate_limit.*|sqlite_.*)$/;
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all() as { name: string }[];
  return Object.fromEntries(
    tables
      .filter(({ name }) => !skipped.test(name))
      .map(({ name }) => [
        name,
        db
          .prepare(`SELECT * FROM "${name}"`)
          .all()
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([column]) => !column.endsWith('_limit_bytes')
              )
            )
          )
      ])
  );
}

const only = (db: DatabaseSync, sql: string) => db.prepare(sql).get();

/** An upload session for `text`, taken as far as `until`. */
async function preparedUpload(
  { document, send }: GuardedFixture,
  until: 'created' | 'multipart' | 'part' | 'completed',
  text = 'thumbnail bytes',
  kind: 'thumbnail' | 'mesh-payload' = 'thumbnail'
) {
  const { session } = (await (
    await send('POST', '/api/uploads', {
      projectId: document.projectId,
      fileName: 'file.webp',
      contentType:
        kind === 'thumbnail' ? 'image/webp' : 'application/octet-stream',
      kind
    })
  ).json()) as {
    session: { uploadSessionId: string; artifactId: string };
  };
  const url = `/api/uploads/${session.uploadSessionId}`;
  if (until === 'completed') await send('PUT', `${url}/content`, text);
  if (until === 'created' || until === 'completed')
    return { ...session, url, uploadId: '', parts: [] };
  const { uploadId } = (await (
    await send('POST', `${url}/multipart`)
  ).json()) as { uploadId: string };
  const parts =
    until === 'part'
      ? [
          await (
            await send('PUT', `${url}/parts/1?uploadId=${uploadId}`, text)
          ).json()
        ]
      : [];
  return { ...session, url, uploadId, parts };
}

const finalizeBody = (
  { document }: GuardedFixture,
  upload: { uploadSessionId: string; artifactId: string }
) => ({
  projectId: document.projectId,
  uploadSessionId: upload.uploadSessionId,
  artifactId: upload.artifactId
});

const projectUrl = (document: ProjectDocument) =>
  `/api/projects/${document.projectId}`;

const frozenModel = (document: ProjectDocument, name: string) =>
  frozenShareDocument(document, [
    {
      name,
      stepText: 'ISO-10303-21;\nEND-ISO-10303-21;\n',
      color: null,
      opacity: null
    }
  ]);

const workspaceBody = (
  document: ProjectDocument,
  sequence: number,
  sessionId = 'session_race'
) =>
  JSON.stringify({
    schemaVersion: 1,
    projectId: document.projectId,
    deviceId: 'device_race',
    sessionId,
    deviceLabel: 'Desktop',
    documentVersion: 1,
    sequence,
    state: {
      camera: {
        position: [10, 20, 30],
        target: [0, 0, 0],
        orthographicZoom: 1
      },
      projection: 'orthographic',
      settings: { showGrid: false, displayMode: 'shaded' },
      hiddenBodyIds: [],
      selectedBodyIds: [],
      workspaceMode: 'build',
      panels: {
        sidebarSections: { history: false },
        assistantCollapsed: true,
        viewModeRailOpen: true
      }
    }
  });

const guardedRoutes: GuardedRoute[] = [
  {
    name: 'a member role change',
    prepare: async ({ db, document }) => {
      // The role change stamps epoch seconds, as the row must hold.
      db.prepare(
        'UPDATE project_members SET created_at = 1, updated_at = 1'
      ).run();
      return {
        method: 'PATCH',
        url: `${projectUrl(document)}/members/${EDITOR}`,
        body: JSON.stringify({ role: 'viewer' })
      };
    },
    commit: /UPDATE project_members SET role/,
    status: 200,
    landed: ({ db }) => {
      expect(only(db, 'SELECT role FROM project_members')).toEqual({
        role: 'viewer'
      });
      expect(
        only(db, 'SELECT event_type, next_role FROM project_access_events')
      ).toEqual({ event_type: 'member-role-changed', next_role: 'viewer' });
    }
  },
  {
    name: 'an accepted invitation',
    user: EDITOR,
    prepare: async ({ db, document, env }) => {
      db.prepare('DELETE FROM project_members').run();
      const { token } = await createInvitation(
        new D1R2PersistenceService(env),
        OWNER,
        document.projectId,
        { email: `${EDITOR}@example.com`, role: 'viewer' }
      );
      return {
        method: 'POST',
        url: '/api/project-invitations/accept',
        body: JSON.stringify({ token })
      };
    },
    commit: /UPDATE project_invitations\s+SET accepted_at/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT user_id, role FROM project_members')).toEqual({
        user_id: EDITOR,
        role: 'viewer'
      })
  },
  {
    name: 'a move to the trash',
    prepare: async ({ document }) => ({
      method: 'PATCH',
      url: projectUrl(document),
      body: JSON.stringify({ status: 'deleted' })
    }),
    commit: /UPDATE projects SET status/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT status FROM projects')).toEqual({
        status: 'deleted'
      })
  },
  ...[
    { name: 'a new project', env: {} },
    {
      name: 'a new project kept in object storage',
      env: { PROJECT_STORAGE: objectBucket() }
    }
  ].map(({ name, env }): GuardedRoute => ({
    name,
    env,
    prepare: async () => ({
      method: 'POST',
      url: '/api/projects',
      body: JSON.stringify({ name: 'Created after sign-out' })
    }),
    commit: /INSERT INTO projects/,
    status: 201,
    landed: ({ db }) =>
      expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 2 })
  })),
  {
    name: 'a duplicated project',
    prepare: async ({ document }) => ({
      method: 'POST',
      url: `${projectUrl(document)}/duplicate`,
      body: JSON.stringify({})
    }),
    commit: /INSERT INTO projects/,
    status: 201,
    landed: ({ db }) =>
      expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 2 })
  },
  {
    name: 'a manual project order',
    prepare: async ({ db, document }) => {
      db.prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, document_version, updated_at)
         VALUES ('proj_race_second', ?, 'Second', '{}', 1, ?)`
      ).run(OWNER, STAMP);
      return {
        method: 'POST',
        url: '/api/projects/reorder',
        body: JSON.stringify({
          projectIds: ['proj_race_second', document.projectId]
        })
      };
    },
    commit: /UPDATE projects SET sort_order/,
    status: 200,
    landed: ({ db, document }) =>
      expect(
        db.prepare('SELECT id FROM projects ORDER BY sort_order').all()
      ).toEqual([{ id: 'proj_race_second' }, { id: document.projectId }])
  },
  {
    name: 'a share link’s name',
    prepare: async ({ document, send }) => {
      const { shareLink } = (await (
        await send('POST', `${projectUrl(document)}/share-links`, {
          mode: 'view'
        })
      ).json()) as { shareLink: { shareLinkId: string } };
      return {
        method: 'PATCH',
        url: `${projectUrl(document)}/share-links/${shareLink.shareLinkId}`,
        body: JSON.stringify({ label: 'Renamed' })
      };
    },
    commit: /UPDATE project_share_links SET label/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT label FROM project_share_links')).toEqual({
        label: 'Renamed'
      })
  },
  {
    name: 'a share link’s frozen model',
    prepare: async ({ document, send }) => {
      const { shareLink } = (await (
        await send('POST', `${projectUrl(document)}/share-links`, {
          mode: 'view',
          history: false,
          document: frozenModel(document, 'Bracket')
        })
      ).json()) as { shareLink: { shareLinkId: string } };
      return {
        method: 'PATCH',
        url: `${projectUrl(document)}/share-links/${shareLink.shareLinkId}`,
        body: JSON.stringify({ document: frozenModel(document, 'Replaced') })
      };
    },
    commit: /UPDATE project_share_links SET frozen_document/,
    status: 200,
    landed: ({ db }) =>
      expect(
        gunzipSync(
          Buffer.from(
            (
              only(db, 'SELECT frozen_document FROM project_share_links') as {
                frozen_document: string;
              }
            ).frozen_document,
            'base64'
          )
        ).toString()
      ).toContain('Replaced')
  },
  {
    name: 'an upload session',
    prepare: async ({ document }) => ({
      method: 'POST',
      url: '/api/uploads',
      body: JSON.stringify({
        projectId: document.projectId,
        fileName: 'file.webp',
        contentType: 'image/webp',
        kind: 'thumbnail'
      })
    }),
    commit: /INSERT INTO upload_sessions/,
    status: 201,
    landed: ({ db }) =>
      expect(only(db, 'SELECT COUNT(*) AS n FROM upload_sessions')).toEqual({
        n: 1
      })
  },
  {
    name: 'an upload’s content',
    prepare: async (fixed) => ({
      method: 'PUT',
      url: `${(await preparedUpload(fixed, 'created')).url}/content`,
      body: 'thumbnail bytes'
    }),
    commit: /UPDATE upload_sessions/,
    status: 204,
    landed: ({ db, bucket }) => {
      expect(only(db, 'SELECT reservation_state FROM upload_sessions')).toEqual(
        { reservation_state: 'completed' }
      );
      expect(bucket.objects.size).toBe(1);
    }
  },
  {
    name: 'an upload part',
    prepare: async (fixed) => {
      const { url, uploadId } = await preparedUpload(
        fixed,
        'multipart',
        '',
        'mesh-payload'
      );
      return {
        method: 'PUT',
        url: `${url}/parts/1?uploadId=${uploadId}`,
        body: 'thumbnail bytes'
      };
    },
    commit: /artifact_upload_parts/,
    status: 200,
    landed: ({ db }) =>
      expect(
        only(db, 'SELECT COUNT(*) AS n FROM artifact_upload_parts')
      ).toEqual({ n: 1 })
  },
  {
    name: 'an upload’s completion',
    prepare: async (fixed) => {
      const { url, uploadId, parts } = await preparedUpload(
        fixed,
        'part',
        'mesh',
        'mesh-payload'
      );
      return {
        method: 'POST',
        url: `${url}/multipart/complete`,
        body: JSON.stringify({ uploadId, parts })
      };
    },
    commit: /UPDATE upload_sessions/,
    status: 204,
    landed: ({ bucket }) => expect(bucket.objects.size).toBe(1)
  },
  {
    // The replaced thumbnail is deleted in the same batch, before the insert.
    name: 'a replacement thumbnail',
    prepare: async (fixed) => {
      const first = await preparedUpload(fixed, 'completed', 'first');
      await fixed.send(
        'POST',
        '/api/artifacts/finalize',
        finalizeBody(fixed, first)
      );
      const second = await preparedUpload(fixed, 'completed', 'second');
      return {
        method: 'POST',
        url: '/api/artifacts/finalize',
        body: JSON.stringify(finalizeBody(fixed, second))
      };
    },
    commit: /INSERT INTO artifacts/,
    status: 200,
    landed: ({ db, bucket }) => {
      expect(only(db, 'SELECT bytes FROM artifacts')).toEqual({ bytes: 6 });
      expect(bucket.objects.size).toBe(1);
    }
  },
  {
    name: 'the discard of an unused mesh',
    prepare: async (fixed) => {
      const upload = await preparedUpload(
        fixed,
        'completed',
        'mesh',
        'mesh-payload'
      );
      await fixed.send(
        'POST',
        '/api/artifacts/finalize',
        finalizeBody(fixed, upload)
      );
      return {
        method: 'POST',
        url: `/api/artifacts/${upload.artifactId}/discard-unreferenced`,
        body: JSON.stringify({ projectId: fixed.document.projectId })
      };
    },
    commit: /INTO artifact_mesh_discards/,
    status: 200,
    landed: ({ db, bucket }) => {
      expect(only(db, 'SELECT COUNT(*) AS n FROM artifacts')).toEqual({ n: 0 });
      expect(bucket.objects.size).toBe(0);
    }
  },
  {
    name: 'the library’s folders',
    env: { LIBRARY_FOLDER_SYNC_ENABLED: 'true' },
    prepare: async () => ({
      method: 'PUT',
      url: LIBRARY_FOLDERS_ROUTE,
      body: JSON.stringify({
        expectedRevision: 0,
        format: 1,
        record: JSON.stringify({ version: 2, folders: {}, members: {} })
      })
    }),
    commit: /INSERT INTO library_folder_sets/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT revision FROM library_folder_sets')).toEqual({
        revision: 1
      })
  },
  {
    name: 'the sealed names of encrypted share links',
    env: { E2EE_KEYS_ENABLED: 'true', E2EE_PROJECTS_ENABLED: 'true' },
    prepare: async ({ db }) => {
      const account = await seedClassicalAccount(db, OWNER);
      const record = new Uint8Array(1 + 32 + 4 + 12 + 16 + 8).fill(7);
      record[0] = 1;
      record.set(account.entries.at(-1)!.accountKeyCommitment, 1);
      new DataView(record.buffer).setUint32(33, 1);
      return {
        method: 'PUT',
        url: SHARE_LINK_NAMES_ROUTE,
        body: JSON.stringify({
          expectedRevision: 0,
          record: Buffer.from(record).toString('base64url')
        })
      };
    },
    commit: /INSERT INTO e2ee_share_link_names/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT revision FROM e2ee_share_link_names')).toEqual({
        revision: 1
      })
  },
  {
    name: 'a workspace session',
    prepare: async ({ document }) => ({
      method: 'PUT',
      url: `${projectUrl(document)}/workspace-sessions`,
      body: workspaceBody(document, 1)
    }),
    commit: /INSERT INTO project_workspace_sessions/,
    status: 204,
    landed: ({ db }) =>
      expect(
        only(db, 'SELECT session_id FROM project_workspace_sessions')
      ).toEqual({ session_id: 'session_race' })
  },
  {
    name: 'an account statistics choice',
    env: { GLIMPSE_USAGE_ENABLED: 'true' },
    prepare: async () => ({
      method: 'POST',
      url: '/api/glimpse/account-consent',
      body: JSON.stringify({
        enabled: true,
        version: ACCOUNT_STATISTICS_VERSION
      })
    }),
    commit: /INSERT INTO glimpse_account_consent/,
    status: 200,
    landed: ({ db }) =>
      expect(only(db, 'SELECT user_id FROM glimpse_account_consent')).toEqual({
        user_id: OWNER
      })
  },
  {
    name: 'an account data deletion',
    prepare: async () => ({
      method: 'POST',
      url: '/api/account/delete-data',
      body: JSON.stringify({
        scope: 'profile',
        confirmation: `${OWNER}@example.com`
      })
    }),
    commit: /INSERT INTO account_erasure_requests/,
    status: 200,
    landed: ({ db }) =>
      expect(
        db.prepare('SELECT email FROM users WHERE id = ?').get(OWNER)
      ).toEqual({ email: null })
  }
];

/** A room namespace whose erasures succeed. */
function erasingRoom() {
  return {
    getByName: () => ({ fetch: async () => Response.json({ ok: true }) })
  };
}

/** The database as it is before migration 0040 and its later changes. */
function dropShareLinkStorage(db: DatabaseSync) {
  for (const { name } of db
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'trigger'
       AND sql LIKE '%e2ee_share_%'`
    )
    .all() as { name: string }[])
    db.exec(`DROP TRIGGER "${name}"`);
  for (const table of [
    'e2ee_share_delegations',
    'e2ee_share_snapshots',
    'e2ee_share_keys',
    'e2ee_share_links'
  ])
    db.exec(`DROP TABLE ${table}`);
}

/** Every project in the trash past its retention. */
const expireInTrash = (db: DatabaseSync) =>
  db
    .prepare("UPDATE projects SET status = 'deleted', deleted_at = ?")
    .run('2020-01-01T00:00:00.000Z');

/** Lets the database clock pass the session's end, and come back. */
function sessionClock(db: DatabaseSync) {
  const { expires_at: expiresAt } = only(
    db,
    'SELECT expires_at FROM auth_sessions'
  ) as { expires_at: number };
  let clock = expiresAt - 60;
  db.function('unixepoch', () => clock);
  return {
    // Past any renewal its use brought.
    expire: () => void (clock = expiresAt + 10 * 365 * 86_400),
    restore: () => void (clock = expiresAt - 60)
  };
}

/** A request without a body, committed by one statement. */
const bodyless = (
  route: Omit<GuardedRoute, 'bodyless' | 'landed'> & {
    /** Counts what the request removes: one before it, none after. */
    removes: string;
  }
): GuardedRoute => ({
  ...route,
  bodyless: true,
  landed: ({ db }) => expect(only(db, route.removes)).toEqual({ n: 0 })
});

guardedRoutes.push(
  bodyless({
    name: 'a project’s deletion',
    env: { PROJECT_ROOM: erasingRoom() },
    prepare: async ({ document }) => ({
      method: 'DELETE',
      url: projectUrl(document)
    }),
    commit: /INTO project_copy_cleanup_claims/,
    status: 204,
    removes: 'SELECT COUNT(*) AS n FROM projects'
  }),
  bodyless({
    // A database still short of the encrypted share-link tables.
    name: 'a project’s deletion before migration 0040',
    env: { PROJECT_ROOM: erasingRoom() },
    prepare: async ({ db, document }) => {
      dropShareLinkStorage(db);
      return { method: 'DELETE', url: projectUrl(document) };
    },
    commit: /INTO project_copy_cleanup_claims/,
    status: 204,
    removes: 'SELECT COUNT(*) AS n FROM projects'
  }),
  bodyless({
    name: 'a purge of the expired trash',
    env: { PROJECT_ROOM: erasingRoom() },
    prepare: async ({ db }) => {
      expireInTrash(db);
      return { method: 'POST', url: '/api/projects/purge' };
    },
    commit: /INTO project_copy_cleanup_claims/,
    status: 200,
    removes: 'SELECT COUNT(*) AS n FROM projects'
  }),
  bodyless({
    name: 'a member’s removal',
    prepare: async ({ document }) => ({
      method: 'DELETE',
      url: `${projectUrl(document)}/members/${EDITOR}`
    }),
    commit: /DELETE FROM project_members/,
    status: 204,
    removes: 'SELECT COUNT(*) AS n FROM project_members'
  }),
  bodyless({
    name: 'an invitation’s withdrawal',
    prepare: async ({ document, env }) => {
      const { invitation } = await createInvitation(
        new D1R2PersistenceService(env),
        OWNER,
        document.projectId,
        { email: 'invitee@example.com', role: 'viewer' }
      );
      return {
        method: 'DELETE',
        url: `${projectUrl(document)}/invitations/${invitation.invitationId}`
      };
    },
    commit: /UPDATE project_invitations SET revoked_at/,
    status: 204,
    removes:
      'SELECT COUNT(*) AS n FROM project_invitations WHERE revoked_at IS NULL'
  }),
  bodyless({
    name: 'a share link’s withdrawal',
    prepare: async ({ document, send }) => {
      const { shareLink } = (await (
        await send('POST', `${projectUrl(document)}/share-links`, {
          mode: 'view'
        })
      ).json()) as { shareLink: { shareLinkId: string } };
      return {
        method: 'DELETE',
        url: `${projectUrl(document)}/share-links/${shareLink.shareLinkId}`
      };
    },
    commit: /UPDATE project_share_links SET revoked_at/,
    status: 204,
    removes:
      'SELECT COUNT(*) AS n FROM project_share_links WHERE revoked_at IS NULL'
  }),
  bodyless({
    name: 'a shelf reset',
    prepare: async ({ db, document }) => {
      db.prepare('UPDATE projects SET pinned = 1').run();
      return { method: 'POST', url: `${projectUrl(document)}/shelf/reset` };
    },
    commit: /UPDATE projects SET pinned = 0/,
    status: 200,
    removes: 'SELECT COUNT(*) AS n FROM projects WHERE pinned = 1'
  }),
  bodyless({
    name: 'a multipart upload’s start',
    prepare: async (fixed) => {
      const { url } = await preparedUpload(
        fixed,
        'created',
        '',
        'mesh-payload'
      );
      return { method: 'POST', url: `${url}/multipart` };
    },
    commit: /UPDATE upload_sessions/,
    status: 201,
    removes:
      'SELECT COUNT(*) AS n FROM upload_sessions WHERE multipart_upload_id IS NULL'
  }),
  bodyless({
    name: 'a multipart upload’s abort',
    prepare: async (fixed) => {
      const { url, uploadId } = await preparedUpload(
        fixed,
        'part',
        'mesh',
        'mesh-payload'
      );
      return { method: 'DELETE', url: `${url}/multipart?uploadId=${uploadId}` };
    },
    commit: /SET reservation_state = 'aborting'/,
    status: 204,
    removes: 'SELECT COUNT(*) AS n FROM artifact_upload_parts'
  }),
  bodyless({
    name: 'a personal AI credential’s removal',
    prepare: async ({ db }) => {
      db.prepare(
        `INSERT INTO user_ai_credentials
           (user_id, ciphertext, iv, token_hint, updated_at)
         VALUES (?, 'sealed', 'iv', 'last4', ?)`
      ).run(OWNER, STAMP);
      return { method: 'DELETE', url: '/api/settings/assistant-credential' };
    },
    commit: /DELETE FROM user_ai_credentials/,
    status: 200,
    removes: 'SELECT COUNT(*) AS n FROM user_ai_credentials'
  })
);

describe.each(guardedRoutes)(
  'a session that ends during a request: $name',
  (route) => {
    const headers = sessionHeaders;

    for (const [ending, end] of Object.entries(
      route.bodyless ? {} : sessionEndings
    )) {
      it(`stores nothing once ${ending} while its body is read`, async () => {
        const fixed = guardedFixture(route);
        const { method, url, body } = await route.prepare(fixed);
        const rows = storedRows(fixed.db);
        const objects = [...fixed.bucket.objects.keys()];
        const response = await racedRequest(
          fixed.env,
          url,
          { method, headers },
          body!,
          () => end(fixed.db)
        );
        expect(response.status).toBe(401);
        expect(storedRows(fixed.db)).toEqual(rows);
        expect([...fixed.bucket.objects.keys()]).toEqual(objects);
      });
    }

    // Past every check that could run before it: only the condition in the
    // statement itself can still refuse the write.
    it('stores nothing once expired as its final statement runs', async () => {
      const fixed = guardedFixture(route);
      const { method, url, body } = await route.prepare(fixed);
      const rows = storedRows(fixed.db);
      const objects = [...fixed.bucket.objects.keys()];
      const { expires_at: expiresAt } = only(
        fixed.db,
        'SELECT expires_at FROM auth_sessions'
      ) as { expires_at: number };
      let reached = false;
      fixed.hook.before = (sql) => {
        if (!route.commit.test(sql)) return;
        reached = true;
        fixed.hook.before = null;
        fixed.db.function('unixepoch', () => expiresAt + 1);
      };
      const response = await worker.fetch(
        new Request(`https://example.com${url}`, { method, headers, body }),
        fixed.env
      );
      expect(reached).toBe(true);
      expect(response.status).toBe(401);
      expect(storedRows(fixed.db)).toEqual(rows);
      expect([...fixed.bucket.objects.keys()]).toEqual(objects);
    });

    it('lands for a live session', async () => {
      const fixed = guardedFixture(route);
      const { method, url, body } = await route.prepare(fixed);
      const response =
        body === undefined
          ? await worker.fetch(
              new Request(`https://example.com${url}`, { method, headers }),
              fixed.env
            )
          : await racedRequest(
              fixed.env,
              url,
              { method, headers },
              body,
              () => undefined
            );
      expect(response.status, await response.clone().text()).toBe(route.status);
      route.landed(fixed);
    });
  }
);

describe('a collaboration write whose session ends while its lease is valid', () => {
  let globals: ReturnType<typeof installWorkerSocketGlobals>;
  beforeAll(() => {
    globals = installWorkerSocketGlobals();
  });
  afterAll(() => globals.restore());

  const clientId = 'client_race_room';

  /** The Worker over its own room, whose owner holds the edit lease. */
  async function leasedRoom() {
    const fixed = guardedFixture({
      env: { PROJECT_EDIT_LEASES_ENFORCED: 'true' }
    });
    const { document, env } = fixed;
    const storage = createRoomContext();
    const room = new ProjectCollaborationRoom(storage.context, env);
    storage.context.activate(room);
    env.PROJECT_ROOM = {
      getByName: () => ({ fetch: (request: Request) => room.fetch(request) })
    };
    const opened = await room.fetch(
      new Request(`https://room.test/?projectId=${document.projectId}`, {
        headers: {
          upgrade: 'websocket',
          'x-openzcad-user-id': OWNER,
          'x-openzcad-display-name': 'Owner',
          'x-openzcad-user-email': `${OWNER}@example.com`,
          'x-openzcad-project-role': 'owner',
          'x-openzcad-write-credential': `auth_sessions:${SESSION_HASH}`
        }
      })
    );
    expect(opened.status).toBe(101);
    const socket = globals.serverSockets.at(-1)!;
    const send = (message: Record<string, unknown>) =>
      socket.receive(JSON.stringify({ clientId, ...message }));
    await send({
      type: 'hello',
      displayName: 'Owner',
      baseVersion: null,
      document: null
    });
    await send({ type: 'lease-acquire' });
    const grant = socket.lastFrame();
    if (grant?.type !== 'lease-granted') throw new Error('No lease granted.');
    const { leaseId } = grant.lease;
    await send({ type: 'document', baseVersion: null, document, leaseId });
    expect(socket.lastFrame()).toMatchObject({ type: 'ack' });
    socket.sent.length = 0;
    const post = (
      body: Record<string, unknown>,
      withdraw: () => void = () => undefined
    ) =>
      racedRequest(
        env,
        `/api/projects/${document.projectId}/collaboration`,
        { method: 'POST', headers: sessionHeaders },
        JSON.stringify({
          clientId,
          leaseId,
          baseVersion: document.version,
          document: {
            ...document,
            name: 'Sent after sign-out',
            version: document.version + 1
          },
          ...body
        }),
        withdraw
      );
    return { ...fixed, room, storage, socket, post };
  }

  /** What the room and the database hold, and what was sent to its sockets. */
  const kept = ({
    db,
    storage,
    socket
  }: Awaited<ReturnType<typeof leasedRoom>>) =>
    structuredClone({
      rows: storedRows(db),
      latest: storage.values.get('room:latest'),
      history: [...storage.values.keys()].sort(),
      sent: socket.sent
    });

  const writes = {
    snapshot: {},
    'named checkpoint': { checkpointReason: 'Before machining' }
  };

  for (const [write, body] of Object.entries(writes)) {
    for (const [ending, end] of Object.entries(sessionEndings)) {
      it(`keeps no ${write} once ${ending} while its body is read`, async () => {
        const fixed = await leasedRoom();
        const before = kept(fixed);
        const response = await fixed.post(body, () => end(fixed.db));
        expect(response.status).toBe(401);
        expect(kept(fixed)).toEqual(before);
      });
    }

    it(`keeps no ${write} once the session ends after the room checked its author`, async () => {
      const fixed = await leasedRoom();
      const before = kept(fixed);
      let reached = false;
      fixed.hook.before = (sql) => {
        if (!sql.startsWith('SELECT user_id, document_version FROM projects'))
          return;
        reached = true;
        fixed.hook.before = null;
        sessionEndings['signed out'](fixed.db);
      };
      const response = await fixed.post(body);
      expect(reached).toBe(true);
      expect(response.status).toBe(401);
      expect(kept(fixed)).toEqual(before);
    });

    it(`stores the ${write} of a live session`, async () => {
      const fixed = await leasedRoom();
      const response = await fixed.post(body);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ type: 'ack' });
      expect(JSON.stringify(fixed.storage.values.get('room:latest'))).toContain(
        'Sent after sign-out'
      );
      expect(only(fixed.db, 'SELECT COUNT(*) AS n FROM revisions')).toEqual({
        n: write === 'snapshot' ? 0 : 1
      });
    });
  }

  it('publishes no checkpoint once the session expires as its revision is inserted', async () => {
    const fixed = await leasedRoom();
    const before = kept(fixed);
    let reached = false;
    fixed.hook.before = (sql) => {
      if (!/INSERT INTO revisions/.test(sql)) return;
      reached = true;
      fixed.hook.before = null;
      const { expires_at: expiresAt } = only(
        fixed.db,
        'SELECT expires_at FROM auth_sessions'
      ) as { expires_at: number };
      fixed.db.function('unixepoch', () => expiresAt + 1);
    };
    const response = await fixed.post(writes['named checkpoint']);
    expect(reached).toBe(true);
    expect(response.status).toBe(401);
    expect(kept(fixed)).toEqual(before);
  });

  it('returns the room’s newer document in a conflict only to a live session', async () => {
    const live = await leasedRoom();
    const stale = {
      baseVersion: null,
      document: { ...live.document, name: 'Diverged' }
    };
    expect((await live.post({})).status).toBe(200);
    const conflict = await live.post(stale);
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain('Sent after sign-out');

    const refused = await live.post(stale, () =>
      sessionEndings['signed out'](live.db)
    );
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toContain('Sent after sign-out');
  });

  it('discards no mesh through the room once the session expires as it is claimed', async () => {
    const fixed = await leasedRoom();
    const upload = await preparedUpload(
      fixed,
      'completed',
      'mesh',
      'mesh-payload'
    );
    await fixed.send(
      'POST',
      '/api/artifacts/finalize',
      finalizeBody(fixed, upload)
    );
    const url = `/api/artifacts/${upload.artifactId}/discard-unreferenced`;
    const body = { projectId: fixed.document.projectId };
    const { expires_at: expiresAt } = only(
      fixed.db,
      'SELECT expires_at FROM auth_sessions'
    ) as { expires_at: number };
    let clock = expiresAt - 1;
    fixed.hook.before = (sql) => {
      if (/INTO artifact_mesh_discards/.test(sql)) {
        fixed.hook.before = null;
        clock = expiresAt + 1;
        fixed.db.function('unixepoch', () => clock);
      }
    };
    const refused = await racedRequest(
      fixed.env,
      url,
      { method: 'POST', headers: sessionHeaders },
      JSON.stringify(body),
      () => undefined
    );
    expect(refused.status).toBe(401);
    expect(clock).toBe(expiresAt + 1);
    expect(fixed.bucket.objects.size).toBe(1);
    expect(only(fixed.db, 'SELECT COUNT(*) AS n FROM artifacts')).toEqual({
      n: 1
    });

    clock = expiresAt - 1;
    expect(await (await fixed.send('POST', url, body)).json()).toEqual({
      deleted: true
    });
    expect(fixed.bucket.objects.size).toBe(0);
  });
});

describe('a purge racing a restore', () => {
  it.each([
    ['restored', ['active'], 'active'],
    ['restored and trashed anew', ['active', 'deleted'], 'deleted']
  ] as const)(
    'keeps a project %s between the listing and the claim, and purges the rest',
    async (_name, statuses, kept) => {
      const erased: string[] = [];
      const { db, document, env } = guardedFixture({
        env: {
          PROJECT_ROOM: {
            getByName: (name: string) => ({
              fetch: async (request: Request) => {
                if (request.method === 'DELETE') erased.push(name);
                return Response.json({ ok: true });
              }
            })
          }
        }
      });
      db.prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, document_version, updated_at)
         VALUES ('proj_expired', ?, 'Trashed', '{}', 1, ?)`
      ).run(OWNER, STAMP);
      expireInTrash(db);
      const call = (method: string, path: string, body?: unknown) =>
        worker.fetch(
          new Request(`https://example.com${path}`, {
            method,
            headers: sessionHeaders,
            ...(body ? { body: JSON.stringify(body) } : {})
          }),
          env
        );
      // The owner's own request commits just before the claim runs.
      const restored: number[] = [];
      const database = env.DB;
      const prepare = database.prepare.bind(database);
      database.prepare = (sql) => {
        const statement = prepare(sql);
        if (!/INTO project_copy_cleanup_claims/.test(sql)) return statement;
        const bind = statement.bind.bind(statement);
        statement.bind = (...values) => {
          const bound = bind(...values);
          const run = bound.run.bind(bound);
          bound.run = async () => {
            for (const status of statuses)
              restored.push(
                (await call('PATCH', projectUrl(document), { status })).status
              );
            return run();
          };
          return bound;
        };
        return statement;
      };

      const purge = await call('POST', '/api/projects/purge');
      expect(restored).toEqual(statuses.map(() => 200));
      expect(purge.status).toBe(200);
      expect(await purge.json()).toEqual({
        purgedProjectIds: ['proj_expired']
      });
      expect(erased).toEqual(['proj_expired']);
      expect(only(db, 'SELECT id, status FROM projects')).toEqual({
        id: document.projectId,
        status: kept
      });
      expect(
        only(db, 'SELECT COUNT(*) AS n FROM project_copy_cleanup_claims')
      ).toEqual({ n: 0 });
    }
  );

  it('finishes a purge whose claim committed before the restore', async () => {
    let failing = true;
    const { db, document, env } = guardedFixture({
      env: {
        PROJECT_ROOM: {
          getByName: () => ({
            fetch: async () =>
              new Response(null, { status: failing ? 500 : 204 })
          })
        }
      }
    });
    expireInTrash(db);
    const call = (method: string, path: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://example.com${path}`, {
          method,
          headers: sessionHeaders,
          ...(body ? { body: JSON.stringify(body) } : {})
        }),
        env
      );
    expect((await call('POST', '/api/projects/purge')).status).toBe(500);
    expect(
      (await call('PATCH', projectUrl(document), { status: 'active' })).status
    ).toBe(404);
    failing = false;
    const resumed = await call('POST', '/api/projects/purge');
    expect(await resumed.json()).toEqual({
      purgedProjectIds: [document.projectId]
    });
    expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 0 });
  });
});

describe('a deletion interrupted part way', () => {
  it('keeps what a purge already destroyed and takes the rest once signed in', async () => {
    const fixed = guardedFixture({ env: { PROJECT_ROOM: erasingRoom() } });
    const { db, env, hook } = fixed;
    const insert = db.prepare(
      `INSERT INTO projects
         (id, user_id, name, document_json, document_version, updated_at)
       VALUES (?, ?, 'Trashed', '{}', 1, ?)`
    );
    // With the fixture's own project, one more than a claim takes at once.
    for (let index = 0; index < 50; index += 1)
      insert.run(`proj_trashed_${index}`, OWNER, STAMP);
    expireInTrash(db);
    const clock = sessionClock(db);
    let claims = 0;
    hook.before = (sql) => {
      if (!/INTO project_copy_cleanup_claims/.test(sql)) return;
      claims += 1;
      if (claims === 2) clock.expire();
    };
    const purge = () =>
      worker.fetch(
        new Request('https://example.com/api/projects/purge', {
          method: 'POST',
          headers: sessionHeaders
        }),
        env
      );
    expect((await purge()).status).toBe(401);
    expect(claims).toBe(2);
    expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 1 });
    expect(
      only(db, 'SELECT COUNT(*) AS n FROM project_copy_cleanup_claims')
    ).toEqual({ n: 0 });

    clock.restore();
    const resumed = await purge();
    expect(resumed.status).toBe(200);
    expect(
      ((await resumed.json()) as { purgedProjectIds: string[] })
        .purgedProjectIds
    ).toHaveLength(1);
    expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 0 });
  });

  it.each(['with', 'without'] as const)(
    'stays claimed after a failed erasure %s share-link storage, and resumes only for a live session',
    async (storage) => {
      let failing = true;
      const fixed = guardedFixture({
        env: {
          PROJECT_ROOM: {
            getByName: () => ({
              fetch: async () =>
                new Response(null, { status: failing ? 500 : 204 })
            })
          }
        }
      });
      const { db, document, env, hook } = fixed;
      if (storage === 'without') dropShareLinkStorage(db);
      const clock = sessionClock(db);
      const request = (method: string, body?: unknown) =>
        worker.fetch(
          new Request(`https://example.com${projectUrl(document)}`, {
            method,
            headers: sessionHeaders,
            ...(body ? { body: JSON.stringify(body) } : {})
          }),
          env
        );
      expect((await request('DELETE')).status).toBe(500);
      const kept = storedRows(db);
      expect(kept.project_copy_cleanup_claims).toHaveLength(1);
      expect(kept.projects).toHaveLength(1);
      // The claim keeps it from being changed under the deletion.
      expect((await request('PATCH', { status: 'archived' })).status).toBe(404);

      failing = false;
      hook.before = (sql) => {
        if (!/INTO project_copy_cleanup_claims/.test(sql)) return;
        hook.before = null;
        clock.expire();
      };
      expect((await request('DELETE')).status).toBe(401);
      expect(storedRows(db)).toEqual(kept);

      clock.restore();
      expect((await request('DELETE')).status).toBe(204);
      expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 0 });
      expect(
        only(db, 'SELECT COUNT(*) AS n FROM project_copy_cleanup_claims')
      ).toEqual({ n: 0 });
    }
  );

  it('still lists projects, without purging, while the account is being erased', async () => {
    const { db, env } = guardedFixture({
      env: { PROJECT_ROOM: erasingRoom() }
    });
    expireInTrash(db);
    db.prepare(
      `INSERT INTO account_erasure_requests
         (user_id, scope, started_at, updated_at) VALUES (?, 'profile', 1, 1)`
    ).run(OWNER);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const listed = await worker.fetch(
      new Request('https://example.com/api/projects', {
        headers: sessionHeaders
      }),
      env
    );
    expect(listed.status).toBe(200);
    expect(log).not.toHaveBeenCalled();
    expect(only(db, 'SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 1 });
  });
});

describe('a duplicate whose session ends while its sources are copied', () => {
  const mesh = encodeImportedMeshPayload({
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2]
  });

  /** A project holding one archived import, over a real room when asked. */
  async function importedProject(withRoom: boolean) {
    const rooms = new Map<string, ProjectCollaborationRoom>();
    const fixed = guardedFixture({ env: {} });
    const { document, env } = fixed;
    if (withRoom)
      env.PROJECT_ROOM = {
        getByName: (name: string) => {
          let room = rooms.get(name);
          if (!room) {
            const { context } = createRoomContext();
            room = new ProjectCollaborationRoom(context, env);
            context.activate(room);
            rooms.set(name, room);
          }
          return { fetch: (request: Request) => room.fetch(request) };
        }
      };
    const service = new D1R2PersistenceService(env);
    const { session } = await service.createUploadSession(OWNER, {
      projectId: document.projectId,
      fileName: 'scan.stl.ozmesh',
      kind: 'mesh-payload',
      contentType: 'application/vnd.openzcad.mesh-payload'
    });
    await service.putUpload(OWNER, session.uploadSessionId, mesh.buffer);
    await service.finalizeArtifact(OWNER, {
      projectId: document.projectId,
      uploadSessionId: session.uploadSessionId,
      artifactId: session.artifactId
    });
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.importMesh({
        name: 'Scan',
        sourceName: 'scan.stl',
        triangleCount: 1,
        meshPayloadRef: {
          marker: 'openzcad-source-ref',
          version: 1,
          hashAlgorithm: 'sha256',
          checksumSha256: createHash('sha256').update(mesh).digest('hex'),
          logicalBytes: mesh.byteLength
        },
        artifactId: session.artifactId
      })
    );
    await service.saveDocument(OWNER, {
      projectId: document.projectId,
      expectedVersion: document.version,
      document: manager.document
    });
    const duplicate = () =>
      worker.fetch(
        new Request(`https://example.com${projectUrl(document)}/duplicate`, {
          method: 'POST',
          headers: sessionHeaders,
          body: '{}'
        }),
        env
      );
    return { ...fixed, clock: sessionClock(fixed.db), duplicate };
  }

  /** What the account owns; usage rows keep their time of last change. */
  const owned = ({ db, bucket }: GuardedFixture) => ({
    rows: Object.fromEntries(
      Object.entries(storedRows(db)).map(([table, stored]) => [
        table,
        stored.map((row) => {
          const { updated_at: _changed, ...rest } = row as Record<
            string,
            unknown
          >;
          return table === 'artifact_account_usage' ? rest : row;
        })
      ])
    ),
    objects: [...bucket.objects.keys()].sort(),
    uploads: bucket.multipart.size
  });

  const steps = {
    'its upload is opened': /INSERT INTO upload_sessions/,
    'its multipart upload starts': /SET reservation_state = 'uploading'/,
    'a part is stored': /artifact_upload_parts/,
    'its upload completes': /reservation_state = 'completing'/,
    'its archive is published': /INSERT INTO artifacts/,
    'its archive is recorded': /INSERT INTO project_copy_source_archives/
  };

  for (const withRoom of [false, true]) {
    const where = withRoom ? 'through its room' : 'without a room';

    for (const [step, commit] of Object.entries(steps))
      it(`leaves no copy once the session expires as ${step}, ${where}`, async () => {
        const fixed = await importedProject(withRoom);
        const before = owned(fixed);
        let inserted = false;
        let reached = false;
        fixed.hook.before = (sql) => {
          if (/INSERT INTO projects/.test(sql)) inserted = true;
          if (!inserted || !commit.test(sql)) return;
          reached = true;
          fixed.hook.before = null;
          fixed.clock.expire();
        };
        const response = await fixed.duplicate();
        expect(reached).toBe(true);
        expect(response.status).toBe(401);
        expect(owned(fixed)).toEqual(before);
      });

    it(`copies the project for a live session, ${where}`, async () => {
      const fixed = await importedProject(withRoom);
      const response = await fixed.duplicate();
      expect(response.status, await response.clone().text()).toBe(201);
      const { document } = (await response.json()) as {
        document: ProjectDocument;
      };
      expect(
        fixed.db
          .prepare('SELECT document_version FROM projects WHERE id = ?')
          .get(document.projectId)
      ).toEqual({ document_version: document.version });
      expect(only(fixed.db, 'SELECT COUNT(*) AS n FROM artifacts')).toEqual({
        n: 2
      });
    });
  }

  it('removes the copy when its final save is refused without a room', async () => {
    const fixed = await importedProject(false);
    const before = owned(fixed);
    let reached = false;
    fixed.hook.before = (sql) => {
      if (!/UPDATE projects\s+SET document_json/.test(sql)) return;
      reached = true;
      fixed.hook.before = null;
      fixed.clock.expire();
    };
    expect((await fixed.duplicate()).status).toBe(401);
    expect(reached).toBe(true);
    expect(owned(fixed)).toEqual(before);
  });

  it('removes the copy when the session ends before its room journals the sources', async () => {
    const fixed = await importedProject(true);
    const before = owned(fixed);
    let recorded = false;
    fixed.hook.before = (sql) => {
      if (/INSERT INTO project_copy_source_archives/.test(sql)) {
        recorded = true;
        return;
      }
      if (!recorded) return;
      fixed.hook.before = null;
      fixed.clock.expire();
    };
    expect((await fixed.duplicate()).status).toBe(401);
    expect(fixed.hook.before).toBeNull();
    expect(owned(fixed)).toEqual(before);
  });

  it('keeps a journaled copy at its first version, with its sources, for recovery', async () => {
    const fixed = await importedProject(true);
    let reached = false;
    fixed.hook.before = (sql) => {
      if (!/UPDATE projects\s+SET document_json/.test(sql)) return;
      reached = true;
      fixed.hook.before = null;
      fixed.clock.expire();
    };
    const source = fixed.document.projectId;
    expect((await fixed.duplicate()).status).toBe(401);
    expect(reached).toBe(true);
    const copy = fixed.db
      .prepare('SELECT id, status, document_json FROM projects WHERE id != ?')
      .get(source) as { id: string; status: string; document_json: string };
    expect(copy.status).toBe('active');
    const archived = fixed.db
      .prepare(
        `SELECT artifact_id FROM project_copy_source_archives
         WHERE project_id = ?`
      )
      .get(copy.id) as { artifact_id: string };
    // Unpublished: the stored head does not name the archive yet.
    expect(copy.document_json).not.toContain(archived.artifact_id);
    const { object_key: archive } = fixed.db
      .prepare('SELECT object_key FROM artifacts WHERE id = ?')
      .get(archived.artifact_id) as { object_key: string };
    expect(fixed.bucket.objects.has(archive)).toBe(true);

    fixed.clock.restore();
    const opened = await worker.fetch(
      new Request(`https://example.com/api/projects/${copy.id}`, {
        headers: sessionHeaders
      }),
      fixed.env
    );
    expect(opened.status).toBe(200);
    expect(await opened.text()).toContain(archived.artifact_id);
  });
});

describe('a workspace session saved as its member loses access', () => {
  const save = (
    { document, env }: Fixture,
    sequence: number,
    sessionId = 'session_race'
  ) =>
    worker.fetch(
      new Request(
        `https://example.com${projectUrl(document)}/workspace-sessions`,
        {
          method: 'PUT',
          headers: member(EDITOR),
          body: workspaceBody(document, sequence, sessionId)
        }
      ),
      env
    );
  const atInsert = (fixed: Fixture, withdraw: () => void) => {
    fixed.hook.before = (sql) => {
      if (!/INSERT INTO project_workspace_sessions/.test(sql)) return;
      fixed.hook.before = null;
      withdraw();
    };
  };

  for (const name of ['removed', 'sharing switched off'] as const) {
    it(`stores nothing once the member is cut off (${name})`, async () => {
      const fixed = fixture();
      atInsert(fixed, () => withdrawals[name](fixed.db));
      expect((await save(fixed, 1)).status).toBe(404);
      expect(fixed.hook.before).toBeNull();
      expect(storedRows(fixed.db).project_workspace_sessions).toEqual([]);
    });

    it(`updates nothing, and does not acknowledge a repeat, once ${name}`, async () => {
      const fixed = fixture();
      expect((await save(fixed, 1)).status).toBe(204);
      const { project_workspace_sessions: before } = storedRows(fixed.db);
      atInsert(fixed, () => withdrawals[name](fixed.db));
      expect((await save(fixed, 2)).status).toBe(404);
      expect(storedRows(fixed.db).project_workspace_sessions).toEqual(before);
    });
  }

  it.each([
    ['before the save', /INSERT INTO project_workspace_sessions/, 401],
    ['right after it', /DELETE FROM project_workspace_sessions/, 204]
  ] as const)(
    'keeps twenty sessions when the credential expires %s',
    async (_name, boundary, status) => {
      const fixed = guardedFixture({ env: {} });
      const { db, document, env, hook } = fixed;
      const clock = sessionClock(db);
      const put = (sessionId: string) =>
        worker.fetch(
          new Request(
            `https://example.com${projectUrl(document)}/workspace-sessions`,
            {
              method: 'PUT',
              headers: sessionHeaders,
              body: workspaceBody(document, 1, sessionId)
            }
          ),
          env
        );
      expect((await put('session_0')).status).toBe(204);
      // Nineteen more, each a minute newer than the last, all in the past.
      const insert = db.prepare(
        `INSERT INTO project_workspace_sessions
           (user_id, project_id, session_id, device_id, sequence, record_json,
            updated_at)
         SELECT user_id, project_id, ?, device_id, sequence, record_json, ?
         FROM project_workspace_sessions WHERE session_id = 'session_0'`
      );
      const at = (minute: number) =>
        new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
      for (let index = 1; index < 20; index += 1)
        insert.run(`session_${index}`, at(index));
      db.prepare(
        `UPDATE project_workspace_sessions SET updated_at = ?
         WHERE session_id = 'session_0'`
      ).run(at(0));
      const { project_workspace_sessions: before } = storedRows(db);

      let reached = false;
      hook.before = (sql) => {
        if (!boundary.test(sql)) return;
        reached = true;
        hook.before = null;
        clock.expire();
      };
      expect((await put('session_new')).status).toBe(status);
      expect(reached).toBe(true);
      const ids = (
        db
          .prepare('SELECT session_id FROM project_workspace_sessions')
          .all() as { session_id: string }[]
      ).map((row) => row.session_id);
      expect(ids).toHaveLength(20);
      if (status === 401)
        expect(storedRows(db).project_workspace_sessions).toEqual(before);
      else {
        // The oldest made room for the new one.
        expect(ids).toContain('session_new');
        expect(ids).not.toContain('session_0');
      }
    }
  );

  it('answers a repeated sequence 404 once the member is removed', async () => {
    const fixed = fixture();
    expect((await save(fixed, 1)).status).toBe(204);
    atInsert(fixed, () => withdrawals.removed(fixed.db));
    expect((await save(fixed, 1)).status).toBe(404);
  });

  it('still lands for a member demoted to viewer, who may read', async () => {
    const fixed = fixture();
    atInsert(fixed, () => withdrawals.demoted(fixed.db));
    expect((await save(fixed, 1)).status).toBe(204);
    expect((await save(fixed, 1)).status).toBe(204);
    expect(storedRows(fixed.db).project_workspace_sessions).toHaveLength(1);
  });
});

describe('an AI credential test the session does not outlast', () => {
  afterEach(() => vi.unstubAllGlobals());

  const EARLIER = '2026-12-01T00:00:00.000Z';

  /** Tests a stored credential against a provider that answers `reply`. */
  async function testConnection(reply: () => Response, ends: boolean) {
    const fixed = guardedFixture({ env: {} });
    const settings = structuredClone(DEFAULT_APP_SETTINGS);
    settings.assistant.enabled = true;
    settings.assistant.credentialSource = 'personal';
    settings.assistant.provider = 'openai';
    await fixed.send('PATCH', '/api/settings', {
      settings,
      expectedRevision: 0
    });
    await fixed.send('PUT', '/api/settings/assistant-credential', {
      token: 'sk-race-credential-0000',
      expectedRevision: 1,
      provider: 'openai'
    });
    fixed.db
      .prepare('UPDATE user_ai_credentials SET last_validated_at = ?')
      .run(EARLIER);
    const provider = vi.fn(async () => {
      if (ends) sessionEndings['signed out'](fixed.db);
      return reply();
    });
    vi.stubGlobal('fetch', provider);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await worker.fetch(
      new Request('https://example.com/api/settings/assistant/test', {
        method: 'POST',
        headers: sessionHeaders,
        body: '{}'
      }),
      fixed.env
    );
    expect(provider).toHaveBeenCalled();
    const { last_validated_at: validatedAt } = only(
      fixed.db,
      'SELECT last_validated_at FROM user_ai_credentials'
    ) as { last_validated_at: string | null };
    return { response, validatedAt };
  }
  const accepted = () =>
    new Response(
      [
        {
          type: 'response.output_text.delta',
          delta: JSON.stringify({
            replyKind: 'message',
            proposal: null,
            questions: null,
            message: 'Ready.',
            readings: null
          })
        },
        { type: 'response.completed', response: { id: 'resp_1' } }
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } }
    );
  const refused = () =>
    Response.json({ error: { message: 'No' } }, { status: 401 });

  it('records no validation, and answers 401, once signed out', async () => {
    const { response, validatedAt } = await testConnection(accepted, true);
    expect(response.status).toBe(401);
    expect(validatedAt).toBe(EARLIER);
  });

  it('clears no earlier validation once signed out', async () => {
    const { response, validatedAt } = await testConnection(refused, true);
    expect(response.ok).toBe(false);
    expect(validatedAt).toBe(EARLIER);
  });

  it('records and clears it for a live session', async () => {
    const passed = await testConnection(accepted, false);
    expect(passed.response.status, await passed.response.clone().text()).toBe(
      200
    );
    expect(passed.validatedAt! > EARLIER).toBe(true);
    const failed = await testConnection(refused, false);
    expect(failed.response.ok).toBe(false);
    expect(failed.validatedAt).toBeNull();
  });
});
