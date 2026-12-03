import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { toUserId, type AuthSession } from '@openzcad/shared';
import worker from '../apps/web/worker/index';
import {
  approveDesktopAuthorization,
  authenticateRequest,
  createIosAppAttestChallenge,
  exchangeDesktopAuthorization,
  iosAttestClientData,
  iosStartClientData,
  refreshDesktopAuthorization,
  registerIosAppAttestKey,
  startDesktopAuthorization
} from '../apps/web/worker/auth';
import { appAttestClientDataHash } from '../apps/web/worker/appAttest';
import { sessionHashWriteAuthorization } from '../apps/web/worker/e2eeWriteAuthorization';
import {
  iosAppAttestPolicy,
  sha256 as sha256Hex
} from '../apps/web/worker/sessionCredentials';
import {
  appAttestService,
  base64,
  DEVELOPMENT_AAGUID,
  type AppAttestDevice,
  type AppAttestService
} from './support/app-attest-fixture';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

/**
 * Security finding: a look-alike iOS app could claim the public
 * `openzcad-ios` client id, start its own attempt, show the real approval
 * page in its own sheet and redeem the callback proof with its own PKCE
 * verifier. These run the real migrations and SQL: only an attempt started
 * with an App Attest assertion for the configured App ID is ever approved,
 * exchanged or refreshed.
 */
const pki = vi.hoisted(() => ({ root: new Uint8Array() }));
vi.mock('../apps/web/worker/appAttestRoot', () => ({
  appleAppAttestRootCertificate: () => pki.root.slice()
}));

const APP_ID = 'ABCDE12345.app.esau.openzcad.ios';
const LOOKALIKE_APP_ID = 'ZZZZZ99999.com.example.openzcad';
const IOS = 'openzcad-ios';
const user: AuthSession = {
  userId: toUserId('user_ios_attest'),
  displayName: 'person',
  email: 'person@example.com',
  mode: 'email-code'
};

let service: AppAttestService;
beforeAll(async () => {
  service = await appAttestService();
  pki.root = service.root;
});

function fixture(overrides: Record<string, string | undefined> = {}) {
  const sqlite: DatabaseSync = migratedDatabase();
  sqlite
    .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
    .run(user.userId, user.email!, 0);
  const env = {
    ENVIRONMENT: 'beta' as const,
    AUTH_MODE: 'email-code' as const,
    DESKTOP_AUTH_ENABLED: 'true',
    IOS_APP_ATTEST_APP_ID: APP_ID,
    DB: sqliteD1(sqlite),
    EMAIL: { send: async () => ({ messageId: 'unused' }) },
    AUTH_EMAIL_FROM: 'login@auth.example.com',
    AUTH_OTP_PEPPER: 'test-pepper',
    TURNSTILE_SITE_KEY: 'site-key',
    TURNSTILE_SECRET_KEY: 'turnstile-secret',
    ...overrides
  };
  return { sqlite, env };
}

type Env = Omit<ReturnType<typeof fixture>['env'], 'IOS_APP_ATTEST_APP_ID'> & {
  IOS_APP_ATTEST_APP_ID?: string;
};

async function codeChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  );
  return base64(digest)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

const request = () => new Request('https://zcad.app/api/auth/desktop/start');

async function challenge(env: Env): Promise<string> {
  return (await createIosAppAttestChallenge(request(), { clientId: IOS }, env))
    .challenge;
}

/** The app's first launch: attest a fresh key once. */
async function registered(env: Env, appId = APP_ID) {
  const device = await service.device(appId);
  const nonce = await challenge(env);
  await registerIosAppAttestKey(
    {
      clientId: IOS,
      keyId: device.keyId,
      challenge: nonce,
      attestation: base64(
        await device.attest(
          await appAttestClientDataHash(iosAttestClientData(nonce))
        )
      )
    },
    env
  );
  return device;
}

interface Pending {
  attemptId: string;
  browserUrl: string;
  state: string;
  verifier: string;
}

