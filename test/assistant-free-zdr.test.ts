import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  DEFAULT_APP_SETTINGS,
  toUserId,
  type AppSettings
} from '@openzcad/shared';
import {
  freeMonthlyCostCeilingMicroUsd,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import worker from '../apps/web/worker/index';
import { acquireAssistantPermit } from '../apps/web/worker/assistantRateLimit';
import {
  assistantCreditCost,
  settleAssistantAttempt
} from '../apps/web/worker/assistantCredits';
import { saveAssistantCredential } from '../apps/web/worker/settings';
import { d1Database, migratedDatabase } from './d1-sqlite';

/**
 * Free on the official deployments takes the same zero-data-retention
 * route as Premium (primary, fallback, pinning, retry), under its own
 * hidden spend ceiling, and every built-in request needs the account's
 * one-time opt-in. Self-hosted deployments without the route keep the
 * free model, and a personal key keeps its own route.
 */

let sqlite: DatabaseSync | undefined;
afterEach(() => {
  sqlite?.close();
  sqlite = undefined;
  vi.unstubAllGlobals();
});

const TOKEN = 'free-zdr-session';
const USER = 'user_free_zdr';
const EMAIL = 'free@example.com';
const PREMIUM = 'premium@example.com';

const ZDR_VARS = {
  AI_ZDR_MODEL: 'thinkingmachines/inkling-2-mini',
  AI_ZDR_PROVIDER_ORDER: 'primeintellect/flex',
  AI_ZDR_FALLBACK_MODEL: 'minimax/minimax-m3.1-flash',
  AI_ZDR_FALLBACK_PROVIDER_ORDER: 'inferact-vllm/nvfp4'
};
const LEGACY_VARS = {
  AI_PREMIUM_MODEL: 'thinkingmachines/inkling-2-mini',
  AI_PREMIUM_PROVIDER_ORDER: 'primeintellect/flex',
  AI_PREMIUM_FALLBACK_MODEL: 'minimax/minimax-m3.1-flash',
  AI_PREMIUM_FALLBACK_PROVIDER_ORDER: 'inferact-vllm/nvfp4'
};
/** A self-hosted deployment on the free Nemotron route, as before. */
const SELF_HOSTED_VARS = {
  AI_MODEL: 'nvidia/nemotron-3.5-super-vl:free',
  AI_DEPLOYMENT_FREE_ENABLED: 'true'
};

const digest = {
  schemaVersion: 3,
  projectId: 'proj_free_zdr',
  name: 'Bracket',
  units: 'mm',
  version: 1,
  parameters: [],
  features: [],
  warnings: []
};

const REPLY = JSON.stringify({
  replyKind: 'message',
  proposal: null,
  questions: null,
  message: 'Ready.',
  readings: null
});

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

function setup(
  vars: Record<string, string>,
  options: {
    email?: string;
    consent?: Partial<AppSettings['assistant']>;
    personal?: boolean;
  } = {}
) {
  sqlite = migratedDatabase();
  sqlite
    .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
    .run(USER, options.email ?? EMAIL, '2026-11-01T00:00:00.000Z');
  sqlite
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(
      createHash('sha256').update(TOKEN).digest('hex'),
      USER,
      Math.floor(Date.now() / 1_000),
      Math.floor(Date.now() / 1_000) + 86_400
    );
  const settings = structuredClone(DEFAULT_APP_SETTINGS);
  settings.assistant.enabled = true;
  Object.assign(
    settings.assistant,
    options.consent ?? {
      dataConsent: 'allowed',
      dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION
    }
  );
  if (options.personal) {
    settings.assistant.credentialSource = 'personal';
    settings.assistant.provider = 'openrouter';
    settings.assistant.model = 'openai/gpt-6-luna';
  }
  sqlite
    .prepare(
      'INSERT INTO user_settings (user_id, settings_json, revision, updated_at) VALUES (?, ?, 1, ?)'
    )
    .run(USER, JSON.stringify(settings), '2026-11-01T00:00:00.000Z');
  const sent: Sent[] = [];
  let respond: (url: string) => Response = () =>
    new Response(
      `data: ${JSON.stringify({
        type: 'response.completed',
        response: { id: 'resp_1', status: 'completed', output_text: REPLY }
      })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } }
    );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const target =
        url instanceof Request
          ? url.url
          : url instanceof URL
            ? url.href
            : url;
      sent.push({
        url: target,
        body: JSON.parse(init?.body as string) as Record<string, unknown>
      });
      return respond(target);
    })
  );
  const env = {
    ENVIRONMENT: 'beta' as const,
    AUTH_MODE: 'email-code' as const,
    DB: d1Database(sqlite),
    AI_IDENTITY_PEPPER: 'free-zdr-pepper',
    AI_PROVIDER: 'openrouter' as const,
    OPENROUTER_API_KEY: 'deployment-key',
    PREMIUM_USER_EMAILS: PREMIUM,
    SETTINGS_ENCRYPTION_KEY: btoa(
      String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))
    ),
    ...vars
  };
  const ready = options.personal
    ? saveAssistantCredential(toUserId(USER), 'sk-personal-key', env)
    : Promise.resolve();
  const post = async (query = '', retryAttempt: 0 | 1 = 0) => {
    await ready;
    return worker.fetch(
      new Request(`https://example.com/api/assistant/proposals${query}`, {
        method: 'POST',
        headers: {
          cookie: `__Host-openzcad_session=${TOKEN}`,
          'cf-connecting-ip': '203.0.113.47'
        },
        body: JSON.stringify({ prompt: 'Make a box', retryAttempt, digest })
      }),
      env
    );
  };
  return {
    env,
    sent,
    post,
    failWith(status: number) {
      respond = () => new Response('upstream down', { status });
    },
    succeed(chat: boolean) {
      respond = (url) =>
        chat || url.endsWith('/chat/completions')
          ? Response.json({
              choices: [{ finish_reason: 'stop', message: { content: REPLY } }],
              usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0001 }
            })
          : new Response(
              `data: ${JSON.stringify({
                type: 'response.completed',
                response: {
                  id: 'resp_1',
                  status: 'completed',
                  output_text: REPLY
                }
              })}\n\n`,
              { headers: { 'content-type': 'text/event-stream' } }
            );
    }
  };
}

