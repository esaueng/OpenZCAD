/**
 * The Worker's half of an account's post-quantum switch (ADR-024 stage (b),
 * wave 3B): Seal-2-only account-key delivery from the floor on, the
 * epoch-wrap fence on every path that stores project-key and rejoin-PSK
 * wraps (open issue 2), the pending-device rule, and the historical wraps
 * of un-migrated credentials. The routes run over SQLite with every
 * migration applied; the floor is seeded as the stored version 4 entry
 * the device-list wave appends.
 */
import { readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../apps/web/worker/index';
import {
  accountKeyCommitment,
  deviceListEntryHash,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  sealKey,
  signDeviceListEntry,
  toBase64Url,
  toHex,
  type DeviceListEntry
} from '@openzcad/crypto';
import {
  encodePqDeviceListEntry,
  generateMlKem768KeyPair,
  historicalWrapHash,
  sealKeyV2,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';
import {
  ACCOUNT_KEY_STALE_CODE,
  HISTORICAL_WRAP_CONFLICT_CODE,
  PQ_SEAL_REQUIRED_CODE,
  PQ_UPGRADE_REQUIRED_CODE,
  SEAL_2_RECORD_BYTES,
  checkPqHeadWraps,
  currentWrapsDeletion,
  historicalRetention,
  historicalRetentionHolds
} from '../apps/web/worker/e2eePqAccountKeys';
import {
  PQ_DEVICE_LIST_ENTRY_PREFIX,
  readPqFloor
} from '../apps/web/worker/e2eePqFloor';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const USER = 'user_pq';
const NOW = '2026-12-03T00:00:00.000Z';
const ADDED_AT = 1_700_000_000_000;
const PROJECT = 'proj_pq';

const random = (length: number) =>
  crypto.getRandomValues(new Uint8Array(length));
const hash = () => random(32);
const ecdh = async () =>
  exportPublicKey((await generateEncryptionKeyPair()).publicKey);

interface Fixture {
  /** The identity that signs the device list, and its public key's text. */
  identity: CryptoKeyPair;
  identityKey: string;
  k1: Uint8Array;
  k2: Uint8Array;
  genesis: DeviceListEntry;
  genesisBytes: Uint8Array;
  genesisSignature: Uint8Array;
  genesisHash: Uint8Array;
  floor: PqDeviceListEntry;
  floorBytes: Uint8Array;
  floorHash: Uint8Array;
  /** pk_1's Seal 1 account-key record of K₁: the historical wrap. */
  historical: Uint8Array;
  /** The passkey target's public keys, for real seals. */
  passkey: { ecdh: Uint8Array };
  mlKemPublicKey: Uint8Array;
}

let f: Fixture;

beforeAll(async () => {
  const identity = await generateSigningKeyPair(false);
  const k1 = generateSymmetricKey();
  const k2 = generateSymmetricKey();
  const device = async (deviceId: string) => ({
    deviceId,
    label: deviceId,
    signingKey: await exportPublicKey(
      (await generateSigningKeyPair(false)).publicKey
    ),
    unlockKey: await ecdh(),
    addedAt: ADDED_AT
  });
  const passkeyEcdh = await ecdh();
  const genesis: DeviceListEntry = {
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: ADDED_AT,
    previousIdentityKeyHash: null,
    encryptionKey: await ecdh(),
    accountKeyCommitment: await accountKeyCommitment(k1),
    devices: [await device('dev_a'), await device('dev_b')],
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'rk_1',
        publicKey: await ecdh(),
        addedAt: ADDED_AT
      },
      {
        kind: 'passkey',
        targetId: 'pk_1',
        publicKey: passkeyEcdh,
        addedAt: ADDED_AT
      }
    ],
    revoked: []
  };
  const signed = await signDeviceListEntry(identity.privateKey, genesis);
  const genesisHash = await deviceListEntryHash(signed.entry);
  const historical = await sealKey(passkeyEcdh, k1, {
    purpose: 'account-key',
    userId: USER,
    method: 'passkey-prf',
    unlockId: 'pk_1'
  });
  // dev_a announced its post-quantum keys; dev_b did not and is pending.
  // The recovery key migrated at the floor; the passkey did not.
  const floor: PqDeviceListEntry = {
    ...genesis,
    sequence: 1,
    previousEntryHash: genesisHash,
    issuedAt: ADDED_AT + 1,
    accountKeyCommitment: await accountKeyCommitment(k2),
    identityMlDsaKeyHash: hash(),
    devices: [
      {
        ...genesis.devices[0]!,
        pq: { mlDsaKeyHash: hash(), mlKemKeyHash: hash() }
      },
      { ...genesis.devices[1]!, pq: null }
    ],
    unlockTargets: [
      { ...genesis.unlockTargets[0]!, mlKemKeyHash: hash() },
      { ...genesis.unlockTargets[1]!, mlKemKeyHash: null }
    ],
    floor: {
      contactsHead: null,
      historicalWraps: [
        { targetId: 'pk_1', recordHash: await historicalWrapHash(historical) }
      ]
    }
  };
  const mlKem = await generateMlKem768KeyPair();
  const floorBytes = encodePqDeviceListEntry(floor);
  f = {
    identity,
    identityKey: toBase64Url(await exportPublicKey(identity.publicKey)),
    k1,
    k2,
    genesis,
    genesisBytes: signed.entry,
    genesisSignature: signed.signature,
    genesisHash,
    floor,
    floorBytes,
    floorHash: await deviceListEntryHash(floorBytes),
    historical,
    passkey: { ecdh: passkeyEcdh },
    mlKemPublicKey: mlKem.publicKey
  };
});

