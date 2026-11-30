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
-- milliseconds). `revision` counts the answers stored. Profile data: it goes
-- with the user on erasure.
--
-- "Don't use AI" always applies over a row the account has: it needs no
-- ticket or revision, and any live session or desktop token of the account
-- may write it. One batch stores the decline, bumps `revision` and deletes
-- every outstanding ticket of the account, so a "Use AI" read before it
-- writes nothing after it. It writes nothing only while the authenticating
-- credential has ended or the account is erased or being erased. Without a
-- row it starts one (at revision 1) only with the one-time ticket that very
-- credential read; otherwise it stores nothing, issues no ticket and the
-- account stays unanswered, so a decline replayed after erasure under a
-- later sign-in never recreates the row.
--
-- "Use AI" names the revision it was based on and applies only while the
-- row still holds it (compare-and-set), so an older "Use AI", from a slow
-- request or another tab, never overwrites a later answer. It presents a
-- one-time ticket (ai_data_consent_tickets below) that a read of the record
-- issued. The Worker writes it only if, in the same transaction, that ticket
-- is unused and unexpired by the database's clock and was issued to this
-- account, at this revision, for the very session or desktop token that
-- authenticated the PUT, and that credential still exists and is unexpired;
-- the same batch uses the ticket up.
-- Profile deletion and full deletion delete every one of the account's
-- sessions, tokens and tickets, and their fence is removed with the last
-- batch, but a later sign-in mints a new token rather than restoring that
-- one, so a request that passed authentication and resumes after either
-- erasure writes nothing, even once the same email has signed in again. A
-- native host that replays a "Use AI" body after a 401 under a refreshed
-- token presents a ticket bound to the old one, and writes nothing either;
-- a replayed "Don't use AI" applies only over a row the account still has.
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

-- One-time tickets for answering the opt-in. GET issues one with the
-- record it read; a "Use AI" PUT must present it, and a "Don't use AI"
-- needs it only to start a row the account does not have. Only its SHA-256 is kept. It is bound to the
-- authenticating credential (`credential_table` names auth_sessions or
-- desktop_access_tokens, `credential_hash` its token_hash; 'development'
-- under development authentication, which has neither), the account and the
-- record's `revision` when it was read, and expires `expires_at` (Unix
-- seconds, set and compared with the database's own unixepoch()). A write
-- deletes the ticket it presented in the same batch, whether or not the
-- write applied, so each ticket is taken at most once; a "Don't use AI"
-- deletes every ticket of the account in its batch; the issuing route
-- deletes the account's expired tickets and keeps the newest few. Profile
-- data: erased with ai_data_consents.
CREATE TABLE IF NOT EXISTS ai_data_consent_tickets (
  ticket_hash TEXT PRIMARY KEY CHECK (length(ticket_hash) = 64),
  user_id TEXT NOT NULL,
  credential_table TEXT NOT NULL CHECK (
    credential_table IN ('auth_sessions', 'desktop_access_tokens', 'development')
  ),
  credential_hash TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ai_data_consent_tickets_user
  ON ai_data_consent_tickets (user_id, expires_at);

CREATE TRIGGER IF NOT EXISTS block_erasing_ai_data_consent_tickets_insert
BEFORE INSERT ON ai_data_consent_tickets
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;
