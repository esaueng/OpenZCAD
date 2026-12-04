import {
  isOperationStop,
  primitivesFor,
  type GuardOptions
} from './primitives';
import { E2eeError } from './errors';
import { isP256Key } from './keys';
import type { Bytes } from './bytes';

/**
 * P-256 private keys held outside WebCrypto. On desktop the device signing
 * and unlock keys live in the macOS Keychain and the native host signs and
 * derives with them, so their bytes never reach script (ADR-024, Unlock and
 * devices). Browsers keep non-extractable `CryptoKey`s; every function that
 * uses a device private key takes either form.
 */
/**
 * The calling operation's guard, handed to a host key with each call: it
 * throws once the operation ended. A host calls it immediately before it
 * dispatches the command to the native side, after any await of its own
 * (loading the bridge, say), so an operation that ends meanwhile sends the
 * Keychain nothing. Undefined when the operation has no guard.
 */
export type HostGuard = (() => void) | undefined;

export interface ExternalSigningKey {
  readonly external: 'ecdsa-p256-sha256';
  /** ECDSA P-256 over SHA-256(message), as the 64-byte IEEE P1363 r || s. */
  sign(message: Bytes, guard?: HostGuard): Promise<Bytes>;
}

export interface ExternalAgreementKey {
  readonly external: 'ecdh-p256';
  /**
   * The 32-byte ECDH shared secret (the x-coordinate) with the 65-byte
   * uncompressed P-256 public key `peer`, as WebCrypto's `deriveBits` returns.
   */
  deriveBits(peer: Bytes, guard?: HostGuard): Promise<Bytes>;
}

export type SigningPrivateKey = CryptoKey | ExternalSigningKey;
export type AgreementPrivateKey = CryptoKey | ExternalAgreementKey;

/**
 * Post-quantum device keys held outside script (ADR-024, post-quantum
 * migration, stage (b)). On desktop the native host keeps a device's
 * ML-KEM-768 unlock key and ML-DSA-65 signing key in the Keychain beside its
 * P-256 keys. Each half is its own external key, so a hybrid device key pairs
 * one of these with its P-256 counterpart: `openSealedKeyV2` takes an
 * `ExternalDecapsulationKey` as a recipient's `mlKemSeed`, and `signHybrid`
 * an `ExternalMlDsaSigningKey` as a signer's `mlDsaSeed`.
 *
 * Each names its own public key, as the host reports it, so the library can
 * refuse a host key paired with another key's public half before using it:
 * a seed is checked by expanding it, a host key by this field.
 */
export interface ExternalDecapsulationKey {
  readonly external: 'ml-kem-768';
  /** The host key's 1184-byte ML-KEM-768 encapsulation key. */
  readonly publicKey: Uint8Array;
  /**
   * ML-KEM-768.Decaps (FIPS 203) of a 1088-byte ciphertext: the 32-byte
   * shared secret, or the implicit-rejection secret for a foreign ciphertext.
   */
  decapsulate(ciphertext: Bytes, guard?: HostGuard): Promise<Bytes>;
}

export interface ExternalMlDsaSigningKey {
  readonly external: 'ml-dsa-65';
  /** The host key's 1952-byte ML-DSA-65 public key. */
  readonly publicKey: Uint8Array;
  /**
   * The 3309-byte ML-DSA-65 signature (FIPS 204, pure, hedged) of `message`
   * under the context string `context`, at most 255 bytes.
   */
  sign(message: Bytes, context: Bytes, guard?: HostGuard): Promise<Bytes>;
}

const P1363_SIGNATURE_BYTES = 64;
const ECDH_SECRET_BYTES = 32;
const ML_KEM_CIPHERTEXT_BYTES = 1088;
const ML_KEM_SECRET_BYTES = 32;
const ML_DSA_SIGNATURE_BYTES = 3309;
const ML_DSA_MAX_CONTEXT_BYTES = 255;

export function isExternalSigningKey(key: unknown): key is ExternalSigningKey {
  const k = key as Partial<ExternalSigningKey> | null | undefined;
  return k?.external === 'ecdsa-p256-sha256' && typeof k.sign === 'function';
}

export function isExternalAgreementKey(
  key: unknown
): key is ExternalAgreementKey {
  const k = key as Partial<ExternalAgreementKey> | null | undefined;
  return k?.external === 'ecdh-p256' && typeof k.deriveBits === 'function';
}

export function isExternalDecapsulationKey(
  key: unknown
): key is ExternalDecapsulationKey {
  const k = key as Partial<ExternalDecapsulationKey> | null | undefined;
  return (
    k?.external === 'ml-kem-768' &&
    typeof k.decapsulate === 'function' &&
    k.publicKey instanceof Uint8Array
  );
}

export function isExternalMlDsaSigningKey(
  key: unknown
): key is ExternalMlDsaSigningKey {
  const k = key as Partial<ExternalMlDsaSigningKey> | null | undefined;
  return (
    k?.external === 'ml-dsa-65' &&
    typeof k.sign === 'function' &&
    k.publicKey instanceof Uint8Array
  );
}

/** True for a key `ecdsaSign` accepts, without signing anything. */
export function isSigningPrivateKey(key: unknown): key is SigningPrivateKey {
  return (
    isExternalSigningKey(key) ||
    (isP256Key(key, 'ECDSA', 'private') &&
      Boolean(key.usages?.includes('sign')))
  );
}

