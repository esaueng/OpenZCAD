import {
  MAX_PROJECT_COMMENTS,
  PROJECT_SHARE_LINK_TTL_SECONDS,
  normalizeProjectCommentText,
  parseProjectCommentAnchor,
  type CreateProjectCommentRequest,
  type ProjectAccessRole,
  type ProjectComment
} from '@openzcad/shared';
import {
  cachedSchemaProbe,
  isShareLinkHistoryReady,
  projectSharingPreferenceEnabledSql,
  whileNotBeingDeleted,
  type ProjectLiveAccessNeed,
  type ProjectLiveAccessPredicate
} from '@openzcad/cloudflare-adapters';
import { ProjectNotFoundError } from '@openzcad/persistence';
import {
  sessionEnded,
  sessionStillLive,
  withLiveSession,
  type SessionLiveCondition
} from './liveSession';

/**
 * L08 review comments on plaintext projects (migration 0058). Every member
 * may read and write; a thread is resolved by its author, an editor or the
 * owner, and a comment is deleted by its author or the owner. The routes
 * refuse encrypted projects before reaching here (`assertPlaintextProject`):
 * an encrypted project's comments are never stored in plaintext.
 */

export class ProjectCommentRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = 'ProjectCommentRequestError';
  }
}

export interface CommentActor {
  userId: string;
  name: string;
  /** The role the route resolved, before it read the request body. */
  role: ProjectAccessRole;
  /**
   * The same access, live (`projectLiveAccessExistsSql` for this actor and
   * project): each write carries it, so a member removed or demoted, or a
   * project whose owner switched sharing off, while the caller paced the
   * body has the write refused rather than applied on the stale role.
   */
  liveAccess(need: ProjectLiveAccessNeed): ProjectLiveAccessPredicate;
  /**
   * The session the route admitted (`admittedSession`; null under
   * development authentication): each write requires it too, so signing
   * out or deleting the profile while the body is paced stops the write,
   * and no comment is returned once it ended.
   */
  liveSession?: SessionLiveCondition | null;
}

/** Whether a write's live-access condition still holds. */
async function stillHolds(
  db: D1Database,
  condition: ProjectLiveAccessPredicate
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT ${condition.sql} AS live`)
    .bind(...condition.bindings)
    .first<{ live: number }>();
  return row?.live === 1;
}

/**
 * Why a member's write that changed nothing was refused, if it was: the
 * session ended (401), or the access it needed is gone (404, as a request
 * begun now would get). Null when both still hold.
 */
async function memberRefusal(
  db: D1Database,
  projectId: string,
  actor: CommentActor,
  access: ProjectLiveAccessPredicate
): Promise<Error | null> {
  if (!(await sessionStillLive(db, actor.liveSession))) return sessionEnded();
  if (!(await stillHolds(db, access)))
    return new ProjectNotFoundError(projectId);
  return null;
}

/**
 * Whether a member may still see what was just read: the session that
 * sent the request is live (401), the member still reads the project
 * (404), and the project is still plaintext (409, as the route answers
 * for an encrypted project). The encryption cutover flips the storage
 * format in its own batch, so a read that overlapped it returns nothing
 * the purge that follows deletes. Checked after the last read, before any
 * comment leaves, in one statement: the three answers come from one
 * snapshot, so a sign-out cannot commit between them.
 */
async function assertMemberStillReads(
  db: D1Database,
  projectId: string,
  actor: CommentActor
): Promise<void> {
  const session = actor.liveSession;
  const access = actor.liveAccess('read');
  const row = await db
    .prepare(
      `SELECT (${session ? session.sql : '1'}) AS session_live,
              ${access.sql} AS live,
              EXISTS (SELECT 1 FROM projects plaintext_project
                      WHERE plaintext_project.id = ?
                        AND COALESCE(plaintext_project.storage_format, 1) = 1)
                AS plaintext`
    )
    .bind(...(session ? session.binds : []), ...access.bindings, projectId)
    .first<{ session_live: number; live: number; plaintext: number }>();
  if (row?.session_live !== 1) throw sessionEnded();
  if (row.live !== 1) throw new ProjectNotFoundError(projectId);
  if (row.plaintext !== 1) refuseNotPlaintext(NOT_PLAINTEXT);
}

interface CommentRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  author_user_id: string | null;
  author_name: string;
  body_text: string;
  anchor_json: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by_name: string | null;
}

export const MAX_PLAINTEXT_LINK_COMMENTS = 50;
const MAX_PLAINTEXT_VISITOR_COMMENTS = 250;
const COMMENT_PAGE_ROWS = 32;

const COMMENT_COLUMNS = `id, project_id, parent_id, author_user_id, author_name,
  body_text, anchor_json, created_at, resolved_at, resolved_by_name`;

/** Whether migration 0058 has been applied where this Worker runs. */
export async function isProjectCommentStorageReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) return false;
  const row = await db
    .prepare(
      `SELECT 1 AS ready FROM sqlite_master
       WHERE type = 'table' AND name = 'project_comments'`
    )
    .first<{ ready: number }>();
  return row?.ready === 1;
}

/** Whether migration 0087's resolver account ids are installed. */
export const isCommentResolverStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS ready FROM pragma_table_info('project_comments')
   WHERE name = 'resolved_by_user_id'`,
  (row) => row?.ready === 1
);

