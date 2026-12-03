import { describe, expect, it } from 'vitest';
import { toHex } from './bytes';
import { accountKeyCommitment } from './devices';
import { E2eeError, type E2eeErrorCode } from './errors';
import {
  exportPrivateKey,
  generateEncryptionKeyPair,
  importUnlockSecret
} from './keys';
import { generateMlDsa65KeyPair } from './ml-dsa';
import { generateMlKem768KeyPair } from './ml-kem';
import {
  checkHistoricalAccountKey,
  unwrapUnlockTargetKeyV2,
  wrapUnlockTargetKeyV2,
  type UnlockTargetKeyV2Context
} from './pq-account';
import { generateSymmetricKey } from './primitives';
import { openSealedKeyV2, sealKeyV2, type SealV2Recipient } from './seal-v2';
import { patternBytes } from './test-support';
import {
  encodeWrapContext,
  openSealedKey,
  sealKey,
  unwrapKey,
  wrapKey,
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

function throwsWith(run: () => unknown, code: E2eeErrorCode): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(E2eeError);
  expect((thrown as E2eeError).code).toBe(code);
}

const hex = (fill: number) => toHex(patternBytes(32, fill));

const PQ_CONTEXT: SealV2Context = {
  purpose: 'identity-pq-key',
  userId: 'user-1',
  method: 'recovery-key',
  unlockId: 'rk-1'
};

const V2_CONTEXT: UnlockTargetKeyV2Context = {
  purpose: 'unlock-target-key',
  version: 2,
  userId: 'user-1',
  method: 'passkey-prf',
  unlockId: 'cred-1',
  identityKeyHash: hex(0x10),
  identityMlDsaKeyHash: hex(0x30),
  floorEntryHash: hex(0x50)
};

const { version: _version, ...V1_FIELDS } = V2_CONTEXT;
const {
  identityMlDsaKeyHash: _pq,
  floorEntryHash: _floor,
  ...V1_CONTEXT
} = V1_FIELDS;

async function hybridRecipient(): Promise<SealV2Recipient> {
  const ecdh = await generateEncryptionKeyPair();
  const mlKem = await generateMlKem768KeyPair();
  return {
    ecdhPrivateKey: ecdh.privateKey,
    ecdhPublicKey: ecdh.publicKey,
    mlKemSeed: mlKem.seed,
    mlKemPublicKey: mlKem.publicKey
  };
}

describe('identity-pq-key (Seal 2 only)', () => {
  it('seals the identity ML-DSA seed with Seal 2 to the recovery-key and passkey targets', async () => {
    const recipient = await hybridRecipient();
    const { seed } = await generateMlDsa65KeyPair();
    for (const method of ['recovery-key', 'passkey-prf'] as const) {
      const context: SealV2Context = { ...PQ_CONTEXT, method };
      const sealed = await sealKeyV2(recipient, seed, context);
      expect(sealed[0]).toBe(2);
      expect(await openSealedKeyV2(recipient, sealed, context)).toEqual(seed);
      // Bound to its purpose and every field: another target, user or
      // purpose with the same secret size does not open it.
      for (const other of [
        { ...context, unlockId: 'rk-2' },
        { ...context, userId: 'user-2' },
        {
          purpose: 'account-key',
          userId: 'user-1',
          method,
          unlockId: 'rk-1'
        } as SealV2Context
      ]) {
        await rejectsWith(
          openSealedKeyV2(recipient, sealed, other),
          'authentication-failed'
        );
      }
    }
  });

  it('is never sealed to a device or with another seed size', async () => {
    const recipient = await hybridRecipient();
    for (const method of ['device', 'device-approval']) {
      await rejectsWith(
        sealKeyV2(recipient, patternBytes(32), {
          ...PQ_CONTEXT,
          method
        } as unknown as SealV2Context),
        'invalid-argument'
      );
    }
    for (const length of [31, 33, 64]) {
      await rejectsWith(
        sealKeyV2(recipient, patternBytes(length), PQ_CONTEXT),
        'invalid-argument'
      );
    }
  });

  it('Seal 1 refuses it, on sealing and on opening', async () => {
    const ecdh = await generateEncryptionKeyPair();
    const asSeal1 = PQ_CONTEXT as unknown as SealContext;
    await rejectsWith(
      sealKey(ecdh.publicKey, patternBytes(32), asSeal1),
      'invalid-argument'
    );
    const genuine = await sealKey(ecdh.publicKey, patternBytes(32), {
      purpose: 'account-key',
      userId: 'user-1',
      method: 'recovery-key',
      unlockId: 'rk-1'
    });
    await rejectsWith(
      openSealedKey(ecdh, genuine, asSeal1),
      'invalid-argument'
    );
  });

  it('is never a symmetric wrap', async () => {
    const asWrap = PQ_CONTEXT as WrapContext;
    await rejectsWith(
      wrapKey(patternBytes(32, 1), patternBytes(32), asWrap),
      'invalid-argument'
    );
    await rejectsWith(
      unwrapKey(patternBytes(32, 1), new Uint8Array(41).fill(2), asWrap),
      'invalid-argument'
    );
  });
});

