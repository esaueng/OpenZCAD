/**
 * The account's "Encrypt new projects" opt-in (ADR-024 Phase 4, decision
 * D2). The browser writes a canonical record MAC'd under its account key;
 * the Worker cannot verify the MAC and does not try. It checks what it can —
 * the record is canonical, names this account, moves the sequence forward,
 * and comes with the signature of a device the account's newest device
 * list certifies (`admitAccountRecordWrite`, #2667 question 4) — and reads `encrypt_new_projects` for one purpose: refusing new
 * plaintext projects once an account has opted in.
 *
 * Served under `/api/e2ee/project-preferences` by `handleE2eeRequest`, which
 * applies the rollout flag (E2EE_PROJECTS_ENABLED) and the session/erasure
 * write authorization before calling in here. Refused with 503 until
 * migration 0031 is in D1.
 */
import {
  ACCOUNT_RECORD_MAC_BYTES,
  MAX_PROJECT_PREFERENCES_BYTES,
  decodeProjectPreferences,
  fromBase64Url
} from '@openzcad/crypto';
import {
  E2EE_DEFAULT_ON_CODE,
  type E2eeProjectPreferenceRecord,
  type E2eeProjectPreferenceResponse
} from '@openzcad/shared';
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import {
  STALE_PREFERENCE_KEY,
  preferenceRecordAdmission
} from './e2eePqAccountKeys';
import { admitAccountRecordWrite } from './accountRecordWrites';

export const PROJECT_PREFERENCES_ROUTE = '/api/e2ee/project-preferences';

interface PreferenceRow {
  encrypt_new_projects: number;
  record: string;
  record_mac: string;
  sequence: number;
  updated_at: string;
}

/**
 * Whether migration 0031 is installed: the preference table and the
 * projects' storage-format column. Anything else — including a failed probe
 * — reads as not ready, which keeps the opt-in closed and the preference
 * routes at 503. Probed once per isolate (see `cachedSchemaProbe`).
 */
export const isE2eeProjectPreferenceStorageReady = cachedSchemaProbe(
  `SELECT
     (SELECT COUNT(*) FROM pragma_table_info('e2ee_project_preferences')
      WHERE name IN ('user_id', 'encrypt_new_projects', 'record',
                     'record_mac', 'sequence', 'updated_at')) AS columns,
     (SELECT COUNT(*) FROM pragma_table_info('projects')
      WHERE name = 'storage_format') AS format_column`,
  (row) => row?.columns === 6 && row.format_column === 1
);

/**
 * Decision D2: true when this account opted in to encrypting new projects.
 * Callers apply the rollout flag first; a database without migration 0031
 * holds no opt-in.
 */
export async function accountRequiresEncryptedProjects(
  db: D1Database | undefined,
  userId: string
): Promise<boolean> {
  if (!db || !(await isE2eeProjectPreferenceStorageReady(db))) return false;
  const row = await db
    .prepare(
      'SELECT encrypt_new_projects FROM e2ee_project_preferences WHERE user_id = ?'
    )
    .bind(userId)
    .first<{ encrypt_new_projects: number }>();
  return row?.encrypt_new_projects === 1;
}

/**
 * Whether this account's library must be encrypted: it opted in to
 * encrypting new projects, or it owns or is a member of a project already
 * stored encrypted. Encrypting existing projects and accepting an encrypted
 * invitation need no opt-in, so the opt-in alone would let such an account
 * keep sending plaintext beside its encrypted projects: folder records that
 * name them, and device projects saved to the account that may be copies of
 * them. Callers apply the rollout flag first; a database without migration
 * 0031 holds neither.
 */
export async function accountRequiresEncryptedLibrary(
  db: D1Database | undefined,
  userId: string
): Promise<boolean> {
  const rule = await encryptedLibraryCondition(db, userId);
  if (!db || !rule) return false;
  const row = await db
    .prepare(`SELECT ${rule.sql} AS required`)
    .bind(...rule.binds)
    .first<{ required: number }>();
  return row?.required === 1;
}

/**
 * `accountRequiresEncryptedLibrary` as SQL, for a write that must hold the
 * rule in its own statement: the account may start encrypting between the
 * check and the write. Null when migration 0031 is absent.
 */
