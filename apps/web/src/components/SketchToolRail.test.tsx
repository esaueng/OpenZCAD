import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@openzcad/shared';
import { CONSTRAINT_TOOL_SPECS } from '../lib/sketch/constraints';
import { SKETCH_EDIT_TOOL_SPECS } from '../lib/sketch/edits';
import { SketchRelationsRail, SketchToolRail } from './SketchToolRail';

function renderRail(
  overrides: Partial<ComponentProps<typeof SketchToolRail>> = {}
) {
  const props: ComponentProps<typeof SketchToolRail> = {
    tool: 'circle',
    circleMode: 'center-radius',
    construction: false,
    settings: structuredClone(DEFAULT_APP_SETTINGS.sketching),
    units: 'mm',
    paletteVisible: true,
    canConstrain: true,
    pendingEdit: null,
    constraints: [],
    solveStatus: null,
    solving: false,
    onTool: vi.fn(),
    onCircleMode: vi.fn(),
    onConstruction: vi.fn(),
    onSettings: vi.fn(),
    onEditTool: vi.fn(),
    onEditConstraint: vi.fn(),
    onDeleteConstraint: vi.fn(),
    onSelectConstraintObject: vi.fn(),
    onSolve: vi.fn(),
    onDiagnostics: vi.fn(),
    onExtrude: vi.fn(),
    ...overrides
  };
  return { ...render(<SketchToolRail {...props} />), props };
}

function renderRelations(
  overrides: Partial<ComponentProps<typeof SketchRelationsRail>> = {}
) {
  const props: ComponentProps<typeof SketchRelationsRail> = {
    canConstrain: true,
    pendingConstraint: null,
    selection: null,
    onConstraintTool: vi.fn(),
    onSelectionConstraintTool: vi.fn(),
    ...overrides
  };
  return { ...render(<SketchRelationsRail {...props} />), props };
}

