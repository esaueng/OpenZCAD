import { convertLength, type UnitSystem, type Vector3 } from '@openzcad/shared';

/**
 * The spacing a new linear, grid or path pattern starts from: decided here
 * for all of them, and only when a pattern is created. A stored pattern keeps
 * what it stores, and one that stores no spacing keeps the build's fallback.
 *
 * The spacing is the size of what is repeated along the direction and a
 * quarter of it again as the gap, rounded up to a tidy number in the unit
 * lengths are shown in. A small body keeps the 20 mm it always started from,
 * so only a pattern whose copies would run into each other starts elsewhere.
 * A path has a length to share out instead: its copies start as far apart as
 * it has room for.
 */

/**
 * A small body's spacing, in millimetres, rounded like any other, and any
 * pattern's until what it repeats and the way it runs are known.
 */
const SMALL_BODY_MM = 20;

/** The gap between two copies, as a share of the size repeated. */
const GAP = 0.25;

/**
 * What a spacing is rounded to in each unit, coarsest first: 5 mm, or a
 * quarter inch. The finer step is for a feature on a part with no room for
 * the coarse one.
 */
const TIDY_STEPS: Readonly<Record<UnitSystem, readonly [number, number]>> = {
  mm: [5, 1],
  cm: [0.5, 0.1],
  m: [0.005, 0.001],
  inch: [0.25, 0.125]
};

/**
 * The share of a coarse step a size may miss a tidy number by and still be on
 * it: display meshes hold single-precision positions, so a 16 mm body is
 * 16.0000002.
 */
const STEP_SLACK = 1e-3;

/** The share of a step that is arithmetic's own: 0.6 / 0.1 is not quite 6. */
const ROUNDING = 1e-9;

/**
 * The same as a share of a path's length, well under the 1e-9 of it by which
 * the last copy may pass the end.
 */
const PATH_ROUNDING = 1e-12;

/** A direction's part this small runs along the other axes. */
const ALONG = 1e-9;

export interface PatternBox {
  min: Vector3;
  max: Vector3;
}

const AXES = ['x', 'y', 'z'] as const;

function boxAround(boxes: readonly PatternBox[]): PatternBox | null {
  if (boxes.length === 0) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const box of boxes) {
    for (const axis of AXES) {
      min[axis] = Math.min(min[axis], box.min[axis]);
      max[axis] = Math.max(max[axis], box.max[axis]);
    }
  }
  return AXES.every(
    (axis) =>
      Number.isFinite(min[axis]) &&
      Number.isFinite(max[axis]) &&
      max[axis] >= min[axis]
  )
    ? { min, max }
    : null;
}

/** How far `box` moves along the unit `direction` before it leaves `part`. */
function roomAlong(
  box: PatternBox,
  part: PatternBox,
  direction: Vector3
): number {
  const ways = AXES.flatMap((axis) => {
    const along = direction[axis];
    if (Math.abs(along) <= ALONG) return [];
    const left =
      along > 0
        ? part.max[axis] - box.max[axis]
        : box.min[axis] - part.min[axis];
    return [left / Math.abs(along)];
  });
  return Math.min(...ways);
}

/** A path copies run along, in the unit of the boxes. */
export interface PatternRun {
  length: number;
  /** Whether it ends where it starts, where the original already stands. */
  closed: boolean;
  /** How a copy `distance` along the path is moved from the original. */
  at(distance: number): Vector3;
}

export interface PatternSpacingInput {
  /** What is repeated: a body, or each repeated feature's own box. */
  boxes: readonly PatternBox[];
  /**
   * The way the copies run: a direction of any length, or a path. Null while
   * a path is not picked, or cannot be read.
   */
  along: Vector3 | PatternRun | null;
  /** The unit the boxes and the answer are in. */
  units: UnitSystem;
  /** The unit lengths are shown in, whose tidy numbers are used. */
  shown?: UnitSystem;
  /**
   * The part a repeated feature is on, which its copies stay on where it has
   * the room; absent for a body, which has nothing to stay on.
   */
  part?: PatternBox | null;
  /** How many the pattern has, the original included. */
  count?: number;
}

/**
 * `length`, or the next tidy number under it: a whole fine step, and two
 * figures under a coarse one, where a fine step is too much of the length to
 * lose. The numbers do not depend on the length asked for, so a shorter one
 * never comes out longer.
 */
function tidyUnder(length: number, coarse: number, fine: number): number {
  const step =
    length < coarse ? 10 ** (Math.floor(Math.log10(length)) - 1) : fine;
  const steps = Math.floor((length / step) * (1 + PATH_ROUNDING));
  return Number((steps * step).toPrecision(12));
}

/**
 * The widest tidy spacing, `share` or less, that keeps every copy on a path
 * clear of the others and on the part. Lengths are in the unit shown.
 */
