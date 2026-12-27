import type { AgentRelayEnv } from './agentRelay';
import { isProjectCommentStorageReady } from './projectComments';
import { e2eeErasureTables } from './e2ee';
import { contactErasureStatements } from './e2eeContacts';
import { pqKeyErasureStatements } from './e2eePqKeys';
import { invitationErasureStatements } from './e2eeInvitations';
import { proposalErasureStatements } from './e2eeProposals';
import { shareLinkErasureStatements } from './e2eeShareLinks';
import { projectGroupErasureStatements } from './e2eeProjects';
import { assistantConsentErasureStatements } from './e2eeAssistantConsents';
import { deviceRemovalErasureStatements } from './e2eeDeviceRemoval';
import { projectMigrationErasureStatements } from './e2eeProjectMigrations';
import { projectVersionErasureStatements } from './e2eeProjectDocuments';
import {
  isE2eeProjectPreferenceStorageReady,
  projectPreferenceErasureStatement
} from './e2eeProjectPreferences';
import type {
  AccountDeletionPreview,
  AccountDeletionScope,
  AuthSession,
  DeleteAccountDataRequest,
  DeleteAccountDataResponse,
  ProjectId,
  UserId
} from '@openzcad/shared';
import {
  cachedSchemaProbe,
  erasePendingObjectOwnerStatement,
  isE2eePendingBlobBudgetReady,
  isPendingObjectStorageReady,
  isProjectInstanceReady,
  isProjectStorageFormatReady,
  projectSharingPreferenceEnabledSql,
  type CloudflareEnv,
  type ProjectCollaborationRoom
} from '@openzcad/cloudflare-adapters';
import type {
  OwnedProjectInstance,
  PersistenceService
} from '@openzcad/persistence';
import {
  authEmailRateLimitBucket,
  authKnownDeviceAllowanceBucket
} from './auth';
import {
  sessionEnded,
  sessionStillLive,
  type SessionLiveCondition
} from './liveSession';
import { libraryFolderErasureStatements } from './libraryFolderSets';
import { shareLinkNameErasureStatements } from './shareLinkNames';
import { invitationTombstoneErasureStatements } from './e2eeInvitationTombstones';
import { deviceLastUsedErasureStatements } from './e2eeDeviceLastUsed';
import { aiCreditErasureStatements } from './assistantCredits';
import { assistantDataConsentErasureStatements } from './assistantDataConsent';
import {
  isAccountErasureReady,
  isProjectObjectStorageReady
} from './readiness';

export class AccountDeletionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'AccountDeletionError';
  }
}

type AccountDeletionEnv = CloudflareEnv &
  Pick<AgentRelayEnv, 'AGENT_RELAY_ACCOUNTS'> & {
    PROJECT_ROOM?: DurableObjectNamespace<ProjectCollaborationRoom>;
  };

const DEVELOPMENT_CONFIRMATIONS: Record<AccountDeletionScope, string> = {
  profile: 'DELETE CLOUD PROFILE',
  projects: 'DELETE CLOUD PROJECTS',
  all: 'DELETE ALL CLOUD DATA'
};

async function assertDeletionStorageReady(
  scope: AccountDeletionScope,
  env: AccountDeletionEnv
): Promise<void> {
  if (
    scope !== 'profile' &&
    (!env.PROJECT_ROOM ||
      !(await isProjectObjectStorageReady(
        env.DB,
        env.PROJECT_STORAGE ?? env.ARTIFACTS
      )))
  ) {
    throw new AccountDeletionError(
      503,
      'PROJECT_ERASURE_UNAVAILABLE',
      'Cloud project deletion is temporarily unavailable. No cloud data was deleted.'
    );
  }
}

function parseScope(value: unknown): AccountDeletionScope {
  if (value === 'profile' || value === 'projects' || value === 'all') {
    return value;
  }
  throw new AccountDeletionError(
    400,
    'ACCOUNT_DELETION_SCOPE_INVALID',
    'Choose which cloud data to delete.'
  );
}

function parseDeletionRequest(value: unknown): DeleteAccountDataRequest {
  const input =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  const acknowledged = input.acknowledgedEncryptedProjectCount;
  return {
    scope: parseScope(input.scope),
    confirmation:
      typeof input.confirmation === 'string' ? input.confirmation : '',
    acknowledgedEncryptedProjectCount:
      typeof acknowledged === 'number' &&
      Number.isSafeInteger(acknowledged) &&
      acknowledged >= 0
        ? acknowledged
        : 0
  };
}

