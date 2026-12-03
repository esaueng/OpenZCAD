/**
 * The PREPARE phase of the per-account post-quantum switch (ADR-024,
 * amendment of 2026-12-02, "Per-credential migration"). It runs before any
 * key is generated or anything is staged, and it writes no Seal 2 record,
 * changes no account key and appends nothing to the device list, so it is
 * safe to abandon and run again.
 *
 * 1. **Recovery key first** (open issue 5). The account's existing recovery
 *    key opens its target end to end (`verifyRecoveryKey`) before anything
 *    else: an account without a working recovery key processes no Commit
 *    and changes no project state.
 * 2. **Catch-up** of every project of the account: this device processes
 *    every pending Commit (each epoch it reaches gets its key wrapped under
 *    the pre-switch account key K₁), or joins by a pending Welcome when it
 *    holds no session.
 * 3. **Confirmed readback** (open issue 3). The account's stored
 *    `project-key` wraps are read back from the Worker and opened through
 *    the account-key chain from K₁, which is what a historical credential
 *    opens. Every key epoch from the account's first one in the project up
 *    to the group's caught-up position must be reachable by the rule the
 *    reader (`projectKeyForEpoch`) applies without a session: its own wrap
 *    opens (`openProjectKeyWrap`, shared with the reader), or the verified
 *    key archive of a later wrapped, reachable epoch carries it (each
 *    archive carries every earlier key, across group resets). Uploads after
 *    processing are best effort (`afterProcessed` in `projectGroups.ts`),
 *    so nothing here trusts them, and a Worker that reports a position
 *    below the one catch-up reached is a gap.
 * 4. **Repair.** A gap at the caught-up epoch, when this device's session
 *    is at that epoch, is uploaded again and re-read. The session's
 *    material is read once and posted only when it is exactly that epoch's
 *    (its own epoch, and the key and authenticator that epoch's archive
 *    records), so a session another caller moved on meanwhile never posts
 *    newer keys under it. No other gap can be filled: a wrap carries its
 *    epoch's rejoin PSK, which only a session at that epoch holds, the
 *    Worker refuses a wrap below the current group's key-epoch base (after
 *    a reset) and keeps a stored wrap it is sent again.
 *
 * Each project ends `covered`, `repaired`, `not-covered` (with a reason and
 * its continuation) or `gap` (blocking; run preparation again). The commit
 * phase (`pqSwitch.ts`) must refuse a preparation that is not `ready`
 * (`assertPreparedForCommit`) and fence its floor append on the device-list
 * head and contacts head recorded here.
 *
 * The whole switch ships disabled behind `E2EE_PQ_SWITCH_ENABLED`; this
 * entry point refuses while the deployment does not report it on.
 */
import { accountKeySequences } from '@openzcad/crypto';
import type { E2eeProjectKeyWrap } from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import {
  EncryptionFlowError,
  verifyRecoveryKey,
  type AccountView,
  type E2eeContext
} from './accountKeys';
import {
  ProjectGroupApiError,
  ProjectGroupError,
  archivedProjectKeys,
  catchUpProjectGroup,
  epochAuthority,
  epochMaterialMatches,
  joinProjectByWelcome,
  openProjectKeyWrap,
  postOwnEpochKeys,
  type ProjectGroupContext
} from './projectGroups';

// --- Contract (consumed by `pqSwitch.ts` and Settings › Encryption) --------

/** The format of `PreparedPqSwitch`; a later change stays compatible. */
export const PQ_SWITCH_PREPARE_VERSION = 1;

export type PqSwitchPrepareErrorCode =
  /** The deployment has not turned the switch on (`E2EE_PQ_SWITCH_ENABLED`). */
  | 'disabled'
  /** This device is locked, or the key session ended meanwhile. */
  | 'locked'
  /** Only a device certified in the account's list can prepare. */
  | 'not-certified'
  /** The account has no recovery key, or the one entered does not open it. */
  | 'wrong-recovery-key'
  /** The recovery target opened keys the verified list does not name. */
  | 'key-mismatch'
  /**
   * The account's keys moved during preparation (a removal rotated the
   * account key, or another device switched): reload and prepare again.
   */
  | 'account-changed'
  /** The caller's signal aborted preparation between projects. */
  | 'cancelled'
  /** A preparation that is not ready reached the commit phase. */
  | 'not-ready'
  | 'invalid-request';

