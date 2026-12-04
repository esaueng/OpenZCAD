import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateEncryptionKeyPair } from '@openzcad/crypto';

afterEach(() => vi.resetModules());

describe('account read lifetimes', () => {
  it('closing a settings view cancels only its reads and passkey prompts', async () => {
    const keys = await import('./unlockedKeys');
    const first = {},
      second = {};
    const background = keys.captureAccountKeyRead('account');
    const view = keys.captureAccountKeyRead('account', first);
    const other = keys.captureAccountKeyRead('account', second);
    const prompt = keys.keyOperationGuard('account', first);
    keys.invalidateAccountKeyReads('account', first);
    expect(view()).toBe(false);
    expect(prompt).toThrow(/session ended/);
    expect(background()).toBe(true);
    expect(other()).toBe(true);
    expect(keys.captureAccountKeyRead('account', first)()).toBe(true);
    expect(view()).toBe(false);
    keys.lockAccount('account');
    expect(background()).toBe(false);
    expect(other()).toBe(false);
  });

  it('account and cross-tab teardown cancel every scope and zero cached secrets', async () => {
    const keys = await import('./unlockedKeys');
    const session = await import('./keySession');
    const secret = new Uint8Array(32).fill(7);
    keys.rememberUnlockedAccount('account', {
      generation: 1,
      commitment: 'test',
      accountKey: secret,
      encryptionPrivateKey: (await generateEncryptionKeyPair(false)).privateKey
    });
    const checks = [undefined, {}, {}].map((scope) =>
      keys.captureAccountKeyRead('account', scope)
    );
    const other = keys.captureAccountKeyRead('other', {});
    keys.lockAccountsExcept('account');
    expect(other()).toBe(false);
    expect(checks.every((check) => check())).toBe(true);
    session.beginKeySessionTeardown();
    expect(checks.every((check) => !check())).toBe(true);
    expect(secret).toEqual(new Uint8Array(32));
  });
});

describe('a rotation of the cached account key (#2618)', () => {
  it('tells the listener of every unlock, with a copy of a replaced key', async () => {
    const keys = await import('./unlockedKeys');
    const { privateKey } = await generateEncryptionKeyPair(false);
    const seen: { next: string; key: Uint8Array | null }[] = [];
    const remove = keys.onAccountKeyRemembered((userId, next, previous) => {
      expect(userId).toBe('account');
      seen.push({ next: next.commitment, key: previous?.accountKey ?? null });
    });
    const account = (fill: number, commitment: string) => ({
      generation: 1,
      commitment,
      accountKey: new Uint8Array(32).fill(fill),
      encryptionPrivateKey: privateKey
    });
    keys.rememberUnlockedAccount('account', account(1, 'k1'));
    // The same key unlocked again: told, but nothing was replaced.
    keys.rememberUnlockedAccount('account', account(1, 'k1'));
    expect(seen).toEqual([
      { next: 'k1', key: null },
      { next: 'k1', key: null }
    ]);
    // K₂ replaces K₁ (a removal, a recovery-key replacement, the switch).
    keys.rememberUnlockedAccount('account', account(2, 'k2'));
    // The listener's own copy, intact while the cache's buffer is zeroed.
    expect(seen[2]).toEqual({ next: 'k2', key: new Uint8Array(32).fill(1) });
    // After a lock nothing is replaced in this page, though the key moved:
    // the listener still hears of it (`accountRecordRotation.ts` compares
    // the key with the one it last carried the records to).
    keys.lockAccount('account');
    keys.rememberUnlockedAccount('account', account(3, 'k3'));
    expect(seen[3]).toEqual({ next: 'k3', key: null });
    remove();
    keys.rememberUnlockedAccount('account', account(4, 'k4'));
    expect(seen).toHaveLength(4);
  });

  it('runs the pre-rotation hook, bounded and never throwing', async () => {
    vi.useFakeTimers();
    try {
      const keys = await import('./unlockedKeys');
      // None installed: nothing to wait for.
      await keys.beforeAccountKeyRotation('account');
      const calls: string[] = [];
      const remove = keys.onBeforeAccountKeyRotation(async (userId) => {
        calls.push(userId);
        throw new Error('offline');
      });
      await keys.beforeAccountKeyRotation('account');
      remove();
      // A hook that never settles holds a rotation up only so long.
      keys.onBeforeAccountKeyRotation(() => new Promise(() => undefined));
      const waiting = keys.beforeAccountKeyRotation('account');
      await vi.advanceTimersByTimeAsync(keys.BEFORE_ROTATION_MS);
      await waiting;
      expect(calls).toEqual(['account']);
    } finally {
      vi.useRealTimers();
    }
  });
});
