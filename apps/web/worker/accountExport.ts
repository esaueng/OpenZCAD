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

const ACCOUNT_EXPORT_IDLE_MS = 60_000;
/**
 * How long one export may hold its isolate's slot in all. The idle deadline
 * restarts with every chunk, so a reader taking one just inside it would
 * otherwise keep the slot from every other account indefinitely. It starts
 * with the slot, so the reads before the stream count toward it.
 */
export const ACCOUNT_EXPORT_MAX_MS = 10 * 60_000;

// These tables are WITHOUT ROWID. The export's WHERE already fixes the
// account, so the remaining key columns uniquely order its rows.
const EXPORT_KEYS: Record<string, readonly [string, string?]> = {
  ai_data_consents: ['user_id'],
  glimpse_account_consent: ['user_id'],
  e2ee_contact_entries: ['generation', 'sequence']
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
  }),
  onFinish?: () => void
): Promise<Response> {
  const headers = {
    'content-type': 'application/json',
    'cache-control': 'private, no-store',
    vary: 'Cookie, Authorization'
  };
  if (!env.DB) {
    onFinish?.();
    return new Response(JSON.stringify({ profile: session, records: {} }), {
      headers
    });
  }
  const db = env.DB;
  const deadline = Date.now() + ACCOUNT_EXPORT_MAX_MS;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  // What the total deadline ends: the reads below, then the stream.
  let onDeadline: () => void = () => undefined;
  const lifetimeTimer = setTimeout(() => onDeadline(), ACCOUNT_EXPORT_MAX_MS);
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(idleTimer);
    clearTimeout(lifetimeTimer);
    onFinish?.();
  };
  let prepared: AccountExportPlan;
  try {
    prepared = await new Promise<AccountExportPlan>((resolve, reject) => {
      const late = () =>
        new HttpError(503, 'The account export timed out. Try again later.');
      onDeadline = () => {
        finish();
        reject(late());
      };
      // Asked after every read: one still in flight at the deadline neither
      // starts another nor opens a stream when it answers.
      const assertInTime = () => {
        if (finished || Date.now() >= deadline) throw late();
      };
      accountExportPlan(db, session, assertInTime).then(resolve, reject);
    });
  } catch (error) {
    finish();
    throw error;
  }
  const chunks = accountExportChunks(
    db,
    session,
    persistence,
    prepared.tables,
    prepared.queries
  );
  const encoder = new TextEncoder();
  const expire = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    message: string
  ) => {
    if (finished) return;
    finish();
    controller.error(new Error(message));
    // An in-flight D1 read can finish after the deadline. Stop the
    // generator without waiting to release the response and its permit.
    void chunks.return(undefined).catch(() => undefined);
  };
  const resetIdleDeadline = (
    controller: ReadableStreamDefaultController<Uint8Array>
  ) => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () =>
        expire(
          controller,
          'The account export timed out waiting for progress.'
        ),
      ACCOUNT_EXPORT_IDLE_MS
    );
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        onDeadline = () =>
          expire(controller, 'The account export timed out before it ended.');
        resetIdleDeadline(controller);
      },
      async pull(controller) {
        try {
          const chunk = await chunks.next();
          if (finished) return;
          if (!chunk.done) {
            controller.enqueue(encoder.encode(chunk.value));
            resetIdleDeadline(controller);
            return;
          }
          finish();
          controller.close();
        } catch (error) {
          if (finished) return;
          finish();
          controller.error(error);
        }
      },
      async cancel() {
        finish();
        await chunks.return(undefined);
      }
    },
    { highWaterMark: 0 }
  );
  return new Response(body, { headers });
}

/** The tables this database has, and one query per exported table. */
interface AccountExportPlan {
  tables: ReadonlySet<string>;
  queries: readonly [string, string, unknown[]][];
}

async function accountExportPlan(
  db: D1Database,
  session: AuthSession,
  /** Throws once the export is out of time. */
  assertInTime: () => void
): Promise<AccountExportPlan> {
  const tables = new Set(
    (
      await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string }>()
    ).results?.map((row) => row.name) ?? []
  );
  assertInTime();
  const owned = 'SELECT id FROM projects WHERE user_id = ?';
  const shareLinkLabel = (await isShareLinkLabelReady(db)) ? 'label, ' : '';
  assertInTime();
  // Exported as stored: an encrypted library's settings stay sealed here and
  // open only in the browser (ADR-024 amendment 2026-11-14).
  const sealedSettings = (await isSealedSettingsStorageReady(db))
    ? ', sealed_settings'
    : '';
  assertInTime();
  const consentVersion = (await isConsentVersionReady(db)) ? ', version' : '';
  assertInTime();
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
      `SELECT expires_at${consentVersion} FROM glimpse_account_consent WHERE user_id = ?`,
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
  return { tables, queries };
}

async function* accountExportChunks(
  db: D1Database,
  session: AuthSession,
  persistence: Pick<PersistenceService, 'requireProjectRead'>,
  tables: ReadonlySet<string>,
  queries: readonly [string, string, unknown[]][]
): AsyncGenerator<string, void> {
  yield `{"profile":${JSON.stringify(session)},"records":{`;
  let firstTable = true;
  // Each pull serializes one row. A single D1 page remains live while the
  // consumer drains it. The private cursor never enters the export.
  for (const [table, sql, bindings] of queries) {
    if (!tables.has(table)) continue;
    yield `${firstTable ? '' : ','}${JSON.stringify(table)}:[`;
    firstTable = false;
    let firstRow = true;
    const pageSize =
      table === 'project_measurements'
        ? 4
        : table === 'project_workspace_sessions' ||
            table === 'e2ee_contact_entries'
          ? 16
          : 64;
    const [key, tie] = EXPORT_KEYS[table] ?? ['rowid'];
    const query = sql.replace(
      /^SELECT /,
      `SELECT ${key} AS export_key, ${tie ?? 'NULL'} AS export_tie, `
    );
    let cursor: unknown[] = [];
    while (true) {
      const { results } = await db
        .prepare(
          `SELECT * FROM (${query})
           ${cursor.length ? (tie ? 'WHERE (export_key, export_tie) > (?, ?)' : 'WHERE export_key > ?') : ''}
           ORDER BY ${tie ? 'export_key, export_tie' : 'export_key'} LIMIT ?`
        )
        .bind(...bindings, ...cursor, pageSize)
        .all();
      for (const { export_key, export_tie, ...row } of results ?? []) {
        cursor = tie ? [export_key, export_tie] : [export_key];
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
        yield `${firstRow ? '' : ','}${JSON.stringify(row)}`;
        firstRow = false;
      }
      if (!results || results.length < pageSize) break;
    }
    yield ']';
  }
  yield '}}';
}
