import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { toBodyId, type ParameterNode } from '@openzcad/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisplayUnitsProvider } from '../lib/displayUnits';
import { fieldOwnsUndo } from '../lib/exactEntryShortcut';
import { AddParameterRow, ParameterRow } from './ParameterRows';

function parameter(expression: string): ParameterNode {
  return {
    id: 'node_width',
    parentId: null,
    revisionId: null,
    kind: 'parameter',
    parameterId: 'parameter_width',
    name: 'width',
    expression,
    value: 80
  } as ParameterNode;
}

// J3: Enter blurred the field, so focus fell to <body> and the next Tab
// started over from the top of the page.
describe('ParameterRow Enter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('commits once and keeps the caret in the field, its text selected', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    const { rerender } = render(
      <ParameterRow parameter={parameter('80')} value={80} onSet={onSet} />
    );
    const field = screen.getByLabelText<HTMLInputElement>(
      'Expression for width'
    );
    await user.clear(field);
    await user.type(field, '95');
    // Typing is the field's to undo; the committed value is the document's.
    expect(field).not.toHaveAttribute('data-settled');
    await user.keyboard('{Enter}');
    expect(onSet).toHaveBeenCalledExactlyOnceWith('width', '95');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('data-settled');
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 2]);

    // The document's own undo reaches the field while the caret is in it.
    rerender(
      <ParameterRow parameter={parameter('95')} value={95} onSet={onSet} />
    );
    rerender(
      <ParameterRow parameter={parameter('80')} value={80} onSet={onSet} />
    );
    expect(field).toHaveValue('80');
    await user.tab();
    expect(onSet).toHaveBeenCalledTimes(1);
  });

  it('keeps what was typed when the field is left before the model answers', async () => {
    const user = userEvent.setup();
    let answer: (refusal: string | null) => void = () => undefined;
    const onSet = vi.fn(
      () => new Promise<string | null>((resolve) => (answer = resolve))
    );
    render(
      <ParameterRow parameter={parameter('80')} value={80} onSet={onSet} />
    );
    const field = screen.getByLabelText('Expression for width');
    await user.clear(field);
    await user.type(field, '95{Enter}');
    await user.tab();
    expect(field).toHaveValue('95');
    expect(onSet).toHaveBeenCalledTimes(1);
    answer('width must be at most 90 mm.');
    expect(await screen.findByRole('alert')).toHaveTextContent('at most 90 mm');
    expect(field).toHaveValue('95');
  });

  it.each([
    ['text that does not read', '1,234', null],
    ['a value the model refuses', '1/0', 'It has no result.']
  ])('leaves undo with a field that holds %s', async (_, typed, refusal) => {
    // Undo went to the document: it took back the last modeling step and left
    // the refused text standing.
    const user = userEvent.setup();
    const onSet = vi.fn(async () => refusal);
    render(
      <ParameterRow parameter={parameter('80')} value={80} onSet={onSet} />
    );
    const field = screen.getByLabelText<HTMLInputElement>(
      'Expression for width'
    );
    await user.clear(field);
    await user.type(field, `${typed}{Enter}`);
    await screen.findByRole('alert');
    expect(field).toHaveFocus();
    expect(field).toHaveValue(typed);
    expect(fieldOwnsUndo(field)).toBe(true);
    // Enter again on the same text changes nothing about that.
    await user.keyboard('{Enter}');
    expect(field).toHaveValue(typed);
    expect(fieldOwnsUndo(field)).toBe(true);
    // Given up, it holds the committed value again.
    await user.keyboard('{Escape}{Enter}');
    expect(field).toHaveValue('80');
    expect(fieldOwnsUndo(field)).toBe(false);
  });

  it('still lets go of the field under a finger, whose keyboard covers the model', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query === '(hover: none) and (pointer: coarse)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    );
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    render(
      <ParameterRow parameter={parameter('80')} value={80} onSet={onSet} />
    );
    const field = screen.getByLabelText('Expression for width');
    await user.clear(field);
    await user.type(field, '95{Enter}');
    expect(onSet).toHaveBeenCalledExactlyOnceWith('width', '95');
    expect(field).not.toHaveFocus();
  });
});

