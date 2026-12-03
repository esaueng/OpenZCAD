import { describe, expect, it, vi } from 'vitest';
import {
  E2eeError,
  EnvelopeKey,
  ecdhDeriveBits,
  ecdsaSign,
  encryptProjectEnvelope,
  exportPublicKey,
  externalDecapsulate,
  externalMlDsaSign,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  isAgreementPrivateKey,
  isExternalAgreementKey,
  isExternalDecapsulationKey,
  isExternalMlDsaSigningKey,
  isExternalSigningKey,
  isSigningPrivateKey,
  openSealedKey,
  publicKeyHash,
  sealKey,
  signDeviceApprovalGrant,
  signProjectEnvelope,
  verifyDeviceApprovalGrant,
  verifyProjectEnvelopeSignature,
  type E2eeErrorCode,
  type ExternalAgreementKey,
  type ExternalDecapsulationKey,
  type ExternalMlDsaSigningKey,
  type ExternalSigningKey
} from './index';
import { patternBytes } from './test-support';

async function rejectsWith(
  promise: Promise<unknown>,
  code: E2eeErrorCode
): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof E2eeError && error.code === code
  );
}

/** A native host stand-in: it holds the key and returns only results. */
function hostSigner(privateKey: CryptoKey): ExternalSigningKey {
  return {
    external: 'ecdsa-p256-sha256',
    sign: async (message) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          privateKey,
          message
        )
      )
  };
}

function hostAgreement(privateKey: CryptoKey): ExternalAgreementKey {
  return {
    external: 'ecdh-p256',
    deriveBits: async (peer) => {
      const key = await crypto.subtle.importKey(
        'raw',
        peer,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      return new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'ECDH', public: key },
          privateKey,
          256
        )
      );
    }
  };
}

const sealContext = {
  purpose: 'project-key',
  userId: 'user-1',
  projectId: 'project-a',
  keyEpoch: 1
} as const;

describe('device keys held outside WebCrypto', () => {
  it('signs project envelopes that verify against the public key', async () => {
    const author = await generateSigningKeyPair(false);
    const envelope = await encryptProjectEnvelope(
      EnvelopeKey.generate(),
      {
        kind: 'document',
        projectId: 'project-a',
        documentVersion: 1,
        previousVersionHash: null,
        epochBindingHash: patternBytes(32, 0xb0),
        schemaVersion: 23,
        keyEpoch: 1,
        chunkSize: 64
      },
      patternBytes(100, 1)
    );
    const signature = await signProjectEnvelope(
      hostSigner(author.privateKey),
      envelope,
      1_760_000_000_000
    );
    expect(
      await verifyProjectEnvelopeSignature(
        await exportPublicKey(author.publicKey),
        envelope,
        signature
      )
    ).toEqual({ signedAt: 1_760_000_000_000 });
  });

  it('signs device statements that verify against the public key', async () => {
    const approver = await generateSigningKeyPair(false);
    const approverRaw = await exportPublicKey(approver.publicKey);
    const grant = {
      userId: 'user-1',
      deviceKeysHash: patternBytes(32, 1),
      deviceId: 'dev_new',
      identityKeyHash: patternBytes(32, 2),
      headSequence: 3,
      headHash: patternBytes(32, 4),
      certified: true,
      approverKeyHash: await publicKeyHash(approverRaw),
      issuedAt: 99
    };
    const signed = await signDeviceApprovalGrant(
      hostSigner(approver.privateKey),
      grant
    );
    expect(await verifyDeviceApprovalGrant(signed, approverRaw)).toEqual(grant);
  });

  it('opens a sealed key through the host agreement', async () => {
    const recipient = await generateEncryptionKeyPair(false);
    const secret = patternBytes(32, 7);
    const sealed = await sealKey(recipient.publicKey, secret, sealContext);
    expect(
      await openSealedKey(
        {
          privateKey: hostAgreement(recipient.privateKey),
          publicKey: recipient.publicKey
        },
        sealed,
        sealContext
      )
    ).toEqual(secret);
    // The host sees only the sender's ephemeral public key.
    const deriveBits = vi.fn(hostAgreement(recipient.privateKey).deriveBits);
    await openSealedKey(
      {
        privateKey: { external: 'ecdh-p256', deriveBits },
        publicKey: recipient.publicKey
      },
      sealed,
      sealContext
    );
    expect(deriveBits).toHaveBeenCalledOnce();
    expect(deriveBits.mock.calls[0]![0]).toEqual(sealed.subarray(1, 66));
  });

  it('refuses malformed host results as E2eeErrors', async () => {
    const message = patternBytes(10, 1);
    for (const result of [new Uint8Array(63), new Uint8Array(65)]) {
      await rejectsWith(
        ecdsaSign(
          { external: 'ecdsa-p256-sha256', sign: async () => result },
          message
        ),
        'invalid-argument'
      );
    }
    await rejectsWith(
      ecdsaSign(
        {
          external: 'ecdsa-p256-sha256',
          sign: async () => {
            throw new Error('Keychain locked');
          }
        },
        message
      ),
      'invalid-argument'
    );
    const peer = await generateEncryptionKeyPair(false);
    const peerRaw = await exportPublicKey(peer.publicKey);
    await rejectsWith(
      ecdhDeriveBits(
        { external: 'ecdh-p256', deriveBits: async () => new Uint8Array(31) },
        peer.publicKey,
        peerRaw
      ),
      'invalid-argument'
    );
    await rejectsWith(
      ecdhDeriveBits(
        {
          external: 'ecdh-p256',
          deriveBits: async () => {
            throw new Error('Keychain locked');
          }
        },
        peer.publicKey,
        peerRaw
      ),
      'invalid-argument'
    );
    const recipient = await generateEncryptionKeyPair(false);
    const sealed = await sealKey(
      recipient.publicKey,
      patternBytes(32, 7),
      sealContext
    );
    // A host deriving with the wrong key cannot open the seal.
    await rejectsWith(
      openSealedKey(
        {
          privateKey: hostAgreement(peer.privateKey),
          publicKey: recipient.publicKey
        },
        sealed,
        sealContext
      ),
      'authentication-failed'
    );
  });

  it('refuses objects that are neither key form', async () => {
    const message = patternBytes(10, 1);
    const ecdh = await generateEncryptionKeyPair(false);
    for (const key of [
      null,
      {},
      { external: 'ecdh-p256', deriveBits: async () => new Uint8Array(32) },
      ecdh.privateKey
    ]) {
      await rejectsWith(
        ecdsaSign(key as unknown as ExternalSigningKey, message),
        'invalid-argument'
      );
    }
    const signing = await generateSigningKeyPair(false);
    for (const key of [
      { external: 'ecdsa-p256-sha256', sign: async () => new Uint8Array(64) },
      signing.privateKey
    ]) {
      await rejectsWith(
        ecdhDeriveBits(
          key as unknown as ExternalAgreementKey,
          ecdh.publicKey,
          await exportPublicKey(ecdh.publicKey)
        ),
        'invalid-argument'
      );
    }
  });
});

