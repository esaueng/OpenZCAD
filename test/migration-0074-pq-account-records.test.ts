/**
 * Migration 0074 rebuilds three tables to widen their signature checks
 * (ADR-024 stage (b), wave 3A). A rebuild drops and renames tables, so this
 * pins what it must not change: every row, column, foreign key, index and
 * trigger, and the triggers' and cascades' behaviour on the rebuilt tables.
 */
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { databaseBefore } from './support/e2ee-documents';

const REBUILT = [
  'e2ee_device_list_entries',
  'e2ee_contact_entries',
  'e2ee_revocation_cutoffs'
] as const;
const ADDED = [
  'e2ee_pq_public_keys',
  'e2ee_pq_key_announcements',
  'block_erasing_e2ee_pq_public_key_insert',
  'block_erasing_e2ee_pq_key_announcement_insert',
  'block_erasing_e2ee_pq_key_announcement_update'
];
const NOW = '2026-12-01T00:00:00.000Z';
const V1 = 'S'.repeat(87);
const HYBRID = 'H'.repeat(4499);

const migration0074 = readFileSync(
  new URL(
    '../apps/web/migrations/0074_e2ee_pq_account_records.sql',
    import.meta.url
  ),
  'utf8'
);

const hex = (n: number) => n.toString(16).padStart(64, '0');

/** Two accounts, one with a replaced identity, rows in every rebuilt table. */
function seeded(): DatabaseSync {
  const db = databaseBefore(74);
  const insert = (sql: string, ...values: (string | number)[]) =>
    db.prepare(sql).run(...values);
  for (const user of ['user_a', 'user_b']) {
    insert(
      'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)',
      user,
      NOW
    );
  }
  for (const [user, generation] of [
    ['user_a', 1],
    ['user_a', 2],
    ['user_b', 1]
  ] as const) {
    insert(
      `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
       VALUES (?, ?, ?, ?)`,
      user,
      generation,
      `key_${user}_${generation}_`.padEnd(87, 'k'),
      NOW
    );
  }
  let n = 0;
  const entries: [string, number, number][] = [
    ['user_a', 1, 0],
    ['user_a', 1, 1],
    ['user_a', 1, 2],
    ['user_a', 2, 0],
    ['user_b', 1, 0],
    ['user_b', 1, 1]
  ];
  for (const [user, generation, sequence] of entries) {
    n += 1;
    insert(
      `INSERT INTO e2ee_device_list_entries
         (user_id, generation, sequence, entry, signature, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      user,
      generation,
      sequence,
      `entry_${n}`,
      V1.slice(0, 86) + String(n % 10),
      hex(n),
      `${NOW}#${n}`
    );
  }
  for (const [user, generation, sequence] of [
    ['user_a', 1, 0],
    ['user_a', 1, 1],
    ['user_a', 2, 0],
    ['user_b', 1, 0]
  ] as const) {
    n += 1;
    insert(
      `INSERT INTO e2ee_contact_entries
         (user_id, generation, sequence, entry, signature, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      user,
      generation,
      sequence,
      `T1pL_contact_${n}`,
      V1.slice(0, 86) + String(n % 10),
      hex(n),
      `${NOW}#${n}`
    );
  }
  for (const [user, generation, sequence] of [
    ['user_a', 1, 1],
    ['user_a', 1, 2],
    ['user_b', 1, 1]
  ] as const) {
    n += 1;
    insert(
      `INSERT INTO e2ee_revocation_cutoffs
         (user_id, generation, entry_sequence, entry_hash, statement, signature,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      user,
      generation,
      sequence,
      hex(n),
      `statement_${n}`,
      V1.slice(0, 86) + String(n % 10),
      `${NOW}#${n}`,
      `${NOW}#${n}u`
    );
  }
  return db;
}

const all = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

