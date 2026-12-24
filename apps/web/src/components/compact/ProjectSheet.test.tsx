import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { COMPACT_ENTRIES } from '../../lib/actions/registry';
import { AppShell } from '../AppShell';
// The shell loads this lazily; loaded here, no test waits on the transform.
import './CompactWorkspace';
import type { PaletteCommand } from '../CommandBar';
import type { CompactChromeProps, CompactProjectSheet } from './compactSlots';
import { COMPACT_PANEL_ORDER } from './panelSheet';

function command(id: string, label: string): PaletteCommand {
  return { id, label, group: 'File', run: vi.fn() };
}

const FILE_COMMANDS: PaletteCommand[] = [
  command('file-save', 'Save revision'),
  command('file-save-named', 'Save revision as…'),
  command('file-export-step', 'Export STEP'),
  command('file-export-mesh', 'Export mesh…'),
  command('file-export-project', 'Export project'),
  command('file-import', 'Import CAD files…'),
  command('file-import-project', 'Import project…'),
  command('project-duplicate', 'Duplicate project'),
  command('file-display-units-cm', 'Show lengths in centimeters'),
  command('file-home', 'Back to projects'),
  // A File row the sheet has no place for still shows.
  command('file-export-something-new', 'Export something new')
];

const MESH_NOTE =
  'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
const MESH_ONLY_REFUSAL =
  'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';

function project(
  overrides: Partial<CompactProjectSheet> = {}
): CompactProjectSheet {
  return {
    renameDisabledReason: null,
    onRename: vi.fn(),
    onProperties: vi.fn(),
    share: { label: 'Share', run: vi.fn() },
    onComments: vi.fn(),
    displayUnits: {
      shown: 'mm',
      stored: 'mm',
      onChange: vi.fn(),
      disabledReason: null,
      onConvertStored: vi.fn(),
      convertDisabledReason: null
    },
    exportIges: { disabledReason: null, run: vi.fn() },
    archiveLocalSources: { count: 2, disabledReason: null, run: vi.fn() },
    storedFiles: [
      {
        id: 'artifact-1',
        name: 'bracket.step',
        detail: 'step · 12 KB',
        download: vi.fn()
      }
    ],
    onStorage: vi.fn(),
    ...overrides
  };
}

function chrome(
  overrides: Partial<CompactChromeProps & { sheetKey: string }> = {}
) {
  return {
    projectName: 'Bracket',
    saveState: 'synced' as const,
    workspaceMode: 'build' as const,
    modeLockedReason: () => null,
    shareLink: false,
    onWorkspaceMode: vi.fn(),
    canUndo: true,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onHome: vi.fn(),
    onSearch: vi.fn(),
    onSettings: vi.fn(),
    onHelp: vi.fn(),
    onGuide: vi.fn(),
    fileCommands: FILE_COMMANDS,
    project: project(),
    selectionLabel: null,
    reducedMotion: false,
    panels: {
      open: null,
      available: COMPACT_PANEL_ORDER,
      disabledReason: null,
      content: null,
      onOpen: vi.fn(),
      warningCount: 0
    },
    selection: null,
    editRefusal: null,
    sheetKey: '',
    ...overrides
  };
}

function shell(compact: ReturnType<typeof chrome>) {
  return (
    <AppShell
      topBar={<header className="topbar">top</header>}
      toolBar={null}
      sidebar={null}
      viewer={<div className="viewer-shell">viewer</div>}
      inspector={null}
      command={null}
      assistant={null}
      sidebarWidth={252}
      assistantWidth={360}
      readout={<output>readout</output>}
      compact={compact}
    />
  );
}

/** Opens the project sheet the way a phone does: a tap on the name. */
async function openProjectSheet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Bracket' }));
  return document.querySelector<HTMLElement>(
    '.compact-sheet-body[data-page="project"]'
  )!;
}

