import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';
import type * as AppSettingsModule from '../lib/appSettings';
import {
  defaultAppSettings,
  loadLocalAppSettingsRecord,
  saveLocalAppSettings,
  type LocalAppSettingsRecord
} from '../lib/appSettings';
import type {
  CloudSettingsAutosaveOptions,
  CloudSettingsAutosaveStatus
} from '../lib/cloudSettingsAutosave';
import { accountSettingsMerged } from '../lib/accountSettingsEvents';
import {
  useAppSettingsSync,
  type AppSettingsSyncInput
} from './useAppSettingsSync';

/**
 * The autosave controller stands in for the real one: the hook's contract with
 * it is which method it calls and what it does with the options it passed, and
 * a stub pins both without the timers and request queue of the real class.
 */
interface ControllerStub {
  options: CloudSettingsAutosaveOptions;
  connectSession: ReturnType<typeof vi.fn>;
  takeAccountSettings: ReturnType<typeof vi.fn>;
  endSession: ReturnType<typeof vi.fn>;
  schedule: ReturnType<typeof vi.fn>;
  noteEdit: ReturnType<typeof vi.fn>;
  rebaseUnsent: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  syncedRevision: number | null;
  hasPendingChanges: boolean;
  pending: boolean;
}

const { controllers } = vi.hoisted(() => ({
  controllers: [] as ControllerStub[]
}));

vi.mock('../lib/appSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    saveLocalAppSettings: vi.fn(() => true),
    loadLocalAppSettingsRecord: vi.fn((): LocalAppSettingsRecord | null => null)
  };
});

vi.mock('../lib/cloudSettingsAutosave', () => {
  class CloudSettingsAutosaveStub {
    readonly options: CloudSettingsAutosaveOptions;
    readonly connectSession = vi.fn();
    readonly takeAccountSettings = vi.fn(() => true);
    readonly endSession = vi.fn();
    readonly schedule = vi.fn();
    readonly noteEdit = vi.fn();
    readonly rebaseUnsent = vi.fn();
    readonly dispose = vi.fn();

    constructor(options: CloudSettingsAutosaveOptions) {
      this.options = options;
      controllers.push(this);
    }

    get syncedRevision(): number | null {
      return this.options.initialSyncedRevision;
    }

    /** Whether a save is queued, as the test sets it. */
    pending = false;

    get hasPendingChanges(): boolean {
      return this.pending;
    }
  }
  return { CloudSettingsAutosave: CloudSettingsAutosaveStub };
});

const loadRecord = vi.mocked(loadLocalAppSettingsRecord);
const saveSettings = vi.mocked(saveLocalAppSettings);

function settings(overrides: Partial<AppSettings> = {}): AppSettings {
  return { ...defaultAppSettings(), ...overrides };
}

function accountResponse(revision: number): AppSettingsResponse {
  return {
    settings: defaultAppSettings(),
    revision,
    synced: true,
    credential: { stored: false, storageAvailable: true },
    effectiveAssistant: {
      configured: false,
      source: 'deployment',
      provider: 'openrouter',
      model: 'openai/gpt-5.6-sol',
      reasoningEffort: 'high'
    }
  };
}

const api: AppSettingsSyncInput['api'] = {
  getSettings: vi.fn(() => Promise.resolve(accountResponse(1))),
  updateSettings: vi.fn(() => Promise.resolve(accountResponse(2)))
};

interface HarnessOptions {
  cloudEnabled?: boolean;
  accountSession?: boolean;
}

function render(options: HarnessOptions = {}) {
  const setSettingsMessage = vi.fn();
  const onAccountSettings = vi.fn();
  const hook = renderHook(() =>
    useAppSettingsSync({
      api,
      isCloudEnabled: () => options.cloudEnabled ?? false,
      hasAccountSession: () => options.accountSession ?? false,
      onAccountSettings,
      setSettingsMessage
    })
  );
  return { ...hook, setSettingsMessage, onAccountSettings };
}

