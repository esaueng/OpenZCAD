import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';
import {
  defaultAppSettings,
  loadLocalAppSettingsRecord,
  localAppSettingsBase,
  saveLocalAppSettings
} from '../lib/appSettings';
import { accountSettingsAdopted } from '../lib/api';
import {
  CloudSettingsAutosave,
  type CloudSettingsAutosaveOptions,
  type CloudSettingsAutosaveStatus
} from '../lib/cloudSettingsAutosave';
import { errorMessage } from '../lib/errors';
import { subscribeAccountSettingsMerged } from '../lib/accountSettingsEvents';
import {
  mergeSettingsOntoAccount,
  sameSettings,
  settleWithAccount
} from '../lib/settingsMerge';
import { savedPanelWidths } from '../lib/panelWidths';

export interface AppSettingsSyncInput {
  api: CloudSettingsAutosaveOptions['api'];
  /** Whether cloud features are on for this device, read at call time. */
  isCloudEnabled(): boolean;
  /** Whether a signed-in account with settings is present, read at call time. */
  hasAccountSession(): boolean;
  /** The account copy the autosave just wrote or read back. */
  onAccountSettings(response: AppSettingsResponse): void;
  setSettingsMessage(message: string): void;
}

/**
 * Application settings and how they persist: the device copy written on
 * every change, the chrome theme and density painted from them, and the
 * cloud autosave that mirrors them to the account profile while a session
 * is connected. The account session itself — who is signed in, what the
 * server said — stays with the caller; this owns only what happens to the
 * settings once it knows.
 */
/** The hold that currently owns `data-theme-switching`, if any. */
let activeThemeSwitchHold: object | null = null;

/**
 * Turns transitions off (motion.css, `data-theme-switching`) for the frame a
 * theme change paints in, and back on two frames later. Returns the early
 * release for an effect cleanup.
 *
 * Releases are ownership-aware: the attribute is shared, and a stale release
 * (an OS-flip hold whose frames already ran, cleaned up after the layout
 * effect installed a hold for an explicit switch) must not remove the newer
 * hold's flag and let that switch's palette change ramp.
 */
function holdTransitionsForThemeSwitch(root: HTMLElement): () => void {
  const hold = {};
  activeThemeSwitchHold = hold;
  root.dataset.themeSwitching = 'true';
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(release);
  });
  function release() {
    cancelAnimationFrame(frame);
    if (activeThemeSwitchHold !== hold) {
      return;
    }
    activeThemeSwitchHold = null;
    delete root.dataset.themeSwitching;
  }
  return release;
}

