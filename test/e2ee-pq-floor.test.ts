/**
 * ADR-024 stage (b), amendment 2026-12-02: the Worker side of a switched
 * account's device list. PQ key announcements, the floor (the first device
 * list entry in format version 4) and later version 4 entries over the real
 * Worker and SQLite, the floor rule on every account-scoped write, and
 * migration 0074.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  deviceListEntryHash,
  exportPublicKey,
  fromBase64Url,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  MAX_UNLOCK_TARGETS,
  signDeviceListEntry,
  signRevocationCutoffs,
  toBase64Url,
  toHex,
  type RevocationCutoffs
} from '@openzcad/crypto';
import {
  generateMlKem768KeyPair,
  historicalWrapHash,
  pqPublicKeyHash,
  signHybridRevocationCutoffs,
  signPqDeviceListEntry
} from '@openzcad/crypto/post-quantum';
import type { E2eeAccountResponse } from '@openzcad/shared';
import { batchWithWraps, insertWrap } from '../apps/web/worker/e2ee';
import { readPqFloor } from '../apps/web/worker/e2eePqFloor';
import {
  databaseBefore,
  newServer,
  type Server
} from './support/e2ee-documents';
import {
  announceAll,
  announcementBody,
  appendPq,
  contactsChain,
  appendContact,
  floorFor,
  mlDsaRecord,
  mlKemRecord,
  nextClassicalAddition,
  nextClassicalRevocation,
  nextPqEntry,
  pqAppendBody,
  pqDevice,
  seal1Placeholder,
  seal2Placeholder,
  seedClassicalAccount,
  seedClassicalEntry,
  seedPlaintextContact,
  type PqAccount
} from './support/e2ee-pq';
import { sqliteD1 } from './support/sqlite-d1';

const USER = 'user_pq';
const ANNOUNCE = '/api/e2ee/pq-key-announcements';
const DEVICE_LIST = '/api/e2ee/device-list';
/** The rollout flag that opens the switch to accounts not yet past it. */
const PQ_SWITCH_OPEN = { E2EE_PQ_SWITCH_ENABLED: 'true' };

async function setUp(
  deviceIds: readonly string[] = ['dev_a'],
  options: { passkey?: boolean; announce?: boolean } = {}
) {
  const srv = newServer([], undefined, PQ_SWITCH_OPEN);
  const account = await seedClassicalAccount(srv.db, USER, deviceIds, options);
  if (options.announce !== false) await announceAll(srv, account);
  return { srv, account };
}

/** Switches the account: its floor, on an empty contacts list. */
async function switched(
  deviceIds: readonly string[] = ['dev_a'],
  options: { pending?: readonly string[] } = {}
) {
  const { srv, account } = await setUp(deviceIds, { announce: false });
  for (const id of deviceIds) {
    if (options.pending?.includes(id)) continue;
    const response = await srv.call('POST', ANNOUNCE, {
      user: USER,
      body: await announcementBody(account, id)
    });
    expect(response.status).toBe(201);
  }
  const response = await appendPq(
    srv,
    account,
    await nextPqEntry(account, {
      floor: await floorFor(contactsChain()),
      pending: options.pending
    })
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return { srv, account };
}

const account = async (srv: Server, user = USER) =>
  (await (
    await srv.call('GET', '/api/e2ee/account', { user })
  ).json()) as E2eeAccountResponse;

const count = (srv: Server, table: string) =>
  (
    srv.db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
      .get(USER) as { n: number }
  ).n;

const headSequence = (srv: Server) =>
  (
    srv.db
      .prepare(
        'SELECT MAX(sequence) AS s FROM e2ee_device_list_entries WHERE user_id = ?'
      )
      .get(USER) as { s: number }
  ).s;

async function expectRefused(
  response: Response,
  status: number,
  code?: string
): Promise<void> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  if (code) expect(JSON.parse(text)).toMatchObject({ code });
}

function bytesOf(
  length: number,
  first: number,
  at: [number, number] = [0, first]
) {
  const bytes = new Uint8Array(length).fill(7);
  bytes[0] = first;
  bytes[at[0]] = at[1];
  return toBase64Url(bytes);
}

