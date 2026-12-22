import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  DrawingNumberField,
  drawingFieldText,
  modelLengthFieldProps
} from './DrawingNumberField';

/** A field over a stored value that `accept` decides whether to keep. */
function Field(props: {
  initial: number;
  accept?: (value: number) => boolean;
  onCommit?: (value: number) => void;
  field?: ReturnType<typeof modelLengthFieldProps>;
}) {
  const [value, setValue] = useState(props.initial);
  return (
    <DrawingNumberField
      label="Cut at Z (mm)"
      value={value}
      disabled={false}
      {...(props.field ?? modelLengthFieldProps('mm', 'mm'))}
      onCommit={(next) => {
        props.onCommit?.(next);
        if (props.accept?.(next) ?? true) setValue(next);
      }}
    />
  );
}

const input = () => screen.getByLabelText<HTMLInputElement>('Cut at Z (mm)');

describe('DrawingNumberField', () => {
  it('shows a precise cut as it is, and commits nothing on a focus change alone (#2215)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Field initial={3.96} onCommit={onCommit} />);
    expect(input().value).toBe('3.96');
    await user.click(input());
    await user.tab();
    await user.click(input());
    await user.keyboard('{Enter}');
    expect(onCommit).not.toHaveBeenCalled();
    // Typed back as it shows: still nothing.
    await user.clear(input());
    await user.type(input(), '3.960{Enter}');
    expect(onCommit).not.toHaveBeenCalled();
    // A rounded inch field does not round the stored cut either.
    render(
      <DrawingNumberField
        label="Inch cut"
        value={3.96}
        disabled={false}
        {...modelLengthFieldProps('mm', 'inch')}
        onCommit={onCommit}
      />
    );
    const inch = screen.getByLabelText<HTMLInputElement>('Inch cut');
    expect(inch.value).toBe('0.155906');
    await user.click(inch);
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('drops a cleared entry and keeps the value, but commits an explicit zero (#2224)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Field initial={-3} onCommit={onCommit} />);
    await user.clear(input());
    expect(input().value).toBe('');
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe('-3');
    await user.clear(input());
    await user.type(input(), '0');
    await user.tab();
    expect(onCommit).toHaveBeenCalledWith(0);
    expect(input().value).toBe('0');
  });

  it('shows the stored value again when the document refuses an edit (#2227)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Field initial={26} accept={() => false} onCommit={onCommit} />);
    await user.clear(input());
    await user.type(input(), '15{Enter}');
    expect(onCommit).toHaveBeenCalledWith(15);
    expect(input().value).toBe('26');
    await user.tab();
    expect(input().value).toBe('26');
  });

  it('takes a decimal comma, and keeps an entry it cannot read with the reason', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<Field initial={3} onCommit={onCommit} />);
    await user.clear(input());
    await user.type(input(), '2,5{Enter}');
    expect(onCommit).toHaveBeenLastCalledWith(2.5);
    expect(input().value).toBe('2.5');
    // One thousand two hundred, or 1.234? Not guessed at.
    await user.clear(input());
    await user.type(input(), '1,234');
    await user.tab();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(input().value).toBe('1,234');
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(input()).toHaveAccessibleDescription(/1\.234 or 1234/);
  });

  it('shows and takes a millimetre length in inches (#2231)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(
      <Field
        initial={3.96}
        onCommit={onCommit}
        field={modelLengthFieldProps('mm', 'inch')}
      />
    );
    // An arrow key nudges what the field shows, in its own unit.
    await user.click(input());
    await user.keyboard('{ArrowUp}');
    expect(input().value).toBe('0.175906');
    await user.clear(input());
    await user.type(input(), '0.5{Enter}');
    expect(onCommit).toHaveBeenCalledWith(12.7);
    expect(input().value).toBe('0.5');
  });

  it('nudges a metre length by half a millimetre, not half a metre (#2232)', async () => {
    const user = userEvent.setup();
    expect(modelLengthFieldProps('m', 'm')).toMatchObject({
      scale: 1,
      step: 0.0005
    });
    expect(modelLengthFieldProps('mm', 'mm').step).toBe(0.5);
    expect(modelLengthFieldProps('inch', 'inch').step).toBe(0.02);
    render(<Field initial={0.00396} field={modelLengthFieldProps('m', 'm')} />);
    expect(input().value).toBe('0.00396');
    await user.click(input());
    await user.keyboard('{ArrowDown}');
    expect(input().value).toBe('0.00346');
  });

  it('commits an explicit zero over a value that shows as zero (review of #2462)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    // A paper field to one decimal: a stored 0.04 shows as 0.0.
    render(
      <DrawingNumberField
        label="Centre X (mm)"
        value={0.04}
        disabled={false}
        onCommit={onCommit}
      />
    );
    const field = screen.getByLabelText<HTMLInputElement>('Centre X (mm)');
    expect(field.value).toBe('0.0');
    // Through it without typing: nothing.
    await user.click(field);
    await user.tab();
    await user.click(field);
    await user.keyboard('{Enter}');
    expect(onCommit).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, '0{Enter}');
    expect(onCommit).toHaveBeenCalledWith(0);
  });

  it('reads a value typed as it shows in another unit as the stored value (review of #2462)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    // An inch cut shown in millimetres: 0.3 in reads 7.62.
    render(
      <Field
        initial={0.2}
        onCommit={onCommit}
        field={modelLengthFieldProps('inch', 'mm')}
      />
    );
    await user.clear(input());
    await user.type(input(), '7.62{Enter}');
    // Converted exactly: a float off 0.3, which the section's length
    // tolerance reads as 0.3.
    expect(onCommit).toHaveBeenCalledWith(7.62 / 25.4);
    expect(input().value).toBe('7.62');
    // Typed again as it shows: nothing.
    await user.clear(input());
    await user.type(input(), '7.62{Enter}');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('commits nothing for the text it shows typed back in another unit (review of #2462)', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    // A millimetre cut shown in inches; converted back, the text it shows
    // is not the stored value (to twelve digits it is 1000001.13578).
    render(
      <Field
        initial={1000001.1357824}
        onCommit={onCommit}
        field={modelLengthFieldProps('mm', 'inch')}
      />
    );
    expect(input().value).toBe('39370.123456');
    await user.clear(input());
    await user.type(input(), '39370.123456{Enter}');
    await user.clear(input());
    await user.type(input(), '39370.123456');
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
    // Another value converts exactly.
    await user.clear(input());
    await user.type(input(), '39370.12345{Enter}');
    expect(onCommit).toHaveBeenCalledWith(
      39370.12345 / modelLengthFieldProps('mm', 'inch').scale
    );
  });

  it('commits a typed value to the field it was typed in as that field goes (review of #2462)', async () => {
    const user = userEvent.setup();
    const commits: [string, number][] = [];
    function Sections() {
      const [target, setTarget] = useState('A');
      return (
        <>
          <button type="button" onPointerDown={() => setTarget('B')}>
            B
          </button>
          <DrawingNumberField
            key={target}
            label="Cut at Z (mm)"
            value={target === 'A' ? 3.96 : 12}
            disabled={false}
            {...modelLengthFieldProps('mm', 'mm')}
            onCommit={(value) => commits.push([target, value])}
          />
        </>
      );
    }
    render(<Sections />);
    await user.clear(input());
    await user.type(input(), '6');
    await user.click(screen.getByRole('button', { name: 'B' }));
    expect(commits).toEqual([['A', 6]]);
    expect(input().value).toBe('12');
  });

  it('drops a value still typed as it goes when what it edits went (review of #2462)', async () => {
    const user = userEvent.setup();
    const commits: number[] = [];
    let here = true;
    function Section(props: { shown: boolean }) {
      return props.shown ? (
        <DrawingNumberField
          label="Cut at Z (mm)"
          value={3}
          disabled={false}
          {...modelLengthFieldProps('mm', 'mm')}
          canCommitOnLeave={() => here}
          onCommit={(value) => commits.push(value)}
        />
      ) : null;
    }
    const { rerender } = render(<Section shown />);
    await user.clear(input());
    await user.type(input(), '6');
    // An undo takes the view away while the value is still typed.
    here = false;
    rerender(<Section shown={false} />);
    expect(commits).toEqual([]);
    // While it is still there, the value commits as the field goes.
    here = true;
    rerender(<Section shown />);
    await user.clear(input());
    await user.type(input(), '7');
    rerender(<Section shown={false} />);
    expect(commits).toEqual([7]);
  });

  it('writes a value without float noise or a negative zero', () => {
    expect(drawingFieldText(0.1 + 0.2, 4, true)).toBe('0.3');
    expect(drawingFieldText(-0.00001, 4, true)).toBe('0');
    expect(drawingFieldText(113.4321, 1, false)).toBe('113.4');
  });
});
