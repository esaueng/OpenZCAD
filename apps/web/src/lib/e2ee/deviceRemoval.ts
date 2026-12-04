/**
 * Device removal across encrypted projects (ADR-024 Phase 4, slice 4-10,
 * and Phase 5, slice 5-7, for shared ones; roadmap L11), the browser's part:
 *
 * - **Statements.** `revocationStatements` fetches this account's
 *   identity-signed revocation cutoff statements and verifies each against
 *   the account's pinned device list before `projectGroups.ts` uses it, for
 *   the MLS directory (rejoin PSK freshness, the last-leaf exception) and
 *   for version authorship (a revoked device's versions only up to its
 *   cutoff head and below its cutoff key epoch).
 * - **The removal's participant step.** `removalParticipant` plugs into
 *   `removeDevice`, `revokeReadOnlyDevices` and `removePasskey`. Before the
 *   identity key signs anything it catches every project up and refuses a
 *   removal it could not finish (encrypted projects but no cutoff storage,
 *   migration 0036). Right before the revoking entry is appended it signs,
 *   with the identity key the removal already opened, a cutoff for every
 *   encrypted project the account belongs to, owned or (slice 5-7) shared
 *   with it as an editor or a viewer (the next key epoch, and the newest
 *   head), which the append carries: the Worker stores the revocation and
 *   its statement in one batch, so a removal cut off after the append
 *   never leaves a revoked device without one. Once the new device list is
 *   accepted it signs and stores the statement again from a fresh listing,
 *   and rotates each project: a Remove of the revoked device's leaves (the
 *   policy lets any member remove its own identity's leaves) or an empty
 *   Commit, the new epoch's project key and rejoin PSK under the new
 *   account key, and a key archive with a new dedupe secret (D8). A shared
 *   project's other members post their own wraps of the new epoch when
 *   they process the Commit, and read the account's statement
 *   (`GET /api/e2ee/projects/:id/revocation-cutoffs`) to refuse the removed
 *   device's later Commits and versions while still reading its earlier
 *   ones. A rotation that landed later than predicted is re-signed.
 *   Projects it cannot rotate (this device holds no leaf and is not the
 *   named replacement) are left to the other devices, whose writers rotate
 *   before their next write.
 */
