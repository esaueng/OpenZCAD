import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  toEntityId,
  toParameterId,
  type AssemblySet,
  type ParameterNode
} from '@openzcad/shared';
import { act } from 'react';
import { analysisRuntime } from '../../lib/analysis/analysisRuntime';
import type { RequestClearStage } from '../../lib/autoCamera';
import { AppShell } from '../AppShell';
// The shell loads this lazily; loaded here, no test waits on the transform.
import './CompactWorkspace';
import CompactModeTray, {
  type CompactTweakTrayProps,
  type CompactViewTrayProps
} from './CompactModeTray';
import { parameterStep, steppedParameter } from './CompactTweakTray';
import type { CompactChromeProps } from './compactSlots';
import { COMPACT_PANEL_ORDER } from './panelSheet';

function chrome(
  mode: 'view' | 'tweak',
  onStageCovered?: RequestClearStage
): CompactChromeProps & {
  sheetKey: string;
} {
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
      warningCount: 0,
      onStageCovered
    },
    selection: null,
    editRefusal: null,
    sheetKey: ''
  };
}

function shell(
  mode: 'view' | 'tweak',
  tray: ReactNode,
  onStageCovered?: RequestClearStage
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
      compact={chrome(mode, onStageCovered)}
      compactTray={tray}
    />
  );
}

const sheet = () => document.querySelector('.compact-sheet')!;
const detent = () => sheet().getAttribute('data-detent');

function viewProps(
  overrides: Partial<CompactViewTrayProps> = {}
): CompactViewTrayProps {
  return {
    measure: { on: false, toggle: vi.fn(), dock: null },
    section: {
      current: null,
      rangeFor: () => ({ min: 0, max: 100 }),
      outline: { kind: 'clipping' },
      units: 'mm',
      onToggle: vi.fn(),
      onPlane: vi.fn(),
      onOffset: vi.fn(),
      onCommit: vi.fn(),
      onFlip: vi.fn(),
      onExport: vi.fn()
    },
    display: {
      settings: { showGrid: true, displayMode: 'shaded-edges' },
      projection: 'perspective',
      onDisplayMode: vi.fn(),
      onToggleXray: vi.fn(),
      onToggleProjection: vi.fn(),
      onToggleOrbitMode: vi.fn(),
      onToggleGrid: vi.fn(),
      onFit: vi.fn()
    },
    views: { onView: vi.fn() },
    parts: {
      bodies: [
        { bodyId: 'plate', name: 'Plate', color: '#888' },
        { bodyId: 'lug', name: 'Lug', color: '#888' }
      ] as never,
      hiddenBodyIds: new Set<string>(),
      selectedBodyIds: [],
      onSelectBody: vi.fn(),
      onToggleVisibility: vi.fn(),
      onIsolate: vi.fn(),
      onShowAll: vi.fn()
    },
    ...overrides
  };
}

function parameter(
  name: string,
  expression: string,
  extra: Partial<ParameterNode> = {}
): ParameterNode {
  return {
    kind: 'parameter',
    id: toEntityId(`node-${name}`),
    parentId: null,
    revisionId: null,
    parameterId: toParameterId(`param-${name}`),
    name,
    expression,
    value: Number(expression),
    ...extra
  };
}

function tweakProps(
  overrides: Partial<CompactTweakTrayProps> = {}
): CompactTweakTrayProps {
  return {
    measure: { on: false, toggle: vi.fn(), dock: null },
    units: 'mm',
    parameters: [
      parameter('width', '20', { quantity: 'length' }),
      parameter('half', 'width / 2', { value: 10 }),
      parameter('lettering', '1', { toggle: { bodyIds: [] } })
    ],
    parameterValues: { width: 20, half: 10, lettering: 1 },
    parameterMinimums: { width: 20 },
    onSetParameter: vi.fn(async () => null),
    onPreviewParameter: vi.fn(),
    configuration: {
      rows: [
        { id: 'small', name: 'Small' },
        { id: 'large', name: 'Large' }
      ],
      activeRowId: 'small',
      onActivate: vi.fn()
    },
    canExport: true,
    exportScope: null,
    onExportStep: vi.fn(),
    onOpenMeshExport: vi.fn(),
    onViewActivityLog: vi.fn(),
    ...overrides
  };
}

