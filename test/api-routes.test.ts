import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/web/worker/index';
import {
  getInMemoryPersistence,
  RevisionIdCollisionError
} from '@openzcad/persistence';
import {
  addPrimitiveFeature,
  addSketchComposite,
  addSketchFeature,
  assertStorableDocument,
  createProjectDocument,
  findSketch,
  UnstorableDocumentError
} from '@openzcad/document-core';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  DEFAULT_APP_SETTINGS,
  MAX_ARTIFACT_UPLOAD_PARTS,
  MAX_CLOUD_PROJECT_WRITE_BYTES,
  MAX_PROJECT_NAME_LENGTH,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  createSketchCompositeCornerTarget,
  projectOrganization,
  toUserId,
  type CreateProjectResponse,
  type ListRevisionsResponse,
  type ProjectDocument,
  type ProjectSummary
} from '@openzcad/shared';
import { encryptAssistantCredential } from '../apps/web/worker/settings';

const env = {
  ENVIRONMENT: 'development' as const,
  AUTH_MODE: 'development' as const,
  ARTIFACTS: {} as R2Bucket,
  PROJECT_ROOM: {
    getByName: vi.fn()
  }
};

interface StorageAccountingReadinessRow {
  projects_document_bytes: number;
  revisions_document_bytes: number;
  revisions_bytes_index: number;
}

interface ProjectObjectStorageReadinessRow {
  project_columns: number;
  revision_pointer: number;
  document_objects_table: number;
  storage_assets_table: number;
  document_objects_index: number;
  storage_assets_index: number;
  pointer_indexes: number;
  quota_triggers: number;
  revision_owner_trigger: number;
  cleanup_claims_ready: number;
}

interface ProjectMeasurementReadinessRow {
  table_ready: number;
  columns_ready: number;
  cascade_ready: number;
  erasure_triggers: number;
}

const READY_ARTIFACT_UPLOAD_ACCOUNTING_SCHEMA = {
  usage_table: 1,
  parts_table: 1,
  session_columns: 7,
  indexes: 2,
  cleanup_claims_ready: 1,
  triggers: 15
};

const READY_STORAGE_ACCOUNTING_SCHEMA: StorageAccountingReadinessRow = {
  projects_document_bytes: 1,
  revisions_document_bytes: 1,
  revisions_bytes_index: 1
};

