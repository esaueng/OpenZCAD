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
 * Whether the Start screen may offer the welcome card. The native shells and
 * an installed app are people who already chose the app; a link that opens
 * something specific goes straight to it. E2E builds keep it off so every
 * spec starting on a fresh profile is not stopped by it; the welcome spec
 * sets `window.__ozWelcome = true` before the app loads.
 */
export function shouldOfferWelcome(context: WelcomeContext): boolean {
  if (context.seen) return false;
  if (context.desktopApp || context.iosShell || context.standalone) {
    return false;
  }
  if (context.hash.length > 1) return false;
  if (context.e2eBuild && !context.e2eRequested) return false;
  return true;
}

/** The page's own answer, read once as the app boots. */
export function welcomeContextFromPage(
  win: Window & { __ozWelcome?: unknown; __TAURI_INTERNALS__?: unknown },
  e2eBuild: boolean
): WelcomeContext {
  const standalone =
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    desktopApp: '__TAURI_INTERNALS__' in win,
    iosShell: win.location.protocol === IOS_SHELL_PROTOCOL,
    standalone,
    hash: win.location.hash,
    e2eBuild,
    e2eRequested: win.__ozWelcome === true,
    seen: hasSeenWelcome(() => win.localStorage)
  };
}
