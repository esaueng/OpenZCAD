-- Earlier blobs and server-side copies have no upload session to attribute.
-- Unknown uploaders carry no editor charge. Their blobs still count against
-- project-owner storage and are eligible for normal garbage collection.
ALTER TABLE e2ee_content_blobs ADD COLUMN uploader_user_id TEXT
  REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX e2ee_content_blobs_uploader
  ON e2ee_content_blobs (uploader_user_id)
  WHERE uploader_user_id IS NOT NULL;

-- Remember where the bounded hourly sweep left off, including projects
-- with protected blobs or a temporarily unreadable reference.
CREATE TABLE e2ee_blob_collection_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  project_id TEXT NOT NULL
);

-- A legacy snapshot's reference list is in its envelope header. The
-- collector indexes that header lazily and treats unindexed rows as live.
-- Each index carries its snapshot hash so a mixed-version deployment
-- cannot leave an old index attached to a replacement snapshot.
ALTER TABLE e2ee_share_snapshots ADD COLUMN blob_references TEXT;
