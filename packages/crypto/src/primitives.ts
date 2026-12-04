import { asBytes, type Bytes } from './bytes';
import { E2eeError } from './errors';

export const KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;

/** Fills `length` random bytes. Tests inject a deterministic source. */
export type RandomSource = (length: number) => Bytes;

export const systemRandom: RandomSource = (length) => {
  const out = new Uint8Array(length);
  webCrypto().getRandomValues(out);
  return out;
};

/** A fresh random 256-bit key: account, project, blob or share key. */
export function generateSymmetricKey(): Bytes {
  return systemRandom(KEY_BYTES);
}

function webCrypto(): Crypto {
  const crypto = (globalThis as { crypto?: Crypto }).crypto;
  if (!crypto?.subtle) {
    throw new E2eeError(
      'unavailable',
      'WebCrypto is not available here (it needs a secure context)'
    );
  }
  return crypto;
}

export function subtle(): SubtleCrypto {
  return webCrypto().subtle;
}

// --- Guarded primitives -----------------------------------------------------

/**
 * An operation's guard, passed down to every helper on a key path: a
 * function that throws once the operation has ended (the account locked,
 * the session or view closed). Optional everywhere; without it the helpers
 * run as before.
 */
export interface GuardOptions {
  readonly assertActive?: () => void;
}

/** The WebCrypto methods the guarded key paths use. */
export type GuardedSubtle = Pick<
  SubtleCrypto,
  | 'importKey'
  | 'exportKey'
  | 'generateKey'
  | 'deriveBits'
  | 'deriveKey'
  | 'encrypt'
  | 'decrypt'
  | 'wrapKey'
  | 'unwrapKey'
  | 'sign'
  | 'verify'
  | 'digest'
>;

const PRIMITIVES = Symbol('primitives');

/**
 * Every primitive one operation starts, under its guard (`GuardOptions`).
 * `subtle` and `step` call the guard immediately before a primitive starts
 * and again as soon as it resolves: a primitive never starts once the
 * operation ended, and a result produced after that is wiped (when it holds
 * bytes) and never reaches the next step. Without a guard both are the
 * plain primitives. A `Primitives` is itself a `GuardOptions`, so a helper
 * hands it on as is.
 */
export interface Primitives extends GuardOptions {
  readonly [PRIMITIVES]: true;
  readonly subtle: GuardedSubtle;
  /** Calls the guard now, between primitives (nothing without one). */
  check(): void;
  /**
   * The guard as a host key takes it (`HostGuard`), or undefined without
   * one. A host calls it immediately before it dispatches a command, after
   * its own awaits; what it throws ends the operation like `check`'s.
   */
  readonly hostGuard: (() => void) | undefined;
  /**
   * Runs one primitive that is not WebCrypto (ML-KEM, ML-DSA, a native host
   * key) under the guard; `wipe` zeroes its result when the guard refuses
   * it.
   */
  step<T>(start: () => Promise<T>, wipe?: (value: T) => void): Promise<T>;
}

/** Errors a guard threw: a translating catch rethrows them unchanged. */
const stops = new WeakSet<object>();

/**
 * True for an error an operation's guard threw (through `Primitives`). A
 * helper that reports a failed primitive as its own error (say,
 * `authentication-failed`) rethrows these instead, so the operation ends
 * with the guard's error.
 */
export function isOperationStop(error: unknown): boolean {
  return typeof error === 'object' && error !== null && stops.has(error);
}

function checkGuard(assertActive: () => void): void {
  try {
    assertActive();
  } catch (error) {
    if (typeof error === 'object' && error !== null) stops.add(error);
    throw error;
  }
}

const wipeBuffer = (value: unknown) => {
  if (value instanceof ArrayBuffer) new Uint8Array(value).fill(0);
  else if (value instanceof Uint8Array) value.fill(0);
};

/** The `Primitives` of `options`: itself when it already is one. */
export function primitivesFor(options?: GuardOptions | null): Primitives {
  if (options && (options as Partial<Primitives>)[PRIMITIVES]) {
    return options as Primitives;
  }
  const assertActive = options?.assertActive;
  if (assertActive === undefined) return PLAIN;
  if (typeof assertActive !== 'function') {
    throw new E2eeError('invalid-argument', 'A guard is a function');
  }
  return guarded(assertActive);
}