// --- Server ----------------------------------------------------------------

interface Server {
  db: DatabaseSync;
  env: Record<string, unknown>;
  call(method: string, path: string, body?: unknown): Promise<Response>;
}

function newServer(): Server {
  const db = migratedDatabase();
  db.prepare(
    'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)'
  ).run(USER, NOW);
  db.prepare(
    `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
     VALUES (?, 1, ?, ?)`
  ).run(USER, f.identityKey, NOW);
  insertEntry(db, 0, f.genesisBytes, f.genesisHash, f.genesisSignature);
  // Every live recipient of K₁ before the switch, the passkey included.
  for (const target of ['dev_a', 'dev_b', 'rk_1']) {
    insertWrap(db, 'account-key', target, 0, seal1Record());
  }
  insertWrap(db, 'account-key', 'pk_1', 0, f.historical);
  insertWrap(db, 'encryption-key', 'current', 0, aesKw());
  db.prepare(
    `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
     VALUES (?, ?, 'Encrypted project', 'e2ee-v1:opaque', ?, 2)`
  ).run(PROJECT, USER, NOW);
  db.prepare(
    `INSERT INTO e2ee_project_groups (project_id, group_id, generation, epoch,
       initial_group_info, group_info, group_info_epoch, updated_at)
     VALUES (?, 'grp', 0, 3, 'AA', 'AA', 3, ?)`
  ).run(PROJECT, NOW);
  const env: Record<string, unknown> = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: sqliteD1(db),
    E2EE_KEYS_ENABLED: 'true',
    E2EE_PROJECTS_ENABLED: 'true',
    // The floor append itself passes the rollout gate only while open.
    E2EE_PQ_SWITCH_ENABLED: 'true',
    E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
  };
  return {
    db,
    env,
    call: (method, path, body) =>
      worker.fetch(
        new Request(`https://example.com${path}`, {
          method,
          headers: {
            'x-openzcad-development-user': USER,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        }),
        env
      )
  };
}

function insertEntry(
  db: DatabaseSync,
  sequence: number,
  entry: Uint8Array,
  entryHash: Uint8Array,
  signature: Uint8Array = random(65),
  createdAt = NOW
): void {
  db.prepare(
    `INSERT INTO e2ee_device_list_entries
       (user_id, generation, sequence, entry, signature, entry_hash, created_at)
     VALUES (?, 1, ?, ?, ?, ?, ?)`
  ).run(
    USER,
    sequence,
    toBase64Url(entry),
    toBase64Url(signature),
    toHex(entryHash),
    createdAt
  );
}

function insertWrap(
  db: DatabaseSync,
  purpose: string,
  targetId: string,
  keySequence: number,
  wrapped: Uint8Array
): void {
  db.prepare(
    `INSERT INTO e2ee_key_wraps
       (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
     VALUES (?, 1, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, generation, purpose, target_id) DO UPDATE SET
       key_sequence = excluded.key_sequence, wrapped = excluded.wrapped`
  ).run(USER, purpose, targetId, keySequence, toBase64Url(wrapped), NOW);
}

/** The floor append as stored: entry 1, K₂'s wraps, K₁ in the history. */
function switchAccount(srv: Server): void {
  insertEntry(srv.db, 1, f.floorBytes, f.floorHash);
  srv.db
    .prepare(
      `DELETE FROM e2ee_key_wraps WHERE user_id = ? AND target_id <> 'pk_1'`
    )
    .run(USER);
  for (const target of ['dev_a', 'rk_1']) {
    insertWrap(srv.db, 'account-key', target, 1, seal2Record());
  }
  insertWrap(srv.db, 'encryption-key', 'current', 1, aesKw());
  insertHistory(srv.db, 0);
}

function insertHistory(db: DatabaseSync, keySequence: number): void {
  db.prepare(
    `INSERT INTO e2ee_account_key_history
       (user_id, generation, key_sequence, wrapped, created_at)
     VALUES (?, 1, ?, ?, ?)`
  ).run(USER, keySequence, toBase64Url(aesKw()), NOW);
}

const aesKw = () => Uint8Array.of(2, ...random(40));
/** A Seal 1 account-key record's shape: `u8 1 | 65 | 12 | 32 + 16`. */
const seal1Record = () => Uint8Array.of(1, ...random(65 + 12 + 48));
const seal2Record = (length = SEAL_2_RECORD_BYTES['account-key'].min) =>
  Uint8Array.of(2, ...random(length - 1));

const projectWraps = (keyEpoch: number, keySequence: number) =>
  (['project-key', 'rejoin-psk'] as const).map((purpose) => ({
    keyEpoch,
    purpose,
    accountKeyGeneration: 1,
    accountKeySequence: keySequence,
    wrapped: toBase64Url(random(41))
  }));

const postKeys = (
  srv: Server,
  deviceId: string,
  keyEpoch: number,
  keySequence: number
) =>
  srv.call('POST', `/api/e2ee/projects/${PROJECT}/keys`, {
    deviceId,
    keyEpoch,
    wraps: projectWraps(keyEpoch, keySequence)
  });

function storedProjectKeys(srv: Server, keyEpoch: number) {
  return srv.db
    .prepare(
      `SELECT purpose, account_key_sequence FROM e2ee_project_keys
       WHERE user_id = ? AND project_id = ? AND key_epoch = ? ORDER BY purpose`
    )
    .all(USER, PROJECT, keyEpoch) as {
    purpose: string;
    account_key_sequence: number;
  }[];
}

