import type { AccountTier, UserId } from '@openzcad/shared';

/**
 * Monthly assistant credits (L19, migration 0070): the server-authoritative
 * ledger behind "N of M credits left".
 *
 * A message costs {@link assistantCreditCost} credits, charged at admission
 * in the same D1 batch as the burst guard, so a refused request never
 * charges and a charged one always holds its row. One retry per message is
 * free: it binds to the charged row once, by the request id the first
 * attempt's response named, only when it sends the same request (its
 * {@link assistantMessageFingerprint}) and only once the first attempt has
 * settled, so its spend counts before the retry runs. Each attempt's
 * outcome is recorded as the Worker saw it, and whichever attempt settles
 * last decides the refund. A message is refunded when every attempt failed
 * at the provider: without a cap when no reply reached the caller (it
 * erred, stalled, timed out or the Worker withheld an invalid reply), and
 * within the monthly cap when the gate delivered a complete reply the
 * contract refuses. A reply the browser's exact preflight refused after the
 * retry is refunded when the browser asks, once the retry has finished.
 * Both capped kinds share {@link MAX_CLIENT_REFUNDS_PER_MONTH} a month, and
 * every message is refunded at most once.
 */

/**
 * The browser's retry appends what failed (`retryPrompt` there). The
 * appended text never holds a newline, so only the last one matches.
 */
const RETRY_FEEDBACK_SUFFIX =
  /\n\nThe previous reply failed: ([^\n]*)\nRegenerate the complete reply\.$/;

/**
 * Longest retry feedback the Worker passes on. It is the caller's own text,
 * so it is bounded, read only on a retry the browser marks as having
 * appended it, and quoted to the provider as untrusted error text
 * (`cadRequestText` in `assistant.ts`).
 */
export const MAX_RETRY_FEEDBACK_LENGTH = 800;

/** The user's words of a prompt, without the failure text a retry appends. */
export function retryBasePrompt(prompt: string): string {
  return prompt.replace(RETRY_FEEDBACK_SUFFIX, '').trim();
}

/**
 * The failure text a retry appended to its prompt, bounded to
 * {@link MAX_RETRY_FEEDBACK_LENGTH}; undefined when it appended none.
 */
export function retryFeedbackFrom(prompt: string): string | undefined {
  const text = RETRY_FEEDBACK_SUFFIX.exec(prompt)?.[1]?.trim();
  if (!text) return undefined;
  return text.length > MAX_RETRY_FEEDBACK_LENGTH
    ? `${text.slice(0, MAX_RETRY_FEEDBACK_LENGTH - 1)}…`
    : text;
}

/** JSON with object keys sorted, so equal values hash alike. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
      )
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * What a message sends, as a SHA-256 hex digest computed by the Worker: the
 * prompt without a retry's appended failure text, the project digest, the
 * history, the attachments and the operation kinds the client parses (which
 * change the instructions the provider is sent). A retry binds only to a
 * message with the same fingerprint, so a different prompt, project,
 * attachment or operation set is a new message, charged as one. The
 * retry's own feedback is the one input outside it; it is bounded instead
 * ({@link retryFeedbackFrom}). Only a retry the browser marks as having
 * appended it (`retry`, from `retryFeedback=appended`) has failure text read
 * off its prompt: every other prompt is hashed as the user wrote it, even
 * one that ends like a retry's, so a retry that resends it unchanged, or
 * with feedback appended, still matches it.
 */
