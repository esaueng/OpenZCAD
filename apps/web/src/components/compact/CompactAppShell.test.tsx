import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../AppShell';
// The shell loads this lazily; loaded here, no test waits on the transform.
import './CompactWorkspace';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { commandContextFor } from '../../lib/commandContext';
import { writeLayoutPreference } from '../../lib/layoutPreference';
import { InPlaceCommandBar } from '../InPlaceCommandBar';
import { NumericKeypad } from '../NumericKeypad';
import { CompactPanelSheet } from './CompactPanelSheet';
import { TrayRow } from './CompactTray';
import { TRAY_REASON_MS } from './ContextTray';
import {
  CompactCommandTrayContext,
  shutCompactPanel,
  useCompactCommandRowHost,
  type CompactChromeProps
} from './compactSlots';
import { COMPACT_PANEL_ORDER, type CompactPanelId } from './panelSheet';

function chrome(
  overrides: Partial<
    CompactChromeProps & {
      sheetKey: string;
      commandOnStage: boolean;
      planePrompt: boolean;
    }
  > = {}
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
    fileCommands: [
      {
        id: 'file-export-step',
        label: 'Export STEP',
        group: 'File',
        run: vi.fn()
      }
    ],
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

function shell(
  compact: ReturnType<typeof chrome> | null,
  slots: {
    inspector?: React.ReactNode;
    command?: React.ReactNode;
    viewer?: React.ReactNode;
    tray?: React.ReactNode;
  } = {}
) {
  return (
    <AppShell
      topBar={<header className="topbar">top</header>}
      toolBar={null}
      sidebar={null}
      viewer={slots.viewer ?? <div className="viewer-shell">viewer</div>}
      inspector={slots.inspector ?? null}
      command={slots.command ?? null}
      assistant={null}
      sidebarWidth={252}
      assistantWidth={360}
      readout={<output>readout</output>}
      compact={compact}
      compactTray={slots.tray ?? null}
    />
  );
}

/** Build with a body in the project and nothing picked or running. */
function restingBuild() {
  return {
    context: commandContextFor({
      edgeCount: 0,
      faceSelected: false,
      bodyCount: 0,
      regionCount: 0
    }),
    pick: null,
    availability: {
      sketchCount: 0,
      liveBodyCount: 1,
      exactGeometryReady: true,
      hasEdgeSelected: false
    },
    activeTool: null,
    recentTools: [],
    pinnedTools: [],
    onLaunchTool: vi.fn()
  };
}

/** The header's mode pill: `Workspace mode: <current>`. */
function modePill(current: string) {
  return screen.findByRole('button', { name: `Workspace mode: ${current}` });
}

/** Opens the header's mode menu from its pill. */
async function openModeMenu(current: string) {
  const pill = await modePill(current);
  fireEvent.click(pill);
  return screen.getByRole('menu', { name: 'Workspace mode' });
}

/** A mode's menu item: its label, then its one-line hint. */
function modeItem(menu: HTMLElement, label: string) {
  return within(menu).getByRole('menuitemradio', {
    name: new RegExp(`^${label}\\b`)
  });
}

describe('AppShell in the compact workspace', () => {
  it('leaves the regular frame alone without the compact props', () => {
    const { container } = render(shell(null));
    const root = container.querySelector('.app-shell')!;
    expect(root).not.toHaveAttribute('data-shell');
    expect(container.querySelector('.stage-right')).not.toBeNull();
    expect(container.querySelector('.compact-chrome')).toBeNull();
  });

  it('draws the header, tabs, floating controls and one sheet', async () => {
    const props = chrome();
    const { container } = render(shell(props));
    expect(container.querySelector('.app-shell')).toHaveAttribute(
      'data-shell',
      'compact'
    );
    const menu = await openModeMenu('Build');
    expect(screen.getByRole('group', { name: 'Panels' })).toBeVisible();
    expect(container.querySelector('.stage-right')).toBeNull();
    expect(container.querySelectorAll('.compact-sheet')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Bracket' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Saved' })).toBeInTheDocument();

    expect(modeItem(menu, 'Build')).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(modeItem(menu, 'Tweak'));
    expect(props.onWorkspaceMode).toHaveBeenCalledWith('tweak');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(props.onUndo).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
    // More keeps Search even where the header has room for it.
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(props.onSearch).toHaveBeenCalledTimes(1);
  });

  it('keeps locked modes locked and a shared link to its own modes', async () => {
    const locked = chrome({
      modeLockedReason: (mode) =>
        mode === 'build' ? 'This shared project is read-only' : null
    });
    const { unmount } = render(shell(locked));
    const build = modeItem(await openModeMenu('Build'), 'Build');
    expect(build).toBeDisabled();
    expect(build).toHaveAttribute('title', 'This shared project is read-only');
    // The reason stands in for its hint.
    expect(build).toHaveTextContent('This shared project is read-only');
    unmount();

    render(
      shell(
        chrome({
          shareLink: true,
          workspaceMode: 'tweak',
          modeLockedReason: (mode) =>
            mode === 'view' || mode === 'tweak' ? null : 'Not on a link'
        })
      )
    );
    const menu = await openModeMenu('Tweak');
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map(
          (item) => item.querySelector('.compact-mode-item-label')!.textContent
        )
    ).toEqual(['View', 'Tweak']);
    expect(modeItem(menu, 'Tweak')).toHaveAttribute('aria-checked', 'true');
  });

  it('offers the top bar’s “Edit not applied” in the header, with its handler', async () => {
    const onReview = vi.fn();
    const { rerender } = render(shell(chrome()));
    await modePill('Build');
    expect(
      screen.queryByRole('button', { name: /Edit not applied/ })
    ).toBeNull();
    rerender(
      shell(
        chrome({
          editRefusal: {
            message: 'Extrude was not applied: the depth must be above zero.',
            onReview
          }
        })
      )
    );
    const chip = screen.getByRole('button', {
      name: 'Edit not applied: reopen it'
    });
    expect(chip).toHaveTextContent('Edit not applied');
    expect(chip.getAttribute('title')).toContain(
      'the depth must be above zero.'
    );
    fireEvent.click(chip);
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it('puts the command card and the inspector in the sheet', async () => {
    const { container } = render(
      shell(chrome({ sheetKey: 'card:box' }), {
        command: <div>Box card</div>,
        inspector: <div>Inspector form</div>
      })
    );
    await waitFor(() =>
      expect(
        container.querySelector('.compact-sheet')?.getAttribute('data-detent')
      ).toBe('half')
    );
    const sheet = container.querySelector('.compact-sheet')!;
    expect(sheet).toContainElement(screen.getByText('Box card'));
    expect(sheet).toContainElement(screen.getByText('Inspector form'));
  });

  it('rests at peek under a card whose handle is on the model', async () => {
    // A region's Extrude asks for its arrow to be dragged: at half, the
    // card covered the arrow and its value while Done stayed disabled.
    const { container } = render(
      shell(chrome({ sheetKey: 'card:region:extrude', commandOnStage: true }), {
        command: <div>Extrude card</div>
      })
    );
    const sheet = () => container.querySelector('.compact-sheet')!;
    await waitFor(() => expect(sheet()).toHaveAttribute('data-detent', 'peek'));
    expect(sheet()).toContainElement(screen.getByText('Extrude card'));
  });

  it('keeps an iPad’s one-row plane chooser a row through a tap on it', async () => {
    // Raised, it is the panel beside the model, which has the one height: no
    // tap or drag brought the row back.
    writeLayoutPreference('tablet');
    try {
      const { container } = render(
        shell(chrome({ sheetKey: 'card:sketch', planePrompt: true }), {
          command: <div className="sketch-plane-head">Pick a plane</div>
        })
      );
      const sheet = () => container.querySelector('.compact-sheet')!;
      await waitFor(() =>
        expect(sheet()).toHaveAttribute('data-detent', 'peek')
      );
      for (const target of [
        screen.getByText('Pick a plane'),
        screen.getByRole('slider', { name: 'Sheet height' })
      ]) {
        fireEvent.pointerDown(target, { button: 0, pointerId: 1 });
        fireEvent.pointerUp(target, { button: 0, pointerId: 1 });
        expect(sheet()).toHaveAttribute('data-detent', 'peek');
      }
    } finally {
      writeLayoutPreference('automatic');
    }
  });

  it('opens the overflow menu as a sheet page with a Project & file drill-in', async () => {
    const props = chrome();
    render(shell(props));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Project & file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export STEP' }));
    expect(props.fileCommands[0]!.run).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(props.onSettings).toHaveBeenCalledTimes(1);
  });

  it('offers a shared link’s visitor Make a copy from More, in any mode', async () => {
    const plain = render(shell(chrome()));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    expect(
      await screen.findByRole('button', { name: 'Settings' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull();
    plain.unmount();

    for (const workspaceMode of ['view', 'tweak'] as const) {
      const props = chrome({
        shareLink: true,
        workspaceMode,
        onMakeCopy: vi.fn()
      });
      const { unmount } = render(shell(props));
      fireEvent.click(await screen.findByRole('button', { name: 'More' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Make a copy' })
      );
      expect(props.onMakeCopy).toHaveBeenCalledTimes(1);
      // The page closes on the way to the copy's own dialog.
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull()
      );
      unmount();
    }
  });

  it('offers the owner of a shared project their project from More, not a copy', async () => {
    const props = chrome({
      shareLink: true,
      workspaceMode: 'tweak',
      onMakeCopy: vi.fn(),
      onOpenOwnProject: vi.fn()
    });
    render(shell(props));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('button', { name: 'My project' }));
    expect(props.onOpenOwnProject).toHaveBeenCalledTimes(1);
    expect(props.onMakeCopy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(
      await screen.findByRole('button', { name: 'Settings' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull();
  });

  it('marks the document compact while it is up, for portalled dialogs', async () => {
    const root = document.documentElement;
    const { rerender, unmount } = render(shell(chrome()));
    await modePill('Build');
    expect(root).toHaveAttribute('data-shell', 'compact');
    // Back to Full: the regular frame leaves the document unmarked.
    rerender(shell(null));
    expect(root).not.toHaveAttribute('data-shell');
    rerender(shell(chrome()));
    expect(root).toHaveAttribute('data-shell', 'compact');
    unmount();
    expect(root).not.toHaveAttribute('data-shell');
  });

  it('keeps the document marked while any compact frame is up', async () => {
    const root = document.documentElement;
    const first = render(shell(chrome()));
    const second = render(shell(chrome()));
    await waitFor(() =>
      expect(
        document.querySelectorAll('.compact-chrome').length
      ).toBeGreaterThanOrEqual(2)
    );
    expect(root).toHaveAttribute('data-shell', 'compact');
    // One frame leaves; the other is still up, and the mark stays.
    first.unmount();
    expect(root).toHaveAttribute('data-shell', 'compact');
    second.unmount();
    expect(root).not.toHaveAttribute('data-shell');
  });

  it('draws an open keypad as the sheet when the layout turns compact', async () => {
    const keypad = (
      <div className="viewer-shell">
        <NumericKeypad
          request={{
            kind: 'command',
            label: 'Width',
            initial: '20',
            unitKind: 'length',
            commandValueId: 'width'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={() => undefined}
          onCommit={() => undefined}
          onCancel={() => undefined}
        />
      </div>
    );
    const { container, rerender } = render(shell(null, { viewer: keypad }));
    const regular = screen.getByRole('dialog', { name: 'Width value' });
    expect(container.querySelector('.viewer-area')).toContainElement(regular);

    // Phone chosen in Settings with the keypad still open.
    rerender(shell(chrome(), { viewer: keypad }));
    // Never drawn on the stage first: the keypad waits for the overlay host.
    expect(container.querySelector('.viewer-area .numeric-keypad')).toBeNull();
    // Docked at the sheet's foot, so the page over it shortens.
    const host = await waitFor(() => {
      const element = container.querySelector<HTMLElement>(
        '.compact-sheet > .compact-keypad-host'
      );
      expect(element).not.toBeNull();
      return element!;
    });
    const control = await waitFor(() =>
      within(host).getByRole('dialog', { name: 'Width value' })
    );
    expect(document.querySelectorAll('.numeric-keypad')).toHaveLength(1);
    // Placed as the phone's sheet by effects bound to the nodes on screen,
    // and its field holds focus.
    expect(control.style.visibility).toBe('visible');
    expect(control).toHaveAttribute('data-placement', 'sheet');
    expect(
      within(control).getByRole('textbox', { name: 'Width' })
    ).toHaveFocus();
  });

  it("opens All tools when Build's tray is pulled up, at that height", async () => {
    // The owner's choice: Build's tray raised alone was a row over blank
    // space; pulled up, it shows All tools.
    const { container } = render(
      shell(
        chrome({
          build: {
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
          }
        })
      )
    );
    const sheet = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.compact-sheet');
      expect(element).toHaveAttribute('data-detent', 'peek');
      return element!;
    });
    const grabber = within(sheet).getByRole('slider', { name: 'Sheet height' });
    grabber.focus();
    fireEvent.keyDown(grabber, { key: 'ArrowUp' });
    expect(sheet).toHaveAttribute('data-detent', 'half');
    expect(within(sheet).getByRole('heading', { name: 'All tools' }));
    // Opened by the slider's keys, the slider keeps the focus: its next
    // key still moves the sheet, and no held Enter lands on a tool.
    const slider = within(sheet).getByRole('slider', { name: 'Sheet height' });
    expect(slider).toHaveFocus();
    fireEvent.keyDown(slider, { key: 'End' });
    expect(sheet).toHaveAttribute('data-detent', 'full');
    // Close: the tray at its peek, not a row over blank space at half.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(sheet).toHaveAttribute('data-detent', 'peek'));
    expect(within(sheet).queryByRole('heading', { name: 'All tools' })).toBe(
      null
    );
    fireEvent.keyDown(
      within(sheet).getByRole('slider', { name: 'Sheet height' }),
      { key: 'End' }
    );
    expect(sheet).toHaveAttribute('data-detent', 'full');
    expect(within(sheet).getByRole('heading', { name: 'All tools' }));
    // Brought back down, past half to peek: the quick row again, not All
    // tools' head over a sliver of its grid.
    const down = within(sheet).getByRole('slider', { name: 'Sheet height' });
    fireEvent.keyDown(down, { key: 'ArrowDown' });
    expect(sheet).toHaveAttribute('data-detent', 'half');
    expect(within(sheet).getByRole('heading', { name: 'All tools' }));
    fireEvent.keyDown(down, { key: 'ArrowDown' });
    await waitFor(() => expect(sheet).toHaveAttribute('data-detent', 'peek'));
    expect(within(sheet).queryByRole('heading', { name: 'All tools' })).toBe(
      null
    );
    expect(sheet).toHaveClass('is-row');
    expect(within(sheet).getByRole('group', { name: 'Build tray' }));
  });

  it("stands Build's tray at peek and opens All tools as a page", async () => {
    const onLaunchTool = vi.fn();
    const { container } = render(
      shell(
        chrome({
          build: {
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
            onLaunchTool
          }
        })
      )
    );
    const sheet = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.compact-sheet');
      expect(element).toHaveAttribute('data-detent', 'peek');
      return element!;
    });
    const tray = within(sheet).getByRole('group', { name: 'Build tray' });
    fireEvent.click(within(tray).getByRole('button', { name: 'All tools' }));
    expect(sheet).toHaveAttribute('data-detent', 'full');
    expect(within(sheet).getByRole('heading', { name: 'All tools' }));
    // Opened to look: focus is on the page, not in its search field, which
    // would raise the on-screen keyboard.
    expect(
      within(sheet).getByRole('searchbox', { name: 'Search tools' })
    ).not.toHaveFocus();
    const pinned = within(sheet).getByRole('region', { name: 'Pinned' });
    fireEvent.click(within(pinned).getByRole('button', { name: 'Box' }));
    expect(onLaunchTool).toHaveBeenCalledWith('box');
    // The page closes on launch, back to the tray.
    expect(within(sheet).queryByRole('heading', { name: 'All tools' })).toBe(
      null
    );
    expect(sheet).toHaveAttribute('data-detent', 'peek');
  });

  /** Build's tray holding a pick whose one verb, Shell, cannot run. */
  async function refusedShell() {
    const { container } = render(
      shell(
        chrome({
          build: {
            context: commandContextFor({
              edgeCount: 0,
              faceSelected: true,
              bodyCount: 1,
              regionCount: 0
            }),
            pick: {
              verbs: [
                {
                  id: 'tool:shell',
                  label: 'Shell',
                  title: 'Open in another tab',
                  disabled: true,
                  pressed: false
                }
              ],
              enabled: () => false,
              onVerb: vi.fn()
            },
            availability: {
              sketchCount: 0,
              liveBodyCount: 1,
              exactGeometryReady: true,
              hasEdgeSelected: false
            },
            activeTool: null,
            recentTools: [],
            pinnedTools: [],
            onLaunchTool: vi.fn()
          }
        })
      )
    );
    const sheet = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.compact-sheet');
      expect(element).toHaveAttribute('data-detent', 'peek');
      return element!;
    });
    vi.useFakeTimers();
    const tray = within(sheet).getByRole('group', { name: 'Build tray' });
    const verb = within(tray).getByRole('button', { name: 'Selection: Shell' });
    return { sheet, tray, verb };
  }

  describe("a disabled verb's reason", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('raises the sheet again on a repeat tap after it was lowered', async () => {
      const { sheet, tray, verb } = await refusedShell();
      fireEvent.click(verb);
      expect(sheet).toHaveAttribute('data-detent', 'half');
      // Lowered by hand while the reason shows: it would stand clipped
      // under the peek's fold.
      fireEvent.keyDown(
        within(sheet).getByRole('slider', { name: 'Sheet height' }),
        { key: 'Home' }
      );
      expect(sheet).toHaveAttribute('data-detent', 'peek');
      act(() => {
        vi.advanceTimersByTime(TRAY_REASON_MS / 2);
      });
      // Tapped again before it goes: the sheet comes back up to show it.
      fireEvent.click(verb);
      expect(within(tray).getByRole('status')).toHaveTextContent(
        'Open in another tab'
      );
      expect(sheet).toHaveAttribute('data-detent', 'half');
      // And it goes back to the person's peek with the reason.
      act(() => {
        vi.advanceTimersByTime(TRAY_REASON_MS + 10);
      });
      expect(within(tray).queryByRole('status')).toBeNull();
      expect(sheet).toHaveAttribute('data-detent', 'peek');
    });

    it('leaves the tray at peek after All tools opened over it', async () => {
      const { sheet, tray, verb } = await refusedShell();
      fireEvent.click(verb);
      expect(sheet).toHaveAttribute('data-detent', 'half');
      // All tools opened while the reason raised the sheet.
      fireEvent.click(within(tray).getByRole('button', { name: 'All tools' }));
      expect(
        within(sheet).getByRole('heading', { name: 'All tools' })
      ).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(TRAY_REASON_MS + 10);
      });
      // Close: the tray at the peek the person had, not the raised half.
      fireEvent.click(
        within(sheet).getByRole('button', { name: 'Close sheet' })
      );
      expect(
        within(sheet).queryByRole('heading', { name: 'All tools' })
      ).toBeNull();
      expect(sheet).toHaveAttribute('data-detent', 'peek');
    });
  });

  it('draws the keypad in the sheet under the tray while Build holds it', async () => {
    const keypad = (
      <div className="viewer-shell">
        <NumericKeypad
          request={{
            kind: 'command',
            label: 'Radius',
            initial: '1',
            unitKind: 'length',
            commandValueId: 'radius'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={() => undefined}
          onCommit={() => undefined}
          onCancel={() => undefined}
        />
      </div>
    );
    const { container } = render(
      shell(
        chrome({
          build: {
            context: commandContextFor({
              edgeCount: 0,
              faceSelected: false,
              bodyCount: 0,
              regionCount: 0
            }),
            pick: null,
            availability: {
              sketchCount: 0,
              liveBodyCount: 1,
              exactGeometryReady: true,
              hasEdgeSelected: false
            },
            activeTool: null,
            recentTools: [],
            pinnedTools: [],
            onLaunchTool: vi.fn()
          }
        }),
        { viewer: keypad }
      )
    );
    const control = await waitFor(() =>
      screen.getByRole('dialog', { name: 'Radius value' })
    );
    const sheet = container.querySelector<HTMLElement>('.compact-sheet')!;
    expect(sheet.querySelector('.compact-keypad-host')).toContainElement(
      control
    );
    await waitFor(() => expect(sheet).toHaveAttribute('data-detent', 'half'));
    expect(
      within(control).getByRole('textbox', { name: 'Radius' })
    ).toHaveFocus();
  });

  it("draws the keypad under a running tool's pinned row, in its bar", async () => {
    // The bar as WorkspaceReadout draws it in the compact sheet.
    function Row() {
      const host = useCompactCommandRowHost(true);
      return host
        ? createPortal(
            <CompactCommandTrayContext.Provider value={true}>
              <InPlaceCommandBar
                title="Fillet"
                hint="1 edge · drag the radius"
                canFinish
                onDone={vi.fn()}
                onCancel={vi.fn()}
              />
            </CompactCommandTrayContext.Provider>,
            host
          )
        : null;
    }
    const keypad = (
      <div className="viewer-shell">
        <Row />
        <NumericKeypad
          request={{
            kind: 'command',
            label: 'Radius',
            initial: '1',
            unitKind: 'length',
            commandValueId: 'radius'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={() => undefined}
          onCommit={() => undefined}
          onCancel={() => undefined}
        />
      </div>
    );
    render(
      shell(
        chrome({
          build: {
            context: commandContextFor({
              edgeCount: 0,
              faceSelected: false,
              bodyCount: 0,
              regionCount: 0
            }),
            pick: null,
            availability: {
              sketchCount: 0,
              liveBodyCount: 1,
              exactGeometryReady: true,
              hasEdgeSelected: false
            },
            activeTool: 'fillet',
            recentTools: [],
            pinnedTools: [],
            onLaunchTool: vi.fn()
          }
        }),
        { viewer: keypad }
      )
    );
    const bar = await waitFor(() =>
      screen.getByRole('group', { name: 'Fillet command' })
    );
    const control = await waitFor(() =>
      within(bar).getByRole('dialog', { name: 'Radius value' })
    );
    // After the pinned row, inside the bar: the row's sticky span covers it.
    const row = bar.querySelector('.compact-tray-row')!;
    expect(
      row.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(document.querySelectorAll('.numeric-keypad')).toHaveLength(1);
    // The bar's tray stands in for Build's.
    expect(screen.queryByRole('group', { name: 'Build tray' })).toBeNull();
  });

  it('takes the sheet back down to the row once the keypad closes', async () => {
    function Row() {
      const host = useCompactCommandRowHost(true);
      return host
        ? createPortal(
            <CompactCommandTrayContext.Provider value={true}>
              <InPlaceCommandBar
                title="Fillet"
                hint="1 edge · drag the radius"
                canFinish
                onDone={vi.fn()}
                onCancel={vi.fn()}
              />
            </CompactCommandTrayContext.Provider>,
            host
          )
        : null;
    }
    const stage = (open: boolean) => (
      <div className="viewer-shell">
        <Row />
        {open ? (
          <NumericKeypad
            request={{
              kind: 'command',
              label: 'Radius',
              initial: '1',
              unitKind: 'length',
              commandValueId: 'radius'
            }}
            units="mm"
            scope={{}}
            anchorRef={{ current: null }}
            onPreview={() => undefined}
            onCommit={() => undefined}
            onCancel={() => undefined}
          />
        ) : null}
      </div>
    );
    const props = chrome({
      build: {
        context: commandContextFor({
          edgeCount: 0,
          faceSelected: false,
          bodyCount: 0,
          regionCount: 0
        }),
        pick: null,
        availability: {
          sketchCount: 0,
          liveBodyCount: 1,
          exactGeometryReady: true,
          hasEdgeSelected: false
        },
        activeTool: 'fillet',
        recentTools: [],
        pinnedTools: [],
        onLaunchTool: vi.fn()
      }
    });
    const detent = () =>
      document.querySelector('.compact-sheet')!.getAttribute('data-detent');
    const { rerender } = render(shell(props, { viewer: stage(false) }));
    await waitFor(() => screen.getByRole('group', { name: 'Fillet command' }));
    // A running tool's row alone rests at peek, the model in view.
    await waitFor(() => expect(detent()).toBe('peek'));
    rerender(shell(props, { viewer: stage(true) }));
    await waitFor(() => expect(detent()).toBe('half'));
    // Applied (or cancelled), the keypad goes, and the sheet with it: no
    // half-height sheet left empty under the row (the #2216 preview check).
    rerender(shell(props, { viewer: stage(false) }));
    await waitFor(() => expect(detent()).toBe('peek'));

    // A height the person chose while it was open is theirs to keep.
    rerender(shell(props, { viewer: stage(true) }));
    await waitFor(() => expect(detent()).toBe('half'));
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'End'
    });
    await waitFor(() => expect(detent()).toBe('full'));
    rerender(shell(props, { viewer: stage(false) }));
    await waitFor(() =>
      expect(document.querySelectorAll('.numeric-keypad')).toHaveLength(0)
    );
    expect(detent()).toBe('full');
  });

  it('draws an open Project & file page from the commands as they are now', async () => {
    const pending = chrome({
      fileCommands: [
        {
          id: 'file-export-step',
          label: 'Export STEP',
          group: 'File',
          disabledReason: 'Waiting for the model to update',
          run: vi.fn()
        }
      ]
    });
    const { rerender } = render(shell(pending));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Project & file' }));
    expect(screen.getByRole('button', { name: 'Export STEP' })).toBeDisabled();
    // The update finishes while the page is open.
    const ready = chrome();
    rerender(shell(ready));
    const exportStep = screen.getByRole('button', { name: 'Export STEP' });
    expect(exportStep).toBeEnabled();
    fireEvent.click(exportStep);
    expect(ready.fileCommands[0]!.run).toHaveBeenCalledTimes(1);
  });

  it('names the pick on a chip that opens it in the sheet', async () => {
    const onClearSelection = vi.fn();
    render(shell(chrome({ selectionLabel: '2 faces', onClearSelection })));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Selection: 2 faces' })
    );
    expect(screen.getByRole('heading', { name: '2 faces' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClearSelection).toHaveBeenCalledTimes(1);
  });

  it('puts the pick’s page away when the pick clears under it', async () => {
    // The motion review: a tap on empty stage cleared the pick and left a
    // blank Nothing picked page over the stage.
    const { container, rerender } = render(
      shell(chrome({ selectionLabel: '1 cylindrical face' }))
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Selection: 1 cylindrical face'
      })
    );
    expect(
      screen.getByRole('heading', { name: '1 cylindrical face' })
    ).toBeVisible();
    rerender(shell(chrome({ selectionLabel: null })));
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Nothing picked' })
      ).toBeNull()
    );
    expect(container.querySelector('.compact-sheet [data-page]')).toBeNull();
  });

  it('keeps the model’s pick off Draw and brings it back with a 3D mode', async () => {
    // The iPhone audit: "1 edge" stayed over Draw's empty screen, a new
    // sheet and export. The pick itself is kept, not cleared.
    const onClearSelection = vi.fn();
    const build = chrome({ selectionLabel: '1 edge', onClearSelection });
    const { container, rerender } = render(shell(build));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Selection: 1 edge' })
    );
    expect(screen.getByRole('heading', { name: '1 edge' })).toBeVisible();

    rerender(shell({ ...build, workspaceMode: 'drawing' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Selection: 1 edge' })
      ).toBeNull()
    );
    expect(screen.queryByRole('heading', { name: '1 edge' })).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Nothing picked' })
    ).toBeNull();
    expect(container.querySelector('.compact-sheet [data-page]')).toBeNull();
    expect(onClearSelection).not.toHaveBeenCalled();

    rerender(shell(build));
    expect(
      await screen.findByRole('button', { name: 'Selection: 1 edge' })
    ).toBeVisible();
  });

  it('puts More away when the header switches modes', async () => {
    // The iPhone audit: the title changed but More stayed over the new
    // mode's tools until dismissed.
    const props = chrome();
    const { rerender } = render(shell(props));
    const more = await screen.findByRole('button', { name: 'More' });
    fireEvent.click(more);
    expect(await screen.findByRole('heading', { name: 'More' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Project & file' }));
    expect(
      await screen.findByRole('heading', { name: 'Project & file' })
    ).toBeVisible();

    const menu = await openModeMenu('Build');
    fireEvent.click(modeItem(menu, 'Tweak'));
    expect(props.onWorkspaceMode).toHaveBeenCalledWith('tweak');
    rerender(shell({ ...props, workspaceMode: 'tweak' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Project & file' })
      ).toBeNull()
    );
    expect(screen.queryByRole('heading', { name: 'More' })).toBeNull();
    expect(more).toHaveAttribute('aria-expanded', 'false');

    // A panel More stood over stays up for the new mode.
    const onOpen = vi.fn();
    const withPanel = chrome({
      workspaceMode: 'tweak',
      panels: {
        ...chrome().panels,
        open: 'history',
        content: <p>History body</p>,
        onOpen
      }
    });
    rerender(shell(withPanel));
    expect(
      await screen.findByRole('tabpanel', { name: 'History' })
    ).toBeVisible();
    fireEvent.click(more);
    expect(await screen.findByRole('heading', { name: 'More' })).toBeVisible();
    rerender(shell({ ...withPanel, workspaceMode: 'view' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'More' })).toBeNull()
    );
    expect(screen.getByRole('tabpanel', { name: 'History' })).toBeVisible();
    expect(onOpen).not.toHaveBeenCalledWith(null);
  });

  it('opens the panel sheet from the panel bar, and shuts it with Close', async () => {
    const onOpen = vi.fn();
    const closed = chrome({
      panels: { ...chrome().panels, onOpen }
    });
    const { rerender } = render(shell(closed));
    fireEvent.click(await screen.findByRole('button', { name: 'History' }));
    expect(onOpen).toHaveBeenCalledWith('history');

    // The workspace holds the open panel; the sheet follows it.
    const open = chrome({
      panels: {
        ...chrome().panels,
        open: 'bodies',
        content: <p>Objects body</p>,
        onOpen
      }
    });
    rerender(shell(open));
    expect(
      await screen.findByRole('heading', { name: 'Objects' })
    ).toBeVisible();
    // The bottom panel bar switches panels, so the page draws no segments
    // of its own: it is the panel's body alone.
    expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull();
    const bar = screen.getByRole('group', { name: 'Panels' });
    expect(
      within(bar).getByRole('button', { name: 'Objects' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Objects' })).toHaveTextContent(
      'Objects body'
    );
    fireEvent.click(within(bar).getByRole('button', { name: 'Revisions' }));
    expect(onOpen).toHaveBeenLastCalledWith('revisions');

    // Close leaves the panel sheet: the workspace hears it shut.
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(onOpen).toHaveBeenLastCalledWith(null));

    // The workspace shuts it as asked, opens it again, then shuts it itself
    // (Ctrl+\, a tap that opens a step's edit).
    rerender(shell(chrome({ panels: { ...open.panels, open: null } })));
    rerender(shell(open));
    await screen.findByRole('tabpanel', { name: 'Objects' });
    rerender(shell(chrome({ panels: { ...open.panels, open: null } })));
    await waitFor(() =>
      expect(screen.queryByRole('tabpanel', { name: 'Objects' })).toBeNull()
    );
    expect(screen.queryByRole('heading', { name: 'Objects' })).toBeNull();
  });

  it('comes back to the panel, where it was scrolled, after a step edited on the model', async () => {
    const onOpen = vi.fn();
    const build = restingBuild();
    // The workspace's own state: a panel opened is drawn at once.
    let change = (_next: { open: 'history' | null; step?: 'coming' | 'up' }) =>
      undefined as void;
    function Workspace() {
      const [state, setState] = useState<Parameters<typeof change>[0]>({
        open: 'history'
      });
      change = setState;
      return shell(
        chrome({
          build,
          sheetKey: state.step === 'up' ? 'cut' : '',
          panels: {
            ...chrome().panels,
            open: state.open,
            content: state.open ? <p>Mount hole cut</p> : null,
            editing: state.step !== undefined,
            onOpen: (panel) => {
              onOpen(panel);
              if (panel === 'history') setState({ open: panel });
            }
          }
        }),
        {
          command:
            state.step === 'up' ? (
              <div className="extrude-instruction">Hole</div>
            ) : null
        }
      );
    }
    const { container } = render(<Workspace />);
    await screen.findByRole('tabpanel', { name: 'History' });
    const page = () =>
      container.querySelector<HTMLElement>(
        '.compact-sheet-body[data-page="panels"]'
      )!;
    page().scrollTop = 254;
    fireEvent.scroll(page());

    // A cut is edited on the model: the panel shuts with its row still to
    // come, so the sheet itself says nothing of an edit yet.
    act(() => change({ open: null, step: 'coming' }));
    act(() => change({ open: null, step: 'up' }));
    expect(screen.queryByRole('tabpanel', { name: 'History' })).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();

    // Cancelled: History again, at the row the edit was opened from.
    act(() => change({ open: null }));
    await screen.findByRole('tabpanel', { name: 'History' });
    expect(onOpen).toHaveBeenCalledWith('history');
    await waitFor(() => expect(page().scrollTop).toBe(254));
  });

  it.each([
    [
      'its own tab',
      (bar: HTMLElement) =>
        fireEvent.click(within(bar).getByRole('button', { name: 'History' }))
    ],
    ['the key that hides the panels', () => act(() => shutCompactPanel())]
  ])(
    'leaves a panel shut with %s over a running edit shut when the edit ends',
    async (_with, shut) => {
      const onOpen = vi.fn();
      let change = (_next: { open?: CompactPanelId | null; card?: boolean }) =>
        undefined as void;
      function Workspace() {
        const [state, setState] = useState<{
          open: CompactPanelId | null;
          card: boolean;
        }>({ open: null, card: true });
        change = (next) => setState((current) => ({ ...current, ...next }));
        return shell(
          chrome({
            build: restingBuild(),
            sheetKey: state.card ? 'box' : '',
            panels: {
              ...chrome().panels,
              open: state.open,
              content: state.open ? <p>Base plate</p> : null,
              onOpen: (panel) => {
                onOpen(panel);
                change({ open: panel });
              }
            }
          }),
          { inspector: state.card ? <p>Box form</p> : null }
        );
      }
      render(<Workspace />);
      const bar = await screen.findByRole('group', { name: 'Panels' });
      const tab = within(bar).getByRole('button', { name: 'History' });
      fireEvent.click(tab);
      await screen.findByRole('tabpanel', { name: 'History' });
      expect(tab).toHaveAttribute('aria-pressed', 'true');

      shut(bar);
      await waitFor(() =>
        expect(screen.queryByRole('tabpanel', { name: 'History' })).toBeNull()
      );
      expect(onOpen).toHaveBeenLastCalledWith(null);
      expect(tab).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByText('Box form')).toBeVisible();

      act(() => change({ card: false }));
      await waitFor(() => expect(screen.queryByText('Box form')).toBeNull());
      expect(onOpen).toHaveBeenLastCalledWith(null);
      expect(screen.queryByRole('tabpanel', { name: 'History' })).toBeNull();
      expect(tab).toHaveAttribute('aria-pressed', 'false');
    }
  );

  it('opens and shuts a panel from the bottom panel bar', async () => {
    const onOpen = vi.fn();
    const props = chrome({ panels: { ...chrome().panels, onOpen } });
    const { rerender } = render(shell(props));
    const bar = await screen.findByRole('group', { name: 'Panels' });
    // Every panel but Diagnostics, which the header's warning count opens.
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['History', 'Objects', 'Parameters', 'Revisions', 'Comments']);
    for (const button of within(bar).getAllByRole('button')) {
      expect(button).toHaveAttribute('aria-pressed', 'false');
    }
    fireEvent.click(within(bar).getByRole('button', { name: 'Parameters' }));
    expect(onOpen).toHaveBeenLastCalledWith('parameters');

    rerender(
      shell(
        chrome({
          panels: {
            ...props.panels,
            open: 'parameters',
            content: <p>Parameters body</p>
          }
        })
      )
    );
    const openBar = await screen.findByRole('group', { name: 'Panels' });
    expect(
      within(openBar).getByRole('button', { name: 'Parameters' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(openBar).getByRole('button', { name: 'History' })
    ).toHaveAttribute('aria-pressed', 'false');
    expect(
      await screen.findByRole('tabpanel', { name: 'Parameters' })
    ).toHaveTextContent('Parameters body');
    // A tap on the open panel's own button shuts it.
    fireEvent.click(
      within(openBar).getByRole('button', { name: 'Parameters' })
    );
    expect(onOpen).toHaveBeenLastCalledWith(null);
    // Another panel's switches to it.
    fireEvent.click(within(openBar).getByRole('button', { name: 'Comments' }));
    expect(onOpen).toHaveBeenLastCalledWith('comments');
  });

  it('ends a mode’s tray with Comments where the bar would hold it alone', async () => {
    // Outside Build the panel bar held Comments alone: one row, the tray's,
    // ends with it instead (owner decision, 5 Dec 2026).
    const onOpen = vi.fn();
    const tray = (
      <TrayRow
        label="View tools"
        items={[
          {
            key: 'parts',
            label: 'Parts',
            icon: <span aria-hidden="true">P</span>,
            onPress: vi.fn()
          }
        ]}
        page={null}
      />
    );
    const viewChrome = (open: 'comments' | null) =>
      chrome({
        workspaceMode: 'view',
        panels: {
          ...chrome().panels,
          available: ['comments'],
          open,
          content: open ? <p>Comments body</p> : null,
          onOpen
        }
      });
    const { rerender } = render(shell(viewChrome(null), { tray }));
    const row = await screen.findByRole('toolbar', { name: 'View tools' });
    expect(screen.queryByRole('group', { name: 'Panels' })).toBeNull();
    const chip = within(row).getByRole('button', { name: 'Comments' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(chip.querySelector('.compact-tray-caption')).toHaveAttribute(
      'aria-hidden',
      'true'
    );
    fireEvent.click(chip);
    expect(onOpen).toHaveBeenLastCalledWith('comments');

    rerender(shell(viewChrome('comments'), { tray }));
    await screen.findByRole('tabpanel', { name: 'Comments' });
    // The page covers the row: its pressed twin in the head shuts it.
    const twin = document.querySelector(
      '.compact-sheet-head [aria-label="Comments"]'
    );
    expect(twin).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(twin!);
    expect(onOpen).toHaveBeenLastCalledWith(null);
  });

  it('brings a panel covered by another page back up from the bar', async () => {
    // History open, More pushed over it: a tap on another panel switches
    // and shows it, and a tap on the covered panel's own button brings it
    // forward instead of shutting it out of sight.
    const onOpen = vi.fn();
    const props = chrome({
      panels: {
        ...chrome().panels,
        onOpen,
        open: 'history',
        content: <p>History body</p>
      }
    });
    const { rerender } = render(shell(props));
    await screen.findByRole('tabpanel', { name: 'History' });
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('heading', { name: 'More' })).toBeVisible();
    const bar = screen.getByRole('group', { name: 'Panels' });
    fireEvent.click(within(bar).getByRole('button', { name: 'History' }));
    expect(onOpen).not.toHaveBeenCalledWith(null);
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'More' })).toBeNull()
    );
    expect(screen.getByRole('tabpanel', { name: 'History' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('heading', { name: 'More' })).toBeVisible();
    fireEvent.click(within(bar).getByRole('button', { name: 'Objects' }));
    expect(onOpen).toHaveBeenLastCalledWith('bodies');
    rerender(
      shell(
        chrome({
          panels: {
            ...props.panels,
            open: 'bodies',
            content: <p>Objects body</p>
          }
        })
      )
    );
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'More' })).toBeNull()
    );
    expect(screen.getByRole('tabpanel', { name: 'Objects' })).toHaveTextContent(
      'Objects body'
    );
  });

  it('keeps the panel bar live over a full-height sheet, the stage inert', async () => {
    // The sheet draws no segments while the bar stands, so at full height
    // the bar is the only way to change panels: it must not go inert with
    // the stage and the header.
    const onOpen = vi.fn();
    const { container } = render(
      shell(
        chrome({
          panels: {
            ...chrome().panels,
            onOpen,
            open: 'history',
            content: <p>History body</p>
          }
        })
      )
    );
    await screen.findByRole('tabpanel', { name: 'History' });
    const sheet = container.querySelector<HTMLElement>('.compact-sheet')!;
    const grabber = within(sheet).getByRole('slider', { name: 'Sheet height' });
    fireEvent.keyDown(grabber, { key: 'End' });
    expect(sheet).toHaveAttribute('data-detent', 'full');
    expect(container.querySelector('.compact-header')).toHaveAttribute('inert');
    const bar = screen.getByRole('group', { name: 'Panels' });
    expect(bar).not.toHaveAttribute('inert');
    fireEvent.click(within(bar).getByRole('button', { name: 'Objects' }));
    expect(onOpen).toHaveBeenLastCalledWith('bodies');
  });

  it('holds the panel bar disabled, with the reason, where the panels are not', async () => {
    const onOpen = vi.fn();
    render(
      shell(
        chrome({
          panels: {
            ...chrome().panels,
            onOpen,
            disabledReason: 'The panels are in Build mode.'
          }
        })
      )
    );
    const bar = await screen.findByRole('group', { name: 'Panels' });
    const history = within(bar).getByRole('button', { name: 'History' });
    expect(history).toBeDisabled();
    expect(history).toHaveAttribute('title', 'The panels are in Build mode.');
    fireEvent.click(history);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('draws the panel segments where no panel bar stands', () => {
    // A sketch hides the bar; the page keeps its own segmented control.
    const onOpen = vi.fn();
    const panels = {
      ...chrome().panels,
      open: 'bodies' as const,
      content: <p>Objects body</p>,
      onOpen
    };
    const { rerender } = render(<CompactPanelSheet panels={panels} />);
    const tabs = screen.getByRole('tablist', { name: 'Panels' });
    const active = within(tabs).getByRole('tab', { name: 'Objects' });
    expect(active).toHaveAttribute('aria-selected', 'true');
    // One word, on the active segment only.
    expect(active).toHaveTextContent('Objects');
    expect(
      within(tabs).getByRole('tab', { name: 'History' })
    ).toHaveTextContent('');
    expect(screen.getByRole('tabpanel', { name: 'Objects' })).toHaveTextContent(
      'Objects body'
    );
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Revisions' }));
    expect(onOpen).toHaveBeenLastCalledWith('revisions');
    fireEvent.keyDown(active, { key: 'ArrowLeft' });
    expect(onOpen).toHaveBeenLastCalledWith('history');

    rerender(<CompactPanelSheet panels={panels} segments={false} />);
    expect(screen.queryByRole('tablist', { name: 'Panels' })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Objects' })).toHaveTextContent(
      'Objects body'
    );
  });

  describe('the header’s mode menu', () => {
    it('gives the focus back to its pill after a pick, and closes on Tab out', async () => {
      const onWorkspaceMode = vi.fn();
      render(shell(chrome({ onWorkspaceMode })));
      const pill = await modePill('Build');
      // A pick unmounts the item it was made on: the pill takes the focus.
      let menu = await openModeMenu('Build');
      modeItem(menu, 'Build').focus();
      fireEvent.click(modeItem(menu, 'Build'));
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(pill).toHaveFocus();
      // Focus leaving the menu (Tab past its last item) puts it away.
      menu = await openModeMenu('Build');
      const more = screen.getByRole('button', { name: 'More' });
      fireEvent.blur(modeItem(menu, 'Draw'), { relatedTarget: more });
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(pill).toHaveAttribute('aria-expanded', 'false');
      // Shift+Tab out through the pill puts it away too.
      await openModeMenu('Build');
      const back = screen.getByRole('button', { name: 'Back to projects' });
      fireEvent.blur(pill, { relatedTarget: back });
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(onWorkspaceMode).not.toHaveBeenCalled();
    });

    it('lists the modes with the current one checked, and switches on a pick', async () => {
      const props = chrome();
      render(shell(props));
      const pill = await modePill('Build');
      expect(pill).toHaveAttribute('aria-haspopup', 'menu');
      expect(pill).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      fireEvent.click(pill);
      expect(pill).toHaveAttribute('aria-expanded', 'true');
      const menu = screen.getByRole('menu', { name: 'Workspace mode' });
      const items = within(menu).getAllByRole('menuitemradio');
      expect(
        items.map(
          (item) => item.querySelector('.compact-mode-item-label')!.textContent
        )
      ).toEqual(['View', 'Tweak', 'Build', 'Assemble', 'Draw']);
      expect(
        items.filter((item) => item.getAttribute('aria-checked') === 'true')
      ).toEqual([modeItem(menu, 'Build')]);
      // Each mode with its one short line.
      expect(modeItem(menu, 'Build')).toHaveTextContent(
        'Sketch, features and history'
      );
      // Opened, the menu takes the focus onto the current mode, not the
      // first item (a selector list once matched View in document order).
      expect(document.activeElement).toBe(modeItem(menu, 'Build'));
      // The arrows move it from item to item, wrapping at the ends.
      modeItem(menu, 'Build').focus();
      fireEvent.keyDown(menu, { key: 'ArrowDown' });
      expect(modeItem(menu, 'Assemble')).toHaveFocus();
      fireEvent.keyDown(menu, { key: 'ArrowUp' });
      fireEvent.keyDown(menu, { key: 'ArrowUp' });
      expect(modeItem(menu, 'Tweak')).toHaveFocus();
      modeItem(menu, 'View').focus();
      fireEvent.keyDown(menu, { key: 'ArrowUp' });
      expect(modeItem(menu, 'Draw')).toHaveFocus();

      fireEvent.click(modeItem(menu, 'Assemble'));
      expect(props.onWorkspaceMode).toHaveBeenCalledTimes(1);
      expect(props.onWorkspaceMode).toHaveBeenCalledWith('assemble');
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(pill).toHaveAttribute('aria-expanded', 'false');

      // The current mode again: the menu closes, and nothing switches.
      fireEvent.click(pill);
      fireEvent.click(
        modeItem(screen.getByRole('menu', { name: 'Workspace mode' }), 'Build')
      );
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(props.onWorkspaceMode).toHaveBeenCalledTimes(1);
    });

    it('closes on Escape and gives the focus back to its pill', async () => {
      const props = chrome();
      render(shell(props));
      const menu = await openModeMenu('Build');
      fireEvent.keyDown(modeItem(menu, 'Build'), { key: 'Escape' });
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(await modePill('Build')).toHaveFocus();
      expect(props.onWorkspaceMode).not.toHaveBeenCalled();
    });

    it('closes on a tap outside it', async () => {
      const props = chrome();
      const { container } = render(shell(props));
      await openModeMenu('Build');
      const scrim = container.querySelector<HTMLElement>('.compact-mode-scrim');
      expect(scrim).not.toBeNull();
      fireEvent.pointerDown(scrim!);
      fireEvent.click(scrim!);
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
      expect(container.querySelector('.compact-mode-scrim')).toBeNull();
      expect(props.onWorkspaceMode).not.toHaveBeenCalled();
    });

    it('holds a locked mode disabled, with its reason, and never switches to it', async () => {
      const props = chrome({
        modeLockedReason: (mode) =>
          mode === 'drawing' ? 'Drawings need a saved project' : null
      });
      render(shell(props));
      const menu = await openModeMenu('Build');
      const drawing = modeItem(menu, 'Draw');
      expect(drawing).toBeDisabled();
      expect(drawing).toHaveAttribute('title', 'Drawings need a saved project');
      expect(drawing).toHaveTextContent('Drawings need a saved project');
      fireEvent.click(drawing);
      expect(props.onWorkspaceMode).not.toHaveBeenCalled();
      // The arrows step over it.
      modeItem(menu, 'Assemble').focus();
      fireEvent.keyDown(menu, { key: 'ArrowDown' });
      expect(modeItem(menu, 'View')).toHaveFocus();
    });

    it('draws no pill where a shared link opens one mode alone', async () => {
      render(
        shell(
          chrome({
            shareLink: true,
            workspaceMode: 'view',
            modeLockedReason: (mode) =>
              mode === 'view' ? null : 'Not on a link'
          })
        )
      );
      await screen.findByRole('button', { name: 'More' });
      expect(
        screen.queryByRole('button', { name: /^Workspace mode/ })
      ).toBeNull();
    });
  });

  it('opens the command bar from More’s Search row', async () => {
    const props = chrome();
    render(shell(props));
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    const more = screen.getByRole('button', { name: 'Search' });
    // The first row of More.
    expect(
      within(screen.getByRole('list', { name: 'More' })).getAllByRole(
        'button'
      )[0]
    ).toBe(more);
    fireEvent.click(more);
    expect(props.onSearch).toHaveBeenCalledTimes(1);
    // The page closes on the way to the command bar.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Search' })).toBeNull()
    );
    expect(
      screen.queryByRole('button', { name: 'Open the command bar' })
    ).toBeNull();
  });

  it('draws no mode pill and no panel bar during a sketch', async () => {
    const props = chrome({
      sketch: { name: 'Sketch 01', solve: null, onFinish: vi.fn() }
    });
    const { container, rerender } = render(shell(props));
    await screen.findByRole('button', { name: 'Finish sketch' });
    expect(
      screen.queryByRole('button', { name: /^Workspace mode/ })
    ).toBeNull();
    expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Panels' })).toBeNull();
    expect(container.querySelector('.compact-tabs:not(.is-empty)')).toBeNull();

    // Finished: both come back.
    rerender(shell(chrome()));
    expect(await modePill('Build')).toBeVisible();
    expect(screen.getByRole('group', { name: 'Panels' })).toBeVisible();
  });

  it('offers Fit in a sketch too, and leaves it to the drawing’s own sheet', async () => {
    const onFit = vi.fn();
    const { rerender } = render(
      shell(
        chrome({
          onFit,
          sketch: { name: 'Sketch 01', solve: null, onFinish: vi.fn() }
        })
      )
    );
    await screen.findByRole('button', { name: 'Finish sketch' });
    fireEvent.click(screen.getByRole('button', { name: 'Fit view' }));
    expect(onFit).toHaveBeenCalledTimes(1);

    rerender(shell(chrome({ onFit, workspaceMode: 'drawing' })));
    await modePill('Draw');
    expect(screen.queryByRole('button', { name: 'Fit view' })).toBeNull();
  });

  it('puts the mode menu away when a sketch takes the header over', async () => {
    const { rerender } = render(shell(chrome()));
    await openModeMenu('Build');
    rerender(
      shell(
        chrome({
          sketch: { name: 'Sketch 01', solve: null, onFinish: vi.fn() }
        })
      )
    );
    await waitFor(() =>
      expect(screen.queryByRole('menu', { name: 'Workspace mode' })).toBeNull()
    );
    // And it does not come back open with the mode pill after Finish.
    rerender(shell(chrome()));
    expect(await modePill('Build')).toHaveAttribute('aria-expanded', 'false');
  });

  it('offers the panels only where the workspace has them', async () => {
    render(
      shell(
        chrome({
          panels: {
            ...chrome().panels,
            disabledReason: 'The panels are in Build mode.'
          }
        })
      )
    );
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    // The bar says why, and More lists no way in of its own: a "Panels" row
    // there opened only History (the iPhone review).
    expect(
      await screen.findByRole('button', { name: 'Settings' })
    ).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Panels' })).toBeNull();
    const bar = screen.getByRole('group', { name: 'Panels' });
    for (const tab of within(bar).getAllByRole('button')) {
      expect(tab).toBeDisabled();
      expect(tab).toHaveAttribute('title', 'The panels are in Build mode.');
    }
  });

  it('keeps reopening a refused edit and showing diagnostics separate in the alert group', async () => {
    const onReview = vi.fn();
    const onOpen = vi.fn();
    render(
      shell(
        chrome({
          editRefusal: { message: 'Edit refused', onReview },
          panels: { ...chrome().panels, warningCount: 1, onOpen }
        })
      )
    );
    const trigger = await screen.findByRole('button', {
      name: 'Project alerts: edit not applied, 1 warning'
    });
    expect(trigger).toHaveTextContent('2');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel' }));
    expect(onReview).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit not applied/ }));
    expect(onReview).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    fireEvent.click(
      screen.getByRole('menuitem', { name: /1 warning.*Show Diagnostics/ })
    );
    expect(onOpen).toHaveBeenCalledWith('diagnostics');
    expect(onReview).toHaveBeenCalledOnce();
  });

  it('opens Diagnostics from the header’s warning count', async () => {
    const onOpen = vi.fn();
    const { rerender } = render(shell(chrome()));
    await modePill('Build');
    expect(screen.queryByRole('button', { name: /warning/ })).toBeNull();
    rerender(
      shell(chrome({ panels: { ...chrome().panels, warningCount: 2, onOpen } }))
    );
    fireEvent.click(
      screen.getByRole('button', { name: '2 warnings: show Diagnostics' })
    );
    expect(onOpen).toHaveBeenCalledWith('diagnostics');
  });

  it('offers the pick’s verbs, its whole body, the filter and its properties', async () => {
    const onVerb = vi.fn();
    const selectBody = vi.fn();
    const onChange = vi.fn();
    render(
      shell(
        chrome({
          selectionLabel: 'Top face',
          selection: {
            verbs: [
              {
                id: 'action:offset-face',
                label: 'Offset',
                title: 'Push or pull the face',
                disabled: false,
                pressed: false
              },
              {
                id: 'tool:hole',
                label: 'Hole',
                title: 'Not on a curved face',
                disabled: true,
                pressed: false
              }
            ],
            onVerb,
            picks: [
              { id: 'select-body', label: 'Select body', run: selectBody }
            ],
            filter: {
              options: [
                { id: 'any', label: 'Any' },
                { id: 'face', label: 'Face' }
              ],
              current: 'any',
              onChange
            }
          }
        }),
        { inspector: <p>Face properties</p> }
      )
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Selection: Top face' })
    );
    expect(screen.getByRole('heading', { name: 'Top face' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hole' })).toBeDisabled();
    const filter = screen.getByRole('radiogroup', { name: 'Selection filter' });
    expect(within(filter).getByRole('radio', { name: 'Any' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(within(filter).getByRole('radio', { name: 'Face' }));
    expect(onChange).toHaveBeenCalledWith('face');
    fireEvent.click(screen.getByRole('button', { name: 'Offset' }));
    expect(onVerb).toHaveBeenCalledWith('action:offset-face');

    // Properties: the inspector, which is the sheet's own content.
    fireEvent.click(
      await screen.findByRole('button', { name: 'Selection: Top face' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Properties' }));
    expect(screen.getByText('Face properties')).toBeVisible();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Selection: Top face' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select body' }));
    expect(selectBody).toHaveBeenCalledTimes(1);
  });
});
