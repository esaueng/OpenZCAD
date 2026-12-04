import { describe, expect, it, vi } from 'vitest';
import { concatBytes, fromHex } from './bytes';
import { E2eeError, type E2eeErrorCode } from './errors';
import {
  exportPrivateKey,
  exportPublicKey,
  generateDeviceUnlockKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  importEncryptionPrivateKey,
  importEncryptionPublicKey,
  importSigningPrivateKey,
  importUnlockSecret,
  passkeyPrfInput
} from './keys';
import type {
  ExternalAgreementKey,
  ExternalDecapsulationKey
} from './external-keys';
import {
  ML_KEM_768_CIPHERTEXT_BYTES,
  generateMlKem768KeyPair,
  mlKem768
} from './ml-kem';
import { generateSymmetricKey } from './primitives';
import { patternBytes } from './test-support';
import { openSealedKeyV2, sealKeyV2, type SealV2Recipient } from './seal-v2';
import {
  encodeWrapContext,
  MAX_SEAL_RECORD_BYTES,
  openSealedKey,
  sealKey,
  unwrapKey,
  wrapKey,
  wrapShareSnapshotKey,
  type SealContext,
  type SealV2Context,
  type WrapContext
} from './wrap';

async function rejectsWith(
  promise: Promise<unknown>,
  code: E2eeErrorCode
): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof E2eeError && error.code === code
  );
}

const PROJECT_KEY = patternBytes(32, 0x10);
const BLOB_KEY = patternBytes(32, 0x30);
const BLOB_CONTEXT: WrapContext = {
  purpose: 'version-key',
  projectId: 'project-a',
  keyEpoch: 2,
  kind: 'document',
  versionId: '7'
};

describe('symmetric key wrapping', () => {
  it('wraps a version key under the project key and back', async () => {
    const wrapped = await wrapKey(PROJECT_KEY, BLOB_KEY, BLOB_CONTEXT);
    // AES-KW: no nonce, deterministic, 8 bytes of integrity check.
    expect(wrapped[0]).toBe(2);
    expect(wrapped.byteLength).toBe(1 + 32 + 8);
    expect(await wrapKey(PROJECT_KEY, BLOB_KEY, BLOB_CONTEXT)).toEqual(wrapped);
    expect(await unwrapKey(PROJECT_KEY, wrapped, BLOB_CONTEXT)).toEqual(
      BLOB_KEY
    );
  });

  it('wraps under the parent key and context the call began with', async () => {
    // AES-KW derives its KEK after an await: the caller's buffers and
    // context may change by then.
    const kek = new Uint8Array(PROJECT_KEY);
    const context = { ...BLOB_CONTEXT };
    const wrapping = wrapKey(kek, BLOB_KEY, context);
    kek.fill(0);
    Object.assign(context, { versionId: 'other' });
    const wrapped = await wrapping;
    expect(await unwrapKey(PROJECT_KEY, wrapped, BLOB_CONTEXT)).toEqual(
      BLOB_KEY
    );
    const unwrapKek = new Uint8Array(PROJECT_KEY);
    const unwrapping = unwrapKey(unwrapKek, wrapped, BLOB_CONTEXT);
    unwrapKek.fill(0);
    expect(await unwrapping).toEqual(BLOB_KEY);
  });

  it('binds every context field and the purpose', async () => {
    const wrapped = await wrapKey(PROJECT_KEY, BLOB_KEY, BLOB_CONTEXT);
    const moved: WrapContext[] = [
      { ...BLOB_CONTEXT, projectId: 'project-b' },
      { ...BLOB_CONTEXT, keyEpoch: 3 },
      { ...BLOB_CONTEXT, kind: 'view-state' },
      { ...BLOB_CONTEXT, versionId: '8' },
      {
        purpose: 'share-key',
        projectId: 'project-a',
        keyEpoch: 2,
        shareId: '7'
      }
    ];
    for (const context of moved) {
      await rejectsWith(
        unwrapKey(PROJECT_KEY, wrapped, context),
        'authentication-failed'
      );
    }
    await rejectsWith(
      unwrapKey(patternBytes(32, 0x11), wrapped, BLOB_CONTEXT),
      'authentication-failed'
    );
  });

  it('refuses tampered, truncated and future-version wraps', async () => {
    const wrapped = await wrapKey(PROJECT_KEY, BLOB_KEY, BLOB_CONTEXT);
    for (let at = 1; at < wrapped.byteLength; at += 1) {
      const forged = new Uint8Array(wrapped);
      forged[at]! ^= 0x04;
      await rejectsWith(
        unwrapKey(PROJECT_KEY, forged, BLOB_CONTEXT),
        'authentication-failed'
      );
    }
    const future = new Uint8Array(wrapped);
    future[0] = 9;
    await rejectsWith(
      unwrapKey(PROJECT_KEY, future, BLOB_CONTEXT),
      'unsupported-version'
    );
    // The GCM format is known, but not for a symmetric key.
    const otherFormat = new Uint8Array(wrapped);
    otherFormat[0] = 1;
    await rejectsWith(
      unwrapKey(PROJECT_KEY, otherFormat, BLOB_CONTEXT),
      'malformed'
    );
    await rejectsWith(
      unwrapKey(PROJECT_KEY, wrapped.subarray(0, 20), BLOB_CONTEXT),
      'malformed'
    );
    await rejectsWith(
      unwrapKey(PROJECT_KEY, new Uint8Array(), BLOB_CONTEXT),
      'malformed'
    );
  });

  it('wraps the account key under each unlock method', async () => {
    const accountKey = generateSymmetricKey();
    const device = await generateDeviceUnlockKey();
    expect(device.extractable).toBe(false);
    const passkey = await importUnlockSecret(patternBytes(32, 0x70));
    const recovery = patternBytes(32, 0x90);
    const unlocks = [
      { kek: device, method: 'device', unlockId: 'device-1' },
      { kek: passkey, method: 'passkey-prf', unlockId: 'cred-1' },
      { kek: recovery, method: 'recovery-key', unlockId: 'recovery-1' }
    ] as const;
    for (const { kek, method, unlockId } of unlocks) {
      const context: WrapContext = {
        purpose: 'account-key',
        userId: 'user-1',
        method,
        unlockId
      };
      const wrapped = await wrapKey(kek, accountKey, context);
      expect(await unwrapKey(kek, wrapped, context)).toEqual(accountKey);
      await rejectsWith(
        unwrapKey(kek, wrapped, { ...context, userId: 'user-2' }),
        'authentication-failed'
      );
    }
    // The same secret under another method is a different KEK context.
    const context: WrapContext = {
      purpose: 'account-key',
      userId: 'user-1',
      method: 'recovery-key',
      unlockId: 'x'
    };
    const wrapped = await wrapKey(recovery, accountKey, context);
    await rejectsWith(
      unwrapKey(recovery, wrapped, { ...context, method: 'passkey-prf' }),
      'authentication-failed'
    );
  });

  it('wraps the identity key only under the recovery key or a passkey', async () => {
    const identity = await generateSigningKeyPair();
    const pkcs8 = await exportPrivateKey(identity.privateKey);
    const recovery = patternBytes(32, 0x90);
    const passkey = await importUnlockSecret(patternBytes(32, 0x70));
    for (const [kek, method] of [
      [recovery, 'recovery-key'],
      [passkey, 'passkey-prf']
    ] as const) {
      const context: WrapContext = {
        purpose: 'identity-key',
        userId: 'user-1',
        method,
        unlockId: 'u1'
      };
      const wrapped = await wrapKey(kek, pkcs8, context);
      const restored = await importSigningPrivateKey(
        await unwrapKey(kek, wrapped, context)
      );
      expect(restored.extractable).toBe(false);
      const message = patternBytes(10);
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        restored,
        message
      );
      expect(
        await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          identity.publicKey,
          signature,
          message
        )
      ).toBe(true);
      // An account-key wrap is a different format and KEK altogether.
      await rejectsWith(
        unwrapKey(kek, wrapped, {
          purpose: 'account-key',
          userId: 'user-1',
          method,
          unlockId: 'u1'
        }),
        'malformed'
      );
    }
    // Device keys and approvals are not identity unlock methods.
    for (const method of ['device', 'device-approval']) {
      await rejectsWith(
        wrapKey(recovery, pkcs8, {
          purpose: 'identity-key',
          userId: 'user-1',
          method: method as never,
          unlockId: 'u1'
        }),
        'invalid-argument'
      );
    }
  });

  it('wraps the encryption private key under the account key', async () => {
    const accountKey = generateSymmetricKey();
    const encryption = await generateEncryptionKeyPair();
    const context: WrapContext = {
      purpose: 'encryption-private-key',
      userId: 'user-1',
      keyId: 'k1'
    };
    const wrapped = await wrapKey(
      accountKey,
      await exportPrivateKey(encryption.privateKey),
      context
    );
    const restored = await importEncryptionPrivateKey(
      await unwrapKey(accountKey, wrapped, context)
    );
    const sealed = await sealKey(encryption.publicKey, PROJECT_KEY, {
      purpose: 'project-key',
      userId: 'user-1',
      projectId: 'p',
      keyEpoch: 1
    });
    expect(
      await openSealedKey(
        { privateKey: restored, publicKey: encryption.publicKey },
        sealed,
        {
          purpose: 'project-key',
          userId: 'user-1',
          projectId: 'p',
          keyEpoch: 1
        }
      )
    ).toEqual(PROJECT_KEY);
    await rejectsWith(
      unwrapKey(accountKey, wrapped, { ...context, keyId: 'k2' }),
      'authentication-failed'
    );
  });

  it('refuses oversized key records before decrypting them', async () => {
    const accountKey = generateSymmetricKey();
    const encryption = await generateEncryptionKeyPair();
    const context: WrapContext = {
      purpose: 'encryption-private-key',
      userId: 'user-1',
      keyId: 'k1'
    };
    const wrapped = await wrapKey(
      accountKey,
      await exportPrivateKey(encryption.privateKey),
      context
    );
    const sealContext: WrapContext = {
      purpose: 'project-key',
      userId: 'user-1',
      projectId: 'p',
      keyEpoch: 1
    };
    const sealed = await sealKey(
      encryption.publicKey,
      PROJECT_KEY,
      sealContext
    );
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      // A private key is at most 4096 bytes; a 1 MiB record cannot hold one.
      await rejectsWith(
        unwrapKey(
          accountKey,
          concatBytes(wrapped, new Uint8Array(1024 * 1024)),
          context
        ),
        'malformed'
      );
      // A sealed project key holds exactly 32 bytes: one byte more or less
      // is refused without opening it.
      for (const forged of [
        concatBytes(sealed, new Uint8Array(1)),
        sealed.subarray(0, sealed.byteLength - 1)
      ]) {
        await rejectsWith(
          openSealedKey(encryption, forged, sealContext),
          'malformed'
        );
      }
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
  });

  it('refuses an oversized record before copying it', async () => {
    const accountKey = generateSymmetricKey();
    const member = await generateEncryptionKeyPair();
    const huge = new Uint8Array(16 * 1024 * 1024);
    huge[0] = 1;
    let copied = 0;
    const set = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (
        this: Uint8Array,
        source: ArrayLike<number>,
        offset?: number
      ) {
        copied += source.length;
        Reflect.apply(Int8Array.prototype.set, this, [source, offset]);
      });
    try {
      await rejectsWith(
        unwrapKey(accountKey, huge, {
          purpose: 'encryption-private-key',
          userId: 'u',
          keyId: 'k'
        }),
        'malformed'
      );
      await rejectsWith(
        openSealedKey(member, huge, {
          purpose: 'project-key',
          userId: 'u',
          projectId: 'p',
          keyEpoch: 1
        }),
        'malformed'
      );
    } finally {
      set.mockRestore();
    }
    expect(copied).toBeLessThan(64 * 1024);
  });

  it('refuses an HKDF key without deriveKey usage with a typed error', async () => {
    const bitsOnly = await crypto.subtle.importKey(
      'raw',
      patternBytes(32),
      'HKDF',
      false,
      ['deriveBits']
    );
    await rejectsWith(
      wrapKey(bitsOnly, BLOB_KEY, BLOB_CONTEXT),
      'invalid-argument'
    );
    const wrapped = await wrapKey(patternBytes(32), BLOB_KEY, BLOB_CONTEXT);
    await rejectsWith(
      unwrapKey(bitsOnly, wrapped, BLOB_CONTEXT),
      'invalid-argument'
    );
  });

  it('validates contexts and key lengths', async () => {
    const bad: unknown[] = [
      { purpose: 'version-key', projectId: 'p', keyEpoch: 1, kind: 'document' },
      { ...BLOB_CONTEXT, extra: 'x' },
      { ...BLOB_CONTEXT, keyEpoch: -1 },
      { ...BLOB_CONTEXT, kind: 'thumbnail' },
      { ...BLOB_CONTEXT, projectId: '' },
      { ...BLOB_CONTEXT, versionId: 'x'.repeat(257) },
      { purpose: 'unknown' },
      { purpose: 'toString' },
      null
    ];
    for (const context of bad) {
      await rejectsWith(
        wrapKey(PROJECT_KEY, BLOB_KEY, context as WrapContext),
        'invalid-argument'
      );
    }
    await rejectsWith(
      wrapKey(PROJECT_KEY, patternBytes(31), BLOB_CONTEXT),
      'invalid-argument'
    );
    await rejectsWith(
      wrapKey(patternBytes(31), BLOB_KEY, BLOB_CONTEXT),
      'invalid-argument'
    );
  });

  it('refuses context keys that only collide when joined', async () => {
    const colliding = {
      purpose: 'account-key',
      method: 'device',
      'unlockId,userId': 'x'
    };
    await rejectsWith(
      wrapKey(PROJECT_KEY, BLOB_KEY, colliding as unknown as WrapContext),
      'invalid-argument'
    );
  });

  it('refuses context strings that are not well-formed Unicode', async () => {
    // TextEncoder maps every lone surrogate to U+FFFD, so these two ids
    // would otherwise encode to the same context and open each other's wraps.
    for (const userId of ['\uD800', '\uD801', 'a\uDC00b']) {
      await rejectsWith(
        wrapKey(PROJECT_KEY, BLOB_KEY, {
          purpose: 'project-key',
          userId,
          projectId: 'p',
          keyEpoch: 1
        }),
        'invalid-argument'
      );
    }
    // A properly paired surrogate (an emoji) is fine.
    const context: WrapContext = {
      purpose: 'project-key',
      userId: 'user-\uD83D\uDE00',
      projectId: 'p',
      keyEpoch: 1
    };
    const wrapped = await wrapKey(PROJECT_KEY, BLOB_KEY, context);
    expect(await unwrapKey(PROJECT_KEY, wrapped, context)).toEqual(BLOB_KEY);
  });

  it('encodes contexts canonically regardless of property order', () => {
    const reordered = {
      versionId: '7',
      kind: 'document',
      keyEpoch: 2,
      projectId: 'project-a',
      purpose: 'version-key'
    } as const;
    expect(encodeWrapContext(reordered)).toEqual(
      encodeWrapContext(BLOB_CONTEXT)
    );
  });
});

