import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOWNLOAD_URL_LIFETIME_MS,
  NATIVE_EXPORT_EVENT,
  NATIVE_EXPORT_CLOSE_WAIT_MS,
  NATIVE_EXPORT_WAIT_MS,
  downloadBlob,
  saveFile,
  type NativeExportReport
} from './saveFile';
import { downloadText } from './model';
import { downloadBackupFile } from './projectBackupTransfer';

describe('downloadBlob', () => {
  let revoke: ReturnType<typeof vi.fn<(url: string) => void>>;
  let clicks: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    clicks = [];
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:openzcad/1');
    revoke = vi.fn<(url: string) => void>();
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicks.push(`${this.download}@${this.href}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['downloadBlob', () => downloadBlob('part.step', new Blob(['x']))],
    ['downloadText', () => downloadText('part.step', 'x')],
    [
      'downloadBackupFile',
      () => downloadBackupFile('part.step', new Blob(['x']))
    ]
  ])('%s keeps the blob URL alive until WebKit has read it', (_name, save) => {
    save();
    expect(clicks).toEqual(['part.step@blob:openzcad/1']);
    // Revoked at click time, Safari could cancel the save it just began.
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DOWNLOAD_URL_LIFETIME_MS - 1);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revoke).toHaveBeenCalledWith('blob:openzcad/1');
  });
});

describe('saveFile', () => {
  function touchWindow({
    coarse = true,
    canShare = true,
    share = vi.fn(async () => undefined)
  }: {
    coarse?: boolean;
    canShare?: boolean;
    share?: (data: ShareData) => Promise<void>;
  } = {}) {
    return {
      win: {
        matchMedia: (query: string) => ({
          matches: coarse && query === '(pointer: coarse)'
        }),
        navigator: { share, canShare: () => canShare }
      } as unknown as Window,
      share
    };
  }

  /** The iPhone and iPad app's page, and its report about the share sheet. */
  function nativeWindow() {
    const target = new EventTarget();
    const { win, share } = touchWindow();
    Object.assign(win, {
      location: { protocol: 'zcad-ipad:' },
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target)
    });
    return {
      win,
      share,
      /** Of the latest download, unless another is named. */
      report: (
        state: NativeExportReport['state'],
        download: string | null = blobUrl(made)
      ) =>
        win.dispatchEvent(
          new CustomEvent<NativeExportReport>(NATIVE_EXPORT_EVENT, {
            detail: { state, download }
          })
        )
    };
  }

  /** The blob URLs made so far in a test, and the nth of them. */
  let made = 0;
  const blobUrl = (nth: number) => `blob:openzcad/${nth}`;

  beforeEach(() => {
    vi.useFakeTimers();
    made = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() =>
      blobUrl((made += 1))
    );
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('offers a touch screen the share sheet with the file', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { win, share } = touchWindow();
    expect(await saveFile('bracket.step', new Blob(['x']), win)).toBe('shared');
    expect(share).toHaveBeenCalledOnce();
    const files = vi.mocked(share).mock.calls[0]![0].files!;
    expect(files[0]!.name).toBe('bracket.step');
    expect(click).not.toHaveBeenCalled();
  });

  it('hands a native iPad export to its download delegate', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { win, share, report } = nativeWindow();
    const saved = saveFile('part.step', new Blob(['model']), win);
    expect(click).toHaveBeenCalledOnce();
    report('presented');
    // The person may take as long as they like in the sheet.
    vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS * 10);
    report('saved');
    expect(await saved).toBe('shared');
    expect(share).not.toHaveBeenCalled();
  });

  it('reports a dismissed native sheet as cancelled', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined
    );
    const { win, report } = nativeWindow();
    const saved = saveFile('part.step', new Blob(['model']), win);
    report('presented');
    report('cancelled');
    expect(await saved).toBe('cancelled');
  });

  it('gives two native exports each their own sheet’s answer', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { win, report } = nativeWindow();
    const first = saveFile('a.step', new Blob(['a']), win);
    const second = saveFile('b.step', new Blob(['b']), win);
    // The app's reports name no file: the second waits its turn.
    expect(click).toHaveBeenCalledTimes(1);
    report('presented');
    report('saved');
    expect(await first).toBe('shared');
    expect(click).toHaveBeenCalledTimes(2);
    report('presented');
    report('cancelled');
    expect(await second).toBe('cancelled');
  });

  it('goes on to the next native export when one cannot start', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('no download');
      })
      .mockImplementation(() => undefined);
    const { win, report } = nativeWindow();
    const saves = ['a', 'b', 'c'].map((name) =>
      saveFile(`${name}.step`, new Blob([name]), win)
    );
    const outcomes = Promise.allSettled(saves);
    report('saved');
    expect(click).toHaveBeenCalledTimes(3);
    report('saved');
    expect((await outcomes).map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled'
    ]);
  });

  it('never waits on the native app for good', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined
    );
    // An app that shows no sheet: nothing is saved without one.
    const silent = nativeWindow();
    const unanswered = saveFile('a.step', new Blob(['x']), silent.win);
    vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS);
    expect(await unanswered).toBe('cancelled');
    // A sheet whose end was never reported: the page has the touches again.
    const lost = nativeWindow();
    const closed = saveFile('a.step', new Blob(['x']), lost.win);
    lost.report('presented');
    lost.win.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(NATIVE_EXPORT_CLOSE_WAIT_MS);
    // Nothing said a file was saved, so the page does not either.
    expect(await closed).toBe('cancelled');
  });

  it.each(['started', 'presented', 'saved', 'cancelled', 'failed'] as const)(
    'never gives a late %s of one native export to the next',
    async (late) => {
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        () => undefined
      );
      const { win, report } = nativeWindow();
      // The page stops waiting for two: one closed with no word, one that
      // never opened.
      const closed = saveFile('a.step', new Blob(['a']), win);
      report('presented');
      win.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(NATIVE_EXPORT_CLOSE_WAIT_MS);
      expect(await closed).toBe('cancelled');
      const unopened = saveFile('b.step', new Blob(['b']), win);
      vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS);
      expect(await unopened).toBe('cancelled');
      // Their word comes while each next export waits, before and after its
      // own sheet opens.
      const saved = saveFile('c.step', new Blob(['c']), win);
      report(late, blobUrl(1));
      report('presented');
      report(late, blobUrl(2));
      report('saved');
      expect(await saved).toBe('shared');
      const dismissed = saveFile('d.step', new Blob(['d']), win);
      report(late, blobUrl(2));
      report('presented');
      report(late, blobUrl(1));
      report('cancelled');
      expect(await dismissed).toBe('cancelled');
      // Another's sheet is not this one's: it still stops waiting in time.
      const waiting = saveFile('e.step', new Blob(['e']), win);
      report(late, blobUrl(1));
      vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS);
      expect(await waiting).toBe('cancelled');
    }
  );

  it('waits for the sheet of a native export the app has started on, however long it takes', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined
    );
    const { win, report } = nativeWindow();
    // A large file, or a sheet that waits for another window to close.
    const slow = saveFile('a.step', new Blob(['a']), win);
    report('started');
    vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS * 10);
    report('presented');
    report('saved');
    expect(await slow).toBe('shared');
    const failed = saveFile('b.step', new Blob(['b']), win);
    report('started');
    vi.advanceTimersByTime(NATIVE_EXPORT_WAIT_MS * 10);
    report('failed');
    expect(await failed).toBe('cancelled');
  });

  it('ends a native export whose file could not be prepared', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined
    );
    const { win, report } = nativeWindow();
    const failed = saveFile('a.step', new Blob(['a']), win);
    report('failed');
    expect(await failed).toBe('cancelled');
  });

  it('takes a report that names no download as its own', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined
    );
    const { win, report } = nativeWindow();
    const saved = saveFile('a.step', new Blob(['a']), win);
    report('presented', null);
    report('saved', null);
    expect(await saved).toBe('shared');
  });

  it.each([
    ['cancelled', 'cancelled'],
    ['saved', 'shared']
  ] as const)(
    'takes the app’s word (%s) over the tap that closes its sheet',
    async (word, outcome) => {
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        () => undefined
      );
      const { win, report } = nativeWindow();
      const saved = saveFile('part.step', new Blob(['model']), win);
      report('presented');
      // The tap outside the sheet lands on the page before the app reports.
      win.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(NATIVE_EXPORT_CLOSE_WAIT_MS - 1);
      report(word);
      expect(await saved).toBe(outcome);
    }
  );

  it('saves nothing when the sheet is dismissed, and downloads when it is refused', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const abort = Object.assign(new Error('dismissed'), { name: 'AbortError' });
    const dismissed = touchWindow({ share: async () => Promise.reject(abort) });
    expect(await saveFile('a.step', new Blob(['x']), dismissed.win)).toBe(
      'cancelled'
    );
    expect(click).not.toHaveBeenCalled();
    const refused = Object.assign(new Error('no gesture'), {
      name: 'NotAllowedError'
    });
    const late = touchWindow({ share: async () => Promise.reject(refused) });
    expect(await saveFile('a.step', new Blob(['x']), late.win)).toBe(
      'downloaded'
    );
    expect(click).toHaveBeenCalledOnce();
  });

  it('downloads nothing for a page left before the sheet was refused', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const left = new AbortController();
    const { win } = touchWindow({
      share: () => {
        left.abort();
        return Promise.reject(new DOMException('', 'DataError'));
      }
    });
    await expect(
      saveFile('spacer.step', new Blob(['x']), win, left.signal)
    ).resolves.toBe('cancelled');
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('downloads on a mouse, or where files cannot be shared', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const mouse = touchWindow({ coarse: false });
    expect(await saveFile('a.step', new Blob(['x']), mouse.win)).toBe(
      'downloaded'
    );
    const noFiles = touchWindow({ canShare: false });
    expect(await saveFile('a.step', new Blob(['x']), noFiles.win)).toBe(
      'downloaded'
    );
    expect(mouse.share).not.toHaveBeenCalled();
    expect(noFiles.share).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(2);
  });
});
