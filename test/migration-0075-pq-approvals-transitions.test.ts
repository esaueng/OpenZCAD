/**
 * Migration 0075 rebuilds `e2ee_key_wraps` and `e2ee_device_approvals` and
 * adds two columns to `e2ee_identities` (ADR-024 stage (b), wave 6A). A
 * rebuild drops and renames tables, so this pins what it must not change:
 * every row, column, foreign key, index and trigger, the cascades that run
 * through the rebuilt tables, and that the new checks are exactly as wide as
 * the formats need.
 */
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { databaseBefore } from './support/e2ee-documents';

const REBUILT = ['e2ee_key_wraps', 'e2ee_device_approvals'] as const;
const ALTERED = 'e2ee_identities';
const NOW = '2026-12-03T00:00:00.000Z';
const LATER = '2026-12-04T00:00:00.000Z';
const V1 = 'S'.repeat(87);
const HYBRID = 'H'.repeat(4499);
const ML_KEM = 'K'.repeat(1579);
const ML_DSA = 'D'.repeat(2603);

const migration0075 = readFileSync(
  new URL(
    '../apps/web/migrations/0075_e2ee_pq_approvals_transitions.sql',
    import.meta.url
  ),
  'utf8'
);

/** Two accounts, one with a replaced identity, rows in every touched table. */
function seeded(): DatabaseSync {
  const db = databaseBefore(75);
  const insert = (sql: string, ...values: (string | number | null)[]) =>
    db.prepare(sql).run(...values);
  for (const user of ['user_a', 'user_b']) {
    insert(
      'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)',
      user,
      NOW
    );
  }
  for (const [user, generation, transition] of [
    ['user_a', 1, null],
    ['user_a', 2, 'T'],
    ['user_b', 1, null]
  ] as const) {
    insert(
      `INSERT INTO e2ee_identities
         (user_id, generation, identity_key, transition_statement,
          transition_signature, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      user,
      generation,
      `key_${user}_${generation}_`.padEnd(87, 'k'),
      transition && `${transition}statement`,
      transition && V1,
      NOW
    );
    insert(
      `INSERT INTO e2ee_device_list_entries
         (user_id, generation, sequence, entry, signature, entry_hash, created_at)
       VALUES (?, ?, 0, ?, ?, ?, ?)`,
      user,
      generation,
      `entry_${user}_${generation}`,
      V1,
      `${user}${generation}`.padEnd(64, '0'),
      NOW
    );
  }
  let n = 0;
  for (const [user, generation, purpose, target] of [
    ['user_a', 1, 'account-key', 'dev_1'],
    ['user_a', 2, 'account-key', 'dev_1'],
    ['user_a', 2, 'account-key', 'rk_1'],
    ['user_a', 2, 'identity-key', 'rk_1'],
    ['user_a', 2, 'unlock-target-key', 'rk_1'],
    ['user_a', 2, 'encryption-key', 'current'],
    ['user_a', 2, 'account-key-approval', 'dev_2'],
    ['user_b', 1, 'account-key', 'dev_9']
  ] as const) {
    n += 1;
    insert(
      `INSERT INTO e2ee_key_wraps
         (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      user,
      generation,
      purpose,
      target,
      n % 3,
      `wrapped_${n}`,
      `${NOW}#${n}`
    );
  }
  for (const [id, user, state, grant] of [
    ['apr_1', 'user_a', 'requested', false],
    ['apr_2', 'user_a', 'completed', true],
    ['apr_3', 'user_b', 'revealed', false]
  ] as const) {
    n += 1;
    insert(
      `INSERT INTO e2ee_device_approvals
         (id, user_id, device_id, label, signing_key, unlock_key, commitment,
          approver_key, approver_nonce, device_nonce, grant_statement,
          grant_signature, state, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      user,
      `dev_${n}`,
      `Device ${n}`,
      'g'.repeat(87),
      'u'.repeat(87),
      'c'.repeat(43),
      state === 'requested' ? null : 'a'.repeat(87),
      state === 'requested' ? null : 'n'.repeat(43),
      state === 'requested' ? null : 'm'.repeat(43),
      grant ? `grant_${n}` : null,
      grant ? V1 : null,
      state,
      `${NOW}#${n}`,
      LATER
    );
  }
  return db;
}

const all = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

const normalized = (sql: string | null | undefined) =>
  sql
    ?.replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function tableState(db: DatabaseSync, table: string) {
  return {
    rows: all(db, `SELECT * FROM ${table} ORDER BY 1, 2, 3, 4`),
    columns: all(db, `PRAGMA table_info(${table})`),
    foreignKeys: all(db, `PRAGMA foreign_key_list(${table})`),
    indexes: all(db, `PRAGMA index_list(${table})`).map((index) => ({
      ...index,
      columns: all(db, `PRAGMA index_info(${String(index.name)})`)
    }))
  };
}

/** Everything the migration must keep, per touched table and schema-wide. */
function snapshot(db: DatabaseSync) {
  const tables = Object.fromEntries(
    [...REBUILT, ALTERED].map((table) => [table, tableState(db, table)])
  );
  // Every schema object but the touched tables' own CREATE TABLE text, with
  // whitespace normalised.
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
          ([...REBUILT, ALTERED] as string[]).includes(object.name)
        )
    )
    .map((object) => ({ ...object, sql: normalized(object.sql) }));
  return { tables, objects };
}

