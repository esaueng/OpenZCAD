-- A thread on another account's plaintext project kept the name of whoever
-- resolved it after that account deleted all its cloud data: the row held a
-- name and nothing to find it by. It now also holds the account id, and both
-- go with the account. The thread stays resolved.

ALTER TABLE project_comments ADD COLUMN resolved_by_user_id TEXT;

CREATE INDEX project_comments_by_resolver
  ON project_comments (resolved_by_user_id)
  WHERE resolved_by_user_id IS NOT NULL;

-- A project being encrypted still holds its comments until they are purged.
-- Writing or resolving one there is refused as before, but erasing its
-- resolver is not, nor is a deleted share link leaving its comments
-- (share_link_id, ON DELETE SET NULL): refusing that failed every "Delete
-- all cloud data" by an owner with such a comment.
DROP TRIGGER block_comment_update_unless_plaintext;
CREATE TRIGGER block_comment_update_unless_plaintext
BEFORE UPDATE OF id, project_id, parent_id, author_user_id, author_name,
  body_text, anchor_json, created_at, resolved_at
  ON project_comments
WHEN COALESCE(
  (SELECT storage_format FROM projects WHERE id = NEW.project_id), 1
) != 1
BEGIN
  SELECT RAISE(ABORT, 'COMMENTS_PROJECT_NOT_PLAINTEXT');
END;

-- Stored names: a member's name is their email up to the "@". Each is given
-- to the one account that has or had access to the project (or wrote the
-- thread) under that name.
UPDATE project_comments
SET resolved_by_user_id = (
  SELECT CASE WHEN COUNT(*) = 1 THEN MIN(u.id) END
  FROM users u
  WHERE substr(u.email, 1, instr(u.email, '@') - 1)
        = project_comments.resolved_by_name
    AND u.id IN (
      SELECT p.user_id FROM projects p
      WHERE p.id = project_comments.project_id
      UNION ALL
      SELECT m.user_id FROM project_members m
      WHERE m.project_id = project_comments.project_id
      UNION ALL
      SELECT e.subject_user_id FROM project_access_events e
      WHERE e.project_id = project_comments.project_id
        AND e.subject_user_id IS NOT NULL
      UNION ALL
      SELECT project_comments.author_user_id
      WHERE project_comments.author_user_id IS NOT NULL
    )
)
WHERE resolved_by_name IS NOT NULL;

-- The rest match no account (it was deleted) or several, so no erasure could
-- ever find them. They are cleared: the app shows "Resolved by a member".
UPDATE project_comments SET resolved_by_name = NULL
WHERE resolved_by_name IS NOT NULL AND resolved_by_user_id IS NULL;

-- "Delete all cloud data" deletes the users row; a deleted profile keeps it,
-- and its name. A trigger, so a Worker from before this migration (it runs
-- until the deploy that follows, or after a rollback) erases the name too.
CREATE TRIGGER clear_deleted_comment_resolver
AFTER DELETE ON users
BEGIN
  UPDATE project_comments
  SET resolved_by_name = NULL, resolved_by_user_id = NULL
  WHERE resolved_by_user_id = OLD.id;
END;

-- The name and the account are stored together or not at all. That older
-- Worker writes the name alone, over no account or the previous resolver's;
-- such a name is not kept.
CREATE TRIGGER project_comment_resolver_paired
AFTER UPDATE OF resolved_by_name ON project_comments
WHEN (NEW.resolved_by_name IS NULL) != (NEW.resolved_by_user_id IS NULL)
  OR (NEW.resolved_by_name IS NOT OLD.resolved_by_name
      AND NEW.resolved_by_user_id IS OLD.resolved_by_user_id)
BEGIN
  UPDATE project_comments
  SET resolved_by_name = NULL, resolved_by_user_id = NULL
  WHERE id = NEW.id;
END;
