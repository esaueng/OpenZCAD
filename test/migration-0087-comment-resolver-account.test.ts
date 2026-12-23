import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = new URL('../apps/web/migrations/', import.meta.url);
const TARGET = '0087_comment_resolver_account.sql';

function databaseBeforeTarget(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql') && name < TARGET)
    .sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  return db;
}

describe('migration 0087 comment resolver account', () => {
  it('gives each stored name to its account and clears the rest', () => {
    const db = databaseBeforeTarget();
    for (const [id, email] of [
      ['user_owner', 'olive@example.com'],
      ['user_editor', 'ed@example.com'],
      ['user_removed', 'rey@example.com'],
      ['user_author', 'ann@example.com'],
      ['user_twin_a', 'sam@example.com'],
      ['user_twin_b', 'sam@example.org'],
      // Its email went with its profile.
      ['user_profile_deleted', null],
      // Only ever had access to another project.
      ['user_other_owner', 'zoe@example.com'],
      ['user_other_member', 'kim@example.com'],
      ['user_other_removed', 'lee@example.com']
    ] as const) {
      db.prepare(
        'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
      ).run(id, email, '2026-12-22');
    }
    for (const id of ['project_plain', 'project_encrypting']) {
      db.prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, storage_format)
         VALUES (?, 'user_owner', 'A', '{}', '2026-12-22', 1)`
      ).run(id);
      for (const member of [
        'user_editor',
        'user_twin_a',
        'user_twin_b',
        'user_profile_deleted'
      ]) {
        db.prepare(
          `INSERT INTO project_members
             (project_id, user_id, role, added_by_user_id, created_at, updated_at)
           VALUES (?, ?, 'editor', 'user_owner', 1, 1)`
        ).run(id, member);
      }
      db.prepare(
        `INSERT INTO project_access_events
           (project_id, actor_user_id, subject_user_id, event_type,
            previous_role, created_at)
         VALUES (?, 'user_owner', 'user_removed', 'member-removed', 'editor', 1)`
      ).run(id);
    }
    db.exec(`
      INSERT INTO projects
          (id, user_id, name, document_json, updated_at, storage_format)
        VALUES ('project_other', 'user_other_owner', 'B', '{}', '2026-12-22', 1);
      INSERT INTO project_members
          (project_id, user_id, role, added_by_user_id, created_at, updated_at)
        VALUES ('project_other', 'user_other_member', 'editor',
                'user_other_owner', 1, 1);
      INSERT INTO project_access_events
          (project_id, actor_user_id, subject_user_id, event_type,
           previous_role, created_at)
        VALUES ('project_other', 'user_other_owner', 'user_other_removed',
                'member-removed', 'editor', 1);
    `);
    const resolvers = {
      olive: 'user_owner',
      ed: 'user_editor',
      rey: 'user_removed',
      ann: 'user_author',
      sam: null,
      gone: null,
      zoe: null,
      kim: null,
      lee: null
    };
    const thread = db.prepare(
      `INSERT INTO project_comments
         (id, project_id, author_user_id, author_name, body_text, anchor_json,
          created_at, resolved_at, resolved_by_name)
       VALUES (?, ?, 'user_author', 'ann', 'Thicker', '{}', '2026-12-22', ?, ?)`
    );
    for (const id of ['project_plain', 'project_encrypting']) {
      for (const name of Object.keys(resolvers)) {
        thread.run(`${id}:${name}`, id, '2026-12-23', name);
      }
      thread.run(`${id}:open`, id, null, null);
    }
    db.exec(
      `UPDATE projects SET storage_format = 2 WHERE id = 'project_encrypting'`
    );

    db.exec(readFileSync(new URL(TARGET, MIGRATIONS), 'utf8'));

    for (const id of ['project_plain', 'project_encrypting']) {
      for (const [name, account] of Object.entries(resolvers)) {
        expect(
          db
            .prepare(
              `SELECT resolved_at, resolved_by_name, resolved_by_user_id
               FROM project_comments WHERE id = ?`
            )
            .get(`${id}:${name}`),
          `${id} ${name}`
        ).toEqual({
          resolved_at: '2026-12-23',
          resolved_by_name: account && name,
          resolved_by_user_id: account
        });
      }
    }
    // Comments on an encrypted project still cannot be written or resolved.
    for (const column of [
      'id',
      'project_id',
      'parent_id',
      'author_user_id',
      'author_name',
      'body_text',
      'anchor_json',
      'created_at',
      'resolved_at'
    ]) {
      const sql = (project: string) =>
        `UPDATE project_comments SET ${column} = ${column}
         WHERE project_id = '${project}'`;
      expect(() => db.exec(sql('project_encrypting')), column).toThrow(
        /COMMENTS_PROJECT_NOT_PLAINTEXT/
      );
      db.exec(sql('project_plain'));
    }
  });

  it('lets a comment outlive its share link while its project is encrypted', () => {
    const db = databaseBeforeTarget();
    db.exec(`
      INSERT INTO users (id, email, created_at)
        VALUES ('user_owner', 'olive@example.com', '2026-12-22');
      INSERT INTO projects
          (id, user_id, name, document_json, updated_at, storage_format)
        VALUES ('project_a', 'user_owner', 'A', '{}', '2026-12-22', 1);
      INSERT INTO project_share_links
          (id, project_id, mode, token_hash, created_by_user_id, created_at)
        VALUES ('link_a', 'project_a', 'view', 'hash', 'user_owner', 1);
      INSERT INTO project_comments
          (id, project_id, author_name, body_text, anchor_json, created_at,
           share_link_id)
        VALUES ('cmt_a', 'project_a', 'Visitor', 'Thicker', '{}', '2026-12-22',
                'link_a');
      UPDATE projects SET storage_format = 2 WHERE id = 'project_a';
    `);
    // Deleting the owner's cloud data deletes the link first, which failed.
    const deleteLink = `DELETE FROM project_share_links WHERE id = 'link_a'`;
    expect(() => db.exec(deleteLink)).toThrow(/COMMENTS_PROJECT_NOT_PLAINTEXT/);

    db.exec(readFileSync(new URL(TARGET, MIGRATIONS), 'utf8'));
    db.exec(deleteLink);
    expect(
      db.prepare('SELECT share_link_id FROM project_comments').all()
    ).toEqual([{ share_link_id: null }]);
  });
});
