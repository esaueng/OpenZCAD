import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  type ExternalDecapsulationKey,
  type ExternalMlDsaSigningKey
} from '@openzcad/crypto';
import {
  openSealedKeyV2,
  signHybrid,
  verifyHybrid
} from '@openzcad/crypto/post-quantum';
import { E2eeError } from '../packages/crypto/src/errors';
import { exportPublicKey } from '../packages/crypto/src/keys';
import { mlDsa65 } from '../packages/crypto/src/ml-dsa';
import { mlKem768 } from '../packages/crypto/src/ml-kem';
import { sealKeyV2With } from '../packages/crypto/src/seal-v2';

/**
 * The desktop host's post-quantum device keys (`apps/desktop/device-keys`,
 * RustCrypto `ml-kem`/`ml-dsa`) against `@openzcad/crypto` (noble). The
 * Rust test `matches_the_shared_cross_vectors` reads the same file and
 * produces every value below itself, so what the Keychain host returns
 * through the bridge is what these checks accept.
 */
const VECTOR_NAMES = [
  'ml_kem_seed',
  'ml_dsa_seed',
  'ml_kem_public_key',
  'ml_dsa_public_key',
  'encapsulation_randomness',
  'ciphertext',
  'shared_secret',
  'statement',
  'message',
  'context',
  'signing_randomness',
  'signature'
] as const;

type CrossVectors = Record<
  (typeof VECTOR_NAMES)[number],
  Uint8Array<ArrayBuffer>
>;

function crossVectors(): CrossVectors {
  const text = readFileSync(
    new URL(
      '../apps/desktop/device-keys/src/cross_vectors.txt',
      import.meta.url
    ),
    'utf8'
  );
  const hex = new Map<string, string>();
  let name: string | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (line.startsWith('  ') && name !== null)
      hex.set(name, hex.get(name)! + line.trim());
    else {
      name = line.replace(/:$/, '');
      hex.set(name, '');
    }
  }
  expect([...hex.keys()].sort()).toEqual([...VECTOR_NAMES].sort());
  return Object.fromEntries(
    VECTOR_NAMES.map((key) => [
      key,
      Uint8Array.from(Buffer.from(hex.get(key)!, 'hex'))
    ])
  ) as CrossVectors;
}

const v = crossVectors();
const accountKeyContext = {
  purpose: 'account-key',
  userId: 'user_cross_vector',
  method: 'device',
  unlockId: 'dev_cross_vector'
} as const;

/** A native host stand-in that returns the Rust-produced values. */
function rustDecapsulation(): ExternalDecapsulationKey & {
  readonly returned: Uint8Array[];
} {
  const returned: Uint8Array[] = [];
  return {
    external: 'ml-kem-768',
    publicKey: v.ml_kem_public_key,
    returned,
    decapsulate: async (ciphertext) => {
      expect(ciphertext).toEqual(v.ciphertext);
      const secret = v.shared_secret.slice();
      returned.push(secret);
      return secret;
    }
  };
}

function rustMlDsa(): ExternalMlDsaSigningKey {
  return {
    external: 'ml-dsa-65',
    publicKey: v.ml_dsa_public_key,
    sign: async (message, context) => {
      expect(message).toEqual(v.message);
      expect(context).toEqual(v.context);
      return v.signature.slice();
    }
  };
}

