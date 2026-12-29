/**
 * Device removal across encrypted projects and the owner-only solo group
 * reset (ADR-024 Phase 4, slice 4-10; roadmap L11; decision D9):
 *
 * - `GET /api/e2ee/revocation-cutoffs`: the caller's identity-signed
 *   revocation cutoff statements, and the group state and newest head of
 *   each encrypted project the caller owns or (slice 5-7) is a member of,
 *   which a removing browser names cutoffs from.
 * - `PUT /api/e2ee/revocation-cutoffs`: store the statement of one revoking
 *   device-list entry. A later statement for the same entry may replace it
 *   only if every project keeps a cutoff no lower.
 * - `appendedRevocationCutoffs`, for `POST /api/e2ee/device-list`
 *   (`e2ee.ts`): an entry that revokes a device of an account with
 *   encrypted projects lands only with its statement, in the same batch.
 * - `GET /api/e2ee/projects/:id/mls/resets`: the project's recorded resets,
 *   for any member (slice 5-2).
 * - `GET /api/e2ee/projects/:id/revocation-cutoffs` (slice 5-2): the other
 *   members' statements, the owner's included, for a member's browser to
 *   give their revoked devices cutoffs.
 * - `POST /api/e2ee/projects/:id/mls/reset`: replace a solo project's MLS
 *   group under an identity-signed reset. The group's generation and
 *   key-epoch base move on (decision D10: key epochs keep rising), the old
 *   group's Commit log goes (its epochs restart), and the new epoch 0's
 *   leaf, wraps and key archive land in the same D1 batch.
 *
 * The Worker verifies every statement against the stored device list with
 * the identity key, as defense in depth; browsers verify it themselves.
 * Served by `handleE2eeRequest` after the key gate, key-table readiness and,
 * for writes, the session/erasure write authorization. Here:
 * E2EE_PROJECTS_ENABLED and migrations 0031-0033 and 0036 (503 without
 * them); resets are owner only and refused while anyone else is a member
 * or holds a leaf.
 */
import { readBoundedRequestText } from './requestBody';
import {
  E2eeError,
  decodeRevocationCutoffs,
  fromBase64Url,
  toBase64Url,
  toHex,
  verifyGroupReset,
  type RevocationCutoffs,
  type SignedDeviceListEntry
} from '@openzcad/crypto';
import {
  HYBRID_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_VERSION,
  verifyRevocationCutoffsForFloor,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import {
  PQ_FLOOR_HYBRID_REQUIRED_CODE,
  VERSION_1_SIGNATURE_BYTES,
  verifyAccountDeviceList
} from './e2eePqKeys';
import type {
  E2eeGroupResetRecord,
  E2eeGroupResetsResponse,
  E2eeMemberRevocationCutoffsResponse,
  E2eeProjectGroupResponse,
  E2eeRemovalProjectRecord,
  E2eeRevocationCutoffRecord,
  E2eeRevocationCutoffResponse,
  E2eeRevocationCutoffsResponse
} from '@openzcad/shared';
import {
  isE2eeCommitSignatureStorageReady,
  isE2eeDeviceRemovalStorageReady,
  isE2eeProjectGroupStorageReady,
  isE2eeProjectVersionStorageReady,
  isProjectStorageFormatReady
} from '@openzcad/cloudflare-adapters';
import {
  CHAINED,
  PROJECT_FENCE,
  RouteError,
  allChanged,
  archiveField,
  bytesField,
  deviceListMoved,
  deviceListUnchanged,
  idField,
  insertArchive,
  insertLeaf,
  insertWraps,
  invalid,
  json,
  leafField,
  record,
  refuse,
  refuseDeviceListMoved,
  requireCertifiedDevice,
  requireEncryptedProjectAccess,
  requireOwnedEncryptedProject,
  runBatch,
  uintField,
  wrapsField,
  type Authorization
} from './e2eeProjects';
import { admitHistory } from './e2eeHistoryStorage';
import {
  epochWrapFence,
  refuseIfEpochWrapFenced,
  requireEpochWrapKey
} from './e2eePqAccountKeys';

export const REVOCATION_CUTOFFS_ROUTE = '/api/e2ee/revocation-cutoffs';
const RESET_ROUTE = /^\/api\/e2ee\/projects\/([^/]+)\/mls\/(reset|resets)$/;

const MEMBER_CUTOFFS_ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/revocation-cutoffs$/;

/** The routes this module serves. */
export function isE2eeDeviceRemovalPath(pathname: string): boolean {
  return (
    pathname === REVOCATION_CUTOFFS_ROUTE ||
    RESET_ROUTE.test(pathname) ||
    MEMBER_CUTOFFS_ROUTE.test(pathname)
  );
}

/** A statement naming every project at its longest, in base64url. */
const MAX_STATEMENT_CHARS = 966_900;
/** A cutoff signature: version 1, or hybrid from the PQ floor on. */
const CUTOFF_SIGNATURE_BYTES = new Set([
  VERSION_1_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_BYTES
]);
const MAX_RESET_STATEMENT_BYTES = 322;
const STATEMENT_SIGNATURE_BYTES = VERSION_1_SIGNATURE_BYTES;
const MAX_MLS_MESSAGE_BYTES = 256 * 1024;
const MAX_BODY_CHARS = 2_400_000;
const MAX_PROJECTS = 4096;

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_CHARS) {
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.');
  }
  const text = await readBoundedRequestText(request, MAX_BODY_CHARS, () =>
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.')
  );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid('Body must be JSON');
  }
  return record(value, 'Body');
}