/** True for a key `ecdhDeriveBits` accepts, without deriving anything. */
export function isAgreementPrivateKey(
  key: unknown
): key is AgreementPrivateKey {
  return isExternalAgreementKey(key) || isP256Key(key, 'ECDH', 'private');
}

/**
 * Signs `message` with ECDSA P-256/SHA-256 and returns r || s. An external
 * signer's output is length-checked, so a broken host cannot hand back
 * something that only fails much later at a verifier.
 */
export async function ecdsaSign(
  key: SigningPrivateKey,
  message: Bytes,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  if (!isSigningPrivateKey(key)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDSA private key with the sign usage'
    );
  }
  let rs: Uint8Array;
  try {
    rs = isExternalSigningKey(key)
      ? await p.step(() => key.sign(new Uint8Array(message), p.hostGuard))
      : new Uint8Array(
          await p.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, message)
        );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError('invalid-argument', 'The signing key cannot sign', {
      cause
    });
  }
  if (!(rs instanceof Uint8Array) || rs.byteLength !== P1363_SIGNATURE_BYTES) {
    throw new E2eeError(
      'invalid-argument',
      'The signing key returned a malformed signature'
    );
  }
  return new Uint8Array(rs);
}

/**
 * The 32-byte ECDH secret between `key` and the peer. `peer` is the peer's
 * imported public key and `peerRaw` its 65-byte encoding; a `CryptoKey`
 * derives with the first, an external key with the second.
 */
export async function ecdhDeriveBits(
  key: AgreementPrivateKey,
  peer: CryptoKey,
  peerRaw: Bytes,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  if (!isAgreementPrivateKey(key)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDH private key'
    );
  }
  let secret: Uint8Array;
  try {
    secret = isExternalAgreementKey(key)
      ? await p.step(
          () => key.deriveBits(new Uint8Array(peerRaw), p.hostGuard),
          wipeHostBuffer
        )
      : new Uint8Array(
          await p.subtle.deriveBits(
            { name: 'ECDH', public: peer },
            key,
            ECDH_SECRET_BYTES * 8
          )
        );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError(
      'invalid-argument',
      'The agreement key cannot derive ECDH secrets',
      { cause }
    );
  }
  if (
    !(secret instanceof Uint8Array) ||
    secret.byteLength !== ECDH_SECRET_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      'The agreement key returned a malformed secret'
    );
  }
  return new Uint8Array(secret);
}

/**
 * The 32-byte ML-KEM-768 shared secret an external key decapsulates from
 * `ciphertext`. Both lengths are checked, so a broken host cannot hand back
 * something that only fails much later in a key derivation. The key's own
 * buffer is wiped once copied; the caller wipes the copy it receives.
 */
export async function externalDecapsulate(
  key: ExternalDecapsulationKey,
  ciphertext: Bytes,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  if (!isExternalDecapsulationKey(key)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an external ML-KEM-768 decapsulation key'
    );
  }
  if (
    !(ciphertext instanceof Uint8Array) ||
    ciphertext.byteLength !== ML_KEM_CIPHERTEXT_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a 1088-byte ML-KEM-768 ciphertext'
    );
  }
  let secret: Uint8Array;
  try {
    secret = await p.step(
      () => key.decapsulate(new Uint8Array(ciphertext), p.hostGuard),
      wipeHostBuffer
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError(
      'invalid-argument',
      'The decapsulation key cannot decapsulate',
      { cause }
    );
  }
  // The copy is the caller's to wipe; the host's buffer is wiped here.
  try {
    if (
      !(secret instanceof Uint8Array) ||
      secret.byteLength !== ML_KEM_SECRET_BYTES
    ) {
      throw new E2eeError(
        'invalid-argument',
        'The decapsulation key returned a malformed secret'
      );
    }
    return new Uint8Array(secret);
  } finally {
    wipeHostBuffer(secret);
  }
}

/**
 * Zeroes a buffer a host returned. A view over a detached `ArrayBuffer`
 * (a transferred IPC reply) holds no bytes and throws on `fill`; it is
 * skipped, so the length check's `invalid-argument` is what surfaces.
 */
function wipeHostBuffer(value: unknown): void {
  if (!(value instanceof Uint8Array)) return;
  try {
    value.fill(0);
  } catch {
    // Detached: nothing left to wipe.
  }
}

/**
 * Signs `message` with an external ML-DSA-65 key under the FIPS 204
 * `context` string and returns the 3309-byte signature, length-checked like
 * `ecdsaSign`'s.
 */
export async function externalMlDsaSign(
  key: ExternalMlDsaSigningKey,
  message: Bytes,
  context: Bytes,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  if (!isExternalMlDsaSigningKey(key)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an external ML-DSA-65 signing key'
    );
  }
  if (!(message instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'Expected message bytes');
  }
  if (
    !(context instanceof Uint8Array) ||
    context.byteLength > ML_DSA_MAX_CONTEXT_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an ML-DSA context of at most 255 bytes'
    );
  }
  let signature: Uint8Array;
  try {
    signature = await p.step(() =>
      key.sign(new Uint8Array(message), new Uint8Array(context), p.hostGuard)
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError('invalid-argument', 'The signing key cannot sign', {
      cause
    });
  }
  if (
    !(signature instanceof Uint8Array) ||
    signature.byteLength !== ML_DSA_SIGNATURE_BYTES
  ) {
    throw new E2eeError(
      'invalid-argument',
      'The signing key returned a malformed signature'
    );
  }
  return new Uint8Array(signature);
}
