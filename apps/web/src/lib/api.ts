import {
  isAnalyticsEnabled,
  trackDetail,
  trackSize,
  durationBucket
} from './analytics';
import type {
  LibraryFolderSnapshot,
  SaveLibraryFolderRequest
} from './libraryFolderCloudSync';
import type { ShareLinkNamesSnapshot } from './e2ee/sealedShareLinkNames';
import type * as SealedSettings from './e2ee/sealedSettings';
import type {
  AccountStorageUsage,
  AccountDeletionPreview,
  AccountDeletionScope,
  AppSettings,
  AppSettingsResponse,
  AssistantDataConsentTicketedRecord,
  AuthConfigResponse,
  AuthSession,
  ArtifactMetadataResponse,
  CompleteMultipartUploadRequest,
  CreateMultipartUploadResponse,
  CreateProjectRequest,
  CreateProjectResponse,
  CreateUploadSessionRequest,
  CreateUploadSessionResponse,
  UploadedArtifactPart,
  DeleteAccountDataRequest,
  DeleteAccountDataResponse,
  DuplicateProjectRequest,
  DuplicateProjectResponse,
  E2eeBlobCleanupResponse,
  E2eeSignedStatementRecord,
  FinalizeArtifactRequest,
  HealthResponse,
  ListProjectsResponse,
  ListRevisionsResponse,
  ProjectCollaborationCapabilitiesResponse,
  ProjectDocument,
  ListArtifactsResponse,
  PurgeProjectsResponse,
  ReorderProjectsRequest,
  ReorderProjectsResponse,
  SaveAssistantCredentialRequest,
  SaveProjectDocumentRequest,
  SaveProjectDocumentResponse,
  SaveRevisionRequest,
  UserId,
  StartEmailLoginRequest,
  StartEmailLoginResponse,
  UpdateAppSettingsRequest,
  UpdateAssistantDataConsentRequest,
  UpdateProjectRequest,
  UpdateProjectResponse,
  VerifyEmailLoginRequest
} from '@openzcad/shared';
import {
  adoptProjectDocument,
  createSavedRevision,
  normalizeDocument,
  normalizeDocumentHistory,
  reidentifyProjectDocument,
  assertStorableDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  accountServerSettings,
  createId,
  compareProjectSummaries,
  E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
  ENCRYPTED_PROJECTS_REQUIRED_CODE,
  holdsOnlyAccountServerSettings,
  SETTINGS_ENCRYPTION_REQUIRED_CODE,
  SETTINGS_SEAL_REQUIRED_CODE,
  withAccountServerSettings,
  PROJECT_FORMAT_UNSUPPORTED_CODE,
  PROJECT_FORMAT_UNSUPPORTED_MESSAGE,
  PROJECT_STORAGE_FORMAT_E2EE_V1,
  LEGACY_PROJECT_FRAME_CONTENT_TYPE,
  toProjectId,
  type E2eeListProjectsExtension,
  type ProjectSummary
} from '@openzcad/shared';
import { splitProjectStorageUpload } from '@openzcad/persistence';
import { desktopFetch, isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';
import { rateLimitOf, retryAfterMs, type RateLimit } from './rateLimit';
import type * as EncryptedProjectsModule from './e2ee/encryptedProjects';
import { localStoragePreferencePins } from './e2ee/preferencePins';
import {
  contentFreeCreate,
  installNewProjectGate,
  installProjectWriteGate,
  newPlaintextProject,
  projectRequest,
  type AssistantSendConsent,
  type NewPlaintextProject,
  type NewProjectCheck,
  type ProjectRequestContext,
  type ProjectWriteCheck
} from './projectWriteGate';
import { isPqSwitchedAccount, pqFloorMarkers } from './e2ee/pqFloorMarker';
import { assistantGrantCurrent } from './e2ee/assistantConsentGrants';
import {
  localStorageEncryptedProjectPins,
  type EncryptedProjectPinStore
} from './e2ee/encryptedProjectPins';
import { unlockedAccount } from './e2ee/unlockedKeys';
import { acceptedRecords, recordDigest } from './e2ee/acceptedRecords';
import type { EncryptedProjectStore } from './e2ee/encryptedProjectStore';
import { getKeySessionRevision, isCurrentKeySession } from './e2ee/keySession';
import { prioritizeShelfEntries } from './projectShelf';
import {
  loadLocalAppSettings,
  loadLocalAppSettingsFor,
  normalizeAppSettings,
  SETTINGS_MERGE_STATE_PREFIX
} from './appSettings';
import { mergeSettingsOntoAccount, sameSettings } from './settingsMerge';
import { accountSettingsMerged } from './accountSettingsEvents';

/** Optional presentation updates; document opens still perform full verification. */
export interface ProjectListingProgress {
  isCurrent(): boolean;
  priorityProjectIds?(projects: readonly ProjectSummary[]): readonly string[];
  onVerified(project: ProjectSummary): void;
}

/** Client-only presentation state; never part of the server/storage contract. */
interface ShelfListingResponse extends ListProjectsResponse {
  pendingEncryptedProjectIds?: ReadonlySet<string>;
  /**
   * Verification stopped at an account rate limit (429), leaving the rest
   * of `pendingEncryptedProjectIds` unasked rather than refused.
   */
  rateLimited?: RateLimit;
}

/**
 * An API call that reached the server and came back refused. Callers need the
 * status to tell a rejected request apart from an unreachable backend: the
 * former is the user's problem to fix, the latter is what offline mode is for.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * The machine-readable `code` the API sends alongside a refusal, when it
     * sends one. Statuses are too coarse for the sync paths: a 409 can mean
     * "already in your account" or "someone else edited this", and those want
     * opposite responses from the client.
     */
    readonly code?: string,
    /**
     * The rest of the refusal body. A fenced write reports the version the
     * account actually holds, and a size refusal reports the ceiling; both let
     * the client explain itself without a second round trip.
     */
    readonly details?: Record<string, unknown>,
    /** The server's `Retry-After` on a 429, in milliseconds. */
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** True when the server rejected the request itself, e.g. failed validation. */
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

export const PROJECT_DOCUMENT_UNAVAILABLE_CODE = 'PROJECT_DOCUMENT_UNAVAILABLE';

/**
 * A save held back while earlier saves' replaced copies are still being
 * freed (migration 0049): each attempt frees more, so it is retried, not
 * reported as a quota refusal or an unreachable account.
 */
export const PROJECT_STORAGE_CLEANUP_PENDING_CODE =
  'PROJECT_STORAGE_CLEANUP_PENDING';

/**
 * An encrypted save or copy held back while stored files of earlier failed
 * writes are still being removed (migration 0055). It is refused before
 * anything is written and each refusal reclaims more, so it is presented
 * and retried like PROJECT_STORAGE_CLEANUP_PENDING.
 */
export const STORAGE_CLEANUP_BUSY_CODE = 'STORAGE_CLEANUP_BUSY';

export function isProjectStorageCleanupPendingError(
  error: unknown
): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    (error.code === PROJECT_STORAGE_CLEANUP_PENDING_CODE ||
      error.code === STORAGE_CLEANUP_BUSY_CODE)
  );
}

/**
 * Runs an account write, trying it again while the account answers that
 * earlier saves' copies are still being freed: each attempt frees a bounded
 * share, and the refusal comes before anything is written, so a retry never
 * saves twice. Stops early (null) once `stillWanted` says the save no longer
 * applies, e.g. the project was closed meanwhile.
 */
export async function retryWhileStorageCleanupPending<T>(
  write: () => Promise<T>,
  stillWanted: () => boolean,
  options: { attempts?: number; delayMs?: number } = {}
): Promise<T | null> {
  const attempts = options.attempts ?? 8;
  const delayMs = options.delayMs ?? 1_000;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (!isProjectStorageCleanupPendingError(error) || attempt >= attempts) {
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!stillWanted()) return null;
  }
}

export function isProjectDocumentUnavailableError(
  error: unknown
): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    error.code === PROJECT_DOCUMENT_UNAVAILABLE_CODE
  );
}

/**
 * The account holds this project in a storage format this build cannot open
 * (end-to-end encrypted, ADR-024 Phase 4). Not an outage and not a repair:
 * the only remedy is a newer OpenZCAD, so callers neither retry nor fall back
 * to a device copy that the account would refuse to save.
 */
export function isProjectFormatUnsupportedError(
  error: unknown
): error is ApiError {
  return (
    error instanceof ApiError && error.code === PROJECT_FORMAT_UNSUPPORTED_CODE
  );
}

/** The refusal with this build's own wording, whatever the Worker said. */
function withProjectFormatMessage(error: unknown): unknown {
  return isProjectFormatUnsupportedError(error)
    ? new ApiError(
        409,
        PROJECT_FORMAT_UNSUPPORTED_MESSAGE,
        PROJECT_FORMAT_UNSUPPORTED_CODE,
        error.details
      )
    : error;
}

/**
 * The account stores documents without reading them (ADR-024 Phase 1), so the
 * browser checks every one it loads, as it checks every one it writes. A
 * version this browser cannot open is reported like an unreadable account
 * copy: the device copy stays open, and autosave waits for an explicit retry
 * rather than overwriting either copy.
 */
function openableAccountDocument(
  document: ProjectDocument,
  projectId: string
): ProjectDocument {
  try {
    const opened = assertStorableDocument(document);
    // The account names the copy by its route; a stored document that claims
    // another project is not this project's copy.
    if (opened.projectId !== projectId)
      throw new Error('It belongs to a different project.');
    return opened;
  } catch (error) {
    throw new ApiError(
      503,
      `The account copy of this project cannot be opened here: ${
        error instanceof Error ? error.message : String(error)
      }`,
      PROJECT_DOCUMENT_UNAVAILABLE_CODE
    );
  }
}

function cloudStatus(status: number): string {
  return status === 401
    ? 'unauthorized'
    : status === 403
      ? 'forbidden'
      : status === 409
        ? 'conflict'
        : status === 413
          ? 'too_large'
          : status === 429
            ? 'rate_limited'
            : status >= 500
              ? 'server'
              : 'other';
}

/**
 * The refusal a failed response carries, with its status, `code` and body
 * kept. The upload routes used to throw a bare `Error` holding the raw JSON
 * text, so a part refused over the storage allowance was retried as if the
 * network had dropped it and then reported to the person as "upload failed"
 * with no reason (`sourceUploadFailure.ts`).
 */
async function apiErrorFromResponse(
  response: Response,
  fallbackMessage?: string
): Promise<ApiError> {
  const text = await response.text().catch(() => '');
  let message = text;
  let code: string | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    const payload = JSON.parse(text) as Record<string, unknown>;
    if (typeof payload.error === 'string') {
      message = payload.error;
    }
    if (typeof payload.code === 'string') {
      code = payload.code;
    }
    details = payload;
  } catch {
    // Plain-text responses remain useful as-is, but are marked: a proxy's
    // page or trace is not worded for a person (`sourceUploadFailure.ts`).
    if (text) details = { unstructuredBody: true };
  }
  return new ApiError(
    response.status,
    message || fallbackMessage || `${response.status} ${response.statusText}`,
    code,
    details,
    response.status === 429 ? retryAfterMs(response.headers) : undefined
  );
}

async function requestJson<T>(
  input: RequestInfo,
  init?: RequestInit,
  observations: {
    documentDownload?: boolean;
    expectedMissing?: boolean;
    projectId?: string;
  } = {}
): Promise<T> {
  const collect = isAnalyticsEnabled();
  const started = performance.now();
  // Use only a fixed operation class; never send the URL or embedded IDs.
  const projectCall =
    typeof input === 'string' && input.startsWith('/api/projects');
  const writing = !['GET', 'HEAD', 'OPTIONS'].includes(init?.method ?? 'GET');
  let response: Response;
  try {
    response = await desktopFetch(input, {
      ...init,
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        ...(observations.documentDownload
          ? { accept: LEGACY_PROJECT_FRAME_CONTENT_TYPE }
          : {}),
        ...(init?.headers ?? {})
      }
    });
  } catch (error) {
    if (collect && projectCall) {
      trackDetail(writing ? 'error_cloud_save' : 'error_cloud_load');
      trackDetail('cloud_status', 'network');
    }
    throw error;
  }
  if (collect && projectCall) {
    if (!response.ok) {
      // Revision retention's documented null result is not a load failure.
      if (!(observations.expectedMissing && response.status === 404)) {
        trackDetail(writing ? 'error_cloud_save' : 'error_cloud_load');
        trackDetail('cloud_status', cloudStatus(response.status));
      }
    } else if (writing && typeof init?.body === 'string') {
      trackSize('transfer_upload', new Blob([init.body]).size);
      const bucket = durationBucket(performance.now() - started);
      if (bucket) trackDetail('save_latency', bucket);
    }
  }

  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }

  if (
    observations.projectId &&
    response.headers.get('content-type')?.split(';')[0] ===
      LEGACY_PROJECT_FRAME_CONTENT_TYPE
  ) {
    const { readLegacyProjectFrame, LegacyProjectTransportError } =
      await import('./legacyProjectReader');
    try {
      return (await readLegacyProjectFrame(
        response,
        observations.projectId,
        desktopFetch,
        collect ? (bytes) => trackSize('transfer_download', bytes) : undefined
      )) as T;
    } catch (error) {
      if (collect && projectCall) {
        trackDetail('error_cloud_load');
        trackDetail(
          'cloud_status',
          error instanceof LegacyProjectTransportError
            ? error.status
              ? cloudStatus(error.status)
              : 'network'
            : 'server'
        );
      }
      if (error instanceof LegacyProjectTransportError) {
        if (error.status)
          throw new ApiError(
            error.status,
            error.cause instanceof Error ? error.cause.message : error.message,
            error.code,
            error.details
          );
        throw error.cause;
      }
      throw new ApiError(
        503,
        `The account copy of this project cannot be opened here: ${error instanceof Error ? error.message : String(error)}`,
        PROJECT_DOCUMENT_UNAVAILABLE_CODE
      );
    }
  }
  if (collect && observations.documentDownload && !writing) {
    // Read once and measure the successfully parsed UTF-8 JSON body. Content-
    // Length may describe compressed bytes or be absent; names/IDs stay local.
    const text = await response.text();
    const value = JSON.parse(text) as T;
    trackSize('transfer_download', new TextEncoder().encode(text).byteLength);
    return value;
  }
  return (await response.json()) as T;
}

