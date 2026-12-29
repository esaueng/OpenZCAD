import { accountEntitlements } from './account-tiers';
import { createHash } from 'node:crypto';
export {
  accountEntitlements,
  accountTier,
  accountAiLimits,
  premiumMonthlyCostCeilingMicroUsd,
  freeMonthlyCostCeilingMicroUsd,
  zeroDataRetentionRouteConfigured,
  syncStoredAccountLimits,
  FREE_MONTHLY_AI_CREDITS,
  PREMIUM_MONTHLY_AI_CREDITS,
  DEFAULT_PREMIUM_MONTHLY_COST_CEILING_USD,
  DEFAULT_FREE_MONTHLY_COST_CEILING_USD
} from './account-tiers';
import {
  E2EE_MIGRATION_CODES,
  documentStructureError,
  documentEnvelopeError,
  accountReadFieldsError,
  hasValidImportedMeshSources,
  hasValidImportedStepSources,
  isDocumentHistory
} from '@openzcad/shared';
import { DurableObject } from 'cloudflare:workers';
import {
  ArtifactQuotaError,
  ArtifactStorageError,
  UploadSessionExpiredError,
  assertClientAdoption,
  assertClientProjectCopy,
  assertImportSourceCopyRefsComplete,
  assertPersistableDocument,
  copyImportSourceArtifacts,
  importSourceCopyRefs,
  type ImportSourceCopyRef,
  projectCopyDocumentDigest,
  reconcileCopiedImportSources,
  verifyCopiedImportArchives,
  assertCopiedSourcesArchived,
  importArtifactIds,
  isMeshImportArchiveKind,
  logicalArtifactDownload,
  STEP_SOURCE_GZIP_ENCODING,
  stepSourceArchiveMetadataProblem,
  meshDiscardCommitGuard,
  getInMemoryPersistence,
  ProjectAdoptionError,
  ProjectQuotaError,
  ProjectStorageCleanupPendingError,
  PROJECT_ACTIVE_INVITATION_CAP,
  PROJECT_INVITATION_RATE_LIMIT,
  PROJECT_INVITATION_RATE_WINDOW_SECONDS,
  PROJECT_MEMBER_CAP,
  EncryptedProjectsRequiredError,
  PqEncryptionRequiredError,
  ProjectOwnerGoneError,
  PlaintextProjectFrozenError,
  ProjectFormatUnsupportedError,
  ProjectMigratingError,
  ProjectNotFoundError,
  ProjectSharingError,
  RevisionConflictError,
  RevisionIdCollisionError,
  RevisionNotFoundError,
  assertClientSavePoint,
  assertPlaintextProject,
  assertShareableProject,
  isPlaintextStorageFormat,
  prepareInitialProjectDocument,
  SavePointRequestError,
  projectIdTaken,
  sharedDocumentReferencesImport,
  sharedProjectSnapshotDocument,
  UPLOAD_SESSION_TTL_MS,
  type ArtifactBody,
  type CreateProjectInvitationInput,
  type CreateProjectShareLinkInput,
  type ProjectAccess,
  type ProjectMemberRole,
  type PersistenceService,
  type ProjectWriteOptions,
  type GuardedWriteOptions,
  type WriteSessionGuard,
  WriteSessionEndedError,
  type CopiedImportArchive,
  type SharedProjectAssetDownload,
  type SharedProjectImportDownload,
  type SharedProjectSnapshot
} from '@openzcad/persistence';
import {
  applyOrganizationUpdate,
  DEFAULT_PROJECT_ORGANIZATION,
  duplicateProjectName,
  MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS,
  MAX_CLOUD_PROJECT_DOCUMENT_BYTES,
  MAX_ACCOUNT_STORAGE_BYTES,
  MAX_ACCOUNT_PROJECTS,
  MAX_ARTIFACT_PART_BYTES,
  MAX_ARTIFACT_UPLOAD_BYTES,
  MAX_ARTIFACT_UPLOAD_PARTS,
  MAX_THUMBNAIL_BYTES,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  MAX_PERSISTED_DOCUMENT_BYTES,
  MAX_PROJECT_REVISIONS,
  MAX_PROJECT_REVISION_RECORDS,
  MAX_DOCUMENT_VERSION_ADVANCE,
  documentVersionCanAdvance,
  MAX_PROJECT_CHECKPOINTS,
  KEPT_LOCAL_VERSION_REASON,
  MAX_CHECKPOINT_REASON_LENGTH,
  THUMBNAIL_CONTENT_TYPE,
  isAcceptableReferenceImageArtifact,
  validateReferenceImageBytes,
  nowIso,
  isProjectCheckpoint,
  isRevisionRecord,
  persistedDocumentBytes,
  projectBranchPoint,
  projectOrganization,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  PROJECT_STATUSES,
  sanitizeFileName,
  toArtifactId,
  toProjectId,
  toRevisionId,
  toUploadSessionId,
  toUserId,
  TRASH_RETENTION_MS,
  type AccountStorageUsage,
  type ArtifactMetadataResponse,
  type ArtifactRecord,
  type CompleteMultipartUploadRequest,
  type CreateMultipartUploadResponse,
  type UploadedArtifactPart,
  type CreateProjectRequest,
  type CreateProjectResponse,
  type CreateUploadSessionRequest,
  type CreateUploadSessionResponse,
  type CollaborationClientMessage,
  type CollaborationErrorCode,
  COLLABORATION_SESSION_ENDED_CLOSE_CODE,
  type CollaborationMember,
  type CollaborationServerMessage,
  type DuplicateProjectRequest,
  type FinalizeArtifactRequest,
  type ListArtifactsResponse,
  type ListProjectsResponse,
  type ListRevisionsResponse,
  type ProjectDocument,
  type ProjectBranchPoint,
  type ProjectAccessRole as SharedProjectAccessRole,
  type ProjectEditLease,
  PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS,
  PROJECT_EDIT_LEASE_TTL_MS,
  type ProjectInvitationSummary,
  type ProjectSharingResponse,
  type ProjectShareLinkMode,
  type ProjectShareLinkSummary,
  type ProjectId,
  type ProjectOrganization,
  type ProjectStatus,
  type ProjectSummary,
  type ReorderProjectsRequest,
  type SaveProjectDocumentRequest,
  type SaveProjectDocumentResponse,
  type SaveRevisionRequest,
  type UpdateProjectRequest,
  type UploadSessionRecord,
  type UserId,
  type E2eeCollaborationClientMessage,
  type E2eeCollaborationServerMessage
} from '@openzcad/shared';
import {
  E2eeRoomLedger,
  E2eeRoomSequencer,
  parseE2eeRoomCredential,
  roomHead,
  validE2eeRoomCredential,
  type E2eeRoomAccount,
  type E2eeRoomCredential,
  type E2eeRoomOutcome,
  type E2eeRoomWriter
} from './e2ee-room';
export * from './e2ee-room';
import {
  adoptProjectDocument,
  reidentifyProjectDocument,
  createAdvancingSavePoint,
  createSavedRevision,
  createProjectDocument,
  duplicateProjectDocument,
  normalizeDocument,
  hasJsonPrefix,
  sameJson,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  decodeProjectStorageBody,
  hydratedForLoad,
  isUnreadableStoredDocument,
  normalizedForLoad,
  prepareClientProjectStorageSnapshot,
  prepareProjectStorageSnapshot,
  PROJECT_OBJECT_STORAGE_PREFIX,
  ProjectObjectStorageError,
  sha256Hex,
  assertShareLinkTokenHashDomain,
  EncryptedProjectSharingError,
  frozenShareLinkMode,
  frozenShareSnapshot,
  isFrozenShareLinkTokenHash,
  type ClientProjectStorage,
  type PreparedProjectStorageSnapshot,
  type OwnedProjectInstance,
  type ProjectStorageAssetObject,
  type ProjectStorageAssetReference
} from '@openzcad/persistence';

import {
  decodeFrozenShareDocument,
  encodeFrozenShareDocument
} from './frozen-share-storage';

export {
  MAX_FROZEN_SHARE_DOCUMENT_BYTES,
  MAX_FROZEN_SHARE_STORED_CHARS
} from './frozen-share-storage';

export {
  decodeProjectStorageBody,
  hydrateProjectStorageSnapshot,
  prepareProjectStorageSnapshot,
  PROJECT_OBJECT_STORAGE_FORMAT,
  PROJECT_OBJECT_STORAGE_PREFIX,
  PROJECT_OBJECT_STORAGE_VERSION,
  ProjectObjectStorageError,
  sha256Hex
} from '@openzcad/persistence';

export interface CloudflareEnv {
  ENVIRONMENT?: 'development' | 'beta';
  AUTH_MODE?: 'development' | 'email-code';
  PROJECT_SHARING_ENABLED?: string;
  PROJECT_EDIT_LEASES_ENFORCED?: string;
  /**
   * Lets the project owner's own devices join a live room, independent of
   * sharing. Deliberately a separate flag: sharing carries invitations, roles,
   * and lease enforcement, and turning on device sync must not turn any of
   * those on with it.
   */
  PROJECT_PERSONAL_SYNC_ENABLED?: string;
  /**
   * Syncs library folders through the account (migration 0045). Off until the
   * client sync has run in beta; folders stay on each device meanwhile.
   */
  LIBRARY_FOLDER_SYNC_ENABLED?: string;
  /**
   * Comma-separated authenticated email allowlist for the collaboration
   * canary. Missing or empty stays closed; keep this in Worker secrets.
   */
  PROJECT_COLLABORATION_CANARY_EMAILS?: string;
  /**
   * Opens the end-to-end encryption key routes (ADR-024 Phase 3): identity
   * keys, device lists, wrapped keys and device approval. Closed unless set
   * to a true value; requires migrations 0029 and 0030 in D1 first.
   */
  E2EE_KEYS_ENABLED?: string;
  /**
   * Comma-separated authenticated email allowlist that opens the key routes
   * for named accounts while E2EE_KEYS_ENABLED stays off. Keep it in Worker
   * secrets.
   */
  E2EE_CANARY_EMAILS?: string;
  /**
   * Opens encrypted projects (ADR-024 Phase 4): the "Encrypt new projects"
   * opt-in and, once an account opts in, the refusal of new plaintext
   * projects. Closed unless set to a true value, and only for accounts the
   * key routes are open to (E2EE_KEYS_ENABLED or E2EE_CANARY_EMAILS);
   * requires migration 0031 in D1 first.
   */
  E2EE_PROJECTS_ENABLED?: string;
  /**
   * Opens moving existing plaintext projects to encrypted storage (ADR-024
   * Phase 7): the migration routes, staged ciphertext beside the plaintext,
   * and the plaintext routes' PROJECT_MIGRATING refusal while a project is
   * staged. Closed unless set to a true value, and only for accounts that
   * encrypted projects are open to; requires migration 0042 in D1 first.
   */
  E2EE_MIGRATION_ENABLED?: string;
  /**
   * Opens the beta-only reverse path (ADR-024 Phase 7, slice 7-3): turning
   * an encrypted project the owner alone holds back into plaintext. Closed
   * unless set to a true value, only for accounts migration is open to
   * (E2EE_MIGRATION_ENABLED), and it requires migration 0043 in D1 first.
   * Phase 8 deletes it.
   */
  E2EE_REVERSE_ENABLED?: string;
  /**
   * Makes end-to-end encryption the default (ADR-024 Phase 8, slice 8-1):
   * no plaintext project creation, adoption or duplication for anyone,
   * no plaintext share links or invitations on plaintext projects, the
   * "Encrypt new projects" opt-out and the reverse path closed, and the
   * hourly sweep abandons any live decrypt staging. Closed unless set to a
   * true value, and only for accounts migration is open to
   * (E2EE_MIGRATION_ENABLED). Held until the outside review is done.
   */
  E2EE_DEFAULT_ON?: string;
  /** Deployment-wide legacy plaintext write freeze; off until reviewed rollout. */
  E2EE_PLAINTEXT_FROZEN?: string;
  /**
   * Opens the per-account post-quantum switch (ADR-024 stage b, amendment
   * of 2026-12-02): clients may commit a PQ floor and write Seal 2
   * records. Closed unless set to a true value, and only for accounts the
   * key routes are open to (E2EE_KEYS_ENABLED or the canary list). Stays
   * off until all five of the ADR's open issues for stage (b) are closed.
   */
  E2EE_PQ_SWITCH_ENABLED?: string;
  /**
   * The post-quantum switch's canary allowlist (a Worker secret, never a
   * var that lists accounts): comma-separated authenticated emails, or the
   * whole value `*` for every account. It narrows E2EE_PQ_SWITCH_ENABLED
   * and never widens it; missing, empty, or `*` mixed with anything else
   * opens the switch to nobody.
   */
  E2EE_PQ_SWITCH_CANARY_EMAILS?: string;
  AI_PATCH_DIRECT_EDIT_ENABLED?: string;
  AI_PATCH_GROWING_HOLDER_ENABLED?: string;
  AI_PATCH_HOLE_CONTROL_ENABLED?: string;
  AI_PATCH_FACE_SKETCH_ENABLED?: string;
  AI_PATCH_MULTI_PROFILE_EXTRUDE_ENABLED?: string;
  AI_PATCH_MIRROR_ENABLED?: string;
  AI_PATCH_SHELL_ENABLED?: string;
  /** F03: AI-authored simple holes through the manual Hole command. */
  AI_PATCH_HOLE_ENABLED?: string;
  AI_PATCH_DATUM_PLANE_ENABLED?: string;
  /** Complete datum definitions and axis consumers, negotiated separately. */
  AI_PATCH_DATUM_GEOMETRY_ENABLED?: string;
  AI_PATCH_SOLID_OFFSET_ENABLED?: string;
  AI_PATCH_PARTIAL_REVOLVE_ENABLED?: string;
  PRODUCTION_GUARD?: string;
  AUTH_LEGACY_OWNER_EMAIL?: string;
  AUTH_OTP_PEPPER?: string;
  AUTH_EMAIL_FROM?: string;
  /** Sender reserved for transactional project invitation links. */
  PROJECT_INVITATION_EMAIL_FROM?: string;
  /** Canonical browser origin used to build invitation links. */
  PUBLIC_APP_ORIGIN?: string;
  AUTH_SESSION_DAYS?: string;
  /** Fail-closed rollout gate for the native PKCE/device authorization flow. */
  DESKTOP_AUTH_ENABLED?: string;
  /**
   * `<team ID>.<bundle ID>` the iPhone and iPad app is App Attested for.
   * Unset (or malformed) signs no `openzcad-ios` client in, and ends every
   * session one holds. Set at deploy time; the team ID is not committed.
   */
  IOS_APP_ATTEST_APP_ID?: string;
  /** `development` also accepts development-environment App Attest keys. */
  IOS_APP_ATTEST_ENVIRONMENT?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_USE_STABLE_SECRET?: string;
  TURNSTILE_STABLE_SECRET_KEY?: string;
  /** Temporary beta QA capability: JSON { token, issuedAt, expiresAt }; never a public var. */
  QA_TURNSTILE_BYPASS?: string;
  EMAIL?: SendEmail;
  AI_PROVIDER?: 'openai' | 'openrouter' | 'anthropic' | 'responses-compatible';
  AI_BASE_URL?: string;
  AI_API_KEY?: string;
  /** Backward-compatible OpenAI-specific secret name. */
  OPENAI_API_KEY?: string;
  /** OpenRouter-specific secret used when AI_PROVIDER=openrouter. */
  OPENROUTER_API_KEY?: string;
  /** Optional public app URL sent to OpenRouter for attribution. */
  AI_SITE_URL?: string;
  /** Optional app name sent to OpenRouter; defaults to OpenZCAD. */
  AI_APP_NAME?: string;
  AI_MODEL?: string;
  AI_REASONING_EFFORT?: 'low' | 'medium' | 'high' | 'xhigh';
  /**
   * Output ceiling for one proposal. Reasoning tokens count against this, so it
   * must stay well clear of a full multi-part patch or the model truncates.
   */
  AI_MAX_OUTPUT_TOKENS?: string;
  AI_TIMEOUT_MS?: string;
  /**
   * Longest wait, in milliseconds, for a provider stream's first event and
   * between events before the Worker ends it as stalled (default 45000).
   */
  AI_STREAM_IDLE_TIMEOUT_MS?: string;
  /**
   * The built-in assistant's zero-data-retention route, for every account
   * tier. Unset, the deployment model serves everyone (self-hosting). Each
   * model is pinned to one OpenRouter endpoint tag (`provider/tag`) with
   * fallbacks, data collection and retention off.
   */
  AI_ZDR_MODEL?: string;
  AI_ZDR_PROVIDER_ORDER?: string;
  /** Used for the one retry after a provider error, stall or timeout. */
  AI_ZDR_FALLBACK_MODEL?: string;
  AI_ZDR_FALLBACK_PROVIDER_ORDER?: string;
  /** Per-request OpenRouter price ceilings, US dollars per million tokens. */
  AI_ZDR_MAX_PROMPT_PRICE?: string;
  /** Upper bound on either pinned endpoint's prompt context, including images. */
  AI_ZDR_MAX_INPUT_TOKENS?: string;
  AI_ZDR_MAX_COMPLETION_PRICE?: string;
  /**
   * Older names of the `AI_ZDR_*` route (#2519, when only Premium took it).
   * Read only when no `AI_ZDR_*` model or endpoint variable is set, so a
   * Worker deployed with them keeps its route.
   */
  AI_PREMIUM_MODEL?: string;
  AI_PREMIUM_PROVIDER_ORDER?: string;
  AI_PREMIUM_FALLBACK_MODEL?: string;
  AI_PREMIUM_FALLBACK_PROVIDER_ORDER?: string;
  AI_PREMIUM_MAX_PROMPT_PRICE?: string;
  AI_PREMIUM_MAX_COMPLETION_PRICE?: string;
  /** Monthly assistant credits: Free (default 25) and Premium (default 250). */
  AI_MONTHLY_CREDITS?: string;
  AI_PREMIUM_MONTHLY_CREDITS?: string;
  /** Premium's hidden monthly provider spend ceiling in US dollars (1.50). */
  AI_PREMIUM_MONTHLY_COST_CEILING_USD?: string;
  /**
   * Free's hidden monthly provider spend ceiling in US dollars (0.30). It
   * applies where the zero-data-retention route is configured, or where
   * this variable is set.
   */
  AI_FREE_MONTHLY_COST_CEILING_USD?: string;
  /** Secret used to HMAC public assistant identities. */
  AI_IDENTITY_PEPPER?: string;
  /** Comma-separated authenticated emails allowed to use deployment AI spend. */
  AI_DEPLOYMENT_ALLOWED_EMAILS?: string;
  /**
   * Self-hosting: allow all verified accounts to use a free OpenRouter
   * deployment model. A configured zero-data-retention route serves every
   * verified account without it.
   */
  AI_DEPLOYMENT_FREE_ENABLED?: string;
  /**
   * Self-hosting: allow the public free model's data policy for explicitly
   * consented encrypted projects. Ignored while the zero-data-retention
   * route is configured.
   */
  AI_ENCRYPTED_FREE_TRAINING_ENABLED?: string;
  /** Server-only comma-separated verified account emails with Premium access. */
  PREMIUM_USER_EMAILS?: string;
  /** Legacy name, read only when `PREMIUM_STORAGE_LIMIT_BYTES` is unset. */
  PREMIUM_ARTIFACT_LIMIT_BYTES?: string;
  PREMIUM_PROJECT_LIMIT?: string;
  /** Legacy name, read only when `PREMIUM_STORAGE_LIMIT_BYTES` is unset. */
  PREMIUM_PROJECT_STORAGE_LIMIT_BYTES?: string;
  /** Premium's one storage allowance, in bytes (at most 1 TiB). */
  PREMIUM_STORAGE_LIMIT_BYTES?: string;
  AI_PREMIUM_ACCOUNT_RATE_LIMIT_REQUESTS?: string;
  AI_PREMIUM_ACCOUNT_COST_LIMIT_UNITS?: string;
  AI_PREMIUM_ACCOUNT_CONCURRENCY_LIMIT?: string;
  /** Comma-separated exact hostnames allowed for custom Responses endpoints. */
  AI_ALLOWED_BASE_URL_HOSTS?: string;
  AI_ACCOUNT_RATE_LIMIT_REQUESTS?: string;
  AI_ACCOUNT_COST_LIMIT_UNITS?: string;
  AI_RATE_LIMIT_WINDOW_SECONDS?: string;
  AI_ACCOUNT_CONCURRENCY_LIMIT?: string;
  /** Base64-encoded 32-byte AES key for owner-scoped AI credentials. */
  SETTINGS_ENCRYPTION_KEY?: string;
  DB?: D1Database;
  /** Optional dedicated bucket; ARTIFACTS remains the rollout fallback. */
  PROJECT_STORAGE?: R2Bucket;
  ARTIFACTS?: R2Bucket;
  /**
   * Per-project collaboration rooms. When bound, hard project deletion also
   * erases each project's Durable Object storage — the room holds the latest
   * document and bounded snapshot history, which the D1/R2 sweeps never reach.
   */
  PROJECT_ROOM?: DurableObjectNamespace<ProjectCollaborationRoom>;
}

export const CLOUDFLARE_BOOLEAN_FLAGS = [
  'AI_DEPLOYMENT_FREE_ENABLED',
  'AI_ENCRYPTED_FREE_TRAINING_ENABLED',
  'DESKTOP_AUTH_ENABLED',
  'PROJECT_SHARING_ENABLED',
  'PROJECT_EDIT_LEASES_ENFORCED',
  'PROJECT_PERSONAL_SYNC_ENABLED',
  'LIBRARY_FOLDER_SYNC_ENABLED',
  'E2EE_KEYS_ENABLED',
  'E2EE_PROJECTS_ENABLED',
  'E2EE_MIGRATION_ENABLED',
  'E2EE_REVERSE_ENABLED',
  'E2EE_DEFAULT_ON',
  'E2EE_PLAINTEXT_FROZEN',
  'E2EE_PQ_SWITCH_ENABLED',
  'AI_PATCH_DIRECT_EDIT_ENABLED',
  'AI_PATCH_GROWING_HOLDER_ENABLED',
  'AI_PATCH_HOLE_CONTROL_ENABLED',
  'AI_PATCH_FACE_SKETCH_ENABLED',
  'AI_PATCH_MULTI_PROFILE_EXTRUDE_ENABLED',
  'AI_PATCH_MIRROR_ENABLED',
  'AI_PATCH_SHELL_ENABLED',
  'AI_PATCH_HOLE_ENABLED',
  'AI_PATCH_SOLID_OFFSET_ENABLED',
  'AI_PATCH_DATUM_PLANE_ENABLED',
  'AI_PATCH_DATUM_GEOMETRY_ENABLED',
  'AI_PATCH_PARTIAL_REVOLVE_ENABLED'
] as const;

export type CloudflareBooleanFlag = (typeof CLOUDFLARE_BOOLEAN_FLAGS)[number];

const ENABLED_BOOLEAN_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Most projects one `destroyProjects` call may take. Its object-key UNION
 * binds the id list twice, and D1 refuses a statement with more than 100
 * bound parameters — a ceiling local SQLite does not share, so only D1 shows
 * the failure.
 */
const PROJECT_DESTROY_BATCH_SIZE = 50;

/**
 * Feature flags default closed and opt in only through a recognized true
 * value. Misspellings and empty bindings therefore cannot accidentally expose
 * an unfinished route or command path.
 */
export function isCloudflareFeatureEnabled(
  env: CloudflareEnv,
  flag: CloudflareBooleanFlag
): boolean {
  const value = env[flag];
  return (
    typeof value === 'string' &&
    ENABLED_BOOLEAN_ENV_VALUES.has(value.trim().toLowerCase())
  );
}

export interface ProjectCollaborationRollout {
  sharingEnabled: boolean;
  editLeasesEnforced: boolean;
  personalSyncEnabled: boolean;
  canary: boolean;
}

/**
 * SQL predicate for the project owner's persisted sharing preference.
 *
 * Missing and legacy settings rows keep the product's default-on behavior,
 * while an explicit opt-out revokes every non-owner authorization path. The
 * alias is limited to an SQL identifier because callers interpolate it into
 * security-sensitive statements.
 */
export function projectSharingPreferenceEnabledSql(
  projectAlias: string
): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(projectAlias)) {
    throw new Error('Project SQL alias must be an identifier.');
  }
  return `COALESCE((
    SELECT CASE WHEN json_valid(project_sharing_settings.settings_json)
      THEN json_extract(
        project_sharing_settings.settings_json,
        '$.collaboration.enabled'
      )
    END
    FROM user_settings project_sharing_settings
    WHERE project_sharing_settings.user_id = ${projectAlias}.user_id
  ), 1) = 1`;
}

/**
 * What an actor must still hold on a plaintext project when a statement
 * lands: any membership (`read`), the editor role (`edit`), or ownership.
 */
export type ProjectLiveAccessNeed = 'read' | 'edit' | 'owner';

/** A SQL boolean and the values its placeholders bind, in order. */
export interface ProjectLiveAccessPredicate {
  sql: string;
  bindings: unknown[];
}

/**
 * SQL predicate that holds while `actorUserId` still has `need` on the
 * project row aliased `projectAlias`, with the same rules as the Worker's
 * route check (`requireProjectRead` / `requireProjectEdit`): the owner, or —
 * with sharing on for this deployment or account — a current member of the
 * required role on a project that is not trashed, whose owner has not
 * switched sharing off.
 *
 * A route checks access before it awaits a caller-paced body or a slow
 * storage call; repeating this predicate inside the final statement means a
 * removal, a demotion or the owner's sharing switch that commits in that gap
 * refuses the write instead of letting the stale decision through. Pass the
 * environment the request's persistence service was built with (the
 * collaboration rollout), so both checks read the same switch.
 */
export function projectLiveAccessSql(
  env: CloudflareEnv,
  projectAlias: string,
  actorUserId: string,
  need: ProjectLiveAccessNeed
): ProjectLiveAccessPredicate {
  const sharingPreference = projectSharingPreferenceEnabledSql(projectAlias);
  const owner = `${projectAlias}.user_id = ?`;
  if (
    need === 'owner' ||
    !isCloudflareFeatureEnabled(env, 'PROJECT_SHARING_ENABLED')
  ) {
    return { sql: owner, bindings: [actorUserId] };
  }
  const roles = need === 'edit' ? `('editor')` : `('editor', 'viewer')`;
  return {
    sql: `(${owner} OR (
      ${projectAlias}.status != 'deleted'
      AND EXISTS (
        SELECT 1 FROM project_members live_member
        WHERE live_member.project_id = ${projectAlias}.id
          AND live_member.user_id = ?
          AND live_member.role IN ${roles}
      )
      AND ${sharingPreference}
    ))`,
    bindings: [actorUserId, actorUserId]
  };
}

/**
 * `access` and, when the caller passes one, the condition that the session
 * which admitted the write is still live (`ProjectWriteOptions.sessionGuard`).
 */
function withWriteSessionGuard(
  access: ProjectLiveAccessPredicate,
  session: WriteSessionGuard | undefined
): ProjectLiveAccessPredicate {
  return session
    ? {
        sql: `(${access.sql} AND ${session.sql})`,
        bindings: [...access.bindings, ...session.bindings]
      }
    : access;
}

/**
 * ` AND (<session is live>)` for the statement that commits a write, with
 * its bindings; empty without a session (development authentication, and
 * the adapters' own follow-up work).
 */
function writeSessionFence(
  session: WriteSessionGuard | undefined
): ProjectLiveAccessPredicate {
  return session
    ? { sql: ` AND (${session.sql})`, bindings: [...session.bindings] }
    : { sql: '', bindings: [] };
}

/** Names the admitting session to a project's room (`trustedAdmittedIdentity`). */
function roomCredentialHeaders(
  session: WriteSessionGuard | undefined
): Record<string, string> {
  return session?.roomCredential
    ? { 'x-openzcad-write-credential': session.roomCredential }
    : {};
}

/**
 * A NOT NULL value that is missing once the session ended, so the insert
 * holding it aborts together with its whole batch. For an insert whose
 * batch carries other rows: a WHERE would skip the insert and leave those
 * behind, and a check repeated per statement could straddle the expiry.
 * One bind follows the guard's: the value.
 */
function sessionBoundValue(
  session: WriteSessionGuard | undefined
): ProjectLiveAccessPredicate {
  return session
    ? {
        sql: `CASE WHEN (${session.sql}) THEN ? ELSE NULL END`,
        bindings: [...session.bindings]
      }
    : { sql: '?', bindings: [] };
}

/**
 * `EXISTS (...)` over one project by id with {@link projectLiveAccessSql}:
 * for a statement that does not already select from `projects`. With
 * `plaintext`, the project must also still be stored in plaintext (format 1,
 * migration 0031), for rows an encrypted project must never hold.
 */
export function projectLiveAccessExistsSql(
  env: CloudflareEnv,
  projectId: string,
  actorUserId: string,
  need: ProjectLiveAccessNeed,
  options: { plaintext?: boolean } = {}
): ProjectLiveAccessPredicate {
  const access = projectLiveAccessSql(env, 'live_project', actorUserId, need);
  const plaintext = options.plaintext
    ? ' AND COALESCE(live_project.storage_format, 1) = 1'
    : '';
  return {
    sql: `EXISTS (
      SELECT 1 FROM projects live_project
      WHERE live_project.id = ? AND ${access.sql}${plaintext}
    )`,
    bindings: [projectId, ...access.bindings]
  };
}

/**
 * Resolves the collaboration gates for one authenticated account. Global
 * flags remain available for later rollout, while the secret email allowlist
 * opens the complete viewer/editor/lease canary only for named accounts.
 */
export function projectCollaborationRollout(
  env: CloudflareEnv,
  email?: string
): ProjectCollaborationRollout {
  const normalizedEmail = email?.trim().toLowerCase();
  const canary = Boolean(
    normalizedEmail &&
    env.PROJECT_COLLABORATION_CANARY_EMAILS?.split(',').some(
      (candidate) => candidate.trim().toLowerCase() === normalizedEmail
    )
  );
  const sharingEnabled =
    isCloudflareFeatureEnabled(env, 'PROJECT_SHARING_ENABLED') || canary;
  return {
    sharingEnabled,
    editLeasesEnforced:
      isCloudflareFeatureEnabled(env, 'PROJECT_EDIT_LEASES_ENFORCED') || canary,
    personalSyncEnabled:
      isCloudflareFeatureEnabled(env, 'PROJECT_PERSONAL_SYNC_ENABLED') ||
      canary,
    canary
  };
}

/**
 * Whether one authenticated account may use the end-to-end encryption key
 * routes: the global flag, or the account's email on the canary allowlist.
 * Both default closed.
 */
export function isE2eeKeysEnabled(env: CloudflareEnv, email?: string): boolean {
  if (isCloudflareFeatureEnabled(env, 'E2EE_KEYS_ENABLED')) return true;
  const normalizedEmail = email?.trim().toLowerCase();
  return Boolean(
    normalizedEmail &&
    env.E2EE_CANARY_EMAILS?.split(',').some(
      (candidate) => candidate.trim().toLowerCase() === normalizedEmail
    )
  );
}

/**
 * Whether one authenticated account may use encrypted projects (ADR-024
 * Phase 4). Requires the key routes for the account (`isE2eeKeysEnabled`,
 * which is where the E2EE_CANARY_EMAILS allowlist applies) and the
 * E2EE_PROJECTS_ENABLED flag itself, so a canary account sees nothing new
 * until the flag is deliberately turned on. Both default closed.
 */
export function isE2eeProjectsEnabled(
  env: CloudflareEnv,
  email?: string
): boolean {
  return (
    isCloudflareFeatureEnabled(env, 'E2EE_PROJECTS_ENABLED') &&
    isE2eeKeysEnabled(env, email)
  );
}

/**
 * Whether one authenticated account may move its plaintext projects to
 * encrypted storage (ADR-024 Phase 7): encrypted projects must be open to it
 * (`isE2eeProjectsEnabled`) and E2EE_MIGRATION_ENABLED itself must be on.
 * All three default closed.
 */
export function isE2eeMigrationEnabled(
  env: CloudflareEnv,
  email?: string
): boolean {
  return (
    isCloudflareFeatureEnabled(env, 'E2EE_MIGRATION_ENABLED') &&
    isE2eeProjectsEnabled(env, email)
  );
}

/**
 * Whether one authenticated account may turn an encrypted project back into
 * plaintext (ADR-024 Phase 7, slice 7-3, the beta-only reverse path):
 * migration must be open to it (`isE2eeMigrationEnabled`) and
 * E2EE_REVERSE_ENABLED itself must be on. All default closed.
 *
 * Phase 8, slice 8-1: closed again wherever encryption is the default
 * (`isE2eeDefaultOn`), as if E2EE_REVERSE_ENABLED were off for the account:
 * no decrypt start, cutover or staging write, and the sweep abandons the
 * account's decrypt stagings.
 */
export function isE2eeReverseEnabled(
  env: CloudflareEnv,
  email?: string
): boolean {
  return (
    isCloudflareFeatureEnabled(env, 'E2EE_REVERSE_ENABLED') &&
    isE2eeMigrationEnabled(env, email) &&
    !isE2eeDefaultOn(env, email) &&
    !isCloudflareFeatureEnabled(env, 'E2EE_PLAINTEXT_FROZEN')
  );
}

/**
 * Whether end-to-end encryption is the default for one authenticated account
 * (ADR-024 Phase 8, slice 8-1): E2EE_DEFAULT_ON must be on and migration must
 * be open to the account (`isE2eeMigrationEnabled`), so the key routes,
 * encrypted projects and migration are all available before plaintext
 * creation closes. All default closed.
 */
export function isE2eeDefaultOn(env: CloudflareEnv, email?: string): boolean {
  return (
    isCloudflareFeatureEnabled(env, 'E2EE_DEFAULT_ON') &&
    isE2eeMigrationEnabled(env, email)
  );
}

/**
 * Whether E2EE_PQ_SWITCH_CANARY_EMAILS names this account. The whole value
 * `*` (after trimming) names every account; otherwise it is a comma list of
 * emails, compared trimmed and lower-cased. Missing or empty names nobody,
 * so turning the global flag on without the secret opens the switch to no
 * one. A list with `*` anywhere else in it (`*, a@x.test`, `*,`) is a
 * misconfiguration and names nobody: narrowing an all-account rollout by
 * adding a name must never leave it open to everyone, because a switch
 * cannot be undone. The deployment preflight refuses such a list in vars.
 */
export function isE2eePqSwitchCanary(
  env: CloudflareEnv,
  email?: string
): boolean {
  const value = (env.E2EE_PQ_SWITCH_CANARY_EMAILS ?? '').trim();
  if (value === '*') return true;
  if (value.includes('*')) return false;
  const entries = value
    .split(',')
    .map((candidate) => candidate.trim().toLowerCase())
    .filter(Boolean);
  const normalizedEmail = email?.trim().toLowerCase();
  return Boolean(normalizedEmail && entries.includes(normalizedEmail));
}

/**
 * Whether one authenticated account may start the post-quantum switch
 * (ADR-024 stage b): the key routes must be open to it
 * (`isE2eeKeysEnabled`), E2EE_PQ_SWITCH_ENABLED must be on, and
 * E2EE_PQ_SWITCH_CANARY_EMAILS must name it (or be exactly `*`). All three default
 * closed, and the canary list only narrows the flag: unlike
 * E2EE_CANARY_EMAILS it never opens anything while the flag is off.
 *
 * This decides new switches only. An account that already wrote its PQ
 * floor keeps every hybrid path whatever this answers (the switch is one
 * way): the Worker refuses only a write that would create a floor
 * (`requirePqSwitchOpen` in `apps/web/worker/e2eePqSwitchGate.ts`).
 */
export function isE2eePqSwitchEnabled(
  env: CloudflareEnv,
  email?: string
): boolean {
  return (
    isCloudflareFeatureEnabled(env, 'E2EE_PQ_SWITCH_ENABLED') &&
    isE2eeKeysEnabled(env, email) &&
    isE2eePqSwitchCanary(env, email)
  );
}

/** Global and fail closed even if another rollout flag is misconfigured. */
export function assertPlaintextWritesAllowed(env: CloudflareEnv): void {
  if (isCloudflareFeatureEnabled(env, 'E2EE_PLAINTEXT_FROZEN'))
    throw new PlaintextProjectFrozenError();
}

/**
 * Probes a schema object once per D1 binding (one per isolate). A proven
 * answer of "installed" is kept for the isolate's life; "missing" is kept
 * for a minute, so a migration applied later is noticed without a redeploy
 * and a database without it costs one cheap pragma read a minute, not one
 * per request. A probe that fails is neither: it throws and caches nothing,
 * so a format-sensitive caller fails closed rather than reading an encrypted
 * row as plaintext, and the next request probes again.
 */
export function cachedSchemaProbe(
  sql: string,
  installed: (row: Record<string, unknown> | null) => boolean,
  missingTtlMs = 60_000
): (db: D1Database | undefined) => Promise<boolean> {
  const ready = new WeakSet<D1Database>();
  const missingUntil = new WeakMap<D1Database, number>();
  return async (db) => {
    if (!db) return false;
    if (ready.has(db)) return true;
    if ((missingUntil.get(db) ?? 0) > Date.now()) return false;
    const found = installed(
      await db.prepare(sql).bind().first<Record<string, unknown>>()
    );
    if (found) {
      ready.add(db);
      missingUntil.delete(db);
    } else {
      missingUntil.set(db, Date.now() + missingTtlMs);
    }
    return found;
  };
}

/** Whether migration 0056's project instances are installed. */
export const isProjectInstanceReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'table' AND name = 'project_instances'`,
  (row) => row?.ready === 1
);

/**
 * The instance (migration 0056) of the project now stored under `projectId`:
 * which generation of a client-minted id it is. Null when the project is
 * gone or the migration is not installed.
 */
export async function projectInstanceId(
  db: D1Database,
  projectId: string
): Promise<string | null> {
  if (!(await isProjectInstanceReady(db))) return null;
  const row = await db
    .prepare('SELECT instance_id FROM project_instances WHERE project_id = ?')
    .bind(projectId)
    .first<{ instance_id: string }>();
  return row?.instance_id ?? null;
}

/** Whether migration 0055's pending R2 objects are installed. */
export const isPendingObjectStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'table' AND name = 'r2_pending_objects'`,
  (row) => row?.ready === 1
);

/** Which bucket a pending object (migration 0055) lives in. */
export type PendingObjectBucket = 'project-storage' | 'artifacts';

/** The buckets a drain of pending objects deletes from. */
export type PendingObjectBuckets = Partial<
  Record<PendingObjectBucket, { delete(key: string): Promise<unknown> } | null>
>;

/** Pending objects one project may hold at once (each write admits one). */
export const PENDING_OBJECTS_PER_PROJECT = 8;

/**
 * Pending objects one account may hold at once, across its projects and
 * copies (migration 0055's admission trigger holds the same number): two
 * copies of the most files one copy may list.
 */
export const PENDING_OBJECTS_PER_ACCOUNT = 2_400;

/**
 * Whether `recordPendingObject` recorded the key, or why not:
 * - `project-full`: the project already holds `cap` pending objects;
 * - `account-full`: the account's pending objects would exceed its storage
 *   allowance in bytes, or `PENDING_OBJECTS_PER_ACCOUNT` records;
 * - `too-large`: this attempt's own objects would exceed the allowance, so
 *   its rows could never commit;
 * - `key-deleting`: a cleanup holds a fresh claim on the key and may be
 *   about to delete it (retry once it is done);
 * - `owner-gone`: the account it is charged to no longer exists (its full
 *   erasure completed after this write was admitted);
 * - `revoked`: the write's own authority (`authority`) no longer holds:
 *   its session ended, or an erasure of its account began or completed.
 */
export type PendingObjectAdmission =
  | 'recorded'
  | 'project-full'
  | 'account-full'
  | 'too-large'
  | 'key-deleting'
  | 'owner-gone'
  | 'revoked';

/**
 * Records that `attempt` is about to put `key` (migration 0055), before the
 * put: from then on no cleanup can claim the key while the record stands,
 * and the row that names the key clears it. The record is charged to
 * `ownerUserId` for `bytes`. Migration 0055's trigger refuses it in the
 * same statement while a cleanup holds a fresh claim on the key, or once
 * the account's pending objects would exceed its allowance; with `cap`,
 * it is also refused once the project already holds that many pending
 * objects in `bucket`, so failed writes cannot accumulate stored bytes
 * without bound. Only `recorded` lets the caller put the object.
 */
export async function recordPendingObject(
  db: D1Database,
  input: {
    key: string;
    attempt: string;
    projectId: string;
    ownerUserId: string;
    bytes: number;
    bucket: PendingObjectBucket;
    cap?: number;
    /**
     * The write's own authority (its session and erasure fence): one SQL
     * condition with `?` placeholders. The record is admitted only while
     * it holds, in the INSERT itself, so a write whose session an erasure
     * revoked admits nothing, even once the account is created again
     * under the same id.
     */
    authority?: { sql: string; binds: readonly unknown[] };
  }
): Promise<PendingObjectAdmission> {
  let result: Awaited<ReturnType<D1PreparedStatement['run']>>;
  try {
    result = await db
      .prepare(
        `INSERT INTO r2_pending_objects
           (object_key, attempt, project_id, owner_user_id, object_bytes,
            bucket, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM r2_pending_objects
                WHERE project_id = ? AND bucket = ?) < ?
           AND ${input.authority?.sql ?? '1'}`
      )
      .bind(
        input.key,
        input.attempt,
        input.projectId,
        input.ownerUserId,
        input.bytes,
        input.bucket,
        Date.now(),
        input.projectId,
        input.bucket,
        input.cap ?? Number.MAX_SAFE_INTEGER,
        ...(input.authority?.binds ?? [])
      )
      .run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('r2_pending_owner_gone')) return 'owner-gone';
    if (message.includes('r2_key_deleting')) return 'key-deleting';
    if (message.includes('r2_pending_attempt_quota')) return 'too-large';
    if (message.includes('r2_pending_account_limit')) return 'account-full';
    throw error;
  }
  if ((result.meta?.changes ?? 0) >= 1) return 'recorded';
  // Refused by the cap or by the write's authority: which one only shapes
  // the answer; the INSERT itself admitted nothing either way.
  if (
    input.authority &&
    !(await db
      .prepare(`SELECT 1 AS held WHERE ${input.authority.sql}`)
      .bind(...input.authority.binds)
      .first<{ held: number }>())
  ) {
    return 'revoked';
  }
  return 'project-full';
}

/** Drops `attempt`'s records of `keys` once their objects are gone. */
export async function forgetPendingObjects(
  db: D1Database,
  attempt: string,
  keys: readonly string[]
): Promise<void> {
  if (!keys.length || !(await isPendingObjectStorageReady(db))) return;
  await db
    .prepare(
      `DELETE FROM r2_pending_objects WHERE attempt = ?
         AND object_key IN (SELECT value FROM json_each(?))`
    )
    .bind(attempt, JSON.stringify(keys))
    .run();
}

/**
 * Pending objects older than this belong to no write still in flight: no
 * write may commit a record this old (`PENDING_OBJECT_COMMIT_DEADLINE_MS`).
 */
export const PENDING_OBJECT_GRACE_MS = 60 * 60 * 1000;

/**
 * How long after its record (`created_at`) a write may still commit the
 * object it put (#2628): a quarter hour inside `PENDING_OBJECT_GRACE_MS`.
 * A commit requires each of its records younger than this, and an aged
 * drain (the scheduled sweep among them) reclaims only records at least
 * the grace old, both judged by D1's clock (`PENDING_OBJECT_CLOCK_SQL`) in
 * the statement itself. That clock only moves forward between the two, so
 * a record the sweep may reclaim can never commit again, and one that can
 * still commit is never reclaimed: a request stalled past the deadline
 * commits nothing and the sweep removes its upload, instead of the sweep
 * deleting an object a late commit then names.
 */
export const PENDING_OBJECT_COMMIT_DEADLINE_MS = 45 * 60 * 1000;

/**
 * D1's own clock, in milliseconds (whole seconds), as migration 0055's
 * triggers read it: the one clock both the commit deadline and the aged
 * drain judge a record's age by (#2628). A Worker's `Date.now()` is read
 * before its statement reaches D1, so a batch stalled in between would be
 * judged by a time already past, and two Workers' clocks may disagree.
 * `created_at` itself is stamped by the recording Worker; a skew there
 * shifts a record's deadline and its grace alike, never one into the other.
 */
export const PENDING_OBJECT_CLOCK_SQL = `(CAST(strftime('%s', 'now') AS INTEGER) * 1000)`;

/**
 * Inside a commit's batch, before the rows that name its objects: aborts
 * the whole batch (`r2_object_not_pending`) unless every listed record
 * (object key, attempt) still exists, still attached to a project, and is
 * younger than `PENDING_OBJECT_COMMIT_DEADLINE_MS` by D1's clock (#2628).
 * One statement: migration 0055's `r2_pending_objects_required` check gets
 * the record's own attempt while the record is within the deadline, and
 * otherwise the empty attempt, which no record has (its CHECK), so it
 * refuses. Writes nothing.
 */
export function requirePendingObjectsStatement(
  db: D1Database,
  records: readonly (readonly [key: string, attempt: string])[]
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO r2_pending_objects_required (object_key, attempt)
       SELECT json_extract(d.value, '$[0]'),
         CASE WHEN EXISTS (
           SELECT 1 FROM r2_pending_objects p
           WHERE p.object_key = json_extract(d.value, '$[0]')
             AND p.attempt = json_extract(d.value, '$[1]')
             AND p.created_at > ${PENDING_OBJECT_CLOCK_SQL} - ?2
         ) THEN json_extract(d.value, '$[1]') ELSE '' END
       FROM json_each(?1) d`
    )
    .bind(JSON.stringify(records), PENDING_OBJECT_COMMIT_DEADLINE_MS);
}

/**
 * The commit deadline alone (#2628), for writes whose rows already require
 * their records by another check (an encrypted version's body, through
 * migration 0055's `r2_pending_version_body_required` trigger): aborts the
 * batch (`r2_object_not_pending`) only when a listed record is still
 * attached and no longer younger than `PENDING_OBJECT_COMMIT_DEADLINE_MS`
 * by D1's clock, and only while `gate` (the write's own fence) holds. A
 * record that is missing or detached, or a write its fence refuses, is
 * left to those existing checks and answers exactly as before. Writes
 * nothing.
 */
export function refuseExpiredPendingObjectsStatement(
  db: D1Database,
  records: readonly (readonly [key: string, attempt: string])[],
  gate: { sql: string; binds: readonly unknown[] } = { sql: '1', binds: [] }
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO r2_pending_objects_required (object_key, attempt)
       SELECT json_extract(d.value, '$[0]'), ''
       FROM json_each(?) d
       WHERE EXISTS (
           SELECT 1 FROM r2_pending_objects p
           WHERE p.object_key = json_extract(d.value, '$[0]')
             AND p.attempt = json_extract(d.value, '$[1]')
             AND p.project_id <> ''
             AND p.created_at <= ${PENDING_OBJECT_CLOCK_SQL} - ?
         )
         AND ${gate.sql}`
    )
    .bind(
      JSON.stringify(records),
      PENDING_OBJECT_COMMIT_DEADLINE_MS,
      ...gate.binds
    );
}

/**
 * Deletes the R2 objects that failed writes left recorded as pending
 * (migration 0055), each under a key claim (fenced on `fence` when given),
 * then their records: those of `projectId`, or with null the oldest of any
 * project (the scheduled sweep). Only records at least `olderThanMs` old,
 * by D1's clock (`PENDING_OBJECT_CLOCK_SQL`, #2628): a younger one may
 * belong to a write still in flight. Without `olderThanMs` (a purge of a
 * project no write can commit to any more), every record recorded so far.
 * True while more are left.
 */
export async function drainPendingObjects(
  db: D1Database,
  buckets: PendingObjectBuckets,
  projectId: string | null,
  options: {
    olderThanMs?: number;
    fence?: { sql: string; binds: readonly unknown[] };
    limit?: number;
    /** Only records charged to this account. */
    ownerUserId?: string;
  } = {}
): Promise<boolean> {
  if (!(await isPendingObjectStorageReady(db))) return false;
  const limit = options.limit ?? 64;
  // An aged drain judges age by D1's clock, as a commit judges its
  // deadline (#2628); a purge of every record keeps the Worker's time.
  const aged = (options.olderThanMs ?? 0) > 0;
  const cutoff = aged ? options.olderThanMs! : Date.now();
  const cutoffSql = (bind: string) =>
    aged ? `${PENDING_OBJECT_CLOCK_SQL} - ${bind}` : bind;
  const { results } = await db
    .prepare(
      `SELECT object_key, attempt, bucket, created_at FROM r2_pending_objects
       WHERE ${projectId === null ? '?1 IS NULL' : 'project_id = ?1'}
         AND created_at <= ${cutoffSql('?2')}${
           options.ownerUserId === undefined ? '' : ' AND owner_user_id = ?4'
         }
       ORDER BY created_at LIMIT ?3`
    )
    .bind(
      projectId,
      cutoff,
      limit + 1,
      ...(options.ownerUserId === undefined ? [] : [options.ownerUserId])
    )
    .all<{
      object_key: string;
      attempt: string;
      bucket: PendingObjectBucket;
      created_at: number;
    }>();
  const rows = (results ?? []).slice(0, limit);
  if (!rows.length) return false;
  // Every attempt abandoned as long as these on the same keys (two failed
  // rollbacks of one copy each left a record, and each blocked the other's
  // claim): none of them keeps a key alive against this drain.
  const { results: abandoned } = await db
    .prepare(
      `SELECT DISTINCT attempt FROM r2_pending_objects
       WHERE object_key IN (SELECT value FROM json_each(?1))
         AND created_at <= ${cutoffSql('?2')}`
    )
    .bind(
      JSON.stringify([...new Set(rows.map((row) => row.object_key))]),
      cutoff
    )
    .all<{ attempt: string }>();
  const claim = await claimObjectKeysForDelete(
    db,
    rows.map((row) => row.object_key),
    {
      pending: [
        ...new Set([
          ...rows.map((row) => row.attempt),
          ...(abandoned ?? []).map((row) => row.attempt)
        ])
      ]
    },
    options.fence
  );
  try {
    const deleted = new Set<string>();
    for (const bucket of ['project-storage', 'artifacts'] as const) {
      const target = buckets[bucket];
      const keys = rows
        .filter((row) => row.bucket === bucket)
        .map((row) => row.object_key);
      if (!target || !keys.length) continue;
      for (const key of (await claim.deleteObjects(target, keys)).deleted) {
        deleted.add(key);
      }
    }
    // Deleted, or not claimable for a reason that keeps the object
    // tracked: a row names it (a committed row cleared its records with
    // its commit), or a younger attempt's record still does. Contended
    // keys and failed or lapsed deletes keep their records for a retry.
    const done = rows.filter(
      (row) =>
        deleted.has(row.object_key) ||
        (!claim.keys.has(row.object_key) &&
          !claim.contended.has(row.object_key))
    );
    if (done.length) {
      await db.batch(
        settlePendingRecords(
          db,
          done.map((row) => [row.object_key, row.attempt, row.created_at]),
          options.fence
        )
      );
    }
    return (results ?? []).length > limit || done.length < rows.length;
  } finally {
    await claim.release();
  }
}

/**
 * The project a pending record left behind by a removed project is filed
 * under: no project id is empty, so no project's listing, cap or cleanup
 * reaches it again, and only the scheduled sweep (which lists every
 * project's records by age) reclaims it.
 */
export const DETACHED_PENDING_PROJECT = '';

/**
 * The account a pending record is charged to once its account was erased:
 * no account's id, so the record (kept, detached, until the sweep reclaims
 * its key) names no erased account.
 */
export const ERASED_PENDING_OWNER = '';

/**
 * For an account's full erasure, inside its final batch: every pending
 * record charged to `userId` is detached (no write of the erased account
 * may commit any longer) and stops naming the account. Each still tracks
 * its key, so the scheduled sweep reclaims bytes a write still putting
 * them may yet store.
 */
export function erasePendingObjectOwnerStatement(
  db: D1Database,
  userId: string
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE r2_pending_objects SET project_id = ?, owner_user_id = ?
       WHERE owner_user_id = ?`
    )
    .bind(DETACHED_PENDING_PROJECT, ERASED_PENDING_OWNER, userId);
}

/**
 * Settles pending records whose objects a cleanup reclaimed, by primary
 * key (one index lookup each, never a scan): records old enough that no
 * write can still be in flight (`PENDING_OBJECT_GRACE_MS`) go; younger ones
 * stay, detached from their project. A delete that overtook a put still
 * in flight proves nothing: the put may land after it and store the bytes
 * again, so the record keeps tracking the key until the sweep finds it
 * aged, claims the key and deletes it once more.
 */
function settlePendingRecords(
  db: D1Database,
  records: readonly (readonly [string, string, number])[],
  fence?: { sql: string; binds: readonly unknown[] }
): D1PreparedStatement[] {
  const cutoff = Date.now() - PENDING_OBJECT_GRACE_MS;
  const pairs = (aged: boolean) =>
    JSON.stringify(
      records
        .filter(([, , createdAt]) => createdAt <= cutoff === aged)
        .map(([key, attempt]) => [key, attempt])
    );
  const listed = `(object_key, attempt) IN (
      SELECT json_extract(d.value, '$[0]'), json_extract(d.value, '$[1]')
      FROM json_each(?) d)${fence ? ` AND ${fence.sql}` : ''}`;
  return [
    db
      .prepare(`DELETE FROM r2_pending_objects WHERE ${listed}`)
      .bind(pairs(true), ...(fence?.binds ?? [])),
    db
      .prepare(`UPDATE r2_pending_objects SET project_id = ? WHERE ${listed}`)
      .bind(DETACHED_PENDING_PROJECT, pairs(false), ...(fence?.binds ?? []))
  ];
}

/** Whether migration 0050's R2 key tombstones are installed. */
export const isR2KeyTombstoneReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'table' AND name = 'r2_key_tombstones'`,
  (row) => row?.ready === 1
);

/**
 * How long a key claim blocks writers (migration 0050's triggers). Only
 * once it has lapsed can another claim on the key be taken, or a row
 * naming it inserted.
 */
export const R2_KEY_TOMBSTONE_TTL_MS = 60 * 60 * 1000;

/**
 * How long after taking its claim a deleter may still start an R2 delete
 * under it. Every delete starts inside this window, right after a re-read
 * of the stored claim, so it is issued at least
 * `R2_KEY_TOMBSTONE_TTL_MS - R2_KEY_DELETE_WINDOW_MS` (45 minutes) before
 * any writer can reuse its key: far longer than one R2 call of a Worker
 * invocation can stay in flight.
 */
export const R2_KEY_DELETE_WINDOW_MS = 15 * 60 * 1000;

/** Rows a deleter is removing: they do not keep their own keys alive. */
export interface OwnObjectRows {
  readonly uploadSessions?: readonly string[];
  readonly blobs?: readonly string[];
  /**
   * Encrypted blobs a garbage collector listed in state `deleting`, by row
   * identity: only a row that is still that very row (blob id and
   * `created_at`), still `deleting`, is exempt. A committed re-upload of the
   * same blob id, a newer row under the same key, keeps the key alive.
   */
  readonly deletingBlobs?: readonly {
    readonly blobId: string;
    readonly createdAt: string;
  }[];
  readonly assets?: readonly string[];
  readonly artifacts?: readonly string[];
  readonly documentObjects?: readonly string[];
  /** Encrypted versions whose bodies are being dropped, by row key. */
  readonly versions?: readonly {
    readonly projectId: string;
    readonly documentVersion: number;
  }[];
  /**
   * Whole projects being destroyed: every row of theirs is exempt. Pass
   * only with a fence that holds just while that very generation of each
   * project is being destroyed (its cleanup claim), so the rows of a
   * project recreated under the same id are never treated as the
   * deleter's own.
   */
  readonly projects?: readonly string[];
  /**
   * Write attempts whose pending records (migration 0055) the deleter is
   * removing: their records do not keep their keys alive. Any other
   * attempt's record does, for the write is still in flight.
   */
  readonly pending?: readonly string[];
}

/** What `ObjectKeyClaim.deleteObjects` did, key by key. */
export interface ClaimedDeleteOutcome {
  /** Deleted from R2. */
  readonly deleted: ReadonlySet<string>;
  /** The R2 delete failed; the claim is left settling on these keys. */
  readonly failed: ReadonlyMap<string, unknown>;
  /**
   * Not deleted: the claim was no longer held, or its delete window had
   * passed. Keep their rows; a later pass claims them again.
   */
  readonly lapsed: ReadonlySet<string>;
}

/** The keys a deleter may remove from R2, until it releases them. */
export interface ObjectKeyClaim {
  /** Keys this claim holds. */
  readonly keys: ReadonlySet<string>;
  /**
   * Keys not claimed because another deleter holds a fresh claim on them
   * (not because a row names them). Keep their rows for a retry: that
   * deleter may yet fail. A claim an earlier failed delete left settling
   * is taken over instead, so it never makes a key contended.
   */
  readonly contended: ReadonlySet<string>;
  /**
   * Deletes `keys` (default: every claimed key) from R2. Immediately before
   * starting, it re-reads the claim and skips any key it no longer holds
   * inside the delete window; it then waits for every started delete to
   * settle, so no delete is still in flight when the claim is released.
   */
  deleteObjects(
    bucket: { delete(key: string): Promise<unknown> },
    keys?: Iterable<string>
  ): Promise<ClaimedDeleteOutcome>;
  /**
   * Releases the claim, except on keys whose R2 delete failed, now or in
   * a claim this one took over: a failed call may still remove the bytes,
   * so those are left settling and keep blocking writers until the claim
   * lapses on its own. Any later cleanup may take them over.
   */
  release(): Promise<void>;
}

/** A claimed R2 delete that failed or could not run yet: retry later. */
export class ObjectKeyDeleteRetryError extends ProjectObjectStorageError {
  constructor(
    message = 'Stored objects are still being removed. Try again later.'
  ) {
    super(message);
    this.name = 'ObjectKeyDeleteRetryError';
  }
}

/**
 * Throws when a claimed delete pass left work for a retry: an R2 delete
 * failed (with its error), a claim lapsed, or another deleter holds a key.
 */
export function assertClaimedDeleteComplete(
  claim: ObjectKeyClaim,
  outcome: ClaimedDeleteOutcome
): void {
  for (const failure of outcome.failed.values()) {
    throw failure instanceof Error ? failure : new ObjectKeyDeleteRetryError();
  }
  if (outcome.lapsed.size || claim.contended.size) {
    throw new ObjectKeyDeleteRetryError();
  }
}

function settledClaim(
  keys: ReadonlySet<string>,
  contended: ReadonlySet<string>,
  claimedAt: number,
  verify: (keys: readonly string[]) => Promise<Set<string>>,
  release: (keep: readonly string[]) => Promise<void>
): ObjectKeyClaim {
  const failedKeys = new Set<string>();
  return {
    keys,
    contended,
    async deleteObjects(bucket, requested = keys) {
      const wanted = [...new Set(requested)].filter((key) => keys.has(key));
      const held = wanted.length ? await verify(wanted) : new Set<string>();
      const lapsed = new Set<string>();
      const started: { key: string; result: Promise<unknown> }[] = [];
      for (const key of wanted) {
        // The window is checked again as each delete starts.
        if (
          !held.has(key) ||
          Date.now() - claimedAt >= R2_KEY_DELETE_WINDOW_MS
        ) {
          lapsed.add(key);
          continue;
        }
        started.push({
          key,
          result: (async () => bucket.delete(key))()
        });
      }
      const settled = await Promise.allSettled(
        started.map((entry) => entry.result)
      );
      const deleted = new Set<string>();
      const failed = new Map<string, unknown>();
      settled.forEach((result, index) => {
        const key = started[index]!.key;
        if (result.status === 'fulfilled') {
          deleted.add(key);
        } else {
          failed.set(key, result.reason);
          failedKeys.add(key);
        }
      });
      return { deleted, failed, lapsed };
    },
    release: () => release([...failedKeys])
  };
}

/**
 * Claims `keys` for deletion (migration 0050's protocol), in one statement:
 * a key is claimed only while `fence` holds (one SQL condition and its
 * binds, which must use `?` placeholders only) and no row other than `own`
 * names it. Delete from R2 only through `deleteObjects`, then remove the
 * rows, then `release()`. While a claim is fresh, no new row can name its
 * key, so the delete can never remove bytes a newer row stores. Before
 * migration 0050 every key is returned, as before.
 */
export async function claimObjectKeysForDelete(
  db: D1Database,
  keys: readonly string[],
  own: OwnObjectRows = {},
  fence?: { sql: string; binds: readonly unknown[] }
): Promise<ObjectKeyClaim> {
  const unique = [...new Set(keys)];
  const claimedAt = Date.now();
  if (!unique.length || !(await isR2KeyTombstoneReady(db))) {
    // Before migration 0050 there is nothing to hold or re-read.
    return settledClaim(
      new Set(unique),
      new Set(),
      claimedAt,
      async (wanted) => new Set(wanted),
      async () => {}
    );
  }
  const token = crypto.randomUUID();
  const pendingReady = await isPendingObjectStorageReady(db);
  const listed = JSON.stringify(unique);
  const ids = (values?: readonly string[]) => JSON.stringify(values ?? []);
  // A claim that outlived its deleter blocks nothing; it is dropped here
  // so the key can be claimed again.
  await db
    .prepare(
      `DELETE FROM r2_key_tombstones WHERE created_at <= ?
       AND object_key IN (SELECT value FROM json_each(?))`
    )
    .bind(claimedAt - R2_KEY_TOMBSTONE_TTL_MS, listed)
    .run();
  await db
    .prepare(
      `INSERT INTO r2_key_tombstones (object_key, token, created_at)
       SELECT k.value, ?1, ?2 FROM json_each(?3) k
       WHERE NOT EXISTS (SELECT 1 FROM upload_sessions s
                         WHERE s.object_key = k.value
                           AND s.id NOT IN (SELECT value FROM json_each(?4))
                           AND s.project_id NOT IN (SELECT value FROM json_each(?11)))
         AND NOT EXISTS (SELECT 1 FROM e2ee_content_blobs b
                         WHERE b.object_key = k.value
                           AND b.blob_id NOT IN (SELECT value FROM json_each(?5))
                           AND b.project_id NOT IN (SELECT value FROM json_each(?11))
                           AND NOT (b.state = 'deleting' AND EXISTS (
                             SELECT 1 FROM json_each(?9) d
                             WHERE json_extract(d.value, '$[0]') = b.blob_id
                               AND json_extract(d.value, '$[1]') = b.created_at)))
         AND NOT EXISTS (SELECT 1 FROM project_storage_assets a
                         WHERE a.object_key = k.value
                           AND a.id NOT IN (SELECT value FROM json_each(?6))
                           AND a.project_id NOT IN (SELECT value FROM json_each(?11)))
         AND NOT EXISTS (SELECT 1 FROM artifacts f
                         WHERE f.object_key = k.value
                           AND f.id NOT IN (SELECT value FROM json_each(?7))
                           AND f.project_id NOT IN (SELECT value FROM json_each(?11)))
         AND NOT EXISTS (SELECT 1 FROM project_document_objects o
                         WHERE o.object_key = k.value
                           AND o.id NOT IN (SELECT value FROM json_each(?8))
                           AND o.project_id NOT IN (SELECT value FROM json_each(?11)))
         AND NOT EXISTS (SELECT 1 FROM e2ee_project_versions v
                         WHERE v.envelope_key = k.value
                           AND v.project_id NOT IN (SELECT value FROM json_each(?11))
                           AND NOT EXISTS (
                             SELECT 1 FROM json_each(?10) w
                             WHERE json_extract(w.value, '$[0]') = v.project_id
                               AND json_extract(w.value, '$[1]') = v.document_version))
         ${
           pendingReady
             ? `AND NOT EXISTS (SELECT 1 FROM r2_pending_objects q
                         WHERE q.object_key = k.value
                           AND q.project_id NOT IN (SELECT value FROM json_each(?11))
                           AND q.attempt NOT IN (SELECT value FROM json_each(?12)))`
             : ''
         }
         AND ${fence ? fence.sql : '1'}
       ON CONFLICT (object_key) DO UPDATE
         SET token = excluded.token, created_at = excluded.created_at
         WHERE r2_key_tombstones.settling = 1`
    )
    .bind(
      token,
      claimedAt,
      listed,
      ids(own.uploadSessions),
      ids(own.blobs),
      ids(own.assets),
      ids(own.artifacts),
      ids(own.documentObjects),
      JSON.stringify(
        (own.deletingBlobs ?? []).map((row) => [row.blobId, row.createdAt])
      ),
      JSON.stringify(
        (own.versions ?? []).map((row) => [row.projectId, row.documentVersion])
      ),
      ids(own.projects),
      ...(pendingReady ? [ids(own.pending)] : []),
      ...(fence?.binds ?? [])
    )
    .run();
  const { results } = await db
    .prepare(
      `SELECT object_key, token, settling FROM r2_key_tombstones
       WHERE object_key IN (SELECT value FROM json_each(?)) AND created_at > ?`
    )
    .bind(listed, Date.now() - R2_KEY_TOMBSTONE_TTL_MS)
    .all<{ object_key: string; token: string; settling: number }>();
  const claimed = new Set<string>();
  const contended = new Set<string>();
  for (const row of results ?? []) {
    if (row.token === token) claimed.add(row.object_key);
    else if (!row.settling) contended.add(row.object_key);
  }
  return settledClaim(
    claimed,
    contended,
    claimedAt,
    async (wanted) => {
      const { results: held } = await db
        .prepare(
          `SELECT object_key FROM r2_key_tombstones
           WHERE token = ? AND created_at > ?
             AND object_key IN (SELECT value FROM json_each(?))`
        )
        .bind(
          token,
          Date.now() - R2_KEY_DELETE_WINDOW_MS,
          JSON.stringify(wanted)
        )
        .all<{ object_key: string }>();
      return new Set((held ?? []).map((row) => row.object_key));
    },
    async (failed) => {
      await db.batch([
        db
          .prepare(
            `UPDATE r2_key_tombstones SET settling = 1 WHERE token = ?
             AND object_key IN (SELECT value FROM json_each(?))`
          )
          .bind(token, JSON.stringify(failed)),
        db
          .prepare(
            'DELETE FROM r2_key_tombstones WHERE token = ? AND settling = 0'
          )
          .bind(token)
      ]);
    }
  );
}

/**
 * Whether migration 0031's `projects.storage_format` exists (ADR-024 Phase
 * 4). Ordinary project traffic must never depend on that migration: until
 * the column is there, no statement names it, every project is plaintext
 * (format 1), and every format guard passes.
 */
export const isProjectStorageFormatReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('projects')
   WHERE name = 'storage_format'`,
  (row) => row?.ready === 1
);

/**
 * Whether migration 0046's `project_share_links.label` exists. Share links
 * must not depend on it: until it is there, links are created, listed and
 * revoked without naming the column, every label reads null, and only a
 * rename is refused.
 */
/**
 * Whether migration 0059's `project_share_links.allow_comments` exists. Until
 * it does, every link reads as view or tweak only and a commenter link is
 * refused rather than created without comments.
 */
export const isShareLinkCommentsReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('project_share_links')
   WHERE name = 'allow_comments'`,
  (row) => row?.ready === 1
);

/**
 * Whether migration 0065's `project_share_links.frozen_document` exists.
 * Until it does, every link reads as sharing the live project and a link
 * without history is refused rather than created with it.
 */
export const isShareLinkHistoryReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('project_share_links')
   WHERE name = 'frozen_document'`,
  (row) => row?.ready === 1,
  // Never cache "missing": a stale answer would read another isolate's
  // frozen link as an ordinary one and drop its owner-only guards.
  0
);

/** Migration 0066's `e2ee_share_links.history`, for encrypted links. */
export const isE2eeShareLinkHistoryReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_share_links')
   WHERE name = 'history'`,
  (row) => row?.ready === 1,
  // Never cache "missing": a stale answer would read another isolate's
  // frozen link as an ordinary one and drop its owner-only guards.
  0
);

export const isShareLinkLabelReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('project_share_links')
   WHERE name = 'label'`,
  (row) => row?.ready === 1
);

/** The tables migration 0032 adds, children before their group row. */
export const E2EE_PROJECT_GROUP_TABLES = Object.freeze([
  'e2ee_key_archives',
  'e2ee_project_keys',
  'e2ee_project_leaves',
  'e2ee_mls_commits',
  'e2ee_project_groups'
] as const);

/**
 * Whether migration 0032's MLS group tables exist (ADR-024 Phase 4, solo
 * groups). Only the encrypted-project routes, project purge and account
 * erasure name them, and each asks this first, so a database without the
 * migration keeps serving ordinary traffic.
 */
export const isE2eeProjectGroupStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table' AND name IN
   ('e2ee_project_groups', 'e2ee_mls_commits', 'e2ee_project_leaves',
    'e2ee_project_keys', 'e2ee_key_archives')`,
  (row) => row?.ready === E2EE_PROJECT_GROUP_TABLES.length
);

/**
 * Migration 0048: each MLS Commit keeps its submitting device's signature.
 * Commits are refused (503) until it exists, since only signed Commits
 * count as a device removal's rotation.
 */
export const isE2eeCommitSignatureStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_mls_commits')
   WHERE name = 'sender_signature'`,
  (row) => row?.ready === 1
);

/**
 * Migration 0089: each key archive names its writer and the bytes its epoch
 * keeps. New epochs are refused (503) until it exists.
 */
export const isE2eeHistoryStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_key_archives')
   WHERE name IN ('writer_user_id', 'stored_bytes')`,
  (row) => row?.ready === 2
);

/** Migration 0044: account-authenticated MLS roots and membership state. */
export const isE2eeProjectAuthorityStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_project_authority')
   WHERE name IN ('user_id', 'project_id', 'sequence', 'account_key_generation',
     'account_key_sequence', 'signer_device_id', 'record', 'record_mac', 'signature', 'updated_at')`,
  (row) => row?.ready === 10
);

/** The tables migration 0033 adds (encrypted document versions). */
export const E2EE_PROJECT_VERSION_TABLES = Object.freeze([
  'e2ee_project_envelopes',
  'e2ee_project_revisions',
  'e2ee_project_versions'
] as const);

/**
 * Whether migration 0033's encrypted-version tables exist (ADR-024 Phase 4,
 * encrypted documents). Only the encrypted-project routes, the listing's
 * project-info attachment, project purge and account erasure name them,
 * each after asking this, so a database without the migration keeps
 * serving ordinary traffic.
 */
export const isE2eeProjectVersionStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table' AND name IN
   ('e2ee_project_versions', 'e2ee_project_revisions', 'e2ee_project_envelopes')`,
  (row) => row?.ready === E2EE_PROJECT_VERSION_TABLES.length
);

/** Detects collaborator accounting without hiding an incomplete migration. */
const isUploadSessionAdmissionReady = cachedSchemaProbe(
  `SELECT (SELECT COUNT(*) FROM pragma_table_info('upload_sessions')
     WHERE name IN ('initiator_user_id', 'initiator_membership_event_id'))
   + (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'trigger'
      AND name IN ('artifact_upload_collaborator_before_insert',
        'artifact_upload_capture_membership'))
   + (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'view'
      AND name IN ('artifact_upload_membership_events',
        'revoked_collaborator_upload_sessions')) AS ready`,
  (row) => {
    if (row && row.ready !== 0 && row.ready !== 6) {
      throw new ArtifactStorageError(
        'Upload session admission schema is incomplete.'
      );
    }
    return row?.ready === 6;
  },
  // Keep legacy uploads available until 0083 lands. Only cache readiness
  // once present so the new caps apply as soon as the migration is visible.
  0
);

/** The tables migration 0034 adds (encrypted content blobs), children first. */
export const E2EE_CONTENT_BLOB_TABLES = Object.freeze([
  'e2ee_version_blobs',
  'e2ee_content_blobs'
] as const);

/**
 * Whether migration 0034 is installed: its content blob tables and the
 * `upload_sessions.e2ee_blob_kind` marker (ADR-024 Phase 4, content blobs).
 * Ordinary uploads, artifact finalize, project purge, erasure and usage
 * name neither the column nor the tables before this answers yes, so a
 * database without the migration keeps serving them; only the encrypted
 * blob routes answer 503.
 */
export const isE2eeContentBlobStorageReady = cachedSchemaProbe(
  `SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN
     ('e2ee_content_blobs', 'e2ee_version_blobs'))
   + (SELECT COUNT(*) FROM pragma_table_info('upload_sessions')
      WHERE name = 'e2ee_blob_kind') AS ready`,
  (row) => row?.ready === E2EE_CONTENT_BLOB_TABLES.length + 1
);

/** Whether migration 0085 can attribute uploads and run the hourly sweep. */
export const isE2eePendingBlobBudgetReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'table' AND name = 'e2ee_blob_collection_cursor'`,
  (row) => row?.ready === 1,
  0
);

/** SQL for a blob named by a retained version or an indexed live envelope. */
export function e2eeBlobReferencedSql(blob: string, indexed = true): string {
  return `(EXISTS (
    SELECT 1 FROM e2ee_version_blobs refs
    JOIN e2ee_project_versions versions
      ON versions.project_id = refs.project_id
     AND versions.version_hash = refs.version_hash
    WHERE refs.project_id = ${blob}.project_id AND refs.blob_id = ${blob}.blob_id
      AND (versions.envelope_key IS NOT NULL OR versions.envelope_inline IS NOT NULL)
  )${
    indexed
      ? ` OR EXISTS (
    SELECT 1 FROM e2ee_project_envelopes e, json_each(e.blob_references, '$.ids') named
    WHERE e.project_id = ${blob}.project_id AND e.kind = 'project-info' AND e.scope = ''
      AND json_extract(e.blob_references, '$.sequence') = e.sequence
      AND named.value = ${blob}.blob_id
  ) OR EXISTS (
    SELECT 1 FROM e2ee_share_snapshots s, json_each(s.blob_references, '$.ids') named
    WHERE s.project_id = ${blob}.project_id
      AND json_extract(s.blob_references, '$.hash') = s.snapshot_hash
      AND named.value = ${blob}.blob_id
  )`
      : ''
  })`;
}

/** Unknown references must be indexed before deleting from a project. */
export function e2eeBlobReferencesUnindexedSql(projectId: string): string {
  return `(EXISTS (
    SELECT 1 FROM e2ee_project_envelopes e
    WHERE e.project_id = ${projectId} AND e.kind = 'project-info' AND e.scope = ''
      AND json_extract(e.blob_references, '$.sequence') IS NOT e.sequence
  ) OR EXISTS (
    SELECT 1 FROM e2ee_share_snapshots s
    WHERE s.project_id = ${projectId}
      AND json_extract(s.blob_references, '$.hash') IS NOT s.snapshot_hash
  ))`;
}

/** Enough for several maximum-size (128 MiB plus framing) encrypted imports. */
export const E2EE_EDITOR_PENDING_BLOB_BYTES = 1024 * 1024 * 1024;

/**
 * Whether migration 0036 is installed: identity-signed revocation cutoffs
 * and solo group resets (ADR-024 Phase 4, device removal). Only the
 * device-removal and reset routes, a device-list append that revokes a
 * device, project purge and account erasure name its tables, each after
 * asking this.
 */
export const isE2eeDeviceRemovalStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table' AND name IN
   ('e2ee_revocation_cutoffs', 'e2ee_group_resets')`,
  (row) => row?.ready === 2
);

/**
 * Whether migration 0037's contacts table exists (ADR-024 Phase 5, contacts
 * and verified pins). Only the contacts routes and account erasure name it,
 * each after asking this, so a database without the migration keeps
 * serving ordinary traffic and the other key routes.
 */
export const isE2eeContactStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'table' AND name = 'e2ee_contact_entries'`,
  (row) => row?.ready === 1
);

/**
 * Whether migration 0041's assistant-consent table exists (ADR-024 Phase 6,
 * slice 6-1). Only the consent routes, the assistant gate for encrypted
 * projects, project purge and account erasure name it, each after asking
 * this, so a database without the migration keeps serving ordinary traffic
 * and the assistant keeps refusing encrypted projects as before.
 */
export const isE2eeAssistantConsentStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_assistant_consents')
   WHERE name IN ('user_id', 'project_id', 'allowed', 'copy_version', 'route',
                  'record', 'record_mac', 'sequence', 'updated_at',
                  'revoked_at', 'consent_generation', 'previous_consent_generation')`,
  (row) => row?.ready === 12
);

/**
 * Whether migration 0086's live-agent-consent table exists (roadmap L21
 * slice B5). Only its routes, project purge, membership removal, the
 * reverse migration and account erasure name it, each after asking this.
 */
export const isE2eeLiveAgentConsentStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_live_agent_consents')
   WHERE name IN ('user_id', 'project_id', 'allowed', 'copy_version', 'route',
                  'record', 'record_mac', 'sequence', 'updated_at',
                  'revoked_at', 'consent_generation', 'previous_consent_generation')`,
  (row) => row?.ready === 12
);

/** The tables migration 0038 adds, children before the invitations. */
export const E2EE_INVITATION_TABLES = Object.freeze([
  'e2ee_welcomes',
  'e2ee_key_packages',
  'e2ee_invitations'
] as const);

/**
 * Whether migration 0038 is installed: invitations to encrypted projects,
 * their KeyPackages and Welcomes (ADR-024 Phase 5, slice 5-3a). Only the
 * encrypted invitation and KeyPackage routes, the Add form of a Commit,
 * contacts lookups, project purge and account erasure name its tables,
 * each after asking this; a failed probe answers "missing", so ordinary
 * traffic and plaintext invitations keep working without the migration.
 */
export const isE2eeInvitationStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table' AND name IN
   ('e2ee_invitations', 'e2ee_key_packages', 'e2ee_welcomes')`,
  (row) => row?.ready === E2EE_INVITATION_TABLES.length
);

/**
 * Whether migration 0054's signed-acceptance columns of `e2ee_invitations`
 * exist. Invitations must not depend on them: until they are there, no
 * statement names them, every acceptance reads null (so owners add
 * nobody), and only posting an acceptance answers 503.
 */
export const isE2eeInvitationAcceptanceReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_invitations')
   WHERE name IN ('acceptance_statement', 'acceptance_signature')`,
  (row) => row?.ready === 2
);

/**
 * Whether migration 0068's renewal trigger is installed: until it is,
 * migration 0038's trigger keeps every statement immutable, so only a
 * renewal of a pending invitation's statement answers 503.
 */
export const isE2eeInvitationRenewalReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master
   WHERE type = 'trigger' AND name = 'e2ee_invitation_statement_renewal'`,
  (row) => row?.ready === 1
);

/**
 * Whether migration 0039's proposal table exists (ADR-024 Phase 5, slice
 * 5-5: a departing member's SelfRemove, stored for another member to
 * commit). Only the proposal routes, the Commit route's settlement of
 * pending proposals, project purge and account erasure name it, each after
 * asking this; a failed probe answers "missing", so Commits, removals,
 * role changes and ordinary traffic keep working without the migration and
 * only leaving answers 503.
 */
export const isE2eeMlsProposalStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('e2ee_mls_proposals')
   WHERE name IN ('project_id', 'key_epoch', 'proposal_hash', 'kind',
                  'sender_user_id', 'sender_device_id', 'message',
                  'created_at', 'outcome', 'settled_key_epoch')`,
  (row) => row?.ready === 10
);

/** All share snapshots of one project, including unreferenced replacements. */
export function e2eeShareSnapshotPrefix(projectId: string): string {
  return `e2ee/${projectId}/s/`;
}

/** The tables migration 0040 adds, children before the links. */
export const E2EE_SHARE_LINK_TABLES = Object.freeze([
  'e2ee_share_snapshots',
  'e2ee_share_keys',
  'e2ee_share_links'
] as const);

/**
 * Whether migration 0040 is installed: share links of encrypted projects
 * (ADR-024 Phase 5, slice 5-10): links, share-key wraps, snapshots and
 * share delegations. Only the encrypted share-link routes, the anonymous
 * encrypted share route, project purge and account erasure name its
 * tables, each after asking this; a failed probe answers "missing", so
 * ordinary traffic and plaintext share links keep working without it.
 */
export const isE2eeShareLinkStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table' AND name IN
   ('e2ee_share_links', 'e2ee_share_keys', 'e2ee_share_snapshots',
    'e2ee_share_delegations')`,
  (row) => row?.ready === E2EE_SHARE_LINK_TABLES.length + 1
);

/**
 * Whether migration 0042 is installed: the per-project migration state of
 * moving plaintext projects to encrypted storage (ADR-024 Phase 7). Only
 * the migration routes, the plaintext routes' migrating check (while
 * E2EE_MIGRATION_ENABLED is on), artifact usage, project purge and account
 * erasure name its table, each after asking this; a failed probe reads as
 * missing, so ordinary traffic keeps working without it.
 */
export const isE2eeProjectMigrationStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'table'
   AND name = 'e2ee_project_migrations'`,
  (row) => row?.ready === 1
);

/**
 * Whether migration 0043 is installed: the reverse path's quota treatment
 * (ADR-024 Phase 7, slice 7-3). Its view `e2ee_decrypt_staged_projects`
 * names the encrypted projects whose plaintext is being staged beside them
 * (or dropped after an abandon); their plaintext rows count toward nothing
 * until the cutover. Only the reverse routes and the usage reads that must
 * agree with its triggers name it, each after asking this.
 */
/**
 * Whether migration 0049's `project_document_objects.supersedes_object_id`
 * exists: a head-replacing write names the head it releases there, and its
 * admission credits it.
 */
export const isObjectSupersedesReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('project_document_objects')
   WHERE name = 'supersedes_object_id'`,
  (row) => row?.ready === 1
);

export const isE2eeReverseStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM sqlite_master WHERE type = 'view'
   AND name = 'e2ee_decrypt_staged_projects'`,
  (row) => row?.ready === 1
);

/**
 * The SQL that names a project (as `<alias>`) whose plaintext is being
 * staged for encryption under one live lease (migration 0042). Its binds
 * are the lease id and the current time in milliseconds.
 */
export function stagedForEncryptionSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM e2ee_project_migrations staged
    WHERE staged.project_id = ${alias}.id AND staged.direction = 'encrypt'
      AND staged.state = 'staging' AND staged.owner_user_id = ${alias}.user_id
      AND staged.lease_id = ? AND staged.lease_expires_at > ?)`;
}

/**
 * The SQL that holds while the project whose id is `projectIdSql` is not
 * moving to encrypted storage: no staging, cutover or purge of it is under
 * way (migration 0042). Every statement that advances a plaintext upload
 * session carries it, so a session opened before staging began lands
 * nothing after (slice 7-1): the cutover checks no artifact, and the purge
 * would delete a late one unencrypted. No binds.
 *
 * Any staging refuses, whatever its direction. A cutover or purge refuses
 * only when it moved the project to encrypted storage: one that turned an
 * encrypted project back into plaintext (slice 7-3) purges ciphertext,
 * never a file, and the project takes plaintext files again from its
 * cutover on.
 */
export function projectNotMigratingSql(projectIdSql: string): string {
  return `NOT EXISTS (SELECT 1 FROM e2ee_project_migrations migrating
    WHERE migrating.project_id = ${projectIdSql}
      AND (migrating.state = 'staging'
        OR (migrating.direction = 'encrypt'
          AND migrating.state IN ('cutover', 'purging'))))`;
}

// The initiating editor's grant is independent of the caller's current
// access. A re-added editor, or the owner, cannot finish a revoked session.
const UPLOAD_GRANT_LIVE_SQL = `NOT EXISTS (
  SELECT 1 FROM revoked_collaborator_upload_sessions r WHERE r.id = upload_sessions.id
)`;

function uploadGrantFence(session: DurableUploadSession): string {
  return session.collaboratorInitiated ? ` AND ${UPLOAD_GRANT_LIVE_SQL}` : '';
}

function uploadSessionEditSql(
  env: CloudflareEnv,
  userId: UserId,
  liveAt?: string,
  sessionGuard?: WriteSessionGuard
): ProjectLiveAccessPredicate {
  const editor = projectLiveAccessSql(env, 'projects', userId, 'edit');
  const session = writeSessionFence(sessionGuard);
  return {
    sql: `${liveAt ? ' AND upload_sessions.expires_at >= ?' : ''}
      AND EXISTS (
        SELECT 1 FROM projects
        WHERE id = upload_sessions.project_id AND user_id = upload_sessions.owner_user_id
          AND ${editor.sql}
      )
      AND NOT EXISTS (
        SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = upload_sessions.project_id
      )${session.sql}`,
    bindings: [
      ...(liveAt ? [liveAt] : []),
      ...editor.bindings,
      ...session.bindings
    ]
  };
}

/**
 * The upload-session metadata key that names the decrypt lease a decrypt
 * staging's file session was opened under (slice 7-3). Only the server
 * writes it: `createUploadSession` drops it from what a browser sends, and
 * finalize leaves it out of the artifact's metadata.
 */
const DECRYPT_LEASE_METADATA_KEY = 'decryptLease';

/** Upload metadata as a browser may set it: without the server's keys. */
function clientUploadMetadata<T>(
  metadata: Record<string, T>
): Record<string, T> {
  const { [DECRYPT_LEASE_METADATA_KEY]: _lease, ...rest } = metadata;
  return rest;
}

/**
 * The SQL that holds while the upload session `<alias>` (a row of
 * upload_sessions) was opened under its encrypted project's live decrypt
 * lease, read from its own metadata (slice 7-3, migration 0042's
 * direction `decrypt`): what a decrypt staging's own upload statements
 * carry in place of `projectNotMigratingSql`, which refuses every staging.
 * Once that lease lapses or moves to another device, or the staging was
 * cut over or abandoned, the session lands nothing more: not under the
 * lease that replaced it, nor as an ordinary plaintext session after the
 * cutover. `now` is in milliseconds; no binds.
 */
export function uploadDecryptLeaseSql(alias: string, now: number): string {
  return `EXISTS (SELECT 1 FROM e2ee_project_migrations decrypting
    JOIN projects decrypting_project ON decrypting_project.id = decrypting.project_id
    WHERE decrypting.project_id = ${alias}.project_id
      AND decrypting.direction = 'decrypt' AND decrypting.state = 'staging'
      AND decrypting_project.storage_format = 2
      AND decrypting.lease_id = json_extract(${alias}.metadata_json, '$.${DECRYPT_LEASE_METADATA_KEY}')
      AND decrypting.lease_expires_at > ${Math.floor(now)})`;
}

/**
 * A fence a decrypted (plaintext) staging write carries in its own SQL
 * (ADR-024 Phase 7, slice 7-3): the owner's live decrypt lease, judged at
 * one time for every statement of a batch.
 */
export interface DecryptStagingFence {
  readonly sql: string;
  readonly binds: readonly unknown[];
  /** The same, judged as the statement runs: for one that stands alone. */
  readonly live: { readonly sql: string; readonly binds: readonly unknown[] };
}

/**
 * A plaintext staging write landed nothing: the decrypt lease it ran under
 * lapsed or moved meanwhile (slice 7-3).
 */
export class DecryptStagingLeaseError extends Error {
  constructor() {
    super(
      'This project’s migration lease lapsed or moved to another device. Start the migration again to resume.'
    );
    this.name = 'DecryptStagingLeaseError';
  }
}

/** What the cutover of a decrypting project points the project row at. */
export interface DecryptStagedHead {
  readonly objectId: string;
  readonly envelope: string;
  readonly version: number;
  readonly name: string;
  readonly lastRevisionId: string | null;
  readonly revisionCount: number;
  readonly documentBytes: number;
}

/** A staging lease an encrypted-blob write runs under (slice 7-1). */
export interface EncryptedBlobStaging {
  readonly leaseId: string;
  readonly now: number;
}

/**
 * The upload-session metadata key that names the staging lease an
 * encrypted-blob session of a plaintext project was opened under (slice
 * 7-1). Only encrypted-blob sessions carry it.
 */
const STAGING_LEASE_METADATA_KEY = 'stagingLease';

/**
 * The SQL that holds while the upload session `<alias>` (a row of
 * upload_sessions) was opened under its project's live staging lease, read
 * from its own metadata (migration 0042). Every statement that advances a
 * staged encrypted-blob session carries it, so once the lease lapses or
 * moves to another device the browser that opened it writes no more parts
 * and completes nothing. `now` is in milliseconds; no binds.
 */
export function uploadStagingLeaseSql(alias: string, now: number): string {
  return `EXISTS (SELECT 1 FROM e2ee_project_migrations lease
    WHERE lease.project_id = ${alias}.project_id
      AND lease.direction = 'encrypt' AND lease.state = 'staging'
      AND lease.lease_id = json_extract(${alias}.metadata_json, '$.${STAGING_LEASE_METADATA_KEY}')
      AND lease.lease_expires_at > ${Math.floor(now)})`;
}

/** An encrypted blob's opaque object key: no file name, no kind. */
export function encryptedBlobObjectKey(
  projectId: string,
  blobId: string
): string {
  return `e2ee/${projectId}/${blobId}`;
}

/**
 * How much of a stored blob finalize reads: a content blob's prefix is a
 * few dozen bytes (magic, header fields and an id of at most 128 bytes).
 */
export const ENCRYPTED_BLOB_HEAD_BYTES = 4096;

/** A refusal of the encrypted blob routes, with its status and code. */
export class EncryptedBlobError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'EncryptedBlobError';
  }
}

export interface EncryptedBlobRecord {
  readonly blobId: string;
  readonly kind: string;
  readonly ciphertextBytes: number;
  readonly objectKey: string;
}

export type EncryptedBlobUploadResult =
  | { readonly committed: true; readonly blob: EncryptedBlobRecord }
  | {
      readonly committed: false;
      readonly session: {
        readonly uploadSessionId: string;
        readonly uploadUrl: string;
        readonly expiresAt: string;
        readonly blobId: string;
      };
    };

type UploadReservationState =
  'legacy' | 'open' | 'uploading' | 'completing' | 'completed' | 'aborting';

interface DurableUploadSession {
  uploadSessionId: string;
  artifactId: string;
  projectId: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  kind: ArtifactRecord['kind'];
  metadata: Record<string, unknown>;
  ownerUserId: UserId;
  reservedBytes: number;
  reservationState: UploadReservationState;
  multipartUploadId: string | null;
  singlePart: boolean;
  uploadProtocolVersion: number;
  completionStartedAt: number | null;
  expiresAt: string;
  initiatorUserId: string | null;
  collaboratorInitiated: boolean;
  grantRevoked: boolean;
  /**
   * Migration 0034: the content blob kind of an encrypted blob's session,
   * null for an ordinary artifact upload (and for every session before it).
   */
  e2eeBlobKind: string | null;
  /**
   * Slice 7-1: the staging lease an encrypted-blob session of a plaintext
   * project staged for encryption was opened under; null otherwise.
   */
  stagingLease: string | null;
  /**
   * Slice 7-3: the decrypt lease a plaintext session of an encrypted
   * project being turned back into plaintext was opened under (a decrypt
   * staging's file); null for any other session.
   */
  decryptLease: string | null;
}

/** An upload session `requireUploadSession` let through, and on what. */
interface CheckedUploadSession extends DurableUploadSession {
  /**
   * Slice 7-3: a decrypt staging's file session (`decryptLease` set), let
   * through only while that exact lease is live. Its statements carry the
   * decrypt lease fence instead of the not-migrating one, which would
   * refuse them.
   */
  decryptStaged: boolean;
}

/** What the upload fences need to know of a session (slices 7-1, 7-3). */
type FencedUpload = Pick<DurableUploadSession, 'e2eeBlobKind'> & {
  readonly decryptStaged?: boolean;
  readonly decryptLease?: string | null;
};

interface DurableUploadPart {
  partNumber: number;
  bytes: number;
  etag: string | null;
  reservationToken: string;
}

export interface ProjectCopyCleanupIdentity {
  documentDigest: string;
  documentJsonDigest: string;
  documentObjectId: string | null;
}

/** A copy ready to insert, with what its import-source copy needs. */
interface PreparedProjectCopy {
  document: ProjectDocument;
  documentDigest: string;
  importSources: readonly ImportSourceCopyRef[];
  /** Set for a browser-listed copy: sources must belong to this project. */
  sourceProjectId?: ProjectId;
}

interface ProjectCopyStoredHead {
  documentJson: string;
  documentObjectId: string | null;
}

export interface ProjectCopyFinalizeRequest {
  projectId: ProjectId;
  expectedVersion: number;
  initialIdentity: ProjectCopyCleanupIdentity;
  archives: readonly CopiedImportArchive[];
}

// Moved to @openzcad/persistence so the browser that builds a copy computes
// it (ADR-024 Phase 1); re-exported for existing server callers.
export { projectCopyDocumentDigest };

/**
 * Unreferenced document objects one prune deletes at most. Each costs an R2
 * delete subrequest; a backlog from failed deletes drains over later saves.
 */
const OBJECT_PRUNE_LIMIT = 32;
/** The smaller bound for the prune that runs before a save is measured. */
const PRE_SAVE_OBJECT_PRUNE_LIMIT = 8;

/**
 * A project to destroy: its id and the instance (migration 0056) the
 * caller's owner check or listing saw (`''` for a project stored before
 * that migration). Without `instance` the caller already holds the
 * project's cleanup claim, which names its generation.
 */
interface DestroyTarget {
  id: string;
  instance?: string;
}

/** A condition on `projects p` that a claim to destroy it carries. */
interface DestroyCondition {
  sql: string;
  bindings: readonly unknown[];
}

// The copy journal names already-verified logical bytes. Quota queries still
// use artifacts.bytes, the size of the stored object.
export const archiveLogicalBytesSql = `CASE
  WHEN artifacts.kind = 'step-import' AND json_valid(artifacts.metadata_json) THEN
    CASE
      WHEN json_extract(artifacts.metadata_json, '$.stepSourceEncoding') IS NULL THEN artifacts.bytes
      WHEN json_extract(artifacts.metadata_json, '$.stepSourceEncoding') = '${STEP_SOURCE_GZIP_ENCODING}'
        THEN json_extract(artifacts.metadata_json, '$.logicalBytes')
    END
  ELSE artifacts.bytes
END`;

export class D1R2PersistenceService implements PersistenceService {
  constructor(private readonly env: CloudflareEnv) {}

  /**
   * `, <prefix>storage_format` once migration 0031 is installed, and nothing
   * before it: no statement may name a column the database lacks, and a
   * row without the column reads as plaintext.
   */
  private async storageFormatColumn(prefix: string): Promise<string> {
    return (await isProjectStorageFormatReady(this.env.DB))
      ? `, ${prefix}storage_format`
      : '';
  }

  /**
   * ` AND <column> NOT IN (staged projects)` while the reverse path is open
   * (E2EE_MIGRATION_ENABLED and E2EE_REVERSE_ENABLED) and migration 0043 is
   * installed: plaintext staged beside an encrypted project (slice 7-3)
   * counts toward no quota until its cutover, as 0043's triggers say.
   * Nothing otherwise, so ordinary traffic names no encrypted table.
   */
  private async notStagedForDecryption(column: string): Promise<string> {
    return isCloudflareFeatureEnabled(this.env, 'E2EE_MIGRATION_ENABLED') &&
      isCloudflareFeatureEnabled(this.env, 'E2EE_REVERSE_ENABLED') &&
      (await isE2eeReverseStorageReady(this.env.DB))
      ? ` AND ${column} NOT IN (SELECT project_id FROM e2ee_decrypt_staged_projects)`
      : '';
  }

  /** ` AND <prefix>storage_format = 1` once migration 0031 is installed. */
  private async plaintextOnly(prefix: string): Promise<string> {
    return (await isProjectStorageFormatReady(this.env.DB))
      ? ` AND ${prefix}storage_format = 1`
      : '';
  }

  async requireProjectRead(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    if (!this.env.DB) {
      return getInMemoryPersistence().requireProjectRead(userId, projectId);
    }
    return (await this.resolveProjectAccess(userId, projectId)).access;
  }

  async getProjectVersion(userId: UserId, projectId: string): Promise<number> {
    if (!this.env.DB) {
      return getInMemoryPersistence().getProjectVersion(userId, projectId);
    }
    return (await this.resolveProjectAccess(userId, projectId)).documentVersion;
  }

  async requireProjectEdit(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    if (!this.env.DB) {
      return getInMemoryPersistence().requireProjectEdit(userId, projectId);
    }
    const { access } = await this.resolveProjectAccess(userId, projectId);
    if (
      access.role === 'viewer' ||
      (await this.projectCopyCleanupClaim(projectId))
    ) {
      throw new ProjectNotFoundError(projectId);
    }
    return access;
  }

  private async projectCopyCleanupClaim(projectId: string): Promise<boolean> {
    const row = await this.env
      .DB!.prepare(
        'SELECT 1 AS claimed FROM project_copy_cleanup_claims WHERE project_id = ?'
      )
      .bind(projectId)
      .first<{ claimed: number }>();
    return row?.claimed === 1;
  }

  /**
   * After a write whose live access rule (`projectLiveAccessSql`) may have
   * refused it: a caller no longer an editor (removed, demoted, or the owner
   * switched sharing off) gets the not-found a new request would, before any
   * conflict reports the project's state. Unlike `requireProjectEdit` it
   * leaves a copy cleanup claim to the caller's own conflict handling.
   */
  private async requireLiveEditRole(
    userId: UserId,
    projectId: string
  ): Promise<void> {
    const { access } = await this.resolveProjectAccess(userId, projectId);
    if (access.role === 'viewer') {
      throw new ProjectNotFoundError(projectId);
    }
  }

  /**
   * After a guarded write that changed nothing, or a request that finds its
   * work already done: refuses once the admitting session has ended, so
   * neither answers as if the caller were still signed in.
   */
  private async refuseIfSessionEnded(
    session: WriteSessionGuard | undefined
  ): Promise<void> {
    if (!session) return;
    const row = await this.env
      .DB!.prepare(`SELECT 1 AS live WHERE ${session.sql}`)
      .bind(...session.bindings)
      .first<{ live: number }>();
    if (row?.live !== 1) throw new WriteSessionEndedError();
  }

  private async requireRestProjectWrite(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    const access = await this.requireProjectEdit(userId, projectId);
    if (
      access.role === 'editor' &&
      projectCollaborationRollout(this.env).editLeasesEnforced
    ) {
      throw new ProjectNotFoundError(projectId);
    }
    assertPlaintextProject(access);
    return access;
  }

  async requireProjectOwner(
    userId: UserId,
    projectId: string
  ): Promise<ProjectAccess> {
    if (!this.env.DB) {
      return getInMemoryPersistence().requireProjectOwner(userId, projectId);
    }
    const { access } = await this.resolveProjectAccess(userId, projectId);
    if (access.role !== 'owner') {
      throw new ProjectNotFoundError(projectId);
    }
    return access;
  }

  async listProjectSharing(
    ownerUserId: UserId,
    projectId: string,
    now: number
  ): Promise<ProjectSharingResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().listProjectSharing(
        ownerUserId,
        projectId,
        now
      );
    }
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    const [members, invitations] = await Promise.all([
      this.env.DB.prepare(
        `SELECT pm.user_id, u.email, pm.role, pm.created_at, pm.updated_at
         FROM project_members pm
         LEFT JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = ?
         ORDER BY pm.created_at ASC`
      )
        .bind(projectId)
        .all<{
          user_id: UserId;
          email: string | null;
          role: ProjectMemberRole;
          created_at: number;
          updated_at: number;
        }>(),
      this.env.DB.prepare(
        `SELECT id, project_id, email, role, created_at, expires_at
         FROM project_invitations
         WHERE project_id = ?
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND expires_at >= ?
         ORDER BY created_at DESC`
      )
        .bind(projectId, now)
        .all<ProjectInvitationRow>()
    ]);
    return {
      projectId,
      ownerUserId: access.ownerUserId,
      members: (members.results ?? []).map((member) => ({
        userId: member.user_id,
        email: member.email,
        role: member.role,
        createdAt: member.created_at,
        updatedAt: member.updated_at
      })),
      invitations: (invitations.results ?? []).map(invitationFromRow)
    };
  }

  async createProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectInvitationInput
  ): Promise<ProjectInvitationSummary> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().createProjectInvitation(
        ownerUserId,
        projectId,
        input
      );
    }
    assertShareableProject(
      await this.requireProjectOwner(ownerUserId, projectId)
    );
    const windowStart =
      Math.floor(input.createdAt / PROJECT_INVITATION_RATE_WINDOW_SECONDS) *
      PROJECT_INVITATION_RATE_WINDOW_SECONDS;
    const { sessionGuard } = input;
    const rate = await this.env.DB.prepare(
      `INSERT INTO auth_rate_limits (bucket, window_start, request_count)
       ${sessionGuard ? `SELECT ?, ?, 1 WHERE ${sessionGuard.sql}` : 'VALUES (?, ?, 1)'}
       ON CONFLICT(bucket) DO UPDATE SET
         request_count = CASE
           WHEN auth_rate_limits.window_start = excluded.window_start
             THEN auth_rate_limits.request_count + 1
           ELSE 1
         END,
         window_start = excluded.window_start
       RETURNING request_count`
    )
      .bind(
        `project-invite-account:${ownerUserId}`,
        windowStart,
        ...(sessionGuard?.bindings ?? [])
      )
      .first<{ request_count: number }>();
    if (!rate || rate.request_count > PROJECT_INVITATION_RATE_LIMIT) {
      throw new ProjectSharingError(
        'INVITATION_RATE_LIMIT',
        'Too many project invitations were created recently.'
      );
    }
    const inserted = await this.env.DB.prepare(
      `INSERT INTO project_invitations
         (id, project_id, email, role, token_hash, invited_by_user_id,
          created_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM project_invitations
         WHERE project_id = ? AND email = ?
           AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?
       )
       AND (
         SELECT COUNT(*) FROM project_invitations
         WHERE project_id = ?
           AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?
       ) < ?
       AND EXISTS (
         SELECT 1 FROM projects
         WHERE id = ? AND user_id = ? AND status != 'deleted'
       )${sessionGuard ? ` AND ${sessionGuard.sql}` : ''}`
    )
      .bind(
        input.invitationId,
        projectId,
        input.email,
        input.role,
        input.tokenHash,
        ownerUserId,
        input.createdAt,
        input.expiresAt,
        projectId,
        input.email,
        input.createdAt,
        projectId,
        input.createdAt,
        PROJECT_ACTIVE_INVITATION_CAP,
        projectId,
        ownerUserId,
        ...(sessionGuard?.bindings ?? [])
      )
      .run();
    if (inserted.meta?.changes !== 1) {
      const project = await this.env.DB.prepare(
        `SELECT status FROM projects WHERE id = ? AND user_id = ?`
      )
        .bind(projectId, ownerUserId)
        .first<{ status: string }>();
      if (!project || project.status === 'deleted') {
        throw new ProjectNotFoundError(projectId);
      }
      const duplicate = await this.env.DB.prepare(
        `SELECT id FROM project_invitations
         WHERE project_id = ? AND email = ?
           AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?`
      )
        .bind(projectId, input.email, input.createdAt)
        .first<{ id: string }>();
      throw new ProjectSharingError(
        duplicate ? 'INVITATION_EXISTS' : 'INVITATION_LIMIT',
        duplicate
          ? 'An active invitation already exists for that email.'
          : 'This project has too many active invitations.'
      );
    }
    await this.env.DB.prepare(
      `INSERT INTO project_access_events
         (project_id, actor_user_id, invitation_id, event_type, next_role, created_at)
       SELECT project_id, invited_by_user_id, id, 'invitation-created', role, created_at
       FROM project_invitations WHERE id = ? AND project_id = ?`
    )
      .bind(input.invitationId, projectId)
      .run();
    return {
      invitationId: input.invitationId,
      projectId,
      email: input.email,
      role: input.role,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt
    };
  }

  async revokeProjectInvitation(
    ownerUserId: UserId,
    projectId: string,
    invitationId: string,
    revokedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().revokeProjectInvitation(
        ownerUserId,
        projectId,
        invitationId,
        revokedAt
      );
    }
    await this.requireProjectOwner(ownerUserId, projectId);
    const session = writeSessionFence(options?.sessionGuard);
    const result = await this.env.DB.prepare(
      `UPDATE project_invitations SET revoked_at = ?
       WHERE id = ? AND project_id = ?
         AND accepted_at IS NULL AND revoked_at IS NULL${session.sql}`
    )
      .bind(revokedAt, invitationId, projectId, ...session.bindings)
      .run();
    if (result.meta?.changes !== 1) {
      throw new ProjectSharingError(
        'INVITATION_NOT_FOUND',
        'Project invitation not found.'
      );
    }
    await this.env.DB.prepare(
      `INSERT INTO project_access_events
         (project_id, actor_user_id, invitation_id, event_type, created_at)
       VALUES (?, ?, ?, 'invitation-revoked', ?)`
    )
      .bind(projectId, ownerUserId, invitationId, revokedAt)
      .run();
  }

  async updateProjectMemberRole(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    role: ProjectMemberRole,
    updatedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().updateProjectMemberRole(
        ownerUserId,
        projectId,
        memberUserId,
        role,
        updatedAt
      );
    }
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    // Changing a role grants access; on an encrypted project that is sharing.
    assertShareableProject(access);
    if (memberUserId === access.ownerUserId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'Project ownership cannot be changed.'
      );
    }
    const existing = await this.env.DB.prepare(
      `SELECT role FROM project_members WHERE project_id = ? AND user_id = ?`
    )
      .bind(projectId, memberUserId)
      .first<{ role: ProjectMemberRole }>();
    if (!existing) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
    const session = writeSessionFence(options?.sessionGuard);
    const results = await this.env.DB.batch([
      this.env.DB.prepare(
        `UPDATE project_members SET role = ?, updated_at = ?
         WHERE project_id = ? AND user_id = ?${session.sql}`
      ).bind(role, updatedAt, projectId, memberUserId, ...session.bindings),
      this.env.DB.prepare(
        `INSERT INTO project_access_events
           (project_id, actor_user_id, subject_user_id, event_type,
            previous_role, next_role, created_at)
         SELECT ?, ?, ?, 'member-role-changed', ?, ?, ? WHERE changes() > 0`
      ).bind(
        projectId,
        ownerUserId,
        memberUserId,
        existing.role,
        role,
        updatedAt
      )
    ]);
    if (results[0]?.meta?.changes === 0) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
  }

  async removeProjectMember(
    ownerUserId: UserId,
    projectId: string,
    memberUserId: UserId,
    removedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().removeProjectMember(
        ownerUserId,
        projectId,
        memberUserId,
        removedAt
      );
    }
    const access = await this.requireProjectOwner(ownerUserId, projectId);
    if (memberUserId === access.ownerUserId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'Project ownership cannot be changed.'
      );
    }
    const existing = await this.env.DB.prepare(
      `SELECT role FROM project_members WHERE project_id = ? AND user_id = ?`
    )
      .bind(projectId, memberUserId)
      .first<{ role: ProjectMemberRole }>();
    if (!existing) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
    const session = writeSessionFence(options?.sessionGuard);
    const results = await this.env.DB.batch([
      this.env.DB.prepare(
        `DELETE FROM project_members WHERE project_id = ? AND user_id = ?${session.sql}`
      ).bind(projectId, memberUserId, ...session.bindings),
      this.env.DB.prepare(
        `INSERT INTO project_access_events
           (project_id, actor_user_id, subject_user_id, event_type,
            previous_role, created_at)
         SELECT ?, ?, ?, 'member-removed', ?, ? WHERE changes() > 0`
      ).bind(projectId, ownerUserId, memberUserId, existing.role, removedAt)
    ]);
    if (results[0]?.meta?.changes === 0) {
      throw new ProjectSharingError('MEMBER_NOT_FOUND', 'Member not found.');
    }
  }

  async acceptProjectInvitation(
    userId: UserId,
    email: string,
    tokenHash: string,
    acceptedAt: number,
    options?: GuardedWriteOptions
  ): Promise<{ projectId: string; role: ProjectMemberRole }> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().acceptProjectInvitation(
        userId,
        email,
        tokenHash,
        acceptedAt
      );
    }
    const invitation = await this.env.DB.prepare(
      `SELECT i.id, i.project_id, i.role, p.user_id AS owner_user_id${await this.storageFormatColumn('p.')}
       FROM project_invitations i
       INNER JOIN projects p ON p.id = i.project_id
       LEFT JOIN user_settings owner_settings
         ON owner_settings.user_id = p.user_id
       WHERE i.token_hash = ? AND i.email = ?
         AND i.accepted_at IS NULL AND i.revoked_at IS NULL
         AND i.expires_at >= ?
         AND p.status != 'deleted'
         AND COALESCE(
           CASE WHEN json_valid(owner_settings.settings_json)
             THEN json_extract(
               owner_settings.settings_json,
               '$.collaboration.enabled'
             )
           END,
           1
         ) = 1`
    )
      .bind(tokenHash, email, acceptedAt)
      .first<{
        id: string;
        project_id: string;
        role: ProjectMemberRole;
        owner_user_id: UserId;
        storage_format?: number | null;
      }>();
    if (!invitation) {
      throw new ProjectSharingError(
        'INVITATION_NOT_FOUND',
        'Project invitation is invalid or expired.'
      );
    }
    assertShareableProject({
      projectId: invitation.project_id,
      ...storageFormatOf(invitation)
    });
    if (invitation.owner_user_id === userId) {
      throw new ProjectSharingError(
        'OWNER_IMMUTABLE',
        'The project owner cannot accept a membership invitation.'
      );
    }
    const session = writeSessionFence(options?.sessionGuard);
    const results = await this.env.DB.batch([
      this.env.DB.prepare(
        `UPDATE project_invitations
         SET accepted_at = ?, accepted_by_user_id = ?
         WHERE id = ? AND token_hash = ? AND email = ?
           AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?
           AND EXISTS (
             SELECT 1
             FROM projects p
             LEFT JOIN user_settings owner_settings
               ON owner_settings.user_id = p.user_id
             WHERE p.id = project_invitations.project_id
               AND p.status != 'deleted'${await this.plaintextOnly('p.')}
               AND COALESCE(
                 CASE WHEN json_valid(owner_settings.settings_json)
                   THEN json_extract(
                     owner_settings.settings_json,
                     '$.collaboration.enabled'
                   )
                 END,
                 1
               ) = 1
           )
           AND (
             EXISTS (
               SELECT 1 FROM project_members
               WHERE project_id = ? AND user_id = ?
             ) OR (
               SELECT COUNT(*) FROM project_members WHERE project_id = ?
             ) < ?
           )${session.sql}`
      ).bind(
        acceptedAt,
        userId,
        invitation.id,
        tokenHash,
        email,
        acceptedAt,
        invitation.project_id,
        userId,
        invitation.project_id,
        PROJECT_MEMBER_CAP,
        ...session.bindings
      ),
      this.env.DB.prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         SELECT project_id, ?, role, invited_by_user_id, ?, ?
         FROM project_invitations
         WHERE id = ? AND accepted_by_user_id = ? AND accepted_at = ?
           AND changes() > 0
         ON CONFLICT(project_id, user_id) DO UPDATE SET
           role = excluded.role, updated_at = excluded.updated_at`
      ).bind(userId, acceptedAt, acceptedAt, invitation.id, userId, acceptedAt),
      this.env.DB.prepare(
        `INSERT INTO project_access_events
           (project_id, actor_user_id, subject_user_id, invitation_id,
            event_type, next_role, created_at)
         SELECT project_id, ?, ?, id, 'invitation-accepted', role, ?
         FROM project_invitations
         WHERE id = ? AND accepted_by_user_id = ? AND accepted_at = ?
           AND changes() > 0`
      ).bind(userId, userId, acceptedAt, invitation.id, userId, acceptedAt)
    ]);
    if (results[0]?.meta?.changes !== 1) {
      const members = await this.env.DB.prepare(
        `SELECT COUNT(*) AS count FROM project_members WHERE project_id = ?`
      )
        .bind(invitation.project_id)
        .first<{ count: number }>();
      throw new ProjectSharingError(
        (members?.count ?? 0) >= PROJECT_MEMBER_CAP
          ? 'MEMBER_LIMIT'
          : 'INVITATION_NOT_FOUND',
        (members?.count ?? 0) >= PROJECT_MEMBER_CAP
          ? 'This project has too many members.'
          : 'Project invitation is invalid or expired.'
      );
    }
    return { projectId: invitation.project_id, role: invitation.role };
  }

  async createProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    input: CreateProjectShareLinkInput
  ): Promise<ProjectShareLinkSummary> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().createProjectShareLink(
        ownerUserId,
        projectId,
        input
      );
    }
    assertShareableProject(
      await this.requireProjectOwner(ownerUserId, projectId)
    );
    // Before migration 0046 the link is created unnamed rather than refused.
    const label = (await isShareLinkLabelReady(this.env.DB))
      ? (input.label ?? null)
      : null;
    // L08: a commenter link needs migration 0059; never quietly without.
    const comments = input.comments === true;
    if (comments && !(await isShareLinkCommentsReady(this.env.DB)))
      throw new ProjectSharingError(
        'SHARE_LINK_COMMENTS_UNAVAILABLE',
        'Commenter links are not available on this server yet.'
      );
    // L08: a link without history needs migration 0065, and is stored with
    // its frozen model in the same insert: it never serves the live project.
    const frozen = input.frozenDocument !== undefined;
    if (frozen && !(await isShareLinkHistoryReady(this.env.DB)))
      throw new ProjectSharingError(
        'SHARE_LINK_HISTORY_UNAVAILABLE',
        'Sharing without history is not available on this server yet.'
      );
    // Each kind of link in its own token-hash domain (migration 0065 holds
    // the row to it as well): a lookup of a bare hash never finds a link
    // without history, whatever the Worker that runs it knows.
    assertShareLinkTokenHashDomain(input.tokenHash, frozen);
    const frozenDocument = frozen
      ? frozenShareSnapshot(input.frozenDocument, projectId)
      : undefined;
    // A link without history may be tweaked exactly when it shares the
    // model's parameters; its mode is the model's, never the request's.
    const mode = frozenDocument
      ? frozenShareLinkMode(frozenDocument)
      : input.mode;
    if (frozenDocument && frozenShareLinkMode(frozenDocument) !== input.mode)
      throw new ProjectSharingError(
        'SHARE_LINK_SNAPSHOT_INVALID',
        frozenShareLinkMode(frozenDocument) === 'tweak'
          ? 'A model shared with its parameters makes a tweak link.'
          : 'A model shared as imported solids makes a view-only link.'
      );
    const columns: [string, string | number][] = [
      ['id', input.shareLinkId],
      ['project_id', projectId],
      ['mode', mode],
      ['token_hash', input.tokenHash],
      ['created_by_user_id', ownerUserId],
      ['created_at', input.createdAt]
    ];
    if (label !== null) columns.push(['label', label]);
    if (comments) columns.push(['allow_comments', 1]);
    if (frozen)
      columns.push(
        ['history', 0],
        ['frozen_document', await encodeFrozenShareDocument(frozenDocument!)],
        ['frozen_at', input.createdAt]
      );
    // The project is still plaintext in the statement that stores the link.
    // The check above ran before the model was compressed; a cutover that
    // encrypted the project since then revoked the links it found, and a
    // link stored after it would hold plaintext geometry no purge removes.
    const { sessionGuard } = input;
    let stored;
    try {
      stored = await this.env.DB.prepare(
        `INSERT INTO project_share_links
           (${columns.map(([name]) => name).join(', ')})
         SELECT ${columns.map(() => '?').join(', ')}
         WHERE ${await this.shareableProjectFence()}${sessionGuard ? ` AND ${sessionGuard.sql}` : ''}`
      )
        .bind(
          ...columns.map(([, value]) => value),
          projectId,
          ...(sessionGuard?.bindings ?? [])
        )
        .run();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('SHARE_LINK_LIMIT_REACHED')
      ) {
        throw new ProjectSharingError(
          'SHARE_LINK_LIMIT',
          'A project supports up to 100 active share links.'
        );
      }
      throw error;
    }
    if (!stored.meta?.changes) {
      // Encrypted (or gone) since the check above: nothing was stored.
      assertShareableProject(
        await this.requireProjectOwner(ownerUserId, projectId)
      );
      throw new EncryptedProjectSharingError(projectId);
    }
    await this.env.DB.prepare(
      `INSERT INTO project_access_events
         (project_id, actor_user_id, share_link_id, event_type, created_at,
          metadata_json)
       SELECT project_id, created_by_user_id, id, 'share-link-created', created_at, ?
       FROM project_share_links WHERE id = ? AND project_id = ?`
    )
      .bind(
        JSON.stringify({
          mode,
          ...(comments ? { comments } : {}),
          ...(frozen ? { history: false } : {})
        }),
        input.shareLinkId,
        projectId
      )
      .run();
    return {
      shareLinkId: input.shareLinkId,
      projectId,
      mode,
      createdAt: input.createdAt,
      revokedAt: null,
      label,
      ...(comments ? { comments } : {}),
      ...(frozen ? { history: false as const, frozenAt: input.createdAt } : {})
    };
  }

  /**
   * A predicate, with one bind (the project id), that holds while the
   * project is still stored in plaintext. In the statement that writes a
   * share link, it is what keeps a link (and a frozen model) from landing
   * after the cutover that encrypts the project revoked its links.
   */
  private async shareableProjectFence(): Promise<string> {
    return `EXISTS (SELECT 1 FROM projects fenced
              WHERE fenced.id = ?${await this.plaintextOnly('fenced.')})`;
  }

  /** The summary columns of `project_share_links` this schema has. */
  private async shareLinkColumns(): Promise<string> {
    const label = (await isShareLinkLabelReady(this.env.DB))
      ? 'label'
      : 'NULL AS label';
    const comments = (await isShareLinkCommentsReady(this.env.DB))
      ? 'allow_comments'
      : '0 AS allow_comments';
    const history = (await isShareLinkHistoryReady(this.env.DB))
      ? 'history, frozen_at'
      : '1 AS history, NULL AS frozen_at';
    return `id, project_id, mode, created_at, ${label}, ${comments}, ${history}`;
  }

  async updateProjectShareLinkSnapshot(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    document: ProjectDocument,
    updatedAt: number,
    options?: GuardedWriteOptions
  ): Promise<ProjectShareLinkSummary> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().updateProjectShareLinkSnapshot(
        ownerUserId,
        projectId,
        shareLinkId,
        document,
        updatedAt
      );
    }
    assertShareableProject(
      await this.requireProjectOwner(ownerUserId, projectId)
    );
    if (!(await isShareLinkHistoryReady(this.env.DB)))
      throw new ProjectSharingError(
        'SHARE_LINK_HISTORY_UNAVAILABLE',
        'Sharing without history is not available on this server yet.'
      );
    const snapshot = frozenShareSnapshot(document, projectId);
    const stored = await encodeFrozenShareDocument(snapshot);
    // Only a link made without history takes a frozen model: the predicate
    // keeps a link to the live project from being turned into one, or back,
    // and a view-only link from being given parameters (or a tweakable one
    // from losing them).
    const session = writeSessionFence(options?.sessionGuard);
    const row = await this.env.DB.prepare(
      `UPDATE project_share_links SET frozen_document = ?, frozen_at = ?
       WHERE id = ? AND project_id = ? AND revoked_at IS NULL AND history = 0
         AND mode = ? AND ${await this.shareableProjectFence()}${session.sql}
       RETURNING ${await this.shareLinkColumns()}`
    )
      .bind(
        stored,
        updatedAt,
        shareLinkId,
        projectId,
        frozenShareLinkMode(snapshot),
        projectId,
        ...session.bindings
      )
      .first<ProjectShareLinkRow>();
    if (!row) {
      // Encrypted since the check above: its links are revoked, and no
      // plaintext model is stored beside it.
      assertShareableProject(
        await this.requireProjectOwner(ownerUserId, projectId)
      );
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    return shareLinkFromRow(row);
  }

  async listProjectShareLinks(
    ownerUserId: UserId,
    projectId: string
  ): Promise<ProjectShareLinkSummary[]> {
    if (!this.env.DB) {
      return getInMemoryPersistence().listProjectShareLinks(
        ownerUserId,
        projectId
      );
    }
    await this.requireProjectOwner(ownerUserId, projectId);
    const rows = await this.env.DB.prepare(
      `SELECT ${await this.shareLinkColumns()}
       FROM project_share_links
       WHERE project_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`
    )
      .bind(projectId)
      .all<ProjectShareLinkRow>();
    return (rows.results ?? []).map(shareLinkFromRow);
  }

  async renameProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    label: string | null,
    options?: GuardedWriteOptions
  ): Promise<ProjectShareLinkSummary> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().renameProjectShareLink(
        ownerUserId,
        projectId,
        shareLinkId,
        label
      );
    }
    await this.requireProjectOwner(ownerUserId, projectId);
    if (!(await isShareLinkLabelReady(this.env.DB))) {
      throw new ProjectSharingError(
        'SHARE_LINK_LABEL_UNAVAILABLE',
        'Link names are not available yet. Try again in a few minutes.'
      );
    }
    const session = writeSessionFence(options?.sessionGuard);
    const row = await this.env.DB.prepare(
      `UPDATE project_share_links SET label = ?
       WHERE id = ? AND project_id = ? AND revoked_at IS NULL${session.sql}
       RETURNING ${await this.shareLinkColumns()}`
    )
      .bind(label, shareLinkId, projectId, ...session.bindings)
      .first<ProjectShareLinkRow>();
    if (!row) {
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    return shareLinkFromRow(row);
  }

  async revokeProjectShareLink(
    ownerUserId: UserId,
    projectId: string,
    shareLinkId: string,
    revokedAt: number,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().revokeProjectShareLink(
        ownerUserId,
        projectId,
        shareLinkId,
        revokedAt
      );
    }
    await this.requireProjectOwner(ownerUserId, projectId);
    const session = writeSessionFence(options?.sessionGuard);
    const result = await this.env.DB.prepare(
      `UPDATE project_share_links SET revoked_at = ?${
        (await isShareLinkLabelReady(this.env.DB)) ? ', label = NULL' : ''
      }${
        // The frozen model goes with the link; that it had no history stays.
        (await isShareLinkHistoryReady(this.env.DB))
          ? ', frozen_document = NULL'
          : ''
      }
       WHERE id = ? AND project_id = ? AND revoked_at IS NULL${session.sql}`
    )
      .bind(revokedAt, shareLinkId, projectId, ...session.bindings)
      .run();
    // Revocation can also prune earlier links through the retention trigger.
    if ((result.meta?.changes ?? 0) < 1) {
      throw new ProjectSharingError(
        'SHARE_LINK_NOT_FOUND',
        'Project share link not found.'
      );
    }
    await this.env.DB.prepare(
      `INSERT INTO project_access_events
         (project_id, actor_user_id, share_link_id, event_type, created_at)
       VALUES (?, ?, ?, 'share-link-revoked', ?)`
    )
      .bind(projectId, ownerUserId, shareLinkId, revokedAt)
      .run();
  }

  async loadSharedProjectByTokenHash(
    tokenHash: string,
    frozenTokenHash?: string
  ): Promise<SharedProjectSnapshot | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().loadSharedProjectByTokenHash(
        tokenHash,
        frozenTokenHash
      );
    }
    // The token hash is the entire authorization: no user access check runs
    // here on purpose, and unknown stays indistinguishable from revoked or expired.
    // Derive the fixed expiry from the stored creation time, including older
    // rows, so no migration or token/request/response format change is needed.
    //
    // The owner's two kill switches have to reach this read, not only the
    // write side that mints links. Turning "Project sharing" off cut every
    // member off immediately and blocked new links, while every link already
    // in someone's inbox kept serving the whole document — and the same
    // setting hides the Share button, so the owner could no longer even see
    // what was still being served. Trashing the project had no effect either.
    // Both are re-evaluated per read rather than revoking the rows, so
    // re-enabling sharing or restoring from trash brings the links back,
    // exactly as member access already behaves.
    const comments = (await isShareLinkCommentsReady(this.env.DB))
      ? 'l.allow_comments'
      : '0 AS allow_comments';
    // L08: a link without history reads its own frozen model and none of
    // the live project's document columns.
    const historyReady = await isShareLinkHistoryReady(this.env.DB);
    const live = historyReady ? 'l.history = 1' : '1';
    // Each kind of link resolves by its own token-hash domain only. The
    // bare hash finds a link to the live project and never one without
    // history, which stores a hash this lookup cannot equal; so a Worker
    // that does not know such links (an older one, or this one while its
    // schema probe still says 0065 is missing) answers 404 for their
    // tokens. That does not rest on the probe: it is what is stored.
    // Nor is a frozen-domain hash ever looked up as a bare one.
    if (isFrozenShareLinkTokenHash(tokenHash)) return null;
    const frozenHash =
      historyReady &&
      frozenTokenHash !== undefined &&
      isFrozenShareLinkTokenHash(frozenTokenHash)
        ? frozenTokenHash
        : null;
    const byToken = !historyReady
      ? 'l.token_hash = ?'
      : frozenHash === null
        ? '(l.token_hash = ? AND l.history = 1)'
        : `((l.token_hash = ? AND l.history = 1)
            OR (l.token_hash = ? AND l.history = 0))`;
    const row = await this.env.DB.prepare(
      `SELECT l.mode, ${comments},
              ${
                historyReady
                  ? 'l.history, l.frozen_document'
                  : '1 AS history, NULL AS frozen_document'
              },
              p.id AS project_id, p.name,
              CASE WHEN ${live} THEN p.document_json END AS document_json,
              CASE WHEN ${live} THEN p.document_object_id END
                AS document_object_id
       FROM project_share_links l
       INNER JOIN projects p ON p.id = l.project_id
       LEFT JOIN user_settings owner_settings
         ON owner_settings.user_id = p.user_id
       WHERE ${byToken}
         AND l.revoked_at IS NULL
         AND l.created_at > ?
         AND p.status != 'deleted'${await this.plaintextOnly('p.')}
         AND COALESCE(
           CASE WHEN json_valid(owner_settings.settings_json)
             THEN json_extract(
               owner_settings.settings_json,
               '$.collaboration.enabled'
             )
           END,
           1
         ) = 1`
    )
      .bind(
        tokenHash,
        ...(frozenHash === null ? [] : [frozenHash]),
        Math.floor(Date.now() / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS
      )
      .first<{
        mode: ProjectShareLinkMode;
        allow_comments: number;
        history: number;
        frozen_document: string | null;
        project_id: string;
        name: string;
        document_json: string | null;
        document_object_id: string | null;
      }>();
    if (!row) {
      return null;
    }
    // Without the column every link shares the live project. With it, only
    // a row that says 1 does: anything else is a link without history.
    if (historyReady && row.history !== 1) {
      // The frozen model is checked again on the way out; anything else in
      // the column, or nothing, serves nothing.
      if (row.history !== 0 || !row.frozen_document) return null;
      const frozenDocument = frozenShareSnapshot(
        await decodeFrozenShareDocument(row.frozen_document),
        row.project_id
      );
      return {
        projectId: row.project_id,
        name: row.name,
        mode: frozenShareLinkMode(frozenDocument),
        ...(row.allow_comments === 1 ? { comments: true } : {}),
        history: false,
        document: frozenDocument
      };
    }
    const document = row.document_object_id
      ? await this.loadProjectObject(row.project_id, row.document_object_id)
      : normalizedForLoad(
          JSON.parse(row.document_json ?? 'null') as ProjectDocument
        );
    // A share serves only the shared projection, never a stored document it
    // could not read and project.
    if (isUnreadableStoredDocument(document))
      throw new ProjectObjectStorageError(
        'The shared project cannot be opened.'
      );
    return {
      projectId: row.project_id,
      name: row.name,
      mode: row.mode,
      ...(row.allow_comments === 1 ? { comments: true } : {}),
      document: sharedProjectSnapshotDocument(
        await this.hydrateCopiedSourceAliases(document, row.project_id)
      )
    };
  }

  async loadSharedProjectAsset(
    tokenHash: string,
    assetId: string
  ): Promise<SharedProjectAssetDownload | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().loadSharedProjectAsset(
        tokenHash,
        assetId
      );
    }
    // L08: no asset through a link without history, by its hash domain
    // here and by `history` in the join below.
    if (isFrozenShareLinkTokenHash(tokenHash)) return null;
    // The join is the authorization: the asset is served only when it belongs
    // to the unrevoked, unexpired link's own project — and, as above, only while the
    // owner still has sharing on and has not trashed the project. Serving a
    // side asset for a link whose document read is refused would leak the
    // imported source of a model the owner has already withdrawn.
    const row = await this.env.DB.prepare(
      `SELECT a.id, a.project_id, a.kind, a.object_key, a.checksum_sha256,
              a.logical_bytes, a.content_encoding
       FROM project_storage_assets a
       INNER JOIN project_share_links l ON l.project_id = a.project_id
       INNER JOIN projects p ON p.id = a.project_id
       LEFT JOIN user_settings owner_settings
         ON owner_settings.user_id = p.user_id
       WHERE l.token_hash = ?
         AND l.revoked_at IS NULL${
           // L08: a link without history serves none of the project's assets.
           (await isShareLinkHistoryReady(this.env.DB))
             ? ' AND l.history = 1'
             : ''
         }
         AND l.created_at > ?
         AND a.id = ?
         AND p.status != 'deleted'${await this.plaintextOnly('p.')}
         AND COALESCE(
           CASE WHEN json_valid(owner_settings.settings_json)
             THEN json_extract(
               owner_settings.settings_json,
               '$.collaboration.enabled'
             )
           END,
           1
         ) = 1`
    )
      .bind(
        tokenHash,
        Math.floor(Date.now() / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS,
        assetId
      )
      .first<SharedProjectAssetRow>();
    if (!row) {
      return null;
    }
    if (row.content_encoding !== 'gzip') {
      throw new ProjectObjectStorageError(
        'Project asset metadata is missing or invalid.'
      );
    }
    const bucket = this.projectStorageBucket();
    if (!bucket) {
      throw new ProjectObjectStorageError(
        'Project object storage is not configured.'
      );
    }
    const stored = await bucket.get(row.object_key);
    if (!stored) {
      throw new ProjectObjectStorageError(
        `Project asset ${row.object_key} is missing from storage.`
      );
    }
    const body = await decodeProjectStorageBody(
      await stored.arrayBuffer(),
      'gzip',
      row.logical_bytes
    );
    if (
      body.byteLength !== row.logical_bytes ||
      (await sha256Hex(body)) !== row.checksum_sha256
    ) {
      throw new ProjectObjectStorageError(
        'Project asset failed its integrity check.'
      );
    }
    return {
      assetId: row.id,
      projectId: row.project_id,
      kind: row.kind,
      contentType:
        row.kind === 'step-source' ? 'application/step' : 'application/json',
      body: Uint8Array.from(body).buffer
    };
  }

  async loadSharedProjectImportSource(
    tokenHash: string,
    artifactId: string
  ): Promise<SharedProjectImportDownload | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().loadSharedProjectImportSource(
        tokenHash,
        artifactId
      );
    }
    const shared = await this.loadSharedProjectByTokenHash(tokenHash);
    if (
      !shared ||
      !sharedDocumentReferencesImport(shared.document, artifactId)
    ) {
      return null;
    }
    // Recheck the capability and both owner kill switches in this query. A
    // revocation or expiry between document lookup and R2 lookup must stop the download.
    const row = await this.env.DB.prepare(
      `SELECT a.id, a.project_id, a.kind, a.name, a.object_key,
              a.content_type, a.bytes, a.metadata_json, a.created_at
       FROM artifacts a
       INNER JOIN project_share_links l ON l.project_id = a.project_id
       INNER JOIN projects p ON p.id = a.project_id
       LEFT JOIN user_settings owner_settings ON owner_settings.user_id = p.user_id
       WHERE l.token_hash = ? AND l.revoked_at IS NULL
         AND l.created_at > ?
         AND a.id = ? AND a.kind IN ('step-import', 'mesh-payload')
         AND p.status != 'deleted'${await this.plaintextOnly('p.')}
         AND COALESCE(
           CASE WHEN json_valid(owner_settings.settings_json)
             THEN json_extract(owner_settings.settings_json, '$.collaboration.enabled')
           END, 1
         ) = 1`
    )
      .bind(
        tokenHash,
        Math.floor(Date.now() / 1000) - PROJECT_SHARE_LINK_TTL_SECONDS,
        artifactId
      )
      .first<ArtifactRow>();
    if (!row || row.project_id !== shared.projectId) {
      return null;
    }
    if (!this.env.ARTIFACTS) {
      throw new ArtifactStorageError();
    }
    const stored = await this.env.ARTIFACTS.get(row.object_key);
    return stored
      ? logicalArtifactDownload(artifactFromRow(row), stored.body)
      : null;
  }

  async listProjects(userId: UserId): Promise<ListProjectsResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().listProjects(userId);
    }
    const format = await this.storageFormatColumn('p.');
    const statement = isCloudflareFeatureEnabled(
      this.env,
      'PROJECT_SHARING_ENABLED'
    )
      ? this.env.DB.prepare(
          `SELECT p.id, p.name, p.updated_at, p.document_json,
                  p.document_version, p.last_revision_id, p.revision_count, p.document_bytes,
                  p.status, p.pinned, p.sort_order, p.deleted_at, p.archived_at${format},
                  (SELECT a.id FROM artifacts a
                    WHERE a.project_id = p.id AND a.kind = 'thumbnail'
                    ORDER BY a.created_at DESC LIMIT 1) AS thumbnail_artifact_id
           FROM projects p
           LEFT JOIN project_members pm
             ON pm.project_id = p.id
            AND pm.user_id = ?
            AND pm.role IN ('editor', 'viewer')
           LEFT JOIN user_settings owner_settings
             ON owner_settings.user_id = p.user_id
           WHERE p.user_id = ? OR (
             pm.user_id IS NOT NULL
             AND p.status != 'deleted'
             AND COALESCE(
               CASE WHEN json_valid(owner_settings.settings_json)
                 THEN json_extract(
                   owner_settings.settings_json,
                   '$.collaboration.enabled'
                 )
               END,
               1
             ) = 1
           )
           ORDER BY p.pinned DESC, p.sort_order ASC, p.updated_at DESC`
        ).bind(userId, userId)
      : this.env.DB.prepare(
          `SELECT p.id, p.name, p.updated_at, p.document_json,
                  p.document_version, p.last_revision_id, p.revision_count, p.document_bytes,
                  p.status, p.pinned, p.sort_order, p.deleted_at, p.archived_at${format},
                  (SELECT a.id FROM artifacts a
                    WHERE a.project_id = p.id AND a.kind = 'thumbnail'
                    ORDER BY a.created_at DESC LIMIT 1) AS thumbnail_artifact_id
           FROM projects p
           WHERE p.user_id = ?
           ORDER BY p.pinned DESC, p.sort_order ASC, p.updated_at DESC`
        ).bind(userId);
    const rows = await statement.all<ProjectRow>();

    return {
      projects: (rows.results ?? []).flatMap((row: ProjectRow) => {
        const summary = summaryFromRow(row);
        if (!summary) {
          console.error('Skipping corrupt project row.');
        }
        return summary ? [summary] : [];
      })
    };
  }

  async createProject(
    userId: UserId,
    request: CreateProjectRequest,
    options?: ProjectWriteOptions
  ): Promise<CreateProjectResponse> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().createProject(userId, request);
    }
    const localProjectId =
      request.adoptionProtocolVersion === 2
        ? request.localProjectId
        : request.document?.projectId;
    const document = request.document
      ? request.adoptionProtocolVersion === 2
        ? await this.prepareClientAdoption(userId, request)
        : await this.prepareAdoption(userId, request.document, request.name)
      : request.initialDocument
        ? await this.prepareInitialDocument(
            userId,
            request.initialDocument,
            request.name
          )
        : // A pre-Phase 1 client sends no document; kept for one release.
          createProjectDocument(request.name, userId, request.units);
    try {
      return {
        project: await this.insertProject(
          userId,
          document,
          DEFAULT_PROJECT_ORGANIZATION,
          localProjectId,
          undefined,
          request.document,
          request.sourceArtifactIds,
          options?.storage,
          options?.plaintextInsertGuard,
          options?.sessionGuard
        ),
        document
      };
    } catch (error) {
      // A concurrent request or a lost commit acknowledgement may have won.
      // Only this account's binding is consulted for recovery.
      if (localProjectId) {
        const mappedId = await this.adoptedProjectId(userId, localProjectId);
        if (mappedId) throw this.alreadyAdopted(mappedId);
      }
      throw error;
    }
  }

  /**
   * A device project the browser already re-homed (ADR-024 Phase 1). The
   * device id binds the adoption as before; the account keeps the browser's
   * new id once it is shown to be free.
   */
  private async prepareClientAdoption(
    userId: UserId,
    request: CreateProjectRequest
  ): Promise<ProjectDocument> {
    const localProjectId = request.localProjectId!;
    const owned = await this.env
      .DB!.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .bind(localProjectId, userId)
      .first<{ id: string }>();
    if (owned) throw this.alreadyAdopted(owned.id);
    const mappedId = await this.adoptedProjectId(userId, localProjectId);
    if (mappedId) throw this.alreadyAdopted(mappedId);
    assertClientAdoption(request.document!, {
      userId,
      name: request.name,
      localProjectId
    });
    // Stored as the browser built it (ADR-024 Phase 1): the browser checked
    // and normalized it, and the account no longer reads its contents.
    const document = withoutDerivedProjection(request.document!);
    this.assertDocumentCanBeStored(document);
    if (await this.projectIdInUse(document)) throw projectIdTaken();
    return document;
  }

  private async projectIdInUse(document: ProjectDocument): Promise<boolean> {
    const row = await this.env
      .DB!.prepare(
        `SELECT 1 AS taken FROM projects WHERE id = ?
         UNION ALL
         SELECT 1 FROM project_adoptions WHERE cloud_project_id = ?
         LIMIT 1`
      )
      .bind(document.projectId, document.projectId)
      .first<{ taken: number }>();
    return row !== null;
  }

  private async prepareInitialDocument(
    userId: UserId,
    source: ProjectDocument,
    name: string
  ): Promise<ProjectDocument> {
    const document = prepareInitialProjectDocument(
      userId,
      source,
      name,
      this.projectDocumentLimitBytes()
    );
    if (await this.projectIdInUse(document)) throw projectIdTaken();
    return document;
  }

  /**
   * Refuses a client-minted revision id the store already knows: a stored
   * revision row, or the head's newest revision. Replaying one would collide
   * with — or, on a failed room publish, clean up — the earlier save state.
   */
  private async assertRevisionIdUnused(
    projectId: string,
    revisionId: string
  ): Promise<void> {
    const row = await this.env
      .DB!.prepare(
        `SELECT 1 AS taken FROM revisions WHERE id = ?
         UNION ALL
         SELECT 1 FROM projects WHERE id = ? AND last_revision_id = ?
         LIMIT 1`
      )
      .bind(revisionId, projectId, revisionId)
      .first<{ taken: number }>();
    if (row) throw new RevisionIdCollisionError();
  }

  private alreadyAdopted(projectId: string): ProjectAdoptionError {
    return new ProjectAdoptionError(
      'ALREADY_ADOPTED',
      'This project is already saved to your account.',
      projectId
    );
  }

  private async adoptedProjectId(
    userId: UserId,
    localProjectId: string
  ): Promise<string | null> {
    const row = await this.env
      .DB!.prepare(
        'SELECT cloud_project_id FROM project_adoptions WHERE user_id = ? AND local_project_id = ?'
      )
      .bind(userId, localProjectId)
      .first<{ cloud_project_id: string }>();
    return row?.cloud_project_id ?? null;
  }

  private async prepareAdoption(
    userId: UserId,
    source: ProjectDocument,
    name: string
  ): Promise<ProjectDocument> {
    const owned = await this.env
      .DB!.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .bind(source.projectId, userId)
      .first<{ id: string }>();
    if (owned) throw this.alreadyAdopted(owned.id);
    const mappedId = await this.adoptedProjectId(userId, source.projectId);
    if (mappedId) throw this.alreadyAdopted(mappedId);
    const projectId = toProjectId(`proj_${crypto.randomUUID()}`);
    const document = withoutDerivedProjection(
      adoptProjectDocument(
        reidentifyProjectDocument(source, projectId),
        userId,
        name
      )
    );
    this.assertDocumentCanBeStored(document);
    return document;
  }

  async duplicateProject(
    userId: UserId,
    request: DuplicateProjectRequest,
    options?: ProjectWriteOptions
  ): Promise<CreateProjectResponse> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().duplicateProject(userId, request);
    }
    // The source is checked before either copy path reads anything of it.
    assertPlaintextProject(
      await this.requireProjectRead(userId, request.projectId)
    );
    const prepared = request.document
      ? await this.prepareClientCopy(userId, request)
      : await this.prepareServerCopy(userId, request);
    const { document } = prepared;
    // A copy lands next to its original rather than at the top of the shelf,
    // which is where you go looking for it. It starts unpinned and active: the
    // point of a duplicate is to diverge from the original, not to inherit its
    // place on the desk. An account whose shelf state is sealed keeps that
    // place in its library record, so the row holds the default order.
    const sortOrder = options?.sealedShelfState
      ? null
      : await this.env.DB.prepare(
          `SELECT sort_order FROM projects WHERE id = ? AND user_id = ?`
        )
          .bind(request.projectId, userId)
          .first<{ sort_order: number }>();
    const initialHead: { value?: ProjectCopyStoredHead } = {};
    const project = await this.insertProject(
      userId,
      document,
      {
        status: 'active',
        pinned: false,
        sortOrder: sortOrder?.sort_order ?? 0
      },
      undefined,
      (head) => {
        initialHead.value = head;
      },
      undefined,
      undefined,
      request.document ? options?.storage : undefined,
      options?.plaintextInsertGuard,
      options?.sessionGuard
    );
    if (!initialHead.value)
      throw new ArtifactStorageError('The project copy could not be created.');
    const initialIdentity: ProjectCopyCleanupIdentity = {
      documentDigest: prepared.documentDigest,
      documentJsonDigest: await sha256Hex(
        new TextEncoder().encode(initialHead.value.documentJson)
      ),
      documentObjectId: initialHead.value.documentObjectId
    };
    let sourcesCopiedSuccessfully = false;
    try {
      const archives = await copyImportSourceArtifacts(
        this,
        userId,
        document.projectId,
        prepared.importSources,
        () => {
          const hash = createHash('sha256');
          return {
            update: (bytes) => {
              hash.update(bytes);
            },
            digest: () => hash.digest('hex')
          };
        },
        (archive) =>
          this.recordVerifiedCopiedImportArchive(
            userId,
            archive,
            options?.sessionGuard
          ),
        prepared.sourceProjectId,
        { sessionGuard: options?.sessionGuard }
      );
      sourcesCopiedSuccessfully = true;
      if (archives.length) {
        return await this.finalizeImportedSourceCopy(
          userId,
          {
            projectId: document.projectId,
            expectedVersion: document.version,
            initialIdentity,
            archives
          },
          undefined,
          { sessionGuard: options?.sessionGuard }
        );
      }
      return { project, document };
    } catch (error) {
      // Publication may already have journaled archives in the room, even
      // when D1 still has its initial head. Keep those owned bytes for recovery.
      // An ended session published nothing, so its copy is removed like any
      // other incomplete one; once journaled, the removal is refused and the
      // copy is kept.
      if (
        sourcesCopiedSuccessfully &&
        !(error instanceof WriteSessionEndedError)
      )
        throw error;
      try {
        await this.discardUnmodifiedProjectCopy(
          userId,
          document,
          initialIdentity
        );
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

  /**
   * A copy the browser built (ADR-024 Phase 1). The source is only checked for
   * read access and, for a branch, for holding the save state; neither
   * document is read. The copy keeps its id once it is shown to be free.
   */
  private async prepareClientCopy(
    userId: UserId,
    request: DuplicateProjectRequest
  ): Promise<PreparedProjectCopy> {
    await this.requireProjectRead(userId, request.projectId);
    if (request.revisionId) {
      const stored = await this.env
        .DB!.prepare(
          'SELECT 1 AS found FROM revisions WHERE id = ? AND project_id = ?'
        )
        .bind(request.revisionId, request.projectId)
        .first<{ found: number }>();
      if (!stored)
        throw new RevisionNotFoundError(request.projectId, request.revisionId);
    }
    const revision = assertClientProjectCopy(request.document!, {
      userId,
      sourceProjectId: request.projectId,
      revisionId: request.revisionId,
      name: request.name
    });
    // Stored as the browser built it (ADR-024 Phase 1): the browser checked
    // and normalized it, and the account no longer reads its contents.
    const document = withoutDerivedProjection(request.document!);
    this.assertDocumentCanBeStored(document);
    if (await this.projectIdInUse(document)) throw projectIdTaken();
    await this.assertRevisionIdUnused(document.projectId, revision.revisionId);
    const documentDigest = await projectCopyDocumentDigest(document);
    if (documentDigest !== request.documentDigest) {
      throw new SavePointRequestError(
        'The copy digest does not match its document.'
      );
    }
    const importSources = request.importSources ?? [];
    assertImportSourceCopyRefsComplete(document, importSources);
    return {
      document,
      documentDigest,
      importSources,
      sourceProjectId: request.projectId
    };
  }

  /** The pre-Phase 1 copy the server builds itself; kept for one release. */
  private async prepareServerCopy(
    userId: UserId,
    request: DuplicateProjectRequest
  ): Promise<PreparedProjectCopy> {
    const head = await this.loadProject(userId, request.projectId);
    if (!head) {
      throw new ProjectNotFoundError(request.projectId);
    }
    const branch = request.revisionId
      ? await this.branchPointFor(request.projectId, request.revisionId, head)
      : null;
    // The copy is named after the project, not after the save state it starts
    // from: "Bracket (copy)" is what the user is looking for on the shelf.
    const name = request.name ?? (await this.copyNameFor(userId, head.name));
    const source = branch?.document ?? head;
    const document = duplicateProjectDocument(
      source,
      name,
      userId,
      branch?.origin
    );
    return {
      document,
      documentDigest: await projectCopyDocumentDigest(document),
      importSources: importSourceCopyRefs(source, document)
    };
  }

  /**
   * Claim only this request's unchanged initial head before erasing its bytes.
   * Version alone cannot identify it: source archival keeps the same version.
   * The durable claim fences saves and restores throughout asynchronous
   * erasure, including clients that recover the row version from the shelf.
   * Failed erasure keeps the claim, deleted row and R2 metadata for the
   * existing owner purge retry, rather than orphaning those objects.
   */
  async discardUnmodifiedProjectCopy(
    userId: UserId,
    document: Pick<ProjectDocument, 'projectId' | 'version'>,
    identity: ProjectCopyCleanupIdentity,
    afterClaim?: () => Promise<void>
  ): Promise<void> {
    if (this.env.PROJECT_ROOM) {
      const response = await this.env.PROJECT_ROOM.getByName(
        document.projectId
      ).fetch(
        new Request(
          `https://project-room.internal/_internal/source-cleanup?projectId=${encodeURIComponent(document.projectId)}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-openzcad-internal-source-cleanup': 'v1'
            },
            body: JSON.stringify({
              action: 'rollback-copy',
              userId,
              expectedVersion: document.version,
              expectedDocumentDigest: identity.documentDigest,
              expectedDocumentJsonDigest: identity.documentJsonDigest,
              expectedDocumentObjectId: identity.documentObjectId
            })
          }
        )
      );
      if (response.status === 409) {
        const body = (await response.json().catch(() => null)) as {
          currentVersion?: unknown;
        } | null;
        const currentVersion =
          typeof body?.currentVersion === 'number' &&
          Number.isSafeInteger(body.currentVersion)
            ? body.currentVersion
            : document.version;
        const conflict = new RevisionConflictError(
          document.projectId,
          currentVersion
        );
        conflict.message =
          'The new project changed before its source copy finished. Its newer edits were kept.';
        throw conflict;
      }
      if (!response.ok)
        throw new ArtifactStorageError(
          'The incomplete project copy could not be removed.'
        );
      return;
    }
    const head = await this.env
      .DB!.prepare(
        'SELECT document_version, document_json, document_object_id FROM projects WHERE id = ? AND user_id = ?'
      )
      .bind(document.projectId, userId)
      .first<{
        document_version: number;
        document_json: string;
        document_object_id: string | null;
      }>();
    if (!head) return;
    if (
      head.document_version !== document.version ||
      head.document_object_id !== identity.documentObjectId ||
      (await sha256Hex(new TextEncoder().encode(head.document_json))) !==
        identity.documentJsonDigest
    ) {
      const conflict = new RevisionConflictError(
        document.projectId,
        head.document_version
      );
      conflict.message =
        'The new project changed before its source copy finished. Its newer edits were kept.';
      throw conflict;
    }
    const claimedAt = nowIso();
    const claimed = await this.env.DB!.batch([
      this.env
        .DB!.prepare(
          `INSERT INTO project_copy_cleanup_claims (project_id, claimed_at)
         SELECT id, ? FROM projects
         WHERE id = ? AND user_id = ? AND document_version = ?
           AND document_json = ? AND document_object_id IS ?
           AND NOT EXISTS (
             SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id
           )`
        )
        .bind(
          claimedAt,
          document.projectId,
          userId,
          document.version,
          head.document_json,
          identity.documentObjectId
        ),
      this.env
        .DB!.prepare(
          `UPDATE projects SET status = 'deleted', deleted_at = ?, document_version = document_version + 1
         WHERE id = ? AND user_id = ? AND document_version = ?
           AND document_json = ? AND document_object_id IS ?
           AND EXISTS (
             SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id AND claimed_at = ?
           )`
        )
        .bind(
          claimedAt,
          document.projectId,
          userId,
          document.version,
          head.document_json,
          identity.documentObjectId,
          claimedAt
        )
    ]);
    if (claimed[0]?.meta?.changes !== 1) {
      const current = await this.env
        .DB!.prepare(
          'SELECT document_version FROM projects WHERE id = ? AND user_id = ?'
        )
        .bind(document.projectId, userId)
        .first<{ document_version: number }>();
      if (!current) return;
      const conflict = new RevisionConflictError(
        document.projectId,
        current.document_version
      );
      conflict.message =
        'The new project changed before its source copy finished. Its newer edits were kept.';
      throw conflict;
    }
    await afterClaim?.();
    // The claim just taken names this very project: destroy its generation.
    await this.destroyProjects([{ id: document.projectId }]);
  }

  private async recordVerifiedCopiedImportArchive(
    userId: UserId,
    archive: CopiedImportArchive,
    sessionGuard?: WriteSessionGuard
  ): Promise<void> {
    const session = writeSessionFence(sessionGuard);
    const recorded = await this.env
      .DB!.prepare(
        `INSERT INTO project_copy_source_archives
       (project_id, kind, checksum_sha256, logical_bytes, artifact_id)
       SELECT ?, ?, ?, ?, artifacts.id FROM artifacts JOIN projects ON projects.id = artifacts.project_id
       WHERE artifacts.id = ? AND artifacts.project_id = ? AND projects.user_id = ?
         AND artifacts.kind = ? AND (${archiveLogicalBytesSql}) = ?
         AND NOT EXISTS (SELECT 1 FROM artifact_mesh_discards WHERE artifact_id = artifacts.id)
         AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)${session.sql}
       ON CONFLICT(project_id, kind, checksum_sha256, logical_bytes) DO NOTHING`
      )
      .bind(
        archive.projectId,
        archive.kind,
        archive.checksumSha256,
        archive.logicalBytes,
        archive.artifactId,
        archive.projectId,
        userId,
        archive.kind,
        archive.logicalBytes,
        ...session.bindings
      )
      .run();
    if (recorded.meta?.changes === 1) return;
    await this.refuseIfSessionEnded(sessionGuard);
    if (
      !(await this.loadCopiedImportArchives(userId, archive.projectId)).some(
        (entry) =>
          entry.kind === archive.kind &&
          entry.checksumSha256 === archive.checksumSha256 &&
          entry.logicalBytes === archive.logicalBytes
      )
    )
      throw new ArtifactStorageError(
        'The verified copy source could not be recorded.'
      );
  }

  async loadCopiedImportArchives(
    userId: UserId,
    projectId: ProjectId
  ): Promise<CopiedImportArchive[]> {
    await this.requireProjectRead(userId, projectId);
    return this.storedCopiedImportArchives(projectId);
  }

  private async storedCopiedImportArchives(
    projectId: ProjectId
  ): Promise<CopiedImportArchive[]> {
    const rows = await this.env
      .DB!.prepare(
        `SELECT source.kind, source.checksum_sha256, source.logical_bytes, source.artifact_id
       FROM project_copy_source_archives source JOIN artifacts ON artifacts.id = source.artifact_id
       WHERE source.project_id = ? AND artifacts.project_id = source.project_id
         AND artifacts.kind = source.kind AND (${archiveLogicalBytesSql}) = source.logical_bytes
         AND NOT EXISTS (SELECT 1 FROM artifact_mesh_discards WHERE artifact_id = source.artifact_id)`
      )
      .bind(projectId)
      .all<{
        kind: CopiedImportArchive['kind'];
        checksum_sha256: string;
        logical_bytes: number;
        artifact_id: string;
      }>();
    return (rows.results ?? []).map((row) => ({
      projectId,
      kind: row.kind,
      checksumSha256: row.checksum_sha256,
      logicalBytes: row.logical_bytes,
      artifactId: toArtifactId(row.artifact_id)
    }));
  }

  /**
   * Resolves copied-source aliases for a loaded document. The archives are
   * looked up by the project the request named, never by the id the stored
   * document carries, which loads do not trust (ADR-024 Phase 1).
   */
  private async hydrateCopiedSourceAliases(
    document: ProjectDocument,
    projectId: string
  ): Promise<ProjectDocument> {
    if (isUnreadableStoredDocument(document)) return document;
    return reconcileCopiedImportSources(
      document,
      await this.storedCopiedImportArchives(toProjectId(projectId))
    );
  }

  async loadProjectCopyState(userId: UserId, projectId: ProjectId) {
    const access = await this.requireProjectEdit(userId, projectId);
    if (access.ownerUserId !== userId)
      throw new ProjectNotFoundError(projectId);
    assertPlaintextProject(access);
    const row = await this.env
      .DB!.prepare(
        `${projectSummaryColumns(await this.storageFormatColumn(''))}, document_object_id FROM projects WHERE id = ? AND user_id = ?`
      )
      .bind(projectId, userId)
      .first<ProjectRow & { document_object_id: string | null }>();
    if (!row) throw new ProjectNotFoundError(projectId);
    const rawDocument = row.document_object_id
      ? await this.loadProjectObject(projectId, row.document_object_id)
      : normalizedForLoad(JSON.parse(row.document_json) as ProjectDocument);
    const project = summaryFromRow(row);
    if (!project) throw new ProjectNotFoundError(projectId);
    return {
      project,
      document: await this.hydrateCopiedSourceAliases(rawDocument, projectId),
      identity: {
        documentDigest: await projectCopyDocumentDigest(rawDocument),
        documentJsonDigest: await sha256Hex(
          new TextEncoder().encode(row.document_json)
        ),
        documentObjectId: row.document_object_id
      } satisfies ProjectCopyCleanupIdentity,
      storedHead: {
        documentJson: row.document_json,
        documentObjectId: row.document_object_id
      }
    };
  }

  async finalizeImportedSourceCopy(
    userId: UserId,
    request: ProjectCopyFinalizeRequest,
    selected?: {
      document: ProjectDocument;
      expectedHeadIdentity: ProjectCopyCleanupIdentity;
    },
    options?: GuardedWriteOptions
  ): Promise<CreateProjectResponse> {
    assertPlaintextWritesAllowed(this.env);
    if (this.env.PROJECT_ROOM) {
      const response = await this.env.PROJECT_ROOM.getByName(
        request.projectId
      ).fetch(
        new Request(
          `https://project-room.internal/_internal/source-cleanup?projectId=${encodeURIComponent(request.projectId)}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-openzcad-internal-source-cleanup': 'v1',
              ...roomCredentialHeaders(options?.sessionGuard)
            },
            body: JSON.stringify({
              action: 'complete-copy',
              userId,
              expectedVersion: request.expectedVersion,
              expectedDocumentDigest: request.initialIdentity.documentDigest,
              expectedDocumentJsonDigest:
                request.initialIdentity.documentJsonDigest,
              expectedDocumentObjectId:
                request.initialIdentity.documentObjectId,
              archives: request.archives
            })
          }
        )
      );
      if (response.status === 409) {
        const body = (await response.json().catch(() => null)) as {
          currentVersion?: number;
        } | null;
        throw new RevisionConflictError(
          request.projectId,
          body?.currentVersion ?? request.expectedVersion
        );
      }
      if (response.status === 401) throw new WriteSessionEndedError();
      if (!response.ok)
        throw new ArtifactStorageError(
          'Copied sources could not be published. The project and its source bytes were kept.'
        );
      return response.json() as Promise<CreateProjectResponse>;
    }
    const state = await this.loadProjectCopyState(userId, request.projectId);
    if (
      selected &&
      (state.identity.documentJsonDigest !==
        selected.expectedHeadIdentity.documentJsonDigest ||
        state.identity.documentObjectId !==
          selected.expectedHeadIdentity.documentObjectId)
    )
      throw new RevisionConflictError(
        request.projectId,
        state.document.version
      );
    const base = selected?.document ?? state.document;
    const verified = await verifyCopiedImportArchives(
      this,
      userId,
      request.projectId,
      request.archives,
      [base]
    );
    const reconciled = reconcileCopiedImportSources(base, verified);
    assertCopiedSourcesArchived(reconciled);
    // Completion is a publication transition even when another device has
    // already archived the source. Fence mirrors normalized before registration.
    const document = {
      ...reconciled,
      version: Math.max(reconciled.version, state.document.version) + 1
    };
    let saved: SaveProjectDocumentResponse;
    try {
      saved = await this.saveDocument(
        userId,
        {
          projectId: request.projectId,
          expectedVersion: state.document.version,
          document
        },
        {
          expectedHead: state.storedHead,
          sessionGuard: options?.sessionGuard
        }
      );
    } catch (error) {
      // A save its ended session refused reads as a version conflict.
      await this.refuseIfSessionEnded(options?.sessionGuard);
      throw error;
    }
    return {
      project: {
        ...state.project,
        name: document.name,
        documentVersion: saved.version,
        updatedAt: saved.updatedAt,
        lastRevisionId: document.revisions.at(-1)?.revisionId,
        revisionCount: document.revisions.length,
        // A new version: the copy state's size described the previous one.
        documentBytes: persistedDocumentBytes(
          withoutDerivedProjection(document)
        )
      },
      document: {
        ...document,
        derived: { ...document.derived, updatedAt: saved.updatedAt }
      }
    };
  }

  /**
   * The stored save state to branch, together with the lineage the copy will
   * carry. Read directly rather than through {@link loadRevision} so a pruned
   * revision is refused here instead of silently branching the head document —
   * a copy of the wrong model is worse than an error.
   */
  private async branchPointFor(
    projectId: string,
    revisionId: string,
    head: ProjectDocument
  ): Promise<{ document: ProjectDocument; origin: ProjectBranchPoint }> {
    const row = await this.env
      .DB!.prepare(
        `SELECT document_json, document_object_id, reason
         FROM revisions
         WHERE id = ? AND project_id = ?`
      )
      .bind(revisionId, projectId)
      .first<{
        document_json: string;
        document_object_id: string | null;
        reason: string;
      }>();
    if (!row) {
      throw new RevisionNotFoundError(projectId, revisionId);
    }
    const document = row.document_object_id
      ? await this.loadProjectObject(projectId, row.document_object_id)
      : normalizedForLoad(JSON.parse(row.document_json) as ProjectDocument);
    return {
      document: await this.hydrateCopiedSourceAliases(document, projectId),
      origin: projectBranchPoint(head, {
        revisionId: toRevisionId(revisionId),
        reason: row.reason
      })
    };
  }

  async updateProject(
    userId: UserId,
    request: UpdateProjectRequest,
    options?: GuardedWriteOptions
  ): Promise<ProjectSummary> {
    if (!this.env.DB) {
      return getInMemoryPersistence().updateProject(userId, request);
    }
    const row = await this.env.DB.prepare(
      `${projectSummaryColumns(await this.storageFormatColumn(''))} FROM projects WHERE id = ? AND user_id = ?`
    )
      .bind(request.projectId, userId)
      .first<ProjectRow>();
    const current = row ? summaryFromRow(row) : null;
    if (!current) {
      throw new ProjectNotFoundError(request.projectId);
    }
    const organization = applyOrganizationUpdate(
      projectOrganization(current),
      request
    );
    const session = writeSessionFence(options?.sessionGuard);
    const updated = await this.env.DB.prepare(
      `UPDATE projects SET status = ?, pinned = ?, sort_order = ?, deleted_at = ?, archived_at = ? WHERE id = ? AND user_id = ?
       AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)${session.sql}`
    )
      .bind(
        organization.status,
        organization.pinned ? 1 : 0,
        organization.sortOrder,
        organization.deletedAt ?? null,
        organization.archivedAt ?? null,
        request.projectId,
        userId,
        ...session.bindings
      )
      .run();
    if (updated.meta?.changes === 0)
      throw new ProjectNotFoundError(request.projectId);
    return { ...current, organization };
  }

  async resetProjectShelfState(
    userId: UserId,
    projectId: string,
    options?: GuardedWriteOptions
  ): Promise<ProjectSummary> {
    if (!this.env.DB) {
      return getInMemoryPersistence().resetProjectShelfState(userId, projectId);
    }
    // One statement against the row as it stands, not a read-then-write: a
    // project trashed on another device since the browser listed it keeps
    // its status and deleted_at, and only a row still archived is restored.
    const session = writeSessionFence(options?.sessionGuard);
    const updated = await this.env.DB.prepare(
      `UPDATE projects SET pinned = 0, sort_order = 0,
         status = CASE WHEN status = 'archived' THEN 'active' ELSE status END,
         archived_at = CASE WHEN status = 'deleted' THEN archived_at ELSE NULL END
       WHERE id = ? AND user_id = ?
       AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)${session.sql}`
    )
      .bind(projectId, userId, ...session.bindings)
      .run();
    if (updated.meta?.changes === 0) throw new ProjectNotFoundError(projectId);
    const row = await this.env.DB.prepare(
      `${projectSummaryColumns(await this.storageFormatColumn(''))} FROM projects WHERE id = ? AND user_id = ?`
    )
      .bind(projectId, userId)
      .first<ProjectRow>();
    const current = row ? summaryFromRow(row) : null;
    if (!current) throw new ProjectNotFoundError(projectId);
    return current;
  }

  async reorderProjects(
    userId: UserId,
    request: ReorderProjectsRequest,
    options?: GuardedWriteOptions
  ): Promise<ListProjectsResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().reorderProjects(userId, request);
    }
    if (request.projectIds.length > 0) {
      // One statement, so the whole order lands or none of it: a session
      // judged per row could expire between two of them.
      const session = writeSessionFence(options?.sessionGuard);
      await this.env.DB.prepare(
        `UPDATE projects SET sort_order = listed.key
         FROM json_each(?) AS listed
         WHERE projects.id = listed.value AND projects.user_id = ?${session.sql}`
      )
        .bind(JSON.stringify(request.projectIds), userId, ...session.bindings)
        .run();
    }
    // The list is the answer whether or not a row moved.
    await this.refuseIfSessionEnded(options?.sessionGuard);
    return this.listProjects(userId);
  }

  async deleteProject(
    userId: UserId,
    projectId: string,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().deleteProject(userId, projectId);
    }
    await this.assertProjectOwner(userId, projectId);
    // The instance (migration 0056) this owner check saw: only that very
    // project is destroyed, never one created again under its id meanwhile.
    const [target] = await this.ownedDestroyTargets(
      `SELECT p.id, ${await this.instanceColumn()} AS instance_id
       FROM projects p WHERE p.id = ? AND p.user_id = ?`,
      [projectId, userId]
    );
    if (!target) return;
    await this.destroyProjects([target], options?.sessionGuard);
  }

  /** `instance_id` of `projects p`, or NULL before migration 0056. */
  private async instanceColumn(): Promise<string> {
    return (await isProjectInstanceReady(this.env.DB))
      ? `(SELECT i.instance_id FROM project_instances i WHERE i.project_id = p.id)`
      : 'NULL';
  }

  /** Projects to destroy, each with the instance its listing saw. */
  private async ownedDestroyTargets(
    sql: string,
    binds: readonly unknown[]
  ): Promise<DestroyTarget[]> {
    const rows = await this.env
      .DB!.prepare(sql)
      .bind(...binds)
      .all<{ id: string; instance_id: string | null }>();
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      instance: row.instance_id ?? ''
    }));
  }

  async deleteOwnedProjects(
    userId: UserId,
    instances?: readonly OwnedProjectInstance[]
  ): Promise<ProjectId[]> {
    if (!this.env.DB) {
      return getInMemoryPersistence().deleteOwnedProjects(userId);
    }
    // With `instances` (the account-erasure coordinator), exactly the
    // projects it listed, as the instances it listed: never one created
    // again under an id since, and never one listed anew here.
    const targets = instances
      ? (
          await this.ownedDestroyTargets(
            `SELECT p.id, ${await this.instanceColumn()} AS instance_id
             FROM projects p WHERE p.user_id = ?
               AND p.id IN (SELECT value FROM json_each(?)) ORDER BY p.id`,
            [userId, JSON.stringify(instances.map((row) => row.projectId))]
          )
        ).flatMap((row) => {
          const listed = instances.find((item) => item.projectId === row.id);
          return listed && (listed.instance ?? '') === row.instance
            ? [{ id: row.id, instance: listed.instance ?? '' }]
            : [];
        })
      : await this.ownedDestroyTargets(
          `SELECT p.id, ${await this.instanceColumn()} AS instance_id
           FROM projects p WHERE p.user_id = ? ORDER BY p.id`,
          [userId]
        );
    await this.destroyProjectsInBatches(targets);
    return targets.map((target) => toProjectId(target.id));
  }

  async purgeExpiredProjects(
    userId: UserId,
    options?: GuardedWriteOptions
  ): Promise<ProjectId[]> {
    if (!this.env.DB) {
      return getInMemoryPersistence().purgeExpiredProjects(userId);
    }
    const cutoff = new Date(Date.now() - TRASH_RETENTION_MS).toISOString();
    // Judged by the listing and again by the claim itself: a project
    // restored in between, or restored and trashed anew, is kept.
    const due: DestroyCondition = {
      sql: `p.user_id = ? AND p.status = 'deleted'
         AND p.deleted_at IS NOT NULL AND p.deleted_at <= ?`,
      bindings: [userId, cutoff]
    };
    const targets = await this.ownedDestroyTargets(
      `SELECT p.id, ${await this.instanceColumn()} AS instance_id
       FROM projects p WHERE ${due.sql} LIMIT 100`,
      due.bindings
    );
    // Up to 100 ids, so batched like account deletion: in one call, 51 expired
    // projects bound 102 parameters, D1 refused the statement, and because the
    // same rows were selected again next time the purge could never succeed.
    // Each batch's claim is its own commit: a session that ends between two
    // keeps what is already destroyed, and the next purge takes the rest.
    const purged = await this.destroyProjectsInBatches(
      targets,
      options?.sessionGuard,
      due
    );
    return purged.map(toProjectId);
  }

  async loadProject(
    userId: UserId,
    projectId: string
  ): Promise<ProjectDocument | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().loadProject(userId, projectId);
    }
    let access: ProjectAccess;
    try {
      access = await this.requireProjectRead(userId, projectId);
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        return null;
      }
      throw error;
    }
    assertPlaintextProject(access);
    // The content query repeats the live access rule, so a member removed
    // after the check above reads nothing.
    const live = projectLiveAccessSql(this.env, 'projects', userId, 'read');
    const row = await this.env.DB.prepare(
      `SELECT document_json, document_object_id FROM projects
       WHERE id = ? AND ${live.sql}${await this.plaintextOnly('')}`
    )
      .bind(projectId, ...live.bindings)
      .first<{ document_json: string; document_object_id: string | null }>();
    if (!row) {
      return null;
    }
    const document = row.document_object_id
      ? await this.loadProjectObject(projectId, row.document_object_id)
      : normalizedForLoad(JSON.parse(row.document_json) as ProjectDocument);
    const hydrated = await this.hydrateCopiedSourceAliases(document, projectId);
    // An object-backed head arrives after further awaits: check again
    // before any byte of it leaves.
    return (await this.stillReadable(userId, access)) ? hydrated : null;
  }

  /**
   * Whether a read admitted as `access` may still return what it fetched:
   * the check after its last await, so a member removed or demoted, or a
   * project whose owner switched sharing off, while a D1 or R2 read was in
   * flight gets nothing. An owner's access cannot be revoked.
   */
  private async stillReadable(
    userId: UserId,
    access: ProjectAccess
  ): Promise<boolean> {
    if (access.role === 'owner') return true;
    try {
      assertPlaintextProject(
        await this.requireProjectRead(userId, access.projectId)
      );
      return true;
    } catch (error) {
      if (
        error instanceof ProjectNotFoundError ||
        error instanceof ProjectFormatUnsupportedError
      ) {
        return false;
      }
      throw error;
    }
  }

  async listRevisions(
    userId: UserId,
    projectId: string
  ): Promise<ListRevisionsResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().listRevisions(userId, projectId);
    }
    const access = await this.requireProjectRead(userId, projectId);
    assertPlaintextProject(access);
    const rows = await this.env.DB.prepare(
      `SELECT id, reason, created_at, author_user_id, document_bytes
       FROM revisions
       WHERE project_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
      .bind(projectId, MAX_PROJECT_REVISIONS)
      .all<RevisionRow>();
    if (!(await this.stillReadable(userId, access))) {
      throw new ProjectNotFoundError(projectId);
    }
    return {
      revisions: (rows.results ?? []).map((row) => ({
        revisionId: toRevisionId(row.id),
        projectId: toProjectId(projectId),
        reason: row.reason,
        createdAt: row.created_at,
        // Null for revisions written before authorship was recorded, which is
        // absent rather than "unknown user" — the panel simply says nothing.
        ...(row.author_user_id
          ? { authorUserId: toUserId(row.author_user_id) }
          : {}),
        documentBytes: row.document_bytes ?? 0
      })),
      maxRevisions: MAX_PROJECT_REVISIONS
    };
  }

  async loadRevision(
    userId: UserId,
    projectId: string,
    revisionId: string
  ): Promise<ProjectDocument | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().loadRevision(
        userId,
        projectId,
        revisionId
      );
    }
    const access = await this.requireProjectRead(userId, projectId);
    assertPlaintextProject(access);
    const row = await this.env.DB.prepare(
      `SELECT document_json, document_object_id
       FROM revisions
       WHERE id = ? AND project_id = ?`
    )
      .bind(revisionId, projectId)
      .first<{ document_json: string; document_object_id: string | null }>();
    if (!row) {
      return null;
    }
    // Where object storage is in use, `document_json` holds the envelope
    // rather than the document, so the pointer decides — exactly as in
    // `loadProject`.
    const document = row.document_object_id
      ? await this.loadProjectObject(projectId, row.document_object_id)
      : normalizedForLoad(JSON.parse(row.document_json) as ProjectDocument);
    const hydrated = await this.hydrateCopiedSourceAliases(document, projectId);
    if (!(await this.stillReadable(userId, access))) {
      throw new ProjectNotFoundError(projectId);
    }
    return hydrated;
  }

  async saveRevision(
    userId: UserId,
    request: SaveRevisionRequest,
    options?: ProjectWriteOptions
  ): Promise<ProjectDocument> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().saveRevision(userId, request);
    }
    const access = await this.requireRestProjectWrite(
      userId,
      request.projectId
    );
    // Quota, archive and storage work follow; the final UPDATE repeats the
    // access rule so a removal, demotion or sharing switch in between
    // refuses the save.
    const liveEditor = withWriteSessionGuard(
      projectLiveAccessSql(this.env, 'projects', userId, 'edit'),
      options?.sessionGuard
    );
    // The UPDATE's expected-version predicate binds this bound to the stored head.
    if (
      !documentVersionCanAdvance(
        request.document.version,
        request.expectedVersion
      )
    ) {
      throw new RevisionConflictError(
        request.projectId,
        request.expectedVersion
      );
    }
    const archives = await this.loadCopiedImportArchives(
      userId,
      request.projectId
    );
    // Stored as the browser built it (ADR-024 Phase 1), apart from the
    // trusted source aliases the account still resolves.
    const normalized = withoutDerivedProjection(
      reconcileCopiedImportSources(request.document, archives)
    );
    const storage = reconciledClientStorage(options?.storage, archives);
    if (
      normalized.projectId !== request.projectId ||
      normalized.ownerUserId !== access.ownerUserId
    ) {
      throw new ProjectNotFoundError(request.projectId);
    }
    if (request.savedRevisionId !== undefined) {
      assertClientSavePoint(normalized, {
        revisionId: request.savedRevisionId,
        reason: request.reason
      });
      await this.assertRevisionIdUnused(
        request.projectId,
        request.savedRevisionId
      );
    }
    await this.refreshAccountQuota(access.ownerUserId);
    const document =
      request.savedRevisionId === undefined
        ? // A pre-Phase 1 client leaves the save point to the server; kept
          // for one release.
          createSavedRevision(normalized, request.reason)
        : normalized;
    this.assertDocumentCanBeStored(document);
    const discardGuard = meshDiscardCommitGuard(document);
    const documentJson = JSON.stringify(document);
    const documentBytes = persistedDocumentBytes(document);
    const latestRevision = document.revisions.at(-1);
    if (!latestRevision) {
      throw new Error('Checkpoint creation did not produce a revision.');
    }
    if (this.projectStorageBucket()) {
      await this.assertProjectVersion(
        request.projectId,
        access.ownerUserId,
        request.expectedVersion
      );
      const write = await this.putProjectStorageObjects(document, {
        storage,
        replacesHead: true
      });
      const updatedAt = nowIso();
      const envelope = projectObjectEnvelope(document, write.objectId);
      const assetStatements = this.projectAssetStatements(
        request.projectId,
        write
      );
      const statements = [
        this.documentObjectInsert(request.projectId, write, 'pending'),
        this.env.DB.prepare(
          `UPDATE projects
           SET document_json = ?, document_object_id = ?, document_version = ?,
               document_bytes = ?, updated_at = ?, name = ?,
               last_revision_id = ?, revision_count = ?
           WHERE id = ? AND user_id = ? AND document_version = ?
             AND ${liveEditor.sql}${discardGuard.sql}
             AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)`
        ).bind(
          envelope,
          write.objectId,
          document.version,
          documentBytes,
          updatedAt,
          document.name,
          latestRevision.revisionId,
          document.revisions.length,
          request.projectId,
          access.ownerUserId,
          request.expectedVersion,
          ...liveEditor.bindings,
          ...discardGuard.bindings
        ),
        this.env.DB.prepare(
          `UPDATE project_document_objects
           SET state = 'committed'
           WHERE id = ? AND EXISTS (
             SELECT 1 FROM projects
             WHERE id = ? AND document_object_id = ?
           )`
        ).bind(write.objectId, request.projectId, write.objectId),
        this.env.DB.prepare(
          `INSERT INTO revisions
             (id, project_id, reason, document_json, document_object_id,
              document_bytes, created_at, author_user_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM projects
             WHERE id = ? AND document_object_id = ?
           )`
        ).bind(
          latestRevision.revisionId,
          request.projectId,
          request.reason,
          envelope,
          write.objectId,
          documentBytes,
          latestRevision.createdAt,
          userId,
          request.projectId,
          write.objectId
        ),
        ...assetStatements
      ];
      let results: Array<{ meta?: { changes?: number } }> | null = null;
      try {
        results = await this.env.DB.batch(statements);
      } catch (error) {
        const resolution = await this.reconcileProjectStorageWrite(
          request.projectId,
          access.ownerUserId,
          write
        );
        if (resolution.state !== 'committed') {
          if (resolution.state === 'unknown') {
            throw new ProjectObjectStorageError(
              'Cloud project save outcome could not be verified.'
            );
          }
          if (resolution.state === 'superseded') {
            if (resolution.currentVersion === null) {
              throw new ProjectNotFoundError(request.projectId);
            }
            await this.requireLiveEditRole(userId, request.projectId);
            throw new RevisionConflictError(
              request.projectId,
              resolution.currentVersion
            );
          }
          throw revisionSaveError(
            error,
            await this.ownerEntitlements(access.ownerUserId)
          );
        }
      }
      const projectUpdate = results?.[1];
      if (results && projectUpdate?.meta?.changes !== 1) {
        const resolution = await this.reconcileProjectStorageWrite(
          request.projectId,
          access.ownerUserId,
          write
        );
        if (resolution.state === 'committed') {
          await this.pruneRevisions(request.projectId);
          await this.ensureWrittenAssets(write);
          await this.pruneUnreferencedProjectObjects(request.projectId);
          return document;
        }
        if (resolution.state === 'unknown') {
          throw new ProjectObjectStorageError(
            'Cloud project save outcome could not be verified.'
          );
        }
        if (resolution.currentVersion === null) {
          throw new ProjectNotFoundError(request.projectId);
        }
        await this.requireLiveEditRole(userId, request.projectId);
        throw new RevisionConflictError(
          request.projectId,
          resolution.currentVersion
        );
      }
      await this.pruneRevisions(request.projectId);
      await this.ensureWrittenAssets(write);
      await this.pruneUnreferencedProjectObjects(request.projectId);
      return document;
    }
    let results: Awaited<ReturnType<D1Database['batch']>>;
    try {
      results = await this.env.DB.batch([
        this.env.DB.prepare(
          `UPDATE projects SET document_json = ?, document_version = ?, document_bytes = ?, updated_at = ?, name = ? WHERE id = ? AND user_id = ? AND document_version = ? AND ${liveEditor.sql}${discardGuard.sql}
             AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)`
        ).bind(
          documentJson,
          document.version,
          documentBytes,
          nowIso(),
          document.name,
          request.projectId,
          access.ownerUserId,
          request.expectedVersion,
          ...liveEditor.bindings,
          ...discardGuard.bindings
        ),
        this.env.DB.prepare(
          `INSERT INTO revisions (id, project_id, reason, document_json, document_bytes, created_at, author_user_id) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`
        ).bind(
          latestRevision.revisionId,
          request.projectId,
          request.reason,
          documentJson,
          documentBytes,
          latestRevision.createdAt,
          userId
        )
      ]);
    } catch (error) {
      throw revisionSaveError(
        error,
        await this.ownerEntitlements(access.ownerUserId)
      );
    }
    if (results[0]?.meta?.changes === 0) {
      await this.requireLiveEditRole(userId, request.projectId);
      const current = await this.env.DB.prepare(
        `SELECT document_version FROM projects WHERE id = ? AND user_id = ?`
      )
        .bind(request.projectId, access.ownerUserId)
        .first<{ document_version: number }>();
      if (!current) {
        throw new ProjectNotFoundError(request.projectId);
      }
      throw new RevisionConflictError(
        request.projectId,
        current.document_version
      );
    }
    await this.pruneRevisions(request.projectId);
    return document;
  }

  /** Stores and publishes a room save point before retiring older revisions. */
  async storeCollaborationCheckpoint(
    userId: UserId,
    document: ProjectDocument,
    beforeCommit: () => Promise<void>,
    publish: () => Promise<boolean>,
    options?: GuardedWriteOptions
  ): Promise<boolean> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      throw new ProjectObjectStorageError(
        'Durable checkpoint storage is unavailable.'
      );
    }
    const access = await this.requireProjectEdit(userId, document.projectId);
    assertPlaintextProject(access);
    const saved = withoutDerivedProjection(document);
    const revision = saved.revisions.at(-1);
    const checkpoint = saved.checkpoints.at(-1);
    if (
      saved.ownerUserId !== access.ownerUserId ||
      !revision ||
      checkpoint?.revisionId !== revision.revisionId ||
      checkpoint.documentVersion !== saved.version ||
      checkpoint.reason !== revision.reason
    ) {
      throw new ProjectNotFoundError(saved.projectId);
    }
    this.assertDocumentCanBeStored(saved);
    // Before any write: the failure cleanup below deletes the revision row by
    // id, so a replayed id must never reach it.
    await this.assertRevisionIdUnused(saved.projectId, revision.revisionId);
    const discardGuard = meshDiscardCommitGuard(saved);
    await this.refreshAccountQuota(access.ownerUserId);
    const documentJson = JSON.stringify(saved);
    const documentBytes = persistedDocumentBytes(saved);
    const write = this.projectStorageBucket()
      ? await this.putProjectStorageObjects(saved, {
          reuseExistingAssetsOnly: true
        })
      : null;
    const storedJson = write
      ? projectObjectEnvelope(saved, write.objectId)
      : documentJson;
    try {
      await beforeCommit();
      const session = writeSessionFence(options?.sessionGuard);
      const insert = this.env.DB.prepare(
        `INSERT INTO revisions
           (id, project_id, reason, document_json, document_object_id,
            document_bytes, created_at, author_user_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         FROM projects p
         LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
         LEFT JOIN user_settings owner_settings ON owner_settings.user_id = p.user_id
         WHERE p.id = ? AND p.user_id = ? AND p.status != 'deleted'
           AND (p.user_id = ? OR (
             pm.role = 'editor' AND COALESCE(
               CASE WHEN json_valid(owner_settings.settings_json)
                 THEN json_extract(owner_settings.settings_json, '$.collaboration.enabled')
               END, 1
             ) = 1
           ))${discardGuard.sql}
           AND NOT EXISTS (
             SELECT 1 FROM project_copy_cleanup_claims
             WHERE project_id = p.id
           )${session.sql}`
      ).bind(
        revision.revisionId,
        saved.projectId,
        revision.reason,
        storedJson,
        write?.objectId ?? null,
        documentBytes,
        revision.createdAt,
        userId,
        userId,
        saved.projectId,
        access.ownerUserId,
        userId,
        ...discardGuard.bindings,
        ...session.bindings
      );
      const results = write
        ? await this.env.DB.batch([
            this.documentObjectInsert(saved.projectId, write, 'pending'),
            insert,
            this.env.DB.prepare(
              `UPDATE project_document_objects SET state = 'committed'
               WHERE id = ? AND EXISTS (
                 SELECT 1 FROM revisions
                 WHERE id = ? AND project_id = ? AND document_object_id = ?
               )`
            ).bind(
              write.objectId,
              revision.revisionId,
              saved.projectId,
              write.objectId
            )
          ])
        : await this.env.DB.batch([insert]);
      if (results[write ? 1 : 0]?.meta?.changes !== 1) {
        throw new ProjectNotFoundError(saved.projectId);
      }
    } catch (error) {
      // D1 may commit a batch whose acknowledgement was lost. Verify the
      // immutable row before cleaning any bytes or reporting a failed save.
      let stored: {
        document_json: string;
        document_object_id: string | null;
        author_user_id: string | null;
      } | null;
      try {
        stored = await this.env.DB.prepare(
          `SELECT document_json, document_object_id, author_user_id FROM revisions
           WHERE id = ? AND project_id = ?`
        )
          .bind(revision.revisionId, saved.projectId)
          .first<typeof stored>();
      } catch {
        throw new ProjectObjectStorageError(
          'Checkpoint save outcome could not be verified.'
        );
      }
      if (
        stored?.document_json === storedJson &&
        stored.document_object_id === (write?.objectId ?? null) &&
        stored.author_user_id === userId
      ) {
        if (write)
          await this.loadProjectObject(saved.projectId, write.objectId);
      } else {
        if (write) {
          const result = await this.reconcileProjectStorageWrite(
            saved.projectId,
            access.ownerUserId,
            write
          );
          if (result.state === 'unknown') {
            throw new ProjectObjectStorageError(
              'Checkpoint save outcome could not be verified.'
            );
          }
        }
        throw revisionSaveError(
          error,
          await this.ownerEntitlements(access.ownerUserId)
        );
      }
    }
    const discardUnpublished = async () => {
      await this.env
        .DB!.prepare(
          `DELETE FROM revisions
         WHERE id = ? AND project_id = ? AND document_json = ?
           AND document_object_id IS ? AND author_user_id = ?`
        )
        .bind(
          revision.revisionId,
          saved.projectId,
          storedJson,
          write?.objectId ?? null,
          userId
        )
        .run();
      if (write) {
        const cleanup = await this.reconcileProjectStorageWrite(
          saved.projectId,
          access.ownerUserId,
          write
        );
        if (cleanup.state === 'unknown')
          throw new ProjectObjectStorageError(
            'Rejected checkpoint cleanup could not be verified.'
          );
      }
    };
    // Authorization is checked before publication starts, so a rejection here
    // is known to have published nothing. Errors during publication itself
    // can have lost a storage acknowledgement and keep the recovery snapshot.
    try {
      await beforeCommit();
    } catch (error) {
      await discardUnpublished();
      throw error;
    }
    // Keep all previously acknowledged revisions until the room commit wins.
    if (!(await publish())) {
      await discardUnpublished();
      return false;
    }
    await this.pruneRevisions(saved.projectId);
    await this.pruneUnreferencedProjectObjects(saved.projectId);
    return true;
  }

  /**
   * Drops a project's oldest revisions once it holds more than
   * {@link MAX_PROJECT_REVISIONS}.
   *
   * Runs after the insert rather than before, so the save that would exceed the
   * limit is never the one refused — history is a convenience and must never
   * cost somebody a save. A failure here is swallowed for the same reason: the
   * document is already stored, and the next save prunes again.
   */
  private async pruneRevisions(projectId: string): Promise<void> {
    try {
      await this.env
        .DB!.prepare(
          `DELETE FROM revisions WHERE project_id = ? AND (
             id IS NULL OR id NOT IN (
             SELECT id FROM revisions WHERE project_id = ? AND id IS NOT NULL
             ORDER BY created_at DESC, id DESC LIMIT ?
           ))`
        )
        .bind(projectId, projectId, MAX_PROJECT_REVISIONS)
        .run();
    } catch {
      // Retention is housekeeping. It does not get to fail a save.
    }
  }

  /**
   * Finalized artifact usage attributed to the account owning the projects —
   * the owner bears the R2 storage regardless of which editor uploaded.
   * Migration 0017 backfills the durable total; comparing it with the artifact
   * rows makes drift a refusal instead of an account receiving extra quota.
   */
  private async accountArtifactUsage(
    ownerUserId: UserId
  ): Promise<{ bytes: number; count: number }> {
    // Encrypted content blobs (migration 0034) are finalized artifact bytes
    // too; before it, there are none to add.
    // Since migration 0042, a plaintext project's staged blobs count only
    // from its cutover on (decision M10), as its accounting triggers do.
    const staged = (await isE2eeProjectMigrationStorageReady(this.env.DB))
      ? ' AND projects.storage_format = 2'
      : '';
    const blobs = (await isE2eeContentBlobStorageReady(this.env.DB))
      ? {
          bytes: ` + COALESCE((
                  SELECT SUM(blobs.ciphertext_bytes)
                  FROM e2ee_content_blobs blobs
                  JOIN projects ON projects.id = blobs.project_id
                  WHERE projects.user_id = ?${staged}
                ), 0)`,
          count: ` + (
                  SELECT COUNT(*)
                  FROM e2ee_content_blobs blobs
                  JOIN projects ON projects.id = blobs.project_id
                  WHERE projects.user_id = ?${staged}
                )`,
          binds: [ownerUserId]
        }
      : { bytes: '', count: '', binds: [] };
    // Since migration 0043, a decrypting project's staged files count only
    // from its cutover on (slice 7-3), as its accounting triggers do.
    const unstaged = await this.notStagedForDecryption('projects.id');
    const row = await this.env
      .DB!.prepare(
        `SELECT usage.finalized_bytes AS accounted_total,
                COALESCE((
                  SELECT SUM(COALESCE(artifacts.bytes, 0))
                  FROM artifacts
                  JOIN projects ON projects.id = artifacts.project_id
                  WHERE projects.user_id = ?${unstaged}
                ), 0)${blobs.bytes} AS actual_total,
                (
                  SELECT COUNT(*)
                  FROM artifacts
                  JOIN projects ON projects.id = artifacts.project_id
                  WHERE projects.user_id = ?${unstaged}
                )${blobs.count} AS count
         FROM artifact_account_usage usage
         WHERE usage.owner_user_id = ?`
      )
      .bind(
        ownerUserId,
        ...blobs.binds,
        ownerUserId,
        ...blobs.binds,
        ownerUserId
      )
      .first<{
        accounted_total: number;
        actual_total: number;
        count: number;
      }>();
    if (!row) {
      const actual = await this.env
        .DB!.prepare(
          `SELECT COUNT(*) AS count
           FROM artifacts
           JOIN projects ON projects.id = artifacts.project_id
           WHERE projects.user_id = ?`
        )
        .bind(ownerUserId)
        .first<{ count: number }>();
      if ((actual?.count ?? 0) !== 0) {
        throw new ArtifactStorageError(
          'Artifact account usage is not initialized.'
        );
      }
      return { bytes: 0, count: 0 };
    }
    if (
      !Number.isSafeInteger(row.accounted_total) ||
      !Number.isSafeInteger(row.actual_total) ||
      row.accounted_total < 0 ||
      row.accounted_total !== row.actual_total
    ) {
      throw new ArtifactStorageError('Artifact account usage is inconsistent.');
    }
    return { bytes: row.accounted_total, count: row.count };
  }

  /**
   * Slice 7-3: a decrypt staging's files count toward no quota until the
   * cutover (migration 0043), which refuses one that would leave the owner
   * over their storage allowance. This refuses a further staged file early,
   * once what is staged so far would already do so at the cutover: the
   * account's file usage and project storage (one allowance, migration
   * 0049), plus what the cutover adds (the staged files, documents and
   * assets, less the encrypted blobs and envelopes it stops counting), when
   * that grows the account. A staging that shrinks it is never refused, so
   * an account at its allowance can still decrypt. Advisory only; the
   * cutover's check is the one that holds.
   */
  private async assertDecryptStagingFileCapacity(
    ownerUserId: UserId,
    projectId: string
  ): Promise<void> {
    const row = await this.env
      .DB!.prepare(
        `SELECT
           COALESCE((SELECT finalized_bytes + reserved_bytes
                     FROM artifact_account_usage
                     WHERE owner_user_id = ?1), 0) AS used,
           (SELECT COALESCE(SUM(bytes), 0) FROM artifacts
            WHERE project_id = ?2)
           + (SELECT COALESCE(SUM(stored_bytes), 0)
              FROM project_document_objects WHERE project_id = ?2)
           + (SELECT COALESCE(SUM(stored_bytes), 0)
              FROM project_storage_assets WHERE project_id = ?2) AS staged,
           (SELECT COALESCE(SUM(ciphertext_bytes), 0) FROM e2ee_content_blobs
            WHERE project_id = ?2)
           + (SELECT COALESCE(SUM(envelope_bytes), 0) FROM e2ee_project_versions
              WHERE project_id = ?2
                AND (envelope_key IS NOT NULL OR envelope_inline IS NOT NULL))
             AS blobs`
      )
      .bind(ownerUserId, projectId)
      .first<{ used: number; staged: number; blobs: number }>();
    const used = row?.used ?? 0;
    const staged = row?.staged ?? 0;
    const blobs = row?.blobs ?? 0;
    if (staged <= blobs) return;
    const projects = await this.accountProjectStorageBytes(ownerUserId);
    const { storageLimitBytes } = await this.ownerEntitlements(ownerUserId);
    if (used + projects + staged - blobs >= storageLimitBytes) {
      throw new ArtifactQuotaError(storageLimitBytes);
    }
  }

  /**
   * The owner's project storage as the quota triggers measure it (migration
   * 0049's `account_project_storage`): plaintext as
   * `plaintextProjectStorageBytes` counts it, plus retained encrypted
   * envelopes.
   */
  private async accountProjectStorageBytes(
    ownerUserId: UserId
  ): Promise<number> {
    return (
      (await this.plaintextProjectStorageBytes(ownerUserId)) +
      (await this.encryptedProjectUsage(ownerUserId)).storedBytes
    );
  }

  /**
   * The owner's file usage as the quota triggers count it: finalized and
   * reserved bytes, so an upload in flight holds its room.
   */
  private async accountArtifactQuotaBytes(
    ownerUserId: UserId
  ): Promise<number> {
    const row = await this.env
      .DB!.prepare(
        `SELECT finalized_bytes + reserved_bytes AS bytes
         FROM artifact_account_usage WHERE owner_user_id = ?`
      )
      .bind(ownerUserId)
      .first<{ bytes: number }>();
    return row?.bytes ?? 0;
  }

  private async ownerEntitlements(ownerUserId: UserId) {
    const owner = await this.env
      .DB!.prepare('SELECT email FROM users WHERE id = ?')
      .bind(ownerUserId)
      .first<{ email: string | null }>();
    return accountEntitlements(this.env, owner?.email ?? undefined);
  }

  /** Refresh derived enforcement state before each owner's storage write. */
  private async refreshAccountQuota(ownerUserId: UserId): Promise<void> {
    const owner = await this.env
      .DB!.prepare('SELECT email FROM users WHERE id = ?')
      .bind(ownerUserId)
      .first<{ email: string | null }>();
    // Legacy rows without an account use the database's Free fallback.
    if (!owner) return;
    const limits = accountEntitlements(this.env, owner.email ?? undefined);
    // Both byte columns hold the one storage allowance (migration 0049).
    await this.env
      .DB!.prepare(
        `UPDATE users SET artifact_limit_bytes = ?, project_limit = ?, project_storage_limit_bytes = ?
       WHERE id = ? AND (artifact_limit_bytes <> ? OR project_limit <> ? OR project_storage_limit_bytes <> ?)`
      )
      .bind(
        limits.storageLimitBytes,
        limits.projectLimit,
        limits.storageLimitBytes,
        ownerUserId,
        limits.storageLimitBytes,
        limits.projectLimit,
        limits.storageLimitBytes
      )
      .run();
  }

  async getStorageUsage(userId: UserId): Promise<AccountStorageUsage> {
    if (!this.env.DB) {
      return getInMemoryPersistence().getStorageUsage(userId);
    }
    const db = this.env.DB;
    // The library lists projects outside the recycle bin; trashed ones are
    // counted apart. Every project's bytes count: trashed ones are stored.
    const totals = await db
      .prepare(
        `SELECT COALESCE(SUM(status <> 'deleted'), 0) AS project_count,
                COALESCE(SUM(status = 'deleted'), 0) AS trashed_count,
                COALESCE(SUM(document_bytes), 0) AS document_bytes
       FROM projects WHERE user_id = ?`
      )
      .bind(userId)
      .first<{
        project_count: number;
        trashed_count: number;
        document_bytes: number;
      }>();
    const revisions = await db
      .prepare(
        `SELECT COUNT(*) AS revision_count, COALESCE(SUM(revisions.document_bytes), 0) AS revision_bytes
       FROM revisions
       JOIN projects ON projects.id = revisions.project_id
       WHERE projects.user_id = ?`
      )
      .bind(userId)
      .first<{ revision_count: number; revision_bytes: number }>();
    const encrypted = await this.encryptedProjectUsage(userId);
    const artifacts = await this.accountArtifactUsage(userId);
    const entitlements = await this.ownerEntitlements(userId);
    const projectStorageBytes =
      (await this.plaintextProjectStorageBytes(userId)) + encrypted.storedBytes;
    // In-flight uploads hold their room, as the quota triggers count them.
    const artifactReservedBytes = Math.max(
      0,
      (await this.accountArtifactQuotaBytes(userId)) - artifacts.bytes
    );
    return {
      projectCount: totals?.project_count ?? 0,
      trashedProjectCount: totals?.trashed_count ?? 0,
      documentBytes: (totals?.document_bytes ?? 0) + encrypted.documentBytes,
      revisionBytes: (revisions?.revision_bytes ?? 0) + encrypted.revisionBytes,
      revisionCount: (revisions?.revision_count ?? 0) + encrypted.revisionCount,
      projectStorageBytes,
      storageBytes:
        projectStorageBytes + artifacts.bytes + artifactReservedBytes,
      storageLimitBytes: entitlements.storageLimitBytes,
      documentLimitBytes: this.projectDocumentLimitBytes(),
      maxRevisionsPerProject: MAX_PROJECT_REVISIONS,
      artifactBytes: artifacts.bytes,
      artifactCount: artifacts.count,
      artifactReservedBytes,
      artifactLimitBytes: entitlements.storageLimitBytes,
      entitlements
    };
  }

  /**
   * Plaintext project storage as the quota triggers measure it (migrations
   * 0022 and 0043): documents and revisions held inline in D1 by their
   * `document_bytes`, and those moved to R2, with externalized source
   * assets, by their stored (compressed) size. A project staged for
   * decryption counts once its cutover lands, as in the triggers.
   */
  private async plaintextProjectStorageBytes(userId: UserId): Promise<number> {
    const staged = (await isE2eeReverseStorageReady(this.env.DB))
      ? ' AND projects.id NOT IN (SELECT project_id FROM e2ee_decrypt_staged_projects)'
      : '';
    // The unary + keeps SQLite from answering `document_object_id IS NULL`
    // through the document-object indexes, which hold every account's
    // inline rows under one key: it walks this owner's projects (and their
    // revisions) instead, as migration 0049's view does.
    const row = await this.env
      .DB!.prepare(
        `SELECT
           COALESCE((SELECT SUM(document_bytes) FROM projects
                     WHERE user_id = ?1 AND +document_object_id IS NULL), 0)
         + COALESCE((SELECT SUM(revisions.document_bytes) FROM revisions
                     JOIN projects ON projects.id = revisions.project_id
                     WHERE projects.user_id = ?1
                       AND +revisions.document_object_id IS NULL), 0)
         + COALESCE((SELECT SUM(objects.stored_bytes)
                     FROM project_document_objects objects
                     JOIN projects ON projects.id = objects.project_id
                     WHERE projects.user_id = ?1${staged}), 0)
         + COALESCE((SELECT SUM(assets.stored_bytes)
                     FROM project_storage_assets assets
                     JOIN projects ON projects.id = assets.project_id
                     WHERE projects.user_id = ?1${staged}), 0) AS bytes`
      )
      .bind(userId)
      .first<{ bytes: number }>();
    return row?.bytes ?? 0;
  }

  /**
   * What the account stores of its encrypted projects (ADR-024 Phase 4). An
   * encrypted project's row keeps `document_bytes = 0` and has no
   * `revisions` rows, so the plaintext sums miss it entirely: each head's
   * envelope is its document bytes, the named saves' envelopes are its
   * revisions, and every retained envelope is what its quota trigger
   * (migration 0042) counts. Zero before migration 0033.
   */
  private async encryptedProjectUsage(userId: UserId): Promise<{
    documentBytes: number;
    revisionBytes: number;
    revisionCount: number;
    storedBytes: number;
  }> {
    const none = {
      documentBytes: 0,
      revisionBytes: 0,
      revisionCount: 0,
      storedBytes: 0
    };
    if (!(await isE2eeProjectVersionStorageReady(this.env.DB))) return none;
    const row = await this.env
      .DB!.prepare(
        `SELECT
           COALESCE((SELECT SUM(v.envelope_bytes)
                     FROM e2ee_project_versions v
                     JOIN projects p ON p.id = v.project_id
                     WHERE p.user_id = ?1 AND p.storage_format = 2
                       AND v.document_version = p.document_version), 0)
             AS document_bytes,
           COALESCE((SELECT SUM(v.envelope_bytes)
                     FROM e2ee_project_revisions r
                     JOIN e2ee_project_versions v
                       ON v.project_id = r.project_id
                      AND v.document_version = r.document_version
                     JOIN projects p ON p.id = r.project_id
                     WHERE p.user_id = ?1 AND p.storage_format = 2), 0)
             AS revision_bytes,
           (SELECT COUNT(*) FROM e2ee_project_revisions r
            JOIN projects p ON p.id = r.project_id
            WHERE p.user_id = ?1 AND p.storage_format = 2) AS revision_count,
           COALESCE((SELECT SUM(v.envelope_bytes)
                     FROM e2ee_project_versions v
                     JOIN projects p ON p.id = v.project_id
                     WHERE p.user_id = ?1 AND p.storage_format = 2
                       AND (v.envelope_key IS NOT NULL
                            OR v.envelope_inline IS NOT NULL)), 0)
             AS stored_bytes`
      )
      .bind(userId)
      .first<{
        document_bytes: number;
        revision_bytes: number;
        revision_count: number;
        stored_bytes: number;
      }>();
    return row
      ? {
          documentBytes: row.document_bytes,
          revisionBytes: row.revision_bytes,
          revisionCount: row.revision_count,
          storedBytes: row.stored_bytes
        }
      : none;
  }

  /**
   * Slice 7-3 (ADR-024 Phase 7, the beta-only reverse path): stores one
   * decrypted document of an encrypted project beside its ciphertext, under
   * the owner's live decrypt lease, which every statement carries
   * (`fence`): its R2 object and storage assets, and with `revision` the
   * save state's row under its own id. The project row is not touched; the
   * cutover points it at the staged head. Staged bytes count toward no
   * quota until then (migration 0043), so no capacity check runs; the
   * cutover checks the owner's limits. A save state already staged under
   * its id answers as staged, and so does a head equal to the journaled
   * one (`journaledHead`: the same version and object checksum), which the
   * caller still records under the lease.
   */
  async stageDecryptedDocument(
    userId: UserId,
    input: {
      projectId: string;
      document: ProjectDocument;
      storage?: ClientProjectStorage;
      /**
       * A save state, under its own id. `authorUserId` is who saved it, as
       * the request names them: kept only when the encrypted save state
       * under the same id records that author and the account still exists,
       * else the owner staging it.
       */
      revision?: { revisionId: string; reason: string; authorUserId?: string };
      /** The head the migration row journals, if any. */
      journaledHead?: { version: number; checksumSha256: string };
      fence: DecryptStagingFence;
    }
  ): Promise<{
    objectId: string;
    checksumSha256: string;
    version: number;
    staged: boolean;
  }> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB || !this.projectStorageBucket()) {
      throw new ProjectObjectStorageError(
        'Project object storage is not configured.'
      );
    }
    const document = withoutDerivedProjection(input.document);
    if (
      document.projectId !== input.projectId ||
      document.ownerUserId !== userId
    ) {
      throw new ProjectNotFoundError(input.projectId);
    }
    const fence = input.fence;
    // R2 cannot carry the fence, so it is asked again right before each
    // object a repair stores, and last before anything answers as staged.
    const assertFenced = async () => {
      const current = await this.env
        .DB!.prepare(`SELECT 1 AS current WHERE ${fence.live.sql}`)
        .bind(...fence.live.binds)
        .first<{ current: number }>();
      if (!current) throw new DecryptStagingLeaseError();
    };
    const revision = input.revision;
    if (revision) {
      // A save state as it was saved, possibly long ago and at another
      // version than its staged copy: it names itself as its newest
      // revision, once. (`assertClientSavePoint` is for a save made now.)
      const latest = document.revisions.at(-1);
      if (
        !latest ||
        latest.revisionId !== revision.revisionId ||
        document.revisions.filter(
          (record) => record.revisionId === revision.revisionId
        ).length !== 1
      ) {
        throw new SavePointRequestError(
          'The newest revision is not the save point this request names.'
        );
      }
      const existing = await this.env.DB.prepare(
        `SELECT r.project_id, o.id AS object_id, o.checksum_sha256
         FROM revisions r
         LEFT JOIN project_document_objects o ON o.id = r.document_object_id
         WHERE r.id = ?`
      )
        .bind(revision.revisionId)
        .first<{
          project_id: string;
          object_id: string | null;
          checksum_sha256: string | null;
        }>();
      if (existing) {
        if (
          existing.project_id !== input.projectId ||
          !existing.object_id ||
          !existing.checksum_sha256
        ) {
          throw new RevisionIdCollisionError();
        }
        // A first attempt may have committed these rows and then failed to
        // store a source asset again (`ensureWrittenAssets`): its retry
        // repairs it before answering staged.
        await this.repairStoredAssets(
          input.projectId,
          (input.storage
            ? await prepareClientProjectStorageSnapshot(document, input.storage)
            : await prepareProjectStorageSnapshot(document)
          ).assets,
          assertFenced
        );
        await assertFenced();
        return {
          objectId: existing.object_id,
          checksumSha256: existing.checksum_sha256,
          version: document.version,
          staged: true
        };
      }
    }
    assertPersistableDocument(document, MAX_CLOUD_PROJECT_DOCUMENT_BYTES);
    const journaled = input.journaledHead;
    if (!revision && journaled && journaled.version === document.version) {
      // A resumed run stages the same head again: the journal's object
      // answers for it, and no second object is left beside it.
      const prepared = input.storage
        ? await prepareClientProjectStorageSnapshot(document, input.storage)
        : await prepareProjectStorageSnapshot(document);
      if (prepared.checksumSha256 === journaled.checksumSha256) {
        const existing = await this.env.DB.prepare(
          `SELECT id FROM project_document_objects
           WHERE project_id = ? AND checksum_sha256 = ? AND state = 'committed'
           ORDER BY created_at DESC, id DESC LIMIT 1`
        )
          .bind(input.projectId, journaled.checksumSha256)
          .first<{ id: string }>();
        if (existing) {
          await this.repairStoredAssets(
            input.projectId,
            prepared.assets,
            assertFenced
          );
          await assertFenced();
          return {
            objectId: existing.id,
            checksumSha256: journaled.checksumSha256,
            version: document.version,
            staged: true
          };
        }
      }
    }
    const objectFence = `EXISTS (SELECT 1 FROM project_document_objects
      WHERE id = ? AND project_id = ?)`;
    const latest = document.revisions.at(-1);
    const db = this.env.DB;
    const assetInserts = (
      objectId: string,
      createdAt: string,
      assets: readonly ProjectStorageAssetObject[]
    ) =>
      assets.map((asset) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO project_storage_assets
               (id, project_id, kind, object_key, checksum_sha256,
                logical_bytes, stored_bytes, content_encoding, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${objectFence}
               AND ${fence.sql}`
          )
          .bind(
            `project_asset_${crypto.randomUUID()}`,
            input.projectId,
            asset.kind,
            asset.objectKey,
            asset.checksumSha256,
            asset.logicalBytes,
            asset.storedBytes,
            asset.contentEncoding,
            createdAt,
            objectId,
            input.projectId,
            ...fence.binds
          )
      );
    // The save state's row is what the decryption journal lists as staged
    // (and what the cutover then relies on), so it lands only after this
    // write's source assets are verified in R2: first the object and asset
    // rows (from then on no cleanup can claim those keys), then the repair,
    // then the revision. A failed repair leaves no revision row, so a
    // resumed run stages it again instead of skipping it.
    const journalRevision = async (objectId: string) => {
      if (!revision || !latest) return;
      const [inserted] = await db.batch([
        db
          .prepare(
            `INSERT INTO revisions
               (id, project_id, reason, document_json, document_object_id,
                document_bytes, created_at, author_user_id)
             SELECT ?, ?, ?, ?, ?, ?, ?,
                    COALESCE((SELECT author.id FROM users author
                              JOIN e2ee_project_revisions saved
                                ON saved.author_user_id = author.id
                              WHERE saved.project_id = ?
                                AND saved.revision_id = ?
                                AND author.id = ?), ?)
             WHERE ${objectFence} AND ${fence.live.sql}`
          )
          .bind(
            revision.revisionId,
            input.projectId,
            revision.reason,
            projectObjectEnvelope(document, objectId),
            objectId,
            persistedDocumentBytes(document),
            latest.createdAt,
            // Who saved it, as the encrypted history records them.
            input.projectId,
            revision.revisionId,
            revision.authorUserId ?? null,
            userId,
            objectId,
            input.projectId,
            ...fence.live.binds
          )
      ]);
      if ((inserted?.meta?.changes ?? 0) !== 1) {
        throw new DecryptStagingLeaseError();
      }
    };
    // An earlier attempt at this same document may have committed its
    // object and asset rows, then failed to repair an asset, and so was
    // never journaled. Its object is reused rather than a second one
    // stored: an unjournaled copy would count against the cutover's storage
    // check, which a cutover it blocks would never get to sweep.
    const reusable = await this.unjournaledStagedObject(
      input.projectId,
      document,
      input.storage
    );
    if (reusable) {
      const assetRows = assetInserts(
        reusable.objectId,
        nowIso(),
        reusable.prepared.assets
      );
      if (assetRows.length) await db.batch(assetRows);
      await this.repairStoredAssets(
        input.projectId,
        reusable.prepared.assets,
        assertFenced
      );
      await journalRevision(reusable.objectId);
      // The head's journal entry is recorded by the caller under its
      // lease; still only while this lease holds.
      if (!revision) await assertFenced();
      return {
        objectId: reusable.objectId,
        checksumSha256: reusable.prepared.checksumSha256,
        version: document.version,
        staged: false
      };
    }
    const write = await this.putProjectStorageObjects(document, {
      ...(input.storage ? { storage: input.storage } : {}),
      stagedForDecryption: true
    });
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO project_document_objects
             (id, project_id, object_key, checksum_sha256, logical_bytes,
              stored_bytes, content_encoding, state, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, 'committed', ? WHERE ${fence.sql}`
        )
        .bind(
          write.objectId,
          input.projectId,
          write.objectKey,
          write.prepared.checksumSha256,
          write.prepared.logicalBytes,
          write.prepared.storedBytes,
          write.prepared.contentEncoding,
          write.createdAt,
          ...fence.binds
        ),
      ...assetInserts(write.objectId, write.createdAt, write.prepared.assets)
    ];
    let results: Awaited<ReturnType<D1Database['batch']>>;
    try {
      results = await db.batch(statements);
    } catch (error) {
      await this.discardStagedWrite(input.projectId, write);
      throw error;
    }
    if ((results[0]?.meta?.changes ?? 0) !== 1) {
      await this.discardStagedWrite(input.projectId, write);
      throw new DecryptStagingLeaseError();
    }
    // A failure here leaves an unjournaled staged object, which the next
    // attempt at this document reuses (and the purge of superseded staged
    // documents sweeps otherwise), and no journal entry.
    await this.ensureWrittenAssets(write, assertFenced);
    await journalRevision(write.objectId);
    return {
      objectId: write.objectId,
      checksumSha256: write.prepared.checksumSha256,
      version: document.version,
      staged: false
    };
  }

  /**
   * A committed staged document object of `projectId` that no project or
   * revision names yet and that holds exactly `document` (by its storage
   * checksum), with its R2 object present: what an attempt that committed
   * its rows and then failed before its journal entry leaves behind.
   */
  private async unjournaledStagedObject(
    projectId: string,
    document: ProjectDocument,
    storage: ClientProjectStorage | undefined
  ): Promise<{
    objectId: string;
    prepared: PreparedProjectStorageSnapshot;
  } | null> {
    const { results } = await this.env
      .DB!.prepare(
        `SELECT o.id, o.object_key, o.checksum_sha256
         FROM project_document_objects o
         WHERE o.project_id = ? AND o.state = 'committed'
           AND NOT EXISTS (SELECT 1 FROM projects p
                           WHERE p.document_object_id = o.id)
           AND NOT EXISTS (SELECT 1 FROM revisions r
                           WHERE r.document_object_id = o.id)
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 32`
      )
      .bind(projectId)
      .all<{ id: string; object_key: string; checksum_sha256: string }>();
    const candidates = results ?? [];
    if (!candidates.length) return null;
    const prepared = storage
      ? await prepareClientProjectStorageSnapshot(document, storage)
      : await prepareProjectStorageSnapshot(document);
    const match = candidates.find(
      (row) => row.checksum_sha256 === prepared.checksumSha256
    );
    if (!match) return null;
    const bucket = this.projectStorageBucket();
    if (bucket && typeof bucket.head === 'function') {
      if (!(await bucket.head(match.object_key))) return null;
    }
    return { objectId: match.id, prepared };
  }

  /** Removes a staged write's objects that no row names (slice 7-3). */
  private async discardStagedWrite(
    projectId: string,
    write: ProjectStorageWrite
  ): Promise<void> {
    const bucket = this.projectStorageBucket();
    if (!bucket) return;
    try {
      const named = await this.env
        .DB!.prepare(
          'SELECT 1 AS named FROM project_document_objects WHERE id = ?'
        )
        .bind(write.objectId)
        .first<{ named: number }>();
      if (named) return;
      // Content-addressed asset keys only under a claim (migration 0050):
      // a concurrent write of the same source may name them meanwhile.
      const claim = await claimObjectKeysForDelete(
        this.env.DB!,
        write.missingAssets.map((asset) => asset.objectKey)
      );
      try {
        await Promise.allSettled([
          bucket.delete(write.objectKey),
          claim.deleteObjects(bucket)
        ]);
      } finally {
        await claim.release();
      }
    } catch {
      // An orphaned object is harmless; the project's purge sweeps it.
    }
  }

  /**
   * The staged plaintext head of a decrypting project (slice 7-3): the
   * newest committed document object of the project with this checksum,
   * read back and verified, summarized for the cutover's project row.
   */
  async decryptStagedHead(
    projectId: string,
    checksumSha256: string
  ): Promise<DecryptStagedHead | null> {
    if (!this.env.DB) return null;
    const row = await this.env.DB.prepare(
      `SELECT id FROM project_document_objects
       WHERE project_id = ? AND checksum_sha256 = ? AND state = 'committed'
       ORDER BY created_at DESC, id DESC LIMIT 1`
    )
      .bind(projectId, checksumSha256)
      .first<{ id: string }>();
    if (!row) return null;
    const document = await this.loadProjectObject(projectId, row.id);
    if (document.projectId !== projectId) return null;
    return {
      objectId: row.id,
      envelope: projectObjectEnvelope(document, row.id),
      version: document.version,
      name: document.name,
      lastRevisionId: (document.revisions.at(-1)?.revisionId as string) ?? null,
      revisionCount: document.revisions.length,
      documentBytes: persistedDocumentBytes(document)
    };
  }

  /**
   * The continuous-sync write: the same fenced update as `saveRevision`,
   * without the `revisions` insert. Splitting them is what makes autosave
   * affordable — a revision row is a whole extra copy of the document, and
   * writing one per autosave would make stored bytes a function of how fast
   * somebody types rather than of how much work they did.
   */
  async saveDocument(
    userId: UserId,
    request: SaveProjectDocumentRequest,
    options?: ProjectWriteOptions & { expectedHead?: ProjectCopyStoredHead }
  ): Promise<SaveProjectDocumentResponse> {
    assertPlaintextWritesAllowed(this.env);
    const expectedHead = options?.expectedHead;
    if (!this.env.DB) {
      return getInMemoryPersistence().saveDocument(userId, request);
    }
    const access = await this.requireRestProjectWrite(
      userId,
      request.projectId
    );
    // Quota, archive and storage work follow; the final UPDATE repeats the
    // access rule so a removal, demotion or sharing switch in between
    // refuses the save.
    const liveEditor = withWriteSessionGuard(
      projectLiveAccessSql(this.env, 'projects', userId, 'edit'),
      options?.sessionGuard
    );
    // The UPDATE's expected-version predicate binds this bound to the stored head.
    if (
      !documentVersionCanAdvance(
        request.document.version,
        request.expectedVersion
      )
    ) {
      throw new RevisionConflictError(
        request.projectId,
        request.expectedVersion
      );
    }
    const archives = await this.loadCopiedImportArchives(
      userId,
      request.projectId
    );
    // Stored as the browser built it (ADR-024 Phase 1), apart from the
    // trusted source aliases the account still resolves.
    const normalized = withoutDerivedProjection(
      reconcileCopiedImportSources(request.document, archives)
    );
    const storage = reconciledClientStorage(options?.storage, archives);
    if (
      normalized.projectId !== request.projectId ||
      normalized.ownerUserId !== access.ownerUserId
    ) {
      throw new ProjectNotFoundError(request.projectId);
    }
    await this.refreshAccountQuota(access.ownerUserId);
    this.assertDocumentCanBeStored(normalized);
    const discardGuard = meshDiscardCommitGuard(normalized);
    const headGuard = expectedHead
      ? ' AND document_json = ? AND document_object_id IS ?'
      : '';
    const headBindings = expectedHead
      ? [expectedHead.documentJson, expectedHead.documentObjectId]
      : [];
    const updatedAt = nowIso();
    if (this.projectStorageBucket()) {
      await this.assertProjectVersion(
        request.projectId,
        access.ownerUserId,
        request.expectedVersion
      );
      const write = await this.putProjectStorageObjects(normalized, {
        storage,
        replacesHead: true
      });
      const envelope = projectObjectEnvelope(normalized, write.objectId);
      const assetStatements = this.projectAssetStatements(
        request.projectId,
        write
      );
      const statements = [
        this.documentObjectInsert(request.projectId, write, 'pending'),
        this.env.DB.prepare(
          `UPDATE projects
           SET document_json = ?, document_object_id = ?, document_version = ?,
               document_bytes = ?, updated_at = ?, name = ?,
               last_revision_id = ?, revision_count = ?
           WHERE id = ? AND user_id = ? AND document_version = ?
             AND ${liveEditor.sql}${discardGuard.sql}${headGuard}
             AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)`
        ).bind(
          envelope,
          write.objectId,
          normalized.version,
          persistedDocumentBytes(normalized),
          updatedAt,
          normalized.name,
          normalized.revisions.at(-1)?.revisionId ?? null,
          normalized.revisions.length,
          request.projectId,
          access.ownerUserId,
          request.expectedVersion,
          ...liveEditor.bindings,
          ...discardGuard.bindings,
          ...headBindings
        ),
        this.env.DB.prepare(
          `UPDATE project_document_objects
           SET state = 'committed'
           WHERE id = ? AND EXISTS (
             SELECT 1 FROM projects
             WHERE id = ? AND document_object_id = ?
           )`
        ).bind(write.objectId, request.projectId, write.objectId),
        ...assetStatements
      ];
      let results: Array<{ meta?: { changes?: number } }> | null = null;
      try {
        results = await this.env.DB.batch(statements);
      } catch (error) {
        const resolution = await this.reconcileProjectStorageWrite(
          request.projectId,
          access.ownerUserId,
          write
        );
        if (resolution.state !== 'committed') {
          if (resolution.state === 'unknown') {
            throw new ProjectObjectStorageError(
              'Cloud project save outcome could not be verified.'
            );
          }
          if (resolution.state === 'superseded') {
            if (resolution.currentVersion === null) {
              throw new ProjectNotFoundError(request.projectId);
            }
            await this.requireLiveEditRole(userId, request.projectId);
            throw new RevisionConflictError(
              request.projectId,
              resolution.currentVersion
            );
          }
          throw projectQuotaError(
            error,
            await this.ownerEntitlements(access.ownerUserId)
          );
        }
      }
      const projectUpdate = results?.[1];
      if (results && projectUpdate?.meta?.changes !== 1) {
        const resolution = await this.reconcileProjectStorageWrite(
          request.projectId,
          access.ownerUserId,
          write
        );
        if (resolution.state === 'committed') {
          await this.ensureWrittenAssets(write);
          await this.pruneUnreferencedProjectObjects(request.projectId);
          return {
            projectId: request.projectId,
            version: normalized.version,
            updatedAt
          };
        }
        if (resolution.state === 'unknown') {
          throw new ProjectObjectStorageError(
            'Cloud project save outcome could not be verified.'
          );
        }
        if (resolution.currentVersion === null) {
          throw new ProjectNotFoundError(request.projectId);
        }
        await this.requireLiveEditRole(userId, request.projectId);
        throw new RevisionConflictError(
          request.projectId,
          resolution.currentVersion
        );
      }
      await this.ensureWrittenAssets(write);
      await this.pruneUnreferencedProjectObjects(request.projectId);
      return {
        projectId: request.projectId,
        version: normalized.version,
        updatedAt
      };
    }
    let result: Awaited<ReturnType<D1PreparedStatement['run']>>;
    try {
      result = await this.env.DB.prepare(
        `UPDATE projects SET document_json = ?, document_version = ?, document_bytes = ?, updated_at = ?, name = ? WHERE id = ? AND user_id = ? AND document_version = ? AND ${liveEditor.sql}${discardGuard.sql}${headGuard}
             AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)`
      )
        .bind(
          JSON.stringify(normalized),
          normalized.version,
          persistedDocumentBytes(normalized),
          updatedAt,
          normalized.name,
          request.projectId,
          access.ownerUserId,
          request.expectedVersion,
          ...liveEditor.bindings,
          ...discardGuard.bindings,
          ...headBindings
        )
        .run();
    } catch (error) {
      throw projectQuotaError(
        error,
        await this.ownerEntitlements(access.ownerUserId)
      );
    }
    if (result.meta?.changes === 0) {
      await this.requireLiveEditRole(userId, request.projectId);
      const current = await this.env.DB.prepare(
        `SELECT document_version FROM projects WHERE id = ? AND user_id = ?`
      )
        .bind(request.projectId, access.ownerUserId)
        .first<{ document_version: number }>();
      if (!current) {
        throw new ProjectNotFoundError(request.projectId);
      }
      throw new RevisionConflictError(
        request.projectId,
        current.document_version
      );
    }
    return {
      projectId: request.projectId,
      version: normalized.version,
      updatedAt
    };
  }

  async createUploadSession(
    userId: UserId,
    request: CreateUploadSessionRequest,
    options?: GuardedWriteOptions & {
      /**
       * Slice 7-3: a decrypted file of an encrypted project its owner is
       * turning back into plaintext, under the live decrypt lease this
       * fence names (the route checked it; the insert carries it). The
       * session records that lease (`leaseId`) and advances only under it.
       */
      decryptStaging?: DecryptStagingFence & { readonly leaseId: string };
    }
  ): Promise<CreateUploadSessionResponse> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().createUploadSession(userId, request);
    }
    const access = await this.requireProjectEdit(userId, request.projectId);
    const staging = options?.decryptStaging;
    if (staging) {
      if (
        access.role !== 'owner' ||
        isPlaintextStorageFormat(access.storageFormat)
      ) {
        throw new ProjectNotFoundError(request.projectId);
      }
    } else {
      // Artifact and upload routes are not under /api/projects/:id, so the
      // Worker's format gate does not see them: refuse here too. An
      // encrypted project's files are encrypted blobs (their own route).
      assertPlaintextProject(access);
    }
    if (!this.env.ARTIFACTS) {
      throw new ArtifactStorageError();
    }
    // Slice 7-1: a project staged for encryption takes no new plaintext
    // files, whatever the Worker checked before. A decrypt staging's own
    // file (slice 7-3) is the one plaintext upload a migrating project
    // takes: it carries the decrypt lease instead of the not-migrating
    // fence, which would refuse it.
    if (!staging) await this.refuseIfMigrating(request.projectId);
    const initiator = (await isUploadSessionAdmissionReady(this.env.DB))
      ? [userId]
      : [];
    // Admission is charged to the project owner, including cleanup.
    await this.purgeExpiredUploadSessionsForOwner(access.ownerUserId);
    await this.refreshAccountQuota(access.ownerUserId);
    if (staging) {
      await this.assertDecryptStagingFileCapacity(
        access.ownerUserId,
        request.projectId
      );
    }
    const session = createUploadSessionRecord({
      ...request,
      ...(request.metadata
        ? { metadata: clientUploadMetadata(request.metadata) }
        : {})
    });
    const storedMetadata = staging
      ? { ...session.metadata, [DECRYPT_LEASE_METADATA_KEY]: staging.leaseId }
      : session.metadata;
    const notMigrating = staging
      ? ''
      : await this.plaintextUploadFence('projects.id');
    const liveEditor = projectLiveAccessSql(
      this.env,
      'projects',
      userId,
      'edit'
    );
    const live = writeSessionFence(options?.sessionGuard);
    try {
      const inserted = await this.env.DB.prepare(
        `INSERT INTO upload_sessions
         (id, artifact_id, project_id, object_key, file_name, content_type,
          kind, metadata_json, expires_at, owner_user_id, reserved_bytes,
          reservation_state, multipart_upload_id, completion_started_at,
          upload_protocol_version${initiator.length ? ', initiator_user_id' : ''})
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', NULL, NULL, 1${initiator.length ? ', ?' : ''}
         WHERE EXISTS (
           SELECT 1 FROM projects
           WHERE id = ? AND user_id = ?
             AND ${liveEditor.sql}
             AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)${notMigrating}
         )${staging ? ` AND ${staging.sql}` : ''}${live.sql}`
      )
        .bind(
          session.uploadSessionId,
          session.artifactId,
          request.projectId,
          session.objectKey,
          session.fileName,
          session.contentType,
          session.kind,
          JSON.stringify(storedMetadata),
          session.expiresAt,
          access.ownerUserId,
          ...initiator,
          request.projectId,
          access.ownerUserId,
          ...liveEditor.bindings,
          ...(staging?.binds ?? []),
          ...live.bindings
        )
        .run();
      if (inserted.meta?.changes === 0) {
        if (staging) throw new DecryptStagingLeaseError();
        await this.refuseIfMigrating(request.projectId);
        throw new ProjectNotFoundError(request.projectId);
      }
    } catch (error) {
      throw artifactAccountingError(
        error,
        (await this.ownerEntitlements(access.ownerUserId)).storageLimitBytes
      );
    }
    return { session };
  }

  async preflightUploadBody(
    userId: UserId,
    uploadSessionId: string,
    part?: { uploadId: string; partNumber: number }
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().preflightUploadBody(
        userId,
        uploadSessionId,
        part
      );
    }
    const upload = await this.requireUploadSession(
      userId,
      uploadSessionId,
      false
    );
    if (part) {
      this.assertUploadPartTarget(
        upload,
        part.uploadId,
        part.partNumber,
        false
      );
    } else {
      this.assertSingleUploadTarget(upload);
    }
  }

  private assertSingleUploadTarget(upload: CheckedUploadSession): void {
    if (
      upload.reservationState !== 'open' &&
      !(
        upload.singlePart &&
        ['uploading', 'completing', 'completed'].includes(
          upload.reservationState
        )
      )
    ) {
      throw new ArtifactStorageError('Upload session is already in use.');
    }
  }

  async putUpload(
    userId: UserId,
    uploadSessionId: string,
    body: ArrayBuffer,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().putUpload(userId, uploadSessionId, body);
    }
    if (body.byteLength < 1 || body.byteLength > 25 * 1024 * 1024) {
      throw new ArtifactStorageError('Artifact is empty or too large.');
    }
    const upload = await this.requireUploadSession(userId, uploadSessionId);
    this.assertSingleUploadTarget(upload);
    if (
      upload.reservationState === 'completed' &&
      upload.singlePart &&
      upload.multipartUploadId !== null &&
      upload.reservedBytes === body.byteLength
    ) {
      const stored = await this.env.ARTIFACTS!.get(upload.objectKey);
      if (stored?.size === body.byteLength) {
        const storedBody = new Uint8Array(await stored.arrayBuffer());
        const retriedBody = new Uint8Array(body);
        if (storedBody.every((byte, index) => byte === retriedBody[index])) {
          await this.refuseIfSessionEnded(options?.sessionGuard);
          return;
        }
      }
    }
    if (
      upload.reservationState === 'completing' &&
      upload.singlePart &&
      upload.multipartUploadId
    ) {
      const parts = await this.uploadParts(uploadSessionId);
      if (
        parts.length === 1 &&
        parts[0]?.partNumber === 1 &&
        parts[0]?.bytes === body.byteLength &&
        parts[0]?.etag
      ) {
        await this.completeMultipartUploadInternal(
          userId,
          uploadSessionId,
          {
            uploadId: upload.multipartUploadId,
            parts: [{ partNumber: 1, etag: parts[0].etag }]
          },
          true,
          options?.sessionGuard
        );
        return this.putUpload(userId, uploadSessionId, body, options);
      }
    }
    let uploadId: string;
    if (
      upload.reservationState === 'uploading' &&
      upload.singlePart &&
      upload.multipartUploadId
    ) {
      uploadId = upload.multipartUploadId;
    } else {
      if (
        upload.reservationState !== 'open' ||
        upload.multipartUploadId !== null ||
        upload.reservedBytes !== 0
      ) {
        throw new ArtifactStorageError('Upload session is already in use.');
      }
      const multipart = await this.env.ARTIFACTS!.createMultipartUpload(
        upload.objectKey,
        {
          httpMetadata: { contentType: upload.contentType }
        }
      );
      let claimed: number | undefined;
      const notMigrating = await this.plaintextUploadFence(
        'upload_sessions.project_id',
        upload
      );
      const editor = uploadSessionEditSql(
        this.env,
        userId,
        nowIso(),
        options?.sessionGuard
      );
      try {
        const result = await this.env.DB.prepare(
          `UPDATE upload_sessions
         SET reservation_state = 'uploading', multipart_upload_id = ?,
             single_part = 1
         WHERE id = ? AND reservation_state = 'open'
           AND multipart_upload_id IS NULL AND reserved_bytes = 0
           AND single_part = 0
           ${editor.sql}${uploadGrantFence(upload)}${notMigrating}${this.stagingLeaseFence(upload)}`
        )
          .bind(multipart.uploadId, uploadSessionId, ...editor.bindings)
          .run();
        claimed = result.meta?.changes;
      } catch (error) {
        await multipart.abort().catch(() => undefined);
        throw artifactAccountingError(
          error,
          (await this.ownerEntitlements(upload.ownerUserId)).storageLimitBytes
        );
      }
      if (claimed !== 1) {
        await multipart.abort().catch(() => undefined);
        await this.refuseIfMigrating(upload.projectId, upload);
        await this.refuseIfStagingLeaseLost(upload);
        throw new ArtifactStorageError('Upload session changed during upload.');
      }
      uploadId = multipart.uploadId;
    }
    const part = await this.putUploadPartInternal(
      userId,
      uploadSessionId,
      uploadId,
      1,
      body,
      true,
      options?.sessionGuard
    );
    await this.completeMultipartUploadInternal(
      userId,
      uploadSessionId,
      { uploadId, parts: [part] },
      true,
      options?.sessionGuard
    );
  }

  /**
   * Loads and authorizes an upload session for a chunked-upload call. Every
   * part call re-validates: sessions expire mid-upload, and project access
   * can be revoked between parts.
   */
  private async loadUploadSession(
    uploadSessionId: string
  ): Promise<DurableUploadSession | null> {
    // The encrypted-blob marker only once migration 0034 put it there.
    const blobKind = (await isE2eeContentBlobStorageReady(this.env.DB))
      ? ', e2ee_blob_kind'
      : '';
    const initiator = (await isUploadSessionAdmissionReady(this.env.DB))
      ? `, initiator_user_id, COALESCE(initiator_user_id <> owner_user_id, 0) AS collaborator_initiated,
          NOT (${UPLOAD_GRANT_LIVE_SQL}) AS grant_revoked`
      : '';
    const upload = await this.env
      .DB!.prepare(
        `SELECT id, artifact_id, project_id, object_key, file_name,
                content_type, kind, metadata_json, expires_at, owner_user_id,
                reserved_bytes, reservation_state, multipart_upload_id,
                single_part, upload_protocol_version,
                completion_started_at${blobKind}${initiator}
         FROM upload_sessions WHERE id = ?`
      )
      .bind(uploadSessionId)
      .first<{
        id: string;
        artifact_id: string;
        project_id: string;
        object_key: string;
        file_name: string;
        content_type: string;
        kind: ArtifactRecord['kind'];
        metadata_json: string;
        expires_at: string;
        owner_user_id: string | null;
        reserved_bytes: number;
        reservation_state: string;
        multipart_upload_id: string | null;
        single_part: number;
        upload_protocol_version: number;
        completion_started_at: number | null;
        e2ee_blob_kind?: string | null;
        initiator_user_id?: string | null;
        collaborator_initiated?: number;
        grant_revoked?: number;
      }>();
    if (!upload) return null;
    if (
      !upload.owner_user_id ||
      !isUploadReservationState(upload.reservation_state) ||
      !Number.isSafeInteger(upload.reserved_bytes) ||
      upload.reserved_bytes < 0 ||
      ![0, 1].includes(upload.single_part) ||
      ![0, 1].includes(upload.upload_protocol_version) ||
      (upload.reservation_state === 'open' &&
        (upload.reserved_bytes !== 0 ||
          upload.multipart_upload_id !== null ||
          upload.single_part !== 0)) ||
      (upload.single_part === 1 && upload.multipart_upload_id === null) ||
      (upload.reservation_state === 'legacy' && upload.reserved_bytes !== 0) ||
      (upload.reservation_state === 'completing' &&
        (!Number.isSafeInteger(upload.completion_started_at) ||
          upload.completion_started_at === null ||
          upload.completion_started_at < 0)) ||
      (upload.reservation_state !== 'completing' &&
        upload.completion_started_at !== null) ||
      (['uploading', 'completing', 'completed'].includes(
        upload.reservation_state
      ) &&
        !upload.multipart_upload_id) ||
      (upload.reserved_bytes > 0 && !upload.multipart_upload_id)
    ) {
      throw new ArtifactStorageError('Upload reservation state is invalid.');
    }
    const metadata = parseStoredUploadMetadata(upload.metadata_json);
    const stagingLease = upload.e2ee_blob_kind
      ? metadata[STAGING_LEASE_METADATA_KEY]
      : undefined;
    const decryptLease = upload.e2ee_blob_kind
      ? undefined
      : metadata[DECRYPT_LEASE_METADATA_KEY];
    return {
      uploadSessionId: upload.id,
      artifactId: upload.artifact_id,
      projectId: upload.project_id,
      objectKey: upload.object_key,
      fileName: upload.file_name,
      contentType: upload.content_type,
      kind: upload.kind,
      // The decrypt lease is the server's, never the file's.
      metadata: clientUploadMetadata(metadata),
      ownerUserId: toUserId(upload.owner_user_id),
      reservedBytes: upload.reserved_bytes,
      reservationState: upload.reservation_state,
      multipartUploadId: upload.multipart_upload_id,
      singlePart: upload.single_part === 1,
      uploadProtocolVersion: upload.upload_protocol_version,
      completionStartedAt: upload.completion_started_at,
      expiresAt: upload.expires_at,
      initiatorUserId: upload.initiator_user_id ?? null,
      collaboratorInitiated: upload.collaborator_initiated === 1,
      grantRevoked: upload.grant_revoked === 1,
      e2eeBlobKind: upload.e2ee_blob_kind ?? null,
      stagingLease: typeof stagingLease === 'string' ? stagingLease : null,
      decryptLease: typeof decryptLease === 'string' ? decryptLease : null
    };
  }

  private async requireUploadSession(
    userId: UserId,
    uploadSessionId: string,
    refreshQuota = true
  ): Promise<CheckedUploadSession> {
    const upload = await this.loadUploadSession(uploadSessionId);
    if (!upload?.e2eeBlobKind) assertPlaintextWritesAllowed(this.env);
    const expiresAt = upload ? Date.parse(upload.expiresAt) : Number.NaN;
    if (
      !upload ||
      upload.grantRevoked ||
      !Number.isFinite(expiresAt) ||
      expiresAt < Date.now()
    ) {
      throw new UploadSessionExpiredError();
    }
    const access = await this.requireProjectEdit(userId, upload.projectId);
    if (!this.env.ARTIFACTS) {
      throw new ArtifactStorageError();
    }
    if (upload.ownerUserId !== access.ownerUserId) {
      throw new ArtifactStorageError('Upload reservation owner is invalid.');
    }
    // ADR-024 Phase 4: an encrypted project takes only encrypted blobs, and
    // a plaintext project only ordinary artifacts, part by part. A plaintext
    // session opened before the project became encrypted writes nothing more,
    // nor (slice 7-1) one opened before its staging began: each statement
    // that advances it carries the same fence (`plaintextUploadFence`). An
    // encrypted-blob session of a staged project advances only while the
    // lease that opened it is the live one, so after a takeover the browser
    // left behind writes nothing more to the upload or its reservation
    // (#914 review; `stagingLeaseFence` in each advancing statement).
    let decryptStaged = false;
    if (upload.e2eeBlobKind === null) {
      // Slice 7-3: a decrypted file of an encrypted project being turned
      // back into plaintext, opened under the decrypt lease its session
      // names. It advances only while that exact lease is live (409
      // E2EE_MIGRATION_LEASE_LOST otherwise): not under a lease that took
      // over, nor as an ordinary plaintext session after the cutover. Its
      // statements carry that fence (`uploadDecryptLeaseSql`).
      decryptStaged = upload.decryptLease !== null;
      if (decryptStaged) {
        await this.refuseIfDecryptLeaseLost(upload);
      } else {
        assertPlaintextProject(access);
        await this.refuseIfMigrating(upload.projectId);
      }
    } else if (upload.stagingLease !== null) {
      await this.refuseIfStagingLeaseLost(upload);
    } else if (isPlaintextStorageFormat(access.storageFormat)) {
      throw new ArtifactStorageError(
        'This upload carries an encrypted blob, but the project is not end-to-end encrypted.'
      );
    }
    if (upload.reservationState === 'legacy') {
      throw new ArtifactStorageError(
        'Upload session predates durable quota accounting; start a new upload.'
      );
    }
    if (upload.uploadProtocolVersion !== 1) {
      throw new ArtifactStorageError(
        'Upload session predates the current upload protocol; start a new upload.'
      );
    }
    if (refreshQuota) await this.refreshAccountQuota(access.ownerUserId);
    return { ...upload, decryptStaged };
  }

  /**
   * Whether a plaintext project is being staged for encryption (slice 7-1,
   * migration 0042), so its plaintext uploads refuse (`refuseIfMigrating`).
   */
  /**
   * Whether an encrypted project is being turned back into plaintext
   * (slice 7-3, migration 0043 on 0042): its plaintext upload sessions,
   * which only the lease holder could open, carry decrypted files.
   */
  private async isStagedForDecryption(projectId: string): Promise<boolean> {
    if (!(await isE2eeReverseStorageReady(this.env.DB))) return false;
    const row = await this.env
      .DB!.prepare(
        `SELECT 1 AS staged FROM e2ee_project_migrations m
         JOIN projects p ON p.id = m.project_id
         WHERE m.project_id = ? AND m.direction = 'decrypt'
           AND m.state = 'staging' AND p.storage_format = 2`
      )
      .bind(projectId)
      .first<{ staged: number }>();
    return row?.staged === 1;
  }

  /**
   * Slice 7-3: refuses a decrypt staging's file session (`decryptLease`
   * set) unless the decrypt lease it was opened under is still the live
   * one of its encrypted project's staging: once it lapsed, moved to
   * another device, or the staging was cut over or abandoned, with
   * DecryptStagingLeaseError (409 E2EE_MIGRATION_LEASE_LOST). A no-op for
   * any other session.
   */
  private async refuseIfDecryptLeaseLost(
    upload: Pick<DurableUploadSession, 'projectId' | 'decryptLease'>
  ): Promise<void> {
    if (upload.decryptLease === null) return;
    const row = (await isE2eeReverseStorageReady(this.env.DB))
      ? await this.env
          .DB!.prepare(
            `SELECT 1 AS held FROM e2ee_project_migrations m
             JOIN projects p ON p.id = m.project_id
             WHERE m.project_id = ? AND m.direction = 'decrypt'
               AND m.state = 'staging' AND m.lease_id = ?
               AND m.lease_expires_at > ? AND p.storage_format = 2`
          )
          .bind(upload.projectId, upload.decryptLease, Date.now())
          .first<{ held: number }>()
      : null;
    if (row?.held !== 1) throw new DecryptStagingLeaseError();
  }

  private async isStagedForEncryption(projectId: string): Promise<boolean> {
    if (!(await isE2eeProjectMigrationStorageReady(this.env.DB))) return false;
    const row = await this.env
      .DB!.prepare(
        `SELECT 1 AS staged FROM e2ee_project_migrations
         WHERE project_id = ? AND direction = 'encrypt' AND state = 'staging'`
      )
      .bind(projectId)
      .first<{ staged: number }>();
    return row?.staged === 1;
  }

  /**
   * Slice 7-1: refuses a staged encrypted-blob session (`stagingLease` set)
   * whose lease lapsed, moved to another device, or whose staging ended,
   * with 409 E2EE_MIGRATION_LEASE_LOST. A no-op for any other session.
   */
  private async refuseIfStagingLeaseLost(
    upload: Pick<DurableUploadSession, 'projectId' | 'stagingLease'>
  ): Promise<void> {
    if (upload.stagingLease === null) return;
    const row = (await isE2eeProjectMigrationStorageReady(this.env.DB))
      ? await this.env
          .DB!.prepare(
            `SELECT 1 AS held FROM e2ee_project_migrations m
             JOIN projects p ON p.id = m.project_id
             WHERE m.project_id = ? AND m.direction = 'encrypt'
               AND m.state = 'staging' AND m.lease_id = ?
               AND m.lease_expires_at > ? AND p.storage_format = 1`
          )
          .bind(upload.projectId, upload.stagingLease, Date.now())
          .first<{ held: number }>()
      : null;
    if (row?.held !== 1) {
      throw new EncryptedBlobError(
        409,
        E2EE_MIGRATION_CODES.leaseLost,
        'This project’s migration lease lapsed or moved to another device. Start the migration again to resume.'
      );
    }
  }

  /**
   * ` AND <fence>` for a statement that advances `upload`, a staged
   * encrypted-blob session, so it lands nothing once the lease it was
   * opened under is no longer live (`uploadStagingLeaseSql` on `alias`,
   * a row of upload_sessions); '' for any other session.
   */
  private stagingLeaseFence(
    upload: Pick<DurableUploadSession, 'stagingLease'>,
    alias = 'upload_sessions'
  ): string {
    return upload.stagingLease === null
      ? ''
      : ` AND ${uploadStagingLeaseSql(alias, Date.now())}`;
  }

  /**
   * ` AND <fence>` on a row `upload_sessions` for a statement that
   * advances `session` under the lease it was opened with, of either
   * staging direction: a staged encrypted-blob session's staging lease
   * (`stagingLeaseFence`), or a decrypt staging's file session's decrypt
   * lease (`uploadDecryptLeaseSql`); '' for any other session.
   */
  private uploadLeaseFence(session: CheckedUploadSession): string {
    return session.decryptStaged
      ? ` AND ${uploadDecryptLeaseSql('upload_sessions', Date.now())}`
      : this.stagingLeaseFence(session);
  }

  /**
   * Refuses with 409 E2EE_MIGRATION_LEASE_LOST once the lease `session`
   * was opened under, of either direction, is no longer live
   * (`refuseIfDecryptLeaseLost`, `refuseIfStagingLeaseLost`); a no-op for
   * any other session.
   */
  private async refuseIfUploadLeaseLost(
    session: CheckedUploadSession
  ): Promise<void> {
    if (session.decryptStaged) {
      await this.refuseIfDecryptLeaseLost(session);
    } else {
      await this.refuseIfStagingLeaseLost(session);
    }
  }

  /**
   * After a move to `completed` landed nothing (#918 follow-up): when the
   * lease the session was opened under is no longer live, releases the
   * session and refuses with 409 E2EE_MIGRATION_LEASE_LOST
   * (`refuseIfUploadLeaseLost`); otherwise returns. Call it only once R2
   * has no completion of the session in flight (R2's `complete()`
   * returned, or the object is already there): the release then drops the
   * stale object and reservation at once, so the new holder's upload of
   * the same blob need not wait out the completion window
   * (`cleanupUploadSession`).
   */
  private async refuseIfCompletionLeaseLost(
    uploadSessionId: string,
    session: CheckedUploadSession
  ): Promise<void> {
    try {
      await this.refuseIfUploadLeaseLost(session);
    } catch (error) {
      // Only a confirmed lease loss releases the session: a failed lease
      // query proves nothing, and the completed object may be another
      // request's success (#933 review).
      const leaseLost =
        error instanceof DecryptStagingLeaseError ||
        (error instanceof EncryptedBlobError &&
          error.code === E2EE_MIGRATION_CODES.leaseLost);
      if (!leaseLost) throw error;
      try {
        const released = await this.env
          .DB!.prepare(
            `UPDATE upload_sessions
             SET reservation_state = 'aborting', completion_started_at = NULL
             WHERE id = ? AND reservation_state IN ('completing', 'completed')
               AND multipart_upload_id = ?`
          )
          .bind(uploadSessionId, session.multipartUploadId)
          .run();
        if (released.meta?.changes === 1) {
          const current = await this.loadUploadSession(uploadSessionId);
          if (current) await this.cleanupUploadSession(current);
        }
      } catch {
        // The new holder's own cleanup drops it once the window passed.
      }
      throw error;
    }
  }

  /**
   * Whether a plaintext upload (`upload` absent, or one without an
   * encrypted-blob marker) must respect the migration state (slice 7-1):
   * only while E2EE_MIGRATION_ENABLED is on, as the Worker's
   * PROJECT_MIGRATING refusals, and once migration 0042 is installed, so
   * with the flag off no upload statement names its table.
   */
  private async plaintextUploadFenced(upload?: FencedUpload): Promise<boolean> {
    return (
      (!upload || upload.e2eeBlobKind === null) &&
      isCloudflareFeatureEnabled(this.env, 'E2EE_MIGRATION_ENABLED') &&
      (await isE2eeProjectMigrationStorageReady(this.env.DB))
    );
  }

  /**
   * Slice 7-1: refuses a plaintext upload to a project staged for
   * encryption with PROJECT_MIGRATING. Call it only after access was
   * resolved. A decrypt staging's own session (slice 7-3) is refused with
   * DecryptStagingLeaseError once that staging is over instead.
   */
  private async refuseIfMigrating(
    projectId: string,
    upload?: FencedUpload
  ): Promise<void> {
    if (upload?.decryptStaged) {
      await this.refuseIfDecryptLeaseLost({
        projectId,
        decryptLease: upload.decryptLease ?? null
      });
      return;
    }
    if (
      (await this.plaintextUploadFenced(upload)) &&
      (await this.isStagedForEncryption(projectId))
    ) {
      throw new ProjectMigratingError(projectId);
    }
  }

  /**
   * ` AND <fence>` for a statement that creates or advances a plaintext
   * upload of the project whose id is `projectIdSql`, so it lands nothing
   * once that project's move to encrypted storage began
   * (`projectNotMigratingSql`); '' for an encrypted-blob session, which a
   * staging writes, and while the fence is closed (`plaintextUploadFenced`).
   * A decrypt staging's own session (slice 7-3) carries
   * `uploadDecryptLeaseSql` on its row instead (`projectIdSql` names that
   * row's project_id): it lands only while the decrypt lease it was opened
   * under is live, never under another lease or after the cutover.
   */
  private async plaintextUploadFence(
    projectIdSql: string,
    upload?: FencedUpload
  ): Promise<string> {
    if (upload?.decryptStaged) {
      const alias = projectIdSql.endsWith('.project_id')
        ? projectIdSql.slice(0, -'.project_id'.length)
        : null;
      if (!alias) {
        throw new ArtifactStorageError('Upload session fence is invalid.');
      }
      return ` AND ${uploadDecryptLeaseSql(alias, Date.now())}`;
    }
    return (await this.plaintextUploadFenced(upload))
      ? ` AND ${projectNotMigratingSql(projectIdSql)}`
      : '';
  }

  private async uploadParts(
    uploadSessionId: string
  ): Promise<DurableUploadPart[]> {
    const rows = await this.env
      .DB!.prepare(
        `SELECT part_number, bytes, etag, reservation_token
         FROM artifact_upload_parts
         WHERE upload_session_id = ?
         ORDER BY part_number`
      )
      .bind(uploadSessionId)
      .all<{
        part_number: number;
        bytes: number;
        etag: string | null;
        reservation_token: string;
      }>();
    return (rows.results ?? []).map((row) => ({
      partNumber: row.part_number,
      bytes: row.bytes,
      etag: row.etag,
      reservationToken: row.reservation_token
    }));
  }

  /**
   * Fences one session in D1, removes its R2 state, then releases its durable
   * rows. A lost response at either boundary is retryable: `aborting` retains
   * the reservation, and missing R2 multipart ids are treated as already done.
   */
  private async cleanupUploadSession(
    upload: DurableUploadSession
  ): Promise<boolean> {
    if (!this.env.ARTIFACTS) return false;
    // An active R2 completion can still publish the object after deletion.
    if (
      upload.reservationState === 'completing' &&
      Date.now() - (upload.completionStartedAt ?? Date.now()) <
        MULTIPART_COMPLETION_LEASE_MS
    ) {
      return false;
    }
    if (upload.reservationState !== 'aborting') {
      const claimed = await this.env
        .DB!.prepare(
          `UPDATE upload_sessions
         SET reservation_state = 'aborting', completion_started_at = NULL
         WHERE id = ? AND reservation_state = ?`
        )
        .bind(upload.uploadSessionId, upload.reservationState)
        .run();
      if (claimed.meta?.changes !== 1) {
        const current = await this.loadUploadSession(upload.uploadSessionId);
        if (!current) return false;
        if (current.reservationState !== 'aborting') return false;
        upload = current;
      } else {
        const current = await this.loadUploadSession(upload.uploadSessionId);
        if (!current) return false;
        upload = current;
      }
    }
    if (upload.multipartUploadId) {
      await abortR2Multipart(
        this.env.ARTIFACTS,
        upload.objectKey,
        upload.multipartUploadId
      );
    }
    // Migration 0050: the session's key is deleted only while no other row
    // names it. An encrypted blob's key is reused by a retried upload, so a
    // cleanup that paused here must not remove a newer upload's bytes.
    const claim = await claimObjectKeysForDelete(
      this.env.DB!,
      [upload.objectKey],
      { uploadSessions: [upload.uploadSessionId] }
    );
    let results: Awaited<ReturnType<D1Database['batch']>>;
    try {
      // Another deleter still holds the key, or this claim lapsed before
      // its delete could start: the session stays `aborting` for a retry.
      if (claim.contended.size) return false;
      const outcome = await claim.deleteObjects(this.env.ARTIFACTS);
      for (const error of outcome.failed.values()) throw error;
      if (outcome.lapsed.size) return false;
      results = await this.env.DB!.batch([
        this.env
          .DB!.prepare(
            `DELETE FROM artifact_upload_parts WHERE upload_session_id = ?`
          )
          .bind(upload.uploadSessionId),
        this.env
          .DB!.prepare(
            `DELETE FROM upload_sessions
         WHERE id = ? AND reservation_state = 'aborting'`
          )
          .bind(upload.uploadSessionId)
      ]);
    } finally {
      await claim.release();
    }
    // Deleting the session can also release usage through its triggers.
    if ((results[1]?.meta?.changes ?? 0) >= 1) return true;
    return (await this.loadUploadSession(upload.uploadSessionId)) === null;
  }

  /**
   * Discards up to `limit` upload sessions of one project with their R2
   * bytes: only encrypted-blob sessions, or only ordinary ones (slice 7-1:
   * an abandoned staging's sessions, and a migrated project's plaintext
   * ones). `remaining` is true while more are left, or one could not be
   * discarded yet (an R2 completion still in flight).
   */
  async discardProjectUploadSessions(
    projectId: string,
    encrypted: boolean,
    limit: number
  ): Promise<{ discarded: number; remaining: boolean }> {
    if (!this.env.DB) return { discarded: 0, remaining: false };
    const marker = (await isE2eeContentBlobStorageReady(this.env.DB))
      ? ` AND e2ee_blob_kind IS ${encrypted ? 'NOT ' : ''}NULL`
      : encrypted
        ? ' AND 0'
        : '';
    const { results } = await this.env.DB.prepare(
      `SELECT id FROM upload_sessions WHERE project_id = ?${marker}
       ORDER BY id LIMIT ?`
    )
      .bind(projectId, limit + 1)
      .all<{ id: string }>();
    const rows = results ?? [];
    let discarded = 0;
    let stuck = false;
    for (const row of rows.slice(0, limit)) {
      const upload = await this.loadUploadSession(row.id);
      if (!upload) continue;
      if (await this.cleanupUploadSession(upload)) discarded += 1;
      else stuck = true;
    }
    return { discarded, remaining: stuck || rows.length > limit };
  }

  async createMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    options?: GuardedWriteOptions
  ): Promise<CreateMultipartUploadResponse> {
    if (!this.env.DB) assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().createMultipartUpload(
        userId,
        uploadSessionId
      );
    }
    const session = await this.requireUploadSession(userId, uploadSessionId);
    if (session.singlePart) {
      throw new ArtifactStorageError(
        'Upload session uses single upload storage.'
      );
    }
    if (session.kind === 'thumbnail') {
      throw new ArtifactStorageError(
        'Thumbnail artifacts must use single uploads.'
      );
    }
    if (
      session.multipartUploadId &&
      ['uploading', 'completing', 'completed'].includes(
        session.reservationState
      )
    ) {
      await this.refuseIfSessionEnded(options?.sessionGuard);
      return { uploadId: session.multipartUploadId };
    }
    if (
      session.reservationState !== 'open' ||
      session.multipartUploadId !== null ||
      session.reservedBytes !== 0
    ) {
      throw new ArtifactStorageError('Multipart upload could not be created.');
    }
    const upload = await this.env.ARTIFACTS!.createMultipartUpload(
      session.objectKey,
      { httpMetadata: { contentType: session.contentType } }
    );
    let changes: number | undefined;
    const notMigrating = await this.plaintextUploadFence(
      'upload_sessions.project_id',
      session
    );
    const editor = uploadSessionEditSql(
      this.env,
      userId,
      nowIso(),
      options?.sessionGuard
    );
    try {
      const result = await this.env.DB.prepare(
        `UPDATE upload_sessions
         SET reservation_state = 'uploading', multipart_upload_id = ?,
             completion_started_at = NULL
         WHERE id = ? AND reservation_state = 'open'
           AND multipart_upload_id IS NULL AND reserved_bytes = 0
           ${editor.sql}${uploadGrantFence(session)}${notMigrating}${this.stagingLeaseFence(session)}`
      )
        .bind(upload.uploadId, uploadSessionId, ...editor.bindings)
        .run();
      changes = result.meta?.changes;
    } catch (error) {
      await upload.abort().catch(() => undefined);
      throw artifactAccountingError(
        error,
        (await this.ownerEntitlements(session.ownerUserId)).storageLimitBytes
      );
    }
    if (changes === 0) {
      await upload.abort().catch(() => undefined);
      const current = await this.requireUploadSession(userId, uploadSessionId);
      if (
        !current.singlePart &&
        current.multipartUploadId &&
        ['uploading', 'completing', 'completed'].includes(
          current.reservationState
        )
      ) {
        await this.refuseIfSessionEnded(options?.sessionGuard);
        return { uploadId: current.multipartUploadId };
      }
      throw new ArtifactStorageError('Multipart upload could not be created.');
    }
    return { uploadId: upload.uploadId };
  }

  async putUploadPart(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    partNumber: number,
    body: ArrayBuffer,
    options?: GuardedWriteOptions
  ): Promise<UploadedArtifactPart> {
    if (!this.env.DB) assertPlaintextWritesAllowed(this.env);
    return this.putUploadPartInternal(
      userId,
      uploadSessionId,
      uploadId,
      partNumber,
      body,
      false,
      options?.sessionGuard
    );
  }

  private assertUploadPartTarget(
    session: CheckedUploadSession,
    uploadId: string,
    partNumber: number,
    allowSingle: boolean
  ): void {
    if (
      (session.singlePart && !allowSingle) ||
      session.multipartUploadId !== uploadId
    ) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
    // A completed or aborting upload never takes another part: coded as gone,
    // so the client stops re-sending. `completing` is not: a completion that
    // fails before the object commits returns this same upload to
    // `uploading`, so a retried part can land.
    if (
      session.reservationState === 'completed' ||
      session.reservationState === 'aborting'
    ) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
    if (session.reservationState !== 'uploading') {
      throw new ArtifactStorageError('Multipart upload was not found.');
    }
    if (
      !Number.isInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > MAX_ARTIFACT_UPLOAD_PARTS
    ) {
      throw new ArtifactStorageError('Upload part number is out of range.');
    }
  }

  private async putUploadPartInternal(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    partNumber: number,
    body: ArrayBuffer,
    allowSingle: boolean,
    sessionGuard?: WriteSessionGuard
  ): Promise<UploadedArtifactPart> {
    if (!this.env.DB) {
      return getInMemoryPersistence().putUploadPart(
        userId,
        uploadSessionId,
        uploadId,
        partNumber,
        body
      );
    }
    const session = await this.requireUploadSession(userId, uploadSessionId);
    this.assertUploadPartTarget(session, uploadId, partNumber, allowSingle);
    if (body.byteLength < 1 || body.byteLength > MAX_ARTIFACT_PART_BYTES) {
      throw new ArtifactStorageError('Upload part is invalid or too large.');
    }
    const reservationToken = crypto.randomUUID();
    // A staged session reserves the part only under its live lease, of
    // either direction (#925 follow-up: a decrypt staging's session too).
    const leaseFence = this.uploadLeaseFence(session);
    const notMigrating = await this.plaintextUploadFence(
      'upload_sessions.project_id',
      session
    );
    let reserved: string | undefined;
    const reservationEditor = uploadSessionEditSql(
      this.env,
      userId,
      nowIso(),
      sessionGuard
    );
    try {
      const result = await this.env.DB.prepare(
        `INSERT INTO artifact_upload_parts
         (upload_session_id, part_number, bytes, etag, reservation_token)
         SELECT ?, ?, ?, NULL, ?
         WHERE EXISTS (SELECT 1 FROM upload_sessions
                       WHERE id = ? AND reservation_state = 'uploading'
                         AND multipart_upload_id = ?${reservationEditor.sql}${uploadGrantFence(session)}${notMigrating}${leaseFence})
         ON CONFLICT(upload_session_id, part_number) DO UPDATE SET
           bytes = excluded.bytes,
           etag = NULL,
           reservation_token = excluded.reservation_token
         RETURNING reservation_token`
      )
        .bind(
          uploadSessionId,
          partNumber,
          body.byteLength,
          reservationToken,
          uploadSessionId,
          uploadId,
          ...reservationEditor.bindings
        )
        .first<{ reservation_token: string }>();
      // Reservation triggers also update the session and account totals.
      // Match this write's token instead of D1's trigger-inclusive count.
      reserved = result?.reservation_token;
    } catch (error) {
      throw artifactAccountingError(
        error,
        (await this.ownerEntitlements(session.ownerUserId)).storageLimitBytes
      );
    }
    if (reserved !== reservationToken) {
      await this.requireUploadSession(userId, uploadSessionId, false);
      throw new ArtifactStorageError('Upload part could not be reserved.');
    }
    const upload = this.env.ARTIFACTS!.resumeMultipartUpload(
      session.objectKey,
      uploadId
    );
    const part = await upload.uploadPart(partNumber, body);
    let recorded: number | undefined;
    const recordingEditor = uploadSessionEditSql(
      this.env,
      userId,
      nowIso(),
      sessionGuard
    );
    try {
      const result = await this.env.DB.prepare(
        `UPDATE artifact_upload_parts
         SET etag = ?
         WHERE upload_session_id = ? AND part_number = ? AND bytes = ?
           AND reservation_token = ?
           AND EXISTS (
             SELECT 1 FROM upload_sessions
             WHERE id = ? AND reservation_state = 'uploading'
               AND multipart_upload_id = ?${recordingEditor.sql}${uploadGrantFence(session)}${notMigrating}${this.uploadLeaseFence(session)}
           )`
      )
        .bind(
          part.etag,
          uploadSessionId,
          partNumber,
          body.byteLength,
          reservationToken,
          uploadSessionId,
          uploadId,
          ...recordingEditor.bindings
        )
        .run();
      recorded = result.meta?.changes;
    } catch (error) {
      throw artifactAccountingError(
        error,
        (await this.ownerEntitlements(session.ownerUserId)).storageLimitBytes
      );
    }
    if (recorded !== 1) {
      await this.requireUploadSession(userId, uploadSessionId, false);
      throw new ArtifactStorageError(
        'Upload part was replaced concurrently; retry the part.'
      );
    }
    return { partNumber: part.partNumber, etag: part.etag };
  }

  async completeMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    request: CompleteMultipartUploadRequest,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) assertPlaintextWritesAllowed(this.env);
    return this.completeMultipartUploadInternal(
      userId,
      uploadSessionId,
      request,
      false,
      options?.sessionGuard
    );
  }

  private async completeMultipartUploadInternal(
    userId: UserId,
    uploadSessionId: string,
    request: CompleteMultipartUploadRequest,
    allowSingle: boolean,
    sessionGuard?: WriteSessionGuard
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().completeMultipartUpload(
        userId,
        uploadSessionId,
        request
      );
    }
    let session = await this.requireUploadSession(userId, uploadSessionId);
    if (
      (session.singlePart && !allowSingle) ||
      session.multipartUploadId !== request.uploadId
    ) {
      throw new UploadSessionExpiredError('Multipart upload was not found.');
    }
    if (
      !['uploading', 'completing', 'completed'].includes(
        session.reservationState
      )
    ) {
      throw new ArtifactStorageError('Multipart upload was not found.');
    }
    let frozeCompletion = false;
    if (session.reservationState === 'uploading') {
      const notMigrating = await this.plaintextUploadFence(
        'upload_sessions.project_id',
        session
      );
      const editor = uploadSessionEditSql(
        this.env,
        userId,
        nowIso(),
        sessionGuard
      );
      const frozen = await this.env.DB.prepare(
        `UPDATE upload_sessions
         SET reservation_state = 'completing', completion_started_at = ?
         WHERE id = ? AND reservation_state = 'uploading'
           AND multipart_upload_id = ?
           ${editor.sql}${uploadGrantFence(session)}${notMigrating}${this.stagingLeaseFence(session)}`
      )
        .bind(Date.now(), uploadSessionId, request.uploadId, ...editor.bindings)
        .run();
      frozeCompletion = frozen.meta?.changes === 1;
      session = await this.requireUploadSession(userId, uploadSessionId);
    }
    if (
      session.multipartUploadId !== request.uploadId ||
      !['completing', 'completed'].includes(session.reservationState)
    ) {
      throw new ArtifactStorageError(
        'Multipart upload changed while completion was starting.'
      );
    }
    if (session.reservationState === 'completing' && !frozeCompletion) {
      const stored = await this.env.ARTIFACTS!.head(session.objectKey);
      if (stored?.size === session.reservedBytes) {
        const editor = uploadSessionEditSql(
          this.env,
          userId,
          undefined,
          sessionGuard
        );
        const reconciled = await this.env.DB.prepare(
          `UPDATE upload_sessions
           SET reservation_state = 'completed', completion_started_at = NULL
           WHERE id = ? AND reservation_state = 'completing'
             AND multipart_upload_id = ? AND reserved_bytes = ?${editor.sql}${uploadGrantFence(session)}${this.uploadLeaseFence(session)}`
        )
          .bind(
            uploadSessionId,
            request.uploadId,
            session.reservedBytes,
            ...editor.bindings
          )
          .run();
        if (reconciled.meta?.changes !== 1) {
          await this.refuseIfCompletionLeaseLost(uploadSessionId, session);
          await this.refuseIfSessionEnded(sessionGuard);
          await this.requireUploadSession(userId, uploadSessionId, false);
        }
        await this.cleanupClaimedUpload(uploadSessionId, session);
        return;
      }
      if (
        Date.now() - (session.completionStartedAt ?? Date.now()) <
        MULTIPART_COMPLETION_LEASE_MS
      ) {
        throw new ArtifactStorageError('Multipart completion is in progress.');
      }
      const live = writeSessionFence(sessionGuard);
      const reopened = await this.env.DB.prepare(
        `UPDATE upload_sessions
         SET reservation_state = 'uploading', completion_started_at = NULL
         WHERE id = ? AND reservation_state = 'completing'
           AND multipart_upload_id = ? AND reserved_bytes = ?
           AND completion_started_at = ?${live.sql}`
      )
        .bind(
          uploadSessionId,
          request.uploadId,
          session.reservedBytes,
          session.completionStartedAt,
          ...live.bindings
        )
        .run();
      if (reopened.meta?.changes !== 1) {
        throw new ArtifactStorageError(
          'Multipart completion is already being reconciled.'
        );
      }
      return this.completeMultipartUploadInternal(
        userId,
        uploadSessionId,
        request,
        allowSingle,
        sessionGuard
      );
    }
    const parts = await this.uploadParts(uploadSessionId);
    try {
      assertMultipartCompletionParts(parts, request, session.reservedBytes);
    } catch (error) {
      if (frozeCompletion) {
        await this.env.DB.prepare(
          `UPDATE upload_sessions
           SET reservation_state = 'uploading', completion_started_at = NULL
           WHERE id = ? AND reservation_state = 'completing'
             AND multipart_upload_id = ?`
        )
          .bind(uploadSessionId, request.uploadId)
          .run();
      }
      throw error;
    }
    if (session.reservationState === 'completed') {
      await this.refuseIfSessionEnded(sessionGuard);
      const stored = await this.env.ARTIFACTS!.head(session.objectKey);
      if (!stored || stored.size !== session.reservedBytes) {
        throw new ArtifactStorageError(
          'Completed multipart object does not match its reservation.'
        );
      }
      await this.cleanupClaimedUpload(uploadSessionId, session);
      return;
    }
    const upload = this.env.ARTIFACTS!.resumeMultipartUpload(
      session.objectKey,
      request.uploadId
    );
    try {
      await upload.complete(
        [...request.parts].sort((a, b) => a.partNumber - b.partNumber)
      );
    } catch (error) {
      const stored = await this.env.ARTIFACTS!.head(session.objectKey);
      if (!stored || stored.size !== session.reservedBytes) {
        await this.env.DB.prepare(
          `UPDATE upload_sessions
           SET reservation_state = 'uploading', completion_started_at = NULL
           WHERE id = ? AND reservation_state = 'completing'
             AND multipart_upload_id = ? AND reserved_bytes = ?`
        )
          .bind(uploadSessionId, request.uploadId, session.reservedBytes)
          .run();
        throw error;
      }
    }
    // Record the settled R2 object so the sweeper can reclaim its index
    // and reservation even if the session expired during R2 completion.
    // Project access and the staging lease still fence this transition.
    // Publishing the artifact or retrying the upload requires a live session.
    const editor = uploadSessionEditSql(
      this.env,
      userId,
      undefined,
      sessionGuard
    );
    const completed = await this.env.DB.prepare(
      `UPDATE upload_sessions
       SET reservation_state = 'completed', completion_started_at = NULL
       WHERE id = ? AND reservation_state = 'completing'
         AND multipart_upload_id = ? AND reserved_bytes = ?${editor.sql}${uploadGrantFence(session)}${this.uploadLeaseFence(session)}`
    )
      .bind(
        uploadSessionId,
        request.uploadId,
        session.reservedBytes,
        ...editor.bindings
      )
      .run();
    if (completed.meta?.changes !== 1) {
      await this.refuseIfCompletionLeaseLost(uploadSessionId, session);
      await this.refuseIfSessionEnded(sessionGuard);
      const current = await this.requireUploadSession(userId, uploadSessionId);
      if (
        current.reservationState !== 'completed' ||
        current.multipartUploadId !== request.uploadId ||
        current.reservedBytes !== session.reservedBytes
      ) {
        throw new ArtifactStorageError(
          'Multipart completion could not be reconciled.'
        );
      }
    }
    await this.cleanupClaimedUpload(uploadSessionId, session);
  }

  private async cleanupClaimedUpload(
    uploadSessionId: string,
    session: DurableUploadSession
  ): Promise<void> {
    if (
      (isMeshImportArchiveKind(session.kind) &&
        (await this.meshDiscardClaim(session.artifactId))) ||
      (await this.projectCopyCleanupClaim(session.projectId))
    ) {
      const current = await this.loadUploadSession(uploadSessionId);
      if (current) await this.cleanupUploadSession(current);
    }
  }

  async abortMultipartUpload(
    userId: UserId,
    uploadSessionId: string,
    uploadId: string,
    options?: GuardedWriteOptions
  ): Promise<void> {
    if (!this.env.DB) {
      return getInMemoryPersistence().abortMultipartUpload(
        userId,
        uploadSessionId,
        uploadId
      );
    }
    let session = await this.loadUploadSession(uploadSessionId);
    if (!session) {
      return;
    }
    const access = await this.requireProjectEdit(userId, session.projectId);
    if (!this.env.ARTIFACTS) {
      throw new ArtifactStorageError();
    }
    if (
      session.ownerUserId !== access.ownerUserId ||
      session.reservationState === 'legacy'
    ) {
      throw new ArtifactStorageError('Upload reservation state is invalid.');
    }
    if (session.singlePart) {
      throw new ArtifactStorageError(
        'Upload session uses single upload storage.'
      );
    }
    if (
      session.multipartUploadId !== uploadId ||
      !['uploading', 'completed', 'aborting'].includes(session.reservationState)
    ) {
      // Unknown, actively completing, or already-aborted uploads are no-ops.
      return;
    }
    if (session.reservationState !== 'aborting') {
      const live = writeSessionFence(options?.sessionGuard);
      const claimed = await this.env.DB.prepare(
        `UPDATE upload_sessions
         SET reservation_state = 'aborting', completion_started_at = NULL
         WHERE id = ? AND reservation_state = ?
           AND multipart_upload_id = ?${live.sql}`
      )
        .bind(
          uploadSessionId,
          session.reservationState,
          uploadId,
          ...live.bindings
        )
        .run();
      if (claimed.meta?.changes !== 1) {
        await this.refuseIfSessionEnded(options?.sessionGuard);
        session = await this.loadUploadSession(uploadSessionId);
        if (!session) return;
        if (
          session.reservationState !== 'aborting' ||
          session.multipartUploadId !== uploadId
        ) {
          return;
        }
      }
    }
    const current = await this.loadUploadSession(uploadSessionId);
    if (current && !(await this.cleanupUploadSession(current))) {
      throw new ArtifactStorageError(
        'Multipart abort could not be reconciled.'
      );
    }
  }

  // --- Encrypted content blobs (ADR-024 Phase 4, migration 0034) ----------

  /** The owner's or an editor's access to an encrypted project, or the refusal. */
  private async requireEncryptedBlobWriter(
    userId: UserId,
    projectId: string,
    staging?: EncryptedBlobStaging
  ): Promise<ProjectAccess> {
    if (!this.env.DB || !(await isE2eeContentBlobStorageReady(this.env.DB))) {
      throw new EncryptedBlobError(
        503,
        'E2EE_UNAVAILABLE',
        'Encrypted files are unavailable until the database is updated.'
      );
    }
    // The owner or an editor (slice 5-2; viewers are refused as not found).
    const access = await this.requireProjectEdit(userId, projectId);
    // Slice 7-1: a plaintext project staged for encryption takes the blobs
    // of the owner's lease holder, which the Worker checked; the writes
    // fence on the same lease in their own SQL.
    const staged =
      staging !== undefined &&
      access.role === 'owner' &&
      isPlaintextStorageFormat(access.storageFormat);
    if (isPlaintextStorageFormat(access.storageFormat) && !staged) {
      throw new EncryptedBlobError(
        409,
        'E2EE_PROJECT_NOT_ENCRYPTED',
        'This project is not end-to-end encrypted.'
      );
    }
    if (!this.env.ARTIFACTS) {
      throw new EncryptedBlobError(
        501,
        'FEATURE_DISABLED',
        'Artifact storage is disabled for this deployment.'
      );
    }
    return access;
  }

  /**
   * The format condition of an encrypted-blob write on `projects`: an
   * encrypted project, or (slice 7-1) a plaintext one staged for encryption
   * under the caller's live lease.
   */
  private encryptedBlobFormat(staging?: EncryptedBlobStaging): {
    sql: string;
    binds: readonly unknown[];
  } {
    return staging
      ? {
          sql: `storage_format = 1 AND ${stagedForEncryptionSql('projects')}`,
          binds: [staging.leaseId, staging.now]
        }
      : { sql: 'storage_format = 2', binds: [] };
  }

  private async committedEncryptedBlob(
    projectId: string,
    blobId: string
  ): Promise<EncryptedBlobRecord | null> {
    const row = await this.env
      .DB!.prepare(
        `SELECT blob_id, kind, ciphertext_bytes, state, object_key
         FROM e2ee_content_blobs WHERE project_id = ? AND blob_id = ?`
      )
      .bind(projectId, blobId)
      .first<{
        blob_id: string;
        kind: string;
        ciphertext_bytes: number;
        state: string;
        object_key: string;
      }>();
    if (!row) return null;
    if (row.state !== 'committed') {
      throw new EncryptedBlobError(
        409,
        'E2EE_BLOB_RELEASED',
        'This encrypted file is being removed. Upload it again under a new id.'
      );
    }
    return {
      blobId: row.blob_id,
      kind: row.kind,
      ciphertextBytes: row.ciphertext_bytes,
      objectKey: row.object_key
    };
  }

  /**
   * An upload session for an encrypted content blob whose id the browser
   * proposes (its envelope header's `blobId`). The ciphertext then goes up
   * through the ordinary single-part or multipart routes, with the same
   * reservations and quotas as any artifact, under the opaque object key
   * `e2ee/<projectId>/<blobId>`. A retry gets the same session back, and a
   * blob already committed is reported as such.
   */
  async createEncryptedBlobUpload(
    userId: UserId,
    request: { projectId: string; blobId: string; kind: string },
    authorization: { sql: string; binds: readonly unknown[] },
    staging?: EncryptedBlobStaging
  ): Promise<EncryptedBlobUploadResult> {
    const access = await this.requireEncryptedBlobWriter(
      userId,
      request.projectId,
      staging
    );
    const format = this.encryptedBlobFormat(staging);
    const committed = await this.committedEncryptedBlob(
      request.projectId,
      request.blobId
    );
    if (committed) {
      if (committed.kind !== request.kind) {
        throw new EncryptedBlobError(
          409,
          'E2EE_BLOB_ID_TAKEN',
          'That blob id is already in use.'
        );
      }
      return { committed: true, blob: committed };
    }
    const reuse = async (): Promise<EncryptedBlobUploadResult | null> => {
      const row = await this.env
        .DB!.prepare('SELECT id FROM upload_sessions WHERE artifact_id = ?')
        .bind(request.blobId)
        .first<{ id: string }>();
      if (!row) return null;
      const session = await this.loadUploadSession(row.id);
      const expiresAt = session ? Date.parse(session.expiresAt) : Number.NaN;
      if (
        !session ||
        session.projectId !== request.projectId ||
        session.e2eeBlobKind !== request.kind ||
        session.ownerUserId !== access.ownerUserId ||
        !Number.isFinite(expiresAt) ||
        expiresAt < Date.now() ||
        session.reservationState === 'aborting'
      ) {
        throw new EncryptedBlobError(
          409,
          'E2EE_BLOB_ID_TAKEN',
          'That blob id is already in use.'
        );
      }
      // Slice 7-1: a session opened under another staging lease (one that
      // lapsed or moved here, or a staging since cut over) can no longer
      // advance; its upload and reservation are dropped and this caller
      // starts afresh (#914 review).
      if (
        session.grantRevoked ||
        session.stagingLease !== (staging?.leaseId ?? null)
      ) {
        if (!(await this.cleanupUploadSession(session))) {
          throw new ArtifactStorageError(
            'An earlier upload of this file is still finishing. Try again shortly.'
          );
        }
        return null;
      }
      return {
        committed: false,
        session: {
          uploadSessionId: session.uploadSessionId,
          uploadUrl: `/api/uploads/${session.uploadSessionId}/content`,
          expiresAt: session.expiresAt,
          blobId: request.blobId
        }
      };
    };
    const existing = await reuse();
    if (existing) return existing;
    const initiator = (await isUploadSessionAdmissionReady(this.env.DB))
      ? [userId]
      : [];
    await this.purgeExpiredUploadSessionsForOwner(access.ownerUserId);
    await this.refreshAccountQuota(access.ownerUserId);
    const uploadSessionId = toUploadSessionId(`upload_${crypto.randomUUID()}`);
    const expiresAt = new Date(
      Date.now() + UPLOAD_SESSION_TTL_MS
    ).toISOString();
    try {
      const inserted = await this.env
        .DB!.prepare(
          `INSERT INTO upload_sessions
         (id, artifact_id, project_id, object_key, file_name, content_type,
          kind, metadata_json, expires_at, owner_user_id, reserved_bytes,
          reservation_state, multipart_upload_id, completion_started_at,
          upload_protocol_version, e2ee_blob_kind${initiator.length ? ', initiator_user_id' : ''})
         SELECT ?, ?, ?, ?, ?, 'application/octet-stream', 'e2ee-blob', ?,
                ?, ?, 0, 'open', NULL, NULL, 1, ?${initiator.length ? ', ?' : ''}
         WHERE ${authorization.sql}
           AND EXISTS (
             SELECT 1 FROM projects
             WHERE id = ? AND user_id = ? AND ${format.sql}
               AND status <> 'deleted'
               AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)
               AND (user_id = ? OR (
                 ${projectSharingPreferenceEnabledSql('projects')}
                 AND EXISTS (
                   SELECT 1 FROM project_members m
                   WHERE m.project_id = projects.id AND m.user_id = ?
                     AND m.role = 'editor')))
           )
         RETURNING id`
        )
        .bind(
          uploadSessionId,
          request.blobId,
          request.projectId,
          encryptedBlobObjectKey(request.projectId, request.blobId),
          // Opaque: the file's name stays inside the encrypted document.
          request.blobId,
          JSON.stringify(
            staging ? { [STAGING_LEASE_METADATA_KEY]: staging.leaseId } : {}
          ),
          expiresAt,
          access.ownerUserId,
          request.kind,
          ...initiator,
          ...authorization.binds,
          request.projectId,
          access.ownerUserId,
          ...format.binds,
          userId,
          userId
        )
        .first<{ id: string }>();
      // D1's change count includes the upload-accounting trigger. Only the
      // row returned by this fenced insert proves this request created it.
      if (inserted?.id !== uploadSessionId) {
        await this.requireEncryptedBlobWriter(
          userId,
          request.projectId,
          staging
        );
        throw new EncryptedBlobError(
          401,
          'E2EE_SESSION_REQUIRED',
          'Sign in again before uploading to this encrypted project.'
        );
      }
    } catch (error) {
      if (error instanceof EncryptedBlobError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (/UNIQUE constraint/i.test(message)) {
        const raced = await reuse();
        if (raced) return raced;
      }
      throw artifactAccountingError(
        error,
        (await this.ownerEntitlements(access.ownerUserId)).storageLimitBytes
      );
    }
    return {
      committed: false,
      session: {
        uploadSessionId,
        uploadUrl: `/api/uploads/${uploadSessionId}/content`,
        expiresAt,
        blobId: request.blobId
      }
    };
  }

  /**
   * Commits an uploaded encrypted blob: the stored object must be the
   * session's whole reservation, and `inspect` (the Worker's envelope check,
   * given the object's first bytes and its size) must accept it. A refused
   * object is discarded with its session. With `dedupeTag`, the blob takes
   * the tag over from any older blob of the project. The row, the release of
   * the reservation and the session's removal land in one batch.
   */
  async finalizeEncryptedBlob(
    userId: UserId,
    request: {
      projectId: string;
      blobId: string;
      uploadSessionId: string;
      dedupeTag: string | null;
    },
    authorization: { sql: string; binds: readonly unknown[] },
    inspect: (head: Uint8Array, size: number, kind: string) => void,
    staging?: EncryptedBlobStaging
  ): Promise<EncryptedBlobRecord> {
    const access = await this.requireEncryptedBlobWriter(
      userId,
      request.projectId,
      staging
    );
    const format = this.encryptedBlobFormat(staging);
    const committed = await this.committedEncryptedBlob(
      request.projectId,
      request.blobId
    );
    if (committed) return committed;
    const upload = await this.requireUploadSession(
      userId,
      request.uploadSessionId
    );
    if (
      upload.projectId !== request.projectId ||
      upload.artifactId !== request.blobId ||
      upload.e2eeBlobKind === null
    ) {
      throw new EncryptedBlobError(
        404,
        'E2EE_BLOB_UPLOAD_NOT_FOUND',
        'Upload session not found, expired, or already used.'
      );
    }
    if (
      upload.reservationState !== 'completed' ||
      !upload.multipartUploadId ||
      upload.reservedBytes < 1
    ) {
      throw new EncryptedBlobError(
        409,
        'E2EE_BLOB_UPLOAD_INCOMPLETE',
        'The encrypted file has not finished uploading.'
      );
    }
    const stored = await this.env.ARTIFACTS!.head(upload.objectKey);
    if (!stored || stored.size !== upload.reservedBytes) {
      throw new ArtifactStorageError(
        'Completed multipart object does not match its reservation.'
      );
    }
    const kind = upload.e2eeBlobKind;
    try {
      const object = await this.env.ARTIFACTS!.get(upload.objectKey, {
        range: {
          offset: 0,
          length: Math.min(stored.size, ENCRYPTED_BLOB_HEAD_BYTES)
        }
      });
      if (!object) {
        throw new ArtifactStorageError('The uploaded object disappeared.');
      }
      // A bucket that ignores the range still yields the head.
      const head = new Uint8Array(await object.arrayBuffer()).slice(
        0,
        ENCRYPTED_BLOB_HEAD_BYTES
      );
      inspect(head, stored.size, kind);
    } catch (error) {
      if (!(error instanceof ArtifactStorageError)) {
        await this.cleanupUploadSession(upload).catch(() => false);
      }
      throw error;
    }
    // Sessions opened by migration-0083-aware Workers name their initiating
    // actor even when another member completes them. Legacy sessions use the
    // authenticated finalizer. Owners still use their ordinary account quota.
    const budgetReady = await isE2eePendingBlobBudgetReady(this.env.DB);
    const uploader = upload.initiatorUserId ?? userId;
    const limitEditor = uploader !== access.ownerUserId;
    if (limitEditor && !budgetReady) {
      await this.cleanupUploadSession(upload).catch(() => false);
      throw new EncryptedBlobError(
        503,
        'E2EE_UNAVAILABLE',
        'Editor uploads are unavailable until the database is updated.'
      );
    }
    const budget = limitEditor
      ? {
          sql: `? + (SELECT COALESCE(SUM(b.ciphertext_bytes), 0)
                 FROM e2ee_content_blobs b JOIN projects p ON p.id = b.project_id
                 WHERE b.uploader_user_id = ? AND p.user_id <> ?
                   AND NOT ${e2eeBlobReferencedSql('b')}) <= ?`,
          binds: [
            stored.size,
            uploader,
            uploader,
            E2EE_EDITOR_PENDING_BLOB_BYTES
          ]
        }
      : { sql: '1', binds: [] };
    const sessionFence = `EXISTS (
      SELECT 1 FROM upload_sessions
      WHERE id = ? AND artifact_id = ? AND project_id = ?
        AND owner_user_id = ? AND e2ee_blob_kind = ? AND expires_at >= ?
        AND reservation_state = 'completed' AND reserved_bytes = ?
        AND multipart_upload_id IS NOT NULL
        AND completion_started_at IS NULL
        AND json_extract(metadata_json, '$.${STAGING_LEASE_METADATA_KEY}') IS ?${uploadGrantFence(upload)}
    ) AND EXISTS (
      SELECT 1 FROM projects
      WHERE id = ? AND user_id = ? AND ${format.sql}
        AND status <> 'deleted'
        AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = projects.id)
        AND (user_id = ? OR (
          ${projectSharingPreferenceEnabledSql('projects')}
          AND EXISTS (
            SELECT 1 FROM project_members m
            WHERE m.project_id = projects.id AND m.user_id = ?
              AND m.role = 'editor')))
    ) AND ${authorization.sql} AND (${budget.sql})`;
    const fenceBinds = [
      request.uploadSessionId,
      request.blobId,
      request.projectId,
      access.ownerUserId,
      kind,
      nowIso(),
      stored.size,
      staging?.leaseId ?? null,
      request.projectId,
      access.ownerUserId,
      ...format.binds,
      userId,
      userId,
      ...authorization.binds,
      ...budget.binds
    ];
    const createdAt = nowIso();
    // Read the same budget in the transaction for the refusal reason. Both
    // writes carry it so a competing upload cannot commit or displace a tag.
    const statements: D1PreparedStatement[] = [
      this.env
        .DB!.prepare(`SELECT (${budget.sql}) AS allowed`)
        .bind(...budget.binds)
    ];
    if (request.dedupeTag !== null) {
      statements.push(
        this.env
          .DB!.prepare(
            `UPDATE e2ee_content_blobs SET dedupe_tag = NULL
             WHERE project_id = ? AND dedupe_tag = ? AND ${sessionFence}`
          )
          .bind(request.projectId, request.dedupeTag, ...fenceBinds)
      );
    }
    const insertIndex = statements.length;
    statements.push(
      this.env
        .DB!.prepare(
          `INSERT INTO e2ee_content_blobs
             (project_id, blob_id, kind, object_key, ciphertext_bytes,
              dedupe_tag, state, created_at${budgetReady ? ', uploader_user_id' : ''})
           SELECT ?, ?, ?, ?, ?, ?, 'committed', ?${budgetReady ? ', ?' : ''} WHERE ${sessionFence}`
        )
        .bind(
          request.projectId,
          request.blobId,
          kind,
          upload.objectKey,
          stored.size,
          request.dedupeTag,
          createdAt,
          ...(budgetReady ? [uploader] : []),
          ...fenceBinds
        ),
      this.env
        .DB!.prepare(
          `DELETE FROM artifact_upload_parts
           WHERE upload_session_id = ?
             AND EXISTS (SELECT 1 FROM e2ee_content_blobs
                         WHERE project_id = ? AND blob_id = ?)`
        )
        .bind(request.uploadSessionId, request.projectId, request.blobId),
      this.env
        .DB!.prepare(
          `DELETE FROM upload_sessions
           WHERE id = ? AND artifact_id = ?
             AND EXISTS (SELECT 1 FROM e2ee_content_blobs
                         WHERE project_id = ? AND blob_id = ?)`
        )
        .bind(
          request.uploadSessionId,
          request.blobId,
          request.projectId,
          request.blobId
        )
    );
    let results: Awaited<ReturnType<D1Database['batch']>>;
    try {
      results = await this.env.DB!.batch(statements);
    } catch (error) {
      const mapped = artifactAccountingError(
        error,
        (await this.ownerEntitlements(access.ownerUserId)).storageLimitBytes
      );
      if (mapped instanceof ArtifactQuotaError) {
        await this.cleanupUploadSession(upload).catch(() => false);
      }
      throw mapped;
    }
    // The insert can update usage and clear the pending object record.
    if ((results[insertIndex]?.meta?.changes ?? 0) < 1) {
      const raced = await this.committedEncryptedBlob(
        request.projectId,
        request.blobId
      );
      if (raced) return raced;
      await this.requireEncryptedBlobWriter(userId, request.projectId, staging);
      if (
        (results[0]?.results?.[0] as { allowed: number } | undefined)
          ?.allowed === 0
      ) {
        await this.cleanupUploadSession(upload).catch(() => false);
        throw new EncryptedBlobError(
          413,
          'E2EE_PENDING_BLOB_QUOTA_EXCEEDED',
          'Save your pending encrypted files before uploading more.'
        );
      }
      throw new EncryptedBlobError(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before uploading to this encrypted project.'
      );
    }
    return {
      blobId: request.blobId,
      kind,
      ciphertextBytes: stored.size,
      objectKey: upload.objectKey
    };
  }

  async finalizeArtifact(
    userId: UserId,
    request: FinalizeArtifactRequest,
    options?: GuardedWriteOptions
  ): Promise<ArtifactRecord | null> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB) {
      return getInMemoryPersistence().finalizeArtifact(userId, request);
    }
    // An encrypted project commits encrypted blobs, never artifacts; but
    // one being turned back into plaintext (slice 7-3) commits the
    // decrypted files its lease holder uploaded.
    const finalizeAccess = await this.requireProjectEdit(
      userId,
      request.projectId
    );
    if (
      isPlaintextStorageFormat(finalizeAccess.storageFormat) ||
      !(await this.isStagedForDecryption(request.projectId))
    ) {
      assertPlaintextProject(finalizeAccess);
    }
    const existingArtifact = await this.env.DB.prepare(
      `SELECT id, project_id, kind, name, object_key, content_type, bytes,
              metadata_json, created_at
       FROM artifacts WHERE id = ? AND project_id = ?`
    )
      .bind(request.artifactId, request.projectId)
      .first<ArtifactRow>();
    if (existingArtifact) {
      if (
        isMeshImportArchiveKind(existingArtifact.kind) &&
        (await this.meshDiscardClaim(request.artifactId))
      )
        return null;
      await this.refuseIfSessionEnded(options?.sessionGuard);
      return artifactFromRow(existingArtifact);
    }

    const upload = await this.requireUploadSession(
      userId,
      request.uploadSessionId
    );
    if (
      upload.projectId !== request.projectId ||
      upload.artifactId !== request.artifactId ||
      upload.reservationState !== 'completed' ||
      !upload.multipartUploadId ||
      upload.reservedBytes < 1 ||
      upload.e2eeBlobKind !== null
    ) {
      return null;
    }
    if (
      isMeshImportArchiveKind(upload.kind) &&
      (await this.meshDiscardClaim(request.artifactId))
    ) {
      await this.cleanupUploadSession(upload);
      return null;
    }
    const stored = await this.env.ARTIFACTS!.head(upload.objectKey);
    if (!stored) {
      return null;
    }
    if (stored.size !== upload.reservedBytes) {
      throw new ArtifactStorageError(
        'Completed multipart object does not match its reservation.'
      );
    }

    const artifact: ArtifactRecord = {
      artifactId: request.artifactId,
      projectId: request.projectId,
      kind: upload.kind,
      name: upload.fileName,
      objectKey: upload.objectKey,
      contentType: upload.contentType,
      bytes: stored.size,
      createdAt: nowIso(),
      metadata: upload.metadata as ArtifactRecord['metadata']
    };
    if (
      artifact.kind === 'thumbnail' &&
      (stored.size > MAX_THUMBNAIL_BYTES ||
        artifact.contentType !== THUMBNAIL_CONTENT_TYPE)
    ) {
      throw new ArtifactStorageError(
        'Thumbnail artifact is invalid or too large.'
      );
    }
    if (artifact.kind === 'reference-image') {
      const invalidPicture = () =>
        new ArtifactStorageError(
          'Reference image artifact is not a PNG or JPEG within the size and pixel limits, or its metadata does not match.'
        );
      if (
        !isAcceptableReferenceImageArtifact(artifact.contentType, stored.size)
      )
        throw invalidPicture();
      const object = await this.env.ARTIFACTS!.get(upload.objectKey);
      if (!object || object.size !== stored.size) throw invalidPicture();
      const { pixelWidth, pixelHeight } = artifact.metadata ?? {};
      const expected =
        pixelWidth === undefined && pixelHeight === undefined
          ? undefined
          : { pixelWidth, pixelHeight };
      if (
        !validateReferenceImageBytes(
          new Uint8Array(await object.arrayBuffer()),
          artifact.contentType,
          expected
        )
      )
        throw invalidPicture();
    }
    const encodingProblem = stepSourceArchiveMetadataProblem(
      artifact.kind,
      artifact.metadata,
      stored.size
    );
    if (encodingProblem) throw new ArtifactStorageError(encodingProblem);

    const supersededThumbnails =
      artifact.kind === 'thumbnail'
        ? await this.env.DB.prepare(
            `SELECT object_key FROM artifacts WHERE project_id = ? AND kind = 'thumbnail'`
          )
            .bind(artifact.projectId)
            .all<{ object_key: string }>()
        : { results: [] as Array<{ object_key: string }> };

    // Slice 7-1: nothing lands once the project's move to encrypted storage
    // began, though the session was checked just before.
    const notMigrating = await this.plaintextUploadFence(
      'upload_sessions.project_id',
      upload
    );
    const editor = uploadSessionEditSql(this.env, userId, artifact.createdAt);
    // The admitting session is judged once, by the insert: a thumbnail's
    // batch first deletes the one it replaces, which an insert refused only
    // afterwards must put back.
    const boundName = sessionBoundValue(options?.sessionGuard);
    const validSessionSql = `EXISTS (
      SELECT 1 FROM upload_sessions
      WHERE id = ? AND artifact_id = ? AND project_id = ?
        AND owner_user_id = ?
        AND reservation_state = 'completed' AND reserved_bytes = ?
        AND multipart_upload_id IS NOT NULL
        AND completion_started_at IS NULL${editor.sql}${uploadGrantFence(upload)}${notMigrating}
    )`;
    const statements =
      artifact.kind === 'thumbnail'
        ? [
            this.env.DB.prepare(
              `DELETE FROM artifacts
             WHERE project_id = ? AND kind = 'thumbnail'
               AND ${validSessionSql}`
            ).bind(
              artifact.projectId,
              request.uploadSessionId,
              request.artifactId,
              request.projectId,
              upload.ownerUserId,
              artifact.bytes,
              ...editor.bindings
            )
          ]
        : [];
    const discardGuard = isMeshImportArchiveKind(artifact.kind)
      ? ' AND NOT EXISTS (SELECT 1 FROM artifact_mesh_discards WHERE artifact_id = ?)'
      : '';
    const artifactInsertIndex = statements.length;
    statements.push(
      this.env.DB.prepare(
        `INSERT INTO artifacts
         (id, project_id, kind, name, object_key, content_type, bytes,
          metadata_json, created_at)
         SELECT ?, project_id, ?, ${boundName.sql}, object_key, content_type, ?, ?, ?
         FROM upload_sessions
         WHERE id = ? AND artifact_id = ? AND project_id = ?
           AND owner_user_id = ?
           AND reservation_state = 'completed' AND reserved_bytes = ?
           AND multipart_upload_id IS NOT NULL${editor.sql}${uploadGrantFence(upload)}${notMigrating}${discardGuard}`
      ).bind(
        artifact.artifactId,
        artifact.kind,
        ...boundName.bindings,
        artifact.name,
        artifact.bytes,
        JSON.stringify(artifact.metadata),
        artifact.createdAt,
        request.uploadSessionId,
        request.artifactId,
        request.projectId,
        upload.ownerUserId,
        artifact.bytes,
        ...editor.bindings,
        ...(discardGuard ? [artifact.artifactId] : [])
      ),
      this.env.DB.prepare(
        `DELETE FROM artifact_upload_parts
         WHERE upload_session_id = ?
           AND EXISTS (SELECT 1 FROM artifacts WHERE id = ?)`
      ).bind(request.uploadSessionId, request.artifactId),
      this.env.DB.prepare(
        `DELETE FROM upload_sessions
         WHERE id = ? AND artifact_id = ?
           AND EXISTS (SELECT 1 FROM artifacts WHERE id = ?)`
      ).bind(request.uploadSessionId, request.artifactId, request.artifactId)
    );
    let results: Awaited<ReturnType<D1Database['batch']>>;
    try {
      results = await this.env.DB.batch(statements);
    } catch (error) {
      await this.refuseIfSessionEnded(options?.sessionGuard);
      const mapped = artifactAccountingError(
        error,
        (await this.ownerEntitlements(upload.ownerUserId)).storageLimitBytes
      );
      if (mapped instanceof ArtifactQuotaError) {
        await this.cleanupUploadSession(upload);
      }
      throw mapped;
    }
    // A successful insert also updates storage accounting through triggers.
    if ((results[artifactInsertIndex]?.meta?.changes ?? 0) < 1) {
      if (
        isMeshImportArchiveKind(artifact.kind) &&
        (await this.meshDiscardClaim(artifact.artifactId))
      ) {
        const current = await this.loadUploadSession(request.uploadSessionId);
        if (current) await this.cleanupUploadSession(current);
        return null;
      }
      await this.refuseIfSessionEnded(options?.sessionGuard);
      await this.requireLiveEditRole(userId, request.projectId);
      const existing = await this.env.DB.prepare(
        `SELECT id, project_id, kind, name, object_key, content_type, bytes,
                metadata_json, created_at
         FROM artifacts WHERE id = ? AND project_id = ?`
      )
        .bind(request.artifactId, request.projectId)
        .first<ArtifactRow>();
      if (existing) return artifactFromRow(existing);
      await this.refuseIfMigrating(request.projectId, upload);
      return null;
    }

    if (artifact.kind === 'thumbnail') {
      await Promise.all(
        (supersededThumbnails.results ?? []).map((previous) =>
          this.env.ARTIFACTS!.delete(previous.object_key).catch((error) => {
            console.error(
              'Could not remove a superseded thumbnail object.',
              error
            );
          })
        )
      );
    }

    return artifact;
  }

  private async meshDiscardClaim(
    artifactId: string
  ): Promise<{ project_id: string; object_key: string } | null> {
    return this.env
      .DB!.prepare(
        'SELECT project_id, object_key FROM artifact_mesh_discards WHERE artifact_id = ?'
      )
      .bind(artifactId)
      .first<{ project_id: string; object_key: string }>();
  }

  async discardMeshPayload(
    userId: UserId,
    projectId: string,
    artifactId: string,
    originalKind?: 'stl-import' | 'mesh-import' | 'reference-image',
    options?: GuardedWriteOptions
  ): Promise<{ deleted: boolean }> {
    assertPlaintextWritesAllowed(this.env);
    if (!this.env.DB)
      return getInMemoryPersistence().discardMeshPayload(
        userId,
        projectId,
        artifactId,
        originalKind
      );
    const expectedKind = originalKind ?? 'mesh-payload';
    const access = await this.requireProjectEdit(userId, projectId);
    assertPlaintextProject(access);
    // Finalized originals have no trusted uploader identity. Retain their
    // owner-only removal policy while editors can compensate unused payloads.
    if (originalKind && access.role !== 'owner')
      throw new ProjectNotFoundError(projectId);
    const trustedSource = await this.env.DB.prepare(
      'SELECT 1 AS retained FROM project_copy_source_archives WHERE artifact_id = ?'
    )
      .bind(artifactId)
      .first<{ retained: number }>();
    if (trustedSource?.retained === 1) return { deleted: false };
    if (this.env.PROJECT_ROOM) {
      const url = new URL('https://project-room/_internal/source-cleanup');
      url.searchParams.set('projectId', projectId);
      const response = await this.env.PROJECT_ROOM.getByName(projectId).fetch(
        new Request(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-openzcad-internal-source-cleanup': 'v1',
            ...roomCredentialHeaders(options?.sessionGuard)
          },
          body: JSON.stringify({
            action: 'discard-mesh',
            userId,
            artifactId,
            ...(originalKind ? { kind: originalKind } : {})
          })
        })
      );
      if (response.status === 401) throw new WriteSessionEndedError();
      if (!response.ok)
        throw new ArtifactStorageError(
          'Mesh payload cleanup could not be completed.'
        );
      const result = (await response.json()) as { deleted?: unknown };
      if (typeof result.deleted !== 'boolean')
        throw new ArtifactStorageError(
          'Mesh payload cleanup could not be verified.'
        );
      return { deleted: result.deleted };
    }
    if (!this.env.ARTIFACTS) throw new ArtifactStorageError();
    // Finalization atomically moves this id from upload_sessions to artifacts.
    // Read both in one snapshot so that transition cannot look like absence.
    const known = await this.env.DB.prepare(
      `SELECT project_id, kind, object_key FROM artifacts WHERE id = ?
       UNION ALL
       SELECT project_id, kind, object_key FROM upload_sessions WHERE artifact_id = ?
       LIMIT 1`
    )
      .bind(artifactId, artifactId)
      .first<{ project_id: string; kind: string; object_key: string }>();
    let claim = await this.meshDiscardClaim(artifactId);
    if (!known && !claim) return { deleted: true };
    if (
      known &&
      (known.project_id !== projectId || known.kind !== expectedKind)
    )
      return { deleted: false };
    if (
      claim &&
      (claim.project_id !== projectId ||
        (known && claim.object_key !== known.object_key))
    )
      return { deleted: false };
    const head = await this.env.DB.prepare(
      'SELECT document_version, document_json, document_object_id FROM projects WHERE id = ?'
    )
      .bind(projectId)
      .first<{
        document_version: number;
        document_json: string;
        document_object_id: string | null;
      }>();
    if (!head) throw new ProjectNotFoundError(projectId);
    const current = await this.loadProject(userId, projectId);
    if (!current || importArtifactIds(current).includes(artifactId))
      return { deleted: false };
    const revisions = await this.env.DB.prepare(
      'SELECT id FROM revisions WHERE project_id = ?'
    )
      .bind(projectId)
      .all<{ id: string }>();
    for (const revision of revisions.results ?? []) {
      const document = await this.loadRevision(userId, projectId, revision.id);
      if (!document || importArtifactIds(document).includes(artifactId))
        return { deleted: false };
    }
    if (claim) {
      // Finishing an earlier discard still needs a live session.
      await this.refuseIfSessionEnded(options?.sessionGuard);
    } else {
      const session = writeSessionFence(options?.sessionGuard);
      await this.env.DB.prepare(
        `INSERT OR IGNORE INTO artifact_mesh_discards
           (artifact_id, project_id, object_key, claimed_at)
         SELECT ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM projects AS project
           WHERE project.id = ? AND project.document_version = ?
             AND project.document_json = ? AND project.document_object_id IS ?
             AND (project.user_id = ? OR (
               ? = 1 AND project.status != 'deleted'
               AND EXISTS (SELECT 1 FROM project_members
                           WHERE project_id = project.id AND user_id = ? AND role = 'editor')
               AND COALESCE((SELECT CASE WHEN json_valid(settings_json)
                    THEN json_extract(settings_json, '$.collaboration.enabled') END
                    FROM user_settings WHERE user_id = project.user_id), 1) = 1
             ))
         )
         AND NOT EXISTS (
           SELECT 1 FROM revisions WHERE project_id = ?
             AND id NOT IN (SELECT value FROM json_each(?))
         )
         AND NOT EXISTS (SELECT 1 FROM project_copy_source_archives WHERE artifact_id = ?)
         AND (EXISTS (
           SELECT 1 FROM artifacts WHERE id = ? AND project_id = ?
             AND kind = ? AND object_key = ?
         ) OR EXISTS (
           SELECT 1 FROM upload_sessions WHERE artifact_id = ? AND project_id = ?
             AND kind = ? AND object_key = ?
         ))${session.sql}`
      )
        .bind(
          artifactId,
          projectId,
          known!.object_key,
          nowIso(),
          projectId,
          head.document_version,
          head.document_json,
          head.document_object_id,
          userId,
          !originalKind &&
            isCloudflareFeatureEnabled(this.env, 'PROJECT_SHARING_ENABLED')
            ? 1
            : 0,
          userId,
          projectId,
          JSON.stringify(
            (revisions.results ?? []).map((revision) => revision.id)
          ),
          artifactId,
          artifactId,
          projectId,
          expectedKind,
          known!.object_key,
          artifactId,
          projectId,
          expectedKind,
          known!.object_key,
          ...session.bindings
        )
        .run();
      claim = await this.meshDiscardClaim(artifactId);
      if (
        !claim ||
        claim.project_id !== projectId ||
        claim.object_key !== known!.object_key
      ) {
        await this.refuseIfSessionEnded(options?.sessionGuard);
        return { deleted: false };
      }
    }
    const upload = await this.env.DB.prepare(
      'SELECT id FROM upload_sessions WHERE artifact_id = ? AND project_id = ?'
    )
      .bind(artifactId, projectId)
      .first<{ id: string }>();
    if (upload) {
      const session = await this.loadUploadSession(upload.id);
      if (session && !(await this.cleanupUploadSession(session)))
        return { deleted: false };
    }
    // The durable claim blocks every later canonical save before the bytes go.
    // Keep artifact accounting until R2 acknowledges removal; a failure retries.
    await this.env.ARTIFACTS.delete(claim.object_key);
    await this.env.DB.prepare(
      `DELETE FROM artifacts WHERE id = ? AND project_id = ? AND kind = ?
       AND object_key = ? AND EXISTS (
         SELECT 1 FROM artifact_mesh_discards WHERE artifact_id = ? AND project_id = ?
       )`
    )
      .bind(
        artifactId,
        projectId,
        expectedKind,
        claim.object_key,
        artifactId,
        projectId
      )
      .run();
    return { deleted: true };
  }

  async listArtifacts(
    userId: UserId,
    projectId: string
  ): Promise<ListArtifactsResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().listArtifacts(userId, projectId);
    }
    const access = await this.requireProjectRead(userId, projectId);
    assertPlaintextProject(access);
    const rows = await this.env.DB.prepare(
      `SELECT id, project_id, kind, name, object_key, content_type, bytes, metadata_json, created_at FROM artifacts WHERE project_id = ? ORDER BY created_at DESC`
    )
      .bind(projectId)
      .all<ArtifactRow>();
    if (!(await this.stillReadable(userId, access))) {
      throw new ProjectNotFoundError(projectId);
    }
    return { artifacts: (rows.results ?? []).map(artifactFromRow) };
  }

  async getArtifactMetadata(
    userId: UserId,
    artifactId: string
  ): Promise<ArtifactMetadataResponse> {
    if (!this.env.DB) {
      return getInMemoryPersistence().getArtifactMetadata(userId, artifactId);
    }
    return {
      artifact:
        (await this.readableArtifact(userId, artifactId))?.artifact ?? null
    };
  }

  /**
   * An artifact and the access its project grants, checked after the row is
   * read (the check comes after that await by design).
   */
  private async readableArtifact(
    userId: UserId,
    artifactId: string
  ): Promise<{ artifact: ArtifactRecord; access: ProjectAccess } | null> {
    const row = await this.env
      .DB!.prepare(
        `SELECT id, project_id, kind, name, object_key, content_type, bytes, metadata_json, created_at FROM artifacts WHERE id = ?`
      )
      .bind(artifactId)
      .first<ArtifactRow>();
    if (!row) {
      return null;
    }
    // Reached by artifact id, outside /api/projects/:id: a retained id must
    // not read an encrypted project's earlier plaintext artifacts.
    const access = await this.requireProjectRead(userId, row.project_id);
    assertPlaintextProject(access);
    return { artifact: artifactFromRow(row), access };
  }

  async downloadArtifact(
    userId: UserId,
    artifactId: string
  ): Promise<{ artifact: ArtifactRecord; body: ArtifactBody } | null> {
    if (!this.env.DB) {
      return getInMemoryPersistence().downloadArtifact(userId, artifactId);
    }
    const readable = await this.readableArtifact(userId, artifactId);
    if (!readable) {
      return null;
    }
    const { artifact, access } = readable;
    if (!this.env.ARTIFACTS) {
      throw new ArtifactStorageError();
    }
    const stored = await this.env.ARTIFACTS.get(artifact.objectKey);
    if (!stored) {
      return null;
    }
    // The object lookup is the last await before the stream leaves: a
    // member removed while it ran gets nothing.
    if (!(await this.stillReadable(userId, access))) {
      try {
        await stored.body.cancel();
      } catch {
        // Already closed: nothing left to release.
      }
      throw new ProjectNotFoundError(artifact.projectId);
    }
    // Stream rather than buffer: artifacts can be hundreds of MB, and a
    // Worker isolate has 128 MB for everything it does.
    return { artifact, body: stored.body };
  }

  /**
   * A dedicated project bucket can be introduced later without a flag day.
   * Until then the existing private artifacts bucket is safely namespaced by
   * PROJECT_OBJECT_STORAGE_PREFIX.
   */
  private projectStorageBucket(): R2Bucket | undefined {
    const bucket = this.env.PROJECT_STORAGE ?? this.env.ARTIFACTS;
    return bucket &&
      typeof bucket.put === 'function' &&
      typeof bucket.get === 'function' &&
      typeof bucket.delete === 'function'
      ? bucket
      : undefined;
  }

  private projectDocumentLimitBytes(): number {
    return this.projectStorageBucket()
      ? MAX_CLOUD_PROJECT_DOCUMENT_BYTES
      : MAX_PERSISTED_DOCUMENT_BYTES;
  }

  private assertDocumentCanBeStored(document: ProjectDocument): void {
    assertPersistableDocument(document, this.projectDocumentLimitBytes());
  }

  /**
   * After a write's rows commit: stores again any source asset this write
   * put whose object is gone (migration 0050). A cleanup may have deleted a
   * content-addressed key between this write's put and its row, under a
   * claim it released before the row landed; once the row exists, no claim
   * on the key can be taken, so this check is the last one needed.
   */
  private async ensureWrittenAssets(
    write: ProjectStorageWrite,
    /** Runs right before each object is stored; it may refuse. */
    beforePut?: () => Promise<void>
  ): Promise<void> {
    const bucket = this.projectStorageBucket();
    if (!bucket || typeof bucket.head !== 'function') return;
    for (const asset of write.missingAssets) {
      if (await bucket.head(asset.objectKey)) continue;
      await beforePut?.();
      await bucket.put(
        asset.objectKey,
        Uint8Array.from(asset.storedBody).buffer,
        { httpMetadata: { contentType: asset.contentType } }
      );
    }
  }

  /**
   * Stores again any of a document's source assets that a row of the
   * project names but whose object is gone: what an idempotent retry of a
   * write that committed its rows, then failed `ensureWrittenAssets`, does
   * before treating that write as complete.
   */
  private async repairStoredAssets(
    projectId: string,
    assets: readonly ProjectStorageAssetObject[],
    /** Runs right before each object is stored; it may refuse. */
    beforePut: () => Promise<void>
  ): Promise<void> {
    const bucket = this.projectStorageBucket();
    if (!bucket || typeof bucket.head !== 'function' || !assets.length) {
      return;
    }
    const { results } = await this.env
      .DB!.prepare(
        `SELECT object_key FROM project_storage_assets
         WHERE project_id = ?
           AND object_key IN (SELECT value FROM json_each(?))`
      )
      .bind(projectId, JSON.stringify(assets.map((asset) => asset.objectKey)))
      .all<{ object_key: string }>();
    const named = new Set((results ?? []).map((row) => row.object_key));
    for (const asset of assets) {
      if (!named.has(asset.objectKey)) continue;
      if (await bucket.head(asset.objectKey)) continue;
      await beforePut();
      await bucket.put(
        asset.objectKey,
        Uint8Array.from(asset.storedBody).buffer,
        { httpMetadata: { contentType: asset.contentType } }
      );
    }
  }

  private async putProjectStorageObjects(
    document: ProjectDocument,
    options?: {
      reuseExistingAssetsOnly?: boolean;
      /** The browser already split the document (ADR-024 Phase 1). */
      storage?: ClientProjectStorage;
      /**
       * Slice 7-3: plaintext staged beside an encrypted project counts
       * toward no quota until the cutover (migration 0043).
       */
      stagedForDecryption?: boolean;
      /**
       * The write moves the project's head to this object (an autosave or
       * named save): it releases the current head once nothing else names
       * it, so its admission credits that head (migration 0049).
       */
      replacesHead?: boolean;
      /**
       * Runs once the objects to put are known and admitted, before the
       * first put: it may record them, or refuse the write (#2622).
       */
      beforePut?: (
        objects: readonly { key: string; bytes: number }[]
      ) => Promise<void>;
    }
  ): Promise<ProjectStorageWrite> {
    const bucket = this.projectStorageBucket();
    if (!bucket) {
      throw new ProjectObjectStorageError(
        'Project object storage is not configured.'
      );
    }
    assertPersistableDocument(document, MAX_CLOUD_PROJECT_DOCUMENT_BYTES);
    // Checkpoints publish to a room after inserting their immutable snapshot.
    // Until publication wins, new sources belong only to that snapshot: keep
    // them embedded so refusal can remove them without racing a canonical save
    // that reused the same content-addressed asset. Existing shared assets are
    // still deduplicated and never acquire checkpoint-only metadata.
    const prepared = options?.storage
      ? await prepareClientProjectStorageSnapshot(document, options.storage)
      : await prepareProjectStorageSnapshot(
          document,
          options?.reuseExistingAssetsOnly
            ? {
                externalizeAsset: async (reference) => {
                  const existing = await this.env
                    .DB!.prepare(
                      `SELECT stored_bytes FROM project_storage_assets
                 WHERE project_id = ? AND checksum_sha256 = ? AND kind = ?`
                    )
                    .bind(
                      document.projectId,
                      reference.checksumSha256,
                      reference.kind
                    )
                    .first<{ stored_bytes: number }>();
                  const stored =
                    existing && typeof bucket.head === 'function'
                      ? await bucket.head(reference.objectKey)
                      : null;
                  return !!existing && stored?.size === existing.stored_bytes;
                }
              }
            : undefined
        );
    const createdAt = nowIso();
    const objectId = `project_object_${crypto.randomUUID()}`;
    const objectKey = `${PROJECT_OBJECT_STORAGE_PREFIX}/${document.projectId}/documents/${crypto.randomUUID()}.json.gz`;

    // Content-addressed imports are stable across autosaves. Consult D1 before
    // issuing a new Class A R2 write; the metadata row is also what makes
    // project deletion able to sweep every object deterministically.
    const missingAssets: ProjectStorageAssetObject[] = [];
    let newAssetBytes = 0;
    const assetsToCheck = options?.reuseExistingAssetsOnly
      ? []
      : prepared.assets;
    for (const asset of assetsToCheck) {
      const existing = await this.env
        .DB!.prepare(
          `SELECT stored_bytes FROM project_storage_assets WHERE project_id = ? AND checksum_sha256 = ? AND kind = ?`
        )
        .bind(document.projectId, asset.checksumSha256, asset.kind)
        .first<{ stored_bytes: number }>();
      const stored =
        existing && typeof bucket.head === 'function'
          ? await bucket.head(asset.objectKey)
          : null;
      if (!existing || !stored || stored.size !== existing.stored_bytes) {
        missingAssets.push(asset);
      }
      if (!existing) {
        newAssetBytes += asset.storedBytes;
      }
    }

    // A replaced head whose pruning failed (an R2 delete that did not go
    // through) withholds the credit of every later replacement (migration
    // 0049): prune again before measuring, so a temporary failure does not
    // block the project's saves for good. Document object keys are random,
    // so this is the same safe prune that follows every save. Bounded; a
    // larger backlog drains over retries (see the refusal below).
    const pruned = options?.replacesHead
      ? await this.pruneUnreferencedProjectObjects(
          document.projectId,
          PRE_SAVE_OBJECT_PRUNE_LIMIT
        )
      : null;
    const released = options?.replacesHead
      ? await this.releasedHead(document.projectId)
      : null;
    const linksAssets = await isObjectSupersedesReady(this.env.DB);
    if (!options?.stagedForDecryption) {
      try {
        await this.assertAccountProjectStorageCapacity(
          document.ownerUserId,
          prepared.storedBytes + newAssetBytes,
          released?.storedBytes ?? 0
        );
      } catch (error) {
        // The bounded prune made progress but left replaced heads behind,
        // and those withhold this save's credit: the refusal is not final.
        // Answer retryably so the client tries again and the next prune
        // drains more, instead of halting on a quota it may not exceed.
        if (
          error instanceof ProjectQuotaError &&
          pruned &&
          pruned.deleted > 0 &&
          pruned.remaining
        ) {
          throw new ProjectStorageCleanupPendingError();
        }
        throw error;
      }
    }

    await options?.beforePut?.([
      { key: objectKey, bytes: prepared.storedBytes },
      ...missingAssets.map((asset) => ({
        key: asset.objectKey,
        bytes: asset.storedBytes
      }))
    ]);
    // Every put settles before a failure is thrown (#2622): a caller's
    // cleanup must not run while a sibling put may still land its bytes.
    const assetPuts = await Promise.allSettled(
      missingAssets.map((asset) =>
        bucket.put(asset.objectKey, Uint8Array.from(asset.storedBody).buffer, {
          httpMetadata: {
            contentType: asset.contentType
          }
        })
      )
    );
    const failedPut = assetPuts.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failedPut) throw failedPut.reason;
    await bucket.put(objectKey, Uint8Array.from(prepared.storedBody).buffer, {
      httpMetadata: {
        contentType: 'application/json'
      }
    });

    return {
      objectId,
      objectKey,
      createdAt,
      prepared,
      missingAssets,
      supersedesObjectId: released?.objectId ?? null,
      linksAssets
    };
  }

  /**
   * The head a head-replacing write releases, as migration 0049's object
   * admission credits it: the project's current head object, named by no
   * save state and claimed by no pending object, while the project holds
   * no other unreclaimed object (a replaced head whose pruning failed), so
   * at most one replacement's credit is ever outstanding. Null before migration 0049
   * or when there is none.
   */
  private async releasedHead(
    projectId: string
  ): Promise<{ objectId: string; storedBytes: number } | null> {
    if (!(await isObjectSupersedesReady(this.env.DB))) return null;
    const row = await this.env
      .DB!.prepare(
        `SELECT head.id AS object_id, head.stored_bytes AS stored_bytes
         FROM projects hp
         JOIN project_document_objects head ON head.id = hp.document_object_id
         WHERE hp.id = ?1 AND head.project_id = ?1
           AND NOT EXISTS (
             SELECT 1 FROM revisions hr WHERE hr.document_object_id = head.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM project_document_objects claim
             WHERE claim.project_id = ?1
               AND claim.supersedes_object_id = head.id
               AND claim.state = 'pending'
           )
           AND NOT EXISTS (
             SELECT 1 FROM project_document_objects spare
             WHERE spare.project_id = ?1 AND spare.state = 'committed'
               AND spare.id <> head.id
               AND NOT EXISTS (
                 SELECT 1 FROM revisions sr
                 WHERE sr.document_object_id = spare.id
               )
           )`
      )
      .bind(projectId)
      .first<{ object_id: string; stored_bytes: number }>();
    return row
      ? { objectId: row.object_id, storedBytes: row.stored_bytes }
      : null;
  }

  private async assertAccountProjectCount(userId: UserId): Promise<void> {
    const row = await this.env
      .DB!.prepare(
        `SELECT COUNT(*) AS project_count FROM projects WHERE user_id = ?`
      )
      .bind(userId)
      .first<{ project_count: number }>();
    if (row && !Number.isSafeInteger(row.project_count)) {
      throw new ProjectObjectStorageError('Project count is unavailable.');
    }
    const limits = await this.ownerEntitlements(userId);
    if ((row?.project_count ?? 0) >= limits.projectLimit) {
      throw new ProjectQuotaError('count', limits.projectLimit);
    }
  }

  /**
   * Refuses an R2 document write the quota triggers would refuse at commit:
   * everything the owner stores (project storage as migration 0049 measures
   * it, and file usage, finalized and reserved, in the same allowance), plus
   * the incoming bytes, over the one storage allowance. Plaintext staged
   * beside an encrypted project (slice 7-3) counts only from its cutover on,
   * as its triggers do.
   */
  private async assertAccountProjectStorageCapacity(
    userId: UserId,
    incomingBytes: number,
    /** What the write releases (a replaced head), as its admission credits. */
    releasedBytes = 0
  ): Promise<void> {
    const projects = await this.accountProjectStorageBytes(userId);
    const files = await this.accountArtifactQuotaBytes(userId);
    if (
      !Number.isSafeInteger(projects) ||
      !Number.isSafeInteger(files) ||
      projects < 0 ||
      files < 0 ||
      !Number.isSafeInteger(incomingBytes)
    ) {
      throw new ProjectObjectStorageError('Project storage usage is invalid.');
    }
    const limits = await this.ownerEntitlements(userId);
    // Only growth is refused: a save that releases at least what it adds
    // passes even at or over the allowance.
    const growth = incomingBytes - releasedBytes;
    if (growth > 0 && projects + files + growth > limits.storageLimitBytes) {
      throw new ProjectQuotaError('storage', limits.storageLimitBytes);
    }
  }

  private projectAssetStatements(
    projectId: string,
    write: ProjectStorageWrite
  ): D1PreparedStatement[] {
    // Migration 0049: an asset names the save's object it came with, so
    // the save's assets share the one credit of the head it replaced.
    const link = write.linksAssets
      ? {
          column: ', added_by_object_id',
          value: ', ?',
          binds: [write.objectId]
        }
      : { column: '', value: '', binds: [] as string[] };
    return write.prepared.assets.map((asset) =>
      this.env
        .DB!.prepare(
          `INSERT OR IGNORE INTO project_storage_assets
             (id, project_id, kind, object_key, checksum_sha256, logical_bytes,
              stored_bytes, content_encoding, created_at${link.column})
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?${link.value}
           WHERE EXISTS (
             SELECT 1 FROM projects
             WHERE id = ? AND document_object_id = ?
           )`
        )
        .bind(
          `project_asset_${crypto.randomUUID()}`,
          projectId,
          asset.kind,
          asset.objectKey,
          asset.checksumSha256,
          asset.logicalBytes,
          asset.storedBytes,
          asset.contentEncoding,
          write.createdAt,
          ...link.binds,
          projectId,
          write.objectId
        )
    );
  }

  private async assertProjectVersion(
    projectId: string,
    ownerUserId: UserId,
    expectedVersion: number
  ): Promise<void> {
    const current = await this.env
      .DB!.prepare(
        `SELECT document_version FROM projects WHERE id = ? AND user_id = ?`
      )
      .bind(projectId, ownerUserId)
      .first<{ document_version: number }>();
    if (!current) {
      throw new ProjectNotFoundError(projectId);
    }
    if (current.document_version !== expectedVersion) {
      throw new RevisionConflictError(projectId, current.document_version);
    }
  }

  private documentObjectInsert(
    projectId: string,
    write: ProjectStorageWrite,
    state: 'pending' | 'committed'
  ): D1PreparedStatement {
    // A head-replacing write names the head it releases (migration 0049);
    // `releasedHead` found one only when the column exists.
    const supersedes = write.supersedesObjectId
      ? { column: ', supersedes_object_id', value: ', ?' }
      : { column: '', value: '' };
    return this.env
      .DB!.prepare(
        `INSERT INTO project_document_objects
           (id, project_id, object_key, checksum_sha256, logical_bytes,
            stored_bytes, content_encoding, state, created_at${supersedes.column})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${supersedes.value})`
      )
      .bind(
        write.objectId,
        projectId,
        write.objectKey,
        write.prepared.checksumSha256,
        write.prepared.logicalBytes,
        write.prepared.storedBytes,
        write.prepared.contentEncoding,
        state,
        write.createdAt,
        ...(write.supersedesObjectId ? [write.supersedesObjectId] : [])
      );
  }

  private async loadProjectObject(
    projectId: string,
    objectId: string
  ): Promise<ProjectDocument> {
    const bucket = this.projectStorageBucket();
    if (!bucket) {
      throw new ProjectObjectStorageError(
        'Project object storage is not configured.'
      );
    }
    const object = await this.env
      .DB!.prepare(
        `SELECT object_key, checksum_sha256, logical_bytes, content_encoding
         FROM project_document_objects
         WHERE id = ? AND project_id = ? AND state = 'committed'`
      )
      .bind(objectId, projectId)
      .first<ProjectDocumentObjectRow>();
    if (!object || object.content_encoding !== 'gzip') {
      throw new ProjectObjectStorageError(
        'Project document object metadata is missing or invalid.'
      );
    }
    const stored = await bucket.get(object.object_key);
    if (!stored) {
      throw new ProjectObjectStorageError(
        'Project document object is missing from storage.'
      );
    }
    const logicalBody = await decodeProjectStorageBody(
      await stored.arrayBuffer(),
      'gzip',
      object.logical_bytes
    );
    if (
      logicalBody.byteLength !== object.logical_bytes ||
      (await sha256Hex(logicalBody)) !== object.checksum_sha256
    ) {
      throw new ProjectObjectStorageError(
        'Project document object failed its integrity check.'
      );
    }
    return hydratedForLoad(
      JSON.parse(new TextDecoder().decode(logicalBody)) as unknown,
      projectId,
      async (reference: ProjectStorageAssetReference) => {
        const asset = await bucket.get(reference.objectKey);
        if (!asset) {
          throw new ProjectObjectStorageError(
            `Project asset ${reference.objectKey} is missing from storage.`
          );
        }
        return decodeProjectStorageBody(
          await asset.arrayBuffer(),
          reference.contentEncoding,
          reference.logicalBytes
        );
      }
    );
  }

  /**
   * Records an uncommitted write's document object, whose R2 delete failed,
   * as pending (migration 0055), so the scheduled sweep deletes it once no
   * write can still need it (`drainPendingObjects` claims only a key no row
   * names). Best effort: without the table, or when the record is refused
   * (the account's pending allowance, a cleanup claim on the key), the
   * object stays as it did before this record existed.
   */
  private async trackUnreferencedDocumentObject(
    projectId: string,
    ownerUserId: UserId,
    write: ProjectStorageWrite
  ): Promise<void> {
    const db = this.env.DB!;
    try {
      if (!(await isPendingObjectStorageReady(db))) return;
      await recordPendingObject(db, {
        key: write.objectKey,
        // As `plaintextUploadRecords` names its attempts (at most 64).
        attempt: `plaintext_${crypto.randomUUID()}`,
        projectId,
        ownerUserId,
        bytes: write.prepared.storedBytes,
        bucket: 'project-storage'
      });
    } catch (error) {
      console.warn('Could not record an unreferenced project object.', {
        projectId,
        errorName: error instanceof Error ? error.name : typeof error
      });
    }
  }

  /**
   * Resolves a D1 response whose outcome cannot be trusted from the response
   * alone. The database pointer is authoritative: an R2 object is removed only
   * after D1 proves that neither a project nor a revision references it.
   */
  private async reconcileProjectStorageWrite(
    projectId: string,
    ownerUserId: UserId,
    write: ProjectStorageWrite
  ): Promise<ProjectStorageWriteResolution> {
    try {
      const row = await this.env
        .DB!.prepare(
          `SELECT
             (SELECT document_object_id FROM projects
              WHERE id = ? AND user_id = ?) AS current_document_object_id,
             (SELECT document_version FROM projects
              WHERE id = ? AND user_id = ?) AS current_document_version,
             (SELECT state FROM project_document_objects
              WHERE id = ? AND project_id = ?) AS object_state,
             (SELECT COUNT(*) FROM projects
              WHERE document_object_id = ?) AS project_references,
             (SELECT COUNT(*) FROM revisions
              WHERE document_object_id = ?) AS revision_references`
        )
        .bind(
          projectId,
          ownerUserId,
          projectId,
          ownerUserId,
          write.objectId,
          projectId,
          write.objectId,
          write.objectId
        )
        .first<ProjectStorageWriteResolutionRow>();
      if (!row) {
        return { state: 'unknown' };
      }

      if (row.current_document_object_id === write.objectId) {
        if (row.object_state !== 'committed') {
          return { state: 'unknown' };
        }
        try {
          await this.loadProjectObject(projectId, write.objectId);
          return { state: 'committed' };
        } catch {
          return { state: 'unknown' };
        }
      }

      const currentVersion = row.current_document_version ?? null;
      if (row.project_references > 0 || row.revision_references > 0) {
        return { state: 'superseded', currentVersion };
      }

      // Delete metadata first. If that acknowledgement is lost, retain the R2
      // object: an orphan is harmless and can be pruned later; deleting a
      // possibly committed object is irrecoverable.
      await this.env
        .DB!.prepare(
          `DELETE FROM project_document_objects
           WHERE id = ?
             AND NOT EXISTS (
               SELECT 1 FROM projects WHERE document_object_id = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM revisions WHERE document_object_id = ?
             )`
        )
        .bind(write.objectId, write.objectId, write.objectId)
        .run();

      const bucket = this.projectStorageBucket();
      if (bucket) {
        // Content-addressed asset keys only under a claim (migration
        // 0050): a concurrent write of the same source may name them.
        const claim = await claimObjectKeysForDelete(
          this.env.DB!,
          write.missingAssets.map((asset) => asset.objectKey)
        );
        let documentDelete: PromiseSettledResult<unknown>;
        try {
          [documentDelete] = await Promise.allSettled([
            bucket.delete(write.objectKey),
            claim.deleteObjects(bucket)
          ]);
        } finally {
          await claim.release();
        }
        // Its metadata is gone, so nothing names the object any more: a
        // failed delete is handed to the pending-object sweep (migration
        // 0055) instead of leaving the plaintext untracked in R2.
        if (documentDelete.status === 'rejected') {
          await this.trackUnreferencedDocumentObject(
            projectId,
            ownerUserId,
            write
          );
        }
      }
      return { state: 'uncommitted', currentVersion };
    } catch {
      return { state: 'unknown' };
    }
  }

  /**
   * Deletes up to `limit` of the project's unreferenced document objects.
   * Bounded so a backlog left by failed R2 deletes cannot exhaust a
   * request's subrequest budget; each object's row is dropped only once
   * its R2 delete succeeded, so progress is kept and the rest are retried
   * by later saves.
   */
  private async pruneUnreferencedProjectObjects(
    projectId: string,
    limit: number = OBJECT_PRUNE_LIMIT
  ): Promise<{ deleted: number; remaining: boolean }> {
    const none = { deleted: 0, remaining: false };
    const bucket = this.projectStorageBucket();
    if (!bucket) {
      return none;
    }
    try {
      const objects = await this.env
        .DB!.prepare(
          `SELECT id, object_key
           FROM project_document_objects AS object
           WHERE object.project_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM projects WHERE document_object_id = object.id
             )
             AND NOT EXISTS (
               SELECT 1 FROM revisions WHERE document_object_id = object.id
             )
           LIMIT ?`
        )
        // One more than the bound, to tell whether any are left over.
        .bind(projectId, limit + 1)
        .all<{ id: string; object_key: string }>();
      const selected = objects.results ?? [];
      const results = await Promise.allSettled(
        selected.slice(0, limit).map(async (row) => {
          await bucket.delete(row.object_key);
          return row;
        })
      );
      const deleted = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      );
      if (deleted.length > 0) {
        await this.env.DB!.batch(
          deleted.map((row) =>
            this.env
              .DB!.prepare(`DELETE FROM project_document_objects WHERE id = ?`)
              .bind(row.id)
          )
        );
      }
      return {
        deleted: deleted.length,
        remaining: selected.length > deleted.length
      };
    } catch {
      // Object cleanup is retryable housekeeping; the committed save wins.
      return none;
    }
  }

  /**
   * ADR-024 stage (b), #2622: the objects of a guarded plaintext insert,
   * recorded as pending (migration 0055) before each is put, each record
   * admitted only while `guard` (the insert's own condition) holds. A
   * switch that committed after the Worker's check refuses the write here,
   * before anything readable reaches R2. One that commits during the
   * upload refuses the insert, and the records left behind make the
   * write's own cleanup (`discard`) or, failing that, the scheduled sweep
   * remove the objects; `settle` requires them still attached and drops
   * them in the insert's batch, so only a committed insert clears them and
   * none commits once the sweep took its record. An account with no users
   * row (erased meanwhile) uploads nothing. Null while migration 0055 is
   * not installed: the insert guard alone then refuses the row.
   */
  private async plaintextUploadRecords(
    userId: UserId,
    document: ProjectDocument,
    guard: { sql: string; bindings: readonly unknown[] }
  ): Promise<{
    record(objects: readonly { key: string; bytes: number }[]): Promise<void>;
    settle(): D1PreparedStatement[];
    discard(): Promise<void>;
  } | null> {
    const db = this.env.DB!;
    if (!(await isPendingObjectStorageReady(db))) return null;
    const attempt = `plaintext_${crypto.randomUUID()}`;
    const recorded: string[] = [];
    return {
      record: async (objects) => {
        for (const object of objects) {
          const admission = await recordPendingObject(db, {
            key: object.key,
            attempt,
            projectId: document.projectId,
            ownerUserId: userId,
            bytes: object.bytes,
            bucket: 'project-storage',
            authority: { sql: guard.sql, binds: guard.bindings }
          });
          if (admission === 'recorded') {
            recorded.push(object.key);
            continue;
          }
          await forgetPendingObjects(db, attempt, recorded);
          recorded.length = 0;
          if (admission === 'revoked') {
            throw new PqEncryptionRequiredError();
          }
          // No users row (migration 0055 charges each record to one): a
          // full account erasure finished after this request was
          // authenticated. Nothing is put untracked (#2622).
          if (admission === 'owner-gone') {
            throw new ProjectOwnerGoneError();
          }
          throw new ProjectStorageCleanupPendingError();
        }
      },
      settle: () =>
        recorded.length
          ? [
              // Every record still this write's own, attached and within
              // its commit deadline (#2622, #2628), as the encrypted
              // commits require theirs: once a sweep may reclaim an
              // object, the batch aborts (r2_object_not_pending) instead
              // of committing a head on bytes the sweep deletes.
              requirePendingObjectsStatement(
                db,
                recorded.map((key) => [key, attempt] as const)
              ),
              db
                .prepare(
                  `DELETE FROM r2_pending_objects WHERE attempt = ?
                     AND object_key IN (SELECT value FROM json_each(?))`
                )
                .bind(attempt, JSON.stringify(recorded))
            ]
          : [],
      discard: async () => {
        const bucket = this.projectStorageBucket();
        if (!recorded.length || !bucket) return;
        try {
          // Under a claim: a row naming a key (a committed write of the
          // same content-addressed asset) keeps it.
          const claim = await claimObjectKeysForDelete(db, recorded, {
            pending: [attempt]
          });
          try {
            const outcome = await claim.deleteObjects(bucket);
            await forgetPendingObjects(db, attempt, [...outcome.deleted]);
          } finally {
            await claim.release();
          }
        } catch {
          // Left pending: the scheduled sweep removes them.
        }
      }
    };
  }

  /**
   * What a refused `insertProject` answers. Its plaintext guard writes
   * storage format 0 for a missing owner as for a closed floor: an account
   * with no users row was erased meanwhile (401, as its session is gone).
   * A cleanup claiming one of its asset keys (migration 0050) is the
   * retryable cleanup answer the client waits out (#2622).
   */
  private async insertRefusal(
    error: unknown,
    userId: UserId,
    sessionGuard?: WriteSessionGuard
  ): Promise<unknown> {
    // The insert's name is missing once its session ended
    // (`sessionBoundValue`), whatever else would have refused it.
    await this.refuseIfSessionEnded(sessionGuard);
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('r2_key_deleting')) {
      return new ProjectStorageCleanupPendingError();
    }
    const mapped = projectQuotaError(
      error,
      await this.ownerEntitlements(userId)
    );
    if (
      mapped instanceof PqEncryptionRequiredError &&
      !(await this.env
        .DB!.prepare('SELECT 1 AS present FROM users WHERE id = ?')
        .bind(userId)
        .first<{ present: number }>())
    ) {
      return new ProjectOwnerGoneError();
    }
    return mapped;
  }

  /** Writes a freshly built document into `projects` and summarizes the row. */
  private async insertProject(
    userId: UserId,
    document: ProjectDocument,
    organization: ProjectOrganization = DEFAULT_PROJECT_ORGANIZATION,
    localProjectId?: string,
    captureInitialHead?: (head: ProjectCopyStoredHead) => void,
    adoptionSource?: ProjectDocument,
    adoptionSourceArtifactIds: readonly string[] = [],
    storage?: ClientProjectStorage,
    plaintextGuard?: { sql: string; bindings: readonly unknown[] },
    sessionGuard?: WriteSessionGuard
  ): Promise<ProjectSummary> {
    this.assertDocumentCanBeStored(document);
    // ADR-024 stage (b), #2618: the caller's condition rides in the insert
    // itself. When it fails the row's storage format is 0, which its CHECK
    // refuses, so the statement and its whole batch abort
    // (`projectQuotaError` names it); a plain WHERE would insert nothing
    // and leave the batch's other rows behind.
    const format = plaintextGuard
      ? {
          column: ', storage_format',
          // The owner still exists too (#2622): an erasure that finished
          // after the request authenticated stores nothing, on every path.
          value: `, CASE WHEN (${plaintextGuard.sql})
                   AND EXISTS (SELECT 1 FROM users WHERE id = ?)
                 THEN 1 ELSE 0 END`,
          bindings: [...plaintextGuard.bindings, userId]
        }
      : { column: '', value: '', bindings: [] as readonly unknown[] };
    // Keep the pre-localization IDs in the atomic insert guard: a discard may
    // win while R2 stores this adoption's new account document. A browser
    // that localized them itself lists them alongside.
    const discardGuard = meshDiscardCommitGuard(
      adoptionSource ?? document,
      adoptionSourceArtifactIds
    );
    const boundName = sessionBoundValue(sessionGuard);
    const insertGuard = discardGuard.sql
      ? ` WHERE 1 = 1${discardGuard.sql}`
      : '';
    await this.assertAccountProjectCount(userId);
    await this.refreshAccountQuota(userId);
    // The row's edit time is the document's, not the insert's: a fresh document
    // carries "now" already, and an adopted one must keep its device edit time
    // or saving to the account reorders the shelf.
    const updatedAt = document.derived.updatedAt;
    const adoptionStatements = localProjectId
      ? [
          this.env
            .DB!.prepare(
              'INSERT INTO project_adoptions (user_id, local_project_id, cloud_project_id) VALUES (?, ?, ?)'
            )
            .bind(userId, localProjectId, document.projectId)
        ]
      : [];
    if (this.projectStorageBucket()) {
      const pending = plaintextGuard
        ? await this.plaintextUploadRecords(
            userId,
            document,
            sessionGuard
              ? {
                  sql: `(${plaintextGuard.sql}) AND (${sessionGuard.sql})`,
                  bindings: [
                    ...plaintextGuard.bindings,
                    ...sessionGuard.bindings
                  ]
                }
              : plaintextGuard
          )
        : null;
      let write: ProjectStorageWrite;
      try {
        write = await this.putProjectStorageObjects(document, {
          storage,
          ...(pending ? { beforePut: pending.record } : {})
        });
      } catch (error) {
        await pending?.discard();
        throw error;
      }
      const envelope = projectObjectEnvelope(document, write.objectId);
      captureInitialHead?.({
        documentJson: envelope,
        documentObjectId: write.objectId
      });
      try {
        const inserted = await this.env.DB!.batch([
          this.env
            .DB!.prepare(
              `INSERT INTO projects
               (id, user_id, name, document_json, document_object_id,
                document_version, document_bytes, updated_at, status, pinned,
                sort_order, last_revision_id, revision_count${format.column})
             ${insertGuard ? 'SELECT' : 'VALUES'} ${insertGuard ? '' : '('}?, ?, ${boundName.sql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${format.value}${insertGuard ? '' : ')'}${insertGuard}`
            )
            .bind(
              document.projectId,
              userId,
              ...boundName.bindings,
              document.name,
              envelope,
              write.objectId,
              document.version,
              persistedDocumentBytes(document),
              updatedAt,
              organization.status,
              organization.pinned ? 1 : 0,
              organization.sortOrder,
              document.revisions.at(-1)?.revisionId ?? null,
              document.revisions.length,
              ...format.bindings,
              ...discardGuard.bindings
            ),
          this.documentObjectInsert(document.projectId, write, 'committed'),
          ...this.projectAssetStatements(document.projectId, write),
          ...adoptionStatements,
          // Committed: its rows name the objects now (#2622).
          ...(pending?.settle() ?? [])
        ]);
        // At least one: D1 counts trigger writes too (the project's
        // instance, migration 0056), and a refused guard inserts nothing.
        if (
          discardGuard.bindings.length &&
          (inserted[0]?.meta?.changes ?? 0) < 1
        )
          throw new ArtifactStorageError(
            'An imported mesh payload was discarded.'
          );
      } catch (error) {
        const resolution = await this.reconcileProjectStorageWrite(
          document.projectId,
          userId,
          write
        );
        if (resolution.state !== 'committed') {
          await pending?.discard();
          if (resolution.state === 'unknown') {
            throw new ProjectObjectStorageError(
              'Cloud project save outcome could not be verified.'
            );
          }
          throw await this.insertRefusal(error, userId, sessionGuard);
        }
      }
      await this.ensureWrittenAssets(write);
      return {
        projectId: document.projectId,
        name: document.name,
        lastRevisionId: document.revisions.at(-1)?.revisionId,
        revisionCount: document.revisions.length,
        updatedAt,
        documentVersion: document.version,
        // The figure the row was just written with.
        documentBytes: persistedDocumentBytes(document),
        organization
      };
    }
    const documentJson = JSON.stringify(document);
    captureInitialHead?.({ documentJson, documentObjectId: null });
    try {
      const insert = this.env
        .DB!.prepare(
          `INSERT INTO projects (id, user_id, name, document_json, document_version, document_bytes, updated_at, status, pinned, sort_order${format.column}) ${insertGuard ? 'SELECT' : 'VALUES'} ${insertGuard ? '' : '('}?, ?, ${boundName.sql}, ?, ?, ?, ?, ?, ?, ?${format.value}${insertGuard ? '' : ')'}${insertGuard}`
        )
        .bind(
          document.projectId,
          userId,
          ...boundName.bindings,
          document.name,
          documentJson,
          document.version,
          persistedDocumentBytes(document),
          updatedAt,
          organization.status,
          organization.pinned ? 1 : 0,
          organization.sortOrder,
          ...format.bindings,
          ...discardGuard.bindings
        );
      if (adoptionStatements.length) {
        const inserted = await this.env.DB!.batch([
          insert,
          ...adoptionStatements
        ]);
        if (
          discardGuard.bindings.length &&
          (inserted[0]?.meta?.changes ?? 0) < 1
        )
          throw new ArtifactStorageError(
            'An imported mesh payload was discarded.'
          );
      } else {
        const inserted = await insert.run();
        if (discardGuard.bindings.length && (inserted.meta?.changes ?? 0) < 1)
          throw new ArtifactStorageError(
            'An imported mesh payload was discarded.'
          );
      }
    } catch (error) {
      throw await this.insertRefusal(error, userId, sessionGuard);
    }
    return {
      projectId: document.projectId,
      name: document.name,
      lastRevisionId: document.revisions.at(-1)?.revisionId,
      revisionCount: document.revisions.length,
      updatedAt,
      documentBytes: persistedDocumentBytes(document),
      organization
    };
  }

  /** A "(copy)" name that no other project of this owner already answers to. */
  private async copyNameFor(userId: UserId, name: string): Promise<string> {
    const rows = await this.env
      .DB!.prepare(`SELECT name FROM projects WHERE user_id = ?`)
      .bind(userId)
      .all<{ name: string }>();
    return duplicateProjectName(
      name,
      (rows.results ?? []).map((row) => row.name)
    );
  }

  /** Keeps statement sizes, bound parameters and object-deletion fanout small. */
  private async destroyProjectsInBatches(
    targets: DestroyTarget[],
    sessionGuard?: WriteSessionGuard,
    condition?: DestroyCondition
  ): Promise<string[]> {
    const destroyed: string[] = [];
    for (
      let start = 0;
      start < targets.length;
      start += PROJECT_DESTROY_BATCH_SIZE
    ) {
      destroyed.push(
        ...(await this.destroyProjects(
          targets.slice(start, start + PROJECT_DESTROY_BATCH_SIZE),
          sessionGuard,
          condition
        ))
      );
    }
    return destroyed;
  }

  /**
   * Irreversibly removes projects and their stored bytes. R2 objects are swept
   * first because deleting their index rows first could strand unreferenced
   * user data. Child rows are then removed explicitly so correctness does not
   * depend on D1 foreign-key enforcement being enabled on this connection.
   *
   * Every step is fenced on the generation of each project it set out to
   * destroy: the project's cleanup claim, by its `claimed_at`. A deletion
   * that stalls while another one finishes, after which a project is
   * created again under the same id, touches nothing of the new project:
   * its listings, its R2 key claims (migration 0050) and its final D1 batch
   * all hold only while that very claim does.
   *
   * Takes at most {@link PROJECT_DESTROY_BATCH_SIZE} ids; larger sets go
   * through {@link destroyProjectsInBatches}. Returns the ids it destroyed.
   */
  private async destroyProjects(
    targets: DestroyTarget[],
    /** The session a caller's own deletion was admitted under. */
    sessionGuard?: WriteSessionGuard,
    /** What must still hold of a project for it to be claimed. */
    condition?: DestroyCondition
  ): Promise<string[]> {
    if (targets.length === 0) {
      return [];
    }
    const instancesReady = await isProjectInstanceReady(this.env.DB);
    // Each target as [id, instance]: the instance (migration 0056) its
    // caller saw with its owner check or listing, or null for a caller that
    // already holds the project's cleanup claim.
    const requested = JSON.stringify(
      targets.map((target) => [
        target.id,
        instancesReady ? (target.instance ?? null) : null
      ])
    );
    const sameInstance = instancesReady
      ? `(json_extract(g.value, '$[1]') IS NULL
          OR COALESCE((SELECT i.instance_id FROM project_instances i
                       WHERE i.project_id = p.id), '')
             = json_extract(g.value, '$[1]'))`
      : '1';
    // The existing durable cleanup claim fences restoration and writers.
    // Shelf status alone is reversible while object cleanup is in flight.
    // Its `claimed_at` names the generation of the project being destroyed.
    // It is taken, and read back, only for the very instance requested: a
    // project created again under the id after another deletion finished is
    // never claimed here.
    // The claim commits the deletion, and only while the session that asked
    // for it is live: from here it runs to its end, and an attempt that
    // fails part way leaves the claim for the next one to finish under. Its
    // table (migration 0027) is one every project write already reads, so a
    // database still short of later migrations claims too.
    const session = writeSessionFence(sessionGuard);
    const claiming = await this.env
      .DB!.prepare(
        `INSERT OR IGNORE INTO project_copy_cleanup_claims (project_id, claimed_at)
         SELECT p.id, ? FROM json_each(?) g
         JOIN projects p ON p.id = json_extract(g.value, '$[0]')
         WHERE ${sameInstance}${condition ? ` AND ${condition.sql}` : ''}${session.sql}`
      )
      .bind(
        new Date().toISOString(),
        requested,
        ...(condition?.bindings ?? []),
        ...session.bindings
      )
      .run();
    // Nothing claimed anew: the session ended, the condition no longer holds,
    // or an earlier attempt already claimed these. Resuming that one still
    // needs a live session, but not the condition: its claim decided it.
    if (claiming.meta?.changes === 0)
      await this.refuseIfSessionEnded(sessionGuard);
    const claimed = await this.env
      .DB!.prepare(
        `SELECT c.project_id, c.claimed_at,
                ${
                  instancesReady
                    ? `COALESCE((SELECT i.instance_id FROM project_instances i
                                 WHERE i.project_id = p.id), '')`
                    : `''`
                } AS instance_id
         FROM json_each(?) g
         JOIN projects p ON p.id = json_extract(g.value, '$[0]')
         JOIN project_copy_cleanup_claims c ON c.project_id = p.id
         WHERE ${sameInstance}
         ORDER BY c.project_id`
      )
      .bind(requested)
      .all<{ project_id: string; claimed_at: string; instance_id: string }>();
    const generations = (claimed.results ?? []).map((row) => ({
      projectId: row.project_id,
      claimedAt: row.claimed_at,
      instance: row.instance_id
    }));
    const projectIds = generations.map((row) => row.projectId);
    if (projectIds.length === 0) return [];
    const generationOf = new Map(
      generations.map((row) => [row.projectId, row.claimedAt])
    );
    const instanceOf = new Map(
      generations.map((row) => [row.projectId, row.instance])
    );
    /** One project's generation, as a fence of one condition. */
    const generationFence = (projectId: string) => ({
      sql: `EXISTS (SELECT 1 FROM project_copy_cleanup_claims
            WHERE project_id = ? AND claimed_at = ?)`,
      binds: [projectId, generationOf.get(projectId)] as const
    });
    const stillCurrent = async (projectId: string) => {
      const fence = generationFence(projectId);
      return !!(await this.env
        .DB!.prepare(`SELECT 1 AS current WHERE ${fence.sql}`)
        .bind(...fence.binds)
        .first<{ current: number }>());
    };
    // The projects (of the generations being destroyed) a statement may
    // touch: `IN (…)` with a single JSON bind.
    const generationIds = JSON.stringify(
      generations.map((row) => [row.projectId, row.claimedAt])
    );
    const fencedIds = `(SELECT json_extract(g.value, '$[0]') FROM json_each(?) g
          WHERE EXISTS (
            SELECT 1 FROM project_copy_cleanup_claims c
            WHERE c.project_id = json_extract(g.value, '$[0]')
              AND c.claimed_at = json_extract(g.value, '$[1]')))`;
    // Collaboration rooms keep the latest document and bounded snapshot
    // history in Durable Object storage that no D1/R2 sweep reaches. Erase
    // them before anything else: a failure keeps every database row, so the
    // deletion stays visible and retryable, matching the R2 policy below.
    // Erasure is idempotent, so a retry (or the account-erasure coordinator
    // erasing the same room first) is harmless.
    if (this.env.PROJECT_ROOM) {
      for (const projectId of projectIds) {
        // A project recreated under this id has a room of its own.
        if (!(await stillCurrent(projectId))) continue;
        const response = await this.env.PROJECT_ROOM.getByName(projectId).fetch(
          new Request(
            `https://project-room.internal/?projectId=${encodeURIComponent(projectId)}`,
            {
              method: 'DELETE',
              headers: {
                'x-openzcad-internal-project-erasure': 'v1',
                // The room erases only while it serves this very instance
                // (migration 0056): a delayed erasure of this generation
                // leaves the room of a project created again untouched.
                ...(instanceOf.get(projectId)
                  ? {
                      'x-openzcad-project-instance': instanceOf.get(projectId)!
                    }
                  : {})
              }
            }
          )
        );
        if (!response.ok) {
          throw new Error(`Project room erasure failed for ${projectId}.`);
        }
      }
    }
    if (this.env.ARTIFACTS) {
      // Listed only while the generation holds: writers cannot open a
      // session on a project with a cleanup claim, so each listed session
      // belongs to the generation being destroyed.
      const uploads = await this.env
        .DB!.prepare(
          `SELECT id FROM upload_sessions WHERE project_id IN ${fencedIds}`
        )
        .bind(generationIds)
        .all<{ id: string }>();
      for (const row of uploads.results ?? []) {
        const upload = await this.loadUploadSession(row.id);
        if (upload && !(await this.cleanupUploadSession(upload))) {
          throw new ArtifactStorageError(
            `Upload cleanup could not be completed for ${row.id}.`
          );
        }
      }
    }
    const versionsReady = await isE2eeProjectVersionStorageReady(this.env.DB);
    const pendingReady = await isPendingObjectStorageReady(this.env.DB);
    const blobsReady = await isE2eeContentBlobStorageReady(this.env.DB);
    const projectBucket = this.projectStorageBucket();
    // Every key a project's rows name, claimed (migration 0050) under its
    // generation: rows of this project are its own, any other row keeps
    // its key alive, and while the claims hold no new row can name a key.
    // Keep the database rows when object deletion fails so the operation
    // is visible, retryable, and cannot strand unreferenced user data.
    const claims: ObjectKeyClaim[] = [];
    // The pending records (key, attempt) whose objects this deletion swept.
    const sweptPending: [string, string, number][] = [];
    try {
      for (const projectId of projectIds) {
        const keysOf = async (sql: string) =>
          (
            (
              await this.env
                .DB!.prepare(sql)
                .bind(projectId)
                .all<{ object_key: string }>()
            ).results ?? []
          ).map((row) => row.object_key);
        const artifactKeys = this.env.ARTIFACTS
          ? await keysOf(
              'SELECT object_key FROM artifacts WHERE project_id = ?'
            )
          : [];
        const storageKeys = projectBucket
          ? await keysOf(
              `SELECT object_key FROM project_document_objects WHERE project_id = ?1
               UNION
               SELECT object_key FROM project_storage_assets WHERE project_id = ?1`
            )
          : [];
        // Encrypted document versions (migration 0033): their R2 bodies.
        const bodyKeys = versionsReady
          ? await keysOf(
              `SELECT envelope_key AS object_key FROM e2ee_project_versions
               WHERE project_id = ? AND envelope_key IS NOT NULL`
            )
          : [];
        // Objects failed writes left pending (migration 0055), each record
        // kept by (key, attempt): the final batch removes only the records
        // this deletion swept. One a write admitted after this listing
        // names an object no delete here reaches, so it outlives the
        // project for the scheduled sweep.
        const pendingOf = async (bucket: PendingObjectBucket) => {
          if (!pendingReady) return [];
          const listed =
            (
              await this.env
                .DB!.prepare(
                  `SELECT object_key, attempt, created_at FROM r2_pending_objects
                   WHERE project_id = ? AND bucket = ?`
                )
                .bind(projectId, bucket)
                .all<{
                  object_key: string;
                  attempt: string;
                  created_at: number;
                }>()
            ).results ?? [];
          for (const row of listed) {
            sweptPending.push([row.object_key, row.attempt, row.created_at]);
          }
          return listed.map((row) => row.object_key);
        };
        bodyKeys.push(...(await pendingOf('project-storage')));
        if (bodyKeys.length && !projectBucket) {
          throw new ProjectObjectStorageError(
            'Encrypted project storage is unavailable.'
          );
        }
        // Encrypted content blobs (migration 0034): their objects.
        const blobKeys = blobsReady
          ? await keysOf(
              'SELECT object_key FROM e2ee_content_blobs WHERE project_id = ?'
            )
          : [];
        blobKeys.push(...(await pendingOf('artifacts')));
        if (blobKeys.length && !this.env.ARTIFACTS) {
          throw new ArtifactStorageError(
            'Encrypted project storage is unavailable.'
          );
        }
        const claim = await claimObjectKeysForDelete(
          this.env.DB!,
          [...artifactKeys, ...blobKeys, ...storageKeys, ...bodyKeys],
          { projects: [projectId] },
          generationFence(projectId)
        );
        claims.push(claim);
        const outcomes = await Promise.all([
          this.env.ARTIFACTS
            ? claim.deleteObjects(this.env.ARTIFACTS, [
                ...artifactKeys,
                ...blobKeys
              ])
            : null,
          projectBucket
            ? claim.deleteObjects(projectBucket, [...storageKeys, ...bodyKeys])
            : null
        ]);
        for (const outcome of outcomes) {
          if (outcome) assertClaimedDeleteComplete(claim, outcome);
        }
      }
      // Encrypted projects' MLS group rows (migration 0032), only once the
      // tables exist: no statement may name a table the database lacks.
      const groupTables = (await isE2eeProjectGroupStorageReady(this.env.DB))
        ? E2EE_PROJECT_GROUP_TABLES.map(
            (table) => `DELETE FROM ${table} WHERE project_id IN`
          )
        : [];
      if (versionsReady) {
        groupTables.unshift(
          ...E2EE_PROJECT_VERSION_TABLES.map(
            (table) => `DELETE FROM ${table} WHERE project_id IN`
          )
        );
      }
      // Solo group resets (migration 0036), only once the table exists.
      if (await isE2eeDeviceRemovalStorageReady(this.env.DB)) {
        groupTables.push('DELETE FROM e2ee_group_resets WHERE project_id IN');
      }
      // Migration state (migration 0042), only once the table exists. It
      // goes last: since migration 0043 a decrypting project's staged files
      // are exempt from artifact usage while its row says so, so their rows
      // must go while it still does.
      const migrationTables = (await isE2eeProjectMigrationStorageReady(
        this.env.DB
      ))
        ? ['DELETE FROM e2ee_project_migrations WHERE project_id IN']
        : [];
      // Encrypted content blobs: their rows go references first, through
      // the claim migration 0034 requires of every committed blob, before
      // the project row their accounting trigger reads.
      if (blobsReady) {
        groupTables.unshift(
          'DELETE FROM e2ee_version_blobs WHERE project_id IN',
          `UPDATE e2ee_content_blobs SET state = 'deleting'
           WHERE state = 'committed' AND project_id IN`,
          'DELETE FROM e2ee_content_blobs WHERE project_id IN'
        );
      }
      // Assistant consents on encrypted projects (migration 0041).
      if (await isE2eeAssistantConsentStorageReady(this.env.DB)) {
        groupTables.push(
          'DELETE FROM e2ee_assistant_consents WHERE project_id IN'
        );
      }
      // Live local agent consents (migration 0086).
      if (await isE2eeLiveAgentConsentStorageReady(this.env.DB)) {
        groupTables.push(
          'DELETE FROM e2ee_live_agent_consents WHERE project_id IN'
        );
      }
      // Stored MLS proposals (migration 0039).
      if (await isE2eeMlsProposalStorageReady(this.env.DB)) {
        groupTables.push('DELETE FROM e2ee_mls_proposals WHERE project_id IN');
      }
      // Encrypted share links (migration 0040): their R2 snapshot bodies
      // first, kept like every other object above so a failed delete stays
      // retryable, then the rows, children first. Snapshot keys carry a
      // per-write nonce: listed while the generation holds, they can only
      // be that generation's.
      if (await isE2eeShareLinkStorageReady(this.env.DB)) {
        const snapshots = await this.env
          .DB!.prepare(
            `SELECT envelope_key FROM e2ee_share_snapshots
             WHERE project_id IN ${fencedIds} AND envelope_key IS NOT NULL`
          )
          .bind(generationIds)
          .all<{ envelope_key: string }>();
        const bucket = projectBucket;
        if ((snapshots.results ?? []).length && !bucket) {
          throw new ProjectObjectStorageError(
            'Encrypted project storage is unavailable.'
          );
        }
        await Promise.all(
          (snapshots.results ?? []).map((row) =>
            bucket!.delete(row.envelope_key)
          )
        );
        if (bucket) {
          for (const projectId of projectIds) {
            const prefix = e2eeShareSnapshotPrefix(projectId);
            // Restart each page after deletion: a storage cursor can
            // otherwise skip keys when the preceding page has just
            // disappeared. Bound one request's work; keep D1 rows on
            // failure so a retry continues.
            let complete = false;
            for (let page = 0; page < 10; page += 1) {
              const listed = await bucket.list({ prefix, limit: 1000 });
              const keys = listed.objects.map((object) => object.key);
              if (keys.some((key) => !key.startsWith(prefix))) {
                throw new ProjectObjectStorageError(
                  'Snapshot storage returned an invalid prefix.'
                );
              }
              // Listed while the generation still held: no project created
              // again under this id can have written any of them yet.
              if (!(await stillCurrent(projectId))) {
                complete = true;
                break;
              }
              if (keys.length) await bucket.delete(keys);
              if (!listed.truncated) {
                complete = true;
                break;
              }
            }
            if (!complete) {
              throw new ProjectObjectStorageError(
                'Snapshot cleanup must be retried.'
              );
            }
          }
        }
        groupTables.unshift(
          ...E2EE_SHARE_LINK_TABLES.map(
            (table) => `DELETE FROM ${table} WHERE project_id IN`
          )
        );
      }
      // Encrypted invitations, KeyPackages and Welcomes (migration 0038).
      if (await isE2eeInvitationStorageReady(this.env.DB)) {
        groupTables.push(
          ...E2EE_INVITATION_TABLES.map(
            (table) => `DELETE FROM ${table} WHERE project_id IN`
          )
        );
      }
      // The child rows declare ON DELETE CASCADE, but foreign-key enforcement
      // is a per-connection pragma; deleting them explicitly means a purge
      // cannot leave orphaned revisions behind if it is ever off. Every
      // statement is fenced on the generations being destroyed, and their
      // cleanup claims go last, so the fence holds to the end of the batch.
      const fenced = (statement: string) =>
        this.env.DB!.prepare(`${statement} ${fencedIds}`).bind(generationIds);
      await this.env.DB!.batch([
        ...[
          ...groupTables,
          'DELETE FROM project_access_events WHERE project_id IN',
          'DELETE FROM project_share_links WHERE project_id IN',
          'DELETE FROM project_invitations WHERE project_id IN',
          'DELETE FROM project_members WHERE project_id IN',
          'DELETE FROM upload_sessions WHERE project_id IN',
          'DELETE FROM project_copy_source_archives WHERE project_id IN',
          'DELETE FROM artifacts WHERE project_id IN',
          'DELETE FROM artifact_mesh_discards WHERE project_id IN',
          'DELETE FROM project_measurements WHERE project_id IN',
          'DELETE FROM project_workspace_sessions WHERE project_id IN',
          'DELETE FROM revisions WHERE project_id IN',
          'DELETE FROM project_document_objects WHERE project_id IN',
          'DELETE FROM project_storage_assets WHERE project_id IN',
          'DELETE FROM project_adoptions WHERE cloud_project_id IN',
          ...migrationTables
        ].map(fenced),
        // Only the swept records: aged ones go, and ones a write may still
        // be putting stay, detached, for the scheduled sweep.
        ...(pendingReady && sweptPending.length
          ? settlePendingRecords(this.env.DB!, sweptPending, {
              sql: `project_id IN ${fencedIds}`,
              binds: [generationIds]
            })
          : []),
        fenced('DELETE FROM projects WHERE id IN'),
        fenced('DELETE FROM project_copy_cleanup_claims WHERE project_id IN')
      ]);
    } finally {
      for (const claim of claims) await claim.release();
    }
    return projectIds;
  }

  private async assertProjectOwner(
    userId: UserId,
    projectId: string
  ): Promise<void> {
    await this.requireProjectOwner(userId, projectId);
  }

  private async resolveProjectAccess(
    userId: UserId,
    projectId: string
  ): Promise<{ access: ProjectAccess; documentVersion: number }> {
    if (!isCloudflareFeatureEnabled(this.env, 'PROJECT_SHARING_ENABLED')) {
      const format = await this.storageFormatColumn('');
      const row = await this.env
        .DB!.prepare(
          `SELECT user_id AS owner_user_id, document_version${format}
           FROM projects
           WHERE id = ? AND user_id = ?`
        )
        .bind(projectId, userId)
        .first<{
          owner_user_id: UserId;
          document_version: number;
          storage_format?: number | null;
        }>();
      if (!row) {
        throw new ProjectNotFoundError(projectId);
      }
      return {
        access: {
          projectId,
          ownerUserId: row.owner_user_id,
          role: 'owner',
          ...storageFormatOf(row)
        },
        documentVersion: row.document_version
      };
    }
    const row = await this.env
      .DB!.prepare(
        `SELECT p.user_id AS owner_user_id, p.document_version${await this.storageFormatColumn('p.')},
                CASE
                  WHEN p.user_id = ? THEN 'owner'
                  WHEN p.status = 'deleted' THEN NULL
                  WHEN COALESCE(
                    CASE WHEN json_valid(owner_settings.settings_json)
                      THEN json_extract(
                        owner_settings.settings_json,
                        '$.collaboration.enabled'
                      )
                    END,
                    1
                  ) = 1 AND pm.role = 'editor' THEN 'editor'
                  WHEN COALESCE(
                    CASE WHEN json_valid(owner_settings.settings_json)
                      THEN json_extract(
                        owner_settings.settings_json,
                        '$.collaboration.enabled'
                      )
                    END,
                    1
                  ) = 1 AND pm.role = 'viewer' THEN 'viewer'
                  ELSE NULL
                END AS resolved_role
         FROM projects p
         LEFT JOIN project_members pm
           ON pm.project_id = p.id AND pm.user_id = ?
         LEFT JOIN user_settings owner_settings
           ON owner_settings.user_id = p.user_id
         WHERE p.id = ?`
      )
      .bind(userId, userId, projectId)
      .first<{
        owner_user_id: UserId;
        document_version: number;
        resolved_role: ProjectAccess['role'] | null;
        storage_format?: number | null;
      }>();
    if (!row?.resolved_role) {
      throw new ProjectNotFoundError(projectId);
    }
    return {
      access: {
        projectId,
        ownerUserId: row.owner_user_id,
        role: row.resolved_role,
        ...storageFormatOf(row)
      },
      documentVersion: row.document_version
    };
  }

  async purgeExpiredUploadSessions(): Promise<number> {
    return this.purgeExpiredUploadSessionsForOwner();
  }

  private async purgeExpiredUploadSessionsForOwner(
    ownerUserId?: UserId
  ): Promise<number> {
    if (!this.env.DB) {
      return getInMemoryPersistence().purgeExpiredUploadSessions();
    }
    if (!this.env.ARTIFACTS) {
      return 0;
    }
    // Revoked grants cannot advance. Use the same R2-first cleanup as
    // expiry, so reservation accounting survives a partial cleanup.
    const revoked = (await isUploadSessionAdmissionReady(this.env.DB))
      ? ` OR NOT (${UPLOAD_GRANT_LIVE_SQL})`
      : '';
    const expired = await this.env.DB.prepare(
      `SELECT id FROM upload_sessions
       WHERE (expires_at < ? OR EXISTS (
         SELECT 1 FROM artifact_mesh_discards WHERE artifact_id = upload_sessions.artifact_id
       ) OR EXISTS (
         SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = upload_sessions.project_id
       )${revoked})${ownerUserId === undefined ? '' : ' AND owner_user_id = ?'}
       ORDER BY expires_at LIMIT ${ownerUserId === undefined ? 100 : MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS}`
    )
      .bind(
        ...(ownerUserId === undefined ? [nowIso()] : [nowIso(), ownerUserId])
      )
      .all<{ id: string }>();
    const rows = expired.results ?? [];
    if (rows.length === 0) {
      return 0;
    }
    if (ownerUserId !== undefined) {
      // Bound request work to one account and reconcile each storage write
      // before beginning another. Failed cleanup retains its indexed session.
      let count = 0;
      for (const row of rows) {
        try {
          const upload = await this.loadUploadSession(row.id);
          if (upload && (await this.cleanupUploadSession(upload))) count += 1;
        } catch {
          // The scheduled sweeper can retry incomplete cleanup.
        }
      }
      return count;
    }
    const cleanups = await Promise.allSettled(
      rows.map(async (row) => {
        const upload = await this.loadUploadSession(row.id);
        return upload ? this.cleanupUploadSession(upload) : false;
      })
    );
    return cleanups.filter(
      (cleanup) => cleanup.status === 'fulfilled' && cleanup.value
    ).length;
  }
}

function isUploadReservationState(
  value: string
): value is UploadReservationState {
  return [
    'legacy',
    'open',
    'uploading',
    'completing',
    'completed',
    'aborting'
  ].includes(value);
}

function parseStoredUploadMetadata(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new ArtifactStorageError('Upload metadata is malformed.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.hasOwn(parsed, MULTIPART_UPLOAD_METADATA_KEY)
  ) {
    throw new ArtifactStorageError('Upload metadata is malformed.');
  }
  return parsed as Record<string, unknown>;
}

function assertMultipartCompletionParts(
  stored: DurableUploadPart[],
  request: CompleteMultipartUploadRequest,
  reservedBytes: number
): void {
  if (
    request.parts.length < 1 ||
    request.parts.length > MAX_ARTIFACT_UPLOAD_PARTS ||
    stored.length !== request.parts.length
  ) {
    throw new ArtifactStorageError('Multipart part list is incomplete.');
  }
  const requested = new Map(
    request.parts.map((part) => [part.partNumber, part.etag])
  );
  let total = 0;
  for (const part of stored) {
    if (
      !Number.isInteger(part.partNumber) ||
      part.partNumber < 1 ||
      part.partNumber > MAX_ARTIFACT_UPLOAD_PARTS ||
      !Number.isSafeInteger(part.bytes) ||
      part.bytes < 1 ||
      part.bytes > MAX_ARTIFACT_PART_BYTES ||
      !part.etag ||
      requested.get(part.partNumber) !== part.etag
    ) {
      throw new ArtifactStorageError('Multipart part is missing or stale.');
    }
    total += part.bytes;
  }
  if (
    requested.size !== stored.length ||
    total !== reservedBytes ||
    total > MAX_ARTIFACT_UPLOAD_BYTES
  ) {
    throw new ArtifactStorageError(
      'Multipart reservation does not match its parts.'
    );
  }
}

/**
 * Pre-0017 session-metadata key. The migration extracts it into a typed column
 * and new Workers refuse it in user metadata.
 */
const MULTIPART_UPLOAD_METADATA_KEY = '__openzcadMultipartUploadId';
/** Prevents a concurrent retry from stealing completion from a live Worker. */
const MULTIPART_COMPLETION_LEASE_MS = 60_000;

function projectQuotaError(
  error: unknown,
  limits?: { projectLimit: number; storageLimitBytes: number }
): unknown {
  const message = error instanceof Error ? error.message : String(error);
  // Migration 0050: a source asset's stored bytes are being removed.
  if (message.includes('r2_key_deleting')) {
    return new ProjectObjectStorageError(
      'A stored file of this project is still being removed. Try again in a moment.'
    );
  }
  // Decision D2, enforced by 0031's trigger inside the insert itself.
  if (message.includes('ENCRYPTED_PROJECTS_REQUIRED')) {
    return new EncryptedProjectsRequiredError();
  }
  // Migration 0055: the write's pending records were reclaimed by the
  // sweep before its batch (#2622): nothing committed, a retry uploads anew.
  if (message.includes('r2_object_not_pending')) {
    return new ProjectStorageCleanupPendingError();
  }
  // #2618: the insert's plaintext guard failed, so it wrote storage format
  // 0, which no other write does (`insertProject`).
  if (/CHECK constraint failed:[^\n]*storage_format/.test(message)) {
    return new PqEncryptionRequiredError();
  }
  if (message.includes('project_account_count_quota')) {
    return new ProjectQuotaError(
      'count',
      limits?.projectLimit ?? MAX_ACCOUNT_PROJECTS
    );
  }
  if (
    message.includes('project_account_storage_quota') ||
    message.includes('project_account_document_quota')
  ) {
    return new ProjectQuotaError(
      'storage',
      limits?.storageLimitBytes ?? MAX_ACCOUNT_STORAGE_BYTES
    );
  }
  return error;
}

function revisionSaveError(
  error: unknown,
  limits?: { projectLimit: number; storageLimitBytes: number }
): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('revision_project_collision')) {
    return new RevisionIdCollisionError();
  }
  return projectQuotaError(error, limits);
}

function artifactAccountingError(
  error: unknown,
  limitBytes = MAX_ACCOUNT_STORAGE_BYTES
): Error {
  const message = error instanceof Error ? error.message : String(error);
  // Migration 0050: a cleanup is removing this key's stored bytes.
  if (message.includes('r2_key_deleting')) {
    return new ArtifactStorageError(
      'This file is still being removed. Try again in a moment.'
    );
  }
  if (
    message.includes('artifact_account_quota') ||
    message.includes('artifact_reserved_byte_limit')
  ) {
    return new ArtifactQuotaError(limitBytes);
  }
  if (message.includes('artifact_upload_collaborator_limit')) {
    return new ArtifactStorageError(
      'Too many active collaborator uploads. Finish an upload or try again later.'
    );
  }
  if (message.includes('artifact_upload_session_limit')) {
    return new ArtifactStorageError(
      `The account cannot hold more than ${MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS} active upload sessions.`
    );
  }
  if (message.includes('artifact_upload_part_limit')) {
    return new ArtifactStorageError(
      `Multipart uploads cannot exceed ${MAX_ARTIFACT_UPLOAD_PARTS} parts.`
    );
  }
  if (message.includes('artifact_upload_byte_limit')) {
    return new ArtifactStorageError(
      `Multipart uploads cannot exceed ${MAX_ARTIFACT_UPLOAD_BYTES} bytes.`
    );
  }
  if (
    message.includes('artifact_') &&
    (message.includes('invalid') ||
      message.includes('required') ||
      message.includes('not_uploading') ||
      message.includes('not_released'))
  ) {
    return new ArtifactStorageError('Artifact upload accounting was refused.');
  }
  return error instanceof Error ? error : new Error(message);
}

function isMissingMultipartUploadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as Record<string, unknown>;
  if (record.status === 404 || record.statusCode === 404) return true;
  if (
    record.code === 'NoSuchUpload' ||
    record.name === 'NoSuchUpload' ||
    record.name === 'R2NoSuchUpload'
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : '';
  return /NoSuchUpload|multipart upload (?:was )?not found/i.test(message);
}

async function abortR2Multipart(
  bucket: R2Bucket,
  objectKey: string,
  uploadId: string
): Promise<void> {
  try {
    await bucket.resumeMultipartUpload(objectKey, uploadId).abort();
  } catch (error) {
    if (!isMissingMultipartUploadError(error)) throw error;
  }
}

function createUploadSessionRecord(
  request: CreateUploadSessionRequest
): UploadSessionRecord {
  const session: UploadSessionRecord = {
    uploadSessionId: toUploadSessionId(`upload_${crypto.randomUUID()}`),
    artifactId: toArtifactId(`artifact_${crypto.randomUUID()}`),
    projectId: request.projectId,
    objectKey: `${request.projectId}/uploads/${crypto.randomUUID()}-${sanitizeFileName(request.fileName)}`,
    fileName: request.fileName,
    contentType: request.contentType,
    kind: request.kind,
    metadata: request.metadata ?? {},
    expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS).toISOString()
  };
  session.uploadUrl = `/api/uploads/${session.uploadSessionId}/content`;
  return session;
}

/**
 * Applies the copied-source rehoming a browser-split write's hydrated
 * document gets to its storage projection too. Rehoming rewrites only
 * `artifactId` values, never a payload or its reference, so the projection
 * still hydrates to the document the account stores.
 */
function reconciledClientStorage(
  storage: ClientProjectStorage | undefined,
  archives: readonly CopiedImportArchive[]
): ClientProjectStorage | undefined {
  if (!storage) return undefined;
  const document = reconcileCopiedImportSources(
    storage.document as unknown as ProjectDocument,
    archives
  ) as unknown as Record<string, unknown>;
  return document === storage.document ? storage : { ...storage, document };
}

/** Small, non-document fallback kept in the legacy NOT NULL D1 column. */
function projectObjectEnvelope(
  document: ProjectDocument,
  objectId: string
): string {
  return JSON.stringify({
    format: 'openzcad-project-pointer',
    version: 1,
    projectId: document.projectId,
    documentVersion: document.version,
    objectId
  });
}

/**
 * Columns every project summary is built from. Kept in one place so the list
 * and single-row reads cannot drift apart and hand `summaryFromRow` a shape it
 * does not expect.
 */
function projectSummaryColumns(format: string): string {
  return `SELECT id, name, updated_at, document_json, document_version, last_revision_id, revision_count, document_bytes, status, pinned, sort_order, deleted_at, archived_at${format}, (SELECT a.id FROM artifacts a WHERE a.project_id = projects.id AND a.kind = 'thumbnail' ORDER BY a.created_at DESC LIMIT 1) AS thumbnail_artifact_id`;
}

interface ProjectRow {
  id: string;
  name: string;
  updated_at: string;
  document_json: string;
  document_version?: number | null;
  last_revision_id?: string | null;
  revision_count?: number | null;
  /**
   * The head document's bytes (migration 0010). Zero on a row written before
   * that accounting, and on an encrypted row, whose head is an envelope.
   */
  document_bytes?: number | null;
  status: string | null;
  pinned: number | null;
  sort_order: number | null;
  deleted_at: string | null;
  archived_at: string | null;
  thumbnail_artifact_id?: string | null;
  /** Absent only from rows read through an older column list. */
  storage_format?: number | null;
}

interface RevisionRow {
  id: string;
  reason: string;
  created_at: string;
  /** Null on rows written before migration 0009 added authorship. */
  author_user_id: string | null;
  /** Null on rows written before migration 0010 added byte accounting. */
  document_bytes: number | null;
}

interface ProjectDocumentObjectRow {
  object_key: string;
  checksum_sha256: string;
  logical_bytes: number;
  content_encoding: string;
}

interface ProjectStorageWrite {
  objectId: string;
  objectKey: string;
  createdAt: string;
  prepared: PreparedProjectStorageSnapshot;
  missingAssets: ProjectStorageAssetObject[];
  /** The head this write releases, credited at its admission (0049). */
  supersedesObjectId: string | null;
  /** Whether its asset rows name its object (migration 0049). */
  linksAssets: boolean;
}

interface ProjectStorageWriteResolutionRow {
  current_document_object_id: string | null;
  current_document_version: number | null;
  object_state: 'pending' | 'committed' | null;
  project_references: number;
  revision_references: number;
}

type ProjectStorageWriteResolution =
  | { state: 'committed' }
  | { state: 'uncommitted'; currentVersion: number | null }
  | { state: 'superseded'; currentVersion: number | null }
  | { state: 'unknown' };

function organizationFromRow(row: ProjectRow): ProjectOrganization {
  const status = PROJECT_STATUSES.includes(row.status as ProjectStatus)
    ? (row.status as ProjectStatus)
    : 'active';
  return {
    status,
    pinned: row.pinned === 1,
    sortOrder: row.sort_order ?? 0,
    ...(status === 'deleted' && row.deleted_at
      ? { deletedAt: row.deleted_at }
      : {}),
    ...(status === 'archived' && row.archived_at
      ? { archivedAt: row.archived_at }
      : {})
  };
}

/**
 * The storage format to carry on a resolved access or summary. Plaintext is
 * left implicit; anything else (2, or a value this build does not know) is
 * carried as stored so every guard refuses it.
 */
function storageFormatOf(row: { storage_format?: number | null }): {
  storageFormat?: number;
} {
  return isPlaintextStorageFormat(row.storage_format)
    ? {}
    : { storageFormat: Number(row.storage_format) };
}

/**
 * The listing of a project this build cannot read (ADR-024 Phase 4). Built
 * from row columns only: an encrypted project's document_json is never
 * parsed, its stored name is not a name, and its thumbnail is not an image
 * an older browser can show.
 */
function encryptedSummaryFromRow(row: ProjectRow): ProjectSummary | null {
  // Any format this build cannot read is listed locked, never dropped, so a
  // later format still shows up (as "update to open") and can be deleted.
  if (isPlaintextStorageFormat(row.storage_format)) return null;
  return {
    projectId: toProjectId(row.id),
    name: ENCRYPTED_PROJECT_PLACEHOLDER_NAME,
    ...(row.last_revision_id
      ? { lastRevisionId: toRevisionId(row.last_revision_id) }
      : {}),
    revisionCount:
      typeof row.revision_count === 'number' ? row.revision_count : 0,
    updatedAt: row.updated_at,
    ...(typeof row.document_version === 'number'
      ? { documentVersion: row.document_version }
      : {}),
    organization: organizationFromRow(row),
    storageFormat: Number(row.storage_format)
  };
}

/** Shown on the shelf for a project whose real name is encrypted. */
export const ENCRYPTED_PROJECT_PLACEHOLDER_NAME = 'Encrypted project';

/**
 * The listing's size for a plaintext row. A zero is the column's default on a
 * row nothing has measured, not a size, so it is left out rather than shown.
 */
function documentBytesOf(row: ProjectRow): { documentBytes?: number } {
  return typeof row.document_bytes === 'number' && row.document_bytes > 0
    ? { documentBytes: row.document_bytes }
    : {};
}

/** Null when the stored document is unreadable, so the caller can skip it. */
function summaryFromRow(row: ProjectRow): ProjectSummary | null {
  if (!isPlaintextStorageFormat(row.storage_format)) {
    // Never fall through to parsing: an unknown format is skipped like a
    // corrupt row rather than read as plaintext.
    return encryptedSummaryFromRow(row);
  }
  if (
    typeof row.document_version === 'number' &&
    typeof row.revision_count === 'number'
  ) {
    return {
      projectId: toProjectId(row.id),
      name: row.name,
      ...(row.last_revision_id
        ? { lastRevisionId: toRevisionId(row.last_revision_id) }
        : {}),
      ...(row.thumbnail_artifact_id
        ? { thumbnailArtifactId: toArtifactId(row.thumbnail_artifact_id) }
        : {}),
      revisionCount: row.revision_count,
      updatedAt: row.updated_at,
      documentVersion: row.document_version,
      ...documentBytesOf(row),
      organization: organizationFromRow(row)
    };
  }
  try {
    const document = normalizeDocument(
      JSON.parse(row.document_json) as ProjectDocument
    );
    return {
      projectId: document.projectId,
      name: row.name,
      lastRevisionId: document.revisions.at(-1)?.revisionId,
      ...(row.thumbnail_artifact_id
        ? { thumbnailArtifactId: toArtifactId(row.thumbnail_artifact_id) }
        : {}),
      revisionCount: document.revisions.length,
      updatedAt: row.updated_at,
      // Read from the document rather than the row's `document_version` so the
      // number always describes the blob this summary was built from, even if
      // the two ever disagree.
      documentVersion: document.version,
      ...documentBytesOf(row),
      organization: organizationFromRow(row)
    };
  } catch {
    return null;
  }
}

interface ArtifactRow {
  id: string;
  project_id: string;
  kind: ArtifactRecord['kind'];
  name: string;
  object_key: string;
  content_type: string;
  bytes: number | null;
  metadata_json: string;
  created_at: string;
}

interface ProjectInvitationRow {
  id: string;
  project_id: string;
  email: string;
  role: ProjectMemberRole;
  created_at: number;
  expires_at: number;
}

interface ProjectShareLinkRow {
  id: string;
  project_id: string;
  mode: ProjectShareLinkMode;
  created_at: number;
  label: string | null;
  allow_comments?: number;
  history?: number;
  frozen_at?: number | null;
}

function shareLinkFromRow(row: ProjectShareLinkRow): ProjectShareLinkSummary {
  return {
    shareLinkId: row.id,
    projectId: row.project_id,
    mode: row.mode,
    createdAt: row.created_at,
    revokedAt: null,
    label: row.label ?? null,
    ...(row.allow_comments === 1 ? { comments: true } : {}),
    ...(row.history === 0
      ? { history: false as const, frozenAt: row.frozen_at ?? row.created_at }
      : {})
  };
}

interface SharedProjectAssetRow {
  id: string;
  project_id: string;
  kind: 'step-source' | 'mesh-payload';
  object_key: string;
  checksum_sha256: string;
  logical_bytes: number;
  content_encoding: string;
}

function invitationFromRow(
  row: ProjectInvitationRow
): ProjectInvitationSummary {
  return {
    invitationId: row.id,
    projectId: row.project_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}

function artifactFromRow(row: ArtifactRow): ArtifactRecord {
  return {
    artifactId: row.id as ArtifactRecord['artifactId'],
    projectId: row.project_id as ArtifactRecord['projectId'],
    kind: row.kind,
    name: row.name,
    objectKey: row.object_key,
    contentType: row.content_type,
    ...(row.bytes === null ? {} : { bytes: row.bytes }),
    createdAt: row.created_at,
    metadata: JSON.parse(row.metadata_json) as ArtifactRecord['metadata']
  };
}

// Cache one service per env object (envs are stable per isolate) so schema
// setup memoization survives across requests without pinning a stale env.
const servicesByEnv = new WeakMap<CloudflareEnv, PersistenceService>();

export function createPersistenceService(
  env: CloudflareEnv
): PersistenceService {
  if (!env.DB) {
    return getInMemoryPersistence();
  }

  let service = servicesByEnv.get(env);
  if (!service) {
    service = new D1R2PersistenceService(env);
    servicesByEnv.set(env, service);
  }
  return service;
}

/** Keys under which one room's state lives; see {@link RoomMeta}. */
const ROOM_META_KEY = 'room:meta';
const ROOM_LATEST_KEY = 'room:latest';
const ROOM_HISTORY_PREFIX = 'room:history:';
const ROOM_EDIT_LEASE_KEY = 'room:edit-lease';
const ROOM_SOCKET_TICKETS_KEY = 'room:socket-tickets';
const ROOM_SOURCE_ARCHIVES_KEY = 'room:source-archives';
/** Pre-split layout: the whole room under one value. Migrated away on load. */
const LEGACY_ROOM_STATE_KEY = 'room-state';
const ROOM_STORAGE_SCHEMA = 1;
const MAX_ROOM_HISTORY = 20;
/**
 * The room-wide ceiling on pending socket tickets. Tickets are partitioned
 * by the identity they were issued to: one identity's requests only ever
 * replace that identity's own oldest tickets
 * ({@link MAX_PENDING_SOCKET_TICKETS_PER_USER}), never another member's,
 * and a room full of other identities' tickets refuses the issue (429)
 * rather than evicting one.
 */
const MAX_PENDING_SOCKET_TICKETS = 32;
/** Pending tickets one identity holds in a room (tabs, retries). */
const MAX_PENDING_SOCKET_TICKETS_PER_USER = 4;
const SOCKET_TICKET_TTL_MS = 30_000;
/**
 * How long an open socket's session stays trusted before the room asks the
 * database again (on the socket's next inbound frame, or before the next
 * update fans out to it). A session that ends is cut off within this long
 * of its next use; a busy room costs at most one liveness read per session
 * per interval.
 */
const SOCKET_SESSION_RECHECK_MS = 20_000;
// A normal control frame has only ids and a status. Large frames are
// reserved for document writers and retain the existing document limit.
const MAX_ROOM_CONTROL_CHARS = 4_096;
const MAX_ROOM_DOCUMENT_CHARS = 950_000;
const MAX_ROOM_ACTOR_FRAME_BYTES = 6 * 1024 * 1024;
const ROOM_FRAME_TYPES = new Set([
  'hello',
  'document',
  'e2ee-document',
  'presence',
  'lease-acquire',
  'lease-renew',
  'lease-release'
]);

/**
 * Inspect only the top-level type of a size-bounded frame. Skip strings and
 * nested values in place so a document may precede its type without parsing
 * the document just to decide whether it is admissible.
 */
function largeRoomFrameType(raw: string): unknown {
  const value = /\s*:\s*("(?:[^"\\]|\\.){1,78}")/y;
  let depth = 0;
  let readKey = false;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === '"') {
      const start = index;
      while (++index < raw.length) {
        if (raw[index] === '\\') index++;
        else if (raw[index] === '"') break;
      }
      if (index >= raw.length) return undefined;
      if (depth !== 1 || !readKey) continue;
      readKey = false;
      // A four-character key needs at most 24 characters when escaped.
      if (index - start > 25) continue;
      const key = raw.slice(start, index + 1);
      try {
        if (
          key !== '"type"' &&
          (!key.includes('\\') || JSON.parse(key) !== 'type')
        )
          continue;
        value.lastIndex = index + 1;
        const tag = value.exec(raw)?.[1];
        return tag === undefined ? undefined : (JSON.parse(tag) as unknown);
      } catch {
        return undefined;
      }
    } else if (char === '{' || char === '[') {
      depth++;
      if (depth === 1) {
        if (char !== '{') return undefined;
        readKey = true;
      }
    } else if (char === '}' || char === ']') {
      if (--depth <= 0) return undefined;
    } else if (char === ',' && depth === 1) {
      readKey = true;
    }
  }
  return undefined;
}

/** Sessions whose last live verdict the room remembers, at most. */
const MAX_SOCKET_SESSION_VERDICTS = 256;

/**
 * Each room document occupies one SQLite-backed Durable Object value, so the
 * room uses {@link MAX_PERSISTED_DOCUMENT_BYTES} to stay below the 2 MiB value
 * limit. It refuses larger documents before changing in-memory state so it
 * never serves a state that would be lost on eviction.
 */

/**
 * Structural limits applied to client JSON before it reaches `normalizeDocument`,
 * which recurses without a depth guard.
 */

/** Largest HTTP snapshot body accepted, sized to fit one storable document. */
const MAX_SNAPSHOT_PAYLOAD_BYTES = 1_600_000;
/**
 * How long a renewal may go without reaching storage. Clients renew every
 * {@link PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS} (25 s); the room writes a
 * renewal only when its last stored renewal is at least this old (or the
 * lease set changed). With 25 s renewals the one 25 s after a write is
 * skipped and the one 50 s after it is written, so a held lease costs about
 * one storage write per 50 s. A renewal that arrives 5 s or more late is
 * written early, which costs a write and never shortens the lease. A gap of
 * 25 s or less would write every renewal (one per 25 s, twice the writes);
 * a longer one keeps one write per 50 s up to a 50 s gap but lengthens the
 * time a departed holder's lease can outlive its acknowledged expiry after
 * eviction (see `restoreEditLease`), so 30 s stays. The in-memory lease,
 * and every `lease-granted` frame, keeps the
 * {@link PROJECT_EDIT_LEASE_TTL_MS} TTL.
 */
const PROJECT_EDIT_LEASE_PERSIST_GAP_MS = 30_000;

/**
 * One persisted lease. `renewedAt` is the last renewal written to storage,
 * and `expiresAt` is written as `renewedAt + TTL + GAP`: every renewal the
 * room acknowledged without writing it happened less than GAP after
 * `renewedAt`, so its acknowledged expiry is never later than the stored
 * one. A Worker version that predates coalesced renewal (rolling deploy,
 * rollback) reads only `expiresAt` and so never ends a lease early either.
 * `storedUntil` is read-and-ignored: an unreleased build of this change
 * wrote it.
 */
interface StoredProjectEditLease extends ProjectEditLease {
  renewedAt?: number;
  storedUntil?: number;
}

interface StoredProjectEditLeases extends StoredProjectEditLease {
  additionalLeases?: StoredProjectEditLease[];
}

interface CollaborationSocketTicket {
  projectId: string;
  userId: UserId;
  displayName: string;
  email?: string;
  role: SharedProjectAccessRole;
  expiresAt: number;
  /** An end-to-end encrypted project's room (ADR-024 slice 4-9). */
  format?: 2;
  /**
   * The session the ticket was issued under, by token hash, for every
   * project format. Redemption refuses a ticket whose session ended, and,
   * outside development auth, one without it (written before this field
   * existed; tickets live {@link SOCKET_TICKET_TTL_MS}).
   */
  credential?: E2eeRoomCredential;
}

/**
 * Socket identity survives Durable Object hibernation; access and the
 * admitting session are rechecked on use.
 */
interface CollaborationSocketAttachment {
  schema: 1;
  userId: UserId;
  displayName: string;
  role: SharedProjectAccessRole;
  email?: string;
  clientId?: string;
  presence?: 'active' | 'idle';
  /** Set only on an encrypted project's sockets; see {@link E2eeRoomLedger}. */
  format?: 2;
  /**
   * The session the socket was admitted under (any format): the room ends
   * the socket when it ends, and encrypted versions are written under it.
   * Absent on development-auth sockets and on sockets admitted before the
   * room recorded it, which are closed for a reconnect on their next check.
   */
  credential?: E2eeRoomCredential;
}

type RoomWebSocket = WebSocket & {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
};

function roomWebSocket(socket: WebSocket): RoomWebSocket {
  return socket as RoomWebSocket;
}

interface CollaborationSocketConnection {
  clientId: string;
  userId: UserId;
  displayName: string;
  email?: string;
  role: SharedProjectAccessRole;
  format?: 2;
  credential?: E2eeRoomCredential;
}

/** A socket's room format and admitting session, when it has them. */
function admittedIdentity(
  value: Pick<CollaborationSocketAttachment, 'format' | 'credential'>
): Pick<CollaborationSocketAttachment, 'format' | 'credential'> {
  return {
    ...(value.format === 2 ? { format: 2 as const } : {}),
    ...(value.credential ? { credential: value.credential } : {})
  };
}

function socketAttachment(
  value: unknown
): CollaborationSocketAttachment | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<CollaborationSocketAttachment>;
  if (
    item.schema !== 1 ||
    typeof item.userId !== 'string' ||
    !item.userId ||
    item.userId.length > 256 ||
    typeof item.displayName !== 'string' ||
    !item.displayName ||
    item.displayName.length > 256 ||
    (item.role !== 'owner' &&
      item.role !== 'editor' &&
      item.role !== 'viewer') ||
    (item.email !== undefined && typeof item.email !== 'string') ||
    (item.email !== undefined && item.email.length > 256) ||
    (item.clientId !== undefined && typeof item.clientId !== 'string') ||
    (item.clientId !== undefined && item.clientId.length > 256) ||
    (item.presence !== undefined &&
      item.presence !== 'active' &&
      item.presence !== 'idle') ||
    (item.format !== undefined && item.format !== 2) ||
    (item.credential !== undefined && !validE2eeRoomCredential(item.credential))
  )
    return null;
  return item as CollaborationSocketAttachment;
}

type CollaborationSocketTickets = Record<string, CollaborationSocketTicket>;

function randomSocketTicket(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function validSocketTicket(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

async function socketTicketHash(ticket: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(ticket));
}

/**
 * Reads a bounded request body without trusting Content-Length or decoding
 * bytes the room will reject. `null` means the caller must return the typed
 * oversize response; an absent body remains an invalid empty payload.
 */
async function readSnapshotBody(
  request: Request,
  maxBytes = MAX_SNAPSHOT_PAYLOAD_BYTES
): Promise<string | null> {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return null;
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return '';
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

interface RoomMeta {
  schema: number;
  projectId: string | null;
  /** The project instance (migration 0056) whose state this room holds. */
  instanceId?: string;
  latestVersion: number | null;
  historyVersions: number[];
  /** Present only on an encrypted project's room, whose versions live apart. */
  format?: 2;
}

interface LegacyRoomState {
  projectId: string | null;
  latestDocument: ProjectDocument | null;
  history?: ProjectDocument[];
}

interface RoomStorage {
  get<T>(key: string): Promise<T | undefined>;
  put: {
    <T>(key: string, value: T): Promise<void>;
    (entries: Record<string, unknown>): Promise<void>;
  };
  delete: {
    (key: string): Promise<boolean>;
    (keys: string[]): Promise<number>;
  };
  deleteAll(): Promise<void>;
}

function historyKey(version: number): string {
  return `${ROOM_HISTORY_PREFIX}${version}`;
}

function validCopiedArchive(value: unknown): value is CopiedImportArchive {
  return (
    isRecord(value) &&
    typeof value.projectId === 'string' &&
    !!value.projectId &&
    value.projectId.length <= 200 &&
    typeof value.artifactId === 'string' &&
    !!value.artifactId &&
    value.artifactId.length <= 200 &&
    !value.artifactId.startsWith('artifact_local_') &&
    typeof value.checksumSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(value.checksumSha256) &&
    Number.isSafeInteger(value.logicalBytes) &&
    (value.logicalBytes as number) > 0 &&
    (value.kind === 'mesh-payload' || value.kind === 'step-import')
  );
}

export class ProjectCollaborationRoom extends DurableObject {
  private readonly roomContext: {
    storage: RoomStorage;
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
    acceptWebSocket(socket: WebSocket): void;
    getWebSockets(): WebSocket[];
  };
  private readonly ready: Promise<void>;
  private readonly roomEnv: CloudflareEnv;
  private presence = new Map<string, string>();
  private sockets = new Map<WebSocket, CollaborationSocketConnection>();
  private editLeases: ProjectEditLease[] = [];
  /** Last acknowledged renewal (or grant) of each lease, by leaseId. */
  private leaseRenewedAt = new Map<string, number>();
  /**
   * The `renewedAt` storage holds for each lease, by leaseId. A lease
   * without one (a record from an older writer) persists its next renewal.
   */
  private persistedRenewedAt = new Map<string, number>();
  private leaseQueue: Promise<void> = Promise.resolve();
  private socketFrameTimes = new WeakMap<
    WebSocket,
    { start: number; count: number }
  >();
  private actorFrames = new Map<UserId, { count: number; bytes: number }>();
  private actorFrameWindow = 0;
  private actorPresence = new Map<UserId, number>();
  private presenceWindow = 0;
  private roomPresenceWork = 0;
  private pendingPresence?: Promise<void>;
  private presenceChanged = false;
  private deferredPresence?: ReturnType<typeof setTimeout>;
  /**
   * Each admitting session's last live verdict (`checkedAt`, when that check
   * began) or its check in flight, by user and token hash, so sockets that
   * share a session share one liveness read per
   * {@link SOCKET_SESSION_RECHECK_MS}. In memory only: after hibernation a
   * socket's next use checks again.
   */
  private sessionVerdicts = new Map<
    string,
    { checkedAt: number; pending?: Promise<boolean> }
  >();
  private latestDocument: ProjectDocument | null = null;
  private documentHistory = new Map<number, ProjectDocument>();
  private sourceArchives: CopiedImportArchive[] = [];
  private sourceCopyPublicationStarted = false;
  private historyVersions: number[] = [];
  /**
   * Versions whose `room:history:<v>` key storage is known to hold: found by
   * {@link ensureDocumentHistory} or written by {@link persistRoomState}. A
   * committed version is stored together with `room:latest`, so the previous
   * latest needs no rewrite when it is in here.
   */
  private persistedHistoryVersions = new Set<number>();
  private historyLoaded = false;
  private historyLoad: Promise<void> | null = null;
  private projectId: string | null = null;
  private erasing = false;
  /**
   * 2 once the room serves an end-to-end encrypted project (ADR-024 slice
   * 4-9): its versions live in {@link E2eeRoomLedger}, never in the
   * plaintext keys, and plaintext requests are refused. Null otherwise.
   */
  private roomFormat: 2 | null = null;
  /** The project instance (migration 0056) whose state this room holds. */
  private instanceId: string | null = null;
  private e2eeLedgerState: E2eeRoomLedger | null = null;
  private e2eeAccountState: E2eeRoomAccount | null | undefined;

  constructor(ctx: unknown, env: unknown) {
    super(ctx, env);
    this.roomEnv = env as CloudflareEnv;
    this.roomContext = ctx as typeof this.roomContext;
    for (const socket of this.roomContext.getWebSockets()) {
      const attachment = socketAttachment(
        roomWebSocket(socket).deserializeAttachment()
      );
      if (!attachment) {
        socket.close(1008, 'Collaboration identity is unavailable.');
        continue;
      }
      if (attachment.clientId) {
        this.sockets.set(socket, {
          clientId: attachment.clientId,
          userId: attachment.userId,
          displayName: attachment.displayName,
          role: attachment.role,
          email: attachment.email,
          ...admittedIdentity(attachment)
        });
        this.presence.set(attachment.clientId, attachment.presence ?? 'active');
      }
    }
    this.ready = this.roomContext.blockConcurrencyWhile(async () => {
      await this.migrateLegacyRoomState();
      const archives = await this.roomContext.storage.get<unknown>(
        ROOM_SOURCE_ARCHIVES_KEY
      );
      if (archives !== undefined) {
        if (
          !Array.isArray(archives) ||
          !archives.every(validCopiedArchive) ||
          archives.some(
            (archive) => archive.projectId !== archives[0]?.projectId
          )
        )
          throw new ArtifactStorageError(
            'Copied source ownership could not be restored.'
          );
        this.sourceArchives = archives;
        this.sourceCopyPublicationStarted = true;
        this.projectId = archives[0]?.projectId ?? null;
      }
      const meta = await this.roomContext.storage.get<RoomMeta>(ROOM_META_KEY);
      if (!meta) {
        return;
      }
      if (this.projectId && meta.projectId && this.projectId !== meta.projectId)
        throw new ArtifactStorageError(
          'Copied project identity could not be restored.'
        );
      this.projectId = meta.projectId ?? this.projectId;
      this.instanceId = meta.instanceId ?? null;
      this.roomFormat = meta.format === 2 ? 2 : null;
      this.historyVersions = meta.historyVersions ?? [];
      this.latestDocument =
        (await this.roomContext.storage.get<ProjectDocument>(
          ROOM_LATEST_KEY
        )) ?? null;
      if (this.latestDocument)
        this.latestDocument = reconcileCopiedImportSources(
          this.latestDocument,
          this.sourceArchives
        );
      if (this.latestDocument && this.projectId && this.roomEnv.DB) {
        try {
          await this.restoreTrustedSourceArchives(
            this.latestDocument.ownerUserId,
            this.projectId
          );
        } catch (error) {
          if (!(error instanceof ProjectNotFoundError)) throw error;
        }
      }
      const storedLease =
        await this.roomContext.storage.get<StoredProjectEditLeases>(
          ROOM_EDIT_LEASE_KEY
        );
      if (storedLease) {
        const { additionalLeases = [], ...first } = storedLease;
        const now = Date.now();
        const active = [first, ...additionalLeases]
          .map((stored) => this.restoreEditLease(stored))
          .filter(
            (lease) =>
              lease.projectId === this.projectId &&
              // An encrypted room's authors each hold a lease (slice 5-6).
              (this.roomFormat === 2 || lease.userId === first.userId) &&
              lease.expiresAt > now
          );
        // A hibernating room wakes for each heartbeat. Avoid rewriting an
        // unchanged lease on every wake; only persist expired/invalid cleanup.
        if (active.length === 1 + additionalLeases.length) {
          this.editLeases = active;
        } else {
          await this.persistEditLeases(active);
        }
      }
    });
  }

  private async ensureDocumentHistory(): Promise<void> {
    if (this.historyLoaded) return;
    this.historyLoad ??= (async () => {
      const history = await Promise.all(
        this.historyVersions.map((version) =>
          this.roomContext.storage.get<ProjectDocument>(historyKey(version))
        )
      );
      for (const document of history) {
        if (document) {
          this.documentHistory.set(
            document.version,
            reconcileCopiedImportSources(document, this.sourceArchives)
          );
          this.persistedHistoryVersions.add(document.version);
        }
      }
      this.historyLoaded = true;
    })().finally(() => {
      this.historyLoad = null;
    });
    await this.historyLoad;
  }

  /** D1 provenance also survives an interrupted room-journal publication. */
  private async restoreTrustedSourceArchives(
    userId: UserId,
    projectId: string
  ): Promise<void> {
    if (!this.roomEnv.DB) return;
    const persistence = new D1R2PersistenceService({
      ...this.roomEnv,
      PROJECT_ROOM: undefined
    });
    const trusted = await persistence.loadCopiedImportArchives(
      userId,
      toProjectId(projectId)
    );
    const archives = new Map(
      this.sourceArchives.map(
        (archive) =>
          [
            `${archive.kind}:${archive.checksumSha256}:${archive.logicalBytes}`,
            archive
          ] as const
      )
    );
    for (const archive of trusted)
      archives.set(
        `${archive.kind}:${archive.checksumSha256}:${archive.logicalBytes}`,
        archive
      );
    this.sourceArchives = [...archives.values()];
    if (this.latestDocument)
      this.latestDocument = reconcileCopiedImportSources(
        this.latestDocument,
        this.sourceArchives
      );
    this.documentHistory = new Map(
      [...this.documentHistory].map(([version, document]) => [
        version,
        reconcileCopiedImportSources(document, this.sourceArchives)
      ])
    );
  }

  /**
   * Rewrites a pre-split `room-state` value into one key per document. The
   * legacy key is dropped only once the replacement keys are committed, so an
   * interrupted migration re-runs from the original on the next load.
   */
  private async migrateLegacyRoomState(): Promise<void> {
    const legacy = await this.roomContext.storage.get<LegacyRoomState>(
      LEGACY_ROOM_STATE_KEY
    );
    if (!legacy) {
      return;
    }
    const alreadySplit =
      await this.roomContext.storage.get<RoomMeta>(ROOM_META_KEY);
    if (!alreadySplit) {
      const history = (legacy.history ?? []).slice(-MAX_ROOM_HISTORY);
      const entries: Record<string, unknown> = {};
      for (const document of history) {
        entries[historyKey(document.version)] = document;
      }
      if (legacy.latestDocument) {
        entries[ROOM_LATEST_KEY] = legacy.latestDocument;
      }
      entries[ROOM_META_KEY] = {
        schema: ROOM_STORAGE_SCHEMA,
        projectId: legacy.projectId ?? null,
        latestVersion: legacy.latestDocument?.version ?? null,
        historyVersions: history
          .map((document) => document.version)
          .sort((left, right) => left - right)
      } satisfies RoomMeta;
      await this.roomContext.storage.put(entries);
    }
    await this.roomContext.storage.delete(LEGACY_ROOM_STATE_KEY);
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    if (new URL(request.url).pathname === '/_internal/source-cleanup') {
      return this.acceptInternalSourceCleanup(request);
    }
    if (request.method === 'DELETE') {
      return this.eraseRoom(request);
    }
    if (this.erasing) {
      return new Response('Cloud project deletion is in progress.', {
        status: 410
      });
    }
    if (new URL(request.url).pathname === '/_internal/e2ee-notice') {
      return this.acceptInternalE2eeNotice(request);
    }
    if (new URL(request.url).pathname === '/_internal/migration') {
      return this.acceptInternalMigration(request);
    }
    if (request.method === 'PATCH') {
      return this.acceptInternalRoleUpdate(request);
    }
    if (request.method === 'PUT') {
      return this.issueSocketTicket(request);
    }
    if (request.method === 'POST') {
      return this.acceptHttpSnapshot(request);
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required.', { status: 426 });
    }
    const url = new URL(request.url);
    const projectId = url.searchParams.get('projectId');
    const ticketValues = url.searchParams.getAll('ticket');
    let userId = request.headers.get('x-openzcad-user-id') as UserId | null;
    let displayName = request.headers.get('x-openzcad-display-name');
    let email = request.headers.get('x-openzcad-user-email') ?? undefined;
    let role = trustedProjectRole(request.headers);
    let encrypted = trustedAdmittedIdentity(request.headers);
    if (ticketValues.length > 0) {
      const claim =
        projectId && ticketValues.length === 1
          ? await this.consumeSocketTicket(ticketValues[0]!, projectId)
          : null;
      if (!claim) {
        return new Response('Collaboration ticket is invalid or expired.', {
          status: 401
        });
      }
      userId = claim.userId;
      displayName = claim.displayName;
      email = claim.email;
      role = claim.role;
      encrypted = admittedIdentity(claim);
    }
    if (
      !userId ||
      !displayName ||
      !projectId ||
      !role ||
      userId.length > 256 ||
      displayName.length > 256 ||
      (email !== undefined && email.length > 256)
    ) {
      return new Response('Missing collaboration identity.', { status: 400 });
    }
    if (!this.collaborationAccessAllowed(role, email)) {
      return new Response('Collaboration access is disabled.', { status: 403 });
    }
    return this.enqueueLeaseOperation(async () => {
      if (this.erasing)
        return new Response('Project was erased.', { status: 410 });
      if (this.projectId && this.projectId !== projectId) {
        return new Response('Room project mismatch.', { status: 409 });
      }
      const formatRefusal =
        encrypted.format === 2
          ? await this.enterEncryptedRoom(projectId, email)
          : this.plaintextRefusal();
      if (formatRefusal) return formatRefusal;
      if (this.projectId !== projectId) {
        this.projectId = projectId;
        await this.persistRoomState();
      }

      const live = this.roomContext.getWebSockets();
      const ownSockets = live.filter(
        (socket) =>
          socketAttachment(roomWebSocket(socket).deserializeAttachment())
            ?.userId === userId
      );
      if (live.length >= 64 || ownSockets.length >= 8) {
        return new Response('Collaboration connection limit reached.', {
          status: 429
        });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.roomContext.acceptWebSocket(server);
      roomWebSocket(server).serializeAttachment({
        schema: 1,
        userId,
        displayName,
        role,
        email,
        ...encrypted
      } satisfies CollaborationSocketAttachment);
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  async webSocketMessage(
    socket: WebSocket,
    raw: string | ArrayBuffer
  ): Promise<void> {
    await this.ready;
    const identity = socketAttachment(
      roomWebSocket(socket).deserializeAttachment()
    );
    if (!identity) {
      socket.close(1008, 'Collaboration identity is unavailable.');
      return;
    }
    if (!this.admitSocketFrame(socket, raw, identity.userId)) return;
    if (!(await this.socketSessionLive(socket, identity))) {
      this.removeSocket(socket);
      return;
    }
    try {
      await this.handleSocketMessage(
        socket,
        raw,
        identity.userId,
        identity.displayName,
        identity.role,
        identity.email,
        admittedIdentity(identity)
      );
    } catch {
      console.error('Collaboration message handling failed.');
      this.send(socket, {
        type: 'error',
        code: 'internal',
        message: 'The collaboration room could not process that message.'
      });
    } finally {
      const connection = this.sockets.get(socket);
      if (connection && connection.role !== identity.role) {
        this.rememberSocket(socket, connection);
      }
    }
  }

  webSocketClose(socket: WebSocket): void {
    this.removeSocket(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.removeSocket(socket);
  }

  /** Internal-only hard deletion used by the account erasure coordinator. */
  private async eraseRoom(request: Request): Promise<Response> {
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (
      request.headers.get('x-openzcad-internal-project-erasure') !== 'v1' ||
      !projectId ||
      (this.projectId !== null && this.projectId !== projectId)
    ) {
      return new Response('Invalid project erasure request.', { status: 403 });
    }
    const expectedInstance = request.headers.get('x-openzcad-project-instance');
    return this.roomContext.blockConcurrencyWhile(() =>
      this.enqueueLeaseOperation(async () => {
        // Decided inside the room's queue, so no write of the room can come
        // between: a room holding another instance's state (the project was
        // created again under its id) is not this deletion's to erase.
        if (expectedInstance) {
          let held = this.instanceId;
          if (!held && this.projectId && this.roomEnv.DB) {
            // State stored before the room recorded an instance: attribute
            // it to the instance D1 now holds under this id, or refuse (the
            // deletion retries) when that cannot be read.
            try {
              held = (await isProjectInstanceReady(this.roomEnv.DB))
                ? await projectInstanceId(this.roomEnv.DB, this.projectId)
                : null;
            } catch {
              return new Response('Project identity is unavailable.', {
                status: 503
              });
            }
          }
          if (held && held !== expectedInstance) {
            return new Response(null, { status: 204 });
          }
        }
        await this.eraseRoomState();
        return new Response(null, { status: 204 });
      })
    );
  }

  /** Caller already owns the canonical room queue; never re-enter it here. */
  private async eraseRoomState(): Promise<void> {
    this.erasing = true;
    for (const socket of this.roomContext.getWebSockets()) {
      socket.close(4001, 'Cloud project was permanently deleted.');
    }
    this.sockets.clear();
    this.presence.clear();
    this.editLeases = [];
    this.latestDocument = null;
    this.documentHistory.clear();
    this.persistedHistoryVersions.clear();
    this.sourceArchives = [];
    this.sourceCopyPublicationStarted = false;
    this.historyVersions = [];
    this.projectId = null;
    this.instanceId = null;
    this.roomFormat = null;
    this.e2eeLedgerState = null;
    await this.roomContext.storage.deleteAll();
  }

  private async acceptInternalSourceCleanup(
    request: Request
  ): Promise<Response> {
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (
      request.method !== 'POST' ||
      new URL(request.url).pathname !== '/_internal/source-cleanup' ||
      request.headers.get('x-openzcad-internal-source-cleanup') !== 'v1' ||
      !projectId ||
      projectId.length > 200 ||
      (this.projectId !== null && this.projectId !== projectId)
    )
      return new Response('Invalid source cleanup request.', { status: 403 });
    const body = await readSnapshotBody(request);
    if (body === null)
      return new Response('Invalid source cleanup request.', { status: 400 });
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return new Response('Invalid source cleanup request.', { status: 400 });
    }
    if (
      !isRecord(payload) ||
      typeof payload.userId !== 'string' ||
      !payload.userId ||
      payload.userId.length > 256 ||
      (payload.action !== 'discard-mesh' &&
        payload.action !== 'rollback-copy' &&
        payload.action !== 'complete-copy') ||
      (payload.action !== 'complete-copy' &&
        new TextEncoder().encode(body).byteLength > 2048) ||
      (payload.action === 'discard-mesh' &&
        (typeof payload.artifactId !== 'string' ||
          !payload.artifactId ||
          payload.artifactId.length > 200 ||
          (payload.kind !== undefined &&
            payload.kind !== 'stl-import' &&
            payload.kind !== 'mesh-import' &&
            payload.kind !== 'reference-image'))) ||
      (payload.action !== 'discard-mesh' &&
        (!Number.isSafeInteger(payload.expectedVersion) ||
          (payload.expectedVersion as number) < 0 ||
          typeof payload.expectedDocumentDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(payload.expectedDocumentDigest) ||
          typeof payload.expectedDocumentJsonDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(payload.expectedDocumentJsonDigest) ||
          (payload.expectedDocumentObjectId !== null &&
            (typeof payload.expectedDocumentObjectId !== 'string' ||
              !payload.expectedDocumentObjectId ||
              payload.expectedDocumentObjectId.length > 200)))) ||
      (payload.action === 'complete-copy' &&
        (!Array.isArray(payload.archives) ||
          payload.archives.length > 10_000 ||
          !payload.archives.every(validCopiedArchive) ||
          payload.archives.some((archive) => archive.projectId !== projectId)))
    )
      return new Response('Invalid source cleanup request.', { status: 400 });
    return this.enqueueLeaseOperation(async () => {
      if (this.erasing)
        return new Response('Project was erased.', { status: 410 });
      if (this.projectId !== null && this.projectId !== projectId)
        return new Response('Room project mismatch.', { status: 409 });
      const persistence = new D1R2PersistenceService({
        ...this.roomEnv,
        PROJECT_ROOM: undefined
      });
      const userId = toUserId(payload.userId as string);
      // Named only when a signed-in request asked for this work.
      const { credential } = trustedAdmittedIdentity(request.headers);
      // D1 access remains authoritative even for this private namespace route.
      await persistence.requireProjectEdit(userId, projectId);
      await this.restoreTrustedSourceArchives(userId, projectId);
      await this.ensureDocumentHistory();
      const retained = [...this.documentHistory.values()];
      if (this.latestDocument) retained.push(this.latestDocument);
      const historyUnavailable = this.historyVersions.some(
        (version) => !this.documentHistory.has(version)
      );
      if (payload.action === 'complete-copy') {
        if (historyUnavailable)
          throw new ArtifactStorageError(
            'Retained collaboration history could not be checked.'
          );
        return this.completeImportedSourceCopy(
          persistence,
          userId,
          {
            projectId: toProjectId(projectId),
            expectedVersion: payload.expectedVersion as number,
            initialIdentity: {
              documentDigest: payload.expectedDocumentDigest as string,
              documentJsonDigest: payload.expectedDocumentJsonDigest as string,
              documentObjectId: payload.expectedDocumentObjectId as
                string | null
            },
            archives: payload.archives as CopiedImportArchive[]
          },
          retained,
          credential
        );
      }
      if (payload.action === 'discard-mesh') {
        const artifactId = payload.artifactId as string;
        if (
          historyUnavailable ||
          retained.some((document) =>
            importArtifactIds(document).includes(artifactId)
          )
        )
          return Response.json({ deleted: false });
        try {
          return Response.json(
            await persistence.discardMeshPayload(
              userId,
              projectId,
              artifactId,
              payload.kind as
                'stl-import' | 'mesh-import' | 'reference-image' | undefined,
              credential
                ? { sessionGuard: this.requestSessionGuard(userId, credential) }
                : undefined
            )
          );
        } catch (error) {
          if (error instanceof WriteSessionEndedError)
            return sessionEndedResponse();
          throw error;
        }
      }
      const expectedVersion = payload.expectedVersion as number;
      const newestVersion = Math.max(
        expectedVersion,
        ...this.historyVersions,
        ...retained.map((document) => document.version)
      );
      let canonicalChanged = false;
      if (newestVersion <= expectedVersion) {
        // Hash bounded snapshots sequentially instead of retaining every
        // encoded document at once inside the Worker memory ceiling.
        // Trusted source aliases can change the in-memory representation
        // without any author having published a new canonical snapshot.
        // Rollback compares the immutable published snapshots instead.
        const publishedKeys = [
          ...this.historyVersions.map(historyKey),
          ...(this.latestDocument ? [ROOM_LATEST_KEY] : [])
        ];
        for (const key of publishedKeys) {
          const document =
            await this.roomContext.storage.get<ProjectDocument>(key);
          if (!document)
            throw new ArtifactStorageError(
              'Retained collaboration history could not be checked.'
            );
          if (
            (await projectCopyDocumentDigest(document)) !==
            payload.expectedDocumentDigest
          ) {
            canonicalChanged = true;
            break;
          }
        }
      }
      if (
        newestVersion > expectedVersion ||
        canonicalChanged ||
        this.sourceCopyPublicationStarted
      )
        return Response.json(
          {
            code: 'REVISION_CONFLICT',
            currentVersion: newestVersion,
            error:
              'The new project changed before its source copy finished. Its newer edits were kept.'
          },
          { status: 409 }
        );
      if (historyUnavailable)
        throw new ArtifactStorageError(
          'Retained collaboration history could not be checked.'
        );
      try {
        await persistence.discardUnmodifiedProjectCopy(
          userId,
          { projectId: toProjectId(projectId), version: expectedVersion },
          {
            documentDigest: payload.expectedDocumentDigest as string,
            documentJsonDigest: payload.expectedDocumentJsonDigest as string,
            documentObjectId: payload.expectedDocumentObjectId as string | null
          },
          () => this.eraseRoomState()
        );
        return new Response(null, { status: 204 });
      } catch (error) {
        if (error instanceof RevisionConflictError)
          return Response.json(
            {
              code: 'REVISION_CONFLICT',
              currentVersion: error.currentVersion,
              error: error.message
            },
            { status: 409 }
          );
        throw error;
      }
    });
  }

  /** The caller holds the room queue throughout both durable publications. */
  private async completeImportedSourceCopy(
    persistence: D1R2PersistenceService,
    userId: UserId,
    request: ProjectCopyFinalizeRequest,
    retained: readonly ProjectDocument[],
    /** The session the copy was asked for under, when a request named one. */
    credential?: E2eeRoomCredential
  ): Promise<Response> {
    const state = await persistence.loadProjectCopyState(
      userId,
      request.projectId
    );
    const room = this.latestDocument;
    const publishedRoom = room
      ? await this.roomContext.storage.get<ProjectDocument>(ROOM_LATEST_KEY)
      : null;
    if (room && !publishedRoom)
      throw new ArtifactStorageError(
        'The acknowledged collaboration document could not be checked.'
      );
    const roomDigest = publishedRoom
      ? await projectCopyDocumentDigest(publishedRoom)
      : request.initialIdentity.documentDigest;
    const d1Changed =
      state.identity.documentDigest !== request.initialIdentity.documentDigest;
    const roomChanged = roomDigest !== request.initialIdentity.documentDigest;
    if (
      room &&
      d1Changed &&
      roomChanged &&
      roomDigest !== state.identity.documentDigest
    )
      return Response.json(
        {
          code: 'REVISION_CONFLICT',
          currentVersion: Math.max(room.version, state.document.version),
          error:
            'The project changed in two places while its sources were copied. Both versions were kept.'
        },
        { status: 409 }
      );
    const selected = room && roomChanged ? room : state.document;
    const verified = await verifyCopiedImportArchives(
      persistence,
      userId,
      request.projectId,
      request.archives,
      [selected, ...retained]
    );
    const journal = new Map(
      this.sourceArchives.map(
        (archive) =>
          [
            `${archive.kind}:${archive.checksumSha256}:${archive.logicalBytes}`,
            archive
          ] as const
      )
    );
    for (const archive of verified)
      journal.set(
        `${archive.kind}:${archive.checksumSha256}:${archive.logicalBytes}`,
        archive
      );
    const archives = [...journal.values()];
    if (
      new TextEncoder().encode(JSON.stringify(archives)).byteLength >
      MAX_SNAPSHOT_PAYLOAD_BYTES
    )
      throw new ArtifactStorageError(
        'Copied source ownership is too large to store.'
      );
    // Until the journal nothing was published, so an ended session leaves a
    // copy its caller can still remove whole.
    if (credential && !(await this.requestSessionLive(userId, credential)))
      return sessionEndedResponse();
    // The journal precedes either canonical write. Even if publication loses
    // its acknowledgement, a fresh room can resolve every stale local id.
    await this.roomContext.storage.put(ROOM_SOURCE_ARCHIVES_KEY, archives);
    this.sourceArchives = archives;
    this.sourceCopyPublicationStarted = true;
    this.projectId = request.projectId;
    if (this.latestDocument)
      this.latestDocument = reconcileCopiedImportSources(
        this.latestDocument,
        archives
      );
    this.documentHistory = new Map(
      [...this.documentHistory].map(([version, document]) => [
        version,
        reconcileCopiedImportSources(document, archives)
      ])
    );
    try {
      const result = await persistence.finalizeImportedSourceCopy(
        userId,
        request,
        {
          document: selected,
          expectedHeadIdentity: state.identity
        },
        credential
          ? { sessionGuard: this.requestSessionGuard(userId, credential) }
          : undefined
      );
      const oversize = checkPersistedSize(result.document);
      if (oversize) {
        if (!this.latestDocument && !this.documentHistory.size)
          return Response.json(result);
        return rejectionResponse(oversize);
      }
      if (
        !(await this.commitDocument(
          result.document,
          new Set(this.documentHistory.keys())
        ))
      )
        throw new ArtifactStorageError(
          'Copied sources could not be published.'
        );
      await this.broadcast({
        type: 'document',
        clientId: 'source-copy',
        document: result.document
      });
      return Response.json(result);
    } catch (error) {
      if (error instanceof WriteSessionEndedError)
        return sessionEndedResponse();
      if (error instanceof RevisionConflictError)
        return Response.json(
          {
            code: 'REVISION_CONFLICT',
            currentVersion: error.currentVersion,
            error: error.message
          },
          { status: 409 }
        );
      throw error;
    }
  }

  private enqueueTicketOperation<T>(operation: () => Promise<T>): Promise<T> {
    return this.enqueueLeaseOperation(operation);
  }

  private async issueSocketTicket(request: Request): Promise<Response> {
    const projectId = new URL(request.url).searchParams.get('projectId');
    const userId = request.headers.get('x-openzcad-user-id');
    const displayName = request.headers.get('x-openzcad-display-name');
    const email = request.headers.get('x-openzcad-user-email') ?? undefined;
    const role = trustedProjectRole(request.headers);
    if (
      request.headers.get('x-openzcad-internal-ticket-request') !== 'v1' ||
      !projectId ||
      !userId ||
      !displayName ||
      !role ||
      projectId.length > 256 ||
      userId.length > 256 ||
      displayName.length > 256
    ) {
      return new Response('Invalid collaboration ticket request.', {
        status: 400
      });
    }
    if (!this.collaborationAccessAllowed(role, email)) {
      return new Response('Collaboration access is disabled.', { status: 403 });
    }
    const encrypted = trustedAdmittedIdentity(request.headers);
    return this.enqueueTicketOperation(async () => {
      if (this.erasing)
        return new Response('Project was erased.', { status: 410 });
      if (this.projectId && this.projectId !== projectId) {
        return new Response('Room project mismatch.', { status: 409 });
      }
      const formatRefusal =
        encrypted.format === 2
          ? await this.enterEncryptedRoom(projectId, email)
          : this.plaintextRefusal();
      if (formatRefusal) return formatRefusal;
      if (this.projectId !== projectId) {
        this.projectId = projectId;
        await this.persistRoomState();
      }
      const now = Date.now();
      const ticket = randomSocketTicket();
      const ticketHash = await socketTicketHash(ticket);
      const stored =
        (await this.roomContext.storage.get<CollaborationSocketTickets>(
          ROOM_SOCKET_TICKETS_KEY
        )) ?? {};
      const live = Object.entries(stored).filter(
        ([, claim]) => claim.expiresAt > now
      );
      // Another member's pending ticket is never evicted for this one: a
      // viewer issuing in a burst would otherwise make an editor's or the
      // owner's upgrade fail. Only this identity's own oldest tickets make
      // room, within its own cap and what the room has left.
      const others = live.filter(([, claim]) => claim.userId !== userId);
      const room = MAX_PENDING_SOCKET_TICKETS - 1 - others.length;
      if (room < 0) {
        return new Response(
          'Too many collaboration tickets are pending. Try again shortly.',
          {
            status: 429,
            headers: {
              'cache-control': 'no-store',
              'retry-after': String(Math.ceil(SOCKET_TICKET_TTL_MS / 1000))
            }
          }
        );
      }
      // Oldest first: by expiry, and among equal expiries (tickets issued
      // within one clock tick) by issue order, which the stored map keeps
      // as its insertion order. The newest `keep` stay.
      const keep = Math.min(MAX_PENDING_SOCKET_TICKETS_PER_USER - 1, room);
      const ownOldestFirst = live
        .filter(([, claim]) => claim.userId === userId)
        .sort((left, right) => left[1].expiresAt - right[1].expiresAt);
      const own =
        keep > 0 ? ownOldestFirst.slice(-keep) : ([] as typeof ownOldestFirst);
      const pending = Object.fromEntries([...others, ...own]);
      const expiresAt = now + SOCKET_TICKET_TTL_MS;
      pending[ticketHash] = {
        projectId,
        userId: userId as UserId,
        displayName,
        email,
        role,
        expiresAt,
        ...encrypted
      };
      await this.roomContext.storage.put(ROOM_SOCKET_TICKETS_KEY, pending);
      return Response.json(
        { ticket, expiresAt },
        { headers: { 'cache-control': 'no-store' } }
      );
    });
  }

  private async consumeSocketTicket(
    ticket: string,
    projectId: string
  ): Promise<CollaborationSocketTicket | null> {
    if (!validSocketTicket(ticket)) {
      return null;
    }
    const ticketHash = await socketTicketHash(ticket);
    const claim = await this.enqueueTicketOperation(async () => {
      if (this.erasing) return null;
      const now = Date.now();
      const stored =
        (await this.roomContext.storage.get<CollaborationSocketTickets>(
          ROOM_SOCKET_TICKETS_KEY
        )) ?? {};
      const found = stored[ticketHash];
      if (!found) return null;
      const pending = Object.fromEntries(
        Object.entries(stored).filter(
          ([hash, candidate]) =>
            hash !== ticketHash && candidate.expiresAt > now
        )
      );
      if (Object.keys(pending).length === 0) {
        await this.roomContext.storage.delete(ROOM_SOCKET_TICKETS_KEY);
      } else {
        await this.roomContext.storage.put(ROOM_SOCKET_TICKETS_KEY, pending);
      }
      return found && found.expiresAt > now && found.projectId === projectId
        ? found
        : null;
    });
    return claim ? this.refreshTicketAccess(claim) : null;
  }

  private async currentMemberRole(
    projectId: string,
    userId: UserId
  ): Promise<'editor' | 'viewer' | null> {
    if (!this.roomEnv.DB) {
      return null;
    }
    const row = await this.roomEnv.DB.prepare(
      `SELECT pm.role,
              COALESCE(
                CASE WHEN json_valid(owner_settings.settings_json)
                  THEN json_extract(
                    owner_settings.settings_json,
                    '$.collaboration.enabled'
                  )
                END,
                1
              ) AS collaboration_enabled
       FROM project_members pm
       INNER JOIN projects p ON p.id = pm.project_id
       LEFT JOIN user_settings owner_settings
         ON owner_settings.user_id = p.user_id
       WHERE pm.project_id = ? AND pm.user_id = ?
         AND p.status != 'deleted'`
    )
      .bind(projectId, userId)
      .first<{ role: string; collaboration_enabled?: number | boolean }>();
    if (
      (row?.role !== 'editor' && row?.role !== 'viewer') ||
      row.collaboration_enabled === 0 ||
      row.collaboration_enabled === false
    ) {
      return null;
    }
    return row.role;
  }

  /** Re-check D1 after ticket issuance so stale access cannot connect. */
  private async refreshTicketAccess(
    claim: CollaborationSocketTicket
  ): Promise<CollaborationSocketTicket | null> {
    if (!this.roomEnv.DB) {
      return this.developmentAuth() ? claim : null;
    }
    // The session the ticket was issued under must still be live: signing
    // out or revoking a token ends what its tickets would open. A ticket
    // without one predates this check and is refused outside development
    // auth; it lived at most SOCKET_TICKET_TTL_MS, so the cost is one retry.
    if (!this.developmentAuth()) {
      if (!claim.credential) return null;
      try {
        if (
          !(await this.sessionLive(
            this.roomEnv,
            claim.credential,
            claim.userId
          ))
        )
          return null;
      } catch {
        console.error('Collaboration ticket session check failed.');
        return null;
      }
    }
    try {
      const erasure = await this.roomEnv.DB.prepare(
        `SELECT 1 AS pending FROM account_erasure_requests WHERE user_id = ?`
      )
        .bind(claim.userId)
        .first<{ pending: number }>();
      if (erasure) {
        return null;
      }
    } catch {
      // Migration 0014 is independently rolled out. Project access remains on
      // its existing checks until the account-erasure feature itself is ready.
    }
    const rollout = projectCollaborationRollout(this.roomEnv, claim.email);
    const owner = await this.roomEnv.DB.prepare(
      `SELECT user_id FROM projects WHERE id = ? AND user_id = ?`
    )
      .bind(claim.projectId, claim.userId)
      .first<{ user_id: string }>();
    if (owner) {
      return rollout.personalSyncEnabled || rollout.sharingEnabled
        ? { ...claim, role: 'owner' }
        : null;
    }
    // An encrypted project's members reach its room as a plaintext project's
    // do (ADR-024 slice 5-6): under the sharing rollout, in the role the
    // Worker's mirror of the MLS roles holds.
    if (!rollout.sharingEnabled) {
      return null;
    }
    const role = await this.currentMemberRole(claim.projectId, claim.userId);
    return role ? { ...claim, role } : null;
  }

  private admitSocketFrame(
    socket: WebSocket,
    raw: string | ArrayBuffer,
    userId: UserId
  ): raw is string {
    const now = Date.now();
    let frameWindow = this.socketFrameTimes.get(socket);
    if (!frameWindow || now - frameWindow.start >= 1_000) {
      frameWindow = { start: now, count: 0 };
      this.socketFrameTimes.set(socket, frameWindow);
    }
    if (++frameWindow.count > 30) {
      socket.close(1008, 'Collaboration message rate limit reached.');
      this.removeRateLimitedSocket(socket, userId);
      return false;
    }
    if (typeof raw !== 'string' || raw.length > MAX_ROOM_DOCUMENT_CHARS) {
      socket.close(1009, 'Collaboration message is too large.');
      this.removeRateLimitedSocket(socket, userId);
      return false;
    }
    const window = Math.floor(now / 1_000);
    if (this.actorFrameWindow !== window) {
      this.actorFrames.clear();
      this.actorFrameWindow = window;
    }
    const actor = this.actorFrames.get(userId) ?? { count: 0, bytes: 0 };
    // A UTF-16 code unit occupies at most three UTF-8 bytes, including
    // surrogate pairs. Charge the upper bound without encoding the frame.
    const bytes = raw.length * 3;
    if (
      (!this.actorFrames.has(userId) && this.actorFrames.size >= 128) ||
      actor.count >= 30 ||
      actor.bytes + bytes > MAX_ROOM_ACTOR_FRAME_BYTES
    ) {
      socket.close(1008, 'Collaboration message rate limit reached.');
      this.removeRateLimitedSocket(socket, userId);
      return false;
    }
    actor.count++;
    actor.bytes += bytes;
    this.actorFrames.set(userId, actor);
    return true;
  }

  private removeRateLimitedSocket(socket: WebSocket, userId: UserId): void {
    if (!this.sockets.has(socket)) return;
    if (this.admitPresence(userId)) {
      this.removeSocket(socket);
    } else {
      this.removeSocket(socket, false);
      this.deferPresenceBroadcast();
    }
  }

  private deferPresenceBroadcast(): void {
    if (this.deferredPresence !== undefined) return;
    // This single coalesced fan-out uses the room work reserved for it
    // in the next window. A pending timer keeps the object awake.
    this.deferredPresence = setTimeout(
      () => {
        this.deferredPresence = undefined;
        void this.broadcastPresence().catch(() => {
          console.error('Collaboration presence broadcast failed.');
        });
      },
      1_000 - (Date.now() % 1_000)
    );
  }

  private admitPresence(userId: UserId): boolean {
    const window = Math.floor(Date.now() / 1_000);
    if (this.presenceWindow !== window) {
      this.actorPresence.clear();
      this.presenceWindow = window;
      this.roomPresenceWork = 0;
    }
    // Charge a base unit plus the recipients the event can make us
    // revalidate and notify. All sockets of one user spend from one budget.
    const cost = Math.max(16, this.sockets.size + 1);
    const actorWork = this.actorPresence.get(userId) ?? 0;
    // Leave room for one deferred refresh of up to 64 sockets.
    if (actorWork + cost > 130 || this.roomPresenceWork + cost > 520 - 65)
      return false;
    this.actorPresence.set(userId, actorWork + cost);
    this.roomPresenceWork += cost;
    return true;
  }

  private async handleSocketMessage(
    socket: WebSocket,
    raw: string,
    userId: UserId,
    displayName: string,
    role: SharedProjectAccessRole,
    email?: string,
    encrypted: Pick<CollaborationSocketAttachment, 'format' | 'credential'> = {}
  ): Promise<void> {
    if (this.erasing) {
      socket.close(4001, 'Cloud project was permanently deleted.');
      return;
    }
    let largeType: unknown;
    if (raw.length > MAX_ROOM_CONTROL_CHARS) {
      if (role !== 'viewer') largeType = largeRoomFrameType(raw);
      const permittedType =
        encrypted.format === 2
          ? largeType === 'e2ee-document'
          : largeType === 'document' || largeType === 'hello';
      const connection = this.sockets.get(socket);
      const currentRole = permittedType
        ? await this.currentConnectionRole(
            connection ?? { userId, role, email }
          )
        : null;
      if (!currentRole || currentRole === 'viewer') {
        socket.close(1009, 'Collaboration message is too large.');
        this.removeSocket(socket);
        return;
      }
    }
    let message: CollaborationClientMessage | E2eeCollaborationClientMessage;
    try {
      message = JSON.parse(raw) as
        CollaborationClientMessage | E2eeCollaborationClientMessage;
    } catch {
      socket.close(1003, 'Invalid collaboration message.');
      return;
    }
    if (!message || !ROOM_FRAME_TYPES.has(message.type)) return;
    if (largeType !== undefined && message.type !== largeType) {
      socket.close(1003, 'Invalid collaboration message.');
      this.removeSocket(socket);
      return;
    }
    if (
      typeof message.clientId !== 'string' ||
      !message.clientId ||
      message.clientId.length > 256
    ) {
      return;
    }

    if (message.type === 'hello') {
      const existing = this.sockets.get(socket);
      const collision = Array.from(this.sockets.entries()).find(
        ([, entry]) => entry.clientId === message.clientId
      );
      if (existing || (collision && collision[1].userId !== userId)) {
        socket.close(1008, 'Collaboration client identity is already in use.');
        this.removeSocket(socket);
        return;
      }
      const currentRole = await this.currentConnectionRole({
        userId,
        role,
        email
      });
      if (!currentRole) {
        socket.close(
          1008,
          this.collaborationAccessAllowed(role, email)
            ? 'Project collaboration access is no longer available.'
            : 'Collaboration access is disabled.'
        );
        this.removeSocket(socket);
        return;
      }
      role = currentRole;
      // Reconnecting the same authenticated browser replaces its old transport.
      // The lease remains bound to the account and client identity.
      if (collision) {
        this.removeSocket(collision[0], false);
        collision[0].close(1000, 'Collaboration connection replaced.');
      }
      this.rememberSocket(
        socket,
        {
          clientId: message.clientId,
          userId,
          displayName,
          role,
          email,
          ...encrypted
        },
        'active'
      );
      if (encrypted.format === 2) {
        // The room holds no plaintext for an encrypted project, and its
        // first frame is the encrypted head (ADR-024 slice 4-9).
        if (message.document) this.send(socket, formatMismatch(true));
        await this.sendEncryptedState(socket, message.clientId, userId, role);
        await this.broadcastPresence();
        return;
      }
      if (message.document) {
        await this.acceptDocument(
          socket,
          message.clientId,
          message.document,
          message.baseVersion,
          true,
          message.leaseId
        );
      }
      // The submission above may have waited in the room's queue.
      if (
        !(await this.sendIfSessionLive(socket, () => ({
          type: 'state',
          members: this.members(),
          document: this.latestDocument,
          role,
          lease:
            this.editLeases.find(
              (lease) =>
                lease.userId === userId && lease.clientId === message.clientId
            ) ?? null
        })))
      )
        return;
      await this.broadcastPresence();
      return;
    }
    const connection = this.sockets.get(socket);
    if (!connection || connection.clientId !== message.clientId) {
      socket.close(1008, 'Collaboration client identity changed.');
      return;
    }
    if (message.type === 'presence') {
      if (message.status !== 'active' && message.status !== 'idle') return;
      const statusChanged =
        this.presence.get(message.clientId) !== message.status;
      if (statusChanged)
        this.rememberSocket(socket, connection, message.status);
      if (!this.admitPresence(userId)) {
        if (statusChanged) this.deferPresenceBroadcast();
        return;
      }
      const currentRole = await this.currentConnectionRole(connection);
      if (!currentRole) {
        socket.close(
          1008,
          this.collaborationAccessAllowed(connection.role, connection.email)
            ? 'Project collaboration access is no longer available.'
            : 'Collaboration access is disabled.'
        );
        this.removeSocket(socket);
        return;
      }
      if (this.sockets.get(socket) !== connection) return;
      const roleChanged = connection.role !== currentRole;
      if (roleChanged) {
        connection.role = currentRole;
        this.rememberSocket(socket, connection);
      }
      if (statusChanged || roleChanged)
        await this.broadcastPresence(new Map([[userId, currentRole]]));
      return;
    }
    if (message.type === 'lease-acquire') {
      await this.enqueueLeaseOperation(() =>
        this.acquireEditLease(socket, connection)
      );
      return;
    }
    if (message.type === 'lease-renew') {
      await this.enqueueLeaseOperation(() =>
        this.renewEditLease(socket, connection, message.leaseId)
      );
      return;
    }
    if (message.type === 'lease-release') {
      await this.enqueueLeaseOperation(() =>
        this.releaseEditLease(socket, connection, message.leaseId)
      );
      return;
    }
    if (message.type === 'e2ee-document') {
      if (encrypted.format !== 2) {
        this.send(socket, formatMismatch(false));
        return;
      }
      await this.acceptEncryptedDocument(
        socket,
        message.clientId,
        message.version,
        typeof message.leaseId === 'string' ? message.leaseId : undefined
      );
      return;
    }
    if (message.type === 'document') {
      if (encrypted.format === 2) {
        this.send(socket, formatMismatch(true));
        return;
      }
      await this.acceptDocument(
        socket,
        message.clientId,
        message.document,
        message.baseVersion,
        true,
        message.leaseId,
        message.conflictResolution,
        message.conflictResolution === 'keep-local' &&
          typeof message.savedRevisionId === 'string'
          ? message.savedRevisionId
          : undefined
      );
    }
  }

  private async acceptDocument(
    socket: WebSocket,
    clientId: string,
    rawDocument: ProjectDocument,
    baseVersion: number | null,
    broadcast: boolean,
    leaseId?: string,
    conflictResolution?: 'keep-local',
    savedRevisionId?: string
  ): Promise<void> {
    await this.enqueueLeaseOperation(() =>
      this.acceptDocumentWithCurrentLease(
        socket,
        clientId,
        rawDocument,
        baseVersion,
        broadcast,
        leaseId,
        conflictResolution,
        savedRevisionId
      )
    );
  }

  private async acceptDocumentWithCurrentLease(
    socket: WebSocket,
    clientId: string,
    rawDocument: ProjectDocument,
    baseVersion: number | null,
    broadcast: boolean,
    leaseId?: string,
    conflictResolution?: 'keep-local',
    savedRevisionId?: string
  ): Promise<void> {
    const connection = this.sockets.get(socket);
    if (!connection || !(await this.canAuthor(connection, leaseId, socket))) {
      return;
    }
    const rejection = checkClientDocument(rawDocument);
    if (rejection) {
      this.send(socket, { type: 'error', ...rejection });
      return;
    }
    if (!(await this.documentOwnerMatches(rawDocument, connection))) {
      this.send(socket, {
        type: 'error',
        code: 'document-invalid',
        message: 'Document owner or version does not match the project.'
      });
      return;
    }
    await this.restoreTrustedSourceArchives(
      connection.userId,
      rawDocument.projectId
    );
    // The browser checked and normalized it (ADR-024 Phase 1).
    const submitted = rawDocument;
    const document = reconcileCopiedImportSources(
      submitted,
      this.sourceArchives
    );
    if (document.projectId !== this.projectId) {
      socket.close(1008, 'Document project does not match this room.');
      return;
    }
    await this.ensureDocumentHistory();
    const latest = this.latestDocument;
    const base =
      baseVersion === null ? undefined : this.documentHistory.get(baseVersion);
    const resolution =
      conflictResolution === 'keep-local'
        ? resolveKeptCollaborationDocument(
            latest,
            document,
            baseVersion,
            savedRevisionId
          )
        : resolveCollaborationDocument(latest, document, base);
    if (resolution.kind === 'invalid') {
      this.send(socket, {
        type: 'error',
        code: 'document-invalid',
        message: resolution.message
      });
      return;
    }
    // Everything below commits or hands back room content, so it follows
    // the session rule at `sendIfSessionLive`.
    if (resolution.kind === 'same') {
      // A newly joined browser still needs confirmation of its merge base,
      // even when another browser already supplied this exact snapshot.
      await this.sendIfSessionLive(socket, () =>
        ackFor(resolution.document, submitted, document !== submitted)
      );
      return;
    }
    if (resolution.kind === 'accept') {
      const oversize = checkPersistedSize(resolution.document);
      if (oversize) {
        this.send(socket, { type: 'error', ...oversize });
        return;
      }
      if (
        !(await this.commitDocument(resolution.document, new Set(), () =>
          this.sessionLiveForContent(socket)
        ))
      ) {
        // A socket whose session ended was closed by the check.
        if (!this.sockets.has(socket)) return;
        this.send(socket, {
          type: 'error',
          code: 'document-invalid',
          message:
            'The project or one of its imported sources is being removed.'
        });
        return;
      }
      // Canonical source aliases produce a document the sender never had. The
      // broadcast below skips the sender, so that state rides along on the ack
      // or the sender stays silently divergent while reporting itself synced.
      // A kept version the browser minted rides along too: that echo is how
      // the sender adopts it, exactly as it adopted a room-minted one.
      // The ack follows the storage write, so it is judged again; a commit
      // whose session ended during that write stays committed, unacked, and
      // still reaches the other members.
      await this.sendIfSessionLive(socket, () =>
        ackFor(
          resolution.document,
          submitted,
          document !== submitted ||
            (conflictResolution === 'keep-local' &&
              savedRevisionId !== undefined)
        )
      );
      if (broadcast) {
        await this.broadcast(
          { type: 'document', clientId, document: resolution.document },
          socket
        );
      }
      return;
    }
    if (resolution.kind === 'conflict') {
      // The base lets the submitter merge in the browser and resubmit.
      await this.sendIfSessionLive(socket, () => ({
        type: 'conflict',
        document: resolution.document,
        ...(resolution.base ? { base: resolution.base } : {})
      }));
    }
  }

  private leaseEnforced(email?: string): boolean {
    return projectCollaborationRollout(this.roomEnv, email).editLeasesEnforced;
  }

  private collaborationAccessAllowed(
    role: SharedProjectAccessRole,
    email?: string
  ): boolean {
    // Development rooms remain directly testable. Hosted beta always resolves
    // against global flags or the authenticated account allowlist.
    if (
      this.roomEnv.ENVIRONMENT === 'development' &&
      this.roomEnv.AUTH_MODE === 'development' &&
      this.roomEnv.PRODUCTION_GUARD === undefined
    ) {
      return true;
    }
    const rollout = projectCollaborationRollout(this.roomEnv, email);
    return role === 'owner'
      ? rollout.personalSyncEnabled || rollout.sharingEnabled
      : rollout.sharingEnabled;
  }

  private async enqueueLeaseOperation<T>(
    operation: () => Promise<T>
  ): Promise<T> {
    const result = this.leaseQueue.then(operation, operation);
    this.leaseQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /**
   * Rebuilds one in-memory lease from storage after a wake. A record with a
   * numeric `renewedAt` ends at `max(expiresAt, renewedAt + TTL + GAP)`:
   * never before the expiry of any renewal the room acknowledged, since an
   * unwritten one came less than GAP after `renewedAt`, and an older Worker
   * that renewed and wrote a later `expiresAt` (keeping a stale `renewedAt`)
   * still wins through the max. A record without one restores `expiresAt`
   * as written, as before. Restore does not look at which sockets are open.
   * Accepted trade-off: after the room wakes from eviction, a lease whose
   * holder has gone can outlive its acknowledged expiry by at most GAP
   * (30 s); it never ends earlier.
   */
  private restoreEditLease(stored: StoredProjectEditLease): ProjectEditLease {
    const { renewedAt } = stored;
    const restored: ProjectEditLease = {
      leaseId: stored.leaseId,
      projectId: stored.projectId,
      clientId: stored.clientId,
      userId: stored.userId,
      expiresAt: stored.expiresAt
    };
    if (typeof renewedAt === 'number' && Number.isFinite(renewedAt)) {
      restored.expiresAt = Math.max(
        stored.expiresAt,
        renewedAt +
          PROJECT_EDIT_LEASE_TTL_MS +
          PROJECT_EDIT_LEASE_PERSIST_GAP_MS
      );
      this.leaseRenewedAt.set(stored.leaseId, renewedAt);
      this.persistedRenewedAt.set(stored.leaseId, renewedAt);
    } else {
      this.leaseRenewedAt.set(
        stored.leaseId,
        stored.expiresAt - PROJECT_EDIT_LEASE_TTL_MS
      );
      this.persistedRenewedAt.delete(stored.leaseId);
    }
    return restored;
  }

  /**
   * Writes the lease set. `renewal` is an acknowledgement this write carries
   * (a grant or renewal); like the rest of the lease state, it is recorded
   * in memory only once the write succeeds, so a rejected write leaves the
   * room as it was.
   */
  private async persistEditLeases(
    leases: ProjectEditLease[],
    renewal?: { leaseId: string; renewedAt: number }
  ): Promise<void> {
    const renewedAt = new Map(
      leases.map((lease) => [
        lease.leaseId,
        renewal?.leaseId === lease.leaseId
          ? renewal.renewedAt
          : (this.leaseRenewedAt.get(lease.leaseId) ??
            lease.expiresAt - PROJECT_EDIT_LEASE_TTL_MS)
      ])
    );
    const stored = leases.map((lease): StoredProjectEditLease => {
      const at = renewedAt.get(lease.leaseId)!;
      return {
        ...lease,
        renewedAt: at,
        expiresAt: Math.max(
          lease.expiresAt,
          at + PROJECT_EDIT_LEASE_TTL_MS + PROJECT_EDIT_LEASE_PERSIST_GAP_MS
        )
      };
    });
    const [first, ...additionalLeases] = stored;
    if (first) {
      // Keep the original single-lease shape readable during rolling updates.
      await this.roomContext.storage.put(ROOM_EDIT_LEASE_KEY, {
        ...first,
        ...(additionalLeases.length ? { additionalLeases } : {})
      } satisfies StoredProjectEditLeases);
    } else {
      await this.roomContext.storage.delete(ROOM_EDIT_LEASE_KEY);
    }
    this.editLeases = leases;
    this.leaseRenewedAt = renewedAt;
    this.persistedRenewedAt = new Map(renewedAt);
  }

  private async revokeEditLeases(
    matches: (lease: ProjectEditLease) => boolean,
    reason: 'expired' | 'released' | 'role-changed'
  ): Promise<void> {
    const lost = this.editLeases.filter(matches);
    if (!lost.length) return;
    await this.persistEditLeases(
      this.editLeases.filter((lease) => !lost.includes(lease))
    );
    for (const lease of lost) this.notifyLeaseHolder(lease, reason);
  }

  private async expireEditLease(now = Date.now()): Promise<void> {
    await this.revokeEditLeases((lease) => lease.expiresAt <= now, 'expired');
  }

  private async acquireEditLease(
    socket: WebSocket,
    connection: {
      clientId: string;
      userId: UserId;
      role: SharedProjectAccessRole;
      email?: string;
    }
  ): Promise<void> {
    if (!(await this.membershipStillAllowsAuthoring(connection))) {
      await this.revokeEditLeases(
        (lease) => lease.userId === connection.userId,
        'role-changed'
      );
      this.send(socket, { type: 'lease-denied', reason: 'read-only' });
      return;
    }
    await this.expireEditLease();
    // An encrypted room's leases do not exclude each other (ADR-024 slice
    // 5-6): the room orders envelopes by the version each builds on and
    // never merges, a stale one comes back as a conflict its browser merges,
    // and the account's write is fenced on the version it names. So the
    // owner and its editors each hold a lease and edit live together. The
    // lease still gates who submits: the role is read again when it is
    // granted, renewed and used, and enforcement (`leaseEnforced`) is as for
    // a plaintext room. A plaintext room keeps one author at a time.
    const competing =
      this.roomFormat === 2
        ? []
        : this.editLeases.filter((lease) => lease.userId !== connection.userId);
    if (competing.length) {
      this.send(socket, {
        type: 'lease-denied',
        reason: 'held',
        expiresAt: Math.max(...competing.map((lease) => lease.expiresAt))
      });
      return;
    }
    // After the reads above: a lease is never granted to an ended session.
    if (!(await this.sessionLiveForContent(socket))) return;
    const current = this.editLeases.find(
      (lease) => lease.clientId === connection.clientId
    );
    const lease: ProjectEditLease = {
      leaseId: current?.leaseId ?? `lease_${crypto.randomUUID()}`,
      projectId: this.projectId!,
      clientId: connection.clientId,
      userId: connection.userId,
      expiresAt: Date.now() + PROJECT_EDIT_LEASE_TTL_MS
    };
    await this.persistEditLeases(
      [...this.editLeases.filter((candidate) => candidate !== current), lease],
      {
        leaseId: lease.leaseId,
        renewedAt: lease.expiresAt - PROJECT_EDIT_LEASE_TTL_MS
      }
    );
    // Judged again after the write. A lease stored for a session that ended
    // meanwhile is not granted, and expires like a departed holder's.
    await this.sendIfSessionLive(socket, () => ({
      type: 'lease-granted',
      lease,
      renewIntervalMs: PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS
    }));
  }

  private async renewEditLease(
    socket: WebSocket,
    connection: {
      clientId: string;
      userId: UserId;
      role: SharedProjectAccessRole;
      email?: string;
    },
    leaseId: string
  ): Promise<void> {
    await this.expireEditLease();
    if (!(await this.membershipStillAllowsAuthoring(connection))) {
      await this.revokeEditLeases(
        (lease) => lease.userId === connection.userId,
        'role-changed'
      );
      this.send(socket, { type: 'lease-lost', reason: 'role-changed' });
      return;
    }
    // The membership read above can outlast the socket. A renewal the holder
    // can no longer receive is not acknowledged, so it must not extend the
    // lease either: storing it would let a departed holder's lease outlive
    // its last acknowledged expiry by more than the GAP bound after eviction.
    // Nor is one for a socket whose session ended meanwhile.
    if (!(await this.sessionLiveForContent(socket))) return;
    if (socket.readyState !== WebSocket.OPEN) return;
    const current = this.activeLease(
      connection.userId,
      connection.clientId,
      leaseId
    );
    if (!current) {
      this.send(socket, { type: 'lease-lost', reason: 'invalid' });
      return;
    }
    const now = Date.now();
    const lease = {
      ...current,
      expiresAt: now + PROJECT_EDIT_LEASE_TTL_MS
    };
    const leases = this.editLeases.map((candidate) =>
      candidate === current ? lease : candidate
    );
    // The lease set is unchanged, so storage needs the renewal only once its
    // stored one is GAP old: until then the stored expiry already covers
    // this acknowledgement (see StoredProjectEditLease).
    const persisted = this.persistedRenewedAt.get(lease.leaseId);
    if (
      persisted === undefined ||
      now - persisted >= PROJECT_EDIT_LEASE_PERSIST_GAP_MS
    ) {
      await this.persistEditLeases(leases, {
        leaseId: lease.leaseId,
        renewedAt: now
      });
    } else {
      this.editLeases = leases;
      this.leaseRenewedAt.set(lease.leaseId, now);
    }
    await this.sendIfSessionLive(socket, () => ({
      type: 'lease-granted',
      lease,
      renewIntervalMs: PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS
    }));
  }

  private async releaseEditLease(
    socket: WebSocket,
    connection: { clientId: string; userId: UserId },
    leaseId: string
  ): Promise<void> {
    await this.expireEditLease();
    const current = this.activeLease(
      connection.userId,
      connection.clientId,
      leaseId
    );
    if (!current) {
      this.send(socket, { type: 'lease-lost', reason: 'invalid' });
      return;
    }
    await this.revokeEditLeases((lease) => lease === current, 'released');
  }

  private activeLease(
    userId: UserId,
    clientId: string,
    leaseId: string | undefined
  ): ProjectEditLease | undefined {
    return this.editLeases.find(
      (lease) =>
        leaseId &&
        lease.expiresAt > Date.now() &&
        lease.leaseId === leaseId &&
        lease.projectId === this.projectId &&
        lease.clientId === clientId &&
        lease.userId === userId
    );
  }

  private matchesActiveLease(
    userId: UserId,
    clientId: string,
    leaseId: string | undefined
  ): boolean {
    return Boolean(this.activeLease(userId, clientId, leaseId));
  }

  private async currentConnectionRole(connection: {
    userId: UserId;
    role: SharedProjectAccessRole;
    email?: string;
  }): Promise<SharedProjectAccessRole | null> {
    if (!this.collaborationAccessAllowed(connection.role, connection.email)) {
      return null;
    }
    if (connection.role === 'owner' || !this.projectId || !this.roomEnv.DB) {
      return connection.role;
    }
    try {
      const role = await this.currentMemberRole(
        this.projectId,
        connection.userId
      );
      return role && this.collaborationAccessAllowed(role, connection.email)
        ? role
        : null;
    } catch {
      console.error('Collaboration access refresh failed.');
      return null;
    }
  }

  /** Membership and the owner's sharing preference are authoritative. */
  private async membershipStillAllowsAuthoring(connection: {
    userId: UserId;
    role: SharedProjectAccessRole;
    email?: string;
  }): Promise<boolean> {
    const role = await this.currentConnectionRole(connection);
    if (!role) {
      return false;
    }
    connection.role = role;
    return role === 'owner' || role === 'editor';
  }

  private async canAuthor(
    connection: {
      clientId: string;
      userId: UserId;
      role: SharedProjectAccessRole;
      email?: string;
    },
    leaseId: string | undefined,
    socket: WebSocket
  ): Promise<boolean> {
    if (
      this.roomFormat !== 2 &&
      isCloudflareFeatureEnabled(this.roomEnv, 'E2EE_PLAINTEXT_FROZEN')
    ) {
      this.send(socket, {
        type: 'error',
        code: 'permission-denied',
        message: new PlaintextProjectFrozenError().message
      });
      return false;
    }
    if (!(await this.membershipStillAllowsAuthoring(connection))) {
      this.send(socket, {
        type: 'error',
        code: 'permission-denied',
        message:
          connection.role === 'viewer'
            ? 'Viewers cannot change the collaboration document.'
            : 'Project membership no longer allows editing.'
      });
      return false;
    }
    if (!this.leaseEnforced(connection.email)) {
      return true;
    }
    await this.expireEditLease();
    if (
      this.matchesActiveLease(connection.userId, connection.clientId, leaseId)
    ) {
      return true;
    }
    this.send(socket, {
      type: 'error',
      code: 'lease-required',
      message: 'A matching active project edit lease is required.'
    });
    return false;
  }

  private notifyLeaseHolder(
    lease: ProjectEditLease,
    reason: 'expired' | 'released' | 'role-changed'
  ): void {
    for (const [socket, connection] of this.sockets) {
      if (
        connection.userId === lease.userId &&
        connection.clientId === lease.clientId
      ) {
        this.send(socket, { type: 'lease-lost', reason });
      }
    }
  }

  private async acceptInternalRoleUpdate(request: Request): Promise<Response> {
    if (request.headers.get('x-openzcad-internal-role-update') !== 'v1') {
      return new Response('Invalid project role update.', { status: 403 });
    }
    const projectId = new URL(request.url).searchParams.get('projectId');
    const userId = request.headers.get('x-openzcad-internal-user-id');
    const roleValue = request.headers.get('x-openzcad-internal-project-role');
    const ownerDisableValue = request.headers.get(
      'x-openzcad-internal-owner-collaboration-disabled'
    );
    const ownerDisabled = ownerDisableValue === 'v1';
    const role =
      roleValue === 'editor' || roleValue === 'viewer' ? roleValue : null;
    if (
      !projectId ||
      (ownerDisableValue !== null && !ownerDisabled) ||
      (!ownerDisabled && !userId) ||
      (ownerDisabled && (userId !== null || roleValue !== null)) ||
      (roleValue !== null && role === null) ||
      (this.projectId && this.projectId !== projectId)
    ) {
      return new Response('Invalid project role update.', { status: 400 });
    }
    await this.enqueueLeaseOperation(async () => {
      let removed = false;
      if (ownerDisabled) {
        await this.revokeEditLeases(() => true, 'role-changed');
        for (const [socket, connection] of this.sockets) {
          if (connection.role === 'owner') {
            continue;
          }
          socket.close(
            1008,
            'Project collaboration was disabled by the owner.'
          );
          this.removeSocket(socket, false);
        }
        await this.broadcastPresence();
        return;
      }
      if (role === null || role === 'viewer') {
        await this.revokeEditLeases(
          (lease) => lease.userId === userId,
          'role-changed'
        );
      }
      for (const [socket, connection] of this.sockets) {
        if (connection.userId !== userId) {
          continue;
        }
        if (role) {
          if (connection.role !== role) {
            connection.role = role;
            this.rememberSocket(socket, connection);
          }
        } else {
          this.send(socket, { type: 'lease-lost', reason: 'role-changed' });
          socket.close(1008, 'Project access was removed.');
          this.removeSocket(socket, false);
          removed = true;
        }
      }
      if (removed) {
        await this.broadcastPresence();
      }
    });
    return new Response(null, { status: 204 });
  }

  /**
   * Promotes a resolved document to latest and persists it. Callers check
   * {@link checkPersistedSize} first: in-memory state must not move ahead of
   * what storage will accept, or the room reverts to an older document the
   * next time it is evicted.
   */
  /**
   * `admit`, when given, is awaited after the commit's own reads and just
   * before the room changes, so nothing it decides can go stale (a socket's
   * session, {@link sessionLiveForContent}); false commits nothing.
   */
  private async commitDocument(
    document: ProjectDocument,
    dirtyHistoryVersions: ReadonlySet<number> = new Set(),
    admit?: () => Promise<boolean>
  ): Promise<boolean> {
    if (isCloudflareFeatureEnabled(this.roomEnv, 'E2EE_PLAINTEXT_FROZEN'))
      return false;
    if (this.roomEnv.DB) {
      const guard = meshDiscardCommitGuard(document);
      const allowed = await this.roomEnv.DB.prepare(
        `SELECT 1 AS allowed WHERE NOT EXISTS (
          SELECT 1 FROM project_copy_cleanup_claims WHERE project_id = ?
        )${guard.sql}`
      )
        .bind(document.projectId, ...guard.bindings)
        .first<{ allowed: number }>();
      if (allowed?.allowed !== 1) return false;
    }
    // Load the stored index first so the previous latest is only rewritten
    // when its history key is actually missing.
    if (this.historyVersions.length && !this.historyLoaded) {
      await this.ensureDocumentHistory();
    }
    // The last read the write depends on, so `admit` comes after it.
    await this.resolveRoomInstance();
    if (admit && !(await admit())) return false;
    const dirty = new Set<number>(dirtyHistoryVersions);
    const previousLatest = this.latestDocument;
    const previousHistory = new Map(this.documentHistory);
    if (previousLatest && previousLatest.version !== document.version) {
      this.documentHistory.set(previousLatest.version, previousLatest);
      // Its commit stored this version under its history key in the same
      // batch as `room:latest`; rewriting the unchanged value costs a row and
      // a full-document write per commit. Write it only when that key is not
      // known to exist (legacy state, a missing key, an unpersisted latest).
      if (!this.persistedHistoryVersions.has(previousLatest.version))
        dirty.add(previousLatest.version);
    }
    this.latestDocument = document;
    this.documentHistory.set(document.version, document);
    dirty.add(document.version);
    try {
      // History and instance are resolved above: no read precedes the write.
      await this.persistRoomState(dirty, false);
    } catch (error) {
      // A write that failed for any other reason must not leave the room
      // serving a document storage never took; the caller reports the failure.
      this.latestDocument = previousLatest;
      this.documentHistory = previousHistory;
      throw error;
    }
    return true;
  }

  private async documentOwnerMatches(
    document: ProjectDocument,
    connection: { userId: UserId; role: SharedProjectAccessRole }
  ): Promise<boolean> {
    if (this.roomEnv.DB) {
      const owner = await this.roomEnv.DB.prepare(
        "SELECT user_id, document_version FROM projects WHERE id = ? AND status != 'deleted'"
      )
        .bind(document.projectId)
        .first<{ user_id: string; document_version?: number }>();
      return (
        !!owner &&
        document.ownerUserId === owner.user_id &&
        document.version <=
          Math.max(
            owner.document_version ?? 0,
            this.latestDocument?.version ?? 0
          ) +
            MAX_DOCUMENT_VERSION_ADVANCE
      );
    }
    const owner =
      this.latestDocument?.ownerUserId ??
      (connection.role === 'owner' ? connection.userId : null);
    return (
      owner !== null &&
      document.ownerUserId === owner &&
      document.version <=
        (this.latestDocument?.version ?? 0) + MAX_DOCUMENT_VERSION_ADVANCE
    );
  }

  private async acceptHttpSnapshot(request: Request): Promise<Response> {
    const userId = request.headers.get('x-openzcad-user-id');
    const displayName = request.headers.get('x-openzcad-display-name');
    const email = request.headers.get('x-openzcad-user-email') ?? undefined;
    const role = trustedProjectRole(request.headers);
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (!userId || !displayName || !projectId || !role) {
      return new Response('Missing collaboration identity.', { status: 400 });
    }
    if (!this.collaborationAccessAllowed(role, email)) {
      return new Response('Collaboration access is disabled.', { status: 403 });
    }
    const encrypted = trustedAdmittedIdentity(request.headers);
    if (encrypted.format === 2) {
      return this.acceptEncryptedHttp(
        request,
        { userId: userId as UserId, role, email, ...encrypted },
        projectId
      );
    }
    if (this.roomFormat === 2) return rejectionResponse(formatMismatch(true));
    if (role === 'viewer') {
      return rejectionResponse({
        code: 'permission-denied',
        message: 'Viewers cannot change the collaboration document.'
      });
    }
    const body = await readSnapshotBody(request);
    if (body === null) {
      return oversizeSnapshotResponse();
    }
    let payload: {
      clientId?: string;
      baseVersion?: number | null;
      document?: ProjectDocument;
      leaseId?: string;
      conflictResolution?: 'keep-local';
      checkpointReason?: string;
      savedRevisionId?: string;
    };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      return new Response('Invalid collaboration snapshot.', { status: 400 });
    }
    if (
      !isRecord(payload) ||
      typeof payload.clientId !== 'string' ||
      !payload.clientId ||
      payload.clientId.length > 256 ||
      !payload.document ||
      (payload.checkpointReason !== undefined &&
        (typeof payload.checkpointReason !== 'string' ||
          payload.checkpointReason.length > MAX_CHECKPOINT_REASON_LENGTH)) ||
      (payload.savedRevisionId !== undefined &&
        (typeof payload.savedRevisionId !== 'string' ||
          payload.savedRevisionId.length > 256 ||
          (payload.checkpointReason === undefined &&
            payload.conflictResolution !== 'keep-local')))
    ) {
      return new Response('Invalid collaboration snapshot.', { status: 400 });
    }
    return this.enqueueLeaseOperation(() =>
      this.acceptHttpSnapshotPayload(
        userId as UserId,
        role,
        email,
        projectId,
        payload as {
          clientId: string;
          baseVersion?: number | null;
          document: ProjectDocument;
          leaseId?: string;
          conflictResolution?: 'keep-local';
          checkpointReason?: string;
          savedRevisionId?: string;
        },
        encrypted.credential
      )
    );
  }

  private async acceptHttpSnapshotPayload(
    userId: UserId,
    role: SharedProjectAccessRole,
    email: string | undefined,
    projectId: string,
    payload: {
      clientId: string;
      baseVersion?: number | null;
      document: ProjectDocument;
      leaseId?: string;
      conflictResolution?: 'keep-local';
      checkpointReason?: string;
      savedRevisionId?: string;
    },
    credential: E2eeRoomCredential | undefined
  ): Promise<Response> {
    if (this.erasing)
      return new Response('Project was erased.', { status: 410 });
    // The request waited for its body and for the room's queue: its session
    // is judged by the last read before anything is stored, or any room
    // content returned, as a socket's is (`sendIfSessionLive`).
    const admit = () => this.requestSessionLive(userId, credential);
    if (!(await this.membershipStillAllowsAuthoring({ userId, role, email }))) {
      return rejectionResponse({
        code: 'permission-denied',
        message: 'Project membership no longer allows editing.'
      });
    }
    if (this.leaseEnforced(email)) {
      await this.expireEditLease();
      if (!this.matchesActiveLease(userId, payload.clientId, payload.leaseId)) {
        return rejectionResponse({
          code: 'lease-required',
          message: 'A matching active project edit lease is required.'
        });
      }
    }
    if (this.projectId && this.projectId !== projectId) {
      return new Response('Room project mismatch.', { status: 409 });
    }
    const rejection = checkClientDocument(payload.document);
    if (rejection) {
      return rejectionResponse(rejection);
    }
    if (
      !(await this.documentOwnerMatches(payload.document, { userId, role }))
    ) {
      return rejectionResponse({
        code: 'document-invalid',
        message: 'Document owner or version does not match the project.'
      });
    }
    this.projectId = projectId;
    await this.restoreTrustedSourceArchives(userId, projectId);
    // The browser checked and normalized it (ADR-024 Phase 1).
    const submitted = payload.document;
    const document = reconcileCopiedImportSources(
      submitted,
      this.sourceArchives
    );
    if (document.projectId !== projectId) {
      return new Response('Document project mismatch.', { status: 400 });
    }
    await this.ensureDocumentHistory();
    const resolution =
      payload.conflictResolution === 'keep-local'
        ? resolveKeptCollaborationDocument(
            this.latestDocument,
            document,
            payload.baseVersion,
            payload.savedRevisionId
          )
        : resolveCollaborationDocument(
            this.latestDocument,
            document,
            payload.baseVersion === null || payload.baseVersion === undefined
              ? undefined
              : this.documentHistory.get(payload.baseVersion)
          );
    // A plain accept is judged by its commit below.
    if (
      (resolution.kind !== 'accept' ||
        payload.checkpointReason !== undefined) &&
      !(await admit())
    )
      return sessionEndedResponse();
    if (resolution.kind === 'invalid') {
      return rejectionResponse({
        code: 'document-invalid',
        message: resolution.message
      });
    }
    if (resolution.kind === 'conflict') {
      return Response.json(
        {
          type: 'conflict',
          document: resolution.document,
          ...(resolution.base ? { base: resolution.base } : {})
        },
        { status: 409 }
      );
    }
    if (payload.checkpointReason !== undefined) {
      // A save point names the clicked model, not a newer graph the room
      // already holds. History bookkeeping may be retained from the room.
      const model = (value: ProjectDocument) => ({
        ...value,
        derived: null,
        version: 0,
        revisions: [],
        checkpoints: []
      });
      if (!sameJson(model(resolution.document), model(document))) {
        return Response.json(
          {
            type: 'conflict',
            document: this.latestDocument ?? resolution.document
          },
          { status: 409 }
        );
      }
      let checkpoint: ProjectDocument;
      if (payload.savedRevisionId === undefined) {
        // A pre-Phase 1 client leaves the save point to the room; kept for
        // one release.
        checkpoint = createAdvancingSavePoint(
          withoutDerivedProjection(resolution.document),
          payload.checkpointReason
        );
      } else {
        // The browser appended the save point (ADR-024 Phase 1). It names the
        // exact lineage it was minted on, so anything else the room holds is
        // a conflict the browser rebases and resubmits.
        if (resolution.document !== document) {
          return Response.json(
            {
              type: 'conflict',
              document: this.latestDocument ?? resolution.document
            },
            { status: 409 }
          );
        }
        checkpoint = withoutDerivedProjection(document);
        const invalid = roomSavePointError(
          checkpoint,
          payload.savedRevisionId,
          payload.checkpointReason,
          this.latestDocument
        );
        if (invalid) return rejectionResponse(invalid);
      }
      const oversize =
        checkClientDocument(checkpoint) ?? checkPersistedSize(checkpoint);
      if (oversize) return rejectionResponse(oversize);
      let denied: Response | null = null;
      const recheckAuthor = async () => {
        if (
          this.erasing ||
          !(await this.membershipStillAllowsAuthoring({ userId, role, email }))
        ) {
          denied = rejectionResponse({
            code: 'permission-denied',
            message: 'Project membership no longer allows editing.'
          });
        } else if (this.leaseEnforced(email)) {
          await this.expireEditLease();
          if (
            !this.matchesActiveLease(userId, payload.clientId, payload.leaseId)
          ) {
            denied = rejectionResponse({
              code: 'lease-required',
              message: 'A matching active project edit lease is required.'
            });
          }
        }
        if (!denied && !(await admit())) denied = sessionEndedResponse();
        if (denied) throw new Error('Checkpoint authorization changed.');
      };
      try {
        const published = await new D1R2PersistenceService(
          this.roomEnv
        ).storeCollaborationCheckpoint(
          userId,
          checkpoint,
          recheckAuthor,
          () => this.commitDocument(checkpoint, new Set(), admit),
          { sessionGuard: this.requestSessionGuard(userId, credential) }
        );
        if (!published && !(await admit())) return sessionEndedResponse();
        if (!published)
          return rejectionResponse({
            code: 'document-invalid',
            message:
              'The project or one of its imported sources is being removed.'
          });
      } catch (error) {
        if (denied) return denied;
        if (error instanceof ProjectNotFoundError) {
          if (!(await admit())) return sessionEndedResponse();
          return rejectionResponse({
            code: 'permission-denied',
            message: 'Project membership no longer allows editing.'
          });
        }
        if (error instanceof RevisionIdCollisionError) {
          return rejectionResponse({
            code: 'document-invalid',
            message: error.message
          });
        }
        return rejectionResponse({
          code: 'internal',
          message:
            'The named checkpoint could not be stored. Your current room document is unchanged.'
        });
      }
      await this.broadcast({
        type: 'document',
        clientId: payload.clientId,
        document: checkpoint
      }).catch(() => {
        // Both durable writes already won. Socket delivery must not turn the
        // initiating client's committed save into an unacknowledged request.
        console.error('Checkpoint broadcast failed after durable publication.');
      });
      return Response.json({
        type: 'ack',
        version: checkpoint.version,
        document: checkpoint
      });
    }
    if (resolution.kind === 'accept') {
      const oversize = checkPersistedSize(resolution.document);
      if (oversize) {
        return rejectionResponse(oversize);
      }
      if (!(await this.commitDocument(resolution.document, new Set(), admit))) {
        if (!(await admit())) return sessionEndedResponse();
        return rejectionResponse({
          code: 'document-invalid',
          message:
            'The project or one of its imported sources is being removed.'
        });
      }
      await this.broadcast({
        type: 'document',
        clientId: payload.clientId,
        document: resolution.document
      });
    }
    return Response.json(
      ackFor(
        resolution.document,
        submitted,
        document !== submitted ||
          (payload.conflictResolution === 'keep-local' &&
            payload.savedRevisionId !== undefined)
      )
    );
  }

  // --- End-to-end encrypted projects (ADR-024 Phase 4, slice 4-9) ---------

  /**
   * The account's encrypted version store. This package has none: the
   * Worker's room (`apps/web/worker/e2eeRoom.ts`) supplies it, and a room
   * without one refuses every encrypted request.
   */
  protected e2eeAccount(_env: CloudflareEnv): E2eeRoomAccount | null {
    return null;
  }

  // --- The session a socket or ticket was admitted under -------------------

  /**
   * Whether `credential` is still a live session of `userId`: present,
   * unexpired by the database's clock, not revoked, a permitted native
   * client, and its account not being erased. This package cannot judge
   * that: the Worker's room (`apps/web/worker/e2eeRoom.ts`) answers with
   * the liveness predicate its encrypted writes use. Without it no session
   * is live, so outside development auth the room refuses every ticket and
   * ends every socket (fail closed).
   */
  protected sessionLive(
    _env: CloudflareEnv,
    _credential: E2eeRoomCredential,
    _userId: UserId
  ): Promise<boolean> {
    return Promise.resolve(false);
  }

  /**
   * {@link sessionLive} as a SQL condition, for a write whose own statement
   * can carry it. The Worker's room supplies it; without it no session is
   * live (fail closed).
   */
  protected sessionWriteGuard(
    _env: CloudflareEnv,
    _credential: E2eeRoomCredential,
    _userId: UserId
  ): WriteSessionGuard {
    return { sql: '0', bindings: [] };
  }

  /**
   * Whether the session an HTTP request reached the room under is live now.
   * Never a cached verdict: the request is about to commit or answer once.
   * One without a credential is refused outside development auth, since the
   * Worker names the session of every request it forwards.
   */
  private async requestSessionLive(
    userId: UserId,
    credential: E2eeRoomCredential | undefined
  ): Promise<boolean> {
    if (this.developmentAuth()) return true;
    return (
      !!credential && (await this.sessionLive(this.roomEnv, credential, userId))
    );
  }

  /** {@link requestSessionLive} for a D1 write's own statement. */
  private requestSessionGuard(
    userId: UserId,
    credential: E2eeRoomCredential | undefined
  ): WriteSessionGuard | undefined {
    if (this.developmentAuth()) return undefined;
    return credential
      ? this.sessionWriteGuard(this.roomEnv, credential, userId)
      : { sql: '0', bindings: [] };
  }

  /** Development auth has no session rows; its sockets are never ended. */
  private developmentAuth(): boolean {
    return (
      this.roomEnv.ENVIRONMENT === 'development' &&
      this.roomEnv.AUTH_MODE === 'development'
    );
  }

  /**
   * Whether an open socket's admitting session is still live, read from the
   * database at most once per {@link SOCKET_SESSION_RECHECK_MS} per session.
   * When it is not, closes the socket and returns false; the caller removes
   * it. A session that ended closes with
   * {@link COLLABORATION_SESSION_ENDED_CLOSE_CODE}, which the browser does
   * not retry. A socket admitted before the room recorded sessions (no
   * credential) and a check that failed close as retryable, so the browser
   * reconnects and is admitted, or refused, afresh.
   */
  private async socketSessionLive(
    socket: WebSocket,
    identity: { userId: UserId; credential?: E2eeRoomCredential }
  ): Promise<boolean> {
    if (this.developmentAuth()) return true;
    const { credential, userId } = identity;
    if (!credential) {
      socket.close(1012, 'Reconnect to keep collaborating.');
      return false;
    }
    if (this.sessionVerdictFresh(identity)) return true;
    const key = sessionVerdictKey(userId, credential);
    const now = Date.now();
    let entry = this.sessionVerdicts.get(key);
    if (!entry?.pending) {
      if (!entry && this.sessionVerdicts.size >= MAX_SOCKET_SESSION_VERDICTS) {
        for (const [stale, verdict] of this.sessionVerdicts) {
          if (!verdict.pending) this.sessionVerdicts.delete(stale);
        }
      }
      entry = {
        checkedAt: now,
        pending: this.sessionLive(this.roomEnv, credential, userId)
      };
      this.sessionVerdicts.set(key, entry);
    }
    const checking = entry;
    let live: boolean | null;
    try {
      live = await checking.pending!;
    } catch {
      live = null;
    }
    if (this.sessionVerdicts.get(key) === checking) {
      if (live) {
        this.sessionVerdicts.set(key, { checkedAt: checking.checkedAt });
      } else {
        this.sessionVerdicts.delete(key);
      }
    }
    if (live) return true;
    if (live === null) {
      console.error('Collaboration session check failed.');
      socket.close(1011, 'Collaboration session could not be verified.');
    } else {
      socket.close(
        COLLABORATION_SESSION_ENDED_CLOSE_CODE,
        'Your session ended. Sign in again to keep collaborating.'
      );
    }
    return false;
  }

  /**
   * {@link socketSessionLive} where queued work is about to commit or send
   * room content. A frame's own check may have passed on a cached verdict
   * just before its session ended, and the operation can then wait in the
   * room's queue, or on its own reads, past the verdict's window. Callers
   * await this last, after every other await, and then change room state or
   * send synchronously; it reuses the verdict only while it is still inside
   * its window and removes the socket when the session ended.
   */
  private async sessionLiveForContent(socket: WebSocket): Promise<boolean> {
    const connection = this.sockets.get(socket);
    if (!connection) return false;
    if (await this.socketSessionLive(socket, connection)) return true;
    this.removeSocket(socket);
    return false;
  }

  /**
   * Whether a settled verdict that the session is live is still inside its
   * {@link SOCKET_SESSION_RECHECK_MS} window now, judged synchronously.
   */
  private sessionVerdictFresh(identity: {
    userId: UserId;
    credential?: E2eeRoomCredential;
  }): boolean {
    if (this.developmentAuth()) return true;
    if (!identity.credential) return false;
    const entry = this.sessionVerdicts.get(
      sessionVerdictKey(identity.userId, identity.credential)
    );
    return (
      !!entry &&
      !entry.pending &&
      Date.now() - entry.checkedAt < SOCKET_SESSION_RECHECK_MS
    );
  }

  /**
   * Sends a frame that carries room content (an ack, `lease-granted`,
   * state, a conflict) after the work that produced it awaited anything.
   *
   * One rule keeps every queued socket path from acting on a session
   * verdict that went stale while it waited:
   * (a) before a mutation, the session is judged after every network or
   *     D1 read the mutation depends on, and the room then changes with no
   *     await between ({@link commitDocument}'s `admit`, and the lease
   *     paths' check before they persist);
   * (b) before every content-bearing send that follows an await, the
   *     session is judged again here. A verdict still inside its window
   *     sends at once. An expired one is read afresh, and the frame is
   *     built and sent with no await between, or not at all when the
   *     session ended: the socket is then closed (4401) and removed.
   *
   * A mutation already made under the session stays made when its reply
   * is withheld (other members still receive it); the holder's socket is
   * gone, exactly as when it disconnects. Returns whether it sent.
   */
  private async sendIfSessionLive(
    socket: WebSocket,
    frame: () => CollaborationServerMessage | E2eeCollaborationServerMessage
  ): Promise<boolean> {
    const connection = this.sockets.get(socket);
    if (!connection) return false;
    if (
      !this.sessionVerdictFresh(connection) &&
      !(await this.sessionLiveForContent(socket))
    )
      return false;
    this.send(socket, frame());
    return true;
  }

  /** The room's sequencer, while encrypted projects are open to `email`. */
  private async encryptedSequencer(
    email?: string
  ): Promise<E2eeRoomSequencer | null> {
    if (!isE2eeProjectsEnabled(this.roomEnv, email) || !this.projectId)
      return null;
    if (this.e2eeAccountState === undefined)
      this.e2eeAccountState = this.e2eeAccount(this.roomEnv);
    if (!this.e2eeAccountState) return null;
    const storage = this.roomContext.storage;
    this.e2eeLedgerState ??= new E2eeRoomLedger({
      get: (key) => storage.get(key),
      put: (entries) => storage.put(entries),
      delete: (keys) => storage.delete(keys)
    });
    await this.e2eeLedgerState.load();
    return new E2eeRoomSequencer(
      this.e2eeAccountState,
      this.e2eeLedgerState,
      this.projectId
    );
  }

  /** A plaintext request to an encrypted project's room. */
  private plaintextRefusal(): Response | null {
    return this.roomFormat === 2
      ? new Response(formatMismatch(true).message, { status: 409 })
      : null;
  }

  /**
   * Admits an encrypted request and records the room's format. A room that
   * already holds plaintext versions never relays envelopes. The caller
   * holds the room queue.
   */
  private async enterEncryptedRoom(
    projectId: string,
    email?: string
  ): Promise<Response | null> {
    if (
      !isE2eeProjectsEnabled(this.roomEnv, email) ||
      (this.e2eeAccountState ??= this.e2eeAccount(this.roomEnv)) === null
    ) {
      return new Response(
        'Encrypted projects are not available for this account.',
        { status: 403 }
      );
    }
    if (this.roomFormat === 2 && this.projectId === projectId) return null;
    if (this.latestDocument || this.historyVersions.length) {
      return new Response(formatMismatch(false).message, { status: 409 });
    }
    this.roomFormat = 2;
    this.projectId = projectId;
    await this.persistRoomState();
    return null;
  }

  private async sendEncryptedState(
    socket: WebSocket,
    clientId: string,
    userId: UserId,
    role: SharedProjectAccessRole
  ): Promise<void> {
    await this.enqueueLeaseOperation(() =>
      this.writeEncryptedState(socket, clientId, userId, role)
    );
  }

  /** `sendEncryptedState` for a caller that already holds the room queue. */
  private async writeEncryptedState(
    socket: WebSocket,
    clientId: string,
    userId: UserId,
    role: SharedProjectAccessRole
  ): Promise<void> {
    // Every member reads the room (slice 5-6); who may write is checked on
    // each submission.
    const sequencer = await this.encryptedSequencer(
      this.sockets.get(socket)?.email
    );
    const current = await sequencer?.sync();
    const head = sequencer?.head;
    if (!current || !head) {
      socket.close(1008, 'This encrypted project cannot use the room.');
      this.removeSocket(socket);
      return;
    }
    // Judged after the head's reads, not when the frame that asked for it
    // arrived.
    await this.sendIfSessionLive(socket, () => ({
      type: 'e2ee-state',
      members: this.members(),
      role,
      lease:
        this.editLeases.find(
          (lease) => lease.userId === userId && lease.clientId === clientId
        ) ?? null,
      head,
      keyEpoch: current.keyEpoch
    }));
  }

  /**
   * Role notices (ADR-024 slice 5-6). A Commit, or a member's departure,
   * may have moved the Worker's mirror of the MLS roles, which the Commit
   * route updates in the Commit's own batch. Each member socket's role is
   * read again: a member no longer listed (removed, or gone by its own
   * SelfRemove) hears `lease-lost` and is closed; a demoted editor loses
   * its lease and hears `lease-lost` (`role-changed`), on which its browser
   * stops submitting and shows the read-only UI; a promoted viewer gets a
   * fresh `e2ee-state` and may take a lease. Submissions re-check the role
   * anyway (`canAuthor`); this is how a browser hears of it at once. The
   * owner never changes on an encrypted project. The caller holds the room
   * queue.
   */
  private async refreshEncryptedRoles(): Promise<void> {
    const roles = new Map<UserId, SharedProjectAccessRole | null>();
    const changed: Array<{
      socket: WebSocket;
      connection: CollaborationSocketConnection;
      previous: SharedProjectAccessRole;
    }> = [];
    for (const [socket, connection] of Array.from(this.sockets.entries())) {
      if (connection.role === 'owner') continue;
      let role = roles.get(connection.userId);
      if (role === undefined) {
        role = await this.currentConnectionRole(connection);
        roles.set(connection.userId, role);
      }
      if (role === connection.role) continue;
      changed.push({ socket, connection, previous: connection.role });
      if (role) {
        connection.role = role;
        this.rememberSocket(socket, connection);
      }
    }
    if (changed.length === 0) return;
    const cannotWrite = new Set(
      [...roles].filter(([, role]) => role !== 'editor').map(([id]) => id)
    );
    const kept = this.editLeases.filter(
      (lease) => !cannotWrite.has(lease.userId)
    );
    if (kept.length !== this.editLeases.length) {
      await this.persistEditLeases(kept);
    }
    let removed = false;
    for (const { socket, connection, previous } of changed) {
      const role = roles.get(connection.userId) ?? null;
      if (!role) {
        this.send(socket, { type: 'lease-lost', reason: 'role-changed' });
        socket.close(1008, 'Project access was removed.');
        this.removeSocket(socket, false);
        removed = true;
      } else if (role === 'viewer') {
        this.send(socket, { type: 'lease-lost', reason: 'role-changed' });
      } else if (previous === 'viewer') {
        // Sends the head only while the socket's session is live.
        await this.writeEncryptedState(
          socket,
          connection.clientId,
          connection.userId,
          role
        );
      }
    }
    if (removed) await this.broadcastPresence();
  }

  private async submitEncrypted(
    writer: E2eeRoomWriter & { email?: string },
    version: unknown,
    revisionId: string | null
  ): Promise<E2eeRoomOutcome> {
    const sequencer =
      this.roomFormat === 2
        ? await this.encryptedSequencer(writer.email)
        : null;
    return sequencer
      ? sequencer.submit(writer, version, revisionId)
      : {
          kind: 'error',
          rejection: {
            code: 'permission-denied',
            message: 'Encrypted projects are not available for this account.'
          }
        };
  }

  private async acceptEncryptedDocument(
    socket: WebSocket,
    clientId: string,
    version: unknown,
    leaseId?: string
  ): Promise<void> {
    await this.enqueueLeaseOperation(async () => {
      const connection = this.sockets.get(socket);
      if (!connection || !(await this.canAuthor(connection, leaseId, socket))) {
        return;
      }
      // The account's write is fenced on this session in SQL; checking
      // first spares it a write that would be refused.
      if (!(await this.sessionLiveForContent(socket))) return;
      const outcome = await this.submitEncrypted(connection, version, null);
      // A conflict hands back the room's head: the reply is judged again
      // after the submission's reads. An accepted version (written under
      // this session, fenced in SQL) still reaches the other members below.
      if (outcome.kind === 'error') {
        await this.sendIfSessionLive(socket, () => ({
          type: 'error',
          ...outcome.rejection
        }));
        return;
      }
      if (outcome.kind === 'conflict') {
        const { kind: _kind, ...frame } = outcome;
        await this.sendIfSessionLive(socket, () => ({
          type: 'e2ee-conflict',
          ...frame
        }));
        return;
      }
      await this.sendIfSessionLive(socket, () => ({
        type: 'e2ee-ack',
        record: outcome.record
      }));
      const head = this.e2eeLedgerState?.latest;
      if (outcome.advanced && head) {
        await this.broadcast(
          { type: 'e2ee-document', clientId, head: roomHead(head) },
          socket
        );
      }
    });
  }

  /**
   * `POST …/collaboration` for an encrypted project: a submission too large
   * for a socket frame, or, with `revisionId`, a named save written through
   * the encrypted revision path (never `storeCollaborationCheckpoint`).
   */
  private async acceptEncryptedHttp(
    request: Request,
    writer: E2eeRoomWriter & { userId: UserId; email?: string },
    projectId: string
  ): Promise<Response> {
    if (writer.role === 'viewer') {
      return rejectionResponse({
        code: 'permission-denied',
        message: 'Viewers cannot change the collaboration document.'
      });
    }
    const body = await readSnapshotBody(request);
    if (body === null) return oversizeSnapshotResponse();
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return new Response('Invalid collaboration snapshot.', { status: 400 });
    }
    if (
      !isRecord(payload) ||
      typeof payload.clientId !== 'string' ||
      !payload.clientId ||
      payload.clientId.length > 256 ||
      (payload.leaseId !== undefined && typeof payload.leaseId !== 'string') ||
      (payload.revisionId !== undefined &&
        (typeof payload.revisionId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,200}$/.test(payload.revisionId)))
    ) {
      return new Response('Invalid collaboration snapshot.', { status: 400 });
    }
    const clientId = payload.clientId;
    const leaseId = payload.leaseId;
    const revisionId = payload.revisionId ?? null;
    return this.enqueueLeaseOperation(async () => {
      if (this.erasing)
        return new Response('Project was erased.', { status: 410 });
      if (this.projectId && this.projectId !== projectId) {
        return new Response('Room project mismatch.', { status: 409 });
      }
      const formatRefusal = await this.enterEncryptedRoom(
        projectId,
        writer.email
      );
      if (formatRefusal) return formatRefusal;
      if (!(await this.membershipStillAllowsAuthoring({ ...writer }))) {
        return rejectionResponse({
          code: 'permission-denied',
          message: 'Project membership no longer allows editing.'
        });
      }
      if (this.leaseEnforced(writer.email)) {
        await this.expireEditLease();
        if (!this.matchesActiveLease(writer.userId, clientId, leaseId)) {
          return rejectionResponse({
            code: 'lease-required',
            message: 'A matching active project edit lease is required.'
          });
        }
      }
      const outcome = await this.submitEncrypted(
        writer,
        payload.version,
        revisionId
      );
      if (outcome.kind === 'error') return rejectionResponse(outcome.rejection);
      if (outcome.kind === 'conflict') {
        const { kind: _kind, ...frame } = outcome;
        return Response.json(
          {
            type: 'e2ee-conflict',
            ...frame
          } satisfies E2eeCollaborationServerMessage,
          { status: 409 }
        );
      }
      const head = this.e2eeLedgerState?.latest;
      if (outcome.advanced && head) {
        await this.broadcast({
          type: 'e2ee-document',
          clientId,
          head: roomHead(head)
        }).catch(() => {
          // The account write already won; delivery must not undo the ack.
          console.error('Encrypted room broadcast failed after the write.');
        });
      }
      return Response.json({
        type: 'e2ee-ack',
        record: outcome.record
      } satisfies E2eeCollaborationServerMessage);
    });
  }

  /**
   * Internal: the Worker tells the room that a Commit moved the project's
   * group to a new epoch (`epoch`), that the account's head moved outside
   * the room (`head`), or that a member left (`members`, slice 5-6).
   * Connected browsers hear about it at once; after a Commit or a departure
   * each member socket's role is read again (`refreshEncryptedRoles`).
   */
  private async acceptInternalE2eeNotice(request: Request): Promise<Response> {
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (
      request.method !== 'POST' ||
      request.headers.get('x-openzcad-internal-e2ee-notice') !== 'v1' ||
      !projectId ||
      (this.projectId !== null && this.projectId !== projectId)
    ) {
      return new Response('Invalid encrypted room notice.', { status: 403 });
    }
    const body = await readSnapshotBody(request, 1024);
    let notice: unknown;
    try {
      notice = JSON.parse(body ?? '');
    } catch {
      notice = null;
    }
    if (
      !isRecord(notice) ||
      (notice.kind !== 'epoch' &&
        notice.kind !== 'head' &&
        notice.kind !== 'members') ||
      (notice.kind === 'epoch' &&
        (!Number.isSafeInteger(notice.keyEpoch) ||
          (notice.keyEpoch as number) < 0))
    ) {
      return new Response('Invalid encrypted room notice.', { status: 400 });
    }
    return this.enqueueLeaseOperation(async () => {
      // Only a room that serves the project to someone has anyone to tell.
      if (this.roomFormat !== 2 || this.sockets.size === 0) {
        return new Response(null, { status: 204 });
      }
      if (notice.kind === 'members') {
        await this.refreshEncryptedRoles();
        return new Response(null, { status: 204 });
      }
      if (notice.kind === 'epoch') {
        // A Commit may change roles or drop members (slices 5-4, 5-5).
        await this.refreshEncryptedRoles();
        await this.broadcast({
          type: 'e2ee-epoch',
          keyEpoch: notice.keyEpoch as number
        });
        return new Response(null, { status: 204 });
      }
      const sequencer = await this.encryptedSequencer(
        Array.from(this.sockets.values())[0]?.email
      );
      const synced = await sequencer?.sync();
      const head = sequencer?.head;
      if (synced?.moved && head) {
        await this.broadcast({
          type: 'e2ee-document',
          clientId: 'account',
          head
        });
      }
      return new Response(null, { status: 204 });
    });
  }

  /**
   * Internal (ADR-024 slice 7-1): a plaintext project moving to encrypted
   * storage. `lock`, when staging begins: every plaintext connection closes
   * and pending socket tickets and edit leases go, so nothing the room
   * holds moves on while the owner's browser stages. `purge`, after the
   * cutover: every plaintext key goes (the latest document, its history,
   * the copied-source journal, edit leases, tickets, the legacy layout and
   * the index), so the room can relay the encrypted project's ciphertext.
   * Both are idempotent; an encrypted room has no plaintext to drop.
   *
   * Slice 7-3, the beta-only reverse path, sends `format: 2`: an encrypted
   * project turning back into plaintext. `lock` then closes the encrypted
   * room's connections and drops its tickets and edit leases (its writes go
   * to the account's version log as they happen, so it holds nothing
   * unsaved); `purge`, after that cutover, drops every key of the room's
   * encrypted ledger and its format, so it can serve the plaintext project.
   * A plaintext room asked either with `format: 2` has nothing encrypted
   * to drop.
   */
  private async acceptInternalMigration(request: Request): Promise<Response> {
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (
      request.method !== 'POST' ||
      request.headers.get('x-openzcad-internal-migration') !== 'v1' ||
      !projectId ||
      (this.projectId !== null && this.projectId !== projectId)
    ) {
      return new Response('Invalid room migration request.', { status: 403 });
    }
    const body = await readSnapshotBody(request, 1024);
    let action: unknown;
    let format: unknown;
    try {
      ({ action, format } = JSON.parse(body ?? '') as {
        action?: unknown;
        format?: unknown;
      });
    } catch {
      action = null;
    }
    if (action !== 'lock' && action !== 'purge') {
      return new Response('Invalid room migration request.', { status: 400 });
    }
    if (format === 2) {
      return this.enqueueLeaseOperation(() =>
        this.reverseEncryptedRoom(action)
      );
    }
    return this.enqueueLeaseOperation(async () => {
      if (this.roomFormat === 2) return new Response(null, { status: 204 });
      for (const socket of this.roomContext.getWebSockets()) {
        socket.close(4003, 'This project is moving to encrypted storage.');
      }
      this.sockets.clear();
      this.presence.clear();
      this.editLeases = [];
      if (action === 'lock') {
        await this.roomContext.storage.delete([
          ROOM_SOCKET_TICKETS_KEY,
          ROOM_EDIT_LEASE_KEY
        ]);
        // The version the room holds (slice 7-2): one newer than the
        // account's head is an edit no checkpoint saved yet, which a
        // migration must not leave behind.
        return Response.json({
          latestVersion: this.latestDocument?.version ?? null
        });
      }
      const history = new Set<number>([
        ...this.historyVersions,
        ...this.documentHistory.keys()
      ]);
      this.latestDocument = null;
      this.documentHistory.clear();
      this.persistedHistoryVersions.clear();
      this.historyVersions = [];
      this.historyLoaded = false;
      this.sourceArchives = [];
      this.sourceCopyPublicationStarted = false;
      // The index goes last: a failed delete leaves keys it still names.
      await this.roomContext.storage.delete([
        ROOM_LATEST_KEY,
        ...Array.from(history, historyKey),
        LEGACY_ROOM_STATE_KEY,
        ROOM_SOURCE_ARCHIVES_KEY,
        ROOM_EDIT_LEASE_KEY,
        ROOM_SOCKET_TICKETS_KEY
      ]);
      await this.roomContext.storage.delete(ROOM_META_KEY);
      return new Response(null, { status: 204 });
    });
  }

  /**
   * Slice 7-3: locks or purges an encrypted room whose project turns back
   * into plaintext. The caller holds the room queue.
   */
  private async reverseEncryptedRoom(
    action: 'lock' | 'purge'
  ): Promise<Response> {
    if (this.roomFormat !== 2) {
      return action === 'lock'
        ? Response.json({ latestVersion: null })
        : new Response(null, { status: 204 });
    }
    for (const socket of this.roomContext.getWebSockets()) {
      socket.close(4003, 'This project is leaving encrypted storage.');
    }
    this.sockets.clear();
    this.presence.clear();
    this.editLeases = [];
    if (action === 'lock') {
      await this.roomContext.storage.delete([
        ROOM_SOCKET_TICKETS_KEY,
        ROOM_EDIT_LEASE_KEY
      ]);
      return Response.json({ latestVersion: null });
    }
    // Every key the encrypted room wrote: its ledger, index, tickets and
    // leases. Nothing plaintext lives here, and the next plaintext
    // connection starts the room afresh.
    this.latestDocument = null;
    this.documentHistory.clear();
    this.persistedHistoryVersions.clear();
    this.historyVersions = [];
    this.historyLoaded = false;
    this.roomFormat = null;
    this.e2eeLedgerState = null;
    await this.roomContext.storage.deleteAll();
    return new Response(null, { status: 204 });
  }

  /**
   * Writes the room index plus whichever documents changed. Each document owns
   * a key, so no single value grows with history depth; `put` takes them as one
   * batch so the index never advertises a version its key is missing.
   * `resolve` false is for a caller that already loaded the history and ran
   * {@link resolveRoomInstance}, so the write follows its own checks with
   * no read between.
   */
  private async persistRoomState(
    dirtyHistoryVersions: ReadonlySet<number> = new Set(),
    resolve = true
  ): Promise<void> {
    if (resolve) {
      if (this.historyVersions.length && !this.historyLoaded) {
        await this.ensureDocumentHistory();
      }
      await this.resolveRoomInstance();
    }
    const evicted = this.trimHistory();
    const entries: Record<string, unknown> = {};
    for (const version of dirtyHistoryVersions) {
      const document = this.documentHistory.get(version);
      if (document) {
        entries[historyKey(version)] = document;
      }
    }
    if (this.latestDocument) {
      entries[ROOM_LATEST_KEY] = this.latestDocument;
    }
    const meta = {
      schema: ROOM_STORAGE_SCHEMA,
      projectId: this.projectId,
      ...(this.instanceId ? { instanceId: this.instanceId } : {}),
      latestVersion: this.latestDocument?.version ?? null,
      historyVersions: Array.from(this.documentHistory.keys()).sort(
        (left, right) => left - right
      ),
      ...(this.roomFormat === 2 ? { format: 2 as const } : {})
    } satisfies RoomMeta;
    entries[ROOM_META_KEY] = meta;
    await this.roomContext.storage.put(entries);
    // Keep the in-memory index in step with the one just stored. Left at its
    // load-time value, an evicted version would stay listed, and source
    // cleanup would report retained history unavailable from then on.
    this.historyVersions = meta.historyVersions;
    for (const version of dirtyHistoryVersions) {
      if (this.documentHistory.has(version))
        this.persistedHistoryVersions.add(version);
    }
    for (const version of evicted)
      this.persistedHistoryVersions.delete(version);
    // Deleting after the index no longer references these keys keeps a failed
    // delete a storage leak rather than a dangling history version.
    if (evicted.length > 0) {
      await this.roomContext.storage.delete(evicted.map(historyKey));
    }
  }

  /**
   * The first state stored for a project records which instance of it
   * (migration 0056) the room serves. Fail closed: state is never stored,
   * or acknowledged, without its instance once instances exist, since a
   * delayed erasure of an earlier instance could not tell it apart.
   */
  private async resolveRoomInstance(): Promise<void> {
    if (!this.projectId || this.instanceId || !this.roomEnv.DB) return;
    if (!(await isProjectInstanceReady(this.roomEnv.DB))) return;
    const instance = await projectInstanceId(this.roomEnv.DB, this.projectId);
    if (!instance) {
      throw new ArtifactStorageError(
        'This project could not be identified; its room keeps no state.'
      );
    }
    this.instanceId = instance;
  }

  /** Drops the oldest history entries, returning the versions to unlink. */
  private trimHistory(): number[] {
    const versions = Array.from(this.documentHistory.keys()).sort(
      (left, right) => left - right
    );
    const evicted = versions.slice(
      0,
      Math.max(0, versions.length - MAX_ROOM_HISTORY)
    );
    for (const version of evicted) {
      this.documentHistory.delete(version);
    }
    return evicted;
  }

  private members(): CollaborationMember[] {
    return Array.from(this.sockets.values()).map((connection) => ({
      clientId: connection.clientId,
      userId: connection.userId,
      displayName: connection.displayName,
      status:
        this.presence.get(connection.clientId) === 'idle' ? 'idle' : 'active'
    }));
  }

  private rememberSocket(
    socket: WebSocket,
    connection: CollaborationSocketConnection,
    status: 'active' | 'idle' = this.presence.get(connection.clientId) ===
    'idle'
      ? 'idle'
      : 'active'
  ): void {
    this.sockets.set(socket, connection);
    this.presence.set(connection.clientId, status);
    roomWebSocket(socket).serializeAttachment({
      schema: 1,
      ...connection,
      presence: status
    } satisfies CollaborationSocketAttachment);
  }

  private send(
    socket: WebSocket,
    message: CollaborationServerMessage | E2eeCollaborationServerMessage
  ): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  private async broadcast(
    message: CollaborationServerMessage | E2eeCollaborationServerMessage,
    except?: WebSocket,
    roles = new Map<UserId, SharedProjectAccessRole | null>()
  ): Promise<void> {
    let removed = false;
    let encoded: string | undefined;
    for (const [socket, connection] of Array.from(this.sockets.entries())) {
      let role = roles.get(connection.userId);
      if (role === undefined) {
        role = await this.currentConnectionRole(connection);
        roles.set(connection.userId, role);
      }
      if (!role) {
        socket.close(
          1008,
          'Project collaboration access is no longer available.'
        );
        this.removeSocket(socket, false);
        removed = true;
        if (message.type === 'presence') encoded = undefined;
        continue;
      }
      if (connection.role !== role) {
        connection.role = role;
        this.rememberSocket(socket, connection);
      }
      // Nothing reaches a socket whose session ended; the excluded sender
      // is checked too, so its dead session is closed, not kept.
      if (!(await this.socketSessionLive(socket, connection))) {
        this.removeSocket(socket, false);
        removed = true;
        if (message.type === 'presence') encoded = undefined;
        continue;
      }
      if (socket !== except && socket.readyState === WebSocket.OPEN) {
        encoded ??= JSON.stringify(
          message.type === 'presence'
            ? { type: 'presence', members: this.members() }
            : message
        );
        socket.send(encoded);
      }
    }
    if (removed && message.type !== 'presence') {
      await this.broadcastPresence();
    }
  }

  private async broadcastPresence(
    roles?: Map<UserId, SharedProjectAccessRole | null>
  ): Promise<void> {
    this.presenceChanged = true;
    if (this.pendingPresence) {
      await this.pendingPresence;
      return;
    }
    this.pendingPresence = (async () => {
      while (this.presenceChanged) {
        this.presenceChanged = false;
        await this.broadcast(
          { type: 'presence', members: [] },
          undefined,
          roles
        );
        roles = undefined;
      }
    })();
    try {
      await this.pendingPresence;
    } finally {
      this.pendingPresence = undefined;
    }
  }

  private removeSocket(socket: WebSocket, broadcast = true): void {
    const connection = this.sockets.get(socket);
    if (!connection) {
      return;
    }
    this.sockets.delete(socket);
    this.presence.delete(connection.clientId);
    if (broadcast) {
      void this.broadcastPresence().catch(() => {
        console.error('Collaboration presence broadcast failed.');
      });
    }
  }

  async snapshot() {
    return {
      members: Array.from(this.presence.entries()),
      lease: this.editLeases[0] ?? null
    };
  }
}

function trustedProjectRole(
  headers: Headers,
  name = 'x-openzcad-project-role'
): SharedProjectAccessRole | null {
  const value = headers.get(name);
  return value === 'owner' || value === 'editor' || value === 'viewer'
    ? value
    : null;
}

/**
 * The identity the Worker attaches to a room request beyond the user: for a
 * format-2 project `x-openzcad-project-format: 2`, and for every project the
 * session the request is authenticated with (`x-openzcad-write-credential`,
 * a token hash), under which the room ends sockets and writes encrypted
 * versions. The Worker strips every client-supplied `x-openzcad-*` header
 * before it forwards a request.
 */
function trustedAdmittedIdentity(
  headers: Headers
): Pick<CollaborationSocketAttachment, 'format' | 'credential'> {
  const credential = parseE2eeRoomCredential(
    headers.get('x-openzcad-write-credential')
  );
  return admittedIdentity({
    ...(headers.get('x-openzcad-project-format') === '2' ? { format: 2 } : {}),
    ...(credential ? { credential } : {})
  });
}

/** A plaintext frame to an encrypted room (`plaintext`), or the reverse. */
function formatMismatch(plaintext: boolean): CollaborationRejection & {
  type: 'error';
} {
  return {
    type: 'error',
    code: 'format-mismatch',
    message: plaintext
      ? 'This project is end-to-end encrypted; its room relays only encrypted versions.'
      : 'This project is not end-to-end encrypted; its room does not relay envelopes.'
  };
}

interface CollaborationRejection {
  code: CollaborationErrorCode;
  message: string;
  blobIds?: string[];
}

/**
 * The session a request was admitted under ended before the room stored or
 * answered anything. The Worker gives its own 401 in place of this one.
 */
function sessionEndedResponse(): Response {
  return new Response('Your session expired. Sign in again.', { status: 401 });
}

/** Carries a refusal on the HTTP path in the same shape sockets receive. */
function rejectionResponse(rejection: CollaborationRejection): Response {
  return Response.json(
    { type: 'error', ...rejection } satisfies CollaborationServerMessage,
    {
      status:
        rejection.code === 'permission-denied'
          ? 403
          : rejection.code === 'lease-required' ||
              rejection.code === 'format-mismatch' ||
              rejection.code === 'epoch-stale' ||
              rejection.code === 'blob-unknown'
            ? 409
            : rejection.code === 'document-invalid'
              ? 400
              : rejection.code === 'internal'
                ? 500
                : 413
    }
  );
}

function oversizeSnapshotResponse(): Response {
  return rejectionResponse({
    code: 'document-too-large',
    message: 'Collaboration snapshot is too large to store.'
  });
}

/**
 * Screens client JSON before `normalizeDocument` walks it. That walk
 * recurses, so a deeply nested payload would throw a RangeError out of
 * a path with no natural place to report it. The walk here is iterative for the
 * same reason.
 */
function checkClientDocument(value: unknown): CollaborationRejection | null {
  if (!isRecord(value)) {
    return {
      code: 'document-invalid',
      message: 'Collaboration document must be an object.'
    };
  }
  const complexity = documentStructureError(value);
  if (complexity) return { code: 'document-too-complex', message: complexity };
  const envelope =
    documentEnvelopeError(value) ?? accountReadFieldsError(value);
  if (envelope) return { code: 'document-invalid', message: envelope };
  if (
    typeof value.schemaVersion !== 'number' ||
    value.schemaVersion > PROJECT_DOCUMENT_SCHEMA_VERSION ||
    (value.editHistory !== undefined &&
      !isDocumentHistory(value.editHistory, String(value.projectId))) ||
    !Array.isArray(value.revisions) ||
    // Browsers keep the newest MAX_PROJECT_REVISION_RECORDS; a longer list
    // stored unread would leave every other editor's submission failing the
    // lineage check (`sharesRevisionLineage`).
    value.revisions.length > MAX_PROJECT_REVISION_RECORDS ||
    !value.revisions.every(isRevisionRecord) ||
    !Array.isArray(value.checkpoints) ||
    value.checkpoints.length > MAX_PROJECT_CHECKPOINTS ||
    !value.checkpoints.every(isProjectCheckpoint)
  ) {
    return {
      code: 'document-invalid',
      message: 'Collaboration document history or schema version is invalid.'
    };
  }
  // ADR-024 Phase 1: the room checks the envelope and the parts it reads
  // itself (history and imported sources, for archives and copies), and
  // nothing else. Every browser runs the content checks before it submits a
  // document and again before it adopts one.
  if (!hasValidImportedStepSources(value as unknown as ProjectDocument)) {
    return {
      code: 'document-invalid',
      message: 'Collaboration document has invalid imported STEP source data.'
    };
  }
  if (!hasValidImportedMeshSources(value as unknown as ProjectDocument)) {
    return {
      code: 'document-invalid',
      message: 'Collaboration document has invalid imported mesh data.'
    };
  }
  return null;
}

const documentEncoder = new TextEncoder();

/** Rejects a document that would not fit in one durable-storage value. */
function checkPersistedSize(
  document: ProjectDocument
): CollaborationRejection | null {
  const bytes = documentEncoder.encode(JSON.stringify(document)).byteLength;
  return bytes > MAX_PERSISTED_DOCUMENT_BYTES
    ? {
        code: 'document-too-large',
        message: `Collaboration document is ${bytes} bytes; the room stores at most ${MAX_PERSISTED_DOCUMENT_BYTES}.`
      }
    : null;
}

/** One session's entry in the room's verdict cache: its user and token hash. */
function sessionVerdictKey(
  userId: UserId,
  credential: E2eeRoomCredential
): string {
  return `${userId}\n${credential.table}:${credential.tokenHash}`;
}

/**
 * Builds the acknowledgement for an accepted submission.
 *
 * The resolved document only reaches other clients through a broadcast that
 * skips the sender, so whenever resolution produced something other than what
 * the sender submitted it has to travel back on the ack. A differing version is
 * exactly that signal: `accept` hands back the submitted document unchanged,
 * `same` hands back a content-identical document at the same version, and only
 * a legacy kept version mints a new one. `echoDocument` sends it regardless:
 * canonical sources were rewritten, or the sender adopts a kept version from
 * the echo.
 */
function ackFor(
  resolved: ProjectDocument,
  submitted: ProjectDocument,
  echoDocument = false
): CollaborationServerMessage {
  return resolved.version === submitted.version && !echoDocument
    ? { type: 'ack', version: resolved.version }
    : { type: 'ack', version: resolved.version, document: resolved };
}

/**
 * Why the room refuses a browser-minted save point, or null. Beyond the shape
 * checks every store makes, the id must be new to the room's current document
 * — the account's revision rows are checked when the checkpoint is stored.
 */
function roomSavePointError(
  document: ProjectDocument,
  revisionId: string,
  reason: string,
  latest: ProjectDocument | null
): CollaborationRejection | null {
  try {
    assertClientSavePoint(document, { revisionId, reason });
  } catch (error) {
    if (error instanceof SavePointRequestError)
      return { code: 'document-invalid', message: error.message };
    throw error;
  }
  const checkpointId = document.checkpoints.at(-1)?.checkpointId;
  return latest?.revisions.some(
    (revision) => revision.revisionId === revisionId
  ) ||
    latest?.checkpoints.some(
      (checkpoint) => checkpoint.checkpointId === checkpointId
    )
    ? {
        code: 'document-invalid',
        message: new RevisionIdCollisionError().message
      }
    : null;
}

/**
 * An explicit recovery choice replaces only the exact room version shown.
 *
 * With `savedRevisionId` the browser has already given the kept document its
 * save revision and a version past the room's (ADR-024 Phase 1); the room only
 * checks it. Without, it is a pre-Phase 1 client and the room mints them; that
 * path is kept for one release.
 */
export function resolveKeptCollaborationDocument(
  latest: ProjectDocument | null,
  incoming: ProjectDocument,
  expectedVersion: number | null | undefined,
  savedRevisionId?: string
):
  | ReturnType<typeof resolveCollaborationDocument>
  | { kind: 'invalid'; message: string } {
  if (
    !latest ||
    expectedVersion !== latest.version ||
    incoming.projectId !== latest.projectId ||
    incoming.ownerUserId !== latest.ownerUserId ||
    !documentVersionCanAdvance(incoming.version, latest.version)
  ) {
    return { kind: 'conflict', document: latest ?? incoming };
  }
  if (savedRevisionId !== undefined) {
    if (incoming.version <= latest.version) {
      return { kind: 'conflict', document: latest };
    }
    const invalid = roomSavePointError(
      incoming,
      savedRevisionId,
      KEPT_LOCAL_VERSION_REASON,
      latest
    );
    return invalid
      ? { kind: 'invalid', message: invalid.message }
      : { kind: 'accept', document: incoming };
  }
  // This is a new committed choice even if the kept document is older or has
  // an independent history. Give it a fresh save revision so subsequent edits
  // have genuine lineage; ordinary submissions still use the merge rules.
  return {
    kind: 'accept',
    document: createSavedRevision(
      { ...incoming, version: Math.max(latest.version, incoming.version) + 1 },
      KEPT_LOCAL_VERSION_REASON
    )
  };
}

/**
 * Orders a submission against the room's latest document. The room never
 * merges (ADR-024 Phase 1): a submission that descends from a version the
 * room has moved past is a conflict carrying that base, so the submitter can
 * merge in the browser and resubmit against the latest version.
 */
export function resolveCollaborationDocument(
  latest: ProjectDocument | null,
  incoming: ProjectDocument,
  base?: ProjectDocument
):
  | { kind: 'accept'; document: ProjectDocument }
  | { kind: 'same'; document: ProjectDocument }
  | { kind: 'conflict'; document: ProjectDocument; base?: ProjectDocument } {
  if (!latest) {
    return { kind: 'accept', document: incoming };
  }
  if (!documentVersionCanAdvance(incoming.version, latest.version)) {
    return { kind: 'conflict', document: latest };
  }
  const behindLatest =
    base !== undefined &&
    base.projectId === latest.projectId &&
    base.projectId === incoming.projectId &&
    base.version < latest.version &&
    base.version < incoming.version;
  if (behindLatest) {
    // The submission descends from a version the room has already moved past.
    // Falling through to the version comparison below would accept it purely
    // because its number is larger — silently discarding everything committed
    // since `base`. A submitter that is provably behind is only ever accepted
    // after it merges and resubmits on the latest version.
    return { kind: 'conflict', document: latest, base };
  }
  if (incoming.version > latest.version) {
    // A larger version number is not evidence of descent. A client that edited
    // offline outranks the room numerically while sharing none of its history,
    // and accepting on the number alone replaced whatever was committed while
    // that client was away. `revisions` is append-only through edits, undo and
    // redo alike, so one list being a prefix of the other is the room's own
    // proof that the two documents are on the same line.
    return sharesRevisionLineage(latest, incoming, base)
      ? { kind: 'accept', document: incoming }
      : { kind: 'conflict', document: latest };
  }
  const sameHistory =
    incoming.version === latest.version &&
    sameJson(
      {
        nodes: incoming.nodes,
        featureOrder: incoming.featureOrder,
        bodyOrder: incoming.bodyOrder,
        sketchOrder: incoming.sketchOrder,
        parameterOrder: incoming.parameterOrder,
        commandLog: incoming.commandLog
      },
      {
        nodes: latest.nodes,
        featureOrder: latest.featureOrder,
        bodyOrder: latest.bodyOrder,
        sketchOrder: latest.sketchOrder,
        parameterOrder: latest.parameterOrder,
        commandLog: latest.commandLog
      }
    );
  return sameHistory
    ? { kind: 'same', document: latest }
    : { kind: 'conflict', document: latest };
}

/**
 * Whether two documents sit on one line of history.
 *
 * `revisions` only ever grows — an undo appends its own revision rather than
 * dropping the one it reverses — so a shared line shows up as one id list being
 * a prefix of the incoming list. Missing or truncated lineage is not evidence
 * of descent. A fresh project with no revisions can only be advanced using
 * the room's exact base document.
 */
function sharesRevisionLineage(
  latest: ProjectDocument,
  incoming: ProjectDocument,
  base?: ProjectDocument
): boolean {
  const latestIds = (latest.revisions ?? []).map(
    (revision) => revision.revisionId
  );
  const incomingIds = (incoming.revisions ?? []).map(
    (revision) => revision.revisionId
  );
  if (!latestIds.length || incomingIds.length < latestIds.length) return false;
  if (hasJsonPrefix(incomingIds, latestIds)) return true;
  // Command history evicts only its oldest records when the bounded log fills.
  if (
    incomingIds.length !== MAX_PROJECT_REVISION_RECORDS ||
    !base ||
    !sameJson(base, latest)
  )
    return false;
  const start = latestIds.indexOf(incomingIds[0]!);
  return start > 0 && hasJsonPrefix(incomingIds, latestIds.slice(start));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
