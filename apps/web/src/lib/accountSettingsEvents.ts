import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';

/**
 * Settings the account saved that differ from what this page sent: a save
 * that merged this device's edits onto a sealed record it could not open
 * when it last read (ADR-024 amendment 2026-11-14). The settings hook merges
 * them into what the page shows now, keeping any edit made since it sent.
 */
type Listener = (
  userId: string,
  sent: AppSettings,
  saved: AppSettings,
  shown: () => void
) => void;

const listeners = new Set<Listener>();

/**
 * `sent` is what the page sent; `saved` what the account now holds. A
 * listener that puts `saved` on the page, and queues whatever the page then
 * holds as its next save, calls `shown`: the page's later edits are edits of
 * `saved`, so the merge base `sent` ends. Without it, setting a field back
 * to the value it had in `sent` looked unchanged, and the next save
 * replaced it with the account's again.
 */
export function accountSettingsMerged(
  userId: string,
  sent: AppSettings,
  saved: AppSettings,
  shown: () => void = () => undefined
): void {
  for (const listener of listeners) listener(userId, sent, saved, shown);
}

export function subscribeAccountSettingsMerged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type ResetListener = (userId: string, account: AppSettingsResponse) => void;

const resetListeners = new Set<ResetListener>();

/**
 * "Reset cloud settings" replaced the account's sealed settings with what
 * this device shows (`account.settings`): the page adopts that copy and its
 * revision, so its next save follows the reset instead of conflicting.
 */
export function accountSettingsReset(
  userId: string,
  account: AppSettingsResponse
): void {
  for (const listener of resetListeners) listener(userId, account);
}

export function subscribeAccountSettingsReset(
  listener: ResetListener
): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}
