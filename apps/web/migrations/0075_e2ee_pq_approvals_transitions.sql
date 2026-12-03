-- ADR-024 stage (b), amendment 2026-12-02 (roadmap L20, wave 6A): the
-- Worker side of device approval, identity replacement and the identity's
-- ML-DSA seed after an account's PQ floor.
--
-- - `identity-pq-key` wraps: the identity's 32-byte ML-DSA-65 seed sealed by
--   Seal 2 to each migrated recovery-key or passkey target, beside its
--   `identity-key`. The purpose check of `e2ee_key_wraps` (migration 0029)
--   refuses it, and SQLite cannot alter a CHECK constraint in place, so the
--   table is rebuilt with the purpose allowed. Nothing references it and no
--   trigger or index is defined on it, so drop-and-rename is safe.
-- - Device approval after the floor: the request carries the new device's
--   ML-KEM-768 and ML-DSA-65 public keys (1184 and 1952 bytes, 1579 and
--   2603 base64url characters), both or neither, which the Worker relays to
--   the approver; the version 3 grant is longer than versions 1 and 2 (100
--   more bytes) and hybrid signed (`u8 2 | 64 | 3309`, 3374 bytes, 4499
--   characters). `e2ee_device_approvals` is rebuilt with both columns and
--   the wider grant checks. Nothing references it; its one index is
--   recreated below.
-- - A switched account's identity replacement is proven by a version 2
--   identity transition (64 more bytes than version 1) under a hybrid
--   signature. `e2ee_identities` is the parent of every per-generation
--   table through ON DELETE CASCADE, and dropping it would cascade, so it
--   is not rebuilt: two nullable columns are added for the version 2
--   transition, and the version 1 columns keep their checks.
--
-- Ordinary traffic does not depend on this migration. Until it is applied,
-- the Worker refuses an `identity-pq-key` wrap, a device approval request
-- with post-quantum keys, a version 3 grant, a version 2 transition and a
-- version 4 genesis with 503, reads neither new column, and every
-- classical path works as before.

CREATE TABLE e2ee_key_wraps_rebuilt (
  user_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  purpose TEXT NOT NULL CHECK (
    purpose IN (
      'account-key',
      'account-key-approval',
      'identity-key',
      'identity-pq-key',
      'unlock-target-key',
      'encryption-key'
    )
  ),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),
  -- Device-list sequence whose account key or encryption key this wraps.
  key_sequence INTEGER NOT NULL CHECK (key_sequence >= 0),
  wrapped TEXT NOT NULL CHECK (length(wrapped) BETWEEN 1 AND 8192),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, generation, purpose, target_id),
  FOREIGN KEY (user_id, generation)
    REFERENCES e2ee_identities(user_id, generation) ON DELETE CASCADE
) WITHOUT ROWID;

INSERT INTO e2ee_key_wraps_rebuilt
  (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
SELECT user_id, generation, purpose, target_id, key_sequence, wrapped,
       updated_at
FROM e2ee_key_wraps;

DROP TABLE e2ee_key_wraps;
ALTER TABLE e2ee_key_wraps_rebuilt RENAME TO e2ee_key_wraps;

CREATE TABLE e2ee_device_approvals_rebuilt (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
  signing_key TEXT NOT NULL CHECK (length(signing_key) = 87),
  unlock_key TEXT NOT NULL CHECK (length(unlock_key) = 87),
  commitment TEXT CHECK (length(commitment) = 43),
  approver_key TEXT CHECK (length(approver_key) = 87),
  approver_nonce TEXT CHECK (length(approver_nonce) = 43),
  device_nonce TEXT CHECK (length(device_nonce) = 43),
  -- Versions 1 and 2 (at most 384 bytes) or version 3 (at most 512).
  grant_statement TEXT CHECK (length(grant_statement) <= 683),
  -- A version 1 signature, or a version 3 grant's hybrid one.
  grant_signature TEXT CHECK (
    length(grant_signature) <= 128 OR length(grant_signature) = 4499
  ),
  state TEXT NOT NULL CHECK (
    state IN ('requested', 'responded', 'revealed', 'completed')
  ),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  -- A version 3 request's post-quantum public keys, base64url: the
  -- requesting device's ML-KEM-768 and ML-DSA-65 keys, both or neither.
  ml_kem_key TEXT CHECK (length(ml_kem_key) = 1579),
  ml_dsa_key TEXT CHECK (length(ml_dsa_key) = 2603),
  CHECK ((ml_kem_key IS NULL) = (ml_dsa_key IS NULL))
);

INSERT INTO e2ee_device_approvals_rebuilt
  (id, user_id, device_id, label, signing_key, unlock_key, commitment,
   approver_key, approver_nonce, device_nonce, grant_statement,
   grant_signature, state, created_at, expires_at)
SELECT id, user_id, device_id, label, signing_key, unlock_key, commitment,
       approver_key, approver_nonce, device_nonce, grant_statement,
       grant_signature, state, created_at, expires_at
FROM e2ee_device_approvals;

DROP TABLE e2ee_device_approvals;
ALTER TABLE e2ee_device_approvals_rebuilt RENAME TO e2ee_device_approvals;

CREATE INDEX e2ee_device_approvals_user
  ON e2ee_device_approvals (user_id, created_at);

-- base64url of a version 2 identity transition (at most 512 bytes) and its
-- hybrid signature, from a switched account's replacement on; informational
-- like the version 1 columns, which stay null on such a row.
ALTER TABLE e2ee_identities ADD COLUMN pq_transition_statement TEXT
  CHECK (length(pq_transition_statement) BETWEEN 1 AND 683);
ALTER TABLE e2ee_identities ADD COLUMN pq_transition_signature TEXT
  CHECK (
    pq_transition_signature IS NULL
    OR (length(pq_transition_signature) = 4499
        AND pq_transition_statement IS NOT NULL)
  );
