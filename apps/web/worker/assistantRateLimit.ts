import {
  accountAiLimits,
  accountTier,
  premiumMonthlyCostCeilingMicroUsd,
  freeMonthlyCostCeilingMicroUsd,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import type { UserId } from '@openzcad/shared';
import { credentialIsLive, liveCredentialSql } from './e2eeWriteAuthorization';
import {
  iosAppAttestPolicy,
  sessionWriteCredential
} from './sessionCredentials';
import {
  assistantSpendCeilingReached,
  creditChargeStatements,
  creditPeriod,
  creditRetryStatements,
  creditsExhaustedResponse,
  isAssistantCreditStorageReady,
  pruneCreditRequests,
  readAssistantCredits,
  restoreAssistantBudget,
  retryAwaitsFirstAttempt,
  retryNotAllowedResponse,
  retryPendingResponse,
  type CreditWriteAuthorization,
  type AssistantCreditAllowance
} from './assistantCredits';

const MAX_COST_LIMIT = 10_000;
const OUTPUT_TOKEN_COST_UNIT = 8_000;
const ATTACHMENT_COST_UNITS = 2;
const LEASE_GRACE_SECONDS = 30;

interface UsageRow {
  request_count: number;
  cost_units: number;
}

/** The message an admitted attempt is charged to, when credits apply. */
export interface AssistantCharge {
  /** The first attempt's request id: the ledger row both attempts share. */
  requestId: string;
  /** The month the message's credits were charged to, and stay with. */
  period: string;
  /**
   * The month this attempt is sent in, which its provider spend counts
   * toward: a retry just after midnight UTC is next month's spend.
   */
  spendPeriod: string;
  /** This attempt is the message's one free retry. */
  isRetry: boolean;
  reservedCostMicroUsd: number;
}

export interface AssistantPermit {
  allowed: true;
  /** Absent for self-funded requests and development. */
  charge?: AssistantCharge;
  release(): Promise<void>;
  /**
   * Wraps the streamed response so the lease is released, and `settle` has
   * run, before the client sees the stream end.
   */
  track(response: Response, settle?: () => Promise<void>): Response;
}

export interface AssistantPermitDenied {
  allowed: false;
  response: Response;
}

export type AssistantPermitResult = AssistantPermit | AssistantPermitDenied;

/**
 * Charges against the maximum provider work exposed by one request. Output
 * tokens are the direct deployment-configured spend ceiling; drawings add
 * high-detail input processing on top of that ceiling.
 */
export function assistantQuotaCost(
  attachmentCount: number,
  maxOutputTokens: number
): number {
  const safeOutputTokens =
    Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
      ? Math.ceil(maxOutputTokens)
      : OUTPUT_TOKEN_COST_UNIT;
  const safeAttachmentCount =
    Number.isInteger(attachmentCount) && attachmentCount > 0
      ? attachmentCount
      : 0;
  return (
    Math.max(1, Math.ceil(safeOutputTokens / OUTPUT_TOKEN_COST_UNIT)) +
    safeAttachmentCount * ATTACHMENT_COST_UNITS
  );
}

function jsonError(
  status: number,
  error: string,
  code: string,
  retryAfterSeconds?: number,
  rateLimit?: { limit: number; remaining: number }
): AssistantPermitDenied {
  return {
    allowed: false,
    response: new Response(
      JSON.stringify({
        error,
        code,
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds })
      }),
      {
        status,
        headers: {
          'content-type': 'application/json',
          ...(retryAfterSeconds === undefined
            ? {}
            : { 'retry-after': String(retryAfterSeconds) }),
          ...(rateLimit
            ? {
                'x-ratelimit-limit': String(rateLimit.limit),
                'x-ratelimit-remaining': String(rateLimit.remaining)
              }
            : {})
        }
      }
    )
  };
}

/** This account's monthly allowance and its plan's spend ceiling. */
export function creditAllowance(
  env: CloudflareEnv,
  email?: string
): AssistantCreditAllowance {
  const plan = accountTier(env, email);
  const costCeilingMicroUsd =
    plan === 'premium'
      ? premiumMonthlyCostCeilingMicroUsd(env)
      : freeMonthlyCostCeilingMicroUsd(env);
  return {
    plan,
    monthlyCredits: accountAiLimits(env, email).monthlyCredits,
    ...(costCeilingMicroUsd !== undefined ? { costCeilingMicroUsd } : {})
  };
}

