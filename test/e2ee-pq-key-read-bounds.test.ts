/**
 * ADR-024 stage (b), roadmap L20: no statement that reads a switched
 * account's post-quantum key records can exceed D1's 50 MB result limit,
 * however many records its generation keeps. A version 4 entry that removes
 * a device keeps that device's records, so an account that keeps one device
 * and replaces the other 63 in successive rotations stores ~54 MB of them
 * well below the entry cap; the account read serves only the records the
 * head certifies and those its announcements name
 * (`MAX_SERVED_PQ_KEY_RECORDS`), so a rotation never commits into a state
 * its own readback, or any later read, cannot serve.
 */
import { describe, expect, it } from 'vitest';
import { MAX_LISTED_DEVICES, MAX_UNLOCK_TARGETS } from '@openzcad/crypto';
import { pqPublicKeyHash } from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountResponse,
  E2eeContactDeviceListResponse
} from '@openzcad/shared';
import { MAX_GENERATION_ENTRIES } from '../apps/web/worker/e2ee';
import {
  MAX_PQ_RECORDS,
  MAX_PQ_RECORD_CHARS,
  MAX_SERVED_PQ_KEY_RECORDS,
  PQ_RECORD_BYTES
} from '../apps/web/worker/e2eePqKeys';
import { newServer, type Server } from './support/e2ee-documents';
import {
  announceAll,
  appendPq,
  contactsChain,
  floorFor,
  mlDsaRecord,
  mlKemRecord,
  nextPqEntry,
  seedClassicalAccount,
  type PqAccount
} from './support/e2ee-pq';
import {
  D1_MAX_RESULT_BYTES,
  migratedDatabase,
  resultBytes,
  sqliteD1
} from './support/sqlite-d1';

const USER = 'user_pq';
// The flag opens the switch only to accounts the canary list names; '*' is all.
const PQ_SWITCH_OPEN = {
  E2EE_PQ_SWITCH_ENABLED: 'true',
  E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
};
const KEY_READ = 'FROM e2ee_pq_public_keys';
/** The longest base64url text of each record. */
const ML_DSA_CHARS = Math.ceil((PQ_RECORD_BYTES['ML-DSA-65'] * 4) / 3);
const ML_KEM_CHARS = Math.ceil((PQ_RECORD_BYTES['ML-KEM-768'] * 4) / 3);

