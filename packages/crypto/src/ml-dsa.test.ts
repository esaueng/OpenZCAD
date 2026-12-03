/**
 * ML-DSA-65 known-answer tests: the dependency behind `mlDsa65` must match
 * FIPS 204 byte for byte.
 *
 * Vectors: NIST ACVP, usnistgov/ACVP-Server `gen-val/json-files/
 * ML-DSA-keyGen-FIPS204`, `ML-DSA-sigGen-FIPS204` and
 * `ML-DSA-sigVer-FIPS204` (`internalProjection.json`, vsId 42, commit
 * c719d09b), ML-DSA-65 groups only, trimmed into `ml-dsa-65-acvp.json`.
 * Large outputs (pk, sk, signatures) are kept as SHA-256 digests of the
 * ACVP values.
 */
import { readFileSync } from 'node:fs';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from './bytes';
import { E2eeError, type E2eeErrorCode } from './errors';
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SEED_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  ML_DSA_65_SIGNING_RANDOMNESS_BYTES,
  generateMlDsa65KeyPair,
  mlDsa65,
  mlDsa65PublicKey,
  snapshotMlDsaPublicKey
} from './ml-dsa';
import { sha256 } from './primitives';
import { patternBytes } from './test-support';

interface AcvpVectors {
  readonly keyGen: readonly {
    tcId: number;
    seed: string;
    pkSha256: string;
    skSha256: string;
  }[];
  readonly sigGen: readonly {
    tcId: number;
    signatureInterface: 'internal' | 'external';
    deterministic: boolean;
    sk: string;
    message: string;
    context?: string;
    rnd?: string;
    signatureSha256: string;
  }[];
  readonly sigVer: readonly {
    tcId: number;
    signatureInterface: 'internal' | 'external';
    testPassed: boolean;
    reason: string;
    pk: string;
    message: string;
    context?: string;
    signature: string;
  }[];
}

