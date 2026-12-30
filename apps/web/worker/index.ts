/// <reference lib="ES2024.ArrayBuffer" />

import {
  ensureDevelopmentUser,
  liveCredentialSql,
  releaseDevelopmentE2eeWrite
} from './e2eeWriteAuthorization';
import {
  admittedErasureSession,
  admittedSession,
  sessionEnded,
  sessionStillLive,
  sessionWriteGuard
} from './liveSession';
import { accountConsent, publishCensus } from './glimpseCensus';
import { publishAdoption } from './glimpseAdoption';
import {
  countApi,
  handleGlimpseUsage,
  handleGlimpseWorkspaceSession,
  type GlimpseEnv
} from './glimpse';
import { handleE2eeRequest, projectBucket } from './e2ee';
import {
  handleEncryptedSharedBlob,
  handleEncryptedSharedSnapshot,
  isEncryptedSharedBlobPath,
  isEncryptedSharedSnapshotPath,
  shareLinkTokenHash,
  type SharedBlobGuard
} from './e2eeShareLinks';
import {
  handleEncryptedLinkComments,
  isEncryptedLinkCommentsPath
} from './e2eeShareComments';
import { blobBucket, sweepUnreferencedContentBlobs } from './e2eeContentBlobs';
import type { E2eeInvitationHost } from './e2eeInvitations';
import { withEncryptedProjectInfo } from './e2eeProjectDocuments';
import { withProjectSharing } from './projectSharingListing';
import {
  accountRequiresEncryptedLibrary,
  encryptedLibraryCondition,
  accountRequiresEncryptedProjects,
  isE2eeProjectPreferenceStorageReady
} from './e2eeProjectPreferences';
import { plaintextCreationFloor } from './e2eePqAccountKeys';
import {
  isE2eeAssistantConsentStorageReady,
  liveAssistantConsent,
  liveAssistantConsentRead
} from './e2eeAssistantConsents';
import {
  assertProjectNotMigrating,
  assertProjectRouteFormat
} from './projectFormatGate';
import { assertPlaintextRouteWritable } from './plaintextFreeze';
import { createPrintOrder, type PrintOrderEnv } from './printOrders';
import {
  readLegacyProjectStorage,
  readLegacyProjectAsset
} from './legacyProjectReads';
import { sweepProjectMigrations } from './e2eeProjectMigrations';
import {
  decryptStagingFor,
  decryptStagingRouteProject,
  stageDecryptedHead,
  stageDecryptedRevision,
  stagedRevisionAuthor,
  underSession
} from './e2eeReverseStaging';
import { collaborationRoomHeaders, notifyEncryptedRoom } from './e2eeRoom';
import {
  AGENT_RELAY_ROUTE,
  claimAgentRelaySlot,
  openAgentRelaySlot,
  type AgentRelay,
  type AgentRelayAccount
} from './agentRelay';
import {
  assertApiRateLimitAvailable,
  enforceAccountReadRateLimit,
  enforceAccountWriteRateLimit,
  enforceApiRateLimit,
  enforcePublicRequestRateLimit,
  enforceRequestLimit,
  enforceWorkersCeiling,
  SHARED_LOAD_GRANT_SECONDS,
  SHARED_LOAD_MAX_LOADS,
  SHARED_LOAD_SLACK,
  SHARED_LOAD_SOURCE_FACTOR,
  isApiRateLimitSpent,
  markApiRateLimitSpent,
  publicRequestBucket,
  purgeStaleRateLimitBuckets,
  type RequestLimiterEnv
} from './apiRateLimit';
import { redactPath } from './redactPath';
import { shareCapabilityPathname } from './shareCapability';
import { serveAssetFallback } from './assetFallback';
import {
  ASSISTANT_DATA_CONSENT_ROUTE,
  assistantDataConsentAccountMismatch,
  assistantDataConsentConflict,
  assistantDataConsentTicketRefused,
  parseAssistantDataConsentRequest,
  readAssistantDataConsent,
  readAssistantDispatchConsent,
  readAssistantDataConsentWithTicket,
  writeAssistantDataConsent
} from './assistantDataConsent';
import {
  avoidWindowsReservedName,
  JsonComplexityGuard
} from '@openzcad/shared';
import {
  accountEntitlements,
  drainPendingObjects,
  PENDING_OBJECT_GRACE_MS,
  isShareLinkCommentsReady,
  syncStoredAccountLimits
} from '@openzcad/cloudflare-adapters';
import {
  loadWorkspaceSessions,
  parseWorkspaceSession,
  saveWorkspaceSession
} from './workspaceSessions';
import type { ProjectCollaborationRoom } from '@openzcad/cloudflare-adapters';
import {
  MAX_FROZEN_SHARE_DOCUMENT_BYTES,
  DecryptStagingLeaseError,
  EncryptedBlobError,
  ProjectObjectStorageError,
  createPersistenceService,
  isCloudflareFeatureEnabled,
  isE2eeDefaultOn,
  isE2eeKeysEnabled,
  isE2eeMigrationEnabled,
  isE2eeProjectsEnabled,
  isE2eeReverseEnabled,
  isE2eePqSwitchEnabled,
  isProjectStorageFormatReady,
  projectCollaborationRollout,
  projectLiveAccessExistsSql,
  type ProjectCollaborationRollout,
  type ProjectLiveAccessNeed,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import {
  ArtifactQuotaError,
  ArtifactStorageError,
  UploadSessionExpiredError,
  logicalArtifactDownload,
  assertPlaintextProject,
  assertShareableProject,
  DocumentTooLargeError,
  EncryptedProjectSharingError,
  EncryptedProjectsRequiredError,
  PqEncryptionRequiredError,
  ProjectOwnerGoneError,
  PlaintextProjectFrozenError,
  type ProjectWriteOptions,
  WriteSessionEndedError,
  ProjectFormatUnsupportedError,
  ProjectMigratingError,
  ProjectAdoptionError,
  ProjectQuotaError,
  ProjectStorageCleanupPendingError,
  ProjectNotFoundError,
  ProjectSharingError,
  RevisionConflictError,
  RevisionIdCollisionError,
  SavePointRequestError,
  ProjectStorageUploadError,
  RevisionNotFoundError
} from '@openzcad/persistence';
import {
  HttpError,
  MAX_ASSISTANT_PROPOSAL_BODY_BYTES,
  openProjectStorageRequest,
  parseCreateProjectRequest,
  parseAssistantProposalRequest,
  parseAssistantRetryBinding,
  parseAssistantIntendedRoute,
  parseCompleteMultipartUploadRequest,
  parseCreateUploadSessionRequest,
  parseDuplicateProjectRequest,
  parseFinalizeImportRequest,
  parseDiscardMeshPayloadRequest,
  parseReorderProjectsRequest,
  parseSaveProjectDocumentRequest,
  parseSaveRevisionRequest,
  parseUpdateProjectRequest
} from './validation';
import {
  AccountDeletionError,
  accountDeletionPreview,
  assertAccountNotErasing,
  deleteAccountData
} from './accountDeletion';
import { exportAccountData } from './accountExport';
import {
  assistantSafetyIdentifier,
  AssistantDispatchRefused,
  deploymentAssistantPriceIsZero,
  zdrCostReservation,
  getAssistantStatus,
  HttpAssistantConfigurationError,
  maxOutputTokensFor,
  zdrAssistantRoute,
  streamAssistantProposal,
  testAssistantConnection,
  timeoutFor,
  type ZdrAssistantRoute
} from './assistant';
import {
  acquireAssistantPermit,
  assistantQuotaCost,
  creditAllowance,
  creditStorageReady
} from './assistantRateLimit';
import {
  assistantCreditCost,
  assistantMessageFingerprint,
  pruneCreditRequests,
  readAssistantCredits,
  restoreAssistantBudget,
  refundAssistantCredits,
  retryBasePrompt,
  retryFeedbackFrom,
  settleAssistantAttempt,
  withAttemptMetadata,
  type AssistantAttemptOutcome
} from './assistantCredits';
import type {
  AssistantStreamSettlement,
  AssistantUsage
} from './assistantStreamDiagnostics';
import {
  assistantProviderIdentity,
  authenticateBrowserSession,
  authenticateRequest,
  clearRejectedEmailSession,
  clearSessionCookie,
  dropRenewedSessionCookie,
  takeRenewedSessionCookie,
  approveDesktopAuthorization,
  AuthFlowError,
  AuthenticationError,
  destroyDesktopAuthorization,
  destroyEmailSession,
  exchangeDesktopAuthorization,
  getAuthConfig,
  getBrowserAuthConfig,
  provisionQaTurnstileCookie,
  getDesktopAuthConfig,
  desktopAuthFlagEnabled,
  identifyAssistantIdentity,
  refreshDesktopAuthorization,
  purgeExpiredAuthRows,
  startDesktopAuthorization,
  createIosAppAttestChallenge,
  registerIosAppAttestKey,
  startEmailLogin,
  verifyEmailLogin
} from './auth';
import {
  anonymousAssistantStatus,
  clearAssistantCredentialValidation,
  deleteAssistantCredential,
  deploymentAssistantAllowed,
  getAppSettings,
  isProjectSharingPreferenceEnabled,
  markAssistantCredentialValidated,
  parseAssistantCredential,
  parseSealedSettings,
  parseUpdateAppSettingsRequest,
  settingsRequestOmitsKeymap,
  settingsRequestOmitsHiddenRelationGlyphs,
  settingsRequestOmitsReferenceDisplayUnit,
  settingsRequestReplacesSealed,
  settingsRequestOmitsRelationGlyphs,
  settingsRequestOmittedViewportFields,
  resolveUserAssistant,
  saveAssistantCredential,
  updateAppSettings,
  withRequestCustomInstructions
} from './settings';
import { recordSignatureOf } from './accountRecordWrites';
import {
  acceptInvitation,
  createInvitation,
  createShareLink,
  hashFrozenShareLinkToken,
  hashProjectInvitationToken,
  parseCreateInvitation,
  parseProjectMemberRole,
  parseRenameShareLink,
  parseShareLinkSnapshot,
  parseShareLinkToken,
  sendProjectInvitationEmail,
  SharingRequestError
} from './sharing';
import {
  isAccountErasureReady,
  isArtifactUploadAccountingReady,
  isDocumentStorageAccountingReady,
  isProjectMeasurementStorageReady,
  isProjectObjectStorageReady,
  isD1ProjectStorageReady
} from './readiness';
import {
  deleteProjectMeasurements,
  loadProjectMeasurements,
  MAX_PROJECT_MEASUREMENT_BYTES,
  parseDeleteProjectMeasurementsRequest,
  parseSaveProjectMeasurementsRequest,
  ProjectMeasurementRequestError,
  ProjectMeasurementRevisionConflictError,
  saveProjectMeasurements
} from './projectMeasurements';
import {
  commentLinkProject,
  createLinkComment,
  createProjectComment,
  deleteProjectComment,
  parseLinkCommentRequest,
  isProjectCommentStorageReady,
  listLinkComments,
  listMemberComments,
  parseCreateProjectCommentRequest,
  parseResolveProjectCommentRequest,
  ProjectCommentRequestError,
  resolveProjectComment,
  type CommentActor
} from './projectComments';
import {
  isLibraryFolderStorageReady,
  LIBRARY_FOLDERS_ROUTE,
  LibraryFolderRequestError,
  LibraryFolderRevisionConflictError,
  loadLibraryFolderSet,
  MAX_LIBRARY_FOLDER_RECORD_CHARS,
  parseSaveLibraryFolderSetRequest,
  saveLibraryFolderSet
} from './libraryFolderSets';
import {
  isShareLinkNameStorageReady,
  loadShareLinkNames,
  MAX_SHARE_LINK_NAMES_RECORD_CHARS,
  parseSaveShareLinkNamesRequest,
  saveShareLinkNames,
  SHARE_LINK_NAMES_ROUTE,
  ShareLinkNamesConflictError,
  ShareLinkNamesRequestError
} from './shareLinkNames';
import {
  SESSION_COOKIE_NAME,
  iosAppAttestPolicy,
  sessionWriteCredential
} from './sessionCredentials';
import {
  CONSENTED_ASSISTANT_PROPOSAL_PATH,
  assistantConsentVersion,
  assistantConsentRoute,
  type AssistantConsentVersion,
  E2EE_DEFAULT_ON_CODE,
  PROJECT_SHELF_STATE_SEALED_CODE,
  E2EE_MIGRATION_CODES,
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  ASSISTANT_ROUTE_MISMATCH_CODE,
  ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
  ENCRYPTED_PROJECT_ASSISTANT_UNAVAILABLE_CODE,
  MAX_ARTIFACT_PART_BYTES,
  MAX_ARTIFACT_UPLOAD_PARTS,
  MAX_CLOUD_PROJECT_WRITE_BYTES,
  LEGACY_PROJECT_FRAME_CONTENT_TYPE,
  importedSourceReferenceOf,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';

type Env = CloudflareEnv &
  GlimpseEnv &
  PrintOrderEnv &
  RequestLimiterEnv & {
    ASSETS?: { fetch(request: Request): Promise<Response> };
    PROJECT_ROOM?: DurableObjectNamespace<ProjectCollaborationRoom>;
    AGENT_RELAY?: DurableObjectNamespace<AgentRelay>;
    AGENT_RELAY_ACCOUNTS?: DurableObjectNamespace<AgentRelayAccount>;
  };

// The proposal parser can retain several copies of a large attachment body.
const activeAssistantProposals = new Set<string>();
// Give a stalled upload a grace period, then extend its deadline in
// proportion to the bytes it actually sends.
const ASSISTANT_UPLOAD_GRACE_MS = 15_000;
const ASSISTANT_UPLOAD_MIN_BYTES_PER_SECOND = 64 * 1024;
const activeAccountExports = new Set<string>();
const MAX_ACTIVE_ACCOUNT_EXPORTS = 2;

/** Upper bound for JSON request bodies; protects against oversized payloads. */
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_BODY_BYTES = 25 * 1024 * 1024;
/**
 * Sign-in request bodies: a few short strings (an email and a Turnstile
 * token of at most 2,048 characters, a challenge id and code, or desktop
 * PKCE values and a refresh token). Read before any account exists, so they
 * get a cap sized to that rather than to a project document.
 */
const MAX_AUTH_BODY_BYTES = 4 * 1024;
/**
 * An App Attest key attestation: two certificates and Apple's receipt, a
 * few KiB as base64. Read only on its own route, never on sign-in start.
 */
const MAX_APP_ATTESTATION_BODY_BYTES = 16 * 1024;
/**
 * A validated document read of a plaintext link grants that address, for
 * that link, a per-minute budget of asset and source reads sized to the
 * import sources the document names, like the encrypted routes' load budget
 * (#923): two reads per source and some slack, so a model with more sources
 * than the address budget still loads at once. Each further document read
 * within the grant's lifetime adds another load's worth, up to a cap, so
 * several viewers behind one address can open the link together.
 */
/** Cache only a proven-ready schema; failures stay retryable without a deploy. */
const projectStorageReadyEnvironments = new WeakSet<Env>();
const d1ProjectStorageReadyEnvironments = new WeakSet<Env>();
const projectMeasurementStorageReadyEnvironments = new WeakSet<Env>();
const artifactUploadReadyEnvironments = new WeakSet<Env>();
const HEALTH_READINESS_TTL_MS = 60_000;
interface HealthReadiness {
  artifactUploadAccountingReady: boolean;
  documentStorageAccountingReady: boolean;
  projectObjectStorageReady: boolean;
  projectMeasurementStorageReady: boolean;
  accountErasureReady: boolean;
  assistantCreditStorageReady: boolean;
}
const healthReadinessCache = new WeakMap<
  Env,
  { expiresAt: number; value: Promise<HealthReadiness> }
>();

function healthReadiness(env: Env): Promise<HealthReadiness> {
  const now = Date.now();
  const cached = healthReadinessCache.get(env);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const value = Promise.all([
    isArtifactUploadAccountingReady(env.DB),
    isDocumentStorageAccountingReady(env.DB),
    isProjectObjectStorageReady(env.DB, env.PROJECT_STORAGE ?? env.ARTIFACTS),
    isProjectMeasurementStorageReady(env.DB),
    isAccountErasureReady(env.DB),
    env.DB ? creditStorageReady(env.DB) : false
  ]).then(
    ([
      artifactUploadAccountingReady,
      documentStorageAccountingReady,
      projectObjectStorageReady,
      projectMeasurementStorageReady,
      accountErasureReady,
      assistantCreditStorageReady
    ]) => ({
      artifactUploadAccountingReady,
      documentStorageAccountingReady,
      projectObjectStorageReady,
      projectMeasurementStorageReady,
      accountErasureReady,
      assistantCreditStorageReady
    })
  );
  healthReadinessCache.set(env, {
    expiresAt: now + HEALTH_READINESS_TTL_MS,
    value
  });
  return value;
}
const collaborationRolloutEnvironments = new WeakMap<Env, Map<string, Env>>();

function assertEditorLeaseEligible(
  env: Env,
  email: string | null | undefined,
  message: string
): void {
  if (
    !projectCollaborationRollout(env, email ?? undefined).editLeasesEnforced
  ) {
    throw new SharingRequestError(409, 'EDIT_LEASE_REQUIRED', message);
  }
}

const PROJECT_ROUTE = /^\/api\/projects\/([^/]+)$/;
const PROJECT_VERSION_ROUTE = /^\/api\/projects\/([^/]+)\/version$/;
const PROJECT_DUPLICATE_ROUTE = /^\/api\/projects\/([^/]+)\/duplicate$/;
const PROJECT_SHELF_RESET_ROUTE = /^\/api\/projects\/([^/]+)\/shelf\/reset$/;
const PROJECT_REVISIONS_ROUTE = /^\/api\/projects\/([^/]+)\/revisions$/;
const PROJECT_REVISION_ROUTE = /^\/api\/projects\/([^/]+)\/revisions\/([^/]+)$/;
const PROJECT_DOCUMENT_ROUTE = /^\/api\/projects\/([^/]+)\/document$/;
const WORKSPACE_SESSIONS_ROUTE =
  /^\/api\/projects\/([^/]+)\/workspace-sessions$/;
const PROJECT_MEASUREMENTS_ROUTE = /^\/api\/projects\/([^/]+)\/measurements$/;
/** L08 review comments (migration 0058): a project's threads. */
const PROJECT_COMMENTS_ROUTE = /^\/api\/projects\/([^/]+)\/comments$/;
/** One comment of a project, to resolve or delete. */
const PROJECT_COMMENT_ROUTE = /^\/api\/projects\/([^/]+)\/comments\/([^/]+)$/;
const PROJECT_COLLABORATION_ROUTE = /^\/api\/projects\/([^/]+)\/collaboration$/;
const PROJECT_COLLABORATION_TICKET_ROUTE =
  /^\/api\/projects\/([^/]+)\/collaboration\/ticket$/;
const PROJECT_SHARING_ROUTE = /^\/api\/projects\/([^/]+)\/sharing$/;
const PROJECT_INVITATIONS_ROUTE = /^\/api\/projects\/([^/]+)\/invitations$/;
const PROJECT_INVITATION_ROUTE =
  /^\/api\/projects\/([^/]+)\/invitations\/([^/]+)$/;
const PROJECT_MEMBER_ROUTE = /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/;
const PROJECT_SHARE_LINKS_ROUTE = /^\/api\/projects\/([^/]+)\/share-links$/;
const PROJECT_SHARE_LINK_ROUTE =
  /^\/api\/projects\/([^/]+)\/share-links\/([^/]+)$/;
const SHARED_PROJECT_ROUTE = /^\/api\/share\/([^/]+)$/;
/** L08: a commenter link's comments, read and written by its visitor. */
const SHARED_PROJECT_COMMENTS_ROUTE = /^\/api\/share\/([^/]+)\/comments$/;
const SHARED_PROJECT_ASSET_ROUTE = /^\/api\/share\/([^/]+)\/assets\/([^/]+)$/;
const SHARED_PROJECT_SOURCE_ROUTE = /^\/api\/share\/([^/]+)\/sources\/([^/]+)$/;
/**
 * Anonymous encrypted share-link reads per client address and minute
 * (ADR-024 slice 5-11; judgment): a visitor opens a snapshot once per load,
 * then fetches each content blob it names once.
 */
const ENCRYPTED_SHARED_SNAPSHOT_RATE_LIMIT = 60;
const ENCRYPTED_SHARED_BLOB_RATE_LIMIT = 300;
// Two loads plus two retries of each blob per address and minute, across
// links to its project. The snapshot's blob count cannot amplify this cap.
const ENCRYPTED_SHARED_BLOB_REPETITION_RATE_LIMIT = 4;
/**
 * Uncached snapshot reads by the blob route per client address and minute,
 * across every link (#935 review): a read happens only when an isolate has
 * not cached that snapshot's blob ids, so a load needs one or a few. This
 * bounds D1 inline-body and R2 prefix reads independently of the link
 * budgets below (R2 reads take only the envelope header).
 */
const ENCRYPTED_SHARED_BLOB_SNAPSHOT_READ_RATE_LIMIT = 60;
/**
 * Blob reads count per link load instead (slice 8-C1, #923 review): per
 * address, link and minute, twice the blobs the link's snapshot names plus
 * a few, so a model with more imports than the address budget loads at
 * once (and again on a reload). Past that, and for every request naming no
 * servable link, the address's own budget above applies.
 */
const ENCRYPTED_SHARED_LOAD_BLOB_FACTOR = 2;
const ENCRYPTED_SHARED_LOAD_BLOB_SLACK = 32;
const INVITATION_ACCEPT_ROUTE = '/api/project-invitations/accept';
const PROJECT_ARTIFACTS_ROUTE = /^\/api\/projects\/([^/]+)\/artifacts$/;
const UPLOAD_CONTENT_ROUTE = /^\/api\/uploads\/([^/]+)\/content$/;
const UPLOAD_MULTIPART_ROUTE = /^\/api\/uploads\/([^/]+)\/multipart$/;
const UPLOAD_MULTIPART_COMPLETE_ROUTE =
  /^\/api\/uploads\/([^/]+)\/multipart\/complete$/;
const UPLOAD_PART_ROUTE = /^\/api\/uploads\/([^/]+)\/parts\/([1-9]\d*)$/;
const ARTIFACT_DISCARD_ROUTE =
  /^\/api\/artifacts\/([^/]+)\/discard-unreferenced$/;
const ARTIFACT_ROUTE = /^\/api\/artifacts\/([^/]+)$/;
const ARTIFACT_DOWNLOAD_ROUTE = /^\/api\/artifacts\/([^/]+)\/download$/;

async function projectStorageIsReady(
  env: Env,
  bucket: R2Bucket
): Promise<boolean> {
  if (projectStorageReadyEnvironments.has(env)) {
    return true;
  }
  const ready = await isProjectObjectStorageReady(env.DB, bucket);
  if (ready) {
    projectStorageReadyEnvironments.add(env);
  }
  return ready;
}

async function d1ProjectStorageIsReady(env: Env): Promise<boolean> {
  if (d1ProjectStorageReadyEnvironments.has(env)) {
    return true;
  }
  const ready = await isD1ProjectStorageReady(env.DB);
  if (ready) {
    d1ProjectStorageReadyEnvironments.add(env);
  }
  return ready;
}

async function projectMeasurementStorageIsReady(env: Env): Promise<boolean> {
  if (projectMeasurementStorageReadyEnvironments.has(env)) {
    return true;
  }
  const ready = await isProjectMeasurementStorageReady(env.DB);
  if (ready) {
    projectMeasurementStorageReadyEnvironments.add(env);
  }
  return ready;
}

async function artifactUploadIsReady(env: Env): Promise<boolean> {
  if (artifactUploadReadyEnvironments.has(env)) return true;
  const ready = await isArtifactUploadAccountingReady(env.DB);
  if (ready) artifactUploadReadyEnvironments.add(env);
  return ready;
}

function envForCollaborationRollout(
  env: Env,
  rollout: ProjectCollaborationRollout
): Env {
  const key = [
    rollout.sharingEnabled,
    rollout.editLeasesEnforced,
    rollout.personalSyncEnabled
  ].join(':');
  let environments = collaborationRolloutEnvironments.get(env);
  if (!environments) {
    environments = new Map();
    collaborationRolloutEnvironments.set(env, environments);
  }
  const cached = environments.get(key);
  if (cached) {
    return cached;
  }
  const derived = {
    ...env,
    PROJECT_SHARING_ENABLED: String(rollout.sharingEnabled),
    PROJECT_EDIT_LEASES_ENFORCED: String(rollout.editLeasesEnforced),
    PROJECT_PERSONAL_SYNC_ENABLED: String(rollout.personalSyncEnabled)
  };
  environments.set(key, derived);
  return derived;
}

export function assertSafeRuntimeConfiguration(env: CloudflareEnv): void {
  if (
    (env.PRODUCTION_GUARD !== undefined ||
      env.ENVIRONMENT !== 'development' ||
      env.AUTH_MODE !== 'development') &&
    !env.DB
  ) {
    throw new Error(
      'Refusing to start without DB in a guarded or hosted environment.'
    );
  }
  if (
    env.AUTH_MODE === 'development' &&
    (env.ENVIRONMENT !== 'development' || env.PRODUCTION_GUARD !== undefined)
  ) {
    throw new Error(
      'Refusing to start with development authentication in a guarded or non-development environment.'
    );
  }
}

function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  if (
    (!origin && request.headers.get('sec-fetch-site') === 'cross-site') ||
    (origin && origin !== new URL(request.url).origin)
  ) {
    throw new HttpError(403, 'Cross-origin changes are not allowed.');
  }
}

function json(
  data: unknown,
  status = 200,
  responseHeaders?: HeadersInit
): Response {
  const headers = new Headers(responseHeaders);
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** What an attempt that answered with an error did, for the ledger. */
async function failedResponseOutcome(
  response: Response
): Promise<AssistantAttemptOutcome> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  switch (body?.code) {
    case 'AI_NOT_CONFIGURED':
    case 'AI_PROVIDER_NOT_CONFIGURED':
      return 'config_error';
    case 'AI_UPSTREAM_STALLED':
      return 'stalled';
    case 'AI_UPSTREAM_TIMEOUT':
      return 'timeout';
    default:
      return 'provider_error';
  }
}

/**
 * One attempt's provider spend in millionths of a dollar: OpenRouter's own
 * `usage.cost`, or on the zero-data-retention route the token counts at its
 * price ceilings (an upper bound) when a response reports tokens but no cost.
 */
function attemptCostMicroUsd(
  usage: AssistantUsage,
  zdr: ZdrAssistantRoute | undefined
): number | undefined {
  if (usage.costUsd !== undefined) return usage.costUsd * 1_000_000;
  if (!zdr) return undefined;
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return undefined;
  }
  // USD per million tokens times tokens is millionths of a dollar.
  return (
    (usage.inputTokens ?? 0) * zdr.maxPrice.prompt +
    (usage.outputTokens ?? 0) * zdr.maxPrice.completion
  );
}