async function switched(
  deviceIds: readonly string[],
  srv: Server = newServer([], undefined, PQ_SWITCH_OPEN)
) {
  const pq = await seedClassicalAccount(srv.db, USER, deviceIds);
  await announceAll(srv, pq);
  const response = await appendPq(
    srv,
    pq,
    await nextPqEntry(pq, { floor: await floorFor(contactsChain()) })
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return { srv, pq };
}

/** Replaces `revoke` by `add`, rotating the account key, through the Worker. */
async function rotate(
  srv: Server,
  pq: PqAccount,
  revoke: string,
  add: string
): Promise<Response> {
  const entry = await nextPqEntry(pq, {
    addDevices: [add],
    revokeDevices: [revoke],
    rotate: true
  });
  const device = pq.devices.get(add)!;
  return appendPq(srv, pq, entry, {
    pqKeys: [mlDsaRecord(device.mlDsa), mlKemRecord(device.mlKem)]
  });
}

const hex = async (algorithm: 'ML-DSA-65' | 'ML-KEM-768', key: Uint8Array) =>
  Buffer.from(await pqPublicKeyHash(algorithm, key)).toString('hex');

/** The hashes of every key the fixture's head certifies, sorted. */
async function headKeys(pq: PqAccount, devices: readonly string[]) {
  const hashes = [
    await hex('ML-DSA-65', pq.identityMlDsa.publicKey),
    await hex('ML-KEM-768', pq.recoveryMlKem.publicKey)
  ];
  for (const id of devices) {
    const device = pq.devices.get(id)!;
    hashes.push(
      await hex('ML-DSA-65', device.mlDsa.publicKey),
      await hex('ML-KEM-768', device.mlKem.publicKey)
    );
  }
  return hashes.sort();
}

async function account(srv: Server) {
  const response = await srv.call('GET', '/api/e2ee/account', { user: USER });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as E2eeAccountResponse;
}

const storedKeys = (srv: Server) =>
  (
    srv.db
      .prepare(
        'SELECT COUNT(*) AS n FROM e2ee_pq_public_keys WHERE user_id = ?'
      )
      .get(USER) as { n: number }
  ).n;

/** The largest result of a statement reading key records since `from`. */
const largestKeyRead = (srv: Server, from = 0) =>
  Math.max(
    0,
    ...srv.results
      .slice(from)
      .filter((result) => result.sql.includes(KEY_READ))
      .map((result) => result.bytes)
  );

/**
 * Stores `perKind` dead records of each algorithm in generation 1, as the
 * removed devices of `perKind` rotations leave them: content-addressed rows
 * no entry certifies any more.
 */
function storeRemovedDeviceRecords(
  srv: Server,
  pq: PqAccount,
  perKind: number
): void {
  const device = pq.devices.values().next().value!;
  const records = {
    'ML-DSA-65': mlDsaRecord(device.mlDsa),
    'ML-KEM-768': mlKemRecord(device.mlKem)
  };
  const insert = srv.db.prepare(
    `INSERT INTO e2ee_pq_public_keys
       (user_id, generation, key_hash, algorithm, record, created_at)
     VALUES (?, 1, ?, ?, ?, '2026-12-01T00:00:00.000Z')`
  );
  srv.db.exec('BEGIN');
  for (let i = 0; i < perKind; i++) {
    for (const [index, algorithm] of (
      ['ML-DSA-65', 'ML-KEM-768'] as const
    ).entries()) {
      const hash = `f${index}${i.toString(16).padStart(62, '0')}`;
      insert.run(USER, hash, algorithm, records[algorithm]);
    }
  }
  srv.db.exec('COMMIT');
}

describe('the post-quantum key read stays within D1 result limits', () => {
  it('bounds every served key read well below 50 MB from the stored-row bounds', () => {
    // What one head entry certifies: the identity's ML-DSA key, both keys
    // of each listed device and the ML-KEM key of each unlock target.
    expect(MAX_PQ_RECORDS).toBe(
      1 + 2 * MAX_LISTED_DEVICES + MAX_UNLOCK_TARGETS
    );
    // Plus at most one announcement (two records) per listed device.
    expect(MAX_SERVED_PQ_KEY_RECORDS).toBe(
      MAX_PQ_RECORDS + 2 * MAX_LISTED_DEVICES
    );
    expect(MAX_PQ_RECORD_CHARS).toBe(ML_DSA_CHARS);
    // A served row: a 64-character hash and the longest record, with their
    // column names. Twice the bound covers a read made before a moved head
    // and the one that completes it.
    const row = 'key_hash'.length + 64 + 'record'.length + MAX_PQ_RECORD_CHARS;
    const served = 2 * MAX_SERVED_PQ_KEY_RECORDS * row;
    expect(served).toBeLessThan(2_000_000);
    expect(served * 25).toBeLessThan(D1_MAX_RESULT_BYTES);
    // Every record a generation can store, as the unbounded read served
    // them: one device kept and 63 replaced at every entry up to the cap.
    const stored =
      (MAX_GENERATION_ENTRIES - 1) *
      (MAX_LISTED_DEVICES - 1) *
      (ML_DSA_CHARS + ML_KEM_CHARS);
    expect(stored).toBeGreaterThan(D1_MAX_RESULT_BYTES);
  });

  it('lets a rotation that takes the stored records past 50 MB commit and read back', async () => {
    const { srv, pq } = await switched(['dev_a', 'dev_b']);
    const wholeRead = () =>
      sqliteD1(srv.db)
        .prepare(
          `SELECT key_hash, record FROM e2ee_pq_public_keys
           WHERE user_id = ? AND generation = 1`
        )
        .bind(USER)
        .all();
    // Removed devices' records up to just below the limit for a read of
    // all of them (about 183 rotations of 63 devices each, below the
    // 256-entry cap): one more device's pair takes it past.
    const pair =
      2 * ('key_hash'.length + 64 + 'record'.length) +
      ML_DSA_CHARS +
      ML_KEM_CHARS;
    const base = resultBytes(
      (await wholeRead()).results as Record<string, unknown>[]
    );
    const pairs = Math.floor((D1_MAX_RESULT_BYTES - base) / pair);
    expect(pairs).toBeLessThan(205 * 63);
    storeRemovedDeviceRecords(srv, pq, pairs);
    const stored = storedKeys(srv);
    await expect(wholeRead()).resolves.toBeDefined();
    // Still readable as a whole before the rotation.
    expect((await account(srv)).current?.entries).toHaveLength(pq.chain.length);

    // A rotation removing a device commits and answers with the account.
    const mark = srv.results.length;
    const response = await rotate(srv, pq, 'dev_b', 'dev_c');
    expect(response.status, await response.clone().text()).toBe(200);
    const answered = (await response.json()) as E2eeAccountResponse;
    expect(answered.current?.entries).toHaveLength(pq.chain.length);
    // The head's keys, and dev_b's announced ones (announcements stay
    // served after the floor); none of the removed devices' records.
    expect(answered.current?.pq?.keys.map((k) => k.keyHash)).toEqual(
      await headKeys(pq, ['dev_a', 'dev_b', 'dev_c'])
    );
    // No statement of the append or its readback returned more than the
    // served bound, though the generation keeps every record.
    expect(largestKeyRead(srv, mark)).toBeLessThan(
      MAX_SERVED_PQ_KEY_RECORDS * (MAX_PQ_RECORD_CHARS + 100)
    );
    expect(storedKeys(srv)).toBe(stored + 2);
    // Which a read of every stored record could no longer return.
    await expect(wholeRead()).rejects.toThrow(/maximum response size/);

    // Every later read is served too: the account and a contact lookup.
    expect((await account(srv)).current?.pq?.keys).toEqual(
      answered.current?.pq?.keys
    );
    const lookup = await srv.call(
      'GET',
      `/api/e2ee/users/${USER}/device-list`,
      { user: USER }
    );
    expect(lookup.status, await lookup.clone().text()).toBe(200);
    const listed = (await lookup.json()) as E2eeContactDeviceListResponse;
    expect(listed.identity?.pqKeys?.map((k) => k.keyHash)).toEqual(
      await headKeys(pq, ['dev_a', 'dev_b', 'dev_c'])
    );
  }, 60_000);

  it('keeps the served records the same size across rotations while the stored ones grow', async () => {
    const { srv, pq } = await switched(['dev_a', 'dev_b']);
    const sizes: number[] = [];
    let previous = 'dev_b';
    for (let round = 0; round < 4; round++) {
      const next = `dev_r${round}`;
      const mark = srv.results.length;
      const response = await rotate(srv, pq, previous, next);
      expect(response.status, await response.clone().text()).toBe(200);
      const served = ((await response.json()) as E2eeAccountResponse).current
        ?.pq?.keys;
      // Never the records of a device removed since, beyond dev_b's,
      // which its announcement names.
      expect(served?.map((k) => k.keyHash)).toEqual(
        await headKeys(pq, ['dev_a', 'dev_b', next])
      );
      sizes.push(largestKeyRead(srv, mark));
      previous = next;
    }
    // Identity, recovery target and two devices, plus the floor's two
    // announced devices: the same records' worth at every round.
    expect(new Set(sizes).size).toBe(1);
    // The generation keeps every device's records: dev_b and each replaced
    // device are no longer served but still stored.
    expect(storedKeys(srv)).toBe(2 + 2 * 2 + 2 * 4);
  });

  it('serves the announced records before the floor', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER, ['dev_a', 'dev_b']);
    await announceAll(srv, pq);
    const served = (await account(srv)).current?.pq;
    expect(served?.announcements.map((a) => a.deviceId)).toEqual([
      'dev_a',
      'dev_b'
    ]);
    const announced: string[] = [];
    for (const id of ['dev_a', 'dev_b']) {
      const device = pq.devices.get(id)!;
      announced.push(
        await hex('ML-DSA-65', device.mlDsa.publicKey),
        await hex('ML-KEM-768', device.mlKem.publicKey)
      );
    }
    expect(served?.keys.map((k) => k.keyHash)).toEqual(announced.sort());
  });

  it('completes the records of a head appended between its prefetch and the batch', async () => {
    // The prefetch sees an older head (here the classical genesis, which
    // certifies nothing), as if a rotation landed just after it.
    const db = migratedDatabase();
    const base = sqliteD1(db);
    const DB = {
      prepare: (sql: string) =>
        base.prepare(
          sql.includes('SELECT entry FROM e2ee_device_list_entries') &&
            sql.includes('ORDER BY sequence DESC LIMIT 1')
            ? sql.replace(
                'ORDER BY sequence DESC LIMIT 1',
                'ORDER BY sequence LIMIT 1'
              )
            : sql
        ),
      batch: (statements: D1PreparedStatement[]) => base.batch(statements)
    };
    const srv = newServer([], db, { ...PQ_SWITCH_OPEN, DB });
    const { pq } = await switched(['dev_a'], srv);
    const keys = (await account(srv)).current?.pq?.keys;
    expect(keys?.map((k) => k.keyHash)).toEqual(await headKeys(pq, ['dev_a']));
    // Served in hash order, each once.
    expect(keys?.map((k) => k.keyHash)).toEqual(
      [...new Set(keys?.map((k) => k.keyHash))].sort()
    );
  });
});
