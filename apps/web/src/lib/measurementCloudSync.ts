import {
  measurementRecordContentKey,
  type StoredMeasurementRecord
} from './measurementRecord';
export { measurementRecordContentKey } from './measurementRecord';
import { desktopFetch } from './desktopBridge';
import { projectRequest } from './projectWriteGate';
import { isEncryptedProject } from './api';

export interface ProjectMeasurementSnapshot {
  revision: number;
  record: StoredMeasurementRecord | null;
}

export interface ProjectMeasurementCloudApi {
  loadProjectMeasurements(
    projectId: string
  ): Promise<ProjectMeasurementSnapshot>;
  saveProjectMeasurements(input: {
    projectId: string;
    expectedRevision: number;
    record: StoredMeasurementRecord;
  }): Promise<ProjectMeasurementSnapshot>;
}

export interface ProjectMeasurementSyncResult extends ProjectMeasurementSnapshot {
  source: 'local' | 'cloud' | 'none';
}

export interface ProjectMeasurementWatchOptions {
  api: ProjectMeasurementCloudApi;
  projectId: string;
  loadLocal(): Promise<StoredMeasurementRecord | null>;
  /**
   * Writes a list edited here, or with `known` any other record
   * (`measurementRecordAfterWrite`). Resolves false when the device holds
   * another record afterwards.
   */
  saveLocal(
    record: StoredMeasurementRecord,
    known?: StoredMeasurementRecord
  ): Promise<unknown>;
  /** Returns false when the shown list did not take the result. */
  onResult(result: ProjectMeasurementSyncResult): unknown;
}

export interface ProjectMeasurementWatcher {
  /**
   * Sends an edit until the account has answered it. A display change on an
   * empty list names the record it was made `from`: it is sent once, and only
   * while the account still holds that record.
   */
  push(record: StoredMeasurementRecord, from?: StoredMeasurementRecord): void;
  stop(): void;
}

/** Where a display change on an empty list came from. */
export interface MeasurementDisplaySource {
  record: StoredMeasurementRecord;
  /** The account revision holding that record, once known. */
  revision?: number;
  /** Written on its own over that revision; the answer may have been lost. */
  sent?: boolean;
}

const MAX_CONFLICT_RETRIES = 3;

/** A record's date and content, to tell whether two are the same one. */
export function measurementRecordId(record: StoredMeasurementRecord): string {
  return `${Date.parse(record.updatedAt)} ${measurementRecordContentKey(record)}`;
}

async function requestProjectMeasurements<T>(
  input: RequestInfo,
  init?: RequestInit
): Promise<T> {
  const response = await desktopFetch(input, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    let code: string | undefined;
    try {
      const payload = JSON.parse(text) as Record<string, unknown>;
      if (typeof payload.error === 'string') message = payload.error;
      if (typeof payload.code === 'string') code = payload.code;
    } catch {
      // Keep a plain-text refusal useful when the endpoint has no JSON body.
    }
    throw Object.assign(
      new Error(message || `${response.status} ${response.statusText}`),
      { code }
    );
  }
  return (await response.json()) as T;
}

/**
 * An encrypted project's measurements travel as signed, encrypted envelopes
 * (ADR-024 Phase 4, slice 4-7), through the page's encrypted store, which
 * loads with the first encrypted project.
 */
const encryptedMeasurements = async () =>
  (await import('./e2ee/encryptedProjects')).encryptedMeasurements();

/** Kept in the lazy workspace path so cloud measurement code stays off startup. */
export const projectMeasurementCloudApi: ProjectMeasurementCloudApi = {
  loadProjectMeasurements: async (projectId) =>
    isEncryptedProject(projectId)
      ? (await encryptedMeasurements()).loadProjectMeasurements(projectId)
      : requestProjectMeasurements<ProjectMeasurementSnapshot>(
          `/api/projects/${encodeURIComponent(projectId)}/measurements`
        ),
  saveProjectMeasurements: async ({ projectId, expectedRevision, record }) =>
    isEncryptedProject(projectId)
      ? (await encryptedMeasurements()).saveProjectMeasurements({
          projectId,
          expectedRevision,
          record
        })
      : requestProjectMeasurements<ProjectMeasurementSnapshot>(
          `/api/projects/${encodeURIComponent(projectId)}/measurements`,
          // Checked again at its send: refused if pinned meanwhile.
          projectRequest(
            { projectId, payload: 'plaintext' },
            {
              method: 'PUT',
              body: JSON.stringify({ expectedRevision, record })
            }
          )
        )
};

/**
 * Reconciles one device snapshot with the account without involving CAD history.
 *
 * The server revision prevents a stale read from overwriting a newer write. If
 * two devices changed the annotation list independently, `updatedAt` is the
 * explicit whole-list last-writer decision; equal timestamps prefer the cloud
 * copy so an ambiguous device never overwrites account data. A display change
 * on an empty list keeps the list's date, so it is written on such a tie, but
 * only over the account revision it came from (`source`).
 *
 * Equal content is nothing to send, but not the same record: the result then
 * carries whichever of the two is dated later.
 */
