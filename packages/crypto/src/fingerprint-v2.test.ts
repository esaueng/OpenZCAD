import { describe, expect, it } from 'vitest';
import { concatBytes, label } from './bytes';
import { identityFingerprint, publicKeyHash } from './codes';
import { pqPublicKeyHash } from './devices-pq';
import { E2eeError } from './errors';
import {
  identityFingerprintV2,
  identityFingerprintV2FromHashes
} from './fingerprint-v2';
import { exportPublicKey, generateSigningKeyPair } from './keys';
import { generateMlDsa65KeyPair } from './ml-dsa';
import { sha256 } from './primitives';

describe('the version 2 identity fingerprint', () => {
  it('covers both halves of a switched identity and never equals version 1', async () => {
    const ecdsa = await exportPublicKey(
      (await generateSigningKeyPair()).publicKey
    );
    const other = await exportPublicKey(
      (await generateSigningKeyPair()).publicKey
    );
    const mlDsa = (await generateMlDsa65KeyPair()).publicKey;
    const otherMlDsa = (await generateMlDsa65KeyPair()).publicKey;
    const v2 = await identityFingerprintV2(ecdsa, mlDsa);
    expect(v2.hash).toEqual(
      await sha256(
        concatBytes(
          label('v2 identity fingerprint'),
          await publicKeyHash(ecdsa),
          await pqPublicKeyHash('ML-DSA-65', mlDsa)
        )
      )
    );
    expect(v2.code).toMatch(/^(\d{5} ){7}\d{5}$/);
    expect(v2.code).not.toBe((await identityFingerprint(ecdsa)).code);
    expect((await identityFingerprintV2(other, mlDsa)).code).not.toBe(v2.code);
    expect((await identityFingerprintV2(ecdsa, otherMlDsa)).code).not.toBe(
      v2.code
    );
    expect((await identityFingerprintV2(ecdsa, mlDsa)).code).toBe(v2.code);
    await expect(
      identityFingerprintV2(ecdsa, mlDsa.subarray(1))
    ).rejects.toBeInstanceOf(E2eeError);
  });

  it('is the same from the key hashes a version 4 list carries', async () => {
    const ecdsa = await exportPublicKey(
      (await generateSigningKeyPair()).publicKey
    );
    const mlDsa = (await generateMlDsa65KeyPair()).publicKey;
    const fromHashes = await identityFingerprintV2FromHashes(
      await publicKeyHash(ecdsa),
      await pqPublicKeyHash('ML-DSA-65', mlDsa)
    );
    expect(fromHashes).toEqual(await identityFingerprintV2(ecdsa, mlDsa));
    await expect(
      identityFingerprintV2FromHashes(new Uint8Array(31), new Uint8Array(32))
    ).rejects.toBeInstanceOf(E2eeError);
  });
});