function assistantDataConsentRequired() {
  return json(
    {
      error:
        'Choose whether to use the built-in AI first, in the assistant panel or Settings › AI Assistant. Nothing was sent to the provider.',
      code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    },
    403
  );
}

function assistantNotConfigured(): Response {
  return json(
    {
      error: 'AI is disabled or not configured for this user.',
      code: 'AI_NOT_CONFIGURED'
    },
    503
  );
}

async function readJsonBody(
  request: Request,
  maxBytes = MAX_JSON_BODY_BYTES,
  documentRequest = false,
  minimumBytesPerSecond?: number
): Promise<unknown> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpError(
      413,
      'Request body is too large.',
      documentRequest ? maxBytes : undefined
    );
  }
  try {
    const reader = request.body?.getReader();
    if (!reader) {
      throw new Error('Request body is missing.');
    }
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    const structure = new JsonComplexityGuard();
    const started = Date.now();
    let totalBytes = 0;
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const checkThroughput = () => {
      if (minimumBytesPerSecond === undefined) return;
      const remaining =
        started +
        ASSISTANT_UPLOAD_GRACE_MS +
        (totalBytes * 1000) / minimumBytesPerSecond -
        Date.now();
      if (remaining > 0) {
        timeout = setTimeout(checkThroughput, Math.ceil(remaining));
        return;
      }
      timedOut = true;
      void reader.cancel().catch(() => undefined);
    };
    checkThroughput();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (timedOut) throw new HttpError(408, 'Request body timed out.');
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new HttpError(
            413,
            'Request body is too large.',
            documentRequest ? maxBytes : undefined
          );
        }
        const chunk = decoder.decode(value, { stream: true });
        try {
          structure.consume(chunk);
        } catch {
          await reader.cancel().catch(() => undefined);
          throw new HttpError(
            413,
            'Request JSON is too complex.',
            undefined,
            documentRequest
          );
        }
        chunks.push(chunk);
      }
    } finally {
      clearTimeout(timeout);
      reader.releaseLock();
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join('')) as unknown;
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
}

/**
 * Binary variant of readJsonBody for artifact uploads: enforces the byte cap
 * while streaming, so a missing or understated content-length cannot buffer an
 * oversized body into isolate memory before the size check runs.
 */
async function readBinaryBody(
  request: Request,
  maxBytes: number,
  labels: { empty: string; tooLarge: string }
): Promise<ArrayBuffer> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpError(413, labels.tooLarge);
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new HttpError(400, labels.empty);
  }
  const buffer = new ArrayBuffer(0, { maxByteLength: maxBytes });
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const nextSize = totalBytes + value.byteLength;
      if (nextSize > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, labels.tooLarge);
      }
      if (nextSize > buffer.byteLength) {
        buffer.resize(
          Math.min(maxBytes, Math.max(nextSize, buffer.byteLength * 2))
        );
      }
      new Uint8Array(buffer).set(value, totalBytes);
      totalBytes = nextSize;
    }
  } finally {
    reader.releaseLock();
  }
  if (totalBytes === 0) {
    throw new HttpError(400, labels.empty);
  }
  return buffer.transferToFixedLength(totalBytes);
}

async function notifyProjectRoleChange(
  env: Env,
  projectId: string,
  memberUserId: string,
  role: 'editor' | 'viewer' | null
): Promise<void> {
  if (!env.PROJECT_ROOM) {
    return;
  }
  const headers = new Headers({
    'x-openzcad-internal-role-update': 'v1',
    'x-openzcad-internal-user-id': memberUserId
  });
  if (role) {
    headers.set('x-openzcad-internal-project-role', role);
  }
  const response = await env.PROJECT_ROOM.getByName(projectId).fetch(
    new Request(
      `https://project-room.internal/?projectId=${encodeURIComponent(projectId)}`,
      {
        method: 'PATCH',
        headers
      }
    )
  );
  if (!response.ok) {
    throw new Error('Project room rejected an internal role update.');
  }
}

/**
 * Tells every owned room to drop its non-owner sockets now that the owner
 * turned sharing off.
 *
 * Best-effort by design: it runs after the settings write has committed, and
 * it is the eager half only. Rooms re-read the owner's preference from D1
 * whenever a member acts, so a room that misses this still refuses that member
 * on use — while throwing here turned an already-saved setting into a 500.
 */
async function notifyOwnedRoomsCollaborationDisabled(
  env: Env,
  ownerUserId: string
): Promise<void> {
  const rooms = env.PROJECT_ROOM;
  if (!env.DB || !rooms) {
    return;
  }
  const owned = await env.DB.prepare(
    'SELECT id FROM projects WHERE user_id = ?'
  )
    .bind(ownerUserId)
    .all<{ id: string }>()
    .catch(() => null);
  if (!owned) {
    console.error(
      JSON.stringify({ event: 'collaboration_disable_rooms_unlisted' })
    );
    return;
  }
  const notifications = await Promise.allSettled(
    (owned.results ?? []).map(async ({ id: projectId }) => {
      const response = await rooms.getByName(projectId).fetch(
        new Request(
          `https://project-room.internal/?projectId=${encodeURIComponent(projectId)}`,
          {
            method: 'PATCH',
            headers: {
              'x-openzcad-internal-role-update': 'v1',
              'x-openzcad-internal-owner-collaboration-disabled': 'v1'
            }
          }
        )
      );
      if (!response.ok) {
        throw new Error(
          'Project room rejected a collaboration disable update.'
        );
      }
    })
  );
  const failed = notifications.filter(
    (notification) => notification.status === 'rejected'
  ).length;
  if (failed > 0) {
    console.error(
      JSON.stringify({
        event: 'collaboration_disable_rooms_unnotified',
        failed,
        total: notifications.length
      })
    );
  }
}

function projectInvitationEmailConfig(env: Env): {
  email: SendEmail;
  sender: string;
  publicAppOrigin: string;
} {
  const sender = env.PROJECT_INVITATION_EMAIL_FROM?.trim();
  const publicAppOrigin = env.PUBLIC_APP_ORIGIN?.trim();
  if (!env.EMAIL || !sender || !publicAppOrigin) {
    throw new SharingRequestError(
      503,
      'INVITATION_EMAIL_UNAVAILABLE',
      'Project invitation email is temporarily unavailable.'
    );
  }
  return { email: env.EMAIL, sender, publicAppOrigin };
}

/**
 * What the encrypted invitation routes (ADR-024 slice 5-3a) need from this
 * Worker: the session's email, the sender's name, the sharing rollout and
 * the invitation email, which names the sender and never the project.
 */
function encryptedInvitationHost(
  env: Env,
  session: { email?: string | null; displayName?: string | null }
): E2eeInvitationHost {
  return {
    email: session.email ?? null,
    inviterLabel: session.email ?? session.displayName ?? 'Someone',
    sharingEnabled: projectCollaborationRollout(env, session.email ?? undefined)
      .sharingEnabled,
    // The plaintext invitation route's canary rule. Its edit-lease rule
    // does not apply (slice 5-4): it exists so a plaintext editor's writes
    // go through the lease-checked room instead of the account route, but an
    // encrypted project's editors write versions the account accepts only
    // on top of the head they read (compare-and-swap), and its room serves
    // only the owner until slice 5-6, which decides the room's leases.
    recipientRefusal: (email) => {
      if (
        projectCollaborationRollout(env, session.email ?? undefined).canary &&
        !isCloudflareFeatureEnabled(env, 'PROJECT_SHARING_ENABLED') &&
        !projectCollaborationRollout(env, email).canary
      ) {
        return {
          status: 403,
          code: 'CANARY_RECIPIENT_REQUIRED',
          message:
            'During the collaboration canary, invitations can be sent only to allowlisted accounts.'
        };
      }
      return null;
    },
    emailConfigured: Boolean(
      env.EMAIL &&
      env.PROJECT_INVITATION_EMAIL_FROM?.trim() &&
      env.PUBLIC_APP_ORIGIN?.trim()
    ),
    sendInvitationEmail: async (details) => {
      const config = projectInvitationEmailConfig(env);
      try {
        await sendProjectInvitationEmail(
          config.email,
          { sender: config.sender, publicAppOrigin: config.publicAppOrigin },
          { ...details, projectName: null }
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'e2ee_invitation_email_failed',
            errorCode: emailDeliveryErrorCode(error)
          })
        );
        throw error;
      }
    }
  };
}

function emailDeliveryErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return 'UNKNOWN';
  }
  const code = error.code;
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)
    ? code
    : 'UNKNOWN';
}

/**
 * Decision D2: once an account opts in to encrypting new projects, the
 * Worker stores no new plaintext project for it — create, adopt or copy.
 * Only while encrypted projects are open to the account.
 *
 * ADR-024 slice 8-1: where encryption is the default (`isE2eeDefaultOn`),
 * none is stored whatever the account's preference.
 *
 * ADR-024 stage (b), #2618: none is stored for an account past its
 * post-quantum floor either, unless its stored "off" names its current
 * post-floor account key (`plaintextCreationFloor`), whatever the rollout
 * flags say now: a browser that could not read the session or the config,
 * decided before another tab recorded the floor, or holds a stale key
 * would otherwise store plaintext. The answer is the guard the insert
 * carries, so a floor committed after this check still refuses it.
 * Classical accounts are untouched.
 */
