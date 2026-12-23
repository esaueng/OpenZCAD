import {
  assertDocumentHistory,
  documentStructureError,
  documentEnvelopeError,
  accountReadFieldsError,
  hasValidImportedMeshSources,
  hasValidImportedStepSources,
  ASSISTANT_INTENDED_ROUTE_PARAM,
  type AssistantIntendedRoute
} from '@openzcad/shared';
import {
  MAX_ARTIFACT_UPLOAD_PARTS,
  MAX_CHECKPOINT_REASON_LENGTH,
  MAX_CLOUD_PROJECT_DOCUMENT_BYTES,
  MAX_PROJECT_NAME_LENGTH,
  MAX_PROJECT_CHECKPOINTS,
  MAX_PROJECT_REVISION_RECORDS,
  THUMBNAIL_CONTENT_TYPE,
  REFERENCE_IMAGE_CONTENT_TYPES,
  persistedDocumentBytes,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  PROJECT_STATUSES,
  isProjectCheckpoint,
  isRevisionRecord,
  toArtifactId,
  toProjectId,
  toRevisionId,
  toUploadSessionId,
  type ArtifactKind,
  type CompleteMultipartUploadRequest,
  type CreateProjectRequest,
  type CreateUploadSessionRequest,
  type DeleteProjectRequest,
  type DuplicateProjectRequest,
  type FinalizeImportRequest,
  type ProjectDocument,
  type ProjectStatus,
  type ReorderProjectsRequest,
  type SaveProjectDocumentRequest,
  type SaveRevisionRequest,
  type UnitSystem,
  type UpdateProjectRequest
} from '@openzcad/shared';
import {
  isImportSourceCopyRef,
  isProjectCopyDocumentDigest,
  MAX_IMPORT_SOURCE_COPY_REFS,
  openProjectStorageUpload,
  stepSourceArchiveMetadataProblem,
  type ClientProjectStorage
} from '@openzcad/persistence';
import {
  ASSISTANT_ATTACHMENT_MEDIA_TYPES,
  MAX_ASSISTANT_ATTACHMENTS,
  MAX_ASSISTANT_ATTACHMENT_BYTES,
  MAX_ASSISTANT_ATTACHMENT_TOTAL_BYTES,
  MAX_ASSISTANT_HISTORY_CHARS,
  MAX_ASSISTANT_HISTORY_TURNS,
  type AssistantAttachment,
  type AssistantAttachmentMediaType,
  type AssistantHistoryTurn,
  type CadDocumentDigest
} from '@openzcad/ai-contracts';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Set only for a document or document-request byte-size refusal. */
    readonly limitBytes?: number,
    /** Set only for the lexical structure limit of a document request. */
    readonly documentComplexity = false
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const UNIT_SYSTEMS: readonly UnitSystem[] = ['mm', 'cm', 'm', 'inch'];
const ARTIFACT_KINDS: readonly ArtifactKind[] = [
  'step-import',
  'stl-import',
  'mesh-import',
  'mesh-payload',
  'reference-image',
  'step-export',
  'iges-export',
  'stl-export',
  '3mf-export',
  'obj-export',
  'gltf-export',
  'ply-export',
  'snapshot',
  'thumbnail'
];
const MAX_NAME_LENGTH = MAX_PROJECT_NAME_LENGTH;
const MAX_FILE_NAME_LENGTH = 255;
/**
 * Bound on an R2 multipart upload id. R2 issues opaque ids well over 200
 * characters, so the project-name bound refused every completion. The id is
 * only ever compared with the session's stored one; this only caps the body.
 */
const MAX_MULTIPART_UPLOAD_ID_LENGTH = 2_048;
const MAX_CONTENT_TYPE_LENGTH = 100;
const MAX_REASON_LENGTH = MAX_CHECKPOINT_REASON_LENGTH;
/** Bound on one reorder: a shelf that large is not being dragged by hand. */
const MAX_REORDERED_PROJECTS = 1_000;
const MAX_AI_PROMPT_LENGTH = 4_000;
const MAX_AI_DIGEST_BYTES = 512_000;
const MAX_AI_DIGEST_ITEMS = 1_000;

const MAX_AI_ATTACHMENT_LABEL_LENGTH = 200;
/**
 * The largest assistant proposal body the limits below can accept: every
 * attachment's base64 at the total cap, the digest at its cap, the prompt
 * and history with each character JSON-escaped to six bytes, and room for
 * ids, labels, operation kinds and the object around them.
 */