export async function syncProjectMeasurements(
  api: ProjectMeasurementCloudApi,
  projectId: string,
  local: StoredMeasurementRecord | null,
  source?: MeasurementDisplaySource
): Promise<ProjectMeasurementSyncResult> {
  let remote = await api.loadProjectMeasurements(projectId);
  for (let attempt = 0; ; attempt += 1) {
    if (!local) {
      return {
        ...remote,
        source: remote.record ? 'cloud' : 'none'
      };
    }
    const { record, revision } = remote;
    const older =
      record !== null &&
      Date.parse(local.updatedAt) < Date.parse(record.updatedAt);
    if (
      record &&
      measurementRecordContentKey(local) === measurementRecordContentKey(record)
    ) {
      if (source) source.revision = revision;
      return { revision, record: older ? record : local, source: 'cloud' };
    }
    const tied =
      record !== null &&
      Date.parse(local.updatedAt) === Date.parse(record.updatedAt);
    const fromHere =
      source &&
      !record?.measurements.length &&
      (source.revision === undefined
        ? record &&
          measurementRecordId(record) === measurementRecordId(source.record)
        : revision === source.revision);
    if (older || (tied && !fromHere)) {
      return { ...remote, source: 'cloud' };
    }
    // Compare the final read too. If the device still wins, leave it intact
    // and let the watcher retry instead of installing the older account list.
    if (attempt >= MAX_CONFLICT_RETRIES)
      throw new Error('The account kept changing the project measurements.');
    if (source) {
      source.revision = revision;
      source.sent = tied;
    }
    try {
      const saved = await api.saveProjectMeasurements({
        projectId,
        expectedRevision: revision,
        record: local
      });
      if (source) source.revision = saved.revision;
      return { ...saved, source: 'local' };
    } catch (error) {
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 'MEASUREMENT_REVISION_CONFLICT'
      ) {
        throw error;
      }
      remote = await api.loadProjectMeasurements(projectId);
    }
  }
}

/** How often an open, visible workspace re-reads the account's measurements. */
export const MEASUREMENT_POLL_INTERVAL_MS = 60_000;

/**
 * Starts retryable cloud reconciliation while IndexedDB stays authoritative
 * offline. A hidden tab does not poll the account: the interval, focus and
 * online retries skip while `document.visibilityState` is `hidden`, and the
 * tab checks once when it becomes visible again. A device edit (`push`) is
 * written straight away whatever the visibility, and until one reaches the
 * account the retries keep trying it in a hidden tab too.
 */
