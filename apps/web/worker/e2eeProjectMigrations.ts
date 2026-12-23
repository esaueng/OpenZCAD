import { isProjectCommentStorageReady } from './projectComments';
/**
 * Moving an existing plaintext project to encrypted storage (ADR-024 Phase
 * 7, slice 7-1; roadmap L11), under `/api/e2ee/projects/:id/migration…`.
 * The owner's browser does all the encrypting (slice 7-2); the Worker's
 * role is a state machine and a janitor. It never transforms content:
 *
 * - `POST …/migration` starts (or resumes, once a lease lapsed) a staging:
 *   owner only, a live plaintext project with no members, no pending
 *   invitations (plaintext, or encrypted ones of slice 5-3a) and no live
 *   encrypted share link (slice 5-10) (decision M7), nothing staged left
 *   over. It hands the owner's device a lease. While staging, the plaintext routes refuse
 *   writes, named saves and the room with 409 PROJECT_MIGRATING
 *   (`projectFormatGate.ts`), reads keep working, and the encrypted-project
 *   routes take ciphertext for this format-1 project from the lease holder
 *   only (`e2eeMigrationLease.ts`, `projectFence` in `e2eeProjects.ts`).
 * - `POST …/migration/lease` renews the lease.
 * - `POST …/migration/cutover` is one D1 batch: it checks what the server
 *   can see (every retained plaintext revision id has a staged named save
 *   with a retained body, decision M9; a staged head newer than the
 *   plaintext head, with its group and project info; the plaintext did not
 *   move since staging began; still no members or pending invitations),
 *   flips `storage_format` to 2 with the staged
 *   head, revokes plaintext share links and unaccepted invitations
 *   (decision M8), and starts counting the staged blobs as artifact usage
 *   (decision M10: staged ciphertext counts toward nothing before).
 * - `POST …/migration/abandon` drops the staged rows and objects, a bounded
 *   step per call, and unlocks the plaintext at once.
 * - `POST …/migration/purge` deletes the plaintext a bounded step per call:
 *   the room's plaintext keys (through its internal migration endpoint),
 *   the plaintext head and name, revisions, R2 documents, assets and
 *   artifacts (an object another project's row still names is kept),
 *   upload sessions, measurements and workspace sessions. Share links
 *   serve a projection built from the plaintext document on each read, so
 *   with the links revoked and the document gone nothing of it remains.
 *   The owner's browser drives it; the scheduled sweep finishes purges
 *   and abandons a browser left behind, and abandons a staging whose
 *   owner may no longer migrate (`sweepProjectMigrations`).
 *
 * Slice 7-3, the beta-only reverse path (E2EE_REVERSE_ENABLED, migration
 * 0043), runs the same machine with direction `decrypt` for an encrypted
 * project only its owner holds (no members, share links or pending
 * invitations, plaintext or encrypted, slices 5-3a and 5-10) on an account whose
 * "Encrypt new projects" opt-in is off (decision D2). Past the PQ floor,
 * the stored "off" must name the account's current post-floor key.
 *
 * - The start locks the encrypted room; while staging, encrypted content
 *   writes and the room refuse with 409 PROJECT_MIGRATING (`e2ee.ts`,
 *   `projectFormatGate.ts`), and the owner's lease holder writes the
 *   decrypted plaintext beside the ciphertext under the same project id:
 *   save states and the head through the plaintext document routes, files
 *   through the plaintext uploads (`e2eeReverseStaging.ts`), measurements
 *   and view state through `…/migration/plaintext/details`. The project
 *   row is not touched; `…/migration/plaintext` lists what is staged.
 *   Staged plaintext counts toward no quota until the cutover (0043).
 * - The cutover is one batch: every retained encrypted save state has a
 *   staged plaintext save state under its id, the staged head is newer
 *   than the encrypted head, which did not move; it flips `storage_format`
 *   to 1 at the staged head, and moves the account's artifact usage from
 *   the encrypted blobs to the staged files. It refuses (413, the quota
 *   codes) when the owner's usage after it would exceed their storage
 *   allowance (one bucket for projects and files, migration 0049), in the
 *   same statement that ends the staging's quota exemption.
 * - The purge clears the room's encrypted ledger, then drops the groups,
 *   versions, envelopes, blobs and their R2 objects, wraps and archives a
 *   bounded step at a time, as an abandoned encrypt staging's cleanup does,
 *   and last any staged head document the cutover left unreferenced. (A
 *   resumed staging reuses a head equal to the journaled one rather than
 *   staging another, `e2eeReverseStaging.ts`.)
 * - An abandon drops the staged plaintext the same way.
 *
 * Served by `handleE2eeRequest` after the key rollout gate, key-table
 * readiness and, for writes, the session/erasure write authorization.
 * Here: E2EE_MIGRATION_ENABLED (with encrypted projects) and migrations
 * 0031–0034 and 0042, 503 without them; the reverse path also needs
 * E2EE_REVERSE_ENABLED and migration 0043.
 */