// --- Encrypted projects (ADR-024 Phase 4) ---------------------------------

/**
 * Projects this device holds as end-to-end encrypted (format 2), pinned
 * across reloads (`e2ee/encryptedProjectPins.ts`). Loaded on first use.
 */
let pinStore: EncryptedProjectPinStore | null = null;
const encryptedProjectPins = () =>
  (pinStore ??= localStorageEncryptedProjectPins());

/**
 * Pinned projects the account's latest listing reports as not encrypted,
 * with the name it listed. They stay encrypted here; a failed write names
 * the disagreement, and Settings › Encryption offers the owner's reset.
 */
const formatMismatchIds = new Map<string, string | null>();

/**
 * Listeners to changes of this device's pins as the page shows them (a
 * disagreement found, an unfinished cutover, a reset): the shelf, the
 * editor and Settings › Encryption re-read them.
 */
const pinListeners = new Set<() => void>();
let pinRevision = 0;
function pinsChanged(): void {
  pinRevision += 1;
  for (const listener of pinListeners) listener();
}

/** Another tab's pins changed: re-read. */
function onPinStorage(event: StorageEvent): void {
  if (event.key === null || event.key.startsWith('openzcad:e2ee-encrypt')) {
    pinsChanged();
  }
}

export function subscribeEncryptedPins(listener: () => void): () => void {
  if (!pinListeners.size && typeof window !== 'undefined') {
    window.addEventListener('storage', onPinStorage);
  }
  pinListeners.add(listener);
  return () => {
    pinListeners.delete(listener);
    if (!pinListeners.size && typeof window !== 'undefined') {
      window.removeEventListener('storage', onPinStorage);
    }
  };
}

/** Bumped on every change {@link subscribeEncryptedPins} reports. */
export function encryptedPinsRevision(): number {
  return pinRevision;
}

/**
 * The encrypted-project module, loaded the first time a format-2 project is
 * listed, created, opened or saved, so no crypto reaches the entry chunk.
 */
let encryptedModule: Promise<typeof EncryptedProjectsModule> | null = null;
const encryptedProjects = () =>
  (encryptedModule ??= import('./e2ee/encryptedProjects'));

/**
 * Records which listed projects are encrypted, for the dispatch below. A
 * project is pinned as encrypted the first time it is seen so; a listing
 * that later reports another format does not unpin it (only this device's
 * own decrypt run does, `forgetEncryptedProject`), it is only noted as a
 * disagreement.
 */
export function rememberProjectFormats(
  projects: readonly Pick<ProjectSummary, 'projectId' | 'storageFormat'>[]
): void {
  const pins = encryptedProjectPins();
  let changed = false;
  const wasDegraded = pins.degraded;
  for (const project of projects) {
    if (project.storageFormat === PROJECT_STORAGE_FORMAT_E2EE_V1) {
      pins.pin(project.projectId);
      changed = formatMismatchIds.delete(project.projectId) || changed;
    } else if (pins.has(project.projectId)) {
      const name = (project as { name?: unknown }).name;
      if (!formatMismatchIds.has(project.projectId)) changed = true;
      formatMismatchIds.set(
        project.projectId,
        typeof name === 'string' ? name : null
      );
    }
  }
  if (changed || pins.degraded !== wasDegraded) pinsChanged();
}

/**
 * Pins one project as encrypted: this page created, copied or encrypted
 * it, or a route answered that it is stored encrypted.
 */
export function rememberEncryptedProject(projectId: string): boolean {
  const pins = encryptedProjectPins();
  const wasDegraded = pins.degraded;
  const changed = formatMismatchIds.delete(projectId);
  const saved = pins.pin(projectId);
  if (changed || pins.degraded !== wasDegraded) pinsChanged();
  return saved;
}

/**
 * Refuses unless the project's pin is saved on this device, pinning it
 * first if it can: no encrypted project is opened, written, created or
 * copied here unless a reload would still hold it as encrypted.
 */
export function requireDurablePin(projectId: string): void {
  const pins = encryptedProjectPins();
  if (pins.resetElsewhere(projectId)) {
    throw pinsResetElsewhere({ projectId });
  }
  if (!pins.pinDurably(projectId)) {
    throw pinStorageUnavailable();
  }
}

/**
 * Whether the project's content must stay encrypted on its way off this
 * device: it is pinned as encrypted, its switch to encryption did not
 * finish here, another tab reset it, or it came from such a project under
 * a new or different id (`carryEncryptionRequirement`). Its plaintext is
 * refused at every send, and its adoption is encrypted only.
 */
export function encryptionRequired(
  projectId: string | null | undefined
): boolean {
  return projectId
    ? encryptionHeldHere(projectId) ||
        encryptedProjectPins().encryptionRequired(projectId)
    : false;
}

/**
 * Content of `sourceProjectId` is about to move under `destinationId` (a
 * copy, a branch, a device copy, or an adoption the account answered with
 * another project): when the source's content must stay encrypted, so must
 * the destination's, recorded durably before anything is written under it,
 * or this refuses and nothing is moved.
 *
 * `account`: the destination is a project the account holds (an adoption
 * it redirected), so it is pinned as encrypted and only ever read and
 * written through the encrypted routes. Otherwise (a device copy, which
 * has no account copy yet) only the requirement is recorded: its plaintext
 * is refused everywhere and its adoption is encrypted only. Never lifted
 * by the account's word; only the owner's confirmed reset, or this
 * device's own decrypt run, drops either.
 */
export function carryEncryptionRequirement(
  sourceProjectId: string,
  destinationId: string,
  options: { account: boolean }
): void {
  if (!encryptionRequired(sourceProjectId)) return;
  const pins = encryptedProjectPins();
  if (pins.resetElsewhere(destinationId)) {
    throw pinsResetElsewhere({ projectId: destinationId });
  }
  const wasDegraded = pins.degraded;
  const saved = options.account
    ? pins.pinDurably(destinationId)
    : pins.requireEncryption(destinationId);
  if (saved && options.account) formatMismatchIds.delete(destinationId);
  pinsChanged();
  if (!saved) {
    throw pins.resetElsewhere(destinationId)
      ? pinsResetElsewhere({ projectId: destinationId })
      : pinStorageUnavailable(
          wasDegraded ? undefined : { projectId: destinationId }
        );
  }
}

/**
 * Why this tab may not write the project now, if it may not: another tab
 * reset its pin (or the store) since this tab first saw it, or its switch
 * to end-to-end encryption has not been seen to finish on this device.
 * Checked before every outbound write of the project
 * (`projectWriteGate.ts`), and by the room before it submits.
 */
export function projectWriteRefusal(
  projectId: string | null | undefined
): ApiError | null {
  if (!projectId) return null;
  const pins = encryptedProjectPins();
  if (pins.resetElsewhere(projectId)) return pinsResetElsewhere({ projectId });
  if (pins.cutoverUnresolved(projectId)) {
    // Unreadable storage reads as unresolved: say why instead.
    return pins.degraded
      ? pinStorageUnavailable({ projectId })
      : cutoverUnresolvedError({ projectId });
  }
  return null;
}

/** Throws {@link projectWriteRefusal}'s refusal, if there is one. */
export function requireProjectWritable(projectId: string): void {
  const refusal = projectWriteRefusal(projectId);
  if (refusal) throw refusal;
}

export const E2EE_PLAINTEXT_REFUSED_CODE = 'E2EE_PLAINTEXT_REFUSED';

/**
 * A request decided as plaintext before the project was pinned as
 * encrypted here (by a listing or another tab) reached its send: refused
 * there, so nothing went out without encryption.
 */
export function plaintextRefusedError(
  details?: Record<string, unknown>
): ApiError {
  return new ApiError(
    409,
    'This device now keeps this project end-to-end encrypted, so nothing was sent without encryption. Your changes stay on this device; try again to send them encrypted.',
    E2EE_PLAINTEXT_REFUSED_CODE,
    details
  );
}

/**
 * Whether the project is pinned and settled as encrypted on this device:
 * pinned, with pins that can be read and saved, its switch to encryption
 * seen to finish here, not reset in another tab or reset unconfirmed, and
 * the account's latest listing not disagreeing. Only such a project may
 * reach the assistant, and only with this device's grant
 * (`assistantSendBlock`). Every other state that holds a project as
 * encrypted (an unresolved cutover, a reset elsewhere, a degraded store, a
 * requirement carried to a project the account does not hold encrypted)
 * is not settled. Read from this device's pins only, never lifted by an
 * answer from the account; synchronous.
 */
export function encryptedProjectSettled(
  projectId: string | null | undefined
): boolean {
  if (!projectId) return false;
  const pins = encryptedProjectPins();
  // `has` holds every project while degraded: ask that first.
  if (pins.degraded) return false;
  if (pins.resetElsewhere(projectId) || pins.resetUnconfirmed(projectId)) {
    return false;
  }
  if (pins.cutoverUnresolved(projectId)) return false;
  if (formatMismatchIds.has(projectId)) return false;
  if (!pins.has(projectId)) return false;
  // Read again: a read above that failed degrades the store.
  return !pins.degraded;
}

/**
 * Whether the assistant stays off for the project with no consent asked:
 * this device holds it as encrypted, but not as a settled encrypted
 * project (`encryptedProjectSettled`). The panel shows why, and no consent
 * gate is mounted for it.
 */
export function assistantHeldUnsettled(
  projectId: string | null | undefined
): boolean {
  return encryptionRequired(projectId) && !encryptedProjectSettled(projectId);
}

/**
 * Why an assistant request about the project may not leave now, or null:
 * - `reset`: another tab reset it, so this tab must reload first;
 * - `unsettled`: this device holds it as encrypted, but not as a settled
 *   encrypted project (`encryptedProjectSettled`);
 * - `consent`: a settled encrypted project, but the request carries no
 *   consent for exactly this project that is still this device's grant
 *   (`e2ee/assistantConsentGrants.ts`): never made here, or stopped since.
 * A project this device does not hold as encrypted needs no consent.
 * Synchronous: the send gate asks it immediately before the send.
 */
export type AssistantSendBlock = 'reset' | 'unsettled' | 'consent';

export function assistantSendBlock(
  projectId: string,
  consent: AssistantSendConsent | undefined
): AssistantSendBlock | null {
  if (encryptedProjectPins().resetElsewhere(projectId)) return 'reset';
  if (!encryptionRequired(projectId)) return null;
  if (!encryptedProjectSettled(projectId)) return 'unsettled';
  if (!consent || consent.projectId !== projectId) return 'consent';
  return assistantGrantCurrent(consent) ? null : 'consent';
}

/**
 * The gate's check, run synchronously immediately before each request or
 * room frame is sent (`projectWriteGate.ts`): no write of a project this
 * tab may not write, and no plaintext of a project this device holds as
 * encrypted now, whatever its sender decided before it awaited anything.
 * This device's own decrypt run stages plaintext before its cutover.
 *
 * An assistant request is not a write of its project, but carries its
 * content in plaintext: refused in a tab that must reload first, and for
 * any project this device holds as encrypted unless it is pinned and
 * settled as encrypted here and the request's consent is still this
 * device's grant for it (`assistantSendBlock`).
 */
const checkProjectSend: ProjectWriteCheck = ({
  projectId,
  payload,
  migration,
  assistant,
  assistantConsent
}) => {
  if (assistant) {
    const block = assistantSendBlock(projectId, assistantConsent);
    if (block === 'reset') throw pinsResetElsewhere({ projectId });
    if (block !== null) throw plaintextRefusedError({ projectId });
    return;
  }
  requireProjectWritable(projectId);
  if (
    payload === 'plaintext' &&
    migration !== 'decrypt' &&
    (isEncryptedProject(projectId) ||
      encryptedProjectPins().encryptionRequired(projectId))
  ) {
    throw plaintextRefusedError({ projectId });
  }
};

installProjectWriteGate(checkProjectSend);

/**
 * Plaintext storage refused because the account is past its post-quantum
 * floor (ADR-024 stage (b), #2618).
 */
export function pqEncryptionRequiredError(
  action: 'create' | 'decrypt' = 'create'
): ApiError {
  const detail =
    action === 'decrypt'
      ? '. This project stays encrypted. Unlock encryption in Settings › Encryption and turn off “Encrypt new projects” to continue.'
      : ', so nothing was sent without encryption. Try again to create it encrypted, or unlock encryption in Settings › Encryption.';
  return new ApiError(
    409,
    `This account now uses post-quantum end-to-end encryption${detail}`,
    E2EE_PQ_ENCRYPTION_REQUIRED_CODE
  );
}

/**
 * The gate's check of a plaintext create, adoption or copy, immediately
 * before it is sent (#2618). The account's floor may have been recorded,
 * in this tab or another, after its sender decided (during storage
 * preparation, or the library preference read). Only a decision that
 * already knew the floor and verified the account's post-floor "off" sends
 * plaintext then. A request whose sender did not name its account (the
 * session could not be read) or declared nothing is refused outright:
 * nothing says which account's floor applies.
 */
const checkNewPlaintextProject: NewProjectCheck = (decided) => {
  if (!decided?.userId) throw preferenceUnverified();
  if (decided.afterFloor) return;
  if (pqFloorMarkers().load(decided.userId) !== null) {
    throw pqEncryptionRequiredError();
  }
};

installNewProjectGate(checkNewPlaintextProject);

/**
 * A request carrying the project's content in plaintext, and that of any
 * `sources` it came from (`projectRequest`).
 */
const plaintextOf = (
  projectId: string,
  init: RequestInit = {},
  sources?: readonly string[]
): RequestInit =>
  projectRequest(
    {
      projectId,
      payload: 'plaintext',
      ...(sources?.length ? { sources } : {})
    },
    init
  );

