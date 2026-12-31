import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SectionViewSettings } from '@openzcad/viewport';
import { commandContextFor } from '../../lib/commandContext';
import {
  DEFAULT_INSPECT_PALETTE,
  INSPECT_PALETTE_STORAGE_KEY,
  readInspectPalette,
  resetInspectPaletteForTests,
  writeInspectPalette
} from '../../lib/inspectPalette';
import CompactWorkspace from './CompactWorkspace';
import { InspectPalette } from './InspectPalette';
import type { CompactBuildProps, CompactInspectProps } from './compactSlots';
import { COMPACT_PANEL_ORDER } from './panelSheet';
import { TOOL_NAME_ATTRIBUTE } from './ToolNames';

afterEach(() => {
  resetInspectPaletteForTests();
  localStorage.clear();
  vi.restoreAllMocks();
});

const CUT: SectionViewSettings = { plane: 'XZ', offset: 5 };

function inspectProps(
  overrides: Partial<CompactInspectProps> = {}
): CompactInspectProps {
  return {
    measure: { on: false, toggle: vi.fn(), disabledReason: null },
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
      onExport: vi.fn(),
      onPick: vi.fn(),
      picking: false,
      sourceLost: null
    },
    display: {
      settings: {
        displayMode: 'shaded-edges',
        showGrid: true
      } as never,
      projection: 'perspective',
      onDisplayMode: vi.fn(),
      onToggleXray: vi.fn(),
      onToggleProjection: vi.fn(),
      onToggleOrbitMode: vi.fn(),
      onToggleGrid: vi.fn(),
      onFit: vi.fn()
    },
    views: { onView: vi.fn() },
    onReason: vi.fn(),
    ...overrides
  };
}

/** The palette with a cut it switches itself, as the workspace does. */
function Palette({
  inspect = inspectProps(),
  frame = 'phone',
  sketchOpen = false,
  onDisplay = vi.fn(),
  onSectionPage = vi.fn(),
  promptHost = null
}: {
  inspect?: CompactInspectProps;
  frame?: 'phone' | 'tablet';
  sketchOpen?: boolean;
  onDisplay?: () => void;
  onSectionPage?: () => void;
  promptHost?: HTMLElement | null;
}) {
  const [cut, setCut] = useState<SectionViewSettings | null>(
    inspect.section.current
  );
  return (
    <div className="compact-chrome">
      <div className="compact-stage-layer">
        <InspectPalette
          inspect={{
            ...inspect,
            section: {
              ...inspect.section,
              current: cut,
              onToggle: () => {
                inspect.section.onToggle();
                setCut((current) => (current ? null : CUT));
              }
            }
          }}
          frame={frame}
          hidden={false}
          sketchOpen={sketchOpen}
          displayOpen={false}
          onDisplay={onDisplay}
          onSectionPage={onSectionPage}
          promptHost={promptHost}
        />
      </div>
    </div>
  );
}

const palette = () => screen.getByRole('toolbar', { name: 'Inspection tools' });

