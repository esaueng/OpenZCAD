import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { toUserId } from '@openzcad/shared';
import {
  accountKeyCommitment,
  generateSymmetricKey,
  sealLibraryFolders,
  toBase64Url
} from '@openzcad/crypto';
import {
  isLibraryFolderStorageReady,
  LibraryFolderRequestError,
  LibraryFolderRevisionConflictError,
  libraryFolderErasureStatements,
  loadLibraryFolderSet,
  MAX_LIBRARY_FOLDER_RECORD_CHARS,
  parseSaveLibraryFolderSetRequest,
  saveLibraryFolderSet
} from '../apps/web/worker/libraryFolderSets';
import { exportAccountData } from '../apps/web/worker/accountExport';
import worker from '../apps/web/worker/index';
import { d1Database, migratedDatabase } from './d1-sqlite';
import { makeAccount } from './support/e2ee-documents';

const SET = JSON.stringify({ version: 2, folders: {}, members: {} });
const NOW = '2026-10-30T12:00:00.000Z';

let db: DatabaseSync | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

function withUsers(...ids: string[]) {
  db = migratedDatabase();
  for (const id of ids) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
    ).run(id, `${id}@example.com`, NOW);
  }
  return d1Database(db);
}

function save(expectedRevision: number, format: 1 | 2 = 1, record = SET) {
  return { expectedRevision, format, record };
}

/**
 * Shaped like a sealed folder set at `sequence` (only its cleartext header
 * is read by the Worker): version 1, a commitment, the sequence, an IV and
 * a tag.
 */
function sealedShape(
  sequence: number,
  commitment: Uint8Array = new Uint8Array(32).fill(7)
): string {
  const bytes = new Uint8Array(1 + 32 + 4 + 12 + 16).fill(7);
  bytes[0] = 1;
  bytes.set(commitment, 1);
  new DataView(bytes.buffer).setUint32(33, sequence);
  return toBase64Url(bytes);
}

const SEALED = sealedShape(1);

