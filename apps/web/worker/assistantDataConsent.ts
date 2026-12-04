/**
 * The account's answer to the built-in assistant's one-time opt-in, as its
 * own record (migration 0071), outside the synced settings document.
 *
 * Only the explicit answer writes it: the panel's "Use AI" / "Don't use AI"
 * card or the Settings › AI Assistant toggle, through
 *   GET /api/settings/assistant-data-consent   the account's answer
 *   PUT /api/settings/assistant-data-consent
 *       {consent: 'allowed', version, accountId, expectedRevision, ticket}
 *       {consent: 'declined', version, accountId, ticket?}
 * A whole-settings save never touches it, so a stale device's resubmit, a
 * client from before the opt-in, or the device-to-account upload when
 * another account signs in cannot give, restore or carry permission. The
 * proposal route reads only this record.
 *
 * Every write names the account its choice was shown to: one for another
 * account than the session's is refused, so a stale tab cannot answer for
 * whoever signed in since.
 *
 * "Don't use AI" always applies over an answer the account holds, at once
 * (review round 5): it needs no ticket and no revision, and any live
 * session or desktop token of the account may write it. One batch stores
 * the decline, bumps the revision and deletes every outstanding ticket of
 * the account, so a "Use AI" still on its way, from this tab or any other,
 * writes nothing after it. It fails only when the credential has ended,
 * the account is erased or being erased (so a write after deletion
 * recreates nothing), or on a network or server error. A decline creates
 * a record the account does not have only with the one-time ticket its
 * own credential read (review round 6): one replayed after erasure and a
 * later sign-in writes nothing and leaves the account unanswered.
 *
 * "Use AI" is taken only against the revision it was based on
 * (compare-and-set), so an older "Use AI" never overwrites a later "Don't
 * use AI", and only with the one-time ticket the read returned (migration
 * 0071's ai_data_consent_tickets). The Worker keeps only its hash, bound
 * to the session or desktop token that read it, the account and the
 * revision read, for ten minutes by the database's clock. One batch
 * checks, in its write statement, that the ticket is unused, unexpired and
 * bound to exactly this request's credential, account and revision and
 * that the credential is still live, and uses the ticket up. So a body
 * replayed under another credential (a native host's automatic retry
 * after a 401, through a refreshed token or a sign-in after erasure), a
 * reused ticket or one for an older revision writes nothing: the client
 * reads again and the account chooses again. Every expiry is compared
 * with the database's own clock inside the statement.
 */
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import {
  ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE,
  ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_CODE,
  ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS,
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  currentAssistantDataConsent,
  type AssistantDataConsentRecord,
  type AssistantDataConsentTicketedRecord,
  type UpdateAssistantDataConsentRequest,
  type UserId
} from '@openzcad/shared';
import { assertAccountNotErasing } from './accountDeletion';
import { liveCredentialSql } from './e2eeWriteAuthorization';
import {
  sha256,
  type IosAppAttestPolicy,
  type SessionWriteCredential
} from './sessionCredentials';
import { HttpError } from './validation';

export const ASSISTANT_DATA_CONSENT_ROUTE =
  '/api/settings/assistant-data-consent';

