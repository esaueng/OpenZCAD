/**
 * The browser engine that moves an existing plaintext project to encrypted
 * storage (ADR-024 Phase 7, slice 7-2; roadmap L11), behind
 * E2EE_MIGRATION_ENABLED. The Worker (slice 7-1) keeps the migration's
 * state and a lease; everything that encrypts happens here, through the
 * encrypted-project clients slices 4-4 to 4-7 already built
 * (`encryptedProjectStore.ts`, `encryptedContentBlobs.ts`,
 * `encryptedProjectInfo.ts`, `replacedEnvelopes.ts`), whose every request
 * names the lease (`withMigrationLease`).
 *
 * For one project:
 *
 * 1. **Start.** This page's edits to it are flushed first
 *    (`flushProject`), then the Worker starts staging (or resumes it, with
 *    this page's own lease or a lapsed one), locks the plaintext and closes
 *    its room. A room still holding edits the account never saved answers
 *    E2EE_MIGRATION_ROOM_AHEAD, and one that cannot confirm what it holds
 *    503 PROJECT_ROOM_UNAVAILABLE; either way nothing is staged and the
 *    owner retries the start. The lease is renewed in the background for
 *    as long as the engine works on the project.
 * 2. **Save states** (decision M9), oldest first: each retained plaintext
 *    revision becomes an encrypted version and a named save under its own
 *    revision id; its body is the revision's document, so its name and
 *    reason travel inside the ciphertext. The files a document names
 *    (imports, mesh payloads, reference pictures) become content blobs
 *    first, through 4-6's dedupe tags, and the document names their blob
 *    ids. The first version also creates the project's MLS group and its
 *    project info.
 * 3. **Head**, at `sourceVersion + 1` or later, so it is newer than the
 *    plaintext head; then the project info (name, thumbnail, archived
 *    exports), measurements and view state.
 * 4. **Checks before the cutover**: every staged version was signed by,
 *    and every leaf of the staged group belongs to, a device the account
 *    still lists (a device removed during staging could read what was
 *    staged, and its versions would have no revocation cutoff here: the
 *    staging is abandoned and started again); the head's signed revision
 *    map names every retained save state.
 * 5. **Cutover**, then the purge, a bounded step per call, to completion.
 *
 * **Shared projects** (slice 7-4, decision M7(a)), when the staging clients
 * carry an invitation context: before anything is staged, the project's
 * members get re-add invitations (`migrationMembers.ts`), and the engine
 * goes no further until every member published a KeyPackage and the owner
 * verified them (phase `members`, which lists who needs to do what); the
 * project is not locked meanwhile. Once staged, and just before the
 * cutover, each member is re-added by Welcome with their current role
 * (phase `readding`). The cutover revokes the plaintext links and pending
 * invitations (decision M8); the progress lists them, so the page can
 * offer encrypted ones.
 *
 * **Resumable.** The staged version log is the journal: on a resume the
 * engine verifies the staged head, reads its signed revision map (and
 * opens each staged save state, which hands this page their blob keys, so
 * dedupe finds them) and stages only what is missing. A lost lease
 * (E2EE_MIGRATION_LEASE_LOST) is resumed by starting again; a plaintext
 * that moved (E2EE_MIGRATION_STALE) is abandoned and started over.
 */
import {
  E2EE_MIGRATION_CODES,
  type ArtifactRecord,
  type E2eeMigrationAttemptExpectation,
  type E2eeProjectMigrationRecord,
  type ListProjectCommentsResponse,
  type ProjectDocument,
  type ProjectSummary,
  type RevisionSummary
} from '@openzcad/shared';
import type { ProjectExportEntry, ProjectInfoBody } from '@openzcad/crypto';
import { artifactLogicalBytes, importArtifactIds } from '@openzcad/persistence';
import { ApiError } from '../api';
import type { BlobReferenceRegistry } from './blobReferences';
import type { EncryptedContentBlobs } from './encryptedContentBlobs';
import type { EncryptedDocumentsApi } from './encryptedDocumentsApi';
import { EXPORT_ARTIFACT_KINDS, exportMetadata } from './encryptedProjectInfo';
import type { EncryptedProjectStore } from './encryptedProjectStore';
import type { MigrationPlaintextSource } from './migrationPlaintextSource';
import { prepareProjectSources, type ProjectSource } from '../projectSources';
import { checksum } from '../projectBackup';
import { meshPayloadArchive } from '../importArchival';
import type { InvitationContext } from './invitations';
import {
  MigrationMembersNotReadyError,
  MIGRATION_APPROVAL_CODE,
  MigrationApprovalNeededError,
  isReceiptFor,
  memoryApprovalReceipts,
  prepareMigrationMembers,
  readdMigrationMembers,
  requireMembersApproved,
  requireMembersReady,
  stagedGroupApproved,
  stagedGroupMembers,
  unconfirmedReadds,
  type MigrationApprovalReceipts,
  type MigrationMember,
  type MigrationMemberApproval,
  type MigrationSharing
} from './migrationMembers';
import type { ProjectGroupContext } from './projectGroups';
import {
  withMigrationLease,
  type ProjectMigrationsApi
} from './projectMigrationsApi';
import type {
  EncryptedMeasurements,
  EncryptedViewStates
} from './replacedEnvelopes';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The encrypted-project clients the engine stages through. */
export interface MigrationStagingClients {
  readonly store: EncryptedProjectStore;
  readonly blobs: EncryptedContentBlobs;
  readonly references: BlobReferenceRegistry;
  readonly measurements: EncryptedMeasurements;
  readonly viewStates: EncryptedViewStates;
  readonly groups: ProjectGroupContext;
  readonly documents: EncryptedDocumentsApi;
  /**
   * Slice 7-4: invitations over these clients (their leased fetcher), with
   * which a shared project's members are re-added. Without it the engine
   * leaves members to the Worker, which refuses a project that has any.
   */
  readonly invitations?: InvitationContext;
}

/** Where this page keeps the lease of a staging it may resume after a reload. */
export interface MigrationLeaseStore {
  get(projectId: string): string | null;
  set(projectId: string, leaseId: string): void;
  delete(projectId: string): void;
}

export function memoryLeaseStore(): MigrationLeaseStore {
  const leases = new Map<string, string>();
  return {
    get: (projectId) => leases.get(projectId) ?? null,
    set: (projectId, leaseId) => void leases.set(projectId, leaseId),
    delete: (projectId) => void leases.delete(projectId)
  };
}

