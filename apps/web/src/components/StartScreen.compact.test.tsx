import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { toProjectId, type ProjectSummary } from '@openzcad/shared';
import type { ComponentProps } from 'react';
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  onTestFinished
} from 'vitest';
import { LibrarySelectionBar, StartScreen } from './StartScreen';

beforeAll(() => LibrarySelectionBar.preload());

vi.mock('./assistant/AssistantConsentSummary', () => ({
  AssistantConsentSummary: () => 'Checked elsewhere'
}));

function project(
  id: string,
  name: string,
  extra: Partial<ProjectSummary> = {}
) {
  return {
    projectId: toProjectId(id),
    name,
    revisionCount: 1,
    updatedAt: '2026-08-04T12:00:00.000Z',
    ...extra
  } satisfies ProjectSummary;
}

const bracket = project('project_bracket', 'Bracket');
const gear = project('project_gear', 'Gear', {
  sharing: { role: 'owner', memberCount: 2 }
});
const old = project('project_old', 'Old plate', {
  organization: { status: 'archived', pinned: false, sortOrder: 0 }
});

function props(
  overrides: Partial<ComponentProps<typeof StartScreen>> = {}
): ComponentProps<typeof StartScreen> {
  return {
    compact: true,
    projects: [bracket, gear, old],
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
    signedIn: false,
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

afterEach(() => {
  sessionStorage.removeItem('openzcad.start.view');
  sessionStorage.removeItem('openzcad.start.scroll');
  sessionStorage.removeItem('openzcad.start.draft');
  vi.useRealTimers();
});

async function renderCompact(
  overrides: Partial<ComponentProps<typeof StartScreen>> = {}
) {
  const all = props(overrides);
  const view = render(<StartScreen {...all} />);
  await screen.findByRole('group', { name: 'Shelves' });
  return { ...view, props: all };
}

const tileOf = (name: string) =>
  document.querySelector<HTMLElement>(
    `.start-tile-project[data-tile-id="${
      [bracket, gear, old].find((entry) => entry.name === name)!.projectId
    }"]`
  )!;

/**
 * A finger dragged across the row by `dx` pixels; `clicks: false` is a
 * browser that sends no click for it.
 */
function swipe(
  target: HTMLElement,
  dx: number,
  pointerType = 'touch',
  clicks = true
) {
  const at = { clientX: 300, clientY: 200, pointerId: 7, isPrimary: true };
  fireEvent.pointerDown(target, { ...at, pointerType, button: 0 });
  for (const step of [0.25, 0.5, 0.75, 1]) {
    fireEvent.pointerMove(window, {
      ...at,
      pointerType,
      clientX: at.clientX + dx * step
    });
  }
  fireEvent.pointerUp(window, {
    ...at,
    pointerType,
    clientX: at.clientX + dx
  });
  // The click a released press makes (a pointer's: `detail` 1).
  if (clicks) fireEvent.click(target, { detail: 1 });
}

describe('the compact library', () => {
  it('marks itself and the document compact, and only while it is', async () => {
    const { container, rerender } = await renderCompact();
    expect(container.querySelector('.start-screen')).toHaveAttribute(
      'data-shell',
      'compact'
    );
    expect(document.documentElement).toHaveAttribute('data-shell', 'compact');
    rerender(<StartScreen {...props({ compact: false })} />);
    expect(container.querySelector('.start-screen')).not.toHaveAttribute(
      'data-shell'
    );
    expect(document.documentElement).not.toHaveAttribute('data-shell');
    expect(screen.queryByRole('group', { name: 'Shelves' })).toBeNull();
  });

  it('heads the page with the product, not the shelf', async () => {
    const { container } = await renderCompact();
    const head = container.querySelector<HTMLElement>('.compact-library-head');
    const title = within(head!).getByRole('heading', { level: 1 });
    // The mark and the wordmark; the shelf keeps its own name in the
    // segmented control below.
    expect(title).toHaveTextContent(/^OpenZCAD$/);
    expect(title.querySelector('svg')).not.toBeNull();
  });

  // 4 Dec 2026 start page review: New project, its name and units, Import,
  // a lone "All" tab and the order picker stood between the head and the
  // first project. On a phone the head's + creates under the suggested name
  // and the default units, and the rest folds into the head's ⋯ sheet.
  it('creates from the head without asking for a name or units', async () => {
    const { container, props: given } = await renderCompact({
      defaultUnits: 'inch'
    });
    expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Units' })).toBeNull();
    expect(container.querySelector('.start-launch')).toBeNull();
    const head = container.querySelector<HTMLElement>('.compact-library-head')!;
    fireEvent.click(within(head).getByRole('button', { name: 'New project' }));
    expect(given.onCreate).toHaveBeenCalledTimes(1);
    const [name, units] = vi.mocked(given.onCreate).mock.calls[0]!;
    expect(name.trim()).not.toBe('');
    expect(units).toBe('inch');
  });

  // Review: a blank or typed draft from the regular layout's name field
  // left the + disabled, or created under a name the phone never showed.
  for (const draft of [
    { name: '', units: 'cm', suggested: false },
    { name: 'Typed in the full layout', units: 'cm', suggested: false }
  ]) {
    it(`creates under a fresh suggestion over a draft named "${draft.name}"`, async () => {
      sessionStorage.setItem('openzcad.start.draft', JSON.stringify(draft));
      const { container, props: given } = await renderCompact();
      const create = within(
        container.querySelector<HTMLElement>('.compact-library-head')!
      ).getByRole('button', { name: 'New project' });
      expect(create).toBeEnabled();
      fireEvent.click(create);
      const [name, units] = vi.mocked(given.onCreate).mock.calls[0]!;
      expect(name.trim()).not.toBe('');
      expect(name).not.toBe(draft.name);
      expect(units).toBe('mm');
    });
  }

  it('closes the ⋯ sheet on Tab and keeps a focused row in view', async () => {
    await renderCompact();
    // A tap in Safari does not focus the button it lands on, so focus is
    // still wherever it was: the sheet must still return it to ⋯.
    screen.getAllByRole('button', { name: 'Open settings' })[0]!.focus();
    const opener = screen.getByRole('button', { name: 'Library options' });
    fireEvent.click(opener);
    const menu = screen.getByRole('menu', { name: 'Library options' });
    const row = within(menu).getByRole('menuitemradio', { name: 'Name' });
    const scrolled = vi.fn();
    row.scrollIntoView = scrolled;
    act(() => row.focus());
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
    fireEvent.keyDown(row, { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Library options' })).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("keeps the order, the layout and Import in the head's ⋯ sheet", async () => {
    const onImportProject = vi.fn();
    const { container } = await renderCompact({ onImportProject });
    // The shelf draws no tools of its own.
    expect(
      screen.queryByRole('combobox', { name: 'Sort projects' })
    ).toBeNull();
    expect(screen.queryByRole('group', { name: 'Layout' })).toBeNull();

    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Library options' }));
      return within(screen.getByRole('menu', { name: 'Library options' }));
    };
    let sheet = open();
    expect(sheet.getByRole('menuitemradio', { name: 'Grid' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(
      sheet.getByRole('menuitemradio', { name: 'Custom order' })
    ).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sheet.getByRole('menuitemradio', { name: 'List' }));
    expect(screen.queryByRole('menu', { name: 'Library options' })).toBeNull();
    expect(container.querySelector('.start-tile-grid.is-list')).not.toBeNull();

    sheet = open();
    fireEvent.click(sheet.getByRole('menuitemradio', { name: 'Name' }));
    sheet = open();
    expect(sheet.getByRole('menuitemradio', { name: 'Name' })).toHaveAttribute(
      'aria-checked',
      'true'
    );

    // Import opens the picker in the row's own click.
    const input = screen.getByLabelText<HTMLInputElement>(
      'Import project backup'
    );
    const pick = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(sheet.getByRole('menuitem', { name: 'Import project' }));
    expect(pick).toHaveBeenCalledTimes(1);
    const file = new File(['{}'], 'part.openzcad');
    fireEvent.change(input, { target: { files: [file] } });
    expect(onImportProject).toHaveBeenCalledWith(file);
  });

  it('offers no order to a shelf of one', async () => {
    await renderCompact({ projects: [bracket] });
    fireEvent.click(screen.getByRole('button', { name: 'Library options' }));
    const sheet = within(screen.getByRole('menu', { name: 'Library options' }));
    expect(sheet.getByRole('menuitemradio', { name: 'List' })).toBeVisible();
    expect(sheet.queryByRole('menuitemradio', { name: 'Name' })).toBeNull();
  });

  // Review of #2708: a Pinned view stored before the phone dropped the tab
  // (or by a wider window) kept narrowing the shelf with no tab to undo it.
  it('reads a stored Pinned view as All', async () => {
    sessionStorage.setItem(
      'openzcad.start.view',
      JSON.stringify({ shelf: 'active', filter: 'pinned' })
    );
    const { container } = await renderCompact({
      projects: [
        {
          ...bracket,
          organization: { status: 'active', pinned: true, sortOrder: 0 }
        },
        gear,
        old
      ]
    });
    expect(tileOf('Bracket')).not.toBeNull();
    expect(tileOf('Gear')).not.toBeNull();
    expect(container.querySelector('.start-filters')).toBeNull();
    await waitFor(() =>
      expect(
        (
          JSON.parse(sessionStorage.getItem('openzcad.start.view') ?? '{}') as {
            filter?: string;
          }
        ).filter
      ).not.toBe('pinned')
    );
  });

  it('draws no lone "All" tab, and the filters once there is a choice', async () => {
    const { container, rerender, props: given } = await renderCompact();
    expect(container.querySelector('.start-filters')).toBeNull();
    // Nor the count the tab carried: the shelf's segment has it.
    expect(container.querySelector('.start-section-note')).toBeNull();
    const pinnedBracket = {
      ...bracket,
      organization: { status: 'active' as const, pinned: true, sortOrder: 0 }
    };
    // 4 Dec 2026 review: a pin draws the Pinned group, not an All / Pinned
    // row above it; that row said the same thing and took the space.
    rerender(<StartScreen {...given} projects={[pinnedBracket, gear, old]} />);
    expect(container.querySelector('.start-filters')).toBeNull();
    expect(
      [...container.querySelectorAll('.start-group-label')].map(
        (label) => label.textContent
      )
    ).toEqual(['Pinned', 'Others']);
    // A filter the groups do not show still earns the row.
    rerender(
      <StartScreen
        {...given}
        projects={[
          pinnedBracket,
          gear,
          project('project_recovered', 'Gear (Recovery)'),
          old
        ]}
        recoveryCopies={new Map([['project_recovered', 'project_gear']])}
      />
    );
    const filters = within(
      container.querySelector<HTMLElement>('.start-filters')!
    );
    expect(
      filters.getByRole('button', { name: /Needs attention/ })
    ).toBeVisible();
    expect(filters.queryByRole('button', { name: /Pinned/ })).toBeNull();
  });

  // Review: with the pin hidden, Right Arrow from Open tried to focus it
  // and went nowhere; it walks to the drawn controls instead.
  it('walks a row by arrows past the controls a phone does not draw', async () => {
    await renderCompact();
    const tile = tileOf('Bracket');
    const open = tile.querySelector<HTMLElement>('.start-tile-open')!;
    const select = tile.querySelector<HTMLElement>('.start-tile-select')!;
    const pin = tile.querySelector<HTMLElement>('.start-tile-pin')!;
    const menu = within(tile).getByRole('button', {
      name: 'Actions for Bracket'
    });
    // happy-dom lays nothing out: the pin is the control not drawn.
    const drawn = (element: HTMLElement, isDrawn: boolean) =>
      vi
        .spyOn(element, 'getClientRects')
        .mockReturnValue(
          (isDrawn ? [new DOMRect(0, 0, 44, 44)] : []) as unknown as DOMRectList
        );
    for (const control of [open, select, menu]) drawn(control, true);
    drawn(pin, false);
    open.focus();
    fireEvent.keyDown(open, { key: 'ArrowRight' });
    expect(select).toHaveFocus();
    fireEvent.keyDown(select, { key: 'ArrowRight' });
    expect(menu).toHaveFocus();
    // The walk marks the row, which draws its checkbox until focus leaves
    // the row (compact-surfaces.css): not a focus selector, which undrew
    // the box between Open's blur and its own focus.
    expect(tile).toHaveAttribute('data-walk');
    act(() =>
      tileOf('Gear').querySelector<HTMLElement>('.start-tile-open')!.focus()
    );
    expect(tile).not.toHaveAttribute('data-walk');
  });

  it("pins a project from its ⋯ sheet, the phone's only pin until it is pinned", async () => {
    const { props: given, rerender } = await renderCompact();
    fireEvent.click(
      within(tileOf('Bracket')).getByRole('button', {
        name: 'Actions for Bracket'
      })
    );
    fireEvent.click(
      within(
        screen.getByRole('menu', { name: 'Actions for Bracket' })
      ).getByRole('menuitem', { name: 'Pin' })
    );
    expect(given.onTogglePin).toHaveBeenCalledWith(bracket);
    // The write lands later than a frame, and the tile moves to Pinned as
    // a new element: focus follows it there rather than falling to the page.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const pinned = project('project_bracket', 'Bracket', {
      organization: { status: 'active', pinned: true, sortOrder: 0 }
    });
    rerender(<StartScreen {...given} projects={[pinned, gear, old]} />);
    await waitFor(() =>
      expect(
        within(tileOf('Bracket')).getByRole('button', {
          name: 'Actions for Bracket'
        })
      ).toHaveFocus()
    );
  });

  it('names what a ⋯ sheet acts on, and turns it to the folders', async () => {
    const { container } = await renderCompact();
    fireEvent.click(
      within(tileOf('Bracket')).getByRole('button', {
        name: 'Actions for Bracket'
      })
    );
    const sheet = screen.getByRole('menu', { name: 'Actions for Bracket' });
    expect(sheet).toHaveClass('compact-action-sheet');
    expect(
      sheet.querySelector('.compact-action-sheet-title')
    ).toHaveTextContent('Bracket');
    expect(
      within(sheet).getByRole('menuitem', { name: 'Cancel' })
    ).toBeVisible();
    fireEvent.click(
      within(sheet).getByRole('menuitem', { name: 'Move to folder…' })
    );
    const move = screen.getByRole('menu', { name: 'Move to folder' });
    expect(move).toHaveTextContent('Move “Bracket”');
    // Nothing is picked: the selection bar stood behind the old menu.
    expect(container.querySelector('.is-selecting')).toBeNull();
    // A press outside leaves it to the click, which would otherwise land on
    // the tile behind.
    const scrim = container.querySelector('.compact-action-sheet-scrim')!;
    fireEvent.pointerDown(scrim);
    expect(screen.getByRole('menu')).toBeVisible();
    fireEvent.click(scrim);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      within(tileOf('Bracket')).getByRole('button', {
        name: 'Actions for Bracket'
      })
    ).toHaveFocus();
  });

  const pinnedOf = (entry: ProjectSummary) => ({
    ...entry,
    organization: { status: 'active' as const, pinned: true, sortOrder: 0 }
  });

  function pinFromSheet(name: string) {
    fireEvent.click(
      within(tileOf(name)).getByRole('button', { name: `Actions for ${name}` })
    );
    fireEvent.click(
      within(
        screen.getByRole('menu', { name: `Actions for ${name}` })
      ).getByRole('menuitem', { name: 'Pin' })
    );
  }

  it('keeps focus on the project it moved to while a pin is saving', async () => {
    // The first pin draws the Pinned and Others groups, which remounts
    // every tile: focus stays where the keyboard took it meanwhile.
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    const gearOpen = () =>
      tileOf('Gear').querySelector<HTMLElement>('.start-tile-open')!;
    act(() => gearOpen().focus());
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await waitFor(() => expect(gearOpen()).toHaveFocus());
  });

  it('follows the last of two pins made before either is saved', async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    pinFromSheet('Gear');
    const gearMenu = () =>
      within(tileOf('Gear')).getByRole('button', { name: 'Actions for Gear' });
    expect(gearMenu()).toHaveFocus();
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await waitFor(() => expect(gearMenu()).toHaveFocus());
    rerender(
      <StartScreen
        {...given}
        projects={[pinnedOf(bracket), pinnedOf(gear), old]}
      />
    );
    await waitFor(() => expect(gearMenu()).toHaveFocus());
  });

  it('keeps the same item of an open sheet when a pin remounts its tile', async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    fireEvent.click(
      within(tileOf('Gear')).getByRole('button', { name: 'Actions for Gear' })
    );
    const sheet = () => screen.getByRole('menu', { name: 'Actions for Gear' });
    act(() =>
      within(sheet()).getByRole('menuitem', { name: 'Archive' }).focus()
    );
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await waitFor(() =>
      expect(
        within(sheet()).getByRole('menuitem', { name: 'Archive' })
      ).toHaveFocus()
    );
  });

  it("falls back to the tile's ⋯ for a control the new tile does not draw", async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    act(() =>
      tileOf('Gear').querySelector<HTMLElement>('.start-tile-select')!.focus()
    );
    // The checkbox shows only while its tile holds keyboard focus, so the
    // remounted one takes none.
    const focus = HTMLElement.prototype.focus;
    const spy = vi
      .spyOn(HTMLElement.prototype, 'focus')
      .mockImplementation(function (this: HTMLElement, options) {
        if (!this.classList.contains('start-tile-select'))
          focus.call(this, options);
      });
    try {
      rerender(
        <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
      );
      await waitFor(() =>
        expect(
          within(tileOf('Gear')).getByRole('button', {
            name: 'Actions for Gear'
          })
        ).toHaveFocus()
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps a pinned project's Open button though its name changed", async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    const bracketOpen = () =>
      tileOf('Bracket').querySelector<HTMLElement>('.start-tile-open')!;
    act(() => bracketOpen().focus());
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await waitFor(() => expect(bracketOpen()).toHaveFocus());
  });

  it('lets a scroll away forget the pinned project', async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    fireEvent.wheel(document, { deltaY: 400 });
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      within(tileOf('Bracket')).getByRole('button', {
        name: 'Actions for Bracket'
      })
    ).not.toHaveFocus();
  });

  it("keeps an open sheet's place through a scroll of the sheet itself", async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    fireEvent.click(
      within(tileOf('Gear')).getByRole('button', { name: 'Actions for Gear' })
    );
    const sheet = () => screen.getByRole('menu', { name: 'Actions for Gear' });
    const archive = () =>
      within(sheet()).getByRole('menuitem', { name: 'Archive' });
    act(() => archive().focus());
    fireEvent.wheel(archive(), { deltaY: 120 });
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await waitFor(() => expect(archive()).toHaveFocus());
  });

  it('leaves focus alone after a tap away from the pinned project', async () => {
    const { props: given, rerender } = await renderCompact();
    pinFromSheet('Bracket');
    fireEvent.pointerDown(document.body);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    rerender(
      <StartScreen {...given} projects={[pinnedOf(bracket), gear, old]} />
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body).toHaveFocus();
  });

  it('switches shelves from the segmented control, Shared among them', async () => {
    await renderCompact();
    const shelves = within(screen.getByRole('group', { name: 'Shelves' }));
    expect(shelves.getByRole('button', { name: 'Projects' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(tileOf('Bracket')).not.toBeNull();

    fireEvent.click(shelves.getByRole('button', { name: 'Archive' }));
    expect(shelves.getByRole('button', { name: 'Archive' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Old plate/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Bracket/ })).toBeNull();

    fireEvent.click(shelves.getByRole('button', { name: 'Shared' }));
    expect(screen.getByRole('button', { name: /^Gear/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Bracket,/ })).toBeNull();

    // Left by way of another shelf, Shared does not come back with Projects.
    fireEvent.click(shelves.getByRole('button', { name: 'Trash' }));
    fireEvent.click(shelves.getByRole('button', { name: 'Projects' }));
    expect(shelves.getByRole('button', { name: 'Projects' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Bracket,/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Gear,/ })).toBeVisible();
  });

  it('offers account access from an empty signed-out Shared shelf', async () => {
    const onSignIn = vi.fn();
    await renderCompact({ projects: [], onSignIn });
    fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
    const prompt = screen
      .getByText('Sign in to see projects shared with you.')
      .closest('[role="status"]')!;
    fireEvent.click(
      within(prompt as HTMLElement).getByRole('button', { name: 'Sign in' })
    );
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('offers no sign-in where the server has none', async () => {
    await renderCompact({ projects: [], signInAvailable: false });
    expect(screen.getByText('On this device only')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
    expect(screen.getByText('Nothing shared yet')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByText(/Sign in to/)).toBeNull();
  });

  it('says the same on an empty Shared beside a full Projects', async () => {
    await renderCompact({ projects: [bracket] });
    fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
    expect(screen.getByText('Nothing shared yet')).toBeVisible();
    expect(screen.queryByText(/Show all projects/)).toBeNull();
  });

  it('makes a folder from the library options', async () => {
    await renderCompact();
    fireEvent.click(screen.getByRole('button', { name: 'Library options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    expect(screen.queryByRole('menu')).toBeNull();
    const field = screen.getByRole('textbox', { name: 'Folder name' });
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /^Open folder/ })).toBeNull();
  });

  it('offers retry instead of sign-in when Shared cannot reach the cloud', async () => {
    const onRetryCloud = vi.fn();
    await renderCompact({ projects: [], cloudUnavailable: true, onRetryCloud });
    fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryCloud).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Sign in to see/)).toBeNull();
  });

  it('tints New project only while nothing else on the page creates one', async () => {
    // Design choice 5, 31 Dec 2026: one accented way to start at a time.
    const create = () => screen.getByRole('button', { name: 'New project' });
    const { unmount } = await renderCompact();
    expect(create()).not.toHaveClass('is-leading');
    unmount();

    await renderCompact({ projects: [] });
    expect(
      screen.getByRole('button', { name: 'Create a project' })
    ).toHaveClass('primary');
    expect(create()).not.toHaveClass('is-leading');
    // The other shelves say they are empty and offer nothing.
    const shelves = within(screen.getByRole('group', { name: 'Shelves' }));
    for (const shelf of ['Shared', 'Archive', 'Trash']) {
      fireEvent.click(shelves.getByRole('button', { name: shelf }));
      expect(create()).toHaveClass('is-leading');
    }
  });

  it("says what Shared holds on an empty library, not Projects' first-run prompt", async () => {
    // The phone review: Shared highlighted while the body still read "No
    // projects yet" and offered "Create a project".
    await renderCompact({ signedIn: true, projects: [] });
    expect(screen.getByText('No projects yet')).toBeVisible();
    const shelves = within(screen.getByRole('group', { name: 'Shelves' }));
    fireEvent.click(shelves.getByRole('button', { name: 'Shared' }));
    expect(screen.getByText('Nothing shared yet')).toBeVisible();
    expect(screen.queryByText('No projects yet')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Create a project' })
    ).toBeNull();
    // With its own prompt gone, the head's New project is the way in.
    expect(screen.getByRole('button', { name: 'New project' })).toBeEnabled();

    fireEvent.click(shelves.getByRole('button', { name: 'Projects' }));
    expect(screen.getByText('No projects yet')).toBeVisible();
  });

  it('keeps each empty shelf to its title, with Trash still saying when it deletes', async () => {
    // A phone's width: a tablet has room for the hint.
    const { matchMedia } = window;
    window.matchMedia = (query) =>
      ({
        ...matchMedia.call(window, query),
        matches: false,
        addEventListener() {},
        removeEventListener() {}
      }) as MediaQueryList;
    onTestFinished(() => {
      window.matchMedia = matchMedia;
    });
    await renderCompact({ projects: [] });
    expect(screen.getByText('No projects yet')).toBeVisible();
    expect(screen.queryByText(/Start fresh/)).toBeNull();
    // The way in stays.
    expect(
      screen.getByRole('button', { name: 'Create a project' })
    ).toBeEnabled();
    const shelves = within(screen.getByRole('group', { name: 'Shelves' }));
    fireEvent.click(shelves.getByRole('button', { name: 'Shared' }));
    expect(screen.queryByText(/show up here/)).toBeNull();
    fireEvent.click(shelves.getByRole('button', { name: 'Archive' }));
    expect(screen.getByText('Nothing archived.')).toBeVisible();
    expect(screen.queryByText(/out of the grid/)).toBeNull();
    fireEvent.click(shelves.getByRole('button', { name: 'Trash' }));
    expect(screen.getByText('Nothing in the trash.')).toBeVisible();
    expect(
      screen.getByText(
        'Deleted projects are kept at least 30 days, then destroyed.'
      )
    ).toBeVisible();
  });

  it('says what Shared holds when every project is archived', async () => {
    await renderCompact({ signedIn: true, projects: [old] });
    const shelves = within(screen.getByRole('group', { name: 'Shelves' }));
    expect(screen.getByText('No projects on this shelf')).toBeVisible();
    fireEvent.click(shelves.getByRole('button', { name: 'Shared' }));
    expect(screen.getByText('Nothing shared yet')).toBeVisible();
    expect(screen.queryByText('No projects on this shelf')).toBeNull();
  });

  it('searches from the field on top', async () => {
    await renderCompact();
    const search = screen.getByRole('searchbox', { name: 'Search projects' });
    fireEvent.change(search, { target: { value: 'gea' } });
    expect(screen.getByRole('button', { name: /^Gear,/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Bracket,/ })).toBeNull();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Clear search' })[0]!
    );
    expect(screen.getByRole('button', { name: /^Bracket,/ })).toBeVisible();
  });

  it('archives a row swiped left, as its action sheet does', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -200);
    expect(shown.onOpen).not.toHaveBeenCalled();
    const actions = within(
      await within(row).findByRole('group', { name: 'Row actions' })
    );
    expect(
      actions.getByRole('button', { name: 'Move Bracket to trash' })
    ).toBeVisible();
    fireEvent.click(actions.getByRole('button', { name: 'Archive Bracket' }));
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, 'archived');

    // The tile's action sheet offers the same two.
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Gear' }));
    const menu = within(screen.getByRole('menu', { name: 'Actions for Gear' }));
    expect(menu.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
    expect(menu.getByRole('menuitem', { name: 'Move to trash' })).toBeVisible();
  });

  // A grid card's width inside its border on a 320, 360 and 390px phone, and
  // a list row's: two full actions are 168px, wider than the card at 360.
  it.each([
    [142, 66],
    [162, 76],
    [177, 84],
    [334, 84]
  ])(
    'keeps a slid %ipx card in view beside its actions',
    async (card, action) => {
      await renderCompact();
      const row = tileOf('Bracket');
      Object.defineProperty(row, 'clientWidth', { value: card });
      swipe(row.querySelector('.start-tile-open')!, -200);
      const buttons = within(
        await within(row).findByRole('group', { name: 'Row actions' })
      ).getAllByRole('button');
      expect(buttons.map((button) => button.style.width)).toEqual([
        `${action}px`,
        `${action}px`
      ]);
      // The card slides exactly as far as its actions are wide.
      expect(row.style.getPropertyValue('--swipe-x')).toBe(`${-2 * action}px`);
      expect(card - 2 * action).toBeGreaterThanOrEqual(9);
    }
  );

  it('fits an open row to its card again when the card changes width', async () => {
    const observed = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly targets: Element[] = [];
        constructor(private readonly callback: () => void) {}
        observe(target: Element) {
          this.targets.push(target);
          observed.set(target, this.callback);
        }
        unobserve() {}
        disconnect() {
          for (const target of this.targets) observed.delete(target);
        }
      }
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    await renderCompact();
    const row = tileOf('Bracket');
    let card = 177;
    Object.defineProperty(row, 'clientWidth', { get: () => card });
    swipe(row.querySelector('.start-tile-open')!, -200);
    const group = await within(row).findByRole('group', {
      name: 'Row actions'
    });
    const fit = () => [
      row.style.getPropertyValue('--swipe-x'),
      ...within(group)
        .getAllByRole('button')
        .map((button) => button.style.width)
    ];
    expect(fit()).toEqual(['-168px', '84px', '84px']);
    // Turned upright on a narrower screen, and back.
    card = 162;
    act(() => observed.get(row)!());
    expect(fit()).toEqual(['-152px', '76px', '76px']);
    card = 177;
    act(() => observed.get(row)!());
    expect(fit()).toEqual(['-168px', '84px', '84px']);
    // Closed, the row is no longer watched, and stays where it is.
    fireEvent.pointerDown(tileOf('Gear').querySelector('.start-tile-open')!, {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 8
    });
    expect(row.style.getPropertyValue('--swipe-x')).toBe('');
    expect(observed.has(row)).toBe(false);
  });

  it('opens a row past half its own actions, not half of two full ones', async () => {
    await renderCompact();
    // Half of two actions is 76px on a 360px phone's card, 84 on a 390's.
    for (const [name, card, opens] of [
      ['Gear', 177, false],
      ['Bracket', 162, true]
    ] as const) {
      const row = tileOf(name);
      Object.defineProperty(row, 'clientWidth', { value: card });
      swipe(row.querySelector('.start-tile-open')!, -80);
      expect(
        within(row).queryByRole('group', { name: 'Row actions' }) !== null,
        `${name}, ${card}px`
      ).toBe(opens);
    }
  });

  it('measures the card as the finger lifts, not as the swipe began', async () => {
    await renderCompact();
    const row = tileOf('Bracket');
    let card = 177;
    Object.defineProperty(row, 'clientWidth', { get: () => card });
    const finger = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 7,
      clientX: 300,
      clientY: 200
    };
    fireEvent.pointerDown(row.querySelector('.start-tile-open')!, finger);
    fireEvent.pointerMove(window, { ...finger, clientX: 260 });
    fireEvent.pointerMove(window, { ...finger, clientX: 220 });
    // 80px: short of half two full actions, past half of what now fits.
    card = 162;
    fireEvent.pointerUp(window, { ...finger, clientX: 220 });
    expect(
      within(row)
        .getAllByRole('button', { name: /^(Archive|Move) Bracket/ })
        .map((button) => button.style.width)
    ).toEqual(['76px', '76px']);
    expect(row.style.getPropertyValue('--swipe-x')).toBe('-152px');
  });

  it('runs a revealed action when the finger lifts, with or without the click', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -200);
    const archive = within(
      await within(row).findByRole('group', { name: 'Row actions' })
    ).getByRole('button', { name: 'Archive Bracket' });
    const finger = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 11,
      clientX: 320,
      clientY: 210
    };
    fireEvent.pointerDown(archive, finger);
    fireEvent.pointerUp(window, { ...finger, clientX: 323 });
    // Chromium on Linux sends no click for a tap that stops a fling: the
    // lift alone archives.
    expect(shown.onMoveToShelf).toHaveBeenCalledTimes(1);
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, 'archived');
    await waitFor(() =>
      expect(
        within(row).queryByRole('group', { name: 'Row actions' })
      ).toBeNull()
    );
    // Where the click does come, it lands on the row slid back under the
    // finger: it opens nothing and archives nothing twice.
    fireEvent.click(row.querySelector('.start-tile-open')!, {
      detail: 1,
      clientX: 323,
      clientY: 210
    });
    expect(shown.onOpen).not.toHaveBeenCalled();
    expect(shown.onMoveToShelf).toHaveBeenCalledTimes(1);

    // A click that never came eats nothing: the next tap opens its row.
    const gear = tileOf('Gear').querySelector<HTMLElement>('.start-tile-open')!;
    swipe(row.querySelector('.start-tile-open')!, -200);
    fireEvent.pointerDown(
      within(
        await within(row).findByRole('group', { name: 'Row actions' })
      ).getByRole('button', { name: 'Move Bracket to trash' }),
      finger
    );
    fireEvent.pointerUp(window, finger);
    expect(shown.onMoveToShelf).toHaveBeenLastCalledWith(bracket, 'deleted');
    fireEvent.pointerDown(gear, { ...finger, pointerId: 12 });
    fireEvent.pointerUp(window, { ...finger, pointerId: 12 });
    fireEvent.click(gear);
    expect(shown.onOpen).toHaveBeenCalledTimes(1);
  });

  it('runs a revealed action a screen reader clicks, with no press before it', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -200, 'touch', false);
    fireEvent.click(
      within(
        await within(row).findByRole('group', { name: 'Row actions' })
      ).getByRole('button', { name: 'Archive Bracket' })
    );
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, 'archived');
  });

  it('runs nothing when the finger slides off a revealed action', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -200);
    const archive = within(
      await within(row).findByRole('group', { name: 'Row actions' })
    ).getByRole('button', { name: 'Archive Bracket' });
    const finger = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 13,
      clientX: 320,
      clientY: 210
    };
    fireEvent.pointerDown(archive, finger);
    fireEvent.pointerUp(window, { ...finger, clientY: 260 });
    expect(shown.onMoveToShelf).not.toHaveBeenCalled();
    expect(
      within(row).getByRole('group', { name: 'Row actions' })
    ).toBeVisible();
  });

  it('puts a swiped row back on a tap elsewhere, and opens nothing', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -200);
    await within(row).findByRole('group', { name: 'Row actions' });
    const elsewhere = tileOf('Gear').querySelector('.start-tile-open')!;
    fireEvent.pointerDown(elsewhere, {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 8
    });
    fireEvent.pointerUp(window, { pointerType: 'touch', pointerId: 8 });
    await waitFor(() =>
      expect(
        within(row).queryByRole('group', { name: 'Row actions' })
      ).toBeNull()
    );
    expect(shown.onMoveToShelf).not.toHaveBeenCalled();
  });

  it('leaves a short or mouse drag alone', async () => {
    const { props: shown } = await renderCompact();
    const row = tileOf('Bracket');
    swipe(row.querySelector('.start-tile-open')!, -20);
    expect(
      within(row).queryByRole('group', { name: 'Row actions' })
    ).toBeNull();
    swipe(row.querySelector('.start-tile-open')!, -200, 'mouse');
    expect(
      within(row).queryByRole('group', { name: 'Row actions' })
    ).toBeNull();
    expect(shown.onMoveToShelf).not.toHaveBeenCalled();
  });

  it('offers only Restore on a swiped trashed row; Delete forever stays in its sheet', async () => {
    const trashed = project('project_trashed', 'Scrap', {
      organization: {
        status: 'deleted',
        pinned: false,
        sortOrder: 0,
        deletedAt: new Date().toISOString()
      }
    });
    const { props: shown } = await renderCompact({ projects: [trashed] });
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Shelves' })).getByRole(
        'button',
        { name: 'Trash' }
      )
    );
    const row = document.querySelector<HTMLElement>(
      '.start-tile-project[data-tile-id="project_trashed"]'
    )!;
    swipe(row.querySelector('.start-tile-open')!, -200);
    const actions = within(
      await within(row).findByRole('group', { name: 'Row actions' })
    );
    // A swipe never offers permanent deletion, whatever the confirmation
    // setting: only the way back.
    expect(actions.getAllByRole('button')).toHaveLength(1);
    expect(
      actions.queryByRole('button', { name: /forever|delete/i })
    ).toBeNull();
    fireEvent.click(actions.getByRole('button', { name: 'Restore Scrap' }));
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(trashed, 'active');
    expect(shown.onDeleteForever).not.toHaveBeenCalled();

    // Delete forever is in the row's action sheet, which runs the same
    // handler (and so the same confirmation) as the regular tile menu.
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Scrap' }));
    const menu = within(
      screen.getByRole('menu', { name: 'Actions for Scrap' })
    );
    fireEvent.click(menu.getByRole('menuitem', { name: 'Delete forever' }));
    expect(shown.onDeleteForever).toHaveBeenCalledWith(trashed);
  });

  it('picks a row held still, and shows the selection bar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    const open = tileOf('Bracket').querySelector('.start-tile-open')!;
    fireEvent.pointerDown(open, {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 9,
      clientX: 100,
      clientY: 100
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    fireEvent.pointerUp(window, { pointerType: 'touch', pointerId: 9 });
    fireEvent.click(open, { detail: 1 });
    expect(shown.onOpen).not.toHaveBeenCalled();
    expect(
      screen.getByRole('checkbox', { name: 'Select Bracket' })
    ).toHaveAttribute('aria-checked', 'true');
  });
});

