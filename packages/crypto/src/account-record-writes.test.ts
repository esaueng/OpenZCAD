import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_RECORD_WRITE_VERSION_1,
  MAX_ACCOUNT_RECORD_WRITE_BYTES,
  accountRecordContentHash,
  decodeAccountRecordWrite,
  encodeAccountRecordWrite,
  signAccountRecordWrite,
  verifyAccountRecordWrite,
  type AccountRecordWrite
} from './account-record-writes';
import {
  signHybridAccountRecordWrite,
  verifyHybridAccountRecordWrite
} from './account-record-writes-hybrid';
import { publicKeyHash } from './codes';
import { E2eeError, type E2eeErrorCode } from './errors';
import { exportPublicKey, generateSigningKeyPair } from './keys';
import { generateMlDsa65KeyPair } from './ml-dsa';
import { patternBytes } from './test-support';

async function rejectsWith(promise: Promise<unknown>, code: E2eeErrorCode) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(E2eeError);
  expect((error as E2eeError).code).toBe(code);
}

async function device() {
  const pair = await generateSigningKeyPair();
  const raw = await exportPublicKey(pair.publicKey);
  return { pair, raw, hash: await publicKeyHash(raw) };
}

async function write(
  signerKeyHash: Uint8Array,
  overrides: Partial<AccountRecordWrite> = {}
): Promise<AccountRecordWrite> {
  return {
    userId: 'user_1',
    record: 'settings',
    expectedRevision: 7,
    reset: false,
    contentHash: await accountRecordContentHash(patternBytes(80, 3)),
    signerKeyHash,
    accountKeyCommitment: patternBytes(32, 5),
    ...overrides
  };
}

describe('account record writes', () => {
  it('round-trips canonical bytes and pins the layout', async () => {
    const { hash } = await device();
    const value = await write(hash, { reset: true });
    const bytes = encodeAccountRecordWrite(value);
    expect([...bytes.subarray(0, 4)]).toEqual([
      0x4f,
      0x5a,
      0x55,
      ACCOUNT_RECORD_WRITE_VERSION_1
    ]);
    expect(bytes.byteLength).toBeLessThanOrEqual(
      MAX_ACCOUNT_RECORD_WRITE_BYTES
    );
    expect(decodeAccountRecordWrite(bytes)).toEqual(value);
    // The account key commitment closes the statement.
    expect([...bytes.subarray(-32)]).toEqual([...value.accountKeyCommitment]);
    // A reset byte other than 0 or 1 is not canonical.
    const altered = bytes.slice();
    altered[4 + 1 + 'user_1'.length + 1 + 8] = 2;
    expect(() => decodeAccountRecordWrite(altered)).toThrow(E2eeError);
    // Trailing bytes are refused.
    expect(() => decodeAccountRecordWrite(Uint8Array.of(...bytes, 0))).toThrow(
      E2eeError
    );
  });

  it('binds a preference write to its record and MAC, with no revision or reset', async () => {
    const { hash } = await device();
    const record = patternBytes(40, 1);
    const mac = patternBytes(32, 9);
    const both = await accountRecordContentHash(record, mac);
    expect(both).not.toEqual(await accountRecordContentHash(record));
    expect(
      decodeAccountRecordWrite(
        encodeAccountRecordWrite(
          await write(hash, {
            record: 'project-preferences',
            expectedRevision: 0,
            contentHash: both
          })
        )
      ).record
    ).toBe('project-preferences');
    for (const bad of [{ expectedRevision: 3 }, { reset: true }]) {
      expect(() =>
        encodeAccountRecordWrite({
          userId: 'user_1',
          record: 'project-preferences',
          expectedRevision: 0,
          reset: false,
          contentHash: both,
          signerKeyHash: hash,
          accountKeyCommitment: patternBytes(32, 5),
          ...bad
        })
      ).toThrow(E2eeError);
    }
  });

  it('verifies a version 1 signature only under the device it names', async () => {
    const signer = await device();
    const other = await device();
    const signed = await signAccountRecordWrite(
      signer.pair.privateKey,
      await write(signer.hash)
    );
    expect(signed.signature.byteLength).toBe(65);
    expect(
      (await verifyAccountRecordWrite(signed, signer.raw)).expectedRevision
    ).toBe(7);
    // Another device's key: refused before any signature check.
    await rejectsWith(
      verifyAccountRecordWrite(signed, other.raw),
      'context-mismatch'
    );
    // A statement that names this device, signed by another.
    const forged = await signAccountRecordWrite(
      other.pair.privateKey,
      await write(signer.hash)
    );
    await rejectsWith(
      verifyAccountRecordWrite(forged, signer.raw),
      'context-mismatch'
    );
    // Altered after signing.
    const statement = signed.statement.slice();
    statement[statement.byteLength - 40]! ^= 1;
    await rejectsWith(
      verifyAccountRecordWrite({ ...signed, statement }, signer.raw),
      'context-mismatch'
    );
  });

  it('takes a hybrid signature only with both halves of the certified device', async () => {
    const signer = await device();
    const dsa = await generateMlDsa65KeyPair();
    const otherDsa = await generateMlDsa65KeyPair();
    const value = await write(signer.hash);
    const signed = await signHybridAccountRecordWrite(
      { ecdsaPrivateKey: signer.pair.privateKey, mlDsaSeed: dsa.seed },
      value
    );
    expect(
      await verifyHybridAccountRecordWrite(signed, signer.raw, dsa.publicKey)
    ).toEqual(value);
    await rejectsWith(
      verifyHybridAccountRecordWrite(signed, signer.raw, otherDsa.publicKey),
      'context-mismatch'
    );
    // A version 1 signature is not a hybrid one, and the reverse.
    const classical = await signAccountRecordWrite(
      signer.pair.privateKey,
      value
    );
    await rejectsWith(
      verifyHybridAccountRecordWrite(classical, signer.raw, dsa.publicKey),
      'unsupported-version'
    );
    await rejectsWith(
      verifyAccountRecordWrite(signed, signer.raw),
      'unsupported-version'
    );
  });
});
