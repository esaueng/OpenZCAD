import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS,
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
import { writeAssistantDataConsent } from '../apps/web/worker/assistantDataConsent';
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
  vi.useRealTimers();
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
    /** The account's opt-in record; null for none (never asked). */
    consent?: { consent: 'allowed' | 'declined'; version: number } | null;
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
      tokenHash(TOKEN),
      USER,
      Math.floor(Date.now() / 1_000),
      Math.floor(Date.now() / 1_000) + 86_400
    );
  const settings = structuredClone(DEFAULT_APP_SETTINGS);
  settings.assistant.enabled = true;
  const consent =
    options.consent === undefined
      ? {
          consent: 'allowed' as const,
          version: BUILT_IN_ASSISTANT_CONSENT_VERSION
        }
      : options.consent;
  if (consent) {
    sqlite
      .prepare(
        'INSERT INTO ai_data_consents (user_id, consent, copy_version, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run(USER, consent.consent, consent.version, 1);
  }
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
        url instanceof Request ? url.url : url instanceof URL ? url.href : url;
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
    AUTH_OTP_PEPPER: 'assistant-readiness-test-pepper',
    AI_PROVIDER: 'openrouter' as const,
    OPENROUTER_API_KEY: 'deployment-key',
    PREMIUM_USER_EMAILS: PREMIUM,
    SETTINGS_ENCRYPTION_KEY: btoa(
      String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))
    ),
    ...vars
  };
  const ready = options.personal
    ? saveAssistantCredential(
        toUserId(USER),
        {
          token: 'sk-personal-key',
          expectedRevision: 1,
          provider: 'openrouter'
        },
        env
      )
    : Promise.resolve();
  const post = async (
    query = '',
    retryAttempt: 0 | 1 = 0,
    prompt = 'Make a box'
  ) => {
    await ready;
    return worker.fetch(
      new Request(`https://example.com/api/assistant/proposals${query}`, {
        method: 'POST',
        headers: {
          cookie: `__Host-openzcad_session=${TOKEN.padEnd(43, 'x')}`,
          'cf-connecting-ip': '203.0.113.47'
        },
        body: JSON.stringify({ prompt, retryAttempt, digest })
      }),
      env
    );
  };
  return {
    env,
    sent,
    ready,
    post,
    failWith(status: number, cost?: number) {
      respond =
        cost === undefined
          ? () => new Response('upstream down', { status })
          : () => Response.json({ usage: { cost } }, { status });
    },
    stall() {
      respond = () =>
        new Response(new ReadableStream(), {
          headers: { 'content-type': 'text/event-stream' }
        });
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
  max_price: { prompt: 0.1, completion: 0.4, request: 0, image: 0 }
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
          headers: {
            cookie: `__Host-openzcad_session=${TOKEN.padEnd(43, 'x')}`
          }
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
    const route = setup(ZDR_VARS, { personal: true, consent: null });
    const response = await route.post();
    expect(response.status, await response.clone().text()).toBe(200);
    await response.text();
    expect(route.sent[0]!.body.model).toBe('openai/gpt-6-luna');
    expect(route.sent[0]!.body.provider).not.toHaveProperty('zdr');
  });
});

/** A second account, signed in with its own session. */
function addAccount(userId: string, email: string, token: string) {
  sqlite!
    .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
    .run(userId, email, '2026-11-01T00:00:00.000Z');
  sqlite!
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(
      tokenHash(token),
      userId,
      Math.floor(Date.now() / 1_000),
      Math.floor(Date.now() / 1_000) + 86_400
    );
}

