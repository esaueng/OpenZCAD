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
 * Everything runs over real SQLite with every migration applied, and the
 * same requests complete for a member whose access did not change.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import worker from '../apps/web/worker/index';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import { createProjectDocument } from '@openzcad/document-core';
import { ProjectNotFoundError } from '@openzcad/persistence';
import {
  DEFAULT_APP_SETTINGS,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import { readLegacyProjectStorage } from '../apps/web/worker/legacyProjectReads';
import { hashProjectInvitationToken } from '../apps/web/worker/sharing';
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
  const sessionToken = 'race-session-token';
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
  const credential = JSON.stringify({ token: 'sk-race-credential-0000' });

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
      credential,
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
