import { describe, expect, it, vi } from 'vitest';
import type { PersistenceService } from '@openzcad/persistence';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toProjectId,
  toUserId,
  type AuthSession,
  type ProjectId
} from '@openzcad/shared';
import type { AccountDeletionError } from '../apps/web/worker/accountDeletion';
import {
  accountDeletionPreview,
  deleteAccountData
} from '../apps/web/worker/accountDeletion';
import { requireEncryptedProjectAccess } from '../apps/web/worker/e2eeProjects';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

interface PreparedCall {
  query: string;
  params: unknown[];
}

function database(
  projectPasses: ProjectId[][] = [[]],
  fence: { changes: number; existingScope?: string } = { changes: 1 }
) {
  const calls: PreparedCall[] = [];
  const batches: PreparedCall[][] = [];
  let projectPass = 0;
  const prepare = vi.fn((query: string) => {
    const call = { query, params: [] as unknown[] };
    calls.push(call);
    const statement = {
      query,
      bind(...params: unknown[]) {
        call.params = params;
        return statement;
      },
      async first() {
        if (query.includes('COUNT(*) AS tables')) return { tables: 0 };
        if (query.includes("name LIKE 'block_erasing_%'")) {
          return { table_ready: 1, trigger_count: 30 };
        }
        if (query.includes("pragma_table_info('projects')")) {
          return {
            project_columns: 3,
            revision_pointer: 1,
            document_objects_table: 1,
            storage_assets_table: 1,
            document_objects_index: 1,
            storage_assets_index: 1,
            pointer_indexes: 2,
            quota_triggers: 11,
            cleanup_claims_ready: 1,
            revision_owner_trigger: 1
          };
        }
        if (query.includes('collaborator_count')) {
          return { collaborator_count: 2 };
        }
        if (
          query.includes('SELECT COUNT(*) AS n FROM projects') &&
          !query.includes('storage_format = 2')
        ) {
          return { n: 3 };
        }
        if (query.includes('SELECT scope FROM account_erasure_requests')) {
          return fence.existingScope ? { scope: fence.existingScope } : null;
        }
        // Recording the request answers its identity (RETURNING): a new
        // request, or the open one of the same scope it joins.
        if (query.includes('INSERT INTO account_erasure_requests')) {
          const scope = call.params[1];
          return fence.changes === 1 || fence.existingScope === scope
            ? { identity: 1 }
            : null;
        }
        // The request is still open for every later step.
        if (query.includes('SELECT 1 AS current')) return { current: 1 };
        return null;
      },
      async all() {
        // The account's projects, as listed with their instances
        // (migration 0056, "not installed" here).
        if (
          query.includes('SELECT id FROM projects WHERE user_id') ||
          query.includes('FROM projects p WHERE p.user_id')
        ) {
          const ids = projectPasses[projectPass++] ?? [];
          return { results: ids.map((id) => ({ id, instance_id: null })) };
        }
        return { results: [] };
      },
      async run() {
        return {
          meta: {
            changes: query.includes('INSERT INTO account_erasure_requests')
              ? fence.changes
              : 1
          }
        };
      }
    };
    return statement;
  });
  const db = {
    prepare,
    async batch(statements: Array<{ query?: string }>) {
      batches.push(
        statements.map(
          (statement) =>
            calls.find((candidate) => candidate.query === statement.query) ?? {
              query: statement.query ?? '',
              params: []
            }
        )
      );
      return [];
    }
  } as unknown as D1Database;
  return { db, calls, batches };
}

function persistence(projectIds: ProjectId[] = []) {
  return {
    getStorageUsage: vi.fn(async () => ({
      projectCount: 3,
      documentBytes: 1_024,
      revisionBytes: 2_048,
      revisionCount: 4,
      documentLimitBytes: 24 * 1024 * 1024,
      maxRevisionsPerProject: 50
    })),
    deleteOwnedProjects: vi.fn(async () => projectIds)
  } as unknown as PersistenceService;
}

const projectBucket = {
  put: vi.fn(),
  get: vi.fn(),
  delete: vi.fn()
} as unknown as R2Bucket;

const projectRooms = {
  getByName: vi.fn(() => ({
    fetch: vi.fn(async () => new Response(null, { status: 204 }))
  }))
} as never;