async function refusal(
  response: Response
): Promise<{ status: number; code?: unknown } & Record<string, unknown>> {
  return {
    status: response.status,
    ...((await response.json()) as Record<string, unknown>)
  };
}

/**
 * Runs `hook` right before the next batch whose first statement matches,
 * with that statement's bindings.
 */
function beforeBatch(
  srv: Server,
  pattern: RegExp,
  hook: (bindings: SQLInputValue[]) => void
): void {
  const db = srv.env.DB as D1Database;
  let fired = false;
  srv.env.DB = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const first = statements[0] as unknown as {
        sql: string;
        bindings: SQLInputValue[];
      };
      if (!fired && pattern.test(first.sql)) {
        fired = true;
        hook(first.bindings);
      }
      return db.batch(statements);
    }
  };
}

// --- The floor -------------------------------------------------------------

describe('the stored PQ floor', () => {
  it('reads no floor before the switch, and the floor entry after it', async () => {
    const srv = newServer();
    const db = srv.env.DB as D1Database;
    expect(await readPqFloor(db, USER, 1)).toBeNull();
    switchAccount(srv);
    expect(await readPqFloor(db, USER, 1)).toEqual({
      sequence: 1,
      entryHash: toHex(f.floorHash),
      contactsHead: null
    });
  });

  it('tells a version 4 entry from older ones by its stored prefix', () => {
    expect(toBase64Url(f.floorBytes).slice(0, 5)).toBe(
      PQ_DEVICE_LIST_ENTRY_PREFIX
    );
    expect(toBase64Url(f.genesisBytes).slice(0, 5)).not.toBe(
      PQ_DEVICE_LIST_ENTRY_PREFIX
    );
  });
});

// --- The epoch-wrap fence on POST …/keys ------------------------------------