export function useAppSettingsSync({
  api,
  isCloudEnabled,
  hasAccountSession,
  onAccountSettings,
  setSettingsMessage
}: AppSettingsSyncInput) {
  /** What was on this device at mount, read once. */
  const bootSettingsRef = useRef(loadLocalAppSettingsRecord());
  const [appSettings, setAppSettings] = useState<AppSettings>(
    () => bootSettingsRef.current?.settings ?? defaultAppSettings()
  );
  const appSettingsRef = useRef(appSettings);
  appSettingsRef.current = appSettings;
  /**
   * The account revision `appSettings` is in step with, or null once edited
   * here without being saved. Persisted with the settings so a reload can tell
   * an unsaved local change from a stale cache of the account copy.
   */
  const syncedRevisionRef = useRef<number | null>(
    bootSettingsRef.current?.syncedRevision ?? null
  );
  const cloudSettingsAutosaveRef = useRef<CloudSettingsAutosave | null>(null);
  /**
   * The account session's last autosave outcome, or null before its first
   * save: what Settings' Profile says about the preferences, from the same
   * status the Settings head's message is written from.
   */
  const [preferencesSave, setPreferencesSave] = useState<
    CloudSettingsAutosaveStatus['state'] | null
  >(null);
  const cloudSettingsSessionUserRef = useRef<string | null>(null);
  const callbacksRef = useRef({
    isCloudEnabled,
    hasAccountSession,
    onAccountSettings,
    setSettingsMessage
  });
  callbacksRef.current = {
    isCloudEnabled,
    hasAccountSession,
    onAccountSettings,
    setSettingsMessage
  };

  useEffect(() => {
    saveLocalAppSettings(appSettings, syncedRevisionRef.current);
    globalThis.document.documentElement.dataset.density =
      appSettings.appearance.density;
    globalThis.document.documentElement.dataset.reducedMotion = appSettings
      .appearance.reducedMotion
      ? 'true'
      : 'false';
  }, [appSettings]);

  /** The theme last painted, so the first paint is not treated as a switch. */
  const appliedThemeRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    // The root carries the setting itself, and the stylesheet resolves it:
    // 'system' paints the light palette under `prefers-color-scheme: light`
    // (theme/tokens.css). A script-side resolver with a change listener used
    // to stand here, so the palette waited for the listener: a page that was
    // hidden when the OS appearance changed painted its old palette until the
    // event caught up. The browser re-evaluates the media query as it paints,
    // so every screen follows the OS on the frame it changes. Set before
    // paint, so an explicit choice never flashes the default first. The 3D
    // viewport keeps its dark stage either way — only the chrome tokens
    // switch.
    //
    // A change of theme repaints in one frame. Every control eases its
    // colours over --dur-fast (motion.css), so a switch used to snap the
    // surfaces while some three hundred buttons and fields ramped behind
    // them — the chrome visibly arrived in pieces. `themeSwitching` turns
    // transitions off for the frame the palette changes in, then clears.
    const root = globalThis.document.documentElement;
    const theme = appSettings.appearance.theme;
    const switching =
      appliedThemeRef.current !== null && appliedThemeRef.current !== theme;
    appliedThemeRef.current = theme;
    if (!switching) {
      root.dataset.theme = theme;
      return;
    }
    const release = holdTransitionsForThemeSwitch(root);
    root.dataset.theme = theme;
    return release;
  }, [appSettings.appearance.theme]);

  useEffect(() => {
    // 'System' switches without the setting changing: the OS flips and the
    // stylesheet's media query repaints the palette, so the effect above
    // never runs. The listener does not resolve the theme (the stylesheet
    // still does, on the frame the OS changes); it only holds transitions
    // for that frame. A media query's change event is reported before the
    // frame's style update, so the flag is in place when the palette moves.
    if (
      appSettings.appearance.theme !== 'system' ||
      typeof globalThis.matchMedia !== 'function'
    ) {
      return;
    }
    const root = globalThis.document.documentElement;
    const query = globalThis.matchMedia('(prefers-color-scheme: light)');
    let release: (() => void) | null = null;
    const onChange = () => {
      release?.();
      release = holdTransitionsForThemeSwitch(root);
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
      release?.();
    };
  }, [appSettings.appearance.theme]);

  useEffect(() => {
    const controller = new CloudSettingsAutosave({
      initialSettings: appSettingsRef.current,
      initialSyncedRevision: syncedRevisionRef.current,
      api,
      onAccountSettings(response) {
        callbacksRef.current.onAccountSettings(response);
      },
      onLocalSettings(settings, syncedRevision) {
        syncedRevisionRef.current = syncedRevision;
        saveLocalAppSettings(settings, syncedRevision);
      },
      onStatus(status) {
        setPreferencesSave(status.state);
        const { setSettingsMessage } = callbacksRef.current;
        switch (status.state) {
          case 'pending':
            setSettingsMessage(
              'Saved on this device · saving to cloud profile…'
            );
            break;
          case 'offline':
            setSettingsMessage(
              'Saved on this device · cloud sync paused until you are online.'
            );
            break;
          case 'saved':
            setSettingsMessage('Saved to this device and cloud profile.');
            break;
          case 'error':
            setSettingsMessage(
              errorMessage(
                status.error,
                'Cloud autosave failed · changes remain saved on this device.'
              )
            );
            break;
        }
      }
    });
    cloudSettingsAutosaveRef.current = controller;
    return () => {
      controller.dispose();
      if (cloudSettingsAutosaveRef.current === controller) {
        cloudSettingsAutosaveRef.current = null;
      }
      cloudSettingsSessionUserRef.current = null;
    };
  }, [api]);

  // A save that merged this device's edits onto the account's sealed
  // settings (read while its keys were locked): show what the account now
  // holds, so the next save carries it rather than undoing the merge.
  useEffect(
    () =>
      subscribeAccountSettingsMerged((userId, sent, saved, shown) => {
        if (cloudSettingsSessionUserRef.current !== userId) return;
        // An edit made while the save was on its way stays: only fields
        // unchanged since it was sent take the account's value.
        const next = mergeSettingsOntoAccount(
          sent,
          appSettingsRef.current,
          saved
        );
        appSettingsRef.current = next;
        setAppSettings(next);
        const controller = cloudSettingsAutosaveRef.current;
        if (!controller) return;
        // Every save not yet sent was taken from the page before the merge:
        // rebase it the same way, so it never sends the device's values for
        // fields the merge took from the account. An edit the page holds
        // beyond the merge is queued too.
        controller.rebaseUnsent((settings) =>
          mergeSettingsOntoAccount(sent, settings, saved)
        );
        if (!sameSettings(next, saved)) controller.schedule(next);
        // Nothing left to send is relative to `sent` any more: the page's
        // next edits are edits of `saved`, and the merge base ends. Kept,
        // switching a setting back to a value it was sent with read as no
        // change, and the account's value came back.
        shown();
      }),
    []
  );

  /** Ends the account session's autosave, if one was connected. */
  const endCloudSettingsAutosave = useCallback(() => {
    if (cloudSettingsSessionUserRef.current !== null) {
      cloudSettingsAutosaveRef.current?.endSession();
      cloudSettingsSessionUserRef.current = null;
    }
    setPreferencesSave(null);
  }, []);

  /**
   * Keeps the autosave's session in step with the account: connects when a
   * signed-in user with settings appears, ends when either goes away, and
   * otherwise hands it the account copy it just learned about.
   */
  const syncCloudSettingsSession = useCallback(
    (userId: string | null, accountSettings: AppSettingsResponse | null) => {
      const controller = cloudSettingsAutosaveRef.current;
      if (!controller) {
        return;
      }
      if (!userId || !accountSettings) {
        endCloudSettingsAutosave();
        return;
      }
      if (cloudSettingsSessionUserRef.current !== userId) {
        if (cloudSettingsSessionUserRef.current !== null) {
          controller.endSession();
        }
        setPreferencesSave(null);
        controller.connectSession(userId, accountSettings);
        cloudSettingsSessionUserRef.current = userId;
        return;
      }
      controller.updateAccountSettings(accountSettings);
    },
    [endCloudSettingsAutosave]
  );

  /**
   * Settles this device's settings with the ones just read for the account
   * that signed in or was restored, and saves what the account does not have
   * yet. Returns whether there was anything to save.
   */
  function settleAccountSettings(
    userId: string,
    account: AppSettingsResponse
  ): boolean {
    const controller = cloudSettingsAutosaveRef.current;
    const device = {
      settings: appSettingsRef.current,
      syncedRevision: syncedRevisionRef.current,
      base: localAppSettingsBase()
    };
    const { settings, unsaved } = account.synced
      ? settleWithAccount(device, account.settings)
      : { settings: device.settings, unsaved: true };
    if (settings !== device.settings) {
      appSettingsRef.current = settings;
      setAppSettings(settings);
      // Whether or not the autosave has connected yet: the page now shows
      // an account copy (ADR-024 amendment 2026-11-14).
      accountSettingsAdopted(userId, account);
      // The account's own copy first, even when changes made here go on top:
      // from now on they are edits of it, not of the defaults.
      if (controller) {
        controller.adoptSyncedSettings(account.settings, account);
      } else {
        syncedRevisionRef.current = account.revision;
        saveLocalAppSettings(account.settings, account.revision);
      }
    }
    if (unsaved) controller?.schedule(settings, 0);
    return unsaved;
  }

  function handleAppSettingsChange(next: AppSettings) {
    appSettingsRef.current = next;
    setAppSettings(next);
    const controller = cloudSettingsAutosaveRef.current;
    const { isCloudEnabled, hasAccountSession, setSettingsMessage } =
      callbacksRef.current;
    if (isCloudEnabled() && controller) {
      controller.schedule(next);
    } else {
      syncedRevisionRef.current = null;
      saveLocalAppSettings(next, null);
    }
    if (isCloudEnabled() && hasAccountSession()) {
      setSettingsMessage('Saved on this device · saving to cloud profile…');
    } else {
      setSettingsMessage('Saved on this device.');
    }
  }

  /**
   * Keeps a resized panel. It goes down the same road as every other
   * preference: the device copy is written immediately, and a signed-in session
   * syncs it to the account profile, so the width follows the person rather
   * than the browser they set it in.
   */
  function commitPanelWidth(panel: 'sidebar' | 'assistant', width: number) {
    const current = appSettingsRef.current;
    const saved = savedPanelWidths(current);
    if (saved[panel] === width) {
      return;
    }
    handleAppSettingsChange({
      ...current,
      layout: {
        sidebarWidth: panel === 'sidebar' ? width : saved.sidebar,
        assistantWidth: panel === 'assistant' ? width : saved.assistant
      }
    });
  }

  return {
    bootSettingsRef,
    appSettings,
    setAppSettings,
    appSettingsRef,
    syncedRevisionRef,
    cloudSettingsAutosaveRef,
    preferencesSave,
    settleAccountSettings,
    handleAppSettingsChange,
    commitPanelWidth,
    endCloudSettingsAutosave,
    syncCloudSettingsSession
  };
}