describe('PQ key announcements', () => {
  it('stores each device’s announcement and serves it with its key records', async () => {
    const { srv, account: pq } = await setUp(['dev_a', 'dev_b']);
    const served = (await account(srv)).current!.pq!;
    expect(served.announcements.map((a) => a.deviceId).sort()).toEqual([
      'dev_a',
      'dev_b'
    ]);
    const dev = pq.devices.get('dev_a')!;
    const hashes = served.keys.map((k) => k.keyHash);
    expect(hashes).toContain(
      toHex(await pqPublicKeyHash('ML-DSA-65', dev.mlDsa.publicKey))
    );
    expect(hashes).toContain(
      toHex(await pqPublicKeyHash('ML-KEM-768', dev.mlKem.publicKey))
    );
    expect(served.keys).toHaveLength(4);
    const record = served.keys.find((k) => k.record === mlDsaRecord(dev.mlDsa));
    expect(record).toBeDefined();
  });

  it('replaces an earlier announcement and drops the records only it named', async () => {
    const { srv, account: pq } = await setUp();
    const old = pq.devices.get('dev_a')!;
    pq.devices.set('dev_a', {
      ...old,
      mlKem: await generateMlKem768KeyPair()
    });
    const again = await srv.call('POST', ANNOUNCE, {
      user: USER,
      body: await announcementBody(pq, 'dev_a', { issuedAt: 1_760_000_000_900 })
    });
    expect(again.status).toBe(201);
    const served = (await account(srv)).current!.pq!;
    expect(served.announcements).toHaveLength(1);
    expect(served.keys.map((k) => k.record).sort()).toEqual(
      [
        mlDsaRecord(old.mlDsa),
        mlKemRecord(pq.devices.get('dev_a')!.mlKem)
      ].sort()
    );
  });

  it('refuses malformed, truncated and oversized announcements before storing anything', async () => {
    const { srv, account: pq } = await setUp(['dev_a'], { announce: false });
    const good = await announcementBody(pq, 'dev_a');
    const statement = fromBase64Url(good.statement as string);
    const wrongVersion = statement.slice();
    wrongVersion[3] = 2;
    const record = fromBase64Url(good.mlDsaKey as string);
    const recordVersion = record.slice();
    recordVersion[3] = 2;
    const cases: [string, Record<string, unknown>, number][] = [
      ['no generation', { generation: undefined }, 400],
      ['statement too long', { statement: 'A'.repeat(532) }, 400],
      ['statement version 2', { statement: toBase64Url(wrongVersion) }, 400],
      [
        'statement truncated',
        { statement: toBase64Url(statement.subarray(0, -1)) },
        400
      ],
      ['signature truncated', { signature: bytesOf(64, 1) }, 400],
      ['signature too long', { signature: bytesOf(66, 1) }, 400],
      ['hybrid signature', { signature: bytesOf(1 + 64 + 3309, 2) }, 400],
      ['signature version 2', { signature: bytesOf(65, 2) }, 400],
      [
        'ML-DSA record truncated',
        { mlDsaKey: toBase64Url(record.subarray(0, -1)) },
        400
      ],
      [
        'ML-DSA record too long',
        { mlDsaKey: toBase64Url(Uint8Array.of(...record, 0)) },
        400
      ],
      [
        'ML-DSA record version 2',
        { mlDsaKey: toBase64Url(recordVersion) },
        400
      ],
      [
        'records swapped',
        { mlDsaKey: good.mlKemKey, mlKemKey: good.mlDsaKey },
        400
      ],
      [
        'another ML-KEM key',
        { mlKemKey: mlKemRecord(await generateMlKem768KeyPair()) },
        400
      ],
      ['stale generation', { generation: 2 }, 409]
    ];
    for (const [name, change, status] of cases) {
      const response = await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: { ...good, ...change }
      });
      expect(response.status, name).toBe(status);
    }
    expect(count(srv, 'e2ee_pq_key_announcements')).toBe(0);
    expect(count(srv, 'e2ee_pq_public_keys')).toBe(0);
  });

  it('refuses an announcement from a device the list does not hold, or signed by another key', async () => {
    const { srv, account: pq } = await setUp(['dev_a'], { announce: false });
    pq.devices.set('dev_x', await pqDevice('dev_x'));
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_x')
      }),
      400,
      'E2EE_KEYS_INVALID'
    );
    // dev_a's statement signed by dev_x's key.
    const real = pq.devices.get('dev_a')!;
    pq.devices.set('dev_a', {
      ...real,
      signing: pq.devices.get('dev_x')!.signing
    });
    const forged = await announcementBody(pq, 'dev_a');
    pq.devices.set('dev_a', real);
    await expectRefused(
      await srv.call('POST', ANNOUNCE, { user: USER, body: forged }),
      400,
      'E2EE_KEYS_INVALID'
    );
    expect(count(srv, 'e2ee_pq_key_announcements')).toBe(0);
  });

  it('refuses an announcement once the account has switched', async () => {
    const { srv, account: pq } = await switched();
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_a', {
          issuedAt: 1_760_000_009_000
        })
      }),
      409,
      'E2EE_PQ_SWITCHED'
    );
  });

  it('drops the announcement of a device a later entry removes', async () => {
    const { srv, account: pq } = await setUp(['dev_a', 'dev_b']);
    await seedClassicalEntry(
      srv.db,
      pq,
      await nextClassicalRevocation(pq, 'dev_b')
    );
    pq.devices.delete('dev_b');
    const again = await srv.call('POST', ANNOUNCE, {
      user: USER,
      body: await announcementBody(pq, 'dev_a', { issuedAt: 1_760_000_009_000 })
    });
    expect(again.status).toBe(201);
    const served = (await account(srv)).current!.pq!;
    expect(served.announcements.map((a) => a.deviceId)).toEqual(['dev_a']);
    expect(served.keys).toHaveLength(2);
  });
});

