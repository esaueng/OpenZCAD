/**
 * Every guarded entry point, locked at every primitive it starts (#2618):
 * the operation rejects with the lock error and starts nothing after the
 * lock, wherever it lands. `everyLockPoint` counts WebCrypto, ML-KEM,
 * ML-DSA and host-key calls, so a primitive added later without the guard
 * fails here without a test of its own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { nextContactsEntry, sealContactsEntry } from './contacts';
import { sealContactsEntriesHybrid } from './contacts-hybrid';
import { accountKeyCommitment, publicKeyOfPrivateKey } from './devices';
import { publicKeyHash } from './codes';
import {
  encodePqPublicKeyRecord,
  historicalWrapHash,
  pqPublicKeyHash,
  verifyPqPublicKeyRecord
} from './devices-pq';
import type {
  ExternalAgreementKey,
  ExternalDecapsulationKey,
  ExternalMlDsaSigningKey,
  ExternalSigningKey
} from './external-keys';
import { signHybrid, type HybridSigningKey } from './hybrid-signature';
import {
  exportPrivateKey,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair
} from './keys';
import { generateMlDsa65KeyPair, mlDsa65, mlDsa65PublicKey } from './ml-dsa';
import { generateMlKem768KeyPair, mlKem768, mlKem768PublicKey } from './ml-kem';
import {
  checkHistoricalAccountKey,
  unwrapUnlockTargetKeyV2,
  wrapUnlockTargetKeyV2,
  type UnlockTargetKeyV2Context
} from './pq-account';
import type { GuardOptions } from './primitives';
import { openSealedKeyV2, sealKeyV2, type SealV2Recipient } from './seal-v2';
import { everyLockPoint, patternBytes } from './test-support';
import {
  openSealedKey,
  sealKey,
  unwrapKey,
  wrapKey,
  type SealContext,
  type WrapContext
} from './wrap';

class Locked extends Error {}

/** The operation's guard: throws once `lock` ran. */
function lockable() {
  let locked = false;
  return {
    guard: {
      assertActive: () => {
        if (locked) throw new Locked('The encryption session ended.');
      }
    } satisfies GuardOptions,
    lock: () => {
      locked = true;
    },
    reset: () => {
      locked = false;
    },
    isLockError: (error: unknown) => error instanceof Locked
  };
}

// The primitives' own implementations, captured before any run counts them:
// a host key computes with these, as the native host would outside script.
const subtle = crypto.subtle;
const hostDeriveBits = subtle.deriveBits.bind(subtle);
const hostImportKey = subtle.importKey.bind(subtle);
const hostSign = subtle.sign.bind(subtle);
const hostDecapsulate = mlKem768.decapsulate.bind(mlKem768);
const hostMlDsaSign = mlDsa65.sign.bind(mlDsa65);

const ACCOUNT_KEY = patternBytes(32, 0x40);
const PARENT_KEY = patternBytes(32, 0x10);
const SECRET = patternBytes(32, 0x70);
const SEAL_V2: SealContext & { purpose: 'account-key' } = {
  purpose: 'account-key',
  userId: 'user-1',
  method: 'device',
  unlockId: 'device-a'
};
const SEAL_V1: SealContext = {
  purpose: 'project-key',
  userId: 'member-1',
  projectId: 'project-a',
  keyEpoch: 4
};
const KW: WrapContext = {
  purpose: 'version-key',
  projectId: 'project-a',
  keyEpoch: 2,
  kind: 'document',
  versionId: '7'
};
const GCM: WrapContext = {
  purpose: 'encryption-private-key',
  userId: 'user-1',
  keyId: 'k1'
};
const V2_TARGET: UnlockTargetKeyV2Context = {
  purpose: 'unlock-target-key',
  version: 2,
  userId: 'user-1',
  method: 'passkey-prf',
  unlockId: 'cred-1',
  identityKeyHash: '10'.repeat(32),
  identityMlDsaKeyHash: '30'.repeat(32),
  floorEntryHash: '50'.repeat(32)
};
const ALICE = 'user_alice';

interface Fixture {
  recipient: SealV2Recipient & {
    ecdhPublicKey: Uint8Array;
    mlKemSeed: Uint8Array;
  };
  hostRecipient: SealV2Recipient;
  decapsulation: ExternalDecapsulationKey;
  sealedV2: Uint8Array;
  sealedV1: Uint8Array;
  ecdh: CryptoKeyPair;
  agreement: ExternalAgreementKey;
  ecdhPkcs8: Uint8Array;
  ecdsaPkcs8: Uint8Array;
  wrappedKw: Uint8Array;
  wrappedGcm: Uint8Array;
  wrappedTarget: Uint8Array;
  signer: HybridSigningKey;
  hostSigner: HybridSigningKey;
  hostKeys: readonly (readonly [object, readonly string[]])[];
  mlKemRecord: Uint8Array;
  mlKemKeyHash: Uint8Array;
  commitment: Uint8Array;
}

