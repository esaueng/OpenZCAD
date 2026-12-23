import {
  withAccountServerSettings,
  type AppSettings,
  type AppSettingsResponse
} from '@openzcad/shared';
import {
  accountSettingsAdopted,
  ApiError,
  SETTINGS_SEAL_DEFERRED_CODE,
  SettingsSealDeferredError,
  type AccountSettingsRead,
  type AccountSettingsSave
} from './api';
import {
  assumedSettingsBase,
  defaultAppSettings,
  normalizeAppSettings,
  type AccountSettingsBase,
  type SharingClick
} from './appSettings';
import { mergeSettingsOntoAccount, sameSettings } from './settingsMerge';

export const SETTINGS_AUTOSAVE_DELAY_MS = 450;
export const SETTINGS_AUTOSAVE_RETRY_DELAY_MS = 2_000;

export type CloudSettingsAutosaveStatus =
  | { state: 'pending' }
  | { state: 'offline' }
  | { state: 'saved'; revision: number }
  | { state: 'error'; error: unknown };

export interface CloudSettingsAutosaveConnectivity {
  isOnline(): boolean;
  subscribe(listener: (online: boolean) => void): () => void;
}

export interface CloudSettingsAutosaveOptions {
  initialSettings: AppSettings;
  initialSyncedRevision: number | null;
  /** What `initialSettings` were last taken from; see `AccountSettingsBase`. */
  initialBase?: AccountSettingsBase;
  /** Where the tabs of this browser keep each account's newest sharing click. */
  sharingClicks?: {
    load(userId: string | null): SharingClick | null;
    save(userId: string | null, click: SharingClick | null): void;
  };
  api: {
    getSettings(): Promise<AccountSettingsRead>;
    updateSettings(request: AccountSettingsSave): Promise<AppSettingsResponse>;
  };
  connectivity?: CloudSettingsAutosaveConnectivity;
  autosaveDelayMs?: number;
  retryDelayMs?: number;
  maxAutomaticRetries?: number;
  isConflict?: (error: unknown) => boolean;
  /**
   * A failure that is an answer, not an outage: the readable part saved
   * and the rest stays on this device (`SETTINGS_SEAL_DEFERRED`, a locked
   * or read-only device, or a record it cannot open). The edit stays
   * pending, but a drain before sign-out does not wait on it.
   */
  isKeptOnDevice?: (error: unknown) => boolean;
  onAccountSettings?: (response: AppSettingsResponse) => void;
  onLocalSettings?: (
    settings: AppSettings,
    syncedRevision: number | null,
    base: AccountSettingsBase
  ) => void;
  /** Another device's changes joined these settings: the page shows them. */
  onSettings?: (settings: AppSettings) => void;
  onStatus?: (status: CloudSettingsAutosaveStatus) => void;
}

interface PendingSave {
  settings: AppSettings;
  editEpoch: number;
  userId: string | null;
}

interface ActiveSession {
  userId: string;
  epoch: number;
}

export interface TakeAccountSettingsOptions {
  /** What the page shows, when it may be ahead of the autosave. */
  settings?: AppSettings;
  /**
   * Someone signed in. Settings no account has acknowledged yet are saved
   * even when they add nothing, so the page can say that they are.
   */
  signIn?: boolean;
  /**
   * A later read for an account already taken here. One no newer than the
   * autosave's own last answer changes nothing.
   */
  refresh?: boolean;
}

type SaveResult =
  | { state: 'saved'; response: AppSettingsResponse }
  | { state: 'failed' }
  | { state: 'stale' };

function browserConnectivity(): CloudSettingsAutosaveConnectivity {
  return {
    isOnline: () => globalThis.navigator?.onLine !== false,
    subscribe(listener) {
      if (typeof globalThis.addEventListener !== 'function') {
        return () => undefined;
      }
      const online = () => listener(true);
      const offline = () => listener(false);
      globalThis.addEventListener('online', online);
      globalThis.addEventListener('offline', offline);
      return () => {
        globalThis.removeEventListener('online', online);
        globalThis.removeEventListener('offline', offline);
      };
    }
  };
}