import { readBoundedRequestText } from './requestBody';
import { toBase64Url } from '@openzcad/crypto';
import {
  DECRYPT_STAGED_BLOB_METADATA_KEY,
  E2EE_MIGRATION_CODES,
  E2EE_MIGRATION_LEASE_TTL_MS,
  E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
  MAX_DECRYPT_STAGED_SESSIONS,
  type E2eeDecryptStagingResponse,
  type E2eeMigrationAttemptExpectation,
  type E2eeMigrationCutoverResponse,
  type E2eeMigrationLeaseResponse,
  type E2eeMigrationStepResponse,
  type E2eeProjectMigrationRecord,
  type E2eeProjectMigrationResponse
} from '@openzcad/shared';
import {
  D1R2PersistenceService,
  E2EE_INVITATION_TABLES,
  isE2eeAssistantConsentStorageReady,
  isE2eeLiveAgentConsentStorageReady,
  isE2eeContentBlobStorageReady,
  isE2eeDeviceRemovalStorageReady,
  isE2eeInvitationStorageReady,
  isE2eeMlsProposalStorageReady,
  isE2eeProjectGroupStorageReady,
  isE2eeProjectMigrationStorageReady,
  isE2eeProjectVersionStorageReady,
  assertClaimedDeleteComplete,
  claimObjectKeysForDelete,
  drainPendingObjects,
  ObjectKeyDeleteRetryError,
  isE2eeReverseStorageReady,
  isE2eeShareLinkStorageReady,
  isProjectStorageFormatReady,
  projectNotBeingDeletedSql,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import {
  checkStagingLease,
  decryptStagingFence,
  type StagingLease
} from './e2eeMigrationLease';
import {
  ProjectMeasurementRequestError,
  parseSaveProjectMeasurementsRequest
} from './projectMeasurements';
import { parseWorkspaceSession } from './workspaceSessions';
import { HttpError } from './validation';
import {
  RouteError,
  idField,
  invalid,
  json,
  record,
  refuse,
  deviceListMoved,
  deviceListUnchanged,
  refuseDeviceListMoved,
  requireCertifiedDevice,
  runBatch,
  type Authorization,
  type BatchResult
} from './e2eeProjects';
import { ENCRYPTED_DOCUMENT_MARKER } from './e2eeProjectDocuments';
import { plaintextCreationFloor } from './e2eePqAccountKeys';
import {
  NEVER,
  abandonedReaddStatements,
  createMigrationInvitation,
  cutoverMirrorStatements,
  listMigrationMembers,
  membersNotReadySql,
  requireMembersReady
} from './e2eeMigrationMembers';

const ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/migration(?:\/(lease|cutover|abandon|purge|plaintext|plaintext\/details|members|invitations))?$/;

/** The migration routes this module serves. */
export function isE2eeProjectMigrationPath(pathname: string): boolean {
  return ROUTE.test(pathname);
}

/**
 * Objects one abandon or purge call deletes at most (judgment: well within
 * a Worker invocation's subrequest budget), and plaintext rows one step
 * deletes without objects.
 */
export const MIGRATION_STEP_OBJECTS = 40;
const MIGRATION_STEP_ROWS = 200;
const MAX_BODY_CHARS = 4096;
/** The sweep leaves a browser this long before it finishes for it. */
export const MIGRATION_SWEEP_IDLE_MS = 60 * 60 * 1000;
const MIGRATION_SWEEP_ROWS = 5;
const MIGRATION_SWEEP_STEPS = 3;

/** The purge steps, in order. */
const PURGE_STEPS = [
  'room',
  'head',
  'revisions',
  'documents',
  'assets',
  'artifacts',
  'uploads',
  'records'
] as const;
type PurgeStep = (typeof PURGE_STEPS)[number];
const CLEANUP = 'cleanup';

/** The bindings the migration routes use. */
export interface MigrationEnv {
  DB?: D1Database;
  PROJECT_STORAGE?: unknown;
  ARTIFACTS?: unknown;
  PROJECT_ROOM?: unknown;
}

interface ObjectBucket {
  delete(key: string): Promise<void>;
}

interface RoomNamespace {
  getByName(name: string): { fetch(request: Request): Promise<Response> };
}

interface Context {
  db: D1Database;
  env: MigrationEnv;
  userId: string;
  authorization: Authorization;
  /** Slice 7-3: the reverse path is open and migration 0043 installed. */
  reverseEnabled: boolean;
}

interface MigrationRow {
  project_id: string;
  direction: 'encrypt' | 'decrypt';
  state: E2eeProjectMigrationRecord['state'];
  owner_user_id: string;
  device_id: string | null;
  lease_id: string | null;
  lease_expires_at: number | null;
  source_version: number;
  source_measurement_revision: number;
  staged_version: number;
  staged_hash: string | null;
  revision_count: number;
  blob_count: number;
  blob_bytes: number;
  purge_cursor: string | null;
  purged_rows: number;
  purged_objects: number;
  started_at: string;
  /** Migration 0053; absent before it. */
  attempt?: number;
  updated_at: string;
  cutover_at: string | null;
  finished_at: string | null;
}

// --- Rows ------------------------------------------------------------------

async function migrationRow(
  db: D1Database,
  projectId: string
): Promise<MigrationRow | null> {
  return db
    .prepare('SELECT * FROM e2ee_project_migrations WHERE project_id = ?')
    .bind(projectId)
    .first<MigrationRow>();
}

/** While staging, what is staged so far; afterwards, what the cutover saw. */
async function stagedCounts(
  db: D1Database,
  projectId: string
): Promise<{ revisions: number; blobs: number; blobBytes: number }> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM e2ee_project_revisions WHERE project_id = ?)
           AS revisions,
         (SELECT COUNT(*) FROM e2ee_content_blobs WHERE project_id = ?)
           AS blobs,
         (SELECT COALESCE(SUM(ciphertext_bytes), 0) FROM e2ee_content_blobs
          WHERE project_id = ?) AS blob_bytes`
    )
    .bind(projectId, projectId, projectId)
    .first<{ revisions: number; blobs: number; blob_bytes: number }>();
  return {
    revisions: row?.revisions ?? 0,
    blobs: row?.blobs ?? 0,
    blobBytes: row?.blob_bytes ?? 0
  };
}

async function recordOf(
  db: D1Database,
  row: MigrationRow,
  lease: string | null,
  now = Date.now()
): Promise<E2eeProjectMigrationRecord> {
  const counts =
    row.state === 'staging'
      ? await stagedCounts(db, row.project_id)
      : {
          revisions: row.revision_count,
          blobs: row.blob_count,
          blobBytes: row.blob_bytes
        };
  return {
    projectId: row.project_id,
    direction: row.direction,
    state: row.state,
    deviceId: row.device_id,
    leaseExpiresAt: row.lease_expires_at,
    leaseHeld:
      row.state === 'staging' &&
      lease !== null &&
      row.lease_id === lease &&
      (row.lease_expires_at ?? 0) > now,
    sourceVersion: row.source_version,
    stagedVersion: row.staged_version,
    stagedHash: row.staged_hash,
    revisionCount: counts.revisions,
    blobCount: counts.blobs,
    blobBytes: counts.blobBytes,
    purgeCursor: row.purge_cursor,
    purgedRows: row.purged_rows,
    purgedObjects: row.purged_objects,
    startedAt: row.started_at,
    ...(typeof row.attempt === 'number' ? { attempt: row.attempt } : {}),
    updatedAt: row.updated_at,
    cutoverAt: row.cutover_at,
    finishedAt: row.finished_at
  };
}

async function currentRecord(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<E2eeProjectMigrationRecord> {
  const row = await migrationRow(ctx.db, projectId);
  if (!row) refuse(404, 'E2EE_MIGRATION_NOT_FOUND', 'No migration found.');
  return recordOf(ctx.db, row, lease);
}

interface OwnedProject {
  storage_format: number;
  status: string | null;
  document_version: number;
}

/** The caller owns the project; a member learns only that, others nothing. */
async function requireOwnedProject(
  db: D1Database,
  userId: string,
  projectId: string
): Promise<OwnedProject> {
  const row = await db
    .prepare(
      `SELECT p.user_id, p.storage_format, p.status, p.document_version,
         EXISTS (SELECT 1 FROM project_members m
                 WHERE m.project_id = p.id AND m.user_id = ?) AS member
       FROM projects p WHERE p.id = ?`
    )
    .bind(userId, projectId)
    .first<OwnedProject & { user_id: string; member: number }>();
  if (!row) refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (row.user_id !== userId) {
    if (row.member && row.status !== 'deleted') {
      refuse(
        403,
        'E2EE_PROJECT_OWNER_ONLY',
        'Only the owner can encrypt this project.'
      );
    }
    refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  }
  return row;
}

/**
 * Refuses a cutover whose project a deletion claimed meanwhile, as a save of
 * it is refused: flipping the format would store a new head under it.
 */
async function refuseBeingDeleted(
  db: D1Database,
  projectId: string
): Promise<void> {
  const row = await db
    .prepare(`SELECT ${projectNotBeingDeletedSql('?')} AS kept`)
    .bind(projectId)
    .first<{ kept: number }>();
  if (!row?.kept) refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
}

/**
 * Which of Phase 5's sharing tables exist: encrypted invitations (slice
 * 5-3a, migration 0038) and encrypted share links (slice 5-10, migration
 * 0040). A shared check names only the ones installed.
 */
interface SharingTables {
  readonly invitations: boolean;
  readonly shareLinks: boolean;
}

async function sharingTables(db: D1Database): Promise<SharingTables> {
  const [invitations, shareLinks] = await Promise.all([
    isE2eeInvitationStorageReady(db),
    isE2eeShareLinkStorageReady(db)
  ]);
  return { invitations, shareLinks };
}

/**
 * Pending encrypted invitations and live encrypted share links, as extra
 * `OR` terms of a shared check (aliases prefixed with `alias`). Binds:
 * the project id and the time in milliseconds for invitations, then the
 * project id for links.
 *
 * `unboundOnly` (the encrypt direction, slice 7-4) leaves out re-add
 * invitations, which are bound to an existing member at once
 * (`accepted_by_user_id` set) and which {@link membersNotReadySql} reads
 * instead.
 */
function encryptedSharingSql(
  alias: string,
  tables: SharingTables,
  options: { readonly unboundOnly?: boolean } = {}
): string {
  return `${
    tables.invitations
      ? `
    OR EXISTS (SELECT 1 FROM e2ee_invitations ${alias}ei
               WHERE ${alias}ei.project_id = ? AND ${alias}ei.completed_at IS NULL
                 AND ${alias}ei.revoked_at IS NULL AND ${alias}ei.expires_at > ?${
                   options.unboundOnly
                     ? `
                 AND ${alias}ei.accepted_by_user_id IS NULL`
                     : ''
                 })`
      : ''
  }${
    tables.shareLinks
      ? `
    OR EXISTS (SELECT 1 FROM e2ee_share_links ${alias}el
               WHERE ${alias}el.project_id = ? AND ${alias}el.revoked_at IS NULL)`
      : ''
  }`;
}

function encryptedSharingBinds(
  projectId: string,
  now: number,
  tables: SharingTables
): unknown[] {
  return [
    ...(tables.invitations ? [projectId, now] : []),
    ...(tables.shareLinks ? [projectId] : [])
  ];
}

/**
 * What an encrypt migration cannot carry over, by the same SQL in the checks
 * and the fences: a pending encrypted invitation nobody accepted (slice
 * 5-3a; a re-add invitation of slice 7-4 is bound to a member at once), and
 * whatever else {@link encryptedSharingSql} counts as sharing where its
 * table is installed. Members are re-added (slice 7-4, decision M7(a):
 * {@link membersNotReadySql}); live plaintext share links and pending
 * plaintext invitations are revoked at the cutover (decision M8), and the
 * owner's browser offers encrypted ones after. Before slice 7-4, members
 * and pending plaintext invitations refused a start.
 */
function sharedSql(tables: SharingTables): string {
  return `(0${encryptedSharingSql('s', tables, { unboundOnly: true })})`;
}

const sharedBinds = (
  projectId: string,
  now: number,
  tables: SharingTables
): unknown[] => encryptedSharingBinds(projectId, now, tables);

async function requireUnshared(
  db: D1Database,
  projectId: string,
  now: number,
  tables: SharingTables
): Promise<void> {
  const shared = await db
    .prepare(`SELECT ${sharedSql(tables)} AS shared`)
    .bind(...sharedBinds(projectId, now, tables))
    .first<{ shared: number }>();
  if (shared?.shared) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.shared,
      'This project is shared in a way encrypting it cannot carry over, such as a pending encrypted invitation or a live encrypted share link. Revoke that first.'
    );
  }
}

/** Anything staged for the project, which a fresh start must not mix with. */
const STAGED_ROWS_SQL = `(EXISTS (SELECT 1 FROM e2ee_project_groups WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM e2ee_project_versions WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM e2ee_project_envelopes WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM e2ee_content_blobs WHERE project_id = ?))`;
const stagedRowsBinds = (projectId: string) => [
  projectId,
  projectId,
  projectId,
  projectId
];

function newLeaseId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await readBoundedRequestText(request, MAX_BODY_CHARS, () =>
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.')
  );
  if (text.length === 0) return {};
  try {
    return record(JSON.parse(text), 'Body');
  } catch (error) {
    if (error instanceof RouteError) throw error;
    invalid('Body must be JSON');
  }
}

/** Tells the project's room to lock or purge; true when there is none. */
async function tellRoom(
  env: MigrationEnv,
  projectId: string,
  action: 'lock' | 'purge',
  /** Slice 7-3: the room's encrypted state, for the reverse path. */
  encrypted = false
): Promise<boolean> {
  const rooms = env.PROJECT_ROOM as RoomNamespace | undefined;
  if (!rooms || typeof rooms.getByName !== 'function') return true;
  const url = new URL('https://project-room.internal/_internal/migration');
  url.searchParams.set('projectId', projectId);
  const response = await rooms.getByName(projectId).fetch(
    new Request(url, {
      method: 'POST',
      headers: {
        'x-openzcad-internal-migration': 'v1',
        'content-type': 'application/json'
      },
      body: JSON.stringify(encrypted ? { action, format: 2 } : { action })
    })
  );
  return response.ok;
}

/**
 * What locking the project's room confirmed: the plaintext version it
 * holds (null when it holds none, is already encrypted, or the deployment
 * binds no rooms at all), or that nothing could be confirmed.
 */
type RoomLock =
  { confirmed: true; version: number | null } | { confirmed: false };

/**
 * Takes back a lease the start issued but never handed out, because the
 * room did not confirm its lock. A fresh staging with nothing staged goes
 * back to `abandoned` with no cleanup due, so the plaintext unlocks and a
 * retry starts afresh; a resumed one keeps its staged rows under a lease
 * that lapses at once, which the retry takes over.
 */
async function withdrawLease(
  db: D1Database,
  projectId: string,
  leaseId: string,
  fresh: boolean
): Promise<void> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const statements: D1PreparedStatement[] = [];
  if (fresh) {
    statements.push(
      db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET state = 'abandoned', device_id = NULL, lease_id = NULL,
               lease_expires_at = NULL, updated_at = ?, finished_at = ?
           WHERE project_id = ? AND state = 'staging' AND lease_id = ?
             AND NOT ${STAGED_ROWS_SQL}`
        )
        .bind(nowIso, nowIso, projectId, leaseId, ...stagedRowsBinds(projectId))
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET lease_expires_at = ?, updated_at = ?
         WHERE project_id = ? AND state = 'staging' AND lease_id = ?`
      )
      .bind(now, nowIso, projectId, leaseId)
  );
  await runBatch(db, statements);
}

/**
 * Locks the project's room and answers the plaintext version it holds.
 * Only an explicit answer counts: a room that refused, failed, answered
 * something unreadable or could not be reached is unconfirmed, never "no
 * room", since edits it holds unsaved would be lost to the purge.
 */
async function lockRoom(
  env: MigrationEnv,
  projectId: string
): Promise<RoomLock> {
  const rooms = env.PROJECT_ROOM as RoomNamespace | undefined;
  if (!rooms || typeof rooms.getByName !== 'function') {
    return { confirmed: true, version: null };
  }
  const url = new URL('https://project-room.internal/_internal/migration');
  url.searchParams.set('projectId', projectId);
  let response: Response;
  try {
    response = await rooms.getByName(projectId).fetch(
      new Request(url, {
        method: 'POST',
        headers: {
          'x-openzcad-internal-migration': 'v1',
          'content-type': 'application/json'
        },
        body: JSON.stringify({ action: 'lock' })
      })
    );
  } catch {
    return { confirmed: false };
  }
  // An encrypted room holds no plaintext to lose.
  if (response.status === 204) return { confirmed: true, version: null };
  if (response.status !== 200) return { confirmed: false };
  const answer = (await response.json().catch(() => null)) as {
    latestVersion?: unknown;
  } | null;
  if (!answer || typeof answer !== 'object') return { confirmed: false };
  if (answer.latestVersion === null) return { confirmed: true, version: null };
  return typeof answer.latestVersion === 'number' &&
    Number.isSafeInteger(answer.latestVersion)
    ? { confirmed: true, version: answer.latestVersion }
    : { confirmed: false };
}

const leaseLost = (): never =>
  refuse(
    409,
    E2EE_MIGRATION_CODES.leaseLost,
    'This project’s migration lease lapsed or moved to another device. Start the migration again to resume.'
  );

// --- Start and lease ---------------------------------------------------------

const ATTEMPT_STATES: ReadonlySet<string> = new Set([
  'none',
  'staging',
  'cutover',
  'purging',
  'done',
  'abandoned'
]);

/**
 * A start's `expectedAttempt` (#1465 review), or null when it names none
 * (an older app's start, which nothing is checked against).
 */
function expectedAttemptOf(
  value: unknown
): E2eeMigrationAttemptExpectation | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    invalid('expectedAttempt must be an object');
  }
  const { state, attempt, startedAt } = value as Record<string, unknown>;
  if (typeof state !== 'string' || !ATTEMPT_STATES.has(state)) {
    invalid('expectedAttempt.state is not a migration state');
  }
  if (
    attempt !== null &&
    !(
      typeof attempt === 'number' &&
      Number.isSafeInteger(attempt) &&
      attempt >= 1
    )
  ) {
    invalid('expectedAttempt.attempt must be a positive integer or null');
  }
  if (
    startedAt !== null &&
    !(typeof startedAt === 'string' && startedAt.length <= 64)
  ) {
    invalid('expectedAttempt.startedAt must be a timestamp or null');
  }
  if ((state === 'none') !== (startedAt === null)) {
    invalid('expectedAttempt.startedAt is set exactly when a migration exists');
  }
  if (state === 'none' && attempt !== null) {
    invalid('expectedAttempt.attempt must be null without a migration');
  }
  return {
    state: state as E2eeMigrationAttemptExpectation['state'],
    attempt,
    startedAt
  };
}

/**
 * Whether the row is still the attempt the caller read: none, or the same
 * state and start time, and the same counter whenever the caller read one
 * (migration 0053). A counter the caller read is never dropped: a row
 * without one (no migration 0053 where the caller saw it) is not that
 * attempt, so the start writes nothing (#1465 review: a cached schema probe
 * must not turn a counted expectation into a state-and-time one).
 */
function isExpectedAttempt(
  row: MigrationRow | null,
  expected: E2eeMigrationAttemptExpectation
): boolean {
  if (expected.state === 'none') return row === null;
  return (
    row !== null &&
    row.state === expected.state &&
    row.started_at === expected.startedAt &&
    (expected.attempt === null || row.attempt === expected.attempt)
  );
}

/**
 * {@link isExpectedAttempt} as SQL over `table`'s existing row, for the
 * statement that writes it, so nothing another tab or device wrote since
 * the read slips in between. True without an expectation; never true for
 * `none` (an existing row is not none). Only after {@link isExpectedAttempt}
 * passed on the row read: a counted expectation then names the column,
 * which that row showed exists.
 */
function expectedAttemptSql(
  table: string,
  expected: E2eeMigrationAttemptExpectation | null
): { sql: string; binds: unknown[] } {
  if (!expected) return { sql: '1', binds: [] };
  if (expected.state === 'none') return { sql: '0', binds: [] };
  const byCounter = expected.attempt !== null;
  return {
    sql: `(${table}.state = ? AND ${table}.started_at = ?${
      byCounter ? ` AND ${table}.attempt = ?` : ''
    })`,
    binds: [
      expected.state,
      expected.startedAt,
      ...(byCounter ? [expected.attempt] : [])
    ]
  };
}

/**
 * Whether a start's upsert wrote its row, by the row its `RETURNING`
 * hands back. D1's `meta.changes` includes rows a trigger changed, so a
 * restart (the row and then migration 0053's counter) reports two.
 */
function startedRow(result: BatchResult | undefined): boolean {
  return (result?.results?.length ?? 0) === 1;
}

const attemptChanged = (): never =>
  refuse(
    409,
    E2EE_MIGRATION_CODES.attemptChanged,
    'This project’s encryption was started, cancelled or restarted elsewhere since this page read it. Nothing changed; check it again.'
  );

async function start(
  ctx: Context,
  projectId: string,
  body: Record<string, unknown>,
  lease: string | null
): Promise<Response> {
  if (body.direction === 'decrypt') {
    if (!ctx.reverseEnabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'Turning encryption off for a project is not available yet.'
      );
    }
    return startDecrypt(ctx, projectId, body, lease);
  }
  if (body.direction !== 'encrypt') invalid('direction must be encrypt');
  const deviceId = idField(body.deviceId, 'deviceId');
  const expected = expectedAttemptOf(body.expectedAttempt);
  await requireCertifiedDevice(ctx.db, ctx.userId, deviceId);
  const project = await requireOwnedProject(ctx.db, ctx.userId, projectId);
  if (project.status === 'deleted') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'Restore this project from the recycle bin before encrypting it.'
    );
  }
  const existing = await migrationRow(ctx.db, projectId);
  // #1465 review: the attempt the browser decided on (and the owner
  // approved the members for) is still the one here. The statements below
  // fence on it again, so a start, cancel or restart elsewhere in between
  // writes nothing either.
  if (expected && !isExpectedAttempt(existing, expected)) {
    attemptChanged();
  }
  if (
    project.storage_format !== 1 ||
    existing?.state === 'cutover' ||
    existing?.state === 'purging'
  ) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      project.storage_format === 1 && existing?.direction === 'decrypt'
        ? 'This project is still leaving encrypted storage. Try again once that finishes.'
        : 'This project is already end-to-end encrypted.'
    );
  }
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const sharing = await sharingTables(ctx.db);
  await requireUnshared(ctx.db, projectId, now, sharing);
  // Slice 7-4: every member ready to be re-added (or, on a resume,
  // re-added already), so the project is never locked while people are
  // waited for.
  await requireMembersReady(
    ctx.db,
    projectId,
    now,
    existing?.state === 'staging' ? existing.started_at : NEVER,
    'start'
  );
  const members = membersNotReadySql(sharing.invitations, 'start');
  const leaseId = newLeaseId();
  const expiresAt = now + E2EE_MIGRATION_LEASE_TTL_MS;
  if (existing?.state === 'staging') {
    // Resume: the same lease renews, a lapsed one is taken over (the
    // staged rows stay; the new holder reads them back and carries on).
    const own = lease !== null && existing.lease_id === lease;
    if (!own && (existing.lease_expires_at ?? 0) > now) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.leased,
        'Another device is encrypting this project.',
        {
          deviceId: existing.device_id,
          leaseExpiresAt: existing.lease_expires_at
        }
      );
    }
    const fence = expectedAttemptSql('e2ee_project_migrations', expected);
    const results = await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET device_id = ?, lease_id = ?, lease_expires_at = ?, updated_at = ?
           WHERE project_id = ? AND state = 'staging' AND owner_user_id = ?
             AND (lease_id IS ? OR lease_expires_at <= ?)
             AND ${fence.sql}
             AND ${ctx.authorization.sql}`
        )
        .bind(
          deviceId,
          leaseId,
          expiresAt,
          nowIso,
          projectId,
          ctx.userId,
          existing.lease_id,
          now,
          ...fence.binds,
          ...ctx.authorization.binds
        )
    ]);
    if ((results[0]?.meta?.changes ?? 0) !== 1) {
      const current = await migrationRow(ctx.db, projectId);
      if (expected && !isExpectedAttempt(current, expected)) {
        attemptChanged();
      }
      if (current?.state === 'staging') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.leased,
          'Another device is encrypting this project.'
        );
      }
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before encrypting this project.'
      );
    }
  } else {
    if (existing?.purge_cursor === CLEANUP) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.cleanupPending,
        'An earlier attempt is still being cleaned up. Finish abandoning it first.'
      );
    }
    const leftover = await ctx.db
      .prepare(`SELECT ${STAGED_ROWS_SQL} AS staged`)
      .bind(...stagedRowsBinds(projectId))
      .first<{ staged: number }>();
    if (leftover?.staged) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.cleanupPending,
        'Encrypted rows of an earlier attempt remain. Finish abandoning it first.'
      );
    }
    // One statement, fenced on everything checked above, the attempt the
    // browser read included: a new row only when it read none, and an
    // existing row only while it is still the one it read.
    const fence = expectedAttemptSql('e2ee_project_migrations', expected);
    const results = await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `INSERT INTO e2ee_project_migrations
             (project_id, direction, state, owner_user_id, device_id, lease_id,
              lease_expires_at, source_version, source_measurement_revision,
              started_at, updated_at)
           SELECT ?, 'encrypt', 'staging', ?, ?, ?, ?, p.document_version,
                  COALESCE((SELECT revision FROM project_measurements
                            WHERE project_id = p.id), 0), ?, ?
           FROM projects p
           WHERE p.id = ? AND p.user_id = ? AND p.storage_format = 1
             AND p.status <> 'deleted' AND ${ctx.authorization.sql}
             AND NOT ${sharedSql(sharing)} AND NOT ${members.sql}
             AND NOT ${STAGED_ROWS_SQL}
             AND (? = 1 OR EXISTS (SELECT 1 FROM e2ee_project_migrations m
                                   WHERE m.project_id = p.id))
           ON CONFLICT (project_id) DO UPDATE SET
             direction = excluded.direction, state = 'staging',
             device_id = excluded.device_id, lease_id = excluded.lease_id,
             lease_expires_at = excluded.lease_expires_at,
             source_version = excluded.source_version,
             source_measurement_revision = excluded.source_measurement_revision,
             staged_version = 0, staged_hash = NULL, revision_count = 0,
             blob_count = 0, blob_bytes = 0, purge_cursor = NULL,
             purged_rows = 0, purged_objects = 0,
             started_at = excluded.started_at, updated_at = excluded.updated_at,
             cutover_at = NULL, finished_at = NULL
           WHERE e2ee_project_migrations.state IN ('abandoned', 'done')
             AND e2ee_project_migrations.purge_cursor IS NULL
             AND ${fence.sql}
           RETURNING project_id`
        )
        .bind(
          projectId,
          ctx.userId,
          deviceId,
          leaseId,
          expiresAt,
          nowIso,
          nowIso,
          projectId,
          ctx.userId,
          ...ctx.authorization.binds,
          ...sharedBinds(projectId, now, sharing),
          ...members.binds(projectId, now, NEVER),
          ...stagedRowsBinds(projectId),
          !expected || expected.state === 'none' ? 1 : 0,
          ...fence.binds
        )
    ]);
    // Started exactly when the statement returned its row. Not
    // `meta.changes`: D1 counts trigger writes in it, and a restart
    // fires migration 0053's attempt trigger (#1465 review).
    if (!startedRow(results[0])) {
      const current = await migrationRow(ctx.db, projectId);
      if (expected && !isExpectedAttempt(current, expected)) {
        attemptChanged();
      }
      if (current?.state === 'staging') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.leased,
          'Another device is encrypting this project.'
        );
      }
      await requireUnshared(ctx.db, projectId, now, sharing);
      await requireMembersReady(ctx.db, projectId, now, NEVER, 'start');
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before encrypting this project.'
      );
    }
  }
  // Nothing the room holds may move on while the browser stages. The
  // cutover checks D1's head and measurements, not the room's, so a room
  // that kept its sockets could persist plaintext edits only it holds,
  // which the purge then deletes. Only an explicit answer confirms the
  // lock: no lease leaves here otherwise (#914 and #916 review).
  const room = await lockRoom(ctx.env, projectId);
  if (!room.confirmed) {
    try {
      await withdrawLease(
        ctx.db,
        projectId,
        leaseId,
        existing?.state !== 'staging'
      );
    } catch {
      // The lease still never leaves here, and lapses on its own.
    }
    refuse(
      503,
      'PROJECT_ROOM_UNAVAILABLE',
      'The project’s live session could not be locked right now, so nothing was staged. Try again in a moment.'
    );
  }
  // Slice 7-2: a room holding edits no checkpoint saved yet (its version
  // is ahead of the account's head) would lose them to the purge. A fresh
  // start stages nothing then: it is undone at once, and the owner saves
  // the project first. A resumed staging locked the room when it began.
  if (
    existing?.state !== 'staging' &&
    room.version !== null &&
    room.version > project.document_version
  ) {
    await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET state = 'abandoned', device_id = NULL, lease_id = NULL,
               lease_expires_at = NULL, updated_at = ?, finished_at = ?
           WHERE project_id = ? AND state = 'staging' AND lease_id = ?
             AND staged_version = 0`
        )
        .bind(nowIso, nowIso, projectId, leaseId)
    ]);
    refuse(
      409,
      E2EE_MIGRATION_CODES.roomAhead,
      'This project has edits from a live session that your account has not saved yet. Open it and save it, then try again.',
      { roomVersion: room.version, accountVersion: project.document_version }
    );
  }
  return json(
    {
      migration: await currentRecord(ctx, projectId, leaseId),
      leaseId
    } satisfies E2eeMigrationLeaseResponse,
    201
  );
}

async function renew(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<Response> {
  if (!lease) leaseLost();
  const now = Date.now();
  const results = await runBatch(ctx.db, [
    ctx.db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET lease_expires_at = ?, updated_at = ?
         WHERE project_id = ? AND owner_user_id = ? AND state = 'staging'
           AND lease_id = ? AND ${ctx.authorization.sql}`
      )
      .bind(
        now + E2EE_MIGRATION_LEASE_TTL_MS,
        new Date(now).toISOString(),
        projectId,
        ctx.userId,
        lease,
        ...ctx.authorization.binds
      )
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) leaseLost();
  return json({
    migration: await currentRecord(ctx, projectId, lease),
    leaseId: lease!
  } satisfies E2eeMigrationLeaseResponse);
}

