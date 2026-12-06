/**
 * ADR-024 stage (b), amendment 2026-12-02, wave 6A: the Worker routes that
 * enrol a device or an identity after an account's PQ floor, over the real
 * Worker and SQLite.
 *
 * - Device approval version 3: the request's ML-KEM and ML-DSA keys are
 *   checked and relayed; only a certified version 3 grant, hybrid signed by
 *   a post-quantum approver, completes it; K₂ reaches the device only by
 *   Seal 2 in the append that certifies it.
 * - A version 4 genesis at setup and at a switched account's replacement,
 *   under a version 2 (hybrid) identity transition, and the replaced chain
 *   a marked client checks it against.
 * - `identity-pq-key` wraps, and migration 0075's deploy order.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_LISTED_DEVICES,
  MAX_UNLOCK_TARGETS,
  accountKeyCommitment,
  deviceKeysHash,
  deviceListEntryHash,
  exportPublicKey,
  fromBase64Url,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  publicKeyHash,
  signDeviceApprovalGrant,
  signDeviceListEntry,
  toBase64Url,
  type Bytes,
  type SignedDeviceListEntry
} from '@openzcad/crypto';
import {
  deviceKeysHashV2,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  pqPublicKeyHash,
  signHybridDeviceApprovalGrant,
  signHybridIdentityTransition,
  signPqDeviceListEntry,
  verifyPqDeviceList,
  type HybridDeviceApprovalGrant,
  type HybridIdentityTransition,
  type HybridSigningKey,
  type MlDsa65KeyPair,
  type MlKem768KeyPair,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';
import type { E2eeAccountResponse, E2eeApprovalRecord } from '@openzcad/shared';
import {
  databaseBefore,
  newServer,
  type Server
} from './support/e2ee-documents';
import {
  D1_MAX_BOUND_PARAMETERS,
  migratedDatabase,
  sqliteD1
} from './support/sqlite-d1';
import {
  accepted,
  announceAll,
  appendPq,
  contactsChain,
  floorFor,
  keySequence,
  mlDsaRecord,
  mlKemRecord,
  nextClassicalRevocation,
  nextPqEntry,
  pqAppendBody,
  pqDevice,
  seal1Placeholder,
  seal2Placeholder,
  seedClassicalAccount,
  type PqAccount,
  type PqDevice
} from './support/e2ee-pq';

const USER = 'user_pq';
/** The rollout flag (`requirePqSwitchOpen`), open unless a test closes it. */
// The flag opens the switch only to accounts the canary list names; '*' is all.
const PQ_SWITCH_OPEN = {
  E2EE_PQ_SWITCH_ENABLED: 'true',
  E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
};
const ISSUED = 1_760_000_500_000;

async function expectRefused(
  response: Response,
  status: number,
  code?: string
): Promise<string> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  if (code) expect(JSON.parse(text)).toMatchObject({ code });
  return text;
}

async function expectOk(response: Response, status = 200): Promise<unknown> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text);
}

const account = async (srv: Server, user = USER) =>
  (await expectOk(
    await srv.call('GET', '/api/e2ee/account', { user })
  )) as E2eeAccountResponse;

const hybridOf = (device: PqDevice): HybridSigningKey => ({
  ecdsaPrivateKey: device.signing.privateKey,
  mlDsaSeed: device.mlDsa.seed
});

/** A classical account, switched at its floor (sequence 1). */
async function switched(
  deviceIds: readonly string[] = ['dev_a'],
  options: {
    pending?: readonly string[];
    db?: ReturnType<typeof databaseBefore>;
    srv?: Server;
  } = {}
) {
  const srv = options.srv ?? newServer([], options.db, PQ_SWITCH_OPEN);
  const pq = await seedClassicalAccount(srv.db, USER, deviceIds);
  await announceAll(srv, pq);
  await expectOk(
    await appendPq(
      srv,
      pq,
      await nextPqEntry(pq, {
        floor: await floorFor(contactsChain()),
        pending: options.pending
      })
    )
  );
  return { srv, pq };
}

// --- Device approval, version 3 ------------------------------------------------

/** A version 3 request body for `device`. */
function hybridRequest(device: PqDevice, extra: Record<string, unknown> = {}) {
  return {
    deviceId: device.id,
    label: 'New device',
    signingKey: toBase64Url(device.signingRaw),
    unlockKey: toBase64Url(device.unlockRaw),
    mlKemKey: toBase64Url(device.mlKem.publicKey),
    mlDsaKey: toBase64Url(device.mlDsa.publicKey),
    ...extra
  };
}

async function createApproval(
  srv: Server,
  body: Record<string, unknown>
): Promise<Response> {
  return srv.call('POST', '/api/e2ee/approvals', { user: USER, body });
}

/**
 * Adds `deviceId` with fresh keys in a version 4 entry (built, not sent):
 * the device's request is made with these keys.
 */
async function certifyingEntry(
  pq: PqAccount,
  deviceId: string,
  pending: readonly string[] = []
) {
  const entry = await nextPqEntry(pq, { addDevices: [deviceId], pending });
  return { entry, device: pq.devices.get(deviceId)! };
}

/** The certifying append, with the new device's PQ key records. */
async function certify(
  srv: Server,
  pq: PqAccount,
  entry: PqDeviceListEntry,
  device: PqDevice
): Promise<void> {
  await expectOk(
    await appendPq(srv, pq, entry, {
      pqKeys: [mlDsaRecord(device.mlDsa), mlKemRecord(device.mlKem)]
    })
  );
}

/** A version 3 grant for `device` at the account's current head. */
async function hybridGrant(
  pq: PqAccount,
  approver: PqDevice,
  device: PqDevice,
  overrides: Partial<HybridDeviceApprovalGrant> = {},
  signer: HybridSigningKey = hybridOf(approver)
) {
  const floorIndex = pq.entries.findIndex(
    (entry) => (entry as PqDeviceListEntry).floor
  );
  const grant: HybridDeviceApprovalGrant = {
    userId: USER,
    deviceKeysHash: await deviceKeysHashV2({
      signingKey: device.signingRaw,
      unlockKey: device.unlockRaw,
      mlDsaPublicKey: device.mlDsa.publicKey,
      mlKemPublicKey: device.mlKem.publicKey
    }),
    deviceId: device.id,
    identityKeyHash: await publicKeyHash(pq.identityRaw),
    headSequence: pq.entries.at(-1)!.sequence,
    headHash: await deviceListEntryHash(pq.chain.at(-1)!.entry),
    certified: true,
    approverKeyHash: await publicKeyHash(approver.signingRaw),
    issuedAt: ISSUED,
    contacts: { head: null, confirmed: false },
    floor: {
      sequence: floorIndex,
      entryHash: await deviceListEntryHash(pq.chain[floorIndex]!.entry),
      identityMlDsaKeyHash: await pqPublicKeyHash(
        'ML-DSA-65',
        pq.identityMlDsa.publicKey
      )
    },
    approverMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      approver.mlDsa.publicKey
    ),
    ...overrides
  };
  const signed = await signHybridDeviceApprovalGrant(signer, grant);
  return {
    statement: toBase64Url(signed.statement),
    signature: toBase64Url(signed.signature)
  };
}

