import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compactStageObstacleRects,
  DEFAULT_INSPECT_PALETTE,
  INSPECT_PALETTE_STORAGE_KEY,
  PALETTE_GAP,
  TOOL_NAMES_STORAGE_KEY,
  paletteRoom,
  placePalette,
  placeSectionBar,
  placementAt,
  readInspectPalette,
  readToolNames,
  resetInspectPaletteForTests,
  subscribeInspectPalette,
  writeInspectPalette,
  writeToolNames,
  type PaletteRect
} from './inspectPalette';

afterEach(() => {
  resetInspectPaletteForTests();
  localStorage.clear();
});

const PHONE_STAGE: PaletteRect = { left: 8, top: 60, right: 382, bottom: 780 };
const SIZE = { width: 52, height: 196 };

describe('the inspection palette’s device storage', () => {
  it('starts at the trailing edge, open, on each frame', () => {
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
    expect(readInspectPalette('tablet')).toEqual(
      DEFAULT_INSPECT_PALETTE.tablet
    );
    expect(readToolNames()).toBe('on-demand');
  });

  it('keeps each frame’s placement apart, in this browser only', () => {
    expect(
      writeInspectPalette('phone', { x: 0.2, y: 0.4, collapsed: true })
    ).toBe(true);
    resetInspectPaletteForTests();
    expect(readInspectPalette('phone')).toEqual({
      x: 0.2,
      y: 0.4,
      collapsed: true
    });
    expect(readInspectPalette('tablet')).toEqual(
      DEFAULT_INSPECT_PALETTE.tablet
    );
    expect(
      JSON.parse(localStorage.getItem(INSPECT_PALETTE_STORAGE_KEY)!)
    ).toMatchObject({ phone: { x: 0.2, y: 0.4, collapsed: true } });
  });

  it('clamps and repairs whatever storage holds', () => {
    localStorage.setItem(
      INSPECT_PALETTE_STORAGE_KEY,
      JSON.stringify({ phone: { x: 7, y: 'low', collapsed: 'yes' } })
    );
    expect(readInspectPalette('phone')).toEqual({
      x: 1,
      y: DEFAULT_INSPECT_PALETTE.phone.y,
      collapsed: false
    });
    localStorage.setItem(INSPECT_PALETTE_STORAGE_KEY, '{not json');
    expect(readInspectPalette('tablet')).toEqual(
      DEFAULT_INSPECT_PALETTE.tablet
    );
  });

  it('holds a choice for the visit when storage refuses it', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('quota');
      }
    };
    expect(
      writeInspectPalette('phone', { x: 0, y: 0, collapsed: true }, refusing)
    ).toBe(false);
    expect(readInspectPalette('phone', refusing).collapsed).toBe(true);
    expect(writeToolNames('always', refusing)).toBe(false);
    expect(readToolNames(refusing)).toBe('always');
  });

  it('stores Always show, and forgets the key for On demand', () => {
    const listener = vi.fn();
    const stop = subscribeInspectPalette(listener);
    writeToolNames('always');
    expect(localStorage.getItem(TOOL_NAMES_STORAGE_KEY)).toBe('always');
    writeToolNames('on-demand');
    expect(localStorage.getItem(TOOL_NAMES_STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it('follows another tab’s choice', () => {
    const listener = vi.fn();
    const stop = subscribeInspectPalette(listener);
    writeToolNames('always');
    localStorage.removeItem(TOOL_NAMES_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent('storage', { key: TOOL_NAMES_STORAGE_KEY })
    );
    expect(readToolNames()).toBe('on-demand');
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('where the palette may stand', () => {
  it('stops above a sheet under the stage and above the floating row', () => {
    const room = paletteRoom(PHONE_STAGE, {
      sheet: { left: 0, top: 700, right: 390, bottom: 800 },
      controls: { left: 8, top: 640, right: 382, bottom: 684 },
      rail: null,
      cube: null
    });
    expect(room).toEqual({
      left: 8,
      top: 60,
      right: 382,
      bottom: 640 - PALETTE_GAP
    });
  });

  it('stops beside a sheet that stands the stage’s height', () => {
    // A phone held landscape, or an iPad's inspector column.
    const stage = { left: 8, top: 52, right: 836, bottom: 382 };
    const room = paletteRoom(stage, {
      sheet: { left: 444, top: 52, right: 844, bottom: 390 },
      controls: null,
      rail: null,
      cube: null
    });
    expect(room.right).toBe(444 - PALETTE_GAP);
    expect(room.bottom).toBe(382);
  });

  it('starts right of an iPad’s rail, and ignores a phone’s bar below', () => {
    const stage = { left: 12, top: 76, right: 1168, bottom: 808 };
    expect(
      paletteRoom(stage, {
        sheet: null,
        controls: null,
        rail: { left: 8, top: 300, right: 64, bottom: 560 },
        cube: null
      }).left
    ).toBe(64 + PALETTE_GAP);
    expect(
      paletteRoom(stage, {
        sheet: null,
        controls: null,
        // Wider than tall: the phone's panel bar, under the stage.
        rail: { left: 0, top: 808, right: 1180, bottom: 852 },
        cube: null
      }).left
    ).toBe(12);
  });

  it('spreads its fractions over the room, and reads them back', () => {
    const at = placePalette({ x: 1, y: 1 }, SIZE, PHONE_STAGE);
    expect(at).toEqual({
      left: PHONE_STAGE.right - SIZE.width,
      top: PHONE_STAGE.bottom - SIZE.height
    });
    expect(placementAt(at.left, at.top, SIZE, PHONE_STAGE)).toEqual({
      x: 1,
      y: 1
    });
    const middle = placePalette({ x: 0.5, y: 0.25 }, SIZE, PHONE_STAGE);
    expect(placementAt(middle.left, middle.top, SIZE, PHONE_STAGE)).toEqual({
      x: 0.5,
      y: 0.25
    });
  });

  it('keeps a drag inside the room', () => {
    expect(placementAt(-500, 5000, SIZE, PHONE_STAGE)).toEqual({ x: 0, y: 1 });
  });

  it('stays on its side through a turn', () => {
    // Upright, then held landscape: the same fractions, the same corner.
    const upright = placePalette({ x: 1, y: 1 }, SIZE, PHONE_STAGE);
    const sideways = { left: 8, top: 52, right: 436, bottom: 382 };
    const turned = placePalette({ x: 1, y: 1 }, SIZE, sideways);
    expect(upright.left + SIZE.width).toBe(PHONE_STAGE.right);
    expect(turned.left + SIZE.width).toBe(sideways.right);
    expect(turned.top + SIZE.height).toBe(sideways.bottom);
  });

  it('pins to the room’s corner when the room is too small for it', () => {
    const tiny = { left: 10, top: 20, right: 40, bottom: 60 };
    expect(placePalette({ x: 1, y: 1 }, SIZE, tiny)).toEqual({
      left: 10,
      top: 20
    });
  });

  it('goes below the view cube, or beside it when there is no room below', () => {
    const cube = { left: 290, top: 60, right: 382, bottom: 152 };
    const top = placePalette({ x: 1, y: 0 }, SIZE, PHONE_STAGE, cube);
    expect(top.top).toBe(152 + PALETTE_GAP);
    const short = { left: 8, top: 60, right: 382, bottom: 300 };
    const beside = placePalette({ x: 1, y: 0 }, SIZE, short, cube);
    expect(beside.left + SIZE.width).toBeLessThanOrEqual(cube.left);
  });
});

describe('where the section bar stands', () => {
  const room = { left: 8, top: 60, right: 382, bottom: 640 };

  it('stands toward the stage’s middle, level with Section', () => {
    const palette = { left: 330, top: 400, right: 382, bottom: 596 };
    const bar = placeSectionBar(palette, 500, { width: 260, height: 52 }, room);
    expect(bar).toEqual({
      side: 'left',
      left: 330 - PALETTE_GAP - 260,
      top: 474
    });
    const leading = { left: 8, top: 400, right: 60, bottom: 596 };
    expect(
      placeSectionBar(leading, 500, { width: 260, height: 52 }, room).side
    ).toBe('right');
  });

  it('goes above the palette, inside the room, when neither side fits', () => {
    const palette = { left: 200, top: 400, right: 252, bottom: 596 };
    const bar = placeSectionBar(palette, 500, { width: 360, height: 96 }, room);
    expect(bar.side).toBe('above');
    expect(bar.top).toBe(400 - PALETTE_GAP - 96);
    expect(bar.left).toBeGreaterThanOrEqual(room.left);
    expect(bar.left + 360).toBeLessThanOrEqual(room.right);
  });

  it('slides a landscape cut bar clear of the cube', () => {
    const bar = placeSectionBar(
      { left: 324, top: 152, right: 560, bottom: 204 },
      178,
      { width: 443, height: 52 },
      { left: 8, top: 60, right: 560, bottom: 204 },
      { left: 472, top: 60, right: 560, bottom: 148 }
    );
    expect(bar.side).toBe('above');
    expect(bar.left + 443).toBeLessThanOrEqual(472 - PALETTE_GAP);
  });

  it('goes below a palette high on the stage', () => {
    const palette = { left: 200, top: 70, right: 252, bottom: 266 };
    const bar = placeSectionBar(palette, 160, { width: 360, height: 96 }, room);
    expect(bar.side).toBe('below');
    expect(bar.top).toBe(266 + PALETTE_GAP);
  });
});

describe('the compact stage’s obstacles for value chips', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  /** Gives `element` a drawn box in viewport pixels. */
  function boxed(element: Element, left: number, top: number, size = 44) {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(left, top, size, size * 4)
    );
    return element;
  }

  it('measures the palette and the floating row, nothing hidden or inert', () => {
    // The iPhone audit: the palette covered a new Box's Width chip, which
    // the viewer's own panel queries (inside the viewer) never found.
    document.body.innerHTML = `
      <div class="app-shell" data-shell="compact">
        <div class="viewer-host"><canvas></canvas></div>
        <div class="compact-chrome">
          <div class="compact-stage-layer">
            <div class="compact-stage-controls">
              <div class="compact-history"></div>
              <div class="compact-stage-tray"></div>
            </div>
            <div class="inspect-palette"></div>
            <div class="inspect-section-bar" hidden></div>
          </div>
        </div>
      </div>`;
    const canvas = document.querySelector('canvas')!;
    boxed(document.querySelector('.inspect-palette')!, 380, 600);
    boxed(document.querySelector('.compact-history')!, 8, 760);
    boxed(document.querySelector('.inspect-section-bar')!, 100, 100);
    const rects = compactStageObstacleRects(canvas);
    expect(rects.map((rect) => [rect.left, rect.top])).toEqual([
      [8, 760],
      [380, 600]
    ]);

    // Under a full sheet the stage is inert: nothing on it to dodge.
    document.querySelector('.compact-stage-layer')!.setAttribute('inert', '');
    expect(compactStageObstacleRects(canvas)).toEqual([]);
  });

  it('finds none in the regular shell', () => {
    document.body.innerHTML = `
      <div class="app-shell">
        <div class="viewer-host"><canvas></canvas></div>
        <div class="inspect-palette"></div>
      </div>`;
    boxed(document.querySelector('.inspect-palette')!, 380, 600);
    expect(
      compactStageObstacleRects(document.querySelector('canvas')!)
    ).toEqual([]);
  });
});
