/**
 * Solo MLS groups for end-to-end encrypted projects (ADR-024 Phase 4,
 * slice 4-4; roadmap L11): one group per project, every leaf a device of
 * the owner. The Worker's sequencer (`/api/e2ee/projects/:id/…`) accepts the
 * first Commit for each epoch; everything else here runs in the browser.
 *
 * - **Create.** The creating device makes the group (its leaf certified
 *   from epoch 0) and uploads, in one write: its leaf certification, the
 *   epoch-zero GroupInfo, the epoch's project key and rejoin PSK wrapped
 *   under the account key (decision D1), and the epoch's signed key archive.
 *   Creation is safe to retry: local state the server never accepted is
 *   discarded (when the upload fails, or on the next attempt after a
 *   crash), and a project another device already made a group for is
 *   joined instead.
 * - **Join an own device** (decision D3: no KeyPackages until Phase 5).
 *   The device fetches the leaf registry and builds the verified directory,
 *   the newest GroupInfo and account-wrapped rejoin PSK, and every key
 *   archive (whose epoch records form the join archive), then rejoins by
 *   external Commit. Its leaf is certified from the group's current epoch.
 * - **Commit.** A Commit travels with everything its new epoch needs: the
 *   new GroupInfo, project key and rejoin PSK under the account key, and
 *   the new key archive. Those come from a confirmed copy of the pending
 *   session (`MlsProjectSessions.previewPending`), so the server can store
 *   them atomically with the Commit. A Commit that lost its epoch is
 *   discarded, the winner processed, and the change rebuilt on top.
 * - **Catch up.** Commits after the local epoch are processed in order.
 * - **Crash recovery.** A stored pending Commit that equals the server's
 *   winner for its epoch is confirmed; otherwise it is discarded and the
 *   winner processed. A pending Commit nobody ruled on is sent again.
 * - **Keys.** The current epoch's key comes from the session; older epochs
 *   (and every epoch on a read-only approved device, which holds no leaf:
 *   decision D4) from the account-key wraps, opened through the account-key
 *   history when an older account key made them, or from a later epoch's
 *   key archive. Key epochs are a monotonic project-key generation
 *   (decision D10): key epoch = the group's key-epoch base + MLS epoch.
 * - **Device removal** (slice 4-10). Revoked devices get their per-project
 *   cutoffs (identity-signed statements, `projectRevocationCutoffs`) and
 *   named replacements in the directory; writers rotate a group past a
 *   removal before anything else (`ensureProjectRotated`), with a new
 *   dedupe secret (D8); the named replacement may rejoin a group whose last
 *   leaf of the user was revoked. An owner alone in a project may replace
 *   its group under an identity-signed reset (`resetProjectGroup`, D9).
 * - **Members** (slice 5-2). With the co-members' verified device lists
 *   (`ProjectGroupContext.members`) the directory, archives and version
 *   authorship accept their devices, with their own revocation cutoffs;
 *   a device that processes someone else's Commit posts its account's own
 *   wraps of the new epoch (`postOwnEpochKeys`); and `epochRoles` reads
 *   the roles each epoch's record holds, for checking a version's author
 *   against the role held in its own epoch.
 * - **Roles, removal and leaving** (slices 5-4, 5-5). The owner changes
 *   roles (`changeMemberRole`) and removes members (`removeMember`,
 *   `dropUsers`); every Commit states the membership change it makes for
 *   the Worker's mirror. A member leaves by a SelfRemove proposal the
 *   Worker stores (`leaveProject`); every Commit by the owner or an
 *   editor first processes and settles the proposals pending in its epoch,
 *   so writers commit departures. A viewer's Commits are limited to its
 *   own leaves (ADR-024, Amendment 2026-12-04: Commit authority by role):
 *   it settles no proposal, and its Commits wait while one is pending. A
 *   Commit
 *   that removes someone replaces the dedupe secret (decision M5) and tells
 *   `ProjectGroupContext.onMembersRemoved`.
 * - **Shared device removal** (slice 5-7). A member's removal rotates the
 *   shared projects it is in like owned ones; co-members judge its removed
 *   device by its signed cutoffs (directory, archives, authorship and
 *   `revokedCommitter`). In a shared project a revoked device no signed
 *   statement names the project for gets `UNSIGNED_SHARED_CUTOFF` in the
 *   directory, the same in every member's browser. A processed Commit
 *   that removes a co-member's own leaves (the Remove its removal's
 *   rotation carries) tells `ProjectGroupContext.onMemberDevicesRemoved`,
 *   so the owner's page can state its share links' authors again (slice
 *   5-10).
 *
 * Everything the server returns is checked before use: leaf certifications
 * against the device list (`buildDeviceDirectory`), archives against their
 * signer's certified device key, the epoch binding and the expected epoch,
 * wraps by AES-KW under their exact context.
 */
import {
  EnvelopeKey,
  accountKeySequences,
  decodeKeyArchiveBody,
  decryptProjectEnvelope,
  encodeKeyArchiveBody,
  encryptProjectEnvelope,
  epochBinding,
  fromBase64Url,
  generateAssetDedupeSecret,
  isE2eeError,
  MAX_ARCHIVED_KEYS,
  decodeMlsAuthorityManifest,
  signMlsAuthorityManifest,
  signMlsCommitSubmission,
  mlsAuthorityResetHash,
  verifyMlsAuthorityReset,
  decodeMlsAuthorityTrust,
  toHex,
  signProjectEnvelope,
  toBase64Url,
  unwrapKey,
  verifyGroupReset,
  verifyProjectEnvelopeSignature,
  wrapKey,
  type ArchivedProjectKey,
  type GroupReset,
  type KeyArchiveBody,
  type MlsAuthorityManifest,
  type ProjectEnvelopeHeaderInit,
  type RevocationCutoffHead,
  type RevocationCutoffs,
  type SignedStatement,
  type VerifiedDeviceList,
  type WrapContext
} from '@openzcad/crypto';
import type {
  CommitRequest,
  EpochChange,
  EpochAuthority,
  LeafInfo,
  ProjectRoles,
  RejoinPsk,
  SessionStatus
} from '@openzcad/mls';
import type {
  E2eeGroupResetRequest,
  E2eeGroupResetsResponse,
  E2eeCreateProjectGroupRequest,
  E2eeKeyArchiveRecord,
  E2eeKeyArchivesResponse,
  E2eeMlsCommitRecord,
  E2eeMlsCommitRequest,
  E2eeMlsCommitResponse,
  E2eeMlsCommitsResponse,
  E2eeProjectGroupRecord,
  E2eeProjectGroupResponse,
  E2eeMemberRevocationCutoffsResponse,
  E2eeProjectKeyPurpose,
  E2eeProjectKeyUploadRequest,
  E2eeProjectKeyUploadResponse,
  E2eeProjectKeyWrap,
  E2eeProjectKeysResponse,
  E2eeProjectLeavesResponse,
  E2eeMlsAddRequest,
  E2eeMlsProposalRequest,
  E2eeMlsProposalResponse,
  E2eeMlsProposalsResponse,
  E2eeMlsRoleChange,
  E2eeWelcomeResponse
} from '@openzcad/shared';
import { E2EE_COMMIT_ROLE_FORBIDDEN } from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import { retryAfterMs } from '../rateLimit';
import {
  EncryptionFlowError,
  openAccountKeyChain,
  type AccountView,
  type E2eeContext
} from './accountKeys';
import { E2eeApiError } from './e2eeApi';
import type { CertifyingDevice } from './mls/certify';
import { verifiedSelfRemoveSender } from './mls/commitContent';
import {
  groupInfoContextBytes,
  parseGroupInfoContext,
  parseSelfRemoveProposal,
  projectGroupId
} from './mls/epochRoles';
import type { DirectoryInput, LeafCertification } from './mls/directory';
import type {
  EpochMaterial,
  MlsProjectRef,
  MlsProjectSessions
} from './mls/projectSessions';
import type { ProjectAuthorityStore } from './projectAuthorityStore';
import type {
  E2eeProjectAuthorityResponse,
  E2eeSaveProjectAuthorityRequest
} from '@openzcad/shared';
import type { StoredLeaf } from './mls/sessionStore';
import { rememberProjectKey, unlockedProjectKey } from './unlockedProjectKeys';
import {
  acceptProjectAuthorityManifest,
  cachedProjectAuthorityManifest,
  cachedProjectAuthorityState,
  loadProjectAuthority,
  publishProjectAuthority,
  rememberExpectedProjectOwner,
  ProjectAuthorityError
} from './projectAuthority';
import { projectAuthorityStore } from './projectAuthorityStore';
import { getKeySessionRevision } from './keySession';
import { floorSequenceOf } from './pqFloorMarker';
import { verifyCutoffsForList } from './revocationCutoffsForFloor';

// --- API -------------------------------------------------------------------

/** A refusal from the encrypted-project routes, with its whole body. */
export class ProjectGroupApiError extends E2eeApiError {
  constructor(
    status: number,
    message: string,
    code: string | undefined,
    readonly body: Record<string, unknown>,
    retryAfterMs?: number
  ) {
    super(status, message, code, retryAfterMs);
    this.name = 'ProjectGroupApiError';
  }
}

export interface KeyQuery {
  readonly purpose?: E2eeProjectKeyPurpose;
  readonly keyEpoch?: number;
  /** Only key epochs above this one. */
  readonly after?: number;
}

export interface ProjectGroupsApi {
  authority?(projectId: string): Promise<E2eeProjectAuthorityResponse>;
  saveAuthority?(
    projectId: string,
    request: E2eeSaveProjectAuthorityRequest
  ): Promise<E2eeProjectAuthorityResponse>;
  group(projectId: string): Promise<E2eeProjectGroupResponse>;
  createGroup(
    projectId: string,
    request: E2eeCreateProjectGroupRequest
  ): Promise<E2eeProjectGroupResponse>;
  /** Every Commit that moves a member on from epoch `after`. */
  commits(projectId: string, after: number): Promise<E2eeMlsCommitsResponse>;
  submitCommit(
    projectId: string,
    request: E2eeMlsCommitRequest
  ): Promise<E2eeMlsCommitResponse>;
  leaves(projectId: string): Promise<E2eeProjectLeavesResponse>;
  keys(projectId: string, query?: KeyQuery): Promise<E2eeProjectKeysResponse>;
  archives(
    projectId: string,
    query?: Omit<KeyQuery, 'purpose'>
  ): Promise<E2eeKeyArchivesResponse>;
  /** The project's identity-authorized group resets (migration 0036). */
  resets?(projectId: string): Promise<E2eeGroupResetsResponse>;
  /**
   * Post this account's own wraps for an epoch it reached by processing
   * someone else's Commit (slice 5-2, decision D1).
   */
  postKeys?(
    projectId: string,
    request: E2eeProjectKeyUploadRequest
  ): Promise<E2eeProjectKeyUploadResponse>;
  /** The other members' revocation cutoff statements (slice 5-2). */
  memberCutoffs?(
    projectId: string
  ): Promise<E2eeMemberRevocationCutoffsResponse>;
  /** Replace a solo project's group (decision D9; migration 0036). */
  resetGroup?(
    projectId: string,
    request: E2eeGroupResetRequest
  ): Promise<E2eeProjectGroupResponse>;
  /**
   * The newest Welcome an owner's Add stored for this device (slice 5-3b,
   * migration 0038; 404 `E2EE_WELCOME_NOT_FOUND` when none).
   */
  welcome?(projectId: string, deviceId: string): Promise<E2eeWelcomeResponse>;
  /**
   * Proposals pending in a key epoch and members who left (slice 5-5,
   * migration 0039; empty with `available: false` without it).
   */
  proposals?(
    projectId: string,
    keyEpoch: number
  ): Promise<E2eeMlsProposalsResponse>;
  /** Leave: store this device's SelfRemove proposal (slice 5-5). */
  propose?(
    projectId: string,
    request: E2eeMlsProposalRequest
  ): Promise<E2eeMlsProposalResponse>;
  /**
   * The same routes with every request bound to `signal`: aborting it
   * aborts the requests in flight and refuses later ones.
   */
  withSignal?(signal: AbortSignal): ProjectGroupsApi;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function createProjectGroupsApi(
  fetcher: Fetch = desktopFetch,
  signal?: AbortSignal
): ProjectGroupsApi {
  const call = async <T>(
    path: string,
    method = 'GET',
    body?: unknown
  ): Promise<T> => {
    signal?.throwIfAborted();
    const response = await fetcher(path, {
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {})
    });
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      // A static host answers unknown routes with HTML.
    }
    if (!response.ok || payload === null || typeof payload !== 'object') {
      const details = (payload ?? {}) as Record<string, unknown>;
      throw new ProjectGroupApiError(
        response.ok ? 502 : response.status,
        typeof details.error === 'string'
          ? details.error
          : `${response.status} ${response.statusText}`,
        typeof details.code === 'string' ? details.code : undefined,
        details,
        response.status === 429 ? retryAfterMs(response.headers) : undefined
      );
    }
    return payload as T;
  };
  const base = (projectId: string) =>
    `/api/e2ee/projects/${encodeURIComponent(projectId)}`;
  const query = (values: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(values))
      if (value !== undefined) params.set(name, String(value));
    const text = params.toString();
    return text ? `?${text}` : '';
  };
  return {
    group: (projectId) => call(`${base(projectId)}/mls/group-info`),
    createGroup: (projectId, request) =>
      call(`${base(projectId)}/mls/group-info`, 'POST', request),
    commits: (projectId, after) =>
      call(`${base(projectId)}/mls/commits${query({ after })}`),
    submitCommit: (projectId, request) =>
      call(`${base(projectId)}/mls/commits`, 'POST', request),
    leaves: (projectId) => call(`${base(projectId)}/mls/leaves`),
    authority: (projectId) => call(`${base(projectId)}/authority`),
    saveAuthority: (projectId, request) =>
      call(`${base(projectId)}/authority`, 'POST', request),
    keys: (projectId, q = {}) =>
      call(
        `${base(projectId)}/keys${query({
          purpose: q.purpose,
          keyEpoch: q.keyEpoch,
          after: q.after
        })}`
      ),
    archives: (projectId, q = {}) =>
      call(
        `${base(projectId)}/keys/archives${query({
          keyEpoch: q.keyEpoch,
          after: q.after
        })}`
      ),
    resets: (projectId) => call(`${base(projectId)}/mls/resets`),
    postKeys: (projectId, request) =>
      call(`${base(projectId)}/keys`, 'POST', request),
    memberCutoffs: (projectId) => call(`${base(projectId)}/revocation-cutoffs`),
    resetGroup: (projectId, request) =>
      call(`${base(projectId)}/mls/reset`, 'POST', request),
    welcome: (projectId, deviceId) =>
      call(`${base(projectId)}/welcome${query({ deviceId })}`),
    proposals: (projectId, keyEpoch) =>
      call(`${base(projectId)}/mls/proposals${query({ keyEpoch })}`),
    propose: (projectId, request) =>
      call(`${base(projectId)}/mls/proposals`, 'POST', request),
    withSignal: (bound) => createProjectGroupsApi(fetcher, bound)
  };
}

// --- Context ---------------------------------------------------------------

export interface AccountKeyRef {
  /** A copy; this module zeroes it after use. */
  readonly key: Uint8Array;
  readonly generation: number;
  readonly keySequence: number;
}

/** The unlocked account, as this module needs it. */
export interface ProjectGroupAccount {
  readonly userId: string;
  /** This account's verified, pinned device list. */
  readonly list: VerifiedDeviceList;
  /** The identity generation of `list`; 1 when absent. */
  readonly generation?: number;
  /** The current account key and which one it is. */
  currentAccountKey(): Promise<AccountKeyRef>;
  /** An older account key, through the account-key history (a copy). */
  openAccountKey(generation: number, keySequence: number): Promise<Uint8Array>;
  /**
   * ADR-024 stage (b): a read-only historical account (an un-migrated
   * credential's K₁). It opens project keys and never wraps one.
   */
  readonly historical?: boolean;
}

export interface ProjectGroupContext {
  readonly authorityStore?: ProjectAuthorityStore;
  readonly api: ProjectGroupsApi;
  readonly sessions: MlsProjectSessions;
  readonly account: ProjectGroupAccount;
  /**
   * This device, whose signing key certifies its leaves and signs key
   * archives; null on a read-only approved device, which only reads keys.
   */
  readonly device: CertifyingDevice | null;
  /** Bound on rebuilding a Commit or rejoin that lost its epoch. */
  readonly attempts?: number;
  /**
   * This account's identity-signed revocation cutoff statements (slice
   * 4-10). Without them a revoked device has a cutoff only in groups made
   * after its revocation, and the directory refuses the rest.
   */
  readonly revocations?: RevocationStatements;
  /**
   * The project's other members' verified, pinned device lists (slice 5-2;
   * contacts and pins, slice 5-1, supply them). Without them a project is
   * solo: a leaf, archive or version of any other account is refused.
   */
  readonly members?: ProjectMemberLists;
  /**
   * Told when a Commit this device sent or processed took the last leaf of
   * other members (slice 5-5: an owner's removal or a departure), so the
   * page can offer to reissue the project's share links with new keys
   * (slice 5-10): a removed member could keep reading later snapshots of
   * links made before the removal. A returned promise is awaited before
   * the Commit's caller goes on, so a record of the removal (the owner's
   * invitation sweep never adds them back) is written before any Add this
   * device builds next. It resolves `false` (or throws) when that record
   * could not be written: the step's removal check (`removalChecks`) then
   * stays open. A throw or rejection does not undo the Commit.
   */
  readonly onMembersRemoved?: (
    removal: MembersRemoved
  ) => void | boolean | Promise<void | boolean>;
  /**
   * Durable marks, shared by every tab of this browser, around each step
   * that advances this device's state of a project this account owns by a
   * Commit (processing one, or confirming its own). The mark is written
   * before the state advances and ended only once every removal that step
   * made was recorded (`onMembersRemoved`), or once it is clear the state
   * did not advance. While one is open, the owner's invitation sweep adds
   * nobody to that project automatically: another tab that reads the
   * advanced state never replays the removal, so the record is the only
   * way it could know. A mark that cannot be written throws, and the state
   * is not advanced.
   */
  readonly removalChecks?: RemovalChecks;
  /**
   * Told when a Commit this device sent or processed removed leaves of
   * other members who keep at least one leaf (slice 5-7: a co-member's
   * device removal rotates the project by a Remove of its own revoked
   * leaves), so the owner's page can issue share-authority statements
   * that no longer name the removed devices (slice 5-10). Best effort; a
   * throw is ignored.
   */
  readonly onMemberDevicesRemoved?: (removal: MemberDevicesRemoved) => void;
  /**
   * Recheck when a new own-device leaf is absent from this account view,
   * or when the Worker refused a member Commit because this account's
   * device list moved past `account.list` (409 `E2EE_DEVICE_LIST_CHANGED`:
   * a removal or approval on another device). Every Commit built from this
   * view is refused the same way, and one built from a view that misses a
   * removal would leave the removed leaf in the group (#908 review), so
   * the page reloads its account view before committing again. Best
   * effort; a throw is ignored.
   */
  readonly onDeviceListChanged?: () => void | Promise<void>;
}

/** Other members' devices whose leaves one Commit removed (slice 5-7). */
export interface MemberDevicesRemoved {
  readonly projectId: string;
  /** The key epoch the Commit started. */
  readonly keyEpoch: number;
  readonly devices: readonly { userId: string; deviceId: string }[];
}

/** Other members who lost their last leaf in one Commit (slice 5-5). */
export interface MembersRemoved {
  readonly projectId: string;
  /** The key epoch the Commit started, which they cannot open. */
  readonly keyEpoch: number;
  readonly userIds: readonly string[];
}

/** Where co-members' verified device lists come from (slice 5-2). */
export interface ProjectMemberLists {
  /**
   * Verified, pinned device lists of the project's other members. A list
   * for this account's own user is ignored: its own list is the account's.
   */
  lists(
    projectId: string,
    historicalUsers?: readonly string[]
  ): Promise<readonly VerifiedDeviceList[]>;
}

/** Where verified revocation cutoff statements come from. */
export interface RevocationStatements {
  /**
   * Every statement of the account's current identity generation, each
   * verified against `ProjectGroupContext.account.list`.
   */
  verified(): Promise<readonly RevocationCutoffs[]>;
}

/** The account view's keys: the current one, and older ones by history. */
export function projectGroupAccount(
  ctx: E2eeContext,
  account: AccountView
): ProjectGroupAccount {
  return {
    userId: account.userId,
    list: account.list,
    generation: account.generation,
    async currentAccountKey() {
      const keySequence = accountKeySequences(account.list).at(-1)!;
      return {
        key: await openAccountKeyChain(ctx, account, keySequence),
        generation: account.generation,
        keySequence
      };
    },
    openAccountKey: (generation, keySequence) =>
      openAccountKeyChain(ctx, account, keySequence, generation)
  };
}

export type ProjectGroupErrorCode =
  | 'device-not-certified'
  /**
   * The Worker refused this account's wraps of an epoch it processed: they
   * were under an account key the account replaced at its post-quantum
   * floor or later (409 `E2EE_ACCOUNT_KEY_STALE`), or this device is
   * pending and cannot open the current key (409
   * `E2EE_PQ_UPGRADE_REQUIRED`). Catch-up stops at that epoch, so its
   * keys stay in the device's MLS session until a later upload succeeds.
   * Also this browser's own refusal to wrap under a key with a Seal 1 copy
   * or a historical key (`requireEpochWrapKey`).
   */
  | 'account-key-stale'
  | 'no-group'
  | 'no-session'
  | 'server-mismatch'
  | 'archive-invalid'
  | 'key-missing'
  | 'epoch-lost'
  /** A Commit signed by a removed device, after its removal (slice 4-10). */
  | 'removed-device'
  /** A reset refused: someone else is in the group, or no confirmation. */
  | 'reset-refused'
  /**
   * A membership change refused before it is sent (slice 5-4): not the
   * owner, not a member, or an ownership transfer.
   */
  | 'membership-refused'
  /**
   * A viewer's Commit that changes more than its own leaves, refused by
   * the Worker (403 `E2EE_COMMIT_ROLE_FORBIDDEN`; ADR-024, Amendment
   * 2026-12-04: Commit authority by role). Also an editor's, when a
   * demotion to viewer landed first.
   */
  | 'role-forbidden'
  /**
   * A viewer's Commit waits: a proposal pending in the epoch (a member's
   * departure) is the owner's or an editor's to commit first (ADR-024,
   * Amendment 2026-12-04).
   */
  | 'departure-pending';

export class ProjectGroupError extends Error {
  override readonly name = 'ProjectGroupError';
  constructor(
    readonly code: ProjectGroupErrorCode,
    message: string,
    /**
     * An `archive-invalid` whose cause is an owner identity the account no
     * longer continues, or an authority record the account dropped
     * (`ProjectAuthorityError` `identity-discontinued` and
     * `authority-withdrawn`): its message already says what to do, so it is
     * shown unwrapped.
     */
    readonly detail?: 'identity-discontinued' | 'authority-withdrawn'
  ) {
    super(message);
  }
}

/**
 * A caller holding a project's MLS lock (`MlsProjectSessions.exclusive`)
 * found a Welcome join of the project running outside it. Waiting would
 * deadlock (that join's next session operation queues behind the held
 * lock), so it is refused instead: release the lock and try again once the
 * join settled (`welcomeJoinSettled`).
 */