describe('the compact project sheet', () => {
  it('opens from the header name and closes from it again', async () => {
    render(shell(chrome()));
    const name = await screen.findByRole('button', { name: 'Bracket' });
    // Still the page's heading, as the frame drew it.
    expect(screen.getByRole('heading', { name: 'Bracket' })).toContainElement(
      name
    );
    fireEvent.click(name);
    expect(name).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('heading', { name: 'Project & file' })
    ).toBeVisible();
    fireEvent.click(name);
    expect(name).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('heading', { name: 'Project & file' })
    ).toBeNull();
  });

  it('holds every File row, grouped, and the rows it adds', async () => {
    const props = chrome();
    render(shell(props));
    const page = within(await openProjectSheet());
    for (const label of [
      'Properties',
      'Share',
      'Comments',
      // The shared commands under the phone's short names (shortLabels.ts).
      'Duplicate',
      'Save',
      'Save as',
      'Export STEP',
      'Export IGES',
      'Export mesh',
      'Export project',
      'Import CAD',
      'Import project',
      'Export something new',
      'Archive sources',
      'Storage',
      'bracket.step'
    ]) {
      expect(page.getByRole('button', { name: label }), label).toBeVisible();
    }
    // The long names, and their trailing "…", are the command bar's alone.
    for (const label of [
      'Duplicate project',
      'Save revision',
      'Save revision as…',
      'Export mesh…',
      'Import CAD files…',
      'Archive local sources',
      'Account storage'
    ]) {
      expect(page.queryByRole('button', { name: label }), label).toBeNull();
    }
    // The header's own back button, and the units row, stand for these.
    expect(page.queryByRole('button', { name: 'Back to projects' })).toBeNull();
    expect(page.queryByRole('button', { name: 'All projects' })).toBeNull();
    for (const label of ['Show lengths in centimeters', 'Use centimeters']) {
      expect(page.queryByRole('button', { name: label }), label).toBeNull();
    }
    for (const group of ['Revisions', 'Export', 'Import', 'Units', 'Other']) {
      expect(page.getByRole('heading', { name: group })).toBeVisible();
    }

    fireEvent.click(page.getByRole('button', { name: 'Export STEP' }));
    expect(
      FILE_COMMANDS.find((row) => row.id === 'file-export-step')!.run
    ).toHaveBeenCalledTimes(1);
    // A row runs with the pages closed, as More's rows do.
    expect(
      screen.queryByRole('heading', { name: 'Project & file' })
    ).toBeNull();
  });

  it('renames in place, and stores nothing unchanged or blank', async () => {
    const props = chrome();
    render(shell(props));
    const page = within(await openProjectSheet());
    const field = page.getByRole('textbox', { name: 'Project name' });
    const rename = page.getByRole('button', { name: 'Rename' });
    expect(field).toHaveValue('Bracket');
    expect(rename).toBeDisabled();
    fireEvent.change(field, { target: { value: '   ' } });
    expect(rename).toBeDisabled();
    fireEvent.change(field, { target: { value: '  Bracket v2 ' } });
    fireEvent.click(rename);
    expect(props.project!.onRename).toHaveBeenCalledWith('Bracket v2');
  });

  it('says why a project cannot be renamed here', async () => {
    render(
      shell(
        chrome({
          project: project({
            renameDisabledReason: 'Only the project owner can rename'
          })
        })
      )
    );
    const page = within(await openProjectSheet());
    const field = page.getByRole('textbox', { name: 'Project name' });
    expect(field).toBeDisabled();
    expect(field).toHaveAttribute('title', 'Only the project owner can rename');
  });

  it('opens Properties, sharing, comments and storage, and saves a stored file', async () => {
    const props = chrome();
    const sheet = props.project!;
    for (const [label, handler] of [
      ['Properties', sheet.onProperties],
      ['Share', sheet.share!.run],
      ['Comments', sheet.onComments],
      ['Storage', sheet.onStorage],
      ['Archive sources', sheet.archiveLocalSources!.run],
      ['Export IGES', sheet.exportIges!.run],
      ['bracket.step', sheet.storedFiles[0]!.download]
    ] as const) {
      const { unmount } = render(shell(props));
      const page = within(await openProjectSheet());
      fireEvent.click(page.getByRole('button', { name: label }));
      expect(handler, label).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('names the mesh references STEP and IGES leave out before they run (#2102)', async () => {
    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    render(
      shell(
        chrome({
          fileCommands: FILE_COMMANDS.map((entry) =>
            entry.id === 'file-export-step' ? { ...entry, note } : entry
          ),
          project: project({
            exportIges: { disabledReason: null, note, run: vi.fn() }
          })
        })
      )
    );
    const page = within(await openProjectSheet());
    for (const label of ['Export STEP', 'Export IGES']) {
      const row = page.getByRole('button', { name: label });
      expect(row).toBeEnabled();
      expect(row).toHaveAccessibleDescription(note);
    }
  });

  it('shows a mesh-only refusal over STEP and IGES, not only in a tooltip (#2460)', async () => {
    render(
      shell(
        chrome({
          fileCommands: FILE_COMMANDS.map((entry) =>
            entry.id === 'file-export-step'
              ? { ...entry, disabledReason: MESH_ONLY_REFUSAL }
              : entry
          ),
          project: project({
            exportIges: { disabledReason: MESH_ONLY_REFUSAL, run: vi.fn() }
          })
        })
      )
    );
    const page = within(await openProjectSheet());
    expect(page.getByText(MESH_ONLY_REFUSAL)).toBeVisible();
    for (const label of ['Export STEP', 'Export IGES']) {
      const row = page.getByRole('button', { name: label });
      expect(row).toBeDisabled();
      expect(row).toHaveAccessibleDescription(MESH_ONLY_REFUSAL);
    }
    expect(page.getByRole('button', { name: 'Export mesh' })).toBeEnabled();
  });

  it('reads the STEP and IGES plan while the sheet is open (#2097, #2102)', async () => {
    const released = vi.fn();
    const shown = vi.fn(() => released);
    render(shell(chrome({ project: project({ onExactExportShown: shown }) })));
    expect(shown).not.toHaveBeenCalled();
    await openProjectSheet();
    expect(shown).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
  });

  it('leaves out what the project does not offer', async () => {
    render(
      shell(
        chrome({
          project: project({
            onProperties: null,
            share: null,
            onComments: null,
            exportIges: null,
            archiveLocalSources: {
              count: 0,
              disabledReason: null,
              run: vi.fn()
            },
            storedFiles: [],
            onStorage: null
          })
        })
      )
    );
    const page = within(await openProjectSheet());
    for (const label of [
      'Properties',
      'Share',
      'Comments',
      'Export IGES',
      'Archive sources',
      'Storage'
    ]) {
      expect(page.queryByRole('button', { name: label }), label).toBeNull();
    }
    // Nothing to list or clean up: no Stored files group, empty or not.
    expect(page.queryByRole('heading', { name: 'Stored files' })).toBeNull();
    expect(page.queryByText('No files yet')).toBeNull();
  });

  it('says a reason the export rows share once, over them', async () => {
    const reason = 'Create a body before exporting.';
    render(
      shell(
        chrome({
          fileCommands: FILE_COMMANDS.map((entry) =>
            entry.id === 'file-export-step' || entry.id === 'file-export-mesh'
              ? { ...entry, disabledReason: reason }
              : entry
          ),
          project: project({
            exportIges: { disabledReason: reason, run: vi.fn() }
          })
        })
      )
    );
    const page = within(await openProjectSheet());
    expect(page.getAllByText(reason)).toHaveLength(1);
    for (const label of ['Export STEP', 'Export IGES', 'Export mesh']) {
      const row = page.getByRole('button', { name: label });
      expect(row, label).toBeDisabled();
      expect(row, label).toHaveAccessibleDescription(reason);
    }
    // A row the reason does not hold stays as it was.
    expect(page.getByRole('button', { name: 'Export project' })).toBeEnabled();
  });

  it('drops the group title from its rows, keeping their whole names', async () => {
    render(shell(chrome()));
    const page = within(await openProjectSheet());
    for (const [name, shown] of [
      ['Export STEP', 'STEP'],
      ['Export mesh', 'Mesh'],
      ['Export project', 'Project'],
      ['Import CAD', 'CAD'],
      ['Import project', 'Project'],
      // Not the group's word: as it was.
      ['Save as', 'Save as']
    ] as const) {
      expect(page.getByRole('button', { name }), name).toHaveTextContent(
        new RegExp(`^${shown}$`)
      );
    }
  });

  it('shows units without the note the chosen unit already says', async () => {
    const { unmount } = render(shell(chrome()));
    let page = within(await openProjectSheet());
    expect(page.getByRole('radio', { name: /millimet/i })).toBeChecked();
    expect(page.queryByText(/Lengths are shown and typed in/)).toBeNull();
    unmount();
    // Shown in one unit and stored in another: that still needs saying.
    render(
      shell(
        chrome({
          project: project({
            displayUnits: { ...project().displayUnits!, shown: 'inch' }
          })
        })
      )
    );
    page = within(await openProjectSheet());
    expect(
      page.getByText(/Shown in inches, stored in millimeters/)
    ).toBeVisible();
  });

  it('reaches the one project and file page from More', async () => {
    render(shell(chrome()));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Project & file' }));
    expect(
      screen.getByRole('heading', { name: 'Project & file' })
    ).toBeVisible();
    // Both of More's old rows: the project's own, and the file's exports.
    expect(screen.getByRole('textbox', { name: 'Project name' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Export STEP' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Guide' })).toBeVisible();
    // A second page of the same exports is gone (the iPhone review).
    expect(screen.queryByRole('button', { name: 'File' })).toBeNull();
  });

  it('reopens the modeling guide from More', async () => {
    const props = chrome();
    render(shell(props));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guide' }));
    expect(props.onGuide).toHaveBeenCalledTimes(1);
  });

  it('turns the header search into its way out while the search is open', async () => {
    const props = chrome({ searchOpen: true, onCloseSearch: vi.fn() });
    render(shell(props));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Close the command bar' })
    );
    expect(props.onCloseSearch).toHaveBeenCalledTimes(1);
    // The way in is More's Search row, never a second header button.
    const header = document.querySelector<HTMLElement>('.compact-header')!;
    expect(
      within(header).queryByRole('button', {
        name: /^(Search|Open the command bar)$/
      })
    ).toBeNull();
  });
});