import {
  fromBase64Url,
  fromHex,
  signRevocationCutoffs,
  toBase64Url,
  toHex,
  type ProjectRevocationCutoff,
  type RevocationCutoffs,
  type SignedStatement,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type {
  E2eeRemovalProjectRecord,
  E2eeRevocationCutoffRequest,
  E2eeRevocationCutoffResponse,
  E2eeRevocationCutoffsResponse,
  E2eeSignedStatementRecord,
  ListProjectsResponse
} from '@openzcad/shared';
import { desktopFetch } from '../desktopBridge';
import { attachSendCheck, sendingWith } from '../sendChecks';
import type { AccountView } from './accountKeys';
import type { EncryptedDocumentsApi } from './encryptedDocumentsApi';
import { E2eeApiError } from './e2eeApi';
import {
  catchUpProjectGroup,
  joinProjectGroup,
  ProjectGroupApiError,
  type ProjectGroupContext,
  type RevocationStatements
} from './projectGroups';
import type { VersionPinStore } from './versionPins';
import { realmStorageName } from '../deploymentRealm';
import { refuseClassicalAfterFloor } from './pqFloorMarker';
import { verifyCutoffsForList } from './revocationCutoffsForFloor';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// --- API -------------------------------------------------------------------

export interface RevocationCutoffsApi {
  list(): Promise<E2eeRevocationCutoffsResponse>;
  store(
    request: E2eeRevocationCutoffRequest
  ): Promise<E2eeRevocationCutoffResponse>;
  /** Whether the account has any encrypted (format 2) project, owned or shared. */
  ownsEncryptedProjects(): Promise<boolean>;
}

// --- Statements not stored yet ----------------------------------------------

/**
 * Signed cutoff statements this browser could not store yet, per account.
 * Only the identity key the removal opened can sign one, and the device
 * list already revokes the device, so a statement whose store failed is
 * kept here and sent again rather than lost: without it the removed
 * device's earlier versions stay refused (revoked without a cutoff).
 */
export interface PendingCutoffStore {
  read(userId: string): E2eeRevocationCutoffRequest[];
  /** Keeps `request`, replacing an older one for the same entry. */
  save(userId: string, request: E2eeRevocationCutoffRequest): void;
  forget(userId: string, request: E2eeRevocationCutoffRequest): void;
}

const PENDING_PREFIX = realmStorageName('openzcad:e2ee-pending-cutoffs:v1');
const PENDING_KEY = (userId: string) => `${PENDING_PREFIX}:${userId}`;

const sameEntry = (
  a: E2eeRevocationCutoffRequest,
  b: E2eeRevocationCutoffRequest
) => a.generation === b.generation && a.entrySequence === b.entrySequence;

/** In localStorage: the statements name projects and hashes, no secrets. */
export function localPendingCutoffs(
  storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem'
  > | null = typeof window === 'undefined' ? null : window.localStorage
): PendingCutoffStore {
  const read = (userId: string): E2eeRevocationCutoffRequest[] => {
    try {
      const parsed: unknown = JSON.parse(
        storage?.getItem(PENDING_KEY(userId)) ?? '[]'
      );
      return Array.isArray(parsed)
        ? (parsed as E2eeRevocationCutoffRequest[])
        : [];
    } catch {
      return [];
    }
  };
  const write = (userId: string, requests: E2eeRevocationCutoffRequest[]) => {
    try {
      if (requests.length === 0) storage?.removeItem(PENDING_KEY(userId));
      else storage?.setItem(PENDING_KEY(userId), JSON.stringify(requests));
    } catch {
      // Blocked storage keeps nothing; the removal reports the failure.
    }
  };
  return {
    read,
    save(userId, request) {
      write(userId, [
        ...read(userId).filter((r) => !sameEntry(r, request)),
        request
      ]);
    },
    forget(userId, request) {
      write(
        userId,
        read(userId).filter(
          (r) => !(sameEntry(r, request) && r.statement === request.statement)
        )
      );
    }
  };
}

export function memoryPendingCutoffs(): PendingCutoffStore {
  const kept = new Map<string, E2eeRevocationCutoffRequest[]>();
  return {
    read: (userId) => [...(kept.get(userId) ?? [])],
    save(userId, request) {
      kept.set(userId, [
        ...(kept.get(userId) ?? []).filter((r) => !sameEntry(r, request)),
        request
      ]);
    },
    forget(userId, request) {
      kept.set(
        userId,
        (kept.get(userId) ?? []).filter(
          (r) => !(sameEntry(r, request) && r.statement === request.statement)
        )
      );
    }
  };
}

/**
 * Sends every statement this browser kept for the account. A stored one,
 * or one the account already holds a newer statement for, is forgotten;
 * anything else stays for the next try. Resolves to how many remain.
 */
export async function storePendingCutoffs(
  api: RevocationCutoffsApi,
  pending: PendingCutoffStore,
  userId: string
): Promise<number> {
  for (const request of pending.read(userId)) {
    try {
      await api.store(request);
      pending.forget(userId, request);
    } catch (error) {
      if (
        error instanceof ProjectGroupApiError &&
        error.code === 'E2EE_CUTOFF_REGRESSION'
      ) {
        pending.forget(userId, request);
      }
    }
  }
  return pending.read(userId).length;
}

export function createRevocationCutoffsApi(
  fetcher: Fetch = desktopFetch
): RevocationCutoffsApi {
  const call = async <T>(
    path: string,
    method = 'GET',
    body?: unknown
  ): Promise<T> => {
    // Built before the first await: a send check in effect goes with it.
    const init = attachSendCheck<RequestInit>({
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const response = await fetcher(path, init);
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
        details
      );
    }
    return payload as T;
  };
  return {
    list: () => call('/api/e2ee/revocation-cutoffs'),
    store: (request) => call('/api/e2ee/revocation-cutoffs', 'PUT', request),
    async ownsEncryptedProjects() {
      const { projects } = await call<ListProjectsResponse>('/api/projects');
      return projects.some((project) => project.storageFormat === 2);
    }
  };
}

// --- Verified statements ---------------------------------------------------

const unavailable = (error: unknown) =>
  error instanceof E2eeApiError &&
  (error.status === 501 || error.status === 503 || error.status === 404);

/** Encrypted projects are off for this account (or this server has none). */
const projectsOff = (error: unknown) =>
  error instanceof E2eeApiError &&
  (error.status === 501 || error.status === 404);

/**
 * Signs a removal's cutoffs: hybrid, by the identity pair, when the step
 * carries the ML-DSA seed (an account past its PQ floor, ADR-024 Hybrid
 * signatures); otherwise version 1, which the floor refuses.
 */
async function signCutoffs(
  step: {
    readonly identityPrivateKey: CryptoKey;
    readonly identityMlDsaSeed?: Uint8Array;
  },
  userId: string,
  value: RevocationCutoffs,
  /** The removal's lock guard, run right before the signature starts. */
  guard: () => void
): Promise<SignedStatement> {
  if (step.identityMlDsaSeed) {
    const { signHybridRevocationCutoffs } =
      await import('@openzcad/crypto/post-quantum');
    // After the import's await: a lock meanwhile signs nothing.
    guard();
    return signHybridRevocationCutoffs(
      {
        ecdsaPrivateKey: step.identityPrivateKey,
        mlDsaSeed: step.identityMlDsaSeed,
        // And between the signature's halves.
        assertActive: guard
      },
      value
    );
  }
  refuseClassicalAfterFloor(userId, 'revocation cutoffs');
  guard();
  return signRevocationCutoffs(step.identityPrivateKey, value);
}

/**
 * This account's cutoff statements of the current identity generation,
 * each verified against `list`. One that does not verify is left out, so
 * its devices have no cutoff and are refused, never trusted. Without the
 * routes (flag off, migration 0036 missing) there are none. Cached per
 * device-list head; `forget()` drops the cache after a write.
 */
export function revocationStatements(
  api: RevocationCutoffsApi,
  account: {
    readonly list: VerifiedDeviceList;
    readonly generation?: number;
  }
): RevocationStatements & { forget(): void } {
  let cached: Promise<readonly RevocationCutoffs[]> | null = null;
  const load = async (): Promise<readonly RevocationCutoffs[]> => {
    const generation = account.generation ?? 1;
    let records: E2eeRevocationCutoffsResponse['statements'];
    try {
      records = (await api.list()).statements;
    } catch (error) {
      if (unavailable(error)) return [];
      throw error;
    }
    const verified: RevocationCutoffs[] = [];
    for (const record of records) {
      if (record.generation !== generation) continue;
      const value = await verifyCutoffsForList(
        {
          statement: fromBase64Url(record.statement),
          signature: fromBase64Url(record.signature)
        },
        account.list,
        { generation }
      ).catch(() => null);
      if (value) verified.push(value);
    }
    return verified;
  };
  return {
    verified() {
      cached ??= load().catch((error: unknown) => {
        cached = null;
        throw error;
      });
      return cached;
    },
    forget() {
      cached = null;
    }
  };
}

// --- The participant step ----------------------------------------------------

export type RemovalKind = 'device' | 'passkey' | 'read-only';

/**
 * What a removal knows once its device-list entry is signed: before the
 * append (`cutoffsFor`) and after it (`written`).
 */
export interface WrittenRemovalStep {
  readonly kind: RemovalKind;
  readonly identityPrivateKey: CryptoKey;
  /** After the floor: the identity's ML-DSA seed (`signCutoffs`). */
  readonly identityMlDsaSeed?: Uint8Array;
  readonly userId: string;
  readonly generation: number;
  readonly written: { readonly sequence: number; readonly hash: Uint8Array };
  /** The device list the removal's write returned, once it is accepted. */
  readonly list?: VerifiedDeviceList;
  /** The removal's lock guard, immediately before the cutoff signature. */
  readonly assertActive?: () => void;
}

export interface RemovalStep {
  readonly kind: RemovalKind;
  /** The identity key the removal opened, for signing the cutoffs. */
  readonly identityPrivateKey: CryptoKey;
  /** After the floor: the identity's ML-DSA seed (`signCutoffs`). */
  readonly identityMlDsaSeed?: Uint8Array;
  /** The account after the removal: the new device list and account key. */
  readonly account: AccountView;
  /**
   * The device-list entry this removal appended. Its cutoffs name it, not
   * the reloaded head, which another device may have moved on since.
   */
  readonly written: { readonly sequence: number; readonly hash: Uint8Array };
  /**
   * The removal's lock guard: throws once the account locks or its session
   * ends. Checked immediately before each identity-key signature, key use
   * and upload of the follow-up; what was signed and kept by then
   * (`PendingCutoffStore`) is sent at the next page open or removal.
   */
  readonly assertActive?: () => void;
}

export interface RemovalOutcome {
  /** Projects this device rotated past the removal (or found rotated). */
  readonly rotated: readonly string[];
  /** Projects left to the other devices, with why. */
  readonly left: readonly { projectId: string; reason: string }[];
  /** True once the identity-signed cutoffs are stored (device removals). */
  readonly cutoffsStored: boolean;
}

export interface RemovalParticipant {
  /**
   * Before anything is signed: refuse a removal that could not be finished
   * and bring every project this device holds up to date.
   */
  prepare(account: AccountView): Promise<void>;
  /**
   * Right before the device list is written: signs the cutoffs of the entry
   * about to be appended (`step.written` names it before it lands), for the
   * append to carry, so the Worker stores the revocation and its statement
   * together and a removal cut off right after the append still leaves the
   * statement. Undefined when there is nothing to sign (not a device
   * removal, or no encrypted projects); never throws.
   */
  cutoffsFor?(
    step: WrittenRemovalStep
  ): Promise<E2eeSignedStatementRecord | undefined>;
  /**
   * Right after the device list is written, before the account is read
   * again: signs the cutoffs from what `prepare` listed and keeps them
   * (`PendingCutoffStore`), with no request, so a removal whose reload
   * fails still leaves a statement to store. Never throws.
   */
  written?(step: WrittenRemovalStep): Promise<void>;
  /** After the new device list is accepted; never throws. */
  complete(step: RemovalStep): Promise<RemovalOutcome>;
}

export class DeviceRemovalError extends Error {
  override readonly name = 'DeviceRemovalError';
  constructor(
    readonly code: 'storage-unavailable',
    message: string
  ) {
    super(message);
  }
}

export interface RemovalParticipantOptions {
  readonly api?: RevocationCutoffsApi;
  /**
   * The project-groups context for an account view; with `check`, every
   * request it sends runs it first (`checkedFetch`).
   */
  groups(account: AccountView, check?: () => void): ProjectGroupContext;
  /** This browser's accepted heads, if it keeps any. */
  readonly pins?: VersionPinStore;
  /**
   * Fetches the project's current head and verifies it, and the history
   * joining it to this browser's pin, then advances the pin (the encrypted
   * project store's load). A cutoff names only a head this verified
   * (`cutoffHead`); without it, only heads already pinned are signed.
   */
  verifyHead?(
    account: AccountView,
    projectId: string,
    check?: () => void
  ): Promise<void>;
  /** Statements whose store failed, sent again later; localStorage by default. */
  readonly pending?: PendingCutoffStore;
  readonly now?: () => number;
  /** Told the outcome of every completed removal. */
  readonly onOutcome?: (outcome: RemovalOutcome) => void;
}

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A lock guard's refusal (`keyOperationGuard`). */
const isAbort = (error: unknown) =>
  (error as { name?: unknown } | null)?.name === 'AbortError';

/** The server lists a head for a project that this browser has not verified. */
export class CutoffHeadUnverifiedError extends Error {
  override readonly name = 'CutoffHeadUnverifiedError';
  constructor(readonly projectId: string) {
    super(
      'An encrypted project’s newest version could not be checked on this device, so no cutoff was signed for it. Nothing was changed; try again.'
    );
  }
}

/**
 * The head a cutoff names for a project: the newest one this browser
 * verified and pinned. The identity key signs it as the last version the
 * revoked device may have written, so it is never a head only the server
 * reported (audit csf_69bca57f): a server colluding with the stolen device
 * could list a fork it wrote there. A server head newer than the pin (or
 * any server head without one) is refused with `CutoffHeadUnverifiedError`
 * until the browser verifies it (`RemovalParticipantOptions.verifyHead`),
 * which moves the pin to it. At the same version the pin wins: a server
 * head that differs there is a fork this browser never accepted, which the
 * Worker then refuses as an incomplete cutoff.
 */
export async function cutoffHead(
  pins: VersionPinStore | undefined,
  userId: string,
  project: E2eeRemovalProjectRecord
): Promise<ProjectRevocationCutoff['head']> {
  const pin = await pins?.read(userId, project.projectId).catch(() => null);
  const server = project.head;
  if (
    pin?.headHash &&
    (!server || pin.documentVersion >= server.documentVersion)
  ) {
    return {
      documentVersion: pin.documentVersion,
      versionHash: fromHex(pin.headHash)
    };
  }
  if (!server) return undefined;
  throw new CutoffHeadUnverifiedError(project.projectId);
}

/** Whether `error` is the server refusing a read (403 or 404). */
function readRefused(error: unknown): boolean {
  const status =
    error !== null && typeof error === 'object'
      ? (error as { status?: unknown }).status
      : undefined;
  return status === 403 || status === 404;
}

/**
 * The project cannot be read by this account at all: the verifier's first
 * document read was refused (`loadForVerification`).
 */
export class ProjectReadRefusedError extends Error {
  override readonly name = 'ProjectReadRefusedError';
  constructor(readonly projectId: string) {
    super(`This account cannot read the encrypted project ${projectId}.`);
  }
}

/**
 * Runs a `verifyHead` load (the encrypted project store's) over `api`. A
 * refusal (403 or 404) of its first document read, before any succeeded,
 * becomes `ProjectReadRefusedError`, on which a removal names the server's
 * head. Every other failure, a refusal after the document was read (of a
 * version-history page, say) included, is thrown as it is, so the removal
 * refuses rather than sign a head it did not verify.
 */
export async function loadForVerification(
  projectId: string,
  api: EncryptedDocumentsApi,
  load: (api: EncryptedDocumentsApi) => Promise<unknown>
): Promise<void> {
  let read = false;
  let refused = false;
  const watched: EncryptedDocumentsApi = {
    ...api,
    loadDocument: async (id, since) => {
      try {
        const document = await api.loadDocument(id, since);
        read = true;
        return document;
      } catch (error) {
        if (!read && readRefused(error)) refused = true;
        throw error;
      }
    }
  };
  try {
    await load(watched);
  } catch (error) {
    if (refused && !read && !isAbort(error)) {
      throw new ProjectReadRefusedError(projectId);
    }
    throw error;
  }
}

/** The head the server reported for `project`, unverified. */
function serverHead(
  project: E2eeRemovalProjectRecord
): ProjectRevocationCutoff['head'] {
  const server = project.head;
  return server
    ? {
        documentVersion: server.documentVersion,
        versionHash: fromHex(server.versionHash)
      }
    : undefined;
}

export function removalParticipant(
  options: RemovalParticipantOptions
): RemovalParticipant {
  const api = options.api ?? createRevocationCutoffsApi();
  const pending = options.pending ?? localPendingCutoffs();
  // What `prepare` listed, for `written` to sign without a request.
  let listed: E2eeRemovalProjectRecord[] | null = null;
  // The account `prepare` ran with: the one that still opens the projects'
  // current keys until the removal's rotations land.
  let prepared: AccountView | null = null;
  const now = options.now ?? Date.now;
  /**
   * `cutoffHead`, verifying a server head newer than the pin first (which
   * moves the pin to it). Throws `CutoffHeadUnverifiedError` when it still
   * cannot name a verified head.
   */
  const verifiedHead = async (
    account: AccountView | null,
    userId: string,
    project: E2eeRemovalProjectRecord,
    check?: () => void
  ): Promise<ProjectRevocationCutoff['head']> => {
    try {
      return await cutoffHead(options.pins, userId, project);
    } catch (error) {
      if (!(error instanceof CutoffHeadUnverifiedError)) throw error;
      if (!account || !options.verifyHead) throw error;
    }
    // Every project is verified whatever the listing says of it: its
    // `trashed` and `member` labels come from the same server as its head.
    try {
      await options.verifyHead(account, project.projectId, check);
    } catch (error) {
      if (isAbort(error)) throw error;
      // A project this account cannot read at all (a member's, in its
      // owner's recycle bin, say: its first document read is refused) can
      // never be verified here, and refusing would let it block every
      // removal. It names the server's head, as every project did before
      // the audit fix. Residual: a server can withhold a project (refuse
      // that read) to keep its head unverified, which is no worse than
      // before. Any failure once the document was read (a history page
      // refused, say) refuses the removal.
      if (error instanceof ProjectReadRefusedError) return serverHead(project);
      throw new CutoffHeadUnverifiedError(project.projectId);
    }
    return cutoffHead(options.pins, userId, project);
  };
  /**
   * The statement of `step`'s entry, from the projects listed now; only
   * when that request fails does the listing from before the identity key
   * was opened stand in. Undefined for anything but a device removal, or
   * when there are no encrypted projects (or no cutoff routes) to name.
   */
  const signListed = async (
    step: WrittenRemovalStep
  ): Promise<E2eeRevocationCutoffRequest | undefined> => {
    if (step.kind !== 'device' || listed === null) return undefined;
    const fallback = listed;
    const current = await api
      .list()
      .then((answer) => answer.projects)
      .catch(() => fallback);
    if (current.length === 0) return undefined;
    const cutoffs: ProjectRevocationCutoff[] = [];
    for (const project of current) {
      // Verified (and pinned) before the identity key signs it; one that
      // cannot be leaves the entry without cutoffs, which the Worker
      // refuses, so nothing is changed.
      const head = await verifiedHead(
        prepared,
        step.userId,
        project,
        step.assertActive
      );
      cutoffs.push({
        projectId: project.projectId,
        // The next epoch: the rotation's, which the revoked device never
        // learns.
        cutoffEpoch: project.keyEpochBase + project.epoch + 1,
        ...(head ? { head } : {})
      });
    }
    // After the listing and the pin reads: a lock meanwhile signs nothing.
    step.assertActive?.();
    const signed = await signCutoffs(
      step,
      step.userId,
      {
        userId: step.userId,
        generation: step.generation,
        entrySequence: step.written.sequence,
        entryHash: step.written.hash,
        issuedAt: now(),
        cutoffs
      },
      () => step.assertActive?.()
    );
    return {
      generation: step.generation,
      entrySequence: step.written.sequence,
      statement: toBase64Url(signed.statement),
      signature: toBase64Url(signed.signature)
    };
  };
  return {
    async prepare(account) {
      // A statement an earlier removal could not store goes first.
      await storePendingCutoffs(api, pending, account.userId).catch(
        () => undefined
      );
      listed = null;
      prepared = account;
      let projects: E2eeRemovalProjectRecord[];
      try {
        projects = (await api.list()).projects;
      } catch (error) {
        if (projectsOff(error)) return;
        if (!unavailable(error)) throw error;
        // The routes exist but their storage does not (migration 0036):
        // a removal could not rotate any encrypted project.
        if (await api.ownsEncryptedProjects().catch(() => true)) {
          throw new DeviceRemovalError(
            'storage-unavailable',
            'Removing a device from an account with encrypted projects needs a server update that is not available yet. Nothing was changed.'
          );
        }
        return;
      }
      listed = projects;
      // Up to date before the revocation, while the removed device's
      // Commits still process: afterwards the policy refuses them.
      const groups: ProjectGroupContext = {
        ...options.groups(account),
        revocations: revocationStatements(api, account)
      };
      if (groups.device) {
        for (const project of projects) {
          await catchUpProjectGroup(groups, project.projectId).catch(
            () => undefined
          );
        }
      }
      // Each listed head verified and pinned now, while the removed device
      // is still certified, so the cutoffs signed later name it. One that
      // fails here is tried again when they are signed, and a device
      // removal stops there rather than sign what the server reported.
      for (const project of projects) {
        await verifiedHead(account, account.userId, project).catch(
          (error: unknown) => {
            if (isAbort(error)) throw error;
          }
        );
      }
    },

    async cutoffsFor(step) {
      try {
        // The Worker stores it with the entry, which lands only with it.
        const request = await signListed(step);
        return (
          request && {
            statement: request.statement,
            signature: request.signature
          }
        );
      } catch {
        // Sent without; the Worker refuses the append if it needed one.
        return undefined;
      }
    },

    async written(step) {
      try {
        // Listed again now: the device list already revokes the device, so
        // its Commits are fenced off and these epochs are past anything it
        // committed.
        const request = await signListed(step);
        // Kept, not sent: `complete` signs again from a fresh listing and
        // replaces it; if it never runs, the next removal or page open
        // stores this one.
        if (request) pending.save(step.userId, request);
      } catch {
        // Nothing kept; `complete` signs from its own listing.
      }
    },

    async complete(step) {
      // The removal's lock guard, immediately before each signature, key
      // use and upload below: a lock ends the follow-up there.
      const guard = step.assertActive ?? (() => undefined);
      const rotated: string[] = [];
      const left: { projectId: string; reason: string }[] = [];
      let cutoffsStored = false;
      const outcome = () => {
        const result = { rotated, left, cutoffsStored };
        options.onOutcome?.(result);
        return result;
      };
      const statements = revocationStatements(api, step.account);
      const groups: ProjectGroupContext = {
        ...options.groups(step.account, guard),
        revocations: statements
      };
      let projects: E2eeRemovalProjectRecord[];
      try {
        projects = (await api.list()).projects;
      } catch (error) {
        if (!projectsOff(error)) {
          left.push({ projectId: '*', reason: describe(error) });
        }
        return outcome();
      }
      const list = step.account.list;
      const revoking = list.entries.find(
        (e) =>
          e.entry.sequence === step.written.sequence &&
          toHex(e.hash) === toHex(step.written.hash)
      );
      if (!revoking) {
        // The list no longer holds the entry (the identity was replaced
        // meanwhile): nothing here can name it.
        left.push({
          projectId: '*',
          reason: 'The device list moved on before this removal finished.'
        });
        return outcome();
      }
      const signs =
        step.kind === 'device' &&
        revoking.entry.revoked.some((r) => r.kind === 'device');
      const predicted = new Map<string, ProjectRevocationCutoff>();
      const store = async (cutoffs: ProjectRevocationCutoff[]) => {
        guard();
        const signed = await signCutoffs(
          step,
          step.account.userId,
          {
            userId: step.account.userId,
            generation: step.account.generation,
            entrySequence: revoking.entry.sequence,
            entryHash: revoking.hash,
            issuedAt: now(),
            cutoffs
          },
          guard
        );
        const request = {
          generation: step.account.generation,
          entrySequence: revoking.entry.sequence,
          statement: toBase64Url(signed.statement),
          signature: toBase64Url(signed.signature)
        };
        // Kept before it is sent: the device list already revokes the
        // device, and only this identity key can sign the statement.
        pending.save(step.account.userId, request);
        guard();
        await sendingWith(guard, () => api.store(request));
        pending.forget(step.account.userId, request);
        statements.forget();
        cutoffsStored = true;
      };
      // A head this browser could not verify is never signed in: the
      // statement stored with the entry (whose heads were verified) stands,
      // and the rotations below still go ahead.
      let unverified = false;
      if (signs) {
        for (const project of projects) {
          let head: ProjectRevocationCutoff['head'];
          try {
            head = await verifiedHead(
              step.account,
              step.account.userId,
              project,
              guard
            );
          } catch (error) {
            if (isAbort(error)) throw error;
            unverified = true;
            left.push({ projectId: '*', reason: describe(error) });
            break;
          }
          predicted.set(project.projectId, {
            projectId: project.projectId,
            // The next epoch: the rotation's, which the revoked device
            // never learns.
            cutoffEpoch: project.keyEpochBase + project.epoch + 1,
            ...(head ? { head } : {})
          });
        }
      }
      if (signs && unverified) predicted.clear();
      if (signs && !unverified) {
        try {
          await store([...predicted.values()]);
        } catch (error) {
          // A lock ends the follow-up; what `written` kept is sent later.
          if (isAbort(error)) throw error;
          // Without cutoffs nobody can rotate: every device refuses the
          // revoked device's directory entry. The signed statement is kept
          // on this device and sent again (`storePendingCutoffs`) before the
          // next removal and whenever this page opens encrypted projects.
          left.push(
            ...projects.map((p) => ({
              projectId: p.projectId,
              reason: describe(error)
            }))
          );
          return outcome();
        }
      }
      const corrected = new Map(predicted);
      for (const project of projects) {
        try {
          if (!groups.device) {
            left.push({
              projectId: project.projectId,
              reason: 'This device holds no leaf in encrypted projects.'
            });
            continue;
          }
          if (project.trashed) {
            // Nobody commits to a trashed project; its cutoff is signed,
            // and the next writer rotates it once it is restored.
            left.push({
              projectId: project.projectId,
              reason: 'In the recycle bin: rotated once it is restored.'
            });
            continue;
          }
          guard();
          const state = await joinProjectGroup(groups, project.projectId);
          // A viewer's rotation can wait on a pending change only an owner
          // or editor settles (ADR-024, Amendment 2026-12-04): still due.
          if ((await groups.api.group(project.projectId)).group.rotationDue) {
            left.push({
              projectId: project.projectId,
              reason:
                'Waiting for an owner or editor to settle a pending change: rotated after that.'
            });
            continue;
          }
          rotated.push(project.projectId);
          const named = predicted.get(project.projectId);
          if (named && state.keyEpoch > named.cutoffEpoch) {
            // Another Commit came first: the rotation landed later.
            corrected.set(project.projectId, {
              ...named,
              cutoffEpoch: state.keyEpoch
            });
          }
        } catch (error) {
          if (isAbort(error)) throw error;
          left.push({ projectId: project.projectId, reason: describe(error) });
        }
      }
      if (
        signs &&
        !unverified &&
        [...corrected].some(
          ([id, c]) => c.cutoffEpoch !== predicted.get(id)!.cutoffEpoch
        )
      ) {
        await store([...corrected.values()]).catch((error: unknown) => {
          if (isAbort(error)) throw error;
          left.push({ projectId: '*', reason: describe(error) });
        });
      }
      return outcome();
    }
  };
}