export class PqSwitchPrepareError extends Error {
  constructor(
    readonly code: PqSwitchPrepareErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'PqSwitchPrepareError';
  }
}

/** An account key by identity generation and key sequence. */
export interface PqSwitchAccountKeyId {
  readonly generation: number;
  readonly keySequence: number;
}

/** K₁: the account key current when preparation read the account. */
export interface PqSwitchPreSwitchKey extends PqSwitchAccountKeyId {
  /** `accountKeyCommitment` of K₁, as the device-list head names it. */
  readonly commitment: Uint8Array;
}

/** The device-list head preparation read: the floor must extend exactly it. */
export interface PqSwitchDeviceListHead {
  readonly identityKeyHash: Uint8Array;
  readonly sequence: number;
  readonly entryHash: Uint8Array;
}

/**
 * The contacts list's inner entry head (the floor binds the inner chain,
 * not the sealed records): the same shape as `ContactsFloorHead` in
 * `@openzcad/crypto/post-quantum`.
 */
export interface PqSwitchContactsHead {
  readonly sequence: number;
  /** `contactsEntryHash` of that entry. */
  readonly innerEntryHash: Uint8Array;
}

/** Why a project's caught-up epochs are not all reachable from K₁. */
export type PqSwitchNotCoveredReason =
  /**
   * The newest epoch has no wrap of this account, and this device can
   * neither reach it (no session, no pending Welcome) nor process the
   * Commits up to it: only a device of the account at that epoch could.
   */
  | 'newest-epoch-unreached'
  /**
   * A stored wrap does not open under K₁ or its history, and the Worker
   * keeps a stored wrap it is sent again.
   */
  | 'wrap-unopenable'
  /**
   * Epochs below the current group's key-epoch base (a group reset) that
   * no reachable archive carries: the Worker refuses a wrap there.
   */
  | 'below-group-base'
  /**
   * Earlier epochs of the current group that no reachable archive carries.
   * This device cannot wrap them (it is past them); an account device
   * still behind them can (the continuation names those that were members
   * just before them).
   */
  | 'archive-unreachable'
  /** The server no longer lets this account read the project. */
  | 'no-access';

/** What happens to a not-covered project's missing epochs. */
export type PqSwitchContinuation =
  | {
      /**
       * The missing epochs are wrapped once a holder processes them: under
       * K₁ if it does before the commit (a rerun of preparation then finds
       * them covered), otherwise after the switch under the new account key
       * K₂ only, so only migrated credentials read them (the switch
       * requires one: no access loss).
       */
      readonly kind: 'process-after-switch';
      /**
       * This account's listed devices that were members of the group at the
       * newest reachable epoch below the missing ones, from that epoch's
       * verified transcript (not historical leaf certifications). Any one,
       * on its return (upgraded first by approval or its own credential if
       * the floor lists it as pending), processes the Commits and wraps
       * their keys. A device removed by a later Commit cannot; the
       * transcript after the reachable epoch is not readable to prove it.
       */
      readonly holderDeviceIds: readonly string[];
      /**
       * For the newest epochs only: another account owns the project at
       * that verified epoch, and its Add of a device of this account brings
       * a Welcome whose key archive carries every earlier key, wrapped under
       * K₂ when the device joins.
       */
      readonly byMemberAdd: boolean;
    }
  | {
      /**
       * Nothing of this account reaches those epochs today either, through
       * K₁ or any session: the switch changes nothing for them.
       */
      readonly kind: 'unchanged-by-switch';
    };

/** Why a project blocks the commit until preparation runs again. */
export type PqSwitchGapReason =
  /** The repair upload of the newest epoch's wrap failed or was refused. */
  | 'upload-failed'
  /** Catching up failed on a transport or server error. */
  | 'catch-up-failed'
  /**
   * The readback could not be completed or trusted: the Worker could not
   * be read, reported a position below the one catch-up reached, or the
   * membership a continuation rests on could not be verified.
   */
  | 'readback-failed';

