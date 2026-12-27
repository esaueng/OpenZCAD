import { describe, expect, it } from 'vitest';
import { placeTileMenu, type MenuBox } from './tileMenuPlacement';

const bounds: MenuBox = { left: 256, top: 60, right: 1430, bottom: 892 };
const button = (left: number, top: number): MenuBox => ({
  left,
  top,
  right: left + 24,
  bottom: top + 24
});
const overlaps = (
  menu: { left: number; top: number },
  size: { width: number; height: number },
  opener: MenuBox
) =>
  menu.left < opener.right &&
  menu.left + size.width > opener.left &&
  menu.top < opener.bottom &&
  menu.top + size.height > opener.top;

describe('placeTileMenu', () => {
  const size = { width: 168, height: 178 };

  it('opens a first-row menu clear of the ⋯ that opened it', () => {
    // 1440x900, "Heat Sink (copy)": the menu spanned 70 to 248 with "Move
    // to trash" under the pointer at (432, 236).
    const opener = button(420, 224);
    const menu = placeTileMenu({ ...size, opener, bounds });
    expect(menu).toEqual({ left: 276, top: 252 });
    expect(overlaps(menu, size, opener)).toBe(false);
  });

  it('opens upward on the last row', () => {
    const opener = button(420, 850);
    expect(placeTileMenu({ ...size, opener, bounds }).top).toBe(
      850 - 4 - size.height
    );
  });

  it('stands beside the opener when neither side has room', () => {
    const short = { ...bounds, bottom: 300 };
    for (const left of [420, 260]) {
      const opener = button(left, 170);
      const menu = placeTileMenu({ ...size, opener, bounds: short });
      expect(overlaps(menu, size, opener)).toBe(false);
      expect(menu.top).toBeGreaterThanOrEqual(short.top);
      expect(menu.top + size.height).toBeLessThanOrEqual(short.bottom);
    }
  });

  it('never overlaps the opener anywhere on the shelf', () => {
    for (let top = bounds.top; top < bounds.bottom - 24; top += 7) {
      const opener = button(270, top);
      expect(
        overlaps(placeTileMenu({ ...size, opener, bounds }), size, opener)
      ).toBe(false);
    }
  });

  it('opens a right-click menu at the pointer, folding back at the edges', () => {
    const opener = button(420, 224);
    const at = (x: number, y: number) =>
      placeTileMenu({ ...size, opener, bounds, point: { x, y } });
    expect(at(500, 300)).toEqual({ left: 500, top: 300 });
    expect(at(1400, 880)).toEqual({ left: 1400 - 168, top: 880 - 178 });
  });
});
