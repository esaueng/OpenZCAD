import { beforeAll, describe, expect, it } from 'vitest';
import { concatBytes, copyBytes, toHex, type Bytes } from './bytes';
import { deviceKeysHash, publicKeyHash } from './codes';
import {
  accountKeyCommitment,
  deviceListEntryHash,
  encodeDeviceListEntry,
  MAX_DEVICE_LIST_ENTRY_BYTES,
  MAX_DEVICE_LIST_SIGNATURE_BYTES,
  signDeviceApprovalGrant,
  signDeviceListEntry,
  signIdentityTransition,
  signRevocationCutoffs,
  signStatement,
  verifyDeviceList,
  type DeviceListEntry,
  type ListedDevice,
  type RevocationCutoffs,
  type SignedDeviceListEntry,
  type UnlockTarget
} from './devices';
import {
  certifiedPqDevice,
  checkPqFloorMarker,
  checkPqIdentityReplacement,
  decodeHybridDeviceApprovalGrant,
  decodeHybridIdentityTransition,
  decodePqDeviceListEntry,
  decodePqKeyAnnouncement,
  deviceKeysHashV2,
  encodeHybridDeviceApprovalGrant,
  encodePqDeviceListEntry,
  encodePqKeyAnnouncement,
  encodePqPublicKeyRecord,
  historicalWrapHash,
  isPqDeviceListEntry,
  pqFloorMarkerFromGrant,
  pqPublicKeyHash,
  signHybridDeviceApprovalGrant,
  signHybridIdentityTransition,
  signHybridRevocationCutoffs,
  signPqDeviceListEntry,
  signPqKeyAnnouncement,
  verifyDeviceApprovalGrantForFloor,
  verifyHistoricalWrap,
  verifyIdentityTransitionForFloor,
  verifyPqDeviceList,
  verifyPqKeyAnnouncement,
  verifyPqPublicKeyRecord,
  verifyRevocationCutoffsForFloor,
  type HybridDeviceApprovalGrant,
  type HybridIdentityTransition,
  type PqDeviceListEntry,
  type PqFloorMarker,
  type PqIdentityReplacement,
  type PqPreviousDeviceList,
  type PqListedDevice,
  type PqUnlockTarget,
  type VerifiedPqDeviceList,
  type VerifyPqDeviceListOptions
} from './devices-pq';
import { E2eeError, type E2eeErrorCode } from './errors';
import {
  HYBRID_SIGNATURE_BYTES,
  signHybrid,
  verifyHybrid,
  type HybridSigningKey
} from './hybrid-signature';
import {
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair
} from './keys';
import { generateMlDsa65KeyPair, type MlDsa65KeyPair } from './ml-dsa';
import { generateMlKem768KeyPair, type MlKem768KeyPair } from './ml-kem';
import { generateSymmetricKey, systemRandom } from './primitives';

async function rejectsWith(
  promise: Promise<unknown>,
  code: E2eeErrorCode
): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof E2eeError && error.code === code
  );
}

function throwsWith(run: () => unknown, code: E2eeErrorCode): void {
  expect(run).toThrow(
    expect.objectContaining({ name: 'E2eeError', code }) as unknown
  );
}

const USER = 'user_1';
const T0 = 1_760_000_000_000;

async function rawKey(algorithm: 'ECDH' | 'ECDSA'): Promise<Bytes> {
  const pair =
    algorithm === 'ECDH'
      ? await generateEncryptionKeyPair()
      : await generateSigningKeyPair();
  return exportPublicKey(pair.publicKey);
}

async function freshCommitment(): Promise<Bytes> {
  return accountKeyCommitment(generateSymmetricKey());
}

interface TestDevice {
  readonly listed: ListedDevice;
  readonly signing: CryptoKeyPair;
  readonly signingKeyHash: Bytes;
  readonly mlDsa: MlDsa65KeyPair;
  readonly mlKem: MlKem768KeyPair;
  readonly pq: { mlDsaKeyHash: Bytes; mlKemKeyHash: Bytes };
  readonly signer: HybridSigningKey;
}

async function testDevice(id: string): Promise<TestDevice> {
  const signing = await generateSigningKeyPair(false);
  const signingKey = await exportPublicKey(signing.publicKey);
  const mlDsa = await generateMlDsa65KeyPair();
  const mlKem = await generateMlKem768KeyPair();
  return {
    listed: {
      deviceId: id,
      label: id,
      signingKey,
      unlockKey: await rawKey('ECDH'),
      addedAt: T0
    },
    signing,
    signingKeyHash: await publicKeyHash(signingKey),
    mlDsa,
    mlKem,
    pq: {
      mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', mlDsa.publicKey),
      mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey)
    },
    signer: { ecdsaPrivateKey: signing.privateKey, mlDsaSeed: mlDsa.seed }
  };
}

const withPq = (d: TestDevice): PqListedDevice => ({ ...d.listed, pq: d.pq });
const pending = (d: TestDevice): PqListedDevice => ({ ...d.listed, pq: null });

async function target(
  kind: UnlockTarget['kind'],
  id: string
): Promise<{ target: UnlockTarget; mlKemKeyHash: Bytes }> {
  const mlKem = await generateMlKem768KeyPair();
  return {
    target: {
      kind,
      targetId: id,
      publicKey: await rawKey('ECDH'),
      addedAt: T0
    },
    mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey)
  };
}

/**
 * A switched account: two classical entries, the floor, a removal after
 * the floor and the pending device's upgrade.
 *
 * - 0: dev_0, dev_1, dev_2, dev_x; recovery, passkey_a.
 * - 1: revokes dev_x, adds passkey_b (classical removal, rotates keys).
 * - 2: the floor. dev_0, dev_1 announced; dev_2 pending; recovery and
 *   passkey_a migrated; passkey_b un-migrated with its historical wrap.
 * - 3: revokes dev_1, adds dev_3 (rotates keys).
 * - 4: dev_2 returns and gets its post-quantum keys.
 */
async function switchedAccount() {
  const identity = await generateSigningKeyPair(false);
  const identityRaw = await exportPublicKey(identity.publicKey);
  const identityKeyHash = await publicKeyHash(identityRaw);
  const identityMlDsa = await generateMlDsa65KeyPair();
  const identityMlDsaKeyHash = await pqPublicKeyHash(
    'ML-DSA-65',
    identityMlDsa.publicKey
  );
  const identitySigner: HybridSigningKey = {
    ecdsaPrivateKey: identity.privateKey,
    mlDsaSeed: identityMlDsa.seed
  };
  const dev0 = await testDevice('dev_0');
  const dev1 = await testDevice('dev_1');
  const dev2 = await testDevice('dev_2');
  const devX = await testDevice('dev_x');
  const dev3 = await testDevice('dev_3');
  const recovery = await target('recovery-key', 'recovery');
  const passkeyA = await target('passkey', 'passkey_a');
  const passkeyB = await target('passkey', 'passkey_b');
  const historicalRecord = concatBytes(Uint8Array.of(1), systemRandom(120));

  const entries: DeviceListEntry[] = [];
  const chain: SignedDeviceListEntry[] = [];
  const hashes: Bytes[] = [];
  const append = async (entry: DeviceListEntry): Promise<void> => {
    const signed = isPqDeviceListEntry(entry)
      ? await signPqDeviceListEntry(identitySigner, entry)
      : await signDeviceListEntry(identity.privateKey, entry);
    entries.push(entry);
    chain.push(signed);
    hashes.push(await deviceListEntryHash(signed.entry));
  };
  await append({
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: T0,
    previousIdentityKeyHash: null,
    encryptionKey: await rawKey('ECDH'),
    accountKeyCommitment: await freshCommitment(),
    devices: [dev0.listed, dev1.listed, dev2.listed, devX.listed],
    unlockTargets: [recovery.target, passkeyA.target],
    revoked: []
  });
  await append({
    ...entries[0]!,
    sequence: 1,
    previousEntryHash: hashes[0]!,
    issuedAt: T0 + 1,
    encryptionKey: await rawKey('ECDH'),
    accountKeyCommitment: await freshCommitment(),
    devices: [dev0.listed, dev1.listed, dev2.listed],
    unlockTargets: [recovery.target, passkeyA.target, passkeyB.target],
    revoked: [{ kind: 'device', id: 'dev_x' }]
  });
  const contactsHead = { sequence: 6, entryHash: systemRandom(32) };
  const floor: PqDeviceListEntry = {
    userId: USER,
    sequence: 2,
    previousEntryHash: hashes[1]!,
    issuedAt: T0 + 2,
    previousIdentityKeyHash: null,
    encryptionKey: await rawKey('ECDH'),
    accountKeyCommitment: await freshCommitment(),
    identityMlDsaKeyHash,
    devices: [withPq(dev0), withPq(dev1), pending(dev2)],
    unlockTargets: [
      { ...recovery.target, mlKemKeyHash: recovery.mlKemKeyHash },
      { ...passkeyA.target, mlKemKeyHash: passkeyA.mlKemKeyHash },
      { ...passkeyB.target, mlKemKeyHash: null }
    ],
    revoked: [],
    floor: {
      contactsHead,
      historicalWraps: [
        {
          targetId: 'passkey_b',
          recordHash: await historicalWrapHash(historicalRecord)
        }
      ]
    }
  };
  await append(floor);
  const afterRemoval: PqDeviceListEntry = {
    ...floor,
    sequence: 3,
    previousEntryHash: hashes[2]!,
    issuedAt: T0 + 3,
    encryptionKey: await rawKey('ECDH'),
    accountKeyCommitment: await freshCommitment(),
    devices: [withPq(dev0), pending(dev2), withPq(dev3)],
    revoked: [{ kind: 'device', id: 'dev_1' }],
    floor: null
  };
  await append(afterRemoval);
  await append({
    ...afterRemoval,
    sequence: 4,
    previousEntryHash: hashes[3]!,
    issuedAt: T0 + 4,
    devices: [withPq(dev0), withPq(dev2), withPq(dev3)],
    revoked: []
  });
  return {
    identity,
    identityRaw,
    identityKeyHash,
    identityMlDsa,
    identityMlDsaKeyHash,
    identitySigner,
    dev0,
    dev1,
    dev2,
    dev3,
    recovery,
    passkeyA,
    passkeyB,
    historicalRecord,
    contactsHead,
    entries,
    chain,
    hashes,
    verify: (
      signed: readonly SignedDeviceListEntry[] = chain,
      options: {
        pin?: VerifiedPqDeviceList['pin'];
        marker?: PqFloorMarker;
        replacement?: PqIdentityReplacement;
        markedIdentityPin?: VerifiedPqDeviceList['pin'];
      } = {}
    ) =>
      verifyPqDeviceList(identityRaw, signed, {
        identityMlDsaPublicKey: identityMlDsa.publicKey,
        ...options
      })
  };
}

