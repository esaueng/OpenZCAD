import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SketchId } from '@openzcad/shared';
import { SheetMetalBendPanel } from './SheetMetalBendPanel';
import type { BendRow } from '../lib/inPlace/sheetMetal';

const LINE = { sketchId: 'sketch_1' as SketchId, entityId: 'ent_a' };

const ROW: BendRow = {
  id: 'b1',
  line: LINE,
  angle: 'a + 5',
  direction: 'up',
  position: 'centerline',
  radius: 2,
  saved: true
};

function panel(
  overrides: Partial<Parameters<typeof SheetMetalBendPanel>[0]> = {}
) {
  const props = {
    rows: [ROW],
    unitLabel: 'mm',
    units: 'mm' as const,
    shownUnits: 'mm' as const,
    scope: { t: 2 },
    evaluate: (text: string) =>
      Number.isFinite(Number(text))
        ? Number(text)
        : text === 'a + 5'
          ? 95
          : null,
    onOption: vi.fn(),
    onRefuse: vi.fn(),
    onRestore: vi.fn(),
    onRemove: vi.fn(),
    fold: 0,
    onFold: vi.fn(),
    fixedPoint: undefined,
    onClearFixed: vi.fn(),
    ...overrides
  };
  render(<SheetMetalBendPanel {...props} />);
  return props;
}

describe('SheetMetalBendPanel', () => {
  it('shows each row as stored, an expression as typed', () => {
    panel();
    expect(
      screen.getByRole('region', { name: 'Bend table' })
    ).toHaveTextContent('1 bend');
    expect(screen.getByLabelText('Bend 1 angle')).toHaveValue('a + 5');
    expect(screen.getByLabelText('Bend 1 inside radius (mm)')).toHaveValue('2');
    expect(screen.getByLabelText('Bend 1 K-factor')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Up' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByLabelText('Bend 1 position')).toHaveValue('centerline');
    expect(screen.getByText(/largest region stays fixed/)).toBeInTheDocument();
  });

  it('sets each field as a row option, and refuses what does not evaluate', async () => {
    const user = userEvent.setup();
    const props = panel();
    const angle = screen.getByLabelText('Bend 1 angle');
    await user.clear(angle);
    await user.type(angle, 'nope{Enter}');
    expect(angle).toHaveAttribute('aria-invalid', 'true');
    expect(props.onOption).not.toHaveBeenCalled();
    // Refused through the command, so Done waits (review finding 3).
    expect(props.onRefuse).toHaveBeenCalledWith(
      'bend.ent_a.angle',
      'Bend 1 angle: nope is not a number or a known expression.'
    );
    await user.keyboard('{Escape}');
    expect(props.onRestore).toHaveBeenCalledWith('bend.ent_a.angle');
    expect(angle).toHaveValue('a + 5');
    await user.clear(angle);
    await user.type(angle, 'nope{Enter}');
    await user.clear(angle);
    await user.type(angle, '45{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith('bend.ent_a.angle', '45');
    expect(props.onRestore).toHaveBeenLastCalledWith('bend.ent_a.angle');
    await user.click(screen.getByRole('button', { name: 'Down' }));
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.direction',
      'down'
    );
    // An override emptied goes back to the sheet's own.
    const radius = screen.getByLabelText('Bend 1 inside radius (mm)');
    await user.clear(radius);
    await user.tab();
    expect(props.onOption).toHaveBeenLastCalledWith('bend.ent_a.radius', '');
    await user.selectOptions(
      screen.getByLabelText('Bend 1 position'),
      'outside-mold-line'
    );
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.position',
      'outside-mold-line'
    );
    await user.click(screen.getByRole('button', { name: 'Remove Bend 1' }));
    expect(props.onRemove).toHaveBeenCalledWith(LINE);
  });

  it('moves the fold and puts the fixed region back', async () => {
    const user = userEvent.setup();
    const props = panel({ fixedPoint: [3, 4], rows: [] });
    expect(
      screen.getByRole('region', { name: 'Bend table' })
    ).toHaveTextContent('No bends');
    expect(
      screen.getByText(/Fixed where clicked \(3, 4\)/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Largest' }));
    expect(props.onClearFixed).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Fold preview'), {
      target: { value: '40' }
    });
    expect(props.onFold).toHaveBeenCalledWith(40);
  });
});

