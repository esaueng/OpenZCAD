/**
 * ML-KEM-768 known-answer tests: the dependency behind `mlKem768` must
 * match FIPS 203 byte for byte.
 *
 * Vectors: NIST ACVP, usnistgov/ACVP-Server `gen-val/json-files/
 * ML-KEM-keyGen-FIPS203` and `ML-KEM-encapDecap-FIPS203`
 * (`internalProjection.json`, vsId 42, commit c719d09b), ML-KEM-768 groups
 * only, trimmed into `ml-kem-768-acvp.json`. Large outputs (ek, dk, c) are
 * kept as SHA-256 digests of the ACVP values.
 */
import { readFileSync } from 'node:fs';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from './bytes';
import { E2eeError, type E2eeErrorCode } from './errors';
import {
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  ML_KEM_768_SEED_BYTES,
  ML_KEM_768_SHARED_SECRET_BYTES,
  generateMlKem768KeyPair,
  isCanonicalMlKem768PublicKey,
  mlKem768,
  mlKem768PublicKey
} from './ml-kem';
import { sha256 } from './primitives';
import { patternBytes } from './test-support';

interface AcvpVectors {
  readonly keyGen: readonly {
    tcId: number;
    d: string;
    z: string;
    ekSha256: string;
    dkSha256: string;
  }[];
  readonly encapsulation: readonly {
    tcId: number;
    ek: string;
    m: string;
    cSha256: string;
    k: string;
  }[];
  readonly decapsulation: readonly {
    tcId: number;
    reason: string;
    dk: string;
    c: string;
    k: string;
  }[];
  readonly encapsulationKeyCheck: readonly {
    tcId: number;
    reason: string;
    testPassed: boolean;
    ek: string;
  }[];
}

const ACVP = JSON.parse(
  readFileSync(new URL('./ml-kem-768-acvp.json', import.meta.url), 'utf8')
) as AcvpVectors;

const digest = async (bytes: Uint8Array) => toHex(await sha256(bytes));

async function rejectsWith(promise: Promise<unknown>, code: E2eeErrorCode) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(E2eeError);
  expect((error as E2eeError).code).toBe(code);
}

describe('ML-KEM-768 ACVP known answers (FIPS 203)', () => {
  it('has the FIPS 203 sizes', () => {
    expect(ml_kem768.lengths.publicKey).toBe(ML_KEM_768_PUBLIC_KEY_BYTES);
    expect(ml_kem768.lengths.cipherText).toBe(ML_KEM_768_CIPHERTEXT_BYTES);
    expect(ml_kem768.lengths.seed).toBe(ML_KEM_768_SEED_BYTES);
    expect(ML_KEM_768_PUBLIC_KEY_BYTES).toBe(1184);
    expect(ML_KEM_768_CIPHERTEXT_BYTES).toBe(1088);
    expect(ML_KEM_768_SHARED_SECRET_BYTES).toBe(32);
    expect(ML_KEM_768_SEED_BYTES).toBe(64);
  });

  it('keyGen: the seed d ‖ z expands to the ACVP ek and dk', async () => {
    expect(ACVP.keyGen.length).toBeGreaterThan(0);
    for (const vector of ACVP.keyGen) {
      const seed = fromHex(vector.d + vector.z);
      const { publicKey } = await mlKem768.keygen(seed);
      expect(await digest(publicKey), `tcId ${vector.tcId} ek`).toBe(
        vector.ekSha256
      );
      expect(await digest(await mlKem768PublicKey(seed))).toBe(vector.ekSha256);
      // The decapsulation key `decapsulate` expands from the stored seed.
      expect(
        await digest(ml_kem768.keygen(seed).secretKey),
        `tcId ${vector.tcId} dk`
      ).toBe(vector.dkSha256);
    }
  });

  it('encapsulation: fixed randomness m gives the ACVP c and K', async () => {
    expect(ACVP.encapsulation.length).toBeGreaterThan(0);
    for (const vector of ACVP.encapsulation) {
      const { ciphertext, sharedSecret } = await mlKem768.encapsulate(
        fromHex(vector.ek),
        fromHex(vector.m)
      );
      expect(await digest(ciphertext), `tcId ${vector.tcId} c`).toBe(
        vector.cSha256
      );
      expect(toHex(sharedSecret), `tcId ${vector.tcId} K`).toBe(vector.k);
    }
  });

  it('decapsulation: valid and implicitly rejected ciphertexts give the ACVP K', () => {
    const reasons = ACVP.decapsulation.map((vector) => vector.reason);
    expect(reasons).toContain('valid decapsulation');
    expect(reasons).toContain('modified ciphertext');
    for (const vector of ACVP.decapsulation) {
      expect(
        toHex(ml_kem768.decapsulate(fromHex(vector.c), fromHex(vector.dk))),
        `tcId ${vector.tcId} (${vector.reason})`
      ).toBe(vector.k);
    }
  });

  it('encapsulation key check: refuses an ek that fails the modulus check', async () => {
    const outcomes = ACVP.encapsulationKeyCheck.map((v) => v.testPassed);
    expect(outcomes).toEqual(expect.arrayContaining([true, false]));
    for (const vector of ACVP.encapsulationKeyCheck) {
      const key = fromHex(vector.ek);
      expect(isCanonicalMlKem768PublicKey(key), `tcId ${vector.tcId}`).toBe(
        vector.testPassed
      );
      const sealing = mlKem768.encapsulate(key, patternBytes(32));
      if (vector.testPassed) {
        await expect(sealing).resolves.toBeDefined();
      } else {
        await rejectsWith(sealing, 'malformed');
      }
    }
  });
});