/** A sign-in start as the app makes it: a challenge, then the assertion. */
async function attestedStart(
  env: Env,
  device: AppAttestDevice,
  options: {
    seed?: string;
    signed?: Partial<{
      state: string;
      codeChallenge: string;
      clientId: string;
    }>;
    reuseChallenge?: string;
    assertion?: (clientDataHash: Uint8Array) => Promise<Uint8Array>;
  } = {}
): Promise<Pending & { challenge: string; assertion: string }> {
  const seed = options.seed ?? 's';
  const state = seed.repeat(43);
  const verifier = `v${seed}`.repeat(22).slice(0, 43);
  const pkce = await codeChallenge(verifier);
  const nonce = options.reuseChallenge ?? (await challenge(env));
  const clientDataHash = await appAttestClientDataHash(
    iosStartClientData({
      challenge: nonce,
      clientId: options.signed?.clientId ?? IOS,
      state: options.signed?.state ?? state,
      codeChallenge: options.signed?.codeChallenge ?? pkce
    })
  );
  const assertion = base64(
    await (options.assertion ?? ((hash) => device.assert(hash)))(clientDataHash)
  );
  const started = await startDesktopAuthorization(
    request(),
    {
      clientId: IOS,
      state,
      codeChallenge: pkce,
      approval: 'callback',
      appAttest: { keyId: device.keyId, challenge: nonce, assertion }
    },
    env
  );
  return { ...started, state, verifier, challenge: nonce, assertion };
}

async function approveAndExchange(env: Env, pending: Pending) {
  const approval = await approveDesktopAuthorization(
    { attemptId: pending.attemptId, userCode: undefined },
    user,
    env
  );
  const proof = new URL(approval.callbackUrl!).searchParams.get('proof')!;
  return {
    proof,
    issued: await exchangeDesktopAuthorization(
      {
        attemptId: pending.attemptId,
        clientId: IOS,
        state: pending.state,
        verifier: pending.verifier,
        proof
      },
      env
    )
  };
}

const attempts = (sqlite: DatabaseSync) =>
  (
    sqlite.prepare('SELECT COUNT(*) AS n FROM desktop_auth_attempts').get() as {
      n: number;
    }
  ).n;