interface CoverageBase {
  readonly projectId: string;
  /**
   * The range the readback required: the account's first key epoch with a
   * stored wrap (or the caught-up one when it has none) through the
   * group's caught-up key epoch. Null when the group could not be read.
   */
  readonly firstKeyEpoch: number | null;
  readonly caughtUpKeyEpoch: number | null;
}

export type PqSwitchProjectCoverage =
  | (CoverageBase & {
      /** Every required epoch was reachable from K₁ as stored. */
      readonly outcome: 'covered';
    })
  | (CoverageBase & {
      /** Reachable after this preparation uploaded the listed wraps again. */
      readonly outcome: 'repaired';
      readonly repairedKeyEpochs: readonly number[];
    })
  | (CoverageBase & {
      /**
       * Listed to the user before the commit; does not block it. The
       * historical unlock reads the project through `reachableThrough`.
       */
      readonly outcome: 'not-covered';
      readonly reason: PqSwitchNotCoveredReason;
      readonly continuation: PqSwitchContinuation;
      /** The newest required epoch K₁ reaches; null for none. */
      readonly reachableThrough: number | null;
      readonly missingKeyEpochs: readonly number[];
      readonly repairedKeyEpochs: readonly number[];
      readonly detail?: string;
    })
  | (CoverageBase & {
      /** Blocks the commit: run preparation again. */
      readonly outcome: 'gap';
      readonly reason: PqSwitchGapReason;
      readonly missingKeyEpochs: readonly number[];
      readonly detail: string;
    });

export type PqSwitchProjectOutcome = PqSwitchProjectCoverage['outcome'];

/** What the prepare phase hands the commit phase. Holds no secret. */
export interface PreparedPqSwitch {
  readonly version: typeof PQ_SWITCH_PREPARE_VERSION;
  readonly userId: string;
  /** The account's identity generation. */
  readonly generation: number;
  /** Unix milliseconds when preparation finished. */
  readonly preparedAt: number;
  /**
   * The existing recovery key opened its target end to end before any
   * catch-up. The secret is not kept: the commit phase asks for it again
   * to migrate it, and the recovery test opens the staged records afresh.
   */
  readonly recovery: { readonly verified: true; readonly targetId: string };
  readonly preSwitchKey: PqSwitchPreSwitchKey;
  readonly deviceListHead: PqSwitchDeviceListHead;
  /** Null when the account has no contacts list yet. */
  readonly contactsHead: PqSwitchContactsHead | null;
  /** One per project, in the order `projects()` listed them. */
  readonly projects: readonly PqSwitchProjectCoverage[];
  /** True when no project is a `gap`: the commit phase may go on. */
  readonly ready: boolean;
}

export type PqSwitchPrepareProgress =
  | { readonly step: 'recovery-key' }
  | {
      readonly step: 'project';
      readonly projectId: string;
      /** 0-based position among `total`. */
      readonly index: number;
      readonly total: number;
    }
  | { readonly step: 'done' };

export interface PqSwitchPrepareDeps {
  /** The account's key context (user, passkeys, session checks). */
  readonly keys: E2eeContext;
  /** The unlocked account view the switch starts from. */
  readonly account: AccountView;
  /** This device's project-group context, as the page builds it. */
  readonly groups: ProjectGroupContext;
  /** Every encrypted project this account can read, owned or shared. */
  projects(): Promise<readonly string[]>;
  /** The account's verified contacts list (`loadContacts(...).list`). */
  contacts(): Promise<{
    readonly head: { readonly sequence: number };
    readonly headHash: Uint8Array;
  } | null>;
  /** Whether the deployment turned the switch on; `pqSwitchEnabled()` by default. */
  enabled?(): Promise<boolean>;
  /** The recovery check; `verifyRecoveryKey` by default (injectable for tests). */
  verifyRecovery?(secret: Uint8Array): Promise<{ readonly targetId: string }>;
  readonly signal?: AbortSignal;
  onProgress?(progress: PqSwitchPrepareProgress): void;
  now?(): number;
}