function call(
  env: Record<string, unknown>,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {}
) {
  return worker.fetch(
    new Request(`https://example.com${path}`, {
      method: init.method ?? 'GET',
      headers: {
        cookie: `__Host-openzcad_session=${(init.token ?? TOKEN).padEnd(43, 'x')}`,
        origin: 'https://example.com',
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.47'
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
    }),
    env
  );
}

const CONSENT_PATH = '/api/settings/assistant-data-consent';
/** A one-time ticket as the Worker issues it: 32 random bytes, base64url. */
const TICKET_SHAPE: unknown = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
const ANY_TICKET: unknown = expect.any(String);
const ANY_TEXT: unknown = expect.any(String);
const ANY_NUMBER: unknown = expect.any(Number);

const ACCOUNTS: Record<string, string> = {
  [TOKEN]: USER,
  'second-session': 'user_second'
};

/**
 * The explicit answer, as the panel or Settings sends it: for the account
 * the choice was shown to, based on the record's revision it last read.
 */
async function answer(
  env: Record<string, unknown>,
  consent: 'allowed' | 'declined',
  token = TOKEN
) {
  const current = await readConsent(env, token);
  return putAnswer(env, {
    consent,
    expectedRevision: current.revision,
    ticket: current.ticket,
    token
  });
}

/** The read the card or Settings makes: the record and its one-time ticket. */
async function readConsent(env: Record<string, unknown>, token = TOKEN) {
  const response = await call(env, CONSENT_PATH, { token });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as {
    consent: string;
    revision: number;
    ticket: string;
  };
}

/** A PUT as a client sends it, for the account `token` signs in. */
function putAnswer(
  env: Record<string, unknown>,
  answer: {
    consent: 'allowed' | 'declined';
    expectedRevision: number;
    ticket: string;
    token?: string;
    accountId?: string;
  }
) {
  const token = answer.token ?? TOKEN;
  return call(env, CONSENT_PATH, {
    method: 'PUT',
    token,
    body: {
      consent: answer.consent,
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      accountId: answer.accountId ?? ACCOUNTS[token],
      expectedRevision: answer.expectedRevision,
      ticket: answer.ticket
    }
  });
}

/** A whole-settings save, as any client sends one, with these assistant fields. */
async function saveSettings(
  env: Record<string, unknown>,
  assistant: Record<string, unknown>,
  token = TOKEN
) {
  const read = await call(env, '/api/settings', { token });
  const current = (await read.json()) as {
    settings: AppSettings;
    revision: number;
  };
  const response = await call(env, '/api/settings', {
    method: 'PATCH',
    token,
    body: {
      settings: {
        ...current.settings,
        assistant: { ...current.settings.assistant, ...assistant }
      },
      expectedRevision: current.revision
    }
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as { settings: AppSettings };
}

async function propose(env: Record<string, unknown>, token = TOKEN) {
  const response = await call(env, '/api/assistant/proposals', {
    method: 'POST',
    token,
    body: { prompt: 'Make a box', retryAttempt: 0, digest }
  });
  await response.clone().text();
  return response;
}

/** What a preview build's (or a stale device's) settings carried. */
const STALE_ALLOWED = {
  dataConsent: 'allowed',
  dataConsentVersion: BUILT_IN_ASSISTANT_CONSENT_VERSION
};

describe('the built-in assistant’s opt-in, on the server', () => {
  it.each([
    ['never asked', null],
    [
      'declined',
      {
        consent: 'declined' as const,
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION
      }
    ],
    [
      'allowed to an older copy',
      {
        consent: 'allowed' as const,
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION - 1
      }
    ]
  ])('refuses an account whose opt-in is %s', async (_label, consent) => {
    const route = setup(ZDR_VARS, { consent });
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

  it('fails closed before migration 0071', async () => {
    const route = setup(ZDR_VARS);
    sqlite!.exec('DROP TABLE ai_data_consents');
    expect((await route.post()).status).toBe(403);
    expect(route.sent).toEqual([]);
    expect(
      (
        await putAnswer(route.env, {
          consent: 'allowed',
          expectedRevision: 0,
          ticket: 'A'.repeat(43)
        })
      ).status
    ).toBe(503);
  });

  it('stores the explicit answer with its time, and the Worker reads only it', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    expect(await (await call(route.env, CONSENT_PATH)).json()).toEqual({
      consent: 'unasked',
      version: 0,
      updatedAt: null,
      revision: 0,
      ticket: TICKET_SHAPE
    });
    const before = Date.now();
    const allowed = await answer(route.env, 'allowed');
    expect(allowed.status, await allowed.clone().text()).toBe(200);
    const { ticket: _next, ...record } = (await allowed.json()) as {
      updatedAt: number;
      ticket: string;
    };
    expect(record).toMatchObject({
      consent: 'allowed',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION
    });
    expect(record.updatedAt).toBeGreaterThanOrEqual(before);
    expect(await (await call(route.env, CONSENT_PATH)).json()).toEqual({
      ...record,
      ticket: ANY_TICKET
    });
    expect((await propose(route.env)).status).toBe(200);
    expect(route.sent).toHaveLength(1);
    expect((await answer(route.env, 'declined')).status).toBe(200);
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toHaveLength(1);
  });

  it('accepts permission only for the current copy', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const { ticket } = await readConsent(route.env);
    const stale = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION + 1,
        accountId: USER,
        expectedRevision: 0,
        ticket
      }
    });
    expect(stale.status).toBe(409);
    const malformed = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'yes',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: USER,
        expectedRevision: 0,
        ticket
      }
    });
    expect(malformed.status).toBe(400);
    for (const body of [
      // Every answer names its account.
      { consent: 'declined', version: 1, expectedRevision: 0, ticket },
      { consent: 'allowed', version: 1, expectedRevision: 0, ticket },
      // "Use AI" names its revision and presents its ticket.
      { consent: 'allowed', version: 1, accountId: USER, ticket },
      {
        consent: 'allowed',
        version: 1,
        accountId: USER,
        expectedRevision: -1,
        ticket
      },
      // No ticket, or not one the Worker could have issued.
      { consent: 'allowed', version: 1, accountId: USER, expectedRevision: 0 },
      {
        consent: 'allowed',
        version: 1,
        accountId: USER,
        expectedRevision: 0,
        ticket: 'not-a-ticket'
      }
    ]) {
      expect(
        (await call(route.env, CONSENT_PATH, { method: 'PUT', body })).status
      ).toBe(400);
    }
    expect((await propose(route.env)).status).toBe(403);
  });

  // Review round 1, finding 1: a settings save must never give permission.
  it('never takes permission from a whole-settings save, whatever it carries', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    // A stale device's cached answer, a conflict's resubmit or a client
    // from before the opt-in: a save that carries an "allowed".
    const saved = await saveSettings(route.env, STALE_ALLOWED);
    expect(saved.settings.assistant).not.toHaveProperty('dataConsent');
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toEqual([]);
    expect(
      (
        (await (await call(route.env, CONSENT_PATH)).json()) as {
          consent: string;
        }
      ).consent
    ).toBe('unasked');
  });

  it('keeps an opt-out through a stale device’s settings save', async () => {
    const route = setup(ZDR_VARS);
    // Device A turns the built-in AI off.
    expect((await answer(route.env, 'declined')).status).toBe(200);
    // Stale device B changes its theme and sends its cached "allowed",
    // twice over as a conflict's resubmit would.
    await saveSettings(route.env, STALE_ALLOWED);
    await saveSettings(route.env, { ...STALE_ALLOWED, reasoningEffort: 'low' });
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toEqual([]);
  });

  // Review round 1, finding 2: consent never crosses accounts.
  it('starts a newly signed-in account unasked, whatever the device uploads', async () => {
    const route = setup(ZDR_VARS);
    // Account A allowed the built-in AI; its answer is its own record.
    expect((await propose(route.env)).status).toBe(200);
    // Account B signs in on the same device, which uploads its dirty
    // settings, A's cached answer included.
    addAccount('user_second', 'second@example.com', 'second-session');
    await saveSettings(
      route.env,
      { ...STALE_ALLOWED, enabled: true },
      'second-session'
    );
    expect(
      await (
        await call(route.env, CONSENT_PATH, { token: 'second-session' })
      ).json()
    ).toEqual({
      consent: 'unasked',
      version: 0,
      updatedAt: null,
      revision: 0,
      ticket: ANY_TICKET
    });
    const refused = await propose(route.env, 'second-session');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    });
    expect(route.sent).toHaveLength(1);
    // B's own answer is B's alone, and A's stays as it was.
    await answer(route.env, 'declined', 'second-session');
    expect((await propose(route.env)).status).toBe(200);
  });

  // Review round 2, finding 1: a stale tab's card was shown to another
  // account than the one now signed in.
  it('refuses an answer a stale tab gives for another account', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const { ticket } = await readConsent(route.env);
    const response = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: 'user_signed_out_earlier',
        expectedRevision: 0,
        ticket
      }
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
    });
    // Nothing was recorded for the account now signed in.
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get()
    ).toEqual({ n: 0 });
    expect((await propose(route.env)).status).toBe(403);
    // A read for an account that is no longer signed in is refused too,
    // so a stale tab never shows this account's answer as that one's.
    const read = await call(
      route.env,
      `${CONSENT_PATH}?accountId=user_signed_out_earlier`
    );
    expect(read.status).toBe(409);
    expect(await read.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
    });
  });

  // Review round 2, finding 2: answers are applied in order.
  it('applies an answer only against the revision it was based on, so an older allow never overwrites a later decline', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const put = (
      consent: 'allowed' | 'declined',
      expectedRevision: number,
      ticket: string
    ) => putAnswer(route.env, { consent, expectedRevision, ticket });
    // Two tabs read the unasked record; the decline lands first and the
    // earlier allow arrives after it.
    const tabA = await readConsent(route.env);
    const tabB = await readConsent(route.env);
    const declined = await put('declined', 0, tabA.ticket);
    expect(declined.status, await declined.clone().text()).toBe(200);
    const afterDecline = (await declined.json()) as { ticket: string };
    expect(afterDecline).toMatchObject({ consent: 'declined', revision: 1 });
    // Review round 5: the decline invalidated every ticket read before it.
    const stale = await put('allowed', 0, tabB.ticket);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toEqual([]);
    // An allow based on the record it now holds applies, in order.
    const allowed = await put('allowed', 1, afterDecline.ticket);
    expect(allowed.status).toBe(200);
    const afterAllow = (await allowed.json()) as { ticket: string };
    expect(afterAllow).toMatchObject({ consent: 'allowed', revision: 2 });
    // A second tab's allow on the revision it read loses to the first.
    const tabC = await readConsent(route.env);
    const tabD = await readConsent(route.env);
    expect((await put('allowed', 2, tabC.ticket)).status).toBe(200);
    const conflict = await put('allowed', 2, tabD.ticket);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
      current: { consent: 'allowed', revision: 3 }
    });
    // A decline based on an old revision, or none, still applies.
    expect((await put('declined', 1, afterDecline.ticket)).status).toBe(200);
    expect((await readConsent(route.env)).revision).toBe(4);
    expect((await propose(route.env)).status).toBe(403);
  });

  // Review round 2, finding 3: erasure is final.
  it('does nothing when a delayed write lands after the account is deleted', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    // The write passed authentication and the erasure checks, then full
    // deletion ran to completion, fence removed, before it reached D1.
    for (const table of ['auth_sessions', 'user_settings']) {
      sqlite!.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(USER);
    }
    sqlite!.prepare('DELETE FROM users WHERE id = ?').run(USER);
    for (const expectedRevision of [0, 1]) {
      await expect(
        writeAssistantDataConsent(
          route.env.DB,
          toUserId(USER),
          { table: 'auth_sessions', tokenHash: tokenHash(TOKEN) },
          null,
          {
            consent: 'allowed',
            version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
            accountId: USER,
            expectedRevision,
            ticket: 'A'.repeat(43)
          }
        )
      ).rejects.toMatchObject({ status: 410 });
    }
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get()
    ).toEqual({ n: 0 });
  });

  // Review round 3, finding 1: an erased account's consent stays erased,
  // even once the same email signs in again.
  it.each(['profile', 'all'] as const)(
    'drops a first-time allow that resumes after %s deletion, through a later sign-in',
    async (scope) => {
      const route = setup(ZDR_VARS, { consent: null });
      const env = {
        ...route.env,
        AUTH_OTP_PEPPER: 'free-zdr-otp-pepper',
        PROJECT_STORAGE: emptyBucket,
        PROJECT_ROOM: idleRooms
      };
      // "Use AI" passes authentication and every check, then stalls just
      // before its INSERT reaches D1.
      const { ticket } = await readConsent(env);
      const stalled = pausingAt(env.DB, 'INSERT INTO ai_data_consents');
      const pending = call({ ...env, DB: stalled.db }, CONSENT_PATH, {
        method: 'PUT',
        body: {
          consent: 'allowed',
          version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
          accountId: USER,
          expectedRevision: 0,
          ticket
        }
      });
      await stalled.paused;
      // The account deletes its profile (or everything) meanwhile, through
      // the real route: consent, sessions and the erasure fence all go.
      const deleted = await call(env, '/api/account/delete-data', {
        method: 'POST',
        body: { scope, confirmation: EMAIL }
      });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      expect(
        sqlite!
          .prepare('SELECT COUNT(*) AS n FROM account_erasure_requests')
          .get()
      ).toEqual({ n: 0 });
      expect(
        sqlite!
          .prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?')
          .get(USER)
      ).toEqual({ n: scope === 'profile' ? 1 : 0 });
      if (scope === 'all') {
        // The same email signs in again, which recreates the same user id
        // with a session of its own, before the stalled write resumes.
        signInAgain('fresh-session');
      }
      stalled.release();
      const response = await pending;
      // Its session is gone, and no sign-in brings that one back.
      expect(response.status).toBe(401);
      expect(
        sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get()
      ).toEqual({ n: 0 });
      // Signing in again after profile deletion finds the account unasked
      // too, and nothing reaches the built-in AI.
      if (scope === 'profile') signInAgain('fresh-session');
      expect(
        await (await call(env, CONSENT_PATH, { token: 'fresh-session' })).json()
      ).toMatchObject({ consent: 'unasked', revision: 0 });
      expect((await propose(env, 'fresh-session')).status).not.toBe(200);
      expect(route.sent).toEqual([]);
    }
  );

  it('drops a delayed change of answer after the session that gave it signs out', async () => {
    const route = setup(ZDR_VARS);
    addSession(USER, 'second-device');
    const stalled = pausingAt(route.env.DB, 'INSERT INTO ai_data_consents');
    const current = await readConsent(route.env);
    const pending = call({ ...route.env, DB: stalled.db }, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: USER,
        expectedRevision: current.revision,
        ticket: current.ticket
      }
    });
    await stalled.paused;
    sqlite!
      .prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
      .run(tokenHash(TOKEN));
    stalled.release();
    expect((await pending).status).toBe(401);
    // The other device's session still sees the answer it holds.
    expect(
      await (
        await call(route.env, CONSENT_PATH, { token: 'second-device' })
      ).json()
    ).toMatchObject({ consent: 'allowed', revision: current.revision });
  });
});

