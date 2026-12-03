/**
 * The version 2 identity fingerprint (ADR-024, Per-account switch and the
 * PQ floor): a switched identity is extended, not replaced, so its version
 * 1 fingerprint (`identityFingerprint`, the P-256 key alone) stays valid.
 * Version 2 covers both halves, and Settings offers it for optional
 * re-verification, which full post-quantum assurance against a contact
 * first seen after a CRQC needs.
 *
 * `SHA-256(label "v2 identity fingerprint" | publicKeyHash(P-256 identity
 * key) | pqPublicKeyHash(ML-DSA-65 identity key))`, shown as the same 40
 * digits as version 1. Its own label keeps it from ever equalling a
 * version 1 fingerprint.
 */
import { concatBytes, label, type Bytes } from './bytes';
import { formatComparisonCode, publicKeyHash } from './codes';
import { pqPublicKeyHash } from './devices-pq';
import { sha256 } from './primitives';
import { E2eeError } from './errors';

export async function identityFingerprintV2(
  identityPublicKey: Uint8Array,
  identityMlDsaPublicKey: Uint8Array
): Promise<{ hash: Bytes; code: string }> {
  // Both keys are validated and copied before their first await.
  const [classical, mlDsa] = await Promise.all([
    publicKeyHash(identityPublicKey),
    pqPublicKeyHash('ML-DSA-65', identityMlDsaPublicKey)
  ]);
  return identityFingerprintV2FromHashes(classical, mlDsa);
}

/**
 * The same fingerprint from the two key hashes a verified version 4 device
 * list already carries (`identityKeyHash`, `identityMlDsaKeyHash`).
 */
export async function identityFingerprintV2FromHashes(
  identityKeyHash: Uint8Array,
  identityMlDsaKeyHash: Uint8Array
): Promise<{ hash: Bytes; code: string }> {
  if (identityKeyHash.length !== 32 || identityMlDsaKeyHash.length !== 32) {
    throw new E2eeError(
      'invalid-argument',
      'Identity key hashes must be 32 bytes'
    );
  }
  const hash = await sha256(
    concatBytes(
      label('v2 identity fingerprint'),
      identityKeyHash,
      identityMlDsaKeyHash
    )
  );
  return { hash, code: formatComparisonCode(hash) };
}