describe('ParameterRow evaluated value', () => {
  it('shows the expression identifier when it adds information to the readable label', () => {
    const props = {
      readableName: true,
      parameter: parameter('80'),
      value: 80,
      onSet: vi.fn(),
      onDelete: vi.fn()
    };
    const { container, rerender } = render(<ParameterRow {...props} />);
    expect(screen.getByText('width')).toBeVisible();
    // Where nothing is named or removed it is a label, in sentence case.
    rerender(<ParameterRow {...props} onDelete={undefined} />);
    expect(screen.getByText('Width')).toBeVisible();
    rerender(
      <ParameterRow
        {...props}
        parameter={{ ...props.parameter, name: 'Width' }}
      />
    );
    expect(screen.getByText('Width')).toBeVisible();
    expect(container.querySelector('.param-readable-name code')).toBeNull();
    rerender(
      <ParameterRow
        {...props}
        parameter={{ ...props.parameter, name: 'mount_inset' }}
      />
    );
    expect(screen.getByText('Mount inset')).toBeVisible();
    expect(
      container.querySelector('.param-readable-name code')
    ).toHaveTextContent('mount_inset');
  });

  it('mounts binding choices on demand and preserves the stored selection across closing', async () => {
    const user = userEvent.setup();
    const configure = vi.fn();
    const a = toBodyId('body-a');
    const b = toBodyId('body-b');
    const toggle = { ...parameter('0'), toggle: { bodyIds: [a] } };
    const props = {
      parameter: toggle,
      value: 0,
      onSet: vi.fn(),
      onConfigureToggle: configure,
      bodies: [
        { bodyId: a, name: 'Part A' },
        { bodyId: b, name: 'Part B' }
      ]
    };
    const { container, rerender } = render(<ParameterRow {...props} />);
    expect(container.querySelector('.param-body-choices')).toBeNull();
    await user.click(screen.getByText('Bodies (1)'));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Part A' })).toBeChecked()
    );
    await user.click(screen.getByRole('checkbox', { name: 'Part B' }));
    expect(configure).toHaveBeenCalledWith('width', [a, b]);
    rerender(
      <ParameterRow
        {...props}
        parameter={{ ...toggle, toggle: { bodyIds: [a, b] } }}
      />
    );
    await user.click(screen.getByText('Bodies (2)'));
    await waitFor(() =>
      expect(container.querySelector('.param-body-choices')).toBeNull()
    );
    await user.click(screen.getByText('Bodies (2)'));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Part A' })).toBeChecked()
    );
    expect(screen.getByRole('checkbox', { name: 'Part B' })).toBeChecked();
  });

  it('hides a readout that repeats the canonical expression', () => {
    const { container } = render(
      <ParameterRow parameter={parameter('80')} value={80} onSet={vi.fn()} />
    );

    // The cell stays, empty, so the buttons after it keep their tracks.
    expect(container.querySelector('.param-value')).toBeEmptyDOMElement();
  });

  it('shows the evaluated value for an expression', () => {
    render(
      <ParameterRow
        parameter={parameter('plate_t + 4')}
        value={12}
        onSet={vi.fn()}
      />
    );

    expect(screen.getByText('12')).toHaveClass('param-value');
  });

  it('shows an error when the expression cannot be evaluated', () => {
    render(
      <ParameterRow
        parameter={parameter('missing + 4')}
        value={undefined}
        onSet={vi.fn()}
      />
    );

    expect(screen.getByText('err')).toHaveClass('param-value', 'error');
  });
});

describe('ParameterRow Tweak exposure', () => {
  it('reports the opposite state when the eye is clicked', () => {
    const onExpose = vi.fn();
    const { rerender } = render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onExpose={onExpose}
        exposedInTweak
      />
    );

    const hide = screen.getByRole('button', {
      name: 'Hide width in Tweak mode'
    });
    expect(hide).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(hide);
    expect(onExpose).toHaveBeenCalledWith('width', false);

    rerender(
      <ParameterRow
        parameter={{ ...parameter('80'), exposed: false }}
        value={80}
        onSet={vi.fn()}
        onExpose={onExpose}
        exposedInTweak={false}
      />
    );
    const show = screen.getByRole('button', {
      name: 'Show width in Tweak mode'
    });
    expect(show).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(show);
    expect(onExpose).toHaveBeenLastCalledWith('width', true);
  });
});

