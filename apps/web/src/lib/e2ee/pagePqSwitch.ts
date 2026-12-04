/**
 * The page's wiring for Settings › Encryption › Post-quantum protection
 * (ADR-024 amendment 2026-12-02, Per-account switch and the PQ floor):
 * the prepare phase (`preparePqSwitch`) over this page's project groups,
 * projects and contacts; the commit phase (`commitPqSwitch`) and
 * per-credential migration (`migratePqCredential`); the account's status;
 * the optional version 2 fingerprint. Loaded lazily by Settings, only while
 * `E2EE_PQ_SWITCH_ENABLED` is on or the account has already switched, so
 * ML-KEM and ML-DSA stay out of every other chunk.
 */
import { identityFingerprintV2FromHashes } from '@openzcad/crypto/post-quantum';
import {
  operationContext,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from './accountKeys';
import { contactsContext, createContactsApi, loadContacts } from './contacts';
import { createRevocationCutoffsApi } from './deviceRemoval';
import { pageGroups } from './pageDeviceRemoval';
import { browserPasskeys, type PasskeySecret } from './passkeys';
import {
  commitPqSwitch,
  isSwitchedList,
  migratePqCredential,
  readBackPqSwitch,
  readPqAccountStatus,
  readPqContactsFence,
  type PqAccountStatus,
  type PqCredential,
  type PqFloorSlot,
  type StagedPqSwitchSummary
} from './pqSwitch';
import {
  preparePqSwitch,
  type PqSwitchPrepareProgress,
  type PreparedPqSwitch
} from './pqSwitchPrepare';
import { desktopFetch } from '../desktopBridge';

export type {
  PqAccountStatus,
  PqFloorSlot,
  PqCredential,
  PqSwitchPrepareProgress,
  PreparedPqSwitch,
  StagedPqSwitchSummary
};

/** What the Settings panel asks of the post-quantum code. */
export interface PqSwitchActions {
  status(account: AccountView): PqAccountStatus;
  /** Recovery key first, then every project's readback. Writes only repairs. */
  prepare(
    account: AccountView,
    recoverySecret: Uint8Array,
    options: {
      readonly onProgress: (progress: PqSwitchPrepareProgress) => void;
      readonly signal: AbortSignal;
    }
  ): Promise<PreparedPqSwitch>;
  commit(
    account: AccountView,
    prepared: PreparedPqSwitch,
    options: {
      readonly credentials: readonly PqCredential[];
      readonly recoveryTest: (
        staged: StagedPqSwitchSummary
      ) => Promise<PqCredential>;
      readonly acknowledgedNotCovered: boolean;
      /** Called right before each append is sent, with its entry's slot. */
      readonly onAppend?: (slot: PqFloorSlot) => void;
    }
  ): Promise<EncryptionState>;
  /**
   * After a commit that got no answer: the account read back and
   * verified, switched or not. Rejects when it cannot be read.
   */
  readBack(
    account: AccountView
  ): Promise<Extract<EncryptionState, { kind: 'ready' }>>;
  migrate(
    account: AccountView,
    migrated: PqCredential,
    credential: PqCredential
  ): Promise<EncryptionState>;
  /** A passkey ceremony: the browser asks which one. */
  passkey(): Promise<PasskeySecret>;
  /** The version 2 fingerprint of a switched identity, else null. */
  fingerprintV2(account: AccountView): Promise<string | null>;
}

export function pagePqSwitchActions(
  ctx: E2eeContext,
  fetcher = desktopFetch
): PqSwitchActions {
  return {
    status: (account) => readPqAccountStatus(account),
    prepare: (account, recoverySecret, { onProgress, signal }) =>
      preparePqSwitch(
        {
          keys: operationContext(ctx),
          account,
          groups: pageGroups(ctx, account, fetcher),
          // Every project the account's devices are in, owned or shared:
          // the same listing device removal rotates.
          projects: async () =>
            (await createRevocationCutoffsApi(fetcher).list()).projects.map(
              (project) => project.projectId
            ),
          contacts: async () =>
            (
              await loadContacts(
                contactsContext(ctx, createContactsApi(fetcher)),
                account
              )
            ).list,
          enabled: () => pqSwitchOpen(ctx),
          signal,
          onProgress
        },
        recoverySecret
      ),
    // Each credential-authorized step holds its own operation guard: a
    // lock meanwhile ends it before its reload caches K₂.
    commit: async (account, prepared, options) =>
      (
        await commitPqSwitch(prepared, {
          ctx: operationContext(ctx),
          account,
          credentials: options.credentials,
          recoveryTest: options.recoveryTest,
          acknowledgedNotCovered: options.acknowledgedNotCovered,
          onAppend: options.onAppend,
          readContactsFence: () =>
            readPqContactsFence(ctx, account, createContactsApi(fetcher))
        })
      ).state,
    readBack: (account) => readBackPqSwitch(ctx, account),
    migrate: (account, migrated, credential) =>
      migratePqCredential({
        ctx: operationContext(ctx),
        account,
        migrated,
        credential
      }),
    passkey: () => (ctx.passkeys ?? browserPasskeys).get(),
    fingerprintV2: async (account) => {
      const list = account.list;
      if (!isSwitchedList(list) || !list.identityMlDsaKeyHash) return null;
      return (
        await identityFingerprintV2FromHashes(
          list.identityKeyHash,
          list.identityMlDsaKeyHash
        )
      ).code;
    }
  };
}

/** `pqSwitchEnabled` of the commit phase, over this context's config. */
async function pqSwitchOpen(ctx: E2eeContext): Promise<boolean> {
  try {
    const config = await ctx.api.config();
    return config.enabled === true && config.pqSwitchEnabled === true;
  } catch {
    return false;
  }
}