export class ProjectJoinBusy extends Error {
  override readonly name = 'ProjectJoinBusy';
  constructor(readonly projectId: string) {
    super(
      'Another part of this page is joining this project. Try again once it finishes.'
    );
  }
}

export interface ProjectGroupState {
  readonly epoch: number;
  readonly keyEpoch: number;
}

const DEFAULT_ATTEMPTS = 4;
const SCHEMA_VERSION = 1;

const b64 = toBase64Url;
const bytes = (text: string) => fromBase64Url(text);
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

function requireDevice(ctx: ProjectGroupContext): CertifyingDevice {
  const device = ctx.device;
  if (
    !device ||
    device.userId !== ctx.account.userId ||
    !ctx.account.list.devices.some((d) => d.deviceId === device.deviceId)
  ) {
    throw new ProjectGroupError(
      'device-not-certified',
      'Only a device certified in your device list can hold a leaf in an encrypted project. This device can read the project’s keys.'
    );
  }
  return device;
}

function refOf(
  ctx: ProjectGroupContext,
  device: CertifyingDevice,
  projectId: string
): MlsProjectRef {
  return { userId: ctx.account.userId, deviceId: device.deviceId, projectId };
}

const isApiError = (error: unknown, code: string) =>
  error instanceof E2eeApiError && error.code === code;

/**
 * The retryable refusals of an epoch's wraps (ADR-024): the Worker's, and
 * this browser's own refusal to wrap under a key with a Seal 1 copy
 * (`requireEpochWrapKey`), which catch-up settles the same way.
 */
const isEpochWrapRefusal = (error: unknown) =>
  isApiError(error, 'E2EE_ACCOUNT_KEY_STALE') ||
  isApiError(error, 'E2EE_PQ_UPGRADE_REQUIRED') ||
  (error instanceof ProjectGroupError && error.code === 'account-key-stale');

/**
 * Key epochs whose own wraps the Worker refused (`isEpochWrapRefusal`), by
 * account, device and project. Catch-up processes no further Commit while one is
 * here, since processing the next would drop the epoch's keys, and posts
 * the wraps again before it continues.
 */
const unstoredEpochWraps = new Map<string, number>();
const unstoredKey = (ctx: ProjectGroupContext, projectId: string) =>
  JSON.stringify([ctx.account.userId, ctx.device?.deviceId ?? null, projectId]);

function refuseUnstoredEpoch(keyEpoch: number): never {
  throw new ProjectGroupError(
    'account-key-stale',
    `This account's keys for epoch ${keyEpoch} were not stored: its account key changed. Reload, then try again.`
  );
}

/**
 * The session's exports for MLS epoch `epoch`, as key epoch `keyEpoch`, or
 * null when they are another epoch's: another tab of this device moved the
 * shared session on, or into a reset's replacement group, since its status
 * was read. Neither the MLS epoch number nor the group id tells a
 * replacement group apart (the id derives from the project), so the key
 * must open the server's key archive of `keyEpoch`, which that epoch's
 * committer sealed under that epoch's project key. Throws when the archive
 * cannot be read, leaving the epoch to the next try.
 */
async function ownEpochMaterial(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  keyEpoch: number,
  epoch: number
): Promise<EpochMaterial | null> {
  const material = await ctx.sessions.epochMaterial(ref);
  if (material.epoch !== epoch) return null;
  const archive = await fetchArchive(ctx, projectId, keyEpoch);
  try {
    const versionKey = await unwrapKey(
      material.projectKey,
      bytes(archive.wrappedVersionKey),
      {
        purpose: 'version-key',
        projectId,
        keyEpoch,
        kind: 'key-archive',
        versionId: archiveVersionId(keyEpoch)
      }
    );
    versionKey.fill(0);
  } catch {
    return null;
  }
  return material;
}

/**
 * The (account, device, project) whose own wraps for the session's epoch
 * this page has settled: found stored, or stored by this page. The marker
 * above lives in the page; a reload re-derives it once from what the
 * server holds.
 */
const checkedEpochWraps = new Set<string>();

/** Forgets both, as a page reload does. */
export function resetEpochWrapMarkersForTests(): void {
  unstoredEpochWraps.clear();
  checkedEpochWraps.clear();
}

/**
 * Settles the own wraps of the epoch this session is at before anything
 * moves the session on (catch-up's next Commit, or a local Commit, which
 * catches up first): posts them again when the Worker refused them, and
 * once per page, when the server holds none for that epoch (a refusal the
 * reload forgot), posts them then.
 *
 * Until they are settled the epoch is outstanding: any failure (the
 * lookup, a refusal, a failed upload) throws, so nothing moves the
 * session past it, and the next catch-up tries again. A refusal throws
 * `account-key-stale`. Resolves false, posting nothing, when the session
 * is no longer at `epoch` of `group` (`ownEpochMaterial`).
 */
async function settleEpochWraps(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  group: E2eeProjectGroupRecord,
  epoch: number
): Promise<boolean> {
  const keyEpoch = group.keyEpochBase + epoch;
  const key = unstoredKey(ctx, projectId);
  const unstored = unstoredEpochWraps.get(key);
  if (unstored !== undefined && unstored !== keyEpoch) {
    // The session moved on elsewhere (another tab); nothing here to keep.
    unstoredEpochWraps.delete(key);
  }
  if (!unstoredEpochWraps.has(key)) {
    if (!ctx.api.postKeys || checkedEpochWraps.has(key)) return true;
    const stored = await ctx.api.keys(projectId, { keyEpoch });
    const purposes = new Set(
      stored.wraps
        .filter((wrap) => wrap.keyEpoch === keyEpoch)
        .map((wrap) => wrap.purpose)
    );
    if (purposes.has('project-key') && purposes.has('rejoin-psk')) {
      checkedEpochWraps.add(key);
      return true;
    }
    unstoredEpochWraps.set(key, keyEpoch);
  }
  const material = await ownEpochMaterial(ctx, ref, projectId, keyEpoch, epoch);
  if (!material) return false;
  try {
    await postOwnEpochKeys(ctx, projectId, keyEpoch, material);
  } catch (error) {
    if (isEpochWrapRefusal(error)) refuseUnstoredEpoch(keyEpoch);
    throw error;
  }
  unstoredEpochWraps.delete(key);
  checkedEpochWraps.add(key);
  return true;
}