describe('device approval after the floor (version 3)', () => {
  it('relays the new device’s post-quantum keys and completes on a certified version 3 grant', async () => {
    const { srv, pq } = await switched();
    const { entry, device } = await certifyingEntry(pq, 'dev_new');
    const created = (await expectOk(
      await createApproval(srv, hybridRequest(device)),
      201
    )) as E2eeApprovalRecord;
    // The approver reads exactly the keys the device sent.
    const relayed = (await expectOk(
      await srv.call('GET', `/api/e2ee/approvals/${created.id}`, {
        user: USER
      })
    )) as E2eeApprovalRecord;
    expect(relayed.mlKemKey).toBe(toBase64Url(device.mlKem.publicKey));
    expect(relayed.mlDsaKey).toBe(toBase64Url(device.mlDsa.publicKey));

    // The approver certifies the device, its K₂ by Seal 2 in that append.
    await certify(srv, pq, entry, device);
    const wrap = srv.db
      .prepare(
        `SELECT purpose, wrapped FROM e2ee_key_wraps
         WHERE user_id = ? AND target_id = 'dev_new'`
      )
      .all(USER) as { purpose: string; wrapped: string }[];
    expect(wrap).toEqual([
      { purpose: 'account-key', wrapped: seal2Placeholder() }
    ]);

    const approver = pq.devices.get('dev_a')!;
    const done = (await expectOk(
      await srv.call('POST', `/api/e2ee/approvals/${created.id}/complete`, {
        user: USER,
        body: { grant: await hybridGrant(pq, approver, device) }
      })
    )) as E2eeApprovalRecord;
    expect(done.state).toBe('completed');
    expect(done.grant?.signature).toHaveLength(4499);
    // A certified device opens its own wrap: no read-only copy exists.
    expect(
      srv.db
        .prepare(
          `SELECT COUNT(*) AS n FROM e2ee_key_wraps
           WHERE user_id = ? AND purpose = 'account-key-approval'`
        )
        .get(USER)
    ).toEqual({ n: 0 });
  });

  it('serves the post-quantum keys in the pending-approvals list the approver reads', async () => {
    const { srv, pq } = await switched();
    const { entry, device } = await certifyingEntry(pq, 'dev_new');
    const created = (await expectOk(
      await createApproval(srv, hybridRequest(device)),
      201
    )) as E2eeApprovalRecord;
    // An approver finds the request in its list (not by id) and binds the
    // device's code to exactly the keys listed there.
    const { approvals } = (await expectOk(
      await srv.call('GET', '/api/e2ee/approvals', { user: USER })
    )) as { approvals: E2eeApprovalRecord[] };
    expect(approvals).toHaveLength(1);
    const listed = approvals[0]!;
    expect(listed.id).toBe(created.id);
    expect(listed.mlKemKey).toBe(toBase64Url(device.mlKem.publicKey));
    expect(listed.mlDsaKey).toBe(toBase64Url(device.mlDsa.publicKey));
    // The certifying device, as the approver rebuilds it from the list.
    const fromList: PqDevice = {
      ...device,
      signingRaw: Buffer.from(listed.signingKey, 'base64url'),
      unlockRaw: Buffer.from(listed.unlockKey, 'base64url'),
      mlKem: {
        ...device.mlKem,
        publicKey: Buffer.from(listed.mlKemKey!, 'base64url')
      },
      mlDsa: {
        ...device.mlDsa,
        publicKey: Buffer.from(listed.mlDsaKey!, 'base64url')
      }
    };
    await certify(srv, pq, entry, fromList);
    const done = (await expectOk(
      await srv.call('POST', `/api/e2ee/approvals/${listed.id}/complete`, {
        user: USER,
        body: {
          grant: await hybridGrant(pq, pq.devices.get('dev_a')!, fromList)
        }
      })
    )) as E2eeApprovalRecord;
    expect(done.state).toBe('completed');
    // A completed approval leaves the list.
    expect(
      (
        (await expectOk(
          await srv.call('GET', '/api/e2ee/approvals', { user: USER })
        )) as { approvals: E2eeApprovalRecord[] }
      ).approvals
    ).toEqual([]);
  });

  it('refuses every other answer to a post-quantum request', async () => {
    const { srv, pq } = await switched(['dev_a', 'dev_b'], {
      pending: ['dev_b']
    });
    const { entry, device } = await certifyingEntry(pq, 'dev_new', ['dev_b']);
    const { id } = (await expectOk(
      await createApproval(srv, hybridRequest(device)),
      201
    )) as E2eeApprovalRecord;
    const complete = (body: Record<string, unknown>) =>
      srv.call('POST', `/api/e2ee/approvals/${id}/complete`, {
        user: USER,
        body
      });
    const approver = pq.devices.get('dev_a')!;

    // Before the certifying append: the grant claims what the list lacks.
    await expectRefused(
      await complete({ grant: await hybridGrant(pq, approver, device) }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    await certify(srv, pq, entry, device);

    // A classical grant, from a classical signature, for a hybrid exchange.
    const classical = await signDeviceApprovalGrant(
      approver.signing.privateKey,
      {
        userId: USER,
        deviceKeysHash: await deviceKeysHash(
          device.signingRaw,
          device.unlockRaw
        ),
        deviceId: device.id,
        identityKeyHash: await publicKeyHash(pq.identityRaw),
        headSequence: pq.entries.at(-1)!.sequence,
        headHash: await deviceListEntryHash(pq.chain.at(-1)!.entry),
        certified: true,
        approverKeyHash: await publicKeyHash(approver.signingRaw),
        issuedAt: ISSUED
      }
    );
    await expectRefused(
      await complete({
        grant: {
          statement: toBase64Url(classical.statement),
          signature: toBase64Url(classical.signature)
        }
      }),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    // A read-only copy, even by Seal 2: K₂ goes only with certification.
    await expectRefused(
      await complete({
        grant: await hybridGrant(pq, approver, device),
        sealedAccountKey: seal2Placeholder()
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // An uncertified grant.
    await expectRefused(
      await complete({
        grant: await hybridGrant(pq, approver, device, { certified: false })
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // pk_new must cover all four keys (version 2), not the P-256 pair.
    await expectRefused(
      await complete({
        grant: await hybridGrant(pq, approver, device, {
          deviceKeysHash: await deviceKeysHash(
            device.signingRaw,
            device.unlockRaw
          )
        })
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // Another floor than the account's.
    await expectRefused(
      await complete({
        grant: await hybridGrant(pq, approver, device, {
          floor: {
            sequence: 1,
            entryHash: new Uint8Array(32).fill(9),
            identityMlDsaKeyHash: await pqPublicKeyHash(
              'ML-DSA-65',
              pq.identityMlDsa.publicKey
            )
          }
        })
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // A pending approver has no post-quantum keys to sign with.
    const pending = pq.devices.get('dev_b')!;
    await expectRefused(
      await complete({ grant: await hybridGrant(pq, pending, device) }),
      403,
      'E2EE_APPROVER_UNKNOWN'
    );
    // Signed by another pair than the approver the grant names.
    await expectRefused(
      await complete({
        grant: await hybridGrant(pq, approver, device, {}, pq.hybrid)
      }),
      403,
      'E2EE_APPROVER_UNKNOWN'
    );
    // The ML-DSA half alone is not the approver's.
    const forged = await hybridGrant(
      pq,
      approver,
      device,
      {},
      {
        ecdsaPrivateKey: approver.signing.privateKey,
        mlDsaSeed: (await generateMlDsa65KeyPair()).seed
      }
    );
    await expectRefused(
      await complete({ grant: forged }),
      403,
      'E2EE_APPROVER_UNKNOWN'
    );
    // A version 3 statement under a version 1 signature.
    await expectRefused(
      await complete({
        grant: {
          statement: (await hybridGrant(pq, approver, device)).statement,
          signature: toBase64Url(classical.signature)
        }
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // Nothing moved; the right grant still completes it.
    expect(
      (
        (await expectOk(
          await complete({ grant: await hybridGrant(pq, approver, device) })
        )) as E2eeApprovalRecord
      ).state
    ).toBe('completed');
  });

  it('checks a request’s post-quantum keys before storing anything', async () => {
    const { srv } = await switched();
    const device = await pqDevice('dev_new');
    const kem = toBase64Url(device.mlKem.publicKey);
    const dsa = toBase64Url(device.mlDsa.publicKey);
    for (const extra of [
      { mlDsaKey: undefined },
      { mlKemKey: undefined },
      { mlKemKey: kem.slice(1) },
      { mlKemKey: `${kem}A` },
      { mlDsaKey: dsa.slice(1) },
      // The keys swapped: each has the other's length.
      { mlKemKey: dsa, mlDsaKey: kem },
      // Not an ML-KEM-768 key: coefficients outside the modulus.
      { mlKemKey: toBase64Url(new Uint8Array(1184).fill(0xff)) },
      { mlKemKey: 7 }
    ]) {
      await expectRefused(
        await createApproval(srv, hybridRequest(device, extra)),
        400,
        'E2EE_REQUEST_INVALID'
      );
    }
    expect(
      srv.db.prepare('SELECT COUNT(*) AS n FROM e2ee_device_approvals').get()
    ).toEqual({ n: 0 });
  });

  it('takes no classical request once the account has switched, and changes nothing before', async () => {
    const classicalBody = async () => {
      const signing = await generateSigningKeyPair(false);
      return {
        deviceId: 'dev_new',
        label: 'New device',
        signingKey: toBase64Url(await exportPublicKey(signing.publicKey)),
        unlockKey: toBase64Url(
          await exportPublicKey((await generateEncryptionKeyPair()).publicKey)
        )
      };
    };
    const before = newServer([], undefined, PQ_SWITCH_OPEN);
    await seedClassicalAccount(before.db, USER);
    const record = (await expectOk(
      await createApproval(before, await classicalBody()),
      201
    )) as E2eeApprovalRecord;
    expect(record.mlKemKey).toBeNull();
    expect(record.mlDsaKey).toBeNull();

    const { srv } = await switched();
    await expectRefused(
      await createApproval(srv, await classicalBody()),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
  });
});

// --- A version 4 genesis ------------------------------------------------------

interface Genesis {
  identity: Awaited<ReturnType<typeof generateSigningKeyPair>>;
  identityRaw: Bytes;
  identityMlDsa: MlDsa65KeyPair;
  hybrid: HybridSigningKey;
  device: PqDevice;
  recoveryMlKem: MlKem768KeyPair;
  entry: PqDeviceListEntry;
  signed: SignedDeviceListEntry;
  wraps: { purpose: string; targetId: string; wrapped: string }[];
  pqKeys: string[];
}

/**
 * A new identity that starts at its own floor, for `userId`: `device` and
 * `devices` listed, and `targets` unlock targets (the recovery key `rk_2`,
 * then passkeys `pk_1`, `pk_2`, …).
 */
async function pqGenesis(
  userId: string,
  options: {
    replaces?: Bytes;
    device?: PqDevice;
    devices?: readonly PqDevice[];
    targets?: number;
    mutate?: (entry: PqDeviceListEntry) => PqDeviceListEntry;
  } = {}
): Promise<Genesis> {
  const identity = await generateSigningKeyPair(false);
  const identityRaw = await exportPublicKey(identity.publicKey);
  const identityMlDsa = await generateMlDsa65KeyPair();
  const device = options.device ?? (await pqDevice('dev_a'));
  const listed = [device, ...(options.devices ?? [])];
  const targetIds = Array.from({ length: options.targets ?? 1 }, (_, i) =>
    i === 0 ? 'rk_2' : `pk_${i}`
  );
  const targetKems: MlKem768KeyPair[] = [];
  for (const _ of targetIds) targetKems.push(await generateMlKem768KeyPair());
  const recoveryMlKem = targetKems[0]!;
  const ecdh = async () =>
    exportPublicKey((await generateEncryptionKeyPair()).publicKey);
  const devices: PqDeviceListEntry['devices'][number][] = [];
  for (const listedDevice of listed) {
    devices.push({
      deviceId: listedDevice.id,
      label: listedDevice.id,
      signingKey: listedDevice.signingRaw,
      unlockKey: listedDevice.unlockRaw,
      addedAt: ISSUED,
      pq: {
        mlDsaKeyHash: await pqPublicKeyHash(
          'ML-DSA-65',
          listedDevice.mlDsa.publicKey
        ),
        mlKemKeyHash: await pqPublicKeyHash(
          'ML-KEM-768',
          listedDevice.mlKem.publicKey
        )
      }
    });
  }
  const unlockTargets: PqDeviceListEntry['unlockTargets'][number][] = [];
  for (const [i, targetId] of targetIds.entries()) {
    unlockTargets.push({
      kind: i === 0 ? 'recovery-key' : 'passkey',
      targetId,
      publicKey: await ecdh(),
      addedAt: ISSUED,
      mlKemKeyHash: await pqPublicKeyHash(
        'ML-KEM-768',
        targetKems[i]!.publicKey
      )
    });
  }
  let entry: PqDeviceListEntry = {
    userId,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: ISSUED,
    previousIdentityKeyHash: options.replaces
      ? await publicKeyHash(options.replaces)
      : null,
    encryptionKey: await ecdh(),
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    identityMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      identityMlDsa.publicKey
    ),
    devices,
    unlockTargets,
    revoked: [],
    floor: { contactsHead: null, historicalWraps: [] }
  };
  if (options.mutate) entry = options.mutate(entry);
  const hybrid = {
    ecdsaPrivateKey: identity.privateKey,
    mlDsaSeed: identityMlDsa.seed
  };
  const signed = await signPqDeviceListEntry(hybrid, entry);
  return {
    identity,
    identityRaw,
    identityMlDsa,
    hybrid,
    device,
    recoveryMlKem,
    entry,
    signed,
    wraps: [
      ...listed.map((d) => ({
        purpose: 'account-key',
        targetId: d.id,
        wrapped: seal2Placeholder()
      })),
      ...targetIds.flatMap((targetId) => [
        { purpose: 'account-key', targetId, wrapped: seal2Placeholder() },
        { purpose: 'identity-key', targetId, wrapped: seal2Placeholder() },
        { purpose: 'identity-pq-key', targetId, wrapped: seal2Placeholder() },
        {
          purpose: 'unlock-target-key',
          targetId,
          wrapped: toBase64Url(new Uint8Array(120).fill(3))
        }
      ]),
      {
        purpose: 'encryption-key',
        targetId: 'current',
        wrapped: toBase64Url(new Uint8Array(200).fill(5))
      }
    ],
    pqKeys: [
      mlDsaRecord(identityMlDsa),
      ...listed.flatMap((d) => [mlDsaRecord(d.mlDsa), mlKemRecord(d.mlKem)]),
      ...targetKems.map((kem) => mlKemRecord(kem))
    ]
  };
}

const genesisBody = (
  genesis: Genesis,
  overrides: Record<string, unknown> = {}
) => ({
  identityKey: toBase64Url(genesis.identityRaw),
  entry: toBase64Url(genesis.signed.entry),
  signature: toBase64Url(genesis.signed.signature),
  wraps: genesis.wraps,
  pqKeys: genesis.pqKeys,
  ...overrides
});

describe('a version 4 genesis at setup', () => {
  async function fresh(db?: ReturnType<typeof databaseBefore>) {
    const srv = newServer([], db, PQ_SWITCH_OPEN);
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const setup = (body: Record<string, unknown>) =>
      srv.call('POST', '/api/e2ee/setup', { user: 'user_fresh', body });
    return { srv, setup };
  }

  it('starts an identity at its own floor, with its key records and ML-DSA seed', async () => {
    const { srv, setup } = await fresh();
    const genesis = await pqGenesis('user_fresh');
    const served = (await expectOk(
      await setup(genesisBody(genesis)),
      201
    )) as E2eeAccountResponse;
    expect(served.current?.entries).toHaveLength(1);
    expect(served.current?.entries[0]?.signature).toHaveLength(4499);
    expect(served.current?.pq?.keys).toHaveLength(4);
    expect(
      served.current?.wraps.find((w) => w.purpose === 'identity-pq-key')
    ).toMatchObject({ targetId: 'rk_2', wrapped: seal2Placeholder() });
    expect(served.current?.transition).toBeNull();
    expect(served.current?.replaced).toBeUndefined();
    expect(
      srv.db
        .prepare(
          'SELECT COUNT(*) AS n FROM e2ee_pq_public_keys WHERE user_id = ?'
        )
        .get('user_fresh')
    ).toEqual({ n: 4 });
  });

  it('refuses a version 4 genesis that is not a complete floor', async () => {
    const { srv, setup } = await fresh();
    const genesis = await pqGenesis('user_fresh');
    const without = (purpose: string) =>
      genesis.wraps.filter((w) => w.purpose !== purpose);
    // The ML-DSA seed of every target.
    await expectRefused(
      await setup(genesisBody(genesis, { wraps: without('identity-pq-key') })),
      400
    );
    // Every certified key's record.
    await expectRefused(
      await setup(genesisBody(genesis, { pqKeys: genesis.pqKeys.slice(1) })),
      400
    );
    await expectRefused(
      await setup(genesisBody(genesis, { pqKeys: undefined })),
      400
    );
    // Seal 2 only.
    await expectRefused(
      await setup(
        genesisBody(genesis, {
          wraps: genesis.wraps.map((w) =>
            w.purpose === 'account-key'
              ? { ...w, wrapped: seal1Placeholder() }
              : w
          )
        })
      ),
      409,
      'E2EE_PQ_SEAL_REQUIRED'
    );
    // A contacts head, a historical wrap or a pending device in a first
    // entry: the version 4 format itself refuses them (checkPqGenesis
    // checks them again).
    // A classical genesis seals no ML-DSA seed and brings no PQ keys.
    const classic = await seedClassicalAccount(newServer([]).db, 'user_fresh');
    const classicalBody = {
      identityKey: toBase64Url(classic.identityRaw),
      entry: toBase64Url(classic.chain[0]!.entry),
      signature: toBase64Url(classic.chain[0]!.signature),
      wraps: [
        {
          purpose: 'identity-pq-key',
          targetId: 'rk_1',
          wrapped: seal2Placeholder()
        }
      ]
    };
    await expectRefused(await setup(classicalBody), 400);
    expect(
      srv.db.prepare('SELECT COUNT(*) AS n FROM e2ee_identities').get()
    ).toEqual({ n: 0 });
  });
});

// --- Replacing a switched identity --------------------------------------------

async function replacementBody(
  pq: PqAccount,
  genesis: Genesis,
  transition: { statement: Uint8Array; signature: Uint8Array },
  overrides: Record<string, unknown> = {}
) {
  return {
    generation: 2,
    ...genesisBody(genesis),
    transition: {
      statement: toBase64Url(transition.statement),
      signature: toBase64Url(transition.signature)
    },
    history: {
      generation: 1,
      keySequence: keySequence(pq),
      wrapped: toBase64Url(Object.assign(new Uint8Array(41), { 0: 2 }))
    },
    ...overrides
  };
}

async function hybridTransition(
  pq: PqAccount,
  genesis: Genesis,
  signer:
    { pair: HybridSigningKey; ecdsaRaw: Bytes; mlDsa: Bytes } | 'identity',
  overrides: Partial<HybridIdentityTransition> = {}
) {
  const by =
    signer === 'identity'
      ? {
          pair: pq.hybrid,
          ecdsaRaw: pq.identityRaw,
          mlDsa: pq.identityMlDsa.publicKey
        }
      : signer;
  return signHybridIdentityTransition(by.pair, {
    userId: USER,
    oldIdentityKeyHash: await publicKeyHash(pq.identityRaw),
    newIdentityKey: genesis.identityRaw,
    newGenesisHash: await deviceListEntryHash(genesis.signed.entry),
    signer: signer === 'identity' ? 'identity' : 'device',
    signerKeyHash: await publicKeyHash(by.ecdsaRaw),
    signedAt: ISSUED,
    newIdentityMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      genesis.identityMlDsa.publicKey
    ),
    signerMlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', by.mlDsa),
    ...overrides
  });
}

describe('replacing a switched identity', () => {
  const replace = (srv: Server, body: Record<string, unknown>) =>
    srv.call('POST', '/api/e2ee/identity', { user: USER, body });

  it('takes a version 2 transition by the identity pair, and serves the chain it replaced', async () => {
    const { srv, pq } = await switched();
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const transition = await hybridTransition(pq, genesis, 'identity');
    const served = (await expectOk(
      await replace(srv, await replacementBody(pq, genesis, transition))
    )) as E2eeAccountResponse;
    expect(served.current?.generation).toBe(2);
    expect(served.current?.transition).toEqual({
      statement: toBase64Url(transition.statement),
      signature: toBase64Url(transition.signature)
    });
    // The replaced chain and its keys, for a marked client's check.
    const replaced = served.current?.replaced;
    expect(replaced?.generation).toBe(1);
    expect(replaced?.identityKey).toBe(toBase64Url(pq.identityRaw));
    expect(replaced?.entries.map((e) => e.entry)).toEqual(
      pq.chain.map((signed) => toBase64Url(signed.entry))
    );
    expect(replaced?.pqKeys.map((k) => k.keyHash)).toContain(
      Buffer.from(
        await pqPublicKeyHash('ML-DSA-65', pq.identityMlDsa.publicKey)
      ).toString('hex')
    );
    // Stored in the version 2 columns; the version 1 ones stay empty.
    expect(
      srv.db
        .prepare(
          `SELECT transition_statement, transition_signature,
                  length(pq_transition_signature) AS n
           FROM e2ee_identities WHERE user_id = ? AND generation = 2`
        )
        .get(USER)
    ).toEqual({
      transition_statement: null,
      transition_signature: null,
      n: 4499
    });
    // A later read serves the same.
    expect((await account(srv)).current?.replaced).toEqual(replaced);
  });

  it('takes a version 2 transition by a live device with post-quantum keys, not by a pending one', async () => {
    const { srv, pq } = await switched(['dev_a', 'dev_b'], {
      pending: ['dev_b']
    });
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const signerOf = (id: string) => {
      const device = pq.devices.get(id)!;
      return {
        pair: hybridOf(device),
        ecdsaRaw: device.signingRaw,
        mlDsa: device.mlDsa.publicKey
      };
    };
    await expectRefused(
      await replace(
        srv,
        await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, signerOf('dev_b'))
        )
      ),
      403,
      'E2EE_TRANSITION_UNAUTHORIZED'
    );
    const served = (await expectOk(
      await replace(
        srv,
        await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, signerOf('dev_a'))
        )
      )
    )) as E2eeAccountResponse;
    expect(served.current?.generation).toBe(2);
  });

  it('refuses a classical replacement of a switched identity, and anything the transition does not describe', async () => {
    const { srv, pq } = await switched();
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const good = await hybridTransition(pq, genesis, 'identity');
    // A version 1 transition.
    const v1 = new Uint8Array(good.statement.subarray(0, 200));
    v1[3] = 1;
    await expectRefused(
      await replace(
        srv,
        await replacementBody(pq, genesis, {
          statement: v1,
          signature: Object.assign(new Uint8Array(65), { 0: 1 })
        })
      ),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    // A classical genesis under a version 2 transition.
    const classical = await seedClassicalAccount(newServer([]).db, USER);
    await expectRefused(
      await replace(
        srv,
        await replacementBody(pq, genesis, good, {
          identityKey: toBase64Url(classical.identityRaw),
          entry: toBase64Url(classical.chain[0]!.entry),
          signature: toBase64Url(classical.chain[0]!.signature),
          pqKeys: undefined
        })
      ),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    // A transition naming another genesis, or another ML-DSA key.
    for (const overrides of [
      { newGenesisHash: new Uint8Array(32).fill(4) },
      { newIdentityMlDsaKeyHash: new Uint8Array(32).fill(4) }
    ]) {
      await expectRefused(
        await replace(
          srv,
          await replacementBody(
            pq,
            genesis,
            await hybridTransition(pq, genesis, 'identity', overrides)
          )
        ),
        400,
        'E2EE_REQUEST_INVALID'
      );
    }
    // A signature by the ECDSA half alone with another ML-DSA key.
    await expectRefused(
      await replace(
        srv,
        await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, {
            pair: {
              ecdsaPrivateKey: pq.identity.privateKey,
              mlDsaSeed: (await generateMlDsa65KeyPair()).seed
            },
            ecdsaRaw: pq.identityRaw,
            mlDsa: pq.identityMlDsa.publicKey
          })
        )
      ),
      403,
      'E2EE_TRANSITION_UNAUTHORIZED'
    );
    expect(
      srv.db
        .prepare(
          'SELECT MAX(generation) AS g FROM e2ee_identities WHERE user_id = ?'
        )
        .get(USER)
    ).toEqual({ g: 1 });
  });

  it('replaces an identity that has not switched classically only', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER);
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const statement = (await hybridTransition(pq, genesis, 'identity'))
      .statement;
    await expectRefused(
      await replace(
        srv,
        await replacementBody(pq, genesis, {
          statement,
          signature: new Uint8Array(1 + 64 + 3309).fill(2)
        })
      ),
      400,
      'E2EE_REQUEST_INVALID'
    );
  });
});

// --- identity-pq-key in appends ------------------------------------------------

describe('the identity’s ML-DSA seed in device-list appends', () => {
  it('is required for every target the floor migrates, and refused anywhere else', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER);
    await announceAll(srv, pq);
    const floor = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body } = await pqAppendBody(pq, floor);
    const wraps = body.wraps as { purpose: string; targetId: string }[];
    const send = (extra: Record<string, unknown>) =>
      srv.call('POST', '/api/e2ee/device-list', {
        user: USER,
        body: { ...body, ...extra }
      });
    await expectRefused(
      await send({
        wraps: wraps.filter((w) => w.purpose !== 'identity-pq-key')
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // Not for a device.
    await expectRefused(
      await send({
        wraps: [
          ...wraps,
          {
            purpose: 'identity-pq-key',
            targetId: 'dev_a',
            wrapped: seal2Placeholder()
          }
        ]
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    // Seal 2 of a 32-byte seed only.
    await expectRefused(
      await send({
        wraps: wraps.map((w) =>
          w.purpose === 'identity-pq-key'
            ? {
                ...w,
                wrapped: toBase64Url(
                  Object.assign(new Uint8Array(1300), { 0: 2 })
                )
              }
            : w
        )
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
    expect((await send({})).status).toBe(200);
    expect(
      srv.db
        .prepare(
          `SELECT target_id FROM e2ee_key_wraps
           WHERE user_id = ? AND purpose = 'identity-pq-key'`
        )
        .all(USER)
        .map((row) => ({ ...row }))
    ).toEqual([{ target_id: 'rk_1' }]);
  });

  it('is refused in a classical append', async () => {
    const srv = newServer([], undefined, PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER, ['dev_a', 'dev_b']);
    const signed = await signDeviceListEntry(
      pq.identity.privateKey,
      await nextClassicalRevocation(pq, 'dev_b')
    );
    await expectRefused(
      await srv.call('POST', '/api/e2ee/device-list', {
        user: USER,
        body: {
          generation: 1,
          entry: toBase64Url(signed.entry),
          signature: toBase64Url(signed.signature),
          wraps: [
            {
              purpose: 'identity-pq-key',
              targetId: 'rk_1',
              wrapped: seal2Placeholder()
            }
          ]
        }
      }),
      400,
      // Any Seal 2 record before the floor is refused first.
      'E2EE_PQ_SEAL_BEFORE_FLOOR'
    );
    // Neither is the purpose taken under any other record.
    await expectRefused(
      await srv.call('POST', '/api/e2ee/device-list', {
        user: USER,
        body: {
          generation: 1,
          entry: toBase64Url(signed.entry),
          signature: toBase64Url(signed.signature),
          wraps: [
            {
              purpose: 'identity-pq-key',
              targetId: 'rk_1',
              wrapped: seal1Placeholder()
            }
          ]
        }
      }),
      400,
      'E2EE_REQUEST_INVALID'
    );
  });
});

// --- The switch rollout flag ---------------------------------------------------

describe('the switch rollout flag (E2EE_PQ_SWITCH_ENABLED)', () => {
  const stored = (srv: Server, userId: string) => ({
    identities: srv.db
      .prepare('SELECT COUNT(*) AS n FROM e2ee_identities WHERE user_id = ?')
      .get(userId),
    entries: srv.db
      .prepare(
        'SELECT COUNT(*) AS n FROM e2ee_device_list_entries WHERE user_id = ?'
      )
      .get(userId),
    wraps: srv.db
      .prepare('SELECT COUNT(*) AS n FROM e2ee_key_wraps WHERE user_id = ?')
      .get(userId),
    pqKeys: srv.db
      .prepare(
        'SELECT COUNT(*) AS n FROM e2ee_pq_public_keys WHERE user_id = ?'
      )
      .get(userId)
  });

  it('refuses a version 4 genesis at setup while closed, storing nothing', async () => {
    const srv = newServer([], undefined, { E2EE_PQ_SWITCH_ENABLED: 'false' });
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const genesis = await pqGenesis('user_fresh');
    await expectRefused(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: genesisBody(genesis)
      }),
      403,
      'E2EE_PQ_SWITCH_CLOSED'
    );
    expect(stored(srv, 'user_fresh')).toEqual({
      identities: { n: 0 },
      entries: { n: 0 },
      wraps: { n: 0 },
      pqKeys: { n: 0 }
    });
  });

  it.each(['true', 'false'])(
    'refuses a classical account’s version 4 replacement with rollout flag %s',
    async (enabled) => {
      const srv = newServer([], undefined, {
        ...PQ_SWITCH_OPEN,
        E2EE_PQ_SWITCH_ENABLED: enabled
      });
      const pq = await seedClassicalAccount(srv.db, USER);
      const before = stored(srv, USER);
      const genesis = await pqGenesis(USER, {
        replaces: pq.identityRaw,
        device: pq.devices.get('dev_a')
      });
      await expectRefused(
        await srv.call('POST', '/api/e2ee/identity', {
          user: USER,
          body: await replacementBody(
            pq,
            genesis,
            await hybridTransition(pq, genesis, 'identity')
          )
        }),
        400,
        'E2EE_REQUEST_INVALID'
      );
      expect(stored(srv, USER)).toEqual(before);
    }
  );

  it('keeps a switched account’s replacement working once closed', async () => {
    const { srv, pq } = await switched();
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const served = (await expectOk(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, 'identity')
        )
      })
    )) as E2eeAccountResponse;
    expect(served.current?.generation).toBe(2);
  });
});

// --- Before migration 0075 -------------------------------------------------------

describe('before migration 0075', () => {
  it('answers 503 on every new path and keeps the classical ones working', async () => {
    const srv = newServer([], databaseBefore(75), PQ_SWITCH_OPEN);
    const pq = await seedClassicalAccount(srv.db, USER);
    await announceAll(srv, pq);
    // The floor seals the ML-DSA seed, which has no column yet: with the
    // seed or without it, the append waits for the migration.
    const floor = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    const { body } = await pqAppendBody(pq, floor);
    for (const wraps of [
      body.wraps as { purpose: string }[],
      (body.wraps as { purpose: string }[]).filter(
        (w) => w.purpose !== 'identity-pq-key'
      )
    ]) {
      await expectRefused(
        await srv.call('POST', '/api/e2ee/device-list', {
          user: USER,
          body: { ...body, wraps }
        }),
        503,
        'E2EE_UNAVAILABLE'
      );
    }
    // A version 3 request.
    await expectRefused(
      await createApproval(srv, hybridRequest(await pqDevice('dev_new'))),
      503,
      'E2EE_UNAVAILABLE'
    );
    // A version 4 genesis.
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    await expectRefused(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: genesisBody(await pqGenesis('user_fresh'))
      }),
      503,
      'E2EE_UNAVAILABLE'
    );
    // The classical paths: the account and a classical request, with no
    // post-quantum fields on either.
    const served = await account(srv);
    expect(served.current?.entries).toHaveLength(1);
    expect(served.current?.replaced).toBeUndefined();
    const signing = await generateSigningKeyPair(false);
    const record = (await expectOk(
      await createApproval(srv, {
        deviceId: 'dev_new',
        label: 'New device',
        signingKey: toBase64Url(await exportPublicKey(signing.publicKey)),
        unlockKey: toBase64Url(
          await exportPublicKey((await generateEncryptionKeyPair()).publicKey)
        )
      }),
      201
    )) as E2eeApprovalRecord;
    expect(record).not.toHaveProperty('mlKemKey');
    expect(record).not.toHaveProperty('mlDsaKey');
  });
});

// --- D1's bound-parameter limit -------------------------------------------------

/**
 * A server whose D1 records the widest statement it is given. The shim
 * refuses one past D1's limit (the request then fails), so the record also
 * names a statement that broke it.
 */
function bindRecordingServer() {
  const db = migratedDatabase();
  let widest = { binds: 0, sql: '' };
  const srv = newServer([], db, {
    ...PQ_SWITCH_OPEN,
    DB: sqliteD1(db, {
      onStatement: (sql, bindings) => {
        if (bindings.length > widest.binds) {
          widest = { binds: bindings.length, sql };
        }
      }
    })
  });
  return { srv, widest: () => widest };
}

const pqDevices = async (prefix: string, count: number) => {
  const made: PqDevice[] = [];
  for (let i = 0; i < count; i++) made.push(await pqDevice(`${prefix}${i}`));
  return made;
};

describe('D1 bound parameters at the largest allowed lists', () => {
  it('keeps every statement of a full version 4 setup within D1’s limit', async () => {
    const { srv, widest } = bindRecordingServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const genesis = await pqGenesis('user_fresh', {
      devices: await pqDevices('dev_', MAX_LISTED_DEVICES - 1),
      targets: MAX_UNLOCK_TARGETS
    });
    expect(genesis.entry.devices).toHaveLength(MAX_LISTED_DEVICES);
    const served = (await expectOk(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: genesisBody(genesis)
      }),
      201
    )) as E2eeAccountResponse;
    expect(served.current?.pq?.keys).toHaveLength(genesis.pqKeys.length);
    expect(widest().binds, widest().sql).toBeLessThanOrEqual(
      D1_MAX_BOUND_PARAMETERS
    );
  }, 120_000);

  it('keeps every statement of a full switched replacement, and a version 3 approval into a full list, within D1’s limit', async () => {
    const { srv, widest } = bindRecordingServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run(USER, '2026-12-01T00:00:00.000Z');
    const ids = Array.from({ length: MAX_LISTED_DEVICES - 1 }, (_, i) =>
      i === 0 ? 'dev_a' : `dev_${i}`
    );
    const { pq } = await switched(ids, { srv });

    // A version 3 approval fills the list.
    const { entry, device } = await certifyingEntry(pq, 'dev_new');
    expect(entry.devices).toHaveLength(MAX_LISTED_DEVICES);
    const created = (await expectOk(
      await createApproval(srv, hybridRequest(device)),
      201
    )) as E2eeApprovalRecord;
    await certify(srv, pq, entry, device);
    await expectOk(
      await srv.call('POST', `/api/e2ee/approvals/${created.id}/complete`, {
        user: USER,
        body: {
          grant: await hybridGrant(pq, pq.devices.get('dev_a')!, device)
        }
      })
    );

    // The identity is replaced by a full genesis that drops every old
    // device but one.
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a'),
      devices: await pqDevices('dev_r', MAX_LISTED_DEVICES - 1),
      targets: MAX_UNLOCK_TARGETS
    });
    const transition = await hybridTransition(pq, genesis, 'identity');
    const served = (await expectOk(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: await replacementBody(pq, genesis, transition)
      })
    )) as E2eeAccountResponse;
    expect(served.current?.generation).toBe(2);
    expect(served.current?.replaced?.entries).toHaveLength(pq.chain.length);
    expect(widest().binds, widest().sql).toBeLessThanOrEqual(
      D1_MAX_BOUND_PARAMETERS
    );
  }, 180_000);
});

// --- Review round 1 --------------------------------------------------------------

/**
 * A server whose D1 runs `beforeWrite` (once set) ahead of each write: a
 * batch, or a statement's `run`. A test lands another request there, between
 * a request's checks and its write.
 */
function hookedServer(env: Record<string, unknown> = PQ_SWITCH_OPEN) {
  const db = migratedDatabase();
  const base = sqliteD1(db);
  const hook: {
    beforeWrite?: (sql: string) => Promise<void>;
    beforeRead?: (sql: string) => void;
  } = {};
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const queries = new WeakMap<D1PreparedStatement, string>();
  const wrap = (
    sql: string,
    statement: D1PreparedStatement
  ): D1PreparedStatement => {
    const wrapped = {
      bind: (...values: unknown[]) => wrap(sql, statement.bind(...values)),
      first: () => statement.first(),
      all: () => {
        hook.beforeRead?.(sql);
        return statement.all();
      },
      run: async () => {
        await hook.beforeWrite?.(sql);
        return statement.run();
      }
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    queries.set(wrapped, sql);
    return wrapped;
  };
  const DB = {
    prepare: (sql: string) => wrap(sql, base.prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      await hook.beforeWrite?.(
        statements.map((s) => queries.get(s) ?? '').join('\n')
      );
      return base.batch(statements.map((s) => originals.get(s) ?? s));
    }
  };
  const srv = newServer([], db, { ...env, DB });
  return { srv, hook };
}

const classicalRequest = async () => ({
  deviceId: 'dev_new',
  label: 'New device',
  signingKey: toBase64Url(
    await exportPublicKey((await generateSigningKeyPair(false)).publicKey)
  ),
  unlockKey: toBase64Url(
    await exportPublicKey((await generateEncryptionKeyPair()).publicKey)
  )
});

const approvalCount = (srv: Server) =>
  srv.db
    .prepare(
      'SELECT COUNT(*) AS n FROM e2ee_device_approvals WHERE user_id = ?'
    )
    .get(USER);

describe('review round 1', () => {
  it('lands nothing from a delayed copy of a setup another copy already made', async () => {
    const { srv, hook } = hookedServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const body = genesisBody(await pqGenesis('user_fresh'));
    const setup = () =>
      srv.call('POST', '/api/e2ee/setup', { user: 'user_fresh', body });
    const moved = fromBase64Url(seal2Placeholder());
    moved[100] = 7;
    const wraps = () =>
      srv.db
        .prepare(
          `SELECT purpose, target_id, key_sequence, wrapped, updated_at
           FROM e2ee_key_wraps WHERE user_id = ? ORDER BY purpose, target_id`
        )
        .all('user_fresh') as { purpose: string; wrapped: string }[];
    let afterFirst: ReturnType<typeof wraps> = [];
    hook.beforeWrite = async (sql) => {
      if (!sql.includes('INSERT INTO e2ee_identities')) return;
      hook.beforeWrite = undefined;
      // The first copy lands, then the account moves on: its account-key
      // wraps are replaced (as a rotation does).
      await expectOk(await setup(), 201);
      srv.db
        .prepare(
          `UPDATE e2ee_key_wraps SET wrapped = ?, key_sequence = 1
           WHERE user_id = ? AND purpose = 'account-key'`
        )
        .run(toBase64Url(moved), 'user_fresh');
      afterFirst = wraps();
    };
    // This copy passed its checks before the other landed.
    await expectRefused(await setup(), 409, 'E2EE_ALREADY_SET_UP');
    expect(hook.beforeWrite).toBeUndefined();
    expect(afterFirst.length).toBeGreaterThan(0);
    expect(wraps()).toEqual(afterFirst);
    expect(afterFirst.filter((w) => w.purpose === 'account-key')).toEqual([
      expect.objectContaining({ wrapped: toBase64Url(moved) }),
      expect.objectContaining({ wrapped: toBase64Url(moved) })
    ]);
  });

  it('lets a later append seal the ML-DSA seed to a target migrated without it', async () => {
    const { srv, pq } = await switched();
    // As a floor accepted before migration 0075 left it: migrated, without
    // the seed.
    srv.db
      .prepare(
        `DELETE FROM e2ee_key_wraps
         WHERE user_id = ? AND purpose = 'identity-pq-key' AND target_id = 'rk_1'`
      )
      .run(USER);
    const seed = (wrapped = seal2Placeholder()) => ({
      purpose: 'identity-pq-key',
      targetId: 'rk_1',
      wrapped
    });
    const repair = async (
      deviceId: string,
      extra: { purpose: string; targetId: string; wrapped: string }[]
    ) => {
      const { entry, device } = await certifyingEntry(pq, deviceId);
      const { body, signed } = await pqAppendBody(pq, entry, {
        pqKeys: [mlDsaRecord(device.mlDsa), mlKemRecord(device.mlKem)]
      });
      const response = await srv.call('POST', '/api/e2ee/device-list', {
        user: USER,
        body: { ...body, wraps: [...(body.wraps as object[]), ...extra] }
      });
      if (response.status === 200) accepted(pq, entry, signed);
      return response;
    };
    // Only to an unlock target (a device is not one).
    expect(
      await expectRefused(
        await repair('dev_x', [{ ...seed(), targetId: 'dev_a' }]),
        400
      )
    ).toContain('identity-pq-key wrap');
    // Sealed by Seal 2 only.
    await expectRefused(
      await repair('dev_x', [seed(seal1Placeholder())]),
      409,
      'E2EE_PQ_SEAL_REQUIRED'
    );
    await expectOk(await repair('dev_x', [seed()]));
    // The recovery credential now opens every key it needs: the account
    // key, the identity and its ML-DSA seed.
    const served = await account(srv);
    expect(
      served.current?.wraps
        .filter((w) => w.targetId === 'rk_1')
        .map((w) => w.purpose)
        .sort()
    ).toEqual([
      'account-key',
      'identity-key',
      'identity-pq-key',
      'unlock-target-key'
    ]);
    // Once only: a target holding the seed takes no other.
    const other = fromBase64Url(seal2Placeholder());
    other[100] = 9;
    expect(
      await expectRefused(
        await repair('dev_y', [seed(toBase64Url(other))]),
        400
      )
    ).toContain("already holds the identity's ML-DSA seed");
    expect(
      served.current?.wraps.find((w) => w.purpose === 'identity-pq-key')
        ?.wrapped
    ).toBe(seal2Placeholder());
    expect(
      (await account(srv)).current?.wraps.find(
        (w) => w.purpose === 'identity-pq-key'
      )?.wrapped
    ).toBe(seal2Placeholder());
  });

  it('serves every transition a client marked two replacements back walks to the current identity', async () => {
    const { srv, pq } = await switched();
    const replace = (body: Record<string, unknown>) =>
      srv.call('POST', '/api/e2ee/identity', { user: USER, body });
    // Generation 1 → 2.
    const second = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    await expectOk(
      await replace(
        await replacementBody(
          pq,
          second,
          await hybridTransition(pq, second, 'identity')
        )
      )
    );
    // Generation 2 → 3, by generation 2's identity pair.
    const asAccount = {
      identityRaw: second.identityRaw,
      hybrid: second.hybrid,
      identityMlDsa: second.identityMlDsa
    } as unknown as PqAccount;
    const third = await pqGenesis(USER, {
      replaces: second.identityRaw,
      device: pq.devices.get('dev_a')
    });
    await expectOk(
      await replace({
        generation: 3,
        ...genesisBody(third),
        transition: await (async () => {
          const signed = await hybridTransition(asAccount, third, 'identity', {
            oldIdentityKeyHash: await publicKeyHash(second.identityRaw)
          });
          return {
            statement: toBase64Url(signed.statement),
            signature: toBase64Url(signed.signature)
          };
        })(),
        history: {
          generation: 2,
          keySequence: 0,
          wrapped: toBase64Url(Object.assign(new Uint8Array(41), { 0: 2 }))
        }
      })
    );
    const current = (await account(srv)).current!;
    expect(current.generation).toBe(3);
    const steps = current.replacements!;
    expect(steps.map((step) => step.generation)).toEqual([1, 2]);
    expect(steps[1]!.replacedBy).toEqual(current.transition);
    // `replaced` stays the newest step, without its transition.
    const { replacedBy: _, ...newest } = steps[1]!;
    expect(current.replaced).toEqual(newest);

    // A client still marked at generation 1 walks both transitions.
    const chainOf = (entries: { entry: string; signature: string }[]) =>
      entries.map((e) => ({
        entry: fromBase64Url(e.entry),
        signature: fromBase64Url(e.signature)
      }));
    const statementOf = (record: { statement: string; signature: string }) => ({
      statement: fromBase64Url(record.statement),
      signature: fromBase64Url(record.signature)
    });
    const markedAtOne = (
      await verifyPqDeviceList(pq.identityRaw, chainOf(steps[0]!.entries), {
        identityMlDsaPublicKey: pq.identityMlDsa.publicKey
      })
    ).marker!;
    const atTwo = await verifyPqDeviceList(
      fromBase64Url(steps[1]!.identityKey),
      chainOf(steps[1]!.entries),
      {
        marker: markedAtOne,
        identityMlDsaPublicKey: second.identityMlDsa.publicKey,
        replacement: {
          transition: statementOf(steps[0]!.replacedBy!),
          signer: {
            ecdsaPublicKey: pq.identityRaw,
            mlDsaPublicKey: pq.identityMlDsa.publicKey
          }
        }
      }
    );
    const atThree = await verifyPqDeviceList(
      fromBase64Url(current.identityKey),
      chainOf(current.entries),
      {
        marker: atTwo.marker!,
        identityMlDsaPublicKey: third.identityMlDsa.publicKey,
        replacement: {
          transition: statementOf(steps[1]!.replacedBy!),
          signer: {
            ecdsaPublicKey: second.identityRaw,
            mlDsaPublicKey: second.identityMlDsa.publicKey
          }
        }
      }
    );
    expect(atThree.marker).toBeTruthy();
    // Skipping the middle step does not verify.
    await expect(
      verifyPqDeviceList(
        fromBase64Url(current.identityKey),
        chainOf(current.entries),
        {
          marker: markedAtOne,
          identityMlDsaPublicKey: third.identityMlDsa.publicKey,
          replacement: {
            transition: statementOf(current.transition!),
            signer: {
              ecdsaPublicKey: second.identityRaw,
              mlDsaPublicKey: second.identityMlDsa.publicKey
            }
          }
        }
      )
    ).rejects.toThrow();
  });

  it('stores no classical request once a floor commits between its check and its insert', async () => {
    const { srv, hook } = hookedServer();
    const pq = await seedClassicalAccount(srv.db, USER);
    await announceAll(srv, pq);
    const floor = await nextPqEntry(pq, {
      floor: await floorFor(contactsChain())
    });
    hook.beforeWrite = async (sql) => {
      if (!sql.includes('INSERT INTO e2ee_device_approvals')) return;
      hook.beforeWrite = undefined;
      await expectOk(await appendPq(srv, pq, floor));
    };
    await expectRefused(
      await createApproval(srv, await classicalRequest()),
      400,
      'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    );
    expect(hook.beforeWrite).toBeUndefined();
    expect(approvalCount(srv)).toEqual({ n: 0 });
  });

  it('stores no post-quantum request for an account the switch is closed to', async () => {
    const srv = newServer([], undefined, { E2EE_PQ_SWITCH_ENABLED: 'false' });
    await seedClassicalAccount(srv.db, USER);
    await expectRefused(
      await createApproval(srv, hybridRequest(await pqDevice('dev_new'))),
      403,
      'E2EE_PQ_SWITCH_CLOSED'
    );
    expect(approvalCount(srv)).toEqual({ n: 0 });
    // A classical request is unaffected.
    await expectOk(await createApproval(srv, await classicalRequest()), 201);
    // An account that already switched keeps its hybrid requests.
    const { srv: switchedSrv } = await switched();
    switchedSrv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    await expectOk(
      await createApproval(
        switchedSrv,
        hybridRequest(await pqDevice('dev_new'))
      ),
      201
    );
  });
});

// --- Re-check of review round 1 -----------------------------------------------------

/** Runs `run` with `Date` frozen: every timestamp it takes is the same. */
async function atOneInstant<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/** `wraps` with every Seal 2 account-key record changed (another sealing). */
const resealed = (
  wraps: { purpose: string; targetId: string; wrapped: string }[]
) =>
  wraps.map((w) => {
    if (w.purpose !== 'account-key') return w;
    const bytes = fromBase64Url(w.wrapped);
    bytes[100] = 11;
    return { ...w, wrapped: toBase64Url(bytes) };
  });

const storedWraps = (srv: Server, userId: string) =>
  srv.db
    .prepare(
      `SELECT generation, purpose, target_id, key_sequence, wrapped
       FROM e2ee_key_wraps WHERE user_id = ?
       ORDER BY generation, purpose, target_id`
    )
    .all(userId);

describe('re-check of review round 1', () => {
  it('keeps the first of two same-millisecond setups, and refuses the other', async () => {
    const { srv, hook } = hookedServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const genesis = await pqGenesis('user_fresh');
    const first = genesisBody(genesis);
    // The same signed genesis, its keys sealed again.
    const second = genesisBody(genesis, { wraps: resealed(genesis.wraps) });
    const setup = (body: Record<string, unknown>) =>
      srv.call('POST', '/api/e2ee/setup', { user: 'user_fresh', body });
    let afterFirst: unknown[] = [];
    await atOneInstant(async () => {
      hook.beforeWrite = async (sql) => {
        if (!sql.includes('INSERT INTO e2ee_identities')) return;
        hook.beforeWrite = undefined;
        await expectOk(await setup(first), 201);
        afterFirst = storedWraps(srv, 'user_fresh');
      };
      // Checked before the first landed; written in the same millisecond.
      await expectRefused(await setup(second), 409, 'E2EE_ALREADY_SET_UP');
    });
    expect(hook.beforeWrite).toBeUndefined();
    expect(afterFirst).toHaveLength(genesis.wraps.length);
    expect(storedWraps(srv, 'user_fresh')).toEqual(afterFirst);
    expect(
      (afterFirst as { purpose: string; wrapped: string }[])
        .filter((w) => w.purpose === 'account-key')
        .every((w) => w.wrapped === seal2Placeholder())
    ).toBe(true);
  });

  it('keeps the first of two same-millisecond replacements, and answers the other 409', async () => {
    const { srv, hook } = hookedServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run(USER, '2026-12-01T00:00:00.000Z');
    const { pq } = await switched(['dev_a'], { srv });
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    const transition = await hybridTransition(pq, genesis, 'identity');
    const first = await replacementBody(pq, genesis, transition);
    const second = await replacementBody(pq, genesis, transition, {
      wraps: resealed(genesis.wraps)
    });
    const replace = (body: Record<string, unknown>) =>
      srv.call('POST', '/api/e2ee/identity', { user: USER, body });
    let afterFirst: unknown[] = [];
    await atOneInstant(async () => {
      hook.beforeWrite = async (sql) => {
        if (!sql.includes('INSERT INTO e2ee_identities')) return;
        hook.beforeWrite = undefined;
        await expectOk(await replace(first));
        afterFirst = storedWraps(srv, USER);
      };
      await expectRefused(
        await replace(second),
        409,
        'E2EE_GENERATION_CONFLICT'
      );
    });
    expect(hook.beforeWrite).toBeUndefined();
    expect(afterFirst.length).toBeGreaterThan(0);
    expect(storedWraps(srv, USER)).toEqual(afterFirst);
    expect((await account(srv)).current?.generation).toBe(2);
  });

  it('serves a replaced identity only the key records its check needs', async () => {
    const { srv, pq } = await switched(['dev_a', 'dev_b']);
    // Records of many devices since removed, kept by the generation.
    const spare = mlDsaRecord(pq.devices.get('dev_b')!.mlDsa);
    const insert = srv.db.prepare(
      `INSERT INTO e2ee_pq_public_keys
         (user_id, generation, key_hash, algorithm, record, created_at)
       VALUES (?, 1, ?, 'ML-DSA-65', ?, '2026-12-01T00:00:00.000Z')`
    );
    for (let i = 0; i < 200; i++) {
      insert.run(USER, i.toString(16).padStart(64, '0'), spare);
    }
    const signer = pq.devices.get('dev_a')!;
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: signer
    });
    await expectOk(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, {
            pair: hybridOf(signer),
            ecdsaRaw: signer.signingRaw,
            mlDsa: signer.mlDsa.publicKey
          })
        )
      })
    );
    const current = (await account(srv)).current!;
    const hex = async (key: Uint8Array) =>
      Buffer.from(await pqPublicKeyHash('ML-DSA-65', key)).toString('hex');
    // The identity's ML-DSA key and the signing device's: at most two
    // records per replaced generation, whatever the generation stored.
    const expected = [
      await hex(pq.identityMlDsa.publicKey),
      await hex(signer.mlDsa.publicKey)
    ].sort();
    expect(current.replaced?.pqKeys.map((k) => k.keyHash).sort()).toEqual(
      expected
    );
    for (const step of current.replacements ?? []) {
      expect(step.pqKeys.length).toBeLessThanOrEqual(2);
    }
  });

  it('serves no replacement step whose key records were pruned after the batch', async () => {
    const { srv, hook } = hookedServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run(USER, '2026-12-01T00:00:00.000Z');
    const { pq } = await switched(['dev_a'], { srv });
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    await expectOk(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, 'identity')
        )
      })
    );
    expect((await account(srv)).current?.replaced?.pqKeys).toHaveLength(1);
    // Another replacement prunes generation 1 between the batch that read
    // its chain and the read of its key records.
    hook.beforeRead = (sql) => {
      if (!sql.includes('SELECT generation, key_hash, record')) return;
      hook.beforeRead = undefined;
      srv.db
        .prepare(
          'DELETE FROM e2ee_pq_public_keys WHERE user_id = ? AND generation = 1'
        )
        .run(USER);
    };
    const current = (await account(srv)).current!;
    expect(hook.beforeRead).toBeUndefined();
    expect(current.generation).toBe(2);
    // Not a step with an empty key list: no step at all.
    expect(current.replaced).toBeUndefined();
    expect(current.replacements).toBeUndefined();
  });

  it('answers a committed replacement even if reading the replaced chains fails', async () => {
    const { srv, hook } = hookedServer();
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run(USER, '2026-12-01T00:00:00.000Z');
    const { pq } = await switched(['dev_a'], { srv });
    const genesis = await pqGenesis(USER, {
      replaces: pq.identityRaw,
      device: pq.devices.get('dev_a')
    });
    hook.beforeWrite = (sql) => {
      if (!sql.includes('SELECT r.generation FROM')) return Promise.resolve();
      hook.beforeWrite = undefined;
      return Promise.reject(
        new Error(
          'D1 query result exceeded the maximum response size limit of 50 MB'
        )
      );
    };
    const served = (await expectOk(
      await srv.call('POST', '/api/e2ee/identity', {
        user: USER,
        body: await replacementBody(
          pq,
          genesis,
          await hybridTransition(pq, genesis, 'identity')
        )
      })
    )) as E2eeAccountResponse;
    expect(hook.beforeWrite).toBeUndefined();
    expect(served.current?.generation).toBe(2);
    expect(served.current?.replaced).toBeUndefined();
    // A later read serves them.
    expect((await account(srv)).current?.replaced?.generation).toBe(1);
  });
});

