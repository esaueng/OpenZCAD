/**
 * The account's answer to the built-in assistant's one-time opt-in, as its
 * own record (migration 0071), outside the synced settings document.
 *
 * Only the explicit answer writes it: the panel's "Use AI" / "Don't use AI"
 * card or the Settings › AI Assistant toggle, through
 *   GET /api/settings/assistant-data-consent   the account's answer
 *   PUT /api/settings/assistant-data-consent   {consent, version}
 * A whole-settings save never touches it, so a stale device's resubmit, a
 * client from before the opt-in, or the device-to-account upload when
 * another account signs in cannot give, restore or carry permission. The
 * proposal route reads only this record.
 */
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import {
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
   WHERE name IN ('user_id', 'consent', 'copy_version', 'updated_at')`,
  (row) => Number(row?.columns ?? 0) === 4
);

const UNASKED: AssistantDataConsentRecord = {
  consent: 'unasked',
  version: 0,
  updatedAt: null
};

interface ConsentRow {
  consent: string;
  copy_version: number;
  updated_at: number;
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
      `SELECT consent, copy_version, updated_at FROM ai_data_consents
       WHERE user_id = ?`
    )
    .bind(userId)
    .first<ConsentRow>();
  if (!row || (row.consent !== 'allowed' && row.consent !== 'declined')) {
    return UNASKED;
  }
  const record = {
    consent: row.consent,
    version: Number(row.copy_version),
    updatedAt: Number(row.updated_at)
  } as const;
  // An answer to an older copy reads as unasked; its time is kept.
  return currentAssistantDataConsent(record) === 'unasked'
    ? { ...UNASKED, updatedAt: record.updatedAt }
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
  const { consent, version } = body as Record<string, unknown>;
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
  // Permission is given only to the copy this Worker shows. A decline is
  // honoured whatever copy it answered: saying no never needs the newest
  // wording.
  if (consent === 'allowed' && version !== BUILT_IN_ASSISTANT_CONSENT_VERSION) {
    throw new HttpError(
      409,
      'The built-in AI’s opt-in has changed. Reload OpenZCAD and choose again.'
    );
  }
  return { consent, version };
}

/** Stores the account's answer, with the time it was given. */
export async function writeAssistantDataConsent(
  db: D1Database | undefined,
  userId: UserId,
  request: UpdateAssistantDataConsentRequest,
  now = Date.now()
): Promise<AssistantDataConsentRecord> {
  if (!db || !(await isAssistantDataConsentStorageReady(db))) {
    throw new HttpError(
      503,
      'The built-in AI’s opt-in cannot be saved on this deployment yet.'
    );
  }
  await db
    .prepare(
      `INSERT INTO ai_data_consents (user_id, consent, copy_version, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         consent = excluded.consent,
         copy_version = excluded.copy_version,
         updated_at = excluded.updated_at`
    )
    // Stored against the current copy, which an allowed answer must have
    // named and a decline needs no newer wording for.
    .bind(userId, request.consent, BUILT_IN_ASSISTANT_CONSENT_VERSION, now)
    .run();
  return {
    consent: request.consent,
    version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
    updatedAt: now
  };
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
