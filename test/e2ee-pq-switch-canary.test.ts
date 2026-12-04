/**
 * The post-quantum switch's rollout gate (ADR-024 stage b, wave 8): the
 * E2EE_PQ_SWITCH_CANARY_EMAILS list narrows E2EE_PQ_SWITCH_ENABLED, the
 * Worker enforces it on every write that would create a PQ floor (not only
 * in `/api/e2ee/config`), and closing it never reaches an account that has
 * already switched.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  accountKeyCommitment,
  deviceListEntryHash,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  signDeviceListEntry,
  toBase64Url,
  toHex,
  type DeviceListEntry
} from '@openzcad/crypto';
import {
  encodePqDeviceListEntry,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';
import {
  isE2eePqSwitchCanary,
  isE2eePqSwitchEnabled,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import worker from '../apps/web/worker/index';
import { PQ_SWITCH_CLOSED_CODE } from '../apps/web/worker/e2eePqSwitchGate';
import { PQ_SWITCH_CLOSED_CODE as CLIENT_PQ_SWITCH_CLOSED_CODE } from '../apps/web/src/lib/e2ee/pqSwitch';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const USER = 'user_pq_canary';
const NEWCOMER = 'user_pq_newcomer';
const NOW = '2026-12-03T00:00:00.000Z';
const ADDED_AT = 1_700_000_000_000;

const random = (length: number) =>
  crypto.getRandomValues(new Uint8Array(length));
const ecdh = async () =>
  exportPublicKey((await generateEncryptionKeyPair()).publicKey);

let genesisBytes: Uint8Array;
let genesisHash: Uint8Array;
let floorBytes: Uint8Array;
let floorHash: Uint8Array;

beforeAll(async () => {
  const identity = await generateSigningKeyPair(false);
  const genesis: DeviceListEntry = {
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: ADDED_AT,
    previousIdentityKeyHash: null,
    encryptionKey: await ecdh(),
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    devices: [
      {
        deviceId: 'dev_a',
        label: 'dev_a',
        signingKey: await exportPublicKey(
          (await generateSigningKeyPair(false)).publicKey
        ),
        unlockKey: await ecdh(),
        addedAt: ADDED_AT
      }
    ],
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'rk_1',
        publicKey: await ecdh(),
        addedAt: ADDED_AT
      }
    ],
    revoked: []
  };
  const signed = await signDeviceListEntry(identity.privateKey, genesis);
  genesisBytes = signed.entry;
  genesisHash = await deviceListEntryHash(signed.entry);
  const floor: PqDeviceListEntry = {
    ...genesis,
    sequence: 1,
    previousEntryHash: genesisHash,
    issuedAt: ADDED_AT + 1,
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    identityMlDsaKeyHash: random(32),
    devices: [
      {
        ...genesis.devices[0]!,
        pq: { mlDsaKeyHash: random(32), mlKemKeyHash: random(32) }
      }
    ],
    unlockTargets: [{ ...genesis.unlockTargets[0]!, mlKemKeyHash: random(32) }],
    floor: { contactsHead: null, historicalWraps: [] }
  };
  floorBytes = encodePqDeviceListEntry(floor);
  floorHash = await deviceListEntryHash(floorBytes);
});

interface Server {
  db: DatabaseSync;
  call(
    method: string,
    path: string,
    body?: unknown,
    user?: string
  ): Promise<Response>;
}

/**
 * A classical account (genesis only) behind the given flags. Development
 * sessions carry no email, so a named canary list never matches them: only
 * `*` opens the switch to this account.
 */
