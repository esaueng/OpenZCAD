import { afterEach, expect, it, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { toUserId } from '@openzcad/shared';
import {
  ACCOUNT_EXPORT_MAX_MS,
  exportAccountData
} from '../apps/web/worker/accountExport';
import { d1Database, migratedDatabase } from './d1-sqlite';
import { sqliteD1 } from './support/sqlite-d1';
import worker from '../apps/web/worker/index';

let db: DatabaseSync | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

it('exports only the authenticated account records and excludes credential material', async () => {
  db = migratedDatabase();
  for (const user of ['owner', 'other']) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(user, `${user}@example.com`, '2026-10-28');
    db.prepare(
      'INSERT INTO user_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)'
    ).run(user, JSON.stringify({ owner: user }), '2026-10-28');
    db.prepare(
      'INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, 1, 9)'
    ).run(`secret-${user}`, user);
    db.prepare(
      'INSERT INTO user_ai_credentials (user_id, ciphertext, iv, token_hint, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(user, `ciphertext-${user}`, `iv-${user}`, 'last4', '2026-10-28');
  }
  const resultResponse = await exportAccountData(
    {
      userId: toUserId('owner'),
      email: 'owner@example.com',
      displayName: 'Owner',
      mode: 'email-code'
    },
    { DB: d1Database(db) }
  );
  const result = (await resultResponse.json()) as {
    records: Record<string, unknown[]>;
  };
  const text = JSON.stringify(result);
  expect(text).toContain('owner@example.com');
  expect(text).toContain('last4');
  expect(text).not.toContain('other@example.com');
  expect(text).not.toContain('secret-');
  expect(text).not.toContain('ciphertext-');
  expect(text).not.toContain('iv-');
  expect(result.records.user_settings).toHaveLength(1);
});

it('requires authentication, rejects cross-origin reads and prevents caching exports', async () => {
  const route = 'https://example.com/api/account/export';
  db = migratedDatabase();
  const unauthorized = await worker.fetch(new Request(route), {
    ENVIRONMENT: 'beta',
    AUTH_MODE: 'email-code',
    DB: d1Database(db)
  });
  expect(unauthorized.status).toBe(401);
  const env = {
    ENVIRONMENT: 'development' as const,
    AUTH_MODE: 'development' as const
  };
  const crossOrigin = await worker.fetch(
    new Request(route, { headers: { origin: 'https://unrelated.example' } }),
    env
  );
  expect(crossOrigin.status).toBe(403);
  const response = await worker.fetch(new Request(route), env);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('vary')).toContain('Authorization');
  expect(await response.json()).toMatchObject({
    profile: { userId: 'user_beta_dev' }
  });
});

it('includes readable editor/viewer measurements while respecting Trash, removed members and disabled sharing', async () => {
  db = migratedDatabase();
  for (const user of ['reader', 'owner', 'disabled']) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(user, `${user}@example.com`, '2026-10-28');
  }
  db.prepare(
    'INSERT INTO user_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)'
  ).run('disabled', '{"collaboration":{"enabled":false}}', '2026-10-28');
  const cases = [
    ['owned_trash', 'reader', 'deleted', null],
    ['shared_viewer', 'owner', 'active', 'viewer'],
    ['shared_editor', 'owner', 'archived', 'editor'],
    ['shared_trash', 'owner', 'deleted', 'viewer'],
    ['sharing_disabled', 'disabled', 'active', 'editor'],
    ['removed', 'owner', 'active', null]
  ] as const;
  for (const [id, owner, status, role] of cases) {
    db.prepare(
      'INSERT INTO projects (id, user_id, name, document_json, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, owner, id, '{}', '2026-10-28', status);
    db.prepare(
      'INSERT INTO project_measurements (project_id, record_version, revision, payload_json, updated_at) VALUES (?, 1, 1, ?, ?)'
    ).run(id, '{}', '2026-10-28');
    if (role)
      db.prepare(
        'INSERT INTO project_members (project_id, user_id, role, added_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)'
      ).run(id, 'reader', role, owner);
  }
  const session = {
    userId: toUserId('reader'),
    displayName: 'Reader',
    mode: 'development' as const
  };
  const env = { DB: d1Database(db), PROJECT_SHARING_ENABLED: 'true' };
  const exported = (await (await exportAccountData(session, env)).json()) as {
    records: Record<string, unknown[]>;
  };
  const records = exported.records as Record<string, { project_id: string }[]>;
  expect(
    records.project_measurements?.map((row) => row.project_id).sort()
  ).toEqual(['owned_trash', 'shared_editor', 'shared_viewer']);
  const offlineResponse = await exportAccountData(session, {
    ...env,
    PROJECT_SHARING_ENABLED: 'false'
  });
  const offline = (await offlineResponse.json()) as {
    records: Record<string, unknown[]>;
  };
  expect(
    (offline.records as typeof records).project_measurements?.map(
      (row) => row.project_id
    )
  ).toEqual(['owned_trash']);
});