/**
 * Review round 4: every answer presents the one-time ticket its read
 * returned, bound to the read's credential, account and revision, with
 * every expiry judged by the database's clock.
 */
describe('the opt-in’s one-time consent ticket', () => {
  const rows = () =>
    sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get();
  const deleteEnv = (env: Record<string, unknown>) => ({
    ...env,
    AUTH_OTP_PEPPER: 'free-zdr-otp-pepper',
    PROJECT_STORAGE: emptyBucket,
    PROJECT_ROOM: idleRooms
  });

  it('stores only the ticket’s hash, bound to the reading session, account and revision', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const { ticket } = await readConsent(route.env);
    expect(
      sqlite!
        .prepare(
          `SELECT ticket_hash, user_id, credential_table, credential_hash,
                  revision, expires_at - unixepoch() AS ttl
           FROM ai_data_consent_tickets`
        )
        .all()
    ).toEqual([
      {
        ticket_hash: tokenHash(ticket),
        user_id: USER,
        credential_table: 'auth_sessions',
        credential_hash: tokenHash(TOKEN),
        revision: 0,
        ttl: ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS
      }
    ]);
  });

  // Finding 1: a native host's automatic retry after a 401 resends the
  // same body under the credential it holds now.
  it.each(['profile', 'all'] as const)(
    'refuses a first-time allow replayed under a new session after %s deletion and signing in again',
    async (scope) => {
      const route = setup(ZDR_VARS, { consent: null });
      const env = deleteEnv(route.env);
      const { ticket } = await readConsent(env);
      const body = {
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: USER,
        expectedRevision: 0,
        ticket
      };
      const deleted = await call(env, '/api/account/delete-data', {
        method: 'POST',
        body: { scope, confirmation: EMAIL }
      });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      // Erasure takes the account's tickets with it.
      expect(
        sqlite!
          .prepare('SELECT COUNT(*) AS n FROM ai_data_consent_tickets')
          .get()
      ).toEqual({ n: 0 });
      // The same email signs in again, and the bridge replays the body.
      signInAgain('fresh-session');
      const replayed = await call(env, CONSENT_PATH, {
        method: 'PUT',
        token: 'fresh-session',
        body
      });
      expect(replayed.status).toBe(409);
      expect(await replayed.json()).toEqual({
        error: ANY_TEXT,
        code: ASSISTANT_DATA_CONSENT_TICKET_CODE
      });
      expect(rows()).toEqual({ n: 0 });
      expect((await propose(env, 'fresh-session')).status).not.toBe(200);
      expect(route.sent).toEqual([]);
    }
  );

  it('refuses a body replayed under a refreshed credential of the same account', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const { ticket } = await readConsent(route.env);
    // The bridge refreshed its token after a 401 and resends the body.
    addSession(USER, 'refreshed-token');
    const replayed = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket,
      token: 'refreshed-token'
    });
    expect(replayed.status).toBe(409);
    expect(await replayed.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect(rows()).toEqual({ n: 0 });
    // A read under the new credential, and a choice, is what applies.
    const fresh = await readConsent(route.env, 'refreshed-token');
    expect(
      (
        await putAnswer(route.env, {
          consent: 'allowed',
          expectedRevision: 0,
          ticket: fresh.ticket,
          token: 'refreshed-token'
        })
      ).status
    ).toBe(200);
  });

  it('takes a ticket once, whether or not its first write applied', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const tabA = await readConsent(route.env);
    const tabB = await readConsent(route.env);
    const allowed = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabA.ticket
    });
    expect(allowed.status).toBe(200);
    // The record is erased behind it (back to never asked), so only the
    // used ticket stands between the old body and a new row.
    sqlite!.prepare('DELETE FROM ai_data_consents').run();
    const reused = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabA.ticket
    });
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect(rows()).toEqual({ n: 0 });
    // A ticket spent on a refused write is spent too.
    await answer(route.env, 'allowed');
    const conflicted = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabB.ticket
    });
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_CONFLICT_CODE
    });
    const again = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabB.ticket
    });
    expect(await again.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
  });

  // Finding 3: expiry is the database's clock, not JavaScript's.
  it('expires a ticket by the database’s clock, whatever the Worker’s clock says', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    // The Worker's clock runs a day behind the database's.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 86_400_000 });
    const { ticket } = await readConsent(route.env);
    // Issued for ten minutes from the database's now, not the Worker's.
    expect(
      sqlite!
        .prepare(
          'SELECT expires_at - unixepoch() AS ttl FROM ai_data_consent_tickets'
        )
        .get()
    ).toEqual({ ttl: ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS });
    sqlite!
      .prepare('UPDATE ai_data_consent_tickets SET expires_at = unixepoch()')
      .run();
    const expired = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket
    });
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect(rows()).toEqual({ n: 0 });
  });

  it('refuses a write once its session expired by the database’s clock, though the Worker’s clock lags', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const { ticket } = await readConsent(route.env);
    // The session expired a minute ago by the database's clock; the
    // Worker's clock, a day behind, still authenticates it.
    sqlite!
      .prepare(
        'UPDATE auth_sessions SET expires_at = unixepoch() - 60, created_at = unixepoch() - 864000'
      )
      .run();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 86_400_000 });
    const response = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket
    });
    expect(response.status).toBe(401);
    expect(rows()).toEqual({ n: 0 });
  });

  it('refuses a ticket presented for another account', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    addAccount('user_second', 'second@example.com', 'second-session');
    const { ticket } = await readConsent(route.env);
    const response = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket,
      token: 'second-session'
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect(rows()).toEqual({ n: 0 });
  });

  it('refuses a ticket presented for another revision than it was read at', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const old = await readConsent(route.env);
    expect((await answer(route.env, 'declined')).status).toBe(200);
    // The answer names the record's current revision, with the ticket of
    // the older read.
    const response = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 1,
      ticket: old.ticket
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect((await readConsent(route.env)).consent).toBe('declined');
  });

  it('answers a conflict with the current record and a fresh ticket for it', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const tabA = await readConsent(route.env);
    const tabB = await readConsent(route.env);
    await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabA.ticket
    });
    const refused = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 0,
      ticket: tabB.ticket
    });
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as { ticket: string };
    expect(body).toEqual({
      error: ANY_TEXT,
      code: ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
      current: {
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        updatedAt: ANY_NUMBER,
        revision: 1
      },
      ticket: TICKET_SHAPE
    });
    expect(body.ticket).not.toBe(tabB.ticket);
    // The account chooses again with it, against the record it holds.
    const allowed = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: 1,
      ticket: body.ticket
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({
      consent: 'allowed',
      revision: 2
    });
  });

  it('keeps only the newest few tickets per account', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    for (let i = 0; i < 20; i += 1) await readConsent(route.env);
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consent_tickets').get()
    ).toEqual({ n: 16 });
  });
});

