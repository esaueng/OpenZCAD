import { convertLength, type UnitSystem, type Vector3 } from '@openzcad/shared';

/**
 * The spacing a new linear or grid pattern starts from: decided here for
 * every direction, and only when a pattern is created. A stored pattern keeps
 * what it stores, and one that stores no spacing keeps the build's fallback.
 *
 * The spacing is the size of what is repeated along the direction and a
 * quarter of it again as the gap, rounded up to a tidy number in the unit
 * lengths are shown in. A small body keeps the 20 mm it always started from,
 * so only a pattern whose copies would run into each other starts elsewhere.
 */

/** A small body's spacing, in millimetres, rounded like any other. */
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

export interface PatternSpacingInput {
  /** What is repeated: a body, or each repeated feature's own box. */
  boxes: readonly PatternBox[];
  /** The way the copies run; any length. */
  direction: Vector3;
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
 * The spacing a new pattern starts from, in `units`, or null when nothing is
 * measured (no pick, a body with no mesh, no direction): the tool's own
 * first value then stands.
 */
export function defaultPatternSpacing({
  boxes,
  direction,
  units,
  shown = units,
  part = null,
  count = 3
}: PatternSpacingInput): number | null {
  const box = boxAround(boxes);
  const length = Math.hypot(direction.x, direction.y, direction.z);
  if (!box || !Number.isFinite(length) || length <= ALONG) return null;
  const way = {
    x: direction.x / length,
    y: direction.y / length,
    z: direction.z / length
  };
  const inShown = (value: number) => convertLength(value, units, shown);
  // The box's shadow on the direction: copies this far apart never meet,
  // whatever the direction and the shape inside the box.
  const extent = inShown(
    AXES.reduce(
      (sum, axis) =>
        sum + Math.abs(way[axis]) * (box.max[axis] - box.min[axis]),
      0
    )
  );
  const apart = extent * (1 + GAP);
  const [coarse, fine] = TIDY_STEPS[shown];
  // Each length is counted in whole fine steps once, and only those counts are
  // compared: rounded twice, one length could fall on both sides of a step and
  // the spacing would grow with the count.
  const toCoarse = Math.round(coarse / fine);
  const slack = coarse * STEP_SLACK;
  const reaching = (length: number) =>
    Math.max(1, Math.ceil((length - slack) / fine - ROUNDING));
  const stored = (steps: number) =>
    Number(convertLength(steps * fine, shown, units).toPrecision(12));

  const least = reaching(apart);
  const smallBody = reaching(convertLength(SMALL_BODY_MM, 'mm', shown));
  const wanted = Math.ceil(Math.max(least, smallBody) / toCoarse) * toCoarse;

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