describe('SketchToolRail', () => {
  it('opens and focuses constraint recovery from a warning without guessing a culprit', async () => {
    const user = userEvent.setup();
    renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false
        }
      ],
      solveStatus: {
        label: 'Over-constrained',
        tone: 'warn',
        definedState: 'over-constrained',
        conflictingConstraintIds: []
      }
    });
    expect(
      screen.getByRole('region', { name: 'Constraint feedback' })
    ).toHaveTextContent('Over-constrained');
    await user.click(
      screen.getByRole('button', { name: 'Review constraints' })
    );
    const group = screen.getByRole('group', { name: 'Constraints' });
    expect(group).toHaveFocus();
    expect(group).toHaveTextContent('No single conflict found.');
    expect(
      screen.getByText('Horizontal · Line 1').closest('li')
    ).not.toHaveAttribute('data-conflicted');
  });

  it('reveals the exact referenced entities and keeps edit and deletion separate', async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderRail({
      paletteOpen: true,
      selectedObjectId: 'ent_1',
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Distance · Line 1 ↔ Line 2',
          editable: true,
          conflicted: true,
          targets: [
            { objectId: 'ent_1', label: 'Line 1' },
            { objectId: 'ent_2', label: 'Line 2' }
          ]
        }
      ],
      solveStatus: { label: 'Constraints conflict', tone: 'warn' }
    });
    const show = screen.getByRole('button', {
      name: 'Show geometry for constraint: Distance · Line 1 ↔ Line 2'
    });
    show.focus();
    await user.keyboard('{Enter}');
    expect(show).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('button', { name: 'Select geometry: Line 1' })
    ).toHaveAttribute('aria-pressed', 'true');
    await user.click(
      screen.getByRole('button', { name: 'Select geometry: Line 2' })
    );
    expect(props.onSelectConstraintObject).toHaveBeenCalledWith(
      'scon_1',
      'ent_2'
    );
    expect(props.onEditConstraint).not.toHaveBeenCalled();
    expect(props.onDeleteConstraint).not.toHaveBeenCalled();
    rerender(<SketchToolRail {...props} solving />);
    expect(
      screen.getByRole('button', { name: 'Select geometry: Line 2' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', {
        name: 'Delete constraint: Distance · Line 1 ↔ Line 2'
      })
    ).toBeDisabled();
    rerender(<SketchToolRail {...props} constraints={[]} solveStatus={null} />);
    expect(
      screen.queryByRole('button', { name: 'Select geometry: Line 2' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Constraint feedback' })
    ).not.toBeInTheDocument();
  });

  it('keeps a constraint’s shown geometry when the palette closes and opens', async () => {
    const user = userEvent.setup();
    const name = 'Show geometry for constraint: Horizontal · Line 1';
    const { props, rerender } = renderRail({
      paletteOpen: true,
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false,
          targets: [{ objectId: 'ent_1', label: 'Line 1' }]
        }
      ]
    });
    await user.click(screen.getByRole('button', { name }));
    expect(screen.getByRole('button', { name })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    rerender(<SketchToolRail {...props} paletteOpen={false} />);
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    rerender(<SketchToolRail {...props} paletteOpen />);
    expect(screen.getByRole('button', { name })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(
      screen.getByRole('button', { name: 'Select geometry: Line 1' })
    ).toBeVisible();
  });

  it('explains unavailable geometry instead of offering a stale target', async () => {
    const user = userEvent.setup();
    renderRail({
      paletteOpen: true,
      constraints: [
        {
          constraintId: 'scon_gone',
          label: 'Radius · Deleted circle',
          editable: true,
          targets: []
        }
      ]
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Show geometry for constraint: Radius · Deleted circle'
      })
    );
    expect(
      screen.getByText('The referenced geometry is no longer available.')
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /^Select geometry:/ })
    ).not.toBeInTheDocument();
  });

  it('preserves extrusion readiness and solving guards with tooltips', async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderRail({ canExtrude: false });
    const extrude = screen.getByRole('button', { name: /Extrude/ });
    expect(extrude).toBeDisabled();
    await user.click(extrude);
    expect(props.onExtrude).not.toHaveBeenCalled();
    rerender(<SketchToolRail {...props} canExtrude solving />);
    expect(extrude).toBeDisabled();
    rerender(<SketchToolRail {...props} canExtrude solving={false} />);
    expect(extrude).toBeEnabled();
    expect(extrude).not.toHaveAttribute('title');
    await user.click(extrude);
    expect(props.onExtrude).toHaveBeenCalledOnce();
  });

  it('shows the circle types as a strip beside the rail while the tool is live', async () => {
    const user = userEvent.setup();
    const onCircleMode = vi.fn();
    const { props, rerender } = renderRail({ onCircleMode });

    // The tool's own glyph and name are the live type.
    expect(
      screen.getByRole('button', { name: 'Circle: Center circle' })
    ).toHaveAttribute('aria-pressed', 'true');
    const strip = screen.getByRole('radiogroup', { name: 'Circle type' });
    // Its help opens beside the column, as the rail's own does: above, it
    // covered the type before.
    expect(strip.closest('[data-tooltip-rail]')).not.toBeNull();
    expect(within(strip).getByRole('radio', { name: 'Center' })).toBeChecked();
    expect(
      within(strip).getByRole('radio', { name: '3 points' })
    ).not.toBeChecked();

    await user.click(within(strip).getByRole('radio', { name: '3 points' }));
    expect(onCircleMode).toHaveBeenLastCalledWith('three-point');
    rerender(<SketchToolRail {...props} circleMode="three-point" />);
    expect(
      screen.getByRole('button', { name: 'Circle: Three-point circle' })
    ).toBeInTheDocument();
    expect(
      within(strip).getByRole('radio', { name: '3 points' })
    ).toBeChecked();

    // The chip on the strip's end steps to the next type, wrapping round.
    await user.click(screen.getByRole('button', { name: 'Next circle type' }));
    expect(onCircleMode).toHaveBeenLastCalledWith('center-radius');

    // The strip belongs to the circle tool and leaves with it.
    rerender(<SketchToolRail {...props} tool="line" />);
    expect(
      screen.queryByRole('radiogroup', { name: 'Circle type' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Circle: Center circle' })
    ).toHaveAttribute('aria-pressed', 'false');
  });

  it('shares one curve slot between the ellipse and spline tools (I01)', async () => {
    const user = userEvent.setup();
    const onCurveMode = vi.fn();
    const { props, rerender } = renderRail({ tool: 'line', onCurveMode });
    // Idle, the slot shows the ellipse and opens no strip.
    const slot = screen.getByRole('button', { name: 'Curve: Ellipse' });
    expect(slot).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.queryByRole('radiogroup', { name: 'Curve type' })
    ).not.toBeInTheDocument();
    await user.click(slot);
    expect(onCurveMode).toHaveBeenLastCalledWith('ellipse');

    rerender(
      <SketchToolRail {...props} tool="spline" curveMode="control-spline" />
    );
    expect(
      screen.getByRole('button', { name: 'Curve: Control-point spline' })
    ).toHaveAttribute('aria-pressed', 'true');
    const strip = screen.getByRole('radiogroup', { name: 'Curve type' });
    expect(within(strip).getByRole('radio', { name: 'Control' })).toBeChecked();
    await user.click(within(strip).getByRole('radio', { name: 'Arc' }));
    expect(onCurveMode).toHaveBeenLastCalledWith('elliptical-arc');
    // The chip steps to the tool's other type.
    await user.click(screen.getByRole('button', { name: 'Next curve type' }));
    expect(onCurveMode).toHaveBeenLastCalledWith('fit-spline');
  });

  it('shows the rectangle types and the polygon as one shape strip, with the polygon’s sides', async () => {
    const user = userEvent.setup();
    const onRectangleMode = vi.fn();
    const onPolygonSides = vi.fn();
    const onTool = vi.fn();
    const { props, rerender } = renderRail({
      tool: 'rectangle',
      onRectangleMode,
      onPolygonSides,
      onTool
    });
    expect(screen.getByRole('button', { name: 'Rectangle' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const strip = screen.getByRole('radiogroup', { name: 'Shape type' });
    expect(
      within(strip)
        .getAllByRole('radio')
        .map((radio) => radio.textContent)
    ).toEqual(['Corner', 'Center', '3 points', 'Polygon', 'Slot', 'Point']);
    expect(within(strip).getByRole('radio', { name: 'Corner' })).toBeChecked();
    // I01: the slot and the point are their own tools sharing the slot too.
    await user.click(within(strip).getByRole('radio', { name: 'Slot' }));
    expect(onTool).toHaveBeenLastCalledWith('slot');
    await user.click(within(strip).getByRole('radio', { name: 'Point' }));
    expect(onTool).toHaveBeenLastCalledWith('point');

    await user.click(within(strip).getByRole('radio', { name: '3 points' }));
    expect(onRectangleMode).toHaveBeenLastCalledWith('three-point');
    await user.click(
      screen.getByRole('button', { name: 'Next rectangle type' })
    );
    expect(onRectangleMode).toHaveBeenLastCalledWith('center');
    // The polygon is its own tool sharing the slot.
    await user.click(within(strip).getByRole('radio', { name: 'Polygon' }));
    expect(onTool).toHaveBeenLastCalledWith('polygon');

    rerender(<SketchToolRail {...props} tool="polygon" polygonSides={6} />);
    expect(screen.getByRole('button', { name: 'Polygon' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(strip).getByRole('radio', { name: 'Polygon' })).toBeChecked();
    const sides = screen.getByRole('spinbutton', { name: 'Polygon sides' });
    expect(sides).toHaveValue('6');
    await user.clear(sides);
    await user.type(sides, '2');
    // A count the document refuses is never committed, and says so: it
    // used to go back to 6 on blur without a word (F019).
    expect(onPolygonSides).not.toHaveBeenCalled();
    expect(sides).toHaveAttribute('aria-invalid', 'true');
    expect(sides).toHaveAccessibleDescription(
      'A polygon takes 3 to 64 sides · drawing with 6'
    );
    sides.blur();
    expect(sides).toHaveValue('2');
    expect(sides).toHaveAttribute('aria-invalid', 'true');
    await user.type(sides, '4');
    expect(onPolygonSides).toHaveBeenLastCalledWith(24);
    expect(sides).not.toHaveAttribute('aria-invalid');
    await user.clear(sides);
    await user.type(sides, '65');
    expect(onPolygonSides).toHaveBeenLastCalledWith(6);

    // The strip leaves with the shape tools.
    rerender(<SketchToolRail {...props} tool="line" />);
    expect(
      screen.queryByRole('radiogroup', { name: 'Shape type' })
    ).not.toBeInTheDocument();
  });

  it('keeps geometry and grid snapping independent', async () => {
    const user = userEvent.setup();
    const onSettings = vi.fn();
    renderRail({ onSettings });
    // The settings open beside the rail, closed to begin with.
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));

    // Grid snapping starts on, so the first click turns it off and leaves
    // geometry snapping alone.
    await user.click(screen.getByLabelText('Snap to grid'));
    expect(onSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ snapEnabled: false, geometrySnapEnabled: true })
    );

    // The rail is uncontrolled here, so the second toggle patches the
    // original settings: geometry off, grid still at its default.
    await user.click(screen.getByLabelText('Geometry snaps'));
    expect(onSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapEnabled: true,
        geometrySnapEnabled: false
      })
    );
  });

  it('takes a snap spacing typed over the old one, keystroke by keystroke', async () => {
    const user = userEvent.setup();
    const commits: number[] = [];
    // The palette as App drives it: every committed patch comes back in.
    function Controlled() {
      const [settings, setSettings] = useState<AppSettings['sketching']>({
        ...structuredClone(DEFAULT_APP_SETTINGS.sketching),
        linearSnap: 1
      });
      return (
        <SketchToolRail
          tool="line"
          circleMode="center-radius"
          construction={false}
          settings={settings}
          units="mm"
          paletteVisible
          canConstrain
          pendingEdit={null}
          constraints={[]}
          solveStatus={null}
          solving={false}
          onTool={vi.fn()}
          onCircleMode={vi.fn()}
          onConstruction={vi.fn()}
          onSettings={(next) => {
            commits.push(next.linearSnap);
            setSettings(next);
          }}
          onEditTool={vi.fn()}
          onEditConstraint={vi.fn()}
          onDeleteConstraint={vi.fn()}
          onSelectConstraintObject={vi.fn()}
          onSolve={vi.fn()}
          onDiagnostics={vi.fn()}
          onExtrude={vi.fn()}
        />
      );
    }
    render(<Controlled />);
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));
    const field = screen.getByLabelText('Sketch snap spacing');
    expect(field).toHaveValue('1');

    // Emptied while focused, the field stays empty and nothing is committed:
    // the old value used to be written straight back over the deletion.
    await user.clear(field);
    expect(field).toHaveDisplayValue('');
    expect(commits).toEqual([]);

    // "0.5" typed in: the "0" on the way there is out of range and is not
    // committed, and it is not replaced by the old 1 either (which made the
    // finished entry read 1.5).
    await user.type(field, '0.5');
    expect(field).toHaveValue('0.5');
    expect(commits.at(-1)).toBe(0.5);
    expect(commits).not.toContain(0);

    // An out-of-range entry stays a draft. Leaving the field says why it is
    // not the spacing, which is the last one entered; Escape shows it again.
    await user.keyboard('{Enter}');
    await user.clear(field);
    await user.type(field, '0');
    expect(commits.at(-1)).toBe(0.5);
    await user.tab();
    expect(field).toHaveValue('0');
    expect(field).toHaveAccessibleDescription('Enter 0.001 to 10000.');
    expect(commits.at(-1)).toBe(0.5);
    await user.click(field);
    await user.keyboard('{Escape}');
    expect(field).toHaveValue('0.5');
  });

  it('lights only the armed modify tool, not Select under it', () => {
    for (const kind of [
      'fillet',
      'chamfer',
      'offset',
      'trim',
      'mirror',
      'linear-pattern',
      'circular-pattern'
    ] as const) {
      const { unmount } = renderRail({
        // Arming a modify tool parks the machine on Select for its picks.
        tool: 'select',
        pendingEdit: { kind, picks: [] }
      });
      const rail = screen.getByRole('toolbar', { name: 'Sketch tools' });
      // A tool's own settings strip (Offset's join and Chain) is not a tool.
      const tools = (selector: string) =>
        Array.from(rail.querySelectorAll(selector)).filter(
          (button) => !button.closest('[data-rail-flyout]')
        );
      const lit = tools('button[aria-pressed="true"]').map((button) =>
        button.getAttribute('aria-label')
      );
      const label = SKETCH_EDIT_TOOL_SPECS.find(
        (spec) => spec.kind === kind
      )!.label;
      // A folded tool lights the fold's toggle while the list is closed.
      const folded = kind !== 'fillet' && kind !== 'chamfer';
      expect(lit).toEqual(folded ? [] : [label]);
      const active = tools('button.active');
      expect(active).toHaveLength(1);
      expect(active[0]!.getAttribute('aria-label')).toBe(
        folded ? 'More modify tools' : label
      );
      unmount();
    }
    // Without one, Select reads as the live tool again.
    renderRail({ tool: 'select', pendingEdit: null });
    expect(screen.getByRole('button', { name: 'Select' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('steps the circle type with the arrow keys, one tab stop for the strip', async () => {
    const user = userEvent.setup();
    const onCircleMode = vi.fn();
    const { props, rerender } = renderRail({ onCircleMode });
    const strip = screen.getByRole('radiogroup', { name: 'Circle type' });
    const radios = within(strip).getAllByRole('radio');
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);

    radios[0]!.focus();
    await user.keyboard('{ArrowRight}');
    expect(onCircleMode).toHaveBeenLastCalledWith('two-point-diameter');
    expect(radios[1]).toHaveFocus();
    rerender(<SketchToolRail {...props} circleMode="two-point-diameter" />);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);

    // Back past the first wraps round to the last.
    radios[0]!.focus();
    await user.keyboard('{ArrowUp}');
    expect(onCircleMode).toHaveBeenLastCalledWith('three-point');
    expect(radios[2]).toHaveFocus();
  });

  it('names the Extrude key, which works inside a sketch too', async () => {
    const user = userEvent.setup();
    renderRail();
    await user.hover(screen.getByRole('button', { name: 'Extrude' }));
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.querySelector('kbd')).toHaveTextContent(/^E$/);
  });

  it('keeps the relations off the card: they have their own rail', () => {
    renderRail();
    expect(
      screen.queryByRole('button', { name: 'Parallel' })
    ).not.toBeInTheDocument();
  });

  it('disables solving until the sketch node exists', () => {
    renderRail({ canConstrain: false });
    expect(screen.getByRole('button', { name: 'Solve' })).toBeDisabled();
  });

  it('solves on demand and shows the status pill', async () => {
    const user = userEvent.setup();
    const onSolve = vi.fn();
    renderRail({
      onSolve,
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line',
          editable: false
        }
      ],
      solveStatus: { label: '2 DOF remaining', tone: 'info' }
    });

    expect(screen.getByRole('status')).toHaveTextContent('2 DOF remaining');
    await user.click(screen.getByRole('button', { name: 'Solve' }));
    expect(onSolve).toHaveBeenCalledOnce();
  });

  it('lists constraints in the palette with per-row delete', async () => {
    const user = userEvent.setup();
    const onDeleteConstraint = vi.fn();
    renderRail({
      onDeleteConstraint,
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false
        },
        {
          constraintId: 'scon_2',
          label: 'Parallel · Line 1 ∥ Line 2',
          editable: false
        }
      ]
    });
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));

    await user.click(
      screen.getByRole('button', {
        name: 'Delete constraint: Parallel · Line 1 ∥ Line 2'
      })
    );
    expect(onDeleteConstraint).toHaveBeenCalledWith('scon_2');
  });

  it('reopens a driving dimension from the constraint list', async () => {
    const user = userEvent.setup();
    const onEditConstraint =
      vi.fn<(constraintId: string, anchor: { x: number; y: number }) => void>();
    renderRail({
      onEditConstraint,
      constraints: [
        {
          constraintId: 'scon_angle',
          label: 'Angle 45° · Line 1 ∠ Line 2',
          editable: true
        }
      ]
    });
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));

    await user.click(
      screen.getByRole('button', {
        name: 'Edit constraint: Angle 45° · Line 1 ∠ Line 2'
      })
    );
    expect(onEditConstraint).toHaveBeenCalledOnce();
    const [constraintId, anchor] = onEditConstraint.mock.calls[0]!;
    expect(constraintId).toBe('scon_angle');
    expect(Number.isFinite(anchor.x)).toBe(true);
    expect(Number.isFinite(anchor.y)).toBe(true);
  });

  it('is one icon column with the palette closed beside it', async () => {
    const user = userEvent.setup();
    const { container } = renderRail({ sketchName: 'Boss profile' });
    const rail = screen.getByRole('toolbar', { name: 'Sketch tools' });
    expect(rail.querySelector('.sketch-rail-group.draw')).not.toBeNull();
    expect(rail.querySelector('.sketch-rail-group.modify')).not.toBeNull();
    // Every tool is still there, by name; the rail draws icons alone and
    // the names ride the tooltips.
    const line = screen.getByRole('button', { name: /^Line/ });
    expect(line).toHaveTextContent('');
    expect(line.querySelector('svg')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Circle: Center circle' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Solve' })).toBeInTheDocument();
    // No group headings, no words: dividers separate the groups.
    expect(rail.querySelector('.sketch-rail-group-label')).toBeNull();
    expect(rail.querySelectorAll('.sketch-rail-divider')).toHaveLength(3);
    // Finish belongs to the column's foot, not the rail.
    expect(
      screen.queryByRole('button', { name: 'Finish sketch' })
    ).not.toBeInTheDocument();
    // The palette starts closed and opens beside the rail, headed by the
    // sketch's name, with the settings inside.
    expect(container.querySelector('.sketch-palette')).toBeNull();
    expect(screen.queryByLabelText('Snap to grid')).not.toBeInTheDocument();
    const palette = screen.getByRole('button', { name: 'Sketch palette' });
    expect(palette).toHaveAttribute('aria-expanded', 'false');
    await user.click(palette);
    expect(
      container.querySelector('.sketch-flyouts .sketch-palette')
    ).not.toBeNull();
    // The button names the palette it opened (#2630).
    expect(palette).toHaveAttribute(
      'aria-controls',
      container.querySelector('.sketch-palette')?.id
    );
    expect(screen.getByLabelText('Snap to grid')).toBeInTheDocument();
    expect(container.querySelector('.sketch-palette-header')).toHaveTextContent(
      'Boss profile'
    );
    await user.click(palette);
    expect(container.querySelector('.sketch-palette')).toBeNull();
  });

  it('ends its flyouts above the model panel a phone’s lane shows', async () => {
    // The panel stands over their foot: a reference's Delete at the end of
    // the palette could not be scrolled out from under it.
    const watching: (() => void)[] = [];
    const resized = () => watching.forEach((callback) => callback());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          watching.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    const at = (left: number, top: number, right: number, bottom: number) =>
      new DOMRect(left, top, right - left, bottom - top);
    const stage = document.createElement('div');
    stage.className = 'viewer-area';
    stage.innerHTML =
      '<div class="column"></div><div class="stage-right"></div>';
    document.body.append(stage);
    try {
      const { container } = render(
        <SketchToolRail
          {...renderRail().props}
          paletteOpen
          onTogglePalette={vi.fn()}
        />,
        { container: stage.querySelector<HTMLElement>('.column')! }
      );
      const flyouts = container.querySelector<HTMLElement>('.sketch-flyouts')!;
      vi.spyOn(flyouts, 'getBoundingClientRect').mockReturnValue(
        at(60, 158, 330, 680)
      );
      const room = () => flyouts.style.getPropertyValue('--sketch-flyout-room');
      expect(room()).toBe('');

      const panel = document.createElement('div');
      panel.className = 'panel-lane-float';
      const drawn = vi
        .spyOn(panel, 'getBoundingClientRect')
        .mockReturnValue(at(60, 623, 330, 752));
      stage.querySelector('.stage-right')!.append(panel);
      resized();
      expect(room()).toBe('465px');
      // Beside them, as in a wider window, or gone: they keep their height.
      drawn.mockReturnValue(at(400, 623, 700, 752));
      resized();
      expect(room()).toBe('');
      drawn.mockReturnValue(at(60, 500, 330, 752));
      resized();
      expect(room()).toBe('342px');
      // A status's second line moves the lane up at the size it had.
      drawn.mockReturnValue(at(60, 484, 330, 736));
      stage.style.setProperty('--workspace-status-live-h', '44px');
      await waitFor(() => expect(room()).toBe('326px'));
      panel.remove();
      resized();
      expect(room()).toBe('');
    } finally {
      vi.unstubAllGlobals();
      stage.remove();
    }
  });

  it('shows the solve status as the Solve button’s tone', () => {
    renderRail({
      constraints: [
        { constraintId: 'scon_1', label: 'Horizontal · Line', editable: false }
      ],
      solveStatus: { label: 'Fully constrained', tone: 'ok' }
    });
    expect(screen.getByRole('button', { name: 'Solve' })).toHaveAttribute(
      'data-tone',
      'ok'
    );
    expect(screen.getByRole('status')).toHaveTextContent('Fully constrained');
  });

  it('keeps the sketch state in view as a DOF chip with a colour legend (I38)', async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false
        }
      ],
      solveStatus: {
        label: '3 DOF remaining',
        tone: 'info',
        definedState: 'under-defined'
      }
    });
    const chip = screen.getByRole('button', { name: /^Sketch state:/ });
    expect(chip).toHaveTextContent('3 DOF');
    expect(chip).toHaveAttribute('data-state', 'free');
    expect(chip.getAttribute('aria-label')).toMatch(
      /green is fully constrained/
    );
    rerender(
      <SketchToolRail
        {...props}
        solveStatus={{
          label: 'Fully constrained',
          tone: 'ok',
          definedState: 'fully-defined'
        }}
      />
    );
    expect(chip).toHaveTextContent('0 DOF');
    expect(chip).toHaveAttribute('data-state', 'defined');
    // The chip opens the constraint list it summarises.
    await user.click(chip);
    expect(
      screen.getByRole('group', { name: 'Constraints' })
    ).toBeInTheDocument();
  });

  it('folds a tool’s type strip on the first canvas press, and the tool brings it back (I37)', async () => {
    const user = userEvent.setup();
    const host = document.createElement('div');
    host.className = 'viewer-host';
    const canvas = document.createElement('canvas');
    host.append(canvas);
    document.body.append(host);
    try {
      renderRail({ tool: 'circle' });
      expect(
        screen.getByRole('radiogroup', { name: 'Circle type' })
      ).toBeInTheDocument();
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      await screen.findByRole('button', { name: /^Circle:/ });
      expect(
        screen.queryByRole('radiogroup', { name: 'Circle type' })
      ).toBeNull();
      await user.click(screen.getByRole('button', { name: /^Circle:/ }));
      expect(
        screen.getByRole('radiogroup', { name: 'Circle type' })
      ).toBeInTheDocument();
    } finally {
      host.remove();
    }
  });

  it('arms and disarms a modify tool, and disables the group until there is geometry', async () => {
    const user = userEvent.setup();
    const onEditTool = vi.fn();
    const { props, rerender } = renderRail({ onEditTool, canConstrain: false });
    const fillet = screen.getByRole('button', { name: /^Fillet$/ });
    expect(fillet).toBeDisabled();

    rerender(<SketchToolRail {...props} canConstrain />);
    await user.click(screen.getByRole('button', { name: /^Fillet$/ }));
    // The hint travels with the tool so App does not have to look it up.
    expect(onEditTool).toHaveBeenCalledWith(
      'fillet',
      'Click two lines that meet, then enter the radius.'
    );

    rerender(
      <SketchToolRail
        {...props}
        canConstrain
        pendingEdit={{ kind: 'fillet', picks: [] }}
      />
    );
    const armed = screen.getByRole('button', { name: /^Fillet$/ });
    expect(armed).toHaveAttribute('aria-pressed', 'true');
    await user.click(armed);
    expect(onEditTool).toHaveBeenLastCalledWith(null);

    expect(screen.getByRole('button', { name: /^Chamfer$/ })).toBeEnabled();
  });

  it('folds offset, trim, extend, mirror and the patterns into one rail slot', async () => {
    const user = userEvent.setup();
    const onEditTool = vi.fn();
    renderRail({ onEditTool, canConstrain: true });
    const rail = screen.getByRole('toolbar', { name: 'Sketch tools' });
    expect(within(rail).queryByRole('button', { name: 'Trim' })).toBeNull();
    const toggle = within(rail).getByRole('button', {
      name: 'More modify tools'
    });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const group = screen.getByRole('group', {
      name: 'More modify tools'
    });
    expect(rail).not.toContainElement(group);
    expect(within(group).getByRole('button', { name: 'Offset' })).toHaveFocus();
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      'Offset',
      'Trim',
      'Extend',
      'Mirror',
      'Linear pattern',
      'Circular pattern'
    ]);
    await user.click(within(group).getByRole('button', { name: 'Mirror' }));
    expect(onEditTool).toHaveBeenLastCalledWith(
      'mirror',
      'Click a line, arc or circle, then the line to mirror it about.'
    );
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Escape closes the list from inside without reaching the canvas.
    await user.click(toggle);
    within(screen.getByRole('group', { name: 'More modify tools' }))
      .getByRole('button', { name: 'Mirror' })
      .focus();
    await user.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Construction' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps Tab traversal beside the rail trigger across the portal', async () => {
    const user = userEvent.setup();
    renderRail({ canConstrain: true });
    const toggle = screen.getByRole('button', { name: 'More modify tools' });
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Offset' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Trim' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Offset' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{Enter}');
    for (let i = 0; i < 5; i++) await user.tab();
    expect(
      screen.getByRole('button', { name: 'Circular pattern' })
    ).toHaveFocus();
    await user.tab();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'Construction' })).toHaveFocus();
  });

  it("rides Offset's corner join and Chain beside its slot while it is armed", async () => {
    const user = userEvent.setup();
    const onModifyOptions = vi.fn();
    const { props, rerender } = renderRail({
      canConstrain: true,
      pendingEdit: { kind: 'offset', picks: [] },
      onModifyOptions
    });
    const strip = screen.getByRole('group', { name: 'Offset options' });
    const joins = within(strip).getByRole('radiogroup', {
      name: 'Offset corners'
    });
    // Miter and a chain are the default.
    expect(
      within(joins)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('aria-checked'))
    ).toEqual(['true', 'false']);
    await user.click(within(joins).getByRole('radio', { name: 'Round' }));
    expect(onModifyOptions).toHaveBeenLastCalledWith({
      join: 'round',
      chain: true
    });
    rerender(
      <SketchToolRail
        {...props}
        modifyOptions={{ join: 'round', chain: true }}
      />
    );
    const chain = within(strip).getByRole('button', { name: 'Chain' });
    expect(chain).toHaveAttribute('aria-pressed', 'true');
    await user.click(chain);
    expect(onModifyOptions).toHaveBeenLastCalledWith({
      join: 'round',
      chain: false
    });
    // The strip leaves with the tool.
    rerender(<SketchToolRail {...props} pendingEdit={null} />);
    expect(screen.queryByRole('group', { name: 'Offset options' })).toBeNull();
  });

  it('brings a folded pattern setting back without disarming the tool', async () => {
    const user = userEvent.setup();
    const onEditTool = vi.fn();
    renderRail({
      canConstrain: true,
      pendingEdit: { kind: 'linear-pattern', picks: ['ent_source'] },
      onEditTool
    });
    expect(
      screen.getByRole('radiogroup', { name: 'Pattern spacing' })
    ).toBeVisible();
    // The source pick on the canvas folds the strip away.
    const host = document.createElement('div');
    host.className = 'viewer-host';
    const canvas = document.createElement('canvas');
    host.append(canvas);
    document.body.append(host);
    fireEvent.pointerDown(canvas);
    expect(
      screen.queryByRole('radiogroup', { name: 'Pattern spacing' })
    ).toBeNull();
    // Choosing the armed tool again re-opens it, and keeps the tool armed.
    await user.click(screen.getByRole('button', { name: 'More modify tools' }));
    await user.click(screen.getByRole('button', { name: 'Linear pattern' }));
    expect(
      screen.getByRole('radiogroup', { name: 'Pattern spacing' })
    ).toBeVisible();
    expect(onEditTool).not.toHaveBeenCalled();
    host.remove();
  });

  it("rides each pattern's setting beside its slot while it is armed", async () => {
    const user = userEvent.setup();
    const onModifyOptions = vi.fn();
    const { props, rerender } = renderRail({
      canConstrain: true,
      pendingEdit: { kind: 'linear-pattern', picks: [] },
      onModifyOptions
    });
    const spacing = screen.getByRole('radiogroup', { name: 'Pattern spacing' });
    // A step spacing is the default.
    expect(
      within(spacing)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('aria-checked'))
    ).toEqual(['true', 'false']);
    await user.click(within(spacing).getByRole('radio', { name: 'Extent' }));
    expect(onModifyOptions).toHaveBeenLastCalledWith({
      join: 'miter',
      chain: true,
      patternSpacing: 'extent'
    });
    rerender(
      <SketchToolRail
        {...props}
        pendingEdit={{ kind: 'circular-pattern', picks: [] }}
        modifyOptions={{
          join: 'round',
          chain: false,
          patternSpacing: 'extent'
        }}
      />
    );
    expect(
      screen.queryByRole('radiogroup', { name: 'Pattern spacing' })
    ).toBeNull();
    const orientation = screen.getByRole('radiogroup', {
      name: 'Pattern orientation'
    });
    const rotate = within(orientation).getByRole('radio', { name: 'Rotate' });
    expect(rotate).toHaveAttribute('aria-checked', 'true');
    // Arrow keys move the choice, as in every rail radio group.
    rotate.focus();
    await user.keyboard('{ArrowRight}');
    expect(onModifyOptions).toHaveBeenLastCalledWith({
      join: 'round',
      chain: false,
      patternSpacing: 'extent',
      patternOrientation: 'uniform'
    });
    rerender(<SketchToolRail {...props} pendingEdit={null} />);
    expect(
      screen.queryByRole('radiogroup', { name: 'Pattern orientation' })
    ).toBeNull();
  });

  it('marks solver-named constraints as actionable conflicts', async () => {
    const user = userEvent.setup();
    renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Distance · Line 1',
          editable: true,
          conflicted: true
        },
        { constraintId: 'scon_2', label: 'Vertical · Line 2', editable: false }
      ]
    });
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));
    const conflictingRow = screen
      .getByRole('button', { name: 'Edit constraint: Distance · Line 1' })
      .closest('li');
    expect(conflictingRow).toHaveAttribute('data-conflicted', 'true');
    expect(conflictingRow).toHaveAttribute(
      'aria-label',
      'Distance · Line 1 · solver residual; edit or delete this constraint'
    );
    expect(
      screen.getByRole('button', { name: 'Edit constraint: Distance · Line 1' })
    ).toHaveAttribute('data-conflicted', 'true');
    expect(
      screen.getByText('Vertical · Line 2').closest('li')
    ).not.toHaveAttribute('data-conflicted');
  });

  it('marks every row defined exactly when the pill says Fully constrained', async () => {
    const user = userEvent.setup();
    renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false,
          defined: true
        },
        {
          constraintId: 'scon_2',
          label: 'Distance 10 · Line 1 ↔ Line 2',
          editable: true,
          defined: true
        }
      ],
      solveStatus: {
        label: 'Fully constrained',
        tone: 'ok',
        definedState: 'fully-defined',
        definedObjectIds: ['ent_1', 'ent_2'],
        conflictingConstraintIds: []
      }
    });
    // The pill text stays the authoritative signal; the rows only repeat it
    // in words as well as colour.
    expect(screen.getByRole('status')).toHaveTextContent('Fully constrained');
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));
    for (const label of [
      'Horizontal · Line 1',
      'Distance 10 · Line 1 ↔ Line 2'
    ]) {
      const row = screen.getByText(label).closest('li');
      expect(row).toHaveAttribute('data-defined', 'true');
      expect(row).toHaveAttribute('aria-label', `${label} · fully defined`);
      expect(row).not.toHaveAttribute('data-conflicted');
    }
  });

  it('leaves rows unmarked while the sketch still has freedom', async () => {
    const user = userEvent.setup();
    renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 1',
          editable: false
        }
      ],
      solveStatus: {
        label: '2 DOF remaining',
        tone: 'info',
        definedState: 'under-defined',
        definedObjectIds: [],
        conflictingConstraintIds: []
      }
    });
    expect(screen.getByRole('status')).toHaveTextContent('2 DOF remaining');
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));
    const row = screen.getByText('Horizontal · Line 1').closest('li');
    expect(row).not.toHaveAttribute('data-defined');
    expect(row).toHaveAttribute('aria-label', 'Horizontal · Line 1');
  });

  it('lists the geometry that can still move, and selects it (S03)', async () => {
    const user = userEvent.setup();
    const onSelectFreeEntity = vi.fn();
    const { props, rerender } = renderRail({
      constraints: [
        {
          constraintId: 'scon_1',
          label: 'Horizontal · Line 2',
          editable: false,
          defined: true
        }
      ],
      solveStatus: {
        label: '3 DOF remaining',
        tone: 'info',
        definedState: 'under-defined',
        freeEntities: [
          { objectId: 'line_1', label: 'Line 1', freedom: 2 },
          { objectId: 'circle_1', label: 'Circle 1', freedom: 1 }
        ]
      },
      onSelectFreeEntity
    });
    await user.click(screen.getByRole('button', { name: /Sketch palette/ }));
    expect(
      screen.getByText(
        '2 entities can still move; green geometry is fully constrained.'
      )
    ).toBeVisible();
    const free = screen.getByRole('group', {
      name: 'Geometry that can still move'
    });
    expect(
      within(free)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Line 1 · 2 DOF', 'Circle 1 · 1 DOF']);
    await user.click(
      within(free).getByRole('button', {
        name: 'Select free geometry: Circle 1, 1 freedom'
      })
    );
    expect(onSelectFreeEntity).toHaveBeenCalledWith('circle_1');
    // A relation over fixed geometry reads defined, as the viewport paints it.
    expect(
      screen.getByText('Horizontal · Line 2').closest('li')
    ).toHaveAttribute('data-defined', 'true');
    // Without a reading the explanation stays sketch-wide.
    rerender(
      <SketchToolRail
        {...props}
        solveStatus={{
          label: '3 DOF remaining',
          tone: 'info',
          definedState: 'under-defined'
        }}
      />
    );
    expect(
      screen.getByText('Freedom is reported for the whole sketch only.')
    ).toBeVisible();
    expect(
      screen.queryByRole('group', { name: 'Geometry that can still move' })
    ).toBeNull();
  });
});

