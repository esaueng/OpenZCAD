import {
  assertImportSourceCopyRefsComplete,
  copyImportSourceArtifacts,
  importSourceCopyRefs,
  type ImportSourceCopyRef
} from './copy-import-sources';
export {
  hydratedForLoad,
  isUnreadableStoredDocument,
  markUnreadableStoredDocument,
  normalizedForLoad
} from './stored-document';
import {
  isUnreadableStoredDocument,
  normalizedForLoad
} from './stored-document';
import { ProjectObjectStorageError } from './project-storage-snapshot';
import {
  artifactLogicalBytes,
  logicalArtifactDownload,
  stepSourceArchiveMetadataProblem
} from './step-source-archive';
export {
  artifactLogicalBytes,
  compressStepSource,
  gunzipStepSource,
  logicalArtifactDownload,
  MAX_STEP_SOURCE_BYTES,
  STEP_SOURCE_GZIP_ENCODING,
  stepSourceArchiveMetadataProblem
} from './step-source-archive';
export {
  assertImportSourceCopyRefsComplete,
  copyImportedSources,
  copyImportSourceArtifacts,
  importSourceCopyRefs,
  isImportSourceCopyRef,
  MAX_IMPORT_SOURCE_COPY_REFS,
  type ImportCopyDigest,
  type ImportSourceCopyRef
} from './copy-import-sources';
import { projectCopyDocumentDigest } from './copy-document-digest';
export {
  isProjectCopyDocumentDigest,
  projectCopyDocumentDigest
} from './copy-document-digest';
import {
  assertClientAdoption,
  assertClientProjectCopy,
  assertClientSavePoint,
  isClientMintedProjectId,
  SavePointRequestError
} from './client-save-point';
export {
  ADOPTION_CHECKPOINT_REASON,
  assertClientAdoption,
  assertClientProjectCopy,
  assertClientSavePoint,
  isClientMintedProjectId,
  MAX_SAVE_POINT_CLOCK_SKEW_MS,
  SavePointRequestError
} from './client-save-point';
import {
  reconcileCopiedImportSources,
  verifyCopiedImportArchives,
  assertCopiedSourcesArchived,
  type CopiedImportArchive
} from './copied-source-reconciliation';
export {
  copiedImportArchives,
  reconcileCopiedImportSources,
  verifyCopiedImportArchives,
  assertCopiedSourcesArchived,
  type CopiedImportArchive
} from './copied-source-reconciliation';
export {
  decodeProjectStorageBody,
  hasEmbeddedImportPayloads,
  hydrateProjectStorageSnapshot,
  openProjectStorageUpload,
  prepareClientProjectStorageSnapshot,
  prepareProjectStorageSnapshot,
  PROJECT_OBJECT_STORAGE_FORMAT,
  PROJECT_OBJECT_STORAGE_PREFIX,
  PROJECT_OBJECT_STORAGE_VERSION,
  ProjectObjectStorageError,
  ProjectStorageUploadError,
  sha256Hex,
  splitProjectStorageAssets,
  splitProjectStorageUpload,
  type ClientProjectStorage,
  type PreparedProjectStorageSnapshot,
  type ProjectStorageAssetKind,
  type ProjectStorageAssetObject,
  type ProjectStorageAssetReference,
  type ProjectStorageSnapshot,
  type ProjectStorageSplit
} from './project-storage-snapshot';
import type { ClientProjectStorage } from './project-storage-snapshot';
import { importArtifactIds } from './mesh-artifact-discard';
export {
  importArtifactIds,
  isMeshImportArchiveKind,
  meshDiscardCommitGuard
} from './mesh-artifact-discard';
import {
  applyOrganizationUpdate,
  compareProjectSummaries,
  DEFAULT_PROJECT_ORGANIZATION,
  duplicateProjectName,
  importedSourceReferenceOf,
  isPurgeDue,
  MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS,
  MAX_ACCOUNT_STORAGE_BYTES,
  MAX_ACCOUNT_PROJECTS,
  MAX_ACCOUNT_RESERVED_ARTIFACT_BYTES,
  MAX_ARTIFACT_PART_BYTES,
  MAX_ARTIFACT_UPLOAD_BYTES,
  MAX_PERSISTED_DOCUMENT_BYTES,
  documentVersionCanAdvance,
  MAX_PROJECT_REVISIONS,
  MAX_ARTIFACT_UPLOAD_PARTS,
  MAX_THUMBNAIL_BYTES,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
  isAcceptableReferenceImageArtifact,
  nowIso,
  persistedDocumentBytes,
  projectBranchPoint,
  sanitizeFileName,
  toArtifactId,
  toProjectId,
  toUploadSessionId,
  type AccountStorageUsage,
  type ListRevisionsResponse,
  type ProjectBranchPoint,
  type RevisionId,
  type ArtifactMetadataResponse,
  type ArtifactRecord,
  type CreateProjectRequest,
  type CreateProjectResponse,
  type CreateUploadSessionRequest,
  type CompleteMultipartUploadRequest,
  type CreateMultipartUploadResponse,
  type CreateUploadSessionResponse,
  type UploadedArtifactPart,
  type DuplicateProjectRequest,
  type FinalizeArtifactRequest,
  type ListArtifactsResponse,
  type ListProjectsResponse,
  type ProjectDocument,
  type ProjectInvitationSummary,
  type ProjectMemberRole as SharedProjectMemberRole,
  type ProjectSharingResponse,
  type ProjectShareLinkMode,
  type ProjectShareLinkSummary,
  type ProjectId,
  type ProjectOrganization,
  type ProjectSummary,
  type ReorderProjectsRequest,
  type SaveProjectDocumentRequest,
  type SaveProjectDocumentResponse,
  type SaveRevisionRequest,
  type UpdateProjectRequest,
  type UploadSessionRecord,
  type UserId
} from '@openzcad/shared';
import {
  adoptProjectDocument,
  assertStorableDocument,
  reidentifyProjectDocument,
  createSavedRevision,
  createProjectDocument,
  duplicateProjectDocument,
  frozenShareDocumentProblem,
  isTweakableWithoutHistory,
  normalizeDocument,
  sharedProjectSnapshotDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';

export const UPLOAD_SESSION_TTL_MS = 15 * 60 * 1000;

export const PROJECT_ACCESS_ROLES = ['owner', 'editor', 'viewer'] as const;
export type ProjectAccessRole = (typeof PROJECT_ACCESS_ROLES)[number];
export type ProjectMemberRole = SharedProjectMemberRole;

export const PROJECT_MEMBER_CAP = 50;
export const PROJECT_ACTIVE_INVITATION_CAP = 25;
export const PROJECT_INVITATION_RATE_LIMIT = 10;
export const PROJECT_INVITATION_RATE_WINDOW_SECONDS = 60 * 60;

export type ProjectSharingErrorCode =
  | 'INVITATION_NOT_FOUND'
  | 'INVITATION_EXISTS'
  | 'INVITATION_LIMIT'
  | 'INVITATION_RATE_LIMIT'
  | 'MEMBER_NOT_FOUND'
  | 'MEMBER_LIMIT'
  | 'OWNER_IMMUTABLE'
  | 'SHARE_LINK_NOT_FOUND'
  | 'SHARE_LINK_LIMIT'
  | 'SHARE_LINK_LABEL_UNAVAILABLE'
  | 'SHARE_LINK_COMMENTS_UNAVAILABLE'
  | 'SHARE_LINK_HISTORY_UNAVAILABLE'
  | 'SHARE_LINK_SNAPSHOT_INVALID'
  | 'SHARE_LINK_SNAPSHOT_TOO_LARGE';

export class ProjectSharingError extends Error {
  constructor(
    readonly code: ProjectSharingErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ProjectSharingError';
  }
}

export interface CreateProjectInvitationInput {
  invitationId: string;
  email: string;
  role: ProjectMemberRole;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  /** Admitting session, checked in the statement that stores the invitation. */
  sessionGuard?: ProjectWriteOptions['sessionGuard'];
}

export interface CreateProjectShareLinkInput {
  shareLinkId: string;
  mode: ProjectShareLinkMode;
  /**
   * The bare token hash for a link to the live project; for a link without
   * history, one in the frozen domain
   * ({@link FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX}). The other kind is refused.
   */
  tokenHash: string;
  createdAt: number;
  /** Admitting session, checked in the statement that stores the link. */
  sessionGuard?: ProjectWriteOptions['sessionGuard'];
  /** Already normalized (normalizeShareLinkLabel); absent or null when unnamed. */
  label?: string | null;
  /** L08: a commenter link. */
  comments?: boolean;
  /**
   * L08: the link shares the finished model without its history, and this
   * is that model ({@link frozenShareSnapshot}). Absent for a link to the
   * live project.
   */
  frozenDocument?: ProjectDocument;
}

/**
 * L08: a link without history keeps its token hash in a domain of its own.
 * A link to the live project stores the bare SHA-256 of its token, and that
 * is all a Worker from before such links looks up (and all the asset and
 * import-source reads ever look up). A frozen link stores this prefix and a
 * digest computed over a different input, so no lookup of a bare hash can
 * resolve one: a rolled-back Worker, or one whose schema probe still says
 * migration 0065 is missing, answers 404 for its token rather than serving
 * the live project. Migration 0065's triggers hold a row to its domain.
 */
export const FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX = 'frozen-v1:';

/** Whether a stored token hash is in the frozen-link domain. */
export function isFrozenShareLinkTokenHash(tokenHash: string): boolean {
  return tokenHash.startsWith(FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX);
}

/**
 * Refuses a link whose token hash is in the wrong domain for its kind,
 * before anything is stored.
 */
export function assertShareLinkTokenHashDomain(
  tokenHash: string,
  frozen: boolean
): void {
  if (isFrozenShareLinkTokenHash(tokenHash) !== frozen)
    throw new ProjectSharingError(
      'SHARE_LINK_SNAPSHOT_INVALID',
      frozen
        ? 'A link without history needs a token of its own kind.'
        : 'Only a link without history takes that kind of token.'
    );
}

/**
 * The document a link without history may store and serve for `projectId`:
 * the share projection of `value`, and only when it holds imported solids
 * and nothing of the project's history. Checked when stored and again
 * whenever it is served, so nothing else can leave through such a link.
 */
export function frozenShareSnapshot(
  value: unknown,
  projectId: string
): ProjectDocument {
  let problem: string | null;
  let document: ProjectDocument | undefined;
  try {
    document = sharedProjectSnapshotDocument(assertStorableDocument(value));
    problem =
      document.projectId === projectId
        ? frozenShareDocumentProblem(document)
        : 'It belongs to another project.';
  } catch (error) {
    problem = error instanceof Error ? error.message : 'It cannot be read.';
  }
  if (problem !== null || !document)
    throw new ProjectSharingError(
      'SHARE_LINK_SNAPSHOT_INVALID',
      `The model could not be shared without its history. ${problem}`
    );
  return document;
}

/**
 * L08: the mode of a link without history follows the model it shares: one
 * that carries its parameters may be tweaked, imported solids only viewed.
 */
export function frozenShareLinkMode(
  document: ProjectDocument
): ProjectShareLinkMode {
  return isTweakableWithoutHistory(document) ? 'tweak' : 'view';
}

/**
 * A shared project resolved purely by token hash. The token IS the
 * authorization, so no user identity participates in this read. `document`
 * is always {@link sharedProjectSnapshotDocument}'s projection.
 */
export interface SharedProjectSnapshot {
  projectId: string;
  name: string;
  mode: ProjectShareLinkMode;
  /** L08: a commenter link. */
  comments?: boolean;
  /** L08: false when `document` is the frozen model of a link without history. */
  history?: false;
  document: ProjectDocument;
}

/**
 * What an anonymous share link serves; it moved to `@openzcad/document-core`
 * so browsers build the same projection for encrypted share snapshots.
 */
export { sharedProjectSnapshotDocument };

/** One decoded import-source asset served to a share-link visitor. */
export interface SharedProjectAssetDownload {
  assetId: string;
  projectId: string;
  kind: 'step-source' | 'mesh-payload';
  contentType: string;
  body: ArrayBuffer;
}

/** A STEP import referenced by a shared document, served without an account session. */
export interface SharedProjectImportDownload {
  contentType: string;
  bytes?: number;
  body: ArtifactBody;
}

/**
 * Grant only source artifacts the shared model currently uses. Undo history
 * is deliberately not consulted: an import the owner deleted before sharing
 * is not part of what they shared.
 */
export function sharedDocumentReferencesImport(
  document: ProjectDocument,
  artifactId: string
): boolean {
  for (const node of Object.values(document.nodes)) {
    if (
      node.kind === 'feature' &&
      importedSourceReferenceOf(node.data) !== undefined &&
      (node.data as { artifactId: string }).artifactId === artifactId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Authorization resolved from the immutable project owner plus any explicit
 * membership. Callers may forward `role`, but must not accept it from clients.
 */
export interface ProjectAccess {
  projectId: string;
  ownerUserId: UserId;
  role: ProjectAccessRole;
  /**
   * The project's storage format (ADR-024 Phase 4). Absent from stores that
   * predate formats, which hold plaintext; see `assertPlaintextProject`.
   */
  storageFormat?: number;
}

export {
  assertPlaintextProject,
  assertShareableProject,
  EncryptedProjectSharingError,
  EncryptedProjectsRequiredError,
  PlaintextProjectFrozenError,
  PqEncryptionRequiredError,
  isPlaintextStorageFormat,
  ProjectFormatUnsupportedError,
  ProjectMigratingError
} from './project-format';

/**
 * Deliberately covers both missing and unauthorized projects so callers can
 * preserve indistinguishable 404 behavior.
 */
/**
 * A save state the caller named is no longer stored. Distinct from
 * {@link ProjectNotFoundError} because the project is right there — telling
 * somebody their project does not exist when a pruned save is what went
 * missing sends them looking for the wrong problem.
 */
export class RevisionNotFoundError extends Error {
  constructor(
    readonly projectId: string,
    readonly revisionId: string
  ) {
    super('That save state is no longer stored for this project.');
    this.name = 'RevisionNotFoundError';
  }
}

/**
 * Artifact bytes as a download hands them over. Backends holding the object
 * in memory return an ArrayBuffer; object-storage backends stream the body so
 * a multi-hundred-MB artifact never has to fit in Worker memory at once.
 */
export type ArtifactBody = ArrayBuffer | ReadableStream<Uint8Array>;

export class ProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`Project ${projectId} not found.`);
    this.name = 'ProjectNotFoundError';
  }
}

export class ArtifactStorageError extends Error {
  constructor(message = 'Artifact storage is unavailable.') {
    super(message);
    this.name = 'ArtifactStorageError';
  }
}

/**
 * The upload session a part or completion names is gone or past its expiry.
 * Still a 503 storage refusal on the wire, but with its own code: no retry of
 * the same request can succeed, so the uploader stops instead of re-sending
 * the part (`sourceUploadFailure.ts`).
 */
export const UPLOAD_SESSION_EXPIRED_CODE = 'UPLOAD_SESSION_EXPIRED';

export class UploadSessionExpiredError extends ArtifactStorageError {
  readonly code = UPLOAD_SESSION_EXPIRED_CODE;
  constructor(message = 'Upload session was not found or expired.') {
    super(message);
    this.name = 'UploadSessionExpiredError';
  }
}

/**
 * A file would take the account over its one storage allowance (files and
 * projects share it). Waiting changes nothing — the remedy is deleting files
 * or projects, so the limit travels with the error for the client to name.
 */
export class ArtifactQuotaError extends Error {
  readonly limitBytes: number;

  constructor(limitBytes: number) {
    super('Account storage limit reached.');
    this.name = 'ArtifactQuotaError';
    this.limitBytes = limitBytes;
  }
}

export class ProjectQuotaError extends Error {
  constructor(
    readonly kind: 'count' | 'storage',
    readonly limit: number
  ) {
    super(
      kind === 'count'
        ? `Account project limit of ${limit} reached.`
        : `Account storage limit of ${limit} bytes reached.`
    );
    this.name = 'ProjectQuotaError';
  }
}

/**
 * A save refused only because replaced heads are still being pruned: each
 * attempt prunes a bounded number, so retrying makes progress (migration
 * 0049). Retryable, unlike {@link ProjectQuotaError}.
 */
export class ProjectStorageCleanupPendingError extends Error {
  constructor() {
    super('Freeing space from earlier saves. Try again in a moment.');
    this.name = 'ProjectStorageCleanupPendingError';
  }
}

/**
 * The account a write was admitted for no longer exists: a full erasure
 * finished after the request was authenticated (#2622). Nothing was
 * stored; the session is gone with the account.
 */
export class ProjectOwnerGoneError extends Error {
  constructor() {
    super('Sign in again to save this project.');
    this.name = 'ProjectOwnerGoneError';
  }
}

export class RevisionConflictError extends Error {
  constructor(
    readonly projectId: string,
    readonly currentVersion: number
  ) {
    super(`Project ${projectId} has a newer remote revision.`);
    this.name = 'RevisionConflictError';
  }
}

export class RevisionIdCollisionError extends Error {
  constructor() {
    super('Revision ID conflicts with an existing save state.');
    this.name = 'RevisionIdCollisionError';
  }
}

/** An account already holds the requested model; reconcile using its ID. */
export class ProjectAdoptionError extends Error {
  constructor(
    readonly code: 'ALREADY_ADOPTED' | 'PROJECT_ID_TAKEN',
    message: string,
    readonly projectId?: string
  ) {
    super(message);
    this.name = 'ProjectAdoptionError';
  }
}

/**
 * A document too big for the store to hold. Distinct from a transport failure
 * on purpose: retrying will never help, and the client has to say so instead of
 * leaving the user waiting for a sync that cannot happen.
 */
export class DocumentTooLargeError extends Error {
  constructor(
    readonly bytes: number,
    readonly limitBytes: number
  ) {
    super(
      `Document is ${bytes} bytes; the account stores at most ${limitBytes}.`
    );
    this.name = 'DocumentTooLargeError';
  }
}

/**
 * The checks a browser-built new project gets before the account stores it
 * (ADR-024 Phase 1): the creator owns it, it carries the requested name and an
 * id `createId` could have minted. The id is kept — later phases bind it into
 * the encrypted envelope — so whether it is free is the store's check.
 */
export function prepareInitialProjectDocument(
  userId: UserId,
  source: ProjectDocument,
  name: string,
  limitBytes = MAX_PERSISTED_DOCUMENT_BYTES
): ProjectDocument {
  if (!isClientMintedProjectId(source.projectId)) {
    throw new SavePointRequestError('The new project id is malformed.');
  }
  if (source.ownerUserId !== userId) {
    throw new SavePointRequestError(
      'A new project must belong to its creator.'
    );
  }
  if (source.name !== name) {
    throw new SavePointRequestError(
      'The new project name does not match the request.'
    );
  }
  // Stored as the browser built it (ADR-024 Phase 1).
  const document = withoutDerivedProjection(source);
  assertPersistableDocument(document, limitBytes);
  return document;
}

/** A client-chosen project id that already names a project, anyone's. */
export function projectIdTaken(): ProjectAdoptionError {
  return new ProjectAdoptionError(
    'PROJECT_ID_TAKEN',
    'That project id is already in use. Create the project again.'
  );
}

/** @throws DocumentTooLargeError when the serialized document exceeds the cap. */
export function assertPersistableDocument(
  document: ProjectDocument,
  limitBytes = MAX_PERSISTED_DOCUMENT_BYTES
): void {
  const bytes = persistedDocumentBytes(document);
  if (bytes > limitBytes) {
    throw new DocumentTooLargeError(bytes, limitBytes);
  }
}

/** One retained save state in {@link InMemoryPersistenceService}. */
interface StoredRevision {
  revisionId: RevisionId;
  reason: string;
  createdAt: string;
  authorUserId: UserId;
  documentBytes: number;
  document: ProjectDocument;
}

/** How a document write reached the account. */
export interface ProjectWriteOptions {
  /**
   * The browser's storage projection of the document, verified by the
   * Worker (ADR-024 Phase 1). Stores without object storage ignore it.
   */
  storage?: ClientProjectStorage;
  /**
   * The account keeps its shelf state sealed (ADR-024 amendment
   * 2026-11-14): a copy starts at the default order instead of beside its
   * source. Read by `duplicateProject` only.
   */
  sealedShelfState?: boolean;
  /**
   * A condition the plaintext project insert carries in its own statement
   * (ADR-024 stage (b), #2618): when it does not hold as the row is
   * written, the insert aborts with everything written beside it and the
   * store throws `PqEncryptionRequiredError`. Read by `createProject` and
   * `duplicateProject` on a database with migration 0031.
   */
  plaintextInsertGuard?: { sql: string; bindings: readonly unknown[] };
  /**
   * That the session which admitted the write is still live, as a SQL
   * condition the final head update carries in its own statement: a save
   * that waited across sign-out, token revocation or profile deletion
   * changes nothing. Read by `saveRevision` and `saveDocument`, and by
   * `createProject` and `duplicateProject` for the project's insert.
   */
  sessionGuard?: WriteSessionGuard;
}

/**
 * That the session which admitted a write is still live, as a SQL condition
 * the write's own statement carries: a request that waited (on a body its
 * sender paced, say) while its session ended changes nothing.
 */
export interface WriteSessionGuard {
  readonly sql: string;
  readonly bindings: readonly unknown[];
  /**
   * The same session as a collaboration room is told of it
   * (`x-openzcad-write-credential`: a token hash, never the token), for a
   * write the project's room makes on the caller's behalf.
   */
  readonly roomCredential?: string;
}

/** The admitting session of a write that takes no other option. */
export interface GuardedWriteOptions {
  sessionGuard?: WriteSessionGuard;
}

/**
 * The session which admitted a write ended before the write landed, so
 * nothing was stored. The route answers 401.
 */
export class WriteSessionEndedError extends Error {
  constructor() {
    super('Your session expired. Sign in again.');
    this.name = 'WriteSessionEndedError';
  }
}

/** A project as a caller listed it: its id and its instance (migration 0056). */
export interface OwnedProjectInstance {
  projectId: string;
  /** Null for a project stored before migration 0056, or before it. */
  instance: string | null;
}

export interface PersistenceService {
  requireProjectRead(userId: UserId, projectId: string): Promise<ProjectAccess>;
  getProjectVersion(userId: UserId, projectId: string): Promise<number>;
  requireProjectEdit(userId: UserId, projectId: string): Promise<ProjectAccess>;
  requireProjectOwner(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess>;
  listProjectSharing(
    ownerUserId: UserId,
    projectId: string,
    now: number
  ): Promise<ProjectSharingResponse>;
  createProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectInvitationInput
  ): Promise<ProjectInvitationSummary>;
  revokeProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    invitationId: string,
    revokedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void>;
  updateProjectMemberRole(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    role: ProjectMemberRole,
    updatedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void>;
  removeProjectMember(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    removedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void>;
  acceptProjectInvitation(
    userId: UserId,
    email: string,
    tokenHash: string,
    acceptedAt: number,
    options?: GuardedWriteOptions
  ): Promise<{ projectId: string; role: ProjectMemberRole }>;
  createProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectShareLinkInput
  ): Promise<ProjectShareLinkSummary>;
  /** Unrevoked links, including expired ones so owners can revoke them; no token hashes. */
  listProjectShareLinks(
    ownerUserId: UserId,
    projectId: string
  ): Promise<ProjectShareLinkSummary[]>;
  revokeProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    revokedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void>;
  /** Names an unrevoked link (label already normalized; null clears it). */
  renameProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    label: string | null,
    options?: GuardedWriteOptions
  ): Promise<ProjectShareLinkSummary>;
  /**
   * L08: replaces the frozen model of an unrevoked link without history
   * (the owner's Update). A link to the live project is refused.
   */
  updateProjectShareLinkSnapshot(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    document: ProjectDocument,
    updatedAt: number,
    options?: GuardedWriteOptions
  ): Promise<ProjectShareLinkSummary>;
  /**
   * Resolves an unrevoked, unexpired share link and loads its project document with the
   * derived projection stripped. Unknown, revoked and expired tokens are equally null
   * so the route can stay an indistinguishable 404.
   *
   * `tokenHash` (the bare hash) resolves only a link to the live project.
   * A link without history resolves only by `frozenTokenHash`, its own
   * domain; without one, such a link is not found.
   */
  loadSharedProjectByTokenHash(
    tokenHash: string,
    frozenTokenHash?: string
  ): Promise<SharedProjectSnapshot | null>;
  /**
   * Serves one import-source asset to a share-link visitor, only when the
   * asset belongs to the unrevoked link's own project.
   */
  loadSharedProjectAsset(
    tokenHash: string,
    assetId: string
  ): Promise<SharedProjectAssetDownload | null>;
  loadSharedProjectImportSource(
    tokenHash: string,
    artifactId: string
  ): Promise<SharedProjectImportDownload | null>;
  listProjects(userId: UserId): Promise<ListProjectsResponse>;
  /**
   * `options.storage` is a browser-split write the Worker already verified
   * (ADR-024 Phase 1); `request.document` is then its hydrated document.
   */
  createProject(
    userId: UserId,
    request: CreateProjectRequest,
    options?: ProjectWriteOptions
  ): Promise<CreateProjectResponse>;
  /**
   * Copies a project, including its feature history, into a new one.
   * @throws ProjectNotFoundError when the source does not exist.
   */
  duplicateProject(
    userId: UserId,
    request: DuplicateProjectRequest,
    options?: ProjectWriteOptions
  ): Promise<CreateProjectResponse>;
  /**
   * Moves a project between shelves, pins it, or repositions it.
   * @throws ProjectNotFoundError when the project does not exist.
   */
  updateProject(
    userId: UserId,
    request: UpdateProjectRequest,
    options?: GuardedWriteOptions
  ): Promise<ProjectSummary>;
  /**
   * Clears a project's readable pin, manual order and archive (ADR-024
   * amendment 2026-11-14), once its account's sealed library record holds
   * them. One conditional write against the row as it stands: the archive
   * is cleared only while the row is still archived, and the trash (status
   * 'deleted', its time) is never changed, so a project trashed meanwhile
   * on another device stays in the trash.
   * @throws ProjectNotFoundError when the account does not own the project.
   */
  resetProjectShelfState(
    userId: UserId,
    projectId: string,
    options?: GuardedWriteOptions
  ): Promise<ProjectSummary>;
  /** Renumbers the listed projects into the order they are given. */
  reorderProjects(
    userId: UserId,
    request: ReorderProjectsRequest,
    options?: GuardedWriteOptions
  ): Promise<ListProjectsResponse>;
  /**
   * Destroys a project and everything hanging off it, with no recycle bin.
   * @throws ProjectNotFoundError when the project does not exist.
   */
  deleteProject(
    userId: UserId,
    projectId: string,
    options?: GuardedWriteOptions
  ): Promise<void>;
  /**
   * Destroys every project owned by this account, preserving shared
   * projects. With `instances`, only those projects, each only while it is
   * still the instance listed (migration 0056): never a project created
   * again under one of their ids since.
   */
  deleteOwnedProjects(
    userId: UserId,
    instances?: readonly OwnedProjectInstance[]
  ): Promise<ProjectId[]>;
  /** Destroys deleted projects whose retention window has run out. */
  purgeExpiredProjects(
    userId: UserId,
    options?: GuardedWriteOptions
  ): Promise<ProjectId[]>;
  /** Removes expired upload bytes and their tracking records. */
  purgeExpiredUploadSessions(): Promise<number>;
  loadProject(
    userId: UserId,
    projectId: string
  ): Promise<ProjectDocument | null>;
  /** @throws ProjectNotFoundError when the project does not exist. */
  saveRevision(
    userId: UserId,
    request: SaveRevisionRequest,
    options?: ProjectWriteOptions
  ): Promise<ProjectDocument>;
  /**
   * The project's retained save states, newest first, without their documents.
   *
   * Read access, not edit: a viewer may look through the history and branch a
   * save into a project of their own, which touches nothing here.
   *
   * @throws ProjectNotFoundError when the project does not exist.
   */
  listRevisions(
    userId: UserId,
    projectId: string
  ): Promise<ListRevisionsResponse>;
  /**
   * One retained save state's document, or null when retention has already
   * dropped it. A checkpoint recorded in a document outlives the stored
   * snapshot it names, so "gone" is an ordinary answer here rather than an
   * error.
   */
  loadRevision(
    userId: UserId,
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument | null>;
  /**
   * A fenced document write that adds no revision. Continuous sync uses this;
   * explicit checkpoints use {@link PersistenceService.saveRevision}.
   *
   * @throws ProjectNotFoundError when the project does not exist.
   * @throws RevisionConflictError when the account has moved on.
   * @throws DocumentTooLargeError when the document exceeds the store's cap.
   */
  saveDocument(
    userId: UserId,
    request: SaveProjectDocumentRequest,
    options?: ProjectWriteOptions
  ): Promise<SaveProjectDocumentResponse>;
  /** What this account currently stores, and the limits it is measured against. */
  getStorageUsage(userId: UserId): Promise<AccountStorageUsage>;
  createUploadSession(
    userId: UserId,
    request: CreateUploadSessionRequest,
    /**
     * ADR-024 Phase 7, slice 7-3: a decrypted file of an encrypted project
     * its owner is turning back into plaintext, under the decrypt lease this
     * SQL fence names; the session records that lease (`leaseId`) and
     * advances only under it. Stores without D1 ignore it.
     */
    options?: GuardedWriteOptions & {
      decryptStaging?: {
        sql: string;
        binds: readonly unknown[];
        leaseId: string;
      };
    }
  ): Promise<CreateUploadSessionResponse>;
  /** Validates a pending binary upload before the Worker reads its body. */
  preflightUploadBody(
    userId: UserId,
    uploadSessionId: string,
    part?: { uploadId: string; partNumber: number }
  ): Promise<void>;
  putUpload(
    userId: UserId,
    uploadSessionId: string,
    body: ArrayBuffer,
    options?: GuardedWriteOptions
  ): Promise<void>;
  /**
   * Starts a chunked upload into the session's object key. Bodies above the
   * single-PUT ceiling use this; the parts are stitched into one object at
   * completion, after which {@link PersistenceService.finalizeArtifact}
   * proceeds exactly as for a single PUT.
   */
  createMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    options?: GuardedWriteOptions
  ): Promise<CreateMultipartUploadResponse>;
  putUploadPart(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    partNumber: number,
    body: ArrayBuffer,
    options?: GuardedWriteOptions
  ): Promise<UploadedArtifactPart>;
  completeMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    request: CompleteMultipartUploadRequest,
    options?: GuardedWriteOptions
  ): Promise<void>;
  /**
   * Discards an in-flight chunked upload's stored parts. Idempotent: aborting
   * an unknown or already-completed upload id is a no-op, so a client can
   * always abort on its failure path without checking how far it got.
   */
  abortMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    options?: GuardedWriteOptions
  ): Promise<void>;
  finalizeArtifact(
    userId: UserId,
    request: FinalizeArtifactRequest,
    options?: GuardedWriteOptions
  ): Promise<ArtifactRecord | null>;
  /** Remove a cancelled mesh upload only while no saved model needs it.
   * The default is payload-only; original cleanup must specify its exact kind. */
  discardMeshPayload(
    userId: UserId,
    projectId: string,
    artifactId: string,
    originalKind?: 'stl-import' | 'mesh-import' | 'reference-image',
    options?: GuardedWriteOptions
  ): Promise<{ deleted: boolean }>;
  listArtifacts(
    userId: UserId,
    projectId: string
  ): Promise<ListArtifactsResponse>;
  getArtifactMetadata(
    userId: UserId,
    artifactId: string
  ): Promise<ArtifactMetadataResponse>;
  downloadArtifact(
    userId: UserId,
    artifactId: string
  ): Promise<{ artifact: ArtifactRecord; body: ArtifactBody } | null>;
}

