import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it, vi } from 'vitest';
import { concatBytes, label } from './bytes';
import { signStatement, statementValid } from './devices';
import { E2eeError, type E2eeErrorCode } from './errors';
import type {
  ExternalMlDsaSigningKey,
  ExternalSigningKey
} from './external-keys';
import {
  HYBRID_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_VERSION,
  HYBRID_STATEMENT_KINDS,
  signHybrid,
  signHybridWith,
  verifyHybrid,
  type HybridSigningKey,
  type HybridVerifyingKeys
} from './hybrid-signature';
import { exportPublicKey, generateSigningKeyPair } from './keys';
import { generateMlDsa65KeyPair, mlDsa65 } from './ml-dsa';
import { patternBytes, queuedRandom } from './test-support';

const STATEMENT = patternBytes(200, 0x11);

async function rejectsWith(promise: Promise<unknown>, code: E2eeErrorCode) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(E2eeError);
  expect((error as E2eeError).code).toBe(code);
}

async function hybridPair(): Promise<{
  signer: HybridSigningKey & { mlDsaSeed: Uint8Array };
  keys: HybridVerifyingKeys;
  ecdsa: CryptoKeyPair;
}> {
  const ecdsa = await generateSigningKeyPair();
  const mlDsa = await generateMlDsa65KeyPair();
  return {
    ecdsa,
    signer: { ecdsaPrivateKey: ecdsa.privateKey, mlDsaSeed: mlDsa.seed },
    keys: {
      ecdsaPublicKey: await exportPublicKey(ecdsa.publicKey),
      mlDsaPublicKey: mlDsa.publicKey
    }
  };
}

const flip = (bytes: Uint8Array, index: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  out[index]! ^= 0x01;
  return out;
};