describe('unlock-target-key version 2', () => {
  it('wraps both private halves and binds the floor and the identity ML-DSA key', async () => {
    const secret = generateSymmetricKey();
    const ecdh = await generateEncryptionKeyPair();
    const pkcs8 = await exportPrivateKey(ecdh.privateKey);
    const { seed } = await generateMlKem768KeyPair();
    const wrapped = await wrapUnlockTargetKeyV2(
      secret,
      { ecdhPrivateKey: pkcs8, mlKemSeed: seed },
      V2_CONTEXT
    );
    // Wrap 1: u8 1 | IV | seed ‖ PKCS #8 + tag.
    expect(wrapped[0]).toBe(1);
    expect(wrapped.byteLength).toBe(1 + 12 + 64 + pkcs8.byteLength + 16);
    const opened = await unwrapUnlockTargetKeyV2(secret, wrapped, V2_CONTEXT);
    expect(opened.mlKemSeed).toEqual(seed);
    expect(opened.ecdhPrivateKey).toEqual(pkcs8);
    // A non-extractable unlock secret works too.
    const imported = await importUnlockSecret(secret);
    expect(
      (await unwrapUnlockTargetKeyV2(imported, wrapped, V2_CONTEXT)).mlKemSeed
    ).toEqual(seed);

    // Another floor, another identity ML-DSA key, another identity, the
    // version 1 context or a wrong secret: authentication-failed.
    for (const context of [
      { ...V2_CONTEXT, floorEntryHash: hex(0x51) },
      { ...V2_CONTEXT, identityMlDsaKeyHash: hex(0x31) },
      { ...V2_CONTEXT, identityKeyHash: hex(0x11) },
      { ...V2_CONTEXT, unlockId: 'cred-2' }
    ]) {
      await rejectsWith(
        unwrapUnlockTargetKeyV2(secret, wrapped, context),
        'authentication-failed'
      );
    }
    await rejectsWith(
      unwrapKey(secret, wrapped, V1_CONTEXT),
      'authentication-failed'
    );
    await rejectsWith(
      unwrapUnlockTargetKeyV2(generateSymmetricKey(), wrapped, V2_CONTEXT),
      'authentication-failed'
    );
    const altered = wrapped.slice();
    altered[20]! ^= 1;
    await rejectsWith(
      unwrapUnlockTargetKeyV2(secret, altered, V2_CONTEXT),
      'authentication-failed'
    );
  });

  it('a version 1 wrap does not open as version 2', async () => {
    const secret = generateSymmetricKey();
    const v1 = await wrapKey(secret, patternBytes(138, 3), V1_CONTEXT);
    await rejectsWith(
      unwrapUnlockTargetKeyV2(secret, v1, V2_CONTEXT),
      'authentication-failed'
    );
    // And version 1 is unchanged: it still opens under its own context.
    expect(await unwrapKey(secret, v1, V1_CONTEXT as WrapContext)).toEqual(
      patternBytes(138, 3)
    );
  });

  it('checks the context and the halves', async () => {
    const secret = generateSymmetricKey();
    const keys = {
      ecdhPrivateKey: patternBytes(138),
      mlKemSeed: patternBytes(64)
    };
    const bad = (patch: Record<string, unknown>) => ({
      ...V2_CONTEXT,
      ...patch
    });
    for (const context of [
      bad({ version: 1 }),
      bad({ version: 3 }),
      bad({ floorEntryHash: hex(0x50).toUpperCase() }),
      bad({ identityMlDsaKeyHash: hex(0x30).slice(2) }),
      bad({ identityKeyHash: 'not hex' }),
      bad({ floorEntryHash: undefined }),
      bad({ method: 'device' })
    ]) {
      await rejectsWith(
        wrapUnlockTargetKeyV2(secret, keys, context),
        'invalid-argument'
      );
    }
    // A version 1 context is not accepted by the version 2 helpers.
    await rejectsWith(
      wrapUnlockTargetKeyV2(
        secret,
        keys,
        V1_CONTEXT as unknown as UnlockTargetKeyV2Context
      ),
      'invalid-argument'
    );
    await rejectsWith(
      wrapUnlockTargetKeyV2(
        secret,
        { ...keys, mlKemSeed: patternBytes(63) },
        V2_CONTEXT
      ),
      'invalid-argument'
    );
    await rejectsWith(
      wrapUnlockTargetKeyV2(
        secret,
        { ...keys, ecdhPrivateKey: new Uint8Array() },
        V2_CONTEXT
      ),
      'invalid-argument'
    );
    // A raw version 2 wrap must carry more than the seed.
    await rejectsWith(
      wrapKey(secret, patternBytes(64), V2_CONTEXT),
      'invalid-argument'
    );
    // `version` belongs to unlock-target-key only.
    throwsWith(
      () =>
        encodeWrapContext({
          purpose: 'account-key',
          userId: 'u',
          method: 'device',
          unlockId: 'd',
          version: 2
        } as unknown as WrapContext),
      'invalid-argument'
    );
  });

  it('checks the context it wraps with, so a non-enumerable version cannot turn it into version 1', async () => {
    const secret = generateSymmetricKey();
    // A genuine version 1 wrap: 138 bytes of PKCS #8.
    const v1 = await wrapKey(secret, patternBytes(138, 3), V1_CONTEXT);
    // Version 2 to a property read, version 1 to a copy.
    const hidden = { ...V1_CONTEXT } as Record<string, unknown>;
    for (const [name, value] of Object.entries({
      version: 2,
      identityMlDsaKeyHash: hex(0x30),
      floorEntryHash: hex(0x50)
    })) {
      Object.defineProperty(hidden, name, { value, enumerable: false });
    }
    const context = hidden as unknown as UnlockTargetKeyV2Context;
    expect(context.version).toBe(2);
    await rejectsWith(
      unwrapUnlockTargetKeyV2(secret, v1, context),
      'invalid-argument'
    );
    await rejectsWith(
      wrapUnlockTargetKeyV2(
        secret,
        { ecdhPrivateKey: patternBytes(138), mlKemSeed: patternBytes(64) },
        context
      ),
      'invalid-argument'
    );
  });

  it('copies the caller halves before the first await', async () => {
    const secret = generateSymmetricKey();
    const pkcs8 = patternBytes(138, 7);
    const seed = patternBytes(64, 9);
    const context: Record<string, unknown> = { ...V2_CONTEXT };
    const pending = wrapUnlockTargetKeyV2(
      secret,
      { ecdhPrivateKey: pkcs8, mlKemSeed: seed },
      context as UnlockTargetKeyV2Context
    );
    pkcs8.fill(0);
    seed.fill(0);
    context.floorEntryHash = hex(0x99);
    const wrapped = await pending;
    const opened = await unwrapUnlockTargetKeyV2(secret, wrapped, V2_CONTEXT);
    expect(opened.ecdhPrivateKey).toEqual(patternBytes(138, 7));
    expect(opened.mlKemSeed).toEqual(patternBytes(64, 9));
  });
});

