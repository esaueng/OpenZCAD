import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  toEntityId,
  toParameterId,
  type ParameterNode
} from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport';
import {
  assemblyRuntime,
  getAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import { resetInspectPaletteForTests } from '../../lib/inspectPalette';
import {
  PIVOT,
  recordingExecute,
  scissorsManager
} from '../../test/assemblyFixture';
import { AppShell } from '../AppShell';
import CompactAssembleTray from './CompactAssembleTray';
import CompactModeTray, {
  type CompactTweakTrayProps,
  type CompactViewTrayProps
} from './CompactModeTray';
import type { CompactChromeProps, CompactInspectProps } from './compactSlots';
import { COMPACT_PANEL_ORDER } from './panelSheet';
import { TOOL_NAME_ATTRIBUTE } from './ToolNames';

/**
 * The inspection palette (U12, U13) over the work a mode's tray holds:
 * its Display and Section pages stand over a tray's page instead of
 * closing it, so an Assemble card or Measure's picks are there again
 * behind Back; Measure, which opens a page in the tray page's place, says
 * why instead of dropping a card or a keypad draft; and a section pick
 * brings the palette's Section page back only in the mode it was armed in.
 */

afterEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(false);
  });
  resetInspectPaletteForTests();
  localStorage.clear();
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
      outline: { kind: 'clipping' },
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
      settings: { showGrid: true, displayMode: 'shaded-edges' } as never,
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

type Mode = 'build' | 'view' | 'tweak' | 'assemble';

function chrome(
  mode: Mode,
  inspect: CompactInspectProps | null,
  extra: Record<string, unknown> = {}
): CompactChromeProps & { sheetKey: string } {
  return {
    projectName: 'Bracket',
    saveState: 'synced',
    workspaceMode: mode,
    modeLockedReason: () => null,
    shareLink: false,
    onWorkspaceMode: vi.fn(),
    canUndo: false,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onHome: vi.fn(),
    onSearch: vi.fn(),
    onSettings: vi.fn(),
    onHelp: vi.fn(),
    fileCommands: [],
    selectionLabel: null,
    reducedMotion: true,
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
    inspect,
    ...extra
  };
}

function shell(
  mode: Mode,
  inspect: CompactInspectProps | null,
  tray: ReactNode,
  extra: Record<string, unknown> = {}
) {
  return (
    <AppShell
      topBar={<header className="topbar">top</header>}
      toolBar={null}
      sidebar={null}
      viewer={<div className="viewer-shell">viewer</div>}
      inspector={null}
      assistant={null}
      sidebarWidth={252}
      assistantWidth={360}
      compact={chrome(mode, inspect, extra)}
      compactTray={tray}
    />
  );
}

const palette = () => screen.getByRole('toolbar', { name: 'Inspection tools' });
const paletteTool = (name: string | RegExp) =>
  within(palette()).getByRole('button', { name });
const sheet = () => document.querySelector<HTMLElement>('.compact-sheet')!;
const heading = (name: string) =>
  within(sheet()).queryByRole('heading', { name });

function viewProps(
  overrides: Partial<CompactViewTrayProps> = {}
): CompactViewTrayProps {
  const inspect = inspectProps();
  return {
    measure: { on: false, toggle: vi.fn(), dock: null },
    section: inspect.section,
    display: inspect.display,
    views: inspect.views,
    parts: {
      bodies: [{ bodyId: 'plate', name: 'Plate', color: '#888' }],
      hiddenBodyIds: new Set(),
      isolatedBodyId: null,
      onToggle: vi.fn(),
      onIsolate: vi.fn(),
      onShowAll: vi.fn()
    } as never,
    onStageCovered: vi.fn(),
    ...overrides
  };
}

function parameter(name: string, expression: string): ParameterNode {
  return {
    kind: 'parameter',
    id: toEntityId(`node-${name}`),
    parentId: null,
    revisionId: null,
    parameterId: toParameterId(`param-${name}`),
    name,
    expression,
    value: Number(expression),
    quantity: 'length'
  };
}

function tweakProps(): CompactTweakTrayProps {
  return {
    measure: { on: false, toggle: vi.fn(), dock: null },
    units: 'mm',
    parameters: [parameter('width', '20')],
    parameterValues: { width: 20 },
    parameterMinimums: {},
    onSetParameter: vi.fn(async () => null),
    onPreviewParameter: vi.fn(),
    configuration: null,
    canExport: true,
    exportScope: null,
    onExportStep: vi.fn(),
    onOpenMeshExport: vi.fn(),
    onViewActivityLog: vi.fn(),
    onStageCovered: vi.fn()
  };
}

