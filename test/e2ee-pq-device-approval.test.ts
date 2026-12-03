import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  accountKeyCommitment,
  deviceKeysHash,
  deviceListEntryHash,
  exportPublicKey,
  fromBase64Url,
  generateRecoveryKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  publicKeyHash,
  signDeviceApprovalGrant,
  signDeviceListEntry,
  toBase64Url,
  type DeviceListEntry,
  type ListedDevice,
  type SignedDeviceListEntry
} from '@openzcad/crypto';
import {
  deviceKeysHashV2,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  openSealedKeyV2,
  pqPublicKeyHash,
  signHybridDeviceApprovalGrant,
  signPqDeviceListEntry,
  verifyPqDeviceList,
  type HybridSigningKey,
  type MlDsa65KeyPair,
  type MlKem768KeyPair,
  type PqDeviceListEntry,
  type PqListedDevice,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import {
  EncryptionFlowError,
  advanceApprovalAsNewDevice,
  approvalMatchesScanCode,
  approveDevice,
  approverComparisonCode,
  beginCompareApproval,
  parseScanCode,
  requestApproval,
  setUpEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from '../apps/web/src/lib/e2ee/accountKeys';
import { createE2eeApi } from '../apps/web/src/lib/e2ee/e2eeApi';
import { memoryDeviceStore } from '../apps/web/src/lib/e2ee/deviceStore';
import { memoryPqKeyStore } from '../apps/web/src/lib/e2ee/pqKeyStore';
import {
  localStoragePqFloorMarkers,
  PqDowngradeError,
  setPqFloorMarkersForTesting,
  type StoredPqFloorMarker
} from '../apps/web/src/lib/e2ee/pqFloorMarker';
import type { E2eeApprovalRecord } from '@openzcad/shared';
import { newServer, type Server } from './support/e2ee-documents';
import {
  approvalBindingKeys,
  approvalKeysHash,
  approvalRecordPqKeys,
  exchangeOf,
  hybridCertification,
  requireGrantForExchange,
  requireHybridApprover,
  signHybridApprovalGrant,
  signHybridCertification,
  verifyHybridApprovalGrant,
  type HybridApprovalRequest
} from '../apps/web/src/lib/e2ee/pqDeviceApproval';

const USER = 'user_alice';
const T0 = 1_760_000_000_000;

interface TestDevice {
  readonly id: string;
  readonly signing: CryptoKeyPair;
  readonly unlock: CryptoKeyPair;
  readonly signingKey: Uint8Array;
  readonly unlockKey: Uint8Array;
  readonly mlDsa: MlDsa65KeyPair;
  readonly mlKem: MlKem768KeyPair;
  readonly listed: ListedDevice;
  readonly signer: HybridSigningKey;
}

async function testDevice(id: string): Promise<TestDevice> {
  const signing = await generateSigningKeyPair(false);
  const unlock = await generateEncryptionKeyPair(false);
  const signingKey = await exportPublicKey(signing.publicKey);
  const unlockKey = await exportPublicKey(unlock.publicKey);
  const mlDsa = await generateMlDsa65KeyPair();
  const mlKem = await generateMlKem768KeyPair();
  return {
    id,
    signing,
    unlock,
    signingKey,
    unlockKey,
    mlDsa,
    mlKem,
    listed: { deviceId: id, label: id, signingKey, unlockKey, addedAt: T0 },
    signer: { ecdsaPrivateKey: signing.privateKey, mlDsaSeed: mlDsa.seed }
  };
}

async function withPq(d: TestDevice): Promise<PqListedDevice> {
  return {
    ...d.listed,
    pq: {
      mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', d.mlDsa.publicKey),
      mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', d.mlKem.publicKey)
    }
  };
}

const requestOf = (d: TestDevice): HybridApprovalRequest => ({
  deviceId: d.id,
  label: d.id,
  keys: {
    signingKey: d.signingKey,
    unlockKey: d.unlockKey,
    pq: { mlKemPublicKey: d.mlKem.publicKey, mlDsaPublicKey: d.mlDsa.publicKey }
  }
});

const approverOf = (d: TestDevice) => ({
  signingPublicKey: d.signingKey,
  mlDsaPublicKey: d.mlDsa.publicKey,
  signer: d.signer
});

const noContacts = { head: null, confirmed: false } as const;

/**
 * A switched account: a classical first entry (laptop, an offline tablet,
 * the recovery target), then the floor (laptop announced, tablet pending,
 * the recovery key migrated) rotating to K₂.
 */
async function switchedAccount() {
  const identity = await generateSigningKeyPair(false);
  const identityRaw = await exportPublicKey(identity.publicKey);
  const identityMlDsa = await generateMlDsa65KeyPair();
  const identitySigner: HybridSigningKey = {
    ecdsaPrivateKey: identity.privateKey,
    mlDsaSeed: identityMlDsa.seed
  };
  const laptop = await testDevice('dev_laptop');
  const tablet = await testDevice('dev_tablet');
  const recoveryKem = await generateMlKem768KeyPair();
  const recovery = {
    kind: 'recovery-key' as const,
    targetId: 'recovery',
    publicKey: await exportPublicKey(
      (await generateEncryptionKeyPair()).publicKey
    ),
    addedAt: T0
  };
  const k1 = generateSymmetricKey();
  const k2 = generateSymmetricKey();
  const first: DeviceListEntry = {
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: T0,
    previousIdentityKeyHash: null,
    encryptionKey: await exportPublicKey(
      (await generateEncryptionKeyPair()).publicKey
    ),
    accountKeyCommitment: await accountKeyCommitment(k1),
    devices: [laptop.listed, tablet.listed],
    unlockTargets: [recovery],
    revoked: []
  };
  const signedFirst = await signDeviceListEntry(identity.privateKey, first);
  const floor: PqDeviceListEntry = {
    ...first,
    sequence: 1,
    previousEntryHash: await deviceListEntryHash(signedFirst.entry),
    issuedAt: T0 + 1,
    encryptionKey: await exportPublicKey(
      (await generateEncryptionKeyPair()).publicKey
    ),
    accountKeyCommitment: await accountKeyCommitment(k2),
    identityMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      identityMlDsa.publicKey
    ),
    devices: [await withPq(laptop), { ...tablet.listed, pq: null }],
    unlockTargets: [
      {
        ...recovery,
        mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', recoveryKem.publicKey)
      }
    ],
    floor: { contactsHead: null, historicalWraps: [] }
  };
  const chain: SignedDeviceListEntry[] = [
    signedFirst,
    await signPqDeviceListEntry(identitySigner, floor)
  ];
  const verify = (signed: readonly SignedDeviceListEntry[] = chain) =>
    verifyPqDeviceList(identityRaw, signed, {
      identityMlDsaPublicKey: identityMlDsa.publicKey
    });
  return {
    identity,
    identityRaw,
    identityMlDsa,
    identitySigner,
    laptop,
    tablet,
    k2,
    chain,
    verify
  };
}

type Account = Awaited<ReturnType<typeof switchedAccount>>;
let account: Account;
let list: VerifiedPqDeviceList;
let phone: TestDevice;

beforeAll(async () => {
  account = await switchedAccount();
  list = await account.verify();
  phone = await testDevice('dev_phone');
}, 60_000);

async function flowError(
  promise: Promise<unknown>,
  code: EncryptionFlowError['code']
): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof EncryptionFlowError && error.code === code
  );
}