describe('historical unlock key check', () => {
  it('accepts K1 against the last pre-floor commitment, not the current head', async () => {
    const k1 = generateSymmetricKey();
    const k2 = generateSymmetricKey();
    const lastPreFloor = await accountKeyCommitment(k1);
    const currentHead = await accountKeyCommitment(k2);
    await expect(
      checkHistoricalAccountKey(k1, lastPreFloor)
    ).resolves.toBeUndefined();
    // K1 is not the current key, and nothing else is K1.
    await rejectsWith(
      checkHistoricalAccountKey(k1, currentHead),
      'authentication-failed'
    );
    await rejectsWith(
      checkHistoricalAccountKey(k2, lastPreFloor),
      'authentication-failed'
    );
    await rejectsWith(
      checkHistoricalAccountKey(k1, lastPreFloor.subarray(1)),
      'invalid-argument'
    );
    await rejectsWith(
      checkHistoricalAccountKey(k1.subarray(1), lastPreFloor),
      'invalid-argument'
    );
  });

  it('reads both inputs before the first await', async () => {
    const k1 = generateSymmetricKey();
    const key = new Uint8Array(k1);
    const commitment = await accountKeyCommitment(k1);
    const pending = checkHistoricalAccountKey(key, commitment);
    key.fill(0);
    commitment.fill(0);
    await expect(pending).resolves.toBeUndefined();
  });
});