export class InMemoryPersistenceService implements PersistenceService {
  /**
   * The account's one storage allowance, for projects and files alike,
   * injectable so tests can exercise the quota without allocating gigabytes.
   * Production construction never passes it.
   */
  private readonly storageLimitBytes: number;

  constructor(storageLimitBytes: number = MAX_ACCOUNT_STORAGE_BYTES) {
    this.storageLimitBytes = storageLimitBytes;
  }

  private readonly projects = new Map<string, ProjectDocument>();
  private readonly discardedMeshArtifacts = new Map<string, string>();
  private readonly projectAdoptions = new Map<UserId, Map<string, string>>();
  private readonly projectMembers = new Map<
    string,
    Map<
      UserId,
      { role: ProjectMemberRole; createdAt: number; updatedAt: number }
    >
  >();
  private readonly projectInvitations = new Map<
    string,
    CreateProjectInvitationInput & {
      projectId: string;
      invitedByUserId: UserId;
      acceptedAt: number | null;
      acceptedByUserId: UserId | null;
      revokedAt: number | null;
    }
  >();
  private readonly invitationRateEvents = new Map<string, number[]>();
  private readonly projectShareLinks = new Map<
    string,
    CreateProjectShareLinkInput & {
      projectId: string;
      createdByUserId: UserId;
      revokedAt: number | null;
      frozenAt?: number;
    }
  >();
  private readonly organization = new Map<string, ProjectOrganization>();
  /**
   * Stored save states per project, newest last, bounded exactly as the
   * account's are.
   *
   * These hold their documents. The development server runs on this service
   * with no D1 behind it, and a history panel that cannot open the save it
   * lists is worse than no panel — so "in-memory" has to mean the same
   * behaviour in less durable storage, not less behaviour.
   */
  private readonly revisions = new Map<string, StoredRevision[]>();
  private readonly artifacts = new Map<string, ArtifactRecord>();
  private readonly uploads = new Map<string, UploadSessionRecord>();
  private readonly uploadBodies = new Map<string, ArrayBuffer>();
  /** In-flight chunked uploads: `${sessionId}:${uploadId}` → part bodies. */
  private readonly multipartParts = new Map<string, Map<number, ArrayBuffer>>();
  private readonly activeMultipartUploads = new Map<string, string>();
  private readonly completedMultipartUploads = new Map<string, string>();
  private readonly projectCopyCleanupClaims = new Set<string>();
  private readonly copiedImportSourceArchives = new Map<
    string,
    CopiedImportArchive[]
  >();

