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
import {
  deviceListEntryHash,
  recoveryTarget,
  toBase64Url,
  toHex,
  type UnlockTarget
} from '@openzcad/crypto';
import { isPqDeviceListEntry } from '@openzcad/crypto/post-quantum';
import {
  EncryptionFlowError,
  loadEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState,
  type UnlockAuthorization
} from './accountKeys';
import { HistoricalUnlock } from './historicalAccess';
import { browserPasskeys } from './passkeys';
import {
  hybridCertification,
  signHybridCertification
} from './pqDeviceApproval';
import { devicePqPublicKeys, getOrCreatePqDeviceKeys } from './pqDeviceKeys';
import {
  isSwitchedList,
  openHistoricalAccount,
  openTargetIdentityPq,
  pqSwitchEnabled,
  PqSwitchError,
  verifyAccountDeviceListPq,
  type E2eePqDeviceListAppendRequest
} from './pqSwitch';

const b64 = toBase64Url;

/**
 * Unlocks this pending device with `authorization` and upgrades it in
 * place, or, for an un-migrated passkey, holds K₁ read-only and throws
 * `HistoricalUnlock`. Runs under the device lock.
 */
export async function unlockPendingDevice(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization
): Promise<EncryptionState> {
  const list = account.list;
  const device = account.device;
  if (
    !isSwitchedList(list) ||
    !device ||
    list.devices.find((d) => d.deviceId === device.deviceId)?.pq !== null
  ) {
    throw new EncryptionFlowError(
      'invalid-request',
      'This device is not waiting for its post-quantum keys.'
    );
  }
  const stored = await ctx.store.loadDevice(ctx.userId);
  if (stored?.deviceId !== device.deviceId) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The device changed in another tab. Refresh and try again.'
    );
  }
  let target: UnlockTarget;
  let secret: Uint8Array;
  if (authorization === 'passkey') {
    const selected = await (ctx.passkeys ?? browserPasskeys).get();
    secret = selected.secret;
    const found = list.unlockTargets.find(
      (t) => t.kind === 'passkey' && t.targetId === selected.targetId
    );
    if (!found) {
      secret.fill(0);
      throw new EncryptionFlowError(
        'wrong-passkey',
        'That passkey is not certified for this identity. Use another passkey or your recovery key.'
      );
    }
    target = found;
  } else {
    target = recoveryTarget(list);
    secret = new Uint8Array(authorization);
  }
  try {
    ctx.assertActive?.();
    let opened;
    try {
      opened = await openTargetIdentityPq(ctx, account, target, secret);
    } catch (error) {
      if (
        target.kind !== 'passkey' ||
        !(error instanceof PqSwitchError) ||
        error.code !== 'historical-only'
      ) {
        throw error;
      }
      ctx.assertActive?.();
      throw new HistoricalUnlock(
        await openHistoricalAccount(ctx, account, {
          kind: 'passkey',
          targetId: target.targetId,
          secret
        })
      );
    }
    try {
      return await upgradeInPlace(ctx, account, opened);
    } finally {
      opened.identityPkcs8.fill(0);
      opened.identityMlDsaSeed.fill(0);
      opened.accountKey.fill(0);
    }
  } finally {
    secret.fill(0);
  }
}

async function upgradeInPlace(
  ctx: E2eeContext,
  account: AccountView,
  opened: Awaited<ReturnType<typeof openTargetIdentityPq>>
): Promise<EncryptionState> {
  const list = account.list;
  const device = account.device!;
  if (!isSwitchedList(list) || !isPqDeviceListEntry(list.head)) {
    throw new PqSwitchError('not-switched', 'The head is not version 4.');
  }
  if (!(await pqSwitchEnabled(ctx.api))) {
    throw new PqSwitchError(
      'disabled',
      'Post-quantum protection is not available for this account yet.'
    );
  }
  const own = await getOrCreatePqDeviceKeys(ctx, device);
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
    (ctx.now ?? Date.now)()
  );
  // Another tab upgraded it meanwhile: the reload unlocks it by device.
  if (certification.kind === 'certified') return loadEncryption(ctx);
  const { signed, wrapped } = await signHybridCertification(
    ctx.userId,
    request,
    certification.entry,
    {
      ecdsaPrivateKey: opened.identityPrivateKey,
      mlDsaSeed: opened.identityMlDsaSeed
    },
    opened.accountKey
  );
  ctx.assertActive?.();
  const appended: E2eePqDeviceListAppendRequest = {
    generation: account.generation,
    entry: b64(signed.entry),
    signature: b64(signed.signature),
    wraps: [
      {
        purpose: 'account-key',
        targetId: device.deviceId,
        wrapped: b64(wrapped)
      }
    ],
    pqKeys: certification.records.map((record) => b64(record))
  };
  const response = await ctx.api.appendDeviceList(appended);
  const accepted = await verifyAccountDeviceListPq(
    ctx.userId,
    response.current!,
    { pin: list.pin }
  );
  const written = toHex(await deviceListEntryHash(signed.entry));
  if (!accepted.entries.some((e) => toHex(e.hash) === written)) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the device-list entry just written.'
    );
  }
  await ctx.store.savePin(ctx.userId, accepted);
  return loadEncryption(ctx);
}
