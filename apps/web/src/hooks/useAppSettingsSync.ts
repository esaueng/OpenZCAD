import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';
import {
  assumedSettingsBase,
  defaultAppSettings,
  loadLocalAppSettingsRecord,
  saveLocalAppSettings
} from '../lib/appSettings';
import type { AccountSettingsRead } from '../lib/api';
import {
  CloudSettingsAutosave,
  type CloudSettingsAutosaveOptions,
  type CloudSettingsAutosaveStatus,
  type TakeAccountSettingsOptions
} from '../lib/cloudSettingsAutosave';
import { errorMessage } from '../lib/errors';
import { subscribeAccountSettingsMerged } from '../lib/accountSettingsEvents';
import { mergeSettingsOntoAccount, sameSettings } from '../lib/settingsMerge';
import { savedPanelWidths } from '../lib/panelWidths';
import { applyThemeColor } from '../lib/themeColor';
import {
  SAVED_ON_DEVICE,
  SAVED_TO_PROFILE,
  SAVING_TO_PROFILE
} from '../lib/settingsSaveStatus';
import { loadSharingClick, saveSharingClick } from '../lib/sharingClicks';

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
  /** What this device's edits are edits of, persisted beside them. */
  const settingsBaseRef = useRef(
    bootSettingsRef.current?.base ?? assumedSettingsBase()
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
    saveLocalAppSettings(
      appSettings,
      syncedRevisionRef.current,
      settingsBaseRef.current
    );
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
    // paint, so an explicit choice never flashes the default first; the very
    // first paint, before React runs, is theme/themeBoot.js's. The 3D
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
    applyThemeColor(theme);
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
      initialBase: settingsBaseRef.current,
      sharingClicks: { load: loadSharingClick, save: saveSharingClick },
      api,
      onAccountSettings(response) {
        callbacksRef.current.onAccountSettings(response);
      },
      onLocalSettings(settings, syncedRevision, base) {
        syncedRevisionRef.current = syncedRevision;
        settingsBaseRef.current = base;
        saveLocalAppSettings(settings, syncedRevision, base);
      },
      onSettings(settings) {
        appSettingsRef.current = settings;
        setAppSettings(settings);
      },
      onStatus(status) {
        setPreferencesSave(status.state);
        const { setSettingsMessage } = callbacksRef.current;
        switch (status.state) {
          case 'pending':
            setSettingsMessage(SAVING_TO_PROFILE);
            break;
          case 'offline':
            setSettingsMessage(
              'Saved on this device · cloud sync paused until you are online.'
            );
            break;
          case 'saved':
            setSettingsMessage(SAVED_TO_PROFILE);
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
   * Takes settings just read for `userId` under this device's edits, onto
   * the page and into its next save. Returns whether something is left to
   * save. Every account read the page acts on comes through here.
   */
  const takeAccountSettings = useCallback(
    (
      userId: string,
      account: AccountSettingsRead,
      options: Omit<TakeAccountSettingsOptions, 'settings'> = {}
    ): boolean =>
      cloudSettingsAutosaveRef.current?.takeAccountSettings(userId, account, {
        ...options,
        settings: appSettingsRef.current
      }) ?? false,
    []
  );

  /**
   * Keeps the autosave's session in step with the account: connects when a
   * signed-in user with settings appears, and ends when either goes away.
   */
  const syncCloudSettingsSession = useCallback(
    (userId: string | null, accountSettings: AccountSettingsRead | null) => {
      const controller = cloudSettingsAutosaveRef.current;
      if (!controller) {
        return;
      }
      if (
        !userId ||
        !accountSettings ||
        // Read after another tab switched accounts.
        (accountSettings.userId ?? userId) !== userId
      ) {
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
      }
    },
    [endCloudSettingsAutosave]
  );

  function handleAppSettingsChange(next: AppSettings) {
    appSettingsRef.current = next;
    setAppSettings(next);
    const controller = cloudSettingsAutosaveRef.current;
    const { isCloudEnabled, hasAccountSession, setSettingsMessage } =
      callbacksRef.current;
    if (isCloudEnabled() && controller) {
      controller.schedule(next);
    } else {
      controller?.noteEdit(next);
      syncedRevisionRef.current = null;
      saveLocalAppSettings(next, null, settingsBaseRef.current);
    }
    if (isCloudEnabled() && hasAccountSession()) {
      setSettingsMessage(SAVING_TO_PROFILE);
    } else {
      setSettingsMessage(SAVED_ON_DEVICE);
    }
  }

  /**
   * An edit made on a page that shows `appSettings`, and so built from them.
   * Settings taken from the account since, and not painted yet, stay: only
   * what the edit changed is an edit, or the old value of the Project
   * sharing switch would pass for a click on it.
   */
  function handleShownSettingsChange(next: AppSettings) {
    const current = appSettingsRef.current;
    handleAppSettingsChange(
      current === appSettings
        ? next
        : mergeSettingsOntoAccount(appSettings, next, current)
    );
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
    appSettings,
    setAppSettings,
    appSettingsRef,
    syncedRevisionRef,
    cloudSettingsAutosaveRef,
    preferencesSave,
    handleAppSettingsChange,
    handleShownSettingsChange,
    commitPanelWidth,
    endCloudSettingsAutosave,
    takeAccountSettings,
    syncCloudSettingsSession
  };
}