// --- The caller's device list ------------------------------------------------

interface CurrentList {
  generation: number;
  list: VerifiedPqDeviceList;
}

/** The caller's current identity generation and its verified device list. */
async function currentList(
  db: D1Database,
  userId: string
): Promise<CurrentList> {
  const identity = await db
    .prepare(
      `SELECT generation, identity_key FROM e2ee_identities
       WHERE user_id = ? ORDER BY generation DESC LIMIT 1`
    )
    .bind(userId)
    .first<{ generation: number; identity_key: string }>();
  if (!identity) {
    refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
  }
  const { results } = await db
    .prepare(
      `SELECT entry, signature FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ? ORDER BY sequence`
    )
    .bind(userId, identity.generation)
    .all<{ entry: string; signature: string }>();
  const chain: SignedDeviceListEntry[] = (results ?? []).map((row) => ({
    entry: fromBase64Url(row.entry),
    signature: fromBase64Url(row.signature)
  }));
  try {
    return {
      generation: identity.generation,
      list: await verifyAccountDeviceList(
        db,
        userId,
        identity.generation,
        fromBase64Url(identity.identity_key),
        chain
      )
    };
  } catch {
    return refuse(
      503,
      'E2EE_UNAVAILABLE',
      'The stored device list does not verify.'
    );
  }
}

function statementError(error: unknown): never {
  if (error instanceof E2eeError) {
    invalid(`The statement did not verify: ${error.message}`);
  }
  throw error;
}

/** A cutoff signature from a request: 65 bytes, or a hybrid one's 3374. */
function cutoffSignatureField(value: unknown, what: string) {
  const signature = bytesField(value, what, { max: HYBRID_SIGNATURE_BYTES });
  if (
    !CUTOFF_SIGNATURE_BYTES.has(signature.bytes.byteLength) ||
    signature.bytes[0] !==
      (signature.bytes.byteLength === HYBRID_SIGNATURE_BYTES
        ? HYBRID_SIGNATURE_VERSION
        : 1)
  ) {
    invalid(
      `${what} must be a ${STATEMENT_SIGNATURE_BYTES}-byte or hybrid signature`
    );
  }
  return signature;
}

/**
 * Verifies cutoffs under the floor rule (ADR-024, the statement partition):
 * hybrid by the identity pair for an entry from the floor on, version 1 only
 * for one before it. A version 1 statement for an entry at or after the
 * floor is refused as such, before its signature is looked at.
 */
async function verifyCutoffs(
  statement: Uint8Array,
  signature: Uint8Array,
  list: VerifiedPqDeviceList,
  generation: number
): Promise<RevocationCutoffs> {
  if (list.floor && signature[0] !== HYBRID_SIGNATURE_VERSION) {
    let entrySequence: number;
    try {
      entrySequence = decodeRevocationCutoffs(statement).entrySequence;
    } catch (error) {
      statementError(error);
    }
    if (entrySequence >= list.floor.sequence) {
      refuse(
        400,
        PQ_FLOOR_HYBRID_REQUIRED_CODE,
        'This account uses post-quantum keys: classically signed revocation cutoffs are refused. Update OpenZCAD and try again.'
      );
    }
  }
  return verifyRevocationCutoffsForFloor({ statement, signature }, list, {
    generation
  }).catch(statementError);
}

// --- Revocation cutoffs ------------------------------------------------------

/** The accounts with access to a project: its owner and its members. */
const PROJECT_ACCOUNTS = `(SELECT user_id FROM projects WHERE id = ?
                         UNION SELECT user_id FROM project_members
                         WHERE project_id = ?)`;

/**
 * One key per stored cutoff statement; any change to the set changes it.
 * The signature stands for the statement: a replacement is a new statement
 * with its own signature, even within one millisecond of the last.
 */
const CUTOFF_KEYS = `SELECT c.user_id || '/' || c.generation || '/' ||
                            c.entry_sequence || '/' || c.signature AS k,
                            c.user_id, c.statement
                     FROM e2ee_revocation_cutoffs c
                     WHERE c.user_id IN ${PROJECT_ACCOUNTS}
                     ORDER BY k`;

/**
 * A write under `keyEpoch` must not land while someone with access to the
 * project has stored a cutoff for it whose rotation has not landed (slice
 * 5-7): the cutoff names a later key epoch, or that account sent no Commit
 * reaching it (`rotationsLanded`). Its removed device may still hold this
 * epoch's key. The browsers check this before they write; this
 * is the Worker's own check, made atomic by the returned fence, which holds
 * only while those accounts' cutoff statements are the ones read here. So a
 * removal stored between the check and the batch refuses the write.
 *
 * The statements were verified against their account's device list when
 * they were stored. Without migration 0036 nothing can be stored, and the
 * fence is empty.
 */
