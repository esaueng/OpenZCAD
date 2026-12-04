/**
 * Test-only helpers: deterministic randomness and fixed P-256 keys. These
 * keys were generated for the test vectors and protect nothing.
 */
import type { Bytes } from './bytes';
import { mlDsa65 } from './ml-dsa';
import { mlKem768 } from './ml-kem';
import type { RandomSource } from './primitives';

/** Bytes `start, start+1, …` (mod 256) on every call. */
export function patternBytes(length: number, start = 0): Bytes {
  return Uint8Array.from({ length }, (_, i) => (start + i) & 0xff);
}

/** A random source that returns the queued values, then fails loudly. */
export function queuedRandom(...values: Uint8Array[]): RandomSource {
  return (length) => {
    const next = values.shift();
    if (!next || next.byteLength !== length) {
      throw new Error(`Test random source has no ${length}-byte value queued`);
    }
    return new Uint8Array(next);
  };
}

/** Mulberry32: a seeded generator for reproducible fuzzing. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FixedJwk {
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

export const TEST_RECIPIENT_JWK: FixedJwk = {
  x: 'Il_lBM5w0Wogf5DaiEtdJ_QUa0byQPoAokzMujKnpCc',
  y: 'Kh--EaBkuIqCJ3WleqjVyBYHcp_t_juYEtoaklmZtDo',
  d: 'I0MKUV9N7yNf296BIyojD3mftIcW3RYlANrYKjrN_6w'
};

export const TEST_EPHEMERAL_JWK: FixedJwk = {
  x: 'gvtsMIE9hFCDIsEi785DAm59zqbw3p2WGm3zdfhvouQ',
  y: 'PxOEGWDmxjqkJ_jgGcQcq8i2Cmq1FrPo7KnHVOXoOF4',
  d: 'UOiZwiJEwRoOBQdOknIS5tZdGnNzwP8pB2oatR_u-Gs'
};

/** A fixed identity key for the code vectors. */
export const TEST_IDENTITY_JWK: FixedJwk = {
  x: 'mv7B6kH6r7HXt4KYmwnKX_W-nrsGsRIqDlF3bvwZqJQ',
  y: 'QSBhdzfch7ycvgF0bsH6RKDKTiVHWIYySYz49P3Z9qU',
  d: '06ysBq-UkYBxen6Yq03bGC-WwFLiB0kW1L4lCn3nBjI'
};

/** A fixed device signing key for the signature vectors. */
export const TEST_SIGNER_JWK: FixedJwk = {
  x: '41Gt27rcv-RXJHMTMhBRl5wtB_4TGqC6CNz8u2IwHfw',
  y: '04RVfsEpwCPL1L5k0r_D7pxEmJxH8TaRuaMoMr-GJbQ',
  d: 'JmONwfHRPZHOzFmnywsOqRKPX_FZqn_8B-9WCVxtvd8'
};

export async function importFixedPair(
  jwk: FixedJwk,
  algorithm: 'ECDH' | 'ECDSA'
): Promise<CryptoKeyPair> {
  const base = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const params = { name: algorithm, namedCurve: 'P-256' };
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.importKey(
      'jwk',
      { ...base, d: jwk.d },
      params,
      false,
      algorithm === 'ECDH' ? ['deriveBits'] : ['sign']
    ),
    crypto.subtle.importKey(
      'jwk',
      base,
      params,
      true,
      algorithm === 'ECDH' ? [] : ['verify']
    )
  ]);
  return { privateKey, publicKey };
}

// --- Every lock point of a guarded operation (#2618) --------------------------

/** The WebCrypto methods the guarded primitives wrap (`GuardedSubtle`). */
const SUBTLE_PRIMITIVES = [
  'importKey',
  'exportKey',
  'generateKey',
  'deriveBits',
  'deriveKey',
  'encrypt',
  'decrypt',
  'wrapKey',
  'unwrapKey',
  'sign',
  'verify',
  'digest'
] as const;