async function assertPlaintextCreationAllowed(
  env: Env,
  session: { userId: string; email?: string | null }
): Promise<Pick<ProjectWriteOptions, 'plaintextInsertGuard'>> {
  if (isE2eeDefaultOn(env, session.email ?? undefined)) {
    throw new EncryptedProjectsRequiredError(
      'New projects are end-to-end encrypted. Update OpenZCAD to create encrypted projects.'
    );
  }
  if (
    isE2eeProjectsEnabled(env, session.email ?? undefined) &&
    (await accountRequiresEncryptedProjects(env.DB, session.userId))
  ) {
    throw new EncryptedProjectsRequiredError();
  }
  if (!env.DB || !(await isE2eeProjectPreferenceStorageReady(env.DB))) {
    return {};
  }
  // The insert's guard requires the owner's users row, which an email
  // sign-in writes (#2622); development authentication writes it here.
  if (env.AUTH_MODE === 'development' && env.ENVIRONMENT === 'development') {
    await ensureDevelopmentUser(env.DB, session.userId);
  }
  const floor = await plaintextCreationFloor(env.DB, session.userId);
  if (floor.closed) throw new PqEncryptionRequiredError();
  return { plaintextInsertGuard: floor.guard };
}

/**
 * ADR-024 amendment 2026-11-14: an account whose library is encrypted keeps
 * its pins, manual order and archive sealed in its library record. The
 * Worker stores the defaults for it (unpinned, order 0, active unless in the
 * trash, no archive time) and refuses any other value. Trash stays readable:
 * sharing, purging and quotas act on it. Behind the library rule's flags.
 */
async function accountSealsShelfState(
  env: Env,
  session: { userId: string; email?: string | null }
): Promise<boolean> {
  return (
    isE2eeDefaultOn(env, session.email ?? undefined) ||
    (isE2eeProjectsEnabled(env, session.email ?? undefined) &&
      (await accountRequiresEncryptedLibrary(env.DB, session.userId)))
  );
}

function shelfStateSealedRefusal(): Response {
  return json(
    {
      error:
        'This account encrypts its library, so pins, order and the archive are stored encrypted. Update OpenZCAD to organize projects.',
      code: PROJECT_SHELF_STATE_SEALED_CODE
    },
    409
  );
}

/**
 * Whether the assistant may see this project (decision D7, lifted per
 * project by ADR-024 Phase 6). A plaintext project passes as before and
 * answers null. An encrypted one passes only with this account's live
 * consent for it (migration 0041, behind E2EE_PROJECTS_ENABLED), and
 * answers the provider route that consent named, which the caller compares
 * with the route the request would take. Without the flag or the migration
 * every encrypted project is refused exactly as before. Only a project the
 * caller owns or is a member of is looked up, so the answer reveals nothing
 * about other accounts' projects.
 */
/**
 * ADR-024 slice 8-1: where encryption is the default, no plaintext share
 * link or invitation is created. Called once the project is known to be
 * the caller's own plaintext project, so an outsider still meets 404 and an
 * encrypted project still meets its own sharing refusal.
 */
function assertPlaintextSharingAllowed(
  env: Env,
  session: { email?: string | null }
): void {
  if (isE2eeDefaultOn(env, session.email ?? undefined)) {
    throw new SharingRequestError(
      409,
      E2EE_DEFAULT_ON_CODE,
      'Projects are end-to-end encrypted now. Encrypt this project first, then share it.'
    );
  }
}

async function assertAssistantProjectAllowed(
  env: Env,
  identity: { userId: string; email?: string | null },
  projectId: string
): Promise<AssistantConsentVersion | null> {
  const userId = identity.userId;
  // Before migration 0031 every project is plaintext.
  if (!(await isProjectStorageFormatReady(env.DB))) return null;
  const row = await env
    .DB!.prepare(
      `SELECT p.storage_format FROM projects p
     WHERE p.id = ? AND (
       p.user_id = ? OR EXISTS (
         SELECT 1 FROM project_members pm
         WHERE pm.project_id = p.id AND pm.user_id = ?
       )
     )`
    )
    .bind(projectId, userId, userId)
    .first<{ storage_format: number | null }>();
  if (row && row.storage_format !== null && row.storage_format !== 1) {
    if (
      isE2eeProjectsEnabled(env, identity.email ?? undefined) &&
      (await isE2eeAssistantConsentStorageReady(env.DB))
    ) {
      const consent = await liveAssistantConsent(env.DB!, userId, projectId);
      if (consent !== null) return consent;
      throw new SharingRequestError(
        409,
        ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
        'Allow the assistant for this end-to-end encrypted project first. Nothing was sent.'
      );
    }
    throw new SharingRequestError(
      409,
      ENCRYPTED_PROJECT_ASSISTANT_UNAVAILABLE_CODE,
      'The assistant is not available on end-to-end encrypted projects yet.'
    );
  }
  return null;
}

/** Distinct import sources a shared document names (its assets and sources). */
function sharedImportSourceCount(document: ProjectDocument): number {
  const artifacts = new Set<string>();
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'feature' || !importedSourceReferenceOf(node.data))
      continue;
    artifacts.add((node.data as { artifactId: string }).artifactId);
  }
  return artifacts.size;
}

/**
 * Adds one validated load's budget to an address's grant for a plaintext
 * link: a fresh grant once the last one lapsed, otherwise the sum, capped.
 * The grant lives `SHARED_LOAD_GRANT_SECONDS` from the latest load.
 */
async function grantSharedLoadBudget(
  env: Env,
  loadBucket: string,
  perLoad: number
): Promise<void> {
  if (!env.DB) return;
  const minute = Math.floor(Date.now() / 60_000) * 60;
  await env.DB.prepare(
    `INSERT INTO auth_rate_limits (bucket, window_start, request_count)
       VALUES (?, ?, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         request_count = CASE
           WHEN auth_rate_limits.window_start >= ?
             THEN MIN(auth_rate_limits.request_count + excluded.request_count, ?)
           ELSE excluded.request_count
         END,
         window_start = excluded.window_start`
  )
    .bind(
      `${loadBucket}:grant`,
      minute,
      perLoad,
      minute - SHARED_LOAD_GRANT_SECONDS,
      perLoad * SHARED_LOAD_MAX_LOADS
    )
    .run();
}

/**
 * Counts one asset or source read against this minute's share of the
 * address's live grant for the link, in one statement: false, with nothing
 * written, when there is no live grant or this minute's budget is spent.
 */
async function takeSharedLoadBudget(
  env: Env,
  loadBucket: string
): Promise<boolean> {
  if (!env.DB) return false;
  const minute = Math.floor(Date.now() / 60_000) * 60;
  const grant = `${loadBucket}:grant`;
  const since = minute - SHARED_LOAD_GRANT_SECONDS;
  const usage = await env.DB.prepare(
    `INSERT INTO auth_rate_limits (bucket, window_start, request_count)
       SELECT ?, ?, 1
       WHERE EXISTS (
         SELECT 1 FROM auth_rate_limits WHERE bucket = ? AND window_start >= ?
       )
       ON CONFLICT(bucket) DO UPDATE SET
         window_start = excluded.window_start,
         request_count = CASE
           WHEN auth_rate_limits.window_start = excluded.window_start
             THEN auth_rate_limits.request_count + 1
           ELSE 1
         END
       WHERE auth_rate_limits.window_start != excluded.window_start
         OR auth_rate_limits.request_count < (
           SELECT g.request_count FROM auth_rate_limits AS g
           WHERE g.bucket = ? AND g.window_start >= ?
         )
       RETURNING request_count`
  )
    .bind(`${loadBucket}:used`, minute, grant, since, grant, since)
    .first<{ request_count: number }>();
  return usage !== null;
}

async function enforceShareCommentAddressWriteLimit(
  env: Env,
  format: 'plain' | 'encrypted',
  address: string | undefined
): Promise<void> {
  if (address)
    await enforceApiRateLimit(
      env,
      `${format}-share-comment-writes:${address}`,
      12
    );
}

function enforceShareCommentLinkWriteLimit(
  env: Env,
  format: 'plain' | 'encrypted',
  linkId: string
): Promise<void> {
  return enforceApiRateLimit(
    env,
    `${format}-share-comment-link-writes:${linkId}`,
    60
  );
}