function toComment(row: CommentRow): ProjectComment {
  return {
    commentId: row.id,
    projectId: row.project_id,
    parentId: row.parent_id,
    anchor: row.anchor_json
      ? parseProjectCommentAnchor(JSON.parse(row.anchor_json))
      : null,
    text: row.body_text,
    authorUserId: row.author_user_id,
    authorName: row.author_name,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    resolvedByName: row.resolved_by_name
  };
}

/** A display name bounded to what the table holds. */
function boundedName(name: string): string {
  const trimmed = name.trim() || 'A member';
  return trimmed.length > 200 ? `${trimmed.slice(0, 199)}…` : trimmed;
}

export function parseCreateProjectCommentRequest(
  body: unknown
): CreateProjectCommentRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new ProjectCommentRequestError(
      400,
      'Request body must be an object.'
    );
  const record = body as Record<string, unknown>;
  if (
    Object.keys(record).some(
      (key) => !['parentId', 'anchor', 'text'].includes(key)
    )
  )
    throw new ProjectCommentRequestError(400, 'Unknown comment field.');
  const text = normalizeProjectCommentText(record.text);
  if (text === null)
    throw new ProjectCommentRequestError(
      400,
      'A comment needs 1 to 2000 characters of text.'
    );
  if (record.parentId !== undefined) {
    if (
      typeof record.parentId !== 'string' ||
      record.parentId.length === 0 ||
      record.parentId.length > 80
    )
      throw new ProjectCommentRequestError(400, 'Invalid thread id.');
    if (record.anchor !== undefined)
      throw new ProjectCommentRequestError(400, 'A reply has no pin.');
    return { parentId: record.parentId, text };
  }
  const anchor = parseProjectCommentAnchor(record.anchor);
  if (!anchor)
    throw new ProjectCommentRequestError(
      400,
      'A new thread needs a point on the model.'
    );
  return { anchor, text };
}

export function parseResolveProjectCommentRequest(body: unknown): boolean {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof (body as { resolved?: unknown }).resolved !== 'boolean'
  )
    throw new ProjectCommentRequestError(400, 'Send { resolved: boolean }.');
  return (body as { resolved: boolean }).resolved;
}

/**
 * The schema refuses any comment write on a project that is no longer
 * plaintext (migration 0058): a request that passed the route's check and
 * reached the database after the project was encrypted is refused here.
 */
const NOT_PLAINTEXT = new Error('COMMENTS_PROJECT_NOT_PLAINTEXT');

function refuseNotPlaintext(error: unknown): never {
  if (
    error instanceof Error &&
    error.message.includes('COMMENTS_PROJECT_NOT_PLAINTEXT')
  )
    throw new ProjectCommentRequestError(
      409,
      'This project is encrypted now; its comments are not stored in plaintext.',
      'PROJECT_FORMAT_UNSUPPORTED'
    );
  throw error;
}

