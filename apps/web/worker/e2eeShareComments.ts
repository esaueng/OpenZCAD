import { jsonArrayResponse } from './jsonArrayResponse';
/**
 * L08 commenter links on end-to-end encrypted projects (plan decisions 2 and
 * 3a, migration 0061).
 *
 * - The owner lets one link's visitors comment with an owner-signed comment
 *   grant (`PUT …/share-links/:shareId/comment-grant`), kept beside the link.
 *   It is not a link-grant mode: the grant set travels inside the encrypted
 *   document, and an older build refuses a document whose grants carry a
 *   mode it does not know. Older builds never ask for this record.
 * - A visitor of a link with a grant reads and writes its comments through
 *   the token (`GET/POST /api/e2ee/share/:token/comments`). Each comment is
 *   an unsigned `share-comment` envelope whose key is wrapped under the
 *   link's share key, so the server stores ciphertext only.
 * - Members read every link's comments with the grants that admit them
 *   (`GET /api/e2ee/projects/:id/share-comments`), and the owner hides one
 *   by deleting it (`DELETE …/share-comments/:commentId`).
 */
import { readBoundedRequestText } from './requestBody';
import {
  MAX_SHARE_COMMENT_GRANT_BYTES,
  decodeShareCommentGrant,
  fromBase64Url,
  parseEnvelope,
  publicKeyHash,
  toBase64Url,
  verifyShareCommentGrant
} from '@openzcad/crypto';
import { projectSharingPreferenceEnabledSql } from '@openzcad/cloudflare-adapters';
import {
  MAX_E2EE_LINK_COMMENTS,
  type E2eeShareCommentRecord,
  type E2eeSignedStatement
} from '@openzcad/shared';
import {
  PROJECT_FENCE,
  RouteError,
  bytesField,
  deviceListMoved,
  deviceListUnchanged,
  executionAuthorization,
  idField,
  invalid,
  json,
  record,
  refuse,
  refuseDeviceListMoved,
  requireCertifiedSigner,
  requireEncryptedProjectAccess,
  requireOwnedEncryptedProject,
  type Authorization
} from './e2eeProjects';

/** One visitor comment: a 64 KiB body at most, plus the envelope framing. */
const MAX_SHARE_COMMENT_ENVELOPE_BYTES = 66 * 1024;
const SHARE_COMMENT_PAGE_ROWS = 8;
const MAX_LINK_COMMENT_BYTES = 2 * 1024 * 1024;
const MAX_PROJECT_LINK_COMMENT_BYTES = 8 * 1024 * 1024;
const MAX_LEGACY_LINK_COMMENT_BYTES = 8 * 1024 * 1024;
const MAX_LEGACY_PROJECT_LINK_COMMENT_BYTES = 48 * 1024 * 1024;
// The envelope and wrap are base64url. Reserve space for the ids and framing.
const COMMENT_BYTES =
  'length(CAST(envelope AS BLOB)) + length(wrapped_version_key) + 512';
const WRAP_BYTES = 41;
const SIGNATURE_BYTES = 65;
const MAX_REQUEST_CHARS = 100_000;

const MEMBER_ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/share-comments(?:\/([^/]+))?$/;
const VISITOR_ROUTE = /^\/api\/e2ee\/share\/([^/]+)\/comments$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Members' and the owner's share-comment routes. */
export function isE2eeShareCommentsPath(pathname: string): boolean {
  return MEMBER_ROUTE.test(pathname);
}

/** The anonymous visitor comment route. */
export function isEncryptedLinkCommentsPath(pathname: string): boolean {
  return VISITOR_ROUTE.test(pathname);
}

