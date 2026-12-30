import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ModelSlider from './ModelSlider';

const RAIL = 300;

/** Sizes 1 to 4 on a 300 px rail: a notch at 0, 100, 200 and 300. */
function setup(props: Partial<Parameters<typeof ModelSlider>[0]> = {}) {
  const changes: (number | string)[] = [];
  function Host({ disabled = false }) {
    const [text, setText] = useState(props.text ?? String(props.value ?? 2));
    // Two is where the handle waits when nothing is set.
    const value = Number(text || 2);
    return (
      <ModelSlider
        label="Adjust width"
        min={1}
        max={4}
        step={1}
        notched
        valueText={String(value)}
        unset={!text}
        disabled={disabled}
        {...props}
        value={value}
        text={text}
        onChange={(next) => {
          changes.push(next && Number(next));
          setText(next);
        }}
      />
    );
  }
  const { container, rerender } = render(<Host />);
  const slider = container.querySelector<HTMLElement>('.model-slider')!;
  const rail = container.querySelector<HTMLElement>('.slider-rail')!;
  rail.getBoundingClientRect = () => ({ left: 0, width: RAIL }) as DOMRect;
  slider.setPointerCapture = vi.fn();
  let timeStamp = 0;
  function pointer(
    type: 'down' | 'move' | 'up' | 'cancel',
    clientX: number,
    pointerType = 'mouse',
    clientY = 0,
    target: Element = slider
  ) {
    const event = new PointerEvent('pointer' + type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType,
      clientX,
      clientY
    });
    Object.defineProperty(event, 'timeStamp', { value: (timeStamp += 200) });
    fireEvent(target, event);
  }
  return {
    changes,
    slider,
    pointer,
    input: screen.getByRole<HTMLInputElement>('slider'),
    /** Where the handle is drawn, in px along the rail. */
    handle: () => Number(rail.style.getPropertyValue('--at')) * RAIL,
    disable: () => rerender(<Host disabled />),
    mark: (text: string) =>
      [...container.querySelectorAll('.slider-mark')].find(
        (mark) => mark.textContent === text
      )!,
    current: () => container.querySelector('.slider-mark.is-current')
  };
}

