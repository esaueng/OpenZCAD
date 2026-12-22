import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandContextFor } from '../../lib/commandContext';
import { resetInspectPaletteForTests } from '../../lib/inspectPalette';
import CompactWorkspace from './CompactWorkspace';
import type { CompactBuildProps } from './compactSlots';
import { COMPACT_PANEL_ORDER, type CompactPanelId } from './panelSheet';

afterEach(() => {
  resetInspectPaletteForTests();
  localStorage.clear();
});

const BUILD: CompactBuildProps = {
  context: commandContextFor({
    edgeCount: 0,
    faceSelected: false,
    bodyCount: 0,
    regionCount: 0
  }),
  pick: null,
  availability: {
    sketchCount: 0,
    liveBodyCount: 0,
    exactGeometryReady: true,
    hasEdgeSelected: false
  },
  activeTool: null,
  recentTools: [],
  pinnedTools: ['box'],
  onLaunchTool: vi.fn()
};

/**
 * Build as the workspace runs it: History's row opens an edit form in the
 * sheet in the panel's place, and Measure on ends that edit with it.
 */
function Workspace({ tablet = false }: { tablet?: boolean }) {
  const [panel, setPanel] = useState<CompactPanelId | null>(null);
  const [editing, setEditing] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const toggle = (next: boolean) => {
    if (next) setEditing(false);
    setMeasuring(next);
  };
  return (
    <div className="app-shell" data-shell="compact">
      <CompactWorkspace
        projectName="Bracket"
        saveState="synced"
        workspaceMode="build"
        modeLockedReason={() => null}
        shareLink={false}
        onWorkspaceMode={vi.fn()}
        canUndo={false}
        canRedo={false}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onFit={vi.fn()}
        onHome={vi.fn()}
        onSearch={vi.fn()}
        onSettings={vi.fn()}
        onHelp={vi.fn()}
        fileCommands={[]}
        selectionLabel={null}
        reducedMotion={false}
        tablet={tablet}
        panels={{
          open: panel,
          available: COMPACT_PANEL_ORDER,
          disabledReason: null,
          content: (
            <button
              type="button"
              onClick={() => {
                setPanel(null);
                setEditing(true);
              }}
            >
              Box 1
            </button>
          ),
          onOpen: setPanel,
          warningCount: 0
        }}
        selection={null}
        editRefusal={null}
        build={{
          ...BUILD,
          measure: {
            on: measuring,
            toggle,
            dock: measuring ? (
              <aside aria-label="Measurement workbench" />
            ) : null
          }
        }}
        inspect={{
          measure: { on: measuring, toggle, disabledReason: null },
          section: {
            current: null,
            rangeFor: () => ({ min: 0, max: 10 }),
            outline: { kind: 'none' } as never,
            units: 'mm',
            onToggle: vi.fn(),
            onPlane: vi.fn(),
            onOffset: vi.fn(),
            onCommit: vi.fn(),
            onFlip: vi.fn(),
            onExport: vi.fn()
          },
          display: {
            settings: { displayMode: 'shaded-edges', showGrid: true } as never,
            projection: 'perspective',
            onDisplayMode: vi.fn(),
            onToggleXray: vi.fn(),
            onToggleProjection: vi.fn(),
            onToggleOrbitMode: vi.fn(),
            onToggleGrid: vi.fn(),
            onFit: vi.fn()
          },
          views: { onView: vi.fn() }
        }}
        sheetContent={
          editing ? (
            <form aria-label="Edit Box 1">
              <button type="button" onClick={() => setEditing(false)}>
                Done
              </button>
            </form>
          ) : null
        }
        hasSheetContent={editing}
        sheetKey={editing ? 'edit' : ''}
        onCommandRowHost={vi.fn()}
        onOverlayHost={vi.fn()}
      />
    </div>
  );
}

const sheet = () => document.querySelector<HTMLElement>('.compact-sheet')!;
const heading = (name: string) =>
  within(sheet()).queryByRole('heading', { name });
const workbench = () =>
  within(sheet()).queryByRole('complementary', {
    name: 'Measurement workbench'
  });
const measure = () =>
  within(screen.getByRole('toolbar', { name: 'Inspection tools' })).getByRole(
    'button',
    { name: 'Measure' }
  );
const panelButton = (name: string) =>
  within(screen.getByRole('group', { name: 'Panels' })).getByRole('button', {
    name
  });
/** The panel's page loads lazily. */
const historyRow = () => screen.findByRole('button', { name: 'Box 1' });
/** Past the two frames a returning panel takes to scroll back. */
const settle = () =>
  act(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done()))
      )
  );

describe('Measure’s page in Build', () => {
  it('stands in place of an edit from History that Measure ended', async () => {
    render(<Workspace />);
    fireEvent.click(panelButton('History'));
    fireEvent.click(await historyRow());
    expect(screen.getByRole('form', { name: 'Edit Box 1' })).toBeVisible();
    fireEvent.click(measure());
    await settle();
    expect(heading('Measure')).toBeVisible();
    expect(workbench()).toBeVisible();
    expect(panelButton('History')).toHaveAttribute('aria-pressed', 'false');

    // Measure off, that edit's History stays gone.
    fireEvent.click(measure());
    await settle();
    expect(heading('History')).toBeNull();
    expect(sheet()).toHaveAttribute('data-detent', 'peek');
  });

  it('leaves History to come back after an edit that ends by itself', async () => {
    render(<Workspace />);
    fireEvent.click(panelButton('History'));
    fireEvent.click(await historyRow());
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await settle();
    expect(heading('History')).toBeVisible();
  });

  it('goes with Measure from under a docked History, which stays', async () => {
    render(<Workspace tablet />);
    fireEvent.click(measure());
    await waitFor(() => expect(workbench()).toBeVisible());
    fireEvent.click(panelButton('History'));
    await historyRow();
    // Docked, the panel pins Build's tray to the stage.
    expect(
      document.querySelector('.compact-stage-controls .compact-tray')
    ).not.toBeNull();
    sheet().dataset.nav = 'untouched';
    fireEvent.click(measure());
    await settle();
    expect(measure()).toHaveAttribute('aria-pressed', 'false');
    expect(await historyRow()).toBeVisible();
    expect(sheet().dataset.nav).toBe('untouched');
    // Nothing is left behind History: it closes to the tray.
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await settle();
    expect(heading('Measure')).toBeNull();
    expect(sheet()).toHaveAttribute('data-detent', 'peek');
  });

  it('opens over a docked History, and is there again once one shuts', async () => {
    render(<Workspace tablet />);
    fireEvent.click(panelButton('History'));
    await historyRow();
    fireEvent.click(measure());
    await waitFor(() => expect(workbench()).toBeVisible());
    expect(heading('Measure')).toBeVisible();

    fireEvent.click(panelButton('History'));
    await historyRow();
    fireEvent.click(panelButton('History'));
    await waitFor(() => expect(workbench()).toBeVisible());
    expect(measure()).toHaveAttribute('aria-pressed', 'true');
    expect(panelButton('History')).toHaveAttribute('aria-pressed', 'false');
  });
});