// --- Cutover ---------------------------------------------------------------

/** Retained plaintext revisions without a staged named save (decision M9). */
const UNCOVERED_SQL = `SELECT pr.id FROM revisions pr
  WHERE pr.project_id = ? AND NOT EXISTS (
    SELECT 1 FROM e2ee_project_revisions sr
    JOIN e2ee_project_versions sv
      ON sv.project_id = sr.project_id
     AND sv.document_version = sr.document_version
    WHERE sr.project_id = pr.project_id AND sr.revision_id = pr.id
      AND sr.document_version <= ?
      AND (sv.envelope_key IS NOT NULL OR sv.envelope_inline IS NOT NULL))`;

/** A staged head with its body, its group and its project info. */
const STAGED_SQL = `(EXISTS (SELECT 1 FROM e2ee_project_versions sh
          WHERE sh.project_id = ? AND sh.document_version = ?
            AND sh.version_hash = ?
            AND (sh.envelope_key IS NOT NULL OR sh.envelope_inline IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM e2ee_project_versions sa
                  WHERE sa.project_id = ? AND sa.document_version > ?)
  AND EXISTS (SELECT 1 FROM e2ee_project_groups WHERE project_id = ?)
  AND EXISTS (SELECT 1 FROM e2ee_project_envelopes
              WHERE project_id = ? AND kind = 'project-info' AND scope = ''))`;

async function cutover(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<Response> {
  const project = await requireOwnedProject(ctx.db, ctx.userId, projectId);
  const row = await migrationRow(ctx.db, projectId);
  if (row?.state === 'staging' && row.direction === 'decrypt') {
    if (!ctx.reverseEnabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'Turning encryption off for a project is not available yet.'
      );
    }
    return cutoverDecrypt(ctx, projectId, lease, row, project);
  }
  if (!row || row.state !== 'staging' || row.direction !== 'encrypt') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project is not being staged for encryption.'
    );
  }
  const now = Date.now();
  if (!lease || row.lease_id !== lease || (row.lease_expires_at ?? 0) <= now) {
    leaseLost();
  }
  if (project.status === 'deleted') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'Restore this project from the recycle bin before encrypting it.'
    );
  }
  const measurement = await ctx.db
    .prepare('SELECT revision FROM project_measurements WHERE project_id = ?')
    .bind(projectId)
    .first<{ revision: number }>();
  if (
    project.document_version !== row.source_version ||
    (measurement?.revision ?? 0) !== row.source_measurement_revision
  ) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.stale,
      'This project changed after its encryption began. Abandon it and start again.'
    );
  }
  const nowSeconds = Math.floor(now / 1000);
  const sharing = await sharingTables(ctx.db);
  await requireUnshared(ctx.db, projectId, now, sharing);
  // Slice 7-4: every member re-added by an Add Commit of this staging.
  await requireMembersReady(ctx.db, projectId, now, row.started_at, 'cutover');
  const members = membersNotReadySql(sharing.invitations, 'cutover');
  const stagedBinds = [
    projectId,
    row.staged_version,
    row.staged_hash ?? '',
    projectId,
    row.staged_version,
    projectId,
    projectId
  ];
  const staged = await ctx.db
    .prepare(`SELECT ${STAGED_SQL} AS staged`)
    .bind(...stagedBinds)
    .first<{ staged: number }>();
  if (row.staged_version < 1 || !staged?.staged) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.notStaged,
      'Stage the encrypted head, its group and its project info first.'
    );
  }
  // The project's version only moves forward: a browser that knew the
  // plaintext head sees the encrypted one as newer.
  if (row.staged_version <= project.document_version) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.headBehind,
      'The staged head must be newer than the plaintext head it replaces.',
      { sourceVersion: project.document_version }
    );
  }
  const uncovered = await ctx.db
    .prepare(`${UNCOVERED_SQL} ORDER BY pr.created_at LIMIT 65`)
    .bind(projectId, row.staged_version)
    .all<{ id: string }>();
  if ((uncovered.results ?? []).length) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.revisionsIncomplete,
      'Every save state must be staged before the cutover.',
      { revisionIds: (uncovered.results ?? []).slice(0, 64).map((r) => r.id) }
    );
  }
  await refuseOverEncryptQuota(ctx.db, projectId, ctx.userId);
  const quota = encryptCutoverQuota(projectId, ctx.userId);
  const counts = await stagedCounts(ctx.db, projectId);
  const last = await ctx.db
    .prepare(
      `SELECT revision_id FROM e2ee_project_revisions WHERE project_id = ?
       ORDER BY document_version DESC LIMIT 1`
    )
    .bind(projectId)
    .first<{ revision_id: string }>();
  const nowIso = new Date(now).toISOString();
  // Everything after the first statement lands only beside this cutover.
  const cut = {
    sql: `EXISTS (SELECT 1 FROM e2ee_project_migrations
                  WHERE project_id = ? AND state = 'cutover' AND cutover_at = ?)`,
    binds: [projectId, nowIso]
  };
  const statements: D1PreparedStatement[] = [
    ctx.db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET state = 'cutover', lease_id = NULL, lease_expires_at = NULL,
             revision_count = ?, blob_count = ?, blob_bytes = ?,
             purge_cursor = ?, cutover_at = ?, updated_at = ?
         WHERE project_id = ? AND state = 'staging' AND direction = 'encrypt'
           AND owner_user_id = ? AND lease_id = ? AND lease_expires_at > ?
           AND staged_version = ? AND ${ctx.authorization.sql}
           AND EXISTS (SELECT 1 FROM projects cp
                       WHERE cp.id = ? AND cp.user_id = ?
                         AND cp.storage_format = 1 AND cp.status <> 'deleted'
                         AND ${projectNotBeingDeletedSql('cp.id')}
                         AND cp.document_version = e2ee_project_migrations.source_version
                         AND cp.document_version < e2ee_project_migrations.staged_version)
           AND COALESCE((SELECT revision FROM project_measurements
                         WHERE project_id = ?), 0)
               = e2ee_project_migrations.source_measurement_revision
           AND NOT ${sharedSql(sharing)}
           AND NOT ${members.sql}
           AND ${STAGED_SQL}
           AND NOT EXISTS (${UNCOVERED_SQL})
           AND NOT ${quota.over.sql}`
      )
      .bind(
        counts.revisions,
        counts.blobs,
        counts.blobBytes,
        PURGE_STEPS[0],
        nowIso,
        nowIso,
        projectId,
        ctx.userId,
        lease,
        now,
        row.staged_version,
        ...ctx.authorization.binds,
        projectId,
        ctx.userId,
        projectId,
        ...sharedBinds(projectId, now, sharing),
        ...members.binds(projectId, now, row.started_at),
        ...stagedBinds,
        projectId,
        row.staged_version,
        ...quota.over.binds
      ),
    // The format flips with the staged head; the plaintext row's name and
    // document go in the purge's first steps.
    ctx.db
      .prepare(
        `UPDATE projects
         SET storage_format = 2, document_version = ?, revision_count = ?,
             last_revision_id = ?, updated_at = ?
         WHERE id = ? AND storage_format = 1 AND ${cut.sql}`
      )
      .bind(
        row.staged_version,
        counts.revisions,
        last?.revision_id ?? null,
        nowIso,
        projectId,
        ...cut.binds
      ),
    // Decision M8: no plaintext link outlives the cutover.
    ctx.db
      .prepare(
        `UPDATE project_share_links SET revoked_at = MAX(?, created_at)
         WHERE project_id = ? AND revoked_at IS NULL AND ${cut.sql}`
      )
      .bind(nowSeconds, projectId, ...cut.binds),
    ctx.db
      .prepare(
        `UPDATE project_invitations SET revoked_at = MAX(?, created_at)
         WHERE project_id = ? AND accepted_at IS NULL AND revoked_at IS NULL
           AND ${cut.sql}`
      )
      .bind(nowSeconds, projectId, ...cut.binds),
    // Decision M10: the staged blobs count as artifact usage from now on,
    // as every later blob of a format-2 project does (migration 0042).
    ctx.db
      .prepare(
        `INSERT OR IGNORE INTO artifact_account_usage
           (owner_user_id, finalized_bytes, reserved_bytes, active_sessions)
         SELECT ?, 0, 0, 0 WHERE ${cut.sql}`
      )
      .bind(ctx.userId, ...cut.binds),
    ctx.db
      .prepare(
        `UPDATE artifact_account_usage
         SET finalized_bytes = finalized_bytes + (
           SELECT COALESCE(SUM(ciphertext_bytes), 0) FROM e2ee_content_blobs
           WHERE project_id = ?)
         WHERE owner_user_id = ? AND ${cut.sql}`
      )
      .bind(projectId, ctx.userId, ...cut.binds),
    // Slice 7-4: the members the Add Commits re-added, mirrored with the
    // format flip; re-add invitations nobody used end here.
    ...(sharing.invitations
      ? cutoverMirrorStatements(ctx.db, {
          projectId,
          ownerUserId: ctx.userId,
          stagedSince: row.started_at,
          nowIso,
          nowSeconds,
          cut
        })
      : [])
  ];
  const results = await runBatch(ctx.db, statements);
  if (
    (results[0]?.meta?.changes ?? 0) !== 1 ||
    (results[1]?.meta?.changes ?? 0) !== 1
  ) {
    // Something moved between the checks and the batch: say what.
    await refuseBeingDeleted(ctx.db, projectId);
    const current = await migrationRow(ctx.db, projectId);
    if (current?.state !== 'staging') {
      refuse(
        409,
        E2EE_MIGRATION_CODES.state,
        'This project is not being staged for encryption.'
      );
    }
    if (current.lease_id !== lease || (current.lease_expires_at ?? 0) <= now) {
      leaseLost();
    }
    // A file or document landed meanwhile that takes the owner over.
    await refuseOverEncryptQuota(ctx.db, projectId, ctx.userId);
    refuse(
      409,
      E2EE_MIGRATION_CODES.stale,
      'This project changed during the cutover. Check it and try again.'
    );
  }
  return json({
    migration: await currentRecord(ctx, projectId, null),
    revokedShareLinks: results[2]?.meta?.changes ?? 0,
    revokedInvitations: results[3]?.meta?.changes ?? 0
  } satisfies E2eeMigrationCutoverResponse);
}

/** Everything the owner stores, as migration 0049's triggers measure it. */
function storedByOwnerSql(): string {
  return `(COALESCE((SELECT qp.bytes FROM account_project_storage qp
                     WHERE qp.user_id = ?), 0)
    + COALESCE((SELECT qu.finalized_bytes + qu.reserved_bytes
                FROM artifact_account_usage qu
                WHERE qu.owner_user_id = ?), 0))`;
}

/** The owner's one storage allowance (migration 0049). */
const OWNER_LIMIT_SQL = `COALESCE((SELECT project_storage_limit_bytes FROM users
                           WHERE id = ?), 2147483648)`;

/**
 * The owner's storage as an encrypt cutover leaves it, once the purge has
 * removed the plaintext. Staged ciphertext counts toward nothing while
 * staging (decision M10, migration 0042), so the cutover, which ends that
 * exemption, must not publish it over the account's one storage allowance
 * (migration 0049). The cutover's own statement carries the negation of
 * `over`, so nothing between the check and the batch can move it.
 *
 * What the cutover changes: the project's retained envelopes and its
 * encrypted blobs start counting, and its plaintext (the inline head and
 * save states, document objects, source assets, files, and the reservations
 * of its plaintext uploads, which the purge's `uploads` step discards)
 * leaves with the purge. Over the allowance only when that grows what the account stores:
 * an encryption that shrinks it passes even for an account over its limit.
 * `files` holds when the blobs alone, less the files they replace, would go
 * over, so the refusal names files as the cause.
 */
function encryptCutoverQuota(
  projectId: string,
  userId: string
): { over: Condition; files: Condition } {
  const blobs = `(SELECT COALESCE(SUM(eb.ciphertext_bytes), 0)
    FROM e2ee_content_blobs eb WHERE eb.project_id = ?)`;
  const files = `(SELECT COALESCE(SUM(ea.bytes), 0) FROM artifacts ea
    WHERE ea.project_id = ?)`;
  const growth = `((SELECT COALESCE(SUM(ev.envelope_bytes), 0)
        FROM e2ee_project_versions ev
        WHERE ev.project_id = ?
          AND (ev.envelope_key IS NOT NULL OR ev.envelope_inline IS NOT NULL))
    + ${blobs}
    - COALESCE((SELECT ep.document_bytes * (ep.document_object_id IS NULL)
                FROM projects ep WHERE ep.id = ?), 0)
    - (SELECT COALESCE(SUM(er.document_bytes), 0) FROM revisions er
       WHERE er.project_id = ? AND er.document_object_id IS NULL)
    - (SELECT COALESCE(SUM(eo.stored_bytes), 0) FROM project_document_objects eo
       WHERE eo.project_id = ?)
    - (SELECT COALESCE(SUM(es.stored_bytes), 0) FROM project_storage_assets es
       WHERE es.project_id = ?)
    - (SELECT COALESCE(SUM(eu.reserved_bytes), 0) FROM upload_sessions eu
       WHERE eu.project_id = ? AND eu.e2ee_blob_kind IS NULL)
    - ${files})`;
  const growthBinds = Array<string>(8).fill(projectId);
  return {
    over: {
      sql: `(${growth} > 0
        AND ${storedByOwnerSql()} + ${growth} > ${OWNER_LIMIT_SQL})`,
      binds: [...growthBinds, userId, userId, ...growthBinds, userId]
    },
    files: {
      sql: `(${blobs} > ${files}
        AND ${storedByOwnerSql()} + ${blobs} - ${files} > ${OWNER_LIMIT_SQL})`,
      binds: [
        projectId,
        projectId,
        userId,
        userId,
        projectId,
        projectId,
        userId
      ]
    }
  };
}

/**
 * Refuses with the account's quota code when an encrypt cutover would go
 * over the owner's storage allowance (`encryptCutoverQuota`): 413
 * ARTIFACT_QUOTA_EXCEEDED when the encrypted files alone would, otherwise
 * PROJECT_STORAGE_QUOTA, with the limit. Nothing is changed: the project
 * stays plaintext, and its staging stays in place to be abandoned.
 */
async function refuseOverEncryptQuota(
  db: D1Database,
  projectId: string,
  userId: string
): Promise<void> {
  const quota = encryptCutoverQuota(projectId, userId);
  const row = await db
    .prepare(
      `SELECT ${quota.over.sql} AS over, ${quota.files.sql} AS files,
              (SELECT project_storage_limit_bytes FROM users WHERE id = ?)
                AS storage_limit`
    )
    .bind(...quota.over.binds, ...quota.files.binds, userId)
    .first<{ over: number; files: number; storage_limit: number | null }>();
  if (!row?.over) return;
  const limitBytes = row.storage_limit ?? 2147483648;
  if (row.files) {
    refuse(
      413,
      'ARTIFACT_QUOTA_EXCEEDED',
      'Your account does not have room for this project’s files encrypted. Nothing was changed; the project stays as it is.',
      { limitBytes }
    );
  }
  refuse(
    413,
    'PROJECT_STORAGE_QUOTA',
    'Your account does not have storage left to encrypt this project. Nothing was changed; the project stays as it is.',
    { limitBytes }
  );
}

// --- Abandon -----------------------------------------------------------------

function objectBucket(value: unknown): ObjectBucket | null {
  const bucket = value as Partial<ObjectBucket> | undefined;
  return bucket && typeof bucket.delete === 'function'
    ? (bucket as ObjectBucket)
    : null;
}

const projectStorageBucket = (env: MigrationEnv) =>
  objectBucket(env.PROJECT_STORAGE ?? env.ARTIFACTS);
const artifactBucket = (env: MigrationEnv) => objectBucket(env.ARTIFACTS);

function persistence(env: MigrationEnv): D1R2PersistenceService {
  return new D1R2PersistenceService(env as unknown as CloudflareEnv);
}

/** An abandoned staging of a plaintext project, inside a cleanup statement. */
const ABANDONED_FENCE = `EXISTS (SELECT 1 FROM e2ee_project_migrations am
  JOIN projects ap ON ap.id = am.project_id
  WHERE am.project_id = ? AND am.state = 'abandoned'
    AND am.purge_cursor = 'cleanup' AND ap.storage_format = 1)`;

/**
 * One bounded step of dropping a project's encrypted rows and objects (an
 * abandoned staging's, or since slice 7-3 a decrypted project's): its
 * encrypted upload sessions, its blobs, its R2 bodies, then every row of
 * the group, versions, envelopes, wraps and archives. True once nothing is
 * left.
 */
async function dropStaged(
  db: D1Database,
  env: MigrationEnv,
  projectId: string,
  /**
   * What every delete is fenced on (one bind, the project id): an
   * abandoned encrypt staging by default; slice 7-3 passes the purge of a
   * project turned back into plaintext.
   */
  fence: string = ABANDONED_FENCE
): Promise<{ complete: boolean; objects: number }> {
  let objects = 0;
  const sessions = await persistence(env).discardProjectUploadSessions(
    projectId,
    true,
    MIGRATION_STEP_OBJECTS
  );
  objects += sessions.discarded;
  if (sessions.remaining) return { complete: false, objects };
  // Listed under the fence, as `purgeObjects` lists: never another
  // attempt's live blobs.
  const blobs = await db
    .prepare(
      `SELECT blob_id, object_key FROM e2ee_content_blobs
       WHERE project_id = ? AND ${fence} ORDER BY blob_id LIMIT ?`
    )
    .bind(projectId, projectId, MIGRATION_STEP_OBJECTS + 1)
    .all<{ blob_id: string; object_key: string }>();
  const blobRows = (blobs.results ?? []).slice(0, MIGRATION_STEP_OBJECTS);
  if (blobRows.length) {
    const bucket = artifactBucket(env);
    if (!bucket) {
      refuse(503, 'E2EE_UNAVAILABLE', 'Encrypted storage is unavailable.');
    }
    // Migration 0050: a blob's key is reused by a retried upload of the same
    // blob id, so it is deleted only under a claim taken while the fence
    // holds and no other row names it.
    const claim = await claimObjectKeysForDelete(
      db,
      blobRows.map((row) => row.object_key),
      { blobs: blobRows.map((row) => row.blob_id) },
      { sql: fence, binds: [projectId] }
    );
    try {
      // Objects first: a failed delete keeps the rows, so a retry finds them.
      // Every started delete settles before any claim is released.
      assertClaimedDeleteComplete(claim, await claim.deleteObjects(bucket));
    } catch (error) {
      await claim.release();
      throw error;
    }
    objects += blobRows.length;
    const ids = JSON.stringify(blobRows.map((row) => row.blob_id));
    await runBatch(db, [
      db
        .prepare(
          `DELETE FROM e2ee_version_blobs WHERE project_id = ?
             AND blob_id IN (SELECT value FROM json_each(?))
             AND ${fence}`
        )
        .bind(projectId, ids, projectId),
      db
        .prepare(
          `UPDATE e2ee_content_blobs SET state = 'deleting'
           WHERE project_id = ? AND state = 'committed'
             AND blob_id IN (SELECT value FROM json_each(?))
             AND ${fence}`
        )
        .bind(projectId, ids, projectId),
      db
        .prepare(
          `DELETE FROM e2ee_content_blobs WHERE project_id = ?
             AND state = 'deleting'
             AND blob_id IN (SELECT value FROM json_each(?))
             AND ${fence}`
        )
        .bind(projectId, ids, projectId)
    ]).finally(() => claim.release());
    if ((blobs.results ?? []).length > MIGRATION_STEP_OBJECTS) {
      return { complete: false, objects };
    }
  }
  const bodies = await db
    .prepare(
      `SELECT document_version, envelope_key FROM e2ee_project_versions
       WHERE project_id = ? AND envelope_key IS NOT NULL AND ${fence}
       ORDER BY document_version LIMIT ?`
    )
    .bind(projectId, projectId, MIGRATION_STEP_OBJECTS + 1)
    .all<{ document_version: number; envelope_key: string }>();
  const bodyRows = (bodies.results ?? []).slice(0, MIGRATION_STEP_OBJECTS);
  if (bodyRows.length) {
    const bucket = projectStorageBucket(env);
    if (!bucket) {
      refuse(503, 'E2EE_UNAVAILABLE', 'Encrypted storage is unavailable.');
    }
    // Migration 0055: a body's key is its version hash, which an identical
    // write stores again, so it is deleted only under a claim taken while
    // the fence holds and no other version row names it.
    const claim = await claimObjectKeysForDelete(
      db,
      bodyRows.map((row) => row.envelope_key),
      {
        versions: bodyRows.map((row) => ({
          projectId,
          documentVersion: row.document_version
        }))
      },
      { sql: fence, binds: [projectId] }
    );
    try {
      assertClaimedDeleteComplete(claim, await claim.deleteObjects(bucket));
      objects += bodyRows.length;
      await runBatch(db, [
        db
          .prepare(
            `UPDATE e2ee_project_versions
             SET envelope_key = NULL, envelope_inline = NULL
             WHERE project_id = ?
               AND document_version IN (SELECT value FROM json_each(?))
               AND ${fence}`
          )
          .bind(
            projectId,
            JSON.stringify(bodyRows.map((row) => row.document_version)),
            projectId
          )
      ]);
    } finally {
      await claim.release();
    }
    if ((bodies.results ?? []).length > MIGRATION_STEP_OBJECTS) {
      return { complete: false, objects };
    }
  }
  // Objects failed encrypted writes left pending (migration 0055), all of
  // them: no encrypted write of this project can commit now.
  if (
    await drainPendingObjects(
      db,
      {
        'project-storage': projectStorageBucket(env),
        artifacts: artifactBucket(env)
      },
      projectId,
      {
        fence: { sql: fence, binds: [projectId] },
        limit: MIGRATION_STEP_OBJECTS
      }
    )
  ) {
    return { complete: false, objects };
  }
  const tables = [
    'e2ee_version_blobs',
    'e2ee_project_revisions',
    'e2ee_project_versions',
    'e2ee_project_envelopes',
    // L08 encrypted comment logs (migration 0060), when the table exists.
    ...((await db
      .prepare(
        `SELECT 1 AS ready FROM sqlite_master
         WHERE type = 'table' AND name = 'e2ee_project_comment_logs'`
      )
      .first<{ ready: number }>()
      .then((row) => row?.ready === 1))
      ? ['e2ee_project_comment_logs']
      : []),
    // L08 commenter links' grants and visitor comments (migration 0061).
    ...((await db
      .prepare(
        `SELECT 1 AS ready FROM sqlite_master
         WHERE type = 'table' AND name = 'e2ee_share_comments'`
      )
      .first<{ ready: number }>()
      .then((row) => row?.ready === 1))
      ? ['e2ee_share_comments', 'e2ee_share_comment_grants']
      : []),
    'e2ee_key_archives',
    'e2ee_project_keys',
    'e2ee_project_leaves',
    'e2ee_mls_commits',
    ...((await isE2eeDeviceRemovalStorageReady(db))
      ? ['e2ee_group_resets']
      : []),
    'e2ee_project_groups'
  ];
  await runBatch(db, [
    // Slice 7-4: an abandoned staging's re-adds of members go with its
    // group, so a new staging adds them again.
    ...(fence === ABANDONED_FENCE
      ? await abandonedReaddStatements(db, projectId, fence)
      : []),
    ...tables.map((table) =>
      db
        .prepare(`DELETE FROM ${table} WHERE project_id = ? AND ${fence}`)
        .bind(projectId, projectId)
    )
  ]);
  return { complete: true, objects };
}

async function finishCleanup(
  db: D1Database,
  projectId: string,
  objects: number,
  complete: boolean
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE e2ee_project_migrations
       SET purged_objects = purged_objects + ?, updated_at = ?
           ${complete ? ', purge_cursor = NULL, staged_version = 0, staged_hash = NULL, finished_at = ?' : ''}
       WHERE project_id = ? AND state = 'abandoned' AND purge_cursor = 'cleanup'`
    )
    .bind(objects, now, ...(complete ? [now] : []), projectId)
    .run();
}