export async function encryptedLibraryCondition(
  db: D1Database | undefined,
  userId: string
): Promise<{ sql: string; binds: string[] } | null> {
  if (!db || !(await isE2eeProjectPreferenceStorageReady(db))) return null;
  return {
    sql: `(EXISTS (SELECT 1 FROM e2ee_project_preferences
             WHERE user_id = ? AND encrypt_new_projects = 1)
           OR EXISTS (SELECT 1 FROM projects
             WHERE user_id = ? AND storage_format = 2)
           OR EXISTS (SELECT 1 FROM project_members m
             JOIN projects p ON p.id = m.project_id
             WHERE m.user_id = ? AND p.storage_format = 2))`,
    binds: [userId, userId, userId]
  };
}

/** Profile erasure removes the opt-in with the key tables. */
export function projectPreferenceErasureStatement(
  db: D1Database,
  userId: string
): D1PreparedStatement {
  return db
    .prepare('DELETE FROM e2ee_project_preferences WHERE user_id = ?')
    .bind(userId);
}

function respond(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

function refusal(status: number, code: string, message: string): Response {
  return respond({ error: message, code }, status);
}

function recordOf(row: PreferenceRow): E2eeProjectPreferenceRecord {
  return {
    record: row.record,
    recordMac: row.record_mac,
    encryptNewProjects: row.encrypt_new_projects === 1,
    sequence: row.sequence,
    updatedAt: row.updated_at
  };
}

async function storedRow(
  db: D1Database,
  userId: string
): Promise<PreferenceRow | null> {
  return db
    .prepare(
      `SELECT encrypt_new_projects, record, record_mac, sequence, updated_at
       FROM e2ee_project_preferences WHERE user_id = ?`
    )
    .bind(userId)
    .first<PreferenceRow>();
}

function base64UrlBytes(value: unknown, maxBytes: number): Uint8Array | null {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > Math.ceil((maxBytes * 4) / 3)
  ) {
    return null;
  }
  try {
    return fromBase64Url(value);
  } catch {
    return null;
  }
}

/**
 * GET answers the stored record (or null); PUT stores a newer one. The
 * caller has already checked the flag, readiness and, for PUT, the write
 * authorization whose SQL predicate binds the write to a live session and
 * the erasure fence.
 *
 * ADR-024 slice 8-1: with `defaultOn` (`isE2eeDefaultOn` for the account)
 * the opt-out is closed: a well-formed record turning "Encrypt new
 * projects" off answers 409 E2EE_DEFAULT_ON and stores nothing. Turning it
 * on still works.
 */