async function fetchGroup(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<E2eeProjectGroupRecord> {
  try {
    return (await ctx.api.group(projectId)).group;
  } catch (error) {
    if (isApiError(error, 'E2EE_GROUP_NOT_FOUND')) {
      throw new ProjectGroupError(
        'no-group',
        'This encrypted project has no MLS group yet.'
      );
    }
    throw error;
  }
}

/** The project's group, or null when it has none yet. */
async function serverGroup(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<E2eeProjectGroupRecord | null> {
  try {
    return await fetchGroup(ctx, projectId);
  } catch (error) {
    if (error instanceof ProjectGroupError && error.code === 'no-group')
      return null;
    throw error;
  }
}

/**
 * This device's leaf when it holds in-group MLS state the server's group
 * never accepted: the leaf is missing from the project's leaf registry
 * although the project has a group. That is a group this device made whose
 * creation never landed (a crash or a closed page before the upload
 * settled) while another device's creation did. Such state must never be
 * caught up or committed from, since the server cannot tell its Commits
 * from the real group's. A provisional rejoin is left to recovery, and
 * with no group on the server nothing is decided here.
 */
async function foreignLocalState(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string
): Promise<StoredLeaf | null> {
  const leaf = await ctx.sessions.leaf(ref);
  if (!leaf) return null;
  const status = await ctx.sessions.status(ref);
  if (!status.inGroup || status.pendingRejoin) return null;
  const key = b64(leaf.signatureKey);
  const { leaves } = await ctx.api.leaves(projectId);
  const registered = leaves.some(
    (l) =>
      l.userId === ref.userId &&
      l.deviceId === ref.deviceId &&
      l.leafKey === key
  );
  if (registered) return null;
  return (await serverGroup(ctx, projectId)) ? leaf : null;
}

/**
 * This account's device list and the project's other members' (slice 5-2),
 * one per user. Without `ctx.members` the project is solo.
 */
export async function projectDeviceLists(
  ctx: ProjectGroupContext,
  projectId: string,
  historicalUsers?: readonly string[]
): Promise<VerifiedDeviceList[]> {
  const own = ctx.account.list;
  const lists = [own];
  if (!ctx.members) return lists;
  for (const list of await ctx.members.lists(projectId, historicalUsers)) {
    if (list.userId === own.userId) continue;
    if (lists.some((known) => known.userId === list.userId)) {
      throw new ProjectGroupError(
        'server-mismatch',
        `Two device lists were given for ${list.userId}.`
      );
    }
    lists.push(list);
  }
  return lists;
}

/**
 * The verified directory input: every member's device list (slice 5-2;
 * a solo project's is the owner's alone) and every leaf the registry
 * holds. A leaf of an account whose list is not given is refused visibly,
 * not dropped.
 */
async function directoryFor(
  ctx: ProjectGroupContext,
  projectId: string,
  known?: E2eeProjectGroupRecord
): Promise<DirectoryInput> {
  const lists = await projectDeviceLists(ctx, projectId);
  const revocationCutoffs = await directoryCutoffs(
    ctx,
    projectId,
    lists,
    known
  );
  const { leaves } = await ctx.api.leaves(projectId);
  const own = ctx.account.list;
  if (
    leaves.some(
      (leaf) =>
        leaf.userId === own.userId &&
        !own.devices.some((device) => device.deviceId === leaf.deviceId) &&
        !own.revoked.some(
          (device) => device.kind === 'device' && device.id === leaf.deviceId
        )
    )
  ) {
    // A sibling may have enrolled since this view opened. Recheck signed
    // account authority, but keep this operation's directory unchanged:
    // the unrecognized certification must still fail closed.
    try {
      await ctx.onDeviceListChanged?.();
    } catch {
      // Directory verification below still owns the refusal.
    }
  }
  const certifications: LeafCertification[] = leaves.map((leaf) => {
    if (!lists.some((list) => list.userId === leaf.userId)) {
      throw new ProjectGroupError(
        'server-mismatch',
        lists.length === 1
          ? 'The leaf registry of a solo project names another account.'
          : 'The leaf registry names an account that is not a member of this project.'
      );
    }
    return {
      userId: leaf.userId,
      deviceId: leaf.deviceId,
      leafKey: bytes(leaf.leafKey),
      certification: bytes(leaf.certification)
    };
  });
  return { lists, certifications, revocationCutoffs };
}

// --- Revocation cutoffs (slice 4-10) ---------------------------------------

/**
 * A revoked device's cutoff in one project: the first key epoch it must not
 * know, and the newest head the revoking browser had accepted (its versions
 * are accepted only up to that head and below that key epoch).
 */
export interface ProjectCutoff {
  readonly keyEpoch: number;
  readonly head: RevocationCutoffHead | null;
  /** True when it comes from a signed statement naming this project. */
  readonly signed: boolean;
}

const revokedDevices = (list: VerifiedDeviceList) =>
  list.revoked.filter((r) => r.kind === 'device');

/** The account key (generation, sequence) that made a group's epoch-0 wrap. */
const baseWrapKeys = new Map<
  string,
  { generation: number; keySequence: number }
>();

async function baseWrapKey(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord
): Promise<{ generation: number; keySequence: number } | null> {
  const id = JSON.stringify([ctx.account.userId, projectId, group.groupId]);
  const known = baseWrapKeys.get(id);
  if (known) return known;
  const found = await openedBaseWrapKey(ctx, projectId, group);
  if (found) baseWrapKeys.set(id, found);
  return found;
}

async function openedBaseWrapKey(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord
): Promise<{ generation: number; keySequence: number } | null> {
  const keyEpoch = group.keyEpochBase;
  const { wraps } = await ctx.api.keys(projectId, {
    keyEpoch,
    purpose: 'project-key'
  });
  const wrap = wraps.find(
    (w) => w.keyEpoch === keyEpoch && w.purpose === 'project-key'
  );
  if (!wrap) return null;
  // It must open under the key it names: only a holder of that key made it.
  const key = await openWrap(
    ctx,
    wrap,
    projectKeyContext(ctx.account.userId, projectId, keyEpoch)
  ).catch(() => null);
  if (!key) return null;
  key.fill(0);
  return {
    generation: wrap.accountKeyGeneration,
    keySequence: wrap.accountKeySequence
  };
}

/**
 * Every revoked device's cutoff in this project, by device id:
 *
 * 1. the identity-signed statement of the entry that revoked it, when that
 *    statement names the project; otherwise
 * 2. the start of the current group, when that group's epoch-0 project key
 *    was wrapped under an account key from the revoking entry or later:
 *    the revoked device never held that key (the removal rotated it), so it
 *    knows nothing of this group.
 *
 * A revoked device with neither has no entry, and the directory (and
 * version authorship) refuse it rather than guess.
 */
export async function projectRevocationCutoffs(
  ctx: ProjectGroupContext,
  projectId: string,
  known?: E2eeProjectGroupRecord
): Promise<Map<string, ProjectCutoff>> {
  const out = new Map<string, ProjectCutoff>();
  const revoked = revokedDevices(ctx.account.list);
  if (revoked.length === 0) return out;
  const statements = ctx.revocations ? await ctx.revocations.verified() : [];
  let group = known;
  let base: { generation: number; keySequence: number } | null | undefined;
  const generation = currentGeneration(ctx);
  for (const device of revoked) {
    const named = statements
      .filter((s) => s.entrySequence === device.revokedAt)
      .flatMap((s) => s.cutoffs.filter((c) => c.projectId === projectId))
      .sort((a, b) => b.cutoffEpoch - a.cutoffEpoch)[0];
    if (named) {
      out.set(device.id, {
        keyEpoch: named.cutoffEpoch,
        head: named.head ?? null,
        signed: true
      });
      continue;
    }
    group ??= await fetchGroup(ctx, projectId).catch(() => undefined);
    if (!group) continue;
    if (base === undefined) base = await baseWrapKey(ctx, projectId, group);
    if (
      base &&
      base.generation === generation &&
      base.keySequence >= device.revokedAt
    ) {
      out.set(device.id, {
        keyEpoch: group.keyEpochBase,
        head: null,
        signed: false
      });
    }
  }
  return out;
}

/** The account's identity generation, as the account key names it. */
function currentGeneration(ctx: ProjectGroupContext): number {
  return ctx.account.generation ?? 1;
}

/**
 * The identity generation of a verified device list a reset is checked
 * against: this account's own, or what the lookup that served a
 * co-member's list reported (`VerifiedDeviceList.generation`). The lookup's
 * generation is not signed: the server could relabel it. A reset still has
 * to be signed by the list's identity key and name that generation, so the
 * server cannot forge one, but the generation is not independently
 * authenticated (see `inspectContact`).
 */
function listGeneration(
  ctx: Pick<ProjectGroupContext, 'account'>,
  list: VerifiedDeviceList
): number | undefined {
  return list.userId === ctx.account.userId
    ? (ctx.account.generation ?? 1)
    : list.generation;
}

/**
 * The MLS cutoff of a shared project's revoked device that no signed
 * statement names the project for (slice 5-7): every epoch so far, as if
 * the device knew every rejoin PSK. The policy then refuses that account's
 * External Commits by rejoin PSK in this project (`rejoin-psk-before-
 * revocation`), and nothing else: its devices holding leaves keep working,
 * the project stays usable for everyone, and the device itself signs
 * nothing anyone accepts, since it is revoked. See `directoryCutoffs`.
 */
export const UNSIGNED_SHARED_CUTOFF = Number.MAX_SAFE_INTEGER;

/**
 * The directory's cutoffs: MLS epochs of the current group (never below 0).
 *
 * In a solo project (only this account's list) a revoked device has the
 * cutoff its identity-signed statement names, or the start of a group made
 * after its revocation (`projectRevocationCutoffs`), and none otherwise, so
 * the directory refuses it (slice 4-10).
 *
 * In a shared project every member's browser must reach the same cutoffs,
 * or a Commit one accepts is one another refuses and that browser stops.
 * So only what every member can verify counts: each account's statements
 * naming the project. A revoked device of any account (this one included)
 * that no statement names the project for gets `UNSIGNED_SHARED_CUTOFF`
 * instead of refusing the directory (the slice 5-2 gap, closed in 5-7).
 * Typical cases: a device revoked before its account joined the project
 * (statements only name projects that existed then), or one revoked by a
 * removal that never stored a statement naming the project. Neither the
 * derivation from this account's own wraps nor a guess of 0 is used here:
 * the others cannot check the first, and the second could let a sibling
 * rejoin with a PSK the revoked device knows. Until a statement names the
 * project, such an account's further devices join only by a Welcome.
 */
async function directoryCutoffs(
  ctx: ProjectGroupContext,
  projectId: string,
  lists: readonly VerifiedDeviceList[],
  known?: E2eeProjectGroupRecord
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  const shared = lists.length > 1;
  let group = known;
  const toEpochs = async (
    list: VerifiedDeviceList,
    cutoffs: ReadonlyMap<string, ProjectCutoff>
  ) => {
    group ??= await fetchGroup(ctx, projectId);
    const devices = new Map<string, number>();
    for (const [deviceId, cutoff] of cutoffs) {
      if (shared && !cutoff.signed) continue;
      devices.set(deviceId, Math.max(0, cutoff.keyEpoch - group.keyEpochBase));
    }
    if (shared) {
      for (const revoked of revokedDevices(list)) {
        if (!devices.has(revoked.id)) {
          devices.set(revoked.id, UNSIGNED_SHARED_CUTOFF);
        }
      }
    }
    return devices;
  };
  let own = new Map<string, number>();
  if (revokedDevices(ctx.account.list).length) {
    group ??= await fetchGroup(ctx, projectId);
    own = await toEpochs(
      ctx.account.list,
      await projectRevocationCutoffs(ctx, projectId, group)
    );
  }
  out.set(ctx.account.userId, own);
  const members = await memberRevocationCutoffs(ctx, projectId, lists);
  for (const list of lists) {
    if (list.userId === ctx.account.userId) continue;
    const cutoffs = members.get(list.userId);
    if (cutoffs || revokedDevices(list).length) {
      out.set(list.userId, await toEpochs(list, cutoffs ?? new Map()));
    }
  }
  return out;
}

/**
 * The project's other members' revoked devices' cutoffs (slice 5-2), by
 * user and device: from each member's identity-signed statements naming
 * this project, verified against that member's list. Since slice 5-7 a
 * member's removal signs a cutoff for every project it is in. A revoked
 * device without one has no entry here: version authorship refuses its
 * versions, and the directory gives it `UNSIGNED_SHARED_CUTOFF`.
 */
export async function memberRevocationCutoffs(
  ctx: ProjectGroupContext,
  projectId: string,
  lists?: readonly VerifiedDeviceList[],
  /**
   * Rethrow a failed read instead of treating it as no statements. A write
   * must not take "the cutoffs could not be read" for "none exists".
   */
  { failClosed = false }: { failClosed?: boolean } = {}
): Promise<Map<string, Map<string, ProjectCutoff>>> {
  const out = new Map<string, Map<string, ProjectCutoff>>();
  const others = (lists ?? (await projectDeviceLists(ctx, projectId))).filter(
    (list) =>
      list.userId !== ctx.account.userId && revokedDevices(list).length > 0
  );
  if (others.length === 0 || !ctx.api.memberCutoffs) return out;
  const read = ctx.api.memberCutoffs(projectId);
  const { statements } = failClosed
    ? await read
    : await read.catch(() => ({ statements: [] }));
  for (const list of others) {
    const verified: RevocationCutoffs[] = [];
    for (const record of statements) {
      if (record.userId !== list.userId) continue;
      const value = await verifyCutoffsForList(
        {
          statement: bytes(record.statement),
          signature: bytes(record.signature)
        },
        list,
        { generation: record.generation }
      ).catch(() => null);
      if (value) verified.push(value);
    }
    const devices = new Map<string, ProjectCutoff>();
    for (const device of revokedDevices(list)) {
      const named = verified
        .filter((s) => s.entrySequence === device.revokedAt)
        .flatMap((s) => s.cutoffs.filter((c) => c.projectId === projectId))
        .sort((a, b) => b.cutoffEpoch - a.cutoffEpoch)[0];
      if (named) {
        devices.set(device.id, {
          keyEpoch: named.cutoffEpoch,
          head: named.head ?? null,
          signed: true
        });
      }
    }
    out.set(list.userId, devices);
  }
  return out;
}

/** A new group is made after every revocation its creator's list holds. */
function newGroupCutoffs(
  ctx: ProjectGroupContext
): Map<string, Map<string, number>> {
  return new Map([
    [
      ctx.account.userId,
      new Map(revokedDevices(ctx.account.list).map((r) => [r.id, 0]))
    ]
  ]);
}

// --- Keys and wraps --------------------------------------------------------

const projectKeyContext = (
  userId: string,
  projectId: string,
  keyEpoch: number
): WrapContext => ({ purpose: 'project-key', userId, projectId, keyEpoch });

/**
 * A rejoin PSK's wrap binds its key epoch, the row it is stored and looked
 * up by, not its MLS epoch: MLS epochs restart at 0 after a group reset
 * (slice 4-10), key epochs never do (decision D10).
 */
const rejoinPskContext = (
  userId: string,
  projectId: string,
  keyEpoch: number
): WrapContext => ({ purpose: 'rejoin-psk', userId, projectId, keyEpoch });

/**
 * Refuses to wrap an epoch key or rejoin PSK under `account` when it has a
 * Seal 1 copy (ADR-024, Per-account switch step 3): once the account has
 * switched, as its verified list or this browser's floor marker says, only
 * a key the floor or a later rotation introduced (K₂ on) may wrap one. A
 * historical key never wraps anything. Before the switch every key is a
 * Seal 1 key and wraps as before.
 */
export function requireEpochWrapKey(
  account: ProjectGroupAccount,
  key: Pick<AccountKeyRef, 'generation' | 'keySequence'>
): void {
  if (account.historical) {
    throw new ProjectGroupError(
      'account-key-stale',
      'A key opened by a credential set up before the post-quantum upgrade only reads.'
    );
  }
  const list = account.list as VerifiedDeviceList & {
    readonly floor?: { readonly sequence: number } | null;
  };
  const floor = floorSequenceOf(account.userId, list);
  if (floor === null) return;
  // The marker is per user: a replacement identity starts at a floor of
  // its own (sequence 0), so a key of an older generation is stale too.
  const generation = account.generation ?? 1;
  if (key.generation < generation || key.keySequence < floor) {
    throw new ProjectGroupError(
      'account-key-stale',
      'This account switched to post-quantum keys; reload it before storing project keys.'
    );
  }
}

/** The project key and rejoin PSK of `keyEpoch` under the current account key. */
async function wrapEpochKeys(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  projectKey: Uint8Array,
  psk: RejoinPsk
): Promise<E2eeProjectKeyWrap[]> {
  const account = await ctx.account.currentAccountKey();
  try {
    requireEpochWrapKey(ctx.account, account);
    const userId = ctx.account.userId;
    const common = {
      keyEpoch,
      accountKeyGeneration: account.generation,
      accountKeySequence: account.keySequence
    };
    return [
      {
        ...common,
        purpose: 'project-key',
        wrapped: b64(
          await wrapKey(
            account.key,
            projectKey,
            projectKeyContext(userId, projectId, keyEpoch)
          )
        )
      },
      {
        ...common,
        purpose: 'rejoin-psk',
        wrapped: b64(
          await wrapKey(
            account.key,
            psk.secret,
            rejoinPskContext(userId, projectId, keyEpoch)
          )
        )
      }
    ];
  } finally {
    account.key.fill(0);
  }
}

/** Opens one of this account's wraps with whichever account key made it. */
async function openWrap(
  ctx: ProjectGroupContext,
  wrap: E2eeProjectKeyWrap,
  context: WrapContext
): Promise<Uint8Array> {
  const current = await ctx.account.currentAccountKey();
  let key = current.key;
  try {
    if (
      wrap.accountKeyGeneration !== current.generation ||
      wrap.accountKeySequence !== current.keySequence
    ) {
      key = await ctx.account.openAccountKey(
        wrap.accountKeyGeneration,
        wrap.accountKeySequence
      );
    }
    return await unwrapKey(key, bytes(wrap.wrapped), context);
  } finally {
    current.key.fill(0);
    key.fill(0);
  }
}

/** Project and account pairs whose own session is being synchronized. */
const syncing = new Set<string>();

/**
 * Bring this device's own session up to `keyEpoch` before a read gives up
 * on it (slice 5-3b; the slice 5-2 gap). Wraps of an epoch exist for this
 * account only once one of its devices processed that epoch, and roles of
 * an epoch come from its key archive (under that epoch's key) or from this
 * device's own session at it. So a device whose session is behind a
 * member's Commit, an External Commit of their other device above all,
 * catches up here (processing posts the account's own wraps of the epoch),
 * and a device whose KeyPackage an owner's Add consumed joins by its
 * Welcome. True when the session moved; any failure leaves the read as it
 * was.
 */
async function syncOwnSession(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<boolean> {
  const device = ctx.device;
  if (!device) return false;
  const ref = refOf(ctx, device, projectId);
  const id = JSON.stringify([ref.userId, projectId]);
  if (syncing.has(id)) return false;
  syncing.add(id);
  try {
    if (!(await ctx.sessions.leaf(ref))) return false;
    const status = await ctx.sessions.status(ref);
    if (!status.inGroup) {
      if (status.removed || status.pendingRejoin) return false;
      return (await joinProjectByWelcome(ctx, projectId)) !== null;
    }
    if (status.epoch === null || status.pendingCommit) return false;
    const group = await fetchGroup(ctx, projectId);
    const own = group.keyEpochBase + status.epoch;
    if (keyEpoch <= own || keyEpoch > group.keyEpochBase + group.epoch) {
      return false;
    }
    const caught = await catchUpProjectGroup(ctx, projectId);
    return caught.keyEpoch > own;
  } catch {
    return false;
  } finally {
    syncing.delete(id);
  }
}

/**
 * Opens one of this account's `project-key` wraps, or null when the wrap
 * does not open: its account key is one the history no longer reaches
 * (`missing-wrap`), or the wrap does not authenticate under it. Any other
 * failure (a lock, the history read) is thrown. `accountKey` opens the
 * named account key instead of `ctx.account` (the caller keeps it).
 */
export async function openProjectKeyWrap(
  ctx: ProjectGroupContext,
  projectId: string,
  wrap: E2eeProjectKeyWrap,
  accountKey?: (id: {
    readonly generation: number;
    readonly keySequence: number;
  }) => Promise<Uint8Array>
): Promise<Uint8Array | null> {
  let key: Uint8Array;
  let owned = false;
  try {
    if (accountKey) {
      key = await accountKey({
        generation: wrap.accountKeyGeneration,
        keySequence: wrap.accountKeySequence
      });
    } else {
      const current = await ctx.account.currentAccountKey();
      key = current.key;
      owned = true;
      if (
        wrap.accountKeyGeneration !== current.generation ||
        wrap.accountKeySequence !== current.keySequence
      ) {
        current.key.fill(0);
        key = await ctx.account.openAccountKey(
          wrap.accountKeyGeneration,
          wrap.accountKeySequence
        );
      }
    }
  } catch (error) {
    if (error instanceof EncryptionFlowError && error.code === 'missing-wrap') {
      return null;
    }
    throw error;
  }
  try {
    return await unwrapKey(
      key,
      bytes(wrap.wrapped),
      projectKeyContext(ctx.account.userId, projectId, wrap.keyEpoch)
    );
  } catch (error) {
    if (isE2eeError(error, 'authentication-failed')) return null;
    throw error;
  } finally {
    if (owned) key.fill(0);
  }
}

/**
 * This device's own session's project key for `keyEpoch`, from one read of
 * its material, or null unless that material is proven to be `keyEpoch`'s:
 * its epoch is `keyEpoch` in the server's current group, and it opens
 * `keyEpoch`'s verified key archive to the same epoch authenticator. A
 * status read before it is only a hint: another tab may process a Commit
 * in between, and its newer key must not stand in for the epoch asked. A
 * session's own epoch numbering proves nothing either, in any generation:
 * a solo owner's reset stores the replacement group's session (at its
 * epoch 0) before the Worker learns of the reset, so for a while the
 * Worker still reports the old group and the new session's epoch 0 would
 * read as the old group's.
 */
async function sessionKeyAt(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  group: E2eeProjectGroupRecord,
  keyEpoch: number
): Promise<Uint8Array | null> {
  const material = await ctx.sessions.epochMaterial(ref);
  const exact =
    group.keyEpochBase + material.epoch === keyEpoch &&
    (await epochMaterialMatches(ctx, ref.projectId, keyEpoch, material));
  if (exact) return material.projectKey;
  material.projectKey.fill(0);
  return null;
}

/**
 * Whether this device's session can export keys: a member of a group, with
 * no Welcome join or rejoin archive left provisional (`beginJoin` stores
 * one before the history is verified, and a page closed in between leaves
 * it so; MLS refuses to export from it).
 */
const settledSession = (status: {
  readonly inGroup: boolean;
  readonly epoch: number | null;
  readonly pendingJoin: boolean;
  readonly pendingArchive: boolean;
}) =>
  status.inGroup &&
  status.epoch !== null &&
  !status.pendingJoin &&
  !status.pendingArchive;

/**
 * The key epoch this device's own session is at in `group`, the server's
 * current group: null without a session in it (or with a Commit of its own
 * pending), `'unsettled'` for a session holding a provisional Welcome join
 * (or rejoin archive) a closed page left, which can export nothing, and
 * `'stale'` for a session that is not the current group's at all: from a
 * group a reset replaced, or from a reset's replacement group the Worker
 * has not accepted yet. Either way its MLS epoch says nothing about the
 * current group's position. The session's material must open its epoch's
 * verified archive to the same authenticator (as `requireCurrentGeneration`
 * checks before processing), in every generation; a generation-0 session
 * ahead of the Worker's group is reported as its position (no earlier
 * group exists, so the Worker is behind). Transport failures are thrown.
 */
export async function ownSessionKeyEpoch(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord
): Promise<number | 'stale' | 'unsettled' | null> {
  if (!ctx.device) return null;
  const ref = refOf(ctx, ctx.device, projectId);
  if (!(await ctx.sessions.leaf(ref))) return null;
  const status = await ctx.sessions.status(ref);
  if (status.inGroup && (status.pendingJoin || status.pendingArchive)) {
    return 'unsettled';
  }
  if (!settledSession(status) || status.pendingCommit) return null;
  const epoch = status.epoch!;
  if (epoch > group.epoch) {
    return group.generation === 0 ? group.keyEpochBase + epoch : 'stale';
  }
  const material = await ctx.sessions.epochMaterial(ref);
  try {
    const keyEpoch = group.keyEpochBase + material.epoch;
    return (await epochMaterialMatches(ctx, projectId, keyEpoch, material))
      ? keyEpoch
      : 'stale';
  } finally {
    material.projectKey.fill(0);
  }
}

/** This account's `project-key` wraps above `keyEpoch`, ascending. */
async function wrapsAbove(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<E2eeProjectKeyWrap[]> {
  const wraps: E2eeProjectKeyWrap[] = [];
  let after = keyEpoch;
  for (;;) {
    const page = await ctx.api.keys(projectId, {
      after,
      purpose: 'project-key'
    });
    const found = page.wraps.filter(
      (w) => w.purpose === 'project-key' && w.keyEpoch > after
    );
    wraps.push(...found);
    if (!page.more || found.length === 0) return wraps;
    after = Math.max(...found.map((w) => w.keyEpoch));
  }
}

/** Opens one epoch's key archive: the keys it carries, verified. */
export type ProjectKeyArchiveOpener = (
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  projectKey: Uint8Array
) => Promise<Map<number, Uint8Array>>;

export interface ProjectKeyResolverOptions {
  /**
   * Opens a wrap's account key (the caller keeps it); `ctx.account` by
   * default. The post-quantum switch's readback opens through K₁'s chain.
   */
  readonly accountKey?: (id: {
    readonly generation: number;
    readonly keySequence: number;
  }) => Promise<Uint8Array>;
  /**
   * A key already verified for the epoch (the page cache), tried before
   * its wrap: a copy the resolver owns and zeroes with its own.
   */
  readonly cached?: (keyEpoch: number) => Uint8Array | null | undefined;
  /**
   * A key exported from this device's own session, tried only when the
   * epoch's stored wrap does not open, and only as `sessionKeyAt` proves
   * it (one read of the material, at exactly that epoch): a copy the
   * resolver owns.
   */
  readonly session?: (keyEpoch: number) => Promise<Uint8Array | null>;
  /** `archivedProjectKeys` by default (injectable for unit tests). */
  readonly archive?: ProjectKeyArchiveOpener;
}

/**
 * Resolves this account's project keys from its stored `project-key` wraps
 * and the verified key archives of later wrapped epochs. It is the one
 * rule both a reader (`projectKeyForEpoch`, after its page cache and
 * session) and the post-quantum switch's readback (`pqSwitchPrepare.ts`)
 * apply, so an epoch the readback counts as covered is one a fresh reader
 * opens.
 *
 * An epoch resolves from its own wrap, else from the later wrapped epochs
 * nearest first, each through its own resolved key and its archive. Each
 * epoch and each archive is resolved at most once per resolver, failures
 * included, so a resolver costs O(epochs) requests however many wraps fail.
 * Only a wrap that does not open (`openProjectKeyWrap` null) and an archive
 * that is missing or does not verify (`archive-invalid`) are passed over.
 * Anything else is thrown, never skipped: a transport failure (a 503 says
 * nothing about what the archive carries; the caller retries), a server
 * mismatch, or an account-level refusal (`archive-invalid` with a
 * `detail`). Keys it returns stay its own until `forget()` zeroes them.
 */
export class ProjectKeyResolver {
  private readonly wraps: ReadonlyMap<number, E2eeProjectKeyWrap>;
  /** Wrapped key epochs, ascending. */
  private readonly epochs: readonly number[];
  private readonly keys = new Map<number, Promise<Uint8Array | null>>();
  private readonly archives = new Map<
    number,
    Promise<Map<number, Uint8Array> | null>
  >();
  private readonly owned: Uint8Array[] = [];
  private readonly unopened = new Set<number>();

  /** `wraps`: every stored `project-key` wrap above the epochs asked about. */
  constructor(
    private readonly ctx: ProjectGroupContext,
    private readonly projectId: string,
    wraps: readonly E2eeProjectKeyWrap[],
    private readonly options: ProjectKeyResolverOptions = {}
  ) {
    const byEpoch = new Map<number, E2eeProjectKeyWrap>();
    for (const wrap of wraps) {
      if (wrap.purpose === 'project-key' && !byEpoch.has(wrap.keyEpoch)) {
        byEpoch.set(wrap.keyEpoch, wrap);
      }
    }
    this.wraps = byEpoch;
    this.epochs = [...byEpoch.keys()].sort((a, b) => a - b);
  }

  /** Key epochs whose stored wrap did not open (so far). */
  get unopenable(): ReadonlySet<number> {
    return this.unopened;
  }

  /** The key of `keyEpoch`, or null when nothing this account holds opens it. */
  keyOf(keyEpoch: number): Promise<Uint8Array | null> {
    let key = this.keys.get(keyEpoch);
    if (!key) {
      key = this.resolve(keyEpoch);
      this.keys.set(keyEpoch, key);
    }
    return key;
  }

  /** The key of `keyEpoch` from a later wrapped epoch's archive only. */
  async fromArchives(keyEpoch: number): Promise<Uint8Array | null> {
    for (const later of this.epochs) {
      if (later <= keyEpoch) continue;
      const carried = await this.archiveOf(later);
      const found = carried?.get(keyEpoch);
      if (found) return found;
    }
    return null;
  }

  /** Zeroes every key this resolver opened. */
  forget(): void {
    for (const key of this.owned) key.fill(0);
    this.owned.length = 0;
  }

  private async resolve(keyEpoch: number): Promise<Uint8Array | null> {
    const own = (key: Uint8Array) => {
      this.owned.push(key);
      return key;
    };
    const cached = this.options.cached?.(keyEpoch);
    if (cached) return own(cached);
    const wrap = this.wraps.get(keyEpoch);
    if (wrap) {
      const opened = await openProjectKeyWrap(
        this.ctx,
        this.projectId,
        wrap,
        this.options.accountKey
      );
      if (opened) return own(opened);
      this.unopened.add(keyEpoch);
    }
    const session = await this.options.session?.(keyEpoch);
    if (session) return own(session);
    return this.fromArchives(keyEpoch);
  }

  private archiveOf(keyEpoch: number): Promise<Map<number, Uint8Array> | null> {
    let carried = this.archives.get(keyEpoch);
    if (!carried) {
      carried = (async () => {
        const key = await this.keyOf(keyEpoch);
        if (!key) return null;
        try {
          const keys = await (this.options.archive ?? archivedProjectKeys)(
            this.ctx,
            this.projectId,
            keyEpoch,
            key
          );
          this.owned.push(...keys.values());
          return keys;
        } catch (error) {
          if (
            error instanceof ProjectGroupError &&
            error.code === 'archive-invalid' &&
            error.detail === undefined
          ) {
            return null;
          }
          throw error;
        }
      })();
      this.archives.set(keyEpoch, carried);
    }
    return carried;
  }
}

/**
 * The project key of `keyEpoch`: the page cache, the account-key wrap
 * (decision D1; the only source on a read-only approved device, D4), the
 * local session when it is at that epoch, or a later epoch's key archive.
 * Before the local session and the archives, a device whose own session is
 * behind `keyEpoch`, or holds a KeyPackage an Add consumed, synchronizes
 * (`syncOwnSession`) and looks again.
 */
export async function projectKeyForEpoch(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<Uint8Array> {
  const userId = ctx.account.userId;
  const cached = unlockedProjectKey(userId, projectId, keyEpoch);
  if (cached) return cached;
  const remember = (key: Uint8Array) => {
    rememberProjectKey(userId, projectId, keyEpoch, key);
    return key;
  };
  const wrapped = async () => {
    const { wraps } = await ctx.api.keys(projectId, {
      keyEpoch,
      purpose: 'project-key'
    });
    const wrap = wraps.find(
      (w) => w.keyEpoch === keyEpoch && w.purpose === 'project-key'
    );
    // A wrap that does not open falls through to the other sources, as a
    // missing one does (the post-quantum switch's readback, which decides
    // what a historical credential reaches, applies the same rule).
    return wrap ? openProjectKeyWrap(ctx, projectId, wrap) : null;
  };
  const first = await wrapped();
  if (first) return remember(first);
  if (await syncOwnSession(ctx, projectId, keyEpoch)) {
    const synced = unlockedProjectKey(userId, projectId, keyEpoch);
    if (synced) return synced;
    const again = await wrapped();
    if (again) return remember(again);
  }
  // This device's own session, after the stored wrap: its key when it is
  // at `keyEpoch`, and a source of its epoch's key for the archives below.
  // The status read is only a hint of where the session is; the key comes
  // from one read of its material, checked to be that epoch's.
  let session: {
    readonly keyEpoch: number;
    readonly ref: MlsProjectRef;
    readonly group: E2eeProjectGroupRecord;
  } | null = null;
  if (ctx.device) {
    const ref = refOf(ctx, ctx.device, projectId);
    if (await ctx.sessions.leaf(ref)) {
      const status = await ctx.sessions.status(ref);
      const group = await fetchGroup(ctx, projectId);
      if (settledSession(status)) {
        session = { keyEpoch: group.keyEpochBase + status.epoch!, ref, group };
        if (session.keyEpoch === keyEpoch) {
          const own = await sessionKeyAt(ctx, ref, group, keyEpoch);
          if (own) return remember(own);
        }
      }
    }
  }
  // A later epoch's archive carries every earlier key: the nearest later
  // wrapped epoch whose key resolves and whose verified archive carries it,
  // by the rule the post-quantum switch's readback checks
  // (`ProjectKeyResolver`: each epoch and archive at most once).
  const resolver = new ProjectKeyResolver(
    ctx,
    projectId,
    await wrapsAbove(ctx, projectId, keyEpoch),
    {
      cached: (epoch) => unlockedProjectKey(userId, projectId, epoch),
      session: async (epoch) =>
        session && session.keyEpoch === epoch
          ? sessionKeyAt(ctx, session.ref, session.group, epoch)
          : null
    }
  );
  try {
    const found = await resolver.fromArchives(keyEpoch);
    if (found) return remember(new Uint8Array(found));
  } finally {
    resolver.forget();
  }
  throw new ProjectGroupError(
    'key-missing',
    `No key for epoch ${keyEpoch} of this project is available to this account.`
  );
}

// --- Key archives ----------------------------------------------------------

const archiveVersionId = (keyEpoch: number) => `key-archive:${keyEpoch}`;

/** Seal, wrap and sign one epoch's key archive (ADR-024 amendment). */
async function sealArchive(
  device: CertifyingDevice,
  projectId: string,
  keyEpoch: number,
  projectKey: Uint8Array,
  body: KeyArchiveBody
): Promise<E2eeKeyArchiveRecord> {
  const init: ProjectEnvelopeHeaderInit = {
    kind: 'key-archive',
    projectId,
    documentVersion: keyEpoch,
    previousVersionHash: null,
    epochBindingHash: await epochBinding(
      projectId,
      keyEpoch,
      body.epochAuthenticator
    ),
    schemaVersion: SCHEMA_VERSION,
    keyEpoch
  };
  const versionKey = EnvelopeKey.generate();
  const envelope = await encryptProjectEnvelope(
    versionKey,
    init,
    encodeKeyArchiveBody(body, { kind: 'key-archive', keyEpoch })
  );
  const wrappedVersionKey = await wrapKey(projectKey, versionKey.bytes, {
    purpose: 'version-key',
    projectId,
    keyEpoch,
    kind: 'key-archive',
    versionId: archiveVersionId(keyEpoch)
  });
  return {
    keyEpoch,
    envelope: b64(envelope),
    wrappedVersionKey: b64(wrappedVersionKey),
    signature: b64(
      await signProjectEnvelope(device.signing.privateKey, envelope)
    ),
    signerDeviceId: device.deviceId
  };
}

/** The signing key of a device this account's list certifies or certified. */
function signerKey(
  list: VerifiedDeviceList,
  deviceId: string
): Uint8Array | null {
  const live = list.devices.find((d) => d.deviceId === deviceId);
  if (live) return live.signingKey;
  const revoked = list.revoked.find(
    (r) => r.kind === 'device' && r.id === deviceId
  );
  return revoked?.device?.signingKey ?? null;
}

async function fetchArchive(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<E2eeKeyArchiveRecord> {
  const { archives } = await ctx.api.archives(projectId, { keyEpoch });
  const archive = archives.find((a) => a.keyEpoch === keyEpoch);
  if (!archive) {
    throw new ProjectGroupError(
      'archive-invalid',
      `The key archive of epoch ${keyEpoch} is missing.`
    );
  }
  return archive;
}

/**
 * Verify and open one key archive: signed over exactly this envelope by a
 * device of a member (this account, or since slice 5-2 a co-member whose
 * verified list `ctx.members` gives: any member may commit), encrypted
 * under `projectKey` for this project and key epoch, and bound to the
 * epoch authenticator it carries.
 */
async function openArchive(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  projectKey: Uint8Array,
  archive: E2eeKeyArchiveRecord,
  deviceLists?: readonly VerifiedDeviceList[]
): Promise<KeyArchiveBody> {
  const refuse = (why: string): never => {
    throw new ProjectGroupError(
      'archive-invalid',
      `The key archive of epoch ${keyEpoch} ${why}.`
    );
  };
  if (archive.keyEpoch !== keyEpoch) refuse('names another epoch');
  const envelope = bytes(archive.envelope);
  const lists = deviceLists ?? (await projectDeviceLists(ctx, projectId));
  // Device ids are not unique across accounts: any list's key may verify.
  const candidates = lists.flatMap((list) => {
    const key = signerKey(list, archive.signerDeviceId);
    return key ? [{ list, key }] : [];
  });
  if (candidates.length === 0) {
    refuse('is signed by a device no member’s list ever certified');
  }
  let signed = false;
  let removedLate = false;
  for (const { list, key } of candidates) {
    if (!list.devices.some((d) => d.deviceId === archive.signerDeviceId)) {
      // A removed device's archive counts only for epochs it could know.
      // Without a known cutoff it is left to the key: such a device holds
      // no project key of an epoch after its removal's rotation, so it
      // cannot have encrypted that epoch's archive.
      const cutoff = (
        list.userId === ctx.account.userId
          ? await projectRevocationCutoffs(ctx, projectId)
          : ((await memberRevocationCutoffs(ctx, projectId, lists)).get(
              list.userId
            ) ?? new Map<string, ProjectCutoff>())
      ).get(archive.signerDeviceId);
      if (cutoff && keyEpoch >= cutoff.keyEpoch) {
        removedLate = true;
        continue;
      }
    }
    if (
      await verifyProjectEnvelopeSignature(
        key,
        envelope,
        bytes(archive.signature)
      ).catch(() => null)
    ) {
      signed = true;
      break;
    }
  }
  if (!signed && removedLate) {
    refuse('is signed by a removed device after its removal');
  }
  if (!signed) refuse('does not carry its signer’s signature');
  try {
    const versionKey = await unwrapKey(
      projectKey,
      bytes(archive.wrappedVersionKey),
      {
        purpose: 'version-key',
        projectId,
        keyEpoch,
        kind: 'key-archive',
        versionId: archiveVersionId(keyEpoch)
      }
    );
    const { header, plaintext } = await decryptProjectEnvelope(
      versionKey,
      envelope,
      { expect: { projectId, kind: 'key-archive', keyEpoch } }
    );
    versionKey.fill(0);
    const body = decodeKeyArchiveBody(plaintext, header);
    const binding = await epochBinding(
      projectId,
      keyEpoch,
      body.epochAuthenticator
    );
    if (!sameBytes(binding, header.epochBindingHash)) {
      refuse('is not bound to its epoch');
    }
    return body;
  } catch (error) {
    if (error instanceof ProjectGroupError) throw error;
    return refuse('does not open under its project key');
  }
}

/**
 * The MLS `epoch_authenticator` of `keyEpoch`, from that epoch's key
 * archive, verified (signed by a device of this account, bound to its
 * epoch). Encrypted documents check each version's epoch binding with it.
 */
export async function epochAuthenticatorForEpoch(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  deviceLists?: readonly VerifiedDeviceList[]
): Promise<Uint8Array> {
  const projectKey = await projectKeyForEpoch(ctx, projectId, keyEpoch);
  const body = await openArchive(
    ctx,
    projectId,
    keyEpoch,
    projectKey,
    await fetchArchive(ctx, projectId, keyEpoch),
    deviceLists
  );
  return new Uint8Array(body.epochAuthenticator);
}

/**
 * The project's asset dedupe secret, from the current key epoch's verified
 * key archive (ADR-024: carried across epochs, replaced when someone loses
 * access, decision D8). Content blob dedupe tags are HMACs under it.
 */
export async function dedupeSecretForProject(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<{ keyEpoch: number; secret: Uint8Array }> {
  const group = await fetchGroup(ctx, projectId);
  const keyEpoch = group.keyEpochBase + group.epoch;
  const projectKey = await projectKeyForEpoch(ctx, projectId, keyEpoch);
  const body = await openArchive(
    ctx,
    projectId,
    keyEpoch,
    projectKey,
    await fetchArchive(ctx, projectId, keyEpoch)
  );
  return { keyEpoch, secret: new Uint8Array(body.dedupeSecret) };
}

interface History {
  /** Every project key up to and including the target key epoch. */
  readonly keys: Map<number, Uint8Array>;
  /** The target epoch's archive. */
  readonly newest: KeyArchiveBody;
  /** Epoch records for MLS epochs 1..target, in order. */
  readonly records: Uint8Array[];
  readonly anchor: Uint8Array;
  readonly authority: EpochAuthority;
}

/**
 * The group's history through its current epoch: the newest project key
 * from the account wrap, every earlier one from the newest archive, and
 * every epoch's record from its archive (the join archive's records). A
 * Welcome join (slice 5-3b) reads it through the epoch it joins instead,
 * with that epoch's key from the provisional session.
 */
async function loadHistory(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord,
  joined?: { readonly epoch: number; readonly key: Uint8Array }
): Promise<History> {
  const targetEpoch = joined?.epoch ?? group.epoch;
  const target = group.keyEpochBase + targetEpoch;
  const newestKey =
    joined?.key ?? (await projectKeyForEpoch(ctx, projectId, target));
  const newest = await openArchive(
    ctx,
    projectId,
    target,
    newestKey,
    await fetchArchive(ctx, projectId, target)
  );
  const keys = new Map<number, Uint8Array>(
    newest.previousKeys.map((k) => [k.keyEpoch, new Uint8Array(k.key)])
  );
  keys.set(target, newestKey);
  const authority = await epochAuthority(ctx, projectId, target, {
    body: newest,
    key: newestKey
  });
  if (
    authority.keyEpochBase !== group.keyEpochBase ||
    authority.epoch !== targetEpoch
  ) {
    throw new ProjectGroupError(
      'archive-invalid',
      'The account returned another MLS generation.'
    );
  }
  if (
    !joined &&
    !sameBytes(
      authority.groupContext,
      groupInfoContextBytes(bytes(group.groupInfo))
    )
  ) {
    throw new ProjectGroupError(
      'archive-invalid',
      'The account GroupInfo differs from the authenticated MLS history.'
    );
  }
  return {
    keys,
    newest,
    records: authority.records,
    anchor: authority.anchor,
    authority
  };
}

const previousKeysOf = (
  keys: ReadonlyMap<number, Uint8Array>,
  below: number
): ArchivedProjectKey[] =>
  [...keys]
    .filter(([epoch]) => epoch < below)
    .sort(([a], [b]) => a - b)
    .map(([keyEpoch, key]) => ({ keyEpoch, key }));

/** Bind application generation numbering to independently authenticated roots. */
export async function authorityManifestForState(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  groupInfo: Uint8Array,
  previous?: SignedStatement,
  resetGeneration?: number,
  resetAuthority?: SignedStatement
): Promise<SignedStatement> {
  const device = requireDevice(ctx);
  let prior =
    previous ?? (await cachedProjectAuthorityManifest(ctx, projectId));
  if (!prior && keyEpoch !== 0) {
    throw new ProjectGroupError(
      'archive-invalid',
      'The project has no independently authenticated MLS roots.'
    );
  }
  if (prior) {
    try {
      await acceptProjectAuthorityManifest(ctx, projectId, prior);
    } catch (error) {
      const cached = await cachedProjectAuthorityManifest(ctx, projectId);
      if (!cached) throw error;
      const old = decodeMlsAuthorityManifest(prior.statement);
      const trusted = decodeMlsAuthorityManifest(cached.statement);
      if (
        old.projectId !== trusted.projectId ||
        old.ownerUserId !== trusted.ownerUserId ||
        old.ownerIdentityKeyHash !== trusted.ownerIdentityKeyHash ||
        old.roots.length > trusted.roots.length ||
        old.roots.some(
          (root, index) =>
            JSON.stringify(root) !== JSON.stringify(trusted.roots[index])
        )
      )
        throw error;
      prior = cached;
    }
  }
  const value: MlsAuthorityManifest = prior
    ? decodeMlsAuthorityManifest(prior.statement)
    : {
        projectId,
        ownerUserId: ctx.account.userId,
        ownerIdentityKeyHash: toHex(ctx.account.list.identityKeyHash),
        roots: [{ generation: 0, keyEpochBase: 0, groupInfo: b64(groupInfo) }],
        checkpoint: null,
        signerDeviceId: device.deviceId
      };
  if (value.ownerUserId !== ctx.account.userId) {
    if (!prior || resetGeneration !== undefined)
      throw new ProjectGroupError(
        'archive-invalid',
        'Only the verified owner can establish MLS roots.'
      );
    return prior;
  }
  const beforeReset =
    resetGeneration === undefined
      ? null
      : await loadProjectAuthority(ctx, projectId);
  if (
    resetGeneration !== undefined &&
    (!beforeReset || beforeReset.value.latestKeyEpoch + 1 !== keyEpoch)
  )
    throw new ProjectGroupError(
      'reset-refused',
      'The reset does not follow the last authenticated membership state.'
    );
  const roots =
    resetGeneration === undefined
      ? value.roots
      : [
          ...value.roots,
          {
            generation: resetGeneration,
            keyEpochBase: keyEpoch,
            groupInfo: b64(groupInfo),
            previousGroupInfo: beforeReset!.value.latestGroupInfo,
            resetAuthority: resetAuthority && {
              statement: b64(resetAuthority.statement),
              signature: b64(resetAuthority.signature)
            }
          }
        ];
  const root = roots.at(-1)!;
  if (resetGeneration !== undefined) {
    await verifyMlsAuthorityReset(
      { ...value, roots, checkpoint: null },
      resetGeneration,
      ctx.account.list,
      currentGeneration(ctx)
    );
  }
  const context = parseGroupInfoContext(groupInfo);
  if (context.epoch + root.keyEpochBase !== keyEpoch) {
    throw new ProjectGroupError(
      'archive-invalid',
      'The MLS state does not match its authenticated generation.'
    );
  }
  // Bound replay with periodic owner checkpoints. After an owner device was
  // revoked, refresh on its next Commit so a retired leaf cannot remain the
  // checkpoint signer. Editor Commits carry the owner's statement unchanged.
  const refresh =
    keyEpoch - (value.checkpoint?.keyEpoch ?? root.keyEpochBase) >= 256 ||
    revokedDevices(ctx.account.list).length > 0;
  return signMlsAuthorityManifest(device.signing.privateKey, {
    ...value,
    roots,
    checkpoint:
      context.epoch === 0
        ? null
        : refresh
          ? {
              generation: root.generation,
              keyEpoch,
              groupInfo: b64(groupInfo)
            }
          : value.checkpoint,
    signerDeviceId: device.deviceId
  });
}

/** Transfer only state this device's sealed MLS session has accepted. */
async function publishSessionAuthority(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpochBase: number,
  manifest?: SignedStatement
): Promise<void> {
  const device = requireDevice(ctx);
  const material = await ctx.sessions.epochMaterial(
    refOf(ctx, device, projectId)
  );
  const keyEpoch = keyEpochBase + material.epoch;
  const [archive, deviceLists] = await Promise.all([
    fetchArchive(ctx, projectId, keyEpoch),
    projectDeviceLists(ctx, projectId)
  ]);
  const body = await openArchive(
    ctx,
    projectId,
    keyEpoch,
    material.projectKey,
    archive,
    deviceLists
  );
  const accepted = manifest ?? body?.authorityManifest;
  if (!accepted)
    throw new ProjectGroupError(
      'archive-invalid',
      'This epoch has no authenticated MLS roots.'
    );
  const proof = await epochAuthority(
    ctx,
    projectId,
    keyEpoch,
    {
      body,
      key: material.projectKey
    },
    deviceLists
  );
  if (!sameBytes(proof.groupContext, groupInfoContextBytes(material.groupInfo)))
    throw new ProjectGroupError(
      'archive-invalid',
      'This device’s MLS state conflicts with the account’s authenticated history.'
    );
  await publishProjectAuthority(
    ctx,
    projectId,
    accepted,
    keyEpoch,
    material.groupInfo
  );
}

async function publishConfirmedAuthority(
  ctx: ProjectGroupContext,
  projectId: string,
  base: number
): Promise<void> {
  try {
    await publishSessionAuthority(ctx, projectId, base);
  } catch (error) {
    // The MLS Commit is already confirmed. A transient outage must not report
    // its completed rotation as unfinished; the next catch-up retries the book.
    if (
      error instanceof TypeError ||
      (error instanceof E2eeApiError && error.status >= 500)
    )
      return;
    throw error;
  }
}

// --- Create ----------------------------------------------------------------

/**
 * Create the project's MLS group with this device as the owner's only
 * leaf, and store its epoch 0 on the server in one write.
 *
 * Safe to retry. The local group exists before the server's, so:
 * - a project that already has a group (another device of the owner made
 *   it, or this one did) is joined instead (`joinProjectGroup`);
 * - local state an earlier attempt left without reaching the server (a
 *   crash between building and uploading) is discarded first;
 * - when building or uploading fails, the server is asked what happened.
 *   If it holds this very group, only the answer was lost and creation
 *   succeeded. If another device's creation won, the local group is
 *   discarded and this device joins the winner's by external Commit.
 *   Otherwise (offline, the database not ready, a refusal) the local group
 *   is discarded and the error thrown, so a retry starts clean.
 */
export async function createProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string,
  options: {
    /**
     * Replace this device's stored state for the project: a migration
     * staged again after an abandon (slice 7-2), whose old group the
     * account dropped.
     */
    readonly replace?: boolean;
  } = {}
): Promise<ProjectGroupState> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  if (await serverGroup(ctx, projectId)) {
    return joinProjectGroup(ctx, projectId);
  }
  if (options.replace) {
    await (ctx.authorityStore ?? projectAuthorityStore()).forgetProject(
      ctx.account.userId,
      projectId
    );
    forgetEpochRoles(ctx.account.userId, projectId);
  }
  await rememberExpectedProjectOwner(ctx, projectId, ctx.account.list);
  // Every Commit of the group starts here: its removals pass through this
  // device. Written before the group exists; a later rejoin forgets it.
  await ctx.removalChecks?.historyEstablished?.(projectId).catch(() => {
    // Best effort: without it, the owner confirms each Add.
  });
  // The server has no group, so nothing stored here belongs to one.
  const stale = await ctx.sessions.leaf(ref);
  if (stale) await ctx.sessions.discardSession(ref, stale.signatureKey);
  const change = await ctx.sessions.createGroup(
    ref,
    device,
    {
      lists: [ctx.account.list],
      certifications: [],
      revocationCutoffs: newGroupCutoffs(ctx)
    },
    options.replace ? { replace: true } : {}
  );
  const leaf = (await ctx.sessions.leaf(ref))!;
  let groupInfo: string | null = null;
  let manifest: SignedStatement | undefined;
  try {
    if (!change.epochRecord) {
      throw new Error('A new MLS group produced no epoch record.');
    }
    const material = await ctx.sessions.epochMaterial(ref);
    groupInfo = b64(material.groupInfo);
    const keyEpoch = 0;
    manifest = await authorityManifestForState(
      ctx,
      projectId,
      keyEpoch,
      material.groupInfo
    );
    const archive = await sealArchive(
      device,
      projectId,
      keyEpoch,
      material.projectKey,
      {
        previousKeys: [],
        dedupeSecret: generateAssetDedupeSecret(),
        epochRecord: change.epochRecord,
        epochAuthenticator: material.epochAuthenticator,
        authorityManifest: manifest
      }
    );
    const { group } = await ctx.api.createGroup(projectId, {
      groupId: `grp_${toHexId()}`,
      deviceId: device.deviceId,
      groupInfo,
      leaf: {
        leafKey: b64(leaf.signatureKey),
        certification: b64(leaf.certification)
      },
      wraps: await wrapEpochKeys(
        ctx,
        projectId,
        keyEpoch,
        material.projectKey,
        material.rejoinPsk
      ),
      archive
    });
    rememberProjectKey(
      ctx.account.userId,
      projectId,
      keyEpoch,
      material.projectKey
    );
    await publishSessionAuthority(ctx, projectId, group.keyEpochBase, manifest);
    return { epoch: group.epoch, keyEpoch: group.keyEpochBase + group.epoch };
  } catch (error) {
    let group: E2eeProjectGroupRecord | null = null;
    try {
      group = await serverGroup(ctx, projectId);
    } catch {
      // Offline or refused: what the server holds stays unknown.
    }
    if (group && groupInfo !== null && group.initialGroupInfo === groupInfo) {
      // This device's creation landed; only its answer was lost.
      rememberProjectKey(
        ctx.account.userId,
        projectId,
        group.keyEpochBase,
        await ctx.sessions.projectKey(ref)
      );
      await publishSessionAuthority(
        ctx,
        projectId,
        group.keyEpochBase,
        manifest
      );
      return { epoch: 0, keyEpoch: group.keyEpochBase };
    }
    // A discard that fails too leaves the state to the next attempt, which
    // discards it before building again.
    await ctx.sessions
      .discardSession(ref, leaf.signatureKey)
      .catch(() => undefined);
    if (group) return joinProjectGroup(ctx, projectId);
    throw error;
  }
}

function toHexId(): string {
  const random = new Uint8Array(12);
  crypto.getRandomValues(random);
  return [...random].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- Submitting ------------------------------------------------------------

type Submitted =
  | { readonly accepted: true; readonly group: E2eeProjectGroupRecord }
  | { readonly accepted: false; readonly winner: E2eeMlsCommitRecord | null };

/**
 * Send the stored pending Commit (or provisional rejoin) with everything
 * its new epoch needs, for the epoch it was built on: if the server moved
 * on meanwhile, it answers with the winner. `history` supplies the keys and
 * dedupe secret for a rejoin; a member's Commit reads them from the current
 * epoch's archive.
 */
async function submitPending(
  ctx: ProjectGroupContext,
  device: CertifyingDevice,
  projectId: string,
  keyEpochBase: number,
  directory: DirectoryInput,
  pending: {
    readonly commit: Uint8Array;
    /** A rejoin's epoch record, from its `RejoinResult`. */
    readonly rejoinRecord?: Uint8Array | null;
    readonly history?: History;
    /**
     * A new dedupe secret for the new epoch (decision D8): someone lost
     * access, so blob tags under the old one must not continue.
     */
    readonly replaceDedupeSecret?: boolean;
    /** An owner's Add states its invitation, KeyPackages and Welcome. */
    readonly add?: E2eeMlsAddRequest;
    /** An owner's role changes of current members (slice 5-4). */
    readonly roles?: readonly E2eeMlsRoleChange[];
    /** The identities an owner's Commit drops from the roles. */
    readonly dropUsers?: readonly string[];
    /** How it settles the proposals pending in its epoch (slice 5-5). */
    readonly departures?: Departures;
  }
): Promise<Submitted> {
  const ref = refOf(ctx, device, projectId);
  const next = await ctx.sessions.previewPending(ref, directory);
  const epochRecord = next.external ? pending.rejoinRecord : next.epochRecord;
  if (!epochRecord) throw new Error('The new epoch has no archive record.');
  const keyEpoch = keyEpochBase + next.epoch;
  let keys: ReadonlyMap<number, Uint8Array>;
  let dedupeSecret: Uint8Array;
  let priorManifest: SignedStatement | undefined;
  if (pending.history) {
    keys = pending.history.keys;
    dedupeSecret = pending.history.newest.dedupeSecret;
    priorManifest = pending.history.newest.authorityManifest;
  } else {
    const current = keyEpoch - 1;
    const currentKey = await ctx.sessions.projectKey(ref);
    const body = await openArchive(
      ctx,
      projectId,
      current,
      currentKey,
      await fetchArchive(ctx, projectId, current)
    );
    keys = new Map([
      ...body.previousKeys.map((k): [number, Uint8Array] => [
        k.keyEpoch,
        k.key
      ]),
      [current, currentKey]
    ]);
    dedupeSecret = body.dedupeSecret;
    priorManifest = body.authorityManifest;
  }
  const manifest = await authorityManifestForState(
    ctx,
    projectId,
    keyEpoch,
    next.groupInfo,
    priorManifest
  );
  const archive = await sealArchive(
    device,
    projectId,
    keyEpoch,
    next.projectKey,
    {
      previousKeys: previousKeysOf(keys, keyEpoch),
      dedupeSecret: pending.replaceDedupeSecret
        ? generateAssetDedupeSecret()
        : dedupeSecret,
      epochRecord,
      epochAuthenticator: next.epochAuthenticator,
      authorityManifest: manifest
    }
  );
  const leaf = next.external ? await ctx.sessions.leaf(ref) : null;
  const kind = next.external ? 'external' : 'commit';
  // The Worker sequences only a Commit this device signed, with the key
  // its account's device list certifies for it.
  const signature = await signMlsCommitSubmission(device.signing.privateKey, {
    userId: ctx.account.userId,
    projectId,
    deviceId: device.deviceId,
    kind,
    epoch: next.epoch - 1,
    keyEpoch,
    message: pending.commit,
    groupInfo: next.groupInfo
  });
  try {
    const response = await ctx.api.submitCommit(projectId, {
      epoch: next.epoch - 1,
      kind,
      deviceId: device.deviceId,
      message: b64(pending.commit),
      groupInfo: b64(next.groupInfo),
      signature: b64(signature),
      ...(leaf
        ? {
            leaf: {
              leafKey: b64(leaf.signatureKey),
              certification: b64(leaf.certification)
            }
          }
        : {}),
      wraps: await wrapEpochKeys(
        ctx,
        projectId,
        keyEpoch,
        next.projectKey,
        next.rejoinPsk
      ),
      archive,
      ...(pending.add ? { add: pending.add } : {}),
      ...(pending.roles?.length ? { roles: [...pending.roles] } : {}),
      ...(pending.dropUsers?.length
        ? { dropUsers: [...pending.dropUsers] }
        : {}),
      ...(pending.departures?.applied.length
        ? { proposals: [...pending.departures.applied] }
        : {}),
      ...(pending.departures?.rejected.length
        ? { rejectedProposals: [...pending.departures.rejected] }
        : {}),
      // A member Commit names the device list it was built from: the
      // Worker counts it as a removal's rotation, so it must not land
      // after a removal this list misses (#908 review). A rejoin never
      // counts, and states none.
      ...(next.external
        ? {}
        : {
            deviceList: {
              generation: currentGeneration(ctx),
              headSequence: ctx.account.list.head.sequence
            }
          })
    });
    if (!sameBytes(bytes(response.commit.message), pending.commit)) {
      throw new ProjectGroupError(
        'server-mismatch',
        'The server answered with a Commit this device did not send.'
      );
    }
    rememberProjectKey(
      ctx.account.userId,
      projectId,
      keyEpoch,
      next.projectKey
    );
    return { accepted: true, group: response.group };
  } catch (error) {
    if (isApiError(error, 'EPOCH_TAKEN')) {
      const winner = (error as ProjectGroupApiError).body.winner;
      return {
        accepted: false,
        winner: (winner as E2eeMlsCommitRecord | undefined) ?? null
      };
    }
    // A Commit this account's role does not allow (ADR-024, Amendment
    // 2026-12-04) is refused however often it is sent: drop it, so no
    // recovery sends it again, and say why.
    if (isApiError(error, E2EE_COMMIT_ROLE_FORBIDDEN)) {
      await discardPending(ctx, ref, next.external);
      throw new ProjectGroupError(
        'role-forbidden',
        'Viewers can only join, update or remove their own devices in this encrypted project. Ask the owner or an editor to make this change.'
      );
    }
    if (!next.external && isApiError(error, 'E2EE_DEPARTURE_PENDING')) {
      await discardPending(ctx, ref, false);
      throw new ProjectGroupError(
        'departure-pending',
        VIEWER_DEPARTURE_PENDING
      );
    }
    if (
      !next.external &&
      (isApiError(error, 'E2EE_DEVICE_LIST_CHANGED') ||
        isApiError(error, 'E2EE_ACCOUNT_KEY_STALE'))
    ) {
      // Built from a device list the account moved past, it did not land
      // and must not be sent again: a removal it misses stays undone. The
      // page reloads its account view, and the Commit built from that
      // carries any rotation the removal made due. Wraps under an account
      // key the account replaced (ADR-024, after its post-quantum floor)
      // are refused the same way, and the reload brings the current key.
      await ctx.sessions.discardCommit(ref).catch(() => undefined);
      try {
        await ctx.onDeviceListChanged?.();
      } catch {
        // The refusal is still thrown.
      }
    }
    throw error;
  }
}

/**
 * For the owner's rejoin while departures are pending (ADR-024, Amendment
 * 2026-12-04): an External Commit cannot carry a proposal by reference
 * (RFC 9420 §12.4.3.2), and only the owner and editors may commit one, so
 * without this a departure that only viewers could see would hold the
 * project once the owner lost its state. The Worker settles every pending
 * proposal of the epoch as rejected with the rejoin, however many, and
 * holds every write until the departed identities are out of the group
 * (`refuseUnfinishedDepartures`). This names the ones whose SelfRemove
 * verifies against the GroupInfo the rejoin is built from
 * (`verifiedSelfRemoveSender`), for the owner to drop at once; a drop that
 * does not land is the owner's next due Commit (`departedIdentities`).
 * Null when nothing is pending, or for anyone but the owner, whose rejoin
 * then waits as before (409 `E2EE_DEPARTURE_PENDING`).
 */
async function lapsedDepartures(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord
): Promise<string[] | null> {
  if (!ctx.api.proposals || !((group.pendingProposals ?? 0) > 0)) return null;
  const groupInfo = bytes(group.groupInfo);
  let roles: ProjectRoles;
  try {
    roles = parseGroupInfoContext(groupInfo).roles;
  } catch {
    return null;
  }
  const owner = roles.users.find((user) => user.role === 'owner')?.userId;
  if (owner !== ctx.account.userId) return null;
  const keyEpoch = group.keyEpochBase + group.epoch;
  const { proposals } = await ctx.api.proposals(projectId, keyEpoch);
  const leaving = new Set<string>();
  for (const proposal of proposals) {
    if (proposal.keyEpoch !== keyEpoch) continue;
    const sender = await verifiedSelfRemoveSender(
      groupInfo,
      bytes(proposal.message)
    );
    if (sender && sender.userId !== owner) leaving.add(sender.userId);
  }
  return [...leaving];
}

/** Drops a Commit or rejoin the Worker will never sequence. */
async function discardPending(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  external: boolean
): Promise<void> {
  // Not swallowed: a pending record that survives would be resent by the
  // next recovery, and refused again.
  await (external
    ? ctx.sessions.discardRejoin(ref)
    : ctx.sessions.discardCommit(ref));
}

// --- Join ------------------------------------------------------------------

/** Devices whose identity-signed revocation named this device as replacement. */
function replacedDevices(
  ctx: ProjectGroupContext,
  device: CertifyingDevice
): string[] {
  return revokedDevices(ctx.account.list)
    .filter((r) => r.replacedBy === device.deviceId)
    .map((r) => r.id);
}

/**
 * Join this owner's device to the project's group by external Commit with
 * the newest account-wrapped rejoin PSK (decision D3), then make sure the
 * group has rotated past every removal (writers enforce rotation). Works
 * while every other device is offline. A rejoin that loses its epoch is
 * discarded and rebuilt on the newer GroupInfo.
 *
 * - **Last-leaf exception.** When every leaf of this account left in the
 *   group belongs to a revoked device whose revocation named this device
 *   as its replacement, the external Commit removes one of those leaves,
 *   and the policy lets it use the newest PSK from before the revocation.
 * - **State that cannot follow.** Local state of a group the project no
 *   longer uses (an identity-authorized reset), or that cannot process a
 *   Commit a since-removed device sent before its removal, is replaced by
 *   a fresh leaf that rejoins from the key archives.
 */
export async function joinProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<ProjectGroupState> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  let fresh = false;
  const foreign = await foreignLocalState(ctx, ref, projectId);
  if (foreign) {
    // A group of this device's own that the server never accepted: drop it
    // and join the server's.
    await ctx.sessions.discardSession(ref, foreign.signatureKey);
  } else if (await ctx.sessions.leaf(ref)) {
    // Resolve a rejoin a crash left pending before deciding anything.
    await recoverProjectGroup(ctx, projectId);
    // A device an owner's Add brought in joins by its Welcome (slice 5-3b).
    const welcomed = await joinProjectByWelcome(ctx, projectId);
    if (welcomed) return await ensureProjectRotated(ctx, projectId, welcomed);
    const status = await ctx.sessions.status(ref);
    if (status.inGroup) {
      try {
        return await ensureProjectRotated(
          ctx,
          projectId,
          await catchUpProjectGroup(ctx, projectId)
        );
      } catch (error) {
        if (!(
          error instanceof ProjectGroupError && error.code === 'no-session'
        ))
          throw error;
        fresh = true;
      }
    } else if (status.removed) {
      fresh = true;
    }
  }
  const attempts = ctx.attempts ?? DEFAULT_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const group = await fetchGroup(ctx, projectId);
    if (group.groupInfoEpoch !== group.epoch) {
      throw new ProjectGroupError(
        'server-mismatch',
        `The server's GroupInfo is from epoch ${group.groupInfoEpoch}, but the group is at ${group.epoch}.`
      );
    }
    const history = await loadHistory(ctx, projectId, group);
    const psk = await newestRejoinPsk(ctx, projectId, group);
    const directory = await directoryFor(ctx, projectId, group);
    // The archive's history is imported, not processed here: removals in
    // it are never reported, so this browser no longer knows them all.
    await ctx.removalChecks?.historyUnknown?.(projectId);
    const result = await ctx.sessions.rejoin(
      ref,
      device,
      directory,
      // The leaf counts from the group's current epoch.
      group.epoch,
      bytes(group.groupInfo),
      {
        archive: {
          initialGroupInfo: history.anchor,
          epochRecords: history.records
        },
        psk
      },
      { replaceDevices: replacedDevices(ctx, device), fresh }
    );
    // Written: later attempts restore this state, not the stale one.
    fresh = false;
    if (result.change.epoch !== group.epoch + 1) {
      await ctx.sessions.discardRejoin(ref);
      throw new ProjectGroupError(
        'server-mismatch',
        `The server's GroupInfo is not from epoch ${group.epoch}.`
      );
    }
    const revoked = new Set(revokedDevices(ctx.account.list).map((r) => r.id));
    // Read once mls-rs has verified the GroupInfo the rejoin is built from.
    const lapsed = await lapsedDepartures(ctx, projectId, group);
    const submitted = await submitPending(
      ctx,
      device,
      projectId,
      group.keyEpochBase,
      directory,
      {
        commit: result.commit,
        rejoinRecord: result.change.epochRecord,
        history,
        replaceDedupeSecret:
          result.change.removed.some((leaf) => revoked.has(leaf.deviceId)) ||
          (await wrapIsStale(ctx, projectId, group.keyEpochBase + group.epoch))
      }
    );
    if (submitted.accepted) {
      await ctx.sessions.confirmRejoin(ref, directory);
      await publishConfirmedAuthority(ctx, projectId, group.keyEpochBase);
      // The departures the rejoin could not commit: the owner drops the
      // identities whose SelfRemove it verified, with all their leaves.
      if (lapsed?.length) {
        const listed = new Set(
          (await ctx.sessions.status(ref)).roles?.users.map((u) => u.userId)
        );
        const dropUsers = lapsed.filter((id) => listed.has(id));
        if (dropUsers.length) {
          return await commitProjectGroup(ctx, projectId, { dropUsers });
        }
      }
      // The Worker counts only a member Commit as this account's rotation
      // (it cannot tell what an External Commit removed, #908 review). When
      // this rejoin itself removed a revoked leaf (the last-leaf case),
      // nothing else may be due, so a member Commit follows to say so.
      if (result.change.removed.some((leaf) => revoked.has(leaf.deviceId))) {
        return await commitProjectGroup(ctx, projectId);
      }
      return await ensureProjectRotated(ctx, projectId);
    }
    // Another Commit took the epoch: start over from the newer GroupInfo.
    await ctx.sessions.discardRejoin(ref);
  }
  throw new ProjectGroupError(
    'epoch-lost',
    'The project kept changing while this device joined. Try again.'
  );
}

/**
 * Join by the Welcome an owner's Add stored for this device (slice 5-3b),
 * when this device published the KeyPackage it consumed. Null when no
 * Welcome waits (no KeyPackage from this device, or none was added).
 *
 * The Welcome opens provisionally (`beginJoin`); its exporter decrypts the
 * joined epoch's key archive, whose earlier keys open every earlier
 * archive; the epoch records of epochs 1 through the joined one, from the
 * signed initial GroupInfo, are the join archive `completeJoin` verifies
 * against the Welcome (#817): an inviter, or a server, that omits or
 * alters history is refused, and the KeyPackage session is restored, so a
 * complete history can still join with the same Welcome. Only then is the
 * joined epoch's key trusted: this account posts its own wraps of it (the
 * project key and rejoin PSK, decision D1), which its other devices read
 * and rejoin with, and the device catches up on later Commits.
 *
 * One join of a project runs at a time on this page: a second caller (the
 * invitation sync while the shelf's read joins, or the other way round)
 * waits for the one running and shares its outcome, rather than opening
 * the same Welcome over a provisional join in progress. A second caller
 * holding the project's lock (`MlsProjectSessions.exclusive`) is refused
 * with `ProjectJoinBusy` instead: the running join's session operations
 * queue behind that lock, so waiting would never end.
 */
export function joinProjectByWelcome(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<ProjectGroupState | null> {
  const deviceId = ctx.device?.deviceId;
  // Without a device it refuses (`requireDevice`), as it always did.
  if (deviceId === undefined) return joinByWelcomeOnce(ctx, projectId);
  const id = JSON.stringify([ctx.account.userId, deviceId, projectId]);
  const running = welcomeJoins.get(id);
  if (running) {
    if (
      ctx.sessions.holdsLock({
        userId: ctx.account.userId,
        deviceId,
        projectId
      })
    ) {
      return Promise.reject(new ProjectJoinBusy(projectId));
    }
    return running;
  }
  const outcome = joinByWelcomeOnce(ctx, projectId).finally(() =>
    welcomeJoins.delete(id)
  );
  welcomeJoins.set(id, outcome);
  return outcome;
}

/**
 * Settles once no Welcome join of the project by this device runs on this
 * page (immediately when none does); never rejects. A caller about to take
 * the project's lock waits for it first, outside the lock.
 */
export async function welcomeJoinSettled(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<void> {
  const deviceId = ctx.device?.deviceId;
  if (deviceId === undefined) return;
  const id = JSON.stringify([ctx.account.userId, deviceId, projectId]);
  for (let running = welcomeJoins.get(id); running;) {
    await running.catch(() => undefined);
    running = welcomeJoins.get(id);
  }
}

/** The Welcome joins running on this page, by account, device and project. */
const welcomeJoins = new Map<string, Promise<ProjectGroupState | null>>();

async function joinByWelcomeOnce(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<ProjectGroupState | null> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  if (!ctx.api.welcome || !(await ctx.sessions.leaf(ref))) return null;
  const status = await ctx.sessions.status(ref);
  if (status.inGroup || status.removed || status.pendingRejoin) return null;
  // A provisional join a reload interrupted starts again from the Welcome.
  if (status.pendingJoin || status.pendingArchive) {
    await ctx.sessions.discardJoin(ref);
  }
  let welcome: E2eeWelcomeResponse['welcome'];
  try {
    welcome = (await ctx.api.welcome(projectId, device.deviceId)).welcome;
  } catch (error) {
    if (isApiError(error, 'E2EE_WELCOME_NOT_FOUND')) return null;
    throw error;
  }
  const group = await fetchGroup(ctx, projectId);
  const epoch = welcome.epoch + 1;
  if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch > group.epoch) {
    throw new ProjectGroupError(
      'server-mismatch',
      `The server's Welcome joins epoch ${epoch}, but the group is at ${group.epoch}.`
    );
  }
  const directory = await directoryFor(ctx, projectId, group);
  await ctx.sessions.beginJoin(ref, directory, bytes(welcome.welcome));
  let history: History;
  try {
    // Untrusted until completeJoin: it only opens the archives.
    const joinedKey = await ctx.sessions.archiveKey(ref);
    history = await loadHistory(ctx, projectId, group, {
      epoch,
      key: joinedKey
    });
    await ctx.sessions.completeJoin(ref, directory, {
      initialGroupInfo: history.anchor,
      epochRecords: history.records
    });
  } catch (error) {
    await ctx.sessions.discardJoin(ref).catch(() => undefined);
    throw error;
  }
  const material = await ctx.sessions.epochMaterial(ref);
  const keyEpoch = group.keyEpochBase + epoch;
  if (
    material.epoch !== epoch ||
    !sameBytes(material.projectKey, history.keys.get(keyEpoch)!) ||
    !sameBytes(
      groupInfoContextBytes(material.groupInfo),
      history.authority.groupContext
    )
  ) {
    throw new ProjectGroupError(
      'server-mismatch',
      `The Welcome did not join epoch ${epoch}.`
    );
  }
  const joined = await ctx.sessions.status(ref);
  if (joined.roles) {
    knownRoles.set(rolesId(ctx, projectId, keyEpoch), joined.roles);
  }
  for (const [historic, key] of history.keys) {
    rememberProjectKey(ctx.account.userId, projectId, historic, key);
  }
  await publishSessionAuthority(ctx, projectId, group.keyEpochBase);
  if (ctx.api.postKeys) {
    try {
      await postOwnEpochKeys(ctx, projectId, keyEpoch, material);
    } catch (error) {
      // Best effort, as after processing a Commit: the next processed
      // Commit posts that epoch's wraps. A refusal under a replaced
      // account key keeps the epoch until they are stored.
      if (isEpochWrapRefusal(error)) {
        unstoredEpochWraps.set(unstoredKey(ctx, projectId), keyEpoch);
      }
    }
  }
  return await catchUpProjectGroup(ctx, projectId);
}

const stateOf = (group: E2eeProjectGroupRecord): ProjectGroupState => ({
  epoch: group.epoch,
  keyEpoch: group.keyEpochBase + group.epoch
});

/** The newest rejoin PSK of the current group generation, unwrapped. */
async function newestRejoinPsk(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord
): Promise<RejoinPsk> {
  let newest: E2eeProjectKeyWrap | undefined;
  let after = group.keyEpochBase - 1;
  for (;;) {
    const page = await ctx.api.keys(projectId, {
      purpose: 'rejoin-psk',
      ...(after >= 0 ? { after } : {})
    });
    for (const wrap of page.wraps) {
      if (wrap.purpose !== 'rejoin-psk' || wrap.keyEpoch < group.keyEpochBase)
        continue;
      if (wrap.keyEpoch > group.keyEpochBase + group.epoch) continue;
      if (!newest || wrap.keyEpoch > newest.keyEpoch) newest = wrap;
      after = Math.max(after, wrap.keyEpoch);
    }
    if (!page.more) break;
  }
  if (!newest) {
    throw new ProjectGroupError(
      'key-missing',
      'No rejoin key for this project is stored for this account.'
    );
  }
  return {
    epoch: newest.keyEpoch - group.keyEpochBase,
    secret: await openWrap(
      ctx,
      newest,
      rejoinPskContext(ctx.account.userId, projectId, newest.keyEpoch)
    )
  };
}

// --- Rotation after a removal (slice 4-10) ---------------------------------

/** Wraps already proven to be under the current account key. */
const currentWraps = new Set<string>();

/**
 * Whether `keyEpoch`'s project key is still wrapped only under an account
 * key older than the current one. Account keys rotate when a device, a
 * passkey or the read-only devices are removed, and whatever held the old
 * key can open every wrap made under it, so such an epoch must be left.
 * A claim of the current key counts only once the wrap opens under it.
 */
async function wrapIsStale(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<boolean> {
  const current = await ctx.account.currentAccountKey();
  current.key.fill(0);
  const id = JSON.stringify([
    ctx.account.userId,
    projectId,
    keyEpoch,
    current.generation,
    current.keySequence
  ]);
  if (currentWraps.has(id)) return false;
  const { wraps } = await ctx.api.keys(projectId, {
    keyEpoch,
    purpose: 'project-key'
  });
  const wrap = wraps.find(
    (w) => w.keyEpoch === keyEpoch && w.purpose === 'project-key'
  );
  if (
    !wrap ||
    wrap.accountKeyGeneration !== current.generation ||
    wrap.accountKeySequence !== current.keySequence
  ) {
    return true;
  }
  const opened = await openWrap(
    ctx,
    wrap,
    projectKeyContext(ctx.account.userId, projectId, keyEpoch)
  ).catch(() => null);
  if (!opened) return true;
  opened.fill(0);
  currentWraps.add(id);
  return false;
}

/**
 * What a Commit must carry before anything else is written (ADR-024,
 * "Writers enforce the rotation"): a Remove of every leaf of a device the
 * newest device list revokes, or, when there is none but the current
 * epoch's key is wrapped only under a replaced account key, an empty
 * Commit for a new epoch. Null when no rotation is due.
 */
async function rotationRequest(
  ctx: ProjectGroupContext,
  projectId: string,
  status: SessionStatus,
  group: E2eeProjectGroupRecord
): Promise<CommitRequest | null> {
  const revoked = new Set(revokedDevices(ctx.account.list).map((r) => r.id));
  const remove = status.members
    .filter((m) => m.userId === ctx.account.userId && revoked.has(m.deviceId))
    .map((m) => m.index);
  if (remove.length) return { remove };
  if (status.epoch === null) return null;
  // The Worker still waits for this account's member Commit after a
  // removal (slice 5-7): a rejoin's External Commit does not count, nor
  // does a follow-up a crash lost (#908 review). An empty Commit is one.
  if (group.rotationDue) return {};
  return (await wrapIsStale(ctx, projectId, group.keyEpochBase + status.epoch))
    ? {}
    : null;
}

/**
 * Finish any rotation a removal left due in this project: Remove the
 * revoked devices' leaves (or start a new epoch), with the new epoch's
 * keys under the current account key and a new dedupe secret (decision
 * D8). This is how another device finishes a removal that went offline
 * part-way. A no-op once the project has rotated.
 */
export async function ensureProjectRotated(
  ctx: ProjectGroupContext,
  projectId: string,
  /** The state a catch-up just reached: skips a second one when nothing is due. */
  caught?: ProjectGroupState
): Promise<ProjectGroupState> {
  if (caught) {
    const device = requireDevice(ctx);
    const status = await ctx.sessions.status(refOf(ctx, device, projectId));
    const group = await fetchGroup(ctx, projectId);
    if (
      status.epoch === caught.epoch &&
      group.epoch === caught.epoch &&
      !((group.pendingProposals ?? 0) > 0) &&
      !(await rotationRequest(ctx, projectId, status, group)) &&
      (await departedIdentities(ctx, projectId, status)).length === 0
    ) {
      return caught;
    }
  }
  return commitLoop(ctx, projectId, (status, group, departures) =>
    dueCommit(ctx, projectId, status, group, departures)
  );
}

/**
 * Commit what is due before anything else is written (slice 5-5): the
 * departures pending in this epoch (the owner's and editors' to commit;
 * a viewer's due Commit waits for them, ADR-024, Amendment 2026-12-04),
 * a removal's rotation, and for the owner the identities that
 * left and hold no leaf, dropped from the roles. Resolves at once when
 * nothing is due.
 */
export function commitPendingDepartures(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<ProjectGroupState> {
  return commitLoop(ctx, projectId, (status, group, departures) =>
    dueCommit(ctx, projectId, status, group, departures)
  );
}

async function dueCommit(
  ctx: ProjectGroupContext,
  projectId: string,
  status: SessionStatus,
  group: E2eeProjectGroupRecord,
  departures: Departures
): Promise<BuiltCommit | null> {
  // A viewer settles no proposal (ADR-024, Amendment 2026-12-04), so its
  // due Commit waits until the owner or an editor has committed them.
  if (isViewer(ctx, status) && (group.pendingProposals ?? 0) > 0) return null;
  const rotation = await rotationRequest(ctx, projectId, status, group);
  const departed = await departedIdentities(
    ctx,
    projectId,
    status,
    departures.leaving
  );
  if (!rotation && !departures.settles && departed.length === 0) return null;
  return {
    request: {
      ...(rotation ?? {}),
      ...(departed.length ? { dropUsers: departed } : {})
    },
    rotation: rotation !== null
  };
}

/**
 * Whether this account is a viewer in the epoch `status` holds. Only the
 * owner and editors make canonical Commits; a viewer's are limited to its
 * own leaves (ADR-024, Amendment 2026-12-04: Commit authority by role).
 */
function isViewer(ctx: ProjectGroupContext, status: SessionStatus): boolean {
  return (
    status.roles?.users.find((user) => user.userId === ctx.account.userId)
      ?.role === 'viewer'
  );
}

const VIEWER_DEPARTURE_PENDING =
  'A member’s departure is waiting for the project’s owner or an editor. Viewers can’t commit it, so this change can be made once they have.';

// --- Departures (slice 5-5) ---------------------------------------------------

/** How a Commit settles the proposals stored for its epoch. */
interface Departures {
  /** Hashes of the SelfRemove proposals it applies by reference. */
  readonly applied: readonly string[];
  /** Hashes of the ones this device's engine refused. */
  readonly rejected: readonly string[];
  /** Users whose leaves the applied proposals remove. */
  readonly leaving: readonly string[];
  /** Anything to settle at all. */
  readonly settles: boolean;
}

const NO_DEPARTURES: Departures = {
  applied: [],
  rejected: [],
  leaving: [],
  settles: false
};

/**
 * Fetches the proposals stored for this device's current epoch and
 * processes each, so the next Commit applies them by reference (mls-rs
 * includes every proposal received in the epoch). Only a member's
 * SelfRemove of its own leaf, for this group and epoch, reaches the engine:
 * any other cached proposal would make every Commit of the epoch break the
 * policy. One the framing check or the engine refuses is settled as
 * rejected, so a bad proposal cannot hold the group.
 */
async function processDepartures(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  group: E2eeProjectGroupRecord,
  status: SessionStatus,
  directory: DirectoryInput
): Promise<Departures> {
  if (
    !ctx.api.proposals ||
    status.epoch === null ||
    !((group.pendingProposals ?? 0) > 0)
  ) {
    return NO_DEPARTURES;
  }
  const keyEpoch = group.keyEpochBase + status.epoch;
  const { proposals } = await ctx.api.proposals(projectId, keyEpoch);
  const applied: string[] = [];
  const rejected: string[] = [];
  const leaving = new Set<string>();
  for (const proposal of proposals) {
    if (proposal.keyEpoch !== keyEpoch) continue;
    let message: Uint8Array;
    let senderLeaf: number;
    try {
      message = bytes(proposal.message);
      const digest = new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          message as Uint8Array<ArrayBuffer>
        )
      );
      const hex = [...digest]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      if (hex !== proposal.proposalHash) {
        throw new Error('The server listed a proposal under another hash.');
      }
      const frame = parseSelfRemoveProposal(message);
      if (
        frame.epoch !== status.epoch ||
        !sameBytes(frame.groupId, projectGroupId(projectId))
      ) {
        throw new Error('The proposal is for another group or epoch.');
      }
      senderLeaf = frame.senderLeaf;
    } catch {
      rejected.push(proposal.proposalHash);
      continue;
    }
    try {
      const processed = await ctx.sessions.process(ref, directory, message);
      if (
        processed.kind !== 'proposal' ||
        processed.proposalType !== 'self-remove'
      ) {
        rejected.push(proposal.proposalHash);
        continue;
      }
    } catch {
      rejected.push(proposal.proposalHash);
      continue;
    }
    applied.push(proposal.proposalHash);
    const sender = status.members.find((m) => m.index === senderLeaf);
    if (sender) leaving.add(sender.userId);
  }
  return {
    applied,
    rejected,
    leaving: [...leaving],
    settles: applied.length > 0 || rejected.length > 0
  };
}

/**
 * For the owner: identities the roles still list that the server reports
 * as having left (slice 5-5), to drop from the roles with any leaf they
 * hold, but for `leaving` (whose SelfRemove the Commit applies; mls-rs
 * refuses a leaf removed twice). A departure's Commit removes the leaf but
 * not the roles entry, which only the owner changes; until it goes, the
 * MLS rejoin rules would still let another device of that identity rejoin
 * with an old rejoin PSK (the Worker refuses one, since the member's access
 * is gone). A departure settled as rejected (the owner's rejoin, ADR-024,
 * Amendment 2026-12-04, or a committer's engine refusing the proposal)
 * leaves its leaves in the tree, and the Worker holds every write until
 * this drops them. That rests on the server's word that the identity left
 * and lost its access: a server that lies can make the owner's browser
 * drop an identity the server already shuts out.
 */
async function departedIdentities(
  ctx: ProjectGroupContext,
  projectId: string,
  status: SessionStatus,
  leaving: readonly string[] = []
): Promise<string[]> {
  const roles = status.roles;
  if (!roles || !ctx.api.proposals || status.epoch === null) return [];
  if (
    roles.users.find((user) => user.role === 'owner')?.userId !==
    ctx.account.userId
  ) {
    return [];
  }
  const listed = roles.users
    .filter((user) => user.role !== 'owner' && !leaving.includes(user.userId))
    .map((user) => user.userId);
  if (listed.length === 0) return [];
  const group = await fetchGroup(ctx, projectId);
  const { departed } = await ctx.api.proposals(
    projectId,
    group.keyEpochBase + status.epoch
  );
  return listed.filter((userId) => departed.includes(userId));
}

/** An open removal check (`ProjectGroupContext.removalChecks`). */
export interface RemovalCheck {
  /** Every removal of the step is recorded, or nothing advanced. */
  end(): Promise<void>;
}

export interface RemovalChecks {
  /** Durably marks `projectId`'s state as about to advance; throws if not. */
  begin(projectId: string): Promise<RemovalCheck>;
  /**
   * This device starts `projectId`'s group, so every later removal passes
   * through it: the owner's sweep may add a bound invitee without asking.
   * Best effort; without it, each Add needs the owner's confirmation.
   */
  historyEstablished?(projectId: string): Promise<void>;
  /**
   * This device is about to take `projectId`'s state from history it did
   * not process (an external rejoin), so removals before it are unknown
   * here: every Add needs the owner's confirmation from now on. Throws when
   * that cannot be written, and the rejoin does not go ahead.
   */
  historyUnknown?(projectId: string): Promise<void>;
}

/**
 * Runs `step`, which advances this device's state of `projectId` past
 * `epochBefore` by a Commit and reports its removals (resolving whether
 * they were all recorded), inside a removal check when this account owns
 * the project or its roles cannot say (members never add anyone). The
 * check ends once the removals are recorded, or when the step failed
 * without advancing the state; otherwise it stays open, and the owner's
 * sweep adds nobody to the project. A check that cannot begin throws
 * before `step` runs.
 */
async function withRemovalCheck<T>(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  status: SessionStatus,
  epochBefore: number | null,
  step: () => Promise<{ readonly result: T; readonly recorded: boolean }>
): Promise<T> {
  const owner = status.roles?.users.find(
    (user) => user.role === 'owner'
  )?.userId;
  if (!ctx.removalChecks || (owner && owner !== ctx.account.userId)) {
    return (await step()).result;
  }
  const check = await ctx.removalChecks.begin(projectId);
  let settled = false;
  try {
    const { result, recorded } = await step();
    settled = recorded;
    return result;
  } catch (error) {
    const after = await ctx.sessions.status(ref).catch(() => null);
    settled = after !== null && after.epoch === epochBefore;
    throw error;
  } finally {
    // An end that fails leaves the check open: the sweep only asks more.
    if (settled) await check.end().catch(() => undefined);
  }
}

/**
 * Tells `onMembersRemoved` which other members a processed or confirmed
 * Commit took the last leaf of (slice 5-5, for share-link reissue), and
 * `onMemberDevicesRemoved` which leaves it removed of other members who
 * stay (slice 5-7's rotation of a co-member's device removal, for new
 * share-authority statements). Resolves whether every removal of members
 * was recorded (true when there was none).
 */
async function reportRemovals(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  keyEpochBase: number,
  change: EpochChange
): Promise<boolean> {
  if (
    (!ctx.onMembersRemoved && !ctx.onMemberDevicesRemoved) ||
    change.removed.length === 0
  ) {
    return true;
  }
  const status = await ctx.sessions.status(ref);
  const keyEpoch = keyEpochBase + change.epoch;
  const others = change.removed.filter(
    (leaf) => leaf.userId !== ctx.account.userId
  );
  const stays = (userId: string) =>
    status.members.some((member) => member.userId === userId);
  const userIds = [...new Set(others.map((leaf) => leaf.userId))].filter(
    (userId) => !stays(userId)
  );
  const devices = others
    .filter((leaf) => stays(leaf.userId))
    .map(({ userId, deviceId }) => ({ userId, deviceId }));
  let recorded = true;
  try {
    if (userIds.length > 0 && ctx.onMembersRemoved) {
      recorded =
        (await ctx.onMembersRemoved({ projectId, keyEpoch, userIds })) !==
        false;
    }
  } catch {
    // The Commit stands either way; its removal check stays open.
    recorded = false;
  }
  try {
    if (devices.length > 0) {
      ctx.onMemberDevicesRemoved?.({ projectId, keyEpoch, devices });
    }
  } catch {
    // Best effort: the Commit stands either way.
  }
  return recorded;
}

/**
 * Whether a co-member's removed device may still know `keyEpoch`'s project
 * key (slice 5-7), so nothing new may be written under it: its leaf is
 * still in the group (it learns every new epoch), or its account's signed
 * cutoff names a later key epoch (the rotation has not landed). Only that
 * member's own devices can rotate (the policy lets a member remove only its
 * own identity's leaves); until one does, this browser reads but does not
 * write. Returns the member's user id, or null. This account's own removed
 * devices are `ensureProjectRotated`'s, before any write.
 */
export async function pendingMemberRotation(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<string | null> {
  const device = requireDevice(ctx);
  const { members } = await ctx.sessions.status(refOf(ctx, device, projectId));
  // A group of this account's leaves alone asks nothing more of the server.
  if (members.every((m) => m.userId === ctx.account.userId)) return null;
  const lists = (await projectDeviceLists(ctx, projectId)).filter(
    (list) =>
      list.userId !== ctx.account.userId && revokedDevices(list).length > 0
  );
  if (lists.length === 0) return null;
  // A cutoff that could not be read may name a later epoch: refuse.
  const cutoffs = await memberRevocationCutoffs(ctx, projectId, lists, {
    failClosed: true
  });
  for (const list of lists) {
    for (const revoked of revokedDevices(list)) {
      const cutoff = cutoffs.get(list.userId)?.get(revoked.id);
      if (
        members.some(
          (m) => m.userId === list.userId && m.deviceId === revoked.id
        ) ||
        (cutoff && keyEpoch < cutoff.keyEpoch)
      ) {
        return list.userId;
      }
    }
  }
  return null;
}

// --- Commit, catch up, recover --------------------------------------------

interface BuiltCommit {
  readonly request: CommitRequest;
  /**
   * The Commit carries a due rotation: replace the dedupe secret. So does
   * one that removes another member (decision M5), whatever this says.
   */
  readonly rotation: boolean;
  /** An owner's Add of an invitee (slice 5-3b). */
  readonly invitee?: InviteeAddition;
}

/**
 * Every Commit this account sends carries the rotation a removal left due:
 * the Remove of its own revoked leaves and a new dedupe secret. The Worker
 * counts this account's next member Commit as that rotation (its fence on
 * writes, slice 5-7), so no Commit of ours, a member removal or a role
 * change included, may leave a revoked leaf behind (#908 review).
 */
async function withDueRotation(
  ctx: ProjectGroupContext,
  projectId: string,
  status: SessionStatus,
  group: E2eeProjectGroupRecord,
  built: BuiltCommit
): Promise<BuiltCommit> {
  if (built.rotation) return built;
  const rotation = await rotationRequest(ctx, projectId, status, group);
  if (!rotation) return built;
  const remove = [
    ...new Set([...(built.request.remove ?? []), ...(rotation.remove ?? [])])
  ];
  return {
    ...built,
    request: { ...built.request, ...(remove.length ? { remove } : {}) },
    rotation: true
  };
}

/**
 * Catch up, build the Commit for the current epoch, submit it with its new
 * epoch's material, and rebase onto a winner up to `attempts` times. A null
 * build means nothing needs committing, unless proposals are pending in the
 * epoch (slice 5-5): every Commit settles those, and one is then sent to do
 * just that.
 */
async function commitLoop(
  ctx: ProjectGroupContext,
  projectId: string,
  build: (
    status: SessionStatus,
    group: E2eeProjectGroupRecord,
    departures: Departures
  ) => Promise<BuiltCommit | null>
): Promise<ProjectGroupState> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  const attempts = ctx.attempts ?? DEFAULT_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const caught = await catchUpProjectGroup(ctx, projectId);
    const group = await fetchGroup(ctx, projectId);
    const status = await ctx.sessions.status(ref);
    const members = await directoryFor(ctx, projectId, group);
    // A viewer never takes another member's proposal into its engine: the
    // Worker sequences none of its Commits that would carry one.
    const viewer = isViewer(ctx, status);
    const departures = viewer
      ? NO_DEPARTURES
      : await processDepartures(ctx, ref, projectId, group, status, members);
    const asked =
      (await build(status, group, departures)) ??
      (departures.settles ? { request: {}, rotation: false } : null);
    if (!asked) return caught;
    if (viewer && (group.pendingProposals ?? 0) > 0) {
      throw new ProjectGroupError(
        'departure-pending',
        VIEWER_DEPARTURE_PENDING
      );
    }
    const built = await withDueRotation(ctx, projectId, status, group, asked);
    const directory = withInvitee(members, built.invitee);
    // The Worker mirrors an owner's role changes and checks the new epoch's
    // roles against them (slice 5-4); an Add states its invitee instead.
    const roles = built.invitee ? [] : statedRoles(built.request);
    const pending = await ctx.sessions.commit(ref, directory, built.request);
    const submitted = await submitPending(
      ctx,
      device,
      projectId,
      group.keyEpochBase,
      directory,
      {
        commit: pending.commit,
        // Decision M5: someone loses access, so blob tags under the old
        // dedupe secret must not continue (as for D8's device removal).
        replaceDedupeSecret:
          built.rotation ||
          departures.applied.length > 0 ||
          (built.request.dropUsers?.length ?? 0) > 0,
        departures,
        ...(built.invitee
          ? { add: addRequest(built.invitee, pending.welcome) }
          : {}),
        roles,
        dropUsers: built.request.dropUsers ?? []
      }
    );
    if (submitted.accepted) {
      await withRemovalCheck(
        ctx,
        ref,
        projectId,
        status,
        status.epoch,
        async () => {
          const change = await ctx.sessions.confirmCommit(ref, directory);
          await publishConfirmedAuthority(
            ctx,
            projectId,
            submitted.group.keyEpochBase
          );
          return {
            result: undefined,
            recorded: await reportRemovals(
              ctx,
              ref,
              projectId,
              submitted.group.keyEpochBase,
              change
            )
          };
        }
      );
      return stateOf(submitted.group);
    }
    // The loser rebases: drop this Commit; the next catch-up processes the
    // winner before the change is built again.
    await ctx.sessions.discardCommit(ref);
  }
  throw new ProjectGroupError(
    'epoch-lost',
    'The project kept changing while this device committed. Try again.'
  );
}

/**
 * Commit a change (by default an empty Commit, which refreshes this leaf's
 * path secrets) after catching up. A rotation a removal left due rides
 * along in the same Commit. If another Commit takes the epoch first, this
 * one is discarded, the winner processed, and the change rebuilt on the
 * new epoch.
 */
export function commitProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string,
  request: CommitRequest = {}
): Promise<ProjectGroupState> {
  return commitLoop(ctx, projectId, async (status, group) => {
    const rotation = await rotationRequest(ctx, projectId, status, group);
    if (!rotation) return { request, rotation: false };
    const remove = [
      ...new Set([...(request.remove ?? []), ...(rotation.remove ?? [])])
    ];
    return {
      request: { ...request, ...(remove.length ? { remove } : {}) },
      rotation: true
    };
  });
}

/**
 * The role changes a Commit request's `setRoles` makes, as the Worker
 * reads them. An `owner` entry is passed on as it is, for the Worker to
 * refuse: `changeMemberRole` never builds one.
 */
function statedRoles(request: CommitRequest): E2eeMlsRoleChange[] {
  return (request.setRoles ?? []).map((change) => ({
    userId: change.userId,
    role: change.role as E2eeMlsRoleChange['role']
  }));
}

/**
 * Whether a stored pending Commit changes the roles (slice 5-4): it is
 * never resent bare, since the Worker refuses a role change it does not
 * state. The change it carried is made again by whoever asked for it.
 */
async function changesRoles(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  status: SessionStatus,
  directory: DirectoryInput
): Promise<boolean> {
  const next = await ctx.sessions.previewPending(ref, directory);
  let roles: ProjectRoles;
  try {
    roles = parseGroupInfoContext(next.groupInfo).roles;
  } catch {
    return true;
  }
  const before = new Map(
    (status.roles?.users ?? []).map((user) => [user.userId, user.role])
  );
  return (
    roles.users.length !== before.size ||
    roles.users.some((user) => before.get(user.userId) !== user.role)
  );
}

// --- Role changes (slice 5-4) -------------------------------------------------

/**
 * The owner changes a member's role (ADR-024, roles): one Commit whose
 * `setRoles` gives `userId` the new role from the next epoch on. Every
 * member's MLS policy accepts it only from the owner; the Worker mirrors
 * it into `project_members` in the same batch and refuses a Commit whose new
 * roles are not exactly that change. A demoted editor's earlier versions
 * keep verifying (each is checked against the roles of its own epoch); from
 * the new epoch on, its browser and the Worker refuse its writes, and every
 * browser refuses a version it signs. Ownership never moves on an
 * encrypted project. Resolves without a Commit when the role already holds.
 */
export function changeMemberRole(
  ctx: ProjectGroupContext,
  projectId: string,
  userId: string,
  role: 'editor' | 'viewer'
): Promise<ProjectGroupState> {
  if ((role as string) !== 'editor' && (role as string) !== 'viewer') {
    return Promise.reject(
      new ProjectGroupError(
        'membership-refused',
        'An encrypted project’s owner cannot be changed.'
      )
    );
  }
  return commitLoop(ctx, projectId, async (status, group) => {
    const owner = status.roles?.users.find((entry) => entry.role === 'owner');
    if (owner?.userId !== ctx.account.userId) {
      throw new ProjectGroupError(
        'membership-refused',
        'Only the owner can change roles in an encrypted project.'
      );
    }
    if (userId === owner.userId) {
      throw new ProjectGroupError(
        'membership-refused',
        'An encrypted project’s owner cannot be changed.'
      );
    }
    const entry = status.roles?.users.find((u) => u.userId === userId);
    if (!entry) {
      throw new ProjectGroupError(
        'membership-refused',
        'That person is not a member of this project.'
      );
    }
    if (entry.role === role) return null;
    const rotation = await rotationRequest(ctx, projectId, status, group);
    return {
      request: {
        setRoles: [{ userId, role }],
        ...(rotation?.remove?.length ? { remove: rotation.remove } : {})
      },
      rotation: rotation !== null
    };
  });
}

// --- Removal and leaving (slice 5-5) ---------------------------------------

/**
 * The owner removes a member (ADR-024, removing a member): one Commit whose
 * `dropUsers` takes the identity out of the roles with every leaf it holds,
 * so the new epoch's keys are ones it never sees. The Worker deletes its
 * `project_members` row, its wraps and its assistant consent in the same
 * batch; the Commit replaces the dedupe secret (decision M5) and tells
 * `onMembersRemoved`. A departure of that member still pending is
 * committed first: mls-rs refuses a Commit that removes one leaf by its
 * own SelfRemove and by the drop.
 */
export async function removeMember(
  ctx: ProjectGroupContext,
  projectId: string,
  userId: string
): Promise<ProjectGroupState> {
  for (let round = 0; round < (ctx.attempts ?? DEFAULT_ATTEMPTS); round++) {
    let departing = false;
    const state = await commitLoop(
      ctx,
      projectId,
      async (status, _group, departures) => {
        const owner = status.roles?.users.find((u) => u.role === 'owner');
        if (owner?.userId !== ctx.account.userId) {
          throw new ProjectGroupError(
            'membership-refused',
            'Only the owner can remove members of an encrypted project.'
          );
        }
        if (userId === owner.userId) {
          throw new ProjectGroupError(
            'membership-refused',
            'The owner cannot be removed from an encrypted project.'
          );
        }
        if (!status.roles?.users.some((u) => u.userId === userId)) {
          departing = false;
          return null;
        }
        departing = departures.leaving.includes(userId);
        // Its own departure first; the drop follows in the next round.
        if (departing) return { request: {}, rotation: false };
        return { request: { dropUsers: [userId] }, rotation: false };
      }
    );
    if (!departing) return state;
  }
  throw new ProjectGroupError(
    'epoch-lost',
    'The member kept departing while this device removed them. Try again.'
  );
}

/**
 * This account leaves a project (ADR-024: leaving is a proposal, never a
 * Commit by the leaver, RFC 9420 §12.2). This device first removes the
 * account's other leaves in a Commit of its own (a member may remove
 * leaves of its own identity), then sends a SelfRemove proposal of its own
 * leaf, which the Worker stores and on which it drops the account's access
 * at once (decision M4): the project's row, wraps and assistant consent.
 * The owner or an editor commits the departure (a viewer cannot, ADR-024,
 * Amendment 2026-12-04); writers do before their next
 * write. The owner cannot leave.
 */
export async function leaveProject(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<void> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  if (!ctx.api.propose) {
    throw new ProjectGroupError(
      'server-mismatch',
      'This server cannot store a departure.'
    );
  }
  const attempts = ctx.attempts ?? DEFAULT_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await commitLoop(ctx, projectId, async (status) => {
      const roles = status.roles?.users ?? [];
      if (
        roles.find((u) => u.role === 'owner')?.userId === ctx.account.userId
      ) {
        throw new ProjectGroupError(
          'membership-refused',
          'The owner cannot leave an encrypted project.'
        );
      }
      if (!roles.some((u) => u.userId === ctx.account.userId)) {
        throw new ProjectGroupError(
          'membership-refused',
          'This account is not a member of the project.'
        );
      }
      const remove = status.members
        .filter(
          (m) => m.userId === ctx.account.userId && m.index !== status.ownIndex
        )
        .map((m) => m.index);
      return remove.length ? { request: { remove }, rotation: false } : null;
    });
    const group = await fetchGroup(ctx, projectId);
    const status = await ctx.sessions.status(ref);
    if (status.epoch !== group.epoch) continue;
    const message = await ctx.sessions.proposeSelfRemove(
      ref,
      await directoryFor(ctx, projectId, group)
    );
    try {
      await ctx.api.propose(projectId, {
        epoch: status.epoch,
        deviceId: device.deviceId,
        kind: 'self-remove',
        message: b64(message)
      });
      return;
    } catch (error) {
      // Someone committed meanwhile: catch up and propose again.
      if (isApiError(error, 'E2EE_EPOCH_STALE')) continue;
      throw error;
    }
  }
  throw new ProjectGroupError(
    'epoch-lost',
    'The project kept changing while this device left. Try again.'
  );
}

// --- Adding an invitee (slice 5-3b) -----------------------------------------

/** One KeyPackage of the invitee, as the owner's claim returned it. */
export interface InviteeKeyPackage {
  readonly deviceId: string;
  readonly keyPackage: Uint8Array;
  /** Hex SHA-256 of `keyPackage`, as the Add names it. */
  readonly keyPackageHash: string;
  /** The device's certified leaf for this project, which it carries. */
  readonly leafKey: Uint8Array;
  readonly certification: Uint8Array;
}

/** What the owner's Add brings in, all checked by the caller first. */
export interface InviteeAddition {
  readonly invitationId: string;
  readonly userId: string;
  /** The role the owner-signed invitation statement names. */
  readonly role: 'editor' | 'viewer';
  /**
   * The invitee's device list, which the owner verified (slice 5-1):
   * every KeyPackage's leaf is certified by one of its devices.
   */
  readonly list: VerifiedDeviceList;
  readonly keyPackages: readonly InviteeKeyPackage[];
}

/**
 * The directory an Add is built and confirmed with: the members' as usual,
 * plus the invitee's verified list and the leaves of the claimed
 * KeyPackages, which the registry holds only once the Add lands. The
 * invitee's revoked devices get cutoff 0 where nothing names one: they
 * were revoked before this group could give them a key, so none of its
 * rejoin PSKs is one they may know of.
 */
function withInvitee(
  directory: DirectoryInput,
  invitee: InviteeAddition | undefined
): DirectoryInput {
  if (!invitee) return directory;
  const listed = directory.lists.some((list) => list.userId === invitee.userId);
  const cutoffs = new Map(directory.revocationCutoffs ?? []);
  const devices = new Map(cutoffs.get(invitee.userId) ?? []);
  for (const revoked of revokedDevices(invitee.list)) {
    if (!devices.has(revoked.id)) devices.set(revoked.id, 0);
  }
  cutoffs.set(invitee.userId, devices);
  return {
    lists: listed ? directory.lists : [...directory.lists, invitee.list],
    certifications: [
      ...directory.certifications,
      ...invitee.keyPackages.map((entry): LeafCertification => ({
        userId: invitee.userId,
        deviceId: entry.deviceId,
        leafKey: entry.leafKey,
        certification: entry.certification
      }))
    ],
    revocationCutoffs: cutoffs
  };
}

function addRequest(
  invitee: InviteeAddition,
  welcome: Uint8Array | null
): E2eeMlsAddRequest {
  if (!welcome) throw new Error('An Add produced no Welcome.');
  return {
    invitationId: invitee.invitationId,
    keyPackages: invitee.keyPackages.map((entry) => ({
      userId: invitee.userId,
      deviceId: entry.deviceId,
      keyPackageHash: entry.keyPackageHash
    })),
    welcome: b64(welcome)
  };
}

/**
 * The owner's Add of an invitee (ADR-024, Sharing and collaboration; slice
 * 5-3b): one Commit adds every claimed KeyPackage (decision M3: each
 * invitee device that published one; the others rejoin from them) and
 * lists the identity in the roles with the invitation's role. It travels
 * with the Welcome, the invitation and the KeyPackages it consumes (the
 * Worker refuses any other set), the new epoch's GroupInfo, the owner's
 * own wraps of the new epoch and its key archive, whose records the
 * invitee's join verifies. The policy (only the owner adds identities) and
 * the directory (each new leaf certified by a device of the verified list)
 * run as for any Commit; a Commit that lost its epoch is rebuilt on the
 * winner with the same KeyPackages. A rotation a removal left due rides
 * along.
 */
export function addInvitee(
  ctx: ProjectGroupContext,
  projectId: string,
  invitee: InviteeAddition,
  options: {
    /**
     * Runs on every attempt after catching up, just before the Add is
     * built: a throw stops the Add. The caller's last word on whether the
     * invitee may still be added, after this device processed whatever
     * Commits came in (a removal of that invitee by another device of the
     * owner included, recorded by `onMembersRemoved` before this runs).
     */
    readonly authorize?: () => Promise<void>;
  } = {}
): Promise<ProjectGroupState> {
  if (invitee.list.userId !== invitee.userId) {
    return Promise.reject(
      new ProjectGroupError(
        'server-mismatch',
        'The invitee’s device list is another account’s.'
      )
    );
  }
  if (invitee.keyPackages.length === 0) {
    return Promise.reject(
      new ProjectGroupError('key-missing', 'The invitee has no KeyPackage.')
    );
  }
  return commitLoop(ctx, projectId, async (status, group) => {
    await options.authorize?.();
    const rotation = await rotationRequest(ctx, projectId, status, group);
    const request: CommitRequest = {
      add: invitee.keyPackages.map((entry) => entry.keyPackage),
      setRoles: [{ userId: invitee.userId, role: invitee.role }],
      ...(rotation?.remove?.length ? { remove: rotation.remove } : {})
    };
    return { request, rotation: rotation !== null, invitee };
  });
}

const isPolicyRefusal = (error: unknown, code: string) =>
  error instanceof Error &&
  error.name === 'MlsError' &&
  (error as { kind?: unknown }).kind === 'policy' &&
  ((error as { reasons?: { code?: unknown }[] }).reasons ?? []).some(
    (reason) => reason.code === code
  );

/** Sessions proven to belong to the server's current group generation. */
const currentGenerations = new Set<string>();

/**
 * After a reset (generation > 0) a session from an earlier group would read
 * the new group's epochs as its own: its epoch authenticator must match the
 * one the key archive of its key epoch records.
 */
async function requireCurrentGeneration(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  group: E2eeProjectGroupRecord,
  epoch: number
): Promise<void> {
  if (group.generation === 0) return;
  const stale = () =>
    new ProjectGroupError(
      'no-session',
      'This device’s encryption state is from before the project’s group was reset.'
    );
  if (epoch > group.epoch) throw stale();
  const keyEpoch = group.keyEpochBase + epoch;
  const id = JSON.stringify([
    ref.userId,
    ref.projectId,
    group.groupId,
    keyEpoch
  ]);
  if (currentGenerations.has(id)) return;
  const own = (await ctx.sessions.epochMaterial(ref)).epochAuthenticator;
  const recorded = await epochAuthenticatorForEpoch(
    ctx,
    ref.projectId,
    keyEpoch
  ).catch(() => null);
  if (!recorded || !sameBytes(own, recorded)) throw stale();
  currentGenerations.add(id);
}

/**
 * The revoked devices' cutoffs of the account that sent `commit`: this
 * account's own, or a co-member's from its signed statements (slice 5-7).
 */
async function senderCutoffs(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord,
  commit: E2eeMlsCommitRecord
): Promise<ReadonlyMap<string, ProjectCutoff>> {
  const sender = commit.senderUserId;
  return sender && sender !== ctx.account.userId
    ? ((await memberRevocationCutoffs(ctx, projectId)).get(sender) ??
        new Map<string, ProjectCutoff>())
    : await projectRevocationCutoffs(ctx, projectId, group);
}

/** A Commit sequenced before the epoch a removal's rotation was made in. */
const beforeRotation = (
  group: E2eeProjectGroupRecord,
  commit: E2eeMlsCommitRecord,
  cutoff: ProjectCutoff | undefined
) =>
  cutoff?.signed === true &&
  group.keyEpochBase + commit.epoch < cutoff.keyEpoch - 1;

const missedHistory = () =>
  new ProjectGroupError(
    'no-session',
    'This device must rejoin the project: it missed Commits from a device that has since been removed.'
  );

/**
 * A Commit the policy refused because a revoked device signed it. One sent
 * before the epoch the removal's rotation was made in is history this state
 * can no longer process: the device rejoins from the key archives
 * (`no-session`). One sent in or after that epoch is a removed device's
 * later Commit, and is refused (`removed-device`). A co-member's removed
 * device (slice 5-7) is judged by that member's own signed cutoffs.
 */
async function revokedCommitter(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord,
  commit: E2eeMlsCommitRecord
): Promise<ProjectGroupError> {
  const cutoffs = await senderCutoffs(ctx, projectId, group, commit);
  const cutoff = commit.senderDeviceId
    ? cutoffs.get(commit.senderDeviceId)
    : undefined;
  if (beforeRotation(group, commit, cutoff)) return missedHistory();
  return new ProjectGroupError(
    'removed-device',
    `The server delivered a Commit for epoch ${commit.epoch} signed by a removed device. It was refused.`
  );
}

/**
 * The directory for processing a co-member's Commit that today's directory
 * refuses because of that member's later device removal (slice 5-7): a
 * Commit its since-removed device sent, or an External Commit of another of
 * its devices with a rejoin PSK from before the revocation. When the
 * member's signed cutoff places the removal's rotation after the Commit,
 * the Commit was valid when it was made, and the removed devices count as
 * active for it (`DirectoryInput.activeAt`). Null when nothing qualifies.
 *
 * Without this a member whose devices were all behind could not follow:
 * rejoining needs that account's wraps of the current epoch, which only a
 * device that processed it posts. This account's own removed devices keep
 * slice 4-10's way (rejoin from the archives: the rotation carried this
 * account's wraps). Only signed cutoffs count, never
 * `UNSIGNED_SHARED_CUTOFF`, so an unsigned revocation never lets anything
 * through.
 */
async function historicalDirectory(
  ctx: ProjectGroupContext,
  projectId: string,
  group: E2eeProjectGroupRecord,
  directory: DirectoryInput,
  commit: E2eeMlsCommitRecord
): Promise<DirectoryInput | null> {
  const sender = commit.senderUserId;
  if (!sender || sender === ctx.account.userId) return null;
  const cutoffs = (
    await memberRevocationCutoffs(ctx, projectId, directory.lists)
  ).get(sender);
  const active = new Set<string>();
  for (const [deviceId, cutoff] of cutoffs ?? []) {
    if (beforeRotation(group, commit, cutoff)) active.add(deviceId);
  }
  if (active.size === 0) return null;
  const devices = new Map(directory.revocationCutoffs?.get(sender) ?? []);
  for (const deviceId of active) devices.delete(deviceId);
  return {
    ...directory,
    revocationCutoffs: new Map([
      ...(directory.revocationCutoffs ?? []),
      [sender, devices]
    ]),
    activeAt: new Map([[sender, active]])
  };
}

/**
 * Processes one Commit the sequencer accepted. A Commit that applies stored
 * proposals by reference (a departure, slice 5-5) needs them first: the
 * engine reports the missing proposal, the ones that Commit's epoch
 * settled as applied are processed, after the same framing check as for a
 * committer, and the Commit is processed again.
 */
async function processCommit(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  group: E2eeProjectGroupRecord,
  directory: DirectoryInput,
  commit: E2eeMlsCommitRecord
) {
  const message = bytes(commit.message);
  try {
    return await ctx.sessions.process(ref, directory, message);
  } catch (error) {
    if (
      !ctx.api.proposals ||
      !(error instanceof Error) ||
      !/ProposalNotFound/.test(error.message)
    ) {
      throw error;
    }
  }
  const { committed } = await ctx.api.proposals(
    projectId,
    group.keyEpochBase + commit.epoch
  );
  for (const proposal of committed) {
    const proposalBytes = bytes(proposal.message);
    let frame;
    try {
      frame = parseSelfRemoveProposal(proposalBytes);
    } catch {
      continue;
    }
    if (
      frame.epoch !== commit.epoch ||
      !sameBytes(frame.groupId, projectGroupId(projectId))
    ) {
      continue;
    }
    await ctx.sessions.process(ref, directory, proposalBytes);
  }
  return ctx.sessions.process(ref, directory, message);
}

/**
 * Process every Commit the sequencer accepted after this device's epoch,
 * after resolving any Commit a crash left pending.
 */
export async function catchUpProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<ProjectGroupState> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  if (!(await ctx.sessions.leaf(ref))) {
    throw new ProjectGroupError(
      'no-session',
      'This device has not joined the project’s group yet.'
    );
  }
  const foreign = await foreignLocalState(ctx, ref, projectId);
  if (foreign) {
    await ctx.sessions.discardSession(ref, foreign.signatureKey);
    throw new ProjectGroupError(
      'no-session',
      'This device’s encryption state for the project was never part of its group and was discarded. Join the group again.'
    );
  }
  await recoverProjectGroup(ctx, projectId);
  let group = await fetchGroup(ctx, projectId);
  const attempts = ctx.attempts ?? DEFAULT_ATTEMPTS;
  let moved = 0;
  for (;;) {
    const status = await ctx.sessions.status(ref);
    if (!status.inGroup || status.epoch === null) {
      throw new ProjectGroupError(
        'no-session',
        'This device is no longer in the project’s group.'
      );
    }
    let epoch = status.epoch;
    await requireCurrentGeneration(ctx, ref, group, epoch);
    // Wraps the Worker refused for the epoch this session is at go first,
    // even with no Commit to process: the caller may be about to commit,
    // and the next Commit either way would drop that epoch's keys.
    if (!(await settleEpochWraps(ctx, ref, projectId, group, epoch))) {
      // Another tab moved the session on since its status was read.
      if (++moved >= attempts) {
        throw new ProjectGroupError(
          'epoch-lost',
          'The project kept changing while this device caught up. Try again.'
        );
      }
      group = await fetchGroup(ctx, projectId);
      continue;
    }
    const page = await ctx.api.commits(projectId, epoch);
    if (page.commits.length === 0) {
      if (group.epoch > epoch) {
        throw new ProjectGroupError(
          'server-mismatch',
          `The server's group is at epoch ${group.epoch} but holds no Commit after ${epoch}.`
        );
      }
      await publishSessionAuthority(ctx, projectId, group.keyEpochBase);
      return { epoch, keyEpoch: group.keyEpochBase + epoch };
    }
    // Leaves are stored with the Commit that adds them, so reading them
    // after the Commits covers every leaf those Commits name.
    const directory = await directoryFor(ctx, projectId, group);
    for (const commit of page.commits) {
      if (commit.epoch !== epoch) {
        throw new ProjectGroupError(
          'server-mismatch',
          `The server skipped from epoch ${epoch} to ${commit.epoch}.`
        );
      }
      const next = await processInCheck(
        ctx,
        ref,
        projectId,
        status,
        epoch,
        group,
        directory,
        commit
      );
      if (next === null) {
        throw new ProjectGroupError(
          'no-session',
          'This device was removed from the project’s group.'
        );
      }
      epoch = next;
      const unstored = unstoredEpochWraps.get(unstoredKey(ctx, projectId));
      if (unstored !== undefined) refuseUnstoredEpoch(unstored);
    }
    if (!page.more) group = await fetchGroup(ctx, projectId);
  }
}

/**
 * Processes one Commit during catch-up inside a removal check, then
 * remembers its roles and reports its removals. Resolves the new epoch, or
 * null when the Commit removed this device (its removals of others are
 * still reported).
 */
function processInCheck(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  status: SessionStatus,
  epoch: number,
  group: E2eeProjectGroupRecord,
  directory: DirectoryInput,
  commit: E2eeMlsCommitRecord
): Promise<number | null> {
  return withRemovalCheck(ctx, ref, projectId, status, epoch, async () => {
    const change = await processAccepted(
      ctx,
      ref,
      projectId,
      group,
      directory,
      commit
    );
    if (!change.removedSelf) {
      await afterProcessed(ctx, ref, projectId, group.keyEpochBase, commit);
    }
    return {
      result: change.removedSelf ? null : change.epoch,
      recorded: await reportRemovals(
        ctx,
        ref,
        projectId,
        group.keyEpochBase,
        change
      )
    };
  });
}

/**
 * Processes one Commit the sequencer accepted during catch-up, with the
 * historical directory a revoked device's Commit needs, and refuses
 * anything that is not a Commit.
 */
async function processAccepted(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  group: E2eeProjectGroupRecord,
  directory: DirectoryInput,
  commit: E2eeMlsCommitRecord
): Promise<EpochChange> {
  let processed;
  try {
    processed = await processCommit(
      ctx,
      ref,
      projectId,
      group,
      directory,
      commit
    );
  } catch (error) {
    const revoked = isPolicyRefusal(error, 'credential-revoked');
    const historic =
      revoked || isPolicyRefusal(error, 'rejoin-psk-before-revocation')
        ? await historicalDirectory(ctx, projectId, group, directory, commit)
        : null;
    if (!historic) {
      if (revoked) {
        throw await revokedCommitter(ctx, projectId, group, commit);
      }
      throw error;
    }
    processed = await processCommit(
      ctx,
      ref,
      projectId,
      group,
      historic,
      commit
    );
  }
  if (processed.kind !== 'commit') {
    throw new ProjectGroupError(
      'server-mismatch',
      'The sequencer delivered a message that is not a Commit.'
    );
  }
  return processed.change;
}

/**
 * After a processed Commit: remember the new epoch's roles as this
 * device's own session holds them (what `epochRoles` then answers), and,
 * when someone else sent it, post this account's own wraps of the new
 * epoch's project key and rejoin PSK (slice 5-2, decision D1), so its other
 * devices can read and rejoin. The wraps are best effort: the Commit is
 * processed either way, and another device of the account that later
 * processes a Commit posts its own epoch's.
 */
async function afterProcessed(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  keyEpochBase: number,
  commit: E2eeMlsCommitRecord
): Promise<void> {
  const status = await ctx.sessions.status(ref);
  if (status.epoch === null) return;
  const keyEpoch = keyEpochBase + status.epoch;
  if (status.roles) {
    knownRoles.set(rolesId(ctx, projectId, keyEpoch), status.roles);
  }
  if (commit.senderUserId === ctx.account.userId || !ctx.api.postKeys) return;
  try {
    // Another tab moved the session on since (or reset the group): these
    // are not this epoch's keys. That tab posts its own epoch's.
    const material = await ownEpochMaterial(
      ctx,
      ref,
      projectId,
      keyEpoch,
      status.epoch
    );
    if (!material) return;
    await postOwnEpochKeys(ctx, projectId, keyEpoch, material);
  } catch (error) {
    // Best effort, as above, except a refusal under a replaced account
    // key: catch-up then stops here, keeping this epoch's keys.
    if (isEpochWrapRefusal(error)) {
      unstoredEpochWraps.set(unstoredKey(ctx, projectId), keyEpoch);
    }
  }
}

/**
 * Wraps `keyEpoch`'s project key and rejoin PSK under this account's
 * current account key and posts them as its own (`POST …/keys`, slice
 * 5-2). The server keeps a wrap already stored for that epoch. The key
 * goes into the page's cache only once the server holds it for that
 * epoch: the stored wrap is the one posted, or opens to the same key.
 */
export async function postOwnEpochKeys(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  material: { readonly projectKey: Uint8Array; readonly rejoinPsk: RejoinPsk }
): Promise<void> {
  const device = requireDevice(ctx);
  if (!ctx.api.postKeys) {
    throw new ProjectGroupError(
      'server-mismatch',
      'This server cannot store a member’s own keys.'
    );
  }
  const wraps = await wrapEpochKeys(
    ctx,
    projectId,
    keyEpoch,
    material.projectKey,
    material.rejoinPsk
  );
  const { wraps: stored } = await ctx.api.postKeys(projectId, {
    deviceId: device.deviceId,
    keyEpoch,
    wraps
  });
  const posted = wraps.find((wrap) => wrap.purpose === 'project-key')!;
  const kept = stored.find(
    (wrap) => wrap.purpose === 'project-key' && wrap.keyEpoch === keyEpoch
  );
  if (!kept) return;
  if (kept.wrapped !== posted.wrapped) {
    const opened = await openWrap(
      ctx,
      kept,
      projectKeyContext(ctx.account.userId, projectId, keyEpoch)
    ).catch(() => null);
    const same = opened !== null && sameBytes(opened, material.projectKey);
    opened?.fill(0);
    if (!same) return;
  }
  rememberProjectKey(
    ctx.account.userId,
    projectId,
    keyEpoch,
    material.projectKey
  );
}

// --- Roles of an epoch (slice 5-2) ------------------------------------------

/** Roles this page verified, by account, project and key epoch. */
const knownRoles = new Map<string, ProjectRoles>();
const rolesId = (
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
) => JSON.stringify([ctx.account.userId, projectId, keyEpoch]);

/**
 * Forgets the roles this page verified for one project: a migration's
 * staged group the account dropped (slice 7-2), whose key epochs a new
 * staging reuses.
 */
export function forgetEpochRoles(userId: string, projectId: string): void {
  verifiedEpochs = new WeakMap();
  for (const id of [...knownRoles.keys()]) {
    const [user, project] = JSON.parse(id) as [string, string];
    if (user === userId && project === projectId) knownRoles.delete(id);
  }
}

/**
 * The MLS roles the project's group held in `keyEpoch` (slice 5-2): what
 * this device's own session held when it reached that epoch, or the
 * roles extension of the GroupContext in that epoch's key archive record,
 * verified (signed by a member's device, opened under the epoch's project
 * key and bound to its epoch authenticator) and checked to be this
 * project's group at that epoch. Versions are tied to MLS authority by
 * the role their author held in their own epoch.
 */
export async function epochRoles(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  deviceLists?: readonly VerifiedDeviceList[]
): Promise<ProjectRoles> {
  return (
    await epochAuthority(ctx, projectId, keyEpoch, undefined, deviceLists)
  ).roles;
}

type VerifiedEpochAuthority = EpochAuthority & {
  readonly keyEpochBase: number;
  readonly anchor: Uint8Array;
  readonly records: Uint8Array[];
};
let verifiedEpochs = new WeakMap<
  ProjectGroupContext,
  Map<string, VerifiedEpochAuthority>
>();

/** A read-only historical unlock met a key made after the floor. */
function historicalKeyUnreachable(
  ctx: ProjectGroupContext,
  error: unknown
): error is EncryptionFlowError {
  return (
    ctx.account.historical === true &&
    error instanceof EncryptionFlowError &&
    error.code === 'missing-wrap'
  );
}

/** A policy-verified transcript/tree, never roles merely parsed from an archive. */
export async function epochAuthority(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  opened?: {
    readonly body: KeyArchiveBody;
    readonly key: Uint8Array;
    readonly genesis?: boolean;
  },
  /** Current, verified lists already read by this log-verification operation. */
  deviceLists?: readonly VerifiedDeviceList[]
): Promise<VerifiedEpochAuthority> {
  try {
    await loadProjectAuthority(ctx, projectId).catch(async (error: unknown) => {
      if (
        !(
          (error instanceof ProjectAuthorityError &&
            error.code === 'signer-untrusted') ||
          historicalKeyUnreachable(ctx, error)
        ) ||
        !(
          await (ctx.authorityStore ?? projectAuthorityStore()).read(
            ctx.account.userId,
            projectId
          )
        ).owner
      )
        throw error;
      // Independent owner intent permits checking the archive's owner-signed
      // roots even on a cold replacement. Adopt nothing from the retired
      // sibling's unpinned record; full manifest and policy replay follow.
      // A historical unlock (ADR-024 stage (b)) is the same case for a
      // record republished under an account key K₁ cannot reach: it checks
      // the epochs K₁ reaches against the pinned owner, and pins nothing.
    });
    const accountState = await cachedProjectAuthorityState(ctx, projectId);
    const pinned = await cachedProjectAuthorityManifest(ctx, projectId);
    const pinnedRoot =
      pinned &&
      [...decodeMlsAuthorityManifest(pinned.statement).roots]
        .reverse()
        .find((root) => root.keyEpochBase <= keyEpoch);
    const heads = deviceLists ?? (await projectDeviceLists(ctx, projectId));
    const cacheId = JSON.stringify([
      getKeySessionRevision(),
      projectId,
      keyEpoch,
      pinnedRoot,
      accountState && [
        accountState.latestKeyEpoch,
        accountState.latestGroupInfo
      ],
      heads.map((list) => [
        list.userId,
        toHex(list.identityKeyHash),
        toHex(list.entries.at(-1)!.hash)
      ])
    ]);
    const cache =
      verifiedEpochs.get(ctx) ?? new Map<string, VerifiedEpochAuthority>();
    verifiedEpochs.set(ctx, cache);
    const known = cache.get(cacheId);
    // A cached result is an immutable, previously authenticated historical
    // fact. Current device cutoffs still govern each envelope signature.
    // Join bootstraps always verify their supplied archive bytes afresh.
    if (known && !opened) return structuredClone(known);
    const key =
      opened?.key ?? (await projectKeyForEpoch(ctx, projectId, keyEpoch));
    const body =
      opened?.body ??
      (await openArchive(
        ctx,
        projectId,
        keyEpoch,
        key,
        await fetchArchive(ctx, projectId, keyEpoch),
        heads
      ));
    const suppliedManifest = body.authorityManifest ?? pinned;
    if (!suppliedManifest)
      throw new Error('The archive has no authenticated MLS roots.');
    let manifest: MlsAuthorityManifest;
    try {
      manifest = await acceptProjectAuthorityManifest(
        ctx,
        projectId,
        suppliedManifest
      );
    } catch (error) {
      // Retired owner devices cannot introduce checkpoints, but roots already
      // accepted independently remain usable for full historical replay.
      const pinned = await cachedProjectAuthorityManifest(ctx, projectId);
      if (!pinned) throw error;
      const trusted = decodeMlsAuthorityManifest(pinned.statement);
      const claimed = decodeMlsAuthorityManifest(suppliedManifest.statement);
      if (
        claimed.projectId !== trusted.projectId ||
        claimed.ownerUserId !== trusted.ownerUserId ||
        claimed.ownerIdentityKeyHash !== trusted.ownerIdentityKeyHash ||
        claimed.roots.length > trusted.roots.length ||
        claimed.roots.some(
          (entry, index) =>
            JSON.stringify(entry) !== JSON.stringify(trusted.roots[index])
        )
      )
        throw error;
      manifest = trusted;
    }
    const root = [...manifest.roots]
      .reverse()
      .find((entry) => entry.keyEpochBase <= keyEpoch);
    if (!root)
      throw new Error('No authenticated generation covers this key epoch.');
    const newest = await cachedProjectAuthorityManifest(ctx, projectId);
    const trustedManifest = newest
      ? decodeMlsAuthorityManifest(newest.statement)
      : manifest;
    if (newest) {
      const roots = decodeMlsAuthorityManifest(newest.statement).roots;
      const actual = [...roots]
        .reverse()
        .find((entry) => entry.keyEpochBase <= keyEpoch);
      if (!actual || JSON.stringify(actual) !== JSON.stringify(root))
        throw new Error(
          'The archive assigns this key epoch to an older MLS generation.'
        );
    }
    const epoch = keyEpoch - root.keyEpochBase;
    const endpoints: { keyEpoch: number; groupInfo: string }[] = [];
    const accountRoot =
      accountState &&
      decodeMlsAuthorityManifest(
        bytes(accountState.manifest.statement)
      ).roots.at(-1)!;
    if (accountState && accountRoot?.generation === root.generation)
      endpoints.push({
        keyEpoch: accountState.latestKeyEpoch,
        groupInfo: accountState.latestGroupInfo
      });
    const following = trustedManifest.roots[root.generation + 1];
    if (following?.previousGroupInfo)
      endpoints.push({
        keyEpoch: following.keyEpochBase - 1,
        groupInfo: following.previousGroupInfo
      });
    const through = Math.max(
      keyEpoch,
      ...endpoints.map((point) => point.keyEpoch)
    );
    let anchor = bytes(root.groupInfo);
    let first = root.keyEpochBase;
    const checkpoint = manifest.checkpoint;
    if (
      !opened?.genesis &&
      checkpoint &&
      checkpoint.generation === root.generation &&
      checkpoint.keyEpoch <=
        Math.min(keyEpoch, ...endpoints.map((point) => point.keyEpoch))
    ) {
      anchor = bytes(checkpoint.groupInfo);
      first = checkpoint.keyEpoch;
    }
    if (through - first > MAX_ARCHIVED_KEYS)
      throw new Error('This history needs a newer owner checkpoint.');
    const terminalKey =
      through === keyEpoch
        ? key
        : await projectKeyForEpoch(ctx, projectId, through);
    const terminalBody =
      through === keyEpoch
        ? body
        : await openArchive(
            ctx,
            projectId,
            through,
            terminalKey,
            await fetchArchive(ctx, projectId, through)
          );
    const keys = new Map(
      terminalBody.previousKeys.map((entry) => [entry.keyEpoch, entry.key])
    );
    keys.set(keyEpoch, key);
    keys.set(through, terminalKey);
    const records: Uint8Array[] = [];
    const recordBodies = new Map<number, KeyArchiveBody>([
      [keyEpoch, body],
      [through, terminalBody]
    ]);
    let total = anchor.length + body.epochRecord.length;
    let after = first;
    while (after < through) {
      const page = await ctx.api.archives(projectId, { after });
      const before = after;
      for (const archive of page.archives) {
        if (archive.keyEpoch > through) break;
        if (archive.keyEpoch !== after + 1)
          throw new Error('The MLS archive has a gap.');
        const recordKey = keys.get(archive.keyEpoch);
        if (!recordKey)
          throw new Error('The archive omits a required historical key.');
        const record = recordBodies.has(archive.keyEpoch)
          ? recordBodies.get(archive.keyEpoch)!
          : await openArchive(
              ctx,
              projectId,
              archive.keyEpoch,
              recordKey,
              archive
            );
        total += record.epochRecord.length;
        if (total > 64 * 1024 * 1024)
          throw new Error(
            'This history exceeds the MLS verification byte budget.'
          );
        records.push(record.epochRecord);
        recordBodies.set(archive.keyEpoch, record);
        after = archive.keyEpoch;
        if (after === through) break;
      }
      if (after === before || (after < through && !page.more))
        throw new Error('The MLS history ends before its target.');
    }
    const ref = {
      userId: ctx.account.userId,
      deviceId: ctx.device?.deviceId ?? 'authority-reader',
      projectId
    };
    // Bounded, unverified hints: certifications and replay authenticate the tree.
    const claims = new Map<string, LeafCertification>();
    const collect = (members: readonly LeafInfo[]) => {
      for (const member of members) {
        const claim = {
          userId: member.userId,
          deviceId: member.deviceId,
          leafKey: member.signatureKey,
          certification: member.certification
        };
        claims.set(
          JSON.stringify([
            claim.userId,
            claim.deviceId,
            b64(claim.leafKey),
            b64(claim.certification)
          ]),
          claim
        );
        if (claims.size > 16384)
          throw new Error('This history exceeds the MLS certification budget.');
      }
    };
    collect((await ctx.sessions.inspectGroupInfo(ref, anchor)).members);
    for (const record of [...records, body.epochRecord])
      collect((await ctx.sessions.decodeEpochRecord(record)).members);
    const historicalUsers = [
      ...new Set([...claims.values()].map((claim) => claim.userId))
    ];
    // Reuse this operation's verified lists when they cover the replay.
    // Removed historical members still require their own verified lookup.
    const lists = historicalUsers.every((userId) =>
      heads.some((list) => list.userId === userId)
    )
      ? heads
      : await projectDeviceLists(ctx, projectId, historicalUsers);
    const manifestOwner = lists.find(
      (list) => list.userId === trustedManifest.ownerUserId
    );
    if (trustedManifest.roots.length > 1) {
      if (!manifestOwner)
        throw new Error('The reset history has no verified owner identity.');
      for (
        let generation = 1;
        generation < trustedManifest.roots.length;
        generation++
      )
        await verifyMlsAuthorityReset(
          trustedManifest,
          generation,
          manifestOwner,
          listGeneration(ctx, manifestOwner)
        );
    }
    const group = await fetchGroup(ctx, projectId);
    const cutoffs = await directoryCutoffs(ctx, projectId, lists, {
      ...group,
      keyEpochBase: root.keyEpochBase
    });
    const resetOwner = lists.find(
      (list) => list.userId === manifest.ownerUserId
    );
    const resetApproval =
      following && resetOwner
        ? await verifyMlsAuthorityReset(
            trustedManifest,
            root.generation + 1,
            resetOwner,
            listGeneration(ctx, resetOwner)
          )
        : null;
    for (const list of lists) {
      const devices = cutoffs.get(list.userId) ?? new Map<string, number>();
      for (const revoked of revokedDevices(list)) {
        if (!devices.has(revoked.id))
          devices.set(
            revoked.id,
            resetApproval && list.userId === manifest.ownerUserId
              ? following!.keyEpochBase - root.keyEpochBase
              : UNSIGNED_SHARED_CUTOFF
          );
      }
      cutoffs.set(list.userId, devices);
    }
    const authenticatedEndpoint = endpoints.reduce<
      { keyEpoch: number; groupInfo: string } | undefined
    >(
      (latest, point) =>
        !latest || point.keyEpoch > latest.keyEpoch ? point : latest,
      undefined
    );
    // Unknown-time credentials count only within the exact independently
    // authenticated prefix, which Rust must reach before returning authority.
    // Live joins and document-author revocation cutoffs remain unchanged.
    const authority = await ctx.sessions
      .verifyEpochAuthority({
        projectId,
        anchor,
        records,
        targetRecord: body.epochRecord,
        ownerUserId: manifest.ownerUserId,
        authenticatedGroupInfo: authenticatedEndpoint
          ? bytes(authenticatedEndpoint.groupInfo)
          : undefined,
        directory: {
          lists,
          certifications: [...claims.values()],
          revocationCutoffs: cutoffs
        }
      })
      .catch((error: unknown) => {
        if (
          first !== root.keyEpochBase &&
          isPolicyRefusal(error, 'checkpoint-invalid')
        )
          return epochAuthority(ctx, projectId, keyEpoch, {
            body,
            key,
            genesis: true
          });
        throw error;
      });
    if ('anchor' in authority) return authority;
    if (authority.epoch !== epoch)
      throw new Error('The verified MLS tree belongs to another epoch.');
    for (const point of endpoints) {
      const pointKey = keys.get(point.keyEpoch);
      if (!pointKey)
        throw new Error(
          'The authenticated membership state has no historical key.'
        );
      const pointBody =
        recordBodies.get(point.keyEpoch) ??
        (await openArchive(
          ctx,
          projectId,
          point.keyEpoch,
          pointKey,
          await fetchArchive(ctx, projectId, point.keyEpoch)
        ));
      const verifiedPoint =
        point.keyEpoch === keyEpoch
          ? authority
          : await ctx.sessions.verifyEpochAuthority({
              projectId,
              anchor,
              records: records.slice(
                0,
                Math.max(point.keyEpoch, authenticatedEndpoint!.keyEpoch) -
                  first
              ),
              targetRecord: pointBody.epochRecord,
              ownerUserId: manifest.ownerUserId,
              authenticatedGroupInfo: bytes(authenticatedEndpoint!.groupInfo),
              directory: {
                lists,
                certifications: [...claims.values()],
                revocationCutoffs: cutoffs
              }
            });
      const expected = parseGroupInfoContext(bytes(point.groupInfo));
      if (
        expected.epoch !== point.keyEpoch - root.keyEpochBase ||
        !sameBytes(
          verifiedPoint.groupContext,
          groupInfoContextBytes(bytes(point.groupInfo))
        )
      )
        throw new Error(
          'The MLS transcript does not reach the independently authenticated membership state.'
        );
    }
    const verified = {
      ...authority,
      keyEpochBase: root.keyEpochBase,
      anchor,
      records: records.slice(0, keyEpoch - first)
    };
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(cacheId, structuredClone(verified));
    return verified;
  } catch (error) {
    if (error instanceof ProjectGroupError) throw error;
    // Not an integrity failure: the historical unlock cannot reach this
    // key, and its message says to re-enroll the passkey.
    if (historicalKeyUnreachable(ctx, error)) throw error;
    if (
      error instanceof E2eeApiError ||
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === 'AbortError')
    )
      throw error;
    if (
      error instanceof ProjectAuthorityError &&
      (error.code === 'identity-discontinued' ||
        error.code === 'authority-withdrawn')
    )
      throw new ProjectGroupError('archive-invalid', error.message, error.code);
    throw new ProjectGroupError(
      'archive-invalid',
      `Historical MLS authority could not be verified: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export type Recovery = 'none' | 'confirmed' | 'discarded' | 'resent';

/**
 * Resolve a Commit (or rejoin) that a crash, a reload or a lost response
 * left pending: confirm it when the server's winner for its epoch is this
 * very Commit; otherwise discard it (the next catch-up processes the
 * winner). A member's Commit nobody ruled on is sent again, unless a
 * removal has made a rotation due since it was built: then it is dropped,
 * so the next Commit carries the rotation, and so it is when the Worker
 * refuses it for a device list the account has moved past. A rejoin nobody
 * ruled on is discarded, since its epoch record lived only in memory, and
 * the next join builds a fresh one.
 */
export async function recoverProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string
): Promise<Recovery> {
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  const pending = await ctx.sessions.pendingCommit(ref);
  if (!pending) return 'none';
  const status = await ctx.sessions.status(ref);
  const external = status.pendingRejoin;
  if (status.epoch === null) throw new Error('A pending Commit has no epoch.');
  // A provisional rejoin already reports its new epoch.
  const epoch = external ? status.epoch - 1 : status.epoch;
  const winner = (await ctx.api.commits(projectId, epoch)).commits.find(
    (commit) => commit.epoch === epoch
  );
  if (winner && sameBytes(bytes(winner.message), pending.commit)) {
    const directory = await directoryFor(ctx, projectId);
    if (external) await ctx.sessions.confirmRejoin(ref, directory);
    else await confirmRecovered(ctx, ref, projectId, status, directory);
    const group = await fetchGroup(ctx, projectId);
    rememberProjectKey(
      ctx.account.userId,
      projectId,
      group.keyEpochBase + epoch + 1,
      await ctx.sessions.projectKey(ref)
    );
    return 'confirmed';
  }
  if (winner || external) {
    if (external) await ctx.sessions.discardRejoin(ref);
    else await ctx.sessions.discardCommit(ref);
    return 'discarded';
  }
  const group = await fetchGroup(ctx, projectId);
  if (group.epoch !== epoch) {
    throw new ProjectGroupError(
      'server-mismatch',
      `The server's group is at epoch ${group.epoch} with no Commit for epoch ${epoch}.`
    );
  }
  // An Add (it carries a Welcome) is never sent again without the
  // invitation and KeyPackages it states (slice 5-3b): the owner's next
  // completion builds it afresh from the claim. Nor is a role change
  // without the change it states (slice 5-4), nor any Commit while
  // proposals are pending, which it would have to settle (slice 5-5).
  const directory = await directoryFor(ctx, projectId, group);
  if (
    pending.welcome ||
    (group.pendingProposals ?? 0) > 0 ||
    (await rotationRequest(ctx, projectId, status, group)) ||
    (await changesRoles(ctx, ref, status, directory))
  ) {
    await ctx.sessions.discardCommit(ref);
    return 'discarded';
  }
  let submitted: Submitted;
  try {
    submitted = await submitPending(
      ctx,
      device,
      projectId,
      group.keyEpochBase,
      directory,
      { commit: pending.commit }
    );
  } catch (error) {
    // Built from a device list the account has since moved past (#908
    // review): `submitPending` dropped it, so catching up goes on and the
    // next Commit is built afresh.
    if (isApiError(error, 'E2EE_DEVICE_LIST_CHANGED')) return 'discarded';
    // One this account's role does not allow, or that must wait for a
    // departure (ADR-024, Amendment 2026-12-04): `submitPending` dropped it
    // (or threw, had that failed), so catching up goes on.
    if (
      error instanceof ProjectGroupError &&
      (error.code === 'role-forbidden' || error.code === 'departure-pending')
    ) {
      return 'discarded';
    }
    throw error;
  }
  if (submitted.accepted) {
    await confirmRecovered(ctx, ref, projectId, status, directory);
    return 'resent';
  }
  await ctx.sessions.discardCommit(ref);
  return 'discarded';
}