describe('the compact library by touch drag', () => {
  // Each card 100px wide in one row at y 200–300, drawn from its place on
  // screen (happy-dom lays nothing out); the dragged card lets the finger
  // through to the card beneath, as `pointer-events: none` does.
  const ROW_Y = 250;
  const slot = (tile: Element) =>
    [
      ...tile.parentElement!.querySelectorAll(':scope > [data-tile-id]')
    ].indexOf(tile);
  let restore: () => void = () => undefined;

  function layOut() {
    const rect = Element.prototype.getBoundingClientRect;
    const hit = document.elementFromPoint;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this instanceof HTMLElement && this.dataset.tileId) {
        return DOMRect.fromRect({
          x: slot(this) * 100,
          y: 200,
          width: 100,
          height: 100
        });
      }
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    };
    document.elementFromPoint = (x: number, y: number) => {
      if (y < 200 || y >= 300) return null;
      const under = [
        ...document.querySelectorAll<HTMLElement>(
          '.start-tile-project[data-tile-id]'
        )
      ].find(
        (tile) =>
          !tile.classList.contains('is-dragging') &&
          Math.floor(x / 100) === slot(tile)
      );
      return under?.querySelector('.start-tile-open') ?? null;
    };
    restore = () => {
      Element.prototype.getBoundingClientRect = rect;
      document.elementFromPoint = hit;
    };
  }

  afterEach(() => {
    restore();
    // A folder made here is kept on this device.
    localStorage.clear();
  });

  const finger = (clientX: number) => ({
    pointerType: 'touch',
    isPrimary: true,
    pointerId: 21,
    button: 0,
    clientX,
    clientY: ROW_Y
  });

  /** Holds a finger on Bracket (the first card) until it lifts. */
  function holdBracket() {
    fireEvent.pointerDown(
      tileOf('Bracket').querySelector('.start-tile-open')!,
      finger(50)
    );
    act(() => {
      vi.advanceTimersByTime(600);
    });
  }

  function moveTo(clientX: number) {
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', finger(clientX)));
    });
  }

  function release(clientX: number) {
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', finger(clientX)));
    });
  }

  it('lifts a held card and picks it; dragged off its spot, the pick gives way and the order saves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    layOut();
    holdBracket();
    // The hold does both: the card rises, and the selection bar shows.
    expect(tileOf('Bracket')).toHaveClass('is-dragging');
    expect(
      screen.getByRole('checkbox', { name: 'Select Bracket' })
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      await screen.findByRole('toolbar', { name: '1 project selected' })
    ).toBeVisible();

    // Over Gear's far side: the cards trade places, and the pick is taken
    // back, as moving a held icon puts its menu away.
    moveTo(190);
    expect(
      screen.getByRole('checkbox', { name: 'Select Bracket' })
    ).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('toolbar', { name: /selected/ })).toBeNull();
    release(190);
    expect(shown.onReorder).toHaveBeenCalledWith([
      gear.projectId,
      bracket.projectId
    ]);
    // The drop is not a tap: nothing opens.
    fireEvent.click(tileOf('Bracket').querySelector('.start-tile-open')!, {
      detail: 1
    });
    expect(shown.onOpen).not.toHaveBeenCalled();
  });

  it('makes a folder of a card held to rest on another', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    layOut();
    holdBracket();
    // Onto Gear's middle, then a rest there arms the merge.
    moveTo(150);
    expect(tileOf('Gear')).toHaveClass('is-drop-pending');
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(tileOf('Gear')).toHaveClass('is-drop-target');
    release(150);
    expect(
      await screen.findByRole('textbox', { name: 'Folder name' })
    ).toBeVisible();
    expect(shown.onReorder).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('checkbox', { name: 'Select Bracket' })
    ).toBeNull();
  });

  for (const [label, status] of [
    ['Archive', 'archived'],
    ['Trash', 'deleted']
  ] as const) {
    it(`sends a card dropped on the ${label} segment to that shelf`, async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { props: shown } = await renderCompact();
      layOut();
      // The shelves stand above the cards, pinned at the screen's top.
      const segment = screen.getByRole('button', { name: label });
      const rowHit = document.elementFromPoint;
      document.elementFromPoint = (x: number, y: number) =>
        y < 100 ? segment : rowHit(x, y);
      holdBracket();
      const up = { ...finger(150), clientY: 50 };
      act(() => {
        window.dispatchEvent(new PointerEvent('pointermove', finger(150)));
        window.dispatchEvent(new PointerEvent('pointermove', up));
      });
      expect(segment).toHaveClass('is-drop-target');
      act(() => {
        window.dispatchEvent(new PointerEvent('pointerup', up));
      });
      expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, status);
      expect(shown.onReorder).not.toHaveBeenCalled();
    });
  }

  it('trashes only the unpicked card dropped fast on Trash, not the picked one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    layOut();
    // Gear is picked by a hold let go where it was.
    const gearFinger = { ...finger(150), pointerId: 22 };
    fireEvent.pointerDown(
      tileOf('Gear').querySelector('.start-tile-open')!,
      gearFinger
    );
    act(() => {
      vi.advanceTimersByTime(600);
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', gearFinger));
      vi.advanceTimersByTime(700);
    });
    expect(
      screen.getByRole('checkbox', { name: 'Select Gear' })
    ).toHaveAttribute('aria-checked', 'true');
    const trash = screen.getByRole('button', { name: 'Trash' });
    const rowHit = document.elementFromPoint;
    document.elementFromPoint = (x: number, y: number) =>
      y < 100 ? trash : rowHit(x, y);
    // Bracket, not picked when pressed, is held (the hold picks it too)
    // and flicked onto Trash: the move and the lift come before React
    // draws the move's taking back of that pick.
    holdBracket();
    const up = { ...finger(150), clientY: 50 };
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', up));
      window.dispatchEvent(new PointerEvent('pointerup', up));
    });
    expect(shown.onMoveToShelf).toHaveBeenCalledTimes(1);
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, 'deleted');
  });

  it("keeps a mouse drag's project when a finger taps another card meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    layOut();
    const trash = screen.getByRole('button', { name: 'Trash' });
    const rowHit = document.elementFromPoint;
    document.elementFromPoint = (x: number, y: number) =>
      y < 100 ? trash : rowHit(x, y);
    // A mouse drags Bracket off its spot...
    const mouse = { ...finger(50), pointerType: 'mouse', pointerId: 31 };
    fireEvent.pointerDown(
      tileOf('Bracket').querySelector('.start-tile-open')!,
      mouse
    );
    act(() => {
      window.dispatchEvent(
        new PointerEvent('pointermove', { ...mouse, clientX: 60 })
      );
    });
    expect(tileOf('Bracket')).toHaveClass('is-dragging');
    // ...a finger on the touchscreen taps Gear, which the drag under way
    // does not take...
    const tap = { ...finger(150), pointerId: 32 };
    fireEvent.pointerDown(
      tileOf('Gear').querySelector('.start-tile-open')!,
      tap
    );
    fireEvent.pointerUp(window, tap);
    // ...and the mouse lets go over Trash: Bracket goes, and only Bracket.
    const over = { ...mouse, clientX: 150, clientY: 50 };
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', over));
      window.dispatchEvent(new PointerEvent('pointerup', over));
    });
    expect(shown.onMoveToShelf).toHaveBeenCalledTimes(1);
    expect(shown.onMoveToShelf).toHaveBeenCalledWith(bracket, 'deleted');
    // The mouse's drop click is swallowed for one task; let that pass.
    act(() => {
      vi.advanceTimersByTime(1);
    });
  });

  it('lets a key press a shelf segment after a hold that sent no click', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderCompact();
    layOut();
    holdBracket();
    // Let go where it was, and the browser sends no click for it.
    release(50);
    act(() => {
      vi.advanceTimersByTime(700);
    });
    const archive = within(
      screen.getByRole('group', { name: 'Shelves' })
    ).getByRole('button', { name: 'Archive' });
    // Enter on Archive clicks it, with no pointer (`detail` 0).
    fireEvent.click(archive, { detail: 0 });
    expect(archive).toHaveAttribute('aria-pressed', 'true');
  });

  it('only picks under a search, where the shelf cannot be reordered', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { props: shown } = await renderCompact();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search projects' }),
      {
        target: { value: 'r' }
      }
    );
    layOut();
    holdBracket();
    expect(tileOf('Bracket')).not.toHaveClass('is-dragging');
    expect(document.documentElement).not.toHaveClass('is-tile-lifted');
    moveTo(190);
    release(190);
    expect(shown.onReorder).not.toHaveBeenCalled();
    expect(
      screen.getByRole('checkbox', { name: 'Select Bracket' })
    ).toHaveAttribute('aria-checked', 'true');
  });
});