/**
 * Review round 5 (decline-first): "Don't use AI" needs no ticket and no
 * revision, applies whatever the record holds, from any live session of
 * the account, and invalidates every outstanding ticket, so it can fail
 * only on a network or server error (or for an ended session or an erased
 * account), never because the ticket or revision moved under it.
 */
describe('review round 5: a decline always applies on the server', () => {
  const decline = (
    env: Record<string, unknown>,
    token = TOKEN,
    extra: Record<string, unknown> = {}
  ) =>
    call(env, CONSENT_PATH, {
      method: 'PUT',
      token,
      body: {
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: ACCOUNTS[token],
        ...extra
      }
    });
  const tickets = () =>
    sqlite!
      .prepare('SELECT COUNT(*) AS n FROM ai_data_consent_tickets')
      .get() as { n: number };

  it('applies a decline with no ticket or revision, from any session of the account, over any record', async () => {
    const route = setup(ZDR_VARS);
    addSession(USER, 'other-device');
    expect((await propose(route.env)).status).toBe(200);
    // The other device never read the record: no ticket, no revision.
    const response = await decline(route.env, 'other-device');
    expect(response.status, await response.clone().text()).toBe(200);
    const stored = (await response.json()) as { revision: number };
    expect(stored).toMatchObject({
      consent: 'declined',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      revision: 2,
      ticket: TICKET_SHAPE
    });
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toHaveLength(1);
    // A stale body's revision and ticket are ignored, and it still bumps
    // the revision.
    const again = await decline(route.env, TOKEN, {
      expectedRevision: 0,
      ticket: 'not-a-ticket'
    });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({
      consent: 'declined',
      revision: 3
    });
    // A never-asked account starts its record with the decline, given
    // with the ticket its own read returned (review round 6).
    addAccount('user_second', 'second@example.com', 'second-session');
    const first = await readConsent(route.env, 'second-session');
    expect(
      await (
        await decline(route.env, 'second-session', { ticket: first.ticket })
      ).json()
    ).toMatchObject({ consent: 'declined', revision: 1 });
  });

  it('invalidates every outstanding ticket, so a “Use AI” read before the decline writes nothing', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    addSession(USER, 'other-device');
    const here = await readConsent(route.env);
    const there = await readConsent(route.env, 'other-device');
    expect(tickets()).toEqual({ n: 2 });
    // With this session's own ticket, as the page sends it: the account
    // has no record yet (review round 6).
    expect(
      (await decline(route.env, TOKEN, { ticket: here.ticket })).status
    ).toBe(200);
    // Only the decline's own fresh ticket is left.
    expect(tickets()).toEqual({ n: 1 });
    for (const [token, read] of [
      [TOKEN, here],
      ['other-device', there]
    ] as const) {
      const late = await putAnswer(route.env, {
        consent: 'allowed',
        expectedRevision: read.revision,
        ticket: read.ticket,
        token
      });
      expect(late.status).toBe(409);
      expect(await late.json()).toMatchObject({
        code: ASSISTANT_DATA_CONSENT_TICKET_CODE
      });
    }
    expect((await readConsent(route.env)).consent).toBe('declined');
    expect((await propose(route.env)).status).toBe(403);
  });

  it('lands a decline over a “Use AI” stalled before its write, whichever reaches D1 first', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    const read = await readConsent(route.env);
    const stalled = pausingAt(route.env.DB, 'INSERT INTO ai_data_consents');
    const allow = call({ ...route.env, DB: stalled.db }, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: USER,
        expectedRevision: read.revision,
        ticket: read.ticket
      }
    });
    await stalled.paused;
    // The page's ticket went with the "Use AI", so the decline carries
    // none: with no record to store over it stores nothing (review round
    // 6), but it still invalidates the ticket the stalled write holds.
    const declined = await decline(route.env);
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({ consent: 'unasked' });
    stalled.release();
    expect((await allow).status).toBe(409);
    expect(await readConsent(route.env)).toMatchObject({
      consent: 'unasked',
      revision: 0
    });
    expect((await propose(route.env)).status).toBe(403);
    expect(route.sent).toEqual([]);
  });

  it('keeps the account check: a stale tab’s decline for another account writes nothing', async () => {
    const route = setup(ZDR_VARS);
    const response = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: 'user_signed_out_earlier'
      }
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
    });
    expect((await readConsent(route.env)).consent).toBe('allowed');
  });

  it('recreates nothing when a decline lands after the account is deleted', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    for (const table of ['auth_sessions', 'user_settings']) {
      sqlite!.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(USER);
    }
    sqlite!.prepare('DELETE FROM users WHERE id = ?').run(USER);
    await expect(
      writeAssistantDataConsent(
        route.env.DB,
        toUserId(USER),
        { table: 'auth_sessions', tokenHash: tokenHash(TOKEN) },
        null,
        {
          consent: 'declined',
          version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
          accountId: USER
        }
      )
    ).rejects.toMatchObject({ status: 410 });
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get()
    ).toEqual({ n: 0 });
  });

  it('writes nothing while the account is being erased', async () => {
    const route = setup(ZDR_VARS);
    sqlite!
      .prepare(
        `INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at)
         VALUES (?, 'profile', ?, ?)`
      )
      .run(USER, Date.now(), Date.now());
    const response = await decline(route.env);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(
      sqlite!.prepare('SELECT consent, revision FROM ai_data_consents').get()
    ).toEqual({ consent: 'allowed', revision: 1 });
  });
});