function defaultConflictCheck(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

function defaultKeptOnDeviceCheck(error: unknown): boolean {
  return (
    error instanceof ApiError && error.code === SETTINGS_SEAL_DEFERRED_CODE
  );
}

/**
 * What `account` holds, as far as this device can tell: `known` stands in
 * for a sealed part it could not open. An answer to a write carries that
 * part unopened too.
 */
function heldSettings(
  account: AccountSettingsRead,
  known: AppSettings
): AppSettings {
  if (account.held) return normalizeAppSettings(account.held);
  return normalizeAppSettings(
    account.held === null || account.sealedSettings
      ? withAccountServerSettings(known, account.settings)
      : account.settings
  );
}

function withSharing(settings: AppSettings, enabled: boolean): AppSettings {
  return {
    ...settings,
    collaboration: { ...settings.collaboration, enabled }
  };
}

/**
 * Serializes and coalesces cloud settings writes while keeping this device's
 * edits until the server acknowledges the latest one.
 *
 * An edit is a field that differs from `#base`, what the account held when
 * this device last took its settings (ADR-024 amendment 2026-12-22). Every
 * save names the base's revision, so an account that moved on since answers
 * with a conflict; its settings are then taken as the new base, under this
 * device's edits, before anything is sent. No path sends a value nobody
 * chose here over one another device saved.
 *
 * Project sharing also needs proof (`SharingClick`): a save turns it on only
 * for a click on it for this account that no answer has settled, and that is
 * stored now or was made in this tab with nothing newer read since. Any other
 * "on" is dropped. An unsaved "off" is always an edit.
 *
 * `connectSession` deliberately creates a fresh epoch on every call. Call it
 * only at an authentication boundary.
 */
export class CloudSettingsAutosave {
  readonly #options: CloudSettingsAutosaveOptions;
  readonly #connectivity: CloudSettingsAutosaveConnectivity;
  readonly #autosaveDelayMs: number;
  readonly #retryDelayMs: number;
  readonly #maxAutomaticRetries: number;
  readonly #isConflict: (error: unknown) => boolean;
  readonly #isKeptOnDevice: (error: unknown) => boolean;

  #session: ActiveSession | null = null;
  #sessionEpoch = 0;
  #editEpoch = 0;
  #currentSettings: AppSettings;
  #syncedRevision: number | null;
  #base: AccountSettingsBase;
  /** The settings this visit began with. */
  readonly #initialSettings: AppSettings;
  /** The last sharing click made in this tab, and whether storage has it. */
  #ownSharingClick: {
    userId: string | null;
    click: SharingClick;
    kept: boolean;
  } | null = null;
  /** Whether storage kept the last sharing click written to it. */
  #sharingClicksKept = true;
  #pending: PendingSave | null = null;
  /** Saves taken off `#pending` and not yet answered. */
  readonly #queued = new Set<PendingSave>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #queue: Promise<SaveResult> = Promise.resolve({ state: 'stale' });
  #automaticRetries = 0;
  #lastFailedEditEpoch: number | null = null;
  /** The last failure kept the edit on this device by design. */
  #lastFailureKeptOnDevice = false;
  #savesInFlight = 0;
  #disposed = false;
  #unsubscribeConnectivity: () => void;

  constructor(options: CloudSettingsAutosaveOptions) {
    this.#options = options;
    this.#connectivity = options.connectivity ?? browserConnectivity();
    this.#autosaveDelayMs =
      options.autosaveDelayMs ?? SETTINGS_AUTOSAVE_DELAY_MS;
    this.#retryDelayMs =
      options.retryDelayMs ?? SETTINGS_AUTOSAVE_RETRY_DELAY_MS;
    this.#maxAutomaticRetries = options.maxAutomaticRetries ?? 3;
    this.#isConflict = options.isConflict ?? defaultConflictCheck;
    this.#isKeptOnDevice = options.isKeptOnDevice ?? defaultKeptOnDeviceCheck;
    this.#currentSettings = options.initialSettings;
    this.#initialSettings = options.initialSettings;
    this.#syncedRevision = options.initialSyncedRevision;
    this.#base =
      options.initialBase ??
      (options.initialSyncedRevision === null
        ? assumedSettingsBase()
        : {
            userId: null,
            revision: options.initialSyncedRevision,
            settings: options.initialSettings
          });
    this.#unsubscribeConnectivity = this.#connectivity.subscribe((online) =>
      this.#handleConnectivityChange(online)
    );
  }

  get syncedRevision(): number | null {
    return this.#syncedRevision;
  }

  get hasPendingChanges(): boolean {
    return this.#pending !== null;
  }

  /**
   * Whether `account`, a copy read outside the autosave, may replace the
   * device copy: no edit queued, none in flight, none failed or unsaved,
   * and the copy is not older than the one the last save left. Adopting it
   * otherwise would overwrite the edit and invalidate its save's
   * completion, so a failed save would show neither its error nor retry.
   */
  canAdoptServerCopy(account: AppSettingsResponse): boolean {
    return (
      this.#pending === null &&
      this.#savesInFlight === 0 &&
      this.#syncedRevision !== null &&
      account.revision >= this.#syncedRevision
    );
  }

  connectSession(userId: string, account: AccountSettingsRead): void {
    this.#assertUsable();
    // Normally the page took the account's settings already.
    if (this.#base.userId !== userId || this.#base.revision === null)
      this.#take(userId, account);
    this.#connect(userId);
  }

  #connect(userId: string): void {
    if (this.#pending) this.#pending.userId = userId;
    this.#session = { userId, epoch: ++this.#sessionEpoch };
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    this.#sendPending();
  }

  /**
   * An edit queued before the session (made signed out, say) is said as it
   * is: saving, or paused offline, never as synced.
   */
  #sendPending(): void {
    if (!this.#pending || !this.#session) return;
    const online = this.#connectivity.isOnline();
    this.#options.onStatus?.({ state: online ? 'pending' : 'offline' });
    if (online) this.#armTimer(0);
  }

  /**
   * Takes `account`, just read for `userId`, under this device's edits: the
   * page shows both, and what the account lacks is queued. Settings that
   * belong to another account are never carried into this one; the account's
   * own replace them. Returns whether anything is left to save.
   */
  takeAccountSettings(
    userId: string,
    account: AccountSettingsRead,
    options: TakeAccountSettingsOptions = {}
  ): boolean {
    this.#assertUsable();
    // Read after another tab switched accounts.
    if (account.userId !== undefined && account.userId !== userId)
      return this.hasPendingChanges;
    if (this.#session && this.#session.userId !== userId) this.endSession();
    if (this.#savesInFlight > 0 && this.#session) {
      // The save may already be in `account`, or not: its answer says.
      const epoch = this.#sessionEpoch;
      void this.#queue.then(() => {
        if (!this.#disposed && this.#sessionEpoch === epoch)
          this.takeAccountSettings(userId, account, {
            refresh: options.refresh
          });
      });
      return true;
    }
    if (options.settings) this.#currentSettings = options.settings;
    const { revision } = this.#base;
    const nothingNewer =
      options.refresh === true &&
      this.#base.userId === userId &&
      revision !== null &&
      (account.revision < revision ||
        // The same settings, unless this device can open more of them now.
        (account.revision === revision && !account.held));
    if (nothingNewer && this.#pending) return true;
    this.#take(
      userId,
      nothingNewer ? null : account,
      options.signIn === true && this.#syncedRevision === null
    );
    this.#sendPending();
    return this.hasPendingChanges;
  }

  /**
   * The click stored for `userId`. An "on" does not count while storage
   * refuses writes: another tab may have failed to store what undid it.
   */
  #storedSharingClick(userId: string | null): SharingClick | null {
    const click = this.#options.sharingClicks?.load(userId) ?? null;
    return click && (this.#sharingClicksKept || !click.on) ? click : null;
  }

  /** The newest sharing click in this browser for `userId`. */
  #sharingClick(userId = this.#base.userId): SharingClick | null {
    const stored = this.#storedSharingClick(userId);
    const own =
      this.#ownSharingClick?.userId === userId ? this.#ownSharingClick : null;
    if (own && stored?.id === own.click.id) own.click = stored;
    // Which of the two is newer is unknown when this tab's was not stored.
    return stored && (!own || own.kept || own.click.on)
      ? stored
      : (own?.click ?? null);
  }

  #saveSharingClick(userId: string | null, click: SharingClick): void {
    const store = this.#options.sharingClicks;
    store?.save(userId, click);
    this.#sharingClicksKept =
      JSON.stringify(store?.load(userId)) === JSON.stringify(click);
    if (this.#ownSharingClick?.click.id === click.id)
      this.#ownSharingClick = { userId, click, kept: this.#sharingClicksKept };
  }

  /** Notes the page's settings, and a sharing click among their changes. */
  noteEdit(settings: AppSettings): void {
    const { enabled } = settings.collaboration;
    if (enabled !== this.#currentSettings.collaboration.enabled) {
      const { userId, revision } = this.#base;
      const last = this.#sharingClick();
      const click = {
        id: Math.random(),
        on: enabled === true,
        settled: false,
        // Those may still land.
        sent: last?.sent ?? [],
        asOf: Math.max(last?.asOf ?? 0, revision ?? 0)
      };
      this.#ownSharingClick = { userId, click, kept: false };
      this.#saveSharingClick(userId, click);
    }
    this.#currentSettings = settings;
  }

  /** Makes a click from before any account was known here one for `userId`. */
  #claimSharingClick(userId: string): void {
    const click = this.#sharingClick(null);
    if (!click) return;
    const known = this.#sharingClick(userId);
    if (this.#ownSharingClick?.click.id === click.id)
      this.#ownSharingClick.userId = userId;
    // Beside one already for the account, only an "off" is sure to be safe.
    if (!known || (known.id !== click.id && !click.on))
      this.#saveSharingClick(userId, click);
    this.#options.sharingClicks?.save(null, null);
  }

  /**
   * Settles an "on" the account, just read at `revision`, has or may have
   * undone. An "off" is settled by the answer to a save only.
   */
  #settleSharingClick(userId: string, enabled: boolean, revision: number) {
    const click = this.#sharingClick(userId);
    if (!click || click.settled) return;
    const settled =
      click.on &&
      (enabled
        ? revision >= click.asOf
        : // A save that landed left the revision after the one it named. Past
          // that, "on" may have been saved and been turned off since.
          click.sent.some((named) => revision > named + 1));
    this.#saveSharingClick(userId, {
      ...click,
      settled,
      sent: click.sent.filter((named) => named >= revision),
      asOf: settled ? revision : click.asOf
    });
  }

  /**
   * `settings` with the sharing switch as the newest click leaves it: never
   * on over an account that has it off without proof. `held` is what the
   * account has at `revision`; null when it has nothing.
   */
  #followSharingClick(
    settings: AppSettings,
    userId: string | null,
    held: AppSettings | null,
    revision: number
  ): AppSettings {
    const enabled = settings.collaboration.enabled === true;
    const shared = held?.collaboration.enabled === true;
    const click = this.#sharingClick(userId);
    const known = click !== null && revision >= click.asOf;
    let on: boolean;
    if (!held) on = enabled && click?.on !== false;
    else if (!click || click.settled) on = shared && (known || enabled);
    else
      on =
        click.on &&
        (shared
          ? known || enabled
          : enabled &&
            (revision <= click.asOf ||
              this.#storedSharingClick(userId)?.id === click.id));
    return on === settings.collaboration.enabled
      ? settings
      : withSharing(settings, on);
  }

  /** The same for every edit here not saved yet, over the present base. */
  #followSharingClicks(): void {
    const { userId, revision, settings: held } = this.#base;
    const shown = this.#currentSettings;
    this.rebaseUnsent((settings) =>
      this.#followSharingClick(
        settings,
        userId,
        revision ? held : null,
        revision ?? 0
      )
    );
    if (this.#currentSettings !== shown)
      this.#options.onSettings?.(this.#currentSettings);
  }

  /**
   * Makes `account` the base (null: it stays), and queues this device's
   * settings when they differ from it, when the account may hold none, or
   * when asked to (`save`).
   */
  #take(
    userId: string,
    account: AccountSettingsRead | null,
    save = false
  ): void {
    this.#clearTimer();
    const foreign = account !== null && this.#rebaseOnto(userId, account);
    if (!account) this.#followSharingClicks();
    const click = this.#sharingClick();
    const settled =
      foreign ||
      (!save &&
        account?.synced !== false &&
        // What an unanswered save sent may be what the account holds.
        !this.#base.sent &&
        // Nor may it have an "off" chosen here, or be as old as this.
        (!click ||
          ((click.settled || click.on) &&
            click.asOf <= (this.#base.revision ?? 0))) &&
        sameSettings(this.#currentSettings, this.#base.settings));
    if (settled) {
      const waited = this.#pending !== null;
      this.#pending = null;
      this.#syncedRevision = this.#base.revision;
      if (waited && this.#session && this.#base.revision !== null)
        this.#options.onStatus?.({
          state: 'saved',
          revision: this.#base.revision
        });
    } else {
      this.#pending = {
        settings: this.#currentSettings,
        editEpoch: ++this.#editEpoch,
        userId
      };
      this.#syncedRevision = null;
    }
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    this.#keepLocal(this.#currentSettings);
  }

  /**
   * Makes what `account` holds the base, and moves every setting not
   * changed on this device to it. Returns whether the settings here were
   * another account's, in which case all of them moved.
   */
  #rebaseOnto(userId: string, account: AccountSettingsRead): boolean {
    const base = this.#base;
    // Settings the person has changed from these are edits whatever the base
    // says: it only guesses which stored settings are, or a save it does not
    // know the answer of may have landed.
    const since =
      base.revision === null ? this.#initialSettings : (base.sent ?? null);
    const foreign = base.userId !== null && base.userId !== userId;
    const held = heldSettings(
      account,
      foreign ? defaultAppSettings() : base.settings
    );
    const holdsNone = !account.synced || account.revision === 0;
    if (base.userId === null) this.#claimSharingClick(userId);
    if (!foreign && !holdsNone)
      this.#settleSharingClick(
        userId,
        held.collaboration.enabled,
        account.revision
      );
    const rebase = (settings: AppSettings): AppSettings => {
      if (foreign) return held;
      if (holdsNone) return this.#followSharingClick(settings, userId, null, 0);
      const merged = mergeSettingsOntoAccount(base.settings, settings, held);
      const next = this.#followSharingClick(
        since ? mergeSettingsOntoAccount(since, settings, merged) : merged,
        userId,
        held,
        account.revision
      );
      return sameSettings(next, settings) ? settings : next;
    };
    const shown = this.#currentSettings;
    this.rebaseUnsent(rebase);
    this.#base = {
      userId,
      revision: account.revision,
      settings: held,
      ...(account.sealedSettings ? { sealed: true } : {}),
      // Read before that save landed, if it did. What it left as it was
      // follows the account, so it never reads as an edit.
      ...(!foreign && base.sent && account.revision === base.revision
        ? { sent: mergeSettingsOntoAccount(base.settings, base.sent, held) }
        : {})
    };
    accountSettingsAdopted(userId, account);
    if (this.#currentSettings !== shown)
      this.#options.onSettings?.(this.#currentSettings);
    return foreign;
  }

  #keepLocal(settings: AppSettings): void {
    this.#options.onLocalSettings?.(settings, this.#syncedRevision, this.#base);
  }

  /** Adopts a server copy that the caller also selected as the device copy. */
  adoptSyncedSettings(
    settings: AppSettings,
    account: AccountSettingsRead
  ): void {
    this.#assertUsable();
    this.#clearTimer();
    this.#currentSettings = settings;
    this.#editEpoch += 1;
    this.#pending = null;
    this.#syncedRevision = account.revision;
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    this.#base = {
      userId: this.#session?.userId ?? this.#base.userId,
      revision: account.revision,
      settings: heldSettings(account, this.#base.settings),
      ...(account.sealedSettings ? { sealed: true } : {})
    };
    if (this.#session) accountSettingsAdopted(this.#session.userId, account);
    if (this.#session) {
      this.#session = {
        userId: this.#session.userId,
        epoch: ++this.#sessionEpoch
      };
    }
    this.#keepLocal(settings);
  }

  /**
   * Rewrites every save not yet answered — the pending edit, the one in
   * flight and any queued behind it — with `rebase`. A save that merged onto
   * the account's sealed settings answers with settings the page then
   * shows; a snapshot taken before that answer would otherwise send the
   * device's values for fields the merge took from the account.
   */
  rebaseUnsent(rebase: (settings: AppSettings) => AppSettings): void {
    this.#assertUsable();
    for (const save of this.#queued) save.settings = rebase(save.settings);
    if (this.#pending) this.#pending.settings = rebase(this.#pending.settings);
    this.#currentSettings = rebase(this.#currentSettings);
  }

  /** Invalidates every outstanding response, including one for the same user. */
  endSession(): void {
    this.#clearTimer();
    const previousUserId = this.#session?.userId ?? null;
    this.#sessionEpoch += 1;
    this.#session = null;
    if (this.#syncedRevision === null && !this.#pending) {
      this.#pending = {
        settings: this.#currentSettings,
        editEpoch: this.#editEpoch,
        userId: previousUserId
      };
    }
  }

  schedule(settings: AppSettings, delay = this.#autosaveDelayMs): void {
    this.#assertUsable();
    this.noteEdit(settings);
    this.#editEpoch += 1;
    this.#syncedRevision = null;
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    this.#pending = {
      settings,
      editEpoch: this.#editEpoch,
      userId: this.#session?.userId ?? null
    };
    this.#keepLocal(settings);
    this.#clearTimer();

    if (!this.#session) {
      return;
    }
    if (!this.#connectivity.isOnline()) {
      this.#options.onStatus?.({ state: 'offline' });
      return;
    }
    this.#options.onStatus?.({ state: 'pending' });
    this.#armTimer(delay);
  }

  async flush(): Promise<AppSettingsResponse | null> {
    this.#assertUsable();
    this.#clearTimer();
    const next = this.#pending;
    if (!next) {
      const result = await this.#queue;
      return result.state === 'saved' ? result.response : null;
    }
    if (!this.#session || !this.#connectivity.isOnline()) {
      return null;
    }

    const sessionEpoch = this.#session.epoch;
    this.#pending = null;
    this.#queued.add(next);
    const savePromise = this.#queue.then(
      () => this.#persist(next, sessionEpoch),
      () => this.#persist(next, sessionEpoch)
    );
    this.#queue = savePromise;
    this.#savesInFlight += 1;
    let result: SaveResult;
    try {
      result = await savePromise;
    } finally {
      this.#savesInFlight -= 1;
    }
    this.#afterSave(next, result);
    return result.state === 'saved' ? result.response : null;
  }

  /**
   * Drains edits made before or during an in-flight request. A failed/offline
   * drain rejects so a logout caller cannot silently discard a device change.
   */
  async flushPending(): Promise<AppSettingsResponse | null> {
    this.#assertUsable();
    let latest: AppSettingsResponse | null = null;
    while (true) {
      const response = await this.flush();
      latest = response ?? latest;
      await this.#queue;
      if (!this.#pending) {
        return latest;
      }
      if (!this.#session) {
        throw new Error('Cloud settings cannot be flushed without a session.');
      }
      if (!this.#connectivity.isOnline()) {
        throw new Error('Cloud settings cannot be flushed while offline.');
      }
      if (this.#lastFailedEditEpoch === this.#pending.editEpoch) {
        // Not an outage: the account took what it could and the rest is
        // on this device, where sign-out leaves it. Waiting would never
        // end (a read-only device, or one that cannot open the account's
        // record).
        if (this.#lastFailureKeptOnDevice) return latest;
        throw new Error(
          'Cloud settings could not be saved. The device copy remains pending.'
        );
      }
      this.#clearTimer();
    }
  }

  async whenIdle(): Promise<void> {
    await this.#queue;
  }

  /**
   * Profile erasure removes cloud preferences, so uploading them is neither
   * necessary nor always possible on a locked device. Keep the device copy
   * dirty, invalidate outstanding responses and drain writes before erasing.
   * The action ends the session on success. Otherwise restore only this same
   * session, never one that signed out or switched accounts during the action.
   */
  async withProfileErasure<T>(erase: () => Promise<T>): Promise<T> {
    this.#assertUsable();
    const session = this.#session;
    this.endSession();
    const epoch = this.#sessionEpoch;
    try {
      await this.whenIdle();
      return await erase();
    } finally {
      if (session && this.#sessionEpoch === epoch && this.#session === null) {
        this.#connect(session.userId);
      }
    }
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#clearTimer();
    this.#unsubscribeConnectivity();
    this.#sessionEpoch += 1;
    this.#session = null;
  }

  /**
   * Sends `next` over the account as the base has it, and notes how the
   * newest sharing click fared.
   */
  async #send(next: PendingSave): Promise<AppSettingsResponse> {
    const click = this.#sharingClick();
    const expectedRevision = this.#base.revision ?? 0;
    if (click && !click.settled)
      this.#saveSharingClick(next.userId, {
        ...click,
        sent: [...click.sent, expectedRevision]
      });
    // After that write, which shows whether storage can be relied on.
    this.#followSharingClicks();
    /** `revision` is what the save left; null when it was refused. */
    const answered = (revision: number | null) => {
      const newest = this.#sharingClick(next.userId);
      if (!newest) return;
      const { id, on, sent, settled } = newest;
      const refused = sent.indexOf(expectedRevision);
      this.#saveSharingClick(
        next.userId,
        revision === null
          ? { ...newest, sent: sent.filter((_, index) => index !== refused) }
          : {
              ...newest,
              settled:
                settled ||
                (id === click?.id && on === sending.collaboration.enabled),
              sent: sent.filter((named) => named >= revision),
              asOf: revision
            }
      );
    };
    const sending = next.settings;
    const { settings, sent = settings } = this.#base;
    // Kept before the answer: a reload may come first.
    this.#base = {
      ...this.#base,
      sent: mergeSettingsOntoAccount(settings, next.settings, sent)
    };
    this.#keepLocal(this.#currentSettings);
    try {
      const response = await this.#options.api.updateSettings({
        settings: sending,
        expectedRevision,
        ...(this.#base.sealed ? { base: this.#base.settings } : {})
      });
      answered(response.revision);
      return response;
    } catch (error) {
      if (error instanceof SettingsSealDeferredError)
        answered(error.savedRevision);
      else if (this.#isConflict(error)) answered(null);
      throw error;
    }
  }

  async #persist(next: PendingSave, sessionEpoch: number): Promise<SaveResult> {
    if (!this.#isActiveSession(sessionEpoch, next.userId)) {
      this.#queued.delete(next);
      return { state: 'stale' };
    }
    const { userId } = this.#session!;

    try {
      let response: AppSettingsResponse;
      try {
        response = await this.#send(next);
      } catch (error) {
        if (!this.#isConflict(error)) {
          throw error;
        }
        const currentAccount = await this.#options.api.getSettings();
        if (!this.#isActiveSession(sessionEpoch, next.userId)) {
          return { state: 'stale' };
        }
        if (
          currentAccount.userId !== undefined &&
          currentAccount.userId !== userId
        ) {
          // Another tab signed in to another account.
          throw new Error(
            'The signed-in account changed. Reload to save your settings.',
            { cause: error }
          );
        }
        this.#options.onAccountSettings?.(currentAccount);
        this.#rebaseOnto(userId, currentAccount);
        response = await this.#send(next);
      }

      if (!this.#isActiveSession(sessionEpoch, next.userId)) {
        return { state: 'stale' };
      }
      this.#base = {
        userId,
        revision: response.revision,
        // A sealed save may have merged what another device sealed.
        settings: response.sealedSettings ? response.settings : next.settings,
        ...(response.sealedSettings ? { sealed: true } : {})
      };
      this.#options.onAccountSettings?.(response);
      const shown = this.#currentSettings;
      this.#followSharingClicks();
      // Another tab turned sharing off while this save was on its way.
      if (this.#currentSettings !== shown)
        this.schedule(this.#currentSettings, 0);
      return { state: 'saved', response };
    } catch (error) {
      if (!this.#isActiveSession(sessionEpoch, next.userId)) {
        return { state: 'stale' };
      }
      if (
        error instanceof SettingsSealDeferredError &&
        error.savedRevision !== null
      ) {
        // The readable part is the account's now, the sharing switch with
        // it: left out of the base, it would be sent again as an edit over
        // what another device saves next.
        this.#base = {
          ...this.#base,
          revision: error.savedRevision,
          settings: withAccountServerSettings(
            this.#base.settings,
            next.settings
          ),
          sent: undefined
        };
      }
      if (next.editEpoch === this.#editEpoch && !this.#pending) {
        this.#pending = next;
        this.#automaticRetries += 1;
        this.#lastFailedEditEpoch = next.editEpoch;
        this.#lastFailureKeptOnDevice = this.#isKeptOnDevice(error);
      }
      this.#syncedRevision = null;
      this.#keepLocal(this.#currentSettings);
      this.#options.onStatus?.({ state: 'error', error });
      return { state: 'failed' };
    } finally {
      this.#queued.delete(next);
    }
  }

  #afterSave(next: PendingSave, result: SaveResult): void {
    if (result.state === 'saved') {
      this.#automaticRetries = 0;
      this.#lastFailedEditEpoch = null;
      if (next.editEpoch === this.#editEpoch && !this.#pending) {
        this.#syncedRevision = result.response.revision;
        this.#keepLocal(next.settings);
        this.#options.onStatus?.({
          state: 'saved',
          revision: result.response.revision
        });
      } else {
        // A newer edit waits, over what the account now holds.
        this.#keepLocal(this.#currentSettings);
      }
      return;
    }

    if (
      result.state === 'failed' &&
      this.#pending &&
      this.#connectivity.isOnline() &&
      this.#automaticRetries <= this.#maxAutomaticRetries
    ) {
      this.#armTimer(this.#retryDelayMs);
    }
  }

  #handleConnectivityChange(online: boolean): void {
    if (this.#disposed) {
      return;
    }
    this.#clearTimer();
    if (!online) {
      if (this.#pending || this.#syncedRevision === null) {
        this.#options.onStatus?.({ state: 'offline' });
      }
      return;
    }
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    if (this.#pending && this.#session) {
      this.#options.onStatus?.({ state: 'pending' });
      this.#armTimer(0);
    }
  }

  #isActiveSession(epoch: number, userId: string | null): boolean {
    return (
      this.#session !== null &&
      this.#session.epoch === epoch &&
      this.#session.userId === userId
    );
  }

  #armTimer(delay: number): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, delay);
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  #assertUsable(): void {
    if (this.#disposed) {
      throw new Error('Cloud settings autosave has been disposed.');
    }
  }
}