type Account = Awaited<ReturnType<typeof switchedAccount>>;
let account: Account;
let list: VerifiedPqDeviceList;

beforeAll(async () => {
  account = await switchedAccount();
  list = await account.verify();
}, 60_000);

/** Re-signs `entry` as the account's identity and returns the chain to `at`. */
async function replaced(
  at: number,
  entry: DeviceListEntry | PqDeviceListEntry,
  sign: 'hybrid' | 'classical' = isPqDeviceListEntry(entry)
    ? 'hybrid'
    : 'classical'
): Promise<SignedDeviceListEntry[]> {
  const signed =
    sign === 'hybrid'
      ? await signPqDeviceListEntry(
          account.identitySigner,
          entry as PqDeviceListEntry
        )
      : await signDeviceListEntry(account.identity.privateKey, entry);
  return [...account.chain.slice(0, at), signed];
}

describe('device-list version 4', () => {
  it('round-trips a floor entry and a later entry canonically', () => {
    for (const entry of account.entries.slice(2) as PqDeviceListEntry[]) {
      const bytes = encodePqDeviceListEntry(entry);
      expect(bytes[3]).toBe(4);
      const decoded = decodePqDeviceListEntry(bytes);
      expect(encodePqDeviceListEntry(decoded)).toEqual(bytes);
      expect(decoded.floor === null).toBe(entry.floor === null);
      expect(isPqDeviceListEntry(decoded)).toBe(true);
    }
  });

  it('verifies a switched list: classical to the floor, hybrid from it', () => {
    expect(list.head.sequence).toBe(4);
    expect(list.floor).toMatchObject({
      sequence: 2,
      contactsHead: account.contactsHead
    });
    expect(list.floor!.entryHash).toEqual(account.hashes[2]);
    expect(list.floor!.preFloor).toEqual({
      sequence: 1,
      entryHash: account.hashes[1],
      accountKeyCommitment: account.entries[1]!.accountKeyCommitment
    });
    expect(list.identityMlDsaKey).toEqual(account.identityMlDsa.publicKey);
    expect(list.marker).toEqual({
      userId: USER,
      floorSequence: 2,
      floorEntryHash: account.hashes[2],
      identityKeyHash: account.identityKeyHash,
      identityMlDsaKeyHash: account.identityMlDsaKeyHash
    });
    expect(list.devices.map((d) => [d.deviceId, d.pq !== null])).toEqual([
      ['dev_0', true],
      ['dev_2', true],
      ['dev_3', true]
    ]);
    expect(
      list.unlockTargets.map((t) => [t.targetId, t.mlKemKeyHash !== null])
    ).toEqual([
      ['passkey_a', true],
      ['passkey_b', false],
      ['recovery', true]
    ]);
    expect(list.revoked.map((r) => [r.id, r.revokedAt])).toEqual([
      ['dev_x', 1],
      ['dev_1', 3]
    ]);
  });

  it('verifies a list that has not switched, with no floor or marker', async () => {
    const before = await account.verify(account.chain.slice(0, 2));
    expect(before.floor).toBeNull();
    expect(before.marker).toBeNull();
    expect(before.identityMlDsaKey).toBeNull();
    expect(before.devices.every((d) => d.pq === null)).toBe(true);
    // The key is not needed before the floor.
    const without = await verifyPqDeviceList(
      account.identityRaw,
      account.chain.slice(0, 2)
    );
    expect(without.headHash).toEqual(account.hashes[1]);
  });

  it('lets a client whose pin predates the floor verify through it', async () => {
    const pinned = await account.verify(account.chain.slice(0, 2));
    const result = await account.verify(account.chain, { pin: pinned.pin });
    expect(result.pin.sequence).toBe(4);
    expect(result.floor!.sequence).toBe(2);
  });

  it('fails closed on a pre-floor client: version 4 is an unknown version', async () => {
    await rejectsWith(
      verifyDeviceList(account.identityRaw, account.chain),
      'unsupported-version'
    );
    await rejectsWith(
      verifyDeviceList(account.identityRaw, account.chain.slice(0, 3)),
      'unsupported-version'
    );
  });

  it('marks a device without an announcement as pending, and refuses it as a signer', async () => {
    const atRemoval = await account.verify(account.chain.slice(0, 4));
    const dev2 = atRemoval.devices.find((d) => d.deviceId === 'dev_2')!;
    expect(dev2.pq).toBeNull();
    throwsWith(
      () => certifiedPqDevice(atRemoval, account.dev2.signingKeyHash),
      'context-mismatch'
    );
    expect(
      certifiedPqDevice(atRemoval, account.dev0.signingKeyHash).pq
    ).toEqual(account.dev0.pq);
    // After it returns, its keys replace the pending row.
    expect(certifiedPqDevice(list, account.dev2.signingKeyHash).pq).toEqual(
      account.dev2.pq
    );
    throwsWith(
      () => certifiedPqDevice(list, account.dev1.signingKeyHash),
      'context-mismatch'
    );
  });

  it('captures every input before the first await', async () => {
    const chain = account.chain.map((s) => ({
      entry: copyBytes(s.entry),
      signature: copyBytes(s.signature)
    }));
    const key = copyBytes(account.identityMlDsa.publicKey);
    const raw = copyBytes(account.identityRaw);
    const marker = {
      ...list.marker!,
      floorEntryHash: copyBytes(account.hashes[2]!)
    };
    const verification = verifyPqDeviceList(raw, chain, {
      identityMlDsaPublicKey: key,
      marker
    });
    for (const s of chain) {
      s.entry.fill(0);
      s.signature.fill(0);
    }
    key.fill(0);
    raw.fill(0);
    marker.floorEntryHash.fill(0);
    await expect(verification).resolves.toMatchObject({ userId: USER });
  });
});

