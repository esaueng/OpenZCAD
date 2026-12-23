import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  CommittedNumberInput,
  LiveNumberInput,
  NumberInput
} from './NumberInput';

function Plain(props: {
  initial: string;
  min?: number;
  max?: number;
  step?: number;
  whole?: boolean;
}) {
  const { initial, ...rest } = props;
  const [text, setText] = useState(initial);
  return (
    <NumberInput aria-label="Size" value={text} onText={setText} {...rest} />
  );
}

const field = () => screen.getByRole<HTMLInputElement>('spinbutton');

describe('NumberInput', () => {
  it('keeps every character typed, where a number input drops the comma', async () => {
    const user = userEvent.setup();
    render(<Plain initial="" min={0} />);
    await user.type(field(), '2,5');
    expect(field()).toHaveValue('2,5');
    expect(field()).toHaveAttribute('aria-valuenow', '2.5');
    // A text field: `type="number"` is what loses it.
    expect(field()).toHaveAttribute('type', 'text');
  });

  it('asks for the keyboard that has the keys its number needs', () => {
    const { unmount } = render(<Plain initial="1" min={0} />);
    expect(field()).toHaveAttribute('inputmode', 'decimal');
    unmount();
    const below = render(<Plain initial="1" />);
    // Neither decimal pad has a minus.
    expect(field()).toHaveAttribute('inputmode', 'text');
    below.unmount();
    render(<Plain initial="1" min={1} whole />);
    expect(field()).toHaveAttribute('inputmode', 'numeric');
  });

  it('steps with the arrow keys, within its bounds', async () => {
    const user = userEvent.setup();
    render(<Plain initial="0,2" min={0} max={0.35} step={0.1} />);
    await user.click(field());
    await user.keyboard('{ArrowUp}');
    // No binary tail: 0.2 + 0.1 is 0.30000000000000004.
    expect(field()).toHaveValue('0.3');
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(field()).toHaveValue('0.35');
    await user.clear(field());
    await user.keyboard('{ArrowUp}');
    expect(field()).toHaveValue('0.1');
    // An entry it cannot read is not stepped away.
    await user.clear(field());
    await user.type(field(), '1,234{ArrowUp}');
    expect(field()).toHaveValue('1,234');
  });
});

