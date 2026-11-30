import type { AccountTier, UserId } from '@openzcad/shared';

/**
 * Monthly assistant credits (L19, migration 0070): the server-authoritative
 * ledger behind "N of M credits left".
 *
 * A message costs {@link assistantCreditCost} credits, charged at admission
 * in the same D1 batch as the burst guard, so a refused request never
 * charges and a charged one always holds its row. One retry per message is
 * free: it binds to the charged row once, by the request id the first
 * attempt's response named. A failure the Worker sees on that retry (the
 * provider erred, stalled, timed out or answered with an invalid reply)
 * refunds the message; a reply the browser's exact preflight refused after
 * the retry is refunded when the browser asks, once per message and at most
 * {@link MAX_CLIENT_REFUNDS_PER_MONTH} times a month.
 */

/** Credits for one message: 1, or 3 when drawings are attached. */
export function assistantCreditCost(attachmentCount: number): number {
  return Number.isInteger(attachmentCount) && attachmentCount > 0 ? 3 : 1;
}

/** Refunds a browser may claim per account and month. */
export const MAX_CLIENT_REFUNDS_PER_MONTH = 20;

/** How long a charged message stays open to its free retry. */
export const RETRY_WINDOW_MS = 15 * 60_000;

/** How long after its charge a message may be refunded by the browser. */
export const CLIENT_REFUND_WINDOW_MS = 30 * 60_000;

/** Request rows older than this are pruned; usage rows stay. */
const REQUEST_RETENTION_MS = 62 * 24 * 60 * 60_000;

/** The UTC calendar month `now` falls in, as `YYYY-MM`. */
export function creditPeriod(now: number): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** When the month `now` falls in ends: the 1st of the next, 00:00 UTC. */
export function creditResetAt(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

export interface AssistantCreditAllowance {
  plan: AccountTier;
  monthlyCredits: number;
  /** Premium's spend ceiling in millionths of a dollar; absent for Free. */
  costCeilingMicroUsd?: number;
}

export interface AssistantCreditBalance {
  used: number;
  total: number;
  remaining: number;
  /** ISO time of the next monthly reset. */
  resetsAt: string;
  plan: AccountTier;
}

interface UsageRow {
  credits_used: number;
  cost_microusd: number;
}

function balanceFrom(
  row: UsageRow | null,
  allowance: AssistantCreditAllowance,
  now: number
): AssistantCreditBalance {
  const used = Math.max(0, Number(row?.credits_used ?? 0));
  const overCeiling =
    allowance.costCeilingMicroUsd !== undefined &&
    Number(row?.cost_microusd ?? 0) >= allowance.costCeilingMicroUsd;
  return {
    used,
    total: allowance.monthlyCredits,
    // The spend ceiling stays hidden; past it the month reads as used up.
    remaining: overCeiling ? 0 : Math.max(0, allowance.monthlyCredits - used),
    resetsAt: new Date(creditResetAt(now)).toISOString(),
    plan: allowance.plan
  };
}

/** This month's balance, for the status endpoint and refusals. */
export async function readAssistantCredits(
  db: D1Database,
  userId: UserId,
  allowance: AssistantCreditAllowance,
  now = Date.now()
): Promise<AssistantCreditBalance> {
  const row = await db
    .prepare(
      `SELECT credits_used, cost_microusd FROM ai_credit_usage
       WHERE user_id = ? AND period = ?`
    )
    .bind(userId, creditPeriod(now))
    .first<UsageRow>();
  return balanceFrom(row, allowance, now);
}

export function creditsExhaustedResponse(
  balance: AssistantCreditBalance,
  now = Date.now()
): Response {
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((Date.parse(balance.resetsAt) - now) / 1_000)
  );
  return new Response(
    JSON.stringify({
      error: `You have used this month's assistant credits. They reset on ${balance.resetsAt.slice(0, 10)}.`,
      code: 'AI_CREDITS_EXHAUSTED',
      credits: balance,
      resetsAt: balance.resetsAt,
      retryAfterSeconds
    }),
    {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'retry-after': String(retryAfterSeconds)
      }
    }
  );
}

export function retryNotAllowedResponse(): Response {
  return new Response(
    JSON.stringify({
      error:
        'This message already used its automatic retry. Send it again to try once more.',
      code: 'AI_RETRY_NOT_ALLOWED'
    }),
    { status: 409, headers: { 'content-type': 'application/json' } }
  );
}

/** The burst guard's own condition, for the credit statement to repeat. */
export interface BurstGuard {
  bucket: string;
  requestLimit: number;
  costLimit: number;
}

const BURST_OK = `(SELECT request_count <= ? AND cost_units <= ?
   FROM ai_rate_limits WHERE user_id = ?)`;

/**
 * Statements charging a first attempt, to run in the burst guard's batch
 * right after its upsert. Each repeats the burst condition, so a request the
 * burst guard refuses charges nothing, and the charge applies only while
 * the month has the credits (and, for Premium, spend) left. The request row
 * is written only when the charge applied.
 */
