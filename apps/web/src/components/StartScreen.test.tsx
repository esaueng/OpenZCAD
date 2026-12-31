import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { describeProject } from '../lib/projectProperties';
import { DEMO_DEFINITIONS } from '../lib/demoDefinitions';
import { LIBRARY_EMPTY_STORAGE_KEY } from '../lib/libraryLayout';
import {
  ACCOUNT_SHAPE_HINT_STORAGE_KEY,
  rememberAccountShape
} from '../lib/accountShapeHint';
import {
  CUTE_PART_ADJECTIVES,
  CUTE_PART_ANIMALS,
  isCutePartName
} from '../lib/cutePartName';
import type { ComponentProps } from 'react';
import { StrictMode } from 'react';
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  onTestFinished
} from 'vitest';
import {
  PROJECT_STORAGE_FORMAT_E2EE_V1,
  toProjectId,
  type AccountStorageUsage,
  type ProjectSummary
} from '@openzcad/shared';
import {
  formatLastEdited,
  formatRecoveryDate,
  LibrarySelectionBar,
  StartScreen
} from './StartScreen';
import { localStorageEncryptedProjectPins } from '../lib/e2ee/encryptedProjectPins';
import { useAccountStorageUsage } from './StorageUsagePanel';

// The selection bar loads on demand; the library warms it once idle. Load it
// up front so a selection here draws it in the same render, as warmed.
beforeAll(() => LibrarySelectionBar.preload());

// An encrypted project's properties check the assistant consent against the
// account; nothing here signs in, so the check would reach for a server.
vi.mock('./assistant/AssistantConsentSummary', () => ({
  AssistantConsentSummary: () => 'Checked elsewhere'
}));

const localProject: ProjectSummary = {
  projectId: toProjectId('project_local'),
  name: 'Local bracket',
  revisionCount: 1,
  updatedAt: '2026-08-04T12:00:00.000Z'
};

function startScreenProps(
  overrides: Partial<ComponentProps<typeof StartScreen>> = {}
): ComponentProps<typeof StartScreen> {
  return {
    projects: [localProject],
    status: '',
    busy: false,
    demos: [],
    defaultUnits: 'mm',
    onCreate: vi.fn(),
    onOpen: vi.fn(),
    onOpenDemo: vi.fn(),
    onCopyDemo: vi.fn(),
    onResetDemo: vi.fn().mockResolvedValue(null),
    onOpenSettings: vi.fn(),
    onDuplicate: vi.fn(),
    loadProperties: vi.fn().mockResolvedValue(null),
    cloudProjectIds: new Set(),
    accountProjectListReached: true,
    conflictedProjectIds: new Set(),
    signedIn: true,
    onSaveToAccount: vi.fn(),
    onSaveAllToAccount: vi.fn(),
    syncRun: null,
    onRetrySync: vi.fn(),
    onDismissSyncRun: vi.fn(),
    onMoveToShelf: vi.fn(),
    onTogglePin: vi.fn(),
    onReorder: vi.fn(),
    onDeleteForever: vi.fn(),
    onEmptyTrash: vi.fn(),
    loadThumbnail: vi.fn().mockResolvedValue(undefined),
    publishThumbnail: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

function renderStartScreen(
  overrides: Partial<ComponentProps<typeof StartScreen>> = {}
) {
  return render(<StartScreen {...startScreenProps(overrides)} />);
}

// The library keeps its view and scroll per tab; each test starts afresh.
afterEach(() => {
  sessionStorage.removeItem('openzcad.start.view');
  sessionStorage.removeItem('openzcad.start.scroll');
  sessionStorage.removeItem('openzcad.start.draft');
});

describe('the library page', () => {
  it('marks the projects as its main landmark', () => {
    renderStartScreen();
    expect(screen.getByRole('main')).toContainElement(
      screen.getByRole('tabpanel')
    );
  });
});

describe('StartScreen properties', () => {
  it('loads details only on demand and returns focus to the card action button', async () => {
    const onOpen = vi.fn();
    const doc = createProjectDocument(localProject.name, toUserId('user_test'));
    const loadProperties = vi
      .fn()
      .mockResolvedValue(describeProject(doc, 'device'));
    renderStartScreen({ loadProperties, onOpen });
    const actions = screen.getByRole('button', {
      name: `Actions for ${localProject.name}`
    });
    fireEvent.click(actions);
    expect(loadProperties).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Project properties'
    });
    await waitFor(() =>
      expect(within(dialog).getByText('Project data size')).toBeInTheDocument()
    );
    expect(loadProperties).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(within(dialog).getByText(localProject.name)).toBeInTheDocument();
    expect(within(dialog).getByText('This device only')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Encryption').nextElementSibling
    ).toHaveTextContent('Not encrypted');
    expect(within(dialog).getByText('Millimeters (mm)')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions).toHaveFocus();
  });

  /**
   * The dialog keeps the summary it opened with; the encryption row read
   * its format there, so a migration finishing (or reversing) while it was
   * open left the row stating the old protection.
   */
  it('states the current listing’s encryption, not the one it opened with', async () => {
    const props = startScreenProps({
      cloudProjectIds: new Set([localProject.projectId])
    });
    const { rerender } = render(<StartScreen {...props} />);
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Project properties'
    });
    const value = () =>
      within(dialog).getByText('Encryption').nextElementSibling;
    expect(value()).toHaveTextContent('Not end-to-end encrypted');
    rerender(
      <StartScreen
        {...props}
        projects={[
          { ...localProject, storageFormat: PROJECT_STORAGE_FORMAT_E2EE_V1 }
        ]}
      />
    );
    expect(value()).toHaveTextContent('End-to-end encrypted');
    expect(value()).not.toHaveTextContent('Not');
  });

  it.each([
    [true, 'Sign in to check'],
    [false, 'This device only']
  ])(
    'signed out with sign-in available %s, the account copy reads "%s"',
    async (signInAvailable, expected) => {
      renderStartScreen({ signedIn: false, signInAvailable });
      fireEvent.click(
        screen.getByRole('button', { name: `Actions for ${localProject.name}` })
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Project properties'
      });
      expect(
        within(dialog).getByText('Account copy').nextElementSibling
      ).toHaveTextContent(expected);
    }
  );

  it('keeps summary details and a retry action available after a failed load', async () => {
    const loadProperties = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(
        describeProject(
          createProjectDocument(localProject.name, toUserId('user_test')),
          'device'
        )
      );
    renderStartScreen({ loadProperties, accountProjectListReached: false });
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    await screen.findByRole('alert');
    expect(
      screen.getByText('Unknown — account listing unavailable')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Project data size');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['archived', 'deleted'] as const)(
    'offers properties on the %s shelf',
    async (status) => {
      renderStartScreen({
        projects: [
          {
            ...localProject,
            organization: { status, pinned: false, sortOrder: 0 }
          }
        ]
      });
      fireEvent.click(
        screen.getByRole('tab', {
          name: status === 'archived' ? /Archive/ : /Trash/
        })
      );
      fireEvent.click(
        screen.getByRole('button', { name: `Actions for ${localProject.name}` })
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
      expect(
        await screen.findByRole('dialog', { name: 'Project properties' })
      ).toBeInTheDocument();
      await screen.findByRole('alert');
    }
  );

  it('ignores a late response after closing and opening another project', async () => {
    let finishFirst!: (value: ReturnType<typeof describeProject>) => void;
    const second = {
      ...localProject,
      projectId: toProjectId('second'),
      name: 'Second part'
    };
    const loadProperties = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          })
      )
      .mockResolvedValueOnce(
        describeProject(
          createProjectDocument(second.name, toUserId('user_test'), 'inch'),
          'account'
        )
      );
    renderStartScreen({ projects: [localProject, second], loadProperties });
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Close project properties' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${second.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    await screen.findByText('Inches (in)');
    await act(async () =>
      finishFirst(
        describeProject(
          createProjectDocument(localProject.name, toUserId('user_test')),
          'device'
        )
      )
    );
    expect(screen.getByText('Inches (in)')).toBeInTheDocument();
    expect(screen.queryByText('Millimeters (mm)')).toBeNull();
  });
});

describe('StartScreen new part suggestion', () => {
  it('suggests a generated name without focusing the field', () => {
    renderStartScreen();

    const input = screen.getByLabelText<HTMLInputElement>('Project name');
    // Opening or reloading the library must not drop the caret into the
    // name field: typing should not land there until the user picks it.
    expect(input).not.toHaveFocus();
    expect(input).not.toHaveValue('New Part');
  });

  it('retains the suggestion on remount and generates a new one after creation', () => {
    let sample = 0;
    const getRandomValues = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint32Array) {
          array[0] = sample;
          sample += 1;
        }
        return array;
      });

    const first = renderStartScreen();
    const firstName =
      screen.getByLabelText<HTMLInputElement>('Project name').value;
    first.unmount();
    const second = renderStartScreen();

    expect(screen.getByLabelText('Project name')).toHaveValue(firstName);
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(sessionStorage.getItem('openzcad.start.draft')).toBeNull();
    second.unmount();
    renderStartScreen();
    expect(screen.getByLabelText('Project name')).not.toHaveValue(firstName);
    getRandomValues.mockRestore();
  });
});

describe('StartScreen launch form', () => {
  it('does not create the part from the Enter that commits an IME composition', () => {
    // CJK input commits a composition with Enter; creating on that keystroke
    // left the start screen with a half-typed name.
    const onCreate = vi.fn();
    renderStartScreen({ onCreate });
    const input = screen.getByLabelText('Project name');

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    // Safari sends the committing Enter after compositionend, marked by 229.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it('names the units select by its visible label', () => {
    renderStartScreen();

    expect(screen.getByRole('combobox', { name: 'Units' })).toHaveValue('mm');
  });
});