describe('the epoch-wrap fence', () => {
  it('stores wraps under any key of the list before the floor, as before', async () => {
    const srv = newServer();
    const response = await postKeys(srv, 'dev_b', 3, 0);
    expect(response.status).toBe(200);
    expect(storedProjectKeys(srv, 3)).toHaveLength(2);
  });

  it('after the floor, a stale device’s wrap under K₁ for a newly processed epoch is refused, and its retry under K₂ is stored', async () => {
    const srv = newServer();
    switchAccount(srv);
    const stale = await refusal(await postKeys(srv, 'dev_a', 3, 0));
    expect(stale).toMatchObject({
      status: 409,
      code: ACCOUNT_KEY_STALE_CODE,
      accountKeyGeneration: 1,
      accountKeySequence: 1
    });
    expect(storedProjectKeys(srv, 3)).toEqual([]);
    const retry = await postKeys(srv, 'dev_a', 3, 1);
    expect(retry.status).toBe(200);
    expect(storedProjectKeys(srv, 3)).toEqual([
      { purpose: 'project-key', account_key_sequence: 1 },
      { purpose: 'rejoin-psk', account_key_sequence: 1 }
    ]);
  });

  it('refuses a wrap from before an identity replacement as stale, so the device keeps the epoch', async () => {
    const srv = newServer();
    // The identity is replaced (generation 2); dev_a is certified in it.
    srv.db
      .prepare(
        `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
         VALUES (?, 2, ?, ?)`
      )
      .run(USER, f.identityKey, NOW);
    srv.db
      .prepare(
        `INSERT INTO e2ee_device_list_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         VALUES (?, 2, 0, ?, ?, ?, ?)`
      )
      .run(
        USER,
        toBase64Url(f.genesisBytes),
        toBase64Url(random(65)),
        toHex(hash()),
        NOW
      );
    expect(await refusal(await postKeys(srv, 'dev_a', 3, 0))).toMatchObject({
      status: 409,
      code: ACCOUNT_KEY_STALE_CODE,
      accountKeyGeneration: 2
    });
    expect(storedProjectKeys(srv, 3)).toEqual([]);
    // Once the account's other devices stored both wraps of that epoch,
    // the stale device is answered with them instead.
    const stored = projectWraps(3, 0).map((w) => ({
      ...w,
      accountKeyGeneration: 2
    }));
    for (const wrap of stored) {
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_keys
             (user_id, project_id, key_epoch, purpose, account_key_generation,
              account_key_sequence, wrapped, created_at)
           VALUES (?, ?, 3, ?, 2, 0, ?, ?)`
        )
        .run(USER, PROJECT, wrap.purpose, wrap.wrapped, NOW);
    }
    const answered = await postKeys(srv, 'dev_a', 3, 0);
    expect(answered.status).toBe(200);
    expect(((await answered.json()) as { wraps: unknown[] }).wraps).toEqual(
      stored
    );
    // A generation that does not exist yet stays malformed.
    const ahead = await srv.call('POST', `/api/e2ee/projects/${PROJECT}/keys`, {
      deviceId: 'dev_a',
      keyEpoch: 3,
      wraps: projectWraps(3, 0).map((w) => ({ ...w, accountKeyGeneration: 3 }))
    });
    expect(ahead.status).toBe(400);
  });

  it('refuses a key that is not a key of the list after the floor', async () => {
    const srv = newServer();
    switchAccount(srv);
    // Sequence 2 is past the head; sequence 1 after a later rotation is
    // covered below.
    expect((await postKeys(srv, 'dev_a', 3, 2)).status).toBe(400);
  });

  it('refuses every wrap from a pending device, which cannot open K₂, and stores none', async () => {
    const srv = newServer();
    switchAccount(srv);
    for (const keySequence of [0, 1]) {
      expect(
        await refusal(await postKeys(srv, 'dev_b', 3, keySequence))
      ).toMatchObject({ status: 409, code: PQ_UPGRADE_REQUIRED_CODE });
    }
    expect(storedProjectKeys(srv, 3)).toEqual([]);
  });

  it('answers a refused device with the account’s stored wraps once another device stored them', async () => {
    const srv = newServer();
    switchAccount(srv);
    expect((await postKeys(srv, 'dev_a', 3, 1)).status).toBe(200);
    // Nothing is left for the pending or stale device to keep.
    for (const [deviceId, keySequence] of [
      ['dev_b', 0],
      ['dev_a', 0]
    ] as const) {
      const response = await postKeys(srv, deviceId, 3, keySequence);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        wraps: { accountKeySequence: number }[];
      };
      expect(body.wraps.map((w) => w.accountKeySequence)).toEqual([1, 1]);
    }
  });

  it('refuses a wrap whose key a rotation replaced between the check and the batch, and stores nothing', async () => {
    const srv = newServer();
    switchAccount(srv);
    // The rotation's own write of K₂ into the account-key history lands
    // first; the device list it appends is not even needed to fence.
    beforeBatch(srv, /INSERT INTO e2ee_project_keys/, () =>
      insertHistory(srv.db, 1)
    );
    expect(await refusal(await postKeys(srv, 'dev_a', 3, 1))).toMatchObject({
      status: 409,
      code: ACCOUNT_KEY_STALE_CODE
    });
    expect(storedProjectKeys(srv, 3)).toEqual([]);
  });

  it('refuses a K₁ wrap whose check ran before the floor landed', async () => {
    const srv = newServer();
    beforeBatch(srv, /INSERT INTO e2ee_project_keys/, () => switchAccount(srv));
    expect(await refusal(await postKeys(srv, 'dev_a', 3, 0))).toMatchObject({
      status: 409,
      code: ACCOUNT_KEY_STALE_CODE
    });
    expect(storedProjectKeys(srv, 3)).toEqual([]);
  });
});

// --- Every path that stores epoch wraps -------------------------------------

describe('every path that stores epoch-key wraps', () => {
  const WORKER = new URL('../apps/web/worker/', import.meta.url);
  const sources = readdirSync(WORKER)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({
      name,
      text: readFileSync(new URL(name, WORKER), 'utf8')
    }));

  it('checks the key and fences its batch on it', () => {
    const writers = sources.filter(
      ({ text }) =>
        /\binsertWraps\(/.test(text) ||
        /INSERT INTO e2ee_project_keys/.test(text)
    );
    expect(writers.map((w) => w.name).sort()).toEqual([
      'e2eeDeviceRemoval.ts',
      'e2eeProjectDocuments.ts',
      'e2eeProjects.ts'
    ]);
    for (const { name, text } of writers) {
      const calls =
        (text.match(/\.\.\.insertWraps\(/g) ?? []).length +
        (text.match(/INSERT INTO e2ee_project_keys/g) ?? []).length -
        // insertWraps' own definition
        (name === 'e2eeProjects.ts' ? 1 : 0);
      expect(
        (
          text.match(/requireEpochWrapKey\(db|requireEpochWrapKey\(ctx\.db/g) ??
          []
        ).length,
        name
      ).toBe(calls);
      expect((text.match(/= epochWrapFence\(/g) ?? []).length, name).toBe(
        calls
      );
    }
  });

  it('never deletes a historical wrap outside rotation, retirement or identity replacement', () => {
    const deletes = sources.flatMap(({ name, text }) =>
      [...text.matchAll(/DELETE FROM e2ee_key_wraps[^`]*/g)].map(
        (match) => `${name}: ${match[0].replace(/\s+/g, ' ').trim()}`
      )
    );
    // The rotation spares them; a removed target's go with it (the
    // credential is retired); a read-only approval's are a purpose of
    // their own; a replacement identity retires the old generation's
    // targets. Account erasure cascades through e2ee_identities.
    expect(deletes).toEqual([
      'e2ee.ts: DELETE FROM e2ee_key_wraps WHERE user_id = ? AND generation < ? AND ${guard.sql}',
      'e2ee.ts: DELETE FROM e2ee_key_wraps WHERE user_id = ? AND generation = ? AND target_id = ? AND ${guard.sql}',
      "e2ee.ts: DELETE FROM e2ee_key_wraps WHERE user_id = ? AND generation = ? AND purpose = 'account-key-approval' AND target_id = ? AND ${guard.sql}",
      "e2eePqAccountKeys.ts: DELETE FROM e2ee_key_wraps WHERE user_id = ? AND generation = ? AND purpose IN ('account-key', 'account-key-approval', 'encryption-key') AND ${spared.sql} AND ${guard.sql}"
    ]);
  });
});

// --- Seal-2-only delivery ----------------------------------------------------