/** Everything the migration must keep, per rebuilt table and schema-wide. */
function snapshot(db: DatabaseSync) {
  const table = (name: (typeof REBUILT)[number]) => ({
    rows: all(db, `SELECT * FROM ${name} ORDER BY 1, 2, 3`),
    columns: all(db, `PRAGMA table_info(${name})`),
    foreignKeys: all(db, `PRAGMA foreign_key_list(${name})`),
    indexes: all(db, `PRAGMA index_list(${name})`).map((index) => ({
      ...index,
      columns: all(db, `PRAGMA index_info(${String(index.name)})`)
    }))
  });
  const tables = {
    e2ee_device_list_entries: table('e2ee_device_list_entries'),
    e2ee_contact_entries: table('e2ee_contact_entries'),
    e2ee_revocation_cutoffs: table('e2ee_revocation_cutoffs')
  } satisfies Record<(typeof REBUILT)[number], unknown>;
  // Every schema object but the rebuilt tables' own CREATE TABLE text,
  // which changes in its signature check only (asserted below), with
  // whitespace normalised: a trigger recreated with the same meaning but
  // other line breaks is the same trigger.
  const objects = (
    all(
      db,
      `SELECT type, name, tbl_name, sql FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
    ) as { type: string; name: string; tbl_name: string; sql: string | null }[]
  )
    .filter(
      (object) =>
        !(
          object.type === 'table' &&
          (REBUILT as readonly string[]).includes(object.name)
        )
    )
    .map((object) => ({
      ...object,
      sql: object.sql
        ?.replace(/--[^\n]*/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    }));
  return { tables, objects };
}

describe('migration 0074 (post-quantum account records)', () => {
  it('keeps every row, column, foreign key, index and trigger of the three rebuilt tables', () => {
    const db = seeded();
    const before = snapshot(db);
    expect(before.tables.e2ee_device_list_entries.rows).toHaveLength(6);
    expect(before.tables.e2ee_contact_entries.rows).toHaveLength(4);
    expect(before.tables.e2ee_revocation_cutoffs.rows).toHaveLength(3);
    // The triggers the rebuild must recreate exist before it.
    const triggersOn = (s: typeof before) =>
      s.objects
        .filter(
          (o) =>
            o.type === 'trigger' &&
            (REBUILT as readonly string[]).includes(o.tbl_name)
        )
        .map((o) => o.name)
        .sort();
    expect(triggersOn(before)).toEqual([
      'block_erasing_e2ee_contact_entry_insert',
      'block_erasing_e2ee_revocation_cutoff_insert',
      'block_erasing_e2ee_revocation_cutoff_update',
      'e2ee_contact_entry_immutable'
    ]);

    db.exec(migration0074);
    const after = snapshot(db);

    expect(after.tables).toEqual(before.tables);
    expect(after.objects.filter((o) => !ADDED.includes(o.name))).toEqual(
      before.objects
    );
    expect(
      after.objects
        .filter((o) => ADDED.includes(o.name))
        .map((o) => o.name)
        .sort()
    ).toEqual([...ADDED].sort());
    expect(all(db, 'PRAGMA foreign_key_check')).toEqual([]);
    expect(all(db, 'PRAGMA integrity_check')).toEqual([
      { integrity_check: 'ok' }
    ]);
    // No table is left behind under its temporary name.
    expect(
      all(db, `SELECT name FROM sqlite_master WHERE name LIKE '%_rebuilt'`)
    ).toEqual([]);
  });

  it('widens only the signature check: 87 or 4499 characters, nothing else', () => {
    const db = seeded();
    db.exec(migration0074);
    const attempts = {
      e2ee_device_list_entries: (signature: string, sequence: number) =>
        db
          .prepare(
            `INSERT INTO e2ee_device_list_entries
               (user_id, generation, sequence, entry, signature, entry_hash, created_at)
             VALUES ('user_b', 1, ?, 'e', ?, ?, ?)`
          )
          .run(sequence, signature, hex(900 + sequence), NOW),
      e2ee_contact_entries: (signature: string, sequence: number) =>
        db
          .prepare(
            `INSERT INTO e2ee_contact_entries
               (user_id, generation, sequence, entry, signature, entry_hash, created_at)
             VALUES ('user_b', 1, ?, 'c', ?, ?, ?)`
          )
          .run(sequence, signature, hex(900 + sequence), NOW),
      e2ee_revocation_cutoffs: (signature: string, sequence: number) =>
        db
          .prepare(
            `INSERT INTO e2ee_revocation_cutoffs
               (user_id, generation, entry_sequence, entry_hash, statement,
                signature, created_at, updated_at)
             VALUES ('user_b', 1, ?, ?, 's', ?, ?, ?)`
          )
          .run(sequence, hex(900 + sequence), signature, NOW, NOW)
    };
    for (const [table, attempt] of Object.entries(attempts)) {
      for (const bad of [
        'S'.repeat(86),
        'S'.repeat(88),
        'H'.repeat(4498),
        ''
      ]) {
        expect(() => attempt(bad, 20), `${table} ${bad.length}`).toThrow(
          /CHECK/
        );
      }
      attempt(V1, 21);
      attempt(HYBRID, 22);
    }
    // The other checks are as strict as before the rebuild.
    expect(() => attempts.e2ee_contact_entries(V1, 1024)).toThrow(/CHECK/);
    expect(() => attempts.e2ee_revocation_cutoffs(V1, 0)).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_device_list_entries
             (user_id, generation, sequence, entry, signature, entry_hash, created_at)
           VALUES ('user_b', 1, 30, 'e', ?, 'short', ?)`
        )
        .run(V1, NOW)
    ).toThrow(/CHECK/);
  });

  it('keeps the triggers and cascades working on the rebuilt tables', () => {
    const db = seeded();
    db.exec(migration0074);
    // Accepted contacts entries stay immutable.
    expect(() =>
      db.exec(`UPDATE e2ee_contact_entries SET created_at = 'x'`)
    ).toThrow(/E2EE_CONTACT_ENTRY_IMMUTABLE/);
    // An account being erased takes no new contacts entry or cutoff, and
    // its cutoffs cannot change.
    db.prepare(
      `INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at)
       VALUES ('user_b', 'all', 1, 1)`
    ).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_contact_entries
             (user_id, generation, sequence, entry, signature, entry_hash, created_at)
           VALUES ('user_b', 1, 5, 'c', ?, ?, ?)`
        )
        .run(V1, hex(950), NOW)
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_revocation_cutoffs
             (user_id, generation, entry_sequence, entry_hash, statement,
              signature, created_at, updated_at)
           VALUES ('user_b', 1, 5, ?, 's', ?, ?, ?)`
        )
        .run(hex(951), V1, NOW, NOW)
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    expect(() =>
      db.exec(
        `UPDATE e2ee_revocation_cutoffs SET updated_at = 'x' WHERE user_id = 'user_b'`
      )
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_pq_key_announcements
             (user_id, generation, device_id, statement, signature,
              ml_dsa_key_hash, ml_kem_key_hash, created_at)
           VALUES ('user_b', 1, 'dev', 's', ?, ?, ?, ?)`
        )
        .run(V1, hex(1), hex(2), NOW)
    ).toThrow(/ACCOUNT_ERASURE_IN_PROGRESS/);
    db.exec(`DELETE FROM account_erasure_requests`);

    const count = (table: string, user: string) =>
      (
        db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
          .get(user) as { n: number }
      ).n;
    // Removing an identity takes its device list and contacts list with it.
    db.exec(
      `DELETE FROM e2ee_identities WHERE user_id = 'user_a' AND generation = 2`
    );
    expect(count('e2ee_device_list_entries', 'user_a')).toBe(3);
    expect(count('e2ee_contact_entries', 'user_a')).toBe(2);
    // Removing a user takes everything, the cutoffs included.
    db.exec(`DELETE FROM users WHERE id = 'user_b'`);
    for (const table of REBUILT) expect(count(table, 'user_b')).toBe(0);
    expect(count('e2ee_revocation_cutoffs', 'user_a')).toBe(2);
  });
});
