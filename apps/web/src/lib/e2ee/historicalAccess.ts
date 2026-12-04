/**
 * K₁ while this page holds it from an un-migrated passkey's read-only
 * historical unlock (ADR-024 stage (b), open issue 4), per account. Kept
 * apart from `pqSwitch.ts` and free of any crypto import, like
 * `unlockedKeys.ts`, so every way a session ends or the account locks
 * clears it without loading the post-quantum code.
 *
 * Never a source of keys for wrapping or signing: `pqSwitch.ts` opens
 * project keys from it by `historicalProjectKeys` and
 * `openHistoricalAccountKey` only.
 */
import { isKeySessionActive, subscribeKeySession } from './keySession';

/** What a held historical unlock names; `pqSwitch.ts` extends it. */
export interface HistoricalAccess {
  readonly userId: string;
  readonly generation: number;
  /** K₁'s `accountKeySequence`. */
  readonly keySequence: number;
  /** The un-migrated passkey's unlock target. */
  readonly targetId: string;
}

interface Held {
  readonly access: HistoricalAccess;
  readonly key: Uint8Array;
}

const held = new Map<string, Held>();

/** Keeps K₁ for the account, replacing (and zeroing) any held before. */
export function holdHistoricalKey(access: HistoricalAccess, key: Uint8Array) {
  // As for `rememberUnlockedAccount`: never while the key session is down.
  if (!isKeySessionActive()) {
    key.fill(0);
    throw new DOMException(
      'The encryption session ended. Sign in again.',
      'AbortError'
    );
  }
  forgetHistoricalKey(access.userId);
  held.set(access.userId, { access, key });
}

/** The held access and K₁ itself (not a copy), if any. */
export function heldHistoricalKey(userId: string): Held | undefined {
  return held.get(userId);
}

/** The held access for this identity generation, without the key. */
export function historicalAccess(
  userId: string,
  generation: number
): HistoricalAccess | null {
  const access = held.get(userId)?.access;
  return access && access.generation === generation ? access : null;
}

/** Zeroes and forgets the account's K₁. */
export function forgetHistoricalKey(userId: string): void {
  held.get(userId)?.key.fill(0);
  held.delete(userId);
}

/** Accounts this page holds a historical key for. */
export function historicalUsers(): string[] {
  return [...held.keys()];
}

subscribeKeySession((event) => {
  if (event.phase === 'ready') return;
  for (const userId of [...held.keys()]) forgetHistoricalKey(userId);
});

/**
 * Thrown by an unlock that ended in the read-only historical unlock
 * instead: the caller reloads the account view, which then carries
 * `historical`, rather than reporting a failure.
 */
export class HistoricalUnlock extends Error {
  constructor(readonly access: HistoricalAccess) {
    super(
      'This passkey was set up before the post-quantum upgrade. It can read what was saved before it; re-enroll it to unlock fully.'
    );
    this.name = 'HistoricalUnlock';
  }
}