describe('iPhone and iPad sign-in requires App Attest', () => {
  it('signs in the genuine attested app and keeps proof, PKCE, state and expiry', async () => {
    const { sqlite, env } = fixture();
    const device = await registered(env);
    const pending = await attestedStart(env, device);
    expect(new URL(pending.browserUrl).searchParams.get('nativeApp')).toBe(
      'ios'
    );
    const row = sqlite
      .prepare('SELECT app_attest_key_id FROM desktop_auth_attempts')
      .get() as { app_attest_key_id: string };
    expect(row.app_attest_key_id).toBe(device.keyId);

    const approval = await approveDesktopAuthorization(
      { attemptId: pending.attemptId, userCode: undefined },
      user,
      env
    );
    const proof = new URL(approval.callbackUrl!).searchParams.get('proof')!;
    const exchange = (extra: Record<string, unknown>) =>
      exchangeDesktopAuthorization(
        {
          attemptId: pending.attemptId,
          clientId: IOS,
          state: pending.state,
          verifier: pending.verifier,
          ...extra
        },
        env
      );
    // Unchanged: no proof stays pending, a wrong proof, state or verifier
    // is refused.
    await expect(exchange({})).resolves.toEqual({ status: 'pending' });
    await expect(exchange({ proof: 'x'.repeat(43) })).rejects.toMatchObject({
      code: 'DESKTOP_AUTH_INVALID'
    });
    await expect(
      exchange({ proof, state: 't'.repeat(43) })
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    await expect(
      exchange({ proof, verifier: 'w'.repeat(43) })
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });

    const issued = await exchange({ proof });
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    // The proof is one-time.
    await expect(exchange({ proof })).rejects.toMatchObject({
      code: 'DESKTOP_AUTH_CONSUMED'
    });
    // Every token carries the key; a refresh keeps it.
    const keys = () =>
      sqlite
        .prepare(
          `SELECT app_attest_key_id AS key FROM desktop_access_tokens
           UNION ALL SELECT app_attest_key_id FROM desktop_refresh_tokens`
        )
        .all()
        .map((r) => (r as { key: string }).key);
    expect(keys()).toEqual([device.keyId, device.keyId]);
    const bearer = (token: string) =>
      authenticateRequest(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${token}` }
        }),
        env
      );
    await expect(bearer(issued.accessToken)).resolves.toMatchObject({
      userId: user.userId
    });
    const rotated = await refreshDesktopAuthorization(
      { clientId: IOS, refreshToken: issued.refreshToken },
      env
    );
    expect(new Set(keys())).toEqual(new Set([device.keyId]));
    await expect(bearer(rotated.accessToken)).resolves.toMatchObject({
      userId: user.userId
    });

    // Expiry still applies to an attested attempt.
    const late = await attestedStart(env, device, { seed: 'e' });
    sqlite
      .prepare('UPDATE desktop_auth_attempts SET expires_at = 0 WHERE id = ?')
      .run(late.attemptId);
    await expect(
      approveDesktopAuthorization(
        { attemptId: late.attemptId, userCode: undefined },
        user,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
  });

  it('refuses an openzcad-ios start without a valid, fresh assertion', async () => {
    const { sqlite, env } = fixture();
    const device = await registered(env);
    const pkce = await codeChallenge('v'.repeat(43));
    const start = (appAttest: unknown) =>
      startDesktopAuthorization(
        request(),
        {
          clientId: IOS,
          state: 's'.repeat(43),
          codeChallenge: pkce,
          appAttest
        },
        env
      );
    // The look-alike app's request: everything but an assertion.
    await expect(start(undefined)).rejects.toMatchObject({
      status: 400,
      code: 'IOS_APP_ATTEST_REQUIRED'
    });
    // Through the route, as an older build or a look-alike sends it.
    const response = await worker.fetch(
      new Request('https://zcad.app/api/auth/desktop/start', {
        method: 'POST',
        body: JSON.stringify({
          clientId: IOS,
          state: 's'.repeat(43),
          codeChallenge: pkce,
          approval: 'callback'
        })
      }),
      env
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'IOS_APP_ATTEST_REQUIRED'
    });
    // A challenge the server never issued.
    await expect(
      start({
        keyId: device.keyId,
        challenge: 'c'.repeat(43),
        assertion: base64(new Uint8Array(8))
      })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_CHALLENGE_INVALID' });
    // An expired challenge.
    const stale = await challenge(env);
    sqlite.prepare('UPDATE ios_app_attest_challenges SET expires_at = 0').run();
    await expect(
      attestedStart(env, device, { reuseChallenge: stale })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_CHALLENGE_INVALID' });
    // A key the server never saw attested.
    const unknown = await service.device(APP_ID);
    await expect(attestedStart(env, unknown)).rejects.toMatchObject({
      code: 'IOS_APP_ATTEST_KEY_UNKNOWN'
    });
    // An assertion over different values than the request carries.
    for (const signed of [
      { state: 'x'.repeat(43) },
      { codeChallenge: 'y'.repeat(43) },
      { clientId: 'openzcad-macos' }
    ]) {
      await expect(
        attestedStart(env, device, { signed })
      ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });
    }
    // Garbage.
    await expect(
      start({
        keyId: device.keyId,
        challenge: await challenge(env),
        assertion: 'not base64!'
      })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });
    expect(attempts(sqlite)).toBe(0);
  });

  it('refuses an assertion from another App ID even with valid state, PKCE, proof and client id', async () => {
    const { sqlite, env } = fixture();
    // A look-alike with its own App Attest key, certified by Apple for its
    // own team and bundle, cannot register it here...
    const lookalike = await service.device(LOOKALIKE_APP_ID);
    const nonce = await challenge(env);
    await expect(
      registerIosAppAttestKey(
        {
          clientId: IOS,
          keyId: lookalike.keyId,
          challenge: nonce,
          attestation: base64(
            await lookalike.attest(
              await appAttestClientDataHash(iosAttestClientData(nonce))
            )
          )
        },
        env
      )
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });
    // ...nor sign a start with it.
    await expect(attestedStart(env, lookalike)).rejects.toMatchObject({
      code: 'IOS_APP_ATTEST_KEY_UNKNOWN'
    });
    // Even a genuine registered key, made to assert for another App ID,
    // is refused.
    const device = await registered(env);
    await expect(
      attestedStart(env, device, {
        assertion: (hash) => device.assert(hash, { appId: LOOKALIKE_APP_ID })
      })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });
    // A key attested for a previous App ID stops working once the server
    // attests another (team change): looked up per App ID.
    await expect(
      attestedStart(
        { ...env, IOS_APP_ATTEST_APP_ID: 'QQQQQ11111.app.esau.openzcad.ios' },
        device
      )
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_KEY_UNKNOWN' });
    expect(attempts(sqlite)).toBe(0);
  });

  it('refuses a replayed challenge, attestation, assertion or approval proof', async () => {
    const { sqlite, env } = fixture();
    const device = await service.device(APP_ID);
    const nonce = await challenge(env);
    const attestation = base64(
      await device.attest(
        await appAttestClientDataHash(iosAttestClientData(nonce))
      )
    );
    const register = (challengeValue: string) =>
      registerIosAppAttestKey(
        {
          clientId: IOS,
          keyId: device.keyId,
          challenge: challengeValue,
          attestation
        },
        env
      );
    await expect(register(nonce)).resolves.toEqual({ ok: true });
    // The same attestation and challenge again.
    await expect(register(nonce)).rejects.toMatchObject({
      code: 'IOS_APP_ATTEST_CHALLENGE_INVALID'
    });
    // The same attestation under a fresh challenge: the nonce no longer
    // matches.
    await expect(register(await challenge(env))).rejects.toMatchObject({
      code: 'IOS_APP_ATTEST_INVALID'
    });

    const first = await attestedStart(env, device);
    // The start's challenge is gone.
    await expect(
      attestedStart(env, device, { reuseChallenge: first.challenge })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_CHALLENGE_INVALID' });
    // The same assertion, under a fresh challenge it does not cover.
    await expect(
      startDesktopAuthorization(
        request(),
        {
          clientId: IOS,
          state: first.state,
          codeChallenge: await codeChallenge(first.verifier),
          appAttest: {
            keyId: device.keyId,
            challenge: await challenge(env),
            assertion: first.assertion
          }
        },
        env
      )
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });
    // An assertion whose counter does not rise past the last accepted one.
    const accepted = (
      sqlite.prepare('SELECT sign_count FROM ios_app_attest_keys').get() as {
        sign_count: number;
      }
    ).sign_count;
    expect(accepted).toBeGreaterThan(0);
    await expect(
      attestedStart(env, device, {
        seed: 'r',
        assertion: (hash) => device.assert(hash, { counter: accepted })
      })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_INVALID' });

    // The approval proof is minted once and redeemed once.
    const { proof, issued } = await approveAndExchange(env, first);
    expect(issued.status).toBe('authorized');
    await expect(
      approveDesktopAuthorization(
        { attemptId: first.attemptId, userCode: undefined },
        user,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: first.attemptId,
          clientId: IOS,
          state: first.state,
          verifier: first.verifier,
          proof
        },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_CONSUMED' });
    expect(attempts(sqlite)).toBe(1);
  });

  it('never approves, exchanges or refreshes an iOS row without a key, and turns off with the App ID', async () => {
    const { sqlite, env } = fixture();
    const device = await registered(env);
    // An attempt as a Worker from before this change created it. The
    // database now refuses one outright (migration 0073); the Worker's own
    // checks are tested on a row from before that trigger existed.
    const legacy = {
      attemptId: crypto.randomUUID(),
      state: 'l'.repeat(43),
      verifier: 'm'.repeat(43)
    };
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO desktop_auth_attempts
             (id, state_hash, code_challenge, client_id, created_at, expires_at)
           VALUES (?, 'h', 'c', ?, 0, 9999999999)`
        )
        .run(crypto.randomUUID(), IOS)
    ).toThrow('openzcad-ios requires an App Attest key');
    sqlite.exec('DROP TRIGGER require_ios_attest_attempt');
    sqlite
      .prepare(
        `INSERT INTO desktop_auth_attempts
           (id, state_hash, code_challenge, client_id, user_code_hash,
            created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        legacy.attemptId,
        Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              'SHA-256',
              new TextEncoder().encode(legacy.state)
            )
          ),
          (b) => b.toString(16).padStart(2, '0')
        ).join(''),
        await codeChallenge(legacy.verifier),
        IOS,
        'unused',
        0,
        9_999_999_999
      );
    await expect(
      approveDesktopAuthorization(
        { attemptId: legacy.attemptId, userCode: undefined },
        user,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    // Even approved by a pre-change Worker, it is never exchanged.
    sqlite
      .prepare(
        `UPDATE desktop_auth_attempts SET user_id = ?, approved_at = 1
         WHERE id = ?`
      )
      .run(user.userId, legacy.attemptId);
    await expect(
      exchangeDesktopAuthorization({ ...legacy, clientId: IOS }, env)
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });

    // Tokens a pre-change Worker issued to the client id are dead.
    const attested = await approveAndExchange(
      env,
      await attestedStart(env, device)
    );
    if (attested.issued.status !== 'authorized') throw new Error('tokens');
    // An older Worker cannot issue a keyless iOS token any more.
    for (const table of ['desktop_access_tokens', 'desktop_refresh_tokens']) {
      expect(() =>
        sqlite
          .prepare(
            `INSERT INTO ${table}
               (token_hash, session_id, user_id, client_id, created_at,
                expires_at)
             VALUES (?, 's', ?, ?, 0, 9999999999)`
          )
          .run(`old-worker-${table}`, user.userId, IOS)
      ).toThrow('openzcad-ios requires an App Attest key');
      sqlite
        .prepare(
          `INSERT INTO ${table}
             (token_hash, session_id, user_id, client_id, created_at,
              expires_at)
           VALUES (?, 's', ?, 'openzcad-macos', 0, 9999999999)`
        )
        .run(`old-worker-mac-${table}`, user.userId);
    }
    sqlite.exec(
      `UPDATE desktop_access_tokens SET app_attest_key_id = NULL;
       UPDATE desktop_refresh_tokens SET app_attest_key_id = NULL;`
    );
    const bearer = (token: string, environment: Env = env) =>
      worker.fetch(
        new Request('https://zcad.app/api/session', {
          headers: { authorization: `Bearer ${token}` }
        }),
        environment
      );
    expect((await bearer(attested.issued.accessToken)).status).toBe(401);
    await expect(
      refreshDesktopAuthorization(
        { clientId: IOS, refreshToken: attested.issued.refreshToken },
        env
      )
    ).rejects.toThrow('expired');

    // Unsetting the App ID turns iOS sign-in off and ends attested sessions,
    // without touching the Mac app.
    const second = await approveAndExchange(
      env,
      await attestedStart(env, device, { seed: 'q' })
    );
    if (second.issued.status !== 'authorized') throw new Error('tokens');
    const off = { ...env, IOS_APP_ATTEST_APP_ID: undefined };
    expect((await bearer(second.issued.accessToken, off)).status).toBe(401);
    await expect(
      refreshDesktopAuthorization(
        { clientId: IOS, refreshToken: second.issued.refreshToken },
        off
      )
    ).rejects.toThrow('expired');
    await expect(
      createIosAppAttestChallenge(request(), { clientId: IOS }, off)
    ).rejects.toMatchObject({
      status: 503,
      code: 'IOS_APP_ATTEST_UNAVAILABLE'
    });
    await expect(
      startDesktopAuthorization(
        request(),
        {
          clientId: IOS,
          state: 's'.repeat(43),
          codeChallenge: await codeChallenge('v'.repeat(43))
        },
        off
      )
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_UNAVAILABLE' });
    // A malformed App ID counts as unset.
    await expect(
      createIosAppAttestChallenge(
        request(),
        { clientId: IOS },
        { ...env, IOS_APP_ATTEST_APP_ID: 'app.esau.openzcad.ios' }
      )
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_UNAVAILABLE' });

    // The Mac app needs none of this.
    const mac = await startDesktopAuthorization(
      request(),
      {
        clientId: 'openzcad-macos',
        state: 'a'.repeat(43),
        codeChallenge: await codeChallenge('b'.repeat(43))
      },
      off
    );
    await approveDesktopAuthorization(mac, user, off);
    const macIssued = await exchangeDesktopAuthorization(
      {
        attemptId: mac.attemptId,
        clientId: 'openzcad-macos',
        state: 'a'.repeat(43),
        verifier: 'b'.repeat(43)
      },
      off
    );
    if (macIssued.status !== 'authorized') throw new Error('tokens');
    expect((await bearer(macIssued.accessToken, off)).status).toBe(200);
    await expect(
      refreshDesktopAuthorization(
        { clientId: 'openzcad-macos', refreshToken: macIssued.refreshToken },
        off
      )
    ).resolves.toMatchObject({ status: 'authorized' });
  });

  it('keeps the one-tap approval and client binding of an attested attempt (ADR-026)', async () => {
    const { sqlite, env } = fixture();
    const device = await registered(env);
    const pending = await attestedStart(env, device);
    const row = () =>
      sqlite
        .prepare(
          'SELECT user_id, approved_at, user_code_hash FROM desktop_auth_attempts WHERE id = ?'
        )
        .get(pending.attemptId) as {
        user_id: string | null;
        approved_at: number | null;
        user_code_hash: string;
      };
    const approval = await approveDesktopAuthorization(
      { attemptId: pending.attemptId, userCode: undefined },
      user,
      env
    );
    const callback = new URL(approval.callbackUrl!);
    expect(callback.protocol).toBe('openzcad-ios-sign-in:');
    expect(callback.host).toBe('approved');
    expect(callback.searchParams.get('attempt')).toBe(pending.attemptId);
    const proof = callback.searchParams.get('proof')!;
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // `approved_at` stays empty so a rolled-back Worker cannot redeem it
    // without the proof, and only the proof's hash is kept.
    expect(row()).toMatchObject({ user_id: user.userId, approved_at: null });
    expect(row().user_code_hash).not.toContain(proof);
    // Approved once, by one account: a second tap or another account cannot
    // swap the proof, and no typed code approves it.
    const other: AuthSession = { ...user, userId: toUserId('user_other') };
    for (const [input, session] of [
      [{ attemptId: pending.attemptId, userCode: undefined }, user],
      [{ attemptId: pending.attemptId, userCode: null }, other],
      [{ attemptId: pending.attemptId, userCode: 'ABCDEFGH' }, user]
    ] as const) {
      await expect(
        approveDesktopAuthorization(input, session, env)
      ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    }
    // An attempt started by one client cannot be redeemed as another.
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: pending.attemptId,
          clientId: 'openzcad-macos',
          state: pending.state,
          verifier: pending.verifier,
          proof
        },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    const issued = await exchangeDesktopAuthorization(
      {
        attemptId: pending.attemptId,
        clientId: IOS,
        state: pending.state,
        verifier: pending.verifier,
        proof
      },
      env
    );
    if (issued.status !== 'authorized') throw new Error('expected tokens');
    // Presenting its refresh token as another client ends the session.
    await expect(
      refreshDesktopAuthorization(
        { clientId: 'openzcad-macos', refreshToken: issued.refreshToken },
        env
      )
    ).rejects.toThrow('expired');
    const session = await worker.fetch(
      new Request('https://zcad.app/api/session', {
        headers: { authorization: `Bearer ${issued.accessToken}` }
      }),
      env
    );
    expect(session.status).toBe(401);

    // The Mac app keeps its typed code: no code-less approval, and a proof
    // is never accepted for an attempt approved by code.
    const mac = await startDesktopAuthorization(
      request(),
      {
        clientId: 'openzcad-macos',
        state: 'a'.repeat(43),
        codeChallenge: await codeChallenge('b'.repeat(43))
      },
      env
    );
    expect(new URL(mac.browserUrl).searchParams.has('nativeApp')).toBe(false);
    await expect(
      approveDesktopAuthorization(
        { attemptId: mac.attemptId, userCode: undefined },
        user,
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    await approveDesktopAuthorization(mac, user, env);
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: mac.attemptId,
          clientId: 'openzcad-macos',
          state: 'a'.repeat(43),
          verifier: 'b'.repeat(43),
          proof
        },
        env
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
  });

  it('serves the challenge and attestation routes, the attestation under its own body cap', async () => {
    const { env } = fixture();
    const post = (path: string, body: unknown) =>
      worker.fetch(
        new Request(`https://zcad.app${path}`, {
          method: 'POST',
          body: JSON.stringify(body)
        }),
        env
      );
    const issued = await post('/api/auth/desktop/attest/challenge', {
      clientId: IOS
    });
    expect(issued.status).toBe(201);
    const { challenge: nonce, expiresInSeconds } = (await issued.json()) as {
      challenge: string;
      expiresInSeconds: number;
    };
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresInSeconds).toBe(300);
    // Only the iOS client takes challenges.
    expect(
      (
        await post('/api/auth/desktop/attest/challenge', {
          clientId: 'openzcad-macos'
        })
      ).status
    ).toBe(400);

    const device = await service.device(APP_ID);
    const registered = await post('/api/auth/desktop/attest', {
      clientId: IOS,
      keyId: device.keyId,
      challenge: nonce,
      attestation: base64(
        await device.attest(
          await appAttestClientDataHash(iosAttestClientData(nonce))
        )
      )
    });
    expect(registered.status).toBe(201);
    expect(await registered.json()).toEqual({ ok: true });

    const oversized = await post('/api/auth/desktop/attest', {
      clientId: IOS,
      attestation: 'A'.repeat(17 * 1024)
    });
    expect(oversized.status).toBe(413);
  });
});