let f: Fixture;

beforeAll(async () => {
  const ecdh = await generateEncryptionKeyPair();
  const mlKem = await generateMlKem768KeyPair();
  const recipient = {
    ecdhPrivateKey: ecdh.privateKey,
    ecdhPublicKey: await exportPublicKey(ecdh.publicKey),
    mlKemSeed: mlKem.seed,
    mlKemPublicKey: mlKem.publicKey
  };
  const decapsulation: ExternalDecapsulationKey = {
    external: 'ml-kem-768',
    publicKey: mlKem.publicKey,
    decapsulate: (ciphertext) => hostDecapsulate(ciphertext, mlKem.seed)
  };
  const agreement: ExternalAgreementKey = {
    external: 'ecdh-p256',
    deriveBits: async (peer) =>
      new Uint8Array(
        await hostDeriveBits(
          {
            name: 'ECDH',
            public: await hostImportKey(
              'raw',
              new Uint8Array(peer),
              { name: 'ECDH', namedCurve: 'P-256' },
              false,
              []
            )
          },
          ecdh.privateKey,
          256
        )
      )
  };
  const ecdsa = await generateSigningKeyPair();
  const mlDsa = await generateMlDsa65KeyPair();
  const hostEcdsa: ExternalSigningKey = {
    external: 'ecdsa-p256-sha256',
    sign: async (message) =>
      new Uint8Array(
        await hostSign(
          { name: 'ECDSA', hash: 'SHA-256' },
          ecdsa.privateKey,
          new Uint8Array(message)
        )
      )
  };
  const hostMlDsa: ExternalMlDsaSigningKey = {
    external: 'ml-dsa-65',
    publicKey: mlDsa.publicKey,
    sign: (message, context) =>
      hostMlDsaSign(mlDsa.seed, message, context, patternBytes(32, 0x99))
  };
  f = {
    recipient,
    hostRecipient: {
      ...recipient,
      ecdhPrivateKey: agreement,
      mlKemSeed: decapsulation
    },
    decapsulation,
    sealedV2: await sealKeyV2(recipient, ACCOUNT_KEY, SEAL_V2),
    sealedV1: await sealKey(recipient.ecdhPublicKey, SECRET, SEAL_V1),
    ecdh,
    agreement,
    ecdhPkcs8: await exportPrivateKey(ecdh.privateKey),
    ecdsaPkcs8: await exportPrivateKey(ecdsa.privateKey),
    wrappedKw: await wrapKey(PARENT_KEY, SECRET, KW),
    wrappedGcm: await wrapKey(
      PARENT_KEY,
      await exportPrivateKey(ecdh.privateKey),
      GCM
    ),
    wrappedTarget: await wrapUnlockTargetKeyV2(
      PARENT_KEY,
      {
        ecdhPrivateKey: await exportPrivateKey(ecdh.privateKey),
        mlKemSeed: mlKem.seed
      },
      V2_TARGET
    ),
    signer: { ecdsaPrivateKey: ecdsa.privateKey, mlDsaSeed: mlDsa.seed },
    hostSigner: { ecdsaPrivateKey: hostEcdsa, mlDsaSeed: hostMlDsa },
    hostKeys: [
      [decapsulation, ['decapsulate']],
      [agreement, ['deriveBits']],
      [hostEcdsa, ['sign']],
      [hostMlDsa, ['sign']]
    ],
    mlKemRecord: encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey),
    mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey),
    commitment: await accountKeyCommitment(ACCOUNT_KEY)
  };
});

const contactEntries = () => {
  const first = nextContactsEntry(null, ALICE, {
    issuedAt: 1_760_000_000_000,
    action: 'verify',
    contactUserId: 'user_bob',
    identityKeyHash: patternBytes(32, 0x10),
    deviceListHead: { sequence: 0, entryHash: patternBytes(32, 0x11) }
  });
  const second = nextContactsEntry(
    {
      userId: ALICE,
      head: first,
      headHash: patternBytes(32),
      contacts: new Map()
    } as unknown as Parameters<typeof nextContactsEntry>[0],
    ALICE,
    {
      issuedAt: 1_760_000_000_001,
      action: 'verify',
      contactUserId: 'user_carol',
      identityKeyHash: patternBytes(32, 0x20),
      deviceListHead: { sequence: 0, entryHash: patternBytes(32, 0x21) }
    }
  );
  return [first, second];
};

type EntryPoint = readonly [
  name: string,
  run: (guard: GuardOptions) => Promise<unknown>,
  primitives: number
];

/**
 * Each entry point with the number of primitives an unlocked run starts:
 * the lock lands at every N from 0 to that number.
 */