describe('passkey PRF input', () => {
  it('is fixed and cannot be altered through a returned copy', () => {
    const first = passkeyPrfInput();
    expect(new TextDecoder().decode(first)).toBe(
      'OpenZCAD E2EE v1 passkey unlock'
    );
    first.fill(0);
    expect(passkeyPrfInput()).not.toBe(first);
    expect(new TextDecoder().decode(passkeyPrfInput())).toBe(
      'OpenZCAD E2EE v1 passkey unlock'
    );
  });
});

describe('share snapshot keys', () => {
  it('wraps one version key for members and for link visitors', async () => {
    const projectKey = generateSymmetricKey();
    const shareKey = generateSymmetricKey();
    const versionKey = generateSymmetricKey();
    const context = {
      projectId: 'project-a',
      keyEpoch: 2,
      shareId: 'share-1',
      versionId: '9'
    };
    // The caller's array changes mid-call: both wraps still carry the key
    // as it was when the call began.
    const callerCopy = new Uint8Array(versionKey);
    const callerShareKey = new Uint8Array(shareKey);
    const callerContext = { ...context };
    const wrapping = wrapShareSnapshotKey(
      projectKey,
      callerShareKey,
      callerCopy,
      callerContext
    );
    callerCopy.fill(0);
    callerShareKey.fill(0);
    callerContext.shareId = 'share-2';
    const wraps = await wrapping;
    expect(wraps.forMembers[0]).toBe(2);
    expect(wraps.forLinkVisitors[0]).toBe(2);
    expect(
      await unwrapKey(projectKey, wraps.forMembers, {
        purpose: 'version-key',
        projectId: 'project-a',
        keyEpoch: 2,
        kind: 'share-snapshot',
        versionId: '9'
      })
    ).toEqual(versionKey);
    const visitorContext: WrapContext = {
      purpose: 'share-version-key',
      projectId: 'project-a',
      keyEpoch: 2,
      shareId: 'share-1',
      versionId: '9'
    };
    expect(
      await unwrapKey(shareKey, wraps.forLinkVisitors, visitorContext)
    ).toEqual(versionKey);
    // A visitor's share key opens neither the member wrap nor another share.
    await rejectsWith(
      unwrapKey(shareKey, wraps.forMembers, {
        purpose: 'version-key',
        projectId: 'project-a',
        keyEpoch: 2,
        kind: 'share-snapshot',
        versionId: '9'
      }),
      'authentication-failed'
    );
    await rejectsWith(
      unwrapKey(shareKey, wraps.forLinkVisitors, {
        ...visitorContext,
        shareId: 'share-2'
      }),
      'authentication-failed'
    );
    // The visitor wrap binds the snapshot's key epoch too.
    await rejectsWith(
      unwrapKey(shareKey, wraps.forLinkVisitors, {
        ...visitorContext,
        keyEpoch: 3
      }),
      'authentication-failed'
    );
  });
});