describe('device-list version 4 refusals', () => {
  it('refuses a version 1 signature on a version 4 entry', async () => {
    const bytes = encodePqDeviceListEntry(
      account.entries[2] as PqDeviceListEntry
    );
    const classical = await signStatement(
      account.identity.privateKey,
      'device list',
      bytes
    );
    await rejectsWith(
      account.verify([
        ...account.chain.slice(0, 2),
        { entry: bytes, signature: classical }
      ]),
      'unsupported-version'
    );
  });

  it('refuses a stripped or altered half of the hybrid signature', async () => {
    const floor = account.chain[2]!;
    const head = account.chain.slice(0, 2);
    // Only the ECDSA half, kept as a hybrid signature.
    await rejectsWith(
      account.verify([
        ...head,
        { entry: floor.entry, signature: floor.signature.subarray(0, 65) }
      ]),
      'malformed'
    );
    // The ECDSA half presented as a version 1 signature: not a hybrid one.
    await rejectsWith(
      account.verify([
        ...head,
        {
          entry: floor.entry,
          signature: concatBytes(
            Uint8Array.of(1),
            floor.signature.subarray(1, 65)
          )
        }
      ]),
      'unsupported-version'
    );
    for (const at of [10, 65 + 100]) {
      const altered = copyBytes(floor.signature);
      altered[at]! ^= 1;
      await rejectsWith(
        account.verify([...head, { entry: floor.entry, signature: altered }]),
        'authentication-failed'
      );
    }
  });

  it('refuses a wrong signer pair and a missing or mismatched identity ML-DSA key', async () => {
    const other = await generateMlDsa65KeyPair();
    // Signed by another ML-DSA key, verified with the certified one.
    const forged = await signHybrid('device list', account.chain[2]!.entry, {
      ecdsaPrivateKey: account.identity.privateKey,
      mlDsaSeed: other.seed
    });
    await rejectsWith(
      account.verify([
        ...account.chain.slice(0, 2),
        { entry: account.chain[2]!.entry, signature: forged }
      ]),
      'authentication-failed'
    );
    // Signed by another ECDSA key with the right ML-DSA key.
    const wrongEcdsa = await generateSigningKeyPair(false);
    const forgedEcdsa = await signHybrid(
      'device list',
      account.chain[2]!.entry,
      {
        ecdsaPrivateKey: wrongEcdsa.privateKey,
        mlDsaSeed: account.identityMlDsa.seed
      }
    );
    await rejectsWith(
      account.verify([
        ...account.chain.slice(0, 2),
        { entry: account.chain[2]!.entry, signature: forgedEcdsa }
      ]),
      'authentication-failed'
    );
    // The uncertified key itself.
    await rejectsWith(
      verifyPqDeviceList(account.identityRaw, account.chain, {
        identityMlDsaPublicKey: other.publicKey
      }),
      'context-mismatch'
    );
    await rejectsWith(
      verifyPqDeviceList(account.identityRaw, account.chain),
      'invalid-argument'
    );
    await rejectsWith(
      verifyPqDeviceList(account.identityRaw, account.chain, {
        identityMlDsaPublicKey: account.identityMlDsa.publicKey.subarray(1)
      }),
      'malformed'
    );
  });

  it('refuses a classical entry after the floor', async () => {
    const head = account.entries[2] as PqDeviceListEntry;
    const classical: DeviceListEntry = {
      userId: USER,
      sequence: 3,
      previousEntryHash: account.hashes[2]!,
      issuedAt: T0 + 3,
      previousIdentityKeyHash: null,
      encryptionKey: head.encryptionKey,
      accountKeyCommitment: head.accountKeyCommitment,
      devices: head.devices.map(({ pq: _pq, ...d }) => d),
      unlockTargets: head.unlockTargets.map(({ mlKemKeyHash: _h, ...t }) => t),
      revoked: []
    };
    await rejectsWith(
      account.verify(await replaced(3, classical)),
      'chain-broken'
    );
  });

  it('refuses a first version 4 entry that is no floor, a second floor, and a floor that keeps the account key', async () => {
    const floor = account.entries[2] as PqDeviceListEntry;
    await rejectsWith(
      account.verify(await replaced(2, { ...floor, floor: null })),
      'chain-broken'
    );
    await rejectsWith(
      account.verify(
        await replaced(3, {
          ...(account.entries[3] as PqDeviceListEntry),
          floor: {
            contactsHead: null,
            historicalWraps: (account.entries[2] as PqDeviceListEntry).floor!
              .historicalWraps
          }
        })
      ),
      'chain-broken'
    );
    await rejectsWith(
      account.verify(
        await replaced(2, {
          ...floor,
          encryptionKey: account.entries[1]!.encryptionKey,
          accountKeyCommitment: account.entries[1]!.accountKeyCommitment
        })
      ),
      'chain-broken'
    );
  });

  it('refuses post-quantum keys that change, move or are missing on a new device or target', async () => {
    const next = account.entries[3] as PqDeviceListEntry;
    const otherHash = systemRandom(32);
    // dev_0's keys change.
    await rejectsWith(
      account.verify(
        await replaced(3, {
          ...next,
          devices: next.devices.map((d) =>
            d.deviceId === 'dev_0'
              ? { ...d, pq: { ...d.pq!, mlKemKeyHash: otherHash } }
              : d
          )
        })
      ),
      'chain-broken'
    );
    // dev_0 drops back to pending.
    await rejectsWith(
      account.verify(
        await replaced(3, {
          ...next,
          devices: next.devices.map((d) =>
            d.deviceId === 'dev_0' ? { ...d, pq: null } : d
          )
        })
      ),
      'chain-broken'
    );
    // A device added after the floor without keys.
    await rejectsWith(
      account.verify(
        await replaced(3, {
          ...next,
          devices: next.devices.map((d) =>
            d.deviceId === 'dev_3' ? { ...d, pq: null } : d
          )
        })
      ),
      'chain-broken'
    );
    // A new device reusing revoked dev_1's ML-DSA key.
    await rejectsWith(
      account.verify(
        await replaced(3, {
          ...next,
          devices: next.devices.map((d) =>
            d.deviceId === 'dev_3'
              ? {
                  ...d,
                  pq: { ...d.pq!, mlDsaKeyHash: account.dev1.pq.mlDsaKeyHash }
                }
              : d
          )
        })
      ),
      'chain-broken'
    );
    // A migrated target's key changes, and a new target has none.
    const passkeyC = await target('passkey', 'passkey_c');
    for (const unlockTargets of [
      next.unlockTargets.map((t) =>
        t.targetId === 'passkey_a' ? { ...t, mlKemKeyHash: otherHash } : t
      ),
      [...next.unlockTargets, { ...passkeyC.target, mlKemKeyHash: null }]
    ]) {
      await rejectsWith(
        account.verify(await replaced(3, { ...next, unlockTargets })),
        'chain-broken'
      );
    }
    // The identity's ML-DSA key changes.
    await rejectsWith(
      verifyPqDeviceList(
        account.identityRaw,
        await replaced(3, { ...next, identityMlDsaKeyHash: otherHash }),
        { identityMlDsaPublicKey: account.identityMlDsa.publicKey }
      ),
      'context-mismatch'
    );
  });

  it('refuses invalid version 4 entries at encoding', () => {
    const floor = account.entries[2] as PqDeviceListEntry;
    const bad: PqDeviceListEntry[] = [
      // The recovery key is migrated at the floor.
      {
        ...floor,
        unlockTargets: floor.unlockTargets.map((t) =>
          t.kind === 'recovery-key' ? { ...t, mlKemKeyHash: null } : t
        )
      },
      // Every un-migrated target has its historical wrap, once.
      { ...floor, floor: { ...floor.floor!, historicalWraps: [] } },
      {
        ...floor,
        floor: {
          ...floor.floor!,
          historicalWraps: [
            ...floor.floor!.historicalWraps,
            { targetId: 'passkey_a', recordHash: systemRandom(32) }
          ]
        }
      },
      // Two keys with one hash.
      {
        ...floor,
        devices: floor.devices.map((d) =>
          d.pq ? { ...d, pq: { ...d.pq, mlKemKeyHash: d.pq.mlDsaKeyHash } } : d
        )
      },
      {
        ...floor,
        devices: floor.devices.map((d) =>
          d.pq
            ? {
                ...d,
                pq: { ...d.pq, mlDsaKeyHash: floor.identityMlDsaKeyHash }
              }
            : d
        )
      },
      // A version 4 first entry is a floor with nothing pending, no
      // un-migrated target and an empty contacts list.
      { ...floor, sequence: 0, previousEntryHash: null, floor: null },
      {
        ...floor,
        sequence: 0,
        previousEntryHash: null,
        floor: {
          contactsHead: null,
          historicalWraps: floor.floor!.historicalWraps
        }
      },
      {
        ...floor,
        sequence: 0,
        previousEntryHash: null,
        unlockTargets: floor.unlockTargets.filter((t) => t.mlKemKeyHash),
        floor: { contactsHead: account.contactsHead, historicalWraps: [] }
      },
      {
        ...floor,
        sequence: 0,
        previousEntryHash: null,
        unlockTargets: floor.unlockTargets.filter((t) => t.mlKemKeyHash),
        floor: { contactsHead: null, historicalWraps: [] }
      },
      { ...floor, identityMlDsaKeyHash: new Uint8Array(31) }
    ];
    for (const entry of bad) {
      throwsWith(() => encodePqDeviceListEntry(entry), 'invalid-argument');
    }
  });

  it('refuses a device label that starts with a byte-order mark', async () => {
    // The UTF-8 decoder strips a leading BOM, so such a label would sign
    // bytes that never decode canonically.
    const floor = account.entries[2] as PqDeviceListEntry;
    const withBom: PqDeviceListEntry = {
      ...floor,
      devices: floor.devices.map((d, i) =>
        i === 0 ? { ...d, label: `\uFEFF${d.label}` } : d
      )
    };
    throwsWith(() => encodePqDeviceListEntry(withBom), 'invalid-argument');
    await rejectsWith(
      signPqDeviceListEntry(account.identitySigner, withBom),
      'invalid-argument'
    );
    // A BOM inside the label is an ordinary character.
    const inner: PqDeviceListEntry = {
      ...floor,
      devices: floor.devices.map((d, i) =>
        i === 0 ? { ...d, label: `a\uFEFF${d.label}` } : d
      )
    };
    const bytes = encodePqDeviceListEntry(inner);
    expect(decodePqDeviceListEntry(bytes).devices.map((d) => d.label)).toEqual(
      expect.arrayContaining([`a\uFEFF${floor.devices[0]!.label}`])
    );
    expect(encodePqDeviceListEntry(decodePqDeviceListEntry(bytes))).toEqual(
      bytes
    );
  });

  it('decodes only canonical version 4 bytes', () => {
    const bytes = encodePqDeviceListEntry(
      account.entries[2] as PqDeviceListEntry
    );
    throwsWith(
      () => decodePqDeviceListEntry(account.chain[0]!.entry),
      'unsupported-version'
    );
    throwsWith(
      () => decodePqDeviceListEntry(bytes.subarray(0, -1)),
      'malformed'
    );
    throwsWith(
      () => decodePqDeviceListEntry(concatBytes(bytes, Uint8Array.of(0))),
      'malformed'
    );
    // The final byte of the floor entry is the last historical-wrap byte;
    // the floor flag of a non-floor entry is its last byte.
    const later = encodePqDeviceListEntry(
      account.entries[3] as PqDeviceListEntry
    );
    const flag = copyBytes(later);
    flag[flag.length - 1] = 2;
    throwsWith(() => decodePqDeviceListEntry(flag), 'malformed');
  });

  it('stays within the entry bound at 64 devices and 16 targets', async () => {
    const id = (prefix: string, i: number) =>
      `${prefix}${String(i).padStart(3, '0')}`.padEnd(128, 'x');
    const p256 = () => concatBytes(Uint8Array.of(4), systemRandom(64));
    const devices: PqListedDevice[] = Array.from({ length: 64 }, (_, i) => ({
      deviceId: id('d', i),
      label: 'L'.repeat(64),
      signingKey: p256(),
      unlockKey: p256(),
      addedAt: Number.MAX_SAFE_INTEGER,
      pq: { mlDsaKeyHash: systemRandom(32), mlKemKeyHash: systemRandom(32) }
    }));
    const targets = (migrated: boolean): PqUnlockTarget[] =>
      Array.from({ length: 16 }, (_, i) => ({
        kind: i === 0 ? 'recovery-key' : 'passkey',
        targetId: id('t', i),
        publicKey: p256(),
        addedAt: Number.MAX_SAFE_INTEGER,
        mlKemKeyHash: migrated || i === 0 ? systemRandom(32) : null
      }));
    const base = {
      userId: 'u'.repeat(128),
      issuedAt: Number.MAX_SAFE_INTEGER,
      encryptionKey: p256(),
      accountKeyCommitment: systemRandom(32),
      identityMlDsaKeyHash: systemRandom(32),
      devices,
      revoked: []
    };
    // A floor with every passkey un-migrated (each with its historical
    // wrap and a full contacts head), and a replacement genesis with its
    // realm and every target migrated.
    const unmigrated = targets(false);
    const floorAtCap: PqDeviceListEntry = {
      ...base,
      sequence: 0xffffffff,
      previousEntryHash: systemRandom(32),
      previousIdentityKeyHash: null,
      unlockTargets: unmigrated,
      floor: {
        contactsHead: { sequence: 0xffffffff, entryHash: systemRandom(32) },
        historicalWraps: unmigrated
          .filter((t) => t.mlKemKeyHash === null)
          .map((t) => ({ targetId: t.targetId, recordHash: systemRandom(32) }))
      }
    };
    const genesisAtCap: PqDeviceListEntry = {
      ...base,
      realm: 'r'.repeat(32),
      sequence: 0,
      previousEntryHash: null,
      previousIdentityKeyHash: systemRandom(32),
      unlockTargets: targets(true),
      floor: { contactsHead: null, historicalWraps: [] }
    };
    const identity = await generateSigningKeyPair(false);
    const mlDsa = await generateMlDsa65KeyPair();
    for (const entry of [floorAtCap, genesisAtCap]) {
      const bytes = encodePqDeviceListEntry(entry);
      expect(bytes.byteLength).toBeLessThanOrEqual(MAX_DEVICE_LIST_ENTRY_BYTES);
      expect(decodePqDeviceListEntry(bytes)).toEqual(
        decodePqDeviceListEntry(
          encodePqDeviceListEntry(decodePqDeviceListEntry(bytes))
        )
      );
      const signed = await signPqDeviceListEntry(
        { ecdsaPrivateKey: identity.privateKey, mlDsaSeed: mlDsa.seed },
        entry
      );
      expect(
        await verifyHybrid('device list', signed.entry, signed.signature, {
          ecdsaPublicKey: identity.publicKey,
          mlDsaPublicKey: mlDsa.publicKey
        })
      ).toBe(true);
    }
    // The largest version 4 entry the cap admits, as measured: the
    // un-migrated floor, 31 474 bytes, leaves 1 294 bytes.
    expect(encodePqDeviceListEntry(floorAtCap).byteLength).toBe(31_474);
    // One more device does not fit the device count, not the byte bound.
    throwsWith(
      () =>
        encodePqDeviceListEntry({
          ...genesisAtCap,
          devices: [...devices, { ...devices[0]!, deviceId: 'extra' }]
        }),
      'invalid-argument'
    );
  });

  it('checks every entry and signature length before copying the chain', async () => {
    const chain = account.chain;
    // An oversized entry or signature within the entry-count limit.
    const bigEntry = new Uint8Array(MAX_DEVICE_LIST_ENTRY_BYTES + 1);
    const bigSignature = new Uint8Array(MAX_DEVICE_LIST_SIGNATURE_BYTES + 1);
    expect(MAX_DEVICE_LIST_SIGNATURE_BYTES).toBeGreaterThan(
      HYBRID_SIGNATURE_BYTES
    );
    for (const item of [
      { entry: bigEntry, signature: chain[0]!.signature },
      { entry: chain[0]!.entry, signature: bigSignature }
    ]) {
      await rejectsWith(account.verify([...chain, item]), 'limit-exceeded');
      await rejectsWith(
        verifyDeviceList(account.identityRaw, [...chain.slice(0, 2), item]),
        'limit-exceeded'
      );
    }
    // Under the bound, each signature version's exact length still holds.
    await rejectsWith(
      account.verify([
        ...chain.slice(0, 2),
        {
          entry: chain[2]!.entry,
          signature: concatBytes(chain[2]!.signature, new Uint8Array(1))
        }
      ]),
      'malformed'
    );
  });
});