/**
 * Owned end-to-end encrypted projects, trashed ones included, as SQL. A
 * profile deletion keeps them while erasing every key of this account that
 * opens them (its identity, account keys, project-key wraps, leaf
 * certifications and authority records). User ids are stable per email, so
 * signing in again returns to the same account and these projects, and a
 * fresh encryption setup there is a new identity that continues none of
 * the erased keys: the cloud copies stay unreadable to the account, and
 * its other browsers, which still pin the erased identity, refuse them
 * (issue #1704).
 */
const OWNED_ENCRYPTED_PROJECTS = `(SELECT COUNT(*) FROM projects
  WHERE user_id = ? AND storage_format = 2)`;

/** Zero before migration 0031. */
async function ownedEncryptedProjectCount(
  db: D1Database,
  userId: UserId
): Promise<number> {
  if (!(await isProjectStorageFormatReady(db))) return 0;
  const row = await db
    .prepare(`SELECT ${OWNED_ENCRYPTED_PROJECTS} AS n`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Every owned plaintext project whose sharing capabilities profile deletion
 * retires, including trashed projects. Before migration 0031 every project is
 * plaintext and the cleanup deliberately uses this same unfiltered set.
 */
async function ownedPlaintextProjectCount(
  db: D1Database,
  userId: UserId
): Promise<number> {
  const formatReady = await isProjectStorageFormatReady(db);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM projects
       WHERE user_id = ?${formatReady ? ' AND storage_format = 1' : ''}`
    )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * What a profile deletion's fence must also hold: the account owns no more
 * encrypted projects than the request acknowledges. `beginErasure` checks
 * it in the very statement that installs the fence, and the fence refuses
 * every encrypted write (`e2eeWriteAuthorization`), so a project encrypted
 * concurrently either commits first and is counted, refusing the deletion,
 * or is refused itself. Deleting the projects too (`all`) strands none, and
 * projects-only keeps the keys; neither has the condition.
 */
async function strandingGuard(
  db: D1Database,
  userId: UserId,
  input: DeleteAccountDataRequest
): Promise<{ sql: string; binds: (string | number)[] } | null> {
  if (input.scope !== 'profile' || !(await isProjectStorageFormatReady(db)))
    return null;
  return {
    sql: `${OWNED_ENCRYPTED_PROJECTS} <= ?`,
    binds: [userId, input.acknowledgedEncryptedProjectCount ?? 0]
  };
}

function encryptedProjectsRefusal(owned: number): AccountDeletionError {
  return new AccountDeletionError(
    409,
    'ACCOUNT_DELETION_ENCRYPTED_PROJECTS',
    `You own ${owned === 1 ? 'an end-to-end encrypted cloud project' : `${owned} end-to-end encrypted cloud projects`} that deleting your profile would leave unreadable to your account. Review the deletion again before continuing. No cloud data was deleted.`
  );
}

function confirmationFor(
  session: AuthSession,
  scope: AccountDeletionScope
): Pick<AccountDeletionPreview, 'confirmationKind' | 'confirmationText'> {
  const email = session.email?.trim().toLowerCase();
  return email
    ? { confirmationKind: 'email', confirmationText: email }
    : {
        confirmationKind: 'phrase',
        confirmationText: DEVELOPMENT_CONFIRMATIONS[scope]
      };
}

function confirmationMatches(
  actual: string,
  expected: Pick<
    AccountDeletionPreview,
    'confirmationKind' | 'confirmationText'
  >
): boolean {
  const trimmed = actual.trim();
  return expected.confirmationKind === 'email'
    ? trimmed.toLowerCase() === expected.confirmationText
    : trimmed === expected.confirmationText;
}

export async function accountDeletionPreview(
  session: AuthSession,
  scopeValue: unknown,
  env: AccountDeletionEnv,
  persistence: PersistenceService
): Promise<AccountDeletionPreview> {
  const scope = parseScope(scopeValue);
  if (!(await isAccountErasureReady(env.DB))) {
    throw new AccountDeletionError(
      503,
      'ACCOUNT_DELETION_UNAVAILABLE',
      'Cloud data deletion is temporarily unavailable.'
    );
  }
  await assertDeletionStorageReady(scope, env);
  // Includes encrypted projects' heads and named saves (ADR-024 Phase 4),
  // which are erased with the rest.
  const usage = await persistence.getStorageUsage(session.userId);
  const collaborators = await env
    .DB!.prepare(
      `SELECT COUNT(*) AS collaborator_count
     FROM project_members
     JOIN projects ON projects.id = project_members.project_id
     WHERE projects.user_id = ?`
    )
    .bind(session.userId)
    .first<{ collaborator_count: number }>();
  const [plaintextProjectCount, encryptedProjectCount] = await Promise.all([
    ownedPlaintextProjectCount(env.DB!, session.userId),
    ownedEncryptedProjectCount(env.DB!, session.userId)
  ]);
  return {
    ...confirmationFor(session, scope),
    // Storage usage omits projects in Trash. Profile deletion retains those
    // too, so its headline must use the same all-status inventory as the
    // plaintext and encrypted impact details below.
    projectCount:
      scope === 'profile'
        ? plaintextProjectCount + encryptedProjectCount
        : usage.projectCount,
    documentBytes: usage.documentBytes,
    revisionBytes: usage.revisionBytes,
    revisionCount: usage.revisionCount,
    collaboratorCount: collaborators?.collaborator_count ?? 0,
    plaintextProjectCount,
    encryptedProjectCount
  };
}

export async function assertAccountNotErasing(
  db: D1Database | undefined,
  userId: UserId
): Promise<void> {
  if (!db) {
    return;
  }
  try {
    const row = await db
      .prepare(`SELECT scope FROM account_erasure_requests WHERE user_id = ?`)
      .bind(userId)
      .first<{ scope: AccountDeletionScope }>();
    if (row) {
      throw new AccountDeletionError(
        409,
        'ACCOUNT_ERASURE_IN_PROGRESS',
        'Cloud data deletion is already in progress. Retry that deletion before making other cloud changes.'
      );
    }
  } catch (error) {
    if (error instanceof AccountDeletionError) {
      throw error;
    }
    // Migration 0014 is independently rolled out. Older Workers keep their
    // existing cloud behavior while the destructive endpoints remain closed.
  }
}

/** Whether migration 0056's erasure request tokens are installed. */
const isErasureRequestTokenReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('account_erasure_requests')
   WHERE name = 'request_token'`,
  (row) => row?.ready === 1
);

/**
 * Which erasure request an attempt serves: its token (migration 0056), set
 * when the request was first recorded and kept by its retries, or before
 * that migration its `started_at`.
 */
interface ErasureRequest {
  column: 'request_token' | 'started_at';
  value: string | number;
}

/** `account_erasure_requests` row `r` is still `request`. */
function requestOpen(request: ErasureRequest): string {
  return `EXISTS (SELECT 1 FROM account_erasure_requests r
                  WHERE r.user_id = ? AND r.${request.column} = ?)`;
}

/**
 * Records the erasure request, or joins the open one of the same scope,
 * and answers its identity from that same statement: no later read can
 * pick up a request another attempt completed (or one started since).
 */
async function beginErasure(
  db: D1Database,
  userId: UserId,
  scope: AccountDeletionScope,
  /** Must hold as the fence is installed or joined (`strandingGuard`). */
  guard: { sql: string; binds: (string | number)[] } | null = null,
  /** The session that asked; it must still be live as this lands. */
  liveSession: SessionLiveCondition | null = null
): Promise<ErasureRequest> {
  const timestamp = Math.floor(Date.now() / 1_000);
  const tokens = await isErasureRequestTokenReady(db);
  const column = tokens ? 'request_token' : 'started_at';
  // INSERT ... SELECT, so the guard decides in the same statement: no row,
  // no insert and no update of an open request either.
  const row = await db
    .prepare(
      `INSERT INTO account_erasure_requests
         (user_id, scope, started_at, updated_at${tokens ? ', request_token' : ''})
       SELECT ?, ?, ?, ?${tokens ? ', ?' : ''} WHERE ${guard?.sql ?? '1 = 1'}
         AND ${liveSession?.sql ?? '1 = 1'}
       ON CONFLICT(user_id) DO UPDATE SET updated_at = excluded.updated_at${
         tokens
           ? `, request_token = COALESCE(account_erasure_requests.request_token,
                                         excluded.request_token)`
           : ''
       }
       WHERE account_erasure_requests.scope = excluded.scope
       RETURNING ${column} AS identity`
    )
    .bind(
      userId,
      scope,
      timestamp,
      timestamp,
      ...(tokens ? [crypto.randomUUID()] : []),
      ...(guard?.binds ?? []),
      ...(liveSession?.binds ?? [])
    )
    .first<{ identity: string | number | null }>();
  if (row && row.identity !== null && row.identity !== undefined) {
    return { column, value: row.identity };
  }
  if (!(await sessionStillLive(db, liveSession))) throw sessionEnded();
  if (guard) {
    // Refused by the guard rather than by another scope's request. Either
    // way nothing was installed or changed.
    const owned = await ownedEncryptedProjectCount(db, userId);
    if (
      !(await db
        .prepare(`SELECT 1 AS ok WHERE ${guard.sql}`)
        .bind(...guard.binds)
        .first())
    )
      throw encryptedProjectsRefusal(owned);
  }
  const existing = await db
    .prepare(`SELECT scope FROM account_erasure_requests WHERE user_id = ?`)
    .bind(userId)
    .first<{ scope: AccountDeletionScope }>();
  throw new AccountDeletionError(
    409,
    'ACCOUNT_ERASURE_SCOPE_CONFLICT',
    `Finish the existing ${existing?.scope ?? 'cloud data'} deletion before starting a different one.`
  );
}

/**
 * The account's projects, each with its instance (migration 0056): listed
 * once, and then the only projects this erasure attempt touches, so a
 * project created again under one of their ids is never erased by it.
 */
async function ownedProjectInstances(
  db: D1Database,
  userId: UserId,
  request?: ErasureRequest
): Promise<OwnedProjectInstance[]> {
  const instances = await isProjectInstanceReady(db);
  // With `request`, listed only while that very request is open, in the
  // same statement: an attempt a retry already completed lists nothing.
  const rows = await db
    .prepare(
      `SELECT p.id, ${
        instances
          ? `(SELECT i.instance_id FROM project_instances i
              WHERE i.project_id = p.id)`
          : 'NULL'
      } AS instance_id
       FROM projects p WHERE p.user_id = ?${
         request ? ` AND ${requestOpen(request)}` : ''
       } ORDER BY p.id`
    )
    .bind(userId, ...(request ? [userId, request.value] : []))
    .all<{ id: string; instance_id: string | null }>();
  return (rows.results ?? []).map((row) => ({
    projectId: row.id,
    instance: row.instance_id
  }));
}

/** Which of `listed` still exist as the very instance listed. */
async function remainingInstances(
  db: D1Database,
  userId: UserId,
  listed: readonly OwnedProjectInstance[]
): Promise<OwnedProjectInstance[]> {
  const now = await ownedProjectInstances(db, userId);
  return now.filter((row) =>
    listed.some(
      (item) =>
        item.projectId === row.projectId &&
        (item.instance ?? '') === (row.instance ?? '')
    )
  );
}

/**
 * Whether `request` is still open: a retry that completed it removed its
 * row, so a stale attempt that resumes afterwards stops instead of going on.
 */
async function erasureStillCurrent(
  db: D1Database,
  userId: UserId,
  request: ErasureRequest
): Promise<boolean> {
  return !!(await db
    .prepare(`SELECT 1 AS current WHERE ${requestOpen(request)}`)
    .bind(userId, request.value)
    .first<{ current: number }>());
}

/** False when the request stopped being current before every room went. */
async function eraseProjectRooms(
  env: AccountDeletionEnv,
  projects: readonly OwnedProjectInstance[],
  stillCurrent: () => Promise<boolean>
): Promise<boolean> {
  for (const { projectId, instance } of projects) {
    if (!(await stillCurrent())) return false;
    const response = await env.PROJECT_ROOM!.getByName(projectId).fetch(
      new Request(
        `https://project-room.internal/?projectId=${encodeURIComponent(projectId)}`,
        {
          method: 'DELETE',
          headers: {
            'x-openzcad-internal-project-erasure': 'v1',
            // The room erases only while it serves this very instance.
            ...(instance ? { 'x-openzcad-project-instance': instance } : {})
          }
        }
      )
    );
    if (!response.ok) {
      throw new Error(`Project room erasure failed for ${projectId}.`);
    }
  }
  return true;
}

function profileCleanupStatements(
  db: D1Database,
  userId: UserId,
  request: ErasureRequest,
  email: string | undefined,
  authRateBucket: string | undefined,
  scope: 'profile' | 'all',
  e2eeTables: readonly string[],
  e2eeProjectPreferencesReady = false,
  projectStorageFormatReady = false,
  projectGroupStatements: readonly D1PreparedStatement[] = []
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    requestStillOpenGuard(db, userId, request)
  ];
  if (email) {
    statements.push(
      db
        .prepare(
          `UPDATE project_access_events SET invitation_id = NULL
           WHERE invitation_id IN (
             SELECT id FROM project_invitations
             WHERE email = ? OR accepted_by_user_id = ?
           )`
        )
        .bind(email, userId),
      db
        .prepare(
          `DELETE FROM project_invitations
           WHERE email = ? OR accepted_by_user_id = ?`
        )
        .bind(email, userId),
      db
        .prepare(`DELETE FROM auth_email_challenges WHERE email = ?`)
        .bind(email)
    );
  }
  if (authRateBucket) {
    statements.push(
      db
        // Requester buckets share this opaque email prefix. Erase them with
        // the pending challenges, while keeping the shared IP limiter intact.
        .prepare(
          `DELETE FROM auth_rate_limits
           WHERE bucket = ? OR bucket GLOB ? OR bucket GLOB ?`
        )
        .bind(
          authRateBucket,
          `${authRateBucket}:ip:*`,
          authKnownDeviceAllowanceBucket(authRateBucket, '*')
        )
    );
  }
  if (e2eeProjectPreferencesReady) {
    // The "Encrypt new projects" opt-in (migration 0031) is profile data too.
    statements.push(projectPreferenceErasureStatement(db, userId));
  }
  // Encrypted projects' key wraps and leaf certifications (migration 0032).
  statements.push(...projectGroupStatements);
  // End-to-end encryption keys are profile data: device labels and public
  // keys besides the wrapped keys and the account-key history. The users row
  // survives a profile deletion, so its cascade cannot be relied on here.
  // Every key table that exists, children first.
  statements.push(
    ...e2eeTables.map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId)
    )
  );
  if (scope === 'profile') {
    // A profile deletion erases the settings row that carries the owner's
    // sharing opt-out. Leaving plaintext capability rows behind would make
    // every member, invitation and link live again because active accounts
    // deliberately default a missing settings row to sharing enabled. Retire
    // those capabilities in this same fenced transaction instead. Encrypted
    // projects have their own signed membership and link revocation model:
    // their members stay, and so does the opt-out (`keptSharingOptOut`).
    const ownedPlaintextProjects = `SELECT id FROM projects
      WHERE user_id = ?${projectStorageFormatReady ? ' AND storage_format = 1' : ''}`;
    statements.push(
      db
        .prepare(
          `UPDATE project_access_events SET invitation_id = NULL
           WHERE invitation_id IN (
             SELECT id FROM project_invitations
             WHERE project_id IN (${ownedPlaintextProjects})
           )`
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM project_invitations
           WHERE project_id IN (${ownedPlaintextProjects})`
        )
        .bind(userId),
      db
        .prepare(
          `UPDATE project_access_events SET share_link_id = NULL
           WHERE share_link_id IN (
             SELECT id FROM project_share_links
             WHERE project_id IN (${ownedPlaintextProjects})
           )`
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM project_share_links
           WHERE project_id IN (${ownedPlaintextProjects})`
        )
        .bind(userId),
      db
        .prepare(
          `DELETE FROM project_members
           WHERE project_id IN (${ownedPlaintextProjects})`
        )
        .bind(userId)
    );
  }
  const keepsSharingOptOut = scope === 'profile' && projectStorageFormatReady;
  statements.push(
    db
      .prepare(
        `DELETE FROM user_settings WHERE user_id = ?${
          keepsSharingOptOut
            ? ` AND NOT EXISTS (
                 SELECT 1 FROM projects p
                 WHERE p.user_id = user_settings.user_id
                   AND p.storage_format = 2
                   AND NOT (${projectSharingPreferenceEnabledSql('p')})
               )`
            : ''
        }`
      )
      .bind(userId),
    db
      .prepare(`DELETE FROM user_ai_credentials WHERE user_id = ?`)
      .bind(userId),
    db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(userId),
    db
      .prepare('DELETE FROM auth_rate_limits WHERE bucket IN (?, ?)')
      .bind(`api:${userId}`, `api-read:${userId}`),
    db
      .prepare(`DELETE FROM desktop_auth_attempts WHERE user_id = ?`)
      .bind(userId),
    db
      .prepare(`DELETE FROM desktop_refresh_tokens WHERE user_id = ?`)
      .bind(userId),
    db
      .prepare(`DELETE FROM desktop_access_tokens WHERE user_id = ?`)
      .bind(userId),
    db
      .prepare(`DELETE FROM ai_rate_limits WHERE user_id = ?`)
      .bind(`account:${userId}`),
    db
      .prepare(`DELETE FROM ai_concurrency_leases WHERE account_bucket = ?`)
      .bind(`account:${userId}`)
  );
  if (scope === 'all') {
    statements.push(
      db
        .prepare('DELETE FROM project_workspace_sessions WHERE user_id = ?')
        .bind(userId),
      db
        .prepare('DELETE FROM project_adoptions WHERE user_id = ?')
        .bind(userId),
      db
        .prepare(`DELETE FROM artifact_account_usage WHERE owner_user_id = ?`)
        .bind(userId),
      db
        .prepare(
          `UPDATE project_access_events SET invitation_id = NULL
           WHERE invitation_id IN (
             SELECT id FROM project_invitations WHERE invited_by_user_id = ?
           )`
        )
        .bind(userId),
      db
        .prepare(`DELETE FROM project_invitations WHERE invited_by_user_id = ?`)
        .bind(userId),
      db
        .prepare(
          `UPDATE project_access_events SET share_link_id = NULL
           WHERE share_link_id IN (
             SELECT id FROM project_share_links WHERE created_by_user_id = ?
           )`
        )
        .bind(userId),
      db
        .prepare(`DELETE FROM project_share_links WHERE created_by_user_id = ?`)
        .bind(userId),
      db
        .prepare(
          `DELETE FROM project_members
           WHERE user_id = ? OR added_by_user_id = ?`
        )
        .bind(userId, userId),
      db
        .prepare(
          `UPDATE project_access_events
           SET actor_user_id = CASE WHEN actor_user_id = ? THEN NULL ELSE actor_user_id END,
               subject_user_id = CASE WHEN subject_user_id = ? THEN NULL ELSE subject_user_id END
           WHERE actor_user_id = ? OR subject_user_id = ?`
        )
        .bind(userId, userId, userId, userId),
      db
        .prepare(
          `UPDATE revisions SET author_user_id = NULL WHERE author_user_id = ?`
        )
        .bind(userId),
      db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId)
    );
  } else {
    statements.push(
      db.prepare(`UPDATE users SET email = NULL WHERE id = ?`).bind(userId)
    );
  }
  // Only this very request: a stale batch can never clear a later one.
  statements.push(
    db
      .prepare(
        `DELETE FROM account_erasure_requests
         WHERE user_id = ? AND ${request.column} = ?`
      )
      .bind(userId, request.value)
  );
  if (keepsSharingOptOut) statements.push(keptSharingOptOut(db, userId));
  return statements;
}

