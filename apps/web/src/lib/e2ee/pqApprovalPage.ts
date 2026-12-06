/**
 * The page's post-quantum account access for a switched account (ADR-024,
 * After the floor): what a version 3 device approval asks of
 * `PqApprovalAccess`, and the two steps a pending device's own upgrade
 * shares with it, opening the identity pair through a migrated credential
 * and appending a hybrid-signed version 4 entry.
 *
 * Loaded through a dynamic import only, like `pqSwitch.ts`, so ML-KEM and
 * ML-DSA stay out of every chunk a classical account loads.
 */
import {
  deviceListEntryHash,
  fromBase64Url,
  recoveryTarget,
  toBase64Url,
  toHex,
  type Bytes,
  type DeviceListPin,
  type SignedDeviceListEntry,
  type UnlockTarget
} from '@openzcad/crypto';
import {
  verifyPqPublicKeyRecord,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import {
  EncryptionFlowError,
  type AccountView,
  type E2eeContext,
  type UnlockAuthorization,
  writeRequest
} from './accountKeys';
import { HistoricalUnlock } from './historicalAccess';
import { recordPqFloorMarker } from './pqFloorMarker';
import { browserPasskeys } from './passkeys';
import type { PqApprovalAccess } from './pqApprovalAccess';
import {
  isSwitchedList,
  openHistoricalAccount,
  openTargetIdentityPq,
  PqSwitchError,
  verifyAccountDeviceListPq,
  type E2eePqDeviceListAppendRequest,
  type OpenedPqCredential
} from './pqSwitch';

const b64 = toBase64Url;

/** `PqApprovalAccess` over this page's context and the real Worker. */
export function pagePqApprovalAccess(ctx: E2eeContext): PqApprovalAccess {
  return {
    verifiedList: async (options) =>
      (
        await currentList(
          ctx,
          options?.withoutPin === true,
          options?.withoutPin === true ? options.markedIdentityPin : undefined
        )
      ).list,
    publicKey: async (algorithm, keyHash) => {
      // `keyHash` comes from a list the caller verified (with or without
      // the pin), and the record must hash to it: no second list check,
      // which would refuse a list the caller accepted across a replaced
      // identity.
      const record = await serverRecord(ctx);
      const hex = toHex(keyHash);
      const found = record.pq?.keys.find((key) => key.keyHash === hex);
      if (!found) {
        throw new EncryptionFlowError(
          'missing-wrap',
          `The server has no ${algorithm} key the device list certifies.`
        );
      }
      return verifyPqPublicKeyRecord(fromBase64Url(found.record), {
        algorithm,
        keyHash
      });
    },
    openHybridIdentity: async (account, authorization, assertActive) => {
      // The caller's guard joins the page's own: checked before each key
      // the credential opens, and by every signature with the pair.
      const guard = () => {
        ctx.assertActive?.();
        assertActive?.();
      };
      const opened = await openCredentialPq(
        { ...ctx, assertActive: guard },
        account,
        authorization,
        { historicalFallback: false }
      );
      opened.identityPkcs8.fill(0);
      return {
        identity: {
          ecdsaPrivateKey: opened.identityPrivateKey,
          mlDsaSeed: opened.identityMlDsaSeed,
          assertActive: guard
        },
        accountKey: opened.accountKey
      };
    },
    appendHybrid: async (request) => {
      const pin = await ctx.store.loadPin(ctx.userId);
      return appendHybridEntry(ctx, {
        generation: request.generation,
        signed: request.signed,
        wraps: request.wraps,
        records: request.records,
        pin: pin ?? undefined
      });
    }
  };
}

async function serverRecord(ctx: E2eeContext) {
  ctx.assertActive?.();
  const response = await ctx.api.account();
  const current = response.current;
  if (!current) {
    throw new EncryptionFlowError(
      'invalid-request',
      'The server omitted the device list. Reload and try again.'
    );
  }
  return current;
}

/** The account's device list as the server holds it, verified from the pin. */
async function currentList(
  ctx: E2eeContext,
  withoutPin = false,
  markedIdentityPin?: DeviceListPin
): Promise<{ list: VerifiedPqDeviceList }> {
  const current = await serverRecord(ctx);
  const pin = withoutPin ? null : await ctx.store.loadPin(ctx.userId);
  ctx.assertActive?.();
  const list = await verifyAccountDeviceListPq(ctx.userId, current, {
    ...(pin ? { pin } : {}),
    ...(markedIdentityPin ? { markedIdentityPin } : {})
  });
  return { list };
}

/**
 * Opens the identity pair and K₂ through a migrated credential: the
 * recovery key, or a passkey ceremony. With `historicalFallback`, an
 * un-migrated passkey opens K₁ read-only and throws `HistoricalUnlock`;
 * otherwise it is refused (`historical-only`). The caller zeroes the
 * returned seed, PKCS #8 and account key.
 */
export async function openCredentialPq(
  ctx: E2eeContext,
  account: AccountView,
  authorization: UnlockAuthorization,
  options: { readonly historicalFallback: boolean }
): Promise<OpenedPqCredential> {
  const list = account.list;
  if (!isSwitchedList(list)) {
    throw new PqSwitchError('not-switched', 'The account has not switched.');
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
    try {
      return await openTargetIdentityPq(ctx, account, target, secret);
    } catch (error) {
      if (
        !options.historicalFallback ||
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
  } finally {
    secret.fill(0);
  }
}

/**
 * Appends a hybrid-signed version 4 entry with its Seal 2 `account-key`
 * wraps and the PQ key records it certifies, then verifies the server's
 * answer from `pin`, requires the entry just written in it, and pins it.
 */
export async function appendHybridEntry(
  ctx: E2eeContext,
  request: {
    readonly generation: number;
    readonly signed: SignedDeviceListEntry;
    readonly wraps: readonly {
      readonly purpose: 'account-key';
      readonly targetId: string;
      readonly wrapped: Bytes;
    }[];
    readonly records: readonly Bytes[];
    readonly pin: VerifiedPqDeviceList['pin'] | undefined;
  }
): Promise<VerifiedPqDeviceList> {
  ctx.assertActive?.();
  const appended: E2eePqDeviceListAppendRequest = {
    generation: request.generation,
    entry: b64(request.signed.entry),
    signature: b64(request.signed.signature),
    wraps: request.wraps.map((wrap) => ({
      purpose: wrap.purpose,
      targetId: wrap.targetId,
      wrapped: b64(wrap.wrapped)
    })),
    pqKeys: request.records.map((record) => b64(record))
  };
  const response = await writeRequest(ctx, () =>
    ctx.api.appendDeviceList(appended)
  );
  const accepted = await verifyAccountDeviceListPq(
    ctx.userId,
    response.current!,
    request.pin ? { pin: request.pin } : {}
  );
  const written = toHex(await deviceListEntryHash(request.signed.entry));
  if (!accepted.entries.some((e) => toHex(e.hash) === written)) {
    throw new EncryptionFlowError(
      'key-mismatch',
      'The server answered without the device-list entry just written.'
    );
  }
  ctx.assertActive?.();
  // Under the trust lock, so the user's reset never runs between them.
  await ctx.store.withTrustLock(ctx.userId, async () => {
    await ctx.store.savePin(ctx.userId, accepted, {
      verifiedAgainst: request.pin ?? null
    });
    recordPqFloorMarker(accepted);
  });
  return accepted;
}