const session: AuthSession = {
  userId: toUserId('user_delete'),
  displayName: 'person',
  email: 'Person@Example.com',
  mode: 'email-code'
};

describe('account cloud-data deletion', () => {
  it('returns server-owned impact counts and normalized email confirmation', async () => {
    const { db } = database();
    await expect(
      accountDeletionPreview(
        session,
        'all',
        {
          DB: db,
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: projectRooms
        },
        persistence()
      )
    ).resolves.toEqual({
      confirmationKind: 'email',
      confirmationText: 'person@example.com',
      projectCount: 3,
      documentBytes: 1_024,
      revisionBytes: 2_048,
      revisionCount: 4,
      collaboratorCount: 2,
      plaintextProjectCount: 3,
      // No encrypted projects here; test/e2ee-identity-reset counts them.
      encryptedProjectCount: 0
    });
  });

  it('refuses a mismatched confirmation before installing a fence', async () => {
    const { db, calls } = database();
    await expect(
      deleteAccountData(
        session,
        { scope: 'all', confirmation: 'wrong@example.com' },
        {
          DB: db,
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: projectRooms
        },
        persistence()
      )
    ).rejects.toMatchObject({
      code: 'ACCOUNT_DELETION_CONFIRMATION_MISMATCH',
      status: 400
    } satisfies Partial<AccountDeletionError>);
    expect(
      calls.some(({ query }) =>
        query.includes('INSERT INTO account_erasure_requests')
      )
    ).toBe(false);
  });

  it('refuses project erasure before installing a fence when R2 is unavailable', async () => {
    const { db, calls } = database();
    await expect(
      deleteAccountData(
        session,
        { scope: 'projects', confirmation: 'person@example.com' },
        { DB: db, PROJECT_ROOM: projectRooms },
        persistence()
      )
    ).rejects.toMatchObject({
      code: 'PROJECT_ERASURE_UNAVAILABLE',
      status: 503
    } satisfies Partial<AccountDeletionError>);
    expect(
      calls.some(({ query }) =>
        query.includes('INSERT INTO account_erasure_requests')
      )
    ).toBe(false);
  });

  it('refuses project erasure when collaboration storage cannot be reached', async () => {
    const { db, calls } = database();
    await expect(
      deleteAccountData(
        session,
        { scope: 'projects', confirmation: 'person@example.com' },
        { DB: db, PROJECT_STORAGE: projectBucket },
        persistence()
      )
    ).rejects.toMatchObject({
      code: 'PROJECT_ERASURE_UNAVAILABLE',
      status: 503
    } satisfies Partial<AccountDeletionError>);
    expect(
      calls.some(({ query }) =>
        query.includes('INSERT INTO account_erasure_requests')
      )
    ).toBe(false);
  });

  it('erases rooms before deleting only projects owned by the account', async () => {
    const projectId = toProjectId('project_owned');
    const { db, calls } = database([[projectId], []]);
    const store = persistence([projectId]);
    const roomFetch = vi.fn(
      async (_request: Request) => new Response(null, { status: 204 })
    );

    const result = await deleteAccountData(
      session,
      { scope: 'projects', confirmation: 'person@example.com' },
      {
        DB: db,
        PROJECT_STORAGE: projectBucket,
        PROJECT_ROOM: {
          getByName: vi.fn(() => ({ fetch: roomFetch }))
        } as never
      },
      store
    );

    expect(result).toEqual({
      ok: true,
      scope: 'projects',
      deletedProjectIds: [projectId],
      signedOut: false
    });
    expect(roomFetch).toHaveBeenCalledOnce();
    expect(
      roomFetch.mock.calls[0]?.[0].headers.get(
        'x-openzcad-internal-project-erasure'
      )
    ).toBe('v1');
    // Exactly the projects it listed, as the instances it listed.
    expect(store.deleteOwnedProjects).toHaveBeenCalledWith(session.userId, [
      { projectId, instance: null }
    ]);
    expect(calls.at(-1)?.query).toContain(
      'DELETE FROM account_erasure_requests'
    );
  });

  it('keeps the fence retryable when collaboration storage cannot be erased', async () => {
    const projectId = toProjectId('project_retry');
    const { db, calls } = database([[projectId]]);
    const store = persistence([projectId]);

    await expect(
      deleteAccountData(
        session,
        { scope: 'projects', confirmation: 'person@example.com' },
        {
          DB: db,
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: {
            getByName: vi.fn(() => ({
              fetch: vi.fn(async () => new Response(null, { status: 503 }))
            }))
          } as never
        },
        store
      )
    ).rejects.toThrow(/Project room erasure failed/);

    expect(store.deleteOwnedProjects).not.toHaveBeenCalled();
    expect(
      calls.filter(({ query }) =>
        query.includes('DELETE FROM account_erasure_requests')
      )
    ).toHaveLength(0);
  });

  it('resumes an existing fence for the same deletion scope', async () => {
    const { db } = database([[], []], {
      changes: 0,
      existingScope: 'projects'
    });
    await expect(
      deleteAccountData(
        session,
        { scope: 'projects', confirmation: 'person@example.com' },
        {
          DB: db,
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: projectRooms
        },
        persistence()
      )
    ).resolves.toMatchObject({ ok: true, scope: 'projects' });
  });

  it('deletes profile and authentication rows while retaining owned projects', async () => {
    const { db, batches } = database();
    const result = await deleteAccountData(
      session,
      { scope: 'profile', confirmation: ' PERSON@example.com ' },
      { DB: db, AUTH_OTP_PEPPER: 'test-pepper' },
      persistence()
    );

    expect(result.signedOut).toBe(true);
    const queries = batches
      .flat()
      .map(({ query }) => query)
      .join('\n');
    expect(queries).toContain('DELETE FROM auth_sessions');
    expect(queries).toContain('DELETE FROM desktop_refresh_tokens');
    expect(queries).toContain('DELETE FROM user_settings');
    expect(queries).toContain('UPDATE users SET email = NULL');
    expect(queries).not.toContain('DELETE FROM users WHERE id');
  });

  it('anonymises only monthly assistant costs when deleting profiles', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const month = '2026-11';
    for (const [name, cost] of [
      ['one', 7_000],
      ['two', 11_000]
    ] as const) {
      const userId = toUserId(`user_profile_ai_${name}`);
      const email = `${name}@example.com`;
      const requestId = `request-${name}`;
      raw
        .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
        .run(userId, email, '2026-11-02T00:00:00.000Z');
      raw
        .prepare(
          `INSERT INTO ai_credit_usage
         (user_id, period, credits_used, capped_refunds, cost_microusd, last_request_id, last_refund_id)
         VALUES (?, ?, 3, 1, ?, ?, ?)`
        )
        .run(userId, month, cost, requestId, requestId);
      raw
        .prepare(
          `INSERT INTO ai_credit_requests
         (request_id, user_id, period, credits, created_at, fingerprint, cost_microusd)
         VALUES (?, ?, ?, 3, 1, ?, ?)`
        )
        .run(requestId, userId, month, 'a'.repeat(64), cost);
      raw
        .prepare(
          `INSERT INTO ai_rate_limits (user_id, window_start, request_count, cost_units)
         VALUES (?, 1, 1, 1)`
        )
        .run(`account:${userId}`);
      raw
        .prepare(
          `INSERT INTO ai_concurrency_leases (lease_id, account_bucket, ip_bucket, expires_at)
         VALUES (?, ?, 'ip:old-pseudonym', 1000)`
        )
        .run(requestId, `account:${userId}`);

      await expect(
        deleteAccountData(
          { userId, email, displayName: name, mode: 'email-code' },
          { scope: 'profile', confirmation: email },
          { DB: db },
          persistence()
        )
      ).resolves.toMatchObject({ ok: true, signedOut: true });
      expect(
        raw.prepare('SELECT email FROM users WHERE id = ?').get(userId)
      ).toEqual({ email: null });
      expect(
        raw
          .prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?')
          .all(userId)
      ).toEqual([]);
    }

    expect(raw.prepare('SELECT * FROM ai_credit_usage').all()).toEqual([
      {
        user_id: '',
        period: month,
        credits_used: 0,
        capped_refunds: 0,
        cost_microusd: 18_000,
        last_request_id: null,
        last_refund_id: null
      }
    ]);
    for (const table of [
      'ai_credit_requests',
      'ai_rate_limits',
      'ai_concurrency_leases'
    ]) {
      expect(raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({
        n: 0
      });
    }
  });

  it('counts trashed projects with the same format boundary as sharing revocation', async () => {
    const raw = migratedDatabase();
    const owner = toUserId('user_profile_preview_owner');
    raw
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
      .run(owner, 'preview-owner@example.com', '2026-12-02T00:00:00.000Z');
    raw
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, status, storage_format)
         VALUES (?, ?, 'Active plaintext', ?, '2026-12-02T00:00:00.000Z',
                 'active', 1)`
      )
      .run(
        'project_preview_plaintext',
        owner,
        JSON.stringify(createProjectDocument('Active plaintext', owner))
      );
    raw
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, status, storage_format)
         VALUES ('project_preview_encrypted', ?, 'Trashed encrypted', '{}',
                 '2026-12-02T00:00:00.000Z', 'deleted', 2)`
      )
      .run(owner);
    raw
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, status, storage_format)
         VALUES (?, ?, 'Trashed plaintext', ?, '2026-12-02T00:00:00.000Z',
                 'deleted', 1)`
      )
      .run(
        'project_preview_plaintext_trashed',
        owner,
        JSON.stringify(createProjectDocument('Trashed plaintext', owner))
      );
    const db = sqliteD1(raw);
    const preview = await accountDeletionPreview(
      {
        userId: owner,
        displayName: 'owner',
        email: 'preview-owner@example.com',
        mode: 'email-code'
      },
      'profile',
      { DB: db },
      new D1R2PersistenceService({ DB: db })
    );

    expect(preview).toMatchObject({
      projectCount: 3,
      plaintextProjectCount: 2,
      encryptedProjectCount: 1
    });
  });

  it('keeps sharing off for the encrypted projects a deleted profile leaves', async () => {
    const enabled = { collaboration: { enabled: true }, units: 'in' };
    const disabled = { collaboration: { enabled: false }, units: 'in' };
    const kept = {
      settings_json: '{"collaboration":{"enabled":false}}',
      sealed_settings: null,
      // Above what any device last synced.
      revision: 8
    };
    for (const [name, settings, format, row, access] of [
      ['off', disabled, 2, kept, 'refused'],
      // Nothing is left to protect: its members are gone.
      ['off, readable project', disabled, 1, undefined, 'refused'],
      ['on', enabled, 2, undefined, 'editor'],
      ['never set', null, 2, undefined, 'editor']
    ] as const) {
      const raw = migratedDatabase();
      const db = sqliteD1(raw);
      raw.exec(`
        INSERT INTO users (id, email, created_at) VALUES
          ('user_owner', 'olive@example.com', '2026-12-22'),
          ('user_member', 'ed@example.com', '2026-12-22');
        INSERT INTO projects
            (id, user_id, name, document_json, updated_at, storage_format)
          VALUES ('project_a', 'user_owner', 'A', '{}', '2026-12-22', ${format});
        INSERT INTO project_members
            (project_id, user_id, role, added_by_user_id, created_at, updated_at)
          VALUES ('project_a', 'user_member', 'editor', 'user_owner', 1, 1);
      `);
      if (settings) {
        raw
          .prepare(
            `INSERT INTO user_settings
               (user_id, settings_json, revision, updated_at, sealed_settings)
             VALUES ('user_owner', ?, 7, '2026-12-22', 'sealed')`
          )
          .run(JSON.stringify(settings));
      }
      await deleteAccountData(
        {
          userId: toUserId('user_owner'),
          displayName: 'olive',
          email: 'olive@example.com',
          mode: 'email-code'
        },
        {
          scope: 'profile',
          confirmation: 'olive@example.com',
          acknowledgedEncryptedProjectCount: format === 2 ? 1 : 0
        },
        { DB: db },
        persistence()
      );
      expect(
        raw
          .prepare(
            'SELECT settings_json, sealed_settings, revision FROM user_settings'
          )
          .get(),
        name
      ).toEqual(row);
      expect(
        raw.prepare('SELECT COUNT(*) AS n FROM account_erasure_requests').get(),
        name
      ).toEqual({ n: 0 });
      expect(
        await requireEncryptedProjectAccess(
          db,
          'user_member',
          'project_a',
          'write'
        ).then(
          ({ role }) => role,
          () => 'refused'
        ),
        name
      ).toBe(access);
    }
  });

  it('retires every plaintext sharing capability with a deleted profile', async () => {
    const raw = migratedDatabase();
    const owner = toUserId('user_profile_owner');
    const editor = toUserId('user_profile_editor');
    const invited = toUserId('user_profile_invited');
    const projectId = toProjectId('project_profile_retained');
    const encryptedProjectId = toProjectId('project_profile_encrypted');
    const now = 2_000_000_000;
    for (const [userId, email] of [
      [owner, 'owner@example.com'],
      [editor, 'editor@example.com'],
      [invited, 'invited@example.com']
    ] as const) {
      raw
        .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
        .run(userId, email, '2026-12-02T00:00:00.000Z');
    }
    raw
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, status, storage_format)
         VALUES (?, ?, 'Retained', ?, '2026-12-02T00:00:00.000Z', 'active', 1)`
      )
      .run(
        projectId,
        owner,
        JSON.stringify({
          ...createProjectDocument('Retained', owner),
          projectId
        })
      );
    raw
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, status, storage_format)
         VALUES (?, ?, 'Encrypted', '{}', '2026-12-02T00:00:00.000Z', 'active', 2)`
      )
      .run(encryptedProjectId, owner);
    raw
      .prepare(
        `INSERT INTO user_settings
           (user_id, settings_json, revision, updated_at)
         VALUES (?, ?, 1, '2026-12-02T00:00:00.000Z')`
      )
      .run(owner, JSON.stringify({ collaboration: { enabled: false } }));
    raw
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'editor', ?, ?, ?)`
      )
      .run(projectId, editor, owner, now, now);
    raw
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'viewer', ?, ?, ?)`
      )
      .run(encryptedProjectId, editor, owner, now, now);
    raw
      .prepare(
        `INSERT INTO project_invitations
           (id, project_id, email, role, token_hash, invited_by_user_id,
            created_at, expires_at)
         VALUES ('invite_profile', ?, 'invited@example.com', 'viewer',
                 'hash_profile_invitation', ?, ?, ?)`
      )
      .run(projectId, owner, now, now + 3_600);
    raw
      .prepare(
        `INSERT INTO project_share_links
           (id, project_id, mode, token_hash, created_by_user_id, created_at)
         VALUES ('link_profile', ?, 'view', 'hash_profile_link', ?, ?)`
      )
      .run(projectId, owner, now);

    const db = sqliteD1(raw);
    const service = new D1R2PersistenceService({
      DB: db,
      PROJECT_SHARING_ENABLED: 'true'
    });
    await deleteAccountData(
      {
        userId: owner,
        displayName: 'owner',
        email: 'owner@example.com',
        mode: 'email-code'
      },
      {
        scope: 'profile',
        confirmation: 'owner@example.com',
        acknowledgedEncryptedProjectCount: 1
      },
      { DB: db },
      persistence()
    );

    expect(
      raw.prepare('SELECT email FROM users WHERE id = ?').get(owner)
    ).toEqual({ email: null });
    expect(
      raw.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)
    ).toEqual({ id: projectId });
    for (const table of ['project_invitations', 'project_share_links']) {
      expect(raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({
        n: 0
      });
    }
    expect(
      raw
        .prepare('SELECT project_id FROM project_members ORDER BY project_id')
        .all()
    ).toEqual([{ project_id: encryptedProjectId }]);
    await expect(
      service.requireProjectRead(editor, projectId)
    ).rejects.toMatchObject({ name: 'ProjectNotFoundError' });
    await expect(
      service.requireProjectEdit(editor, projectId)
    ).rejects.toMatchObject({ name: 'ProjectNotFoundError' });
    await expect(
      service
        .listProjects(editor)
        .then(({ projects }) => projects.map(({ projectId }) => projectId))
    ).resolves.toEqual([]);
    await expect(
      service.loadSharedProjectByTokenHash('hash_profile_link')
    ).resolves.toBeNull();
    await expect(
      service.acceptProjectInvitation(
        invited,
        'invited@example.com',
        'hash_profile_invitation',
        now + 1
      )
    ).rejects.toMatchObject({ code: 'INVITATION_NOT_FOUND' });
  });

  it('erases the account’s name from threads it resolved for others', async () => {
    const raw = migratedDatabase();
    const now = 2_000_000_000;
    const leaving = toUserId('user_leaving');
    for (const [userId, email] of [
      ['user_host', 'host@example.com'],
      [leaving, 'sam@example.com'],
      ['user_other_sam', 'sam@example.org']
    ] as const) {
      raw
        .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
        .run(userId, email, '2026-12-22T00:00:00.000Z');
    }
    for (const projectId of ['project_plain', 'project_encrypting']) {
      raw
        .prepare(
          `INSERT INTO projects
             (id, user_id, name, document_json, updated_at, status, storage_format)
           VALUES (?, 'user_host', 'Shared', '{}', '2026-12-22T00:00:00.000Z',
                   'active', 1)`
        )
        .run(projectId);
      raw
        .prepare(
          `INSERT INTO project_members
             (project_id, user_id, role, added_by_user_id, created_at, updated_at)
           VALUES (?, ?, 'editor', 'user_host', ?, ?)`
        )
        .run(projectId, leaving, now, now);
      for (const resolver of [leaving, 'user_other_sam']) {
        raw
          .prepare(
            `INSERT INTO project_comments
               (id, project_id, author_user_id, author_name, body_text,
                anchor_json, created_at, resolved_at, resolved_by_name,
                resolved_by_user_id)
             VALUES (?, ?, 'user_host', 'host', 'Thicker', '{}', '2026-12-22',
                     '2026-12-23', 'sam', ?)`
          )
          .run(`${projectId}:${resolver}`, projectId, resolver);
      }
    }
    // Encrypted, with its readable comments still waiting to be purged.
    raw
      .prepare(
        `UPDATE projects SET storage_format = 2 WHERE id = 'project_encrypting'`
      )
      .run();
    const threads = () =>
      raw
        .prepare(
          `SELECT id, resolved_at, resolved_by_name, resolved_by_user_id
           FROM project_comments ORDER BY id`
        )
        .all();
    const before = threads();
    const sessionOf = (scope: 'profile' | 'all') =>
      deleteAccountData(
        {
          userId: leaving,
          displayName: 'sam',
          email: 'sam@example.com',
          mode: 'email-code'
        },
        { scope, confirmation: 'sam@example.com' },
        {
          DB: sqliteD1(raw),
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: projectRooms
        },
        persistence()
      );

    // A deleted profile keeps what it wrote, its name included.
    await sessionOf('profile');
    expect(threads()).toEqual(before);

    await sessionOf('all');
    expect(threads()).toEqual(
      ['project_encrypting', 'project_plain'].flatMap((projectId) => [
        {
          id: `${projectId}:user_leaving`,
          resolved_at: '2026-12-23',
          resolved_by_name: null,
          resolved_by_user_id: null
        },
        {
          id: `${projectId}:user_other_sam`,
          resolved_at: '2026-12-23',
          resolved_by_name: 'sam',
          resolved_by_user_id: 'user_other_sam'
        }
      ])
    );
  });

  it('clears the agent relay’s count with the profile, not with projects', async () => {
    const erase = vi.fn(async (_accountId: string) => {});
    const getByName = vi.fn((_name: string) => ({ erase }));
    const remove = (scope: 'profile' | 'projects' | 'all', db: D1Database) =>
      deleteAccountData(
        session,
        { scope, confirmation: 'person@example.com' },
        {
          DB: db,
          PROJECT_STORAGE: projectBucket,
          PROJECT_ROOM: projectRooms,
          AGENT_RELAY_ACCOUNTS: { getByName } as never
        },
        persistence()
      );
    await remove('projects', database().db);
    expect(erase).not.toHaveBeenCalled();
    for (const scope of ['profile', 'all'] as const) {
      await remove(scope, database().db);
      expect(getByName).toHaveBeenLastCalledWith(session.userId);
      expect(erase).toHaveBeenLastCalledWith(session.userId);
    }
    expect(erase).toHaveBeenCalledTimes(2);

    // A relay that does not answer leaves the deletion open to retry.
    erase.mockRejectedValueOnce(new Error('Relay unavailable.'));
    const { db, batches } = database();
    await expect(remove('all', db)).rejects.toThrow('Relay unavailable.');
    expect(batches).toEqual([]);
  });
});