describe('PQ floor marker', () => {
  it('refuses a replayed pre-floor list and a forked floor even without a pin', async () => {
    const marker = list.marker!;
    await rejectsWith(
      account.verify(account.chain.slice(0, 2), { marker }),
      'chain-broken'
    );
    await expect(
      account.verify(account.chain.slice(0, 3), { marker })
    ).resolves.toMatchObject({ head: { sequence: 2 } });
    const forked = await replaced(2, {
      ...(account.entries[2] as PqDeviceListEntry),
      floor: {
        ...(account.entries[2] as PqDeviceListEntry).floor!,
        contactsHead: null
      }
    });
    await rejectsWith(account.verify(forked, { marker }), 'chain-broken');
    // The same refusal from the stand-alone check, given a verified list.
    const unswitched = await account.verify(account.chain.slice(0, 2));
    throwsWith(() => checkPqFloorMarker(unswitched, marker), 'chain-broken');
    throwsWith(
      () =>
        checkPqFloorMarker(list, {
          ...marker,
          identityMlDsaKeyHash: systemRandom(32)
        }),
      'chain-broken'
    );
    throwsWith(
      () => checkPqFloorMarker(list, { ...marker, userId: 'user_2' }),
      'context-mismatch'
    );
    throwsWith(
      () =>
        checkPqFloorMarker(list, {
          ...marker,
          floorEntryHash: new Uint8Array(3)
        }),
      'invalid-argument'
    );
    expect(checkPqFloorMarker(list, marker)).toEqual(marker);
  });

  it('requires a replacement identity of a switched account to start at a version 4 hybrid floor', async () => {
    const marker = list.marker!;
    const next = await newIdentity('b');
    const classicalGenesis: DeviceListEntry = {
      ...next.genesis,
      devices: next.genesis.devices.map(({ pq: _pq, ...d }) => d),
      unlockTargets: next.genesis.unlockTargets.map(
        ({ mlKemKeyHash: _h, ...t }) => t
      )
    };
    delete (classicalGenesis as { identityMlDsaKeyHash?: unknown })
      .identityMlDsaKeyHash;
    delete (classicalGenesis as { floor?: unknown }).floor;
    const classical = await signDeviceListEntry(
      next.identity.privateKey,
      classicalGenesis
    );
    await rejectsWith(
      verifyPqDeviceList(next.raw, [classical], {
        marker,
        replacement: await identityTransition(account, {
          ...next,
          genesisHash: await deviceListEntryHash(classical.entry)
        })
      }),
      'chain-broken'
    );
    // The genesis must carry the hybrid signature, not a version 1 one.
    await rejectsWith(
      verifyPqDeviceList(
        next.raw,
        [
          {
            entry: next.chain[0]!.entry,
            signature: await signStatement(
              next.identity.privateKey,
              'device list',
              next.chain[0]!.entry
            )
          }
        ],
        {
          marker,
          identityMlDsaPublicKey: next.mlDsa.publicKey,
          replacement: await identityTransition(account, next)
        }
      ),
      'unsupported-version'
    );
  });
});

/** A new identity of the same user whose list starts at a hybrid floor. */
async function newIdentity(name: string) {
  const identity = await generateSigningKeyPair(false);
  const raw = await exportPublicKey(identity.publicKey);
  const mlDsa = await generateMlDsa65KeyPair();
  const signer: HybridSigningKey = {
    ecdsaPrivateKey: identity.privateKey,
    mlDsaSeed: mlDsa.seed
  };
  const dev = await testDevice(`dev_${name}`);
  const recovery = await target('recovery-key', `recovery_${name}`);
  const genesis: PqDeviceListEntry = {
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: T0 + 10,
    previousIdentityKeyHash: null,
    encryptionKey: await rawKey('ECDH'),
    accountKeyCommitment: await freshCommitment(),
    identityMlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', mlDsa.publicKey),
    devices: [withPq(dev)],
    unlockTargets: [
      { ...recovery.target, mlKemKeyHash: recovery.mlKemKeyHash }
    ],
    revoked: [],
    floor: { contactsHead: null, historicalWraps: [] }
  };
  const chain = [await signPqDeviceListEntry(signer, genesis)];
  return {
    identity,
    raw,
    keyHash: await publicKeyHash(raw),
    mlDsa,
    mlDsaKeyHash: genesis.identityMlDsaKeyHash,
    signer,
    dev,
    genesis,
    chain,
    genesisHash: await deviceListEntryHash(chain[0]!.entry),
    verify: (
      options: {
        marker?: PqFloorMarker;
        replacement?: PqIdentityReplacement;
        markedIdentityPin?: VerifiedPqDeviceList['pin'];
      } = {}
    ) =>
      verifyPqDeviceList(raw, chain, {
        identityMlDsaPublicKey: mlDsa.publicKey,
        ...options
      })
  };
}

type NewIdentity = Awaited<ReturnType<typeof newIdentity>>;

/**
 * A version 2 transition from `from` to `to`, signed by `from`'s identity
 * pair unless `device` names one of its devices.
 */
async function identityTransition(
  from: {
    readonly identityRaw?: Uint8Array;
    readonly raw?: Uint8Array;
    readonly identitySigner?: HybridSigningKey;
    readonly signer?: HybridSigningKey;
    readonly identityKeyHash?: Uint8Array;
    readonly keyHash?: Uint8Array;
    readonly identityMlDsa?: MlDsa65KeyPair;
    readonly mlDsa?: MlDsa65KeyPair;
    readonly identityMlDsaKeyHash?: Uint8Array;
    readonly mlDsaKeyHash?: Uint8Array;
  },
  to: Pick<NewIdentity, 'raw' | 'mlDsaKeyHash' | 'genesisHash'>,
  device?: TestDevice,
  previousChain?: readonly SignedDeviceListEntry[]
): Promise<PqIdentityReplacement> {
  const oldKeyHash = (from.identityKeyHash ?? from.keyHash)!;
  const signer = device
    ? {
        pair: device.signer,
        keys: {
          ecdsaPublicKey: device.listed.signingKey,
          mlDsaPublicKey: device.mlDsa.publicKey
        },
        keyHash: device.signingKeyHash,
        mlDsaKeyHash: device.pq.mlDsaKeyHash
      }
    : {
        pair: (from.identitySigner ?? from.signer)!,
        keys: {
          ecdsaPublicKey: (from.identityRaw ?? from.raw)!,
          mlDsaPublicKey: (from.identityMlDsa ?? from.mlDsa)!.publicKey
        },
        keyHash: oldKeyHash,
        mlDsaKeyHash: (from.identityMlDsaKeyHash ?? from.mlDsaKeyHash)!
      };
  const transition = await signHybridIdentityTransition(signer.pair, {
    userId: USER,
    oldIdentityKeyHash: oldKeyHash,
    newIdentityKey: to.raw,
    newGenesisHash: to.genesisHash,
    signer: device ? 'device' : 'identity',
    signerKeyHash: signer.keyHash,
    signedAt: T0 + 50,
    newIdentityMlDsaKeyHash: to.mlDsaKeyHash,
    signerMlDsaKeyHash: signer.mlDsaKeyHash
  });
  return {
    transition,
    signer: signer.keys,
    ...(previousChain ? { previousList: previousOf(previousChain) } : {})
  };
}