async function abandon(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<Response> {
  await requireOwnedProject(ctx.db, ctx.userId, projectId);
  const row = await migrationRow(ctx.db, projectId);
  if (!row) refuse(404, 'E2EE_MIGRATION_NOT_FOUND', 'No migration found.');
  const now = Date.now();
  if (row.state === 'staging') {
    // The lease holder abandons; anyone of the owner's once it lapsed.
    if (lease !== row.lease_id && (row.lease_expires_at ?? 0) > now) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.leased,
        'Another device is encrypting this project.',
        { deviceId: row.device_id, leaseExpiresAt: row.lease_expires_at }
      );
    }
    const results = await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET state = 'abandoned', lease_id = NULL, lease_expires_at = NULL,
               purge_cursor = 'cleanup', updated_at = ?
           WHERE project_id = ? AND state = 'staging' AND owner_user_id = ?
             AND (lease_id IS ? OR lease_expires_at <= ?)
             AND ${ctx.authorization.sql}`
        )
        .bind(
          new Date(now).toISOString(),
          projectId,
          ctx.userId,
          row.lease_id,
          now,
          ...ctx.authorization.binds
        )
    ]);
    if ((results[0]?.meta?.changes ?? 0) !== 1) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.leased,
        'The migration changed meanwhile. Reload it.'
      );
    }
  } else if (row.state !== 'abandoned') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project is already encrypted; it can only be purged now.'
    );
  } else if (row.purge_cursor !== CLEANUP) {
    return json({
      migration: await recordOf(ctx.db, row, lease),
      complete: true
    } satisfies E2eeMigrationStepResponse);
  }
  const step =
    row.direction === 'decrypt'
      ? await dropStagedPlaintext(ctx.db, ctx.env, projectId)
      : await dropStaged(ctx.db, ctx.env, projectId);
  await finishCleanup(ctx.db, projectId, step.objects, step.complete);
  return json({
    migration: await currentRecord(ctx, projectId, null),
    complete: step.complete
  } satisfies E2eeMigrationStepResponse);
}

// --- Purge -------------------------------------------------------------------

/** The cutover project being purged, inside a purge statement. */
const PURGING_FENCE = `EXISTS (SELECT 1 FROM e2ee_project_migrations pm
  JOIN projects pp ON pp.id = pm.project_id
  WHERE pm.project_id = ? AND pm.state = 'purging' AND pp.storage_format = 2)`;

/**
 * Object keys among `keys` that a row of another project still names
 * (plaintext documents, assets, artifacts, upload sessions or encrypted
 * blobs): those stay in R2. Keys are per project today; the check keeps a
 * purge from ever deleting bytes a copy shares.
 */
async function keysInUseElsewhere(
  db: D1Database,
  projectId: string,
  keys: readonly string[]
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const blobs = (await isE2eeContentBlobStorageReady(db))
    ? `OR EXISTS (SELECT 1 FROM e2ee_content_blobs b
                  WHERE b.object_key = k.value AND b.project_id <> ?)`
    : '';
  const { results } = await db
    .prepare(
      `SELECT k.value AS object_key FROM json_each(?) k
       WHERE EXISTS (SELECT 1 FROM artifacts a
                     WHERE a.object_key = k.value AND a.project_id <> ?)
          OR EXISTS (SELECT 1 FROM project_storage_assets s
                     WHERE s.object_key = k.value AND s.project_id <> ?)
          OR EXISTS (SELECT 1 FROM project_document_objects d
                     WHERE d.object_key = k.value AND d.project_id <> ?)
          OR EXISTS (SELECT 1 FROM upload_sessions u
                     WHERE u.object_key = k.value AND u.project_id <> ?)
          ${blobs}`
    )
    .bind(
      JSON.stringify(keys),
      projectId,
      projectId,
      projectId,
      projectId,
      ...(blobs ? [projectId] : [])
    )
    .all<{ object_key: string }>();
  return new Set((results ?? []).map((row) => row.object_key));
}

interface StepOutcome {
  /** The step has more to do (false: move on). */
  more: boolean;
  rows: number;
  objects: number;
}

/** Deletes up to a step's worth of one table's objects, then their rows. */
async function purgeObjects(
  db: D1Database,
  projectId: string,
  bucket: ObjectBucket | null,
  table: 'project_document_objects' | 'project_storage_assets' | 'artifacts',
  extraDeletes: readonly string[] = [],
  /**
   * What every delete is fenced on (one bind, the project id): the purge
   * of a cut-over project by default; slice 7-3 passes the cleanup of an
   * abandoned decrypt staging.
   */
  fence: string = PURGING_FENCE
): Promise<StepOutcome> {
  // Listed under the fence too: only while this purge or cleanup still owns
  // the project's rows. A cleanup that resumes after the owner abandoned
  // and finished a newer attempt lists nothing, so it never deletes the
  // newer attempt's live objects before its own fenced delete would refuse.
  const { results } = await db
    .prepare(
      `SELECT id, object_key FROM ${table} WHERE project_id = ? AND ${fence}
       ORDER BY id LIMIT ?`
    )
    .bind(projectId, projectId, MIGRATION_STEP_OBJECTS + 1)
    .all<{ id: string; object_key: string }>();
  const rows = (results ?? []).slice(0, MIGRATION_STEP_OBJECTS);
  if (rows.length === 0) return { more: false, rows: 0, objects: 0 };
  if (!bucket) {
    refuse(
      503,
      'PROJECT_STORAGE_UNAVAILABLE',
      'Project storage is unavailable.'
    );
  }
  const shared = await keysInUseElsewhere(
    db,
    projectId,
    rows.map((row) => row.object_key)
  );
  const owned = rows.filter((row) => !shared.has(row.object_key));
  // Migration 0050: a key is deleted from R2 only under a claim taken while
  // this step's fence holds and no other row names it. A step that listed
  // its rows, paused, and resumed after a newer attempt stored the same
  // content-addressed key claims nothing, so it removes nothing live.
  const listedIds = rows.map((row) => row.id);
  const claim = await claimObjectKeysForDelete(
    db,
    owned.map((row) => row.object_key),
    table === 'artifacts'
      ? { artifacts: listedIds }
      : table === 'project_storage_assets'
        ? { assets: listedIds }
        : { documentObjects: listedIds },
    { sql: fence, binds: [projectId] }
  );
  try {
    // Objects first: a failed delete keeps the rows, so a retry finds them.
    // Every started delete settles before any claim is released, and a
    // key whose delete failed stays claimed until its claim lapses.
    const outcome = await claim.deleteObjects(bucket);
    assertClaimedDeleteComplete(claim, outcome);
    const ids = JSON.stringify(listedIds);
    await runBatch(db, [
      ...extraDeletes.map((sql) =>
        db
          .prepare(`${sql} IN (SELECT value FROM json_each(?)) AND ${fence}`)
          .bind(ids, projectId)
      ),
      db
        .prepare(
          `DELETE FROM ${table} WHERE project_id = ?
             AND id IN (SELECT value FROM json_each(?)) AND ${fence}`
        )
        .bind(projectId, ids, projectId)
    ]);
    return {
      more: (results ?? []).length > MIGRATION_STEP_OBJECTS,
      rows: rows.length,
      objects: outcome.deleted.size
    };
  } finally {
    await claim.release();
  }
}

async function purgeStep(
  db: D1Database,
  env: MigrationEnv,
  projectId: string,
  step: PurgeStep
): Promise<StepOutcome> {
  switch (step) {
    case 'room': {
      let cleared: boolean;
      try {
        cleared = await tellRoom(env, projectId, 'purge');
      } catch {
        cleared = false;
      }
      if (!cleared) {
        refuse(
          503,
          'PROJECT_ROOM_UNAVAILABLE',
          'The project’s room could not be cleared right now. Try again.'
        );
      }
      return { more: false, rows: 0, objects: 0 };
    }
    case 'head': {
      const results = await runBatch(db, [
        db
          .prepare(
            `UPDATE projects
             SET name = '', document_json = ?, document_object_id = NULL,
                 document_bytes = 0
             WHERE id = ? AND storage_format = 2 AND ${PURGING_FENCE}`
          )
          .bind(ENCRYPTED_DOCUMENT_MARKER, projectId, projectId)
      ]);
      return { more: false, rows: results[0]?.meta?.changes ?? 0, objects: 0 };
    }
    case 'revisions': {
      const results = await runBatch(db, [
        db
          .prepare(
            `DELETE FROM revisions WHERE id IN (
               SELECT id FROM revisions WHERE project_id = ? LIMIT ?)
               AND ${PURGING_FENCE}`
          )
          .bind(projectId, MIGRATION_STEP_ROWS, projectId)
      ]);
      const rows = results[0]?.meta?.changes ?? 0;
      return { more: rows >= MIGRATION_STEP_ROWS, rows, objects: 0 };
    }
    case 'documents':
      return purgeObjects(
        db,
        projectId,
        projectStorageBucket(env),
        'project_document_objects'
      );
    case 'assets':
      return purgeObjects(
        db,
        projectId,
        projectStorageBucket(env),
        'project_storage_assets'
      );
    case 'artifacts':
      return purgeObjects(db, projectId, artifactBucket(env), 'artifacts', [
        'DELETE FROM project_copy_source_archives WHERE artifact_id',
        'DELETE FROM artifact_mesh_discards WHERE artifact_id'
      ]);
    case 'uploads': {
      const sessions = await persistence(env).discardProjectUploadSessions(
        projectId,
        false,
        MIGRATION_STEP_OBJECTS
      );
      return {
        more: sessions.remaining,
        rows: sessions.discarded,
        objects: sessions.discarded
      };
    }
    case 'records': {
      // L08: a plaintext project's review comments are plaintext the
      // account must not keep once the project is encrypted (ADR-024).
      // Encrypted comments are not offered yet, so they are not carried.
      const comments = (await isProjectCommentStorageReady(db))
        ? [
            db
              .prepare(
                `DELETE FROM project_comments
                 WHERE project_id = ? AND ${PURGING_FENCE}`
              )
              .bind(projectId, projectId)
          ]
        : [];
      const results = await runBatch(db, [
        ...comments,
        db
          .prepare(
            `DELETE FROM project_measurements
             WHERE project_id = ? AND ${PURGING_FENCE}`
          )
          .bind(projectId, projectId),
        db
          .prepare(
            `DELETE FROM project_workspace_sessions
             WHERE project_id = ? AND ${PURGING_FENCE}`
          )
          .bind(projectId, projectId),
        db
          .prepare(
            `DELETE FROM artifact_mesh_discards
             WHERE project_id = ? AND ${PURGING_FENCE}`
          )
          .bind(projectId, projectId)
      ]);
      return {
        more: false,
        rows: results.reduce(
          (total, result) => total + (result.meta?.changes ?? 0),
          0
        ),
        objects: 0
      };
    }
  }
}

/**
 * One bounded purge call: steps run in order until one has more to do or
 * the object budget is spent. True once the purge is done.
 */
export async function purgeMigratedProject(
  db: D1Database,
  env: MigrationEnv,
  projectId: string,
  authorization: Authorization
): Promise<boolean> {
  let row = await migrationRow(db, projectId);
  if (!row) return true;
  if (row.state === 'done') return true;
  if (row.state === 'cutover') {
    await runBatch(db, [
      db
        .prepare(
          `UPDATE e2ee_project_migrations SET state = 'purging', updated_at = ?
           WHERE project_id = ? AND state = 'cutover' AND ${authorization.sql}`
        )
        .bind(new Date().toISOString(), projectId, ...authorization.binds)
    ]);
    row = await migrationRow(db, projectId);
    if (row?.state !== 'purging') {
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before purging this project.'
      );
    }
  }
  if (row.state !== 'purging') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project has not been cut over to encrypted storage.'
    );
  }
  // Slice 7-3: a project turned back into plaintext purges its encrypted
  // rows instead.
  const decrypt = row.direction === 'decrypt';
  const steps: readonly string[] = decrypt ? DECRYPT_PURGE_STEPS : PURGE_STEPS;
  const runStep = (step: string) =>
    decrypt
      ? decryptPurgeStep(db, env, projectId, step as DecryptPurgeStep)
      : purgeStep(db, env, projectId, step as PurgeStep);
  let index = Math.max(0, steps.indexOf(row.purge_cursor ?? steps[0]!));
  let spent = 0;
  while (index < steps.length && spent < MIGRATION_STEP_OBJECTS) {
    const step = steps[index]!;
    const outcome = await runStep(step);
    spent += Math.max(outcome.objects, outcome.rows > 0 ? 1 : 0);
    const next = outcome.more ? index : index + 1;
    const done = next >= steps.length;
    const now = new Date().toISOString();
    const previousCursor = row.purge_cursor;
    const moved = await runBatch(db, [
      db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET purge_cursor = ?, purged_rows = purged_rows + ?,
               purged_objects = purged_objects + ?, updated_at = ?
               ${done ? ", state = 'done', finished_at = ?" : ''}
           WHERE project_id = ? AND state = 'purging' AND purge_cursor IS ?
             AND ${authorization.sql}`
        )
        .bind(
          done ? null : steps[next]!,
          outcome.rows,
          outcome.objects,
          now,
          ...(done ? [now] : []),
          projectId,
          row.purge_cursor ?? steps[0]!,
          ...authorization.binds
        )
    ]);
    const current = await migrationRow(db, projectId);
    if (!current || current.state !== 'purging') return true;
    // Nothing moved it, not even another purge: the session predicate
    // refused the write.
    if (
      (moved[0]?.meta?.changes ?? 0) !== 1 &&
      current.purge_cursor === previousCursor
    ) {
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before purging this project.'
      );
    }
    row = current;
    index = Math.max(0, steps.indexOf(row.purge_cursor ?? steps[0]!));
    if (outcome.more && outcome.objects === 0 && outcome.rows === 0) break;
  }
  return false;
}