export type MigrationPhase =
  | 'waiting'
  | 'starting'
  | 'revisions'
  | 'head'
  | 'details'
  | 'checking'
  /** Slice 7-4: waiting for members to be ready; nothing is staged. */
  | 'members'
  /**
   * L08 (plan decision 5): the project has plaintext comments, which the
   * cutover deletes; nothing more happens until the owner confirms that.
   */
  | 'comments'
  /** Slice 7-4: adding the members back, just before the cutover. */
  | 'readding'
  | 'cutover'
  | 'purging'
  | 'done'
  | 'paused'
  | 'error';

export interface MigrationError {
  readonly code?: string;
  readonly message: string;
  /** Retrying may help (a network failure, a lease, a busy device). */
  readonly retryable: boolean;
}

export interface MigrationProgress {
  readonly projectId: string;
  readonly name: string;
  readonly phase: MigrationPhase;
  readonly revisionsDone: number;
  readonly revisionsTotal: number;
  /** Plaintext bytes encrypted so far: documents and files. */
  readonly bytesDone: number;
  readonly bytesTotal: number;
  /**
   * The project is cut over to encrypted storage, and its plaintext copy
   * is deleted only once the purge completes: until then a stop is
   * retried (the purge resumes), never cancelled.
   */
  readonly cutOver?: boolean;
  /**
   * A staging began, so the Worker holds the plaintext locked (writes
   * refused with PROJECT_MIGRATING) until it is cut over or abandoned:
   * this page keeps the project read-only meanwhile, paused or stopped.
   */
  readonly plaintextLocked?: boolean;
  /**
   * This device asked for the cutover and has not seen it complete, so it
   * holds the project as encrypted (set by the controller from the
   * device's record, `encryptedProjectPins.ts`): a cancel leaves it so,
   * and only a retry or the owner's confirmed reset clears it.
   */
  readonly unresolved?: boolean;
  readonly error?: MigrationError;
  /** Slice 7-4: a shared project's members and where each stands. */
  readonly members?: readonly MigrationMember[];
  /**
   * L08: how many plaintext comments encrypting deletes, while the run
   * waits for the owner to confirm that (phase `comments`).
   */
  readonly commentCount?: number;
  /**
   * Slice 7-4: the migration attempt the members shown belong to
   * ({@link migrationAttemptOf}): an approval of them is given for it, and
   * a run of any other attempt asks again.
   */
  readonly attempt?: MigrationAttempt;
  /**
   * Slice 7-4 (decision M8): the plaintext links and pending invitations
   * the cutover revoked, which the page offers to reissue encrypted.
   */
  readonly revoked?: {
    readonly shareLinks: MigrationSharing['shareLinks'];
    readonly invitations: MigrationSharing['invitations'];
  };
}

/**
 * Slice 7-4: which of a project's migrations an owner's approval of its
 * members was given for, as the Worker records it for every tab and
 * device: none yet, or one record's state, attempt counter (migration
 * 0053; every new staging moves it on) and start. A start begins a new
 * attempt and a cancel or restart abandons the record, so an approval
 * given before either no longer matches, in any tab (#1465 review).
 */
export type MigrationAttempt = string;

export function migrationAttemptOf(
  migration: E2eeProjectMigrationRecord | null | undefined
): MigrationAttempt {
  if (!migration) return 'none';
  return migration.attempt === undefined
    ? `${migration.state}@${migration.startedAt}`
    : `${migration.state}#${migration.attempt}@${migration.startedAt}`;
}

/**
 * The attempt a start was decided on, as the Worker checks it in the
 * statement that starts or resumes (#1465 review): a start, cancel or
 * restart from another tab or device after the read refuses the start
 * (E2EE_MIGRATION_ATTEMPT_CHANGED) instead of going ahead with an
 * approval given for what was read.
 */
export function expectedAttemptOf(
  migration: E2eeProjectMigrationRecord | null | undefined
): E2eeMigrationAttemptExpectation {
  return migration
    ? {
        state: migration.state,
        attempt: migration.attempt ?? null,
        startedAt: migration.startedAt
      }
    : { state: 'none', attempt: null, startedAt: null };
}

export interface MigrationEngineDeps {
  readonly deviceId: string;
  /** The page's fetcher; the engine adds the lease for staging requests. */
  readonly fetcher: Fetch;
  readonly migrations: ProjectMigrationsApi;
  readonly plaintext: MigrationPlaintextSource;
  /** A verified local source can recover an unavailable legacy archive. */
  loadSource?(checksumSha256: string): Promise<Uint8Array | null>;
  /** The encrypted clients, built once over the leased fetcher. */
  createStaging(leased: Fetch): MigrationStagingClients;
  readonly leases?: MigrationLeaseStore;
  /**
   * Slice 7-4: this browser's record of the owner's approval of each
   * staging's members (`MigrationApprovalReceipt`), so a reload resumes the
   * staging it approved without asking again. In memory by default.
   */
  readonly approvalReceipts?: MigrationApprovalReceipts;
  /** Saves this page's pending edits to the project before staging begins. */
  flushProject?(projectId: string): Promise<void>;
  /**
   * Just before the cutover is asked for: saves that the project is now
   * encrypted on this device, with the cutover's outcome unknown, or
   * throws to stop it. Whatever the cutover's answer, that stays saved: a
   * lost or failed answer does not prove the cutover did not happen, so
   * neither a failure nor a cancel (an abandon) clears it.
   */
  beforeCutover?(projectId: string): void;
  /**
   * This run's own cutover call answered success: this page now treats
   * the project as encrypted, its switch finished.
   */
  onCutover?(projectId: string): void;
  /**
   * A resume found the project cut over (a status answer, not this run's
   * own cutover): it may be held as encrypted, but its switch is not
   * thereby seen to finish here.
   */
  onCutoverFound?(projectId: string): void;
  onProgress?(progress: MigrationProgress): void;
  /** Lease renewal period (default a third of the five-minute lease). */
  readonly renewEveryMs?: number;
  /** Runs before each staging step; tests interrupt the engine through it. */
  beforeStep?(step: string, projectId: string): void | Promise<void>;
  /**
   * L08: how many plaintext comments the project holds. Encrypted comment
   * logs cannot carry them yet, so the cutover deletes them, and a run
   * stops for the owner's confirmation first (plan decision 5). None when
   * omitted.
   */
  commentCount?(projectId: string): Promise<number>;
}