/** The marked identity's list as a proof carries it: raw signed data. */
function previousOf(
  chain: readonly SignedDeviceListEntry[]
): PqPreviousDeviceList {
  return {
    identityKey: account.identityRaw,
    identityMlDsaPublicKey: account.identityMlDsa.publicKey,
    chain
  };
}

describe('identity replacement under a PQ floor marker', () => {
  it('accepts a replacement with a transition signed by the marked identity pair', async () => {
    const next = await newIdentity('b');
    const replacement = await identityTransition(account, next);
    const replaced = await next.verify({ marker: list.marker!, replacement });
    expect(replaced.floor).toMatchObject({ sequence: 0, preFloor: null });
    expect(replaced.marker!.identityKeyHash).toEqual(next.keyHash);
    await expect(
      checkPqIdentityReplacement(
        replaced,
        { marker: list.marker! },
        replacement
      )
    ).resolves.toEqual(replaced.marker);
    // The same-identity path is unchanged.
    await expect(
      checkPqIdentityReplacement(list, { marker: list.marker! })
    ).resolves.toEqual(list.marker);
  });

  it('accepts a transition signed by a live, switched device only with a list that extends the pin', async () => {
    const next = await newIdentity('b');
    const marker = list.marker!;
    const bySigner = (
      device: TestDevice,
      previous?: readonly SignedDeviceListEntry[],
      pin?: VerifiedPqDeviceList['pin']
    ) =>
      identityTransition(account, next, device, previous).then((replacement) =>
        next.verify({
          marker,
          replacement,
          ...(pin ? { markedIdentityPin: pin } : {})
        })
      );
    const atFloor = await account.verify(account.chain.slice(0, 3));
    const full = account.chain;
    const prefix = (n: number) => account.chain.slice(0, n);
    // A list that extends this client's pin, at the pin or past it.
    await expect(bySigner(account.dev0, full, list.pin)).resolves.toMatchObject(
      { marker: { identityKeyHash: next.keyHash } }
    );
    await expect(
      bySigner(account.dev0, full, atFloor.pin)
    ).resolves.toMatchObject({ marker: { identityKeyHash: next.keyHash } });
    // No pin: only the marked identity may sign, so the user re-verifies
    // out of band.
    await rejectsWith(bySigner(account.dev0, full), 'chain-broken');
    // No list of the marked identity.
    await rejectsWith(
      bySigner(account.dev0, undefined, list.pin),
      'chain-broken'
    );
    // dev_1 is revoked at sequence 3, after the floor. The server shows the
    // authentic prefix ending at the floor, where dev_1 is still live.
    await rejectsWith(bySigner(account.dev1, prefix(3)), 'chain-broken');
    await rejectsWith(
      bySigner(account.dev1, prefix(3), list.pin),
      'chain-broken'
    );
    await rejectsWith(bySigner(account.dev1, full, list.pin), 'chain-broken');
    // A device still pending in the list shown.
    const atRemoval = await account.verify(account.chain.slice(0, 4));
    await rejectsWith(
      bySigner(account.dev2, prefix(4), atRemoval.pin),
      'chain-broken'
    );
    // A previous list that does not extend the marked floor.
    const unswitched = await account.verify(account.chain.slice(0, 2));
    await rejectsWith(
      bySigner(account.dev0, prefix(2), unswitched.pin),
      'chain-broken'
    );
    // A pin that names another entry or another identity.
    await rejectsWith(
      bySigner(account.dev0, full, {
        ...list.pin,
        entryHash: systemRandom(32)
      }),
      'chain-broken'
    );
    await rejectsWith(
      bySigner(account.dev0, full, { ...list.pin, sequence: 5 }),
      'chain-broken'
    );
    await rejectsWith(
      bySigner(account.dev0, full, {
        ...list.pin,
        identityKeyHash: next.keyHash
      }),
      'chain-broken'
    );
    // A pin on the untrusted proof is never used: with no trusted pin a
    // device-signed transition stays refused, even the revoked device's
    // over a prefix whose own pin the server supplies.
    const withProofPin = async (
      device: TestDevice,
      previous: readonly SignedDeviceListEntry[],
      pin: VerifiedPqDeviceList['pin']
    ) =>
      ({
        ...(await identityTransition(account, next, device, previous)),
        pin
      }) as PqIdentityReplacement;
    await rejectsWith(
      next.verify({
        marker,
        replacement: await withProofPin(account.dev0, full, list.pin)
      }),
      'chain-broken'
    );
    await rejectsWith(
      next.verify({
        marker,
        replacement: await withProofPin(account.dev1, prefix(3), atFloor.pin)
      }),
      'chain-broken'
    );
    const nextList = await next.verify();
    await rejectsWith(
      checkPqIdentityReplacement(
        nextList,
        { marker },
        await withProofPin(account.dev0, full, list.pin)
      ),
      'chain-broken'
    );
    await expect(
      checkPqIdentityReplacement(
        nextList,
        { marker, pin: list.pin },
        await withProofPin(account.dev0, full, list.pin)
      )
    ).resolves.toEqual(nextList.marker);
    // The marked identity itself needs neither list nor pin.
    await expect(
      next.verify({
        marker,
        replacement: await identityTransition(account, next)
      })
    ).resolves.toMatchObject({ marker: { identityKeyHash: next.keyHash } });
  });

  it('verifies the previous list itself rather than trusting a verified-looking one', async () => {
    const next = await newIdentity('b');
    const marker = list.marker!;
    const transition = await identityTransition(account, next, account.dev1);
    // dev_1 was revoked at sequence 3. A fabricated "verified" list that
    // shows it live, with the authentic pin metadata, is not a signed list.
    const fabricated = {
      ...list,
      devices: [
        ...list.devices,
        (await account.verify(account.chain.slice(0, 3))).devices.find(
          (d) => d.deviceId === 'dev_1'
        )!
      ]
    };
    await rejectsWith(
      next.verify({
        marker,
        markedIdentityPin: list.pin,
        replacement: {
          ...transition,
          previousList: fabricated as unknown as PqPreviousDeviceList
        }
      }),
      'invalid-argument'
    );
    // A signed chain that keeps dev_1 live after the floor, re-signed by a
    // key other than the marked identity's, under either identity key.
    const kept: PqDeviceListEntry = {
      ...(account.entries[3] as PqDeviceListEntry),
      devices: [
        ...(account.entries[3] as PqDeviceListEntry).devices,
        (account.entries[2] as PqDeviceListEntry).devices.find(
          (d) => d.deviceId === 'dev_1'
        )!
      ],
      revoked: []
    };
    const forged = [
      ...account.chain.slice(0, 3),
      await signPqDeviceListEntry(next.signer, kept)
    ];
    const atRemoval = await account.verify(account.chain.slice(0, 4));
    for (const previousList of [
      previousOf(forged),
      {
        identityKey: next.raw,
        identityMlDsaPublicKey: next.mlDsa.publicKey,
        chain: forged
      }
    ]) {
      for (const pin of [list.pin, atRemoval.pin]) {
        await rejectsWith(
          next.verify({
            marker,
            markedIdentityPin: pin,
            replacement: { ...transition, previousList }
          }),
          'chain-broken'
        );
      }
    }
    // The authentic chain through the pin, with a live signer, verifies.
    await expect(
      next.verify({
        marker,
        markedIdentityPin: list.pin,
        replacement: await identityTransition(
          account,
          next,
          account.dev0,
          account.chain
        )
      })
    ).resolves.toMatchObject({ marker: { identityKeyHash: next.keyHash } });
  });

  it('copies the previous list before the first await', async () => {
    const next = await newIdentity('b');
    const transition = await identityTransition(account, next, account.dev0);
    const chain = account.chain.map(({ entry, signature }) => ({
      entry: copyBytes(entry),
      signature: copyBytes(signature)
    }));
    const identityKey = copyBytes(account.identityRaw);
    const identityMlDsaPublicKey = copyBytes(account.identityMlDsa.publicKey);
    const pending = next.verify({
      marker: list.marker!,
      markedIdentityPin: list.pin,
      replacement: {
        ...transition,
        previousList: { identityKey, identityMlDsaPublicKey, chain }
      }
    });
    structuredClone(null, {
      transfer: [
        identityKey.buffer,
        identityMlDsaPublicKey.buffer,
        ...chain.flatMap(({ entry, signature }) => [
          entry.buffer,
          signature.buffer
        ])
      ]
    });
    expect(chain[0]!.entry.byteLength).toBe(0);
    await expect(pending).resolves.toMatchObject({
      marker: { identityKeyHash: next.keyHash }
    });
  });

  it('reads a replacement proof only when the identity changed, within fixed ceilings', async () => {
    const next = await newIdentity('b');
    const genuine = await identityTransition(account, next);
    const oversized: PqIdentityReplacement[] = [
      {
        ...genuine,
        transition: {
          statement: new Uint8Array(1025),
          signature: genuine.transition.signature
        }
      },
      {
        ...genuine,
        transition: {
          statement: genuine.transition.statement,
          signature: new Uint8Array(MAX_DEVICE_LIST_SIGNATURE_BYTES + 1)
        }
      },
      {
        ...genuine,
        signer: { ...genuine.signer, ecdsaPublicKey: new Uint8Array(1 << 16) }
      }
    ];
    const malformed = [
      ...oversized,
      {
        ...genuine,
        signer: { ecdsaPublicKey: genuine.signer.ecdsaPublicKey }
      } as unknown as PqIdentityReplacement,
      null as unknown as PqIdentityReplacement
    ];
    // A list of the marked identity verifies unchanged, whatever proof
    // comes with it.
    for (const replacement of malformed) {
      const same = await account.verify(account.chain, {
        marker: list.marker!,
        replacement
      });
      expect(same.marker).toEqual(list.marker);
      expect(same.pin).toEqual(list.pin);
    }
    // For an identity change, each length is refused before it is copied.
    for (const replacement of oversized.slice(0, 2)) {
      await rejectsWith(
        next.verify({ marker: list.marker!, replacement }),
        'limit-exceeded'
      );
    }
    await rejectsWith(
      next.verify({ marker: list.marker!, replacement: oversized[2]! }),
      'malformed'
    );
  });

  it('copies the proof before the first await', async () => {
    const next = await newIdentity('b');
    const genuine = await identityTransition(account, next);
    const ownProof = () => {
      const parts = {
        statement: copyBytes(genuine.transition.statement),
        signature: copyBytes(genuine.transition.signature),
        ecdsa: copyBytes(genuine.signer.ecdsaPublicKey as Uint8Array),
        mlDsa: copyBytes(genuine.signer.mlDsaPublicKey)
      };
      const proof: PqIdentityReplacement = {
        transition: { statement: parts.statement, signature: parts.signature },
        signer: { ecdsaPublicKey: parts.ecdsa, mlDsaPublicKey: parts.mlDsa }
      };
      const detach = () => {
        structuredClone(null, {
          transfer: Object.values(parts).map((part) => part.buffer)
        });
        expect(parts.statement.byteLength).toBe(0);
      };
      return { proof, detach };
    };
    const viaVerify = ownProof();
    const verified = next.verify({
      marker: list.marker!,
      replacement: viaVerify.proof
    });
    viaVerify.detach();
    const nextList = await verified;
    expect(nextList.marker!.identityKeyHash).toEqual(next.keyHash);
    const viaCheck = ownProof();
    const checked = checkPqIdentityReplacement(
      nextList,
      { marker: list.marker! },
      viaCheck.proof
    );
    viaCheck.detach();
    await expect(checked).resolves.toEqual(nextList.marker);
  });

  it('treats a proof that cannot be read as no proof', async () => {
    const next = await newIdentity('b');
    const throwingOption = (
      identityMlDsaPublicKey: Uint8Array
    ): VerifyPqDeviceListOptions => ({
      marker: list.marker!,
      identityMlDsaPublicKey,
      get replacement(): PqIdentityReplacement {
        throw new Error('getter');
      }
    });
    const throwingField = {
      get transition(): never {
        throw new Error('getter');
      },
      signer: { ecdsaPublicKey: next.raw, mlDsaPublicKey: next.mlDsa.publicKey }
    } as PqIdentityReplacement;
    // A list of the marked identity verifies regardless.
    const same = await verifyPqDeviceList(
      account.identityRaw,
      account.chain,
      throwingOption(account.identityMlDsa.publicKey)
    );
    expect(same.marker).toEqual(list.marker);
    await expect(
      account.verify(account.chain, {
        marker: list.marker!,
        replacement: throwingField
      })
    ).resolves.toMatchObject({ marker: list.marker });
    await expect(
      checkPqIdentityReplacement(list, { marker: list.marker! }, throwingField)
    ).resolves.toEqual(list.marker);
    // An identity change has no usable proof.
    await rejectsWith(
      verifyPqDeviceList(
        next.raw,
        next.chain,
        throwingOption(next.mlDsa.publicKey)
      ),
      'chain-broken'
    );
    await rejectsWith(
      next.verify({ marker: list.marker!, replacement: throwingField }),
      'chain-broken'
    );
  });

  it('refuses a replacement without a transition, or with a forged or foreign one', async () => {
    const next = await newIdentity('b');
    await rejectsWith(next.verify({ marker: list.marker! }), 'chain-broken');
    // Signed by the new identity itself, claiming to be the old one.
    const forged = await identityTransition(
      {
        identityKeyHash: account.identityKeyHash,
        identityMlDsaKeyHash: account.identityMlDsaKeyHash,
        signer: next.signer,
        raw: next.raw,
        mlDsa: next.mlDsa
      },
      next
    );
    await rejectsWith(
      next.verify({ marker: list.marker!, replacement: forged }),
      'chain-broken'
    );
    // A genuine transition with its signature zeroed.
    const genuine = await identityTransition(account, next);
    await rejectsWith(
      next.verify({
        marker: list.marker!,
        replacement: {
          ...genuine,
          transition: {
            statement: genuine.transition.statement,
            signature: new Uint8Array(genuine.transition.signature.byteLength)
          }
        }
      }),
      'chain-broken'
    );
    // A version 1 transition by the old identity's ECDSA key alone.
    const classical = await signIdentityTransition(
      account.identity.privateKey,
      {
        userId: USER,
        oldIdentityKeyHash: account.identityKeyHash,
        newIdentityKey: next.raw,
        newGenesisHash: next.genesisHash,
        signer: 'identity',
        signerKeyHash: account.identityKeyHash,
        signedAt: T0 + 50
      }
    );
    await rejectsWith(
      next.verify({
        marker: list.marker!,
        replacement: { ...genuine, transition: classical }
      }),
      'chain-broken'
    );
  });

  it('refuses a transition naming another genesis or identity than the list', async () => {
    const next = await newIdentity('b');
    const other = await newIdentity('c');
    for (const to of [
      { ...next, genesisHash: other.genesisHash },
      { ...next, raw: other.raw },
      { ...next, mlDsaKeyHash: other.mlDsaKeyHash }
    ]) {
      await rejectsWith(
        next.verify({
          marker: list.marker!,
          replacement: await identityTransition(account, to)
        }),
        'chain-broken'
      );
    }
  });

  it('refuses a replay of a retired identity after a replacement, even without a pin', async () => {
    // B (a hybrid floor at its genesis) is replaced by C; the browser keeps
    // C's marker but has lost its pin. The server replays B's authentic list.
    const b = await newIdentity('b');
    const c = await newIdentity('c');
    const bList = await b.verify();
    const toC = await identityTransition(b, c);
    const cList = await c.verify({ marker: bList.marker!, replacement: toC });
    const marker = cList.marker!;
    await rejectsWith(b.verify({ marker }), 'chain-broken');
    // The B → C transition is no proof for a change back to B.
    await rejectsWith(b.verify({ marker, replacement: toC }), 'chain-broken');
    // Nor is the earlier A → B one.
    await rejectsWith(
      b.verify({
        marker,
        replacement: await identityTransition(account, b)
      }),
      'chain-broken'
    );
    // The stand-alone check refuses an identity change outright.
    throwsWith(() => checkPqFloorMarker(bList, marker), 'chain-broken');
  });
});