  async requireProjectRead(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    return this.resolveProjectAccess(userId, projectId);
  }

  async getProjectVersion(userId: UserId, projectId: string): Promise<number> {
    this.resolveProjectAccess(userId, projectId);
    return this.projects.get(projectId)!.version;
  }

  async requireProjectEdit(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    const access = this.resolveProjectAccess(userId, projectId);
    if (
      access.role === 'viewer' ||
      this.projectCopyCleanupClaims.has(projectId)
    ) {
      throw new ProjectNotFoundError(projectId);
    }
    return access;
  }

  async requireProjectOwner(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    const access = this.resolveProjectAccess(userId, projectId);
    if (access.role !== 'owner') {
      throw new ProjectNotFoundError(projectId);
    }
    return access;
  }

  /**
   * Additive primitive for invitation/member route work. The immutable owner
   * is deliberately not represented in the membership map.
   */
  async setProjectMemberRole(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    role: ProjectMemberRole | null
  ): Promise<void> {
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    if (memberUserId === access.ownerUserId) {
      throw new Error('The project owner cannot be stored as a member.');
    }
    let members = this.projectMembers.get(projectId);
    if (!members) {
      members = new Map();
      this.projectMembers.set(projectId, members);
    }
    const timestamp = Math.floor(Date.now() / 1000);
    if (role === null) {
      members.delete(memberUserId);
    } else {
      const existing = members.get(memberUserId);
      members.set(memberUserId, {
        role,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp
      });
    }
  }

