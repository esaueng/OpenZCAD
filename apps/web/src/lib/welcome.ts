import { IOS_SHELL_PROTOCOL } from './nativeShell';

/**
 * The first-visit welcome card on the Start screen and the About panel that
 * keeps its content afterwards. Whether this device has seen the card is a
 * per-device convenience in localStorage: lost storage shows it once more,
 * which costs nothing, and unreadable storage counts as seen so a locked-down
 * browser is never shown it on every load.
 */
export const WELCOME_SEEN_STORAGE_KEY = 'openzcad-welcome-seen:v1';

type StorageSource<K extends keyof Storage> = () =>
  Pick<Storage, K> | undefined;

/**
 * Reading `localStorage` itself can throw (blocked site data), so each
 * helper takes the store as a getter and reads it inside its own guard.
 */
const pageStorage = () => globalThis.localStorage;

export function hasSeenWelcome(
  storage: StorageSource<'getItem'> = pageStorage
): boolean {
  try {
    const store = storage();
    if (!store) return true;
    return store.getItem(WELCOME_SEEN_STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

export function markWelcomeSeen(
  storage: StorageSource<'setItem'> = pageStorage
): void {
  try {
    storage()?.setItem(WELCOME_SEEN_STORAGE_KEY, '1');
  } catch {
    // A full or blocked store only means the card may show once more.
  }
}

/** About › Show welcome again: the card returns on the next Start screen. */
export function resetWelcomeSeen(
  storage: StorageSource<'removeItem'> = pageStorage
): void {
  try {
    storage()?.removeItem(WELCOME_SEEN_STORAGE_KEY);
  } catch {
    // Nothing to undo when the store cannot be written.
  }
}

export interface WelcomeContext {
  /** The macOS desktop shell. */
  desktopApp: boolean;
  /** The native iPhone and iPad app (`zcad-ipad://`). */
  iosShell: boolean;
  /** A Home Screen or installed web app. */
  standalone: boolean;
  /**
   * The address's fragment. Invitation, share-link and device-approval
   * links arrive there and open their own dialogs, which the card must not
   * cover.
   */
  hash: string;
  /** An `VITE_E2E=1` build, unless the page asked for the card. */
  e2eBuild: boolean;
  e2eRequested: boolean;
  seen: boolean;
}

/**
 * Whether this page can show the welcome card at all, on its own or from
 * About › Show welcome again. The native shells and an installed app are
 * people who already chose the app. E2E builds keep it off so every spec
 * starting on a fresh profile is not stopped by it; the welcome spec sets
 * `window.__ozWelcome = true` before the app loads.
 */
export function canShowWelcome(context: WelcomeContext): boolean {
  if (context.desktopApp || context.iosShell || context.standalone) {
    return false;
  }
  return !(context.e2eBuild && !context.e2eRequested);
}

/**
 * Whether the Start screen offers the card by itself: a page that can show
 * it, on a device that has not seen it, opened without a link to follow (a
 * link that opens something specific goes straight to it).
 */
export function shouldOfferWelcome(context: WelcomeContext): boolean {
  return canShowWelcome(context) && !context.seen && context.hash.length <= 1;
}

/**
 * The address's fragment as the page loaded, read when this module is first
 * evaluated. App's first render takes invitation and share links off the
 * address bar (`captureProjectInvitationLink`, `captureProjectShareRequest`)
 * before any later hook could see them, and React may run an initializer
 * twice; a module-load read sees the link exactly as it arrived.
 */
const BOOT_HASH = (() => {
  try {
    return globalThis.location?.hash ?? '';
  } catch {
    return '';
  }
})();

/** The page's own answer, read once as the app boots. */
export function welcomeContextFromPage(
  win: Window & { __ozWelcome?: unknown; __TAURI_INTERNALS__?: unknown },
  e2eBuild: boolean,
  bootHash: string = BOOT_HASH
): WelcomeContext {
  const standalone =
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    desktopApp: '__TAURI_INTERNALS__' in win,
    iosShell: win.location.protocol === IOS_SHELL_PROTOCOL,
    standalone,
    hash: bootHash,
    e2eBuild,
    e2eRequested: win.__ozWelcome === true,
    seen: hasSeenWelcome(() => win.localStorage)
  };
}
