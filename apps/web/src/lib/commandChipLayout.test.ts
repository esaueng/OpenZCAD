import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chipLeader,
  COMMAND_CHIP_GAP_PX,
  commandChipKeepOuts,
  separateChips,
  type ChipBox
} from './commandChipLayout';

const STAGE = { left: 0, top: 0, right: 1000, bottom: 700 };

function boxes(
  chips: readonly ChipBox[],
  offsets: Map<string, { dx: number; dy: number }>
) {
  return chips.map((chip) => {
    const { dx, dy } = offsets.get(chip.id)!;
    return {
      left: chip.x + dx - chip.width / 2,
      right: chip.x + dx + chip.width / 2,
      top: chip.y + dy - chip.height / 2,
      bottom: chip.y + dy + chip.height / 2
    };
  });
}

function anyOverlap(rects: ReturnType<typeof boxes>): boolean {
  return rects.some((a, i) =>
    rects.some(
      (b, j) =>
        i < j &&
        a.left < b.right &&
        b.left < a.right &&
        a.top < b.bottom &&
        b.top < a.bottom
    )
  );
}

describe('separateChips', () => {
  it('pulls a hole step chip off the diameter chip it covered', () => {
    // F005, as 57-hole-fit-chip-overlap.png drew it: "⌀ 6" at (560, 395)
    // under "Countersink ⌀ 12 mm" at (638, 388), and "90°" above both.
    const chips: ChipBox[] = [
      { id: 'diameter', x: 560, y: 395, width: 52, height: 20 },
      { id: 'countersinkDiameter', x: 638, y: 388, width: 146, height: 20 },
      { id: 'countersinkAngleDeg', x: 578, y: 360, width: 40, height: 20 }
    ];
    const offsets = separateChips(chips, STAGE);
    // The bore's own chip, the command's first value, keeps its place.
    expect(offsets.get('diameter')).toEqual({ dx: 0, dy: 0 });
    expect(offsets.get('countersinkDiameter')).not.toEqual({ dx: 0, dy: 0 });
    const rects = boxes(chips, offsets);
    expect(anyOverlap(rects)).toBe(false);
    // Moved the least way: a step up past the diameter chip, not across.
    expect(offsets.get('countersinkDiameter')!.dy).toBeLessThan(0);
    expect(offsets.get('countersinkDiameter')!.dx).toBe(0);
  });

  it('keeps a chip that moves off the handles a hand drags', () => {
    // A linear pattern's Spacing chip under its arrow, and the number of the
    // copy it covered: the nearest clear place was the arrow itself.
    const chips: ChipBox[] = [
      { id: 'spacing', x: 954, y: 592, width: 103, height: 28 },
      { id: 'instance:1', x: 923, y: 585, width: 22, height: 22 }
    ];
    const grip = { x: 923, y: 564 };
    const away = separateChips(chips, STAGE, [grip]);
    const [, tag] = boxes(chips, away);
    expect(anyOverlap(boxes(chips, away))).toBe(false);
    expect(
      tag!.left < grip.x + 12 &&
        tag!.right > grip.x - 12 &&
        tag!.top < grip.y + 12 &&
        tag!.bottom > grip.y - 12
    ).toBe(false);
  });

  it('moves a chip off what stands on the stage, even from its own place', () => {
    // A circle extruded -6 mm at 1280 px: the arrow is short, and the Draft
    // chip's own place, the middle of the wall, lay over its upper half.
    const arrow = { left: 666, top: 315, right: 686, bottom: 385 };
    const chips: ChipBox[] = [
      { id: 'draft', x: 650, y: 336, width: 64, height: 28 }
    ];
    const [draft] = boxes(chips, separateChips(chips, STAGE, [], [arrow]));
    expect(draft!.right).toBeLessThanOrEqual(
      arrow.left - COMMAND_CHIP_GAP_PX + 0.01
    );
    // It stays level with its wall, one step to the side.
    expect(draft!.top).toBe(322);
  });

  it('lands a chip that moves off the arrow clear of the span behind it', () => {
    // The same cut at 1440 px: the nearest place was a step up, across the
    // white line that measures it.
    const arrow = { left: 745, top: 308, right: 765, bottom: 370 };
    const chips: ChipBox[] = [
      { id: 'draft', x: 722, y: 331, width: 64, height: 28 }
    ];
    const grip = { x: 722, y: 318 };
    const place = (span: { x: number; y: number }[]) =>
      boxes(chips, separateChips(chips, STAGE, [grip, ...span], [arrow]))[0]!;
    expect(place([]).bottom).toBeLessThan(arrow.top);
    const clear = place([
      { x: 755, y: 268 },
      { x: 755, y: 303 }
    ]);
    expect(clear.right).toBeLessThanOrEqual(grip.x - 14);
    expect(clear.top).toBe(317);
  });

  it('leaves chips that already stand apart where they are', () => {
    const chips: ChipBox[] = [
      { id: 'a', x: 100, y: 100, width: 60, height: 20 },
      { id: 'b', x: 100, y: 130, width: 60, height: 20 },
      { id: 'c', x: 300, y: 100, width: 60, height: 20 }
    ];
    for (const offset of separateChips(chips, STAGE).values()) {
      expect(offset).toEqual({ dx: 0, dy: 0 });
    }
  });

  it('stacks chips that project onto one point, with the gap between', () => {
    const chips: ChipBox[] = ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      x: 400,
      y: 300,
      width: 80,
      height: 20
    }));
    const offsets = separateChips(chips, STAGE);
    const rects = boxes(chips, offsets);
    expect(anyOverlap(rects)).toBe(false);
    const tops = rects.map((rect) => rect.top).sort((a, b) => a - b);
    for (let index = 1; index < tops.length; index += 1) {
      expect(tops[index]! - tops[index - 1]!).toBeGreaterThanOrEqual(
        20 + COMMAND_CHIP_GAP_PX - 0.01
      );
    }
  });

  it('keeps a moved chip inside the stage', () => {
    // At the stage's top edge there is no room above: it goes below.
    const chips: ChipBox[] = [
      { id: 'a', x: 200, y: 10, width: 80, height: 20 },
      { id: 'b', x: 210, y: 12, width: 80, height: 20 }
    ];
    const offsets = separateChips(chips, STAGE);
    const [, moved] = boxes(chips, offsets);
    expect(moved!.top).toBeGreaterThanOrEqual(STAGE.top);
    expect(offsets.get('b')!.dy).toBeGreaterThan(0);
  });

  it('brings a chip out from under the top bar, off its arrow', () => {
    // A cylinder at 360 × 640: its Height stood under the mode switch.
    const modes = { left: 10, top: 54, right: 350, bottom: 106 };
    const chips: ChipBox[] = [
      { id: 'height', x: 180, y: 92, width: 90, height: 28 }
    ];
    const arrow = { x: 180, y: 148 };
    const [height] = boxes(
      chips,
      separateChips(
        chips,
        { left: 12, top: 106, right: 284, bottom: 468 },
        [arrow],
        [modes]
      )
    );
    expect(height!.left).toBe(135);
    expect(height!.top).toBeGreaterThanOrEqual(modes.bottom);
    expect(height!.top < arrow.y + 14 && height!.bottom > arrow.y - 14).toBe(
      false
    );
  });

  it('goes over and down where no one step clears a hemmed-in stage', () => {
    // The guide opened at 360 × 640: the cube beside the chip, the guide
    // under both, and only the corner above and to the right is clear.
    const stage = { left: 12, top: 106, right: 298, bottom: 468 };
    const cube = { left: 72, top: 128, right: 160, bottom: 216 };
    const guide = { left: 72, top: 226, right: 288, bottom: 450 };
    const modes = { left: 10, top: 54, right: 350, bottom: 106 };
    const chips: ChipBox[] = [
      { id: 'radius', x: 150, y: 232, width: 90, height: 28 }
    ];
    const [radius] = boxes(
      chips,
      separateChips(chips, stage, [], [modes, cube, guide])
    );
    expect(radius!.left).toBeGreaterThanOrEqual(cube.right);
    expect(radius!.right).toBeLessThanOrEqual(stage.right);
    expect(radius!.bottom).toBeLessThanOrEqual(guide.top);
  });

  it('stands over a handle only where nothing else is clear', () => {
    const stage = { left: 0, top: 0, right: 100, bottom: 90 };
    const cover = { left: 0, top: 50, right: 100, bottom: 90 };
    const chips: ChipBox[] = [
      { id: 'width', x: 50, y: 60, width: 90, height: 28 }
    ];
    const grip = { x: 50, y: 20 };
    const [over] = boxes(chips, separateChips(chips, stage, [grip], [cover]));
    expect(over!.bottom).toBeLessThanOrEqual(cover.top);
    // Just enough beside it is enough: the handle's clearance, no gap more.
    const [snug] = boxes(
      chips,
      separateChips(chips, { ...stage, right: 156 }, [grip], [cover])
    );
    expect(snug!.left).toBe(grip.x + 14);
    // With room beside the handle it takes that, though it is further.
    const [beside] = boxes(
      chips,
      separateChips(chips, { ...stage, right: 300 }, [grip], [cover])
    );
    expect(beside!.bottom <= cover.top || beside!.left >= cover.right).toBe(
      true
    );
    expect(beside!.left).toBeGreaterThanOrEqual(grip.x + 14);
  });

  it('leaves a chip in place when nothing inside the stage clears it', () => {
    const tight = { left: 0, top: 0, right: 80, bottom: 20 };
    const chips: ChipBox[] = [
      { id: 'a', x: 40, y: 10, width: 80, height: 20 },
      { id: 'b', x: 40, y: 10, width: 80, height: 20 }
    ];
    expect(separateChips(chips, tight).get('b')).toEqual({ dx: 0, dy: 0 });
  });
});