async function readCommentPages(
  db: D1Database,
  projectId: string,
  link?: CommentLink
): Promise<ProjectComment[]> {
  const comments: ProjectComment[] = [];
  let cursor: CommentRow | undefined;
  const linkFilter = link?.frozen
    ? `AND ((${OWN_THREAD}) OR parent_id IN (
        SELECT id FROM project_comments WHERE project_id = ? AND ${OWN_THREAD}))`
    : '';
  const visible = link?.frozen
    ? [link.shareLinkId, projectId, link.shareLinkId]
    : [];
  // A final authorization check must happen before sending any rows.
  // Stage only the project maximum plus one row to detect a changing list.
  while (comments.length <= MAX_PROJECT_COMMENTS) {
    const pageSize = Math.min(
      COMMENT_PAGE_ROWS,
      MAX_PROJECT_COMMENTS + 1 - comments.length
    );
    const { results } = await db
      .prepare(
        `SELECT ${COMMENT_COLUMNS} FROM project_comments
         WHERE project_id = ? ${linkFilter}
           ${cursor ? 'AND (created_at, id) > (?, ?)' : ''}
         ORDER BY created_at, id LIMIT ?`
      )
      .bind(
        projectId,
        ...visible,
        ...(cursor ? [cursor.created_at, cursor.id] : []),
        pageSize
      )
      .all<CommentRow>();
    for (const row of results ?? []) {
      const comment = toComment(row);
      if (link) comment.authorUserId = null;
      comments.push(comment);
    }
    if (!results || results.length < pageSize) break;
    cursor = results.at(-1);
  }
  return comments;
}

function boundedCommentList(comments: ProjectComment[]): ProjectComment[] {
  if (comments.length > MAX_PROJECT_COMMENTS) {
    throw new ProjectCommentRequestError(
      409,
      'The comment list exceeded the project limit. Refresh and try again.',
      'COMMENT_LIMIT'
    );
  }
  return comments;
}

export async function listProjectComments(
  db: D1Database,
  projectId: string
): Promise<ProjectComment[]> {
  return boundedCommentList(await readCommentPages(db, projectId));
}

/**
 * A member's read of the project's comments, checked again once the rows
 * are read (`assertMemberStillReads`): a member removed, a project whose
 * owner switched sharing off or that was encrypted, or a session that
 * ended while the read ran gets what a read begun now would get.
 */
export async function listMemberComments(
  db: D1Database,
  projectId: string,
  actor: CommentActor
): Promise<ProjectComment[]> {
  const comments = await readCommentPages(db, projectId);
  await assertMemberStillReads(db, projectId, actor);
  return boundedCommentList(comments);
}

async function commentRow(
  db: D1Database,
  projectId: string,
  commentId: string
): Promise<CommentRow> {
  const row = await db
    .prepare(
      `SELECT ${COMMENT_COLUMNS} FROM project_comments
       WHERE id = ? AND project_id = ?`
    )
    .bind(commentId, projectId)
    .first<CommentRow>();
  if (!row)
    throw new ProjectCommentRequestError(404, 'That comment does not exist.');
  return row;
}

export async function createProjectComment(
  db: D1Database,
  projectId: string,
  actor: CommentActor,
  input: CreateProjectCommentRequest,
  now: () => string = () => new Date().toISOString()
): Promise<ProjectComment> {
  const comment = await insertComment(
    db,
    projectId,
    { userId: actor.userId, name: actor.name },
    input,
    now,
    actor.liveAccess('read'),
    (access) => memberRefusal(db, projectId, actor, access),
    actor.liveSession
  );
  // The stored row is read back; it leaves only while the member reads.
  await assertMemberStillReads(db, projectId, actor);
  return comment;
}

/**
 * One comment, inserted only while `access` (the author's live access) and
 * `liveSession` (the session that sent it, if any) hold and no deletion has
 * claimed the project; `refusal` names the error once one of them no longer
 * does, or null.
 */