export async function memberRotationFence(
  db: D1Database,
  projectId: string,
  keyEpoch: number
): Promise<{ sql: string; binds: readonly unknown[] }> {
  if (!(await isE2eeDeviceRemovalStorageReady(db))) {
    return { sql: '1', binds: [] };
  }
  const { results } = await db
    .prepare(CUTOFF_KEYS)
    .bind(projectId, projectId)
    .all<{ k: string; user_id: string; statement: string }>();
  const rows = results ?? [];
  const landed = rows.length ? await rotationsLanded(db, projectId) : null;
  for (const row of rows) {
    const statement = decodeRevocationCutoffs(fromBase64Url(row.statement));
    const named = statement.cutoffs.find(
      (cutoff) => cutoff.projectId === projectId
    );
    if (
      named &&
      (keyEpoch < named.cutoffEpoch ||
        !landed!.reached(row.user_id, named.cutoffEpoch))
    ) {
      refuseMemberRotationPending();
    }
  }
  return {
    sql: `COALESCE((SELECT group_concat(k, ',') FROM (${CUTOFF_KEYS})), '') = ?`,
    binds: [projectId, projectId, rows.map((row) => row.k).join(',')]
  };
}

/**
 * Whether an account's rotation of a project reached a cutoff's key epoch.
 * Reaching the epoch is not enough: another member's unrelated Commit can
 * take the predicted epoch, and the revoked device, its leaf still in the
 * group, learns that epoch's key too (#906 review). Only the account's own
 * devices may remove its leaves, so the rotation is done once the group was
 * started over (a reset, decision D9) at or after the cutoff, which leaves
 * every revoked leaf behind, or once a member Commit that account sent
 * lands in the cutoff's epoch or later: every member Commit removes its
 * sender account's revoked leaves (`withDueRotation`). An External Commit
 * never counts, since the Worker cannot tell which leaf it removed; a
 * rejoin that removed a revoked leaf is followed by a member Commit
 * (`joinProjectGroup`, #908 review). Nor does a Commit without its
 * sending device's signature (migration 0048): only a Commit a listed
 * device of the account signed is that account's rotation. One accepted
 * before the signatures were required is owed again, and the account's
 * browsers send it on their next open (`ownRotationDue`).
 */
async function rotationsLanded(
  db: D1Database,
  projectId: string
): Promise<{ reached(userId: string, cutoffEpoch: number): boolean }> {
  const group = await db
    .prepare(
      'SELECT key_epoch_base FROM e2ee_project_groups WHERE project_id = ?'
    )
    .bind(projectId)
    .first<{ key_epoch_base: number }>();
  // Without migration 0048 no Commit can be sequenced, nor counted.
  const signed = (await isE2eeCommitSignatureStorageReady(db))
    ? 'sender_signature IS NOT NULL'
    : '0';
  const { results } = await db
    .prepare(
      `SELECT sender_user_id, MAX(epoch) AS epoch FROM e2ee_mls_commits
       WHERE project_id = ? AND sender_user_id IS NOT NULL AND kind = 'commit'
         AND ${signed}
       GROUP BY sender_user_id`
    )
    .bind(projectId)
    .all<{ sender_user_id: string; epoch: number }>();
  const base = group?.key_epoch_base ?? 0;
  // A Commit sent in MLS epoch e makes key epoch base + e + 1.
  const latest = new Map(
    (results ?? []).map((row) => [row.sender_user_id, base + row.epoch + 1])
  );
  return {
    reached: (userId, cutoffEpoch) =>
      cutoffEpoch <= base || (latest.get(userId) ?? -1) >= cutoffEpoch
  };
}

/**
 * A cutoff names the key epoch its project's rotation lands in: the epoch
 * after the current one when the statement is made, or the current one once
 * the rotation landed later. Nothing honest names an epoch beyond the next,
 * and one that did would hold every writer of a shared project off (each
 * refuses a write below it) until the epoch caught up (#906 review).
 */
async function requirePlausibleCutoffs(
  db: D1Database,
  cutoffs: readonly { projectId: string; cutoffEpoch: number }[]
): Promise<void> {
  if (cutoffs.length === 0) return;
  const { results } = await db
    .prepare(
      `SELECT project_id, key_epoch_base + epoch AS key_epoch
       FROM e2ee_project_groups
       WHERE project_id IN (SELECT value FROM json_each(?))`
    )
    .bind(JSON.stringify(cutoffs.map((cutoff) => cutoff.projectId)))
    .all<{ project_id: string; key_epoch: number }>();
  const current = new Map(
    (results ?? []).map((row) => [row.project_id, row.key_epoch])
  );
  for (const cutoff of cutoffs) {
    const keyEpoch = current.get(cutoff.projectId);
    if (keyEpoch !== undefined && cutoff.cutoffEpoch > keyEpoch + 1) {
      invalid(
        `The cutoff for ${cutoff.projectId} names key epoch ${cutoff.cutoffEpoch}, past the next one (${keyEpoch + 1}).`
      );
    }
  }
}

/**
 * Whether this account still owes the project a rotation the Worker counts:
 * a cutoff of its own names the project and no member Commit of its own
 * reached it (`rotationsLanded`). Told to the account's browsers with the
 * group, so a device that rejoined (whose External Commit does not count)
 * or crashed before its follow-up Commit sends one on its next open,
 * instead of every writer staying fenced off (#908 review).
 */
export async function ownRotationDue(
  db: D1Database,
  projectId: string,
  userId: string
): Promise<boolean> {
  if (!(await isE2eeDeviceRemovalStorageReady(db))) return false;
  const { results } = await db
    .prepare('SELECT statement FROM e2ee_revocation_cutoffs WHERE user_id = ?')
    .bind(userId)
    .all<{ statement: string }>();
  const named = (results ?? []).flatMap((row) =>
    decodeRevocationCutoffs(fromBase64Url(row.statement)).cutoffs.filter(
      (cutoff) => cutoff.projectId === projectId
    )
  );
  if (named.length === 0) return false;
  const landed = await rotationsLanded(db, projectId);
  return named.some((cutoff) => !landed.reached(userId, cutoff.cutoffEpoch));
}