describe('the inspection palette', () => {
  it('offers Display, Measure and Section, each named', () => {
    render(<Palette />);
    const tools = within(palette());
    for (const name of ['Display', 'Measure', 'Section']) {
      const button = tools.getByRole('button', { name });
      expect(button).toHaveAttribute(TOOL_NAME_ATTRIBUTE, name);
    }
    expect(
      tools.getByRole('button', { name: 'Move or fold inspection tools' })
    ).toHaveAttribute('aria-expanded', 'true');
  });

  it('opens Display without leaving the mode, and measures with one tap', () => {
    const onDisplay = vi.fn();
    const inspect = inspectProps();
    render(<Palette inspect={inspect} onDisplay={onDisplay} />);
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    expect(onDisplay).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    expect(inspect.measure.toggle).toHaveBeenCalledWith(true);
  });

  it('says why Measure waits, rather than dropping a command’s input', () => {
    const inspect = inspectProps({
      measure: {
        on: false,
        toggle: vi.fn(),
        disabledReason: 'Finish or cancel the running command, then measure.'
      }
    });
    render(<Palette inspect={inspect} />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    expect(measure).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(measure);
    expect(inspect.measure.toggle).not.toHaveBeenCalled();
    expect(inspect.onReason).toHaveBeenCalledWith(
      'Finish or cancel the running command, then measure.'
    );
  });

  it('temporarily folds on phone sketches and restores the saved placement', () => {
    const saved = readInspectPalette('phone');
    const { rerender } = render(<Palette />);
    rerender(<Palette sketchOpen />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Show inspection tools' })
    );
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Move or fold inspection tools' }),
      { key: 'ArrowLeft' }
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Move or fold inspection tools' })
    );
    expect(readInspectPalette('phone')).toEqual(saved);
    rerender(<Palette />);
    expect(screen.getByRole('button', { name: 'Display' })).toBeVisible();
    rerender(<Palette frame="tablet" sketchOpen />);
    expect(screen.getByRole('button', { name: 'Display' })).toBeVisible();
  });

  it('keeps Measure for after the sketch, and lets it be turned off', () => {
    const inspect = inspectProps();
    const { rerender } = render(<Palette inspect={inspect} sketchOpen />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Show inspection tools' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Measure' }));
    expect(inspect.onReason).toHaveBeenCalledWith(
      'Finish the sketch before measuring.'
    );
    const on = inspectProps({
      measure: { on: true, toggle: vi.fn(), disabledReason: 'busy' }
    });
    rerender(<Palette inspect={on} sketchOpen />);
    const measure = screen.getByRole('button', { name: 'Measure' });
    expect(measure).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(measure);
    expect(on.measure.toggle).toHaveBeenCalledWith(false);
  });

  it('cuts with one tap and adjusts the cut beside the palette', () => {
    const inspect = inspectProps();
    const onSectionPage = vi.fn();
    render(<Palette inspect={inspect} onSectionPage={onSectionPage} />);
    fireEvent.click(screen.getByRole('button', { name: 'Section' }));
    expect(inspect.section.onToggle).toHaveBeenCalledOnce();
    const section = screen.getByRole('button', { name: 'Section, on: Front' });
    expect(section).toHaveAttribute('aria-pressed', 'true');
    const bar = screen.getByRole('group', { name: 'Section cut' });

    fireEvent.change(
      within(bar).getByRole('combobox', { name: 'Section plane' }),
      {
        target: { value: 'XY' }
      }
    );
    expect(inspect.section.onPlane).toHaveBeenCalledWith('XY');

    const slider = within(bar).getByRole('slider', { name: 'Cut position' });
    expect(slider).toHaveAttribute('aria-valuetext', '5 mm');
    // The Section page's drawn track and thumb, not the browser's, whose
    // thumb stood off its track in the bar (v-system-1).
    expect(slider).toHaveClass('rail-section-slider');
    expect(slider.style.getPropertyValue('--section-fill')).toMatch(/^\d.*%$/);
    fireEvent.change(slider, { target: { value: '7' } });
    // Released (`change`): the exact cut, at the slider's value.
    expect(inspect.section.onCommit).toHaveBeenCalledWith(7);
    expect(inspect.section.onOffset).toHaveBeenCalledWith(7);

    fireEvent.click(
      within(bar).getByRole('button', { name: 'Flip cut direction' })
    );
    expect(inspect.section.onFlip).toHaveBeenCalledOnce();
    // Pick a face or export: the whole Section page, one tap away.
    fireEvent.click(
      within(bar).getByRole('button', { name: 'More section options' })
    );
    expect(onSectionPage).toHaveBeenCalledOnce();

    fireEvent.click(
      within(bar).getByRole('button', { name: 'Turn section view off' })
    );
    expect(inspect.section.onToggle).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group', { name: 'Section cut' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Section' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('names the YZ cut Right, as the origin plane and the view are', () => {
    const inspect = inspectProps({
      section: {
        ...inspectProps().section,
        current: { ...CUT, plane: 'YZ' }
      }
    });
    render(<Palette inspect={inspect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Section, on: Right' }));
    const plane = within(
      screen.getByRole('group', { name: 'Section cut' })
    ).getByRole<HTMLSelectElement>('combobox', { name: 'Section plane' });
    // The stored id stays: only its name changed.
    expect(plane.value).toBe('YZ');
    expect(
      Array.from(plane.options, ({ value, text }) => [value, text])
    ).toEqual([
      ['XY', 'Top'],
      ['XZ', 'Front'],
      ['YZ', 'Right']
    ]);
  });

  it('folds the bar away with the cut kept, and brings it back', () => {
    const inspect = inspectProps({
      section: { ...inspectProps().section, current: CUT }
    });
    render(<Palette inspect={inspect} />);
    const section = screen.getByRole('button', { name: 'Section, on: Front' });
    fireEvent.click(section);
    expect(screen.getByRole('group', { name: 'Section cut' })).toBeVisible();
    fireEvent.click(section);
    expect(screen.queryByRole('group', { name: 'Section cut' })).toBeNull();
    expect(inspect.section.onToggle).not.toHaveBeenCalled();
  });

  it('folds to one button that still says the cut is on, and remembers it', () => {
    const inspect = inspectProps({
      section: { ...inspectProps().section, current: CUT }
    });
    const { unmount } = render(<Palette inspect={inspect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Section, on: Front' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Move or fold inspection tools' })
    );
    const folded = screen.getByRole('button', {
      name: 'Show inspection tools (section on)'
    });
    expect(folded).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Section cut' })).toBeNull();
    expect(readInspectPalette('phone').collapsed).toBe(true);
    expect(readInspectPalette('tablet').collapsed).toBe(false);

    // Back on this device, it is still folded.
    unmount();
    resetInspectPaletteForTests();
    render(<Palette inspect={inspect} />);
    const again = screen.getByRole('button', {
      name: 'Show inspection tools (section on)'
    });
    fireEvent.click(again);
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    const stored = JSON.parse(
      localStorage.getItem(INSPECT_PALETTE_STORAGE_KEY)!
    ) as { phone: { collapsed: boolean } };
    expect(stored.phone.collapsed).toBe(false);
  });

  it('folds on a tap of the grip, and moves on a drag of it without folding', () => {
    // The stage it stands on, as a phone draws it.
    const room = { left: 8, top: 60, right: 382, bottom: 780 };
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      {}
    ] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const rect = this.classList.contains('inspect-palette-room')
          ? room
          : this.classList.contains('compact-stage-layer')
            ? { left: 0, top: 52, right: 390, bottom: 790 }
            : { left: 0, top: 0, right: 0, bottom: 0 };
        return {
          ...rect,
          x: rect.left,
          y: rect.top,
          width: rect.right - rect.left,
          height: rect.bottom - rect.top,
          toJSON: () => rect
        };
      }
    );
    render(<Palette />);
    const grip = screen.getByRole('button', {
      name: 'Move or fold inspection tools'
    });
    fireEvent.pointerDown(grip, { pointerId: 1, clientX: 300, clientY: 600 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 100, clientY: 200 });
    fireEvent.pointerUp(grip, { pointerId: 1, clientX: 100, clientY: 200 });
    fireEvent.click(grip);
    // Dragged to the leading, upper part of the stage, and still open.
    const placed = readInspectPalette('phone');
    expect(placed.x).toBe(0);
    expect(placed.y).toBe(0);
    expect(placed.collapsed).toBe(false);
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();

    // A little fingertip movement should still fold the palette.
    const tap = {
      pointerId: 2,
      pointerType: 'touch',
      clientX: 10,
      clientY: 10
    };
    fireEvent.pointerDown(grip, tap);
    fireEvent.pointerMove(grip, { ...tap, clientX: 16 });
    fireEvent.pointerUp(grip, { ...tap, clientX: 16 });
    fireEvent.click(grip);
    expect(readInspectPalette('phone').collapsed).toBe(true);
  });

  /** The stage a phone draws: its row, the button of a chip in it or not. */
  function phoneStage(
    chip: () => boolean,
    {
      landscape = false,
      props = inspectProps()
    }: { landscape?: boolean; props?: CompactInspectProps } = {}
  ) {
    const box = (left: number, top: number, right: number, bottom: number) => ({
      left,
      top,
      right,
      bottom
    });
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      {}
    ] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const is = (name: string) => this.classList.contains(name);
        const rects: [
          string,
          ReturnType<typeof box>,
          ReturnType<typeof box>
        ][] = [
          ['inspect-palette-room', box(8, 119, 385, 752), box(8, 60, 560, 320)],
          ['compact-stage-layer', box(0, 0, 393, 760), box(0, 52, 568, 328)],
          [
            'compact-stage-controls',
            box(8, 636, 385, 680),
            box(8, 212, 560, 256)
          ],
          ['compact-history', box(8, 636, 96, 680), box(8, 212, 96, 256)],
          ['compact-fit', box(341, 636, 385, 680), box(516, 212, 560, 256)],
          ['viewer-rail-stack', box(297, 119, 385, 207), box(472, 60, 560, 148)]
        ];
        if (chip()) {
          rects.push([
            'compact-selection-chip',
            box(200, 636, 333, 680),
            box(240, 212, 508, 256)
          ]);
        }
        const drawn = rects.find(([name]) => is(name));
        const rect = drawn?.[landscape ? 2 : 1] ?? box(0, 0, 0, 0);
        return {
          ...rect,
          x: rect.left,
          y: rect.top,
          width: rect.right - rect.left,
          height: rect.bottom - rect.top,
          toJSON: () => rect
        };
      }
    );
    return (row: string) => (
      <div className="compact-chrome">
        <div className="viewer-rail-stack" />
        <div className="compact-stage-layer">
          <div className="compact-stage-controls">
            <div className="compact-history" />
            <div className="compact-selection-chip" />
            <div className="compact-fit" />
          </div>
          <InspectPalette
            inspect={props}
            frame="phone"
            hidden={false}
            sketchOpen={false}
            displayOpen={false}
            onDisplay={vi.fn()}
            onSectionPage={vi.fn()}
            promptHost={null}
            row={row}
          />
        </div>
      </div>
    );
  }

  // The UI review: a selection's chip and Fit both keep the row, and the
  // palette folds between them until the chip has gone.
  it('stands in a phone’s row, folded only while a chip needs the space', () => {
    let chip = false;
    const stage = phoneStage(() => chip);
    const { rerender } = render(stage(''));
    expect(palette()).toHaveAttribute('data-in-row');
    expect(palette()).toHaveAttribute('data-orientation', 'horizontal');
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();

    chip = true;
    rerender(stage('1 face'));
    const show = screen.getByRole('button', { name: 'Show inspection tools' });
    // Tapped, it opens above the row, and folds back into it.
    fireEvent.click(show);
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    expect(palette()).not.toHaveAttribute('data-in-row');
    fireEvent.click(
      screen.getByRole('button', { name: 'Move or fold inspection tools' })
    );
    expect(
      screen.getByRole('button', { name: 'Show inspection tools' })
    ).toBeVisible();

    chip = false;
    rerender(stage(''));
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    // None of it was a choice to keep.
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
  });

  // Held landscape there is no room above the row under the cube, and the
  // button folded the palette again as it opened it.
  it('opens at a tap where the stage has no room to spare, chosen fold or not', () => {
    const chosen = phoneStage(() => true, { landscape: true });
    const { unmount } = render(chosen('1 face'));
    const tap = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }));
    tap('Show inspection tools');
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    expect(palette()).not.toHaveAttribute('data-in-row');
    tap('Move or fold inspection tools');
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull();
    tap('Show inspection tools');
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
    unmount();

    // Folded by choice before the chip came: the first tap opens it too.
    writeInspectPalette('phone', {
      ...DEFAULT_INSPECT_PALETTE.phone,
      collapsed: true
    });
    render(chosen('1 face'));
    tap('Show inspection tools');
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    expect(readInspectPalette('phone').collapsed).toBe(false);
  });

  it('takes turns with the section bar where there is room for one', () => {
    const props = inspectProps({
      section: { ...inspectProps().section, current: CUT }
    });
    const size = (width: number, height: number) => {
      const drawn = (own: number) =>
        function (this: HTMLElement) {
          return this.classList.contains('inspect-section-bar') ? own : 0;
        };
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(
        drawn(width)
      );
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
        drawn(height)
      );
    };
    size(440, 96);
    render(phoneStage(() => true, { landscape: true, props })('1 face'));
    const bar = () => screen.queryByRole('group', { name: 'Section cut' });
    const folded = 'Show inspection tools (section on)';
    fireEvent.click(screen.getByRole('button', { name: folded }));
    expect(bar()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Section, on: Front' }));
    // The bar asked for: the palette gives way.
    expect(bar()).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: folded }));
    // Then the palette: the bar does, with its cut kept.
    expect(screen.getByRole('button', { name: 'Measure' })).toBeVisible();
    expect(bar()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Section, on: Front' }));
    expect(bar()).toBeVisible();
    expect(props.section.onToggle).not.toHaveBeenCalled();
  });

  it('is dragged out of the row onto the stage, and back into it', () => {
    render(phoneStage(() => false)(''));
    const drag = (to: { clientX: number; clientY: number }) => {
      const grip = screen.getByRole('button', {
        name: 'Move or fold inspection tools'
      });
      fireEvent.pointerDown(grip, { pointerId: 1, clientX: 170, clientY: 658 });
      fireEvent.pointerMove(grip, { pointerId: 1, ...to });
      fireEvent.pointerUp(grip, { pointerId: 1, ...to });
      fireEvent.click(grip);
    };
    drag({ clientX: 100, clientY: 300 });
    expect(palette()).not.toHaveAttribute('data-in-row');
    expect(palette()).toHaveAttribute('data-orientation', 'vertical');
    expect(readInspectPalette('phone').docked).toBeUndefined();
    drag({ clientX: 200, clientY: 660 });
    expect(palette()).toHaveAttribute('data-in-row');
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
  });

  it('moves by the arrow keys on its grip', () => {
    render(<Palette />);
    const grip = screen.getByRole('button', {
      name: 'Move or fold inspection tools'
    });
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    const placed = readInspectPalette('phone');
    expect(placed.x).toBeCloseTo(0.95);
    expect(placed.y).toBeCloseTo(0.95);
    expect(placed.collapsed).toBe(false);
  });

  it('says an armed pick’s prompt on the stage, with Cancel', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const inspect = inspectProps({
      section: { ...inspectProps().section, current: CUT, picking: true }
    });
    render(<Palette inspect={inspect} promptHost={host} />);
    expect(within(host).getByRole('status')).toHaveTextContent(
      'Tap a face or a plane to cut on'
    );
    fireEvent.click(within(host).getByRole('button', { name: 'Cancel' }));
    expect(inspect.section.onPick).toHaveBeenCalledOnce();
    host.remove();
  });
});

