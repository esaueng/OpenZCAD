/**
 * A live local agent's consent on encrypted projects (roadmap L21 slice B5,
 * owner decision D3): its own records, table (migration 0086) and route,
 * apart from the assistant's (`e2ee-assistant-consent.test.ts`). Allowing or
 * revoking one never replaces or re-prompts the other.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/web/worker/index';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import {
  createProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  encodeAssistantConsent,
  encodeLiveAgentConsent,
  macAssistantConsent,
  macLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  ASSISTANT_CONSENT_COPY_VERSION,
  CONSENTED_ASSISTANT_PROPOSAL_PATH,
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE,
  LIVE_AGENT_CONSENTS_ROUTE,
  assistantConsentVersion as rawAssistantConsentVersion,
  DEFAULT_APP_SETTINGS,
  ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
  assistantConsentRoute,
  toUserId
} from '@openzcad/shared';
import {
  seedRecordSigner,
  signRecordWrite,
  headCommitment
} from './support/account-record-writes';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const GENERATION = '1'.repeat(32);
const choiceSequence = (sequence: number) =>
  sequence < 0x7fffffff ? sequence + 1 : sequence;
const assistantConsentVersion = (
  value: Parameters<typeof rawAssistantConsentVersion>[0]
) =>
  rawAssistantConsentVersion({
    ...value,
    sequence: choiceSequence(value.sequence),
    consentGeneration: GENERATION
  });
const consentFixtures = new Map<
  string,
  {
    db: ReturnType<typeof migratedDatabase>;
    signers: Map<string, Awaited<ReturnType<typeof seedRecordSigner>>>;
    call: (
      method: string,
      path: string,
      options: { body?: unknown; user?: string }
    ) => Promise<Response>;
  }
>();
async function signedConsentBody(
  projectId: string,
  userId: string,
  kind: 'assistant' | 'live-agent',
  record: Uint8Array,
  recordMac: Uint8Array
) {
  const fixture = consentFixtures.get(projectId)!;
  const path = `/api/e2ee/${kind === 'assistant' ? 'assistant' : 'live-agent'}-consents/${projectId}`;
  const signer = fixture.signers.get(userId)!;
  const signed = async (bytes: Uint8Array, mac: Uint8Array) => ({
    record: toBase64Url(bytes),
    recordMac: toBase64Url(mac),
    recordSignature: await signRecordWrite(signer, {
      userId,
      record: kind === 'assistant' ? 'assistant-consent' : 'live-agent-consent',
      content: bytes,
      mac,
      expectedRevision: 0,
      accountKeyCommitment: headCommitment(fixture.db, userId)
    })
  });
  const table =
    kind === 'assistant'
      ? 'e2ee_assistant_consents'
      : 'e2ee_live_agent_consents';
  if (
    fixture.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(table) &&
    !fixture.db
      .prepare(`SELECT 1 FROM ${table} WHERE user_id=? AND project_id=?`)
      .get(userId, projectId)
  ) {
    const bytes = (
      kind === 'assistant' ? encodeAssistantConsent : encodeLiveAgentConsent
    )({
      userId,
      projectId,
      allowed: false,
      route: '',
      copyVersion: 1,
      sequence: 1,
      consentGeneration: GENERATION,
      previousConsentGeneration: 'legacy'
    });
    await fixture.call('PUT', path, {
      user: userId,
      body: await signed(
        bytes,
        await (
          kind === 'assistant' ? macAssistantConsent : macLiveAgentConsent
        )(ACCOUNT_KEY, bytes)
      )
    });
  }
  return signed(record, recordMac);
}
const OWNER = toUserId('user_beta_dev');
const MEMBER = toUserId('user_member');
const STRANGER = toUserId('user_stranger');
const ACCOUNT_KEY = new Uint8Array(32).fill(9);
const FLAGS_ON = {
  E2EE_KEYS_ENABLED: 'true',
  E2EE_PROJECTS_ENABLED: 'true'
};
const PROVIDER_REPLY =
  'data: {"type":"response.output_text.done","text":"{}"}\n\n' +
  'data: {"type":"response.completed"}\n\n';
const ASSISTANT_ROUTE = assistantConsentRoute({
  source: 'deployment',
  provider: 'openrouter',
  model: 'openai/gpt-5.6-sol',
  endpoint: 'https://openrouter.ai/api/v1/responses'
});

async function seed(
  extraEnv: Record<string, unknown> = {},
  { dropAgentConsents = false } = {}
) {
  const db = migratedDatabase();
  if (dropAgentConsents) db.exec('DROP TABLE e2ee_live_agent_consents');
  for (const user of [OWNER, MEMBER, STRANGER]) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(user, `${user}@example.test`, '2026-10-24T00:00:00.000Z');
    // The assistant switched on with the deployment's key.
    const settings = structuredClone(DEFAULT_APP_SETTINGS);
    settings.assistant.enabled = true;
    db.prepare(
      'INSERT INTO user_settings (user_id, settings_json, revision, updated_at) VALUES (?, ?, 1, ?)'
    ).run(user, JSON.stringify(settings), '2026-10-24T00:00:00.000Z');
    // The account answered the built-in assistant's opt-in with "Use AI".
    db.prepare(
      'INSERT INTO ai_data_consents (user_id, consent, copy_version, updated_at) VALUES (?, ?, ?, ?)'
    ).run(user, 'allowed', BUILT_IN_ASSISTANT_CONSENT_VERSION, 1);
  }
  const service = new D1R2PersistenceService({
    DB: sqliteD1(db),
    PROJECT_SHARING_ENABLED: 'true'
  });
  const create = async (name: string) =>
    (
      await service.createProject(OWNER, {
        name,
        initialDocument: withoutDerivedProjection(
          createProjectDocument(name, OWNER)
        )
      })
    ).document;
  const encrypted = await create('Secret bracket');
  const plaintext = await create('Plain bracket');
  db.prepare(
    `INSERT INTO project_members
       (project_id, user_id, role, added_by_user_id, created_at, updated_at)
     VALUES (?, ?, 'editor', ?, 1, 1)`
  ).run(encrypted.projectId, MEMBER, OWNER);
  db.prepare(
    'UPDATE projects SET storage_format = 2, document_json = ? WHERE id = ?'
  ).run('e2ee-v1:not-a-document', encrypted.projectId);
  const bucket = {
    put: vi.fn(async () => undefined),
    get: vi.fn(async () => null),
    head: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
    list: vi.fn(async () => ({ objects: [], truncated: false }))
  };
  const env = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: sqliteD1(db),
    OPENROUTER_API_KEY: 'test-key',
    AI_PROVIDER: 'openrouter',
    AI_MODEL: 'openai/gpt-5.6-sol',
    PROJECT_SHARING_ENABLED: 'true',
    PROJECT_STORAGE: bucket,
    ARTIFACTS: bucket,
    PROJECT_ROOM: {
      getByName: vi.fn(() => ({
        fetch: async () => new Response('{"ok":true}', { status: 200 })
      }))
    },
    ...extraEnv
  };
  const call = (
    method: string,
    path: string,
    options: { body?: unknown; user?: string } = {}
  ) => {
    const headers = new Headers();
    if (options.user) headers.set('x-openzcad-development-user', options.user);
    if (options.body !== undefined)
      headers.set('content-type', 'application/json');
    return worker.fetch(
      new Request(`https://example.com${path}`, {
        method,
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) })
      }),
      env as never
    );
  };
  const signers = new Map<
    string,
    Awaited<ReturnType<typeof seedRecordSigner>>
  >();
  for (const id of [OWNER, MEMBER, STRANGER])
    signers.set(id, await seedRecordSigner(db, id));
  for (const id of [encrypted.projectId, plaintext.projectId])
    consentFixtures.set(id, { db, signers, call });
  return {
    db,
    env,
    call,
    projectId: encrypted.projectId,
    plaintextId: plaintext.projectId,
    service
  };
}

function proposal(projectId: string) {
  return {
    prompt: 'Make it thicker',
    digest: {
      schemaVersion: 1,
      projectId,
      name: 'x',
      units: 'mm',
      version: 1,
      parameters: [],
      features: [],
      warnings: []
    }
  };
}

function consentedProposal(
  projectId: string,
  sequence: number,
  endpoint?: string
) {
  const route = assistantConsentRoute({
    source: 'deployment',
    provider: 'openrouter',
    model: 'openai/gpt-5.6-sol',
    endpoint: endpoint ?? 'https://openrouter.ai/api/v1/responses'
  });
  return {
    ...proposal(projectId),
    expectedConsent: assistantConsentVersion({
      route,
      sequence,
      copyVersion: ASSISTANT_CONSENT_COPY_VERSION
    })
  };
}

async function assistantBody(
  projectId: string,
  sequence: number,
  allowed = true
) {
  const record = encodeAssistantConsent({
    userId: String(OWNER),
    projectId,
    allowed,
    copyVersion: ASSISTANT_CONSENT_COPY_VERSION,
    route: allowed ? ASSISTANT_ROUTE : '',
    sequence: choiceSequence(sequence),
    consentGeneration: GENERATION,
    previousConsentGeneration: 'legacy'
  });
  return signedConsentBody(
    projectId,
    String(OWNER),
    'assistant',
    record,
    await macAssistantConsent(ACCOUNT_KEY, record)
  );
}

async function agentBody(
  projectId: string,
  sequence: number,
  { allowed = true, userId = String(OWNER) } = {}
) {
  const record = encodeLiveAgentConsent({
    userId,
    projectId,
    allowed,
    copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
    route: allowed ? LIVE_AGENT_CONSENT_ROUTE : '',
    sequence: choiceSequence(sequence),
    consentGeneration: GENERATION,
    previousConsentGeneration: 'legacy'
  });
  return signedConsentBody(
    projectId,
    userId,
    'live-agent',
    record,
    await macLiveAgentConsent(ACCOUNT_KEY, record)
  );
}

const codeOf = async (response: Response) =>
  ((await response.json()) as { code?: string }).code;

let provider: { mockRestore(): void } | undefined;
function stubProvider() {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(PROVIDER_REPLY, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
  );
  provider = spy;
  return spy;
}

afterEach(() => {
  provider?.mockRestore();
});

describe('live agent consent on encrypted projects (L21 B5)', () => {
  it('migration 0086 applies on the existing schema and leaves the assistant’s rows alone', () => {
    const dir = new URL('../apps/web/migrations/', import.meta.url);
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const index = files.indexOf('0086_e2ee_live_agent_consents.sql');
    expect(index).toBeGreaterThan(0);
    expect(files[index - 1]).toBe('0085_e2ee_pending_blob_budget.sql');
    const db = new DatabaseSync(':memory:');
    for (const file of files.slice(0, index))
      db.exec(readFileSync(new URL(file, dir), 'utf8'));
    // An account with an assistant consent, as production holds them.
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(OWNER, 'owner@example.test', 'now');
    db.prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at,
                             storage_format)
       VALUES ('proj_1', ?, 'p', 'e2ee-v1:x', 1, 2)`
    ).run(OWNER);
    db.prepare(
      `INSERT INTO e2ee_assistant_consents
         (user_id, project_id, allowed, copy_version, route, record,
          record_mac, sequence, updated_at)
       VALUES (?, 'proj_1', 1, 4, 'r', 'x', ?, 7, 'now')`
    ).run(OWNER, 'A'.repeat(43));
    const before = db.prepare('SELECT * FROM e2ee_assistant_consents').all();
    db.exec(readFileSync(new URL(files[index]!, dir), 'utf8'));
    expect(db.prepare('SELECT * FROM e2ee_assistant_consents').all()).toEqual(
      before
    );
    expect(
      db
        .prepare(
          "SELECT name FROM pragma_table_info('e2ee_live_agent_consents') ORDER BY cid"
        )
        .all()
        .map((row) => row.name)
    ).toEqual([
      'user_id',
      'project_id',
      'allowed',
      'copy_version',
      'route',
      'record',
      'record_mac',
      'sequence',
      'updated_at',
      'revoked_at'
    ]);
    // Its own triggers: a stored consent never moves backwards.
    db.prepare(
      `INSERT INTO e2ee_live_agent_consents
         (user_id, project_id, allowed, copy_version, route, record,
          record_mac, sequence, updated_at)
       VALUES (?, 'proj_1', 1, 1, 'local-agent|v1', 'x', ?, 2, 'now')`
    ).run(OWNER, 'A'.repeat(43));
    expect(() =>
      db
        .prepare(
          'UPDATE e2ee_live_agent_consents SET sequence = 1 WHERE user_id = ?'
        )
        .run(OWNER)
    ).toThrow(/E2EE_LIVE_AGENT_CONSENT_SEQUENCE/);
    // The cascade from the project, as the assistant's table has.
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare("DELETE FROM projects WHERE id = 'proj_1'").run();
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM e2ee_live_agent_consents').get()
    ).toEqual({ n: 0 });
  });

  it('keeps the two consents apart: allowing or revoking one leaves the other', async () => {
    const { call, db, projectId } = await seed(FLAGS_ON);
    const upstream = stubProvider();
    const agentPath = `${LIVE_AGENT_CONSENTS_ROUTE}/${projectId}`;
    const assistantPath = `/api/e2ee/assistant-consents/${projectId}`;
    const assistantSends = async (sequence: number) => {
      const response = await call('POST', CONSENTED_ASSISTANT_PROPOSAL_PATH, {
        body: consentedProposal(projectId, sequence)
      });
      await response.text();
      return response.status;
    };

    // The assistant allowed at sequence 1, then the agent at its own 1.
    expect(
      (
        await call('PUT', assistantPath, {
          body: await assistantBody(projectId, 1)
        })
      ).status
    ).toBe(200);
    const allowed = await call('PUT', agentPath, {
      body: await agentBody(projectId, 1)
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({
      consent: {
        projectId,
        allowed: true,
        route: LIVE_AGENT_CONSENT_ROUTE,
        sequence: 2
      }
    });
    // The assistant's record is unchanged and still honoured.
    expect(
      (await (await call('GET', assistantPath)).json()) as unknown
    ).toMatchObject({
      consent: { allowed: true, route: ASSISTANT_ROUTE, sequence: 2 }
    });
    expect(await assistantSends(1)).toBe(200);

    // Revoking the agent leaves the assistant allowed.
    expect(
      (
        await call('PUT', agentPath, {
          body: await agentBody(projectId, 2, { allowed: false })
        })
      ).status
    ).toBe(200);
    expect(await assistantSends(1)).toBe(200);

    // Allowing the agent again, then revoking the assistant, leaves the
    // agent's record allowed.
    await call('PUT', agentPath, { body: await agentBody(projectId, 3) });
    await call('PUT', assistantPath, {
      body: await assistantBody(projectId, 2, false)
    });
    const refused = await call('POST', CONSENTED_ASSISTANT_PROPOSAL_PATH, {
      body: consentedProposal(projectId, 2)
    });
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe(
      ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE
    );
    expect(
      (await (await call('GET', agentPath)).json()) as unknown
    ).toMatchObject({
      consent: { allowed: true, sequence: 4, revokedAt: null }
    });
    expect(
      db
        .prepare(
          `SELECT
             (SELECT sequence FROM e2ee_assistant_consents) AS assistant,
             (SELECT sequence FROM e2ee_live_agent_consents) AS agent`
        )
        .get()
    ).toEqual({ assistant: 3, agent: 4 });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('accepts rising choices through the common ceiling for both kinds', async () => {
    const { call, projectId } = await seed(FLAGS_ON);
    for (const [path, body] of [
      [LIVE_AGENT_CONSENTS_ROUTE, agentBody],
      ['/api/e2ee/assistant-consents', assistantBody]
    ] as const) {
      const put = async (n: number) =>
        (
          await call('PUT', path + '/' + projectId, {
            body: await body(projectId, n)
          })
        ).status;
      expect(await put(2 ** 31)).toBe(400);
      expect(await put(100_000)).toBe(200);
      expect(await put(2 ** 31 - 1)).toBe(200);
      expect(await put(2 ** 31 - 1)).toBe(409);
      expect(await put(2 ** 31)).toBe(400);
    }
  });

  it('stores only its own kind, for the caller’s own project, moving forward', async () => {
    const { call, projectId, plaintextId } = await seed(FLAGS_ON);
    const agentPath = `${LIVE_AGENT_CONSENTS_ROUTE}/${projectId}`;
    // An assistant record is not an agent record, and the reverse.
    const crossed = await call('PUT', agentPath, {
      body: await assistantBody(projectId, 1)
    });
    expect(crossed.status).toBe(400);
    expect(
      (
        await call('PUT', `/api/e2ee/assistant-consents/${projectId}`, {
          body: await agentBody(projectId, 1)
        })
      ).status
    ).toBe(400);
    // Another account's record, a plaintext project, a stranger.
    expect(
      (
        await call('PUT', agentPath, {
          body: await agentBody(projectId, 1, { userId: MEMBER })
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call('PUT', `${LIVE_AGENT_CONSENTS_ROUTE}/${plaintextId}`, {
          body: await agentBody(plaintextId, 1)
        })
      ).status
    ).toBe(404);
    expect(
      (
        await call('PUT', agentPath, {
          body: await agentBody(projectId, 1, { userId: STRANGER }),
          user: STRANGER
        })
      ).status
    ).toBe(404);
    // A member stores its own.
    expect(
      (
        await call('PUT', agentPath, {
          body: await agentBody(projectId, 1, { userId: MEMBER }),
          user: MEMBER
        })
      ).status
    ).toBe(200);
    // A replay cannot undo a revocation.
    await call('PUT', agentPath, { body: await agentBody(projectId, 1) });
    await call('PUT', agentPath, {
      body: await agentBody(projectId, 2, { allowed: false })
    });
    const replay = await call('PUT', agentPath, {
      body: await agentBody(projectId, 1)
    });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({
      code: 'E2EE_LIVE_AGENT_CONSENT_STALE',
      consent: { allowed: false, sequence: 3 }
    });
    // Its list is its own; no members listing.
    const mine = (await (
      await call('GET', LIVE_AGENT_CONSENTS_ROUTE)
    ).json()) as { consents: { projectId: string }[] };
    expect(mine.consents).toEqual([expect.objectContaining({ projectId })]);
    expect(
      (await (
        await call('GET', '/api/e2ee/assistant-consents')
      ).json()) as unknown
    ).toMatchObject({ consents: [{ allowed: false, sequence: 1 }] });
    expect((await call('GET', `${agentPath}/members`)).status).toBe(404);
  });

  it('is closed without the flag, and 503 until migration 0086 is in', async () => {
    const closed = await seed({ E2EE_KEYS_ENABLED: 'true' });
    expect((await closed.call('GET', LIVE_AGENT_CONSENTS_ROUTE)).status).toBe(
      501
    );
    const { call, projectId } = await seed(FLAGS_ON, {
      dropAgentConsents: true
    });
    const route = await call(
      'PUT',
      `${LIVE_AGENT_CONSENTS_ROUTE}/${projectId}`,
      { body: await agentBody(projectId, 1) }
    );
    expect(route.status).toBe(503);
    expect(await codeOf(route)).toBe('E2EE_UNAVAILABLE');
    // The assistant's consent still works, and erasure too.
    expect(
      (
        await call('PUT', `/api/e2ee/assistant-consents/${projectId}`, {
          body: await assistantBody(projectId, 1)
        })
      ).status
    ).toBe(200);
    expect(
      (
        await call('POST', '/api/account/delete-data', {
          body: {
            scope: 'profile',
            confirmation: 'DELETE CLOUD PROFILE',
            acknowledgedEncryptedProjectCount: 1
          }
        })
      ).status
    ).toBe(200);
  });

  it('erases the agent’s consents with the profile and with the project', async () => {
    const { call, db, projectId } = await seed(FLAGS_ON);
    const agentPath = `${LIVE_AGENT_CONSENTS_ROUTE}/${projectId}`;
    await call('PUT', agentPath, { body: await agentBody(projectId, 1) });
    await call('PUT', agentPath, {
      body: await agentBody(projectId, 1, { userId: MEMBER }),
      user: MEMBER
    });
    const count = () =>
      (
        db
          .prepare('SELECT COUNT(*) AS n FROM e2ee_live_agent_consents')
          .get() as { n: number }
      ).n;
    expect(count()).toBe(2);
    expect(
      (
        await call('POST', '/api/account/delete-data', {
          body: {
            scope: 'profile',
            confirmation: 'DELETE CLOUD PROFILE',
            acknowledgedEncryptedProjectCount: 1
          },
          user: MEMBER
        })
      ).status
    ).toBe(200);
    expect(count()).toBe(1);
    db.prepare(
      'INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, ?, 1, 1)'
    ).run(STRANGER, 'profile');
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_live_agent_consents
             (user_id, project_id, allowed, copy_version, route, record,
              record_mac, sequence, updated_at)
           VALUES (?, ?, 1, 1, 'r', 'x', ?, 1, 'now')`
        )
        .run(STRANGER, projectId, 'A'.repeat(43))
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    expect(
      (
        await call('POST', '/api/account/delete-data', {
          body: { scope: 'projects', confirmation: 'DELETE CLOUD PROJECTS' }
        })
      ).status
    ).toBe(200);
    expect(count()).toBe(0);
  });
});
