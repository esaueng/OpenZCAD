/**
 * Encrypted document versions in the browser (ADR-024 Phase 4, encrypted
 * documents; roadmap L11). It implements the plaintext transport's shapes
 * (`createProject`, `saveProjectDocument`, `saveRevision`, `loadProject`,
 * `loadRevision`, `listRevisions`) for format-2 projects, so `api.ts` can
 * dispatch on the storage format and autosave needs no second code path.
 *
 * - **Write.** The browser validates the document as for any account write
 *   (`splitProjectStorageUpload`), encodes the document body with the
 *   signed map of retained revisions (`revisionVersionHashes`), encrypts it
 *   under a fresh version key, wraps that key under the group's current
 *   project key, binds the header to the epoch (`epochBinding`) and signs
 *   the envelope with this device's certified signing key (`ecdsaSign`, so
 *   a Keychain key signs natively). The project catches up or joins its MLS
 *   group first, so the version is written under the current key epoch.
 * - **Current head.** The version log from the pinned head up to the
 *   offered head must verify (`verifyVersionLog`: chain, rising versions
 *   and epochs, every signature, the pin present); the head's author must
 *   be a certified device of a member (this account, or since slice 5-2 a
 *   co-member: `verifyAuthoredEnvelope`, with revocation cutoffs) holding a
 *   leaf it certified in the head's epoch, whose user the MLS roles of that
 *   very epoch list as owner or editor (`epochRoles`);
 *   the epoch binding must match that epoch's authenticator. Only then is
 *   the head decrypted, validated and the pin moved forward.
 * - **Historical read.** A revision is opened only if the pinned head's
 *   signed body maps it to its hash (or it is the head), and never moves
 *   the pin.
 * - **Recovery read** (`recoverRevision`). A retained save state the
 *   trusted head's signed map no longer names (one dropped before PR
 *   #1997) is opened only when the signed log joins it, link by link, to
 *   the head this page or browser already verified, every link's author,
 *   editing role and epoch binding holding, and the decrypted document
 *   naming the requested revision. It reads and never writes: no head is
 *   read or installed and the pin never moves. Anything else is an
 *   `EncryptedRevisionRecoveryError` naming why.
 * - A fresh browser (no pin) warns when the head it is offered was signed
 *   well before the account's last recorded activity.
 * - **Content blobs** (slice 4-6). Imported sources, mesh payloads and
 *   reference images are encrypted blobs (`encryptedContentBlobs.ts`): a
 *   write's body carries the reference of every blob its document names and
 *   the header's `blobIds` are derived from that list; a verified read
 *   hands its body's references to this page's registry, so the source
 *   resolver and the next write can use them. A write the account refuses
 *   because it lost a blob the document names (409 `E2EE_BLOB_UNKNOWN`)
 *   stores the blob again from this device's copy (`restoreBlobs`) and is
 *   retried once.
 * - **Replaced envelopes** (slice 4-7). The project info (name, thumbnail,
 *   archived exports; `encryptedProjectInfo.ts`), measurements and view
 *   state (`replacedEnvelopes.ts`) are sealed and opened through this
 *   store's kit (`replaced`): under the current key epoch, bound to it and
 *   signed by this device; on the way back the signer must be a listed
 *   device of this account and the binding, kind, project and sequence must
 *   hold before the body is decoded.
 *
 * - **Copies, branches and adoption** (slice 4-8). `copyProject` stores a
 *   copy the page built from a verified source: its first version and
 *   project info carry the source's blob ids and keys (registered under the
 *   copy's id), and the account copies the blobs byte for byte, so no file
 *   is encrypted again. `createProject` with an adopted document creates
 *   it encrypted (decision D2); its device-only files follow as blobs.
 *
 * Files embedded in the document itself (the `stepText` and embedded-mesh
 * forms) are refused: the page references them before a device project or a
 * save state becomes part of an encrypted project (`embeddedImports.ts`).
 */
import { rememberLiveOrigin } from '../liveRevisionStatus';
import {
  AuthorshipError,
  E2eeError,
  ShareLinkError,
  authorCutoffKey,
  EnvelopeKey,
  VersionLogError,
  MAX_VERSION_LOG_BYTES,
  MAX_VERSION_LOG_RECORDS,
  checkBlobReferences,
  encodeProjectInfoBody,
  encryptProjectEnvelope,
  epochBinding,
  fromBase64Url,
  fromHex,
  parseEnvelope,
  signProjectEnvelope,
  shareLinkSetCommitment,
  toBase64Url,
  toHex,
  unwrapKey,
  verifyAuthoredEnvelope,
  verifyAuthoredLogRecord,
  verifyProjectEnvelopeSignature,
  verifyVersionLog,
  versionHash,
  projectStateCode as computeProjectStateCode,
  wrapKey,
  type BodyEnvelopeHeader,
  type EncryptedDocumentBody,
  type ProjectEnvelopeHeader,
  type ProjectEnvelopeHeaderInit,
  type ProjectInfoBody,
  type ShareLinkSet,
  type VerifiedAuthor,
  type VerifiedShareLinkSet,
  type VerifiedDeviceList,
  type VersionCutoff,
  type VersionLogRecord
} from '@openzcad/crypto';
import {
  MAX_CLOUD_PROJECT_DOCUMENT_BYTES,
  PROJECT_STORAGE_FORMAT_E2EE_V1,
  type CreateProjectRequest,
  type CreateProjectResponse,
  type E2eeAdoption,
  type E2eeCopyFrom,
  type E2eeCreateProjectResponse,
  type E2eeVersionUpload,
  type E2eeProjectEnvelopeRecord,
  type E2eeProjectEnvelopeUpload,
  type E2eeProjectState,
  type E2eeReplacedEnvelopeKind,
  type E2eeRevisionsResponse,
  type E2eeStoredVersion,
  type E2eeVersionLogEntry,
  type ListRevisionsResponse,
  type ProjectDocument,
  type ProjectSummary,
  type SaveProjectDocumentRequest,
  type SaveProjectDocumentResponse,
  type SaveRevisionRequest,
  type UserId
} from '@openzcad/shared';
import {
  UnstorableDocumentError,
  assertStorableDocument,
  createProjectDocument,
  createSavedRevision,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  assertPersistableDocument,
  importArtifactIds,
  prepareInitialProjectDocument,
  splitProjectStorageUpload
} from '@openzcad/persistence';
import { ApiError, PROJECT_DOCUMENT_UNAVAILABLE_CODE } from '../api';
import {
  decodeProjectEnvelopeJob,
  sealDocumentJob,
  type ProjectEnvelopeDecodeJob,
  type ProjectEnvelopeDecodeResult,
  type SealDocumentJob,
  type SealDocumentResult
} from './decodeJobs';
import { E2eeApiError } from './e2eeApi';
import {
  pageBlobReferences,
  type BlobReferenceRegistry
} from './blobReferences';
import {
  E2EE_BLOB_KEY_MISSING_MESSAGE,
  documentBlobReferences,
  rememberDocumentBlobs
} from './encryptedContentBlobs';
import {
  createEncryptedDocumentsApi,
  type EncryptedDocumentsApi
} from './encryptedDocumentsApi';
import type { CertifyingDevice } from './mls/certify';
import type { MlsProjectRef } from './mls/projectSessions';
import {
  createProjectGroup,
  epochAuthenticatorForEpoch,
  epochRoles,
  epochAuthority,
  forgetEpochRoles,
  groupBaseForKeyEpoch,
  joinProjectGroup,
  joinProjectByWelcome,
  memberRevocationCutoffs,
  pendingMemberRotation,
  projectDeviceLists,
  projectRevocationCutoffs,
  projectKeyForEpoch,
  ProjectGroupError,
  type ProjectCutoff,
  type ProjectGroupContext
} from './projectGroups';
import { projectOwnerOf, verifyHeadShareLinks } from './shareLinkSet';
import { forgetProjectKeys } from './unlockedProjectKeys';
import { ProjectAuthorityError, pinnedProjectOwner } from './projectAuthority';
import { rememberKnownProjectOwner } from './knownProjectOwners';
import { projectAuthorityStore } from './projectAuthorityStore';
import {
  versionPins,
  type ProjectVersionPin,
  type VersionPinStore
} from './versionPins';
import {
  createProjectInfoAccess,
  projectInfoReferences,
  type ProjectInfoAccess
} from './encryptedProjectInfo';
import type {
  OpenedReplaced,
  ReplacedEnvelopeKit,
  SealedReplaced
} from './replacedEnvelopes';

// --- Context ---------------------------------------------------------------

/** Decrypts and decodes one project envelope (the decode worker in a page). */
export type EnvelopeOpener = (
  job: Omit<ProjectEnvelopeDecodeJob, 'type'>
) => Promise<ProjectEnvelopeDecodeResult>;

/** Encodes and encrypts a document version (the decode worker in a page). */
export type DocumentSealer = (
  job: Omit<SealDocumentJob, 'type'>
) => Promise<SealDocumentResult>;

export type EncryptedProjectWarning = {
  readonly kind: 'stale-head';
  readonly projectId: string;
  /** The head's signed timestamp, Unix ms. */
  readonly signedAt: number;
  /** The account's last recorded activity, Unix ms (plaintext, a hint). */
  readonly updatedAt: number;
};

export interface EncryptedProjectContext {
  /** The account's groups, keys and this device (null: read-only, D4). */
  readonly groups: ProjectGroupContext;
  readonly api?: EncryptedDocumentsApi;
  readonly pins?: VersionPinStore;
  /** Defaults to decoding in-line; pages pass the decode worker. */
  readonly open?: EnvelopeOpener;
  /** Defaults to encrypting in-line; pages pass the decode worker. */
  readonly seal?: DocumentSealer;
  /**
   * This project's cutoffs for revoked devices, keyed by
   * `authorCutoffKey`. By default they come from the identity-signed
   * revocation cutoffs the groups context verifies (slice 4-10); a revoked
   * device without one has its versions refused (`revoked-without-cutoff`).
   */
  readonly cutoffs?: (
    projectId: string
  ) => Promise<ReadonlyMap<string, VersionCutoff>>;
  readonly now?: () => number;
  readonly onWarning?: (warning: EncryptedProjectWarning) => void;
  /** Content blob references; defaults to this page's registry. */
  readonly blobReferences?: BlobReferenceRegistry;
  /**
   * Runs on every verified document a load or a historical read returns,
   * after its blob references are registered: a page fetches the sources
   * its geometry workers will ask for. Best-effort: a source that cannot be
   * fetched now is reported where it is needed, as for any other source.
   */
  readonly onDocument?: (
    projectId: string,
    document: ProjectDocument
  ) => Promise<void>;
  /**
   * Stores again, from this device's copy, blobs a document names that the
   * account lost or collected (409 `E2EE_BLOB_UNKNOWN`); the write is then
   * retried once with the new references.
   */
  readonly restoreBlobs?: (
    projectId: string,
    blobIds: readonly string[]
  ) => Promise<void>;
  /**
   * Told after this page wrote a document version (slice 5-10): an editor's
   * page republishes the snapshot of every active share link. Best effort;
   * a throw is ignored.
   */
  readonly onVersionWritten?: (
    projectId: string,
    head: EncryptedShareHead
  ) => void | Promise<void>;
}

/** How far a fresh browser lets a head's signature trail account activity. */
export const STALE_HEAD_WARNING_MS = 10 * 60 * 1000;
const SCHEMA_VERSION = 1;
/** The most log records one head read follows (judgment). */
const MAX_LOG_RECORDS = 64 * 1024;

export type EncryptedIntegrityReason =
  /** The account showed an older head than this browser already accepted. */
  | 'rollback'
  /** The history does not contain this browser's pin, or splits. */
  | 'fork'
  /** A signature, an author or a revoked device's cutoff did not hold. */
  | 'author'
  /** The author held no editing leaf in the version's epoch. */
  | 'authority'
  /** The version's epoch or its binding is wrong. */
  | 'epoch'
  /** The envelope or its document does not match what was asked for. */
  | 'content'
  /** A revision is not part of the pinned history. */
  | 'history'
  /**
   * The head's share-link set did not hold (slice 5-10): an entry not
   * signed by the owner, a revoked link listed as active, a dropped
   * tombstone or an editor's change.
   */
  | 'share-links';

/**
 * A version that did not verify. It reads as an unreadable account copy
 * (503 `PROJECT_DOCUMENT_UNAVAILABLE`): the device copy stays open and
 * autosave waits for an explicit retry rather than writing over either.
 */
export class EncryptedProjectIntegrityError extends ApiError {
  constructor(
    readonly reason: EncryptedIntegrityReason,
    message: string
  ) {
    super(503, message, PROJECT_DOCUMENT_UNAVAILABLE_CODE, {
      e2eeIntegrity: reason
    });
    this.name = 'EncryptedProjectIntegrityError';
  }
}

/** Why a recovery read refused a save state (`recoverRevision`). */
export type EncryptedRevisionRecoveryReason =
  /**
   * The account no longer keeps the save state, or no longer keeps the
   * signed history that joins it to the trusted head.
   */
  | 'pruned'
  /** The signed history from the save state does not join the trusted head. */
  | 'broken-chain'
  /** A link's signature, author device, editing role or epoch binding failed. */
  | 'credential'
  /** What decrypted is not the save state that was asked for. */
  | 'revision-mismatch'
  /** This browser has verified no head of the project to check against. */
  | 'no-trusted-head';

export const E2EE_REVISION_UNRECOVERABLE_CODE = 'E2EE_REVISION_UNRECOVERABLE';

/**
 * A recovery read's typed refusal. Nothing was opened, and nothing of the
 * project, its head or this browser's pin changed. It carries no
 * `e2eeIntegrity` detail: a save state that cannot be proven says nothing
 * against the current head, so the encryption indicator stays as it was.
 */
