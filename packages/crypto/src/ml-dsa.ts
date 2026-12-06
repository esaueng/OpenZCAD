import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { copyBytes, snapshotBytes, type Bytes } from './bytes';
import { E2eeError } from './errors';
import { primitivesFor, systemRandom, type GuardOptions } from './primitives';

/** ML-DSA-65 (FIPS 204) public key. */
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
/** ML-DSA-65 signature. */
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
/**
 * The private key as stored: the 32-byte seed ξ of FIPS 204
 * `ML-DSA.KeyGen_internal`, from which the signing key is expanded
 * whenever it is needed.
 */
export const ML_DSA_65_SEED_BYTES = 32;
/** The per-signature randomness `rnd` of FIPS 204 `ML-DSA.Sign_internal`. */
export const ML_DSA_65_SIGNING_RANDOMNESS_BYTES = 32;

/**
 * @internal The ML-DSA-65 operations hybrid signatures use. Asynchronous so
 * a WebCrypto implementation can replace this one when engines ship
 * ML-DSA; callers validate lengths first, so an implementation sees only
 * well-sized inputs. `sign` takes its randomness from the caller, so the
 * same code produces fixed test vectors; production passes fresh random
 * bytes (hedged signing), never zeros.
 */
export interface MlDsa65 {
  /** `ML-DSA.KeyGen_internal(ξ)` for the 32-byte seed ξ. */
  keygen(seed: Uint8Array): Promise<{ readonly publicKey: Bytes }>;
  /**
   * `ML-DSA.Sign(sk, M, ctx)` (FIPS 204 Algorithm 2, pure ML-DSA) with the
   * key the seed expands to and `rnd` = `randomness`.
   */
  sign(
    seed: Uint8Array,
    message: Uint8Array,
    context: Uint8Array,
    randomness: Uint8Array
  ): Promise<Bytes>;
  /** `ML-DSA.Verify(pk, M, σ, ctx)` (FIPS 204 Algorithm 3). */
  verify(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
    context: Uint8Array
  ): Promise<boolean>;
}

/** @internal The `@noble/post-quantum` implementation (pure JavaScript). */
export const mlDsa65: MlDsa65 = {
  async keygen(seed) {
    const { publicKey, secretKey } = ml_dsa65.keygen(seed);
    secretKey.fill(0);
    return { publicKey: copyBytes(publicKey) };
  },
  async sign(seed, message, context, randomness) {
    const { publicKey, secretKey } = ml_dsa65.keygen(seed);
    publicKey.fill(0);
    try {
      return copyBytes(
        ml_dsa65.sign(message, secretKey, { context, extraEntropy: randomness })
      );
    } finally {
      secretKey.fill(0);
    }
  },
  async verify(publicKey, message, signature, context) {
    try {
      return ml_dsa65.verify(signature, message, publicKey, { context });
    } catch {
      // A sized key always decodes; anything thrown here is not a valid
      // signature either.
      return false;
    }
  }
};

/**
 * @internal `mlDsa65` under the guard of `options` (see `Primitives`):
 * nothing starts once the operation ended, and a result produced after that
 * never reaches the next step. Without a guard, the plain operations.
 */
export function guardedMlDsa65(options?: GuardOptions): MlDsa65 {
  const p = primitivesFor(options);
  return {
    keygen: (seed) => p.step(() => mlDsa65.keygen(seed)),
    sign: (seed, message, context, randomness) =>
      p.step(() => mlDsa65.sign(seed, message, context, randomness)),
    verify: (publicKey, message, signature, context) =>
      p.step(() => mlDsa65.verify(publicKey, message, signature, context))
  };
}

/**
 * A copy of caller ML-DSA public-key bytes, taken before the first await.
 * The key comes from someone else, so a wrong length is `malformed`.
 */
export function snapshotMlDsaPublicKey(value: unknown): Bytes {
  const raw = snapshotBytes(
    value,
    'ML-DSA public key',
    ML_DSA_65_PUBLIC_KEY_BYTES,
    'malformed'
  );
  if (raw.byteLength !== ML_DSA_65_PUBLIC_KEY_BYTES) {
    throw new E2eeError(
      'malformed',
      `An ML-DSA-65 public key is ${ML_DSA_65_PUBLIC_KEY_BYTES} bytes`
    );
  }
  return raw;
}

/** A copy of the caller's own 32-byte seed; anything else is their bug. */
export function snapshotMlDsaSeed(value: unknown): Bytes {
  // Checked before copying, so a refused seed leaves no unwiped copy.
  if (
    value instanceof Uint8Array &&
    value.byteLength !== ML_DSA_65_SEED_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      `An ML-DSA-65 seed is ${ML_DSA_65_SEED_BYTES} bytes`
    );
  }
  return snapshotBytes(value, 'ML-DSA seed', ML_DSA_65_SEED_BYTES);
}

export interface MlDsa65KeyPair {
  /**
   * The private key: the 32-byte seed. Keep it as secret as any private
   * key; wrap it under the account key or seal it, like PKCS #8 bytes.
   */
  readonly seed: Bytes;
  /** The 1952-byte public key, as published. */
  readonly publicKey: Bytes;
}

/**
 * A fresh ML-DSA-65 key pair: the post-quantum half of a hybrid signing
 * key, beside its P-256 ECDSA pair.
 */
export async function generateMlDsa65KeyPair(
  options?: GuardOptions
): Promise<MlDsa65KeyPair> {
  // No seed is drawn once the operation ended.
  primitivesFor(options).check();
  const seed = systemRandom(ML_DSA_65_SEED_BYTES);
  try {
    return { seed, publicKey: await mlDsa65PublicKey(seed, options) };
  } catch (error) {
    seed.fill(0);
    throw error;
  }
}

/** The 1952-byte public key for a stored 32-byte seed. */
export async function mlDsa65PublicKey(
  seed: Uint8Array,
  options?: GuardOptions
): Promise<Bytes> {
  const own = snapshotMlDsaSeed(seed);
  try {
    return (await guardedMlDsa65(options).keygen(own)).publicKey;
  } finally {
    own.fill(0);
  }
}
