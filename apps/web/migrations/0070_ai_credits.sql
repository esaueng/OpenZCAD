-- Monthly assistant credits (L19). The Worker charges a message at
-- admission, in the same batch as the burst guard (ai_rate_limits), and
-- refunds it when the provider fails it after the one free retry. Periods
-- are UTC calendar months (YYYY-MM); the allowance itself is configuration
-- (Free 25, Premium 250), so only what was used is stored.
--
-- `cost_microusd` is the provider's own charge, in millionths of a dollar,
-- for Premium's hidden monthly spend ceiling, counted in the month each
-- attempt was sent. `capped_refunds` counts the refunds of replies the
-- caller received, capped per month: a browser's claim for a reply its
-- exact preflight refused, and the Worker's own refund of a delivered reply
-- the contract refuses. `last_request_id` and `last_refund_id` let the next
-- statement of the same batch see whether this one applied.

CREATE TABLE IF NOT EXISTS ai_credit_usage (
  user_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (length(period) = 7),
  credits_used INTEGER NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
  capped_refunds INTEGER NOT NULL DEFAULT 0 CHECK (capped_refunds >= 0),
  cost_microusd INTEGER NOT NULL DEFAULT 0 CHECK (cost_microusd >= 0),
  last_request_id TEXT,
  last_refund_id TEXT,
  PRIMARY KEY (user_id, period)
);

-- One row per charged message. A retry binds to its row once
-- (`retry_request_id`) and is free, only when it sends the same request
-- and only once the first attempt has settled (`first_outcome`):
-- `fingerprint` is the Worker's SHA-256 of the prompt (without the retry's
-- appended failure text), project digest, history, attachments and
-- operation kinds. Each attempt's outcome is recorded as the Worker saw it,
-- so a refund follows only when every attempt failed, decided by whichever
-- settles last, and a browser's claim only once the retry finished
-- (`retry_outcome`). A refund happens at most once: `server` without a cap,
-- `capped` or `client` within it. `pending_polls` counts the times its
-- retry was told the first attempt is still finishing, which is capped.
CREATE TABLE IF NOT EXISTS ai_credit_requests (
  request_id TEXT PRIMARY KEY CHECK (length(request_id) BETWEEN 1 AND 64),
  user_id TEXT NOT NULL,
  period TEXT NOT NULL CHECK (length(period) = 7),
  credits INTEGER NOT NULL CHECK (credits > 0),
  created_at INTEGER NOT NULL,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  retry_request_id TEXT,
  first_outcome TEXT CHECK (
    first_outcome IS NULL OR length(first_outcome) BETWEEN 1 AND 32
  ),
  retry_outcome TEXT CHECK (
    retry_outcome IS NULL OR length(retry_outcome) BETWEEN 1 AND 32
  ),
  refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded IN (0, 1)),
  refund_reason TEXT CHECK (
    refund_reason IS NULL OR refund_reason IN ('server', 'capped', 'client')
  ),
  cost_microusd INTEGER NOT NULL DEFAULT 0 CHECK (cost_microusd >= 0),
  pending_polls INTEGER NOT NULL DEFAULT 0 CHECK (pending_polls >= 0)
);

CREATE INDEX IF NOT EXISTS idx_ai_credit_requests_user
  ON ai_credit_requests(user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_credit_requests_created
  ON ai_credit_requests(created_at);

-- Account erasure fences every cloud write before cleanup begins. An UPSERT
-- can take either path, so both INSERT and UPDATE need their own guard.
CREATE TRIGGER IF NOT EXISTS block_erasing_ai_credit_usage_insert
BEFORE INSERT ON ai_credit_usage
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_ai_credit_usage_update
BEFORE UPDATE ON ai_credit_usage
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_ai_credit_requests_insert
BEFORE INSERT ON ai_credit_requests
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;