describe('parameter rename', () => {
  it('renames from the parameter row and trims the new name', async () => {
    const onRename = vi.fn().mockReturnValue(null);
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onRename={onRename}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Rename parameter width' })
    );
    const input = screen.getByRole('textbox', {
      name: 'Rename parameter width'
    });
    fireEvent.change(input, { target: { value: ' plate_width ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).toHaveBeenCalledWith('width', 'plate_width');
  });

  it('keeps the editor open and reports a refused rename', async () => {
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onRename={vi.fn().mockReturnValue('That name already exists.')}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Rename parameter width' })
    );
    const input = screen.getByRole('textbox', {
      name: 'Rename parameter width'
    });
    fireEvent.change(input, { target: { value: 'height' } });
    fireEvent.blur(input);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That name already exists. No change applied.'
    );
    expect(
      screen.getByRole('textbox', { name: 'Rename parameter width' })
    ).toHaveValue('height');
  });
});

describe('on/off parameter controls', () => {
  it('renders an accessible switch and follows undo/collaborator values', () => {
    const onSet = vi.fn();
    const toggle = {
      ...parameter('1'),
      name: 'show_text',
      toggle: { bodyIds: [] }
    };
    const { rerender } = render(
      <ParameterRow parameter={toggle} value={1} onSet={onSet} />
    );
    const control = screen.getByRole('switch', { name: 'Toggle show_text' });
    expect(control).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(control);
    expect(onSet).toHaveBeenCalledWith('show_text', '0');
    rerender(
      <ParameterRow
        parameter={{ ...toggle, expression: '0' }}
        value={0}
        onSet={onSet}
      />
    );
    expect(control).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(control);
    expect(onSet).toHaveBeenLastCalledWith('show_text', '1');
  });

  it('creates a switch with the chosen bodies rather than a numeric expression', () => {
    const onSet = vi.fn();
    const configure = vi.fn();
    render(
      <AddParameterRow
        onSet={onSet}
        onConfigureToggle={configure}
        bodies={[{ bodyId: 'body_text' as never, name: 'Text' }]}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'On/off' }));
    fireEvent.change(screen.getByLabelText('New parameter name'), {
      target: { value: 'show_text' }
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add parameter' }));
    expect(configure).toHaveBeenCalledWith('show_text', ['body_text']);
    expect(onSet).not.toHaveBeenCalled();
  });
});

