import type { DatabaseSync } from 'node:sqlite';
import {
  ACCOUNT_SETTINGS_RECORD,
  accountRecordContentHash,
  fromBase64Url,
  readSealedRecordHeader,
  publicKeyHash,
  signAccountRecordWrite,
  toBase64Url,
  type AccountRecordWriteTarget
} from '@openzcad/crypto';
import { signHybridAccountRecordWrite } from '@openzcad/crypto/post-quantum';
import type { E2eeSignedStatementRecord } from '@openzcad/shared';
import { decodeStoredEntry } from '../../apps/web/worker/e2eePqAccountKeys';
import { makeAccount, type Account } from './e2ee-documents';

/**
 * A device that signs account record writes (#2667 question 4): its P-256
 * pair, and its ML-DSA-65 seed once the account has switched.
 */
export interface RecordSigner {
  readonly signing: { readonly privateKey: CryptoKey };
  readonly signingRaw: Uint8Array;
  readonly mlDsa?: { readonly seed: Uint8Array };
}

/** What one write binds. */
export interface RecordWrite {
  readonly userId: string;
  readonly record: AccountRecordWriteTarget;
  readonly content: Uint8Array;
  readonly mac?: Uint8Array;
  readonly expectedRevision: number;
  readonly reset?: boolean;
  /** The account key the record is under (`headCommitment` by default). */
  readonly accountKeyCommitment: Uint8Array;
}

/** The account key commitment of the account's newest stored entry. */
export function headCommitment(db: DatabaseSync, userId: string): Uint8Array {
  const row = db
    .prepare(
      `SELECT entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation =
         (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(userId, userId) as { entry: string };
  return decodeStoredEntry(fromBase64Url(row.entry)).accountKeyCommitment;
}

/** Whether the account's newest stored entry is a version 4 (post-floor) one. */
export function pastFloor(db: DatabaseSync, userId: string): boolean {
  const row = db
    .prepare(
      `SELECT entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation =
         (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(userId, userId) as { entry: string } | undefined;
  if (!row) return false;
  return Object.hasOwn(
    decodeStoredEntry(fromBase64Url(row.entry)),
    'identityMlDsaKeyHash'
  );
}

/**
 * Signs `write` as `signer`: hybrid when `hybrid` is true (an account past
 * its post-quantum floor), version 1 otherwise.
 */
export async function signRecordWrite(
  signer: RecordSigner,
  write: RecordWrite,
  hybrid = false
): Promise<E2eeSignedStatementRecord> {
  const value = {
    userId: write.userId,
    record: write.record,
    expectedRevision: write.expectedRevision,
    reset: write.reset === true,
    contentHash: await accountRecordContentHash(write.content, write.mac),
    signerKeyHash: await publicKeyHash(signer.signingRaw),
    accountKeyCommitment: write.accountKeyCommitment
  };
  const signed = hybrid
    ? await signHybridAccountRecordWrite(
        {
          ecdsaPrivateKey: signer.signing.privateKey,
          mlDsaSeed: signer.mlDsa!.seed.slice()
        },
        value
      )
    : await signAccountRecordWrite(signer.signing.privateKey, value);
  return {
    statement: toBase64Url(signed.statement),
    signature: toBase64Url(signed.signature)
  };
}

/**
 * A preference PUT body signed as `signer`, hybrid when the account in
 * `db` is past its floor.
 */
export async function signedPreference<
  T extends { record: string; recordMac: string }
>(
  db: DatabaseSync,
  userId: string,
  signer: RecordSigner,
  body: T
): Promise<T & { recordSignature: E2eeSignedStatementRecord }> {
  return {
    ...body,
    recordSignature: await signRecordWrite(
      signer,
      {
        userId,
        record: 'project-preferences',
        content: fromBase64Url(body.record),
        mac: fromBase64Url(body.recordMac),
        expectedRevision: 0,
        accountKeyCommitment: headCommitment(db, userId)
      },
      pastFloor(db, userId)
    )
  };
}

/**
 * A settings PATCH body carrying `sealedSettings`, signed as `signer` for
 * its `expectedRevision`, hybrid when the account is past its floor.
 */
export async function signedSettings<
  T extends { sealedSettings: string; expectedRevision: number }
>(
  db: DatabaseSync,
  userId: string,
  signer: RecordSigner,
  body: T,
  options: { reset?: boolean } = {}
): Promise<T & { recordSignature: E2eeSignedStatementRecord }> {
  return {
    ...body,
    recordSignature: await signRecordWrite(
      signer,
      {
        userId,
        record: 'settings',
        content: fromBase64Url(body.sealedSettings),
        expectedRevision: body.expectedRevision,
        reset: options.reset,
        // The key the record's header commits to.
        accountKeyCommitment: readSealedRecordHeader(
          ACCOUNT_SETTINGS_RECORD,
          fromBase64Url(body.sealedSettings)
        ).commitment
      },
      pastFloor(db, userId)
    )
  };
}

/**
 * Seeds a classical identity for `userId` (an existing users row) with one
 * certified device, and returns that device as a signer.
 */
export async function seedRecordSigner(
  db: DatabaseSync,
  userId: string,
  deviceId = 'dev_signer'
): Promise<RecordSigner & { account: Account }> {
  const account = await makeAccount(userId, [deviceId]);
  account.seed(db);
  const listed = account.list.head.devices.find(
    (device) => device.deviceId === deviceId
  )!;
  return {
    account,
    signing: account.signingPairs.get(deviceId)!,
    signingRaw: listed.signingKey
  };
}
