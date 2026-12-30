import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ModelSlider from './ModelSlider';

const RAIL = 300;

/** Sizes 1 to 4 on a 300 px rail: a notch at 0, 100, 200 and 300. */
function setup(props: Partial<Parameters<typeof ModelSlider>[0]> = {}) {
  const changes: number[] = [];
  function Host() {
    const [value, setValue] = useState(props.value ?? 2);
    return (
      <ModelSlider
        label="Adjust width"
        min={1}
        max={4}
        step={1}
        notched
        valueText={String(value)}
        unset={false}
        disabled={false}
        {...props}
        value={value}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    );
  }
  const { container } = render(<Host />);
  const slider = container.querySelector<HTMLElement>('.model-slider')!;
  const rail = container.querySelector<HTMLElement>('.slider-rail')!;
  rail.getBoundingClientRect = () => ({ left: 0, width: RAIL }) as DOMRect;
  slider.setPointerCapture = vi.fn();
  let timeStamp = 0;
  function pointer(
    type: 'down' | 'move' | 'up' | 'cancel',
    clientX: number,
    pointerType = 'mouse'
  ) {
    const event = new PointerEvent('pointer' + type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType,
      clientX
    });
    Object.defineProperty(event, 'timeStamp', { value: (timeStamp += 200) });
    fireEvent(slider, event);
  }
  return {
    changes,
    slider,
    pointer,
    input: screen.getByRole<HTMLInputElement>('slider'),
    /** Where the handle is drawn, in px along the rail. */
    handle: () => Number(rail.style.getPropertyValue('--at')) * RAIL,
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

  it('lets a finger scroll past without changing anything', () => {
    const t = setup();
    t.pointer('down', 290, 'touch');
    t.pointer('move', 292, 'touch');
    t.pointer('cancel', 292, 'touch');
    expect(t.changes).toEqual([]);
    expect(t.handle()).toBeCloseTo(100);
  });

  it('moves for a tap, and for a finger that goes sideways', () => {
    const t = setup();
    t.pointer('down', 290, 'touch');
    expect(t.changes).toEqual([]);
    t.pointer('up', 290, 'touch');
    expect(t.changes).toEqual([4]);
    t.pointer('down', 300, 'touch');
    t.pointer('move', 290, 'touch');
    // No jump by the distance it took to tell this from a scroll.
    expect(t.handle()).toBeCloseTo(300);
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
    const t = setup({ unset: true });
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