describe('iOS keys and sessions follow the current App Attest policy (review)', () => {
  const bearer = (token: string, environment: Env) =>
    worker.fetch(
      new Request('https://zcad.app/api/session', {
        headers: { authorization: `Bearer ${token}` }
      }),
      environment
    );

  it('ends development-key sign-ins when the Worker leaves development mode', async () => {
    const { env: dev } = fixture({ IOS_APP_ATTEST_ENVIRONMENT: 'development' });
    const device = await service.device(APP_ID);
    const nonce = await challenge(dev);
    await registerIosAppAttestKey(
      {
        clientId: IOS,
        keyId: device.keyId,
        challenge: nonce,
        attestation: base64(
          await device.attest(
            await appAttestClientDataHash(iosAttestClientData(nonce)),
            { aaguid: DEVELOPMENT_AAGUID }
          )
        )
      },
      dev
    );
    const signedIn = await approveAndExchange(
      dev,
      await attestedStart(dev, device)
    );
    if (signedIn.issued.status !== 'authorized') throw new Error('tokens');
    const pending = await attestedStart(dev, device, { seed: 'p' });
    expect((await bearer(signedIn.issued.accessToken, dev)).status).toBe(200);

    const production = { ...dev, IOS_APP_ATTEST_ENVIRONMENT: undefined };
    expect((await bearer(signedIn.issued.accessToken, production)).status).toBe(
      401
    );
    await expect(
      refreshDesktopAuthorization(
        { clientId: IOS, refreshToken: signedIn.issued.refreshToken },
        production
      )
    ).rejects.toThrow('expired');
    await expect(
      approveDesktopAuthorization(
        { attemptId: pending.attemptId, userCode: undefined },
        user,
        production
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    await expect(
      attestedStart(production, device, { seed: 'n' })
    ).rejects.toMatchObject({ code: 'IOS_APP_ATTEST_KEY_UNKNOWN' });
  });

  it('ends attempts and sessions of a previous App ID', async () => {
    const { env } = fixture();
    const device = await registered(env);
    const signedIn = await approveAndExchange(
      env,
      await attestedStart(env, device)
    );
    if (signedIn.issued.status !== 'authorized') throw new Error('tokens');
    const approved = await attestedStart(env, device, { seed: 'r' });
    const approval = await approveDesktopAuthorization(
      { attemptId: approved.attemptId, userCode: undefined },
      user,
      env
    );
    const proof = new URL(approval.callbackUrl!).searchParams.get('proof')!;

    const moved = {
      ...env,
      IOS_APP_ATTEST_APP_ID: 'FGHIJ67890.app.esau.openzcad.ios'
    };
    expect((await bearer(signedIn.issued.accessToken, moved)).status).toBe(401);
    await expect(
      refreshDesktopAuthorization(
        { clientId: IOS, refreshToken: signedIn.issued.refreshToken },
        moved
      )
    ).rejects.toThrow('expired');
    await expect(
      exchangeDesktopAuthorization(
        {
          attemptId: approved.attemptId,
          clientId: IOS,
          state: approved.state,
          verifier: approved.verifier,
          proof
        },
        moved
      )
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
  });

  it('stops collaboration-room writes of an iOS token the current policy no longer accepts', async () => {
    const { sqlite, env: dev } = fixture({
      IOS_APP_ATTEST_ENVIRONMENT: 'development'
    });
    const device = await service.device(APP_ID);
    const nonce = await challenge(dev);
    await registerIosAppAttestKey(
      {
        clientId: IOS,
        keyId: device.keyId,
        challenge: nonce,
        attestation: base64(
          await device.attest(
            await appAttestClientDataHash(iosAttestClientData(nonce)),
            { aaguid: DEVELOPMENT_AAGUID }
          )
        )
      },
      dev
    );
    const signedIn = await approveAndExchange(
      dev,
      await attestedStart(dev, device)
    );
    if (signedIn.issued.status !== 'authorized') throw new Error('tokens');
    const tokenHash = await sha256Hex(signedIn.issued.accessToken);
    // The room's write predicate, evaluated by SQLite as a write embeds it.
    const writes = (environment: {
      IOS_APP_ATTEST_APP_ID?: string;
      IOS_APP_ATTEST_ENVIRONMENT?: string;
    }) => {
      const authorization = sessionHashWriteAuthorization(
        { table: 'desktop_access_tokens', tokenHash },
        user.userId,
        iosAppAttestPolicy(environment)
      );
      return (
        sqlite
          .prepare(`SELECT 1 AS ok WHERE ${authorization.sql}`)
          .all(...(authorization.binds as (string | number)[])).length === 1
      );
    };
    expect(writes(dev)).toBe(true);
    expect(writes({ ...dev, IOS_APP_ATTEST_ENVIRONMENT: undefined })).toBe(
      false
    );
    expect(
      writes({
        ...dev,
        IOS_APP_ATTEST_APP_ID: 'FGHIJ67890.app.esau.openzcad.ios'
      })
    ).toBe(false);
    expect(writes({ ...dev, IOS_APP_ATTEST_APP_ID: undefined })).toBe(false);
    // A token an older Worker issued without a key, never revoked.
    sqlite
      .prepare(
        'UPDATE desktop_access_tokens SET app_attest_key_id = NULL WHERE token_hash = ?'
      )
      .run(tokenHash);
    expect(writes(dev)).toBe(false);
    // The Mac app's tokens are untouched by the iOS policy.
    sqlite
      .prepare(
        `UPDATE desktop_access_tokens SET client_id = 'openzcad-macos'
         WHERE token_hash = ?`
      )
      .run(tokenHash);
    expect(writes({ ...dev, IOS_APP_ATTEST_APP_ID: undefined })).toBe(true);
  });

  it('never approves an iOS attempt with a typed code', async () => {
    const { sqlite, env } = fixture();
    const device = await registered(env);
    const mac = await startDesktopAuthorization(
      request(),
      {
        clientId: 'openzcad-macos',
        state: 'a'.repeat(43),
        codeChallenge: await codeChallenge('b'.repeat(43))
      },
      env
    );
    // The same attempt, as if it belonged to the iOS client with a key.
    sqlite
      .prepare(
        `UPDATE desktop_auth_attempts SET client_id = ?, app_attest_key_id = ?
         WHERE id = ?`
      )
      .run(IOS, device.keyId, mac.attemptId);
    await expect(
      approveDesktopAuthorization(mac, user, env)
    ).rejects.toMatchObject({ code: 'DESKTOP_AUTH_INVALID' });
    const row = sqlite
      .prepare('SELECT user_id FROM desktop_auth_attempts WHERE id = ?')
      .get(mac.attemptId) as { user_id: string | null };
    expect(row.user_id).toBeNull();
  });

  it('migration 0073 revokes pre-App Attest iOS sessions and drops their attempts', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { DatabaseSync: Sqlite } = await import('node:sqlite');
    const dir = new URL('../apps/web/migrations/', import.meta.url);
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const db = new Sqlite(':memory:');
    for (const file of files.filter((name) => name < '0073')) {
      db.exec(readFileSync(new URL(file, dir), 'utf8'));
    }
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run('u1', 'person@example.com', 0);
    for (const [table, hash, client] of [
      ['desktop_access_tokens', 'ios-access', IOS],
      ['desktop_access_tokens', 'mac-access', 'openzcad-macos'],
      ['desktop_refresh_tokens', 'ios-refresh', IOS],
      ['desktop_refresh_tokens', 'mac-refresh', 'openzcad-macos']
    ] as const) {
      db.prepare(
        `INSERT INTO ${table}
           (token_hash, session_id, user_id, client_id, created_at, expires_at)
         VALUES (?, 's', 'u1', ?, 0, 9999999999)`
      ).run(hash, client);
    }
    for (const [id, client] of [
      ['ios-attempt', IOS],
      ['mac-attempt', 'openzcad-macos']
    ] as const) {
      db.prepare(
        `INSERT INTO desktop_auth_attempts
           (id, state_hash, code_challenge, client_id, created_at, expires_at)
         VALUES (?, 'h', 'c', ?, 0, 9999999999)`
      ).run(id, client);
    }
    db.exec(readFileSync(new URL('0073_ios_app_attest.sql', dir), 'utf8'));

    const revoked = (table: string, hash: string) =>
      (
        db
          .prepare(`SELECT revoked_at FROM ${table} WHERE token_hash = ?`)
          .get(hash) as { revoked_at: number | null }
      ).revoked_at;
    expect(revoked('desktop_access_tokens', 'ios-access')).not.toBeNull();
    expect(revoked('desktop_refresh_tokens', 'ios-refresh')).not.toBeNull();
    expect(revoked('desktop_access_tokens', 'mac-access')).toBeNull();
    expect(revoked('desktop_refresh_tokens', 'mac-refresh')).toBeNull();
    expect(
      db
        .prepare('SELECT id FROM desktop_auth_attempts ORDER BY id')
        .all()
        .map((row) => (row as { id: string }).id)
    ).toEqual(['mac-attempt']);
  });
});