/**
 * Slice 10's registry entries (`COMPACT_ENTRIES`), each opened with taps
 * alone: no key, no hover, no right button. Settings' two are covered by
 * `SettingsPage.compact.test.tsx`.
 */
describe('slice 10 compact entries open by taps', () => {
  const tapPaths: Record<
    string,
    (props: ReturnType<typeof chrome>) => Promise<() => void>
  > = {
    'project-rename': async (props) => {
      const page = within(await openProjectSheet());
      fireEvent.change(page.getByRole('textbox', { name: 'Project name' }), {
        target: { value: 'Renamed' }
      });
      fireEvent.click(page.getByRole('button', { name: 'Rename' }));
      return () =>
        expect(props.project!.onRename).toHaveBeenCalledWith('Renamed');
    },
    'project-duplicate': async () => {
      const page = within(await openProjectSheet());
      fireEvent.click(page.getByRole('button', { name: 'Duplicate' }));
      return () =>
        expect(
          FILE_COMMANDS.find((row) => row.id === 'project-duplicate')!.run
        ).toHaveBeenCalled();
    },
    ...Object.fromEntries(
      (
        [
          ['mm', 'Millimeters (mm)'],
          ['cm', 'Centimeters (cm)'],
          ['m', 'Meters (m)'],
          ['inch', 'Inches (in)']
        ] as const
      ).map(([unit, name]) => [
        `file-display-units-${unit}`,
        async (props: ReturnType<typeof chrome>) => {
          const page = within(await openProjectSheet());
          fireEvent.click(page.getByRole('radio', { name }));
          return () =>
            unit === 'mm'
              ? // Already shown: the radio holds, nothing changes.
                expect(page.getByRole('radio', { name })).toHaveAttribute(
                  'aria-checked',
                  'true'
                )
              : expect(
                  props.project!.displayUnits!.onChange
                ).toHaveBeenCalledWith(unit);
        }
      ])
    ),
    // The command bar: More's first row, Search (the header's mode menu
    // took its button).
    'command-slash': async (props) => {
      fireEvent.click(await screen.findByRole('button', { name: 'More' }));
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      return () => expect(props.onSearch).toHaveBeenCalledTimes(1);
    },
    'assistant-toggle': async (props) => {
      fireEvent.click(await screen.findByRole('button', { name: 'More' }));
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      return () => expect(props.onSearch).toHaveBeenCalledTimes(1);
    }
  };

  it('names every slice 10 entry here or in Settings', () => {
    const slice10 = [
      ...Object.keys(tapPaths),
      'file-export-diagnostics',
      'file-export-interaction-log'
    ];
    for (const id of slice10) {
      expect(COMPACT_ENTRIES[id], id).toBeDefined();
    }
  });

  for (const [id, path] of Object.entries(tapPaths)) {
    it(`reaches ${id} (${COMPACT_ENTRIES[id]})`, async () => {
      const props = chrome();
      render(shell(props));
      const check = await path(props);
      check();
    });
  }
});