describe('account-key delivery after the floor', () => {
  const append = (srv: Server, wraps: unknown[], entry = f.genesisBytes) =>
    srv.call('POST', '/api/e2ee/device-list', {
      generation: 1,
      entry: toBase64Url(entry),
      signature: toBase64Url(random(65)),
      wraps
    });

  it('sizes Seal 2 records as the library seals them', async () => {
    const sealed = await sealKeyV2(
      { ecdhPublicKey: f.passkey.ecdh, mlKemPublicKey: f.mlKemPublicKey },
      f.k2,
      {
        purpose: 'account-key',
        userId: USER,
        method: 'passkey-prf',
        unlockId: 'pk_1'
      }
    );
    expect(sealed.byteLength).toBe(SEAL_2_RECORD_BYTES['account-key'].min);
    expect(SEAL_2_RECORD_BYTES['account-key'].max).toBe(1214);
  });

  it('refuses a Seal 1 account-key delivery for an account past its floor', async () => {
    const srv = newServer();
    switchAccount(srv);
    const before = srv.db.prepare('SELECT * FROM e2ee_key_wraps').all();
    for (const purpose of ['account-key', 'identity-key']) {
      expect(
        await refusal(
          await append(srv, [
            {
              purpose,
              targetId: 'rk_1',
              wrapped: toBase64Url(seal1Record())
            }
          ])
        )
      ).toMatchObject({ status: 409, code: PQ_SEAL_REQUIRED_CODE });
    }
    expect(srv.db.prepare('SELECT * FROM e2ee_key_wraps').all()).toEqual(
      before
    );
  });

  it('refuses a Seal 1 delivery in the floor append itself', async () => {
    const srv = newServer();
    expect(
      await refusal(
        await append(
          srv,
          [
            {
              purpose: 'account-key',
              targetId: 'dev_a',
              wrapped: toBase64Url(seal1Record())
            }
          ],
          f.floorBytes
        )
      )
    ).toMatchObject({ status: 409, code: PQ_SEAL_REQUIRED_CODE });
  });

  it('refuses truncated and oversized Seal 2 records before storing anything', async () => {
    const srv = newServer();
    switchAccount(srv);
    const exact = SEAL_2_RECORD_BYTES['account-key'].min;
    const identity = SEAL_2_RECORD_BYTES['identity-key'];
    for (const [purpose, length] of [
      ['account-key', exact - 1],
      ['account-key', exact + 1],
      ['account-key', 1 + 65],
      ['identity-key', identity.min - 1],
      ['identity-key', identity.max + 1]
    ] as const) {
      const response = await refusal(
        await append(srv, [
          {
            purpose,
            targetId: 'rk_1',
            wrapped: toBase64Url(seal2Record(length))
          }
        ])
      );
      expect(response, `${purpose} ${length}`).toMatchObject({
        status: 400,
        code: 'E2EE_REQUEST_INVALID'
      });
    }
  });

  it('lets a well-formed Seal 2 delivery through to the list checks', async () => {
    const srv = newServer();
    switchAccount(srv);
    // The classical entry then fails the chain check, which the device-list
    // wave owns; the delivery check did not stop it.
    const response = await refusal(
      await append(srv, [
        {
          purpose: 'account-key',
          targetId: 'rk_1',
          wrapped: toBase64Url(seal2Record())
        }
      ])
    );
    expect(response.code).not.toBe(PQ_SEAL_REQUIRED_CODE);
    expect(response.code).not.toBe('E2EE_REQUEST_INVALID');
  });

  it('keeps Seal 1 deliveries for an account that has not switched', async () => {
    const srv = newServer();
    const response = await refusal(
      await append(srv, [
        {
          purpose: 'account-key',
          targetId: 'rk_1',
          wrapped: toBase64Url(seal1Record())
        }
      ])
    );
    expect(response.code).not.toBe(PQ_SEAL_REQUIRED_CODE);
  });

  it('refuses a read-only approval sealed with Seal 1 after the floor', async () => {
    const srv = newServer();
    switchAccount(srv);
    srv.db
      .prepare(
        `INSERT INTO e2ee_device_approvals
           (id, user_id, device_id, label, signing_key, unlock_key, state,
            created_at, expires_at)
         VALUES ('apr_1', ?, 'dev_c', 'dev_c', ?, ?, 'requested', ?, ?)`
      )
      .run(
        USER,
        toBase64Url(random(65)),
        toBase64Url(random(65)),
        NOW,
        '2999-01-01T00:00:00.000Z'
      );
    const complete = (sealed: Uint8Array) =>
      srv.call('POST', '/api/e2ee/approvals/apr_1/complete', {
        grant: {
          statement: toBase64Url(random(64)),
          signature: toBase64Url(random(65))
        },
        sealedAccountKey: toBase64Url(sealed)
      });
    expect(await refusal(await complete(seal1Record()))).toMatchObject({
      status: 409,
      code: PQ_SEAL_REQUIRED_CODE
    });
    expect(await refusal(await complete(seal2Record(1213)))).toMatchObject({
      status: 400,
      code: 'E2EE_REQUEST_INVALID'
    });
  });

  /** A signed classical append before the floor: it certifies dev_c. */
  async function addsDevC() {
    const entry: DeviceListEntry = {
      ...f.genesis,
      sequence: 1,
      previousEntryHash: f.genesisHash,
      issuedAt: ADDED_AT + 1,
      devices: [
        ...f.genesis.devices,
        {
          deviceId: 'dev_c',
          label: 'dev_c',
          signingKey: await exportPublicKey(
            (await generateSigningKeyPair(false)).publicKey
          ),
          unlockKey: await ecdh(),
          addedAt: ADDED_AT + 1
        }
      ]
    };
    const signed = await signDeviceListEntry(f.identity.privateKey, entry);
    return {
      signed,
      hash: await deviceListEntryHash(signed.entry),
      body: (wraps: unknown[]) => ({
        generation: 1,
        entry: toBase64Url(signed.entry),
        signature: toBase64Url(signed.signature),
        wraps
      })
    };
  }

  it('lands nothing from a delayed copy of a pre-floor append once the floor landed', async () => {
    const srv = newServer();
    const devC = await addsDevC();
    const k1ForDevC = toBase64Url(seal1Record());
    const k2ForDevC = seal2Record();
    const all = () =>
      srv.db
        .prepare('SELECT * FROM e2ee_key_wraps ORDER BY purpose, target_id')
        .all();
    let landed: unknown[] = [];
    // Two requests carry the same signed append. One lands before the
    // floor, then the floor lands and delivers K₂ to dev_c by Seal 2; only
    // then does the other's batch run, checked against the pre-floor list.
    beforeBatch(srv, /INSERT INTO e2ee_device_list_entries/, () => {
      insertEntry(
        srv.db,
        1,
        devC.signed.entry,
        devC.hash,
        devC.signed.signature
      );
      const floor = encodePqDeviceListEntry({
        ...f.floor,
        sequence: 2,
        previousEntryHash: devC.hash
      });
      insertEntry(srv.db, 2, floor, hash());
      insertWrap(srv.db, 'account-key', 'dev_c', 2, k2ForDevC);
      landed = all();
    });
    const response = await refusal(
      await srv.call(
        'POST',
        '/api/e2ee/device-list',
        devC.body([
          { purpose: 'account-key', targetId: 'dev_c', wrapped: k1ForDevC }
        ])
      )
    );
    expect(response).toMatchObject({
      status: 409,
      code: 'E2EE_DEVICE_LIST_CONFLICT'
    });
    expect(
      srv.db
        .prepare(
          `SELECT key_sequence, wrapped FROM e2ee_key_wraps WHERE target_id = 'dev_c'`
        )
        .get() as { key_sequence: number; wrapped: string }
    ).toEqual({ key_sequence: 2, wrapped: toBase64Url(k2ForDevC) });
    // Nor anything else of the delayed request.
    expect(landed).toHaveLength(6);
    expect(all()).toEqual(landed);
  });

  it('lands the same append once, and the copy that lost writes nothing', async () => {
    const srv = newServer();
    const devC = await addsDevC();
    const first = seal1Record();
    const second = toBase64Url(seal1Record());
    // The copy that lost reaches its batch after the winner landed, with
    // no floor in between: its own entry insert changes nothing, and so do
    // its wraps.
    beforeBatch(srv, /INSERT INTO e2ee_device_list_entries/, () => {
      insertEntry(
        srv.db,
        1,
        devC.signed.entry,
        devC.hash,
        devC.signed.signature
      );
      insertWrap(srv.db, 'account-key', 'dev_c', 1, first);
    });
    const response = await refusal(
      await srv.call(
        'POST',
        '/api/e2ee/device-list',
        devC.body([
          { purpose: 'account-key', targetId: 'dev_c', wrapped: second }
        ])
      )
    );
    expect(response.status).toBe(409);
    expect(
      (
        srv.db
          .prepare(
            `SELECT wrapped FROM e2ee_key_wraps WHERE target_id = 'dev_c'`
          )
          .get() as { wrapped: string }
      ).wrapped
    ).toBe(toBase64Url(first));
  });

  it('lets a late copy that shares the landed row deliver no key a rotation replaced since', async () => {
    const srv = newServer();
    const devC = await addsDevC();
    const k2ForDevC = seal1Record();
    // Both copies carry one signed enrollment and reach D1 in the same
    // millisecond: the winner's row is the late copy's own as far as its
    // created_at and signature tell. A rotation then replaces K₁ (key
    // sequence 0, now in the history) and delivers K₂ to dev_c.
    beforeBatch(srv, /INSERT INTO e2ee_device_list_entries/, (bindings) => {
      const createdAt = bindings[6] as string;
      insertEntry(
        srv.db,
        1,
        devC.signed.entry,
        devC.hash,
        devC.signed.signature,
        createdAt
      );
      insertWrap(srv.db, 'account-key', 'dev_c', 1, seal1Record());
      insertEntry(srv.db, 2, random(64), hash());
      insertHistory(srv.db, 0);
      insertWrap(srv.db, 'account-key', 'dev_c', 2, k2ForDevC);
    });
    const response = await refusal(
      await srv.call(
        'POST',
        '/api/e2ee/device-list',
        devC.body([
          {
            purpose: 'account-key',
            targetId: 'dev_c',
            wrapped: toBase64Url(seal1Record())
          }
        ])
      )
    );
    expect(response.status).toBe(409);
    expect(
      srv.db
        .prepare(
          `SELECT key_sequence, wrapped FROM e2ee_key_wraps WHERE target_id = 'dev_c'`
        )
        .get()
    ).toEqual({ key_sequence: 2, wrapped: toBase64Url(k2ForDevC) });
  });

  it('appends normally before the floor, where a Seal 1 repair replaces a stored Seal 2 copy', async () => {
    const srv = newServer();
    const devC = await addsDevC();
    // A pre-floor Seal 2 copy of dev_a's key, as an earlier Worker let one
    // be stored (no pre-floor write may store one now).
    const sealed = toBase64Url(seal2Record());
    srv.db
      .prepare(
        `UPDATE e2ee_key_wraps SET wrapped = ? WHERE target_id = 'dev_a' AND purpose = 'account-key'`
      )
      .run(sealed);
    const forDevC = toBase64Url(seal1Record());
    const repair = toBase64Url(seal1Record());
    const response = await srv.call(
      'POST',
      '/api/e2ee/device-list',
      devC.body([
        { purpose: 'account-key', targetId: 'dev_c', wrapped: forDevC },
        { purpose: 'account-key', targetId: 'dev_a', wrapped: repair }
      ])
    );
    expect(response.status).toBe(200);
    const stored = (targetId: string) =>
      srv.db
        .prepare(
          `SELECT key_sequence, wrapped FROM e2ee_key_wraps
           WHERE purpose = 'account-key' AND target_id = ?`
        )
        .get(targetId);
    expect(stored('dev_c')).toEqual({ key_sequence: 1, wrapped: forDevC });
    // The repair lands as sent: before the floor nothing keeps the Seal 2
    // copy over it (anti-downgrade guards K₂, from the floor on).
    expect(stored('dev_a')).toEqual({ key_sequence: 1, wrapped: repair });
  });
});