// --- Re-check of round 2 -----------------------------------------------------------

describe('re-check of round 2', () => {
  /**
   * Two copies of one setup that sample the same time: the loser passed its
   * checks before the winner landed, and `between` runs after the winner
   * commits and before the loser's batch reaches D1.
   */
  async function losingSetup(
    between: (srv: Server, genesis: Genesis) => Promise<void>
  ) {
    const { srv, hook } = hookedServer();
    // Keep SQLite's session clock at the instant pinned by atOneInstant.
    srv.db.function('unixepoch', () => Math.floor(Date.now() / 1000));
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    const genesis = await pqGenesis('user_fresh');
    const setup = () =>
      srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: genesisBody(genesis)
      });
    await atOneInstant(async () => {
      hook.beforeWrite = async (sql) => {
        if (!sql.includes('INSERT INTO e2ee_identities')) return;
        hook.beforeWrite = undefined;
        await expectOk(await setup(), 201);
        await between(srv, genesis);
      };
      await expectRefused(await setup(), 409, 'E2EE_ALREADY_SET_UP');
    });
    expect(hook.beforeWrite).toBeUndefined();
    return srv;
  }

  it('lets a losing setup copy expire no approval made after the winner', async () => {
    let approvalId = '';
    let before: unknown;
    const srv = await losingSetup(async (srv) => {
      const created = (await expectOk(
        await srv.call('POST', '/api/e2ee/approvals', {
          user: 'user_fresh',
          body: hybridRequest(await pqDevice('dev_new'))
        }),
        201
      )) as E2eeApprovalRecord;
      approvalId = created.id;
      before = srv.db
        .prepare('SELECT * FROM e2ee_device_approvals WHERE id = ?')
        .get(approvalId);
    });
    expect(
      srv.db
        .prepare('SELECT * FROM e2ee_device_approvals WHERE id = ?')
        .get(approvalId)
    ).toEqual(before);
    await atOneInstant(async () => {
      await expectOk(
        await srv.call('GET', `/api/e2ee/approvals/${approvalId}`, {
          user: 'user_fresh'
        })
      );
    });
  });

  it('lets a losing setup copy restore no wrap a replacement removed', async () => {
    const generationOneWraps = (srv: Server) =>
      srv.db
        .prepare(
          `SELECT COUNT(*) AS n FROM e2ee_key_wraps
           WHERE user_id = 'user_fresh' AND generation = 1`
        )
        .get();
    let afterReplacement: unknown;
    const srv = await losingSetup(async (srv, genesis) => {
      // The winner's identity is replaced while generation 1 still has
      // only its genesis.
      const next = await pqGenesis('user_fresh', {
        replaces: genesis.identityRaw,
        device: genesis.device
      });
      const asAccount = {
        identityRaw: genesis.identityRaw,
        hybrid: genesis.hybrid,
        identityMlDsa: genesis.identityMlDsa
      } as unknown as PqAccount;
      const signed = await hybridTransition(asAccount, next, 'identity', {
        userId: 'user_fresh'
      });
      await expectOk(
        await srv.call('POST', '/api/e2ee/identity', {
          user: 'user_fresh',
          body: {
            generation: 2,
            ...genesisBody(next),
            transition: {
              statement: toBase64Url(signed.statement),
              signature: toBase64Url(signed.signature)
            },
            history: {
              generation: 1,
              keySequence: 0,
              wrapped: toBase64Url(Object.assign(new Uint8Array(41), { 0: 2 }))
            }
          }
        })
      );
      afterReplacement = storedWraps(srv, 'user_fresh');
      expect(generationOneWraps(srv)).toEqual({ n: 0 });
    });
    expect(generationOneWraps(srv)).toEqual({ n: 0 });
    expect(storedWraps(srv, 'user_fresh')).toEqual(afterReplacement);
  });

  it('leaves no identity carrying its pending mark', async () => {
    const { srv } = await switched();
    const rows = srv.db
      .prepare('SELECT created_at FROM e2ee_identities WHERE user_id = ?')
      .all(USER) as { created_at: string }[];
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)')
      .run('user_fresh', '2026-12-01T00:00:00.000Z');
    await expectOk(
      await srv.call('POST', '/api/e2ee/setup', {
        user: 'user_fresh',
        body: genesisBody(await pqGenesis('user_fresh'))
      }),
      201
    );
    const created = (
      srv.db
        .prepare(
          "SELECT created_at FROM e2ee_identities WHERE user_id = 'user_fresh'"
        )
        .get() as { created_at: string }
    ).created_at;
    expect(created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(rows.every((row) => !row.created_at.startsWith('pending:'))).toBe(
      true
    );
  });
});