describe('hybrid signatures', () => {
  it('round-trips: u8 2 | r || s | ML-DSA-65 signature', async () => {
    const { signer, keys, ecdsa } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    expect(signature.byteLength).toBe(HYBRID_SIGNATURE_BYTES);
    expect(HYBRID_SIGNATURE_BYTES).toBe(1 + 64 + 3309);
    expect(signature[0]).toBe(HYBRID_SIGNATURE_VERSION);
    expect(await verifyHybrid('device list', STATEMENT, signature, keys)).toBe(
      true
    );
    // An imported ECDSA public key works as well as raw bytes.
    expect(
      await verifyHybrid('device list', STATEMENT, signature, {
        ...keys,
        ecdsaPublicKey: ecdsa.publicKey
      })
    ).toBe(true);
    // Hedged: signing again gives another signature that also verifies.
    const again = await signHybrid('device list', STATEMENT, signer);
    expect(again.subarray(65)).not.toEqual(signature.subarray(65));
    expect(await verifyHybrid('device list', STATEMENT, again, keys)).toBe(
      true
    );
  });

  it('signs with an external ECDSA key the native host holds', async () => {
    const { signer, keys, ecdsa } = await hybridPair();
    const external: ExternalSigningKey = {
      external: 'ecdsa-p256-sha256',
      sign: async (message) =>
        new Uint8Array(
          await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            ecdsa.privateKey,
            message
          )
        )
    };
    const signature = await signHybrid('contacts list', STATEMENT, {
      ...signer,
      ecdsaPrivateKey: external
    });
    expect(
      await verifyHybrid('contacts list', STATEMENT, signature, keys)
    ).toBe(true);
  });

  it('signs with an external ML-DSA key the native host holds', async () => {
    const { signer, keys } = await hybridPair();
    const seed = signer.mlDsaSeed;
    const calls: Array<{ message: Uint8Array; context: Uint8Array }> = [];
    const external: ExternalMlDsaSigningKey = {
      external: 'ml-dsa-65',
      publicKey: keys.mlDsaPublicKey,
      sign: async (message, context) => {
        calls.push({ message, context });
        return mlDsa65.sign(seed, message, context, patternBytes(32, 4));
      }
    };
    // The host draws its own hedging randomness: none is drawn here.
    const signature = await signHybridWith(
      'device approval grant',
      STATEMENT,
      { ...signer, mlDsaSeed: external },
      () => {
        throw new Error('no randomness for an external key');
      }
    );
    expect(
      await verifyHybrid('device approval grant', STATEMENT, signature, keys)
    ).toBe(true);
    expect(calls).toEqual([
      {
        message: concatBytes(
          label('v2 device approval grant hybrid signature'),
          STATEMENT
        ),
        context: label('hybrid')
      }
    ]);
    expect(signature.subarray(65)).toEqual(
      await mlDsa65.sign(
        seed,
        calls[0]!.message,
        calls[0]!.context,
        patternBytes(32, 4)
      )
    );
    for (const sign of [
      async () => new Uint8Array(3308),
      async () => new Uint8Array(3310),
      async () => {
        throw new Error('Keychain locked');
      }
    ]) {
      await rejectsWith(
        signHybrid('device list', STATEMENT, {
          ...signer,
          mlDsaSeed: {
            external: 'ml-dsa-65',
            publicKey: keys.mlDsaPublicKey,
            sign
          }
        }),
        'invalid-argument'
      );
    }
  });

  it('refuses a host ML-DSA half that does not verify under the key it names', async () => {
    const { signer, keys } = await hybridPair();
    const seed = signer.mlDsaSeed;
    const other = await generateMlDsa65KeyPair();
    const randomness = patternBytes(32, 4);
    const host = (
      sign: (message: Uint8Array, context: Uint8Array) => Promise<Uint8Array>,
      publicKey: Uint8Array = keys.mlDsaPublicKey
    ): ExternalMlDsaSigningKey => ({
      external: 'ml-dsa-65',
      publicKey,
      sign: async (message, context) =>
        new Uint8Array(await sign(message, context))
    });
    const refusals: ExternalMlDsaSigningKey[] = [
      // A real signature, but under another context string.
      host((message) =>
        mlDsa65.sign(seed, message, label('other'), randomness)
      ),
      // A real signature, but over another message.
      host((_message, context) =>
        mlDsa65.sign(seed, label('other message'), context, randomness)
      ),
      // A real signature, but by another key than the one it names.
      host((message, context) =>
        mlDsa65.sign(other.seed, message, context, randomness)
      ),
      // The right signature, but the host names another public key.
      host(
        (message, context) => mlDsa65.sign(seed, message, context, randomness),
        other.publicKey
      )
    ];
    for (const mlDsaSeed of refusals) {
      await rejectsWith(
        signHybrid('device list', STATEMENT, { ...signer, mlDsaSeed }),
        'invalid-argument'
      );
    }
    // A host key naming a malformed public key is refused before it signs.
    let signed = false;
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        ...signer,
        mlDsaSeed: host(async () => {
          signed = true;
          return new Uint8Array(3309);
        }, new Uint8Array(1951))
      }),
      'malformed'
    );
    expect(signed).toBe(false);
  });

  it('signs M\' = label "v2 <kind> hybrid signature" | statement with context "OpenZCAD E2EE hybrid"', async () => {
    const { signer, keys, ecdsa } = await hybridPair();
    const signature = await signHybrid('revocation cutoffs', STATEMENT, signer);
    const message = concatBytes(
      new TextEncoder().encode(
        'OpenZCAD E2EE v2 revocation cutoffs hybrid signature'
      ),
      STATEMENT
    );
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        ecdsa.publicKey,
        signature.subarray(1, 65),
        message
      )
    ).toBe(true);
    expect(
      ml_dsa65.verify(signature.subarray(65), message, keys.mlDsaPublicKey, {
        context: new TextEncoder().encode('OpenZCAD E2EE hybrid')
      })
    ).toBe(true);
  });

  it('refuses a tampered ECDSA half, a tampered ML-DSA half and a tampered statement', async () => {
    const { signer, keys } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    for (const index of [1, 33, 64]) {
      expect(
        await verifyHybrid(
          'device list',
          STATEMENT,
          flip(signature, index),
          keys
        ),
        `ECDSA byte ${index}`
      ).toBe(false);
    }
    for (const index of [65, 1000, HYBRID_SIGNATURE_BYTES - 1]) {
      expect(
        await verifyHybrid(
          'device list',
          STATEMENT,
          flip(signature, index),
          keys
        ),
        `ML-DSA byte ${index}`
      ).toBe(false);
    }
    expect(
      await verifyHybrid('device list', flip(STATEMENT, 7), signature, keys)
    ).toBe(false);
  });

  it('refuses another kind label and another signer', async () => {
    const { signer, keys } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    expect(
      await verifyHybrid('contacts list', STATEMENT, signature, keys)
    ).toBe(false);
    const other = await hybridPair();
    // Either half's key from another signer is refused.
    expect(
      await verifyHybrid('device list', STATEMENT, signature, {
        ...keys,
        ecdsaPublicKey: other.keys.ecdsaPublicKey
      })
    ).toBe(false);
    expect(
      await verifyHybrid('device list', STATEMENT, signature, {
        ...keys,
        mlDsaPublicKey: other.keys.mlDsaPublicKey
      })
    ).toBe(false);
  });

  it('refuses an ML-DSA half made under another context string', async () => {
    const { signer, keys } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    const message = concatBytes(
      label('v2 device list hybrid signature'),
      STATEMENT
    );
    const secretKey = ml_dsa65.keygen(signer.mlDsaSeed).secretKey;
    for (const context of [
      new Uint8Array(),
      new TextEncoder().encode('OpenZCAD E2EE hybrid '),
      new TextEncoder().encode('OpenZCAD E2EE v1')
    ]) {
      const pq = ml_dsa65.sign(message, secretKey, { context });
      const forged = concatBytes(signature.subarray(0, 65), pq);
      expect(await verifyHybrid('device list', STATEMENT, forged, keys)).toBe(
        false
      );
    }
    // The internal (context-free) form of the same message is refused too.
    const internal = ml_dsa65.internal.sign(message, secretKey);
    expect(
      await verifyHybrid(
        'device list',
        STATEMENT,
        concatBytes(signature.subarray(0, 65), internal),
        keys
      )
    ).toBe(false);
  });

  it('refuses ECDSA-only and ML-DSA-only presentations', async () => {
    const { signer, keys } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    const zeroEcdsa = concatBytes(
      Uint8Array.of(2),
      new Uint8Array(64),
      signature.subarray(65)
    );
    const zeroMlDsa = concatBytes(
      signature.subarray(0, 65),
      new Uint8Array(3309)
    );
    expect(await verifyHybrid('device list', STATEMENT, zeroEcdsa, keys)).toBe(
      false
    );
    expect(await verifyHybrid('device list', STATEMENT, zeroMlDsa, keys)).toBe(
      false
    );
    // A half on its own is the wrong length.
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, signature.subarray(0, 65), keys),
      'malformed'
    );
    await rejectsWith(
      verifyHybrid(
        'device list',
        STATEMENT,
        concatBytes(Uint8Array.of(2), signature.subarray(65)),
        keys
      ),
      'malformed'
    );
    // Verifying keys must name both halves.
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, signature, {
        ecdsaPublicKey: keys.ecdsaPublicKey
      } as HybridVerifyingKeys),
      'invalid-argument'
    );
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, signature, {
        mlDsaPublicKey: keys.mlDsaPublicKey
      } as HybridVerifyingKeys),
      'invalid-argument'
    );
  });

  it('refuses truncated, oversized and empty signatures', async () => {
    const { signer, keys } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    for (const bad of [
      signature.subarray(0, HYBRID_SIGNATURE_BYTES - 1),
      signature.subarray(0, 1),
      concatBytes(signature, Uint8Array.of(0))
    ]) {
      await rejectsWith(
        verifyHybrid('device list', STATEMENT, bad, keys),
        'malformed'
      );
    }
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, new Uint8Array(), keys),
      'malformed'
    );
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, flip(signature, 0), keys),
      'unsupported-version'
    );
  });

  it('does not cross-verify with version 1 signatures', async () => {
    const { signer, keys, ecdsa } = await hybridPair();
    // A version 1 signature is refused by the hybrid verifier...
    const v1 = await signStatement(ecdsa.privateKey, 'device list', STATEMENT);
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, v1, keys),
      'unsupported-version'
    );
    // ...even padded to a hybrid signature's length.
    await rejectsWith(
      verifyHybrid(
        'device list',
        STATEMENT,
        concatBytes(v1, new Uint8Array(3309)),
        keys
      ),
      'unsupported-version'
    );
    // A hybrid signature is refused by the version 1 verifier...
    const hybrid = await signHybrid('device list', STATEMENT, signer);
    await rejectsWith(
      statementValid(ecdsa.publicKey, 'device list', STATEMENT, hybrid),
      'unsupported-version'
    );
    // ...and its ECDSA half, stripped and relabelled version 1, does not
    // verify over the same statement: the labels differ.
    const stripped = concatBytes(Uint8Array.of(1), hybrid.subarray(1, 65));
    expect(
      await statementValid(ecdsa.publicKey, 'device list', STATEMENT, stripped)
    ).toBe(false);
    // And a version 1 r || s inside a hybrid signature fails the hybrid label.
    const grafted = concatBytes(
      Uint8Array.of(2),
      v1.subarray(1),
      hybrid.subarray(65)
    );
    expect(await verifyHybrid('device list', STATEMENT, grafted, keys)).toBe(
      false
    );
  });

  it('refuses malformed public keys', async () => {
    const { signer, keys, ecdsa } = await hybridPair();
    const signature = await signHybrid('device list', STATEMENT, signer);
    for (const mlDsaPublicKey of [patternBytes(1951), patternBytes(1953)]) {
      await rejectsWith(
        verifyHybrid('device list', STATEMENT, signature, {
          ...keys,
          mlDsaPublicKey
        }),
        'malformed'
      );
    }
    for (const ecdsaPublicKey of [patternBytes(65), patternBytes(66)]) {
      await rejectsWith(
        verifyHybrid('device list', STATEMENT, signature, {
          ...keys,
          ecdsaPublicKey
        }),
        'malformed'
      );
    }
    // A private key, or an ECDH key, is not a verifying key.
    await rejectsWith(
      verifyHybrid('device list', STATEMENT, signature, {
        ...keys,
        ecdsaPublicKey: ecdsa.privateKey
      }),
      'invalid-argument'
    );
  });

  it('refuses unusable signers and kinds', async () => {
    const { signer } = await hybridPair();
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        ...signer,
        mlDsaSeed: patternBytes(31)
      }),
      'invalid-argument'
    );
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        ...signer,
        ecdsaPrivateKey: (await generateSigningKeyPair()).publicKey
      }),
      'invalid-argument'
    );
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        mlDsaSeed: signer.mlDsaSeed
      } as HybridSigningKey),
      'invalid-argument'
    );
    for (const kind of [
      '',
      ' device list',
      'device  list',
      'v1\u0000x',
      7,
      // A caller-chosen kind ending in another kind's label suffix would
      // sign the same bytes as that kind over a prefixed statement.
      'device list hybrid signature x',
      // Project-scoped kinds stay version 1 in stage (b).
      'group reset',
      'MLS commit submission'
    ]) {
      await rejectsWith(
        signHybrid(kind as 'device list', STATEMENT, signer),
        'invalid-argument'
      );
    }
    await rejectsWith(
      signHybrid('device list', 'statement' as unknown as Uint8Array, signer),
      'invalid-argument'
    );
    // An external signer that returns a malformed signature is refused.
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        ...signer,
        ecdsaPrivateKey: {
          external: 'ecdsa-p256-sha256',
          sign: async () => new Uint8Array(63)
        }
      }),
      'invalid-argument'
    );
  });

  it('draws 32 bytes of ML-DSA randomness per signature and wipes neither caller input', async () => {
    const { signer, keys } = await hybridPair();
    const seed = new Uint8Array(signer.mlDsaSeed);
    const statement = new Uint8Array(STATEMENT);
    const a = await signHybridWith(
      'device list',
      statement,
      signer,
      queuedRandom(patternBytes(32, 1))
    );
    const b = await signHybridWith(
      'device list',
      statement,
      signer,
      queuedRandom(patternBytes(32, 1))
    );
    // Same rnd, same ML-DSA half; ECDSA is randomized by WebCrypto.
    expect(a.subarray(65)).toEqual(b.subarray(65));
    expect(await verifyHybrid('device list', statement, a, keys)).toBe(true);
    expect(signer.mlDsaSeed).toEqual(seed);
    expect(statement).toEqual(STATEMENT);
    await rejectsWith(
      signHybridWith(
        'device list',
        statement,
        signer,
        () => new Uint8Array(31)
      ),
      'invalid-argument'
    );
  });

  it('verifies what was passed, not what a caller changes meanwhile', async () => {
    const { signer, keys } = await hybridPair();
    const statement = new Uint8Array(STATEMENT);
    const signature = await signHybrid('device list', statement, signer);
    const mlDsaPublicKey = new Uint8Array(keys.mlDsaPublicKey);
    const verifying = verifyHybrid('device list', statement, signature, {
      ...keys,
      mlDsaPublicKey
    });
    statement.fill(0);
    signature.fill(0);
    mlDsaPublicKey.fill(0);
    expect(await verifying).toBe(true);
  });
});

