/**
 * A **pending** device unlocking after its account switched (ADR-024,
 * Offline and un-upgraded devices): it is listed without post-quantum keys,
 * so K₂ never reaches it by device, and it unlocks by recovery key or a
 * passkey instead.
 *
 * - A migrated credential opens both identity halves and K₂, so this device
 *   upgrades itself in place: a hybrid-signed version 4 entry gives its
 *   listed row its own ML-KEM and ML-DSA keys (`hybridCertification`, not a
 *   second row) and seals K₂ to it by Seal 2.
 * - An un-migrated passkey falls back to the read-only K₁ view, as on a
 *   device that is not listed (`openHistoricalAccount`); the reloaded view
 *   carries `historical`, and upgrading needs a migrated credential.
 *
 * Loaded by `accountKeys.ts` through a dynamic import only, like
 * `pqSwitch.ts`.
 */
import type { Bytes } from '@openzcad/crypto';
import { isPqDeviceListEntry } from '@openzcad/crypto/post-quantum';
import {
  EncryptionFlowError,
  loadEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState,
  type UnlockAuthorization
} from './accountKeys';
import { appendHybridEntry, openCredentialPq } from './pqApprovalPage';
import {
  hybridCertification,
  signHybridCertification
} from './pqDeviceApproval';
import {
  devicePqPublicKeys,
  getOrCreatePqDeviceKeys,
  pqKeysUsableOn
} from './pqDeviceKeys';
import {
  isSwitchedList,
  PqSwitchError,
  type OpenedPqCredential
} from './pqSwitch';

/**
 * Unlocks a certified device of a switched account that cannot open K₂ by
 * device, with `authorization` (`needsPqCredentialUnlock`). A pending
 * device whose keys this page can hold upgrades in place. Any other (a
 * Keychain-backed Mac whose host lacks the post-quantum commands, or a device
 * certified with keys this page cannot open) gets K₂ for this page only,
 * through `remember`, and nothing is written. An un-migrated passkey holds
 * K₁ read-only and throws `HistoricalUnlock`. Runs under the device lock.
 */
export async function unlockSwitchedDevice(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  remember: (accountKey: Bytes) => Promise<void>
): Promise<EncryptionState> {
  const list = account.list;
  const device = account.device;
  const listed =
    device && list.devices.find((d) => d.deviceId === device.deviceId);
  if (!isSwitchedList(list) || !device || !listed) {
    throw new EncryptionFlowError(
      'invalid-request',
      'This device is not listed in a post-quantum account.'
    );
  }
  const stored = await ctx.store.loadDevice(ctx.userId);
  if (stored?.deviceId !== device.deviceId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The device changed in another tab. Refresh and try again.'
    );
  }
  const upgrade =
    (listed as { readonly pq?: unknown }).pq === null &&
    pqKeysUsableOn(stored, ctx);
  // No rollout-flag check: the flag gates starting the switch, and the
  // Worker keeps a switched account's version 4 writes when it closes
  // again (`requirePqSwitchOpen`). Refusing here would strand this device.
  const opened = await openCredentialPq(ctx, account, authorization, {
    historicalFallback: true
  });
  try {
    if (upgrade) return await upgradeInPlace(ctx, account, opened);
    // K₂ for this page only: `remember` checks it against the list's
    // commitment and keeps it until the account locks.
    const accountKey = opened.accountKey.slice();
    try {
      await remember(accountKey);
    } catch (error) {
      accountKey.fill(0);
      throw error;
    }
    return loadEncryption(ctx);
  } finally {
    opened.identityPkcs8.fill(0);
    opened.identityMlDsaSeed.fill(0);
    opened.accountKey.fill(0);
  }
}

async function upgradeInPlace(
  ctx: E2eeContext,
  account: AccountView,
  opened: OpenedPqCredential
): Promise<EncryptionState> {
  const list = account.list;
  const device = account.device!;
  if (!isSwitchedList(list) || !isPqDeviceListEntry(list.head)) {
    throw new PqSwitchError('not-switched', 'The head is not version 4.');
  }
  // The operation's guard reaches every primitive of the preparation too.
  const guard = ctx.assertActive ? { assertActive: ctx.assertActive } : {};
  const own = await getOrCreatePqDeviceKeys(ctx, device, guard);
  const request = {
    deviceId: device.deviceId,
    label: device.label,
    keys: {
      signingKey: device.signingPublicKey,
      unlockKey: device.unlockPublicKey,
      pq: devicePqPublicKeys(own)
    }
  };
  const certification = await hybridCertification(
    list,
    request,
    (ctx.now ?? Date.now)(),
    guard
  );
  // Another tab upgraded it meanwhile: the reload unlocks it by device.
  if (certification.kind === 'certified') return loadEncryption(ctx);
  const { signed, wrapped } = await signHybridCertification(
    ctx.userId,
    request,
    certification.entry,
    {
      ecdsaPrivateKey: opened.identityPrivateKey,
      mlDsaSeed: opened.identityMlDsaSeed,
      // As the signature starts, between its halves and before K₂ is
      // sealed to this device.
      ...(ctx.assertActive ? { assertActive: ctx.assertActive } : {})
    },
    opened.accountKey
  );
  await appendHybridEntry(ctx, {
    generation: account.generation,
    signed,
    wraps: [{ purpose: 'account-key', targetId: device.deviceId, wrapped }],
    records: certification.records,
    pin: list.pin
  });
  return loadEncryption(ctx);
}
