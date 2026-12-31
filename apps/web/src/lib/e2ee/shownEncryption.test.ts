import { afterEach, describe, expect, it } from 'vitest';
import { keepShown, lastShown, type ShownPart } from './shownEncryption';
import {
  clearCachedAccountKeys,
  lockAccount,
  rememberUnlockedAccount,
  unlockedAccount
} from './unlockedKeys';

const USER = 'user_shown';
const unlock = (commitment = '00', userId = USER) =>
  rememberUnlockedAccount(userId, {
    generation: 1,
    commitment,
    accountKey: new Uint8Array(32).fill(3),
    encryptionPrivateKey: {} as CryptoKey
  });

/** An answer read under the keys held now. */
const keep = (part: ShownPart, value: unknown) =>
  keepShown(unlockedAccount(USER), part, value);

afterEach(() => {
  lockAccount(USER);
  lockAccount('user_other');
});

describe('what Settings › Encryption last showed', () => {
  it('is kept while the account stays unlocked, for that account only', () => {
    unlock();
    unlock('01', 'user_other');
    keep('requests', 0);
    expect(lastShown(USER, 'requests')).toBe(0);
    expect(lastShown(USER, 'people')).toBeUndefined();
    expect(lastShown('user_other', 'requests')).toBeUndefined();
  });

  it('keeps nothing for a locked account', () => {
    keep('requests', 0);
    unlock();
    expect(lastShown(USER, 'requests')).toBeUndefined();
  });

  it.each([
    ['a sign-out or lock', () => lockAccount(USER)],
    ['a verification failure', () => clearCachedAccountKeys(USER)]
  ])('is gone after %s, even once unlocked again', (_, end) => {
    unlock();
    keep('account', { kind: 'ready' });
    end();
    expect(lastShown(USER, 'account')).toBeUndefined();
    unlock();
    expect(lastShown(USER, 'account')).toBeUndefined();
  });

  it('is gone once the account key is replaced', () => {
    unlock('00');
    keep('account', { kind: 'ready' });
    unlock('01');
    expect(lastShown(USER, 'account')).toBeUndefined();
  });

  it.each([
    ['the keys were locked and unlocked again', '00'],
    ['the account key was replaced', '01']
  ])('drops an answer that lands after %s', (_, commitment) => {
    unlock('00');
    const began = unlockedAccount(USER);
    if (commitment === '00') lockAccount(USER);
    unlock(commitment);
    keepShown(began, 'account', { kind: 'ready' });
    expect(lastShown(USER, 'account')).toBeUndefined();
  });
});
