import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TileName } from './TileName';

/**
 * happy-dom does no layout, so these stand one in: a tile 100px wide, 10px
 * per character, 16px lines. The probe's height is its text's wrapped line
 * count; a name of up to 20 characters fits the two-line tile.
 */
const TILE_WIDTH = 100;
const CHAR_WIDTH = 10;
const LINE = 16;

function layoutHeight(element: HTMLElement): number {
  const width = Number.parseFloat(element.style.width) || TILE_WIDTH;
  const chars = Array.from(element.textContent ?? '').length;
  return Math.max(1, Math.ceil((chars * CHAR_WIDTH) / width)) * LINE;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(
    TILE_WIDTH
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      const height = layoutHeight(this);
      return DOMRect.fromRect({ width: TILE_WIDTH, height });
    }
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TileName', () => {
  it('shows a name that fits two lines whole', () => {
    const { container } = render(<TileName name="Lucky Quokka" />);
    const name = container.querySelector('.start-tile-name');
    expect(name?.textContent).toBe('Lucky Quokka');
    expect(name?.hasAttribute('data-short')).toBe(false);
  });

  it('shortens a longer name in the middle, keeping its distinguishing end', () => {
    const full = 'OAWIHDOIAWHDOIHAWawdawd VERSION 2';
    const { container } = render(<TileName name={full} />);
    const name = container.querySelector('.start-tile-name');
    const short = name?.getAttribute('data-short');
    expect(short).toBe('OAWIHDOIAWHD…RSION 2');
    expect(Array.from(short ?? '').length).toBeLessThanOrEqual(20);
    // The full name stays the element's only text, on hover and for the
    // list row's focus reveal.
    expect(name?.textContent).toBe(full);
    expect(name?.getAttribute('title')).toBe(full);
  });

  /** The name's laid-out width, which `clientWidth` rounds to 100. */
  function layOutAt(width: () => string) {
    const real = getComputedStyle;
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element) => {
      const style = real(element);
      if (!element.classList.contains('start-tile-name')) return style;
      return new Proxy(style, {
        get: (target, key): unknown =>
          key === 'width' ? width() : Reflect.get(target, key, target)
      });
    });
  }

  it('measures the card to its fraction, not to a rounded width', () => {
    // 20 characters fill two 100px lines, and a third at the 99.66px the card
    // really has: `clientWidth` rounds, and the end was then clamped away.
    layOutAt(() => '99.66px');
    const { container } = render(<TileName name="Mounting bracket (2)" />);
    const short = container
      .querySelector('.start-tile-name')
      ?.getAttribute('data-short');
    expect(short).toContain('…');
    expect(short).toMatch(/\(2\)$/);
  });

  it('refits when the card narrows by less than a pixel', () => {
    let width = '100px';
    layOutAt(() => width);
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    const { container } = render(<TileName name="Mounting bracket (2)" />);
    const name = container.querySelector('.start-tile-name')!;
    expect(name.hasAttribute('data-short')).toBe(false);
    width = '99.66px';
    act(() => resized.forEach((resize) => resize()));
    expect(name.getAttribute('data-short')).toMatch(/….*\(2\)$/);
  });

  it('refits when the name changes', () => {
    const { container, rerender } = render(
      <TileName name="PiKVM v3.3 Enclosure V6 - Hardware fit" />
    );
    expect(
      container.querySelector('.start-tile-name')?.getAttribute('data-short')
    ).toContain('…');
    rerender(<TileName name="Tiny Fox" />);
    const name = container.querySelector('.start-tile-name');
    expect(name?.textContent).toBe('Tiny Fox');
    expect(name?.hasAttribute('data-short')).toBe(false);
  });
});