/**
 * Review round 6, finding 1: the Worker decides which assistant a request
 * reaches, from the account's saved settings, and refuses one whose stated
 * route (`?route=builtin|personal`) they do not select, before any charge
 * or dispatch.
 */
describe('review round 6: the Worker is the authority on the route', () => {
  const ROUTE_MISMATCH = 'ASSISTANT_ROUTE_MISMATCH';
  const charges = () =>
    sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_credit_requests').get();

  it('refuses a stale tab’s personal-key send after another tab switched the account back to built-in AI', async () => {
    // Tab A saved the switch to a personal key (a decline's save had
    // failed before it, so the opt-in record still says "Use AI").
    const route = setup(ZDR_VARS, { personal: true });
    const baseline = await route.post('?route=personal');
    expect(baseline.status, await baseline.clone().text()).toBe(200);
    await baseline.text();
    expect(route.sent).toHaveLength(1);
    // Tab B switches the account back to the built-in AI.
    await saveSettings(route.env, { credentialSource: 'deployment' });
    // Tab A still holds `personal` and skips the built-in gate.
    const stale = await route.post('?route=personal');
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: ROUTE_MISMATCH });
    // Nothing reached the built-in provider, and nothing was charged.
    expect(route.sent).toHaveLength(1);
    expect(charges()).toEqual({ n: 0 });
  });

  it.each([
    ['builtin', 'personal'],
    ['personal', 'deployment']
  ] as const)(
    'refuses route=%s when the saved settings select %s',
    async (stated, saved) => {
      const route = setup(ZDR_VARS, { personal: saved === 'personal' });
      const response = await route.post(`?route=${stated}`);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: ROUTE_MISMATCH });
      expect(route.sent).toEqual([]);
      expect(charges()).toEqual({ n: 0 });
    }
  );

  it.each([
    ['builtin', false],
    ['personal', true]
  ] as const)(
    'serves route=%s when the saved settings select it',
    async (stated, personal) => {
      const route = setup(ZDR_VARS, { personal });
      const response = await route.post(`?route=${stated}`);
      expect(response.status, await response.clone().text()).toBe(200);
      await response.text();
      expect(route.sent).toHaveLength(1);
    }
  );

  it('still holds a request that states no route, from an older client, to the opt-in', async () => {
    const allowed = setup(ZDR_VARS);
    const served = await allowed.post();
    expect(served.status, await served.clone().text()).toBe(200);
    await served.text();
    sqlite?.close();
    const unasked = setup(ZDR_VARS, { consent: null });
    const refused = await unasked.post();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    });
    expect(unasked.sent).toEqual([]);
  });

  it('refuses a route it does not know', async () => {
    const route = setup(ZDR_VARS);
    const response = await route.post('?route=deployment');
    expect(response.status).toBe(400);
    expect(route.sent).toEqual([]);
  });

  it('checks the opt-in after the route: route=builtin without it is still refused', async () => {
    const route = setup(ZDR_VARS, {
      consent: {
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION
      }
    });
    const response = await route.post('?route=builtin');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    });
    expect(route.sent).toEqual([]);
  });
});

/**
 * Review round 6, finding 2: a decline without its own credential's ticket
 * only updates a record the account holds, so one replayed after erasure,
 * under a later sign-in, never recreates the record or issues a ticket.
 */
describe('review round 6: a replayed decline recreates nothing', () => {
  const rows = () =>
    sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consents').get();
  const tickets = () =>
    sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consent_tickets').get();
  const declineBody = (ticket?: string) => ({
    consent: 'declined',
    version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
    accountId: USER,
    ...(ticket ? { ticket } : {})
  });

  it.each(['profile', 'all'] as const)(
    'drops a native decline replayed after %s erasure and a new sign-in',
    async (scope) => {
      const route = setup(ZDR_VARS);
      const env = {
        ...route.env,
        AUTH_OTP_PEPPER: 'free-zdr-otp-pepper',
        PROJECT_STORAGE: emptyBucket,
        PROJECT_ROOM: idleRooms
      };
      // The body the native host sends, with the ticket its read returned.
      const { ticket } = await readConsent(env);
      const deleted = await call(env, '/api/account/delete-data', {
        method: 'POST',
        body: { scope, confirmation: EMAIL }
      });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      expect(rows()).toEqual({ n: 0 });
      // The decline reaches the Worker after the erasure: 401.
      const first = await call(env, CONSENT_PATH, {
        method: 'PUT',
        body: declineBody(ticket)
      });
      expect(first.status).toBe(401);
      // The same account signs in again with a new credential, and the
      // host replays the body.
      signInAgain('fresh-session');
      const replay = await call(env, CONSENT_PATH, {
        method: 'PUT',
        token: 'fresh-session',
        body: declineBody(ticket)
      });
      expect(replay.status, await replay.clone().text()).toBe(200);
      const body = (await replay.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ consent: 'unasked', revision: 0 });
      expect(body).not.toHaveProperty('ticket');
      expect(rows()).toEqual({ n: 0 });
      expect(tickets()).toEqual({ n: 0 });
      // Built-in AI stays blocked: the account is unanswered.
      expect((await propose(env, 'fresh-session')).status).not.toBe(200);
      expect(route.sent).toEqual([]);
    }
  );

  it('still applies a decline over a record the account holds, ticket or not', async () => {
    const route = setup(ZDR_VARS);
    const response = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: declineBody()
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      consent: 'declined',
      revision: 2,
      ticket: TICKET_SHAPE
    });
    expect((await propose(route.env)).status).toBe(403);
  });

  it('leaves a never-answered account unanswered for a decline without its ticket', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    addSession(USER, 'other-device');
    // Another device's read: its ticket is not this credential's.
    const elsewhere = await readConsent(route.env, 'other-device');
    for (const ticket of [undefined, elsewhere.ticket]) {
      const response = await call(route.env, CONSENT_PATH, {
        method: 'PUT',
        body: declineBody(ticket)
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ consent: 'unasked', revision: 0 });
      expect(body).not.toHaveProperty('ticket');
      expect(rows()).toEqual({ n: 0 });
    }
    // No ticket was issued, and the other device's was invalidated.
    expect(tickets()).toEqual({ n: 0 });
    // With this credential's own ticket, the decline starts the record.
    const own = await readConsent(route.env);
    const stored = await call(route.env, CONSENT_PATH, {
      method: 'PUT',
      body: declineBody(own.ticket)
    });
    expect(await stored.json()).toMatchObject({
      consent: 'declined',
      revision: 1,
      ticket: TICKET_SHAPE
    });
  });
});

describe('review round 7: a decline invalidates tickets whatever its credential does', () => {
  it('drops every ticket even when its session ends mid-batch, so an earlier allow cannot land after it', async () => {
    const route = setup(ZDR_VARS, { consent: null });
    addSession(USER, 'other-device');
    // Another live session's revision-0 "Use AI", read before the decline.
    const there = await readConsent(route.env, 'other-device');
    // The decline's session ends by the database's clock right after the
    // first statement of its batch, inside the transaction.
    const expiring = expiringMidDecline(route.env.DB, TOKEN);
    const declined = await call({ ...route.env, DB: expiring }, CONSENT_PATH, {
      method: 'PUT',
      body: {
        consent: 'declined',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        accountId: USER
      }
    });
    // Read from the batch itself: the session ended, nothing was stored.
    expect(declined.status, await declined.clone().text()).toBe(401);
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_data_consent_tickets').get()
    ).toEqual({ n: 0 });
    const late = await putAnswer(route.env, {
      consent: 'allowed',
      expectedRevision: there.revision,
      ticket: there.ticket,
      token: 'other-device'
    });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    });
    expect(await readConsent(route.env, 'other-device')).toMatchObject({
      consent: 'unasked',
      revision: 0
    });
    expect((await propose(route.env, 'other-device')).status).toBe(403);
    expect(route.sent).toEqual([]);
  });
});