describe('ML-KEM-768 keys', () => {
  it('rejects a public key with one coefficient equal to q', async () => {
    const key = await mlKem768PublicKey(patternBytes(64));
    expect(isCanonicalMlKem768PublicKey(key)).toBe(true);
    // 3329 = 0xd01. Preserve the high nibble of the second coefficient.
    const unreduced = key.slice();
    unreduced[0] = 0x01;
    unreduced[1] = (unreduced[1]! & 0xf0) | 0x0d;
    expect(isCanonicalMlKem768PublicKey(unreduced)).toBe(false);
  });

  it('generates a 64-byte seed and the public key it expands to', async () => {
    const pair = await generateMlKem768KeyPair();
    expect(pair.seed.byteLength).toBe(ML_KEM_768_SEED_BYTES);
    expect(pair.publicKey.byteLength).toBe(ML_KEM_768_PUBLIC_KEY_BYTES);
    expect(await mlKem768PublicKey(pair.seed)).toEqual(pair.publicKey);
    const other = await generateMlKem768KeyPair();
    expect(other.seed).not.toEqual(pair.seed);
  });

  it('round-trips through the internal interface', async () => {
    const pair = await generateMlKem768KeyPair();
    const { ciphertext, sharedSecret } = await mlKem768.encapsulate(
      pair.publicKey,
      patternBytes(32, 7)
    );
    expect(ciphertext.byteLength).toBe(ML_KEM_768_CIPHERTEXT_BYTES);
    expect(sharedSecret.byteLength).toBe(ML_KEM_768_SHARED_SECRET_BYTES);
    expect(await mlKem768.decapsulate(ciphertext, pair.seed)).toEqual(
      sharedSecret
    );
    // A different seed gets the implicit-rejection secret, not an error.
    const other = await generateMlKem768KeyPair();
    expect(await mlKem768.decapsulate(ciphertext, other.seed)).not.toEqual(
      sharedSecret
    );
  });

  it('refuses a seed of the wrong size or type', async () => {
    for (const seed of [
      patternBytes(63),
      patternBytes(65),
      new Uint8Array(),
      'seed' as unknown as Uint8Array
    ]) {
      await rejectsWith(mlKem768PublicKey(seed), 'invalid-argument');
    }
  });

  it('leaves the caller seed untouched', async () => {
    const seed = patternBytes(64, 3);
    await mlKem768PublicKey(seed);
    expect(seed).toEqual(patternBytes(64, 3));
  });
});