async function handleApiRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // A share-link read may carry its token in a header, kept out of the URL
  // that request logs record; the handlers below see the path form.
  const pathname = shareCapabilityPathname(request, url.pathname);

  if (request.method === 'GET' && pathname === '/api/health') {
    if (env.ENVIRONMENT !== 'development') {
      await enforceApiRateLimit(
        env,
        await publicRequestBucket(request, env, 'health'),
        120
      );
    }
    const {
      artifactUploadAccountingReady,
      documentStorageAccountingReady,
      projectObjectStorageReady,
      projectMeasurementStorageReady,
      accountErasureReady,
      assistantCreditStorageReady
    } = await healthReadiness(env);
    return json({
      status: 'ok',
      environment: env.ENVIRONMENT ?? 'beta',
      time: new Date().toISOString(),
      artifactUploadAccountingReady,
      documentStorageAccountingReady,
      projectObjectStorageReady,
      projectMeasurementStorageReady,
      accountErasureReady,
      assistantCreditStorageReady,
      projectErasureReady:
        projectObjectStorageReady &&
        accountErasureReady &&
        Boolean(env.PROJECT_ROOM),
      projectSharingEnabled: isCloudflareFeatureEnabled(
        env,
        'PROJECT_SHARING_ENABLED'
      ),
      projectEditLeasesEnforced: isCloudflareFeatureEnabled(
        env,
        'PROJECT_EDIT_LEASES_ENFORCED'
      ),
      projectPersonalSyncEnabled:
        documentStorageAccountingReady &&
        projectObjectStorageReady &&
        isCloudflareFeatureEnabled(env, 'PROJECT_PERSONAL_SYNC_ENABLED'),
      projectMeasurementSyncEnabled:
        projectMeasurementStorageReady &&
        isCloudflareFeatureEnabled(env, 'PROJECT_PERSONAL_SYNC_ENABLED')
    });
  }

  // The live agent bridge relay (L21 B3). The shim opens its slot without
  // an account; the tab's claim below needs the app session.
  const agentRelayMatch = AGENT_RELAY_ROUTE.exec(pathname);
  if (request.method === 'GET' && agentRelayMatch?.[2] === 'shim') {
    return openAgentRelaySlot(request, env, agentRelayMatch[1]!);
  }

  if (request.method === 'GET' && pathname === '/api/auth/config') {
    return json(await getBrowserAuthConfig(request, env), 200, {
      'cache-control': 'private, no-store'
    });
  }

  if (request.method === 'GET' && pathname === '/api/auth/desktop/config') {
    if (env.DB && desktopAuthFlagEnabled(env)) {
      try {
        await enforcePublicRequestRateLimit(
          request,
          env,
          'desktop-config',
          'AUTH_REQUEST_LIMITER'
        );
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 429) throw error;
        // Discovery can report deployment configuration without probing D1.
        // Every native authorization operation still tests schema readiness.
        return json({ ...getAuthConfig(env), desktopAuthEnabled: true }, 200, {
          'cache-control': 'no-store'
        });
      }
    }
    return json(await getDesktopAuthConfig(env));
  }

  // Anonymous share-link reads, registered alongside the other public routes.
  // shareCapabilityPathname maps only the header capability into this internal
  // path shape; retired URL capabilities become an unusable token. These
  // deliberately never touch authenticateRequest, and unknown, malformed, and
  // revoked or expired tokens all collapse into one opaque 404.
  const sharedProjectMatch = SHARED_PROJECT_ROUTE.exec(pathname);
  const sharedProjectAssetMatch = SHARED_PROJECT_ASSET_ROUTE.exec(pathname);
  const sharedProjectSourceMatch = SHARED_PROJECT_SOURCE_ROUTE.exec(pathname);
  if (
    request.method === 'GET' &&
    (sharedProjectMatch || sharedProjectAssetMatch || sharedProjectSourceMatch)
  ) {
    const sharedNotFound = () => json({ error: 'Share link not found.' }, 404);
    // The sharing flag has to reach this route too, or turning it off would
    // stop new links being minted while every link already out there kept
    // serving whole documents anonymously. Resolved without an email: an
    // anonymous caller has no account, so only the deployment-wide flag can
    // speak here. Answered as the same opaque 404 the rest of the route
    // uses, rather than telling an anonymous prober how this deployment is
    // configured.
    if (!projectCollaborationRollout(env).sharingEnabled) {
      return sharedNotFound();
    }
    const token = parseShareLinkToken(
      (sharedProjectSourceMatch ??
        sharedProjectAssetMatch ??
        sharedProjectMatch)![1]!
    );
    // Counted per client address before the token is looked up, like the
    // encrypted share routes below: an asset or source read within a load
    // of its link counts against that load's budget, everything else
    // against the address's budget.
    const limited = env.ENVIRONMENT !== 'development';
    const address = limited
      ? await publicRequestBucket(request, env, 'share')
      : null;
    // A coarse ceiling in the Workers binding first, so refused reads never
    // reach the load budget's D1 lookup below.
    if (address) {
      await enforceWorkersCeiling(env, 'SHARE_READ_CEILING_LIMITER', address);
    }
    const tokenHash = token ? await hashProjectInvitationToken(token) : null;
    const loadBucket =
      address && tokenHash ? `${address}:load:${tokenHash.slice(0, 32)}` : null;
    const withinLoad =
      loadBucket !== null &&
      !sharedProjectMatch &&
      (await takeSharedLoadBudget(env, loadBucket));
    if (address && !withinLoad) {
      await enforceRequestLimit(env, 'SHARE_LINK_LIMITER', address);
    }
    if (!token || !tokenHash) {
      return sharedNotFound();
    }
    const sharedPersistence = createPersistenceService(env);
    if (sharedProjectSourceMatch) {
      const source = await sharedPersistence.loadSharedProjectImportSource(
        tokenHash,
        sharedProjectSourceMatch[2]!
      );
      if (!source) {
        return sharedNotFound();
      }
      return new Response(source.body, {
        headers: {
          'content-type': source.contentType,
          'content-disposition': 'attachment',
          ...(source.bytes !== undefined
            ? { 'content-length': String(source.bytes) }
            : {}),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        }
      });
    }
    if (sharedProjectAssetMatch) {
      const asset = await sharedPersistence.loadSharedProjectAsset(
        tokenHash,
        sharedProjectAssetMatch[2]!
      );
      if (!asset) {
        return sharedNotFound();
      }
      return new Response(asset.body, {
        headers: {
          'content-type': asset.contentType,
          'content-disposition': 'attachment',
          'content-length': String(asset.body.byteLength),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        }
      });
    }
    // The one read a link without history answers, by its own token-hash
    // domain; the source and asset reads above look up the bare hash only.
    const shared = await sharedPersistence.loadSharedProjectByTokenHash(
      tokenHash,
      await hashFrozenShareLinkToken(token)
    );
    if (!shared) {
      return sharedNotFound();
    }
    if (loadBucket) {
      await grantSharedLoadBudget(
        env,
        loadBucket,
        sharedImportSourceCount(shared.document) * SHARED_LOAD_SOURCE_FACTOR +
          SHARED_LOAD_SLACK
      );
    }
    // Already the share projection: the current model only, with no undo
    // history, command log, save-state names or owner id.
    return json(
      {
        project: {
          projectId: shared.projectId,
          name: shared.name,
          mode: shared.mode,
          ...(shared.comments ? { comments: true } : {}),
          ...(shared.history === false ? { history: false } : {})
        },
        document: shared.document
      },
      200,
      { 'cache-control': 'no-store' }
    );
  }

  // L08 commenter links: the link's visitor reads and writes the project's
  // comments. The token is the whole authorization, as for the read above;
  // a link made without comments, an unknown, revoked or expired token, and
  // an encrypted project's link all answer the same opaque 404. Rate limited
  // per client address like every public share route.
  const sharedCommentsMatch = SHARED_PROJECT_COMMENTS_ROUTE.exec(pathname);
  if (
    sharedCommentsMatch &&
    (request.method === 'GET' || request.method === 'POST')
  ) {
    const notFound = () => json({ error: 'Share link not found.' }, 404);
    if (!projectCollaborationRollout(env).sharingEnabled) return notFound();
    const address =
      env.ENVIRONMENT === 'development'
        ? undefined
        : await publicRequestBucket(request, env, 'share');
    if (address) {
      await enforceWorkersCeiling(env, 'SHARE_READ_CEILING_LIMITER', address);
      await enforceRequestLimit(env, 'SHARE_LINK_LIMITER', address);
    }
    const token = parseShareLinkToken(sharedCommentsMatch[1]!);
    // Comments need migration 0058, and commenter links 0059; before
    // either, every link is one that takes no comments.
    if (
      !token ||
      !(await isProjectCommentStorageReady(env.DB)) ||
      !(await isShareLinkCommentsReady(env.DB))
    )
      return notFound();
    const link = await commentLinkProject(
      env.DB!,
      await hashProjectInvitationToken(token),
      Math.floor(Date.now() / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS,
      await hashFrozenShareLinkToken(token)
    );
    if (!link) return notFound();
    if (request.method === 'GET')
      return json({ comments: await listLinkComments(env.DB!, link) }, 200, {
        'cache-control': 'no-store'
      });
    await enforceShareCommentAddressWriteLimit(env, 'plain', address);
    const { name, input } = parseLinkCommentRequest(
      await readJsonBody(request, 8 * 1024)
    );
    const comment = await createLinkComment(env.DB!, link, name, input, () =>
      enforceShareCommentLinkWriteLimit(env, 'plain', link.shareLinkId)
    );
    return json({ comment }, 201);
  }

  // L08 (plan decisions 2 and 3a): a commenter link's visitor reads and
  // writes the link's encrypted comments. The token is the authorization,
  // as for the plaintext route above, and only a link whose owner signed a
  // comment grant takes them; every other token answers the opaque 404.
  if (
    (request.method === 'GET' || request.method === 'POST') &&
    isEncryptedLinkCommentsPath(pathname)
  ) {
    const open =
      isCloudflareFeatureEnabled(env, 'E2EE_PROJECTS_ENABLED') &&
      projectCollaborationRollout(env).sharingEnabled;
    const address =
      open && env.ENVIRONMENT !== 'development'
        ? await publicRequestBucket(request, env, 'share')
        : undefined;
    if (address) {
      await enforceWorkersCeiling(env, 'SHARE_READ_CEILING_LIMITER', address);
      await enforceRequestLimit(env, 'SHARE_LINK_LIMITER', address);
    }
    return handleEncryptedLinkComments(
      request,
      pathname,
      env.DB,
      open,
      shareLinkTokenHash,
      {
        beforeBody: () =>
          enforceShareCommentAddressWriteLimit(env, 'encrypted', address),
        beforeInsert: (projectId, shareId) =>
          enforceShareCommentLinkWriteLimit(
            env,
            'encrypted',
            `${projectId}:${shareId}`
          )
      }
    );
  }

  // Anonymous reads of encrypted projects' share links (ADR-024 slice
  // 5-10): the token is the whole authorization, as above, and the route
  // serves only a signed share-snapshot envelope with what a visitor checks
  // it with, never a plaintext project. It needs the deployment-wide
  // E2EE_PROJECTS_ENABLED flag and sharing rollout (an anonymous caller has
  // no email for the canaries); everything else is one opaque 404.
  //
  // Its content blobs (slice 5-11) are served the same way, only those the
  // link's current snapshot names. Both are rate limited per client address
  // once the deployment serves them, like the other public routes; while
  // the flags are off they answer the opaque 404 without touching the
  // limiter's table.
  const encryptedSharedBlob =
    request.method === 'GET' && isEncryptedSharedBlobPath(pathname);
  if (
    encryptedSharedBlob ||
    (request.method === 'GET' && isEncryptedSharedSnapshotPath(pathname))
  ) {
    const open =
      isCloudflareFeatureEnabled(env, 'E2EE_PROJECTS_ENABLED') &&
      projectCollaborationRollout(env).sharingEnabled;
    const limited = open && env.ENVIRONMENT !== 'development';
    if (limited && !encryptedSharedBlob) {
      await enforceApiRateLimit(
        env,
        await publicRequestBucket(request, env, 'e2ee-share'),
        ENCRYPTED_SHARED_SNAPSHOT_RATE_LIMIT
      );
    }
    // A blob counts within a load of its link, or else per address (#923).
    const address = limited
      ? await publicRequestBucket(request, env, 'e2ee-share-blob')
      : null;
    const perAddress = () =>
      enforceApiRateLimit(env, address!, ENCRYPTED_SHARED_BLOB_RATE_LIMIT);
    // A load over its budget is marked so later requests skip the snapshot
    // read that sizes it (#935 review): they go to the address's budget.
    const spentMark = (linkKey: string) => `${address}:${linkKey}:spent`;
    const blobGuard: SharedBlobGuard | null = address
      ? {
          unbudgeted: perAddress,
          blobAvailable: async (blobKey) =>
            assertApiRateLimitAvailable(
              env,
              `${address}:blob:${blobKey}`,
              ENCRYPTED_SHARED_BLOB_REPETITION_RATE_LIMIT
            ),
          blob: async (blobKey) =>
            enforceApiRateLimit(
              env,
              `${address}:blob:${blobKey}`,
              ENCRYPTED_SHARED_BLOB_REPETITION_RATE_LIMIT
            ),
          spent: async (linkKey) => {
            if (!(await isApiRateLimitSpent(env, spentMark(linkKey)))) {
              return false;
            }
            await perAddress();
            return true;
          },
          snapshotRead: async () =>
            enforceApiRateLimit(
              env,
              await publicRequestBucket(
                request,
                env,
                'e2ee-share-blob-snapshot'
              ),
              ENCRYPTED_SHARED_BLOB_SNAPSHOT_READ_RATE_LIMIT
            ),
          load: async (linkKey, blobs) => {
            try {
              await enforceApiRateLimit(
                env,
                `${address}:${linkKey}`,
                blobs * ENCRYPTED_SHARED_LOAD_BLOB_FACTOR +
                  ENCRYPTED_SHARED_LOAD_BLOB_SLACK
              );
            } catch (error) {
              if (!(error instanceof HttpError) || error.status !== 429) {
                throw error;
              }
              await markApiRateLimitSpent(env, spentMark(linkKey));
              await perAddress();
            }
          }
        }
      : null;
    return encryptedSharedBlob
      ? handleEncryptedSharedBlob(
          pathname,
          env.DB,
          projectBucket(env),
          blobBucket(env),
          open,
          blobGuard
        )
      : handleEncryptedSharedSnapshot(
          pathname,
          env.DB,
          projectBucket(env),
          open
        );
  }

  const collaborationMatch = PROJECT_COLLABORATION_ROUTE.exec(pathname);
  const workspaceSessionsMatch = WORKSPACE_SESSIONS_ROUTE.exec(pathname);
  const measurementsMatch = PROJECT_MEASUREMENTS_ROUTE.exec(pathname);
  const collaborationTicketMatch =
    PROJECT_COLLABORATION_TICKET_ROUTE.exec(pathname);
  const sharingMatch = PROJECT_SHARING_ROUTE.exec(pathname);
  const invitationsMatch = PROJECT_INVITATIONS_ROUTE.exec(pathname);
  const invitationMatch = PROJECT_INVITATION_ROUTE.exec(pathname);
  const memberMatch = PROJECT_MEMBER_ROUTE.exec(pathname);
  const shareLinksMatch = PROJECT_SHARE_LINKS_ROUTE.exec(pathname);
  const shareLinkMatch = PROJECT_SHARE_LINK_ROUTE.exec(pathname);
  const isSharingRoute =
    Boolean(
      sharingMatch ||
      invitationsMatch ||
      invitationMatch ||
      memberMatch ||
      shareLinksMatch ||
      shareLinkMatch
    ) || pathname === INVITATION_ACCEPT_ROUTE;
  if (
    (request.method === 'GET' || request.method === 'POST') &&
    (collaborationMatch || collaborationTicketMatch) &&
    !env.PROJECT_ROOM
  ) {
    // The beta deployment omits collaboration bindings pending a product decision.
    return json(
      {
        error: 'Collaboration is disabled for this deployment.',
        code: 'FEATURE_DISABLED'
      },
      501
    );
  }

  if (
    request.method === 'GET' &&
    collaborationMatch &&
    url.searchParams.has('ticket')
  ) {
    const ticketValues = url.searchParams.getAll('ticket');
    if (
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
      ticketValues.length !== 1 ||
      !/^[A-Za-z0-9_-]{43}$/.test(ticketValues[0] ?? '') ||
      !/^proj_[A-Za-z0-9_-]{1,120}$/.test(collaborationMatch[1] ?? '')
    ) {
      return new Response('Collaboration ticket is invalid or expired.', {
        status: 401
      });
    }
    const projectId = collaborationMatch[1]!;
    if (env.ENVIRONMENT !== 'development') {
      await enforceApiRateLimit(
        env,
        await publicRequestBucket(request, env, 'socket'),
        60
      );
      // An encrypted project's room opens only while E2EE_PROJECTS_ENABLED
      // is on (ADR-024 slice 4-9); the ticket names the format it was
      // issued for, and the room checks the account's access again.
      const plaintextOnly = (await isProjectStorageFormatReady(env.DB))
        ? isCloudflareFeatureEnabled(env, 'E2EE_PROJECTS_ENABLED')
          ? ' AND storage_format IN (1, 2)'
          : ' AND storage_format = 1'
        : '';
      const exists = await env
        .DB!.prepare(
          `SELECT id FROM projects WHERE id = ? AND status != 'deleted'${plaintextOnly}`
        )
        .bind(projectId)
        .first<{ id: string }>();
      if (!exists)
        return new Response('Collaboration ticket is invalid or expired.', {
          status: 401
        });
    }
    const roomUrl = new URL('https://project-room.internal/');
    roomUrl.searchParams.set('projectId', projectId);
    roomUrl.searchParams.set('ticket', ticketValues[0]!);
    const headers = new Headers(request.headers);
    headers.delete('authorization');
    headers.delete('cookie');
    // Namespace-wide, not a hand-maintained list: the room trusts every
    // x-openzcad-* header it receives, so an addition to that namespace must
    // never require remembering to extend a delete list here.
    for (const name of [...headers.keys()]) {
      if (name.toLowerCase().startsWith('x-openzcad-')) {
        headers.delete(name);
      }
    }
    return env
      .PROJECT_ROOM!.getByName(projectId)
      .fetch(new Request(roomUrl, { method: 'GET', headers }));
  }

  const requiresArtifactStorage =
    (request.method === 'POST' && pathname === '/api/uploads') ||
    (request.method === 'PUT' && UPLOAD_CONTENT_ROUTE.test(pathname)) ||
    (request.method === 'POST' && UPLOAD_MULTIPART_ROUTE.test(pathname)) ||
    (request.method === 'DELETE' && UPLOAD_MULTIPART_ROUTE.test(pathname)) ||
    (request.method === 'POST' &&
      UPLOAD_MULTIPART_COMPLETE_ROUTE.test(pathname)) ||
    (request.method === 'PUT' && UPLOAD_PART_ROUTE.test(pathname)) ||
    (request.method === 'POST' &&
      (ARTIFACT_DISCARD_ROUTE.test(pathname) ||
        pathname === '/api/artifacts/finalize' ||
        pathname === '/api/imports/finalize')) ||
    (request.method === 'GET' &&
      (PROJECT_ARTIFACTS_ROUTE.test(pathname) ||
        ARTIFACT_ROUTE.test(pathname) ||
        ARTIFACT_DOWNLOAD_ROUTE.test(pathname)));
  if (requiresArtifactStorage && !env.ARTIFACTS) {
    // The beta deployment omits object storage pending a product decision.
    return json(
      {
        error: 'Artifact storage is disabled for this deployment.',
        code: 'FEATURE_DISABLED'
      },
      501
    );
  }
  if (
    requiresArtifactStorage &&
    request.method !== 'GET' &&
    env.DB &&
    !(await artifactUploadIsReady(env))
  ) {
    return json(
      { error: 'Artifact upload storage is temporarily unavailable.' },
      503
    );
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    assertSameOrigin(request);
  }

  const projectStorageBucket = env.PROJECT_STORAGE ?? env.ARTIFACTS;
  const requiresProjectStorage =
    pathname === '/api/account/storage' ||
    pathname === '/api/projects' ||
    pathname.startsWith('/api/projects/');
  if (
    requiresProjectStorage &&
    env.DB &&
    !(projectStorageBucket
      ? await projectStorageIsReady(env, projectStorageBucket)
      : await d1ProjectStorageIsReady(env))
  ) {
    return json(
      {
        error:
          'Cloud project storage is temporarily unavailable. Projects remain saved on this device.',
        code: 'PROJECT_STORAGE_UNAVAILABLE'
      },
      503
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/qa-turnstile') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'qa-turnstile',
      'AUTH_REQUEST_LIMITER'
    );
    const cookie = await provisionQaTurnstileCookie(request, env);
    return new Response(null, {
      status: 204,
      headers: { 'set-cookie': cookie, 'cache-control': 'no-store' }
    });
  }

  if (request.method === 'POST' && pathname === '/api/print-orders') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'print-order',
      'DESKTOP_START_LIMITER'
    );
    return json(await createPrintOrder(request, env), 201, {
      'cache-control': 'no-store'
    });
  }

  if (request.method === 'POST' && pathname === '/api/auth/email/start') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'email-start',
      'DESKTOP_START_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    return json(
      await startEmailLogin(
        request,
        {
          email: input.email,
          turnstileToken: input.turnstileToken
        },
        env
      ),
      202
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/start') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'desktop-start',
      'DESKTOP_START_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    return json(
      await startDesktopAuthorization(
        request,
        {
          clientId: input.clientId,
          state: input.state,
          codeChallenge: input.codeChallenge,
          approval: input.approval,
          appAttest: input.appAttest
        },
        env
      ),
      201
    );
  }

  // The iPhone and iPad app's App Attest (see `IOS_CLIENT_ID` in auth.ts):
  // a one-time challenge, then a key attestation (once per key) or the
  // assertion an `openzcad-ios` start carries.
  if (
    request.method === 'POST' &&
    pathname === '/api/auth/desktop/attest/challenge'
  ) {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'ios-attest-challenge',
      'DESKTOP_START_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    return json(
      await createIosAppAttestChallenge(
        request,
        { clientId: input.clientId },
        env
      ),
      201
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/attest') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'ios-attest-register',
      'DESKTOP_START_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_APP_ATTESTATION_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    return json(
      await registerIosAppAttestKey(
        {
          clientId: input.clientId,
          keyId: input.keyId,
          challenge: input.challenge,
          attestation: input.attestation
        },
        env
      ),
      201
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/approve') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'desktop-approve',
      'AUTH_REQUEST_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    const session = await authenticateBrowserSession(request, env);
    await enforceAccountWriteRateLimit(env, session.userId);
    return json(
      await approveDesktopAuthorization(
        { attemptId: input.attemptId, userCode: input.userCode },
        session,
        env
      )
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/exchange') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'desktop-exchange',
      'DESKTOP_EXCHANGE_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    const exchanged = await exchangeDesktopAuthorization(
      {
        attemptId: input.attemptId,
        clientId: input.clientId,
        state: input.state,
        verifier: input.verifier,
        proof: input.proof
      },
      env
    );
    return json(exchanged, exchanged.status === 'pending' ? 202 : 200);
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/refresh') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'desktop-refresh',
      'AUTH_REQUEST_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    return json(
      await refreshDesktopAuthorization(
        {
          clientId: input.clientId,
          refreshToken: input.refreshToken
        },
        env
      )
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/desktop/logout') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'auth-logout',
      'AUTH_REQUEST_LIMITER'
    );
    await destroyDesktopAuthorization(request, env);
    return json({ ok: true });
  }

  if (request.method === 'POST' && pathname === '/api/auth/email/verify') {
    await enforcePublicRequestRateLimit(
      request,
      env,
      'auth-verify',
      'AUTH_REQUEST_LIMITER'
    );
    const payload = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    const input =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    const authenticated = await verifyEmailLogin(
      {
        challengeId: input.challengeId,
        code: input.code
      },
      env
    );
    return json(
      {
        ...authenticated.session,
        entitlements: accountEntitlements(env, authenticated.session.email)
      },
      200,
      [
        ['set-cookie', authenticated.cookie],
        ['set-cookie', authenticated.knownDeviceCookie]
      ]
    );
  }

  if (request.method === 'POST' && pathname === '/api/auth/logout') {
    let cookie = clearSessionCookie();
    try {
      await enforcePublicRequestRateLimit(
        request,
        env,
        'auth-logout',
        'AUTH_REQUEST_LIMITER'
      );
      cookie = await destroyEmailSession(request, env);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 429) throw error;
      // A shared address can exhaust server-side revocation. The browser
      // still signs out locally and drops the credential and account state.
    }
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }

  if (request.method === 'GET' && pathname === '/api/assistant/status') {
    try {
      const identity = await identifyAssistantIdentity(request, env);
      // An anonymous caller has no stored settings or credential, so its
      // status is the deployment default, answered without D1. An account's
      // status read counts like its other reads.
      if (identity.anonymous) return json(anonymousAssistantStatus(env));
      await enforceAccountReadRateLimit(env, identity.userId);
      const settings = await getAppSettings(
        identity.userId,
        env,
        identity.email
      );
      // The month's credits apply to the deployment's assistant only: a
      // personal key pays for itself.
      const funded =
        settings.effectiveAssistant.source === 'deployment' &&
        env.ENVIRONMENT !== 'development';
      const credential =
        funded && env.AUTH_MODE === 'email-code'
          ? await sessionWriteCredential(request)
          : null;
      const budgetAuthorization =
        env.AUTH_MODE === 'email-code'
          ? credential
            ? liveCredentialSql(
                credential,
                identity.userId,
                iosAppAttestPolicy(env)
              )
            : { sql: '0', binds: [] }
          : { sql: '1', binds: [] };
      const credits =
        funded &&
        env.DB &&
        settings.effectiveAssistant.configured &&
        (await creditStorageReady(env.DB))
          ? await restoreAssistantBudget(
              env.DB,
              identity.userId,
              env.AI_IDENTITY_PEPPER ?? '',
              budgetAuthorization
            )
              .then(() =>
                readAssistantCredits(
                  env.DB!,
                  identity.userId,
                  creditAllowance(env, identity.email)
                )
              )
              .catch(() => undefined)
          : undefined;
      return json({
        ...settings.effectiveAssistant,
        configured:
          settings.effectiveAssistant.configured &&
          (!funded || Boolean(credits)),
        credential: settings.credential,
        ...(credits ? { credits } : {})
      });
    } catch (error) {
      if (error instanceof AuthenticationError && error.failure === 'missing') {
        return json({
          ...getAssistantStatus(env),
          configured: false,
          source: 'deployment'
        });
      }
      throw error;
    }
  }

  const consentedAssistant = pathname === CONSENTED_ASSISTANT_PROPOSAL_PATH;
  if (
    request.method === 'POST' &&
    (pathname === '/api/assistant/proposals' || consentedAssistant)
  ) {
    const identity = await identifyAssistantIdentity(request, env);
    if (identity.anonymous) {
      // The deployment's assistant serves only signed-in accounts outside
      // development, so refuse an anonymous caller before reading its body
      // or touching D1, with the answer it would otherwise reach last.
      if (!deploymentAssistantAllowed(undefined, env)) {
        return assistantNotConfigured();
      }
      await enforcePublicRequestRateLimit(
        request,
        env,
        'assistant',
        'ANONYMOUS_ASSISTANT_LIMITER'
      );
    }
    const userId = identity.userId;
    if (!identity.anonymous) await enforceAccountWriteRateLimit(env, userId);
    if (activeAssistantProposals.has(userId)) {
      return json(
        {
          error:
            'Too many modeling assistant requests are already in progress.',
          code: 'AI_CONCURRENCY_LIMITED',
          retryAfterSeconds: 1
        },
        429,
        { 'retry-after': '1' }
      );
    }
    activeAssistantProposals.add(userId);
    let admitting = true;
    const releaseAdmission = () => {
      if (!admitting) return;
      admitting = false;
      activeAssistantProposals.delete(userId);
    };
    try {
      await assertAccountNotErasing(env.DB, userId);
      const { expectedConsent, ...payload } = parseAssistantProposalRequest(
        await readJsonBody(
          request,
          MAX_ASSISTANT_PROPOSAL_BODY_BYTES,
          false,
          ASSISTANT_UPLOAD_MIN_BYTES_PER_SECOND
        )
      );
      const query = new URL(request.url).searchParams;
      const { retryOf, retryReason, feedbackAppended } =
        parseAssistantRetryBinding(query, payload.retryAttempt);
      const intendedRoute = parseAssistantIntendedRoute(query);
      const consent = await assertAssistantProjectAllowed(
        env,
        identity,
        payload.digest.projectId
      );
      if (
        consentedAssistant !== (consent !== null) ||
        expectedConsent !==
          (consent ? assistantConsentVersion(consent) : undefined)
      ) {
        throw new SharingRequestError(
          409,
          ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
          'Assistant consent changed for this project. Check your consent before trying again.'
        );
      }
      const assistant = await resolveUserAssistant(userId, env, identity.email);
      // The Worker decides the route, from the account's saved settings, and
      // the client states the one it means (review round 6): a tab whose copy
      // of the settings is out of date (another tab switched the account to
      // or from a personal key) is refused here, before any charge or
      // dispatch, rather than reaching a provider its own gate never asked
      // about. A request that states none, from an older client, is held to
      // the built-in AI's opt-in below wherever the settings send it there.
      if (
        intendedRoute !== undefined &&
        intendedRoute !==
          (assistant.effective.source === 'personal' ? 'personal' : 'builtin')
      ) {
        return json(
          {
            error:
              'Your AI assistant settings changed in another tab or on another device. Check them before sending again. Nothing was sent to the provider.',
            code: ASSISTANT_ROUTE_MISMATCH_CODE
          },
          409
        );
      }
      if (!assistant.effective.configured) {
        return assistantNotConfigured();
      }
      // The account's one-time opt-in to the built-in assistant: a request
      // sends project data off the device, so nothing goes to the provider
      // until the account has said yes, and none after it said no. This is
      // the server's gate, not only the panel's question.
      const deploymentFunded = assistant.effective.source === 'deployment';
      const accountConsent = deploymentFunded
        ? await readAssistantDataConsent(env.DB, userId)
        : undefined;
      if (deploymentFunded && accountConsent?.consent !== 'allowed') {
        return assistantDataConsentRequired();
      }
      // An encrypted project's consent names who receives the data: another
      // key source, provider or model needs the user's consent again.
      if (
        consent !== null &&
        consent.route !== assistantConsentRoute(assistant.effective)
      ) {
        throw new SharingRequestError(
          409,
          ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
          'The assistant provider or data policy changed. Try again to review it. If this persists, reload OpenZCAD. Nothing was sent to the provider.'
        );
      }
      const providerIdentity = await assistantProviderIdentity(userId, env);
      const maxOutputTokens =
        assistant.runtime?.maxOutputTokens ?? maxOutputTokensFor(env);
      // The deployment's zero-data-retention route serves every account
      // tier: Free and Premium differ only in their allowances. A route the
      // deployment cannot honor exactly refuses instead of falling back to
      // one that may retain or train on the request.
      let zdr: ZdrAssistantRoute | undefined;
      if (deploymentFunded && !assistant.runtime) {
        try {
          zdr = zdrAssistantRoute(env);
        } catch {
          return assistantNotConfigured();
        }
      }
      // The one free retry names the attempt it retries (`retryOf`, by the
      // request id that attempt's response carried); the ledger binds it once,
      // and only to the same request, by what the Worker hashes here.
      const requestId = crypto.randomUUID();
      // Failure text is read off the prompt only where the browser says it
      // appended some (`retryFeedback=appended`), and never on an encrypted
      // project's retry, which resends the request as it was. An unmarked
      // retry is hashed and sent whole, so an unchanged resend still matches
      // its first attempt however its prompt ends.
      const readsRetryFeedback = feedbackAppended === true && consent === null;
      // What a retry appended about the failure is the caller's own text,
      // which can hold a model-generated name. On a marked retry it is taken
      // off the prompt, whatever pays for the request (the ledger, a personal
      // key or neither), and passed on bounded and quoted as untrusted error
      // text. Every other prompt goes as the user wrote it, even one that
      // ends like a retry's.
      const prompt = readsRetryFeedback
        ? retryBasePrompt(payload.prompt)
        : payload.prompt;
      const retryFeedback = readsRetryFeedback
        ? retryFeedbackFrom(payload.prompt)
        : undefined;
      // The current consent binds the route and whether it may train.
      const proposal = {
        ...payload,
        prompt,
        ...(retryFeedback ? { retryFeedback } : {}),
        encryptedProject: consent !== null
      };
      // An encrypted project's consent names one model.
      const useFallback =
        payload.retryAttempt === 1 &&
        retryReason === 'provider' &&
        consent === null;
      let reservedCostMicroUsd = 0;
      if (
        deploymentFunded &&
        env.ENVIRONMENT !== 'development' &&
        creditAllowance(env, identity.email).costCeilingMicroUsd !== undefined
      ) {
        try {
          if (zdr) {
            reservedCostMicroUsd = zdrCostReservation(
              env,
              zdr,
              proposal,
              maxOutputTokens,
              useFallback
            );
          } else if (!deploymentAssistantPriceIsZero(env)) {
            return assistantNotConfigured();
          }
        } catch {
          return assistantNotConfigured();
        }
      }
      const fingerprint =
        deploymentFunded && env.ENVIRONMENT !== 'development'
          ? await assistantMessageFingerprint(payload, {
              secret: env.AI_IDENTITY_PEPPER ?? '',
              retry: readsRetryFeedback
            })
          : undefined;
      const legacyFingerprint =
        fingerprint && retryOf
          ? await assistantMessageFingerprint(payload, {
              secret: env.AI_IDENTITY_PEPPER ?? '',
              retry: readsRetryFeedback,
              legacy: true
            })
          : undefined;
      const permit = await acquireAssistantPermit(request, userId, env, {
        cost: assistantQuotaCost(payload.attachments.length, maxOutputTokens),
        leaseMs: assistant.runtime?.timeoutMs ?? timeoutFor(env),
        deploymentFunded,
        email: identity.email,
        ...(fingerprint
          ? {
              credits: {
                requestId,
                cost: assistantCreditCost(payload.attachments.length),
                fingerprint,
                ...(legacyFingerprint ? { legacyFingerprint } : {}),
                reservedCostMicroUsd,
                ...(retryOf ? { retryOf } : {})
              }
            }
          : {})
      });
      if (!permit.allowed) {
        return permit.response;
      }
      releaseAdmission();
      const charge = permit.charge;
      const settle = (
        outcome: AssistantAttemptOutcome,
        usage?: AssistantUsage
      ): Promise<void> => {
        if (zdr && outcome === 'completed' && !usage) {
          // The ledger keeps the reserved cost if usage is unavailable.
          console.warn('AI zero-data-retention reply reported no usage.', {
            requestId
          });
        }
        return charge && env.DB
          ? settleAssistantAttempt(env.DB, {
              userId,
              chargeRequestId: charge.requestId,
              spendPeriod: charge.spendPeriod,
              isRetry: charge.isRetry,
              outcome,
              reservedCostMicroUsd: charge.reservedCostMicroUsd,
              ...(usage
                ? { costMicroUsd: attemptCostMicroUsd(usage, zdr) }
                : {})
            })
          : Promise.resolve();
      };
      const settlement: AssistantStreamSettlement = {};
      const consentChanged = new SharingRequestError(
        409,
        ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
        'Assistant consent changed for this project. Check your consent before trying again.'
      );
      const accountConsentChanged = new Error(
        'Built-in assistant consent changed.'
      );
      const dispatchCredential =
        env.AUTH_MODE === 'email-code'
          ? await sessionWriteCredential(request)
          : null;
      const dispatchAuthority =
        env.AUTH_MODE === 'email-code'
          ? dispatchCredential
            ? liveCredentialSql(
                dispatchCredential,
                userId,
                iosAppAttestPolicy(env)
              )
            : { sql: '0', binds: [] }
          : null;
      const dispatch = async (start: () => Promise<Response>) => {
        try {
          if (deploymentFunded || consent) {
            const db = env.DB!;
            const project = consent
              ? liveAssistantConsentRead(db, userId, payload.digest.projectId)
              : undefined;
            const latest = deploymentFunded
              ? await readAssistantDispatchConsent(db, userId, project)
              : {
                  project: await project!.first<AssistantConsentVersion>(),
                  allowedRevision: undefined
                };
            if (
              deploymentFunded &&
              latest.allowedRevision !== accountConsent!.revision
            ) {
              throw accountConsentChanged;
            }
            const currentProject = latest.project as
              AssistantConsentVersion | undefined;
            if (
              consent &&
              (!currentProject ||
                assistantConsentVersion(currentProject) !== expectedConsent)
            ) {
              throw consentChanged;
            }
          }
          if (!(await sessionStillLive(env.DB!, dispatchAuthority)))
            throw sessionEnded();
        } catch (error) {
          throw new AssistantDispatchRefused(error);
        }
        return start();
      };
      let response: Response;
      try {
        response = await streamAssistantProposal(
          proposal,
          env,
          assistantSafetyIdentifier(providerIdentity, payload.retryAttempt),
          withRequestCustomInstructions(assistant.runtime, payload),
          {
            requestId,
            ...(zdr ? { zdr } : {}),
            useFallback,
            settlement,
            dispatch
          }
        );
      } catch (error) {
        // Refused before anything reached the provider: nothing to retry.
        await settle('config_error');
        await permit.release();
        if (error === accountConsentChanged)
          return assistantDataConsentRequired();
        throw error;
      }
      const chargeLabel = charge
        ? charge.isRetry
          ? ('retry' as const)
          : ('charged' as const)
        : undefined;
      if (chargeLabel) {
        response.headers.set('x-openzcad-credits', chargeLabel);
      }
      if (!response.ok || !response.body) {
        await settle(await failedResponseOutcome(response), settlement.usage);
        await permit.release();
        return withAttemptMetadata(response, requestId, chargeLabel);
      }
      return permit.track(
        await withAttemptMetadata(response, requestId, chargeLabel),
        charge
          ? () => settle(settlement.outcome ?? 'cancelled', settlement.usage)
          : undefined
      );
    } finally {
      releaseAdmission();
    }
  }

  if (
    request.method === 'POST' &&
    pathname === '/api/assistant/credits/refunds'
  ) {
    const session = await authenticateRequest(request, env);
    await enforceAccountWriteRateLimit(env, session.userId);
    await assertAccountNotErasing(env.DB, session.userId);
    const body = await readJsonBody(request, 1024);
    const requestId =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>).requestId
        : undefined;
    if (typeof requestId !== 'string' || !UUID_PATTERN.test(requestId)) {
      return json(
        { error: '"requestId" must be a request id.', code: 'BAD_REQUEST' },
        400
      );
    }
    if (!env.DB || !(await creditStorageReady(env.DB))) {
      return json(
        {
          error: 'Assistant credits are not available on this deployment.',
          code: 'AI_CREDITS_UNAVAILABLE'
        },
        503
      );
    }
    const result = await refundAssistantCredits(
      env.DB,
      session.userId,
      requestId,
      creditAllowance(env, session.email)
    );
    return json({
      refunded: result.refunded,
      reason: result.reason,
      credits: result.balance
    });
  }

  const session = await authenticateRequest(request, env);
  const userId = session.userId;
  // The session read is exempt: `authenticateRequest` above already did its
  // only D1 work, and refusing it made a busy signed-in page look signed out.
  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    pathname !== '/api/session'
  ) {
    await enforceAccountReadRateLimit(env, userId);
  }
  if (request.method === 'GET' && agentRelayMatch?.[2] === 'tab') {
    // A WebSocket upgrade carries the session cookie but skips the
    // mutation-only origin check: refuse another site's page here.
    assertSameOrigin(request);
    await assertAccountNotErasing(env.DB, userId);
    return claimAgentRelaySlot(request, env, agentRelayMatch[1]!, session);
  }
  if (pathname.startsWith('/api/e2ee/')) {
    try {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        await enforceAccountWriteRateLimit(env, userId);
        await assertAccountNotErasing(env.DB, userId);
        // Encrypted writes never refresh the owner's stored limits, which
        // their quota triggers read; bring every account's up to date.
        await syncStoredAccountLimits(env, env.DB);
      }
      const response = await handleE2eeRequest(
        request,
        env,
        session,
        isE2eeKeysEnabled(env, session.email),
        isE2eeProjectsEnabled(env, session.email),
        encryptedInvitationHost(env, session),
        isE2eeMigrationEnabled(env, session.email),
        isE2eeReverseEnabled(env, session.email),
        // Slice 7-3: as for plaintext writes, the global flags decide.
        isCloudflareFeatureEnabled(env, 'E2EE_MIGRATION_ENABLED') &&
          isCloudflareFeatureEnabled(env, 'E2EE_REVERSE_ENABLED'),
        isE2eeDefaultOn(env, session.email),
        isCloudflareFeatureEnabled(env, 'E2EE_PLAINTEXT_FROZEN'),
        isE2eePqSwitchEnabled(env, session.email)
      );
      // A Commit or an account write the project's room should hear about.
      await notifyEncryptedRoom(env, request, response);
      return response;
    } finally {
      // Authentication may have admitted a development write before a
      // rate-limit/fence refusal; release it even without route dispatch.
      await releaseDevelopmentE2eeWrite(session);
    }
  }
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
    pathname !== '/api/assistant'
  ) {
    await enforceAccountWriteRateLimit(env, userId);
  }
  if (pathname === '/api/glimpse/account-consent') {
    await assertAccountNotErasing(env.DB, userId);
    return accountConsent(
      request,
      env,
      userId,
      request.method === 'GET'
        ? null
        : await admittedSession(request, session, env)
    );
  }
  const collaborationRollout = projectCollaborationRollout(env, session.email);
  const rolloutEnv = envForCollaborationRollout(env, collaborationRollout);
  const persistence = createPersistenceService(rolloutEnv);
  // The live form of the route's access check, for the final statement of a
  // write the caller can pace (see `projectLiveAccessSql`).
  // `plaintext` also requires the project still be stored in plaintext; it
  // names the storage-format column, so only once migration 0031 is in.
  const liveProjectAccess = (
    projectId: string,
    need: ProjectLiveAccessNeed,
    plaintext = false
  ) =>
    projectLiveAccessExistsSql(rolloutEnv, projectId, userId, need, {
      plaintext
    });
  // A project write's final statement also requires the session that
  // admitted it (`admittedSession`): signing out, revoking the desktop
  // token or deleting the profile while the body is paced stops the write,
  // and the write answers 401 as a request begun then would.
  const sessionGuardedWrite = async <T>(
    write: (sessionGuard: ProjectWriteOptions['sessionGuard']) => Promise<T>
  ): Promise<T> => {
    const liveSession = await admittedSession(request, session, env);
    try {
      return await write(sessionWriteGuard(liveSession));
    } catch (error) {
      if (
        error instanceof WriteSessionEndedError ||
        (liveSession && !(await sessionStillLive(env.DB!, liveSession)))
      )
        throw sessionEnded();
      throw error;
    }
  };
  const requiresActorSharingPreference =
    (request.method === 'POST' && Boolean(invitationsMatch)) ||
    (request.method === 'POST' && Boolean(shareLinksMatch)) ||
    (request.method === 'PATCH' && Boolean(memberMatch));

  if (
    requiresActorSharingPreference &&
    !(await isProjectSharingPreferenceEnabled(userId, env))
  ) {
    return json(
      {
        error: 'Project sharing is disabled for this account.',
        code: 'FEATURE_DISABLED'
      },
      403
    );
  }

  const isAccountDeletionRoute =
    pathname === '/api/account/deletion-preview' ||
    pathname === '/api/account/delete-data';
  if (
    !isAccountDeletionRoute &&
    !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
  ) {
    await assertAccountNotErasing(env.DB, userId);
  }
  if (
    (request.method === 'GET' || request.method === 'POST') &&
    collaborationMatch
  ) {
    assertSameOrigin(request);
  }

  if (request.method === 'GET' && pathname === '/api/session') {
    return json({
      ...session,
      entitlements: accountEntitlements(env, session.email)
    });
  }

  if (request.method === 'GET' && pathname === '/api/collaboration/config') {
    return json(collaborationRollout);
  }

  if (isSharingRoute && !collaborationRollout.sharingEnabled) {
    return json(
      {
        error: 'Project sharing is disabled for this account.',
        code: 'FEATURE_DISABLED'
      },
      501
    );
  }
  if (
    (collaborationMatch || collaborationTicketMatch) &&
    !collaborationRollout.sharingEnabled &&
    !collaborationRollout.personalSyncEnabled
  ) {
    return json(
      {
        error: 'Collaboration is disabled for this account.',
        code: 'FEATURE_DISABLED'
      },
      501
    );
  }
  if (
    measurementsMatch &&
    (!collaborationRollout.personalSyncEnabled ||
      !(await projectMeasurementStorageIsReady(env)))
  ) {
    return json(
      {
        error:
          'Cloud measurement sync is unavailable. Measurements remain saved on this device.',
        code: 'MEASUREMENT_SYNC_UNAVAILABLE'
      },
      503
    );
  }

  // ADR-024 slice 7-3: a save state or the head of an encrypted project
  // its owner is turning back into plaintext, written under the decrypt
  // lease beside the ciphertext. Null for every other request (and while
  // the reverse path is closed), which meets the gate below as before.
  const reverseOpen = isE2eeReverseEnabled(env, session.email);
  const stagingProjectId = reverseOpen
    ? decryptStagingRouteProject(request.method, pathname)
    : null;
  const decryptStaging = stagingProjectId
    ? await decryptStagingFor(
        env.DB,
        request,
        userId,
        stagingProjectId,
        reverseOpen
      )
    : null;

  // ADR-024 Phase 4: every /api/projects/:id route meets the storage-format
  // gate before its handler parses a body or reads anything.
  if (!decryptStaging) {
    await assertProjectRouteFormat(
      env.DB,
      persistence,
      userId,
      request.method,
      pathname,
      isE2eeProjectsEnabled(env, session.email),
      // ADR-024 slice 7-1: every caller of a staged project (members too)
      // meets the refusal, so the global flag decides, not the account's.
      isCloudflareFeatureEnabled(env, 'E2EE_MIGRATION_ENABLED')
    );
  }

  await assertPlaintextRouteWritable(
    env,
    persistence,
    userId,
    request.method,
    pathname
  );

  const projectVersionMatch = PROJECT_VERSION_ROUTE.exec(pathname);
  if (request.method === 'GET' && projectVersionMatch) {
    // Reading the document still goes through its format-specific route.
    const documentVersion = await persistence.getProjectVersion(
      userId,
      projectVersionMatch[1]!
    );
    return json({ documentVersion });
  }

  if (request.method === 'GET' && pathname === '/api/settings') {
    return json(await getAppSettings(userId, env, session.email));
  }

  if (request.method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(request);
    const payload = parseUpdateAppSettingsRequest(
      body,
      env.ENVIRONMENT,
      env.AI_ALLOWED_BASE_URL_HOSTS
    );
    const sealedSettings = parseSealedSettings(body);
    // ADR-024 amendment 2026-11-14: an account whose library is encrypted
    // stores only what the Worker acts on readable; the rest arrives sealed
    // under its account key, or stays as last sealed.
    const libraryEncrypted =
      isE2eeDefaultOn(env, session.email ?? undefined) ||
      (isE2eeProjectsEnabled(env, session.email ?? undefined) &&
        (await accountRequiresEncryptedLibrary(env.DB, userId)));
    const keepStoredKeymap = settingsRequestOmitsKeymap(body);
    const keepStoredRelationGlyphs = settingsRequestOmitsRelationGlyphs(body);
    const keepStoredHiddenRelationGlyphs =
      settingsRequestOmitsHiddenRelationGlyphs(body);
    const keepStoredViewportFields = settingsRequestOmittedViewportFields(body);
    const { response: updated, previous } = await updateAppSettings(
      userId,
      sealedSettings === undefined ? payload : { ...payload, sealedSettings },
      env,
      session.email,
      // A client from before remapping sends no keymap, one from before
      // relation glyphs (or their per-kind filter) no glyph preference, and
      // one from before the field of view or X-ray no value for them: keep
      // the stored ones.
      {
        keepStoredKeymap,
        keepStoredRelationGlyphs,
        keepStoredHiddenRelationGlyphs,
        keepStoredReferenceDisplayUnit:
          settingsRequestOmitsReferenceDisplayUnit(body),
        keepStoredViewportFields,
        libraryEncrypted,
        // The same rule for the write itself.
        libraryRule: isE2eeDefaultOn(env, session.email ?? undefined)
          ? { sql: '(1)', binds: [] }
          : (isE2eeProjectsEnabled(env, session.email ?? undefined) &&
              (await encryptedLibraryCondition(env.DB, userId))) || {
              sql: '(0)',
              binds: []
            },
        replacesSealedSettings: settingsRequestReplacesSealed(body),
        liveSession: await admittedSession(request, session, env),
        recordSignature: recordSignatureOf(body)
      }
    );
    // Only the switch turning off is news to the rooms. Settings save on every
    // cosmetic change, and each owned project costs a Durable Object call, so
    // re-announcing an already-off switch woke every room on a theme change.
    if (
      previous.collaboration.enabled &&
      !updated.settings.collaboration.enabled
    ) {
      await notifyOwnedRoomsCollaborationDisabled(env, userId);
    }
    return json(updated);
  }

  if (pathname === LIBRARY_FOLDERS_ROUTE) {
    if (!isCloudflareFeatureEnabled(env, 'LIBRARY_FOLDER_SYNC_ENABLED')) {
      return json(
        {
          error: 'Cloud folder sync is not enabled on this deployment.',
          code: 'LIBRARY_FOLDERS_DISABLED'
        },
        501
      );
    }
    if (!(await isLibraryFolderStorageReady(env.DB))) {
      return json(
        {
          error:
            'Cloud folder sync is unavailable. Folders remain saved on this device.',
          code: 'LIBRARY_FOLDERS_UNAVAILABLE'
        },
        503
      );
    }
    if (request.method === 'GET') {
      return json(await loadLibraryFolderSet(env.DB!, userId));
    }
    if (request.method === 'PUT') {
      const input = parseSaveLibraryFolderSetRequest(
        await readJsonBody(request, MAX_LIBRARY_FOLDER_RECORD_CHARS * 4 + 1024)
      );
      // Folder names are the owner's words: an account that encrypts new
      // projects (decision D2, slice 8-1), or already owns or shares an
      // encrypted project, stores them sealed only.
      if (
        input.format === 1 &&
        (isE2eeDefaultOn(env, session.email ?? undefined) ||
          (isE2eeProjectsEnabled(env, session.email ?? undefined) &&
            (await accountRequiresEncryptedLibrary(env.DB, userId))))
      ) {
        return json(
          {
            error:
              'This account encrypts its library. Update OpenZCAD to sync folders.',
            code: 'LIBRARY_FOLDERS_ENCRYPTION_REQUIRED'
          },
          409
        );
      }
      return json(
        await saveLibraryFolderSet(
          env.DB!,
          userId,
          input,
          undefined,
          await admittedSession(request, session, env)
        )
      );
    }
  }

  if (pathname === SHARE_LINK_NAMES_ROUTE) {
    // The owner's names for encrypted projects' share links, sealed under
    // the account key (ADR-024 amendment 2026-11-22): opaque here.
    if (!isE2eeProjectsEnabled(env, session.email ?? undefined)) {
      return json(
        {
          error: 'Encrypted projects are not available for this account yet.',
          code: 'SHARE_LINK_NAMES_DISABLED'
        },
        501
      );
    }
    if (!(await isShareLinkNameStorageReady(env.DB))) {
      return json(
        {
          error:
            'Link names cannot be saved to your account yet. They stay on this device.',
          code: 'SHARE_LINK_NAMES_UNAVAILABLE'
        },
        503
      );
    }
    if (request.method === 'GET') {
      return json(await loadShareLinkNames(env.DB!, userId));
    }
    if (request.method === 'PUT') {
      const input = parseSaveShareLinkNamesRequest(
        await readJsonBody(request, MAX_SHARE_LINK_NAMES_RECORD_CHARS + 1024)
      );
      return json(
        await saveShareLinkNames(
          env.DB!,
          userId,
          input,
          undefined,
          await admittedSession(request, session, env)
        )
      );
    }
  }

  // The built-in assistant's opt-in, its own record: only the explicit
  // "Use AI" / "Don't use AI" answer writes it, never a settings save.
  if (
    pathname === ASSISTANT_DATA_CONSENT_ROUTE &&
    (request.method === 'GET' || request.method === 'PUT')
  ) {
    // Both name the account the client shows the answer for: a tab left
    // open on an account that has since signed out is refused, never
    // shown or given this account's answer.
    const answer =
      request.method === 'PUT'
        ? parseAssistantDataConsentRequest(await readJsonBody(request))
        : null;
    const mismatch = assistantDataConsentAccountMismatch(
      userId,
      answer
        ? answer.accountId
        : new URL(request.url).searchParams.get('accountId')
    );
    if (mismatch) return mismatch;
    // The read's one-time ticket and the write that presents it are both
    // bound to the session or desktop token this request carries, which
    // erasure deletes and no later sign-in or token refresh recreates.
    const credential =
      session.mode === 'development'
        ? null
        : await sessionWriteCredential(request);
    if (session.mode !== 'development' && !credential) {
      throw new AuthenticationError();
    }
    if (!answer) {
      return json(
        await readAssistantDataConsentWithTicket(
          env.DB,
          userId,
          credential,
          iosAppAttestPolicy(env)
        )
      );
    }
    const written = await writeAssistantDataConsent(
      env.DB,
      userId,
      credential,
      iosAppAttestPolicy(env),
      answer
    );
    if (written.ok) return json(written.record);
    return written.reason === 'conflict'
      ? assistantDataConsentConflict(written.current)
      : assistantDataConsentTicketRefused();
  }

  if (pathname === '/api/settings/assistant-credential') {
    if (request.method === 'PUT') {
      const credential = parseAssistantCredential(await readJsonBody(request));
      return json(
        await saveAssistantCredential(
          userId,
          credential,
          env,
          session.email,
          await admittedSession(request, session, env)
        )
      );
    }
    if (request.method === 'DELETE') {
      return json(
        await deleteAssistantCredential(
          userId,
          env,
          session.email,
          await admittedSession(request, session, env)
        )
      );
    }
  }

  if (
    request.method === 'POST' &&
    pathname === '/api/settings/assistant/test'
  ) {
    const assistant = await resolveUserAssistant(userId, env, session.email);
    if (!assistant.runtime) {
      throw new HttpError(
        400,
        'Save and select a personal AI credential before testing it.'
      );
    }
    const liveSession = await admittedSession(request, session, env);
    try {
      const result = await testAssistantConnection(assistant.runtime, env);
      await markAssistantCredentialValidated(userId, env, liveSession);
      return json(result, 200, {
        'x-openzcad-request-id': result.requestId
      });
    } catch (error) {
      try {
        await clearAssistantCredentialValidation(userId, env, liveSession);
      } catch {
        console.error('Assistant credential validation reset failed:', {
          requestId:
            error instanceof HttpAssistantConfigurationError
              ? error.requestId
              : null
        });
      }
      throw error;
    }
  }

  if (request.method === 'GET' && pathname === '/api/account/storage') {
    return json(await persistence.getStorageUsage(userId));
  }

  if (request.method === 'GET' && pathname === '/api/account/export') {
    assertSameOrigin(request);
    await enforceApiRateLimit(env, `account-export:${userId}`, 6);
    if (
      activeAccountExports.size >= MAX_ACTIVE_ACCOUNT_EXPORTS ||
      activeAccountExports.has(userId)
    ) {
      throw new HttpError(
        429,
        'An account export is already in progress. Try again later.'
      );
    }
    activeAccountExports.add(userId);
    let released = false;
    const finish = () => {
      if (released) return;
      released = true;
      activeAccountExports.delete(userId);
    };
    try {
      return await exportAccountData(session, env, persistence, finish);
    } catch (error) {
      finish();
      throw error;
    }
  }

  if (
    request.method === 'GET' &&
    pathname === '/api/account/deletion-preview'
  ) {
    return json(
      await accountDeletionPreview(
        session,
        url.searchParams.get('scope'),
        env,
        persistence
      )
    );
  }

  if (request.method === 'POST' && pathname === '/api/account/delete-data') {
    const deleted = await deleteAccountData(
      session,
      await readJsonBody(request),
      env,
      persistence,
      await admittedErasureSession(request, session, env)
    );
    return json(
      deleted,
      200,
      deleted.signedOut
        ? { 'set-cookie': await destroyEmailSession(request, env) }
        : undefined
    );
  }

  if (request.method === 'GET' && pathname === '/api/projects') {
    // Listing is the one call every client makes on arrival, which makes it
    // the natural place to collect the bin: retention is measured in days, so
    // nothing needs a scheduled job to notice a window has closed.
    //
    // Collecting it is housekeeping, though, and must not cost the user their
    // project list. A purge that fails keeps its rows and is retried by the
    // next listing; letting it throw here answered every arrival with a 500
    // for as long as the failure lasted.
    try {
      await sessionGuardedWrite((sessionGuard) =>
        persistence.purgeExpiredProjects(userId, { sessionGuard })
      );
    } catch (error) {
      // Not a failure when the session may no longer delete anything, as
      // while its account is being erased: the listing still answers.
      if (!(error instanceof AuthenticationError))
        console.error(
          JSON.stringify({
            event: 'trash_purge_failed',
            errorName: error instanceof Error ? error.name : 'UnknownError'
          })
        );
    }
    // Each project's sharing rides along for the shelf's Shared tab.
    const listing = await withProjectSharing(
      env.DB,
      userId,
      await persistence.listProjects(userId)
    );
    // Encrypted projects' names travel as project-info envelopes (0033).
    return json(
      isE2eeProjectsEnabled(env, session.email)
        ? await withEncryptedProjectInfo(env.DB, userId, listing)
        : listing
    );
  }

  if (request.method === 'POST' && pathname === '/api/projects') {
    const guarded = await assertPlaintextCreationAllowed(env, session);
    const opened = await openProjectStorageRequest(
      await readJsonBody(request, MAX_CLOUD_PROJECT_WRITE_BYTES)
    );
    const payload = parseCreateProjectRequest(opened.body);
    // A device project saved to an account that already holds encrypted
    // projects can be a copy of one ("Keep both", recovery): it is adopted
    // encrypted, whatever the opt-in says. The refusal sends the browser to
    // the encrypted route, as it does for an opted-in account.
    if (
      payload.localProjectId !== undefined &&
      isE2eeProjectsEnabled(env, session.email ?? undefined) &&
      (await accountRequiresEncryptedLibrary(env.DB, userId))
    ) {
      throw new EncryptedProjectsRequiredError(
        'This account holds end-to-end encrypted projects, so projects saved from this device are encrypted too. Update OpenZCAD to save it.'
      );
    }
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.createProject(userId, payload, {
          storage: opened.storage,
          sessionGuard,
          ...guarded
        })
      ),
      201
    );
  }

  const now = Math.floor(Date.now() / 1000);
  if (request.method === 'GET' && sharingMatch) {
    return json(
      await persistence.listProjectSharing(userId, sharingMatch[1]!, now)
    );
  }

  if (request.method === 'POST' && invitationsMatch) {
    const payload = await readJsonBody(request);
    const invitation = parseCreateInvitation(payload);
    const role = invitation.role;
    if (role === 'editor') {
      assertEditorLeaseEligible(
        env,
        invitation.email,
        'Editor invitations require project edit lease enforcement for the invited account.'
      );
    }
    if (
      collaborationRollout.canary &&
      !isCloudflareFeatureEnabled(env, 'PROJECT_SHARING_ENABLED') &&
      !projectCollaborationRollout(env, invitation.email).canary
    ) {
      throw new SharingRequestError(
        403,
        'CANARY_RECIPIENT_REQUIRED',
        'During the collaboration canary, invitations can be sent only to allowlisted accounts.'
      );
    }
    const projectId = invitationsMatch[1]!;
    // Before the name lookup below, which would refuse an encrypted project
    // as unreadable rather than as unshareable.
    assertShareableProject(
      await persistence.requireProjectOwner(userId, projectId)
    );
    assertPlaintextSharingAllowed(env, session);
    const project = await persistence.loadProject(userId, projectId);
    if (!project) {
      throw new ProjectNotFoundError(projectId);
    }
    const emailConfig = projectInvitationEmailConfig(env);
    const created = await sessionGuardedWrite((sessionGuard) =>
      createInvitation(
        persistence,
        userId,
        projectId,
        payload,
        now,
        sessionGuard
      )
    );
    try {
      await sendProjectInvitationEmail(
        emailConfig.email,
        {
          sender: emailConfig.sender,
          publicAppOrigin: emailConfig.publicAppOrigin
        },
        {
          recipientEmail: created.invitation.email,
          inviterLabel: session.email ?? session.displayName,
          projectName: project.name,
          role: created.invitation.role,
          expiresAt: created.invitation.expiresAt,
          token: created.token
        }
      );
    } catch (error) {
      try {
        await persistence.revokeProjectInvitation(
          userId,
          projectId,
          created.invitation.invitationId,
          now
        );
      } catch {
        console.error(
          JSON.stringify({
            event: 'project_invitation_email_revoke_failed',
            invitationId: created.invitation.invitationId
          })
        );
      }
      console.error(
        JSON.stringify({
          event: 'project_invitation_email_failed',
          invitationId: created.invitation.invitationId,
          errorCode: emailDeliveryErrorCode(error)
        })
      );
      throw new SharingRequestError(
        503,
        'INVITATION_EMAIL_UNAVAILABLE',
        'Project invitation email is temporarily unavailable. Try again.'
      );
    }
    return json(created, 201);
  }

  if (request.method === 'POST' && shareLinksMatch) {
    if (isE2eeDefaultOn(env, session.email)) {
      assertShareableProject(
        await persistence.requireProjectOwner(userId, shareLinksMatch[1]!)
      );
      assertPlaintextSharingAllowed(env, session);
    }
    const payload = await readJsonBody(
      request,
      MAX_FROZEN_SHARE_DOCUMENT_BYTES + 4096
    );
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        createShareLink(
          persistence,
          userId,
          shareLinksMatch[1]!,
          payload,
          now,
          sessionGuard
        )
      ),
      201
    );
  }

  if (request.method === 'GET' && shareLinksMatch) {
    return json({
      shareLinks: await persistence.listProjectShareLinks(
        userId,
        shareLinksMatch[1]!
      )
    });
  }

  if (request.method === 'PATCH' && shareLinkMatch) {
    const body = await readJsonBody(request);
    // L08: the owner's Update of a link without history replaces its frozen
    // model. It publishes project content, so it passes the same gates as
    // creating a link.
    if (
      typeof body === 'object' &&
      body !== null &&
      'document' in body &&
      !('label' in body)
    ) {
      if (!(await isProjectSharingPreferenceEnabled(userId, env)))
        return json(
          {
            error: 'Project sharing is disabled for this account.',
            code: 'FEATURE_DISABLED'
          },
          403
        );
      if (isE2eeDefaultOn(env, session.email)) {
        assertShareableProject(
          await persistence.requireProjectOwner(userId, shareLinkMatch[1]!)
        );
        assertPlaintextSharingAllowed(env, session);
      }
      return json({
        shareLink: await sessionGuardedWrite((sessionGuard) =>
          persistence.updateProjectShareLinkSnapshot(
            userId,
            shareLinkMatch[1]!,
            shareLinkMatch[2]!,
            parseShareLinkSnapshot(body) as ProjectDocument,
            now,
            { sessionGuard }
          )
        )
      });
    }
    const { label } = parseRenameShareLink(body);
    return json({
      shareLink: await sessionGuardedWrite((sessionGuard) =>
        persistence.renameProjectShareLink(
          userId,
          shareLinkMatch[1]!,
          shareLinkMatch[2]!,
          label,
          { sessionGuard }
        )
      )
    });
  }

  if (request.method === 'DELETE' && shareLinkMatch) {
    await sessionGuardedWrite((sessionGuard) =>
      persistence.revokeProjectShareLink(
        userId,
        shareLinkMatch[1]!,
        shareLinkMatch[2]!,
        now,
        { sessionGuard }
      )
    );
    return new Response(null, { status: 204 });
  }

  if (request.method === 'DELETE' && invitationMatch) {
    await sessionGuardedWrite((sessionGuard) =>
      persistence.revokeProjectInvitation(
        userId,
        invitationMatch[1]!,
        invitationMatch[2]!,
        now,
        { sessionGuard }
      )
    );
    return new Response(null, { status: 204 });
  }

  if (request.method === 'PATCH' && memberMatch) {
    const payload = await readJsonBody(request);
    const role = parseProjectMemberRole(
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>).role
        : undefined
    );
    const memberUserId = toUserId(memberMatch[2]!);
    if (role === 'editor') {
      const sharing = await persistence.listProjectSharing(
        userId,
        memberMatch[1]!,
        now
      );
      const member = sharing.members.find(
        (candidate) => candidate.userId === memberUserId
      );
      if (member) {
        assertEditorLeaseEligible(
          env,
          member.email,
          'Editor access requires project edit lease enforcement for the member account.'
        );
      }
    }
    await sessionGuardedWrite((sessionGuard) =>
      persistence.updateProjectMemberRole(
        userId,
        memberMatch[1]!,
        memberUserId,
        role,
        now,
        { sessionGuard }
      )
    );
    await notifyProjectRoleChange(env, memberMatch[1]!, memberMatch[2]!, role);
    return json({ userId: memberMatch[2], role });
  }

  if (request.method === 'DELETE' && memberMatch) {
    await sessionGuardedWrite((sessionGuard) =>
      persistence.removeProjectMember(
        userId,
        memberMatch[1]!,
        toUserId(memberMatch[2]!),
        now,
        { sessionGuard }
      )
    );
    await notifyProjectRoleChange(env, memberMatch[1]!, memberMatch[2]!, null);
    return new Response(null, { status: 204 });
  }

  if (request.method === 'POST' && pathname === INVITATION_ACCEPT_ROUTE) {
    const body = await readJsonBody(request);
    const accepted = await sessionGuardedWrite((sessionGuard) =>
      acceptInvitation(
        persistence,
        userId,
        session.email,
        body,
        now,
        sessionGuard
      )
    );
    return json(accepted);
  }

  // Matched before the single-project routes below, which would otherwise read
  // "reorder" as a project id.
  if (request.method === 'POST' && pathname === '/api/projects/reorder') {
    const payload = parseReorderProjectsRequest(await readJsonBody(request));
    // Positions after the first are a manual order, sealed for such an account.
    if (
      payload.projectIds.length > 1 &&
      (await accountSealsShelfState(env, session))
    ) {
      return shelfStateSealedRefusal();
    }
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.reorderProjects(userId, payload, { sessionGuard })
      )
    );
  }

  if (request.method === 'POST' && pathname === '/api/projects/purge') {
    return json({
      purgedProjectIds: await sessionGuardedWrite((sessionGuard) =>
        persistence.purgeExpiredProjects(userId, { sessionGuard })
      )
    });
  }

  if (request.method === 'POST' && collaborationTicketMatch) {
    const projectId = collaborationTicketMatch[1]!;
    const access = await persistence.requireProjectRead(userId, projectId);
    const roomHeaders = await collaborationRoomHeaders(
      request,
      access,
      isE2eeProjectsEnabled(env, session.email)
    );
    if (!(await isProjectSharingPreferenceEnabled(access.ownerUserId, env))) {
      return json(
        {
          error: 'Project sharing is disabled for this account.',
          code: 'FEATURE_DISABLED'
        },
        403
      );
    }
    const headers = new Headers({
      'x-openzcad-internal-ticket-request': 'v1',
      'x-openzcad-user-id': userId,
      'x-openzcad-display-name': session.displayName,
      'x-openzcad-project-role': access.role,
      ...roomHeaders
    });
    if (session.email) {
      headers.set('x-openzcad-user-email', session.email);
    }
    const roomUrl = new URL('https://project-room.internal/');
    roomUrl.searchParams.set('projectId', projectId);
    return env
      .PROJECT_ROOM!.getByName(projectId)
      .fetch(new Request(roomUrl, { method: 'PUT', headers }));
  }

  // The sealed shelf migration's reset (ADR-024 amendment 2026-11-14): pin
  // and order back to the defaults, the archive cleared only while the row
  // is still archived, the trash never touched. It discloses nothing, so it
  // needs no library rule; only the owner's row changes.
  const shelfResetMatch = PROJECT_SHELF_RESET_ROUTE.exec(pathname);
  if (request.method === 'POST' && shelfResetMatch) {
    return json({
      project: await sessionGuardedWrite((sessionGuard) =>
        persistence.resetProjectShelfState(userId, shelfResetMatch[1]!, {
          sessionGuard
        })
      )
    });
  }

  const duplicateMatch = PROJECT_DUPLICATE_ROUTE.exec(pathname);
  if (request.method === 'POST' && duplicateMatch) {
    const guarded = await assertPlaintextCreationAllowed(env, session);
    const opened = await openProjectStorageRequest(
      await readJsonBody(request, MAX_CLOUD_PROJECT_WRITE_BYTES)
    );
    const payload = parseDuplicateProjectRequest(
      opened.body,
      duplicateMatch[1]!
    );
    const sealedShelfState = await accountSealsShelfState(env, session);
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.duplicateProject(userId, payload, {
          storage: opened.storage,
          sealedShelfState,
          sessionGuard,
          ...guarded
        })
      ),
      201
    );
  }

  if (
    (request.method === 'GET' || request.method === 'POST') &&
    collaborationMatch
  ) {
    // WebSocket upgrades are GET requests, so they do not pass through the
    // mutation-only origin check above. Require a same-origin browser handshake
    // before forwarding an authenticated session cookie to the room.
    assertSameOrigin(request);
    const projectId = collaborationMatch[1]!;
    const access = await persistence.requireProjectRead(userId, projectId);
    const roomHeaders = await collaborationRoomHeaders(
      request,
      access,
      isE2eeProjectsEnabled(env, session.email)
    );
    if (!(await isProjectSharingPreferenceEnabled(access.ownerUserId, env))) {
      return json(
        {
          error: 'Project sharing is disabled for this account.',
          code: 'FEATURE_DISABLED'
        },
        403
      );
    }
    const headers = new Headers(request.headers);
    // The room authenticates its privileged verbs purely by x-openzcad-*
    // headers, so no client-supplied value in that namespace may survive the
    // forward — not just the identity trio. Today only GET/POST reach the
    // room and the privileged headers gate other verbs, but a future
    // forwarded verb must not become an instant privilege hole because a
    // header slipped through here.
    for (const name of [...headers.keys()]) {
      if (name.toLowerCase().startsWith('x-openzcad-')) {
        headers.delete(name);
      }
    }
    headers.set('x-openzcad-user-id', userId);
    headers.set('x-openzcad-display-name', session.displayName);
    headers.set('x-openzcad-project-role', access.role);
    if (session.email) {
      headers.set('x-openzcad-user-email', session.email);
    }
    for (const [name, value] of Object.entries(roomHeaders)) {
      headers.set(name, value);
    }
    const roomUrl = new URL(request.url);
    roomUrl.searchParams.set('projectId', projectId);
    const roomRequest =
      request.method === 'POST'
        ? new Request(roomUrl, {
            method: request.method,
            headers,
            // Preserve backpressure and let the room enforce its byte limit
            // before decoding. Buffering here would defeat that boundary.
            body: request.body,
            // Node's fetch implementation requires this for streamed request
            // bodies in the Worker route tests.
            duplex: 'half'
          } as RequestInit & { duplex: 'half' })
        : new Request(roomUrl, { method: request.method, headers });
    const roomResponse = await env
      .PROJECT_ROOM!.getByName(projectId)
      .fetch(roomRequest);
    // The room found the snapshot's session ended before it stored it.
    if (request.method === 'POST' && roomResponse.status === 401)
      throw sessionEnded();
    return roomResponse;
  }

  const projectMatch = PROJECT_ROUTE.exec(pathname);
  if (
    workspaceSessionsMatch &&
    (request.method === 'GET' || request.method === 'PUT')
  ) {
    const projectId = workspaceSessionsMatch[1]!;
    assertPlaintextProject(
      await persistence.requireProjectRead(userId, projectId)
    );
    if (!env.DB)
      return json({ error: 'Workspace session storage is unavailable.' }, 503);
    if (request.method === 'GET')
      return json({
        sessions: await loadWorkspaceSessions(env.DB, userId, projectId)
      });
    const input = parseWorkspaceSession(
      await readJsonBody(request, 32_768),
      projectId
    );
    await saveWorkspaceSession(
      env.DB,
      userId,
      input,
      liveProjectAccess(
        projectId,
        'read',
        await isProjectStorageFormatReady(env.DB)
      ),
      await admittedSession(request, session, env)
    );
    return new Response(null, { status: 204 });
  }

  if (request.method === 'GET' && measurementsMatch) {
    const projectId = measurementsMatch[1]!;
    assertPlaintextProject(
      await persistence.requireProjectRead(userId, projectId)
    );
    return json(
      await loadProjectMeasurements(
        env.DB!,
        projectId,
        liveProjectAccess(
          projectId,
          'read',
          await isProjectStorageFormatReady(env.DB)
        )
      )
    );
  }

  if (request.method === 'PUT' && measurementsMatch) {
    const projectId = measurementsMatch[1]!;
    assertPlaintextProject(
      await persistence.requireProjectEdit(userId, projectId)
    );
    const input = parseSaveProjectMeasurementsRequest(
      await readJsonBody(request, MAX_PROJECT_MEASUREMENT_BYTES + 16 * 1024),
      projectId
    );
    return json(
      await saveProjectMeasurements(
        env.DB!,
        projectId,
        liveProjectAccess(
          projectId,
          'edit',
          await isProjectStorageFormatReady(env.DB)
        ),
        input,
        await admittedSession(request, session, env)
      )
    );
  }

  if (request.method === 'DELETE' && measurementsMatch) {
    const projectId = measurementsMatch[1]!;
    assertPlaintextProject(
      await persistence.requireProjectEdit(userId, projectId)
    );
    const expectedRevision = parseDeleteProjectMeasurementsRequest(
      await readJsonBody(request, 1024)
    );
    await deleteProjectMeasurements(
      env.DB!,
      projectId,
      liveProjectAccess(
        projectId,
        'edit',
        await isProjectStorageFormatReady(env.DB)
      ),
      expectedRevision,
      await admittedSession(request, session, env)
    );
    return new Response(null, { status: 204 });
  }

  const commentsMatch =
    PROJECT_COMMENTS_ROUTE.exec(pathname) ??
    PROJECT_COMMENT_ROUTE.exec(pathname);
  if (commentsMatch) {
    const projectId = commentsMatch[1]!;
    const commentId = commentsMatch[2];
    if (commentId !== undefined && !/^cmt_[0-9a-f-]{36}$/.test(commentId))
      return json({ error: 'That comment does not exist.' }, 404);
    // Members of every role read and write; an encrypted project's comments
    // are never stored here (assertPlaintextProject refuses the route).
    const access = await persistence.requireProjectRead(userId, projectId);
    assertPlaintextProject(access);
    if (!(await isProjectCommentStorageReady(env.DB)))
      return json(
        {
          error: 'Comments are not available on this server yet.',
          code: 'COMMENTS_UNAVAILABLE'
        },
        503
      );
    const actor: CommentActor = {
      userId,
      name: session.displayName,
      role: access.role,
      liveAccess: (need) => liveProjectAccess(projectId, need),
      // Reads check it too, after their last read (`listMemberComments`).
      liveSession: await admittedSession(request, session, env)
    };
    if (request.method === 'GET' && !commentId)
      return json({
        comments: await listMemberComments(env.DB!, projectId, actor)
      });
    if (request.method === 'POST' && !commentId)
      return json(
        {
          comment: await createProjectComment(
            env.DB!,
            projectId,
            actor,
            parseCreateProjectCommentRequest(
              await readJsonBody(request, 8 * 1024)
            )
          )
        },
        201
      );
    if (request.method === 'PATCH' && commentId)
      return json({
        comment: await resolveProjectComment(
          env.DB!,
          projectId,
          commentId,
          actor,
          parseResolveProjectCommentRequest(await readJsonBody(request, 256))
        )
      });
    if (request.method === 'DELETE' && commentId) {
      await deleteProjectComment(env.DB!, projectId, commentId, actor);
      return new Response(null, { status: 204 });
    }
    return json({ error: 'Method not allowed.' }, 405);
  }

  if (request.method === 'GET' && projectMatch) {
    if (
      url.searchParams.get('storage') === 'raw' ||
      request.headers.get('accept') === LEGACY_PROJECT_FRAME_CONTENT_TYPE
    ) {
      const raw = await readLegacyProjectStorage(
        env,
        persistence,
        userId,
        projectMatch[1]!
      );
      if (raw) return raw;
    }
    const project = await persistence.loadProject(userId, projectMatch[1]!);
    return project ? json(project) : json({ error: 'Project not found.' }, 404);
  }

  if (request.method === 'PATCH' && projectMatch) {
    const payload = parseUpdateProjectRequest(
      await readJsonBody(request),
      projectMatch[1]!
    );
    // Trash, restore and the defaults pass; a pin, a manual position or the
    // archive is sealed shelf state for an account whose library is encrypted.
    if (
      (payload.pinned === true ||
        (payload.sortOrder !== undefined && payload.sortOrder !== 0) ||
        payload.status === 'archived') &&
      (await accountSealsShelfState(env, session))
    ) {
      return shelfStateSealedRefusal();
    }
    return json({
      project: await sessionGuardedWrite((sessionGuard) =>
        persistence.updateProject(userId, payload, { sessionGuard })
      )
    });
  }

  // DELETE is the irreversible one. Moving a project to the recycle bin is a
  // PATCH to status='deleted'; this destroys it outright.
  if (request.method === 'DELETE' && projectMatch) {
    await sessionGuardedWrite((sessionGuard) =>
      persistence.deleteProject(userId, projectMatch[1]!, { sessionGuard })
    );
    return new Response(null, { status: 204 });
  }

  const revisionsMatch = PROJECT_REVISIONS_ROUTE.exec(pathname);
  const storageAssetMatch = /^\/api\/projects\/([^/]+)\/storage-assets$/.exec(
    pathname
  );
  if (request.method === 'GET' && storageAssetMatch) {
    return readLegacyProjectAsset(
      env,
      persistence,
      userId,
      storageAssetMatch[1]!,
      url.searchParams.get('key') ?? ''
    );
  }
  if (request.method === 'POST' && revisionsMatch) {
    const opened = await openProjectStorageRequest(
      await readJsonBody(request, MAX_CLOUD_PROJECT_WRITE_BYTES, true),
      revisionsMatch[1]
    );
    const payload = parseSaveRevisionRequest(opened.body, revisionsMatch[1]!);
    if (decryptStaging) {
      return json(
        await sessionGuardedWrite((sessionGuard) =>
          stageDecryptedRevision(
            persistence,
            userId,
            payload,
            opened.storage,
            underSession(decryptStaging, sessionGuard),
            stagedRevisionAuthor(opened.body)
          )
        )
      );
    }
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.saveRevision(userId, payload, {
          storage: opened.storage,
          sessionGuard
        })
      )
    );
  }

  if (request.method === 'GET' && revisionsMatch) {
    return json(await persistence.listRevisions(userId, revisionsMatch[1]!));
  }

  const revisionMatch = PROJECT_REVISION_ROUTE.exec(pathname);
  if (request.method === 'GET' && revisionMatch) {
    if (
      url.searchParams.get('storage') === 'raw' ||
      request.headers.get('accept') === LEGACY_PROJECT_FRAME_CONTENT_TYPE
    ) {
      const raw = await readLegacyProjectStorage(
        env,
        persistence,
        userId,
        revisionMatch[1]!,
        revisionMatch[2]
      );
      if (raw) return raw;
    }
    const document = await persistence.loadRevision(
      userId,
      revisionMatch[1]!,
      revisionMatch[2]!
    );
    // Retention drops the oldest save states while the checkpoints naming them
    // live on inside documents, so a request for one that is gone is a plain
    // 404 rather than a fault.
    return document
      ? json(document)
      : json({ error: 'That save state is no longer stored.' }, 404);
  }

  const documentMatch = PROJECT_DOCUMENT_ROUTE.exec(pathname);
  if (request.method === 'PUT' && documentMatch) {
    const opened = await openProjectStorageRequest(
      await readJsonBody(request, MAX_CLOUD_PROJECT_WRITE_BYTES, true),
      documentMatch[1]
    );
    const payload = parseSaveProjectDocumentRequest(
      opened.body,
      documentMatch[1]!
    );
    if (decryptStaging) {
      return json(
        await sessionGuardedWrite((sessionGuard) =>
          stageDecryptedHead(
            persistence,
            env.DB!,
            userId,
            payload,
            opened.storage,
            underSession(decryptStaging, sessionGuard)
          )
        )
      );
    }
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.saveDocument(userId, payload, {
          storage: opened.storage,
          sessionGuard
        })
      )
    );
  }

  if (request.method === 'POST' && pathname === '/api/uploads') {
    const payload = parseCreateUploadSessionRequest(
      await readJsonBody(request)
    );
    // Slice 7-3: a decrypted file of an encrypted project its owner is
    // turning back into plaintext, under the decrypt lease.
    const uploadStaging = reverseOpen
      ? await decryptStagingFor(
          env.DB,
          request,
          userId,
          payload.projectId,
          reverseOpen
        )
      : null;
    if (uploadStaging) {
      return json(
        await sessionGuardedWrite((sessionGuard) =>
          persistence.createUploadSession(userId, payload, {
            sessionGuard,
            decryptStaging: {
              ...uploadStaging.fence,
              leaseId: uploadStaging.lease.leaseId
            }
          })
        ),
        201
      );
    }
    // A project staged for encryption takes no new plaintext files (7-1).
    await assertProjectNotMigrating(
      env.DB,
      persistence,
      userId,
      payload.projectId,
      isCloudflareFeatureEnabled(env, 'E2EE_MIGRATION_ENABLED')
    );
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.createUploadSession(userId, payload, { sessionGuard })
      ),
      201
    );
  }

  const uploadContentMatch = UPLOAD_CONTENT_ROUTE.exec(pathname);
  if (request.method === 'PUT' && uploadContentMatch) {
    await persistence.preflightUploadBody(userId, uploadContentMatch[1]!);
    const body = await readBinaryBody(request, MAX_ARTIFACT_BODY_BYTES, {
      empty: 'Artifact is empty.',
      tooLarge: 'Artifact is too large.'
    });
    await sessionGuardedWrite((sessionGuard) =>
      persistence.putUpload(userId, uploadContentMatch[1]!, body, {
        sessionGuard
      })
    );
    return new Response(null, { status: 204 });
  }

  const multipartMatch = UPLOAD_MULTIPART_ROUTE.exec(pathname);
  if (request.method === 'POST' && multipartMatch) {
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.createMultipartUpload(userId, multipartMatch[1]!, {
          sessionGuard
        })
      ),
      201
    );
  }
  if (request.method === 'DELETE' && multipartMatch) {
    const uploadId = new URL(request.url).searchParams.get('uploadId');
    if (!uploadId) {
      throw new HttpError(400, 'Missing uploadId.');
    }
    await sessionGuardedWrite((sessionGuard) =>
      persistence.abortMultipartUpload(userId, multipartMatch[1]!, uploadId, {
        sessionGuard
      })
    );
    return new Response(null, { status: 204 });
  }

  const partMatch = UPLOAD_PART_ROUTE.exec(pathname);
  if (request.method === 'PUT' && partMatch) {
    const uploadId = new URL(request.url).searchParams.get('uploadId');
    if (!uploadId) {
      throw new HttpError(400, 'Missing uploadId.');
    }
    const partNumber = Number(partMatch[2]!);
    if (partNumber > MAX_ARTIFACT_UPLOAD_PARTS) {
      throw new HttpError(
        400,
        `Upload part number cannot exceed ${MAX_ARTIFACT_UPLOAD_PARTS}.`
      );
    }
    await persistence.preflightUploadBody(userId, partMatch[1]!, {
      uploadId,
      partNumber
    });
    const body = await readBinaryBody(request, MAX_ARTIFACT_PART_BYTES, {
      empty: 'Upload part is empty.',
      tooLarge: 'Upload part is too large.'
    });
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.putUploadPart(
          userId,
          partMatch[1]!,
          uploadId,
          partNumber,
          body,
          { sessionGuard }
        )
      )
    );
  }

  const multipartCompleteMatch = UPLOAD_MULTIPART_COMPLETE_ROUTE.exec(pathname);
  if (request.method === 'POST' && multipartCompleteMatch) {
    const payload = parseCompleteMultipartUploadRequest(
      await readJsonBody(request)
    );
    await sessionGuardedWrite((sessionGuard) =>
      persistence.completeMultipartUpload(
        userId,
        multipartCompleteMatch[1]!,
        payload,
        { sessionGuard }
      )
    );
    return new Response(null, { status: 204 });
  }

  if (
    request.method === 'POST' &&
    (pathname === '/api/artifacts/finalize' ||
      pathname === '/api/imports/finalize')
  ) {
    const payload = parseFinalizeImportRequest(await readJsonBody(request));
    const artifact = await sessionGuardedWrite((sessionGuard) =>
      persistence.finalizeArtifact(userId, payload, { sessionGuard })
    );
    if (!artifact) {
      return json(
        { error: 'Upload session not found, expired, or already used.' },
        404
      );
    }
    return json({ artifactId: artifact.artifactId });
  }

  const artifactDiscardMatch = ARTIFACT_DISCARD_ROUTE.exec(pathname);
  if (request.method === 'POST' && artifactDiscardMatch) {
    const payload = parseDiscardMeshPayloadRequest(await readJsonBody(request));
    return json(
      await sessionGuardedWrite((sessionGuard) =>
        persistence.discardMeshPayload(
          userId,
          payload.projectId,
          artifactDiscardMatch[1]!,
          payload.kind,
          { sessionGuard }
        )
      )
    );
  }

  const projectArtifactsMatch = PROJECT_ARTIFACTS_ROUTE.exec(pathname);
  if (request.method === 'GET' && projectArtifactsMatch) {
    const result = await persistence.listArtifacts(
      userId,
      projectArtifactsMatch[1]!
    );
    return json({
      ...result,
      artifacts: result.artifacts.map((artifact) => ({
        ...artifact,
        objectKey: ''
      }))
    });
  }

  const artifactDownloadMatch = ARTIFACT_DOWNLOAD_ROUTE.exec(pathname);
  if (request.method === 'GET' && artifactDownloadMatch) {
    const download = await persistence.downloadArtifact(
      userId,
      artifactDownloadMatch[1]!
    );
    if (!download) {
      return json({ error: 'Artifact not found.' }, 404);
    }
    const { body, bytes, contentType } = logicalArtifactDownload(
      download.artifact,
      download.body
    );
    return new Response(body, {
      headers: {
        'content-type': contentType,
        ...(bytes !== undefined ? { 'content-length': String(bytes) } : {}),
        // #2508: a stored `NUL.step` is suggested as `NUL_.step`.
        'content-disposition': `attachment; filename="${avoidWindowsReservedName(download.artifact.name).replace(/["\\\r\n]/g, '_')}"`,
        'x-content-type-options': 'nosniff'
      }
    });
  }

  const artifactMatch = ARTIFACT_ROUTE.exec(pathname);
  if (request.method === 'GET' && artifactMatch) {
    const metadata = await persistence.getArtifactMetadata(
      userId,
      artifactMatch[1]!
    );
    return metadata.artifact
      ? json({ artifact: { ...metadata.artifact, objectKey: '' } })
      : json({ error: 'Artifact not found.' }, 404);
  }

  return json({ error: 'Not found' }, 404);
}