/** Whether migration 0071's tables are installed. */
export const isAssistantDataConsentStorageReady = cachedSchemaProbe(
  `SELECT
     (SELECT COUNT(*) FROM pragma_table_info('ai_data_consents')
      WHERE name IN ('user_id', 'consent', 'copy_version', 'updated_at', 'revision'))
   + (SELECT COUNT(*) FROM pragma_table_info('ai_data_consent_tickets')
      WHERE name IN ('ticket_hash', 'user_id', 'credential_table',
                     'credential_hash', 'revision', 'expires_at'))
   AS columns`,
  (row) => Number(row?.columns ?? 0) === 11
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
  const row = await assistantDataConsentRead(db, userId).first<ConsentRow>();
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

function assistantDataConsentRead(db: D1Database, userId: UserId) {
  return db
    .prepare(
      `SELECT consent, copy_version, updated_at, revision FROM ai_data_consents
     WHERE user_id = ?`
    )
    .bind(userId);
}

/** Primary-database check, in the same snapshot as the project check. */
export async function readAssistantDispatchConsent(
  db: D1Database,
  userId: UserId,
  projectConsent: D1PreparedStatement | undefined
) {
  const [account, project] = await db.batch([
    assistantDataConsentRead(db, userId),
    ...(projectConsent ? [projectConsent] : [])
  ]);
  const row = account?.results?.[0] as ConsentRow | undefined;
  return {
    allowedRevision:
      row?.consent === 'allowed' &&
      Number(row.copy_version) === BUILT_IN_ASSISTANT_CONSENT_VERSION
        ? Number(row.revision)
        : undefined,
    project: project?.results?.[0]
  };
}

export function parseAssistantDataConsentRequest(
  body: unknown
): UpdateAssistantDataConsentRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'The answer must be a JSON object.');
  }
  const { consent, version, accountId, expectedRevision, ticket } =
    body as Record<string, unknown>;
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
  // Saying no needs no revision, and honours whatever copy it answered.
  // A well-formed ticket is kept: only with this credential's own ticket
  // may a decline create a record the account never had. Anything else of
  // either is ignored.
  if (consent === 'declined') {
    return typeof ticket === 'string' && TICKET_PATTERN.test(ticket)
      ? { consent, version, accountId, ticket }
      : { consent, version, accountId };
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
  if (typeof ticket !== 'string' || !TICKET_PATTERN.test(ticket)) {
    throw new HttpError(
      400,
      '"ticket" must be the one-time ticket the read of the answer returned.'
    );
  }
  // Permission is given only to the copy this Worker shows.
  if (version !== BUILT_IN_ASSISTANT_CONSENT_VERSION) {
    throw new HttpError(
      409,
      'The built-in AI’s opt-in has changed. Reload OpenZCAD and choose again.'
    );
  }
  return { consent, version, accountId, expectedRevision, ticket };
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

/** 32 random bytes, unpadded base64url. */
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Tickets kept per account beyond which the oldest are dropped. */
const TICKETS_KEPT = 16;

/** What a ticket is bound to besides its account and revision. */
interface TicketBinding {
  table: 'auth_sessions' | 'desktop_access_tokens' | 'development';
  hash: string;
}

function ticketBinding(
  credential: SessionWriteCredential | null
): TicketBinding {
  return credential
    ? { table: credential.table, hash: credential.tokenHash }
    : { table: 'development', hash: 'development' };
}

/**
 * The predicate that the authenticating credential is still live, by the
 * database's clock. Development authentication has no session row and
 * falls back to the account's users row.
 */
function liveSql(
  credential: SessionWriteCredential | null,
  userId: UserId,
  iosPolicy: IosAppAttestPolicy | null
) {
  return credential
    ? liveCredentialSql(credential, userId, iosPolicy)
    : {
        sql: `NOT EXISTS (SELECT 1 FROM account_erasure_requests WHERE user_id = ?)
          AND EXISTS (SELECT 1 FROM users WHERE id = ?)`,
        binds: [userId, userId]
      };
}

function newTicket(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Issues a one-time ticket for answering `revision`, bound to the
 * credential the request was authenticated with. Its expiry is the
 * database's clock plus ten minutes. Null when nothing was issued: the
 * credential ended meanwhile, so no answer could be taken with it anyway.
 * Expired tickets of the account are dropped, and only the newest few
 * kept, so reads cannot pile them up.
 */
export async function issueAssistantDataConsentTicket(
  db: D1Database,
  userId: UserId,
  credential: SessionWriteCredential | null,
  iosPolicy: IosAppAttestPolicy | null,
  revision: number
): Promise<string | null> {
  const ticket = newTicket();
  const binding = ticketBinding(credential);
  const live = liveSql(credential, userId, iosPolicy);
  const [, inserted] = await db.batch([
    db
      .prepare(
        `DELETE FROM ai_data_consent_tickets
         WHERE user_id = ? AND expires_at <= unixepoch()`
      )
      .bind(userId),
    db
      .prepare(
        `INSERT INTO ai_data_consent_tickets
           (ticket_hash, user_id, credential_table, credential_hash, revision, expires_at)
         SELECT ?, ?, ?, ?, ?, unixepoch() + ?
         WHERE ${live.sql}`
      )
      .bind(
        await sha256(ticket),
        userId,
        binding.table,
        binding.hash,
        revision,
        ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS,
        ...live.binds
      ),
    db
      .prepare(
        `DELETE FROM ai_data_consent_tickets
         WHERE user_id = ? AND rowid NOT IN (
           SELECT rowid FROM ai_data_consent_tickets WHERE user_id = ?
           ORDER BY rowid DESC LIMIT ?
         )`
      )
      .bind(userId, userId, TICKETS_KEPT)
  ]);
  return Number(inserted?.meta?.changes ?? 0) === 1 ? ticket : null;
}

/**
 * The account's answer with a fresh one-time ticket for answering it, as
 * the read returns it. Without the tables (before migration 0071, or
 * without D1) the record reads as unasked and carries no ticket: nothing
 * could be stored.
 */
export async function readAssistantDataConsentWithTicket(
  db: D1Database | undefined,
  userId: UserId,
  credential: SessionWriteCredential | null,
  iosPolicy: IosAppAttestPolicy | null
): Promise<AssistantDataConsentTicketedRecord> {
  const record = await readAssistantDataConsent(db, userId);
  if (!db || !(await isAssistantDataConsentStorageReady(db))) return record;
  const ticket = await issueAssistantDataConsentTicket(
    db,
    userId,
    credential,
    iosPolicy,
    record.revision
  );
  return ticket ? { ...record, ticket } : record;
}

export type AssistantDataConsentWrite =
  | { ok: true; record: AssistantDataConsentTicketedRecord }
  /** A later answer holds the record: it, with a fresh ticket. */
  | {
      ok: false;
      reason: 'conflict';
      current: AssistantDataConsentTicketedRecord;
    }
  /** The ticket was not one to take: the client reads again. */
  | { ok: false; reason: 'ticket' };

/**
 * The 409 for an answer based on a revision the record no longer holds:
 * the record the account holds, with a fresh ticket for answering it.
 */
export function assistantDataConsentConflict(
  current: AssistantDataConsentTicketedRecord
): Response {
  const { ticket, ...record } = current;
  return Response.json(
    {
      error:
        'Your answer changed in another tab or on another device. Check it and choose again.',
      code: ASSISTANT_DATA_CONSENT_CONFLICT_CODE,
      current: record,
      ...(ticket ? { ticket } : {})
    },
    { status: 409, headers: { 'cache-control': 'no-store' } }
  );
}

/**
 * The 409 for an answer whose ticket the Worker will not take. It carries
 * no record and no ticket: the client reads again, and the account
 * chooses again.
 */
export function assistantDataConsentTicketRefused(): Response {
  return Response.json(
    {
      error:
        'This answer can’t be saved any more. Check your answer and choose again.',
      code: ASSISTANT_DATA_CONSENT_TICKET_CODE
    },
    { status: 409, headers: { 'cache-control': 'no-store' } }
  );
}

interface WriteProbe {
  ticket_ok: number;
  live: number;
}

/**
 * Stores the account's answer, with the time it was given. A "Don't use
 * AI" always applies ({@link writeAssistantDataDecline}). A "Use AI" is
 * stored only if, in one transaction: the presented ticket is unused, unexpired by the database's
 * clock and was issued to this credential, this account and the revision
 * the answer names; the record still holds that revision; and the
 * credential that authenticated the request is still live. The same batch
 * uses the ticket up, whatever the outcome. Otherwise nothing is written:
 * an erasure under way is refused, an account deleted since the request
 * was authenticated is a 410, a session that ended since (erased, signed
 * out, revoked or expired) is a 401, a ticket the Worker will not take is
 * `reason: 'ticket'`, and a later answer is `reason: 'conflict'` with the
 * record the account holds and a fresh ticket.
 *
 * `credential` is the browser session or desktop token the request was
 * authenticated with; null only under development authentication, which
 * has no session row and falls back to the account's users row.
 */
export async function writeAssistantDataConsent(
  db: D1Database | undefined,
  userId: UserId,
  credential: SessionWriteCredential | null,
  iosPolicy: IosAppAttestPolicy | null,
  request: UpdateAssistantDataConsentRequest,
  now = Date.now()
): Promise<AssistantDataConsentWrite> {
  if (!db || !(await isAssistantDataConsentStorageReady(db))) {
    throw new HttpError(
      503,
      'The built-in AI’s opt-in cannot be saved on this deployment yet.'
    );
  }
  if (request.consent === 'declined') {
    return writeAssistantDataDecline(
      db,
      userId,
      credential,
      iosPolicy,
      request.ticket,
      now
    );
  }
  const revision = request.expectedRevision + 1;
  const ticketHash = await sha256(request.ticket);
  const binding = ticketBinding(credential);
  // The presented ticket, bound to everything this request is: its own
  // credential, account and the revision the answer names, unexpired by
  // the database's clock.
  const ticket = {
    sql: `EXISTS (SELECT 1 FROM ai_data_consent_tickets
      WHERE ticket_hash = ? AND user_id = ? AND credential_table = ?
        AND credential_hash = ? AND revision = ? AND expires_at > unixepoch())`,
    binds: [
      ticketHash,
      userId,
      binding.table,
      binding.hash,
      request.expectedRevision
    ]
  };
  // Bound to what erasure destroys and a later sign-in cannot recreate:
  // the authenticating session's own row. Profile deletion keeps the users
  // row, and full deletion's users row comes back with the same id when
  // the email signs in again, so neither is enough on its own.
  const live = liveSql(credential, userId, iosPolicy);
  // One transaction: why nothing was written is read from the same state
  // the write saw, before the ticket is used up. Stored against the
  // current copy, which the answer must have named.
  const [probe, write] = await db.batch([
    db
      .prepare(`SELECT ${ticket.sql} AS ticket_ok, ${live.sql} AS live`)
      .bind(...ticket.binds, ...live.binds),
    request.expectedRevision === 0
      ? db
          .prepare(
            `INSERT INTO ai_data_consents
               (user_id, consent, copy_version, updated_at, revision)
             SELECT ?, ?, ?, ?, 1
             WHERE ${ticket.sql} AND ${live.sql}
             ON CONFLICT (user_id) DO NOTHING`
          )
          .bind(
            userId,
            request.consent,
            BUILT_IN_ASSISTANT_CONSENT_VERSION,
            now,
            ...ticket.binds,
            ...live.binds
          )
      : db
          .prepare(
            `UPDATE ai_data_consents
             SET consent = ?, copy_version = ?, updated_at = ?, revision = ?
             WHERE user_id = ? AND revision = ? AND ${ticket.sql} AND ${live.sql}`
          )
          .bind(
            request.consent,
            BUILT_IN_ASSISTANT_CONSENT_VERSION,
            now,
            revision,
            userId,
            request.expectedRevision,
            ...ticket.binds,
            ...live.binds
          ),
    // Used up, whether or not the write applied: a ticket is taken once.
    db
      .prepare('DELETE FROM ai_data_consent_tickets WHERE ticket_hash = ?')
      .bind(ticketHash)
  ]);
  if (Number(write?.meta?.changes ?? 0) === 1) {
    const record = {
      consent: request.consent,
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      updatedAt: now,
      revision
    } as const;
    // The next answer's ticket. The answer is stored either way; without
    // one the client reads again before it takes another.
    const next = await issueAssistantDataConsentTicket(
      db,
      userId,
      credential,
      iosPolicy,
      revision
    ).catch(() => null);
    return { ok: true, record: next ? { ...record, ticket: next } : record };
  }
  const seen = (probe?.results?.[0] ?? null) as WriteProbe | null;
  // Nothing was written. Say why, most final first: an erasure under way,
  // the account gone, the session ended, a ticket not to take, or a later
  // answer.
  await assertAccountAndCredentialLive(
    db,
    userId,
    credential,
    Number(seen?.live ?? 0) === 1
  );
  if (Number(seen?.ticket_ok ?? 0) !== 1)
    return { ok: false, reason: 'ticket' };
  return {
    ok: false,
    reason: 'conflict',
    current: await readAssistantDataConsentWithTicket(
      db,
      userId,
      credential,
      iosPolicy
    )
  };
}

/**
 * Why a write that stored nothing stored nothing, most final first: an
 * erasure under way, the account gone, or the session ended. Returns when
 * none of them holds.
 */
async function assertAccountAndCredentialLive(
  db: D1Database,
  userId: UserId,
  credential: SessionWriteCredential | null,
  live: boolean
): Promise<void> {
  await assertAccountNotErasing(db, userId);
  const exists = await db
    .prepare('SELECT 1 AS present FROM users WHERE id = ?')
    .bind(userId)
    .first<{ present: number }>();
  if (!exists) {
    throw new HttpError(410, 'This account no longer exists.');
  }
  if (credential && !live) {
    throw new HttpError(401, 'Your session ended. Sign in again.');
  }
}

/**
 * "Don't use AI", applied whatever answer the record holds: in one
 * transaction, while the credential that authenticated the request is
 * still live (and so the account exists and is not being erased), it
 * stores the decline against the current copy, bumps the revision, and
 * deletes every outstanding ticket of the account, whether or not the
 * credential is still live, so no "Use AI" read before it can be taken
 * after it. The response is read from that same batch. No revision is
 * asked for: a decline can fail only for an ended session (401), an
 * account erased (410) or being erased, or a network or server error,
 * never because another tab or device answered in between. The result
 * carries a fresh ticket for the next answer.
 *
 * Only an existing record is updated without a ticket (review round 6).
 * A decline creates the record only with the one-time ticket this very
 * credential read for the never-answered account (revision 0): a body
 * replayed under another credential (a native host's resend after a 401,
 * through a sign-in after profile or full erasure) or one with no ticket
 * stores nothing there, issues no ticket and returns the unanswered
 * record, so an erased record is never recreated. It still invalidates the
 * account's outstanding tickets, so no "Use AI" read before it lands after
 * it. The account then stays unanswered, which blocks built-in AI as a
 * decline would, and is asked again.
 */
async function writeAssistantDataDecline(
  db: D1Database,
  userId: UserId,
  credential: SessionWriteCredential | null,
  iosPolicy: IosAppAttestPolicy | null,
  presentedTicket: string | undefined,
  now: number
): Promise<AssistantDataConsentWrite> {
  const live = liveSql(credential, userId, iosPolicy);
  const binding = ticketBinding(credential);
  // The record exists, or this credential's own ticket for the
  // never-answered account is presented, unused and unexpired.
  const mayWrite = presentedTicket
    ? {
        sql: `(EXISTS (SELECT 1 FROM ai_data_consents WHERE user_id = ?)
          OR EXISTS (SELECT 1 FROM ai_data_consent_tickets
            WHERE ticket_hash = ? AND user_id = ? AND credential_table = ?
              AND credential_hash = ? AND revision = 0
              AND expires_at > unixepoch()))`,
        binds: [
          userId,
          await sha256(presentedTicket),
          userId,
          binding.table,
          binding.hash
        ]
      }
    : {
        sql: 'EXISTS (SELECT 1 FROM ai_data_consents WHERE user_id = ?)',
        binds: [userId]
      };
  const [write, , stored, probe] = await db.batch([
    // The WHERE also settles SQLite's INSERT … SELECT … ON CONFLICT parse.
    db
      .prepare(
        `INSERT INTO ai_data_consents
           (user_id, consent, copy_version, updated_at, revision)
         SELECT ?, 'declined', ?, ?, 1
         WHERE ${live.sql} AND ${mayWrite.sql}
         ON CONFLICT (user_id) DO UPDATE SET
           consent = 'declined',
           copy_version = excluded.copy_version,
           updated_at = excluded.updated_at,
           revision = ai_data_consents.revision + 1`
      )
      .bind(
        userId,
        BUILT_IN_ASSISTANT_CONSENT_VERSION,
        now,
        ...live.binds,
        ...mayWrite.binds
      ),
    // Every ticket an earlier read issued, to any session or device: a
    // "Use AI" based on one is refused from now on, even where this
    // decline found no record to store over, so a "Use AI" stalled before
    // its write never lands after it. Unconditional for the authenticated
    // account (review round 7): dropping tickets only ever refuses an
    // allow, so it is not held to the credential still being live, which
    // can end mid-batch by the database's clock.
    db
      .prepare('DELETE FROM ai_data_consent_tickets WHERE user_id = ?')
      .bind(userId),
    db
      .prepare('SELECT revision FROM ai_data_consents WHERE user_id = ?')
      .bind(userId),
    // Why nothing was written, read last: liveness only ends, so a
    // credential the write found ended is ended here too, and one this
    // finds live was live when the write ran.
    db.prepare(`SELECT ${live.sql} AS live`).bind(...live.binds)
  ]);
  const row = (stored?.results?.[0] ?? null) as { revision: number } | null;
  if (Number(write?.meta?.changes ?? 0) !== 1 || !row) {
    const seen = (probe?.results?.[0] ?? null) as { live: number } | null;
    await assertAccountAndCredentialLive(
      db,
      userId,
      credential,
      Number(seen?.live ?? 0) === 1
    );
    // Live, and no record to update: nothing is written and no ticket
    // issued. The account is unanswered, so built-in AI stays blocked.
    if (!row) return { ok: true, record: UNASKED };
    throw new HttpError(503, 'Couldn’t save “Don’t use AI”. Try again.');
  }
  const record = {
    consent: 'declined',
    version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
    updatedAt: now,
    revision: Number(row.revision)
  } as const;
  // The next answer's ticket. The decline is stored either way; without
  // one the client reads again before it takes a "Use AI".
  const next = await issueAssistantDataConsentTicket(
    db,
    userId,
    credential,
    iosPolicy,
    record.revision
  ).catch(() => null);
  return { ok: true, record: next ? { ...record, ticket: next } : record };
}

/** Profile data: erased with the profile, when the table exists. */
export async function assistantDataConsentErasureStatements(
  db: D1Database,
  userId: UserId
): Promise<D1PreparedStatement[]> {
  if (!(await isAssistantDataConsentStorageReady(db))) return [];
  return [
    db.prepare('DELETE FROM ai_data_consents WHERE user_id = ?').bind(userId),
    // Its one-time tickets go too, whichever credential they were bound to.
    db
      .prepare('DELETE FROM ai_data_consent_tickets WHERE user_id = ?')
      .bind(userId)
  ];
}