describe('commandChipKeepOuts', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('reads what stands over the stage and is drawn', () => {
    document.body.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <nav class="mode-switch topbar-island" data-at="54"></nav>
          <div class="topbar-island" data-at="0"></div>
        </header>
        <div class="viewer-area">
          <canvas></canvas>
          <div class="workspace-column-float" data-at="7">
            <div data-at="100"></div>
          </div>
          <svg class="orientation-cube" data-at="379"></svg>
          <aside class="workspace-tour" style="visibility: hidden" data-at="225"></aside>
          <div class="workspace-toast hidden">
            <div class="workspace-toast-pill" data-at="410"></div>
          </div>
          <div class="workspace-toast" style="opacity: 0">
            <div class="workspace-toast-pill" data-at="420"></div>
          </div>
          <div class="workspace-toast">
            <div class="workspace-toast-pill" data-at="430">
              <span class="workspace-toast-body" data-at="440"></span>
            </div>
          </div>
          <div class="toast" data-at="450"></div>
          <div class="toast closing" data-at="460"></div>
        </div>
      </div>
      <div class="workspace-tour" data-at="9"></div>`;
    // One with no box is not drawn (`display: none`), nor a hidden one.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const at = Number(this.getAttribute('data-at'));
        return new DOMRect(0, at, at && 40, at && 40);
      }
    );
    expect(
      commandChipKeepOuts(document.querySelector('canvas')!).map(({ y }) => y)
    ).toEqual([54, 100, 379, 430, 450]);
    expect(commandChipKeepOuts(document.createElement('canvas'))).toEqual([]);
    // The unseen one counts from the start of its fade in.
    const fading = document.querySelector('[style="opacity: 0"]')!;
    fading.getAnimations = () => [{} as Animation];
    expect(
      commandChipKeepOuts(document.querySelector('canvas')!).map(({ y }) => y)
    ).toEqual([54, 100, 379, 420, 430, 450]);
  });
});

describe('chipLeader', () => {
  it('runs from the moved box edge back to its handle', () => {
    // A 100 x 20 chip moved 40px below its handle.
    const leader = chipLeader({ x: 50, y: 60 }, { x: 50, y: 20 }, 100, 20)!;
    expect(leader.x).toBeCloseTo(50);
    expect(leader.y).toBeCloseTo(0);
    expect(leader.length).toBeCloseTo(30);
    expect(leader.angleDeg).toBeCloseTo(-90);
  });

  it('draws none for a handle under the chip or just at its edge', () => {
    expect(chipLeader({ x: 0, y: 0 }, { x: 10, y: 2 }, 100, 20)).toBeNull();
    expect(chipLeader({ x: 0, y: 0 }, { x: 0, y: 12 }, 100, 20)).toBeNull();
  });
});
