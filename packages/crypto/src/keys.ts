import { asBytes, snapshotBytes, type Bytes } from './bytes';
import { E2eeError } from './errors';
import {
  isOperationStop,
  KEY_BYTES,
  primitivesFor,
  subtle,
  systemRandom,
  type GuardOptions
} from './primitives';

/** Uncompressed SEC1 P-256 point: 0x04, X, Y. */
export const P256_PUBLIC_KEY_BYTES = 65;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/**
 * ECDH P-256 pair for receiving project keys; its private half is wrapped
 * by the account key (`encryption-private-key`). Pass `extractable: false` for a
 * device-approval pair that never needs to be wrapped.
 */
export async function generateEncryptionKeyPair(
  extractable = true,
  /** The caller's operation guard: nothing is generated once it fails. */
  options?: GuardOptions
): Promise<CryptoKeyPair> {
  return primitivesFor(options).subtle.generateKey(ECDH, extractable, [
    'deriveBits'
  ]);
}

/**
 * An ECDSA P-256 signing pair (identity or device key). Extractable by
 * default so it can be wrapped (`identity-key`); pass false for a key that
 * never leaves its device.
 */
export async function generateSigningKeyPair(
  extractable = true,
  /** The caller's operation guard: nothing is generated once it fails. */
  options?: GuardOptions
): Promise<CryptoKeyPair> {
  return primitivesFor(options).subtle.generateKey(ECDSA, extractable, [
    'sign',
    'verify'
  ]);
}

/**
 * True for a P-256 key of the given algorithm and type. Every key format in
 * this package is P-256: another curve would yield the wrong signature
 * length or a native WebCrypto error instead of an `E2eeError`.
 */
export function isP256Key(
  key: unknown,
  algorithm: 'ECDH' | 'ECDSA',
  type: KeyType
): key is CryptoKey {
  const k = key as CryptoKey | null | undefined;
  return (
    k?.algorithm?.name === algorithm &&
    (k.algorithm as EcKeyAlgorithm).namedCurve === 'P-256' &&
    k.type === type
  );
}

/** The raw 65-byte public key, as published and fingerprinted. */
export async function exportPublicKey(
  key: CryptoKey,
  options?: GuardOptions
): Promise<Bytes> {
  // Only P-256: the import helpers accept nothing else, so another curve
  // would publish a key this package can never read back.
  if (
    !(isP256Key(key, 'ECDH', 'public') || isP256Key(key, 'ECDSA', 'public')) ||
    !key.extractable
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an extractable P-256 ECDH or ECDSA public key'
    );
  }
  return new Uint8Array(
    await primitivesFor(options).subtle.exportKey('raw', key)
  );
}

async function importPublic(
  raw: Uint8Array,
  algorithm: typeof ECDH | typeof ECDSA,
  usages: KeyUsage[],
  options?: GuardOptions
): Promise<CryptoKey> {
  const p = primitivesFor(options);
  if (raw.byteLength !== P256_PUBLIC_KEY_BYTES || raw[0] !== 0x04) {
    throw new E2eeError(
      'malformed',
      'Expected a 65-byte uncompressed P-256 key'
    );
  }
  try {
    return await p.subtle.importKey(
      'raw',
      asBytes(raw),
      algorithm,
      true,
      usages
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError('malformed', 'Public key is not a P-256 point', {
      cause
    });
  }
}

export async function importEncryptionPublicKey(
  raw: Uint8Array,
  options?: GuardOptions
): Promise<CryptoKey> {
  return importPublic(raw, ECDH, [], options);
}

export async function importSigningPublicKey(
  raw: Uint8Array,
  options?: GuardOptions
): Promise<CryptoKey> {
  return importPublic(raw, ECDSA, ['verify'], options);
}

/** PKCS #8 bytes of a private key, for wrapping under the account key. */
export async function exportPrivateKey(
  key: CryptoKey,
  options?: GuardOptions
): Promise<Bytes> {
  // Only P-256 keys export: the import helpers accept nothing else, so any
  // other key would wrap and persist but never come back.
  if (
    !(
      isP256Key(key, 'ECDH', 'private') || isP256Key(key, 'ECDSA', 'private')
    ) ||
    !key.extractable
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an extractable P-256 ECDH or ECDSA private key'
    );
  }
  return new Uint8Array(
    await primitivesFor(options).subtle.exportKey('pkcs8', key)
  );
}

async function importPrivate(
  pkcs8: Uint8Array,
  algorithm: typeof ECDH | typeof ECDSA,
  usages: KeyUsage[],
  extractable: boolean,
  options?: GuardOptions
): Promise<CryptoKey> {
  const p = primitivesFor(options);
  try {
    return await p.subtle.importKey(
      'pkcs8',
      asBytes(pkcs8),
      algorithm,
      extractable,
      usages
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError('malformed', 'Private key is not P-256 PKCS #8', {
      cause
    });
  }
}

export async function importEncryptionPrivateKey(
  pkcs8: Uint8Array,
  extractable = false,
  options?: GuardOptions
): Promise<CryptoKey> {
  return importPrivate(pkcs8, ECDH, ['deriveBits'], extractable, options);
}

export async function importSigningPrivateKey(
  pkcs8: Uint8Array,
  extractable = false,
  options?: GuardOptions
): Promise<CryptoKey> {
  return importPrivate(pkcs8, ECDSA, ['sign'], extractable, options);
}

export async function toEncryptionPublicKey(
  key: Uint8Array | CryptoKey,
  options?: GuardOptions
): Promise<{
  key: CryptoKey;
  raw: Bytes;
}> {
  if (key instanceof Uint8Array) {
    // One snapshot for both: the ECDH key and the HKDF salt must agree.
    const raw = snapshotBytes(
      key,
      'Public key',
      P256_PUBLIC_KEY_BYTES,
      'malformed'
    );
    return { key: await importEncryptionPublicKey(raw, options), raw };
  }
  if (!isP256Key(key, 'ECDH', 'public')) {
    throw new E2eeError('invalid-argument', 'Expected a P-256 ECDH public key');
  }
  return { key, raw: await exportPublicKey(key, options) };
}

/**
 * Unlock secrets (a device key, a passkey PRF output or a recovery key)
 * become non-extractable HKDF keys, the KEK input for the account key.
 */
export async function importUnlockSecret(
  secret: Uint8Array
): Promise<CryptoKey> {
  if (secret.byteLength !== KEY_BYTES) {
    throw new E2eeError('invalid-argument', 'Unlock secret must be 32 bytes');
  }
  return subtle().importKey('raw', asBytes(secret), 'HKDF', false, [
    'deriveKey',
    'deriveBits'
  ]);
}

/**
 * A fresh device unlock key. It is non-extractable: IndexedDB can store it
 * (structured clone keeps CryptoKeys), but script can never read its bytes.
 */
export async function generateDeviceUnlockKey(): Promise<CryptoKey> {
  const secret = systemRandom(KEY_BYTES);
  const key = await importUnlockSecret(secret);
  secret.fill(0);
  return key;
}

const PASSKEY_PRF_LABEL = 'OpenZCAD E2EE v1 passkey unlock';

/**
 * The first WebAuthn PRF input for passkey unlock. Fixed, so a passkey
 * always yields the same 32-byte secret for this application. Each call
 * returns a fresh copy: a shared exported array could be altered by any
 * consumer, and a wrap made under the altered input would no longer open
 * once the page reloads with the real one.
 */
export function passkeyPrfInput(): Bytes {
  return new TextEncoder().encode(PASSKEY_PRF_LABEL);
}