/**
 * Whether another tab reset pins this tab still holds in memory, so this
 * tab writes none of those projects until it reloads.
 */
export function encryptedPinsResetElsewhere(): boolean {
  return encryptedProjectPins().staleTab;
}

/** Whether another tab reset this project's pin (or the store). */
export function encryptedProjectResetElsewhere(
  projectId: string | null | undefined
): boolean {
  return projectId ? encryptedProjectPins().resetElsewhere(projectId) : false;
}

/** Refuses before an encrypted create or copy while pins are unavailable. */
function requirePinStorage(): void {
  if (encryptedProjectPins().degraded) throw pinStorageUnavailable();
}

/**
 * Pins a project this page just created or copied encrypted, or refuses.
 * The document is this page's own; the summary's id comes from the
 * account's answer, so one that names another project is refused rather
 * than pinned in its place.
 */
function pinCreated<
  T extends {
    project: { projectId: string };
    document: { projectId: string };
  }
>(created: T): T {
  if (created.project.projectId !== created.document.projectId) {
    throw new ApiError(
      502,
      'The account answered for another project than the one this browser created. Nothing more was sent.'
    );
  }
  if (!rememberEncryptedProject(created.document.projectId)) {
    throw encryptedProjectPins().resetElsewhere(created.document.projectId)
      ? pinsResetElsewhere({ projectId: created.document.projectId })
      : pinStorageUnavailable();
  }
  return created;
}

/**
 * Unpins a project once this device's own decrypt run has cut it over to
 * plaintext (ADR-024 Phase 7, slice 7-3). Nothing else may call this: no
 * account record of the reverse path is signed by the owner, so the
 * account's word alone never turns encryption off for a project here.
 */
export function forgetEncryptedProject(projectId: string): void {
  // Its format is known here now, so no encrypt switch is left unknown.
  // Not saved (storage full or blocked): it stays pinned, so its writes
  // name the disagreement and the owner's reset is offered, which is safe.
  if (encryptedProjectPins().resetProject(projectId)) {
    formatMismatchIds.delete(projectId);
  }
  pinsChanged();
}

/**
 * Just before this device's encrypt run asks for a project's cutover:
 * records that its outcome is unknown here, then saves the pin, or refuses
 * (nothing is asked). Both stay whatever the cutover answers, since a lost
 * or failed answer does not prove the cutover did not happen; only
 * {@link finishEncryptCutover} or the owner's confirmed reset clears them.
 */
export function beginEncryptCutover(projectId: string): void {
  const pins = encryptedProjectPins();
  try {
    if (pins.resetElsewhere(projectId)) throw pinsResetElsewhere({ projectId });
    if (pins.degraded || !pins.markCutoverUnresolved(projectId)) {
      throw pinStorageUnavailable();
    }
    requireDurablePin(projectId);
  } finally {
    pinsChanged();
  }
}

/**
 * This device's own cutover call, in the run that asked for it, answered
 * success: pinned, and no longer unresolved. The one way besides the
 * owner's confirmed reset that the record is cleared.
 *
 * A migration status that says the project is cut over, purging or done
 * never clears it: that answer is not bound to this device's attempt.
 * Nor can this device check the switch for itself: the encrypted versions
 * it staged verify and decrypt whether or not the cutover happened (the
 * account holds them from staging either way), and nothing the account
 * returns proves its plaintext copy was retired. A resume that finds the
 * switch done only pins the project ({@link noteEncryptCutoverFound}).
 */
export function finishEncryptCutover(projectId: string): void {
  if (!rememberEncryptedProject(projectId)) throw pinStorageUnavailable();
  encryptedProjectPins().resolveCutover(projectId);
  pinsChanged();
}

/**
 * A migration status says the project is cut over: pinned as encrypted
 * (the account's word may only add protection), with any unresolved
 * record kept, since the status is not this device's own cutover answer.
 */
export function noteEncryptCutoverFound(projectId: string): void {
  rememberEncryptedProject(projectId);
}

/**
 * Whether this device asked for the project's encrypt cutover and has not
 * seen it complete: the project is held as encrypted here, but may still be
 * stored in plaintext.
 */
export function encryptCutoverUnresolved(
  projectId: string | null | undefined
): boolean {
  return projectId
    ? encryptedProjectPins().cutoverUnresolved(projectId)
    : false;
}

/** Why an encrypted project is stuck on this device, if it is. */
export type EncryptedPinProblem = 'unresolved' | 'mismatch';

export function encryptedPinProblem(
  projectId: string | null | undefined
): EncryptedPinProblem | null {
  if (!projectId) return null;
  if (encryptCutoverUnresolved(projectId)) return 'unresolved';
  return formatMismatchIds.has(projectId) && isEncryptedProject(projectId)
    ? 'mismatch'
    : null;
}

/**
 * Pinned projects the account's latest listing reports as not encrypted,
 * with the name it listed (null when it listed none).
 */
export function formatMismatchedProjects(): {
  projectId: string;
  name: string | null;
}[] {
  return [...formatMismatchIds]
    .filter(([projectId]) => isEncryptedProject(projectId))
    .map(([projectId, name]) => ({ projectId, name }));
}

/**
 * What only the owner can give: their explicit confirmation, in this
 * page's own dialog, of a reset that the account's word never triggers.
 */
export interface OwnerConfirmation {
  readonly confirmedByOwner: true;
}

/**
 * "Treat as not encrypted on this device": the owner confirmed that this
 * device should stop holding the project as encrypted. Drops its pin and
 * its unfinished-cutover record; its next listing decides its format, as
 * for a project this device never saw. Never called on the account's
 * word (a listing, a status, an abandoned migration).
 *
 * Whether it was reset: false, with nothing changed, when the reset could
 * not be saved on this device (browser storage full or blocked), so a
 * reload would still hold the project as before.
 */
export function treatProjectAsNotEncrypted(
  projectId: string,
  confirmation: OwnerConfirmation
): boolean {
  if (confirmation.confirmedByOwner !== true) return false;
  const reset = encryptedProjectPins().resetProject(projectId);
  if (reset) formatMismatchIds.delete(projectId);
  pinsChanged();
  return reset;
}

/**
 * Whether this tab's last reset of the project was saved but could not be
 * confirmed: the project (and, the store being degraded, every project) is
 * still held as encrypted, here and after a reload.
 */
export function projectResetUnconfirmed(projectId: string): boolean {
  return encryptedProjectPins().resetUnconfirmed(projectId);
}

/**
 * The owner confirmed "Treat as not encrypted on this device" for this
 * device's pin storage after a pin could not be saved: every saved pin is
 * kept, and the projects whose pins were lost are pinned again by the next
 * listing that reports them encrypted. Whether the pins work normally now.
 */
export function resetEncryptedProjectPins(
  confirmation: OwnerConfirmation
): boolean {
  if (confirmation.confirmedByOwner !== true) return false;
  const healthy = encryptedProjectPins().resetDegraded();
  pinsChanged();
  return healthy;
}

export const E2EE_FORMAT_MISMATCH_CODE = 'E2EE_FORMAT_MISMATCH';
export const E2EE_PIN_STORAGE_UNAVAILABLE_CODE = 'E2EE_PIN_STORAGE_UNAVAILABLE';
export const E2EE_CUTOVER_UNRESOLVED_CODE = 'E2EE_CUTOVER_UNRESOLVED';
export const E2EE_PINS_RESET_ELSEWHERE_CODE = 'E2EE_PINS_RESET_ELSEWHERE';

/**
 * Another tab reset what this tab holds of the project's encryption: this
 * tab sends nothing for it until it reloads.
 */
export function pinsResetElsewhere(
  details?: Record<string, unknown>
): ApiError {
  return new ApiError(
    409,
    'This project’s encryption setting was reset in another OpenZCAD tab, so this tab sent nothing. Reload this tab before making changes. Your work on this device is kept.',
    E2EE_PINS_RESET_ELSEWHERE_CODE,
    details
  );
}

/** The codes whose recovery is "Treat as not encrypted on this device". */
export function isEncryptedPinProblemError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === E2EE_FORMAT_MISMATCH_CODE ||
      error.code === E2EE_PIN_STORAGE_UNAVAILABLE_CODE ||
      error.code === E2EE_CUTOVER_UNRESOLVED_CODE)
  );
}

/**
 * Whether this device cannot read its encrypted-project pins, or once
 * could not save one, so it holds every project as encrypted. Work that
 * must know a project's real format (a complete backup) refuses meanwhile.
 */
export function encryptedProjectPinsUnavailable(): boolean {
  return encryptedProjectPins().degraded;
}

export function pinStorageUnavailable(
  details?: Record<string, unknown>
): ApiError {
  return new ApiError(
    409,
    'This device could not save which projects are end-to-end encrypted (its site storage is blocked or full), so it treats every project as encrypted and sent nothing without encryption. Your work on this device is kept. Allow site storage and free up space, then choose “Treat as not encrypted on this device” in Settings › Encryption. Do not clear this site’s data: it holds unsynced work and this device’s encryption keys.',
    E2EE_PIN_STORAGE_UNAVAILABLE_CODE,
    details
  );
}

/**
 * A pinned project's encrypted write or read failed while the account
 * lists it as not encrypted, or while this device cannot read or save its
 * pins and so holds every project as encrypted: said plainly, since
 * nothing went to the plaintext routes instead.
 */
function withFormatMismatch(projectId: string, error: unknown): unknown {
  if (encryptedProjectPins().resetElsewhere(projectId)) {
    return pinsResetElsewhere(
      error instanceof ApiError ? error.details : undefined
    );
  }
  if (encryptedProjectPinsUnavailable()) {
    return pinStorageUnavailable(
      error instanceof ApiError ? error.details : undefined
    );
  }
  if (encryptCutoverUnresolved(projectId)) {
    return cutoverUnresolvedError(
      error instanceof ApiError ? error.details : undefined
    );
  }
  if (!formatMismatchIds.has(projectId)) return error;
  return new ApiError(
    409,
    'This device keeps this project end-to-end encrypted, but your account now lists it as not encrypted, so nothing was sent without encryption. Your changes stay on this device. If you stopped encrypting it on another device, choose “Treat as not encrypted on this device”.',
    E2EE_FORMAT_MISMATCH_CODE,
    error instanceof ApiError ? error.details : undefined
  );
}

/**
 * A project whose switch to end-to-end encryption this device asked for
 * and has not seen finish: it is held as encrypted here, so it is neither
 * saved nor backed up as plaintext until the switch is retried or reset.
 */
export function cutoverUnresolvedError(
  details?: Record<string, unknown>
): ApiError {
  return new ApiError(
    409,
    'The switch to end-to-end encryption didn’t finish on this device, so it keeps this project encrypted and sent nothing without encryption. Your changes stay on this device. Retry encrypting it in Settings › Encryption, or choose “Treat as not encrypted on this device”.',
    E2EE_CUTOVER_UNRESOLVED_CODE,
    details
  );
}

/** Runs an encrypted-route call, naming a format disagreement if it fails. */
async function viaEncryptedRoute<T>(
  projectId: string,
  call: () => Promise<T>
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw withFormatMismatch(projectId, error);
  }
}

/**
 * What encrypted projects keep on this device: anything the encrypted
 * routes do not store. Their files, thumbnails, exports, measurements and
 * view state (4-6, 4-7), copies, branches and adoption (4-8) go through the
 * encrypted routes, never the plaintext ones, which refuse here before
 * anything is sent: the Worker would refuse a format-2 project too, but
 * only after receiving its data.
 */
export const E2EE_LOCAL_ONLY_CODE = 'E2EE_LOCAL_ONLY';

export function encryptedLocalOnly(what: string): ApiError {
  return new ApiError(
    409,
    `${what} of end-to-end encrypted projects stay on this device for now.`,
    E2EE_LOCAL_ONLY_CODE
  );
}

/**
 * Whether this device holds the project as stored encrypted (format 2):
 * pinned when first seen so, and kept across reloads and listings.
 */
export function isEncryptedProject(projectId: string | null | undefined) {
  return projectId ? encryptedProjectPins().has(projectId) : false;
}

/**
 * Whether this device holds what it knows of the project's encryption: it
 * is pinned as encrypted, its switch to encryption did not finish here, or
 * another tab reset it. A cached copy of such a project is never device
 * only, whatever the account's listing leaves out: it is not offered to
 * be saved to the account as a new project, and an adoption of it is only
 * ever encrypted (`adoptProject`).
 */
export function encryptionHeldHere(
  projectId: string | null | undefined
): boolean {
  return (
    isEncryptedProject(projectId) ||
    encryptCutoverUnresolved(projectId) ||
    encryptedProjectResetElsewhere(projectId)
  );
}

export const E2EE_PREFERENCE_UNVERIFIED_CODE = 'E2EE_PREFERENCE_UNVERIFIED';
export const E2EE_CONFIG_UNAVAILABLE_CODE = 'E2EE_CONFIG_UNAVAILABLE';

function preferenceUnverified(): ApiError {
  return new ApiError(
    409,
    'This account’s “Encrypt new projects” setting could not be checked, so nothing was sent. Unlock encryption in Settings › Encryption, or try again.',
    E2EE_PREFERENCE_UNVERIFIED_CODE
  );
}