/** Certifies `device` by approval from the laptop and returns the grant. */
async function approvedBy(device: TestDevice) {
  const request = requestOf(device);
  const certification = await hybridCertification(list, request, T0 + 10);
  if (certification.kind !== 'append') throw new Error('Expected an append');
  const { signed, wrapped } = await signHybridCertification(
    USER,
    request,
    certification.entry,
    account.identitySigner,
    account.k2
  );
  const after = await account.verify([...account.chain, signed]);
  const grant = await signHybridApprovalGrant(
    USER,
    after,
    request,
    approverOf(account.laptop),
    noContacts,
    T0 + 11
  );
  return { request, certification, signed, wrapped, after, grant };
}

const fetchKey = async (_: 'ML-DSA-65', hash: Uint8Array) => {
  for (const d of [account.laptop, account.tablet, phone]) {
    const key = d.mlDsa.publicKey;
    if ((await pqPublicKeyHash('ML-DSA-65', key)).join() === [...hash].join())
      return key;
  }
  throw new Error('No such key');
};

describe('the version 3 approval exchange', () => {
  it('binds all four keys through pk_new version 2 only when the request is hybrid', async () => {
    const request = requestOf(phone);
    const classical = { ...request.keys, pq: null };
    expect(exchangeOf(request.keys)).toBe('hybrid');
    expect(exchangeOf(classical)).toBe('classical');
    const v2 = await deviceKeysHashV2({
      signingKey: phone.signingKey,
      unlockKey: phone.unlockKey,
      mlDsaPublicKey: phone.mlDsa.publicKey,
      mlKemPublicKey: phone.mlKem.publicKey
    });
    expect(await approvalKeysHash(request.keys)).toEqual(v2);
    expect(await approvalBindingKeys(request.keys)).toEqual({ keysHash: v2 });
    expect(await approvalKeysHash(classical)).toEqual(
      await deviceKeysHash(phone.signingKey, phone.unlockKey)
    );
    expect(await approvalBindingKeys(classical)).toEqual([
      phone.signingKey,
      phone.unlockKey
    ]);
    // A substituted ML-KEM key changes what the user compares.
    const swapped = {
      ...request.keys,
      pq: { ...request.keys.pq, mlKemPublicKey: account.laptop.mlKem.publicKey }
    };
    expect(await approvalKeysHash(swapped)).not.toEqual(v2);
  });

  it('reads both PQ keys from a record, or neither, and refuses half a request', () => {
    expect(approvalRecordPqKeys({})).toBeNull();
    expect(approvalRecordPqKeys({ mlKemKey: null, mlDsaKey: null })).toBeNull();
    expect(() =>
      approvalRecordPqKeys({ mlKemKey: 'AAAA', mlDsaKey: null })
    ).toThrow(EncryptionFlowError);
    expect(() =>
      approvalRecordPqKeys({ mlKemKey: 'AAAA', mlDsaKey: 'AAAA' })
    ).toThrow(EncryptionFlowError);
  });

  it('matches the grant version to the exchange in both directions', async () => {
    const { grant } = await approvedBy(phone);
    expect(() =>
      requireGrantForExchange('hybrid', grant.statement)
    ).not.toThrow();
    expect(() => requireGrantForExchange('classical', grant.statement)).toThrow(
      EncryptionFlowError
    );
    const classical = await signDeviceApprovalGrant(
      account.laptop.signing.privateKey,
      {
        userId: USER,
        deviceKeysHash: await deviceKeysHash(phone.signingKey, phone.unlockKey),
        deviceId: phone.id,
        identityKeyHash: list.identityKeyHash,
        headSequence: list.head.sequence,
        headHash: list.headHash,
        certified: true,
        approverKeyHash: await publicKeyHash(account.laptop.signingKey),
        issuedAt: T0,
        contacts: noContacts
      }
    );
    expect(() =>
      requireGrantForExchange('classical', classical.statement)
    ).not.toThrow();
    expect(() =>
      requireGrantForExchange('hybrid', classical.statement)
    ).toThrow(/without post-quantum protection/);
  });
});