function build(): CompactBuildProps {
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
      liveBodyCount: 0,
      exactGeometryReady: true,
      hasEdgeSelected: false
    },
    activeTool: null,
    recentTools: [],
    pinnedTools: ['box'],
    onLaunchTool: vi.fn()
  };
}

function workspace(
  overrides: Partial<Parameters<typeof CompactWorkspace>[0]> = {}
) {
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
        panels={{
          open: null,
          available: COMPACT_PANEL_ORDER,
          disabledReason: null,
          content: null,
          onOpen: vi.fn(),
          warningCount: 0
        }}
        selection={null}
        editRefusal={null}
        build={build()}
        inspect={inspectProps()}
        sheetContent={null}
        hasSheetContent={false}
        sheetKey=""
        onCommandRowHost={vi.fn()}
        onOverlayHost={vi.fn()}
        {...overrides}
      />
    </div>
  );
}

describe('the inspection palette in the touch workspace', () => {
  it('stands in Build beside the tray, and opens Display as a sheet page', async () => {
    const { container } = render(workspace());
    expect(palette()).toBeVisible();
    // Fit stays reachable on its own button.
    expect(screen.getByRole('button', { name: 'Fit view' })).toBeVisible();
    fireEvent.click(within(palette()).getByRole('button', { name: 'Display' }));
    const sheet = container.querySelector<HTMLElement>('.compact-sheet')!;
    expect(
      await within(sheet).findByRole('heading', { name: 'Display' })
    ).toBeVisible();
    expect(
      within(sheet).getByRole('group', { name: 'Display mode' })
    ).toBeVisible();
    expect(
      within(sheet).getByRole('group', { name: 'Standard views' })
    ).toBeVisible();
    expect(
      within(palette()).getByRole('button', { name: 'Display' })
    ).toHaveAttribute('aria-expanded', 'true');
    // Build's mode is unchanged: its tray waits under the page.
    expect(screen.getByRole('button', { name: 'Workspace mode: Build' }));
    fireEvent.click(within(palette()).getByRole('button', { name: 'Display' }));
    await waitFor(() =>
      expect(
        within(sheet).queryByRole('heading', { name: 'Display' })
      ).toBeNull()
    );
  });

  it('opens the whole Section page from the bar, with Pick and Export', async () => {
    const { container } = render(
      workspace({
        inspect: inspectProps({
          section: { ...inspectProps().section, current: CUT }
        })
      })
    );
    fireEvent.click(
      within(palette()).getByRole('button', { name: 'Section, on: Front' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'More section options' })
    );
    const sheet = container.querySelector<HTMLElement>('.compact-sheet')!;
    expect(
      await within(sheet).findByRole('heading', { name: 'Section' })
    ).toBeVisible();
    expect(
      within(sheet).getByRole('button', {
        name: 'Pick a face or plane to cut on'
      })
    ).toBeVisible();
    expect(
      within(sheet).getByRole('button', { name: 'Export the section as DXF' })
    ).toBeVisible();
  });

  it('stands down while the search covers the stage, and in Draw', () => {
    const { rerender } = render(workspace({ searchOpen: true }));
    expect(
      screen.queryByRole('toolbar', { name: 'Inspection tools' })
    ).toBeNull();
    rerender(workspace({ workspaceMode: 'drawing', build: null }));
    expect(
      screen.queryByRole('toolbar', { name: 'Inspection tools' })
    ).toBeNull();
    rerender(workspace({ inspect: null }));
    expect(
      screen.queryByRole('toolbar', { name: 'Inspection tools' })
    ).toBeNull();
  });

  it('draws an iPad’s rail and Build tray as icons alone, each named', () => {
    const { container } = render(workspace({ tablet: true }));
    const rail = screen.getByRole('group', { name: 'Panels' });
    expect(rail).toHaveAttribute('data-tool-names', 'right');
    expect(container.querySelector('.compact-tab-label')).toBeNull();
    const history = within(rail).getByRole('button', { name: 'History' });
    expect(history).toHaveAttribute(TOOL_NAME_ATTRIBUTE, 'History');
    const tray = screen.getByRole('group', { name: 'Build tray' });
    expect(tray).toHaveClass('is-icon-only');
    expect(tray).toHaveAttribute('data-tool-names', 'above');
    expect(tray.querySelector('.compact-tray-caption')).toBeNull();
    expect(
      within(tray).getByRole('button', { name: 'All tools' })
    ).toHaveAttribute(TOOL_NAME_ATTRIBUTE, 'All tools');
  });

  it('keeps the phone’s words under its tray and tabs', () => {
    const { container } = render(workspace());
    expect(container.querySelector('.compact-tab-label')).not.toBeNull();
    const tray = screen.getByRole('group', { name: 'Build tray' });
    expect(tray).not.toHaveClass('is-icon-only');
    expect(tray).not.toHaveAttribute('data-tool-names');
  });
});