async function handleAppRequest(request: Request, env: Env): Promise<Response> {
  const fallback = await serveAssetFallback(request, () => env.ASSETS);
  if (fallback) return fallback;
  if (new URL(request.url).pathname === '/healthz') {
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'content-security-policy':
        "default-src 'none'; sandbox; frame-ancestors 'none'"
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, {
        status: 405,
        headers: { ...headers, allow: 'GET, HEAD' }
      });
    }
    return new Response(
      request.method === 'HEAD'
        ? null
        : JSON.stringify({ status: 'ok', service: 'openzcad' }),
      { headers }
    );
  }

  assertSafeRuntimeConfiguration(env);
  const response = await dispatchApiRequest(request, env);
  let renewedSessionCookie: string | null = null;
  if (mayCarryRenewedSessionCookie(response)) {
    renewedSessionCookie = await takeRenewedSessionCookie(request);
  } else {
    dropRenewedSessionCookie(request);
  }
  return withApiSecurityHeaders(response, renewedSessionCookie);
}

/**
 * A renewed session cookie rides only on a response that authenticated and
 * left the session cookie alone: never on a WebSocket upgrade, a 401/403, or
 * a response that sets or clears the cookie itself (sign-in, sign-out,
 * account erasure, a rejected session).
 */
function mayCarryRenewedSessionCookie(response: Response): boolean {
  if (
    response.webSocket ||
    response.status === 401 ||
    response.status === 403
  ) {
    return false;
  }
  return !response.headers
    .getSetCookie()
    .some((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
}

export default {
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    assertSafeRuntimeConfiguration(env);
    await createPersistenceService(env).purgeExpiredUploadSessions();
    // Objects failed writes left pending (migration 0055), however their
    // project fares otherwise: reclaimed once no write can still need them.
    if (env.DB) {
      try {
        await drainPendingObjects(
          env.DB,
          {
            'project-storage': env.PROJECT_STORAGE ?? env.ARTIFACTS ?? null,
            artifacts: env.ARTIFACTS ?? null
          },
          null,
          { olderThanMs: PENDING_OBJECT_GRACE_MS, limit: 200 }
        );
      } catch (error) {
        console.error('Pending object sweep failed.', error);
      }
    }
    // Request-path limiters no longer reclaim stale windows themselves.
    await purgeStaleRateLimitBuckets(env);
    // Nor does desktop sign-in start reclaim expired sign-in rows.
    await purgeExpiredAuthRows(env);
    if (env.DB && (await creditStorageReady(env.DB))) {
      await pruneCreditRequests(env.DB, Date.now());
    }
    // Purges and abandons of project migrations a browser left behind, and
    // of stagings whose owner may no longer migrate (or, for a decrypt
    // staging, no longer use the reverse path, slice 7-3). Where encryption
    // is the default (slice 8-1), every decrypt staging, leased or not.
    await sweepProjectMigrations(
      env,
      isCloudflareFeatureEnabled(env, 'E2EE_MIGRATION_ENABLED'),
      (email, direction) =>
        direction === 'decrypt'
          ? isE2eeReverseEnabled(env, email)
          : isE2eeMigrationEnabled(env, email),
      Date.now(),
      isCloudflareFeatureEnabled(env, 'E2EE_DEFAULT_ON') ||
        isCloudflareFeatureEnabled(env, 'E2EE_PLAINTEXT_FROZEN')
        ? (email) =>
            isCloudflareFeatureEnabled(env, 'E2EE_PLAINTEXT_FROZEN') ||
            isE2eeDefaultOn(env, email)
        : undefined
    );
    if (env.DB) {
      try {
        await sweepUnreferencedContentBlobs(
          env.DB,
          blobBucket(env),
          projectBucket(env)
        );
      } catch (error) {
        console.error('Encrypted file sweep failed.', error);
      }
    }
    await Promise.all([publishCensus(env), publishAdoption(env)]);
  },
  async fetch(
    request: Request,
    env: Env,
    ctx?: { waitUntil(promise: Promise<unknown>): void }
  ): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/api/glimpse/usage') return handleGlimpseUsage(request, env);
    if (path === '/api/glimpse/workspace-session')
      return handleGlimpseWorkspaceSession(request, env);
    const started = performance.now();
    let status = 500;
    try {
      const response = await handleAppRequest(request, env);
      status = response.status;
      return response;
    } finally {
      if (path.startsWith('/api/') && !path.startsWith('/api/glimpse/')) {
        ctx?.waitUntil(countApi(env, status, performance.now() - started));
      }
    }
  }
};

