-- ADR-024 stage (b), amendment 2026-12-02 (roadmap L20): the Worker side of
-- a switched account's device list and contacts list.
--
-- - Device-list version 4 entries, contacts entries after an account's PQ
--   floor, and revocation cutoffs naming an entry from the floor on are
--   hybrid signed: `u8 2 | 64-byte ECDSA | 3309-byte ML-DSA-65`, 3374 bytes,
--   4499 base64url characters. SQLite cannot alter a CHECK constraint in
--   place, so the three tables are rebuilt with the hybrid length allowed
--   beside the version 1 one (65 bytes, 87 characters). Nothing references
--   them, so drop-and-rename is safe; the contacts and cutoff triggers fall
--   with their tables and are recreated below.
-- - Post-quantum public keys are stored as content-addressed records that a
--   version 4 entry certifies by hash (`encodePqPublicKeyRecord`, "OZQ"),
--   and each device's PQ key announcement ("OZP") is kept, one per device,
--   for the switch to read.
--
-- Ordinary traffic does not depend on this migration. Until it is applied,
-- the Worker refuses a version 4 device-list append and a PQ key
-- announcement with 503, serves no PQ keys, and every classical path works
-- as before. No account can have a floor before it.

CREATE TABLE e2ee_device_list_entries_rebuilt (
  user_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  -- base64url of the canonical entry, at most 32 KiB raw.
  entry TEXT NOT NULL CHECK (length(entry) <= 43700),
  -- A version 1 signature (versions 1-3) or a hybrid one (version 4).
  signature TEXT NOT NULL CHECK (length(signature) IN (87, 4499)),
  -- Lowercase hex of the entry hash, computed by the Worker.
  entry_hash TEXT NOT NULL CHECK (length(entry_hash) = 64),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, sequence),
  FOREIGN KEY (user_id, generation)
    REFERENCES e2ee_identities(user_id, generation) ON DELETE CASCADE
) WITHOUT ROWID;

INSERT INTO e2ee_device_list_entries_rebuilt
  (user_id, generation, sequence, entry, signature, entry_hash, created_at)
SELECT user_id, generation, sequence, entry, signature, entry_hash, created_at
FROM e2ee_device_list_entries;

DROP TABLE e2ee_device_list_entries;
ALTER TABLE e2ee_device_list_entries_rebuilt RENAME TO e2ee_device_list_entries;

CREATE TABLE e2ee_contact_entries_rebuilt (
  user_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0 AND sequence < 1024),
  -- base64url of the canonical entry, at most 512 bytes raw.
  entry TEXT NOT NULL CHECK (length(entry) BETWEEN 1 AND 683),
  -- Version 1 up to the floor's contacts head, hybrid after it.
  signature TEXT NOT NULL CHECK (length(signature) IN (87, 4499)),
  -- Lowercase hex of the entry hash, computed by the Worker.
  entry_hash TEXT NOT NULL CHECK (length(entry_hash) = 64),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, sequence),
  FOREIGN KEY (user_id, generation)
    REFERENCES e2ee_identities(user_id, generation) ON DELETE CASCADE
) WITHOUT ROWID;

INSERT INTO e2ee_contact_entries_rebuilt
  (user_id, generation, sequence, entry, signature, entry_hash, created_at)
SELECT user_id, generation, sequence, entry, signature, entry_hash, created_at
FROM e2ee_contact_entries;

DROP TABLE e2ee_contact_entries;
ALTER TABLE e2ee_contact_entries_rebuilt RENAME TO e2ee_contact_entries;