describe('ParameterRow type picker (F05)', () => {
  it('sets the quantity and shows a refusal', async () => {
    const onSetQuantity = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        'Feature "Block" uses "width": expected a length.'
      );
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={onSetQuantity}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    expect(picker).toHaveValue('unitless');
    fireEvent.change(picker, { target: { value: 'length' } });
    expect(onSetQuantity).toHaveBeenLastCalledWith('width', 'length');
    fireEvent.change(picker, { target: { value: 'angle' } });
    expect(onSetQuantity).toHaveBeenLastCalledWith('width', 'angle');
    expect(
      await screen.findByText(/uses "width": expected a length/)
    ).toBeInTheDocument();
  });

  it('clears a refusal on the next choice and ignores a superseded answer', async () => {
    let answerFirst: (value: string | null) => void = () => {};
    const onSetQuantity = vi
      .fn()
      .mockResolvedValueOnce('No: Feature "Block" uses "width".')
      .mockImplementationOnce(
        () => new Promise<string | null>((resolve) => (answerFirst = resolve))
      )
      .mockResolvedValueOnce(null);
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={onSetQuantity}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    fireEvent.change(picker, { target: { value: 'angle' } });
    expect(await screen.findByText(/No: Feature "Block"/)).toBeInTheDocument();
    // A new choice clears it at once.
    fireEvent.change(picker, { target: { value: 'number' } });
    expect(screen.queryByText(/No: Feature "Block"/)).toBeNull();
    // A later choice lands first; the slow refusal of the earlier one is
    // stale and never shows.
    fireEvent.change(picker, { target: { value: 'length' } });
    await Promise.resolve();
    answerFirst('Late refusal');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Late refusal')).toBeNull();
  });

  it('drops a refusal and an in-flight answer when undo retypes it', async () => {
    let answer: (value: string | null) => void = () => {};
    const onSetQuantity = vi
      .fn()
      .mockResolvedValueOnce('No: Feature "Block" uses "width".')
      .mockImplementationOnce(
        () => new Promise<string | null>((resolve) => (answer = resolve))
      );
    const props = {
      value: 80,
      onSet: vi.fn(),
      onSetQuantity,
      table: 'width:=80'
    };
    const { rerender } = render(
      <ParameterRow parameter={parameter('80')} {...props} />
    );
    const picker = screen.getByLabelText('Type of width');
    fireEvent.change(picker, { target: { value: 'angle' } });
    expect(await screen.findByText(/No: Feature "Block"/)).toBeInTheDocument();
    // Undo or a collaborator types it as a length; no expression changed.
    const typed = { ...parameter('80'), quantity: 'length' as const };
    rerender(<ParameterRow parameter={typed} {...props} />);
    expect(screen.queryByText(/No: Feature "Block"/)).toBeNull();
    expect(picker).toHaveValue('length');
    // A choice in flight across a retype answers the old type: ignored.
    fireEvent.change(picker, { target: { value: 'number' } });
    rerender(
      <ParameterRow
        parameter={{ ...typed, quantity: 'angle' as const }}
        {...props}
      />
    );
    answer('Late refusal');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Late refusal')).toBeNull();
  });

  it('carries an expression draft into a retype instead of dropping it', async () => {
    let answerExpression: (value: string | null) => void = () => {};
    const onSet = vi.fn(
      () =>
        new Promise<string | null>((resolve) => (answerExpression = resolve))
    );
    const onSetQuantity = vi.fn().mockResolvedValue(null);
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={onSet}
        onSetQuantity={onSetQuantity}
      />
    );
    const field = screen.getByDisplayValue('80');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '90' } });
    // Choosing a type blurs the field first: its commit starts...
    fireEvent.blur(field);
    expect(onSet).toHaveBeenCalledWith('width', '90');
    // ...and the retype carries the draft rather than the stored 80.
    fireEvent.change(screen.getByLabelText('Type of width'), {
      target: { value: 'length' }
    });
    expect(onSetQuantity).toHaveBeenLastCalledWith('width', 'length', '90');
    // The superseded expression commit's answer is dropped.
    answerExpression('Superseded by a newer edit.');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Superseded by a newer edit.')).toBeNull();
  });

  it('puts the stored value back when the type changes under text it cannot read', async () => {
    // The reason went with the choice and the text stayed: 1,234 stood in the
    // field as if the model held it.
    const onSetQuantity = vi.fn().mockResolvedValue(null);
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={onSetQuantity}
      />
    );
    const field = screen.getByLabelText('Expression for width');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '1,234' } });
    fireEvent.blur(field);
    expect(screen.getByRole('alert')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Type of width'), {
      target: { value: 'length' }
    });
    expect(onSetQuantity).toHaveBeenLastCalledWith('width', 'length');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field).toHaveValue('80');
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('carries a refused value into the type that may take it', async () => {
    const onSetQuantity = vi
      .fn()
      .mockResolvedValueOnce('expected a length')
      .mockResolvedValueOnce(null);
    render(
      <ParameterRow
        parameter={{ ...parameter('80'), quantity: 'number' }}
        value={80}
        onSet={vi.fn(async () => 'expected a number without units')}
        onSetQuantity={onSetQuantity}
      />
    );
    const field = screen.getByLabelText('Expression for width');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '32,5 deg' } });
    fireEvent.blur(field);
    expect(await screen.findByRole('alert')).toHaveTextContent('without units');
    // Refused by this type too, it still says so beside what it refuses.
    const picker = screen.getByLabelText('Type of width');
    fireEvent.change(picker, { target: { value: 'length' } });
    expect(onSetQuantity).toHaveBeenLastCalledWith(
      'width',
      'length',
      '32.5 deg'
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'expected a length'
    );
    expect(field).toHaveValue('32,5 deg');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(picker, { target: { value: 'angle' } });
    expect(onSetQuantity).toHaveBeenLastCalledWith(
      'width',
      'angle',
      '32.5 deg'
    );
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('renders a stored type it does not know without crashing', () => {
    render(
      <ParameterRow
        parameter={
          { ...parameter('80'), quantity: 'mass' } as unknown as ParameterNode
        }
        value={80}
        onSet={vi.fn()}
        onSetQuantity={vi.fn()}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    expect(picker).toHaveValue('mass');
    expect(picker).toHaveAttribute(
      'aria-description',
      'mass. Its uses are checked as a mass.'
    );
    expect(picker.parentElement).toHaveTextContent('mass');
  });

  it('shows the type as a readable glyph beside a chevron, with full words in the list', () => {
    const { rerender } = render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={vi.fn()}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    const chip = picker.closest('.param-quantity-chip')!;
    // A bare "—" read as an empty value, not a type.
    expect(chip.querySelector('.param-quantity-glyph')).toHaveTextContent(
      /^any$/
    );
    expect(chip.querySelector('svg')).not.toBeNull();
    expect(chip).not.toHaveClass('suggested');
    expect(
      screen.getAllByRole('option').map((option) => option.textContent)
    ).toEqual(['Unitless (any use)', 'Length', 'Angle', 'Number']);
    expect(picker).toHaveAttribute(
      'aria-description',
      'Unitless. A plain number: it takes the unit of each field that uses it.'
    );
    // The row's own title must not show under the picker's tooltip.
    expect(picker).toHaveAttribute('title', '');
    for (const [quantity, glyph, description] of [
      ['length', 'len', 'Length. Its uses are checked as a length.'],
      ['angle', '°', 'Angle. Its uses are checked as an angle.'],
      ['number', '#', 'Number. Its uses are checked as a number.']
    ] as const) {
      rerender(
        <ParameterRow
          parameter={{ ...parameter('80'), quantity }}
          value={80}
          onSet={vi.fn()}
          onSetQuantity={vi.fn()}
        />
      );
      expect(chip.querySelector('.param-quantity-glyph')).toHaveTextContent(
        glyph
      );
      expect(picker).toHaveAttribute('aria-description', description);
    }
  });

  it('calls an untyped parameter used only as a length Automatic', () => {
    // It read "10 mm" beside "Type: Unitless", with Length not chosen.
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        units="mm"
        measuresLength
        onSet={vi.fn()}
        onSetQuantity={vi.fn()}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    expect(picker).toHaveDisplayValue('Automatic (used as a length)');
    expect(picker).toHaveAttribute(
      'aria-description',
      'Automatic. Used as a length. Choose Length to have its uses checked as one.'
    );
    expect(screen.queryByText(/Unitless/)).toBeNull();
  });

  it('says what a number is in, beside the field and never in it', () => {
    const row = (props: Partial<ComponentProps<typeof ParameterRow>>) => (
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        units="inch"
        onSet={vi.fn()}
        {...props}
      />
    );
    const { container, rerender } = render(row({}));
    const cell = () => container.querySelector('.param-value')!.textContent;
    // Not known to be a length: a count would be mislabelled.
    expect(cell()).toBe('');
    rerender(row({ measuresLength: true }));
    expect(cell()).toBe('in');
    expect(screen.getByRole('textbox')).toHaveValue('80');
    rerender(row({ parameter: { ...parameter('80'), quantity: 'length' } }));
    expect(cell()).toBe('in');
    rerender(row({ parameter: { ...parameter('90'), quantity: 'angle' } }));
    expect(cell()).toBe('80°');
    rerender(row({ parameter: parameter('gap * 2'), measuresLength: true }));
    expect(cell()).toBe('80 in');
    // Beside a type picker the unit is the picker's own label.
    rerender(row({ measuresLength: true, onSetQuantity: vi.fn() }));
    expect(container.querySelector('.param-quantity-glyph')).toHaveTextContent(
      /^in$/
    );
  });

  it('says the stored unit beside the field when values are shown in another', () => {
    // Typing 4 under "3.15 in" stored 4 mm, with nothing to say so.
    const row = (props: Partial<ComponentProps<typeof ParameterRow>>) => (
      <DisplayUnitsProvider units="inch">
        <ParameterRow
          parameter={{ ...parameter('80'), quantity: 'length' }}
          value={80}
          units="mm"
          onSet={vi.fn()}
          {...props}
        />
      </DisplayUnitsProvider>
    );
    const inOwnUnit = { ...parameter('5 cm'), quantity: 'length' as const };
    const { container, rerender } = render(row({}));
    const text = (selector: string) =>
      container.querySelector(selector)!.textContent;
    expect(text('.param-value')).toBe('mm = 3.15 in');
    // Text that names its unit is not in millimeters.
    rerender(row({ parameter: inOwnUnit, value: 50 }));
    expect(text('.param-value')).toBe('1.969 in');
    rerender(row({ value: undefined }));
    expect(text('.param-value')).toBe('err');

    // Beside a picker the unit is its label, next to the field, and the
    // converted value follows: "80 mm 3.15 in", never "3.15 in mm".
    rerender(row({ onSetQuantity: vi.fn() }));
    const chip = container.querySelector('.param-quantity-chip')!;
    expect(text('.param-quantity-glyph')).toBe('mm');
    expect(chip.previousSibling?.textContent ?? '').toBe('');
    expect(chip.nextSibling).toHaveTextContent(/^3\.15 in$/);
    rerender(row({ parameter: inOwnUnit, value: 50, onSetQuantity: vi.fn() }));
    expect(text('.param-quantity-glyph')).toBe('len');

    // A touch row keeps the unit beside the field, the value under it.
    rerender(row({ frame: ({ children }) => <>{children(vi.fn())}</> }));
    expect(text('.param-unit')).toBe('mm');
    expect(text('.param-value-text')).toBe('3.15 in');
  });

  it('offers a suggestion on a unitless parameter without applying it', () => {
    const onSetQuantity = vi.fn();
    render(
      <ParameterRow
        parameter={parameter('80')}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={onSetQuantity}
        suggestedQuantity="length"
      />
    );
    const picker = screen.getByLabelText('Type of width');
    expect(picker).toHaveValue('unitless');
    expect(picker).toHaveClass('suggested');
    // Amber is explained three ways: the description a screen reader always
    // has, the option that is suggested, and the tooltip on hover or focus.
    expect(picker.closest('.param-quantity-chip')).toHaveClass('suggested');
    expect(picker).toHaveAttribute(
      'aria-description',
      'Unitless. Its uses expect a length. Choose Length to make it one.'
    );
    expect(
      screen.getByRole('option', { name: 'Length · suggested' })
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Angle' })).toBeInTheDocument();
    expect(onSetQuantity).not.toHaveBeenCalled();
  });

  it('explains the suggestion in a tooltip, and drops it once the type is set', async () => {
    const user = userEvent.setup();
    const props = { value: 80, onSet: vi.fn(), onSetQuantity: vi.fn() };
    const { rerender } = render(
      <ParameterRow
        parameter={parameter('80')}
        {...props}
        suggestedQuantity="length"
      />
    );
    const picker = screen.getByLabelText('Type of width');
    await user.hover(picker);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Type · Unitless');
    expect(tooltip).toHaveTextContent(
      'Its uses expect a length. Choose Length to make it one.'
    );
    // Typed, nothing is offered any more, whatever the suggestion says.
    rerender(
      <ParameterRow
        parameter={{ ...parameter('80'), quantity: 'length' }}
        {...props}
        suggestedQuantity="length"
      />
    );
    expect(picker).not.toHaveClass('suggested');
    expect(picker.closest('.param-quantity-chip')).not.toHaveClass('suggested');
    expect(screen.getByRole('option', { name: 'Length' })).toBeInTheDocument();
  });

  it('clears to unitless with null and is absent where retyping is not offered', () => {
    const onSetQuantity = vi.fn();
    const typed = { ...parameter('80'), quantity: 'length' } as ParameterNode;
    const { rerender } = render(
      <ParameterRow
        parameter={typed}
        value={80}
        onSet={vi.fn()}
        onSetQuantity={onSetQuantity}
      />
    );
    const picker = screen.getByLabelText('Type of width');
    expect(picker).toHaveValue('length');
    fireEvent.change(picker, { target: { value: 'unitless' } });
    expect(onSetQuantity).toHaveBeenLastCalledWith('width', null);
    rerender(<ParameterRow parameter={typed} value={80} onSet={vi.fn()} />);
    expect(screen.queryByLabelText('Type of width')).toBeNull();
  });
});

