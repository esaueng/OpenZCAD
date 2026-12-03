import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';

const MIGRATIONS = new URL('../apps/web/migrations/', import.meta.url);
const TARGET = '0072_profile_deletion_sharing_revocation.sql';

function databaseBeforeTarget(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql') && name < TARGET)
    .sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  return db;
}

describe('migration 0072 profile-deletion sharing revocation', () => {
  it('retires capabilities for deleted profiles without changing active defaults', () => {
    const db = databaseBeforeTarget();
    const deletedOwner = toUserId('user_deleted_profile');
    const activeOwner = toUserId('user_active_without_settings');
    const member = toUserId('user_migration_member');
    for (const [userId, email] of [
      [deletedOwner, null],
      [activeOwner, 'active@example.com'],
      [member, 'member@example.com']
    ] as const) {
      db.prepare(
        'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
      ).run(userId, email, '2026-12-02T00:00:00.000Z');
    }
    const insertProject = db.prepare(
      `INSERT INTO projects
         (id, user_id, name, document_json, updated_at, storage_format)
       VALUES (?, ?, ?, ?, '2026-12-02T00:00:00.000Z', 1)`
    );
    for (const [projectId, owner, name] of [
      ['project_deleted_profile', deletedOwner, 'Deleted profile'],
      ['project_active_profile', activeOwner, 'Active profile']
    ] as const) {
      insertProject.run(
        projectId,
        owner,
        name,
        JSON.stringify({
          ...createProjectDocument(name, owner),
          projectId
        })
      );
      db.prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'viewer', ?, 1, 1)`
      ).run(projectId, member, owner);
      db.prepare(
        `INSERT INTO project_invitations
           (id, project_id, email, role, token_hash, invited_by_user_id,
            created_at, expires_at)
         VALUES (?, ?, 'member@example.com', 'viewer', ?, ?, 1, 100)`
      ).run(
        `invite_${projectId}`,
        projectId,
        `invite_hash_${projectId}`,
        owner
      );
      db.prepare(
        `INSERT INTO project_share_links
           (id, project_id, mode, token_hash, created_by_user_id, created_at)
         VALUES (?, ?, 'view', ?, ?, 1)`
      ).run(`link_${projectId}`, projectId, `link_hash_${projectId}`, owner);
    }
    db.prepare(
      `INSERT INTO projects
         (id, user_id, name, document_json, updated_at, storage_format)
       VALUES ('project_deleted_encrypted', ?, 'Encrypted', '{}',
               '2026-12-02T00:00:00.000Z', 2)`
    ).run(deletedOwner);
    db.prepare(
      `INSERT INTO project_members
         (project_id, user_id, role, added_by_user_id, created_at, updated_at)
       VALUES ('project_deleted_encrypted', ?, 'viewer', ?, 1, 1)`
    ).run(member, deletedOwner);

    db.exec(readFileSync(new URL(TARGET, MIGRATIONS), 'utf8'));

    const counts = (projectId: string) => ({
      members: db
        .prepare(
          'SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?'
        )
        .get(projectId),
      invitations: db
        .prepare(
          'SELECT COUNT(*) AS n FROM project_invitations WHERE project_id = ?'
        )
        .get(projectId),
      links: db
        .prepare(
          'SELECT COUNT(*) AS n FROM project_share_links WHERE project_id = ?'
        )
        .get(projectId)
    });
    expect(counts('project_deleted_profile')).toEqual({
      members: { n: 0 },
      invitations: { n: 0 },
      links: { n: 0 }
    });
    expect(counts('project_active_profile')).toEqual({
      members: { n: 1 },
      invitations: { n: 1 },
      links: { n: 1 }
    });
    expect(counts('project_deleted_encrypted').members).toEqual({ n: 1 });

    // The trigger protects the deployment interval after D1 migration 0072
    // but before the Worker-side cleanup is live.
    db.prepare('UPDATE users SET email = NULL WHERE id = ?').run(activeOwner);
    expect(counts('project_active_profile')).toEqual({
      members: { n: 0 },
      invitations: { n: 0 },
      links: { n: 0 }
    });
  });
});
