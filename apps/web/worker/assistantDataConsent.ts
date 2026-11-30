/**
 * The account's answer to the built-in assistant's one-time opt-in, as its
 * own record (migration 0071), outside the synced settings document.
 *
 * Only the explicit answer writes it: the panel's "Use AI" / "Don't use AI"
 * card or the Settings › AI Assistant toggle, through
 *   GET /api/settings/assistant-data-consent   the account's answer
 *   PUT /api/settings/assistant-data-consent
 *       {consent, version, accountId, expectedRevision}
 * A whole-settings save never touches it, so a stale device's resubmit, a
 * client from before the opt-in, or the device-to-account upload when
 * another account signs in cannot give, restore or carry permission. The
 * proposal route reads only this record.
 *
 * A write names the account its choice was shown to and the revision it
 * was based on: one for another account than the session's is refused, so
 * a stale tab cannot answer for whoever signed in since, and one based on
 * an older revision is refused too (compare-and-set), so answers apply in
 * the order they were given and an older "Use AI" never overwrites a later
 * "Don't use AI". The write is also conditional on the account's users row,
 * so one that resumes after full deletion writes nothing.
 */
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  currentAssistantDataConsent,
  type AssistantDataConsentRecord,
  type UpdateAssistantDataConsentRequest,
  type UserId
} from '@openzcad/shared';
import { HttpError } from './validation';

export const ASSISTANT_DATA_CONSENT_ROUTE =
  '/api/settings/assistant-data-consent';