describe('the post-quantum floor', () => {
  it('stores the floor with the keys it certifies, and reads it back by the floor contract', async () => {
    const { srv, account: pq } = await switched();
    const floorHash = toHex(await deviceListEntryHash(pq.chain[1]!.entry));
    expect(await readPqFloor(srv.env.DB as D1Database, USER, 1)).toEqual({
      sequence: 1,
      entryHash: floorHash,
      contactsHead: null
    });
    expect(await readPqFloor(srv.env.DB as D1Database, USER, 2)).toBeNull();
    const row = srv.db
      .prepare(
        'SELECT signature FROM e2ee_device_list_entries WHERE user_id = ? AND sequence = 1'
      )
      .get(USER) as { signature: string };
    expect(row.signature).toHaveLength(4499);
    const served = (await account(srv)).current!;
    const records = served.pq!.keys.map((k) => k.record);
    expect(records).toContain(mlDsaRecord(pq.identityMlDsa));
    expect(records).toContain(mlKemRecord(pq.recoveryMlKem));
    // Only Seal 2 account-key copies remain after the floor's rotation.
    const wraps = srv.db
      .prepare(
        `SELECT target_id, wrapped FROM e2ee_key_wraps
         WHERE user_id = ? AND purpose = 'account-key'`
      )
      .all(USER) as { target_id: string; wrapped: string }[];
    expect(wraps.map((w) => w.target_id).sort()).toEqual(['dev_a', 'rk_1']);
    for (const wrap of wraps) expect(fromBase64Url(wrap.wrapped)[0]).toBe(2);
  });

  it('reads no floor for an account that has not switched', async () => {
    const { srv } = await setUp();
    expect(await readPqFloor(srv.env.DB as D1Database, USER, 1)).toBeNull();
  });

  it('refuses a floor whose certified keys have no record, or that brings keys it does not certify', async () => {
    const { srv, account: pq } = await setUp();
    const entry = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body } = await pqAppendBody(pq, entry);
    const cases: [string, unknown][] = [
      ['no records', undefined],
      ['no identity record', [mlKemRecord(pq.recoveryMlKem)]],
      ['no target record', [mlDsaRecord(pq.identityMlDsa)]],
      [
        'an uncertified record',
        [
          mlDsaRecord(pq.identityMlDsa),
          mlKemRecord(pq.recoveryMlKem),
          mlKemRecord(await generateMlKem768KeyPair())
        ]
      ],
      [
        'a record twice',
        [
          mlDsaRecord(pq.identityMlDsa),
          mlKemRecord(pq.recoveryMlKem),
          mlKemRecord(pq.recoveryMlKem)
        ]
      ],
      [
        'a truncated record',
        [
          mlDsaRecord(pq.identityMlDsa).slice(0, -1),
          mlKemRecord(pq.recoveryMlKem)
        ]
      ],
      ['too many records', Array.from({ length: 146 }, () => 'A')],
      ['not a list', 'records']
    ];
    for (const [name, pqKeys] of cases) {
      const response = await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: { ...body, pqKeys }
      });
      expect(response.status, name).toBe(400);
    }
    expect(headSequence(srv)).toBe(0);
    expect(count(srv, 'e2ee_pq_public_keys')).toBe(2);
  });

  it('refuses a version 4 entry whose hybrid signature is truncated, oversized, classical or wrong', async () => {
    const { srv, account: pq } = await setUp(['dev_a', 'dev_b']);
    const entry = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body, signed } = await pqAppendBody(pq, entry);
    const tampered = signed.signature.slice();
    tampered[1 + 64 + 100]! ^= 1;
    const ecdsaTampered = signed.signature.slice();
    ecdsaTampered[10]! ^= 1;
    const cases: [string, string, number][] = [
      ['truncated', toBase64Url(signed.signature.subarray(0, -1)), 400],
      ['oversized', toBase64Url(Uint8Array.of(...signed.signature, 0)), 400],
      ['version 1 length', bytesOf(65, 1), 400],
      ['version byte 1', bytesOf(1 + 64 + 3309, 1), 400],
      ['ML-DSA half wrong', toBase64Url(tampered), 400],
      ['ECDSA half wrong', toBase64Url(ecdsaTampered), 400]
    ];
    for (const [name, signature, status] of cases) {
      const response = await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: { ...body, signature }
      });
      expect(response.status, name).toBe(status);
    }
    // A hybrid signature on a classical entry is refused as well.
    const v1 = await nextClassicalRevocation(pq, 'dev_b');
    const v1Signed = await signDeviceListEntry(pq.identity.privateKey, v1);
    await expectRefused(
      await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: {
          generation: 1,
          entry: toBase64Url(v1Signed.entry),
          signature: toBase64Url(signed.signature),
          wraps: []
        }
      }),
      400
    );
    expect(headSequence(srv)).toBe(0);
  });

  it('refuses Seal 1 deliveries at and after the floor', async () => {
    const { srv, account: pq } = await setUp();
    const entry = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body } = await pqAppendBody(pq, entry);
    for (const [purpose, targetId] of [
      ['account-key', 'dev_a'],
      ['account-key', 'rk_1'],
      ['identity-key', 'rk_1']
    ] as const) {
      const wraps = (body.wraps as { purpose: string; targetId: string }[]).map(
        (w) =>
          w.purpose === purpose && w.targetId === targetId
            ? { ...w, wrapped: seal1Placeholder() }
            : w
      );
      await expectRefused(
        await srv.call('POST', DEVICE_LIST, {
          user: USER,
          body: { ...body, wraps }
        }),
        409,
        'E2EE_PQ_SEAL_REQUIRED'
      );
    }
    expect(headSequence(srv)).toBe(0);
  });

  it('requires the floor to rotate to a fresh account key', async () => {
    const { srv, account: pq } = await setUp();
    const entry = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain()),
      rotate: false
    });
    const { body } = await pqAppendBody(pq, entry);
    const response = await srv.call('POST', DEVICE_LIST, {
      user: USER,
      body: {
        ...body,
        // Only the target migration's wraps: nothing a rotation brings.
        wraps: (body.wraps as { purpose: string }[]).filter(
          (w) => w.purpose !== 'account-key' && w.purpose !== 'encryption-key'
        )
      }
    });
    // The chain verifier refuses it, before any wrap is looked at.
    expect(
      ((await response.clone().json()) as { error: string }).error
    ).toMatch(/PQ floor but does not rotate/);
    await expectRefused(response, 400, 'E2EE_KEYS_INVALID');
    expect(headSequence(srv)).toBe(0);
  });

  it('requires the floor to migrate each kept target: a fresh identity seal and target key', async () => {
    const { srv, account: pq } = await setUp();
    const entry = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body } = await pqAppendBody(pq, entry);
    for (const purpose of [
      'identity-key',
      'unlock-target-key',
      'account-key'
    ]) {
      const wraps = (
        body.wraps as { purpose: string; targetId: string }[]
      ).filter((w) => !(w.purpose === purpose && w.targetId === 'rk_1'));
      const response = await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: { ...body, wraps }
      });
      expect(response.status, purpose).toBe(400);
    }
    expect(headSequence(srv)).toBe(0);
  });

  it('keeps a pending device listed but seals nothing new to it', async () => {
    const { srv, account: pq } = await switched(['dev_a', 'dev_b'], {
      pending: ['dev_b']
    });
    const head = pq.entries.at(-1)!;
    expect(head.devices.map((d) => d.deviceId)).toEqual(['dev_a', 'dev_b']);
    const wraps = srv.db
      .prepare(
        `SELECT target_id FROM e2ee_key_wraps
         WHERE user_id = ? AND purpose = 'account-key'`
      )
      .all(USER) as { target_id: string }[];
    expect(wraps.map((w) => w.target_id).sort()).toEqual(['dev_a', 'rk_1']);
    // A rotation that also seals to the pending device is refused.
    const next = await nextPqEntry(pq, { rotate: true, pending: ['dev_b'] });
    const { body } = await pqAppendBody(pq, next);
    const response = await srv.call('POST', DEVICE_LIST, {
      user: USER,
      body: {
        ...body,
        wraps: [
          ...(body.wraps as unknown[]),
          {
            purpose: 'account-key',
            targetId: 'dev_b',
            wrapped: seal2Placeholder()
          }
        ]
      }
    });
    expect(
      ((await response.clone().json()) as { error: string }).error
    ).toMatch(/dev_b has no post-quantum key/);
    await expectRefused(response, 400);
    expect(headSequence(srv)).toBe(1);
    // Without it, the rotation lands and reaches only dev_a and rk_1.
    expect((await appendPq(srv, pq, next)).status).toBe(200);
  });

  it('keeps the Seal 1 historical wrap a floor names, and refuses one naming another record', async () => {
    const { srv, account: pq } = await setUp(['dev_a'], { passkey: true });
    // The un-migrated passkey's Seal 1 account-key record, from before.
    const record = fromBase64Url(seal1Placeholder());
    srv.db
      .prepare(
        `INSERT INTO e2ee_key_wraps
           (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
         VALUES (?, 1, 'account-key', 'pk_1', 0, ?, '2026-12-01T00:00:00.000Z')`
      )
      .run(USER, toBase64Url(record));
    const floorNaming = (recordHash: Uint8Array) =>
      nextPqEntry(pq, {
        floor: {
          contactsHead: null,
          historicalWraps: [{ targetId: 'pk_1', recordHash }]
        }
      });
    await expectRefused(
      await appendPq(srv, pq, await floorNaming(new Uint8Array(32).fill(4))),
      409,
      'E2EE_HISTORICAL_WRAP_CONFLICT'
    );
    expect(headSequence(srv)).toBe(0);
    const response = await appendPq(
      srv,
      pq,
      await floorNaming(await historicalWrapHash(record))
    );
    expect(response.status, await response.clone().text()).toBe(200);
    // The floor's rotation kept it, and sealed nothing new to the passkey.
    expect(
      srv.db
        .prepare(
          `SELECT key_sequence, wrapped FROM e2ee_key_wraps
           WHERE user_id = ? AND target_id = 'pk_1'`
        )
        .all(USER)
        .map((row) => ({ ...row }))
    ).toEqual([{ key_sequence: 0, wrapped: toBase64Url(record) }]);
  });

  it('refuses a version 1 device-list entry after the floor, and takes a version 4 one', async () => {
    const { srv, account: pq } = await switched(['dev_a', 'dev_b']);
    const classical = await signDeviceListEntry(
      pq.identity.privateKey,
      await nextClassicalRevocation(pq, 'dev_b')
    );
    await expectRefused(
      await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: {
          generation: 1,
          entry: toBase64Url(classical.entry),
          signature: toBase64Url(classical.signature),
          wraps: [],
          history: { generation: 1, keySequence: 1, wrapped: bytesOf(41, 2) }
        }
      }),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    // A version 4 entry adding a device brings that device's key records.
    const added = await nextPqEntry(pq, { addDevices: ['dev_c'] });
    const dev = pq.devices.get('dev_c')!;
    await expectRefused(await appendPq(srv, pq, added), 400);
    const response = await appendPq(srv, pq, added, {
      pqKeys: [mlDsaRecord(dev.mlDsa), mlKemRecord(dev.mlKem)]
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(headSequence(srv)).toBe(2);
    // The floor stays the first version 4 entry.
    expect(
      (await readPqFloor(srv.env.DB as D1Database, USER, 1))?.sequence
    ).toBe(1);
  });

  it('refuses post-quantum fields where they do not belong', async () => {
    const { srv, account: pq } = await switched();
    const next = await nextPqEntry(pq, { rotate: true });
    const { body } = await pqAppendBody(pq, next);
    // Only the floor names the contacts list.
    await expectRefused(
      await srv.call('POST', DEVICE_LIST, {
        user: USER,
        body: { ...body, contactsRecordHash: 'ab'.repeat(32) }
      }),
      400
    );
    // A second floor is not a floor.
    const second = await nextPqEntry(pq, {
      floor: { contactsHead: null, historicalWraps: [] }
    });
    await expectRefused(await appendPq(srv, pq, second), 400);
    expect(headSequence(srv)).toBe(1);

    // Only a version 4 entry carries key records.
    const { srv: other, account: classic } = await setUp(['dev_a', 'dev_b']);
    const v1 = await signDeviceListEntry(
      classic.identity.privateKey,
      await nextClassicalRevocation(classic, 'dev_b')
    );
    await expectRefused(
      await other.call('POST', DEVICE_LIST, {
        user: USER,
        body: {
          generation: 1,
          entry: toBase64Url(v1.entry),
          signature: toBase64Url(v1.signature),
          wraps: [],
          pqKeys: [mlDsaRecord(classic.identityMlDsa)]
        }
      }),
      400
    );
  });

  it('refuses a device list that starts in version 4, at setup', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const { account: pq } = await setUp();
    const floor = await nextPqEntry(pq, {
      floor: { contactsHead: null, historicalWraps: [] }
    });
    const genesis = { ...floor, userId: 'user_fresh' };
    const signed = await signPqDeviceListEntry(pq.hybrid, genesis);
    await expectRefused(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: {
          identityKey: toBase64Url(pq.identityRaw),
          entry: toBase64Url(signed.entry),
          signature: toBase64Url(signed.signature),
          wraps: []
        }
      }),
      501,
      'E2EE_PQ_UNAVAILABLE'
    );
  });
});