describe('historical unlock', () => {
  it('binds an un-migrated credential to the last pre-floor key', async () => {
    const opened = await verifyHistoricalWrap(
      list,
      'passkey_b',
      account.historicalRecord
    );
    expect(opened).toEqual({
      preFloorSequence: 1,
      accountKeyCommitment: account.entries[1]!.accountKeyCommitment
    });
    // Not the head's commitment.
    expect(opened.accountKeyCommitment).not.toEqual(
      list.head.accountKeyCommitment
    );
    const other = copyBytes(account.historicalRecord);
    other[5]! ^= 1;
    await rejectsWith(
      verifyHistoricalWrap(list, 'passkey_b', other),
      'context-mismatch'
    );
    // A migrated credential and the recovery key have no historical unlock.
    for (const id of ['passkey_a', 'recovery', 'nobody']) {
      await rejectsWith(
        verifyHistoricalWrap(list, id, account.historicalRecord),
        'context-mismatch'
      );
    }
    await rejectsWith(
      verifyHistoricalWrap(
        list,
        'passkey_b',
        concatBytes(Uint8Array.of(2), account.historicalRecord.subarray(1))
      ),
      'malformed'
    );
    const unswitched = await account.verify(account.chain.slice(0, 2));
    await rejectsWith(
      verifyHistoricalWrap(unswitched, 'passkey_b', account.historicalRecord),
      'context-mismatch'
    );
  });
});

