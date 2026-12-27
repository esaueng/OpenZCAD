import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  act,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectDocument,
  createSavedRevision
} from '@openzcad/document-core';
import { toUserId, type ProjectCheckpoint } from '@openzcad/shared';
import { saveLocalSaveStates } from '../../lib/localProjectStore';
import {
  RevisionsPanel,
  revisionCount,
  useRevisionCheckpoints,
  type RevisionCheckpoints
} from './RevisionsPanel';

function checkpoint(id: string, documentVersion: number): ProjectCheckpoint {
  return {
    checkpointId: id,
    revisionId: `rev-${id}`,
    documentVersion,
    createdAt: new Date(2025, 0, documentVersion).toISOString(),
    reason: `Save ${id}`
  } as ProjectCheckpoint;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RevisionsPanel', () => {
  it('has nothing to show without a save point', () => {
    const { result } = renderHook(() =>
      useRevisionCheckpoints({
        checkpoints: [],
        restorableCheckpointIds: new Set()
      })
    );
    expect(result.current.visible).toEqual([]);
    expect(revisionCount(result.current)).toBe(0);
    // Opened from the rail anyway, the panel says why it is empty.
    const { container } = render(
      <RevisionsPanel
        documentVersion={1}
        restorableCheckpointIds={new Set()}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        revisions={result.current}
      />
    );
    expect(container.querySelector('.revision-row')).toBeNull();
    expect(container).toHaveTextContent('No save points yet.');
  });

  it('brings a row it opens into view', async () => {
    const user = userEvent.setup();
    const seen: Element[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      function (this: HTMLElement) {
        seen.push(this);
      }
    );
    const { container } = render(
      <RevisionsPanel
        documentVersion={2}
        restorableCheckpointIds={new Set(['a', 'b'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        revisions={{
          visible: [checkpoint('a', 1), checkpoint('b', 2)],
          canonicalIds: new Set(['a', 'b']),
          local: []
        }}
      />
    );
    expect(seen).toEqual([]);
    await user.click(screen.getByText('Save a'));
    const open = container.querySelector('.revision-row.is-open');
    expect(open).toHaveTextContent('Save a');
    expect(seen).toEqual([open]);
    // Folding it moves nothing.
    await user.click(screen.getByText('Save a'));
    expect(seen).toHaveLength(1);
  });

  it('lists the newest first and offers only what is stored and not current', async () => {
    const user = userEvent.setup();
    const older = checkpoint('a', 1);
    const current = checkpoint('b', 2);
    const unstored = checkpoint('c', 3);
    const revisions: RevisionCheckpoints = {
      visible: [older, current, unstored],
      canonicalIds: new Set(['a', 'b', 'c']),
      local: []
    };
    const onRestoreCheckpoint = vi.fn();
    const { container } = render(
      <RevisionsPanel
        documentVersion={2}
        restorableCheckpointIds={new Set(['a', 'b'])}
        onRestoreCheckpoint={onRestoreCheckpoint}
        onBranchCheckpoint={vi.fn()}
        revisions={revisions}
      />
    );
    expect(revisionCount(revisions)).toBe(3);
    const reasons = [...container.querySelectorAll('.revision-reason')].map(
      (reason) => reason.textContent
    );
    expect(reasons).toEqual(['Save c', 'Save b', 'Save a']);
    expect(container.querySelector('.revision-row')).toHaveClass('latest');
    expect(screen.getByText('history only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore Save b' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Branch Save b into a new project' })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore Save a' }));
    expect(onRestoreCheckpoint).toHaveBeenCalledExactlyOnceWith(older);
  });

  // Design review I82/I87: a press on a row did nothing, Restore and Branch
  // were hover-only icons, and "not stored" was explained only in a title.
  it('opens a row to show its details and labelled actions without hover', async () => {
    const user = userEvent.setup();
    const older = checkpoint('a', 1);
    const unstored = checkpoint('c', 3);
    const onBranchCheckpoint = vi.fn();
    const { container } = render(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set(['a'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={onBranchCheckpoint}
        revisions={{
          visible: [older, unstored],
          canonicalIds: new Set(['a', 'c']),
          local: []
        }}
      />
    );
    expect(container.querySelector('[title]')).toBeNull();
    const row = screen.getByRole('button', { name: 'Save a' });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('.revision-row.is-open')).toHaveTextContent(
      'Restore returns to it (Undo reverts)'
    );
    expect(
      screen.getByRole('button', { name: 'Restore Save a' })
    ).toHaveTextContent('Restore');
    const branch = screen.getByRole('button', {
      name: 'Branch Save a into a new project'
    });
    expect(branch).toHaveTextContent('Branch');
    // Its actions act; they do not close the row.
    await user.click(branch);
    expect(onBranchCheckpoint).toHaveBeenCalledExactlyOnceWith(older);
    expect(row).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: 'Save c' }));
    expect(
      screen.getByText(/Model no longer stored, so it can’t be restored/)
    ).toBeVisible();
  });

  it('merges the save states stored on this device', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const document = createProjectDocument('Local', toUserId('owner'));
    const { result } = renderHook(() =>
      useRevisionCheckpoints({
        projectId: document.projectId,
        checkpoints: [],
        restorableCheckpointIds: new Set()
      })
    );
    expect(revisionCount(result.current)).toBe(0);
    const saved = createSavedRevision(document, 'Device milestone');
    await act(async () => {
      await saveLocalSaveStates([saved]);
    });
    await waitFor(() => expect(revisionCount(result.current)).toBe(1));
    expect(result.current.visible[0]?.reason).toBe('Device milestone');
    expect(result.current.canonicalIds.size).toBe(0);
    expect(result.current.local).toEqual(result.current.visible);
  });
  it('shows the L03 columns: a renamed save, its editor, device and storage', async () => {
    const user = userEvent.setup();
    const mine = {
      ...checkpoint('a', 1),
      name: 'Release candidate',
      author: { userId: 'user_me', name: 'Ada', device: 'Chrome on macOS' }
    };
    const theirs = {
      ...checkpoint('b', 2),
      author: { userId: 'user_other', name: 'Grace', device: 'Safari on iOS' }
    };
    const older = checkpoint('c', 3);
    const onRenameCheckpoint = vi.fn();
    const { container } = render(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set(['a', 'b'])}
        accountCheckpointIds={new Set(['a', 'b'])}
        currentUserId="user_me"
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        onRenameCheckpoint={onRenameCheckpoint}
        revisions={{
          visible: [mine, theirs, older],
          canonicalIds: new Set(['a', 'b', 'c']),
          local: [mine]
        }}
      />
    );
    const rows = [...container.querySelectorAll('.revision-row')];
    // Newest first: older (c), theirs (b), mine (a).
    expect(rows[2]?.querySelector('.revision-reason')).toHaveTextContent(
      'Release candidate'
    );
    expect(rows[2]?.querySelector('.revision-meta')).toHaveTextContent(
      'You · Chrome on macOS · Device and account'
    );
    expect(rows[1]?.querySelector('.revision-meta')).toHaveTextContent(
      'Grace · Safari on iOS · Account'
    );
    // A save from before authors were recorded shows only its storage.
    expect(rows[0]?.querySelector('.revision-editor')).toBeNull();
    expect(rows[0]?.querySelector('.revision-sync')).toHaveTextContent(
      'Not stored'
    );
    // The original name stays in the details.
    await user.click(screen.getByRole('button', { name: 'Release candidate' }));
    expect(rows[2]?.querySelector('.revision-details')).toHaveTextContent(
      'Saved as “Save a”'
    );
    // Rename in place: Escape keeps the name, Save renames.
    await user.click(
      screen.getByRole('button', { name: 'Rename Release candidate' })
    );
    const input = screen.getByRole('textbox', {
      name: 'Name for Release candidate'
    });
    await user.keyboard('{Escape}');
    expect(onRenameCheckpoint).not.toHaveBeenCalled();
    expect(input).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Rename Release candidate' })
    );
    const field = screen.getByRole('textbox', {
      name: 'Name for Release candidate'
    });
    await user.clear(field);
    await user.type(field, 'Shipped{Enter}');
    expect(onRenameCheckpoint).toHaveBeenCalledWith(mine, 'Shipped');
  });

  it('offers no rename where the project cannot be edited, or for a device-only save', async () => {
    const user = userEvent.setup();
    const deviceOnly = checkpoint('d', 1);
    const { rerender } = render(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set()}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        onRenameCheckpoint={vi.fn()}
        revisions={{
          visible: [deviceOnly],
          canonicalIds: new Set(),
          local: [deviceOnly]
        }}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Save d' }));
    expect(screen.queryByRole('button', { name: /^Rename/ })).toBeNull();
    rerender(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set()}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        revisions={{
          visible: [deviceOnly],
          canonicalIds: new Set(['d']),
          local: [deviceOnly]
        }}
      />
    );
    expect(screen.queryByRole('button', { name: /^Rename/ })).toBeNull();
  });
  it('previews a stored save that is not the current one, and marks it', async () => {
    const user = userEvent.setup();
    const older = checkpoint('a', 1);
    const current = checkpoint('b', 2);
    const unstored = checkpoint('c', 3);
    const onPreviewCheckpoint = vi.fn();
    const revisions = {
      visible: [older, current, unstored],
      canonicalIds: new Set(['a', 'b', 'c']),
      local: []
    };
    const { container, rerender } = render(
      <RevisionsPanel
        documentVersion={2}
        restorableCheckpointIds={new Set(['a', 'b'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        onPreviewCheckpoint={onPreviewCheckpoint}
        revisions={revisions}
      />
    );
    // Only the stored save that is not what the project already shows.
    expect(screen.getAllByRole('button', { name: /^Preview/ })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Preview Save a' }));
    expect(onPreviewCheckpoint).toHaveBeenCalledWith(older);
    rerender(
      <RevisionsPanel
        documentVersion={2}
        restorableCheckpointIds={new Set(['a', 'b'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        onPreviewCheckpoint={onPreviewCheckpoint}
        previewingCheckpointId="a"
        revisions={revisions}
      />
    );
    expect(
      container.querySelector('.revision-row.is-previewing')
    ).toHaveTextContent('Save a');
    expect(screen.queryByRole('button', { name: 'Preview Save a' })).toBeNull();
  });
  it('shows this device’s card for a save point in its details', async () => {
    const user = userEvent.setup();
    const saved = checkpoint('a', 1);
    const plain = checkpoint('b', 2);
    render(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set(['a', 'b'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        revisions={{
          visible: [saved, plain],
          canonicalIds: new Set(['a', 'b']),
          local: [],
          thumbnails: new Map([['a', 'data:image/webp;base64,AAAA']])
        }}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Save a' }));
    expect(
      screen.getByRole('img', { name: 'The model at Save a' })
    ).toHaveAttribute('src', 'data:image/webp;base64,AAAA');
    await user.click(screen.getByRole('button', { name: 'Save b' }));
    expect(
      screen.queryByRole('img', { name: 'The model at Save b' })
    ).toBeNull();
  });
  it('offers Compare for a stored save in the document', async () => {
    const user = userEvent.setup();
    const stored = checkpoint('a', 1);
    const unstored = checkpoint('b', 2);
    const onCompareCheckpoint = vi.fn();
    render(
      <RevisionsPanel
        documentVersion={9}
        restorableCheckpointIds={new Set(['a'])}
        onRestoreCheckpoint={vi.fn()}
        onBranchCheckpoint={vi.fn()}
        onCompareCheckpoint={onCompareCheckpoint}
        revisions={{
          visible: [stored, unstored],
          canonicalIds: new Set(['a', 'b']),
          local: []
        }}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Save b' }));
    expect(screen.queryByRole('button', { name: 'Compare Save b' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save a' }));
    await user.click(screen.getByRole('button', { name: 'Compare Save a' }));
    expect(onCompareCheckpoint).toHaveBeenCalledWith(stored);
  });
});

describe('RevisionsPanel syncOnce (the compact sheet)', () => {
  // Owner design review N9: every row of an unsynced project repeated
  // "This device" under its time.
  const onDevice = [checkpoint('a', 1), checkpoint('b', 2), checkpoint('c', 3)];
  const props = {
    documentVersion: 9,
    restorableCheckpointIds: new Set(['a', 'b', 'c']),
    onRestoreCheckpoint: vi.fn(),
    onBranchCheckpoint: vi.fn()
  };

  it('says where every save point is stored once, above the list', () => {
    const { container } = render(
      <RevisionsPanel
        {...props}
        syncOnce
        revisions={{
          visible: onDevice,
          canonicalIds: new Set(['a', 'b', 'c']),
          local: onDevice
        }}
      />
    );
    expect(container.querySelectorAll('.revision-sync')).toHaveLength(0);
    // No author recorded: nothing else to say under the time.
    expect(container.querySelectorAll('.revision-meta')).toHaveLength(0);
    expect(screen.getAllByText('All stored on this device')).toHaveLength(1);
  });

  it('keeps who saved it on each row, without a dangling separator', () => {
    const mine = {
      ...checkpoint('a', 1),
      author: { userId: 'user_me', name: 'Ada' }
    };
    const { container } = render(
      <RevisionsPanel
        {...props}
        currentUserId="user_me"
        syncOnce
        revisions={{
          visible: [mine],
          canonicalIds: new Set(['a']),
          local: [mine]
        }}
      />
    );
    expect(container.querySelector('.revision-meta')?.textContent).toBe('You');
  });

  it('keeps it on each row where the rows differ', () => {
    const { container } = render(
      <RevisionsPanel
        {...props}
        accountCheckpointIds={new Set(['a'])}
        syncOnce
        revisions={{
          visible: onDevice,
          canonicalIds: new Set(['a', 'b', 'c']),
          local: onDevice
        }}
      />
    );
    expect(
      [...container.querySelectorAll('.revision-sync')].map(
        (sync) => sync.textContent
      )
    ).toEqual(['This device', 'This device', 'Device and account']);
    expect(container.querySelector('.revision-sync-note')).toBeNull();
  });

  // Review of #2712: the account's answer arriving while a name was being
  // typed took the note away, the list remounted, and the draft was lost.
  it('keeps a name being typed as the note comes and goes', async () => {
    const user = userEvent.setup();
    const revisions = {
      visible: onDevice,
      canonicalIds: new Set(['a', 'b', 'c']),
      local: onDevice
    };
    const { container, rerender } = render(
      <RevisionsPanel
        {...props}
        onRenameCheckpoint={vi.fn()}
        syncOnce
        revisions={revisions}
      />
    );
    expect(container.querySelector('.revision-sync-note')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save a' }));
    await user.click(screen.getByRole('button', { name: 'Rename Save a' }));
    const field = screen.getByRole('textbox', { name: 'Name for Save a' });
    await user.clear(field);
    await user.type(field, 'Half typed');
    rerender(
      <RevisionsPanel
        {...props}
        accountCheckpointIds={new Set(['a'])}
        onRenameCheckpoint={vi.fn()}
        syncOnce
        revisions={revisions}
      />
    );
    expect(container.querySelector('.revision-sync-note')).toBeNull();
    const after = screen.getByRole('textbox', { name: 'Name for Save a' });
    expect(after).toBe(field);
    expect(after).toHaveValue('Half typed');
    // And back, once every row is in the account too.
    rerender(
      <RevisionsPanel
        {...props}
        accountCheckpointIds={new Set(['a', 'b', 'c'])}
        onRenameCheckpoint={vi.fn()}
        syncOnce
        revisions={revisions}
      />
    );
    expect(container.querySelector('.revision-sync-note')).toHaveTextContent(
      'All stored on this device and in your account'
    );
    expect(
      screen.getByRole('textbox', { name: 'Name for Save a' })
    ).toHaveValue('Half typed');
  });

  it('says nothing in the dock while every save is only on this device', () => {
    const { container } = render(
      <RevisionsPanel
        {...props}
        revisions={{
          visible: onDevice,
          canonicalIds: new Set(['a', 'b', 'c']),
          local: onDevice
        }}
      />
    );
    expect(container.querySelectorAll('.revision-sync')).toHaveLength(0);
    expect(container.querySelector('.revision-sync-note')).toBeNull();
  });
});

describe('the actions of a row in its menu', () => {
  const saves = [checkpoint('a', 1), checkpoint('b', 2)];
  function renderRows() {
    const actions = {
      onRestoreCheckpoint: vi.fn(),
      onBranchCheckpoint: vi.fn(),
      onPreviewCheckpoint: vi.fn(),
      onRenameCheckpoint: vi.fn()
    };
    render(
      <RevisionsPanel
        documentVersion={2}
        restorableCheckpointIds={new Set(['a', 'b'])}
        {...actions}
        revisions={{
          visible: saves,
          canonicalIds: new Set(['a', 'b']),
          local: []
        }}
      />
    );
    return actions;
  }

  it('opens on a right-click with what the row can do', async () => {
    const user = userEvent.setup();
    const actions = renderRows();
    const row = screen.getByRole('button', { name: 'Save a' });
    await user.pointer({ target: row, keys: '[MouseRight]' });
    const labels = screen
      .getAllByRole('menuitem')
      .map((item) => item.textContent);
    expect(labels).toEqual([
      'Preview',
      'Restore',
      'Branch into a new project',
      'Rename'
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Restore' }));
    expect(actions.onRestoreCheckpoint).toHaveBeenCalledWith(saves[0]);

    // The save point the document is on has nothing to go back to.
    await user.pointer({
      target: screen.getByRole('button', { name: 'Save b' }),
      keys: '[MouseRight]'
    });
    expect(screen.queryByRole('menuitem', { name: 'Restore' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(screen.getByLabelText('Name for Save b')).toHaveFocus();
  });

  it('is one More button under a finger, without opening the row', async () => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query === '(pointer: coarse)',
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {}
        }) as unknown as MediaQueryList
    );
    const user = userEvent.setup();
    const actions = renderRows();
    expect(screen.queryByRole('button', { name: 'Restore Save a' })).toBeNull();
    await user.click(
      screen.getByRole('button', { name: 'More actions for Save a' })
    );
    expect(screen.getByRole('button', { name: 'Save a' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    await user.click(screen.getByRole('menuitem', { name: 'Preview' }));
    expect(actions.onPreviewCheckpoint).toHaveBeenCalledWith(saves[0]);
  });
});
