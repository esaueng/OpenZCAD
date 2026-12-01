import { describe, expect, it, vi } from 'vitest';
import { askedCommand, askedTransaction } from './userRequest';

describe('the user’s request', () => {
  // Re-check of #2546: the source test passed even when a wrapper forwarded
  // `asked: false`; these hold the forwarding itself.
  it('runs a command as asked, with its derived state and permission', () => {
    const execute = vi.fn(() => true);
    expect(askedCommand(execute, 'cmd', 'derived', 'rename')).toBe(true);
    expect(execute).toHaveBeenCalledWith('cmd', 'derived', 'rename', true);
    askedCommand(execute, 'cmd');
    expect(execute).toHaveBeenLastCalledWith('cmd', undefined, undefined, true);
  });

  it('runs a transaction as asked', () => {
    const execute = vi.fn(() => false);
    expect(askedTransaction(execute, 'Rename', ['a', 'b'])).toBe(false);
    expect(execute).toHaveBeenCalledWith(
      'Rename',
      ['a', 'b'],
      undefined,
      undefined,
      true
    );
  });
});