describe('post-quantum public-key records', () => {
  it('round-trips and checks a fetched key against the certified hash', async () => {
    const { dev0 } = account;
    for (const [algorithm, key, hash] of [
      ['ML-DSA-65', dev0.mlDsa.publicKey, dev0.pq.mlDsaKeyHash],
      ['ML-KEM-768', dev0.mlKem.publicKey, dev0.pq.mlKemKeyHash]
    ] as const) {
      const record = encodePqPublicKeyRecord(algorithm, key);
      expect(toHex(record.subarray(0, 5))).toBe(
        `4f5a5101${algorithm === 'ML-DSA-65' ? '01' : '02'}`
      );
      expect(
        await verifyPqPublicKeyRecord(record, { algorithm, keyHash: hash })
      ).toEqual(key);
      await rejectsWith(
        verifyPqPublicKeyRecord(record, {
          algorithm,
          keyHash: systemRandom(32)
        }),
        'context-mismatch'
      );
      await rejectsWith(
        verifyPqPublicKeyRecord(record.subarray(0, -1), {
          algorithm,
          keyHash: hash
        }),
        'malformed'
      );
      await rejectsWith(
        verifyPqPublicKeyRecord(concatBytes(record, Uint8Array.of(0)), {
          algorithm,
          keyHash: hash
        }),
        'malformed'
      );
      const future = copyBytes(record);
      future[3] = 2;
      await rejectsWith(
        verifyPqPublicKeyRecord(future, { algorithm, keyHash: hash }),
        'unsupported-version'
      );
    }
    // An ML-KEM key served where the ML-DSA key is certified.
    await rejectsWith(
      verifyPqPublicKeyRecord(
        encodePqPublicKeyRecord('ML-KEM-768', dev0.mlKem.publicKey),
        { algorithm: 'ML-DSA-65', keyHash: dev0.pq.mlDsaKeyHash }
      ),
      'context-mismatch'
    );
  });

  it('refuses an ML-KEM key that fails the FIPS 203 modulus check', async () => {
    const key = copyBytes(account.dev0.mlKem.publicKey);
    // The first coefficient becomes 0xfff, at least q.
    key[0] = 0xff;
    key[1] = key[1]! | 0x0f;
    throwsWith(
      () => encodePqPublicKeyRecord('ML-KEM-768', key),
      'invalid-argument'
    );
    const record = concatBytes(Uint8Array.of(0x4f, 0x5a, 0x51, 1, 2), key);
    await rejectsWith(
      verifyPqPublicKeyRecord(record, {
        algorithm: 'ML-KEM-768',
        keyHash: account.dev0.pq.mlKemKeyHash
      }),
      'malformed'
    );
    await rejectsWith(pqPublicKeyHash('ML-KEM-768', key), 'invalid-argument');
  });

  it('hashes all four device keys into pk_new version 2', async () => {
    const { dev0 } = account;
    const keys = {
      signingKey: dev0.listed.signingKey,
      unlockKey: dev0.listed.unlockKey,
      mlDsaPublicKey: dev0.mlDsa.publicKey,
      mlKemPublicKey: dev0.mlKem.publicKey
    };
    const v2 = await deviceKeysHashV2(keys);
    expect(v2).not.toEqual(
      await deviceKeysHash(dev0.listed.signingKey, dev0.listed.unlockKey)
    );
    expect(
      await deviceKeysHashV2({
        ...keys,
        mlKemPublicKey: account.dev1.mlKem.publicKey
      })
    ).not.toEqual(v2);
    expect(
      await deviceKeysHashV2({
        ...keys,
        mlDsaPublicKey: account.dev1.mlDsa.publicKey
      })
    ).not.toEqual(v2);
  });
});

describe('PQ key announcement', () => {
  async function announce(device: Account['dev0'], signer = device) {
    return signPqKeyAnnouncement(signer.signing.privateKey, {
      userId: USER,
      identityKeyHash: account.identityKeyHash,
      deviceId: device.listed.deviceId,
      signingKeyHash: device.signingKeyHash,
      mlDsaKeyHash: device.pq.mlDsaKeyHash,
      mlKemKeyHash: device.pq.mlKemKeyHash,
      issuedAt: T0 + 1
    });
  }

  it('is signed by the device key and accepted only before the floor', async () => {
    const before = await account.verify(account.chain.slice(0, 2));
    const signed = await announce(account.dev0);
    expect(signed.signature[0]).toBe(1);
    expect(decodePqKeyAnnouncement(signed.statement)).toMatchObject({
      deviceId: 'dev_0'
    });
    await expect(
      verifyPqKeyAnnouncement(signed, before)
    ).resolves.toMatchObject({
      mlDsaKeyHash: account.dev0.pq.mlDsaKeyHash,
      mlKemKeyHash: account.dev0.pq.mlKemKeyHash
    });
    await rejectsWith(
      verifyPqKeyAnnouncement(signed, list),
      'context-mismatch'
    );
    // Signed by another device's key.
    await rejectsWith(
      verifyPqKeyAnnouncement(
        await announce(account.dev0, account.dev1),
        before
      ),
      'authentication-failed'
    );
    // A device the list does not hold, and another identity.
    await rejectsWith(
      verifyPqKeyAnnouncement(await announce(account.dev3), before),
      'context-mismatch'
    );
    const otherIdentity = await signPqKeyAnnouncement(
      account.dev0.signing.privateKey,
      {
        ...decodePqKeyAnnouncement(signed.statement),
        identityKeyHash: systemRandom(32)
      }
    );
    await rejectsWith(
      verifyPqKeyAnnouncement(otherIdentity, before),
      'context-mismatch'
    );
    throwsWith(
      () =>
        encodePqKeyAnnouncement({
          ...decodePqKeyAnnouncement(signed.statement),
          mlKemKeyHash: account.dev0.pq.mlDsaKeyHash
        }),
      'invalid-argument'
    );
  });
});

describe('identity transition under the floor rule', () => {
  async function transition(
    overrides: Partial<HybridIdentityTransition> = {}
  ): Promise<HybridIdentityTransition> {
    const next = await generateSigningKeyPair(false);
    return {
      userId: USER,
      oldIdentityKeyHash: account.identityKeyHash,
      newIdentityKey: await exportPublicKey(next.publicKey),
      newGenesisHash: systemRandom(32),
      signer: 'identity',
      signerKeyHash: account.identityKeyHash,
      signedAt: T0 + 20,
      newIdentityMlDsaKeyHash: systemRandom(32),
      signerMlDsaKeyHash: account.identityMlDsaKeyHash,
      ...overrides
    };
  }
  const identityKeys = () => ({
    ecdsaPublicKey: account.identityRaw,
    mlDsaPublicKey: account.identityMlDsa.publicKey
  });

  it('accepts version 2 by the identity pair or a device pair after the floor', async () => {
    const value = await transition();
    const signed = await signHybridIdentityTransition(
      account.identitySigner,
      value
    );
    expect(decodeHybridIdentityTransition(signed.statement)).toEqual(value);
    await expect(
      verifyIdentityTransitionForFloor(signed, identityKeys(), list.marker)
    ).resolves.toEqual(value);
    const byDevice = await transition({
      signer: 'device',
      signerKeyHash: account.dev0.signingKeyHash,
      signerMlDsaKeyHash: account.dev0.pq.mlDsaKeyHash
    });
    await expect(
      verifyIdentityTransitionForFloor(
        await signHybridIdentityTransition(account.dev0.signer, byDevice),
        {
          ecdsaPublicKey: account.dev0.listed.signingKey,
          mlDsaPublicKey: account.dev0.mlDsa.publicKey
        },
        list.marker
      )
    ).resolves.toEqual(byDevice);
  });

  it('refuses version 1 after the floor and version 2 without one', async () => {
    const value = await transition();
    const classical = await signIdentityTransition(
      account.identity.privateKey,
      {
        userId: value.userId,
        oldIdentityKeyHash: value.oldIdentityKeyHash,
        newIdentityKey: value.newIdentityKey,
        newGenesisHash: value.newGenesisHash,
        signer: value.signer,
        signerKeyHash: value.signerKeyHash,
        signedAt: value.signedAt
      }
    );
    await expect(
      verifyIdentityTransitionForFloor(classical, identityKeys(), null)
    ).resolves.toMatchObject({ signer: 'identity' });
    await rejectsWith(
      verifyIdentityTransitionForFloor(classical, identityKeys(), list.marker),
      'authentication-failed'
    );
    const hybrid = await signHybridIdentityTransition(
      account.identitySigner,
      value
    );
    await rejectsWith(
      verifyIdentityTransitionForFloor(hybrid, identityKeys(), null),
      'context-mismatch'
    );
    // The hybrid statement with its ECDSA half alone as a version 1 signature.
    await rejectsWith(
      verifyIdentityTransitionForFloor(
        {
          statement: hybrid.statement,
          signature: concatBytes(
            Uint8Array.of(1),
            hybrid.signature.subarray(1, 65)
          )
        },
        identityKeys(),
        list.marker
      ),
      'unsupported-version'
    );
  });

  it('refuses a wrong signer pair', async () => {
    // An identity signer that names a device's ML-DSA key.
    const value = await transition({
      signerMlDsaKeyHash: account.dev0.pq.mlDsaKeyHash
    });
    await rejectsWith(
      verifyIdentityTransitionForFloor(
        await signHybridIdentityTransition(
          { ...account.identitySigner, mlDsaSeed: account.dev0.mlDsa.seed },
          value
        ),
        { ...identityKeys(), mlDsaPublicKey: account.dev0.mlDsa.publicKey },
        list.marker
      ),
      'context-mismatch'
    );
    // Keys other than the ones the statement names.
    const signed = await signHybridIdentityTransition(
      account.identitySigner,
      await transition()
    );
    await rejectsWith(
      verifyIdentityTransitionForFloor(
        signed,
        { ...identityKeys(), mlDsaPublicKey: account.dev0.mlDsa.publicKey },
        list.marker
      ),
      'context-mismatch'
    );
    await rejectsWith(
      verifyIdentityTransitionForFloor(
        signed,
        { ecdsaPublicKey: account.identityRaw },
        list.marker
      ),
      'invalid-argument'
    );
    // Another account's marker.
    await rejectsWith(
      verifyIdentityTransitionForFloor(signed, identityKeys(), {
        ...list.marker!,
        identityKeyHash: systemRandom(32)
      }),
      'context-mismatch'
    );
    // A signature that does not verify.
    const altered = copyBytes(signed.signature);
    altered[200]! ^= 1;
    await rejectsWith(
      verifyIdentityTransitionForFloor(
        { statement: signed.statement, signature: altered },
        identityKeys(),
        list.marker
      ),
      'authentication-failed'
    );
  });
});