function spacingOnPath(
  share: number,
  [coarse, fine]: readonly [number, number],
  /** How the copies are moved that far apart, the original first. */
  copiesAt: (spacing: number) => Vector3[],
  apart: (a: Vector3, b: Vector3) => boolean,
  onPart: (copy: Vector3) => boolean
): number {
  const most = tidyUnder(share, coarse, fine);
  const least = Math.min(most, fine) / 100;
  let closest: number | null = null;
  for (
    let spacing = most;
    spacing > least;
    spacing = tidyUnder(spacing * (1 - ROUNDING), coarse, fine)
  ) {
    const copies = copiesAt(spacing);
    const clear = copies.every((copy, index) =>
      copies.slice(0, index).every((other) => apart(other, copy))
    );
    if (!clear) continue;
    if (copies.every(onPart)) return spacing;
    closest = spacing;
  }
  // Where the part has no room for them all, apart wins, as close as that
  // allows. Where the path has none, they share it out all the same: past
  // its end there is nowhere to put a copy.
  return closest ?? most;
}

/**
 * The spacing a new pattern starts from, in `units`. With nothing measured
 * (no pick, a body with no mesh, no direction, a path not known yet) it is a
 * small body's.
 */
export function defaultPatternSpacing({
  boxes,
  along,
  units,
  shown = units,
  part = null,
  count = 3
}: PatternSpacingInput): number {
  const box = boxAround(boxes);
  const inShown = (value: number) => convertLength(value, units, shown);
  const inUnits = (value: number) => convertLength(value, shown, units);
  const [coarse, fine] = TIDY_STEPS[shown];
  const slack = coarse * STEP_SLACK;
  const stored = (steps: number) =>
    Number(inUnits(steps * fine).toPrecision(12));

  if (along && 'at' in along) {
    // On a closed path the last gap leads back to the original.
    const gaps = Math.max(along.closed ? count : count - 1, 1);
    const within = part && boxAround([part]);
    const loose = inUnits(slack);
    const spacing = spacingOnPath(
      inShown(along.length) / gaps,
      TIDY_STEPS[shown],
      (between) =>
        Array.from({ length: count }, (_unused, index) =>
          along.at(inUnits(between) * index)
        ),
      // The copies are moved, so two are apart where one axis parts their
      // boxes. One that turns to follow the path is measured as it stands.
      (a, b) =>
        !box ||
        AXES.some(
          (axis) =>
            Math.abs(a[axis] - b[axis]) >=
            (box.max[axis] - box.min[axis]) * (1 + GAP) - loose
        ),
      (copy) =>
        !box ||
        !within ||
        AXES.every(
          (axis) =>
            box.min[axis] + copy[axis] >= within.min[axis] - loose &&
            box.max[axis] + copy[axis] <= within.max[axis] + loose
        )
    );
    return Number(inUnits(spacing).toPrecision(12));
  }

  // Each length is counted in whole fine steps once, and only those counts are
  // compared: rounded twice, one length could fall on both sides of a step and
  // the spacing would grow with the count.
  const toCoarse = Math.round(coarse / fine);
  const reaching = (length: number) =>
    Math.max(1, Math.ceil((length - slack) / fine - ROUNDING));
  const clearing = (least: number) =>
    Math.ceil(
      Math.max(least, reaching(convertLength(SMALL_BODY_MM, 'mm', shown))) /
        toCoarse
    ) * toCoarse;

  const length = along ? Math.hypot(along.x, along.y, along.z) : 0;
  if (!along || !box || !Number.isFinite(length) || length <= ALONG) {
    return stored(clearing(0));
  }
  const way = {
    x: along.x / length,
    y: along.y / length,
    z: along.z / length
  };
  // The box's shadow on the direction: copies this far apart never meet,
  // whatever the direction and the shape inside the box.
  const extent = inShown(
    AXES.reduce(
      (sum, axis) =>
        sum + Math.abs(way[axis]) * (box.max[axis] - box.min[axis]),
      0
    )
  );
  const least = reaching(extent * (1 + GAP));
  const wanted = clearing(least);

  // A feature with no size along the direction (one the mesh cannot measure)
  // says nothing of how close its copies may come.
  const onPart = part && extent > 0 && boxAround([part]);
  if (!onPart) return stored(wanted);
  // The last copy keeps the same gap to the part's edge.
  const most =
    (inShown(roomAlong(box, onPart, way)) - extent * GAP) /
    Math.max(count - 1, 1);
  const fits = Math.floor((most + slack) / fine + ROUNDING);
  if (wanted <= fits) return stored(wanted);
  const tidy = Math.floor(fits / toCoarse) * toCoarse;
  if (tidy >= least) return stored(tidy);
  // Where no spacing keeps the copies both apart and on the part, apart wins,
  // as close as that allows: one more copy never spreads the others.
  return stored(Math.max(fits, least));
}