async function insertComment(
  db: D1Database,
  projectId: string,
  author: {
    userId: string;
    name: string;
    shareLinkId?: string;
    beforeInsert?: () => Promise<void>;
  },
  input: CreateProjectCommentRequest,
  now: () => string,
  access: ProjectLiveAccessPredicate,
  refusal: (access: ProjectLiveAccessPredicate) => Promise<Error | null>,
  liveSession?: SessionLiveCondition | null
): Promise<ProjectComment> {
  const writable = whileNotBeingDeleted(access, projectId);
  const condition = withLiveSession(writable, liveSession);
  if (input.parentId !== undefined) {
    const parent = await commentRow(db, projectId, input.parentId);
    if (parent.parent_id !== null)
      throw new ProjectCommentRequestError(
        400,
        'Reply to the thread, not to a reply.'
      );
  }
  await author.beforeInsert?.();
  const id = `cmt_${crypto.randomUUID()}`;
  const createdAt = now();
  // Access and capacity must both hold when the insert lands.
  const viaLink = author.shareLinkId !== undefined;
  const visitorQuota = viaLink
    ? `AND (SELECT COUNT(*) FROM project_comments
             WHERE project_id = ? AND author_user_id IS NULL) < ?
       AND (SELECT COUNT(*) FROM project_comments
             WHERE project_id = ? AND share_link_id = ?) < ?`
    : '';
  const result = await db
    .prepare(
      `INSERT INTO project_comments (${COMMENT_COLUMNS}${viaLink ? ', share_link_id' : ''})
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL${viaLink ? ', ?' : ''}
       WHERE (SELECT COUNT(*) FROM project_comments WHERE project_id = ?) < ?
         AND ${condition.sql}
         ${visitorQuota}`
    )
    .bind(
      id,
      projectId,
      input.parentId ?? null,
      // A link visitor has no account (L08 commenter links).
      author.userId || null,
      boundedName(author.name),
      input.text,
      input.anchor ? JSON.stringify(input.anchor) : null,
      createdAt,
      ...(viaLink ? [author.shareLinkId] : []),
      projectId,
      MAX_PROJECT_COMMENTS,
      ...condition.bindings,
      ...(viaLink
        ? [
            projectId,
            MAX_PLAINTEXT_VISITOR_COMMENTS,
            projectId,
            author.shareLinkId,
            MAX_PLAINTEXT_LINK_COMMENTS
          ]
        : [])
    )
    .run()
    .catch(refuseNotPlaintext);
  if (!result.meta?.changes) {
    const refused = await refusal(writable);
    if (refused) throw refused;
    throw new ProjectCommentRequestError(
      409,
      viaLink
        ? 'This project or share link has reached its visitor comment limit.'
        : `This project already holds ${MAX_PROJECT_COMMENTS} comments. Delete resolved threads to add more.`,
      'COMMENT_LIMIT'
    );
  }
  return toComment(await commentRow(db, projectId, id));
}

export async function resolveProjectComment(
  db: D1Database,
  projectId: string,
  commentId: string,
  actor: CommentActor,
  resolved: boolean,
  now: () => string = () => new Date().toISOString()
): Promise<ProjectComment> {
  const row = await commentRow(db, projectId, commentId);
  if (row.parent_id !== null)
    throw new ProjectCommentRequestError(400, 'Only a thread is resolved.');
  const ownThread = row.author_user_id === actor.userId;
  if (actor.role === 'viewer' && !ownThread)
    throw new ProjectCommentRequestError(
      403,
      'Only the thread’s author, an editor or the owner can resolve it.'
    );
  // What allowed it must still hold when the update lands: membership for
  // the thread's author, the editor role (or ownership) for anyone else.
  const access = actor.liveAccess(
    ownThread ? 'read' : actor.role === 'owner' ? 'owner' : 'edit'
  );
  const condition = withLiveSession(access, actor.liveSession);
  // The account beside the name, so deleting its data finds the name.
  const resolverIds = await isCommentResolverStorageReady(db);
  const result = await db
    .prepare(
      `UPDATE project_comments SET resolved_at = ?, resolved_by_name = ?${
        resolverIds ? ', resolved_by_user_id = ?' : ''
      }
       WHERE id = ? AND project_id = ? AND ${condition.sql}`
    )
    .bind(
      resolved ? now() : null,
      resolved ? boundedName(actor.name) : null,
      ...(resolverIds ? [resolved ? actor.userId : null] : []),
      commentId,
      projectId,
      ...condition.bindings
    )
    .run()
    .catch(refuseNotPlaintext);
  if (!result.meta?.changes) {
    const refused = await memberRefusal(db, projectId, actor, access);
    if (refused) throw refused;
  }
  const comment = toComment(await commentRow(db, projectId, commentId));
  // Access withdrawn after the update landed: the thread is not returned.
  await assertMemberStillReads(db, projectId, actor);
  return comment;
}