describe('the switch rollout flag (E2EE_PQ_SWITCH_ENABLED)', () => {
  it('refuses announcements and the floor while the switch is closed to the account, storing nothing', async () => {
    const { srv, account: pq } = await setUp(['dev_a'], { announce: false });
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_a')
      }),
      403,
      'E2EE_PQ_SWITCH_CLOSED'
    );
    expect(count(srv, 'e2ee_pq_key_announcements')).toBe(0);
    expect(count(srv, 'e2ee_pq_public_keys')).toBe(0);
    // Announced while it was open, the floor is refused once it closes.
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'true';
    await announceAll(srv, pq);
    const keys = count(srv, 'e2ee_pq_public_keys');
    const wraps = count(srv, 'e2ee_key_wraps');
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    await expectRefused(
      await appendPq(
        srv,
        pq,
        await nextPqEntry(pq, { floor: await floorFor(contactsChain()) })
      ),
      403,
      'E2EE_PQ_SWITCH_CLOSED'
    );
    expect(headSequence(srv)).toBe(0);
    expect(count(srv, 'e2ee_pq_public_keys')).toBe(keys);
    expect(count(srv, 'e2ee_key_wraps')).toBe(wraps);
    // Unset is closed too.
    delete srv.env.E2EE_PQ_SWITCH_ENABLED;
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_a', {
          issuedAt: 1_760_000_009_000
        })
      }),
      403,
      'E2EE_PQ_SWITCH_CLOSED'
    );
  });

  it('keeps taking a switched account’s version 4 appends with the switch closed', async () => {
    const { srv, account: pq } = await switched(['dev_a', 'dev_b']);
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    const added = await nextPqEntry(pq, { addDevices: ['dev_c'] });
    const dev = pq.devices.get('dev_c')!;
    const response = await appendPq(srv, pq, added, {
      pqKeys: [mlDsaRecord(dev.mlDsa), mlKemRecord(dev.mlKem)]
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(headSequence(srv)).toBe(2);
    // An announcement now is refused as switched, not as closed.
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_a', {
          issuedAt: 1_760_000_009_000
        })
      }),
      409,
      'E2EE_PQ_SWITCHED'
    );
  });

  it('refuses a version 4 genesis as closed first, then as Seal 1 delivered, before refusing the format', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const { account: pq } = await setUp();
    const floor = await nextPqEntry(pq, {
      floor: { contactsHead: null, historicalWraps: [] }
    });
    const signed = await signPqDeviceListEntry(pq.hybrid, {
      ...floor,
      userId: 'user_fresh'
    });
    const setup = () =>
      srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: {
          identityKey: toBase64Url(pq.identityRaw),
          entry: toBase64Url(signed.entry),
          signature: toBase64Url(signed.signature),
          wraps: [
            {
              purpose: 'account-key',
              targetId: 'dev_a',
              wrapped: seal1Placeholder()
            }
          ]
        }
      });
    // #2599's delivery check answers before the genesis refusal (501).
    await expectRefused(await setup(), 409, 'E2EE_PQ_SEAL_REQUIRED');
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    await expectRefused(await setup(), 403, 'E2EE_PQ_SWITCH_CLOSED');
    expect(
      srv.db
        .prepare('SELECT COUNT(*) AS n FROM e2ee_identities WHERE user_id = ?')
        .get('user_fresh')
    ).toEqual({ n: 0 });
  });
});

