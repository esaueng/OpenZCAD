import { IOS_SHELL_PROTOCOL } from './nativeShell';

/**
 * Saving a file the browser way: an anchor download from a blob URL.
 *
 * The URL outlives the click. WebKit (Safari, every iPad browser) reads the
 * blob after `click()` returns, so revoking it at once could cancel the save;
 * Chromium copes either way. A minute is far longer than any read takes, and
 * the blob is only held that long.
 */
export const DOWNLOAD_URL_LIFETIME_MS = 60_000;

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
}

export type SaveOutcome = 'shared' | 'downloaded' | 'cancelled';

/**
 * Saves an export. On a touch screen that can share files (an iPad) it
 * opens the system share sheet, which offers Save to Files, AirDrop and
 * other apps (a slicer, a mail draft); everywhere else, and whenever the
 * sheet is refused (the tap that asked for it has expired, say), it is an
 * ordinary download. Dismissing the sheet saves nothing, as cancelling a
 * save dialog would.
 */
export function saveFile(
  name: string,
  blob: Blob,
  win: Window = window
): Promise<SaveOutcome> {
  // The iPhone and iPad app owns its share sheet through WKDownloadDelegate.
  // Keep file exports on that path instead of WebKit's web share sheet.
  if (win.location?.protocol === IOS_SHELL_PROTOCOL) {
    return nativeExport(name, blob, win);
  }
  const file = shareableFile(name, blob, win);
  if (!file) {
    downloadBlob(name, blob);
    return Promise.resolve('downloaded');
  }
  return win.navigator.share({ files: [file], title: name }).then(
    () => 'shared' as const,
    (error: unknown) => {
      // A DOMException; its name is what says the person dismissed it.
      if ((error as { name?: unknown } | null)?.name === 'AbortError') {
        return 'cancelled' as const;
      }
      downloadBlob(name, blob);
      return 'downloaded' as const;
    }
  );
}

/**
 * How the iPhone and iPad app says what became of the export it is showing
 * (`WorkspaceViewController.reportExport`): `presented` when its share sheet
 * opens, then `saved` or `cancelled` when it closes; or `failed`, with no
 * sheet, when the file could not be prepared.
 */
export const NATIVE_EXPORT_EVENT = 'openzcad-native-export';
/** How long the app has to show its sheet before the page stops waiting. */
export const NATIVE_EXPORT_WAIT_MS = 10_000;
/**
 * How long the app has to say how its sheet ended once the page is touched.
 * The tap outside the sheet that dismisses it reaches the page too, before
 * the app hears of the dismissal.
 */
export const NATIVE_EXPORT_CLOSE_WAIT_MS = 3_000;

/**
 * The app's reports name no file, so one export is with it at a time: with
 * two, the first sheet's answer settled both. The next is handed over once
 * the one before it is settled.
 */
let exporting = false;
/**
 * A sheet the page stopped waiting for may still say how it ended. The app
 * opens the next sheet only after that, so until the next `presented` a
 * `saved` or `cancelled` belongs to the export before, never to the one now
 * waiting.
 */
let answerOwed = false;
const waitingExports: (() => void)[] = [];

/**
 * Hands the file to the app and waits for its share sheet, so a dismissed
 * sheet is not reported as an export. Never waits on the app alone: no sheet
 * in time settles it as the ordinary download it otherwise is. A touch on the
 * page once the sheet has been up says it is closing, not how it ended, so the
 * app's word still decides. If none comes nothing confirms a saved file, and
 * the export is not reported as one.
 */
function nativeExport(
  name: string,
  blob: Blob,
  win: Window
): Promise<SaveOutcome> {
  return new Promise((resolve, reject) => {
    let timer = 0;
    let presented = false;
    const end = () => {
      win.clearTimeout(timer);
      win.removeEventListener(NATIVE_EXPORT_EVENT, onReport);
      win.removeEventListener('pointerdown', onTouch, true);
      exporting = false;
      waitingExports.shift()?.();
    };
    const settle = (outcome: SaveOutcome) => {
      resolve(outcome);
      end();
    };
    const onTouch = () => {
      win.removeEventListener('pointerdown', onTouch, true);
      timer = win.setTimeout(() => {
        answerOwed = true;
        settle('cancelled');
      }, NATIVE_EXPORT_CLOSE_WAIT_MS);
    };
    const onReport = (event: Event) => {
      const state = (event as CustomEvent<unknown>).detail;
      if (state === 'presented') {
        presented = true;
        answerOwed = false;
        win.clearTimeout(timer);
        win.addEventListener('pointerdown', onTouch, true);
      } else if (state === 'failed') settle('cancelled');
      else if (answerOwed && !presented) return;
      else if (state === 'saved') settle('shared');
      else if (state === 'cancelled') settle('cancelled');
    };
    const start = () => {
      exporting = true;
      // Behind a sheet that never said how it ended, no sheet is no export.
      timer = win.setTimeout(
        () => settle(answerOwed ? 'cancelled' : 'downloaded'),
        NATIVE_EXPORT_WAIT_MS
      );
      win.addEventListener(NATIVE_EXPORT_EVENT, onReport);
      try {
        downloadBlob(name, blob);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        end();
      }
    };
    if (exporting) waitingExports.push(start);
    else start();
  });
}

function shareableFile(name: string, blob: Blob, win: Window): File | null {
  if (win.matchMedia?.('(pointer: coarse)').matches !== true) return null;
  const nav = win.navigator;
  if (typeof nav.share !== 'function' || typeof nav.canShare !== 'function') {
    return null;
  }
  const file = new File([blob], name, {
    type: blob.type || 'application/octet-stream'
  });
  try {
    return nav.canShare({ files: [file] }) ? file : null;
  } catch {
    return null;
  }
}
