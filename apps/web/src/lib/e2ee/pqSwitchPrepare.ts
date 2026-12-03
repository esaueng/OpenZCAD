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
 * Steps 2 to 4 run for each project holding its cross-tab MLS lock
 * (`MlsProjectSessions.exclusive`, the lock every session operation takes),
 * so no other tab or caller processes a Commit, joins or exports keys from
 * the session until the final readback: only this sequence moves it.
 * Nothing under the lock waits for anything that needs the lock: a Welcome
 * join already running on the page is waited for before taking it, and one
 * that starts meanwhile makes the project a `busy` gap. Every request under
 * the lock (the member lists and revocation statements included) is bound
 * to the caller's cancel and to a two-minute bound
 * (`PQ_SWITCH_PROJECT_TIMEOUT_MS`), and the hold itself ends on that
 * signal once no session operation runs, whatever else it awaits, so
 * nothing keeps the lock past it (`cancelled`, or a `timed-out` gap).
 *
 * 2. **Catch-up** of every project of the account: this device processes
 *    every pending Commit (each epoch it reaches gets its key wrapped under
 *    the pre-switch account key K₁), or joins by a pending Welcome when it
 *    holds no session. When the group moves on again (another device
 *    commits), it catches up again before repairing, a bounded number of
 *    times.
 * 3. **Confirmed readback** (open issue 3). The account's stored
 *    `project-key` wraps are read back from the Worker and opened through
 *    the account-key chain from K₁, which is what a historical credential
 *    opens. Every key epoch from the account's first one in the project up
 *    to the group's caught-up position must resolve through the reader's
 *    own resolution (`ProjectKeyResolver`, which `projectKeyForEpoch`
 *    applies after its page cache and session): its own wrap opens, or the
 *    verified key archive of the nearest later wrapped epoch that resolves
 *    carries it (each archive carries every earlier key, across group
 *    resets); a failure the reader would throw blocks. Uploads after
 *    processing are best effort (`afterProcessed` in `projectGroups.ts`),
 *    so nothing here trusts them, and a Worker that reports a position
 *    below any preparation already saw (catch-up, a readback, this
 *    device's session) is a gap. A session not proven to be the current
 *    group's (from a group a reset replaced, or a reset's replacement the
 *    Worker has not accepted yet), or holding a provisional Welcome join a
 *    closed page left, gives no position (`ownSessionKeyEpoch`); the
 *    project is marked `rejoinNeeded` and judged from the stored wraps
 *    alone.
 * 4. **Repair.** The epoch this device's session is at, when the Worker
 *    lacks its wrap, is uploaded again and re-read. The session's
 *    material is read once and posted only when it is exactly that epoch's
 *    (its own epoch, and the key and authenticator that epoch's archive
 *    records), and a session that moved during preparation anyway makes the
 *    project a gap (a backstop for the lock). No other gap can be filled:
 *    a wrap carries its epoch's rejoin PSK, which only a session at that
 *    epoch holds, the Worker refuses a wrap below the current group's
 *    key-epoch base (after a reset) and keeps a stored wrap it is sent
 *    again.
 *
 * Each project ends `covered`, `repaired`, `not-covered` (each run of missing
 * epochs with its own reason and continuation) or `gap` (blocking; run
 * preparation again). The commit phase (`pqSwitch.ts`) must refuse a
 * preparation that is not `ready` (`assertPreparedForCommit`) and fence its
 * floor append on the device-list head and contacts head recorded here.
 *
 * The whole switch ships disabled behind `E2EE_PQ_SWITCH_ENABLED`; this
 * entry point refuses while the deployment does not report it on.
 */
