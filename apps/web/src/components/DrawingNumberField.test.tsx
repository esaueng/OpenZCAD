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
    expect(input().step).toBe('0.02');
    await user.clear(input());
    await user.type(input(), '0.5{Enter}');
    expect(onCommit).toHaveBeenCalledWith(12.7);
    expect(input().value).toBe('0.5');
  });

  it('nudges a metre length by half a millimetre, not half a metre (#2232)', () => {
    expect(modelLengthFieldProps('m', 'm')).toMatchObject({
      scale: 1,
      step: 0.0005
    });
    expect(modelLengthFieldProps('mm', 'mm').step).toBe(0.5);
    expect(modelLengthFieldProps('inch', 'inch').step).toBe(0.02);
    render(<Field initial={0.00396} field={modelLengthFieldProps('m', 'm')} />);
    expect(input().value).toBe('0.00396');
    expect(input().step).toBe('0.0005');
  });

  it('writes a value without float noise or a negative zero', () => {
    expect(drawingFieldText(0.1 + 0.2, 4, true)).toBe('0.3');
    expect(drawingFieldText(-0.00001, 4, true)).toBe('0');
    expect(drawingFieldText(113.4321, 1, false)).toBe('113.4');
  });
});