/**
 * Defense-in-depth headers on every API response. The HTML/asset surface gets
 * its CSP and related headers from `apps/web/public/_headers`; these cover the
 * API half. A WebSocket upgrade response cannot be rebuilt without dropping
 * the socket, and it serves no document to sniff or frame, so it passes
 * through untouched.
 */
function withApiSecurityHeaders(
  response: Response,
  renewedSessionCookie: string | null = null
): Response {
  if (response.webSocket) {
    return response;
  }
  const wrapped = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
  // A session the request slid forward re-issues its cookie with the new
  // lifetime. The response then carries the session token, so no shared
  // cache may store it: anything short of `no-store` becomes `no-store`.
  if (renewedSessionCookie) {
    wrapped.headers.append('set-cookie', renewedSessionCookie);
    if (
      !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
        wrapped.headers.get('cache-control') ?? ''
      )
    ) {
      wrapped.headers.set('cache-control', 'no-store');
    }
  }
  wrapped.headers.set('x-content-type-options', 'nosniff');
  wrapped.headers.set('referrer-policy', 'no-referrer');
  wrapped.headers.set('cross-origin-resource-policy', 'same-origin');
  wrapped.headers.set(
    'content-security-policy',
    "default-src 'none'; sandbox; frame-ancestors 'none'"
  );
  wrapped.headers.set('x-frame-options', 'DENY');
  return wrapped;
}