async function purge(ctx: Context, projectId: string): Promise<Response> {
  const project = await requireOwnedProject(ctx.db, ctx.userId, projectId);
  const row = await migrationRow(ctx.db, projectId);
  // A project turned back into plaintext (slice 7-3) is format 1 by now.
  const cutFormat = row?.direction === 'decrypt' ? 1 : 2;
  if (!row || project.storage_format !== cutFormat) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project has not been cut over to encrypted storage.'
    );
  }
  const complete = await purgeMigratedProject(
    ctx.db,
    ctx.env,
    projectId,
    ctx.authorization
  );
  return json({
    migration: await currentRecord(ctx, projectId, null),
    complete
  } satisfies E2eeMigrationStepResponse);
}

// --- Slice 7-3: the beta-only reverse path ------------------------------------

/**
 * Who else can open an encrypted project, by the same SQL in the checks and
 * the fences: members, pending plaintext invitations, live plaintext share
 * links and, where installed, pending encrypted invitations (migration
 * 0038) and live encrypted share links (migration 0040). Binds: the
 * project id three times and the time in seconds, then
 * {@link encryptedSharingBinds}.
 */
function decryptSharedSql(tables: SharingTables): string {
  return `(EXISTS (SELECT 1 FROM project_members dsm WHERE dsm.project_id = ?)
    OR EXISTS (SELECT 1 FROM project_invitations dsi
               WHERE dsi.project_id = ? AND dsi.accepted_at IS NULL
                 AND dsi.revoked_at IS NULL AND dsi.expires_at >= ?)
    OR EXISTS (SELECT 1 FROM project_share_links dsl
               WHERE dsl.project_id = ? AND dsl.revoked_at IS NULL)${encryptedSharingSql(
                 'd',
                 tables
               )})`;
}

function decryptSharedBinds(
  projectId: string,
  now: number,
  tables: SharingTables
): unknown[] {
  const seconds = Math.floor(now / 1000);
  return [
    projectId,
    projectId,
    seconds,
    projectId,
    ...encryptedSharingBinds(projectId, now, tables)
  ];
}

/** Decision D2: an account that opted in cannot hold new plaintext. */
const OPTED_IN_SQL = `EXISTS (SELECT 1 FROM e2ee_project_preferences dop
  WHERE dop.user_id = ? AND dop.encrypt_new_projects = 1)`;

/** Anything plaintext of the project a fresh decrypt staging must not mix with. */
const PLAINTEXT_ROWS_SQL = `(EXISTS (SELECT 1 FROM revisions WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM project_document_objects WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM project_storage_assets WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM artifacts WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM project_measurements WHERE project_id = ?)
  OR EXISTS (SELECT 1 FROM project_workspace_sessions WHERE project_id = ?))`;
const plaintextRowsBinds = (projectId: string) =>
  Array.from({ length: 6 }, () => projectId);

/** The encrypted measurements' sequence, which a cutover checks. */
const ENCRYPTED_MEASUREMENTS_SQL = `COALESCE((SELECT sequence FROM e2ee_project_envelopes
  WHERE project_id = ? AND kind = 'measurements' AND scope = ''), 0)`;

/** An abandoned decrypt staging, inside a cleanup statement. */
const DECRYPT_ABANDONED_FENCE = `EXISTS (SELECT 1 FROM e2ee_project_migrations dam
  JOIN projects dap ON dap.id = dam.project_id
  WHERE dam.project_id = ? AND dam.direction = 'decrypt'
    AND dam.state = 'abandoned' AND dam.purge_cursor = 'cleanup'
    AND dap.storage_format = 2)`;

/** A decrypted project's purge, inside a purge statement. */
const DECRYPT_PURGING_FENCE = `EXISTS (SELECT 1 FROM e2ee_project_migrations dpm
  JOIN projects dpp ON dpp.id = dpm.project_id
  WHERE dpm.project_id = ? AND dpm.direction = 'decrypt'
    AND dpm.state = 'purging' AND dpp.storage_format = 1)`;

/**
 * The purge steps of a project turned back into plaintext, in order: the
 * room's encrypted ledger, the encrypted rows and objects, then any staged
 * plaintext document object the cutover left unreferenced.
 */
const DECRYPT_PURGE_STEPS = ['room', 'encrypted', 'superseded'] as const;
type DecryptPurgeStep = (typeof DECRYPT_PURGE_STEPS)[number];

/** Retained encrypted save states without a staged plaintext one. */
const UNCOVERED_DECRYPT_SQL = `SELECT er.revision_id FROM e2ee_project_revisions er
  JOIN e2ee_project_versions ev
    ON ev.project_id = er.project_id
   AND ev.document_version = er.document_version
  WHERE er.project_id = ?
    AND (ev.envelope_key IS NOT NULL OR ev.envelope_inline IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM revisions pr
                    WHERE pr.project_id = er.project_id
                      AND pr.id = er.revision_id)`;

const decryptShared = (): never =>
  refuse(
    409,
    E2EE_MIGRATION_CODES.shared,
    'Only a project nobody else can open can stop being encrypted. Remove its members, pending invitations and share links first.'
  );

const decryptOptedIn = (): never =>
  refuse(
    409,
    E2EE_MIGRATION_CODES.optedIn,
    'Your account encrypts new projects, so it cannot hold a plaintext one. Turn off “Encrypt new projects” in Settings › Encryption first.'
  );

async function requirePlaintextFloorOpen(ctx: Context) {
  const floor = await plaintextCreationFloor(ctx.db, ctx.userId);
  if (floor.closed) {
    refuse(
      409,
      E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
      'This account uses post-quantum end-to-end encryption. Unlock encryption in Settings › Encryption and turn off “Encrypt new projects” before turning off this project’s encryption.'
    );
  }
  return floor.guard;
}

async function requireDecryptable(
  ctx: Context,
  projectId: string,
  now: number
) {
  const sharing = await sharingTables(ctx.db);
  const row = await ctx.db
    .prepare(
      `SELECT ${decryptSharedSql(sharing)} AS shared,
              ${OPTED_IN_SQL} AS opted_in`
    )
    .bind(...decryptSharedBinds(projectId, now, sharing), ctx.userId)
    .first<{ shared: number; opted_in: number }>();
  if (row?.opted_in) decryptOptedIn();
  if (row?.shared) decryptShared();
  return { sharing, floor: await requirePlaintextFloorOpen(ctx) };
}

