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

/** Starts the download, and returns the blob URL that names it. */
export function downloadBlob(name: string, blob: Blob): string {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
  return url;
}

export type SaveOutcome = 'shared' | 'downloaded' | 'cancelled';

/**
 * Saves an export. On a touch screen that can share files (an iPad) it
 * opens the system share sheet, which offers Save to Files, AirDrop and
 * other apps (a slicer, a mail draft); everywhere else, and whenever the
 * sheet is refused (the tap that asked for it has expired, say), it is an
 * ordinary download. Dismissing the sheet saves nothing, as cancelling a
 * save dialog would. Neither does a refusal once `left` has aborted: the
 * page that asked for the file is gone.
 */
export function saveFile(
  name: string,
  blob: Blob,
  win: Window = window,
  left?: AbortSignal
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
      if (
        left?.aborted ||
        (error as { name?: unknown } | null)?.name === 'AbortError'
      ) {
        return 'cancelled' as const;
      }
      downloadBlob(name, blob);
      return 'downloaded' as const;
    }
  );
}

/**
 * How the iPhone and iPad app says what became of an export
 * (`WorkspaceViewController.reportExport`): `started` when it takes the
 * download, `presented` when its share sheet opens, then `saved` or
 * `cancelled` when it closes; or `failed`, with no sheet, when the file could
 * not be prepared. Each names its download by the
 * blob URL the page gave it, so a late one never answers for another export.
 */
export const NATIVE_EXPORT_EVENT = 'openzcad-native-export';
export interface NativeExportReport {
  state: 'started' | 'presented' | 'saved' | 'cancelled' | 'failed';
  /** Null where the system did not say which request the download was for. */
  download: string | null;
}
/**
 * How long the app has to take the download before the page stops waiting.
 * Once it has, a sheet or a failure follows, however long a large file or a
 * window in the way of the sheet takes.
 */
export const NATIVE_EXPORT_WAIT_MS = 10_000;
/**
 * How long the app has to say how its sheet ended once the page is touched.
 * The tap outside the sheet that dismisses it reaches the page too, before
 * the app hears of the dismissal.
 */
export const NATIVE_EXPORT_CLOSE_WAIT_MS = 3_000;

/**
 * The app shows one sheet at a time, so one export is with it at a time: the
 * next is handed over once the one before it is settled, and its wait
 * for the app starts then.
 */
let exporting = false;
const waitingExports: (() => void)[] = [];

/**
 * Hands the file to the app and waits for its share sheet, so a dismissed
 * sheet is not reported as an export. Never waits on the app alone: with the
 * download not taken in time, or no word after a touch on the page says the
 * sheet is closing, it stops. Only the app's `saved` is an export: nothing
 * reaches the person's files here without its sheet.
 */
function nativeExport(
  name: string,
  blob: Blob,
  win: Window
): Promise<SaveOutcome> {
  return new Promise((resolve, reject) => {
    let timer = 0;
    let download: string | null = null;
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
    const stopWaitingIn = (ms: number) => {
      win.clearTimeout(timer);
      timer = win.setTimeout(() => settle('cancelled'), ms);
    };
    const onTouch = () => {
      win.removeEventListener('pointerdown', onTouch, true);
      stopWaitingIn(NATIVE_EXPORT_CLOSE_WAIT_MS);
    };
    const onReport = (event: Event) => {
      const report = (event as CustomEvent<NativeExportReport>).detail;
      if (report.download !== null && report.download !== download) return;
      if (report.state === 'started') win.clearTimeout(timer);
      else if (report.state === 'presented') {
        win.clearTimeout(timer);
        win.addEventListener('pointerdown', onTouch, true);
      } else settle(report.state === 'saved' ? 'shared' : 'cancelled');
    };
    const start = () => {
      exporting = true;
      stopWaitingIn(NATIVE_EXPORT_WAIT_MS);
      win.addEventListener(NATIVE_EXPORT_EVENT, onReport);
      try {
        download = downloadBlob(name, blob);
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