const ZDR_PRIMARY = {
  order: ['primeintellect/flex'],
  allow_fallbacks: false,
  zdr: true,
  data_collection: 'deny',
  require_parameters: true,
  max_price: { prompt: 0.1, completion: 0.4 }
};
const ZDR_FALLBACK = { ...ZDR_PRIMARY, order: ['inferact-vllm/nvfp4'] };

describe('Free on the zero-data-retention route', () => {
  it.each([
    ['AI_ZDR_* names', ZDR_VARS],
    ['the older AI_PREMIUM_* names', LEGACY_VARS],
    // A Worker deployed by #2519 still carries the free route's switches
    // beside the old names: Free must take the ZDR route anyway.
    [
      'the older names beside the free route',
      { ...LEGACY_VARS, ...SELF_HOSTED_VARS }
    ]
  ])(
    'sends a Free request, and its provider retry, pinned with ZDR (%s)',
    async (_label, vars) => {
      const route = setup(vars);
      const first = await route.post();
      expect(first.status, await first.clone().text()).toBe(200);
      const requestId = first.headers.get('x-openzcad-request-id')!;
      await first.text();
      expect(route.sent).toHaveLength(1);
      expect(route.sent[0]!.url).toBe('https://openrouter.ai/api/v1/responses');
      expect(route.sent[0]!.body).toMatchObject({
        model: 'thinkingmachines/inkling-2-mini',
        provider: ZDR_PRIMARY
      });
      // The status every plan reads names the same route.
      const status = await worker.fetch(
        new Request('https://example.com/api/assistant/status', {
          headers: { cookie: `__Host-openzcad_session=${TOKEN}` }
        }),
        route.env
      );
      expect(await status.json()).toMatchObject({
        source: 'deployment',
        model: 'thinkingmachines/inkling-2-mini',
        zeroDataRetention: true,
        credits: { plan: 'free', total: 25 }
      });
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    }
  );

  it('retries a provider failure on the fallback, still pinned with ZDR', async () => {
    const route = setup(ZDR_VARS);
    route.failWith(500);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first = await route.post();
    const requestId =
      first.headers.get('x-openzcad-request-id') ??
      ((await first.clone().json()) as { requestId?: string }).requestId!;
    await first.text();
    route.succeed(true);
    const retry = await route.post(
      `?retryOf=${requestId}&retryReason=provider`,
      1
    );
    expect(retry.status, await retry.clone().text()).toBe(200);
    await retry.text();
    const last = route.sent.at(-1)!;
    expect(last.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(last.body).toMatchObject({
      model: 'minimax/minimax-m3.1-flash',
      provider: ZDR_FALLBACK
    });
    // No request of this message reached a route without ZDR.
    for (const call of route.sent) {
      expect(call.body.provider).toMatchObject({
        zdr: true,
        data_collection: 'deny',
        allow_fallbacks: false
      });
    }
  });

  it('refuses every plan when the route cannot be honored, never falling back', async () => {
    const route = setup({
      ...SELF_HOSTED_VARS,
      ...ZDR_VARS,
      AI_ZDR_PROVIDER_ORDER: 'primeintellect/flex, deepinfra'
    });
    const response = await route.post();
    expect(response.status).toBe(503);
    expect(route.sent).toEqual([]);
  });

  it('keeps a self-hosted deployment without the route on its free model', async () => {
    const route = setup(SELF_HOSTED_VARS);
    const response = await route.post();
    expect(response.status, await response.clone().text()).toBe(200);
    await response.text();
    expect(route.sent[0]!.body.model).toBe('nvidia/nemotron-3.5-super-vl:free');
    expect(route.sent[0]!.body.provider).not.toHaveProperty('zdr');
  });

  it('leaves a personal key on its own route, without the opt-in', async () => {
    const route = setup(ZDR_VARS, {
      personal: true,
      consent: { dataConsent: 'unasked', dataConsentVersion: 0 }
    });
    const response = await route.post();
    expect(response.status, await response.clone().text()).toBe(200);
    await response.text();
    expect(route.sent[0]!.body.model).toBe('openai/gpt-6-luna');
    expect(route.sent[0]!.body.provider).not.toHaveProperty('zdr');
  });
});

describe('the built-in assistant’s opt-in, on the server', () => {
  it.each([
    ['never asked', { dataConsent: 'unasked' as const, dataConsentVersion: 0 }],
    [
      'declined',
      {
        dataConsent: 'declined' as const,
        dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION
      }
    ],
    [
      'allowed to an older copy',
      {
        dataConsent: 'allowed' as const,
        dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION - 1
      }
    ],
    // Settings saved by a client that predates the opt-in.
    ['missing from older settings', {}]
  ])('refuses an account whose opt-in is %s', async (_label, consent) => {
    const route = setup(ZDR_VARS, {
      consent: {
        dataConsent: undefined,
        dataConsentVersion: undefined,
        ...consent
      }
    });
    if (Object.keys(consent).length === 0) {
      // Strip the fields, as an older client's save leaves them.
      const row = sqlite!
        .prepare('SELECT settings_json FROM user_settings WHERE user_id = ?')
        .get(USER) as { settings_json: string };
      const stored = JSON.parse(row.settings_json) as AppSettings;
      const {
        dataConsent: _c,
        dataConsentVersion: _v,
        ...older
      } = stored.assistant;
      sqlite!
        .prepare('UPDATE user_settings SET settings_json = ? WHERE user_id = ?')
        .run(JSON.stringify({ ...stored, assistant: older }), USER);
    }
    const response = await route.post();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    });
    // Nothing reached the provider, and nothing was charged.
    expect(route.sent).toEqual([]);
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_credit_requests').get()
    ).toEqual({ n: 0 });
  });

  it('lets the account change its answer through its settings', async () => {
    const route = setup(ZDR_VARS, {
      consent: { dataConsent: 'unasked', dataConsentVersion: 0 }
    });
    const read = await worker.fetch(
      new Request('https://example.com/api/settings', {
        headers: { cookie: `__Host-openzcad_session=${TOKEN}` }
      }),
      route.env
    );
    const current = (await read.json()) as {
      settings: AppSettings;
      revision: number;
    };
    expect(current.settings.assistant.dataConsent).toBe('unasked');
    const save = (
      assistant: Partial<AppSettings['assistant']>,
      expectedRevision: number,
      omitConsent = false
    ) => {
      const next = { ...current.settings.assistant, ...assistant };
      if (omitConsent) {
        // As a client from before the opt-in saves: no such fields.
        delete (next as Partial<typeof next>).dataConsent;
        delete (next as Partial<typeof next>).dataConsentVersion;
      }
      return worker.fetch(
        new Request('https://example.com/api/settings', {
          method: 'PATCH',
          headers: {
            cookie: `__Host-openzcad_session=${TOKEN}`,
            origin: 'https://example.com',
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            settings: { ...current.settings, assistant: next },
            expectedRevision
          })
        }),
        route.env
      );
    };
    const revisionOf = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(200);
      return ((await response.json()) as { revision: number }).revision;
    };
    let revision = await revisionOf(
      await save(
        {
          dataConsent: 'allowed',
          dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION
        },
        current.revision
      )
    );
    const sent = await route.post();
    expect(sent.status, await sent.clone().text()).toBe(200);
    await sent.text();
    expect(route.sent).toHaveLength(1);
    // A client from before the opt-in saves without it: the answer stays.
    revision = await revisionOf(
      await save({ reasoningEffort: 'medium' }, revision, true)
    );
    const kept = await route.post();
    expect(kept.status, await kept.clone().text()).toBe(200);
    await kept.text();
    expect(route.sent).toHaveLength(2);
    await revisionOf(
      await save(
        {
          dataConsent: 'declined',
          dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION
        },
        revision
      )
    );
    expect((await route.post()).status).toBe(403);
    expect(route.sent).toHaveLength(2);
  });
});