export interface LockPointOptions {
  /** Starts the operation once, under the guard `lock` ends. */
  run(): Promise<unknown>;
  /** Ends the operation (a lock, a sign-out, a closed view). */
  lock(): void;
  /** Undoes `lock` before each run. */
  reset(): void;
  /** True for what the operation rejects with once `lock` ran. */
  isLockError(error: unknown): boolean;
  /**
   * Where an unlocked run may stop instead of resolving: a write the test
   * blocks, say. The primitives it starts before that are what counts.
   */
  isBoundary?(error: unknown): boolean;
  /**
   * The operation takes its guard as it starts (`keyOperationGuard`), so a
   * lock before it does not apply: the lock points start at its first
   * primitive (N = 1).
   */
  guardFromStart?: boolean;
  /**
   * Which primitives count: only those started while this returns true
   * (all of them without it). For an operation whose guarded part is one
   * stretch of a longer flow: a page load's unlock, say, after the device
   * list's signatures (public data) are verified.
   */
  counting?(): boolean;
  /**
   * External (host) keys whose methods count as primitives too, each with
   * the methods to count: `[[key, ['sign']]]`.
   */
  hosts?: readonly (readonly [object, readonly string[]])[];
}

export interface LockPointReport {
  /** The primitives an unlocked run starts, in order. */
  readonly primitives: readonly string[];
}

/**
 * Locks a guarded operation at every primitive it starts, in turn: one
 * unlocked run counts its primitives (WebCrypto, ML-KEM, ML-DSA and any
 * host key), then for each N from 0 to that count a run locks as the Nth
 * starts (N = 0: before the run, unless `guardFromStart`). Each such run
 * must reject with the lock error, and must start no primitive after the
 * Nth. Throws a description of the first point that does not hold.
 */
export async function everyLockPoint(
  options: LockPointOptions
): Promise<LockPointReport> {
  let started: string[] = [];
  let lockAt = -1;
  const restores: (() => void)[] = [];
  const count = (target: object, name: string, what: string) => {
    const owner = target as Record<string, unknown>;
    const own = Object.prototype.hasOwnProperty.call(owner, name);
    const previous = owner[name] as (...args: unknown[]) => unknown;
    owner[name] = function (this: unknown, ...args: unknown[]) {
      if (options.counting?.() ?? true) {
        started.push(what);
        if (started.length === lockAt) options.lock();
      }
      return previous.apply(this ?? target, args);
    };
    restores.push(() => {
      if (own) owner[name] = previous;
      else delete owner[name];
    });
  };
  const subtle = globalThis.crypto.subtle;
  for (const name of SUBTLE_PRIMITIVES) count(subtle, name, `subtle.${name}`);
  for (const name of ['keygen', 'encapsulate', 'decapsulate']) {
    count(mlKem768, name, `mlKem768.${name}`);
  }
  for (const name of ['keygen', 'sign', 'verify']) {
    count(mlDsa65, name, `mlDsa65.${name}`);
  }
  for (const [key, names] of options.hosts ?? []) {
    for (const name of names) count(key, name, `host.${name}`);
  }
  try {
    options.reset();
    started = [];
    lockAt = -1;
    try {
      await options.run();
    } catch (error) {
      if (!options.isBoundary?.(error)) {
        throw new Error('The unlocked run failed', { cause: error });
      }
    }
    const primitives = [...started];
    if (primitives.length === 0) {
      throw new Error('The unlocked run started no primitive');
    }
    for (let n = options.guardFromStart ? 1 : 0; n <= primitives.length; n++) {
      options.reset();
      started = [];
      lockAt = n;
      if (n === 0) options.lock();
      const at = n === 0 ? 'before the run' : `at ${n} (${primitives[n - 1]})`;
      let outcome: { error: unknown } | null = null;
      try {
        await options.run();
      } catch (error) {
        outcome = { error };
      }
      if (!outcome) throw new Error(`A lock ${at} let the operation finish`);
      if (!options.isLockError(outcome.error)) {
        throw new Error(`A lock ${at} ended the operation with another error`, {
          cause: outcome.error
        });
      }
      if (started.length !== n) {
        throw new Error(
          `A lock ${at} started ${started.length - n} more: ${started
            .slice(n)
            .join(', ')}`
        );
      }
    }
    return { primitives };
  } finally {
    options.reset();
    for (const restore of restores.reverse()) restore();
  }
}