// --- Pending devices and un-migrated targets ----------------------------------

describe('delivery rules of a version 4 head', () => {
  const pending = () => f.floor.devices[1]!;
  const upgraded = (): PqDeviceListEntry => ({
    ...f.floor,
    sequence: 2,
    floor: null,
    devices: [
      f.floor.devices[0]!,
      { ...pending(), pq: { mlDsaKeyHash: hash(), mlKemKeyHash: hash() } }
    ]
  });

  it('gives a pending device and an un-migrated credential nothing new', () => {
    for (const [purpose, targetId] of [
      ['account-key', 'dev_b'],
      ['account-key', 'pk_1'],
      ['identity-key', 'pk_1'],
      ['unlock-target-key', 'pk_1']
    ]) {
      expect(() =>
        checkPqHeadWraps({
          previous: f.genesis,
          head: f.floor,
          rotation: true,
          wraps: [{ purpose: purpose!, targetId: targetId! }]
        })
      ).toThrow(/receives nothing new/);
    }
  });

  it('requires the floor to rotate to a fresh account key', () => {
    expect(() =>
      checkPqHeadWraps({
        previous: f.genesis,
        head: f.floor,
        rotation: false,
        wraps: []
      })
    ).toThrow(/rotates/);
  });

  it('delivers the current key by Seal 2 when a pending device upgrades, and adds no pending device', () => {
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: upgraded(),
        rotation: false,
        wraps: []
      })
    ).toThrow(/must receive the account key/);
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: upgraded(),
        rotation: false,
        wraps: [{ purpose: 'account-key', targetId: 'dev_b' }]
      })
    ).not.toThrow();
    const addsPending: PqDeviceListEntry = {
      ...f.floor,
      sequence: 2,
      floor: null,
      devices: [
        ...f.floor.devices,
        { ...pending(), deviceId: 'dev_c', pq: null }
      ]
    };
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: addsPending,
        rotation: false,
        wraps: []
      })
    ).toThrow(/without post-quantum keys/);
  });

  it('migrates a credential only with its Seal 2 account-key delivery in the same append', () => {
    // The passkey gains its ML-KEM key in a later, non-rotating append.
    const migrated: PqDeviceListEntry = {
      ...f.floor,
      sequence: 2,
      floor: null,
      unlockTargets: [
        f.floor.unlockTargets[0]!,
        { ...f.floor.unlockTargets[1]!, mlKemKeyHash: hash() }
      ]
    };
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: migrated,
        rotation: false,
        wraps: []
      })
    ).toThrow(/pk_1 migrates and must receive the account key/);
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: migrated,
        rotation: false,
        wraps: [{ purpose: 'identity-key', targetId: 'pk_1' }]
      })
    ).toThrow(/must receive the account key/);
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: migrated,
        rotation: false,
        wraps: [{ purpose: 'account-key', targetId: 'pk_1' }]
      })
    ).not.toThrow();
    // A credential already migrated at the floor owes nothing new.
    expect(() =>
      checkPqHeadWraps({
        previous: f.floor,
        head: { ...migrated, unlockTargets: f.floor.unlockTargets },
        rotation: false,
        wraps: []
      })
    ).not.toThrow();
  });
});

