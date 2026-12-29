/**
 * The encryption history an account may keep (ADR-024, bounded
 * history amendment; roadmap L11; migration 0089): real client modules and the
 * in-process MLS engine against the real Worker over SQLite.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signGroupReset } from '@openzcad/crypto';
import {
  GROUP_RESET_CONFIRMATION,
  catchUpProjectGroup,
  commitProjectGroup,
  joinProjectGroup,
  removeMember,
  resetProjectGroup
} from '../apps/web/src/lib/e2ee/projectGroups';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import {
  HISTORY_PAUSE_DATABASE_BYTES,
  HISTORY_RESERVE_BYTES,
  MIN_HISTORY_BYTES,
  admitHistory
} from '../apps/web/worker/e2eeHistoryStorage';
import { sqliteD1 } from './support/sqlite-d1';
import { racingDb, withDb } from './support/e2ee-races';
import {
  OTHER,
  OWNER,
  createEncrypted,
  databaseBefore,
  device,
  makeAccount,
  newServer,
  rows,
  type Account,
  type Server
} from './support/e2ee-documents';
import {
  ownerRef,
  serverKeyEpoch,
  sharedProject
} from './support/e2ee-members';

const NOW = '2026-12-30T00:00:00.000Z';
const FULL = MIN_HISTORY_BYTES;

let owner: Account;
let other: Account;

beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop', 'owner_desktop']);
  other = await makeAccount(OTHER, ['other_laptop']);
});

afterEach(() => forgetAllProjectKeys());

/** Makes `userId`'s history hold exactly `bytes`, in a project of its own. */
function fill(srv: Server, userId: string, bytes: number) {
  const id = `proj_fill_${userId}`;
  srv.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  srv.db
    .prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
       VALUES (?, ?, '', 'opaque', ?, 2)`
    )
    .run(id, userId, NOW);
  srv.db
    .prepare(
      `INSERT INTO e2ee_key_archives
         (project_id, key_epoch, envelope, wrapped_version_key, signature,
          signer_device_id, created_at, writer_user_id, stored_bytes)
       VALUES (?, 0, 'x', ?, ?, 'd', ?, ?, ?)`
    )
    .run(
      id,
      'w'.repeat(55),
      's'.repeat(98),
      NOW,
      userId,
      bytes - historyOf(srv, userId)
    );
}

const historyOf = (srv: Server, userId: string) =>
  rows<{ n: number }>(
    srv,
    'SELECT COALESCE(SUM(stored_bytes), 0) AS n FROM e2ee_key_archives WHERE writer_user_id = ?',
    userId
  )[0]!.n;

const writers = (srv: Server, projectId: string) =>
  rows<{ key_epoch: number; writer_user_id: string; stored_bytes: number }>(
    srv,
    `SELECT key_epoch, writer_user_id, stored_bytes FROM e2ee_key_archives
     WHERE project_id = ? ORDER BY key_epoch`,
    projectId
  );

/** Every table an epoch writes, to show a refusal stored nothing. */
const stored = (srv: Server) =>
  [
    'projects',
    'e2ee_project_groups',
    'e2ee_mls_commits',
    'e2ee_key_archives',
    'e2ee_project_keys',
    'e2ee_project_leaves',
    'e2ee_project_versions',
    'e2ee_group_resets',
    'project_members',
    'r2_pending_objects'
  ].map((table) => rows(srv, `SELECT * FROM ${table}`));

const refused = (promise: Promise<unknown>, status: number, code: string) =>
  expect(promise).rejects.toMatchObject({ status, code });

const shared = () => sharedProject([owner, other], owner, other, 'editor');

describe('what an epoch counts', () => {
  it('is its archive, Commit and GroupInfo growth, for the account that sent it', async () => {
    const { srv, laptop, member, projectId } = await shared();
    await catchUpProjectGroup(laptop.groups, projectId);
    const infoBefore = rows<{ n: number }>(
      srv,
      'SELECT length(group_info) AS n FROM e2ee_project_groups WHERE project_id = ?',
      projectId
    )[0]!.n;
    const ownerBefore = historyOf(srv, OWNER);
    const memberBefore = historyOf(srv, OTHER);
    await commitProjectGroup(member.groups, projectId);
    const keyEpoch = serverKeyEpoch(srv, projectId);
    const [size] = rows<{ archive: number; message: number; info: number }>(
      srv,
      `SELECT length(a.envelope) AS archive, length(c.message) AS message,
              length(g.group_info) AS info
       FROM e2ee_key_archives a
       JOIN e2ee_mls_commits c ON c.project_id = a.project_id AND c.epoch = a.key_epoch - 1
       JOIN e2ee_project_groups g ON g.project_id = a.project_id
       WHERE a.project_id = ? AND a.key_epoch = ?`,
      projectId,
      keyEpoch
    );
    expect(writers(srv, projectId).at(-1)).toEqual({
      key_epoch: keyEpoch,
      writer_user_id: OTHER,
      stored_bytes:
        1024 +
        size!.archive +
        Math.max(0, size!.message + size!.info - infoBefore)
    });
    expect(historyOf(srv, OWNER)).toBe(ownerBefore);
    expect(historyOf(srv, OTHER)).toBeGreaterThan(memberBefore);
  });

  it('comes back when the project is deleted for good', async () => {
    const srv = newServer([owner]);
    const { document } = await createEncrypted(
      device(srv, owner, 'owner_laptop')
    );
    expect(historyOf(srv, OWNER)).toBeGreaterThan(0);
    srv.db.prepare('DELETE FROM projects WHERE id = ?').run(document.projectId);
    expect(historyOf(srv, OWNER)).toBe(0);
  });

  it('no longer names an account erased from another owner’s project', async () => {
    const { srv, member, projectId } = await shared();
    await commitProjectGroup(member.groups, projectId);
    expect(historyOf(srv, OTHER)).toBeGreaterThan(0);
    const erased = await srv.call('POST', '/api/account/delete-data', {
      user: OTHER,
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(erased.status).toBe(200);
    expect(historyOf(srv, OTHER)).toBe(0);
    expect(writers(srv, projectId).length).toBeGreaterThan(0);
  });
});

describe('a full history', () => {
  it('refuses a new encrypted project and stores nothing, until there is room', async () => {
    const srv = newServer([owner]);
    const laptop = device(srv, owner, 'owner_laptop');
    fill(srv, OWNER, FULL);
    const before = stored(srv);
    await refused(createEncrypted(laptop), 413, 'E2EE_HISTORY_QUOTA');
    expect(stored(srv)).toEqual(before);
    expect(srv.bucket.objects.size).toBe(0);
    fill(srv, OWNER, 0);
    await createEncrypted(laptop);
  });

  it('still removes a member, rejoins and resets from the reserve', async () => {
    const { srv, laptop, projectId } = await shared();
    fill(srv, OWNER, FULL);
    await removeMember(laptop.groups, projectId, OTHER);
    expect(
      rows(srv, 'SELECT * FROM project_members WHERE project_id = ?', projectId)
    ).toEqual([]);
    const desktop = device(srv, owner, 'owner_desktop', { members: [other] });
    await joinProjectGroup(desktop.groups, projectId);
    // The member's leaf certification is history a solo reset asks about.
    srv.db
      .prepare('DELETE FROM e2ee_project_leaves WHERE user_id = ?')
      .run(OTHER);
    await resetProjectGroup(
      desktop.groups,
      projectId,
      {
        generation: 1,
        sign: (value) => signGroupReset(owner.identityPrivateKey, value)
      },
      GROUP_RESET_CONFIRMATION
    );
    expect(writers(srv, projectId).at(-1)!.writer_user_id).toBe(OWNER);
    expect(historyOf(srv, OWNER)).toBeGreaterThan(FULL);
  });

  it('stops at the end of the reserve, drops that Commit and goes on once there is room', async () => {
    const { srv, laptop, projectId } = await shared();
    await catchUpProjectGroup(laptop.groups, projectId);
    fill(srv, OWNER, FULL + HISTORY_RESERVE_BYTES);
    const before = stored(srv);
    await refused(
      commitProjectGroup(laptop.groups, projectId),
      413,
      'E2EE_HISTORY_QUOTA'
    );
    expect(stored(srv)).toEqual(before);
    expect(
      (await laptop.sessions.status(ownerRef(projectId))).pendingCommit
    ).toBe(false);
    fill(srv, OWNER, FULL);
    await removeMember(laptop.groups, projectId, OTHER);
  });

  it('of a member leaves the owner’s room alone', async () => {
    const { srv, laptop, member, projectId } = await shared();
    fill(srv, OTHER, FULL + HISTORY_RESERVE_BYTES);
    await refused(
      commitProjectGroup(member.groups, projectId),
      413,
      'E2EE_HISTORY_QUOTA'
    );
    await removeMember(laptop.groups, projectId, OTHER);
  });

  it('is judged again as the epoch lands', async () => {
    const { srv, laptop, projectId } = await shared();
    await catchUpProjectGroup(laptop.groups, projectId);
    let before: unknown;
    const db = racingDb(srv, 'INSERT INTO e2ee_mls_commits', () => {
      fill(srv, OWNER, FULL + HISTORY_RESERVE_BYTES);
      before = stored(srv);
    });
    await withDb(srv, db, () =>
      refused(
        commitProjectGroup(laptop.groups, projectId),
        413,
        'E2EE_HISTORY_QUOTA'
      )
    );
    expect(stored(srv)).toEqual(before);
  });

  it('is judged again as a new project lands', async () => {
    const srv = newServer([owner]);
    const laptop = device(srv, owner, 'owner_laptop');
    let before: unknown;
    const db = racingDb(srv, 'INSERT INTO projects', () => {
      fill(srv, OWNER, FULL);
      before = rows(srv, 'SELECT * FROM projects');
    });
    await withDb(srv, db, () =>
      refused(createEncrypted(laptop), 413, 'E2EE_HISTORY_QUOTA')
    );
    expect(rows(srv, 'SELECT * FROM projects')).toEqual(before);
  });
});

describe('the allowance', () => {
  const texts = (bytes: number) => ({
    archive: 'x'.repeat(bytes - 1024),
    others: []
  });
  const serverWith = (storage: number) => {
    const srv = newServer([owner]);
    srv.db
      .prepare('UPDATE users SET project_storage_limit_bytes = ? WHERE id = ?')
      .run(storage, OWNER);
    return srv;
  };
  const limitFor = async (storage: number, grows: boolean) => {
    const srv = serverWith(storage);
    fill(srv, OWNER, 2 ** 40);
    const error: unknown = await admitHistory(
      srv.env.DB as D1Database,
      OWNER,
      texts(2048),
      grows
    ).catch((reason: unknown) => reason);
    return (error as { extra: { limitBytes: number } }).extra.limitBytes;
  };

  it('is a quarter of the plan’s storage, within bounds, plus the reserve', async () => {
    const MiB = 1024 ** 2;
    expect(await limitFor(100 * MiB, true)).toBe(25 * MiB);
    expect(await limitFor(100 * MiB, false)).toBe(33 * MiB);
    expect(await limitFor(1, true)).toBe(25 * MiB);
    expect(await limitFor(1024 * MiB, true)).toBe(256 * MiB);
    expect(await limitFor(1024 ** 4, false)).toBe(264 * MiB);
  });

  it('admits the last byte that fits and no more', async () => {
    const srv = serverWith(100 * 1024 ** 2);
    const db = srv.env.DB as D1Database;
    fill(srv, OWNER, FULL - 2048);
    await admitHistory(db, OWNER, texts(2048), true);
    await refused(
      admitHistory(db, OWNER, texts(2049), true),
      413,
      'E2EE_HISTORY_QUOTA'
    );
  });
});

describe('a database that is nearly full', () => {
  it('pauses new encrypted projects and nothing else', async () => {
    const { srv, laptop, projectId } = await shared();
    let size = HISTORY_PAUSE_DATABASE_BYTES - 1;
    srv.env.DB = sqliteD1(srv.db, { databaseBytes: () => size });
    await createEncrypted(laptop, 'Before');
    size += 1;
    const before = stored(srv);
    await refused(createEncrypted(laptop, 'After'), 503, 'E2EE_HISTORY_PAUSED');
    expect(stored(srv)).toEqual(before);
    await commitProjectGroup(laptop.groups, projectId);
    await removeMember(laptop.groups, projectId, OTHER);
  });
});

describe('migration 0089', () => {
  const MIGRATION = readFileSync(
    new URL(
      '../apps/web/migrations/0089_e2ee_history_storage.sql',
      import.meta.url
    ),
    'utf8'
  );

  it('counts existing epochs for their sender, or the owner once the Commit is gone', () => {
    const db = databaseBefore(89);
    for (const id of [OWNER, OTHER, 'user_leaving'])
      db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(
        id,
        NOW
      );
    // proj_a was reset once: its current group starts at key epoch 2.
    for (const [id, user, base, epoch] of [
      ['proj_a', OWNER, 2, 2],
      ['proj_leaving', 'user_leaving', 0, 0]
    ] as const) {
      db.prepare(
        `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
         VALUES (?, ?, '', 'opaque', ?, 2)`
      ).run(id, user, NOW);
      db.prepare(
        `INSERT INTO e2ee_project_groups
           (project_id, group_id, generation, key_epoch_base, epoch,
            initial_group_info, group_info, group_info_epoch, updated_at)
         VALUES (?, 'g', 0, ?, ?, 'i', 'i', 0, ?)`
      ).run(id, base, epoch, NOW);
    }
    const archive = db.prepare(
      `INSERT INTO e2ee_key_archives
         (project_id, key_epoch, envelope, wrapped_version_key, signature,
          signer_device_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'd', ?)`
    );
    const wrap = 'w'.repeat(55);
    const signature = 's'.repeat(98);
    for (const keyEpoch of [0, 1, 2, 3, 4])
      archive.run(
        'proj_a',
        keyEpoch,
        'e'.repeat(10 + keyEpoch),
        wrap,
        signature,
        NOW
      );
    archive.run('proj_leaving', 0, 'e', wrap, signature, NOW);
    const commit = db.prepare(
      `INSERT INTO e2ee_mls_commits
         (project_id, epoch, kind, sender_user_id, message, created_at)
       VALUES ('proj_a', ?, 'commit', ?, ?, ?)`
    );
    commit.run(0, OTHER, 'm'.repeat(100), NOW);
    commit.run(1, null, 'm'.repeat(200), NOW);
    db.prepare(
      `INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at)
       VALUES ('user_leaving', 'all', 1, 1)`
    ).run();

    db.exec(MIGRATION);
    expect(
      db
        .prepare(
          `SELECT project_id, key_epoch, writer_user_id, stored_bytes
           FROM e2ee_key_archives ORDER BY project_id, key_epoch`
        )
        .all()
        .map((row) => Object.values(row))
    ).toEqual([
      ['proj_a', 0, OWNER, 1034],
      ['proj_a', 1, OWNER, 1035],
      ['proj_a', 2, OWNER, 1036],
      ['proj_a', 3, OTHER, 1137],
      ['proj_a', 4, OWNER, 1238],
      ['proj_leaving', 0, null, 0]
    ]);
    // The previous Worker's insert still works, and counts for nobody.
    archive.run('proj_a', 5, 'e', wrap, signature, NOW);
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT COALESCE(SUM(stored_bytes), 0)
         FROM e2ee_key_archives WHERE writer_user_id = ?`
      )
      .all(OWNER)
      .map((row) => String(row.detail))
      .join('\n');
    expect(plan).toContain('COVERING INDEX e2ee_key_archives_writer');
    db.close();
  });
});