/** A route's JSON body, or undefined when it is unreachable or not JSON. */
async function readOptionalJson(
  path: string
): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await desktopFetch(path, { credentials: 'same-origin' });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    return body !== null && typeof body === 'object'
      ? (body as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

async function readCreationConfig() {
  const [session, configAnswer] = await Promise.all([
    readOptionalJson('/api/session'),
    readJsonAnswer('/api/e2ee/config')
  ]);
  const config = configAnswer.kind === 'ok' ? configAnswer.body : null;
  const userId = typeof session?.userId === 'string' ? session.userId : null;
  const pins = localStoragePreferencePins();
  const pinnedOptIn = userId !== null && (await pins.optedIn(userId));
  // ADR-024 stage (b): the account floor already makes creation fail closed.
  const switched = userId !== null && isPqSwitchedAccount(userId);
  if (
    import.meta.env.OZ_REQUIRE_E2EE_CONFIG === '1' &&
    !pinnedOptIn &&
    !switched &&
    typeof config?.enabled !== 'boolean'
  ) {
    throw new ApiError(
      409,
      'Can’t reach the encryption service. Nothing was sent. Try again.',
      E2EE_CONFIG_UNAVAILABLE_CODE
    );
  }
  return { configAnswer, config, userId, pins, pinnedOptIn, switched };
}

/** Creation paths that already know their storage format still bootstrap. */
async function requireOfficialCreationConfig(): Promise<void> {
  const revision = getKeySessionRevision();
  await readCreationConfig();
  if (!isCurrentKeySession(revision))
    throw new DOMException('The account session ended.', 'AbortError');
}

/**
 * Whether new projects of this account are created encrypted (decision
 * D2). A plaintext create or adoption sends the whole document, and the
 * Worker's later refusal cannot take that back, so the answer fails closed
 * against the service that stores the opt-in:
 * - a page holding the account key trusts only the record whose MAC and
 *   sequence pin verify, and refuses to answer when it does not;
 * - an opt-in this device verified earlier holds even when the account
 *   omits it, reports encrypted projects closed or cannot be reached;
 * - otherwise the account's unverified copy can only turn encryption on,
 *   and a copy that cannot be read while encrypted projects are open
 *   refuses rather than reading as no.
 * Throws `E2EE_PREFERENCE_UNVERIFIED` when it cannot verify the preference.
 * Official builds require a boolean `enabled` in the config before an
 * unpinned device can follow the account's copy. Self-hosted builds can
 * still use a host without the route.
 */
export async function encryptsNewProjects(): Promise<boolean> {
  return (await newProjectsAnswer()).encrypt;
}

/**
 * `encryptsNewProjects`, with what a plaintext answer decided of the
 * account's floor, for the send gate to check again (`NewPlaintextProject`).
 */
async function newProjectsAnswer(): Promise<{
  readonly encrypt: boolean;
  readonly decided: NewPlaintextProject;
  readonly unverifiedOff: boolean;
}> {
  const decision = await newProjectsDecision();
  const decided = {
    userId: decision.userId,
    afterFloor: decision.switched && decision.verifiedOff
  };
  const unverifiedOff = decision.unverifiedOff;
  // ADR-024 stage (b): once this browser knows the account's post-quantum
  // floor, nothing short of a record verified under a post-floor key
  // saying "off" yields plaintext. Unset, unverified or anything else
  // encrypts (or refuses, above). The floor is read again after the last
  // await: another tab may have recorded it while the preference was read,
  // and an "off" then counts only when the floor was known before the read
  // (so the current key verified it). The send gate asks once more
  // immediately before a plaintext create leaves, and the Worker refuses
  // one for a switched account whatever this browser decided (#2618).
  // Without the session nothing names the account whose floor to ask: a
  // plaintext answer stays an answer for what is not a new project (a
  // settings save), and the send gate refuses a plaintext create, adoption
  // or copy that names no account (#2618).
  if (decision.userId === null) {
    return { encrypt: decision.encrypt, decided, unverifiedOff };
  }
  const switchedNow = decision.switched || isPqSwitchedAccount(decision.userId);
  if (switchedNow && !decided.afterFloor) {
    return { encrypt: true, decided, unverifiedOff: false };
  }
  return { encrypt: decision.encrypt, decided, unverifiedOff };
}

/**
 * A plaintext answer for a new project (create, adoption or copy) must name
 * the account it was decided for: without the session nothing says whether
 * that account switched, so nothing is sent (#2618). The send gate refuses
 * the same; `encryptsNewProjects` alone does not, so a settings save still
 * goes out without the session (#2622).
 *
 * Nor does an "off" this device could not verify send a new project's
 * content (audit csf_015639e7): the account's stored record is MAC'd under
 * the account key, which the Worker cannot check, so any session can store
 * an "off" there. A device that holds no account key and pinned no opt-in
 * cannot tell a forged "off" from the account's own; it refuses until
 * encryption is unlocked here (which verifies the record) rather than
 * upload the document readable. An account that never stored a record
 * still creates plaintext projects: no session can withdraw a record.
 */
function plaintextNamesAccount<
  T extends {
    readonly encrypt: boolean;
    readonly decided: NewPlaintextProject;
    readonly unverifiedOff: boolean;
  }
>(answer: T): T {
  if (!answer.encrypt && !answer.decided.userId) throw preferenceUnverified();
  if (!answer.encrypt && answer.unverifiedOff) throw preferenceUnverified();
  return answer;
}

/**
 * The decision of `encryptsNewProjects` before its post-floor rule:
 * `verifiedOff` is set only for a record the current account key (or a
 * post-floor key through the history) verified as "off".
 */
async function newProjectsDecision(): Promise<{
  readonly encrypt: boolean;
  readonly verifiedOff: boolean;
  /**
   * Plaintext that nothing here verified: "off" read from the account's
   * copy without its MAC, or an encryption config that could not be read.
   */
  readonly unverifiedOff: boolean;
  readonly switched: boolean;
  readonly userId: string | null;
}> {
  const { configAnswer, config, userId, pins, pinnedOptIn, switched } =
    await readCreationConfig();
  // A deployment-wide requirement overrides the beta opt-in. Choose the
  // encrypted path before any plaintext request; locked keys or inconsistent
  // availability must fail there instead of sending a document first.
  const answer = (
    encrypt: boolean,
    verifiedOff = false,
    unverifiedOff = false
  ) => ({
    encrypt,
    verifiedOff,
    unverifiedOff,
    switched,
    userId
  });
  if (config?.defaultOn === true) return answer(true);
  if (config?.enabled !== true || config.projectsEnabled !== true) {
    // Unreadable or unavailable is not an answer for a switched account:
    // refuse to create rather than create it in plaintext. Without the
    // session the send gate refuses a plaintext new project (#2618).
    if (pinnedOptIn || switched) throw preferenceUnverified();
    // A config that failed (unreachable, a 5xx, a body that is not an
    // object) may be hiding a deployment that requires encryption, or an
    // account whose "on" this device would have unlocked to read: a
    // settings save goes on in plaintext as before, but no new project's
    // content leaves (`plaintextNamesAccount`). So does an object without
    // the field every Worker sends (`enabled`), which is not an answer.
    // Only a Worker without the route (`absent`) or one answering "closed"
    // decides plaintext.
    if (
      configAnswer.kind === 'unavailable' ||
      (config !== null && typeof config.enabled !== 'boolean')
    ) {
      return answer(false, false, true);
    }
    return answer(false);
  }
  if (switched && userId !== null) {
    // This tab may still cache K₁ from before another tab's switch, under
    // which a K₁ "off" would verify as current. Reload first: the verified
    // list names the current key, and a K₁ it no longer names is dropped.
    try {
      const preferences = await import('./e2ee/projectPreferences');
      await preferences.refreshAccountAfterFloor(userId);
    } catch {
      throw preferenceUnverified();
    }
  }
  const account = userId === null ? undefined : unlockedAccount(userId);
  if (userId !== null && account) {
    let verified: boolean | null = null;
    let verifiedOff = false;
    try {
      const preferences = await import('./e2ee/projectPreferences');
      const currentAccount = unlockedAccount(userId);
      if (!currentAccount) throw preferenceUnverified();
      const state = await preferences.loadProjectPreference({
        userId,
        accountKey: currentAccount.accountKey,
        api: preferences.createProjectPreferenceApi(),
        pins,
        olderAccountKeys: () => preferences.olderAccountKeys(userId)
      });
      if (state.kind === 'verified') {
        verified = state.encryptNewProjects;
        verifiedOff = !state.encryptNewProjects;
        // After the floor an "off" counts only when it names its key and
        // verified under the current one (#2618): the Worker stores a
        // plaintext project only for that one, and nothing is sent for it
        // to refuse. Any other encrypts until it is MAC'd again.
        if (
          switched &&
          verifiedOff &&
          (state.accountKey === undefined || state.olderKey === true)
        ) {
          verified = true;
          verifiedOff = false;
        }
      }
      // No record anywhere, and none pinned (that would be a rollback).
      else if (state.kind === 'unset') verified = false;
      // An "off" only a pre-floor key vouches for fails safe (ADR-024
      // stage (b)): encrypted until the user chooses again.
      else if (state.encryptByDefault) verified = true;
    } catch {
      // Unreachable or unreadable: not an answer.
    }
    if (verified === null) throw preferenceUnverified();
    return answer(verified, verifiedOff);
  }
  if (pinnedOptIn) return answer(true);
  // After the floor an unverified copy is never an answer (the rule in
  // `encryptsNewProjects`): a browser without a current account key (one
  // unlocked only historically, say) cannot tell a K₂ "off" from a
  // forgeable K₁ one.
  if (switched) return answer(true);
  const stored = await readOptionalJson('/api/e2ee/project-preferences');
  if (!stored) throw preferenceUnverified();
  const preference = stored.preference as
    { encryptNewProjects?: unknown } | null | undefined;
  const encrypt = preference?.encryptNewProjects === true;
  // Encrypted projects are open, but the session could not be read (a
  // 503, a dropped request) while its cookie may still work: without the
  // account there is no pinned opt-in, floor or key to consult, so only
  // an answer that encrypts stands. Refuse rather than send plaintext.
  if (!encrypt && userId === null) throw preferenceUnverified();
  // A stored "off" nothing here verified: an answer for what is not a new
  // project (a settings save), never for sending one (`plaintextNamesAccount`).
  return answer(encrypt, false, !encrypt && preference != null);
}

/**
 * Whether this account's library is encrypted: everything it stores beside
 * its projects (folder records) and every device project it saves to the
 * account. True when it encrypts new projects (decision D2), and also when
 * it owns or is a member of an encrypted project: encrypting existing
 * projects and accepting an encrypted invitation need no opt-in, yet the
 * library then names those projects, and a device project saved to the
 * account can be a "Keep both" or recovery copy of one.
 *
 * The opt-in keeps every guarantee of `encryptsNewProjects`; the
 * project-holding half is the Worker's answer, which can only add
 * encryption. An account whose answer cannot be read while encrypted
 * projects are open refuses (`E2EE_PREFERENCE_UNVERIFIED`) rather than
 * reading as no.
 */
export async function encryptsAccountLibrary(): Promise<boolean> {
  return (await accountLibraryAnswer()).encrypt;
}

/** `encryptsAccountLibrary`, with its `newProjectsAnswer` decision. */
async function accountLibraryAnswer(): Promise<{
  readonly encrypt: boolean;
  readonly decided: NewPlaintextProject;
  readonly unverifiedOff: boolean;
}> {
  const answer = await newProjectsAnswer();
  if (answer.encrypt) return answer;
  const library = (encrypt: boolean) => ({
    encrypt,
    decided: answer.decided,
    unverifiedOff: answer.unverifiedOff
  });
  // The preferences route answers first, and a yes from it always stands:
  // the general config can only decide when that route gives no answer. The
  // Worker answers it (with the library rule) even while encrypted projects
  // are closed to the account, so asking logs no failed request.
  const stored = await readJsonAnswer('/api/e2ee/project-preferences');
  if (stored.kind === 'ok') {
    return library(stored.body.libraryEncrypted === true);
  }
  const config =
    import.meta.env.OZ_REQUIRE_E2EE_CONFIG === '1'
      ? (await readCreationConfig()).configAnswer
      : await readJsonAnswer('/api/e2ee/config');
  if (config.kind === 'ok') {
    if (config.body.enabled === true && config.body.projectsEnabled === true) {
      throw preferenceUnverified();
    }
    return library(false);
  }
  // Only a Worker that has no encryption routes at all reads as no. One that
  // cannot be reached, errors or answers something else could be hiding an
  // encrypted library, and `encryptsNewProjects` reads it as no too.
  if (config.kind === 'absent') return library(false);
  throw preferenceUnverified();
}

/**
 * A route's JSON body; `absent` when nothing there serves the route (404,
 * or a static host's HTML page in its place); `unavailable` when it cannot
 * be reached, fails, or answers JSON that is not an object.
 */
async function readJsonAnswer(
  path: string
): Promise<
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'absent' }
  | { kind: 'unavailable' }
> {
  try {
    const response = await desktopFetch(path, { credentials: 'same-origin' });
    if (response.status === 404) return { kind: 'absent' };
    if (!response.ok) return { kind: 'unavailable' };
    if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) {
      return { kind: 'absent' };
    }
    const body: unknown = await response.json();
    return body !== null && typeof body === 'object' && !Array.isArray(body)
      ? { kind: 'ok', body: body as Record<string, unknown> }
      : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}

// --- Account settings (ADR-024 amendment 2026-11-14) ------------------------

async function sessionUserId(): Promise<string | null> {
  const session = await readOptionalJson('/api/session');
  return typeof session?.userId === 'string' ? session.userId : null;
}

/**
 * This operation's keys for the account's sealed settings, or null while
 * they are locked. The account key is a copy the operation owns (`wipe`
 * zeroes it): the cached buffer is zeroed in place by a lock or a key
 * rotation, and a seal that read it after an await was sealed under zeros
 * (#2618). `current` says whether the page still holds that same key in
 * the same session, checked again right before a sealed record is sent.
 */