describe('approving after the floor', () => {
  it('refuses before the floor, a classical request, a pending approver and other approver keys', async () => {
    const unswitched = await account.verify(account.chain.slice(0, 1));
    await flowError(
      requireHybridApprover(
        unswitched,
        approverOf(account.laptop),
        requestOf(phone)
      ),
      'invalid-request'
    );
    await flowError(
      requireHybridApprover(list, approverOf(account.laptop), {
        keys: { ...requestOf(phone).keys, pq: null }
      }),
      'invalid-request'
    );
    await flowError(
      requireHybridApprover(list, approverOf(account.tablet), requestOf(phone)),
      'not-certified'
    );
    await flowError(
      requireHybridApprover(
        list,
        {
          ...approverOf(account.laptop),
          mlDsaPublicKey: phone.mlDsa.publicKey
        },
        requestOf(phone)
      ),
      'key-mismatch'
    );
    await expect(
      requireHybridApprover(list, approverOf(account.laptop), requestOf(phone))
    ).resolves.toBeUndefined();
  });

  it('certifies a new device hybrid and delivers K₂ by Seal 2 only', async () => {
    const { certification, signed, wrapped, after } = await approvedBy(phone);
    if (certification.kind !== 'append') throw new Error('append');
    expect(certification.records).toHaveLength(2);
    expect(after.head.sequence).toBe(2);
    expect(after.floor?.sequence).toBe(1);
    const listed = after.devices.find((d) => d.deviceId === phone.id);
    expect(listed?.pq?.mlKemKeyHash).toEqual(
      await pqPublicKeyHash('ML-KEM-768', phone.mlKem.publicKey)
    );
    // A version 4 entry, never classical after the floor.
    expect(signed.signature.byteLength).toBeGreaterThan(64);
    expect(wrapped[0]).toBe(2);
    const opened = await openSealedKeyV2(
      {
        ecdhPrivateKey: phone.unlock.privateKey,
        ecdhPublicKey: phone.unlockKey,
        mlKemSeed: phone.mlKem.seed,
        mlKemPublicKey: phone.mlKem.publicKey
      },
      wrapped,
      {
        purpose: 'account-key',
        userId: USER,
        method: 'device',
        unlockId: phone.id
      }
    );
    expect(opened).toEqual(account.k2);
  });

  it('upgrades a returning pending device in place, not as a second device', async () => {
    const certification = await hybridCertification(
      list,
      requestOf(account.tablet),
      T0 + 20
    );
    if (certification.kind !== 'append') throw new Error('append');
    const rows = certification.entry.devices.filter(
      (d) => d.deviceId === account.tablet.id
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.pq).not.toBeNull();
    const { signed } = await signHybridCertification(
      USER,
      requestOf(account.tablet),
      certification.entry,
      account.identitySigner,
      account.k2
    );
    const after = await account.verify([...account.chain, signed]);
    expect(
      after.devices.find((d) => d.deviceId === account.tablet.id)?.pq
    ).not.toBeNull();
  });

  it('appends nothing for a device certified with the same keys, and refuses other keys', async () => {
    await expect(
      hybridCertification(list, requestOf(account.laptop), T0)
    ).resolves.toEqual({ kind: 'certified' });
    await flowError(
      hybridCertification(
        list,
        {
          ...requestOf(account.laptop),
          keys: {
            ...requestOf(account.laptop).keys,
            pq: requestOf(phone).keys.pq
          }
        },
        T0
      ),
      'key-mismatch'
    );
    await flowError(
      hybridCertification(
        list,
        {
          ...requestOf(phone),
          deviceId: account.laptop.id
        },
        T0
      ),
      'key-mismatch'
    );
  });

  it('signs a grant only for a device the list certifies with PQ keys', async () => {
    await flowError(
      signHybridApprovalGrant(
        USER,
        list,
        requestOf(phone),
        approverOf(account.laptop),
        noContacts,
        T0
      ),
      'grant-invalid'
    );
  });
});