  async listProjectSharing(
    ownerUserId: UserId,
    projectId: string,
    now: number
  ): Promise<ProjectSharingResponse> {
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    const members = Array.from(
      this.projectMembers.get(projectId)?.entries() ?? []
    ).map(([userId, member]) => ({
      userId,
      email: null,
      role: member.role,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt
    }));
    const invitations = Array.from(this.projectInvitations.values())
      .filter(
        (invitation) =>
          invitation.projectId === projectId &&
          invitation.acceptedAt === null &&
          invitation.revokedAt === null &&
          invitation.expiresAt >= now
      )
      .map(toInvitationSummary);
    return {
      projectId,
      ownerUserId: access.ownerUserId,
      members,
      invitations
    };
  }

  async createProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectInvitationInput
  ): Promise<ProjectInvitationSummary> {
    await this.requireProjectOwner(ownerUserId, projectId);
    if (this.organizationOf(projectId).status === 'deleted') {
      throw new ProjectNotFoundError(projectId);
    }
    const rateKey = ownerUserId;
    const windowStart =
      input.createdAt - PROJECT_INVITATION_RATE_WINDOW_SECONDS;
    const recent = (this.invitationRateEvents.get(rateKey) ?? []).filter(
      (timestamp) => timestamp >= windowStart
    );
    if (recent.length >= PROJECT_INVITATION_RATE_LIMIT) {
      throw new ProjectSharingError(
        'INVITATION_RATE_LIMIT',
        'Too many project invitations were created recently.'
      );
    }
    const active = Array.from(this.projectInvitations.values()).filter(
      (invitation) =>
        invitation.projectId === projectId &&
        invitation.acceptedAt === null &&
        invitation.revokedAt === null &&
        invitation.expiresAt >= input.createdAt
    );
    if (active.length >= PROJECT_ACTIVE_INVITATION_CAP) {
      throw new ProjectSharingError(
        'INVITATION_LIMIT',
        'This project has too many active invitations.'
      );
    }
    if (active.some((invitation) => invitation.email === input.email)) {
      throw new ProjectSharingError(
        'INVITATION_EXISTS',
        'An active invitation already exists for that email.'
      );
    }
    const invitation = {
      ...input,
      projectId,
      invitedByUserId: ownerUserId,
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null
    };
    this.projectInvitations.set(input.invitationId, invitation);
    recent.push(input.createdAt);
    this.invitationRateEvents.set(rateKey, recent);
    return toInvitationSummary(invitation);
  }

  async revokeProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    invitationId: string,
    revokedAt: number
  ): Promise<void> {
    await this.requireProjectOwner(ownerUserId, projectId);
    const invitation = this.projectInvitations.get(invitationId);
    if (
      !invitation ||
      invitation.projectId !== projectId ||
      invitation.acceptedAt !== null ||
      invitation.revokedAt !== null
    ) {
      throw new ProjectSharingError(
        'INVITATION_NOT_FOUND',
        'Project invitation not found.'
      );
    }
    invitation.revokedAt = revokedAt;
  }

  async updateProjectMemberRole(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    role: ProjectMemberRole,
    updatedAt: number
  ): Promise<void> {
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    if (memberUserId === access.ownerUserId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'Project ownership cannot be changed.'
      );
    }
    const member = this.projectMembers.get(projectId)?.get(memberUserId);
    if (!member) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
    member.role = role;
    member.updatedAt = updatedAt;
  }

  async removeProjectMember(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    _removedAt: number
  ): Promise<void> {
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    if (memberUserId === access.ownerUserId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'Project ownership cannot be changed.'
      );
    }
    if (!this.projectMembers.get(projectId)?.delete(memberUserId)) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
  }

  async acceptProjectInvitation(
    userId: UserId,
    email: string,
    tokenHash: string,
    acceptedAt: number
  ): Promise<{ projectId: string; role: ProjectMemberRole }> {
    const invitation = Array.from(this.projectInvitations.values()).find(
      (candidate) =>
        candidate.tokenHash === tokenHash &&
        candidate.email === email &&
        candidate.acceptedAt === null &&
        candidate.revokedAt === null &&
        candidate.expiresAt >= acceptedAt
    );
    if (!invitation) {
      throw new ProjectSharingError(
        'INVITATION_NOT_FOUND',
        'Project invitation is invalid or expired.'
      );
    }
    const access = this.resolveProjectAccess(
      invitation.invitedByUserId,
      invitation.projectId
    );
    if (this.organizationOf(invitation.projectId).status === 'deleted') {
      throw new ProjectSharingError(
        'INVITATION_NOT_FOUND',
        'Project invitation is invalid or expired.'
      );
    }
    if (access.ownerUserId === userId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'The project owner cannot accept a membership invitation.'
      );
    }
    let members = this.projectMembers.get(invitation.projectId);
    if (!members) {
      members = new Map();
      this.projectMembers.set(invitation.projectId, members);
    }
    const existing = members.get(userId);
    if (!existing && members.size >= PROJECT_MEMBER_CAP) {
      throw new ProjectSharingError(
        'MEMBER_LIMIT',
        'This project has too many members.'
      );
    }
    invitation.acceptedAt = acceptedAt;
    invitation.acceptedByUserId = userId;
    members.set(userId, {
      role: invitation.role,
      createdAt: existing?.createdAt ?? acceptedAt,
      updatedAt: acceptedAt
    });
    return { projectId: invitation.projectId, role: invitation.role };
  }

  async createProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectShareLinkInput
  ): Promise<ProjectShareLinkSummary> {
    await this.requireProjectOwner(ownerUserId, projectId);
    const active = Array.from(this.projectShareLinks.values()).filter(
      (link) => link.projectId === projectId && link.revokedAt === null
    );
    if (active.length >= 100)
      throw new ProjectSharingError(
        'SHARE_LINK_LIMIT',
        'A project supports up to 100 active share links.'
      );
    const frozenDocument = input.frozenDocument
      ? frozenShareSnapshot(input.frozenDocument, projectId)
      : undefined;
    assertShareLinkTokenHashDomain(
      input.tokenHash,
      frozenDocument !== undefined
    );
    if (frozenDocument && frozenShareLinkMode(frozenDocument) !== input.mode)
      throw new ProjectSharingError(
        'SHARE_LINK_SNAPSHOT_INVALID',
        frozenShareLinkMode(frozenDocument) === 'tweak'
          ? 'A model shared with its parameters makes a tweak link.'
          : 'A model shared as imported solids makes a view-only link.'
      );
    const { frozenDocument: _received, ...link } = input;
    this.projectShareLinks.set(input.shareLinkId, {
      ...link,
      ...(frozenDocument
        ? {
            frozenDocument,
            frozenAt: input.createdAt,
            mode: frozenShareLinkMode(frozenDocument)
          }
        : {}),
      label: input.label ?? null,
      projectId,
      createdByUserId: ownerUserId,
      revokedAt: null
    });
    return this.shareLinkSummary(input.shareLinkId);
  }

  private shareLinkSummary(shareLinkId: string): ProjectShareLinkSummary {
    const link = this.projectShareLinks.get(shareLinkId)!;
    return {
      shareLinkId: link.shareLinkId,
      projectId: link.projectId,
      mode: link.mode,
      createdAt: link.createdAt,
      revokedAt: link.revokedAt,
      label: link.label ?? null,
      ...(link.comments ? { comments: true } : {}),
      ...(link.frozenAt !== undefined
        ? { history: false as const, frozenAt: link.frozenAt }
        : {})
    };
  }

  async updateProjectShareLinkSnapshot(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    document: ProjectDocument,
    updatedAt: number
  ): Promise<ProjectShareLinkSummary> {
    await this.requireProjectOwner(ownerUserId, projectId);
    const link = this.projectShareLinks.get(shareLinkId);
    if (
      !link ||
      link.projectId !== projectId ||
      link.revokedAt !== null ||
      link.frozenAt === undefined
    ) {
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    const frozenDocument = frozenShareSnapshot(document, projectId);
    // A view-only link is never given parameters, nor a tweakable one
    // stripped of them.
    if (frozenShareLinkMode(frozenDocument) !== link.mode)
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    link.frozenDocument = frozenDocument;
    link.frozenAt = updatedAt;
    return this.shareLinkSummary(shareLinkId);
  }

  async listProjectShareLinks(
    ownerUserId: UserId,
    projectId: string
  ): Promise<ProjectShareLinkSummary[]> {
    await this.requireProjectOwner(ownerUserId, projectId);
    return Array.from(this.projectShareLinks.values())
      .filter((link) => link.projectId === projectId && link.revokedAt === null)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((link) => this.shareLinkSummary(link.shareLinkId));
  }

  async renameProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    label: string | null
  ): Promise<ProjectShareLinkSummary> {
    await this.requireProjectOwner(ownerUserId, projectId);
    const link = this.projectShareLinks.get(shareLinkId);
    if (!link || link.projectId !== projectId || link.revokedAt !== null) {
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    link.label = label;
    return this.shareLinkSummary(shareLinkId);
  }

  async revokeProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    revokedAt: number
  ): Promise<void> {
    await this.requireProjectOwner(ownerUserId, projectId);
    const link = this.projectShareLinks.get(shareLinkId);
    if (!link || link.projectId !== projectId || link.revokedAt !== null) {
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    link.revokedAt = revokedAt;
    link.label = null;
    // The frozen model goes with the link; that it had no history stays.
    delete link.frozenDocument;
    const revoked = Array.from(this.projectShareLinks.entries())
      .filter(
        ([, entry]) => entry.projectId === projectId && entry.revokedAt !== null
      )
      .sort((left, right) => right[1].revokedAt! - left[1].revokedAt!);
    for (const [id] of revoked.slice(100)) this.projectShareLinks.delete(id);
  }

  async loadSharedProjectByTokenHash(
    tokenHash: string,
    frozenTokenHash?: string
  ): Promise<SharedProjectSnapshot | null> {
    const oldestValidCreation =
      Math.floor(Date.now() / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS;
    const link = Array.from(this.projectShareLinks.values()).find(
      (candidate) =>
        // Each kind of link by its own hash domain only.
        (candidate.frozenAt === undefined
          ? candidate.tokenHash === tokenHash
          : frozenTokenHash !== undefined &&
            isFrozenShareLinkTokenHash(frozenTokenHash) &&
            candidate.tokenHash === frozenTokenHash) &&
        candidate.revokedAt === null &&
        candidate.createdAt > oldestValidCreation
    );
    const document = link ? this.projects.get(link.projectId) : undefined;
    if (!link || !document) {
      return null;
    }
    // Trashing a project withdraws its links, here as in D1. Restoring it
    // brings them back, so this is a predicate rather than a revocation.
    // (The owner's sharing preference lives in `user_settings`, which this
    // service has no analog for; the D1 path checks it as well.)
    if (this.organizationOf(link.projectId).status === 'deleted') {
      return null;
    }
    if (link.frozenAt !== undefined) {
      // L08: never the live project. The frozen model is checked again on
      // the way out, and a link that lost it serves nothing.
      if (!link.frozenDocument) return null;
      const frozenDocument = frozenShareSnapshot(
        link.frozenDocument,
        link.projectId
      );
      return {
        projectId: link.projectId,
        name: document.name,
        mode: frozenShareLinkMode(frozenDocument),
        ...(link.comments ? { comments: true } : {}),
        history: false,
        document: frozenDocument
      };
    }
    if (isUnreadableStoredDocument(normalizedForLoad(document)))
      throw new ProjectObjectStorageError(
        'The shared project cannot be opened.'
      );
    return {
      projectId: link.projectId,
      name: document.name,
      mode: link.mode,
      ...(link.comments ? { comments: true } : {}),
      document: sharedProjectSnapshotDocument(
        reconcileCopiedImportSources(
          normalizedForLoad(document),
          this.copiedImportSourceArchives.get(document.projectId) ?? []
        )
      )
    };
  }

  async loadSharedProjectAsset(
    _tokenHash: string,
    _assetId: string
  ): Promise<SharedProjectAssetDownload | null> {
    // The in-memory service has no project_storage_assets analog: documents
    // stay self-contained, so a share-link visitor never needs a side asset.
    return null;
  }

  async loadSharedProjectImportSource(
    tokenHash: string,
    artifactId: string
  ): Promise<SharedProjectImportDownload | null> {
    const shared = await this.loadSharedProjectByTokenHash(tokenHash);
    if (
      !shared ||
      !sharedDocumentReferencesImport(shared.document, artifactId)
    ) {
      return null;
    }
    const artifact = this.artifacts.get(artifactId);
    if (
      !artifact ||
      artifact.projectId !== shared.projectId ||
      (artifact.kind !== 'step-import' && artifact.kind !== 'mesh-payload')
    ) {
      return null;
    }
    const body = this.uploadBodies.get(artifact.objectKey);
    return body ? logicalArtifactDownload(artifact, body) : null;
  }

  async listProjects(userId: UserId): Promise<ListProjectsResponse> {
    return {
      projects: Array.from(this.projects.values())
        .filter(
          (document) =>
            document.ownerUserId === userId ||
            (this.organizationOf(document.projectId).status !== 'deleted' &&
              this.projectMembers.get(document.projectId)?.has(userId) === true)
        )
        .map((document) => this.summarize(document))
        .sort(compareProjectSummaries)
    };
  }

  async createProject(
    userId: UserId,
    request: CreateProjectRequest
  ): Promise<CreateProjectResponse> {
    // Adoption rewrites old project-owned IDs into local source references.
    // A delayed cancelled import must still be refused under its original ID.
    if (request.document) this.assertMeshSourcesNotDiscarded(request.document);
    if (
      request.sourceArtifactIds?.some((id) =>
        this.discardedMeshArtifacts.has(id)
      )
    )
      throw new ArtifactStorageError('An imported mesh payload was discarded.');
    const localProjectId =
      request.adoptionProtocolVersion === 2
        ? request.localProjectId
        : request.document?.projectId;
    const document = request.document
      ? request.adoptionProtocolVersion === 2
        ? this.prepareClientAdoption(userId, request)
        : this.prepareAdoption(userId, request.document, request.name)
      : request.initialDocument
        ? this.prepareInitialDocument(
            userId,
            request.initialDocument,
            request.name
          )
        : // A pre-Phase 1 client sends no document; kept for one release.
          createProjectDocument(request.name, userId, request.units);
    this.assertProjectCount(userId);
    this.assertProjectStorageQuota(userId, persistedDocumentBytes(document));
    this.assertMeshSourcesNotDiscarded(document);
    this.projects.set(document.projectId, document);
    if (localProjectId) {
      let mappings = this.projectAdoptions.get(userId);
      if (!mappings)
        this.projectAdoptions.set(
          userId,
          (mappings = new Map<string, string>())
        );
      mappings.set(localProjectId, document.projectId);
    }
    return {
      project: this.summarize(document),
      document
    };
  }

  private prepareInitialDocument(
    userId: UserId,
    source: ProjectDocument,
    name: string
  ): ProjectDocument {
    const document = prepareInitialProjectDocument(userId, source, name);
    if (this.projects.has(document.projectId)) throw projectIdTaken();
    return document;
  }

  private alreadyAdopted(userId: UserId, localProjectId: string): void {
    const owned = this.projects.get(localProjectId);
    const mappedId = this.projectAdoptions.get(userId)?.get(localProjectId);
    const existingId =
      owned?.ownerUserId === userId ? localProjectId : mappedId;
    if (existingId) {
      throw new ProjectAdoptionError(
        'ALREADY_ADOPTED',
        'This project is already saved to your account.',
        existingId
      );
    }
  }

  /** A device project the browser already re-homed (ADR-024 Phase 1). */
  private prepareClientAdoption(
    userId: UserId,
    request: CreateProjectRequest
  ): ProjectDocument {
    const localProjectId = request.localProjectId!;
    this.alreadyAdopted(userId, localProjectId);
    assertClientAdoption(request.document!, {
      userId,
      name: request.name,
      localProjectId
    });
    // Stored as the browser built it (ADR-024 Phase 1).
    const document = withoutDerivedProjection(request.document!);
    assertPersistableDocument(document);
    if (this.projects.has(document.projectId)) throw projectIdTaken();
    return document;
  }

  private prepareAdoption(
    userId: UserId,
    source: ProjectDocument,
    name: string
  ): ProjectDocument {
    const owned = this.projects.get(source.projectId);
    const mappedId = this.projectAdoptions.get(userId)?.get(source.projectId);
    const existingId =
      owned?.ownerUserId === userId ? source.projectId : mappedId;
    if (existingId) {
      throw new ProjectAdoptionError(
        'ALREADY_ADOPTED',
        'This project is already saved to your account.',
        existingId
      );
    }
    const projectId = createProjectDocument(name, userId).projectId;
    const document = withoutDerivedProjection(
      adoptProjectDocument(
        reidentifyProjectDocument(source, projectId),
        userId,
        name
      )
    );
    assertPersistableDocument(document);
    return document;
  }

  async duplicateProject(
    userId: UserId,
    request: DuplicateProjectRequest
  ): Promise<CreateProjectResponse> {
    const head = this.projects.get(request.projectId);
    if (!head) {
      throw new ProjectNotFoundError(request.projectId);
    }
    await this.requireProjectRead(userId, request.projectId);
    const { document, importSources, sourceProjectId } = request.document
      ? await this.prepareClientCopy(userId, request)
      : this.prepareServerCopy(userId, request, head);
    this.assertProjectCount(userId);
    this.assertProjectStorageQuota(userId, persistedDocumentBytes(document));
    this.assertMeshSourcesNotDiscarded(document);
    this.projects.set(document.projectId, document);
    // A copy lands next to its original rather than at the top of the shelf,
    // which is where you go looking for it. It starts unpinned and active: the
    // point of a duplicate is to diverge from the original, not to inherit its
    // place on the desk.
    this.organization.set(document.projectId, {
      ...DEFAULT_PROJECT_ORGANIZATION,
      sortOrder:
        head.ownerUserId === userId
          ? this.organizationOf(request.projectId).sortOrder
          : 0
    });
    let sourcesCopiedSuccessfully = false;
    try {
      let copied = document;
      const copiedArchives = await copyImportSourceArtifacts(
        this,
        userId,
        document.projectId,
        importSources,
        undefined,
        async (archive) => {
          if (
            this.discardedMeshArtifacts.has(archive.artifactId) ||
            this.projectCopyCleanupClaims.has(archive.projectId)
          )
            throw new ArtifactStorageError(
              'The verified copy source was discarded.'
            );
          const entries =
            this.copiedImportSourceArchives.get(archive.projectId) ?? [];
          if (
            !entries.some(
              (entry) =>
                entry.kind === archive.kind &&
                entry.checksumSha256 === archive.checksumSha256 &&
                entry.logicalBytes === archive.logicalBytes
            )
          )
            this.copiedImportSourceArchives.set(archive.projectId, [
              ...entries,
              archive
            ]);
        },
        sourceProjectId
      );
      sourcesCopiedSuccessfully = true;
      if (copiedArchives.length) {
        const current = this.projects.get(document.projectId);
        if (!current) throw new ProjectNotFoundError(document.projectId);
        const archives = await verifyCopiedImportArchives(
          this,
          userId,
          document.projectId,
          copiedArchives,
          [current]
        );
        const reconciled = reconcileCopiedImportSources(current, archives);
        assertCopiedSourcesArchived(reconciled);
        copied = { ...reconciled, version: current.version + 1 };
        const saved = await this.saveDocument(
          userId,
          {
            projectId: copied.projectId,
            expectedVersion: current.version,
            document: copied
          },
          { expectedDocument: current }
        );
        copied = {
          ...copied,
          derived: { ...copied.derived, updatedAt: saved.updatedAt }
        };
      }
      return {
        project: {
          ...this.summarize(copied),
          updatedAt: copied.derived.updatedAt
        },
        document: copied
      };
    } catch (error) {
      if (sourcesCopiedSuccessfully) throw error;
      try {
        const current = this.projects.get(document.projectId);
        if (
          current &&
          (current.version !== document.version ||
            JSON.stringify({
              ...normalizeDocument(current),
              derived: undefined
            }) !==
              JSON.stringify({
                ...normalizeDocument(document),
                derived: undefined
              }))
        ) {
          const conflict = new RevisionConflictError(
            document.projectId,
            current.version
          );
          conflict.message =
            'The new project changed before its source copy finished. Its newer edits were kept.';
          throw conflict;
        }
        this.projectCopyCleanupClaims.add(document.projectId);
        await this.deleteProject(userId, document.projectId);
      } catch (cleanupError) {
        if (cleanupError instanceof RevisionConflictError) throw cleanupError;
        throw new AggregateError(
          [error, cleanupError],
          'Project copy failed and its incomplete project could not be removed.',
          { cause: cleanupError }
        );
      }
      throw error;
    }
  }

  /** A copy the browser built (ADR-024 Phase 1); see the D1 store. */
  private async prepareClientCopy(
    userId: UserId,
    request: DuplicateProjectRequest
  ): Promise<{
    document: ProjectDocument;
    importSources: readonly ImportSourceCopyRef[];
    sourceProjectId: ProjectId;
  }> {
    if (
      request.revisionId &&
      !(this.revisions.get(request.projectId) ?? []).some(
        (revision) => revision.revisionId === request.revisionId
      )
    )
      throw new RevisionNotFoundError(request.projectId, request.revisionId);
    const revision = assertClientProjectCopy(request.document!, {
      userId,
      sourceProjectId: request.projectId,
      revisionId: request.revisionId,
      name: request.name
    });
    // Stored as the browser built it (ADR-024 Phase 1).
    const document = withoutDerivedProjection(request.document!);
    assertPersistableDocument(document);
    if (
      (await projectCopyDocumentDigest(document)) !== request.documentDigest
    ) {
      throw new SavePointRequestError(
        'The copy digest does not match its document.'
      );
    }
    const importSources = request.importSources ?? [];
    assertImportSourceCopyRefsComplete(document, importSources);
    if (this.projects.has(document.projectId)) throw projectIdTaken();
    if (
      [...this.revisions.values()].some((stored) =>
        stored.some((record) => record.revisionId === revision.revisionId)
      )
    )
      throw new RevisionIdCollisionError();
    return {
      document,
      importSources,
      sourceProjectId: request.projectId
    };
  }

  /** The pre-Phase 1 copy the server builds itself; kept for one release. */
  private prepareServerCopy(
    userId: UserId,
    request: DuplicateProjectRequest,
    head: ProjectDocument
  ): {
    document: ProjectDocument;
    importSources: readonly ImportSourceCopyRef[];
    sourceProjectId?: ProjectId;
  } {
    const branch = request.revisionId
      ? this.branchPointFor(request.projectId, request.revisionId, head)
      : null;
    const source = reconcileCopiedImportSources(
      branch?.document ?? head,
      this.copiedImportSourceArchives.get(request.projectId) ?? []
    );
    const owned = this.ownedProjects(userId);
    const name =
      request.name ??
      duplicateProjectName(
        head.name,
        owned.map((document) => document.name)
      );
    const document = duplicateProjectDocument(
      source,
      name,
      userId,
      branch?.origin
    );
    return { document, importSources: importSourceCopyRefs(source, document) };
  }

  async loadCopiedImportArchives(
    userId: UserId,
    projectId: ProjectId
  ): Promise<CopiedImportArchive[]> {
    await this.requireProjectRead(userId, projectId);
    return (this.copiedImportSourceArchives.get(projectId) ?? []).filter(
      (entry) => {
        const artifact = this.artifacts.get(entry.artifactId);
        return (
          artifact?.projectId === projectId &&
          artifact.kind === entry.kind &&
          artifactLogicalBytes(artifact) === entry.logicalBytes &&
          !this.discardedMeshArtifacts.has(entry.artifactId)
        );
      }
    );
  }

  private assertMeshUploadNotDiscarded(upload: UploadSessionRecord): void {
    if (this.projectCopyCleanupClaims.has(upload.projectId))
      throw new ProjectNotFoundError(upload.projectId);
    if (this.discardedMeshArtifacts.has(upload.artifactId))
      throw new ArtifactStorageError('The mesh payload upload was discarded.');
  }

  private assertMeshSourcesNotDiscarded(document: ProjectDocument): void {
    if (
      importArtifactIds(document).some((id) =>
        this.discardedMeshArtifacts.has(id)
      )
    ) {
      throw new ArtifactStorageError('An imported mesh payload was discarded.');
    }
  }

  private assertProjectCount(userId: UserId): void {
    if (this.ownedProjects(userId).length >= MAX_ACCOUNT_PROJECTS) {
      throw new ProjectQuotaError('count', MAX_ACCOUNT_PROJECTS);
    }
  }

  private branchPointFor(
    projectId: string,
    revisionId: string,
    head: ProjectDocument
  ): { document: ProjectDocument; origin: ProjectBranchPoint } {
    const stored = (this.revisions.get(projectId) ?? []).find(
      (revision) => revision.revisionId === revisionId
    );
    if (!stored) {
      throw new RevisionNotFoundError(projectId, revisionId);
    }
    return {
      document: stored.document,
      origin: projectBranchPoint(head, stored)
    };
  }

  async updateProject(
    userId: UserId,
    request: UpdateProjectRequest
  ): Promise<ProjectSummary> {
    const document = this.projects.get(request.projectId);
    if (!document || document.ownerUserId !== userId) {
      throw new ProjectNotFoundError(request.projectId);
    }
    if (this.projectCopyCleanupClaims.has(request.projectId))
      throw new ProjectNotFoundError(request.projectId);
    this.organization.set(
      request.projectId,
      applyOrganizationUpdate(this.organizationOf(request.projectId), request)
    );
    return this.summarize(document);
  }

  async resetProjectShelfState(
    userId: UserId,
    projectId: string
  ): Promise<ProjectSummary> {
    const document = this.projects.get(projectId);
    if (!document || document.ownerUserId !== userId) {
      throw new ProjectNotFoundError(projectId);
    }
    if (this.projectCopyCleanupClaims.has(projectId))
      throw new ProjectNotFoundError(projectId);
    const current = this.organizationOf(projectId);
    this.organization.set(
      projectId,
      current.status === 'deleted'
        ? { ...current, pinned: false, sortOrder: 0 }
        : { status: 'active', pinned: false, sortOrder: 0 }
    );
    return this.summarize(document);
  }

  async reorderProjects(
    userId: UserId,
    request: ReorderProjectsRequest
  ): Promise<ListProjectsResponse> {
    request.projectIds.forEach((projectId, index) => {
      const document = this.projects.get(projectId);
      if (document?.ownerUserId !== userId) {
        return;
      }
      this.organization.set(projectId, {
        ...this.organizationOf(projectId),
        sortOrder: index
      });
    });
    return this.listProjects(userId);
  }

  async deleteProject(userId: UserId, projectId: string): Promise<void> {
    const document = this.projects.get(projectId);
    if (!document || document.ownerUserId !== userId) {
      throw new ProjectNotFoundError(projectId);
    }
    this.destroyProject(projectId);
  }

  async deleteOwnedProjects(userId: UserId): Promise<ProjectId[]> {
    const projectIds = this.ownedProjects(userId).map(
      (document) => document.projectId
    );
    for (const projectId of projectIds) {
      this.destroyProject(projectId);
    }
    return projectIds;
  }

  async purgeExpiredProjects(userId: UserId): Promise<ProjectId[]> {
    const purged: ProjectId[] = [];
    for (const document of this.ownedProjects(userId)) {
      const organization = this.organizationOf(document.projectId);
      if (
        organization.status === 'deleted' &&
        isPurgeDue(organization.deletedAt)
      ) {
        this.destroyProject(document.projectId);
        purged.push(document.projectId);
      }
    }
    return purged;
  }

  async loadProject(
    userId: UserId,
    projectId: string
  ): Promise<ProjectDocument | null> {
    const document = this.projects.get(projectId);
    if (!document) {
      return null;
    }
    try {
      await this.requireProjectRead(userId, projectId);
      return reconcileCopiedImportSources(
        normalizedForLoad(document),
        await this.loadCopiedImportArchives(userId, toProjectId(projectId))
      );
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        return null;
      }
      throw error;
    }
  }

  async saveRevision(
    userId: UserId,
    request: SaveRevisionRequest
  ): Promise<ProjectDocument> {
    const existing = this.projects.get(request.projectId);
    if (!existing) {
      throw new ProjectNotFoundError(request.projectId);
    }
    const access = await this.requireProjectEdit(userId, request.projectId);
    if (existing.version !== request.expectedVersion) {
      throw new RevisionConflictError(request.projectId, existing.version);
    }
    if (
      !documentVersionCanAdvance(request.document.version, existing.version)
    ) {
      throw new RevisionConflictError(request.projectId, existing.version);
    }
    // Stored as the browser built it (ADR-024 Phase 1), apart from the
    // trusted source aliases the account still resolves.
    const normalized = reconcileCopiedImportSources(
      request.document,
      await this.loadCopiedImportArchives(userId, request.projectId)
    );
    if (
      normalized.projectId !== request.projectId ||
      normalized.ownerUserId !== access.ownerUserId
    ) {
      throw new ProjectNotFoundError(request.projectId);
    }
    const prepared = withoutDerivedProjection(normalized);
    const document =
      request.savedRevisionId === undefined
        ? // A pre-Phase 1 client leaves the save point to the server; kept
          // for one release.
          createSavedRevision(prepared, request.reason)
        : prepared;
    if (request.savedRevisionId !== undefined) {
      assertClientSavePoint(document, {
        revisionId: request.savedRevisionId,
        reason: request.reason
      });
      if (
        existing.revisions.some(
          (revision) => revision.revisionId === request.savedRevisionId
        ) ||
        [...this.revisions.values()].some((history) =>
          history.some(
            (revision) => revision.revisionId === request.savedRevisionId
          )
        )
      )
        throw new RevisionIdCollisionError();
    }
    assertPersistableDocument(document);
    this.assertMeshSourcesNotDiscarded(document);
    if (this.projectCopyCleanupClaims.has(request.projectId))
      throw new ProjectNotFoundError(request.projectId);
    const current = this.projects.get(request.projectId);
    if (!current) throw new ProjectNotFoundError(request.projectId);
    if (current.version !== request.expectedVersion)
      throw new RevisionConflictError(request.projectId, current.version);
    // The head and the new save state, both a copy of this document.
    const bytes = persistedDocumentBytes(document);
    this.assertProjectStorageQuota(
      access.ownerUserId,
      2 * bytes - persistedDocumentBytes(current)
    );
    this.projects.set(request.projectId, document);
    this.recordRevision(request.projectId, document, userId, request.reason);
    return document;
  }

  /** Mirrors the store's retention rule, bodies included. */
  private recordRevision(
    projectId: string,
    document: ProjectDocument,
    authorUserId: UserId,
    reason: string
  ): void {
    const latest = document.revisions.at(-1);
    if (!latest) {
      return;
    }
    const history = this.revisions.get(projectId) ?? [];
    history.push({
      revisionId: latest.revisionId,
      reason,
      createdAt: latest.createdAt,
      authorUserId,
      documentBytes: persistedDocumentBytes(document),
      document
    });
    this.revisions.set(projectId, history.slice(-MAX_PROJECT_REVISIONS));
  }

  async listRevisions(
    userId: UserId,
    projectId: string
  ): Promise<ListRevisionsResponse> {
    await this.requireProjectRead(userId, projectId);
    if (!this.projects.has(projectId)) {
      throw new ProjectNotFoundError(projectId);
    }
    const stored = this.revisions.get(projectId) ?? [];
    return {
      revisions: [...stored].reverse().map((revision) => ({
        revisionId: revision.revisionId,
        projectId: toProjectId(projectId),
        reason: revision.reason,
        createdAt: revision.createdAt,
        authorUserId: revision.authorUserId,
        documentBytes: revision.documentBytes
      })),
      maxRevisions: MAX_PROJECT_REVISIONS
    };
  }

  async loadRevision(
    userId: UserId,
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument | null> {
    await this.requireProjectRead(userId, projectId);
    const stored = (this.revisions.get(projectId) ?? []).find(
      (revision) => revision.revisionId === revisionId
    );
    return stored
      ? reconcileCopiedImportSources(
          normalizedForLoad(stored.document),
          await this.loadCopiedImportArchives(userId, toProjectId(projectId))
        )
      : null;
  }

  /**
   * Finalized artifact bytes attributed to the account that owns the
   * projects, regardless of which editor uploaded — the owner bears the
   * storage.
   */
  private accountArtifacts(ownerUserId: UserId): {
    bytes: number;
    count: number;
  } {
    const ownedIds = new Set(
      this.ownedProjects(ownerUserId).map((document) => document.projectId)
    );
    let bytes = 0;
    let count = 0;
    for (const artifact of this.artifacts.values()) {
      if (ownedIds.has(artifact.projectId)) {
        bytes += artifact.bytes ?? 0;
        count += 1;
      }
    }
    return { bytes, count };
  }

  private accountUploadSessions(ownerUserId: UserId): number {
    const ownedIds = new Set(
      this.ownedProjects(ownerUserId).map((document) => document.projectId)
    );
    let count = 0;
    for (const upload of this.uploads.values()) {
      if (ownedIds.has(upload.projectId)) count += 1;
    }
    return count;
  }

  private accountReservedArtifactBytes(ownerUserId: UserId): number {
    const ownedIds = new Set(
      this.ownedProjects(ownerUserId).map((document) => document.projectId)
    );
    let bytes = 0;
    for (const [key, parts] of this.multipartParts) {
      const sessionId = key.slice(0, key.indexOf(':'));
      const upload = this.uploads.get(sessionId);
      if (!upload || !ownedIds.has(upload.projectId)) continue;
      for (const body of parts.values()) bytes += body.byteLength;
    }
    return bytes;
  }

  private assertArtifactQuota(
    ownerUserId: UserId,
    incomingBytes: number,
    reservationCredit = 0
  ): void {
    const { bytes } = this.accountArtifacts(ownerUserId);
    const reserved = this.accountReservedArtifactBytes(ownerUserId);
    // One allowance: the account's project storage counts against it too.
    const projects = this.projectStorageBytes(ownerUserId);
    if (
      reserved + incomingBytes - reservationCredit >
        Math.min(this.storageLimitBytes, MAX_ACCOUNT_RESERVED_ARTIFACT_BYTES) ||
      projects + bytes + reserved + incomingBytes - reservationCredit >
        this.storageLimitBytes
    ) {
      throw new ArtifactQuotaError(this.storageLimitBytes);
    }
  }

  /** Project storage: logical sizes are the stored ones here. */
  private projectStorageBytes(ownerUserId: UserId): number {
    let bytes = 0;
    for (const document of this.ownedProjects(ownerUserId)) {
      bytes += persistedDocumentBytes(document);
      for (const revision of this.revisions.get(document.projectId) ?? [])
        bytes += revision.documentBytes;
    }
    return bytes;
  }

  /**
   * As migration 0049's triggers: a write that grows the owner's project
   * storage is refused once everything the account stores (projects and
   * files, finalized and reserved) would go over the one allowance.
   */
  private assertProjectStorageQuota(
    ownerUserId: UserId,
    growthBytes: number
  ): void {
    if (growthBytes <= 0) return;
    if (
      this.projectStorageBytes(ownerUserId) +
        this.accountArtifacts(ownerUserId).bytes +
        this.accountReservedArtifactBytes(ownerUserId) +
        growthBytes >
      this.storageLimitBytes
    ) {
      throw new ProjectQuotaError('storage', this.storageLimitBytes);
    }
  }

  async getStorageUsage(userId: UserId): Promise<AccountStorageUsage> {
    const owned = this.ownedProjects(userId);
    const revisions = owned.flatMap(
      (document) => this.revisions.get(document.projectId) ?? []
    );
    const artifacts = this.accountArtifacts(userId);
    // The library lists projects outside the recycle bin; trashed projects
    // are counted apart, and their bytes still count: they are stored.
    const trashed = owned.filter(
      (document) => this.organizationOf(document.projectId).status === 'deleted'
    ).length;
    // No R2 objects or encryption here: logical sizes are the stored ones.
    const projectStorageBytes = this.projectStorageBytes(userId);
    // In-flight uploads hold their room, as the quota counts them.
    const artifactReservedBytes = this.accountReservedArtifactBytes(userId);
    return {
      projectCount: owned.length - trashed,
      trashedProjectCount: trashed,
      documentBytes: owned.reduce(
        (total, document) => total + persistedDocumentBytes(document),
        0
      ),
      revisionBytes: revisions.reduce(
        (total, revision) => total + revision.documentBytes,
        0
      ),
      revisionCount: revisions.length,
      projectStorageBytes,
      storageBytes:
        projectStorageBytes + artifacts.bytes + artifactReservedBytes,
      storageLimitBytes: this.storageLimitBytes,
      documentLimitBytes: MAX_PERSISTED_DOCUMENT_BYTES,
      maxRevisionsPerProject: MAX_PROJECT_REVISIONS,
      artifactBytes: artifacts.bytes,
      artifactCount: artifacts.count,
      artifactReservedBytes,
      artifactLimitBytes: this.storageLimitBytes
    };
  }

  async saveDocument(
    userId: UserId,
    request: SaveProjectDocumentRequest,
    options?: ProjectWriteOptions & { expectedDocument?: ProjectDocument }
  ): Promise<SaveProjectDocumentResponse> {
    const expectedDocument = options?.expectedDocument;
    const existing = this.projects.get(request.projectId);
    if (!existing) {
      throw new ProjectNotFoundError(request.projectId);
    }
    const access = await this.requireProjectEdit(userId, request.projectId);
    if (
      expectedDocument &&
      this.projects.get(request.projectId) !== expectedDocument
    )
      throw new RevisionConflictError(
        request.projectId,
        this.projects.get(request.projectId)?.version ?? existing.version
      );
    if (existing.version !== request.expectedVersion) {
      throw new RevisionConflictError(request.projectId, existing.version);
    }
    if (
      !documentVersionCanAdvance(request.document.version, existing.version)
    ) {
      throw new RevisionConflictError(request.projectId, existing.version);
    }
    // Stored as the browser built it (ADR-024 Phase 1), apart from the
    // trusted source aliases the account still resolves.
    const normalized = withoutDerivedProjection(
      reconcileCopiedImportSources(
        request.document,
        await this.loadCopiedImportArchives(userId, request.projectId)
      )
    );
    if (
      normalized.projectId !== request.projectId ||
      normalized.ownerUserId !== access.ownerUserId
    ) {
      throw new ProjectNotFoundError(request.projectId);
    }
    assertPersistableDocument(normalized);
    this.assertMeshSourcesNotDiscarded(normalized);
    if (this.projectCopyCleanupClaims.has(request.projectId))
      throw new ProjectNotFoundError(request.projectId);
    const current = this.projects.get(request.projectId);
    if (!current) throw new ProjectNotFoundError(request.projectId);
    if (
      current.version !== request.expectedVersion ||
      (expectedDocument && current !== expectedDocument)
    )
      throw new RevisionConflictError(request.projectId, current.version);
    this.assertProjectStorageQuota(
      access.ownerUserId,
      persistedDocumentBytes(normalized) - persistedDocumentBytes(current)
    );
    this.projects.set(request.projectId, normalized);
    return {
      projectId: request.projectId,
      version: normalized.version,
      updatedAt: normalized.derived.updatedAt
    };
  }

  async createUploadSession(
    userId: UserId,
    request: CreateUploadSessionRequest
  ): Promise<CreateUploadSessionResponse> {
    const access = await this.requireProjectEdit(userId, request.projectId);
    await this.purgeExpiredUploadSessions();
    this.assertArtifactQuota(access.ownerUserId, 1);
    if (
      this.accountUploadSessions(access.ownerUserId) >=
      MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS
    ) {
      throw new ArtifactStorageError(
        'The account has too many active upload sessions.'
      );
    }
    const session: UploadSessionRecord = {
      uploadSessionId: toUploadSessionId(`upload_${crypto.randomUUID()}`),
      artifactId: toArtifactId(`artifact_${crypto.randomUUID()}`),
      projectId: request.projectId,
      objectKey: `${request.projectId}/uploads/${crypto.randomUUID()}-${sanitizeFileName(request.fileName)}`,
      expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS).toISOString(),
      fileName: request.fileName,
      contentType: request.contentType,
      kind: request.kind,
      metadata: request.metadata ?? {}
    };
    if (this.projectCopyCleanupClaims.has(request.projectId))
      throw new ProjectNotFoundError(request.projectId);
    this.uploads.set(session.uploadSessionId, session);
    return { session };
  }

  async preflightUploadBody(
    userId: UserId,
    uploadSessionId: string,
    part?: { uploadId: string; partNumber: number }
  ): Promise<void> {
    const upload = this.uploads.get(uploadSessionId);
    if (!upload || Date.parse(upload.expiresAt) < Date.now()) {
      throw new UploadSessionExpiredError(
        part
          ? 'Multipart upload was not found.'
          : 'Upload session was not found.'
      );
    }
    await this.requireProjectEdit(userId, upload.projectId);
    this.assertMeshUploadNotDiscarded(upload);
    if (
      part &&
      this.activeMultipartUploads.get(uploadSessionId) !== part.uploadId
    ) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
  }

  async putUpload(
    userId: UserId,
    uploadSessionId: string,
    body: ArrayBuffer
  ): Promise<void> {
    const upload = this.uploads.get(uploadSessionId);
    if (!upload || Date.parse(upload.expiresAt) < Date.now()) {
      throw new UploadSessionExpiredError('Upload session was not found.');
    }
    const access = await this.requireProjectEdit(userId, upload.projectId);
    this.assertArtifactQuota(access.ownerUserId, body.byteLength);
    this.assertMeshUploadNotDiscarded(upload);
    this.uploadBodies.set(upload.objectKey, body);
  }

  async createMultipartUpload(
    userId: UserId,
    uploadSessionId: string
  ): Promise<CreateMultipartUploadResponse> {
    const upload = this.uploads.get(uploadSessionId);
    if (!upload) {
      throw new UploadSessionExpiredError('Upload session was not found.');
    }
    await this.requireProjectEdit(userId, upload.projectId);
    this.assertMeshUploadNotDiscarded(upload);
    if (upload.kind === 'thumbnail') {
      throw new ArtifactStorageError(
        'Thumbnail artifacts must use single uploads.'
      );
    }
    const activeUploadId = this.activeMultipartUploads.get(uploadSessionId);
    if (activeUploadId) {
      return { uploadId: activeUploadId };
    }
    if (this.completedMultipartUploads.has(uploadSessionId)) {
      throw new ArtifactStorageError('Multipart upload is already complete.');
    }
    const uploadId = `multipart_${crypto.randomUUID()}`;
    this.multipartParts.set(`${uploadSessionId}:${uploadId}`, new Map());
    this.activeMultipartUploads.set(uploadSessionId, uploadId);
    return { uploadId };
  }

  async putUploadPart(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    partNumber: number,
    body: ArrayBuffer
  ): Promise<UploadedArtifactPart> {
    const upload = this.uploads.get(uploadSessionId);
    const parts = this.multipartParts.get(`${uploadSessionId}:${uploadId}`);
    if (!upload || !parts || Date.parse(upload.expiresAt) < Date.now()) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
    if (
      !Number.isInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > MAX_ARTIFACT_UPLOAD_PARTS
    ) {
      throw new ArtifactStorageError('Upload part number is out of range.');
    }
    if (body.byteLength < 1 || body.byteLength > MAX_ARTIFACT_PART_BYTES) {
      throw new ArtifactStorageError('Upload part is invalid or too large.');
    }
    const access = await this.requireProjectEdit(userId, upload.projectId);
    this.assertMeshUploadNotDiscarded(upload);
    const previous = parts.get(partNumber);
    if (!previous && parts.size >= MAX_ARTIFACT_UPLOAD_PARTS) {
      throw new ArtifactStorageError('Upload has too many parts.');
    }
    const replacementDelta = body.byteLength - (previous?.byteLength ?? 0);
    const uploadBytes = [...parts.values()].reduce(
      (total, part) => total + part.byteLength,
      0
    );
    if (uploadBytes + replacementDelta > MAX_ARTIFACT_UPLOAD_BYTES) {
      throw new ArtifactStorageError('Multipart upload is too large.');
    }
    this.assertArtifactQuota(access.ownerUserId, replacementDelta);
    parts.set(partNumber, body);
    return { partNumber, etag: `etag-${partNumber}-${body.byteLength}` };
  }

  async completeMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    request: CompleteMultipartUploadRequest
  ): Promise<void> {
    const upload = this.uploads.get(uploadSessionId);
    const key = `${uploadSessionId}:${request.uploadId}`;
    const parts = this.multipartParts.get(key);
    if (
      !upload ||
      !parts ||
      (this.activeMultipartUploads.get(uploadSessionId) !== request.uploadId &&
        this.completedMultipartUploads.get(uploadSessionId) !==
          request.uploadId)
    ) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
    await this.requireProjectEdit(userId, upload.projectId);
    this.assertMeshUploadNotDiscarded(upload);
    const ordered = [...request.parts].sort(
      (a, b) => a.partNumber - b.partNumber
    );
    const buffers = ordered.map((part) => {
      const body = parts.get(part.partNumber);
      if (!body || part.etag !== `etag-${part.partNumber}-${body.byteLength}`) {
        throw new ArtifactStorageError('Multipart part is missing or stale.');
      }
      return body;
    });
    const total = buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
    const assembled = new Uint8Array(total);
    let offset = 0;
    for (const buffer of buffers) {
      assembled.set(new Uint8Array(buffer), offset);
      offset += buffer.byteLength;
    }
    this.uploadBodies.set(upload.objectKey, assembled.buffer);
    this.activeMultipartUploads.delete(uploadSessionId);
    this.completedMultipartUploads.set(uploadSessionId, request.uploadId);
  }

  async abortMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string
  ): Promise<void> {
    const upload = this.uploads.get(uploadSessionId);
    if (!upload) {
      return;
    }
    await this.requireProjectEdit(userId, upload.projectId);
    this.assertMeshUploadNotDiscarded(upload);
    if (
      this.activeMultipartUploads.get(uploadSessionId) !== uploadId &&
      this.completedMultipartUploads.get(uploadSessionId) !== uploadId
    ) {
      return;
    }
    this.multipartParts.delete(`${uploadSessionId}:${uploadId}`);
    this.activeMultipartUploads.delete(uploadSessionId);
    this.completedMultipartUploads.delete(uploadSessionId);
    this.uploadBodies.delete(upload.objectKey);
    this.uploads.delete(uploadSessionId);
  }

  async finalizeArtifact(
    userId: UserId,
    request: FinalizeArtifactRequest
  ): Promise<ArtifactRecord | null> {
    const access = await this.requireProjectEdit(userId, request.projectId);
    const upload = this.uploads.get(request.uploadSessionId);
    const body = upload ? this.uploadBodies.get(upload.objectKey) : undefined;
    if (
      !upload ||
      !body ||
      upload.projectId !== request.projectId ||
      upload.artifactId !== request.artifactId ||
      Date.parse(upload.expiresAt) < Date.now()
    ) {
      return null;
    }
    const completedUploadId = this.completedMultipartUploads.get(
      request.uploadSessionId
    );
    const reservationKey = completedUploadId
      ? `${request.uploadSessionId}:${completedUploadId}`
      : null;
    const reservationCredit = reservationKey
      ? [...(this.multipartParts.get(reservationKey)?.values() ?? [])].reduce(
          (total, part) => total + part.byteLength,
          0
        )
      : 0;
    try {
      this.assertArtifactQuota(
        access.ownerUserId,
        body.byteLength,
        reservationCredit
      );
    } catch (error) {
      // The over-quota object must not linger as unaccounted storage.
      this.uploadBodies.delete(upload.objectKey);
      if (reservationKey) this.multipartParts.delete(reservationKey);
      this.activeMultipartUploads.delete(request.uploadSessionId);
      this.completedMultipartUploads.delete(request.uploadSessionId);
      this.uploads.delete(request.uploadSessionId);
      throw error;
    }
    this.uploads.delete(request.uploadSessionId);
    if (reservationKey) this.multipartParts.delete(reservationKey);
    this.completedMultipartUploads.delete(request.uploadSessionId);

    const artifact: ArtifactRecord = {
      artifactId: request.artifactId,
      projectId: request.projectId,
      kind: upload.kind,
      name: upload.fileName,
      objectKey: upload.objectKey,
      contentType: upload.contentType,
      bytes: body.byteLength,
      createdAt: nowIso(),
      metadata: upload.metadata
    };
    if (
      artifact.kind === 'thumbnail' &&
      (body.byteLength > MAX_THUMBNAIL_BYTES ||
        artifact.contentType !== THUMBNAIL_CONTENT_TYPE)
    ) {
      throw new ArtifactStorageError(
        'Thumbnail artifact is invalid or too large.'
      );
    }
    if (
      artifact.kind === 'reference-image' &&
      !isAcceptableReferenceImageArtifact(artifact.contentType, body.byteLength)
    ) {
      throw new ArtifactStorageError(
        'Reference image artifact is not a PNG or JPEG within the size limit.'
      );
    }
    const encodingProblem = stepSourceArchiveMetadataProblem(
      artifact.kind,
      artifact.metadata,
      body.byteLength
    );
    if (encodingProblem) throw new ArtifactStorageError(encodingProblem);
    if (artifact.kind === 'thumbnail') {
      for (const [artifactId, existing] of this.artifacts) {
        if (
          existing.projectId === artifact.projectId &&
          existing.kind === 'thumbnail'
        ) {
          this.artifacts.delete(artifactId);
          this.uploadBodies.delete(existing.objectKey);
        }
      }
    }
    if (this.discardedMeshArtifacts.has(artifact.artifactId)) return null;
    if (this.projectCopyCleanupClaims.has(artifact.projectId))
      throw new ProjectNotFoundError(artifact.projectId);
    this.artifacts.set(artifact.artifactId, artifact);
    return artifact;
  }

  async discardMeshPayload(
    userId: UserId,
    projectId: string,
    artifactId: string,
    originalKind?: 'stl-import' | 'mesh-import' | 'reference-image'
  ): Promise<{ deleted: boolean }> {
    const access = await this.requireProjectEdit(userId, projectId);
    // Originals are stored files, and finalized records do not identify the
    // uploader. Only the owner may remove them, including cancellation cleanup.
    if (originalKind && access.role !== 'owner')
      throw new ProjectNotFoundError(projectId);
    if (
      (
        await this.loadCopiedImportArchives(userId, toProjectId(projectId))
      ).some((archive) => archive.artifactId === artifactId)
    )
      return { deleted: false };
    const artifact = this.artifacts.get(artifactId);
    const pending = [...this.uploads.values()].find(
      (upload) => upload.artifactId === artifactId
    );
    const known = artifact ?? pending;
    if (!known) {
      const claimedProject = this.discardedMeshArtifacts.get(artifactId);
      return { deleted: !claimedProject || claimedProject === projectId };
    }
    if (
      known.projectId !== projectId ||
      known.kind !== (originalKind ?? 'mesh-payload')
    )
      return { deleted: false };
    const documents = [
      this.projects.get(projectId)!,
      ...(this.revisions.get(projectId) ?? []).map(
        (revision) => revision.document
      )
    ];
    if (
      documents.some((document) =>
        importArtifactIds(document).includes(artifactId)
      )
    )
      return { deleted: false };
    // There is no await between the reference check, claim and removal.
    this.discardedMeshArtifacts.set(artifactId, projectId);
    this.artifacts.delete(artifactId);
    this.uploadBodies.delete(known.objectKey);
    if (pending) {
      const active = this.activeMultipartUploads.get(pending.uploadSessionId);
      const completed = this.completedMultipartUploads.get(
        pending.uploadSessionId
      );
      if (active)
        this.multipartParts.delete(`${pending.uploadSessionId}:${active}`);
      if (completed)
        this.multipartParts.delete(`${pending.uploadSessionId}:${completed}`);
      this.activeMultipartUploads.delete(pending.uploadSessionId);
      this.completedMultipartUploads.delete(pending.uploadSessionId);
      this.uploads.delete(pending.uploadSessionId);
    }
    return { deleted: true };
  }

  async listArtifacts(
    userId: UserId,
    projectId: string
  ): Promise<ListArtifactsResponse> {
    await this.requireProjectRead(userId, projectId);
    return {
      artifacts: Array.from(this.artifacts.values())
        .filter((artifact) => artifact.projectId === projectId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    };
  }

  async getArtifactMetadata(
    userId: UserId,
    artifactId: string
  ): Promise<ArtifactMetadataResponse> {
    const artifact = this.artifacts.get(artifactId);
    if (!artifact) {
      return { artifact: null };
    }
    await this.requireProjectRead(userId, artifact.projectId);
    return { artifact };
  }

  async downloadArtifact(
    userId: UserId,
    artifactId: string
  ): Promise<{ artifact: ArtifactRecord; body: ArtifactBody } | null> {
    const { artifact } = await this.getArtifactMetadata(userId, artifactId);
    if (!artifact) {
      return null;
    }
    const body = this.uploadBodies.get(artifact.objectKey);
    return body ? { artifact, body } : null;
  }

  private ownedProjects(userId: UserId): ProjectDocument[] {
    return Array.from(this.projects.values()).filter(
      (document) => document.ownerUserId === userId
    );
  }

  private organizationOf(projectId: string): ProjectOrganization {
    return this.organization.get(projectId) ?? DEFAULT_PROJECT_ORGANIZATION;
  }

  private summarize(document: ProjectDocument): ProjectSummary {
    const thumbnail = Array.from(this.artifacts.values()).find(
      (artifact) =>
        artifact.projectId === document.projectId &&
        artifact.kind === 'thumbnail'
    );
    return {
      ...summarizeDocument(document),
      ...(thumbnail ? { thumbnailArtifactId: thumbnail.artifactId } : {}),
      organization: this.organizationOf(document.projectId)
    };
  }

  private destroyProject(projectId: string): void {
    this.projectCopyCleanupClaims.delete(projectId);
    this.copiedImportSourceArchives.delete(projectId);
    for (const mappings of this.projectAdoptions.values()) {
      for (const [localId, cloudId] of mappings) {
        if (cloudId === projectId) mappings.delete(localId);
      }
    }
    for (const [artifactId, ownerProject] of this.discardedMeshArtifacts) {
      if (ownerProject === projectId)
        this.discardedMeshArtifacts.delete(artifactId);
    }
    this.projects.delete(projectId);
    this.revisions.delete(projectId);
    this.organization.delete(projectId);
    this.projectMembers.delete(projectId);
    for (const [invitationId, invitation] of this.projectInvitations) {
      if (invitation.projectId === projectId) {
        this.projectInvitations.delete(invitationId);
      }
    }
    for (const [shareLinkId, shareLink] of this.projectShareLinks) {
      if (shareLink.projectId === projectId) {
        this.projectShareLinks.delete(shareLinkId);
      }
    }
    for (const key of this.invitationRateEvents.keys()) {
      if (key.startsWith(`${projectId}:`)) {
        this.invitationRateEvents.delete(key);
      }
    }
    for (const [artifactId, artifact] of this.artifacts) {
      if (artifact.projectId === projectId) {
        this.artifacts.delete(artifactId);
        this.uploadBodies.delete(artifact.objectKey);
      }
    }
    for (const [sessionId, session] of this.uploads) {
      if (session.projectId === projectId) {
        this.uploads.delete(sessionId);
        this.uploadBodies.delete(session.objectKey);
        const activeUploadId = this.activeMultipartUploads.get(sessionId);
        const completedUploadId = this.completedMultipartUploads.get(sessionId);
        if (activeUploadId) {
          this.multipartParts.delete(`${sessionId}:${activeUploadId}`);
        }
        if (completedUploadId) {
          this.multipartParts.delete(`${sessionId}:${completedUploadId}`);
        }
        this.activeMultipartUploads.delete(sessionId);
        this.completedMultipartUploads.delete(sessionId);
      }
    }
  }

  private resolveProjectAccess(
    userId: UserId,
    projectId: string
  ): ProjectAccess {
    const document = this.projects.get(projectId);
    if (!document) {
      throw new ProjectNotFoundError(projectId);
    }
    if (document.ownerUserId === userId) {
      return {
        projectId,
        ownerUserId: document.ownerUserId,
        role: 'owner'
      };
    }
    if (this.organizationOf(projectId).status === 'deleted') {
      throw new ProjectNotFoundError(projectId);
    }
    const member = this.projectMembers.get(projectId)?.get(userId);
    if (!member) {
      throw new ProjectNotFoundError(projectId);
    }
    return {
      projectId,
      ownerUserId: document.ownerUserId,
      role: member.role
    };
  }

  async purgeExpiredUploadSessions(): Promise<number> {
    const now = Date.now();
    let purged = 0;
    for (const [sessionId, session] of this.uploads) {
      if (Date.parse(session.expiresAt) < now) {
        this.uploads.delete(sessionId);
        this.uploadBodies.delete(session.objectKey);
        const activeUploadId = this.activeMultipartUploads.get(sessionId);
        const completedUploadId = this.completedMultipartUploads.get(sessionId);
        if (activeUploadId) {
          this.multipartParts.delete(`${sessionId}:${activeUploadId}`);
        }
        if (completedUploadId) {
          this.multipartParts.delete(`${sessionId}:${completedUploadId}`);
        }
        this.activeMultipartUploads.delete(sessionId);
        this.completedMultipartUploads.delete(sessionId);
        purged += 1;
      }
    }
    return purged;
  }
}

function toInvitationSummary(
  invitation: CreateProjectInvitationInput & { projectId: string }
): ProjectInvitationSummary {
  return {
    invitationId: invitation.invitationId,
    projectId: invitation.projectId,
    email: invitation.email,
    role: invitation.role,
    createdAt: invitation.createdAt,
    expiresAt: invitation.expiresAt
  };
}

function summarizeDocument(document: ProjectDocument): ProjectSummary {
  const latestRevision = document.revisions.at(-1);
  return {
    projectId: document.projectId,
    name: document.name,
    lastRevisionId: latestRevision?.revisionId,
    revisionCount: document.revisions.length,
    updatedAt: latestRevision?.createdAt ?? nowIso(),
    documentVersion: document.version,
    documentBytes: persistedDocumentBytes(withoutDerivedProjection(document))
  };
}

let singleton: InMemoryPersistenceService | undefined;

export function getInMemoryPersistence(): InMemoryPersistenceService {
  if (!singleton) {
    singleton = new InMemoryPersistenceService();
  }

  return singleton;
}
