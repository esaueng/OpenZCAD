import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_URL_LIFETIME_MS } from '../../lib/saveFile';
import { downloadRecoveryKey } from './flow';

describe('downloadRecoveryKey', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // WebKit reads the file after the click returns: a link withdrawn at once
  // could cancel the save of the one file that opens encrypted projects.
  it('keeps the file readable after the click that saves it', async () => {
    vi.useFakeTimers();
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => {
      saved.push(file as Blob);
      return 'blob:recovery-key';
    });
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      names.push(this.download);
    });

    downloadRecoveryKey('AAAA-BBBB');

    expect(names).toEqual(['openzcad-recovery-key.txt']);
    await expect(saved[0]!.text()).resolves.toContain('AAAA-BBBB');
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DOWNLOAD_URL_LIFETIME_MS);
    expect(revoke).toHaveBeenCalledWith('blob:recovery-key');
  });
});
