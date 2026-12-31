import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { ConflictSource, ProjectConflict } from '../lib/conflictRecovery';
import { STALE_CHUNK_MESSAGE } from '../lib/staleChunk';
import {
  ProjectConflictDialog,
  relativeModified
} from './ProjectConflictDialog';

const owner = toUserId('user_conflict_owner');

function conflict(source: ConflictSource): ProjectConflict {
  const base = createProjectDocument('Bracket', owner);
  return {
    projectId: base.projectId,
    source,
    localDocument: { ...structuredClone(base), version: 27 },
    remoteDocument: { ...structuredClone(base), version: 9 },
    expectedRemoteVersion: 9
  };
}

function setModified(document: ProjectDocument, value: string) {
  document.derived.updatedAt = value;
  document.revisions.at(-1)!.createdAt = value;
}

/** The second step's confirm, once it takes a press (CONFIRM_WAIT_MS). */
async function confirmButton(name: string) {
  const button = screen.getByRole('button', { name });
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  return button;
}

describe('ProjectConflictDialog', () => {
  it.each([
    new TypeError(
      'Failed to fetch dynamically imported module: /assets/keepLocalRoomVersion-old.js'
    ),
    new TypeError('Importing a module script failed.')
  ])(
    'keeps conflict work available with reload guidance after %s',
    async (failure) => {
      const user = userEvent.setup();
      const value = conflict('room');
      const original = structuredClone(value);
      const onResolve = vi.fn().mockRejectedValue(failure);
      const onClose = vi.fn();
      render(
        <ProjectConflictDialog
          conflict={value}
          busy={false}
          onResolve={onResolve}
          onClose={onClose}
        />
      );
      await user.click(screen.getByRole('button', { name: /^This browser/ }));
      const keep = await confirmButton('Use this browser’s version');
      await user.click(keep);
      expect(screen.getByRole('alert')).toHaveTextContent(STALE_CHUNK_MESSAGE);
      expect(keep).toBeEnabled();
      expect(keep).not.toHaveAttribute('aria-disabled');
      await user.click(screen.getByRole('button', { name: 'Back' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /^Live session/ })
      ).toBeEnabled();
      expect(value).toEqual(original);
      expect(onClose).not.toHaveBeenCalled();
      expect(onResolve).toHaveBeenCalledExactlyOnceWith('keep-mine');
    }
  );

  it.each(['account', 'room'] as const)(
    'shows both modified timestamps for %s and marks the later time, not the higher version',
    (source) => {
      const value = conflict(source);
      setModified(value.localDocument, '2026-10-28T20:32:00Z');
      setModified(value.remoteDocument, '2026-10-28T20:40:00Z');
      render(
        <ProjectConflictDialog
          conflict={value}
          busy={false}
          onResolve={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const local = screen.getByRole('button', { name: /^This browser/ });
      const remote = screen.getByRole('button', {
        name: source === 'account' ? /^Cloud/ : /^Live session/
      });
      expect(local.querySelector('time')).toHaveAttribute(
        'dateTime',
        '2026-10-28T20:32:00Z'
      );
      expect(remote.querySelector('time')).toHaveAttribute(
        'dateTime',
        '2026-10-28T20:40:00Z'
      );
      expect(remote).toHaveTextContent('Newer');
      expect(local).not.toHaveTextContent('Newer');
      const formatted = new Date(
        value.remoteDocument.derived.updatedAt
      ).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short'
      });
      expect(remote).toHaveTextContent(formatted);
      expect(screen.queryByText(/recovery project/)).not.toBeInTheDocument();
    }
  );

  it('marks the local row newer when its recorded modified time is later', () => {
    const value = conflict('account');
    setModified(value.localDocument, '2026-10-28T21:00:00Z');
    setModified(value.remoteDocument, '2026-10-28T20:40:00Z');
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(
      screen.getByRole('button', { name: /^This browser/ })
    ).toHaveTextContent('Newer');
    expect(
      screen.getByRole('button', { name: /^Cloud/ })
    ).not.toHaveTextContent('Newer');
  });

  it.each(['equal', 'invalid'] as const)(
    'never labels a version newer for %s timestamps',
    (kind) => {
      const value = conflict('account');
      setModified(
        value.remoteDocument,
        kind === 'equal' ? value.localDocument.derived.updatedAt : 'unknown'
      );
      render(
        <ProjectConflictDialog
          conflict={value}
          busy={false}
          onResolve={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(screen.queryByText('Newer')).not.toBeInTheDocument();
      if (kind === 'invalid')
        expect(
          screen.getByRole('button', { name: /^Cloud/ })
        ).toHaveTextContent('Modified time unavailable');
    }
  );

  it('uses the latest canonical edit time even when geometry has not rebuilt', () => {
    const value = conflict('account');
    setModified(value.localDocument, '2026-10-28T20:32:00Z');
    setModified(value.remoteDocument, '2026-10-28T20:40:00Z');
    value.remoteDocument.derived.updatedAt = '2026-10-01T10:00:00Z';
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const cloud = screen.getByRole('button', { name: /^Cloud/ });
    expect(cloud.querySelector('time')).toHaveAttribute(
      'dateTime',
      '2026-10-28T20:40:00Z'
    );
    expect(cloud).toHaveTextContent('Newer');
  });

  it('falls back to recorded project time for legacy documents without revisions', () => {
    const value = conflict('account');
    value.localDocument.revisions = [];
    value.localDocument.derived.updatedAt = '2026-10-28T20:32:00Z';
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(
      screen
        .getByRole('button', { name: /^This browser/ })
        .querySelector('time')
    ).toHaveAttribute('dateTime', '2026-10-28T20:32:00Z');
  });

  it('closes on Escape once focus has fallen out of it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ProjectConflictDialog
        conflict={conflict('account')}
        busy={false}
        onResolve={vi.fn()}
        onClose={onClose}
      />
    );
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('names the account as the other side and offers all three resolutions', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(
      <ProjectConflictDialog
        conflict={conflict('account')}
        busy={false}
        onResolve={onResolve}
        onClose={vi.fn()}
      />
    );

    expect(
      screen.getByRole('dialog', { name: 'Choose a version to keep' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('Using one version replaces the other.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Cloud stays original; yours is saved as a copy on this device.'
      )
    ).toBeInTheDocument();

    await user.click(
      screen
        .getByRole('button', { name: /^This browser/ })
        .querySelector('time')!
    );
    await user.click(await confirmButton('Use this browser’s version'));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: /^Cloud/ }));
    await user.click(await confirmButton('Use Cloud version'));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(
      screen.getByRole('button', {
        name: /^Keep both/
      })
    );
    expect(onResolve).toHaveBeenNthCalledWith(1, 'keep-mine');
    expect(onResolve).toHaveBeenNthCalledWith(2, 'use-remote');
    expect(onResolve).toHaveBeenNthCalledWith(3, 'save-local-copy');
    expect(onResolve).toHaveBeenCalledTimes(3);
  });

  // The room used to resolve inside the sharing menu with its own wording,
  // so the same project could be described as 9-vs-27 there and 27-vs-9 here.
  it('names the live session when a room raised the conflict', () => {
    render(
      <ProjectConflictDialog
        conflict={conflict('room')}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(
      screen.getByText(
        'Live session stays original; yours is saved as a copy on this device.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Live session/ })).toBeEnabled();
    expect(
      screen.getByRole('button', {
        name: /^Keep both/
      })
    ).toBeEnabled();
  });

  it('withholds keep-mine with the stated reason, leaving the safe choices open', () => {
    const onResolve = vi.fn();
    render(
      <ProjectConflictDialog
        conflict={conflict('room')}
        busy={false}
        keepMineDisabledReason="Keeping this device’s version requires an active edit lease."
        onResolve={onResolve}
        onClose={vi.fn()}
      />
    );

    const keepMine = screen.getByRole('button', {
      name: /^This browser/
    });
    expect(keepMine).toBeDisabled();
    expect(keepMine).toHaveAccessibleDescription(
      'Keeping this device’s version requires an active edit lease.'
    );
    expect(screen.getByRole('button', { name: /^Live session/ })).toBeEnabled();
  });

  it('lets the user decide later, by button or Escape, without resolving', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    const onClose = vi.fn();
    render(
      <ProjectConflictDialog
        conflict={conflict('account')}
        busy={false}
        onResolve={onResolve}
        onClose={onClose}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Decide later' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onResolve).not.toHaveBeenCalled();
  });

  it('shows pending confirmation, keeps failures visible, and allows a retry', async () => {
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    const onResolve = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, fail) => {
            reject = fail;
          })
      )
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(
      <ProjectConflictDialog
        conflict={conflict('room')}
        busy={false}
        onResolve={onResolve}
        onClose={onClose}
      />
    );
    await user.click(screen.getByRole('button', { name: /^This browser/ }));
    const keep = await confirmButton('Use this browser’s version');
    await user.click(keep);
    // aria-disabled rather than disabled: disabling the focused choice
    // dropped focus on the body, where Escape and the error were lost.
    expect(keep).toHaveAttribute('aria-disabled', 'true');
    expect(keep).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent(
      /Waiting for confirmation/
    );
    await user.click(keep);
    expect(onResolve).toHaveBeenCalledOnce();
    // Neither leaves the step while the answer is on its way.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    keep.focus();
    expect(onClose).not.toHaveBeenCalled();
    expect(keep).toBeInTheDocument();
    await act(async () => {
      reject(new Error('The room disconnected. Please retry.'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The room disconnected. Please retry.'
    );
    expect(keep).toBeEnabled();
    expect(keep).not.toHaveAttribute('aria-disabled');
    expect(keep).toHaveFocus();
    await user.click(keep);
    expect(onResolve).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it.each(['account', 'room'] as const)(
    'starts %s focus on Decide later, not on a version row',
    (source) => {
      render(
        <ProjectConflictDialog
          conflict={conflict(source)}
          busy={false}
          keepMineDisabledReason={
            source === 'room'
              ? 'Keeping this device’s version requires an active edit lease.'
              : null
          }
          onResolve={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(
        screen.getByRole('button', { name: 'Decide later' })
      ).toHaveFocus();
    }
  );

  describe('before one version replaces the other', () => {
    function open(
      source: ConflictSource,
      props: Partial<Parameters<typeof ProjectConflictDialog>[0]> = {},
      value = conflict(source)
    ) {
      const onResolve = vi.fn();
      const onClose = vi.fn();
      const element = (
        more: Partial<Parameters<typeof ProjectConflictDialog>[0]> = {}
      ) => (
        <ProjectConflictDialog
          conflict={value}
          busy={false}
          onResolve={onResolve}
          onClose={onClose}
          {...props}
          {...more}
        />
      );
      const { rerender } = render(element());
      return {
        user: userEvent.setup(),
        onResolve,
        onClose,
        update: (more: Partial<Parameters<typeof ProjectConflictDialog>[0]>) =>
          rerender(element(more))
      };
    }

    it.each([
      [
        'account',
        /^This browser/,
        'Use this browser’s version?',
        'It replaces the Cloud version on every device. Edits and save points made only there can’t be restored here.',
        'Use this browser’s version',
        'keep-mine'
      ],
      [
        'room',
        /^This browser/,
        'Use this browser’s version?',
        'It replaces the live session’s version for everyone in it. Edits and save points made only there can’t be restored here.',
        'Use this browser’s version',
        'keep-mine'
      ],
      [
        'account',
        /^Cloud/,
        'Use the Cloud version?',
        'It replaces the version in this browser. Edits made here since the last save point are lost; recent save points made here stay in Revisions.',
        'Use Cloud version',
        'use-remote'
      ],
      [
        'room',
        /^Live session/,
        'Use the Live session version?',
        'It replaces the version in this browser. Edits made here since the last save point are lost; recent save points made here stay in Revisions.',
        'Use Live session version',
        'use-remote'
      ]
    ] as const)(
      'asks once more for %s %s, and says what it replaces',
      async (source, row, question, consequence, confirm, resolution) => {
        const { user, onResolve } = open(source);
        await user.click(screen.getByRole('button', { name: row }));
        expect(onResolve).not.toHaveBeenCalled();
        const dialog = screen.getByRole('dialog', { name: question });
        expect(dialog).toHaveAccessibleDescription(consequence);
        const back = screen.getByRole('button', { name: 'Back' });
        expect(back).toHaveFocus();
        expect(back).toHaveAccessibleDescription(`${question} ${consequence}`);
        expect(
          screen.queryByRole('button', { name: /^Keep both/ })
        ).not.toBeInTheDocument();
        await user.click(await confirmButton(confirm));
        expect(onResolve).toHaveBeenCalledExactlyOnceWith(resolution);
      }
    );

    it.each([/^This browser/, /^Cloud/])(
      'returns to %s by Back or Escape, resolving and closing nothing',
      async (row) => {
        const { user, onResolve, onClose } = open('account');
        for (const leave of [
          () => user.click(screen.getByRole('button', { name: 'Back' })),
          () => user.keyboard('{Escape}')
        ]) {
          await user.click(screen.getByRole('button', { name: row }));
          await leave();
          expect(
            screen.getByRole('dialog', { name: 'Choose a version to keep' })
          ).toBeInTheDocument();
          expect(screen.getByRole('button', { name: row })).toHaveFocus();
        }
        expect(onClose).not.toHaveBeenCalled();
        expect(onResolve).not.toHaveBeenCalled();
        await user.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledOnce();
      }
    );

    it('is not answered by the second click of a double-click', async () => {
      const { user, onResolve } = open('account');
      await user.click(screen.getByRole('button', { name: /^Cloud/ }));
      const confirm = await confirmButton('Use Cloud version');
      fireEvent.click(confirm, { detail: 2 });
      expect(onResolve).not.toHaveBeenCalled();
      fireEvent.click(confirm, { detail: 1 });
      expect(onResolve).toHaveBeenCalledOnce();
    });

    it('is not answered by a double-tap reported as two single clicks', async () => {
      // A touch screen may count each tap as its own click, and the confirm
      // can stand where the version was (review of #3421).
      const { onResolve } = open('account');
      fireEvent.click(screen.getByRole('button', { name: /^Cloud/ }), {
        detail: 1
      });
      const confirm = screen.getByRole('button', { name: 'Use Cloud version' });
      fireEvent.click(confirm, { detail: 1 });
      expect(onResolve).not.toHaveBeenCalled();
      // The wait is not drawn: only what is really held back dims.
      expect(confirm).toHaveAttribute('data-waiting');
      fireEvent.click(await confirmButton('Use Cloud version'), { detail: 1 });
      expect(onResolve).toHaveBeenCalledExactlyOnceWith('use-remote');
      expect(confirm).not.toHaveAttribute('data-waiting');
    });

    it.each([/^This browser/, /^Live session/])(
      'asks %s again when another version arrives on the question',
      async (row) => {
        // The live session went on to version 10 while the question was
        // about 9: the answer would have replaced, or taken, a version
        // nobody had compared (review of #3421).
        const value = conflict('room');
        const { user, onResolve, update } = open('room', {}, value);
        await user.click(screen.getByRole('button', { name: row }));
        update({
          conflict: {
            ...value,
            remoteDocument: { ...value.remoteDocument, version: 10 },
            expectedRemoteVersion: 10
          }
        });
        expect(
          screen.getByRole('dialog', { name: 'Choose a version to keep' })
        ).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent(
          'A newer version arrived. Compare them again.'
        );
        expect(screen.getByRole('button', { name: row })).toHaveFocus();
        // Asked anew, it is about the version now shown.
        await user.click(screen.getByRole('button', { name: row }));
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Back' })).toHaveFocus();
        expect(onResolve).not.toHaveBeenCalled();
      }
    );

    it('keeps the question for the same versions raised again', async () => {
      // Every room frame raises the conflict anew while it stands.
      const value = conflict('room');
      const { user, update } = open('room', {}, value);
      await user.click(screen.getByRole('button', { name: /^This browser/ }));
      update({ conflict: structuredClone(value) });
      expect(
        screen.getByRole('dialog', { name: 'Use this browser’s version?' })
      ).toBeInTheDocument();
    });

    it('is not answered by a held Enter, which stays on Back', async () => {
      const { user, onResolve } = open('account');
      screen.getByRole('button', { name: /^Cloud/ }).focus();
      await user.keyboard('{Enter>4/}');
      expect(screen.getByRole('button', { name: 'Back' })).toHaveFocus();
      expect(onResolve).not.toHaveBeenCalled();
    });

    it('holds the confirm when the edit lease ends on the question', async () => {
      const reason =
        'Keeping this device’s version requires an active edit lease.';
      const { user, onResolve, update } = open('room');
      await user.click(screen.getByRole('button', { name: /^This browser/ }));
      update({ keepMineDisabledReason: reason });
      const confirm = screen.getByRole('button', {
        name: 'Use this browser’s version'
      });
      expect(confirm).toHaveAttribute('aria-disabled', 'true');
      expect(confirm).toHaveAccessibleDescription(reason);
      await user.click(confirm);
      expect(onResolve).not.toHaveBeenCalled();
      // The version's own row takes no focus now.
      await user.click(screen.getByRole('button', { name: 'Back' }));
      expect(
        screen.getByRole('button', { name: 'Decide later' })
      ).toHaveFocus();
    });
  });

  it('says where two otherwise identical-looking copies differ', () => {
    const value = conflict('account');
    value.localDocument.name = 'Edited here';
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(
      screen.getByText(/Using one version replaces the other\./)
    ).toHaveTextContent('They differ in the project name.');
  });

  // Design review I74: both rows read "2:34:27 PM · 2 edits · 1 save points"
  // while Cloud was marked Newer, and only one of two names was shown.
  it('names each copy, pluralises its counts and says when the newer copy is under a second newer', () => {
    const value = conflict('account');
    value.localDocument.name = 'Device B unsent edit';
    value.remoteDocument.name = 'Device A account edit';
    setModified(value.localDocument, '2026-11-13T19:34:27.100Z');
    setModified(value.remoteDocument, '2026-11-13T19:34:27.900Z');
    value.localDocument.checkpoints = value.localDocument.checkpoints.slice(
      0,
      1
    );
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const local = screen.getByRole('button', { name: /^This browser/ });
    const cloud = screen.getByRole('button', { name: /^Cloud/ });
    expect(local).toHaveTextContent('“Device B unsent edit”');
    expect(cloud).toHaveTextContent('“Device A account edit”');
    expect(cloud).toHaveTextContent('Newer · under 1 s');
    expect(local).not.toHaveTextContent('Newer');
    expect(local).not.toHaveTextContent(/\b1 save points\b/);
    expect(local).not.toHaveTextContent(/\b1 edits\b/);
    expect(local).toHaveTextContent(
      `${value.localDocument.checkpoints.length} save point${value.localDocument.checkpoints.length === 1 ? '' : 's'}`
    );
  });

  it('omits the per-row name when both copies share it', () => {
    const value = conflict('account');
    render(
      <ProjectConflictDialog
        conflict={value}
        busy={false}
        onResolve={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByText('“Bracket”')).not.toBeInTheDocument();
  });

  it('describes modified times relative to now', () => {
    const now = Date.parse('2026-11-13T19:40:00Z');
    expect(relativeModified(now - 2_000, now)).toBe('just now');
    expect(relativeModified(now - 5 * 60_000, now)).toMatch(/5 minutes ago/);
    expect(relativeModified(now - 3 * 3_600_000, now)).toMatch(/3 hours ago/);
  });
});