describe('LiveNumberInput', () => {
  function setup(props: { min?: number; max?: number; whole?: boolean } = {}) {
    const onValue = vi.fn();
    function Held() {
      const [value, setValue] = useState(6);
      return (
        <LiveNumberInput
          aria-label="Size"
          value={value}
          onValue={(next) => {
            onValue(next);
            setValue(next);
          }}
          {...props}
        />
      );
    }
    render(<Held />);
    return { onValue, user: userEvent.setup() };
  }

  it('applies a decimal comma as it is typed, and shows what it holds after', async () => {
    const { onValue, user } = setup();
    await user.clear(field());
    await user.type(field(), '-2,5');
    expect(field()).toHaveValue('-2,5');
    expect(onValue).toHaveBeenLastCalledWith(-2.5);
    await user.tab();
    expect(field()).toHaveValue('-2.5');
  });

  it('keeps an entry it cannot read, says why, and gives it up on Escape', async () => {
    const { onValue, user } = setup();
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    await user.clear(field());
    await user.type(field(), '1,234');
    // Nothing is said while it is on its way.
    expect(screen.queryByRole('alert')).toBeNull();
    await user.keyboard('{Enter}');
    // The 1.23 applied on the way to it is taken back.
    expect(onValue.mock.calls).toEqual([[1], [1], [1.2], [1.23], [6]]);
    onValue.mockClear();
    expect(screen.getByRole('alert')).toHaveTextContent('1.234 or 1234');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveValue('1,234');
    outer.mockClear();
    await user.keyboard('{Escape}');
    expect(outer).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', outer);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onValue).not.toHaveBeenCalled();
  });

  it('holds an entry outside the bounds without applying it', async () => {
    const { onValue, user } = setup({ min: 3, max: 64, whole: true });
    await user.clear(field());
    await user.type(field(), '65');
    expect(onValue.mock.calls).toEqual([[6]]);
    await user.clear(field());
    await user.type(field(), '7,5{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a whole number.'
    );
  });

  it.each([
    [{ min: 3, max: 64 }, '65', 'Enter 3 to 64.'],
    [{ min: 0 }, '-1', 'Enter 0 or more.'],
    [{ max: 5 }, '51', 'Enter 5 or less.']
  ])('refuses an entry outside %o on leaving it', async (bounds, text, why) => {
    const { onValue, user } = setup(bounds);
    await user.clear(field());
    await user.type(field(), text);
    // On its way it may still be anything.
    expect(screen.queryByRole('alert')).toBeNull();
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent(why);
    expect(field()).toHaveValue(text);
    // The digits applied on the way to it are taken back.
    if (onValue.mock.calls.length > 0)
      expect(onValue).toHaveBeenLastCalledWith(6);
    // The arrow keys step back within them.
    await user.click(field());
    await user.keyboard('{ArrowDown}');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes back to the last entry Enter applied', async () => {
    const { onValue, user } = setup();
    await user.clear(field());
    await user.type(field(), '30{Enter}');
    await user.type(field(), ',123{Enter}');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(onValue).toHaveBeenLastCalledWith(30);
  });

  /** A field over a value something else sets too, rounded as it is held. */
  function Shared({
    onValue,
    holds = (next) => next
  }: {
    onValue(next: number): void;
    holds?(next: number): number;
  }) {
    const [value, setValue] = useState(6);
    return (
      <>
        <LiveNumberInput
          aria-label="Size"
          value={value}
          onValue={(next) => {
            onValue(next);
            setValue(holds(next));
          }}
        />
        <button type="button" onClick={() => setValue(40)}>
          Elsewhere
        </button>
      </>
    );
  }

  it('gives an entry up to a value set elsewhere, refused or not', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Shared onValue={onValue} />);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    await user.clear(field());
    await user.type(field(), '1,234{Enter}');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    onValue.mockClear();
    fireEvent.click(elsewhere);
    expect(field()).toHaveValue('40');
    expect(field()).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).toBeNull();
    // Leaving the field, or Enter in it, writes nothing back over it.
    await user.keyboard('{Enter}');
    await user.tab();
    expect(onValue).not.toHaveBeenCalled();
    // An entry since is taken back to the new value, not to the first one.
    await user.clear(field());
    await user.type(field(), '1,234');
    await user.tab();
    expect(onValue).toHaveBeenLastCalledWith(40);
  });

  it('keeps an entry whose value comes back rounded', async () => {
    const user = userEvent.setup();
    render(
      <Shared onValue={vi.fn()} holds={(next) => Number(next.toFixed(9))} />
    );
    await user.clear(field());
    await user.type(field(), '0,12345678912');
    expect(field()).toHaveValue('0,12345678912');
  });
});

describe('CommittedNumberInput', () => {
  it('commits on Enter or on leaving, and null for an emptied field', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(
      <CommittedNumberInput aria-label="Size" shown="4" onCommit={onCommit} />
    );
    await user.click(field());
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
    await user.clear(field());
    await user.type(field(), '2,5{Enter}');
    expect(onCommit).toHaveBeenLastCalledWith(2.5);
    // The value it holds again: the parent did not take this one.
    expect(field()).toHaveValue('4');
    await user.clear(field());
    await user.tab();
    expect(onCommit).toHaveBeenLastCalledWith(null);
  });

  it('keeps an entry it cannot read, and Escape puts the old one back first', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(
      <CommittedNumberInput aria-label="Size" shown="4" onCommit={onCommit} />
    );
    await user.clear(field());
    await user.type(field(), '1,234');
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
    expect(field()).toHaveValue('1,234');
    expect(field()).toHaveAccessibleDescription(/1\.234 or 1234/);
    // Marked handled, so the sheet it stands in does not step back too.
    expect(fireEvent.keyDown(field(), { key: 'Escape' })).toBe(false);
    expect(field()).toHaveValue('4');
    expect(fireEvent.keyDown(field(), { key: 'Escape' })).toBe(true);
  });
});
