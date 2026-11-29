import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ACCOUNT_PROJECTS,
  MAX_ACCOUNT_STORAGE_BYTES,
  toUserId
} from '@openzcad/shared';
import {
  accountEntitlements,
  D1R2PersistenceService
} from '@openzcad/cloudflare-adapters';
import { deleteAccountData } from '../apps/web/worker/accountDeletion';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

import {
  assistantProviderIdentity,
  authenticateBrowserSession,
  authenticateRequest,
  clearSessionCookie,
  createSessionCookie,
  generateLoginCode,
  getAuthConfig,
  getBrowserAuthConfig,
  provisionQaTurnstileCookie,
  hashLoginCode,
  identifyAssistantRequest,
  loginEmail,
  normalizeEmail,
  startEmailLogin,
  verifyEmailLogin
} from '../apps/web/worker/auth';

function emptyD1(): D1Database {
  const statement = {
    bind() {
      return statement;
    },
    async run() {
      return { success: true, meta: { changes: 0 } };
    },
    async first() {
      return null;
    },
    async all() {
      return { results: [] };
    }
  };
  return {
    prepare() {
      return statement;
    },
    async batch() {
      return [];
    }
  };
}

async function verificationD1(
  code: string,
  options: { stallLegacyIncorrectUpdates?: boolean } = {}
) {
  const challengeId = 'challenge-verification-test';
  const email = 'person@example.com';
  const secret = 'test-pepper';
  let attempts = 0;
  let consumedAt: number | null = null;
  let incorrectUpdates = 0;
  const sessionHashes = new Set<string>();
  const expiresAt = Math.floor(Date.now() / 1000) + 600;
  let releaseLegacyIncorrectUpdates!: () => void;
  const legacyIncorrectUpdateGate = new Promise<void>((resolve) => {
    releaseLegacyIncorrectUpdates = resolve;
  });
  const codeHash = await hashLoginCode(challengeId, email, code, secret);

  function prepare(query: string): D1PreparedStatement {
    let values: unknown[] = [];
    const statement: D1PreparedStatement = {
      bind(...nextValues: unknown[]) {
        values = nextValues;
        return statement;
      },
      async first<T>() {
        if (query.includes('FROM auth_email_challenges')) {
          return {
            id: challengeId,
            email,
            code_hash: codeHash,
            attempts,
            expires_at: expiresAt,
            consumed_at: consumedAt
          } as T;
        }
        return null;
      },
      async run() {
        if (query.includes('INSERT INTO auth_sessions')) {
          if (
            consumedAt !== null ||
            attempts >= Number(values[6]) ||
            expiresAt < Number(values[7])
          ) {
            return { success: true, meta: { changes: 0 } };
          }
          sessionHashes.add(String(values[0]));
          return { success: true, meta: { changes: 1 } };
        }
        if (query.includes('SET attempts = attempts + 1')) {
          incorrectUpdates += 1;
          if (
            options.stallLegacyIncorrectUpdates &&
            !query.includes('AND attempts < ?')
          ) {
            await legacyIncorrectUpdateGate;
          }
          if (
            consumedAt !== null ||
            attempts >= Number(values[1]) ||
            expiresAt < Number(values[2])
          ) {
            return { success: true, meta: { changes: 0 } };
          }
          attempts += 1;
          return { success: true, meta: { changes: 1 } };
        }
        if (
          query.includes('UPDATE auth_email_challenges') &&
          query.includes('SET consumed_at')
        ) {
          if (
            consumedAt !== null ||
            (query.includes('FROM auth_sessions') &&
              !sessionHashes.has(String(values[2])))
          ) {
            return { success: true, meta: { changes: 0 } };
          }
          consumedAt = Number(values[0]);
        }
        return { success: true, meta: { changes: 1 } };
      },
      async all() {
        return { results: [] };
      }
    };
    return statement;
  }

  const db: D1Database = {
    prepare,
    async batch(statements) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    }
  };
  return {
    db,
    challengeId,
    email,
    secret,
    attempts: () => attempts,
    consumedAt: () => consumedAt,
    incorrectUpdates: () => incorrectUpdates,
    releaseLegacyIncorrectUpdates
  };
}

function loginStartD1() {
  const rates = new Map<string, number>();
  let challenge:
    | {
        id: string;
        email: string;
        codeHash: string;
        expiresAt: number;
      }
    | undefined;

  function prepare(query: string): D1PreparedStatement {
    let values: unknown[] = [];
    const statement: D1PreparedStatement = {
      bind(...nextValues: unknown[]) {
        values = nextValues;
        return statement;
      },
      async first<T>() {
        // The login limiter counts with RETURNING, and only while the
        // window has room (`values[2]` is the limit).
        if (
          query.includes('INSERT INTO auth_rate_limits') &&
          query.includes('RETURNING request_count')
        ) {
          const bucket = String(values[0]);
          const count = rates.get(bucket) ?? 0;
          if (count >= Number(values[2])) return null;
          rates.set(bucket, count + 1);
          return { request_count: count + 1 } as T;
        }
        return null;
      },
      async run() {
        if (query.includes('INSERT INTO auth_email_challenges')) {
          challenge = {
            id: String(values[0]),
            email: String(values[1]),
            codeHash: String(values[2]),
            expiresAt: Number(values[4])
          };
        }
        return { success: true, meta: { changes: 1 } };
      },
      async all() {
        return { results: [] };
      }
    };
    return statement;
  }

  const db: D1Database = {
    prepare,
    async batch(statements) {
      return Promise.all(statements.map((statement) => statement.run()));
    }
  };
  return { db, challenge: () => challenge };
}

/**
 * Real sign-in code flow for one email on migrated SQLite, with Turnstile
 * and the email binding stubbed. `start(ip)` requests a code from that
 * address; `sent` holds every emailed code in order.
 */
function signInHarness(email = 'person@example.com') {
  const sent: string[] = [];
  const env = {
    ENVIRONMENT: 'beta' as const,
    AUTH_MODE: 'email-code' as const,
    DB: sqliteD1(migratedDatabase()),
    EMAIL: {
      send: async (message: EmailMessageBuilder) => {
        sent.push(message.subject.slice(0, 6));
        return { messageId: `message-${sent.length}` };
      }
    },
    AUTH_EMAIL_FROM: 'login@auth.example.com',
    AUTH_OTP_PEPPER: 'test-pepper',
    TURNSTILE_SITE_KEY: 'site-key',
    TURNSTILE_SECRET_KEY: 'turnstile-secret'
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        success: true,
        action: 'email-code',
        hostname: 'example.com'
      })
    )
  );
  const start = (ip: string, cookie?: string) =>
    startEmailLogin(
      new Request('https://example.com/api/auth/email/start', {
        headers: {
          'cf-connecting-ip': ip,
          ...(cookie === undefined ? {} : { cookie })
        }
      }),
      { email, turnstileToken: 'turnstile-token' },
      env
    );
  const verify = (challengeId: string, code: string) =>
    verifyEmailLogin({ challengeId, code }, env);
  return { env, sent, start, verify };
}

