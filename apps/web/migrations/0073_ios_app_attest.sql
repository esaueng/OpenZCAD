-- Apple App Attest for the iPhone and iPad app's sign-in (`openzcad-ios`).
--
-- The client id is public, so a look-alike iOS app could start a sign-in
-- under it, open the real approval page in its own sheet and redeem the
-- callback proof with its own PKCE verifier. The Worker now issues tokens to
-- `openzcad-ios` only for an attempt started with an App Attest assertion
-- from a key Apple certified for the configured App ID
-- (`IOS_APP_ATTEST_APP_ID`), and carries that key through approval,
-- exchange, every refresh and every access token.
--
-- Not personal data: a key belongs to one install of the app, not to an
-- account. The attempt and token rows that name a key are erased with the
-- account as before.

-- One-time server challenges an attestation or an assertion signs over.
-- Taken (deleted) by the request that presents it; expired ones are swept
-- with the other sign-in rows.
CREATE TABLE IF NOT EXISTS ios_app_attest_challenges (
  challenge_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ios_app_attest_challenges_expires
  ON ios_app_attest_challenges(expires_at);

-- Keys Apple attested for the app. `key_id` is the base64 SHA-256 of the
-- public key, `public_key` its SubjectPublicKeyInfo (base64 DER), and
-- `sign_count` the highest assertion counter accepted, so an assertion is
-- never accepted twice.
CREATE TABLE IF NOT EXISTS ios_app_attest_keys (
  key_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('production', 'development')),
  sign_count INTEGER NOT NULL CHECK (sign_count >= 0),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);

-- The attested key an `openzcad-ios` attempt, and each token issued from
-- it, is bound to. Always NULL for the macOS app.
ALTER TABLE desktop_auth_attempts
  ADD COLUMN app_attest_key_id TEXT;
ALTER TABLE desktop_access_tokens
  ADD COLUMN app_attest_key_id TEXT;
ALTER TABLE desktop_refresh_tokens
  ADD COLUMN app_attest_key_id TEXT;

-- End every iOS sign-in made before App Attest. Their tokens carry no key,
-- so the new Worker already refuses them over HTTP, but a revoked row is
-- what the collaboration room's write predicate and every older Worker
-- (during rollout or a rollback) also refuse. Pending attempts go too.
UPDATE desktop_access_tokens
  SET revoked_at = COALESCE(revoked_at, unixepoch())
  WHERE client_id = 'openzcad-ios' AND app_attest_key_id IS NULL;
UPDATE desktop_refresh_tokens
  SET revoked_at = COALESCE(revoked_at, unixepoch())
  WHERE client_id = 'openzcad-ios' AND app_attest_key_id IS NULL;
DELETE FROM desktop_auth_attempts
  WHERE client_id = 'openzcad-ios' AND app_attest_key_id IS NULL;

-- From here on the database itself refuses an `openzcad-ios` attempt or
-- token without a key. A Worker from before this change (still serving
-- while this migration lands, or after a failed publish or a rollback)
-- would otherwise start unattested attempts and issue tokens its own
-- checks accept, and an encrypted room still running that code would take
-- their writes. The macOS app never carries a key and is untouched.
CREATE TRIGGER IF NOT EXISTS require_ios_attest_attempt
BEFORE INSERT ON desktop_auth_attempts
WHEN NEW.client_id = 'openzcad-ios' AND NEW.app_attest_key_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'openzcad-ios requires an App Attest key');
END;

CREATE TRIGGER IF NOT EXISTS require_ios_attest_access_token
BEFORE INSERT ON desktop_access_tokens
WHEN NEW.client_id = 'openzcad-ios' AND NEW.app_attest_key_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'openzcad-ios requires an App Attest key');
END;

CREATE TRIGGER IF NOT EXISTS require_ios_attest_refresh_token
BEFORE INSERT ON desktop_refresh_tokens
WHEN NEW.client_id = 'openzcad-ios' AND NEW.app_attest_key_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'openzcad-ios requires an App Attest key');
END;