const ACVP = JSON.parse(
  readFileSync(new URL('./ml-dsa-65-acvp.json', import.meta.url), 'utf8')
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

describe('ML-DSA-65 ACVP known answers (FIPS 204)', () => {
  it('has the FIPS 204 sizes', () => {
    expect(ml_dsa65.lengths.publicKey).toBe(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(ml_dsa65.lengths.signature).toBe(ML_DSA_65_SIGNATURE_BYTES);
    expect(ml_dsa65.lengths.seed).toBe(ML_DSA_65_SEED_BYTES);
    expect(ML_DSA_65_PUBLIC_KEY_BYTES).toBe(1952);
    expect(ML_DSA_65_SIGNATURE_BYTES).toBe(3309);
    expect(ML_DSA_65_SEED_BYTES).toBe(32);
    expect(ML_DSA_65_SIGNING_RANDOMNESS_BYTES).toBe(32);
  });

  it('keyGen: the seed ξ expands to the ACVP pk and sk', async () => {
    expect(ACVP.keyGen.length).toBeGreaterThan(0);
    for (const vector of ACVP.keyGen) {
      const seed = fromHex(vector.seed);
      const { publicKey } = await mlDsa65.keygen(seed);
      expect(await digest(publicKey), `tcId ${vector.tcId} pk`).toBe(
        vector.pkSha256
      );
      expect(await digest(await mlDsa65PublicKey(seed))).toBe(vector.pkSha256);
      // The signing key `sign` expands from the stored seed.
      expect(
        await digest(ml_dsa65.keygen(seed).secretKey),
        `tcId ${vector.tcId} sk`
      ).toBe(vector.skSha256);
    }
  });

  it('sigGen: deterministic and hedged, internal and pure with a context, give the ACVP signature', async () => {
    const kinds = ACVP.sigGen.map(
      (v) => `${v.signatureInterface}/${v.deterministic}`
    );
    expect(kinds).toEqual(
      expect.arrayContaining([
        'internal/true',
        'internal/false',
        'external/true',
        'external/false'
      ])
    );
    for (const vector of ACVP.sigGen) {
      const sk = fromHex(vector.sk);
      const message = fromHex(vector.message);
      // ACVP's deterministic variant is rnd = 32 zero bytes (FIPS 204 §3.4).
      const rnd = vector.rnd
        ? fromHex(vector.rnd)
        : new Uint8Array(ML_DSA_65_SIGNING_RANDOMNESS_BYTES);
      const signature =
        vector.signatureInterface === 'internal'
          ? ml_dsa65.internal.sign(message, sk, { extraEntropy: rnd })
          : ml_dsa65.sign(message, sk, {
              context: fromHex(vector.context ?? ''),
              extraEntropy: rnd
            });
      expect(await digest(signature), `tcId ${vector.tcId}`).toBe(
        vector.signatureSha256
      );
    }
  });

  it('sigVer: accepts the valid and refuses the modified signatures through mlDsa65', async () => {
    const reasons = ACVP.sigVer.map((v) => v.reason);
    for (const reason of [
      'modified signature - hint',
      'modified signature - commitment',
      'modified signature - z',
      'modified message'
    ]) {
      expect(reasons).toContain(reason);
    }
    expect(ACVP.sigVer.some((v) => v.testPassed)).toBe(true);
    for (const vector of ACVP.sigVer) {
      const pk = fromHex(vector.pk);
      const message = fromHex(vector.message);
      const signature = fromHex(vector.signature);
      const verified =
        vector.signatureInterface === 'internal'
          ? ml_dsa65.internal.verify(signature, message, pk)
          : await mlDsa65.verify(
              pk,
              message,
              signature,
              fromHex(vector.context ?? '')
            );
      expect(verified, `tcId ${vector.tcId} (${vector.reason})`).toBe(
        vector.testPassed
      );
    }
  });

  it('sigVer: a valid pure signature fails under another context string', async () => {
    const valid = ACVP.sigVer.find(
      (v) => v.testPassed && v.signatureInterface === 'external'
    )!;
    expect(
      await mlDsa65.verify(
        fromHex(valid.pk),
        fromHex(valid.message),
        fromHex(valid.signature),
        new Uint8Array()
      )
    ).toBe(false);
  });
});

describe('ML-DSA-65 keys', () => {
  it('generates a 32-byte seed and the public key it expands to', async () => {
    const pair = await generateMlDsa65KeyPair();
    expect(pair.seed.byteLength).toBe(ML_DSA_65_SEED_BYTES);
    expect(pair.publicKey.byteLength).toBe(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(await mlDsa65PublicKey(pair.seed)).toEqual(pair.publicKey);
    const other = await generateMlDsa65KeyPair();
    expect(other.seed).not.toEqual(pair.seed);
  });

  it('round-trips through the internal interface, bound to the context', async () => {
    const pair = await generateMlDsa65KeyPair();
    const message = patternBytes(100, 5);
    const context = patternBytes(20, 9);
    const signature = await mlDsa65.sign(
      pair.seed,
      message,
      context,
      patternBytes(32, 7)
    );
    expect(signature.byteLength).toBe(ML_DSA_65_SIGNATURE_BYTES);
    expect(
      await mlDsa65.verify(pair.publicKey, message, signature, context)
    ).toBe(true);
    expect(
      await mlDsa65.verify(pair.publicKey, message, signature, new Uint8Array())
    ).toBe(false);
    expect(
      await mlDsa65.verify(
        pair.publicKey,
        patternBytes(100, 6),
        signature,
        context
      )
    ).toBe(false);
    // The same randomness gives the same signature; other randomness, another.
    expect(
      await mlDsa65.sign(pair.seed, message, context, patternBytes(32, 7))
    ).toEqual(signature);
    expect(
      await mlDsa65.sign(pair.seed, message, context, patternBytes(32, 8))
    ).not.toEqual(signature);
    // A signature of the wrong length is invalid, not an exception.
    expect(
      await mlDsa65.verify(
        pair.publicKey,
        message,
        signature.subarray(1),
        context
      )
    ).toBe(false);
  });

  it('refuses a seed of the wrong size or type', async () => {
    for (const seed of [
      patternBytes(31),
      patternBytes(33),
      new Uint8Array(),
      'seed' as unknown as Uint8Array
    ]) {
      await rejectsWith(mlDsa65PublicKey(seed), 'invalid-argument');
    }
  });

  it('refuses a public key of the wrong size as malformed', () => {
    for (const key of [patternBytes(1951), patternBytes(1953)]) {
      expect(() => snapshotMlDsaPublicKey(key)).toThrow(
        expect.objectContaining({ code: 'malformed' })
      );
    }
    expect(() => snapshotMlDsaPublicKey('key')).toThrow(
      expect.objectContaining({ code: 'invalid-argument' })
    );
  });

  it('leaves the caller seed untouched', async () => {
    const seed = patternBytes(32, 3);
    await mlDsa65PublicKey(seed);
    expect(seed).toEqual(patternBytes(32, 3));
  });
});