/**
 * Confirms a recovered pending Commit of this device, inside a removal
 * check, and reports the members it removed like any confirmed Commit.
 */
async function confirmRecovered(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  projectId: string,
  status: SessionStatus,
  directory: DirectoryInput
): Promise<void> {
  await withRemovalCheck(
    ctx,
    ref,
    projectId,
    status,
    status.epoch,
    async () => {
      const change = await ctx.sessions.confirmCommit(ref, directory);
      const group = await fetchGroup(ctx, projectId);
      return {
        result: undefined,
        recorded: await reportRemovals(
          ctx,
          ref,
          projectId,
          group.keyEpochBase,
          change
        )
      };
    }
  );
}

// --- Solo group reset (decision D9) ----------------------------------------

/**
 * The plain words the owner confirms before a reset (ADR-024: the user must
 * confirm, in plain words, that the project has no collaborators).
 */
export const GROUP_RESET_CONFIRMATION =
  'Nobody else has access to this project. Reset its encryption group.';

export interface GroupResetAuthority {
  /** The identity generation of the account's device list. */
  readonly generation: number;
  /** Signs the reset with the identity key (`signGroupReset`). */
  sign(reset: GroupReset): Promise<SignedStatement>;
}

/** The roles the newest group state this device can find lists. */
async function newestRoles(
  ctx: ProjectGroupContext,
  ref: MlsProjectRef,
  group: E2eeProjectGroupRecord,
  identityApproved = false
): Promise<{ roles: ProjectRoles | null; others: boolean }> {
  const ownUser = ctx.account.userId;
  const book = await loadProjectAuthority(ctx, ref.projectId);
  const keyEpoch = group.keyEpochBase + group.epoch;
  if (
    !book ||
    book.value.latestKeyEpoch !== keyEpoch ||
    !sameBytes(
      groupInfoContextBytes(bytes(book.value.latestGroupInfo)),
      groupInfoContextBytes(bytes(group.groupInfo))
    )
  ) {
    throw new ProjectGroupError(
      'reset-refused',
      'The group does not match this account’s latest authenticated membership state.'
    );
  }
  // Cold D9 recovery explicitly approves this exact state with the identity
  // key before adopting it. Ordinary reads never take this recovery path.
  const verified = identityApproved
    ? {
        roles: parseGroupInfoContext(bytes(book.value.latestGroupInfo)).roles,
        members: (
          await ctx.sessions.inspectGroupInfo(
            ref,
            bytes(book.value.latestGroupInfo)
          )
        ).members
      }
    : await epochAuthority(ctx, ref.projectId, keyEpoch);
  let roles = verified.roles;
  let others = verified.members.some((member) => member.userId !== ownUser);
  // This device's own verified state, when it still holds the group.
  if (await ctx.sessions.leaf(ref)) {
    const status = await ctx.sessions.status(ref).catch(() => null);
    if (
      status?.epoch !== null &&
      status?.epoch !== undefined &&
      status.epoch > group.epoch
    ) {
      throw new ProjectGroupError(
        'reset-refused',
        'The account returned an older membership state than this device accepted.'
      );
    }
    if (status?.roles) roles = status.roles;
    if (status?.members.some((member) => member.userId !== ownUser)) {
      others = true;
    }
  }
  return { roles, others };
}

