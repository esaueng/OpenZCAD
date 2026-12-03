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