export async function assistantMessageFingerprint(
  request: {
    prompt: string;
    digest: unknown;
    history: unknown;
    attachments: unknown;
    operations?: unknown;
  },
  options: { retry?: boolean } = {}
): Promise<string> {
  const bytes = new TextEncoder().encode(
    canonicalJson({
      prompt: options.retry ? retryBasePrompt(request.prompt) : request.prompt,
      digest: request.digest,
      history: request.history,
      attachments: request.attachments,
      operations: request.operations
    })
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/** Credits for one message: 1, or 3 when drawings are attached. */
export function assistantCreditCost(attachmentCount: number): number {
  return Number.isInteger(attachmentCount) && attachmentCount > 0 ? 3 : 1;
}

/**
 * Refunds of delivered replies per account and month: a browser's claims
 * and the Worker's own refunds of delivered invalid replies share it.
 */
export const MAX_CLIENT_REFUNDS_PER_MONTH = 20;

/** How long a charged message stays open to its free retry. */
export const RETRY_WINDOW_MS = 15 * 60_000;

/**
 * How many times a message's retry may be told its first attempt is still
 * finishing. The browser asks a few times, a moment apart; past this, the
 * asking gets the burst guard's refusal instead.
 */
export const MAX_RETRY_PENDING_POLLS = 10;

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
  /**
   * The plan's spend ceiling in millionths of a dollar; absent where the
   * plan has none (Free on a self-hosted zero-price model).
   */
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

/** Whether the plan's hidden spend ceiling is reached this month. */
export async function assistantSpendCeilingReached(
  db: D1Database,
  userId: UserId,
  allowance: AssistantCreditAllowance,
  now = Date.now()
): Promise<boolean> {
  if (allowance.costCeilingMicroUsd === undefined) return false;
  const row = await db
    .prepare(
      `SELECT cost_microusd FROM ai_credit_usage
       WHERE user_id = ? AND period = ?`
    )
    .bind(userId, creditPeriod(now))
    .first<{ cost_microusd: number }>();
  return Number(row?.cost_microusd ?? 0) >= allowance.costCeilingMicroUsd;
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

/**
 * A retry sent before the attempt it retries has settled: retryable, a
 * moment later, so the first attempt's spend counts before the retry runs.
 */
export function retryPendingResponse(): Response {
  return new Response(
    JSON.stringify({
      error: 'The first attempt is still finishing. Retry in a moment.',
      code: 'AI_RETRY_PENDING',
      retryAfterSeconds: 1
    }),
    {
      status: 409,
      headers: { 'content-type': 'application/json', 'retry-after': '1' }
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
 * the month has the credits (and, where the plan has a ceiling, spend) left. The request row
 * is written only when the charge applied.
 */
export function creditChargeStatements(
  db: D1Database,
  input: {
    userId: UserId;
    requestId: string;
    credits: number;
    /** {@link assistantMessageFingerprint} of what the request sends. */
    fingerprint: string;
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
           (request_id, user_id, period, credits, created_at, fingerprint)
         SELECT ?, ?, ?, ?, ?, ?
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
        input.fingerprint,
        input.userId,
        period,
        input.requestId
      )
  ];
}

/**
 * The statement binding a retry to the message it retries, to run in the
 * burst guard's batch: once per message, for the same request (its
 * fingerprint), within the retry window, once the first attempt has
 * settled, while the message is unrefunded and, under a spend ceiling,
 * while the spend of the month the retry is sent in is under it. It
 * returns the charged row's id and period (the month the credits stay
 * with) when it bound.
 */
export function creditRetryStatement(
  db: D1Database,
  input: {
    userId: UserId;
    retryOf: string;
    requestId: string;
    fingerprint: string;
    allowance: AssistantCreditAllowance;
    burst: BurstGuard;
    now: number;
  }
): D1PreparedStatement {
  const ceiling = input.allowance.costCeilingMicroUsd ?? null;
  return db
    .prepare(
      `UPDATE ai_credit_requests SET retry_request_id = ?
       WHERE request_id = ? AND user_id = ? AND fingerprint = ?
         AND retry_request_id IS NULL AND refunded = 0
         AND first_outcome IS NOT NULL
         AND created_at >= ? AND ${BURST_OK}
         AND (? IS NULL OR COALESCE((
           SELECT cost_microusd FROM ai_credit_usage
           WHERE user_id = ? AND period = ?
         ), 0) < ?)
       RETURNING request_id, period`
    )
    .bind(
      input.requestId,
      input.retryOf,
      input.userId,
      input.fingerprint,
      input.now - RETRY_WINDOW_MS,
      input.burst.requestLimit,
      input.burst.costLimit,
      input.burst.bucket,
      ceiling,
      input.userId,
      creditPeriod(input.now),
      ceiling
    );
}

/**
 * Whether a retry would bind but for its first attempt still running: the
 * same account's message, the same request, in the window, unrefunded,
 * with its retry unspent and no first outcome recorded yet. Each such
 * answer is counted on the message: `pending` within
 * {@link MAX_RETRY_PENDING_POLLS}, `limited` past it, so the asking is
 * metered without spending the burst guard on the browser's few polls.
 */
export async function retryAwaitsFirstAttempt(
  db: D1Database,
  input: {
    userId: UserId;
    retryOf: string;
    fingerprint: string;
    now: number;
  }
): Promise<'pending' | 'limited' | undefined> {
  const row = await db
    .prepare(
      `UPDATE ai_credit_requests
       SET pending_polls = MIN(pending_polls + 1, ?)
       WHERE request_id = ? AND user_id = ? AND fingerprint = ?
         AND retry_request_id IS NULL AND refunded = 0
         AND first_outcome IS NULL AND created_at >= ?
       RETURNING pending_polls`
    )
    .bind(
      MAX_RETRY_PENDING_POLLS + 1,
      input.retryOf,
      input.userId,
      input.fingerprint,
      input.now - RETRY_WINDOW_MS
    )
    .first<{ pending_polls: number }>();
  if (!row) return undefined;
  return Number(row.pending_polls) > MAX_RETRY_PENDING_POLLS
    ? 'limited'
    : 'pending';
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
  /** Failed the contract and was withheld: nothing reached the caller. */
  | 'invalid'
  /** Delivered in full, then failed the contract the browser parses. */
  | 'delivered_invalid'
  | 'rejected'
  | 'incomplete'
  | 'provider_error'
  | 'stalled'
  | 'timeout'
  | 'config_error'
  | 'cancelled';

/** Provider failures that delivered no reply: refunded without a cap. */
const UNDELIVERED_FAILURES: readonly AssistantAttemptOutcome[] = [
  'invalid',
  'provider_error',
  'stalled',
  'timeout'
];

/**
 * Provider failures whose reply the caller received: refunded only within
 * the monthly cap, like a browser's claim, since the caller has the text.
 */
const DELIVERED_FAILURES: readonly AssistantAttemptOutcome[] = [
  'delivered_invalid'
];

const sqlList = (outcomes: readonly string[]) =>
  outcomes.map((outcome) => `'${outcome}'`).join(', ');
const UNDELIVERED = sqlList(UNDELIVERED_FAILURES);
const ANY_FAILURE = sqlList([...UNDELIVERED_FAILURES, ...DELIVERED_FAILURES]);
const DELIVERED = sqlList(DELIVERED_FAILURES);

/**
 * The request row's refund condition without a cap, over both recorded
 * outcomes, so it holds whichever attempt settled last: the deployment was
 * misconfigured (nothing reached the provider), or both attempts failed at
 * the provider and neither delivered a reply. A retry's misconfiguration
 * counts as its failure.
 */
const UNCAPPED_REFUND = `(first_outcome = 'config_error'
  OR (first_outcome IN (${UNDELIVERED})
    AND retry_outcome IN (${UNDELIVERED}, 'config_error')))`;

/** Both attempts failed at the provider and one delivered its reply. */
const CAPPED_REFUND = `(first_outcome IN (${ANY_FAILURE})
  AND retry_outcome IN (${ANY_FAILURE}, 'config_error')
  AND (first_outcome IN (${DELIVERED}) OR retry_outcome IN (${DELIVERED})))`;

/**
 * Statements refunding one message once both of its outcomes say so. They
 * run after the outcome is recorded, in every settlement, so the refund
 * does not depend on which attempt settles first. An uncapped refund also
 * closes the retry of a misconfigured first attempt. A capped one counts
 * toward the month's {@link MAX_CLIENT_REFUNDS_PER_MONTH}, in the month the
 * message was charged, and applies only while that month has one left
 * (`last_refund_id` lets the marking statement see that it applied).
 */
function serverRefundStatements(
  db: D1Database,
  userId: UserId,
  chargeRequestId: string
): D1PreparedStatement[] {
  const row = (condition: string) =>
    `request_id = ? AND user_id = ? AND refunded = 0 AND ${condition}`;
  return [
    db
      .prepare(
        `UPDATE ai_credit_usage
         SET credits_used = MAX(0, credits_used - (
           SELECT credits FROM ai_credit_requests WHERE ${row(UNCAPPED_REFUND)}
         ))
         WHERE user_id = ? AND period = (
           SELECT period FROM ai_credit_requests WHERE ${row(UNCAPPED_REFUND)}
         )`
      )
      .bind(chargeRequestId, userId, userId, chargeRequestId, userId),
    db
      .prepare(
        `UPDATE ai_credit_requests
         SET refunded = 1, refund_reason = 'server',
             retry_request_id = COALESCE(retry_request_id, 'none')
         WHERE ${row(UNCAPPED_REFUND)}`
      )
      .bind(chargeRequestId, userId),
    db
      .prepare(
        `UPDATE ai_credit_usage
         SET credits_used = MAX(0, credits_used - (
               SELECT credits FROM ai_credit_requests
               WHERE ${row(CAPPED_REFUND)}
             )),
             capped_refunds = capped_refunds + 1,
             last_refund_id = ?
         WHERE user_id = ? AND capped_refunds < ? AND period = (
           SELECT period FROM ai_credit_requests WHERE ${row(CAPPED_REFUND)}
         )`
      )
      .bind(
        chargeRequestId,
        userId,
        chargeRequestId,
        userId,
        MAX_CLIENT_REFUNDS_PER_MONTH,
        chargeRequestId,
        userId
      ),
    db
      .prepare(
        `UPDATE ai_credit_requests
         SET refunded = 1, refund_reason = 'capped'
         WHERE ${row(CAPPED_REFUND)}
           AND EXISTS (
             SELECT 1 FROM ai_credit_usage
             WHERE ai_credit_usage.user_id = ai_credit_requests.user_id
               AND ai_credit_usage.period = ai_credit_requests.period
               AND ai_credit_usage.last_refund_id = ai_credit_requests.request_id
           )`
      )
      .bind(chargeRequestId, userId)
  ];
}

/**
 * Records an admitted attempt's outcome against its message: the outcome
 * itself (first attempt or retry, once each), the provider spend it
 * reported, counted in the month the attempt was sent (`spendPeriod`, which
 * for a retry across a month's end is not the month its credits stay
 * with), and the refund {@link messageRefund} decides once both outcomes are
 * in. Writes nothing once the message's row is gone (account deletion
 * removed it while the attempt ran). Never throws; a failure here is logged
 * and leaves the charge as it was.
 */
export async function settleAssistantAttempt(
  db: D1Database,
  input: {
    userId: UserId;
    chargeRequestId: string;
    /** The month this attempt was sent in, for its spend. */
    spendPeriod: string;
    isRetry: boolean;
    outcome: AssistantAttemptOutcome;
    costMicroUsd?: number;
  }
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        input.isRetry
          ? `UPDATE ai_credit_requests
             SET retry_outcome = COALESCE(retry_outcome, ?)
             WHERE request_id = ? AND user_id = ?`
          : `UPDATE ai_credit_requests
             SET first_outcome = COALESCE(first_outcome, ?)
             WHERE request_id = ? AND user_id = ?`
      )
      .bind(input.outcome, input.chargeRequestId, input.userId)
  ];
  const cost =
    input.costMicroUsd !== undefined &&
    Number.isFinite(input.costMicroUsd) &&
    input.costMicroUsd > 0
      ? Math.ceil(input.costMicroUsd)
      : 0;
  if (cost > 0) {
    statements.push(
      // The month may have no row yet: a retry is the first thing a new
      // month sees when it was sent just after midnight. Only while the
      // message's row exists: account deletion removes it, with the fence
      // that would otherwise refuse this write, so a settlement that
      // arrives after the erasure finished writes nothing.
      db
        .prepare(
          `INSERT INTO ai_credit_usage (user_id, period, cost_microusd)
           SELECT ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM ai_credit_requests
             WHERE request_id = ? AND user_id = ?
           )
           ON CONFLICT(user_id, period) DO UPDATE SET
             cost_microusd = ai_credit_usage.cost_microusd
               + excluded.cost_microusd`
        )
        .bind(
          input.userId,
          input.spendPeriod,
          cost,
          input.chargeRequestId,
          input.userId
        ),
      db
        .prepare(
          `UPDATE ai_credit_requests SET cost_microusd = cost_microusd + ?
           WHERE request_id = ? AND user_id = ?`
        )
        .bind(cost, input.chargeRequestId, input.userId)
    );
  }
  statements.push(
    ...serverRefundStatements(db, input.userId, input.chargeRequestId)
  );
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
 * within {@link CLIENT_REFUND_WINDOW_MS}, not yet refunded, and its retry
 * must have finished with a delivered reply (the only kind a browser's
 * check can refuse); the account may have at most
 * {@link MAX_CLIENT_REFUNDS_PER_MONTH} such refunds a month, the Worker's
 * own refunds of delivered invalid replies included.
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
      AND retry_request_id IS NOT NULL AND retry_outcome = 'completed'
      AND created_at >= ?`;
  const since = now - CLIENT_REFUND_WINDOW_MS;
  const [, marked] = await db.batch([
    db
      .prepare(
        `UPDATE ai_credit_usage
         SET credits_used = MAX(0, credits_used - (
               SELECT credits FROM ai_credit_requests
               WHERE request_id = ? AND user_id = ?
             )),
             capped_refunds = capped_refunds + 1,
             last_refund_id = ?
         WHERE user_id = ? AND period = ? AND capped_refunds < ?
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
      `SELECT capped_refunds FROM ai_credit_usage
       WHERE user_id = ? AND period = ?`
    )
    .bind(userId, period)
    .first<{ capped_refunds: number }>();
  const stillEligible = await db
    .prepare(eligible)
    .bind(requestId, userId, period, since)
    .first();
  return {
    refunded: false,
    reason:
      stillEligible &&
      Number(usage?.capped_refunds ?? 0) >= MAX_CLIENT_REFUNDS_PER_MONTH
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

/**
 * The Worker's own stream event naming the attempt: its request id and, when
 * credits were charged, how (`charged` for a new message, `retry` for its
 * free retry). In the Worker's `openzcad.` namespace, which the stream gate
 * never lets a provider event use.
 */
export const ASSISTANT_ATTEMPT_EVENT_TYPE = 'openzcad.attempt';

const encoder = new TextEncoder();

/**
 * The attempt's request id and charge, carried in the response body as well
 * as in headers: the macOS bridge and the iPad proxy forward a response's
 * status, content type and body only, and without them a native retry would
 * be charged as a new message and its refund never asked for. A stream
 * starts with an {@link ASSISTANT_ATTEMPT_EVENT_TYPE} event; a JSON error
 * gains `requestId` and `charge`. Anything else is returned as it is.
 */
export async function withAttemptMetadata(
  response: Response,
  requestId: string,
  charge: 'charged' | 'retry' | undefined
): Promise<Response> {
  const type = response.headers.get('content-type') ?? '';
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  const init = {
    status: response.status,
    statusText: response.statusText,
    headers
  };
  if (response.ok && response.body && type.startsWith('text/event-stream')) {
    const head = encoder.encode(
      `data: ${JSON.stringify({
        type: ASSISTANT_ATTEMPT_EVENT_TYPE,
        requestId,
        ...(charge ? { charge } : {})
      })}\n\n`
    );
    const reader = response.body.getReader();
    let sentHead = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!sentHead) {
          sentHead = true;
          controller.enqueue(head);
          return;
        }
        const result = await reader.read();
        if (result.done) controller.close();
        else controller.enqueue(result.value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      }
    });
    return new Response(body, init);
  }
  if (!response.ok && type.startsWith('application/json')) {
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return new Response(text, init);
    }
    return new Response(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? JSON.stringify({
            ...parsed,
            requestId,
            ...(charge ? { charge } : {})
          })
        : text,
      init
    );
  }
  return response;
}