/** Assemble's tray in the shell, on the scissors, with the palette. */
function mountAssemble(inspect: CompactInspectProps) {
  const fixture = scissorsManager({ components: true });
  const recorder = recordingExecute(fixture.manager);
  const element = () =>
    shell(
      'assemble',
      inspect,
      <CompactAssembleTray
        animationExport={{
          projectName: fixture.live().name,
          source: { current: null }
        }}
        measure={{ on: false, toggle: inspect.measure.toggle, dock: null }}
        panel={{
          document: fixture.live(),
          execute: (command) => {
            const done = recorder.execute(command);
            view.rerender(element());
            return done;
          },
          onStatus: vi.fn(),
          checkInterference: vi.fn(async () => ({ pairs: [] }) as never)
        }}
        onStageCovered={vi.fn()}
      />
    );
  const view = render(element());
  return fixture;
}

async function openJointCard() {
  await screen.findByRole(
    'toolbar',
    { name: 'Assemble tools' },
    { timeout: 10000 }
  );
  act(() => assemblyRuntime.openJointTool());
  expect(
    await screen.findByRole('region', { name: 'Add joint' })
  ).toBeInTheDocument();
}

describe('the inspection palette over a tray page’s work', () => {
  it.each(['Display', 'Section'])(
    'keeps a manual joint type and limits under %s',
    async (page) => {
      const { a, b } = mountAssemble(
        inspectProps({ section: { ...inspectProps().section, current: CUT } })
      );
      await openJointCard();
      act(() => {
        assemblyRuntime.pickJointFrame({
          componentId: 'comp_b',
          bodyId: b,
          frame: PIVOT,
          source: { kind: 'plane', label: 'Top' }
        });
        assemblyRuntime.pickJointFrame({
          componentId: 'comp_a',
          bodyId: a,
          frame: PIVOT,
          source: { kind: 'plane', label: 'Bottom' }
        });
      });
      expect(getAssemblyRuntime().jointTool?.kind).toBe('rigid');
      fireEvent.click(screen.getByRole('button', { name: /Slider/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Distance' }));
      const draft = { kind: 'slider', limits: [{ min: 0, max: 100 }] };
      expect(getAssemblyRuntime().jointTool).toMatchObject(draft);
      if (page === 'Display') fireEvent.click(paletteTool('Display'));
      else {
        fireEvent.click(paletteTool('Section, on: Front'));
        fireEvent.click(
          screen.getByRole('button', { name: 'More section options' })
        );
      }
      await within(sheet()).findByRole('heading', { name: page });
      expect(screen.queryByRole('region', { name: 'Add joint' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      await screen.findByRole('region', { name: 'Add joint' });
      expect(getAssemblyRuntime().jointTool).toMatchObject(draft);
    }
  );

  it('opens Display over an Assemble joint card, which Back brings back', async () => {
    const inspect = inspectProps();
    mountAssemble(inspect);
    await openJointCard();

    fireEvent.click(paletteTool('Display'));
    expect(await within(sheet()).findByRole('heading', { name: 'Display' }));
    // The card is the runtime's: covered, it stays open.
    expect(getAssemblyRuntime().jointTool).not.toBeNull();

    // A view chosen on the page takes that page away, and only it.
    fireEvent.click(
      within(sheet()).getByRole('button', { name: 'Front view' })
    );
    expect(
      await screen.findByRole('region', { name: 'Add joint' })
    ).toBeInTheDocument();
    expect(heading('Joints')).not.toBeNull();
    expect(getAssemblyRuntime().jointTool).not.toBeNull();

    // Pressed again while on top, Display goes back to the card as well.
    fireEvent.click(paletteTool('Display'));
    await within(sheet()).findByRole('heading', { name: 'Display' });
    fireEvent.click(paletteTool('Display'));
    expect(
      await screen.findByRole('region', { name: 'Add joint' })
    ).toBeInTheDocument();
    expect(getAssemblyRuntime().jointTool).not.toBeNull();
  });

  it('opens the whole Section page over a joint card from the bar’s More', async () => {
    const inspect = inspectProps({
      section: { ...inspectProps().section, current: CUT }
    });
    mountAssemble(inspect);
    await openJointCard();
    fireEvent.click(paletteTool('Section, on: Front'));
    fireEvent.click(
      screen.getByRole('button', { name: 'More section options' })
    );
    expect(
      await within(sheet()).findByRole('heading', { name: 'Section' })
    ).toBeVisible();
    expect(getAssemblyRuntime().jointTool).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      await screen.findByRole('region', { name: 'Add joint' })
    ).toBeInTheDocument();
    expect(getAssemblyRuntime().jointTool).not.toBeNull();
  });

  it('says why Measure waits over an Assemble card, and leaves the card', async () => {
    const inspect = inspectProps();
    mountAssemble(inspect);
    await openJointCard();
    const measure = paletteTool('Measure');
    expect(measure).toHaveAttribute('aria-disabled', 'true');
    expect(measure).toHaveAttribute(
      'title',
      'Finish or cancel the joint first.'
    );
    fireEvent.click(measure);
    expect(inspect.measure.toggle).not.toHaveBeenCalled();
    expect(inspect.onReason).toHaveBeenCalledWith(
      'Finish or cancel the joint first.'
    );
    expect(getAssemblyRuntime().jointTool).not.toBeNull();
    expect(heading('Joints')).not.toBeNull();

    // The card closed, Measure runs again.
    act(() => assemblyRuntime.closeJointTool());
    await waitFor(() =>
      expect(paletteTool('Measure')).toHaveAttribute('aria-disabled', 'false')
    );
    fireEvent.click(paletteTool('Measure'));
    expect(inspect.measure.toggle).toHaveBeenCalledWith(true);
  });

  it('keeps Measure on, picks and all, under Display in View', async () => {
    const toggle = vi.fn();
    const inspect = inspectProps({
      measure: { on: true, toggle, disabledReason: null }
    });
    render(
      shell(
        'view',
        inspect,
        <CompactModeTray
          mode="view"
          {...viewProps({
            measure: { on: true, toggle, dock: <p>Two picks</p> }
          })}
        />
      )
    );
    expect(await screen.findByText('Two picks')).toBeInTheDocument();
    fireEvent.click(paletteTool('Display'));
    await within(sheet()).findByRole('heading', { name: 'Display' });
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Two picks')).toBeInTheDocument();
    expect(heading('Measure')).not.toBeNull();
    expect(toggle).not.toHaveBeenCalled();
  });

  it('says why over a parameter’s keypad draft, rather than dropping it', async () => {
    const props = tweakProps();
    const inspect = inspectProps();
    render(
      shell('tweak', inspect, <CompactModeTray mode="tweak" {...props} />)
    );
    fireEvent.click(
      await within(
        await screen.findByRole('toolbar', { name: 'Tweak tools' })
      ).findByRole('button', { name: 'Parameters' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const keypad = await screen.findByRole('dialog', { name: /value$/ });
    fireEvent.change(within(keypad).getByRole('textbox'), {
      target: { value: '32' }
    });

    fireEvent.click(paletteTool('Display'));
    expect(inspect.onReason).toHaveBeenLastCalledWith(
      'Apply or cancel the value first.'
    );
    expect(heading('Display')).toBeNull();
    expect(paletteTool('Measure')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(paletteTool('Measure'));
    expect(inspect.measure.toggle).not.toHaveBeenCalled();
    // The draft is still being typed, its preview still on the model.
    expect(screen.getByRole('dialog', { name: /value$/ })).toBeInTheDocument();
    expect(within(keypad).getByRole('textbox')).toHaveValue('32');
    expect(props.onPreviewParameter).not.toHaveBeenLastCalledWith(
      'width',
      null
    );
  });
});

describe('a section pick armed from the palette’s Section page', () => {
  async function openSectionPage(
    rerender: (mode: Mode, inspect: CompactInspectProps | null) => void
  ) {
    const cut = inspectProps({
      section: { ...inspectProps().section, current: CUT }
    });
    rerender('build', cut);
    fireEvent.click(paletteTool('Section, on: Front'));
    fireEvent.click(
      screen.getByRole('button', { name: 'More section options' })
    );
    await within(sheet()).findByRole('heading', { name: 'Section' });
    return cut;
  }

  function mount() {
    const view = render(shell('build', inspectProps(), null));
    const rerender = (mode: Mode, inspect: CompactInspectProps | null) =>
      view.rerender(shell(mode, inspect, null));
    return rerender;
  }

  it('brings the page back once the pick ends, in the same mode', async () => {
    const rerender = mount();
    const cut = await openSectionPage(rerender);
    rerender('build', {
      ...cut,
      section: { ...cut.section, picking: true }
    });
    await waitFor(() => expect(heading('Section')).toBeNull());
    rerender('build', cut);
    expect(
      await within(sheet()).findByRole('heading', { name: 'Section' })
    ).toBeVisible();
  });

  it('leaves it down when the pick ends in another mode', async () => {
    const rerender = mount();
    const cut = await openSectionPage(rerender);
    rerender('build', {
      ...cut,
      section: { ...cut.section, picking: true }
    });
    await waitFor(() => expect(heading('Section')).toBeNull());
    rerender('view', {
      ...cut,
      section: { ...cut.section, picking: true }
    });
    rerender('view', cut);
    // Give a late reopen its chance.
    await act(async () => {});
    expect(heading('Section')).toBeNull();
  });

  it('leaves it down when the palette is gone by the end of the pick', async () => {
    const rerender = mount();
    const cut = await openSectionPage(rerender);
    rerender('build', {
      ...cut,
      section: { ...cut.section, picking: true }
    });
    await waitFor(() => expect(heading('Section')).toBeNull());
    rerender('build', null);
    await act(async () => {});
    expect(heading('Section')).toBeNull();
  });
});

describe('an iPad’s mode trays', () => {
  it('draws View’s tray as icons alone, each named, as Build’s', async () => {
    render(
      shell(
        'view',
        inspectProps(),
        <CompactModeTray mode="view" {...viewProps()} />,
        {
          tablet: true
        }
      )
    );
    const tray = await screen.findByRole('toolbar', { name: 'View tools' });
    expect(tray).toHaveClass('is-icon-only');
    expect(tray).toHaveAttribute('data-tool-names', 'above');
    expect(tray.querySelector('.compact-tray-caption')).toBeNull();
    const names = within(tray)
      .getAllByRole('button')
      .map((button) => [
        button.getAttribute('aria-label'),
        button.getAttribute(TOOL_NAME_ATTRIBUTE)
      ]);
    expect(names).toEqual([
      ['Measure', 'Measure'],
      ['Section view', 'Section'],
      ['Display mode', 'Display'],
      ['Standard views', 'Views'],
      ['Parts', 'Parts']
    ]);
  });

  it('draws Tweak’s and Assemble’s trays the same way', async () => {
    const { unmount } = render(
      shell(
        'tweak',
        inspectProps(),
        <CompactModeTray mode="tweak" {...tweakProps()} />,
        {
          tablet: true
        }
      )
    );
    const tweak = await screen.findByRole('toolbar', { name: 'Tweak tools' });
    expect(tweak).toHaveClass('is-icon-only');
    expect(
      within(tweak).getByRole('button', { name: 'Parameters' })
    ).toHaveAttribute(TOOL_NAME_ATTRIBUTE, 'Parameters');
    unmount();
    const fixture = scissorsManager({ components: true });
    render(
      shell(
        'assemble',
        inspectProps(),
        <CompactAssembleTray
          animationExport={{
            projectName: fixture.live().name,
            source: { current: null }
          }}
          measure={{ on: false, toggle: vi.fn(), dock: null }}
          panel={{
            document: fixture.live(),
            execute: vi.fn(),
            onStatus: vi.fn(),
            checkInterference: vi.fn(async () => ({ pairs: [] }) as never)
          }}
        />,
        { tablet: true }
      )
    );
    const assemble = await screen.findByRole('toolbar', {
      name: 'Assemble tools'
    });
    expect(assemble).toHaveClass('is-icon-only');
    expect(assemble.querySelector('.compact-tray-caption')).toBeNull();
    expect(
      within(assemble).getByRole('button', { name: 'Exploded view' })
    ).toHaveAttribute(TOOL_NAME_ATTRIBUTE, 'Explode');
  });

  it('keeps the phone’s words under a mode tray', async () => {
    render(
      shell(
        'view',
        inspectProps(),
        <CompactModeTray mode="view" {...viewProps()} />
      )
    );
    const tray = await screen.findByRole('toolbar', { name: 'View tools' });
    expect(tray).not.toHaveClass('is-icon-only');
    expect(tray).not.toHaveAttribute('data-tool-names');
    expect(tray.querySelector('.compact-tray-caption')).not.toBeNull();
  });
});