describe('SheetMetalBendPanel: a row whose line is gone', () => {
  it('stays, says so, and is removed on purpose', async () => {
    const user = userEvent.setup();
    const props = panel({ missingLines: new Set(['ent_a']) });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Bend 1: its line is gone from the sketch'
    );
    await user.click(screen.getByRole('button', { name: 'Remove Bend 1' }));
    expect(props.onRemove).toHaveBeenCalledWith(LINE);
  });
});

describe('SheetMetalBendPanel: a refused field that is hidden', () => {
  it('gives its refusal up, so Done is not held by a value nobody sees (re-check)', async () => {
    const user = userEvent.setup();
    const withRelief = (shape: 'rectangular' | 'none'): BendRow => ({
      ...ROW,
      relief: { shape, width: 3 }
    });
    const props = {
      unitLabel: 'mm',
      units: 'mm' as const,
      shownUnits: 'mm' as const,
      scope: {},
      evaluate: (text: string) =>
        Number.isFinite(Number(text)) ? Number(text) : null,
      onOption: vi.fn(),
      onRefuse: vi.fn(),
      onRestore: vi.fn(),
      onRemove: vi.fn(),
      fold: 0,
      onFold: vi.fn(),
      fixedPoint: undefined,
      onClearFixed: vi.fn()
    };
    const { rerender } = render(
      <SheetMetalBendPanel {...props} rows={[withRelief('rectangular')]} />
    );
    const width = screen.getByLabelText('Bend 1 relief width (mm)');
    await user.clear(width);
    await user.type(width, 'nope{Enter}');
    expect(props.onRefuse).toHaveBeenCalledWith(
      'bend.ent_a.reliefWidth',
      expect.stringContaining('nope')
    );
    expect(props.onRestore).not.toHaveBeenCalled();
    // No relief hides the width field with its refused draft.
    rerender(<SheetMetalBendPanel {...props} rows={[withRelief('none')]} />);
    expect(
      screen.queryByLabelText('Bend 1 relief width (mm)')
    ).not.toBeInTheDocument();
    expect(props.onRestore).toHaveBeenCalledWith('bend.ent_a.reliefWidth');
    // Shown again, a valid entry and Escape both release, unconditionally.
    rerender(
      <SheetMetalBendPanel {...props} rows={[withRelief('rectangular')]} />
    );
    props.onRestore.mockClear();
    const shown = screen.getByLabelText('Bend 1 relief width (mm)');
    await user.clear(shown);
    await user.type(shown, '4{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.reliefWidth',
      '4'
    );
    expect(props.onRestore).toHaveBeenCalledWith('bend.ent_a.reliefWidth');
    props.onRestore.mockClear();
    shown.focus();
    await user.keyboard('{Escape}');
    expect(props.onRestore).toHaveBeenCalledWith('bend.ent_a.reliefWidth');
  });
});