describe('sealing to a public key', () => {
  const CONTEXT: WrapContext = {
    purpose: 'project-key',
    userId: 'member-1',
    projectId: 'project-a',
    keyEpoch: 4
  };

  it('seals a project key to a member and opens it', async () => {
    const member = await generateEncryptionKeyPair();
    const raw = await exportPublicKey(member.publicKey);
    const sealed = await sealKey(raw, PROJECT_KEY, CONTEXT);
    expect(sealed[0]).toBe(1);
    expect(sealed.byteLength).toBe(1 + 65 + 12 + 32 + 16);
    expect(await openSealedKey(member, sealed, CONTEXT)).toEqual(PROJECT_KEY);
    expect(
      await openSealedKey(
        { privateKey: member.privateKey, publicKey: raw },
        sealed,
        CONTEXT
      )
    ).toEqual(PROJECT_KEY);
    // A re-wrap under the member's own account key afterwards.
    const accountKey = generateSymmetricKey();
    const rewrapped = await wrapKey(accountKey, PROJECT_KEY, CONTEXT);
    expect(await unwrapKey(accountKey, rewrapped, CONTEXT)).toEqual(
      PROJECT_KEY
    );
  });

  it('only the named recipient, context and version open it', async () => {
    const member = await generateEncryptionKeyPair();
    const other = await generateEncryptionKeyPair();
    const sealed = await sealKey(member.publicKey, PROJECT_KEY, CONTEXT);
    await rejectsWith(
      openSealedKey(other, sealed, CONTEXT),
      'authentication-failed'
    );
    // The right private key with a different claimed public key fails too.
    await rejectsWith(
      openSealedKey(
        { privateKey: member.privateKey, publicKey: other.publicKey },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    await rejectsWith(
      openSealedKey(member, sealed, { ...CONTEXT, keyEpoch: 5 }),
      'authentication-failed'
    );
    await rejectsWith(
      openSealedKey(member, sealed, { ...CONTEXT, userId: 'member-2' }),
      'authentication-failed'
    );
    for (const at of [1, 40, 66, 80, sealed.byteLength - 1]) {
      const forged = new Uint8Array(sealed);
      forged[at]! ^= 0x01;
      await expect(
        openSealedKey(member, forged, CONTEXT)
      ).rejects.toBeInstanceOf(E2eeError);
    }
    const future = new Uint8Array(sealed);
    future[0] = 9;
    await rejectsWith(
      openSealedKey(member, future, CONTEXT),
      'unsupported-version'
    );
    await rejectsWith(
      openSealedKey(member, sealed.subarray(0, 70), CONTEXT),
      'malformed'
    );
  });

  it('a caller editing its arrays mid-call cannot split a seal', async () => {
    // The ECDH key and the HKDF salt must come from the same bytes: each
    // call copies its inputs before the first await.
    const member = await generateEncryptionKeyPair();
    const raw = await exportPublicKey(member.publicKey);
    const secret = new Uint8Array(PROJECT_KEY);
    const pending = sealKey(raw, secret, CONTEXT);
    raw.fill(0);
    secret.fill(0);
    const sealed = await pending;
    const own = await exportPublicKey(member.publicKey);
    const opening = openSealedKey(
      { privateKey: member.privateKey, publicKey: own },
      sealed,
      CONTEXT
    );
    own.fill(0);
    sealed.fill(0);
    expect(await opening).toEqual(PROJECT_KEY);
  });

  it('opens with the recipient as passed, even if it changes mid-call', async () => {
    const member = await generateEncryptionKeyPair();
    const other = await generateEncryptionKeyPair();
    const sealed = await sealKey(member.publicKey, PROJECT_KEY, CONTEXT);
    const recipient = {
      privateKey: member.privateKey,
      publicKey: member.publicKey
    };
    const opening = openSealedKey(recipient, sealed, CONTEXT);
    recipient.privateKey = other.privateKey;
    recipient.publicKey = other.publicKey;
    expect(await opening).toEqual(PROJECT_KEY);
  });

  it('seals the account key to a device being approved', async () => {
    const device = await generateEncryptionKeyPair(false);
    expect(device.privateKey.extractable).toBe(false);
    const accountKey = generateSymmetricKey();
    const context: SealContext = {
      purpose: 'account-key',
      userId: 'user-1',
      method: 'device-approval',
      unlockId: 'device-2'
    };
    const sealed = await sealKey(device.publicKey, accountKey, context);
    expect(await openSealedKey(device, sealed, context)).toEqual(accountKey);
  });

  it('seals the account key to every kind of certified unlock target', async () => {
    const accountKey = generateSymmetricKey();
    for (const method of [
      'device',
      'recovery-key',
      'passkey-prf',
      'device-approval'
    ] as const) {
      const target = await generateEncryptionKeyPair(false);
      const context: SealContext = {
        purpose: 'account-key',
        userId: 'user-1',
        method,
        unlockId: 'target-1'
      };
      const sealed = await sealKey(target.publicKey, accountKey, context);
      expect(await openSealedKey(target, sealed, context)).toEqual(accountKey);
      // The method is bound: a device seal never opens as a recovery seal.
      const other: SealContext = {
        ...context,
        method: method === 'device' ? 'recovery-key' : 'device'
      };
      await rejectsWith(
        openSealedKey(target, sealed, other),
        'authentication-failed'
      );
    }
  });

  it('seals the identity key only to recovery-key and passkey targets', async () => {
    const identity = await generateSigningKeyPair();
    const pkcs8 = await exportPrivateKey(identity.privateKey);
    const target = await generateEncryptionKeyPair(false);
    const context: SealContext = {
      purpose: 'identity-key',
      userId: 'user-1',
      method: 'recovery-key',
      unlockId: 'rk-1'
    };
    const sealed = await sealKey(target.publicKey, pkcs8, context);
    expect(await openSealedKey(target, sealed, context)).toEqual(pkcs8);
    // Never to a device: the identity-key context schema has no such method.
    for (const method of ['device', 'device-approval']) {
      await rejectsWith(
        sealKey(target.publicKey, pkcs8, {
          ...context,
          method
        } as unknown as SealContext),
        'invalid-argument'
      );
    }
  });

  it('never seals the encryption, unlock-target, version or share keys', async () => {
    // Those stay inside their wrap hierarchy: a seal under any other purpose
    // is refused at runtime, typed or not.
    const member = await generateEncryptionKeyPair();
    const sealed = await sealKey(member.publicKey, PROJECT_KEY, CONTEXT);
    for (const context of [
      { purpose: 'encryption-private-key', userId: 'u', keyId: 'k' },
      {
        purpose: 'unlock-target-key',
        userId: 'u',
        method: 'recovery-key',
        unlockId: 'r',
        identityKeyHash: 'ab'
      },
      {
        purpose: 'version-key',
        projectId: 'p',
        keyEpoch: 1,
        kind: 'document',
        versionId: 'v'
      },
      { purpose: 'share-key', projectId: 'p', keyEpoch: 1, shareId: 's' },
      { purpose: 'dedupe-secret', projectId: 'p', keyEpoch: 1 }
    ] as unknown as SealContext[]) {
      await rejectsWith(
        sealKey(member.publicKey, patternBytes(32), context),
        'invalid-argument'
      );
      await rejectsWith(
        openSealedKey(member, sealed, context),
        'invalid-argument'
      );
    }
  });

  it('wraps an unlock target under its secret, bound to the identity', async () => {
    const recoverySecret = generateSymmetricKey();
    const target = await generateEncryptionKeyPair();
    const pkcs8 = await exportPrivateKey(target.privateKey);
    const context: WrapContext = {
      purpose: 'unlock-target-key',
      userId: 'user-1',
      method: 'recovery-key',
      unlockId: 'rk-1',
      identityKeyHash: 'a'.repeat(64)
    };
    const wrapped = await wrapKey(recoverySecret, pkcs8, context);
    expect(wrapped[0]).toBe(1);
    expect(await unwrapKey(recoverySecret, wrapped, context)).toEqual(pkcs8);
    await rejectsWith(
      unwrapKey(recoverySecret, wrapped, {
        ...context,
        identityKeyHash: 'b'.repeat(64)
      }),
      'authentication-failed'
    );
    await rejectsWith(
      unwrapKey(generateSymmetricKey(), wrapped, context),
      'authentication-failed'
    );
  });

  it('exports only P-256 public keys', async () => {
    for (const algorithm of ['ECDSA', 'ECDH'] as const) {
      const p384 = await crypto.subtle.generateKey(
        { name: algorithm, namedCurve: 'P-384' },
        true,
        algorithm === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits']
      );
      await rejectsWith(exportPublicKey(p384.publicKey), 'invalid-argument');
    }
    const ok = await generateEncryptionKeyPair();
    expect((await exportPublicKey(ok.publicKey)).byteLength).toBe(65);
  });

  it('refuses a non-extractable public key with a typed error', async () => {
    const member = await generateEncryptionKeyPair();
    const raw = await exportPublicKey(member.publicKey);
    const fixed = await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    await rejectsWith(exportPublicKey(fixed), 'invalid-argument');
    await rejectsWith(
      sealKey(fixed, PROJECT_KEY, {
        purpose: 'project-key',
        userId: 'u1',
        projectId: 'p',
        keyEpoch: 1
      }),
      'invalid-argument'
    );
  });

  it('exports only P-256 private keys', async () => {
    const p384 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      true,
      ['sign', 'verify']
    );
    await rejectsWith(exportPrivateKey(p384.privateKey), 'invalid-argument');
    const fixed = await generateEncryptionKeyPair(false);
    await rejectsWith(exportPrivateKey(fixed.privateKey), 'invalid-argument');
    const ok = await generateEncryptionKeyPair();
    expect(
      await importEncryptionPrivateKey(await exportPrivateKey(ok.privateKey))
    ).toBeDefined();
  });

  it('refuses ECDH keys on other curves with typed errors', async () => {
    const p384 = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-384' },
      false,
      ['deriveBits']
    );
    await rejectsWith(
      sealKey(p384.publicKey, PROJECT_KEY, CONTEXT),
      'invalid-argument'
    );
    const member = await generateEncryptionKeyPair();
    const sealed = await sealKey(member.publicKey, PROJECT_KEY, CONTEXT);
    await rejectsWith(
      openSealedKey(
        { privateKey: p384.privateKey, publicKey: member.publicKey },
        sealed,
        CONTEXT
      ),
      'invalid-argument'
    );
    await rejectsWith(
      openSealedKey(
        { privateKey: member.privateKey, publicKey: p384.publicKey },
        sealed,
        CONTEXT
      ),
      'invalid-argument'
    );
  });

  it('rejects malformed public keys', async () => {
    const raw = await exportPublicKey(
      (await generateEncryptionKeyPair()).publicKey
    );
    const offCurve = new Uint8Array(raw);
    offCurve[64]! ^= 0x01;
    await rejectsWith(importEncryptionPublicKey(offCurve), 'malformed');
    await rejectsWith(importEncryptionPublicKey(raw.subarray(1)), 'malformed');
    await rejectsWith(sealKey(offCurve, PROJECT_KEY, CONTEXT), 'malformed');
    await rejectsWith(
      importEncryptionPrivateKey(patternBytes(40)),
      'malformed'
    );
  });
});

