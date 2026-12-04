-- Keep accounting with the storage owner and track the actor independently.
-- NULL covers in-flight sessions from an earlier Worker during rollout.
ALTER TABLE upload_sessions ADD COLUMN initiator_user_id TEXT;
ALTER TABLE upload_sessions ADD COLUMN initiator_membership_event_id INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_upload_sessions_initiator
  ON upload_sessions(initiator_user_id, expires_at);

-- A change to a grant invalidates uploads from that grant, even when the
-- same user becomes an editor again. Membership and audit-event mutations
-- remain unchanged so D1's trigger-inclusive row counts stay compatible.
CREATE INDEX idx_upload_membership_events
  ON project_access_events(project_id, subject_user_id, id)
  WHERE event_type IN ('member-removed', 'member-role-changed', 'invitation-accepted');

CREATE VIEW artifact_upload_membership_events AS
SELECT id, project_id, subject_user_id
FROM project_access_events
WHERE event_type IN ('member-removed', 'member-role-changed', 'invitation-accepted')
  AND (event_type <> 'member-role-changed' OR previous_role IS NOT next_role);

CREATE VIEW revoked_collaborator_upload_sessions AS
SELECT s.id
FROM upload_sessions s
WHERE s.initiator_user_id <> s.owner_user_id
  AND (
    NOT EXISTS (SELECT 1 FROM project_members m
                WHERE m.project_id = s.project_id
                  AND m.user_id = s.initiator_user_id AND m.role = 'editor')
    OR EXISTS (SELECT 1 FROM artifact_upload_membership_events e
               WHERE e.project_id = s.project_id AND e.subject_user_id = s.initiator_user_id
                 AND e.id > s.initiator_membership_event_id)
  );

-- Capture the grant in the upload insert's own transaction. Only this
-- insert's change count includes the snapshot write.
CREATE TRIGGER artifact_upload_capture_membership
AFTER INSERT ON upload_sessions
WHEN NEW.initiator_user_id <> NEW.owner_user_id
BEGIN
  UPDATE upload_sessions
  SET initiator_membership_event_id = COALESCE(
    (SELECT MAX(e.id) FROM artifact_upload_membership_events e
     WHERE e.project_id = NEW.project_id AND e.subject_user_id = NEW.initiator_user_id),
    0)
  WHERE id = NEW.id;
END;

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
       AND expires_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       AND NOT EXISTS (SELECT 1 FROM revoked_collaborator_upload_sessions r
                      WHERE r.id = upload_sessions.id)) >= 4
    OR (SELECT COUNT(*) FROM upload_sessions
        WHERE owner_user_id = NEW.owner_user_id
          AND project_id = NEW.project_id
          AND initiator_user_id IS NOT owner_user_id) >= 8
    OR (SELECT COUNT(*) FROM upload_sessions
        WHERE owner_user_id = NEW.owner_user_id
          AND initiator_user_id IS NOT owner_user_id) >= 12;
END;
