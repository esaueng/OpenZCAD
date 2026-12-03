-- A profile deletion retained owned projects but erased user_settings, the
-- only row carrying collaboration.enabled. Authorization deliberately treats
-- missing settings as enabled for active accounts that never visited Settings,
-- so retained plaintext memberships, invitations and share links became live
-- again after an owner deleted a profile with sharing disabled.
--
-- Current Workers retire these capabilities in the profile-deletion batch.
-- Retire any rows left by older Workers too. A NULL email identifies the
-- minimal anonymous ownership record left by profile deletion; active accounts
-- with no settings row keep the default-on behavior. Encrypted projects use
-- their signed membership and link revocation model and are not changed here.

-- Migrations are applied before the new Worker is deployed. Keep an old Worker
-- safe in that interval too: its final profile batch changes the retained user
-- from an email-bearing profile to the anonymous ownership row. The new Worker
-- also deletes these capabilities explicitly, so independent Worker and D1
-- rollouts are safe in either order.
CREATE TRIGGER IF NOT EXISTS revoke_plaintext_sharing_after_profile_delete
AFTER UPDATE OF email ON users
WHEN OLD.email IS NOT NULL AND NEW.email IS NULL
BEGIN
  UPDATE project_access_events
  SET invitation_id = NULL
  WHERE invitation_id IN (
    SELECT i.id
    FROM project_invitations i
    JOIN projects p ON p.id = i.project_id
    WHERE p.user_id = NEW.id AND p.storage_format = 1
  );

  DELETE FROM project_invitations
  WHERE project_id IN (
    SELECT id FROM projects
    WHERE user_id = NEW.id AND storage_format = 1
  );

  UPDATE project_access_events
  SET share_link_id = NULL
  WHERE share_link_id IN (
    SELECT l.id
    FROM project_share_links l
    JOIN projects p ON p.id = l.project_id
    WHERE p.user_id = NEW.id AND p.storage_format = 1
  );

  DELETE FROM project_share_links
  WHERE project_id IN (
    SELECT id FROM projects
    WHERE user_id = NEW.id AND storage_format = 1
  );

  DELETE FROM project_members
  WHERE project_id IN (
    SELECT id FROM projects
    WHERE user_id = NEW.id AND storage_format = 1
  );
END;

UPDATE project_access_events
SET invitation_id = NULL
WHERE invitation_id IN (
  SELECT i.id
  FROM project_invitations i
  JOIN projects p ON p.id = i.project_id
  JOIN users owner ON owner.id = p.user_id
  WHERE owner.email IS NULL AND p.storage_format = 1
);

DELETE FROM project_invitations
WHERE project_id IN (
  SELECT p.id
  FROM projects p
  JOIN users owner ON owner.id = p.user_id
  WHERE owner.email IS NULL AND p.storage_format = 1
);

UPDATE project_access_events
SET share_link_id = NULL
WHERE share_link_id IN (
  SELECT l.id
  FROM project_share_links l
  JOIN projects p ON p.id = l.project_id
  JOIN users owner ON owner.id = p.user_id
  WHERE owner.email IS NULL AND p.storage_format = 1
);

DELETE FROM project_share_links
WHERE project_id IN (
  SELECT p.id
  FROM projects p
  JOIN users owner ON owner.id = p.user_id
  WHERE owner.email IS NULL AND p.storage_format = 1
);

DELETE FROM project_members
WHERE project_id IN (
  SELECT p.id
  FROM projects p
  JOIN users owner ON owner.id = p.user_id
  WHERE owner.email IS NULL AND p.storage_format = 1
);
