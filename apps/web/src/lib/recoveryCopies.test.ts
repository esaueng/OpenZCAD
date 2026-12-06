import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { departureRecoveryHost } from './departureRecoveryCopy';
import {
  RECOVERY_COPIES_LIMIT,
  RECOVERY_COPIES_STORAGE_KEY,
  readRecoveryCopies,
  recordRecoveryCopy
} from './recoveryCopies';

afterEach(() => localStorage.removeItem(RECOVERY_COPIES_STORAGE_KEY));

describe('recovery copies', () => {
  it('remembers which project a recovery copy was made from', () => {
    expect(readRecoveryCopies().size).toBe(0);
    recordRecoveryCopy('proj_copy', 'proj_original');
    expect(readRecoveryCopies().get('proj_copy')).toBe('proj_original');
  });

  it('reads damaged or foreign records as none', () => {
    localStorage.setItem(RECOVERY_COPIES_STORAGE_KEY, '{not json');
    expect(readRecoveryCopies().size).toBe(0);
    localStorage.setItem(
      RECOVERY_COPIES_STORAGE_KEY,
      JSON.stringify([['a', 'b'], ['c'], [1, 'd'], ['e', 'e']])
    );
    expect([...readRecoveryCopies()]).toEqual([['a', 'b']]);
  });

  it('forgets the oldest copies past its limit', () => {
    for (let index = 0; index <= RECOVERY_COPIES_LIMIT; index += 1)
      recordRecoveryCopy(`copy_${index}`, 'original');
    const copies = readRecoveryCopies();
    expect(copies.size).toBe(RECOVERY_COPIES_LIMIT);
    expect(copies.has('copy_0')).toBe(false);
    expect(copies.has(`copy_${RECOVERY_COPIES_LIMIT}`)).toBe(true);
  });

  it('keeps working when storage refuses the write', () => {
    const store = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      }
    } as unknown as Storage;
    expect(recordRecoveryCopy('copy', 'original', store).get('copy')).toBe(
      'original'
    );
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