describe('ModelSlider', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('keeps the handle with the pointer between two notches', () => {
    const t = setup();
    expect(t.handle()).toBeCloseTo(100);
    t.pointer('down', 104);
    // Taken by its edge, it does not jump to put its middle under the pointer.
    expect(t.handle()).toBeCloseTo(100);
    const places = [114, 124, 134, 144, 149].map((x) => {
      t.pointer('move', x);
      return t.handle();
    });
    for (const [i, place] of places.entries()) {
      expect(place).toBeGreaterThan(places[i - 1] ?? 100);
      expect(Math.abs(place - (110 + 10 * i))).toBeLessThan(12);
    }
    expect(t.changes).toEqual([]);
    t.pointer('move', 164);
    expect(t.changes).toEqual([3]);
    expect(t.handle()).toBeLessThan(200);
    t.pointer('up', 164);
    expect(t.handle()).toBeCloseTo(200);
    expect(t.current()).toHaveTextContent('3');
  });

  it('goes to the notch or number pressed, and stops at both ends', () => {
    const t = setup();
    t.pointer('down', 296);
    t.pointer('up', 296);
    expect(t.changes).toEqual([4]);
    expect(t.handle()).toBeCloseTo(300);
    t.pointer('down', 300);
    t.pointer('move', -80);
    expect(t.handle()).toBeCloseTo(0);
    t.pointer('up', -80);
    expect(t.changes).toEqual([4, 1]);
  });

  it('follows exactly where there are no notches, in whole steps', () => {
    const t = setup({ min: 0, max: 30, step: 0.1, value: 15, notched: false });
    t.pointer('down', 150);
    t.pointer('move', 101);
    expect(t.handle()).toBeCloseTo(101);
    expect(t.changes).toEqual([10.1]);
    expect(t.current()).toBeNull();
  });

  it('goes to a number beside the handle, wherever it is pressed', () => {
    const t = setup({ min: 24, max: 300, value: 299, notched: false });
    t.pointer('down', 291, 'mouse', 0, t.mark('300'));
    t.pointer('up', 291);
    expect(t.changes).toEqual([300]);
    expect(t.handle()).toBeCloseTo(300);
  });

  it('lets a finger scroll past without changing anything', () => {
    const t = setup();
    t.pointer('down', 290, 'touch');
    t.pointer('move', 292, 'touch');
    // Drifting aside on the way.
    t.pointer('move', 298, 'touch', 14);
    t.pointer('cancel', 298, 'touch', 14);
    expect(t.changes).toEqual([]);
    // The page may have no further to scroll.
    t.pointer('down', 290, 'touch');
    t.pointer('move', 290, 'touch', 12);
    t.pointer('move', 290, 'touch', 9);
    t.pointer('up', 290, 'touch', 9);
    expect(t.changes).toEqual([]);
    expect(t.handle()).toBeCloseTo(100);
  });

  it('goes back when a scroll takes over a finger that moved it', () => {
    const t = setup();
    t.pointer('down', 290, 'touch');
    t.pointer('move', 296, 'touch', 2);
    expect(t.changes).toEqual([4]);
    t.pointer('cancel', 298, 'touch', 14);
    expect(t.changes).toEqual([4, 2]);
    expect(t.handle()).toBeCloseTo(100);
  });

  it('goes back to an empty setting too', () => {
    const t = setup({ text: '' });
    t.pointer('down', 290, 'touch');
    t.pointer('move', 296, 'touch', 2);
    t.pointer('cancel', 298, 'touch', 14);
    expect(t.changes).toEqual([4, '']);
    expect(t.current()).toBeNull();
  });

  it('keeps a value the keyboard set during an interrupted drag', () => {
    const t = setup();
    t.pointer('down', 100, 'touch');
    t.pointer('move', 300, 'touch');
    fireEvent.change(t.input, { target: { value: '3' } });
    fireEvent.change(t.input, { target: { value: '4' } });
    t.pointer('cancel', 300, 'touch');
    expect(t.changes).toEqual([4, 3, 4]);
  });

  it('leaves a typed value alone when the handle is only tapped', () => {
    const t = setup({ value: 2.25 });
    t.pointer('down', 125, 'touch');
    t.pointer('up', 126, 'touch');
    expect(t.changes).toEqual([]);
  });

  it('moves for a swipe that arrives as a single step', () => {
    const t = setup();
    t.pointer('down', 104, 'touch');
    t.pointer('move', 204, 'touch');
    t.pointer('up', 204, 'touch');
    expect(t.changes).toEqual([3]);
  });

  it('lets go when it is disabled during a drag', () => {
    const t = setup();
    t.pointer('down', 100);
    t.pointer('move', 200);
    t.pointer('move', 230);
    t.disable();
    expect(t.handle()).toBeCloseTo(200);
    t.pointer('move', 300);
    t.pointer('cancel', 300);
    expect(t.changes).toEqual([3]);
    expect(t.handle()).toBeCloseTo(200);
  });

  it('moves for a tap, and for a finger that goes sideways', () => {
    const t = setup();
    t.pointer('down', 290, 'touch');
    expect(t.changes).toEqual([]);
    t.pointer('up', 290, 'touch');
    expect(t.changes).toEqual([4]);
    t.pointer('down', 300, 'touch');
    t.pointer('move', 290, 'touch');
    expect(t.handle()).toBeGreaterThan(290);
    t.pointer('move', 90, 'touch');
    t.pointer('up', 90, 'touch');
    expect(t.changes).toEqual([4, 2]);
  });

  it('shows a focus ring for the keyboard only', () => {
    const t = setup();
    t.pointer('down', 100);
    t.pointer('up', 100);
    expect(t.input).toHaveFocus();
    expect(t.slider).not.toHaveClass('by-keyboard');
    fireEvent.keyDown(t.input, { key: 'ArrowRight' });
    expect(t.slider).toHaveClass('by-keyboard');
    fireEvent.change(t.input, { target: { value: '3' } });
    expect(t.changes).toEqual([3]);
  });

  it('takes its waiting place as a choice when nothing is set', () => {
    const t = setup({ text: '' });
    expect(t.current()).toBeNull();
    t.pointer('down', 100);
    expect(t.changes).toEqual([2]);
  });

  it('ignores the pointer while disabled', () => {
    const t = setup({ disabled: true });
    t.pointer('down', 290);
    t.pointer('up', 290);
    expect(t.changes).toEqual([]);
  });
});