import { accountKeySequences } from '@openzcad/crypto';
import type {
  E2eeProjectGroupRecord,
  E2eeProjectKeyWrap
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import {
  EncryptionFlowError,
  verifyRecoveryKey,
  type AccountView,
  type E2eeContext
} from './accountKeys';
import type { MlsProjectRef } from './mls/projectSessions';
import {
  ProjectGroupApiError,
  ProjectJoinBusy,
  archivedProjectKeys,
  catchUpProjectGroup,
  epochAuthority,
  ProjectKeyResolver,
  epochMaterialMatches,
  joinProjectByWelcome,
  ownSessionKeyEpoch,
  postOwnEpochKeys,
  welcomeJoinSettled,
  type ProjectGroupContext,
  type ProjectGroupsApi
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
  /**
   * The caller's signal aborted preparation. A project in progress stops
   * at its next request (each is bound to the signal) and releases its
   * lock before this is thrown.
   */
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

/**
 * One run of consecutive missing key epochs (never spanning the group's
 * key-epoch base), with its own reason and continuation: a gap below a
 * reset's base does not hide a later gap a device can still fill.
 */
export interface PqSwitchMissingRange {
  readonly reason: Exclude<PqSwitchNotCoveredReason, 'no-access'>;
  readonly keyEpochs: readonly number[];
  readonly continuation: PqSwitchContinuation;
}

/** Why a project blocks the commit until preparation runs again. */
export type PqSwitchGapReason =
  /**
   * The repair upload of the newest epoch's wrap failed or was refused,
   * or this device's session moved during preparation (another tab
   * processed a Commit): the readback no longer describes what it holds.
   */
  | 'upload-failed'
  /** Catching up failed on a transport or server error. */
  | 'catch-up-failed'
  /**
   * The readback could not be completed or trusted: the Worker could not
   * be read, reported a position below one preparation already saw (from
   * catch-up, an earlier readback or this device's session), or the
   * membership a continuation rests on could not be verified.
   */
  | 'readback-failed'
  /**
   * A Welcome join of the project ran on this page (the invitation sweep
   * or a read) and did not settle within the bound, or started while
   * preparation held the project: preparation does not wait for it under
   * the lock that join needs.
   */
  | 'busy'
  /**
   * The project's whole locked sequence did not finish within the bound
   * (`PqSwitchPrepareDeps.projectTimeoutMs`, two minutes by default): a
   * request stalled. Its requests were aborted and the lock released.
   */
  | 'timed-out';

interface CoverageBase {
  readonly projectId: string;
  /**
   * The range the readback required: the account's first key epoch with a
   * stored wrap (or the caught-up one when it has none) through the
   * group's caught-up key epoch. Null when the group could not be read.
   */
  readonly firstKeyEpoch: number | null;
  readonly caughtUpKeyEpoch: number | null;
  /**
   * This device's session is not the current group's, or cannot export
   * keys: it is from a group a reset replaced, from a reset's replacement
   * group the Worker has not accepted yet, or holds a provisional Welcome
   * join a closed page left (`ownSessionKeyEpoch`). It contributes no
   * position and repairs nothing until the project page rejoins or
   * replaces it. Coverage is judged from the stored wraps alone.
   */
  readonly rejoinNeeded?: true;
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
      /** The newest missing range's (`missingRanges[0]`), or `no-access`. */
      readonly reason: PqSwitchNotCoveredReason;
      /** The newest missing range's continuation. */
      readonly continuation: PqSwitchContinuation;
      /** Every missing range, newest first; empty for `no-access`. */
      readonly missingRanges: readonly PqSwitchMissingRange[];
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
  /**
   * The bound on each project's locked sequence, and on waiting for a
   * Welcome join of the project before taking the lock, in milliseconds;
   * `PQ_SWITCH_PROJECT_TIMEOUT_MS` by default.
   */
  readonly projectTimeoutMs?: number;
  onProgress?(progress: PqSwitchPrepareProgress): void;
  now?(): number;
}

/**
 * Two minutes: the most one project's catch-up, readback and repair may
 * hold its cross-tab MLS lock (every other tab's work on the project waits
 * for it). A project that needs longer (a long run of Commits on a slow
 * connection) reports `timed-out` and resumes from where it got on the
 * next preparation, since processed Commits stay processed.
 */
export const PQ_SWITCH_PROJECT_TIMEOUT_MS = 120_000;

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
    if (deps.signal?.aborted) throw cancelled();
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
      coverage.push(
        await prepareHeld(
          groups,
          keyring,
          {
            userId: account.userId,
            deviceId: groups.device.deviceId,
            projectId
          },
          deps.signal,
          deps.projectTimeoutMs ?? PQ_SWITCH_PROJECT_TIMEOUT_MS
        )
      );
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

const cancelled = () =>
  new PqSwitchPrepareError('cancelled', 'Preparation was cancelled.');

/** The project's locked sequence ran past `projectTimeoutMs`. */
class ProjectTimedOut extends Error {
  constructor(ms: number) {
    super(
      `This project did not finish preparing within ${Math.round(ms / 1000)} seconds. Prepare again.`
    );
  }
}

/**
 * One project, holding its cross-tab MLS lock (`exclusive`) for the whole
 * catch-up, readback and repair, so no other tab (or caller in this one)
 * processes a Commit, joins or uploads from the session until the final
 * readback. Nothing awaited under the lock may itself wait for the lock:
 *
 * - A Welcome join of the project already running on this page (the
 *   invitation sweep, a read) is waited for first, outside the lock (its
 *   session operations take it). One that starts once the lock is held is
 *   refused inside (`ProjectJoinBusy`) rather than awaited: the project is
 *   a `busy` gap and the lock is released.
 * - Every request made under the lock is bound to an abort signal that
 *   fires on the caller's cancel or after `timeoutMs` (`boundTo`: the group
 *   routes, the account-key history, the member lists, the revocation
 *   statements and the account recheck, each of which the page builds over
 *   its own unbound API), so a stalled request ends the sequence.
 * - Whatever else the sequence awaits (another lock, such as the project
 *   authority's, local storage or a page callback) cannot hold the lock
 *   past the signal either: `exclusive` releases it once the signal aborts
 *   and no session operation is running. Session operations are local and
 *   are never split by the release; any the abandoned sequence starts later
 *   takes the lock like another caller's.
 *
 * On abort, a cancel is thrown and a timeout reported as a `timed-out` gap,
 * both after the lock is released.
 */
async function prepareHeld(
  groups: ProjectGroupContext,
  keyring: AccountKeyring,
  ref: MlsProjectRef,
  cancel: AbortSignal | undefined,
  timeoutMs: number
): Promise<PqSwitchProjectCoverage> {
  const { projectId } = ref;
  const unheld = (reason: PqSwitchGapReason, error: Error) =>
    ({
      projectId,
      firstKeyEpoch: null,
      caughtUpKeyEpoch: null,
      outcome: 'gap',
      reason,
      missingKeyEpochs: [],
      detail: error.message
    }) as const;
  const busy = (error: Error) => unheld('busy', error);
  if (
    (await settleWithin(
      welcomeJoinSettled(groups, projectId),
      cancel,
      timeoutMs
    )) === 'timed-out'
  ) {
    return busy(new ProjectJoinBusy(projectId));
  }
  const controller = new AbortController();
  const { signal } = controller;
  const onCancel = () => controller.abort(cancelled());
  if (cancel?.aborted) onCancel();
  cancel?.addEventListener('abort', onCancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await groups.sessions.exclusive(
      ref,
      async (sessions) => {
        // The bound runs from taking the lock.
        timer = setTimeout(
          () => controller.abort(new ProjectTimedOut(timeoutMs)),
          timeoutMs
        );
        const coverage = await prepareProject(
          boundTo({ ...groups, sessions }, signal),
          keyring,
          projectId,
          signal
        );
        // Aborted: whatever the sequence concluded rests on requests it
        // abandoned.
        signal.throwIfAborted();
        return coverage;
      },
      { signal }
    );
  } catch (error) {
    if (error instanceof ProjectJoinBusy) return busy(error);
    if (!signal.aborted) throw error;
    if (cancel?.aborted) throw cancelled();
    return unheld('timed-out', new ProjectTimedOut(timeoutMs));
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener('abort', onCancel);
  }
}

/**
 * Waits for `settled` (which never rejects) up to `ms`, outside any lock;
 * throws `cancelled` when `cancel` aborts first.
 */
async function settleWithin(
  settled: Promise<void>,
  cancel: AbortSignal | undefined,
  ms: number
): Promise<'settled' | 'timed-out'> {
  if (cancel?.aborted) throw cancelled();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCancel: (() => void) | undefined;
  try {
    return await Promise.race([
      settled.then(() => 'settled' as const),
      new Promise<'timed-out'>((resolve) => {
        timer = setTimeout(() => resolve('timed-out'), ms);
      }),
      new Promise<never>((_, reject) => {
        onCancel = () => reject(cancelled());
        cancel?.addEventListener('abort', onCancel, { once: true });
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (onCancel) cancel?.removeEventListener('abort', onCancel);
  }
}

/** Why `signal` aborted, as an error to reject with. */
const abortReason = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : cancelled();

/**
 * `promise`, or a rejection with the abort reason as soon as `signal`
 * aborts. A value that arrives after the abort is handed to `discard`
 * (a secret to zero).
 */
function untilAborted<T>(
  signal: AbortSignal,
  promise: Promise<T>,
  discard?: (late: T) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) discard?.(value);
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}

/**
 * `groups` with every request bound to `signal`: the group routes (passed
 * the signal, so `fetch` aborts them, and raced against it for any API
 * that ignores it) and the account-key reads, whose late keys are zeroed.
 */
function boundTo(
  groups: ProjectGroupContext,
  signal: AbortSignal
): ProjectGroupContext {
  const inner = groups.api.withSignal?.(signal) ?? groups.api;
  const api = Object.fromEntries(
    Object.entries(inner).map(([name, value]) => [
      name,
      typeof value === 'function' && name !== 'withSignal'
        ? (...args: unknown[]) =>
            untilAborted(
              signal,
              (value as (...a: unknown[]) => Promise<unknown>).apply(
                inner,
                args
              )
            )
        : value
    ])
  ) as unknown as ProjectGroupsApi;
  const account = groups.account;
  const { members, revocations, onDeviceListChanged } = groups;
  return {
    ...groups,
    api,
    ...(members
      ? {
          members: {
            lists: (projectId: string, historicalUsers?: readonly string[]) =>
              untilAborted(signal, members.lists(projectId, historicalUsers))
          }
        }
      : {}),
    ...(revocations
      ? {
          revocations: {
            verified: () => untilAborted(signal, revocations.verified())
          }
        }
      : {}),
    ...(onDeviceListChanged
      ? {
          onDeviceListChanged: () =>
            untilAborted(signal, Promise.resolve(onDeviceListChanged()))
        }
      : {}),
    account: {
      userId: account.userId,
      get list() {
        return account.list;
      },
      ...(account.generation === undefined
        ? {}
        : { generation: account.generation }),
      currentAccountKey: () =>
        untilAborted(signal, account.currentAccountKey(), (late) =>
          late.key.fill(0)
        ),
      openAccountKey: (generation, keySequence) =>
        untilAborted(
          signal,
          account.openAccountKey(generation, keySequence),
          (late) => late.fill(0)
        )
    }
  };
}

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
  readonly group: E2eeProjectGroupRecord;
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

/** The Worker reported a position below one preparation already saw. */
class ServerBehind extends Error {
  constructor(reported: number, seen: number) {
    super(
      `The server reports key epoch ${reported}, but this device caught up to ${seen}.`
    );
  }
}

/** This device's session moved during preparation. */
class SessionMoved extends Error {
  constructor(keyEpoch: number) {
    super(
      `This device’s session is no longer at key epoch ${keyEpoch}; prepare again.`
    );
  }
}

/** Readbacks per project: catch-ups after the group moved, and a repair. */
const MAX_READBACKS = 4;

/**
 * One project, called holding its cross-tab MLS lock (`prepareHeld`), so
 * only this sequence moves this device's session. The checks for a moved
 * session stay as a backstop. `groups` makes every request through
 * `signal`; once it aborts, the sequence stops at its next step (the
 * caller reports why), and a `ProjectJoinBusy` is thrown to the caller.
 */
async function prepareProject(
  groups: ProjectGroupContext,
  keyring: AccountKeyring,
  projectId: string,
  signal: AbortSignal
): Promise<PqSwitchProjectCoverage> {
  /** Errors that end the sequence instead of being judged. */
  const halt = (error: unknown) => {
    if (
      signal.aborted ||
      error instanceof ProjectJoinBusy ||
      error instanceof PqSwitchPrepareError
    ) {
      throw error;
    }
  };
  const device = groups.device!;
  const ref = {
    userId: groups.account.userId,
    deviceId: device.deviceId,
    projectId
  };
  /**
   * The highest key epoch preparation has seen the group at, from any
   * source: catch-up, every readback, this device's session and its
   * material. A later readback below it is refused: a server that reports
   * less would shorten the required range past a missing wrap.
   */
  let seen: number | null = null;
  const see = (keyEpoch: number | null) => {
    if (keyEpoch !== null && (seen === null || keyEpoch > seen)) {
      seen = keyEpoch;
    }
  };
  /** Where this preparation itself left the session; undefined at first. */
  let expected: number | null | undefined;
  // Catch up: process every pending Commit, or join by a pending Welcome.
  let catchUpError: unknown = null;
  const catchUp = async () => {
    try {
      const reached = (await catchUpProjectGroup(groups, projectId)).keyEpoch;
      see(reached);
      expected = reached;
    } catch (error) {
      halt(error);
      catchUpError = error;
    }
  };
  try {
    // A device without a leaf published no KeyPackage: no Welcome can wait.
    if (await groups.sessions.leaf(ref)) {
      const status = await groups.sessions.status(ref);
      if (status.inGroup && (status.pendingJoin || status.pendingArchive)) {
        // A provisional Welcome join a closed page left: it can neither
        // process nor export (`ownSessionKeyEpoch` reports it unsettled).
      } else if (status.inGroup || status.pendingRejoin) {
        await catchUp();
      } else if (!status.removed) {
        const joined = await joinProjectByWelcome(groups, projectId);
        if (joined) {
          see(joined.keyEpoch);
          await catchUp();
        }
      }
    }
  } catch (error) {
    halt(error);
    catchUpError = error;
  }

  const repaired: number[] = [];
  const attempted = new Set<number>();
  let uploadError: unknown = null;
  let moved: SessionMoved | null = null;
  /** The key epoch this device's session is at in the current group. */
  let position: number | null;
  let stale = false;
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
  for (let round = 1; ; round++) {
    signal.throwIfAborted();
    try {
      readback = await readBack(groups, keyring, projectId, seen, signal);
      see(readback.caughtUp);
      const own = await ownSessionKeyEpoch(groups, projectId, readback.group);
      stale = own === 'stale' || own === 'unsettled';
      position = typeof own === 'number' ? own : null;
      if (position !== null && position > readback.caughtUp) {
        throw new ServerBehind(readback.caughtUp, position);
      }
    } catch (error) {
      halt(error);
      if (isNoAccess(error)) {
        return {
          projectId,
          firstKeyEpoch: null,
          caughtUpKeyEpoch: null,
          outcome: 'not-covered',
          reason: 'no-access',
          continuation: { kind: 'unchanged-by-switch' },
          missingRanges: [],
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
    see(position);
    // Only this sequence moves the session while it holds the lock: any
    // other move means the lock did not hold (a backstop).
    if (expected !== undefined && position !== expected && moved === null) {
      moved = new SessionMoved(expected ?? readback.caughtUp);
    }
    expected = position;
    const { caughtUp, missing, unopenable } = readback;
    if (round >= MAX_READBACKS || moved !== null) break;
    // The group moved on since catch-up (another device committed):
    // process those Commits too, so the epochs this device can reach are
    // its own to wrap and repair.
    if (position !== null && position < caughtUp && catchUpError === null) {
      await catchUp();
      continue;
    }
    // Repair the epoch this device's session is at, when the Worker lacks
    // it: a stored wrap is kept, so an unopenable one cannot be replaced.
    if (
      position === null ||
      !missing.includes(position) ||
      unopenable.has(position) ||
      attempted.has(position)
    ) {
      break;
    }
    attempted.add(position);
    try {
      // One read of the session's material, checked to be exactly this
      // epoch's (its own epoch, and the key and authenticator the epoch's
      // archive records).
      const material = await groups.sessions.epochMaterial(ref);
      const materialAt = readback.keyEpochBase + material.epoch;
      see(materialAt);
      if (
        materialAt !== position ||
        !(await epochMaterialMatches(groups, projectId, position, material))
      ) {
        moved = new SessionMoved(position);
        throw moved;
      }
      await postOwnEpochKeys(groups, projectId, position, material);
      repaired.push(position);
    } catch (error) {
      halt(error);
      uploadError = error;
    }
  }
  signal.throwIfAborted();

  const range = {
    projectId,
    firstKeyEpoch: readback.first,
    caughtUpKeyEpoch: readback.caughtUp,
    ...(stale ? { rejoinNeeded: true as const } : {})
  };
  const { caughtUp, missing, unopenable, reached, keyEpochBase } = readback;
  if (missing.length === 0) {
    return repaired.length > 0
      ? { ...range, outcome: 'repaired', repairedKeyEpochs: repaired }
      : { ...range, outcome: 'covered' };
  }
  const bounds = { first: readback.first, caughtUp };
  const gap = (reason: PqSwitchGapReason, error: unknown) => ({
    ...blocked(reason, error, bounds, missing),
    ...(stale ? { rejoinNeeded: true as const } : {})
  });
  // A session that moved under preparation leaves the readback describing
  // a device that no longer exists: the project blocks until it runs again.
  if (moved !== null) return gap('upload-failed', moved);
  // An epoch this device holds and the Worker lacks blocks until stored.
  if (
    position !== null &&
    missing.includes(position) &&
    !unopenable.has(position)
  ) {
    return gap(
      'upload-failed',
      uploadError ??
        new Error(
          'The server did not return the wrap this device stored again.'
        )
    );
  }
  if (position !== null && position < caughtUp && catchUpError === null) {
    // Commits arrived faster than this device processed them.
    return gap(
      'readback-failed',
      new Error(
        `The project moved on to key epoch ${caughtUp} during preparation. Prepare again.`
      )
    );
  }
  if (
    missing.includes(caughtUp) &&
    catchUpError !== null &&
    isTransport(catchUpError)
  ) {
    return gap('catch-up-failed', catchUpError);
  }
  const reachableThrough =
    [...reached].filter((e) => e <= caughtUp).sort((a, b) => b - a)[0] ?? null;
  // Each run of missing epochs on its own, newest first: who can still
  // process it is the verified membership at the newest reachable epoch
  // below it. Epochs below the group's base can never be wrapped again
  // (the Worker refuses them).
  const missingRanges: PqSwitchMissingRange[] = [];
  try {
    for (const run of runsOf(missing, keyEpochBase).reverse()) {
      const newest = run.includes(caughtUp);
      const belowBase = run[0]! < keyEpochBase;
      const reason: PqSwitchMissingRange['reason'] = newest
        ? unopenable.has(caughtUp)
          ? 'wrap-unopenable'
          : 'newest-epoch-unreached'
        : run.some((e) => unopenable.has(e))
          ? 'wrap-unopenable'
          : belowBase
            ? 'below-group-base'
            : 'archive-unreachable';
      const verifiedAt = belowBase
        ? null
        : ([...reached]
            .filter((e) => e < run[0]! && e >= keyEpochBase)
            .sort((a, b) => b - a)[0] ?? null);
      missingRanges.push({
        reason,
        keyEpochs: run,
        continuation: await continuationOf(groups, projectId, verifiedAt, {
          selfHolds: position !== null && run.includes(position),
          byMemberAdd: newest
        })
      });
    }
  } catch (error) {
    halt(error);
    // Without verified membership no continuation is proven.
    return gap('readback-failed', error);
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
    reason: missingRanges[0]!.reason,
    continuation: missingRanges[0]!.continuation,
    missingRanges,
    reachableThrough,
    missingKeyEpochs: missing,
    repairedKeyEpochs: repaired,
    ...(detail === undefined ? {} : { detail })
  };
}

/**
 * Ascending `epochs` split into runs of consecutive key epochs, also split
 * at the group's key-epoch base.
 */
function runsOf(epochs: readonly number[], keyEpochBase: number): number[][] {
  const runs: number[][] = [];
  for (const epoch of epochs) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run && last === epoch - 1 && epoch !== keyEpochBase) run.push(epoch);
    else runs.push([epoch]);
  }
  return runs;
}

/**
 * Reads the account's stored `project-key` wraps back and works out which
 * required key epochs K₁ reaches, with the reader's own resolution
 * (`ProjectKeyResolver`, which `projectKeyForEpoch` uses after its page
 * cache and session): an epoch is reached when its own wrap opens through
 * the account-key chain from K₁, or when the verified key archive of a
 * later wrapped epoch, itself reached, carries it, nearest first. A
 * failure the reader would throw (a transport error, a server mismatch)
 * is thrown here too, so the project blocks rather than counting as
 * covered on a path the reader would not take.
 */
async function readBack(
  groups: ProjectGroupContext,
  keyring: AccountKeyring,
  projectId: string,
  seen: number | null,
  signal: AbortSignal
): Promise<Readback> {
  const { group } = await groups.api.group(projectId);
  const caughtUp = group.keyEpochBase + group.epoch;
  if (seen !== null && caughtUp < seen) {
    throw new ServerBehind(caughtUp, seen);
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
  for (const wrap of wraps) {
    if (
      compareKeyIds(
        {
          generation: wrap.accountKeyGeneration,
          keySequence: wrap.accountKeySequence
        },
        keyring.preSwitch
      ) > 0
    ) {
      // A wrap under a key newer than K₁: the account rotated (or
      // switched) since preparation read it.
      throw new PqSwitchPrepareError(
        'account-changed',
        'This account’s keys changed during preparation. Reload and try again.'
      );
    }
  }
  const resolver = new ProjectKeyResolver(groups, projectId, wraps, {
    // The keyring keeps (and zeroes) what it opened, also when abandoned.
    accountKey: (id) => untilAborted(signal, keyring.open(id)!),
    archive: archivedProjectKeys
  });
  try {
    const stored = wraps.map((w) => w.keyEpoch).filter((e) => e <= caughtUp);
    const first = stored.length > 0 ? Math.min(...stored) : caughtUp;
    const reached = new Set<number>();
    const missing: number[] = [];
    for (let epoch = first; epoch <= caughtUp; epoch++) {
      if (await resolver.keyOf(epoch)) reached.add(epoch);
      else missing.push(epoch);
    }
    return {
      first,
      caughtUp,
      keyEpochBase: group.keyEpochBase,
      group,
      reached,
      unopenable: new Set(resolver.unopenable),
      missing
    };
  } finally {
    resolver.forget();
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
