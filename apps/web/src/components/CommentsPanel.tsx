import { useState, type FormEvent } from 'react';
import {
  Check,
  ChevronRight,
  MapPin,
  MessageSquare,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import {
  MAX_PROJECT_COMMENT_TEXT,
  type ProjectAccessRole,
  type ProjectComment
} from '@openzcad/shared';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { isTypingTarget } from '../lib/exactEntryShortcut';
import { useCardFocus } from '../lib/useCardFocus';
import { useInCompactShell } from './compact/compactSlots';

/** A thread and its replies, numbered as its pin is. */
export interface CommentThread {
  number: number;
  comment: ProjectComment;
  replies: ProjectComment[];
}

/** Threads oldest first, each numbered by that order, with their replies. */
export function commentThreads(comments: readonly ProjectComment[]) {
  const threads = comments
    .filter((comment) => comment.parentId === null)
    .map((comment, index) => ({
      number: index + 1,
      comment,
      replies: [] as ProjectComment[]
    }));
  const byId = new Map(
    threads.map((thread) => [thread.comment.commentId, thread])
  );
  for (const comment of comments)
    if (comment.parentId !== null)
      byId.get(comment.parentId)?.replies.push(comment);
  return threads;
}

export interface CommentsPanelProps {
  /** Null while loading. */
  comments: readonly ProjectComment[] | null;
  error: string | null;
  /** Why comments cannot be used on this project, if they cannot. */
  unavailableReason: string | null;
  unavailableAction?: { label: string; run(): void };
  currentUserId: string | null;
  role: ProjectAccessRole;
  activeId: string | null;
  onSelect(commentId: string | null): void;
  /** True while the next press on the model places a new thread. */
  placing: boolean;
  onStartPlacing(): void;
  onCancelPlacing(): void;
  /** A point picked for a new thread, waiting for its text. */
  hasDraft: boolean;
  onPostThread(text: string): Promise<boolean>;
  onCancelDraft(): void;
  onReply(threadId: string, text: string): Promise<boolean>;
  onResolve(threadId: string, resolved: boolean): void;
  onDelete(commentId: string): void;
  onClose(): void;
  /**
   * L08 commenter link: the visitor has no account, signs with a typed name,
   * and can neither resolve nor delete. Absent for a member.
   */
  visitor?: { name: string; onNameChange(name: string): void };
}

function when(createdAt: string): string {
  return new Date(createdAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

/**
 * A comment's time as a list shows it: the time of day today, Yesterday,
 * the weekday within the week, the date this year, the full date before.
 * The full date and time stay in the element's title (`when`).
 */
export function shortWhen(createdAt: string, now = new Date()): string {
  const date = new Date(createdAt);
  const day = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days <= 0)
    return date.toLocaleTimeString(undefined, { timeStyle: 'short' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' });
  return date.toLocaleDateString(
    undefined,
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { dateStyle: 'medium' }
  );
}

/** Who wrote it and when, over the text: "You" for the reader's own. */
function Byline({ name, createdAt }: { name: string; createdAt: string }) {
  return (
    <span className="comment-byline">
      <span className="comment-author">{name}</span>
      <time
        className="comment-time"
        dateTime={createdAt}
        title={when(createdAt)}
      >
        {shortWhen(createdAt)}
      </time>
    </span>
  );
}

/** A text box with Post and Cancel; clears itself after a post lands. */
function Composer({
  label,
  submitLabel,
  onSubmit,
  onCancel,
  inline = false
}: {
  label: string;
  submitLabel: string;
  onSubmit(text: string): Promise<boolean>;
  onCancel?(): void;
  /** One row, its button beside the field: a reply under a thread. */
  inline?: boolean;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const trimmed = text.trim();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || sending) return;
    setSending(true);
    const posted = await onSubmit(trimmed).finally(() => setSending(false));
    if (posted) setText('');
  }
  return (
    <form
      className={`comment-composer${inline ? ' is-inline' : ''}`}
      onSubmit={(event) => void submit(event)}
    >
      <textarea
        aria-label={label}
        value={text}
        maxLength={MAX_PROJECT_COMMENT_TEXT}
        rows={inline ? 1 : 2}
        placeholder={inline ? `${submitLabel}…` : undefined}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit(event);
          }
        }}
      />
      <span className="comment-composer-actions">
        {onCancel ? (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button
          type="submit"
          className="primary"
          disabled={!trimmed || sending}
        >
          {submitLabel}
        </button>
      </span>
    </form>
  );
}

/**
 * L08 review comments: threads pinned to points on the model, with replies.
 * Members of every role comment; the author, an editor or the owner resolves
 * a thread, and the author or the owner deletes a comment.
 */
export function CommentsPanel(props: CommentsPanelProps) {
  const {
    comments,
    error,
    unavailableReason,
    currentUserId,
    role,
    activeId,
    placing,
    hasDraft
  } = props;
  const [showResolved, setShowResolved] = useState(false);
  const threads = comments ? commentThreads(comments) : [];
  const open = threads.filter((thread) => !thread.comment.resolvedAt);
  const resolved = threads.filter((thread) => thread.comment.resolvedAt);
  const visitor = props.visitor;
  const signed = !visitor || visitor.name.trim().length > 0;
  const own = (comment: ProjectComment) =>
    currentUserId !== null && comment.authorUserId === currentUserId;
  const canResolve = (comment: ProjectComment) =>
    !visitor && (role !== 'viewer' || own(comment));
  const canDelete = (comment: ProjectComment) =>
    !visitor && (role === 'owner' || own(comment));
  const author = (comment: ProjectComment) =>
    own(comment) ? 'You' : comment.authorName;
  const touch = useMediaQuery('(pointer: coarse)');
  // The compact sheet that holds these has its own title, focus and close.
  const inSheet = useInCompactShell();
  const heading = useCardFocus<HTMLHeadingElement>({
    enabled: !inSheet,
    // File › Comments closed its menu on the way here, and took the focus
    // of the item with it.
    onClose: (opener) =>
      opener ??
      document.querySelector<HTMLElement>('.topbar-menu.file-menu > summary')
  });

  const renderThread = ({ number, comment, replies }: CommentThread) => {
    const active = activeId === comment.commentId;
    return (
      <li
        key={comment.commentId}
        className={`comment-thread${active ? ' is-active' : ''}${comment.resolvedAt ? ' is-resolved' : ''}`}
      >
        <button
          type="button"
          className="comment-thread-head"
          aria-expanded={active}
          onClick={() => props.onSelect(active ? null : comment.commentId)}
        >
          <span className="comment-number" aria-hidden="true">
            {number}
          </span>
          <span className="comment-thread-main">
            <Byline name={author(comment)} createdAt={comment.createdAt} />
            <span className="comment-thread-text">{comment.text}</span>
            {comment.resolvedAt ? (
              <span className="comment-meta">
                Resolved by {comment.resolvedByName ?? 'a member'}
              </span>
            ) : null}
            {!active && replies.length ? (
              <span className="comment-meta">
                {replies.length === 1 ? '1 reply' : `${replies.length} replies`}
              </span>
            ) : null}
          </span>
        </button>
        {active ? (
          <div className="comment-thread-body">
            {canResolve(comment) || canDelete(comment) ? (
              <span className="comment-thread-actions">
                {canResolve(comment) ? (
                  <button
                    type="button"
                    className="comment-action"
                    onClick={() =>
                      props.onResolve(comment.commentId, !comment.resolvedAt)
                    }
                  >
                    {comment.resolvedAt ? (
                      <RotateCcw size={14} aria-hidden="true" />
                    ) : (
                      <Check size={14} aria-hidden="true" />
                    )}
                    {comment.resolvedAt ? 'Reopen' : 'Resolve'}
                  </button>
                ) : null}
                {canDelete(comment) ? (
                  <button
                    type="button"
                    className="comment-action is-destructive"
                    aria-label={`Delete comment ${number}`}
                    onClick={() => props.onDelete(comment.commentId)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Delete
                  </button>
                ) : null}
              </span>
            ) : null}
            {replies.length ? (
              <ul
                className="comment-replies"
                aria-label={`Replies to comment ${number}`}
              >
                {replies.map((reply) => (
                  <li key={reply.commentId} className="comment-reply">
                    <span className="comment-reply-head">
                      <Byline
                        name={author(reply)}
                        createdAt={reply.createdAt}
                      />
                      {canDelete(reply) ? (
                        <button
                          type="button"
                          className="comment-action is-icon"
                          aria-label={`Delete reply by ${reply.authorName}`}
                          onClick={() => props.onDelete(reply.commentId)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                    <p className="comment-reply-text">{reply.text}</p>
                  </li>
                ))}
              </ul>
            ) : null}
            {!comment.resolvedAt && signed ? (
              <Composer
                inline
                label={`Reply to comment ${number}`}
                submitLabel="Reply"
                onSubmit={(text) => props.onReply(comment.commentId, text)}
              />
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <aside
      className="comments-panel"
      aria-label="Comments"
      data-card-focus=""
      onKeyDown={(event) => {
        // A draft or a pin being placed has Escape first, and so does any
        // field: closing the panel would drop the reply typed in it, and
        // Escape there may only be putting away an input method's list.
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          inSheet ||
          placing ||
          hasDraft ||
          isTypingTarget(event.target as HTMLElement)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <header className="comments-panel-head">
        <h2 ref={heading} tabIndex={-1}>
          <MessageSquare size={14} aria-hidden="true" />
          Comments
          {comments ? (
            <span className="comments-count">{open.length} open</span>
          ) : null}
        </h2>
        <button
          type="button"
          className="comment-action"
          aria-label="Close comments"
          onClick={props.onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      {unavailableReason ? (
        <>
          <p className="comments-note">{unavailableReason}</p>
          {props.unavailableAction && (
            <button
              type="button"
              className="comments-add primary"
              onClick={props.unavailableAction.run}
            >
              {props.unavailableAction.label}
            </button>
          )}
        </>
      ) : (
        <>
          {visitor ? (
            <label className="comments-visitor-name">
              <span>Your name</span>
              <input
                type="text"
                value={visitor.name}
                maxLength={60}
                placeholder="Shown with your comments"
                onChange={(event) => visitor.onNameChange(event.target.value)}
              />
            </label>
          ) : null}
          {!signed ? (
            <p className="comments-note">Type your name to comment.</p>
          ) : hasDraft ? (
            <Composer
              label="New comment"
              submitLabel="Post"
              onSubmit={props.onPostThread}
              onCancel={props.onCancelDraft}
            />
          ) : placing ? (
            <p className="comments-note" role="status">
              {touch ? 'Tap' : 'Click'} the model to pin your comment.{' '}
              <button
                type="button"
                className="comment-action"
                onClick={props.onCancelPlacing}
              >
                Cancel
              </button>
            </p>
          ) : (
            <button
              type="button"
              className="secondary comments-add"
              onClick={props.onStartPlacing}
            >
              <MapPin size={13} aria-hidden="true" />
              Add comment
            </button>
          )}
          {error ? (
            <p className="comments-note" role="alert">
              {error}
            </p>
          ) : null}
          {comments === null ? (
            <p className="comments-note">Loading comments…</p>
          ) : threads.length === 0 ? (
            <p className="comments-note">
              No comments yet. Pin one to the model.
            </p>
          ) : (
            <>
              <ul className="comment-threads" aria-label="Open comments">
                {open.map(renderThread)}
              </ul>
              {resolved.length ? (
                <>
                  <button
                    type="button"
                    className="comments-resolved-toggle"
                    aria-expanded={showResolved}
                    onClick={() => setShowResolved((shown) => !shown)}
                  >
                    <ChevronRight size={16} aria-hidden="true" />
                    Resolved ({resolved.length})
                  </button>
                  {showResolved ? (
                    <ul
                      className="comment-threads"
                      aria-label="Resolved comments"
                    >
                      {resolved.map(renderThread)}
                    </ul>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </>
      )}
    </aside>
  );
}