/** Every project key up to `keyEpoch`, from the account wraps and archives. */
async function carriedKeys(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<Map<number, Uint8Array>> {
  const keys = new Map<number, Uint8Array>();
  const newest = await projectKeyForEpoch(ctx, projectId, keyEpoch);
  keys.set(keyEpoch, newest);
  try {
    const body = await openArchive(
      ctx,
      projectId,
      keyEpoch,
      newest,
      await fetchArchive(ctx, projectId, keyEpoch)
    );
    for (const k of body.previousKeys) keys.set(k.keyEpoch, k.key);
  } catch {
    // Fall back to each epoch's own wrap below.
  }
  for (let epoch = 0; epoch < keyEpoch; epoch++) {
    if (keys.has(epoch)) continue;
    keys.set(epoch, await projectKeyForEpoch(ctx, projectId, epoch));
  }
  return keys;
}

/**
 * Replace a solo project's MLS group (ADR-024, "The user is the only
 * member"; decision D9). Only the owner, only while the roles extension
 * and the group list nobody else, and only after the owner confirmed the
 * plain-words statement. The identity key signs the reset; the server
 * moves the group to the next generation with a key-epoch base right after
 * the old group's newest key epoch (decision D10), and this device creates
 * the new epoch 0. Every earlier project key, opened from the account-key
 * wraps, is carried into the new epoch's key archive, so old versions stay
 * readable; the version chain continues under the new group's epochs.
 *
 * A reset is a recovery tool: a compromised server could show an epoch
 * from before collaborators joined, and the reset would fork the project
 * away from them. It claims nothing stronger.
 */
export async function resetProjectGroup(
  ctx: ProjectGroupContext,
  projectId: string,
  authority: GroupResetAuthority,
  confirmation: string
): Promise<ProjectGroupState> {
  const refuse = (message: string): never => {
    throw new ProjectGroupError('reset-refused', message);
  };
  if (confirmation !== GROUP_RESET_CONFIRMATION) {
    refuse('Confirm that nobody else has access to this project first.');
  }
  const resetGroup = ctx.api.resetGroup;
  if (!resetGroup) refuse('This build cannot reset encryption groups.');
  const device = requireDevice(ctx);
  const ref = refOf(ctx, device, projectId);
  const group = await fetchGroup(ctx, projectId);
  const { leaves } = await ctx.api.leaves(projectId);
  if (leaves.some((leaf) => leaf.userId !== ctx.account.userId)) {
    refuse('Another account holds a key in this project.');
  }
  const priorKeyEpoch = group.keyEpochBase + group.epoch;
  const head = ctx.account.list.entries.at(-1)!;
  const approve = async (value: {
    manifest: MlsAuthorityManifest;
    latestKeyEpoch: number;
    latestGroupInfo: string;
  }) => {
    if (
      value.manifest.ownerUserId !== ctx.account.userId ||
      value.latestKeyEpoch !== priorKeyEpoch ||
      value.manifest.roots.at(-1)!.generation !== group.generation
    )
      throw new ProjectGroupError(
        'reset-refused',
        'The recovery record does not name this owner and group.'
      );
    return authority.sign({
      userId: ctx.account.userId,
      generation: authority.generation,
      entrySequence: head.entry.sequence,
      entryHash: head.hash,
      projectId,
      priorGroupGeneration: group.generation,
      priorKeyEpoch,
      issuedAt: Date.now(),
      authorityHash: await mlsAuthorityResetHash(
        value.manifest,
        value.latestKeyEpoch,
        value.latestGroupInfo
      )
    });
  };
  let signed: SignedStatement | undefined;
  let identityApproved = false;
  try {
    await loadProjectAuthority(ctx, projectId);
  } catch (error) {
    if (
      !(error instanceof ProjectAuthorityError) ||
      error.code !== 'signer-untrusted' ||
      !ctx.api.authority
    )
      throw error;
    const candidate = (await ctx.api.authority(projectId)).authority;
    if (!candidate) throw error;
    const value = decodeMlsAuthorityTrust(bytes(candidate.record));
    signed = await approve({
      ...value,
      manifest: decodeMlsAuthorityManifest(bytes(value.manifest.statement))
    });
    await loadProjectAuthority(ctx, projectId, { identityReset: signed });
    identityApproved = true;
  }
  const { roles, others } = await newestRoles(
    ctx,
    ref,
    group,
    identityApproved
  );
  if (
    others ||
    !roles ||
    roles.users.length !== 1 ||
    roles.users[0]!.userId !== ctx.account.userId ||
    roles.users[0]!.role !== 'owner'
  ) {
    refuse('Only a project whose only member is you can be reset.');
  }
  const keys = await carriedKeys(ctx, projectId, priorKeyEpoch);
  if (!signed) {
    const current = (await loadProjectAuthority(ctx, projectId))!;
    signed = await approve({ ...current.value, manifest: current.manifest });
  }
  const change = await ctx.sessions.createGroup(
    ref,
    device,
    {
      lists: [ctx.account.list],
      certifications: [],
      revocationCutoffs: newGroupCutoffs(ctx)
    },
    { replace: true }
  );
  if (!change.epochRecord) {
    throw new Error('A new MLS group produced no epoch record.');
  }
  const material = await ctx.sessions.epochMaterial(ref);
  const leaf = (await ctx.sessions.leaf(ref))!;
  const keyEpoch = priorKeyEpoch + 1;
  const manifest = await authorityManifestForState(
    ctx,
    projectId,
    keyEpoch,
    material.groupInfo,
    undefined,
    group.generation + 1,
    signed
  );
  const archive = await sealArchive(
    device,
    projectId,
    keyEpoch,
    material.projectKey,
    {
      previousKeys: previousKeysOf(keys, keyEpoch),
      // Whoever lost access may know the old one (decision D8).
      dedupeSecret: generateAssetDedupeSecret(),
      epochRecord: change.epochRecord,
      epochAuthenticator: material.epochAuthenticator,
      authorityManifest: manifest
    }
  );
  const { group: next } = await resetGroup!(projectId, {
    statement: b64(signed.statement),
    signature: b64(signed.signature),
    groupId: `grp_${toHexId()}`,
    deviceId: device.deviceId,
    groupInfo: b64(material.groupInfo),
    leaf: {
      leafKey: b64(leaf.signatureKey),
      certification: b64(leaf.certification)
    },
    wraps: await wrapEpochKeys(
      ctx,
      projectId,
      keyEpoch,
      material.projectKey,
      material.rejoinPsk
    ),
    archive
  });
  rememberProjectKey(
    ctx.account.userId,
    projectId,
    keyEpoch,
    material.projectKey
  );
  await publishSessionAuthority(ctx, projectId, next.keyEpochBase, manifest);
  return stateOf(next);
}

/**
 * The key-epoch base of the group generation that wrote `keyEpoch`, and
 * whether that is the current group: versions written before a reset name
 * epochs of an earlier group. Earlier bases come from the recorded resets,
 * each checked against its signed statement (verified by the identity key
 * when it is of the current identity generation).
 */
export async function groupBaseForKeyEpoch(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number
): Promise<{ keyEpochBase: number; current: boolean }> {
  const group = await fetchGroup(ctx, projectId);
  if (keyEpoch >= group.keyEpochBase) {
    return { keyEpochBase: group.keyEpochBase, current: true };
  }
  const bases = [0];
  const { resets } = ctx.api.resets
    ? await ctx.api.resets(projectId)
    : { resets: [] };
  for (const reset of resets) {
    const signed = {
      statement: bytes(reset.statement),
      signature: bytes(reset.signature)
    };
    const value =
      reset.identityGeneration === currentGeneration(ctx)
        ? await verifyGroupReset(signed, ctx.account.list, {
            generation: reset.identityGeneration
          }).catch(() => null)
        : null;
    if (
      value &&
      value.projectId === projectId &&
      value.priorKeyEpoch + 1 === reset.keyEpochBase &&
      value.priorGroupGeneration + 1 === reset.generation
    ) {
      bases.push(reset.keyEpochBase);
    }
  }
  const keyEpochBase = Math.max(...bases.filter((base) => base <= keyEpoch));
  return { keyEpochBase, current: false };
}

// --- Post-quantum switch readback (ADR-024 open issue 3) --------------------

/**
 * The wrap context of this account's `project-key` wrap of `keyEpoch`. The
 * post-quantum switch's readback (`pqSwitchPrepare.ts`) opens every stored
 * wrap with it, through the account-key chain a historical credential
 * would use.
 */
export const projectKeyWrapContext = projectKeyContext;

/**
 * The project keys `keyEpoch`'s key archive carries, verified and opened
 * with that epoch's `projectKey` (ADR-024, Per-credential migration: the
 * switch's readback checks reachability through archives, as
 * `projectKeyForEpoch` reads them). Throws `ProjectGroupError` when the
 * archive is missing or does not verify. The caller zeroes the keys.
 */
export async function archivedProjectKeys(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  projectKey: Uint8Array
): Promise<Map<number, Uint8Array>> {
  const body = await openArchive(
    ctx,
    projectId,
    keyEpoch,
    projectKey,
    await fetchArchive(ctx, projectId, keyEpoch)
  );
  return new Map(
    body.previousKeys.map((k) => [k.keyEpoch, new Uint8Array(k.key)])
  );
}

/**
 * Whether `material` is exactly `keyEpoch`'s: its project key opens that
 * epoch's verified key archive and its epoch authenticator is the one the
 * archive records. A session that moved on between reading its status and
 * its material (another tab processed a Commit) fails this, so its newer
 * keys are never posted under `keyEpoch`. Transport failures are thrown.
 */
export async function epochMaterialMatches(
  ctx: ProjectGroupContext,
  projectId: string,
  keyEpoch: number,
  material: {
    readonly projectKey: Uint8Array;
    readonly epochAuthenticator: Uint8Array;
  }
): Promise<boolean> {
  try {
    const body = await openArchive(
      ctx,
      projectId,
      keyEpoch,
      material.projectKey,
      await fetchArchive(ctx, projectId, keyEpoch)
    );
    for (const k of body.previousKeys) k.key.fill(0);
    return sameBytes(body.epochAuthenticator, material.epochAuthenticator);
  } catch (error) {
    if (error instanceof ProjectGroupError) return false;
    throw error;
  }
}