describe('SheetMetalBendPanel: lengths in the display unit (#2159)', () => {
  const RELIEF_ROW: BendRow = {
    ...ROW,
    radius: 3,
    relief: { shape: 'obround', width: 3, extension: 2.5 }
  };
  const inches = () =>
    panel({
      rows: [RELIEF_ROW],
      unitLabel: 'in',
      units: 'mm',
      shownUnits: 'inch'
    });

  it('shows a millimetre bend’s lengths in inches, labelled in', () => {
    inches();
    expect(screen.getByLabelText('Bend 1 inside radius (in)')).toHaveValue(
      '0.118'
    );
    expect(screen.getByLabelText('Bend 1 relief width (in)')).toHaveValue(
      '0.118'
    );
    expect(screen.getByLabelText('Bend 1 relief extension (in)')).toHaveValue(
      '0.098'
    );
    // The angle and K-factor have no length unit to follow.
    expect(screen.getByLabelText('Bend 1 angle')).toHaveValue('a + 5');
  });

  it('stores an inch entry as millimetres, an expression as typed', async () => {
    const user = userEvent.setup();
    const props = inches();
    const width = screen.getByLabelText('Bend 1 relief width (in)');
    await user.clear(width);
    await user.type(width, '0.125{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.reliefWidth',
      '3.175'
    );
    const extension = screen.getByLabelText('Bend 1 relief extension (in)');
    await user.clear(extension);
    await user.type(extension, '4 mm{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.reliefExtension',
      '4'
    );
    const radius = screen.getByLabelText('Bend 1 inside radius (in)');
    await user.clear(radius);
    await user.type(radius, '2 * t{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.radius',
      '2 * t'
    );
    await user.clear(radius);
    await user.type(radius, 'nope{Enter}');
    expect(props.onRefuse).toHaveBeenLastCalledWith(
      'bend.ent_a.radius',
      'Bend 1 inside radius (in): nope is not a number or a known expression.'
    );
  });

  it('rounds as the Options lengths do, and takes the rounded text typed in (review)', async () => {
    const user = userEvent.setup();
    const props = panel({
      rows: [{ ...RELIEF_ROW, radius: 2.018 }],
      unitLabel: 'in',
      units: 'mm',
      shownUnits: 'inch'
    });
    // 2.018 mm reads 2.02 mm in Options, so 0.08 in, not 0.079.
    const radius = screen.getByLabelText('Bend 1 inside radius (in)');
    expect(radius).toHaveValue('0.08');
    // 3 mm reads 0.118 in: 0.118 typed in is 2.9972 mm, a new entry.
    const width = screen.getByLabelText('Bend 1 relief width (in)');
    await user.clear(width);
    await user.type(width, '0.118{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.reliefWidth',
      String(0.118 * 25.4)
    );
  });

  it('takes the rounded text pasted over itself as a new entry (re-check)', async () => {
    const user = userEvent.setup();
    const props = inches();
    const width = screen.getByLabelText('Bend 1 relief width (in)');
    await user.tripleClick(width);
    await user.paste('0.118');
    expect(width).toHaveValue('0.118');
    await user.keyboard('{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith(
      'bend.ent_a.reliefWidth',
      String(0.118 * 25.4)
    );
  });

  it('shows the value again after an entry that stores what it held (review)', async () => {
    const user = userEvent.setup();
    const props = inches();
    const radius = screen.getByLabelText('Bend 1 inside radius (in)');
    await user.clear(radius);
    await user.type(radius, '3 mm{Enter}');
    expect(props.onOption).toHaveBeenLastCalledWith('bend.ent_a.radius', '3');
    await user.tab();
    expect(radius).toHaveValue('0.118');
  });

  it('gives a refusal up when the display unit replaces its draft (review)', async () => {
    const user = userEvent.setup();
    const props = {
      rows: [RELIEF_ROW],
      unitLabel: 'mm',
      units: 'mm' as const,
      shownUnits: 'mm' as const,
      scope: {},
      evaluate: () => null,
      onOption: vi.fn(),
      onRefuse: vi.fn(),
      onRestore: vi.fn(),
      onRemove: vi.fn(),
      fold: 0,
      onFold: vi.fn(),
      fixedPoint: undefined,
      onClearFixed: vi.fn()
    };
    const { rerender } = render(<SheetMetalBendPanel {...props} />);
    const radius = screen.getByLabelText('Bend 1 inside radius (mm)');
    await user.clear(radius);
    await user.type(radius, 'nope{Enter}');
    expect(props.onRefuse).toHaveBeenCalledWith(
      'bend.ent_a.radius',
      expect.stringContaining('nope')
    );
    expect(props.onRestore).not.toHaveBeenCalled();
    rerender(
      <SheetMetalBendPanel {...props} unitLabel="in" shownUnits="inch" />
    );
    const shown = screen.getByLabelText('Bend 1 inside radius (in)');
    expect(shown).toHaveValue('0.118');
    expect(shown).not.toHaveAttribute('aria-invalid');
    expect(props.onRestore).toHaveBeenCalledWith('bend.ent_a.radius');
  });

  it('leaves stored lengths untouched when nothing is edited', async () => {
    const user = userEvent.setup();
    const props = inches();
    // Into and out of every length field, and Enter on each: the rounded
    // inches shown are never read back as a millimetre drift.
    for (const label of [
      'Bend 1 inside radius (in)',
      'Bend 1 relief width (in)',
      'Bend 1 relief extension (in)'
    ]) {
      await user.click(screen.getByLabelText(label));
      await user.keyboard('{Enter}');
      await user.tab();
    }
    // No option is set, so the row keeps its stored 3 and 2.5 mm exactly.
    expect(props.onOption).not.toHaveBeenCalled();
    expect(props.onRefuse).not.toHaveBeenCalled();
  });
});