describe('device approval grant under the floor rule', () => {
  async function grant(
    overrides: Partial<HybridDeviceApprovalGrant> = {}
  ): Promise<HybridDeviceApprovalGrant> {
    const approved = await testDevice('dev_new');
    return {
      userId: USER,
      deviceKeysHash: await deviceKeysHashV2({
        signingKey: approved.listed.signingKey,
        unlockKey: approved.listed.unlockKey,
        mlDsaPublicKey: approved.mlDsa.publicKey,
        mlKemPublicKey: approved.mlKem.publicKey
      }),
      deviceId: 'dev_new',
      identityKeyHash: account.identityKeyHash,
      headSequence: 4,
      headHash: account.hashes[4]!,
      certified: true,
      approverKeyHash: account.dev0.signingKeyHash,
      issuedAt: T0 + 30,
      contacts: { head: account.contactsHead, confirmed: true },
      floor: {
        sequence: 2,
        entryHash: account.hashes[2]!,
        identityMlDsaKeyHash: account.identityMlDsaKeyHash
      },
      approverMlDsaKeyHash: account.dev0.pq.mlDsaKeyHash,
      ...overrides
    };
  }
  const approverKeys = () => ({
    ecdsaPublicKey: account.dev0.listed.signingKey,
    mlDsaPublicKey: account.dev0.mlDsa.publicKey
  });

  const hybridExchange = (
    value: { deviceKeysHash: Uint8Array },
    marker: PqFloorMarker | null = null
  ) => ({
    marker,
    exchange: 'hybrid' as const,
    deviceKeysHash: value.deviceKeysHash
  });
  const classicalExchange = (
    deviceKeysHash: Uint8Array,
    marker: PqFloorMarker | null = null
  ) => ({ marker, exchange: 'classical' as const, deviceKeysHash });

  it('is hybrid signed by the approving device and carries the floor', async () => {
    const value = await grant();
    const signed = await signHybridDeviceApprovalGrant(
      account.dev0.signer,
      value
    );
    expect(signed.statement[3]).toBe(3);
    expect(decodeHybridDeviceApprovalGrant(signed.statement)).toEqual(value);
    const verified = (await verifyDeviceApprovalGrantForFloor(
      signed,
      approverKeys(),
      hybridExchange(value)
    )) as HybridDeviceApprovalGrant;
    expect(pqFloorMarkerFromGrant(verified)).toEqual(list.marker);
    // A returning device with the same marker accepts it too.
    await expect(
      verifyDeviceApprovalGrantForFloor(
        signed,
        approverKeys(),
        hybridExchange(value, list.marker)
      )
    ).resolves.toEqual(value);
    // The approver it names is a certified device of the head it names.
    expect(
      certifiedPqDevice(list, verified.approverKeyHash).pq.mlDsaKeyHash
    ).toEqual(verified.approverMlDsaKeyHash);
  });

  it('takes only the grant version of the approval exchange, even with no marker', async () => {
    const value = await grant();
    const { floor: _f, approverMlDsaKeyHash: _a, ...v2 } = value;
    // An attacker holding only the approver's ECDSA key answers a hybrid
    // exchange with a classical grant naming the same four-key pk_new and
    // a pre-floor head. A fresh receiver has no marker, and still refuses.
    const downgraded = await signDeviceApprovalGrant(
      account.dev0.signing.privateKey,
      { ...v2, headSequence: 1, headHash: account.hashes[1]! }
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        downgraded,
        approverKeys(),
        hybridExchange(value)
      ),
      'authentication-failed'
    );
    // A hybrid grant does not answer a classical exchange.
    const hybrid = await signHybridDeviceApprovalGrant(
      account.dev0.signer,
      value
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        hybrid,
        approverKeys(),
        classicalExchange(value.deviceKeysHash)
      ),
      'context-mismatch'
    );
    // Either version must name the exchange's pk_new.
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(hybrid, approverKeys(), {
        ...hybridExchange(value),
        deviceKeysHash: systemRandom(32)
      }),
      'context-mismatch'
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        downgraded,
        approverKeys(),
        classicalExchange(systemRandom(32))
      ),
      'context-mismatch'
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(hybrid, approverKeys(), {
        marker: null,
        exchange: 'quantum' as 'hybrid',
        deviceKeysHash: value.deviceKeysHash
      }),
      'invalid-argument'
    );
  });

  it('refuses a classical grant after the floor, another floor and the identity as signer', async () => {
    const value = await grant();
    const { floor: _f, approverMlDsaKeyHash: _a, ...v2 } = value;
    const pkNew = systemRandom(32);
    const classical = await signDeviceApprovalGrant(
      account.dev0.signing.privateKey,
      { ...v2, deviceKeysHash: pkNew }
    );
    await expect(
      verifyDeviceApprovalGrantForFloor(
        classical,
        approverKeys(),
        classicalExchange(pkNew)
      )
    ).resolves.toMatchObject({ deviceId: 'dev_new' });
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        classical,
        approverKeys(),
        classicalExchange(pkNew, list.marker)
      ),
      'authentication-failed'
    );
    const elsewhere = await signHybridDeviceApprovalGrant(account.dev0.signer, {
      ...value,
      floor: { ...value.floor, entryHash: systemRandom(32) }
    });
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        elsewhere,
        approverKeys(),
        hybridExchange(value, list.marker)
      ),
      'chain-broken'
    );
    // Signed by the identity pair instead of the approving device.
    const byIdentity = await signHybridDeviceApprovalGrant(
      account.identitySigner,
      value
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        byIdentity,
        {
          ecdsaPublicKey: account.identityRaw,
          mlDsaPublicKey: account.identityMlDsa.publicKey
        },
        hybridExchange(value)
      ),
      'context-mismatch'
    );
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        byIdentity,
        approverKeys(),
        hybridExchange(value)
      ),
      'authentication-failed'
    );
    // The approver's ML-DSA half from another device.
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        await signHybridDeviceApprovalGrant(account.dev0.signer, value),
        { ...approverKeys(), mlDsaPublicKey: account.dev3.mlDsa.publicKey },
        hybridExchange(value)
      ),
      'context-mismatch'
    );
    // A floor after the head the grant names.
    throwsWith(
      () =>
        encodeHybridDeviceApprovalGrant({
          ...value,
          headSequence: 1
        }),
      'invalid-argument'
    );
  });

  it('refuses a pending device as approver', async () => {
    const atRemoval = await account.verify(account.chain.slice(0, 4));
    // dev_2 was pending at entry 3: it has no certified ML-DSA key to sign
    // with, and its classical grant is refused by a marked receiver.
    throwsWith(
      () => certifiedPqDevice(atRemoval, account.dev2.signingKeyHash),
      'context-mismatch'
    );
    const {
      floor: _f,
      approverMlDsaKeyHash: _a,
      ...v2
    } = await grant({
      approverKeyHash: account.dev2.signingKeyHash,
      headSequence: 3,
      headHash: account.hashes[3]!
    });
    await rejectsWith(
      verifyDeviceApprovalGrantForFloor(
        await signDeviceApprovalGrant(account.dev2.signing.privateKey, v2),
        { ecdsaPublicKey: account.dev2.listed.signingKey },
        classicalExchange(v2.deviceKeysHash, atRemoval.marker)
      ),
      'authentication-failed'
    );
  });
});

describe('revocation cutoffs under the floor rule', () => {
  function cutoffs(entrySequence: number): RevocationCutoffs {
    return {
      userId: USER,
      generation: 1,
      entrySequence,
      entryHash: account.hashes[entrySequence]!,
      issuedAt: T0 + 40,
      cutoffs: [{ projectId: 'project_1', cutoffEpoch: 7 }]
    };
  }

  it('accepts version 1 only for a removal before the floor', async () => {
    const before = await signRevocationCutoffs(
      account.identity.privateKey,
      cutoffs(1)
    );
    await expect(
      verifyRevocationCutoffsForFloor(before, list, { generation: 1 })
    ).resolves.toMatchObject({ entrySequence: 1 });
    const after = await signRevocationCutoffs(
      account.identity.privateKey,
      cutoffs(3)
    );
    await rejectsWith(
      verifyRevocationCutoffsForFloor(after, list, { generation: 1 }),
      'authentication-failed'
    );
  });

  it('accepts a hybrid signature by the identity pair once switched', async () => {
    for (const sequence of [1, 3]) {
      const signed = await signHybridRevocationCutoffs(
        account.identitySigner,
        cutoffs(sequence)
      );
      // The statement bytes are version 1's; only the signature changes.
      expect(signed.statement).toEqual(
        (
          await signRevocationCutoffs(
            account.identity.privateKey,
            cutoffs(sequence)
          )
        ).statement
      );
      await expect(
        verifyRevocationCutoffsForFloor(signed, list, { generation: 1 })
      ).resolves.toMatchObject({ entrySequence: sequence });
    }
    const signed = await signHybridRevocationCutoffs(
      account.identitySigner,
      cutoffs(3)
    );
    await rejectsWith(
      verifyRevocationCutoffsForFloor(signed, list, { generation: 2 }),
      'context-mismatch'
    );
    const unswitched = await account.verify(account.chain.slice(0, 2));
    await rejectsWith(
      verifyRevocationCutoffsForFloor(
        await signHybridRevocationCutoffs(account.identitySigner, cutoffs(1)),
        unswitched,
        { generation: 1 }
      ),
      'context-mismatch'
    );
    // A device pair is not the identity pair.
    await rejectsWith(
      verifyRevocationCutoffsForFloor(
        await signHybridRevocationCutoffs(account.dev0.signer, cutoffs(3)),
        list,
        { generation: 1 }
      ),
      'authentication-failed'
    );
    // The stripped ML-DSA half.
    await rejectsWith(
      verifyRevocationCutoffsForFloor(
        {
          statement: signed.statement,
          signature: signed.signature.subarray(0, 65)
        },
        list,
        { generation: 1 }
      ),
      'malformed'
    );
  });
});

// The classical encoder refuses a version 4 entry rather than drop its
// post-quantum fields and floor, so no version 1 path can sign one.
it('keeps version 4 entries out of the classical encoder', async () => {
  const floor = account.entries[2] as PqDeviceListEntry;
  throwsWith(() => encodeDeviceListEntry(floor), 'invalid-argument');
  await rejectsWith(
    signDeviceListEntry(account.identity.privateKey, floor),
    'invalid-argument'
  );
});