export const MAX_ASSISTANT_PROPOSAL_BODY_BYTES =
  Math.ceil(MAX_ASSISTANT_ATTACHMENT_TOTAL_BYTES / 3) * 4 +
  MAX_AI_DIGEST_BYTES +
  6 * (MAX_AI_PROMPT_LENGTH + MAX_ASSISTANT_HISTORY_CHARS) +
  64 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export type AssistantRetryReason = 'provider' | 'invalid' | 'preflight';

const RETRY_REASONS: ReadonlySet<unknown> = new Set([
  'provider',
  'invalid',
  'preflight'
]);
const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * A retry's binding, from the request URL's query: `retryOf`, the request
 * id of the attempt it retries as that attempt's response named it (the
 * credit ledger binds the retry to it once), `retryReason`, and
 * `retryFeedback=appended`, which the browser sets only when it appended
 * what failed to the prompt (`feedbackAppended`); without it the prompt is
 * the user's, whole, however it ends. Only a retry (`retryAttempt: 1`) may
 * carry them. Not in the body, whose fields an encrypted project's consent
 * lists exactly, and not in headers, which the macOS bridge and the iPad
 * proxy do not forward; both forward the query.
 */
export function parseAssistantRetryBinding(
  query: URLSearchParams,
  retryAttempt: 0 | 1
): {
  retryOf?: string;
  retryReason?: AssistantRetryReason;
  feedbackAppended?: true;
} {
  const retryOf = query.get('retryOf') ?? undefined;
  const retryReason = query.get('retryReason') ?? undefined;
  const retryFeedback = query.get('retryFeedback') ?? undefined;
  if (
    retryOf !== undefined &&
    (retryAttempt !== 1 || !REQUEST_ID_PATTERN.test(retryOf))
  ) {
    throw badRequest('"retryOf" must be the request id a retry retries.');
  }
  if (
    retryReason !== undefined &&
    (retryAttempt !== 1 || !RETRY_REASONS.has(retryReason))
  ) {
    throw badRequest(
      '"retryReason" must be provider, invalid or preflight on a retry.'
    );
  }
  if (
    retryFeedback !== undefined &&
    (retryAttempt !== 1 || retryFeedback !== 'appended')
  ) {
    throw badRequest('"retryFeedback" must be appended, on a retry.');
  }
  return {
    ...(retryOf === undefined ? {} : { retryOf: retryOf.toLowerCase() }),
    ...(retryReason === undefined
      ? {}
      : { retryReason: retryReason as AssistantRetryReason }),
    ...(retryFeedback === undefined ? {} : { feedbackAppended: true as const })
  };
}

/**
 * The route a proposal request states it means to reach, from the request
 * URL's query (`route=builtin` or `route=personal`); undefined for an
 * older client that states none. Anything else is refused.
 */
export function parseAssistantIntendedRoute(
  query: URLSearchParams
): AssistantIntendedRoute | undefined {
  const route = query.get(ASSISTANT_INTENDED_ROUTE_PARAM) ?? undefined;
  if (route === undefined || route === 'builtin' || route === 'personal') {
    return route;
  }
  throw badRequest(
    `"${ASSISTANT_INTENDED_ROUTE_PARAM}" must be builtin or personal.`
  );
}

export interface AssistantProposalRequest {
  prompt: string;
  digest: CadDocumentDigest;
  history: AssistantHistoryTurn[];
  attachments: AssistantAttachment[];
  expectedConsent?: string;
  /**
   * 1 when the client is automatically retrying a request whose first stream
   * produced unusable output. Varies the provider sticky-routing key so the
   * retry can reach a different provider than the one that just failed.
   */
  retryAttempt: 0 | 1;
  /**
   * Operation kinds the requesting client can parse. Absent from clients
   * built before negotiation existed; see `assistantEnvForClient`.
   */
  operations?: readonly string[];
  /**
   * The user's custom assistant instructions, sent by the browser with each
   * request (ADR-024 amendment 2026-11-14): an account whose library is
   * encrypted keeps them sealed, so the Worker cannot read them from its
   * settings. Absent from older clients, which leave the stored ones.
   */
  customInstructions?: string;
}

/** The settings field's own cap (`settings.assistant.customInstructions`). */
const MAX_CUSTOM_INSTRUCTIONS_LENGTH = 4_000;