describe('StartScreen keyboard', () => {
  const parts = ['Alpha', 'Bravo', 'Charlie'].map(
    (name, index): ProjectSummary => ({
      ...localProject,
      projectId: toProjectId(`project_${name.toLowerCase()}`),
      name,
      organization: { status: 'active', pinned: false, sortOrder: index }
    })
  );

  function archived(project: ProjectSummary): ProjectSummary {
    return {
      ...project,
      organization: { status: 'archived', pinned: false, sortOrder: 0 }
    };
  }

  it('moves focus into the tile menu, around it with the arrow keys, and back to its button on Escape', () => {
    renderStartScreen();
    const opener = screen.getByRole('button', {
      name: `Actions for ${localProject.name}`
    });

    fireEvent.click(opener);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    const first = items[0]!;
    const last = items.at(-1)!;
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'ArrowDown' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Home' });
    expect(first).toHaveFocus();

    // The focused item unmounts with the menu; focus used to fall to <body>.
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('opens the tile menu from its button with the arrow keys and leaves it with Tab', () => {
    renderStartScreen();
    const opener = screen.getByRole('button', {
      name: `Actions for ${localProject.name}`
    });

    fireEvent.keyDown(opener, { key: 'ArrowUp' });
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.at(-1)).toHaveFocus();
    // Not tab stops: Tab leaves the menu instead of walking its items.
    for (const item of items) {
      expect(item).toHaveAttribute('tabindex', '-1');
    }

    fireEvent.keyDown(items.at(-1)!, { key: 'Tab', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(opener).toHaveFocus();

    fireEvent.keyDown(opener, { key: 'ArrowDown' });
    expect(
      within(screen.getByRole('menu')).getAllByRole('menuitem')[0]
    ).toHaveFocus();
  });

  it('hands focus to the next part, then the previous, then the heading as parts leave the shelf', () => {
    const onMoveToShelf = vi.fn();
    const [alpha, bravo, charlie] = parts as [
      ProjectSummary,
      ProjectSummary,
      ProjectSummary
    ];
    // Signed out, so no device-only badge leads the tiles' names.
    const props = { onMoveToShelf, signedIn: false };
    const { rerender } = renderStartScreen({ ...props, projects: parts });
    // App persists the move, then hands the shelf its new listing.
    const show = (projects: ProjectSummary[]) =>
      rerender(<StartScreen {...startScreenProps({ ...props, projects })} />);
    const archive = (project: ProjectSummary) => {
      fireEvent.click(
        screen.getByRole('button', { name: `Actions for ${project.name}` })
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
      expect(onMoveToShelf).toHaveBeenLastCalledWith(project, 'archived');
    };

    archive(bravo);
    show([alpha, archived(bravo), charlie]);
    expect(screen.getByRole('button', { name: /^Charlie/ })).toHaveFocus();

    archive(charlie);
    show([alpha, archived(bravo), archived(charlie)]);
    expect(screen.getByRole('button', { name: /^Alpha/ })).toHaveFocus();

    archive(alpha);
    show(parts.map(archived));
    expect(
      screen.getByRole('heading', { level: 2, name: 'Projects' })
    ).toHaveFocus();
  });

  it('leaves focus alone when a move did not take the part off the shelf', () => {
    renderStartScreen();
    const opener = screen.getByRole('button', {
      name: `Actions for ${localProject.name}`
    });

    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    // A failed move keeps the tile; focus waits on its menu button.
    expect(opener).toHaveFocus();
  });

  it('makes the shelf tabs one tab stop that the arrow keys move along', () => {
    renderStartScreen();
    const tabs = screen.getAllByRole('tab');
    const panel = screen.getByRole('tabpanel');

    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAccessibleName('Projects 1');

    fireEvent.keyDown(tabs[0]!, { key: 'ArrowDown' });
    const archive = screen.getByRole('tab', { name: 'Archive 0' });
    expect(archive).toHaveFocus();
    expect(archive).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Archive 0');

    fireEvent.keyDown(archive, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Trash 0' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Trash 0' }), {
      key: 'ArrowRight'
    });
    expect(screen.getByRole('tab', { name: 'Projects 1' })).toHaveFocus();
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([
      0, -1, -1
    ]);
  });
});

describe('StartScreen shelf wording', () => {
  it('says where the parts went when the Projects shelf is empty but the library is not', () => {
    renderStartScreen({
      projects: [
        {
          ...localProject,
          organization: { status: 'archived', pinned: false, sortOrder: 0 }
        }
      ]
    });

    expect(screen.queryByText('No projects yet')).toBeNull();
    expect(screen.queryByText('nothing saved yet')).toBeNull();
    expect(screen.getByText('none on this shelf')).toBeInTheDocument();
    expect(
      screen.getByText('All your projects are in Archive.')
    ).toBeInTheDocument();
  });

  it('calls an empty trash the trash, like every other trash control', () => {
    renderStartScreen();

    fireEvent.click(screen.getByRole('tab', { name: /^Trash/ }));
    expect(screen.getByText('the trash is empty')).toBeInTheDocument();
    expect(screen.getByText('Nothing in the trash.')).toBeInTheDocument();
    expect(screen.queryByText(/recycle bin/)).toBeNull();
  });

  it('names the trash footer actions after their part', () => {
    const onDeleteForever = vi.fn();
    renderStartScreen({
      onDeleteForever,
      projects: [
        {
          ...localProject,
          organization: {
            status: 'deleted',
            pinned: false,
            sortOrder: 0,
            deletedAt: new Date().toISOString()
          }
        }
      ]
    });

    fireEvent.click(screen.getByRole('tab', { name: /^Trash/ }));
    expect(
      screen.getByRole('button', { name: `Restore ${localProject.name}` })
    ).toHaveTextContent('Restore');
    fireEvent.click(
      screen.getByRole('button', {
        name: `Delete ${localProject.name} forever`
      })
    );
    expect(onDeleteForever).toHaveBeenCalledOnce();
  });
});

describe('StartScreen library discovery', () => {
  it('keeps local cards hidden until the account folder scope is known', () => {
    const key = 'openzcad.library.folders.v1:reload-user';
    localStorage.setItem(
      key,
      JSON.stringify({
        folders: [
          {
            id: 'fixtures',
            name: 'Fixtures',
            projectIds: [localProject.projectId],
            pinned: true,
            createdAt: '2026-10-30T12:00:00Z'
          }
        ]
      })
    );
    const props = startScreenProps({
      loading: true,
      busy: true,
      scopePending: true
    });
    const { container, rerender } = render(<StartScreen {...props} />);
    expect(
      container.querySelector('.start-tile-project:not(.start-tile-folder)')
    ).toBeNull();
    rerender(
      <StartScreen
        {...props}
        scopePending={false}
        folderAccountId="reload-user"
      />
    );
    expect(
      screen.getByRole('button', { name: 'Open folder Fixtures, 1 project' })
    ).toBeInTheDocument();
    expect(
      container.querySelector('.start-tile-project:not(.start-tile-folder)')
    ).toBeNull();
    localStorage.removeItem(key);
  });

  it.each(['custom', 'edited', 'name'])(
    'reserves folder tiles rather than their hidden members with %s sorting',
    (sort) => {
      sessionStorage.setItem('openzcad.start.view', JSON.stringify({ sort }));
      const key = 'openzcad.library.folders.v1:device';
      localStorage.setItem(
        key,
        JSON.stringify({
          folders: [
            {
              id: 'fixtures',
              name: 'Fixtures',
              projectIds: [localProject.projectId, 'second'],
              pinned: true,
              createdAt: '2026-10-30T12:00:00Z'
            }
          ]
        })
      );
      const { unmount } = renderStartScreen({
        projects: [
          localProject,
          { ...localProject, projectId: toProjectId('second') },
          { ...localProject, projectId: toProjectId('loose') }
        ]
      });
      unmount();
      const { container } = renderStartScreen({
        projects: [],
        loading: true,
        busy: true
      });
      expect(
        container.querySelectorAll('.start-tile-placeholder')
      ).toHaveLength(2);
      // Pinned and the rest as two unlabelled placeholder grids, as when
      // loaded.
      expect(
        container.querySelectorAll(
          '.start-body > .start-tile-grid[aria-hidden="true"]'
        )
      ).toHaveLength(2);
      expect(container.querySelector('.start-shelf-group')).toBeNull();
      localStorage.removeItem(key);
    }
  );

  it('selects the suggested name on focus until someone types over it', () => {
    // 14 Nov 2026: typing a name into the field landed inside "Lucky
    // Quokka", so the suggestions were kept rather than cleared.
    const { unmount } = renderStartScreen();
    const field = screen.getByLabelText<HTMLInputElement>('Project name');
    const suggestion = field.value;
    fireEvent.focus(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(suggestion.length);
    fireEvent.change(field, { target: { value: 'Pump housing' } });
    fireEvent.blur(field);
    field.setSelectionRange(4, 4);
    fireEvent.focus(field);
    expect(field.selectionStart).toBe(4);
    expect(field.selectionEnd).toBe(4);
    unmount();
    // A typed draft restored on return stays a typed name.
    renderStartScreen();
    const restored = screen.getByLabelText<HTMLInputElement>('Project name');
    expect(restored).toHaveValue('Pump housing');
    restored.setSelectionRange(2, 2);
    fireEvent.focus(restored);
    expect(restored.selectionEnd).toBe(2);
  });

  it('still selects a suggestion restored from the draft', () => {
    const first = renderStartScreen();
    const suggestion =
      screen.getByLabelText<HTMLInputElement>('Project name').value;
    first.unmount();
    renderStartScreen();
    const field = screen.getByLabelText<HTMLInputElement>('Project name');
    expect(field).toHaveValue(suggestion);
    fireEvent.focus(field);
    expect(field.selectionEnd).toBe(suggestion.length);
    expect(field.selectionStart).toBe(0);
  });

  it('suggests a fresh name on reload but keeps the units', () => {
    // 15 Nov 2026: a reload restored the same suggestion every time. Every
    // draw lands on the earlier suggestion, which is avoided all the same.
    const gentle = CUTE_PART_ADJECTIVES.indexOf('Gentle');
    const panda = CUTE_PART_ANIMALS.indexOf('Panda');
    let draw = 0;
    const getRandomValues = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint32Array) {
          array[0] = draw % 2 === 0 ? gentle : panda;
          draw += 1;
        }
        return array;
      });
    try {
      // A draft from an earlier page load.
      sessionStorage.setItem(
        'openzcad.start.draft',
        JSON.stringify({
          name: 'Gentle Panda',
          units: 'inch',
          suggested: true,
          page: 'an-earlier-load'
        })
      );
      renderStartScreen({ projects: [] });
      const field = screen.getByLabelText<HTMLInputElement>('Project name');
      expect(field).not.toHaveValue('Gentle Panda');
      expect(isCutePartName(field.value)).toBe(true);
      expect(screen.getByLabelText('Units')).toHaveValue('inch');
    } finally {
      getRandomValues.mockRestore();
    }
  });

  it('keeps the suggestion across a StrictMode remount', () => {
    // StrictMode runs state initialisers twice; the kept suggestion has to
    // be the one the draft records.
    const first = render(
      <StrictMode>
        <StartScreen {...startScreenProps({ projects: [] })} />
      </StrictMode>
    );
    const suggestion =
      screen.getByLabelText<HTMLInputElement>('Project name').value;
    first.unmount();
    render(
      <StrictMode>
        <StartScreen {...startScreenProps({ projects: [] })} />
      </StrictMode>
    );
    expect(screen.getByLabelText('Project name')).toHaveValue(suggestion);
  });

  it('moves a suggestion off a name the library turns out to use', () => {
    const getRandomValues = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint32Array) array[0] = 0;
        return array;
      });
    try {
      // Every draw lands on the first pair until the library says it is
      // taken; the suggestion then walks to a free one. The field has focus
      // meanwhile, and the replacement stays selected for typing over.
      const { rerender } = renderStartScreen({ projects: [] });
      const field = screen.getByLabelText<HTMLInputElement>('Project name');
      const first = field.value;
      field.focus();
      fireEvent.focus(field);
      rerender(
        <StartScreen
          {...startScreenProps({
            projects: [{ ...localProject, name: first.toUpperCase() }]
          })}
        />
      );
      expect(field.value).not.toBe(first);
      expect(isCutePartName(field.value)).toBe(true);
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(field.value.length);
      expect(
        screen.queryByText(/You already have a project called/)
      ).toBeNull();
    } finally {
      getRandomValues.mockRestore();
    }
  });

  it('restores the unfinished project name and units on reload without adopting a later default', () => {
    const { unmount } = renderStartScreen();
    fireEvent.change(screen.getByLabelText('Project name'), {
      target: { value: 'My unfinished bracket' }
    });
    fireEvent.change(screen.getByLabelText('Units'), {
      target: { value: 'inch' }
    });
    unmount();
    const { rerender } = renderStartScreen({ defaultUnits: 'mm' });
    expect(screen.getByLabelText('Project name')).toHaveValue(
      'My unfinished bracket'
    );
    expect(screen.getByLabelText('Units')).toHaveValue('inch');
    rerender(<StartScreen {...startScreenProps({ defaultUnits: 'cm' })} />);
    expect(screen.getByLabelText('Units')).toHaveValue('inch');
  });

  it.each(['grid', 'list'])(
    'keeps a known-empty %s shelf empty while discovery is pending',
    (layout) => {
      sessionStorage.clear();
      localStorage.setItem('openzcad.start.layout', layout);
      const { unmount } = renderStartScreen({ projects: [] });
      unmount();
      const { container } = renderStartScreen({
        projects: [],
        loading: true,
        busy: true
      });
      expect(
        screen.getByRole('status', { name: 'Loading library' })
      ).toBeVisible();
      expect(
        container.querySelectorAll('.start-tile-placeholder')
      ).toHaveLength(0);
      expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
      localStorage.removeItem('openzcad.start.layout');
      sessionStorage.clear();
    }
  );
  it.each(['grid', 'list'])(
    'reserves pinned groups, recovery footers and toolbar in %s layout',
    (layout) => {
      sessionStorage.clear();
      localStorage.setItem('openzcad.start.layout', layout);
      const pinned = {
        ...localProject,
        name: 'Pinned part',
        organization: { status: 'active' as const, pinned: true, sortOrder: 0 }
      };
      const projects = [
        pinned,
        {
          ...localProject,
          projectId: toProjectId('regular'),
          name: 'Regular part'
        },
        {
          ...localProject,
          projectId: toProjectId('recovery'),
          name: 'Pinned part (Recovery)'
        }
      ];
      const { unmount } = renderStartScreen({
        projects,
        recoveryCopies: new Map([['recovery', pinned.projectId]])
      });
      unmount();
      const { container } = renderStartScreen({
        projects: [],
        loading: true,
        busy: true
      });
      expect(
        container.querySelectorAll(
          '.start-body > .start-tile-grid[aria-hidden="true"]'
        )
      ).toHaveLength(2);
      expect(container.querySelector('.start-shelf-group')).toBeNull();
      expect(
        container.querySelectorAll('.start-tile-placeholder')
      ).toHaveLength(3);
      // Only a list row grows by a copies line; a card keeps a corner count.
      expect(
        container.querySelectorAll('.start-tile-placeholder .start-tile-copies')
      ).toHaveLength(layout === 'list' ? 1 : 0);
      expect(
        screen.getByRole('group', { name: 'Show projects' })
      ).toBeVisible();
      expect(screen.getByLabelText('Sort projects')).toBeDisabled();
      expect(
        container.querySelectorAll('.start-tile-grid.is-list')
      ).toHaveLength(layout === 'list' ? 2 : 0);
      localStorage.removeItem('openzcad.start.layout');
      sessionStorage.clear();
    }
  );
  it('sizes the cards for the whole shelf, not for what a filter leaves', () => {
    // The placeholders of a reload into a filter stand for the filtered list
    // alone: counting them drew 216px cards that loaded at 180px.
    const projects = ['a', 'b', 'c'].map((id, index) => ({
      ...localProject,
      projectId: toProjectId(id),
      name: `Part ${id}`,
      organization: {
        status: 'active' as const,
        pinned: index === 0,
        sortOrder: index
      }
    }));
    const tiles = (container: HTMLElement) =>
      container
        .querySelector<HTMLElement>('.start-body')!
        .style.getPropertyValue('--start-shelf-tiles');
    const { container, unmount } = renderStartScreen({ projects });
    expect(tiles(container)).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: /^Pinned/ }));
    expect(container.querySelectorAll('.start-tile-project')).toHaveLength(1);
    expect(tiles(container)).toBe('3');
    unmount();
    const reload = renderStartScreen({
      projects: [],
      loading: true,
      busy: true
    });
    expect(
      reload.container.querySelectorAll('.start-tile-placeholder')
    ).toHaveLength(1);
    expect(tiles(reload.container)).toBe('3');
    sessionStorage.clear();
  });
  it('counts a search in its field and says what the other shelves hold', () => {
    renderStartScreen({
      projects: [
        { ...localProject, projectId: toProjectId('p_a'), name: 'Bracket' },
        { ...localProject, projectId: toProjectId('p_b'), name: 'Lid' },
        {
          ...localProject,
          projectId: toProjectId('p_c'),
          name: 'Old bracket',
          organization: { status: 'archived', pinned: false, sortOrder: 0 }
        }
      ]
    });
    const field = screen.getByLabelText('Search projects');
    fireEvent.change(field, { target: { value: 'lid' } });
    expect(screen.getByText('1 of 2')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show' })).toBeNull();
    // The tabs beside it keep their place while it is typed in.
    expect(screen.getByRole('group', { name: 'Show projects' })).toBeVisible();

    fireEvent.change(field, { target: { value: 'old' } });
    expect(screen.getByText('1 match in Archive')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByRole('tab', { name: /^Archive/ })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(field).toHaveValue('old');
    expect(screen.getByText('Old bracket')).toBeVisible();
  });

  it('goes to the search on / and Ctrl+K, but not while typing', () => {
    renderStartScreen({
      projects: [
        { ...localProject, projectId: toProjectId('p_a'), name: 'Bracket' }
      ]
    });
    const field = screen.getByLabelText('Search projects');
    const name = screen.getByLabelText('Project name');
    name.focus();
    fireEvent.keyDown(name, { key: '/' });
    expect(name).toHaveFocus();
    fireEvent.keyDown(name, { key: 'k', ctrlKey: true });
    expect(field).toHaveFocus();
    field.blur();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(field).toHaveFocus();
  });

  // The first visit flashed ten placeholder projects, then moved the page
  // about as the empty library took their place.
  it('draws a first visit as the empty library from its first frame', () => {
    localStorage.setItem(LIBRARY_EMPTY_STORAGE_KEY, '1');
    onTestFinished(() => localStorage.removeItem(LIBRARY_EMPTY_STORAGE_KEY));
    const { container } = renderStartScreen({
      projects: [],
      signedIn: false,
      accountProjectListReached: false,
      loading: true,
      busy: true
    });
    expect(container.querySelector('.start-screen')).toHaveClass('is-fresh');
    expect(container.querySelector('.start-tile-placeholder')).toBeNull();
    // The box, and nothing in it: that the library is empty is not known yet.
    expect(
      container.querySelector('.start-empty.is-pending')
    ).toBeEmptyDOMElement();
    expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Search projects')).toBeNull();
  });

  it('keeps unknown parts and account state out of the first-run layout', () => {
    // Signed in here before: the account's projects may be on their way.
    rememberAccountShape({ signedIn: true });
    onTestFinished(() =>
      localStorage.removeItem(ACCOUNT_SHAPE_HINT_STORAGE_KEY)
    );
    const { container } = renderStartScreen({
      projects: [],
      signedIn: false,
      accountProjectListReached: false,
      loading: true,
      busy: true
    });

    expect(
      screen.getByRole('status', { name: 'Loading library' })
    ).toBeVisible();
    expect(container.querySelector('.start-screen')).not.toHaveClass(
      'is-fresh'
    );
    expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
    expect(screen.queryByText('On this device only')).not.toBeInTheDocument();
    expect(screen.getByText('Checking account…')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Projects …' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'New project' })).toBeDisabled();
    expect(screen.getByLabelText('Search projects')).toBeVisible();
  });

  it('shows first-run guidance only once discovery confirms an empty library', () => {
    const { container } = renderStartScreen({
      projects: [],
      signedIn: false
    });

    expect(container.querySelector('.start-screen')).toHaveClass('is-fresh');
    expect(screen.getByText('No projects yet')).toBeVisible();
    expect(screen.getByText('On this device only')).toBeVisible();
    expect(
      screen.queryByRole('status', { name: 'Loading library' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New project' })).toBeEnabled();
  });

  it('keeps the first-run prompt under a Shared filter left from the phone layout', () => {
    // The preview check: Shared chosen in the compact library, then Full
    // layout, where an empty shelf shows no filter tabs to leave it by.
    sessionStorage.setItem(
      'openzcad.start.view',
      JSON.stringify({ shelf: 'active', filter: 'shared' })
    );
    renderStartScreen({ projects: [], signedIn: false });
    expect(screen.getByText('No projects yet')).toBeVisible();
    expect(screen.queryByText('Nothing shared yet')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Create a project' })
    ).toBeVisible();
  });

  it('keeps one primary action while the empty shelf offers the first project', () => {
    // UI review, 12 Nov 2026: New project and Create a project
    // were both the page's blue button.
    const { unmount } = renderStartScreen({ projects: [], signedIn: false });
    expect(
      screen.getByRole('button', { name: 'Create a project' })
    ).toHaveClass('primary');
    const launch = screen.getByRole('button', { name: 'New project' });
    expect(launch).toHaveClass('secondary');
    expect(launch).not.toHaveClass('primary');
    expect(document.querySelectorAll('.start-screen .primary')).toHaveLength(1);
    unmount();

    // With projects on the shelf there is no prompt, and opening one leads:
    // New project rests (design choice 5, 31 Dec 2026).
    renderStartScreen();
    expect(
      screen.queryByRole('button', { name: 'Create a project' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New project' })).toHaveClass(
      'secondary'
    );
    expect(document.querySelectorAll('.start-screen .primary')).toHaveLength(0);
  });

  const oneColumn = () => {
    const { matchMedia } = window;
    window.matchMedia = (query) =>
      ({
        ...matchMedia.call(window, query),
        matches: query === '(max-width: 900px)',
        addEventListener() {},
        removeEventListener() {}
      }) as MediaQueryList;
    onTestFinished(() => {
      window.matchMedia = matchMedia;
    });
  };

  describe('Model library photos', () => {
    const row = () =>
      screen.queryByRole('region', { name: 'From the Model library' });

    it('link each photo to its model, after the examples', () => {
      renderStartScreen({ projects: [], showModelLibrary: true });
      const links = within(row()!).getAllByRole('link');
      expect(
        links.map((link) => [link.textContent, link.getAttribute('href')])
      ).toEqual([
        ['Hammer Holder Wall Mount', '/models/hammer-holder-wall-mount'],
        ['Apple TV 4K Wall Mount', '/models/apple-tv-4k-wall-mount'],
        ['Walking Stick Foot', '/models/walking-stick-foot'],
        ['Easy Classic Clothes Pin', '/models/easy-classic-clothes-pin'],
        [
          'Security Camera Weather Shield',
          '/models/security-camera-weather-shield'
        ]
      ]);
      const examples = screen.getByRole('region', { name: 'Example projects' });
      expect(
        examples.compareDocumentPosition(row()!) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it('load late, in a space their size already gives them', () => {
      renderStartScreen({ projects: [], showModelLibrary: true });
      const photos = row()!.querySelectorAll('img');
      expect(photos).toHaveLength(5);
      for (const photo of photos) {
        expect(photo).toHaveAttribute('loading', 'lazy');
        expect(photo).toHaveAttribute('width', '1248');
        expect(photo).toHaveAttribute('height', '832');
        // The name under it is the link's name; the picture adds none.
        expect(photo).toHaveAttribute('alt', '');
      }
    });

    it('keep the link and its name when a photo does not load', () => {
      renderStartScreen({ projects: [], showModelLibrary: true });
      const link = screen.getByRole('link', { name: 'Walking Stick Foot' });
      fireEvent.error(link.querySelector('img')!);
      expect(link.querySelector('img')).toBeNull();
      expect(link.querySelector('.start-model-photo > svg')).not.toBeNull();
      expect(link).toHaveAccessibleName('Walking Stick Foot');
      expect(row()!.querySelectorAll('img')).toHaveLength(4);
    });

    it('leave with the examples under another shelf of the one column', () => {
      oneColumn();
      renderStartScreen({ projects: [], showModelLibrary: true });
      expect(row()).not.toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: /Archive/ }));
      expect(
        screen.queryByRole('region', { name: 'Example projects' })
      ).toBeNull();
      expect(row()).toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: /Projects/ }));
      expect(row()).not.toBeNull();
    });

    it('are for the first run, and for a build with the Model library', () => {
      const { unmount } = renderStartScreen({
        projects: [localProject],
        showModelLibrary: true
      });
      expect(row()).toBeNull();
      unmount();
      renderStartScreen({ projects: [], showModelLibrary: false });
      expect(row()).toBeNull();
    });
  });

  describe('New project’s weight', () => {
    const on = (status: 'active' | 'archived' | 'deleted') => ({
      ...localProject,
      organization: { status, pinned: false, sortOrder: 0 }
    });
    const weight = () => {
      const button = screen.getByRole('button', { name: 'New project' });
      return button.classList.contains('primary') ? 'primary' : 'secondary';
    };
    it.each(['archived', 'deleted'] as const)(
      'leads while every project is %s: the empty shelf offers no other way in',
      (status) => {
        renderStartScreen({ projects: [on(status)] });
        expect(screen.getByText('No projects on this shelf')).toBeVisible();
        expect(weight()).toBe('primary');
        expect(
          document.querySelectorAll('.start-screen .primary')
        ).toHaveLength(1);
      }
    );

    it('stays quiet on another shelf, and under a search that finds nothing', () => {
      renderStartScreen({ projects: [on('active')] });
      fireEvent.click(screen.getByRole('tab', { name: /Archive/ }));
      expect(screen.getByText('Nothing archived.')).toBeVisible();
      expect(weight()).toBe('secondary');
      fireEvent.click(screen.getByRole('tab', { name: /Projects/ }));
      fireEvent.change(screen.getByLabelText('Search projects'), {
        target: { value: 'no such project' }
      });
      expect(screen.getByText(/No projects match/)).toBeVisible();
      expect(weight()).toBe('secondary');
    });

    it('is quiet for a project the account holds and this device does not', () => {
      renderStartScreen({
        projects: [on('active')],
        signedIn: true,
        cloudProjectIds: new Set([localProject.projectId])
      });
      expect(weight()).toBe('secondary');
    });

    it('leads in one column, where the empty shelf offers no button', () => {
      oneColumn();
      renderStartScreen({ projects: [], signedIn: false });
      expect(
        screen.queryByRole('button', { name: 'Create a project' })
      ).not.toBeInTheDocument();
      expect(weight()).toBe('primary');
    });

    it.each([
      ['a reload', 'projects', [on('active')], false],
      ['a reload', 'projects, in one column', [on('active')], true],
      ['a reload', 'nothing', [], false],
      ['a reload', 'nothing, in one column', [], true],
      ['a reload', 'only archived projects', [on('archived')], false],
      ['a new tab', 'projects', [on('active')], false],
      ['a new tab', 'nothing', [], false],
      ['a new tab', 'only archived projects', [on('archived')], false]
    ] as const)(
      'does not change as %s lists %s',
      (visit, _, projects, narrow) => {
        if (narrow) oneColumn();
        onTestFinished(() =>
          localStorage.removeItem(LIBRARY_EMPTY_STORAGE_KEY)
        );
        const { unmount } = renderStartScreen({
          projects: [...projects],
          signedIn: true
        });
        const settled = weight();
        unmount();
        // What the tab remembers goes with it.
        if (visit === 'a new tab') sessionStorage.clear();
        renderStartScreen({
          projects: [],
          signedIn: false,
          accountProjectListReached: false,
          loading: true,
          busy: true
        });
        expect(weight()).toBe(settled);
      }
    );
  });

  it('names the launch fields without visible captions', () => {
    // 14 Nov 2026: NAME and UNITS over the fields read as form chrome over a
    // one-click action. The card and its button frame them; assistive
    // technology still hears their names.
    renderStartScreen({ projects: [], signedIn: false });
    const field = screen.getByLabelText('Project name');
    expect(field).toHaveAttribute('placeholder', 'Project name');
    expect(screen.getByLabelText('Units')).toBeInTheDocument();
    const form = field.closest('form')!;
    expect(within(form).queryByText('Name')).toBeNull();
    expect(within(form).queryByText('Units')).toBeNull();
  });
});

describe('StartScreen project timestamps', () => {
  const shortDate = (date: Date) =>
    date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });

  it('shows the date on the tile and the exact time in its tooltip', () => {
    renderStartScreen();

    const date = new Date(localProject.updatedAt);
    const timestamp = screen.getByText(shortDate(date));

    expect(timestamp).toHaveAttribute('datetime', localProject.updatedAt);
    expect(timestamp).toHaveAttribute(
      'title',
      `Last edited ${date.toLocaleDateString()} ${date.toLocaleTimeString(
        undefined,
        { hour: 'numeric', minute: '2-digit' }
      )} · ${localProject.revisionCount} ${
        localProject.revisionCount === 1 ? 'save' : 'saves'
      }`
    );
  });

  it('writes recent and old edits in one shape, so a row never mixes two', () => {
    // The shelf used to say "Today 4:05 PM" and "Tue 4:05 PM" within the week
    // and a numeric date beyond it, so neighbouring tiles read differently.
    const today = new Date();
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const lastMonth = new Date(2026, 7, 4, 9, 0);

    for (const date of [today, yesterday, lastMonth]) {
      expect(formatLastEdited(date.toISOString())).toBe(shortDate(date));
    }
    expect(formatLastEdited(today.toISOString())).not.toMatch(/^Today/);
  });

  it("dates a recovery copy without this year's year", () => {
    // 14 Nov 2026: "Nov 12, 2026 · 7:00 AM" clipped to "Nov 12, … · 7:00 AM"
    // on a card. The time stays a span of its own that never shrinks.
    const now = new Date(2026, 10, 14, 12, 0);
    const thisYear = new Date(2026, 10, 12, 7, 0);
    const lastYear = new Date(2025, 10, 12, 7, 0);
    expect(formatRecoveryDate(thisYear.toISOString(), now)).toBe(
      thisYear.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    );
    expect(formatRecoveryDate(lastYear.toISOString(), now)).toBe(
      shortDate(lastYear)
    );
  });
});

describe('StartScreen cloud project status', () => {
  it('shows recovery time, and the save count only in the list, without presenting it as a model version', () => {
    const project = {
      ...localProject,
      name: 'Bracket (Recovery)',
      revisionCount: 1,
      updatedAt: '2026-10-05T05:00:00Z'
    };
    const original = {
      ...localProject,
      projectId: toProjectId('project_original'),
      name: 'Bracket'
    };
    const recoveryCopies = new Map([[project.projectId, original.projectId]]);
    const { unmount } = renderStartScreen({
      projects: [project, original],
      recoveryCopies
    });
    expect(
      screen.getByText(project.name).closest('button')
    ).not.toHaveTextContent('save');
    unmount();
    localStorage.setItem('openzcad.start.layout', 'list');
    renderStartScreen({ projects: [project, original], recoveryCopies });
    localStorage.removeItem('openzcad.start.layout');
    const tile = screen.getByText(project.name).closest('button')!;
    expect(tile).toHaveTextContent('1 save');
    expect(tile).toHaveTextContent(
      new Date(project.updatedAt).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit'
      })
    );
  });
  it('turns the Needs attention count amber only for a decision', () => {
    // 5 Nov 2026: recovery copies alone kept the count amber on every
    // visit, so it stopped meaning anything.
    const copy = {
      ...localProject,
      projectId: toProjectId('copy'),
      name: `${localProject.name} (Recovery)`
    };
    const attention = () =>
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole(
        'button',
        { name: /^Needs attention/ }
      );
    const recoveryCopies = new Map([['copy', localProject.projectId]]);
    const { unmount } = renderStartScreen({
      projects: [localProject, copy],
      recoveryCopies
    });
    expect(attention()).toHaveClass('is-attention');
    expect(attention()).not.toHaveClass('is-urgent');
    unmount();

    renderStartScreen({
      projects: [localProject, copy],
      recoveryCopies,
      conflictedProjectIds: new Set([localProject.projectId])
    });
    expect(attention()).toHaveClass('is-urgent');
  });

  it('offers a confirmed device-only project for account sync', () => {
    renderStartScreen();

    expect(screen.getByLabelText('On this device only')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save it to my account' })
    ).toBeInTheDocument();
  });

  it('does not relabel projects when the account listing failed', () => {
    renderStartScreen({ accountProjectListReached: false });

    expect(screen.getByText('Account unavailable')).toHaveAttribute(
      'title',
      'Can’t reach your account right now. Projects still save on this device.'
    );
    expect(screen.queryByLabelText('On this device only')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Save it to my account' })
    ).toBeNull();
  });

  it('says it is checking while an unreached account is asked again', () => {
    renderStartScreen({
      accountProjectListReached: false,
      accountListingPending: true,
      onRetryAccountListing: vi.fn()
    });

    expect(screen.getByText('Checking account…')).toBeInTheDocument();
    expect(screen.queryByText('Account unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Save it to my account' })
    ).toBeNull();
  });

  it('offers Retry for an account listing that failed', () => {
    const onRetryAccountListing = vi.fn();
    renderStartScreen({
      accountProjectListReached: false,
      onRetryAccountListing
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Retry reaching the account' })
    );
    expect(onRetryAccountListing).toHaveBeenCalledTimes(1);
  });

  it('does not expose the retired invitation token paste flow', () => {
    renderStartScreen();

    expect(screen.queryByLabelText('Invitation token')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Join project' })).toBeNull();
  });
});