describe('post-quantum device keys held outside script', () => {
  function hostDecapsulation(
    secret: Uint8Array = patternBytes(32, 9)
  ): ExternalDecapsulationKey & {
    decapsulate: ReturnType<typeof vi.fn>;
  } {
    return {
      external: 'ml-kem-768',
      publicKey: patternBytes(1184, 1),
      decapsulate: vi.fn(async () => secret as Uint8Array<ArrayBuffer>)
    };
  }

  function hostMlDsa(
    signature: Uint8Array = patternBytes(3309, 3)
  ): ExternalMlDsaSigningKey & { sign: ReturnType<typeof vi.fn> } {
    return {
      external: 'ml-dsa-65',
      publicKey: patternBytes(1952, 2),
      sign: vi.fn(async () => signature as Uint8Array<ArrayBuffer>)
    };
  }

  it('tells each external key form apart', async () => {
    const decapsulation = hostDecapsulation();
    const mlDsa = hostMlDsa();
    expect(isExternalDecapsulationKey(decapsulation)).toBe(true);
    expect(isExternalMlDsaSigningKey(mlDsa)).toBe(true);
    for (const key of [mlDsa, null, undefined, {}, 'ml-kem-768']) {
      expect(isExternalDecapsulationKey(key)).toBe(false);
    }
    for (const key of [decapsulation, null, undefined, {}, 'ml-dsa-65']) {
      expect(isExternalMlDsaSigningKey(key)).toBe(false);
    }
    expect(isExternalDecapsulationKey({ external: 'ml-kem-768' })).toBe(false);
    expect(
      isExternalMlDsaSigningKey({ external: 'ml-dsa-65', sign: 'no' })
    ).toBe(false);
    // Each must name its public key, so the library can check the pairing.
    const { publicKey: _kem, ...noKemKey } = decapsulation;
    const { publicKey: _dsa, ...noDsaKey } = mlDsa;
    expect(isExternalDecapsulationKey(noKemKey)).toBe(false);
    expect(isExternalMlDsaSigningKey(noDsaKey)).toBe(false);
    expect(
      isExternalDecapsulationKey({ ...decapsulation, publicKey: [1, 2] })
    ).toBe(false);
    // Neither post-quantum key passes for a P-256 key, nor the reverse.
    for (const key of [decapsulation, mlDsa]) {
      expect(isExternalSigningKey(key)).toBe(false);
      expect(isExternalAgreementKey(key)).toBe(false);
      expect(isSigningPrivateKey(key)).toBe(false);
      expect(isAgreementPrivateKey(key)).toBe(false);
    }
    const ecdh = await generateEncryptionKeyPair(false);
    for (const key of [
      hostAgreement(ecdh.privateKey),
      { external: 'ecdsa-p256-sha256', sign: async () => new Uint8Array(64) },
      ecdh.privateKey
    ]) {
      expect(isExternalDecapsulationKey(key)).toBe(false);
      expect(isExternalMlDsaSigningKey(key)).toBe(false);
    }
  });

  it('hands the host a copy of the ciphertext and returns a copy of its secret', async () => {
    const secret = patternBytes(32, 9);
    const expected = secret.slice();
    const key = hostDecapsulation(secret);
    const ciphertext = patternBytes(1088, 5);
    const result = await externalDecapsulate(key, ciphertext);
    expect(result).toEqual(expected);
    expect(result).not.toBe(secret);
    // The host's own buffer is wiped once copied.
    expect(secret).toEqual(new Uint8Array(32));
    expect(key.decapsulate).toHaveBeenCalledOnce();
    const passed = key.decapsulate.mock.calls[0]![0] as Uint8Array;
    expect(passed).toEqual(ciphertext);
    expect(passed).not.toBe(ciphertext);
  });

  it('refuses malformed ciphertexts, keys and host secrets', async () => {
    for (const ciphertext of [
      new Uint8Array(0),
      new Uint8Array(1087),
      new Uint8Array(1089),
      Array.from(new Uint8Array(1088))
    ]) {
      const key = hostDecapsulation();
      await rejectsWith(
        externalDecapsulate(key, ciphertext as Uint8Array<ArrayBuffer>),
        'invalid-argument'
      );
      expect(key.decapsulate).not.toHaveBeenCalled();
    }
    const ciphertext = new Uint8Array(1088);
    for (const secret of [
      new Uint8Array(31).fill(3),
      new Uint8Array(33).fill(3)
    ]) {
      await rejectsWith(
        externalDecapsulate(hostDecapsulation(secret), ciphertext),
        'invalid-argument'
      );
      // A refused secret is wiped too.
      expect(secret.every((byte) => byte === 0)).toBe(true);
    }
    // A reply over a transferred (detached) buffer is refused as malformed,
    // not masked by a TypeError from wiping it.
    const transferred = new Uint8Array(32).fill(4);
    structuredClone(transferred.buffer, { transfer: [transferred.buffer] });
    expect(transferred.buffer.byteLength).toBe(0);
    await rejectsWith(
      externalDecapsulate(hostDecapsulation(transferred), ciphertext),
      'invalid-argument'
    );
    await rejectsWith(
      externalDecapsulate(
        {
          ...hostDecapsulation(),
          decapsulate: async () =>
            Array.from(new Uint8Array(32)) as unknown as Uint8Array<ArrayBuffer>
        },
        ciphertext
      ),
      'invalid-argument'
    );
    await rejectsWith(
      externalDecapsulate(
        {
          ...hostDecapsulation(),
          decapsulate: async () => {
            throw new Error('Keychain locked');
          }
        },
        ciphertext
      ),
      'invalid-argument'
    );
    for (const key of [null, {}, hostMlDsa()]) {
      await rejectsWith(
        externalDecapsulate(
          key as unknown as ExternalDecapsulationKey,
          ciphertext
        ),
        'invalid-argument'
      );
    }
  });

  it('signs through the host with a context of at most 255 bytes', async () => {
    const signature = patternBytes(3309, 3);
    const message = patternBytes(40, 1);
    for (const context of [new Uint8Array(0), patternBytes(255, 2)]) {
      const key = hostMlDsa(signature);
      const result = await externalMlDsaSign(key, message, context);
      expect(result).toEqual(signature);
      expect(result).not.toBe(signature);
      const [passedMessage, passedContext] = key.sign.mock.calls[0]! as [
        Uint8Array,
        Uint8Array
      ];
      expect(passedMessage).toEqual(message);
      expect(passedMessage).not.toBe(message);
      expect(passedContext).toEqual(context);
      expect(passedContext).not.toBe(context);
    }
  });

  it('refuses long contexts, wrong keys and malformed host signatures', async () => {
    const message = patternBytes(40, 1);
    for (const [msg, context] of [
      [message, new Uint8Array(256)],
      [message, 'OpenZCAD E2EE hybrid'],
      ['message', new Uint8Array(0)]
    ] as const) {
      const key = hostMlDsa();
      await rejectsWith(
        externalMlDsaSign(
          key,
          msg as Uint8Array<ArrayBuffer>,
          context as Uint8Array<ArrayBuffer>
        ),
        'invalid-argument'
      );
      expect(key.sign).not.toHaveBeenCalled();
    }
    const context = new Uint8Array(0);
    for (const signature of [new Uint8Array(3308), new Uint8Array(3310)]) {
      await rejectsWith(
        externalMlDsaSign(hostMlDsa(signature), message, context),
        'invalid-argument'
      );
    }
    await rejectsWith(
      externalMlDsaSign(
        {
          ...hostMlDsa(),
          sign: async () => {
            throw new Error('Keychain locked');
          }
        },
        message,
        context
      ),
      'invalid-argument'
    );
    for (const key of [
      null,
      { external: 'ecdsa-p256-sha256', sign: async () => new Uint8Array(64) },
      hostDecapsulation()
    ]) {
      await rejectsWith(
        externalMlDsaSign(
          key as unknown as ExternalMlDsaSigningKey,
          message,
          context
        ),
        'invalid-argument'
      );
    }
  });
});