function guarded(assertActive?: () => void): Primitives {
  const step = async <T>(
    start: () => Promise<T>,
    wipe?: (value: T) => void
  ): Promise<T> => {
    if (!assertActive) return start();
    checkGuard(assertActive);
    const value = await start();
    try {
      checkGuard(assertActive);
    } catch (error) {
      wipe?.(value);
      throw error;
    }
    return value;
  };
  // Each method looks WebCrypto up as it starts, as `subtle()` always did.
  const method =
    <K extends keyof GuardedSubtle>(name: K, wipe?: (value: unknown) => void) =>
    (...args: unknown[]) =>
      step(() => {
        const s = subtle();
        return (s[name] as (...a: unknown[]) => Promise<unknown>).apply(
          s,
          args
        );
      }, wipe);
  return {
    [PRIMITIVES]: true,
    ...(assertActive ? { assertActive } : {}),
    check: () => {
      if (assertActive) checkGuard(assertActive);
    },
    hostGuard: assertActive ? () => checkGuard(assertActive) : undefined,
    step,
    subtle: {
      importKey: method('importKey'),
      exportKey: method('exportKey', wipeBuffer),
      generateKey: method('generateKey'),
      deriveBits: method('deriveBits', wipeBuffer),
      deriveKey: method('deriveKey'),
      encrypt: method('encrypt'),
      decrypt: method('decrypt', wipeBuffer),
      wrapKey: method('wrapKey'),
      unwrapKey: method('unwrapKey'),
      sign: method('sign'),
      verify: method('verify'),
      digest: method('digest')
    } as GuardedSubtle
  };
}

/** The unguarded primitives. */
export const PLAIN: Primitives = guarded();

export async function sha256(
  data: Uint8Array,
  options?: GuardOptions
): Promise<Bytes> {
  return new Uint8Array(
    await primitivesFor(options).subtle.digest('SHA-256', asBytes(data))
  );
}

/**
 * Secret input to HKDF: 32 raw bytes, or an HKDF `CryptoKey` so a
 * non-extractable device key stored in IndexedDB never leaves WebCrypto.
 */
export type KeyMaterial = Uint8Array | CryptoKey;

export async function hkdfBaseKey(
  material: KeyMaterial,
  what: string,
  options?: GuardOptions
): Promise<CryptoKey> {
  if (material instanceof Uint8Array) {
    if (material.byteLength !== KEY_BYTES) {
      throw new E2eeError('invalid-argument', `${what} must be 32 bytes`);
    }
    return primitivesFor(options).subtle.importKey(
      'raw',
      asBytes(material),
      'HKDF',
      false,
      ['deriveKey', 'deriveBits']
    );
  }
  // Every caller derives keys with `deriveKey`; without that usage
  // WebCrypto would throw a native error instead of an E2eeError.
  if (
    material?.algorithm?.name !== 'HKDF' ||
    !material.usages.includes('deriveKey')
  ) {
    throw new E2eeError(
      'invalid-argument',
      `${what} must be an HKDF key with deriveKey usage`
    );
  }
  return material;
}

/** Imports any-length input keying material (an ECDH secret) for HKDF. */
export async function importHkdfInput(
  ikm: Uint8Array,
  options?: GuardOptions
): Promise<CryptoKey> {
  return primitivesFor(options).subtle.importKey(
    'raw',
    asBytes(ikm),
    'HKDF',
    false,
    ['deriveKey', 'deriveBits']
  );
}

export async function deriveAesGcmKey(
  base: CryptoKey,
  salt: Uint8Array,
  info: Uint8Array,
  options?: GuardOptions
): Promise<CryptoKey> {
  return primitivesFor(options).subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: asBytes(salt), info: asBytes(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function aesGcmEncrypt(
  key: CryptoKey,
  iv: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  options?: GuardOptions
): Promise<Bytes> {
  return new Uint8Array(
    await primitivesFor(options).subtle.encrypt(
      { name: 'AES-GCM', iv: asBytes(iv), additionalData: asBytes(aad) },
      key,
      asBytes(plaintext)
    )
  );
}

/** AES-GCM decrypt; any refusal is reported as `authentication-failed`. */
export async function aesGcmDecrypt(
  key: CryptoKey,
  iv: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
  what: string,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  try {
    return new Uint8Array(
      await p.subtle.decrypt(
        { name: 'AES-GCM', iv: asBytes(iv), additionalData: asBytes(aad) },
        key,
        asBytes(ciphertext)
      )
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError(
      'authentication-failed',
      `${what} failed authentication: wrong key, wrong context or altered bytes`,
      { cause }
    );
  }
}