async function startDecrypt(
  ctx: Context,
  projectId: string,
  body: Record<string, unknown>,
  lease: string | null
): Promise<Response> {
  const deviceId = idField(body.deviceId, 'deviceId');
  await requireCertifiedDevice(ctx.db, ctx.userId, deviceId);
  const project = await requireOwnedProject(ctx.db, ctx.userId, projectId);
  if (project.status === 'deleted') {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'Restore this project from the recycle bin before turning its encryption off.'
    );
  }
  if (project.storage_format !== 2) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project is not end-to-end encrypted.'
    );
  }
  const existing = await migrationRow(ctx.db, projectId);
  if (
    existing &&
    (existing.state === 'cutover' ||
      existing.state === 'purging' ||
      (existing.state === 'staging' && existing.direction !== 'decrypt'))
  ) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'This project’s encryption is still finishing. Try again once it is done.'
    );
  }
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const { sharing, floor } = await requireDecryptable(ctx, projectId, now);
  const leaseId = newLeaseId();
  const expiresAt = now + E2EE_MIGRATION_LEASE_TTL_MS;
  if (existing?.state === 'staging') {
    // Resume, as an encrypt staging does: the same lease renews, a lapsed
    // one is taken over and the new holder carries on from the journal.
    const own = lease !== null && existing.lease_id === lease;
    if (!own && (existing.lease_expires_at ?? 0) > now) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.leased,
        'Another device is turning this project’s encryption off.',
        {
          deviceId: existing.device_id,
          leaseExpiresAt: existing.lease_expires_at
        }
      );
    }
    const results = await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET device_id = ?, lease_id = ?, lease_expires_at = ?, updated_at = ?
           WHERE project_id = ? AND state = 'staging' AND direction = 'decrypt'
             AND owner_user_id = ? AND (lease_id IS ? OR lease_expires_at <= ?)
             AND ${ctx.authorization.sql}
             AND ${floor.sql}`
        )
        .bind(
          deviceId,
          leaseId,
          expiresAt,
          nowIso,
          projectId,
          ctx.userId,
          existing.lease_id,
          now,
          ...ctx.authorization.binds,
          ...floor.bindings
        )
    ]);
    if ((results[0]?.meta?.changes ?? 0) !== 1) {
      await requirePlaintextFloorOpen(ctx);
      const current = await migrationRow(ctx.db, projectId);
      if (current?.state === 'staging') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.leased,
          'Another device is turning this project’s encryption off.'
        );
      }
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before turning this project’s encryption off.'
      );
    }
  } else {
    if (existing?.purge_cursor === CLEANUP) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.cleanupPending,
        'An earlier attempt is still being cleaned up. Finish abandoning it first.'
      );
    }
    const leftover = await ctx.db
      .prepare(`SELECT ${PLAINTEXT_ROWS_SQL} AS staged`)
      .bind(...plaintextRowsBinds(projectId))
      .first<{ staged: number }>();
    if (leftover?.staged) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.cleanupPending,
        'Plaintext rows of an earlier attempt remain. Finish abandoning it first.'
      );
    }
    // One statement, fenced on everything checked above.
    const results = await runBatch(ctx.db, [
      ctx.db
        .prepare(
          `INSERT INTO e2ee_project_migrations
             (project_id, direction, state, owner_user_id, device_id, lease_id,
              lease_expires_at, source_version, source_measurement_revision,
              started_at, updated_at)
           SELECT ?, 'decrypt', 'staging', ?, ?, ?, ?, p.document_version,
                  COALESCE((SELECT sequence FROM e2ee_project_envelopes
                            WHERE project_id = p.id AND kind = 'measurements'
                              AND scope = ''), 0), ?, ?
           FROM projects p
           WHERE p.id = ? AND p.user_id = ? AND p.storage_format = 2
             AND p.status <> 'deleted' AND ${ctx.authorization.sql}
             AND NOT ${decryptSharedSql(sharing)}
             AND NOT ${OPTED_IN_SQL}
             AND ${floor.sql}
             AND NOT ${PLAINTEXT_ROWS_SQL}
           ON CONFLICT (project_id) DO UPDATE SET
             direction = excluded.direction, state = 'staging',
             device_id = excluded.device_id, lease_id = excluded.lease_id,
             lease_expires_at = excluded.lease_expires_at,
             source_version = excluded.source_version,
             source_measurement_revision = excluded.source_measurement_revision,
             staged_version = 0, staged_hash = NULL, revision_count = 0,
             blob_count = 0, blob_bytes = 0, purge_cursor = NULL,
             purged_rows = 0, purged_objects = 0,
             started_at = excluded.started_at, updated_at = excluded.updated_at,
             cutover_at = NULL, finished_at = NULL
           WHERE e2ee_project_migrations.state IN ('abandoned', 'done')
             AND e2ee_project_migrations.purge_cursor IS NULL
           RETURNING project_id`
        )
        .bind(
          projectId,
          ctx.userId,
          deviceId,
          leaseId,
          expiresAt,
          nowIso,
          nowIso,
          projectId,
          ctx.userId,
          ...ctx.authorization.binds,
          ...decryptSharedBinds(projectId, now, sharing),
          ctx.userId,
          ...floor.bindings,
          ...plaintextRowsBinds(projectId)
        )
    ]);
    // Started exactly when the statement returned its row. Not
    // `meta.changes`: D1 counts trigger writes in it, and a restart
    // fires migration 0053's attempt trigger (#1465 review).
    if (!startedRow(results[0])) {
      const current = await migrationRow(ctx.db, projectId);
      if (current?.state === 'staging') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.leased,
          'Another device is turning this project’s encryption off.'
        );
      }
      await requireDecryptable(ctx, projectId, now);
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before turning this project’s encryption off.'
      );
    }
  }
  // The encrypted room's connections close, so nothing it relays moves the
  // head on while the browser stages; its writes reach the account's log
  // as they happen, so it holds nothing unsaved. A room that cannot be
  // told still meets the cutover's check that the head did not move.
  try {
    await tellRoom(ctx.env, projectId, 'lock', true);
  } catch {
    // Best effort; see above.
  }
  return json(
    {
      migration: await currentRecord(ctx, projectId, leaseId),
      leaseId
    } satisfies E2eeMigrationLeaseResponse,
    201
  );
}

/** Staged plaintext counts of a decrypting project: save states and files. */
async function stagedPlaintextCounts(
  db: D1Database,
  projectId: string
): Promise<{ revisions: number; files: number; fileBytes: number }> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM revisions WHERE project_id = ?) AS revisions,
         (SELECT COUNT(*) FROM artifacts WHERE project_id = ?) AS files,
         (SELECT COALESCE(SUM(bytes), 0) FROM artifacts WHERE project_id = ?)
           AS file_bytes`
    )
    .bind(projectId, projectId, projectId)
    .first<{ revisions: number; files: number; file_bytes: number }>();
  return {
    revisions: row?.revisions ?? 0,
    files: row?.files ?? 0,
    fileBytes: row?.file_bytes ?? 0
  };
}

/** A SQL condition with its binds. */
interface Condition {
  readonly sql: string;
  readonly binds: readonly unknown[];
}

/**
 * The owner's storage as a decrypt cutover leaves it. Staged files and
 * documents count toward nothing while staging (migration 0043), so a lease
 * holder could stage more than the encrypted project held; the cutover,
 * which ends that exemption, must not publish it over the account's one
 * storage allowance (migration 0049). The condition holds when the cutover
 * would; the cutover's own statement carries its negation, so nothing
 * between the check and the batch can move it.
 *
 * Everything the account stores now (migration 0049's project storage and
 * the file usage, finalized and reserved), plus what the cutover changes:
 * the staged files join the file usage and the encrypted blobs leave it (as
 * the cutover's usage update computes it), the project's staged document
 * objects and storage assets leave the staged view, and its retained
 * envelopes stop counting with its format. Over the allowance, when the
 * cutover grows it (the triggers' rule: what does not grow passes).
 *
 * `files` holds when the staged files alone, less the blobs they replace,
 * would go over, so the refusal names files as the cause. Defaults as the
 * triggers': 2 GiB for an account without its own limit.
 */
function decryptCutoverQuota(
  projectId: string,
  userId: string
): { over: Condition; files: Condition } {
  const stagedFiles = `(SELECT COALESCE(SUM(qa.bytes), 0) FROM artifacts qa
    WHERE qa.project_id = ?)`;
  const blobs = `(SELECT COALESCE(SUM(qb.ciphertext_bytes), 0)
    FROM e2ee_content_blobs qb WHERE qb.project_id = ?)`;
  const staged = (table: string, alias: string) =>
    `(SELECT COALESCE(SUM(${alias}.stored_bytes), 0) FROM ${table} ${alias}
      WHERE ${alias}.project_id = ?)`;
  const envelopes = `(SELECT COALESCE(SUM(qv.envelope_bytes), 0)
    FROM e2ee_project_versions qv
    WHERE qv.project_id = ?
      AND (qv.envelope_key IS NOT NULL OR qv.envelope_inline IS NOT NULL))`;
  const growth = `(${stagedFiles} - ${blobs}
    + ${staged('project_document_objects', 'qo')}
    + ${staged('project_storage_assets', 'qs')}
    - ${envelopes})`;
  const growthBinds = [projectId, projectId, projectId, projectId, projectId];
  const stored = `(COALESCE((SELECT qp.bytes FROM account_project_storage qp
                     WHERE qp.user_id = ?), 0)
    + COALESCE((SELECT qu.finalized_bytes + qu.reserved_bytes
                FROM artifact_account_usage qu
                WHERE qu.owner_user_id = ?), 0))`;
  const limit = `COALESCE((SELECT project_storage_limit_bytes FROM users
                           WHERE id = ?), 2147483648)`;
  return {
    over: {
      sql: `(${growth} > 0 AND ${stored} + ${growth} > ${limit})`,
      binds: [...growthBinds, userId, userId, ...growthBinds, userId]
    },
    files: {
      sql: `(${stagedFiles} > ${blobs}
        AND ${stored} + ${stagedFiles} - ${blobs} > ${limit})`,
      binds: [
        projectId,
        projectId,
        userId,
        userId,
        projectId,
        projectId,
        userId
      ]
    }
  };
}

/**
 * Refuses with the account's quota code when a decrypt cutover would go
 * over the owner's storage allowance (`decryptCutoverQuota`), as an
 * ordinary upload or save over it is refused: 413 ARTIFACT_QUOTA_EXCEEDED
 * when the project's files alone would go over it, otherwise
 * PROJECT_STORAGE_QUOTA, with the limit. Nothing is changed: the project
 * stays encrypted, and its staging stays in place to be abandoned.
 */
async function refuseOverQuota(
  db: D1Database,
  projectId: string,
  userId: string
): Promise<void> {
  const quota = decryptCutoverQuota(projectId, userId);
  const row = await db
    .prepare(
      `SELECT ${quota.over.sql} AS over, ${quota.files.sql} AS files,
              (SELECT project_storage_limit_bytes FROM users WHERE id = ?)
                AS storage_limit`
    )
    .bind(...quota.over.binds, ...quota.files.binds, userId)
    .first<{
      over: number;
      files: number;
      storage_limit: number | null;
    }>();
  if (!row?.over) return;
  const limitBytes = row.storage_limit ?? 2147483648;
  if (row.files) {
    refuse(
      413,
      'ARTIFACT_QUOTA_EXCEEDED',
      'Your account does not have room for this project’s files as plaintext. Nothing was changed; the project stays encrypted.',
      { limitBytes }
    );
  }
  refuse(
    413,
    'PROJECT_STORAGE_QUOTA',
    'Your account does not have storage left for this project as plaintext. Nothing was changed; the project stays encrypted.',
    { limitBytes }
  );
}

async function cutoverDecrypt(
  ctx: Context,
  projectId: string,
  lease: string | null,
  row: MigrationRow,
  project: OwnedProject
): Promise<Response> {
  const now = Date.now();
  if (!lease || row.lease_id !== lease || (row.lease_expires_at ?? 0) <= now) {
    leaseLost();
  }
  if (project.status === 'deleted' || project.storage_format !== 2) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.state,
      'Restore this project from the recycle bin before turning its encryption off.'
    );
  }
  // The lease holder's device is still certified, atomically below.
  const device = await decryptLeaseDeviceFence(
    ctx.db,
    ctx.userId,
    row.device_id
  );
  const measurements = await ctx.db
    .prepare(`SELECT ${ENCRYPTED_MEASUREMENTS_SQL} AS sequence`)
    .bind(projectId)
    .first<{ sequence: number }>();
  if (
    project.document_version !== row.source_version ||
    (measurements?.sequence ?? 0) !== row.source_measurement_revision
  ) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.stale,
      'This project changed after turning its encryption off began. Abandon it and start again.'
    );
  }
  const { sharing, floor } = await requireDecryptable(ctx, projectId, now);
  if (row.staged_version < 1 || !row.staged_hash) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.notStaged,
      'Stage the plaintext head first.'
    );
  }
  if (row.staged_version <= project.document_version) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.headBehind,
      'The staged head must be newer than the encrypted head it replaces.',
      { sourceVersion: project.document_version }
    );
  }
  const head = await persistence(ctx.env).decryptStagedHead(
    projectId,
    row.staged_hash
  );
  if (!head || head.version !== row.staged_version) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.notStaged,
      'The staged plaintext head is missing. Stage it again.'
    );
  }
  const uncovered = await ctx.db
    .prepare(`${UNCOVERED_DECRYPT_SQL} LIMIT 65`)
    .bind(projectId)
    .all<{ revision_id: string }>();
  if ((uncovered.results ?? []).length) {
    refuse(
      409,
      E2EE_MIGRATION_CODES.revisionsIncomplete,
      'Every save state must be staged before the cutover.',
      {
        revisionIds: (uncovered.results ?? [])
          .slice(0, 64)
          .map((r) => r.revision_id)
      }
    );
  }
  await refuseOverQuota(ctx.db, projectId, ctx.userId);
  const quota = decryptCutoverQuota(projectId, ctx.userId);
  const counts = await stagedPlaintextCounts(ctx.db, projectId);
  const nowIso = new Date(now).toISOString();
  const cut = {
    // Keep every dependent write behind the same floor fence. A refused
    // UPDATE changes zero rows, which does not abort the D1 batch.
    sql: `EXISTS (SELECT 1 FROM e2ee_project_migrations
                  WHERE project_id = ? AND state = 'cutover'
                    AND direction = 'decrypt' AND cutover_at = ?)
          AND ${floor.sql}`,
    binds: [projectId, nowIso, ...floor.bindings]
  };
  const statements: D1PreparedStatement[] = [
    ctx.db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET state = 'cutover', lease_id = NULL, lease_expires_at = NULL,
             revision_count = ?, blob_count = ?, blob_bytes = ?,
             purge_cursor = ?, cutover_at = ?, updated_at = ?
         WHERE project_id = ? AND state = 'staging' AND direction = 'decrypt'
           AND owner_user_id = ? AND lease_id = ? AND lease_expires_at > ?
           AND staged_version = ? AND staged_hash = ?
           AND ${ctx.authorization.sql}
           AND EXISTS (SELECT 1 FROM projects cp
                       WHERE cp.id = ? AND cp.user_id = ?
                         AND cp.storage_format = 2 AND cp.status <> 'deleted'
                         AND ${projectNotBeingDeletedSql('cp.id')}
                         AND cp.document_version = e2ee_project_migrations.source_version
                         AND cp.document_version < e2ee_project_migrations.staged_version)
           AND ${ENCRYPTED_MEASUREMENTS_SQL}
               = e2ee_project_migrations.source_measurement_revision
           AND NOT ${decryptSharedSql(sharing)}
           AND NOT ${OPTED_IN_SQL}
           AND ${floor.sql}
           AND EXISTS (SELECT 1 FROM project_document_objects
                       WHERE id = ? AND project_id = ? AND state = 'committed')
           AND NOT EXISTS (${UNCOVERED_DECRYPT_SQL})
           AND ${device.sql}
           AND NOT ${quota.over.sql}`
      )
      .bind(
        counts.revisions,
        counts.files,
        counts.fileBytes,
        DECRYPT_PURGE_STEPS[0],
        nowIso,
        nowIso,
        projectId,
        ctx.userId,
        lease,
        now,
        row.staged_version,
        row.staged_hash,
        ...ctx.authorization.binds,
        projectId,
        ctx.userId,
        projectId,
        ...decryptSharedBinds(projectId, now, sharing),
        ctx.userId,
        ...floor.bindings,
        head.objectId,
        projectId,
        projectId,
        ...device.binds,
        ...quota.over.binds
      ),
    // The format flips with the staged head; the encrypted rows go in the
    // purge.
    ctx.db
      .prepare(
        `UPDATE projects
         SET storage_format = 1, document_json = ?, document_object_id = ?,
             document_version = ?, document_bytes = ?, name = ?,
             last_revision_id = ?, revision_count = ?, updated_at = ?
         WHERE id = ? AND storage_format = 2 AND ${cut.sql}`
      )
      .bind(
        head.envelope,
        head.objectId,
        head.version,
        head.documentBytes,
        head.name,
        head.lastRevisionId,
        head.revisionCount,
        nowIso,
        projectId,
        ...cut.binds
      ),
    // From now on the staged files count as artifact usage (they left
    // migration 0043's exemption with the state above) and the encrypted
    // blobs no longer do (migration 0042 counts only a format-2 project's,
    // and their deletion in the purge leaves the usage alone).
    ctx.db
      .prepare(
        `INSERT OR IGNORE INTO artifact_account_usage
           (owner_user_id, finalized_bytes, reserved_bytes, active_sessions)
         SELECT ?, 0, 0, 0 WHERE ${cut.sql}`
      )
      .bind(ctx.userId, ...cut.binds),
    ctx.db
      .prepare(
        `UPDATE artifact_account_usage
         SET finalized_bytes = finalized_bytes
           + (SELECT COALESCE(SUM(bytes), 0) FROM artifacts WHERE project_id = ?)
           - (SELECT COALESCE(SUM(ciphertext_bytes), 0) FROM e2ee_content_blobs
              WHERE project_id = ?)
         WHERE owner_user_id = ? AND ${cut.sql}`
      )
      .bind(projectId, projectId, ctx.userId, ...cut.binds)
  ];
  const results = await runBatch(ctx.db, statements);
  if (
    (results[0]?.meta?.changes ?? 0) !== 1 ||
    (results[1]?.meta?.changes ?? 0) !== 1
  ) {
    await requirePlaintextFloorOpen(ctx);
    await refuseBeingDeleted(ctx.db, projectId);
    const current = await migrationRow(ctx.db, projectId);
    if (current?.state !== 'staging') {
      refuse(
        409,
        E2EE_MIGRATION_CODES.state,
        'This project is not being turned back into plaintext.'
      );
    }
    if (current.lease_id !== lease || (current.lease_expires_at ?? 0) <= now) {
      leaseLost();
    }
    if (await deviceListMoved(ctx.db, ctx.userId, device.key)) {
      refuseDeviceListMoved();
    }
    // A file or document landed meanwhile that takes the owner over a limit.
    await refuseOverQuota(ctx.db, projectId, ctx.userId);
    refuse(
      409,
      E2EE_MIGRATION_CODES.stale,
      'This project changed during the cutover. Check it and try again.'
    );
  }
  return json({
    migration: await currentRecord(ctx, projectId, null),
    revokedShareLinks: 0,
    revokedInvitations: 0
  } satisfies E2eeMigrationCutoverResponse);
}

/**
 * One bounded step of dropping an abandoned decrypt staging's plaintext:
 * its upload sessions, files, save states, document objects and storage
 * assets (with their R2 objects, an object another project names kept),
 * measurements and view state. True once nothing is left.
 */
async function dropStagedPlaintext(
  db: D1Database,
  env: MigrationEnv,
  projectId: string
): Promise<{ complete: boolean; objects: number }> {
  let objects = 0;
  const sessions = await persistence(env).discardProjectUploadSessions(
    projectId,
    false,
    MIGRATION_STEP_OBJECTS
  );
  objects += sessions.discarded;
  if (sessions.remaining) return { complete: false, objects };
  const artifacts = await purgeObjects(
    db,
    projectId,
    artifactBucket(env),
    'artifacts',
    [
      'DELETE FROM project_copy_source_archives WHERE artifact_id',
      'DELETE FROM artifact_mesh_discards WHERE artifact_id'
    ],
    DECRYPT_ABANDONED_FENCE
  );
  objects += artifacts.objects;
  if (artifacts.more) return { complete: false, objects };
  const revisions = await runBatch(db, [
    db
      .prepare(
        `DELETE FROM revisions WHERE id IN (
           SELECT id FROM revisions WHERE project_id = ? LIMIT ?)
           AND ${DECRYPT_ABANDONED_FENCE}`
      )
      .bind(projectId, MIGRATION_STEP_ROWS, projectId)
  ]);
  if ((revisions[0]?.meta?.changes ?? 0) >= MIGRATION_STEP_ROWS) {
    return { complete: false, objects };
  }
  for (const table of [
    'project_document_objects',
    'project_storage_assets'
  ] as const) {
    const step = await purgeObjects(
      db,
      projectId,
      projectStorageBucket(env),
      table,
      [],
      DECRYPT_ABANDONED_FENCE
    );
    objects += step.objects;
    if (step.more) return { complete: false, objects };
  }
  await runBatch(
    db,
    [
      'project_measurements',
      'project_workspace_sessions',
      'artifact_mesh_discards'
    ].map((table) =>
      db
        .prepare(
          `DELETE FROM ${table} WHERE project_id = ? AND ${DECRYPT_ABANDONED_FENCE}`
        )
        .bind(projectId, projectId)
    )
  );
  return { complete: true, objects };
}

/**
 * A document object of a decrypted project (as `o`) that a staging wrote and
 * the cutover left unreferenced: a head staged before a newer one replaced
 * it. Neither the project row nor a save state names it, and it predates
 * the cutover, so no plaintext save made since is touched. No binds.
 */
const SUPERSEDED_STAGED_OBJECT_SQL = `NOT EXISTS (
    SELECT 1 FROM projects sp WHERE sp.document_object_id = o.id)
  AND NOT EXISTS (
    SELECT 1 FROM revisions sr WHERE sr.document_object_id = o.id)
  AND o.created_at <= (SELECT sm.cutover_at FROM e2ee_project_migrations sm
                       WHERE sm.project_id = o.project_id)`;

/**
 * One bounded step of dropping a decrypted project's superseded staged
 * document objects (`SUPERSEDED_STAGED_OBJECT_SQL`), which would otherwise
 * count toward the owner's project storage with nothing reading them:
 * their R2 objects first (one another project names is kept), then rows.
 */
async function dropSupersededStagedObjects(
  db: D1Database,
  env: MigrationEnv,
  projectId: string
): Promise<StepOutcome> {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.object_key FROM project_document_objects o
       WHERE o.project_id = ? AND ${SUPERSEDED_STAGED_OBJECT_SQL}
       ORDER BY o.id LIMIT ?`
    )
    .bind(projectId, MIGRATION_STEP_OBJECTS + 1)
    .all<{ id: string; object_key: string }>();
  const rows = (results ?? []).slice(0, MIGRATION_STEP_OBJECTS);
  if (rows.length === 0) return { more: false, rows: 0, objects: 0 };
  const bucket = projectStorageBucket(env);
  if (!bucket) {
    refuse(
      503,
      'PROJECT_STORAGE_UNAVAILABLE',
      'Project storage is unavailable.'
    );
  }
  const shared = await keysInUseElsewhere(
    db,
    projectId,
    rows.map((row) => row.object_key)
  );
  const owned = rows.filter((row) => !shared.has(row.object_key));
  // Objects first: a failed delete keeps the rows, so a retry finds them.
  await Promise.all(owned.map((row) => bucket.delete(row.object_key)));
  await runBatch(db, [
    db
      .prepare(
        `DELETE FROM project_document_objects AS o
         WHERE o.project_id = ? AND o.id IN (SELECT value FROM json_each(?))
           AND ${SUPERSEDED_STAGED_OBJECT_SQL}
           AND ${DECRYPT_PURGING_FENCE}`
      )
      .bind(projectId, JSON.stringify(rows.map((row) => row.id)), projectId)
  ]);
  return {
    more: (results ?? []).length > MIGRATION_STEP_OBJECTS,
    rows: rows.length,
    objects: owned.length
  };
}