export function refuseMemberRotationPending(): never {
  refuse(
    409,
    'E2EE_MEMBER_ROTATION_PENDING',
    'A member of this project removed one of their devices, which may still hold its current key. Saving resumes once one of their other devices has opened the project.'
  );
}

interface CutoffRow {
  generation: number;
  entry_sequence: number;
  entry_hash: string;
  statement: string;
  signature: string;
  updated_at: string;
}

const cutoffRecord = (row: CutoffRow): E2eeRevocationCutoffRecord => ({
  generation: row.generation,
  entrySequence: row.entry_sequence,
  entryHash: row.entry_hash,
  statement: row.statement,
  signature: row.signature,
  updatedAt: row.updated_at
});

interface RemovalProjectRow {
  project_id: string;
  generation: number;
  key_epoch_base: number;
  epoch: number;
  head_version: number | null;
  head_hash: string | null;
  trashed: number;
  member: number;
  /** The row's part of `REMOVAL_FINGERPRINT`: id, key epoch and head. */
  k: string;
}

/**
 * The encrypted projects a removal names cutoffs for: each one the account
 * owns or is a member of, with its group state and newest head. Binds the
 * account's id three times, then the project limit (`removalBinds`).
 */
const REMOVAL_PROJECTS = `
  SELECT project_id, generation, key_epoch_base, epoch, head_version,
         head_hash, trashed, member,
         project_id || '/' || (key_epoch_base + epoch) || '/' ||
           COALESCE(head_version, '') || '/' || COALESCE(head_hash, '') AS k
  FROM (
    SELECT g.project_id, g.generation, g.key_epoch_base, g.epoch,
           (SELECT v.document_version FROM e2ee_project_versions v
            WHERE v.project_id = g.project_id
            ORDER BY v.document_version DESC LIMIT 1) AS head_version,
           (SELECT v.version_hash FROM e2ee_project_versions v
            WHERE v.project_id = g.project_id
            ORDER BY v.document_version DESC LIMIT 1) AS head_hash,
           p.status = 'deleted' AS trashed,
           p.user_id <> ? AS member
    FROM e2ee_project_groups g JOIN projects p ON p.id = g.project_id
    -- A project in the recycle bin (slice 4-8) is named too: it can be
    -- restored, and its removed device's versions must stay readable.
    -- So are shared projects (slice 5-7): the removed device held their
    -- keys too, and their other members read its versions.
    WHERE p.storage_format = 2
      AND p.id IN (SELECT id FROM projects WHERE user_id = ?
                   UNION
                   SELECT project_id FROM project_members WHERE user_id = ?)
    ORDER BY g.project_id LIMIT ?
  )
  ORDER BY project_id`;

const removalBinds = (userId: string) =>
  [userId, userId, userId, MAX_PROJECTS] as const;

/**
 * The whole set `removalProjects` reads as one string, its rows' keys in
 * project order (`removalFingerprint` for rows read): adding or dropping a
 * project, moving its key epoch or saving a version changes it. Binds as
 * `REMOVAL_PROJECTS`.
 */
const REMOVAL_FINGERPRINT = `COALESCE((SELECT group_concat(k, ',') FROM (${REMOVAL_PROJECTS})), '')`;

const removalFingerprint = (rows: readonly RemovalProjectRow[]) =>
  rows.map((row) => row.k).join(',');

async function removalProjects(
  db: D1Database,
  userId: string
): Promise<RemovalProjectRow[]> {
  const { results } = await db
    .prepare(REMOVAL_PROJECTS)
    .bind(...removalBinds(userId))
    .all<RemovalProjectRow>();
  return results ?? [];
}

