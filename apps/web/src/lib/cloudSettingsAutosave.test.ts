import {
  DEFAULT_APP_SETTINGS,
  deepClone,
  type AppSettings,
  type AppSettingsResponse,
  type UpdateAppSettingsRequest
} from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  SETTINGS_SEAL_DEFERRED_CODE,
  SettingsSealDeferredError,
  type AccountSettingsRead
} from './api';
import { assumedSettingsBase, type AccountSettingsBase } from './appSettings';
import {
  CloudSettingsAutosave,
  type CloudSettingsAutosaveConnectivity,
  type CloudSettingsAutosaveStatus
} from './cloudSettingsAutosave';
import { refreshSettingsAfterRouteMismatch } from './settingsRouteMismatchRun';
import type { SharingClick } from './sharingClicks';

function settings(index: number): AppSettings {
  const value = deepClone(DEFAULT_APP_SETTINGS);
  value.assistant.customInstructions = `edit-${index}`;
  return value;
}

function account(value: AppSettings, revision: number): AppSettingsResponse {
  return {
    settings: value,
    revision,
    synced: true,
    credential: { stored: false, storageAvailable: true },
    effectiveAssistant: {
      configured: false,
      source: 'deployment',
      provider: value.assistant.provider,
      model: value.assistant.model,
      reasoningEffort: value.assistant.reasoningEffort
    }
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class TestConnectivity implements CloudSettingsAutosaveConnectivity {
  online = true;
  #listeners = new Set<(online: boolean) => void>();

  isOnline(): boolean {
    return this.online;
  }

  subscribe(listener: (online: boolean) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setOnline(online: boolean): void {
    this.online = online;
    for (const listener of this.#listeners) {
      listener(online);
    }
  }
}

interface Harness {
  autosave: CloudSettingsAutosave;
  updateSettings: ReturnType<
    typeof vi.fn<
      (request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>
    >
  >;
  getSettings: ReturnType<typeof vi.fn<() => Promise<AppSettingsResponse>>>;
  connectivity: TestConnectivity;
  accountChanges: AppSettingsResponse[];
  localWrites: Array<{ settings: AppSettings; revision: number | null }>;
  statuses: CloudSettingsAutosaveStatus[];
}

function harness(
  updateImplementation: (
    request: UpdateAppSettingsRequest
  ) => Promise<AppSettingsResponse> = async (request) =>
    account(request.settings, request.expectedRevision + 1),
  getImplementation: () => Promise<AppSettingsResponse> = async () =>
    account(settings(0), 0)
): Harness {
  const initial = settings(0);
  const connectivity = new TestConnectivity();
  const updateSettings = vi.fn(updateImplementation);
  const getSettings = vi.fn(getImplementation);
  const accountChanges: AppSettingsResponse[] = [];
  const localWrites: Array<{
    settings: AppSettings;
    revision: number | null;
  }> = [];
  const statuses: CloudSettingsAutosaveStatus[] = [];
  const autosave = new CloudSettingsAutosave({
    initialSettings: initial,
    initialSyncedRevision: 0,
    api: { updateSettings, getSettings },
    connectivity,
    autosaveDelayMs: 25,
    retryDelayMs: 100,
    onAccountSettings: (response) => accountChanges.push(response),
    onLocalSettings: (value, revision) =>
      localWrites.push({ settings: value, revision }),
    onStatus: (status) => statuses.push(status)
  });
  autosave.connectSession('user_test', account(initial, 0));
  return {
    autosave,
    updateSettings,
    getSettings,
    connectivity,
    accountChanges,
    localWrites,
    statuses
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('cloud settings autosave', () => {
  it.each([
    ['online', true, 'pending'],
    ['offline', false, 'offline']
  ] as const)(
    'says an edit queued before the session is saving once it connects (%s)',
    (_name, online, state) => {
      // Re-check on #2716: an edit made signed out was written on sign-in
      // with no status, and Profile read the silence as synced.
      const test = harness();
      test.autosave.endSession();
      test.autosave.schedule(settings(1));
      test.connectivity.setOnline(online);
      test.statuses.length = 0;
      test.autosave.connectSession('user_test', account(settings(0), 0));
      expect(test.statuses.at(-1)).toEqual({ state });
    }
  );

  it('coalesces ten rapid edits into one PATCH containing the final edit', async () => {
    const test = harness();
    for (let index = 1; index <= 10; index += 1) {
      test.autosave.schedule(settings(index));
    }

    await vi.advanceTimersByTimeAsync(25);
    await test.autosave.whenIdle();

    expect(test.updateSettings).toHaveBeenCalledOnce();
    const request = test.updateSettings.mock.calls[0]?.[0];
    expect(request?.settings.assistant.customInstructions).toBe('edit-10');
    expect(request?.expectedRevision).toBe(0);
    expect(test.autosave.syncedRevision).toBe(1);
  });

  it('exposes the revision of an adopted account copy', () => {
    const test = harness();
    const remoteSettings = settings(7);

    test.autosave.adoptSyncedSettings(
      remoteSettings,
      account(remoteSettings, 12)
    );

    expect(test.autosave.syncedRevision).toBe(12);
    expect(test.localWrites.at(-1)).toEqual({
      settings: remoteSettings,
      revision: 12
    });
  });

  it('serializes an edit made during a PATCH into one subsequent PATCH', async () => {
    const first = deferred<AppSettingsResponse>();
    const update = vi
      .fn<(request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async (request) =>
        account(request.settings, request.expectedRevision + 1)
      );
    const test = harness(update);
    const firstEdit = settings(1);
    const secondEdit = settings(2);

    test.autosave.schedule(firstEdit);
    await vi.advanceTimersByTimeAsync(25);
    test.autosave.schedule(secondEdit);
    await vi.advanceTimersByTimeAsync(25);
    expect(update).toHaveBeenCalledOnce();

    first.resolve(account(firstEdit, 1));
    await test.autosave.whenIdle();

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]?.[0]).toMatchObject({
      settings: secondEdit,
      expectedRevision: 1
    });
    expect(test.autosave.syncedRevision).toBe(2);
  });

  it('rebases a save queued behind the request in flight before it is sent', async () => {
    const first = deferred<AppSettingsResponse>();
    const update = vi
      .fn<(request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async (request) =>
        account(request.settings, request.expectedRevision + 1)
      );
    const test = harness(update);
    test.autosave.schedule(settings(1));
    await vi.advanceTimersByTimeAsync(25);
    // A second edit leaves `pending` and queues behind the first request.
    const queued = settings(2);
    test.autosave.schedule(queued);
    await vi.advanceTimersByTimeAsync(25);
    expect(test.autosave.hasPendingChanges).toBe(false);

    // The first save's merge answers with the account's theme.
    test.autosave.rebaseUnsent((value) => ({
      ...value,
      appearance: { ...value.appearance, theme: 'light' }
    }));
    first.resolve(account(settings(1), 1));
    await test.autosave.whenIdle();

    const sent = update.mock.calls[1]?.[0].settings;
    expect(sent?.assistant.customInstructions).toBe('edit-2');
    expect(sent?.appearance.theme).toBe('light');
  });

  it('performs one GET and one revision-safe retry after a 409', async () => {
    const remote = account(settings(90), 7);
    const update = vi
      .fn<(request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>>()
      .mockRejectedValueOnce(new ApiError(409, 'conflict'))
      .mockImplementationOnce(async (request) =>
        account(request.settings, request.expectedRevision + 1)
      );
    const test = harness(update, async () => remote);
    const edited = settings(1);

    test.autosave.schedule(edited);
    const response = await test.autosave.flush();

    expect(test.getSettings).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0]?.[0].expectedRevision).toBe(0);
    expect(update.mock.calls[1]?.[0]).toEqual({
      settings: edited,
      expectedRevision: 7
    });
    expect(response?.revision).toBe(8);
    expect(test.accountChanges).toEqual([remote, response]);
  });

  it('pauses a failed write offline and retries on reconnect without another edit', async () => {
    const failedRequest = deferred<AppSettingsResponse>();
    const update = vi
      .fn<(request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>>()
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(async (request) =>
        account(request.settings, request.expectedRevision + 1)
      );
    const test = harness(update);
    test.autosave.schedule(settings(1));
    await vi.advanceTimersByTimeAsync(25);
    expect(update).toHaveBeenCalledOnce();

    test.connectivity.setOnline(false);
    failedRequest.reject(new Error('network unavailable'));
    await test.autosave.whenIdle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(update).toHaveBeenCalledOnce();
    expect(test.autosave.hasPendingChanges).toBe(true);

    test.connectivity.setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
    await test.autosave.whenIdle();

    expect(update).toHaveBeenCalledTimes(2);
    expect(test.autosave.syncedRevision).toBe(1);
  });

  it('flushes a debounced pending change before logout', async () => {
    const test = harness();
    test.autosave.schedule(settings(1), 60_000);

    await expect(test.autosave.flushPending()).resolves.toMatchObject({
      revision: 1
    });

    expect(test.updateSettings).toHaveBeenCalledOnce();
    expect(test.autosave.hasPendingChanges).toBe(false);
  });

  it('refuses a logout flush when the cloud write fails', async () => {
    const test = harness(async () => {
      throw new Error('network unavailable');
    });
    test.autosave.schedule(settings(1), 60_000);

    await expect(test.autosave.flushPending()).rejects.toThrow(
      'device copy remains pending'
    );

    expect(test.autosave.hasPendingChanges).toBe(true);
    expect(test.autosave.syncedRevision).toBeNull();
  });

  it('lets sign-out go on when the account kept the rest on this device (review of #2701)', async () => {
    // A locked or read-only device, or one that cannot open the account's
    // record: the readable part saved, the rest stays here. Retrying never
    // changes that, so a drain before sign-out must not wait on it.
    const test = harness(async () => {
      throw new ApiError(
        423,
        'Saved on this device · only a device in your device list can save your private settings to your account.',
        SETTINGS_SEAL_DEFERRED_CODE
      );
    });
    const edited = settings(1);
    test.autosave.schedule(edited, 60_000);

    await expect(test.autosave.flushPending()).resolves.toBeNull();

    // Still this device's pending edit, kept where sign-out leaves it.
    expect(test.updateSettings).toHaveBeenCalledOnce();
    expect(test.autosave.hasPendingChanges).toBe(true);
    expect(test.localWrites.at(-1)).toEqual({
      settings: edited,
      revision: null
    });
  });

  it('allows profile erasure after a failed locked-device save without losing the device copy', async () => {
    const test = harness(async () => {
      throw new Error('locked device');
    });
    const edited = settings(1);
    test.autosave.schedule(edited);
    await vi.advanceTimersByTimeAsync(25);
    const erase = vi.fn(async () => {
      test.autosave.endSession();
      return { signedOut: true };
    });

    await expect(test.autosave.withProfileErasure(erase)).resolves.toEqual({
      signedOut: true
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(erase).toHaveBeenCalledOnce();
    expect(test.updateSettings).toHaveBeenCalledOnce();
    expect(test.autosave.hasPendingChanges).toBe(true);
    expect(test.localWrites.at(-1)).toEqual({
      settings: edited,
      revision: null
    });
  });

  it('drains an in-flight write before erasure and ignores its stale success', async () => {
    const request = deferred<AppSettingsResponse>();
    const test = harness(() => request.promise);
    test.autosave.schedule(settings(1));
    await vi.advanceTimersByTimeAsync(25);
    const erase = vi.fn(async () => test.autosave.endSession());
    const deletion = test.autosave.withProfileErasure(erase);
    expect(erase).not.toHaveBeenCalled();
    request.resolve(account(settings(1), 1));
    await deletion;
    expect(erase).toHaveBeenCalledOnce();
    expect(test.accountChanges).toEqual([]);
    expect(test.autosave.syncedRevision).toBeNull();
  });

  it('restores the pending settings session when erasure fails', async () => {
    const test = harness();
    test.autosave.schedule(settings(1), 60_000);
    await expect(
      test.autosave.withProfileErasure(async () => {
        throw new Error('delete failed');
      })
    ).rejects.toThrow('delete failed');
    expect(test.updateSettings).not.toHaveBeenCalled();
    await test.autosave.flushPending();
    expect(test.updateSettings).toHaveBeenCalledOnce();
    expect(test.autosave.syncedRevision).toBe(1);
  });

  it('never restores the erased session over a new account session', async () => {
    const test = harness();
    await test.autosave.withProfileErasure(async () => {
      test.autosave.connectSession('other_user', account(settings(50), 50));
    });
    test.autosave.schedule(settings(51));
    await test.autosave.flushPending();
    expect(test.updateSettings).toHaveBeenLastCalledWith({
      settings: settings(51),
      expectedRevision: 50
    });
  });

  it('discards a response from an earlier session epoch for the same user', async () => {
    const oldRequest = deferred<AppSettingsResponse>();
    const update = vi.fn(() => oldRequest.promise);
    const test = harness(update);
    const edited = settings(1);

    test.autosave.schedule(edited);
    await vi.advanceTimersByTimeAsync(25);
    test.autosave.endSession();
    test.autosave.connectSession('user_test', account(settings(50), 50));
    oldRequest.resolve(account(edited, 1));
    await test.autosave.whenIdle();

    expect(test.accountChanges).toEqual([]);
    expect(test.statuses).not.toContainEqual({ state: 'saved', revision: 1 });
    expect(test.autosave.syncedRevision).toBeNull();
  });

  it('keeps a failed device copy pending without stale success or rejection', async () => {
    const test = harness(async () => {
      throw new Error('network unavailable');
    });
    test.autosave.schedule(settings(1));

    await vi.advanceTimersByTimeAsync(25);
    await expect(test.autosave.whenIdle()).resolves.toBeUndefined();

    expect(test.autosave.hasPendingChanges).toBe(true);
    expect(test.autosave.syncedRevision).toBeNull();
    expect(test.statuses.at(-1)).toMatchObject({ state: 'error' });
    expect(test.statuses.some((status) => status.state === 'saved')).toBe(
      false
    );
    expect(test.localWrites.at(-1)?.revision).toBeNull();
  });
});

describe('review round 7: the refresh after a route mismatch', () => {
  it('never overwrites a theme change whose save is in flight, and a failed save still shows its error and retries', async () => {
    const put = deferred<AppSettingsResponse>();
    const test = harness(async (request) =>
      test.updateSettings.mock.calls.length === 1
        ? put.promise
        : account(request.settings, request.expectedRevision + 1)
    );
    // The older server copy the refresh reads.
    test.getSettings.mockImplementation(async () => account(settings(0), 0));
    const themed = settings(0);
    themed.appearance.theme = 'dark';
    let device = themed;
    test.autosave.schedule(themed);
    await vi.advanceTimersByTimeAsync(25);
    expect(test.updateSettings).toHaveBeenCalledTimes(1);

    const shown: AppSettingsResponse[] = [];
    const refresh = refreshSettingsAfterRouteMismatch({
      controller: test.autosave,
      getSettings: test.getSettings,
      isCurrent: () => true,
      showAccount: (response) => shown.push(response),
      adoptSettings: (value) => {
        device = value;
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    put.reject(new Error('network unavailable'));
    await refresh;
    await test.autosave.whenIdle();

    expect(device.appearance.theme).toBe('dark');
    expect(test.localWrites.at(-1)).toMatchObject({
      settings: { appearance: { theme: 'dark' } },
      revision: null
    });
    expect(test.statuses.at(-1)).toMatchObject({ state: 'error' });
    expect(test.autosave.hasPendingChanges).toBe(true);
    expect(test.autosave.syncedRevision).toBeNull();
    expect(shown).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(test.updateSettings).toHaveBeenCalledTimes(2);
    expect(
      test.updateSettings.mock.calls[1]![0].settings.appearance.theme
    ).toBe('dark');
    expect(test.statuses.at(-1)).toMatchObject({ state: 'saved' });
    expect(device.appearance.theme).toBe('dark');
  });

  it('takes the account copy through the normal reconcile once the save has settled', async () => {
    const test = harness();
    const themed = settings(0);
    themed.appearance.theme = 'dark';
    test.autosave.schedule(themed);
    await vi.advanceTimersByTimeAsync(25);
    await test.autosave.whenIdle();
    expect(test.autosave.syncedRevision).toBe(1);

    // Another device saved since: the account copy is newer.
    const remote = deepClone(themed);
    remote.assistant.customInstructions = 'from another device';
    test.getSettings.mockImplementation(async () => account(remote, 2));
    let device = themed;
    await refreshSettingsAfterRouteMismatch({
      controller: test.autosave,
      getSettings: test.getSettings,
      isCurrent: () => true,
      showAccount: () => undefined,
      adoptSettings: (value) => {
        device = value;
      }
    });
    expect(device).toBe(remote);
    expect(test.autosave.syncedRevision).toBe(2);
  });

  it('keeps a saved edit over an older copy the refresh read before the save landed', async () => {
    const test = harness();
    const themed = settings(0);
    themed.appearance.theme = 'dark';
    test.autosave.schedule(themed);
    await vi.advanceTimersByTimeAsync(25);
    await test.autosave.whenIdle();
    expect(test.autosave.syncedRevision).toBe(1);

    let device = themed;
    await refreshSettingsAfterRouteMismatch({
      controller: test.autosave,
      // Served before the save: revision 0, the light theme.
      getSettings: async () => account(settings(0), 0),
      isCurrent: () => true,
      showAccount: () => undefined,
      adoptSettings: (value) => {
        device = value;
      }
    });
    expect(device.appearance.theme).toBe('dark');
    expect(test.autosave.syncedRevision).toBe(1);
  });
});

describe('saving only what this device changed (ADR-024 amendment 2026-12-22)', () => {
  type Change = (value: AppSettings) => void;
  const sharing =
    (enabled: boolean): Change =>
    (value) => {
      value.collaboration.enabled = enabled;
    };
  const theme =
    (name: AppSettings['appearance']['theme']): Change =>
    (value) => {
      value.appearance.theme = name;
    };
  const units: Change = (value) => {
    value.general.defaultUnits = 'inch';
  };
  function changed(value: AppSettings, ...changes: Change[]): AppSettings {
    const next = deepClone(value);
    for (const change of changes) change(next);
    return next;
  }

  /** The Worker's settings row: a save lands only at the revision it names. */
  function server(value: AppSettings, revision: number) {
    const row = { settings: value, revision };
    return {
      row,
      saves: [] as AppSettings[],
      /** Another device saves. */
      change(...changes: Change[]) {
        row.settings = changed(row.settings, ...changes);
        row.revision += 1;
      },
      read: (): AccountSettingsRead => account(row.settings, row.revision),
      save(request: UpdateAppSettingsRequest): AppSettingsResponse {
        if (request.expectedRevision !== row.revision)
          throw new ApiError(409, 'Settings changed elsewhere.');
        row.settings = request.settings;
        row.revision += 1;
        this.saves.push(request.settings);
        return account(row.settings, row.revision);
      }
    };
  }

  /** One browser's store of the newest sharing click, for all its tabs. */
  function browser() {
    const stored = new Map<string | null, string>();
    return {
      load: (userId: string | null) =>
        JSON.parse(stored.get(userId) ?? 'null') as SharingClick | null,
      save(userId: string | null, click: SharingClick | null) {
        if (click) stored.set(userId, JSON.stringify(click));
        else stored.delete(userId);
      },
      clear: () => stored.clear()
    };
  }

  function device(
    remote: ReturnType<typeof server>,
    stored: {
      settings: AppSettings;
      syncedRevision: number | null;
      base?: AccountSettingsBase;
    },
    sharingClicks = browser()
  ) {
    const connectivity = new TestConnectivity();
    const local: {
      settings: AppSettings;
      syncedRevision: number | null;
      base?: AccountSettingsBase;
    } = { ...stored };
    const page = { settings: stored.settings };
    const updateSettings = vi.fn(async (request: UpdateAppSettingsRequest) =>
      remote.save(request)
    );
    const getSettings = vi.fn(async () => remote.read());
    const autosave = new CloudSettingsAutosave({
      initialSettings: stored.settings,
      initialSyncedRevision: stored.syncedRevision,
      initialBase: stored.base,
      sharingClicks,
      api: { updateSettings, getSettings },
      connectivity,
      autosaveDelayMs: 25,
      retryDelayMs: 100,
      onLocalSettings: (settings, syncedRevision, base) =>
        Object.assign(local, { settings, syncedRevision, base }),
      onSettings: (settings) => {
        page.settings = settings;
      }
    });
    return {
      autosave,
      connectivity,
      local,
      page,
      updateSettings,
      getSettings,
      sharingClicks,
      /** Another tab, opened with what this one stored. */
      openTab: () => device(remote, { ...local }, sharingClicks),
      /** The person changes something on the page. */
      edit(...changes: Change[]) {
        page.settings = changed(page.settings, ...changes);
        autosave.schedule(page.settings);
      },
      /** The page reads the account and connects, as startup does. */
      open(userId = 'user_a') {
        const read = remote.read();
        const unsaved = autosave.takeAccountSettings(userId, read, {
          settings: page.settings
        });
        autosave.connectSession(userId, read);
        return unsaved;
      },
      async settle() {
        await vi.advanceTimersByTimeAsync(25);
        await autosave.whenIdle();
      }
    };
  }

  /** A device in step with what `remote` holds now. */
  function syncedDevice(remote: ReturnType<typeof server>) {
    const { settings: value, revision } = remote.row;
    const opened = device(remote, {
      settings: value,
      syncedRevision: revision,
      base: { userId: 'user_a', revision, settings: value }
    });
    opened.open();
    return opened;
  }

  it('keeps sharing off when an open tab saves another setting after a conflict', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    remote.change(sharing(false));

    tab.edit(theme('light'));
    await tab.settle();

    expect(remote.saves).toEqual([
      changed(settings(0), sharing(false), theme('light'))
    ]);
    // The page shows what the account now holds, and so does device storage.
    expect(tab.page.settings).toEqual(remote.row.settings);
    expect(tab.local).toMatchObject({
      settings: remote.row.settings,
      syncedRevision: 7,
      base: { userId: 'user_a', revision: 7, settings: remote.row.settings }
    });
  });

  it('lets the later save win where two devices changed the same setting', async () => {
    const remote = server(changed(settings(0), sharing(false)), 5);
    const tab = syncedDevice(remote);
    remote.change(theme('dark'));

    // Both deliberate: a theme over the other device's, and sharing on.
    tab.edit(theme('light'), sharing(true));
    await tab.settle();

    expect(remote.row.settings).toEqual(changed(settings(0), theme('light')));
  });

  it('shows a refreshed account copy, so the next edit is made over it', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    remote.change(sharing(false));

    expect(
      tab.autosave.takeAccountSettings('user_a', remote.read(), {
        refresh: true
      })
    ).toBe(false);
    expect(tab.page.settings.collaboration.enabled).toBe(false);
    expect(tab.updateSettings).not.toHaveBeenCalled();

    tab.edit(theme('light'));
    await tab.settle();
    expect(tab.getSettings).not.toHaveBeenCalled();
    expect(remote.row.settings).toEqual(
      changed(settings(0), sharing(false), theme('light'))
    );
  });

  it('ignores a refresh read before its own save landed', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    const before = remote.read();
    tab.edit(theme('light'));
    await vi.advanceTimersByTimeAsync(25);
    tab.autosave.takeAccountSettings('user_a', before, { refresh: true });
    await tab.settle();

    expect(tab.page.settings.appearance.theme).toBe('light');
    expect(remote.saves).toHaveLength(1);
    expect(tab.autosave.syncedRevision).toBe(6);
  });

  it('merges a copy left unsaved over what the account holds at startup', async () => {
    const remote = server(settings(0), 5);
    // A theme change whose save failed, then a reload.
    const reopened = device(remote, {
      settings: changed(settings(0), theme('light')),
      syncedRevision: null,
      base: { userId: 'user_a', revision: 5, settings: settings(0) }
    });
    remote.change(sharing(false), units);
    expect(reopened.open()).toBe(true);
    await reopened.settle();

    expect(remote.saves).toEqual([
      changed(settings(0), sharing(false), units, theme('light'))
    ]);
    expect(reopened.page.settings).toEqual(remote.row.settings);
  });

  it('uploads nothing the account already holds', async () => {
    const remote = server(changed(settings(0), units), 5);
    const fresh = device(remote, {
      settings: DEFAULT_APP_SETTINGS,
      syncedRevision: null
    });
    expect(fresh.open()).toBe(false);
    await fresh.settle();
    expect(remote.saves).toEqual([]);
    expect(fresh.page.settings).toEqual(remote.row.settings);
  });

  it.each(['the page stays open', 'the page reloads first'])(
    'keeps a switch set back after a save whose answer was lost (%s)',
    async (name) => {
      const remote = server(changed(settings(0), sharing(false)), 5);
      const tab = syncedDevice(remote);
      tab.updateSettings.mockImplementationOnce(async (request) => {
        remote.save(request);
        throw new TypeError('Failed to fetch');
      });
      tab.edit(sharing(true));
      await tab.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(true);

      // Off again: the value the device last knew the account to hold.
      tab.edit(sharing(false));
      if (name === 'the page reloads first') {
        tab.autosave.dispose();
        const reopened = device(remote, { ...tab.local });
        reopened.open();
        await reopened.settle();
        expect(reopened.page.settings.collaboration.enabled).toBe(false);
      } else {
        await tab.settle();
        expect(tab.page.settings.collaboration.enabled).toBe(false);
      }
      expect(remote.row.settings.collaboration.enabled).toBe(false);
    }
  );

  it.each(['the page stays open', 'the page reloads first'])(
    'never turns sharing on again after a save whose answer was lost (%s)',
    async (name) => {
      const remote = server(changed(settings(0), sharing(false)), 5);
      const tab = syncedDevice(remote);
      tab.updateSettings.mockImplementationOnce(async (request) => {
        remote.save(request);
        throw new TypeError('Failed to fetch');
      });
      tab.edit(sharing(true));
      await tab.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(true);

      remote.change(sharing(false));
      let page = tab;
      if (name === 'the page reloads first') {
        tab.autosave.dispose();
        page = tab.openTab();
        page.open();
      }
      await vi.advanceTimersByTimeAsync(100);
      await page.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(page.page.settings.collaboration.enabled).toBe(false);
      expect(
        remote.saves.slice(1).map(({ collaboration }) => collaboration.enabled)
      ).not.toContain(true);

      // On purpose, it still can.
      page.edit(sharing(true));
      await page.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(true);
    }
  );

  it.each([
    ['turned off elsewhere, stays off', false],
    ['turned off here again, is saved off', true]
  ])(
    'keeps what a lost answer sent through a read from before it: sharing %s',
    async (_name, offHere) => {
      // An unlocked device: every read opens the account's sealed settings.
      const remote = server(changed(settings(0), sharing(false)), 5);
      const read = remote.read.bind(remote);
      remote.read = () => ({
        ...read(),
        sealedSettings: 'AQ',
        held: remote.row.settings
      });
      const tab = syncedDevice(remote);
      const crossing = remote.read();
      tab.updateSettings.mockImplementationOnce(async (request) => {
        remote.save(request);
        throw new TypeError('Failed to fetch');
      });
      tab.edit(sharing(true));
      await tab.settle();
      if (offHere) tab.edit(sharing(false));
      else remote.change(sharing(false));

      tab.autosave.takeAccountSettings('user_a', crossing, {
        settings: tab.page.settings,
        refresh: true
      });
      expect(tab.autosave.syncedRevision).toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      await tab.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(tab.page.settings.collaboration.enabled).toBe(false);
    }
  );

  it('never sends a private setting it only read, after a save whose answer was lost', async () => {
    const remote = server(settings(0), 5);
    const read = remote.read.bind(remote);
    const locked = (): AccountSettingsRead => ({
      ...read(),
      sealedSettings: 'AQ',
      held: null
    });
    remote.read = locked;
    const tab = syncedDevice(remote);
    tab.updateSettings.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    tab.edit(sharing(false));
    await tab.settle();

    // Unlocked: the same revision now shows what is sealed.
    const opened = changed(settings(0), theme('light'));
    tab.autosave.takeAccountSettings(
      'user_a',
      { ...locked(), held: opened },
      { settings: tab.page.settings, refresh: true }
    );
    expect(tab.page.settings.appearance.theme).toBe('light');
    const newer = changed(settings(0), theme('dark'));
    remote.row.settings = newer;
    remote.row.revision += 1;
    remote.read = () => ({ ...locked(), held: newer });
    await tab.settle();
    expect(remote.row.settings).toEqual(changed(newer, sharing(false)));
  });

  it('never turns sharing on again after an off that may have been saved was set back', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    tab.updateSettings.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    tab.edit(sharing(false));
    await tab.settle();
    tab.edit(sharing(true));
    tab.autosave.dispose();

    remote.change(sharing(false));
    remote.change(theme('light'));
    const reopened = device(remote, { ...tab.local });
    reopened.open();
    await reopened.settle();
    expect(remote.row.settings).toEqual(
      changed(settings(0), sharing(false), theme('light'))
    );
  });

  it('turns sharing on from a device several saves behind', async () => {
    const remote = server(changed(settings(0), sharing(false)), 5);
    const tab = syncedDevice(remote);
    remote.change(units);
    remote.change(theme('light'));
    // Refused at first, so known not to have landed.
    tab.edit(sharing(true));
    await tab.settle();
    expect(tab.getSettings).toHaveBeenCalledOnce();
    expect(remote.row.settings).toEqual(
      changed(settings(0), units, theme('light'))
    );
  });

  it('keeps sharing off when it is switched back while the save is being refused', async () => {
    const remote = server(changed(settings(0), sharing(false)), 5);
    const tab = syncedDevice(remote);
    const refused = deferred<void>();
    tab.updateSettings.mockImplementationOnce(async (request) => {
      await refused.promise;
      return remote.save(request);
    });
    tab.edit(sharing(true));
    await vi.advanceTimersByTimeAsync(25);
    remote.change(sharing(true));
    tab.edit(sharing(false));
    refused.resolve();
    await vi.advanceTimersByTimeAsync(100);
    await tab.settle();
    expect(remote.row.settings.collaboration.enabled).toBe(false);
    expect(tab.page.settings.collaboration.enabled).toBe(false);
  });

  describe('with another tab of the same browser', () => {
    const off = sharing(false);

    it.each([
      ['nothing changed in it', []],
      ['another setting changed in it', [units]]
    ])(
      'never repeats an "on" that tab has saved and undone (%s)',
      async (_name, edits: Change[]) => {
        const remote = server(changed(settings(0), off), 5);
        const first = syncedDevice(remote);
        first.edit(sharing(true));
        // Opened while the "on" is unsaved.
        const second = first.openTab();
        if (edits.length > 0) second.edit(...edits);
        await first.settle();
        first.edit(off);
        await first.settle();
        // What the first tab has not saved makes no difference.
        first.autosave.endSession();
        first.edit(theme('light'));

        second.open();
        await second.settle();
        const expected = changed(settings(0), off, ...edits);
        expect(remote.row.settings).toEqual(expected);
        expect(second.page.settings).toEqual(expected);
        expect(remote.saves).toHaveLength(edits.length > 0 ? 3 : 2);
      }
    );

    it('takes an "on" from another device after withdrawing its own', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.updateSettings.mockRejectedValueOnce(
        new TypeError('Failed to fetch')
      );
      first.edit(sharing(true));
      await first.settle();
      const second = first.openTab();
      await vi.advanceTimersByTimeAsync(100);
      first.edit(off);
      await first.settle();
      expect(remote.row.revision).toBe(7);
      remote.change(sharing(true));

      second.open();
      await second.settle();
      expect(remote.row).toMatchObject({
        revision: 8,
        settings: { collaboration: { enabled: true } }
      });
      expect(second.page.settings.collaboration.enabled).toBe(true);
    });

    it('keeps its "on" beside a copy older than its own', async () => {
      const remote = server(changed(settings(0), off), 5);
      const older = syncedDevice(remote);
      older.autosave.endSession();
      remote.change(theme('light'));
      const tab = older.openTab();
      tab.open();
      tab.autosave.endSession();
      tab.edit(sharing(true));
      older.edit(units);

      tab.open();
      await tab.settle();
      expect(remote.row.settings).toEqual(
        changed(settings(0), theme('light'), sharing(true))
      );
    });

    it('nor after signing out and in again', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.autosave.endSession();
      first.edit(sharing(true));
      const second = first.openTab();
      second.open();
      await second.settle();
      second.edit(off);
      await second.settle();

      first.open();
      await first.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(first.page.settings.collaboration.enabled).toBe(false);
    });

    it('keeps an "off" that tab never saw', async () => {
      const remote = server(settings(0), 5);
      const older = syncedDevice(remote);
      older.autosave.endSession();
      const tab = older.openTab();
      tab.open();
      tab.autosave.endSession();
      tab.edit(off, theme('light'));
      const reloaded = tab.openTab();
      older.edit(units);

      reloaded.open();
      await reloaded.settle();
      const expected = changed(settings(0), off, theme('light'));
      expect(remote.row.settings).toEqual(expected);
      expect(reloaded.page.settings).toEqual(expected);
    });

    it('leaves an "on" to the tab that has not saved it, which may undo it', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      const second = first.openTab();
      first.edit(sharing(true));
      second.open();
      expect(second.autosave.hasPendingChanges).toBe(false);
      first.edit(off);
      await first.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(first.page.settings.collaboration.enabled).toBe(false);
    });

    /** Holds `tab`'s next save until the returned function is called. */
    function holdSave(tab: ReturnType<typeof device>) {
      const held = deferred<void>();
      const save = tab.updateSettings.getMockImplementation()!;
      tab.updateSettings.mockImplementationOnce(async (request) => {
        await held.promise;
        return save(request);
      });
      return () => held.resolve();
    }

    type Server = ReturnType<typeof server>;
    const plain = (remote: Server) => remote;
    /** Every read and save opens the account's sealed settings. */
    const unlocked = (remote: Server) => {
      const { read, save } = remote;
      remote.read = () => ({
        ...read(),
        sealedSettings: 'AQ',
        held: remote.row.settings
      });
      remote.save = (request) => ({
        ...save.call(remote, request),
        sealedSettings: 'AQ'
      });
      return remote;
    };
    /** Only the readable part is read and saved, the switch with it. */
    const locked = (remote: Server) => {
      const { read, save } = remote;
      remote.read = () => ({ ...read(), sealedSettings: 'AQ', held: null });
      remote.save = (request) => {
        const { revision } = save.call(remote, request);
        throw new SettingsSealDeferredError('unlock', revision);
      };
      return remote;
    };
    const accounts = [
      ['readable', plain],
      ['unlocked', unlocked],
      ['locked', locked]
    ] as const;

    it.each(
      accounts.flatMap(([name, kind]) => [
        [`${name}, undone here`, kind, true] as const,
        [`${name}, undone by another device`, kind, false] as const
      ])
    )(
      'never repeats an "on" undone while its save was on the way (%s)',
      async (_name, kind, here) => {
        const remote = kind(server(changed(settings(0), off), 5));
        const first = syncedDevice(remote);
        first.edit(sharing(true));
        const second = first.openTab();
        second.edit(units);
        second.open();
        const send = holdSave(second);
        await vi.advanceTimersByTimeAsync(0);
        expect(second.updateSettings).toHaveBeenCalledOnce();

        await first.settle();
        expect(remote.row).toMatchObject({
          revision: 6,
          settings: { collaboration: { enabled: true } }
        });
        if (here) {
          first.edit(off);
          await first.settle();
        } else remote.change(off);
        first.autosave.dispose();
        const saves = remote.saves.length;

        send();
        await second.settle();
        await vi.advanceTimersByTimeAsync(100);
        await second.settle();
        expect(remote.saves.length).toBeGreaterThan(saves);
        for (const saved of remote.saves.slice(saves))
          expect(saved).toEqual(changed(settings(0), off, units));
        expect(second.page.settings).toEqual(changed(settings(0), off, units));
      }
    );

    it.each(accounts)(
      'keeps an "on" clicked in it when the other tab saves something else (%s)',
      async (_name, kind) => {
        const remote = kind(server(changed(settings(0), off), 5));
        const first = syncedDevice(remote);
        const second = first.openTab();
        second.edit(sharing(true));
        first.edit(theme('light'));
        await first.settle();
        expect(remote.row).toMatchObject({
          revision: 6,
          settings: { collaboration: { enabled: false } }
        });

        second.open();
        await second.settle();
        expect(remote.row.settings.collaboration.enabled).toBe(true);
        expect(second.page.settings.collaboration.enabled).toBe(true);
      }
    );

    it('keeps an "on" clicked in it after the other tab’s "off"', async () => {
      const remote = server(settings(0), 5);
      const first = syncedDevice(remote);
      const second = first.openTab();
      first.edit(off);
      await first.settle();
      // Shows the "on" from before, then the "off" it reads, then the click.
      second.open();
      const send = holdSave(second);
      second.edit(sharing(true));
      await vi.advanceTimersByTimeAsync(25);
      first.edit(units);
      await first.settle();
      send();
      await second.settle();
      expect(remote.row).toMatchObject({
        revision: 8,
        settings: changed(settings(0), units)
      });
    });

    it('never undoes a saved "on" with an older "off" of the other tab', async () => {
      const remote = server(settings(0), 5);
      const first = syncedDevice(remote);
      first.connectivity.setOnline(false);
      first.edit(off, units);
      const second = first.openTab();
      second.open();
      second.edit(sharing(true), theme('light'));
      await second.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(true);

      first.connectivity.setOnline(true);
      await first.settle();
      const expected = changed(settings(0), units, theme('light'));
      expect(remote.row.settings).toEqual(expected);
      expect(first.page.settings).toEqual(expected);
    });

    it('never sends an "on" the other tab has undone but not saved', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.connectivity.setOnline(false);
      first.edit(sharing(true));
      const second = first.openTab();
      second.open();
      first.edit(off);
      await second.settle();
      expect(remote.saves).toEqual([changed(settings(0), off)]);
      expect(second.page.settings.collaboration.enabled).toBe(false);
    });

    it('turns off again an "on" undone while its save landed', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.connectivity.setOnline(false);
      first.edit(sharing(true));
      const second = first.openTab();
      second.open();
      const send = holdSave(second);
      await vi.advanceTimersByTimeAsync(0);
      first.edit(off);
      first.autosave.dispose();
      send();
      await second.settle();
      await second.settle();
      expect(remote.saves.map((saved) => saved.collaboration.enabled)).toEqual([
        true,
        false
      ]);
      expect(second.page.settings.collaboration.enabled).toBe(false);
    });

    it('saves an "off" the other tab still has when this one saved its "on"', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.edit(sharing(true));
      const second = first.openTab();
      second.open();
      const crossing = remote.read();
      await vi.advanceTimersByTimeAsync(0);
      await second.autosave.whenIdle();
      expect(remote.row.settings.collaboration.enabled).toBe(true);
      second.autosave.dispose();

      // The value this tab's base has, and what a slow read still says.
      first.edit(off);
      expect(
        first.autosave.takeAccountSettings('user_a', crossing, {
          settings: first.page.settings
        })
      ).toBe(true);
      await first.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(first.page.settings.collaboration.enabled).toBe(false);
    });

    it('never repeats an "on" the other tab sent without an answer', async () => {
      const remote = server(changed(settings(0), off), 5);
      const first = syncedDevice(remote);
      first.edit(sharing(true));
      const second = first.openTab();
      first.updateSettings.mockImplementationOnce(async (request) => {
        remote.save(request);
        throw new TypeError('Failed to fetch');
      });
      await first.settle();
      first.autosave.dispose();
      remote.change(off);

      second.open();
      await second.settle();
      expect(remote.row).toMatchObject({
        revision: 7,
        settings: { collaboration: { enabled: false } }
      });
      expect(second.page.settings.collaboration.enabled).toBe(false);
    });

    /** A tab that found an "on" the first tab has saved and undone since. */
    async function staleTab(kind: (remote: Server) => Server, fail = '') {
      const remote = kind(server(changed(settings(0), off), 5));
      const first = syncedDevice(remote);
      first.edit(sharing(true));
      const stale = first.openTab();
      stale.edit(units);
      const { sharingClicks } = first;
      if (fail === 'writes are ignored') sharingClicks.save = () => undefined;
      if (fail === 'writes leave nothing')
        sharingClicks.save = () => sharingClicks.clear();
      if (fail === 'nothing can be read') sharingClicks.load = () => null;
      await first.settle();
      first.edit(off);
      await first.settle();
      expect(remote.row).toMatchObject({
        revision: 7,
        settings: { collaboration: { enabled: false } }
      });
      return { remote, first, stale };
    }

    it.each(accounts)(
      'never repeats an undone "on" after a click for another account (%s)',
      async (_name, kind) => {
        const { remote, first, stale } = await staleTab(kind);
        const other = server(changed(settings(7), off), 20);
        const visiting = device(
          other,
          {
            settings: other.row.settings,
            syncedRevision: 20,
            base: {
              userId: 'user_b',
              revision: 20,
              settings: other.row.settings
            }
          },
          first.sharingClicks
        );
        visiting.open('user_b');
        visiting.edit(sharing(true));
        await visiting.settle();
        expect(other.row.settings.collaboration.enabled).toBe(true);

        stale.open();
        await stale.settle();
        const expected = changed(settings(0), off, units);
        expect(remote.row.settings).toEqual(expected);
        expect(stale.page.settings).toEqual(expected);
      }
    );

    it.each(
      accounts.flatMap(([name, kind]) =>
        [
          'writes are ignored',
          'writes leave nothing',
          'nothing can be read',
          'the entry is cleared'
        ].map((fail) => [`${name}, ${fail}`, kind, fail] as const)
      )
    )(
      'never sends an "on" it found when storage cannot vouch for it (%s)',
      async (_name, kind, fail) => {
        const { remote, first, stale } = await staleTab(kind, fail);
        if (fail === 'the entry is cleared') first.sharingClicks.clear();
        stale.open();
        await stale.settle();
        const expected = changed(settings(0), off, units);
        expect(remote.row.settings).toEqual(expected);
        expect(stale.page.settings).toEqual(expected);
      }
    );

    it('drops an "on" stored without a click', async () => {
      const remote = server(changed(settings(0), off), 5);
      const older = device(remote, {
        settings: changed(settings(0), units),
        syncedRevision: null,
        base: {
          userId: 'user_a',
          revision: 5,
          settings: changed(settings(0), off)
        }
      });
      older.open();
      await older.settle();
      const expected = changed(settings(0), off, units);
      expect(remote.saves).toEqual([expected]);
      expect(older.page.settings).toEqual(expected);
    });

    it('turns sharing on in the tab it was clicked in without any storage', async () => {
      const remote = server(changed(settings(0), off), 5);
      const tab = syncedDevice(remote);
      tab.sharingClicks.load = () => null;
      tab.edit(theme('light'));
      const send = holdSave(tab);
      await vi.advanceTimersByTimeAsync(25);
      tab.edit(sharing(true));
      send();
      await tab.settle();
      expect(remote.row).toMatchObject({
        revision: 7,
        settings: { collaboration: { enabled: true } }
      });

      // Not once the account has been read as off since the click.
      tab.edit(off);
      await tab.settle();
      tab.edit(sharing(true));
      remote.change(units);
      await tab.settle();
      expect(remote.row.settings.collaboration.enabled).toBe(false);
      expect(tab.page.settings.collaboration.enabled).toBe(false);
    });

    it.each([
      ['on', true],
      ['off', false]
    ])(
      'takes a click from before the first sign-in to that account (%s)',
      async (_name, enabled) => {
        const remote = server(changed(settings(0), sharing(!enabled)), 5);
        const fresh = device(remote, {
          settings: changed(DEFAULT_APP_SETTINGS, sharing(!enabled)),
          syncedRevision: null
        });
        fresh.edit(sharing(enabled));
        // An "on" that restores the default is an edit in this tab only.
        const reopened = enabled ? fresh : fresh.openTab();
        reopened.open();
        await reopened.settle();
        expect(remote.row.settings.collaboration.enabled).toBe(enabled);
        expect(reopened.sharingClicks.load(null)).toBeNull();
        expect(reopened.sharingClicks.load('user_a')?.settled).toBe(true);

        // Never to the next one.
        const other = server(changed(settings(7), sharing(!enabled)), 3);
        const next = device(
          other,
          { ...reopened.local },
          reopened.sharingClicks
        );
        next.open('user_b');
        await next.settle();
        expect(other.saves).toEqual([]);
      }
    );

    it('never applies a click for one account to another', async () => {
      const first = syncedDevice(server(settings(0), 5));
      first.connectivity.setOnline(false);
      first.edit(off);
      const other = server(settings(7), 3);
      const second = device(other, { ...first.local }, first.sharingClicks);
      second.open('user_b');
      second.edit(units);
      await second.settle();
      expect(other.saves).toEqual([changed(settings(7), units)]);

      // Nor does an "on" chosen there return to the first account.
      const unshared = server(changed(settings(0), off), 9);
      second.edit(off);
      second.edit(sharing(true));
      const back = device(unshared, { ...second.local }, first.sharingClicks);
      back.open('user_a');
      await back.settle();
      expect(unshared.saves).toEqual([]);
      expect(back.page.settings.collaboration.enabled).toBe(false);
    });
  });

  it('merges edits made offline once the device is back online', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    tab.connectivity.setOnline(false);
    tab.edit(theme('light'));
    remote.change(sharing(false));
    tab.connectivity.setOnline(true);
    await tab.settle();

    expect(remote.saves).toEqual([
      changed(settings(0), sharing(false), theme('light'))
    ]);
  });

  it('never gives one account the copy another left unsaved', async () => {
    const remote = server(changed(settings(9), units), 5);
    const shared = device(remote, {
      settings: changed(settings(1), sharing(false)),
      syncedRevision: null,
      base: { userId: 'user_a', revision: 3, settings: settings(1) }
    });
    expect(shared.open('user_b')).toBe(false);
    await shared.settle();

    expect(shared.updateSettings).not.toHaveBeenCalled();
    expect(shared.page.settings).toEqual(remote.row.settings);
    expect(shared.local).toMatchObject({
      syncedRevision: 5,
      base: { userId: 'user_b', revision: 5 }
    });
  });

  it('sends nothing to another account a conflict finds signed in', async () => {
    const remote = server(settings(0), 5);
    const tab = syncedDevice(remote);
    remote.change(units);
    tab.getSettings.mockImplementation(async () => ({
      ...remote.read(),
      userId: 'user_b'
    }));
    tab.edit(theme('light'));
    await tab.settle();

    expect(remote.saves).toEqual([]);
    expect(tab.autosave.hasPendingChanges).toBe(true);
    expect(tab.page.settings.general.defaultUnits).toBe('mm');
  });

  it('brings only its own changes from a browser that never signed in', async () => {
    const remote = server(
      changed(settings(0), units, theme('dark'), sharing(false)),
      5
    );
    const fresh = device(remote, {
      settings: changed(DEFAULT_APP_SETTINGS, theme('light')),
      syncedRevision: null
    });
    fresh.open();
    await fresh.settle();

    expect(remote.saves).toEqual([
      changed(settings(0), units, theme('light'), sharing(false))
    ]);
  });

  it.each([
    ['never signed in', assumedSettingsBase()],
    ['in step', { userId: 'user_a', revision: 5, settings: settings(0) }]
  ] as const)(
    'keeps a switch flipped while startup was reading the account (%s)',
    async (_name, base) => {
      const remote = server(changed(settings(0), units), 6);
      const opening = device(remote, {
        settings: settings(0),
        syncedRevision: base.revision,
        base
      });
      opening.edit(sharing(false));
      opening.open();
      await opening.settle();
      expect(remote.row.settings).toEqual(
        changed(settings(0), units, sharing(false))
      );
    }
  );

  it('keeps sharing turned on during startup over a stored off the base cannot tell is old', async () => {
    const remote = server(changed(settings(0), sharing(false)), 6);
    const opening = device(remote, {
      settings: changed(settings(0), sharing(false)),
      syncedRevision: null,
      base: assumedSettingsBase('user_a', settings(0))
    });
    opening.edit(sharing(true));
    opening.open();
    await opening.settle();
    expect(remote.row.settings.collaboration.enabled).toBe(true);
  });

  it('gives an account without settings this device’s', async () => {
    const remote = server(DEFAULT_APP_SETTINGS, 0);
    const read = remote.read.bind(remote);
    remote.read = () => ({ ...read(), synced: false });
    const mine = changed(settings(0), units, theme('light'));
    const first = device(remote, { settings: mine, syncedRevision: null });
    expect(first.open()).toBe(true);
    await first.settle();
    expect(remote.saves).toEqual([mine]);
    expect(first.page.settings).toEqual(mine);
  });

  it('saves an untouched copy to an account the Worker has no settings row for', async () => {
    const remote = server(DEFAULT_APP_SETTINGS, 0);
    const first = device(remote, {
      settings: DEFAULT_APP_SETTINGS,
      syncedRevision: null
    });
    // The Worker's answer then: its defaults, synced, at revision 0.
    expect(remote.read()).toMatchObject({ synced: true, revision: 0 });
    expect(first.open()).toBe(true);
    await first.settle();
    expect(remote.saves).toEqual([DEFAULT_APP_SETTINGS]);
    expect(first.autosave.syncedRevision).toBe(1);

    // Once only.
    first.autosave.takeAccountSettings('user_a', remote.read());
    await first.settle();
    expect(remote.saves).toHaveLength(1);
  });

  it.each([
    ['with the click kept', true],
    ['stored before clicks were kept', false]
  ])(
    'saves a pending "off" over an "on" that lands after the sign-in read (%s)',
    async (_name, kept) => {
      const remote = server(changed(settings(0), sharing(false)), 5);
      const tab = syncedDevice(remote);
      let land: () => void = () => undefined;
      tab.updateSettings.mockImplementationOnce(async (request) => {
        land = () => remote.save(request);
        throw new TypeError('Failed to fetch');
      });
      tab.edit(sharing(true));
      await tab.settle();
      tab.edit(sharing(false));
      tab.autosave.dispose();

      const reopened = kept ? tab.openTab() : device(remote, { ...tab.local });
      const read = remote.read();
      land();
      expect(remote.row).toMatchObject({
        revision: 6,
        settings: { collaboration: { enabled: true } }
      });
      expect(
        reopened.autosave.takeAccountSettings('user_a', read, {
          settings: reopened.page.settings
        })
      ).toBe(true);
      reopened.autosave.connectSession('user_a', read);
      await reopened.settle();
      expect(remote.row).toMatchObject({
        revision: 7,
        settings: { collaboration: { enabled: false } }
      });
      expect(reopened.page.settings.collaboration.enabled).toBe(false);
    }
  );

  it('keeps sharing off from a locked device, and its private edits apart', async () => {
    // The account's private part is sealed: this device reads and saves the
    // readable part only, as `writeAccountSettings` does while locked.
    const remote = server(changed(settings(0), sharing(false)), 5);
    const read = remote.read.bind(remote);
    remote.read = () => ({ ...read(), sealedSettings: 'AQ', held: null });
    const stored = changed(DEFAULT_APP_SETTINGS, units);
    const locked = device(remote, { settings: stored, syncedRevision: null });
    const sent: UpdateAppSettingsRequest[] = [];
    locked.updateSettings.mockImplementation(async (request) => {
      sent.push(request);
      const saved = remote.save(request);
      throw new SettingsSealDeferredError('unlock', saved.revision);
    });
    locked.open();
    await locked.settle();

    expect(sent.at(-1)?.settings).toMatchObject({
      collaboration: { enabled: false },
      general: { defaultUnits: 'inch' }
    });
    // The switch is saved; only the unit is still this device's own edit.
    expect(locked.local.syncedRevision).toBeNull();
    expect(locked.local.base).toMatchObject({
      revision: 6,
      sealed: true,
      settings: {
        collaboration: { enabled: false },
        general: { defaultUnits: 'mm' }
      }
    });

    // A deliberate "on" saves, and once saved never comes back over an "off".
    locked.edit(sharing(true));
    await locked.settle();
    expect(remote.row.settings.collaboration.enabled).toBe(true);
    remote.change(sharing(false));
    await vi.advanceTimersByTimeAsync(100);
    await locked.autosave.whenIdle();
    expect(remote.row.settings.collaboration.enabled).toBe(false);
    expect(locked.page.settings.collaboration.enabled).toBe(false);
  });

  it('merges newly opened private settings at the same revision', () => {
    const remote = server(settings(0), 5);
    const known = settings(0);
    const unlocking = device(remote, {
      settings: changed(known, theme('light')),
      syncedRevision: null,
      base: { userId: 'user_a', revision: 5, settings: known, sealed: true }
    });
    unlocking.autosave.takeAccountSettings(
      'user_a',
      {
        ...remote.read(),
        sealedSettings: 'AQ',
        held: changed(settings(0), units)
      },
      { refresh: true }
    );
    expect(unlocking.page.settings).toEqual(
      changed(settings(0), units, theme('light'))
    );
  });
});
