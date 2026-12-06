import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { departureRecoveryHost } from './departureRecoveryCopy';
import {
  RECOVERY_COPY_KEY_PREFIX,
  RECOVERY_MOVE_KEY_PREFIX,
  isRecoveryCopyKey,
  readRecoveryCopies,
  recordRecoveryCopy,
  recordRecoveryProjectMove
} from './recoveryCopies';

afterEach(() => localStorage.clear());

describe('recovery copies', () => {
  it('remembers which project a recovery copy was made from', () => {
    expect(readRecoveryCopies().size).toBe(0);
    recordRecoveryCopy('proj_copy', 'proj_original');
    expect(readRecoveryCopies().get('proj_copy')).toEqual(['proj_original']);
  });

  it('reads only its own, well-formed records', () => {
    localStorage.setItem('openzcad:other', 'x');
    localStorage.setItem(`${RECOVERY_COPY_KEY_PREFIX}a`, 'b');
    localStorage.setItem(`${RECOVERY_COPY_KEY_PREFIX}e`, 'e');
    localStorage.setItem(`${RECOVERY_COPY_KEY_PREFIX}f`, '');
    expect([...readRecoveryCopies()]).toEqual([['a', ['b']]]);
    expect(isRecoveryCopyKey(`${RECOVERY_COPY_KEY_PREFIX}a`)).toBe(true);
    expect(isRecoveryCopyKey('openzcad:other')).toBe(false);
  });

  // Review of #2792: two tabs each read one shared list, added their copy
  // and wrote it back, so the later write dropped the earlier record.
  it('keeps both records when two tabs record from stale reads', () => {
    const staleA = readRecoveryCopies();
    const staleB = readRecoveryCopies();
    expect(staleA.size + staleB.size).toBe(0);
    recordRecoveryCopy('copy_a', 'original_a');
    recordRecoveryCopy('copy_b', 'original_b');
    expect(readRecoveryCopies()).toEqual(
      new Map([
        ['copy_a', ['original_a']],
        ['copy_b', ['original_b']]
      ])
    );
  });

  // Review of #2792: saving to the account gives a project a new id. Both
  // ids keep the relationship: the old one can stay listed in another
  // account, and a move cut short leaves it in place.
  it('knows a moved copy and a moved original by both ids', () => {
    recordRecoveryCopy('device_copy', 'device_original');
    recordRecoveryProjectMove('device_copy', 'account_copy');
    expect(readRecoveryCopies()).toEqual(
      new Map([
        ['device_copy', ['device_original']],
        ['account_copy', ['device_original']]
      ])
    );
    recordRecoveryProjectMove('device_original', 'account_original');
    expect(readRecoveryCopies().get('account_copy')).toEqual([
      'device_original',
      'account_original'
    ]);
  });

  it('keeps the relationship whichever order two tabs move the pair in', () => {
    recordRecoveryCopy('device_copy', 'device_original');
    // The copy's move reads nothing back that the original's could change.
    recordRecoveryProjectMove('device_original', 'account_original');
    recordRecoveryProjectMove('device_copy', 'account_copy');
    expect(readRecoveryCopies().get('account_copy')).toContain(
      'account_original'
    );
  });

  it('records no move for a project with no recovery copies', () => {
    recordRecoveryProjectMove('ordinary', 'account_ordinary');
    const keys = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index)
    );
    expect(keys.some((key) => key?.startsWith(RECOVERY_MOVE_KEY_PREFIX))).toBe(
      false
    );
    recordRecoveryCopy('copy', 'ordinary');
    recordRecoveryProjectMove('ordinary', 'account_ordinary');
    expect(localStorage.getItem(`${RECOVERY_MOVE_KEY_PREFIX}ordinary`)).toBe(
      'account_ordinary'
    );
  });

  it('stops at a looping move record', () => {
    recordRecoveryCopy('copy', 'a');
    localStorage.setItem(`${RECOVERY_MOVE_KEY_PREFIX}a`, 'b');
    localStorage.setItem(`${RECOVERY_MOVE_KEY_PREFIX}b`, 'a');
    expect(readRecoveryCopies().get('copy')).toEqual(['a', 'b']);
  });

  it('keeps working when storage refuses the write', () => {
    const store = {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      }
    } as unknown as Storage;
    expect(recordRecoveryCopy('copy', 'original', store).size).toBe(0);
  });

  // #2152: the copy a takeover keeps was listed as an ordinary duplicate.
  it('is recorded by the departure host once the copy is durable', async () => {
    const source = createProjectDocument('Taken part', toUserId('user_a'));
    const order: string[] = [];
    const record = vi.fn(() => order.push('record'));
    const host = departureRecoveryHost({
      existingNames: () => [source.name],
      ownerUserId: () => toUserId('user_a'),
      carryEncryption: () => undefined,
      save: async () => {
        order.push('save');
      },
      recordRecovery: record
    });
    const copy = await host.build(source);
    await host.save(copy, source);
    expect(record).toHaveBeenCalledWith(copy, source);
    expect(order).toEqual(['save', 'record']);

    const failing = departureRecoveryHost({
      existingNames: () => [source.name],
      ownerUserId: () => toUserId('user_a'),
      carryEncryption: () => undefined,
      save: () => Promise.reject(new Error('full')),
      recordRecovery: record
    });
    record.mockClear();
    await expect(failing.save(copy, source)).rejects.toThrow('full');
    expect(record).not.toHaveBeenCalled();
  });
});