async function listCutoffs(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT generation, entry_sequence, entry_hash, statement, signature, updated_at
       FROM e2ee_revocation_cutoffs WHERE user_id = ?
       ORDER BY generation, entry_sequence`
    )
    .bind(userId)
    .all<CutoffRow>();
  const projects = await removalProjects(db, userId);
  return json({
    statements: (results ?? []).map(cutoffRecord),
    projects: projects.map((row): E2eeRemovalProjectRecord => ({
      projectId: row.project_id,
      groupGeneration: row.generation,
      keyEpochBase: row.key_epoch_base,
      epoch: row.epoch,
      head:
        row.head_version === null || row.head_hash === null
          ? null
          : { documentVersion: row.head_version, versionHash: row.head_hash },
      ...(row.trashed ? { trashed: true } : {}),
      ...(row.member ? { member: true } : {})
    }))
  } satisfies E2eeRevocationCutoffsResponse);
}

async function storeCutoffs(
  db: D1Database,
  userId: string,
  authorization: Authorization,
  body: Record<string, unknown>
) {
  const generation = uintField(body.generation, 'generation');
  const entrySequence = uintField(body.entrySequence, 'entrySequence');
  const statement = bytesField(body.statement, 'statement', {
    max: Math.floor((MAX_STATEMENT_CHARS * 3) / 4)
  });
  const signature = cutoffSignatureField(body.signature, 'signature');
  const current = await currentList(db, userId);
  if (generation !== current.generation) {
    refuse(
      409,
      'E2EE_GENERATION_CONFLICT',
      'The encryption identity changed meanwhile. Reload and try again.'
    );
  }
  const value = await verifyCutoffs(
    statement.bytes,
    signature.bytes,
    current.list,
    generation
  );
  await requirePlausibleCutoffs(db, value.cutoffs);
  if (value.entrySequence !== entrySequence) {
    invalid('entrySequence must be the entry the statement names');
  }
  const previous = await db
    .prepare(
      `SELECT statement FROM e2ee_revocation_cutoffs
       WHERE user_id = ? AND generation = ? AND entry_sequence = ?`
    )
    .bind(userId, generation, entrySequence)
    .first<{ statement: string }>();
  if (previous) {
    // A replacement only ever moves cutoffs later: nothing it drops or
    // lowers lets a revoked device's work back in.
    const before = decodeRevocationCutoffs(fromBase64Url(previous.statement));
    const after = new Map(value.cutoffs.map((c) => [c.projectId, c]));
    for (const cutoff of before.cutoffs) {
      const next = after.get(cutoff.projectId);
      if (!next || next.cutoffEpoch < cutoff.cutoffEpoch) {
        refuse(
          409,
          'E2EE_CUTOFF_REGRESSION',
          'A new cutoff statement must keep every project with a cutoff no lower.'
        );
      }
    }
  }
  const now = new Date().toISOString();
  const entryHash = toHex(value.entryHash);
  const result = await runBatch(db, [
    db
      .prepare(
        `INSERT INTO e2ee_revocation_cutoffs
           (user_id, generation, entry_sequence, entry_hash, statement, signature,
            created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${authorization.sql}
         ON CONFLICT (user_id, generation, entry_sequence) DO UPDATE SET
           statement = excluded.statement, signature = excluded.signature,
           updated_at = excluded.updated_at
         WHERE e2ee_revocation_cutoffs.statement = ?`
      )
      .bind(
        userId,
        generation,
        entrySequence,
        entryHash,
        statement.text,
        signature.text,
        now,
        now,
        ...authorization.binds,
        previous?.statement ?? ''
      )
  ]);
  if (!allChanged(result, 1)) {
    if (previous) {
      refuse(
        409,
        'E2EE_CONFLICT',
        'The cutoff statement changed meanwhile. Reload and try again.'
      );
    }
    refuse(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption keys.'
    );
  }
  const row = await db
    .prepare(
      `SELECT generation, entry_sequence, entry_hash, statement, signature, updated_at
       FROM e2ee_revocation_cutoffs
       WHERE user_id = ? AND generation = ? AND entry_sequence = ?`
    )
    .bind(userId, generation, entrySequence)
    .first<CutoffRow>();
  return json({
    statement: cutoffRecord(row!)
  } satisfies E2eeRevocationCutoffResponse);
}

// --- Cutoffs with the revoking entry -----------------------------------------

/** The `cutoffs` field of a device-list append at its longest, in base64url. */
export const MAX_APPEND_CUTOFFS_CHARS =
  MAX_STATEMENT_CHARS + Math.ceil((HYBRID_SIGNATURE_BYTES * 4) / 3) + 256;

/**
 * The cutoff statement a device-list append (`POST /api/e2ee/device-list`)
 * carries, checked, as the insert for the append's own batch; null when
 * there is none to store.
 *
 * Revoking a device and storing its cutoff statement used to be two
 * requests. A browser that went offline in between left a revoked device
 * without a statement, which co-members cannot tell from a device revoked
 * before the account joined their project, so they kept writing under a
 * key the removed device may still derive. So an entry that revokes a
 * device of an account with encrypted projects (owned or shared, the
 * recycle bin included: what `GET /api/e2ee/revocation-cutoffs` lists)
 * lands only with its statement, inserted under the batch's guard so it
 * lands exactly when the entry does. The statement names the entry being
 * appended, verifies against the list that includes it, and names every
 * one of those projects at its next key epoch, the one the removal's
 * rotation lands in, and at its newest head. One named at an earlier epoch
 * was signed before a Commit that landed meanwhile; one at an older head,
 * before a version saved meanwhile (perhaps by the device being removed);
 * a missing one was created or shared meanwhile. All are refused as
 * E2EE_CUTOFFS_INCOMPLETE, for the browser to sign again, and so is a
 * batch whose projects moved after this check (`AppendedCutoffs.fence`);
 * `PUT /api/e2ee/revocation-cutoffs` may later raise the cutoffs once the
 * rotation landed.
 *
 * Nothing is required while encrypted projects are off for the account
 * (`projectsEnabled`: the browser cannot list them to sign) or before
 * migration 0036 (browsers refuse such a removal themselves).
 */
export async function appendedRevocationCutoffs(
  db: D1Database,
  userId: string,
  generation: number,
  list: VerifiedPqDeviceList,
  value: unknown,
  projectsEnabled: boolean
): Promise<AppendedCutoffs | null> {
  if (!list.head.revoked.some((revocation) => revocation.kind === 'device')) {
    if (value !== undefined) {
      invalid('Only an entry that revokes a device carries cutoffs');
    }
    return null;
  }
  if (!(await isE2eeDeviceRemovalStorageReady(db))) return null;
  const projects = projectsEnabled ? await removalProjects(db, userId) : [];
  if (value === undefined) {
    if (projects.length > 0) {
      refuse(
        409,
        'E2EE_CUTOFFS_REQUIRED',
        'Removing a device from an account with encrypted projects needs its signed revocation cutoffs. Nothing was changed. Reload and try again.'
      );
    }
    return null;
  }
  const field = record(value, 'cutoffs');
  const statement = bytesField(field.statement, 'cutoffs.statement', {
    max: Math.floor((MAX_STATEMENT_CHARS * 3) / 4)
  });
  const signature = cutoffSignatureField(field.signature, 'cutoffs.signature');
  const cutoffs = await verifyCutoffs(
    statement.bytes,
    signature.bytes,
    list,
    generation
  );
  if (
    cutoffs.entrySequence !== list.head.sequence ||
    toHex(cutoffs.entryHash) !== toHex(list.headHash)
  ) {
    invalid('The cutoffs must name the entry they are sent with');
  }
  await requirePlausibleCutoffs(db, cutoffs.cutoffs);
  const named = new Map(
    cutoffs.cutoffs.map((cutoff) => [cutoff.projectId, cutoff])
  );
  for (const project of projects) {
    const next = project.key_epoch_base + project.epoch + 1;
    const cutoff = named.get(project.project_id);
    if (
      !cutoff ||
      cutoff.cutoffEpoch < next ||
      // The removed device, not revoked yet, may have saved a version
      // after the listing this statement was signed from. A cutoff at the
      // version before would leave that newest version failing its
      // revoked-author check, so the head must be the current newest one,
      // as an honest browser names it from a fresh listing (`cutoffHead`).
      (project.head_version !== null &&
        project.head_hash !== null &&
        (cutoff.head?.documentVersion !== project.head_version ||
          toHex(cutoff.head.versionHash) !== project.head_hash))
    ) {
      refuseCutoffsIncomplete(project.project_id);
    }
  }
  return {
    // The set checked here must still be the account's when the batch
    // runs: a project created, shared, committed to or saved to in between
    // would otherwise land the entry with a statement that misses it.
    // (None while encrypted projects are off: nothing was listed.)
    fence: projectsEnabled
      ? {
          sql: `${REMOVAL_FINGERPRINT} = ?`,
          binds: [...removalBinds(userId), removalFingerprint(projects)]
        }
      : { sql: '1', binds: [] },
    moved: async () =>
      projectsEnabled &&
      removalFingerprint(await removalProjects(db, userId)) !==
        removalFingerprint(projects),
    // No ON CONFLICT: the entry is new, so is its statement; a stray row
    // aborts the whole batch rather than land the entry without its own.
    insert: (guard, now) =>
      db
        .prepare(
          `INSERT INTO e2ee_revocation_cutoffs
             (user_id, generation, entry_sequence, entry_hash, statement, signature,
              created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`
        )
        .bind(
          userId,
          generation,
          cutoffs.entrySequence,
          toHex(cutoffs.entryHash),
          statement.text,
          signature.text,
          now,
          now,
          ...guard.binds
        )
  };
}

/** What `appendedRevocationCutoffs` hands the append's batch. */
export interface AppendedCutoffs {
  /**
   * For the device-list entry's insert: holds only while the account's
   * encrypted projects, their key epochs and heads are the ones the
   * statement was checked against. Without it nothing in the batch lands.
   */
  readonly fence: { sql: string; binds: readonly unknown[] };
  /** After a batch that changed nothing: whether the fence was why. */
  moved(): Promise<boolean>;
  /** The statement's insert, under the append's guard. */
  insert(
    guard: { sql: string; binds: readonly unknown[] },
    now: string
  ): D1PreparedStatement;
}

export function refuseCutoffsIncomplete(projectId?: string): never {
  refuse(
    409,
    'E2EE_CUTOFFS_INCOMPLETE',
    'Your encrypted projects changed while this device was being removed. Nothing was changed. Try again.',
    projectId === undefined ? undefined : { projectId }
  );
}

// --- Group resets ------------------------------------------------------------

interface ResetRow {
  generation: number;
  key_epoch_base: number;
  prior_group_id: string;
  prior_epoch: number;
  identity_generation: number;
  statement: string;
  signature: string;
  created_at: string;
}

async function listResets(db: D1Database, projectId: string) {
  const { results } = await db
    .prepare(
      `SELECT generation, key_epoch_base, prior_group_id, prior_epoch,
              identity_generation, statement, signature, created_at
       FROM e2ee_group_resets WHERE project_id = ? ORDER BY generation`
    )
    .bind(projectId)
    .all<ResetRow>();
  return json({
    resets: (results ?? []).map((row): E2eeGroupResetRecord => ({
      generation: row.generation,
      keyEpochBase: row.key_epoch_base,
      priorGroupId: row.prior_group_id,
      priorEpoch: row.prior_epoch,
      identityGeneration: row.identity_generation,
      statement: row.statement,
      signature: row.signature,
      createdAt: row.created_at
    }))
  } satisfies E2eeGroupResetsResponse);
}

interface GroupRow {
  group_id: string;
  generation: number;
  key_epoch_base: number;
  epoch: number;
  group_info: string;
  group_info_epoch: number;
  initial_group_info: string;
  updated_at: string;
}

async function groupRow(db: D1Database, projectId: string) {
  return db
    .prepare(
      `SELECT group_id, generation, key_epoch_base, epoch, group_info,
              group_info_epoch, initial_group_info, updated_at
       FROM e2ee_project_groups WHERE project_id = ?`
    )
    .bind(projectId)
    .first<GroupRow>();
}

async function resetGroup(
  db: D1Database,
  userId: string,
  projectId: string,
  authorization: Authorization,
  body: Record<string, unknown>
) {
  const statement = bytesField(body.statement, 'statement', {
    max: MAX_RESET_STATEMENT_BYTES
  });
  const signature = bytesField(body.signature, 'signature', {
    exact: STATEMENT_SIGNATURE_BYTES
  });
  const groupId = idField(body.groupId, 'groupId');
  const deviceId = idField(body.deviceId, 'deviceId');
  const groupInfo = bytesField(body.groupInfo, 'groupInfo', {
    max: MAX_MLS_MESSAGE_BYTES
  }).text;
  const leaf = leafField(body.leaf);
  // Only while the owner is alone: no member, and no leaf of anyone else.
  const others = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM project_members
          WHERE project_id = ? AND user_id <> ?) +
         (SELECT COUNT(*) FROM e2ee_project_leaves
          WHERE project_id = ? AND user_id <> ?) AS n`
    )
    .bind(projectId, userId, projectId, userId)
    .first<{ n: number }>();
  if ((others?.n ?? 0) > 0) {
    refuse(
      409,
      'E2EE_RESET_NOT_SOLO',
      'Only a project nobody else is in can have its encryption group reset.'
    );
  }
  const current = await currentList(db, userId);
  const reset = await verifyGroupReset(
    { statement: statement.bytes, signature: signature.bytes },
    current.list,
    { generation: current.generation }
  ).catch(statementError);
  if (reset.userId !== userId || reset.projectId !== projectId) {
    invalid('The reset names another account or project');
  }
  const group = await groupRow(db, projectId);
  if (!group) {
    refuse(
      404,
      'E2EE_GROUP_NOT_FOUND',
      'This encrypted project has no MLS group yet.'
    );
  }
  if (
    group.generation !== reset.priorGroupGeneration ||
    group.key_epoch_base + group.epoch !== reset.priorKeyEpoch
  ) {
    refuse(
      409,
      'E2EE_RESET_STALE',
      'The project’s encryption group moved on since this reset was signed. Reload and try again.',
      {
        generation: group.generation,
        keyEpoch: group.key_epoch_base + group.epoch
      }
    );
  }
  const account = await requireCertifiedDevice(db, userId, deviceId);
  const keyEpochBase = reset.priorKeyEpoch + 1;
  const generation = reset.priorGroupGeneration + 1;
  const wraps = wrapsField(body.wraps, keyEpochBase, account);
  // ADR-024 epoch-wrap fence: the new group's first keys are wrapped only
  // under the current account key after the floor, never by a pending
  // device.
  await requireEpochWrapKey(db, userId, deviceId, wraps);
  const archive = archiveField(body.archive, projectId, keyEpochBase, deviceId);
  const history = await admitHistory(
    db,
    userId,
    {
      archive: archive.envelope,
      others: [groupInfo, groupInfo, statement.text],
      replaced: group.initial_group_info.length + group.group_info.length
    },
    false
  );
  const now = new Date().toISOString();
  // A device removed meanwhile cannot hold the new group's first leaf.
  const signerList = deviceListUnchanged(userId, account);
  const wrapFence = epochWrapFence(userId, wraps);
  const statements = [
    db
      .prepare(
        `INSERT INTO e2ee_group_resets
           (project_id, generation, key_epoch_base, prior_group_id, prior_epoch,
            identity_generation, statement, signature, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ${authorization.sql} AND ${PROJECT_FENCE}
           AND EXISTS (SELECT 1 FROM e2ee_project_groups
                       WHERE project_id = ? AND group_id = ? AND generation = ?
                         AND key_epoch_base = ? AND epoch = ?)
           AND ${signerList.sql} AND ${wrapFence.sql} AND ${history.sql}`
      )
      .bind(
        projectId,
        generation,
        keyEpochBase,
        group.group_id,
        group.epoch,
        current.generation,
        toBase64Url(statement.bytes),
        toBase64Url(signature.bytes),
        now,
        ...authorization.binds,
        projectId,
        userId,
        projectId,
        group.group_id,
        group.generation,
        group.key_epoch_base,
        group.epoch,
        ...signerList.binds,
        ...wrapFence.binds,
        ...history.binds
      ),
    // The trigger of migration 0036 allows exactly this move.
    db
      .prepare(
        `UPDATE e2ee_project_groups
         SET group_id = ?, generation = ?, key_epoch_base = ?, epoch = 0,
             initial_group_info = ?, group_info = ?, group_info_epoch = 0,
             updated_at = ?
         WHERE project_id = ? AND generation = ? AND ${CHAINED}`
      )
      .bind(
        groupId,
        generation,
        keyEpochBase,
        groupInfo,
        groupInfo,
        now,
        projectId,
        group.generation
      ),
    insertLeaf(db, projectId, userId, deviceId, leaf, now),
    ...insertWraps(db, projectId, userId, wraps, now),
    insertArchive(db, projectId, archive, history.writer, now),
    // The old group's epochs restart: its Commits go once the new group
    // stands. Its epoch records stay in the key archives.
    db
      .prepare(
        `DELETE FROM e2ee_mls_commits
         WHERE project_id = ? AND EXISTS (
           SELECT 1 FROM e2ee_key_archives WHERE project_id = ? AND key_epoch = ?)
           AND EXISTS (
           SELECT 1 FROM e2ee_project_groups
           WHERE project_id = ? AND generation = ? AND epoch = 0)`
      )
      .bind(projectId, projectId, keyEpochBase, projectId, generation)
  ];
  const results = await runBatch(db, statements);
  if (!allChanged(results.slice(0, -1), statements.length - 1)) {
    if (await deviceListMoved(db, userId, account)) refuseDeviceListMoved();
    await refuseIfEpochWrapFenced(db, userId, deviceId, wraps);
    const now = await groupRow(db, projectId);
    if (now && now.generation !== group.generation) {
      refuse(
        409,
        'E2EE_RESET_STALE',
        'The project’s encryption group moved on since this reset was signed. Reload and try again.'
      );
    }
    await history.explain();
    refuse(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption keys.'
    );
  }
  const after = (await groupRow(db, projectId))!;
  return json(
    {
      group: {
        groupId: after.group_id,
        generation: after.generation,
        keyEpochBase: after.key_epoch_base,
        epoch: after.epoch,
        groupInfo: after.group_info,
        groupInfoEpoch: after.group_info_epoch,
        initialGroupInfo: after.initial_group_info,
        updatedAt: after.updated_at
      }
    } satisfies E2eeProjectGroupResponse,
    201
  );
}

// --- Dispatch ----------------------------------------------------------------

/**
 * Handles the device-removal and reset routes. `projectsEnabled` is the
 * account's E2EE_PROJECTS_ENABLED decision; `authorization` is the
 * session/erasure write predicate (an always-false one for reads).
 */
export async function handleE2eeDeviceRemovalRequest(
  request: Request,
  db: D1Database,
  userId: string,
  projectsEnabled: boolean,
  authorization: Authorization
): Promise<Response> {
  try {
    if (!projectsEnabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'Encrypted projects are not available for this account yet.'
      );
    }
    if (
      !(await isProjectStorageFormatReady(db)) ||
      !(await isE2eeProjectGroupStorageReady(db)) ||
      !(await isE2eeProjectVersionStorageReady(db)) ||
      !(await isE2eeDeviceRemovalStorageReady(db))
    ) {
      refuse(
        503,
        'E2EE_UNAVAILABLE',
        'Device removal for encrypted projects is unavailable until the database is updated.'
      );
    }
    const url = new URL(request.url);
    const method = request.method;
    if (url.pathname === REVOCATION_CUTOFFS_ROUTE) {
      if (method === 'GET') return await listCutoffs(db, userId);
      if (method === 'PUT') {
        return await storeCutoffs(
          db,
          userId,
          authorization,
          await readBody(request)
        );
      }
      refuse(404, 'NOT_FOUND', 'Not found.');
    }
    const match =
      RESET_ROUTE.exec(url.pathname) ??
      MEMBER_CUTOFFS_ROUTE.exec(url.pathname)!;
    let projectId: string;
    try {
      projectId = decodeURIComponent(match[1]!);
    } catch {
      refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    const route = match[2] ?? 'revocation-cutoffs';
    if (
      !(route === 'resets' && method === 'GET') &&
      !(route === 'reset' && method === 'POST') &&
      !(route === 'revocation-cutoffs' && method === 'GET')
    ) {
      refuse(404, 'NOT_FOUND', 'Not found.');
    }
    if (method === 'GET') {
      // Any member reads the recorded resets and the other members'
      // cutoff statements (slice 5-2); browsers verify every statement.
      await requireEncryptedProjectAccess(db, userId, projectId, 'read', {
        allowDeleted: true
      });
      return route === 'resets'
        ? await listResets(db, projectId)
        : await listMemberCutoffs(db, userId, projectId);
    }
    await requireOwnedEncryptedProject(db, userId, projectId);
    return await resetGroup(
      db,
      userId,
      projectId,
      authorization,
      await readBody(request)
    );
  } catch (error) {
    if (error instanceof RouteError) {
      return json(
        { error: error.message, code: error.code, ...error.extra },
        error.status
      );
    }
    throw error;
  }
}

/**
 * `GET /api/e2ee/projects/:id/revocation-cutoffs` (slice 5-2): every
 * statement of the project's other members, its owner included, so a
 * member's browser can give their revoked devices cutoffs. The caller's
 * own come from `GET /api/e2ee/revocation-cutoffs`.
 */
async function listMemberCutoffs(
  db: D1Database,
  userId: string,
  projectId: string
): Promise<Response> {
  const { results } = await db
    .prepare(
      `SELECT c.user_id, c.generation, c.entry_sequence, c.entry_hash,
              c.statement, c.signature, c.updated_at
       FROM e2ee_revocation_cutoffs c
       WHERE c.user_id <> ?
         AND (c.user_id = (SELECT user_id FROM projects WHERE id = ?)
              OR c.user_id IN (SELECT user_id FROM project_members
                               WHERE project_id = ?))
       ORDER BY c.user_id, c.generation, c.entry_sequence`
    )
    .bind(userId, projectId, projectId)
    .all<CutoffRow & { user_id: string }>();
  return json({
    statements: (results ?? []).map((row) => ({
      userId: row.user_id,
      ...cutoffRecord(row)
    }))
  } satisfies E2eeMemberRevocationCutoffsResponse);
}

/**
 * Account erasure (migration 0036): the cutoff statements are profile data,
 * signed by the identity erasure deletes. Resets are project data and go
 * with their projects. Empty until the tables exist.
 */
export async function deviceRemovalErasureStatements(
  db: D1Database,
  userId: string
): Promise<D1PreparedStatement[]> {
  if (!(await isE2eeDeviceRemovalStorageReady(db))) return [];
  return [
    db
      .prepare('DELETE FROM e2ee_revocation_cutoffs WHERE user_id = ?')
      .bind(userId)
  ];
}