/** Opens More › Project & file, which holds the exports. */
async function openFilePage() {
  fireEvent.click(await screen.findByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('button', { name: 'Project & file' }));
  return document.querySelector<HTMLElement>(
    '.compact-sheet-body[data-page="project"]'
  )!;
}

describe('the compact project page’s file rows (#2460)', () => {
  it('says in the STEP row which mesh references it leaves out', async () => {
    render(
      shell(
        chrome({
          fileCommands: FILE_COMMANDS.map((entry) =>
            entry.id === 'file-export-step'
              ? { ...entry, note: MESH_NOTE }
              : entry
          )
        })
      )
    );
    const page = within(await openFilePage());
    const step = page.getByRole('button', { name: 'Export STEP' });
    expect(step).toBeEnabled();
    expect(within(step).getByText(MESH_NOTE)).toBeVisible();
    expect(step).toHaveAccessibleDescription(MESH_NOTE);
    // The mesh export, which writes the reference, says nothing of it.
    expect(
      page.getByRole('button', { name: 'Export mesh' })
    ).not.toHaveAccessibleDescription();
  });

  it('says why STEP is off for mesh references alone', async () => {
    const commands = FILE_COMMANDS.map((entry) =>
      entry.id === 'file-export-step'
        ? { ...entry, disabledReason: MESH_ONLY_REFUSAL }
        : entry
    );
    render(shell(chrome({ fileCommands: commands })));
    const page = within(await openFilePage());
    const step = page.getByRole('button', { name: 'Export STEP' });
    expect(step).toBeDisabled();
    expect(within(step).getByText(MESH_ONLY_REFUSAL)).toBeVisible();
    expect(step).toHaveAccessibleDescription(MESH_ONLY_REFUSAL);
    // Mesh export stays on, and the row runs its command after the page
    // closes.
    const mesh = page.getByRole('button', { name: 'Export mesh' });
    expect(mesh).toBeEnabled();
    fireEvent.click(mesh);
    expect(
      commands.find((entry) => entry.id === 'file-export-mesh')!.run
    ).toHaveBeenCalledTimes(1);
  });

  it('reads the STEP and IGES plan while the page is open', async () => {
    const released = vi.fn();
    const shown = vi.fn(() => released);
    render(shell(chrome({ project: project({ onExactExportShown: shown }) })));
    expect(shown).not.toHaveBeenCalled();
    await openFilePage();
    expect(shown).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('says a reason several File rows share once, over them', async () => {
    const reason = 'Create a body before exporting.';
    render(
      shell(
        chrome({
          fileCommands: FILE_COMMANDS.map((entry) =>
            entry.id === 'file-export-step' || entry.id === 'file-export-mesh'
              ? { ...entry, disabledReason: reason }
              : entry
          )
        })
      )
    );
    await openFilePage();
    expect(screen.getAllByText(reason)).toHaveLength(1);
    for (const label of ['Export STEP', 'Export mesh'])
      expect(
        screen.getByRole('button', { name: label }),
        label
      ).toHaveAccessibleDescription(reason);
  });
});