export function creditChargeStatements(
  db: D1Database,
  input: {
    userId: UserId;
    requestId: string;
    credits: number;
    allowance: AssistantCreditAllowance;
    burst: BurstGuard;
    now: number;
  }
): D1PreparedStatement[] {
  const period = creditPeriod(input.now);
  const ceiling = input.allowance.costCeilingMicroUsd ?? null;
  return [
    db
      .prepare(
        `INSERT INTO ai_credit_usage
           (user_id, period, credits_used, last_request_id)
         SELECT ?, ?, ?, ?
         WHERE ? <= ? AND ${BURST_OK}
         ON CONFLICT(user_id, period) DO UPDATE SET
           credits_used = ai_credit_usage.credits_used + excluded.credits_used,
           last_request_id = excluded.last_request_id
         WHERE ai_credit_usage.credits_used + excluded.credits_used <= ?
           AND (? IS NULL OR ai_credit_usage.cost_microusd < ?)
         RETURNING credits_used`
      )
      .bind(
        input.userId,
        period,
        input.credits,
        input.requestId,
        input.credits,
        input.allowance.monthlyCredits,
        input.burst.requestLimit,
        input.burst.costLimit,
        input.burst.bucket,
        input.allowance.monthlyCredits,
        ceiling,
        ceiling
      ),
    db
      .prepare(
        `INSERT INTO ai_credit_requests
           (request_id, user_id, period, credits, created_at)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM ai_credit_usage
           WHERE user_id = ? AND period = ? AND last_request_id = ?
         )`
      )
      .bind(
        input.requestId,
        input.userId,
        period,
        input.credits,
        input.now,
        input.userId,
        period,
        input.requestId
      )
  ];
}

/**
 * The statement binding a retry to the message it retries, to run in the
 * burst guard's batch: once per message, within the retry window, while the
 * message is unrefunded. It returns the charged row's id when it bound.
 */
export function creditRetryStatement(
  db: D1Database,
  input: {
    userId: UserId;
    retryOf: string;
    requestId: string;
    burst: BurstGuard;
    now: number;
  }
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE ai_credit_requests SET retry_request_id = ?
       WHERE request_id = ? AND user_id = ?
         AND retry_request_id IS NULL AND refunded = 0
         AND created_at >= ? AND ${BURST_OK}
       RETURNING request_id, period`
    )
    .bind(
      input.requestId,
      input.retryOf,
      input.userId,
      input.now - RETRY_WINDOW_MS,
      input.burst.requestLimit,
      input.burst.costLimit,
      input.burst.bucket
    );
}

/** Best-effort pruning of request rows past any refund or retry window. */
export async function pruneCreditRequests(
  db: D1Database,
  now: number
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM ai_credit_requests WHERE request_id IN (
         SELECT request_id FROM ai_credit_requests
         WHERE created_at < ? LIMIT 50
       )`
    )
    .bind(now - REQUEST_RETENTION_MS)
    .run();
}

/** What happened to one admitted attempt, as the Worker saw it. */
export type AssistantAttemptOutcome =
  | 'completed'
  | 'invalid'
  | 'rejected'
  | 'incomplete'
  | 'provider_error'
  | 'stalled'
  | 'timeout'
  | 'config_error'
  | 'cancelled';

/** Server-observed failures the provider caused. */
const PROVIDER_FAILURES: ReadonlySet<AssistantAttemptOutcome> = new Set([
  'invalid',
  'provider_error',
  'stalled',
  'timeout'
]);

/**
 * Whether this attempt's outcome refunds its message. A provider failure
 * refunds once the free retry is spent (this attempt was the retry); a
 * failure no retry can fix (the deployment is misconfigured) refunds at
 * once. A completed, refused, cancelled or over-long reply stays charged.
 */
export function refundsMessage(
  outcome: AssistantAttemptOutcome,
  isRetry: boolean
): boolean {
  return (
    outcome === 'config_error' || (isRetry && PROVIDER_FAILURES.has(outcome))
  );
}

/** Statements refunding one message the Worker saw fail. */
function serverRefundStatements(
  db: D1Database,
  userId: UserId,
  chargeRequestId: string
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `UPDATE ai_credit_usage
         SET credits_used = MAX(0, credits_used - (
           SELECT credits FROM ai_credit_requests
           WHERE request_id = ? AND user_id = ? AND refunded = 0
         ))
         WHERE user_id = ? AND period = (
           SELECT period FROM ai_credit_requests
           WHERE request_id = ? AND user_id = ? AND refunded = 0
         )`
      )
      .bind(chargeRequestId, userId, userId, chargeRequestId, userId),
    db
      .prepare(
        `UPDATE ai_credit_requests
         SET refunded = 1, refund_reason = 'server',
             retry_request_id = COALESCE(retry_request_id, 'none')
         WHERE request_id = ? AND user_id = ? AND refunded = 0`
      )
      .bind(chargeRequestId, userId)
  ];
}

/**
 * Records an admitted attempt's outcome against its message: the provider
 * spend it reported, and a refund when {@link refundsMessage} says so. Never
 * throws; a failure here is logged and leaves the charge as it was.
 */
