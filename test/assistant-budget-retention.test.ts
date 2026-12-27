import { describe, expect, it } from 'vitest';
import { toUserId } from '@openzcad/shared';
import {
  aiCreditErasureStatements,
  assistantMessageFingerprint,
  assistantMonthlyBudgetMarker,
  assistantSpendCeilingReached,
  creditPeriod,
  pruneCreditRequests,
  readAssistantCredits,
  restoreAssistantBudget,
  retryAwaitsFirstAttempt,
  RETRY_WINDOW_MS
} from '../apps/web/worker/assistantCredits';
import { acquireAssistantPermit } from '../apps/web/worker/assistantRateLimit';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const NOW = Date.UTC(2026, 11, 26, 12);
const NEXT_MONTH = Date.UTC(2027, 0, 1);
const SECRET = 'monthly-budget-test-only';
const AUTHORIZATION = { sql: '1', binds: [] };
const USER = toUserId('user_monthly_budget');
const ALLOWANCE = {
  plan: 'free' as const,
  monthlyCredits: 25,
  costCeilingMicroUsd: 300_000
};

describe('monthly assistant usage across profile erasure', () => {
  it('restores an exhausted allowance before admitting the returning account', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used, cost_microusd) VALUES (?, ?, 25, 300000)'
      )
      .run(marker, creditPeriod(NOW));
    const permit = await acquireAssistantPermit(
      new Request('https://example.com/api/assistant/proposals'),
      USER,
      { ENVIRONMENT: 'beta', DB: db, AI_IDENTITY_PEPPER: SECRET },
      {
        cost: 1,
        leaseMs: 5000,
        now: NOW,
        deploymentFunded: true,
        credits: {
          requestId: 'returning-message',
          cost: 1,
          fingerprint: 'a'.repeat(64)
        }
      }
    );
    expect(permit.allowed).toBe(false);
    if (permit.allowed) throw new Error('An exhausted account was admitted');
    expect(permit.response.status).toBe(429);
    expect(await permit.response.json()).toMatchObject({
      code: 'AI_CREDITS_EXHAUSTED'
    });
    expect(
      raw.prepare('SELECT COUNT(*) AS n FROM ai_credit_requests').get()
    ).toEqual({ n: 0 });
  });

  it('keeps an in-flight retry readable when its first request predates keyed fingerprints', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const message = {
      prompt: 'Add a box',
      digest: {},
      history: [],
      attachments: []
    };
    const old = await assistantMessageFingerprint(message, {
      secret: SECRET,
      legacy: true
    });
    const current = await assistantMessageFingerprint(message, {
      secret: SECRET
    });
    raw
      .prepare(
        `INSERT INTO ai_credit_requests (request_id, user_id, period, credits, created_at, fingerprint)
       VALUES ('before-update', ?, ?, 1, ?, ?)`
      )
      .run(USER, creditPeriod(NOW), NOW - 1000, old);
    expect(
      await retryAwaitsFirstAttempt(db, {
        userId: USER,
        authorization: AUTHORIZATION,
        retryOf: 'before-update',
        fingerprint: current,
        legacyFingerprint: old,
        now: NOW
      })
    ).toBe('pending');
    expect(
      raw.prepare('SELECT fingerprint FROM ai_credit_requests').get()
    ).toEqual({ fingerprint: current });
    expect(
      await retryAwaitsFirstAttempt(db, {
        userId: USER,
        authorization: AUTHORIZATION,
        retryOf: 'before-update',
        fingerprint: current,
        legacyFingerprint: old,
        now: NOW + RETRY_WINDOW_MS
      })
    ).toBeUndefined();
  });
  it.each(['profile', 'all'] as const)(
    'keeps only current-month counters after %s erasure and consumes them once',
    async (scope) => {
      using raw = migratedDatabase();
      const db = sqliteD1(raw);
      raw
        .prepare(
          `INSERT INTO ai_credit_usage
           (user_id, period, credits_used, capped_refunds, cost_microusd, last_request_id, last_refund_id)
         VALUES (?, ?, 25, 3, 300000, 'old-request', 'old-refund')`
        )
        .run(USER, creditPeriod(NOW));
      raw
        .prepare(
          `INSERT INTO ai_credit_requests
           (request_id, user_id, period, credits, created_at, fingerprint)
         VALUES ('old-request', ?, ?, 1, ?, ?)`
        )
        .run(USER, creditPeriod(NOW), NOW, 'a'.repeat(64));
      await db.batch(
        await aiCreditErasureStatements(db, USER, scope, {
          secret: SECRET,
          now: NOW
        })
      );
      const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
      expect(
        raw.prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?').get(USER)
      ).toBeUndefined();
      expect(
        raw.prepare('SELECT COUNT(*) AS n FROM ai_credit_requests').get()
      ).toEqual({ n: 0 });
      expect(
        raw
          .prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?')
          .get(marker)
      ).toEqual({
        user_id: marker,
        period: creditPeriod(NOW),
        credits_used: 25,
        capped_refunds: 3,
        cost_microusd: 300_000,
        last_request_id: scope === 'profile' ? 'budget-profile-cost-v1' : null,
        last_refund_id: null
      });
      await Promise.all([
        restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW),
        restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW)
      ]);
      expect(
        await readAssistantCredits(db, USER, ALLOWANCE, NOW)
      ).toMatchObject({ used: 25, remaining: 0 });
      expect(await assistantSpendCeilingReached(db, USER, ALLOWANCE, NOW)).toBe(
        true
      );
      expect(
        raw
          .prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?')
          .get(marker)
      ).toBeUndefined();
      expect(
        raw
          .prepare(
            'SELECT capped_refunds FROM ai_credit_usage WHERE user_id = ?'
          )
          .get(USER)
      ).toEqual({ capped_refunds: 3 });

      // Neither returning nor erasing again rolls the same cost up twice.
      for (let cycle = 0; cycle < 3; cycle++) {
        await db.batch(
          await aiCreditErasureStatements(db, USER, scope, {
            secret: SECRET,
            now: NOW
          })
        );
        expect(
          raw.prepare("SELECT * FROM ai_credit_usage WHERE user_id = ''").get()
        ).toBeUndefined();
        if (cycle < 2) {
          await restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW);
          expect(
            await readAssistantCredits(db, USER, ALLOWANCE, NOW)
          ).toMatchObject({ used: 25, remaining: 0 });
        }
      }
      await pruneCreditRequests(db, NEXT_MONTH);
      await pruneCreditRequests(db, NEXT_MONTH);
      expect(
        raw
          .prepare(
            "SELECT cost_microusd FROM ai_credit_usage WHERE user_id = ''"
          )
          .get()
      ).toEqual(scope === 'profile' ? { cost_microusd: 300_000 } : undefined);
      expect(
        raw
          .prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?')
          .get(marker)
      ).toBeUndefined();
    }
  );

  it.each(['profile', 'all'] as const)(
    'retains a first charge committed while %s deletion was being prepared',
    async (scope) => {
      using raw = migratedDatabase();
      const db = sqliteD1(raw);
      const statements = await aiCreditErasureStatements(db, USER, scope, {
        secret: SECRET,
        now: NOW
      });
      raw
        .prepare(
          `INSERT INTO ai_credit_usage (user_id, period, credits_used, cost_microusd) VALUES (?, ?, 1, 1234)`
        )
        .run(USER, creditPeriod(NOW));
      await db.batch(statements);
      const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
      expect(
        raw
          .prepare(
            'SELECT credits_used, cost_microusd FROM ai_credit_usage WHERE user_id = ?'
          )
          .get(marker)
      ).toEqual({ credits_used: 1, cost_microusd: 1234 });
      expect(
        raw.prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?').get(USER)
      ).toBeUndefined();
      await restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW);
      expect(
        await readAssistantCredits(db, USER, ALLOWANCE, NOW)
      ).toMatchObject({ used: 1 });
    }
  );

  it('erases an unused non-hosted ledger without a key and fails closed for current usage', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    await db.batch(
      await aiCreditErasureStatements(db, USER, 'profile', { now: NOW })
    );
    await db.batch(
      await aiCreditErasureStatements(db, USER, 'profile', {
        secret: SECRET,
        now: NOW
      })
    );
    expect(
      raw.prepare('SELECT COUNT(*) AS n FROM ai_credit_usage').get()
    ).toEqual({ n: 0 });
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used) VALUES (?, ?, 1)'
      )
      .run(USER, creditPeriod(NOW));
    await expect(
      aiCreditErasureStatements(db, USER, 'profile', { now: NOW })
    ).rejects.toThrow('usage protection is unavailable');
    expect(
      raw
        .prepare('SELECT credits_used FROM ai_credit_usage WHERE user_id = ?')
        .get(USER)
    ).toEqual({ credits_used: 1 });
  });

  it('rolls up and expires the same bounded batch of markers once', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const insert = raw.prepare(`INSERT INTO ai_credit_usage
      (user_id, period, cost_microusd, last_request_id) VALUES (?, ?, 1, 'budget-profile-cost-v1')`);
    for (let i = 0; i < 1001; i++)
      insert.run(`budget-v1:${String(i).padStart(64, '0')}`, creditPeriod(NOW));
    await pruneCreditRequests(db, NEXT_MONTH);
    expect(
      raw
        .prepare("SELECT cost_microusd FROM ai_credit_usage WHERE user_id = ''")
        .get()
    ).toEqual({ cost_microusd: 1000 });
    expect(
      raw
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_credit_usage WHERE user_id LIKE 'budget-v1:%'"
        )
        .get()
    ).toEqual({ n: 1 });
    await pruneCreditRequests(db, NEXT_MONTH);
    await pruneCreditRequests(db, NEXT_MONTH);
    expect(
      raw
        .prepare("SELECT cost_microusd FROM ai_credit_usage WHERE user_id = ''")
        .get()
    ).toEqual({ cost_microusd: 1001 });
  });

  it('keeps different accounts and months independent and expires markers at reset', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
    expect(
      await assistantMonthlyBudgetMarker(
        toUserId('user_other_budget'),
        SECRET,
        NOW
      )
    ).not.toBe(marker);
    expect(
      await assistantMonthlyBudgetMarker(USER, SECRET, NEXT_MONTH)
    ).not.toBe(marker);
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used, cost_microusd) VALUES (?, ?, 25, 300000)'
      )
      .run(marker, creditPeriod(NOW));
    await restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NEXT_MONTH);
    expect(
      await readAssistantCredits(db, USER, ALLOWANCE, NEXT_MONTH)
    ).toMatchObject({ used: 0, remaining: 25 });
    await pruneCreditRequests(db, NEXT_MONTH);
    expect(
      raw.prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?').get(marker)
    ).toBeUndefined();
  });

  it('leaves the marker recoverable when an erasure fence refuses restoration', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used) VALUES (?, ?, 12)'
      )
      .run(marker, creditPeriod(NOW));
    raw
      .prepare(
        `INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at)
       VALUES (?, 'profile', 1, 1)`
      )
      .run(USER);
    await restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW);
    expect(
      raw
        .prepare('SELECT credits_used FROM ai_credit_usage WHERE user_id = ?')
        .get(marker)
    ).toEqual({ credits_used: 12 });
    expect(
      raw.prepare('SELECT * FROM ai_credit_usage WHERE user_id = ?').get(USER)
    ).toBeUndefined();
  });

  it('adds retained counters to work already charged in the returning account', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    const marker = await assistantMonthlyBudgetMarker(USER, SECRET, NOW);
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used) VALUES (?, ?, 10)'
      )
      .run(marker, creditPeriod(NOW));
    raw
      .prepare(
        'INSERT INTO ai_credit_usage (user_id, period, credits_used) VALUES (?, ?, 2)'
      )
      .run(USER, creditPeriod(NOW));
    await restoreAssistantBudget(db, USER, SECRET, AUTHORIZATION, NOW);
    expect(await readAssistantCredits(db, USER, ALLOWANCE, NOW)).toMatchObject({
      used: 12,
      remaining: 13
    });
  });

  it('clears expired request fingerprints without removing live retries or refund rows', async () => {
    using raw = migratedDatabase();
    const db = sqliteD1(raw);
    for (const [id, at] of [
      ['expired', NOW - RETRY_WINDOW_MS - 1],
      ['live', NOW - RETRY_WINDOW_MS]
    ] as const) {
      raw
        .prepare(
          `INSERT INTO ai_credit_requests (request_id, user_id, period, credits, created_at, fingerprint)
         VALUES (?, ?, ?, 1, ?, ?)`
        )
        .run(id, USER, creditPeriod(NOW), at, 'a'.repeat(64));
    }
    await pruneCreditRequests(db, NOW);
    expect(
      raw
        .prepare(
          'SELECT fingerprint FROM ai_credit_requests WHERE request_id = ?'
        )
        .get('expired')
    ).toEqual({ fingerprint: '0'.repeat(64) });
    expect(
      raw
        .prepare(
          'SELECT fingerprint FROM ai_credit_requests WHERE request_id = ?'
        )
        .get('live')
    ).toEqual({ fingerprint: 'a'.repeat(64) });
    expect(
      raw.prepare('SELECT COUNT(*) AS n FROM ai_credit_requests').get()
    ).toEqual({ n: 2 });
  });
});