describe('Free spend ceiling', () => {
  const NOV_10 = Date.UTC(2026, 10, 10, 12);
  const request = new Request('https://example.com/api/assistant/proposals');
  let sequence = 0;
  const user = toUserId('user_free_ceiling');

  function ledger(vars: Record<string, string>) {
    sqlite = migratedDatabase();
    const db = d1Database(sqlite);
    const env: CloudflareEnv = {
      ENVIRONMENT: 'beta',
      DB: db,
      AI_ACCOUNT_RATE_LIMIT_REQUESTS: '1000',
      AI_ACCOUNT_COST_LIMIT_UNITS: '10000',
      AI_ACCOUNT_CONCURRENCY_LIMIT: '100',
      ...vars
    };
    const send = async (retryOf?: string) => {
      sequence += 1;
      const id = `00000000-0000-4000-9000-${String(sequence).padStart(12, '0')}`;
      const permit = await acquireAssistantPermit(request, user, env, {
        cost: 1,
        leaseMs: 5_000,
        now: NOV_10,
        email: EMAIL,
        credits: {
          requestId: id,
          cost: assistantCreditCost(0),
          fingerprint: 'c'.repeat(64),
          ...(retryOf ? { retryOf } : {})
        }
      });
      if (permit.allowed) await permit.release();
      return { id, permit };
    };
    const spend = (
      id: string,
      outcome: 'completed' | 'provider_error',
      costMicroUsd: number
    ) =>
      settleAssistantAttempt(db, {
        userId: user,
        chargeRequestId: id,
        spendPeriod: '2026-11',
        isRetry: false,
        outcome,
        costMicroUsd
      });
    return { send, spend };
  }

  it('defaults to $0.30 where the ZDR route serves Free', async () => {
    expect(freeMonthlyCostCeilingMicroUsd(ZDR_VARS)).toBe(300_000);
    expect(freeMonthlyCostCeilingMicroUsd(LEGACY_VARS)).toBe(300_000);
    const { send, spend } = ledger(ZDR_VARS);
    const first = await send();
    expect(first.permit.allowed).toBe(true);
    await spend(first.id, 'completed', 299_999);
    expect((await send()).permit.allowed).toBe(true);
    const second = await send();
    await spend(second.id, 'completed', 1);
    const stopped = await send();
    expect(stopped.permit.allowed).toBe(false);
    if (stopped.permit.allowed) return;
    expect(stopped.permit.response.status).toBe(429);
    // Said as the month being used up; the ceiling stays hidden.
    expect(await stopped.permit.response.json()).toMatchObject({
      code: 'AI_CREDITS_EXHAUSTED',
      credits: { remaining: 0, total: 25, plan: 'free' }
    });
  });

  it('applies to the free retry too', async () => {
    const { send, spend } = ledger({
      ...ZDR_VARS,
      AI_FREE_MONTHLY_COST_CEILING_USD: '0.01'
    });
    const first = await send();
    await spend(first.id, 'provider_error', 10_000);
    const retry = await send(first.id);
    expect(retry.permit.allowed).toBe(false);
    if (retry.permit.allowed) return;
    expect(retry.permit.response.status).toBe(429);
    expect(await retry.permit.response.json()).toMatchObject({
      code: 'AI_CREDITS_EXHAUSTED',
      credits: { remaining: 0, plan: 'free' }
    });
  });

  it('is absent on a self-hosted zero-price model unless set', async () => {
    expect(freeMonthlyCostCeilingMicroUsd(SELF_HOSTED_VARS)).toBeUndefined();
    expect(
      freeMonthlyCostCeilingMicroUsd({
        ...SELF_HOSTED_VARS,
        AI_FREE_MONTHLY_COST_CEILING_USD: '2'
      })
    ).toBe(2_000_000);
    // Invalid configuration falls back to the default.
    expect(
      freeMonthlyCostCeilingMicroUsd({
        ...ZDR_VARS,
        AI_FREE_MONTHLY_COST_CEILING_USD: 'lots'
      })
    ).toBe(300_000);
    const { send, spend } = ledger(SELF_HOSTED_VARS);
    const first = await send();
    await spend(first.id, 'completed', 5_000_000);
    expect((await send()).permit.allowed).toBe(true);
  });
});
