/**
 * Hybrid statement signatures (ADR-024, Hybrid signatures; README,
 * Hybrid signatures): an ECDSA P-256 signature and an ML-DSA-65 signature
 * over the same labelled statement, both of which must verify. Its own
 * module, so code that only signs version 1 statements never reaches the
 * ML-DSA implementation. Post-floor account-scoped statements use the
 * hybrid form.
 */

import {
  asBytes,
  concatBytes,
  copyBytes,
  label,
  snapshotBytes,
  type Bytes
} from './bytes';
import type { StatementKind } from './devices';
import { E2eeError } from './errors';
import {
  ecdsaSign,
  externalMlDsaSign,
  isExternalMlDsaSigningKey,
  isSigningPrivateKey,
  type ExternalMlDsaSigningKey,
  type SigningPrivateKey
} from './external-keys';
import {
  P256_PUBLIC_KEY_BYTES,
  importSigningPublicKey,
  isP256Key
} from './keys';
import {
  ML_DSA_65_SIGNATURE_BYTES,
  ML_DSA_65_SIGNING_RANDOMNESS_BYTES,
  guardedMlDsa65,
  mlDsa65,
  snapshotMlDsaPublicKey,
  snapshotMlDsaSeed
} from './ml-dsa';
import {
  primitivesFor,
  subtle,
  systemRandom,
  type RandomSource
} from './primitives';

/**
 * Hybrid signature: `u8 2 | 64-byte ECDSA P-256 r || s | 3309-byte
 * ML-DSA-65 signature`. Unforgeable while either ECDSA P-256 or ML-DSA-65
 * holds.
 */
export const HYBRID_SIGNATURE_VERSION = 2;
const ECDSA_SIGNATURE_BYTES = 64;
/** A hybrid signature's exact length. */
export const HYBRID_SIGNATURE_BYTES =
  1 + ECDSA_SIGNATURE_BYTES + ML_DSA_65_SIGNATURE_BYTES;
/** The FIPS 204 context string of the ML-DSA half. */
const ML_DSA_CONTEXT = label('hybrid');
/**
 * The statement kinds that take a hybrid signature: ADR-024's
 * account-scoped kinds. Project-scoped kinds stay version 1 in stage (b).
 * Checked at run time, because the label and the statement are joined with
 * no delimiter: an arbitrary caller-chosen kind could end in another kind's
 * label suffix and sign the same bytes.
 */
/** @internal */
export const HYBRID_STATEMENT_KINDS = Object.freeze([
  'device list',
  'identity transition',
  'device approval grant',
  'revocation cutoffs',
  'contacts list',
  'sealed contacts list',
  'account record write'
] as const satisfies readonly StatementKind[]);

/** @internal What a hybrid-signed statement is, for its label. */
export type HybridStatementKind = (typeof HYBRID_STATEMENT_KINDS)[number];

/** Signs a hybrid signature: both private halves of one signer. */
export interface HybridSigningKey {
  /** A P-256 ECDSA `CryptoKey`, or a desktop key the native host holds. */
  readonly ecdsaPrivateKey: SigningPrivateKey;
  /**
   * The 32-byte ML-DSA-65 seed ξ, the stored private key, or a desktop
   * device key the native host holds and signs with (hedged, under the
   * same context string).
   */
  readonly mlDsaSeed: Uint8Array | ExternalMlDsaSigningKey;
  /**
   * The caller's operation guard: throws to stop the signature. Checked
   * synchronously as signing starts and again between the ECDSA and the
   * ML-DSA half, so an operation that ends (a lock) while the first half
   * runs starts no second one. Optional; never part of a signature.
   */
  readonly assertActive?: () => void;
}

/** Verifies a hybrid signature: both public halves of one signer. */
export interface HybridVerifyingKeys {
  /** The signer's P-256 ECDSA public key, raw (65 bytes) or imported. */
  readonly ecdsaPublicKey: Uint8Array | CryptoKey;
  /** The signer's 1952-byte ML-DSA-65 public key. */
  readonly mlDsaPublicKey: Uint8Array;
}

/**
 * `M'`, what both halves sign: `label "v2 <kind> hybrid signature" |
 * statement`. Version 1 signs `label "v1 <kind> signature" | statement`,
 * so the ECDSA half alone is never a version 1 signature over the same
 * bytes.
 */