export async function settleAssistantAttempt(
  db: D1Database,
  input: {
    userId: UserId;
    chargeRequestId: string;
    period: string;
    isRetry: boolean;
    outcome: AssistantAttemptOutcome;
    costMicroUsd?: number;
  }
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  const cost =
    input.costMicroUsd !== undefined &&
    Number.isFinite(input.costMicroUsd) &&
    input.costMicroUsd > 0
      ? Math.ceil(input.costMicroUsd)
      : 0;
  if (cost > 0) {
    statements.push(
      db
        .prepare(
          `UPDATE ai_credit_usage SET cost_microusd = cost_microusd + ?
           WHERE user_id = ? AND period = ?`
        )
        .bind(cost, input.userId, input.period),
      db
        .prepare(
          `UPDATE ai_credit_requests SET cost_microusd = cost_microusd + ?
           WHERE request_id = ? AND user_id = ?`
        )
        .bind(cost, input.chargeRequestId, input.userId)
    );
  }
  if (refundsMessage(input.outcome, input.isRetry)) {
    statements.push(
      ...serverRefundStatements(db, input.userId, input.chargeRequestId)
    );
  }
  if (statements.length === 0) return;
  try {
    await db.batch(statements);
  } catch {
    console.error('AI credit settlement failed.', {
      outcome: input.outcome,
      isRetry: input.isRetry
    });
  }
}

export type ClientRefundResult =
  | { refunded: true; balance: AssistantCreditBalance }
  | {
      refunded: false;
      reason: 'not_eligible' | 'limit_reached';
      balance: AssistantCreditBalance;
    };

/**
 * Refunds a message whose reply the browser's exact preflight refused after
 * the free retry. The message must be this account's, charged this month
 * within {@link CLIENT_REFUND_WINDOW_MS}, retried and not yet refunded; the
 * account may claim at most {@link MAX_CLIENT_REFUNDS_PER_MONTH} a month.
 */
export async function refundAssistantCredits(
  db: D1Database,
  userId: UserId,
  requestId: string,
  allowance: AssistantCreditAllowance,
  now = Date.now()
): Promise<ClientRefundResult> {
  const period = creditPeriod(now);
  const eligible = `SELECT 1 FROM ai_credit_requests
    WHERE request_id = ? AND user_id = ? AND period = ? AND refunded = 0
      AND retry_request_id IS NOT NULL AND created_at >= ?`;
  const since = now - CLIENT_REFUND_WINDOW_MS;
  const [, marked] = await db.batch([
    db
      .prepare(
        `UPDATE ai_credit_usage
         SET credits_used = MAX(0, credits_used - (
               SELECT credits FROM ai_credit_requests
               WHERE request_id = ? AND user_id = ?
             )),
             client_refunds = client_refunds + 1,
             last_refund_id = ?
         WHERE user_id = ? AND period = ? AND client_refunds < ?
           AND EXISTS (${eligible})`
      )
      .bind(
        requestId,
        userId,
        requestId,
        userId,
        period,
        MAX_CLIENT_REFUNDS_PER_MONTH,
        requestId,
        userId,
        period,
        since
      ),
    db
      .prepare(
        `UPDATE ai_credit_requests SET refunded = 1, refund_reason = 'client'
         WHERE request_id = ? AND user_id = ? AND refunded = 0
           AND EXISTS (
             SELECT 1 FROM ai_credit_usage
             WHERE user_id = ? AND period = ? AND last_refund_id = ?
           )
         RETURNING request_id`
      )
      .bind(requestId, userId, userId, period, requestId)
  ]);
  const balance = await readAssistantCredits(db, userId, allowance, now);
  if ((marked?.results?.length ?? 0) > 0) return { refunded: true, balance };
  const usage = await db
    .prepare(
      `SELECT client_refunds FROM ai_credit_usage
       WHERE user_id = ? AND period = ?`
    )
    .bind(userId, period)
    .first<{ client_refunds: number }>();
  const stillEligible = await db
    .prepare(eligible)
    .bind(requestId, userId, period, since)
    .first();
  return {
    refunded: false,
    reason:
      stillEligible &&
      Number(usage?.client_refunds ?? 0) >= MAX_CLIENT_REFUNDS_PER_MONTH
        ? 'limit_reached'
        : 'not_eligible',
    balance
  };
}

/** Whether the ledger's tables exist (before migration 0070 they do not). */
export async function isAssistantCreditStorageReady(
  db: D1Database
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS ready FROM sqlite_master
       WHERE type = 'table'
         AND name IN ('ai_credit_usage', 'ai_credit_requests')`
    )
    .first<{ ready: number }>();
  return Number(row?.ready ?? 0) === 2;
}

/**
 * Erasure: deleting the account deletes its ledger. A profile deletion
 * keeps it, as it keeps the account: the month's usage is metering, not
 * profile data, and clearing it would hand out a fresh allowance.
 */
export async function aiCreditErasureStatements(
  db: D1Database,
  userId: UserId,
  scope: string
): Promise<D1PreparedStatement[]> {
  if (scope !== 'all' || !(await isAssistantCreditStorageReady(db))) return [];
  return [
    db.prepare('DELETE FROM ai_credit_requests WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM ai_credit_usage WHERE user_id = ?').bind(userId)
  ];
}
