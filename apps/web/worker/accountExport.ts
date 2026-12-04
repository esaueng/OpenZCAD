import {
  createPersistenceService,
  projectCollaborationRollout,
  isShareLinkLabelReady,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import {
  ProjectNotFoundError,
  type PersistenceService
} from '@openzcad/persistence';
import type { AuthSession } from '@openzcad/shared';
import { isConsentVersionReady } from './glimpseCensus';
import { isSealedSettingsStorageReady } from './settings';
import { DEVICE_LAST_USED_EXPORT_SQL } from './e2eeDeviceLastUsed';
import { HttpError } from './validation';

export const MAX_ACCOUNT_EXPORT_BYTES = 8 * 1024 * 1024;
const MAX_ACCOUNT_EXPORT_ROWS = 4096;
const EXPORT_ORDER: Record<string, string> = {
  ai_data_consents: 'user_id',
  glimpse_account_consent: 'user_id',
  e2ee_contact_entries: 'generation, sequence'
};

/** Explicit projections keep credentials, token hashes and other users' data
 * out of the export. Project contents travel through the existing authorized
 * readers, and encrypted contents are opened only in the browser.
 */
export async function exportAccountData(
  session: AuthSession,
  env: CloudflareEnv,
  persistence: Pick<
    PersistenceService,
    'requireProjectRead'
  > = createPersistenceService({
    ...env,
    PROJECT_SHARING_ENABLED: String(
      projectCollaborationRollout(env, session.email).sharingEnabled
    )
  })
): Promise<Response> {
  const headers = {
    'content-type': 'application/json',
    'cache-control': 'private, no-store',
    vary: 'Cookie, Authorization'
  };
  if (!env.DB)
    return new Response(JSON.stringify({ profile: session, records: {} }), {
      headers
    });
  const db = env.DB;
  const tables = new Set(
    (
      await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string }>()
    ).results?.map((row) => row.name) ?? []
  );
  const owned = 'SELECT id FROM projects WHERE user_id = ?';
  const shareLinkLabel = (await isShareLinkLabelReady(db)) ? 'label, ' : '';
  // Exported as stored: an encrypted library's settings stay sealed here and
  // open only in the browser (ADR-024 amendment 2026-11-14).
  const sealedSettings = (await isSealedSettingsStorageReady(db))
    ? ', sealed_settings'
    : '';
  const queries: [string, string, unknown[]][] = [
    [
      'users',
      'SELECT id, email, created_at FROM users WHERE id = ?',
      [session.userId]
    ],
    [
      'user_settings',
      `SELECT settings_json, revision, updated_at${sealedSettings} FROM user_settings WHERE user_id = ?`,
      [session.userId]
    ],
    [
      'library_folder_sets',
      'SELECT format, revision, record, updated_at FROM library_folder_sets WHERE user_id = ?',
      [session.userId]
    ],
    [
      // Sealed in the browser (ADR-024 amendment 2026-11-22): exported as
      // stored, opaque here.
      'e2ee_share_link_names',
      'SELECT revision, sequence, record, updated_at FROM e2ee_share_link_names WHERE user_id = ?',
      [session.userId]
    ],
    [
      // Sealed in the browser (ADR-024 amendment 2026-11-25): as stored.
      'e2ee_invitation_tombstones',
      'SELECT revision, sequence, record, updated_at FROM e2ee_invitation_tombstones WHERE user_id = ?',
      [session.userId]
    ],
    [
      // The day each current device last used its keys (migration 0069).
      'e2ee_device_last_used',
      DEVICE_LAST_USED_EXPORT_SQL,
      [session.userId, session.userId, session.userId, session.userId]
    ],
    [
      // Assistant credits used per month (migration 0070).
      'ai_credit_usage',
      'SELECT period, credits_used, capped_refunds FROM ai_credit_usage WHERE user_id = ?',
      [session.userId]
    ],
    [
      // The built-in assistant's opt-in, when it was given, and how many
      // answers it has had (0071).
      'ai_data_consents',
      'SELECT consent, copy_version, updated_at, revision FROM ai_data_consents WHERE user_id = ?',
      [session.userId]
    ],
    [
      'user_ai_credentials',
      'SELECT token_hint, updated_at, last_validated_at FROM user_ai_credentials WHERE user_id = ?',
      [session.userId]
    ],
    [
      'auth_sessions',
      'SELECT created_at, expires_at FROM auth_sessions WHERE user_id = ?',
      [session.userId]
    ],
    [
      'desktop_refresh_tokens',
      'SELECT client_id, created_at, expires_at, rotated_at, revoked_at FROM desktop_refresh_tokens WHERE user_id = ?',
      [session.userId]
    ],
    [
      'desktop_access_tokens',
      'SELECT client_id, created_at, expires_at, revoked_at FROM desktop_access_tokens WHERE user_id = ?',
      [session.userId]
    ],
    [
      'glimpse_account_consent',
      `SELECT expires_at${(await isConsentVersionReady(db)) ? ', version' : ''} FROM glimpse_account_consent WHERE user_id = ?`,
      [session.userId]
    ],
    [
      'project_members',
      `SELECT project_id, user_id, role, added_by_user_id, created_at, updated_at FROM project_members WHERE user_id = ? OR project_id IN (${owned})`,
      [session.userId, session.userId]
    ],
    [
      'project_invitations',
      `SELECT id, project_id, email, role, invited_by_user_id, accepted_by_user_id, created_at, expires_at, accepted_at, revoked_at FROM project_invitations WHERE invited_by_user_id = ? OR accepted_by_user_id = ? OR email = ? OR project_id IN (${owned})`,
      [
        session.userId,
        session.userId,
        session.email?.toLowerCase() ?? '',
        session.userId
      ]
    ],
    [
      'project_share_links',
      `SELECT id, project_id, mode, ${shareLinkLabel}created_by_user_id, created_at, revoked_at FROM project_share_links WHERE project_id IN (${owned})`,
      [session.userId]
    ],
    [
      'project_access_events',
      `SELECT id, project_id, actor_user_id, subject_user_id, event_type, previous_role, next_role, created_at FROM project_access_events WHERE actor_user_id = ? OR subject_user_id = ? OR project_id IN (${owned})`,
      [session.userId, session.userId, session.userId]
    ],
    [
      'project_workspace_sessions',
      'SELECT project_id, record_json, updated_at FROM project_workspace_sessions WHERE user_id = ?',
      [session.userId]
    ],
    [
      'project_measurements',
      `SELECT project_id, payload_json, revision, updated_at FROM project_measurements WHERE project_id IN (${owned}) OR project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)`,
      [session.userId, session.userId]
    ],
    [
      'e2ee_contact_entries',
      'SELECT generation, sequence, entry, signature, entry_hash, created_at FROM e2ee_contact_entries WHERE user_id = ?',
      [session.userId]
    ]
  ];
  const encoder = new TextEncoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;
  let rowCount = 0;
  const tooLarge = () =>
    new HttpError(413, 'The account export exceeds its size limit.');
  const append = (text: string) => {
    const chunk = encoder.encode(text);
    totalBytes += chunk.byteLength;
    if (totalBytes > MAX_ACCOUNT_EXPORT_BYTES) throw tooLarge();
    chunks.push(chunk);
  };
  append(`{"profile":${JSON.stringify(session)},"records":{`);
  let firstTable = true;
  // Build the response in bounded, encoded pieces so we can return a 413
  // before sending headers. In particular, large measurements never
  // accumulate in a second object tree that must then be stringified.
  for (const [table, sql, bindings] of queries) {
    if (!tables.has(table)) continue;
    append(`${firstTable ? '' : ','}${JSON.stringify(table)}:[`);
    firstTable = false;
    let firstRow = true;
    const pageSize =
      table === 'project_measurements'
        ? 4
        : table === 'project_workspace_sessions' ||
            table === 'e2ee_contact_entries'
          ? 16
          : 64;
    for (let offset = 0; ; offset += pageSize) {
      const { results } = await db
        .prepare(
          `${sql} ORDER BY ${EXPORT_ORDER[table] ?? 'rowid'} LIMIT ? OFFSET ?`
        )
        .bind(...bindings, pageSize, offset)
        .all();
      for (const row of results ?? []) {
        if (++rowCount > MAX_ACCOUNT_EXPORT_ROWS) throw tooLarge();
        if (table === 'project_measurements') {
          if (typeof row.project_id !== 'string')
            throw new Error('Invalid measurement project ID.');
          try {
            await persistence.requireProjectRead(
              session.userId,
              row.project_id
            );
          } catch (error) {
            if (error instanceof ProjectNotFoundError) continue;
            throw error;
          }
        }
        append(`${firstRow ? '' : ','}${JSON.stringify(row)}`);
        firstRow = false;
      }
      if (!results || results.length < pageSize) break;
    }
    append(']');
  }
  append('}}');
  return new Response(new Blob(chunks), { headers });
}
