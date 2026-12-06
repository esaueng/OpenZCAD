/**
 * Seal 2, the hybrid post-quantum seal (README, Key wrapping): Seal 1's
 * ephemeral ECDH P-256 and an ML-KEM-768 encapsulation, both secrets
 * through HKDF-SHA256 into AES-256-GCM. Its own module, so code that only
 * uses `wrap.ts` never reaches the ML-KEM implementation.
 */

import {
  ByteReader,
  concatBytes,
  equalBytes,
  label,
  snapshotBytes,
  type Bytes
} from './bytes';
import { E2eeError } from './errors';
import {
  ecdhDeriveBits,
  externalDecapsulate,
  isAgreementPrivateKey,
  isExternalDecapsulationKey,
  type AgreementPrivateKey,
  type ExternalDecapsulationKey
} from './external-keys';
import {
  P256_PUBLIC_KEY_BYTES,
  exportPublicKey,
  toEncryptionPublicKey
} from './keys';
import {
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES,
  guardedMlKem768,
  snapshotMlKemPublicKey,
  snapshotMlKemSeed
} from './ml-kem';
import {
  GCM_IV_BYTES,
  aesGcmDecrypt,
  aesGcmEncrypt,
  deriveAesGcmKey,
  importHkdfInput,
  isOperationStop,
  primitivesFor,
  sha256,
  systemRandom,
  type GuardOptions,
  type Primitives,
  type RandomSource
} from './primitives';
import {
  MAX_PRIVATE_KEY_BYTES,
  MAX_SEAL_RECORD_BYTES,
  SEAL_VERSION_1,
  checkCiphertextLength,
  checkSealV2Context,
  checkSecretLength,
  encodeWrapContext,
  readVersion,
  snapshotContext,
  type SealV2Context,
  type WrapPurpose
} from './wrap';

/**
 * Hybrid post-quantum seal: confidential while either ECDH P-256 or
 * ML-KEM-768 holds.
 */
export const SEAL_VERSION_2 = 2;

const MAX_SEAL_V2_RECORD_BYTES =
  MAX_SEAL_RECORD_BYTES + ML_KEM_768_CIPHERTEXT_BYTES;

/** Where a Seal 2 is sealed to: both of the recipient's public keys. */
export interface SealV2PublicKeys {
  /** The recipient's P-256 ECDH public key, raw (65 bytes) or imported. */
  readonly ecdhPublicKey: Uint8Array | CryptoKey;
  /** The recipient's 1184-byte ML-KEM-768 encapsulation key. */
  readonly mlKemPublicKey: Uint8Array;
}

/** Opens a Seal 2: both private halves and both public keys. */
export interface SealV2Recipient {
  /** A `CryptoKey`, or a desktop device key the native host holds. */
  readonly ecdhPrivateKey: AgreementPrivateKey;
  /** Bound into the KDF, so a seal opens only for the key it named. */
  readonly ecdhPublicKey: Uint8Array | CryptoKey;
  /**
   * The 64-byte ML-KEM-768 seed (`d ‖ z`), the stored private key, or a
   * desktop device key the native host holds and decapsulates with.
   */
  readonly mlKemSeed: Uint8Array | ExternalDecapsulationKey;
  /**
   * Bound into the KDF; it must be the key the seed expands to, or the
   * public key an external key names (`invalid-argument` otherwise).
   */
  readonly mlKemPublicKey: Uint8Array;
}

/**
 * Reads both public keys once and copies their bytes before the first
 * await, so the ECDH key, the ML-KEM key and the HKDF salt agree.
 */
function snapshotSealV2PublicKeys(recipient: SealV2PublicKeys): {
  ecdh: Uint8Array | CryptoKey;
  mlKem: Bytes;
} {
  const ecdh = recipient?.ecdhPublicKey;
  const mlKem = recipient?.mlKemPublicKey;
  return {
    ecdh:
      ecdh instanceof Uint8Array
        ? snapshotBytes(ecdh, 'Public key', P256_PUBLIC_KEY_BYTES, 'malformed')
        : ecdh,
    mlKem: snapshotMlKemPublicKey(mlKem)
  };
}

/**
 * The Seal 2 KEK: HKDF-SHA256 over both shared secrets, salted with every
 * public input (both ephemeral values and both recipient keys), so neither
 * half can be swapped or replayed under the other.
 */
async function sealV2Kek(
  ecdhSecret: Uint8Array,
  mlKemSecret: Uint8Array,
  ephemeralRaw: Uint8Array,
  recipientEcdhRaw: Uint8Array,
  recipientMlKemPublicKey: Uint8Array,
  mlKemCiphertext: Uint8Array,
  purpose: WrapPurpose,
  p: Primitives
): Promise<CryptoKey> {
  const ikm = concatBytes(ecdhSecret, mlKemSecret);
  try {
    return await deriveAesGcmKey(
      await importHkdfInput(ikm, p),
      concatBytes(
        ephemeralRaw,
        recipientEcdhRaw,
        await sha256(recipientMlKemPublicKey, p),
        mlKemCiphertext
      ),
      label(`v2 seal ${purpose}`),
      p
    );
  } finally {
    ikm.fill(0);
  }
}

