/**
 * Signs a write of an account record the Worker stores but cannot open
 * (#2667 question 4): the sealed settings record and the "Encrypt new
 * projects" preference record. The Worker stores either only with an
 * account record write statement ("OZU") signed by a device the account's
 * newest device list certifies: this device's P-256 key before the
 * account's post-quantum floor, and its P-256 and ML-DSA-65 keys (hybrid)
 * after it.
 *
 * Only a device certified in the verified list signs. A read-only approved
 * device (decision D4) or a device the switch left pending cannot, and is
 * refused with `AccountRecordSignerUnavailable`, so its caller keeps the
 * record as it is, as for a device with locked keys.
 */
import {
  ACCOUNT_SETTINGS_RECORD,
  accountRecordContentHash,
  fromBase64Url,
  readSealedRecordHeader,
  publicKeyHash,
  signAccountRecordWrite as signClassical,
  toBase64Url,
  type AccountRecordWriteTarget,
  type SignedStatement
} from '@openzcad/crypto';
import type { E2eeSignedStatementRecord } from '@openzcad/shared';
import type { E2eeContext } from './accountKeys';

/** What a write binds: the record, its bytes and what it replaces. */
export interface AccountRecordWriteRequest {
  readonly userId: string;
  readonly record: AccountRecordWriteTarget;
  /** The sealed settings record, or the preference record. */
  readonly content: Uint8Array;
  /** The preference record's MAC. */
  readonly mac?: Uint8Array;
  /** The settings revision replaced; 0 for preferences. */
  readonly expectedRevision: number;
  /** A user-confirmed "Reset cloud settings" (settings only). */
  readonly reset?: boolean;
  /**
   * The commitment of the account key `content` is sealed or MAC'd under.
   * The Worker stores the write only while its newest device list names
   * that key, so a write signed before a rotation cannot land after it.
   */
  readonly accountKeyCommitment: Uint8Array;
}

/** This device cannot sign for the account: not certified, or no keys. */
export class AccountRecordSignerUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountRecordSignerUnavailable';
  }
}

/** Signs one write; injected by tests and by callers with their own keys. */
export type AccountRecordWriteSigner = (
  write: AccountRecordWriteRequest
) => Promise<E2eeSignedStatementRecord>;

/** This page's key context for the account, bound to the key session. */
async function pageKeyContext(userId: string): Promise<E2eeContext> {
  const [{ createE2eeApi }, { deviceKeyStore }, keySession] = await Promise.all(
    [
      import('./e2eeApi'),
      import('./keychainDeviceKeys'),
      import('./keySession')
    ]
  );
  const revision = keySession.getKeySessionRevision();
  if (!keySession.isCurrentKeySession(revision)) {
    throw new DOMException(
      'The encryption session ended. Sign in again.',
      'AbortError'
    );
  }
  return {
    userId,
    api: createE2eeApi(),
    store: deviceKeyStore(),
    isCurrent: () => keySession.isCurrentKeySession(revision)
  };
}

/**
 * Signs `write` with this device's keys, as the account's verified device
 * list requires: version 1 before its post-quantum floor, hybrid after.
 * `e2ee` is the key context to use (this page's by default).
 */
export async function signAccountRecordWrite(
  write: AccountRecordWriteRequest,
  e2ee?: E2eeContext
): Promise<E2eeSignedStatementRecord> {
  const ctx = e2ee ?? (await pageKeyContext(write.userId));
  const accountKeys = await import('./accountKeys');
  const state = await accountKeys.loadEncryption(ctx);
  if (state.kind !== 'ready') {
    throw new AccountRecordSignerUnavailable(
      'Your encryption keys could not be read on this device.'
    );
  }
  const { device, deviceStatus, list } = state.account;
  if (!device || deviceStatus !== 'certified') {
    throw new AccountRecordSignerUnavailable(
      'Only a device in your device list can save encrypted account settings.'
    );
  }
  const value = {
    userId: write.userId,
    record: write.record,
    expectedRevision: write.expectedRevision,
    reset: write.reset === true,
    contentHash: await accountRecordContentHash(write.content, write.mac),
    signerKeyHash: await publicKeyHash(device.signingPublicKey),
    accountKeyCommitment: write.accountKeyCommitment
  };
  let signed: SignedStatement;
  const floor = (list as { readonly floor?: unknown }).floor;
  if (floor) {
    // After the floor: hybrid, with this device's certified ML-DSA key.
    const pqKeys = await import('./pqDeviceKeys');
    const record = await pqKeys.loadPqDeviceKeys(ctx, device);
    if (!record) {
      throw new AccountRecordSignerUnavailable(
        'This device has no post-quantum keys, so it cannot save encrypted account settings.'
      );
    }
    const keys = await pqKeys.openPqDevicePrivateKeys(ctx, device, record);
    try {
      const { signHybridAccountRecordWrite } =
        await import('@openzcad/crypto/post-quantum');
      signed = await signHybridAccountRecordWrite(
        pqKeys.hybridDeviceSigningKey(device, keys),
        value
      );
    } finally {
      keys.wipe();
    }
  } else {
    signed = await signClassical(device.signing.privateKey, value);
  }
  return {
    statement: toBase64Url(signed.statement),
    signature: toBase64Url(signed.signature)
  };
}

/**
 * Signs a sealed settings write (`record`, base64url) replacing
 * `expectedRevision`, or answers null when this device cannot sign for the
 * account (`AccountRecordSignerUnavailable`).
 */
export async function signSealedSettingsWrite(
  userId: string,
  record: string,
  expectedRevision: number,
  reset = false
): Promise<E2eeSignedStatementRecord | null> {
  const content = fromBase64Url(record);
  try {
    return await signAccountRecordWrite({
      userId,
      record: 'settings',
      content,
      expectedRevision,
      reset,
      // The key the record is sealed under, as its header commits to.
      accountKeyCommitment: readSealedRecordHeader(
        ACCOUNT_SETTINGS_RECORD,
        content
      ).commitment
    });
  } catch (error) {
    if (error instanceof AccountRecordSignerUnavailable) return null;
    throw error;
  }
}