export async function deleteProjectComment(
  db: D1Database,
  projectId: string,
  commentId: string,
  actor: CommentActor
): Promise<void> {
  const row = await commentRow(db, projectId, commentId);
  const ownComment = row.author_user_id === actor.userId;
  if (actor.role !== 'owner' && !ownComment)
    throw new ProjectCommentRequestError(
      403,
      'Only the author or the owner can delete a comment.'
    );
  const access = actor.liveAccess(ownComment ? 'read' : 'owner');
  const condition = withLiveSession(access, actor.liveSession);
  // A thread's replies go with it (ON DELETE CASCADE).
  const result = await db
    .prepare(
      `DELETE FROM project_comments WHERE id = ? AND project_id = ?
         AND ${condition.sql}`
    )
    .bind(commentId, projectId, ...condition.bindings)
    .run();
  if (!result.meta?.changes) {
    const refused = await memberRefusal(db, projectId, actor, access);
    if (refused) throw refused;
  }
}

/** Longest name a link visitor signs a comment with. */
export const MAX_LINK_COMMENTER_NAME = 60;

/**
 * The project a commenter link (L08, migration 0059) lets its visitor
 * comment on, or null. The same rules as the link's read: not revoked,
 * within its lifetime, the project not trashed and plaintext, the owner's
 * sharing switched on, and the link made with comments.
 *
 * `tokenHash` (the bare hash) finds only a link to the live project; a
 * link without history (migration 0065) is found only by
 * `frozenTokenHash`, its own domain, and comes back `frozen`: its visitor
 * reads and answers only the threads started through that link.
 */
/**
 * A commenter link's live rules over `project_share_links l` joined to its
 * `projects p`, given the oldest creation time still valid as SQL: the
 * lookup and the comment insert apply the same ones, so a link revoked,
 * expired, or whose project was trashed, encrypted or unshared after the
 * lookup takes no comment.
 */
const liveCommentLink = (oldestValidCreation: string) => `l.revoked_at IS NULL
  AND l.created_at > ${oldestValidCreation}
  AND l.allow_comments = 1
  AND p.status != 'deleted'
  AND COALESCE(p.storage_format, 1) = 1
  AND ${projectSharingPreferenceEnabledSql('p')}`;

/**
 * A link's rules judged as the statement runs, by the database's clock: a
 * link that expires while its visitor paces the body takes no comment
 * (the bound the lookup computed is from before that wait).
 */
function liveCommentLinkNow(link: CommentLink): ProjectLiveAccessPredicate {
  return {
    sql: `EXISTS (
      SELECT 1 FROM project_share_links l
      INNER JOIN projects p ON p.id = l.project_id
      WHERE l.id = ? AND l.project_id = ?
        AND ${liveCommentLink(`unixepoch() - ${PROJECT_SHARE_LINK_TTL_SECONDS}`)}
    )`,
    bindings: [link.shareLinkId, link.projectId]
  };
}

export async function commentLinkProject(
  db: D1Database,
  tokenHash: string,
  oldestValidCreation: number,
  frozenTokenHash?: string
): Promise<CommentLink | null> {
  const historyReady = await isShareLinkHistoryReady(db);
  const frozenHash =
    historyReady && frozenTokenHash !== undefined ? frozenTokenHash : null;
  const byToken = !historyReady
    ? 'l.token_hash = ?'
    : frozenHash === null
      ? '(l.token_hash = ? AND l.history = 1)'
      : `((l.token_hash = ? AND l.history = 1)
          OR (l.token_hash = ? AND l.history = 0))`;
  const row = await db
    .prepare(
      `SELECT l.id AS share_link_id, l.project_id,
              ${historyReady ? 'l.history' : '1 AS history'}
       FROM project_share_links l
       INNER JOIN projects p ON p.id = l.project_id
       WHERE ${byToken}
         AND ${liveCommentLink('?')}`
    )
    .bind(
      tokenHash,
      ...(frozenHash === null ? [] : [frozenHash]),
      oldestValidCreation
    )
    .first<{ share_link_id: string; project_id: string; history: number }>();
  return row
    ? {
        projectId: row.project_id,
        shareLinkId: row.share_link_id,
        // Anything but 1 is a link without history.
        frozen: row.history !== 1
      }
    : null;
}