async function trayButton(tray: string, name: string) {
  const toolbar = await screen.findByRole('toolbar', { name: tray });
  return within(toolbar).getByRole('button', { name });
}

describe('the compact tray', () => {
  it('shows a short word under each icon, its full name for assistive tech', async () => {
    const { unmount } = render(
      shell('view', <CompactModeTray mode="view" {...viewProps()} />)
    );
    const words = (tray: string) =>
      screen.findByRole('toolbar', { name: tray }).then((toolbar) =>
        within(toolbar)
          .getAllByRole('button')
          .map((button) => [
            button.getAttribute('aria-label'),
            button.querySelector('.compact-tray-caption[aria-hidden="true"]')
              ?.textContent
          ])
      );
    expect(await words('View tools')).toEqual([
      ['Measure', 'Measure'],
      ['Section view', 'Section'],
      ['Display mode', 'Display'],
      ['Standard views', 'Views'],
      ['Parts', 'Parts']
    ]);
    unmount();
    render(shell('tweak', <CompactModeTray mode="tweak" {...tweakProps()} />));
    expect(await words('Tweak tools')).toEqual([
      ['Parameters', 'Parameters'],
      ['Configuration', 'Config'],
      ['Export', 'Export']
    ]);
  });

  it('rests at peek and opens each page over it, Close returning', async () => {
    render(shell('view', <CompactModeTray mode="view" {...viewProps()} />));
    const views = await trayButton('View tools', 'Standard views');
    await waitFor(() => expect(detent()).toBe('peek'));
    fireEvent.click(views);
    await waitFor(() => expect(detent()).toBe('half'));
    expect(screen.getByRole('heading', { name: 'Views' })).toBeVisible();
    expect(
      await screen.findByRole('button', { name: 'Top view' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(detent()).toBe('peek'));
    expect(screen.queryByRole('heading', { name: 'Views' })).toBeNull();
  });

  it("stands View's motion player on the stage's own row, over the undo pair", async () => {
    // At the desktop's foot it lay under the iPad's tray and across the
    // iPhone's scale bar and Loop could not be tapped.
    const player = {
      projectId: 'scissors',
      assembly: {
        components: [],
        joints: [],
        positions: [],
        studies: [
          {
            id: 'study',
            name: 'Snip',
            durationS: 2,
            playback: 'loop',
            tracks: []
          }
        ]
      } as unknown as AssemblySet
    };
    render(
      shell('view', <CompactModeTray mode="view" {...viewProps({ player })} />)
    );
    const bar = await screen.findByRole('group', { name: 'Motion player' });
    expect(bar.closest('.compact-stage-tray')).not.toBeNull();
    expect(bar.closest('.compact-stage-controls')).not.toBeNull();
  });

  it('takes a raised tray back to peek when its page goes', async () => {
    // A page opened over a raised sheet used to leave the tray standing at
    // that height over blank space when it went (the space review).
    render(shell('view', <CompactModeTray mode="view" {...viewProps()} />));
    const views = await trayButton('View tools', 'Standard views');
    await waitFor(() => expect(detent()).toBe('peek'));
    // The tray alone is one row with nothing under it: it holds at peek
    // rather than rise over blank space (the motion review).
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'End'
    });
    expect(detent()).toBe('peek');
    fireEvent.click(views);
    expect(screen.getByRole('heading', { name: 'Views' })).toBeVisible();
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'End'
    });
    await waitFor(() => expect(detent()).toBe('full'));
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(detent()).toBe('peek'));
  });

  it('takes an open page away with its tray when the mode changes', async () => {
    const { rerender } = render(
      shell('view', <CompactModeTray mode="view" {...viewProps()} />)
    );
    fireEvent.click(await trayButton('View tools', 'Section view'));
    expect(
      await screen.findByRole('heading', { name: 'Section' })
    ).toBeVisible();
    rerender(
      shell('tweak', <CompactModeTray mode="tweak" {...tweakProps()} />)
    );
    expect(await trayButton('Tweak tools', 'Parameters')).toBeVisible();
    await waitFor(() => expect(detent()).toBe('peek'));
    expect(screen.queryByRole('heading', { name: 'Section' })).toBeNull();
    // A mode with no tray closes a sheet that holds nothing else.
    fireEvent.click(await trayButton('Tweak tools', 'Export'));
    expect(
      await screen.findByRole('heading', { name: 'Export' })
    ).toBeVisible();
    rerender(shell('tweak', null));
    await waitFor(() => expect(detent()).toBe('closed'));
  });

  it('opens Measure’s page with Measure on, and switches it off on leaving', async () => {
    const toggle = vi.fn();
    function Harness() {
      const [on, setOn] = useState(false);
      return shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            measure: {
              on,
              toggle: (next) => {
                toggle(next);
                setOn(next);
              },
              dock: on ? <aside aria-label="Measurement workbench" /> : null
            }
          })}
        />
      );
    }
    render(<Harness />);
    const measure = await trayButton('View tools', 'Measure');
    expect(measure).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(measure);
    expect(toggle).toHaveBeenLastCalledWith(true);
    expect(
      await screen.findByRole('complementary', {
        name: 'Measurement workbench'
      })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Measure' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(toggle).toHaveBeenLastCalledWith(false));
    await waitFor(() => expect(detent()).toBe('peek'));
    expect(await trayButton('View tools', 'Measure')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('runs View’s handlers from the Display, Views, Section and Parts pages', async () => {
    const props = viewProps({
      section: {
        ...viewProps().section,
        current: { plane: 'XZ', offset: 50 }
      }
    });
    render(shell('view', <CompactModeTray mode="view" {...props} />));
    fireEvent.click(await trayButton('View tools', 'Display mode'));
    fireEvent.click(await screen.findByRole('button', { name: 'Wireframe' }));
    expect(props.display.onDisplayMode).toHaveBeenCalledWith('wireframe');
    fireEvent.click(screen.getByRole('button', { name: 'Fit view' }));
    expect(props.display.onFit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('switch', { name: 'Grid' }));
    expect(props.display.onToggleGrid).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('switch', { name: 'Grid' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));

    // A standard view, and the sheet steps back to the tray.
    fireEvent.click(await trayButton('View tools', 'Standard views'));
    fireEvent.click(await screen.findByRole('button', { name: 'Top view' }));
    expect(props.views.onView).toHaveBeenCalledWith('top');
    await waitFor(() => expect(detent()).toBe('peek'));

    // The cut, moved a twentieth of the model a tap.
    fireEvent.click(await trayButton('View tools', 'Section view'));
    expect(
      await screen.findByRole('switch', { name: 'Section cut' })
    ).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(
      screen.getByRole('button', { name: 'Move the cut forward' })
    );
    expect(props.section.onOffset).toHaveBeenCalledWith(55);
    expect(props.section.onCommit).toHaveBeenCalledWith(55);
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));

    fireEvent.click(await trayButton('View tools', 'Parts'));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide Lug' }));
    expect(props.parts.onToggleVisibility).toHaveBeenCalledWith('lug');
    fireEvent.click(screen.getByRole('button', { name: 'Show only Plate' }));
    expect(props.parts.onIsolate).toHaveBeenCalledWith('plate');
  });

  it('says there is nothing to cut rather than drawing empty controls', async () => {
    render(
      shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            section: { ...viewProps().section, rangeFor: () => null }
          })}
        />
      )
    );
    fireEvent.click(await trayButton('View tools', 'Section view'));
    expect(await screen.findByText(/Nothing to cut yet/)).toBeVisible();
    expect(screen.queryByRole('switch', { name: 'Section cut' })).toBeNull();
  });

  it('lowers the Section page to a one-line prompt while a face pick is armed', async () => {
    function Picking() {
      const [picking, setPicking] = useState(false);
      return shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            section: {
              ...viewProps().section,
              current: { plane: 'XZ', offset: 50 },
              picking,
              onPick: () => setPicking((armed) => !armed)
            }
          })}
        />
      );
    }
    render(<Picking />);
    fireEvent.click(await trayButton('View tools', 'Section view'));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Pick a face or plane to cut on'
      })
    );
    // The stage is the control now: the page goes, the prompt stays.
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Section' })).toBeNull()
    );
    const prompt = await screen.findByText('Tap a face or a plane to cut on');
    expect(prompt).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Tap a face or a plane to cut on')).toBeNull();
    // Cancelled (or picked), the page comes back to the cut.
    expect(
      await screen.findByRole('heading', { name: 'Section' })
    ).toBeVisible();
    expect(
      screen
        .getByRole('button', { name: 'Pick a face or plane to cut on' })
        .getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('says the armed prompt once, also on the Section page opened while armed', async () => {
    render(
      shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            section: {
              ...viewProps().section,
              current: { plane: 'XZ', offset: 50 },
              picking: true,
              onPick: vi.fn()
            }
          })}
        />
      )
    );
    const prompts = () =>
      screen
        .queryAllByRole('status')
        .filter((line) => /a face or a plane/i.test(line.textContent ?? ''));
    expect(
      await screen.findByText('Tap a face or a plane to cut on')
    ).toBeVisible();
    expect(prompts()).toHaveLength(1);
    // The page again, mid-pick: Pick shows armed, the prompt stays the
    // stage's alone.
    fireEvent.click(await trayButton('View tools', 'Section view'));
    const pick = await screen.findByRole('button', {
      name: 'Pick a face or plane to cut on'
    });
    expect(pick.getAttribute('aria-pressed')).toBe('true');
    expect(prompts()).toHaveLength(1);
    expect(screen.queryByText(/Esc cancels/)).toBeNull();
  });

  it('shows a lost source’s note and Re-pick, the slider out to the kept cut', async () => {
    const note = 'Face 2 · Plate is gone · the cut stays where it was.';
    function Lost() {
      const [picking, setPicking] = useState(false);
      return shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            section: {
              ...viewProps().section,
              // The face was 30 up; the body left is 20 tall.
              current: {
                plane: 'XY',
                offset: -0.1,
                source: {
                  kind: 'reference',
                  ref: {
                    type: 'frame',
                    frame: {
                      origin: { x: 0, y: 0, z: 30 },
                      xAxis: { x: 1, y: 0, z: 0 },
                      yAxis: { x: 0, y: 1, z: 0 },
                      zAxis: { x: 0, y: 0, z: 1 }
                    }
                  },
                  label: 'Face 2 · Plate'
                },
                basis: { origin: [0, 0, 30], normal: [0, 0, 1] }
              },
              rangeFor: () => ({ min: -30, max: -10 }),
              sourceLost: note,
              picking,
              onPick: () => setPicking((armed) => !armed)
            }
          })}
        />
      );
    }
    render(<Lost />);
    fireEvent.click(await trayButton('View tools', 'Section view'));
    expect(await screen.findByText(note)).toBeVisible();
    expect(screen.getByText('Face 2 · Plate')).toBeVisible();
    // The thumb stands at the kept cut, not pinned at the model's end.
    const slider = screen.getByRole('slider', { name: 'Section plane offset' });
    expect(slider.getAttribute('max')).toBe('-0.1');
    // Back down toward the model is a step; forward is past the cut.
    expect(
      screen.getByRole('button', { name: 'Move the cut forward' })
    ).toHaveProperty('disabled', true);
    expect(
      screen.getByRole('button', { name: 'Move the cut back' })
    ).toHaveProperty('disabled', false);
    // Re-pick arms Pick: the page lowers to the stage's prompt.
    fireEvent.click(screen.getByRole('button', { name: 'Re-pick' }));
    expect(
      await screen.findByText('Tap a face or a plane to cut on')
    ).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Section' })).toBeNull()
    );
  });

  it('moves a kept cut back by the model’s step, not the run-out span’s', async () => {
    // An eighth of a millimetre of model 100 under its lost face: the run-out
    // span's 1 mm grid rounded the 0.01 tap back to where the cut was.
    const onOffset = vi.fn();
    const onCommit = vi.fn();
    render(
      shell(
        'view',
        <CompactModeTray
          mode="view"
          {...viewProps({
            section: {
              ...viewProps().section,
              current: { plane: 'XY', offset: 0 },
              rangeFor: () => ({ min: -100.125, max: -100 }),
              sourceLost:
                'Face 2 · Plate is gone · the cut stays where it was.',
              onOffset,
              onCommit
            }
          })}
        />
      )
    );
    fireEvent.click(await trayButton('View tools', 'Section view'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move the cut back' })
    );
    expect(onOffset).toHaveBeenCalledExactlyOnceWith(-0.01);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(-0.01);
  });

  it('keeps an analysis left on in reach, with Off, away from Display', async () => {
    try {
      const { rerender } = render(
        shell('view', <CompactModeTray mode="view" {...viewProps()} />)
      );
      fireEvent.click(await trayButton('View tools', 'Display mode'));
      fireEvent.click(
        await screen.findByRole('switch', { name: 'Thickness analysis' })
      );
      expect(analysisRuntime.get().request?.kind).toBe('thickness');
      // Display holds the panel and its Off: no chip on the stage.
      const chip = () =>
        screen.queryByRole('button', { name: 'Turn off thickness analysis' });
      expect(chip()).toBeNull();
      // Leaving Display, the model stays coloured; the chip says so.
      fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
      await waitFor(() => expect(chip()).not.toBeNull());
      // And in another mode, where no page draws the panel.
      rerender(
        shell('tweak', <CompactModeTray mode="tweak" {...tweakProps()} />)
      );
      expect(await trayButton('Tweak tools', 'Parameters')).toBeVisible();
      expect(chip()).not.toBeNull();
      fireEvent.click(chip()!);
      expect(analysisRuntime.get().request).toBeNull();
      await waitFor(() => expect(chip()).toBeNull());
    } finally {
      act(() => analysisRuntime.reset());
    }
  });

  it('asks for the model above the sheet once a page has risen', async () => {
    const onStageCovered = vi.fn<RequestClearStage>(() => () => {});
    const giveBacks = () =>
      onStageCovered.mock.calls.filter(([options]) => options?.giveBack);
    render(
      shell(
        'view',
        <CompactModeTray mode="view" {...viewProps()} />,
        onStageCovered
      )
    );
    fireEvent.click(await trayButton('View tools', 'Parts'));
    // Not at once: the sheet is still rising.
    expect(onStageCovered).not.toHaveBeenCalled();
    await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
    expect(giveBacks()).toHaveLength(0);
    // The UI review: closed, the page left the model small in the top half
    // of the stage.
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(giveBacks()).toHaveLength(1));
    expect(onStageCovered).toHaveBeenCalledTimes(2);
  });
});