async function decryptPurgeStep(
  db: D1Database,
  env: MigrationEnv,
  projectId: string,
  step: DecryptPurgeStep
): Promise<StepOutcome> {
  if (step === 'superseded') {
    return dropSupersededStagedObjects(db, env, projectId);
  }
  if (step === 'room') {
    let cleared: boolean;
    try {
      cleared = await tellRoom(env, projectId, 'purge', true);
    } catch {
      cleared = false;
    }
    if (!cleared) {
      refuse(
        503,
        'PROJECT_ROOM_UNAVAILABLE',
        'The project’s room could not be cleared right now. Try again.'
      );
    }
    return { more: false, rows: 0, objects: 0 };
  }
  const outcome = await dropStaged(db, env, projectId, DECRYPT_PURGING_FENCE);
  if (outcome.complete) {
    // What Phase 5 and 6 keep about an encrypted project beside its group,
    // as a project purge drops it: assistant consents (6-1, migration 0041),
    // stored MLS proposals (5-5, 0039), and encrypted invitations with their
    // KeyPackages and Welcomes (5-3a, 0038), each only once its table
    // exists. A consent left behind would let the assistant read the
    // project again were it ever encrypted anew, without being asked.
    const tables = [
      ...((await isE2eeAssistantConsentStorageReady(db))
        ? ['e2ee_assistant_consents']
        : []),
      // A live local agent's consents (L21 B5, migration 0086), likewise.
      ...((await isE2eeLiveAgentConsentStorageReady(db))
        ? ['e2ee_live_agent_consents']
        : []),
      ...((await isE2eeMlsProposalStorageReady(db))
        ? ['e2ee_mls_proposals']
        : []),
      ...((await isE2eeInvitationStorageReady(db))
        ? E2EE_INVITATION_TABLES
        : [])
    ];
    if (tables.length) {
      await runBatch(
        db,
        tables.map((table) =>
          db
            .prepare(
              `DELETE FROM ${table} WHERE project_id = ? AND ${DECRYPT_PURGING_FENCE}`
            )
            .bind(projectId, projectId)
        )
      );
    }
  }
  return {
    more: !outcome.complete,
    rows: outcome.complete ? 1 : 0,
    objects: outcome.objects
  };
}

/**
 * The device-list fence of a decrypt staging's writes and cutover: the
 * lease holder's device (`deviceId`, the migration row's) is still
 * certified in the owner's newest device list, and the fence holds only
 * while that list is the one read here. It is the reverse path's
 * counterpart of a staged encrypted version's signer fence
 * (`writeStagedVersion`): a device removed while it holds the lease stages
 * nothing more and cannot cut the project over. (The other fence those
 * versions carry, a pending member rotation, guards ciphertext sealed
 * under a key a removed device may hold; plaintext staged beside the
 * project is sealed under none, and the purge drops the group.)
 */
export interface DecryptLeaseDevice {
  readonly sql: string;
  readonly binds: readonly unknown[];
  /** The device-list position the fence holds at. */
  readonly key: { generation: number; headSequence: number };
}

export async function decryptLeaseDeviceFence(
  db: D1Database,
  userId: string,
  deviceId: string | null
): Promise<DecryptLeaseDevice> {
  if (!deviceId) {
    refuse(
      403,
      'E2EE_DEVICE_NOT_CERTIFIED',
      'Turn encryption off from a device listed in Settings › Encryption.'
    );
  }
  const key = await requireCertifiedDevice(db, userId, deviceId);
  return { ...deviceListUnchanged(userId, key), key };
}

/** The lease holder of a decrypt staging, or a refusal. */
async function requireDecryptLease(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<{ lease: StagingLease; deviceId: string | null }> {
  if (!lease) return leaseLost();
  const check = await checkStagingLease(
    ctx.db,
    projectId,
    ctx.userId,
    lease,
    Date.now(),
    'decrypt'
  );
  if (check?.kind === 'held') {
    return { lease: check.lease, deviceId: check.deviceId };
  }
  if (check?.kind === 'lost') leaseLost();
  refuse(
    409,
    E2EE_MIGRATION_CODES.state,
    'This project is not being turned back into plaintext.'
  );
}

/** `GET …/migration/plaintext`: what the lease holder staged so far. */
async function stagedPlaintext(
  ctx: Context,
  projectId: string,
  lease: string | null
): Promise<Response> {
  await requireDecryptLease(ctx, projectId, lease);
  const [revisions, artifacts, row, measurements, sessions] = await Promise.all(
    [
      ctx.db
        .prepare(
          `SELECT id, reason, created_at FROM revisions WHERE project_id = ?
           ORDER BY created_at, id`
        )
        .bind(projectId)
        .all<{ id: string; reason: string; created_at: string }>(),
      ctx.db
        .prepare(
          `SELECT id, kind, name, bytes, metadata_json FROM artifacts
           WHERE project_id = ? ORDER BY created_at, id`
        )
        .bind(projectId)
        .all<{
          id: string;
          kind: string;
          name: string;
          bytes: number | null;
          metadata_json: string;
        }>(),
      migrationRow(ctx.db, projectId),
      ctx.db
        .prepare(
          'SELECT revision FROM project_measurements WHERE project_id = ?'
        )
        .bind(projectId)
        .first<{ revision: number }>(),
      ctx.db
        .prepare(
          'SELECT COUNT(*) AS sessions FROM project_workspace_sessions WHERE project_id = ?'
        )
        .bind(projectId)
        .first<{ sessions: number }>()
    ]
  );
  const blobIdOf = (metadata: string): string | null => {
    try {
      const value = (JSON.parse(metadata) as Record<string, unknown>)[
        DECRYPT_STAGED_BLOB_METADATA_KEY
      ];
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  };
  return json({
    revisions: (revisions.results ?? []).map((r) => ({
      revisionId: r.id,
      reason: r.reason,
      createdAt: r.created_at
    })),
    artifacts: (artifacts.results ?? []).map((a) => ({
      artifactId: a.id,
      kind: a.kind,
      name: a.name,
      bytes: a.bytes ?? 0,
      blobId: blobIdOf(a.metadata_json)
    })),
    head:
      row?.staged_hash && row.staged_version > 0
        ? { version: row.staged_version, checksumSha256: row.staged_hash }
        : null,
    measurementsRevision: measurements?.revision ?? 0,
    workspaceSessions: sessions?.sessions ?? 0
  } satisfies E2eeDecryptStagingResponse);
}

/** The details body's ceiling: measurements plus twenty view states. */
const MAX_DETAILS_BODY_CHARS = 1_536 * 1024;

/**
 * `PUT …/migration/plaintext/details`: the decrypted measurements and view
 * state, validated as the plaintext routes validate them, in one batch
 * fenced on the lease. Staging them again replaces them.
 */
async function stageDetails(
  ctx: Context,
  projectId: string,
  request: Request,
  lease: string | null
): Promise<Response> {
  const held = await requireDecryptLease(ctx, projectId, lease);
  const text = await readBoundedRequestText(
    request,
    MAX_DETAILS_BODY_CHARS,
    () => refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.')
  );
  let body: Record<string, unknown>;
  try {
    body = record(JSON.parse(text), 'Body');
  } catch (error) {
    if (error instanceof RouteError) throw error;
    invalid('Body must be JSON');
  }
  let measurements: ReturnType<
    typeof parseSaveProjectMeasurementsRequest
  > | null = null;
  const sessions: ReturnType<typeof parseWorkspaceSession>[] = [];
  try {
    if (body.measurements !== null && body.measurements !== undefined) {
      measurements = parseSaveProjectMeasurementsRequest(
        { expectedRevision: 0, record: body.measurements },
        projectId
      );
    }
    const listed = Array.isArray(body.workspaceSessions)
      ? body.workspaceSessions
      : [];
    if (listed.length > MAX_DECRYPT_STAGED_SESSIONS) {
      invalid(`At most ${MAX_DECRYPT_STAGED_SESSIONS} workspace sessions`);
    }
    for (const session of listed) {
      sessions.push(parseWorkspaceSession(session, projectId));
    }
  } catch (error) {
    if (error instanceof ProjectMeasurementRequestError) {
      refuse(error.status, 'E2EE_INVALID_REQUEST', error.message);
    }
    if (error instanceof HttpError) {
      refuse(error.status, 'E2EE_INVALID_REQUEST', error.message);
    }
    throw error;
  }
  const device = await decryptLeaseDeviceFence(
    ctx.db,
    ctx.userId,
    held.deviceId
  );
  const fence = decryptStagingFence(projectId, ctx.userId, held.lease, device);
  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    // The fence itself, so a call with nothing to stage still proves the
    // lease.
    ctx.db
      .prepare(
        `UPDATE e2ee_project_migrations SET updated_at = ?
         WHERE project_id = ? AND ${fence.sql}`
      )
      .bind(nowIso, projectId, ...fence.binds)
  ];
  if (measurements) {
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO project_measurements
             (project_id, record_version, revision, payload_json, updated_at)
           SELECT ?, ?, 1, ?, ? WHERE ${fence.sql}
           ON CONFLICT(project_id) DO UPDATE SET
             record_version = excluded.record_version,
             payload_json = excluded.payload_json,
             updated_at = excluded.updated_at`
        )
        .bind(
          projectId,
          measurements.record.version,
          JSON.stringify(measurements.record),
          measurements.record.updatedAt,
          ...fence.binds
        )
    );
  }
  for (const session of sessions) {
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO project_workspace_sessions
             (user_id, project_id, session_id, device_id, sequence,
              record_json, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${fence.sql}
           ON CONFLICT(user_id, project_id, session_id) DO UPDATE SET
             device_id = excluded.device_id, sequence = excluded.sequence,
             record_json = excluded.record_json,
             updated_at = excluded.updated_at`
        )
        .bind(
          ctx.userId,
          projectId,
          session.sessionId,
          session.deviceId,
          session.sequence,
          JSON.stringify(session),
          nowIso,
          ...fence.binds
        )
    );
  }
  const results = await runBatch(ctx.db, statements);
  if ((results[0]?.meta?.changes ?? 0) !== 1) {
    if (await deviceListMoved(ctx.db, ctx.userId, device.key)) {
      refuseDeviceListMoved();
    }
    leaseLost();
  }
  return new Response(null, { status: 204 });
}

/**
 * Slice 7-3: records the staged plaintext head of a decrypting project on
 * its migration row (its document version and its object's checksum),
 * fenced on the lease and its holder's device. Called by the plaintext
 * document route after the head is stored (`e2eeReverseStaging.ts`).
 */