export class EncryptedRevisionRecoveryError extends ApiError {
  constructor(
    readonly reason: EncryptedRevisionRecoveryReason,
    message: string
  ) {
    super(
      reason === 'pruned' ? 404 : 409,
      message,
      E2EE_REVISION_UNRECOVERABLE_CODE,
      { e2eeRecovery: reason }
    );
    this.name = 'EncryptedRevisionRecoveryError';
  }
}

/** This device holds no key session, or only reads (decision D4). */
export const E2EE_KEYS_LOCKED_CODE = 'E2EE_KEYS_LOCKED';
export const E2EE_READ_ONLY_DEVICE_CODE = 'E2EE_READ_ONLY_DEVICE';
/**
 * Imports whose file is embedded in the document (the `stepText` and
 * embedded-mesh forms the plaintext path splits into storage assets) have no
 * encrypted form; reference-form imports are content blobs. A device project
 * and a restored save state are converted before they get here. What is left
 * is an import made while the browser refused to store its file apart, and a
 * device copy kept over the account's after the project was encrypted.
 */
export const E2EE_CONTENT_UNAVAILABLE_MESSAGE =
  'An imported file in this project could not be stored separately, so your encrypted account cannot save it. Import the file again, or keep this project on this device.';

/** What this page remembers of a project's accepted head. */
interface HeadState {
  readonly stateCode: string | null;
  readonly version: number;
  readonly hash: string;
  readonly keyEpoch: number;
  readonly revisionHashes: Map<string, Uint8Array>;
  readonly document: ProjectDocument;
  /** The verified share-link set its body carries (slice 5-10). */
  readonly shareLinks: VerifiedShareLinkSet | null;
  infoName: string | null;
  infoSequence: number;
}

/** A verified head with its share-link set (slice 5-10). */
export interface EncryptedShareHead {
  readonly version: number;
  readonly hash: string;
  readonly keyEpoch: number;
  readonly document: ProjectDocument;
  readonly shareLinks: VerifiedShareLinkSet | null;
}

/**
 * The owner's change of a project's active link set (slice 5-10): given the
 * head's verified set and the key epoch the version is written in, the new
 * signed set.
 */
export type ShareLinkSetChange = (
  current: VerifiedShareLinkSet | null,
  keyEpoch: number
) => Promise<ShareLinkSet>;

/** A copy or branch the page built from a verified source (slice 4-8). */
export interface EncryptedCopyRequest {
  readonly sourceProjectId: string;
  /** The copy: its own `proj_` id, carrying the source's blob ids. */
  readonly document: ProjectDocument;
  /** A branch: the source's named save it starts from. */
  readonly revisionId?: string;
}