/** The `name=value` pair a browser sends back for a Set-Cookie line. */
function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0]!;
}

function wrongCode(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worker authentication', () => {
  it('requires email-code configuration for browser session authorization', async () => {
    for (const env of [
      {
        ENVIRONMENT: 'development' as const,
        AUTH_MODE: 'development' as const
      },
      { ENVIRONMENT: 'beta' as const, AUTH_MODE: 'development' as const },
      { ENVIRONMENT: 'beta' as const, AUTH_MODE: 'email-code' as const },
      { ENVIRONMENT: 'beta' as const }
    ]) {
      await expect(
        authenticateBrowserSession(new Request('https://example.com'), env)
      ).rejects.toMatchObject({ failure: 'configuration' });
    }
  });

  it('allows explicit development authentication only in development', async () => {
    await expect(
      authenticateRequest(new Request('https://example.com'), {
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'development'
      })
    ).rejects.toThrow(/disabled/);

    await expect(
      authenticateRequest(new Request('https://example.com'), {
        ENVIRONMENT: 'development',
        AUTH_MODE: 'development'
      })
    ).resolves.toMatchObject({
      userId: 'user_beta_dev',
      mode: 'development'
    });
  });

  it('fails closed when the authentication mode is absent', async () => {
    await expect(
      authenticateRequest(new Request('https://example.com'), {
        ENVIRONMENT: 'beta'
      })
    ).rejects.toThrow(/not configured/);
  });

  it('requires a valid email-code session cookie', async () => {
    await expect(
      authenticateRequest(new Request('https://example.com'), {
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        DB: emptyD1()
      })
    ).rejects.toThrow('Authentication required.');

    await expect(
      authenticateRequest(
        new Request('https://example.com', {
          headers: {
            cookie: '__Host-openzcad_session=expired-session-token'
          }
        }),
        {
          ENVIRONMENT: 'beta',
          AUTH_MODE: 'email-code',
          DB: emptyD1()
        }
      )
    ).rejects.toThrow('session expired');
  });

  it('publishes email login only when every server binding is ready', () => {
    expect(
      getAuthConfig({
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        DB: emptyD1(),
        EMAIL: { send: async () => ({ messageId: 'message-test' }) },
        AUTH_EMAIL_FROM: 'login@auth.example.com',
        AUTH_OTP_PEPPER: 'test-pepper',
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET_KEY: 'secret-key'
      })
    ).toEqual({
      mode: 'email-code',
      emailCodeEnabled: true,
      turnstileSiteKey: 'site-key'
    });

    expect(
      getAuthConfig({
        ENVIRONMENT: 'beta',
        AUTH_MODE: 'email-code',
        DB: emptyD1()
      })
    ).toMatchObject({
      mode: 'email-code',
      emailCodeEnabled: false
    });
  });

  it('requires the dedicated secret when the stable widget is selected', async () => {
    const env = {
      AUTH_MODE: 'email-code' as const,
      DB: emptyD1(),
      EMAIL: { send: async () => ({ messageId: 'message-test' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: 'test-pepper',
      TURNSTILE_SITE_KEY: 'stable-site-key',
      TURNSTILE_SECRET_KEY: 'default-secret',
      TURNSTILE_USE_STABLE_SECRET: 'true'
    };
    expect(getAuthConfig(env)).toEqual({
      mode: 'email-code',
      emailCodeEnabled: false,
      turnstileSiteKey: 'stable-site-key'
    });
    await expect(
      startEmailLogin(
        new Request('https://example.com/api/auth/email/start'),
        { email: 'person@example.com', turnstileToken: 'turnstile-token' },
        env
      )
    ).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
  });

  it('normalizes email and protects low-entropy codes with an HMAC', async () => {
    expect(normalizeEmail('  Person@Example.COM ')).toBe('person@example.com');
    expect(() => normalizeEmail('not-an-email')).toThrow('valid email');

    const first = await hashLoginCode(
      'challenge-1',
      'person@example.com',
      '123456',
      'test-secret'
    );
    const second = await hashLoginCode(
      'challenge-1',
      'person@example.com',
      '123456',
      'test-secret'
    );
    expect(first).toBe(second);
    expect(first).not.toContain('123456');
    expect(generateLoginCode()).toMatch(/^\d{6}$/);
  });

  it('issues host-only secure session cookies and clears them symmetrically', () => {
    expect(createSessionCookie('opaque-token', 3600)).toBe(
      '__Host-openzcad_session=opaque-token; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600'
    );
    expect(clearSessionCookie()).toBe(
      '__Host-openzcad_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'
    );
  });

  it.each([
    {
      channel: 'default',
      useStableSecret: undefined,
      secret: 'turnstile-secret'
    },
    { channel: 'stable', useStableSecret: 'true', secret: 'stable-secret' }
  ])(
    'validates $channel Turnstile and sends a single-use email code',
    async ({ useStableSecret, secret }) => {
      const fixture = loginStartD1();
      const send = vi.fn(async (_message: EmailMessageBuilder) => ({
        messageId: 'message-e2e'
      }));
      const turnstile = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = init?.body as URLSearchParams;
          expect(body.get('secret')).toBe(secret);
          expect(body.get('response')).toBe('turnstile-token');
          expect(body.get('remoteip')).toBe('203.0.113.42');
          return Response.json({
            success: true,
            action: 'email-code',
            hostname: 'example.com'
          });
        }
      );
      vi.stubGlobal('fetch', turnstile);

      const result = await startEmailLogin(
        new Request('https://example.com/api/auth/email/start', {
          headers: { 'cf-connecting-ip': '203.0.113.42' }
        }),
        {
          email: ' Person@Example.COM ',
          turnstileToken: 'turnstile-token'
        },
        {
          ENVIRONMENT: 'beta',
          AUTH_MODE: 'email-code',
          DB: fixture.db,
          EMAIL: { send },
          AUTH_EMAIL_FROM: 'login@auth.example.com',
          AUTH_OTP_PEPPER: 'test-pepper',
          TURNSTILE_SITE_KEY: 'site-key',
          TURNSTILE_SECRET_KEY: 'turnstile-secret',
          TURNSTILE_USE_STABLE_SECRET: useStableSecret,
          TURNSTILE_STABLE_SECRET_KEY: 'stable-secret'
        }
      );

      expect(turnstile).toHaveBeenCalledOnce();
      expect(result.challengeId).toBe(fixture.challenge()?.id);
      expect(result.expiresInSeconds).toBe(600);
      expect(fixture.challenge()).toMatchObject({
        email: 'person@example.com'
      });
      expect(fixture.challenge()?.codeHash).not.toMatch(/^\d{6}$/);
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]?.[0]).toMatchObject({
        to: 'person@example.com',
        from: { email: 'login@auth.example.com', name: 'OpenZCAD' }
      });
      expect(send.mock.calls[0]?.[0].subject).toMatch(
        /^\d{6} is your OpenZCAD sign-in code$/
      );
    }
  );

  it('reports an unavailable security check when siteverify is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('upstream unavailable', { status: 502 }))
    );

    await expect(
      startEmailLogin(
        new Request('https://example.com/api/auth/email/start'),
        {
          email: 'person@example.com',
          turnstileToken: 'turnstile-token'
        },
        {
          ENVIRONMENT: 'beta',
          AUTH_MODE: 'email-code',
          DB: emptyD1(),
          EMAIL: { send: async () => ({ messageId: 'message-test' }) },
          AUTH_EMAIL_FROM: 'login@auth.example.com',
          AUTH_OTP_PEPPER: 'test-pepper',
          TURNSTILE_SITE_KEY: 'site-key',
          TURNSTILE_SECRET_KEY: 'turnstile-secret'
        }
      )
    ).rejects.toMatchObject({
      status: 503,
      code: 'AUTH_CHALLENGE_UNAVAILABLE',
      message: 'The security check is temporarily unavailable.'
    });
  });

  it('pins the Turnstile hostname outside explicit development', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          success: true,
          action: 'email-code',
          hostname: 'attacker.example'
        })
      )
    );

    await expect(
      startEmailLogin(
        new Request('https://example.com/api/auth/email/start'),
        {
          email: 'person@example.com',
          turnstileToken: 'turnstile-token'
        },
        {
          AUTH_MODE: 'email-code',
          DB: emptyD1(),
          EMAIL: { send: async () => ({ messageId: 'message-test' }) },
          AUTH_EMAIL_FROM: 'login@auth.example.com',
          AUTH_OTP_PEPPER: 'test-pepper',
          TURNSTILE_SITE_KEY: 'site-key',
          TURNSTILE_SECRET_KEY: 'turnstile-secret'
        }
      )
    ).rejects.toMatchObject({
      status: 400,
      code: 'AUTH_CHALLENGE_INVALID'
    });
  });

  it('consumes an email code once and creates an opaque authenticated session', async () => {
    const fixture = await verificationD1('123456');
    const env = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      DB: fixture.db,
      EMAIL: { send: async () => ({ messageId: 'message-test' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: fixture.secret,
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key'
    };

    const result = await verifyEmailLogin(
      { challengeId: fixture.challengeId, code: '123456' },
      env
    );
    expect(result.session).toMatchObject({
      email: fixture.email,
      displayName: 'person',
      mode: 'email-code'
    });
    expect(result.cookie).toMatch(
      /^__Host-openzcad_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; Secure;/
    );

    await expect(
      verifyEmailLogin(
        { challengeId: fixture.challengeId, code: '123456' },
        env
      )
    ).rejects.toThrow('invalid or expired');
  });

  it('consumes an email code whose verification straddles a second boundary', async () => {
    const fixture = await verificationD1('123456');
    const env = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      DB: fixture.db,
      EMAIL: { send: async () => ({ messageId: 'message-test' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: fixture.secret,
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key'
    };
    // The request's timestamp is read at x.999 s and everything after it at
    // the next second, as when hashing runs across a boundary on a loaded
    // runner. The unexpired challenge must still be consumed.
    const second = Math.floor(Date.now() / 1000) * 1000;
    let reads = 0;
    const now = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => second + (reads++ === 0 ? 999 : 1001));
    try {
      const result = await verifyEmailLogin(
        { challengeId: fixture.challengeId, code: '123456' },
        env
      );
      expect(result.session).toMatchObject({ email: fixture.email });
    } finally {
      now.mockRestore();
    }
    expect(fixture.consumedAt()).not.toBeNull();
  });

  it('serializes OTP failures with successful consumption at the attempt limit', async () => {
    const fixture = await verificationD1('123456', {
      stallLegacyIncorrectUpdates: true
    });
    const env = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      DB: fixture.db,
      EMAIL: { send: async () => ({ messageId: 'message-test' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: fixture.secret,
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key'
    };
    const wrongCodes = [
      '000000',
      '000001',
      '000002',
      '000003',
      '000004',
      '000005'
    ];
    const wrongAttempts = Promise.allSettled(
      wrongCodes.map((code) =>
        verifyEmailLogin({ challengeId: fixture.challengeId, code }, env)
      )
    );

    try {
      await vi.waitFor(() => {
        expect(fixture.incorrectUpdates()).toBe(wrongCodes.length);
      });
      await expect(
        verifyEmailLogin(
          { challengeId: fixture.challengeId, code: '123456' },
          env
        )
      ).rejects.toMatchObject({
        status: 429,
        code: 'AUTH_CODE_LOCKED'
      });
    } finally {
      fixture.releaseLegacyIncorrectUpdates();
    }

    const failures = await wrongAttempts;
    expect(failures.every((result) => result.status === 'rejected')).toBe(true);
    expect(fixture.attempts()).toBe(5);
    expect(fixture.consumedAt()).toBeNull();
  });
});

// SEC-3 (project review, 14 October 2026): one shared per-email request
// limit, and every new request voiding the pending code, let anyone who knew
// an address keep that account from signing in with ~3 Turnstile solves per
// 15 minutes.
describe('sign-in cannot be denied by someone who only knows the email', () => {
  it.each(['profile', 'all'] as const)(
    'allows immediate sign-in after deleting %s data without resetting other limits',
    async (scope) => {
      const { env, sent, start, verify } = signInHarness();
      const first = await start('198.51.100.7');
      const firstCode = sent.at(-1)!;
      await start('198.51.100.7');
      await start('198.51.100.7');
      for (let request = 0; request < 3; request += 1)
        await start('198.51.100.8');
      const startOtherEmail = () =>
        startEmailLogin(
          new Request('https://example.com/api/auth/email/start', {
            headers: { 'cf-connecting-ip': '198.51.100.7' }
          }),
          { email: 'other@example.com', turnstileToken: 'turnstile-token' },
          env
        );
      await startOtherEmail();
      const { session, knownDeviceCookie } = await verify(
        first.challengeId,
        firstCode
      );
      // A code to the signed-in browser's own allowance leaves a device
      // bucket under the email's, which deletion erases too.
      await start('198.51.100.9', cookiePair(knownDeviceCookie));
      const deviceBuckets = () =>
        (
          env.DB as unknown as {
            prepare(sql: string): { first(): Promise<{ count: number }> };
          }
        )
          .prepare(
            "SELECT COUNT(*) AS count FROM auth_rate_limits WHERE bucket GLOB 'email:*:device:*'"
          )
          .first();
      expect(await deviceBuckets()).toEqual({ count: 1 });
      const deletionEnv = {
        ...env,
        PROJECT_STORAGE: {
          put: vi.fn(),
          get: vi.fn(),
          delete: vi.fn()
        } as unknown as R2Bucket,
        PROJECT_ROOM: { getByName: vi.fn() } as never
      };
      await expect(
        deleteAccountData(
          session,
          { scope, confirmation: session.email },
          deletionEnv,
          new D1R2PersistenceService(deletionEnv)
        )
      ).resolves.toMatchObject({ ok: true, signedOut: true });
      expect(await deviceBuckets()).toEqual({ count: 0 });

      // Both requesters exhausted three codes before deletion. Neither may
      // retain a silent limiter after its pending challenges have been erased.
      for (const ip of ['198.51.100.7', '198.51.100.8']) {
        const sentCount = sent.length;
        const reopened = await start(ip);
        expect(sent).toHaveLength(sentCount + 1);
        await expect(
          verify(reopened.challengeId, sent.at(-1)!)
        ).resolves.toHaveProperty('cookie');
      }
      // Deleting one email must preserve another email's requester budget.
      const sentCount = sent.length;
      await startOtherEmail();
      const otherPending = await startOtherEmail();
      const otherRepeat = await startOtherEmail();
      expect(sent).toHaveLength(sentCount + 2);
      expect(otherRepeat.challengeId).toBe(otherPending.challengeId);

      // The shared IP budget also survives deletion, including the requests
      // made before it. These are requests nine, ten and eleven from this IP.
      await start('198.51.100.7');
      await start('198.51.100.7');
      await expect(start('198.51.100.7')).rejects.toMatchObject({
        status: 429,
        code: 'AUTH_RATE_LIMITED'
      });
    }
  );

  async function reachFailureLimit(
    harness: ReturnType<typeof signInHarness>
  ): Promise<void> {
    for (let host = 1; host <= 4; host += 1) {
      const challenge = await harness.start(`203.0.113.${host}`);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expect(
          harness.verify(challenge.challengeId, wrongCode(harness.sent.at(-1)!))
        ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
      }
    }
  }

  it("keeps the victim's pending code valid when someone else requests one", async () => {
    const { sent, start, verify } = signInHarness();
    const victim = await start('198.51.100.7');
    const victimCode = sent.at(-1)!;

    await start('203.0.113.1');

    await expect(verify(victim.challengeId, victimCode)).resolves.toMatchObject(
      { session: { email: 'person@example.com' } }
    );
  });

  it('sends the victim a code after three requests from other addresses', async () => {
    const { sent, start, verify } = signInHarness();
    await start('203.0.113.1');
    await start('203.0.113.2');
    await start('203.0.113.3');

    const victim = await start('198.51.100.7');

    expect(victim.expiresInSeconds).toBe(600);
    expect(sent).toHaveLength(4);
    await expect(verify(victim.challengeId, sent[3]!)).resolves.toMatchObject({
      session: { email: 'person@example.com' }
    });
  });

  it("answers a requester's throttled repeat with its pending code and sends nothing", async () => {
    const { sent, start, verify } = signInHarness();
    await start('198.51.100.7');
    await start('198.51.100.7');
    const third = await start('198.51.100.7');

    const repeat = await start('198.51.100.7');

    expect(sent).toHaveLength(3);
    expect(repeat.challengeId).toBe(third.challengeId);
    expect(repeat.expiresInSeconds).toBeGreaterThan(0);
    expect(repeat.expiresInSeconds).toBeLessThanOrEqual(600);
    await expect(verify(repeat.challengeId, sent[2]!)).resolves.toMatchObject({
      session: { email: 'person@example.com' }
    });
  });

  it('resumes an earlier usable code when the newest code has spent its one try', async () => {
    const harness = signInHarness();
    const { sent, start, verify } = harness;
    await reachFailureLimit(harness);
    await start('198.51.100.7');
    const usable = await start('198.51.100.7');
    const usableCode = sent.at(-1)!;
    const locked = await start('198.51.100.7');
    await expect(
      verify(locked.challengeId, wrongCode(sent.at(-1)!))
    ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });

    const sentCount = sent.length;
    const repeat = await start('198.51.100.7');

    expect(sent).toHaveLength(sentCount);
    expect(repeat.challengeId).toBe(usable.challengeId);
    await expect(verify(repeat.challengeId, usableCode)).resolves.toMatchObject(
      {
        session: { email: 'person@example.com' }
      }
    );
  });

  it('returns no spent one-try challenge when a requester has no usable code left', async () => {
    const harness = signInHarness();
    const { sent, start, verify } = harness;
    await reachFailureLimit(harness);
    const spent = [];
    for (let request = 0; request < 3; request += 1) {
      const challenge = await start('198.51.100.7');
      spent.push(challenge.challengeId);
      await expect(
        verify(challenge.challengeId, wrongCode(sent.at(-1)!))
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    }

    const sentCount = sent.length;
    const repeat = await start('198.51.100.7');

    expect(sent).toHaveLength(sentCount);
    expect(spent).not.toContain(repeat.challengeId);
    await expect(
      verify(repeat.challengeId, sent.at(-1)!)
    ).rejects.toMatchObject({
      code: 'AUTH_CODE_INVALID'
    });
  });

  it('caps codes per email across requesters without a refusal', async () => {
    const { sent, start, verify } = signInHarness();
    for (let host = 1; host <= 10; host += 1) {
      await start(`203.0.113.${host}`);
    }
    expect(sent).toHaveLength(10);

    const capped = await start('198.51.100.7');

    expect(sent).toHaveLength(10);
    expect(capped.expiresInSeconds).toBe(600);
    await expect(verify(capped.challengeId, sent[9]!)).rejects.toMatchObject({
      code: 'AUTH_CODE_INVALID'
    });
  });

  it('keeps sending codes to a browser that signed in before once other requesters spend the shared allowance', async () => {
    const { sent, start, verify } = signInHarness();
    const first = await start('198.51.100.7');
    const signedIn = await verify(first.challengeId, sent.at(-1)!);
    expect(signedIn.knownDeviceCookie).toMatch(
      /^__Host-openzcad_known_device=[A-Za-z0-9_-]{22}\.\d+\.[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=15552000$/
    );
    const device = cookiePair(signedIn.knownDeviceCookie);

    // Other requesters spend the rest of the shared allowance first.
    for (let host = 1; host <= 9; host += 1) {
      const { challengeId } = await start(`203.0.113.${host}`);
      await expect(
        verify(challengeId, wrongCode(sent.at(-1)!))
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
    }
    expect(sent).toHaveLength(10);
    const sentCount = sent.length;
    await start('203.0.113.50');
    await start('198.51.100.8');
    expect(sent).toHaveLength(sentCount);

    // The owner's browser draws on its own allowance, from any address.
    const owner = await start('192.0.2.200', device);
    expect(sent).toHaveLength(sentCount + 1);
    await expect(
      verify(owner.challengeId, sent.at(-1)!)
    ).resolves.toMatchObject({ session: { email: 'person@example.com' } });
  });

  it('honours a known-device cookie only for its own email, untampered and unexpired', async () => {
    const owner = signInHarness();
    const first = await owner.start('198.51.100.7');
    const { knownDeviceCookie } = await owner.verify(
      first.challengeId,
      owner.sent.at(-1)!
    );
    const device = cookiePair(knownDeviceCookie);
    const [name, value] = device.split('=') as [string, string];
    const [id, expiry, mac] = value.split('.') as [string, string, string];

    const other = signInHarness('someone@example.com');
    for (let host = 1; host <= 10; host += 1) {
      await other.start(`203.0.113.${host}`);
    }
    expect(other.sent).toHaveLength(10);
    // Another email's device cookie, or a forged one, earns nothing here.
    await other.start('192.0.2.200', device);
    await other.start(
      '192.0.2.201',
      `${name}=${id}.${expiry}.${mac.replace(/^./, (c) => (c === '0' ? '1' : '0'))}`
    );
    await other.start(
      '192.0.2.202',
      `${name}=${id}.${Number(expiry) + 1}.${mac}`
    );
    expect(other.sent).toHaveLength(10);

    // An expired cookie earns nothing for its own email either.
    for (let host = 1; host <= 9; host += 1) {
      await owner.start(`203.0.113.${host}`);
    }
    expect(owner.sent).toHaveLength(10);
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValue((Number(expiry) + 1) * 1000);
    try {
      const sentCount = owner.sent.length;
      // A new window: spend the shared allowance again, then try the cookie.
      for (let host = 1; host <= 10; host += 1) {
        await owner.start(`203.0.113.${100 + host}`);
      }
      const shared = owner.sent.length;
      expect(shared).toBe(sentCount + 10);
      await owner.start('192.0.2.200', device);
      expect(owner.sent).toHaveLength(shared);
    } finally {
      now.mockRestore();
    }
  });

  it('cools an email down after a day of wrong codes, still sending codes to a browser that signed in before', async () => {
    const harness = signInHarness();
    const { env, sent, start, verify } = harness;
    let clock = Date.parse('2026-11-13T08:00:00Z');
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const failures = async () =>
      (await env.DB.prepare(
        'SELECT COALESCE(SUM(attempts), 0) AS count FROM auth_email_challenges'
      ).first<{ count: number }>())!.count;
    try {
      const first = await start('198.51.100.7');
      const device = cookiePair(
        (await verify(first.challengeId, sent.at(-1)!)).knownDeviceCookie
      );
      clock += 15 * 60 * 1000;

      // Fifty wrong codes, each code tried until it locks, ten codes a
      // window from fresh addresses.
      let host = 0;
      while ((await failures()) < 50) {
        for (let code = 0; code < 10 && (await failures()) < 50; code += 1) {
          host += 1;
          const { challengeId } = await start(`192.0.2.${host}`);
          const guess = wrongCode(sent.at(-1)!);
          for (;;) {
            const refusal = await verify(challengeId, guess).catch(
              (error: { code: string }) => error
            );
            const code = (refusal as { code?: string }).code;
            expect(code).toMatch(/^AUTH_CODE_(INVALID|LOCKED)$/);
            if (code === 'AUTH_CODE_LOCKED') break;
          }
        }
        clock += 15 * 60 * 1000;
      }

      // A fresh window: the shared allowance sends nothing, to a requester
      // with wrong codes of its own or to a fresh one asking first.
      clock += 15 * 60 * 1000;
      let sentCount = sent.length;
      await start('192.0.2.1');
      await start('198.51.100.8');
      expect(sent).toHaveLength(sentCount);

      // The browser that signed in before still gets its codes.
      const owner = await start('198.51.100.9', device);
      expect(sent).toHaveLength(sentCount + 1);
      await expect(
        verify(owner.challengeId, sent.at(-1)!)
      ).resolves.toMatchObject({ session: { email: 'person@example.com' } });

      // Past the failure limit each of its codes allows a single try.
      clock += 15 * 60 * 1000;
      const oneTry = await start('198.51.100.9', device);
      const oneTryCode = sent.at(-1)!;
      await expect(
        verify(oneTry.challengeId, wrongCode(oneTryCode))
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
      await expect(
        verify(oneTry.challengeId, oneTryCode)
      ).rejects.toMatchObject({ status: 429, code: 'AUTH_CODE_LOCKED' });

      // Once those failures age out of the day, the email cools off.
      clock += 25 * 60 * 60 * 1000;
      sentCount = sent.length;
      await start('192.0.2.1');
      expect(sent).toHaveLength(sentCount + 1);
    } finally {
      now.mockRestore();
    }
    // About forty codes and a hundred verifications on SQLite.
  }, 120_000);

  it("cancels every one of the email's pending codes on a successful sign-in", async () => {
    const { sent, start, verify } = signInHarness();
    const first = await start('198.51.100.7');
    const second = await start('203.0.113.1');

    await verify(first.challengeId, sent[0]!);

    await expect(verify(second.challengeId, sent[1]!)).rejects.toMatchObject({
      code: 'AUTH_CODE_INVALID'
    });
  });

  it("writes the tier's storage limits when sign-in creates or claims the account row", async () => {
    // The quota triggers read these columns. Leaving the 2 GiB defaults
    // would let a new account outgrow its allowance until a refresh.
    const readLimits = (env: { DB: D1Database }, email: string) =>
      env.DB.prepare(
        `SELECT artifact_limit_bytes, project_limit, project_storage_limit_bytes
         FROM users WHERE email = ?`
      )
        .bind(email)
        .first();

    const free = signInHarness('free@example.com');
    const freeStart = await free.start('198.51.100.7');
    await free.verify(freeStart.challengeId, free.sent[0]!);
    expect(await readLimits(free.env, 'free@example.com')).toEqual({
      artifact_limit_bytes: MAX_ACCOUNT_STORAGE_BYTES,
      project_limit: MAX_ACCOUNT_PROJECTS,
      project_storage_limit_bytes: MAX_ACCOUNT_STORAGE_BYTES
    });

    const premium = signInHarness('premium@example.com');
    const env: typeof premium.env & { PREMIUM_USER_EMAILS?: string } =
      premium.env;
    env.PREMIUM_USER_EMAILS = 'premium@example.com';
    const expected = accountEntitlements(env, 'premium@example.com');
    // An existing row still carrying the column defaults is brought in line.
    const first = await premium.start('198.51.100.7');
    await premium.verify(first.challengeId, premium.sent[0]!);
    await env.DB.prepare(
      `UPDATE users SET artifact_limit_bytes = 2147483648,
         project_storage_limit_bytes = 2147483648 WHERE email = ?`
    )
      .bind('premium@example.com')
      .run();
    const second = await premium.start('203.0.113.1');
    await premium.verify(second.challengeId, premium.sent[1]!);
    expect(await readLimits(env, 'premium@example.com')).toEqual({
      artifact_limit_bytes: expected.storageLimitBytes,
      project_limit: expected.projectLimit,
      project_storage_limit_bytes: expected.storageLimitBytes
    });
    expect(expected.storageLimitBytes).toBeGreaterThan(
      MAX_ACCOUNT_STORAGE_BYTES
    );
  });

  it('permits only one session when sibling verifications overlap', async () => {
    const { env, sent, start, verify } = signInHarness();
    const first = await start('198.51.100.7');
    const second = await start('203.0.113.1');
    const batch = env.DB.batch.bind(env.DB);
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Stop the first sign-in just before its session transaction. On the
    // regressed implementation its individual code was already consumed.
    vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
      entered();
      await gate;
      return batch(statements);
    });
    const pending = verify(first.challengeId, sent[0]!);
    const firstOutcome = expect(pending).rejects.toMatchObject({
      code: 'AUTH_CODE_INVALID'
    });
    await waiting;
    try {
      await expect(
        verify(second.challengeId, sent[1]!)
      ).resolves.toHaveProperty('cookie');
    } finally {
      release();
    }
    await firstOutcome;
    const sessions = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM auth_sessions'
    ).first<{ count: number }>();
    expect(sessions?.count).toBe(1);
  });

  it('consumes a code once when the same correct verification arrives concurrently', async () => {
    const { env, sent, start, verify } = signInHarness();
    const challenge = await start('198.51.100.7');
    const outcomes = await Promise.allSettled([
      verify(challenge.challengeId, sent[0]!),
      verify(challenge.challengeId, sent[0]!)
    ]);

    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled')
    ).toHaveLength(1);
    const rejected = outcomes.filter(
      (outcome) => outcome.status === 'rejected'
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      reason: { code: 'AUTH_CODE_INVALID' }
    });
    const sessions = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM auth_sessions'
    ).first<{ count: number }>();
    expect(sessions?.count).toBe(1);
  });

  it('leaves every code usable if the session transaction rolls back', async () => {
    const { env, sent, start, verify } = signInHarness();
    const first = await start('198.51.100.7');
    const second = await start('203.0.113.1');
    const batch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, 'batch').mockImplementationOnce((statements) =>
      batch([...statements, env.DB.prepare('SELECT * FROM missing_auth_table')])
    );

    await expect(verify(first.challengeId, sent[0]!)).rejects.toThrow(
      'no such table'
    );
    const pending = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM auth_email_challenges WHERE consumed_at IS NULL'
    ).first<{ count: number }>();
    const sessions = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM auth_sessions'
    ).first<{ count: number }>();
    expect(pending?.count).toBe(2);
    expect(sessions?.count).toBe(0);
    await expect(verify(second.challengeId, sent[1]!)).resolves.toHaveProperty(
      'cookie'
    );
  });

  it.each(['verification', 'throttled reuse'] as const)(
    'keeps guesses near expiry in the failure window for %s',
    async (operation) => {
      const { sent, start, verify } = signInHarness();
      let clock = Date.parse('2026-10-14T08:00:00Z');
      const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        const challenges = [];
        for (let host = 1; host <= 4; host += 1) {
          const challenge = await start(`203.0.113.${host}`);
          challenges.push({ ...challenge, code: sent.at(-1)! });
        }
        // Spend the guesses late in each code's ten-minute lifetime.
        clock += 9 * 60 * 1000;
        for (const challenge of challenges) {
          for (let attempt = 0; attempt < 5; attempt += 1) {
            await expect(
              verify(challenge.challengeId, wrongCode(challenge.code))
            ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
          }
        }
        // The codes were created more than a day ago, but these failures
        // are only 23 hours and 56 minutes old. Request cleanup must retain them.
        clock += (24 * 60 - 4) * 60 * 1000;
        if (operation === 'verification') {
          const limited = await start('198.51.100.7');
          const code = sent.at(-1)!;
          await expect(
            verify(limited.challengeId, wrongCode(code))
          ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
          await expect(verify(limited.challengeId, code)).rejects.toMatchObject(
            {
              status: 429,
              code: 'AUTH_CODE_LOCKED'
            }
          );
          const owner = await start('198.51.100.8');
          await expect(
            verify(owner.challengeId, sent.at(-1)!)
          ).resolves.toHaveProperty('cookie');

          // Expiry is the conservative upper bound on the last failure.
          // Once that bound is more than a day old, five attempts return.
          clock += 5 * 60 * 1000 + 1000;
          const recovered = await start('198.51.100.7');
          const recoveredCode = sent.at(-1)!;
          await expect(
            verify(recovered.challengeId, wrongCode(recoveredCode))
          ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
          await expect(
            verify(recovered.challengeId, recoveredCode)
          ).resolves.toHaveProperty('cookie');
        } else {
          await start('198.51.100.7');
          const usable = await start('198.51.100.7');
          const usableCode = sent.at(-1)!;
          const spent = await start('198.51.100.7');
          await expect(
            verify(spent.challengeId, wrongCode(sent.at(-1)!))
          ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
          const sentCount = sent.length;
          const repeat = await start('198.51.100.7');
          expect(sent).toHaveLength(sentCount);
          expect(repeat.challengeId).toBe(usable.challengeId);
          await expect(
            verify(repeat.challengeId, usableCode)
          ).resolves.toHaveProperty('cookie');
        }
      } finally {
        now.mockRestore();
      }
    }
  );

  it('allows one try per code after a day of failed codes, without locking out', async () => {
    const { sent, start, verify } = signInHarness();
    let clock = Date.parse('2026-10-14T08:00:00Z');
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      // Twenty wrong codes: four codes, five failures each.
      for (let host = 1; host <= 4; host += 1) {
        const { challengeId } = await start(`203.0.113.${host}`);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await expect(
            verify(challengeId, wrongCode(sent.at(-1)!))
          ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
        }
      }

      // An hour later every one of those codes has expired, and the
      // failures still count.
      clock += 60 * 60 * 1000;
      const oneTry = await start('198.51.100.7');
      const oneTryCode = sent.at(-1)!;
      await expect(
        verify(oneTry.challengeId, wrongCode(oneTryCode))
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
      await expect(
        verify(oneTry.challengeId, oneTryCode)
      ).rejects.toMatchObject({ status: 429, code: 'AUTH_CODE_LOCKED' });

      // The owner still signs in with a code entered correctly first time.
      const owner = await start('198.51.100.8');
      await expect(
        verify(owner.challengeId, sent.at(-1)!)
      ).resolves.toMatchObject({ session: { email: 'person@example.com' } });

      // A day after those failures every code gets five tries again.
      clock += 24 * 60 * 60 * 1000;
      const nextDay = await start('198.51.100.7');
      const nextDayCode = sent.at(-1)!;
      await expect(
        verify(nextDay.challengeId, wrongCode(nextDayCode))
      ).rejects.toMatchObject({ code: 'AUTH_CODE_INVALID' });
      await expect(
        verify(nextDay.challengeId, nextDayCode)
      ).resolves.toMatchObject({ session: { email: 'person@example.com' } });
    } finally {
      now.mockRestore();
    }
  });
});

describe('sign-in code email', () => {
  it('keeps the code one copyable run of digits in every part', () => {
    const message = loginEmail('730418');

    expect(message.subject).toBe('730418 is your OpenZCAD sign-in code');
    expect(message.text.split('\n')).toContain('730418');
    // Spacing comes from letter-spacing, so a copy yields only the digits;
    // one click selects the whole code where user-select is honoured.
    expect(message.html).toMatch(/user-select:all[^>]*>730418<\/div>/);
    expect(message.text).toContain('expires in 10 minutes and works once');
  });

  it('declares both colour schemes and overrides for dark mode', () => {
    const { html } = loginEmail('730418');

    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toMatch(
      /@media \(prefers-color-scheme:dark\)\{[^}]*\.oz-page\{background:#16181b/
    );
    expect(html).not.toMatch(/<img|<svg/);
  });
});

describe('assistant request identity', () => {
  it('uses a stable opaque identity for public email-code requests', async () => {
    const env = {
      AUTH_MODE: 'email-code' as const,
      DB: emptyD1(),
      AI_IDENTITY_PEPPER: 'identity-test-pepper'
    };
    const request = new Request('https://example.com/api/assistant/proposals', {
      headers: { 'cf-connecting-ip': '203.0.113.42' }
    });

    const first = await identifyAssistantRequest(request, env);
    const second = await identifyAssistantRequest(request, env);

    expect(first).toBe(second);
    expect(first).toMatch(/^user_anon_[a-f0-9]{24}$/);
    expect(first).not.toContain('203.0.113.42');
    await expect(
      identifyAssistantRequest(request, {
        ...env,
        AI_IDENTITY_PEPPER: 'different-pepper'
      })
    ).resolves.not.toBe(first);
  });

  it('fails closed when the public assistant identity pepper is absent', async () => {
    await expect(
      identifyAssistantRequest(
        new Request('https://example.com/api/assistant/proposals', {
          headers: { 'cf-connecting-ip': '203.0.113.42' }
        }),
        {
          AUTH_MODE: 'email-code',
          DB: emptyD1()
        }
      )
    ).rejects.toMatchObject({
      status: 503,
      code: 'AI_IDENTITY_UNAVAILABLE'
    });
  });

  it('hands providers a peppered pseudonym, never the email-derived account id', async () => {
    const fixture = await verificationD1('123456');
    const env = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      DB: fixture.db,
      EMAIL: { send: async () => ({ messageId: 'message-test' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: fixture.secret,
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key',
      AI_IDENTITY_PEPPER: 'identity-test-pepper'
    };
    const { session } = await verifyEmailLogin(
      { challengeId: fixture.challengeId, code: '123456' },
      env
    );
    const emailHash = createHash('sha256')
      .update(fixture.email)
      .digest('hex')
      .slice(0, 24);
    // The account id itself is unchanged: projects and quotas are keyed by it.
    expect(session.userId).toBe(`user_${emailHash}`);

    // It used to reach the provider as-is, so anyone with provider logs could
    // confirm an address by hashing it.
    const sent = await assistantProviderIdentity(session.userId, env);
    expect(sent).toMatch(/^user_ai_[a-f0-9]{24}$/);
    expect(sent).not.toContain(emailHash);
    await expect(assistantProviderIdentity(session.userId, env)).resolves.toBe(
      sent
    );
    await expect(
      assistantProviderIdentity(session.userId, {
        ...env,
        AI_IDENTITY_PEPPER: 'different-pepper'
      })
    ).resolves.not.toBe(sent);
  });

  it('fails closed without the pepper for signed-in email-code identities', async () => {
    await expect(
      assistantProviderIdentity(toUserId('user_signed_in'), {
        AUTH_MODE: 'email-code',
        DB: emptyD1()
      })
    ).rejects.toMatchObject({
      status: 503,
      code: 'AI_IDENTITY_UNAVAILABLE'
    });
    // Development identities are not derived from an email address.
    await expect(
      assistantProviderIdentity(toUserId('user_beta_dev'), {
        AUTH_MODE: 'development'
      })
    ).resolves.toBe('user_beta_dev');
  });

  it('does not downgrade an invalid session cookie to public identity', async () => {
    const request = new Request('https://example.com/api/assistant/proposals', {
      headers: {
        cookie: '__Host-openzcad_session=invalid',
        'cf-connecting-ip': '203.0.113.42'
      }
    });

    await expect(
      identifyAssistantRequest(request, {
        AUTH_MODE: 'email-code',
        DB: emptyD1(),
        AI_IDENTITY_PEPPER: 'identity-test-pepper'
      })
    ).rejects.toThrow('session expired');
  });
});

describe('temporary beta QA Turnstile capability', () => {
  const token = 'Q'.repeat(43);
  const issuedAt = '2026-11-16T00:00:00Z';
  const expiry = '2026-11-22T00:00:00Z';
  const secret = JSON.stringify({ token, issuedAt, expiresAt: expiry });
  const request = (cookie?: string, origin = 'https://beta.zcad.app') =>
    new Request(`${origin}/api/auth/qa-turnstile`, {
      method: 'POST',
      headers: {
        origin,
        authorization: `Bearer ${token}`,
        ...(cookie ? { cookie } : {})
      }
    });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  function harness() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
    const flow = signInHarness('qa@esau.bot');
    const env = { ...flow.env, QA_TURNSTILE_BYPASS: secret };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ success: false }))
    );
    return { ...flow, env };
  }

  it('provisions a secure cookie, requires the actual email code, and retains requester limits', async () => {
    const flow = harness();
    const setCookie = await provisionQaTurnstileCookie(request(), flow.env);
    expect(setCookie).toContain(
      'Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='
    );
    expect(setCookie).not.toContain(token);
    const cookie = cookiePair(setCookie);
    const req = request(cookie);
    expect(await getBrowserAuthConfig(req, flow.env)).toMatchObject({
      qaTurnstileBypassEmail: 'qa@esau.bot'
    });
    const input = { email: ' QA@ESAU.BOT ', turnstileToken: '' };
    const first = await startEmailLogin(req, input, flow.env);
    expect(flow.sent).toHaveLength(1);
    await expect(
      verifyEmailLogin(
        { challengeId: first.challengeId, code: wrongCode(flow.sent[0]!) },
        flow.env
      )
    ).rejects.toThrow();
    const verified = await verifyEmailLogin(
      { challengeId: first.challengeId, code: flow.sent[0]! },
      flow.env
    );
    expect(verified.session.email).toBe('qa@esau.bot');
    for (let i = 0; i < 3; i++) await startEmailLogin(req, input, flow.env);
    expect(flow.sent).toHaveLength(3);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retains the per-IP send limit', async () => {
    const flow = harness();
    const cookie = cookiePair(
      await provisionQaTurnstileCookie(request(), flow.env)
    );
    for (let i = 0; i < 10; i++)
      await startEmailLogin(
        request(cookie),
        { email: 'qa@esau.bot', turnstileToken: '' },
        flow.env
      );
    await expect(
      startEmailLogin(
        request(cookie),
        { email: 'qa@esau.bot', turnstileToken: '' },
        flow.env
      )
    ).rejects.toMatchObject({ status: 429 });
  });

  it('never bypasses another email or publishes the capability without its cookie', async () => {
    const flow = harness();
    const cookie = cookiePair(
      await provisionQaTurnstileCookie(request(), flow.env)
    );
    expect(await getBrowserAuthConfig(request(), flow.env)).not.toHaveProperty(
      'qaTurnstileBypassEmail'
    );
    expect(getAuthConfig(flow.env)).not.toHaveProperty(
      'qaTurnstileBypassEmail'
    );
    await expect(
      startEmailLogin(
        request(cookie),
        { email: 'other@example.com', turnstileToken: 'real-token' },
        flow.env
      )
    ).rejects.toMatchObject({ code: 'AUTH_CHALLENGE_INVALID' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(flow.sent).toHaveLength(0);
  });

  it.each([
    ['absent', undefined],
    ['malformed', '{'],
    ['missing issuance', JSON.stringify({ token, expiresAt: expiry })],
    [
      'seven days plus one second',
      JSON.stringify({ token, issuedAt, expiresAt: '2026-11-23T00:00:01Z' })
    ],
    [
      'invalid issuance',
      JSON.stringify({ token, issuedAt: 'invalid', expiresAt: expiry })
    ],
    [
      'future issuance',
      JSON.stringify({
        token,
        issuedAt: '2026-11-17T00:00:00Z',
        expiresAt: expiry
      })
    ],
    [
      'short token',
      JSON.stringify({ token: 'short', issuedAt, expiresAt: expiry })
    ],
    [
      'invalid expiry',
      JSON.stringify({ token, issuedAt, expiresAt: 'invalid' })
    ],
    [
      'expired',
      JSON.stringify({ token, issuedAt, expiresAt: '2026-11-15T00:00:00Z' })
    ],
    [
      'longer than seven days',
      JSON.stringify({ token, issuedAt, expiresAt: '2026-12-01T00:00:00Z' })
    ]
  ])('fails closed with %s configuration', async (_label, config) => {
    const flow = harness();
    const env = { ...flow.env, QA_TURNSTILE_BYPASS: config };
    await expect(
      provisionQaTurnstileCookie(request(), env)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      startEmailLogin(
        request('__Host-openzcad_qa_turnstile=forged'),
        { email: 'qa@esau.bot', turnstileToken: '' },
        env
      )
    ).rejects.toMatchObject({ code: 'AUTH_CHALLENGE_REQUIRED' });
  });

  it('rejects wrong credentials, cross-origin provisioning, other hosts and development', async () => {
    const flow = harness();
    const refusedHeaders: Record<string, string>[] = [
      { origin: 'https://beta.zcad.app' },
      { origin: 'https://evil.example', authorization: `Bearer ${token}` },
      {
        origin: 'https://beta.zcad.app',
        authorization: `Bearer ${'X'.repeat(43)}`
      }
    ];
    for (const headers of refusedHeaders) {
      await expect(
        provisionQaTurnstileCookie(
          new Request('https://beta.zcad.app/api/auth/qa-turnstile', {
            method: 'POST',
            headers
          }),
          flow.env
        )
      ).rejects.toMatchObject({ status: 403 });
    }
    for (const origin of [
      'https://zcad.app',
      'https://preview.dev.zcad.app',
      'http://beta.zcad.app'
    ]) {
      await expect(
        provisionQaTurnstileCookie(request(undefined, origin), flow.env)
      ).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      provisionQaTurnstileCookie(request(), {
        ...flow.env,
        ENVIRONMENT: 'development'
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('renews beyond the previous deadline by rotating the secret without code changes', async () => {
    const flow = harness();
    const oldCookie = cookiePair(
      await provisionQaTurnstileCookie(request(), flow.env)
    );
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
    const sameTokenNewDates = {
      ...flow.env,
      QA_TURNSTILE_BYPASS: JSON.stringify({
        token,
        issuedAt: '2026-11-24T12:00:00Z',
        expiresAt: '2026-12-01T12:00:00Z'
      })
    };
    expect(
      await getBrowserAuthConfig(request(oldCookie), sameTokenNewDates)
    ).not.toHaveProperty('qaTurnstileBypassEmail');
    const nextToken = 'N'.repeat(43);
    const renewed = {
      ...flow.env,
      QA_TURNSTILE_BYPASS: JSON.stringify({
        token: nextToken,
        issuedAt: '2026-11-24T12:00:00Z',
        expiresAt: '2026-12-01T12:00:00Z'
      })
    };
    expect(
      await getBrowserAuthConfig(request(oldCookie), renewed)
    ).not.toHaveProperty('qaTurnstileBypassEmail');
    const nextRequest = new Request(
      'https://beta.zcad.app/api/auth/qa-turnstile',
      {
        method: 'POST',
        headers: {
          origin: 'https://beta.zcad.app',
          authorization: `Bearer ${nextToken}`
        }
      }
    );
    const nextCookie = cookiePair(
      await provisionQaTurnstileCookie(nextRequest, renewed)
    );
    expect(
      await getBrowserAuthConfig(request(nextCookie), renewed)
    ).toMatchObject({ qaTurnstileBypassEmail: 'qa@esau.bot' });
    expect(
      await startEmailLogin(
        request(nextCookie),
        { email: 'qa@esau.bot', turnstileToken: '' },
        renewed
      )
    ).toMatchObject({ expiresInSeconds: 600 });
    expect(fetch).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    expect(
      await getBrowserAuthConfig(request(nextCookie), renewed)
    ).not.toHaveProperty('qaTurnstileBypassEmail');
  });

  it('rechecks expiry and secret rotation for an already provisioned cookie', async () => {
    const flow = harness();
    const cookie = cookiePair(
      await provisionQaTurnstileCookie(request(), flow.env)
    );
    const rotated = {
      ...flow.env,
      QA_TURNSTILE_BYPASS: JSON.stringify({
        token: 'R'.repeat(43),
        issuedAt,
        expiresAt: expiry
      })
    };
    for (const env of [
      rotated,
      { ...flow.env, QA_TURNSTILE_BYPASS: undefined }
    ]) {
      expect(
        await getBrowserAuthConfig(request(cookie), env)
      ).not.toHaveProperty('qaTurnstileBypassEmail');
      await expect(
        startEmailLogin(
          request(cookie),
          { email: 'qa@esau.bot', turnstileToken: '' },
          env
        )
      ).rejects.toMatchObject({ code: 'AUTH_CHALLENGE_REQUIRED' });
    }
    vi.setSystemTime(new Date(expiry));
    expect(
      await getBrowserAuthConfig(request(cookie), flow.env)
    ).not.toHaveProperty('qaTurnstileBypassEmail');
    await expect(
      startEmailLogin(
        request(cookie),
        { email: 'qa@esau.bot', turnstileToken: '' },
        flow.env
      )
    ).rejects.toMatchObject({ code: 'AUTH_CHALLENGE_REQUIRED' });
  });
});
