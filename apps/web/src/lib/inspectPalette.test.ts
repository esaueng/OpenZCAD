import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  arrangePalette,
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
  rectsOverlap,
  resetInspectPaletteForTests,
  rowSlot,
  subscribeInspectPalette,
  writeInspectPalette,
  writeToolNames,
  type PaletteRect,
  type PaletteStage
} from './inspectPalette';

afterEach(() => {
  resetInspectPaletteForTests();
  localStorage.clear();
});

const PHONE_STAGE: PaletteRect = { left: 8, top: 60, right: 382, bottom: 780 };
const SIZE = { width: 52, height: 196 };

describe('the inspection palette’s device storage', () => {
  it('starts open: in a phone’s floating row, at an iPad’s trailing edge', () => {
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
    expect(readInspectPalette('phone').docked).toBe(true);
    expect(readInspectPalette('tablet')).toEqual(
      DEFAULT_INSPECT_PALETTE.tablet
    );
    expect(readInspectPalette('tablet').docked).toBeUndefined();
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
      JSON.stringify({ phone: { x: 7, y: 0.5, collapsed: 'yes' } })
    );
    expect(readInspectPalette('phone')).toEqual({
      x: 1,
      y: 0.5,
      collapsed: false
    });
    localStorage.setItem(
      INSPECT_PALETTE_STORAGE_KEY,
      JSON.stringify({ phone: { x: 7, y: 'low' } })
    );
    expect(readInspectPalette('phone')).toEqual(DEFAULT_INSPECT_PALETTE.phone);
    localStorage.setItem(INSPECT_PALETTE_STORAGE_KEY, '{not json');
    expect(readInspectPalette('tablet')).toEqual(
      DEFAULT_INSPECT_PALETTE.tablet
    );
  });

  // A device that kept the palette before the row had a place for it: one
  // left in the corner it opened in moves there, one dragged stays put.
  it('docks one kept where it used to open, not one that was moved', () => {
    const kept = (phone: object) => {
      localStorage.setItem(
        INSPECT_PALETTE_STORAGE_KEY,
        JSON.stringify({ phone })
      );
      return readInspectPalette('phone').docked === true;
    };
    expect(kept({ x: 1, y: 1, collapsed: true })).toBe(true);
    expect(kept({ x: 0.4, y: 1, collapsed: false })).toBe(false);
    // Since then, dragged to that very corner: said outright.
    writeInspectPalette('phone', { x: 1, y: 1, collapsed: false });
    resetInspectPaletteForTests();
    expect(readInspectPalette('phone').docked).toBeUndefined();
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

describe('the gap in the floating row', () => {
  const row = { left: 8, top: 636, right: 385, bottom: 680 };
  const undo = { left: 8, top: 636, right: 96, bottom: 680 };
  const fit = { left: 341, top: 636, right: 385, bottom: 680 };

  it('is between Undo and Fit, or what a chip leaves of it', () => {
    expect(rowSlot(row, [undo, fit])).toEqual({
      left: 96 + PALETTE_GAP,
      right: 341 - PALETTE_GAP,
      top: 636,
      bottom: 680
    });
    const chip = { left: 252, top: 636, right: 333, bottom: 680 };
    expect(rowSlot(row, [undo, chip, fit])?.right).toBe(252 - PALETTE_GAP);
  });

  it('is on the row’s foot, whatever wraps above it', () => {
    // The sketch's relations stand over Undo.
    const tall = { ...row, top: 580 };
    const relations = { left: 8, top: 580, right: 385, bottom: 624 };
    expect(rowSlot(tall, [undo, fit, relations])).toEqual(
      rowSlot(row, [undo, fit])
    );
  });

  it('is none in an empty row', () => {
    expect(rowSlot(row, [])).toBeNull();
    expect(rowSlot(null, [undo])).toBeNull();
  });
});

describe('arrangePalette', () => {
  const docked = { x: 1, y: 1, collapsed: false, docked: true } as const;
  const placed = { x: 1, y: 1, collapsed: false };
  const phone = { unit: 44, tools: 4, frame: 'phone' } as const;
  const tablet = { unit: 44, tools: 4, frame: 'tablet' } as const;
  const stage = (overrides: Partial<PaletteStage> = {}): PaletteStage => ({
    room: { left: 8, top: 119, right: 385, bottom: 628 },
    slot: { left: 104, top: 636, right: 333, bottom: 680 },
    cube: { left: 297, top: 119, right: 385, bottom: 207 },
    guide: null,
    ...overrides
  });
  const boxOf = (at: {
    left: number;
    top: number;
    width: number;
    height: number;
  }) => ({
    left: at.left,
    top: at.top,
    right: at.left + at.width,
    bottom: at.top + at.height
  });

  // The UI review: upright on the stage, it stood on the end of the model at
  // rest and in the middle of it with a sheet up.
  it('stands in a phone’s row, whole, beside Fit', () => {
    const at = arrangePalette(docked, phone, stage());
    expect(at).toMatchObject({
      inRow: true,
      folded: false,
      orientation: 'horizontal',
      height: 44
    });
    expect(at.left + at.width).toBe(333);
    expect(at.top).toBe(636);
  });

  it('folds in the row while a chip leaves it less, and opens over it', () => {
    const narrow = stage({
      slot: { left: 104, top: 636, right: 244, bottom: 680 }
    });
    expect(arrangePalette(docked, phone, narrow)).toMatchObject({
      inRow: true,
      folded: true,
      width: 44
    });
    const raised = arrangePalette(docked, { ...phone, raised: true }, narrow);
    expect(raised).toMatchObject({ inRow: false, folded: false });
    expect(raised.top + raised.height).toBeLessThanOrEqual(628);
  });

  // The folded button tapped: with no room under the cube the palette went
  // straight back to its fold in the row, so the button did nothing.
  it.each<[string, Partial<PaletteStage>]>([
    [
      'a phone held landscape',
      {
        room: { left: 8, top: 60, right: 560, bottom: 196 },
        slot: { left: 104, top: 204, right: 244, bottom: 248 },
        cube: { left: 472, top: 60, right: 560, bottom: 148 }
      }
    ],
    [
      'a landscape phone with a page beside the stage',
      {
        room: { left: 67, top: 60, right: 436, bottom: 300 },
        slot: { left: 163, top: 308, right: 254, bottom: 352 },
        cube: { left: 348, top: 60, right: 436, bottom: 148 }
      }
    ],
    [
      'an upright phone with a sheet at half',
      {
        room: { left: 8, top: 119, right: 385, bottom: 375 },
        slot: { left: 104, top: 383, right: 194, bottom: 427 }
      }
    ]
  ])('opens when its button is tapped on %s', (_, overrides) => {
    const cramped = stage(overrides);
    expect(arrangePalette(docked, phone, cramped)).toMatchObject({
      inRow: true,
      folded: true
    });
    const open = arrangePalette(docked, { ...phone, raised: true }, cramped);
    expect(open).toMatchObject({
      inRow: false,
      folded: false,
      orientation: 'horizontal'
    });
    const { room, cube } = cramped;
    const box = boxOf(open);
    expect(box.left).toBeGreaterThanOrEqual(room.left);
    expect(box.top).toBeGreaterThanOrEqual(room.top);
    expect(box.right).toBeLessThanOrEqual(room.right);
    expect(box.bottom).toBeLessThanOrEqual(room.bottom);
    expect(rectsOverlap(box, cube)).toBe(false);
  });

  it('opens over an iPad’s guide when its button is tapped', () => {
    const guide = { left: 8, top: 330, right: 385, bottom: 628 };
    const over = stage({ guide });
    expect(arrangePalette(placed, tablet, over).folded).toBe(true);
    const open = arrangePalette(placed, { ...tablet, raised: true }, over);
    expect(open).toMatchObject({ inRow: false, folded: false });
    expect(rectsOverlap(boxOf(open), guide)).toBe(false);
    expect(rectsOverlap(boxOf(open), over.cube)).toBe(false);
    // Room nowhere clear of it: open all the same, over the guide.
    const tall = stage({ guide: { ...guide, top: 130 } });
    expect(
      arrangePalette(placed, { ...tablet, raised: true }, tall).folded
    ).toBe(false);
  });

  it('stands where it was dragged, clear of the cube', () => {
    const at = arrangePalette({ ...placed, y: 0 }, phone, stage());
    expect(at).toMatchObject({ inRow: false, orientation: 'vertical' });
    expect(rectsOverlap(boxOf(at), stage().cube)).toBe(false);
  });

  // With a sheet at half, the stage over it is shorter than the cube and an
  // upright palette: that one stood in the middle of the model.
  it('goes to the row when there is no room for it under the cube', () => {
    const half = stage({
      room: { left: 8, top: 119, right: 385, bottom: 375 },
      slot: { left: 104, top: 383, right: 333, bottom: 427 }
    });
    expect(arrangePalette(placed, phone, half).inRow).toBe(true);
    // An iPad has no such row: it folds.
    expect(arrangePalette(placed, tablet, half)).toMatchObject({
      inRow: false,
      folded: true
    });
    // Under a finger it follows it, whatever it is over.
    expect(
      arrangePalette(placed, { ...tablet, moving: true }, half).folded
    ).toBe(false);
  });

  // Issue 3295: on the modeling guide's Next and Close.
  it('stands above the modeling guide, or gives way to it', () => {
    const guide = { left: 8, top: 560, right: 385, bottom: 628 };
    const at = arrangePalette(placed, phone, stage({ guide }));
    expect(at).toMatchObject({ inRow: false, folded: false });
    expect(at.top + at.height).toBe(560 - PALETTE_GAP);
    const tall = { ...guide, top: 330 };
    const gives = arrangePalette(placed, phone, stage({ guide: tall }));
    expect(gives.inRow).toBe(true);
    const folded = arrangePalette(placed, tablet, stage({ guide: tall }));
    expect(rectsOverlap(boxOf(folded), tall)).toBe(false);
  });

  it('gives way to a section bar with no room beside it', () => {
    expect(
      arrangePalette(placed, { ...phone, crowded: true }, stage()).inRow
    ).toBe(true);
    expect(
      arrangePalette(placed, { ...tablet, crowded: true }, stage()).folded
    ).toBe(true);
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

  it('stays over a sheet that starts above the row the palette is in', () => {
    // 568 × 320: the row starts at 224, the sheet beside it at 212.
    const strip = { left: 8, top: 60, right: 560, bottom: 204 };
    const bar = placeSectionBar(
      { left: strip.left, top: 224, right: strip.right, bottom: 268 },
      246,
      { width: 320, height: 52 },
      strip
    );
    expect(bar.side).toBe('above');
    expect(bar.top + 52).toBe(strip.bottom);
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
          <div class="compact-header"><div class="project"></div></div>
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
    boxed(document.querySelector('.project')!, 59, 4);
    const rects = compactStageObstacleRects(canvas);
    expect(rects.map((rect) => [rect.left, rect.top])).toEqual([
      [59, 4],
      [8, 760],
      [380, 600]
    ]);

    // Under a full sheet the stage is inert: nothing on it to dodge.
    document.querySelector('.compact-header')!.setAttribute('inert', '');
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