describe('StartScreen library shell', () => {
  it('takes the first-run layout until a part exists', () => {
    const { container, rerender, unmount } = renderStartScreen({
      projects: []
    });

    expect(container.querySelector('.start-screen.is-fresh')).not.toBeNull();
    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    unmount();

    renderStartScreen();
    expect(
      document.querySelector('.start-screen:not(.is-fresh)')
    ).not.toBeNull();
    void rerender;
  });

  it('keeps Settings in the workspace’s top-right island, not the column', () => {
    const onOpenSettings = vi.fn();
    const { container } = renderStartScreen({ onOpenSettings });

    const settings = screen.getByRole('button', { name: 'Open settings' });
    // The same island and pixels as the workspace's Settings button, and
    // Settings puts its way back there.
    expect(settings.closest('.corner-slot')).not.toBeNull();
    expect(settings.closest('.start-body')).toBeNull();
    const toolbar = container.querySelector('.start-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.closest('.start-body')).toBeNull();
    expect(
      container.querySelector('.start-body .start-tile-grid')
    ).not.toBeNull();
    expect(
      container.querySelector('.start-column-foot .start-settings-button')
    ).toBeNull();
    fireEvent.click(settings);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('offers Import beside New project, not in the column foot', () => {
    const { container } = renderStartScreen({ onImportProject: vi.fn() });

    const importButton = screen.getByRole('button', {
      name: 'Import project'
    });
    expect(importButton.closest('.start-launch-head')).not.toBeNull();
    const foot = container.querySelector('.start-column-foot');
    expect(foot?.contains(importButton)).toBe(false);
  });

  it('sizes the card grid from the setting, small by default', () => {
    const { container, unmount } = renderStartScreen();
    expect(container.querySelector('.start-tile-grid')).toHaveClass('is-small');
    unmount();
    renderStartScreen({ cardSize: 'large' });
    expect(document.querySelector('.start-tile-grid')).toHaveClass('is-large');
  });

  it('marks only Archive and Trash as places to drop a part', () => {
    renderStartScreen();
    expect(screen.getByRole('tab', { name: /^Archive/ })).toHaveAttribute(
      'data-drop-shelf',
      'archived'
    );
    expect(screen.getByRole('tab', { name: /^Trash/ })).toHaveAttribute(
      'data-drop-shelf',
      'deleted'
    );
    expect(screen.getByRole('tab', { name: /^Projects/ })).not.toHaveAttribute(
      'data-drop-shelf'
    );
  });

  it('names each shelf with its count in the column', () => {
    renderStartScreen();

    expect(screen.getByRole('tab', { name: 'Projects 1' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Archive 0' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Trash 0' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Projects' })
    ).toBeInTheDocument();
  });

  it('says the account balance and its offer as one sentence', () => {
    const { container } = renderStartScreen({
      projects: [
        localProject,
        {
          projectId: toProjectId('project_cloud'),
          name: 'Cloud flange',
          revisionCount: 3,
          updatedAt: '2026-08-05T12:00:00.000Z'
        }
      ],
      cloudProjectIds: new Set([toProjectId('project_cloud')])
    });

    // One sentence carries both the count and the offer; the card used to
    // say "1 / 2 saved" and "1 project is on this device only" one above
    // the other.
    const card = screen.getByRole('complementary', { name: 'Cloud sync' });
    expect(within(card).getByText('1 on this device only')).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: /to my account/ })
    ).toHaveLength(1);
    expect(
      within(card).getByRole('button', { name: 'Save it to my account' })
    ).toHaveTextContent('Save');
    expect(container.querySelector('footer')).toBeNull();
  });

  it('never offers a project this device holds as encrypted as device only', () => {
    // PR #1418: an account listing that leaves out an encrypted project
    // made its cached copy look device only, and "Save to my account"
    // would have sent it to the account as a new project.
    const pinned: ProjectSummary = {
      ...localProject,
      projectId: toProjectId('project_pinned_shelf'),
      name: 'Encrypted flange'
    };
    localStorageEncryptedProjectPins(window.localStorage).pin(pinned.projectId);
    try {
      renderStartScreen({
        projects: [pinned, localProject],
        cloudProjectIds: new Set()
      });
      // Only the truly device-only project is counted and offered.
      expect(screen.getByText('1 on this device only')).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', { name: `Actions for ${pinned.name}` })
      );
      expect(
        screen.queryByRole('menuitem', { name: 'Save to my account' })
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: `Actions for ${localProject.name}` })
      );
      expect(
        screen.getByRole('menuitem', { name: 'Save to my account' })
      ).toBeInTheDocument();
    } finally {
      localStorageEncryptedProjectPins(window.localStorage).resetProject(
        pinned.projectId
      );
    }
  });

  it('counts every part once they are all in the account', () => {
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId])
    });

    expect(screen.getByText('1 saved')).toHaveAttribute(
      'title',
      '1 project saved to your account.'
    );
    expect(screen.queryByRole('button', { name: /to my account/ })).toBeNull();
  });

  it('keeps archived parts out of the saved count beside Projects', () => {
    // 5 Nov 2026: "All 108 saved" sat under a Projects count of 106; the
    // two archived parts made the difference and read as missing projects.
    const archivedPart: ProjectSummary = {
      ...localProject,
      projectId: toProjectId('archived-part'),
      name: 'Archived part',
      organization: { status: 'archived', pinned: false, sortOrder: 0 }
    };
    renderStartScreen({
      projects: [localProject, archivedPart],
      cloudProjectIds: new Set([localProject.projectId, archivedPart.projectId])
    });

    expect(screen.getByText('All saved')).toHaveAttribute(
      'title',
      'All 2 projects saved to your account, including 1 archived.'
    );
  });

  it('offers sign-in in one line when signed out', () => {
    // Settings' footer explains signing in; the card used to repeat it as a
    // paragraph, a third copy of the same nag. The sentence names the state
    // and the tooltip carries the why.
    const onSignIn = vi.fn();
    const { container } = renderStartScreen({ signedIn: false, onSignIn });
    const card = container.querySelector('.start-account');
    if (!card) throw new Error('No account readout');

    expect(card.children).toHaveLength(1);
    expect(screen.queryByText(/saved$/)).toBeNull();
    expect(
      within(card as HTMLElement).getByText('On this device only')
    ).toHaveAttribute('title', expect.stringContaining('Sign in'));
    fireEvent.click(
      within(card as HTMLElement).getByRole('button', { name: 'Sign in' })
    );
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  // The status was a line in the column's foot, which a phone never showed
  // and a desktop clipped; its news is a toast's now.
  it('keeps mode texts out of the news but passes on what happened', async () => {
    const onStatusNews = vi.fn();
    const { rerender } = renderStartScreen({
      status: 'Cloud profile ready',
      onStatusNews
    });
    rerender(
      <StartScreen
        {...startScreenProps({ onStatusNews })}
        status='"name" must be at most 200 characters.'
      />
    );
    await waitFor(() => expect(onStatusNews).toHaveBeenCalled());
    expect(onStatusNews.mock.calls).toEqual([
      ['"name" must be at most 200 characters.']
    ]);
    // The page itself carries no copy of it.
    expect(screen.queryByText(/at most 200 characters/)).toBeNull();
  });

  it("leaves the closed project's status out of the news", async () => {
    const carried =
      'Chamfer could not be created on 1 selected edge with distance 1. The modeling engine could not join this chamfer to the existing fillet or chamfer.';
    const onStatusNews = vi.fn();
    const props = startScreenProps({
      status: carried,
      previousWorkspaceStatus: carried,
      onStatusNews
    });
    const { rerender } = render(<StartScreen {...props} />);
    const news = 'Could not import part.openzcad: the file is not a backup.';
    rerender(<StartScreen {...props} status={news} />);
    await waitFor(() => expect(onStatusNews).toHaveBeenCalled());
    expect(onStatusNews.mock.calls).toEqual([[news]]);
  });

  it('passes on a creation refusal already present when the library remounts', async () => {
    const onStatusNews = vi.fn();
    renderStartScreen({
      status: 'Creation refused for this test.',
      previousWorkspaceStatus: 'Created Previous project.',
      onStatusNews
    });
    await waitFor(() =>
      expect(onStatusNews).toHaveBeenCalledWith(
        'Creation refused for this test.'
      )
    );
  });

  it('says a progress text only if it stands, and gives way to its outcome', () => {
    vi.useFakeTimers();
    try {
      const onStatusNews = vi.fn();
      const props = startScreenProps({ onStatusNews });
      const { rerender } = render(
        <StartScreen {...props} status="Importing plate.step…" />
      );
      vi.advanceTimersByTime(200);
      rerender(<StartScreen {...props} status="Imported plate.step." />);
      vi.advanceTimersByTime(1000);
      expect(onStatusNews.mock.calls).toEqual([['Imported plate.step.']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns the sentence over to a save run and its failures', () => {
    const onRetrySync = vi.fn();
    const onDismissSyncRun = vi.fn();
    renderStartScreen({
      status: 'Saved 1 project · 1 could not be saved.',
      onRetrySync,
      onDismissSyncRun,
      syncRun: [
        { projectId: 'project_ok', name: 'Saved part', state: 'synced' },
        {
          projectId: localProject.projectId,
          name: localProject.name,
          state: 'failed',
          detail: 'Storage is down.'
        }
      ]
    });

    expect(screen.getByText('1 not saved')).toBeInTheDocument();
    const retry = screen.getByRole('button', {
      name: `Retry ${localProject.name}`
    });
    expect(retry).toHaveAttribute('title', 'Storage is down.');
    fireEvent.click(retry);
    expect(onRetrySync).toHaveBeenCalledWith(localProject.projectId);
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss sync results' })
    );
    expect(onDismissSyncRun).toHaveBeenCalledOnce();
  });
});

describe('StartScreen scrolling project grid', () => {
  const projects = Array.from({ length: 96 }, (_, index) => ({
    projectId: toProjectId(`scroll_project_${index + 1}`),
    name: `Part ${index + 1}`,
    revisionCount: index + 1,
    updatedAt: '2026-08-04T12:00:00.000Z'
  }));

  it('shows every project without an expand control and opens the last one', () => {
    const onOpen = vi.fn();
    renderStartScreen({ projects, signedIn: false, onOpen });

    expect(screen.getByText('Part 11')).toBeInTheDocument();
    expect(screen.getByText('Part 96')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Show .*projects/ })
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Part 96/ }));
    expect(onOpen).toHaveBeenCalledWith(toProjectId('scroll_project_96'));
  });

  it('searches the full list and restores every project after clearing', () => {
    renderStartScreen({ projects, signedIn: false });

    fireEvent.change(screen.getByLabelText('Search projects'), {
      target: { value: 'Part 96' }
    });
    expect(screen.getByText('Part 96')).toBeInTheDocument();
    expect(screen.queryByText('Part 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByText('Part 1')).toBeInTheDocument();
    expect(screen.getByText('Part 96')).toBeInTheDocument();
  });
});