describe('finishing on the new device', () => {
  it('accepts the approving device’s hybrid grant and starts with its floor', async () => {
    const { after, grant } = await approvedBy(phone);
    const result = await verifyHybridApprovalGrant({
      userId: USER,
      signed: grant,
      list: after,
      device: { deviceId: phone.id, keys: requestOf(phone).keys },
      approverKey: account.laptop.signingKey,
      publicKey: fetchKey,
      marker: null
    });
    expect(result.grant.certified).toBe(true);
    expect(result.marker.floorSequence).toBe(1);
    expect(result.marker.floorEntryHash).toEqual(after.floor!.entryHash);
    expect(result.marker.identityMlDsaKeyHash).toEqual(
      after.identityMlDsaKeyHash
    );
    // The scan form takes the approver from the list.
    await expect(
      verifyHybridApprovalGrant({
        userId: USER,
        signed: grant,
        list: after,
        device: { deviceId: phone.id, keys: requestOf(phone).keys },
        approverKey: null,
        publicKey: fetchKey,
        marker: after.marker
      })
    ).resolves.toBeTruthy();
  });

  it('never accepts a grant signed by the identity alone, a classical grant, another device’s keys or another approver', async () => {
    const { after, grant, request } = await approvedBy(phone);
    const base = {
      userId: USER,
      list: after,
      device: { deviceId: phone.id, keys: request.keys },
      approverKey: account.laptop.signingKey,
      publicKey: fetchKey,
      marker: null
    };
    // The identity pair signs a version 3 grant naming itself as approver.
    const byIdentity = await signHybridDeviceApprovalGrant(
      account.identitySigner,
      {
        userId: USER,
        deviceKeysHash: await approvalKeysHash(request.keys),
        deviceId: phone.id,
        identityKeyHash: after.identityKeyHash,
        headSequence: after.head.sequence,
        headHash: after.headHash,
        certified: true,
        approverKeyHash: await publicKeyHash(account.identityRaw),
        issuedAt: T0,
        contacts: noContacts,
        floor: {
          sequence: after.floor!.sequence,
          entryHash: after.floor!.entryHash,
          identityMlDsaKeyHash: after.identityMlDsaKeyHash!
        },
        approverMlDsaKeyHash: after.identityMlDsaKeyHash!
      }
    );
    await flowError(
      verifyHybridApprovalGrant({
        ...base,
        signed: byIdentity,
        approverKey: null
      }),
      'grant-invalid'
    );
    // A classical grant by the very same approver.
    const classical = await signDeviceApprovalGrant(
      account.laptop.signing.privateKey,
      {
        userId: USER,
        deviceKeysHash: await deviceKeysHash(phone.signingKey, phone.unlockKey),
        deviceId: phone.id,
        identityKeyHash: after.identityKeyHash,
        headSequence: after.head.sequence,
        headHash: after.headHash,
        certified: true,
        approverKeyHash: await publicKeyHash(account.laptop.signingKey),
        issuedAt: T0,
        contacts: noContacts
      }
    );
    await flowError(
      verifyHybridApprovalGrant({ ...base, signed: classical }),
      'grant-invalid'
    );
    // The new device's ML-KEM key swapped after the exchange.
    await flowError(
      verifyHybridApprovalGrant({
        ...base,
        signed: grant,
        device: {
          deviceId: phone.id,
          keys: {
            ...request.keys,
            pq: {
              ...request.keys.pq,
              mlKemPublicKey: account.laptop.mlKem.publicKey
            }
          }
        }
      }),
      'grant-invalid'
    );
    // The compare form authenticated another approver.
    await flowError(
      verifyHybridApprovalGrant({
        ...base,
        signed: grant,
        approverKey: account.tablet.signingKey
      }),
      'grant-invalid'
    );
    // A tampered signature.
    const broken = {
      statement: grant.statement,
      signature: grant.signature.slice()
    };
    broken.signature[100] = broken.signature[100]! ^ 1;
    await flowError(
      verifyHybridApprovalGrant({ ...base, signed: broken }),
      'grant-invalid'
    );
  });

  it('refuses a grant whose floor is not the one this device saw', async () => {
    const { after, grant } = await approvedBy(phone);
    await flowError(
      verifyHybridApprovalGrant({
        userId: USER,
        signed: grant,
        list: after,
        device: { deviceId: phone.id, keys: requestOf(phone).keys },
        approverKey: account.laptop.signingKey,
        publicKey: fetchKey,
        marker: {
          ...after.marker!,
          floorEntryHash: new Uint8Array(32).fill(1)
        }
      }),
      'grant-invalid'
    );
  });
});