it('streams an export above the former byte and row limits with bounded pages', async () => {
  db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    'user_beta_dev',
    'owner@example.com',
    '2026-10-28'
  );
  const insertProject = db.prepare(
    'INSERT INTO projects (id, user_id, name, document_json, updated_at) VALUES (?, ?, ?, ?, ?)'
  );
  const insertMeasurements = db.prepare(
    'INSERT INTO project_measurements (project_id, record_version, revision, payload_json, updated_at) VALUES (?, 1, 1, ?, ?)'
  );
  const payload = JSON.stringify('m'.repeat(512 * 1024 - 2));
  for (let index = 0; index < 16; index++) {
    const id = `proj_${index}`;
    insertProject.run(id, 'user_beta_dev', 'Project', '{}', '2026-10-28');
    insertMeasurements.run(id, payload, '2026-10-28');
  }
  db.exec(`
    WITH RECURSIVE sessions(n) AS (
      VALUES (1) UNION ALL SELECT n + 1 FROM sessions WHERE n < 4100
    )
    INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
    SELECT 'session-' || n, 'user_beta_dev', n, n + 1 FROM sessions
  `);
  const pageSizes: number[] = [];
  const env = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: sqliteD1(db, {
      onResult(sql, bytes) {
        if (sql.includes('export_key')) pageSizes.push(bytes);
      }
    })
  } as const;
  const request = () => new Request('https://example.com/api/account/export');
  const response = await worker.fetch(request(), env);
  expect(response.status).toBe(200);
  expect(pageSizes).toEqual([]);
  expect((await worker.fetch(request(), env)).status).toBe(429);
  const exported = (await response.json()) as {
    records: Record<string, unknown[]>;
  };
  expect(exported.records.auth_sessions).toHaveLength(4100);
  expect(exported.records.project_measurements).toHaveLength(16);
  expect(pageSizes.length).toBeGreaterThan(64);
  expect(Math.max(...pageSizes)).toBeLessThan(3 * 1024 * 1024);

  const another = await worker.fetch(request(), env);
  expect(another.status).toBe(200);
  await another.body?.cancel();
  const afterCancel = await worker.fetch(request(), env);
  expect(afterCancel.status).toBe(200);
  await afterCancel.body?.cancel();
});

it('expires a stalled export and frees its isolate slot', async () => {
  db = migratedDatabase();
  const env = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: d1Database(db)
  } as const;
  const request = (userId: string) =>
    worker.fetch(
      new Request('https://example.com/api/account/export', {
        headers: { 'x-openzcad-development-user': userId }
      }),
      env
    );

  vi.useFakeTimers();
  const responses: Response[] = [];
  try {
    const stalled = await request('user_stalled');
    const progressing = await request('user_progressing');
    responses.push(stalled, progressing);
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect((await request('user_waiting')).status).toBe(429);

    await vi.advanceTimersByTimeAsync(59_999);
    const reader = progressing.body!.getReader();
    try {
      expect((await reader.read()).done).toBe(false);
    } finally {
      reader.releaseLock();
    }
    expect((await request('user_waiting')).status).toBe(429);

    await vi.advanceTimersByTimeAsync(1);
    await expect(stalled.text()).rejects.toThrow(/timed out/);
    const admitted = await request('user_waiting');
    responses.push(admitted);
    expect(admitted.status).toBe(200);
    expect((await request('user_progressing')).status).toBe(429);
  } finally {
    for (const response of responses) {
      await response.body?.cancel().catch(() => undefined);
    }
    vi.useRealTimers();
  }
});

/** An account whose export takes more chunks than its lifetime has reads. */
function longExport(userId: string) {
  db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    userId,
    'owner@example.com',
    '2026-10-28'
  );
  db.prepare(
    `WITH RECURSIVE sessions(n) AS (
       VALUES (1) UNION ALL SELECT n + 1 FROM sessions WHERE n < 200
     )
     INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
     SELECT 'session-' || n, ?, n, n + 1 FROM sessions`
  ).run(userId);
  return {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: d1Database(db)
  } as const;
}

const exportFor = (
  env: ReturnType<typeof longExport>,
  userId: string
): Promise<Response> =>
  worker.fetch(
    new Request('https://example.com/api/account/export', {
      headers: { 'x-openzcad-development-user': userId }
    }),
    env
  );