describe('new parameter form', () => {
  it('moves on from the name to the value it still needs', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn(async () => null);
    render(<AddParameterRow onSet={onSet} onConfigureToggle={vi.fn()} />);
    const name = screen.getByLabelText('New parameter name');
    // What the keyboard's key says is what it does.
    expect(name).toHaveAttribute('enterkeyhint', 'next');
    await user.type(name, 'width{Enter}');
    const expression = screen.getByLabelText('New parameter expression');
    expect(expression).toHaveFocus();
    expect(onSet).not.toHaveBeenCalled();
    await user.type(expression, '30');
    expect(name).toHaveAttribute('enterkeyhint', 'done');
    await user.type(name, '{Enter}');
    expect(onSet).toHaveBeenCalledExactlyOnceWith('width', '30');
  });

  it('adds an on/off parameter from its name, which is all it needs', async () => {
    const user = userEvent.setup();
    const configure = vi.fn();
    render(<AddParameterRow onSet={vi.fn()} onConfigureToggle={configure} />);
    await user.click(screen.getByRole('radio', { name: 'On/off' }));
    const name = screen.getByLabelText('New parameter name');
    expect(name).toHaveAttribute('enterkeyhint', 'done');
    await user.type(name, 'show_text{Enter}');
    expect(configure).toHaveBeenCalledExactlyOnceWith('show_text', []);
  });
});