/**
 * @internal Tests inject the ephemeral pair and the randomness (the 32-byte
 * ML-KEM message randomness, then the IV); production uses `sealKeyV2`.
 */
export async function sealKeyV2With(
  recipient: SealV2PublicKeys,
  secret: Uint8Array,
  context: SealV2Context,
  ephemeral: CryptoKeyPair,
  random: RandomSource,
  options: SealV2Options = {}
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  context = snapshotContext(context);
  const aadContext = encodeWrapContext(context);
  checkSealV2Context(context);
  // This call's own copy of the secret, wiped however it ends.
  secret = snapshotBytes(secret, 'Secret', MAX_PRIVATE_KEY_BYTES);
  try {
    checkSecretLength(secret, context);
    const keys = snapshotSealV2PublicKeys(recipient);
    const mlKemRandomness = random(ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES);
    const iv = random(GCM_IV_BYTES);
    let own: Awaited<ReturnType<typeof toEncryptionPublicKey>>;
    let ephemeralRaw: Bytes;
    let ecdhSecret: Bytes;
    try {
      own = await toEncryptionPublicKey(keys.ecdh, p);
      ephemeralRaw = await exportPublicKey(ephemeral.publicKey, p);
      ecdhSecret = await ecdhDeriveBits(
        ephemeral.privateKey,
        own.key,
        own.raw,
        p
      );
    } catch (error) {
      mlKemRandomness.fill(0);
      throw error;
    }
    let kek: CryptoKey;
    let mlKemCiphertext: Bytes;
    try {
      const encapsulated = await guardedMlKem768(p).encapsulate(
        keys.mlKem,
        mlKemRandomness
      );
      mlKemCiphertext = encapsulated.ciphertext;
      try {
        kek = await sealV2Kek(
          ecdhSecret,
          encapsulated.sharedSecret,
          ephemeralRaw,
          own.raw,
          keys.mlKem,
          mlKemCiphertext,
          context.purpose,
          p
        );
      } finally {
        encapsulated.sharedSecret.fill(0);
      }
    } finally {
      ecdhSecret.fill(0);
      mlKemRandomness.fill(0);
    }
    const version = Uint8Array.of(SEAL_VERSION_2);
    const ciphertext = await aesGcmEncrypt(
      kek,
      iv,
      concatBytes(version, ephemeralRaw, mlKemCiphertext, aadContext),
      secret,
      p
    );
    return concatBytes(version, ephemeralRaw, mlKemCiphertext, iv, ciphertext);
  } finally {
    secret.fill(0);
  }
}

/**
 * Seals a key to a recipient's ECDH P-256 and ML-KEM-768 public keys
 * together (Seal 2, hybrid post-quantum). It carries account keys, identity
 * keys and the identity's ML-DSA-65 seed (`identity-pq-key`). Output:
 * `u8 2, 65-byte ephemeral public key, 1088-byte
 * ML-KEM ciphertext, 12-byte IV, ciphertext+tag`. The secret stays
 * confidential while either ECDH P-256 or ML-KEM-768 is unbroken.
 */
export async function sealKeyV2(
  recipient: SealV2PublicKeys,
  secret: Uint8Array,
  context: SealV2Context,
  options: SealV2Options = {}
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  context = snapshotContext(context);
  checkSealV2Context(context);
  // Copy caller bytes before the first await (see `snapshotBytes`).
  const keys = snapshotSealV2PublicKeys(recipient);
  const secretBytes = snapshotBytes(secret, 'Secret', MAX_PRIVATE_KEY_BYTES);
  try {
    const ephemeral = await p.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    );
    return await sealKeyV2With(
      { ecdhPublicKey: keys.ecdh, mlKemPublicKey: keys.mlKem },
      secretBytes,
      context,
      ephemeral,
      systemRandom,
      p
    );
  } finally {
    // Wiped even when the seal stops before it takes its own copy.
    secretBytes.fill(0);
  }
}

/**
 * Seal 1 is a known format, so handing one to the Seal 2 reader is a
 * caller error (`malformed`), not a newer client's (`unsupported-version`).
 */
function readSealV2Version(bytes: Uint8Array): void {
  if (bytes.byteLength > 0 && bytes[0] === SEAL_VERSION_1) {
    throw new E2eeError(
      'malformed',
      'Sealed key is a Seal 1 record; open it with openSealedKey'
    );
  }
  readVersion(bytes, SEAL_VERSION_2, 'Sealed key');
}

/**
 * Options of `sealKeyV2`: the caller's operation guard (`GuardOptions`),
 * checked as the seal starts and around every primitive it runs, so an
 * operation that ends meanwhile encrypts nothing.
 */