describe('project data wraps', () => {
  const ACCOUNT_KEY = patternBytes(32, 0x50);
  const CONTEXTS: WrapContext[] = [
    { purpose: 'rejoin-psk', userId: 'u1', projectId: 'p', keyEpoch: 12 },
    {
      purpose: 'archived-project-key',
      projectId: 'p',
      archivedEpoch: 1,
      underEpoch: 4
    },
    {
      purpose: 'previous-account-key',
      userId: 'u1',
      generation: 1,
      keySequence: 3
    }
  ];

  it('wraps each new purpose with AES-KW and opens it back', async () => {
    for (const context of CONTEXTS) {
      const wrapped = await wrapKey(ACCOUNT_KEY, BLOB_KEY, context);
      expect(wrapped[0]).toBe(2);
      expect(wrapped.byteLength).toBe(41);
      expect(await unwrapKey(ACCOUNT_KEY, wrapped, context)).toEqual(BLOB_KEY);
    }
  });

  it('binds every field, and no purpose opens another', async () => {
    const moved = (context: WrapContext, change: object): WrapContext => ({
      ...context,
      ...change
    });
    const cases: [WrapContext, WrapContext[]][] = [
      [
        CONTEXTS[0]!,
        [
          moved(CONTEXTS[0]!, { userId: 'u2' }),
          moved(CONTEXTS[0]!, { projectId: 'q' }),
          moved(CONTEXTS[0]!, { keyEpoch: 13 })
        ]
      ],
      [
        CONTEXTS[1]!,
        [
          moved(CONTEXTS[1]!, { projectId: 'q' }),
          moved(CONTEXTS[1]!, { archivedEpoch: 2 }),
          moved(CONTEXTS[1]!, { underEpoch: 5 })
        ]
      ],
      [
        CONTEXTS[2]!,
        [
          moved(CONTEXTS[2]!, { userId: 'u2' }),
          moved(CONTEXTS[2]!, { keySequence: 4 })
        ]
      ]
    ];
    for (const [context, others] of cases) {
      const wrapped = await wrapKey(ACCOUNT_KEY, BLOB_KEY, context);
      for (const other of [
        ...others,
        ...CONTEXTS.filter((c) => c !== context)
      ]) {
        await rejectsWith(
          unwrapKey(ACCOUNT_KEY, wrapped, other),
          'authentication-failed'
        );
      }
    }
  });

  it('keeps rejoin PSKs of the same MLS epoch apart across a group reset', async () => {
    // Group generation 0 starts at key epoch 0. A reset after key epoch 5
    // starts generation 1 at key epoch base 6 (decision D10), and its MLS
    // epochs restart at 0. MLS epoch 3 is key epoch 3 in generation 0 and
    // key epoch 9 in generation 1: two PSKs, two contexts.
    const psk = (keyEpoch: number): WrapContext => ({
      purpose: 'rejoin-psk',
      userId: 'u1',
      projectId: 'p',
      keyEpoch
    });
    const MLS_EPOCH = 3;
    const before = psk(0 + MLS_EPOCH);
    const after = psk(6 + MLS_EPOCH);
    expect(encodeWrapContext(before)).not.toEqual(encodeWrapContext(after));
    const oldPsk = patternBytes(32, 0x10);
    const newPsk = patternBytes(32, 0x20);
    const oldWrap = await wrapKey(ACCOUNT_KEY, oldPsk, before);
    const newWrap = await wrapKey(ACCOUNT_KEY, newPsk, after);
    expect(await unwrapKey(ACCOUNT_KEY, oldWrap, before)).toEqual(oldPsk);
    expect(await unwrapKey(ACCOUNT_KEY, newWrap, after)).toEqual(newPsk);
    // A server that serves one generation's wrap as the other's, relabelled
    // with the other generation's key epoch, gets nothing to open.
    await rejectsWith(
      unwrapKey(ACCOUNT_KEY, oldWrap, after),
      'authentication-failed'
    );
    await rejectsWith(
      unwrapKey(ACCOUNT_KEY, newWrap, before),
      'authentication-failed'
    );
  });

  it('validates the new contexts', async () => {
    const bad: unknown[] = [
      { purpose: 'rejoin-psk', userId: 'u1', projectId: 'p' },
      { purpose: 'rejoin-psk', userId: 'u1', projectId: 'p', keyEpoch: -1 },
      // The MLS epoch restarts at each group reset, so it is never the label.
      { purpose: 'rejoin-psk', userId: 'u1', projectId: 'p', epoch: 1 },
      {
        purpose: 'rejoin-psk',
        userId: 'u1',
        projectId: 'p',
        keyEpoch: 1,
        epoch: 1
      },
      {
        purpose: 'archived-project-key',
        projectId: 'p',
        archivedEpoch: 4,
        underEpoch: 4
      },
      {
        purpose: 'archived-project-key',
        projectId: 'p',
        archivedEpoch: 5,
        underEpoch: 4
      },
      {
        purpose: 'previous-account-key',
        userId: '',
        generation: 1,
        keySequence: 0
      },
      {
        purpose: 'previous-account-key',
        userId: 'u',
        generation: 1,
        keySequence: 2 ** 32
      }
    ];
    for (const context of bad) {
      expect(() => encodeWrapContext(context as WrapContext)).toThrow(
        expect.objectContaining({ code: 'invalid-argument' }) as unknown
      );
    }
    await rejectsWith(
      wrapKey(ACCOUNT_KEY, patternBytes(40), CONTEXTS[0]!),
      'invalid-argument'
    );
  });

  it('are never sealed', async () => {
    const member = await generateEncryptionKeyPair();
    for (const context of CONTEXTS) {
      await rejectsWith(
        sealKey(member.publicKey, BLOB_KEY, context as unknown as SealContext),
        'invalid-argument'
      );
    }
  });

  it('chains account keys backwards only', async () => {
    // Four account keys at device-list sequences 0, 2, 5 and 6: each
    // rotation wraps the replaced key under its successor.
    const sequences = [0, 2, 5, 6];
    const keys = sequences.map(() => generateSymmetricKey());
    const history = new Map<number, Uint8Array>();
    for (let i = 0; i + 1 < keys.length; i += 1) {
      history.set(
        sequences[i]!,
        await wrapKey(keys[i + 1]!, keys[i]!, {
          purpose: 'previous-account-key',
          userId: 'u1',
          generation: 1,
          keySequence: sequences[i]!
        })
      );
    }
    // The newest key walks back to every older one.
    let current = keys.at(-1)!;
    for (let i = keys.length - 2; i >= 0; i -= 1) {
      current = await unwrapKey(current, history.get(sequences[i]!)!, {
        purpose: 'previous-account-key',
        userId: 'u1',
        generation: 1,
        keySequence: sequences[i]!
      });
      expect(current).toEqual(keys[i]);
    }
    // The oldest key opens none of the wraps, so none of the newer keys.
    for (const [keySequence, wrapped] of history) {
      if (keySequence === sequences[0]) continue;
      await rejectsWith(
        unwrapKey(keys[0]!, wrapped, {
          purpose: 'previous-account-key',
          userId: 'u1',
          generation: 1,
          keySequence
        }),
        'authentication-failed'
      );
    }
    // A wrap relabelled with another key's sequence does not open.
    await rejectsWith(
      unwrapKey(keys[2]!, history.get(2)!, {
        purpose: 'previous-account-key',
        userId: 'u1',
        generation: 1,
        keySequence: 5
      }),
      'authentication-failed'
    );
    // Sequences restart for each identity: a wrap relabelled with another
    // generation does not open either.
    await rejectsWith(
      unwrapKey(keys[1]!, history.get(0)!, {
        purpose: 'previous-account-key',
        userId: 'u1',
        generation: 2,
        keySequence: 0
      }),
      'authentication-failed'
    );
  });

  it('version keys of the new envelope kinds wrap under the project key', async () => {
    for (const kind of ['project-info', 'key-archive'] as const) {
      const context: WrapContext = { ...BLOB_CONTEXT, kind };
      const wrapped = await wrapKey(PROJECT_KEY, BLOB_KEY, context);
      expect(await unwrapKey(PROJECT_KEY, wrapped, context)).toEqual(BLOB_KEY);
      await rejectsWith(
        unwrapKey(PROJECT_KEY, wrapped, BLOB_CONTEXT),
        'authentication-failed'
      );
    }
  });
});