const tableSql = (db: DatabaseSync, table: string) =>
  normalized(
    (
      db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`
        )
        .get(table) as { sql: string }
    ).sql
  )!;

describe('migration 0075 (post-quantum approvals and transitions)', () => {
  it('keeps every row, column, foreign key, index and trigger', () => {
    const db = seeded();
    const before = snapshot(db);
    const keyWraps = before.tables.e2ee_key_wraps!;
    const approvals = before.tables.e2ee_device_approvals!;
    const identities = before.tables.e2ee_identities!;
    expect(keyWraps.rows).toHaveLength(8);
    expect(approvals.rows).toHaveLength(3);
    expect(identities.rows).toHaveLength(3);
    // Nothing else hangs off the rebuilt tables: no trigger is defined on
    // them and no table references them.
    expect(
      before.objects.filter(
        (o) =>
          o.type === 'trigger' &&
          (REBUILT as readonly string[]).includes(o.tbl_name)
      )
    ).toEqual([]);
    for (const object of before.objects) {
      for (const table of REBUILT) {
        expect(object.sql ?? '', object.name).not.toMatch(
          new RegExp(`REFERENCES ${table}\\b`)
        );
      }
    }
    const beforeOldSql = Object.fromEntries(
      [...REBUILT, ALTERED].map((table) => [table, tableSql(db, table)])
    );

    db.exec(migration0075);
    const after = snapshot(db);

    // The rebuilt wraps table keeps every row, column, key and index.
    expect(after.tables.e2ee_key_wraps).toEqual(keyWraps);
    // The approvals keep every row and column, with two new columns last.
    const afterApprovals = after.tables.e2ee_device_approvals!;
    expect(afterApprovals.rows).toEqual(
      approvals.rows.map((row) => ({
        ...row,
        ml_kem_key: null,
        ml_dsa_key: null
      }))
    );
    expect(afterApprovals.columns.slice(0, approvals.columns.length)).toEqual(
      approvals.columns
    );
    expect(
      afterApprovals.columns.slice(approvals.columns.length).map((c) => c.name)
    ).toEqual(['ml_kem_key', 'ml_dsa_key']);
    expect(afterApprovals.foreignKeys).toEqual(approvals.foreignKeys);
    expect(afterApprovals.indexes).toEqual(approvals.indexes);
    // The identities keep every row, key and index, with two new columns.
    const afterIdentities = after.tables.e2ee_identities!;
    expect(afterIdentities.rows).toEqual(
      identities.rows.map((row) => ({
        ...row,
        pq_transition_statement: null,
        pq_transition_signature: null
      }))
    );
    expect(
      afterIdentities.columns
        .slice(identities.columns.length)
        .map((c) => c.name)
    ).toEqual(['pq_transition_statement', 'pq_transition_signature']);
    expect(afterIdentities.foreignKeys).toEqual(identities.foreignKeys);
    expect(afterIdentities.indexes).toEqual(identities.indexes);
    // Every other object, every trigger included, is unchanged.
    expect(after.objects).toEqual(before.objects);
    // The table definitions change only where intended.
    // (SQLite quotes a renamed table's name.)
    expect(tableSql(db, 'e2ee_key_wraps')).toBe(
      beforeOldSql
        .e2ee_key_wraps!.replace(
          'CREATE TABLE e2ee_key_wraps',
          'CREATE TABLE "e2ee_key_wraps"'
        )
        .replace(
          "'identity-key', 'unlock-target-key'",
          "'identity-key', 'identity-pq-key', 'unlock-target-key'"
        )
    );
    // The approvals' definition widens the grant checks and gains the two
    // key columns, and keeps every other check.
    expect(tableSql(db, 'e2ee_device_approvals')).toBe(
      beforeOldSql
        .e2ee_device_approvals!.replace(
          'CREATE TABLE e2ee_device_approvals',
          'CREATE TABLE "e2ee_device_approvals"'
        )
        .replace(
          'CHECK (length(grant_statement) <= 512)',
          'CHECK (length(grant_statement) <= 683)'
        )
        .replace(
          'CHECK (length(grant_signature) <= 128)',
          'CHECK ( length(grant_signature) <= 128 OR length(grant_signature) = 4499 )'
        )
        .replace(
          /\s*\)$/,
          ', ml_kem_key TEXT CHECK (length(ml_kem_key) = 1579), ' +
            'ml_dsa_key TEXT CHECK (length(ml_dsa_key) = 2603), ' +
            'CHECK ((ml_kem_key IS NULL) = (ml_dsa_key IS NULL)) )'
        )
    );
    // The identities' definition gains the two columns (SQLite writes them
    // before the table constraints) and nothing else.
    expect(tableSql(db, 'e2ee_identities')).toBe(
      beforeOldSql.e2ee_identities!.replace(
        'created_at TEXT NOT NULL, PRIMARY KEY',
        'created_at TEXT NOT NULL, ' +
          'pq_transition_statement TEXT CHECK ' +
          '(length(pq_transition_statement) BETWEEN 1 AND 683), ' +
          'pq_transition_signature TEXT CHECK ( pq_transition_signature IS NULL ' +
          'OR (length(pq_transition_signature) = 4499 ' +
          'AND pq_transition_statement IS NOT NULL) ), PRIMARY KEY'
      )
    );
    expect(all(db, 'PRAGMA foreign_key_check')).toEqual([]);
    expect(all(db, 'PRAGMA integrity_check')).toEqual([
      { integrity_check: 'ok' }
    ]);
    expect(
      all(db, `SELECT name FROM sqlite_master WHERE name LIKE '%_rebuilt'`)
    ).toEqual([]);
  });

  it('allows identity-pq-key and nothing else new as a wrap purpose', () => {
    const db = seeded();
    db.exec(migration0075);
    const wrap = (purpose: string, target: string) =>
      db
        .prepare(
          `INSERT INTO e2ee_key_wraps
             (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
           VALUES ('user_b', 1, ?, ?, 0, 'w', ?)`
        )
        .run(purpose, target, NOW);
    wrap('identity-pq-key', 'rk_9');
    for (const bad of ['identity-pq', 'pq-key', 'Identity-pq-key', '']) {
      expect(() => wrap(bad, 'rk_9'), bad).toThrow(/CHECK/);
    }
    // The other checks are as strict as before the rebuild.
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_key_wraps
             (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
           VALUES ('user_b', 1, 'identity-key', 'rk_9', -1, 'w', ?)`
        )
        .run(NOW)
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_key_wraps
             (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
           VALUES ('user_b', 1, 'identity-key', 'rk_9', 0, ?, ?)`
        )
        .run('w'.repeat(8193), NOW)
    ).toThrow(/CHECK/);
    // A wrap still needs its identity generation.
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_key_wraps
             (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
           VALUES ('user_b', 7, 'identity-pq-key', 'rk_9', 0, 'w', ?)`
        )
        .run(NOW)
    ).toThrow(/FOREIGN KEY/);
  });

  it('takes a version 3 request and grant, and keeps the old checks', () => {
    const db = seeded();
    db.exec(migration0075);
    let n = 100;
    const approval = (fields: {
      mlKem?: string | null;
      mlDsa?: string | null;
      statement?: string | null;
      signature?: string | null;
    }) => {
      n += 1;
      db.prepare(
        `INSERT INTO e2ee_device_approvals
           (id, user_id, device_id, label, signing_key, unlock_key,
            grant_statement, grant_signature, state, created_at, expires_at,
            ml_kem_key, ml_dsa_key)
         VALUES (?, 'user_b', 'dev', 'L', ?, ?, ?, ?, 'requested', ?, ?, ?, ?)`
      ).run(
        `apr_${n}`,
        'g'.repeat(87),
        'u'.repeat(87),
        fields.statement ?? null,
        fields.signature ?? null,
        NOW,
        LATER,
        fields.mlKem ?? null,
        fields.mlDsa ?? null
      );
    };
    approval({ mlKem: ML_KEM, mlDsa: ML_DSA });
    approval({});
    approval({ statement: 's'.repeat(683), signature: HYBRID });
    approval({ statement: 's'.repeat(10), signature: V1 });
    for (const bad of [
      { mlKem: ML_KEM },
      { mlDsa: ML_DSA },
      { mlKem: ML_KEM.slice(1), mlDsa: ML_DSA },
      { mlKem: ML_KEM, mlDsa: `${ML_DSA}D` },
      { statement: 's'.repeat(684) },
      { signature: 'H'.repeat(4498) },
      { signature: 'H'.repeat(129) }
    ]) {
      expect(() => approval(bad), JSON.stringify(Object.keys(bad))).toThrow(
        /CHECK/
      );
    }
    // The approval goes with its user.
    db.exec(`DELETE FROM users WHERE id = 'user_b'`);
    expect(
      all(db, `SELECT id FROM e2ee_device_approvals WHERE user_id = 'user_b'`)
    ).toEqual([]);
  });

  it('stores a version 2 transition beside the version 1 columns', () => {
    const db = seeded();
    db.exec(migration0075);
    const identity = (
      generation: number,
      statement: string | null,
      signature: string | null
    ) =>
      db
        .prepare(
          `INSERT INTO e2ee_identities
             (user_id, generation, identity_key, pq_transition_statement,
              pq_transition_signature, created_at)
           VALUES ('user_b', ?, ?, ?, ?, ?)`
        )
        .run(generation, 'k'.repeat(87), statement, signature, NOW);
    identity(2, 's'.repeat(683), HYBRID);
    identity(3, null, null);
    expect(() => identity(4, 's'.repeat(684), HYBRID)).toThrow(/CHECK/);
    expect(() => identity(4, 's', 'H'.repeat(87))).toThrow(/CHECK/);
    expect(() => identity(4, null, HYBRID)).toThrow(/CHECK/);
    // The version 1 checks still hold.
    expect(() =>
      db
        .prepare(
          `INSERT INTO e2ee_identities
             (user_id, generation, identity_key, transition_signature, created_at)
           VALUES ('user_b', 5, ?, ?, ?)`
        )
        .run('k'.repeat(87), HYBRID, NOW)
    ).toThrow(/CHECK/);
  });

  it('keeps the cascades through the touched tables', () => {
    const db = seeded();
    db.exec(migration0075);
    const count = (table: string, user: string) =>
      (
        db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
          .get(user) as { n: number }
      ).n;
    // Removing an identity takes its wraps and device list with it.
    db.exec(
      `DELETE FROM e2ee_identities WHERE user_id = 'user_a' AND generation = 2`
    );
    expect(count('e2ee_key_wraps', 'user_a')).toBe(1);
    expect(count('e2ee_device_list_entries', 'user_a')).toBe(1);
    expect(count('e2ee_device_approvals', 'user_a')).toBe(2);
    // Removing a user takes everything.
    db.exec(`DELETE FROM users WHERE id = 'user_a'`);
    for (const table of [...REBUILT, ALTERED, 'e2ee_device_list_entries']) {
      expect(count(table, 'user_a'), table).toBe(0);
    }
    expect(count('e2ee_key_wraps', 'user_b')).toBe(1);
    expect(count('e2ee_device_approvals', 'user_b')).toBe(1);
  });
});
