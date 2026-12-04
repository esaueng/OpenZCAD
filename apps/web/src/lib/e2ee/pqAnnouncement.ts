import type { AccountView, E2eeContext } from './accountKeys';
import { isPqSwitchedAccount } from './pqFloorMarker';

/** Announcements started this page session, by user, device and identity. */
const started = new Set<string>();

/**
 * Stage (a) of ADR-024's migration, in passing: once the account's keys
 * load on a certified, unlocked device, make sure the device has its
 * ML-KEM-768 and ML-DSA-65 keys and that their announcement, signed by its
 * ECDSA key, is stored (`ensurePqDeviceKeys`). Best effort and idempotent:
 * once per device and identity per page session, nothing when
 * `E2EE_PQ_SWITCH_ENABLED` is off (no post-quantum code is loaded then),
 * and a failure is retried on a later load. A switched account has no
 * announcements to make; its devices get PQ keys through approval or
 * their credential instead.
 */
export function announcePqDeviceKeysInPassing(
  ctx: E2eeContext,
  account: AccountView
): void {
  const device = account.device;
  if (!account.unlocked || account.deviceStatus !== 'certified' || !device)
    return;
  const key = `${ctx.userId}:${device.deviceId}:${account.generation}`;
  if (started.has(key)) return;
  started.add(key);
  void (async () => {
    const config = await ctx.api.config();
    if (config.enabled !== true || config.pqSwitchEnabled !== true) return;
    const { ensurePqDeviceKeys } = await import('./pqDeviceKeys');
    await ensurePqDeviceKeys(ctx, account, {
      switched: isPqSwitchedAccount(ctx.userId, account.list)
    });
  })().catch(() => {
    started.delete(key);
  });
}

/** Test hook. */
export function resetPqAnnouncementsForTesting(): void {
  started.clear();
}