describe('the compact storage card', () => {
  const MB = 1024 * 1024;

  async function openStorage(
    overrides: Partial<ComponentProps<typeof StartScreen>> = {}
  ) {
    const load = vi.fn();
    await renderCompact({
      signedIn: true,
      // All saved: the readout then shows its figure, not "Save all".
      cloudProjectIds: new Set([bracket, gear, old].map((p) => p.projectId)),
      loadStorageUsage: load.mockResolvedValue({
        projectCount: 12,
        trashedProjectCount: 1,
        documentBytes: 20 * MB,
        revisionBytes: 30 * MB,
        revisionCount: 34,
        projectStorageBytes: 40 * MB,
        artifactBytes: 2 * MB,
        artifactReservedBytes: 0,
        storageBytes: 42 * MB,
        storageLimitBytes: 1024 * MB,
        documentLimitBytes: 16 * MB,
        maxRevisionsPerProject: 50,
        artifactCount: 7,
        artifactLimitBytes: 1024 * MB
      }),
      ...overrides
    });
    await waitFor(() => expect(load).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    const opener = screen.getByRole('button', { name: /^Storage details/ });
    fireEvent.click(opener);
    const details = await screen.findByRole('region', { name: 'Storage' });
    return { opener, details };
  }

  // 2 Dec 2026 recording: on a phone the details were a popover that a
  // touch to scroll put away, repeating the figure the readout shows.
  it('unfolds in place, and a touch elsewhere does not fold it', async () => {
    const { opener, details } = await openStorage();
    expect(screen.queryByRole('dialog', { name: 'Storage' })).toBeNull();
    expect(opener).toHaveAttribute('aria-expanded', 'true');
    expect(opener).not.toHaveAttribute('aria-haspopup');
    expect(details).toHaveClass('is-inline');
    // The readout already says "42 MB of 1 GB" and draws the meter.
    expect(within(details).queryByRole('meter')).toBeNull();
    expect(within(details).getByText('982 MB free')).toBeInTheDocument();
    expect(within(details).getByText('4% used')).toBeInTheDocument();
    expect(
      within(details).getByText('Imports and exports')
    ).toBeInTheDocument();
    expect(
      within(details).queryByRole('button', { name: 'Close storage details' })
    ).toBeNull();

    fireEvent.pointerDown(tileOf('Bracket'));
    expect(screen.getByRole('region', { name: 'Storage' })).toBe(details);

    // Design review: it folds back into the readout rather than vanishing
    // in a frame, and takes no input on the way out.
    fireEvent.click(opener);
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    const fold = details.closest('.storage-fold')!;
    expect(fold).toHaveClass('is-closing');
    expect(fold).toHaveAttribute('inert');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Storage' })).toBeNull()
    );
  });

  it('unfolds again when reopened while it folds away', async () => {
    const { opener, details } = await openStorage();
    fireEvent.click(opener);
    fireEvent.click(opener);
    const fold = details.closest('.storage-fold')!;
    expect(fold).not.toHaveClass('is-closing');
    expect(fold).not.toHaveAttribute('inert');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.getByRole('region', { name: 'Storage' })).toBe(details);
  });

  // PR review: with a project still to save, the readout's line action
  // takes the figure's place, so the details must say it themselves. The
  // design review: in the same one summary line, never a second meter.
  it('says the figure itself when the readout cannot, without a second meter', async () => {
    const { details } = await openStorage({
      cloudProjectIds: new Set([bracket.projectId])
    });
    expect(
      within(details).getByText('42 MB of 1 GB · 982 MB free')
    ).toBeInTheDocument();
    expect(within(details).getByText('4% used')).toBeInTheDocument();
    expect(within(details).queryByRole('meter')).toBeNull();
  });

  it('offers Sign in once, in the readout, when signed out', async () => {
    await renderCompact({ signedIn: false, onSignIn: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Storage details' }));
    const details = await screen.findByRole('region', { name: 'Storage' });
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
    expect(
      within(details).queryByRole('button', { name: 'Sign in' })
    ).toBeNull();
  });

  it('folds on Escape from the readout, but not from the search', async () => {
    const { opener } = await openStorage();
    fireEvent.keyDown(
      screen.getByRole('searchbox', { name: 'Search projects' }),
      {
        key: 'Escape'
      }
    );
    expect(screen.getByRole('region', { name: 'Storage' })).toBeInTheDocument();

    opener.focus();
    fireEvent.keyDown(opener, { key: 'Escape' });
    expect(opener).toHaveAttribute('aria-expanded', 'false');
    expect(opener).toHaveFocus();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Storage' })).toBeNull()
    );
  });
});