describe('library folder storage (migration 0045)', () => {
  it('is ready on the migrated schema and not before it', async () => {
    expect(await isLibraryFolderStorageReady(withUsers())).toBe(true);
    const bare = new DatabaseSync(':memory:');
    expect(await isLibraryFolderStorageReady(d1Database(bare))).toBe(false);
    bare.close();
  });

  it('stores per account with compare-and-set on the revision', async () => {
    const d1 = withUsers('owner', 'other');
    expect(await loadLibraryFolderSet(d1, 'owner')).toEqual({
      revision: 0,
      format: null,
      record: null,
      updatedAt: null
    });

    const first = await saveLibraryFolderSet(d1, 'owner', save(0), NOW);
    expect(first).toMatchObject({ revision: 1, format: 1, record: SET });

    // A second device that also started from nothing must merge, not overwrite.
    const stale = saveLibraryFolderSet(d1, 'owner', save(0, 2, SEALED));
    await expect(stale).rejects.toBeInstanceOf(
      LibraryFolderRevisionConflictError
    );
    await stale.catch((error: LibraryFolderRevisionConflictError) =>
      expect(error.current).toMatchObject({ revision: 1, record: SET })
    );

    const second = await saveLibraryFolderSet(d1, 'owner', save(1, 2, SEALED));
    expect(second).toMatchObject({ revision: 2, format: 2 });
    await expect(
      saveLibraryFolderSet(d1, 'owner', save(1))
    ).rejects.toBeInstanceOf(LibraryFolderRevisionConflictError);

    expect((await loadLibraryFolderSet(d1, 'other')).revision).toBe(0);
  });

  it('keeps a sealed record’s sequence moving forward (audit csf_6a502f01)', async () => {
    const d1 = withUsers('owner');
    const key = generateSymmetricKey();
    const seal = async (sequence: number) =>
      toBase64Url(
        await sealLibraryFolders(
          key,
          'owner',
          sequence,
          new TextEncoder().encode(`{"sequence":${sequence}}`)
        )
      );
    const older = await seal(1);
    const newer = await seal(2);
    await saveLibraryFolderSet(d1, 'owner', save(0, 2, older), NOW);
    await saveLibraryFolderSet(d1, 'owner', save(1, 2, newer), NOW);
    // A session read the older record once; at the current revision it
    // puts it back. The record is authentic, but older than the stored
    // one: a fresh device would take it as current.
    const current = await loadLibraryFolderSet(d1, 'owner');
    expect(current.revision).toBe(2);
    for (const replay of [older, newer]) {
      await expect(
        saveLibraryFolderSet(d1, 'owner', save(2, 2, replay), NOW)
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof LibraryFolderRevisionConflictError &&
          error.current.revision === 2 &&
          error.current.record === newer
      );
    }
    expect(await loadLibraryFolderSet(d1, 'owner')).toMatchObject({
      revision: 2,
      record: newer
    });
    // A record past the stored one lands, and moves the revision with it.
    const next = await seal(3);
    expect(
      await saveLibraryFolderSet(d1, 'owner', save(2, 2, next), NOW)
    ).toMatchObject({ revision: 3, record: next });
    // Two writers at one revision: one lands, the other conflicts, and a
    // retry at the new revision still has to move past the winner.
    const [a, b] = [await seal(4), await seal(5)];
    const results = await Promise.allSettled([
      saveLibraryFolderSet(d1, 'owner', save(3, 2, b), NOW),
      saveLibraryFolderSet(d1, 'owner', save(3, 2, a), NOW)
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected'
    ]);
    await expect(
      saveLibraryFolderSet(d1, 'owner', save(4, 2, a), NOW)
    ).rejects.toBeInstanceOf(LibraryFolderRevisionConflictError);
    expect((await loadLibraryFolderSet(d1, 'owner')).record).toBe(b);
  });

  it('bounds the rise, takes only the current key’s records, and starts again after a rotation (review of audit csf_6a502f01)', async () => {
    const d1 = withUsers('owner');
    const account = await makeAccount('owner', ['owner_laptop', 'owner_phone']);
    account.seed(db!);
    const current = await accountKeyCommitment(account.accountKey);
    const at = (sequence: number, commitment = current) =>
      save(
        Number(
          (
            db!
              .prepare(
                'SELECT revision FROM library_folder_sets WHERE user_id = ?'
              )
              .get('owner') as { revision: number } | undefined
          )?.revision ?? 0
        ),
        2,
        sealedShape(sequence, commitment)
      );
    const refused = (input: ReturnType<typeof save>) =>
      expect(
        saveLibraryFolderSet(d1, 'owner', input, NOW)
      ).rejects.toBeInstanceOf(LibraryFolderRevisionConflictError);
    // A first record cannot start near the top of the range.
    await refused(at(0x80000000));
    await saveLibraryFolderSet(d1, 'owner', at(10), NOW);
    // Nor be sealed under a key the account no longer names (a replay of
    // a record from before a rotation, or a forged commitment).
    await refused(at(11, new Uint8Array(32).fill(1)));
    // One write moves it by at most the step.
    await refused(at(10 + 65_536 + 1));
    await saveLibraryFolderSet(d1, 'owner', at(10 + 65_536), NOW);
    // Pushed to the top (by enough forged writes), nothing under this key
    // can follow it...
    db!
      .prepare('UPDATE library_folder_sets SET record = ? WHERE user_id = ?')
      .run(sealedShape(0xffffffff, current), 'owner');
    await refused(at(1));
    // ...until a rotation: the old key's records stay refused, and the
    // first under the new key starts the floor again.
    const rotated = await accountKeyCommitment(
      await account.revoke(db!, 'owner_phone')
    );
    await refused(at(11));
    expect(
      await saveLibraryFolderSet(d1, 'owner', at(11, rotated), NOW)
    ).toMatchObject({ record: sealedShape(11, rotated) });
    await refused(at(11, rotated));
    await saveLibraryFolderSet(d1, 'owner', at(12, rotated), NOW);
  });

  it('refuses a record under a key a rotation retired between the check and the write (review of audit csf_6a502f01)', async () => {
    const d1 = withUsers('owner');
    const account = await makeAccount('owner', ['owner_laptop', 'owner_phone']);
    account.seed(db!);
    const current = await accountKeyCommitment(account.accountKey);
    const scratch = migratedDatabase();
    scratch
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
      .run('owner', 'scratch@example.com', NOW);
    account.seed(scratch);
    await account.revoke(scratch, 'owner_phone');
    const rotation = scratch
      .prepare(
        'SELECT * FROM e2ee_device_list_entries WHERE user_id = ? AND sequence = 1'
      )
      .get('owner') as Record<string, string | number>;
    scratch.close();
    const first = sealedShape(10, current);
    await saveLibraryFolderSet(d1, 'owner', save(0, 2, first), NOW);
    let raced = false;
    const racing = new Proxy(d1, {
      get(target, property) {
        if (property === 'prepare') {
          return (sql: string) => {
            if (!raced && /UPDATE library_folder_sets/.test(sql)) {
              raced = true;
              db!
                .prepare(
                  `INSERT INTO e2ee_device_list_entries
                     (user_id, generation, sequence, entry, signature, entry_hash, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  rotation.user_id!,
                  rotation.generation!,
                  rotation.sequence!,
                  rotation.entry!,
                  rotation.signature!,
                  rotation.entry_hash!,
                  rotation.created_at!
                );
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      }
    });
    await expect(
      saveLibraryFolderSet(
        racing,
        'owner',
        save(1, 2, sealedShape(11, current)),
        NOW
      )
    ).rejects.toBeInstanceOf(LibraryFolderRevisionConflictError);
    expect(raced).toBe(true);
    expect((await loadLibraryFolderSet(d1, 'owner')).record).toBe(first);
  });

  it('refuses writes while the account is being erased, and erases with it', async () => {
    const d1 = withUsers('owner');
    await saveLibraryFolderSet(d1, 'owner', save(0));
    db!
      .prepare(
        "INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, 'profile', 1, 1)"
      )
      .run('owner');
    await expect(saveLibraryFolderSet(d1, 'owner', save(1))).rejects.toThrow(
      /ACCOUNT_ERASURE_IN_PROGRESS/
    );

    await d1.batch(await libraryFolderErasureStatements(d1, 'owner'));
    expect((await loadLibraryFolderSet(d1, 'owner')).revision).toBe(0);
  });

  it('goes with the user row', async () => {
    const d1 = withUsers('owner');
    await saveLibraryFolderSet(d1, 'owner', save(0));
    db!.prepare('DELETE FROM users WHERE id = ?').run('owner');
    expect((await loadLibraryFolderSet(d1, 'owner')).revision).toBe(0);
  });

  it('is included in the account export for its owner only', async () => {
    const d1 = withUsers('owner', 'other');
    await saveLibraryFolderSet(d1, 'owner', save(0));
    await saveLibraryFolderSet(d1, 'other', save(0, 2, SEALED));
    const exportedResponse = await exportAccountData(
      {
        userId: toUserId('owner'),
        displayName: 'Owner',
        mode: 'development'
      },
      { DB: d1 }
    );
    const exported = (await exportedResponse.json()) as {
      records: Record<string, unknown[]>;
    };
    const rows = exported.records.library_folder_sets;
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ format: 1, revision: 1, record: SET });
  });
});

describe('parseSaveLibraryFolderSetRequest', () => {
  const refusal = (body: unknown) => {
    try {
      parseSaveLibraryFolderSetRequest(body);
    } catch (error) {
      return error instanceof LibraryFolderRequestError
        ? [error.status, error.code]
        : error;
    }
    return 'accepted';
  };

  it('accepts a plaintext set and a sealed record', () => {
    expect(parseSaveLibraryFolderSetRequest(save(0))).toEqual(save(0));
    expect(parseSaveLibraryFolderSetRequest(save(3, 2, SEALED))).toEqual(
      save(3, 2, SEALED)
    );
  });

  it('refuses malformed requests', () => {
    const bad = [400, 'LIBRARY_FOLDERS_INVALID'];
    expect(refusal(null)).toEqual(bad);
    expect(refusal({ ...save(0), expectedRevision: -1 })).toEqual(bad);
    expect(refusal({ ...save(0), expectedRevision: 1.5 })).toEqual(bad);
    expect(refusal({ ...save(0), format: 3 })).toEqual(bad);
    expect(refusal(save(0, 1, ''))).toEqual(bad);
    expect(refusal(save(0, 1, 'not json'))).toEqual(bad);
    expect(refusal(save(0, 1, '{"version":1}'))).toEqual(bad);
    expect(refusal(save(0, 1, '[]'))).toEqual(bad);
    expect(refusal(save(0, 2, 'not base64url!'))).toEqual(bad);
    // Base64url, but not a sealed record: no header, sequence 0, version 9.
    expect(refusal(save(0, 2, 'a-b_c'))).toEqual(bad);
    expect(refusal(save(0, 2, sealedShape(0)))).toEqual(bad);
    const version9 = new Uint8Array(65).fill(1);
    version9[0] = 9;
    expect(refusal(save(0, 2, toBase64Url(version9)))).toEqual(bad);
    expect(
      refusal(save(0, 2, 'a'.repeat(MAX_LIBRARY_FOLDER_RECORD_CHARS + 1)))
    ).toEqual([413, 'LIBRARY_FOLDERS_TOO_LARGE']);
  });
});

describe('/api/library-folders', () => {
  const route = 'https://example.com/api/library-folders';
  const env = (d1: D1Database, extra: Record<string, string> = {}) => ({
    ENVIRONMENT: 'development' as const,
    AUTH_MODE: 'development' as const,
    DB: d1,
    LIBRARY_FOLDER_SYNC_ENABLED: 'true',
    ...extra
  });
  const put = (body: unknown) =>
    new Request(route, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });

  it('reads, writes and answers a conflict with the current copy', async () => {
    const d1 = withUsers('user_beta_dev');
    const empty = await worker.fetch(new Request(route), env(d1));
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ revision: 0, record: null });

    const written = await worker.fetch(put(save(0)), env(d1));
    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({ revision: 1, record: SET });

    const conflict = await worker.fetch(put(save(0)), env(d1));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'LIBRARY_FOLDERS_REVISION_CONFLICT',
      current: { revision: 1, format: 1, record: SET }
    });

    const malformed = await worker.fetch(put({ format: 1 }), env(d1));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({
      code: 'LIBRARY_FOLDERS_INVALID'
    });
  });

  it('stays closed unless the deployment enables folder sync', async () => {
    const d1 = withUsers('user_beta_dev');
    for (const request of [new Request(route), put(save(0))]) {
      const response = await worker.fetch(
        request,
        env(d1, { LIBRARY_FOLDER_SYNC_ENABLED: 'false' })
      );
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({
        code: 'LIBRARY_FOLDERS_DISABLED'
      });
    }
    expect((await loadLibraryFolderSet(d1, 'user_beta_dev')).revision).toBe(0);
  });

  it('answers 503 before the migration is applied', async () => {
    const bare = new DatabaseSync(':memory:');
    const response = await worker.fetch(
      new Request(route),
      env(d1Database(bare))
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'LIBRARY_FOLDERS_UNAVAILABLE'
    });
    bare.close();
  });

  it('stores only sealed folders where encryption is the default', async () => {
    const d1 = withUsers('user_beta_dev');
    const encrypted = env(d1, {
      E2EE_KEYS_ENABLED: 'true',
      E2EE_PROJECTS_ENABLED: 'true',
      E2EE_MIGRATION_ENABLED: 'true',
      E2EE_DEFAULT_ON: 'true'
    });
    const plaintext = await worker.fetch(put(save(0)), encrypted);
    expect(plaintext.status).toBe(409);
    expect(await plaintext.json()).toMatchObject({
      code: 'LIBRARY_FOLDERS_ENCRYPTION_REQUIRED'
    });
    expect((await loadLibraryFolderSet(d1, 'user_beta_dev')).revision).toBe(0);

    const sealed = await worker.fetch(put(save(0, 2, SEALED)), encrypted);
    expect(sealed.status).toBe(200);
  });

  it('stores only sealed folders once the account holds an encrypted project', async () => {
    // Encrypting a project needs no opt-in, and folder records name the
    // projects they hold: an owner or member of an encrypted project seals.
    const projectsOn = {
      E2EE_KEYS_ENABLED: 'true',
      E2EE_PROJECTS_ENABLED: 'true'
    };
    const d1 = withUsers('user_beta_dev', 'owner');
    const project = (id: string, owner: string, format: 1 | 2) =>
      db!
        .prepare(
          `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
           VALUES (?, ?, '', ?, ?, ?)`
        )
        .run(id, owner, format === 2 ? 'e2ee-v1:x' : '{}', NOW, format);
    project('proj_plain', 'user_beta_dev', 1);
    // Plaintext projects alone leave plaintext folders allowed.
    expect((await worker.fetch(put(save(0)), env(d1, projectsOn))).status).toBe(
      200
    );

    project('proj_theirs', 'owner', 2);
    db!
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES ('proj_theirs', 'user_beta_dev', 'viewer', 'owner', 1, 1)`
      )
      .run();
    const asMember = await worker.fetch(put(save(1)), env(d1, projectsOn));
    expect(asMember.status).toBe(409);
    expect(await asMember.json()).toMatchObject({
      code: 'LIBRARY_FOLDERS_ENCRYPTION_REQUIRED'
    });

    db!.prepare('DELETE FROM project_members').run();
    project('proj_mine', 'user_beta_dev', 2);
    const asOwner = await worker.fetch(put(save(1)), env(d1, projectsOn));
    expect(asOwner.status).toBe(409);
    // The rollout flag still gates the rule.
    expect((await worker.fetch(put(save(1)), env(d1))).status).toBe(200);
    expect(
      (await worker.fetch(put(save(2, 2, SEALED)), env(d1, projectsOn))).status
    ).toBe(200);
  });
});
