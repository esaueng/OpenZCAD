-- Earlier blobs and server-side copies have no upload session to attribute.
-- Unknown uploaders carry no editor charge. Their blobs still count against
-- project-owner storage and are eligible for normal garbage collection.
ALTER TABLE e2ee_content_blobs ADD COLUMN uploader_user_id TEXT
  REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX e2ee_content_blobs_uploader
  ON e2ee_content_blobs (uploader_user_id)
  WHERE uploader_user_id IS NOT NULL;

-- Remember where the bounded hourly sweep left off, including projects
-- whose legacy reference indexes have yet to be populated.
CREATE TABLE e2ee_blob_collection_cursor (
  id INTEGER PRIMARY KEY CHECK (id IN (1, 2)),
  project_id TEXT NOT NULL
);

-- A legacy snapshot's reference list is in its envelope header. The
-- collector indexes that header lazily and treats unindexed rows as live.
-- Each index carries its snapshot hash so a mixed-version deployment
-- cannot leave an old index attached to a replacement snapshot.
ALTER TABLE e2ee_share_snapshots ADD COLUMN blob_references TEXT;

-- Attribution is erased independently of an in-progress erasure by the
-- project owner. Changes to the blob itself still use the existing fence.
DROP TRIGGER block_erasing_e2ee_content_blob_update;
CREATE TRIGGER block_erasing_e2ee_content_blob_update
BEFORE UPDATE OF project_id, blob_id, kind, object_key, ciphertext_bytes,
  dedupe_tag, state, created_at ON e2ee_content_blobs
WHEN EXISTS (
  SELECT 1 FROM account_erasure_requests erasure
  JOIN projects ON projects.user_id = erasure.user_id
  WHERE projects.id = NEW.project_id
) AND NOT (NEW.state = 'deleting' AND NEW.dedupe_tag IS OLD.dedupe_tag)
BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_ERASURE_IN_PROGRESS');
END;

-- New project-info writes store their header's references with the
-- envelope. Legacy rows can index the unchanged envelope in place.
ALTER TABLE e2ee_project_envelopes ADD COLUMN blob_references TEXT;

DROP TRIGGER e2ee_project_envelope_forward;
CREATE TRIGGER e2ee_project_envelope_forward
BEFORE UPDATE OF project_id, kind, scope, sequence, key_epoch, envelope,
  wrapped_version_key, signature, signer_device_id, updated_at
  ON e2ee_project_envelopes
WHEN NEW.sequence <= OLD.sequence OR NEW.project_id <> OLD.project_id
  OR NEW.kind <> OLD.kind OR NEW.scope <> OLD.scope
  OR NEW.key_epoch < OLD.key_epoch
BEGIN
  SELECT RAISE(ABORT, 'E2EE_ENVELOPE_SEQUENCE');
END;

-- A pre-0085 Worker cannot prove what its snapshot names. Let it publish
-- unless this project has a deletion in flight. A current Worker validates
-- the blob IDs and updates the reference index in the same statement.
CREATE TRIGGER e2ee_unindexed_snapshot_during_blob_delete
BEFORE INSERT ON e2ee_share_snapshots
WHEN json_extract(NEW.blob_references, '$.hash') IS NOT NEW.snapshot_hash
  AND (
    EXISTS (SELECT 1 FROM e2ee_content_blobs b
            WHERE b.project_id = NEW.project_id AND b.state = 'deleting')
    OR EXISTS (SELECT 1 FROM r2_pending_objects q
            WHERE q.project_id = NEW.project_id AND q.attempt GLOB 'e2ee-gc:*')
  )
BEGIN
  SELECT RAISE(ABORT, 'E2EE_BLOB_UNKNOWN');
END;