describe('hybrid statement kinds', () => {
  it('are the account-scoped kinds, with prefix-free labels', () => {
    expect([...HYBRID_STATEMENT_KINDS].sort()).toEqual(
      [
        'contacts list',
        'device approval grant',
        'device list',
        'identity transition',
        'revocation cutoffs',
        'sealed contacts list',
        'account record write'
      ].sort()
    );
    // No complete label is a prefix of another, so label | statement is
    // unambiguous across kinds.
    const labels = HYBRID_STATEMENT_KINDS.map(
      (kind) => `v2 ${kind} hybrid signature`
    );
    for (const a of labels)
      for (const b of labels) if (a !== b) expect(b.startsWith(a)).toBe(false);
  });
});

describe('the signer guard (#2618)', () => {
  const locked = () =>
    new DOMException('The encryption session ended.', 'AbortError');

  it('starts no ML-DSA half once the guard fails after the ECDSA half', async () => {
    const { signer, keys } = await hybridPair();
    const seed = new Uint8Array(signer.mlDsaSeed);
    let checks = 0;
    let ended = false;
    const sign = crypto.subtle.sign.bind(crypto.subtle);
    // The operation ends while the ECDSA half runs.
    const ecdsaSigns = vi
      .spyOn(crypto.subtle, 'sign')
      .mockImplementation((...args: Parameters<SubtleCrypto['sign']>) => {
        ended = true;
        return sign(...args);
      });
    const mlDsaSigns = vi.spyOn(mlDsa65, 'sign');
    try {
      const error = await signHybrid('device list', STATEMENT, {
        ...signer,
        assertActive: () => {
          checks++;
          if (ended) throw locked();
        }
      }).then(
        () => null,
        (e: unknown) => e
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      // As the signature starts, before the ECDSA half and after it.
      expect(checks).toBe(3);
      expect(ecdsaSigns).toHaveBeenCalledTimes(1);
      expect(mlDsaSigns).not.toHaveBeenCalled();
      // Only the signature's own copy of the seed is zeroed.
      expect(signer.mlDsaSeed).toEqual(seed);
    } finally {
      ecdsaSigns.mockRestore();
      mlDsaSigns.mockRestore();
    }
    // A guard that holds signs as before: checked as the signature starts
    // and before and after each half.
    checks = 0;
    const signature = await signHybrid('device list', STATEMENT, {
      ...signer,
      assertActive: () => void checks++
    });
    expect(checks).toBe(5);
    expect(await verifyHybrid('device list', STATEMENT, signature, keys)).toBe(
      true
    );
  });

  it('starts neither half when the guard already fails', async () => {
    const { signer } = await hybridPair();
    const ecdsaSigns = vi.spyOn(crypto.subtle, 'sign');
    const mlDsaSigns = vi.spyOn(mlDsa65, 'sign');
    let drawn = 0;
    try {
      const error = await signHybridWith(
        'device list',
        STATEMENT,
        {
          ...signer,
          assertActive: () => {
            throw locked();
          }
        },
        (n) => {
          drawn++;
          return new Uint8Array(n);
        }
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(drawn).toBe(0);
      expect(ecdsaSigns).not.toHaveBeenCalled();
      expect(mlDsaSigns).not.toHaveBeenCalled();
    } finally {
      ecdsaSigns.mockRestore();
      mlDsaSigns.mockRestore();
    }
  });

  it('asks no host for the ML-DSA half once the guard fails after the ECDSA half', async () => {
    const { signer, keys } = await hybridPair();
    const hostSign = vi.fn<ExternalMlDsaSigningKey['sign']>();
    let checks = 0;
    const error = await signHybrid('device approval grant', STATEMENT, {
      ecdsaPrivateKey: signer.ecdsaPrivateKey,
      mlDsaSeed: {
        external: 'ml-dsa-65',
        publicKey: keys.mlDsaPublicKey,
        sign: hostSign
      },
      assertActive: () => {
        if (++checks > 1) throw locked();
      }
    }).then(
      () => null,
      (e: unknown) => e
    );
    expect((error as DOMException | null)?.name).toBe('AbortError');
    expect(checks).toBe(2);
    expect(hostSign).not.toHaveBeenCalled();
  });

  it('refuses a guard that is not a function', async () => {
    const { signer } = await hybridPair();
    await rejectsWith(
      signHybrid('device list', STATEMENT, {
        ...signer,
        assertActive: 'yes' as unknown as () => void
      }),
      'invalid-argument'
    );
  });
});