/**
 * Whether the deployment turned the post-quantum switch on: the
 * `pqSwitchEnabled` field of `GET /api/e2ee/config`, which reports
 * `E2EE_PQ_SWITCH_ENABLED`. Anything but a clear yes reads as no.
 */
export async function pqSwitchEnabled(
  fetcher: (
    path: string,
    init?: RequestInit
  ) => Promise<Response> = desktopFetch
): Promise<boolean> {
  try {
    const response = await fetcher('/api/e2ee/config', {
      credentials: 'same-origin'
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { pqSwitchEnabled?: unknown };
    return body.pqSwitchEnabled === true;
  } catch {
    return false;
  }
}

/** Refuses a preparation the commit phase must not build on. */
export function assertPreparedForCommit(prepared: PreparedPqSwitch): void {
  if (prepared.version !== PQ_SWITCH_PREPARE_VERSION) {
    throw new PqSwitchPrepareError(
      'not-ready',
      'This preparation is from another version. Prepare again.'
    );
  }
  const gaps = prepared.projects.filter((p) => p.outcome === 'gap');
  if (!prepared.ready || gaps.length > 0) {
    throw new PqSwitchPrepareError(
      'not-ready',
      `${gaps.length} project${gaps.length === 1 ? '' : 's'} still have keys the server has not stored. Prepare again.`
    );
  }
}

// --- Prepare ---------------------------------------------------------------

/**
 * Runs the prepare phase for `deps.account` with its existing recovery
 * key. Resolves with every project's coverage; refuses (`PqSwitchPrepareError`)
 * before touching any project when the switch is off, the device cannot
 * prepare or the recovery key does not open its target.
 */
export async function preparePqSwitch(
  deps: PqSwitchPrepareDeps,
  recoverySecret: Uint8Array
): Promise<PreparedPqSwitch> {
  const { keys, account, groups } = deps;
  if (!(await (deps.enabled ?? (() => pqSwitchEnabled()))())) {
    throw new PqSwitchPrepareError(
      'disabled',
      'Post-quantum protection is not available on this server yet.'
    );
  }
  if (
    account.userId !== keys.userId ||
    groups.account.userId !== account.userId
  ) {
    throw new PqSwitchPrepareError(
      'invalid-request',
      'These keys belong to another account.'
    );
  }
  if (!account.unlocked) {
    throw new PqSwitchPrepareError('locked', 'Unlock this device first.');
  }
  if (account.deviceStatus !== 'certified' || !groups.device) {
    throw new PqSwitchPrepareError(
      'not-certified',
      'Turn on post-quantum protection from a device listed in Settings › Encryption.'
    );
  }
  const live = () => {
    if (deps.signal?.aborted) {
      throw new PqSwitchPrepareError('cancelled', 'Preparation was cancelled.');
    }
    if (keys.isCurrent && !keys.isCurrent()) {
      throw new PqSwitchPrepareError('locked', 'The account session ended.');
    }
  };
  live();

  // 1. The recovery key, before anything touches a project (open issue 5).
  deps.onProgress?.({ step: 'recovery-key' });
  let recovery: { readonly targetId: string };
  try {
    recovery = await (
      deps.verifyRecovery ??
      ((secret: Uint8Array) => verifyRecoveryKey(keys, account, secret))
    )(recoverySecret);
  } catch (error) {
    if (error instanceof EncryptionFlowError) {
      if (error.code === 'wrong-recovery-key') {
        throw new PqSwitchPrepareError('wrong-recovery-key', error.message, {
          cause: error
        });
      }
      if (error.code === 'key-mismatch') {
        throw new PqSwitchPrepareError('key-mismatch', error.message, {
          cause: error
        });
      }
      if (error.code === 'invalid-request') {
        throw new PqSwitchPrepareError('locked', error.message, {
          cause: error
        });
      }
    }
    throw error;
  }
  live();

  // K₁ and the heads the commit phase fences on.
  const list = account.list;
  const preSwitchKey: PqSwitchPreSwitchKey = {
    generation: account.generation,
    keySequence: accountKeySequences(list).at(-1)!,
    commitment: new Uint8Array(list.head.accountKeyCommitment)
  };
  const current = await groups.account.currentAccountKey();
  current.key.fill(0);
  if (compareKeyIds(current, preSwitchKey) !== 0) {
    throw new PqSwitchPrepareError(
      'account-changed',
      'This account’s keys changed. Reload and try again.'
    );
  }
  const deviceListHead: PqSwitchDeviceListHead = {
    identityKeyHash: new Uint8Array(list.identityKeyHash),
    sequence: list.head.sequence,
    entryHash: new Uint8Array(list.headHash)
  };
  const contacts = await deps.contacts();
  const contactsHead: PqSwitchContactsHead | null = contacts
    ? {
        sequence: contacts.head.sequence,
        innerEntryHash: new Uint8Array(contacts.headHash)
      }
    : null;

  // 2–4. Every project: catch up, read back, repair.
  const projectIds = [...new Set(await deps.projects())];
  const keyring = new AccountKeyring(groups, preSwitchKey);
  const coverage: PqSwitchProjectCoverage[] = [];
  try {
    for (const [index, projectId] of projectIds.entries()) {
      live();
      deps.onProgress?.({
        step: 'project',
        projectId,
        index,
        total: projectIds.length
      });
      coverage.push(await prepareProject(groups, keyring, projectId));
    }
  } finally {
    keyring.forget();
  }
  live();
  deps.onProgress?.({ step: 'done' });
  return {
    version: PQ_SWITCH_PREPARE_VERSION,
    userId: account.userId,
    generation: account.generation,
    preparedAt: (deps.now ?? Date.now)(),
    recovery: { verified: true, targetId: recovery.targetId },
    preSwitchKey,
    deviceListHead,
    contactsHead,
    projects: coverage,
    ready: coverage.every((p) => p.outcome !== 'gap')
  };
}

// --- One project -------------------------------------------------------------

const compareKeyIds = (a: PqSwitchAccountKeyId, b: PqSwitchAccountKeyId) =>
  a.generation - b.generation || a.keySequence - b.keySequence;

/**
 * K₁ and the older keys its history opens, each opened once per
 * preparation (the history read is a network round trip) and zeroed after.
 */
class AccountKeyring {
  private readonly opened = new Map<string, Promise<Uint8Array>>();

  constructor(
    private readonly groups: ProjectGroupContext,
    readonly preSwitch: PqSwitchAccountKeyId
  ) {}

  /** The key of `id`, or null when it is newer than K₁. */
  open(id: PqSwitchAccountKeyId): Promise<Uint8Array> | null {
    if (compareKeyIds(id, this.preSwitch) > 0) return null;
    const name = `${id.generation}:${id.keySequence}`;
    let key = this.opened.get(name);
    if (!key) {
      key =
        compareKeyIds(id, this.preSwitch) === 0
          ? this.groups.account.currentAccountKey().then((ref) => ref.key)
          : this.groups.account.openAccountKey(id.generation, id.keySequence);
      // A failed open is not cached: the next wrap under it tries again.
      key.catch(() => this.opened.delete(name));
      this.opened.set(name, key);
    }
    return key;
  }

  forget(): void {
    for (const key of this.opened.values()) {
      void key.then(
        (bytes) => bytes.fill(0),
        () => undefined
      );
    }
    this.opened.clear();
  }
}

interface Readback {
  readonly first: number;
  readonly caughtUp: number;
  readonly keyEpochBase: number;
  readonly reached: ReadonlySet<number>;
  readonly unopenable: ReadonlySet<number>;
  readonly missing: readonly number[];
}

const isTransport = (error: unknown) =>
  (error instanceof ProjectGroupApiError &&
    (error.status >= 500 || error.status === 429 || error.status === 408)) ||
  error instanceof TypeError;

const isNoAccess = (error: unknown) =>
  error instanceof ProjectGroupApiError &&
  (error.status === 403 || error.status === 404);

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The Worker reported a position below the one this device caught up to. */
class ServerBehind extends Error {
  constructor(reported: number, reached: number) {
    super(
      `The server reports key epoch ${reported}, but this device caught up to ${reached}.`
    );
  }
}

/** This device's session moved past the epoch it was to repair. */
class SessionMoved extends Error {
  constructor(keyEpoch: number) {
    super(
      `This device’s session is no longer at key epoch ${keyEpoch}; prepare again.`
    );
  }
}

async function prepareProject(
  groups: ProjectGroupContext,
  keyring: AccountKeyring,
  projectId: string
): Promise<PqSwitchProjectCoverage> {
  const device = groups.device!;
  const ref = {
    userId: groups.account.userId,
    deviceId: device.deviceId,
    projectId
  };
  // Catch up: process every pending Commit, or join by a pending Welcome.
  // The position reached is kept: the readback must not see less.
  let catchUpError: unknown = null;
  let reachedKeyEpoch: number | null = null;
  try {
    // A device without a leaf published no KeyPackage: no Welcome can wait.
    if (await groups.sessions.leaf(ref)) {
      const status = await groups.sessions.status(ref);
      if (status.inGroup || status.pendingRejoin) {
        reachedKeyEpoch = (await catchUpProjectGroup(groups, projectId))
          .keyEpoch;
      } else if (!status.removed) {
        const joined = await joinProjectByWelcome(groups, projectId);
        if (joined) {
          reachedKeyEpoch = joined.keyEpoch;
          reachedKeyEpoch = (await catchUpProjectGroup(groups, projectId))
            .keyEpoch;
        }
      }
    }
  } catch (error) {
    catchUpError = error;
  }

  const repaired: number[] = [];
  let uploadError: unknown = null;
  /** This device's session is at the caught-up epoch: it can repair it. */
  let holdsNewest: boolean;
  let readback: Readback;
  const blocked = (
    reason: PqSwitchGapReason,
    error: unknown,
    range: { first: number | null; caughtUp: number | null },
    missing: readonly number[] = []
  ): PqSwitchProjectCoverage => ({
    projectId,
    firstKeyEpoch: range.first,
    caughtUpKeyEpoch: range.caughtUp,
    outcome: 'gap',
    reason,
    missingKeyEpochs: missing,
    detail: messageOf(error)
  });
  for (let attempt = 0; ; attempt++) {
    try {
      readback = await readBack(groups, keyring, projectId, reachedKeyEpoch);
    } catch (error) {
      if (error instanceof PqSwitchPrepareError) throw error;
      if (isNoAccess(error)) {
        return {
          projectId,
          firstKeyEpoch: null,
          caughtUpKeyEpoch: null,
          outcome: 'not-covered',
          reason: 'no-access',
          continuation: { kind: 'unchanged-by-switch' },
          reachableThrough: null,
          missingKeyEpochs: [],
          repairedKeyEpochs: repaired,
          detail: messageOf(error)
        };
      }
      return blocked('readback-failed', error, {
        first: null,
        caughtUp: null
      });
    }
    const { caughtUp, missing, unopenable } = readback;
    holdsNewest = await sessionAt(groups, ref, caughtUp);
    // Only the caught-up epoch can be repaired, from a session at it; a
    // stored wrap is kept, so an unopenable one cannot be replaced.
    if (
      attempt > 0 ||
      !missing.includes(caughtUp) ||
      unopenable.has(caughtUp) ||
      !holdsNewest
    ) {
      break;
    }
    try {
      // One read of the session's material, checked to be exactly this
      // epoch's (its own epoch, and the key and authenticator the epoch's
      // archive records): another tab may have moved the session on.
      const material = await groups.sessions.epochMaterial(ref);
      if (
        readback.keyEpochBase + material.epoch !== caughtUp ||
        !(await epochMaterialMatches(groups, projectId, caughtUp, material))
      ) {
        throw new SessionMoved(caughtUp);
      }
      await postOwnEpochKeys(groups, projectId, caughtUp, material);
      repaired.push(caughtUp);
    } catch (error) {
      uploadError = error;
    }
  }

  const range = {
    projectId,
    firstKeyEpoch: readback.first,
    caughtUpKeyEpoch: readback.caughtUp
  };
  const { caughtUp, missing, unopenable, reached, keyEpochBase } = readback;
  if (missing.length === 0) {
    return repaired.length > 0
      ? { ...range, outcome: 'repaired', repairedKeyEpochs: repaired }
      : { ...range, outcome: 'covered' };
  }
  const bounds = { first: readback.first, caughtUp };
  if (missing.includes(caughtUp)) {
    // A gap this device could fill blocks the commit until it is stored.
    if (holdsNewest && !unopenable.has(caughtUp)) {
      return blocked(
        'upload-failed',
        uploadError ??
          new Error(
            'The server did not return the wrap this device stored again.'
          ),
        bounds,
        missing
      );
    }
    if (catchUpError !== null && isTransport(catchUpError)) {
      return blocked('catch-up-failed', catchUpError, bounds, missing);
    }
  }
  const reachableThrough =
    [...reached].filter((e) => e <= caughtUp).sort((a, b) => b - a)[0] ?? null;
  const newest = missing.includes(caughtUp);
  const reason: PqSwitchNotCoveredReason = newest
    ? unopenable.has(caughtUp)
      ? 'wrap-unopenable'
      : 'newest-epoch-unreached'
    : missing.some((e) => unopenable.has(e))
      ? 'wrap-unopenable'
      : missing.some((e) => e < keyEpochBase)
        ? 'below-group-base'
        : 'archive-unreachable';
  // Who can still process the missing epochs: verified members at the
  // newest reachable epoch below them. Epochs below the group's base can
  // never be wrapped again (the Worker refuses them).
  let continuation: PqSwitchContinuation;
  if (reason === 'below-group-base') {
    continuation = { kind: 'unchanged-by-switch' };
  } else {
    const firstMissing = Math.min(...missing.filter((e) => e >= keyEpochBase));
    const verifiedAt =
      [...reached]
        .filter((e) => e < firstMissing && e >= keyEpochBase)
        .sort((a, b) => b - a)[0] ?? null;
    try {
      continuation = await continuationOf(groups, projectId, verifiedAt, {
        selfHolds: newest && holdsNewest,
        byMemberAdd: newest
      });
    } catch (error) {
      if (error instanceof PqSwitchPrepareError) throw error;
      // Without verified membership no continuation is proven.
      return blocked('readback-failed', error, bounds, missing);
    }
  }
  const detail =
    catchUpError !== null
      ? messageOf(catchUpError)
      : uploadError !== null
        ? messageOf(uploadError)
        : undefined;
  return {
    ...range,
    outcome: 'not-covered',
    reason,
    continuation,
    reachableThrough,
    missingKeyEpochs: missing,
    repairedKeyEpochs: repaired,
    ...(detail === undefined ? {} : { detail })
  };
}

/** Whether this device's own session is in the group at `keyEpoch`. */
async function sessionAt(
  groups: ProjectGroupContext,
  ref: { userId: string; deviceId: string; projectId: string },
  keyEpoch: number
): Promise<boolean> {
  try {
    if (!(await groups.sessions.leaf(ref))) return false;
    const status = await groups.sessions.status(ref);
    if (!status.inGroup || status.epoch === null || status.pendingCommit) {
      return false;
    }
    const { group } = await groups.api.group(ref.projectId);
    return group.keyEpochBase + status.epoch === keyEpoch;
  } catch {
    return false;
  }
}

/**
 * Reads the account's stored `project-key` wraps back and works out which
 * required key epochs K₁ reaches, by the rule `projectKeyForEpoch` reads
 * them with, minus this device's own session and page cache: an epoch is
 * reached when its own wrap opens (`openProjectKeyWrap`, through the
 * account-key chain from K₁), or when the verified key archive of a later
 * wrapped epoch that is itself reached carries it.
 */
async function readBack(
  groups: ProjectGroupContext,
  keyring: AccountKeyring,
  projectId: string,
  reachedKeyEpoch: number | null
): Promise<Readback> {
  const { group } = await groups.api.group(projectId);
  const caughtUp = group.keyEpochBase + group.epoch;
  if (reachedKeyEpoch !== null && caughtUp < reachedKeyEpoch) {
    throw new ServerBehind(caughtUp, reachedKeyEpoch);
  }
  const wraps: E2eeProjectKeyWrap[] = [];
  let after: number | undefined;
  for (;;) {
    const page = await groups.api.keys(projectId, {
      purpose: 'project-key',
      ...(after === undefined ? {} : { after })
    });
    const own = page.wraps.filter((w) => w.purpose === 'project-key');
    wraps.push(...own);
    const last = own.at(-1)?.keyEpoch;
    if (
      !page.more ||
      last === undefined ||
      (after !== undefined && last <= after)
    ) {
      break;
    }
    after = last;
  }
  const keys = new Map<number, Uint8Array>();
  const unopenable = new Set<number>();
  try {
    for (const wrap of wraps) {
      if (
        !keyring.open({
          generation: wrap.accountKeyGeneration,
          keySequence: wrap.accountKeySequence
        })
      ) {
        // A wrap under a key newer than K₁: the account rotated (or
        // switched) since preparation read it.
        throw new PqSwitchPrepareError(
          'account-changed',
          'This account’s keys changed during preparation. Reload and try again.'
        );
      }
      const opened = await openProjectKeyWrap(groups, projectId, wrap, (id) =>
        keyring.open(id)!
      );
      if (opened) keys.set(wrap.keyEpoch, opened);
      else unopenable.add(wrap.keyEpoch);
    }
    const stored = wraps.map((w) => w.keyEpoch).filter((e) => e <= caughtUp);
    const first = stored.length > 0 ? Math.min(...stored) : caughtUp;
    const unreached = () => {
      const out: number[] = [];
      for (let e = first; e <= caughtUp; e++) if (!keys.has(e)) out.push(e);
      return out;
    };
    // Newest first, so each wrapped epoch's reach is settled before its
    // archive is opened; only a wrapped epoch's archive counts, as for
    // the reader.
    const wrapped = [...new Set(wraps.map((w) => w.keyEpoch))].sort(
      (a, b) => b - a
    );
    for (const epoch of wrapped) {
      const missing = unreached();
      if (missing.length === 0) break;
      const key = keys.get(epoch);
      if (!key || !missing.some((e) => e < epoch)) continue;
      let carried: Map<number, Uint8Array>;
      try {
        carried = await archivedProjectKeys(groups, projectId, epoch, key);
      } catch (error) {
        if (error instanceof ProjectGroupError) continue;
        throw error;
      }
      for (const [carriedEpoch, carriedKey] of carried) {
        if (carriedEpoch < epoch && !keys.has(carriedEpoch)) {
          keys.set(carriedEpoch, carriedKey);
        } else {
          carriedKey.fill(0);
        }
      }
    }
    return {
      first,
      caughtUp,
      keyEpochBase: group.keyEpochBase,
      reached: new Set(keys.keys()),
      unopenable,
      missing: unreached()
    };
  } finally {
    for (const key of keys.values()) key.fill(0);
  }
}

/**
 * Who can still process a not-covered project's missing epochs: this
 * account's listed devices that are members of the group at `verifiedAt`
 * (the newest reachable epoch below them, from its verified transcript;
 * historical leaf certifications are not membership), and, for the newest
 * epochs, whether another member who owns the project can add a device of
 * this account. A failed lookup is thrown: preparation then blocks.
 */
async function continuationOf(
  groups: ProjectGroupContext,
  projectId: string,
  verifiedAt: number | null,
  options: { readonly selfHolds: boolean; readonly byMemberAdd: boolean }
): Promise<PqSwitchContinuation> {
  if (verifiedAt === null) return { kind: 'unchanged-by-switch' };
  const userId = groups.account.userId;
  const authority = await epochAuthority(groups, projectId, verifiedAt);
  const listed = new Set(groups.account.list.devices.map((d) => d.deviceId));
  const holderDeviceIds = [
    ...new Set(
      authority.members
        .filter(
          (member) =>
            member.userId === userId &&
            listed.has(member.deviceId) &&
            (options.selfHolds || member.deviceId !== groups.device?.deviceId)
        )
        .map((member) => member.deviceId)
    )
  ].sort();
  const byMemberAdd =
    options.byMemberAdd &&
    authority.roles.users.some(
      (entry) => entry.userId !== userId && entry.role === 'owner'
    );
  return holderDeviceIds.length > 0 || byMemberAdd
    ? { kind: 'process-after-switch', holderDeviceIds, byMemberAdd }
    : { kind: 'unchanged-by-switch' };
}
