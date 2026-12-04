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
  it('hands the listener a copy of the replaced key, and only on a rotation', async () => {
    const keys = await import('./unlockedKeys');
    const { privateKey } = await generateEncryptionKeyPair(false);
    const seen: { userId: string; key: Uint8Array; next: string }[] = [];
    const remove = keys.onAccountKeyReplaced((userId, previous, next) =>
      seen.push({ userId, key: previous.accountKey, next: next.commitment })
    );
    const account = (fill: number, commitment: string) => ({
      generation: 1,
      commitment,
      accountKey: new Uint8Array(32).fill(fill),
      encryptionPrivateKey: privateKey
    });
    const k1 = account(1, 'k1');
    keys.rememberUnlockedAccount('account', k1);
    // The same key unlocked again: no rotation.
    keys.rememberUnlockedAccount('account', account(1, 'k1'));
    expect(seen).toEqual([]);
    // K₂ replaces K₁ (a removal, a recovery-key replacement, the switch).
    keys.rememberUnlockedAccount('account', account(2, 'k2'));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ userId: 'account', next: 'k2' });
    // The listener's own copy, intact while the cache's buffer is zeroed.
    expect(seen[0]!.key).toEqual(new Uint8Array(32).fill(1));
    // After a lock nothing is replaced: the next unlock is no rotation.
    keys.lockAccount('account');
    keys.rememberUnlockedAccount('account', account(3, 'k3'));
    expect(seen).toHaveLength(1);
    remove();
    keys.rememberUnlockedAccount('account', account(4, 'k4'));
    expect(seen).toHaveLength(1);
  });
});