/**
 * The binding, with `token`'s session expired by the database's clock as
 * soon as the first statement of a decline's batch has run: inside the
 * same transaction, as when its expiry passes between two statements.
 */
function expiringMidDecline(db: D1Database, token: string): D1Database {
  return {
    ...db,
    batch(statements) {
      type Runs = {
        sql: string;
        runNow?: () => unknown;
        allNow?: () => unknown;
      };
      const all = statements as unknown as Runs[];
      if (all.some((statement) => statement.sql.includes("'declined'"))) {
        const first = all[0]!;
        for (const method of ['runNow', 'allNow'] as const) {
          const original = first[method]?.bind(first);
          if (!original) continue;
          first[method] = () => {
            const result = original();
            sqlite!
              .prepare(
                'UPDATE auth_sessions SET expires_at = unixepoch() - 1 WHERE token_hash = ?'
              )
              .run(tokenHash(token));
            return result;
          };
        }
      }
      return db.batch(statements);
    }
  };
}

function tokenHash(token: string) {
  return createHash('sha256').update(token.padEnd(43, 'x')).digest('hex');
}

/** Another session for an existing account. */
function addSession(userId: string, token: string) {
  sqlite!
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(
      tokenHash(token),
      userId,
      Math.floor(Date.now() / 1_000),
      Math.floor(Date.now() / 1_000) + 86_400
    );
  ACCOUNTS[token] = userId;
}

/** What a verified sign-in code writes for USER's email: the same id. */
function signInAgain(token: string) {
  sqlite!
    .prepare(
      `INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET email = excluded.email`
    )
    .run(USER, EMAIL, new Date().toISOString());
  addSession(USER, token);
}

/**
 * The binding, with every statement whose SQL contains `marker` held just
 * before it runs until `release`: a request that stalls between its checks
 * and its write.
 */
function pausingAt(
  db: D1Database,
  marker: string,
  occurrence = 1,
  failure?: Error
) {
  let matches = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const paused = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const pause = async () => {
    if (++matches !== occurrence) return;
    reached();
    await gate;
  };
  const wrapped: D1Database = {
    ...db,
    async batch(statements) {
      if (
        statements.some((statement) =>
          (statement as unknown as { sql: string }).sql.includes(marker)
        )
      ) {
        await pause();
      }
      return db.batch(statements);
    },
    prepare(sql: string) {
      const statement = db.prepare(sql);
      if (!sql.includes(marker)) return statement;
      const run = statement.run.bind(statement);
      statement.run = async () => {
        await pause();
        return run();
      };
      const first = statement.first.bind(statement);
      statement.first = async <T>() => {
        await pause();
        if (failure) throw failure;
        return first<T>();
      };
      return statement;
    }
  };
  return { db: wrapped, paused, release };
}

const emptyBucket = {
  put: async () => null,
  get: async () => null,
  head: async () => null,
  delete: async () => {},
  list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] })
} as unknown as R2Bucket;

const idleRooms = {
  getByName: () => ({
    fetch: async () => new Response(null, { status: 204 })
  })
} as never;