describe('Seal 2 records before the floor', () => {
  /** A classical append adding `dev_b`, its account key in `wrapped`. */
  async function addition(srv: Server, pq: PqAccount, wrapped: string) {
    const signed = await signDeviceListEntry(
      pq.identity.privateKey,
      await nextClassicalAddition(pq, 'dev_b')
    );
    return srv.call('POST', DEVICE_LIST, {
      user: USER,
      body: {
        generation: 1,
        entry: toBase64Url(signed.entry),
        signature: toBase64Url(signed.signature),
        wraps: [{ purpose: 'account-key', targetId: 'dev_b', wrapped }]
      }
    });
  }

  const wrapsOf = (srv: Server, targetId: string) =>
    srv.db
      .prepare(
        `SELECT purpose, wrapped FROM e2ee_key_wraps
         WHERE user_id = ? AND target_id = ?`
      )
      .all(USER, targetId)
      .map((row) => ({ ...row }));

  for (const flag of ['false', 'true']) {
    it(`refuses one in a classical append, storing nothing (switch ${flag === 'true' ? 'open' : 'closed'})`, async () => {
      const { srv, account: pq } = await setUp();
      srv.env.E2EE_PQ_SWITCH_ENABLED = flag;
      await expectRefused(
        await addition(srv, pq, seal2Placeholder()),
        400,
        'E2EE_PQ_SEAL_BEFORE_FLOOR'
      );
      expect(headSequence(srv)).toBe(0);
      expect(wrapsOf(srv, 'dev_b')).toEqual([]);
      // The same append delivering Seal 1 lands.
      const sealed = seal1Placeholder();
      const response = await addition(srv, pq, sealed);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(wrapsOf(srv, 'dev_b')).toEqual([
        { purpose: 'account-key', wrapped: sealed }
      ]);
    });
  }

  it('refuses one at setup, in an identity replacement and in an approval, storing nothing', async () => {
    const { srv, account: pq } = await setUp();
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    // Setup: a fresh account's classical genesis.
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const genesis = await signDeviceListEntry(pq.identity.privateKey, {
      ...pq.entries[0]!,
      userId: 'user_fresh'
    });
    await expectRefused(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: {
          identityKey: toBase64Url(pq.identityRaw),
          entry: toBase64Url(genesis.entry),
          signature: toBase64Url(genesis.signature),
          wraps: [
            {
              purpose: 'account-key',
              targetId: 'dev_a',
              wrapped: seal2Placeholder()
            }
          ]
        }
      }),
      400,
      'E2EE_PQ_SEAL_BEFORE_FLOOR'
    );
    expect(
      srv.db
        .prepare('SELECT COUNT(*) AS n FROM e2ee_identities WHERE user_id = ?')
        .get('user_fresh')
    ).toEqual({ n: 0 });
    // A classical identity replacement.
    await expectRefused(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: {
          generation: 2,
          identityKey: toBase64Url(pq.identityRaw),
          entry: toBase64Url(pq.chain[0]!.entry),
          signature: toBase64Url(pq.chain[0]!.signature),
          wraps: [
            {
              purpose: 'identity-key',
              targetId: 'rk_1',
              wrapped: seal2Placeholder()
            }
          ],
          transition: {
            statement: bytesOf(120, 0x4f),
            signature: bytesOf(65, 1)
          }
        }
      }),
      400,
      'E2EE_PQ_SEAL_BEFORE_FLOOR'
    );
    expect(count(srv, 'e2ee_identities')).toBe(1);
    // A read-only approval's copy: refused by its version byte, at a
    // Seal 1 record's length.
    const request = await srv.call('POST', '/api/e2ee/approvals', {
      user: USER,
      body: {
        deviceId: 'dev_new',
        label: 'New device',
        signingKey: toBase64Url(
          await exportPublicKey((await generateSigningKeyPair(false)).publicKey)
        ),
        unlockKey: toBase64Url(
          await exportPublicKey((await generateEncryptionKeyPair()).publicKey)
        )
      }
    });
    expect(request.status).toBe(201);
    const { id } = (await request.json()) as { id: string };
    const versioned = fromBase64Url(seal1Placeholder());
    versioned[0] = 2;
    await expectRefused(
      await srv.call('POST', `/api/e2ee/approvals/${id}/complete`, {
        user: USER,
        body: {
          grant: {
            statement: bytesOf(200, 0x4f, [3, 1]),
            signature: bytesOf(65, 1)
          },
          sealedAccountKey: toBase64Url(versioned)
        }
      }),
      400,
      'E2EE_PQ_SEAL_BEFORE_FLOOR'
    );
    expect(wrapsOf(srv, 'dev_new')).toEqual([]);
  });

  it('lets a Seal 1 repair replace a stored Seal 2 copy, instead of keeping it and succeeding', async () => {
    const { srv, account: pq } = await setUp();
    // A Seal 2 copy an earlier Worker let a pre-floor account store.
    srv.db
      .prepare(
        `INSERT INTO e2ee_key_wraps
           (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
         VALUES (?, 1, 'account-key', 'dev_b', 0, ?, '2026-12-01T00:00:00.000Z')`
      )
      .run(USER, seal2Placeholder());
    const repaired = seal1Placeholder();
    const response = await addition(srv, pq, repaired);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(wrapsOf(srv, 'dev_b')).toEqual([
      { purpose: 'account-key', wrapped: repaired }
    ]);
  });

  it('fails the batch, from the floor on, rather than keep a Seal 2 record over a Seal 1 one sent', async () => {
    const { srv } = await switched(['dev_a']);
    const db = srv.env.DB as D1Database;
    const before = wrapsOf(srv, 'dev_a');
    expect(fromBase64Url(before[0]!.wrapped as string)[0]).toBe(2);
    // No route sends one (each checks Seal 2 first and fences the floor),
    // so the statement itself: a Seal 1 replacement of K₂'s copy.
    const statement = insertWrap(
      db,
      USER,
      1,
      1,
      {
        purpose: 'account-key',
        targetId: 'dev_a',
        wrapped: seal1Placeholder()
      },
      '2026-12-03T00:00:00.000Z',
      { sql: '1 = 1', binds: [] }
    );
    const marker = db
      .prepare(
        `UPDATE e2ee_key_wraps SET updated_at = 'touched'
         WHERE user_id = ? AND target_id = 'rk_1' AND purpose = 'account-key'`
      )
      .bind(USER);
    await expect(batchWithWraps(db, [marker, statement])).rejects.toMatchObject(
      { status: 409, code: 'E2EE_PQ_SEAL_REQUIRED' }
    );
    // Nothing of the batch landed.
    expect(wrapsOf(srv, 'dev_a')).toEqual(before);
    expect(
      srv.db
        .prepare(
          `SELECT COUNT(*) AS n FROM e2ee_key_wraps WHERE updated_at = 'touched'`
        )
        .get()
    ).toEqual({ n: 0 });
  });
});