export interface EncryptedProjectStore {
  /** Full comparison code of this page's verified current head, if available. */
  stateCode?(projectId: string): string | null;
  createProject(request: CreateProjectRequest): Promise<CreateProjectResponse>;
  /** Stores a copy or branch of an encrypted project (slice 4-8). */
  copyProject(request: EncryptedCopyRequest): Promise<CreateProjectResponse>;
  saveProjectDocument(
    payload: SaveProjectDocumentRequest
  ): Promise<SaveProjectDocumentResponse>;
  saveRevision(payload: SaveRevisionRequest): Promise<ProjectDocument>;
  loadProject(projectId: string): Promise<ProjectDocument>;
  loadRevision(
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument | null>;
  /**
   * A retained save state the trusted head's signed map does not name,
   * proven instead by the signed log joining it to that head (ADR-024,
   * historical read). Read only: it never reads or installs a head, writes
   * nothing and never moves the pin. Refusals are
   * `EncryptedRevisionRecoveryError`s.
   */
  recoverRevision?(
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument>;
  listRevisions(projectId: string): Promise<ListRevisionsResponse>;
  /** The decrypted name of a project-info envelope, or null if it fails. */
  projectName(record: E2eeProjectEnvelopeRecord): Promise<string | null>;
  /** The project info: name, thumbnail and archived exports (4-7). */
  readonly info: ProjectInfoAccess;
  /** Seals and opens replaced envelopes: project info, measurements, view state. */
  readonly replaced: ReplacedEnvelopeKit;
  /** What the live room's codec uses (slice 4-9, `encryptedRoomCodec.ts`). */
  roomAccess(): EncryptedRoomAccess;
  /** The verified current head and its share-link set (slice 5-10). */
  shareHead(projectId: string): Promise<EncryptedShareHead>;
  /**
   * Writes one version on the current head that changes only the active
   * share-link set (slice 5-10; the owner creates or revokes a link). A
   * page save that still names the head it replaced lands on top of it.
   */
  writeShareLinks(
    projectId: string,
    change: ShareLinkSetChange
  ): Promise<EncryptedShareHead>;
  /**
   * Stages a plaintext project's first encrypted version beside its
   * plaintext (ADR-024 Phase 7, slice 7-2): the MLS group, the version and
   * the project info, each through its own route, as the migration lease
   * requires. The fetcher this store was built with carries the lease.
   */
  stageMigratedProject(
    request: StageMigratedProjectRequest
  ): Promise<CreateProjectResponse>;
  /**
   * The verified head's signed map of retained save states: revision id to
   * lowercase hex version hash. A staged migration's journal (slice 7-2).
   */
  revisionMap(projectId: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Forgets what this browser accepted of a staged migration the account
   * dropped (slice 7-2): its head, pins and cached project keys. The
   * project is still plaintext; the next staging starts from nothing.
   */
  forgetStagedProject(projectId: string): Promise<void>;
}

/** The first staged version of a migrated project and its project info. */
export interface StageMigratedProjectRequest {
  readonly document: ProjectDocument;
  readonly info: ProjectInfoBody;
  /**
   * Runs once the staged group exists, before the first version is
   * sealed: the files the document names become content blobs, which need
   * the group's dedupe secret, and the document names their blob ids.
   */
  readonly prepare?: (document: ProjectDocument) => Promise<ProjectDocument>;
}

/** A head this page accepted: what a room version is sealed on. */
export interface EncryptedRoomHeadState {
  readonly version: number;
  readonly hash: string;
  readonly keyEpoch: number;
  readonly revisionHashes: ReadonlyMap<string, Uint8Array>;
  readonly document: ProjectDocument;
  /** Its share-link set, carried by a version sealed on it (slice 5-10). */
  readonly shareLinks?: VerifiedShareLinkSet | null;
}

/** A document version sealed for the room, not yet acknowledged. */
export interface EncryptedRoomSealed {
  readonly envelope: Uint8Array;
  readonly hash: string;
  readonly keyEpoch: number;
  readonly version: number;
  /** As stored: validated, split, at `version`. */
  readonly document: ProjectDocument;
  readonly signature: string;
  readonly wrappedVersionKey: string;
  readonly signerDeviceId: string;
}

/**
 * The store's encrypt/sign and decrypt/verify paths, for the live room.
 * Every head the room relays is read as a current head (pin moves); a
 * version the room accepts moves the pin from the head it was sealed on.
 */
export interface EncryptedRoomAccess {
  currentHead(projectId: string): EncryptedRoomHeadState | null;
  /** Seals `document` on `base`, under the group's current epoch. */
  seal(
    projectId: string,
    document: ProjectDocument,
    base: EncryptedRoomHeadState
  ): Promise<EncryptedRoomSealed>;
  openHead(
    projectId: string,
    record: E2eeStoredVersion,
    envelope: Uint8Array | null
  ): Promise<EncryptedRoomHeadState>;
  accepted(
    projectId: string,
    sealed: EncryptedRoomSealed,
    base: EncryptedRoomHeadState,
    record: E2eeStoredVersion
  ): Promise<EncryptedRoomHeadState>;
  /** Processes the group's newer Commits (or rejoins). */
  catchUp(projectId: string): Promise<void>;
  /**
   * Stores again, from this device's copy, blobs the account lost or
   * collected (the room's `blob-unknown`, slice 5-6), as an account save
   * does on 409 `E2EE_BLOB_UNKNOWN`. Rejects when this page cannot.
   */
  restoreBlobs(projectId: string, blobIds: readonly string[]): Promise<void>;
}

const b64 = toBase64Url;
const bytes = (text: string) => fromBase64Url(text);
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

function signingKeyOf(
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

/**
 * Version cutoffs from the verified revocation cutoffs: a revoked device's
 * versions are accepted only below its cutoff key epoch and, when the
 * revoking browser named one, up to its cutoff head.
 */
async function groupCutoffs(
  groups: ProjectGroupContext,
  projectId: string,
  deviceLists?: readonly VerifiedDeviceList[]
): Promise<ReadonlyMap<string, VersionCutoff>> {
  const out = new Map<string, VersionCutoff>();
  const add = (userId: string, cutoffs: ReadonlyMap<string, ProjectCutoff>) => {
    for (const [deviceId, cutoff] of cutoffs) {
      out.set(authorCutoffKey(userId, deviceId), {
        keyEpoch: cutoff.keyEpoch,
        ...(cutoff.head
          ? {
              documentVersion: cutoff.head.documentVersion,
              versionHash: cutoff.head.versionHash
            }
          : {})
      });
    }
  };
  if (groups.account.list.revoked.some((r) => r.kind === 'device')) {
    add(
      groups.account.userId,
      await projectRevocationCutoffs(groups, projectId)
    );
  }
  // Co-members' removed devices (slice 5-2), from their own statements.
  if (groups.members) {
    for (const [memberId, cutoffs] of await memberRevocationCutoffs(
      groups,
      projectId,
      deviceLists
    )) {
      add(memberId, cutoffs);
    }
  }
  return out;
}

/** Group and key-store refusals become ApiErrors the sync paths understand. */
function asApiError(error: unknown): unknown {
  // Issue #1704: an owner identity the account no longer continues, or an
  // authority record the account dropped. Still an integrity refusal; its
  // own words carry the way forward.
  if (
    (error instanceof ProjectGroupError &&
      error.code === 'archive-invalid' &&
      error.detail !== undefined) ||
    (error instanceof ProjectAuthorityError &&
      (error.code === 'identity-discontinued' ||
        error.code === 'authority-withdrawn'))
  )
    return new EncryptedProjectIntegrityError('authority', error.message);
  if (error instanceof ProjectGroupError && error.code === 'archive-invalid')
    return new EncryptedProjectIntegrityError(
      'authority',
      `This project’s history did not pass membership verification (${error.message}).`
    );
  if (error instanceof ApiError || !(error instanceof E2eeApiError)) {
    return error;
  }
  return new ApiError(error.status, error.message, error.code, {
    ...((error as { body?: Record<string, unknown> }).body ?? {})
  });
}

const integrity = (reason: EncryptedIntegrityReason, message: string) =>
  new EncryptedProjectIntegrityError(reason, message);

/** A concurrent owner refresh may prune a cursor between log pages. */
class VersionHistoryPageChanged extends Error {}

const retryableHistory = (error: unknown): error is Error =>
  error instanceof VersionHistoryPageChanged ||
  (error instanceof EncryptedProjectIntegrityError &&
    (error.reason === 'fork' || error.reason === 'share-links'));

function logFailure(error: VersionLogError): EncryptedProjectIntegrityError {
  switch (error.reason) {
    case 'pinned-missing':
    case 'empty':
      return integrity(
        'fork',
        'The account showed this browser a version history that does not contain the version it last saw. It may be rolled back or split; your work stays on this device.'
      );
    case 'signer-unknown':
    case 'signature-invalid':
      return integrity(
        'author',
        `A version in this project's history is not signed by one of your devices (${error.message}).`
      );
    case 'epoch-decreased':
      return integrity(
        'epoch',
        'A version in this project’s history was written under an older key epoch than the one before it.'
      );
    default:
      return integrity(
        'fork',
        `This project’s version history does not hold together (${error.message}).`
      );
  }
}

/** A recovery read's refusal for what a verification step threw. */
function recoveryRefusal(error: unknown): unknown {
  // A log record or envelope that does not even decode.
  if (error instanceof E2eeError) {
    return new EncryptedRevisionRecoveryError(
      'broken-chain',
      `This save state’s signed history does not decode (${error.message}).`
    );
  }
  // Anything else (a recovery refusal already, a missing key, offline)
  // stays as it is.
  if (!(error instanceof EncryptedProjectIntegrityError)) return error;
  switch (error.reason) {
    case 'author':
    case 'authority':
    case 'epoch':
      return new EncryptedRevisionRecoveryError('credential', error.message);
    case 'content':
    case 'history':
      return new EncryptedRevisionRecoveryError(
        'revision-mismatch',
        error.message
      );
    default:
      return new EncryptedRevisionRecoveryError('broken-chain', error.message);
  }
}

function recordOf(entry: E2eeVersionLogEntry): VersionLogRecord {
  return {
    prefix: bytes(entry.prefix),
    versionHash: fromHex(entry.versionHash),
    signature: bytes(entry.signature)
  };
}

/** The blob ids a refused write names, or every one the version named. */
function unknownBlobsOf(
  error: ApiError,
  sealed: { envelope: Uint8Array }
): readonly string[] {
  const listed = error.details?.blobIds;
  if (
    Array.isArray(listed) &&
    listed.length > 0 &&
    listed.every((id) => typeof id === 'string')
  ) {
    return listed;
  }
  const { header } = parseEnvelope(sealed.envelope);
  return header.class === 'project' ? header.blobIds : [];
}

function inlineOpener(): EnvelopeOpener {
  return (job) =>
    decodeProjectEnvelopeJob({ type: 'project-envelope', ...job });
}

// --- Store -----------------------------------------------------------------

/** Saves this page recognizes when they come back (judgment). */
const MAX_SEALED_HERE = 64;

export function createEncryptedProjectStore(
  ctx: EncryptedProjectContext
): EncryptedProjectStore {
  const groups = ctx.groups;
  const userId = groups.account.userId;
  const api = ctx.api ?? createEncryptedDocumentsApi();
  const pins = ctx.pins ?? versionPins();
  const open = ctx.open ?? inlineOpener();
  const seal: DocumentSealer =
    ctx.seal ?? ((job) => sealDocumentJob({ type: 'seal-document', ...job }));
  const now = ctx.now ?? Date.now;
  const heads = new Map<string, HeadState>();
  // The room can relay this page's save before its HTTP response arrives, or
  // after a later save. Only an exact envelope sealed here is its own echo.
  const sealedHere = new Set<string>();
  function rememberSealed(hash: string): void {
    sealedHere.add(hash);
    if (sealedHere.size > MAX_SEALED_HERE)
      sealedHere.delete(sealedHere.values().next().value!);
  }
  /** A completed older request cannot replace a newer verified local head. */
  function installHead(
    projectId: string,
    state: HeadState,
    signer = userId
  ): HeadState {
    const current = heads.get(projectId);
    if (current && current.version > state.version) return current;
    if (
      current &&
      current.version === state.version &&
      current.hash !== state.hash
    )
      throw integrity(
        'fork',
        'Two different verified heads claim the same project version.'
      );
    rememberLiveOrigin(state.document, signer, sealedHere.has(state.hash));
    heads.set(projectId, state);
    return state;
  }
  /**
   * Versions this page wrote that changed only the share-link set (slice
   * 5-10), from the head the page's document named to the one they left:
   * a save naming any of them lands on the newest.
   */
  const linkOnly = new Map<string, { from: number; to: number }>();
  const authenticators = new Map<string, Uint8Array>();
  const blobReferences = ctx.blobReferences ?? pageBlobReferences;

  /** The page's sources for a verified document, never failing its read. */
  async function opened(
    projectId: string,
    document: ProjectDocument
  ): Promise<ProjectDocument> {
    try {
      await ctx.onDocument?.(projectId, document);
    } catch {
      // A source that cannot be fetched now is reported where it is needed.
    }
    return document;
  }

  const list = () => groups.account.list;
  const cutoffsFor = async (
    projectId: string,
    deviceLists?: readonly VerifiedDeviceList[]
  ) =>
    ctx.cutoffs
      ? await ctx.cutoffs(projectId)
      : await groupCutoffs(groups, projectId, deviceLists);

  function writableDevice(): CertifyingDevice {
    const device = groups.device;
    if (
      !device ||
      device.userId !== userId ||
      !list().devices.some((d) => d.deviceId === device.deviceId)
    ) {
      throw new ApiError(
        403,
        'This device can read your encrypted projects but cannot save them. Save from a device listed in Settings › Encryption.',
        E2EE_READ_ONLY_DEVICE_CODE
      );
    }
    return device;
  }

  const refOf = (
    device: CertifyingDevice,
    projectId: string
  ): MlsProjectRef => ({
    userId,
    deviceId: device.deviceId,
    projectId
  });

  async function authenticatorOf(
    projectId: string,
    keyEpoch: number,
    deviceLists?: readonly VerifiedDeviceList[]
  ) {
    const id = `${projectId} ${keyEpoch}`;
    const cached = authenticators.get(id);
    if (cached) return cached;
    const authenticator = await epochAuthenticatorForEpoch(
      groups,
      projectId,
      keyEpoch,
      deviceLists
    );
    authenticators.set(id, authenticator);
    return authenticator;
  }

  /** The epoch binding a header must carry for its key epoch. */
  async function requireBinding(
    header: ProjectEnvelopeHeader,
    deviceLists?: readonly VerifiedDeviceList[]
  ) {
    let expected: Uint8Array;
    try {
      expected = await epochBinding(
        header.projectId,
        header.keyEpoch,
        await authenticatorOf(header.projectId, header.keyEpoch, deviceLists)
      );
    } catch {
      throw integrity(
        'epoch',
        `This project has no verifiable key epoch ${header.keyEpoch}.`
      );
    }
    if (!sameBytes(expected, header.epochBindingHash)) {
      throw integrity(
        'epoch',
        'A version is not bound to the key epoch it names.'
      );
    }
  }

  /**
   * The author's device held a leaf it certified, with an editing role, in
   * the version's epoch. The role is the one the group's MLS roles gave the
   * author in that very epoch (slice 5-2: `epochRoles`, from the epoch's
   * archived record or this device's own session), so a demoted editor's
   * earlier versions keep verifying, and a viewer's, or one by an author
   * the roles do not list at all, never do.
   */
  async function requireAuthority(
    projectId: string,
    author: VerifiedAuthor,
    deviceLists?: readonly VerifiedDeviceList[]
  ): Promise<void> {
    const refuse = (): never => {
      throw integrity(
        'authority',
        `Device ${author.deviceId} held no editing leaf in this project when it signed version ${author.header.documentVersion}.`
      );
    };
    if (
      !(await heldEditingLeaf(
        projectId,
        author.userId,
        author.deviceId,
        author.header.keyEpoch,
        false,
        deviceLists
      ))
    )
      refuse();
  }

  async function heldEditingLeaf(
    projectId: string,
    authorId: string,
    deviceId: string,
    keyEpoch: number,
    readOnly = false,
    deviceLists?: readonly VerifiedDeviceList[]
  ): Promise<boolean> {
    const authority = await epochAuthority(
      groups,
      projectId,
      keyEpoch,
      undefined,
      deviceLists
    ).catch((error: unknown) => {
      if (
        error instanceof ProjectGroupError &&
        error.code === 'archive-invalid'
      )
        return null;
      throw error;
    });
    return editingMember(authority, authorId, deviceId, readOnly);
  }

  function editingMember(
    authority: Awaited<ReturnType<typeof epochAuthority>> | null,
    authorId: string,
    deviceId: string,
    readOnly = false
  ): boolean {
    const role = authority?.roles.users.find(
      (entry) => entry.userId === authorId
    );
    return (
      !!authority &&
      !!role &&
      (readOnly || role.role === 'owner' || role.role === 'editor') &&
      role.since <= authority.epoch &&
      authority.members.some(
        (member) => member.userId === authorId && member.deviceId === deviceId
      )
    );
  }

  /**
   * Whether `authorId` held the owner or editor role in `keyEpoch` (MLS
   * epoch `epoch` of its group), by the roles of that epoch. An epoch whose
   * key this account does not hold yet (no device of it has processed that
   * epoch, slice 5-3b) is that error, not a missing role: the roles are in
   * the epoch's key archive.
   */
  async function heldEditingRole(
    projectId: string,
    authorId: string,
    keyEpoch: number,
    epoch: number
  ): Promise<boolean> {
    const roles = await epochRoles(groups, projectId, keyEpoch).catch(
      (error: unknown) => {
        if (
          error instanceof ProjectGroupError &&
          error.code === 'archive-invalid'
        )
          return null;
        throw error;
      }
    );
    const role = roles?.users.find((r) => r.userId === authorId);
    return (
      !!role &&
      (role.role === 'owner' || role.role === 'editor') &&
      role.since <= epoch
    );
  }

  type AuthorshipInputs = {
    deviceLists: VerifiedDeviceList[];
    cutoffs: Awaited<ReturnType<typeof cutoffsFor>>;
  };

  async function authorshipInputs(
    projectId: string
  ): Promise<AuthorshipInputs> {
    const deviceLists = await projectDeviceLists(groups, projectId);
    // A removal can land between directory reads. Cutoffs must verify
    // against the same lists used to decide whether a signer is live.
    const cutoffs = await cutoffsFor(projectId, deviceLists);
    // The rest of this one read uses the same verified directory. A later
    // read starts here again, including after a contact/device removal.
    return { deviceLists, cutoffs };
  }

  async function authorOf(
    projectId: string,
    envelope: Uint8Array,
    signature: Uint8Array,
    inputs?: AuthorshipInputs
  ): Promise<VerifiedAuthor & { readonly identityKeyHash: Uint8Array }> {
    try {
      const { deviceLists, cutoffs } =
        inputs ?? (await authorshipInputs(projectId));
      const identities = new Map(
        deviceLists.map((list) => [
          list.userId,
          new Uint8Array(list.identityKeyHash)
        ])
      );
      const author = await verifyAuthoredEnvelope(envelope, signature, {
        deviceLists,
        cutoffs
      });
      return {
        ...author,
        identityKeyHash: identities.get(author.userId)!
      };
    } catch (error) {
      if (error instanceof AuthorshipError) {
        throw integrity(
          'author',
          error.reason === 'outside-cutoff'
            ? 'A version was signed by a removed device after it was removed.'
            : `A version is not signed by a member’s device (${error.reason}).`
        );
      }
      throw error;
    }
  }

  /** Every log record from the pin (or the head alone) up to the head. */
  async function collectLog(
    projectId: string,
    first: readonly E2eeVersionLogEntry[],
    more: boolean,
    head: Pick<E2eeVersionLogEntry, 'documentVersion' | 'versionHash'>
  ): Promise<E2eeVersionLogEntry[]> {
    const entries = [...first];
    while (more) {
      const last = entries.at(-1);
      if (!last || entries.length > MAX_LOG_RECORDS) {
        throw integrity(
          'fork',
          'This project’s version history is too long to check here.'
        );
      }
      const page = await api.versions(
        projectId,
        last.documentVersion,
        head.documentVersion
      );
      if (page.log[0]?.versionHash !== last.versionHash) {
        throw new VersionHistoryPageChanged(
          'The account’s version history pages do not join.'
        );
      }
      entries.push(...page.log.slice(1));
      more = page.more && page.log.length > 1;
    }
    const last = entries.at(-1);
    if (
      !last ||
      last.documentVersion !== head.documentVersion ||
      last.versionHash !== head.versionHash
    ) {
      throw integrity(
        'fork',
        'The account’s version history does not end at the head it offered.'
      );
    }
    return entries;
  }

  /**
   * `verifyVersionLog` from the pin, in overlapping windows of at most
   * 4,096 records and 64 MiB of prefix/hash bytes, each signature resolved
   * through `verifyAuthoredLogRecord`. The overlap authenticates each join.
   */
  async function verifyLog(
    projectId: string,
    pinHash: string | null,
    entries: readonly E2eeVersionLogEntry[],
    options: {
      /** Check the share-link history (a current-head read). */
      readonly shareLinks?: boolean;
      /** Also check every record's epoch binding (a recovery read). */
      readonly bindings?: boolean;
      /** How a chain refusal reads, given the window's first index. */
      readonly logFailure?: (error: VersionLogError, offset: number) => Error;
    } = {}
  ): Promise<AuthorshipInputs> {
    // One current snapshot for this log and its head. Never retained across
    // reads: a later read must observe device removals and contact changes.
    const { deviceLists: lists, cutoffs } = await authorshipInputs(projectId);
    const verifiedEpochs = new Map<number, ReturnType<typeof epochAuthority>>();
    const authorityFor = (epoch: number) => {
      let proof = verifiedEpochs.get(epoch);
      if (!proof) {
        proof = epochAuthority(groups, projectId, epoch, undefined, lists);
        verifiedEpochs.set(epoch, proof);
      }
      return proof;
    };
    let pinned = pinHash;
    let unauthorized: number | null = null;
    let missingKey: ProjectGroupError | null = null;
    const shareHistory = new Map<
      string,
      {
        header: ProjectEnvelopeHeader;
        owner: boolean;
      }
    >();
    for (let start = 0; ;) {
      let end = start;
      let total = 0;
      const records: VersionLogRecord[] = [];
      while (end < entries.length && records.length < MAX_VERSION_LOG_RECORDS) {
        const record = recordOf(entries[end]!);
        const size = record.prefix.length + record.versionHash.length;
        if (records.length > 0 && total + size > MAX_VERSION_LOG_BYTES) break;
        records.push(record);
        total += size;
        end++;
      }
      const window = entries.slice(start, end);
      let authorship: AuthorshipError | null = null;
      try {
        const verified = await verifyVersionLog(records, {
          ...(pinned ? { pinnedVersionHash: fromHex(pinned) } : {}),
          projectId,
          resolveSigningKey: async ({ index, record, header }) => {
            const entry = window[index]!;
            if (
              header.kind !== 'document' ||
              header.documentVersion !== entry.documentVersion ||
              header.keyEpoch !== entry.keyEpoch
            ) {
              return null;
            }
            try {
              const author = await verifyAuthoredLogRecord(record, {
                deviceLists: lists,
                cutoffs
              });
              if (
                (entry.signerUserId !== null &&
                  author.userId !== entry.signerUserId) ||
                author.deviceId !== entry.signerDeviceId
              ) {
                return null;
              }
              // Every logged version's author held an editing role in its
              // own epoch (slice 5-2).
              const authority = await authorityFor(header.keyEpoch);
              if (!editingMember(authority, author.userId, author.deviceId)) {
                unauthorized = entry.documentVersion;
                return null;
              }
              if (options.bindings) await requireBinding(header, lists);
              const authorList = lists.find((l) => l.userId === author.userId);
              shareHistory.set(entry.versionHash, {
                header,
                owner: authority.roles.users.some(
                  (role) =>
                    role.userId === author.userId &&
                    role.role === 'owner' &&
                    role.since <= authority.epoch
                )
              });
              return authorList
                ? signingKeyOf(authorList, author.deviceId)
                : null;
            } catch (error) {
              if (error instanceof AuthorshipError) authorship = error;
              else if (error instanceof ProjectGroupError) missingKey = error;
              else throw error;
              return null;
            }
          }
        });
        pinned = toHex(verified.head.versionHash);
      } catch (error) {
        const refused = authorship as AuthorshipError | null;
        if (refused) {
          throw integrity(
            'author',
            refused.reason === 'outside-cutoff'
              ? 'A version was signed by a removed device after it was removed.'
              : `A version is not signed by a member’s device (${refused.reason}).`
          );
        }
        const missing = missingKey as ProjectGroupError | null;
        if (missing) throw missing;
        const unlisted = unauthorized as number | null;
        if (unlisted !== null) {
          throw integrity(
            'authority',
            `Version ${unlisted} of this project was signed by someone without an editing role in its epoch.`
          );
        }
        if (error instanceof VersionLogError) {
          throw options.logFailure
            ? options.logFailure(error, start)
            : logFailure(error);
        }
        throw error;
      }
      if (end >= entries.length) break;
      start = end - 1;
    }
    if (options.shareLinks === false) return { deviceLists: lists, cutoffs };
    // The signed prefix makes the entire link set visible in the retained
    // log, including overwritten autosaves. A fresh reader needs an owner
    // baseline; a trusted version pin can resume an already checked chain.
    let commitment: Uint8Array | undefined;
    const known = heads.get(projectId);
    for (const [index, entry] of entries.entries()) {
      const verified = shareHistory.get(entry.versionHash)!;
      const next = verified.header.shareLinkSetHash;
      const direct =
        !!known &&
        verified.header.previousVersionHash !== null &&
        toHex(verified.header.previousVersionHash) === known.hash;
      if (!next) {
        if (commitment)
          throw integrity(
            'share-links',
            'The document link-set history was downgraded.'
          );
        if (index === entries.length - 1 && !verified.owner && !direct) {
          throw integrity(
            'share-links',
            'This legacy editor head needs an owner-authenticated link-set baseline.'
          );
        }
        continue;
      }
      if (!commitment) {
        const knownSet = direct
          ? await shareLinkSetCommitment(known.shareLinks?.set)
          : null;
        if (
          !verified.owner &&
          !(index === 0 && entry.versionHash === pinHash) &&
          !(knownSet && sameBytes(knownSet, next))
        ) {
          throw integrity(
            'share-links',
            'This project has no owner-authenticated link-set baseline.'
          );
        }
      } else if (!sameBytes(commitment, next) && !verified.owner) {
        throw integrity(
          'share-links',
          'Only the owner may change the active link set.'
        );
      }
      commitment = next;
    }
    return { deviceLists: lists, cutoffs };
  }

  async function versionKeyOf(
    projectId: string,
    header: ProjectEnvelopeHeader,
    hash: string,
    wrapped: string
  ): Promise<Uint8Array> {
    const projectKey = await projectKeyForEpoch(
      groups,
      projectId,
      header.keyEpoch
    );
    try {
      return await unwrapKey(projectKey, bytes(wrapped), {
        purpose: 'version-key',
        projectId,
        keyEpoch: header.keyEpoch,
        kind: header.kind,
        versionId: hash
      });
    } catch {
      throw integrity(
        'content',
        'A version key does not open under its project key.'
      );
    }
  }

  /**
   * Decrypts a verified document envelope and checks the document in it.
   * Its `ownerUserId` is set to the owner the version's own epoch roles
   * name (`deviceLists` as `requireAuthority` just verified that epoch with).
   */
  async function openDocument(
    projectId: string,
    header: ProjectEnvelopeHeader,
    hash: string,
    wrapped: string,
    envelope: Uint8Array,
    deviceLists?: readonly VerifiedDeviceList[]
  ): Promise<{ body: EncryptedDocumentBody; document: ProjectDocument }> {
    const versionKey = await versionKeyOf(projectId, header, hash, wrapped);
    let result: ProjectEnvelopeDecodeResult;
    try {
      result = await open({
        kind: 'document',
        versionKey,
        envelope,
        expect: {
          projectId,
          documentVersion: header.documentVersion,
          keyEpoch: header.keyEpoch,
          previousVersionHash: header.previousVersionHash,
          epochBindingHash: header.epochBindingHash
        }
      });
    } catch (error) {
      throw integrity(
        'content',
        `This project’s version ${header.documentVersion} does not decrypt as a document (${error instanceof Error ? error.message : String(error)}).`
      );
    } finally {
      versionKey.fill(0);
    }
    const body = result.value as EncryptedDocumentBody;
    let document: ProjectDocument;
    try {
      document = assertStorableDocument(body.document);
    } catch (error) {
      throw integrity(
        'content',
        `The account copy of this project cannot be opened here: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (document.projectId !== projectId) {
      throw integrity(
        'content',
        'The decrypted document belongs to a different project.'
      );
    }
    if (document.version !== header.documentVersion) {
      throw integrity(
        'content',
        'The decrypted document names another version than its envelope.'
      );
    }
    // Any editor writes the document, `ownerUserId` included, so it is not
    // who owns the project: the MLS roles are (#2618). Ownership never moves
    // on an encrypted project (`memberships.ts`), so a version that names
    // someone else, whether written to claim the owner's powers or by an
    // older build, opens with the verified owner rather than being refused:
    // refusing would let one editor's save make the project unopenable.
    const owner = await projectOwnerOf(
      groups,
      projectId,
      header.keyEpoch,
      deviceLists
    );
    if (!owner)
      throw integrity('authority', 'This project’s roles name no owner.');
    if (document.ownerUserId !== owner)
      document = { ...document, ownerUserId: owner as UserId };
    // The verified body is what authenticates each blob the document names.
    rememberDocumentBlobs(blobReferences, projectId, body.blobs, document);
    return { body, document };
  }

  /**
   * A named save's own body cannot map its revision (its hash is not known
   * while it is sealed), so a head that is one is added to the map here:
   * the head's document names that revision last, and the account lists
   * it at the head's version and hash. Without it the next version, built
   * on a head read back after a reload, would drop that save state from
   * the signed history (found by slice 7-2, whose resumed staging builds
   * on such a head). It adds no trust: a historical read already accepts
   * a revision the account places at the verified head.
   */
  /**
   * Save-point heads (`projectId:hash`) whose own revision this page could
   * not look up because the account's revision list failed. A write sealed
   * on one checks again first ({@link sealingHashes}).
   */
  const unconfirmedSavePoints = new Set<string>();

  async function withOwnNamedSave(
    projectId: string,
    revisionHashes: Map<string, Uint8Array>,
    document: ProjectDocument,
    head: { documentVersion: number; hash: string; first?: boolean },
    /** A write: a failed lookup fails it rather than drop the save. */
    strict = false
  ): Promise<void> {
    const own = document.revisions.at(-1)?.revisionId as string | undefined;
    if (!own || revisionHashes.has(own)) return;
    const key = `${projectId}:${head.hash}`;
    let listed: E2eeRevisionsResponse['revisions'];
    try {
      listed = (await api.revisions(projectId)).revisions;
    } catch (error) {
      if (strict) throw error;
      // The map stays as signed; a save point is checked again before a
      // write builds on it.
      // A project's first version is never an account save.
      if (!head.first && document.checkpoints.at(-1)?.revisionId === own) {
        unconfirmedSavePoints.add(key);
      }
      return;
    }
    unconfirmedSavePoints.delete(key);
    if (
      listed.some(
        (revision) =>
          revision.revisionId === own &&
          revision.versionHash === head.hash &&
          revision.documentVersion === head.documentVersion
      )
    ) {
      revisionHashes.set(own, fromHex(head.hash));
    }
  }

  /**
   * {@link withOwnNamedSave} for a head a room relayed or acknowledged,
   * asked of the account only when the head is a save point (its last
   * checkpoint names its last revision), so ordinary room edits cost no
   * extra request. Without it a page that met the named save through the
   * room (a reload joining it, another tab or device, or a save point
   * named through the room itself) sealed its next room edit without that
   * save state, and every later read refused it as outside the history
   * this browser trusts — the backup of that project among them.
   */
  async function withOwnRoomSavePoint(
    projectId: string,
    revisionHashes: Map<string, Uint8Array>,
    document: ProjectDocument,
    head: { documentVersion: number; hash: string; first?: boolean },
    strict = false
  ): Promise<void> {
    const own = document.revisions.at(-1)?.revisionId;
    if (!own || document.checkpoints.at(-1)?.revisionId !== own) return;
    await withOwnNamedSave(projectId, revisionHashes, document, head, strict);
  }

  /**
   * The revision map a version sealed on `head` carries. A head that is a
   * save point whose own hash its reader could not confirm (the account's
   * revision list failed then) is checked again here, and a failure now
   * fails the write: sealing without it would drop that save state from
   * every later signed map for good. Any other head (a new project's first
   * save point among them) seals as it is, with no request.
   */
  async function sealingHashes(
    projectId: string,
    head: {
      version: number;
      hash: string;
      revisionHashes: ReadonlyMap<string, Uint8Array>;
      document: ProjectDocument;
    }
  ): Promise<ReadonlyMap<string, Uint8Array>> {
    const own = head.document.revisions.at(-1)?.revisionId as
      string | undefined;
    if (
      !own ||
      head.revisionHashes.has(own) ||
      !unconfirmedSavePoints.has(`${projectId}:${head.hash}`)
    ) {
      return head.revisionHashes;
    }
    const hashes = new Map(head.revisionHashes);
    await withOwnRoomSavePoint(
      projectId,
      hashes,
      head.document,
      { documentVersion: head.version, hash: head.hash },
      true
    );
    return hashes;
  }

  /**
   * A head's verified share-link set (slice 5-10), against the head this
   * page held before it; a set that does not hold is an integrity error.
   */
  async function acceptShareLinks(
    projectId: string,
    header: ProjectEnvelopeHeader,
    authorUserId: string,
    set: ShareLinkSet | undefined,
    authorship?: AuthorshipInputs
  ): Promise<VerifiedShareLinkSet | null> {
    const known = heads.get(projectId);
    const direct =
      !!known &&
      header.previousVersionHash !== null &&
      toHex(header.previousVersionHash) === known.hash;
    try {
      return await verifyHeadShareLinks(groups, pins, {
        projectId,
        keyEpoch: header.keyEpoch,
        authorUserId,
        set,
        ...(known && known.version < header.documentVersion
          ? { previous: { set: known.shareLinks, direct } }
          : {}),
        cutoffs: authorship?.cutoffs ?? (await cutoffsFor(projectId)),
        deviceLists: authorship?.deviceLists
      });
    } catch (error) {
      if (error instanceof ShareLinkError) {
        throw integrity(
          'share-links',
          `This project’s share links do not hold together (${error.reason}).`
        );
      }
      throw error;
    }
  }

  const shareHeadOf = (state: HeadState): EncryptedShareHead => ({
    version: state.version,
    hash: state.hash,
    keyEpoch: state.keyEpoch,
    document: state.document,
    shareLinks: state.shareLinks
  });

  /**
   * The recovery read (ADR-024, historical read: "accepted when it is the
   * pinned head or one of its ancestors, proven by walking the hash chain
   * back from the pinned head"). For a retained save state the trusted
   * head's signed map lost before PR #1997. Every one of these must hold:
   *
   * - the trusted head is this browser's pin or, while it names none, this
   *   page's verified head; neither is read from the account nor moved here;
   * - the account's log runs from the save state's own record up to that
   *   head with every record naming the one before it;
   * - every record's signature is a certified, unrevoked (or in-cutoff)
   *   member device's, which held an editing leaf in its own epoch, and its
   *   epoch binding matches that epoch's authenticator;
   * - the save state's envelope is that first record, verifies the same way
   *   and decrypts to a document of this project whose newest revision is
   *   the requested one, with the save point naming it taken at that very
   *   version (so a later autosave carrying it is refused).
   *
   * No document write route, `readHead`, `installHead` or pin advance is
   * reached, so the project, its head and the pin are as they were whatever
   * the outcome. (Opening an older epoch's key may catch this device's MLS
   * session up, as every encrypted read does.) Each refusal names its
   * reason.
   */
  async function recoverRevision(
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument> {
    const refuse = (
      reason: EncryptedRevisionRecoveryReason,
      message: string
    ): never => {
      throw new EncryptedRevisionRecoveryError(reason, message);
    };
    const known = heads.get(projectId);
    // The durable pin is what this browser trusts across its tabs; this
    // page's head stands in only while no pin names a head.
    const pin = await pins.read(userId, projectId);
    const anchor = pin?.headHash
      ? { version: pin.documentVersion, hash: pin.headHash }
      : known
        ? { version: known.version, hash: known.hash }
        : null;
    if (!anchor) {
      return refuse(
        'no-trusted-head',
        'Open this project first, so this browser has a verified version to check the save state against.'
      );
    }
    const found = await api.revision(projectId, revisionId);
    if (!found) {
      return refuse('pruned', 'Your account no longer keeps this save state.');
    }
    const { metadata, envelope } = found;
    const claimed = metadata.version.versionHash;
    const claimedVersion = metadata.version.documentVersion;
    if (metadata.revisionId !== revisionId) {
      return refuse(
        'revision-mismatch',
        'The account sent another save state than the one asked for.'
      );
    }
    // A map that does name it is the stronger proof, and it must agree.
    const signed = known?.revisionHashes.get(revisionId);
    if (signed && toHex(signed) !== claimed) {
      return refuse(
        'revision-mismatch',
        'The account sent another version than this project’s signed history names for this save state.'
      );
    }
    if (claimedVersion > anchor.version) {
      return refuse(
        'broken-chain',
        'This save state is newer than the version of the project this browser trusts. Open the project again, then retry.'
      );
    }
    const broken = (detail: string) =>
      new EncryptedRevisionRecoveryError(
        'broken-chain',
        `This save state’s signed history does not join the version this browser trusts (${detail}).`
      );
    const pruned = () =>
      new EncryptedRevisionRecoveryError(
        'pruned',
        'Your account no longer keeps the signed history that joins this save state to the current version, so it cannot be proven part of this project.'
      );
    let entries: E2eeVersionLogEntry[];
    try {
      const first = await api.versions(
        projectId,
        claimedVersion,
        anchor.version
      );
      entries = await collectLog(projectId, first.log, first.more, {
        documentVersion: anchor.version,
        versionHash: anchor.hash
      });
    } catch (error) {
      if (
        error instanceof VersionHistoryPageChanged ||
        error instanceof EncryptedProjectIntegrityError
      ) {
        throw broken(error.message);
      }
      throw error;
    }
    const start = entries[0]!;
    if (start.documentVersion !== claimedVersion) throw pruned();
    if (start.versionHash !== claimed) {
      throw broken('the log holds another version at this save state');
    }
    let authorship: AuthorshipInputs;
    try {
      authorship = await verifyLog(projectId, claimed, entries, {
        shareLinks: false,
        bindings: true,
        logFailure: (error, offset) => {
          const at = offset + (error.index ?? 0);
          if (
            error.reason === 'signer-unknown' ||
            error.reason === 'signature-invalid'
          ) {
            return new EncryptedRevisionRecoveryError(
              'credential',
              `Version ${entries[at]?.documentVersion ?? '?'} between this save state and the current version is not signed by a member’s device (${error.message}).`
            );
          }
          // A record that names a parent the log skips: the versions
          // between were pruned (decision D6), not proven tampered.
          if (
            error.reason === 'previous-hash-mismatch' &&
            at > 0 &&
            (entries[at]?.documentVersion ?? 0) >
              (entries[at - 1]?.documentVersion ?? 0) + 1
          ) {
            return pruned();
          }
          return broken(error.message);
        }
      });
    } catch (error) {
      throw recoveryRefusal(asApiError(error));
    }
    try {
      const author = await authorOf(
        projectId,
        envelope,
        bytes(metadata.version.signature),
        authorship
      );
      const hash = toHex(author.versionHash);
      if (
        hash !== claimed ||
        author.header.kind !== 'document' ||
        author.header.projectId !== projectId ||
        author.header.documentVersion !== claimedVersion
      ) {
        throw broken(
          'the save state the account sent is not the one its log names'
        );
      }
      await requireAuthority(projectId, author, authorship.deviceLists);
      await requireBinding(author.header, authorship.deviceLists);
      const { document } = await openDocument(
        projectId,
        author.header,
        hash,
        metadata.version.wrappedVersionKey,
        envelope,
        authorship.deviceLists
      );
      // The save point itself, not a later version that still carries it:
      // its own signed record names the version it was taken at.
      if (
        document.revisions.at(-1)?.revisionId !== revisionId ||
        !document.checkpoints.some(
          (checkpoint) =>
            checkpoint.revisionId === revisionId &&
            checkpoint.documentVersion === document.version
        )
      ) {
        throw new EncryptedRevisionRecoveryError(
          'revision-mismatch',
          'The version the account sent decrypts to another save state than the one asked for.'
        );
      }
      // A recovery read never moves the pin and installs no head.
      return opened(projectId, document);
    } catch (error) {
      throw recoveryRefusal(asApiError(error));
    }
  }

  /** Reads, verifies and pins the current head (ADR-024, current head). */
  async function readHead(projectId: string): Promise<HeadState> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const pin = await pins.read(userId, projectId);
      const pinHash = pin?.headHash ?? null;
      const { metadata, envelope } = await api.loadDocument(
        projectId,
        pinHash ? pin!.documentVersion : undefined
      );
      const head = metadata.head;
      if (pin && pinHash && head.documentVersion < pin.documentVersion) {
        throw integrity(
          'rollback',
          `The account offered version ${head.documentVersion} of this project, older than version ${pin.documentVersion} this browser already accepted. Your work stays on this device.`
        );
      }
      let entries: E2eeVersionLogEntry[];
      let authorship: AuthorshipInputs;
      try {
        entries = await collectLog(
          projectId,
          metadata.log,
          metadata.more,
          head
        );
        authorship = await verifyLog(projectId, pinHash, entries);
      } catch (error) {
        if (!retryableHistory(error)) throw error;
        if (attempt < 2) continue;
        throw error instanceof VersionHistoryPageChanged
          ? integrity('fork', error.message)
          : error;
      }
      const author = await authorOf(
        projectId,
        envelope,
        bytes(head.signature),
        authorship
      );
      const header = author.header;
      const hash = toHex(author.versionHash);
      if (
        hash !== head.versionHash ||
        header.documentVersion !== head.documentVersion ||
        header.kind !== 'document' ||
        header.projectId !== projectId
      ) {
        throw integrity(
          'content',
          'The head the account sent is not the one its history ends at.'
        );
      }
      if (author.deviceId !== head.signerDeviceId) {
        throw integrity(
          'author',
          'The head names another device than the one that signed it.'
        );
      }
      if (header.keyEpoch > metadata.keyEpoch) {
        throw integrity(
          'epoch',
          'The head names a key epoch the project does not have yet.'
        );
      }
      if (pin && pinHash && header.keyEpoch < pin.keyEpoch) {
        throw integrity(
          'epoch',
          'The head was written under an older key epoch than this browser already accepted.'
        );
      }
      await requireAuthority(projectId, author, authorship.deviceLists);
      await requireBinding(header, authorship.deviceLists);
      const { body, document } = await openDocument(
        projectId,
        header,
        hash,
        head.wrappedVersionKey,
        envelope,
        authorship.deviceLists
      );
      const shareLinks = await acceptShareLinks(
        projectId,
        header,
        author.userId,
        body.shareLinks,
        authorship
      );
      const updatedAt = Date.parse(metadata.project.updatedAt);
      if (
        !pinHash &&
        Number.isFinite(updatedAt) &&
        updatedAt - author.signedAt > STALE_HEAD_WARNING_MS
      ) {
        ctx.onWarning?.({
          kind: 'stale-head',
          projectId,
          signedAt: author.signedAt,
          updatedAt
        });
      }
      const stateCode = (
        await computeProjectStateCode({
          versionHash: author.versionHash,
          documentVersion: header.documentVersion,
          signerKeyHash: author.identityKeyHash
        })
      ).code;
      const accepted = await pins.advance(userId, projectId, pinHash, {
        headHash: hash,
        documentVersion: header.documentVersion,
        keyEpoch: header.keyEpoch
      });
      if (!accepted) {
        // Another tab moved the pin meanwhile: verify again from it.
        const current = await pins.read(userId, projectId);
        if (current?.headHash !== hash) continue;
      }
      const revisionHashes = new Map(body.revisionVersionHashes);
      await withOwnNamedSave(projectId, revisionHashes, document, {
        documentVersion: header.documentVersion,
        hash,
        first: header.previousVersionHash === null
      });
      const state: HeadState = {
        stateCode,
        version: header.documentVersion,
        hash,
        keyEpoch: header.keyEpoch,
        revisionHashes,
        document,
        shareLinks,
        infoName: heads.get(projectId)?.infoName ?? null,
        infoSequence: Math.max(
          heads.get(projectId)?.infoSequence ?? 0,
          pin?.infoSequence ?? 0
        )
      };
      return installHead(projectId, state, author.userId);
    }
    throw integrity(
      'fork',
      'This project kept changing in another tab while it was checked. Reload to try again.'
    );
  }

  /** The verified head a write builds on; a conflict when it moved on. */
  async function headFor(
    projectId: string,
    expectedVersion: number
  ): Promise<HeadState> {
    const known = heads.get(projectId);
    if (known?.version === expectedVersion) return known;
    // The page's document still names a head this page replaced with
    // share-link versions only (slice 5-10): same document, newer version.
    const alias = linkOnly.get(projectId);
    if (
      known &&
      alias?.to === known.version &&
      expectedVersion >= alias.from &&
      expectedVersion < alias.to
    ) {
      return known;
    }
    const head = await readHead(projectId);
    if (head.version !== expectedVersion) {
      throw new ApiError(
        409,
        `Project ${projectId} has a newer remote revision.`,
        'REVISION_CONFLICT',
        { currentVersion: head.version }
      );
    }
    return head;
  }

  interface Material {
    keyEpoch: number;
    projectKey: Uint8Array;
    epochAuthenticator: Uint8Array;
  }

  /** The current epoch's key material, after catching up or joining. */
  async function currentMaterial(
    device: CertifyingDevice,
    projectId: string
  ): Promise<Material> {
    const state = await joinProjectGroup(groups, projectId);
    const material = await groups.sessions.epochMaterial(
      refOf(device, projectId)
    );
    const { group } = await groups.api.group(projectId);
    if (group.keyEpochBase + material.epoch !== state.keyEpoch) {
      throw new ApiError(
        409,
        'The project’s keys moved meanwhile. Save again.',
        'E2EE_EPOCH_STALE'
      );
    }
    // This account's own removed device may still hold this key: the join
    // rotates past it, unless a viewer's rotation waits for an owner or
    // editor to settle a pending change (ADR-024, Amendment 2026-12-04).
    // Nothing new is sealed under the key until then.
    if (group.rotationDue) {
      throw new ApiError(
        409,
        'You removed one of your devices, which may still hold this project’s current key, and the rotation past it is waiting for an owner or editor to settle a pending change. Saving resumes once one of them has opened the project.',
        'E2EE_MEMBER_ROTATION_PENDING'
      );
    }
    // A co-member's removed device may still hold this key (slice 5-7).
    if (await pendingMemberRotation(groups, projectId, state.keyEpoch)) {
      throw new ApiError(
        409,
        'Another member of this project removed one of their devices, which may still hold its current key. Saving resumes once one of their other devices has opened the project.',
        'E2EE_MEMBER_ROTATION_PENDING'
      );
    }
    return {
      keyEpoch: state.keyEpoch,
      projectKey: material.projectKey,
      epochAuthenticator: material.epochAuthenticator
    };
  }

  /**
   * This account holds the owner or editor role in the epoch it is about to
   * write in (slice 5-2): a viewer's browser does not send what every other
   * browser would refuse, and what the server refuses as well.
   */
  async function requireOwnEditingRole(
    projectId: string,
    material: Material
  ): Promise<void> {
    const { keyEpochBase } = await groupBaseForKeyEpoch(
      groups,
      projectId,
      material.keyEpoch
    );
    if (
      !(await heldEditingRole(
        projectId,
        userId,
        material.keyEpoch,
        material.keyEpoch - keyEpochBase
      ))
    ) {
      throw new ApiError(
        403,
        'Viewers can read this encrypted project but cannot change it.',
        'E2EE_PROJECT_READ_ONLY'
      );
    }
  }

  /** Revisions the next head still names: those the document still records. */
  function retainedHashes(
    hashes: ReadonlyMap<string, Uint8Array>,
    document: ProjectDocument
  ): Map<string, Uint8Array> {
    const ids = new Set(document.revisions.map((r) => r.revisionId as string));
    return new Map([...hashes].filter(([id]) => ids.has(id)));
  }

  interface Sealed {
    envelope: Uint8Array;
    hash: string;
    keyEpoch: number;
    document: ProjectDocument;
    signature: string;
    wrappedVersionKey: string;
    signerDeviceId: string;
  }

  /** Wraps the version key and signs an envelope sealed elsewhere. */
  async function signSealed(
    device: CertifyingDevice,
    material: Material,
    init: ProjectEnvelopeHeaderInit,
    envelope: Uint8Array,
    hash: string,
    versionKey: Uint8Array
  ) {
    try {
      const wrappedVersionKey = b64(
        await wrapKey(material.projectKey, versionKey, {
          purpose: 'version-key',
          projectId: init.projectId,
          keyEpoch: init.keyEpoch,
          kind: init.kind,
          versionId: hash
        })
      );
      const signature = b64(
        await signProjectEnvelope(device.signing.privateKey, envelope, now())
      );
      return { envelope, hash, wrappedVersionKey, signature };
    } finally {
      versionKey.fill(0);
    }
  }

  async function sealEnvelope(
    device: CertifyingDevice,
    material: Material,
    init: ProjectEnvelopeHeaderInit,
    plaintext: Uint8Array
  ) {
    const key = EnvelopeKey.generate();
    const envelope = await encryptProjectEnvelope(key, init, plaintext);
    const hash = toHex(await versionHash(envelope));
    const wrappedVersionKey = b64(
      await wrapKey(material.projectKey, key.bytes, {
        purpose: 'version-key',
        projectId: init.projectId,
        keyEpoch: init.keyEpoch,
        kind: init.kind,
        versionId: hash
      })
    );
    const signature = b64(
      await signProjectEnvelope(device.signing.privateKey, envelope, now())
    );
    return { envelope, hash, wrappedVersionKey, signature };
  }

  async function sealDocument(
    device: CertifyingDevice,
    material: Material,
    projectId: string,
    document: ProjectDocument,
    expectedVersion: number,
    previousHash: string | null,
    revisionHashes: ReadonlyMap<string, Uint8Array>,
    /** The share-link set the version carries (slice 5-10). */
    shareLinks?: ShareLinkSet
  ): Promise<Sealed> {
    // The checks every account write gets (ADR-024 Phase 1).
    const split = await splitProjectStorageUpload(document);
    if (split.storageAssets.length) {
      throw new UnstorableDocumentError(E2EE_CONTENT_UNAVAILABLE_MESSAGE);
    }
    const documentVersion = Math.max(document.version, expectedVersion + 1);
    const stored = {
      ...split.document,
      version: documentVersion
    } as unknown as ProjectDocument;
    // Every blob the document names, with the key and hash that let a
    // reader authenticate it; the header's ids are derived from this list.
    const blobs = documentBlobReferences(blobReferences, projectId, stored);
    const init: ProjectEnvelopeHeaderInit = {
      kind: 'document',
      projectId,
      documentVersion,
      previousVersionHash: previousHash === null ? null : fromHex(previousHash),
      epochBindingHash: await epochBinding(
        projectId,
        material.keyEpoch,
        material.epochAuthenticator
      ),
      schemaVersion: SCHEMA_VERSION,
      keyEpoch: material.keyEpoch
    };
    // Encoded and encrypted off the main thread in a page.
    const sealedBody = await seal({
      header: init,
      document: stored as unknown as Record<string, unknown>,
      blobs,
      revisionVersionHashes: retainedHashes(revisionHashes, stored),
      ...(shareLinks ? { shareLinks } : {})
    });
    // On every write, whoever sealed it: the header lists exactly the
    // references the body carries.
    const sealedHeader = parseEnvelope(sealedBody.envelope).header;
    if (sealedHeader.class !== 'project') {
      throw new Error('The sealed version is not a project envelope.');
    }
    checkBlobReferences(sealedHeader, blobs);
    const sealed = await signSealed(
      device,
      material,
      init,
      sealedBody.envelope,
      toHex(sealedBody.versionHash),
      sealedBody.versionKey
    );
    // Before anything can send it, whichever route it takes.
    rememberSealed(sealed.hash);
    return {
      ...sealed,
      keyEpoch: material.keyEpoch,
      document: stored,
      signerDeviceId: device.deviceId
    };
  }

  async function sealInfo(
    device: CertifyingDevice,
    material: Material,
    projectId: string,
    body: ProjectInfoBody,
    sequence: number
  ): Promise<E2eeProjectEnvelopeUpload> {
    const init: ProjectEnvelopeHeaderInit = {
      kind: 'project-info',
      projectId,
      documentVersion: sequence,
      previousVersionHash: null,
      epochBindingHash: await epochBinding(
        projectId,
        material.keyEpoch,
        material.epochAuthenticator
      ),
      schemaVersion: SCHEMA_VERSION,
      keyEpoch: material.keyEpoch,
      // A copy's first info names the thumbnail and exports it carries.
      blobIds: projectInfoReferences(body).map((ref) => ref.blobId)
    };
    const sealed = await sealEnvelope(
      device,
      material,
      init,
      encodeProjectInfoBody(body, init)
    );
    return {
      sequence,
      envelope: b64(sealed.envelope),
      wrappedVersionKey: sealed.wrappedVersionKey,
      signature: sealed.signature,
      signerDeviceId: device.deviceId
    };
  }

  /**
   * Keeps the project-info envelope's name in step with the document's,
   * keeping its thumbnail and archived exports (slice 4-7).
   */
  async function syncInfo(projectId: string, state: HeadState): Promise<void> {
    const name = state.document.name;
    if (state.infoName === name) return;
    try {
      const body = await info.update(projectId, (current) =>
        current?.name === name
          ? null
          : {
              name,
              ...(current?.thumbnail ? { thumbnail: current.thumbnail } : {}),
              exports: current?.exports ?? []
            }
      );
      state.infoName = body?.name ?? name;
    } catch {
      // The name follows on the next save; the document is what matters.
    }
  }

  /** Tells the page a version this page wrote landed (slice 5-10). */
  function written(projectId: string, state: HeadState): void {
    if (!ctx.onVersionWritten) return;
    try {
      void Promise.resolve(
        ctx.onVersionWritten(projectId, shareHeadOf(state))
      ).catch(() => undefined);
    } catch {
      // Best effort: the version is stored either way.
    }
  }

  /**
   * One version on top of `expectedVersion`, retried once on a new epoch.
   * It carries the head's share-link set unchanged, or with `change` (the
   * owner, slice 5-10) the new set, checked before it is sent.
   */
  async function writeVersion(
    projectId: string,
    document: ProjectDocument,
    expectedVersion: number,
    revisionId: string | null,
    change?: ShareLinkSetChange
  ) {
    const device = writableDevice();
    if (document.projectId !== projectId) {
      throw new ApiError(404, 'Project not found.', 'PROJECT_NOT_FOUND');
    }
    const head = await headFor(projectId, expectedVersion);
    const checkpoint = document.checkpoints.at(-1);
    const version = Math.max(document.version, head.version + 1);
    // Sharing-only writes can advance the accepted base behind the page's
    // version. Stamp just the newly captured point at the actual sealed
    // version, preserving older points and the caller's document.
    const toSeal =
      revisionId !== null &&
      version !== document.version &&
      checkpoint?.revisionId === revisionId &&
      checkpoint.documentVersion === document.version &&
      document.revisions.at(-1)?.revisionId === revisionId
        ? {
            ...document,
            version,
            checkpoints: document.checkpoints.map((point) =>
              point === checkpoint
                ? { ...point, documentVersion: version }
                : point
            )
          }
        : document;
    let restored = false;
    for (let attempt = 0; ; attempt++) {
      const material = await currentMaterial(device, projectId);
      await requireOwnEditingRole(projectId, material);
      let links = head.shareLinks?.set;
      let verifiedLinks = head.shareLinks;
      if (change) {
        links = await change(head.shareLinks, material.keyEpoch);
        verifiedLinks = await verifyHeadShareLinks(groups, pins, {
          projectId,
          keyEpoch: material.keyEpoch,
          authorUserId: userId,
          set: links,
          previous: { set: head.shareLinks, direct: true },
          cutoffs: await cutoffsFor(projectId),
          remember: false
        });
      }
      const baseHashes = await sealingHashes(projectId, head);
      const sealed = await sealDocument(
        device,
        material,
        projectId,
        toSeal,
        head.version,
        head.hash,
        baseHashes,
        links
      );
      const upload = {
        expectedVersion: head.version,
        signature: sealed.signature,
        wrappedVersionKey: sealed.wrappedVersionKey,
        signerDeviceId: sealed.signerDeviceId
      };
      let response;
      try {
        response =
          revisionId === null
            ? await api.saveDocument(projectId, upload, sealed.envelope)
            : await api.saveRevision(
                projectId,
                { ...upload, revisionId },
                sealed.envelope
              );
      } catch (error) {
        // The group moved between the catch-up and the write: once more.
        if (
          error instanceof ApiError &&
          error.code === 'E2EE_EPOCH_STALE' &&
          attempt < 2
        ) {
          continue;
        }
        // The account lost or collected a blob this document names: store
        // it again from this device's copy and retry, once.
        if (
          error instanceof ApiError &&
          error.code === 'E2EE_BLOB_UNKNOWN' &&
          ctx.restoreBlobs &&
          !restored
        ) {
          restored = true;
          await ctx.restoreBlobs(projectId, unknownBlobsOf(error, sealed));
          continue;
        }
        throw error;
      }
      if (response.versionHash !== sealed.hash) {
        throw integrity(
          'content',
          'The account stored another version than this browser sent.'
        );
      }
      const stateCode = (
        await computeProjectStateCode({
          versionHash: fromHex(sealed.hash),
          documentVersion: response.version,
          signerKeyHash: list().identityKeyHash
        })
      ).code;
      await pins.advance(userId, projectId, head.hash, {
        headHash: sealed.hash,
        documentVersion: response.version,
        keyEpoch: sealed.keyEpoch
      });
      const revisionHashes = retainedHashes(baseHashes, sealed.document);
      if (revisionId !== null) {
        revisionHashes.set(revisionId, fromHex(sealed.hash));
      }
      if (change && verifiedLinks?.tombstones.length) {
        await pins.addTombstones?.(
          userId,
          projectId,
          verifiedLinks.tombstones.map((tombstone) => tombstone.shareId)
        );
      }
      const alias = linkOnly.get(projectId);
      if (change && document === head.document) {
        linkOnly.set(projectId, {
          from: alias?.to === head.version ? alias.from : head.version,
          to: response.version
        });
      } else {
        linkOnly.delete(projectId);
      }
      const state: HeadState = {
        stateCode,
        version: response.version,
        hash: sealed.hash,
        keyEpoch: sealed.keyEpoch,
        revisionHashes,
        document: sealed.document,
        shareLinks: verifiedLinks,
        infoName: head.infoName,
        infoSequence: head.infoSequence
      };
      if (installHead(projectId, state) === state) {
        await syncInfo(projectId, state);
        written(projectId, state);
      }
      return { response, document: sealed.document };
    }
  }

  /**
   * Who signed a replaced envelope, checked: a device of this account, or
   * (slice 5-2) of a co-member for the project info and measurements,
   * which any editor writes; view state is only ever the caller's own. A
   * removed device (slice 4-10) counts only under a key epoch below its
   * cutoff, which it could know (version cutoffs' heads order document
   * versions only, so a replaced envelope is held to the key epoch alone),
   * and a co-member's envelope only when they held an editing role in its
   * epoch. Returns the signer's user id and the signed time.
   */
  async function replacedSigner(
    record: E2eeProjectEnvelopeRecord,
    kind: E2eeReplacedEnvelopeKind,
    envelope: Uint8Array
  ): Promise<{
    userId: string;
    signedAt: number;
    deviceLists?: readonly VerifiedDeviceList[];
  }> {
    const lists =
      kind === 'view-state'
        ? [list()]
        : await projectDeviceLists(groups, record.projectId);
    let refusal = 'This envelope is not signed by a device this account lists.';
    for (const candidate of lists) {
      const live = candidate.devices.find(
        (d) => d.deviceId === record.signerDeviceId
      );
      let key = live?.signingKey ?? null;
      if (!key) {
        const removed = signingKeyOf(candidate, record.signerDeviceId);
        if (!removed) continue;
        let cutoff: VersionCutoff | undefined;
        try {
          cutoff = (await cutoffsFor(record.projectId, lists)).get(
            authorCutoffKey(candidate.userId, record.signerDeviceId)
          );
        } catch {
          cutoff = undefined;
        }
        if (
          cutoff?.keyEpoch === undefined ||
          record.keyEpoch >= cutoff.keyEpoch
        ) {
          refusal =
            'This envelope was signed by a removed device after it was removed.';
          continue;
        }
        key = removed;
      }
      const signed = await verifyProjectEnvelopeSignature(
        key,
        envelope,
        bytes(record.signature)
      ).catch(() => null);
      if (!signed) {
        refusal = 'This envelope’s signature does not verify.';
        continue;
      }
      {
        if (
          !(await heldEditingLeaf(
            record.projectId,
            candidate.userId,
            record.signerDeviceId,
            record.keyEpoch,
            // L08: any member, viewers included, keeps its own comments.
            kind === 'view-state' || kind === 'comments',
            kind === 'view-state' ? undefined : lists
          ))
        ) {
          throw integrity(
            'authority',
            'This envelope was signed by someone without an editing role in its epoch.'
          );
        }
      }
      return {
        userId: candidate.userId,
        signedAt: signed.signedAt,
        ...(kind === 'view-state' ? {} : { deviceLists: lists })
      };
    }
    throw integrity('author', refusal);
  }

  /**
   * Opens a replaced envelope (project info, measurements, view state):
   * signed by a member's device (`replacedSigner`), bound to its key epoch,
   * of the
   * kind, project, sequence and epoch the account named, then decoded by
   * its body codec.
   */
  async function openReplaced(
    record: E2eeProjectEnvelopeRecord,
    kind: E2eeReplacedEnvelopeKind
  ): Promise<OpenedReplaced> {
    const envelope = bytes(record.envelope);
    const signed = await replacedSigner(record, kind, envelope);
    let header: ProjectEnvelopeHeader;
    try {
      const parsed = parseEnvelope(envelope).header;
      if (parsed.class !== 'project') throw new Error('not a project envelope');
      header = parsed;
    } catch {
      throw integrity('content', 'This envelope does not parse.');
    }
    if (
      header.kind !== kind ||
      header.projectId !== record.projectId ||
      header.keyEpoch !== record.keyEpoch ||
      header.documentVersion !== record.sequence
    ) {
      throw integrity(
        'content',
        'This envelope is not the one the account named.'
      );
    }
    await requireBinding(header, signed.deviceLists);
    const hash = toHex(await versionHash(envelope));
    const versionKey = await versionKeyOf(
      record.projectId,
      header,
      hash,
      record.wrappedVersionKey
    );
    let result: ProjectEnvelopeDecodeResult;
    try {
      result = await open({
        kind,
        versionKey,
        envelope,
        expect: {
          projectId: record.projectId,
          keyEpoch: record.keyEpoch,
          documentVersion: record.sequence
        }
      });
    } catch (error) {
      throw integrity(
        'content',
        `This ${kind} envelope does not decrypt (${error instanceof Error ? error.message : String(error)}).`
      );
    } finally {
      versionKey.fill(0);
    }
    return {
      header: result.header,
      value: result.value,
      hash,
      signedAt: signed.signedAt,
      signerUserId: signed.userId
    };
  }

  /** Seals a replaced envelope under the project's current key epoch. */
  async function sealReplaced(
    projectId: string,
    init: {
      readonly kind: E2eeReplacedEnvelopeKind;
      readonly sequence: number;
      readonly previousHash: string | null;
      readonly blobIds: readonly string[];
    },
    encode: (header: BodyEnvelopeHeader) => Uint8Array
  ): Promise<SealedReplaced> {
    const device = writableDevice();
    const material = await currentMaterial(device, projectId);
    // Any member keeps its own view state; the rest is an editor's.
    // View state and (L08) one's own comment log are any member's to write.
    if (init.kind !== 'view-state' && init.kind !== 'comments') {
      await requireOwnEditingRole(projectId, material);
    }
    const header: ProjectEnvelopeHeaderInit = {
      kind: init.kind,
      projectId,
      documentVersion: init.sequence,
      previousVersionHash:
        init.previousHash === null ? null : fromHex(init.previousHash),
      epochBindingHash: await epochBinding(
        projectId,
        material.keyEpoch,
        material.epochAuthenticator
      ),
      schemaVersion: SCHEMA_VERSION,
      keyEpoch: material.keyEpoch,
      blobIds: init.blobIds
    };
    const sealed = await sealEnvelope(device, material, header, encode(header));
    return {
      envelope: b64(sealed.envelope),
      wrappedVersionKey: sealed.wrappedVersionKey,
      signature: sealed.signature,
      signerDeviceId: device.deviceId,
      hash: sealed.hash,
      keyEpoch: material.keyEpoch
    };
  }

  /**
   * The project's owner by its current epoch's MLS roles (as
   * `ownProjectRole` reads them). Ownership never moves on an encrypted
   * project, so any verified epoch names the same owner.
   */
  async function verifiedOwner(projectId: string): Promise<string> {
    const { group } = await groups.api.group(projectId);
    const owner = await projectOwnerOf(
      groups,
      projectId,
      group.keyEpochBase + group.epoch
    );
    if (!owner)
      throw integrity('authority', 'This project’s roles name no owner.');
    return owner;
  }

  const replaced: ReplacedEnvelopeKit = {
    seal: (projectId, init, encode) =>
      sealReplaced(projectId, init, encode).catch((error: unknown) => {
        throw asApiError(error);
      }),
    open: openReplaced,
    owner: verifiedOwner
  };

  const info = createProjectInfoAccess({
    userId,
    kit: replaced,
    pins,
    references: blobReferences,
    api
  });

  async function projectName(
    record: E2eeProjectEnvelopeRecord
  ): Promise<string | null> {
    try {
      return (await info.verify(record)).name;
    } catch {
      return null;
    }
  }

  // --- The live room (slice 4-9) ---------------------------------------------

  /** Room versions this page sealed, until their ack. */
  const roomSealed = new WeakSet<EncryptedRoomSealed>();
  /** The revision map each room version was sealed with, for its ack. */
  const roomSealedHashes = new WeakMap<
    EncryptedRoomSealed,
    ReadonlyMap<string, Uint8Array>
  >();

  /**
   * The account's log from `since` through the room's head, which the room
   * wrote to the account before it relayed it.
   */
  async function roomLog(
    projectId: string,
    since: number | undefined,
    head: E2eeVersionLogEntry
  ): Promise<E2eeVersionLogEntry[]> {
    const entries: E2eeVersionLogEntry[] = [];
    for (let from = since; ;) {
      const page = await api.versions(projectId, from, head.documentVersion);
      const last = entries.at(-1);
      if (last && page.log[0]?.versionHash !== last.versionHash) {
        throw new VersionHistoryPageChanged(
          'The account’s version history pages do not join.'
        );
      }
      entries.push(...(last ? page.log.slice(1) : page.log));
      const at = entries.findIndex(
        (entry) => entry.documentVersion >= head.documentVersion
      );
      if (at >= 0) {
        if (entries[at]!.versionHash !== head.versionHash) {
          throw integrity(
            'fork',
            'The room relayed a version the account’s history does not hold.'
          );
        }
        return entries.slice(0, at + 1);
      }
      if (
        !page.more ||
        page.log.length < 2 ||
        entries.length > MAX_LOG_RECORDS
      ) {
        throw integrity(
          'fork',
          'The account’s version history does not reach the room’s head.'
        );
      }
      from = entries.at(-1)!.documentVersion;
    }
  }

  /**
   * A head the room relays, read as a current head (ADR-024, current head):
   * the log from the pin through it verifies, its author and authority hold,
   * it decrypts in the decode worker and validates, and the pin moves.
   */
  async function openRoomHead(
    projectId: string,
    record: E2eeStoredVersion,
    envelope: Uint8Array | null
  ): Promise<EncryptedRoomHeadState> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const known = heads.get(projectId);
      if (known?.hash === record.versionHash) return known;
      // Too large for the room: the account serves it, verified the same way.
      if (!envelope) return readHead(projectId);
      const pin = await pins.read(userId, projectId);
      const pinHash = pin?.headHash ?? null;
      if (pin && pinHash && record.documentVersion < pin.documentVersion) {
        throw integrity(
          'rollback',
          `The room offered version ${record.documentVersion} of this project, older than version ${pin.documentVersion} this browser already accepted. Your work stays on this device.`
        );
      }
      let entries: E2eeVersionLogEntry[];
      let authorship: AuthorshipInputs;
      try {
        entries = await roomLog(
          projectId,
          pin && pinHash ? pin.documentVersion : undefined,
          record
        );
        authorship = await verifyLog(projectId, pinHash, entries);
      } catch (error) {
        if (!retryableHistory(error)) throw error;
        // The old relayed head lost its proof. Read the current account head
        // from the original durable pin; never accept the incomplete chain.
        return readHead(projectId);
      }
      const author = await authorOf(
        projectId,
        envelope,
        bytes(record.signature),
        authorship
      );
      const header = author.header;
      const hash = toHex(author.versionHash);
      if (
        hash !== record.versionHash ||
        header.documentVersion !== record.documentVersion ||
        header.kind !== 'document' ||
        header.projectId !== projectId
      ) {
        throw integrity(
          'content',
          'The version the room relayed is not the one its record names.'
        );
      }
      if (author.deviceId !== record.signerDeviceId) {
        throw integrity(
          'author',
          'The room’s head names another device than the one that signed it.'
        );
      }
      const { group } = await groups.api.group(projectId);
      if (header.keyEpoch > group.keyEpochBase + group.epoch) {
        throw integrity(
          'epoch',
          'The room’s head names a key epoch the project does not have yet.'
        );
      }
      if (pin && pinHash && header.keyEpoch < pin.keyEpoch) {
        throw integrity(
          'epoch',
          'The room’s head was written under an older key epoch than this browser already accepted.'
        );
      }
      await requireAuthority(projectId, author, authorship.deviceLists);
      await requireBinding(header, authorship.deviceLists);
      const { body, document } = await openDocument(
        projectId,
        header,
        hash,
        record.wrappedVersionKey,
        envelope,
        authorship.deviceLists
      );
      const shareLinks = await acceptShareLinks(
        projectId,
        header,
        author.userId,
        body.shareLinks,
        authorship
      );
      const stateCode = (
        await computeProjectStateCode({
          versionHash: author.versionHash,
          documentVersion: header.documentVersion,
          signerKeyHash: author.identityKeyHash
        })
      ).code;
      const advanced = await pins.advance(userId, projectId, pinHash, {
        headHash: hash,
        documentVersion: header.documentVersion,
        keyEpoch: header.keyEpoch
      });
      if (!advanced) {
        // Another tab moved the pin meanwhile: verify again from it.
        const current = await pins.read(userId, projectId);
        if (current?.headHash !== hash) continue;
      }
      const revisionHashes = new Map(body.revisionVersionHashes);
      await withOwnRoomSavePoint(projectId, revisionHashes, document, {
        documentVersion: header.documentVersion,
        hash,
        first: header.previousVersionHash === null
      });
      const state: HeadState = {
        stateCode,
        version: header.documentVersion,
        hash,
        keyEpoch: header.keyEpoch,
        revisionHashes,
        document,
        shareLinks,
        infoName: heads.get(projectId)?.infoName ?? null,
        infoSequence: Math.max(
          heads.get(projectId)?.infoSequence ?? 0,
          pin?.infoSequence ?? 0
        )
      };
      return installHead(projectId, state, author.userId);
    }
    throw integrity(
      'fork',
      'This project kept changing in another tab while it was checked. Reload to try again.'
    );
  }

  const roomAccess: EncryptedRoomAccess = {
    currentHead: (projectId) => heads.get(projectId) ?? null,

    async seal(projectId, document, base) {
      const device = writableDevice();
      if (document.projectId !== projectId) {
        throw new ApiError(404, 'Project not found.', 'PROJECT_NOT_FOUND');
      }
      const material = await currentMaterial(device, projectId);
      await requireOwnEditingRole(projectId, material);
      const baseHashes = await sealingHashes(projectId, base);
      const sealed = await sealDocument(
        device,
        material,
        projectId,
        document,
        base.version,
        base.hash,
        baseHashes,
        base.shareLinks?.set
      );
      const result: EncryptedRoomSealed = {
        envelope: sealed.envelope,
        hash: sealed.hash,
        keyEpoch: sealed.keyEpoch,
        document: sealed.document,
        version: sealed.document.version,
        signature: sealed.signature,
        wrappedVersionKey: sealed.wrappedVersionKey,
        signerDeviceId: sealed.signerDeviceId
      };
      roomSealed.add(result);
      roomSealedHashes.set(result, baseHashes);
      return result;
    },

    openHead: (projectId, record, envelope) =>
      openRoomHead(projectId, record, envelope),

    async accepted(projectId, sealed, base, record) {
      if (
        record.versionHash !== sealed.hash ||
        record.documentVersion !== sealed.version
      ) {
        throw integrity(
          'content',
          'The room stored another version than this browser sent.'
        );
      }
      const stateCode = roomSealed.has(sealed)
        ? (
            await computeProjectStateCode({
              versionHash: fromHex(sealed.hash),
              documentVersion: sealed.version,
              signerKeyHash: list().identityKeyHash
            })
          ).code
        : null;
      const advanced = await pins.advance(userId, projectId, base.hash, {
        headHash: sealed.hash,
        documentVersion: sealed.version,
        keyEpoch: sealed.keyEpoch
      });
      if (!advanced) {
        const current = await pins.read(userId, projectId);
        if (
          current?.headHash !== sealed.hash &&
          (current?.documentVersion ?? 0) >= sealed.version
        ) {
          throw integrity(
            'fork',
            'This browser accepted another version while the room stored this one. Reload to check.'
          );
        }
      }
      const previous = heads.get(projectId);
      const revisionHashes = retainedHashes(
        roomSealedHashes.get(sealed) ?? base.revisionHashes,
        sealed.document
      );
      await withOwnRoomSavePoint(projectId, revisionHashes, sealed.document, {
        documentVersion: sealed.version,
        hash: sealed.hash
      });
      const state: HeadState = {
        stateCode,
        version: sealed.version,
        hash: sealed.hash,
        keyEpoch: sealed.keyEpoch,
        revisionHashes,
        document: sealed.document,
        shareLinks: base.shareLinks ?? null,
        infoName: previous?.infoName ?? null,
        infoSequence: previous?.infoSequence ?? 0
      };
      const ours = roomSealed.delete(sealed);
      const accepted = installHead(projectId, state);
      if (accepted !== state) return accepted;
      // The shelf's name follows the document, as after an account save:
      // through the project info's own chain (slice 4-7), keeping its
      // thumbnail and archived exports.
      if (ours) await syncInfo(projectId, state);
      if (ours) written(projectId, state);
      return state;
    },

    async catchUp(projectId) {
      if (groups.device) await joinProjectGroup(groups, projectId);
    },

    async restoreBlobs(projectId, blobIds) {
      if (!ctx.restoreBlobs) {
        throw new ApiError(
          409,
          'This version names files the account does not hold, and this browser has no copy to store again.',
          'E2EE_BLOB_UNKNOWN'
        );
      }
      await ctx.restoreBlobs(projectId, blobIds);
    }
  };

  const guarded =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await run(...args);
      } catch (error) {
        throw asApiError(error);
      }
    };

  const summaryOf = (
    state: E2eeProjectState,
    name: string
  ): ProjectSummary => ({
    projectId: state.projectId as ProjectSummary['projectId'],
    name,
    revisionCount: state.revisionCount,
    updatedAt: state.updatedAt,
    documentVersion: state.documentVersion,
    organization: state.organization,
    storageFormat: PROJECT_STORAGE_FORMAT_E2EE_V1
  });

  /**
   * A new project from a prepared document: its MLS group at epoch 0, its
   * first version and its first project info, in one write. A copy names
   * its source and the blobs the account copies for it; an adoption, the
   * device project it binds (slice 4-8).
   */
  async function createFrom(
    document: ProjectDocument,
    extra: {
      readonly info: ProjectInfoBody;
      readonly copyFrom?: E2eeCopyFrom;
      readonly adoption?: E2eeAdoption;
      /**
       * A plaintext project's staging (slice 7-2): the group, the first
       * version and the project info go through their own routes, which
       * take ciphertext for a format-1 project from the lease holder.
       */
      readonly staged?: boolean;
      readonly prepare?: StageMigratedProjectRequest['prepare'];
    }
  ): Promise<CreateProjectResponse> {
    const device = writableDevice();
    const projectId = document.projectId;
    let created:
      | {
          sealed: Sealed;
          state: E2eeProjectState;
          infoHash: string;
        }
      | undefined;
    const creating: ProjectGroupContext = {
      ...groups,
      api: {
        ...groups.api,
        // The project row is written together with its group, so until
        // that write lands the Worker knows no such project. To
        // createProjectGroup, which asks for an existing group before
        // building one and again after a failed upload, that is a project
        // without a group yet.
        group: async (id) => {
          try {
            return await groups.api.group(id);
          } catch (error) {
            if (
              error instanceof E2eeApiError &&
              error.status === 404 &&
              error.code === 'PROJECT_NOT_FOUND'
            ) {
              throw new E2eeApiError(
                404,
                error.message,
                'E2EE_GROUP_NOT_FOUND'
              );
            }
            throw error;
          }
        },
        // The group's epoch 0 travels with the project row, its first
        // version and its project info, in one write.
        createGroup: async (id, groupRequest) => {
          const material = await groups.sessions.epochMaterial(
            refOf(device, id)
          );
          const epoch0: Material = {
            keyEpoch: 0,
            projectKey: material.projectKey,
            epochAuthenticator: material.epochAuthenticator
          };
          // A staged project's group goes first, on its own route: its
          // files are stored under it before the first version names them.
          let first = document;
          if (extra.staged) {
            await groups.api.createGroup(id, groupRequest);
            if (extra.prepare) first = await extra.prepare(document);
          }
          const sealed = await sealDocument(
            device,
            epoch0,
            id,
            first,
            0,
            null,
            new Map()
          );
          const firstInfo = await sealInfo(device, epoch0, id, extra.info, 1);
          const metadata = {
            projectId: id,
            group: groupRequest,
            version: {
              expectedVersion: 0,
              signature: sealed.signature,
              wrappedVersionKey: sealed.wrappedVersionKey,
              signerDeviceId: device.deviceId
            },
            info: firstInfo,
            ...(extra.copyFrom ? { copyFrom: extra.copyFrom } : {}),
            ...(extra.adoption ? { adoption: extra.adoption } : {})
          };
          let response;
          if (extra.staged) {
            response = await stagedCreate(id, metadata.version, {
              envelope: sealed.envelope,
              info: firstInfo
            });
          } else {
            try {
              response = await api.create(metadata, sealed.envelope);
            } catch (error) {
              // The request may have landed and its answer been lost: the
              // same bytes again are answered as created (slice 4-8).
              if (error instanceof ApiError) throw error;
              response = await api.create(metadata, sealed.envelope);
            }
          }
          if (response.versionHash !== sealed.hash) {
            throw integrity(
              'content',
              'The account stored another version than this browser sent.'
            );
          }
          if (response.project.projectId !== projectId) {
            throw integrity(
              'content',
              'The account stored the project under another id than this browser chose.'
            );
          }
          created = {
            sealed,
            state: response.project,
            infoHash: toHex(await versionHash(bytes(firstInfo.envelope)))
          };
          return groups.api.group(id);
        }
      }
    };
    // A staged project's group lands on its own, before its files and first
    // version. When one of those fails (a pause, a lost lease, a missing
    // file), createProjectGroup finds this very group on the server and
    // counts the creation as landed; the engine still needs the failure
    // itself, to pause, resume or explain.
    const stagedFailure: { error?: unknown; failed?: true } = {};
    const createWithProject = creating.api.createGroup;
    const staging: ProjectGroupContext = extra.staged
      ? {
          ...creating,
          api: {
            ...creating.api,
            createGroup: (id, groupRequest) =>
              createWithProject(id, groupRequest).catch((error: unknown) => {
                stagedFailure.error = error;
                stagedFailure.failed = true;
                throw error;
              })
          }
        }
      : creating;
    await createProjectGroup(
      staging,
      projectId,
      extra.staged
        ? { replace: true }
        : { newProject: !extra.adoption && !extra.copyFrom }
    );
    if (!created) {
      if (stagedFailure.failed) throw stagedFailure.error;
      throw new Error('The encrypted project was not created.');
    }
    const { sealed, state, infoHash } = created;
    const stateCode = (
      await computeProjectStateCode({
        versionHash: fromHex(sealed.hash),
        documentVersion: sealed.document.version,
        signerKeyHash: list().identityKeyHash
      })
    ).code;
    await pins.advance(userId, projectId, null, {
      headHash: sealed.hash,
      documentVersion: sealed.document.version,
      keyEpoch: 0
    });
    await pins.advanceInfo(userId, projectId, 1, infoHash);
    // The page opens what it just created as its owner's at once rather
    // than "Waiting for project access" until its role read loads (#2912):
    // only the owner this device pinned while creating the group, the same
    // local answer that read gives first, and nothing the server says. A
    // staged migration is left to its read: an abandon drops its group.
    if (
      !extra.staged &&
      (await pinnedProjectOwner(creating, projectId).catch(() => null)) ===
        userId
    )
      rememberKnownProjectOwner(userId, projectId);
    installHead(projectId, {
      stateCode,
      version: sealed.document.version,
      hash: sealed.hash,
      keyEpoch: 0,
      revisionHashes: new Map(),
      document: sealed.document,
      shareLinks: null,
      infoName: extra.info.name,
      infoSequence: 1
    });
    return {
      project: summaryOf(state, sealed.document.name),
      document: sealed.document
    };
  }

  /**
   * The rest of a staged project's epoch 0 (slice 7-2), once its group is
   * stored: the first version on nothing, then the project info, through
   * the routes the migration lease opens for a format-1 project. Answered
   * as a create.
   */
  async function stagedCreate(
    projectId: string,
    version: E2eeVersionUpload,
    sealed: { envelope: Uint8Array; info: E2eeProjectEnvelopeUpload }
  ): Promise<E2eeCreateProjectResponse> {
    const saved = await api.saveDocument(projectId, version, sealed.envelope);
    await api.saveInfo(projectId, sealed.info);
    return {
      ...saved,
      project: {
        projectId,
        documentVersion: saved.version,
        revisionCount: 0,
        lastRevisionId: null,
        updatedAt: saved.updatedAt,
        organization: { status: 'active', pinned: false, sortOrder: 0 }
      }
    };
  }

  /** The browser's checks of a new project's document (ADR-024 Phase 1). */
  function prepared(source: ProjectDocument, name: string): ProjectDocument {
    try {
      return prepareInitialProjectDocument(
        userId as UserId,
        source,
        name,
        MAX_CLOUD_PROJECT_DOCUMENT_BYTES
      );
    } catch (error) {
      throw new ApiError(
        400,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  return {
    stateCode: (projectId) => heads.get(projectId)?.stateCode ?? null,
    createProject: guarded(async (request) => {
      writableDevice();
      const ownerUserId = userId as UserId;
      // A device project saved to the account (decision D2): stored as the
      // page re-homed it; its device-only files follow as blobs.
      if (request.document || request.adoptionProtocolVersion) {
        if (
          request.adoptionProtocolVersion !== 2 ||
          !request.document ||
          !request.localProjectId
        ) {
          throw new ApiError(
            400,
            'This device project cannot be saved to the account as sent.'
          );
        }
        const document = prepared(request.document, request.name);
        return createFrom(document, {
          info: { name: document.name, exports: [] },
          adoption: { localProjectId: request.localProjectId }
        });
      }
      const initial =
        request.initialDocument ??
        createProjectDocument(request.name, ownerUserId, request.units);
      const document = prepared(initial, request.name);
      return createFrom(document, {
        info: { name: document.name, exports: [] }
      });
    }),

    copyProject: guarded(async (request) => {
      writableDevice();
      const sourceProjectId = request.sourceProjectId;
      if (request.document.projectId === sourceProjectId) {
        throw new ApiError(400, 'A copy is a new project.');
      }
      const document = prepared(request.document, request.document.name);
      const projectId = document.projectId;
      // The copy names the source's blobs: the references this page holds
      // from the verified source become the copy's own, keys and all.
      const blobIds = new Set<string>();
      for (const id of importArtifactIds(document)) {
        if (id.startsWith('artifact_local_')) continue;
        const held = blobReferences.get(sourceProjectId, id);
        if (!held) {
          throw new UnstorableDocumentError(E2EE_BLOB_KEY_MISSING_MESSAGE);
        }
        blobReferences.remember(projectId, held.reference, held.checksumSha256);
        blobIds.add(id);
      }
      // A duplicate carries the shelf picture and archived exports; a
      // branch starts from an older save, which neither shows.
      let carried: ProjectInfoBody | null = null;
      if (request.revisionId === undefined) {
        try {
          carried = (await info.read(sourceProjectId)).body;
        } catch {
          carried = null;
        }
      }
      const firstInfo: ProjectInfoBody = {
        name: document.name,
        ...(carried?.thumbnail ? { thumbnail: carried.thumbnail } : {}),
        exports: carried?.exports ?? []
      };
      for (const reference of projectInfoReferences(firstInfo)) {
        blobReferences.remember(projectId, reference);
        blobIds.add(reference.blobId);
      }
      return createFrom(document, {
        info: firstInfo,
        copyFrom: {
          projectId: sourceProjectId,
          blobIds: [...blobIds].sort(),
          ...(request.revisionId === undefined
            ? {}
            : { revisionId: request.revisionId })
        }
      });
    }),

    saveProjectDocument: guarded(async (payload) => {
      const { response } = await writeVersion(
        payload.projectId,
        payload.document,
        payload.expectedVersion,
        null
      );
      return {
        projectId: payload.projectId,
        version: response.version,
        updatedAt: response.updatedAt
      };
    }),

    saveRevision: guarded(async (payload) => {
      const reason = payload.reason.trim();
      const document =
        payload.savedRevisionId === undefined
          ? createSavedRevision(payload.document, reason)
          : payload.document;
      const revisionId =
        payload.savedRevisionId ?? document.revisions.at(-1)!.revisionId;
      return (
        await writeVersion(
          payload.projectId,
          document,
          payload.expectedVersion,
          revisionId
        )
      ).document;
    }),

    loadProject: guarded(async (projectId) => {
      // After a reload the shelf can open a returning member's local copy
      // before the invitation runner has restored its historical keys.
      if (groups.device) {
        const ref = refOf(groups.device, projectId);
        const leaf = await groups.sessions.leaf(ref);
        if (leaf && (await groups.sessions.hasReturn(ref, leaf.signatureKey)))
          await joinProjectByWelcome(groups, projectId);
      }
      return opened(projectId, (await readHead(projectId)).document);
    }),

    loadRevision: guarded(async (projectId, revisionId) => {
      // The pinned head's signed body is what proves a revision belongs.
      const head = heads.get(projectId) ?? (await readHead(projectId));
      const found = await api.revision(projectId, revisionId);
      if (!found) return null;
      const { metadata, envelope } = found;
      const expected = head.revisionHashes.get(revisionId);
      const claimed = metadata.version.versionHash;
      if (claimed !== head.hash && (!expected || toHex(expected) !== claimed)) {
        throw integrity(
          'history',
          'This saved version is not part of the history this browser trusts.'
        );
      }
      const authorship = await authorshipInputs(projectId);
      const author = await authorOf(
        projectId,
        envelope,
        bytes(metadata.version.signature),
        authorship
      );
      const hash = toHex(author.versionHash);
      if (hash !== claimed || author.header.kind !== 'document') {
        throw integrity(
          'history',
          'The saved version the account sent is not the one its history names.'
        );
      }
      await requireAuthority(projectId, author, authorship.deviceLists);
      await requireBinding(author.header, authorship.deviceLists);
      const { document } = await openDocument(
        projectId,
        author.header,
        hash,
        metadata.version.wrappedVersionKey,
        envelope,
        authorship.deviceLists
      );
      // A historical read never moves the pin.
      return opened(projectId, document);
    }),

    recoverRevision: guarded(recoverRevision),

    listRevisions: guarded(async (projectId) => {
      const { revisions, maxRevisions } = await api.revisions(projectId);
      const head = heads.get(projectId) ?? (await readHead(projectId));
      const reasons = new Map<string, string>();
      for (const record of head.document.revisions) {
        reasons.set(record.revisionId, record.reason);
      }
      for (const checkpoint of head.document.checkpoints) {
        reasons.set(checkpoint.revisionId, checkpoint.reason);
      }
      return {
        revisions: revisions.map((revision) => ({
          revisionId: revision.revisionId as never,
          projectId: projectId as never,
          reason: reasons.get(revision.revisionId) ?? 'Saved version',
          createdAt: revision.createdAt,
          ...(revision.authorUserId
            ? { authorUserId: revision.authorUserId as UserId }
            : {}),
          documentBytes: revision.documentBytes
        })),
        maxRevisions
      };
    }),

    projectName,
    info,
    replaced,

    roomAccess: () => roomAccess,

    shareHead: guarded(async (projectId) =>
      shareHeadOf(await readHead(projectId))
    ),

    writeShareLinks: guarded(async (projectId, change) => {
      const head = await readHead(projectId);
      await writeVersion(projectId, head.document, head.version, null, change);
      return shareHeadOf(heads.get(projectId)!);
    }),

    stageMigratedProject: guarded(
      async ({ document: source, info: body, prepare }) => {
        writableDevice();
        if (source.ownerUserId !== userId) {
          throw new ApiError(400, 'Only the owner can encrypt this project.');
        }
        // A migrated project keeps its id, which an older build minted on the
        // server: the account checks, not `prepareInitialProjectDocument`.
        const document = withoutDerivedProjection(source);
        try {
          assertPersistableDocument(document, MAX_CLOUD_PROJECT_DOCUMENT_BYTES);
        } catch (error) {
          throw new ApiError(
            413,
            error instanceof Error ? error.message : String(error)
          );
        }
        return createFrom(document, {
          info: body,
          staged: true,
          ...(prepare ? { prepare } : {})
        });
      }
    ),

    forgetStagedProject: async (projectId) => {
      heads.delete(projectId);
      for (const id of [...authenticators.keys()]) {
        if (id.startsWith(`${projectId} `)) authenticators.delete(id);
      }
      forgetEpochRoles(userId, projectId);
      forgetProjectKeys(userId, projectId);
      await pins.forget?.(userId, projectId);
      await (groups.authorityStore ?? projectAuthorityStore()).forgetProject(
        userId,
        projectId
      );
    },

    revisionMap: guarded(async (projectId) => {
      const head = await readHead(projectId);
      return new Map(
        [...head.revisionHashes].map(([id, hash]) => [id, toHex(hash)])
      );
    })
  };
}

/** The pin type, for callers that inspect what a read accepted. */
export type { ProjectVersionPin };