describe('assistant authorization and funding at dispatch', () => {
  it('rechecks the account revision after funding admission, including a decline from another session', async () => {
    const route = setup(ZDR_VARS);
    signInAgain('revoking-session');
    const paused = pausingAt(route.env.DB, 'INSERT INTO ai_credit_usage');
    const pending = propose({ ...route.env, DB: paused.db });
    await paused.paused;
    try {
      const declined = await putAnswer(route.env, {
        consent: 'declined',
        accountId: USER,
        expectedRevision: 0,
        ticket: '',
        token: 'revoking-session'
      });
      expect(declined.status).toBe(200);
    } finally {
      paused.release();
    }
    const response = await pending;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'ASSISTANT_DATA_CONSENT_REQUIRED'
    });
    expect(route.sent).toHaveLength(0);
    expect(
      sqlite!
        .prepare('SELECT credits_used, cost_microusd FROM ai_credit_usage')
        .get()
    ).toEqual({ credits_used: 0, cost_microusd: 0 });
  });

  it.each([
    ['profile', 'admission'],
    ['all', 'admission'],
    ['profile', 'status'],
    ['all', 'status']
  ] as const)(
    'does not restore erased usage when delayed %s %s resumes',
    async (scope, flow) => {
      const route = setup(ZDR_VARS);
      const env = {
        ...route.env,
        PROJECT_STORAGE: emptyBucket,
        PROJECT_ROOM: idleRooms
      };
      sqlite!
        .prepare(
          `INSERT INTO ai_credit_usage (user_id, period, credits_used, cost_microusd)
      VALUES (?, ?, 5, 100000)`
        )
        .run(USER, new Date().toISOString().slice(0, 7));
      const paused = pausingAt(env.DB, 'INSERT INTO ai_credit_usage');
      const pending =
        flow === 'admission'
          ? propose({ ...env, DB: paused.db })
          : call({ ...env, DB: paused.db }, '/api/assistant/status');
      await paused.paused;
      let marker: unknown;
      const markerId: unknown = expect.stringMatching(/^budget-v1:/);
      try {
        const deleted = await call(env, '/api/account/delete-data', {
          method: 'POST',
          body: { scope, confirmation: EMAIL }
        });
        expect(deleted.status, await deleted.clone().text()).toBe(200);
        marker = sqlite!.prepare('SELECT * FROM ai_credit_usage').all();
        expect(marker).toEqual([
          expect.objectContaining({
            user_id: markerId,
            credits_used: 5,
            cost_microusd: 100000
          })
        ]);
        // A later sign-in must not revive the old request's authority.
        signInAgain('returning-session');
      } finally {
        paused.release();
      }
      const response = await pending;
      if (flow === 'admission') expect(response.status).toBe(401);
      expect(route.sent).toHaveLength(0);
      expect(sqlite!.prepare('SELECT * FROM ai_credit_usage').all()).toEqual(
        marker
      );
      for (const table of [
        'ai_credit_requests',
        'ai_rate_limits',
        'ai_concurrency_leases'
      ]) {
        expect(
          sqlite!.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
        ).toEqual({ n: 0 });
      }
    }
  );

  it.each(['revoked', 'erasing'] as const)(
    'refuses a first charge whose admitted session is %s before the charge transaction',
    async (state) => {
      const route = setup(ZDR_VARS);
      const paused = pausingAt(route.env.DB, 'INSERT INTO ai_rate_limits');
      const pending = propose({ ...route.env, DB: paused.db });
      await paused.paused;
      try {
        if (state === 'revoked') sqlite!.exec('DELETE FROM auth_sessions');
        else
          sqlite!
            .prepare(
              `INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, 'profile', 1, 1)`
            )
            .run(USER);
      } finally {
        paused.release();
      }
      expect((await pending).status).toBe(401);
      expect(route.sent).toHaveLength(0);
      for (const table of [
        'ai_credit_usage',
        'ai_credit_requests',
        'ai_rate_limits',
        'ai_concurrency_leases'
      ])
        expect(
          sqlite!.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
        ).toEqual({ n: 0 });
    }
  );

  it.each([false, true])(
    'checks the original session immediately before provider dispatch (personal=%s)',
    async (personal) => {
      const route = setup(ZDR_VARS, { personal });
      await route.ready;
      const paused = pausingAt(route.env.DB, 'SELECT 1 AS live WHERE');
      const pending = propose({ ...route.env, DB: paused.db });
      await paused.paused;
      try {
        sqlite!.exec('DELETE FROM auth_sessions');
      } finally {
        paused.release();
      }
      expect((await pending).status).toBe(401);
      expect(route.sent).toHaveLength(0);
      if (!personal) {
        expect(
          sqlite!
            .prepare('SELECT credits_used, cost_microusd FROM ai_credit_usage')
            .get()
        ).toEqual({ credits_used: 0, cost_microusd: 0 });
        expect(
          sqlite!
            .prepare('SELECT first_outcome, refunded FROM ai_credit_requests')
            .get()
        ).toEqual({ first_outcome: 'config_error', refunded: 1 });
      }
    }
  );

  it.each([
    [false, 'revoked'],
    [true, 'revoked'],
    [false, 'database-error'],
    [true, 'database-error']
  ] as const)(
    'settles a committed charge if dispatch fails (retry=%s, %s)',
    async (retry, failure) => {
      const route = setup(ZDR_VARS);
      let requestId: string | undefined;
      let priorCost = 0;
      if (retry) {
        const first = await route.post();
        await first.text();
        requestId = first.headers.get('x-openzcad-request-id')!;
        sqlite!
          .prepare(
            "UPDATE ai_credit_requests SET first_outcome = 'provider_error'"
          )
          .run();
        priorCost = Number(
          (
            sqlite!
              .prepare('SELECT cost_microusd FROM ai_credit_usage')
              .get() as { cost_microusd: number }
          ).cost_microusd
        );
      }
      const paused = pausingAt(
        route.env.DB,
        'SELECT 1 AS live WHERE',
        1,
        failure === 'database-error'
          ? new Error('D1 test read failed')
          : undefined
      );
      const pending = retry
        ? call(
            { ...route.env, DB: paused.db },
            `/api/assistant/proposals?retryOf=${requestId}&retryReason=provider`,
            {
              method: 'POST',
              body: { prompt: 'Make a box', retryAttempt: 1, digest }
            }
          )
        : propose({ ...route.env, DB: paused.db });
      await paused.paused;
      try {
        if (failure === 'revoked') sqlite!.exec('DELETE FROM auth_sessions');
      } finally {
        paused.release();
      }
      const response = await pending;
      if (failure === 'revoked') expect(response.status).toBe(401);
      else expect(response.status).toBeGreaterThanOrEqual(500);
      expect(route.sent).toHaveLength(retry ? 1 : 0);
      expect(
        sqlite!
          .prepare('SELECT credits_used, cost_microusd FROM ai_credit_usage')
          .get()
      ).toEqual({ credits_used: 0, cost_microusd: priorCost });
      expect(
        sqlite!
          .prepare(
            'SELECT first_outcome, retry_outcome, refunded FROM ai_credit_requests'
          )
          .get()
      ).toEqual({
        first_outcome: retry ? 'provider_error' : 'config_error',
        retry_outcome: retry ? 'config_error' : null,
        refunded: 1
      });
      expect(
        sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_concurrency_leases').get()
      ).toEqual({ n: 0 });
    }
  );

  it.each([null, 'provider_error'] as const)(
    'refuses a revoked session before updating an existing retry (%s)',
    async (outcome) => {
      const route = setup(ZDR_VARS);
      const first = await route.post();
      await first.text();
      const requestId = first.headers.get('x-openzcad-request-id')!;
      sqlite!
        .prepare(
          'UPDATE ai_credit_requests SET first_outcome = ? WHERE request_id = ?'
        )
        .run(outcome, requestId);
      const before = sqlite!.prepare('SELECT * FROM ai_credit_requests').all();
      const beforeUsage = sqlite!
        .prepare('SELECT * FROM ai_credit_usage')
        .all();
      const paused = pausingAt(route.env.DB, 'SET pending_polls');
      const pending = call(
        { ...route.env, DB: paused.db },
        `/api/assistant/proposals?retryOf=${requestId}&retryReason=provider`,
        {
          method: 'POST',
          body: { prompt: 'Make a box', retryAttempt: 1, digest }
        }
      );
      await paused.paused;
      try {
        sqlite!.exec('DELETE FROM auth_sessions');
      } finally {
        paused.release();
      }
      expect((await pending).status).toBe(401);
      expect(sqlite!.prepare('SELECT * FROM ai_credit_requests').all()).toEqual(
        before
      );
      expect(sqlite!.prepare('SELECT * FROM ai_credit_usage').all()).toEqual(
        beforeUsage
      );
      expect(route.sent).toHaveLength(1);
    }
  );

  it.each(['ai_credit_usage', 'ai_credit_requests'])(
    'marks the hosted ledger unready and refuses funding if %s disappears',
    async (table) => {
      const route = setup(ZDR_VARS);
      sqlite!.exec(`DROP TABLE ${table}`);
      const response = await propose(route.env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'AI_CREDITS_UNAVAILABLE'
      });
      expect(route.sent).toHaveLength(0);
      expect(await (await call(route.env, '/api/health')).json()).toMatchObject(
        { assistantCreditStorageReady: false }
      );
      expect(
        await (await call(route.env, '/api/assistant/status')).json()
      ).toMatchObject({ configured: false });
    }
  );

  it('refuses before fetch when the remaining spend cannot cover the next request', async () => {
    const route = setup(ZDR_VARS);
    sqlite!
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, cost_microusd) VALUES (?, ?, 299999)'
      )
      .run(USER, new Date().toISOString().slice(0, 7));
    const response = await propose(route.env);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      code: 'AI_CREDITS_EXHAUSTED'
    });
    expect(route.sent).toHaveLength(0);
  });

  it('releases both reservations for upstream HTTP failures and admits the next proposal', async () => {
    const route = setup(ZDR_VARS);
    const spend = () =>
      sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get();
    sqlite!
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, cost_microusd) VALUES (?, ?, 1000)'
      )
      .run(USER, new Date().toISOString().slice(0, 7));
    route.failWith(502);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = await route.post();
    expect(first.status).toBe(502);
    expect(spend()).toEqual({ cost_microusd: 1000 });
    const requestId = first.headers.get('x-openzcad-request-id');
    expect(requestId).toBeTruthy();
    const retry = await route.post(
      `?retryOf=${requestId}&retryReason=provider`,
      1
    );
    expect(retry.status).toBe(502);
    expect(spend()).toEqual({ cost_microusd: 1000 });
    route.succeed(false);
    const next = await route.post();
    expect(next.status, await next.clone().text()).toBe(200);
    await next.text();
    expect(route.sent).toHaveLength(3);
  });

  it('reserves more for a larger prompt and admits small requests at a higher prompt price', async () => {
    const route = setup({ ...ZDR_VARS, AI_ZDR_MAX_PROMPT_PRICE: '0.29' });
    const spend = () =>
      Number(
        sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get()
          ?.cost_microusd ?? 0
      );
    const small = await route.post();
    expect(small.status, await small.clone().text()).toBe(200);
    await small.text();
    const smallCost = spend();
    expect(smallCost).toBeGreaterThan(0);
    expect(smallCost).toBeLessThan(100_000);
    const large = await route.post('', 0, '左'.repeat(3_900));
    expect(large.status, await large.clone().text()).toBe(200);
    await large.text();
    expect(spend() - smallCost).toBeGreaterThan(smallCost);
  });

  it('keeps provider-reported cost even for an HTTP error', async () => {
    const route = setup(ZDR_VARS);
    route.failWith(502, 0.002);
    const response = await route.post();
    expect(response.status).toBe(502);
    expect(
      sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get()
    ).toEqual({ cost_microusd: 2_000 });
  });

  it('keeps a bounded spend estimate when an accepted stream is stopped', async () => {
    const route = setup(ZDR_VARS);
    route.stall();
    const spend = () =>
      Number(
        sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get()
          ?.cost_microusd ?? 0
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await route.post();
      expect(response.status).toBe(200);
      const estimated = spend();
      await response.body!.cancel();
      expect(spend()).toBe(estimated);
    }
    expect(spend()).toBeGreaterThan(0);
    expect(spend()).toBeLessThan(100_000);
    route.succeed(false);
    const next = await route.post();
    expect(next.status, await next.clone().text()).toBe(200);
    await next.text();
  });

  it('keeps spend reserved for overlapping provider streams', async () => {
    const route = setup({ ...ZDR_VARS, AI_ACCOUNT_CONCURRENCY_LIMIT: '4' });
    const spend = () =>
      Number(
        sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get()
          ?.cost_microusd ?? 0
      );
    const sample = await route.post();
    await sample.text();
    expect(sample.status).toBe(200);
    const oneReservation = spend();
    expect(oneReservation).toBeGreaterThan(0);
    Object.assign(route.env, {
      AI_FREE_MONTHLY_COST_CEILING_USD: (
        (4 * oneReservation - 1) /
        1_000_000
      ).toFixed(6)
    });
    // Each request clears the isolate's upload guard before the next one
    // enters. Accepted provider streams stay open with their reserves held.
    route.stall();
    const responses: Response[] = [];
    try {
      for (let i = 0; i < 4; i++) responses.push(await route.post());
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 200, 429, 429
      ]);
      expect(route.sent).toHaveLength(3);
      expect(
        sqlite!.prepare('SELECT COUNT(*) AS n FROM ai_concurrency_leases').get()
      ).toEqual({ n: 2 });
      for (const response of responses) {
        if (!response.ok)
          expect(await response.json()).toMatchObject({
            code: 'AI_CREDITS_EXHAUSTED'
          });
      }
      expect(spend()).toBe(3 * oneReservation);
    } finally {
      for (const response of responses) {
        if (response.ok) await response.body?.cancel();
      }
    }
    expect(spend()).toBe(3 * oneReservation);
  });
});

