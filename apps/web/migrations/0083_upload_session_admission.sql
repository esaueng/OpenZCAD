-- Keep accounting with the storage owner and track the actor independently.
-- NULL covers in-flight sessions from an earlier Worker during rollout.
ALTER TABLE upload_sessions ADD COLUMN initiator_user_id TEXT;

CREATE INDEX idx_upload_sessions_initiator
  ON upload_sessions(initiator_user_id, expires_at);

CREATE TRIGGER artifact_upload_collaborator_before_insert
BEFORE INSERT ON upload_sessions
WHEN NEW.initiator_user_id <> NEW.owner_user_id
BEGIN
  -- Four per actor across all owners, eight collaborators' sessions per
  -- project, and twelve per owner. The existing owner-wide cap is sixteen.
  SELECT RAISE(ABORT, 'artifact_upload_collaborator_limit')
  WHERE
    (SELECT COUNT(*) FROM upload_sessions
     WHERE initiator_user_id = NEW.initiator_user_id
       AND initiator_user_id <> owner_user_id
       AND expires_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) >= 4
    OR (SELECT COUNT(*) FROM upload_sessions
        WHERE owner_user_id = NEW.owner_user_id
          AND project_id = NEW.project_id
          AND initiator_user_id IS NOT owner_user_id) >= 8
    OR (SELECT COUNT(*) FROM upload_sessions
        WHERE owner_user_id = NEW.owner_user_id
          AND initiator_user_id IS NOT owner_user_id) >= 12;
END;

-- Expire the session in the same transaction as edit revocation. The existing
-- R2-first sweeper (or the next create for this owner) releases reservations.
CREATE TRIGGER artifact_upload_member_removed
AFTER DELETE ON project_members
WHEN OLD.role = 'editor'
BEGIN
  UPDATE upload_sessions SET expires_at = '1970-01-01T00:00:00.000Z'
  WHERE project_id = OLD.project_id AND initiator_user_id = OLD.user_id
    AND owner_user_id <> OLD.user_id
    AND expires_at > '1970-01-01T00:00:00.000Z'
    AND NOT EXISTS (SELECT 1 FROM account_erasure_requests
                    WHERE user_id = upload_sessions.owner_user_id);
END;

CREATE TRIGGER artifact_upload_member_downgraded
AFTER UPDATE OF role ON project_members
WHEN OLD.role = 'editor' AND NEW.role <> 'editor'
BEGIN
  UPDATE upload_sessions SET expires_at = '1970-01-01T00:00:00.000Z'
  WHERE project_id = OLD.project_id AND initiator_user_id = OLD.user_id
    AND owner_user_id <> OLD.user_id
    AND expires_at > '1970-01-01T00:00:00.000Z'
    AND NOT EXISTS (SELECT 1 FROM account_erasure_requests
                    WHERE user_id = upload_sessions.owner_user_id);
END;
