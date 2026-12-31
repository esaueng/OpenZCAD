/**
 * What Settings › Encryption last showed for an account this page holds
 * unlocked, so opening the section again draws it at once and reads it
 * again behind that, instead of rebuilding the page from "Loading".
 *
 * It is kept against the very `UnlockedAccount` this page's key cache holds,
 * so it goes with it: sign-out, a session change, a verification failure or
 * a key rotation drops that object, and nothing here is found again. It is
 * never an authority. Every opening still loads and verifies the account,
 * and what that finds replaces what was drawn.
 */
import { unlockedAccount, type UnlockedAccount } from './unlockedKeys';

export type ShownPart =
  /** The verified account state. */
  | 'account'
  /** People, for one device-list head. */
  | 'people'
  /** "Encrypt new projects" and whether the server requires it. */
  | 'new-projects'
  /** Whether "Encrypt existing projects" is open to the account. */
  | 'existing-projects'
  /** The post-quantum card's actions, or null while there was no card. */
  | 'post-quantum'
  /** The devices that were asking to join. */
  | 'requests';

const shown = new WeakMap<UnlockedAccount, Map<ShownPart, unknown>>();

/**
 * Keeps `value` for the next opening; nothing while the keys are locked.
 *
 * `account` is the one this page held when the value's read began, taken
 * before any await. An answer that lands after a lock or a key change then
 * goes with the keys it was read under, not to the ones held by now.
 */
export function keepShown(
  account: UnlockedAccount | undefined,
  part: ShownPart,
  value: unknown
): void {
  if (!account) return;
  const parts = shown.get(account) ?? new Map<ShownPart, unknown>();
  shown.set(account, parts);
  parts.set(part, value);
}

/** What `part` last showed under the keys this page holds now, if it did. */
export function lastShown<T>(userId: string, part: ShownPart): T | undefined {
  const account = unlockedAccount(userId);
  return account && (shown.get(account)?.get(part) as T | undefined);
}