const READY_PROJECT_OBJECT_STORAGE_SCHEMA: ProjectObjectStorageReadinessRow = {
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

const READY_PROJECT_MEASUREMENT_SCHEMA: ProjectMeasurementReadinessRow = {
  table_ready: 1,
  columns_ready: 5,
  cascade_ready: 1,
  erasure_triggers: 2
};

const readyProjectStorageBucket = {
  put: vi.fn(),
  get: vi.fn(),
  delete: vi.fn()
} as unknown as R2Bucket;

function storageAccountingDb(
  row: StorageAccountingReadinessRow | null = READY_STORAGE_ACCOUNTING_SCHEMA,
  failure?: Error,
  projectObjectRow: ProjectObjectStorageReadinessRow | null = READY_PROJECT_OBJECT_STORAGE_SCHEMA,
  projectMeasurementRow: ProjectMeasurementReadinessRow | null = READY_PROJECT_MEASUREMENT_SCHEMA,
  artifactUploadRow:
    | typeof READY_ARTIFACT_UPLOAD_ACCOUNTING_SCHEMA
    | null = READY_ARTIFACT_UPLOAD_ACCOUNTING_SCHEMA
) {
  const prepare = vi.fn((query: string) => ({
    first: vi.fn(async () => {
      if (failure) {
        throw failure;
      }
      if (query.includes('idx_project_document_objects_project_state')) {
        return projectObjectRow;
      }
      if (query.includes('artifact_account_usage')) {
        return artifactUploadRow;
      }
      if (query.includes("pragma_table_info('project_measurements')")) {
        return projectMeasurementRow;
      }
      if (query.includes('account_erasure_requests')) {
        return { table_ready: 1, trigger_count: 30 };
      }
      return row;
    })
  }));
  return {
    db: { prepare } as unknown as D1Database,
    prepare
  };
}

function projectMeasurementRouteDb() {
  let measurement: { payloadJson: string; revision: number } | null = null;
  const prepare = vi.fn((query: string) => {
    let values: unknown[] = [];
    const statement = {
      bind(...next: unknown[]) {
        values = next;
        return statement;
      },
      async first() {
        if (query.includes('idx_project_document_objects_project_state')) {
          return READY_PROJECT_OBJECT_STORAGE_SCHEMA;
        }
        if (query.includes("pragma_table_info('project_measurements')")) {
          return READY_PROJECT_MEASUREMENT_SCHEMA;
        }
        if (query.includes('FROM account_erasure_requests')) {
          return null;
        }
        if (query.includes('user_id AS owner_user_id')) {
          return { owner_user_id: 'user_beta_dev' };
        }
        if (query.includes('SELECT payload_json')) {
          return measurement
            ? {
                payload_json: measurement.payloadJson,
                revision: measurement.revision
              }
            : null;
        }
        if (query.includes('SELECT revision')) {
          return measurement ? { revision: measurement.revision } : null;
        }
        return READY_STORAGE_ACCOUNTING_SCHEMA;
      },
      async run() {
        if (query.includes('INSERT INTO project_measurements')) {
          if (measurement) return { meta: { changes: 0 } };
          measurement = { payloadJson: String(values[2]), revision: 1 };
          return { meta: { changes: 1 } };
        }
        if (query.includes('UPDATE project_measurements')) {
          if (!measurement || measurement.revision !== Number(values[5])) {
            return { meta: { changes: 0 } };
          }
          measurement = {
            payloadJson: String(values[2]),
            revision: Number(values[1])
          };
          return { meta: { changes: 1 } };
        }
        if (query.includes('DELETE FROM project_measurements')) {
          if (!measurement || measurement.revision !== Number(values[1])) {
            return { meta: { changes: 0 } };
          }
          measurement = null;
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      }
    };
    return statement;
  });
  return { prepare } as unknown as D1Database;
}

function withEnabledDeploymentAssistant<T extends Record<string, unknown>>(
  overrides: T
) {
  const settings = structuredClone(DEFAULT_APP_SETTINGS);
  settings.assistant.enabled = true;
  const DB = {
    prepare(query: string) {
      return {
        bind() {
          return {
            async first() {
              if (query.includes('FROM auth_sessions')) {
                return {
                  user_id: 'user_allowed_test',
                  email: 'allowed@example.com',
                  expires_at: 4_000_000_000
                };
              }
              // A signed-in read is counted against the account's read
              // budget, which has room.
              if (query.includes('INSERT INTO auth_rate_limits')) {
                return { request_count: 1 };
              }
              // The account answered the built-in assistant's opt-in with
              // "Use AI" (its own record, migration 0071).
              if (query.includes("pragma_table_info('ai_data_consents')")) {
                return { columns: 11 };
              }
              if (query.includes('FROM ai_data_consents')) {
                return {
                  consent: 'allowed',
                  copy_version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
                  updated_at: 1,
                  revision: 1
                };
              }
              return query.includes('FROM user_settings')
                ? {
                    settings_json: JSON.stringify(settings),
                    revision: 1
                  }
                : null;
            }
          };
        }
      };
    }
  };
  return { ...env, ...overrides, DB } as never;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function post(path: string, body: unknown): Request {
  return new Request(`https://example.com${path}`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

function patch(path: string, body: unknown): Request {
  return new Request(`https://example.com${path}`, {
    method: 'PATCH',
    body: JSON.stringify(body)
  });
}

function settingsEncryptionSecret(): string {
  let binary = '';
  for (let index = 0; index < 32; index += 1) {
    binary += String.fromCharCode(index + 1);
  }
  return btoa(binary);
}

function put(path: string, body: unknown): Request {
  return new Request(`https://example.com${path}`, {
    method: 'PUT',
    body: JSON.stringify(body)
  });
}

function settingsConflictEnv(options: {
  storedRevision: number;
  changes: number;
}) {
  const run = vi.fn(async () => ({ meta: { changes: options.changes } }));
  const prepare = vi.fn((query: string) => ({
    bind: vi.fn(() => ({
      first: vi.fn(async () =>
        query.includes('FROM user_settings')
          ? {
              settings_json: JSON.stringify(DEFAULT_APP_SETTINGS),
              revision: options.storedRevision
            }
          : null
      ),
      run
    }))
  }));
  return {
    workerEnv: { ...env, DB: { prepare } } as never,
    prepare,
    run
  };
}

async function createProject(name: string): Promise<CreateProjectResponse> {
  const response = await worker.fetch(post('/api/projects', { name }), env);
  expect(response.status).toBe(201);
  return (await response.json()) as CreateProjectResponse;
}

describe('worker api routes', () => {
  it('creates and lists projects', async () => {
    const created = await createProject('Worker Test');

    const listResponse = await worker.fetch(
      new Request('https://example.com/api/projects'),
      env
    );
    const listed = (await listResponse.json()) as {
      projects: Array<{ projectId: string }>;
    };
    expect(
      listed.projects.some(
        (project) => project.projectId === created.project.projectId
      )
    ).toBe(true);
  });

  it('still lists projects when collecting the expired bin fails', async () => {
    const created = await createProject('Survives Purge Failure');
    const purge = vi
      .spyOn(getInMemoryPersistence(), 'purgeExpiredProjects')
      .mockRejectedValue(new Error('D1_ERROR: too many SQL variables'));
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const listResponse = await worker.fetch(
        new Request('https://example.com/api/projects'),
        env
      );
      // Housekeeping failed, and kept failing on every arrival: the list
      // answered 500 instead of the user's projects.
      expect(listResponse.status).toBe(200);
      const listed = (await listResponse.json()) as {
        projects: Array<{ projectId: string }>;
      };
      expect(listed.projects.map((project) => project.projectId)).toContain(
        created.project.projectId
      );
      expect(purge).toHaveBeenCalledOnce();
      expect(JSON.stringify(consoleError.mock.calls)).toContain(
        'trash_purge_failed'
      );
    } finally {
      purge.mockRestore();
      consoleError.mockRestore();
    }
  });

  it('duplicates, archives, bins, restores, and destroys a project', async () => {
    const created = await createProject('Shelf Test');
    const projectId = created.project.projectId;

    const duplicated = await worker.fetch(
      post(`/api/projects/${projectId}/duplicate`, {}),
      env
    );
    expect(duplicated.status).toBe(201);
    const copy = (await duplicated.json()) as CreateProjectResponse;
    expect(copy.project.projectId).not.toBe(projectId);
    expect(copy.project.name).toBe('Shelf Test (copy)');

    const archived = await worker.fetch(
      patch(`/api/projects/${projectId}`, { status: 'archived' }),
      env
    );
    expect(archived.status).toBe(200);
    const { project: archivedProject } = (await archived.json()) as {
      project: ProjectSummary;
    };
    expect(projectOrganization(archivedProject).status).toBe('archived');
    expect(projectOrganization(archivedProject).archivedAt).toBeTruthy();

    const binned = await worker.fetch(
      patch(`/api/projects/${projectId}`, { status: 'deleted', pinned: true }),
      env
    );
    const { project: binnedProject } = (await binned.json()) as {
      project: ProjectSummary;
    };
    expect(projectOrganization(binnedProject).status).toBe('deleted');
    expect(projectOrganization(binnedProject).pinned).toBe(true);
    // Binning hides a project; it must still load until it is purged.
    expect(
      (
        await worker.fetch(
          new Request(`https://example.com/api/projects/${projectId}`),
          env
        )
      ).status
    ).toBe(200);

    const destroyed = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${copy.project.projectId}`,
        {
          method: 'DELETE'
        }
      ),
      env
    );
    expect(destroyed.status).toBe(204);
    expect(
      (
        await worker.fetch(
          new Request(
            `https://example.com/api/projects/${copy.project.projectId}`
          ),
          env
        )
      ).status
    ).toBe(404);
  });

  it('reorders projects and reads "reorder" as a route rather than a project id', async () => {
    const first = await createProject('Order A');
    const second = await createProject('Order B');

    const response = await worker.fetch(
      post('/api/projects/reorder', {
        projectIds: [second.project.projectId, first.project.projectId]
      }),
      env
    );
    expect(response.status).toBe(200);
    const { projects } = (await response.json()) as {
      projects: ProjectSummary[];
    };
    const ordered = projects
      .filter((project) =>
        [first.project.projectId, second.project.projectId].includes(
          project.projectId
        )
      )
      .map((project) => project.projectId);
    expect(ordered).toEqual([
      second.project.projectId,
      first.project.projectId
    ]);
  });

  it('rejects shelf edits that say nothing or say something invalid', async () => {
    const created = await createProject('Validation');
    const projectId = created.project.projectId;

    for (const [body, message] of [
      [{}, 'Provide at least one of "status", "pinned", or "sortOrder".'],
      [{ status: 'shredded' }, /"status" must be one of/],
      [{ pinned: 'yes' }, '"pinned" must be a boolean.'],
      [{ sortOrder: Number.NaN }, '"sortOrder" must be a finite number.']
    ] as const) {
      const response = await worker.fetch(
        patch(`/api/projects/${projectId}`, body),
        env
      );
      expect(response.status).toBe(400);
      const { error } = (await response.json()) as { error: string };
      expect(error).toMatch(message);
    }

    const repeated = await worker.fetch(
      post('/api/projects/reorder', { projectIds: [projectId, projectId] }),
      env
    );
    expect(repeated.status).toBe(400);
  });

  it('reports a shelf edit to a project that does not exist as a 404', async () => {
    const response = await worker.fetch(
      patch('/api/projects/proj_missing', { pinned: true }),
      env
    );
    expect(response.status).toBe(404);
  });

  it('allows development authentication only in an unguarded development environment', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      env
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      artifactUploadAccountingReady: false,
      documentStorageAccountingReady: false,
      projectSharingEnabled: false,
      projectEditLeasesEnforced: false,
      projectPersonalSyncEnabled: false,
      projectMeasurementStorageReady: false,
      projectMeasurementSyncEnabled: false
    });
  });

  it('publishes collaboration rollout capabilities without exposing secrets', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      {
        ...env,
        PROJECT_SHARING_ENABLED: 'true',
        PROJECT_EDIT_LEASES_ENFORCED: '1'
      }
    );
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
      projectSharingEnabled: true,
      projectEditLeasesEnforced: true
    });
  });

  it('keeps an account canary private and returns it only to that session', async () => {
    const canaryEnv = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      AUTH_OTP_PEPPER: 'test-pepper',
      PRODUCTION_GUARD: 'enabled',
      PROJECT_COLLABORATION_CANARY_EMAILS: 'canary@example.com',
      DB: {
        prepare(query: string) {
          return {
            bind() {
              return {
                async first() {
                  if (query.includes('INSERT INTO auth_rate_limits'))
                    return { request_count: 1 };
                  return query.includes('FROM auth_sessions')
                    ? {
                        user_id: 'user_canary',
                        email: 'canary@example.com',
                        expires_at: 4_000_000_000
                      }
                    : null;
                },
                async run() {
                  return { success: true };
                }
              };
            }
          };
        }
      } as unknown as D1Database
    };
    const publicHealth = await worker.fetch(
      new Request('https://example.com/api/health'),
      canaryEnv
    );
    await expect(publicHealth.json()).resolves.toMatchObject({
      projectSharingEnabled: false,
      projectEditLeasesEnforced: false,
      projectPersonalSyncEnabled: false
    });

    const authenticated = await worker.fetch(
      new Request('https://example.com/api/collaboration/config', {
        headers: { cookie: '__Host-openzcad_session=test-session' }
      }),
      canaryEnv
    );
    expect(authenticated.status).toBe(200);
    await expect(authenticated.json()).resolves.toEqual({
      sharingEnabled: true,
      editLeasesEnforced: true,
      personalSyncEnabled: true,
      canary: true
    });
  });

  it('reports migration 0010 ready only when all required D1 schema objects exist', async () => {
    const { db, prepare } = storageAccountingDb();
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      { ...env, DB: db }
    );

    await expect(response.json()).resolves.toMatchObject({
      documentStorageAccountingReady: true,
      projectPersonalSyncEnabled: false
    });
    const query = prepare.mock.calls
      .map(([statement]) => statement)
      .find((statement) => statement.includes('idx_revisions_project_bytes'));
    expect(query).toBeDefined();
    expect(query).toContain("pragma_table_info('projects')");
    expect(query).toContain("pragma_table_info('revisions')");
    expect(query).toContain('idx_revisions_project_bytes');
  });

  it('caches public health readiness probes for the same deployment', async () => {
    const { db, prepare } = storageAccountingDb();
    const cachedEnv = { ...env, DB: db };

    await worker.fetch(
      new Request('https://example.com/api/health'),
      cachedEnv
    );
    const probesAfterFirstRequest = prepare.mock.calls.length;
    await worker.fetch(
      new Request('https://example.com/api/health'),
      cachedEnv
    );

    expect(prepare.mock.calls).toHaveLength(probesAfterFirstRequest);
  });

  it('keeps personal device sync closed when migration 0010 is incomplete', async () => {
    const { db } = storageAccountingDb({
      ...READY_STORAGE_ACCOUNTING_SCHEMA,
      revisions_bytes_index: 0
    });
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      {
        ...env,
        DB: db,
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      }
    );

    await expect(response.json()).resolves.toMatchObject({
      documentStorageAccountingReady: false,
      projectPersonalSyncEnabled: false
    });
  });

  it('fails migration readiness closed when the D1 probe errors', async () => {
    const { db } = storageAccountingDb(
      READY_STORAGE_ACCOUNTING_SCHEMA,
      new Error('D1 unavailable')
    );
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      {
        ...env,
        DB: db,
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      documentStorageAccountingReady: false,
      projectPersonalSyncEnabled: false
    });
  });

  it('refuses development authentication in guarded or non-development environments', async () => {
    await expect(
      worker.fetch(new Request('https://example.com/api/health'), {
        ...env,
        ENVIRONMENT: 'beta'
      } as never)
    ).rejects.toThrow(/Refusing to start/);
    await expect(
      worker.fetch(new Request('https://example.com/api/health'), {
        ...env,
        PRODUCTION_GUARD: 'enabled'
      })
    ).rejects.toThrow(/Refusing to start/);
  });

  it('returns feature-disabled before touching persistence when deployment bindings are absent', async () => {
    const prepare = vi.fn(() => {
      throw new Error('Persistence must not be touched.');
    });
    const bindinglessEnv = {
      ENVIRONMENT: 'development' as const,
      AUTH_MODE: 'development' as const,
      DB: { prepare }
    };

    const uploadResponse = await worker.fetch(
      post('/api/uploads', {
        projectId: 'proj_test',
        fileName: 'part.stl',
        contentType: 'model/stl',
        kind: 'stl-import'
      }),
      bindinglessEnv as never
    );
    expect(uploadResponse.status).toBe(501);
    expect(await uploadResponse.json()).toEqual({
      error: 'Artifact storage is disabled for this deployment.',
      code: 'FEATURE_DISABLED'
    });

    const collaborationResponse = await worker.fetch(
      new Request('https://example.com/api/projects/proj_test/collaboration'),
      bindinglessEnv as never
    );
    expect(collaborationResponse.status).toBe(501);
    expect(await collaborationResponse.json()).toEqual({
      error: 'Collaboration is disabled for this deployment.',
      code: 'FEATURE_DISABLED'
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('gates upload mutations until migration 0020 is ready and caches success', async () => {
    const before = storageAccountingDb(
      undefined,
      undefined,
      undefined,
      undefined,
      {
        ...READY_ARTIFACT_UPLOAD_ACCOUNTING_SCHEMA,
        session_columns: 6,
        triggers: 14
      }
    );
    const beforeEnv = { ...env, DB: before.db };
    const refused = await worker.fetch(post('/api/uploads', {}), beforeEnv);
    expect(refused.status).toBe(503);
    await expect(refused.json()).resolves.toEqual({
      error: 'Artifact upload storage is temporarily unavailable.'
    });

    const after = storageAccountingDb();
    const afterEnv = { ...env, DB: after.db };
    const malformed = await worker.fetch(post('/api/uploads', {}), afterEnv);
    expect(malformed.status).toBe(400);
    const second = await worker.fetch(post('/api/uploads', {}), afterEnv);
    expect(second.status).toBe(400);
    expect(
      after.prepare.mock.calls.filter(([query]) =>
        query.includes('artifact_account_usage')
      )
    ).toHaveLength(1);
  });

  it('exposes public email-auth readiness without exposing secrets', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/auth/config'),
      {
        ...env,
        AUTH_MODE: 'email-code',
        DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
        TURNSTILE_SITE_KEY: 'public-site-key',
        TURNSTILE_SECRET_KEY: 'secret-never-returned'
      } as never
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      mode: 'email-code',
      emailCodeEnabled: false,
      turnstileSiteKey: 'public-site-key'
    });
  });

  it('exposes the authenticated beta session', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/session'),
      env
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      userId: 'user_beta_dev',
      mode: 'development'
    });
  });

  it('returns device-safe settings defaults when account storage is unavailable', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/settings'),
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload).toMatchObject({
      revision: 0,
      synced: false,
      settings: {
        general: { defaultUnits: 'mm' },
        assistant: { credentialSource: 'deployment' }
      },
      credential: { stored: false, storageAvailable: false }
    });
    expect(JSON.stringify(payload)).not.toMatch(/API_KEY|secret-test-value/);
  });

  it('rejects cross-origin settings mutations', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/settings', {
        method: 'PATCH',
        headers: {
          origin: 'https://attacker.example',
          'content-type': 'application/json'
        },
        body: '{}'
      }),
      env
    );
    expect(response.status).toBe(403);
  });

  it('returns 409 before writing when the settings revision is already stale', async () => {
    const conflictEnv = settingsConflictEnv({
      storedRevision: 4,
      changes: 1
    });

    const response = await worker.fetch(
      patch('/api/settings', {
        settings: DEFAULT_APP_SETTINGS,
        expectedRevision: 3
      }),
      conflictEnv.workerEnv
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Settings changed elsewhere. Reload and try again.'
    });
    expect(conflictEnv.run).not.toHaveBeenCalled();
  });

  it('returns 409 when a concurrent settings write wins the conditional update', async () => {
    const conflictEnv = settingsConflictEnv({
      storedRevision: 4,
      changes: 0
    });

    const response = await worker.fetch(
      patch('/api/settings', {
        settings: DEFAULT_APP_SETTINGS,
        expectedRevision: 4
      }),
      conflictEnv.workerEnv
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Settings changed elsewhere. Reload and try again.'
    });
    expect(conflictEnv.run).toHaveBeenCalledOnce();
    expect(
      conflictEnv.prepare.mock.calls.some(([query]) =>
        query.includes('UPDATE user_settings')
      )
    ).toBe(true);
  });

  it.each(['openai', 'openrouter'] as const)(
    'removes the %s credential in the same transaction as switching to Anthropic',
    async (provider) => {
      let settings = structuredClone(DEFAULT_APP_SETTINGS);
      settings.assistant.enabled = true;
      settings.assistant.credentialSource = 'personal';
      settings.assistant.provider = provider;
      let revision = 1;
      let credentialStored = true;
      const writes: string[] = [];
      const prepare = vi.fn((query: string) => {
        let values: unknown[] = [];
        const statement = {
          bind(...next: unknown[]) {
            values = next;
            return statement;
          },
          async first() {
            if (query.includes('FROM user_settings'))
              return { settings_json: JSON.stringify(settings), revision };
            if (query.includes('FROM user_ai_credentials'))
              return credentialStored
                ? {
                    ciphertext: 'other-provider-secret',
                    iv: 'iv',
                    key_version: 1,
                    token_hint: '••••test',
                    updated_at: '2026-08-30T11:00:00.000Z',
                    last_validated_at: '2026-08-30T12:00:00.000Z'
                  }
                : null;
            return null;
          },
          async run() {
            if (query.includes('DELETE FROM user_ai_credentials')) {
              credentialStored = false;
              writes.push('delete credential');
            }
            if (query.includes('UPDATE user_settings')) {
              settings = JSON.parse(String(values[0])) as typeof settings;
              revision = Number(values[1]);
              writes.push('update route');
            }
            return { meta: { changes: 1 } };
          }
        };
        return statement;
      });
      const changed = structuredClone(settings);
      changed.assistant.provider = 'anthropic';
      changed.assistant.model = 'claude-sonnet-5-5';
      // One transaction: the credential goes only if the new route lands,
      // and the new route is never published with the old token.
      const batch = vi.fn(async (statements: { run(): Promise<unknown> }[]) => {
        const results: unknown[] = [];
        for (const statement of statements) results.push(await statement.run());
        return results;
      });
      const workerEnv = {
        ...env,
        DB: { prepare, batch },
        SETTINGS_ENCRYPTION_KEY: settingsEncryptionSecret()
      } as never;
      const response = await worker.fetch(
        patch('/api/settings', { settings: changed, expectedRevision: 1 }),
        workerEnv
      );
      expect(response.status).toBe(200);
      expect(batch).toHaveBeenCalledOnce();
      expect(writes).toEqual(['update route', 'delete credential']);
      expect(credentialStored).toBe(false);
      const payload = (await response.json()) as {
        credential: Record<string, unknown>;
        effectiveAssistant: { configured: boolean };
      };
      expect(payload.credential).toMatchObject({ stored: false });
      expect(payload.credential).not.toHaveProperty('lastValidatedAt');
      expect(payload.effectiveAssistant.configured).toBe(false);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const testResponse = await worker.fetch(
        post('/api/settings/assistant/test', {}),
        workerEnv
      );
      expect(testResponse.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('invalidates a completed connection test when connection settings change', async () => {
    let storedSettings = structuredClone(DEFAULT_APP_SETTINGS);
    storedSettings.assistant.enabled = true;
    storedSettings.assistant.credentialSource = 'personal';
    let storedRevision = 1;
    let lastValidatedAt: string | null = '2026-08-30T12:00:00.000Z';
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          if (query.includes('FROM user_settings')) {
            return {
              settings_json: JSON.stringify(storedSettings),
              revision: storedRevision
            };
          }
          if (query.includes('FROM user_ai_credentials')) {
            return {
              ciphertext: 'ciphertext',
              iv: 'iv',
              key_version: 1,
              token_hint: '••••test',
              updated_at: '2026-08-30T11:00:00.000Z',
              last_validated_at: lastValidatedAt
            };
          }
          return null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          if (query.includes('SET last_validated_at = NULL')) {
            lastValidatedAt = null;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
      };
      return statement;
    });
    const changed = structuredClone(storedSettings);
    changed.assistant.model = 'openai/gpt-5.6-terra';
    const batch = vi.fn(async (statements: { run(): Promise<unknown> }[]) => {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    });

    const response = await worker.fetch(
      patch('/api/settings', {
        settings: changed,
        expectedRevision: 1
      }),
      {
        ...env,
        DB: { prepare, batch },
        SETTINGS_ENCRYPTION_KEY: settingsEncryptionSecret()
      } as never
    );

    expect(response.status).toBe(200);
    expect(batch).toHaveBeenCalledOnce();
    expect(lastValidatedAt).toBeNull();
    const payload = (await response.json()) as {
      revision: number;
      credential: Record<string, unknown>;
    };
    expect(payload).toMatchObject({
      revision: 2,
      credential: { stored: true }
    });
    expect(payload.credential).not.toHaveProperty('lastValidatedAt');
    expect(
      prepare.mock.calls.some(([query]) =>
        query.includes('SET last_validated_at = NULL')
      )
    ).toBe(true);
  });

  it('returns safe connection diagnostics and clears stale validation', async () => {
    const secret = settingsEncryptionSecret();
    const userId = toUserId('user_beta_dev');
    const token = 'personal-openrouter-key';
    const encrypted = await encryptAssistantCredential(token, userId, secret);
    const settings = structuredClone(DEFAULT_APP_SETTINGS);
    settings.assistant.enabled = true;
    settings.assistant.credentialSource = 'personal';
    let lastValidatedAt: string | null = '2026-08-30T12:00:00.000Z';
    const prepare = vi.fn((query: string) => {
      const statement = {
        bind() {
          return statement;
        },
        async first() {
          if (query.includes('FROM user_settings')) {
            return {
              settings_json: JSON.stringify(settings),
              revision: 1
            };
          }
          if (query.includes('FROM user_ai_credentials')) {
            return {
              ...encrypted,
              key_version: 1,
              token_hint: '••••-key',
              updated_at: '2026-08-30T11:00:00.000Z',
              last_validated_at: lastValidatedAt
            };
          }
          return null;
        },
        async run() {
          if (query.includes('SET last_validated_at = NULL')) {
            lastValidatedAt = null;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
      };
      return statement;
    });
    const rawProviderMessage = 'provider rejected secret prompt details';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: 'no_endpoints',
              message: rawProviderMessage
            }
          },
          {
            status: 404,
            headers: { 'x-request-id': 'openrouter_req_123' }
          }
        )
      )
    );
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const response = await worker.fetch(
      post('/api/settings/assistant/test', {}),
      {
        ...env,
        DB: { prepare },
        SETTINGS_ENCRYPTION_KEY: secret
      } as never
    );
    const payload = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(502);
    expect(response.headers.get('x-openzcad-request-id')).toBe(
      payload.requestId
    );
    expect(payload).toMatchObject({
      code: 'AI_NO_ELIGIBLE_ROUTE',
      providerStatus: 404,
      providerCode: 'no_endpoints',
      providerRequestId: 'openrouter_req_123'
    });
    expect(payload.error).toContain('OpenRouter found no eligible route');
    expect(payload.error).toContain(String(payload.requestId));
    expect(JSON.stringify(payload)).not.toContain(rawProviderMessage);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      rawProviderMessage
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(token);
    expect(lastValidatedAt).toBeNull();
  });

  it('notifies every owned room when the owner disables collaboration', async () => {
    let storedSettings = structuredClone(DEFAULT_APP_SETTINGS);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          if (query.includes('FROM user_settings')) {
            return {
              settings_json: JSON.stringify(storedSettings),
              revision: storedRevision
            };
          }
          return null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return query.includes('SELECT id FROM projects')
            ? { results: [{ id: 'project_one' }, { id: 'project_two' }] }
            : { results: [] };
        }
      };
      return statement;
    });
    const roomFetch = vi.fn(async (request: Request) => {
      expect(request.method).toBe('PATCH');
      expect(
        request.headers.get('x-openzcad-internal-owner-collaboration-disabled')
      ).toBe('v1');
      return new Response(null, { status: 204 });
    });
    const getByName = vi.fn((_projectId: string) => ({ fetch: roomFetch }));
    const disabled = structuredClone(DEFAULT_APP_SETTINGS);
    disabled.collaboration.enabled = false;

    const response = await worker.fetch(
      patch('/api/settings', {
        settings: disabled,
        expectedRevision: 1
      }),
      {
        ...env,
        DB: { prepare },
        PROJECT_ROOM: { getByName }
      } as never
    );

    expect(response.status).toBe(200);
    expect(getByName.mock.calls.map(([projectId]) => projectId)).toEqual([
      'project_one',
      'project_two'
    ]);
    expect(roomFetch).toHaveBeenCalledTimes(2);
  });

  it('attempts every owned room when one disable notification fails', async () => {
    let storedSettings = structuredClone(DEFAULT_APP_SETTINGS);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          return query.includes('FROM user_settings')
            ? {
                settings_json: JSON.stringify(storedSettings),
                revision: storedRevision
              }
            : null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return query.includes('SELECT id FROM projects')
            ? {
                results: [{ id: 'project_failing' }, { id: 'project_notified' }]
              }
            : { results: [] };
        }
      };
      return statement;
    });
    const getByName = vi.fn((projectId: string) => ({
      fetch: vi.fn(
        async () =>
          new Response(null, {
            status: projectId === 'project_failing' ? 500 : 204
          })
      )
    }));
    const disabled = structuredClone(DEFAULT_APP_SETTINGS);
    disabled.collaboration.enabled = false;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const response = await worker.fetch(
        patch('/api/settings', {
          settings: disabled,
          expectedRevision: 1
        }),
        {
          ...env,
          DB: { prepare },
          PROJECT_ROOM: { getByName }
        } as never
      );

      // The setting is already committed and rooms recheck the owner's
      // preference whenever a member acts, so a room that missed the eager
      // kick is logged rather than turning the saved setting into a 500.
      expect(response.status).toBe(200);
      expect(storedSettings.collaboration.enabled).toBe(false);
      expect(getByName.mock.calls.map(([projectId]) => projectId)).toEqual([
        'project_failing',
        'project_notified'
      ]);
      expect(JSON.stringify(errorSpy.mock.calls)).toContain(
        'collaboration_disable_rooms_unnotified'
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps stored shortcut remaps when an older client omits the keymap', async () => {
    const remapped = structuredClone(DEFAULT_APP_SETTINGS);
    remapped.keymap = { overrides: { 'view-grid': ['H'] } };
    let storedSettings = structuredClone(remapped);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          return query.includes('FROM user_settings')
            ? {
                settings_json: JSON.stringify(storedSettings),
                revision: storedRevision
              }
            : null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return { results: [] };
        }
      };
      return statement;
    });
    const workerEnv = { ...env, DB: { prepare } } as never;

    // A tab from before remapping changes the theme and sends no keymap.
    const { keymap: _omitted, ...legacy } = structuredClone(remapped);
    legacy.appearance.theme = 'dark';
    const saved = await worker.fetch(
      patch('/api/settings', { settings: legacy, expectedRevision: 1 }),
      workerEnv
    );
    expect(saved.status).toBe(200);
    expect(storedSettings.appearance.theme).toBe('dark');
    expect(storedSettings.keymap).toEqual({
      overrides: { 'view-grid': ['H'] }
    });

    // An explicit empty map is a reset, and is honoured.
    const reset = structuredClone(storedSettings);
    reset.keymap = { overrides: {} };
    const cleared = await worker.fetch(
      patch('/api/settings', { settings: reset, expectedRevision: 2 }),
      workerEnv
    );
    expect(cleared.status).toBe(200);
    expect(storedSettings.keymap).toEqual({ overrides: {} });
  });

  it('keeps the stored relation-glyph choice when an older client omits it', async () => {
    const hidden = structuredClone(DEFAULT_APP_SETTINGS);
    hidden.sketching.relationGlyphs = 'hidden';
    let storedSettings = structuredClone(hidden);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          return query.includes('FROM user_settings')
            ? {
                settings_json: JSON.stringify(storedSettings),
                revision: storedRevision
              }
            : null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return { results: [] };
        }
      };
      return statement;
    });
    const workerEnv = { ...env, DB: { prepare } } as never;

    // A tab from before relation glyphs changes the theme and sends none.
    const legacy = structuredClone(hidden) as unknown as {
      appearance: { theme: string };
      sketching: Record<string, unknown>;
    };
    delete legacy.sketching.relationGlyphs;
    legacy.appearance.theme = 'dark';
    const saved = await worker.fetch(
      patch('/api/settings', { settings: legacy, expectedRevision: 1 }),
      workerEnv
    );
    expect(saved.status).toBe(200);
    expect(storedSettings.appearance.theme).toBe('dark');
    expect(storedSettings.sketching.relationGlyphs).toBe('hidden');

    // A client that sends the choice is honoured.
    const shown = structuredClone(storedSettings);
    shown.sketching.relationGlyphs = 'always';
    const changed = await worker.fetch(
      patch('/api/settings', { settings: shown, expectedRevision: 2 }),
      workerEnv
    );
    expect(changed.status).toBe(200);
    expect(storedSettings.sketching.relationGlyphs).toBe('always');

    // A tab from before the per-kind filter keeps the stored filter, while a
    // newer one that sends an empty filter clears it.
    const filtered = structuredClone(storedSettings);
    filtered.sketching.hiddenRelationGlyphs = ['coincident', 'lock'];
    expect(
      (
        await worker.fetch(
          patch('/api/settings', { settings: filtered, expectedRevision: 3 }),
          workerEnv
        )
      ).status
    ).toBe(200);
    const beforeFilter = structuredClone(storedSettings) as unknown as {
      appearance: { theme: string };
      sketching: Record<string, unknown>;
    };
    delete beforeFilter.sketching.hiddenRelationGlyphs;
    beforeFilter.appearance.theme = 'light';
    expect(
      (
        await worker.fetch(
          patch('/api/settings', {
            settings: beforeFilter,
            expectedRevision: 4
          }),
          workerEnv
        )
      ).status
    ).toBe(200);
    expect(storedSettings.appearance.theme).toBe('light');
    expect(storedSettings.sketching.hiddenRelationGlyphs).toEqual([
      'coincident',
      'lock'
    ]);
    const cleared = structuredClone(storedSettings);
    cleared.sketching.hiddenRelationGlyphs = [];
    expect(
      (
        await worker.fetch(
          patch('/api/settings', { settings: cleared, expectedRevision: 5 }),
          workerEnv
        )
      ).status
    ).toBe(200);
    expect(storedSettings.sketching.hiddenRelationGlyphs).toEqual([]);

    // S02: a tab from before reference display units keeps the stored unit.
    const inches = structuredClone(storedSettings);
    inches.sketching.referenceDisplayUnit = 'inch';
    expect(
      (
        await worker.fetch(
          patch('/api/settings', { settings: inches, expectedRevision: 6 }),
          workerEnv
        )
      ).status
    ).toBe(200);
    const beforeUnits = structuredClone(storedSettings) as unknown as {
      appearance: { theme: string };
      sketching: Record<string, unknown>;
    };
    delete beforeUnits.sketching.referenceDisplayUnit;
    beforeUnits.appearance.theme = 'dark';
    expect(
      (
        await worker.fetch(
          patch('/api/settings', {
            settings: beforeUnits,
            expectedRevision: 7
          }),
          workerEnv
        )
      ).status
    ).toBe(200);
    expect(storedSettings.appearance.theme).toBe('dark');
    expect(storedSettings.sketching.referenceDisplayUnit).toBe('inch');
  });

  it('keeps the stored field of view, X-ray opacity, touch gestures, tangent edges and orbit mode when an older client omits them', async () => {
    const custom = structuredClone(DEFAULT_APP_SETTINGS);
    custom.viewport.fieldOfView = 70;
    custom.viewport.xrayOpacity = 60;
    custom.viewport.touchHistoryGestures = false;
    custom.viewport.pencilDrawsOnly = false;
    custom.viewport.tangentEdges = 'hide';
    custom.viewport.orbitMode = 'turntable';
    custom.viewport.spaceMouse = {
      ...custom.viewport.spaceMouse,
      rotationSpeed: 60,
      reversed: ['zoom']
    };
    let storedSettings = structuredClone(custom);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          return query.includes('FROM user_settings')
            ? {
                settings_json: JSON.stringify(storedSettings),
                revision: storedRevision
              }
            : null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return { results: [] };
        }
      };
      return statement;
    });
    const workerEnv = { ...env, DB: { prepare } } as never;

    // A tab from before these preferences changes the theme and sends none.
    const legacy = structuredClone(custom) as unknown as {
      appearance: { theme: string };
      viewport: Record<string, unknown>;
    };
    delete legacy.viewport.fieldOfView;
    delete legacy.viewport.xrayOpacity;
    delete legacy.viewport.touchHistoryGestures;
    delete legacy.viewport.pencilDrawsOnly;
    delete legacy.viewport.tangentEdges;
    delete legacy.viewport.orbitMode;
    delete legacy.viewport.spaceMouse;
    legacy.appearance.theme = 'dark';
    const saved = await worker.fetch(
      patch('/api/settings', { settings: legacy, expectedRevision: 1 }),
      workerEnv
    );
    expect(saved.status).toBe(200);
    expect(storedSettings.appearance.theme).toBe('dark');
    expect(storedSettings.viewport.fieldOfView).toBe(70);
    expect(storedSettings.viewport.xrayOpacity).toBe(60);
    // Switched off on an iPad, it stays off when a desktop tab saves.
    expect(storedSettings.viewport.touchHistoryGestures).toBe(false);
    expect(storedSettings.viewport.pencilDrawsOnly).toBe(false);
    expect(storedSettings.viewport.tangentEdges).toBe('hide');
    expect(storedSettings.viewport.orbitMode).toBe('turntable');
    // A 3D mouse tuned on the desktop keeps its tuning.
    expect(storedSettings.viewport.spaceMouse).toMatchObject({
      rotationSpeed: 60,
      reversed: ['zoom']
    });

    // A client that sends them is honoured.
    const changed = structuredClone(storedSettings);
    changed.viewport.fieldOfView = 30;
    const accepted = await worker.fetch(
      patch('/api/settings', { settings: changed, expectedRevision: 2 }),
      workerEnv
    );
    expect(accepted.status).toBe(200);
    expect(storedSettings.viewport.fieldOfView).toBe(30);
    expect(storedSettings.viewport.xrayOpacity).toBe(60);
  });

  it('leaves rooms alone when a save keeps sharing off', async () => {
    const off = structuredClone(DEFAULT_APP_SETTINGS);
    off.collaboration.enabled = false;
    let storedSettings = structuredClone(off);
    let storedRevision = 1;
    const prepare = vi.fn((query: string) => {
      let values: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          values = next;
          return statement;
        },
        async first() {
          return query.includes('FROM user_settings')
            ? {
                settings_json: JSON.stringify(storedSettings),
                revision: storedRevision
              }
            : null;
        },
        async run() {
          if (query.includes('UPDATE user_settings')) {
            storedSettings = JSON.parse(
              String(values[0])
            ) as typeof storedSettings;
            storedRevision = Number(values[1]);
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return query.includes('SELECT id FROM projects')
            ? {
                results: Array.from({ length: 100 }, (_, index) => ({
                  id: `project_${index}`
                }))
              }
            : { results: [] };
        }
      };
      return statement;
    });
    const roomFetch = vi.fn(async () => new Response(null, { status: 204 }));
    const getByName = vi.fn(() => ({ fetch: roomFetch }));
    const themeOnly = structuredClone(off);
    themeOnly.appearance.theme = 'dark';

    const response = await worker.fetch(
      patch('/api/settings', { settings: themeOnly, expectedRevision: 1 }),
      { ...env, DB: { prepare }, PROJECT_ROOM: { getByName } } as never
    );

    expect(response.status).toBe(200);
    expect(storedSettings.appearance.theme).toBe('dark');
    // Settings save on every cosmetic change: this used to wake all 100
    // owned rooms to repeat news they had already been told.
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it('reports assistant configuration without exposing secrets', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status'),
      withEnabledDeploymentAssistant({
        OPENROUTER_API_KEY: 'secret-test-value',
        AI_MODEL: 'model-test'
      })
    );
    expect(response.status).toBe(200);
    const status = (await response.json()) as {
      configured: boolean;
      provider: string;
      model: string;
      reasoningEffort: string;
    };
    expect(status).toMatchObject({
      configured: true,
      provider: 'openrouter',
      model: 'model-test',
      reasoningEffort: 'high'
    });
    expect(JSON.stringify(status)).not.toContain('secret-test-value');
  });

  it('does not expose deployment assistant availability without an allowlisted session', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status'),
      {
        ...env,
        AUTH_MODE: 'email-code',
        DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
        OPENROUTER_API_KEY: 'secret-test-value'
      } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configured: false,
      provider: 'openrouter'
    });
  });

  it('shows a signed-out caller the built-in model, not the personal default', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status', {
        headers: { 'cf-connecting-ip': '203.0.113.7' }
      }),
      {
        ...env,
        AUTH_MODE: 'email-code',
        AI_IDENTITY_PEPPER: 'pepper-test-value',
        DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
        OPENROUTER_API_KEY: 'secret-test-value',
        AI_PROVIDER: 'openrouter',
        AI_MODEL: 'nvidia/nemotron-3.5-super-vl:free',
        AI_DEPLOYMENT_FREE_ENABLED: 'true'
      } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configured: false,
      source: 'deployment',
      provider: 'openrouter',
      model: 'nvidia/nemotron-3.5-super-vl:free'
    });
  });

  it('reports deployment assistant availability to an allowlisted session', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status', {
        headers: { cookie: '__Host-openzcad_session=test-session' }
      }),
      withEnabledDeploymentAssistant({
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        AI_DEPLOYMENT_ALLOWED_EMAILS: 'allowed@example.com',
        OPENROUTER_API_KEY: 'secret-test-value'
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configured: true,
      provider: 'openrouter',
      source: 'deployment'
    });
  });

  it('reports free built-in availability to a signed-in Free account without an allowlist', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status', {
        headers: { cookie: '__Host-openzcad_session=test-session' }
      }),
      withEnabledDeploymentAssistant({
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        AI_PROVIDER: 'openrouter',
        AI_MODEL: 'minimax/minimax-m3.1-flash:free',
        AI_DEPLOYMENT_FREE_ENABLED: 'true',
        OPENROUTER_API_KEY: 'secret-test-value'
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configured: true,
      source: 'deployment',
      model: 'minimax/minimax-m3.1-flash:free'
    });
  });

  it.each([undefined, 'https://openrouter.ai/api/v1/responses'])(
    'reports the encrypted-project restriction with the standard OpenRouter endpoint (%s)',
    async (baseUrl) => {
      const response = await worker.fetch(
        new Request('https://example.com/api/assistant/status', {
          headers: { cookie: '__Host-openzcad_session=test-session' }
        }),
        withEnabledDeploymentAssistant({
          ENVIRONMENT: 'beta',
          AUTH_MODE: 'email-code',
          AI_PROVIDER: 'openrouter',
          AI_MODEL: 'nvidia/nemotron-3.5-super-vl:free',
          ...(baseUrl ? { AI_BASE_URL: baseUrl } : {}),
          AI_DEPLOYMENT_FREE_ENABLED: 'true',
          AI_DEPLOYMENT_ALLOWED_EMAILS: 'allowed@example.com',
          OPENROUTER_API_KEY: 'secret-test-value'
        })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        configured: true,
        source: 'deployment',
        encryptedProjectUnsupported: true
      });
    }
  );

  // Paid or non-public deployments still require an explicit eligibility grant.
  it('denies deployment assistant funding when no allowlist is configured', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/status', {
        headers: { cookie: '__Host-openzcad_session=test-session' }
      }),
      withEnabledDeploymentAssistant({
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        OPENROUTER_API_KEY: 'secret-test-value'
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ configured: false });
  });

  it('requires an email-code identity for cloud routes', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/projects'),
      {
        ...env,
        AUTH_MODE: 'email-code',
        ARTIFACTS: undefined,
        DB: {
          prepare: () => ({
            first: async () => ({
              trigger_count: 7,
              cleanup_claims_ready: 1,
              revision_owner_trigger: 1
            })
          })
        }
      } as never
    );
    expect(response.status).toBe(401);
  });

  it('isolates projects between authenticated development users', async () => {
    const ownerRequest = new Request('https://example.com/api/projects', {
      method: 'POST',
      headers: { 'x-openzcad-development-user': 'user_owner' },
      body: JSON.stringify({ name: 'Private worker project' })
    });
    const createdResponse = await worker.fetch(ownerRequest, env);
    const created = (await createdResponse.json()) as CreateProjectResponse;

    const intruderResponse = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.project.projectId}`,
        { headers: { 'x-openzcad-development-user': 'user_intruder' } }
      ),
      env
    );
    expect(intruderResponse.status).toBe(404);
  });

  it('authorizes and forwards collaboration WebSocket upgrades', async () => {
    const created = await createProject('Live project');
    const roomFetch = vi.fn(async (request: Request) =>
      Response.json({
        userId: request.headers.get('x-openzcad-user-id'),
        displayName: request.headers.get('x-openzcad-display-name'),
        role: request.headers.get('x-openzcad-project-role')
      })
    );
    env.PROJECT_ROOM.getByName.mockReturnValueOnce({ fetch: roomFetch });

    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.project.projectId}/collaboration`,
        {
          headers: {
            upgrade: 'websocket',
            // The Worker must replace, never trust, a client-forged role.
            'x-openzcad-project-role': 'viewer'
          }
        }
      ),
      { ...env, PROJECT_PERSONAL_SYNC_ENABLED: 'true' }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      userId: 'user_beta_dev',
      displayName: 'Beta developer',
      role: 'owner'
    });
    expect(roomFetch).toHaveBeenCalledOnce();
  });

  it('mints a native collaboration ticket only after project authorization', async () => {
    const created = await createProject('Native live project');
    const ticket = 'n'.repeat(43);
    const roomFetch = vi.fn(async (request: Request) => {
      expect(request.method).toBe('PUT');
      expect(request.headers.get('x-openzcad-internal-ticket-request')).toBe(
        'v1'
      );
      expect(request.headers.get('x-openzcad-user-id')).toBe('user_beta_dev');
      expect(request.headers.get('x-openzcad-display-name')).toBe(
        'Beta developer'
      );
      expect(request.headers.get('x-openzcad-project-role')).toBe('owner');
      expect(new URL(request.url).searchParams.get('projectId')).toBe(
        created.project.projectId
      );
      return Response.json(
        { ticket, expiresAt: Date.now() + 30_000 },
        { headers: { 'cache-control': 'no-store' } }
      );
    });
    env.PROJECT_ROOM.getByName.mockReturnValueOnce({ fetch: roomFetch });

    const response = await worker.fetch(
      post(
        `/api/projects/${created.project.projectId}/collaboration/ticket`,
        undefined
      ),
      { ...env, PROJECT_PERSONAL_SYNC_ENABLED: 'true' }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const issued: unknown = await response.json();
    expect(issued).toMatchObject({ ticket });
    expect(
      typeof issued === 'object' && issued !== null && 'expiresAt' in issued
        ? typeof issued.expiresAt
        : null
    ).toBe('number');
    expect(roomFetch).toHaveBeenCalledOnce();
  });

  it('rejects collaboration tickets when the account preference is disabled', async () => {
    const settings = structuredClone(DEFAULT_APP_SETTINGS);
    settings.collaboration.enabled = false;
    const rowFor = (query: string) =>
      query.includes('FROM account_erasure_requests')
        ? null
        : query.includes('FROM user_settings')
          ? { settings_json: JSON.stringify(settings), revision: 1 }
          : query.includes('FROM projects p')
            ? { owner_user_id: 'user_beta_dev', resolved_role: 'owner' }
            : query.includes('idx_project_document_objects_project_state')
              ? READY_PROJECT_OBJECT_STORAGE_SCHEMA
              : READY_STORAGE_ACCOUNTING_SCHEMA;
    const prepare = vi.fn((query: string) => ({
      first: vi.fn(async () => rowFor(query)),
      bind: vi.fn(() => ({ first: vi.fn(async () => rowFor(query)) }))
    }));
    const getByName = vi.fn();

    const response = await worker.fetch(
      post('/api/projects/project_direct/collaboration/ticket', undefined),
      {
        ...env,
        DB: { prepare } as unknown as D1Database,
        PROJECT_STORAGE: readyProjectStorageBucket,
        PROJECT_ROOM: { getByName },
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      }
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FEATURE_DISABLED' });
    expect(getByName).not.toHaveBeenCalled();
  });

  it("uses the project owner's sharing preference for collaborator tickets", async () => {
    const actorSettings = structuredClone(DEFAULT_APP_SETTINGS);
    actorSettings.collaboration.enabled = false;
    const ownerSettings = structuredClone(DEFAULT_APP_SETTINGS);
    ownerSettings.collaboration.enabled = true;
    const prepare = vi.fn((query: string) => ({
      first: vi.fn(async () =>
        query.includes('idx_project_document_objects_project_state')
          ? READY_PROJECT_OBJECT_STORAGE_SCHEMA
          : null
      ),
      bind: vi.fn((...values: unknown[]) => ({
        first: vi.fn(async () => {
          if (query.includes('idx_project_document_objects_project_state')) {
            return READY_PROJECT_OBJECT_STORAGE_SCHEMA;
          }
          if (query.includes('FROM user_settings')) {
            return {
              settings_json: JSON.stringify(
                values[0] === 'owner_shared' ? ownerSettings : actorSettings
              ),
              revision: 1
            };
          }
          if (query.includes('FROM projects p')) {
            return {
              owner_user_id: 'owner_shared',
              resolved_role: 'viewer'
            };
          }
          return null;
        })
      }))
    }));
    const roomFetch = vi.fn(async () =>
      Response.json({ ticket: 's'.repeat(43), expiresAt: Date.now() + 30_000 })
    );
    const getByName = vi.fn(() => ({ fetch: roomFetch }));

    const response = await worker.fetch(
      post('/api/projects/project_shared/collaboration/ticket', undefined),
      {
        ...env,
        DB: { prepare } as unknown as D1Database,
        PROJECT_STORAGE: readyProjectStorageBucket,
        PROJECT_ROOM: { getByName },
        PROJECT_SHARING_ENABLED: 'true',
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      } as never
    );

    expect(response.status).toBe(200);
    expect(getByName).toHaveBeenCalledOnce();
    expect(roomFetch).toHaveBeenCalledOnce();
  });

  it('forwards a ticketed native upgrade without browser credentials or forged identity', async () => {
    const projectId = 'proj_native_ticket';
    const ticket = 't'.repeat(43);
    const roomFetch = vi.fn(async (request: Request) =>
      Response.json({
        projectId: new URL(request.url).searchParams.get('projectId'),
        ticket: new URL(request.url).searchParams.get('ticket'),
        authorization: request.headers.get('authorization'),
        cookie: request.headers.get('cookie'),
        userId: request.headers.get('x-openzcad-user-id'),
        role: request.headers.get('x-openzcad-project-role')
      })
    );
    const getByName = vi.fn(() => ({ fetch: roomFetch }));

    const response = await worker.fetch(
      new Request(
        `https://zcad.app/api/projects/${projectId}/collaboration?ticket=${ticket}`,
        {
          headers: {
            origin: 'tauri://localhost',
            upgrade: 'websocket',
            authorization: `Bearer ${'b'.repeat(43)}`,
            cookie: '__Host-openzcad_session=forged',
            'x-openzcad-user-id': 'user_forged',
            'x-openzcad-project-role': 'owner'
          }
        }
      ),
      {
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        AUTH_OTP_PEPPER: 'test-pepper',
        DB: {
          prepare: (sql: string) => ({
            bind: () => ({
              run: async () => ({ success: true }),
              first: async () =>
                sql.includes('auth_rate_limits')
                  ? { request_count: 1 }
                  : { id: projectId }
            })
          })
        },
        PROJECT_ROOM: { getByName }
      } as never
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      projectId,
      ticket,
      authorization: null,
      cookie: null,
      userId: null,
      role: null
    });
    expect(getByName).toHaveBeenCalledWith(projectId);
    expect(roomFetch).toHaveBeenCalledOnce();
  });

  it('streams collaboration snapshots to the room without buffering them', async () => {
    const created = await createProject('Streamed collaboration project');
    const roomFetch = vi.fn(async (request: Request) => {
      expect(request.body).not.toBeNull();
      return Response.json({ forwarded: true });
    });
    env.PROJECT_ROOM.getByName.mockReturnValueOnce({ fetch: roomFetch });
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"clientId":"streamed"'));
      },
      pull() {
        throw new Error('The outer Worker consumed the collaboration body.');
      }
    });

    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.project.projectId}/collaboration`,
        {
          method: 'POST',
          headers: { origin: 'https://example.com' },
          body,
          duplex: 'half'
        } as RequestInit & { duplex: 'half' }
      ),
      { ...env, PROJECT_PERSONAL_SYNC_ENABLED: 'true' }
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ forwarded: true });
    expect(roomFetch).toHaveBeenCalledOnce();
  });

  it('creates, lists, and revokes viewer invitations behind the sharing flag', async () => {
    const owner = toUserId('user_sharing_route_owner');
    const emailSend = vi.fn(async (_message: EmailMessageBuilder) => ({
      messageId: 'message_sharing'
    }));
    const sharingEnv = {
      ...env,
      PROJECT_SHARING_ENABLED: 'true',
      PROJECT_INVITATION_EMAIL_FROM: 'noreply@zcad.esau.app',
      PUBLIC_APP_ORIGIN: 'https://zcad.app',
      EMAIL: { send: emailSend }
    };
    const createdResponse = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: { 'x-openzcad-development-user': owner },
        body: JSON.stringify({ name: 'Sharing routes' })
      }),
      sharingEnv
    );
    const created = (await createdResponse.json()) as CreateProjectResponse;
    const projectId = created.document.projectId;

    const invited = await worker.fetch(
      new Request(`https://example.com/api/projects/${projectId}/invitations`, {
        method: 'POST',
        headers: { 'x-openzcad-development-user': owner },
        body: JSON.stringify({
          email: ' Viewer@Example.com ',
          role: 'viewer'
        })
      }),
      sharingEnv
    );
    expect(invited.status).toBe(201);
    const invitation = (await invited.json()) as {
      invitation: { invitationId: string; email: string };
      token: string;
    };
    expect(invitation.invitation.email).toBe('viewer@example.com');
    expect(invitation.token).toHaveLength(43);
    expect(emailSend).toHaveBeenCalledOnce();
    expect(emailSend.mock.calls[0]![0]).toMatchObject({
      to: 'viewer@example.com',
      from: { email: 'noreply@zcad.esau.app', name: 'OpenZCAD' },
      subject: 'You are invited to an OpenZCAD project'
    });
    expect(emailSend.mock.calls[0]![0].text).toContain(
      `https://zcad.app/#invite=${invitation.token}`
    );
    expect(emailSend.mock.calls[0]![0].html).toContain('Sharing routes');

    const listed = await worker.fetch(
      new Request(`https://example.com/api/projects/${projectId}/sharing`, {
        headers: { 'x-openzcad-development-user': owner }
      }),
      sharingEnv
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      projectId,
      ownerUserId: owner,
      invitations: [
        {
          invitationId: invitation.invitation.invitationId,
          email: 'viewer@example.com',
          role: 'viewer'
        }
      ]
    });

    const revoked = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${projectId}/invitations/${invitation.invitation.invitationId}`,
        {
          method: 'DELETE',
          headers: { 'x-openzcad-development-user': owner }
        }
      ),
      sharingEnv
    );
    expect(revoked.status).toBe(204);
  });

  it('revokes a newly created invitation when email delivery fails', async () => {
    const owner = toUserId('user_sharing_email_failure_owner');
    const createdResponse = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: { 'x-openzcad-development-user': owner },
        body: JSON.stringify({ name: 'Email failure cleanup' })
      }),
      env
    );
    const created = (await createdResponse.json()) as CreateProjectResponse;
    const deliveryError = Object.assign(
      new Error('member@example.com secret-token-value'),
      { code: 'E_DELIVERY_FAILED' }
    );
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const failureEnv = {
      ...env,
      PROJECT_SHARING_ENABLED: 'true',
      PROJECT_INVITATION_EMAIL_FROM: 'noreply@zcad.esau.app',
      PUBLIC_APP_ORIGIN: 'https://zcad.app',
      EMAIL: {
        send: vi.fn(async (_message: EmailMessageBuilder) =>
          Promise.reject(deliveryError)
        )
      }
    };

    try {
      const response = await worker.fetch(
        new Request(
          `https://example.com/api/projects/${created.document.projectId}/invitations`,
          {
            method: 'POST',
            headers: { 'x-openzcad-development-user': owner },
            body: JSON.stringify({
              email: 'member@example.com',
              role: 'viewer'
            })
          }
        ),
        failureEnv
      );
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: 'INVITATION_EMAIL_UNAVAILABLE'
      });

      const listed = await worker.fetch(
        new Request(
          `https://example.com/api/projects/${created.document.projectId}/sharing`,
          { headers: { 'x-openzcad-development-user': owner } }
        ),
        failureEnv
      );
      await expect(listed.json()).resolves.toMatchObject({ invitations: [] });
      const logs = JSON.stringify(consoleError.mock.calls);
      expect(logs).toContain('E_DELIVERY_FAILED');
      expect(logs).not.toContain('member@example.com');
      expect(logs).not.toContain('secret-token-value');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('lets viewers read shared projects but rejects every revision mutation', async () => {
    const owner = toUserId('user_route_owner');
    const viewer = toUserId('user_route_viewer');
    const createdResponse = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: { 'x-openzcad-development-user': owner },
        body: JSON.stringify({ name: 'Read-only shared project' })
      }),
      env
    );
    const created = (await createdResponse.json()) as CreateProjectResponse;
    await getInMemoryPersistence().setProjectMemberRole(
      owner,
      created.document.projectId,
      viewer,
      'viewer'
    );

    const viewed = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.document.projectId}`,
        { headers: { 'x-openzcad-development-user': viewer } }
      ),
      env
    );
    expect(viewed.status).toBe(200);

    const mutated = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.document.projectId}/revisions`,
        {
          method: 'POST',
          headers: { 'x-openzcad-development-user': viewer },
          body: JSON.stringify({
            projectId: created.document.projectId,
            reason: 'Viewer bypass attempt',
            expectedVersion: created.document.version,
            document: created.document
          })
        }
      ),
      env
    );
    expect(mutated.status).toBe(404);
  });

  it('enforces owner, editor, and viewer roles across project write routes', async () => {
    const owner = toUserId('user_route_matrix_owner');
    const editor = toUserId('user_route_matrix_editor');
    const viewer = toUserId('user_route_matrix_viewer');
    const roleEnv = {
      ...env,
      PROJECT_SHARING_ENABLED: 'true',
      PROJECT_EDIT_LEASES_ENFORCED: 'true'
    };
    const createdResponse = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: { 'x-openzcad-development-user': owner },
        body: JSON.stringify({ name: 'REST role matrix' })
      }),
      roleEnv
    );
    const created = (await createdResponse.json()) as CreateProjectResponse;
    const projectId = created.document.projectId;
    const persistence = getInMemoryPersistence();
    await persistence.setProjectMemberRole(owner, projectId, editor, 'editor');
    await persistence.setProjectMemberRole(owner, projectId, viewer, 'viewer');

    const asUser = (userId: string, path: string, init: RequestInit) =>
      worker.fetch(
        new Request(`https://example.com${path}`, {
          ...init,
          headers: {
            'content-type': 'application/json',
            'x-openzcad-development-user': userId,
            ...init.headers
          }
        }),
        roleEnv
      );
    const ownerOnlyWrites: Array<[string, RequestInit]> = [
      [
        `/api/projects/${projectId}`,
        { method: 'PATCH', body: '{"pinned":true}' }
      ],
      [`/api/projects/${projectId}`, { method: 'DELETE' }],
      [
        `/api/projects/${projectId}/invitations`,
        {
          method: 'POST',
          body: '{"email":"matrix@example.com","role":"viewer"}'
        }
      ],
      [
        `/api/projects/${projectId}/invitations/invite_missing`,
        { method: 'DELETE' }
      ],
      [
        `/api/projects/${projectId}/members/user_missing`,
        { method: 'PATCH', body: '{"role":"viewer"}' }
      ],
      [`/api/projects/${projectId}/members/user_missing`, { method: 'DELETE' }]
    ];
    for (const user of [editor, viewer]) {
      for (const [path, init] of ownerOnlyWrites) {
        expect((await asUser(user, path, init)).status).toBe(404);
      }
    }
    for (const user of [editor, viewer]) {
      const duplicated = await asUser(
        user,
        `/api/projects/${projectId}/duplicate`,
        { method: 'POST', body: '{}' }
      );
      expect(duplicated.status).toBe(201);
      await expect(duplicated.json()).resolves.toMatchObject({
        document: { ownerUserId: user }
      });
    }

    const revisionPayload = {
      projectId,
      reason: 'Editor checkpoint',
      expectedVersion: created.document.version,
      document: created.document
    };
    expect(
      (
        await asUser(viewer, `/api/projects/${projectId}/revisions`, {
          method: 'POST',
          body: JSON.stringify(revisionPayload)
        })
      ).status
    ).toBe(404);
    const editorRevision = await asUser(
      editor,
      `/api/projects/${projectId}/revisions`,
      { method: 'POST', body: JSON.stringify(revisionPayload) }
    );
    expect(editorRevision.status).toBe(200);
    const editorDocument = (await editorRevision.json()) as ProjectDocument;

    expect(
      (
        await asUser(viewer, `/api/projects/${projectId}/document`, {
          method: 'PUT',
          body: JSON.stringify({
            projectId,
            expectedVersion: editorDocument.version,
            document: editorDocument
          })
        })
      ).status
    ).toBe(404);
    expect(
      (
        await asUser(editor, `/api/projects/${projectId}/document`, {
          method: 'PUT',
          body: JSON.stringify({
            projectId,
            expectedVersion: editorDocument.version,
            document: editorDocument
          })
        })
      ).status
    ).toBe(200);

    const uploadPayload = {
      projectId,
      fileName: 'editor.step',
      contentType: 'model/step',
      kind: 'step-export'
    };
    expect(
      (
        await asUser(viewer, '/api/uploads', {
          method: 'POST',
          body: JSON.stringify(uploadPayload)
        })
      ).status
    ).toBe(404);
    const uploadResponse = await asUser(editor, '/api/uploads', {
      method: 'POST',
      body: JSON.stringify(uploadPayload)
    });
    expect(uploadResponse.status).toBe(201);
    const { session } = (await uploadResponse.json()) as {
      session: { uploadSessionId: string; artifactId: string };
    };
    expect(
      (
        await asUser(
          viewer,
          `/api/uploads/${session.uploadSessionId}/content`,
          { method: 'PUT', body: 'STEP DATA' }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await asUser(
          editor,
          `/api/uploads/${session.uploadSessionId}/content`,
          { method: 'PUT', body: 'STEP DATA' }
        )
      ).status
    ).toBe(204);
    const finalizePayload = {
      projectId,
      uploadSessionId: session.uploadSessionId,
      artifactId: session.artifactId
    };
    expect(
      (
        await asUser(viewer, '/api/artifacts/finalize', {
          method: 'POST',
          body: JSON.stringify(finalizePayload)
        })
      ).status
    ).toBe(404);
    expect(
      (
        await asUser(editor, '/api/artifacts/finalize', {
          method: 'POST',
          body: JSON.stringify(finalizePayload)
        })
      ).status
    ).toBe(200);
  });

  it('rejects cross-origin collaboration WebSocket upgrades', async () => {
    const created = await createProject('Protected live project');
    const roomLookupsBefore = env.PROJECT_ROOM.getByName.mock.calls.length;
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.project.projectId}/collaboration`,
        {
          headers: {
            origin: 'https://attacker.example',
            upgrade: 'websocket'
          }
        }
      ),
      env
    );

    expect(response.status).toBe(403);
    expect(env.PROJECT_ROOM.getByName.mock.calls).toHaveLength(
      roomLookupsBefore
    );
  });

  it('keeps assistant generation disabled until a secret is configured', async () => {
    const response = await worker.fetch(
      post('/api/assistant/proposals', {
        prompt: 'Make it wider',
        digest: {
          schemaVersion: 3,
          projectId: 'proj_ai',
          name: 'Bracket',
          units: 'mm',
          version: 1,
          parameters: [],
          features: [],
          warnings: []
        }
      }),
      env
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'AI_NOT_CONFIGURED' });
  });

  it('fails closed before provider dispatch when the beta usage guard is unavailable', async () => {
    const providerFetch = vi.fn(
      async () =>
        new Response('data: {"type":"response.completed"}\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
    );
    vi.stubGlobal('fetch', providerFetch);
    const publicEnv = withEnabledDeploymentAssistant({
      AI_PROVIDER: 'responses-compatible',
      ENVIRONMENT: 'beta',
      AUTH_MODE: 'email-code',
      AI_IDENTITY_PEPPER: 'route-test-pepper',
      AI_DEPLOYMENT_ALLOWED_EMAILS: 'allowed@example.com',
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://models.example.test/v1/responses'
    });
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/proposals', {
        method: 'POST',
        headers: {
          cookie: '__Host-openzcad_session=test-session',
          'cf-connecting-ip': '203.0.113.42'
        },
        body: JSON.stringify({
          prompt: 'Make it wider',
          digest: {
            schemaVersion: 3,
            projectId: 'proj_ai_public',
            name: 'Bracket',
            units: 'mm',
            version: 1,
            parameters: [],
            features: [],
            warnings: []
          }
        })
      }),
      publicEnv
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'AI_GUARD_UNAVAILABLE'
    });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('does not lock out the next assistant request after a provider outage', async () => {
    const providerFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('upstream unavailable', { status: 503 })
      )
      .mockResolvedValueOnce(
        new Response('data: {"type":"response.completed"}\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
      );
    vi.stubGlobal('fetch', providerFetch);
    const publicEnv = withEnabledDeploymentAssistant({
      AI_PROVIDER: 'responses-compatible',
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://models.example.test/v1/responses'
    });
    const request = () =>
      new Request('https://example.com/api/assistant/proposals', {
        method: 'POST',
        body: JSON.stringify({
          prompt: 'Make it wider',
          digest: {
            schemaVersion: 3,
            projectId: 'proj_ai_retry',
            name: 'Bracket',
            units: 'mm',
            version: 1,
            parameters: [],
            features: [],
            warnings: []
          }
        })
      });

    const failed = await worker.fetch(request(), publicEnv);
    expect(failed.status).toBe(502);
    const retry = await worker.fetch(request(), publicEnv);
    expect(retry.status).toBe(200);
    await retry.body?.cancel();
    expect(providerFetch).toHaveBeenCalledTimes(2);
  });

  it('sends the provider a peppered pseudonym rather than the account id', async () => {
    const providerFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response('data: {"type":"response.completed"}\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
    );
    vi.stubGlobal('fetch', providerFetch);
    const response = await worker.fetch(
      new Request('https://example.com/api/assistant/proposals', {
        method: 'POST',
        body: JSON.stringify({
          prompt: 'Make it wider',
          digest: {
            schemaVersion: 3,
            projectId: 'proj_ai_identity',
            name: 'Bracket',
            units: 'mm',
            version: 1,
            parameters: [],
            features: [],
            warnings: []
          }
        })
      }),
      withEnabledDeploymentAssistant({
        AI_PROVIDER: 'responses-compatible',
        AI_API_KEY: 'test-key',
        AI_BASE_URL: 'https://models.example.test/v1/responses',
        AI_IDENTITY_PEPPER: 'route-test-pepper'
      })
    );
    expect(response.status).toBe(200);
    await response.body?.cancel();
    const body = providerFetch.mock.calls[0]?.[1]?.body;
    expect(typeof body).toBe('string');
    const sent = JSON.parse(body as string) as { safety_identifier?: string };
    expect(sent.safety_identifier).toMatch(/^user_ai_[a-f0-9]{24}$/);
    expect(sent.safety_identifier).not.toContain('user_beta_dev');
  });

  it('rejects oversized assistant digests before provider dispatch', async () => {
    const response = await worker.fetch(
      post('/api/assistant/proposals', {
        prompt: 'Inspect this model',
        digest: {
          schemaVersion: 3,
          projectId: 'proj_large',
          name: 'Large model',
          units: 'mm',
          version: 1,
          parameters: [],
          features: Array.from({ length: 1_001 }, (_, index) => ({ index })),
          bodies: [],
          warnings: []
        }
      }),
      env
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: '"digest.features" has too many items.'
    });
  });

  it('rejects malformed JSON bodies with 400', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        body: '{nope'
      }),
      env
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/valid JSON/);
  });

  it('rejects project creation without a name', async () => {
    const response = await worker.fetch(post('/api/projects', {}), env);
    expect(response.status).toBe(400);

    const blankResponse = await worker.fetch(
      post('/api/projects', { name: '   ' }),
      env
    );
    expect(blankResponse.status).toBe(400);
  });

  it('rejects a project name longer than the shared limit', async () => {
    const atLimit = await worker.fetch(
      post('/api/projects', { name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH) }),
      env
    );
    expect(atLimit.status).toBe(201);

    const overLimit = await worker.fetch(
      post('/api/projects', { name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH + 1) }),
      env
    );
    expect(overLimit.status).toBe(400);
  });

  it('rejects invalid units', async () => {
    const response = await worker.fetch(
      post('/api/projects', { name: 'Units', units: 'furlong' }),
      env
    );
    expect(response.status).toBe(400);
  });

  it('returns 404 for unknown projects and nested paths', async () => {
    const missing = await worker.fetch(
      new Request('https://example.com/api/projects/proj_missing'),
      env
    );
    expect(missing.status).toBe(404);

    const nested = await worker.fetch(
      new Request('https://example.com/api/projects/proj_x/unknown'),
      env
    );
    expect(nested.status).toBe(404);
  });

  it('saves revisions and rejects path/payload project mismatches', async () => {
    const created = await createProject('Revision Test');
    const document = created.document;

    const saved = await worker.fetch(
      post(`/api/projects/${document.projectId}/revisions`, {
        projectId: document.projectId,
        reason: 'Manual save',
        expectedVersion: document.version,
        document
      }),
      env
    );
    expect(saved.status).toBe(200);
    const savedDocument = (await saved.json()) as ProjectDocument;
    expect(savedDocument.projectId).toBe(document.projectId);

    const mismatch = await worker.fetch(
      post('/api/projects/proj_other/revisions', {
        projectId: document.projectId,
        reason: 'Manual save',
        expectedVersion: document.version,
        document
      }),
      env
    );
    expect(mismatch.status).toBe(400);
  });

  it('rejects future schemas and malformed checkpoint history before saving', async () => {
    const created = await createProject('Untrusted document');
    const route = `/api/projects/${created.document.projectId}/document`;
    for (const document of [
      { ...created.document, schemaVersion: 999 },
      { ...created.document, checkpoints: [null] }
    ]) {
      const response = await worker.fetch(
        put(route, {
          projectId: created.document.projectId,
          expectedVersion: created.document.version,
          document
        }),
        env
      );
      expect(response.status).toBe(400);
    }
  });

  describe.each(['current annotation', 'nested replay log'] as const)(
    'unversioned reference-distance account saves: %s',
    (carrier) => {
      it.each(['absolute', 'horizontal', 'vertical'] as const)(
        'refuses an explicit %s mode in the browser before any account write, then the account accepts its legacy omitted-mode form',
        async (distanceMode) => {
          const created = await createProject(
            `Legacy ${carrier} ${distanceMode}`
          );
          const added = addSketchFeature(created.document, {
            name: 'Diagonal',
            plane: 'XY',
            objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 30, y2: 40 }]
          });
          const projectId = created.document.projectId;
          const route = `/api/projects/${projectId}/document`;
          const seeded = await worker.fetch(
            put(route, {
              projectId,
              expectedVersion: created.document.version,
              document: added.document
            }),
            env
          );
          expect(seeded.status).toBe(200);
          const read = async () => {
            const response = await worker.fetch(
              new Request(`https://example.com/api/projects/${projectId}`),
              env
            );
            expect(response.status).toBe(200);
            return (await response.json()) as ProjectDocument;
          };
          const before = await read();
          const candidate = structuredClone(before);
          candidate.name = 'Legacy write awaiting validation';
          candidate.version += 1;
          const sketch = findSketch(candidate, added.sketchId)!;
          const objectId = sketch.objectIds[0]!;
          const command = commandFactories.addSketchReferenceDimension({
            sketchId: added.sketchId,
            data: {
              dimensionKind: 'distance',
              distanceMode,
              a: { objectId, point: 'start' },
              b: { objectId, point: 'end' }
            }
          });
          const recorded = command.serialize();
          const data = recorded.payload.data;
          if (carrier === 'current annotation') {
            sketch.referenceDimensions = [
              {
                annotationId: recorded.payload.ids!.annotationId,
                data
              }
            ];
          } else {
            const transaction = (payload: ProjectDocument['commandLog']) => ({
              kind: 'transaction',
              label: 'Saved annotation',
              replayVersion: 1,
              timestamp: '2026-10-22T00:00:00.000Z',
              payload
            });
            candidate.commandLog = [transaction([transaction([recorded])])];
          }
          const legacy: Partial<ProjectDocument> = candidate;
          delete legacy.schemaVersion;
          delete legacy.editHistory;
          const send = () =>
            worker.fetch(
              put(route, {
                projectId,
                expectedVersion: before.version,
                document: legacy
              }),
              env
            );

          // ADR-024 Phase 1: the browser runs the content checks before any
          // account write. It writes only declared schemas, so it refuses the
          // unversioned form outright and a declared older one by name.
          expect(() => assertStorableDocument(legacy)).toThrow(
            UnstorableDocumentError
          );
          expect(() =>
            assertStorableDocument({ ...legacy, schemaVersion: 34 })
          ).toThrow(
            'Reference distance modes require project schema v35 or newer.'
          );
          expect(await read()).toEqual(before);

          // Remove only the new field from the submitted wire payload, keeping
          // its identity and every other document field exactly the same.
          if (data.dimensionKind !== 'distance')
            throw new Error('Missing distance fixture');
          delete data.distanceMode;
          const accepted = await send();
          expect(accepted.status).toBe(200);
          const saved = await read();
          expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
          expect(saved.name).toBe(candidate.name);
          expect(saved.version).toBe(candidate.version);
          expect(saved.nodes).toEqual(candidate.nodes);
          expect(saved.commandLog).toEqual(candidate.commandLog);
          expect(JSON.stringify(saved)).not.toContain('distanceMode');
          expect(saved.editHistory).toBeUndefined();

          // The account no longer reads contents, so it stores the refused
          // form unread when something other than the browser sends it.
          data.distanceMode = distanceMode;
          const stored = await worker.fetch(
            put(route, {
              projectId,
              expectedVersion: saved.version,
              document: { ...legacy, version: saved.version + 1 }
            }),
            env
          );
          expect(stored.status).toBe(200);
        }
      );

      it('refuses unversioned composite targets without a distance mode in the browser before any account write', async () => {
        const created = await createProject(`Legacy composite ${carrier}`);
        const added = addSketchFeature(created.document, {
          name: 'Held rectangle',
          plane: 'XY',
          objects: [
            { objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
            { objectKind: 'line', x1: 20, y1: 0, x2: 20, y2: 12 },
            { objectKind: 'line', x1: 20, y1: 12, x2: 0, y2: 12 },
            { objectKind: 'line', x1: 0, y1: 12, x2: 0, y2: 0 }
          ]
        });
        const held = addSketchComposite(added.document, {
          sketchId: added.sketchId,
          composite: {
            compositeKind: 'rectangle',
            method: 'corner',
            edgeIds: findSketch(added.document, added.sketchId)!.objectIds
          }
        });
        const projectId = created.document.projectId;
        const route = `/api/projects/${projectId}/document`;
        const seeded = await worker.fetch(
          put(route, {
            projectId,
            expectedVersion: created.document.version,
            document: held.document
          }),
          env
        );
        expect(seeded.status).toBe(200);
        const read = async () => {
          const response = await worker.fetch(
            new Request(`https://example.com/api/projects/${projectId}`),
            env
          );
          expect(response.status).toBe(200);
          return (await response.json()) as ProjectDocument;
        };
        const before = await read();
        const candidate = structuredClone(before);
        candidate.name = 'Composite reference awaiting validation';
        candidate.version += 1;
        const sketch = findSketch(candidate, added.sketchId)!;
        const composite = sketch.composites![0]!;
        const recorded = commandFactories
          .addSketchReferenceDimension({
            sketchId: added.sketchId,
            data: {
              dimensionKind: 'distance',
              a: createSketchCompositeCornerTarget(composite, 0),
              b: createSketchCompositeCornerTarget(composite, 1)
            }
          })
          .serialize();
        expect(recorded.payload.data).not.toHaveProperty('distanceMode');
        if (carrier === 'current annotation') {
          sketch.referenceDimensions = [
            {
              annotationId: recorded.payload.ids!.annotationId,
              data: recorded.payload.data
            }
          ];
        } else {
          const transaction = (payload: ProjectDocument['commandLog']) => ({
            kind: 'transaction',
            label: 'Saved composite annotation',
            replayVersion: 1,
            timestamp: '2026-10-22T00:00:00.000Z',
            payload
          });
          candidate.commandLog = [transaction([transaction([recorded])])];
        }
        const legacy: Partial<ProjectDocument> = candidate;
        delete legacy.schemaVersion;
        delete legacy.editHistory;
        const send = () =>
          worker.fetch(
            put(route, {
              projectId,
              expectedVersion: before.version,
              document: legacy
            }),
            env
          );
        // ADR-024 Phase 1: the browser runs the content checks before any
        // account write, refusing the unversioned form outright and a
        // declared older one by name.
        expect(() => assertStorableDocument(legacy)).toThrow(
          UnstorableDocumentError
        );
        expect(() =>
          assertStorableDocument({ ...legacy, schemaVersion: 35 })
        ).toThrow(
          'Composite reference targets require project schema v36 or newer.'
        );
        expect(await read()).toEqual(before);

        // The same valid targets save once the writer declares support. The
        // earlier refusal came from the carrier boundary, not their geometry.
        legacy.schemaVersion = PROJECT_DOCUMENT_SCHEMA_VERSION;
        expect(() => assertStorableDocument(legacy)).not.toThrow();
        expect((await send()).status).toBe(200);
        const saved = await read();
        expect(saved.nodes).toEqual(candidate.nodes);
        expect(saved.commandLog).toEqual(candidate.commandLog);
        expect(saved.name).toBe(candidate.name);
        expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);

        // The account no longer reads contents, so it stores the refused
        // form unread when something other than the browser sends it.
        delete legacy.schemaVersion;
        const stored = await worker.fetch(
          put(route, {
            projectId,
            expectedVersion: saved.version,
            document: { ...legacy, version: saved.version + 1 }
          }),
          env
        );
        expect(stored.status).toBe(200);
      });
    }
  );

  describe.each(['boundary profile', 'conversion ownership'] as const)(
    'schema-v37 account saves: %s',
    (family) => {
      it.each(['current node', 'nested replay log'] as const)(
        'refuses every older %s carrier in the browser before any account write, then accepts declared support',
        async (carrier) => {
          const created = await createProject(`${family} ${carrier}`);
          const added = addSketchFeature(created.document, {
            name: 'Legacy outline',
            plane: 'XY',
            objects: [
              {
                objectKind: 'rectangle',
                width: 20,
                height: 12,
                centerX: 0,
                centerY: 0
              }
            ]
          });
          const projectId = created.document.projectId;
          const route = `/api/projects/${projectId}/document`;
          const seeded = await worker.fetch(
            put(route, {
              projectId,
              expectedVersion: created.document.version,
              document: added.document
            }),
            env
          );
          expect(seeded.status).toBe(200);
          const read = async () => {
            const response = await worker.fetch(
              new Request(`https://example.com/api/projects/${projectId}`),
              env
            );
            expect(response.status).toBe(200);
            return (await response.json()) as ProjectDocument;
          };
          const before = await read();
          const sketch = findSketch(before, added.sketchId)!;
          const objectId = sketch.objectIds[0]!;
          const source = before.nodes[objectId]!;
          if (source.kind !== 'sketch-object')
            throw new Error('Missing source');
          const manager = new CommandManager(before);
          if (family === 'conversion ownership') {
            manager.execute(
              commandFactories.convertLegacySketchObject({
                sketchId: added.sketchId,
                sourceObjectId: objectId,
                expectedSource: source.data
              })
            );
          } else {
            const profile = computeSketchProfileAnalysis(
              [{ id: objectId, data: source.data }],
              Number
            ).profiles[0]!;
            expect(profile.sourceBoundaryLoops).toBeDefined();
            manager.execute(
              commandFactories.extrudeSketch({
                name: 'Authored plate',
                sketchId: added.sketchId,
                distance: 2,
                profile: {
                  profileId: profile.profileId,
                  regionFingerprint: profile.regionFingerprint,
                  sourceArea: profile.area,
                  samplePoint: profile.samplePoint,
                  sourceEntityIds: profile.sourceEntityIds,
                  sourceBoundaryLoops: profile.sourceBoundaryLoops
                }
              })
            );
          }
          const candidate = structuredClone(
            carrier === 'current node' ? manager.document : before
          );
          if (carrier === 'current node') candidate.commandLog = [];
          else {
            const transaction = (payload: ProjectDocument['commandLog']) => ({
              kind: 'transaction',
              label: 'Stored schema-v37 edit',
              replayVersion: 1,
              timestamp: '2026-10-22T00:00:00.000Z',
              payload
            });
            candidate.commandLog = [
              transaction([transaction(manager.document.commandLog)])
            ];
            candidate.version += 1;
          }
          candidate.name = 'Provenance save awaiting validation';
          const legacy: Partial<ProjectDocument> = candidate;
          delete legacy.editHistory;
          const send = () =>
            worker.fetch(
              put(route, {
                projectId,
                expectedVersion: before.version,
                document: legacy
              }),
              env
            );

          // ADR-024 Phase 1: the browser runs the content checks before any
          // account write. It writes only declared schemas, so it refuses the
          // unversioned form outright and each declared older one by name.
          for (const version of [33, 34, 35, 36, undefined]) {
            if (version === undefined) delete legacy.schemaVersion;
            else
              legacy.schemaVersion =
                version as ProjectDocument['schemaVersion'];
            expect(
              () => assertStorableDocument(legacy),
              `schema ${version}`
            ).toThrow(
              version === undefined
                ? UnstorableDocumentError
                : 'Sketch boundary provenance and promotion ownership require project schema v37 or newer.'
            );
            expect(await read()).toEqual(before);
          }

          // Only the declared schema changes. The ordinary authored feature or
          // complete conversion command remains valid and is saved intact.
          legacy.schemaVersion = PROJECT_DOCUMENT_SCHEMA_VERSION;
          expect(() => assertStorableDocument(legacy)).not.toThrow();
          expect((await send()).status).toBe(200);
          const saved = await read();
          expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
          expect(saved.nodes).toEqual(candidate.nodes);
          expect(saved.commandLog).toEqual(candidate.commandLog);
          expect(saved.name).toBe(candidate.name);
          expect(saved.version).toBe(candidate.version);

          // The account no longer reads contents, so it stores an older
          // declared carrier unread when something other than the browser
          // sends it.
          const stored = await worker.fetch(
            put(route, {
              projectId,
              expectedVersion: saved.version,
              document: {
                ...legacy,
                schemaVersion: 36,
                version: saved.version + 1
              }
            }),
            env
          );
          expect(stored.status).toBe(200);
        }
      );
    }
  );

  it('returns a conflict response for stale revision writes', async () => {
    const created = await createProject('Revision Conflict');
    const document = created.document;
    const newerDocument = { ...document, version: document.version + 1 };

    const saved = await worker.fetch(
      post(`/api/projects/${document.projectId}/revisions`, {
        projectId: document.projectId,
        reason: 'Newer save',
        expectedVersion: document.version,
        document: newerDocument
      }),
      env
    );
    expect(saved.status).toBe(200);

    const stale = await worker.fetch(
      post(`/api/projects/${document.projectId}/revisions`, {
        projectId: document.projectId,
        reason: 'Stale save',
        expectedVersion: document.version,
        document: { ...newerDocument, version: newerDocument.version + 1 }
      }),
      env
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      error: `Project ${document.projectId} has a newer remote revision.`,
      code: 'REVISION_CONFLICT',
      currentVersion: newerDocument.version
    });
  });

  it('returns a typed 409 when a revision ID belongs to another project', async () => {
    const created = await createProject('Revision ID conflict');
    const save = vi
      .spyOn(getInMemoryPersistence(), 'saveRevision')
      .mockRejectedValueOnce(new RevisionIdCollisionError());
    try {
      const response = await worker.fetch(
        post(`/api/projects/${created.document.projectId}/revisions`, {
          projectId: created.document.projectId,
          reason: 'Manual save',
          expectedVersion: created.document.version,
          document: created.document
        }),
        env
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'Revision ID conflicts with an existing save state.',
        code: 'REVISION_ID_CONFLICT'
      });
    } finally {
      save.mockRestore();
    }
  });

  it('returns 404 when saving a revision for an unknown project', async () => {
    const created = await createProject('Orphan Revision');
    const ghostId = 'proj_ghost';
    const document = { ...created.document, projectId: ghostId };

    const response = await worker.fetch(
      post(`/api/projects/${ghostId}/revisions`, {
        projectId: ghostId,
        reason: 'Manual save',
        expectedVersion: document.version,
        document
      }),
      env
    );
    expect(response.status).toBe(404);
  });

  it('runs the upload/finalize flow and consumes the session', async () => {
    const created = await createProject('Upload Test');
    const projectId = created.project.projectId;

    const sessionResponse = await worker.fetch(
      post('/api/uploads', {
        projectId,
        fileName: 'part.stl',
        contentType: 'model/stl',
        kind: 'stl-import'
      }),
      env
    );
    expect(sessionResponse.status).toBe(201);
    const { session } = (await sessionResponse.json()) as {
      session: { uploadSessionId: string; artifactId: string };
    };

    const finalizeBody = {
      projectId,
      uploadSessionId: session.uploadSessionId,
      artifactId: session.artifactId
    };
    const uploaded = await worker.fetch(
      new Request(
        `https://example.com/api/uploads/${session.uploadSessionId}/content`,
        { method: 'PUT', body: 'solid part' }
      ),
      env
    );
    expect(uploaded.status).toBe(204);
    const finalized = await worker.fetch(
      post('/api/imports/finalize', finalizeBody),
      env
    );
    expect(finalized.status).toBe(200);
    expect(
      ((await finalized.json()) as { artifactId: string }).artifactId
    ).toBe(session.artifactId);

    const replayed = await worker.fetch(
      post('/api/imports/finalize', finalizeBody),
      env
    );
    expect(replayed.status).toBe(404);
  });

  it('rejects multipart part numbers above the upload ceiling', async () => {
    const created = await createProject('Bounded Multipart Upload');
    const sessionResponse = await worker.fetch(
      post('/api/uploads', {
        projectId: created.project.projectId,
        fileName: 'large.step',
        contentType: 'model/step',
        kind: 'step-import'
      }),
      env
    );
    const { session } = (await sessionResponse.json()) as {
      session: { uploadSessionId: string };
    };
    const multipartResponse = await worker.fetch(
      post(`/api/uploads/${session.uploadSessionId}/multipart`, {}),
      env
    );
    const { uploadId } = (await multipartResponse.json()) as {
      uploadId: string;
    };

    const rejected = await worker.fetch(
      new Request(
        `https://example.com/api/uploads/${session.uploadSessionId}/parts/${MAX_ARTIFACT_UPLOAD_PARTS + 1}?uploadId=${encodeURIComponent(uploadId)}`,
        { method: 'PUT', body: 'x' }
      ),
      env
    );

    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      error: `Upload part number cannot exceed ${MAX_ARTIFACT_UPLOAD_PARTS}.`
    });
  });

  it('codes a part for a missing or expired upload session so clients stop re-sending it', async () => {
    await createProject('Expired Upload Session');
    const rejected = await worker.fetch(
      new Request(
        'https://example.com/api/uploads/upload_session_gone/parts/1?uploadId=mp_gone',
        { method: 'PUT', body: 'x' }
      ),
      env
    );

    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toEqual({
      error: 'Multipart upload was not found.',
      code: 'UPLOAD_SESSION_EXPIRED'
    });
  });

  it('lists and downloads completed artifacts', async () => {
    const created = await createProject('Artifact Test');
    const projectId = created.project.projectId;
    const sessionResponse = await worker.fetch(
      post('/api/uploads', {
        projectId,
        fileName: 'part.step',
        contentType: 'model/step',
        kind: 'step-export',
        metadata: { documentVersion: 1 }
      }),
      env
    );
    const { session } = (await sessionResponse.json()) as {
      session: { uploadSessionId: string; artifactId: string };
    };
    await worker.fetch(
      new Request(
        `https://example.com/api/uploads/${session.uploadSessionId}/content`,
        { method: 'PUT', body: 'STEP DATA' }
      ),
      env
    );
    await worker.fetch(
      post('/api/artifacts/finalize', {
        projectId,
        uploadSessionId: session.uploadSessionId,
        artifactId: session.artifactId
      }),
      env
    );

    const listed = await worker.fetch(
      new Request(`https://example.com/api/projects/${projectId}/artifacts`),
      env
    );
    expect(await listed.json()).toMatchObject({
      artifacts: [{ artifactId: session.artifactId, bytes: 9 }]
    });
    const downloaded = await worker.fetch(
      new Request(
        `https://example.com/api/artifacts/${session.artifactId}/download`
      ),
      env
    );
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe('STEP DATA');

    const metadata = await worker.fetch(
      new Request(`https://example.com/api/artifacts/${session.artifactId}`),
      env
    );
    expect(metadata.status).toBe(200);
    const hidden = await worker.fetch(
      new Request(`https://example.com/api/artifacts/${session.artifactId}`, {
        headers: { 'x-openzcad-development-user': 'user_artifact_intruder' }
      }),
      env
    );
    expect(hidden.status).toBe(404);
  });

  it('returns 404 rather than a null metadata envelope for unknown artifacts', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/artifacts/artifact_missing'),
      env
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Artifact not found.' });
  });

  it('rejects oversized request bodies with 413', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        body: '{}',
        headers: { 'content-length': String(MAX_CLOUD_PROJECT_WRITE_BYTES + 1) }
      }),
      env
    );
    expect(response.status).toBe(413);
  });

  it('accepts a headerless streamed JSON body within the size limit', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(JSON.stringify({ name: 'Streamed Project' }))
        );
        controller.close();
      }
    });
    const request = new Request('https://example.com/api/projects', {
      method: 'POST',
      body,
      duplex: 'half'
    } as RequestInit & { duplex: 'half' });
    expect(request.headers.has('content-length')).toBe(false);

    const response = await worker.fetch(request, env);
    expect(response.status).toBe(201);
  });

  it.each([
    { description: 'without Content-Length', contentLength: undefined },
    { description: 'with underreported Content-Length', contentLength: '1' }
  ])(
    'rejects an oversized stream $description with 413',
    async ({ contentLength }) => {
      const chunk = new Uint8Array(MAX_CLOUD_PROJECT_WRITE_BYTES).fill(0x20);
      // Neither chunk alone exceeds the ceiling: the rejection must still
      // count bytes across reads. Cross it by one byte on the second read,
      // without making the JSON guard scan tens of MiB of whitespace first.
      const chunks = [chunk.subarray(0, 1), chunk];
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = chunks.shift();
          if (!next) {
            controller.close();
            return;
          }
          controller.enqueue(next);
        }
      });
      const request = new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: contentLength
          ? { 'content-length': contentLength }
          : undefined,
        body,
        duplex: 'half'
      } as RequestInit & { duplex: 'half' });
      expect(request.headers.get('content-length')).toBe(contentLength ?? null);

      const response = await worker.fetch(request, env);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        error: 'Request body is too large.'
      });
    }
  );

  it.each([
    { description: 'without Content-Length', contentLength: undefined },
    { description: 'with underreported Content-Length', contentLength: '1' }
  ])(
    'rejects an oversized artifact upload stream $description with 413',
    async ({ contentLength }) => {
      const created = await createProject('Artifact Stream Cap');
      const sessionResponse = await worker.fetch(
        post('/api/uploads', {
          projectId: created.project.projectId,
          fileName: 'oversized.step',
          contentType: 'model/step',
          kind: 'step-import'
        }),
        env
      );
      const { session } = (await sessionResponse.json()) as {
        session: { uploadSessionId: string };
      };
      const chunk = new Uint8Array(1024 * 1024).fill(0x20);
      // MAX_ARTIFACT_BODY_BYTES is 25 MiB; 26 chunks exceed it without any
      // content-length the pre-check could trust.
      let chunksRemaining = 26;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunksRemaining === 0) {
            controller.close();
            return;
          }
          chunksRemaining -= 1;
          controller.enqueue(chunk);
        }
      });
      const request = new Request(
        `https://example.com/api/uploads/${session.uploadSessionId}/content`,
        {
          method: 'PUT',
          headers: contentLength
            ? { 'content-length': contentLength }
            : undefined,
          body,
          duplex: 'half'
        } as RequestInit & { duplex: 'half' }
      );

      const response = await worker.fetch(request, env);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        error: 'Artifact is too large.'
      });
    }
  );

  it('sets baseline security headers on API responses', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/health'),
      env
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox; frame-ancestors 'none'"
    );
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('cross-origin-resource-policy')).toBe(
      'same-origin'
    );
  });

  it('adopts a device-local document under its account identity', async () => {
    const local = createProjectDocument('Adopted', toUserId('user_local'));
    const response = await worker.fetch(
      post('/api/projects', {
        name: local.name,
        document: local,
        adoptionProtocolVersion: 1
      }),
      env
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as CreateProjectResponse;
    expect(created.document.projectId).not.toBe(local.projectId);

    const loaded = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.document.projectId}`
      ),
      env
    );
    expect(loaded.status).toBe(200);
    expect(((await loaded.json()) as ProjectDocument).name).toBe('Adopted');
  });

  it('answers a second adoption of the same project with 409 ALREADY_ADOPTED', async () => {
    const local = createProjectDocument('Twice', toUserId('user_local'));
    await worker.fetch(
      post('/api/projects', {
        name: local.name,
        document: local,
        adoptionProtocolVersion: 1
      }),
      env
    );
    const again = await worker.fetch(
      post('/api/projects', {
        name: local.name,
        document: local,
        adoptionProtocolVersion: 1
      }),
      env
    );
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'ALREADY_ADOPTED' });
  });

  it('saves a document without adding a revision', async () => {
    const created = await createProject('Autosaved');
    const projectId = created.document.projectId;

    const response = await worker.fetch(
      put(`/api/projects/${projectId}/document`, {
        projectId,
        expectedVersion: created.document.version,
        document: created.document
      }),
      env
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      projectId,
      version: created.document.version
    });

    // The whole point of the split: continuous sync must not grow history.
    const loaded = (await (
      await worker.fetch(
        new Request(`https://example.com/api/projects/${projectId}`),
        env
      )
    ).json()) as ProjectDocument;
    expect(loaded.checkpoints).toHaveLength(
      created.document.checkpoints.length
    );
  });

  it('refuses a document with more revisions than browsers keep', async () => {
    const created = await createProject('Long history');
    const projectId = created.document.projectId;
    const record = created.document.revisions[0]!;
    // Stored unread, a longer list than the newest 500 every browser keeps
    // would break every other browser's collaboration lineage check.
    const response = await worker.fetch(
      put(`/api/projects/${projectId}/document`, {
        projectId,
        expectedVersion: created.document.version,
        document: {
          ...created.document,
          revisions: Array.from({ length: 501 }, (_, index) => ({
            ...record,
            revisionId: `rev_long_${index}`
          }))
        }
      }),
      env
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: '"document" has invalid revision or checkpoint history.'
    });
  });

  // The account no longer normalizes what it stores; the fields it reads
  // itself are refused with a validation error rather than failing on them.
  it.each([
    ['derived', undefined, 'Project document is missing its derived state.'],
    ['assets', undefined, 'Project document has invalid assets.'],
    [
      'assets',
      { a: { artifactId: 7 } },
      'Project document has invalid assets.'
    ],
    [
      'referenceImages',
      { images: 5 },
      'Project document has invalid reference images.'
    ]
  ] as const)(
    'refuses a document whose %s it cannot read, instead of failing',
    async (field, value, error) => {
      const created = await createProject(`Unreadable ${field}`);
      const projectId = created.document.projectId;
      const document: Record<string, unknown> = { ...created.document };
      if (value === undefined) delete document[field];
      else document[field] = value;
      const response = await worker.fetch(
        put(`/api/projects/${projectId}/document`, {
          projectId,
          expectedVersion: created.document.version,
          document
        }),
        env
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error });
    }
  );

  it('fences a document save against the version the account holds', async () => {
    const created = await createProject('Fenced');
    const projectId = created.document.projectId;

    const stale = await worker.fetch(
      put(`/api/projects/${projectId}/document`, {
        projectId,
        expectedVersion: created.document.version + 5,
        document: created.document
      }),
      env
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: 'REVISION_CONFLICT',
      currentVersion: created.document.version
    });
  });

  it('reports each project’s document version in the listing', async () => {
    // The pull side asks "am I behind?" from the listing it already fetches,
    // rather than pulling whole documents to find out.
    const created = await createProject('Versioned');
    await worker.fetch(
      post(`/api/projects/${created.document.projectId}/revisions`, {
        projectId: created.document.projectId,
        reason: 'Manual save',
        expectedVersion: created.document.version,
        document: created.document
      }),
      env
    );

    const listed = (await (
      await worker.fetch(new Request('https://example.com/api/projects'), env)
    ).json()) as { projects: ProjectSummary[] };
    const summary = listed.projects.find(
      (project) => project.projectId === created.document.projectId
    );
    expect(summary?.documentVersion).toBe(created.document.version);
  });

  it('reports personal device sync separately from sharing', async () => {
    // Turning on device sync must never read as permission to invite anyone.
    const { db } = storageAccountingDb();
    const health = (await (
      await worker.fetch(new Request('https://example.com/api/health'), {
        ...env,
        DB: db,
        ARTIFACTS: readyProjectStorageBucket,
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      })
    ).json()) as {
      artifactUploadAccountingReady: boolean;
      documentStorageAccountingReady: boolean;
      projectObjectStorageReady: boolean;
      projectPersonalSyncEnabled: boolean;
      projectMeasurementStorageReady: boolean;
      projectMeasurementSyncEnabled: boolean;
      projectSharingEnabled: boolean;
      projectEditLeasesEnforced: boolean;
    };
    expect(health.artifactUploadAccountingReady).toBe(true);
    expect(health.documentStorageAccountingReady).toBe(true);
    expect(health.projectObjectStorageReady).toBe(true);
    expect(health.projectPersonalSyncEnabled).toBe(true);
    expect(health.projectMeasurementStorageReady).toBe(true);
    expect(health.projectMeasurementSyncEnabled).toBe(true);
    expect(health.projectSharingEnabled).toBe(false);
    expect(health.projectEditLeasesEnforced).toBe(false);
  });

  it('stores measurements through gated read, write, and delete routes', async () => {
    const DB = projectMeasurementRouteDb();
    const routeEnv = {
      ...env,
      DB,
      ARTIFACTS: readyProjectStorageBucket,
      PROJECT_PERSONAL_SYNC_ENABLED: 'true'
    };
    const projectId = 'project_measurement_routes';
    const path = `/api/projects/${projectId}/measurements`;
    const empty = await worker.fetch(
      new Request(`https://example.com${path}`),
      routeEnv
    );
    expect(await empty.json()).toEqual({ revision: 0, record: null });

    const record = {
      projectId,
      version: 1,
      updatedAt: '2026-08-07T16:00:00.000Z',
      measurements: [],
      display: { unit: 'mm', precision: 2, radialDisplay: 'diameter' }
    };
    const written = await worker.fetch(
      put(path, { expectedRevision: 0, record }),
      routeEnv
    );
    expect(written.status).toBe(200);
    await expect(written.json()).resolves.toEqual({ revision: 1, record });

    const deleted = await worker.fetch(
      new Request(`https://example.com${path}`, {
        method: 'DELETE',
        body: JSON.stringify({ expectedRevision: 1 })
      }),
      routeEnv
    );
    expect(deleted.status).toBe(204);
    const after = await worker.fetch(
      new Request(`https://example.com${path}`),
      routeEnv
    );
    await expect(after.json()).resolves.toEqual({ revision: 0, record: null });
  });

  it('keeps measurement routes local-only until migration 0015 is ready', async () => {
    const { db } = storageAccountingDb(
      READY_STORAGE_ACCOUNTING_SCHEMA,
      undefined,
      READY_PROJECT_OBJECT_STORAGE_SCHEMA,
      { ...READY_PROJECT_MEASUREMENT_SCHEMA, erasure_triggers: 1 }
    );
    const response = await worker.fetch(
      new Request(
        'https://example.com/api/projects/project_local/measurements'
      ),
      {
        ...env,
        DB: db,
        ARTIFACTS: readyProjectStorageBucket,
        PROJECT_PERSONAL_SYNC_ENABLED: 'true'
      }
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'MEASUREMENT_SYNC_UNAVAILABLE'
    });
  });

  it('fails project routes closed when the R2 schema is not ready', async () => {
    const { db } = storageAccountingDb(
      READY_STORAGE_ACCOUNTING_SCHEMA,
      undefined,
      {
        project_columns: 0,
        revision_pointer: 0,
        document_objects_table: 0,
        storage_assets_table: 0,
        document_objects_index: 0,
        storage_assets_index: 0,
        pointer_indexes: 0,
        quota_triggers: 0,
        cleanup_claims_ready: 1,
        revision_owner_trigger: 0
      }
    );
    const response = await worker.fetch(
      new Request('https://example.com/api/projects'),
      {
        ...env,
        DB: db,
        ARTIFACTS: readyProjectStorageBucket
      }
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error:
        'Cloud project storage is temporarily unavailable. Projects remain saved on this device.',
      code: 'PROJECT_STORAGE_UNAVAILABLE'
    });
  });

  it.each([
    { trigger_count: 6, cleanup_claims_ready: 1, revision_owner_trigger: 1 },
    { trigger_count: 7, cleanup_claims_ready: 1, revision_owner_trigger: 0 }
  ])(
    'fails D1 project routes closed when a required guard is missing',
    async (schema) => {
      const first = vi.fn(async () => schema);
      const prepare = vi.fn((_sql: string) => ({ first }));
      const response = await worker.fetch(
        new Request('https://example.com/api/projects'),
        {
          ...env,
          ARTIFACTS: undefined,
          DB: { prepare } as unknown as D1Database
        }
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'PROJECT_STORAGE_UNAVAILABLE'
      });
      expect(prepare.mock.calls[0]?.[0]).toContain(
        'project_revision_id_owner_before_insert'
      );
    }
  );

  it('reports an unreadable account document without exposing storage internals', async () => {
    const projectId = 'project_missing_object';
    const prepare = vi.fn((query: string) => {
      const statement = {
        bind() {
          return statement;
        },
        async first() {
          if (query.includes('idx_project_document_objects_project_state')) {
            return READY_PROJECT_OBJECT_STORAGE_SCHEMA;
          }
          if (query.includes('user_id AS owner_user_id')) {
            return { owner_user_id: 'user_beta_dev' };
          }
          if (query.includes('SELECT document_json, document_object_id')) {
            return {
              document_json: '{}',
              document_object_id: 'project_object_missing'
            };
          }
          if (query.includes('FROM project_document_objects')) {
            return {
              object_key: `project-storage/${projectId}/documents/missing.json.gz`,
              checksum_sha256: '0'.repeat(64),
              logical_bytes: 128,
              content_encoding: 'gzip'
            };
          }
          return null;
        }
      };
      return statement;
    });
    const storageError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const response = await worker.fetch(
        new Request(`https://example.com/api/projects/${projectId}`),
        {
          ...env,
          DB: { prepare } as unknown as D1Database,
          PROJECT_STORAGE: {
            put: vi.fn(),
            get: vi.fn(async () => null),
            delete: vi.fn()
          } as unknown as R2Bucket
        }
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error:
          'The account copy of this project is temporarily unavailable. Your work remains saved on this device.',
        code: 'PROJECT_DOCUMENT_UNAVAILABLE'
      });
      expect(storageError).toHaveBeenCalledWith(
        'Project document storage unavailable.',
        'GET',
        `/api/projects/${projectId}`,
        expect.objectContaining({ name: 'ProjectObjectStorageError' })
      );
    } finally {
      storageError.mockRestore();
    }
  });

  it('keeps sharing routes closed while personal sync is on', async () => {
    const created = await createProject('Still Private');
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${created.project.projectId}/sharing`
      ),
      { ...env, PROJECT_PERSONAL_SYNC_ENABLED: 'true' }
    );
    expect(response.status).toBe(501);
    expect(await response.json()).toMatchObject({ code: 'FEATURE_DISABLED' });
  });

  it('refuses a document save whose body disagrees with the url', async () => {
    const created = await createProject('Mismatched');
    const other = await createProject('Other');
    const response = await worker.fetch(
      put(`/api/projects/${created.document.projectId}/document`, {
        projectId: other.document.projectId,
        expectedVersion: created.document.version,
        document: other.document
      }),
      env
    );
    expect(response.status).toBe(400);
  });

  it('logs route context for unhandled API errors without exposing internals', async () => {
    const failure = new Error('D1 schema mismatch');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const response = await worker.fetch(
        new Request('https://example.com/api/projects?status=active'),
        {
          ...env,
          ARTIFACTS: readyProjectStorageBucket,
          DB: {
            prepare(query: string) {
              if (
                query.includes('idx_project_document_objects_project_state')
              ) {
                return {
                  first: async () => READY_PROJECT_OBJECT_STORAGE_SCHEMA
                };
              }
              throw failure;
            }
          }
        } as never
      );

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Internal error' });
      expect(errorSpy).toHaveBeenCalledWith('Unhandled API error.', {
        method: 'GET',
        pathname: '/api/projects',
        errorName: 'Error'
      });
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
        failure.message
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('save-state history routes', () => {
  /** A project with two explicit saves, the second holding a box. */
  async function projectWithTwoSaves() {
    const created = await createProject('History Test');
    const projectId = created.project.projectId;
    const first = (await (
      await worker.fetch(
        post(`/api/projects/${projectId}/revisions`, {
          projectId,
          reason: 'First save',
          expectedVersion: created.document.version,
          document: created.document
        }),
        env
      )
    ).json()) as ProjectDocument;
    const boxed = addPrimitiveFeature(first, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 10, depth: 10, height: 10 }
    });
    const second = (await (
      await worker.fetch(
        post(`/api/projects/${projectId}/revisions`, {
          projectId,
          reason: 'Second save',
          expectedVersion: first.version,
          document: boxed
        }),
        env
      )
    ).json()) as ProjectDocument;
    return { projectId, first, second };
  }

  it('lists a project\u2019s saves and serves the model of one', async () => {
    const { projectId, first } = await projectWithTwoSaves();

    const listed = (await (
      await worker.fetch(
        new Request(`https://example.com/api/projects/${projectId}/revisions`),
        env
      )
    ).json()) as ListRevisionsResponse;
    expect(listed.revisions.map((revision) => revision.reason)).toEqual([
      'Second save',
      'First save'
    ]);

    const revisionId = first.revisions.at(-1)!.revisionId;
    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${projectId}/revisions/${revisionId}`
      ),
      env
    );
    expect(response.status).toBe(200);
    // The older model, not whatever the project holds now.
    expect(((await response.json()) as ProjectDocument).featureOrder).toEqual(
      []
    );
  });

  it('answers 404 for a save it no longer stores', async () => {
    const { projectId } = await projectWithTwoSaves();

    const response = await worker.fetch(
      new Request(
        `https://example.com/api/projects/${projectId}/revisions/rev_pruned`
      ),
      env
    );
    // Retention drops stored documents while the checkpoints naming them live
    // on inside projects, so asking for a gone one is ordinary, not a fault.
    expect(response.status).toBe(404);
  });

  it('branches a named save into a new project', async () => {
    const { projectId, first } = await projectWithTwoSaves();
    const revisionId = first.revisions.at(-1)!.revisionId;

    const response = await worker.fetch(
      post(`/api/projects/${projectId}/duplicate`, { revisionId }),
      env
    );
    expect(response.status).toBe(201);
    const branch = (await response.json()) as CreateProjectResponse;
    expect(branch.document.featureOrder).toEqual([]);
    expect(branch.document.branchedFrom?.revisionId).toBe(revisionId);
    expect(branch.project.projectId).not.toBe(projectId);
  });

  it('refuses to branch a save that is not stored', async () => {
    const { projectId } = await projectWithTwoSaves();

    const response = await worker.fetch(
      post(`/api/projects/${projectId}/duplicate`, {
        revisionId: 'rev_pruned'
      }),
      env
    );
    expect(response.status).toBe(404);
    expect((await response.json()) as { code?: string }).toMatchObject({
      code: 'REVISION_NOT_FOUND'
    });
  });
});

describe('Glimpse cloud consent authentication boundary', () => {
  it('does not expose account permission to unauthenticated callers', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/glimpse/account-consent'),
      {
        ...env,
        AUTH_MODE: 'email-code',
        DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) }
      } as never
    );
    expect(response.status).toBe(401);
  });
  it('rejects cross-origin account consent changes before reading or writing account data', async () => {
    const response = await worker.fetch(
      new Request('https://example.com/api/glimpse/account-consent', {
        method: 'POST',
        headers: {
          Origin: 'https://other.example',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ enabled: true, version: 2 })
      }),
      env
    );
    expect(response.status).toBe(403);
  });
});