describe('StartScreen update notice', () => {
  it('offers a persistent download-recovery action without claiming an update', () => {
    const onReload = vi.fn();
    renderStartScreen({ onReloadForLoadFailure: onReload });
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent(/check your connection/i);
    expect(notice).not.toHaveTextContent(/new version/i);
    fireEvent.click(within(notice).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('offers a reload once a newer build is out, and not before', () => {
    const { rerender } = renderStartScreen();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const onReload = vi.fn();
    rerender(
      <StartScreen
        projects={[localProject]}
        status="OpenZCAD was updated while this tab was open. Reload to load the new version."
        onReloadForUpdate={onReload}
        busy={false}
        demos={[]}
        defaultUnits="mm"
        onCreate={vi.fn()}
        onOpen={vi.fn()}
        onOpenDemo={vi.fn()}
        onCopyDemo={vi.fn()}
        onResetDemo={vi.fn().mockResolvedValue(null)}
        onOpenSettings={vi.fn()}
        onDuplicate={vi.fn()}
        loadProperties={vi.fn().mockResolvedValue(null)}
        cloudProjectIds={new Set()}
        accountProjectListReached={true}
        conflictedProjectIds={new Set()}
        signedIn={true}
        onSaveToAccount={vi.fn()}
        onSaveAllToAccount={vi.fn()}
        syncRun={null}
        onRetrySync={vi.fn()}
        onDismissSyncRun={vi.fn()}
        onMoveToShelf={vi.fn()}
        onTogglePin={vi.fn()}
        onReorder={vi.fn()}
        onDeleteForever={vi.fn()}
        onEmptyTrash={vi.fn()}
        loadThumbnail={vi.fn().mockResolvedValue(undefined)}
        publishThumbnail={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent('New version ready');
    fireEvent.click(within(notice).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledOnce();
  });
});

describe('StartScreen shelf filters, order and layout', () => {
  const part = (
    id: string,
    name: string,
    updatedAt: string,
    pinned = false
  ): ProjectSummary => ({
    projectId: toProjectId(id),
    name,
    revisionCount: 1,
    updatedAt,
    ...(pinned && {
      organization: {
        status: 'active',
        pinned: true,
        sortOrder: 0
      }
    })
  });
  // project_r is the recovery copy this device recorded of project_b.
  const recoveryCopies = new Map([['project_r', 'project_b']]);
  const renderShelf = (
    overrides: Partial<ComponentProps<typeof StartScreen>> = {}
  ) => renderStartScreen({ recoveryCopies, ...overrides });
  const projects = [
    part('project_b', 'Bracket', '2026-08-01T00:00:00.000Z'),
    part('project_a', 'Axle', '2026-08-03T00:00:00.000Z'),
    part('project_r', 'Bracket (Recovery)', '2026-08-02T00:00:00.000Z'),
    part('project_c', 'Clamp', '2026-08-04T00:00:00.000Z')
  ];
  const tileNames = () =>
    Array.from(document.querySelectorAll('.start-tile-name')).map(
      (element) => element.textContent
    );
  const openButton = (id: string) =>
    document.querySelector<HTMLElement>(
      `[data-tile-id="${id}"] .start-tile-open`
    )!;
  // A card that can be moved is dragged by itself and offers Alt+arrow keys.
  const reorderableCards = () =>
    document.querySelectorAll('.start-tile-open[aria-keyshortcuts]').length;

  it('moves a card with Alt and the arrow keys, and leaves plain arrows alone', () => {
    const onReorder = vi.fn();
    renderShelf({ projects, onReorder });
    expect(document.querySelector('.start-tile-grip')).toBeNull();
    fireEvent.keyDown(openButton('project_b'), { key: 'ArrowRight' });
    expect(onReorder).not.toHaveBeenCalled();
    fireEvent.keyDown(openButton('project_b'), {
      key: 'ArrowRight',
      altKey: true
    });
    expect(onReorder).toHaveBeenCalledWith([
      'project_a',
      'project_b',
      'project_r',
      'project_c'
    ]);
  });

  it('comes back to the same shelf, sort and search in this tab', () => {
    const { unmount } = renderShelf({ projects });
    fireEvent.click(screen.getByRole('tab', { name: /^Archive/ }));
    fireEvent.click(screen.getByRole('tab', { name: /^Projects/ }));
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'name' }
    });
    fireEvent.change(screen.getByLabelText('Search projects'), {
      target: { value: 'Bra' }
    });
    unmount();
    renderShelf({ projects });
    expect(screen.getByLabelText('Sort projects')).toHaveValue('name');
    expect(screen.getByLabelText('Search projects')).toHaveValue('Bra');
    expect(tileNames()).toEqual(['Bracket', 'Bracket (Recovery)']);
  });

  it('lets the keyboard move a card this build cannot open', () => {
    const onReorder = vi.fn();
    renderShelf({
      projects: [{ ...projects[0]!, storageFormat: 99 }, ...projects.slice(1)],
      onReorder
    });
    // Named with its date and why it does not open, as an openable card is.
    const locked = screen.getByRole('group', { name: /^Bracket, edited / });
    expect(locked).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(locked, { key: 'ArrowRight', altKey: true });
    expect(onReorder).toHaveBeenCalledWith([
      'project_a',
      'project_b',
      'project_r',
      'project_c'
    ]);
  });

  it('marks a recovery copy on its date line instead of with a badge', () => {
    renderShelf({ projects });
    expect(screen.getAllByRole('img', { name: 'Recovery copy' })).toHaveLength(
      1
    );
    expect(screen.queryByText('Recovery copy')).toBeNull();
    // The card keeps the count; the list row keeps the words.
    expect(
      screen.getByRole('button', {
        name: 'Show Bracket with its 1 recovery copy'
      })
    ).toHaveTextContent('1 recovery copy');
    expect(document.querySelector('.start-tile-rev')).toBeNull();
  });

  it('names the part a recovery copy came from', () => {
    renderShelf({ projects });
    expect(screen.getByRole('img', { name: 'Recovery copy' })).toHaveAttribute(
      'title',
      'Recovery copy of Bracket'
    );
  });

  // Review of #2792: the copy keeps the name it was made with, so searching
  // for a renamed original's name must still bring its copies up.
  it('shows a renamed original with its recovery copy', () => {
    renderStartScreen({
      projects: [
        part('project_orig', 'Main Spindle', '2026-08-01T00:00:00.000Z'),
        part(
          'project_kept',
          'Alpha Spindle (copy)',
          '2026-08-02T00:00:00.000Z'
        ),
        part('project_x', 'Main Spindle notes', '2026-08-03T00:00:00.000Z'),
        part('project_y', 'Gear', '2026-08-04T00:00:00.000Z')
      ],
      recoveryCopies: new Map([['project_kept', 'project_orig']])
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Show Main Spindle with its 1 recovery copy'
      })
    );
    expect(tileNames()).toEqual(
      expect.arrayContaining(['Main Spindle', 'Alpha Spindle (copy)'])
    );
    expect(tileNames()).not.toContain('Gear');
  });

  // Saving to the account gives a project a new id, and the link recorded
  // under the old ids is deliberately not carried over (owner decision
  // 2026-12-06). It is lost quietly: no badge, no count, nothing to attend
  // to, and both projects still open.
  it('drops the recovery badge quietly once the pair is saved to the account', () => {
    const onOpen = vi.fn();
    renderStartScreen({
      onOpen,
      projects: [
        part('account_orig', 'Saved part', '2026-08-01T00:00:00.000Z'),
        part('account_kept', 'Saved part (copy)', '2026-08-02T00:00:00.000Z')
      ],
      recoveryCopies: new Map([['device_kept', 'device_orig']])
    });
    expect(screen.queryByRole('img', { name: 'Recovery copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: /recovery cop/ })).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Show projects' })).queryByRole(
        'button',
        { name: /Needs attention/ }
      )
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /^Saved part \(copy\)/ })
    );
    fireEvent.click(screen.getByRole('button', { name: /^Saved part(?! \()/ }));
    expect(onOpen.mock.calls).toEqual([
      [toProjectId('account_kept')],
      [toProjectId('account_orig')]
    ]);
  });

  // Review of #2792: saving only the original moves it to a new id; the copy
  // left behind loses its mark quietly rather than keep a half link.
  it('drops the recovery mark when only the original is saved to the account', () => {
    renderStartScreen({
      projects: [
        part('account_orig', 'Saved part', '2026-08-01T00:00:00.000Z'),
        part('device_kept', 'Saved part (copy)', '2026-08-02T00:00:00.000Z')
      ],
      recoveryCopies: new Map([['device_kept', 'device_orig']])
    });
    expect(screen.queryByRole('img', { name: 'Recovery copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: /recovery cop/ })).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Show projects' })).queryByRole(
        'button',
        { name: /Needs attention/ }
      )
    ).toBeNull();
  });

  // Review of #2792: a recovery copy taken over again has a copy of its own,
  // and says so like any other original.
  it('counts the recovery copies of a recovery copy', () => {
    renderStartScreen({
      projects: [
        part('project_orig', 'Bracket', '2026-08-01T00:00:00.000Z'),
        part('project_first', 'Bracket (copy)', '2026-08-02T00:00:00.000Z'),
        part(
          'project_second',
          'Bracket (copy) (copy)',
          '2026-08-03T00:00:00.000Z'
        )
      ],
      recoveryCopies: new Map([
        ['project_first', 'project_orig'],
        ['project_second', 'project_first']
      ])
    });
    expect(
      screen.getByRole('button', {
        name: 'Show Bracket with its 1 recovery copy'
      })
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Show Bracket (copy) with its 1 recovery copy'
      })
    ).toBeVisible();
    expect(
      screen
        .getAllByRole('img', { name: 'Recovery copy' })
        .map((mark) => mark.getAttribute('title'))
    ).toEqual(['Recovery copy of Bracket', 'Recovery copy of Bracket (copy)']);
  });

  // #2148: a title is not provenance. A project renamed to look like a
  // recovery copy stays an ordinary project, and its namesake gains no copy.
  it('ignores a recovery-style name on an unrelated project', () => {
    renderStartScreen({
      projects: [
        part('project_spindle', 'Alpha Spindle', '2026-08-01T00:00:00.000Z'),
        part(
          'project_sheet',
          'Alpha Spindle (Recovery)',
          '2026-08-02T00:00:00.000Z'
        )
      ]
    });
    expect(screen.queryByRole('img', { name: 'Recovery copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: /recovery cop/ })).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Show projects' })).queryByRole(
        'button',
        { name: /Needs attention/ }
      )
    ).toBeNull();
  });

  // #2152: the copy a takeover keeps is named like a duplicate ("(copy)");
  // its recorded provenance, not its name, makes it a recovery copy.
  it('shows a recorded recovery copy named like a duplicate, and not a duplicate', () => {
    renderStartScreen({
      projects: [
        part('project_orig', 'Taken part', '2026-08-01T00:00:00.000Z'),
        part('project_kept', 'Taken part (copy)', '2026-08-02T00:00:00.000Z'),
        part('project_dup', 'Other part (copy)', '2026-08-03T00:00:00.000Z'),
        part('project_other', 'Other part', '2026-08-04T00:00:00.000Z')
      ],
      recoveryCopies: new Map([['project_kept', 'project_orig']])
    });
    const marks = screen.getAllByRole('img', { name: 'Recovery copy' });
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveAttribute('title', 'Recovery copy of Taken part');
    expect(
      screen.getByRole('button', {
        name: 'Show Taken part with its 1 recovery copy'
      })
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /Show Other part with/ })
    ).toBeNull();
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole(
        'button',
        { name: /Needs attention/ }
      )
    );
    expect(tileNames()).toEqual(['Taken part (copy)']);
  });

  it('gathers recovery copies and conflicts under Needs attention', () => {
    renderShelf({
      projects,
      cloudProjectIds: new Set(projects.map((entry) => entry.projectId)),
      conflictedProjectIds: new Set([toProjectId('project_c')])
    });
    const filters = screen.getByRole('group', { name: 'Show projects' });
    fireEvent.click(
      within(filters).getByRole('button', { name: /Needs attention/ })
    );
    expect(tileNames().sort()).toEqual(['Bracket (Recovery)', 'Clamp']);
    expect(screen.getByLabelText('Changed in two places')).toBeVisible();
    // Nothing is only on this device, so that filter is not offered.
    expect(
      within(filters).queryByRole('button', { name: /This device only/ })
    ).toBeNull();
  });

  it('gathers projects shared either way under Shared and tags their cards', () => {
    const shared = [
      { ...projects[0]!, sharing: { role: 'editor' as const } },
      {
        ...projects[1]!,
        sharing: { role: 'owner' as const, memberCount: 2, linkCount: 1 }
      },
      projects[2]!,
      projects[3]!
    ];
    renderShelf({
      projects: shared,
      cloudProjectIds: new Set(shared.map((entry) => entry.projectId))
    });
    const filters = screen.getByRole('group', { name: 'Show projects' });
    const tab = within(filters).getByRole('button', { name: /^Shared/ });
    expect(tab).toHaveTextContent('Shared2');
    expect(tab).toHaveAttribute('title', '1 shared with you, 1 shared by you');
    fireEvent.click(tab);
    expect(tileNames().sort()).toEqual(['Axle', 'Bracket']);
    const withYou = screen.getByRole('img', { name: 'Shared with you' });
    expect(withYou).toHaveAttribute(
      'title',
      'Shared with you. You can edit it.'
    );
    expect(
      document.querySelector('[data-tile-id="project_b"]')
    ).toContainElement(withYou);
    // One short word on the card; the accessible name says the rest.
    expect(withYou).toHaveTextContent(/^With you$/);
    expect(screen.getByRole('img', { name: 'Shared' })).toHaveTextContent(
      /^Shared$/
    );
    expect(screen.getByRole('img', { name: 'Shared' })).toHaveAttribute(
      'title',
      'You shared it with 2 people and by 1 live link.'
    );
    // The card's own name carries the detail the tooltip shows.
    expect(
      document.querySelector('[data-tile-id="project_b"] .start-tile-open')
    ).toHaveAccessibleName(/shared with you, you can edit it/);
    expect(
      document.querySelector('[data-tile-id="project_a"] .start-tile-open')
    ).toHaveAccessibleName(/shared by you with 2 people and by 1 live link/);

    // A row's preview is 52px wide: the same mark stands ahead of its date.
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    for (const [id, label] of [
      ['project_b', 'Shared with you'],
      ['project_a', 'Shared']
    ]) {
      const row = document.querySelector(`[data-tile-id="${id}"]`)!;
      const mark = screen.getByRole('img', { name: label });
      expect(row.querySelector('.start-tile-when')).toContainElement(mark);
      expect(row.querySelector('.start-tile-thumb')).not.toContainElement(mark);
    }
  });

  it('offers no Shared tab when nothing is shared', () => {
    renderShelf({
      projects,
      cloudProjectIds: new Set(projects.map((entry) => entry.projectId))
    });
    expect(
      within(screen.getByRole('group', { name: 'Show projects' })).queryByRole(
        'button',
        { name: /^Shared/ }
      )
    ).toBeNull();
    expect(document.querySelector('.start-tile-share-tag')).toBeNull();
  });

  it('drops the device-only filter when there is no account to compare against', () => {
    const props = startScreenProps({ projects, cloudProjectIds: new Set() });
    const { rerender } = render(<StartScreen {...props} />);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole(
        'button',
        { name: /This device only/ }
      )
    );
    expect(tileNames()).toHaveLength(projects.length);
    rerender(<StartScreen {...props} signedIn={false} />);
    expect(tileNames()).toHaveLength(projects.length);
    expect(
      within(screen.getByRole('group', { name: 'Show projects' })).getByRole(
        'button',
        { name: /^All/ }
      )
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows an original with its recovery copies from the tile', () => {
    renderShelf({ projects });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Show Bracket with its 1 recovery copy'
      })
    );
    expect(screen.getByLabelText('Search projects')).toHaveValue('Bracket');
    expect(tileNames().sort()).toEqual(['Bracket', 'Bracket (Recovery)']);
  });

  it('orders by name or last edit with pinned parts first, still reorderable', () => {
    renderShelf({
      projects: [
        ...projects,
        part('project_p', 'Pinned plate', '2026-07-01T00:00:00.000Z', true)
      ]
    });
    expect(reorderableCards()).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'name' }
    });
    expect(tileNames()).toEqual([
      'Pinned plate',
      'Axle',
      'Bracket',
      'Bracket (Recovery)',
      'Clamp'
    ]);
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'edited' }
    });
    expect(tileNames()).toEqual([
      'Pinned plate',
      'Clamp',
      'Axle',
      'Bracket (Recovery)',
      'Bracket'
    ]);
    // Cards still drag under a sort: a drop saves the order as shown, moved,
    // and switches to Custom order (start-tile-reorder e2e).
    expect(reorderableCards()).toBeGreaterThan(0);
    expect(
      document.querySelectorAll('.start-body > .start-tile-grid')
    ).toHaveLength(2);
  });

  it('orders by size, largest first, with unmeasured parts last by name', () => {
    const sizes: Record<string, number> = {
      Axle: 300,
      Bracket: 1200,
      Clamp: 9000
    };
    renderShelf({
      projects: [
        ...projects.map((project) =>
          project.name in sizes
            ? { ...project, documentBytes: sizes[project.name] }
            : project
        ),
        {
          ...part(
            'project_p',
            'Pinned plate',
            '2026-07-01T00:00:00.000Z',
            true
          ),
          documentBytes: 1
        }
      ]
    });
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'size' }
    });
    // Pinned still leads; "Bracket (Recovery)" has no size, so it follows
    // every part that has one rather than passing as the smallest.
    expect(tileNames()).toEqual([
      'Pinned plate',
      'Clamp',
      'Bracket',
      'Axle',
      'Bracket (Recovery)'
    ]);
  });

  it('groups pinned parts by their flag, not their place in the listing', () => {
    // A part created this session is prepended ahead of pinned ones.
    renderShelf({
      projects: [
        part('project_new', 'New part', '2026-08-05T00:00:00.000Z'),
        part('project_p', 'Pinned plate', '2026-07-01T00:00:00.000Z', true),
        ...projects
      ]
    });
    const pinned = document.querySelector<HTMLElement>(
      '.start-body .start-tile-grid'
    )!;
    expect(
      Array.from(pinned.querySelectorAll('.start-tile-name')).map(
        (element) => element.textContent
      )
    ).toEqual(['Pinned plate']);
  });

  it('switches to the list layout and remembers it on this device', () => {
    localStorage.removeItem('openzcad.start.layout');
    const { unmount } = renderShelf({ projects });
    const layout = screen.getByRole('group', { name: 'Layout' });
    fireEvent.click(within(layout).getByRole('button', { name: 'List' }));
    expect(document.querySelector('.start-tile-grid.is-list')).not.toBeNull();
    expect(
      within(layout).getByRole('button', { name: 'List' })
    ).toHaveAttribute('aria-pressed', 'true');
    unmount();
    renderShelf({ projects });
    expect(document.querySelector('.start-tile-grid.is-list')).not.toBeNull();
    localStorage.removeItem('openzcad.start.layout');
  });

  it('keeps each clipped name whole on hover', () => {
    // F016: two parts sharing a long prefix clipped to the same visible
    // "QA-20261028-Profil…"; the full name was only in the accessible name.
    localStorage.setItem('openzcad.start.layout', 'list');
    renderShelf({
      projects: [
        part('project_p', 'QA-20261028-Profiles', '2026-08-01T00:00:00.000Z'),
        part(
          'project_q',
          'QA-20261028-Profiles copy',
          '2026-08-02T00:00:00.000Z'
        )
      ]
    });
    expect(
      Array.from(document.querySelectorAll('.start-tile-name')).map((element) =>
        element.getAttribute('title')
      )
    ).toEqual(tileNames());
    expect(tileNames()).toEqual(
      expect.arrayContaining([
        'QA-20261028-Profiles',
        'QA-20261028-Profiles copy'
      ])
    );
    localStorage.removeItem('openzcad.start.layout');
  });
});