function badRequest(message: string): HttpError {
  return new HttpError(400, message);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  maxLength: number
): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw badRequest(`"${key}" must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw badRequest(`"${key}" must be at most ${maxLength} characters.`);
  }
  return trimmed;
}

/**
 * Opens a browser-split document write (ADR-024 Phase 1). With
 * `storageAssets`, the request's document is the browser's storage
 * projection: its uploads are checked against their declared sizes and
 * checksums, and the parser receives the hydrated document while the
 * verified projection travels beside it to the store. Requests without
 * `storageAssets` are the pre-Phase 1 shape and pass through unchanged.
 */
export async function openProjectStorageRequest(
  body: unknown,
  projectIdFromPath?: string
): Promise<{ body: unknown; storage?: ClientProjectStorage }> {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    (body as Record<string, unknown>).storageAssets === undefined
  ) {
    return { body };
  }
  const { storageAssets, ...record } = body as Record<string, unknown>;
  const field =
    record.initialDocument !== undefined ? 'initialDocument' : 'document';
  const document = record[field];
  const projectId =
    projectIdFromPath ??
    (typeof document === 'object' &&
    document !== null &&
    typeof (document as Record<string, unknown>).projectId === 'string'
      ? ((document as Record<string, unknown>).projectId as string)
      : undefined);
  if (!projectId) {
    throw badRequest(`"${field}.projectId" must be a non-empty string.`);
  }
  const opened = await openProjectStorageUpload(
    document,
    storageAssets,
    projectId
  );
  return {
    body: { ...record, [field]: opened.document },
    storage: opened.storage
  };
}

export function parseDiscardMeshPayloadRequest(body: unknown): {
  projectId: string;
  kind?: 'stl-import' | 'mesh-import' | 'reference-image';
} {
  const record = asRecord(body, 'Request body');
  if (
    record.kind !== undefined &&
    record.kind !== 'stl-import' &&
    record.kind !== 'mesh-import' &&
    record.kind !== 'reference-image'
  )
    throw badRequest('Original mesh cleanup kind is invalid.');
  return {
    projectId: requireString(record, 'projectId', 200),
    ...(record.kind ? { kind: record.kind } : {})
  };
}

export function parseCreateProjectRequest(body: unknown): CreateProjectRequest {
  const record = asRecord(body, 'Request body');
  const name = requireString(record, 'name', MAX_NAME_LENGTH);

  const request: CreateProjectRequest = { name };
  if (record.units !== undefined) {
    if (!UNIT_SYSTEMS.includes(record.units as UnitSystem)) {
      throw badRequest(`"units" must be one of: ${UNIT_SYSTEMS.join(', ')}.`);
    }
    request.units = record.units as UnitSystem;
  }
  if (record.document !== undefined) {
    // The device identity is a retry key; the client must understand how to
    // transfer its local records to the returned account identity.
    const document = parseProjectDocument(record.document);
    assertDocumentWithinCeiling(document);
    if (
      record.adoptionProtocolVersion !== 1 &&
      record.adoptionProtocolVersion !== 2
    ) {
      throw new HttpError(
        409,
        'Reload to update before saving this project to your account.'
      );
    }
    request.document = document;
    request.adoptionProtocolVersion = record.adoptionProtocolVersion;
    if (record.adoptionProtocolVersion === 2) {
      // The browser re-homed the document (ADR-024 Phase 1); the device id it
      // came from is the account's retry key.
      request.localProjectId = requireString(record, 'localProjectId', 200);
      request.sourceArtifactIds = parseSourceArtifactIds(
        record.sourceArtifactIds
      );
    }
  }
  if (
    request.adoptionProtocolVersion !== 2 &&
    (record.localProjectId !== undefined ||
      record.sourceArtifactIds !== undefined)
  ) {
    throw badRequest(
      '"localProjectId" and "sourceArtifactIds" belong to a version 2 adoption.'
    );
  }
  if (record.initialDocument !== undefined) {
    if (request.document) {
      throw badRequest(
        'Send either "document" or "initialDocument", not both.'
      );
    }
    const initialDocument = parseProjectDocument(record.initialDocument);
    assertDocumentWithinCeiling(initialDocument);
    request.initialDocument = initialDocument;
  }
  return request;
}

const MAX_ADOPTION_SOURCE_ARTIFACT_IDS = 10_000;

function parseSourceArtifactIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > MAX_ADOPTION_SOURCE_ARTIFACT_IDS ||
    !value.every(
      (id) =>
        typeof id === 'string' &&
        id.length > 0 &&
        id.length <= 200 &&
        !id.startsWith('artifact_local_')
    )
  ) {
    throw badRequest('"sourceArtifactIds" must list archived artifact ids.');
  }
  return [...new Set(value as string[])];
}

export function parseUpdateProjectRequest(
  body: unknown,
  projectIdFromPath: string
): UpdateProjectRequest {
  const record = asRecord(body, 'Request body');
  const request: UpdateProjectRequest = {
    projectId: toProjectId(projectIdFromPath)
  };
  if (record.status !== undefined) {
    if (!PROJECT_STATUSES.includes(record.status as ProjectStatus)) {
      throw badRequest(
        `"status" must be one of: ${PROJECT_STATUSES.join(', ')}.`
      );
    }
    request.status = record.status as ProjectStatus;
  }
  if (record.pinned !== undefined) {
    if (typeof record.pinned !== 'boolean') {
      throw badRequest('"pinned" must be a boolean.');
    }
    request.pinned = record.pinned;
  }
  if (record.sortOrder !== undefined) {
    if (
      typeof record.sortOrder !== 'number' ||
      !Number.isFinite(record.sortOrder)
    ) {
      throw badRequest('"sortOrder" must be a finite number.');
    }
    request.sortOrder = record.sortOrder;
  }
  if (
    request.status === undefined &&
    request.pinned === undefined &&
    request.sortOrder === undefined
  ) {
    throw badRequest(
      'Provide at least one of "status", "pinned", or "sortOrder".'
    );
  }
  return request;
}

export function parseDuplicateProjectRequest(
  body: unknown,
  projectIdFromPath: string
): DuplicateProjectRequest {
  // An empty body is the pre-Phase 1 contract — the server builds the copy.
  const record =
    body === undefined || body === null ? {} : asRecord(body, 'Request body');
  const copy: Pick<
    DuplicateProjectRequest,
    'document' | 'documentDigest' | 'importSources'
  > = {};
  if (record.document !== undefined) {
    // A browser-built copy (ADR-024 Phase 1): the store checks its identity.
    const document = parseProjectDocument(record.document);
    assertDocumentWithinCeiling(document);
    if (!isProjectCopyDocumentDigest(record.documentDigest)) {
      throw badRequest('"documentDigest" must be a SHA-256 hex digest.');
    }
    const importSources = record.importSources ?? [];
    if (
      !Array.isArray(importSources) ||
      importSources.length > MAX_IMPORT_SOURCE_COPY_REFS ||
      !importSources.every(isImportSourceCopyRef)
    ) {
      throw badRequest('"importSources" must list archived import sources.');
    }
    copy.document = document;
    copy.documentDigest = record.documentDigest;
    copy.importSources = importSources;
  } else if (
    record.documentDigest !== undefined ||
    record.importSources !== undefined
  ) {
    throw badRequest(
      '"documentDigest" and "importSources" describe a "document".'
    );
  }
  return {
    ...copy,
    projectId: toProjectId(projectIdFromPath),
    ...(record.name === undefined
      ? {}
      : { name: requireString(record, 'name', MAX_NAME_LENGTH) }),
    ...(record.revisionId === undefined
      ? {}
      : {
          revisionId: toRevisionId(
            requireString(record, 'revisionId', MAX_NAME_LENGTH)
          )
        })
  };
}

export function parseReorderProjectsRequest(
  body: unknown
): ReorderProjectsRequest {
  const record = asRecord(body, 'Request body');
  if (!Array.isArray(record.projectIds)) {
    throw badRequest('"projectIds" must be an array.');
  }
  if (record.projectIds.length > MAX_REORDERED_PROJECTS) {
    throw badRequest(
      `"projectIds" must contain at most ${MAX_REORDERED_PROJECTS} ids.`
    );
  }
  const seen = new Set<string>();
  return {
    projectIds: record.projectIds.map((value, index) => {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw badRequest(`"projectIds[${index}]" must be a non-empty string.`);
      }
      const projectId = value.trim();
      if (seen.has(projectId)) {
        throw badRequest('"projectIds" must not repeat a project.');
      }
      seen.add(projectId);
      return toProjectId(projectId);
    })
  };
}

/**
 * Structural sanity check of the posted document, not a full schema
 * validation: the document blob is round-tripped as-is, so this guards the
 * fields the server itself reads plus path/payload consistency.
 *
 * `projectIdFromPath` is omitted on adoption, where the document supplies the
 * id instead of the URL; the id is still required to be a usable string.
 */
function parseProjectDocument(
  value: unknown,
  projectIdFromPath?: string
): ProjectDocument {
  const invalid =
    documentStructureError(value) ??
    documentEnvelopeError(value) ??
    accountReadFieldsError(value);
  if (invalid) throw badRequest(invalid);
  const record = asRecord(value, '"document"');
  if (projectIdFromPath === undefined) {
    if (
      typeof record.projectId !== 'string' ||
      record.projectId.trim().length === 0
    ) {
      throw badRequest('"document.projectId" must be a non-empty string.');
    }
  } else if (record.projectId !== projectIdFromPath) {
    throw badRequest(
      '"document.projectId" must match the project id in the URL.'
    );
  }
  if (typeof record.name !== 'string' || typeof record.version !== 'number') {
    throw badRequest('"document" is missing required fields.');
  }
  if (
    typeof record.nodes !== 'object' ||
    record.nodes === null ||
    !Array.isArray(record.revisions) ||
    !Array.isArray(record.commandLog)
  ) {
    throw badRequest('"document" is missing required collections.');
  }
  if (
    // Browsers keep the newest MAX_PROJECT_REVISION_RECORDS; a longer list
    // stored unread would break every other browser's lineage check.
    record.revisions.length > MAX_PROJECT_REVISION_RECORDS ||
    !record.revisions.every(isRevisionRecord) ||
    !Array.isArray(record.checkpoints) ||
    record.checkpoints.length > MAX_PROJECT_CHECKPOINTS ||
    !record.checkpoints.every(isProjectCheckpoint)
  ) {
    throw badRequest('"document" has invalid revision or checkpoint history.');
  }
  // A document written by a newer client can carry node kinds and references
  // this deployment does not understand. Normalization migrates forward, never
  // back, so storing one would hand the account a document it cannot rebuild.
  if (
    record.schemaVersion !== undefined &&
    (typeof record.schemaVersion !== 'number' ||
      record.schemaVersion > PROJECT_DOCUMENT_SCHEMA_VERSION)
  ) {
    throw badRequest(
      `"document.schemaVersion" is newer than this deployment supports (${PROJECT_DOCUMENT_SCHEMA_VERSION}). Reload to update.`
    );
  }
  // ADR-024 Phase 1: the account checks the envelope and the parts it reads
  // itself, and nothing else. The browser runs every content check
  // (`assertStorableDocument`) before it writes, and again before it opens
  // a document, so a version it cannot open is refused there.
  try {
    assertDocumentHistory(value as ProjectDocument);
  } catch {
    throw badRequest('Invalid or unsupported project undo history.');
  }
  // The account still reads imported sources (copies, archives, cleanup), so
  // their references must be well formed, in history as in current nodes:
  // undo and redo can restore imports that are absent from current nodes.
  if (!hasValidImportedStepSources(value as ProjectDocument)) {
    throw badRequest('"document" has invalid imported STEP source data.');
  }
  if (!hasValidImportedMeshSources(value as ProjectDocument)) {
    throw badRequest('"document" has invalid imported mesh data.');
  }
  return value as ProjectDocument;
}

/**
 * Refuses an oversize document at the edge. The persistence layer checks this
 * again — it is the layer that owns the invariant — but doing it here keeps a
 * document that can never be stored from being parsed, normalized, and
 * serialized first.
 */
function assertDocumentWithinCeiling(document: ProjectDocument): void {
  const bytes = persistedDocumentBytes(document);
  if (bytes > MAX_CLOUD_PROJECT_DOCUMENT_BYTES) {
    throw new HttpError(
      413,
      `Document is ${bytes} bytes; cloud storage accepts at most ${MAX_CLOUD_PROJECT_DOCUMENT_BYTES}.`,
      MAX_CLOUD_PROJECT_DOCUMENT_BYTES
    );
  }
}

export function parseSaveRevisionRequest(
  body: unknown,
  projectIdFromPath: string
): SaveRevisionRequest {
  const record = asRecord(body, 'Request body');
  if (record.projectId !== projectIdFromPath) {
    throw badRequest('"projectId" must match the project id in the URL.');
  }
  const reason = requireString(record, 'reason', MAX_REASON_LENGTH);
  if (
    typeof record.expectedVersion !== 'number' ||
    !Number.isInteger(record.expectedVersion) ||
    record.expectedVersion < 0
  ) {
    throw badRequest('"expectedVersion" must be a non-negative integer.');
  }
  const document = parseProjectDocument(record.document, projectIdFromPath);
  assertDocumentWithinCeiling(document);
  return {
    projectId: toProjectId(projectIdFromPath),
    reason,
    expectedVersion: record.expectedVersion,
    document,
    ...(record.savedRevisionId === undefined
      ? {}
      : {
          savedRevisionId: toRevisionId(
            requireString(record, 'savedRevisionId', MAX_NAME_LENGTH)
          )
        })
  };
}

export function parseSaveProjectDocumentRequest(
  body: unknown,
  projectIdFromPath: string
): SaveProjectDocumentRequest {
  const record = asRecord(body, 'Request body');
  if (record.projectId !== projectIdFromPath) {
    throw badRequest('"projectId" must match the project id in the URL.');
  }
  if (
    typeof record.expectedVersion !== 'number' ||
    !Number.isInteger(record.expectedVersion) ||
    record.expectedVersion < 0
  ) {
    throw badRequest('"expectedVersion" must be a non-negative integer.');
  }
  const document = parseProjectDocument(record.document, projectIdFromPath);
  assertDocumentWithinCeiling(document);
  return {
    projectId: toProjectId(projectIdFromPath),
    expectedVersion: record.expectedVersion,
    document
  };
}

/**
 * The document a `DELETE /api/projects/:id` expects, from its optional body.
 * Only an absent or empty body is the unconditional deletion older clients
 * send: a deletion cannot be undone, so any other body that does not say
 * exactly what it expects is refused rather than read as one.
 */
export function parseDeleteProjectRequest(
  text: string,
  contentType: string | null
): DeleteProjectRequest {
  if (text === '') return {};
  if (!/^application\/json\s*(?:;|$)/i.test(contentType ?? '')) {
    throw badRequest('Request body must be sent as application/json.');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badRequest('Request body must be valid JSON.');
  }
  const { expectedVersion, expectedUpdatedAt, ...unknown } = asRecord(
    body,
    'Request body'
  );
  if (Object.keys(unknown).length > 0) {
    throw badRequest(
      'Request body may only name "expectedVersion" and "expectedUpdatedAt".'
    );
  }
  if (
    typeof expectedVersion !== 'number' ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0
  ) {
    throw badRequest('"expectedVersion" must be a non-negative integer.');
  }
  if (expectedUpdatedAt === undefined) return { expectedVersion };
  if (typeof expectedUpdatedAt !== 'string' || !expectedUpdatedAt) {
    throw badRequest('"expectedUpdatedAt" must be a non-empty string.');
  }
  return { expectedVersion, expectedUpdatedAt };
}

export function parseCreateUploadSessionRequest(
  body: unknown
): CreateUploadSessionRequest {
  const record = asRecord(body, 'Request body');
  if (!ARTIFACT_KINDS.includes(record.kind as ArtifactKind)) {
    throw badRequest(`"kind" must be one of: ${ARTIFACT_KINDS.join(', ')}.`);
  }
  if (
    record.kind === 'thumbnail' &&
    record.contentType !== THUMBNAIL_CONTENT_TYPE
  ) {
    throw badRequest(
      `Thumbnail contentType must be ${THUMBNAIL_CONTENT_TYPE}.`
    );
  }
  if (
    record.kind === 'reference-image' &&
    !(REFERENCE_IMAGE_CONTENT_TYPES as readonly unknown[]).includes(
      record.contentType
    )
  ) {
    throw badRequest(
      `Reference image contentType must be one of: ${REFERENCE_IMAGE_CONTENT_TYPES.join(', ')}.`
    );
  }
  const metadata =
    record.metadata === undefined
      ? {}
      : asRecord(record.metadata, '"metadata"');
  if (Object.hasOwn(metadata, '__openzcadMultipartUploadId')) {
    throw badRequest('"metadata" contains a reserved field.');
  }
  if (JSON.stringify(metadata).length > 4_000) {
    throw badRequest('"metadata" is too large.');
  }
  const encodingProblem = stepSourceArchiveMetadataProblem(
    String(record.kind),
    metadata
  );
  if (encodingProblem) throw badRequest(encodingProblem);
  if (
    Object.values(metadata).some(
      (value) =>
        typeof value !== 'string' &&
        typeof value !== 'number' &&
        typeof value !== 'boolean'
    )
  ) {
    throw badRequest(
      '"metadata" values must be strings, numbers, or booleans.'
    );
  }
  return {
    projectId: toProjectId(requireString(record, 'projectId', MAX_NAME_LENGTH)),
    fileName: requireString(record, 'fileName', MAX_FILE_NAME_LENGTH),
    contentType: requireString(record, 'contentType', MAX_CONTENT_TYPE_LENGTH),
    kind: record.kind as ArtifactKind,
    metadata: metadata as Record<string, string | number | boolean>
  };
}

export function parseFinalizeImportRequest(
  body: unknown
): FinalizeImportRequest {
  const record = asRecord(body, 'Request body');
  return {
    projectId: toProjectId(requireString(record, 'projectId', MAX_NAME_LENGTH)),
    uploadSessionId: toUploadSessionId(
      requireString(record, 'uploadSessionId', MAX_NAME_LENGTH)
    ),
    artifactId: toArtifactId(
      requireString(record, 'artifactId', MAX_NAME_LENGTH)
    )
  };
}

export function parseCompleteMultipartUploadRequest(
  body: unknown
): CompleteMultipartUploadRequest {
  const record = asRecord(body, 'Request body');
  const uploadId = requireString(
    record,
    'uploadId',
    MAX_MULTIPART_UPLOAD_ID_LENGTH
  );
  if (!Array.isArray(record.parts) || record.parts.length === 0) {
    throw badRequest('"parts" must be a non-empty array.');
  }
  if (record.parts.length > MAX_ARTIFACT_UPLOAD_PARTS) {
    throw badRequest(
      `"parts" cannot exceed ${MAX_ARTIFACT_UPLOAD_PARTS} entries.`
    );
  }
  const seen = new Set<number>();
  const parts = record.parts.map((part) => {
    const partRecord = asRecord(part, 'Upload part');
    const partNumber = partRecord.partNumber;
    if (
      typeof partNumber !== 'number' ||
      !Number.isInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > MAX_ARTIFACT_UPLOAD_PARTS ||
      seen.has(partNumber)
    ) {
      throw badRequest('"partNumber" must be a unique integer in range.');
    }
    seen.add(partNumber);
    return {
      partNumber,
      etag: requireString(partRecord, 'etag', MAX_NAME_LENGTH)
    };
  });
  return { uploadId, parts };
}

/**
 * Decoded byte count of a base64 payload, without allocating the bytes. An
 * attachment is rejected on its declared size before anything tries to decode
 * or forward it.
 */
function base64ByteLength(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function parseAssistantHistory(value: unknown): AssistantHistoryTurn[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw badRequest('"history" must be an array.');
  }
  if (value.length > MAX_ASSISTANT_HISTORY_TURNS) {
    throw badRequest(
      `"history" must contain at most ${MAX_ASSISTANT_HISTORY_TURNS} turns.`
    );
  }
  let characters = 0;
  return value.map((candidate, index) => {
    const turn = asRecord(candidate, `"history[${index}]"`);
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      throw badRequest(`"history[${index}].role" must be user or assistant.`);
    }
    const text = requireString(turn, 'text', MAX_ASSISTANT_HISTORY_CHARS);
    characters += text.length;
    if (characters > MAX_ASSISTANT_HISTORY_CHARS) {
      throw badRequest(
        `"history" must total at most ${MAX_ASSISTANT_HISTORY_CHARS} characters.`
      );
    }
    const answeredQuestionId =
      turn.answeredQuestionId === undefined
        ? undefined
        : requireString(turn, 'answeredQuestionId', 200);
    return {
      role: turn.role,
      text,
      ...(answeredQuestionId ? { answeredQuestionId } : {})
    };
  });
}

function parseAssistantAttachments(value: unknown): AssistantAttachment[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw badRequest('"attachments" must be an array.');
  }
  if (value.length > MAX_ASSISTANT_ATTACHMENTS) {
    throw badRequest(
      `"attachments" must contain at most ${MAX_ASSISTANT_ATTACHMENTS} images.`
    );
  }
  let totalBytes = 0;
  return value.map((candidate, index) => {
    const attachment = asRecord(candidate, `"attachments[${index}]"`);
    if (
      !ASSISTANT_ATTACHMENT_MEDIA_TYPES.includes(
        attachment.mediaType as AssistantAttachmentMediaType
      )
    ) {
      throw badRequest(
        `"attachments[${index}].mediaType" must be one of: ${ASSISTANT_ATTACHMENT_MEDIA_TYPES.join(', ')}.`
      );
    }
    const dataBase64 = attachment.dataBase64;
    if (typeof dataBase64 !== 'string' || dataBase64.length === 0) {
      throw badRequest(`"attachments[${index}].dataBase64" must be a string.`);
    }
    // Reject anything that is not plain base64 before it is put in a data URL,
    // so a payload cannot smuggle a different media type past the allowlist.
    if (dataBase64.length % 4 !== 0 || !BASE64_PATTERN.test(dataBase64)) {
      throw badRequest(
        `"attachments[${index}].dataBase64" is not valid base64.`
      );
    }
    const bytes = base64ByteLength(dataBase64);
    if (bytes > MAX_ASSISTANT_ATTACHMENT_BYTES) {
      throw badRequest(
        `"attachments[${index}]" exceeds the ${Math.floor(MAX_ASSISTANT_ATTACHMENT_BYTES / (1024 * 1024))} MB per-image limit.`
      );
    }
    totalBytes += bytes;
    if (totalBytes > MAX_ASSISTANT_ATTACHMENT_TOTAL_BYTES) {
      throw badRequest(
        `"attachments" exceed the ${Math.floor(MAX_ASSISTANT_ATTACHMENT_TOTAL_BYTES / (1024 * 1024))} MB total limit.`
      );
    }
    return {
      id: requireString(attachment, 'id', 200),
      mediaType: attachment.mediaType as AssistantAttachmentMediaType,
      dataBase64,
      label: requireString(attachment, 'label', MAX_AI_ATTACHMENT_LABEL_LENGTH)
    };
  });
}

export function parseAssistantProposalRequest(
  body: unknown
): AssistantProposalRequest {
  const record = asRecord(body, 'Request body');
  const prompt = requireString(record, 'prompt', MAX_AI_PROMPT_LENGTH);
  const digest = asRecord(record.digest, '"digest"');
  if (
    typeof digest.schemaVersion !== 'number' ||
    typeof digest.projectId !== 'string' ||
    typeof digest.name !== 'string' ||
    typeof digest.units !== 'string' ||
    typeof digest.version !== 'number' ||
    !Array.isArray(digest.parameters) ||
    !Array.isArray(digest.features) ||
    (digest.bodies !== undefined && !Array.isArray(digest.bodies)) ||
    !Array.isArray(digest.warnings)
  ) {
    throw badRequest('"digest" is missing required fields.');
  }
  if (digest.drawing !== undefined) {
    // D06 slice E: the Draw sheet the ask came from. Only its shape is
    // checked here; a reply's annotations are checked against it.
    const drawing = asRecord(digest.drawing, '"digest.drawing"');
    if (
      typeof drawing.sheetId !== 'string' ||
      typeof drawing.ready !== 'boolean' ||
      !Array.isArray(drawing.views) ||
      !Array.isArray(drawing.annotations) ||
      !drawing.views.every(
        (view) =>
          typeof view === 'object' &&
          view !== null &&
          typeof (view as Record<string, unknown>).viewId === 'string' &&
          Array.isArray((view as Record<string, unknown>).edges)
      )
    ) {
      throw badRequest('"digest.drawing" is missing required fields.');
    }
  }
  for (const key of ['parameters', 'features', 'bodies', 'warnings'] as const) {
    const value = digest[key];
    if (Array.isArray(value) && value.length > MAX_AI_DIGEST_ITEMS) {
      throw badRequest(`"digest.${key}" has too many items.`);
    }
  }
  if (
    new TextEncoder().encode(JSON.stringify(digest)).byteLength >
    MAX_AI_DIGEST_BYTES
  ) {
    throw badRequest('"digest" is too large.');
  }
  if (
    record.retryAttempt !== undefined &&
    record.retryAttempt !== 0 &&
    record.retryAttempt !== 1
  ) {
    throw badRequest('"retryAttempt" must be 0 or 1.');
  }
  const operations = record.operations;
  if (
    operations !== undefined &&
    (!Array.isArray(operations) ||
      operations.length > 200 ||
      !operations.every(
        (kind) =>
          typeof kind === 'string' && kind.length > 0 && kind.length <= 64
      ))
  ) {
    throw badRequest('"operations" must be a list of operation kinds.');
  }
  const customInstructions = record.customInstructions;
  if (
    customInstructions !== undefined &&
    (typeof customInstructions !== 'string' ||
      customInstructions.length > MAX_CUSTOM_INSTRUCTIONS_LENGTH)
  ) {
    throw badRequest(
      `"customInstructions" must be text of at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters.`
    );
  }
  const expectedConsent = record.expectedConsent;
  if (
    expectedConsent !== undefined &&
    (typeof expectedConsent !== 'string' || expectedConsent.length > 512)
  ) {
    throw badRequest(
      '"expectedConsent" must be text of at most 512 characters.'
    );
  }
  return {
    prompt,
    digest: digest as unknown as CadDocumentDigest,
    ...(expectedConsent === undefined ? {} : { expectedConsent }),
    history: parseAssistantHistory(record.history),
    attachments: parseAssistantAttachments(record.attachments),
    retryAttempt: record.retryAttempt === 1 ? 1 : 0,
    ...(operations ? { operations: operations as string[] } : {}),
    ...(customInstructions === undefined ? {} : { customInstructions })
  };
}