describe('SketchRelationsRail', () => {
  it('keeps every relation in spec order, icon-only while nothing is picked', () => {
    const { container } = renderRelations();
    const rail = screen.getByRole('toolbar', { name: 'Relations' });
    const names = Array.from(rail.querySelectorAll('button:not([hidden])')).map(
      (button) => button.getAttribute('aria-label')
    );
    // The point relations fold into one slot, last in the column.
    const points = ['Symmetric', 'Point on curve', 'Lock', 'Disconnect'];
    expect(names).toEqual([
      ...CONSTRAINT_TOOL_SPECS.map(({ label }) => label).filter(
        (label) => !points.includes(label)
      ),
      'Point relations'
    ]);
    for (const name of names) {
      expect(screen.getByRole('button', { name: name! })).toBeEnabled();
    }
    expect(container.querySelector('.sketch-relation-name')).toBeNull();
  });

  it('opens the point relations in a flyout and arms one from it', async () => {
    const user = userEvent.setup();
    const onConstraintTool = vi.fn();
    const { rerender, props } = renderRelations({ onConstraintTool });
    const group = screen.getByRole('button', { name: 'Point relations' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    await user.click(group);
    const flyout = within(
      screen.getByRole('group', { name: 'Point relations' })
    );
    expect(
      flyout.getAllByRole('button').map((b) => b.getAttribute('aria-label'))
    ).toEqual(['Symmetric', 'Point on curve', 'Lock', 'Disconnect']);
    // A rail flyout: the toggle's help, opening on the flyout's side, drops
    // its description instead of covering the first row.
    expect(
      screen.getByRole('group', { name: 'Point relations' })
    ).toHaveAttribute('data-rail-flyout');
    await user.click(flyout.getByRole('button', { name: 'Lock' }));
    expect(onConstraintTool).toHaveBeenLastCalledWith('lock');
    // Arming closes the flyout; the slot reads armed while a point
    // relation collects its picks.
    expect(group).toHaveAttribute('aria-expanded', 'false');
    rerender(
      <SketchRelationsRail
        {...props}
        pendingConstraint={{ kind: 'lock', picks: [] }}
      />
    );
    expect(screen.getByRole('button', { name: 'Point relations' })).toHaveClass(
      'active'
    );
    // Escape inside the flyout closes it.
    await user.click(screen.getByRole('button', { name: 'Point relations' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Point relations' })).toBeNull();
  });

  it('arms a relation and disarms it on a second click', async () => {
    const user = userEvent.setup();
    const onConstraintTool = vi.fn();
    const { rerender, props } = renderRelations({ onConstraintTool });

    await user.click(screen.getByRole('button', { name: 'Parallel' }));
    expect(onConstraintTool).toHaveBeenLastCalledWith('parallel');

    rerender(
      <SketchRelationsRail
        {...props}
        pendingConstraint={{ kind: 'parallel', picks: [] }}
      />
    );
    const armed = screen.getByRole('button', { name: 'Parallel' });
    expect(armed).toHaveAttribute('aria-pressed', 'true');
    // The armed relation is named beside its icon.
    expect(armed.querySelector('.sketch-relation-name')).toHaveTextContent(
      'Parallel'
    );
    await user.click(armed);
    expect(onConstraintTool).toHaveBeenLastCalledWith(null);
  });

  it('names what fits the selection, starts from it, and greys the rest with a reason', async () => {
    const user = userEvent.setup();
    const onSelectionConstraintTool = vi.fn();
    const onConstraintTool = vi.fn();
    renderRelations({
      selection: { kind: 'circle', fitting: ['equal', 'tangent', 'radius'] },
      onSelectionConstraintTool,
      onConstraintTool
    });

    const radius = screen.getByRole('button', { name: 'Radius' });
    expect(radius).toBeEnabled();
    expect(radius.querySelector('.sketch-relation-name')).toHaveTextContent(
      'Radius'
    );
    await user.click(radius);
    expect(onSelectionConstraintTool).toHaveBeenCalledWith('radius');
    expect(onConstraintTool).not.toHaveBeenCalled();

    const horizontal = screen.getByRole('button', { name: 'Horizontal' });
    expect(horizontal).toBeDisabled();
    expect(horizontal).toHaveAccessibleDescription(
      'Does not apply to a circle.'
    );
    expect(horizontal.querySelector('.sketch-relation-name')).toBeNull();
  });

  it('says "an arc", not "a arc", in the refusal', () => {
    renderRelations({ selection: { kind: 'arc', fitting: ['radius'] } });
    expect(
      screen.getByRole('button', { name: 'Horizontal' })
    ).toHaveAccessibleDescription('Does not apply to an arc.');
  });

  it('greys every relation until there is geometry, and says so', () => {
    renderRelations({ canConstrain: false });
    const horizontal = screen.getByRole('button', { name: 'Horizontal' });
    expect(horizontal).toBeDisabled();
    expect(horizontal).toHaveAccessibleDescription('Draw an entity first.');
  });

  it('arms Project and steps between linked and unlinked (I01)', async () => {
    const user = userEvent.setup();
    const onProjectMode = vi.fn();
    const { rerender, props } = renderRail({ tool: 'line', onProjectMode });
    expect(
      screen.queryByRole('radiogroup', { name: 'Projection link' })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Project edges' }));
    expect(onProjectMode).toHaveBeenLastCalledWith('linked');
    rerender(
      <SketchToolRail
        {...props}
        tool="project"
        projectMode="linked"
        onProjectMode={onProjectMode}
      />
    );
    const strip = screen.getByRole('radiogroup', { name: 'Projection link' });
    expect(
      within(strip).getByRole('radio', { name: 'Linked' })
    ).toHaveAttribute('aria-checked', 'true');
    await user.click(within(strip).getByRole('radio', { name: 'Unlinked' }));
    expect(onProjectMode).toHaveBeenLastCalledWith('unlinked');
    expect(
      screen.getByRole('button', { name: 'Project edges' })
    ).toHaveAttribute('aria-pressed', 'true');
  });
});