// --- Historical wraps -----------------------------------------------------------

describe('historical wraps', () => {
  const wrapsOf = (srv: Server) =>
    srv.db
      .prepare(
        `SELECT purpose, target_id, key_sequence, wrapped FROM e2ee_key_wraps
         WHERE user_id = ? ORDER BY purpose, target_id`
      )
      .all(USER) as {
      purpose: string;
      target_id: string;
      key_sequence: number;
      wrapped: string;
    }[];

  it('keeps the floor’s named Seal 1 record through the floor append’s rotation, and drops every other current wrap', async () => {
    const srv = newServer();
    const db = srv.env.DB as D1Database;
    const retention = await historicalRetention(db, USER, 1, f.floor);
    expect(retention?.targetIds).toEqual(['pk_1']);
    const guard = retention!.guard;
    expect(
      (
        await db
          .prepare(`SELECT (${guard.sql}) AS held`)
          .bind(...guard.binds)
          .first<{ held: number }>()
      )?.held
    ).toBe(1);
    await currentWrapsDeletion(db, USER, 1, retention, {
      sql: '1 = 1',
      binds: []
    }).run();
    expect(wrapsOf(srv)).toEqual([
      {
        purpose: 'account-key',
        target_id: 'pk_1',
        key_sequence: 0,
        wrapped: toBase64Url(f.historical)
      }
    ]);
  });

  it('keeps a historical wrap through a later rotation, which deletes only current wraps', async () => {
    const srv = newServer();
    switchAccount(srv);
    const db = srv.env.DB as D1Database;
    // A later version 4 entry rotates K₂ to K₃.
    const later = encodePqDeviceListEntry({
      ...f.floor,
      sequence: 2,
      previousEntryHash: f.floorHash,
      accountKeyCommitment: hash(),
      floor: null
    });
    insertEntry(srv.db, 2, later, await deviceListEntryHash(later));
    const retention = await historicalRetention(db, USER, 1, f.floor);
    // The head of the later append carries no floor fields.
    const laterHead: PqDeviceListEntry = {
      ...f.floor,
      sequence: 2,
      floor: null
    };
    const afterFloor = await historicalRetention(db, USER, 1, laterHead);
    expect(afterFloor).toMatchObject({ floorSequence: 1, targetIds: ['pk_1'] });
    expect(retention?.floorSequence).toBe(1);
    await currentWrapsDeletion(db, USER, 1, afterFloor, {
      sql: '1 = 1',
      binds: []
    }).run();
    expect(wrapsOf(srv).map((w) => [w.target_id, w.key_sequence])).toEqual([
      ['pk_1', 0]
    ]);
    // A cleanup with no retention (before the floor) would take it.
    await currentWrapsDeletion(db, USER, 1, null, {
      sql: '1 = 1',
      binds: []
    }).run();
    expect(wrapsOf(srv)).toEqual([]);
  });

  it('serves a historical wrap as it was stored', async () => {
    const srv = newServer();
    switchAccount(srv);
    const response = await srv.call('GET', '/api/e2ee/account');
    expect(response.status).toBe(200);
    const account = (await response.json()) as {
      current: {
        wraps: {
          purpose: string;
          targetId: string;
          keySequence: number;
          wrapped: string;
        }[];
      };
    };
    expect(
      account.current.wraps.find(
        (w) => w.purpose === 'account-key' && w.targetId === 'pk_1'
      )
    ).toEqual({
      purpose: 'account-key',
      targetId: 'pk_1',
      keySequence: 0,
      wrapped: toBase64Url(f.historical)
    });
  });

  it('refuses a floor append whose named record is not the stored one', async () => {
    const srv = newServer();
    insertWrap(srv.db, 'account-key', 'pk_1', 0, seal1Record());
    await expect(
      historicalRetention(srv.env.DB as D1Database, USER, 1, f.floor)
    ).rejects.toMatchObject({
      status: 409,
      code: HISTORICAL_WRAP_CONFLICT_CODE
    });
  });

  it('refuses a historical wrap that is not a Seal 1 record', async () => {
    const srv = newServer();
    const sealed = seal2Record();
    insertWrap(srv.db, 'account-key', 'pk_1', 0, sealed);
    const floor: PqDeviceListEntry = {
      ...f.floor,
      floor: {
        contactsHead: null,
        historicalWraps: [
          { targetId: 'pk_1', recordHash: await historicalWrapHash(sealed) }
        ]
      }
    };
    await expect(
      historicalRetention(srv.env.DB as D1Database, USER, 1, floor)
    ).rejects.toMatchObject({ code: HISTORICAL_WRAP_CONFLICT_CODE });
  });

  it('fences the floor append on the record it hashed', async () => {
    const srv = newServer();
    const db = srv.env.DB as D1Database;
    const retention = await historicalRetention(db, USER, 1, f.floor);
    // A passkey re-seal lands between the check and the batch.
    insertWrap(srv.db, 'account-key', 'pk_1', 0, seal1Record());
    const guard = retention!.guard;
    expect(
      (
        await db
          .prepare(`SELECT (${guard.sql}) AS held`)
          .bind(...guard.binds)
          .first<{ held: number | null }>()
      )?.held
    ).toBe(0);
  });

  it('tells a refused floor append whose named record changed after its check', async () => {
    const srv = newServer();
    const db = srv.env.DB as D1Database;
    const retention = await historicalRetention(db, USER, 1, f.floor);
    expect(await historicalRetentionHolds(db, retention)).toBe(true);
    expect(await historicalRetentionHolds(db, null)).toBe(true);
    insertWrap(srv.db, 'account-key', 'pk_1', 0, seal1Record());
    expect(await historicalRetentionHolds(db, retention)).toBe(false);
    // The append's refusal reads it back to answer with that code.
    const source = readFileSync('apps/web/worker/e2ee.ts', 'utf8');
    const refused = source.slice(
      source.indexOf(
        'const results = await batchWithWraps(db, statements);',
        source.indexOf('async function handleAppend')
      ),
      source.indexOf('function decodeOrRefuse')
    );
    expect(refused).toMatch(
      /historicalRetentionHolds\(db, retention\)[\s\S]*HISTORICAL_WRAP_CONFLICT_CODE[\s\S]*E2EE_DEVICE_LIST_CONFLICT/
    );
  });

  it('accepts no new Seal 1 record for an un-migrated credential after the floor', async () => {
    const srv = newServer();
    switchAccount(srv);
    const response = await refusal(
      await srv.call('POST', '/api/e2ee/device-list', {
        generation: 1,
        entry: toBase64Url(f.genesisBytes),
        signature: toBase64Url(random(65)),
        wraps: [
          {
            purpose: 'account-key',
            targetId: 'pk_1',
            wrapped: toBase64Url(seal1Record())
          }
        ]
      })
    );
    expect(response).toMatchObject({
      status: 409,
      code: PQ_SEAL_REQUIRED_CODE
    });
    expect(
      (
        srv.db
          .prepare(
            `SELECT wrapped FROM e2ee_key_wraps WHERE target_id = 'pk_1' AND purpose = 'account-key'`
          )
          .get() as { wrapped: string }
      ).wrapped
    ).toBe(toBase64Url(f.historical));
  });
});