export async function recordDecryptStagedHead(
  db: D1Database,
  projectId: string,
  userId: string,
  lease: StagingLease,
  device: DecryptLeaseDevice,
  version: number,
  checksumSha256: string
): Promise<void> {
  const fence = decryptStagingFence(projectId, userId, lease, device);
  const results = await runBatch(db, [
    db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET staged_version = ?, staged_hash = ?, updated_at = ?
         WHERE project_id = ? AND source_version < ? AND ${fence.sql}`
      )
      .bind(
        version,
        checksumSha256,
        new Date().toISOString(),
        projectId,
        version,
        ...fence.binds
      )
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) {
    const row = await migrationRow(db, projectId);
    if (row?.state === 'staging' && row.source_version >= version) {
      refuse(
        409,
        E2EE_MIGRATION_CODES.headBehind,
        'The staged head must be newer than the encrypted head it replaces.',
        { sourceVersion: row.source_version }
      );
    }
    if (await deviceListMoved(db, userId, device.key)) {
      refuseDeviceListMoved();
    }
    leaseLost();
  }
}

// --- Dispatch ----------------------------------------------------------------

/**
 * Handles `/api/e2ee/projects/:id/migration…`. `migrationEnabled` is the
 * account's E2EE_MIGRATION_ENABLED decision (encrypted projects included);
 * `authorization` is the session/erasure write predicate (an always-false
 * one for reads); `lease` is the request's migration lease header.
 */
export async function handleE2eeProjectMigrationRequest(
  request: Request,
  env: MigrationEnv,
  userId: string,
  migrationEnabled: boolean,
  authorization: Authorization,
  lease: string | null,
  /**
   * Slice 7-3: the account's E2EE_REVERSE_ENABLED decision (with
   * migration open). The reverse routes also need migration 0043.
   */
  reverseEnabled = false
): Promise<Response> {
  try {
    if (!migrationEnabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'Encrypting existing projects is not available for this account yet.'
      );
    }
    const db = env.DB;
    if (
      !db ||
      !(await isProjectStorageFormatReady(db)) ||
      !(await isE2eeProjectGroupStorageReady(db)) ||
      !(await isE2eeProjectVersionStorageReady(db)) ||
      !(await isE2eeContentBlobStorageReady(db)) ||
      !(await isE2eeProjectMigrationStorageReady(db))
    ) {
      refuse(
        503,
        'E2EE_UNAVAILABLE',
        'Encrypting existing projects is unavailable until the database is updated.'
      );
    }
    const url = new URL(request.url);
    const match = ROUTE.exec(url.pathname);
    if (!match) refuse(404, 'NOT_FOUND', 'Not found.');
    let projectId: string;
    try {
      projectId = decodeURIComponent(match[1]!);
    } catch {
      refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    const action = match[2] ?? null;
    const method = request.method;
    const ctx: Context = {
      db,
      env,
      userId,
      authorization,
      reverseEnabled: reverseEnabled && (await isE2eeReverseStorageReady(db))
    };
    if (action === 'plaintext' || action === 'plaintext/details') {
      if (!ctx.reverseEnabled) {
        refuse(
          501,
          'FEATURE_DISABLED',
          'Turning encryption off for a project is not available yet.'
        );
      }
      await requireOwnedProject(db, userId, projectId);
      if (action === 'plaintext' && method === 'GET') {
        return await stagedPlaintext(ctx, projectId, lease);
      }
      if (action === 'plaintext/details' && method === 'PUT') {
        return await stageDetails(ctx, projectId, request, lease);
      }
      refuse(404, 'NOT_FOUND', 'Not found.');
    }
    if (action === null && method === 'GET') {
      await requireOwnedProject(db, userId, projectId);
      const row = await migrationRow(db, projectId);
      return json({
        migration: row ? await recordOf(db, row, lease) : null
      } satisfies E2eeProjectMigrationResponse);
    }
    if (action === 'members' || action === 'invitations') {
      // Slice 7-4: re-adding a shared plaintext project's members.
      const project = await requireOwnedProject(db, userId, projectId);
      if (project.storage_format !== 1 || project.status === 'deleted') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.state,
          'Only a live plaintext project’s members are prepared for encryption.'
        );
      }
      if (action === 'members' && method === 'GET') {
        const row = await migrationRow(db, projectId);
        return await listMigrationMembers(
          db,
          projectId,
          row?.state === 'staging' && row.direction === 'encrypt'
            ? row.started_at
            : null
        );
      }
      if (action === 'invitations' && method === 'POST') {
        return await createMigrationInvitation(
          db,
          userId,
          projectId,
          authorization,
          await readBody(request)
        );
      }
      refuse(404, 'NOT_FOUND', 'Not found.');
    }
    if (method !== 'POST') refuse(404, 'NOT_FOUND', 'Not found.');
    switch (action) {
      case null:
        return await start(ctx, projectId, await readBody(request), lease);
      case 'lease':
        await requireOwnedProject(db, userId, projectId);
        return await renew(ctx, projectId, lease);
      case 'cutover':
        return await cutover(ctx, projectId, lease);
      case 'abandon':
        return await abandon(ctx, projectId, lease);
      default:
        return await purge(ctx, projectId);
    }
  } catch (error) {
    if (error instanceof RouteError) {
      return json(
        { error: error.message, code: error.code, ...error.extra },
        error.status
      );
    }
    // Migration 0050: another cleanup still holds a key this one deletes.
    if (error instanceof ObjectKeyDeleteRetryError) {
      return json({ error: error.message, code: 'STORAGE_CLEANUP_BUSY' }, 503);
    }
    throw error;
  }
}

// --- Erasure and the sweep ---------------------------------------------------

/**
 * Account erasure (migration 0042). A profile erasure forgets the device
 * and lease of every migration the account owns and abandons a staging it
 * can no longer finish (its keys go with the profile); the owner, or the
 * sweep, then drops the staged rows. With `all` the owned projects, and
 * their migration rows, are already gone. Empty until the table exists.
 */
export async function projectMigrationErasureStatements(
  db: D1Database,
  userId: string,
  scope: 'profile' | 'all'
): Promise<D1PreparedStatement[]> {
  if (!(await isE2eeProjectMigrationStorageReady(db))) return [];
  if (scope === 'all') {
    return [
      db
        .prepare('DELETE FROM e2ee_project_migrations WHERE owner_user_id = ?')
        .bind(userId)
    ];
  }
  return [
    db
      .prepare(
        `UPDATE e2ee_project_migrations
         SET device_id = NULL, lease_id = NULL, lease_expires_at = NULL,
             purge_cursor = CASE WHEN state = 'staging' THEN 'cleanup'
                                 ELSE purge_cursor END,
             state = CASE WHEN state = 'staging' THEN 'abandoned'
                          ELSE state END
         WHERE owner_user_id = ?`
      )
      .bind(userId)
  ];
}

/**
 * The scheduled sweep: finishes purges and abandons whose browser left
 * them for {@link MIGRATION_SWEEP_IDLE_MS}, a few bounded steps each. Only
 * while E2EE_MIGRATION_ENABLED is on and migration 0042 is installed; it
 * never fails the scheduled run.
 *
 * It also abandons a staging whose owner may no longer migrate
 * (`eligible`, the account-scoped `isE2eeMigrationEnabled`: say, removed
 * from E2EE_CANARY_EMAILS while the flag stays on), once its lease lapsed.
 * The plaintext gate follows the global flag and keeps refusing writes to
 * a staged project, while the migration routes no longer answer that
 * account, so nothing else could finish or abandon it. Only a `staging`
 * row moves; a cutover or purge is never touched.
 *
 * `eligible` is asked with the staging's direction: a decrypt staging
 * (slice 7-3) stays only while the reverse path is open to its owner
 * (`isE2eeReverseEnabled`), since only then do the reverse routes answer
 * them. Otherwise nothing could finish or abandon it either: its staged
 * plaintext, exempt from quota, would linger beside the ciphertext, and
 * while the global flags stay on its encrypted writes stay refused.
 *
 * Phase 8, slice 8-1: `defaultOn` (the account-scoped `isE2eeDefaultOn`,
 * given only while E2EE_DEFAULT_ON is on) names the owners for whom the
 * reverse path is closed for good. Their decrypt stagings are abandoned
 * whatever their lease, since nothing could finish them: the cutover and
 * the staging writes refuse them already, so a lease holder could only
 * renew it.
 */
export async function sweepProjectMigrations(
  env: MigrationEnv,
  enabled: boolean,
  eligible: (email: string | undefined, direction: string) => boolean = () =>
    true,
  now = Date.now(),
  defaultOn?: (email: string | undefined) => boolean
): Promise<void> {
  const db = env.DB;
  if (!enabled || !db) return;
  try {
    if (!(await isE2eeProjectMigrationStorageReady(db))) return;
    const withdrawn = await abandonWithdrawnStagings(db, eligible, now);
    if (defaultOn && withdrawn.length < MIGRATION_SWEEP_ROWS) {
      withdrawn.push(
        ...(await abandonClosedDecryptStagings(
          db,
          defaultOn,
          now,
          MIGRATION_SWEEP_ROWS - withdrawn.length
        ))
      );
    }
    const { results } = await db
      .prepare(
        `SELECT project_id, state, direction FROM e2ee_project_migrations
         WHERE (state IN ('cutover', 'purging')
                OR (state = 'abandoned' AND purge_cursor = 'cleanup'))
           AND updated_at < ?
         ORDER BY updated_at LIMIT ?`
      )
      .bind(
        new Date(now - MIGRATION_SWEEP_IDLE_MS).toISOString(),
        MIGRATION_SWEEP_ROWS
      )
      .all<{ project_id: string; state: string; direction: string }>();
    const always: Authorization = { sql: '1', binds: [] };
    for (const row of [...withdrawn, ...(results ?? [])]) {
      try {
        for (let step = 0; step < MIGRATION_SWEEP_STEPS; step++) {
          if (row.state === 'abandoned') {
            // Slice 7-3: an abandoned decrypt staging drops plaintext.
            const outcome =
              row.direction === 'decrypt'
                ? await dropStagedPlaintext(db, env, row.project_id)
                : await dropStaged(db, env, row.project_id);
            await finishCleanup(
              db,
              row.project_id,
              outcome.objects,
              outcome.complete
            );
            if (outcome.complete) break;
          } else if (
            await purgeMigratedProject(db, env, row.project_id, always)
          ) {
            break;
          }
        }
      } catch {
        // The next sweep, or the owner's browser, tries again.
      }
    }
  } catch {
    // Housekeeping never fails the scheduled run.
  }
}

/** Staging rows with a lapsed lease one page of the sweep weighs. */
const MIGRATION_SWEEP_CANDIDATES = 50;
/**
 * Pages of {@link MIGRATION_SWEEP_CANDIDATES} one sweep reads at most
 * (#914 follow-up). A staging whose owner may still migrate stays lapsed
 * until the owner's browser returns, so a full page of those must not
 * hide a withdrawn one behind it: the sweep pages past them.
 */
const MIGRATION_SWEEP_CANDIDATE_PAGES = 10;

type SweepCandidate = {
  project_id: string;
  direction: string;
  updated_at: string;
  email: string | null;
};

/**
 * Abandons, a few per sweep, the stagings with a lapsed lease whose owner
 * `eligible` no longer admits (`sweepProjectMigrations`). The abandon is
 * the route's own move, fenced on the row still staging with its lease
 * lapsed, so an owner admitted again who took a fresh lease meanwhile
 * keeps it. Returns the rows it abandoned, for the sweep to clean up.
 *
 * Candidates are read oldest first, keyset-paged on (`updated_at`,
 * `project_id`) for at most {@link MIGRATION_SWEEP_CANDIDATE_PAGES} pages,
 * until {@link MIGRATION_SWEEP_ROWS} are abandoned or none are left.
 */
async function abandonWithdrawnStagings(
  db: D1Database,
  eligible: (email: string | undefined, direction: string) => boolean,
  now: number
): Promise<{ project_id: string; state: string; direction: string }[]> {
  const select = `SELECT m.project_id, m.direction, m.updated_at, u.email
       FROM e2ee_project_migrations m
       LEFT JOIN users u ON u.id = m.owner_user_id
       WHERE m.state = 'staging' AND COALESCE(m.lease_expires_at, 0) <= ?`;
  const order = 'ORDER BY m.updated_at, m.project_id LIMIT ?';
  const abandoned: { project_id: string; state: string; direction: string }[] =
    [];
  let after: SweepCandidate | undefined;
  for (
    let page = 0;
    page < MIGRATION_SWEEP_CANDIDATE_PAGES &&
    abandoned.length < MIGRATION_SWEEP_ROWS;
    page++
  ) {
    const { results } = await (
      after
        ? db
            .prepare(
              `${select}
         AND (m.updated_at > ? OR (m.updated_at = ? AND m.project_id > ?))
       ${order}`
            )
            .bind(
              now,
              after.updated_at,
              after.updated_at,
              after.project_id,
              MIGRATION_SWEEP_CANDIDATES
            )
        : db.prepare(`${select} ${order}`).bind(now, MIGRATION_SWEEP_CANDIDATES)
    ).all<SweepCandidate>();
    const candidates = results ?? [];
    await abandonIneligible(db, candidates, eligible, now, abandoned);
    if (candidates.length < MIGRATION_SWEEP_CANDIDATES) break;
    after = candidates[candidates.length - 1];
  }
  return abandoned;
}

/**
 * Abandons, a few per sweep, the decrypt stagings whose owner `defaultOn`
 * admits (slice 8-1), leased or not. The abandon is fenced on the row still
 * being a decrypt staging, so a staging that cut over meanwhile is kept.
 * Candidates are read oldest first, keyset-paged like
 * {@link abandonWithdrawnStagings}. Returns the rows it abandoned, for the
 * sweep to drop their staged plaintext.
 */
async function abandonClosedDecryptStagings(
  db: D1Database,
  defaultOn: (email: string | undefined) => boolean,
  now: number,
  limit: number
): Promise<{ project_id: string; state: string; direction: string }[]> {
  const select = `SELECT m.project_id, m.direction, m.updated_at, u.email
       FROM e2ee_project_migrations m
       LEFT JOIN users u ON u.id = m.owner_user_id
       WHERE m.state = 'staging' AND m.direction = 'decrypt'`;
  const order = 'ORDER BY m.updated_at, m.project_id LIMIT ?';
  const abandoned: { project_id: string; state: string; direction: string }[] =
    [];
  let after: SweepCandidate | undefined;
  for (
    let page = 0;
    page < MIGRATION_SWEEP_CANDIDATE_PAGES && abandoned.length < limit;
    page++
  ) {
    const { results } = await (
      after
        ? db
            .prepare(
              `${select}
         AND (m.updated_at > ? OR (m.updated_at = ? AND m.project_id > ?))
       ${order}`
            )
            .bind(
              after.updated_at,
              after.updated_at,
              after.project_id,
              MIGRATION_SWEEP_CANDIDATES
            )
        : db.prepare(`${select} ${order}`).bind(MIGRATION_SWEEP_CANDIDATES)
    ).all<SweepCandidate>();
    const candidates = results ?? [];
    for (const row of candidates) {
      if (abandoned.length >= limit) break;
      if (!defaultOn(row.email ?? undefined)) continue;
      try {
        const result = await db
          .prepare(
            `UPDATE e2ee_project_migrations
             SET state = 'abandoned', lease_id = NULL, lease_expires_at = NULL,
                 purge_cursor = 'cleanup', updated_at = ?
             WHERE project_id = ? AND state = 'staging'
               AND direction = 'decrypt'`
          )
          .bind(new Date(now).toISOString(), row.project_id)
          .run();
        if ((result.meta?.changes ?? 0) === 1) {
          abandoned.push({
            project_id: row.project_id,
            state: 'abandoned',
            direction: 'decrypt'
          });
        }
      } catch {
        // An account being erased, say: its erasure abandons it instead.
      }
    }
    if (candidates.length < MIGRATION_SWEEP_CANDIDATES) break;
    after = candidates[candidates.length - 1];
  }
  return abandoned;
}

/** One page of {@link abandonWithdrawnStagings}: appends to `abandoned`. */
async function abandonIneligible(
  db: D1Database,
  candidates: SweepCandidate[],
  eligible: (email: string | undefined, direction: string) => boolean,
  now: number,
  abandoned: { project_id: string; state: string; direction: string }[]
): Promise<void> {
  for (const row of candidates) {
    if (abandoned.length >= MIGRATION_SWEEP_ROWS) break;
    if (eligible(row.email ?? undefined, row.direction)) continue;
    try {
      const result = await db
        .prepare(
          `UPDATE e2ee_project_migrations
           SET state = 'abandoned', lease_id = NULL, lease_expires_at = NULL,
               purge_cursor = 'cleanup', updated_at = ?
           WHERE project_id = ? AND state = 'staging'
             AND COALESCE(lease_expires_at, 0) <= ?`
        )
        .bind(new Date(now).toISOString(), row.project_id, now)
        .run();
      if ((result.meta?.changes ?? 0) === 1) {
        abandoned.push({
          project_id: row.project_id,
          state: 'abandoned',
          direction: row.direction
        });
      }
    } catch {
      // An account being erased, say: its erasure abandons it instead.
    }
  }
}
