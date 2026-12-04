-- Existing keys have no trusted route binding. Require a new save to use them.
ALTER TABLE user_ai_credentials ADD COLUMN settings_revision INTEGER;
ALTER TABLE user_ai_credentials ADD COLUMN route_fingerprint TEXT;
