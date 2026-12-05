import type {
  AppSettings,
  AppSettingsResponse,
  UpdateAppSettingsRequest
} from '@openzcad/shared';
import {
  accountSettingsAdopted,
  ApiError,
  SETTINGS_SEAL_DEFERRED_CODE
} from './api';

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
  api: {
    getSettings(): Promise<AppSettingsResponse>;
    updateSettings(
      request: UpdateAppSettingsRequest
    ): Promise<AppSettingsResponse>;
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
    syncedRevision: number | null
  ) => void;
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
  account: AppSettingsResponse;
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
 * Serializes and coalesces cloud settings writes while keeping the device copy
 * authoritative until the server acknowledges the latest edit.
 *
 * `connectSession` deliberately creates a fresh epoch on every call. Call it
 * only at an authentication boundary; use `updateAccountSettings` when another
 * account operation merely returns fresher metadata for the same session.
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
  #pending: PendingSave | null = null;
  /** Saves taken off `#pending` and queued behind another, not yet sent. */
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
    this.#syncedRevision = options.initialSyncedRevision;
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

  connectSession(userId: string, account: AppSettingsResponse): void {
    this.#assertUsable();
    const epoch = ++this.#sessionEpoch;
    if (this.#pending?.userId && this.#pending.userId !== userId) {
      // Never carry one account's queued write into another account. The local
      // copy remains dirty and continues to be the device source of truth.
      this.#pending = null;
    } else if (this.#pending) {
      this.#pending.userId = userId;
    }
    this.#session = { userId, epoch, account };
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    // An edit queued before the session (made signed out, say) is said as
    // it is: saving, or paused offline, never as synced.
    if (this.#pending && this.#connectivity.isOnline()) {
      this.#options.onStatus?.({ state: 'pending' });
      this.#armTimer(0);
    } else if (this.#pending) {
      this.#options.onStatus?.({ state: 'offline' });
    }
  }

  updateAccountSettings(account: AppSettingsResponse): void {
    if (this.#session) {
      this.#session.account = account;
    }
  }

  /** Adopts a server copy that the caller also selected as the device copy. */
  adoptSyncedSettings(
    settings: AppSettings,
    account: AppSettingsResponse
  ): void {
    this.#assertUsable();
    this.#clearTimer();
    this.#currentSettings = settings;
    this.#editEpoch += 1;
    this.#pending = null;
    this.#syncedRevision = account.revision;
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    if (this.#session) accountSettingsAdopted(this.#session.userId, account);
    if (this.#session) {
      this.#session = {
        userId: this.#session.userId,
        epoch: ++this.#sessionEpoch,
        account
      };
    }
    this.#options.onLocalSettings?.(settings, account.revision);
  }

  /**
   * Rewrites every save not yet sent — the pending edit and any queued
   * behind the request in flight — with `rebase`. A save that merged onto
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
    this.#currentSettings = settings;
    this.#editEpoch += 1;
    this.#syncedRevision = null;
    this.#automaticRetries = 0;
    this.#lastFailedEditEpoch = null;
    this.#pending = {
      settings,
      editEpoch: this.#editEpoch,
      userId: this.#session?.userId ?? null
    };
    this.#options.onLocalSettings?.(settings, null);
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
        this.connectSession(session.userId, session.account);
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

  async #persist(next: PendingSave, sessionEpoch: number): Promise<SaveResult> {
    this.#queued.delete(next);
    if (!this.#isActiveSession(sessionEpoch, next.userId)) {
      return { state: 'stale' };
    }

    try {
      let session = this.#session!;
      let response: AppSettingsResponse;
      try {
        response = await this.#options.api.updateSettings({
          settings: next.settings,
          expectedRevision: session.account.revision
        });
      } catch (error) {
        if (!this.#isConflict(error)) {
          throw error;
        }
        const currentAccount = await this.#options.api.getSettings();
        if (!this.#isActiveSession(sessionEpoch, next.userId)) {
          return { state: 'stale' };
        }
        session = this.#session!;
        session.account = currentAccount;
        this.#options.onAccountSettings?.(currentAccount);
        response = await this.#options.api.updateSettings({
          settings: next.settings,
          expectedRevision: currentAccount.revision
        });
      }

      if (!this.#isActiveSession(sessionEpoch, next.userId)) {
        return { state: 'stale' };
      }
      this.#session!.account = response;
      this.#options.onAccountSettings?.(response);
      return { state: 'saved', response };
    } catch (error) {
      if (!this.#isActiveSession(sessionEpoch, next.userId)) {
        return { state: 'stale' };
      }
      if (next.editEpoch === this.#editEpoch && !this.#pending) {
        this.#pending = next;
        this.#automaticRetries += 1;
        this.#lastFailedEditEpoch = next.editEpoch;
        this.#lastFailureKeptOnDevice = this.#isKeptOnDevice(error);
      }
      this.#syncedRevision = null;
      this.#options.onLocalSettings?.(this.#currentSettings, null);
      this.#options.onStatus?.({ state: 'error', error });
      return { state: 'failed' };
    }
  }

  #afterSave(next: PendingSave, result: SaveResult): void {
    if (result.state === 'saved') {
      this.#automaticRetries = 0;
      this.#lastFailedEditEpoch = null;
      if (next.editEpoch === this.#editEpoch && !this.#pending) {
        this.#syncedRevision = result.response.revision;
        this.#options.onLocalSettings?.(
          next.settings,
          result.response.revision
        );
        this.#options.onStatus?.({
          state: 'saved',
          revision: result.response.revision
        });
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