/**
 * L08: how many plaintext comments a project holds, which encrypting it
 * deletes (plan decision 5). A server without comment storage has none.
 */
export async function plaintextCommentCount(
  fetcher: Fetch,
  projectId: string
): Promise<number> {
  const response = await fetcher(
    `/api/projects/${encodeURIComponent(projectId)}/comments`,
    { credentials: 'same-origin' }
  );
  if (response.status === 503) {
    const body = (await response.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    if (body?.code === 'COMMENTS_UNAVAILABLE') return 0;
  }
  if (!response.ok) {
    throw new Error('This project’s comments could not be counted.');
  }
  // An answer that names no list is not a count of none: stop instead.
  const body = (await response
    .json()
    .catch(() => null)) as Partial<ListProjectCommentsResponse> | null;
  if (!body || !Array.isArray(body.comments)) {
    throw new Error('This project’s comments could not be counted.');
  }
  return body.comments.length;
}

/** Code of {@link MigrationCommentsConfirmationError}. */
export const MIGRATION_COMMENTS_CODE = 'MIGRATION_COMMENTS_CONFIRMATION';

/**
 * L08 (plan decision 5): encrypting would delete the project's plaintext
 * comments, and the owner has not confirmed deleting that many.
 */
export class MigrationCommentsConfirmationError extends Error {
  readonly code = MIGRATION_COMMENTS_CODE;
  constructor(readonly count: number) {
    super(
      `Encrypting deletes ${count} comment${count === 1 ? '' : 's'}. Encrypted projects can’t keep comments made before encryption yet.`
    );
    this.name = 'MigrationCommentsConfirmationError';
  }
}

/** The engine stopped because it was asked to (pause). */
export class MigrationPausedError extends Error {
  constructor() {
    super('Paused.');
    this.name = 'MigrationPausedError';
  }
}

/** Staged work that must be dropped and staged again from the start. */
class RestartError extends Error {
  constructor(
    readonly reason:
      | 'stale'
      | 'device-removed'
      | 'unfinished-start'
      | 'unreadable-journal'
      | 'unconfirmed-readd'
      | 'unapproved-member',
    message: string
  ) {
    super(message);
    this.name = 'RestartError';
  }
}

/** Abandons, restarts and lease resumes one project may take (judgment). */
const MAX_RESTARTS = 2;
const MAX_RESUMES = 3;
/**
 * Starts refused because the attempt changed elsewhere since it was read
 * (#1465 review), each followed by reading it again (judgment).
 */
const MAX_REREADS = 3;
const MAX_STEP_CALLS = 500;

/** The Worker's refusal code, from any of the clients' error classes. */
const codeOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};
const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

/** The Worker could not reach, or have confirmed by, the project's room. */
const ROOM_UNAVAILABLE = 'PROJECT_ROOM_UNAVAILABLE';

/** Plain words for what went wrong, and whether a retry may help. */
export function migrationErrorOf(error: unknown): MigrationError {
  const code = codeOf(error);
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case E2EE_MIGRATION_CODES.shared:
      return {
        code,
        retryable: false,
        message:
          'This project has a pending encrypted invitation or a live encrypted share link, which encrypting it cannot carry over. Revoke them first.'
      };
    case E2EE_MIGRATION_CODES.membersNotReady:
      return {
        code,
        retryable: true,
        message:
          error instanceof MigrationMembersNotReadyError
            ? `${message} Encryption starts once everyone listed below is ready.`
            : message
      };
    case MIGRATION_APPROVAL_CODE:
    case MIGRATION_COMMENTS_CODE:
      return { code, retryable: false, message };
    case E2EE_MIGRATION_CODES.leased:
      return {
        code,
        retryable: true,
        message:
          'Another device or tab is encrypting this project. Wait for it to finish, or retry in five minutes if it was closed.'
      };
    case E2EE_MIGRATION_CODES.roomAhead:
      return {
        code,
        retryable: true,
        message:
          'This project has edits from a live session that your account has not saved yet. Open it, save it, then retry.'
      };
    case 'PROJECT_MIGRATING':
      return { code, retryable: true, message };
    case ROOM_UNAVAILABLE:
      // The room could not confirm its lock (a start: nothing was staged)
      // or its purge (after the cutover): either way, retrying helps.
      return { code, retryable: true, message };
    case 'E2EE_LOCAL_ONLY':
    case 'E2EE_BLOB_TOO_LARGE':
      return {
        code,
        retryable: false,
        message: `This project holds a file encrypted projects cannot store yet: ${message}`
      };
    case 'E2EE_KEYS_LOCKED':
    case 'E2EE_READ_ONLY_DEVICE':
    case 'E2EE_DEVICE_NOT_CERTIFIED':
      return { code, retryable: false, message };
    case 'E2EE_MIGRATION_FILE_MISSING':
      return { code, retryable: false, message };
  }
  if (error instanceof Error && error.name === 'UnstorableDocumentError') {
    return {
      code: 'E2EE_CONTENT_UNAVAILABLE',
      retryable: false,
      message
    };
  }
  const status = statusOf(error);
  if (status !== undefined) {
    return {
      ...(code ? { code } : {}),
      retryable: status >= 500 || status === 409 || status === 429,
      message
    };
  }
  return { retryable: true, message };
}

/**
 * The document with every file it names moved to its blob id: imports,
 * mesh payloads, project assets and reference pictures, in the model and
 * its undo history. The derived projection is kept as it is: the store
 * drops its geometry before sealing.
 */
export function withBlobIds(
  document: ProjectDocument,
  blobIds: ReadonlyMap<string, string>
): ProjectDocument {
  const { derived, ...content } = document;
  const rewritten = structuredClone(content) as Record<string, unknown>;
  const pending: unknown[] = [rewritten];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'artifactId' && typeof child === 'string') {
        const blobId = blobIds.get(child);
        if (blobId) (value as Record<string, unknown>)[key] = blobId;
      } else if (child && typeof child === 'object') {
        pending.push(child);
      }
    }
  }
  return { ...(rewritten as unknown as ProjectDocument), derived };
}

const documentBytes = (document: ProjectDocument) =>
  new TextEncoder().encode(JSON.stringify(document)).byteLength;

/**
 * Only a project's owner may change how it is stored: the account refuses a
 * member's question about it. A listing that names no role lists own ones.
 */
export function ownedProject(project: ProjectSummary): boolean {
  return (project.sharing?.role ?? 'owner') === 'owner';
}

