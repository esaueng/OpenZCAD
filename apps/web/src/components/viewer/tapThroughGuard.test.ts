import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardTapThrough } from './tapThroughGuard';

describe('guardTapThrough', () => {
  let canvas: HTMLElement;
  let chip: HTMLElement;
  let release: () => void;
  const opened = vi.fn();

  beforeEach(() => {
    canvas = document.createElement('canvas');
    chip = document.createElement('button');
    chip.addEventListener('click', opened);
    document.body.append(canvas, chip);
    release = guardTapThrough(canvas);
    opened.mockReset();
  });
  afterEach(() => {
    release();
    document.body.replaceChildren();
  });

  const press = (target: Element, pointerType: string) =>
    target.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType })
    );
  /** The browser's own click: `detail` counts the presses it stands for. */
  const click = (target: Element, detail = 1) => {
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail
    });
    target.dispatchEvent(event);
    return event;
  };

  it.each(['touch', 'pen'])(
    'drops the click a %s tap on the canvas leaves on a new chip',
    (pointerType) => {
      press(canvas, pointerType);
      expect(click(chip).defaultPrevented).toBe(true);
      expect(opened).not.toHaveBeenCalled();
    }
  );

  it('keeps the ghost press from moving focus to the chip', () => {
    press(canvas, 'touch');
    const down = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      detail: 1
    });
    chip.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('lets a tap that starts on the chip through, however soon it follows', () => {
    press(canvas, 'touch');
    press(chip, 'touch');
    click(chip);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('leaves the canvas its own click', () => {
    const own = vi.fn();
    canvas.addEventListener('click', own);
    press(canvas, 'touch');
    click(canvas);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it('leaves keyboard and scripted clicks alone', () => {
    press(canvas, 'touch');
    click(chip, 0);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('leaves a mouse alone', () => {
    press(canvas, 'mouse');
    click(chip);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('stops listening once released', () => {
    release();
    press(canvas, 'touch');
    click(chip);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});