/** The link a visitor comments through. */
export interface CommentLink {
  projectId: string;
  shareLinkId: string;
  /**
   * L08: a link without history. It serves a frozen model, not the
   * project, so it serves none of the project's comments either: a pin
   * carries a point, a normal, a body id and a document version of the
   * live model, on bodies and versions the link never shared. Its visitor
   * sees the threads started through this link (pinned to the frozen model
   * the visitor was shown) and the replies to them.
   */
  frozen: boolean;
}

/** A thread started through a link: the only kind a frozen link shows. */
const OWN_THREAD = `parent_id IS NULL AND share_link_id = ?`;

/** A link visitor's comment request: the text, its pin or thread, and a name. */
export function parseLinkCommentRequest(body: unknown): {
  name: string;
  input: CreateProjectCommentRequest;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new ProjectCommentRequestError(
      400,
      'Request body must be an object.'
    );
  const { name, ...rest } = body as Record<string, unknown>;
  // Control characters never belong in a name shown beside a comment.
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u001f\u007f-\u009f]/g;
  const signed =
    typeof name === 'string'
      ? name.replace(controls, '').replace(/\s+/g, ' ').trim()
      : '';
  if (!signed || [...signed].length > MAX_LINK_COMMENTER_NAME)
    throw new ProjectCommentRequestError(
      400,
      `Sign your comment with a name of 1 to ${MAX_LINK_COMMENTER_NAME} characters.`
    );
  return { name: signed, input: parseCreateProjectCommentRequest(rest) };
}

/** A visitor's comment: no account, signed with the name typed, via its link. */
export async function createLinkComment(
  db: D1Database,
  link: CommentLink,
  name: string,
  input: CreateProjectCommentRequest,
  beforeInsert?: () => Promise<void>
): Promise<ProjectComment> {
  // A frozen link's visitor answers only a thread of that link. Any other
  // thread does not exist for them, in the words used for an unknown id.
  if (link.frozen && input.parentId !== undefined) {
    const own = await db
      .prepare(
        `SELECT 1 AS own FROM project_comments
         WHERE id = ? AND project_id = ? AND ${OWN_THREAD}`
      )
      .bind(input.parentId, link.projectId, link.shareLinkId)
      .first<{ own: number }>();
    if (!own)
      throw new ProjectCommentRequestError(404, 'That comment does not exist.');
  }
  // The visitor paced the body after the lookup: the insert checks the link
  // again and records it in the same statement.
  const access = liveCommentLinkNow(link);
  const comment = await insertComment(
    db,
    link.projectId,
    {
      userId: '',
      name: `${name} (via link)`,
      shareLinkId: link.shareLinkId,
      beforeInsert
    },
    input,
    () => new Date().toISOString(),
    access,
    async (condition) => ((await stillHolds(db, condition)) ? null : linkGone())
  );
  // The stored row is read back; it leaves only while the link is live.
  if (!(await stillHolds(db, access))) throw linkGone();
  return { ...comment, authorUserId: null };
}

/** What a link that no longer admits its visitor answers. */
function linkGone(): ProjectCommentRequestError {
  return new ProjectCommentRequestError(404, 'Share link not found.');
}

/** Read the visible pages, then check the link again using the database clock. */
export async function listLinkComments(
  db: D1Database,
  link: CommentLink
): Promise<ProjectComment[]> {
  const comments = await readCommentPages(db, link.projectId, link);
  if (!(await stillHolds(db, liveCommentLinkNow(link)))) throw linkGone();
  return boundedCommentList(comments);
}
