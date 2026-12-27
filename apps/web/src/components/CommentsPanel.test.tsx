import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectComment } from '@openzcad/shared';
import {
  CommentsPanel,
  commentThreads,
  shortWhen,
  type CommentsPanelProps
} from './CommentsPanel';

function comment(
  id: string,
  overrides: Partial<ProjectComment> = {}
): ProjectComment {
  return {
    commentId: id,
    projectId: 'proj_a',
    parentId: null,
    anchor: { point: [0, 0, 0], documentVersion: 1 },
    text: `Text ${id}`,
    authorUserId: 'user_other',
    authorName: 'Grace',
    createdAt: '2026-11-16T10:00:00.000Z',
    resolvedAt: null,
    resolvedByName: null,
    ...overrides
  };
}

function props(
  overrides: Partial<CommentsPanelProps> = {}
): CommentsPanelProps {
  return {
    comments: [],
    error: null,
    unavailableReason: null,
    currentUserId: 'user_me',
    role: 'editor',
    activeId: null,
    onSelect: vi.fn(),
    placing: false,
    onStartPlacing: vi.fn(),
    onCancelPlacing: vi.fn(),
    hasDraft: false,
    onPostThread: vi.fn(async () => true),
    onCancelDraft: vi.fn(),
    onReply: vi.fn(async () => true),
    onResolve: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
    ...overrides
  };
}

describe('commentThreads', () => {
  it('numbers threads oldest first and gathers their replies', () => {
    const threads = commentThreads([
      comment('a'),
      comment('b'),
      comment('r', { parentId: 'a', anchor: null })
    ]);
    expect(threads.map((thread) => thread.number)).toEqual([1, 2]);
    expect(threads[0]!.replies.map((reply) => reply.commentId)).toEqual(['r']);
  });
});

describe('shortWhen', () => {
  const now = new Date(2026, 11, 19, 15, 0);
  const at = (...parts: [number, number, number, number?]) =>
    new Date(parts[0], parts[1], parts[2], parts[3] ?? 9).toISOString();
  it('says the time today, then Yesterday, the weekday, the date', () => {
    expect(shortWhen(at(2026, 11, 19, 9), now)).toBe(
      new Date(at(2026, 11, 19, 9)).toLocaleTimeString(undefined, {
        timeStyle: 'short'
      })
    );
    expect(shortWhen(at(2026, 11, 18), now)).toBe('Yesterday');
    expect(shortWhen(at(2026, 11, 15), now)).toBe(
      new Date(at(2026, 11, 15)).toLocaleDateString(undefined, {
        weekday: 'long'
      })
    );
    expect(shortWhen(at(2026, 10, 2), now)).toBe(
      new Date(at(2026, 10, 2)).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric'
      })
    );
    expect(shortWhen(at(2025, 10, 2), now)).toBe(
      new Date(at(2025, 10, 2)).toLocaleDateString(undefined, {
        dateStyle: 'medium'
      })
    );
  });
});