describe('the floor append’s batch', () => {
  /**
   * Runs `race` once, just before the floor's entry insert (the batch's
   * first statement): another request's write that landed between the
   * Worker's checks and its batch.
   */
  function raceBeforeEntryInsert(srv: Server, race: () => void): void {
    let armed = true;
    srv.env.DB = sqliteD1(srv.db, {
      onStatement(sql) {
        if (armed && sql.includes('INSERT INTO e2ee_device_list_entries')) {
          armed = false;
          race();
        }
      }
    });
  }

  it('refuses the floor when an announcement pruned a key record it certifies after the check', async () => {
    const { srv, account: pq } = await setUp(['dev_a', 'dev_b']);
    const pruned = toHex(
      await pqPublicKeyHash(
        'ML-KEM-768',
        pq.devices.get('dev_b')!.mlKem.publicKey
      )
    );
    // dev_b announcing a new ML-KEM key prunes the record of its old one.
    raceBeforeEntryInsert(srv, () => {
      srv.db
        .prepare(
          'DELETE FROM e2ee_pq_public_keys WHERE user_id = ? AND key_hash = ?'
        )
        .run(USER, pruned);
    });
    const keys = count(srv, 'e2ee_pq_public_keys');
    await expectRefused(
      await appendPq(
        srv,
        pq,
        await nextPqEntry(pq, { floor: await floorFor(contactsChain()) })
      ),
      409,
      'E2EE_DEVICE_LIST_CONFLICT'
    );
    expect(headSequence(srv)).toBe(0);
    expect(await readPqFloor(srv.env.DB as D1Database, USER, 1)).toBeNull();
    // Nor did the records the request brought land without it.
    expect(count(srv, 'e2ee_pq_public_keys')).toBe(keys - 1);
  });

  it('binds at most 100 parameters per statement at the maximum counts', async () => {
    // Every unlock target but the recovery key an un-migrated passkey: the
    // most historical wraps a floor can name.
    const passkeys = MAX_UNLOCK_TARGETS - 1;
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER, ['dev_a', 'dev_b'], {
      passkeys
    });
    await announceAll(srv, pq);
    const historicalWraps = [];
    for (let index = 1; index <= passkeys; index += 1) {
      const record = fromBase64Url(seal1Placeholder());
      record[record.length - 1] = index;
      srv.db
        .prepare(
          `INSERT INTO e2ee_key_wraps
             (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
           VALUES (?, 1, 'account-key', ?, 0, ?, '2026-12-01T00:00:00.000Z')`
        )
        .run(USER, `pk_${index}`, toBase64Url(record));
      historicalWraps.push({
        targetId: `pk_${index}`,
        recordHash: await historicalWrapHash(record)
      });
    }
    // A contacts head to fence on.
    const chain = contactsChain();
    const contactsRecordHash = await seedPlaintextContact(srv.db, pq, chain);
    // The floor also removes a device, with its cutoffs.
    const floor = await nextPqEntry(pq, {
      floor: { ...(await floorFor(chain)), historicalWraps },
      revokeDevices: ['dev_b']
    });
    const cutoffs = await signHybridRevocationCutoffs(pq.hybrid, {
      userId: USER,
      generation: 1,
      entrySequence: floor.sequence,
      entryHash: await deviceListEntryHash(
        (await signPqDeviceListEntry(pq.hybrid, floor)).entry
      ),
      issuedAt: 1_760_000_100_000,
      cutoffs: []
    });
    let widest = { sql: '', bound: 0 };
    srv.env.DB = sqliteD1(srv.db, {
      onStatement(sql, bindings) {
        if (bindings.length > widest.bound) {
          widest = { sql, bound: bindings.length };
        }
      }
    });
    const response = await appendPq(srv, pq, floor, {
      contactsRecordHash,
      cutoffs: {
        statement: toBase64Url(cutoffs.statement),
        signature: toBase64Url(cutoffs.signature)
      }
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(widest.bound, widest.sql).toBeLessThanOrEqual(100);
    // Every named historical wrap survived the floor's rotation.
    expect(
      srv.db
        .prepare(
          `SELECT COUNT(*) AS n FROM e2ee_key_wraps
           WHERE user_id = ? AND target_id LIKE 'pk_%'`
        )
        .get(USER)
    ).toEqual({ n: passkeys });
  });
});

describe('the floor rule on other account-scoped writes', () => {
  async function approval(srv: Server): Promise<string> {
    const signing = await generateSigningKeyPair(false);
    const response = await srv.call('POST', '/api/e2ee/approvals', {
      user: USER,
      body: {
        deviceId: 'dev_new',
        label: 'New device',
        signingKey: toBase64Url(await exportPublicKey(signing.publicKey)),
        unlockKey: toBase64Url(
          await exportPublicKey((await generateEncryptionKeyPair()).publicKey)
        )
      }
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  it('refuses version 1 and 2 approval grants and Seal 1 copies after the floor', async () => {
    const { srv } = await switched();
    const id = await approval(srv);
    const complete = (body: Record<string, unknown>) =>
      srv.call('POST', `/api/e2ee/approvals/${id}/complete`, {
        user: USER,
        body
      });
    for (const version of [1, 2]) {
      await expectRefused(
        await complete({
          grant: {
            statement: bytesOf(200, 0x4f, [3, version]),
            signature: bytesOf(65, 1)
          }
        }),
        400,
        'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
      );
    }
    await expectRefused(
      await complete({
        grant: {
          statement: bytesOf(200, 0x4f, [3, 3]),
          signature: bytesOf(1 + 64 + 3309, 2)
        },
        sealedAccountKey: seal1Placeholder()
      }),
      409,
      'E2EE_PQ_SEAL_REQUIRED'
    );
    // Version 3 is the right kind but is not accepted yet.
    await expectRefused(
      await complete({
        grant: {
          statement: bytesOf(200, 0x4f, [3, 3]),
          signature: bytesOf(1 + 64 + 3309, 2)
        }
      }),
      501,
      'E2EE_PQ_UNAVAILABLE'
    );
    // A grant signature longer than a hybrid one is refused by length.
    await expectRefused(
      await complete({
        grant: {
          statement: bytesOf(200, 0x4f, [3, 3]),
          signature: bytesOf(1 + 64 + 3309 + 1, 2)
        }
      }),
      400
    );
  });

  it('refuses a version 1 identity transition after the floor', async () => {
    const { srv, account: pq } = await switched();
    const body = (version: number, signature: string) => ({
      generation: 2,
      identityKey: toBase64Url(pq.identityRaw),
      entry: toBase64Url(pq.chain[0]!.entry),
      signature: toBase64Url(pq.chain[0]!.signature),
      wraps: [],
      transition: { statement: bytesOf(200, 0x4f, [3, version]), signature }
    });
    await expectRefused(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: body(1, bytesOf(65, 1))
      }),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    await expectRefused(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: body(2, bytesOf(1 + 64 + 3309, 2))
      }),
      501,
      'E2EE_PQ_UNAVAILABLE'
    );
    expect(
      (
        srv.db
          .prepare(
            'SELECT MAX(generation) AS g FROM e2ee_identities WHERE user_id = ?'
          )
          .get(USER) as { g: number }
      ).g
    ).toBe(1);
  });

  it('takes version 1 cutoffs only for an entry before the floor, and hybrid ones from it on', async () => {
    const { srv, account: pq } = await setUp(['dev_a', 'dev_b', 'dev_c'], {
      announce: false
    });
    // dev_c is removed before the switch, classically.
    const before = await seedClassicalEntry(
      srv.db,
      pq,
      await nextClassicalRevocation(pq, 'dev_c')
    );
    pq.devices.delete('dev_c');
    await announceAll(srv, pq);
    const floor = await appendPq(
      srv,
      pq,
      await nextPqEntry(pq, { floor: await floorFor(contactsChain()) })
    );
    expect(floor.status).toBe(200);
    const cutoffsFor = (sequence: number, entry: Uint8Array) =>
      deviceListEntryHash(entry).then((entryHash): RevocationCutoffs => ({
        userId: USER,
        generation: 1,
        entrySequence: sequence,
        entryHash,
        issuedAt: 1_760_000_100_000,
        cutoffs: []
      }));
    // The pre-floor revocation's statement stays version 1.
    const old = await signRevocationCutoffs(
      pq.identity.privateKey,
      await cutoffsFor(1, before.entry)
    );
    const stored = await srv.call('PUT', '/api/e2ee/revocation-cutoffs', {
      user: USER,
      body: {
        generation: 1,
        entrySequence: 1,
        statement: toBase64Url(old.statement),
        signature: toBase64Url(old.signature)
      }
    });
    expect(stored.status, await stored.clone().text()).toBe(200);

    // dev_b is removed after it, with hybrid cutoffs only.
    const revoke = await nextPqEntry(pq, {
      revokeDevices: ['dev_b'],
      rotate: true
    });
    const signedEntry = await signPqDeviceListEntry(pq.hybrid, revoke);
    const value = await cutoffsFor(3, signedEntry.entry);
    const classical = await signRevocationCutoffs(
      pq.identity.privateKey,
      value
    );
    await expectRefused(
      await appendPq(srv, pq, revoke, {
        cutoffs: {
          statement: toBase64Url(classical.statement),
          signature: toBase64Url(classical.signature)
        }
      }),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    const hybrid = await signHybridRevocationCutoffs(pq.hybrid, value);
    const accepted = await appendPq(srv, pq, revoke, {
      cutoffs: {
        statement: toBase64Url(hybrid.statement),
        signature: toBase64Url(hybrid.signature)
      }
    });
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    const rows = srv.db
      .prepare(
        `SELECT entry_sequence, length(signature) AS n FROM e2ee_revocation_cutoffs
         WHERE user_id = ? ORDER BY entry_sequence`
      )
      .all(USER) as { entry_sequence: number; n: number }[];
    expect(rows).toEqual([
      { entry_sequence: 1, n: 87 },
      { entry_sequence: 3, n: 4499 }
    ]);
    // Nor may a version 1 statement replace it through the cutoffs route.
    await expectRefused(
      await srv.call('PUT', '/api/e2ee/revocation-cutoffs', {
        user: USER,
        body: {
          generation: 1,
          entrySequence: 3,
          statement: toBase64Url(classical.statement),
          signature: toBase64Url(classical.signature)
        }
      }),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
  });
});

describe('before migration 0074', () => {
  async function older() {
    const srv = newServer([], databaseBefore(74), PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER);
    return { srv, pq };
  }

  it('refuses announcements and version 4 entries with 503 and keeps classical paths working', async () => {
    const { srv, pq } = await older();
    await expectRefused(
      await srv.call('POST', ANNOUNCE, {
        user: USER,
        body: await announcementBody(pq, 'dev_a')
      }),
      503,
      'E2EE_UNAVAILABLE'
    );
    await expectRefused(
      await appendPq(
        srv,
        pq,
        await nextPqEntry(pq, { floor: await floorFor(contactsChain()) })
      ),
      503,
      'E2EE_UNAVAILABLE'
    );
    const served = await account(srv);
    expect(served.current?.pq).toBeUndefined();
    expect(served.current?.entries).toHaveLength(1);
    expect(
      (await appendContact(srv, pq, contactsChain(), 'classical')).status
    ).toBe(201);
  });

  it('keeps every stored row and widens the three signature checks', async () => {
    const { srv, pq } = await older();
    expect(
      (await appendContact(srv, pq, contactsChain(), 'classical')).status
    ).toBe(201);
    const counts = () =>
      ['e2ee_device_list_entries', 'e2ee_contact_entries'].map((table) =>
        count(srv, table)
      );
    const beforeCounts = counts();
    srv.db.exec(
      readFileSync(
        new URL(
          '../apps/web/migrations/0074_e2ee_pq_account_records.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    expect(counts()).toEqual(beforeCounts);
    const insert = (signature: string) =>
      srv.db
        .prepare(
          `INSERT INTO e2ee_device_list_entries
             (user_id, generation, sequence, entry, signature, entry_hash, created_at)
           VALUES (?, 1, 9, 'AAAA', ?, ?, 'now')`
        )
        .run(USER, signature, 'ab'.repeat(32));
    expect(() => insert('A'.repeat(100))).toThrow(/CHECK/);
    insert('A'.repeat(4499));
    // Accepted contacts entries stay immutable after the rebuild.
    expect(() =>
      srv.db.exec(`UPDATE e2ee_contact_entries SET created_at = 'x'`)
    ).toThrow(/E2EE_CONTACT_ENTRY_IMMUTABLE/);
    const triggers = (
      srv.db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`)
        .all() as { name: string }[]
    ).map((t) => t.name);
    for (const name of [
      'e2ee_contact_entry_immutable',
      'block_erasing_e2ee_contact_entry_insert',
      'block_erasing_e2ee_revocation_cutoff_insert',
      'block_erasing_e2ee_revocation_cutoff_update',
      'block_erasing_e2ee_pq_public_key_insert',
      'block_erasing_e2ee_pq_key_announcement_insert',
      'block_erasing_e2ee_pq_key_announcement_update'
    ]) {
      expect(triggers).toContain(name);
    }
  });
});