/** Whether migration 0071's table is installed. */
export const isAssistantDataConsentStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS columns FROM pragma_table_info('ai_data_consents')
   WHERE name IN ('user_id', 'consent', 'copy_version', 'updated_at', 'revision')`,
  (row) => Number(row?.columns ?? 0) === 5
);

const UNASKED: AssistantDataConsentRecord = {
  consent: 'unasked',
  version: 0,
  updatedAt: null,
  revision: 0
};

interface ConsentRow {
  consent: string;
  copy_version: number;
  updated_at: number;
  revision: number;
}

/**
 * The account's answer. Unasked without a row, before migration 0071, or
 * without D1: the proposal route then refuses every built-in request, so a
 * missing table fails closed.
 */
export async function readAssistantDataConsent(
  db: D1Database | undefined,
  userId: UserId
): Promise<AssistantDataConsentRecord> {
  if (!db || !(await isAssistantDataConsentStorageReady(db))) return UNASKED;
  const row = await db
    .prepare(
      `SELECT consent, copy_version, updated_at, revision FROM ai_data_consents
       WHERE user_id = ?`
    )
    .bind(userId)
    .first<ConsentRow>();
  if (!row) return UNASKED;
  const revision = Number(row.revision);
  if (row.consent !== 'allowed' && row.consent !== 'declined') {
    return { ...UNASKED, revision };
  }
  const record = {
    consent: row.consent,
    version: Number(row.copy_version),
    updatedAt: Number(row.updated_at),
    revision
  } as const;
  // An answer to an older copy reads as unasked; its time and revision are
  // kept, so the next answer is based on the row it replaces.
  return currentAssistantDataConsent(record) === 'unasked'
    ? { ...UNASKED, updatedAt: record.updatedAt, revision }
    : record;
}

/** Whether the account allowed the built-in assistant for the current copy. */
export async function builtInAssistantAllowedFor(
  db: D1Database | undefined,
  userId: UserId
): Promise<boolean> {
  return (await readAssistantDataConsent(db, userId)).consent === 'allowed';
}

export function parseAssistantDataConsentRequest(
  body: unknown
): UpdateAssistantDataConsentRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'The answer must be a JSON object.');
  }
  const { consent, version, accountId, expectedRevision } = body as Record<
    string,
    unknown
  >;
  if (consent !== 'allowed' && consent !== 'declined') {
    throw new HttpError(400, '"consent" must be "allowed" or "declined".');
  }
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > 1_000
  ) {
    throw new HttpError(400, '"version" must be the opt-in copy version.');
  }
  if (typeof accountId !== 'string' || accountId.length === 0) {
    throw new HttpError(400, '"accountId" must name the account answering.');
  }
  if (
    typeof expectedRevision !== 'number' ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new HttpError(
      400,
      '"expectedRevision" must be the revision the answer was based on.'
    );
  }
  // Permission is given only to the copy this Worker shows. A decline is
  // honoured whatever copy it answered: saying no never needs the newest
  // wording.
  if (consent === 'allowed' && version !== BUILT_IN_ASSISTANT_CONSENT_VERSION) {
    throw new HttpError(
      409,
      'The built-in AI’s opt-in has changed. Reload OpenZCAD and choose again.'
    );
  }
  return { consent, version, accountId, expectedRevision };
}

/**
 * The 409 for a read or an answer that names another account than the
 * session's: a tab left open on an account that has since signed out.
 * Null when it names this one (or, for a read, none).
 */
export function assistantDataConsentAccountMismatch(
  sessionUserId: UserId,
  accountId: string | null
): Response | null {
  if (accountId === null || accountId === sessionUserId) return null;
  return Response.json(
    {
      error:
        'Another account is signed in now. Reload OpenZCAD to see its answer.',
      code: ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE
    },
    { status: 409, headers: { 'cache-control': 'no-store' } }
  );
}

export type AssistantDataConsentWrite =
  | { ok: true; record: AssistantDataConsentRecord }
  | { ok: false; current: AssistantDataConsentRecord };

/** The 409 for an answer based on a revision the record no longer holds. */
export function assistantDataConsentConflict(
  current: AssistantDataConsentRecord
): Response {
  return Response.json(
    {
      error:
        'Your answer changed in another tab or on another device. Check it and choose again.',
      code: ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
      current
    },
    { status: 409, headers: { 'cache-control': 'no-store' } }
  );
}

/**
 * Stores the account's answer, with the time it was given, if the record
 * still holds the revision the answer was based on and the account still
 * exists. Otherwise nothing is written: a conflict returns the record the
 * account holds, and an account deleted since the request was
 * authenticated is a 410.
 */
export async function writeAssistantDataConsent(
  db: D1Database | undefined,
  userId: UserId,
  request: UpdateAssistantDataConsentRequest,
  now = Date.now()
): Promise<AssistantDataConsentWrite> {
  if (!db || !(await isAssistantDataConsentStorageReady(db))) {
    throw new HttpError(
      503,
      'The built-in AI’s opt-in cannot be saved on this deployment yet.'
    );
  }
  const revision = request.expectedRevision + 1;
  // Stored against the current copy, which an allowed answer must have
  // named and a decline needs no newer wording for. Each statement writes
  // only while the users row exists: full deletion removes it, and with it
  // the erasure fence, so a request that resumes afterwards does nothing
  // rather than leave an orphan row.
  const result =
    request.expectedRevision === 0
      ? await db
          .prepare(
            `INSERT INTO ai_data_consents
               (user_id, consent, copy_version, updated_at, revision)
             SELECT ?, ?, ?, ?, 1
             WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)
             ON CONFLICT (user_id) DO NOTHING`
          )
          .bind(
            userId,
            request.consent,
            BUILT_IN_ASSISTANT_CONSENT_VERSION,
            now,
            userId
          )
          .run()
      : await db
          .prepare(
            `UPDATE ai_data_consents
             SET consent = ?, copy_version = ?, updated_at = ?, revision = ?
             WHERE user_id = ? AND revision = ?
               AND EXISTS (SELECT 1 FROM users WHERE id = ?)`
          )
          .bind(
            request.consent,
            BUILT_IN_ASSISTANT_CONSENT_VERSION,
            now,
            revision,
            userId,
            request.expectedRevision,
            userId
          )
          .run();
  if (Number(result.meta?.changes ?? 0) === 1) {
    return {
      ok: true,
      record: {
        consent: request.consent,
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        updatedAt: now,
        revision
      }
    };
  }
  const exists = await db
    .prepare('SELECT 1 AS present FROM users WHERE id = ?')
    .bind(userId)
    .first<{ present: number }>();
  if (!exists) {
    throw new HttpError(410, 'This account no longer exists.');
  }
  return { ok: false, current: await readAssistantDataConsent(db, userId) };
}

/** Profile data: erased with the profile, when the table exists. */
export async function assistantDataConsentErasureStatements(
  db: D1Database,
  userId: UserId
): Promise<D1PreparedStatement[]> {
  if (!(await isAssistantDataConsentStorageReady(db))) return [];
  return [
    db.prepare('DELETE FROM ai_data_consents WHERE user_id = ?').bind(userId)
  ];
}
