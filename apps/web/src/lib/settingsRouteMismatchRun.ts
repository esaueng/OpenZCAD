import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';
import type { CloudSettingsAutosave } from './cloudSettingsAutosave';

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
 *
 * It loads with the refusal: nothing else reaches it, and it needs the
 * network anyway.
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