// --- Through the approval flow, against the Worker --------------------------

/**
 * A relay standing in for the Worker's version 3 approval storage (wave 3):
 * it keeps the PQ keys a request sent and adds them to every record of that
 * request, optionally showing the approver something else.
 */
function relaying(
  srv: Server,
  user: string,
  options: {
    relay: boolean;
    approverView?: (keys: PqFields) => PqFields;
    grant?: (statement: Uint8Array) => Uint8Array;
    /** Refuse a classical request as a Worker past the floor does. */
    hybridOnly?: boolean;
  },
  relayed: Map<string, PqFields>,
  role: 'requester' | 'approver'
) {
  return async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : undefined;
    if (
      options.hybridOnly &&
      method === 'POST' &&
      path === '/api/e2ee/approvals' &&
      !(body as Partial<PqFields> | undefined)?.mlKemKey
    )
      return new Response(
        JSON.stringify({
          error: 'This account uses post-quantum keys.',
          code: 'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    const response = await srv.call(method, path, {
      user,
      ...(body === undefined ? {} : { body })
    });
    if (!path.startsWith('/api/e2ee/approvals') || !response.ok)
      return response;
    const json = (await response.json()) as Record<string, unknown>;
    const sent = body as Partial<PqFields> | undefined;
    if (
      options.relay &&
      method === 'POST' &&
      path === '/api/e2ee/approvals' &&
      sent?.mlKemKey &&
      sent.mlDsaKey
    )
      relayed.set(json.id as string, {
        mlKemKey: sent.mlKemKey,
        mlDsaKey: sent.mlDsaKey
      });
    const decorate = (record: Record<string, unknown>) => {
      const keys = relayed.get(record.id as string);
      const shown =
        keys && role === 'approver' && options.approverView
          ? options.approverView(keys)
          : keys;
      const grant = record.grant as { statement: string } | null | undefined;
      // `relay: false` is an older Worker that drops the fields, whatever
      // the Worker under test does with them.
      const { mlKemKey: _mlKemKey, mlDsaKey: _mlDsaKey, ...base } = record;
      return {
        ...(options.relay ? record : base),
        ...(shown ?? {}),
        ...(grant && options.grant && role === 'requester'
          ? {
              grant: {
                ...grant,
                statement: toBase64Url(
                  options.grant(fromBase64Url(grant.statement))
                )
              }
            }
          : {})
      };
    };
    const out = Array.isArray(json.approvals)
      ? {
          ...json,
          approvals: (json.approvals as Record<string, unknown>[]).map(decorate)
        }
      : 'id' in json
        ? decorate(json)
        : json;
    return new Response(JSON.stringify(out), {
      status: response.status,
      headers: response.headers
    });
  };
}

interface PqFields {
  mlKemKey: string;
  mlDsaKey: string;
}

