/**
 * What an entity edit is allowed to change, and what it must leave alone.
 *
 * The editor exposes numeric fields per object kind. Everything it does not
 * expose has to survive an Apply — `construction` on any kind, and a text
 * object's string, family and style, none of which are expression fields.
 * Rebuilding a fresh object literal per kind silently dropped them.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SketchObjectData } from '@openzcad/shared';
import { CompactCommandRowContext } from './compact/compactSlots';
import { SketchEntityEditor } from './SketchEntityEditor';
import { styleFromToggles } from './TextObjectFields';
import { DisplayUnitsProvider } from '../lib/displayUnits';
import { newSketchTextDraft } from '../lib/interaction/machine';
import { textObjectFromPoint } from '../lib/sketch/textPlacement';

const TEXT_OBJECT: SketchObjectData = {
  objectKind: 'text',
  text: 'Text',
  fontFamily: 'open-sans',
  fontStyle: 'regular',
  size: 10,
  x: 0,
  y: 0
};

async function applyEdit(
  data: SketchObjectData,
  label: string,
  value: string
): Promise<SketchObjectData> {
  const onApply = vi.fn();
  const user = userEvent.setup();
  render(
    <SketchEntityEditor
      data={data}
      scope={{}}
      onApply={onApply}
      onDelete={vi.fn()}
      onClose={vi.fn()}
    />
  );
  const field = screen.getByLabelText(label);
  await user.clear(field);
  await user.type(field, value);
  await user.click(screen.getByRole('button', { name: /apply/i }));
  expect(onApply).toHaveBeenCalledTimes(1);
  return onApply.mock.calls[0]![0] as SketchObjectData;
}

describe('SketchEntityEditor on a touch layout', () => {
  const LINE: SketchObjectData = {
    objectKind: 'line',
    x1: 10,
    y1: 0,
    x2: 40,
    y2: 40
  };

  function renderTouch(
    data: SketchObjectData,
    extra: Partial<Parameters<typeof SketchEntityEditor>[0]> = {}
  ) {
    const props = {
      onApply: vi.fn(),
      onDelete: vi.fn(),
      onClose: vi.fn(),
      onCopy: vi.fn(),
      onLength: vi.fn(),
      ...extra
    };
    const { container } = render(
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <SketchEntityEditor data={data} scope={{}} {...props} />
      </CompactCommandRowContext.Provider>
    );
    const placed = () =>
      container.querySelector<HTMLDetailsElement>('.sketch-entity-placed');
    return { props, placed };
  }

  it('leads a line with its length and angle, its ends folded under them', async () => {
    const { props, placed } = renderTouch(LINE);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Length 50 mm' }));
    expect(props.onLength).toHaveBeenCalledTimes(1);
    expect(screen.getByText('53.13°')).toBeInTheDocument();
    expect(placed()).not.toBeNull();
    expect(placed()!.open).toBe(false);
    expect(placed()).toContainElement(screen.getByLabelText('Start X'));
  });

  it('keeps a size over the coordinates, and Apply for a change', async () => {
    const { props, placed } = renderTouch({
      objectKind: 'circle',
      radius: 5,
      centerX: 1,
      centerY: 2
    });
    const user = userEvent.setup();
    const radius = screen.getByLabelText('Radius');
    expect(placed()).not.toContainElement(radius);
    expect(placed()).toContainElement(screen.getByLabelText('Center X'));
    // Nothing to apply yet, and the row is the actions'.
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(props.onCopy).toHaveBeenCalledTimes(1);
    await user.clear(radius);
    await user.type(radius, '8');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(props.onApply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ radius: 8, centerX: 1 })
    );
  });

  it('opens a point on its coordinates: it has nothing else', () => {
    const { placed } = renderTouch({ objectKind: 'point', x: 3, y: 4 });
    expect(placed()!.open).toBe(true);
  });
});

describe('SketchEntityEditor', () => {
  it('shows dragged coordinates at working precision and writes back the exact ones untouched', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'rectangle',
          width: 41.808471716162806,
          height: 26.130294953253244,
          centerX: 20.904235858081403,
          centerY: 13.065147476626622
        }}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByLabelText('Width')).toHaveValue('41.808');
    expect(screen.getByLabelText('Center Y')).toHaveValue('13.065');
    const width = screen.getByLabelText('Width');
    await user.clear(width);
    await user.type(width, '80');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply).toHaveBeenCalledTimes(1);
    // The edited field takes the typed value; the fields left alone keep
    // the document's exact doubles rather than their rounded display.
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      width: 80,
      height: 26.130294953253244,
      centerX: 20.904235858081403,
      centerY: 13.065147476626622
    });
  });

  it('keeps a circle construction after its radius is edited', async () => {
    const applied = await applyEdit(
      {
        objectKind: 'circle',
        radius: 5,
        centerX: 0,
        centerY: 0,
        construction: true
      },
      'Radius',
      '8'
    );
    expect(applied).toEqual({
      objectKind: 'circle',
      radius: 8,
      centerX: 0,
      centerY: 0,
      construction: true
    });
  });

  it('keeps a rectangle construction after its width is edited', async () => {
    const applied = await applyEdit(
      {
        objectKind: 'rectangle',
        width: 10,
        height: 4,
        centerX: 0,
        centerY: 0,
        construction: true
      },
      'Width',
      '20'
    );
    expect(applied).toMatchObject({ width: 20, construction: true });
  });

  it("carries a text object's string, family and style through a resize", async () => {
    const applied = await applyEdit(
      {
        objectKind: 'text',
        text: 'HELLO',
        fontFamily: 'lora',
        fontStyle: 'bold',
        size: 10,
        x: 1,
        y: 2,
        align: 'center'
      },
      'Em size',
      '25'
    );
    expect(applied).toEqual({
      objectKind: 'text',
      text: 'HELLO',
      fontFamily: 'lora',
      fontStyle: 'bold',
      size: 25,
      // The editor exposes rotation, so it writes one. An object created
      // before the field existed carries none, and an apply normalises it to
      // the 0 it was already behaving as.
      rotation: 0,
      x: 1,
      y: 2,
      align: 'center'
    });
  });

  // The reason the feature exists: place text, then change what it says and
  // how big it is without deleting and redrawing anything.
  it('edits the string itself, not only the numbers around it', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Text');
    await user.clear(field);
    await user.type(field, 'OpenZCAD');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      text: 'OpenZCAD',
      // Untouched fields survive the edit.
      fontFamily: 'open-sans',
      size: 10
    });
  });

  it('toggles bold and italic into a real style, not a synthetic one', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const bold = screen.getByRole('button', { name: 'Bold' });
    const italic = screen.getByRole('button', { name: 'Italic' });
    expect(bold).toHaveAttribute('aria-pressed', 'false');

    await user.click(bold);
    await user.click(italic);
    await user.click(screen.getByRole('button', { name: /apply/i }));
    // Two independent toggles collapse onto the one bundled face that carries
    // both, because there is no synthetic bold or italic to fall back on.
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      fontStyle: 'boldItalic'
    });
  });

  it('is the same editor whether the string or the size changed', () => {
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    // One panel owns every parameter of a text object. If these ever split
    // across two places, "change the text" and "change its size" stop being
    // the same gesture.
    expect(screen.getByLabelText('Text')).toBeTruthy();
    expect(screen.getByLabelText('Font')).toBeTruthy();
    expect(screen.getByLabelText('Em size')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Font style' })).toBeTruthy();
  });

  it('refuses polygon side counts above the render budget', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'polygon',
          sides: 6,
          radius: 10,
          centerX: 0,
          centerY: 0
        }}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const sides = screen.getByLabelText('Sides');
    await user.clear(sides);
    await user.type(sides, '65');
    expect(screen.getByRole('alert')).toHaveTextContent('3 to 64');
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('refuses a multi-turn arc sweep', async () => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 10,
          startAngleDeg: 0,
          endAngleDeg: 90
        }}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const end = screen.getByLabelText('End angle');
    await user.clear(end);
    await user.type(end, '720');
    expect(screen.getByRole('alert')).toHaveTextContent('360 degrees');
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });

  const HALF_TURN: SketchObjectData = {
    objectKind: 'arc',
    centerX: 20,
    centerY: 0,
    radius: 20,
    startAngleDeg: 180,
    endAngleDeg: 360
  };

  it('applies an arc through exactly one full turn (#2332)', async () => {
    // 180° to 540° is a whole circle, the closed path an exact sweep
    // follows; it read as a sweep of 0° and disabled Apply.
    const applied = await applyEdit(HALF_TURN, 'End angle', '540');
    expect(applied).toMatchObject({ objectKind: 'arc', startAngleDeg: 180 });
    expect(Number((applied as { endAngleDeg: unknown }).endAngleDeg)).toBe(540);
  });

  it.each([
    ['the start angle again', '180'],
    ['one full turn backwards', '-180'],
    ['half a degree short of a full turn', '539.5'],
    ['half a degree past the start', '180.5']
  ])('still refuses an arc ending at %s', async (_name, endAngle) => {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={HALF_TURN}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const end = screen.getByLabelText('End angle');
    await user.clear(end);
    await user.type(end, endAngle);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Arc sweep must be at least 1 degree.'
    );
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('text placement and movement', () => {
  // Reported from the deployed build: "it just adds the text 'Text', I can't
  // modify the text at all". Rotation was in the data model and honoured by
  // the layout, but the editor never exposed it, so text could not be turned
  // to sit on the face being sketched.
  it('offers rotation and position, not only size', () => {
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByLabelText('Rotation')).toBeTruthy();
    expect(screen.getByLabelText('X')).toBeTruthy();
    expect(screen.getByLabelText('Y')).toBeTruthy();
  });

  it('defaults rotation to 0 on an object that predates the field', async () => {
    // `rotation` is optional, so every text object created before it existed
    // carries no value. An empty expression input is invalid, which would
    // disable Apply on an object the user had not even touched.
    const applied = await applyEdit(TEXT_OBJECT, 'X', '12');
    expect(applied).toMatchObject({ x: 12, rotation: 0 });
  });

  it('rotates without disturbing the string or the placement', async () => {
    const applied = await applyEdit(
      { ...TEXT_OBJECT, text: 'HELLO', x: 5, y: 7 },
      'Rotation',
      '45'
    );
    expect(applied).toMatchObject({
      rotation: 45,
      text: 'HELLO',
      x: 5,
      y: 7
    });
  });
});

describe('one owner while the canvas moves the object', () => {
  // A handle drag commits through the same path as Apply, so the editor stays
  // mounted and rebases onto the stored object: the newest write wins per
  // field, and nothing typed but not yet applied is thrown away.
  function renderEditor(data: SketchObjectData, onApply = vi.fn()) {
    const props = {
      scope: {},
      onApply,
      onDelete: vi.fn(),
      onClose: vi.fn()
    };
    const view = render(<SketchEntityEditor data={data} {...props} />);
    return {
      onApply,
      moveTo: (next: SketchObjectData) =>
        view.rerender(<SketchEntityEditor data={next} {...props} />)
    };
  }

  it('keeps a typed string through a drag and applies both', async () => {
    const user = userEvent.setup();
    const placed = { ...TEXT_OBJECT, text: 'Boa', x: 5, y: 7 };
    const { onApply, moveTo } = renderEditor(placed);
    const field = screen.getByLabelText('Text', { exact: true });
    await user.clear(field);
    await user.type(field, 'Bob');

    // The drag lands: the stored origin and turn change, the string does not.
    moveTo({ ...placed, x: 12.25, y: -3, rotation: 30 });
    expect(screen.getByLabelText('Text', { exact: true })).toHaveValue('Bob');
    expect(screen.getByLabelText('X')).toHaveValue('12.25');
    expect(screen.getByLabelText('Y')).toHaveValue('-3');
    expect(screen.getByLabelText('Rotation')).toHaveValue('30');

    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      text: 'Bob',
      x: 12.25,
      y: -3,
      rotation: 30
    });
  });

  it('shows the stored value for a field the canvas wrote, even if typed', async () => {
    const user = userEvent.setup();
    const placed = { ...TEXT_OBJECT, x: 5, y: 7 };
    const { moveTo } = renderEditor(placed);
    const x = screen.getByLabelText('X');
    await user.clear(x);
    await user.type(x, '40');
    const size = screen.getByLabelText('Em size');
    await user.clear(size);
    await user.type(size, '14');

    // The drag is the newer write to X; Size was not touched by it.
    moveTo({ ...placed, x: 9, y: 7 });
    expect(screen.getByLabelText('X')).toHaveValue('9');
    expect(screen.getByLabelText('Em size')).toHaveValue('14');
  });

  it('follows a style change made elsewhere and keeps untouched fields exact', async () => {
    const user = userEvent.setup();
    const placed = { ...TEXT_OBJECT, x: 20.904235858081403, y: 7 };
    const { onApply, moveTo } = renderEditor(placed);
    moveTo({ ...placed, fontStyle: 'bold', y: 8 });
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // A rebased editor still shows the stored object, so Apply waits for a
    // real edit (#2209).
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    const size = screen.getByLabelText('Em size');
    await user.clear(size);
    await user.type(size, '14');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    // X was never typed in, so the exact double goes back, not its display.
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      size: 14,
      fontStyle: 'bold',
      x: 20.904235858081403,
      y: 8
    });
  });
});

describe('text alignment in the editor', () => {
  // The text card sets alignment before placement; once placed, the editor
  // owns the object, so alignment has to be editable here too.
  async function applyAlignment(
    data: SketchObjectData,
    pick: string | null
  ): Promise<SketchObjectData> {
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={data}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    if (pick) {
      await user.click(screen.getByRole('radio', { name: pick }));
    }
    await user.click(screen.getByRole('button', { name: /apply/i }));
    return onApply.mock.calls[0]![0] as SketchObjectData;
  }

  it('shows the stored alignment, and left for an object without one', () => {
    const { unmount } = render(
      <SketchEntityEditor
        data={{ ...TEXT_OBJECT, align: 'right' }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('radio', { name: 'Align right' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    unmount();
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('radio', { name: 'Align left' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('applies a picked alignment', async () => {
    const applied = await applyAlignment(
      { ...TEXT_OBJECT, align: 'center' },
      'Align right'
    );
    expect(applied).toMatchObject({ align: 'right', text: 'Text' });
  });

  it('writes no alignment back onto an object that never had one', async () => {
    // Untouched, Apply has nothing to write (#2209); a size edit is the
    // Apply that must leave the absent alignment absent.
    const applied = await applyEdit(TEXT_OBJECT, 'Em size', '12');
    expect(applied).toMatchObject({ size: 12 });
    expect('align' in applied).toBe(false);
  });

  it('enables Apply for an alignment pick alone', async () => {
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const apply = screen.getByRole('button', { name: /apply/i });
    expect(apply).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Align center' }));
    expect(apply).toBeEnabled();
  });
});

describe('styleFromToggles', () => {
  it('maps both toggles onto the four bundled faces', () => {
    expect(styleFromToggles(false, false)).toBe('regular');
    expect(styleFromToggles(true, false)).toBe('bold');
    expect(styleFromToggles(false, true)).toBe('italic');
    expect(styleFromToggles(true, true)).toBe('boldItalic');
  });
});

describe('textObjectFromPoint', () => {
  it('places the composed draft at the click, with no drag extent', () => {
    const object = textObjectFromPoint(
      { x: 3, y: -4 },
      { ...newSketchTextDraft(), text: 'Boa', size: 8 }
    );
    // The card's string, never a placeholder, and the left alignment the
    // schema defaults to left out so the stored object stays minimal.
    expect(object).toEqual({
      objectKind: 'text',
      text: 'Boa',
      fontFamily: 'open-sans',
      fontStyle: 'regular',
      size: 8,
      x: 3,
      y: -4
    });
  });

  it('carries a non-default alignment and face from the draft', () => {
    const object = textObjectFromPoint(
      { x: 0, y: 0 },
      {
        text: 'Hi',
        fontFamily: 'lora',
        fontStyle: 'bold',
        size: 'h * 2',
        align: 'center'
      }
    );
    expect(object).toMatchObject({
      fontFamily: 'lora',
      fontStyle: 'bold',
      size: 'h * 2',
      align: 'center'
    });
  });

  it('starts a draft empty, so nothing is placed until text is typed', () => {
    expect(newSketchTextDraft()).toMatchObject({ text: '', align: 'left' });
  });
  it('lists what holds the entity, with edit and delete per row', async () => {
    const user = userEvent.setup();
    const onDeleteConstraint = vi.fn();
    const onEditConstraint = vi.fn();
    render(
      <SketchEntityEditor
        data={{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
        constraints={[
          {
            constraintId: 'c1',
            kind: 'tangent',
            label: 'Tangent · line ○ circle',
            editable: false
          },
          {
            constraintId: 'c2',
            kind: 'distance',
            label: 'Distance 12 mm',
            editable: true
          }
        ]}
        onEditConstraint={onEditConstraint}
        onDeleteConstraint={onDeleteConstraint}
      />
    );
    // Adding a relation starts from the relations rail, not from here.
    expect(
      screen.queryByRole('group', { name: 'Add a constraint from this entity' })
    ).not.toBeInTheDocument();
    // The relation is counted, and opens; the dimension stands in sight.
    const relations = screen.getByText('Constraints · 1').closest('details')!;
    expect(relations.open).toBe(false);
    expect(
      within(relations).queryByRole('button', { name: /Distance 12 mm/ })
    ).toBeNull();
    await user.click(screen.getByText('Constraints · 1'));
    expect(relations.open).toBe(true);
    await user.click(
      screen.getByRole('button', {
        name: 'Delete constraint: Tangent · line ○ circle'
      })
    );
    expect(onDeleteConstraint).toHaveBeenCalledWith('c1');
    await user.click(
      screen.getByRole('button', { name: 'Edit constraint: Distance 12 mm' })
    );
    expect(onEditConstraint).toHaveBeenCalledTimes(1);
    const [constraintId, anchor] = onEditConstraint.mock.calls[0] as [
      string,
      { x: number; y: number }
    ];
    expect(constraintId).toBe('c2');
    expect(typeof anchor.x).toBe('number');
  });

  it('stays a plain value form without constraint tools', () => {
    render(
      <SketchEntityEditor
        data={TEXT_OBJECT}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByLabelText('Constraints')).not.toBeInTheDocument();
  });

  it('keeps the constraints out of the form so field labels stay unique', () => {
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'arc',
          radius: 5,
          centerX: 0,
          centerY: 0,
          startAngleDeg: 0,
          endAngleDeg: 90
        }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
        constraints={[
          {
            constraintId: 'c1',
            kind: 'radius',
            label: 'Radius 5 mm',
            editable: true
          }
        ]}
      />
    );
    const form = screen.getByRole('form', { name: 'Edit arc' });
    expect(within(form).getAllByLabelText(/radius/i)).toHaveLength(1);
    expect(
      screen.getByRole('region', { name: 'Constraints' })
    ).not.toContainElement(form);
  });
});

describe('editor feedback', () => {
  const LINE: SketchObjectData = {
    objectKind: 'line',
    x1: 0,
    y1: 0,
    x2: 10,
    y2: 0
  };

  it('shows a refused Apply as a form error beside the values', () => {
    render(
      <SketchEntityEditor
        data={LINE}
        scope={{}}
        error="The solver could not apply this edit."
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The solver could not apply this edit.');
    expect(alert).toHaveClass('form-error');
    // Inside the values, ahead of Delete and Apply, as the validation
    // message is.
    const footer = screen
      .getByRole('button', { name: /apply/i })
      .closest('footer')!;
    expect(alert.parentElement).toBe(footer.parentElement);
    expect(
      alert.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('says nothing about several entities it cannot edit together', () => {
    const several: ComponentProps<typeof SketchEntityEditor> = {
      data: LINE,
      scope: {},
      composite: {
        compositeId: 'scmp_1',
        kind: 'rectangle',
        title: 'Rectangle',
        side: 1,
        sides: 4,
        size: { width: 20, height: 12 },
        anchor: 'Keeps corner 1.'
      },
      constraints: [
        {
          constraintId: 'c1',
          kind: 'horizontal',
          label: 'Horizontal · Line 1',
          editable: false
        }
      ],
      selectionCount: 3,
      onApply: vi.fn(),
      onDelete: vi.fn(),
      onToggleConstruction: vi.fn(),
      onResizeComposite: vi.fn(),
      onClose: vi.fn()
    };
    const { rerender } = render(
      <SketchEntityEditor
        {...several}
        selectionKinds={['line', 'line', 'line']}
      />
    );
    // One side's coordinates under a title for one line read as everybody's.
    expect(screen.getByText('3 lines')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Constraints' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Construction (3)' })
    ).toBeEnabled();
    rerender(
      <SketchEntityEditor
        {...several}
        selectionKinds={['line', 'circle', 'line']}
      />
    );
    expect(screen.getByText('3 entities')).toBeInTheDocument();
  });
});

describe('sketch field unit context', () => {
  const rectangle: SketchObjectData = {
    objectKind: 'rectangle',
    width: 10,
    height: 4,
    centerX: 0,
    centerY: 0
  };

  it.each([
    { units: 'mm', expression: '5 mm + 2 cm', preview: '= 25' },
    { units: 'cm', expression: '5 mm + 2 cm', preview: '= 2.5' },
    { units: 'inch', expression: '1 in + 25.4 mm', preview: '= 2' }
  ] as const)(
    'previews lengths in $units and applies the authored expression',
    async ({ units, expression, preview }) => {
      const user = userEvent.setup();
      const onApply = vi.fn();
      render(
        <SketchEntityEditor
          data={rectangle}
          scope={{}}
          units={units}
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const width = screen.getByLabelText('Width');
      await user.clear(width);
      await user.type(width, expression);
      expect(width).toHaveAccessibleDescription(preview);
      expect(width).not.toHaveAttribute('aria-invalid');
      expect(screen.getByRole('button', { name: /apply/i })).toBeEnabled();
      expect(onApply).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: /apply/i }));
      expect(onApply).toHaveBeenCalledExactlyOnceWith({
        ...rectangle,
        width: expression
      });
    }
  );

  it.each(['0 mm', '-1 cm'])(
    'refuses the resolved non-positive width %s before Apply',
    async (expression) => {
      const user = userEvent.setup();
      const onApply = vi.fn();
      render(
        <SketchEntityEditor
          data={rectangle}
          scope={{}}
          units="cm"
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const width = screen.getByLabelText('Width');
      await user.clear(width);
      await user.type(width, expression);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Lengths and radii must be greater than zero.'
      );
      expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
      await user.keyboard('{Enter}');
      expect(onApply).not.toHaveBeenCalled();
    }
  );

  it('checks the line minimum in document units after converting endpoints', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(
      <SketchEntityEditor
        data={{ objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 }}
        scope={{}}
        units="cm"
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const end = screen.getByLabelText('End X');
    await user.clear(end);
    await user.type(end, '4 mm');
    expect(end).toHaveAccessibleDescription('= 0.4');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Line endpoints must be at least 0.5 units apart.'
    );
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    await user.clear(end);
    await user.type(end, '5 mm');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({
      objectKind: 'line',
      x1: 0,
      y1: 0,
      x2: '5 mm',
      y2: 0
    });
  });

  it.each(['30 deg', '2 mm * 3 mm'])(
    'refuses another dimension in a length field: %s',
    async (expression) => {
      const user = userEvent.setup();
      const onApply = vi.fn();
      render(
        <SketchEntityEditor
          data={rectangle}
          scope={{}}
          units="cm"
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const width = screen.getByLabelText('Width');
      await user.clear(width);
      await user.type(width, expression);
      expect(width).toHaveAttribute('aria-invalid', 'true');
      expect(width).toHaveAccessibleDescription(/expected a length/);
      expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
      await user.keyboard('{Enter}');
      expect(onApply).not.toHaveBeenCalled();
    }
  );

  it('converts angle units for arc limits and refuses a length as an angle', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'arc',
          radius: 10,
          centerX: 0,
          centerY: 0,
          startAngleDeg: 0,
          endAngleDeg: 90
        }}
        scope={{}}
        units="inch"
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const end = screen.getByLabelText('End angle');
    await user.clear(end);
    await user.type(end, '4 * 3.141592653589793 rad');
    expect(end).toHaveAccessibleDescription('= 720');
    expect(screen.getByRole('alert')).toHaveTextContent('360 degrees');
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    await user.clear(end);
    await user.type(end, '1 mm');
    expect(end).toHaveAccessibleDescription(/expected an angle/);
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    await user.clear(end);
    await user.type(end, '3.141592653589793 rad');
    expect(end).toHaveAccessibleDescription('= 180');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ endAngleDeg: '3.141592653589793 rad' })
    );
  });

  it('keeps polygon sides dimensionless while its radius accepts length units', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'polygon',
          sides: 6,
          radius: 2,
          centerX: 0,
          centerY: 0
        }}
        scope={{}}
        units="cm"
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const radius = screen.getByLabelText('Radius');
    await user.clear(radius);
    await user.type(radius, '1 in');
    expect(radius).toHaveAccessibleDescription('= 2.54');
    const sides = screen.getByLabelText('Sides');
    await user.clear(sides);
    await user.type(sides, '6 mm');
    expect(sides).toHaveAccessibleDescription(/a number without units/);
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(onApply).not.toHaveBeenCalled();
    await user.clear(sides);
    await user.type(sides, '3 + 3');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sides: '3 + 3', radius: '1 in' })
    );
  });
});

describe('composite card (S04)', () => {
  const side: SketchObjectData = {
    objectKind: 'line',
    x1: 0,
    y1: 0,
    x2: 20,
    y2: 0
  };

  it('names the shape and side, and resizes the rectangle as one object', async () => {
    const user = userEvent.setup();
    const onResizeComposite = vi.fn();
    render(
      <SketchEntityEditor
        data={side}
        scope={{ gap: 3 }}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
        composite={{
          compositeId: 'scmp_1',
          kind: 'rectangle',
          title: 'Center rectangle',
          side: 1,
          sides: 4,
          size: { width: 20, height: 12 },
          anchor: 'Keeps its center.'
        }}
        onResizeComposite={onResizeComposite}
      />
    );
    const card = screen.getByRole('form', { name: 'Resize center rectangle' });
    expect(card).toHaveTextContent('Side 1 of 4');
    expect(card).toHaveTextContent('Keeps its center.');
    expect(within(card).getByLabelText('Width')).toHaveValue('20');
    // Nothing typed yet, so there is nothing to apply.
    expect(within(card).getByRole('button', { name: 'Apply' })).toBeDisabled();
    const height = within(card).getByLabelText('Height');
    await user.clear(height);
    await user.type(height, 'gap * 4');
    await user.click(within(card).getByRole('button', { name: 'Apply' }));
    // The typed expression rides along, so it keeps driving the height; the
    // untouched plain width does not.
    expect(onResizeComposite).toHaveBeenCalledWith(
      { width: 20, height: 12 },
      { height: 'gap * 4' }
    );
  });

  it("names the unit on a drawn shape's sizes, once and as the display unit", async () => {
    const user = userEvent.setup();
    const onResizeComposite = vi.fn();
    render(
      <DisplayUnitsProvider units="inch">
        <SketchEntityEditor
          data={side}
          scope={{}}
          units="mm"
          onApply={vi.fn()}
          onDelete={vi.fn()}
          onClose={vi.fn()}
          composite={{
            compositeId: 'scmp_1',
            kind: 'rectangle',
            title: 'Rectangle',
            side: 1,
            sides: 4,
            size: { width: 25.4, height: 50.8 },
            anchor: 'Keeps corner 1.'
          }}
          onResizeComposite={onResizeComposite}
        />
      </DisplayUnitsProvider>
    );
    const card = screen.getByRole('form', { name: 'Resize rectangle' });
    expect(
      Array.from(card.querySelectorAll('label'), (label) => label.textContent)
    ).toEqual(['Width (in)', 'Height (in)']);
    // The label has it, so the field's end does not say it again.
    expect(card.querySelector('.expr-input-row[data-unit]')).toBeNull();
    // The name stays plain, as Radius's does.
    const width = within(card).getByRole('textbox', { name: 'Width' });
    expect(width).toHaveValue('1');
    await user.clear(width);
    await user.type(width, '1.5 in');
    await user.click(within(card).getByRole('button', { name: 'Apply' }));
    const [size, expressions] = onResizeComposite.mock.calls[0] as [
      { width: number; height: number },
      Record<string, string>
    ];
    expect(size.width).toBeCloseTo(38.1, 9);
    expect(size.height).toBeCloseTo(50.8, 9);
    expect(expressions).toEqual({ width: '1.5 in' });
  });

  it('offers the polygon its circumradius and refuses a non-positive size', async () => {
    const user = userEvent.setup();
    const onResizeComposite = vi.fn();
    render(
      <SketchEntityEditor
        data={side}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
        composite={{
          compositeId: 'scmp_2',
          kind: 'polygon',
          title: 'Polygon',
          side: 3,
          sides: 6,
          size: { circumradius: 10 },
          anchor: 'Keeps its center.'
        }}
        onResizeComposite={onResizeComposite}
      />
    );
    const card = screen.getByRole('form', { name: 'Resize polygon' });
    const radius = within(card).getByLabelText('Circumradius');
    await user.clear(radius);
    await user.type(radius, '0');
    expect(within(card).getByRole('button', { name: 'Apply' })).toBeDisabled();
    await user.clear(radius);
    await user.type(radius, '15');
    await user.click(within(card).getByRole('button', { name: 'Apply' }));
    expect(onResizeComposite).toHaveBeenCalledWith({ circumradius: 15 }, {});
  });
});

describe('SketchEntityEditor I01 curves', () => {
  it('edits an elliptical arc and keeps its parameter range', async () => {
    const next = await applyEdit(
      {
        objectKind: 'ellipse',
        centerX: 0,
        centerY: 0,
        radiusX: 20,
        radiusY: 8,
        rotationDeg: 15,
        startParamDeg: 0,
        endParamDeg: 120,
        construction: true
      },
      'Radius Y',
      '6'
    );
    expect(next).toEqual({
      objectKind: 'ellipse',
      centerX: 0,
      centerY: 0,
      radiusX: 20,
      radiusY: 6,
      rotationDeg: 15,
      startParamDeg: 0,
      endParamDeg: 120,
      construction: true
    });
  });

  it('shows a full ellipse without arc fields and refuses a zero radius', async () => {
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'ellipse',
          centerX: 0,
          centerY: 0,
          radiusX: 20,
          radiusY: 8,
          rotationDeg: 0
        }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByLabelText('Start')).not.toBeInTheDocument();
    const field = screen.getByLabelText('Radius X');
    await user.clear(field);
    await user.type(field, '0');
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(
      screen.getByText('Ellipse radii must be greater than zero.')
    ).toBeInTheDocument();
  });

  it('edits one spline point and keeps the others as written', async () => {
    const spline: SketchObjectData = {
      objectKind: 'spline',
      method: 'fit',
      points: [
        { x: 0, y: 0 },
        { x: '20 / 2', y: 9 },
        { x: 20, y: 0 }
      ]
    };
    const next = await applyEdit(spline, 'Point 3 Y', '4');
    // The untouched expression survives the Apply.
    expect(next).toEqual({
      ...spline,
      points: [
        { x: 0, y: 0 },
        { x: '20 / 2', y: 9 },
        { x: 20, y: 4 }
      ]
    });
  });

  it('refuses moving every control point onto one spot (review case)', async () => {
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'spline',
          method: 'control',
          degree: 3,
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 9 },
            { x: 20, y: 0 }
          ]
        }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    for (const label of ['Point 2 X', 'Point 2 Y', 'Point 3 X', 'Point 3 Y']) {
      const field = screen.getByLabelText(label);
      await user.clear(field);
      await user.type(field, '0');
    }
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(screen.getByText(/two distinct points/)).toBeInTheDocument();
  });

  it('refuses a spline point repeated in a row', async () => {
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'spline',
          method: 'fit',
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 9 },
            { x: 20, y: 0 }
          ]
        }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    for (const [label, value] of [
      ['Point 2 X', '0'],
      ['Point 2 Y', '0']
    ] as const) {
      const field = screen.getByLabelText(label);
      await user.clear(field);
      await user.type(field, value);
    }
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(screen.getByText(/same point twice in a row/)).toBeInTheDocument();
  });
});

describe('a closed fit spline in the entity card (#2208)', () => {
  const closedFit = (
    first: { x: string | number; y: string | number } = { x: 0, y: 0 }
  ): Extract<SketchObjectData, { objectKind: 'spline' }> => ({
    objectKind: 'spline',
    method: 'fit',
    closed: true,
    points: [first, { x: 20, y: 0 }, { x: 20, y: 15 }, { x: 0, y: 15 }]
  });

  function renderSpline(data: SketchObjectData, scope = {}) {
    render(
      <SketchEntityEditor
        data={data}
        scope={scope}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
  }

  async function setFields(entries: [string, string][]) {
    const user = userEvent.setup();
    for (const [label, value] of entries) {
      const field = screen.getByLabelText(label);
      await user.clear(field);
      await user.type(field, value);
    }
  }

  function expectClosureRefused() {
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(
      screen.getByText(
        'Point 4 matches Point 1. This spline is closed, so the curve already joins Point 4 back to Point 1: move one of them.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/twice in a row/)).not.toBeInTheDocument();
    for (const label of ['Point 1 X', 'Point 1 Y', 'Point 4 X', 'Point 4 Y']) {
      expect(screen.getByLabelText(label)).toHaveAttribute(
        'aria-invalid',
        'true'
      );
    }
    expect(screen.getByLabelText('Point 2 X')).not.toHaveAttribute(
      'aria-invalid'
    );
    expect(screen.getAllByText('Same as Point 1')).toHaveLength(2);
    expect(screen.getAllByText('Same as Point 4')).toHaveLength(2);
  }

  it('names the curve a closed fit spline', () => {
    renderSpline(closedFit());
    expect(screen.getByText('closed fit spline')).toBeInTheDocument();
  });

  it('names an open control spline without claiming closure', () => {
    renderSpline({ ...closedFit(), method: 'control', closed: false });
    expect(screen.getByText('control spline')).toBeInTheDocument();
  });

  it('names both points when the last one is typed onto the first', async () => {
    renderSpline(closedFit());
    await setFields([
      ['Point 4 X', '0'],
      ['Point 4 Y', '0']
    ]);
    expectClosureRefused();
  });

  it('names both points when an expression puts the last one on the first', async () => {
    renderSpline(closedFit({ x: 'left', y: 0 }), { left: 0 });
    await setFields([
      ['Point 4 X', 'left'],
      ['Point 4 Y', '0']
    ]);
    expectClosureRefused();
  });

  it('does not claim a match for a Point 1 only shown rounded onto it', async () => {
    // Point 1 Y = 0.0004 shows as 0. The fields are checked as shown, as
    // before, but the card does not say the two points match.
    renderSpline(closedFit({ x: 0, y: 0.0004 }));
    await setFields([['Point 4 Y', '0']]);
    expect(screen.getByText(/same point twice in a row/)).toBeInTheDocument();
    expect(screen.queryByText(/matches Point 1/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Point 1 Y')).not.toHaveAttribute(
      'aria-invalid'
    );
  });

  it('keeps the in-a-row message for a repeat inside the list', async () => {
    renderSpline(closedFit());
    await setFields([
      ['Point 3 X', '20'],
      ['Point 3 Y', '0']
    ]);
    expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
    expect(screen.getByText(/same point twice in a row/)).toBeInTheDocument();
    expect(screen.queryByText(/This spline is closed/)).not.toBeInTheDocument();
  });
});

describe('the construction toggle (ZC-024)', () => {
  it('names the selection it toggles when several entities are selected', () => {
    render(
      <SketchEntityEditor
        data={{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onToggleConstruction={vi.fn()}
        selectionCount={3}
        onClose={vi.fn()}
      />
    );
    const toggle = screen.getByRole('button', { name: 'Construction (3)' });
    // Without a selection-wide state it reads the primary entity.
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute(
      'title',
      'Toggle construction for 3 selected entities'
    );
  });

  it('announces a mixed selection as mixed, not as the primary entity', () => {
    render(
      <SketchEntityEditor
        data={{
          objectKind: 'line',
          x1: 0,
          y1: 0,
          x2: 10,
          y2: 0,
          construction: true
        }}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onToggleConstruction={vi.fn()}
        selectionCount={2}
        selectionConstruction="mixed"
        onClose={vi.fn()}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Construction (2)' })
    ).toHaveAttribute('aria-pressed', 'mixed');
  });

  it('reads the flag as pressed and asks for the toggle, not an Apply', async () => {
    const user = userEvent.setup();
    const onToggleConstruction = vi.fn();
    const onApply = vi.fn();
    const line: SketchObjectData = {
      objectKind: 'line',
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 0
    };
    const { rerender } = render(
      <SketchEntityEditor
        data={line}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onToggleConstruction={onToggleConstruction}
        onClose={vi.fn()}
      />
    );
    const toggle = screen.getByRole('button', { name: 'Construction' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(onToggleConstruction).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
    rerender(
      <SketchEntityEditor
        data={{ ...line, construction: true }}
        scope={{}}
        onApply={onApply}
        onDelete={vi.fn()}
        onToggleConstruction={onToggleConstruction}
        onClose={vi.fn()}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Construction' })
    ).toHaveAttribute('aria-pressed', 'true');
  });

  describe('projected entities (I01)', () => {
    const linked: SketchObjectData = {
      objectKind: 'line',
      x1: 0,
      y1: 0,
      x2: 4,
      y2: 0
    };

    it('holds a linked projection: read-only values, its source, and its two ways out', async () => {
      const user = userEvent.setup();
      const onUnlinkProjection = vi.fn();
      const onRepickProjection = vi.fn();
      const onApply = vi.fn();
      render(
        <SketchEntityEditor
          data={linked}
          scope={{}}
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
          projection={{ mode: 'linked', sourceName: 'Block', state: 'current' }}
          onUnlinkProjection={onUnlinkProjection}
          onRepickProjection={onRepickProjection}
        />
      );
      expect(screen.getByLabelText('End X')).toBeDisabled();
      expect(screen.getByRole('button', { name: /apply/i })).toBeDisabled();
      const section = screen.getByRole('region', { name: 'Projection' });
      expect(section).toHaveTextContent('Linked to an edge of Block');
      await user.click(
        within(section).getByRole('button', { name: /re-pick source/i })
      );
      await user.click(
        within(section).getByRole('button', { name: /unlink/i })
      );
      expect(onRepickProjection).toHaveBeenCalledTimes(1);
      expect(onUnlinkProjection).toHaveBeenCalledTimes(1);
      expect(onApply).not.toHaveBeenCalled();
    });

    it('says why a linked projection is broken, and keeps its last position', () => {
      render(
        <SketchEntityEditor
          data={linked}
          scope={{}}
          onApply={vi.fn()}
          onDelete={vi.fn()}
          onClose={vi.fn()}
          projection={{
            mode: 'linked',
            sourceName: null,
            state: 'broken',
            reason: 'its source edge was deleted.'
          }}
        />
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Broken: its source edge was deleted. The sketch keeps its last projected position.'
      );
    });

    it('edits an unlinked copy like any geometry, naming where it came from', () => {
      render(
        <SketchEntityEditor
          data={linked}
          scope={{}}
          onApply={vi.fn()}
          onDelete={vi.fn()}
          onClose={vi.fn()}
          projection={{ mode: 'unlinked', sourceName: 'Block' }}
        />
      );
      expect(screen.getByLabelText('End X')).toBeEnabled();
      expect(
        screen.getByRole('region', { name: 'Projection' })
      ).toHaveTextContent('Independent copy of an edge of Block');
      expect(
        screen.queryByRole('button', { name: /unlink/i })
      ).not.toBeInTheDocument();
    });
  });
});

describe('explicit legacy conversion', () => {
  it.each([
    { objectKind: 'rectangle', width: 20, height: 12, centerX: 0, centerY: 0 },
    { objectKind: 'polygon', sides: 6, radius: 10, centerX: 0, centerY: 0 }
  ] as SketchObjectData[])(
    'converts only the unchanged committed $objectKind and respects busy state',
    async (data) => {
      const user = userEvent.setup();
      const onConvertToEdges = vi.fn();
      const props = {
        data,
        scope: {},
        onApply: vi.fn(),
        onDelete: vi.fn(),
        onClose: vi.fn(),
        onConvertToEdges
      };
      const { rerender } = render(<SketchEntityEditor {...props} />);
      const action = screen.getByRole('button', {
        name: 'Convert to editable edges'
      });
      await user.click(action);
      expect(onConvertToEdges).toHaveBeenCalledTimes(1);
      expect(props.onApply).not.toHaveBeenCalled();
      expect(props.onDelete).not.toHaveBeenCalled();
      const label = data.objectKind === 'rectangle' ? 'Width' : 'Radius';
      const field = screen.getByLabelText(label);
      const original = (field as HTMLInputElement).value;
      await user.clear(field);
      await user.type(field, '30');
      expect(action).toBeDisabled();
      expect(
        screen.getByText('Apply or discard field edits before converting.')
      ).toBeTruthy();
      await user.clear(field);
      await user.type(field, original);
      expect(action).toBeEnabled();
      rerender(<SketchEntityEditor {...props} disabled />);
      expect(action).toBeDisabled();
    }
  );

  it('offers no conversion for a line or without the command callback', () => {
    const props = {
      scope: {},
      onApply: vi.fn(),
      onDelete: vi.fn(),
      onClose: vi.fn()
    };
    const { rerender } = render(
      <SketchEntityEditor
        {...props}
        data={{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }}
        onConvertToEdges={vi.fn()}
      />
    );
    expect(
      screen.queryByRole('button', { name: 'Convert to editable edges' })
    ).toBeNull();
    rerender(
      <SketchEntityEditor
        {...props}
        data={{
          objectKind: 'rectangle',
          width: 20,
          height: 12,
          centerX: 0,
          centerY: 0
        }}
      />
    );
    expect(
      screen.queryByRole('button', { name: 'Convert to editable edges' })
    ).toBeNull();
  });
});

it('releases promotion structure explicitly and keeps pending edits out of the operation', async () => {
  const user = userEvent.setup();
  const onReleaseShapeConstraints = vi.fn();
  const onApply = vi.fn();
  render(
    <SketchEntityEditor
      data={{ objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 }}
      promotionSource="rectangle"
      scope={{}}
      onApply={onApply}
      onDelete={vi.fn()}
      onClose={vi.fn()}
      onReleaseShapeConstraints={onReleaseShapeConstraints}
    />
  );
  expect(screen.getByText(/Your own constraints stay/)).toBeTruthy();
  const action = screen.getByRole('button', {
    name: 'Release shape constraints'
  });
  await user.click(action);
  expect(onReleaseShapeConstraints).toHaveBeenCalledTimes(1);
  expect(onApply).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText('End X'));
  await user.type(screen.getByLabelText('End X'), '25');
  expect(action).toBeDisabled();
});

describe('an untouched editor has nothing to apply (#2209)', () => {
  // Apply on an editor still showing the stored object recorded an undo
  // step that changed nothing, so the next Undo consumed that empty step
  // instead of the last real edit.
  const KINDS: [string, SketchObjectData, string][] = [
    [
      'closed fit spline',
      {
        objectKind: 'spline',
        method: 'fit',
        closed: true,
        points: [
          { x: 0, y: 0 },
          { x: 30, y: 61 },
          { x: 60, y: 0 },
          { x: 30, y: -20 }
        ]
      },
      'Point 2 Y'
    ],
    [
      'control-point spline',
      {
        objectKind: 'spline',
        method: 'control',
        degree: 3,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 9 },
          { x: 20, y: 9 },
          { x: 30, y: 0 }
        ]
      },
      'Point 2 Y'
    ],
    ['line', { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 5 }, 'End X'],
    [
      'arc',
      {
        objectKind: 'arc',
        radius: 10,
        centerX: 0,
        centerY: 0,
        startAngleDeg: 0,
        endAngleDeg: 90
      },
      'Radius'
    ],
    [
      'circle',
      { objectKind: 'circle', radius: 5, centerX: 1, centerY: 2 },
      'Radius'
    ],
    [
      'ellipse',
      {
        objectKind: 'ellipse',
        radiusX: 8,
        radiusY: 4,
        centerX: 0,
        centerY: 0,
        rotationDeg: 0
      },
      'Radius X'
    ],
    ['point', { objectKind: 'point', x: 3, y: 4 }, 'X'],
    ['text', TEXT_OBJECT, 'Em size']
  ];

  it.each(KINDS)(
    'does not apply an untouched %s, by click or Enter',
    async (_kind, data, label) => {
      const onApply = vi.fn();
      const user = userEvent.setup();
      render(
        <SketchEntityEditor
          data={data}
          scope={{}}
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const apply = screen.getByRole('button', { name: /apply/i });
      expect(apply).toBeDisabled();
      await user.click(apply);
      await user.type(screen.getByLabelText(label), '{Enter}');
      expect(onApply).not.toHaveBeenCalled();
    }
  );

  it.each(KINDS)(
    'still applies a real %s edit exactly once',
    async (_kind, data, label) => {
      const onApply = vi.fn();
      const user = userEvent.setup();
      render(
        <SketchEntityEditor
          data={data}
          scope={{}}
          onApply={onApply}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const field = screen.getByLabelText(label);
      await user.clear(field);
      await user.type(field, '7');
      await user.click(screen.getByRole('button', { name: /apply/i }));
      expect(onApply).toHaveBeenCalledTimes(1);
    }
  );

  it('disables Apply again once a field is typed back to its stored value', async () => {
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={KINDS[0]![1]}
        scope={{}}
        onApply={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Point 2 Y');
    const apply = screen.getByRole('button', { name: /apply/i });
    await user.clear(field);
    await user.type(field, '57');
    expect(apply).toBeEnabled();
    await user.clear(field);
    await user.type(field, '61');
    expect(apply).toBeDisabled();
  });

  it('applies an expression that evaluates to the stored value', async () => {
    // A new expression is an authored change even when the geometry it
    // evaluates to is the same: it keeps driving the point.
    const onApply = vi.fn();
    const user = userEvent.setup();
    render(
      <SketchEntityEditor
        data={KINDS[0]![1]}
        scope={{ h: 61 }}
        onApply={onApply}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Point 2 Y');
    await user.clear(field);
    await user.type(field, 'h');
    await user.click(screen.getByRole('button', { name: /apply/i }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0]![0] as SketchObjectData;
    expect(applied.objectKind === 'spline' && applied.points[1]).toEqual({
      x: 30,
      y: 'h'
    });
  });
});