describe('StartScreen folders and selection', () => {
  const parts: ProjectSummary[] = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(
    (name, index) => ({
      projectId: toProjectId(`project_${name.toLowerCase()}`),
      name: `${name} plate`,
      revisionCount: 1,
      updatedAt: `2026-10-0${index + 1}T12:00:00.000Z`,
      organization: { status: 'active', pinned: false, sortOrder: index }
    })
  );

  afterEach(() => localStorage.clear());

  function seedFolder(projectIds: string[], extra: object = {}) {
    localStorage.setItem(
      'openzcad.library.folders.v1:device',
      JSON.stringify({
        folders: [
          {
            id: 'folder-1',
            name: 'Fixtures',
            projectIds,
            pinned: false,
            createdAt: '2026-10-29T00:00:00.000Z',
            ...extra
          }
        ]
      })
    );
  }

  const names = () =>
    Array.from(document.querySelectorAll('.start-tile-name')).map(
      (element) => element.textContent
    );

  it('orders folders by their total size under the size sort', () => {
    localStorage.setItem(
      'openzcad.library.folders.v1:device',
      JSON.stringify({
        folders: [
          ['folder-small', 'Alpha small', [parts[0]!.projectId]],
          [
            'folder-big',
            'Zulu big',
            [parts[1]!.projectId, parts[2]!.projectId]
          ],
          ['folder-unsized', 'Middle unsized', [parts[3]!.projectId]]
        ].map(([id, name, projectIds]) => ({
          id,
          name,
          projectIds,
          pinned: false,
          createdAt: '2026-10-29T00:00:00.000Z'
        }))
      })
    );
    renderStartScreen({
      projects: parts.map((part, index) =>
        index < 3 ? { ...part, documentBytes: 1000 * (index + 1) } : part
      )
    });
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'size' }
    });
    // 5000 before 1000; a folder with an unmeasured member has no total.
    // Not name order (Alpha, Middle, Zulu) nor stored order.
    expect(names()).toEqual(['Zulu big', 'Alpha small', 'Middle unsized']);
  });

  // Review of #1526: inside a sorted folder a move started from the stored
  // order, so Alt+Right on the last card shown did nothing.
  it('moves a card inside a sorted folder from the order on screen', () => {
    seedFolder(parts.slice(0, 3).map((part) => part.projectId));
    renderStartScreen({
      projects: parts.map((part, index) => ({
        ...part,
        documentBytes: 100 * (index + 1)
      }))
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Open folder Fixtures, 3 projects' })
    );
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'size' }
    });
    expect(names()).toEqual(['Charlie plate', 'Bravo plate', 'Alpha plate']);

    fireEvent.keyDown(
      screen.getByRole('button', { name: /^Charlie plate, edited/ }),
      { key: 'ArrowRight', altKey: true }
    );

    const stored = JSON.parse(
      localStorage.getItem('openzcad.library.folders.v1:device')!
    ) as { folders: { projectIds: string[] }[] };
    expect(stored.folders[0]!.projectIds).toEqual(
      [1, 2, 0].map((index) => parts[index]!.projectId)
    );
    expect(names()).toEqual(['Bravo plate', 'Charlie plate', 'Alpha plate']);
    expect(screen.getByLabelText('Sort projects')).toHaveValue('custom');
  });

  it('gives a size that is not a number the dash, and sorts it last', () => {
    renderStartScreen({
      projects: parts.map((part, index) => ({
        ...part,
        documentBytes: [Number.NaN, 500, Number.POSITIVE_INFINITY, 100][index]
      }))
    });
    fireEvent.change(screen.getByLabelText('Sort projects'), {
      target: { value: 'size' }
    });
    expect(names()).toEqual([
      'Bravo plate',
      'Delta plate',
      'Alpha plate',
      'Charlie plate'
    ]);
  });

  it('shows filed parts inside their folder, not loose on the shelf', () => {
    seedFolder([parts[1]!.projectId, parts[2]!.projectId]);
    renderStartScreen({ projects: parts });
    expect(names()).toEqual(['Fixtures', 'Alpha plate', 'Delta plate']);
    fireEvent.click(
      screen.getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'Fixtures' })
    ).toBeInTheDocument();
    expect(names()).toEqual(['Bravo plate', 'Charlie plate']);
    // The crumb goes back out.
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    expect(names()).toEqual(['Fixtures', 'Alpha plate', 'Delta plate']);
  });

  it('highlights the open folder in the column, not also the Projects shelf', () => {
    // 14 Nov 2026 recording: opening a folder left Projects lit beside it.
    seedFolder([parts[1]!.projectId, parts[2]!.projectId]);
    renderStartScreen({ projects: parts });
    const projectsTab = document.getElementById('start-shelf-tab-active')!;
    const folderLink = document.querySelector('.start-folder-link')!;
    expect(projectsTab).toHaveClass('is-active');
    expect(folderLink).not.toHaveClass('is-active');

    fireEvent.click(folderLink);
    expect(folderLink).toHaveClass('is-active');
    expect(folderLink).toHaveAttribute('aria-current', 'page');
    expect(projectsTab).not.toHaveClass('is-active');
    // Still the shelf the folder is on, for the strip and assistive tech.
    expect(projectsTab).toHaveClass('is-parent');
    expect(projectsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(projectsTab);
    expect(projectsTab).toHaveClass('is-active');
    expect(projectsTab).not.toHaveClass('is-parent');
    expect(document.querySelector('.start-folder-link')).not.toHaveClass(
      'is-active'
    );
  });

  describe('folder rows in the column', () => {
    function seedFolders() {
      localStorage.setItem(
        'openzcad.library.folders.v1:device',
        JSON.stringify({
          folders: ['Alpha', 'Bravo', 'Charlie'].map((name, index) => ({
            id: `folder-${index}`,
            name,
            projectIds: [parts[index]!.projectId],
            pinned: false,
            createdAt: '2026-10-29T00:00:00.000Z'
          }))
        })
      );
    }
    const rowNames = () =>
      Array.from(
        document.querySelectorAll('.start-folders-list .start-folder-link-name')
      ).map((element) => element.textContent);
    const storedIds = () =>
      (
        JSON.parse(
          localStorage.getItem('openzcad.library.folders.v1:device')!
        ) as { folders: { id: string }[] }
      ).folders.map((folder) => folder.id);

    it('moves a folder row with Alt and the up and down arrows', () => {
      seedFolders();
      renderStartScreen({ projects: parts });
      expect(rowNames()).toEqual(['Alpha', 'Bravo', 'Charlie']);
      const alpha = () => screen.getByRole('button', { name: /^Alpha/ });

      fireEvent.keyDown(alpha(), { key: 'ArrowDown', altKey: true });
      expect(rowNames()).toEqual(['Bravo', 'Alpha', 'Charlie']);
      expect(storedIds()).toEqual(['folder-1', 'folder-0', 'folder-2']);

      // Plain arrows and a move off either end change nothing.
      fireEvent.keyDown(alpha(), { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('button', { name: /^Bravo/ }), {
        key: 'ArrowUp',
        altKey: true
      });
      expect(rowNames()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    });

    it('reorders folder rows by dragging them down the list', () => {
      seedFolders();
      renderStartScreen({ projects: parts });
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>('.start-folder-row')
      );
      const [alpha, bravo] = rows.map((row) =>
        row.querySelector<HTMLButtonElement>('.start-folder-link')
      );
      const original = document.elementFromPoint;
      // Over Bravo's lower half: rows are a column, so the drop lands by
      // height. Its left edge (x = 0) would mean "before" across a grid.
      document.elementFromPoint = () => bravo!;
      try {
        fireEvent.pointerDown(alpha!, {
          button: 0,
          pointerId: 7,
          pointerType: 'mouse',
          clientX: 0,
          clientY: 0
        });
        act(() => {
          window.dispatchEvent(
            new PointerEvent('pointermove', {
              pointerId: 7,
              clientX: 0,
              clientY: 20
            })
          );
        });
        expect(rows[0]).toHaveClass('is-dragging');
        act(() => {
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              pointerId: 7,
              clientX: 0,
              clientY: 20
            })
          );
        });
      } finally {
        document.elementFromPoint = original;
      }
      expect(storedIds()).toEqual(['folder-1', 'folder-0', 'folder-2']);
      expect(rowNames()).toEqual(['Bravo', 'Alpha', 'Charlie']);
      // The click that ends the drag does not open the folder.
      fireEvent.click(alpha!);
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Alpha' })
      ).toBeNull();
    });

    it('keeps a dragged folder row inside the list, so it never raises scrollbars', () => {
      seedFolders();
      renderStartScreen({ projects: parts });
      const list = document.querySelector<HTMLElement>('.start-folders-list')!;
      const row = document.querySelector<HTMLElement>('.start-folder-row')!;
      const link = row.querySelector<HTMLButtonElement>('.start-folder-link')!;
      // The list shows rows from y = 100 to 190; the first row's slot is at
      // the top, 28px tall, and moves with its transform.
      const rect = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 140,
          width: 140,
          height,
          x: 0,
          y: top,
          toJSON: () => ({})
        }) as DOMRect;
      list.getBoundingClientRect = () => rect(100, 90);
      Object.defineProperty(list, 'clientHeight', { value: 90 });
      row.getBoundingClientRect = () => {
        const shift = /^\S+\s+(-?[\d.]+)px$/.exec(row.style.translate);
        return rect(100 + (shift ? Number(shift[1]) : 0), 28);
      };
      const original = document.elementFromPoint;
      document.elementFromPoint = () => list;
      const moveTo = (clientX: number, clientY: number) =>
        act(() => {
          window.dispatchEvent(
            new PointerEvent('pointermove', { pointerId: 9, clientX, clientY })
          );
        });
      try {
        fireEvent.pointerDown(link, {
          button: 0,
          pointerId: 9,
          pointerType: 'mouse',
          clientX: 20,
          clientY: 110
        });
        // Far below and to the right of the list: the row stops at its
        // bottom edge and does not leave the column sideways.
        moveTo(400, 600);
        expect(row).toHaveClass('is-dragging');
        expect(row.style.translate).toBe('0px 62px');
        // Far above: it stops at the top edge.
        moveTo(-50, -300);
        expect(row.style.translate).toBe('0px 0px');
        // Inside the list it still follows the pointer.
        moveTo(20, 140);
        expect(row.style.translate).toBe('0px 30px');
        act(() => {
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              pointerId: 9,
              clientX: 20,
              clientY: 140
            })
          );
        });
      } finally {
        document.elementFromPoint = original;
      }
      // Released over no other row: nothing moves, and the row lets go.
      fireEvent.click(link);
      expect(row.style.translate).toBe('');
      expect(rowNames()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    });
  });

  it('looks through folders while searching', () => {
    seedFolder([parts[1]!.projectId]);
    renderStartScreen({ projects: parts });
    fireEvent.change(screen.getByRole('textbox', { name: 'Search projects' }), {
      target: { value: 'bravo' }
    });
    expect(names()).toEqual(['Bravo plate']);
  });

  it('pins a folder ahead of the parts', () => {
    seedFolder([parts[0]!.projectId]);
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('button', { name: 'Pin folder Fixtures' })
    );
    const pinned = document.querySelector('[data-tile-group="pinned"]');
    expect(
      within(pinned as HTMLElement).getByText('Fixtures')
    ).toBeInTheDocument();
  });

  it('offers no Pinned filter inside a folder, and keeps a shelf one for later', () => {
    // 14 Nov 2026 recording: a pinned folder read "All 5 · Pinned 5", the
    // second a repeat of the first. An unpinned folder holding one pinned
    // and one unpinned project tells "shows All" from "still filters".
    const mixed = parts.map((part, index) =>
      index === 1
        ? { ...part, organization: { ...part.organization!, pinned: true } }
        : part
    );
    seedFolder([mixed[1]!.projectId, mixed[2]!.projectId]);
    const view = renderStartScreen({ projects: mixed });
    const filters = () =>
      within(screen.getByRole('group', { name: 'Show projects' }));
    fireEvent.click(filters().getByRole('button', { name: /^Pinned/ }));
    expect(names()).toEqual(['Bravo plate']);

    fireEvent.click(document.querySelector('.start-folder-link')!);
    expect(filters().queryByRole('button', { name: /^Pinned/ })).toBeNull();
    expect(filters().getByRole('button', { name: /^All/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(names()).toEqual(['Bravo plate', 'Charlie plate']);

    // A reload inside the folder keeps it whole.
    view.unmount();
    renderStartScreen({ projects: mixed });
    expect(filters().queryByRole('button', { name: /^Pinned/ })).toBeNull();
    expect(names()).toEqual(['Bravo plate', 'Charlie plate']);

    // Back on the shelf, the Pinned filter chosen there still holds.
    fireEvent.click(document.getElementById('start-shelf-tab-active')!);
    expect(filters().getByRole('button', { name: /^Pinned/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(names()).toEqual(['Bravo plate']);
  });

  it('selects a range and trashes it in one action', () => {
    const onMoveManyToShelf = vi.fn();
    const onOpen = vi.fn();
    renderStartScreen({ projects: parts, onMoveManyToShelf, onOpen });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Charlie plate' }),
      { shiftKey: true }
    );
    const bar = screen.getByRole('toolbar', { name: '3 projects selected' });
    // While anything is picked, a click on a card picks it too.
    fireEvent.click(screen.getByText('Delta plate'));
    expect(onOpen).not.toHaveBeenCalled();
    expect(within(bar).getByText('4 selected')).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    expect(onMoveManyToShelf).toHaveBeenCalledWith(parts, 'deleted');
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  // #2147: Bravo picked, then Pinned hid it and the bar; a pick restarted
  // there came back to All as "2 selected" with Bravo checked again, so
  // Archive and Move to trash took a project the filter never showed.
  it('drops picks a filter or search hides, so bulk actions never take them', () => {
    const onMoveManyToShelf = vi.fn();
    const mixed = parts.map((part, index) =>
      index === 2
        ? { ...part, organization: { ...part.organization!, pinned: true } }
        : part
    );
    renderStartScreen({ projects: mixed, onMoveManyToShelf });
    const filters = () =>
      within(screen.getByRole('group', { name: 'Show projects' }));
    const pick = (name: string) =>
      fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
    pick('Bravo plate');
    fireEvent.click(filters().getByRole('button', { name: /^Pinned/ }));
    expect(screen.queryByRole('toolbar')).toBeNull();
    pick('Charlie plate');
    expect(
      screen.getByRole('toolbar', { name: '1 project selected' })
    ).toBeInTheDocument();

    fireEvent.click(filters().getByRole('button', { name: /^All/ }));
    const bar = screen.getByRole('toolbar', { name: '1 project selected' });
    expect(
      screen.getByRole('checkbox', { name: 'Select Bravo plate' })
    ).not.toBeChecked();
    fireEvent.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    expect(onMoveManyToShelf).toHaveBeenCalledWith([mixed[2]], 'deleted');

    // A search that hides a pick drops it the same way.
    pick('Alpha plate');
    pick('Delta plate');
    const search = screen.getByRole('textbox', { name: 'Search projects' });
    fireEvent.change(search, { target: { value: 'delta' } });
    fireEvent.change(search, { target: { value: '' } });
    expect(
      screen.getByRole('toolbar', { name: '1 project selected' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    ).not.toBeChecked();
  });

  // #2147 review: a pick also leaves a narrowed view without any change to
  // the filter or query, here renamed out of the search, and a Shift-click
  // must not start a range at a dropped pick.
  it('drops a pick that a rename takes out of the search, and its range anchor', () => {
    const onMoveManyToShelf = vi.fn();
    const props = startScreenProps({ projects: parts, onMoveManyToShelf });
    const view = render(<StartScreen {...props} />);
    const pick = (name: string, shiftKey = false) =>
      fireEvent.click(
        screen.getByRole('checkbox', { name: `Select ${name}` }),
        { shiftKey }
      );
    const search = screen.getByRole('textbox', { name: 'Search projects' });
    fireEvent.change(search, { target: { value: 'plate' } });
    pick('Alpha plate');
    const renamed = parts.map((part, index) =>
      index === 0 ? { ...part, name: 'Alpha bracket' } : part
    );
    view.rerender(<StartScreen {...props} projects={renamed} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    pick('Charlie plate');
    fireEvent.change(search, { target: { value: '' } });
    const bar = screen.getByRole('toolbar', { name: '1 project selected' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Move to trash' }));
    expect(onMoveManyToShelf).toHaveBeenCalledWith([renamed[2]], 'deleted');

    // Alpha picked, then hidden: a Shift-click back on All picks one card.
    pick('Alpha bracket');
    fireEvent.change(search, { target: { value: 'delta' } });
    fireEvent.change(search, { target: { value: '' } });
    pick('Charlie plate', true);
    expect(
      screen.getByRole('toolbar', { name: '1 project selected' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Select Bravo plate' })
    ).not.toBeChecked();
  });

  // #2147 re-check: local cards can be picked while the account listing
  // still loads, and a search there hides picks the same way.
  it('drops a pick a search hides while the library is still loading', () => {
    renderStartScreen({ projects: parts, loading: true });
    const search = screen.getByRole('textbox', { name: 'Search projects' });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    fireEvent.change(search, { target: { value: 'bravo' } });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Bravo plate' })
    );
    fireEvent.change(search, { target: { value: '' } });
    expect(
      screen.getByRole('toolbar', { name: '1 project selected' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    ).not.toBeChecked();
  });

  it('makes room under the shelf while the selection bar shows', () => {
    const { container } = renderStartScreen({ projects: parts });
    const screenElement = container.querySelector('.start-screen')!;
    expect(screenElement).not.toHaveClass('is-selecting');
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    expect(screenElement).toHaveClass('is-selecting');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screenElement).not.toHaveClass('is-selecting');
  });

  it('files the selection in a new folder and names it', () => {
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Delta plate' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder…' }));
    const field = screen.getByRole('textbox', { name: 'Folder name' });
    fireEvent.change(field, { target: { value: 'Holders' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(names()).toEqual(['Holders', 'Bravo plate', 'Charlie plate']);
    expect(
      screen.getByRole('button', { name: 'Open folder Holders, 2 projects' })
    ).toBeInTheDocument();
  });

  // 13 November design review I17: Escape kept a folder called "New folder",
  // and the "Made a folder" notice stayed after the folder was named.
  it('unmakes a just-made folder on Escape, and keeps a named one', () => {
    const onNotify = vi.fn();
    renderStartScreen({ projects: parts, onNotify });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder…' }));
    const field = screen.getByRole('textbox', { name: 'Folder name' });
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.blur(field);
    expect(names()).toEqual([
      'Alpha plate',
      'Bravo plate',
      'Charlie plate',
      'Delta plate'
    ]);
    expect(onNotify).toHaveBeenLastCalledWith(
      'No folder made; the projects are back on the shelf.'
    );
  });

  // Folder changes had a notice of their own, with no way back.
  it('answers a folder change with an Undo', () => {
    const onNotify =
      vi.fn<(message: string, action?: { run(): void }) => void>();
    renderStartScreen({ projects: parts, onNotify });
    const undo = () => act(() => onNotify.mock.lastCall![1]!.run());
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder…' }));
    const field = screen.getByRole('textbox', { name: 'Folder name' });
    fireEvent.change(field, { target: { value: 'Holders' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onNotify.mock.lastCall![0]).toBe('Made Holders.');
    // Enter leaves the focus on the folder it named, not on the page.
    const folder = screen.getByRole('button', {
      name: 'Open folder Holders, 1 project'
    });
    expect(folder).toHaveFocus();

    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for folder Holders' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ungroup' }));
    expect(onNotify.mock.lastCall![0]).toBe('Ungrouped Holders.');
    expect(names()).not.toContain('Holders');
    undo();
    expect(names()).toContain('Holders');

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Bravo plate' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Holders' }));
    expect(onNotify.mock.lastCall![0]).toBe('Moved Bravo plate to Holders.');
    // The moved project's control is gone: focus is on where it went.
    expect(
      screen.getByRole('button', { name: 'Open folder Holders, 2 projects' })
    ).toHaveFocus();
    undo();
    expect(names()).toContain('Bravo plate');
  });

  it('keeps an existing folder’s name on Escape', () => {
    seedFolder([parts[0]!.projectId]);
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for folder Fixtures' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = screen.getByRole('textbox', { name: 'Folder name' });
    fireEvent.change(field, { target: { value: 'Discarded' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(
      screen.getByRole('button', { name: 'Open folder Fixtures, 1 project' })
    ).toBeInTheDocument();
  });

  it('does not colour Ungroup as destructive', () => {
    seedFolder([parts[0]!.projectId]);
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for folder Fixtures' })
    );
    expect(screen.getByRole('menuitem', { name: 'Ungroup' })).not.toHaveClass(
      'is-destructive'
    );
  });

  // A phone's list has no Edited column, and read "— · Empty": it hides the
  // date by this class (start-screen.css).
  it('marks an empty folder’s missing date', () => {
    seedFolder([]);
    renderStartScreen({ projects: parts });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const folder = document.querySelector('.start-tile-folder')!;
    expect(folder.querySelector('.start-tile-when')).toHaveClass('is-none');
    expect(folder.querySelector('.start-tile-rev')).toHaveTextContent('Empty');
  });

  // I15: a folder row put "2 projects · date" in Status and left Edited and
  // Saves empty.
  it('lays a folder out in the list’s own columns', () => {
    seedFolder([parts[0]!.projectId, parts[1]!.projectId]);
    renderStartScreen({ projects: parts });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const folder = screen
      .getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
      .closest('.start-tile')!;
    expect(folder.querySelector('.start-tile-flags')).toBeEmptyDOMElement();
    expect(folder.querySelector('.start-tile-when')).toHaveTextContent(
      formatLastEdited(parts[1]!.updatedAt)
    );
    expect(folder.querySelector('.start-tile-rev')).toHaveTextContent(
      '2 projects'
    );
  });

  it('shows each row’s saved size in the list’s Size column', () => {
    const sized = parts.map((part, index) =>
      index < 2 ? { ...part, documentBytes: (index + 1) * 1536 } : part
    );
    seedFolder([sized[0]!.projectId, sized[1]!.projectId]);
    renderStartScreen({ projects: sized });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    expect(
      Array.from(document.querySelectorAll('.start-list-head span')).map(
        (cell) => cell.textContent
      )
    ).toEqual(['Name', 'Status', 'Edited', 'Size', 'Saves']);
    // A folder totals its members once every one of them has a size.
    const folder = screen
      .getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
      .closest('.start-tile')!;
    expect(folder.querySelector('.start-tile-size')).toHaveTextContent(
      '4.5 KiB'
    );
    // The exact count stays readable behind the rounded label.
    expect(folder.querySelector('data.start-tile-size')).toHaveAttribute(
      'value',
      '4608'
    );
    // A project with no measured size reads as a dash, and says why.
    const unsized = screen
      .getByRole('button', { name: /^Charlie plate, edited/ })
      .closest('.start-tile')!;
    const cell = unsized.querySelector('.start-tile-size');
    expect(cell).toHaveTextContent('—');
    expect(cell).toHaveAttribute(
      'title',
      expect.stringMatching(/^Not measured yet/)
    );
  });

  it('leaves a folder’s size out until every member is measured', () => {
    seedFolder([parts[0]!.projectId, parts[1]!.projectId]);
    renderStartScreen({
      projects: parts.map((part, index) =>
        index === 0 ? { ...part, documentBytes: 2048 } : part
      )
    });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const folder = screen
      .getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
      .closest('.start-tile')!;
    expect(folder.querySelector('.start-tile-size')).toHaveTextContent('—');
  });

  it('shows no filter tabs inside a folder when All would be the only one', () => {
    // 14 Nov 2026: an open folder with nothing pinned showed one "All 2"
    // tab; the note carries the count instead.
    seedFolder([parts[0]!.projectId, parts[1]!.projectId]);
    // Saved to the account, so "This device only" has nothing to show.
    renderStartScreen({
      projects: parts,
      cloudProjectIds: new Set(parts.map((part) => part.projectId))
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
    );
    expect(screen.queryByRole('group', { name: 'Show projects' })).toBeNull();
    expect(document.querySelector('.start-section-note')).toHaveTextContent(
      /^2 projects$/
    );
  });

  it('counts a folder card’s projects once, under its name', () => {
    // 14 Nov 2026: a "5" chip on the cover repeated "5 projects" below it.
    seedFolder([parts[0]!.projectId, parts[1]!.projectId]);
    renderStartScreen({ projects: parts });
    const folder = screen
      .getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
      .closest('.start-tile')!;
    expect(folder.querySelector('.start-folder-thumb')).toHaveTextContent(/^$/);
    // 14 Nov 2026: with the newest edit's date as well, the line wrapped
    // to two or three lines; the date is a hover away.
    const when = folder.querySelector('.start-tile-when')!;
    expect(when).toHaveTextContent(/^2 projects$/);
    // Off the card's line, the newest edit still describes the button.
    expect(
      screen.getByRole('button', { name: 'Open folder Fixtures, 2 projects' })
    ).toHaveAccessibleDescription(/^Last edited /);
    expect(when).toHaveAttribute(
      'title',
      expect.stringMatching(/^Last edited /)
    );
  });

  // I17: a card took four Tab stops and was announced "No geometryLidNov 13".
  it('makes each card one Tab stop, named in words, with arrows to its controls', () => {
    renderStartScreen({ projects: parts });
    const open = screen.getByRole('button', {
      name: `Alpha plate, edited ${formatLastEdited(parts[0]!.updatedAt)}, on this device only`
    });
    const tile = open.closest('.start-tile')!;
    const others = Array.from(
      tile.querySelectorAll<HTMLElement>('button, [tabindex]')
    ).filter((element) => element !== open);
    expect(others.length).toBeGreaterThan(0);
    for (const element of others) {
      expect(element).toHaveAttribute('tabindex', '-1');
    }
    open.focus();
    fireEvent.keyDown(open, { key: 'ArrowRight' });
    expect(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    ).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(
      screen.getByRole('button', { name: 'Pin Alpha plate' })
    ).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(open).toHaveFocus();
    fireEvent.keyDown(open, { key: 'F10', shiftKey: true });
    expect(
      within(screen.getByRole('menu')).getAllByRole('menuitem')[0]
    ).toHaveFocus();
  });

  it.each(['Archive', 'Trash'])(
    'reveals a new folder created from %s',
    (shelf) => {
      renderStartScreen({ projects: parts });
      fireEvent.click(
        screen.getByRole('tab', { name: new RegExp(`^${shelf}`) })
      );
      fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
      expect(screen.getByRole('tab', { name: /^Projects/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(
        screen.getByRole('textbox', { name: 'Folder name' })
      ).toHaveFocus();
    }
  );

  it.each(['search', 'filter'])(
    'reveals a folder created from a selection with an active %s',
    (view) => {
      const pinnedParts = parts.map((part) => ({
        ...part,
        organization: {
          ...part.organization!,
          pinned: true
        }
      }));
      renderStartScreen({ projects: pinnedParts });
      if (view === 'search') {
        fireEvent.change(
          screen.getByRole('textbox', { name: 'Search projects' }),
          {
            target: { value: 'Alpha' }
          }
        );
      } else {
        fireEvent.click(
          within(
            screen.getByRole('group', { name: 'Show projects' })
          ).getByRole('button', { name: /^Pinned/ })
        );
      }
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select Alpha plate' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'New folder…' }));
      expect(
        screen.getByRole('textbox', { name: 'Folder name' })
      ).toHaveFocus();
      expect(
        screen.getByRole('textbox', { name: 'Search projects' })
      ).toHaveValue('');
      expect(
        within(screen.getByRole('group', { name: 'Show projects' })).getByRole(
          'button',
          { name: /^All/ }
        )
      ).toHaveAttribute('aria-pressed', 'true');
    }
  );

  it('skips disabled cover selection when navigating an empty folder menu', () => {
    seedFolder([]);
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for folder Fixtures' })
    );
    expect(
      screen.getByRole('menuitem', { name: 'Choose cover…' })
    ).toBeDisabled();
    const rename = screen.getByRole('menuitem', { name: 'Rename' });
    const ungroup = screen.getByRole('menuitem', { name: 'Ungroup' });
    rename.focus();
    fireEvent.keyDown(rename, { key: 'ArrowDown' });
    expect(ungroup).toHaveFocus();
    fireEvent.keyDown(ungroup, { key: 'ArrowUp' });
    expect(rename).toHaveFocus();
  });

  it.each(['Archive', 'Trash'])(
    'keeps folder navigation counts tied to Projects on %s',
    (shelf) => {
      seedFolder(parts.map((part) => part.projectId));
      renderStartScreen({
        projects: parts.map((part, index) => ({
          ...part,
          organization: {
            ...part.organization!,
            status: index < 2 ? 'active' : index === 3 ? 'deleted' : 'archived'
          }
        }))
      });
      fireEvent.click(
        screen.getByRole('tab', { name: new RegExp(`^${shelf}`) })
      );
      expect(
        document.querySelector('.start-folder-link .start-shelf-count')
      ).toHaveTextContent('2');
      fireEvent.click(
        document.querySelector<HTMLButtonElement>('.start-folder-link')!
      );
      expect(names()).toEqual(['Alpha plate', 'Bravo plate']);
    }
  );

  it('clears the selection with Escape', () => {
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Alpha plate' })
    );
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('offers copy and reset before first open and passes the saved copy afterwards', async () => {
    const demo = {
      key: 'bracket',
      projectId: toProjectId('proj_demo_mounting_bracket'),
      name: 'Demo · Mounting Bracket',
      tagline: 'L-bracket with boss and mounting holes',
      revisions: ['A — one', 'B — two', 'C — three'] as [string, string, string]
    };
    const edited: ProjectSummary = {
      projectId: demo.projectId,
      name: demo.name,
      revisionCount: 7,
      updatedAt: '2026-10-29T12:00:00.000Z'
    };
    const onResetDemo = vi.fn().mockResolvedValue(null);
    const onCopyDemo = vi.fn();
    const props = startScreenProps({
      demos: [demo],
      projects: [localProject],
      onCopyDemo,
      onResetDemo
    });
    const { rerender } = render(<StartScreen {...props} />);
    const copy = screen.getByRole('button', {
      name: 'Save a copy of Mounting Bracket to your projects'
    });
    const reset = screen.getByRole('button', {
      name: 'Reset Mounting Bracket to the original'
    });
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(onCopyDemo).toHaveBeenCalledWith(demo, undefined);
    await act(async () => {
      fireEvent.click(reset);
    });
    expect(onResetDemo).toHaveBeenCalledWith(demo, undefined);

    rerender(<StartScreen {...props} projects={[localProject, edited]} />);
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(onCopyDemo).toHaveBeenCalledWith(demo, edited);
    await act(async () => {
      fireEvent.click(reset);
    });
    expect(onResetDemo).toHaveBeenCalledWith(demo, edited);
  });
});

describe('StartScreen selection edge cases', () => {
  const parts: ProjectSummary[] = ['Echo', 'Foxtrot'].map((name, index) => ({
    projectId: toProjectId(`project_${name.toLowerCase()}`),
    name: `${name} block`,
    revisionCount: 1,
    updatedAt: `2026-10-0${index + 1}T12:00:00.000Z`
  }));

  it('closes the Move menu on Escape before dropping the selection', () => {
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Echo block' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to' }));
    const item = screen.getByRole('menuitem', { name: 'New folder…' });
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Move to folder' })).toBeNull();
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('hides the bar when a search hides every selected part', () => {
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Echo block' })
    );
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search projects' }), {
      target: { value: 'foxtrot' }
    });
    expect(screen.queryByRole('toolbar')).toBeNull();
    // The hidden pick does not carry onto the part still shown.
    expect(
      screen.getByRole('checkbox', { name: 'Select Foxtrot block' })
    ).toHaveAttribute('aria-checked', 'false');
  });
});

describe('StartScreen selection and dialogs', () => {
  afterEach(() => localStorage.clear());

  it('lets an open dialog take Escape without dropping the selection', async () => {
    const loadProperties = vi.fn().mockResolvedValue(null);
    renderStartScreen({ loadProperties });
    fireEvent.click(
      screen.getByRole('checkbox', { name: `Select ${localProject.name}` })
    );
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Project properties'
    });
    fireEvent.keyDown(
      within(dialog).getByRole('button', { name: 'Close project properties' }),
      { key: 'Escape' }
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
  });

  it('offers each folder part as a cover button, the current one pressed', async () => {
    const parts: ProjectSummary[] = ['Juliet', 'Kilo'].map((name) => ({
      projectId: toProjectId(`project_${name.toLowerCase()}`),
      name: `${name} plate`,
      revisionCount: 1,
      updatedAt: '2026-10-01T12:00:00.000Z'
    }));
    localStorage.setItem(
      'openzcad.library.folders.v1:device',
      JSON.stringify({
        folders: [
          {
            id: 'f1',
            name: 'Plates',
            projectIds: parts.map((part) => part.projectId),
            pinned: false,
            createdAt: ''
          }
        ]
      })
    );
    renderStartScreen({ projects: parts });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actions for folder Plates' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Choose cover…' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Cover for Plates'
    });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(
      within(dialog).getByRole('button', {
        name: 'Use Juliet plate as the cover'
      })
    ).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Use Kilo plate as the cover'
      })
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('StartScreen permanent deletion', () => {
  it('offers a trashed card Restore and a Delete forever icon beside it', () => {
    // 14 Nov 2026: two labelled buttons overflowed a narrow card.
    const trashed: ProjectSummary = {
      projectId: toProjectId('project_oscar'),
      name: 'Oscar part',
      revisionCount: 1,
      updatedAt: '2026-10-01T12:00:00.000Z',
      organization: {
        status: 'deleted',
        pinned: false,
        sortOrder: 0,
        deletedAt: '2026-10-20T12:00:00.000Z'
      }
    };
    renderStartScreen({ projects: [trashed] });
    fireEvent.click(screen.getByRole('tab', { name: /Trash/ }));
    expect(
      screen.getByRole('button', { name: 'Restore Oscar part' })
    ).toHaveTextContent('Restore');
    const remove = screen.getByRole('button', {
      name: 'Delete Oscar part forever'
    });
    expect(remove).toHaveTextContent(/^$/);
    expect(remove).toHaveAttribute('title', 'Delete forever');
  });

  it('keeps the selection when deleting forever is not carried out', () => {
    const trashed: ProjectSummary[] = ['Lima', 'Mike'].map((name) => ({
      projectId: toProjectId(`project_${name.toLowerCase()}`),
      name: `${name} part`,
      revisionCount: 1,
      updatedAt: '2026-10-01T12:00:00.000Z',
      organization: {
        status: 'deleted',
        pinned: false,
        sortOrder: 0,
        deletedAt: '2026-10-20T12:00:00.000Z'
      }
    }));
    // A cancelled confirm: the handler is called and nothing is destroyed.
    const onDeleteManyForever = vi.fn();
    renderStartScreen({ projects: trashed, onDeleteManyForever });
    fireEvent.click(screen.getByRole('tab', { name: /Trash/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lima part' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Mike part' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    expect(onDeleteManyForever).toHaveBeenCalledWith(trashed);
    expect(
      screen.getByRole('toolbar', { name: '2 projects selected' })
    ).toBeInTheDocument();
  });
});

describe('StartScreen sample reset and folders', () => {
  afterEach(() => localStorage.clear());

  it('collapses the example projects and remembers it on this device', () => {
    const { unmount } = renderStartScreen({ demos: DEMO_DEFINITIONS });
    const toggle = screen.getByRole('button', { name: 'Example projects' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('button', { name: /^Open demo: Scissors/ })
    ).toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('button', { name: /^Open demo: Scissors/ })
    ).toBeNull();
    unmount();

    renderStartScreen({ demos: DEMO_DEFINITIONS });
    const again = screen.getByRole('button', { name: 'Example projects' });
    expect(again).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(again);
    expect(
      screen.getByRole('button', { name: /^Open demo: Scissors/ })
    ).toBeVisible();
    expect(localStorage.getItem('openzcad.start.examplesCollapsed')).toBeNull();
  });

  it('always shows the examples on the first run, with no toggle', () => {
    localStorage.setItem('openzcad.start.examplesCollapsed', '1');
    renderStartScreen({ demos: DEMO_DEFINITIONS, projects: [] });
    expect(
      screen.getByRole('heading', { level: 2, name: 'Example projects' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Example projects' })
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /^Open demo: Scissors/ })
    ).toBeInTheDocument();
  });

  it('offers the scissors assembly without promising unavailable design revisions', () => {
    const onOpenDemo = vi.fn();
    renderStartScreen({ demos: DEMO_DEFINITIONS, signedIn: false, onOpenDemo });
    const card = screen.getByRole('button', { name: /^Open demo: Scissors/ });
    expect(card).toBeEnabled();
    expect(within(card).getByText('Scissors')).toBeInTheDocument();
    expect(card.querySelector('.demo-card-revs')).toBeNull();
    fireEvent.click(card);
    expect(onOpenDemo).toHaveBeenCalledWith(
      DEMO_DEFINITIONS.find((demo) => demo.key === 'scissors')
    );
  });

  it('takes a reset sample out of any folder that still lists it', async () => {
    const onResetDemo = vi.fn<() => Promise<string | null>>();
    const demo = {
      key: 'flange',
      projectId: toProjectId('proj_demo_pipe_flange'),
      name: 'Demo · Pipe Flange',
      tagline: 'Revolve, bolt circle, chamfer',
      revisions: ['A — one', 'B — two', 'C — three'] as [string, string, string]
    };
    localStorage.setItem(
      'openzcad.library.folders.v1:device',
      JSON.stringify({
        folders: [
          {
            id: 'f1',
            name: 'Old',
            projectIds: [demo.projectId, localProject.projectId],
            coverProjectId: demo.projectId,
            pinned: false,
            createdAt: ''
          }
        ]
      })
    );
    renderStartScreen({
      demos: [demo],
      projects: [
        localProject,
        {
          projectId: demo.projectId,
          name: demo.name,
          revisionCount: 4,
          updatedAt: '2026-10-29T12:00:00.000Z'
        }
      ],
      onResetDemo
    });
    const reset = () =>
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Reset Pipe Flange to the original'
        })
      );
    const members = () =>
      (
        JSON.parse(
          localStorage.getItem('openzcad.library.folders.v1:device')!
        ) as { folders: Array<{ projectIds: string[] }> }
      ).folders[0]!.projectIds;
    // Declined (or failed): the folder entry stays.
    onResetDemo.mockResolvedValueOnce(null);
    reset();
    await waitFor(() => expect(onResetDemo).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(members()).toEqual([demo.projectId, localProject.projectId]);
    onResetDemo.mockResolvedValueOnce(demo.projectId);
    reset();
    await waitFor(() => expect(members()).toEqual([localProject.projectId]));
    const stored = JSON.parse(
      localStorage.getItem('openzcad.library.folders.v1:device')!
    ) as { folders: Array<{ projectIds: string[]; coverProjectId?: string }> };
    expect(stored.folders[0]!.projectIds).toEqual([localProject.projectId]);
    expect(stored.folders[0]!.coverProjectId).toBeUndefined();
  });
});

describe('StartScreen selection order', () => {
  afterEach(() => localStorage.clear());

  it('files picked parts in the order a folder shows them', () => {
    const parts: ProjectSummary[] = ['November', 'Oscar'].map(
      (name, index) => ({
        projectId: toProjectId(`project_${name.toLowerCase()}`),
        name: `${name} plate`,
        revisionCount: 1,
        updatedAt: '2026-10-01T12:00:00.000Z',
        organization: { status: 'active', pinned: false, sortOrder: index }
      })
    );
    // The folder's order is the reverse of the shelf's.
    localStorage.setItem(
      'openzcad.library.folders.v1:device',
      JSON.stringify({
        folders: [
          {
            id: 'f1',
            name: 'Plates',
            projectIds: [parts[1]!.projectId, parts[0]!.projectId],
            pinned: false,
            createdAt: ''
          }
        ]
      })
    );
    const onMoveManyToShelf = vi.fn();
    renderStartScreen({ projects: parts, onMoveManyToShelf });
    fireEvent.click(
      screen.getByRole('button', { name: 'Open folder Plates, 2 projects' })
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select November plate' })
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Oscar plate' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(onMoveManyToShelf).toHaveBeenCalledWith(
      [parts[1], parts[0]],
      'archived'
    );
  });
});

describe('StartScreen tile menu', () => {
  const openMenu = (name = localProject.name) => {
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${name}` })
    );
    return screen.getByRole('menu', { name: `Actions for ${name}` });
  };

  it('takes no choice from the second press of a double-click on ⋯', () => {
    // The first-row menu opened under the pointer, "Move to trash" beneath
    // it, and a double-click trashed the project.
    const onMoveToShelf = vi.fn();
    renderStartScreen({ onMoveToShelf });
    const trash = within(openMenu()).getByRole('menuitem', {
      name: 'Move to trash'
    });
    fireEvent.click(trash, { detail: 2 });
    expect(onMoveToShelf).not.toHaveBeenCalled();
    fireEvent.click(trash, { detail: 1 });
    expect(onMoveToShelf).toHaveBeenCalledWith(localProject, 'deleted');
  });

  it('stays open through a double-click on ⋯, and closes on a second click', () => {
    renderStartScreen();
    openMenu();
    const opener = screen.getByRole('button', {
      name: `Actions for ${localProject.name}`
    });
    fireEvent.click(opener, { detail: 2 });
    expect(screen.getByRole('menu')).toBeVisible();
    fireEvent.click(opener, { detail: 1 });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens on a right-click, but not on a finger held down', () => {
    renderStartScreen();
    const tile = document.querySelector<HTMLElement>('.start-tile-open')!;
    const press = (pointerType: string, button: number) => {
      const at = { pointerId: 3, isPrimary: true, pointerType, button };
      fireEvent.pointerDown(tile, at);
      fireEvent.pointerUp(tile, at);
    };
    press('touch', 0);
    fireEvent.contextMenu(tile);
    expect(screen.queryByRole('menu')).toBeNull();
    press('mouse', 2);
    // False: the browser's own menu was stopped.
    expect(fireEvent.contextMenu(tile)).toBe(false);
    const menu = screen.getByRole('menu', {
      name: `Actions for ${localProject.name}`
    });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Open',
      'Pin',
      'Properties',
      'Save to my account',
      'Duplicate',
      'Move to folder…',
      'Archive',
      'Move to trash'
    ]);
  });

  it('opens and pins from the menu', () => {
    const onOpen = vi.fn();
    const onTogglePin = vi.fn();
    renderStartScreen({ onOpen, onTogglePin });
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(localProject.projectId);
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Pin' }));
    expect(onTogglePin).toHaveBeenCalledWith(localProject);
  });

  it('turns to its folders in place, picking nothing', () => {
    renderStartScreen();
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to folder…' }));
    const menu = screen.getByRole('menu', { name: 'Move to folder' });
    expect(
      within(menu).getByRole('menuitem', { name: 'New folder…' })
    ).toHaveFocus();
    expect(screen.queryByRole('toolbar')).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    ).toHaveFocus();
  });
});

describe('StartScreen sidebar and shelf edge', () => {
  const pinnedAndLoose = () => [
    {
      ...localProject,
      name: 'Pinned part',
      organization: { status: 'active' as const, pinned: true, sortOrder: 0 }
    },
    { ...localProject, projectId: toProjectId('loose'), name: 'Loose part' }
  ];

  it('groups pinned cards first under Pinned and Projects labels', () => {
    // 5 Nov 2026: unlabelled, the Pinned group's short first row read as a
    // gap in the grid rather than a group.
    const { container } = renderStartScreen({ projects: pinnedAndLoose() });
    const body = container.querySelector('.start-body')!;
    expect(body.querySelectorAll(':scope > .start-tile-grid')).toHaveLength(2);
    expect(
      [...body.querySelectorAll(':scope > h3.start-group-label')].map(
        (label) => label.textContent
      )
    ).toEqual(['Pinned', 'Others']);
  });

  it('leaves the pin off cards the Pinned label already names', () => {
    // Under "Pinned" a resting pin on every card said it twice; where
    // pinned and unpinned cards mix, the pin is how they tell apart.
    const { container } = renderStartScreen({ projects: pinnedAndLoose() });
    const grids = container.querySelectorAll('.start-body > .start-tile-grid');
    expect(grids[0]).toHaveClass('is-all-pinned');
    expect(grids[1]).not.toHaveClass('is-all-pinned');
    fireEvent.change(screen.getByLabelText('Search projects'), {
      target: { value: 'part' }
    });
    expect(
      container.querySelector('.start-tile-grid.is-all-pinned')
    ).toBeNull();
  });

  it('counts projects, not tiles, in the Pinned tab and group labels', () => {
    // A pinned folder of two read as one tile in the Pinned label ("2") but
    // none in the Pinned tab ("1"), and the tab did not show its projects.
    const key = 'openzcad.library.folders.v1:device';
    localStorage.setItem(
      key,
      JSON.stringify({
        folders: [
          {
            id: 'fixtures',
            name: 'Fixtures',
            projectIds: ['in-a', 'in-b'],
            pinned: true,
            createdAt: '2026-10-30T12:00:00Z'
          }
        ]
      })
    );
    const { container } = renderStartScreen({
      projects: [
        ...pinnedAndLoose(),
        { ...localProject, projectId: toProjectId('in-a'), name: 'In A' },
        { ...localProject, projectId: toProjectId('in-b'), name: 'In B' }
      ]
    });
    const filters = screen.getByRole('group', { name: 'Show projects' });
    expect(
      within(filters).getByRole('button', { name: /^All/ })
    ).toHaveTextContent('All4');
    const pinnedFilter = within(filters).getByRole('button', {
      name: /^Pinned/
    });
    expect(pinnedFilter).toHaveTextContent('Pinned3');
    // The grid shows the folder as one tile; the tab says why it counts 3.
    expect(pinnedFilter).toHaveAttribute(
      'title',
      '3 projects, 2 of them in pinned folders'
    );

    fireEvent.click(pinnedFilter);
    expect(
      [...container.querySelectorAll('.start-body .start-tile-project')].map(
        (tile) => tile.querySelector('.start-tile-name')?.textContent
      )
    ).toEqual(expect.arrayContaining(['Pinned part', 'In A', 'In B']));
    localStorage.removeItem(key);
  });

  it('drops the count from an empty shelf', () => {
    const { container } = renderStartScreen();
    const count = (status: string) =>
      container.querySelector(`#start-shelf-tab-${status} .start-shelf-count`);
    expect(count('active')).not.toHaveClass('is-zero');
    expect(count('archived')).toHaveClass('is-zero');
    // Hidden from sight only: the tab still announces an empty shelf.
    expect(screen.getByRole('tab', { name: 'Archive 0' })).toBeInTheDocument();
  });

  it('flags a scrolled shelf', () => {
    const { container } = renderStartScreen({ projects: pinnedAndLoose() });
    const body = container.querySelector<HTMLElement>('.start-body')!;
    const section = container.querySelector('.start-section')!;
    expect(section).not.toHaveAttribute('data-scrolled');

    body.scrollTop = 40;
    fireEvent.scroll(body);
    expect(section).toHaveAttribute('data-scrolled');

    body.scrollTop = 0;
    fireEvent.scroll(body);
    expect(section).not.toHaveAttribute('data-scrolled');
  });

  it('shortens Import beside New project but keeps its full name', () => {
    renderStartScreen({ onImportProject: vi.fn() });
    const importButton = screen.getByRole('button', { name: 'Import project' });
    expect(importButton).toHaveTextContent(/^Import$/);
  });
});

describe('StartScreen open intent', () => {
  it('reports an open intent when a pointer or focus reaches a project tile or demo card', () => {
    const onOpenIntent = vi.fn();
    const { container } = renderStartScreen({
      demos: DEMO_DEFINITIONS,
      signedIn: false,
      onOpenIntent
    });
    // Rendering the library is not an intent: nothing loads speculatively.
    expect(onOpenIntent).not.toHaveBeenCalled();
    const tile = container.querySelector<HTMLButtonElement>(
      'button.start-tile-open'
    );
    expect(tile).not.toBeNull();
    fireEvent.pointerEnter(tile!);
    expect(onOpenIntent).toHaveBeenCalledTimes(1);
    fireEvent.focus(
      screen.getByRole('button', { name: /^Open demo: Scissors/ })
    );
    expect(onOpenIntent).toHaveBeenCalledTimes(2);
  });
});

describe('StartScreen rename and import (design review I13, I14)', () => {
  const lid: ProjectSummary = {
    projectId: toProjectId('project_lid'),
    name: 'Lid',
    revisionCount: 1,
    updatedAt: '2026-08-04T12:00:00.000Z'
  };

  function startRename(name: string) {
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    return screen.getByRole('textbox', { name: `Rename ${name}` });
  }

  it('renames a project from its tile menu without opening it', () => {
    const onRename = vi.fn().mockResolvedValue(true);
    const onOpen = vi.fn();
    renderStartScreen({ onRename, onOpen });
    const field = startRename(localProject.name);
    expect(field).toHaveFocus();
    expect(field).toHaveValue(localProject.name);
    fireEvent.change(field, { target: { value: 'Bracket v2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith(localProject, 'Bracket v2');
    expect(onOpen).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('textbox', { name: `Rename ${localProject.name}` })
    ).toBeNull();
  });

  it('keeps the old name on Escape', () => {
    const onRename = vi.fn().mockResolvedValue(true);
    renderStartScreen({ onRename });
    const field = startRename(localProject.name);
    fireEvent.change(field, { target: { value: 'Discarded' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText(localProject.name)).toBeInTheDocument();
  });

  it('returns to the tile on Enter, but leaves a click elsewhere its focus', () => {
    const onRename = vi.fn().mockResolvedValue(true);
    renderStartScreen({ onRename });
    const open = () => document.querySelector<HTMLElement>('.start-tile-open')!;
    const field = startRename(localProject.name);
    fireEvent.change(field, { target: { value: 'Bracket v2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(open()).toHaveFocus();

    // A press on Search saved the name and put the focus on the tile, so
    // what was typed next went nowhere.
    const again = startRename(localProject.name);
    fireEvent.change(again, { target: { value: 'Bracket v3' } });
    const focus = vi.spyOn(open(), 'focus');
    const search = screen.getByLabelText('Search projects');
    search.focus();
    expect(onRename).toHaveBeenLastCalledWith(localProject, 'Bracket v3');
    expect(focus).not.toHaveBeenCalled();
    expect(search).toHaveFocus();
  });

  it('says when another project already has the typed name', () => {
    renderStartScreen({
      projects: [localProject, lid],
      onRename: vi.fn().mockResolvedValue(true)
    });
    const field = startRename(localProject.name);
    fireEvent.change(field, { target: { value: ' lid ' } });
    expect(field).toHaveAccessibleDescription(
      'Another project is already called “Lid”.'
    );
  });

  it('offers no Rename without a handler', () => {
    renderStartScreen();
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull();
  });

  it('hints at a new project name that is already taken', () => {
    renderStartScreen({ projects: [localProject, lid] });
    fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), {
      target: { value: 'LID' }
    });
    expect(
      screen.getByText(/You already have a project called “Lid”/)
    ).toBeInTheDocument();
    // A hint, not a refusal.
    expect(screen.getByRole('button', { name: 'New project' })).toBeEnabled();
  });

  it('renames from Properties, keeping the dialog open', async () => {
    const onRename = vi.fn().mockResolvedValue(true);
    renderStartScreen({ projects: [localProject, lid], onRename });
    fireEvent.click(
      screen.getByRole('button', { name: `Actions for ${localProject.name}` })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Properties' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Project properties'
    });
    const field = within(dialog).getByRole('textbox', { name: 'Project name' });
    fireEvent.change(field, { target: { value: 'Lid' } });
    expect(field).toHaveAccessibleDescription(
      'Another project is already called “Lid”.'
    );
    fireEvent.change(field, { target: { value: 'Bracket v3' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(onRename).toHaveBeenCalledWith(localProject, 'Bracket v3')
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // The first Escape puts a changed name back; it does not close.
    fireEvent.change(field, { target: { value: 'Typo' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).toHaveValue('Bracket v3');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('takes CAD files from Import and from a drop, in the form’s units', async () => {
    const onImportFiles = vi.fn();
    const { container } = renderStartScreen({
      onImportProject: vi.fn(),
      onImportFiles
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Units' }), {
      target: { value: 'inch' }
    });
    const step = new File(['ISO-10303-21;'], 'bracket.step');
    const input = screen.getByLabelText('Import project backup');
    expect(input).toHaveAttribute('multiple');
    expect(input.getAttribute('accept')).toContain('.step');
    fireEvent.change(input, { target: { files: [step] } });
    expect(onImportFiles).toHaveBeenLastCalledWith([step], 'inch');

    const screenElement = container.querySelector('.start-screen')!;
    await waitFor(() =>
      expect(container.querySelector('.file-drop-target')).not.toBeNull()
    );
    const dataTransfer = { types: ['Files'], files: [step], dropEffect: '' };
    fireEvent.dragEnter(screenElement, { dataTransfer });
    expect(container.querySelector('.file-drop-target.active')).not.toBeNull();
    expect(screen.getByText('Drop to make a project')).toBeInTheDocument();
    const drop = fireEvent.drop(screenElement, { dataTransfer });
    // Default prevented: the browser no longer opens the file in place.
    expect(drop).toBe(false);
    expect(onImportFiles).toHaveBeenCalledTimes(2);
  });
});

describe('StartScreen storage readout', () => {
  const MB = 1024 * 1024;
  const GB = 1024 * MB;

  function storageReport(
    overrides: Partial<AccountStorageUsage> = {}
  ): AccountStorageUsage {
    return {
      projectCount: 12,
      trashedProjectCount: 0,
      documentBytes: 20 * MB,
      revisionBytes: 30 * MB,
      revisionCount: 34,
      projectStorageBytes: 40 * MB,
      artifactBytes: 2 * MB,
      artifactReservedBytes: 0,
      storageBytes: 42 * MB,
      storageLimitBytes: GB,
      documentLimitBytes: 16 * MB,
      maxRevisionsPerProject: 50,
      artifactCount: 7,
      artifactLimitBytes: GB,
      ...overrides
    };
  }

  it('draws usage against the allowance under the saved line', async () => {
    const loadStorageUsage = vi.fn().mockResolvedValue(storageReport());
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId]),
      loadStorageUsage
    });

    expect(await screen.findByText('42 MB of 1 GB')).toBeInTheDocument();
    expect(
      screen.getByRole('meter', { name: 'Account storage used' })
    ).toHaveAttribute('aria-valuetext', '42 MB of 1 GB');
    expect(loadStorageUsage).toHaveBeenCalled();
  });

  it('keeps an in-flight report during sync and refreshes when sync ends', async () => {
    let resolve!: (usage: AccountStorageUsage) => void;
    const load = vi.fn(
      () =>
        new Promise<AccountStorageUsage>((done) => {
          resolve = done;
        })
    );
    const { result, rerender } = renderHook<
      ReturnType<typeof useAccountStorageUsage>,
      { key: string | null }
    >(({ key }) => useAccountStorageUsage(load, 'account', key), {
      initialProps: { key: '1:0:0' }
    });
    rerender({ key: null });
    await act(async () => resolve(storageReport()));
    expect(result.current.usage?.storageBytes).toBe(42 * MB);
    expect(result.current.state).toBe('ready');
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ key: '1:0:0' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('retries explicitly during sync without starting a refresh loop', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(storageReport());
    const { result, rerender } = renderHook(() =>
      useAccountStorageUsage(load, 'account', null)
    );
    await waitFor(() => expect(result.current.state).toBe('failed'));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    rerender();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('clears reports on account changes and sign-out and ignores stale answers', async () => {
    const pending: Array<(usage: AccountStorageUsage) => void> = [];
    const load = vi.fn(
      () =>
        new Promise<AccountStorageUsage>((resolve) => {
          pending.push(resolve);
        })
    );
    const { result, rerender } = renderHook(
      ({ account, enabled }) =>
        useAccountStorageUsage(enabled ? load : undefined, account, '1'),
      { initialProps: { account: 'first', enabled: true } }
    );
    await act(async () => pending[0]!(storageReport()));
    act(() => result.current.refresh());
    rerender({ account: 'second', enabled: true });
    expect(result.current.usage).toBeNull();
    await act(async () => pending[1]!(storageReport()));
    expect(result.current.usage).toBeNull();
    await act(async () => pending[2]!(storageReport({ storageBytes: MB })));
    expect(result.current.usage?.storageBytes).toBe(MB);
    act(() => result.current.refresh());
    rerender({ account: 'second', enabled: false });
    await act(async () => pending[3]!(storageReport()));
    expect(result.current.usage).toBeNull();
    expect(result.current.state).toBe('idle');
  });

  it('opens a breakdown of the account and this device, and closes on Escape', async () => {
    const onShowTrashTarget = vi.fn();
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId]),
      loadStorageUsage: vi
        .fn()
        .mockResolvedValue(storageReport({ trashedProjectCount: 2 })),
      onOpenAccountSettings: onShowTrashTarget
    });
    await screen.findByText('42 MB of 1 GB');

    const opener = screen.getByRole('button', { name: /^Storage details/ });
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(opener);

    const panel = await screen.findByRole('dialog', { name: 'Storage' });
    expect(opener).toHaveAttribute('aria-expanded', 'true');
    expect(within(panel).getByText('Projects')).toBeInTheDocument();
    expect(
      within(panel).getByText('12 projects · 34 save states')
    ).toBeInTheDocument();
    expect(within(panel).getByText('Imports and exports')).toBeInTheDocument();
    expect(within(panel).getByText('7 files')).toBeInTheDocument();
    expect(within(panel).getByText('982 MB free')).toBeInTheDocument();
    expect(within(panel).getByText('Trash')).toBeInTheDocument();
    expect(
      within(panel).getByText('2 projects, still counted')
    ).toBeInTheDocument();
    expect(within(panel).getByText('Only on this device')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Storage' })).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('takes the details to the trash shelf and to account settings', async () => {
    const onOpenAccountSettings = vi.fn();
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId]),
      loadStorageUsage: vi
        .fn()
        .mockResolvedValue(storageReport({ trashedProjectCount: 1 })),
      onOpenAccountSettings
    });
    await screen.findByText('42 MB of 1 GB');

    fireEvent.click(screen.getByRole('button', { name: /^Storage details/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'View trash' }));
    expect(screen.queryByRole('dialog', { name: 'Storage' })).toBeNull();
    // The focused panel went away; focus follows to the tab it led to.
    expect(
      screen.getByRole('tab', { name: /Trash/, selected: true })
    ).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Storage details/ }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Account and storage settings'
      })
    );
    expect(onOpenAccountSettings).toHaveBeenCalledOnce();
  });

  it('names an overage instead of drawing past the track', async () => {
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId]),
      loadStorageUsage: vi
        .fn()
        .mockResolvedValue(
          storageReport({ storageBytes: GB + 10 * MB, projectStorageBytes: GB })
        )
    });
    // At one decimal place this read "1 GB of 1 GB" beside 101%.
    await screen.findByText('1.01 GB of 1 GB');
    expect(
      screen.getByRole('meter', { name: 'Account storage used' })
    ).toHaveClass('is-over');

    fireEvent.click(screen.getByRole('button', { name: /^Storage details/ }));
    expect(
      await screen.findByText('10 MB over your allowance')
    ).toBeInTheDocument();
  });

  it('says so when the report cannot be loaded, and retries', async () => {
    const loadStorageUsage = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(storageReport());
    renderStartScreen({
      cloudProjectIds: new Set([localProject.projectId]),
      loadStorageUsage
    });
    await waitFor(() => expect(loadStorageUsage).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /^Storage details/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('982 MB free')).toBeInTheDocument();
  });

  it('measures this device alone when signed out', () => {
    const onSignIn = vi.fn();
    const loadStorageUsage = vi.fn();
    renderStartScreen({ signedIn: false, onSignIn, loadStorageUsage });

    expect(loadStorageUsage).not.toHaveBeenCalled();
    expect(screen.queryByRole('meter')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Storage details' }));
    const panel = screen.getByRole('dialog', { name: 'Storage' });
    expect(within(panel).getByText('Projects')).toBeInTheDocument();
    expect(within(panel).getByText('1')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });
});