/** Whether admission can enforce credits with migration 0070. */
export function creditStorageReady(db: D1Database): Promise<boolean> {
  return isAssistantCreditStorageReady(db).catch(() => false);
}

function usageBucketStatement(
  db: D1Database,
  bucket: string,
  windowStart: number,
  cost: number,
  leaseId: string,
  authorization: CreditWriteAuthorization
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_rate_limits
         (user_id, window_start, request_count, cost_units)
       SELECT ?, ?, 1, ?
       WHERE EXISTS (SELECT 1 FROM ai_concurrency_leases WHERE lease_id = ?)
         AND (${authorization.sql})
       ON CONFLICT(user_id) DO UPDATE SET
         window_start = excluded.window_start,
         request_count = CASE
           WHEN ai_rate_limits.window_start = excluded.window_start
             THEN ai_rate_limits.request_count + 1
           ELSE 1
         END,
         cost_units = CASE
           WHEN ai_rate_limits.window_start = excluded.window_start
             THEN ai_rate_limits.cost_units + excluded.cost_units
           ELSE excluded.cost_units
         END
       RETURNING request_count, cost_units`
    )
    .bind(bucket, windowStart, cost, leaseId, ...authorization.binds);
}

async function consumeUsageBucket(
  db: D1Database,
  bucket: string,
  windowStart: number,
  cost: number,
  leaseId: string,
  authorization: CreditWriteAuthorization
): Promise<UsageRow | null> {
  return usageBucketStatement(
    db,
    bucket,
    windowStart,
    cost,
    leaseId,
    authorization
  ).first<UsageRow>();
}

function overUsageLimit(
  row: UsageRow | null,
  requestLimit: number,
  costLimit: number
): boolean {
  return !row || row.request_count > requestLimit || row.cost_units > costLimit;
}

function trackedResponse(
  response: Response,
  release: () => Promise<void>,
  settle?: () => Promise<void>
): Response {
  let settled: Promise<void> | undefined;
  const finish = () => {
    settled ??= (settle?.() ?? Promise.resolve())
      .catch(() => undefined)
      .then(release);
    return settled;
  };
  if (!response.body) {
    void finish();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          await finish();
          // Do not expose stream completion until the next turn can acquire
          // the account slot. Closing first lets the browser submit again
          // while the D1 delete is still pending, and the Worker runtime may
          // stop post-response work before that best-effort cleanup runs.
          controller.close();
          return;
        }
        controller.enqueue(result.value);
      } catch (error) {
        await finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        await finish();
      }
    }
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

export async function acquireAssistantPermit(
  request: Request,
  userId: UserId,
  env: CloudflareEnv,
  options: {
    cost: number;
    leaseMs: number;
    deploymentFunded?: boolean;
    /** Verified server identity, never a request payload field. */
    email?: string;
    now?: number;
    /**
     * Monthly credits for a deployment-funded message (migration 0070):
     * this attempt's request id, what the message costs, the Worker's
     * fingerprint of what it sends, and for the one free retry the request
     * id of the attempt it retries.
     */
    credits?: {
      requestId: string;
      cost: number;
      fingerprint: string;
      legacyFingerprint?: string;
      reservedCostMicroUsd?: number;
      retryOf?: string;
    };
  }
): Promise<AssistantPermitResult> {
  if (env.ENVIRONMENT === 'development') {
    return {
      allowed: true,
      async release() {},
      track(response) {
        return response;
      }
    };
  }
  if (!env.DB) {
    return jsonError(
      503,
      'The modeling assistant usage guard is unavailable.',
      'AI_GUARD_UNAVAILABLE'
    );
  }
  if (
    options.deploymentFunded === true &&
    (!options.credits || !(await creditStorageReady(env.DB)))
  ) {
    return jsonError(
      503,
      'Assistant credits are not available on this deployment.',
      'AI_CREDITS_UNAVAILABLE'
    );
  }
  const settings = accountAiLimits(env, options.email);
  const now = options.now ?? Date.now();
  const nowSeconds = Math.floor(now / 1_000);
  const windowMs = settings.windowSeconds * 1_000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowStart + windowMs - now) / 1_000)
  );
  const accountBucket = `account:${userId}`;
  const leaseId = crypto.randomUUID();
  const leaseSeconds =
    Math.ceil(Math.max(5_000, options.leaseMs) / 1_000) + LEASE_GRACE_SECONDS;
  const expiresAt = nowSeconds + leaseSeconds;
  const safeCost =
    Number.isInteger(options.cost) && options.cost > 0
      ? Math.min(options.cost, MAX_COST_LIMIT)
      : 1;

  let releaseOnError: (() => Promise<void>) | undefined;
  try {
    // Profile deletion removes the admitting credential and its leases.
    // A previously authenticated request can resume after the erasure
    // fence is gone, so restoration and the lease insert check the original credential.
    const credential =
      env.AUTH_MODE === 'email-code'
        ? await sessionWriteCredential(request)
        : null;
    if (env.AUTH_MODE === 'email-code' && !credential) {
      return jsonError(
        401,
        'Your session ended. Sign in again.',
        'AUTH_REQUIRED'
      );
    }
    const iosPolicy = iosAppAttestPolicy(env);
    const live = credential
      ? liveCredentialSql(credential, userId, iosPolicy)
      : null;
    const authorization = live ?? {
      sql: 'NOT EXISTS (SELECT 1 FROM account_erasure_requests WHERE user_id = ?)',
      binds: [userId]
    };
    if (options.deploymentFunded !== false && options.credits) {
      await restoreAssistantBudget(
        env.DB,
        userId,
        env.AI_IDENTITY_PEPPER ?? '',
        authorization,
        now
      );
    }
    await env.DB.prepare(
      `DELETE FROM ai_concurrency_leases
       WHERE lease_id IN (
         SELECT lease_id
         FROM ai_concurrency_leases
         WHERE expires_at <= ?
         LIMIT 100
       )`
    )
      .bind(nowSeconds)
      .run();
    // The old schema requires ip_bucket; use the account bucket because
    // concurrency is now limited by account only.
    const lease = await env.DB.prepare(
      `INSERT INTO ai_concurrency_leases
         (lease_id, account_bucket, ip_bucket, expires_at)
       SELECT ?, ?, ?, ?
       WHERE (
         SELECT COUNT(*)
         FROM ai_concurrency_leases
         WHERE account_bucket = ? AND expires_at > ?
       ) < ? AND (${authorization.sql})
       RETURNING lease_id`
    )
      .bind(
        leaseId,
        accountBucket,
        accountBucket,
        expiresAt,
        accountBucket,
        nowSeconds,
        settings.accountConcurrencyLimit,
        ...authorization.binds
      )
      .first<{ lease_id: string }>();
    if (!lease) {
      if (
        credential &&
        !(await credentialIsLive(env.DB, credential, userId, iosPolicy))
      ) {
        return jsonError(
          401,
          'Your session ended. Sign in again.',
          'AUTH_REQUIRED'
        );
      }
      return jsonError(
        429,
        'Too many modeling assistant requests are already in progress.',
        'AI_CONCURRENCY_LIMITED',
        1
      );
    }

    let releasePromise: Promise<void> | undefined;
    const release = () => {
      releasePromise ??= env
        .DB!.prepare('DELETE FROM ai_concurrency_leases WHERE lease_id = ?')
        .bind(leaseId)
        .run()
        .then(() => undefined)
        .catch(() => {
          // The lease expires even if this best-effort early release fails.
          console.error('AI concurrency lease release failed.');
        });
      return releasePromise;
    };

    releaseOnError = release;
    // Per-account window quotas bound deployment-funded usage.
    // Self-funded requests (a personal provider credential) pay with the
    // user's own key, so only account concurrency and payload caps apply.
    let charge: AssistantCharge | undefined;
    if (options.deploymentFunded !== false) {
      const credits = options.credits;
      const reservedCostMicroUsd = credits?.reservedCostMicroUsd ?? 0;
      const burst = {
        leaseId,
        bucket: accountBucket,
        requestLimit: settings.accountRequestLimit,
        costLimit: settings.accountCostLimit
      };
      const allowance = creditAllowance(env, options.email);
      let accountUsage: UsageRow | null;
      let charged = false;
      const pending = credits?.retryOf
        ? await retryAwaitsFirstAttempt(env.DB, {
            userId,
            authorization,
            retryOf: credits.retryOf,
            fingerprint: credits.fingerprint,
            legacyFingerprint: credits.legacyFingerprint,
            now
          })
        : undefined;
      if (pending === 'pending') {
        // The binding below also requires the first attempt settled; asked
        // here, before the burst guard counts it, the browser's next try
        // a moment later costs nothing. A first outcome is never cleared,
        // so a retry this lets through cannot find the row pending again.
        // The message counts these answers and allows only a few.
        await release();
        return { allowed: false, response: retryPendingResponse() };
      }
      if (pending === 'limited') {
        await release();
        return jsonError(
          429,
          'The modeling assistant request limit has been reached.',
          'AI_RATE_LIMITED',
          retryAfterSeconds,
          { limit: settings.accountRequestLimit, remaining: 0 }
        );
      }
      if (credits) {
        // One batch, one transaction: the burst guard's upsert, then the
        // charge (or the retry's binding), which repeats its condition.
        const [burstResult, creditResult] = await env.DB.batch([
          usageBucketStatement(
            env.DB,
            accountBucket,
            windowStart,
            safeCost,
            leaseId,
            authorization
          ),
          ...(credits.retryOf
            ? creditRetryStatements(env.DB, {
                userId,
                authorization,
                retryOf: credits.retryOf,
                requestId: credits.requestId,
                fingerprint: credits.fingerprint,
                legacyFingerprint: credits.legacyFingerprint,
                allowance,
                burst,
                now,
                reservedCostMicroUsd
              })
            : creditChargeStatements(env.DB, {
                userId,
                authorization,
                requestId: credits.requestId,
                credits: credits.cost,
                fingerprint: credits.fingerprint,
                allowance,
                burst,
                now,
                reservedCostMicroUsd
              }))
        ]);
        accountUsage =
          (burstResult?.results?.[0] as UsageRow | undefined) ?? null;
        const creditRow = creditResult?.results?.[0] as
          { period?: string } | undefined;
        charged = creditRow !== undefined;
        if (charged) {
          charge = {
            requestId: credits.retryOf ?? credits.requestId,
            period: creditRow?.period ?? creditPeriod(now),
            spendPeriod: creditPeriod(now),
            isRetry: credits.retryOf !== undefined,
            reservedCostMicroUsd
          };
        }
        void pruneCreditRequests(env.DB, now).catch(() => undefined);
      } else {
        accountUsage = await consumeUsageBucket(
          env.DB,
          accountBucket,
          windowStart,
          safeCost,
          leaseId,
          authorization
        );
      }
      // A committed charge must reach dispatch, whose refusal settles it.
      if (
        !charged &&
        credential &&
        !(await credentialIsLive(env.DB, credential, userId, iosPolicy))
      ) {
        await release();
        return jsonError(
          401,
          'Your session ended. Sign in again.',
          'AUTH_REQUIRED'
        );
      }
      const accountLimited = overUsageLimit(
        accountUsage,
        settings.accountRequestLimit,
        settings.accountCostLimit
      );
      if (credits && !accountLimited && !charged) {
        await release();
        const outOfSpend = await assistantSpendCeilingReached(
          env.DB,
          userId,
          allowance,
          now,
          reservedCostMicroUsd
        );
        if (credits.retryOf && !outOfSpend) {
          return { allowed: false, response: retryNotAllowedResponse() };
        }
        const balance = await readAssistantCredits(
          env.DB,
          userId,
          allowance,
          now
        );
        return {
          allowed: false,
          response: creditsExhaustedResponse(
            outOfSpend ? { ...balance, remaining: 0 } : balance,
            now
          )
        };
      }
      if (accountLimited) {
        await release();
        const requestLimit = settings.accountRequestLimit;
        const requestCount = accountUsage?.request_count ?? requestLimit + 1;
        return jsonError(
          429,
          'The modeling assistant request limit has been reached.',
          'AI_RATE_LIMITED',
          retryAfterSeconds,
          {
            limit: requestLimit,
            remaining: Math.max(0, requestLimit - requestCount)
          }
        );
      }
    }

    return {
      allowed: true,
      ...(charge ? { charge } : {}),
      release,
      track(response, settle) {
        return trackedResponse(response, release, settle);
      }
    };
  } catch {
    await releaseOnError?.();
    console.error('AI usage guard failed.');
    return jsonError(
      503,
      'The modeling assistant usage guard is unavailable.',
      'AI_GUARD_UNAVAILABLE'
    );
  }
}