async function flowFixture(
  options: {
    relay?: boolean;
    approverView?: (keys: PqFields) => PqFields;
    grant?: (statement: Uint8Array) => Uint8Array;
    hybridOnly?: boolean;
    /** E2EE_PQ_SWITCH_ENABLED for the account (default on). */
    pqSwitchOpen?: boolean;
  } = {}
) {
  // The switch's rollout gate (6A) is open: a version 3 request stores and
  // relays the device's PQ keys, which prepares the switch.
  // The flag opens the switch only to accounts the canary list names
  // (#2626); '*' is all.
  const srv = newServer([], undefined, {
    E2EE_PQ_SWITCH_ENABLED: options.pqSwitchOpen === false ? 'false' : 'true',
    E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
  });
  srv.db
    .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
    .run(USER, 'alice@example.com', '2026-10-24T00:00:00.000Z');
  const relayed = new Map<string, PqFields>();
  const settings = { relay: options.relay ?? true, ...options };
  const context = (role: 'requester' | 'approver'): E2eeContext => ({
    userId: USER,
    api: createE2eeApi(relaying(srv, USER, settings, relayed, role)),
    store: memoryDeviceStore(),
    pqKeys: memoryPqKeyStore(),
    now: () => T0
  });
  const recovery = await generateRecoveryKey();
  const laptop = context('approver');
  const account = ready(
    await setUpEncryption(laptop, {
      recoverySecret: recovery.secret,
      label: 'Laptop'
    })
  );
  const newDevice = context('requester');
  const pq = {
    mlKemPublicKey: phone.mlKem.publicKey,
    mlDsaPublicKey: phone.mlDsa.publicKey
  };
  return { srv, recovery, laptop, account, newDevice, pq };
}

function ready(state: EncryptionState): AccountView {
  if (state.kind !== 'ready') throw new Error(`Not ready: ${state.kind}`);
  return state.account;
}

async function onlyApproval(ctx: E2eeContext): Promise<E2eeApprovalRecord> {
  const { approvals } = await ctx.api.listApprovals();
  expect(approvals).toHaveLength(1);
  return approvals[0]!;
}

const headOf = (srv: Server) =>
  (
    srv.db
      .prepare(
        'SELECT MAX(sequence) AS n FROM e2ee_device_list_entries WHERE user_id = ?'
      )
      .get(USER) as { n: number }
  ).n;