export async function handleProjectPreferenceRequest(
  request: Request,
  db: D1Database,
  userId: string,
  authorization: { sql: string; binds: readonly unknown[] },
  body: () => Promise<Record<string, unknown>>,
  defaultOn = false
): Promise<Response> {
  if (request.method === 'GET') {
    const [row, libraryEncrypted] = await Promise.all([
      storedRow(db, userId),
      accountRequiresEncryptedLibrary(db, userId)
    ]);
    return respond({
      preference: row ? recordOf(row) : null,
      libraryEncrypted
    } satisfies E2eeProjectPreferenceResponse);
  }
  if (request.method !== 'PUT') {
    return refusal(404, 'NOT_FOUND', 'Not found.');
  }
  const input = await body();
  const recordBytes = base64UrlBytes(
    input.record,
    MAX_PROJECT_PREFERENCES_BYTES
  );
  const mac = base64UrlBytes(input.recordMac, ACCOUNT_RECORD_MAC_BYTES);
  if (!recordBytes || !mac || mac.byteLength !== ACCOUNT_RECORD_MAC_BYTES) {
    return refusal(
      400,
      'E2EE_REQUEST_INVALID',
      'record and recordMac must be base64url; the MAC is 32 bytes.'
    );
  }
  let decoded: ReturnType<typeof decodeProjectPreferences>;
  try {
    decoded = decodeProjectPreferences(recordBytes);
  } catch {
    return refusal(
      400,
      'E2EE_REQUEST_INVALID',
      'The preference record is not a canonical project preference record.'
    );
  }
  if (decoded.userId !== userId) {
    return refusal(
      400,
      'E2EE_REQUEST_INVALID',
      'The preference record names another account.'
    );
  }
  // ADR-024 stage (b), #2618: after the floor a record names the current
  // post-floor account key, so a tab still holding K₁ (or a key a rotation
  // replaced) cannot store an "off" new projects would be created under.
  const admission = await preferenceRecordAdmission(
    db,
    userId,
    decoded.accountKey
  );
  if ('refusal' in admission) {
    const { status, code, message } = admission.refusal;
    return refusal(status, code, message);
  }
  // #2667 question 4: only a device the account's newest device list
  // certifies may store a record. The Worker cannot check the MAC, so
  // without this a session alone could store a forged maximum-sequence
  // record no device could ever follow. Its device list is fenced into the
  // write with the key rule's guard.
  const signedWrite = () =>
    admitAccountRecordWrite(db, userId, input.recordSignature, {
      record: 'project-preferences',
      content: recordBytes,
      mac,
      expectedRevision: 0
    });
  let signed = await signedWrite();
  if ('refusal' in signed) {
    const { status, code, message } = signed.refusal;
    return refusal(status, code, message);
  }
  if (defaultOn && !decoded.encryptNewProjects) {
    return refusal(
      409,
      E2EE_DEFAULT_ON_CODE,
      'New projects are always end-to-end encrypted now. This setting can no longer be turned off.'
    );
  }
  const now = new Date().toISOString();
  // One statement: the session/erasure predicate and the key rule's guard
  // (#2622) admit the write, and the upsert's own WHERE refuses a sequence
  // that does not move forward. Both admit the row before the upsert, so
  // a refused guard writes neither a new row nor an update.
  const upsert = (guard: { sql: string; binds: unknown[] }) =>
    db
      .prepare(
        `INSERT INTO e2ee_project_preferences
           (user_id, encrypt_new_projects, record, record_mac, sequence, updated_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE ${authorization.sql} AND ${guard.sql}
         ON CONFLICT(user_id) DO UPDATE SET
           encrypt_new_projects = excluded.encrypt_new_projects,
           record = excluded.record,
           record_mac = excluded.record_mac,
           sequence = excluded.sequence,
           updated_at = excluded.updated_at
         WHERE excluded.sequence > e2ee_project_preferences.sequence`
      )
      .bind(
        userId,
        decoded.encryptNewProjects ? 1 : 0,
        input.record,
        input.recordMac,
        decoded.sequence,
        now,
        ...authorization.binds,
        ...guard.binds
      )
      .run();
  const holds = async (guard: { sql: string; binds: unknown[] }) =>
    (await db
      .prepare(`SELECT 1 AS held WHERE ${guard.sql}`)
      .bind(...guard.binds)
      .first<{ held: number }>()) !== null;
  const withSigner = (
    keyRule: { sql: string; binds: unknown[] },
    signer: { fence: { sql: string; binds: (string | number)[] } }
  ) => ({
    sql: `(${keyRule.sql}) AND (${signer.fence.sql})`,
    binds: [...keyRule.binds, ...signer.fence.binds]
  });
  let guard = withSigner(admission.guard, signed);
  let written = await upsert(guard);
  // The device list moved between the check and the write. Asked again:
  // a rotation (or the floor) refuses the record now; an append that kept
  // the key admits it under the new head, once.
  for (
    let retried = false;
    (written.meta?.changes ?? 0) !== 1 && !(await holds(guard));
    retried = true
  ) {
    const overtaken = await preferenceRecordAdmission(
      db,
      userId,
      decoded.accountKey
    );
    if ('refusal' in overtaken) {
      const { status, code, message } = overtaken.refusal;
      return refusal(status, code, message);
    }
    if (retried) {
      // Still moving: retryable, not a session failure.
      const { status, code, message } = STALE_PREFERENCE_KEY;
      return refusal(status, code, message);
    }
    // The signer must still be certified under the new head: a removal of
    // it is a list change like any other.
    signed = await signedWrite();
    if ('refusal' in signed) {
      const { status, code, message } = signed.refusal;
      return refusal(status, code, message);
    }
    guard = withSigner(overtaken.guard, signed);
    written = await upsert(guard);
  }
  const row = await storedRow(db, userId);
  if ((written.meta?.changes ?? 0) !== 1) {
    if (row && row.sequence >= decoded.sequence) {
      return respond(
        {
          error:
            'A newer encryption preference is already stored. Reload and try again.',
          code: 'E2EE_PREFERENCE_STALE',
          preference: recordOf(row)
        },
        409
      );
    }
    return refusal(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption settings.'
    );
  }
  return respond({
    preference: row ? recordOf(row) : null
  } satisfies E2eeProjectPreferenceResponse);
}