/**
 * Reduces the settings row a profile deletion left, if any, to "sharing is
 * off". An owner who had turned sharing off keeps that one choice while
 * encrypted projects remain: their members do, and a missing row counts as
 * sharing on. Runs after the request is removed, since its triggers refuse
 * every settings write. REPLACE resets the columns not named; the higher
 * revision makes devices that synced the old row take this one.
 */
function keptSharingOptOut(
  db: D1Database,
  userId: UserId
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR REPLACE INTO user_settings
         (user_id, settings_json, revision, updated_at)
       SELECT user_id, '{"collaboration":{"enabled":false}}', revision + 1,
              updated_at
       FROM user_settings WHERE user_id = ?`
    )
    .bind(userId);
}

/**
 * The first statement of the final profile batch: fails, rolling back the
 * whole batch (one D1 transaction), unless `request` is still open. When
 * it is not, the INSERT runs and is refused, by the primary key when a
 * later request now holds the row, or by the scope check when none does,
 * so none of the batch's destructive statements runs against what a newer
 * state of the account stores. The request stays open until the batch
 * removes it after every deletion, so every statement in between is fenced.
 */
function requestStillOpenGuard(
  db: D1Database,
  userId: UserId,
  request: ErasureRequest
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO account_erasure_requests
         (user_id, scope, started_at, updated_at)
       SELECT ?, 'superseded', 0, 0
       WHERE NOT ${requestOpen(request)}`
    )
    .bind(userId, userId, request.value);
}