describe('the compact Tweak tray', () => {
  it('steps a plain value and leaves an expression to the keypad', async () => {
    const props = tweakProps();
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    const increase = await screen.findByRole('button', {
      name: 'Increase Width'
    });
    fireEvent.click(increase);
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('width', '21')
    );
    // At its minimum, it does not go lower.
    expect(
      screen.getByRole('button', { name: 'Decrease Width' })
    ).toBeDisabled();
    // An expression keeps its formula: no steppers.
    expect(
      screen.getByRole('button', { name: 'Increase Half' })
    ).toBeDisabled();
    // On/off is one switch.
    const lettering = screen.getByRole('switch', {
      name: 'Toggle Lettering'
    });
    expect(lettering).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(lettering);
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('lettering', '0')
    );
  });

  it('names each control by the label the row shows, not the parameter id', async () => {
    const props = tweakProps({
      parameters: [
        parameter('plate_t', '4', { quantity: 'length' }),
        parameter('r1', '2', {
          quantity: 'length',
          description: 'Corner radius'
        }),
        parameter('show_logo', '1', { toggle: { bodyIds: [] } })
      ],
      parameterValues: { plate_t: 4, r1: 2, show_logo: 1 },
      parameterMinimums: {}
    });
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    const list = await screen.findByRole('list', { name: 'Parameters' });
    for (const label of ['Plate t', 'Corner radius']) {
      expect(within(list).getByText(label)).toBeInTheDocument();
      for (const verb of ['Decrease', 'Edit', 'Increase']) {
        expect(
          within(list).getByRole('button', { name: `${verb} ${label}` })
        ).toBeInTheDocument();
      }
    }
    expect(
      within(list).getByRole('switch', { name: 'Toggle Show logo' })
    ).toBeInTheDocument();
    // No control is named by the expression id the row does not show.
    expect(
      within(list).queryByRole('button', { name: /plate_t|r1\b/ })
    ).toBeNull();
    // The value is still set by its id.
    fireEvent.click(
      within(list).getByRole('button', { name: 'Increase Plate t' })
    );
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('plate_t', '5')
    );
  });

  it('types a value on the keypad and applies it', async () => {
    const props = tweakProps();
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const keypad = await screen.findByRole('dialog', { name: /value$/ });
    // Docked at the sheet's foot, so the list over it shortens and the row
    // being edited stays in sight, marked (the iPhone and iPad reviews).
    expect(
      keypad.closest('.compact-sheet > .compact-sheet-foot')
    ).not.toBeNull();
    const row = document.querySelector('[data-edited-row]');
    expect(row).toContainElement(
      screen.getByRole('button', { name: 'Edit Width' })
    );
    const field = within(keypad).getByRole('textbox');
    fireEvent.change(field, { target: { value: '32' } });
    expect(props.onPreviewParameter).toHaveBeenLastCalledWith('width', '32');
    fireEvent.click(within(keypad).getByRole('button', { name: /^Apply/ }));
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('width', '32')
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /value$/ })).toBeNull()
    );
  });

  it('asks for the model above the sheet again once the keypad raises it', async () => {
    // The value previews on the model as it is typed; the keypad's sheet
    // rose over it and nothing asked for it back.
    const onStageCovered = vi.fn<RequestClearStage>(() => () => {});
    let height = 300;
    const watching = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe() {
          watching.add(this.run);
        }
        unobserve() {}
        disconnect() {
          watching.delete(this.run);
        }
      }
    );
    const box = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, 0, 390, height));
    try {
      render(
        shell(
          'tweak',
          <CompactModeTray mode="tweak" {...tweakProps()} />,
          onStageCovered
        )
      );
      fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
      await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Edit Width' })
      );
      await screen.findByRole('dialog', { name: /value$/ });
      height = 420;
      act(() => {
        for (const run of [...watching]) run();
      });
      await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(2));
      expect(onStageCovered.mock.lastCall![0]?.giveBack).toBeFalsy();
    } finally {
      box.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('says what stands under a refused keypad value', async () => {
    const props = tweakProps({
      onSetParameter: vi.fn(
        async () =>
          'Feature "Mount hole cut": Subtract refused: "Hole" could not be subtracted from "Plate" exactly.\nkernel: failed'
      )
    });
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Increase Width' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '“Mount hole cut” cannot be cut at this value. Still 20 mm.'
    );
  });

  it('cancels a keypad draft left by the sheet’s Close', async () => {
    const props = tweakProps();
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const keypad = await screen.findByRole('dialog', { name: /value$/ });
    fireEvent.change(within(keypad).getByRole('textbox'), {
      target: { value: '32' }
    });
    expect(props.onPreviewParameter).toHaveBeenLastCalledWith('width', '32');
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /value$/ })).toBeNull()
    );
    // The model drops the uncommitted value, and nothing was applied.
    expect(props.onPreviewParameter).toHaveBeenLastCalledWith('width', null);
    expect(props.onSetParameter).not.toHaveBeenCalled();
    // Back to the tray's row.
    await waitFor(() => expect(detent()).toBe('peek'));
  });

  it('cancels a keypad draft when another mode takes the sheet', async () => {
    const props = tweakProps();
    const { rerender } = render(
      shell('tweak', <CompactModeTray mode="tweak" {...props} />)
    );
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const keypad = await screen.findByRole('dialog', { name: /value$/ });
    fireEvent.change(within(keypad).getByRole('textbox'), {
      target: { value: '32' }
    });
    rerender(shell('view', <CompactModeTray mode="view" {...viewProps()} />));
    await waitFor(() =>
      expect(props.onPreviewParameter).toHaveBeenLastCalledWith('width', null)
    );
  });

  it('applies a keypad value without cancelling its own edit', async () => {
    const props = tweakProps();
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const keypad = await screen.findByRole('dialog', { name: /value$/ });
    fireEvent.change(within(keypad).getByRole('textbox'), {
      target: { value: '32' }
    });
    fireEvent.click(within(keypad).getByRole('button', { name: /^Apply/ }));
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('width', '32')
    );
    // Leaving after applying must not reach for the draft the edit took.
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(detent()).toBe('peek'));
    expect(props.onPreviewParameter).not.toHaveBeenCalledWith('width', null);
  });

  it('leaves another field’s apply alone when a stale draft’s keypad closes', async () => {
    // As in App: the model holds one preview, and any preview call, a cancel
    // included, stops the parameter edit still being checked.
    let check = 0;
    const applied: Record<string, string> = {};
    let release: () => void = () => {};
    const props = tweakProps({
      parameters: [
        parameter('width', '20', { quantity: 'length' }),
        parameter('depth', '10', { quantity: 'length' })
      ],
      parameterValues: { width: 20, depth: 10 },
      parameterMinimums: {},
      onPreviewParameter: vi.fn(() => {
        check += 1;
      }),
      onSetParameter: vi.fn((name: string, expression: string) => {
        const request = ++check;
        return new Promise<string | null>((resolve) => {
          release = () => {
            if (check !== request) {
              resolve('The project or parameter changed. Try again.');
              return;
            }
            applied[name] = expression;
            resolve(null);
          };
        });
      })
    });
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    // A Width draft, left open.
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    const widthPad = await screen.findByRole('dialog', {
      name: /^width value$/i
    });
    fireEvent.change(within(widthPad).getByRole('textbox'), {
      target: { value: '32' }
    });
    // Depth, reached by keyboard, takes 22 and applies it.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Depth' }));
    const depthPad = await screen.findByRole('dialog', {
      name: /^depth value$/i
    });
    fireEvent.change(within(depthPad).getByRole('textbox'), {
      target: { value: '22' }
    });
    fireEvent.click(within(depthPad).getByRole('button', { name: /^Apply/ }));
    await waitFor(() =>
      expect(props.onSetParameter).toHaveBeenCalledWith('depth', '22')
    );
    // Closed at once, while Depth is still being checked: Width's keypad
    // leaves, and its replaced draft must not cancel Depth's edit.
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(detent()).toBe('peek'));
    await act(async () => release());
    expect(applied).toEqual({ depth: '22' });
    expect(props.onPreviewParameter).not.toHaveBeenCalledWith('width', null);
    expect(props.onPreviewParameter).not.toHaveBeenCalledWith('depth', null);
  });

  it('cancels only the draft the model shows when two keypads close', async () => {
    const props = tweakProps({
      parameters: [
        parameter('width', '20', { quantity: 'length' }),
        parameter('depth', '10', { quantity: 'length' })
      ],
      parameterValues: { width: 20, depth: 10 },
      parameterMinimums: {}
    });
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Parameters'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Width' }));
    fireEvent.change(
      within(
        await screen.findByRole('dialog', { name: /^width value$/i })
      ).getByRole('textbox'),
      { target: { value: '32' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit Depth' }));
    fireEvent.change(
      within(
        await screen.findByRole('dialog', { name: /^depth value$/i })
      ).getByRole('textbox'),
      { target: { value: '22' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    await waitFor(() => expect(detent()).toBe('peek'));
    // Depth's draft replaced Width's in the model: one cancel, Depth's.
    const cancels = vi
      .mocked(props.onPreviewParameter!)
      .mock.calls.filter(([, expression]) => expression === null);
    expect(cancels).toEqual([['depth', null]]);
    expect(props.onSetParameter).not.toHaveBeenCalled();
  });

  it('switches configurations and exports from their pages', async () => {
    const props = tweakProps();
    render(shell('tweak', <CompactModeTray mode="tweak" {...props} />));
    fireEvent.click(await trayButton('Tweak tools', 'Configuration'));
    const large = await screen.findByRole('button', { name: 'Large' });
    expect(large).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(large);
    expect(props.configuration!.onActivate).toHaveBeenCalledWith('large');
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));

    fireEvent.click(await trayButton('Tweak tools', 'Export'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Export STEP — all bodies' })
    );
    expect(props.onExportStep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /^Export mesh…/ }));
    expect(props.onOpenMeshExport).toHaveBeenCalledTimes(1);
    // Each format says what it is for, as its description.
    expect(
      screen.getByRole('button', { name: 'Export STEP — all bodies' })
    ).toHaveAccessibleDescription('Exact solid, for other CAD');
    expect(
      screen.getByRole('button', { name: /^Export mesh…/ })
    ).toHaveAccessibleDescription('STL or 3MF, for printing');
    // What a refusal said is one tap away, apart from the exports: the log
    // itself is a page in Settings.
    const log = screen.getByRole('button', { name: 'Activity log' });
    expect(log.closest('ul')).toHaveAccessibleName('Activity');
    fireEvent.click(log);
    expect(props.onViewActivityLog).toHaveBeenCalledTimes(1);
    // Make a copy is the header's More page's, for every mode (CompactAppShell).
    expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull();
  });

  it('holds exports back with the reason, and has no Configuration without rows', async () => {
    render(
      shell(
        'tweak',
        <CompactModeTray
          mode="tweak"
          {...tweakProps({
            canExport: false,
            configuration: null,
            exportUnavailableReason: 'Show a body to export it.'
          })}
        />
      )
    );
    const toolbar = await screen.findByRole('toolbar', { name: 'Tweak tools' });
    expect(
      within(toolbar).queryByRole('button', { name: 'Configuration' })
    ).toBeNull();
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Export' }));
    expect(
      await screen.findByRole('button', { name: 'Export STEP — all bodies' })
    ).toBeDisabled();
    expect(screen.getByText('Show a body to export it.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull();
  });
});

describe('parameter steps', () => {
  it('steps by a tenth of the order from ten up, by the order below', () => {
    expect(parameterStep(20)).toBe(1);
    expect(parameterStep(5)).toBe(1);
    expect(parameterStep(150)).toBe(10);
    expect(parameterStep(0.5)).toBe(0.1);
    expect(parameterStep(0)).toBe(1);
    expect(steppedParameter(0.3, 1)).toBe(0.4);
    expect(steppedParameter(20, -1)).toBe(19);
  });
});
