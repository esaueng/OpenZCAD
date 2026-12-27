import type { AccountTier, UserId } from '@openzcad/shared';

export interface CreditWriteAuthorization {
  readonly sql: string;
  readonly binds: readonly unknown[];
}

/**
 * Monthly assistant credits (L19, migration 0070): the server-authoritative
 * ledger behind "N of M credits left".
 *
 * A message costs {@link assistantCreditCost} credits, charged at admission
 * in the same D1 batch as the burst guard, so a refused request never
 * charges and a charged one always holds its row. One retry per message is
 * free: it binds to the charged row once, by the request id the first
 * attempt's response named, only when it sends the same request (its
 * {@link assistantMessageFingerprint}) and only when the first attempt has
 * a server-recorded eligible failure, so its spend counts before the retry runs. Each attempt's
 * outcome is recorded as the Worker saw it, and whichever attempt settles
 * last decides the refund. A message is refunded when every attempt failed
 * at the provider: without a cap when no reply reached the caller (it
 * erred, stalled, timed out or the Worker withheld an invalid reply), and
 * within the monthly cap when the gate delivered a complete reply the
 * contract refuses. Every message is refunded at most once.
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
 * What a message sends, as a keyed SHA-256 fingerprint computed by the Worker: the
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
  options: {
    secret: string;
    retry?: boolean;
    /** Read compatibility for a request charged before keyed fingerprints shipped. */
    legacy?: boolean;
  }
): Promise<string> {
  const key = await assistantMetadataKey(options.secret);
  const bytes = new TextEncoder().encode(
    (options.legacy ? '' : 'OpenZCAD assistant request v1\0') +
      canonicalJson({
        prompt: options.retry
          ? retryBasePrompt(request.prompt)
          : request.prompt,
        digest: request.digest,
        history: request.history,
        attachments: request.attachments,
        operations: request.operations
      })
  );
  const digest = options.legacy
    ? await crypto.subtle.digest('SHA-256', bytes)
    : await crypto.subtle.sign('HMAC', key, bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/** Credits for one message: 1, or 3 when drawings are attached. */
export function assistantCreditCost(attachmentCount: number): number {
  return Number.isInteger(attachmentCount) && attachmentCount > 0 ? 3 : 1;
}

/**
 * Refunds of delivered invalid replies per account and month.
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

const BUDGET_MARKER_PREFIX = 'budget-v1:';
// A fixed retention flag, never an actual request ID. Profile deletion
// retains anonymous cost totals; full deletion does not.
const PROFILE_COST_ROLLUP = 'budget-profile-cost-v1';
const CLEARED_FINGERPRINT = '0'.repeat(64);

async function assistantMetadataKey(secret: string): Promise<CryptoKey> {
  if (!secret.trim())
    throw new Error('Assistant usage protection is unavailable.');
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/** A month-scoped usage slot, separate from every account and request ID. */
export async function assistantMonthlyBudgetMarker(
  userId: UserId,
  secret: string,
  now = Date.now()
): Promise<string> {
  const key = await assistantMetadataKey(secret);
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(
      JSON.stringify([
        'OpenZCAD assistant monthly usage v1',
        userId,
        creditPeriod(now)
      ])
    )
  );
  return (
    BUDGET_MARKER_PREFIX +
    Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
  );
}

/**
 * Reattaches this month's retained counters once, in the same transaction
 * that consumes the marker. Concurrent requests cannot count them twice.
 * Erasure fences the destination just as it does a charge.
 */
export async function restoreAssistantBudget(
  db: D1Database,
  userId: UserId,
  secret: string,
  authorization: CreditWriteAuthorization,
  now = Date.now()
): Promise<void> {
  const marker = await assistantMonthlyBudgetMarker(userId, secret, now);
  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_credit_usage
         (user_id, period, credits_used, capped_refunds, cost_microusd)
       SELECT ?, period, credits_used, capped_refunds, cost_microusd
       FROM ai_credit_usage WHERE user_id = ? AND period = ?
         AND NOT EXISTS (SELECT 1 FROM account_erasure_requests WHERE user_id = ?)
         AND (${authorization.sql})
       ON CONFLICT(user_id, period) DO UPDATE SET
         credits_used = ai_credit_usage.credits_used + excluded.credits_used,
         capped_refunds = ai_credit_usage.capped_refunds + excluded.capped_refunds,
         cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd`
      )
      .bind(userId, marker, creditPeriod(now), userId, ...authorization.binds),
    db
      .prepare(
        `DELETE FROM ai_credit_usage
       WHERE user_id = ? AND period = ? AND changes() = 1`
      )
      .bind(marker, creditPeriod(now))
  ]);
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
  now = Date.now(),
  reservation = 0
): Promise<boolean> {
  if (allowance.costCeilingMicroUsd === undefined) return false;
  const row = await db
    .prepare(
      `SELECT cost_microusd FROM ai_credit_usage
       WHERE user_id = ? AND period = ?`
    )
    .bind(userId, creditPeriod(now))
    .first<{ cost_microusd: number }>();
  const spent = Number(row?.cost_microusd ?? 0);
  return (
    spent >= allowance.costCeilingMicroUsd ||
    spent + reservation > allowance.costCeilingMicroUsd
  );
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
  leaseId: string;
  bucket: string;
  requestLimit: number;
  costLimit: number;
}

// Only a live lease can charge a message. Erasure removes the lease and
// the counters in the same batch, so a suspended admission cannot use a
// later request's counters or recreate the erased rows.
const BURST_OK = `(SELECT request_count <= ? AND cost_units <= ?
   FROM ai_rate_limits WHERE user_id = ?)
   AND EXISTS (SELECT 1 FROM ai_concurrency_leases WHERE lease_id = ?)`;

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
    authorization: CreditWriteAuthorization;
    requestId: string;
    credits: number;
    /** {@link assistantMessageFingerprint} of what the request sends. */
    fingerprint: string;
    allowance: AssistantCreditAllowance;
    burst: BurstGuard;
    reservedCostMicroUsd: number;
    now: number;
  }
): D1PreparedStatement[] {
  const period = creditPeriod(input.now);
  const ceiling = input.allowance.costCeilingMicroUsd ?? null;
  return [
    db
      .prepare(
        `INSERT INTO ai_credit_usage
           (user_id, period, credits_used, last_request_id, cost_microusd)
         SELECT ?, ?, ?, ?, ?
         WHERE ? <= ? AND (? IS NULL OR ? <= ?) AND ${BURST_OK} AND (${input.authorization.sql})
         ON CONFLICT(user_id, period) DO UPDATE SET
           credits_used = ai_credit_usage.credits_used + excluded.credits_used,
           last_request_id = excluded.last_request_id,
           cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd
         WHERE ai_credit_usage.credits_used + excluded.credits_used <= ?
           AND (? IS NULL OR (ai_credit_usage.cost_microusd < ?
             AND ai_credit_usage.cost_microusd + excluded.cost_microusd <= ?))
         RETURNING credits_used`
      )
      .bind(
        input.userId,
        period,
        input.credits,
        input.requestId,
        input.reservedCostMicroUsd,
        input.credits,
        input.allowance.monthlyCredits,
        ceiling,
        input.reservedCostMicroUsd,
        ceiling,
        input.burst.requestLimit,
        input.burst.costLimit,
        input.burst.bucket,
        input.burst.leaseId,
        ...input.authorization.binds,
        input.allowance.monthlyCredits,
        ceiling,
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
 * The statements binding a retry and booking its spend, to run in the
 * burst guard's batch: once per message, for the same request (its
 * fingerprint), within the retry window, once the first attempt has
 * settled, while the message is unrefunded and, under a spend ceiling,
 * while the spend of the month the retry is sent in is under it. It
 * returns the charged row's id and period (the month the credits stay
 * with) when it bound.
 */
export function creditRetryStatements(
  db: D1Database,
  input: {
    userId: UserId;
    authorization: CreditWriteAuthorization;
    retryOf: string;
    requestId: string;
    fingerprint: string;
    legacyFingerprint?: string;
    allowance: AssistantCreditAllowance;
    burst: BurstGuard;
    reservedCostMicroUsd: number;
    now: number;
  }
): D1PreparedStatement[] {
  const ceiling = input.allowance.costCeilingMicroUsd ?? null;
  const period = creditPeriod(input.now);
  return [
    db
      .prepare(
        `UPDATE ai_credit_requests SET retry_request_id = ?, fingerprint = ?
       WHERE request_id = ? AND user_id = ? AND fingerprint IN (?, ?)
         AND retry_request_id IS NULL AND refunded = 0
         AND first_outcome IN (${ANY_FAILURE})
         AND created_at >= ? AND ${BURST_OK} AND (${input.authorization.sql})
         AND (? IS NULL OR NOT EXISTS (
           SELECT 1 FROM ai_credit_usage
           WHERE user_id = ? AND period = ?
             AND (cost_microusd >= ? OR cost_microusd + ? > ?)
         ))
         AND (? IS NULL OR ? <= ?)
       RETURNING request_id, period`
      )
      .bind(
        input.requestId,
        input.fingerprint,
        input.retryOf,
        input.userId,
        input.fingerprint,
        input.legacyFingerprint ?? input.fingerprint,
        input.now - RETRY_WINDOW_MS,
        input.burst.requestLimit,
        input.burst.costLimit,
        input.burst.bucket,
        input.burst.leaseId,
        ...input.authorization.binds,
        ceiling,
        input.userId,
        period,
        ceiling,
        input.reservedCostMicroUsd,
        ceiling,
        ceiling,
        input.reservedCostMicroUsd,
        ceiling
      ),
    db
      .prepare(
        `INSERT INTO ai_credit_usage (user_id, period, cost_microusd)
       SELECT ?, ?, ?
       WHERE ? > 0 AND changes() = 1 AND EXISTS (
         SELECT 1 FROM ai_credit_requests
         WHERE user_id = ? AND request_id = ? AND retry_request_id = ?
       )
       ON CONFLICT(user_id, period) DO UPDATE SET
         cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd`
      )
      .bind(
        input.userId,
        period,
        input.reservedCostMicroUsd,
        input.reservedCostMicroUsd,
        input.userId,
        input.retryOf,
        input.requestId
      )
  ];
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
    authorization: CreditWriteAuthorization;
    retryOf: string;
    fingerprint: string;
    legacyFingerprint?: string;
    now: number;
  }
): Promise<'pending' | 'limited' | undefined> {
  const row = await db
    .prepare(
      `UPDATE ai_credit_requests
       SET pending_polls = MIN(pending_polls + 1, ?), fingerprint = ?
       WHERE request_id = ? AND user_id = ? AND fingerprint IN (?, ?)
         AND retry_request_id IS NULL AND refunded = 0
         AND first_outcome IS NULL AND created_at >= ? AND (${input.authorization.sql})
       RETURNING pending_polls`
    )
    .bind(
      MAX_RETRY_PENDING_POLLS + 1,
      input.fingerprint,
      input.retryOf,
      input.userId,
      input.fingerprint,
      input.legacyFingerprint ?? input.fingerprint,
      input.now - RETRY_WINDOW_MS,
      ...input.authorization.binds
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
  // The retry window is the only reason to keep content-derived metadata.
  // Preserve request rows for settlement/refunds, but clear that metadata.
  await db
    .prepare(
      `UPDATE ai_credit_requests SET fingerprint = ?
     WHERE request_id IN (
       SELECT request_id FROM ai_credit_requests
       WHERE created_at < ? AND fingerprint != ? LIMIT 1000
     )`
    )
    .bind(CLEARED_FINGERPRINT, now - RETRY_WINDOW_MS, CLEARED_FINGERPRINT)
    .run();
  await db
    .prepare(
      `DELETE FROM ai_credit_requests WHERE request_id IN (
         SELECT request_id FROM ai_credit_requests
         WHERE created_at < ? LIMIT 50
       )`
    )
    .bind(now - REQUEST_RETENTION_MS)
    .run();
  // A marker has no authority in the next month. Scheduled maintenance
  // removes the expired counters even if no further assistant request runs.
  const expiredMarkers = `SELECT user_id, period FROM ai_credit_usage
       WHERE user_id LIKE ? AND period < ? ORDER BY user_id, period LIMIT 1000`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_credit_usage (user_id, period, cost_microusd)
       SELECT '', period, SUM(cost_microusd) FROM ai_credit_usage
       WHERE (user_id, period) IN (${expiredMarkers})
         AND last_request_id = ? AND cost_microusd > 0
       GROUP BY period
       ON CONFLICT(user_id, period) DO UPDATE SET
         cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd`
      )
      .bind(`${BUDGET_MARKER_PREFIX}%`, creditPeriod(now), PROFILE_COST_ROLLUP),
    db
      .prepare(
        `DELETE FROM ai_credit_usage WHERE (user_id, period) IN (
       ${expiredMarkers}
     )`
      )
      .bind(`${BUDGET_MARKER_PREFIX}%`, creditPeriod(now))
  ]);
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
 * with), and the refund {@link serverRefundStatements} decides once both outcomes are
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
    reservedCostMicroUsd?: number;
  }
): Promise<void> {
  const reserved = input.reservedCostMicroUsd ?? 0;
  // A zero cost from the transport or the provider releases the reserve.
  // With unknown usage after dispatch, keep the request's bounded estimate.
  const cost =
    input.outcome === 'config_error'
      ? 0
      : input.costMicroUsd !== undefined &&
          Number.isFinite(input.costMicroUsd) &&
          input.costMicroUsd >= 0
        ? Math.ceil(input.costMicroUsd)
        : reserved;
  const outcomeColumn = input.isRetry ? 'retry_outcome' : 'first_outcome';
  const unsettled = `request_id = ? AND user_id = ? AND ${outcomeColumn} IS NULL`;
  const statements: D1PreparedStatement[] = [];
  const adjustment = cost - reserved;
  if (adjustment !== 0) {
    // Insert zero for a refund adjustment, then subtract on conflict.
    // A retry can be the first attempt admitted in the new month.
    statements.push(
      db
        .prepare(
          `INSERT INTO ai_credit_usage (user_id, period, cost_microusd)
         SELECT ?, ?, MAX(0, ?) WHERE EXISTS (
           SELECT 1 FROM ai_credit_requests WHERE ${unsettled}
         )
         ON CONFLICT(user_id, period) DO UPDATE SET
           cost_microusd = ai_credit_usage.cost_microusd + ?`
        )
        .bind(
          input.userId,
          input.spendPeriod,
          adjustment,
          input.chargeRequestId,
          input.userId,
          adjustment
        )
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE ai_credit_requests
       SET ${outcomeColumn} = ?, cost_microusd = cost_microusd + ?
       WHERE ${unsettled}`
      )
      .bind(input.outcome, cost, input.chargeRequestId, input.userId)
  );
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

/**
 * Legacy refund endpoint response. The ledger already refunds eligible
 * failures at settlement. A browser's request ID alone authorizes no refund.
 */
export async function refundAssistantCredits(
  db: D1Database,
  userId: UserId,
  _requestId: string,
  allowance: AssistantCreditAllowance,
  now = Date.now()
): Promise<{
  refunded: false;
  reason: 'not_eligible';
  balance: AssistantCreditBalance;
}> {
  return {
    refunded: false,
    reason: 'not_eligible',
    balance: await readAssistantCredits(db, userId, allowance, now)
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
  if (Number(row?.ready ?? 0) !== 2) return false;
  await db.batch([
    db.prepare('SELECT user_id FROM ai_credit_usage LIMIT 0'),
    db.prepare('SELECT request_id FROM ai_credit_requests LIMIT 0')
  ]);
  return true;
}

/**
 * Profile erasure puts provider spend in a shared monthly rollup. The
 * current month's usage counters also survive under a keyed month marker
 * so returning in that month does not reset the allowance.
 * The empty user-ID slot cannot be an account and is shared by every
 * erasure. No request identifiers or fingerprints transfer. The marker
 * contains no account ID and expires at the monthly reset. The caller runs
 * these statements in the fenced erasure batch.
 */
export async function aiCreditErasureStatements(
  db: D1Database,
  userId: UserId,
  scope: 'all' | 'profile',
  options: { secret?: string; now?: number } = {}
): Promise<D1PreparedStatement[]> {
  const { results: tables } = await db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name IN ('ai_credit_usage', 'ai_credit_requests')`
    )
    .all<{ name: string }>();
  if (!tables)
    throw new Error('Could not inspect the assistant credit tables.');
  const statements: D1PreparedStatement[] = [];
  if (tables.some(({ name }) => name === 'ai_credit_requests')) {
    statements.push(
      db
        .prepare('DELETE FROM ai_credit_requests WHERE user_id = ?')
        .bind(userId)
    );
  }
  if (tables.some(({ name }) => name === 'ai_credit_usage')) {
    const period = creditPeriod(options.now ?? Date.now());
    // With the configured key, select counters inside the deletion batch,
    // including any first charge that committed while the batch was prepared.
    // A deployment without hosted AI can still erase an unused ledger without
    // a key; existing current-month usage requires one and fails closed.
    const retain =
      options.secret?.trim() ||
      (await db
        .prepare(
          `SELECT 1 AS used FROM ai_credit_usage WHERE user_id = ? AND period = ?
        AND (credits_used > 0 OR capped_refunds > 0 OR cost_microusd > 0)`
        )
        .bind(userId, period)
        .first<{ used: number }>());
    if (retain) {
      const marker = await assistantMonthlyBudgetMarker(
        userId,
        options.secret ?? '',
        options.now ?? Date.now()
      );
      statements.push(
        db
          .prepare(
            `INSERT INTO ai_credit_usage
           (user_id, period, credits_used, capped_refunds, cost_microusd, last_request_id)
         SELECT ?, period, credits_used, capped_refunds, cost_microusd, ?
         FROM ai_credit_usage WHERE user_id = ? AND period = ?
           AND (credits_used > 0 OR capped_refunds > 0 OR cost_microusd > 0)
         ON CONFLICT(user_id, period) DO UPDATE SET
           credits_used = ai_credit_usage.credits_used + excluded.credits_used,
           capped_refunds = ai_credit_usage.capped_refunds + excluded.capped_refunds,
           cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd,
           last_request_id = excluded.last_request_id`
          )
          .bind(
            marker,
            scope === 'profile' ? PROFILE_COST_ROLLUP : null,
            userId,
            period
          )
      );
    }
    if (scope === 'profile') {
      statements.push(
        db
          .prepare(
            `INSERT INTO ai_credit_usage (user_id, period, cost_microusd)
           SELECT '', period, cost_microusd FROM ai_credit_usage
           WHERE user_id = ? AND period != ? AND cost_microusd > 0
           ON CONFLICT(user_id, period) DO UPDATE SET
             cost_microusd = ai_credit_usage.cost_microusd + excluded.cost_microusd`
          )
          .bind(userId, period)
      );
    }
    statements.push(
      db.prepare('DELETE FROM ai_credit_usage WHERE user_id = ?').bind(userId)
    );
  }
  return statements;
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