describe('desktop post-quantum device key cross vectors', () => {
  it('expands the seeds to the public keys the host returns', async () => {
    expect((await mlKem768.keygen(v.ml_kem_seed)).publicKey).toEqual(
      v.ml_kem_public_key
    );
    expect((await mlDsa65.keygen(v.ml_dsa_seed)).publicKey).toEqual(
      v.ml_dsa_public_key
    );
  });

  it('encapsulates the ciphertext the host decapsulates, to its secret', async () => {
    const encapsulated = await mlKem768.encapsulate(
      v.ml_kem_public_key,
      v.encapsulation_randomness
    );
    expect(encapsulated.ciphertext).toEqual(v.ciphertext);
    expect(encapsulated.sharedSecret).toEqual(v.shared_secret);
    expect(await mlKem768.decapsulate(v.ciphertext, v.ml_kem_seed)).toEqual(
      v.shared_secret
    );
  });

  it("verifies the host's hedged ML-DSA signature and reproduces it", async () => {
    expect(
      await mlDsa65.verify(
        v.ml_dsa_public_key,
        v.message,
        v.signature,
        v.context
      )
    ).toBe(true);
    expect(
      await mlDsa65.sign(
        v.ml_dsa_seed,
        v.message,
        v.context,
        v.signing_randomness
      )
    ).toEqual(v.signature);
    const tampered = v.message.slice();
    tampered[tampered.length - 1]! ^= 1;
    expect(
      await mlDsa65.verify(
        v.ml_dsa_public_key,
        tampered,
        v.signature,
        v.context
      )
    ).toBe(false);
  });

  it('signs a hybrid statement with the host ML-DSA half', async () => {
    const ecdsa = await generateSigningKeyPair();
    const signature = await signHybrid('device approval grant', v.statement, {
      ecdsaPrivateKey: ecdsa.privateKey,
      mlDsaSeed: rustMlDsa()
    });
    expect(signature.subarray(1 + 64)).toEqual(v.signature);
    const keys = {
      ecdsaPublicKey: ecdsa.publicKey,
      mlDsaPublicKey: v.ml_dsa_public_key
    };
    expect(
      await verifyHybrid('device approval grant', v.statement, signature, keys)
    ).toBe(true);
    // The context and label bind the kind: the same bytes do not verify
    // as another statement kind.
    expect(
      await verifyHybrid('device list', v.statement, signature, keys)
    ).toBe(false);
  });

  it('opens a Seal 2 with the host decapsulating, and wipes its secret', async () => {
    const recipient = await generateEncryptionKeyPair();
    const ephemeral = await generateEncryptionKeyPair();
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    const draws = [v.encapsulation_randomness, new Uint8Array(12).fill(7)];
    const sealed = await sealKeyV2With(
      {
        ecdhPublicKey: recipient.publicKey,
        mlKemPublicKey: v.ml_kem_public_key
      },
      accountKey,
      accountKeyContext,
      ephemeral,
      (length) => {
        const next = draws.shift()!;
        expect(next.byteLength).toBe(length);
        return next.slice();
      }
    );
    // The ML-KEM ciphertext follows the version byte and the ephemeral key.
    expect(sealed.subarray(1 + 65, 1 + 65 + 1088)).toEqual(v.ciphertext);
    const host = rustDecapsulation();
    const opened = await openSealedKeyV2(
      {
        ecdhPrivateKey: recipient.privateKey,
        ecdhPublicKey: await exportPublicKey(recipient.publicKey),
        mlKemSeed: host,
        mlKemPublicKey: v.ml_kem_public_key
      },
      sealed,
      accountKeyContext
    );
    expect(opened).toEqual(accountKey);
    expect(host.returned).toHaveLength(1);
    expect(host.returned[0]).toEqual(new Uint8Array(32));
  });

  it('refuses to open a Seal 2 naming another ML-KEM public key', async () => {
    const recipient = await generateEncryptionKeyPair();
    const sealed = await sealKeyV2With(
      {
        ecdhPublicKey: recipient.publicKey,
        mlKemPublicKey: v.ml_kem_public_key
      },
      new Uint8Array(32).fill(1),
      accountKeyContext,
      await generateEncryptionKeyPair(),
      (length) =>
        length === 32 ? v.encapsulation_randomness.slice() : new Uint8Array(12)
    );
    const other = (await mlKem768.keygen(new Uint8Array(64).fill(9))).publicKey;
    const host = rustDecapsulation();
    const refused = await openSealedKeyV2(
      {
        ecdhPrivateKey: recipient.privateKey,
        ecdhPublicKey: recipient.publicKey,
        mlKemSeed: host,
        mlKemPublicKey: other
      },
      sealed,
      accountKeyContext
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(E2eeError);
    // The host key names the vectors' public key: refused before it runs.
    expect((refused as E2eeError).code).toBe('invalid-argument');
    expect(host.returned).toHaveLength(0);
  });
});