export interface RouteMismatchRefreshOptions {
  controller: CloudSettingsAutosave | null;
  getSettings(): Promise<AppSettingsResponse>;
  /** False once the session the refusal came from has ended or switched. */
  isCurrent(): boolean;
  /** Shows the account's copy (its route, credential and revision). */
  showAccount(account: AppSettingsResponse): void;
  /** Takes the account's copy as this device's settings. */
  adoptSettings(settings: AppSettings): void;
}

/**
 * The refresh after the Worker refused a proposal's route
 * (`ASSISTANT_ROUTE_MISMATCH`): once a save in flight has settled, reads
 * the account's settings again and takes them as this device's copy only
 * when the autosave holds nothing unsaved and the copy is not older than
 * its last save ({@link CloudSettingsAutosave.canAdoptServerCopy}). An
 * edit queued, in flight or failed is never overwritten, and its save
 * keeps its own completion: its error, retry and conflict merge (review
 * round 7).
 */
export async function refreshSettingsAfterRouteMismatch(
  options: RouteMismatchRefreshOptions
): Promise<void> {
  const { controller } = options;
  await controller?.whenIdle();
  let remote: AppSettingsResponse;
  try {
    remote = await options.getSettings();
  } catch {
    return;
  }
  if (!options.isCurrent()) return;
  // A save that landed during the read already showed a newer copy.
  const saved = controller?.syncedRevision ?? null;
  if (saved === null || remote.revision >= saved) options.showAccount(remote);
  if (remote.synced && controller?.canAdoptServerCopy(remote)) {
    options.adoptSettings(remote.settings);
    controller.adoptSyncedSettings(remote.settings, remote);
  }
}