const ENTRY_POINTS: readonly EntryPoint[] = [
  [
    'openSealedKeyV2 (seed)',
    (g) => openSealedKeyV2(f.recipient, f.sealedV2, SEAL_V2, g),
    9
  ],
  [
    'openSealedKeyV2 (host keys)',
    (g) => openSealedKeyV2(f.hostRecipient, f.sealedV2, SEAL_V2, g),
    8
  ],
  ['sealKeyV2', (g) => sealKeyV2(f.recipient, ACCOUNT_KEY, SEAL_V2, g), 9],
  ['unwrapKey (AES-KW)', (g) => unwrapKey(PARENT_KEY, f.wrappedKw, KW, g), 5],
  [
    'unwrapKey (AES-GCM)',
    (g) => unwrapKey(PARENT_KEY, f.wrappedGcm, GCM, g),
    3
  ],
  ['wrapKey (AES-KW)', (g) => wrapKey(PARENT_KEY, SECRET, KW, g), 4],
  ['wrapKey (AES-GCM)', (g) => wrapKey(PARENT_KEY, f.ecdhPkcs8, GCM, g), 3],
  [
    'unwrapUnlockTargetKeyV2',
    (g) => unwrapUnlockTargetKeyV2(PARENT_KEY, f.wrappedTarget, V2_TARGET, g),
    3
  ],
  [
    'wrapUnlockTargetKeyV2',
    (g) =>
      wrapUnlockTargetKeyV2(
        PARENT_KEY,
        { ecdhPrivateKey: f.ecdhPkcs8, mlKemSeed: f.recipient.mlKemSeed },
        V2_TARGET,
        g
      ),
    3
  ],
  [
    'openSealedKey (Seal 1)',
    (g) =>
      openSealedKey(
        { privateKey: f.ecdh.privateKey, publicKey: f.recipient.ecdhPublicKey },
        f.sealedV1,
        SEAL_V1,
        g
      ),
    6
  ],
  [
    'openSealedKey (Seal 1, host key)',
    (g) =>
      openSealedKey(
        { privateKey: f.agreement, publicKey: f.recipient.ecdhPublicKey },
        f.sealedV1,
        SEAL_V1,
        g
      ),
    6
  ],
  [
    'sealKey (Seal 1)',
    (g) => sealKey(f.recipient.ecdhPublicKey, SECRET, SEAL_V1, g),
    7
  ],
  [
    'sealContactsEntry',
    (g) =>
      sealContactsEntry(ACCOUNT_KEY, {
        userId: ALICE,
        accountKeySequence: 0,
        previous: null,
        entry: contactEntries()[0]!,
        ...g
      }),
    3
  ],
  [
    'sealContactsEntriesHybrid',
    (g) =>
      sealContactsEntriesHybrid({ ...f.signer, ...g }, ACCOUNT_KEY, {
        userId: ALICE,
        accountKeySequence: 0,
        previous: null,
        entries: contactEntries()
      }),
    12
  ],
  [
    'signHybrid (seed)',
    (g) => signHybrid('device list', SECRET, { ...f.signer, ...g }),
    2
  ],
  [
    'signHybrid (host keys)',
    (g) => signHybrid('device list', SECRET, { ...f.hostSigner, ...g }),
    3
  ],
  [
    'publicKeyOfPrivateKey',
    (g) => publicKeyOfPrivateKey(f.ecdsaPkcs8, 'ECDSA', g),
    2
  ],
  [
    'publicKeyHash',
    (g) =>
      publicKeyHash([f.recipient.ecdhPublicKey, f.recipient.ecdhPublicKey], g),
    3
  ],
  [
    'checkHistoricalAccountKey',
    (g) => checkHistoricalAccountKey(ACCOUNT_KEY, f.commitment, g),
    1
  ],
  ['mlKem768PublicKey', (g) => mlKem768PublicKey(f.recipient.mlKemSeed, g), 1],
  ['generateMlKem768KeyPair', (g) => generateMlKem768KeyPair(g), 1],
  ['mlDsa65PublicKey', (g) => mlDsa65PublicKey(patternBytes(32, 0x33), g), 1],
  [
    'verifyPqPublicKeyRecord',
    (g) =>
      verifyPqPublicKeyRecord(
        f.mlKemRecord,
        { algorithm: 'ML-KEM-768', keyHash: f.mlKemKeyHash },
        g
      ),
    1
  ],
  ['historicalWrapHash', (g) => historicalWrapHash(f.sealedV1, g), 1]
];

describe('a lock at every primitive of a guarded operation (#2618)', () => {
  it.each(ENTRY_POINTS)(
    '%s rejects and starts nothing after the lock',
    async (_name, run, primitives) => {
      const lock = lockable();
      const report = await everyLockPoint({
        ...lock,
        run: () => run(lock.guard),
        hosts: f.hostKeys
      });
      expect(report.primitives).toHaveLength(primitives);
    }
  );

  it('fails for a primitive started without the guard', async () => {
    // The check itself: `wrapKey` without its guard keeps going.
    const lock = lockable();
    await expect(
      everyLockPoint({
        ...lock,
        run: () => wrapKey(PARENT_KEY, SECRET, KW)
      })
    ).rejects.toThrow(/let the operation finish/);
  });
});
