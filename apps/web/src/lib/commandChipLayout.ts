/**
 * Keeps an in-place command's value chips apart on screen.
 *
 * Each chip stands over its own handle in the model, and several handles can
 * project onto nearly one point: a hole's diameter chip sits on the bore's
 * rim and its countersink chip on the step's, 3 mm apart on a face seen
 * small, so "Countersink ⌀ 12 mm" covered "⌀ 6" and neither Fit nor any
 * zoom the face allowed pulled them apart (F005, production QA 29 Oct
 * 2026). Placement here is per frame from the projected positions, so a
 * chip never drifts: the first chip keeps its place, and each later one
 * moves the least distance that clears every chip before it, staying in
 * the stage. The caller draws a leader from a moved chip to its handle.
 */

/** A chip's box, by its centre, in CSS pixels. */
export interface ChipBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ChipOffset {
  dx: number;
  dy: number;
}

/** The clear space kept between two chips. */
export const COMMAND_CHIP_GAP_PX = 4;

/**
 * What a chip on the stage goes under, or covers: the top bar's islands, the
 * rails, the view cube, the modeling guide and a notice. On a phone they
 * leave the model little more than its own size, and a tall shape's Height
 * stood under the mode switch, its Radius over the cube.
 */
const COMMAND_CHIP_KEEP_OUTS =
  '.topbar > .topbar-island, .workspace-column-float > *, .instrument-rail, .orientation-cube, .workspace-tour, .workspace-toast:not(.hidden) .workspace-toast-pill, .toast:not(.closing)';

/** Those as drawn now, in viewport pixels. */
export function commandChipKeepOuts(canvas: Element): DOMRect[] {
  return [
    ...(canvas
      .closest('.app-shell')
      ?.querySelectorAll<HTMLElement>(COMMAND_CHIP_KEEP_OUTS) ?? [])
  ]
    .filter((element) => {
      if (getComputedStyle(element).visibility === 'hidden') return false;
      // A status steps aside unseen while a toast or progress has its row.
      // One fading in counts from the start, or a chip would move twice.
      const notice = element.closest('.workspace-toast, .toast');
      return (
        !notice ||
        getComputedStyle(notice).opacity !== '0' ||
        Boolean(notice.getAnimations?.().length)
      );
    })
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0);
}

/**
 * Clearance a chip keeps from a handle's grip, in CSS pixels: past the
 * ball's drawn size, so the chip never takes the press meant for it.
 */
export const COMMAND_CHIP_GRIP_CLEARANCE_PX = 14;

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const EPSILON = 0.01;

function rectOf(x: number, y: number, width: number, height: number): Rect {
  return {
    left: x - width / 2,
    top: y - height / 2,
    right: x + width / 2,
    bottom: y + height / 2
  };
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.left < b.right + gap - EPSILON &&
    b.left < a.right + gap - EPSILON &&
    a.top < b.bottom + gap - EPSILON &&
    b.top < a.bottom + gap - EPSILON
  );
}

function inside(rect: Rect, bounds: ChipBounds): boolean {
  return (
    rect.left >= bounds.left - EPSILON &&
    rect.right <= bounds.right + EPSILON &&
    rect.top >= bounds.top - EPSILON &&
    rect.bottom <= bounds.bottom + EPSILON
  );
}

/**
 * How far each chip moves, by id, to clear the chips placed before it (in
 * the order given). A chip that overlaps nothing stays; one that no move
 * beside an earlier chip clears inside `bounds` stays too, rather than
 * leaving the stage.
 *
 * One that moves keeps off the `grips` too, the handles a hand drags and
 * the line an extrude measures: a pattern copy's number, stepping off the
 * Spacing chip, landed on its arrow and took the press meant for it.
 *
 * Every chip keeps off `fixed`, what stands on the stage and does not move
 * for a chip: an extrude's distance arrow, which its Draft chip lay across
 * after a short drag, and the name of the axis a revolve turns about, which
 * its angle chip hid.
 */
