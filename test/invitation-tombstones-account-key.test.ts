import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { toBase64Url } from '@openzcad/crypto';
import {
  handleE2eeInvitationRequest,
  type E2eeInvitationHost
} from '../apps/web/worker/e2eeInvitations';
import {
  handleInvitationTombstones,
  loadInvitationTombstones
} from '../apps/web/worker/e2eeInvitationTombstones';
import { d1Database, migratedDatabase } from './d1-sqlite';
import {
  nextClassicalRevocation,
  seedClassicalAccount,
  seedClassicalEntry,
  type PqAccount
} from './support/e2ee-pq';

/**
 * #2618: the cancelled-invitations record is stored only under the account
 * key the device list certifies now. A device a removal dropped still holds
 * the old key, and K₁ has Seal 1 copies after the post-quantum switch:
 * neither may store a record the account's devices would then refuse.
 */
const USER = 'user_alice';
const ALLOWED = { sql: '1', binds: [] };

let db: DatabaseSync | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

function sealedUnder(commitment: Uint8Array, sequence: number): string {
  const bytes = new Uint8Array(1 + 32 + 4 + 12 + 16 + 8).fill(5);
  bytes[0] = 1;
  bytes.set(commitment, 1);
  new DataView(bytes.buffer).setUint32(33, sequence);
  return toBase64Url(bytes);
}

const put = (d1: D1Database, body: Record<string, unknown>) =>
  handleInvitationTombstones(d1, USER, 'PUT', ALLOWED, async () => body);

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { status?: number; code?: string };
  }
  return null;
};

describe('the account key a cancelled-invitations record names', () => {
  it('refuses a record under a key the device list no longer certifies', async () => {
    db = migratedDatabase();
    const account: PqAccount = await seedClassicalAccount(db, USER, [
      'dev_a',
      'dev_b'
    ]);
    const d1 = d1Database(db);
    const k1 = account.entries.at(-1)!.accountKeyCommitment;
    expect(
      await put(d1, { expectedRevision: 0, record: sealedUnder(k1, 1) })
    ).toMatchObject({ revision: 1, sequence: 1 });
    await seedClassicalEntry(
      db,
      account,
      await nextClassicalRevocation(account, 'dev_b')
    );
    expect(
      await failure(
        put(d1, { expectedRevision: 1, record: sealedUnder(k1, 2) })
      )
    ).toMatchObject({ status: 409, code: 'E2EE_ACCOUNT_KEY_CHANGED' });
    expect((await loadInvitationTombstones(d1, USER)).sequence).toBe(1);
    const k2 = account.entries.at(-1)!.accountKeyCommitment;
    expect(
      await put(d1, { expectedRevision: 1, record: sealedUnder(k2, 2) })
    ).toMatchObject({ revision: 2, sequence: 2 });
  });

  it('serves the record to read whatever the rollout flags, and only a write behind them (#2618 re-check)', async () => {
    db = migratedDatabase();
    const account: PqAccount = await seedClassicalAccount(db, USER, [
      'dev_a',
      'dev_b'
    ]);
    const d1 = d1Database(db);
    // Encrypted projects and sharing both closed to this account now.
    const closed = { sharingEnabled: false } as E2eeInvitationHost;
    const route = (method: 'GET' | 'PUT', body: Record<string, unknown> = {}) =>
      handleE2eeInvitationRequest(
        new Request('https://openzcad.test/api/e2ee/invitations/tombstones', {
          method
        }),
        d1,
        USER,
        false,
        ALLOWED,
        closed,
        async () => body
      );
    // An account that never had a record reads revision 0 and none.
    const empty = await route('GET');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({
      revision: 0,
      sequence: 0,
      record: null,
      updatedAt: null
    });
    // A record another device stored while sharing was open is served.
    const k1 = account.entries.at(-1)!.accountKeyCommitment;
    const record = sealedUnder(k1, 1);
    await put(d1, { expectedRevision: 0, record });
    const stored = await route('GET');
    expect(stored.status).toBe(200);
    expect(await stored.json()).toMatchObject({ revision: 1, record });
    // Writing still needs the flags.
    const write = await route('PUT', {
      expectedRevision: 1,
      record: sealedUnder(k1, 2)
    });
    expect(write.status).toBe(501);
    expect((await loadInvitationTombstones(d1, USER)).sequence).toBe(1);
  });
});