/** Projects to encrypt, oldest first (least recently changed, judgment). */
export function migratableProjects(
  projects: readonly ProjectSummary[]
): ProjectSummary[] {
  return projects
    .filter(
      (project) =>
        (project.storageFormat ?? 1) === 1 &&
        ownedProject(project) &&
        (project.organization?.status ?? 'active') !== 'deleted'
    )
    .sort(
      (a, b) =>
        a.updatedAt.localeCompare(b.updatedAt) ||
        a.projectId.localeCompare(b.projectId)
    );
}

export interface ProjectMigrationEngine {
  /**
   * Encrypts one project end to end, resuming whatever was staged. Rejects
   * with {@link MigrationPausedError} when `signal` aborts. A shared
   * project's members are added back only as `options.approvedMembers`
   * names them (the owner's approval of the roster shown, by contact code
   * and signed role); without it, or once the roster differs, it stops
   * before staging or the cutover and asks for approval. The approval is
   * spent once (`onApprovalSpent`): when this browser recorded it for the
   * staging it went ahead with (`MigrationApprovalReceipt`), or when that
   * staging was dropped to start again; a later staging asks again. It
   * counts only for the attempt it was given for (`approvedFor`): once
   * another tab or device started, cancelled or restarted the migration,
   * it is forgotten and the owner is asked again.
   */
  migrate(
    project: ProjectSummary,
    signal?: AbortSignal,
    options?: MigrateOptions
  ): Promise<void>;
  /** Drops a staging and unlocks the plaintext (the lease holder only). */
  cancel(projectId: string): Promise<void>;
}

export interface MigrateOptions {
  readonly approvedMembers?: readonly MigrationMemberApproval[];
  /**
   * The attempt `approvedMembers` was given for (the `attempt` of the
   * progress that showed them); an approval without it is never used.
   */
  readonly approvedFor?: MigrationAttempt;
  /**
   * Told once `approvedMembers` is spent (recorded for its staging, or
   * dropped with it): the caller must not pass it again.
   */
  readonly onApprovalSpent?: () => void;
  /**
   * L08: the owner confirmed that encrypting deletes this many plaintext
   * comments. A project holding more stops and asks again.
   */
  readonly approvedCommentDeletion?: number;
}

/** One run's hold on the owner's approval (see `migrate`). */
interface RunApproval {
  /** The approval, if it was given for `attempt`; otherwise forgotten. */
  for(
    attempt: MigrationAttempt
  ): readonly MigrationMemberApproval[] | undefined;
  /** The approval went ahead with the staging `attempt`. */
  bind(attempt: MigrationAttempt): void;
  /** The attempt it was given for is gone: never used again. */
  forget(): void;
  /** Recorded for its staging (or not): see `migrate`. */
  spend(recorded: boolean): void;
}