async function sealedSettingsKeys(
  userId: string | null,
  options: { previousKey?: Uint8Array | null } = {}
) {
  const account = userId === null ? undefined : unlockedAccount(userId);
  if (!userId || !account) return null;
  const revision = getKeySessionRevision();
  const accountKey = account.accountKey.slice();
  let sealing: typeof SealedSettings;
  let accepted: ReturnType<typeof acceptedRecords>;
  try {
    sealing = await import('./e2ee/sealedSettings');
    accepted = await acceptedSettingsRecord(userId);
  } catch (error) {
    accountKey.fill(0);
    throw error;
  }
  return {
    sealing,
    keys: {
      accountKey,
      userId,
      pins: sealing.localStorageSettingsSequencePins(userId),
      // Every identity generation: a recovery-key replacement keeps the
      // old account key only in the history.
      olderKey: (commitment: Uint8Array) =>
        sealing.accountKeyByCommitment(userId, commitment),
      // Only the record this device opened (or wrote) may be opened under
      // a replaced key, and only to be resealed under the current one.
      accepted,
      ...(options.previousKey ? { previousKey: options.previousKey } : {})
    },
    current: () =>
      isCurrentKeySession(revision) &&
      unlockedAccount(userId)?.commitment === account.commitment &&
      unlockedAccount(userId)?.generation === account.generation,
    wipe: () => accountKey.fill(0)
  };
}

/**
 * The sealed-settings record this device last opened or wrote
 * (`acceptedRecords.ts`). A merge state kept before the digest was kept
 * names it as the record it opened (`theirs`), and seeds it once. Never
 * cleared by a read that cannot open the record (keys locked): that read
 * proves nothing about it.
 */
async function acceptedSettingsRecord(userId: string) {
  const accepted = acceptedRecords('settings', userId);
  const state = loadMergeState(userId);
  if (!accepted.read() && state?.theirs && state.record)
    accepted.write(await recordDigest(state.record));
  return accepted;
}

/** A save not merged onto what the account holds: read it and try again. */
function settingsRefreshRequired(): ApiError {
  return new ApiError(
    409,
    'Settings changed elsewhere. Reload and try again.',
    'SETTINGS_REFRESH_REQUIRED'
  );
}

/** A sealed save whose key was replaced or locked while it was sealed. */
function settingsKeyChanged(): ApiError {
  return new ApiError(
    409,
    'Your encryption keys changed while settings were saving. Reload and try again.',
    'SETTINGS_REFRESH_REQUIRED'
  );
}

/**
 * What this device knows of the account's sealed settings, kept per account
 * in device storage with the settings it qualifies.
 *
 * - `record`: the sealed record the account held when this device last read
 *   or wrote it (null: none). A sealed save replaces it only once this
 *   device has opened it, and the Worker's revision check makes sure it is
 *   still the one being replaced.
 * - `theirs`: that record's settings, or null while this device cannot open
 *   it (keys locked; sealed under a key it cannot reach; behind its pin;
 *   altered).
 * - `base`: what this device showed instead, or last sent, while its
 *   settings and the account's may differ. Every sealed save merges onto
 *   `theirs`: fields changed since `base` keep the device's value, every
 *   other field takes the account's. It clears once a save sends exactly
 *   what the merge gives.
 */
interface SettingsMergeState {
  base: AppSettings | null;
  theirs: AppSettings | null;
  record: string | null;
  /**
   * The settings revision `record` was seen at. A save is checked against
   * the revision the page sends, so it may replace `record` only when the
   * two agree; otherwise it reads the account again first.
   */
  revision: number | null;
  /**
   * The readable part (`accountServerSettings`) the Worker held at
   * `revision`. It is the account's value for those fields, over whatever
   * `theirs` sealed: a device with locked keys saves the sharing switch and
   * the assistant's route readable and leaves the record as it was. Absent
   * from states stored before it was kept.
   */
  readable?: AppSettings | null;
}

/** This visit's copy, for a browser that refuses device storage. */
const mergeStates = new Map<string, SettingsMergeState | null>();

function loadMergeState(userId: string): SettingsMergeState | null {
  if (mergeStates.has(userId)) return mergeStates.get(userId) ?? null;
  try {
    const raw = globalThis.localStorage?.getItem(
      `${SETTINGS_MERGE_STATE_PREFIX}:${userId}`
    );
    const parsed = raw ? (JSON.parse(raw) as SettingsMergeState) : null;
    const state =
      parsed && typeof parsed === 'object'
        ? {
            base: parsed.base ? normalizeAppSettings(parsed.base) : null,
            theirs: parsed.theirs ? normalizeAppSettings(parsed.theirs) : null,
            record: typeof parsed.record === 'string' ? parsed.record : null,
            revision:
              typeof parsed.revision === 'number' ? parsed.revision : null,
            readable: parsed.readable
              ? normalizeAppSettings(parsed.readable)
              : null
          }
        : null;
    mergeStates.set(userId, state);
    return state;
  } catch {
    return null;
  }
}

function saveMergeState(userId: string, state: SettingsMergeState | null) {
  const kept =
    state &&
    (state.base || state.theirs || state.record || state.revision !== null)
      ? state
      : null;
  mergeStates.set(userId, kept);
  try {
    const key = `${SETTINGS_MERGE_STATE_PREFIX}:${userId}`;
    if (kept) globalThis.localStorage?.setItem(key, JSON.stringify(kept));
    else globalThis.localStorage?.removeItem(key);
  } catch {
    // The visit's copy still protects this page.
  }
}

/**
 * The device keeps one copy of the settings, whichever account last used
 * it. Once another account reads or saves them here, an earlier account's
 * state describes a copy that is gone, and merging against it would carry
 * that other account's settings into it: drop every state but `userId`'s.
 */
function dropOtherMergeStates(userId: string): void {
  for (const other of [...mergeStates.keys()])
    if (other !== userId) mergeStates.delete(other);
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const prefix = `${SETTINGS_MERGE_STATE_PREFIX}:`;
    const stale: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(prefix) && key !== `${prefix}${userId}`)
        stale.push(key);
    }
    for (const key of stale) storage.removeItem(key);
  } catch {
    // Unreadable storage holds no state to carry over either.
  }
}

/** The highest sealed-settings sequence this page has seen the account hold. */
const accountRecordSequences = new Map<string, number>();

function noteAccountRecord(
  userId: string,
  sequence: number | null | undefined
): void {
  if (typeof sequence !== 'number') return;
  accountRecordSequences.set(
    userId,
    Math.max(accountRecordSequences.get(userId) ?? 0, sequence)
  );
}

/**
 * The page adopted the account's settings (`account`) in place of its own:
 * what it shows is now an account copy, so a merge base kept from showing
 * its own values ends. When the copy was one this device could not open,
 * the base stays for the sealed rest, but the readable part the page now
 * shows is the account's: without it, a route another device changed while
 * this one was locked looked unchanged, and the next save put the old one
 * back.
 */
export function accountSettingsAdopted(
  userId: string,
  account: Pick<AppSettingsResponse, 'revision'> &
    Partial<Pick<AppSettingsResponse, 'settings'>>
): void {
  const state = loadMergeState(userId);
  if (!state?.base || state.revision !== account.revision) return;
  if (state.theirs) {
    saveMergeState(userId, { ...state, base: null });
  } else if (account.settings) {
    saveMergeState(userId, {
      ...state,
      base: withAccountServerSettings(state.base, account.settings)
    });
  }
}

/**
 * The page now shows `shown`, the settings a merging save sealed, and its
 * next save carries what it shows: a merge base kept from what it sent
 * ends, so an edit back to a value it sent is not read as no edit.
 */
function mergedSettingsShown(userId: string, shown: AppSettings): void {
  const state = loadMergeState(userId);
  if (!state?.base || !state.theirs || !sameSettings(state.theirs, shown))
    return;
  saveMergeState(userId, { ...state, base: null });
}

export const SETTINGS_SEAL_DEFERRED_CODE = 'SETTINGS_SEAL_DEFERRED';

/**
 * A save that stored the readable part only: the rest stays on this device
 * until it can open the account's sealed record. Reported as a failure so
 * the page keeps the edit pending and says it is not in the account yet.
 */
export class SettingsSealDeferredError extends ApiError {
  constructor(
    message: string,
    /** The revision the readable part saved at; null when nothing did. */
    readonly savedRevision: number | null
  ) {
    super(423, message, SETTINGS_SEAL_DEFERRED_CODE);
  }
}

function sealDeferred(
  reason: 'locked' | 'unopened' | 'unsigned',
  savedRevision: number | null
): SettingsSealDeferredError {
  return new SettingsSealDeferredError(
    reason === 'locked'
      ? 'Saved on this device · unlock encryption to save your private settings to your account.'
      : reason === 'unsigned'
        ? 'Saved on this device · only a device in your device list can save your private settings to your account.'
        : 'Saved on this device · your account’s encrypted settings could not be opened here, so your private settings stay on this device.',
    savedRevision
  );
}

/**
 * A certified device's signature over a sealed settings write (#2667
 * question 4), or null when this device cannot sign for the account (not
 * in its device list, or no post-quantum keys after the switch): the
 * Worker refuses a sealed record without one.
 */
async function signSettingsWrite(
  userId: string,
  record: string,
  expectedRevision: number
): Promise<E2eeSignedStatementRecord | null> {
  const signing = await import('./e2ee/accountRecordSigning');
  return signing.signSealedSettingsWrite(userId, record, expectedRevision);
}

/** The account's settings as one read found them. */
export interface AccountSettingsRead extends AppSettingsResponse {
  /**
   * What the account holds, without this device's own values, or null while
   * this device cannot open the sealed part. Absent when `settings` is
   * already that.
   */
  held?: AppSettings | null;
  /** Whose settings these are, when the session could be read. */
  userId?: string;
}

/**
 * The account's settings. Where the library is encrypted the Worker holds
 * only what it acts on readable (`accountServerSettings`) and the rest in a
 * record sealed under the account key: this device opens it, records what
 * it saw, and keeps its own values for those fields while it cannot open
 * it. Readable settings left from before the account encrypted are sealed
 * on the first read that can. A read writes to the account
 * only a record it sealed (`sealedOnly`): on a device that cannot, the
 * account and its revision stay as they were read.
 */
async function readAccountSettings(
  options: {
    previousKey?: Uint8Array | null;
    /**
     * The carry-over after a rotation (`carryOverAccountSettings`): throw
     * when the keys are locked or a record under a replaced key could not
     * be resealed, so it is tried again.
     */
    strict?: boolean;
  } = {}
): Promise<AccountSettingsRead> {
  const answer = await requestJson<AppSettingsResponse>('/api/settings');
  const userId = await sessionUserId();
  const response: AccountSettingsRead = userId ? { ...answer, userId } : answer;
  if (userId) dropOtherMergeStates(userId);
  if (response.sealedSettings) {
    // The readable part is the account's even when the session read failed:
    // with this device's own, a later save turned sharing back on.
    if (!userId)
      return {
        ...response,
        settings: withAccountServerSettings(
          loadLocalAppSettings(),
          response.settings
        ),
        held: null
      };
    const local = loadLocalAppSettingsFor(userId);
    // Before this read records anything over the merge state.
    await acceptedSettingsRecord(userId);
    const sealed = await sealedSettingsKeys(userId, options);
    if (!sealed && options.strict)
      throw new Error('Unlock encryption to carry your settings over.');
    let record: SealedSettings.SettingsRecordOutcome | null;
    try {
      const { sealedSettingsSequence } =
        sealed?.sealing ?? (await import('./e2ee/sealedSettings'));
      noteAccountRecord(
        userId,
        sealedSettingsSequence(response.sealedSettings)
      );
      record = sealed
        ? await sealed.sealing.openSettingsRecord(
            sealed.keys,
            response.sealedSettings
          )
        : null;
    } finally {
      sealed?.wipe();
    }
    const opened = record?.kind === 'opened' ? record.settings : null;
    const earlier = loadMergeState(userId);
    // Whatever this device shows in place of a record it cannot open is its
    // own, and stays the merge base until the page adopts an account copy it
    // opened (`accountSettingsAdopted`) or a save catches up.
    // A locked read still shows the readable part (the sharing switch and
    // the assistant's route) as the Worker holds it, so that is the base
    // for it, not the device's own copy: with the device's, choosing the
    // assistant's Built-in source over the account's personal token
    // matched the device default, read as no change, and the merge put the
    // personal token back.
    const base = opened
      ? (earlier?.base ?? null)
      : (earlier?.base ?? withAccountServerSettings(local, response.settings));
    saveMergeState(userId, {
      base,
      theirs: opened,
      record: response.sealedSettings,
      revision: response.revision,
      readable: response.settings
    });
    const shown: AccountSettingsRead = {
      ...response,
      held: opened && withAccountServerSettings(opened, response.settings),
      settings: withAccountServerSettings(
        opened
          ? base
            ? mergeSettingsOntoAccount(base, local, opened)
            : opened
          : local,
        response.settings
      )
    };
    if (record?.kind !== 'opened' || !record.underOlderKey) return shown;
    // Opened under a replaced account key, being exactly the record this
    // device accepted before the rotation: reseal it under the current key
    // now, so no device needs the older key for it again (#2618). A failed
    // write keeps what was read, and the next read (or carry-over) tries
    // again.
    try {
      const resealed = await writeAccountSettings(
        { settings: shown.settings, expectedRevision: response.revision },
        true,
        { sealedOnly: true }
      );
      return { ...resealed, held: resealed.settings, userId };
    } catch (error) {
      if (options.strict) throw error;
      return shown;
    }
  }
  if (!userId) return response;
  const earlier = loadMergeState(userId);
  saveMergeState(userId, {
    base: earlier?.base ?? null,
    theirs: null,
    record: null,
    revision: response.revision,
    readable: response.settings
  });
  if (!response.synced || response.revision === 0) return response;
  const readable = !holdsOnlyAccountServerSettings(response.settings);
  // Asked on every read: this tab or another may have turned encryption on
  // or off since the last one.
  if (!(await encryptsAccountLibrary().catch(() => false))) return response;
  if (!readable) {
    // Encrypted, but no sealed record yet (only a device with locked keys
    // has written): the rest is this device's own.
    return {
      ...response,
      settings: withAccountServerSettings(
        loadLocalAppSettingsFor(userId),
        response.settings
      ),
      held: null
    };
  }
  if (!(await sealedSettingsKeys(userId))) return response;
  try {
    const sealed = await writeAccountSettings(
      { settings: response.settings, expectedRevision: response.revision },
      true,
      { sealedOnly: true }
    );
    return { ...sealed, held: sealed.settings, userId };
  } catch {
    return response;
  }
}