describe('AES-KW on an engine that skips the integrity check', () => {
  /**
   * Playwright's Windows WebKit build returns a zeroed key from an AES-KW
   * unwrap under the wrong KEK, or of a tampered wrap, instead of throwing.
   * This stub behaves the same way, so the package must catch it itself.
   */
  function nonVerifyingEngine() {
    const subtle = crypto.subtle;
    const original = subtle.unwrapKey.bind(subtle);
    const zeroed = vi.fn();
    const spy = vi
      .spyOn(subtle, 'unwrapKey')
      .mockImplementation(
        async (...args: Parameters<SubtleCrypto['unwrapKey']>) => {
          try {
            return await original(...args);
          } catch {
            zeroed();
            return subtle.importKey(
              'raw',
              new Uint8Array(32),
              'AES-GCM',
              true,
              ['encrypt']
            );
          }
        }
      );
    return { spy, zeroed };
  }

  it('still refuses a wrong key, a wrong context and a flipped byte', async () => {
    const contexts: WrapContext[] = [
      BLOB_CONTEXT,
      { purpose: 'share-key', projectId: 'p', keyEpoch: 1, shareId: 's' },
      { purpose: 'rejoin-psk', userId: 'u1', projectId: 'p', keyEpoch: 3 },
      {
        purpose: 'archived-project-key',
        projectId: 'p',
        archivedEpoch: 0,
        underEpoch: 1
      },
      {
        purpose: 'previous-account-key',
        userId: 'u1',
        generation: 1,
        keySequence: 0
      }
    ];
    const wraps = await Promise.all(
      contexts.map((context) => wrapKey(PROJECT_KEY, BLOB_KEY, context))
    );
    const { spy, zeroed } = nonVerifyingEngine();
    try {
      for (const [i, context] of contexts.entries()) {
        const wrapped = wraps[i]!;
        await rejectsWith(
          unwrapKey(patternBytes(32, 0x77), wrapped, context),
          'authentication-failed'
        );
        await rejectsWith(
          unwrapKey(PROJECT_KEY, wrapped, contexts[(i + 1) % contexts.length]!),
          'authentication-failed'
        );
        for (const at of [1, 20, 40]) {
          const flipped = new Uint8Array(wrapped);
          flipped[at]! ^= 0x01;
          await rejectsWith(
            unwrapKey(PROJECT_KEY, flipped, context),
            'authentication-failed'
          );
        }
        // A valid unwrap still opens.
        expect(await unwrapKey(PROJECT_KEY, wrapped, context)).toEqual(
          BLOB_KEY
        );
      }
      // The stub really did hand back zeroed keys instead of refusing.
      expect(zeroed).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the fixed KW vector byte-identical and opening', async () => {
    // The `wrap v1 vector` in vectors.test.ts.
    const kek = patternBytes(32, 0x10);
    const secret = patternBytes(32, 0x30);
    const context: WrapContext = {
      purpose: 'version-key',
      projectId: 'prj_1',
      keyEpoch: 1,
      kind: 'document',
      versionId: '5'
    };
    const vector = fromHex(
      '02bbbd0963d86843d8312990b54c24a975feb9cbf435334efaba7d1078736e81400335de6fcee2946f'
    );
    expect(await wrapKey(kek, secret, context)).toEqual(vector);
    const { spy } = nonVerifyingEngine();
    try {
      expect(await unwrapKey(kek, vector, context)).toEqual(secret);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('hybrid Seal 2 (ECDH P-256 + ML-KEM-768)', () => {
  const CONTEXT: SealV2Context = {
    purpose: 'account-key',
    userId: 'member-1',
    method: 'device',
    unlockId: 'device-a'
  };
  const ACCOUNT_KEY = patternBytes(32);
  /** Byte offsets of a Seal 2 record's fields. */
  const EPHEMERAL_AT = 1;
  const KEM_AT = EPHEMERAL_AT + 65;
  const IV_AT = KEM_AT + ML_KEM_768_CIPHERTEXT_BYTES;
  const BODY_AT = IV_AT + 12;

  async function hybridRecipient(
    extractable = true
  ): Promise<SealV2Recipient & { mlKemSeed: Uint8Array }> {
    const ecdh = await generateEncryptionKeyPair(extractable);
    const mlKem = await generateMlKem768KeyPair();
    return {
      ecdhPrivateKey: ecdh.privateKey,
      ecdhPublicKey: ecdh.publicKey,
      mlKemSeed: mlKem.seed,
      mlKemPublicKey: mlKem.publicKey
    };
  }

  it('seals and opens account and classical identity keys', async () => {
    const recipient = await hybridRecipient(false);
    const accountKey = generateSymmetricKey();
    const identity = await generateSigningKeyPair();
    const pkcs8 = await exportPrivateKey(identity.privateKey);
    const cases: [SealV2Context, Uint8Array][] = [
      ...(
        ['device', 'recovery-key', 'passkey-prf', 'device-approval'] as const
      ).map((method): [SealV2Context, Uint8Array] => [
        { purpose: 'account-key', userId: 'user-1', method, unlockId: 't-1' },
        accountKey
      ]),
      ...(['recovery-key', 'passkey-prf'] as const).map(
        (method): [SealV2Context, Uint8Array] => [
          {
            purpose: 'identity-key',
            userId: 'user-1',
            method,
            unlockId: 't-1'
          },
          pkcs8
        ]
      )
    ];
    for (const [context, secret] of cases) {
      const sealed = await sealKeyV2(recipient, secret, context);
      expect(sealed[0]).toBe(2);
      expect(sealed.byteLength).toBe(BODY_AT + secret.byteLength + 16);
      expect(await openSealedKeyV2(recipient, sealed, context)).toEqual(secret);
    }
    // Raw public keys work as well as imported ones.
    const raw = {
      ...recipient,
      ecdhPublicKey: await exportPublicKey(recipient.ecdhPublicKey as CryptoKey)
    };
    const sealed = await sealKeyV2(raw, ACCOUNT_KEY, CONTEXT);
    expect(await openSealedKeyV2(raw, sealed, CONTEXT)).toEqual(ACCOUNT_KEY);
    expect(await openSealedKeyV2(recipient, sealed, CONTEXT)).toEqual(
      ACCOUNT_KEY
    );
  });

  it('refuses any tampered field', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    // Another valid ephemeral key: authentic point, wrong secret.
    const swapped = new Uint8Array(sealed);
    swapped.set(
      await exportPublicKey((await generateEncryptionKeyPair()).publicKey),
      EPHEMERAL_AT
    );
    await rejectsWith(
      openSealedKeyV2(recipient, swapped, CONTEXT),
      'authentication-failed'
    );
    // A flipped coordinate bit leaves the curve, or changes the secret.
    const offCurve = new Uint8Array(sealed);
    offCurve[EPHEMERAL_AT + 40]! ^= 0x01;
    await expect(
      openSealedKeyV2(recipient, offCurve, CONTEXT)
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof E2eeError &&
        (e.code === 'malformed' || e.code === 'authentication-failed')
    );
    // ML-KEM ciphertext (implicit rejection), IV, ciphertext and tag.
    for (const at of [
      KEM_AT,
      KEM_AT + 500,
      IV_AT - 1,
      IV_AT,
      IV_AT + 11,
      BODY_AT,
      sealed.byteLength - 1
    ]) {
      const forged = new Uint8Array(sealed);
      forged[at]! ^= 0x01;
      await rejectsWith(
        openSealedKeyV2(recipient, forged, CONTEXT),
        'authentication-failed'
      );
    }
  });

  it('opens only for the named recipient and context', async () => {
    const recipient = await hybridRecipient();
    const other = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    for (const context of [
      { ...CONTEXT, method: 'passkey-prf' as const },
      { ...CONTEXT, userId: 'member-2' },
      { ...CONTEXT, unlockId: 'device-b' }
    ]) {
      await rejectsWith(
        openSealedKeyV2(recipient, sealed, context),
        'authentication-failed'
      );
    }
    // A wrong ECDH pair, with the right ML-KEM pair.
    await rejectsWith(
      openSealedKeyV2(
        {
          ...recipient,
          ecdhPrivateKey: other.ecdhPrivateKey,
          ecdhPublicKey: other.ecdhPublicKey
        },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    // The right ECDH private key under another claimed public key.
    await rejectsWith(
      openSealedKeyV2(
        { ...recipient, ecdhPublicKey: other.ecdhPublicKey },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    // A wrong ML-KEM pair, with the right ECDH pair.
    await rejectsWith(
      openSealedKeyV2(
        {
          ...recipient,
          mlKemSeed: other.mlKemSeed,
          mlKemPublicKey: other.mlKemPublicKey
        },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    // An ML-KEM public key that is not the seed's is the caller's mix-up.
    await rejectsWith(
      openSealedKeyV2(
        { ...recipient, mlKemPublicKey: other.mlKemPublicKey },
        sealed,
        CONTEXT
      ),
      'invalid-argument'
    );
    await rejectsWith(
      openSealedKeyV2(
        { ...recipient, mlKemSeed: other.mlKemSeed },
        sealed,
        CONTEXT
      ),
      'invalid-argument'
    );
  });

  it('needs both halves: a wrong ECDH or ML-KEM secret alone fails', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const ecdhPrivateKey = recipient.ecdhPrivateKey as CryptoKey;
    const hostKey = (flip: boolean): ExternalAgreementKey => ({
      external: 'ecdh-p256',
      async deriveBits(peer) {
        const secret = new Uint8Array(
          await crypto.subtle.deriveBits(
            { name: 'ECDH', public: await importEncryptionPublicKey(peer) },
            ecdhPrivateKey,
            256
          )
        );
        if (flip) secret[0]! ^= 0x01;
        return secret;
      }
    });
    // Control: the true ECDH secret through a host key opens the seal.
    expect(
      await openSealedKeyV2(
        { ...recipient, ecdhPrivateKey: hostKey(false) },
        sealed,
        CONTEXT
      )
    ).toEqual(ACCOUNT_KEY);
    // Only the ECDH secret differs; the ML-KEM half is genuine.
    await rejectsWith(
      openSealedKeyV2(
        { ...recipient, ecdhPrivateKey: hostKey(true) },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    // Only the ML-KEM secret differs; the ECDH half is genuine.
    const decapsulate = mlKem768.decapsulate.bind(mlKem768);
    const spy = vi
      .spyOn(mlKem768, 'decapsulate')
      .mockImplementation(async (ciphertext, seed) => {
        const secret = await decapsulate(ciphertext, seed);
        secret[31]! ^= 0x80;
        return secret;
      });
    try {
      await rejectsWith(
        openSealedKeyV2(recipient, sealed, CONTEXT),
        'authentication-failed'
      );
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect(await openSealedKeyV2(recipient, sealed, CONTEXT)).toEqual(
      ACCOUNT_KEY
    );
  });

  it('opens with an external ML-KEM key the native host holds', async () => {
    const recipient = await hybridRecipient();
    const seed = recipient.mlKemSeed;
    const sealed = await sealKeyV2(recipient, PROJECT_KEY, CONTEXT);
    const returned: Uint8Array[] = [];
    const hostKey = (
      answer: (ciphertext: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>,
      publicKey: Uint8Array = recipient.mlKemPublicKey
    ): ExternalDecapsulationKey => ({
      external: 'ml-kem-768',
      publicKey,
      async decapsulate(ciphertext) {
        const secret = await answer(ciphertext);
        returned.push(secret);
        return secret;
      }
    });
    const genuine = (ciphertext: Uint8Array) =>
      mlKem768.decapsulate(ciphertext, seed);
    // The seed never runs here: the host decapsulates.
    const keygen = vi.spyOn(mlKem768, 'keygen');
    const decapsulate = vi.spyOn(mlKem768, 'decapsulate');
    let host: ExternalDecapsulationKey;
    try {
      host = hostKey(async (ciphertext) => {
        expect(ciphertext).toEqual(sealed.subarray(KEM_AT, IV_AT));
        return genuine(ciphertext);
      });
      decapsulate.mockClear();
      expect(
        await openSealedKeyV2(
          { ...recipient, mlKemSeed: host },
          sealed,
          CONTEXT
        )
      ).toEqual(PROJECT_KEY);
      expect(keygen).not.toHaveBeenCalled();
      expect(decapsulate).toHaveBeenCalledTimes(1); // by `genuine` only
    } finally {
      keygen.mockRestore();
      decapsulate.mockRestore();
    }
    // The secret the host handed over is wiped once used.
    expect(returned.at(-1)).toEqual(new Uint8Array(32));
    // Both halves external at once, as on the desktop.
    const ecdhPrivateKey = recipient.ecdhPrivateKey as CryptoKey;
    const ecdhHost: ExternalAgreementKey = {
      external: 'ecdh-p256',
      deriveBits: async (peer) =>
        new Uint8Array(
          await crypto.subtle.deriveBits(
            { name: 'ECDH', public: await importEncryptionPublicKey(peer) },
            ecdhPrivateKey,
            256
          )
        )
    };
    expect(
      await openSealedKeyV2(
        { ...recipient, ecdhPrivateKey: ecdhHost, mlKemSeed: host },
        sealed,
        CONTEXT
      )
    ).toEqual(PROJECT_KEY);
    // A wrong secret fails authentication; a broken host is refused.
    await rejectsWith(
      openSealedKeyV2(
        {
          ...recipient,
          mlKemSeed: hostKey(async (ciphertext) => {
            const secret = await genuine(ciphertext);
            secret[0]! ^= 0x01;
            return secret;
          })
        },
        sealed,
        CONTEXT
      ),
      'authentication-failed'
    );
    for (const answer of [
      async () => new Uint8Array(31),
      async () => {
        throw new Error('Keychain locked');
      }
    ]) {
      await rejectsWith(
        openSealedKeyV2(
          { ...recipient, mlKemSeed: hostKey(answer) },
          sealed,
          CONTEXT
        ),
        'invalid-argument'
      );
    }
  });

  it('refuses a host ML-KEM key paired with another public key, before decapsulating', async () => {
    // Device A's host key, named with device B's public key: a record that
    // encapsulated to A while its KDF salt names B must not open.
    const a = await hybridRecipient();
    const b = await hybridRecipient();
    let asked = 0;
    const hostKey = (publicKey: Uint8Array): ExternalDecapsulationKey => ({
      external: 'ml-kem-768',
      publicKey,
      async decapsulate(ciphertext) {
        asked++;
        return mlKem768.decapsulate(ciphertext, a.mlKemSeed);
      }
    });
    const sealed = await sealKeyV2(a, PROJECT_KEY, CONTEXT);
    for (const [named, hostPublicKey] of [
      [b.mlKemPublicKey, a.mlKemPublicKey], // the caller names B
      [a.mlKemPublicKey, b.mlKemPublicKey] // the host key claims B
    ] as const) {
      await rejectsWith(
        openSealedKeyV2(
          {
            ...a,
            mlKemSeed: hostKey(hostPublicKey),
            mlKemPublicKey: named
          },
          sealed,
          CONTEXT
        ),
        'invalid-argument'
      );
    }
    // A host key naming a malformed public key is refused as malformed.
    await rejectsWith(
      openSealedKeyV2(
        { ...a, mlKemSeed: hostKey(new Uint8Array(1183)) },
        sealed,
        CONTEXT
      ),
      'malformed'
    );
    expect(asked).toBe(0);
    // Control: the matching pair opens.
    expect(
      await openSealedKeyV2(
        { ...a, mlKemSeed: hostKey(a.mlKemPublicKey) },
        sealed,
        CONTEXT
      )
    ).toEqual(PROJECT_KEY);
    expect(asked).toBe(1);
  });

  it('keeps Seal 1 and Seal 2 apart by version byte', async () => {
    const recipient = await hybridRecipient();
    const v1Recipient = {
      privateKey: recipient.ecdhPrivateKey,
      publicKey: recipient.ecdhPublicKey
    };
    const v1 = await sealKey(recipient.ecdhPublicKey, ACCOUNT_KEY, CONTEXT);
    const v2 = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    // A Seal 1 is a known format, so the Seal 2 reader calls it malformed.
    await rejectsWith(openSealedKeyV2(recipient, v1, CONTEXT), 'malformed');
    // The Seal 1 reader is unchanged: version 2 is unknown to it.
    await rejectsWith(
      openSealedKey(v1Recipient, v2, CONTEXT),
      'unsupported-version'
    );
    // At any length: the version is read before Seal 1's size cap, so a
    // Seal 2 larger than any Seal 1 is still unknown, not malformed.
    const largeV2 = new Uint8Array(MAX_SEAL_RECORD_BYTES + 1);
    largeV2[0] = 2;
    await rejectsWith(
      openSealedKey(v1Recipient, largeV2, CONTEXT),
      'unsupported-version'
    );
    const largeV1 = new Uint8Array(MAX_SEAL_RECORD_BYTES + 1);
    largeV1[0] = 1;
    await rejectsWith(
      openSealedKey(v1Recipient, largeV1, CONTEXT),
      'malformed'
    );
    // A v2 body relabelled as Seal 1 (or v1 as Seal 2) is refused too.
    const relabelled = new Uint8Array(v2);
    relabelled[0] = 1;
    await rejectsWith(
      openSealedKeyV2(recipient, relabelled, CONTEXT),
      'malformed'
    );
    await expect(
      openSealedKey(v1Recipient, relabelled, CONTEXT)
    ).rejects.toBeInstanceOf(E2eeError);
    const future = new Uint8Array(v2);
    future[0] = 3;
    await rejectsWith(
      openSealedKeyV2(recipient, future, CONTEXT),
      'unsupported-version'
    );
    await rejectsWith(
      openSealedKeyV2(recipient, new Uint8Array(), CONTEXT),
      'malformed'
    );
  });

  it('refuses truncated and oversized records before decrypting', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const huge = new Uint8Array(16 * 1024 * 1024);
    huge[0] = 2;
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      for (const forged of [
        sealed.subarray(0, 1),
        sealed.subarray(0, 70),
        sealed.subarray(0, BODY_AT),
        sealed.subarray(0, sealed.byteLength - 1),
        concatBytes(sealed, new Uint8Array(1)),
        huge
      ]) {
        await rejectsWith(
          openSealedKeyV2(recipient, forged, CONTEXT),
          'malformed'
        );
      }
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
  });

  it('refuses bad keys, secrets and purposes with typed errors', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    // ML-KEM public keys come from others: a bad one is malformed.
    for (const mlKemPublicKey of [
      recipient.mlKemPublicKey.subarray(1),
      concatBytes(recipient.mlKemPublicKey, new Uint8Array(1)),
      // Every coefficient 4095 >= q fails the FIPS 203 modulus check.
      new Uint8Array(recipient.mlKemPublicKey.byteLength).fill(0xff)
    ]) {
      await rejectsWith(
        sealKeyV2({ ...recipient, mlKemPublicKey }, ACCOUNT_KEY, CONTEXT),
        'malformed'
      );
      await rejectsWith(
        openSealedKeyV2({ ...recipient, mlKemPublicKey }, sealed, CONTEXT),
        'malformed'
      );
    }
    await rejectsWith(
      sealKeyV2(
        {
          ...recipient,
          mlKemPublicKey: 'key' as unknown as Uint8Array
        },
        ACCOUNT_KEY,
        CONTEXT
      ),
      'invalid-argument'
    );
    await rejectsWith(
      sealKeyV2(
        { ...recipient, ecdhPublicKey: patternBytes(65) },
        ACCOUNT_KEY,
        CONTEXT
      ),
      'malformed'
    );
    // The opener's own seed must be 64 bytes.
    for (const mlKemSeed of [
      recipient.mlKemSeed.subarray(1),
      concatBytes(recipient.mlKemSeed, new Uint8Array(1)),
      undefined as unknown as Uint8Array
    ]) {
      await rejectsWith(
        openSealedKeyV2({ ...recipient, mlKemSeed }, sealed, CONTEXT),
        'invalid-argument'
      );
    }
    await rejectsWith(
      openSealedKeyV2(
        {
          ...recipient,
          ecdhPrivateKey: (await generateSigningKeyPair()).privateKey
        },
        sealed,
        CONTEXT
      ),
      'invalid-argument'
    );
    // An account key is exactly 32 bytes; other purposes are never sealed.
    await rejectsWith(
      sealKeyV2(recipient, patternBytes(31), CONTEXT),
      'invalid-argument'
    );
    const wrapOnly = {
      purpose: 'encryption-private-key',
      userId: 'u',
      keyId: 'k'
    } as unknown as SealV2Context;
    await rejectsWith(
      sealKeyV2(recipient, ACCOUNT_KEY, wrapOnly),
      'invalid-argument'
    );
    await rejectsWith(
      openSealedKeyV2(recipient, sealed, wrapOnly),
      'invalid-argument'
    );
  });

  it('refuses project-key contexts on sealing and opening', async () => {
    const recipient = await hybridRecipient();
    const projectContext: SealContext = {
      purpose: 'project-key',
      userId: 'member-1',
      projectId: 'project-a',
      keyEpoch: 4
    };
    const unsupported = projectContext as unknown as SealV2Context;
    await rejectsWith(
      sealKeyV2(recipient, PROJECT_KEY, unsupported),
      'invalid-argument'
    );
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    await rejectsWith(
      openSealedKeyV2(recipient, sealed, unsupported),
      'invalid-argument'
    );
  });

  it('a caller editing its arrays or recipient mid-call cannot split a seal', async () => {
    const recipient = await hybridRecipient();
    const other = await hybridRecipient();
    const ecdhRaw = await exportPublicKey(recipient.ecdhPublicKey as CryptoKey);
    const mlKemPublicKey = new Uint8Array(recipient.mlKemPublicKey);
    const secret = new Uint8Array(ACCOUNT_KEY);
    const target: { ecdhPublicKey: Uint8Array; mlKemPublicKey: Uint8Array } = {
      ecdhPublicKey: ecdhRaw,
      mlKemPublicKey
    };
    const pending = sealKeyV2(target, secret, CONTEXT);
    ecdhRaw.fill(0);
    mlKemPublicKey.fill(0);
    secret.fill(0);
    target.mlKemPublicKey = other.mlKemPublicKey;
    const sealed = await pending;
    const seed = new Uint8Array(recipient.mlKemSeed);
    const opener = { ...recipient, mlKemSeed: seed };
    const opening = openSealedKeyV2(opener, sealed, CONTEXT);
    seed.fill(0);
    sealed.fill(0);
    opener.ecdhPrivateKey = other.ecdhPrivateKey;
    opener.mlKemPublicKey = other.mlKemPublicKey;
    expect(await opening).toEqual(ACCOUNT_KEY);
  });
});

describe('the operation guard of a key open or seal (#2618)', () => {
  const CONTEXT: SealV2Context = {
    purpose: 'account-key',
    userId: 'member-1',
    method: 'device',
    unlockId: 'device-a'
  };
  const ACCOUNT_KEY = patternBytes(32, 0x61);
  const locked = () =>
    new DOMException('The encryption session ended.', 'AbortError');

  async function hybridRecipient(): Promise<
    SealV2Recipient & { mlKemSeed: Uint8Array }
  > {
    const ecdh = await generateEncryptionKeyPair(false);
    const mlKem = await generateMlKem768KeyPair();
    return {
      ecdhPrivateKey: ecdh.privateKey,
      ecdhPublicKey: ecdh.publicKey,
      mlKemSeed: mlKem.seed,
      mlKemPublicKey: mlKem.publicKey
    };
  }

  /**
   * Spies on what an open or a seal runs after each await. `endDuring`
   * ends the operation while the named step runs; the guard then throws.
   */
  function steps(endDuring: 'ecdh' | 'decapsulate' | 'kek' | 'none') {
    const subtle = crypto.subtle;
    const original = {
      deriveBits: subtle.deriveBits.bind(subtle),
      deriveKey: subtle.deriveKey.bind(subtle),
      decapsulate: mlKem768.decapsulate.bind(mlKem768)
    };
    let ended = false;
    const spies = {
      deriveBits: vi
        .spyOn(subtle, 'deriveBits')
        .mockImplementation((algorithm, key, length) => {
          if (
            endDuring === 'ecdh' &&
            (algorithm as { name?: string }).name === 'ECDH'
          )
            ended = true;
          return original.deriveBits(algorithm, key, length);
        }),
      deriveKey: vi.spyOn(subtle, 'deriveKey').mockImplementation((...args) => {
        if (endDuring === 'kek') ended = true;
        return original.deriveKey(...args);
      }),
      decapsulate: vi
        .spyOn(mlKem768, 'decapsulate')
        .mockImplementation((ciphertext, seed) => {
          if (endDuring === 'decapsulate') ended = true;
          return original.decapsulate(ciphertext, seed);
        }),
      encapsulate: vi.spyOn(mlKem768, 'encapsulate'),
      decrypt: vi.spyOn(subtle, 'decrypt'),
      encrypt: vi.spyOn(subtle, 'encrypt'),
      unwrapKey: vi.spyOn(subtle, 'unwrapKey')
    };
    return {
      spies,
      assertActive: () => {
        if (ended) throw locked();
      },
      restore: () => {
        for (const spy of Object.values(spies)) spy.mockRestore();
      }
    };
  }

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: unknown) => e
    );

  it('decapsulates nothing once the operation ends during the ECDH agreement', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const run = steps('ecdh');
    try {
      const error = await failure(
        openSealedKeyV2(recipient, sealed, CONTEXT, {
          assertActive: run.assertActive
        })
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(run.spies.deriveBits).toHaveBeenCalledTimes(1);
      expect(run.spies.decapsulate).not.toHaveBeenCalled();
      expect(run.spies.deriveKey).not.toHaveBeenCalled();
      expect(run.spies.decrypt).not.toHaveBeenCalled();
    } finally {
      run.restore();
    }
  });

  it('asks no host to decapsulate once the operation ends during the ECDH agreement', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const hostDecapsulate = vi.fn<ExternalDecapsulationKey['decapsulate']>();
    const run = steps('ecdh');
    try {
      const error = await failure(
        openSealedKeyV2(
          {
            ...recipient,
            mlKemSeed: {
              external: 'ml-kem-768',
              publicKey: recipient.mlKemPublicKey,
              decapsulate: hostDecapsulate
            }
          },
          sealed,
          CONTEXT,
          { assertActive: run.assertActive }
        )
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(hostDecapsulate).not.toHaveBeenCalled();
      expect(run.spies.decrypt).not.toHaveBeenCalled();
    } finally {
      run.restore();
    }
  });

  it('derives no KEK once the operation ends during the decapsulation', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const run = steps('decapsulate');
    try {
      const error = await failure(
        openSealedKeyV2(recipient, sealed, CONTEXT, {
          assertActive: run.assertActive
        })
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(run.spies.decapsulate).toHaveBeenCalledTimes(1);
      expect(run.spies.deriveKey).not.toHaveBeenCalled();
      expect(run.spies.decrypt).not.toHaveBeenCalled();
    } finally {
      run.restore();
    }
  });

  it('decrypts nothing once the operation ends during the KEK derivation', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const run = steps('kek');
    try {
      const error = await failure(
        openSealedKeyV2(recipient, sealed, CONTEXT, {
          assertActive: run.assertActive
        })
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(run.spies.deriveKey).toHaveBeenCalledTimes(1);
      expect(run.spies.decrypt).not.toHaveBeenCalled();
    } finally {
      run.restore();
    }
    // A guard that holds opens as before.
    let checks = 0;
    expect(
      await openSealedKeyV2(recipient, sealed, CONTEXT, {
        assertActive: () => void checks++
      })
    ).toEqual(ACCOUNT_KEY);
    // As the open starts, then before and after each of its nine
    // primitives: both public-key imports and the seed's expansion, the
    // ECDH agreement, the decapsulation, the HKDF input import, the salt's
    // digest, the KEK derivation and the decryption.
    expect(checks).toBe(19);
  });

  it('encapsulates and encrypts nothing once a seal’s operation ends during its ECDH agreement', async () => {
    const recipient = await hybridRecipient();
    const run = steps('ecdh');
    try {
      const error = await failure(
        sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT, {
          assertActive: run.assertActive
        })
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(run.spies.encapsulate).not.toHaveBeenCalled();
      expect(run.spies.encrypt).not.toHaveBeenCalled();
    } finally {
      run.restore();
    }
  });

  it('decrypts or unwraps nothing once an unwrap’s operation ends during the KEK derivation', async () => {
    const recovery = patternBytes(32, 0x90);
    const identity = await generateSigningKeyPair();
    const pkcs8 = await exportPrivateKey(identity.privateKey);
    const gcm: WrapContext = {
      purpose: 'identity-key',
      userId: 'user-1',
      method: 'recovery-key',
      unlockId: 'recovery-1'
    };
    const kw: WrapContext = { ...gcm, purpose: 'account-key' };
    const gcmWrapped = await wrapKey(recovery, pkcs8, gcm);
    const kwWrapped = await wrapKey(recovery, ACCOUNT_KEY, kw);
    for (const [wrapped, context] of [
      [gcmWrapped, gcm],
      [kwWrapped, kw]
    ] as const) {
      const run = steps('kek');
      try {
        const error = await failure(
          unwrapKey(recovery, wrapped, context, {
            assertActive: run.assertActive
          })
        );
        expect((error as DOMException | null)?.name).toBe('AbortError');
        expect(run.spies.deriveKey).toHaveBeenCalledTimes(1);
        expect(run.spies.decrypt).not.toHaveBeenCalled();
        expect(run.spies.unwrapKey).not.toHaveBeenCalled();
      } finally {
        run.restore();
      }
    }
  });

  it('refuses a guard that is not a function', async () => {
    const recipient = await hybridRecipient();
    const sealed = await sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT);
    const notAGuard = { assertActive: 'yes' as unknown as () => void };
    await rejectsWith(
      openSealedKeyV2(recipient, sealed, CONTEXT, notAGuard),
      'invalid-argument'
    );
    await rejectsWith(
      sealKeyV2(recipient, ACCOUNT_KEY, CONTEXT, notAGuard),
      'invalid-argument'
    );
    await rejectsWith(
      unwrapKey(patternBytes(32), patternBytes(41), BLOB_CONTEXT, notAGuard),
      'invalid-argument'
    );
  });
});