function latestController(): ControllerStub {
  const controller = controllers.at(-1);
  if (!controller) {
    throw new Error('No autosave controller was constructed.');
  }
  return controller;
}

beforeEach(() => {
  controllers.length = 0;
  loadRecord.mockReturnValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
  delete document.documentElement.dataset.density;
  delete document.documentElement.dataset.reducedMotion;
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themeSwitching;
});

describe('boot state', () => {
  it('adopts the stored record and its synced revision', () => {
    const stored = settings({
      appearance: {
        theme: 'light',
        density: 'comfortable',
        reducedMotion: true,
        libraryCardSize: 'small'
      }
    });
    const record: LocalAppSettingsRecord = {
      settings: stored,
      syncedRevision: 7
    };
    loadRecord.mockReturnValue(record);

    const { result } = render();

    expect(result.current.appSettings).toBe(stored);
    expect(result.current.appSettingsRef.current).toBe(stored);
    expect(result.current.syncedRevisionRef.current).toBe(7);
  });

  it('falls back to the defaults with no stored record', () => {
    const { result } = render();

    expect(result.current.appSettings).toEqual(defaultAppSettings());
    expect(result.current.syncedRevisionRef.current).toBeNull();
  });
});

describe('device persistence and chrome', () => {
  it('writes the device copy and paints density, motion and theme', () => {
    const stored = settings({
      appearance: {
        theme: 'light',
        density: 'comfortable',
        reducedMotion: true,
        libraryCardSize: 'small'
      }
    });
    loadRecord.mockReturnValue({ settings: stored, syncedRevision: 7 });
    const themeColor = document.createElement('meta');
    themeColor.name = 'theme-color';
    themeColor.media = '(prefers-color-scheme: dark)';
    themeColor.content = '#18191c';
    document.head.append(themeColor);

    render();

    expect(saveSettings).toHaveBeenCalledWith(stored, 7, expect.anything());
    // The browser's bars and the iPhone's status bar take the choice too.
    expect(themeColor.content).toBe('#f3f2ef');
    themeColor.remove();
    expect(document.documentElement.dataset.density).toBe('comfortable');
    expect(document.documentElement.dataset.reducedMotion).toBe('true');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('leaves System to the stylesheet instead of resolving it in script', () => {
    // The setting itself reaches the root; tokens.css resolves it against
    // the OS while it paints (theme/systemTheme.test.ts). A script resolver
    // painted a dark workspace under a light OS until its listener fired.
    const matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      loadRecord.mockReturnValue({
        settings: defaultAppSettings(),
        syncedRevision: 7
      });

      render();

      expect(defaultAppSettings().appearance.theme).toBe('system');
      expect(document.documentElement.dataset.theme).toBe('system');
      // A light OS (matches: true) still leaves 'system' on the root: the
      // query is watched only to hold transitions (see 'theme switch'),
      // never read to choose a palette.
      expect(matchMedia).toHaveBeenCalledTimes(1);
      expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: light)');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('theme switch', () => {
  it('repaints in one frame: transitions are off only while the palette changes', () => {
    // Every control eases its colours (motion.css), so a switch used to snap
    // the surfaces while hundreds of buttons ramped after them. The flag
    // turns transitions off for the switch's frame and then clears.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    try {
      loadRecord.mockReturnValue({
        settings: settings({
          appearance: {
            theme: 'dark',
            density: 'compact',
            reducedMotion: false,
            libraryCardSize: 'small'
          }
        }),
        syncedRevision: 7
      });
      const { result } = render();
      const root = document.documentElement;

      // The first paint is not a switch.
      expect(root.dataset.theme).toBe('dark');
      expect(root.dataset.themeSwitching).toBeUndefined();
      expect(frames).toHaveLength(0);

      act(() =>
        result.current.handleAppSettingsChange(
          settings({
            appearance: {
              theme: 'light',
              density: 'compact',
              reducedMotion: false,
              libraryCardSize: 'small'
            }
          })
        )
      );
      expect(root.dataset.theme).toBe('light');
      expect(root.dataset.themeSwitching).toBe('true');

      // Cleared two frames later, once the new palette has painted.
      frames.shift()?.(0);
      expect(root.dataset.themeSwitching).toBe('true');
      frames.shift()?.(16);
      expect(root.dataset.themeSwitching).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('holds transitions when the OS flips under System, too', () => {
    // Under System the setting never changes when the OS does; the media
    // query repaints the palette, so the guard has to hear the OS itself.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const listeners = new Set<() => void>();
    const query = {
      matches: false,
      addEventListener: vi.fn((_: string, listener: () => void) =>
        listeners.add(listener)
      ),
      removeEventListener: vi.fn((_: string, listener: () => void) =>
        listeners.delete(listener)
      )
    };
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      loadRecord.mockReturnValue({
        settings: defaultAppSettings(),
        syncedRevision: 7
      });
      const { unmount } = render();
      const root = document.documentElement;

      expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: light)');
      expect(root.dataset.themeSwitching).toBeUndefined();

      act(() => listeners.forEach((listener) => listener()));
      expect(root.dataset.themeSwitching).toBe('true');
      // The stylesheet still resolves the palette; the root keeps 'system'.
      expect(root.dataset.theme).toBe('system');

      frames.shift()?.(0);
      frames.shift()?.(16);
      expect(root.dataset.themeSwitching).toBeUndefined();

      unmount();
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps an explicit switch held when a finished OS-flip hold is cleaned up', () => {
    // System, then the OS flips (a hold that completes), then Light. The
    // System listener's cleanup runs after Light's layout effect installed
    // its own hold; it must not remove that hold's flag.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const listeners = new Set<() => void>();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: (_: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) =>
          listeners.delete(listener)
      }))
    );
    try {
      loadRecord.mockReturnValue({
        settings: defaultAppSettings(),
        syncedRevision: 7
      });
      const { result } = render();
      const root = document.documentElement;

      act(() => listeners.forEach((listener) => listener()));
      frames.shift()?.(0);
      frames.shift()?.(16);
      expect(root.dataset.themeSwitching).toBeUndefined();

      act(() =>
        result.current.handleAppSettingsChange(
          settings({
            appearance: {
              theme: 'light',
              density: 'compact',
              reducedMotion: false,
              libraryCardSize: 'small'
            }
          })
        )
      );
      expect(root.dataset.theme).toBe('light');
      expect(listeners.size).toBe(0);
      // The OS hold's cleanup has run; Light's hold is still in place.
      expect(root.dataset.themeSwitching).toBe('true');

      frames.shift()?.(32);
      frames.shift()?.(48);
      expect(root.dataset.themeSwitching).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not watch the OS for an explicit theme', () => {
    const matchMedia = vi.fn();
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      loadRecord.mockReturnValue({
        settings: settings({
          appearance: {
            theme: 'dark',
            density: 'compact',
            reducedMotion: false,
            libraryCardSize: 'small'
          }
        }),
        syncedRevision: 7
      });
      render();

      expect(matchMedia).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('settings changes', () => {
  it('marks the device copy dirty when cloud is off', () => {
    loadRecord.mockReturnValue({
      settings: defaultAppSettings(),
      syncedRevision: 7
    });
    const { result, setSettingsMessage } = render({ cloudEnabled: false });
    saveSettings.mockClear();
    setSettingsMessage.mockClear();

    const next = settings({
      general: {
        reopenLastProject: false,
        defaultUnits: 'inch',
        confirmDestructiveActions: true
      }
    });
    act(() => result.current.handleAppSettingsChange(next));

    expect(result.current.syncedRevisionRef.current).toBeNull();
    expect(saveSettings).toHaveBeenCalledWith(next, null, expect.anything());
    expect(latestController().schedule).not.toHaveBeenCalled();
    expect(latestController().noteEdit).toHaveBeenCalledWith(next);
    expect(setSettingsMessage).toHaveBeenCalledWith('Saved on this device.');
  });

  it('schedules a cloud save when cloud is on with an account', () => {
    const { result, setSettingsMessage } = render({
      cloudEnabled: true,
      accountSession: true
    });
    setSettingsMessage.mockClear();

    const next = settings({
      viewport: { ...defaultAppSettings().viewport, showGrid: false }
    });
    act(() => result.current.handleAppSettingsChange(next));

    expect(latestController().schedule).toHaveBeenCalledWith(next);
    expect(setSettingsMessage).toHaveBeenCalledWith(
      'Saved on this device · saving to cloud profile…'
    );
  });

  it('keeps what the account just changed under an edit from the page still showing the old settings', () => {
    const { result } = render({ cloudEnabled: true, accountSession: true });
    const shown = result.current;
    expect(shown.appSettings.collaboration.enabled).toBe(true);
    const remote = settings({
      collaboration: { enabled: false },
      viewport: { ...defaultAppSettings().viewport, showGrid: false }
    });
    // Both before the page renders again.
    act(() => {
      latestController().options.onSettings?.(remote);
      shown.handleShownSettingsChange({
        ...shown.appSettings,
        appearance: { ...shown.appSettings.appearance, theme: 'dark' }
      });
    });

    const expected = {
      ...remote,
      appearance: { ...remote.appearance, theme: 'dark' }
    };
    expect(latestController().schedule).toHaveBeenCalledWith(expected);
    expect(result.current.appSettings).toEqual(expected);
  });

  it('passes an edit from the page showing the newest settings on as it is', () => {
    const { result } = render({ cloudEnabled: true });
    const next = settings({ collaboration: { enabled: false } });
    act(() => result.current.handleShownSettingsChange(next));
    expect(latestController().schedule.mock.calls).toEqual([[next]]);
    expect(latestController().schedule.mock.calls[0]![0]).toBe(next);
  });
});

describe('panel widths', () => {
  it('ignores a commit at the width already saved', () => {
    const { result, setSettingsMessage } = render();
    const saved = result.current.appSettings.layout.sidebarWidth;
    saveSettings.mockClear();
    setSettingsMessage.mockClear();

    act(() => result.current.commitPanelWidth('sidebar', saved));

    expect(saveSettings).not.toHaveBeenCalled();
    expect(setSettingsMessage).not.toHaveBeenCalled();
  });

  it('keeps a new width and leaves the other panel alone', () => {
    const { result } = render();
    const before = result.current.appSettings.layout;

    act(() =>
      result.current.commitPanelWidth('sidebar', before.sidebarWidth + 40)
    );

    expect(result.current.appSettings.layout).toEqual({
      sidebarWidth: before.sidebarWidth + 40,
      assistantWidth: before.assistantWidth
    });
  });
});

describe('cloud session lifecycle', () => {
  it('connects and ends in step with the account', () => {
    const { result } = render();
    const controller = latestController();
    const account = accountResponse(3);

    act(() => result.current.syncCloudSettingsSession('u1', account));
    expect(controller.connectSession).toHaveBeenCalledTimes(1);
    expect(controller.connectSession).toHaveBeenCalledWith('u1', account);

    const fresher = accountResponse(4);
    act(() => result.current.syncCloudSettingsSession('u1', fresher));
    expect(controller.connectSession).toHaveBeenCalledTimes(1);

    act(() => result.current.syncCloudSettingsSession('u2', fresher));
    expect(controller.endSession).toHaveBeenCalledTimes(1);
    expect(controller.connectSession).toHaveBeenCalledTimes(2);
    expect(controller.connectSession).toHaveBeenLastCalledWith('u2', fresher);
  });

  it('ends the session when either the user or the account goes away', () => {
    const { result } = render();
    const controller = latestController();
    const account = accountResponse(3);

    act(() => result.current.syncCloudSettingsSession('u1', account));
    act(() => result.current.syncCloudSettingsSession(null, account));
    expect(controller.endSession).toHaveBeenCalledTimes(1);

    act(() => result.current.syncCloudSettingsSession('u1', account));
    act(() => result.current.syncCloudSettingsSession('u2', null));
    expect(controller.endSession).toHaveBeenCalledTimes(2);
  });

  it('shares the newest sharing click with the other tabs', () => {
    render();
    const clicks = latestController().options.sharingClicks!;
    const click = {
      id: 0.5,
      on: false,
      settled: false,
      sent: [],
      asOf: 0
    };
    clicks.save('u1', click);
    render();
    expect(latestController().options.sharingClicks!.load('u1')).toEqual(click);
    window.localStorage.clear();
  });

  it('hands an account read to the autosave with what the page shows', () => {
    const { result } = render();
    const controller = latestController();
    const account = accountResponse(3);

    expect(
      result.current.takeAccountSettings('u1', account, { refresh: true })
    ).toBe(true);
    expect(controller.takeAccountSettings).toHaveBeenCalledWith('u1', account, {
      refresh: true,
      settings: result.current.appSettings
    });

    // Another device's changes, merged under this one's: the page shows
    // them, and keeps the new base beside the device copy.
    const merged = settings({ collaboration: { enabled: false } });
    const base = { userId: 'u1', revision: 3, settings: merged };
    act(() => {
      controller.options.onLocalSettings?.(merged, 3, base);
      controller.options.onSettings?.(merged);
    });
    expect(result.current.appSettings).toBe(merged);
    expect(result.current.syncedRevisionRef.current).toBe(3);
    expect(saveSettings).toHaveBeenLastCalledWith(merged, 3, base);
  });

  it('never connects a session to settings read for another account', () => {
    const { result } = render();
    act(() =>
      result.current.syncCloudSettingsSession('u2', {
        ...accountResponse(3),
        userId: 'u1'
      })
    );
    expect(latestController().connectSession).not.toHaveBeenCalled();
  });

  it('ends only while a session is connected', () => {
    const { result } = render();
    const controller = latestController();

    act(() => result.current.endCloudSettingsAutosave());
    expect(controller.endSession).not.toHaveBeenCalled();

    act(() =>
      result.current.syncCloudSettingsSession('u1', accountResponse(3))
    );
    act(() => result.current.endCloudSettingsAutosave());
    expect(controller.endSession).toHaveBeenCalledTimes(1);

    act(() => result.current.endCloudSettingsAutosave());
    expect(controller.endSession).toHaveBeenCalledTimes(1);
  });
});

describe('a save merged onto the account’s sealed settings', () => {
  function merged(sent: AppSettings, saved: AppSettings) {
    const shown = vi.fn();
    act(() => accountSettingsMerged('u1', sent, saved, shown));
    return shown;
  }

  it('shows the account’s copy and ends the merge base', () => {
    const { result } = render();
    const controller = latestController();
    act(() =>
      result.current.syncCloudSettingsSession('u1', accountResponse(3))
    );
    const sent = result.current.appSettings;
    const saved = structuredClone(sent);
    saved.assistant.credentialSource = 'personal';

    const shown = merged(sent, saved);

    expect(result.current.appSettings.assistant.credentialSource).toBe(
      'personal'
    );
    // Nothing to add: no save, and later edits are edits of the shown copy.
    expect(controller.schedule).not.toHaveBeenCalled();
    expect(controller.rebaseUnsent).toHaveBeenCalledTimes(1);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('rebases every unsent save onto the merge before ending the base', () => {
    const { result } = render();
    const controller = latestController();
    act(() =>
      result.current.syncCloudSettingsSession('u1', accountResponse(3))
    );
    const sent = result.current.appSettings;
    const saved = structuredClone(sent);
    saved.assistant.customInstructions = 'account instructions';
    saved.appearance.theme = 'light';
    const order: string[] = [];
    controller.rebaseUnsent.mockImplementation(() => order.push('rebase'));
    const shown = vi.fn(() => order.push('shown'));

    act(() => accountSettingsMerged('u1', sent, saved, shown));

    // A snapshot queued before the merge, with a theme edit of its own,
    // keeps the edit and takes the account's instructions.
    const rebase = controller.rebaseUnsent.mock.calls[0]![0] as (
      settings: AppSettings
    ) => AppSettings;
    const queued = structuredClone(sent);
    queued.appearance.theme = 'dark';
    const rebased = rebase(queued);
    expect(rebased.appearance.theme).toBe('dark');
    expect(rebased.assistant.customInstructions).toBe('account instructions');
    expect(order).toEqual(['rebase', 'shown']);
  });

  it('queues the merged page in place of a save queued before the merge', () => {
    const { result } = render();
    const controller = latestController();
    act(() =>
      result.current.syncCloudSettingsSession('u1', accountResponse(3))
    );
    const sent = result.current.appSettings;
    // An edit made while the save was on its way.
    const edited = structuredClone(sent);
    edited.general.defaultUnits = 'cm';
    act(() => result.current.handleAppSettingsChange(edited));
    controller.schedule.mockClear();
    controller.pending = true;
    const saved = structuredClone(sent);
    saved.assistant.credentialSource = 'personal';

    const shown = merged(sent, saved);

    const next = result.current.appSettings;
    expect(next.general.defaultUnits).toBe('cm');
    expect(next.assistant.credentialSource).toBe('personal');
    expect(controller.schedule).toHaveBeenCalledWith(next);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('leaves the merge base for another account’s save', () => {
    const { result } = render();
    act(() =>
      result.current.syncCloudSettingsSession('u2', accountResponse(3))
    );
    const sent = result.current.appSettings;
    const saved = structuredClone(sent);
    saved.assistant.credentialSource = 'personal';

    const shown = merged(sent, saved);

    expect(result.current.appSettings.assistant.credentialSource).toBe(
      'deployment'
    );
    expect(shown).not.toHaveBeenCalled();
  });
});

describe('controller status messages', () => {
  function reportStatus(
    controller: ControllerStub,
    status: CloudSettingsAutosaveStatus
  ): void {
    const onStatus = controller.options.onStatus;
    if (!onStatus) {
      throw new Error('The hook did not pass an onStatus handler.');
    }
    act(() => onStatus(status));
  }

  it('reports a paused sync while offline', () => {
    const { setSettingsMessage } = render();

    reportStatus(latestController(), { state: 'offline' });

    expect(setSettingsMessage).toHaveBeenCalledWith(
      'Saved on this device · cloud sync paused until you are online.'
    );
  });

  it('exposes the last save’s outcome until the session ends', () => {
    const { result } = render();
    const controller = latestController();
    expect(result.current.preferencesSave).toBeNull();

    act(() =>
      result.current.syncCloudSettingsSession('u1', accountResponse(1))
    );
    reportStatus(controller, { state: 'pending' });
    expect(result.current.preferencesSave).toBe('pending');
    reportStatus(controller, { state: 'error', error: new Error('boom') });
    expect(result.current.preferencesSave).toBe('error');
    reportStatus(controller, { state: 'saved', revision: 2 });
    expect(result.current.preferencesSave).toBe('saved');

    // A failure left by one account says nothing about the next.
    reportStatus(controller, { state: 'error', error: new Error('boom') });
    act(() =>
      result.current.syncCloudSettingsSession('u2', accountResponse(1))
    );
    expect(result.current.preferencesSave).toBeNull();
    reportStatus(controller, { state: 'error', error: new Error('boom') });
    act(() => result.current.syncCloudSettingsSession(null, null));
    expect(result.current.preferencesSave).toBeNull();
  });

  it('reports the failure text from an autosave error', () => {
    const { setSettingsMessage } = render();

    reportStatus(latestController(), {
      state: 'error',
      error: new Error('boom')
    });

    expect(setSettingsMessage).toHaveBeenCalledWith(
      expect.stringContaining('boom')
    );
  });
});
