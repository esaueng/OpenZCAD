-- The account's answer to the built-in assistant's one-time opt-in (L19):
-- whether its requests may send project data to the deployment's AI at all.
-- It lives here, outside the synced settings document, so that only the
-- explicit "Use AI" / "Don't use AI" answer (the assistant panel's card or
-- the Settings › AI Assistant toggle, through
-- PUT /api/settings/assistant-data-consent) ever writes it. A whole-settings
-- save, from any client version, a conflict resubmit or a device's upload
-- when another account signs in on it, cannot give or restore permission.
--
-- No row means never asked: the Worker refuses every built-in request until
-- the account answers. `copy_version` is the opt-in copy the answer was given
-- to (BUILT_IN_ASSISTANT_CONSENT_VERSION); an answer to an older copy reads
-- as unasked. `updated_at` is when the account last answered (epoch
-- milliseconds). `revision` counts the answers stored: each PUT names the
-- revision it was based on and applies only while the row still holds it
-- (compare-and-set), so an older answer, from a slow request or another tab,
-- never overwrites a later one. Profile data: it goes with the user on
-- erasure.
--
-- The Worker writes a row only while the session or desktop token that
-- authenticated the request still exists (the INSERT ... SELECT and UPDATE
-- are conditional on it). Profile deletion and full deletion both delete
-- every one of the account's, and their fence is removed with the last
-- batch, but a later sign-in mints a new token rather than restoring that
-- one, so a request that passed authentication and resumes after either
-- erasure writes nothing, even once the same email has signed in again.
CREATE TABLE IF NOT EXISTS ai_data_consents (
  user_id TEXT PRIMARY KEY,
  consent TEXT NOT NULL CHECK (consent IN ('allowed', 'declined')),
  copy_version INTEGER NOT NULL CHECK (copy_version BETWEEN 0 AND 1000),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
) WITHOUT ROWID;

-- Account erasure fences every cloud write before cleanup begins. An UPSERT
-- can take either path, so both INSERT and UPDATE need their own guard.
CREATE TRIGGER IF NOT EXISTS block_erasing_ai_data_consents_insert
BEFORE INSERT ON ai_data_consents
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_ai_data_consents_update
BEFORE UPDATE ON ai_data_consents
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests
  WHERE user_id IN (OLD.user_id, NEW.user_id)
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;
