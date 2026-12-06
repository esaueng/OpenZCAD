import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { copyBytes, snapshotBytes, type Bytes } from './bytes';
import { E2eeError } from './errors';
import { primitivesFor, systemRandom, type GuardOptions } from './primitives';

/** ML-KEM-768 (FIPS 203) encapsulation key. */
export const ML_KEM_768_PUBLIC_KEY_BYTES = 1184;
/** ML-KEM-768 ciphertext. */
export const ML_KEM_768_CIPHERTEXT_BYTES = 1088;
/** ML-KEM-768 shared secret. */
export const ML_KEM_768_SHARED_SECRET_BYTES = 32;
/**
 * The private key as stored: the 64-byte seed `d ‖ z` of FIPS 203
 * `ML-KEM.KeyGen_internal`, from which the decapsulation key is expanded
 * whenever it is needed.
 */
export const ML_KEM_768_SEED_BYTES = 64;
/** The message randomness `m` of FIPS 203 `ML-KEM.Encaps_internal`. */
export const ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES = 32;

const ML_KEM_768_POLYNOMIAL_BYTES = 384 * 3;
const ML_KEM_Q = 3329;

/**
 * FIPS 203 §7.2 encapsulation-key check. Each three-byte group encodes two
 * 12-bit polynomial coefficients, both below q. The trailing 32-byte
 * public matrix seed is unrestricted.
 */
export function isCanonicalMlKem768PublicKey(key: Uint8Array): boolean {
  if (key.byteLength !== ML_KEM_768_PUBLIC_KEY_BYTES) return false;
  for (let i = 0; i < ML_KEM_768_POLYNOMIAL_BYTES; i += 3) {
    const first = key[i]! | ((key[i + 1]! & 0x0f) << 8);
    const second = (key[i + 1]! >> 4) | (key[i + 2]! << 4);
    if (first >= ML_KEM_Q || second >= ML_KEM_Q) return false;
  }
  return true;
}

/**
 * @internal The ML-KEM-768 operations Seal 2 uses. Asynchronous so a
 * WebCrypto implementation can replace this one when engines ship ML-KEM;
 * callers validate lengths first, so an implementation sees only
 * well-sized inputs. `keygen` and `encapsulate` take their randomness from
 * the caller, so the same code produces fixed test vectors.
 */
export interface MlKem768 {
  /** `ML-KEM.KeyGen_internal(d, z)` for the 64-byte seed `d ‖ z`. */
  keygen(seed: Uint8Array): Promise<{ readonly publicKey: Bytes }>;
  /** `ML-KEM.Encaps_internal(ek, m)`. Refuses an invalid key (§7.2). */
  encapsulate(
    publicKey: Uint8Array,
    randomness: Uint8Array
  ): Promise<{ readonly ciphertext: Bytes; readonly sharedSecret: Bytes }>;
  /**
   * `ML-KEM.Decaps_internal` with the key the seed expands to. A ciphertext
   * that does not decrypt yields the implicit-rejection secret, not an error.
   */
  decapsulate(ciphertext: Uint8Array, seed: Uint8Array): Promise<Bytes>;
}

/** @internal The `@noble/post-quantum` implementation (pure JavaScript). */
export const mlKem768: MlKem768 = {
  async keygen(seed) {
    const { publicKey, secretKey } = ml_kem768.keygen(seed);
    secretKey.fill(0);
    return { publicKey: copyBytes(publicKey) };
  },
  async encapsulate(publicKey, randomness) {
    let result: { cipherText: Uint8Array; sharedSecret: Uint8Array };
    try {
      result = ml_kem768.encapsulate(publicKey, randomness);
    } catch (cause) {
      // Only the FIPS 203 §7.2 modulus check can fail for a sized key.
      throw new E2eeError(
        'malformed',
        'ML-KEM public key is not a valid ML-KEM-768 encapsulation key',
        { cause }
      );
    }
    const sharedSecret = copyBytes(result.sharedSecret);
    result.sharedSecret.fill(0);
    return { ciphertext: copyBytes(result.cipherText), sharedSecret };
  },
  async decapsulate(ciphertext, seed) {
    const { publicKey, secretKey } = ml_kem768.keygen(seed);
    publicKey.fill(0);
    try {
      const shared = ml_kem768.decapsulate(ciphertext, secretKey);
      try {
        return copyBytes(shared);
      } finally {
        shared.fill(0);
      }
    } finally {
      secretKey.fill(0);
    }
  }
};