/**
 * Carries the account's settings over to the current account key after a
 * rotation (`accountRecordRotation.ts`): the record this device accepted,
 * still under the replaced key, is opened (under `previousKey`, the key the
 * page held until it saw the rotation, or through the history) and sealed
 * again under the current one. A record under the current key, or one this
 * device does not vouch for, is left as it is. Throws when it should be
 * tried again. The caller owns `previousKey`.
 */
export async function carryOverAccountSettings(
  userId: string,
  previousKey?: Uint8Array | null
): Promise<void> {
  // The settings routes are the signed-in account's: never another's.
  if ((await sessionUserId()) !== userId)
    throw new Error('Another account is signed in.');
  await readAccountSettings({ previousKey, strict: true });
}

/** A settings save as the page asks for it; `base` never leaves the device. */
export interface AccountSettingsSave extends UpdateAppSettingsRequest {
  /**
   * What the account held at `expectedRevision` as far as this device could
   * open it, where it held a sealed record. A sealed save sends the fields
   * that differ from it over the account's record.
   */
  base?: AppSettings;
}

interface AccountSettingsWriteOptions {
  /**
   * Send the sealed record or nothing: for a read's reseal, which changes
   * no setting. Falling back to the readable part would raise the revision
   * past the one the read returns, and every save from it would conflict.
   */
  sealedOnly?: boolean;
}

/**
 * Saves the account's settings. Where its library is encrypted only
 * `accountServerSettings` is sent readable, with the whole settings sealed
 * under the account key at a sequence above every record this page has
 * seen, merged onto the account's record as `SettingsMergeState` says. A
 * device that cannot open the record the account holds (keys locked, or a
 * record it cannot reach) never seals over it: it saves the readable part
 * and reports the rest as kept on this device (SETTINGS_SEAL_DEFERRED). A
 * record the account still holds once its library is no longer encrypted is
 * kept the same way, until a device that opens it moves the settings back
 * to readable storage. An account whose library rule cannot be read refuses
 * (`E2EE_PREFERENCE_UNVERIFIED`) rather than sending everything readable
 * on a guess.
 */
async function writeAccountSettings(
  request: AccountSettingsSave,
  knownLibrary?: boolean,
  options: AccountSettingsWriteOptions = {}
): Promise<AppSettingsResponse> {
  // The Worker reads a sharing switch that is missing as on.
  const enabled = request.settings.collaboration?.enabled === true;
  const payload: AccountSettingsSave = {
    ...request,
    settings: { ...request.settings, collaboration: { enabled } }
  };
  let library = knownLibrary ?? (await encryptsAccountLibrary());
  if (!library && !payload.base) {
    try {
      return await requestJson<AppSettingsResponse>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          settings: payload.settings,
          expectedRevision: payload.expectedRevision
        })
      });
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.code !== SETTINGS_ENCRYPTION_REQUIRED_CODE
      ) {
        throw error;
      }
      // The account started encrypting since it was asked, or holds a
      // sealed record this page has not seen. Ask which: only an encrypted
      // library replaces a record this device never opened.
      library = await encryptsAccountLibrary();
    }
  }
  const userId = await sessionUserId();
  if (userId) dropOtherMergeStates(userId);
  const sealed = await sealedSettingsKeys(userId);
  try {
    return await writeSealedAccountSettings(
      payload,
      userId,
      sealed,
      library,
      options
    );
  } finally {
    sealed?.wipe();
  }
}

async function writeSealedAccountSettings(
  payload: AccountSettingsSave,
  userId: string | null,
  sealed: Awaited<ReturnType<typeof sealedSettingsKeys>>,
  library: boolean,
  options: AccountSettingsWriteOptions
): Promise<AppSettingsResponse> {
  let state = userId ? loadMergeState(userId) : null;
  // A record kept without the Worker's readable copy beside it (a state
  // stored before it was kept) cannot say which route is the account's.
  const unreadable = (current: SettingsMergeState | null) =>
    Boolean(current?.record) && !current?.readable;
  if (
    sealed &&
    userId &&
    (state?.revision !== payload.expectedRevision || unreadable(state))
  ) {
    // The page's revision came from somewhere this device did not open the
    // record (a credential change answers with the settings too): read the
    // account first, so it never replaces a record it has not opened.
    await readAccountSettings();
    state = loadMergeState(userId);
    if (state?.revision !== payload.expectedRevision || unreadable(state)) {
      // Not refreshed to the revision this save names (the account moved
      // on, or the refresh could not tell whose it was): never seal over a
      // record this device has not opened. A conflict reads and retries.
      throw settingsRefreshRequired();
    }
  }
  let theirs: AppSettings | null = null;
  // Under a replaced account key and not a record this device accepted: it
  // vouches for nothing, so this save replaces it with what the device
  // shows rather than waiting on a device that may never come back.
  let superseded = false;
  let supersededSequence = 0;
  if (sealed && state?.record) {
    noteAccountRecord(
      sealed.keys.userId,
      sealed.sealing.sealedSettingsSequence(state.record)
    );
    if (state.theirs) {
      theirs = state.theirs;
    } else {
      const outcome = await sealed.sealing.openSettingsRecord(
        sealed.keys,
        state.record
      );
      if (outcome.kind === 'opened') theirs = outcome.settings;
      if (outcome.kind === 'superseded') {
        superseded = true;
        supersededSequence =
          sealed.sealing.sealedSettingsSequence(state.record) ?? 0;
      }
    }
    // The account's sharing switch and route are the Worker's readable
    // copy, not what the record last sealed: a locked device's save
    // changes the one and keeps the other, and merging onto the sealed
    // value put an outdated route back (the Worker then drops the token
    // saved for the newer one).
    if (theirs && state.readable)
      theirs = withAccountServerSettings(theirs, state.readable);
  }
  // The account holds a record this device has not opened: keep it. A
  // superseded one gives way only while the library is encrypted; after
  // that it may be the only copy of the account's settings, and only a
  // device that opened it replaces it.
  const keepRecord =
    !sealed || (Boolean(state?.record) && !theirs && !(superseded && library));
  const readablePatch = (
    settings: AppSettings,
    sealedSettings?: string,
    recordSignature?: E2eeSignedStatementRecord
  ) =>
    requestJson<AppSettingsResponse>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        settings: accountServerSettings(settings),
        expectedRevision: payload.expectedRevision,
        ...(sealedSettings ? { sealedSettings, recordSignature } : {}),
        // Replaces a record this device never opened: only while the
        // Worker still finds the library encrypted.
        ...(sealedSettings && superseded
          ? { replacesSealedSettings: false }
          : {})
      })
    });
  // Saves the readable part alone and reports the rest kept on this
  // device. Settings still readable from before encryption cannot change
  // until a signing device seals them (`SETTINGS_SEAL_REQUIRED`), so then
  // nothing saved and retrying never will: the edit stays on this device,
  // where sign-out leaves it, as for any other deferred save.
  const keepOnDevice = async (
    reason: 'locked' | 'unopened' | 'unsigned'
  ): Promise<never> => {
    if (options.sealedOnly) throw sealDeferred(reason, null);
    let savedRevision: number | null = null;
    try {
      savedRevision = (await readablePatch(payload.settings)).revision;
    } catch (error) {
      if (!(
        error instanceof ApiError && error.code === SETTINGS_SEAL_REQUIRED_CODE
      )) {
        throw error;
      }
    }
    throw sealDeferred(reason, savedRevision);
  };
  if (keepRecord) {
    return keepOnDevice(sealed ? 'unopened' : 'locked');
  }
  const base = payload.base ?? state?.base;
  const settings =
    theirs && base
      ? mergeSettingsOntoAccount(base, payload.settings, theirs)
      : payload.settings;
  if (!sealed.current()) throw settingsKeyChanged();
  if (!library && state?.record) {
    // Readable saves are not merged after this one, so it must already carry
    // the account's settings: a page that read them locked reads them again.
    if (!sameSettings(settings, normalizeAppSettings(payload.settings)))
      throw settingsRefreshRequired();
    const response = await requestJson<AppSettingsResponse>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        settings,
        expectedRevision: payload.expectedRevision,
        replacesSealedSettings: true
      } satisfies UpdateAppSettingsRequest)
    });
    saveMergeState(sealed.keys.userId, {
      base: null,
      theirs: null,
      record: null,
      revision: response.revision,
      readable: response.settings
    });
    return response;
  }
  // Past every record this page saw the account hold, so the Worker takes
  // it. Replacing a superseded record, only past that one, and only when
  // no device could have counted that high: the Worker starts the sequence
  // again for the first record under a new key, which is how a forged
  // top-of-range record under the old one is left behind.
  // With no record held, the account may have sealed before and gone back to
  // readable settings: other devices pinned sequences this one never saw,
  // and would refuse a lower one as a rollback. Each sealed write moves both
  // by one, so the revision is at or past any an honest device wrote.
  const floor = superseded
    ? supersededSequence <= sealed.sealing.SEALED_SEQUENCE_RESET_CEILING
      ? supersededSequence
      : 0
    : Math.max(
        accountRecordSequences.get(sealed.keys.userId) ?? 0,
        state?.record ? 0 : payload.expectedRevision
      );
  const sealing = await sealed.sealing.sealSettings(
    sealed.keys,
    settings,
    floor
  );
  const recordSignature = await signSettingsWrite(
    sealed.keys.userId,
    sealing.record,
    payload.expectedRevision
  );
  if (!recordSignature) {
    // A device that may not sign for the account (a read-only approved
    // one) keeps the record as it is, as a locked one does.
    return keepOnDevice('unsigned');
  }
  // Sealed under the key this save started with: send it only while the
  // page still holds that key in the same session. A lock or a rotation
  // meanwhile fails the save as a conflict, which reads the account again
  // and seals the pending edit under the key it then holds. The Worker
  // refuses a record not sealed under the current key too.
  if (!sealed.current()) throw settingsKeyChanged();
  let response: AppSettingsResponse;
  try {
    response = await readablePatch(settings, sealing.record, recordSignature);
  } catch (error) {
    // The library may have stopped being encrypted since it was asked, and
    // the record stays then. The readable part tells: at another revision it
    // conflicts too, and the save is tried again as usual.
    if (superseded && error instanceof ApiError && error.status === 409)
      return keepOnDevice('unopened');
    throw error;
  }
  sealing.commit();
  const owner = sealed.keys.userId;
  noteAccountRecord(
    owner,
    sealed.sealing.sealedSettingsSequence(sealing.record)
  );
  const caughtUp = sameSettings(settings, payload.settings);
  saveMergeState(owner, {
    // Caught up: the page sent what the account holds. Otherwise what it
    // sent is the new base, so an edit already queued from it merges too.
    base: caughtUp ? null : payload.settings,
    theirs: settings,
    record: sealing.record,
    revision: response.revision,
    readable: response.settings
  });
  if (!caughtUp)
    accountSettingsMerged(owner, payload.settings, settings, () =>
      mergedSettingsShown(owner, settings)
    );
  return {
    ...response,
    settings: withAccountServerSettings(settings, response.settings)
  };
}

/**
 * Runs `plaintext` unless the project is known to be encrypted; a
 * plaintext route that answers PROJECT_FORMAT_UNSUPPORTED marks it and the
 * call moves to the encrypted store. Writes never fall back: a write sends
 * the document, so it goes to the encrypted store only when the project is
 * already known to be encrypted.
 */
async function byFormat<T>(
  projectId: string,
  plaintext: () => Promise<T>,
  encrypted: (store: EncryptedProjectStore) => Promise<T>,
  options: { fallback: boolean }
): Promise<T> {
  const viaStore = () =>
    viaEncryptedRoute(projectId, async () => {
      requireDurablePin(projectId);
      return encrypted(
        await (await encryptedProjects()).encryptedProjectStore()
      );
    });
  if (isEncryptedProject(projectId)) return viaStore();
  try {
    return await plaintext();
  } catch (error) {
    if (options.fallback && isProjectFormatUnsupportedError(error)) {
      rememberEncryptedProject(projectId);
      return viaStore();
    }
    throw error;
  }
}

/**
 * The request with `field`'s embedded import payloads split out into
 * `storageAssets` (ADR-024 Phase 1): the account stores the payloads under
 * their content-addressed keys and the projection as sent, without splitting
 * the document itself.
 */
async function withSplitStorage<T extends object, K extends keyof T & string>(
  request: T,
  field: K
): Promise<
  Omit<T, K> & Record<K, unknown> & Pick<SaveRevisionRequest, 'storageAssets'>
> {
  const split = await splitProjectStorageUpload(
    request[field] as ProjectDocument
  );
  return {
    ...request,
    [field]: split.document,
    storageAssets: split.storageAssets
  };
}