export function separateChips(
  chips: readonly ChipBox[],
  bounds: ChipBounds,
  grips: readonly { x: number; y: number }[] = [],
  fixed: readonly ChipBounds[] = [],
  gap = COMMAND_CHIP_GAP_PX
): Map<string, ChipOffset> {
  const held = grips.map(({ x, y }) =>
    rectOf(
      x,
      y,
      COMMAND_CHIP_GRIP_CLEARANCE_PX * 2,
      COMMAND_CHIP_GRIP_CLEARANCE_PX * 2
    )
  );
  const offsets = new Map<string, ChipOffset>();
  const placed: Rect[] = [...fixed];
  for (const chip of chips) {
    const { width, height } = chip;
    const home = rectOf(chip.x, chip.y, width, height);
    const blocked = (rect: Rect) =>
      placed.some((other) => overlaps(rect, other, gap));
    if (width <= 0 || height <= 0 || !blocked(home)) {
      offsets.set(chip.id, { dx: 0, dy: 0 });
      placed.push(home);
      continue;
    }
    // Beside each earlier chip: above, below, left and right of it. The
    // nearest that clears them all wins; chips are wide and short, so that
    // is usually a step up or down.
    let best = null as { x: number; y: number; distance: number } | null;
    const consider = (x: number, y: number, overGrips = false) => {
      const distance = Math.hypot(x - chip.x, y - chip.y);
      if (best && distance >= best.distance - EPSILON) return;
      const rect = rectOf(x, y, width, height);
      if (!inside(rect, bounds) || blocked(rect)) return;
      if (!overGrips && held.some((grip) => overlaps(rect, grip, 0))) return;
      best = { x, y, distance };
    };
    const steps = (other: Rect, away: number) => ({
      xs: [other.left - away - width / 2, other.right + away + width / 2],
      ys: [other.top - away - height / 2, other.bottom + away + height / 2]
    });
    const beside = [...placed, ...held].map((other) => steps(other, gap));
    for (const { xs, ys } of beside) {
      for (const y of ys) consider(chip.x, y);
      for (const x of xs) consider(x, chip.y);
    }
    // No straight step clears them where a phone's stage is hemmed in on
    // every side: over beside one, up or down past another. Then over a
    // handle, whose value can be typed here instead of dragged there.
    // (Right up to a grip's clearance, which is all a chip owes it.)
    const all = [...beside, ...held.map((grip) => steps(grip, 0))];
    for (const overGrips of [false, true]) {
      if (best) break;
      const xs = [chip.x, ...all.flatMap((other) => other.xs)];
      const ys = [chip.y, ...all.flatMap((other) => other.ys)];
      for (const x of xs) for (const y of ys) consider(x, y, overGrips);
    }
    if (!best) {
      offsets.set(chip.id, { dx: 0, dy: 0 });
      placed.push(home);
      continue;
    }
    offsets.set(chip.id, { dx: best.x - chip.x, dy: best.y - chip.y });
    placed.push(rectOf(best.x, best.y, width, height));
  }
  return offsets;
}

/** A leader from a moved chip's edge to the point it labels. */
export interface ChipLeader {
  /** Where it starts, from the chip box's top-left corner. */
  x: number;
  y: number;
  length: number;
  /** Clockwise from the +x axis, in degrees. */
  angleDeg: number;
}

/**
 * The leader for a chip whose box is centred at `moved`, pointing back at
 * `target` (its handle's screen point), both in the same pixels: it runs
 * from where the line to the target leaves the box. None when the target is
 * under the box or too close to need one.
 */
export function chipLeader(
  moved: { x: number; y: number },
  target: { x: number; y: number },
  width: number,
  height: number,
  minLength = 4
): ChipLeader | null {
  const vx = target.x - moved.x;
  const vy = target.y - moved.y;
  const tx = vx === 0 ? Infinity : width / 2 / Math.abs(vx);
  const ty = vy === 0 ? Infinity : height / 2 / Math.abs(vy);
  const t = Math.min(tx, ty);
  if (!(t < 1)) return null;
  const length = Math.hypot(vx, vy) * (1 - t);
  if (length < minLength) return null;
  return {
    x: width / 2 + vx * t,
    y: height / 2 + vy * t,
    length,
    angleDeg: (Math.atan2(vy, vx) * 180) / Math.PI
  };
}