export async function deleteAccountData(
  session: AuthSession,
  body: unknown,
  env: AccountDeletionEnv,
  persistence: PersistenceService,
  /**
   * The session that asked (`admittedErasureSession`). Once the request is
   * recorded the erasure runs to its end, which removes that session.
   */
  liveSession: SessionLiveCondition | null = null
): Promise<DeleteAccountDataResponse> {
  const input = parseDeletionRequest(body);
  if (!(await isAccountErasureReady(env.DB))) {
    throw new AccountDeletionError(
      503,
      'ACCOUNT_DELETION_UNAVAILABLE',
      'Cloud data deletion is temporarily unavailable.'
    );
  }
  await assertDeletionStorageReady(input.scope, env);
  const expected = confirmationFor(session, input.scope);
  if (!confirmationMatches(input.confirmation, expected)) {
    throw new AccountDeletionError(
      400,
      'ACCOUNT_DELETION_CONFIRMATION_MISMATCH',
      `Type ${expected.confirmationKind === 'email' ? 'your email address' : 'the confirmation phrase'} exactly to continue.`
    );
  }

  const db = env.DB!;
  // This attempt's request: an overlapping retry that completes it removes
  // it, and this attempt then stops before its next destructive step.
  const request = await beginErasure(
    db,
    session.userId,
    input.scope,
    await strandingGuard(db, session.userId, input),
    liveSession
  );
  const stillCurrent = () => erasureStillCurrent(db, session.userId, request);
  const completedElsewhere = (projectIds: ProjectId[]) =>
    ({
      ok: true,
      scope: input.scope,
      deletedProjectIds: projectIds,
      signedOut: input.scope !== 'projects'
    }) satisfies DeleteAccountDataResponse;
  let deletedProjectIds: ProjectId[] = [];
  if (input.scope === 'projects' || input.scope === 'all') {
    const before = await ownedProjectInstances(db, session.userId, request);
    const beforeIds = before.map((row) => row.projectId as ProjectId);
    if (
      !(await eraseProjectRooms(env, before, stillCurrent)) ||
      !(await stillCurrent())
    ) {
      return completedElsewhere(beforeIds);
    }
    const removed = await persistence.deleteOwnedProjects(
      session.userId,
      before
    );
    deletedProjectIds = Array.from(
      new Set<ProjectId>([...beforeIds, ...removed])
    );
    if ((await remainingInstances(db, session.userId, before)).length > 0) {
      throw new Error('Owned cloud projects remain after deletion.');
    }
  }
  if (!(await stillCurrent())) {
    return completedElsewhere(deletedProjectIds);
  }

  if (input.scope === 'projects') {
    await db
      .prepare(
        `DELETE FROM account_erasure_requests
         WHERE user_id = ? AND ${request.column} = ?`
      )
      .bind(session.userId, request.value)
      .run();
  } else {
    // The live agent relay counts the account's bytes outside D1. The open
    // request already refuses it new sessions, and a failure here leaves the
    // request open for a retry.
    await env.AGENT_RELAY_ACCOUNTS?.getByName(session.userId).erase(
      session.userId
    );
    const email = session.email?.trim().toLowerCase();
    const authRateBucket =
      email && env.AUTH_OTP_PEPPER
        ? await authEmailRateLimitBucket(email, env.AUTH_OTP_PEPPER)
        : undefined;
    // Before migration 0029 the tables do not exist, and before 0030 the
    // history table does not; deletion must keep working either way.
    const e2eeTables = await e2eeErasureTables(db);
    const statements = profileCleanupStatements(
      db,
      session.userId,
      request,
      email,
      authRateBucket,
      input.scope,
      e2eeTables,
      // Before migration 0031 there is no opt-in table.
      await isE2eeProjectPreferenceStorageReady(db),
      // Before migration 0031 every project is plaintext and there is no
      // storage_format column to name in the capability cleanup.
      await isProjectStorageFormatReady(db),
      // Before migration 0032 there are no MLS group tables, and before
      // 0033 no version tables.
      [
        ...(await projectGroupErasureStatements(
          db,
          session.userId,
          input.scope
        )),
        ...(await projectVersionErasureStatements(
          db,
          session.userId,
          input.scope
        )),
        // Editor attribution belongs to the erasing account, even when
        // another account is also erasing the project that holds the blob.
        ...(input.scope === 'all' && (await isE2eePendingBlobBudgetReady(db))
          ? [
              db
                .prepare(
                  'UPDATE e2ee_content_blobs SET uploader_user_id = NULL WHERE uploader_user_id = ?'
                )
                .bind(session.userId)
            ]
          : []),
        // Before migration 0036 there are no revocation cutoffs.
        ...(await deviceRemovalErasureStatements(db, session.userId)),
        // Before migration 0037 there is no contacts table; its rows go
        // before the identities they reference, and only beside them.
        ...(e2eeTables.length > 0
          ? await contactErasureStatements(db, session.userId)
          : []),
        // Post-quantum key records and announcements (migration 0074) hang
        // from the identities too.
        ...(e2eeTables.length > 0
          ? await pqKeyErasureStatements(db, session.userId)
          : []),
        // Library folders are profile data (migration 0045), when the
        // table exists.
        ...(await libraryFolderErasureStatements(db, session.userId)),
        // Sealed share link names are profile data too (migration 0067).
        ...(await shareLinkNameErasureStatements(db, session.userId)),
        // So are its sealed invitation tombstones (migration 0068).
        ...(await invitationTombstoneErasureStatements(db, session.userId)),
        // Devices' last-used days (migration 0069), when the table exists.
        ...(await deviceLastUsedErasureStatements(db, session.userId)),
        // Erase the assistant ledger. Profile deletion rolls spend into anonymous monthly totals.
        ...(await aiCreditErasureStatements(db, session.userId, input.scope, {
          secret: env.AI_IDENTITY_PEPPER
        })),
        // The built-in assistant's opt-in (migration 0071) is profile data.
        ...(await assistantDataConsentErasureStatements(db, session.userId)),
        // L08 encrypted comment logs this account wrote (migration 0060),
        // when the table exists.
        ...(input.scope === 'all' &&
        (await db
          .prepare(
            `SELECT 1 AS ready FROM sqlite_master
             WHERE type = 'table' AND name = 'e2ee_project_comment_logs'`
          )
          .first<{ ready: number }>()
          .then((row) => row?.ready === 1))
          ? [
              db
                .prepare(
                  'DELETE FROM e2ee_project_comment_logs WHERE user_id = ?'
                )
                .bind(session.userId)
            ]
          : []),
        // L08 comments this account wrote in other people's projects
        // (migration 0058), when the table exists; its own projects'
        // comments go with them. Its name on other people's threads it
        // resolved goes with its users row (a trigger, migration 0087).
        ...(input.scope === 'all' && (await isProjectCommentStorageReady(db))
          ? [
              db
                .prepare(
                  'DELETE FROM project_comments WHERE author_user_id = ?'
                )
                .bind(session.userId)
            ]
          : []),
        // Assistant consents (migration 0041), when the table exists.
        ...(await assistantConsentErasureStatements(db, session.userId)),
        // Encrypted invitations this account received, its KeyPackages
        // and Welcomes (migration 0038), when the tables exist.
        ...(await invitationErasureStatements(db, session.userId, email)),
        // Proposals it sent in other owners' projects lose their sender
        // (migration 0039), when the table exists.
        ...(await proposalErasureStatements(db, session.userId, input.scope)),
        // The account's share delegation, and with `all` its user id on
        // share-link rows in other owners' projects (migration 0040).
        ...(await shareLinkErasureStatements(db, session.userId, input.scope)),
        // Before migration 0042 there is no migration state.
        ...(await projectMigrationErasureStatements(
          db,
          session.userId,
          input.scope
        )),
        // Pending objects (migration 0055) left by the account's writes:
        // kept, detached, for the sweep to reclaim their keys, but no
        // longer naming the erased account.
        ...(input.scope === 'all' && (await isPendingObjectStorageReady(db))
          ? [erasePendingObjectOwnerStatement(db, session.userId)]
          : [])
      ]
    );
    try {
      await db.batch(statements);
    } catch (error) {
      // The guard refused: a retry completed this request (or a later one
      // replaced it) while this attempt prepared its batch.
      if (!(await stillCurrent())) {
        return completedElsewhere(deletedProjectIds);
      }
      throw error;
    }
  }

  return {
    ok: true,
    scope: input.scope,
    deletedProjectIds,
    signedOut: input.scope !== 'projects'
  };
}