function newServer(vars: Partial<CloudflareEnv>): Server {
  const db = migratedDatabase();
  for (const user of [USER, NEWCOMER]) {
    db.prepare(
      'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)'
    ).run(user, NOW);
  }
  db.prepare(
    `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
     VALUES (?, 1, ?, ?)`
  ).run(USER, toBase64Url(random(65)), NOW);
  insertEntry(db, 0, genesisBytes, genesisHash);
  const env: CloudflareEnv = {
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    DB: sqliteD1(db),
    E2EE_KEYS_ENABLED: 'true',
    ...vars
  };
  return {
    db,
    call: (method, path, body, user = USER) =>
      worker.fetch(
        new Request(`https://example.com${path}`, {
          method,
          headers: {
            'x-openzcad-development-user': user,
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
  entryHash: Uint8Array
): void {
  db.prepare(
    `INSERT INTO e2ee_device_list_entries
       (user_id, generation, sequence, entry, signature, entry_hash, created_at)
     VALUES (?, 1, ?, ?, ?, ?, ?)`
  ).run(
    USER,
    sequence,
    toBase64Url(entry),
    toBase64Url(random(65)),
    toHex(entryHash),
    NOW
  );
}

/** The account as the floor append stores it: entry 1 is version 4. */
const switchAccount = (srv: Server) =>
  insertEntry(srv.db, 1, floorBytes, floorHash);

const entryCount = (srv: Server, user = USER) =>
  (
    srv.db
      .prepare(
        'SELECT COUNT(*) AS n FROM e2ee_device_list_entries WHERE user_id = ?'
      )
      .get(user) as { n: number }
  ).n;

async function codeOf(response: Response): Promise<unknown> {
  return ((await response.json()) as { code?: unknown }).code;
}

/** A version 4 append on top of the account's head (sequence `sequence`). */
const pqAppend = (srv: Server, sequence: number) =>
  srv.call('POST', '/api/e2ee/device-list', {
    generation: 1,
    entry: toBase64Url(
      Uint8Array.of(...floorBytes.slice(0, 4), ...random(64 + sequence))
    ),
    signature: toBase64Url(random(65)),
    wraps: []
  });

const pqSetup = (srv: Server) =>
  srv.call(
    'POST',
    '/api/e2ee/setup',
    {
      identityKey: toBase64Url(random(65)),
      entry: toBase64Url(floorBytes),
      signature: toBase64Url(random(65)),
      wraps: []
    },
    NEWCOMER
  );

const pqReplaceIdentity = (srv: Server) =>
  srv.call('POST', '/api/e2ee/identity', {
    generation: 2,
    identityKey: toBase64Url(random(65)),
    entry: toBase64Url(floorBytes),
    signature: toBase64Url(random(65)),
    transition: {
      statement: toBase64Url(random(64)),
      signature: toBase64Url(random(65))
    },
    wraps: []
  });

const CLOSED: Partial<CloudflareEnv>[] = [
  // The official default: the flag off.
  { E2EE_PQ_SWITCH_ENABLED: 'false', E2EE_PQ_SWITCH_CANARY_EMAILS: '*' },
  // The flag on but no canary list: nobody, not everybody.
  { E2EE_PQ_SWITCH_ENABLED: 'true' },
  { E2EE_PQ_SWITCH_ENABLED: 'true', E2EE_PQ_SWITCH_CANARY_EMAILS: ' , ' },
  // A list that does not name this account.
  {
    E2EE_PQ_SWITCH_ENABLED: 'true',
    E2EE_PQ_SWITCH_CANARY_EMAILS: 'someone@example.test'
  }
];
const OPEN: Partial<CloudflareEnv> = {
  E2EE_PQ_SWITCH_ENABLED: 'true',
  E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
};

describe('isE2eePqSwitchEnabled', () => {
  const env = (vars: Partial<CloudflareEnv>): CloudflareEnv => ({
    E2EE_KEYS_ENABLED: 'true',
    E2EE_PQ_SWITCH_ENABLED: 'true',
    ...vars
  });

  it('opens the switch only to listed accounts, case and space blind', () => {
    const listed = env({
      E2EE_PQ_SWITCH_CANARY_EMAILS: ' Owner@Example.test ,second@example.test'
    });
    expect(isE2eePqSwitchEnabled(listed, 'owner@example.test')).toBe(true);
    expect(isE2eePqSwitchEnabled(listed, ' SECOND@example.test ')).toBe(true);
    expect(isE2eePqSwitchEnabled(listed, 'other@example.test')).toBe(false);
    expect(isE2eePqSwitchEnabled(listed)).toBe(false);
    // An empty entry never matches an account without an email.
    expect(
      isE2eePqSwitchCanary(env({ E2EE_PQ_SWITCH_CANARY_EMAILS: 'a@x.test,,' }))
    ).toBe(false);
  });

  it('names nobody while the list is missing or empty', () => {
    for (const list of [undefined, '', ' ', ',']) {
      const closed = env({ E2EE_PQ_SWITCH_CANARY_EMAILS: list });
      expect(isE2eePqSwitchEnabled(closed, 'owner@example.test')).toBe(false);
    }
  });

  it('opens it to every account only when the whole list is "*"', () => {
    for (const list of ['*', ' * ', '\t*\n']) {
      const everyone = env({ E2EE_PQ_SWITCH_CANARY_EMAILS: list });
      expect(isE2eePqSwitchEnabled(everyone, 'owner@example.test')).toBe(true);
      expect(isE2eePqSwitchEnabled(everyone)).toBe(true);
    }
  });

  it('fails closed on "*" mixed with anything else, the listed accounts included', () => {
    // Narrowing an all-account rollout by adding a name must not leave it
    // open to everyone: a switch cannot be undone.
    for (const list of [
      '*, tester@example.test',
      'tester@example.test,*',
      '*,',
      ',*',
      '*,*',
      '**'
    ]) {
      const mixed = env({ E2EE_PQ_SWITCH_CANARY_EMAILS: list });
      expect(isE2eePqSwitchCanary(mixed, 'tester@example.test'), list).toBe(
        false
      );
      expect(isE2eePqSwitchEnabled(mixed, 'tester@example.test'), list).toBe(
        false
      );
      expect(isE2eePqSwitchEnabled(mixed, 'other@example.test'), list).toBe(
        false
      );
      expect(isE2eePqSwitchEnabled(mixed), list).toBe(false);
    }
  });

  it('only narrows the flag and the key routes, never widens them', () => {
    for (const flag of [undefined, 'false', 'off']) {
      expect(
        isE2eePqSwitchEnabled(
          env({
            E2EE_PQ_SWITCH_ENABLED: flag,
            E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
          }),
          'owner@example.test'
        )
      ).toBe(false);
    }
    // Key routes closed and the account not on E2EE_CANARY_EMAILS.
    expect(
      isE2eePqSwitchEnabled(
        env({
          E2EE_KEYS_ENABLED: 'false',
          E2EE_PQ_SWITCH_CANARY_EMAILS: 'owner@example.test'
        }),
        'owner@example.test'
      )
    ).toBe(false);
    // E2EE_CANARY_EMAILS opens the key routes, and the PQ list the switch.
    expect(
      isE2eePqSwitchEnabled(
        env({
          E2EE_KEYS_ENABLED: 'false',
          E2EE_CANARY_EMAILS: 'owner@example.test',
          E2EE_PQ_SWITCH_CANARY_EMAILS: 'owner@example.test'
        }),
        'owner@example.test'
      )
    ).toBe(true);
  });
});

describe('the Worker gate', () => {
  it('shares its refusal code with the client', () => {
    expect(CLIENT_PQ_SWITCH_CLOSED_CODE).toBe(PQ_SWITCH_CLOSED_CODE);
  });

  it('reports pqSwitchEnabled per account', async () => {
    for (const vars of CLOSED) {
      const config: unknown = await (
        await newServer(vars).call('GET', '/api/e2ee/config')
      ).json();
      expect(config, JSON.stringify(vars)).not.toHaveProperty(
        'pqSwitchEnabled'
      );
    }
    expect(
      await (await newServer(OPEN).call('GET', '/api/e2ee/config')).json()
    ).toMatchObject({ enabled: true, pqSwitchEnabled: true });
  });

  it('refuses every write that would create a floor while closed, storing nothing', async () => {
    for (const vars of CLOSED) {
      const srv = newServer(vars);
      const label = JSON.stringify(vars);
      for (const response of [
        await pqAppend(srv, 1),
        await pqReplaceIdentity(srv),
        await pqSetup(srv)
      ]) {
        expect(response.status, label).toBe(403);
        expect(await codeOf(response), label).toBe(PQ_SWITCH_CLOSED_CODE);
      }
      expect(entryCount(srv)).toBe(1);
      expect(entryCount(srv, NEWCOMER)).toBe(0);
    }
  });

  it('lets a floor write past the gate while open', async () => {
    const srv = newServer(OPEN);
    // The request fails later (its signature is random), but not at the gate.
    for (const response of [
      await pqAppend(srv, 1),
      await pqReplaceIdentity(srv),
      await pqSetup(srv)
    ]) {
      expect(await codeOf(response)).not.toBe(PQ_SWITCH_CLOSED_CODE);
    }
  });

  it('never refuses a switched account when the rollout closes', async () => {
    for (const vars of CLOSED) {
      const srv = newServer(vars);
      switchAccount(srv);
      const label = JSON.stringify(vars);
      // Its version 4 appends and replacement identity keep going through.
      for (const response of [
        await pqAppend(srv, 2),
        await pqReplaceIdentity(srv)
      ]) {
        expect(await codeOf(response), label).not.toBe(PQ_SWITCH_CLOSED_CODE);
      }
      // It still reads its account, and the config offers no new switch.
      expect((await srv.call('GET', '/api/e2ee/account')).status).toBe(200);
      expect(
        await (await srv.call('GET', '/api/e2ee/config')).json()
      ).not.toHaveProperty('pqSwitchEnabled');
    }
  });

  it('leaves classical writes of a classical account alone', async () => {
    const srv = newServer(CLOSED[0]!);
    const response = await srv.call('POST', '/api/e2ee/device-list', {
      generation: 1,
      entry: toBase64Url(genesisBytes),
      signature: toBase64Url(random(65)),
      wraps: []
    });
    expect(await codeOf(response)).not.toBe(PQ_SWITCH_CLOSED_CODE);
  });
});

/**
 * The gate as hosted sign-in reaches it: an email-code session cookie, so
 * the Worker reads the account's email from the session on each request.
 * Development sessions (above) carry no email and only ever match `*`, so
 * these are the tests that would fail if the gate stopped receiving the
 * session's email.
 */
describe('the Worker gate for a named canary (email-code sessions)', () => {
  const LISTED = 'user_pq_listed';
  const UNLISTED = 'user_pq_unlisted';
  const LISTED_NEW = 'user_pq_listed_new';
  const UNLISTED_NEW = 'user_pq_unlisted_new';
  const emailOf = (user: string) => `${user.slice(8)}@example.test`;
  const tokenOf = (user: string) => `session-${user}`.padEnd(43, 'x');

  function hosted(vars: Partial<CloudflareEnv> = {}) {
    const db = migratedDatabase();
    const now = Math.floor(Date.now() / 1_000);
    for (const user of [LISTED, UNLISTED, LISTED_NEW, UNLISTED_NEW]) {
      db.prepare(
        'INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)'
      ).run(user, emailOf(user), NOW);
      db.prepare(
        `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`
      ).run(
        createHash('sha256').update(tokenOf(user)).digest('hex'),
        user,
        now,
        now + 86_400
      );
    }
    // LISTED and UNLISTED are set-up classical accounts; the *_NEW ones
    // have no keys yet.
    for (const user of [LISTED, UNLISTED]) {
      db.prepare(
        `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
         VALUES (?, 1, ?, ?)`
      ).run(user, toBase64Url(random(65)), NOW);
      db.prepare(
        `INSERT INTO e2ee_device_list_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         VALUES (?, 1, 0, ?, ?, ?, ?)`
      ).run(
        user,
        toBase64Url(genesisBytes),
        toBase64Url(random(65)),
        toHex(genesisHash),
        NOW
      );
    }
    const env: CloudflareEnv = {
      ENVIRONMENT: 'beta',
      AUTH_MODE: 'email-code',
      DB: sqliteD1(db),
      E2EE_KEYS_ENABLED: 'true',
      E2EE_PQ_SWITCH_ENABLED: 'true',
      // Another case and spacing than the stored email, beside another name.
      E2EE_PQ_SWITCH_CANARY_EMAILS: ` ${emailOf(LISTED).toUpperCase()} , ${emailOf(LISTED_NEW)}`,
      ...vars
    };
    const call = (user: string, method: string, path: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://example.com${path}`, {
          method,
          headers: {
            cookie: `__Host-openzcad_session=${tokenOf(user)}`,
            'cf-connecting-ip': '203.0.113.47',
            ...(body === undefined
              ? {}
              : {
                  'content-type': 'application/json',
                  origin: 'https://example.com'
                })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        }),
        env
      );
    return { db, call };
  }

  type Hosted = ReturnType<typeof hosted>;

  const floorAppend = (srv: Hosted, user: string) =>
    srv.call(user, 'POST', '/api/e2ee/device-list', {
      generation: 1,
      entry: toBase64Url(floorBytes),
      signature: toBase64Url(random(65)),
      wraps: []
    });
  const genesisSetup = (srv: Hosted, user: string) =>
    srv.call(user, 'POST', '/api/e2ee/setup', {
      identityKey: toBase64Url(random(65)),
      entry: toBase64Url(floorBytes),
      signature: toBase64Url(random(65)),
      wraps: []
    });
  const announcement = (srv: Hosted, user: string) =>
    srv.call(user, 'POST', '/api/e2ee/pq-key-announcements', {
      deviceId: 'dev_a',
      statement: toBase64Url(random(64)),
      signature: toBase64Url(random(65))
    });
  async function hybridApprovalBody() {
    const signing = await generateSigningKeyPair(false);
    return {
      deviceId: 'dev_new',
      label: 'New device',
      signingKey: toBase64Url(await exportPublicKey(signing.publicKey)),
      unlockKey: toBase64Url(await ecdh()),
      mlKemKey: toBase64Url((await generateMlKem768KeyPair()).publicKey),
      mlDsaKey: toBase64Url((await generateMlDsa65KeyPair()).publicKey)
    };
  }
  const hybridApproval = async (srv: Hosted, user: string) =>
    srv.call(user, 'POST', '/api/e2ee/approvals', await hybridApprovalBody());

  const requests = (srv: Hosted, listed: boolean) => {
    const [user, fresh] = listed
      ? [LISTED, LISTED_NEW]
      : [UNLISTED, UNLISTED_NEW];
    return [
      ['setup', () => genesisSetup(srv, fresh)],
      ['floor append', () => floorAppend(srv, user)],
      ['announcement', () => announcement(srv, user)],
      ['hybrid approval', () => hybridApproval(srv, user)]
    ] as const;
  };

  const rows = (srv: Hosted, table: string) =>
    (
      srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
        n: number;
      }
    ).n;

  it('reports pqSwitchEnabled only to the listed account', async () => {
    const srv = hosted();
    const config = async (user: string): Promise<unknown> =>
      (await srv.call(user, 'GET', '/api/e2ee/config')).json();
    expect(await config(LISTED)).toMatchObject({
      enabled: true,
      pqSwitchEnabled: true
    });
    expect(await config(UNLISTED)).toMatchObject({ enabled: true });
    expect(await config(UNLISTED)).not.toHaveProperty('pqSwitchEnabled');
  });

  it('refuses every switch-opening write from an unlisted account with the flag on, storing nothing', async () => {
    const srv = hosted();
    const before = [
      'e2ee_device_list_entries',
      'e2ee_identities',
      'e2ee_device_approvals'
    ].map((table) => rows(srv, table));
    for (const [name, send] of requests(srv, false)) {
      const response = await send();
      expect(response.status, name).toBe(403);
      expect(await codeOf(response), name).toBe(PQ_SWITCH_CLOSED_CODE);
    }
    expect(
      [
        'e2ee_device_list_entries',
        'e2ee_identities',
        'e2ee_device_approvals'
      ].map((table) => rows(srv, table))
    ).toEqual(before);
  });

  it('admits the listed account past the gate on the same writes', async () => {
    const srv = hosted();
    for (const [name, send] of requests(srv, true)) {
      const response = await send();
      // Each request fails later on its random signatures, not at the gate.
      expect(response.status, name).not.toBe(401);
      expect(await codeOf(response), name).not.toBe(PQ_SWITCH_CLOSED_CODE);
    }
  });

  it('stores the listed account’s hybrid approval request', async () => {
    // Past the gate is not enough: a 503 (say, storage missing) would pass
    // the test above. The request must be accepted and kept, keys intact.
    const srv = hosted();
    const body = await hybridApprovalBody();
    const response = await srv.call(
      LISTED,
      'POST',
      '/api/e2ee/approvals',
      body
    );
    expect(response.status, await response.clone().text()).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(
      srv.db
        .prepare(
          `SELECT user_id, device_id, state, signing_key, ml_kem_key, ml_dsa_key
           FROM e2ee_device_approvals WHERE id = ?`
        )
        .get(id)
    ).toEqual({
      user_id: LISTED,
      device_id: body.deviceId,
      state: 'requested',
      signing_key: body.signingKey,
      ml_kem_key: body.mlKemKey,
      ml_dsa_key: body.mlDsaKey
    });
  });

  it('admits nobody, the listed account included, for a mixed "*" list', async () => {
    const srv = hosted({
      E2EE_PQ_SWITCH_CANARY_EMAILS: `*, ${emailOf(LISTED)}`
    });
    for (const [name, send] of requests(srv, true)) {
      const response = await send();
      expect(response.status, name).toBe(403);
      expect(await codeOf(response), name).toBe(PQ_SWITCH_CLOSED_CODE);
    }
  });
});