it('ends an export read just inside the idle deadline once its lifetime is over', async () => {
  const env = longExport('user_slow');
  vi.useFakeTimers();
  const responses: Response[] = [];
  try {
    const slow = await exportFor(env, 'user_slow');
    responses.push(slow);
    expect(slow.status).toBe(200);
    const reader = slow.body!.getReader();
    // Every read is within the idle deadline, so only the total can end it.
    const step = 50_000;
    let elapsed = 0;
    for (; elapsed + step < ACCOUNT_EXPORT_MAX_MS; elapsed += step) {
      expect((await reader.read()).done).toBe(false);
      await vi.advanceTimersByTimeAsync(step);
    }
    expect((await reader.read()).done).toBe(false);
    // The account still holds its slot until the last moment.
    await vi.advanceTimersByTimeAsync(ACCOUNT_EXPORT_MAX_MS - elapsed - 1);
    expect((await exportFor(env, 'user_slow')).status).toBe(429);

    await vi.advanceTimersByTimeAsync(1);
    await expect(
      (async () => {
        while (!(await reader.read()).done);
      })()
    ).rejects.toThrow(/timed out before it ended/);
    reader.releaseLock();
    const again = await exportFor(env, 'user_slow');
    responses.push(again);
    expect(again.status).toBe(200);
    // The ended export's timers do not reach the one that took its slot.
    await vi.advanceTimersByTimeAsync(59_999);
    expect((await exportFor(env, 'user_slow')).status).toBe(429);
  } finally {
    for (const response of responses)
      await response.body?.cancel().catch(() => undefined);
    vi.useRealTimers();
  }
});

it.each(['read to its end', 'cancelled'] as const)(
  'leaves no deadline running for an export that was %s',
  async (ending) => {
    const env = longExport('user_done');
    vi.useFakeTimers();
    try {
      const response = await exportFor(env, 'user_done');
      expect(vi.getTimerCount()).toBe(2);
      if (ending === 'cancelled') await response.body!.cancel();
      else
        expect(
          ((await response.json()) as { records: Record<string, unknown[]> })
            .records.auth_sessions
        ).toHaveLength(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  }
);

/** An account's export whose first read of the schema waits for `release`. */
function pausedSetup(userId: string) {
  const env = longExport(userId);
  const statements: string[] = [];
  const paused: { release: () => void; fail: (error: Error) => void }[] = [];
  const database = sqliteD1(db!, {
    onStatement: (sql) => void statements.push(sql)
  });
  const prepare = database.prepare.bind(database);
  let pausing = true;
  database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!pausing || !/^SELECT name FROM sqlite_master/.test(sql))
      return statement;
    const all = statement.all.bind(statement);
    statement.all = async () => {
      await new Promise<void>((release, fail) =>
        paused.push({ release, fail })
      );
      return all();
    };
    return statement;
  };
  return {
    env: { ...env, DB: database },
    statements,
    paused,
    resumeReads: () => void (pausing = false)
  };
}

it('refuses an export whose setup outlasts its lifetime, frees its slot and opens no stream later', async () => {
  const { env, statements, paused, resumeReads } = pausedSetup('user_paused');
  vi.useFakeTimers();
  const responses: Response[] = [];
  try {
    const pending = exportFor(env, 'user_paused');
    await vi.advanceTimersByTimeAsync(ACCOUNT_EXPORT_MAX_MS - 1);
    expect(paused).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    expect((await exportFor(env, 'user_paused')).status).toBe(429);

    await vi.advanceTimersByTimeAsync(1);
    const refused = await pending;
    expect(refused.status).toBe(503);
    expect(vi.getTimerCount()).toBe(0);

    // The slot is free, and the late read does not touch who has it now.
    resumeReads();
    const again = await exportFor(env, 'user_paused');
    responses.push(again);
    expect(again.status).toBe(200);
    expect(vi.getTimerCount()).toBe(2);
    const started = statements.length;
    paused[0]!.release();
    await vi.advanceTimersByTimeAsync(0);
    // Only the read that was already under way: nothing follows it.
    expect(statements.slice(started)).toEqual([
      expect.stringMatching(/^SELECT name FROM sqlite_master/)
    ]);
    expect(vi.getTimerCount()).toBe(2);
    expect((await exportFor(env, 'user_paused')).status).toBe(429);
  } finally {
    for (const response of responses) await response.body?.cancel();
    vi.useRealTimers();
  }
});

it('counts a slow setup toward the lifetime of the stream it opens', async () => {
  const { env, paused } = pausedSetup('user_slow_setup');
  vi.useFakeTimers();
  try {
    const pending = exportFor(env, 'user_slow_setup');
    await vi.advanceTimersByTimeAsync(ACCOUNT_EXPORT_MAX_MS - 1_000);
    paused[0]!.release();
    const response = await pending;
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(reader.read()).rejects.toThrow(/timed out before it ended/);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('frees the slot and its deadline when the setup fails', async () => {
  const { env, paused, resumeReads } = pausedSetup('user_failed');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers();
  try {
    const pending = exportFor(env, 'user_failed');
    await vi.advanceTimersByTimeAsync(0);
    paused[0]!.fail(new Error('D1 is unavailable.'));
    expect((await pending).status).toBe(500);
    expect(vi.getTimerCount()).toBe(0);
    resumeReads();
    const again = await exportFor(env, 'user_failed');
    expect(again.status).toBe(200);
    await again.body?.cancel();
  } finally {
    vi.useRealTimers();
    log.mockRestore();
  }
});