describe('personal credentials stay with the route they were saved for', () => {
  const path = '/api/settings/assistant-credential';
  const credential = {
    token: 'sk-test-route-key',
    expectedRevision: 1,
    provider: 'openrouter'
  };

  async function providerSwitch(env: Record<string, unknown>) {
    const read = await call(env, '/api/settings');
    const { settings, revision } = (await read.json()) as {
      settings: AppSettings;
      revision: number;
    };
    return {
      expectedRevision: revision,
      settings: {
        ...settings,
        assistant: {
          ...settings.assistant,
          provider: 'openai',
          credentialSource: 'personal'
        }
      }
    };
  }

  it.each([
    [
      'https://Models.example.com/v1/responses',
      'https://models.example.com/v1/responses'
    ],
    ['https://models.example.com', 'https://models.example.com/'],
    ['https://models.example.com/', 'https://models.example.com/']
  ])('matches the saved endpoint for %s', async (baseUrl, canonical) => {
    const route = setup({
      ...ZDR_VARS,
      AI_ALLOWED_BASE_URL_HOSTS: 'models.example.com'
    });
    await saveSettings(route.env, {
      provider: 'responses-compatible',
      credentialSource: 'personal',
      baseUrl
    });
    const response = await call(route.env, path, {
      method: 'PUT',
      body: {
        ...credential,
        expectedRevision: 2,
        provider: 'responses-compatible',
        baseUrl
      }
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({
      settings: { assistant: { baseUrl: canonical } },
      credential: { stored: true }
    });
  });

  it('invalidates an old-route key saved before the route CAS commits', async () => {
    const route = setup(ZDR_VARS);
    const body = await providerSwitch(route.env);
    const paused = pausingAt(route.env.DB, 'UPDATE user_settings');
    const switchRoute = call({ ...route.env, DB: paused.db }, '/api/settings', {
      method: 'PATCH',
      body
    });
    await paused.paused;
    try {
      expect(
        (await call(route.env, path, { method: 'PUT', body: credential }))
          .status
      ).toBe(200);
    } finally {
      paused.release();
    }
    expect((await switchRoute).status).toBe(200);
    expect((await route.post('?route=personal')).status).toBe(503);
    expect(route.sent).toHaveLength(0);
    expect(
      sqlite!.prepare('SELECT COUNT(*) AS n FROM user_ai_credentials').get()
    ).toEqual({ n: 0 });
  });

  it('preserves the winning route’s key when a competing route CAS loses', async () => {
    const route = setup(ZDR_VARS);
    const body = await providerSwitch(route.env);
    const paused = pausingAt(route.env.DB, 'UPDATE user_settings');
    const losing = call({ ...route.env, DB: paused.db }, '/api/settings', {
      method: 'PATCH',
      body
    });
    await paused.paused;
    try {
      await saveSettings(route.env, { credentialSource: 'personal' });
      const saved = await call(route.env, path, {
        method: 'PUT',
        body: { ...credential, expectedRevision: 2 }
      });
      expect(saved.status, await saved.clone().text()).toBe(200);
    } finally {
      paused.release();
    }
    expect((await losing).status).toBe(409);
    const response = await route.post('?route=personal');
    expect(response.status, await response.clone().text()).toBe(200);
    await response.text();
    expect(route.sent).toHaveLength(1);
  });

  it('refuses a stale credential write after a route switch commits during save', async () => {
    const route = setup(ZDR_VARS);
    const paused = pausingAt(route.env.DB, 'INSERT INTO user_ai_credentials');
    const saving = call({ ...route.env, DB: paused.db }, path, {
      method: 'PUT',
      body: credential
    });
    await paused.paused;
    try {
      await saveSettings(route.env, {
        provider: 'openai',
        credentialSource: 'personal'
      });
    } finally {
      paused.release();
    }
    expect((await saving).status).toBe(409);
    expect((await route.post('?route=personal')).status).toBe(503);
    expect(route.sent).toHaveLength(0);
  });

  it.each([
    "route_fingerprint = 'old-route'",
    'settings_revision = settings_revision - 1',
    'route_fingerprint = NULL, settings_revision = NULL'
  ])('does not resolve an unbound key with %s', async (assignment) => {
    const route = setup(ZDR_VARS, { personal: true });
    const baseline = await route.post();
    expect(baseline.status).toBe(200);
    await baseline.text();
    sqlite!.exec(`UPDATE user_ai_credentials SET ${assignment}`);
    const response = await route.post();
    expect(response.status).toBe(503);
    expect(route.sent).toHaveLength(1);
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
      AI_IDENTITY_PEPPER: 'free-ceiling-metadata-test-only',
      AI_ACCOUNT_RATE_LIMIT_REQUESTS: '1000',
      AI_ACCOUNT_COST_LIMIT_UNITS: '10000',
      AI_ACCOUNT_CONCURRENCY_LIMIT: '100',
      ...vars
    };
    const send = async (retryOf?: string, reservedCostMicroUsd = 0) => {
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
          reservedCostMicroUsd,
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

  it('reserves spend atomically when separate isolates reach the ledger together', async () => {
    const { send } = ledger({
      ...ZDR_VARS,
      AI_FREE_MONTHLY_COST_CEILING_USD: '0.000299'
    });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => send(undefined, 100))
    );
    expect(results.filter(({ permit }) => permit.allowed)).toHaveLength(2);
    for (const { permit } of results) {
      if (!permit.allowed) {
        expect(permit.response.status).toBe(429);
        expect(await permit.response.json()).toMatchObject({
          code: 'AI_CREDITS_EXHAUSTED'
        });
      }
    }
    expect(
      sqlite!.prepare('SELECT cost_microusd FROM ai_credit_usage').get()
    ).toEqual({ cost_microusd: 200 });
  });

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
