-- L11. Who wrote each epoch's key archive, and the D1 bytes that epoch
-- retains: its archive, its Commit message, a Welcome per device it added,
-- any growth of the group's GroupInfo and a fixed amount for its small
-- rows. The Worker bounds each account's sum when it accepts an epoch. An
-- older Worker leaves the defaults, which count for nobody.

ALTER TABLE e2ee_key_archives ADD COLUMN writer_user_id TEXT;

ALTER TABLE e2ee_key_archives ADD COLUMN stored_bytes INTEGER NOT NULL DEFAULT 0;

-- Existing epochs count for the Commit's sender while its row remains, and
-- otherwise for the project's owner, without the few Welcomes and GroupInfos
-- stored so far. The erasure fence of 0032 refuses updates to an erasing
-- owner's archives, which are about to be deleted.
UPDATE e2ee_key_archives SET
  writer_user_id = COALESCE(
    (SELECT c.sender_user_id FROM e2ee_mls_commits c
     JOIN e2ee_project_groups g ON g.project_id = c.project_id
     WHERE c.project_id = e2ee_key_archives.project_id
       AND c.epoch = e2ee_key_archives.key_epoch - g.key_epoch_base - 1),
    (SELECT p.user_id FROM projects p WHERE p.id = e2ee_key_archives.project_id)
  ),
  stored_bytes = 1024 + length(envelope) + COALESCE(
    (SELECT length(c.message) FROM e2ee_mls_commits c
     JOIN e2ee_project_groups g ON g.project_id = c.project_id
     WHERE c.project_id = e2ee_key_archives.project_id
       AND c.epoch = e2ee_key_archives.key_epoch - g.key_epoch_base - 1),
    0
  )
WHERE NOT EXISTS (
  SELECT 1 FROM account_erasure_requests erasure
  JOIN projects ON projects.user_id = erasure.user_id
  WHERE projects.id = e2ee_key_archives.project_id
);

CREATE INDEX e2ee_key_archives_writer
  ON e2ee_key_archives(writer_user_id, stored_bytes)
  WHERE writer_user_id IS NOT NULL;
