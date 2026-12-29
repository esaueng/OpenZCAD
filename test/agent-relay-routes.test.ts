/**
 * The agent relay's Worker routes (L21 slice B3) over a migrated SQLite D1:
 * the shim's slot opening needs no account but is rate-limited per address
 * and refused to browsers; the tab's claim needs a signed-in session from
 * the app's own origin, carries its tier's D5 limits, and ends when that
 * session signs out.
 */
import { createHash } from 'node:crypto';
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
import {
  AGENT_RELAY_CLOSE,
  AGENT_RELAY_ROUTE,
  AGENT_RELAY_SESSION_RECHECK_MS,
  AGENT_RELAY_SLOT_OPENS_PER_MINUTE,
  AGENT_RELAY_TIER_LIMITS
} from '../apps/web/worker/agentRelay';
import {
  RelayNamespaces,
  frame,
  installRelaySocketGlobals,
  slotId
} from './support/agent-relay-harness';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

let globals: ReturnType<typeof installRelaySocketGlobals>;

beforeAll(() => {
  globals = installRelaySocketGlobals();
});

afterAll(() => {
  globals.restore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ORIGIN = 'https://beta.zcad.app';
const TOKEN = 't'.repeat(43);
const PREMIUM_TOKEN = 'p'.repeat(43);
const IOS_TOKEN = 'i'.repeat(43);

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const IOS_APP_ID = 'ABCDE12345.app.openzcad.test';

function harness(options: { binding?: boolean } = {}) {
  const db = migratedDatabase();
  const now = Math.floor(Date.now() / 1000);
  for (const [user, email, token] of [
    ['user_free', 'free@example.com', TOKEN],
    ['user_premium', 'premium@example.com', PREMIUM_TOKEN]
  ] as const) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(user, email, new Date().toISOString());
    db.prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?)`
    ).run(tokenHash(token), user, now, now + 30 * 24 * 60 * 60);
  }
  const base = {
    ENVIRONMENT: 'beta' as const,
    AUTH_MODE: 'email-code' as const,
    AUTH_SESSION_DAYS: '30',
    AUTH_OTP_PEPPER: 'test-pepper',
    PREMIUM_USER_EMAILS: 'premium@example.com',
    // Native sign-in is on only where email sign-in is fully configured.
    DESKTOP_AUTH_ENABLED: 'true',
    EMAIL: { send: async () => ({ messageId: 'unused' }) },
    AUTH_EMAIL_FROM: 'login@auth.example.com',
    TURNSTILE_SITE_KEY: 'site-key',
    TURNSTILE_SECRET_KEY: 'turnstile-secret',
    IOS_APP_ATTEST_APP_ID: IOS_APP_ID,
    DB: sqliteD1(db)
  };
  const relays = new RelayNamespaces(base);
  const forwarded: Request[] = [];
  const env =
    options.binding === false
      ? base
      : {
          ...base,
          AGENT_RELAY: {
            getByName: (name: string) => {
              const relay = relays.relay(name);
              return {
                fetch: (request: Request) => {
                  forwarded.push(request);
                  return relay.fetch(request);
                }
              };
            }
          },
          AGENT_RELAY_ACCOUNTS: relays.env.AGENT_RELAY_ACCOUNTS
        };
  return {
    db,
    // The fake relay namespace stands in for the runtime's stubs.
    env: env as unknown as Parameters<typeof worker.fetch>[1],
    relays,
    forwarded
  };
}

function shimRequest(
  slot: string,
  headers: Record<string, string> = {}
): Request {
  return new Request(`${ORIGIN}/api/agent-relay/slots/${slot}/shim`, {
    headers: {
      upgrade: 'websocket',
      'cf-connecting-ip': '203.0.113.7',
      ...headers
    }
  });
}

function tabRequest(
  slot: string,
  token: string | null = TOKEN,
  headers: Record<string, string> = {}
): Request {
  return new Request(
    `${ORIGIN}/api/agent-relay/slots/${slot}/tab?consentProtocol=2`,
    {
      headers: {
        upgrade: 'websocket',
        origin: ORIGIN,
        ...(token ? { cookie: `__Host-openzcad_session=${token}` } : {}),
        ...headers
      }
    }
  );
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

describe('agent relay routes', () => {
  it('accepts only canonical 128-bit slot ids', () => {
    expect(
      AGENT_RELAY_ROUTE.test(`/api/agent-relay/slots/${slotId(1)}/shim`)
    ).toBe(true);
    // 22 characters whose last one carries non-zero unused bits.
    expect(
      AGENT_RELAY_ROUTE.test(`/api/agent-relay/slots/${'A'.repeat(21)}B/shim`)
    ).toBe(false);
    expect(
      AGENT_RELAY_ROUTE.test(`/api/agent-relay/slots/${'A'.repeat(23)}/shim`)
    ).toBe(false);
    expect(
      AGENT_RELAY_ROUTE.test(`/api/agent-relay/slots/${slotId(1)}/other`)
    ).toBe(false);
  });

  it('answers 501 where the deployment has no relay binding', async () => {
    const { env } = harness({ binding: false });
    const response = await worker.fetch(shimRequest(slotId(2)), env);
    expect(response.status).toBe(501);
    expect(await code(response)).toBe('FEATURE_DISABLED');
  });

  it('opens a slot for the shim with no account and no credentials forwarded', async () => {
    const { env, forwarded } = harness();
    const response = await worker.fetch(
      shimRequest(slotId(3), {
        cookie: `__Host-openzcad_session=${TOKEN}`,
        authorization: 'Bearer leaked',
        'x-openzcad-agent-relay-account': 'user_free'
      }),
      env
    );
    expect(response.status).toBe(101);
    const sent = forwarded.at(-1)!;
    expect(new URL(sent.url).pathname).toBe('/shim');
    expect([...sent.headers.keys()].sort()).toEqual([
      'upgrade',
      'x-openzcad-agent-relay-slot'
    ]);
  });

  it('refuses a shim slot opened by a browser page or without an upgrade', async () => {
    const { env } = harness();
    const browser = await worker.fetch(
      shimRequest(slotId(4), { origin: 'https://evil.example' }),
      env
    );
    expect(browser.status).toBe(403);
    const sameSite = await worker.fetch(
      shimRequest(slotId(4), { origin: ORIGIN }),
      env
    );
    expect(sameSite.status).toBe(403);
    const plain = await worker.fetch(
      new Request(`${ORIGIN}/api/agent-relay/slots/${slotId(4)}/shim`),
      env
    );
    expect(plain.status).toBe(426);
  });

  // The limiter counts fixed one-minute windows of `Date.now()`, so a burst
  // on the real clock that crosses hh:mm:00 lands its eleventh opening in a
  // fresh window (#3182). Freeze `Date` only — the route's async I/O keeps
  // real timers — at an offset into the current minute: mid-minute, and
  // hh:mm:59.9. SQLite's own `unixepoch()` stays real, so the frozen clock
  // stays within a minute of it.
  it.each([
    ['mid-minute', 30_000],
    ['at hh:mm:59.9', 59_900]
  ])('rate-limits slot openings per client address (%s)', async (_, offset) => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(minute + offset);
    const { env } = harness();
    for (let index = 0; index < AGENT_RELAY_SLOT_OPENS_PER_MINUTE; index += 1) {
      const response = await worker.fetch(
        shimRequest(slotId(100 + index)),
        env
      );
      expect(response.status).toBe(101);
    }
    const limited = await worker.fetch(shimRequest(slotId(200)), env);
    expect(limited.status).toBe(429);
    const elsewhere = await worker.fetch(
      shimRequest(slotId(201), { 'cf-connecting-ip': '198.51.100.9' }),
      env
    );
    expect(elsewhere.status).toBe(101);
    // The next window counts afresh.
    vi.setSystemTime(minute + 60_000);
    const nextWindow = await worker.fetch(shimRequest(slotId(202)), env);
    expect(nextWindow.status).toBe(101);
  });

  it('refuses a signed-out or cross-site claim', async () => {
    const { env } = harness();
    await worker.fetch(shimRequest(slotId(5)), env);
    const signedOut = await worker.fetch(tabRequest(slotId(5), null), env);
    expect(signedOut.status).toBe(401);
    const forged = await worker.fetch(
      tabRequest(slotId(5), 'x'.repeat(43)),
      env
    );
    expect(forged.status).toBe(401);
    const crossSite = await worker.fetch(
      tabRequest(slotId(5), TOKEN, { origin: 'https://evil.example' }),
      env
    );
    expect(crossSite.status).toBe(403);
    // The slot is still there for the real tab.
    expect((await worker.fetch(tabRequest(slotId(5)), env)).status).toBe(101);
  });

  it('refuses an old cached client claim and leaves the slot available for an upgraded client', async () => {
    const { env } = harness();
    const slot = slotId(225);
    await worker.fetch(shimRequest(slot), env);
    const current = tabRequest(slot);
    const old = new Request(
      current.url.replace('?consentProtocol=2', ''),
      current
    );
    expect((await worker.fetch(old, env)).status).toBe(409);
    expect((await worker.fetch(tabRequest(slot), env)).status).toBe(101);
  });

  it('passes each tier its D5 limits and the session credential', async () => {
    const { env, forwarded } = harness();
    await worker.fetch(shimRequest(slotId(6)), env);
    expect((await worker.fetch(tabRequest(slotId(6)), env)).status).toBe(101);
    const free = forwarded.at(-1)!;
    expect(free.headers.get('x-openzcad-agent-relay-account')).toBe(
      'user_free'
    );
    expect(
      JSON.parse(free.headers.get('x-openzcad-agent-relay-limits')!)
    ).toEqual(AGENT_RELAY_TIER_LIMITS.free);
    expect(
      JSON.parse(free.headers.get('x-openzcad-agent-relay-credential')!)
    ).toEqual({ table: 'auth_sessions', tokenHash: tokenHash(TOKEN) });
    expect(free.headers.get('cookie')).toBeNull();

    await worker.fetch(shimRequest(slotId(7)), env);
    expect(
      (await worker.fetch(tabRequest(slotId(7), PREMIUM_TOKEN), env)).status
    ).toBe(101);
    expect(
      JSON.parse(
        forwarded.at(-1)!.headers.get('x-openzcad-agent-relay-limits')!
      )
    ).toEqual(AGENT_RELAY_TIER_LIMITS.premium);
    expect(AGENT_RELAY_TIER_LIMITS).toEqual({
      free: { sessions: 1, monthlyBytes: 1024 ** 3 },
      premium: { sessions: 3, monthlyBytes: 10 * 1024 ** 3 }
    });
  });

  it('admits the attested iOS app and refuses it once its key is not accepted', async () => {
    const { db, env, relays } = harness();
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      `INSERT INTO ios_app_attest_keys
         (key_id, app_id, public_key, environment, sign_count, created_at,
          last_used_at)
       VALUES ('key_ios', ?, 'cHVibGlj', 'production', 0, ?, ?)`
    ).run(IOS_APP_ID, now, now);
    db.prepare(
      `INSERT INTO desktop_access_tokens
         (token_hash, session_id, user_id, client_id, created_at, expires_at,
          app_attest_key_id)
       VALUES (?, 'session_ios', 'user_free', 'openzcad-ios', ?, ?, 'key_ios')`
    ).run(tokenHash(IOS_TOKEN), now, now + 3600);
    const slot = slotId(12);
    await worker.fetch(shimRequest(slot), env);
    const response = await worker.fetch(
      tabRequest(slot, null, { authorization: `Bearer ${IOS_TOKEN}` }),
      env
    );
    expect(response.status).toBe(101);
    const tab = globals.serverSockets.at(-1)!;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect(tab.closed).toBeNull();

    const credential = {
      table: 'desktop_access_tokens' as const,
      tokenHash: tokenHash(IOS_TOKEN)
    };
    const account = relays.account('user_free');
    db.exec(`UPDATE ios_app_attest_keys SET environment = 'development'`);
    await expect(
      account.admit('user_free', slotId(13), 3, credential)
    ).rejects.toThrow('no longer signed in');
    vi.setSystemTime(Date.now() + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect(tab.closed?.code).toBe(AGENT_RELAY_CLOSE.sessionEnded);
  });

  it('refuses a second session for a Free account', async () => {
    const { env } = harness();
    await worker.fetch(shimRequest(slotId(8)), env);
    await worker.fetch(shimRequest(slotId(9)), env);
    expect((await worker.fetch(tabRequest(slotId(8)), env)).status).toBe(101);
    const second = await worker.fetch(tabRequest(slotId(9)), env);
    expect(second.status).toBe(429);
    expect(await code(second)).toBe('AGENT_RELAY_SESSION_LIMIT');
  });

  it('ends the relay session when the claiming session signs out', async () => {
    const { db, env, relays } = harness();
    const slot = slotId(10);
    await worker.fetch(shimRequest(slot), env);
    const shim = globals.serverSockets.at(-1)!;
    await worker.fetch(tabRequest(slot), env);
    const tab = globals.serverSockets.at(-1)!;
    await relays
      .relay(slot)
      .webSocketMessage(shim as unknown as WebSocket, frame(1252));
    expect(tab.frames()).toHaveLength(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect(tab.closed).toBeNull();

    db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(
      tokenHash(TOKEN)
    );
    vi.setSystemTime(Date.now() + AGENT_RELAY_SESSION_RECHECK_MS);
    await relays.relay(slot).alarm();
    expect(tab.closed?.code).toBe(AGENT_RELAY_CLOSE.sessionEnded);
    expect(shim.closed?.code).toBe(AGENT_RELAY_CLOSE.sessionEnded);
  });
});