export function createProjectMigrationEngine(
  deps: MigrationEngineDeps
): ProjectMigrationEngine {
  const { migrations, plaintext } = deps;
  const leases = deps.leases ?? memoryLeaseStore();
  const receipts = deps.approvalReceipts ?? memoryApprovalReceipts();
  /**
   * The approval this browser recorded for exactly the staging `migration`
   * (its attempt counter and start: #1465 review, two stagings may start in
   * the same millisecond).
   */
  const receiptFor = (
    projectId: string,
    migration: E2eeProjectMigrationRecord | null
  ) => {
    const receipt = migration ? receipts.get(projectId) : null;
    return receipt &&
      migration &&
      receipt.projectId === projectId &&
      isReceiptFor(receipt, migration)
      ? receipt.members
      : null;
  };
  /**
   * The attempt `read` is gone (E2EE_MIGRATION_ATTEMPT_CHANGED): a receipt
   * recorded for a staging that began when it did is no longer evidence
   * for whatever runs now, even one with the same start (#1465 review).
   */
  const forgetReceiptOf = (
    projectId: string,
    read: E2eeProjectMigrationRecord | null
  ) => {
    const receipt = receipts.get(projectId);
    if (!receipt) return;
    if (!read || receipt.stagingStartedAt === read.startedAt) {
      receipts.delete(projectId);
    }
  };
  let currentLease: string | null = null;
  const leased: Fetch = (input, init) =>
    currentLease
      ? withMigrationLease(deps.fetcher, currentLease)(input, init)
      : deps.fetcher(input, init);
  let clients: MigrationStagingClients | null = null;
  const staging = () => (clients ??= deps.createStaging(leased));

  async function stepAll(
    step: () => Promise<{ complete: boolean }>
  ): Promise<void> {
    for (let call = 0; call < MAX_STEP_CALLS; call++) {
      if ((await step()).complete) return;
    }
    throw new ApiError(503, 'The account did not finish. Try again.');
  }

  async function abandonAll(projectId: string): Promise<void> {
    const lease = leases.get(projectId);
    await stepAll(() => migrations.abandon(projectId, lease));
    leases.delete(projectId);
    receipts.delete(projectId);
    currentLease = null;
    // The staged ciphertext is gone: so is what this browser accepted of
    // it, or the next staging would read as a rollback.
    await staging().store.forgetStagedProject(projectId);
  }

  async function purgeAll(
    projectId: string,
    report: (phase: MigrationPhase) => void
  ): Promise<void> {
    report('purging');
    await stepAll(() => migrations.purge(projectId));
    report('done');
  }

  /** Starts or resumes the staging; the lease this page now holds. */
  async function acquire(
    projectId: string,
    existing: E2eeProjectMigrationRecord | null
  ): Promise<{ lease: string; migration: E2eeProjectMigrationRecord }> {
    const stored = leases.get(projectId);
    if (existing?.state !== 'staging') {
      // Nothing of this page's may stay behind in its tab: flushed first.
      await deps.flushProject?.(projectId);
    }
    const started = await migrations
      .start(
        projectId,
        {
          direction: 'encrypt',
          deviceId: deps.deviceId,
          // Exactly the attempt this run read and decided on (and the
          // owner approved the members for), checked by the Worker in the
          // statement that starts or resumes it: another tab or device may
          // have started, cancelled or restarted it since, and this Web
          // Lock does not reach other devices (#1465 review).
          expectedAttempt: expectedAttemptOf(existing)
        },
        stored
      )
      .catch((error: unknown) => {
        if (codeOf(error) === E2EE_MIGRATION_CODES.attemptChanged) {
          forgetReceiptOf(projectId, existing);
        }
        // The room could not confirm what it holds, so the Worker staged
        // nothing (a room's unsaved edits must not be purged): a failed
        // start the owner retries.
        if (codeOf(error) === ROOM_UNAVAILABLE) {
          throw new ApiError(
            503,
            'This project’s live session could not be locked right now, so encryption did not start and nothing changed. Retry in a moment.',
            ROOM_UNAVAILABLE
          );
        }
        throw error;
      });
    leases.set(projectId, started.leaseId);
    currentLease = started.leaseId;
    return { lease: started.leaseId, migration: started.migration };
  }

  async function migrate(
    project: ProjectSummary,
    signal?: AbortSignal,
    options: MigrateOptions = {}
  ): Promise<void> {
    const projectId = project.projectId;
    let progress: MigrationProgress = {
      projectId,
      name: project.name,
      phase: 'starting',
      revisionsDone: 0,
      revisionsTotal: project.revisionCount,
      bytesDone: 0,
      bytesTotal: 0,
      // Listed as encrypted already: only its purge can remain.
      ...(project.storageFormat === 2 ? { cutOver: true } : {})
    };
    const report = (change: Partial<MigrationProgress>) => {
      progress = { ...progress, ...change };
      deps.onProgress?.(progress);
    };
    const check = async (step: string) => {
      if (signal?.aborted) throw new MigrationPausedError();
      await deps.beforeStep?.(step, projectId);
      if (signal?.aborted) throw new MigrationPausedError();
    };
    report({});

    // The owner's approval given now, until it is spent: recorded for the
    // staging it went ahead with (the receipt carries it from then on), or
    // dropped with a staging started again, which the owner approves anew.
    let approvedMembers = options.approvedMembers;
    let approvedFor = options.approvedFor;
    const approval: RunApproval = {
      for(attempt) {
        // Given for another attempt (one that another tab or device has
        // since started, cancelled or restarted): forgotten, and the owner
        // is asked again.
        if (approvedMembers && approvedFor !== attempt) {
          approvedMembers = undefined;
          options.onApprovalSpent?.();
        }
        return approvedMembers;
      },
      bind(attempt) {
        // Gone ahead with this staging: a resume of it still counts.
        if (approvedMembers) approvedFor = attempt;
      },
      forget() {
        if (!approvedMembers) return;
        approvedMembers = undefined;
        options.onApprovalSpent?.();
      },
      spend(recorded) {
        if (!approvedMembers) return;
        // A receipt this browser could not keep leaves the approval with
        // this run, which still needs it; nothing else reuses it.
        if (recorded) approvedMembers = undefined;
        options.onApprovalSpent?.();
      }
    };
    let restarts = 0;
    let resumes = 0;
    let rereads = 0;
    for (;;) {
      try {
        await runOnce(
          project,
          check,
          report,
          () => progress,
          approval,
          options.approvedCommentDeletion ?? 0
        );
        return;
      } catch (error) {
        if (error instanceof MigrationPausedError) {
          report({ phase: 'paused' });
          throw error;
        }
        if (
          error instanceof MigrationMembersNotReadyError ||
          error instanceof MigrationApprovalNeededError
        ) {
          report({ phase: 'members', error: migrationErrorOf(error) });
          throw error;
        }
        if (error instanceof MigrationCommentsConfirmationError) {
          report({
            phase: 'comments',
            commentCount: error.count,
            error: migrationErrorOf(error)
          });
          throw error;
        }
        if (codeOf(error) === E2EE_MIGRATION_CODES.attemptChanged) {
          // The attempt this run read is gone (started, cancelled or
          // restarted elsewhere) and nothing was started: an approval
          // given for it is forgotten, and the next read shows the
          // members again for the owner to approve.
          approval.forget();
          if (rereads < MAX_REREADS) {
            rereads++;
            continue;
          }
        }
        if (
          codeOf(error) === E2EE_MIGRATION_CODES.leaseLost &&
          resumes < MAX_RESUMES
        ) {
          // Resumed by starting again: our own lease, or a lapsed one.
          resumes++;
          continue;
        }
        const restart =
          error instanceof RestartError ||
          codeOf(error) === E2EE_MIGRATION_CODES.stale;
        if (restart) {
          // The staging it approved is dropped: so is the approval.
          approvedMembers = undefined;
          options.onApprovalSpent?.();
        }
        if (restart && restarts < MAX_RESTARTS) {
          restarts++;
          await abandonAll(projectId);
          continue;
        }
        report({ phase: 'error', error: migrationErrorOf(error) });
        throw error;
      }
    }
  }

  async function runOnce(
    project: ProjectSummary,
    check: (step: string) => Promise<void>,
    report: (change: Partial<MigrationProgress>) => void,
    current: () => MigrationProgress,
    approval: RunApproval,
    approvedCommentDeletion: number
  ): Promise<void> {
    const projectId = project.projectId;
    await check('status');
    const status = (await migrations.status(projectId, leases.get(projectId)))
      .migration;
    const attempt = migrationAttemptOf(status);
    const approvedMembers = approval.for(attempt);
    if (status?.state === 'cutover' || status?.state === 'purging') {
      leases.delete(projectId);
      receipts.delete(projectId);
      deps.onCutoverFound?.(projectId);
      return purgeAll(projectId, (phase) => report({ phase, cutOver: true }));
    }
    if (status?.state === 'done' && (project.storageFormat ?? 1) === 2) {
      return report({ phase: 'done' });
    }
    if (status?.state === 'abandoned' && status.purgeCursor !== null) {
      // An earlier attempt's cleanup is unfinished: finish it first.
      await stepAll(() => migrations.abandon(projectId));
    }
    // L08 (plan decision 5): the cutover deletes the project's plaintext
    // comments, which encrypted comment logs cannot carry yet. Nothing is
    // staged, or switched over, until the owner confirms deleting as many
    // as it holds now; a project that gained comments since asks again.
    await check('comments');
    const comments = (await deps.commentCount?.(projectId)) ?? 0;
    if (comments > approvedCommentDeletion) {
      // A resumed staging still holds the plaintext locked while it waits,
      // so the row keeps offering Cancel.
      if (status?.state === 'staging') report({ plaintextLocked: true });
      throw new MigrationCommentsConfirmationError(comments);
    }
    // A staging left over (resumed, or another device's) holds it locked;
    // an abandoned one no longer does.
    const plaintextLocked = status?.state === 'staging';
    // Slice 7-4: a shared project's members are readied first, and
    // nothing is staged (or locked) until every one of them is ready. A
    // resumed staging that waits for a member still reads as locked.
    const invitations = staging().invitations;
    let sharing: MigrationSharing | null = null;
    let approved: Map<string, MigrationMemberApproval> | null = null;
    // Members a staging re-added without an acceptance the owner can
    // review (an older app version's): that staging is dropped and staged
    // again (below, once its lease is held), so they are asked about.
    let unconfirmed = false;
    if (invitations) {
      await check('members');
      sharing = await prepareMigrationMembers(
        invitations,
        migrations,
        projectId
      );
      report({
        plaintextLocked,
        attempt,
        ...(sharing.members.length ? { members: sharing.members } : {})
      });
      requireMembersReady(sharing);
      unconfirmed = unconfirmedReadds(sharing).length > 0;
      // The owner approves the roster shown, by contact code and signed
      // role, before anything is staged or locked; for a staging resumed,
      // the whole staged roster, members already re-added included,
      // unless this browser recorded that approval for this staging.
      if (!unconfirmed) {
        approved = requireMembersApproved(
          sharing,
          approvedMembers,
          receiptFor(projectId, status?.state === 'staging' ? status : null)
        );
      }
    }
    report({ phase: 'starting', error: undefined, plaintextLocked });
    const { lease, migration } = await acquire(projectId, status);
    approval.bind(migrationAttemptOf(migration));
    report({ plaintextLocked: true, attempt: migrationAttemptOf(migration) });
    const resuming = status?.state === 'staging';
    if (resuming && migration.stagedVersion === 0) {
      // A start that may have left a group without a version: nothing
      // worth keeping; dropped and staged from the start.
      throw new RestartError(
        'unfinished-start',
        'The last attempt stopped before its first version.'
      );
    }
    if (unconfirmed) {
      throw new RestartError(
        'unconfirmed-readd',
        'Members were added back without an approval you can check; encryption starts again.'
      );
    }
    if (invitations && resuming) {
      // The staged group is what holds keys to everything staged so far:
      // nothing more is written to it while it holds anyone the owner did
      // not approve, by identity and role, whatever the server lists (a
      // member an older staging re-added and the listing leaves out).
      await requireStagedGroupApproved(
        invitations,
        projectId,
        approved ?? new Map()
      );
    }
    if (approvedMembers && approved?.size) {
      // What the owner approved now, recorded for this staging: a reload
      // resumes it without asking again; any other staging asks.
      receipts.set({
        projectId,
        stagingAttempt: migration.attempt ?? null,
        stagingStartedAt: migration.startedAt,
        members: [...approved.values()]
      });
      approval.spend(receiptFor(projectId, migration) !== null);
    }
    const renewal = renewLease(projectId, lease);
    try {
      await stage(project, migration, check, report, current);
      if (invitations && sharing?.members.length) {
        await check('readd');
        report({ phase: 'readding' });
        sharing = await readdMigrationMembers(
          invitations,
          migrations,
          projectId,
          lease,
          approvedMembers,
          receiptFor(projectId, migration)
        );
        report({ members: sharing.members });
      } else if (invitations) {
        // What the cutover revokes, as it stands now.
        sharing = await prepareMigrationMembers(
          invitations,
          migrations,
          projectId,
          lease
        );
      }
      await check('cutover');
      // The staging refuses new comments (PROJECT_MIGRATING), so this count
      // is the one the cutover deletes: one posted between the first count
      // and the staging is caught here, and the owner is asked again.
      const staged = (await deps.commentCount?.(projectId)) ?? 0;
      if (staged > approvedCommentDeletion) {
        throw new MigrationCommentsConfirmationError(staged);
      }
      if (invitations && sharing) {
        // Just before the cutover, the staged group holds exactly the
        // roster the owner approved, read from the group itself.
        await requireStagedGroupApproved(
          invitations,
          projectId,
          requireMembersApproved(
            sharing,
            approvedMembers,
            receiptFor(projectId, migration)
          ),
          true
        );
      }
      deps.beforeCutover?.(projectId);
      report({ phase: 'cutover' });
      await migrations.cutover(projectId, lease);
    } finally {
      renewal.stop();
    }
    if (sharing && (sharing.shareLinks.length || sharing.invitations.length)) {
      report({
        revoked: {
          shareLinks: sharing.shareLinks,
          invitations: sharing.invitations
        }
      });
    }
    leases.delete(projectId);
    receipts.delete(projectId);
    currentLease = null;
    deps.onCutover?.(projectId);
    await check('purge');
    await purgeAll(projectId, (phase) => report({ phase, cutOver: true }));
  }

  function renewLease(projectId: string, lease: string) {
    const every = deps.renewEveryMs ?? 100_000;
    const timer = setInterval(() => {
      // A lost lease surfaces on the next staged write, which resumes it.
      migrations.renew(projectId, lease).catch(() => undefined);
    }, every);
    return { stop: () => clearInterval(timer) };
  }

  async function stage(
    project: ProjectSummary,
    migration: E2eeProjectMigrationRecord,
    check: (step: string) => Promise<void>,
    report: (change: Partial<MigrationProgress>) => void,
    current: () => MigrationProgress
  ): Promise<void> {
    const projectId = project.projectId;
    const { store, blobs, references, measurements, viewStates } = staging();

    // The plaintext, as the lock froze it.
    await check('read');
    const [head, listedRevisions, listedArtifacts] = await Promise.all([
      plaintext.loadProject(projectId),
      plaintext.listRevisions(projectId),
      plaintext.listArtifacts(projectId)
    ]);
    if (head.version !== migration.sourceVersion) {
      throw new RestartError(
        'stale',
        'The project changed after its encryption began.'
      );
    }
    // Oldest first, as the head's document lists its save states: each
    // save state's document lists the ones before it, so the signed
    // revision map keeps them all as it grows.
    const order = new Map(
      head.revisions.map((r, index) => [r.revisionId as string, index])
    );
    const revisions: RevisionSummary[] = [...listedRevisions.revisions].sort(
      (a, b) =>
        (order.get(a.revisionId) ?? -1) - (order.get(b.revisionId) ?? -1) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.revisionId.localeCompare(b.revisionId)
    );
    const artifacts = new Map<string, ArtifactRecord>(
      listedArtifacts.map((artifact) => [artifact.artifactId, artifact])
    );
    const exports = [...artifacts.values()].filter((artifact) =>
      EXPORT_ARTIFACT_KINDS.has(artifact.kind)
    );
    const fileBytes = [...artifacts.values()]
      .filter(
        (artifact) =>
          artifact.kind !== 'snapshot' &&
          artifact.kind !== 'stl-import' &&
          artifact.kind !== 'mesh-import'
      )
      .reduce(
        (total, artifact) => total + (artifactLogicalBytes(artifact) ?? 0),
        0
      );
    let bytesDone = 0;
    report({
      phase: 'revisions',
      revisionsDone: 0,
      revisionsTotal: revisions.length,
      bytesDone,
      bytesTotal:
        revisions.reduce((total, r) => total + r.documentBytes, 0) +
        documentBytes(head) +
        fileBytes
    });
    const advance = (bytes: number, extra: Partial<MigrationProgress> = {}) => {
      bytesDone += bytes;
      report({
        bytesDone: Math.min(bytesDone, current().bytesTotal),
        ...extra
      });
    };

    // The journal: what an earlier run staged, verified.
    let stagedVersion = migration.stagedVersion;
    const staged = new Set<string>();
    const revisionVersions = new Map<string, number>();
    if (stagedVersion > 0) {
      await check('journal');
      try {
        const map = await store.revisionMap(projectId);
        for (const revisionId of map.keys()) {
          // Opening each one hands this page its blob keys, so the dedupe
          // tags find the files it already stored.
          const saved = await store.loadRevision(projectId, revisionId);
          if (saved) revisionVersions.set(revisionId, saved.version);
          staged.add(revisionId);
        }
      } catch (error) {
        // A journal this browser cannot verify (signed by a device the
        // account removed since, say) is not built on: the plaintext is
        // still the source, so it is staged again from the start.
        if (
          error instanceof Error &&
          error.name === 'EncryptedProjectIntegrityError'
        ) {
          throw new RestartError('unreadable-journal', error.message);
        }
        throw error;
      }
    }

    // Encryption gives retained saves new signed versions. Keep the head's
    // checkpoint identities aligned with those versions, including a resume's
    // already-staged journal, so backups can restore each retained snapshot.
    function withCheckpointVersions(
      document: ProjectDocument,
      current?: { revisionId: string; version: number }
    ): ProjectDocument {
      return {
        ...document,
        checkpoints: document.checkpoints.map((checkpoint) => ({
          ...checkpoint,
          documentVersion:
            (checkpoint.revisionId === current?.revisionId
              ? current.version
              : revisionVersions.get(checkpoint.revisionId)) ??
            checkpoint.documentVersion
        }))
      };
    }

    // Files: each one stored once, named by its blob id.
    const blobIds = new Map<string, string>();
    const sourceBlobs = new Map<string, string>();
    async function storeSource(source: ProjectSource): Promise<string> {
      const { ref } = source;
      const key = `${source.kind}:${ref.checksumSha256}:${ref.logicalBytes}`;
      const known = sourceBlobs.get(key);
      if (known) return known;
      await check('file');
      const missing = () =>
        new ApiError(
          409,
          `Required rebuild data for "${source.name}" is unavailable, including in saved history. Try a device that opened this project, or restore a complete .openzcad backup.`,
          'E2EE_MIGRATION_FILE_MISSING'
        );
      let bytes =
        source.bytes ??
        (await deps.loadSource?.(ref.checksumSha256).catch(() => null));
      const matches = async (value: Uint8Array | null | undefined) =>
        value?.byteLength === ref.logicalBytes &&
        (await checksum(value)) === ref.checksumSha256;
      if (!(await matches(bytes))) {
        let body: Blob;
        try {
          body = await plaintext.download(source.artifactId, ref.logicalBytes);
        } catch (error) {
          if (
            statusOf(error) === 404 ||
            codeOf(error) === 'E2EE_MIGRATION_FILE_MISSING'
          )
            throw missing();
          throw error;
        }
        if (body.size !== ref.logicalBytes) throw missing();
        bytes = new Uint8Array(await body.arrayBuffer());
        if (!(await matches(bytes))) throw missing();
      }
      const blobId = await blobs.archive(projectId, {
        fileName:
          source.kind === 'mesh-payload'
            ? meshPayloadArchive(source.name).fileName
            : source.name,
        kind: source.kind,
        contentType: source.contentType,
        body: new Blob([new Uint8Array(bytes!)])
      });
      sourceBlobs.set(key, blobId);
      advance(ref.logicalBytes);
      return blobId;
    }
    async function storeFile(record: ArtifactRecord): Promise<string> {
      const known = blobIds.get(record.artifactId);
      if (known) return known;
      const body = await plaintext.download(record.artifactId);
      const blobId = await blobs.archive(projectId, {
        fileName: record.name,
        contentType: record.contentType,
        kind: record.kind,
        body
      });
      blobIds.set(record.artifactId, blobId);
      advance(body.size);
      return blobId;
    }
    async function encryptedDocument(
      document: ProjectDocument
    ): Promise<ProjectDocument> {
      const prepared = await prepareProjectSources(document, storeSource);
      for (const artifactId of importArtifactIds(prepared)) {
        if (references.get(projectId, artifactId)) continue;
        if (blobIds.has(artifactId)) continue;
        await check('file');
        const record =
          artifacts.get(artifactId) ?? (await plaintext.artifact(artifactId));
        if (!record) {
          throw new ApiError(
            409,
            'This project names a file the account no longer holds. Open it and import the file again.',
            'E2EE_MIGRATION_FILE_MISSING'
          );
        }
        await storeFile(record);
      }
      return withBlobIds(prepared, blobIds);
    }

    const info = (): ProjectInfoBody => ({ name: head.name, exports: [] });
    /**
     * The document as staged: the first one also creates the staged group
     * and project info, under which its files are stored first.
     */
    async function stagedDocument(
      plain: ProjectDocument
    ): Promise<ProjectDocument> {
      if (stagedVersion > 0) return encryptedDocument(plain);
      const created = await store.stageMigratedProject({
        document: plain,
        info: info(),
        prepare: encryptedDocument
      });
      stagedVersion = created.document.version;
      return created.document;
    }

    // Save states, oldest first (decision M9).
    let done = 0;
    for (const revision of revisions) {
      if (staged.has(revision.revisionId)) {
        done++;
        advance(revision.documentBytes, { revisionsDone: done });
        continue;
      }
      await check('revision');
      const snapshot = await plaintext.loadRevision(
        projectId,
        revision.revisionId
      );
      // Retention dropped it since the listing: the cutover no longer
      // asks for it either.
      if (!snapshot) continue;
      const document = await stagedDocument(snapshot);
      stagedVersion = (
        await store.saveRevision({
          projectId,
          reason: revision.reason,
          expectedVersion: stagedVersion,
          document: {
            ...withCheckpointVersions(document, {
              revisionId: revision.revisionId,
              version: stagedVersion + 1
            }),
            version: stagedVersion
          },
          savedRevisionId: revision.revisionId
        })
      ).version;
      revisionVersions.set(revision.revisionId, stagedVersion);
      staged.add(revision.revisionId);
      done++;
      advance(revision.documentBytes, { revisionsDone: done });
    }

    // The head, newer than the plaintext head it replaces.
    await check('head');
    report({ phase: 'head' });
    const document = await stagedDocument(head);
    const headVersion = Math.max(
      migration.sourceVersion + 1,
      stagedVersion + 1
    );
    await store.saveProjectDocument({
      projectId,
      expectedVersion: stagedVersion,
      document: { ...withCheckpointVersions(document), version: headVersion }
    });
    advance(documentBytes(head));

    // Project info: the name, the shelf picture and the archived exports.
    await check('info');
    report({ phase: 'details' });
    let thumbnail: ProjectInfoBody['thumbnail'];
    const thumbnailId = project.thumbnailArtifactId;
    if (thumbnailId) {
      const record =
        artifacts.get(thumbnailId) ?? (await plaintext.artifact(thumbnailId));
      if (record?.kind === 'thumbnail') {
        const blobId = await storeFile(record);
        thumbnail = references.get(projectId, blobId)?.reference;
      }
    }
    const entries: ProjectExportEntry[] = [];
    for (const record of exports) {
      await check('export');
      const blobId = await storeFile(record);
      const held = references.get(projectId, blobId);
      if (!held) throw new ApiError(500, 'The export was not stored.');
      entries.push({
        ref: held.reference,
        fileName: record.name,
        contentType: record.contentType,
        metadata: exportMetadata(
          {
            kind: record.kind,
            metadata: record.metadata,
            body: { size: record.bytes ?? held.reference.plaintextLength }
          } as never,
          record.createdAt
        )
      });
    }
    const body: ProjectInfoBody = {
      name: head.name,
      ...(thumbnail ? { thumbnail } : {}),
      exports: entries.slice(0, 100)
    };
    const written = await store.info.update(projectId, () => body);
    if (!written || written.name !== head.name) {
      throw new ApiError(
        409,
        'The project info could not be staged. Try again.'
      );
    }

    // Measurements and view state. A deployment without cloud measurement
    // sync keeps them on each device, and holds none to carry over.
    await check('measurements');
    const plainMeasurements = await plaintext
      .measurements(projectId)
      .catch((error: unknown) => {
        if (codeOf(error) === 'MEASUREMENT_SYNC_UNAVAILABLE') {
          return { revision: 0, record: null };
        }
        throw error;
      });
    if (plainMeasurements.record) {
      const encrypted = await measurements.loadProjectMeasurements(projectId);
      if (encrypted.revision === 0) {
        await measurements.saveProjectMeasurements({
          projectId,
          expectedRevision: 0,
          record: plainMeasurements.record
        });
      }
    }
    await check('view-state');
    const sessions = await plaintext.workspaceSessions(projectId);
    if (sessions.length) {
      const existing = new Set(
        (await viewStates.load(projectId)).map(
          (session) => `${session.sessionId} ${session.sequence}`
        )
      );
      for (const { updatedAt: _updatedAt, ...session } of sessions) {
        if (existing.has(`${session.sessionId} ${session.sequence}`)) continue;
        // Its document version stays the plaintext one it was taken at
        // (the account takes none newer while staging); the encrypted head
        // is newer, which a resume offer accepts.
        await viewStates.save(session);
      }
    }

    await check('checks');
    report({ phase: 'checking' });
    await requireCurrentDevices(projectId);
    const map = await store.revisionMap(projectId);
    const retained = (await plaintext.listRevisions(projectId)).revisions;
    const uncovered = retained.filter((r) => !map.has(r.revisionId));
    if (uncovered.length) {
      throw new ApiError(
        409,
        'Some save states could not be carried into the encrypted history. Nothing was changed; your project stays as it is.',
        E2EE_MIGRATION_CODES.revisionsIncomplete,
        { revisionIds: uncovered.map((r) => r.revisionId) }
      );
    }
  }

  /**
   * Starts the staging again unless its MLS group holds exactly members
   * the owner approved (with `complete`, all of them): someone in it whom
   * the owner did not approve, by the identity and role shown, or whom
   * this device cannot verify, could read what was staged.
   */
  async function requireStagedGroupApproved(
    invitations: InvitationContext,
    projectId: string,
    approved: ReadonlyMap<string, MigrationMemberApproval>,
    complete = false
  ): Promise<void> {
    const group = await stagedGroupMembers(invitations, projectId);
    if (!stagedGroupApproved(group, approved, complete)) {
      throw new RestartError(
        'unapproved-member',
        'The encrypted copy holds someone you did not approve; encryption starts again.'
      );
    }
  }

  /**
   * A device removed while this project was staged could read what was
   * staged, and versions it signed have no revocation cutoff here: start
   * again from the plaintext, which it never had the staged keys of.
   */
  async function requireCurrentDevices(projectId: string): Promise<void> {
    const { groups, documents } = staging();
    const userId = groups.account.userId;
    const listed = new Set(
      groups.account.list.devices.map((device) => device.deviceId)
    );
    const outsider = (deviceId: string) => !listed.has(deviceId);
    let since = 1;
    for (let page = 0; page < 64; page++) {
      const { log, more } = await documents.versions(projectId, since);
      for (const entry of log) {
        if (entry.signerUserId === userId && outsider(entry.signerDeviceId)) {
          throw new RestartError(
            'device-removed',
            'A device removed during encryption signed part of it.'
          );
        }
      }
      if (!more || !log.length) break;
      since = log.at(-1)!.documentVersion + 1;
    }
    const device = groups.device;
    if (!device) return;
    const status = await groups.sessions
      .status({ userId, deviceId: device.deviceId, projectId })
      .catch(() => null);
    for (const member of status?.members ?? []) {
      if (member.userId === userId && outsider(member.deviceId)) {
        throw new RestartError(
          'device-removed',
          'A device removed during encryption holds a key to it.'
        );
      }
    }
  }

  return {
    migrate,
    async cancel(projectId) {
      await abandonAll(projectId);
    }
  };
}