export function watchProjectMeasurements({
  api,
  projectId,
  loadLocal,
  saveLocal,
  onResult
}: ProjectMeasurementWatchOptions): ProjectMeasurementWatcher {
  let cancelled = false;
  let syncing = false;
  // The device edit still to be stored or, for a display change on an empty
  // list, to be answered. A stored list needs no more care: the device never
  // goes back to an older one, so retries send what the device holds.
  let edit:
    | { record: StoredMeasurementRecord; source?: MeasurementDisplaySource }
    | undefined;
  // The account revision the shown list was last reconciled with.
  let revision: number | undefined;
  // The device just refused an answer. Only one refusal is retried at once.
  let refused = false;
  let editEpoch = 0;
  // A device edit the account has not yet accepted (the push failed or is
  // still in flight). Retries try it even from a hidden tab.
  let unsynced = false;
  // A sync asked for while another was in flight. The running one may carry
  // a snapshot older than the request (an edit, or the visible-again check),
  // so it runs once more afterwards.
  let rerun = false;
  const sync = async () => {
    if (cancelled) return;
    if (syncing) {
      rerun = true;
      return;
    }
    rerun = false;
    syncing = true;
    const startedAt = editEpoch;
    const sent = edit;
    const source = sent?.source;
    if (source) source.sent = false;
    try {
      let local = sent?.record ?? null;
      let stored = false;
      if (sent) {
        try {
          // Refused when another tab stored a list that outranks it.
          if ((await saveLocal(sent.record, source?.record)) === false)
            local = null;
          stored = true;
          if (!source && edit === sent) edit = undefined;
        } catch {
          // The account can still take what this device cannot store.
        }
      }
      local ??= await loadLocal();
      const result = await syncProjectMeasurements(
        api,
        projectId,
        local,
        source
      );
      if (cancelled || startedAt !== editEpoch) return;
      if (
        result.source === 'cloud' &&
        result.record &&
        result.record !== local &&
        (await saveLocal(result.record, local ?? result.record)) === false
      ) {
        // Another tab stored a later list meanwhile: reconcile that one.
        if (!refused) rerun = true;
        refused = !refused;
        return;
      }
      refused = false;
      // A later edit is stored and sent by the next run.
      if (cancelled || startedAt !== editEpoch) return;
      unsynced = false;
      if (stored) edit = undefined;
      if (onResult(result) !== false) revision = result.revision;
    } catch {
      // Its answer is lost, so the account may have taken it, and another
      // device may have changed it since. The next read decides.
      if (source?.sent && edit === sent) edit = undefined;
      // The device copy is usable; focus, online, and the poll retry cloud.
      // It may hold an edit the account never took (one restored from
      // IndexedDB after a reload, say), so retry from a hidden tab too until
      // a reconciliation succeeds.
      unsynced = true;
    } finally {
      syncing = false;
      if (rerun) void sync();
    }
  };
  const retry = () => {
    if (document.visibilityState === 'hidden' && !unsynced) return;
    void sync();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') retry();
  };
  void sync();
  const interval = window.setInterval(retry, MEASUREMENT_POLL_INTERVAL_MS);
  window.addEventListener('focus', retry);
  window.addEventListener('online', retry);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return {
    push: (record, from) => {
      // The account holds an edited list at another revision.
      if (!from) revision = undefined;
      edit = {
        record,
        // A second change before the first is answered shares its source.
        source: from && (edit?.source ?? { record: from, revision })
      };
      editEpoch += 1;
      unsynced = true;
      void sync();
    },
    stop: () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

export interface AccountCopyMeasurementOptions {
  api: ProjectMeasurementCloudApi;
  sourceProjectId: string;
  copyProjectId: string;
  /** Copies this device's source record to the copy; whether there was one. */
  copyLocal(sourceProjectId: string, copyProjectId: string): Promise<boolean>;
  loadLocal(projectId: string): Promise<StoredMeasurementRecord | null>;
  saveLocal(
    record: StoredMeasurementRecord,
    known?: StoredMeasurementRecord
  ): Promise<unknown>;
  now?: () => string;
}

/**
 * Where an account copy's kept measurements ended up: `none` when the source
 * had none, `account` when the copy's account record holds them, and
 * `device` when only this device does (seeding the account failed).
 */
export type AccountCopyMeasurementResult = 'none' | 'account' | 'device';

/**
 * Writes `record` as the account's measurement record for its project only
 * when the account holds none: a compare-and-set on the revision the read
 * saw, so a record another device created meanwhile is never replaced.
 * Resolves the record the account ends up holding.
 */
async function createProjectMeasurementsIfAbsent(
  api: ProjectMeasurementCloudApi,
  record: StoredMeasurementRecord
): Promise<StoredMeasurementRecord> {
  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await api.loadProjectMeasurements(record.projectId);
    if (remote.record) return remote.record;
    try {
      const saved = await api.saveProjectMeasurements({
        projectId: record.projectId,
        expectedRevision: remote.revision,
        record
      });
      return saved.record ?? record;
    } catch (error) {
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 'MEASUREMENT_REVISION_CONFLICT'
      ) {
        throw error;
      }
      // Someone wrote the copy's record first: the next read adopts it.
    }
  }
  const settled = await api.loadProjectMeasurements(record.projectId);
  if (settled.record) return settled.record;
  throw new Error("The account kept changing the copy's measurements.");
}

/**
 * #2363, #2433: gives an account copy its source's kept measurements, on
 * this device and in the account, before the copy is reported ready.
 *
 * This device's source record first; the account's when this device has
 * none. The account record is then seeded through the copy's own route (an
 * encrypted copy's is the encrypted store), so another device opening the
 * copy reads the copied list. The seed only ever CREATES that record: the
 * copy is in the account before it is seeded, so another device may open it
 * and keep a reading first, and the seed's later timestamp would win the
 * whole-list reconciliation and replace that reading. A record the account
 * already holds for the copy wins, and this device takes it.
 *
 * Rejects when the copy could not be given them at all.
 */
export async function copyMeasurementsToAccountCopy({
  api,
  sourceProjectId,
  copyProjectId,
  copyLocal,
  loadLocal,
  saveLocal,
  now = () => new Date().toISOString()
}: AccountCopyMeasurementOptions): Promise<AccountCopyMeasurementResult> {
  if (!(await copyLocal(sourceProjectId, copyProjectId))) {
    const { record } = await api.loadProjectMeasurements(sourceProjectId);
    if (!record) return 'none';
    await saveLocal({ ...record, projectId: copyProjectId, updatedAt: now() });
  }
  try {
    const seeded = await loadLocal(copyProjectId);
    if (!seeded) return 'none';
    const held = await createProjectMeasurementsIfAbsent(api, seeded);
    if (
      measurementRecordContentKey(held) !== measurementRecordContentKey(seeded)
    )
      await saveLocal(held, seeded);
    return 'account';
  } catch {
    return 'device';
  }
}
