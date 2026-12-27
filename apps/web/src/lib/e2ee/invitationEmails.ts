import type { DeviceKeyStore } from './deviceStore';
import type { InvitationEmail, InvitationStore } from './invitationStore';
import { isCurrentKeySession } from './keySession';

/**
 * Keeps the address of an invitation this browser sent, for the device and
 * the key session that sent it. The request can still be out when the user
 * removes the account's keys, signs out, switches account or erases it, in
 * this tab or another, and its answer must not write the address back.
 *
 * Every removal deletes the device record under the account's device lock,
 * with the addresses. So the save takes that lock and asks for the record:
 * it lands before the removal, which then deletes it, or finds the device
 * gone. Device ids never return, so a device enrolled later does not revive
 * it, while the invitations that device sends are kept as usual. A session
 * that ended with the device kept saves nothing more either.
 */
export function sentInvitationEmails(input: {
  readonly userId: string;
  /** The device that signs the invitations, or null when it cannot. */
  readonly deviceId: string | null;
  /** The key session's revision when the context was opened. */
  readonly revision: number;
  readonly devices: Pick<DeviceKeyStore, 'loadDevice' | 'withDeviceLock'>;
  readonly store: Pick<InvitationStore, 'rememberEmail'>;
}): (entry: InvitationEmail) => Promise<void> {
  const { userId, deviceId, revision, devices, store } = input;
  return async (entry) => {
    if (deviceId === null || !isCurrentKeySession(revision)) return;
    await devices.withDeviceLock(userId, async () => {
      const device = await devices.loadDevice(userId);
      if (device?.deviceId !== deviceId || !isCurrentKeySession(revision))
        return;
      await store.rememberEmail(userId, entry);
    });
  };
}