export type SealV2Options = GuardOptions;

/**
 * Options of `openSealedKeyV2`: the caller's operation guard
 * (`GuardOptions`), checked as the open starts and around every primitive
 * it runs, so an operation that ends meanwhile imports, decapsulates,
 * derives and decrypts nothing more.
 */
export type OpenSealV2Options = GuardOptions;

/**
 * Opens a Seal 2. Refuses a Seal 1 record (`malformed`): a reader picks
 * the opener from the version byte. `openSealedKey` refuses Seal 2 as an
 * unknown version.
 */
export async function openSealedKeyV2(
  recipient: SealV2Recipient,
  sealed: Uint8Array,
  context: SealV2Context,
  options: OpenSealV2Options = {}
): Promise<Bytes> {
  const p = primitivesFor(options);
  // Before anything is derived: a caller's earlier awaits may have outlived
  // its operation.
  p.check();
  context = snapshotContext(context);
  const aadContext = encodeWrapContext(context);
  checkSealV2Context(context);
  sealed = snapshotBytes(
    sealed,
    'Sealed key',
    MAX_SEAL_V2_RECORD_BYTES,
    'malformed'
  );
  readSealV2Version(sealed);
  const reader = new ByteReader(sealed, 'Sealed key');
  const version = reader.bytes(1);
  const ephemeralRaw = reader.bytes(P256_PUBLIC_KEY_BYTES);
  const mlKemCiphertext = reader.bytes(ML_KEM_768_CIPHERTEXT_BYTES);
  const iv = reader.bytes(GCM_IV_BYTES);
  checkCiphertextLength(reader.remaining, context, 'Sealed key');
  // Read the recipient once: the object may change while keys import.
  const privateKey = recipient?.ecdhPrivateKey;
  const ecdhPublicKey = recipient?.ecdhPublicKey;
  const mlKemSeed = recipient?.mlKemSeed;
  const mlKemPublicKey = recipient?.mlKemPublicKey;
  if (!isAgreementPrivateKey(privateKey)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDH private key'
    );
  }
  // An external key decapsulates in the native host; a seed is copied now,
  // before anything is awaited, and wiped when done.
  const external = isExternalDecapsulationKey(mlKemSeed) ? mlKemSeed : null;
  const seed = external ? null : snapshotMlKemSeed(mlKemSeed);
  try {
    const keys = snapshotSealV2PublicKeys({
      ecdhPublicKey,
      mlKemPublicKey
    });
    // A host key names its own public key; it must be the one the caller
    // binds into the KDF, checked before the host decapsulates anything.
    if (
      external &&
      !equalBytes(snapshotMlKemPublicKey(external.publicKey), keys.mlKem)
    ) {
      throw new E2eeError(
        'invalid-argument',
        'The ML-KEM public key does not belong to the ML-KEM host key'
      );
    }
    // All start now, so each copies its raw bytes before anything is awaited.
    const mlKem = guardedMlKem768(p);
    const [ephemeral, own, derived] = await Promise.all([
      toEncryptionPublicKey(ephemeralRaw, p),
      toEncryptionPublicKey(keys.ecdh, p),
      seed ? mlKem.keygen(seed) : null
    ]);
    // The salt binds the ML-KEM public key the caller names; it must be the
    // one the seed decapsulates for, or the caller has mixed up two keys.
    if (derived && !equalBytes(derived.publicKey, keys.mlKem)) {
      throw new E2eeError(
        'invalid-argument',
        'The ML-KEM public key does not belong to the ML-KEM seed'
      );
    }
    let ecdhSecret: Bytes;
    try {
      ecdhSecret = await ecdhDeriveBits(
        privateKey,
        ephemeral.key,
        ephemeral.raw,
        p
      );
    } catch (cause) {
      if (isOperationStop(cause)) throw cause;
      throw new E2eeError(
        'invalid-argument',
        'Recipient private key cannot derive ECDH secrets',
        { cause }
      );
    }
    let kek: CryptoKey;
    try {
      const mlKemSecret = external
        ? await externalDecapsulate(
            external,
            new Uint8Array(mlKemCiphertext),
            p
          )
        : await mlKem.decapsulate(mlKemCiphertext, seed!);
      try {
        // Both secrets are zeroed by the finally blocks when this throws.
        kek = await sealV2Kek(
          ecdhSecret,
          mlKemSecret,
          ephemeralRaw,
          own.raw,
          keys.mlKem,
          mlKemCiphertext,
          context.purpose,
          p
        );
      } finally {
        mlKemSecret.fill(0);
      }
    } finally {
      ecdhSecret.fill(0);
    }
    const secret = await aesGcmDecrypt(
      kek,
      iv,
      concatBytes(version, ephemeralRaw, mlKemCiphertext, aadContext),
      reader.bytes(reader.remaining),
      'Sealed key',
      p
    );
    checkSecretLength(secret, context);
    return secret;
  } finally {
    seed?.fill(0);
  }
}