/** One save state's document from the plaintext route; null once pruned. */
async function loadPlaintextRevision(
  projectId: string,
  revisionId: string
): Promise<ProjectDocument | null> {
  let document: ProjectDocument;
  try {
    document = await requestJson<ProjectDocument>(
      `/api/projects/${encodeURIComponent(projectId)}/revisions/${encodeURIComponent(revisionId)}`,
      undefined,
      { documentDownload: true, expectedMissing: true, projectId }
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw withProjectFormatMessage(error);
  }
  return openableAccountDocument(document, projectId);
}

export const api = {
  health: () => requestJson<HealthResponse>('/api/health'),
  authConfig: () => requestJson<AuthConfigResponse>('/api/auth/config'),
  session: (init?: { signal?: AbortSignal }) =>
    requestJson<AuthSession>('/api/session', init),
  collaborationCapabilities: () =>
    requestJson<ProjectCollaborationCapabilitiesResponse>(
      '/api/collaboration/config'
    ),
  startEmailLogin: (payload: StartEmailLoginRequest) =>
    requestJson<StartEmailLoginResponse>('/api/auth/email/start', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  verifyEmailLogin: (payload: VerifyEmailLoginRequest) =>
    requestJson<AuthSession>('/api/auth/email/verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  approveDesktopLogin: (attemptId: string, userCode: string) =>
    requestJson<{ ok: true }>('/api/auth/desktop/approve', {
      method: 'POST',
      body: JSON.stringify({ attemptId, userCode })
    }),
  /** The iPhone and iPad app's one-tap approval: no code, a callback back. */
  approveAppLogin: (attemptId: string) =>
    requestJson<{ ok: true; callbackUrl?: unknown }>(
      '/api/auth/desktop/approve',
      { method: 'POST', body: JSON.stringify({ attemptId }) }
    ),
  logout: () =>
    requestJson<{ ok: true }>('/api/auth/logout', {
      method: 'POST',
      body: '{}'
    }),
  getSettings: () => readAccountSettings(),
  getLibraryFolders: () =>
    requestJson<LibraryFolderSnapshot>('/api/library-folders'),
  saveLibraryFolders: async (payload: SaveLibraryFolderRequest) => {
    if (import.meta.env.OZ_REQUIRE_E2EE_CONFIG === '1')
      await requireOfficialCreationConfig();
    return requestJson<LibraryFolderSnapshot>('/api/library-folders', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  },
  /** The account's sealed share link names (ADR-024 amendment 2026-11-22). */
  getShareLinkNames: () =>
    requestJson<ShareLinkNamesSnapshot>('/api/share-link-names'),
  saveShareLinkNames: (payload: { expectedRevision: number; record: string }) =>
    requestJson<ShareLinkNamesSnapshot>('/api/share-link-names', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  updateSettings: (payload: AccountSettingsSave) =>
    writeAccountSettings(payload),
  /**
   * The account's answer to the built-in assistant's opt-in: its own
   * record, never part of the settings a save sends.
   */
  /** `accountId` is the account this page shows: another is refused. */
  getAssistantDataConsent: (accountId: string, signal?: AbortSignal) =>
    requestJson<AssistantDataConsentTicketedRecord>(
      `/api/settings/assistant-data-consent?accountId=${encodeURIComponent(accountId)}`,
      { signal }
    ),
  saveAssistantDataConsent: (payload: UpdateAssistantDataConsentRequest) =>
    requestJson<AssistantDataConsentTicketedRecord>(
      '/api/settings/assistant-data-consent',
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  saveAssistantCredential: (payload: SaveAssistantCredentialRequest) =>
    requestJson<AppSettingsResponse>('/api/settings/assistant-credential', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  deleteAssistantCredential: () =>
    requestJson<AppSettingsResponse>('/api/settings/assistant-credential', {
      method: 'DELETE'
    }),
  testAssistantConnection: () =>
    requestJson<{ ok: true; latencyMs: number; requestId: string }>(
      '/api/settings/assistant/test',
      { method: 'POST', body: '{}' }
    ),
  cleanupUnusedEncryptedBlobs: (projectId: string) =>
    requestJson<E2eeBlobCleanupResponse>(
      `/api/e2ee/projects/${encodeURIComponent(projectId)}/blobs`,
      { method: 'DELETE' }
    ),
  storageUsage: () => requestJson<AccountStorageUsage>('/api/account/storage'),
  exportAccountData: () =>
    requestJson<Record<string, unknown>>('/api/account/export'),
  accountDeletionPreview: (scope: AccountDeletionScope) =>
    requestJson<AccountDeletionPreview>(
      `/api/account/deletion-preview?scope=${encodeURIComponent(scope)}`
    ),
  deleteAccountData: (
    scope: AccountDeletionScope,
    confirmation: string,
    acknowledgedEncryptedProjectCount?: number
  ) =>
    requestJson<DeleteAccountDataResponse>('/api/account/delete-data', {
      method: 'POST',
      body: JSON.stringify({
        scope,
        confirmation,
        ...(acknowledgedEncryptedProjectCount === undefined
          ? {}
          : { acknowledgedEncryptedProjectCount })
      } satisfies DeleteAccountDataRequest)
    }),
  /**
   * The shelf. Encrypted projects arrive with a placeholder name and their
   * project-info envelope; their names and thumbnails are decrypted here
   * when this device holds the account's keys, and stay the placeholder
   * otherwise. A thumbnail is named by its blob id, whose reference this
   * page then holds, so the shelf reads it through the decode worker.
   */
  listProjects: async (
    progress?: ProjectListingProgress
  ): Promise<ShelfListingResponse> => {
    const revision = getKeySessionRevision();
    const isCurrent = () =>
      isCurrentKeySession(revision) && (progress?.isCurrent() ?? true);
    const { encryptedProjectInfo, ...listing } = await requestJson<
      ListProjectsResponse & E2eeListProjectsExtension
    >('/api/projects');
    const pending = new Set<string>(
      Array.isArray(listing.projects)
        ? listing.projects
            .filter((project) => project.storageFormat === 2)
            .map((project) => project.projectId)
        : []
    );
    const unverified = (): ShelfListingResponse =>
      pending.size
        ? { ...listing, pendingEncryptedProjectIds: pending }
        : listing;
    if (progress && !isCurrent()) return unverified();
    if (Array.isArray(listing.projects))
      rememberProjectFormats(listing.projects);
    if (!encryptedProjectInfo?.length) return unverified();
    if (progress) {
      const projects = new Map<string, ProjectSummary>(
        listing.projects.map((p) => [p.projectId, p])
      );
      // The HTTP listing is enough to draw cards and establish storage formats.
      // Names and thumbnail references arrive only after the existing verifier.
      void encryptedProjects()
        .then((module) =>
          module.encryptedProjectShelf(
            prioritizeShelfEntries(encryptedProjectInfo, [
              ...(progress.priorityProjectIds?.(listing.projects) ?? []),
              ...[...listing.projects]
                .sort(compareProjectSummaries)
                .map((project) => project.projectId)
            ]),
            {
              isCurrent,
              onEntry(projectId, entry) {
                const project = projects.get(projectId);
                if (!project || !isCurrent()) return;
                // Decrypted details only for a project this device keeps
                // as encrypted, whatever the listing says of its format.
                if (!encryptedProjectPins().pinDurably(projectId)) return;
                progress.onVerified({
                  ...project,
                  name: entry.name,
                  ...(entry.thumbnailBlobId
                    ? {
                        thumbnailArtifactId:
                          entry.thumbnailBlobId as ProjectSummary['thumbnailArtifactId']
                      }
                    : {})
                });
              }
            }
          )
        )
        .catch(() => undefined);
      return unverified();
    }
    try {
      const shelf = await (
        await encryptedProjects()
      ).encryptedProjectShelf(encryptedProjectInfo);
      if (!isCurrent()) return unverified();
      // Decrypted details only for a project this device keeps as
      // encrypted, whatever the listing says of its format.
      for (const id of [...shelf.keys()]) {
        if (!encryptedProjectPins().pinDurably(id)) shelf.delete(id);
      }
      for (const id of shelf.keys()) pending.delete(id);
      return {
        ...unverified(),
        projects: listing.projects.map((project) => {
          const entry = shelf.get(project.projectId);
          return entry === undefined
            ? project
            : {
                ...project,
                name: entry.name,
                ...(entry.thumbnailBlobId
                  ? {
                      thumbnailArtifactId:
                        entry.thumbnailBlobId as ProjectSummary['thumbnailArtifactId']
                    }
                  : {})
              };
        })
      };
    } catch (error) {
      // A rate limit stopped verification part way: say so, so a
      // background refresh keeps the shelf it has and waits.
      const rateLimited = rateLimitOf(error);
      return rateLimited ? { ...unverified(), rateLimited } : unverified();
    }
  },
  getProjectVersion: (projectId: string) =>
    requestJson<{ documentVersion: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/version`,
      undefined,
      { expectedMissing: true }
    ),
  /**
   * A new project. An account that encrypts new projects (decision D2)
   * creates it through the encrypted route, which never sees the document;
   * a plaintext create the Worker refuses for that reason moves there too.
   */
  createProject: async (payload: CreateProjectRequest) => {
    const encrypted = async () => {
      requirePinStorage();
      return pinCreated(
        await (await encryptedProjects()).createEncryptedProject(payload)
      );
    };
    // A device document too: the encrypted store refuses it without sending.
    const answer = plaintextNamesAccount(await newProjectsAnswer());
    if (answer.encrypt) {
      return encrypted();
    }
    // The new project's own document, in plaintext; a create without one
    // has the account build it, and sends no project's content. Either way
    // the account's post-quantum floor is asked again at the send (#2618).
    const created = payload.initialDocument ?? payload.document;
    try {
      const init = newPlaintextProject(answer.decided, {
        method: 'POST',
        body: JSON.stringify(
          payload.initialDocument
            ? await withSplitStorage(payload, 'initialDocument')
            : payload
        )
      });
      return await requestJson<CreateProjectResponse>(
        '/api/projects',
        created ? plaintextOf(created.projectId, init) : contentFreeCreate(init)
      );
    } catch (error) {
      if (
        !payload.document &&
        error instanceof ApiError &&
        (error.code === ENCRYPTED_PROJECTS_REQUIRED_CODE ||
          error.code === E2EE_PQ_ENCRYPTION_REQUIRED_CODE)
      ) {
        return encrypted();
      }
      throw error;
    }
  },
  /**
   * Gives an existing device-local project an account record and its cloud identity.
   * The derived projection is dropped on the way out: it is rebuilt from
   * canonical history on load, and for a dense import it is most of the bytes.
   *
   * The browser re-homes the document itself (ADR-024 Phase 1): a fresh
   * `proj_<uuid>` id, the account as owner and the closing "Saved to account"
   * checkpoint. The device id travels beside it as the account's retry key,
   * with the archived import ids localization removed, so a discarded mesh
   * upload still refuses the adoption.
   *
   * The device copy of a project this device holds as encrypted (an
   * account listing that leaves it out makes it look device only) is only
   * ever adopted encrypted, and not at all while its switch to encryption
   * is unfinished here or another tab reset it. The plaintext adoption
   * declares the device project it comes from, so the gate checks that
   * project again immediately before the document is sent.
   *
   * `forEncryption` supplies the document an encrypted adoption stores, asked
   * for only once the adoption is known to be one: it takes no file embedded
   * in the document, which a plaintext adoption splits out by itself.
   */
  adoptProject: (
    document: ProjectDocument,
    ownerUserId: UserId,
    options: {
      sourceArtifactIds?: readonly string[];
      forEncryption?: () => Promise<ProjectDocument>;
    } = {}
  ) => {
    // Shelf saves read IndexedDB without opening the project. Upgrade that
    // snapshot before the Worker checks its schema, keeping undo/redo endpoints
    // consistent with any migrated nodes. Reloading alone never rewrites it.
    // An unreadable history is dropped by normalization; never re-attach it.
    const upgraded = (snapshot: ProjectDocument) => {
      const normalized = normalizeDocument(snapshot);
      return normalized.editHistory
        ? normalizeDocumentHistory(snapshot, normalized)
        : normalized;
    };
    const prepared = upgraded(document);
    const send = async (
      decided: NewPlaintextProject
    ): Promise<CreateProjectResponse> => {
      const adopted = adoptProjectDocument(
        reidentifyProjectDocument(prepared, toProjectId(createId('proj'))),
        ownerUserId,
        prepared.name
      );
      return requestJson<CreateProjectResponse>(
        '/api/projects',
        plaintextOf(
          prepared.projectId,
          newPlaintextProject(decided, {
            method: 'POST',
            body: JSON.stringify(
              await withSplitStorage(
                {
                  name: prepared.name,
                  adoptionProtocolVersion: 2,
                  localProjectId: prepared.projectId,
                  ...(options.sourceArtifactIds?.length
                    ? { sourceArtifactIds: options.sourceArtifactIds }
                    : {}),
                  document: withoutDerivedProjection(adopted)
                },
                'document'
              )
            )
          })
        )
      );
    };
    // An account that encrypts new projects (decision D2) is never sent
    // the plaintext document: the project is created encrypted (slice 4-8),
    // and its device-only files follow as encrypted blobs once it exists.
    const sendEncrypted = async (): Promise<CreateProjectResponse> => {
      requirePinStorage();
      const source = options.forEncryption
        ? upgraded(await options.forEncryption())
        : prepared;
      const adopted = adoptProjectDocument(
        reidentifyProjectDocument(source, toProjectId(createId('proj'))),
        ownerUserId,
        source.name
      );
      return pinCreated(
        await (
          await encryptedProjects()
        ).createEncryptedProject({
          name: source.name,
          adoptionProtocolVersion: 2,
          localProjectId: prepared.projectId,
          document: withoutDerivedProjection(adopted)
        })
      );
    };
    // A minted id that already names a project is a one-in-2^122 collision:
    // mint another once rather than failing the save.
    const adopt = async (
      decided: NewPlaintextProject | null,
      retried = false
    ): Promise<CreateProjectResponse> => {
      try {
        return decided === null ? await sendEncrypted() : await send(decided);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (
          decided !== null &&
          (error.code === ENCRYPTED_PROJECTS_REQUIRED_CODE ||
            error.code === E2EE_PQ_ENCRYPTION_REQUIRED_CODE)
        ) {
          return adopt(null, retried);
        }
        if (error.code === 'PROJECT_ID_TAKEN' && !retried) {
          return adopt(decided, true);
        }
        throw error;
      }
    };
    // Whether the adoption must be encrypted: the device project's own pin
    // or its carried requirement first (a copy of an encrypted project),
    // then the library rule, not the opt-in alone: a device project can be a
    // copy of an encrypted one ("Keep both", recovery), which must not reach
    // the account as plaintext because the account never opted in. Null
    // encrypts; otherwise the plaintext decision, which the send gate checks
    // against the account's floor again (#2618).
    const decide = async (): Promise<NewPlaintextProject | null> => {
      requireProjectWritable(prepared.projectId);
      if (encryptionRequired(prepared.projectId)) {
        if (import.meta.env.OZ_REQUIRE_E2EE_CONFIG === '1')
          await requireOfficialCreationConfig();
        return null;
      }
      const answer = plaintextNamesAccount(await accountLibraryAnswer());
      return answer.encrypt ? null : answer.decided;
    };
    return decide().then((decided) => adopt(decided));
  },
  loadProject: (projectId: string) =>
    byFormat(
      projectId,
      async () =>
        openableAccountDocument(
          await requestJson<ProjectDocument>(
            `/api/projects/${encodeURIComponent(projectId)}`,
            undefined,
            { documentDownload: true, projectId }
          ),
          projectId
        ),
      (store) => store.loadProject(projectId),
      { fallback: true }
    ).catch((error: unknown) => {
      throw withProjectFormatMessage(error);
    }),
  /**
   * Stores a copy of a project. With `revisionId`, the copy starts from that
   * stored save state and records where it came from; the source project is
   * untouched either way. With `document`, the browser built the copy (ADR-024
   * Phase 1) and lists the archived imports the account copies for it;
   * without, the account builds it (the pre-Phase 1 contract).
   */
  duplicateProject: async (
    projectId: string,
    options: Omit<DuplicateProjectRequest, 'projectId'> = {}
  ) => {
    // An encrypted copy names its source only inside its frame.
    requireProjectWritable(projectId);
    if (isEncryptedProject(projectId)) {
      // The page decrypted the source and built the copy; the account
      // copies its files byte for byte (slice 4-8). It cannot build one.
      if (!options.document) {
        throw new ApiError(
          400,
          'An end-to-end encrypted project is copied in the browser.'
        );
      }
      if (import.meta.env.OZ_REQUIRE_E2EE_CONFIG === '1')
        await requireOfficialCreationConfig();
      requirePinStorage();
      return pinCreated(
        await (
          await encryptedProjects()
        ).copyEncryptedProject({
          sourceProjectId: projectId,
          document: withoutDerivedProjection(options.document),
          ...(options.revisionId === undefined
            ? {}
            : { revisionId: options.revisionId })
        })
      );
    }
    const answer = plaintextNamesAccount(await newProjectsAnswer());
    if (answer.encrypt) {
      throw new ApiError(
        409,
        'This account requires encrypted copies. Encrypt the source project first, or save a device copy to your account.',
        ENCRYPTED_PROJECTS_REQUIRED_CODE
      );
    }
    const request = {
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.revisionId === undefined
        ? {}
        : { revisionId: options.revisionId }),
      ...(options.document === undefined
        ? {}
        : {
            document: withoutDerivedProjection(options.document),
            documentDigest: options.documentDigest,
            importSources: options.importSources ?? []
          })
    };
    // The account's post-quantum floor is asked again at the send (#2618).
    return requestJson<DuplicateProjectResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/duplicate`,
      plaintextOf(
        projectId,
        newPlaintextProject(answer.decided, {
          method: 'POST',
          body: JSON.stringify(
            request.document
              ? await withSplitStorage(request, 'document')
              : request
          )
        })
      )
    ).catch((error: unknown) => {
      if (
        error instanceof ApiError &&
        error.code === E2EE_PQ_ENCRYPTION_REQUIRED_CODE
      ) {
        throw new ApiError(
          409,
          'This account now uses post-quantum end-to-end encryption, so copies are encrypted. Nothing was sent without encryption. Encrypt the source project first, or save a device copy to your account.',
          E2EE_PQ_ENCRYPTION_REQUIRED_CODE
        );
      }
      throw error;
    });
  },
  /** The project's retained save states, newest first, without documents. */
  listRevisions: (projectId: string) =>
    byFormat(
      projectId,
      () =>
        requestJson<ListRevisionsResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/revisions`
        ),
      (store) => store.listRevisions(projectId),
      { fallback: true }
    ),
  /**
   * One save state's document. Resolves to null when the account no longer
   * stores it, which retention makes an ordinary outcome rather than a fault.
   */
  loadRevision: (projectId: string, revisionId: string) =>
    byFormat(
      projectId,
      () => loadPlaintextRevision(projectId, revisionId),
      (store) => store.loadRevision(projectId, revisionId),
      { fallback: true }
    ),
  /**
   * An encrypted project's save state that its trusted head's signed map
   * no longer names, proven instead by the signed history joining it to
   * that head (ADR-024 historical read). Read only: the project, its head
   * and this browser's pin are unchanged whatever the outcome; a refusal
   * names its reason (`details.e2eeRecovery`). Plaintext projects have no
   * such map, so there is nothing to recover.
   */
  recoverRevision: (projectId: string, revisionId: string) =>
    byFormat(
      projectId,
      () =>
        Promise.reject(
          new ApiError(
            400,
            'Only end-to-end encrypted save states are recovered from their signed history.'
          )
        ),
      async (store) => {
        if (!store.recoverRevision) {
          throw new ApiError(
            400,
            'This page cannot recover encrypted save states.'
          );
        }
        return store.recoverRevision(projectId, revisionId);
      },
      { fallback: false }
    ),
  updateProject: (payload: UpdateProjectRequest, signal?: AbortSignal) =>
    requestJson<UpdateProjectResponse>(
      `/api/projects/${encodeURIComponent(payload.projectId)}`,
      {
        method: 'PATCH',
        ...(signal ? { signal } : {}),
        body: JSON.stringify(payload)
      }
    ),
  /**
   * Clears a project's readable pin, order and archive once the account's
   * sealed library record holds them (ADR-024 amendment 2026-11-14). The
   * Worker clears the archive only while the row is still archived and
   * never changes the trash.
   */
  resetProjectShelf: (projectId: string, signal?: AbortSignal) =>
    requestJson<UpdateProjectResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/shelf/reset`,
      { method: 'POST', ...(signal ? { signal } : {}) }
    ),
  reorderProjects: (payload: ReorderProjectsRequest, signal?: AbortSignal) =>
    requestJson<ReorderProjectsResponse>('/api/projects/reorder', {
      method: 'POST',
      ...(signal ? { signal } : {}),
      body: JSON.stringify(payload)
    }),
  /** Irreversible. Use `updateProject` with status 'deleted' for the bin. */
  deleteProject: async (projectId: string) => {
    const response = await desktopFetch(
      `/api/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'DELETE',
        credentials: 'same-origin'
      }
    );
    if (!response.ok) {
      throw new ApiError(
        response.status,
        (await response.text()) || `Delete failed (${response.status}).`
      );
    }
  },
  purgeExpiredProjects: () =>
    requestJson<PurgeProjectsResponse>('/api/projects/purge', {
      method: 'POST',
      body: '{}'
    }),
  /**
   * A named save. The browser appends the save point — revision, checkpoint,
   * ids and times — and the account checks and stores the document as sent
   * (ADR-024 Phase 1). The reason is trimmed first because the server compares
   * the minted records with the trimmed reason it receives.
   */
  saveRevision: async (payload: SaveRevisionRequest) => {
    // Before anything is sealed or recorded, not only before it is sent.
    requireProjectWritable(payload.projectId);
    if (isEncryptedProject(payload.projectId)) {
      return viaEncryptedRoute(payload.projectId, async () =>
        (
          await (await encryptedProjects()).encryptedProjectStore()
        ).saveRevision(payload)
      );
    }
    const reason = payload.reason.trim();
    const document =
      payload.savedRevisionId === undefined
        ? createSavedRevision(payload.document, reason)
        : payload.document;
    return requestJson<ProjectDocument>(
      `/api/projects/${encodeURIComponent(payload.projectId)}/revisions`,
      plaintextOf(payload.projectId, {
        method: 'POST',
        body: JSON.stringify(
          await withSplitStorage(
            {
              ...payload,
              reason,
              document,
              savedRevisionId:
                payload.savedRevisionId ?? document.revisions.at(-1)!.revisionId
            } satisfies SaveRevisionRequest,
            'document'
          )
        )
      })
    );
  },
  /**
   * The continuous-sync write. Same fencing as `saveRevision`, no history
   * entry, and only an acknowledgement comes back.
   *
   * `keepalive` is best-effort: browsers cap keepalive request bodies at
   * 64 KiB and reject larger ones outright, so it is applied only when the
   * body fits. An oversized document falls back to a plain fetch, which is
   * exactly the pre-keepalive behaviour.
   */
  saveProjectDocument: async (
    payload: SaveProjectDocumentRequest,
    options?: { keepalive?: boolean }
  ) => {
    // Before anything is sealed or recorded, not only before it is sent.
    requireProjectWritable(payload.projectId);
    if (isEncryptedProject(payload.projectId)) {
      return viaEncryptedRoute(payload.projectId, async () =>
        (
          await (await encryptedProjects()).encryptedProjectStore()
        ).saveProjectDocument(payload)
      );
    }
    const body = JSON.stringify(await withSplitStorage(payload, 'document'));
    return requestJson<SaveProjectDocumentResponse>(
      `/api/projects/${encodeURIComponent(payload.projectId)}/document`,
      plaintextOf(payload.projectId, {
        method: 'PUT',
        body,
        keepalive:
          options?.keepalive === true && new Blob([body]).size <= 60_000
      })
    );
  },
  createUploadSession: async (
    payload: CreateUploadSessionRequest,
    options?: { sources?: readonly string[] }
  ) => {
    if (isEncryptedProject(payload.projectId)) {
      throw encryptedLocalOnly('Files');
    }
    return requestJson<CreateUploadSessionResponse>(
      '/api/uploads',
      plaintextOf(
        payload.projectId,
        { method: 'POST', body: JSON.stringify(payload) },
        options?.sources
      )
    );
  },
  /**
   * The upload-session requests: each carries the context its uploader
   * declared (`uploadArtifactBody`), since the session's routes name no
   * project.
   */
  uploadArtifact: async (
    uploadUrl: string,
    body: Blob,
    context: ProjectRequestContext
  ) => {
    // The native apps check the destination themselves (`apiPath`), and a
    // custom-scheme origin need not serialise as `location.origin` does.
    if (
      !isDesktopApp() &&
      !isIosShell() &&
      new URL(uploadUrl, window.location.href).origin !== window.location.origin
    ) {
      throw new Error('Artifact upload URL must use the application origin.');
    }
    const response = await desktopFetch(
      uploadUrl,
      projectRequest(context, {
        method: 'PUT',
        headers: { 'content-type': body.type || 'application/octet-stream' },
        body
      })
    );
    if (!response.ok) {
      throw await apiErrorFromResponse(
        response,
        `Upload failed (${response.status}).`
      );
    }
  },
  createMultipartUpload: (
    uploadSessionId: string,
    context: ProjectRequestContext
  ) =>
    requestJson<CreateMultipartUploadResponse>(
      `/api/uploads/${encodeURIComponent(uploadSessionId)}/multipart`,
      projectRequest(context, { method: 'POST' })
    ),
  uploadArtifactPart: async (
    uploadSessionId: string,
    uploadId: string,
    partNumber: number,
    body: Blob,
    context: ProjectRequestContext
  ): Promise<UploadedArtifactPart> => {
    const response = await desktopFetch(
      `/api/uploads/${encodeURIComponent(uploadSessionId)}/parts/${partNumber}?uploadId=${encodeURIComponent(uploadId)}`,
      projectRequest(context, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body
      })
    );
    if (!response.ok) {
      throw await apiErrorFromResponse(
        response,
        `Upload part ${partNumber} failed (${response.status}).`
      );
    }
    return (await response.json()) as UploadedArtifactPart;
  },
  completeMultipartUpload: async (
    uploadSessionId: string,
    payload: CompleteMultipartUploadRequest,
    context: ProjectRequestContext
  ) => {
    const response = await desktopFetch(
      `/api/uploads/${encodeURIComponent(uploadSessionId)}/multipart/complete`,
      projectRequest(context, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      })
    );
    if (!response.ok) {
      throw await apiErrorFromResponse(
        response,
        `Completing the upload failed (${response.status}).`
      );
    }
  },
  abortMultipartUpload: async (
    uploadSessionId: string,
    uploadId: string,
    context: ProjectRequestContext
  ) => {
    const response = await desktopFetch(
      `/api/uploads/${encodeURIComponent(uploadSessionId)}/multipart?uploadId=${encodeURIComponent(uploadId)}`,
      projectRequest(context, { method: 'DELETE' })
    );
    if (!response.ok) {
      throw new Error(
        (await response.text()) ||
          `Aborting the upload failed (${response.status}).`
      );
    }
  },
  finalizeArtifact: (
    payload: FinalizeArtifactRequest,
    options?: { sources?: readonly string[] }
  ) =>
    requestJson<{ artifactId: string | null }>(
      '/api/artifacts/finalize',
      plaintextOf(
        payload.projectId,
        { method: 'POST', body: JSON.stringify(payload) },
        options?.sources
      )
    ),
  discardMeshPayload: async (
    projectId: string,
    artifactId: string,
    kind?: 'stl-import' | 'mesh-import' | 'reference-image'
  ) => {
    // An encrypted project's unreferenced blob is garbage-collected once no
    // retained version names it (ADR-024 Phase 4, content blobs).
    if (isEncryptedProject(projectId)) return { deleted: true };
    return requestJson<{ deleted: boolean }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/discard-unreferenced`,
      { method: 'POST', body: JSON.stringify({ projectId, kind }) }
    );
  },
  /**
   * The project's stored files. An encrypted project's archived exports are
   * listed in its verified project info (ADR-024 Phase 4, slice 4-7).
   */
  listArtifacts: async (projectId: string): Promise<ListArtifactsResponse> => {
    if (isEncryptedProject(projectId)) {
      return {
        artifacts: await (
          await encryptedProjects()
        ).listEncryptedArtifacts(projectId)
      };
    }
    return requestJson<ListArtifactsResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/artifacts`
    );
  },
  getArtifactMetadata: (artifactId: string) =>
    requestJson<ArtifactMetadataResponse>(
      `/api/artifacts/${encodeURIComponent(artifactId)}`
    )
};