/**
 * @internal `mlKem768` under the guard of `options` (see `Primitives`):
 * nothing starts once the operation ended, and a shared secret produced
 * after that is wiped. Without a guard, the plain operations.
 */
export function guardedMlKem768(options?: GuardOptions): MlKem768 {
  const p = primitivesFor(options);
  return {
    keygen: (seed) => p.step(() => mlKem768.keygen(seed)),
    encapsulate: (publicKey, randomness) =>
      p.step(
        () => mlKem768.encapsulate(publicKey, randomness),
        (result) => result.sharedSecret.fill(0)
      ),
    decapsulate: (ciphertext, seed) =>
      p.step(
        () => mlKem768.decapsulate(ciphertext, seed),
        (secret) => secret.fill(0)
      )
  };
}

/**
 * A copy of caller ML-KEM public-key bytes, taken before the first await.
 * The key comes from someone else, so a wrong length or unreduced
 * coefficient is `malformed`.
 */
export function snapshotMlKemPublicKey(value: unknown): Bytes {
  const raw = snapshotBytes(
    value,
    'ML-KEM public key',
    ML_KEM_768_PUBLIC_KEY_BYTES,
    'malformed'
  );
  if (raw.byteLength !== ML_KEM_768_PUBLIC_KEY_BYTES) {
    throw new E2eeError(
      'malformed',
      `An ML-KEM-768 public key is ${ML_KEM_768_PUBLIC_KEY_BYTES} bytes`
    );
  }
  if (!isCanonicalMlKem768PublicKey(raw)) {
    throw new E2eeError(
      'malformed',
      'ML-KEM public key is not a valid ML-KEM-768 encapsulation key'
    );
  }
  return raw;
}

/** A copy of the caller's own 64-byte seed; anything else is their bug. */
export function snapshotMlKemSeed(value: unknown): Bytes {
  const seed = snapshotBytes(value, 'ML-KEM seed', ML_KEM_768_SEED_BYTES);
  if (seed.byteLength !== ML_KEM_768_SEED_BYTES) {
    throw new E2eeError(
      'invalid-argument',
      `An ML-KEM-768 seed is ${ML_KEM_768_SEED_BYTES} bytes`
    );
  }
  return seed;
}

export interface MlKem768KeyPair {
  /**
   * The private key: the 64-byte seed. Keep it as secret as any private
   * key; wrap it under the account key or seal it, like PKCS #8 bytes.
   */
  readonly seed: Bytes;
  /** The 1184-byte encapsulation key, as published. */
  readonly publicKey: Bytes;
}

/**
 * A fresh ML-KEM-768 key pair: the post-quantum half of a Seal 2
 * recipient, beside its P-256 ECDH pair.
 */
export async function generateMlKem768KeyPair(
  options?: GuardOptions
): Promise<MlKem768KeyPair> {
  // No seed is drawn once the operation ended.
  primitivesFor(options).check();
  const seed = systemRandom(ML_KEM_768_SEED_BYTES);
  try {
    return { seed, publicKey: await mlKem768PublicKey(seed, options) };
  } catch (error) {
    seed.fill(0);
    throw error;
  }
}

/** The 1184-byte encapsulation key for a stored 64-byte seed. */
export async function mlKem768PublicKey(
  seed: Uint8Array,
  options?: GuardOptions
): Promise<Bytes> {
  const own = snapshotMlKemSeed(seed);
  try {
    return (await guardedMlKem768(options).keygen(own)).publicKey;
  } finally {
    own.fill(0);
  }
}