async function dispatchApiRequest(
  request: Request,
  env: Env
): Promise<Response> {
  const { pathname } = new URL(request.url);
  try {
    return await handleApiRequest(request, env);
  } catch (error) {
    if (error instanceof HttpError) {
      return json(
        {
          error: error.message,
          ...(error.documentComplexity
            ? { code: 'DOCUMENT_TOO_COMPLEX' }
            : error.limitBytes === undefined
              ? {}
              : {
                  code: 'DOCUMENT_TOO_LARGE',
                  limitBytes: error.limitBytes
                })
        },
        error.status
      );
    }
    if (error instanceof AuthFlowError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof AuthenticationError) {
      const clearing =
        error.failure === 'invalid'
          ? await clearRejectedEmailSession(request, env)
          : null;
      return json(
        { error: error.message, code: 'AUTH_REQUIRED' },
        401,
        clearing ? { 'set-cookie': clearing } : undefined
      );
    }
    if (error instanceof ProjectOwnerGoneError) {
      // Erased while the request ran: its session went with the account.
      return json({ error: error.message, code: 'AUTH_REQUIRED' }, 401);
    }
    if (error instanceof AccountDeletionError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof ProjectNotFoundError) {
      return json({ error: error.message }, 404);
    }
    if (
      error instanceof ProjectFormatUnsupportedError ||
      error instanceof EncryptedProjectSharingError ||
      error instanceof EncryptedProjectsRequiredError ||
      error instanceof PqEncryptionRequiredError ||
      error instanceof PlaintextProjectFrozenError ||
      error instanceof ProjectMigratingError
    ) {
      return json({ error: error.message, code: error.code }, 409);
    }
    if (error instanceof DecryptStagingLeaseError) {
      // Slice 7-3: a decrypt staging's upload (create, parts, completion,
      // finalize) landed nothing; its lease lapsed or its staging ended.
      return json(
        { error: error.message, code: E2EE_MIGRATION_CODES.leaseLost },
        409
      );
    }
    // Slice 7-1: a staged encrypted-blob upload whose lease moved on.
    if (error instanceof EncryptedBlobError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof RevisionNotFoundError) {
      return json({ error: error.message, code: 'REVISION_NOT_FOUND' }, 404);
    }
    if (error instanceof SharingRequestError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof ProjectSharingError) {
      const status =
        error.code === 'INVITATION_RATE_LIMIT' ||
        error.code === 'SHARE_LINK_LIMIT'
          ? 429
          : error.code.endsWith('_NOT_FOUND')
            ? 404
            : error.code === 'SHARE_LINK_SNAPSHOT_INVALID'
              ? 400
              : error.code === 'SHARE_LINK_SNAPSHOT_TOO_LARGE'
                ? 413
                : 409;
      return json({ error: error.message, code: error.code }, status);
    }
    if (error instanceof ProjectAdoptionError) {
      return json(
        { error: error.message, code: error.code, projectId: error.projectId },
        409
      );
    }
    if (error instanceof ProjectStorageCleanupPendingError) {
      // Retryable: the client's autosave retries a 503 after its back-off.
      return json(
        { error: error.message, code: 'PROJECT_STORAGE_CLEANUP_PENDING' },
        503
      );
    }
    if (error instanceof ProjectQuotaError) {
      return json(
        {
          error: error.message,
          code:
            error.kind === 'count'
              ? 'PROJECT_COUNT_QUOTA'
              : 'PROJECT_STORAGE_QUOTA',
          ...(error.kind === 'count'
            ? { limitCount: error.limit }
            : { limitBytes: error.limit })
        },
        413
      );
    }
    if (error instanceof DocumentTooLargeError) {
      return json(
        {
          error: error.message,
          code: 'DOCUMENT_TOO_LARGE',
          limitBytes: error.limitBytes
        },
        413
      );
    }
    if (error instanceof RevisionConflictError) {
      return json(
        {
          error: error.message,
          code: 'REVISION_CONFLICT',
          currentVersion: error.currentVersion
        },
        409
      );
    }
    if (error instanceof RevisionIdCollisionError) {
      return json({ error: error.message, code: 'REVISION_ID_CONFLICT' }, 409);
    }
    if (error instanceof SavePointRequestError) {
      return json({ error: error.message, code: 'SAVE_POINT_INVALID' }, 400);
    }
    if (error instanceof ProjectStorageUploadError) {
      return json({ error: error.message, code: 'STORAGE_ASSET_INVALID' }, 400);
    }
    if (error instanceof ShareLinkNamesRequestError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof ShareLinkNamesConflictError) {
      return json(
        {
          error: error.message,
          code: 'SHARE_LINK_NAMES_CONFLICT',
          current: error.current
        },
        409
      );
    }
    if (error instanceof LibraryFolderRequestError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof LibraryFolderRevisionConflictError) {
      return json(
        {
          error: error.message,
          code: 'LIBRARY_FOLDERS_REVISION_CONFLICT',
          current: error.current
        },
        409
      );
    }
    if (error instanceof ProjectMeasurementRequestError) {
      return json({ error: error.message }, error.status);
    }
    if (error instanceof ProjectCommentRequestError) {
      return json(
        { error: error.message, ...(error.code ? { code: error.code } : {}) },
        error.status
      );
    }
    if (error instanceof ProjectMeasurementRevisionConflictError) {
      return json(
        {
          error: error.message,
          code: 'MEASUREMENT_REVISION_CONFLICT',
          currentRevision: error.currentRevision
        },
        409
      );
    }
    if (error instanceof HttpAssistantConfigurationError) {
      return json(
        {
          error: `${error.message} Reference: ${error.requestId}.`,
          code: error.code,
          requestId: error.requestId,
          ...(error.providerStatus !== undefined
            ? { providerStatus: error.providerStatus }
            : {}),
          ...(error.providerCode ? { providerCode: error.providerCode } : {}),
          ...(error.providerRequestId
            ? { providerRequestId: error.providerRequestId }
            : {})
        },
        502,
        { 'x-openzcad-request-id': error.requestId }
      );
    }
    if (error instanceof ArtifactQuotaError) {
      return json(
        {
          error: error.message,
          code: 'ARTIFACT_QUOTA_EXCEEDED',
          limitBytes: error.limitBytes
        },
        413
      );
    }
    if (error instanceof ArtifactStorageError) {
      return json(
        {
          error: error.message,
          ...(error instanceof UploadSessionExpiredError
            ? { code: error.code }
            : {})
        },
        503
      );
    }
    if (error instanceof ProjectObjectStorageError) {
      console.error(
        'Project document storage unavailable.',
        request.method,
        redactPath(pathname),
        error
      );
      return json(
        {
          error:
            'The account copy of this project is temporarily unavailable. Your work remains saved on this device.',
          code: 'PROJECT_DOCUMENT_UNAVAILABLE'
        },
        503
      );
    }
    if (
      error instanceof Error &&
      error.message.includes('ACCOUNT_ERASURE_IN_PROGRESS')
    ) {
      return json(
        {
          error: 'Cloud data deletion is already in progress.',
          code: 'ACCOUNT_ERASURE_IN_PROGRESS'
        },
        409
      );
    }
    console.error('Unhandled API error.', {
      method: request.method,
      pathname: redactPath(pathname),
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return json({ error: 'Internal error' }, 500);
  }
}

// The adapters' room, given the encrypted account seam (ADR-024 slice 4-9).
export { ProjectCollaborationRoom } from './e2eeRoom';
export { AgentRelay, AgentRelayAccount } from './agentRelay';
