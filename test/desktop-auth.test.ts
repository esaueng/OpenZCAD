import { describe, expect, it } from 'vitest';
import { toUserId, type AuthSession } from '@openzcad/shared';
import worker from '../apps/web/worker/index';
import {
  approveDesktopAuthorization,
  authenticateRequest,
  exchangeDesktopAuthorization,
  refreshDesktopAuthorization,
  startDesktopAuthorization
} from '../apps/web/worker/auth';

interface AttemptRow {
  id: string;
  state_hash: string;
  code_challenge: string;
  client_id: string;
  user_id: string | null;
  created_at: number;
  expires_at: number;
  approved_at: number | null;
  exchanged_at: number | null;
  user_code_hash: string;
}

interface TokenRow {
  token_hash: string;
  session_id: string;
  user_id: string;
  client_id: string;
  created_at: number;
  expires_at: number;
  rotated_at: number | null;
  revoked_at: number | null;
}

function desktopAuthD1(user: AuthSession) {
  const attempts = new Map<string, AttemptRow>();
  const access = new Map<string, TokenRow>();
  const refresh = new Map<string, TokenRow>();
  const rates = new Map<string, number>();
  const users = new Map<string, string>([[user.userId, user.email!]]);
  const sessions = new Map<string, { user_id: string; expires_at: number }>();

  function prepare(query: string): D1PreparedStatement {
    let values: unknown[] = [];
    const statement: D1PreparedStatement = {
      bind(...nextValues: unknown[]) {
        values = nextValues;
        return statement;
      },
      async first<T>() {
        if (query.includes('SELECT request_count')) {
          return {
            request_count: rates.get(String(values[0])) ?? 0
          } as T;
        }
        if (query.includes('FROM auth_sessions s')) {
          const row = sessions.get(String(values[0]));
          return (row ? { ...row, email: users.get(row.user_id) } : null) as T;
        }
        if (
          query.includes("name IN (\n              'desktop_auth_attempts'")
        ) {
          return { tables: 3, indexes: 6, user_code_hash: 1 } as T;
        }
        if (query.includes('FROM desktop_auth_attempts a')) {
          const row = attempts.get(String(values[0]));
          return (
            row
              ? { ...row, email: row.user_id ? users.get(row.user_id) : null }
              : null
          ) as T;
        }
        if (query.includes('FROM desktop_access_tokens t')) {
          const row = access.get(String(values[0]));
          return (
            row ? { ...row, email: users.get(row.user_id) ?? null } : null
          ) as T;
        }
        if (query.includes('FROM desktop_refresh_tokens t')) {
          const row = refresh.get(String(values[0]));
          return (
            row ? { ...row, email: users.get(row.user_id) ?? null } : null
          ) as T;
        }
        if (query.includes('SELECT session_id FROM desktop_access_tokens')) {
          const row = access.get(String(values[0]));
          return (row ? { session_id: row.session_id } : null) as T;
        }
        // The per-address and per-account API limiters count with RETURNING.
        if (
          query.includes('INSERT INTO auth_rate_limits') &&
          query.includes('RETURNING request_count')
        ) {
          const bucket = String(values[0]);
          const count = (rates.get(bucket) ?? 0) + 1;
          rates.set(bucket, count);
          return { request_count: count } as T;
        }
        return null;
      },
      async run() {
        let changes = 0;
        if (query.includes('DELETE FROM auth_sessions')) {
          changes = Number(sessions.delete(String(values[0])));
        } else if (query.includes('INSERT INTO auth_rate_limits')) {
          const bucket = String(values[0]);
          rates.set(bucket, (rates.get(bucket) ?? 0) + 1);
          changes = 1;
        } else if (query.includes('INSERT INTO desktop_auth_attempts')) {
          const [
            id,
            stateHash,
            challenge,
            clientId,
            userCodeHash,
            createdAt,
            expiresAt
          ] = values;
          attempts.set(String(id), {
            id: String(id),
            state_hash: String(stateHash),
            code_challenge: String(challenge),
            client_id: String(clientId),
            user_id: null,
            user_code_hash: String(userCodeHash),
            created_at: Number(createdAt),
            expires_at: Number(expiresAt),
            approved_at: null,
            exchanged_at: null
          });
          changes = 1;
        } else if (
          query.includes('UPDATE desktop_auth_attempts') &&
          query.includes('SET user_id = ?, user_code_hash = ?')
        ) {
          // The iPhone and iPad app's one-tap approval.
          const [userId, proofHash, id, clientId, timestamp] = values;
          const row = attempts.get(String(id));
          if (
            row &&
            row.client_id === String(clientId) &&
            row.expires_at >= Number(timestamp) &&
            row.exchanged_at === null &&
            row.approved_at === null &&
            row.user_id === null
          ) {
            row.user_id = String(userId);
            row.user_code_hash = String(proofHash);
            changes = 1;
          }
        } else if (
          query.includes('UPDATE desktop_auth_attempts') &&
          query.includes('SET user_id')
        ) {
          const [
            userId,
            approvedAt,
            id,
            userCodeHash,
            timestamp,
            expectedUserId
          ] = values;
          const row = attempts.get(String(id));
          if (
            row &&
            row.user_code_hash === String(userCodeHash) &&
            row.expires_at >= Number(timestamp) &&
            row.exchanged_at === null &&
            (row.user_id === null || row.user_id === String(expectedUserId))
          ) {
            row.user_id = String(userId);
            row.approved_at = Number(approvedAt);
            changes = 1;
          }
        } else if (
          query.includes('UPDATE desktop_auth_attempts') &&
          query.includes('SET exchanged_at')
        ) {
          const [exchangedAt, id, userId, userCodeHash] = values;
          const row = attempts.get(String(id));
          if (
            row &&
            row.exchanged_at === null &&
            row.user_id === userId &&
            row.user_code_hash === userCodeHash &&
            (row.approved_at !== null ||
              String(row.user_code_hash).startsWith('proof:'))
          ) {
            row.exchanged_at = Number(exchangedAt);
            changes = 1;
          }
        } else if (query.includes('INSERT INTO desktop_access_tokens')) {
          const [hash, sessionId, userId, clientId, createdAt, expiresAt] =
            values;
          access.set(String(hash), {
            token_hash: String(hash),
            session_id: String(sessionId),
            user_id: String(userId),
            client_id: String(clientId),
            created_at: Number(createdAt),
            expires_at: Number(expiresAt),
            rotated_at: null,
            revoked_at: null
          });
          changes = 1;
        } else if (query.includes('INSERT INTO desktop_refresh_tokens')) {
          const [hash, sessionId, userId, clientId, createdAt, expiresAt] =
            values;
          refresh.set(String(hash), {
            token_hash: String(hash),
            session_id: String(sessionId),
            user_id: String(userId),
            client_id: String(clientId),
            created_at: Number(createdAt),
            expires_at: Number(expiresAt),
            rotated_at: null,
            revoked_at: null
          });
          changes = 1;
        } else if (
          query.includes('UPDATE desktop_refresh_tokens') &&
          query.includes('SET rotated_at')
        ) {
          const [rotatedAt, revokedAt, hash] = values;
          const row = refresh.get(String(hash));
          if (row && row.rotated_at === null && row.revoked_at === null) {
            row.rotated_at = Number(rotatedAt);
            row.revoked_at = Number(revokedAt);
            changes = 1;
          }
        } else if (
          query.includes('UPDATE desktop_access_tokens') &&
          query.includes('WHERE session_id')
        ) {
          const [revokedAt, sessionId] = values;
          for (const row of access.values()) {
            if (row.session_id === sessionId) {
              row.revoked_at ??= Number(revokedAt);
              changes += 1;
            }
          }
        } else if (
          query.includes('UPDATE desktop_refresh_tokens') &&
          query.includes('WHERE session_id')
        ) {
          const [revokedAt, sessionId] = values;
          for (const row of refresh.values()) {
            if (row.session_id === sessionId) {
              row.revoked_at ??= Number(revokedAt);
              changes += 1;
            }
          }
        }
        return { success: true, meta: { changes } };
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
  return { db, attempts, access, refresh, users, sessions };
}

async function sessionTokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

function desktopAuthEnv(db: D1Database) {
  return {
    ENVIRONMENT: 'beta' as const,
    AUTH_MODE: 'email-code' as const,
    DESKTOP_AUTH_ENABLED: 'true',
    DB: db,
    EMAIL: { send: async () => ({ messageId: 'unused' }) },
    AUTH_EMAIL_FROM: 'login@auth.example.com',
    AUTH_OTP_PEPPER: 'test-pepper',
    TURNSTILE_SITE_KEY: 'site-key',
    TURNSTILE_SECRET_KEY: 'turnstile-secret'
  };
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  );
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

describe('desktop authorization', () => {
  it.each([
    'missing',
    'bearer-only',
    'invalid-cookie',
    'expired-cookie',
    'expired-cookie-with-bearer'
  ])('requires browser approval with %s credentials', async (credentials) => {
    const session: AuthSession = {
      userId: toUserId('user_desktop_test'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code'
    };
    const fixture = desktopAuthD1(session);
    const env = desktopAuthEnv(fixture.db);
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const start = async () => {
      const response = await worker.fetch(
        new Request('https://zcad.app/api/auth/desktop/start', {
          method: 'POST',
          body: JSON.stringify({
            clientId: 'openzcad-macos',
            state,
            codeChallenge: await codeChallenge(verifier)
          })
        }),
        env
      );
      expect(response.status).toBe(201);
      return response.json() as Promise<{
        attemptId: string;
        userCode: string;
      }>;
    };
    // An existing native session remains usable for ordinary authenticated APIs.
    const existing = await start();
    await approveDesktopAuthorization(existing, session, env);
    const issued = await exchangeDesktopAuthorization(
      { ...existing, clientId: 'openzcad-macos', state, verifier },
      env
    );
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    const ordinary = await worker.fetch(
      new Request('https://zcad.app/api/session', {
        headers: { authorization: `Bearer ${issued.accessToken}` }
      }),
      env
    );
    expect(ordinary.status).toBe(200);
    expect(await ordinary.json()).toMatchObject({ userId: session.userId });

    const pending = await start();
    const before = { ...fixture.attempts.get(pending.attemptId)! };
    const headers = new Headers();
    if (credentials.includes('bearer')) {
      headers.set('authorization', `Bearer ${issued.accessToken}`);
    }
    if (credentials.includes('cookie')) {
      const token = `browser-${credentials}`;
      headers.set('cookie', `__Host-openzcad_session=${token}`);
      if (credentials.startsWith('expired')) {
        fixture.sessions.set(await sessionTokenHash(token), {
          user_id: session.userId,
          expires_at: Math.floor(Date.now() / 1000) - 60
        });
      }
    }
    const approval = await worker.fetch(
      new Request('https://zcad.app/api/auth/desktop/approve', {
        method: 'POST',
        headers,
        body: JSON.stringify(pending)
      }),
      env
    );
    expect(approval.status).toBe(401);
    expect(await approval.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fixture.attempts.get(pending.attemptId)).toEqual(before);
    const exchange = await worker.fetch(
      new Request('https://zcad.app/api/auth/desktop/exchange', {
        method: 'POST',
        body: JSON.stringify({
          ...pending,
          clientId: 'openzcad-macos',
          state,
          verifier
        })
      }),
      env
    );
    expect(exchange.status).toBe(202);
    expect(await exchange.json()).toEqual({ status: 'pending' });
    expect(fixture.access.size).toBe(1);
    expect(fixture.refresh.size).toBe(1);
  });

  it.each(['cookie-only', 'cookie-with-bearer'])(
    'approves and exchanges only the browser identity with %s',
    async (credentials) => {
      const native: AuthSession = {
        userId: toUserId('user_native_test'),
        displayName: 'native',
        email: 'native@example.com',
        mode: 'email-code'
      };
      const browser: AuthSession = {
        userId: toUserId('user_browser_test'),
        displayName: 'browser',
        email: 'browser@example.com',
        mode: 'email-code'
      };
      const fixture = desktopAuthD1(native);
      fixture.users.set(browser.userId, browser.email!);
      fixture.sessions.set(await sessionTokenHash('browser-session'), {
        user_id: browser.userId,
        expires_at: Math.floor(Date.now() / 1000) + 600
      });
      const env = desktopAuthEnv(fixture.db);
      const state = 's'.repeat(43);
      const verifier = 'v'.repeat(43);
      const start = async () =>
        startDesktopAuthorization(
          new Request('https://zcad.app/api/auth/desktop/start'),
          {
            clientId: 'openzcad-macos',
            state,
            codeChallenge: await codeChallenge(verifier)
          },
          env
        );
      const existing = await start();
      await approveDesktopAuthorization(existing, native, env);
      const issued = await exchangeDesktopAuthorization(
        { ...existing, clientId: 'openzcad-macos', state, verifier },
        env
      );
      if (issued.status !== 'authorized') throw new Error('expected tokens');
      const pending = await start();
      const headers = new Headers({
        cookie: '__Host-openzcad_session=browser-session'
      });
      if (credentials.includes('bearer')) {
        headers.set('authorization', `Bearer ${issued.accessToken}`);
      }
      const approval = await worker.fetch(
        new Request('https://zcad.app/api/auth/desktop/approve', {
          method: 'POST',
          headers,
          body: JSON.stringify(pending)
        }),
        env
      );
      expect(approval.status).toBe(200);
      expect(await approval.json()).toEqual({ ok: true });
      expect(fixture.attempts.get(pending.attemptId)?.user_id).toBe(
        browser.userId
      );
      const exchange = await worker.fetch(
        new Request('https://zcad.app/api/auth/desktop/exchange', {
          method: 'POST',
          body: JSON.stringify({
            ...pending,
            clientId: 'openzcad-macos',
            state,
            verifier
          })
        }),
        env
      );
      expect(exchange.status).toBe(200);
      expect(await exchange.json()).toMatchObject({
        status: 'authorized',
        session: browser
      });
    }
  );

  it('binds a browser approval to PKCE and rotates refresh credentials', async () => {
    const session: AuthSession = {
      userId: toUserId('user_desktop_test'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code'
    };
    const fixture = desktopAuthD1(session);
    const env = {
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      DESKTOP_AUTH_ENABLED: 'true',
      DB: fixture.db,
      EMAIL: { send: async () => ({ messageId: 'unused' }) },
      AUTH_EMAIL_FROM: 'login@auth.example.com',
      AUTH_OTP_PEPPER: 'test-pepper',
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'turnstile-secret'
    };
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const started = await startDesktopAuthorization(
      new Request('https://zcad.app/api/auth/desktop/start'),
      {
        clientId: 'openzcad-macos',
        state,
        codeChallenge: await codeChallenge(verifier)
      },
      env
    );
    expect(started.browserUrl).toBe(
      `https://zcad.app/?desktopAuth=${started.attemptId}`
    );
    expect(started.userCode).toMatch(/^[A-Z0-9]{8}$/);
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: started.attemptId,
          clientId: 'openzcad-macos',
          state,
          verifier
        },
        env
      )
    ).resolves.toEqual({ status: 'pending' });
    await expect(
      approveDesktopAuthorization(
        { attemptId: started.attemptId, userCode: 'WRONG123' },
        session,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });

    await approveDesktopAuthorization(
      { attemptId: started.attemptId, userCode: started.userCode },
      session,
      env
    );
    const issued = await exchangeDesktopAuthorization(
      {
        attemptId: started.attemptId,
        clientId: 'openzcad-macos',
        state,
        verifier
      },
      env
    );
    expect(issued).toMatchObject({ status: 'authorized', session });
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    await expect(
      authenticateRequest(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${issued.accessToken}` }
        }),
        env
      )
    ).resolves.toEqual({
      ...session,
      entitlements: {
        tier: 'free',
        projectLimit: 100,
        storageLimitBytes: 100 * 1024 ** 2,
        projectStorageLimitBytes: 100 * 1024 ** 2,
        artifactLimitBytes: 100 * 1024 ** 2,
        ai: {
          requestLimit: 6,
          costLimitUnits: 24,
          windowSeconds: 600,
          concurrencyLimit: 2,
          monthlyCredits: 25
        }
      }
    });
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: started.attemptId,
          clientId: 'openzcad-macos',
          state,
          verifier
        },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_CONSUMED' });

    const rotated = await refreshDesktopAuthorization(
      {
        clientId: 'openzcad-macos',
        refreshToken: issued.refreshToken
      },
      env
    );
    expect(rotated.refreshToken).not.toBe(issued.refreshToken);
    await expect(
      authenticateRequest(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${rotated.accessToken}` }
        }),
        env
      )
    ).resolves.toEqual({
      ...session,
      entitlements: {
        tier: 'free',
        projectLimit: 100,
        storageLimitBytes: 100 * 1024 ** 2,
        projectStorageLimitBytes: 100 * 1024 ** 2,
        artifactLimitBytes: 100 * 1024 ** 2,
        ai: {
          requestLimit: 6,
          costLimitUnits: 24,
          windowSeconds: 600,
          concurrencyLimit: 2,
          monthlyCredits: 25
        }
      }
    });

    await expect(
      refreshDesktopAuthorization(
        {
          clientId: 'openzcad-macos',
          refreshToken: issued.refreshToken
        },
        env
      )
    ).rejects.toThrow('expired');
    await expect(
      authenticateRequest(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${rotated.accessToken}` }
        }),
        env
      )
    ).rejects.toThrow('expired');
  });

  it('admits the iPhone and iPad client at every layer, bound to its own id (ADR-026)', async () => {
    const session: AuthSession = {
      userId: toUserId('user_ios_test'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code'
    };
    const fixture = desktopAuthD1(session);
    const env = desktopAuthEnv(fixture.db);
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const started = await startDesktopAuthorization(
      new Request('https://zcad.app/api/auth/desktop/start'),
      {
        clientId: 'openzcad-ios',
        state,
        codeChallenge: await codeChallenge(verifier)
      },
      env
    );
    expect(fixture.attempts.get(started.attemptId)?.client_id).toBe(
      'openzcad-ios'
    );
    await approveDesktopAuthorization(started, session, env);
    // An attempt started by one client cannot be redeemed as another.
    await expect(
      exchangeDesktopAuthorization(
        { ...started, clientId: 'openzcad-macos', state, verifier },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    const issued = await exchangeDesktopAuthorization(
      { ...started, clientId: 'openzcad-ios', state, verifier },
      env
    );
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    expect([...fixture.access.values()].map((row) => row.client_id)).toEqual([
      'openzcad-ios'
    ]);

    // The access-token validator admits the iOS token for ordinary APIs.
    const bearer = (token: string) =>
      worker.fetch(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${token}` }
        }),
        env
      );
    const ordinary = await bearer(issued.accessToken);
    expect(ordinary.status).toBe(200);
    expect(await ordinary.json()).toMatchObject({ userId: session.userId });

    // The refresh path rotates it under the same client.
    const rotated = await refreshDesktopAuthorization(
      { clientId: 'openzcad-ios', refreshToken: issued.refreshToken },
      env
    );
    expect((await bearer(rotated.accessToken)).status).toBe(200);

    // Presenting it as another client revokes the whole session.
    await expect(
      refreshDesktopAuthorization(
        { clientId: 'openzcad-macos', refreshToken: rotated.refreshToken },
        env
      )
    ).rejects.toThrow('expired');
    expect((await bearer(rotated.accessToken)).status).toBe(401);
  });

  it('approves the iPhone and iPad app in one tap, redeemable only with the proof its sheet receives', async () => {
    const session: AuthSession = {
      userId: toUserId('user_ios_one_tap'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code'
    };
    const fixture = desktopAuthD1(session);
    const env = desktopAuthEnv(fixture.db);
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    const start = (clientId: string, approval?: string) =>
      codeChallenge(verifier).then((challenge) =>
        startDesktopAuthorization(
          new Request('https://zcad.app/api/auth/desktop/start'),
          { clientId, state, codeChallenge: challenge, approval },
          env
        )
      );

    // A build from before one-tap shows its code and polls without a proof,
    // so its page keeps the code form.
    const older = await start('openzcad-ios');
    expect(new URL(older.browserUrl).searchParams.has('nativeApp')).toBe(false);

    const started = await start('openzcad-ios', 'callback');
    const page = new URL(started.browserUrl);
    expect(page.searchParams.get('desktopAuth')).toBe(started.attemptId);
    expect(page.searchParams.get('nativeApp')).toBe('ios');
    expect(page.searchParams.has('code')).toBe(false);

    const approval = await approveDesktopAuthorization(
      { attemptId: started.attemptId, userCode: undefined },
      session,
      env
    );
    const callback = new URL(approval.callbackUrl!);
    expect(callback.protocol).toBe('openzcad-ios-sign-in:');
    expect(callback.host).toBe('approved');
    expect(callback.searchParams.get('attempt')).toBe(started.attemptId);
    const proof = callback.searchParams.get('proof')!;
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // `approved_at` stays empty, so a Worker from before this flow (a
    // rollback) reads the attempt as pending and cannot redeem it without
    // the proof.
    expect(fixture.attempts.get(started.attemptId)?.approved_at).toBeNull();
    expect(fixture.attempts.get(started.attemptId)?.user_id).toBe(
      session.userId
    );
    // Approved once: a second tap cannot swap the proof.
    await expect(
      approveDesktopAuthorization(
        { attemptId: started.attemptId, userCode: undefined },
        session,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    // Only a hash is kept, and the typed code no longer approves it.
    expect(
      fixture.attempts.get(started.attemptId)?.user_code_hash
    ).not.toContain(proof);
    await expect(
      approveDesktopAuthorization(started, session, env)
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });

    // Whoever started the attempt and sent the link has no proof: approved
    // on someone else's page, it stays pending for them and issues nothing.
    const exchange = (extra: Record<string, unknown>) =>
      exchangeDesktopAuthorization(
        {
          attemptId: started.attemptId,
          clientId: 'openzcad-ios',
          state,
          verifier,
          ...extra
        },
        env
      );
    await expect(exchange({})).resolves.toEqual({ status: 'pending' });
    await expect(exchange({ proof: 'x'.repeat(43) })).rejects.toMatchObject({
      code: 'DESKTOP_AUTH_INVALID'
    });
    expect(fixture.access.size).toBe(0);

    const issued = await exchange({ proof });
    expect(issued.status).toBe('authorized');
    expect([...fixture.access.values()].map((row) => row.client_id)).toEqual([
      'openzcad-ios'
    ]);
    await expect(exchange({ proof })).rejects.toMatchObject({
      code: 'DESKTOP_AUTH_CONSUMED'
    });

    // The Mac app keeps its typed code: no one-tap page, no code-less approval.
    const mac = await start('openzcad-macos');
    expect(new URL(mac.browserUrl).searchParams.has('nativeApp')).toBe(false);
    await expect(
      approveDesktopAuthorization(
        { attemptId: mac.attemptId, userCode: undefined },
        session,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    // A proof is never accepted for an attempt approved by code.
    await approveDesktopAuthorization(mac, session, env);
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: mac.attemptId,
          clientId: 'openzcad-macos',
          state,
          verifier,
          proof
        },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });

    // Another account cannot take over an attempt this one approved.
    const other: AuthSession = { ...session, userId: toUserId('user_other') };
    await expect(
      approveDesktopAuthorization(
        {
          attemptId: (await start('openzcad-ios', 'callback')).attemptId,
          userCode: null
        },
        session,
        env
      ).then((first) =>
        approveDesktopAuthorization(
          {
            attemptId: new URL(first.callbackUrl!).searchParams.get('attempt'),
            userCode: undefined
          },
          other,
          env
        )
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
  });

  it('refuses a client id outside the native allowlist at every layer', async () => {
    const session: AuthSession = {
      userId: toUserId('user_unknown_client_test'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code'
    };
    const fixture = desktopAuthD1(session);
    const env = desktopAuthEnv(fixture.db);
    const state = 's'.repeat(43);
    const verifier = 'v'.repeat(43);
    for (const clientId of ['openzcad-android', 'OPENZCAD-IOS', '', null]) {
      await expect(
        startDesktopAuthorization(
          new Request('https://zcad.app/api/auth/desktop/start'),
          { clientId, state, codeChallenge: await codeChallenge(verifier) },
          env
        )
      ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_CLIENT_INVALID' });
      await expect(
        exchangeDesktopAuthorization(
          { attemptId: 'a'.repeat(36), clientId, state, verifier },
          env
        )
      ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_CLIENT_INVALID' });
      await expect(
        refreshDesktopAuthorization(
          { clientId, refreshToken: 'r'.repeat(43) },
          env
        )
      ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_CLIENT_INVALID' });
    }
    expect(fixture.attempts.size).toBe(0);

    // A stored token whose client left the allowlist stops authenticating.
    const started = await startDesktopAuthorization(
      new Request('https://zcad.app/api/auth/desktop/start'),
      {
        clientId: 'openzcad-ios',
        state,
        codeChallenge: await codeChallenge(verifier)
      },
      env
    );
    await approveDesktopAuthorization(started, session, env);
    const issued = await exchangeDesktopAuthorization(
      { ...started, clientId: 'openzcad-ios', state, verifier },
      env
    );
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    for (const row of fixture.access.values())
      row.client_id = 'openzcad-android';
    await expect(
      authenticateRequest(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${issued.accessToken}` }
        }),
        env
      )
    ).rejects.toThrow('expired');
  });

  it('fails closed when the desktop rollout flag is absent', async () => {
    await expect(
      startDesktopAuthorization(
        new Request('https://zcad.app/api/auth/desktop/start'),
        {
          clientId: 'openzcad-macos',
          state: 's'.repeat(43),
          codeChallenge: 'c'.repeat(43)
        },
        {
          ENVIRONMENT: 'beta',
          AUTH_MODE: 'email-code'
        }
      )
    ).rejects.toMatchObject({
      status: 503,
      code: 'DESKTOP_AUTH_UNAVAILABLE'
    });
  });
});