/** Migration 0061 is applied. */
export async function isShareCommentStorageReady(
  db: D1Database
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM sqlite_master
       WHERE type = 'table'
         AND name IN ('e2ee_share_comments', 'e2ee_share_comment_grants')`
    )
    .first<{ n: number }>();
  return row?.n === 2;
}

function unavailable(): never {
  refuse(
    503,
    'E2EE_SHARE_COMMENTS_UNAVAILABLE',
    'Comments on encrypted share links are unavailable until the database is updated.'
  );
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await readBoundedRequestText(request, MAX_REQUEST_CHARS, () =>
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.')
  );
  try {
    return record(JSON.parse(text), 'body');
  } catch (error) {
    if (error instanceof RouteError) throw error;
    invalid('body must be JSON');
  }
}

const sessionRequired: () => never = () =>
  refuse(
    401,
    'E2EE_SESSION_REQUIRED',
    'Sign in again before changing encryption keys.'
  );

function routeResponse(error: unknown): Response {
  if (error instanceof RouteError) {
    return json(
      { error: error.message, code: error.code, ...error.extra },
      error.status
    );
  }
  throw error;
}

interface CommentRow {
  rowid: number;
  share_id: string;
  comment_id: string;
  envelope: string;
  wrapped_version_key: string;
  created_at: string;
}

const commentRecord = (
  row: Omit<CommentRow, 'rowid'>
): E2eeShareCommentRecord => ({
  shareId: row.share_id,
  commentId: row.comment_id,
  envelope: row.envelope,
  wrappedVersionKey: row.wrapped_version_key,
  createdAt: row.created_at
});

async function ensureShareCommentResponseFits(
  db: D1Database,
  projectId: string,
  limit: number,
  link?: CommenterLink
): Promise<boolean> {
  const size = await db
    .prepare(
      `SELECT live, CASE WHEN live = 1 THEN (
         SELECT COALESCE(SUM(${COMMENT_BYTES}), 0)
         FROM e2ee_share_comments WHERE project_id = ?
           ${link ? 'AND share_id = ?' : ''}
       ) ELSE 0 END AS bytes
       FROM (SELECT ${link ? COMMENTER_LINK_FENCE : '1'} AS live)`
    )
    .bind(
      projectId,
      ...(link ? [link.share_id, ...commenterLinkFenceBinds(link)] : [])
    )
    .first<{ live: number; bytes: number }>();
  if (size?.live !== 1) return false;
  if (size.bytes > limit) {
    refuse(
      413,
      'COMMENT_LIMIT',
      'These link comments exceed the maximum response size.'
    );
  }
  return true;
}

// --- The owner's comment grant ----------------------------------------------

/**
 * Stores the owner's comment grant for a live link of the owner's
 * encrypted project. The grant names that link (project, id and share-key
 * hash) and is signed by a device the owner's current device list
 * certifies; visitors and members check it again themselves. A newer
 * grant replaces the link's: the owner signs again when the device that
 * signed it was removed, since members check it against current devices.
 */
export async function putShareCommentGrant(
  request: Request,
  db: D1Database,
  authorization: Authorization,
  userId: string,
  projectId: string,
  shareId: string
): Promise<Response> {
  if (!(await isShareCommentStorageReady(db))) unavailable();
  await requireOwnedEncryptedProject(db, userId, projectId);
  const body = await readJson(request);
  const grant = record(body.grant, 'grant');
  const statement = bytesField(grant.statement, 'grant.statement', {
    max: MAX_SHARE_COMMENT_GRANT_BYTES
  });
  const signature = bytesField(grant.signature, 'grant.signature', {
    exact: SIGNATURE_BYTES
  });
  let signerKeyHash: Uint8Array;
  try {
    signerKeyHash = decodeShareCommentGrant(statement.bytes).signerKeyHash;
  } catch {
    invalid('grant is not a comment grant');
  }
  const link = await db
    .prepare(
      `SELECT share_key_hash FROM e2ee_share_links
       WHERE project_id = ? AND share_id = ? AND revoked_at IS NULL`
    )
    .bind(projectId, shareId)
    .first<{ share_key_hash: string }>();
  if (!link) {
    refuse(404, 'E2EE_SHARE_LINK_NOT_FOUND', 'This share link does not exist.');
  }
  const signer = await requireCertifiedSigner(db, userId, signerKeyHash);
  const { signingKey } = signer;
  const verified = await verifyShareCommentGrant(
    { statement: statement.bytes, signature: signature.bytes },
    {
      projectId,
      shareId,
      shareKeyHash: fromBase64Url(link.share_key_hash)
    },
    [signingKey]
  ).catch(() => null);
  if (!verified) {
    refuse(
      400,
      'E2EE_SIGNATURE_INVALID',
      'The comment grant is not this link’s, signed by one of your devices.'
    );
  }
  // Everything checked above holds again as the grant lands, as for the
  // sibling share-link writes: the session or token that admitted this
  // request, judged as the statement executes (a sign-out, revocation or
  // expiry meanwhile takes nothing), the owner's
  // live encrypted project, and the device list the signer was certified in.
  const signerList = deviceListUnchanged(userId, signer);
  const admitted = executionAuthorization(authorization);
  const stored = await db
    .prepare(
      `INSERT INTO e2ee_share_comment_grants
         (project_id, share_id, grant_statement, grant_signature, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM e2ee_share_links
                     WHERE project_id = ? AND share_id = ? AND revoked_at IS NULL)
         AND ${admitted.sql} AND ${PROJECT_FENCE}
         AND ${signerList.sql}
       ON CONFLICT (project_id, share_id) DO UPDATE SET
         grant_statement = excluded.grant_statement,
         grant_signature = excluded.grant_signature,
         created_at = excluded.created_at`
    )
    .bind(
      projectId,
      shareId,
      statement.text,
      signature.text,
      new Date().toISOString(),
      projectId,
      shareId,
      ...admitted.binds,
      projectId,
      userId,
      ...signerList.binds
    )
    .run();
  if (!stored.meta?.changes) {
    if (await deviceListMoved(db, userId, signer)) refuseDeviceListMoved();
    const live = await db
      .prepare(
        `SELECT 1 AS found FROM e2ee_share_links
         WHERE project_id = ? AND share_id = ? AND revoked_at IS NULL`
      )
      .bind(projectId, shareId)
      .first<{ found: number }>();
    if (!live) {
      refuse(
        404,
        'E2EE_SHARE_LINK_NOT_FOUND',
        'This share link does not exist.'
      );
    }
    await requireOwnedEncryptedProject(db, userId, projectId);
    sessionRequired();
  }
  return json({ ok: true });
}

// --- Members and the owner -------------------------------------------------

export async function handleE2eeShareCommentsRequest(
  request: Request,
  pathname: string,
  db: D1Database,
  userId: string,
  authorization: Authorization
): Promise<Response> {
  try {
    const match = MEMBER_ROUTE.exec(pathname);
    if (!match) refuse(404, 'NOT_FOUND', 'Not found.');
    let projectId: string;
    let commentId: string | null;
    try {
      projectId = decodeURIComponent(match[1]!);
      commentId = match[2] === undefined ? null : decodeURIComponent(match[2]);
    } catch {
      refuse(404, 'NOT_FOUND', 'Not found.');
    }
    if (!(await isShareCommentStorageReady(db))) unavailable();
    if (commentId === null && request.method === 'GET') {
      await requireEncryptedProjectAccess(db, userId, projectId, 'read');
      await ensureShareCommentResponseFits(
        db,
        projectId,
        MAX_LEGACY_PROJECT_LINK_COMMENT_BYTES
      );
      const grants = await db
        .prepare(
          `SELECT share_id, grant_statement, grant_signature
           FROM e2ee_share_comment_grants WHERE project_id = ?
           ORDER BY share_id`
        )
        .bind(projectId)
        .all<{
          share_id: string;
          grant_statement: string;
          grant_signature: string;
        }>();
      return jsonArrayResponse('comments', shareCommentRows(db, projectId), {
        maxBytes: MAX_LEGACY_PROJECT_LINK_COMMENT_BYTES + 64 * 1024,
        tail: {
          grants: (grants.results ?? []).map((row) => ({
            shareId: row.share_id,
            grant: {
              statement: row.grant_statement,
              signature: row.grant_signature
            }
          }))
        }
      });
    }
    if (commentId !== null && request.method === 'DELETE') {
      // The owner hides a visitor's comment: it is deleted.
      await requireOwnedEncryptedProject(db, userId, projectId);
      idField(commentId, 'commentId');
      // Still the owner's live project, under a session that is still
      // signed in, as the delete lands.
      const admitted = executionAuthorization(authorization);
      const deleted = await db
        .prepare(
          `DELETE FROM e2ee_share_comments
           WHERE project_id = ? AND comment_id = ?
             AND ${admitted.sql} AND ${PROJECT_FENCE}`
        )
        .bind(projectId, commentId, ...admitted.binds, projectId, userId)
        .run();
      if (!deleted.meta?.changes) {
        const remains = await db
          .prepare(
            'SELECT 1 AS found FROM e2ee_share_comments WHERE project_id = ? AND comment_id = ?'
          )
          .bind(projectId, commentId)
          .first<{ found: number }>();
        // Already gone: deleting is idempotent, as before.
        if (remains) {
          await requireOwnedEncryptedProject(db, userId, projectId);
          sessionRequired();
        }
      }
      return json({ ok: true });
    }
    refuse(404, 'NOT_FOUND', 'Not found.');
  } catch (error) {
    return routeResponse(error);
  }
}

// --- Visitors ----------------------------------------------------------------

interface CommenterLink {
  project_id: string;
  share_id: string;
  grant_statement: string;
  grant_signature: string;
  /** The owner's current identity key, which the link's owner hash names. */
  owner_identity_key: string;
}

/**
 * What keeps a commenter link (`l`, of project `p`) live, besides its
 * grant: not revoked, with a statement, on a live format-2 project, while
 * the owner's Project sharing switch is on (re-read per request, with the
 * default the snapshot route and plaintext links use) and the owner still
 * holds the share delegation that the snapshot route requires (a profile
 * deletion erases it with the owner's identity). The lookup and the insert
 * fence below share it, so a visitor's comments end with the same changes
 * that end the link's snapshot.
 */
const COMMENTER_LINK_LIVE = `l.revoked_at IS NULL AND l.authority IS NOT NULL
  AND p.storage_format = 2 AND p.status <> 'deleted'
  AND ${projectSharingPreferenceEnabledSql('p')}
  AND EXISTS (SELECT 1 FROM e2ee_share_delegations d
              WHERE d.user_id = p.user_id)`;

/** The owner's current identity key (base64url), in SQL over `p`. */
const OWNER_IDENTITY_KEY = `(SELECT i.identity_key FROM e2ee_identities i
  WHERE i.user_id = p.user_id ORDER BY i.generation DESC LIMIT 1)`;

/**
 * The commenter link is still live as a statement lands, still under the
 * owner identity checked when the request was let in. Bound with the
 * project id, the share id and that identity key.
 */
const COMMENTER_LINK_FENCE = `EXISTS (
  SELECT 1 FROM e2ee_share_links l
  JOIN projects p ON p.id = l.project_id
  JOIN e2ee_share_comment_grants g
    ON g.project_id = l.project_id AND g.share_id = l.share_id
  WHERE l.project_id = ? AND l.share_id = ?
    AND ${COMMENTER_LINK_LIVE}
    AND ${OWNER_IDENTITY_KEY} = ?)`;

const commenterLinkFenceBinds = (link: CommenterLink) =>
  [link.project_id, link.share_id, link.owner_identity_key] as const;

/**
 * The live link a token names on an encrypted project, when its owner gave
 * it a comment grant and is still the identity the link names; null for
 * every other token (an opaque 404). A new identity after a profile
 * deletion does not bring the link back: the link names the old one, as
 * its visitors' browsers check.
 */
async function commenterLink(
  db: D1Database,
  rawToken: string,
  tokenHash: (token: string) => Promise<string>
): Promise<CommenterLink | null> {
  if (!TOKEN.test(rawToken) || !(await isShareCommentStorageReady(db))) {
    return null;
  }
  const token = rawToken;
  const row = await db
    .prepare(
      `SELECT l.project_id, l.share_id, l.owner_identity_hash,
         g.grant_statement, g.grant_signature,
         ${OWNER_IDENTITY_KEY} AS owner_identity_key
       FROM e2ee_share_links l
       JOIN projects p ON p.id = l.project_id
       JOIN e2ee_share_comment_grants g
         ON g.project_id = l.project_id AND g.share_id = l.share_id
       WHERE l.token_hash = ? AND ${COMMENTER_LINK_LIVE}`
    )
    .bind(await tokenHash(token))
    .first<CommenterLink & { owner_identity_hash: string }>();
  if (!row?.owner_identity_key) return null;
  let ownerHash: string;
  try {
    ownerHash = toBase64Url(
      await publicKeyHash(fromBase64Url(row.owner_identity_key))
    );
  } catch {
    return null;
  }
  if (ownerHash !== row.owner_identity_hash) return null;
  return {
    project_id: row.project_id,
    share_id: row.share_id,
    grant_statement: row.grant_statement,
    grant_signature: row.grant_signature,
    owner_identity_key: row.owner_identity_key
  };
}

async function* shareCommentRows(
  db: D1Database,
  projectId: string
): AsyncGenerator<E2eeShareCommentRecord> {
  let cursor: CommentRow | undefined;
  while (true) {
    const { results } = await db
      .prepare(
        `SELECT rowid, share_id, comment_id, envelope, wrapped_version_key, created_at
         FROM e2ee_share_comments WHERE project_id = ?
           ${cursor ? 'AND (created_at, rowid) > (?, ?)' : ''}
         ORDER BY created_at, rowid LIMIT ${SHARE_COMMENT_PAGE_ROWS}`
      )
      .bind(projectId, ...(cursor ? [cursor.created_at, cursor.rowid] : []))
      .all<CommentRow>();
    for (const row of results ?? []) yield commentRecord(row);
    if (!results || results.length < SHARE_COMMENT_PAGE_ROWS) return;
    cursor = results.at(-1);
  }
}

/**
 * Every page reads the liveness verdict and its rows in the same statement.
 * The left join carries the verdict even for a live link with no comments.
 */
async function linkCommentPage(
  db: D1Database,
  link: CommenterLink,
  cursor?: CommentRow,
  commentId?: string
): Promise<CommentRow[] | null> {
  const { results } = await db
    .prepare(
      `SELECT live.ok AS live, c.rowid, c.share_id, c.comment_id, c.envelope,
         c.wrapped_version_key, c.created_at
       FROM (SELECT ${COMMENTER_LINK_FENCE} AS ok) live
       LEFT JOIN e2ee_share_comments c
         ON live.ok = 1 AND c.project_id = ? AND c.share_id = ?
           ${cursor ? 'AND (c.created_at, c.rowid) > (?, ?)' : ''}
           ${commentId === undefined ? '' : 'AND c.comment_id = ?'}
       ORDER BY c.created_at, c.rowid LIMIT ${SHARE_COMMENT_PAGE_ROWS}`
    )
    .bind(
      ...commenterLinkFenceBinds(link),
      link.project_id,
      link.share_id,
      ...(cursor ? [cursor.created_at, cursor.rowid] : []),
      ...(commentId === undefined ? [] : [commentId])
    )
    .all<
      { live: number } & { [K in keyof CommentRow]: CommentRow[K] | null }
    >();
  if (results?.[0]?.live !== 1) return null;
  return results.filter(
    (row): row is { live: number } & CommentRow => row.comment_id !== null
  );
}

async function* linkCommentRows(
  db: D1Database,
  link: CommenterLink,
  firstPage: CommentRow[]
): AsyncGenerator<E2eeShareCommentRecord> {
  let page = firstPage;
  while (true) {
    for (const row of page) yield commentRecord(row);
    if (page.length < SHARE_COMMENT_PAGE_ROWS) return;
    const next = await linkCommentPage(db, link, page.at(-1));
    // The HTTP status is committed. End the stream with an error rather
    // than send rows after revocation or report an incomplete list.
    if (!next) throw new Error('Share link is no longer available.');
    page = next;
  }
}

/**
 * A commenter link's visitor reads the link's comments, or adds one: an
 * unsigned `share-comment` envelope of the link's project, without files,
 * whose key wrap binds the comment id. At most
 * {@link MAX_E2EE_LINK_COMMENTS} per link.
 */
export async function handleEncryptedLinkComments(
  request: Request,
  pathname: string,
  db: D1Database | undefined,
  open: boolean,
  tokenHash: (token: string) => Promise<string>,
  writeLimits?: {
    beforeBody: () => Promise<void>;
    beforeInsert: (projectId: string, shareId: string) => Promise<void>;
  }
): Promise<Response> {
  const notFound = () => json({ error: 'Share link not found.' }, 404);
  if (!open || !db) return notFound();
  const match = VISITOR_ROUTE.exec(pathname);
  if (!match) return notFound();
  const link = await commenterLink(db, match[1] ?? '', tokenHash);
  if (!link) return notFound();
  try {
    if (request.method === 'GET') {
      if (
        !(await ensureShareCommentResponseFits(
          db,
          link.project_id,
          MAX_LEGACY_LINK_COMMENT_BYTES,
          link
        ))
      )
        return notFound();
      const firstPage = await linkCommentPage(db, link);
      if (!firstPage) return notFound();
      return jsonArrayResponse(
        'comments',
        linkCommentRows(db, link, firstPage),
        { maxBytes: MAX_LEGACY_LINK_COMMENT_BYTES }
      );
    }
    if (request.method !== 'POST') return notFound();
    await writeLimits?.beforeBody();
    const body = await readJson(request);
    const commentId = idField(body.commentId, 'commentId');
    const envelope = bytesField(body.envelope, 'envelope', {
      max: MAX_SHARE_COMMENT_ENVELOPE_BYTES
    });
    let header: ReturnType<typeof parseEnvelope>['header'];
    try {
      header = parseEnvelope(envelope.bytes).header;
    } catch {
      invalid('envelope is not an envelope');
    }
    if (
      header.class !== 'project' ||
      header.kind !== 'share-comment' ||
      header.projectId !== link.project_id ||
      header.blobIds.length > 0
    ) {
      invalid('envelope must be this project’s share comment, without files');
    }
    const wrapped = bytesField(body.wrappedVersionKey, 'wrappedVersionKey', {
      exact: WRAP_BYTES
    });
    await writeLimits?.beforeInsert(link.project_id, link.share_id);
    const bytes = envelope.text.length + wrapped.text.length + 512;
    const createdAt = new Date().toISOString();
    const inserted = await db
      .prepare(
        `INSERT INTO e2ee_share_comments
           (project_id, share_id, comment_id, envelope, wrapped_version_key,
            created_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM e2ee_share_comments
                WHERE project_id = ? AND share_id = ?) < ?
           AND (SELECT COALESCE(SUM(${COMMENT_BYTES}), 0)
                FROM e2ee_share_comments
                WHERE project_id = ? AND share_id = ?) + ? <= ?
           AND (SELECT COALESCE(SUM(${COMMENT_BYTES}), 0)
                FROM e2ee_share_comments WHERE project_id = ?) + ? <= ?
           -- Still live and granted as the insert lands.
           AND ${COMMENTER_LINK_FENCE}
         ON CONFLICT (project_id, comment_id) DO NOTHING`
      )
      .bind(
        link.project_id,
        link.share_id,
        commentId,
        envelope.text,
        wrapped.text,
        createdAt,
        link.project_id,
        link.share_id,
        MAX_E2EE_LINK_COMMENTS,
        link.project_id,
        link.share_id,
        bytes,
        MAX_LINK_COMMENT_BYTES,
        link.project_id,
        bytes,
        MAX_PROJECT_LINK_COMMENT_BYTES,
        ...commenterLinkFenceBinds(link)
      )
      .run();
    if (!inserted.meta?.changes) {
      const live = await db
        .prepare(`SELECT ${COMMENTER_LINK_FENCE} AS found`)
        .bind(...commenterLinkFenceBinds(link))
        .first<{ found: number }>();
      if (!live?.found) return notFound();
      const exists = await db
        .prepare(
          'SELECT 1 AS found FROM e2ee_share_comments WHERE project_id = ? AND comment_id = ?'
        )
        .bind(link.project_id, commentId)
        .first<{ found: number }>();
      if (exists) {
        refuse(409, 'COMMENT_EXISTS', 'That comment already exists.');
      }
      refuse(
        409,
        'COMMENT_LIMIT',
        'This project or share link has reached its comment storage limit.'
      );
    }
    const single = request.headers.get('prefer') === 'return=representation';
    const firstPage = await linkCommentPage(
      db,
      link,
      undefined,
      single ? commentId : undefined
    );
    if (!firstPage) return notFound();
    if (single) return json({ comments: firstPage.map(commentRecord) }, 201);
    return jsonArrayResponse('comments', linkCommentRows(db, link, firstPage), {
      status: 201,
      maxBytes: MAX_LINK_COMMENT_BYTES
    });
  } catch (error) {
    return routeResponse(error);
  }
}

/** The link's comment grant for the visitor's snapshot frame, if any. */
export async function linkCommentGrant(
  db: D1Database,
  projectId: string,
  shareId: string
): Promise<E2eeSignedStatement | undefined> {
  if (!(await isShareCommentStorageReady(db))) return undefined;
  const row = await db
    .prepare(
      `SELECT grant_statement, grant_signature FROM e2ee_share_comment_grants
       WHERE project_id = ? AND share_id = ?`
    )
    .bind(projectId, shareId)
    .first<{ grant_statement: string; grant_signature: string }>();
  return row
    ? { statement: row.grant_statement, signature: row.grant_signature }
    : undefined;
}

/** Drops a forgotten link's grant and comments (its tombstone stays). */
export async function forgetLinkComments(
  db: D1Database,
  projectId: string,
  shareId: string
): Promise<void> {
  if (!(await isShareCommentStorageReady(db))) return;
  await db.batch([
    db
      .prepare(
        'DELETE FROM e2ee_share_comments WHERE project_id = ? AND share_id = ?'
      )
      .bind(projectId, shareId),
    db
      .prepare(
        'DELETE FROM e2ee_share_comment_grants WHERE project_id = ? AND share_id = ?'
      )
      .bind(projectId, shareId)
  ]);
}
