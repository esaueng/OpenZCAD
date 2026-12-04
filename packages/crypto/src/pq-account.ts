/**
 * Account-key formats of ADR-024's per-account post-quantum switch: the
 * `unlock-target-key` version 2 wrap of a migrated credential's target, and
 * the key check of the historical unlock an un-migrated credential gets
 * after the floor (README, Key wrapping and Post-quantum switch).
 */

import {
  concatBytes,
  copyBytes,
  equalBytes,
  snapshotBytes,
  type Bytes
} from './bytes';
import { accountKeyCommitment } from './devices';
import { E2eeError } from './errors';
import { HASH_BYTES } from './header';
import { ML_KEM_768_SEED_BYTES, snapshotMlKemSeed } from './ml-kem';
import type { GuardOptions, KeyMaterial } from './primitives';
import {
  MAX_PRIVATE_KEY_BYTES,
  isUnlockTargetKeyV2,
  snapshotContext,
  unwrapKey,
  wrapKey,
  type UnwrapKeyOptions,
  type WrapContext
} from './wrap';

/** An `unlock-target-key` version 2 context. */
export type UnlockTargetKeyV2Context = Extract<
  WrapContext,
  { purpose: 'unlock-target-key'; version: 2 }
>;

/** A migrated unlock target's two private halves. */
export interface UnlockTargetPrivateKeysV2 {
  /** The target's P-256 ECDH private key, PKCS #8 bytes. */
  readonly ecdhPrivateKey: Uint8Array;
  /** The target's 64-byte ML-KEM-768 seed `d ‖ z`. */
  readonly mlKemSeed: Uint8Array;
}

/**
 * The caller's context, copied once and checked as copied: the same copy
 * goes to the wrap, so a field the copy drops (a non-enumerable `version`,
 * say) cannot pass the check and then turn the wrap into version 1.
 */
function snapshotV2Context(
  context: UnlockTargetKeyV2Context
): UnlockTargetKeyV2Context {
  const own = snapshotContext(context);
  if (!isUnlockTargetKeyV2(own)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected an unlock-target-key version 2 context'
    );
  }
  return own;
}

/**
 * Wraps a migrated target's private halves under its method's secret (the
 * recovery key or a passkey PRF output) as `unlock-target-key` version 2:
 * Wrap 1 (AES-256-GCM) of `64-byte ML-KEM-768 seed | PKCS #8 ECDH key`,
 * whose context binds the identity key hash, the identity ML-DSA key hash
 * and the PQ floor entry hash.
 */
export async function wrapUnlockTargetKeyV2(
  secret: KeyMaterial,
  keys: UnlockTargetPrivateKeysV2,
  context: UnlockTargetKeyV2Context,
  /** The caller's operation guard (`GuardOptions`), as `wrapKey` takes it. */
  options?: GuardOptions
): Promise<Bytes> {
  // Copy every caller value before the first await.
  const own = snapshotV2Context(context);
  const seed = snapshotMlKemSeed(keys?.mlKemSeed);
  const pkcs8 = snapshotBytes(
    keys?.ecdhPrivateKey,
    'ECDH private key',
    MAX_PRIVATE_KEY_BYTES - ML_KEM_768_SEED_BYTES
  );
  if (pkcs8.byteLength === 0) {
    throw new E2eeError('invalid-argument', 'The ECDH private key is empty');
  }
  const plaintext = concatBytes(seed, pkcs8);
  seed.fill(0);
  pkcs8.fill(0);
  try {
    // `wrapKey` copies the secret before its first await.
    return await wrapKey(secret, plaintext, own, options);
  } finally {
    plaintext.fill(0);
  }
}

/**
 * Opens an `unlock-target-key` version 2 wrap. A wrong secret, any other
 * context (a version 1 context, another floor entry hash or identity ML-DSA
 * key hash included) or altered bytes fail with `authentication-failed`.
 */
export async function unwrapUnlockTargetKeyV2(
  secret: KeyMaterial,
  wrapped: Uint8Array,
  context: UnlockTargetKeyV2Context,
  /** `assertActive`: the caller's guard, as `unwrapKey` checks it. */
  options: UnwrapKeyOptions = {}
): Promise<{ readonly ecdhPrivateKey: Bytes; readonly mlKemSeed: Bytes }> {
  const own = snapshotV2Context(context);
  const opened = await unwrapKey(secret, wrapped, own, options);
  try {
    return {
      mlKemSeed: copyBytes(opened.subarray(0, ML_KEM_768_SEED_BYTES)),
      ecdhPrivateKey: copyBytes(opened.subarray(ML_KEM_768_SEED_BYTES))
    };
  } finally {
    opened.fill(0);
  }
}

/**
 * The historical unlock's key check (ADR-024, Per-credential migration).
 * An un-migrated credential's retained Seal 1 `account-key` record holds
 * the last pre-floor account key K₁, which the current device-list head
 * no longer commits to. This checks an opened K₁ against
 * `lastPreFloorCommitment`, the `accountKeyCommitment` of the last entry
 * before the floor in the verified chain (the caller finds it there), not
 * against the current head. Anyone can seal to a public key, so a key that
 * does not match was not the account's: `authentication-failed`. A match
 * makes K₁ historical, not current: it only opens wraps made under it or
 * older keys, and never wraps anything.
 */
export async function checkHistoricalAccountKey(
  accountKey: Uint8Array,
  lastPreFloorCommitment: Uint8Array,
  options?: GuardOptions
): Promise<void> {
  // Both are copied before the first await.
  const expected = snapshotBytes(
    lastPreFloorCommitment,
    'Account key commitment',
    HASH_BYTES
  );
  if (expected.byteLength !== HASH_BYTES) {
    throw new E2eeError(
      'invalid-argument',
      `An account key commitment is ${HASH_BYTES} bytes`
    );
  }
  const commitment = await accountKeyCommitment(accountKey, options);
  if (!equalBytes(commitment, expected)) {
    throw new E2eeError(
      'authentication-failed',
      'The account key is not the one the last entry before the post-quantum floor commits to'
    );
  }
}
