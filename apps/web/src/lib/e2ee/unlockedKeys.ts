/**
 * The account key and encryption private key while this page holds them,
 * per account. Kept apart from `accountKeys.ts`, and free of any crypto
 * import, so the app shell can clear it on every way a session ends
 * (sign-out, expiry, offline mode, account deletion, a different account)
 * without pulling the key code into the entry chunk.
 */
import { forgetHistoricalKey, historicalUsers } from './historicalAccess';
import {
  getKeySessionRevision,
  isCurrentKeySession,
  isKeySessionActive,
  subscribeKeySession
} from './keySession';

export interface UnlockedAccount {
  readonly generation: number;
  /** Hex of the device list's account-key commitment. */
  readonly commitment: string;
  readonly accountKey: Uint8Array;
  readonly encryptionPrivateKey: CryptoKey;
  /**
   * A credential opened it because this device cannot by itself after the
   * post-quantum switch (`unlockSwitchedDevice`): the next page load asks
   * for the credential again.
   */
  readonly byCredential?: true;
}

const unlockedAccounts = new Map<string, UnlockedAccount>();
const pendingReads = new Map<string, { scopes: WeakMap<object, object> }>();

/** Capture before any await, including when no unlocked cache entry exists. */
export function captureAccountKeyRead(
  userId: string,
  scope?: object
): () => boolean {
  const reads = pendingReads.get(userId) ?? {
    scopes: new WeakMap<object, object>()
  };
  pendingReads.set(userId, reads);
  const token = scope ? (reads.scopes.get(scope) ?? {}) : null;
  if (scope) reads.scopes.set(scope, token!);
  return () =>
    pendingReads.get(userId) === reads &&
    (!scope || reads.scopes.get(scope) === token);
}

/** A pending passkey prompt cannot outlive view or cross-tab session teardown. */
export function keyOperationGuard(userId: string, scope?: object): () => void {
  const readCurrent = captureAccountKeyRead(userId, scope);
  const revision = getKeySessionRevision();
  return () => {
    if (!readCurrent() || !isCurrentKeySession(revision)) {
      throw new DOMException(
        'The encryption session ended. Sign in again.',
        'AbortError'
      );
    }
  };
}

/** Closing the settings view cancels its loads without locking a valid cache. */
export function invalidateAccountKeyReads(
  userId: string,
  scope?: object
): void {
  if (scope) pendingReads.get(userId)?.scopes.delete(scope);
  else pendingReads.delete(userId);
}

/** A verification failure clears cached secrets without ending a live session. */
export function clearCachedAccountKeys(userId: string): void {
  unlockedAccounts.get(userId)?.accountKey.fill(0);
  unlockedAccounts.delete(userId);
}

export function unlockedAccount(userId: string): UnlockedAccount | undefined {
  return unlockedAccounts.get(userId);
}

/**
 * Told when this page's account key is replaced by another one of the same
 * account (a device or passkey removal, a recovery-key replacement, the
 * post-quantum switch), with a copy of the key it held until now, which the
 * listener owns and zeroes. The page reseals its account records under the
 * new key (`accountRecordRotation.ts`): this browser held the old key as
 * its current one a moment ago, so what it opens under it is as trusted as
 * before the rotation (#2618).
 */
export type AccountKeyReplacedListener = (
  userId: string,
  previous: { readonly accountKey: Uint8Array; readonly commitment: string },
  next: UnlockedAccount
) => void;

let accountKeyReplaced: AccountKeyReplacedListener | null = null;

/** Installs the page's listener (one per page); returns its removal. */
export function onAccountKeyReplaced(
  listener: AccountKeyReplacedListener
): () => void {
  accountKeyReplaced = listener;
  return () => {
    if (accountKeyReplaced === listener) accountKeyReplaced = null;
  };
}

export function rememberUnlockedAccount(
  userId: string,
  account: UnlockedAccount
): void {
  // The one way an account key enters this page's cache: never while a
  // sign-out or session change is under way, whatever revision the caller
  // captured (ADR-024 stage (b) review). The key is zeroed instead.
  if (!isKeySessionActive()) {
    account.accountKey.fill(0);
    throw new DOMException(
      'The encryption session ended. Sign in again.',
      'AbortError'
    );
  }
  const before = unlockedAccounts.get(userId);
  const replaced =
    accountKeyReplaced &&
    before &&
    before.commitment !== account.commitment &&
    !before.accountKey.every((byte) => byte === 0)
      ? { accountKey: before.accountKey.slice(), commitment: before.commitment }
      : null;
  clearCachedAccountKeys(userId);
  unlockedAccounts.set(userId, account);
  if (replaced) {
    try {
      accountKeyReplaced!(userId, replaced, account);
    } catch {
      replaced.accountKey.fill(0);
    }
  }
}

/**
 * Forgets this page's unlocked keys for the account, and any K₁ a
 * historical unlock holds (`historicalAccess.ts`).
 */
export function lockAccount(userId: string): void {
  invalidateAccountKeyReads(userId);
  clearCachedAccountKeys(userId);
  forgetHistoricalKey(userId);
}

/** Forgets every account's unlocked keys except `keep`'s. */
export function lockAccountsExcept(keep: string | null): void {
  for (const userId of new Set([
    ...unlockedAccounts.keys(),
    ...pendingReads.keys(),
    ...historicalUsers()
  ])) {
    if (userId !== keep) lockAccount(userId);
  }
}

subscribeKeySession((event) => {
  if (event.phase !== 'ready') lockAccountsExcept(null);
});