function hybridMessage(
  kind: HybridStatementKind,
  statement: Uint8Array
): Bytes {
  if (!(HYBRID_STATEMENT_KINDS as readonly unknown[]).includes(kind)) {
    throw new E2eeError('invalid-argument', 'Unknown statement kind');
  }
  if (!(statement instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', 'A statement is a Uint8Array');
  }
  return concatBytes(label(`v2 ${kind} hybrid signature`), statement);
}

/**
 * Signs `statement` as `kind` with both halves of `signer`. The ML-DSA
 * half is hedged: each signature draws fresh randomness.
 */
export async function signHybrid(
  kind: HybridStatementKind,
  statement: Uint8Array,
  signer: HybridSigningKey
): Promise<Bytes> {
  return signHybridWith(kind, statement, signer, systemRandom);
}

/** @internal `signHybrid` with injected ML-DSA randomness, for vectors. */
export async function signHybridWith(
  kind: HybridStatementKind,
  statement: Uint8Array,
  signer: HybridSigningKey,
  random: RandomSource
): Promise<Bytes> {
  // Read every input before the first await.
  const message = hybridMessage(kind, statement);
  const ecdsaPrivateKey = signer?.ecdsaPrivateKey;
  if (!isSigningPrivateKey(ecdsaPrivateKey)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDSA private key with the sign usage'
    );
  }
  const mlDsaKey = signer.mlDsaSeed;
  const assertActive = signer.assertActive;
  if (assertActive !== undefined && typeof assertActive !== 'function') {
    throw new E2eeError('invalid-argument', 'A signer guard is a function');
  }
  // Every primitive below runs under the guard (`Primitives`).
  const p = primitivesFor({ assertActive });
  const mlDsa = guardedMlDsa65(p);
  // Before either half: a caller's earlier awaits may have outlived its
  // operation.
  p.check();
  if (isExternalMlDsaSigningKey(mlDsaKey)) {
    // The native host draws the hedging randomness itself; `random` is
    // only for a seed signed here. Its half is verified against the public
    // key it names before anything is returned, so a host that signed the
    // wrong message or context, or with another key, is refused here, not
    // by a verifier later.
    const publicKey = snapshotMlDsaPublicKey(mlDsaKey.publicKey);
    const rs = await ecdsaSign(ecdsaPrivateKey, message, p);
    const pq = await externalMlDsaSign(mlDsaKey, message, ML_DSA_CONTEXT, p);
    if (!(await mlDsa.verify(publicKey, message, pq, ML_DSA_CONTEXT))) {
      throw new E2eeError(
        'invalid-argument',
        'The ML-DSA host key returned a signature that does not verify'
      );
    }
    return concatBytes(Uint8Array.of(HYBRID_SIGNATURE_VERSION), rs, pq);
  }
  const seed = snapshotMlDsaSeed(mlDsaKey);
  let randomness: Bytes | undefined;
  try {
    randomness = random(ML_DSA_65_SIGNING_RANDOMNESS_BYTES);
    if (
      !(randomness instanceof Uint8Array) ||
      randomness.byteLength !== ML_DSA_65_SIGNING_RANDOMNESS_BYTES
    ) {
      throw new E2eeError(
        'invalid-argument',
        `ML-DSA signing randomness is ${ML_DSA_65_SIGNING_RANDOMNESS_BYTES} bytes`
      );
    }
    const rs = await ecdsaSign(ecdsaPrivateKey, message, p);
    // The seed is not used once the operation ended.
    const pq = await mlDsa.sign(seed, message, ML_DSA_CONTEXT, randomness);
    if (pq.byteLength !== ML_DSA_65_SIGNATURE_BYTES) {
      throw new E2eeError(
        'invalid-argument',
        'The ML-DSA implementation returned a malformed signature'
      );
    }
    return concatBytes(Uint8Array.of(HYBRID_SIGNATURE_VERSION), rs, pq);
  } finally {
    seed.fill(0);
    randomness?.fill(0);
  }
}

/** Reads the ECDSA key once; raw bytes are copied before any await. */
function snapshotEcdsaPublicKey(value: unknown): Bytes | CryptoKey {
  if (value instanceof Uint8Array) {
    return snapshotBytes(
      value,
      'ECDSA public key',
      P256_PUBLIC_KEY_BYTES,
      'malformed'
    );
  }
  // Without the verify usage `subtle.verify` throws, which would read as a
  // bad signature rather than an unusable key.
  if (
    !isP256Key(value, 'ECDSA', 'public') ||
    !value.usages?.includes('verify')
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDSA public key with the verify usage'
    );
  }
  return value;
}

/**
 * Whether `signature` is a hybrid signature of `kind` over `statement` by
 * the signer whose public keys are `publicKeys`: true only when both the
 * ECDSA half and the ML-DSA half verify. Throws `unsupported-version` for
 * any other version byte (a version 1 signature included), `malformed` for
 * a wrong length or a malformed public key.
 */
export async function verifyHybrid(
  kind: HybridStatementKind,
  statement: Uint8Array,
  signature: Uint8Array,
  publicKeys: HybridVerifyingKeys
): Promise<boolean> {
  // Read every input before the first await, so what is verified is what
  // was passed.
  const message = hybridMessage(kind, statement);
  if (!(signature instanceof Uint8Array) || signature.byteLength === 0) {
    throw new E2eeError('malformed', `${kind} signature is empty`);
  }
  if (signature[0] !== HYBRID_SIGNATURE_VERSION) {
    throw new E2eeError(
      'unsupported-version',
      `${kind} signature version ${signature[0]} is not a hybrid signature`
    );
  }
  if (signature.byteLength !== HYBRID_SIGNATURE_BYTES) {
    throw new E2eeError(
      'malformed',
      `${kind} hybrid signature has the wrong length`
    );
  }
  const own = copyBytes(signature);
  const rs = own.subarray(1, 1 + ECDSA_SIGNATURE_BYTES);
  const pq = own.subarray(1 + ECDSA_SIGNATURE_BYTES);
  const ecdsaPublicKey = snapshotEcdsaPublicKey(publicKeys?.ecdsaPublicKey);
  const mlDsaPublicKey = snapshotMlDsaPublicKey(publicKeys?.mlDsaPublicKey);
  const key =
    ecdsaPublicKey instanceof Uint8Array
      ? await importSigningPublicKey(ecdsaPublicKey)
      : ecdsaPublicKey;
  let ecdsaValid: boolean;
  try {
    ecdsaValid = await subtle().verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      asBytes(rs),
      message
    );
  } catch {
    // Engines differ on out-of-range r or s: Node returns false, others may
    // throw. Either way the signature is not valid.
    ecdsaValid = false;
  }
  // Both halves must verify; neither alone is accepted.
  if (!ecdsaValid) return false;
  return mlDsa65.verify(mlDsaPublicKey, message, pq, ML_DSA_CONTEXT);
}