describe('device approval with post-quantum keys', () => {
  it('withdraws a version 3 request an older Worker drops the keys of', async () => {
    const { newDevice, laptop, pq } = await flowFixture({ relay: false });
    await flowError(
      requestApproval(newDevice, null, 'Phone', pq),
      'invalid-request'
    );
    const { approvals } = await laptop.api.listApprovals();
    // A cancelled request is deleted.
    expect(approvals).toEqual([]);
    expect(
      (await newDevice.store.loadDevice(USER))?.approval ?? null
    ).toBeNull();
  });

  it('shows pk_new version 2 as the scan code, which the classical keys alone do not match', async () => {
    const { newDevice, laptop, pq } = await flowFixture();
    const step = await requestApproval(newDevice, null, 'Phone', pq);
    if (step.step !== 'waiting') throw new Error('waiting');
    expect(step.scanCode.startsWith('OZD2:')).toBe(true);
    const stored = (await newDevice.store.loadDevice(USER))!;
    expect(parseScanCode(step.scanCode)).toEqual(
      await deviceKeysHashV2({
        signingKey: stored.signingPublicKey,
        unlockKey: stored.unlockPublicKey,
        mlKemPublicKey: pq.mlKemPublicKey,
        mlDsaPublicKey: pq.mlDsaPublicKey
      })
    );
    const record = await onlyApproval(laptop);
    expect(record.mlKemKey).toBe(toBase64Url(pq.mlKemPublicKey));
    expect(await approvalMatchesScanCode(record, step.scanCode)).toBe(true);
    // The same keys without their PQ half: a different binding.
    expect(
      await approvalMatchesScanCode(
        { ...record, mlKemKey: null, mlDsaKey: null },
        step.scanCode
      )
    ).toBe(false);
    // Another ML-KEM key, as a server swapping it would show.
    expect(
      await approvalMatchesScanCode(
        { ...record, mlKemKey: toBase64Url(account.laptop.mlKem.publicKey) },
        step.scanCode
      )
    ).toBe(false);
  });

  it('binds the PQ keys into the six digits, so a swapped key fails the commitment', async () => {
    const honest = await flowFixture();
    await requestApproval(honest.newDevice, null, 'Phone', honest.pq);
    const record = await onlyApproval(honest.laptop);
    await beginCompareApproval(honest.laptop, honest.account, record.id);
    const shown = await advanceApprovalAsNewDevice(honest.newDevice);
    if (shown.step !== 'compare') throw new Error('compare');
    const revealed = await honest.laptop.api.getApproval(record.id);
    expect(
      await approverComparisonCode(honest.laptop, honest.account, revealed)
    ).toBe(shown.code);

    const swapped = await flowFixture({
      approverView: (keys) => ({
        ...keys,
        mlKemKey: toBase64Url(account.laptop.mlKem.publicKey)
      })
    });
    await requestApproval(swapped.newDevice, null, 'Phone', swapped.pq);
    const seen = await onlyApproval(swapped.laptop);
    await beginCompareApproval(swapped.laptop, swapped.account, seen.id);
    await advanceApprovalAsNewDevice(swapped.newDevice);
    await flowError(
      approverComparisonCode(
        swapped.laptop,
        swapped.account,
        await swapped.laptop.api.getApproval(seen.id)
      ),
      'commitment-mismatch'
    );
  });

  it('refuses a version 3 request before the floor, appending nothing', async () => {
    const {
      srv,
      newDevice,
      laptop,
      account: view,
      recovery,
      pq
    } = await flowFixture();
    const step = await requestApproval(newDevice, null, 'Phone', pq);
    if (step.step !== 'waiting') throw new Error('waiting');
    const head = headOf(srv);
    await flowError(
      approveDevice(
        laptop,
        view,
        await onlyApproval(laptop),
        { kind: 'scan', code: step.scanCode },
        recovery.secret
      ),
      'invalid-request'
    );
    expect(headOf(srv)).toBe(head);
  });

  it('stops when the rollout gate is closed to an unswitched account (403 E2EE_PQ_SWITCH_CLOSED)', async () => {
    const { srv, newDevice, pq } = await flowFixture({ pqSwitchOpen: false });
    const head = headOf(srv);
    await flowError(
      requestApproval(newDevice, null, 'Phone', pq),
      'invalid-request'
    );
    // No request stored, and the classical flow is untouched.
    expect(
      (
        srv.db
          .prepare('SELECT COUNT(*) AS n FROM e2ee_device_approvals')
          .get() as {
          n: number;
        }
      ).n
    ).toBe(0);
    const classical = await requestApproval(newDevice, null, 'Phone');
    expect(classical.step).toBe('waiting');
    expect(headOf(srv)).toBe(head);
  });

  /** This browser has seen `marker` (one device per step in these tests). */
  const seen = (marker: StoredPqFloorMarker) => {
    const markers = localStoragePqFloorMarkers(null);
    markers.save(marker);
    setPqFloorMarkersForTesting(markers);
  };
  afterEach(() => setPqFloorMarkersForTesting(null));

  it('never asks or approves classically once this device has seen the floor', async () => {
    const marker = {
      userId: USER,
      floorSequence: 1,
      floorEntryHash: 'aa'.repeat(32),
      identityKeyHash: 'bb'.repeat(32),
      identityMlDsaKeyHash: 'cc'.repeat(32)
    };
    const requester = await flowFixture();
    seen(marker);
    await flowError(
      requestApproval(requester.newDevice, null, 'Phone', null),
      'invalid-request'
    );
    // By default it asks with version 3 and this device's own stored PQ
    // keys, the ones that later open its Seal 2 account key.
    const asking = await requestApproval(requester.newDevice, null, 'Phone');
    if (asking.step !== 'waiting') throw new Error('waiting');
    expect(asking.scanCode.startsWith('OZD2:')).toBe(true);
    const asked = (await requester.newDevice.store.loadDevice(USER))!;
    const own = (await requester.newDevice.pqKeys!.loadKeys(USER))!;
    expect(own.deviceId).toBe(asked.deviceId);
    expect(asked.approval?.pq).toEqual({
      mlKemKey: toBase64Url(own.mlKemPublicKey),
      mlDsaKey: toBase64Url(own.mlDsaPublicKey)
    });
    const record = await onlyApproval(requester.laptop);
    expect(record.mlKemKey).toBe(toBase64Url(own.mlKemPublicKey));
    setPqFloorMarkersForTesting(null);

    const approver = await flowFixture();
    const step = await requestApproval(approver.newDevice, null, 'Phone');
    if (step.step !== 'waiting') throw new Error('waiting');
    seen(marker);
    const head = headOf(approver.srv);
    // The server's list does not extend the floor this browser saw: the
    // approver reads it as a downgrade and never approves classically.
    await expect(
      approveDevice(
        approver.laptop,
        approver.account,
        await onlyApproval(approver.laptop),
        { kind: 'scan', code: step.scanCode },
        approver.recovery.secret
      )
    ).rejects.toBeInstanceOf(PqDowngradeError);
    expect(headOf(approver.srv)).toBe(head);
  });

  it('reads a closed rollout gate after a floor this browser saw as a downgrade, never asking classically', async () => {
    const { srv, newDevice } = await flowFixture({ pqSwitchOpen: false });
    seen({
      userId: USER,
      floorSequence: 1,
      floorEntryHash: 'aa'.repeat(32),
      identityKeyHash: 'bb'.repeat(32),
      identityMlDsaKeyHash: 'cc'.repeat(32)
    });
    await expect(
      requestApproval(newDevice, null, 'Phone')
    ).rejects.toBeInstanceOf(PqDowngradeError);
    expect(
      (
        srv.db
          .prepare('SELECT COUNT(*) AS n FROM e2ee_device_approvals')
          .get() as {
          n: number;
        }
      ).n
    ).toBe(0);
  });

  it('keeps a classical exchange classical: a version 3 grant, or a floor seen meanwhile, is refused', async () => {
    const asV3 = (statement: Uint8Array) => {
      const copy = statement.slice();
      copy[3] = 3;
      return copy;
    };
    const tampered = await flowFixture({ grant: asV3 });
    const step = await requestApproval(tampered.newDevice, null, 'Phone');
    if (step.step !== 'waiting') throw new Error('waiting');
    await approveDevice(
      tampered.laptop,
      tampered.account,
      await onlyApproval(tampered.laptop),
      { kind: 'scan', code: step.scanCode },
      tampered.recovery.secret
    );
    await expect(
      advanceApprovalAsNewDevice(tampered.newDevice)
    ).rejects.toThrow(/does not match this request/);

    const marked = await flowFixture();
    const classical = await requestApproval(marked.newDevice, null, 'Phone');
    if (classical.step !== 'waiting') throw new Error('waiting');
    await approveDevice(
      marked.laptop,
      marked.account,
      await onlyApproval(marked.laptop),
      { kind: 'scan', code: classical.scanCode },
      marked.recovery.secret
    );
    seen({
      userId: USER,
      floorSequence: 1,
      floorEntryHash: 'aa'.repeat(32),
      identityKeyHash: 'bb'.repeat(32),
      identityMlDsaKeyHash: 'cc'.repeat(32)
    });
    await expect(advanceApprovalAsNewDevice(marked.newDevice)).rejects.toThrow(
      /post-quantum protection, and this approval has none/
    );
  });

  it('asks again with this device’s own PQ keys when the server says the account is past its floor', async () => {
    const { newDevice, laptop } = await flowFixture({ hybridOnly: true });
    const step = await requestApproval(newDevice, null, 'Phone');
    if (step.step !== 'waiting') throw new Error('waiting');
    expect(step.scanCode.startsWith('OZD2:')).toBe(true);
    const own = (await newDevice.pqKeys!.loadKeys(USER))!;
    const record = await onlyApproval(laptop);
    expect(record.mlKemKey).toBe(toBase64Url(own.mlKemPublicKey));
    expect(record.mlDsaKey).toBe(toBase64Url(own.mlDsaPublicKey));
    expect(
      (await newDevice.store.loadDevice(USER))?.approval?.pq?.mlKemKey
    ).toBe(toBase64Url(own.mlKemPublicKey));
    // An explicitly classical request is not retried.
    const classical = await flowFixture({ hybridOnly: true });
    await expect(
      requestApproval(classical.newDevice, null, 'Phone', null)
    ).rejects.toMatchObject({ code: 'E2EE_PQ_FLOOR_HYBRID_REQUIRED' });
    expect(await classical.newDevice.pqKeys!.loadKeys(USER)).toBeNull();
  });

  it('runs today’s classical approval unchanged with no PQ keys given', async () => {
    const { newDevice, laptop, account: view, recovery } = await flowFixture();
    const step = await requestApproval(newDevice, null, 'Phone');
    if (step.step !== 'waiting') throw new Error('waiting');
    expect(step.scanCode.startsWith('OZD1:')).toBe(true);
    const record = await onlyApproval(laptop);
    expect(record.mlKemKey ?? null).toBeNull();
    await approveDevice(
      laptop,
      view,
      record,
      { kind: 'scan', code: step.scanCode },
      recovery.secret
    );
    const done = await advanceApprovalAsNewDevice(newDevice);
    expect(done.step).toBe('done');
  });
});