-- An accepted entry never changes; the list only grows.
CREATE TRIGGER IF NOT EXISTS e2ee_contact_entry_immutable
BEFORE UPDATE ON e2ee_contact_entries
BEGIN
  SELECT RAISE(ABORT, 'E2EE_CONTACT_ENTRY_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_contact_entry_insert
BEFORE INSERT ON e2ee_contact_entries
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id IN (NEW.user_id)
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TABLE e2ee_revocation_cutoffs_rebuilt (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK (generation >= 1),
  entry_sequence INTEGER NOT NULL CHECK (entry_sequence >= 1),
  -- Hex `deviceListEntryHash` of the revoking entry.
  entry_hash TEXT NOT NULL CHECK (length(entry_hash) = 64),
  -- base64url of the canonical statement and its signature: version 1 for
  -- an entry before the floor, hybrid for one from the floor on.
  statement TEXT NOT NULL CHECK (length(statement) BETWEEN 1 AND 966900),
  signature TEXT NOT NULL CHECK (length(signature) IN (87, 4499)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, entry_sequence)
) WITHOUT ROWID;

INSERT INTO e2ee_revocation_cutoffs_rebuilt
  (user_id, generation, entry_sequence, entry_hash, statement, signature,
   created_at, updated_at)
SELECT user_id, generation, entry_sequence, entry_hash, statement, signature,
       created_at, updated_at
FROM e2ee_revocation_cutoffs;

DROP TABLE e2ee_revocation_cutoffs;
ALTER TABLE e2ee_revocation_cutoffs_rebuilt RENAME TO e2ee_revocation_cutoffs;

CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_revocation_cutoff_insert
BEFORE INSERT ON e2ee_revocation_cutoffs
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_revocation_cutoff_update
BEFORE UPDATE ON e2ee_revocation_cutoffs
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests
  WHERE user_id IN (OLD.user_id, NEW.user_id)
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

-- A post-quantum public key, content-addressed by `pqPublicKeyHash` within
-- one identity generation: an announced device key, or a key a version 4
-- entry certifies (the identity's ML-DSA key, a device's, a target's
-- ML-KEM key). Readers fetch it and check it against the certified hash.
CREATE TABLE e2ee_pq_public_keys (
  user_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  -- Lowercase hex `pqPublicKeyHash`, computed by the Worker.
  key_hash TEXT NOT NULL CHECK (length(key_hash) = 64),
  algorithm TEXT NOT NULL CHECK (algorithm IN ('ML-DSA-65', 'ML-KEM-768')),
  -- base64url of the record: 5 + 1952 bytes for ML-DSA-65, 5 + 1184 for
  -- ML-KEM-768.
  record TEXT NOT NULL CHECK (
    (algorithm = 'ML-DSA-65' AND length(record) = 2610)
    OR (algorithm = 'ML-KEM-768' AND length(record) = 1586)
  ),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, key_hash),
  FOREIGN KEY (user_id, generation)
    REFERENCES e2ee_identities(user_id, generation) ON DELETE CASCADE
) WITHOUT ROWID;

-- A device's PQ key announcement, signed by its existing ECDSA key; one per
-- device, replaced if it announces again before the floor.
CREATE TABLE e2ee_pq_key_announcements (
  user_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
  -- base64url of the canonical statement (at most 398 bytes) and its
  -- 65-byte version 1 signature.
  statement TEXT NOT NULL CHECK (length(statement) BETWEEN 1 AND 531),
  signature TEXT NOT NULL CHECK (length(signature) = 87),
  ml_dsa_key_hash TEXT NOT NULL CHECK (length(ml_dsa_key_hash) = 64),
  ml_kem_key_hash TEXT NOT NULL CHECK (length(ml_kem_key_hash) = 64),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, device_id),
  FOREIGN KEY (user_id, generation)
    REFERENCES e2ee_identities(user_id, generation) ON DELETE CASCADE
) WITHOUT ROWID;

-- Writes also carry the session/erasure predicate in their own SQL (see
-- e2eeWriteAuthorization); these fences hold for any other writer as well.
CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_pq_public_key_insert
BEFORE INSERT ON e2ee_pq_public_keys
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_pq_key_announcement_insert
BEFORE INSERT ON e2ee_pq_key_announcements
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests WHERE user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

CREATE TRIGGER IF NOT EXISTS block_erasing_e2ee_pq_key_announcement_update
BEFORE UPDATE ON e2ee_pq_key_announcements
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests
  WHERE user_id IN (OLD.user_id, NEW.user_id)
)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;