describe('CommentsPanel', () => {
  it('names the reader’s own comments You, with the full date on hover', () => {
    const mine = comment('a', { authorUserId: 'user_me', authorName: 'Me' });
    render(<CommentsPanel {...props({ comments: [mine, comment('b')] })} />);
    const open = screen.getByRole('list', { name: 'Open comments' });
    const [first, second] = within(open).getAllByRole('listitem');
    expect(first).toHaveTextContent(/^1You/);
    expect(second).toHaveTextContent(/^2Grace/);
    expect(first!.querySelector('time')).toHaveAttribute(
      'dateTime',
      mine.createdAt
    );
    expect(first!.querySelector('time')?.title).toMatch(/2026/);
  });

  it('says why comments are unavailable instead of offering them', () => {
    render(
      <CommentsPanel
        {...props({
          unavailableReason:
            'Comments are not available on encrypted projects yet.'
        })}
      />
    );
    expect(
      screen.getByRole('complementary', { name: 'Comments' })
    ).toHaveTextContent('not available on encrypted projects');
    expect(screen.queryByRole('button', { name: 'Add comment' })).toBeNull();
  });

  it('opens the supplied account action without starting a thread', async () => {
    const run = vi.fn();
    render(
      <CommentsPanel
        {...props({
          unavailableReason: 'Account required',
          unavailableAction: { label: 'Sign in', run }
        })}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Add comment' })).toBeNull();
  });

  it('takes the focus on open and closes on Escape, unless a draft has it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<CommentsPanel {...props({ onClose })} />);
    expect(screen.getByRole('heading', { name: /Comments/ })).toHaveFocus();
    rerender(<CommentsPanel {...props({ onClose, hasDraft: true })} />);
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    rerender(<CommentsPanel {...props({ onClose })} />);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps a reply or a name being typed when Escape is pressed in it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <CommentsPanel
        {...props({
          onClose,
          comments: [comment('a')],
          activeId: 'a',
          visitor: { name: 'Ada', onNameChange: vi.fn() }
        })}
      />
    );
    const reply = screen.getByRole('textbox', { name: 'Reply to comment 1' });
    await user.type(reply, 'Thicker here{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(reply).toHaveValue('Thicker here');
    await user.type(
      screen.getByRole('textbox', { name: 'Your name' }),
      '{Escape}'
    );
    expect(onClose).not.toHaveBeenCalled();
    // The panel's own buttons still close it.
    screen.getByRole('button', { name: 'Close comments' }).focus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('places, writes and posts a new thread', async () => {
    const user = userEvent.setup();
    const onStartPlacing = vi.fn();
    const { rerender } = render(
      <CommentsPanel {...props({ onStartPlacing })} />
    );
    expect(screen.getByText(/No comments yet/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add comment' }));
    expect(onStartPlacing).toHaveBeenCalled();
    rerender(<CommentsPanel {...props({ placing: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Click the model to pin your comment'
    );
    const onPostThread = vi.fn(async () => true);
    rerender(<CommentsPanel {...props({ hasDraft: true, onPostThread })} />);
    await user.type(
      screen.getByRole('textbox', { name: 'New comment' }),
      'Thicken this rib'
    );
    await user.click(screen.getByRole('button', { name: 'Post' }));
    expect(onPostThread).toHaveBeenCalledWith('Thicken this rib');
  });

  it('opens a thread to reply, resolve and delete by role', async () => {
    const user = userEvent.setup();
    const mine = comment('a', { authorUserId: 'user_me', authorName: 'Me' });
    const theirs = comment('b');
    const reply = comment('r', { parentId: 'b', anchor: null, text: 'Done' });
    const onReply = vi.fn(async () => true);
    const onResolve = vi.fn();
    const base = { comments: [mine, theirs, reply], onReply, onResolve };
    const { rerender } = render(
      <CommentsPanel {...props({ ...base, role: 'viewer', activeId: 'b' })} />
    );
    const open = screen.getByRole('list', { name: 'Open comments' });
    const thread = within(open).getAllByRole('listitem')[1]!;
    expect(
      within(thread).getByRole('list', { name: 'Replies to comment 2' })
    ).toHaveTextContent('Done');
    // A viewer resolves and deletes only their own.
    expect(
      within(thread).queryByRole('button', { name: 'Resolve' })
    ).toBeNull();
    expect(
      within(thread).queryByRole('button', { name: 'Delete comment 2' })
    ).toBeNull();
    await user.type(
      within(thread).getByRole('textbox', { name: 'Reply to comment 2' }),
      'Thanks'
    );
    await user.click(within(thread).getByRole('button', { name: 'Reply' }));
    expect(onReply).toHaveBeenCalledWith('b', 'Thanks');
    rerender(
      <CommentsPanel {...props({ ...base, role: 'editor', activeId: 'b' })} />
    );
    await user.click(screen.getByRole('button', { name: 'Resolve' }));
    expect(onResolve).toHaveBeenCalledWith('b', true);
    // Resolved threads fold away under their count.
    rerender(
      <CommentsPanel
        {...props({
          ...base,
          comments: [
            mine,
            {
              ...theirs,
              resolvedAt: '2026-11-16T11:00:00.000Z',
              resolvedByName: 'Ed'
            },
            reply
          ]
        })}
      />
    );
    expect(screen.getByText('1 open')).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Resolved (1)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('list', { name: 'Resolved comments' })
    ).toHaveTextContent('Resolved by Ed');
  });
});
