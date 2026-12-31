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

/** The same of a turned box's side, where a quarter turn leaves some noise. */
const ASKEW = 1e-9;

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
  /**
   * Where the copy `distance` along the path puts a point of the original,
   * as the build does: moved, and turned where it follows the path.
   */
  at(distance: number): (point: Vector3) => Vector3;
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
 * lose; `finer` adds that many figures, and `over` takes the next one up. The
 * numbers do not depend on the length asked for, so a shorter one never comes
 * out longer.
 */
function tidyUnder(
  length: number,
  [coarse, fine]: readonly [number, number],
  finer = 0,
  over = false
): number {
  const tidy =
    length < coarse ? 10 ** (Math.floor(Math.log10(length)) - 1) : fine;
  const step = tidy / 10 ** finer;
  const steps = over
    ? Math.ceil((length / step) * (1 - PATH_ROUNDING))
    : Math.floor((length / step) * (1 + PATH_ROUNDING));
  return Number((steps * step).toPrecision(12));
}

/** A copy's box as it stands: turned, where the copy turns with its path. */
interface PlacedBox {
  centre: Vector3;
  /** The box's own directions, each with how far it reaches either way. */
  sides: readonly { way: Vector3; half: number }[];
  /** How far it reaches along the world's axes. */
  reach: Vector3;
  /** Whether its sides stand off the world's axes. */
  askew: boolean;
}

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function less(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function placedBox(
  box: PatternBox,
  place: (point: Vector3) => Vector3
): PlacedBox {
  const middle = {
    x: (box.min.x + box.max.x) / 2,
    y: (box.min.y + box.max.y) / 2,
    z: (box.min.z + box.max.z) / 2
  };
  const centre = place(middle);
  const sides = AXES.map((axis) => {
    const end = place({ ...middle, [axis]: middle[axis] + 1 });
    return {
      way: { x: end.x - centre.x, y: end.y - centre.y, z: end.z - centre.z },
      half: (box.max[axis] - box.min[axis]) / 2
    };
  });
  const reach = (axis: (typeof AXES)[number]) =>
    sides.reduce((sum, { way, half }) => sum + Math.abs(way[axis]) * half, 0);
  return {
    centre,
    sides,
    reach: { x: reach('x'), y: reach('y'), z: reach('z') },
    askew: sides.some(({ way }) =>
      AXES.some((axis) => {
        const along = Math.abs(way[axis]);
        return along > ASKEW && along < 1 - ASKEW;
      })
    )
  };
}

const WORLD: Readonly<Record<(typeof AXES)[number], Vector3>> = {
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 }
};

/**
 * Whether `parts` holds for some direction that could part two boxes, given
 * how much of it they fill. One does part any two that do not meet: one of
 * the world's axes, or for boxes off them, one square to a side of either or
 * to an edge of each.
 */
function someWay(
  a: PlacedBox,
  b: PlacedBox,
  parts: (way: Vector3, filled: number) => boolean
): boolean {
  if (AXES.some((axis) => parts(WORLD[axis], a.reach[axis] + b.reach[axis])))
    return true;
  if (!a.askew && !b.askew) return false;
  const along = (way: Vector3) => {
    const length = Math.sqrt(dot(way, way));
    if (length <= ASKEW) return false;
    const one = { x: way.x / length, y: way.y / length, z: way.z / length };
    let filled = 0;
    for (const side of a.sides)
      filled += Math.abs(dot(side.way, one)) * side.half;
    for (const side of b.sides)
      filled += Math.abs(dot(side.way, one)) * side.half;
    return parts(one, filled);
  };
  return (
    a.sides.some(({ way }) => along(way)) ||
    b.sides.some(({ way }) => along(way)) ||
    a.sides.some(({ way: one }) =>
      b.sides.some(({ way: other }) =>
        along({
          x: one.y * other.z - one.z * other.y,
          y: one.z * other.x - one.x * other.z,
          z: one.x * other.y - one.y * other.x
        })
      )
    )
  );
}

/**
 * The spacings tried on a path, as shares of the widest it has room for: the
 * widest first and evenly down, then ever closer, for a feature that is small
 * beside its path. Their number is what bounds the work, however long the
 * path is.
 */
const TRIED: readonly number[] = [
  ...Array.from({ length: 96 }, (_unused, index) => 1 - index / 96),
  ...Array.from({ length: 40 }, (_unused, index) => 0.7 ** (index + 1) / 96)
];
const TRIED_CLOSEST_FIRST: readonly number[] = [...TRIED].reverse();

/** The most halvings between a spacing that will do and one that will not. */
const HALVINGS = 24;

/**
 * The most work one start may take, in pairs of copies compared, with a copy
 * placed worth twenty of them: about ten milliseconds, for a start is worked
 * out on every render until the user sets one. Near a hundred copies that
 * keep meeting come to it, and so may a few on a curve with no room for them;
 * they take what was found by then.
 */
const MOST_WORK = 100_000;
const PLACING = 20;

/**
 * How much shorter than evenly spread the last search's shortest steps are:
 * most are longer, and leave more of the work for the rest.
 */
const SHORTER = 4;

/** The figures added, at most, to a spacing that fits between tidy numbers. */
const FINEST = 4;

/**
 * The spacing for copies on a path, `share` or less, in the unit shown: the
 * widest tidy number that keeps each copy a gap from the others and on the
 * part, and what comes nearest to that where none does.
 */
function spacingOnPath(
  share: number,
  steps: readonly [number, number],
  count: number,
  placeAt: (spacing: number, index: number) => (point: Vector3) => Vector3,
  box: PatternBox | null,
  part: PatternBox | null,
  slack: number
): number {
  const tidy = (length: number) => tidyUnder(length, steps);
  if (!box) return tidy(share);

  // One spacing's copies, each placed when it is first asked for.
  let work = 0;
  let placedFor = NaN;
  let placed: PlacedBox[] = [];
  const copy = (spacing: number, index: number) => {
    if (spacing !== placedFor) {
      placedFor = spacing;
      placed = [];
    }
    const there = placed[index];
    if (there) return there;
    work += PLACING;
    return (placed[index] = placedBox(box, placeAt(spacing, index)));
  };
  const onPart = (spacing: number, within: PatternBox) => {
    for (let index = count - 1; index > 0; index -= 1) {
      const { centre, reach } = copy(spacing, index);
      if (
        AXES.some(
          (axis) =>
            centre[axis] - reach[axis] < within.min[axis] - slack ||
            centre[axis] + reach[axis] > within.max[axis] + slack
        )
      ) {
        return false;
      }
    }
    return true;
  };
  // The two copies that met last are asked first: at the next spacing they
  // most likely meet again, and no others need be looked at.
  let met: [number, number] = [0, 1];
  // How far apart the middles of two copies stand, along a direction they
  // fill `size` of. Mesh noise may take a hair off the gap, never all of it: a
  // side thinner than that would be clear of itself.
  const needed = (size: number, gap: number) =>
    Math.max(size * (1 + gap) - slack, size + slack);
  /** Whether the copies are `gap` apart, and on `within` where it is given. */
  const clear = (
    spacing: number,
    gap: number,
    within: PatternBox | null = null
  ) => {
    const apart = (one: number, other: number) => {
      work += 1;
      if (work > MOST_WORK) return false;
      const a = copy(spacing, one);
      const b = copy(spacing, other);
      const between = less(b.centre, a.centre);
      return someWay(
        a,
        b,
        (way, filled) => Math.abs(dot(between, way)) >= needed(filled, gap)
      );
    };
    if (met[1] < count && !apart(...met)) return false;
    if (within && !onPart(spacing, within)) return false;
    for (let other = 1; other < count; other += 1) {
      for (let one = other - 1; one >= 0; one -= 1) {
        if (!apart(one, other)) {
          met = [one, other];
          return false;
        }
      }
    }
    return true;
  };

  /** The first spacing tried that will do, up to the edge of those that will. */
  const search = (
    will: (spacing: number) => boolean,
    round: (length: number) => number = tidy,
    shares = TRIED
  ): number | null => {
    let not: number | null = null;
    for (const tried of shares) {
      if (work > MOST_WORK) return null;
      let found = round(share * tried);
      if (found === not) continue;
      if (!will(found)) {
        not = found;
        continue;
      }
      for (let halving = 0; not !== null && halving < HALVINGS; halving += 1) {
        const middle: number = round((found + not) / 2);
        if (middle === found || middle === not) break;
        if (will(middle)) found = middle;
        else not = middle;
      }
      return found;
    }
    return null;
  };

  /**
   * The closest spacing that keeps the copies apart, for a path where those
   * that do lie between the ones tried. From none up, each step goes to where
   * the two copies that meet part, which is known while both run straight on.
   */
  const closest = (): number | null => {
    const began = work;
    met = [0, 1];
    let at = 0;
    for (let tries = 1; at < share && work < MOST_WORK; tries += 1) {
      if (clear(at, 0)) return at;
      const [one, other] = met;
      const a = copy(at, one);
      const b = copy(at, other);
      // Never so short that the work runs out before the path does.
      const least =
        ((share - at) * (work - began)) /
        (tries * SHORTER * Math.max(MOST_WORK - work, 1));
      const pace = (index: number, from: PlacedBox, step: number) => {
        const by = less(copy(at + step, index).centre, from.centre);
        return { x: by.x / step, y: by.y / step, z: by.z / step };
      };
      const paceA = pace(one, a, least);
      const paceB = pace(other, b, least);
      const between = less(b.centre, a.centre);
      const parting = less(paceB, paceA);
      let step = share - at;
      someWay(a, b, (way, filled) => {
        const rate = dot(parting, way);
        if (Math.abs(rate) > ASKEW) {
          const left = needed(filled, 0) - Math.sign(rate) * dot(between, way);
          step = Math.min(step, left / Math.abs(rate));
        }
        return false;
      });
      step += share * ROUNDING;
      // A path that bends on the way is longer than the way straight on.
      const straight = (index: number, from: PlacedBox, before: Vector3) => {
        const off = less(pace(index, from, step), before);
        return Math.sqrt(dot(off, off)) * step <= slack * STEP_SLACK;
      };
      while (
        step > least &&
        !(straight(one, a, paceA) && straight(other, b, paceB))
      ) {
        step /= 2;
      }
      at += Math.max(step, least);
    }
    return null;
  };

  for (const gap of [GAP, 0]) {
    const apart = (spacing: number) => clear(spacing, gap);
    // Where the part has no room for them all, apart wins, as close as that
    // allows, as it does along a direction.
    const found = part
      ? (search((spacing) => clear(spacing, gap, part)) ??
        search(apart, tidy, TRIED_CLOSEST_FIRST))
      : search(apart);
    if (found !== null) return found;
    // Between two tidy numbers there may still be one that will do. Far above
    // a step the tries lie further apart than those, and only the widest is
    // worth another.
    const between = search(
      apart,
      (length) => length,
      share > TRIED.length * steps[1] ? [1] : TRIED
    );
    if (between !== null) {
      for (let finer = 1; finer <= FINEST; finer += 1) {
        const finely = tidyUnder(between, steps, finer);
        if (apart(finely)) return finely;
      }
      return between;
    }
  }
  const narrow = closest();
  if (narrow !== null) {
    for (let finer = 0; finer <= FINEST; finer += 1) {
      const finely = tidyUnder(narrow, steps, finer, true);
      if (finely <= share && clear(finely, 0)) return finely;
    }
    return narrow;
  }
  // The path has no room for them: they share it out all the same, for past
  // its end there is nowhere to put a copy.
  return tidy(share);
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
    // As along a direction, a feature with no size says nothing of its part.
    const sized = box && AXES.some((axis) => box.max[axis] > box.min[axis]);
    const spacing = spacingOnPath(
      inShown(along.length) / gaps,
      TIDY_STEPS[shown],
      count,
      (between, index) => along.at(inUnits(between) * index),
      box,
      sized && part ? boxAround([part]) : null,
      inUnits(slack)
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
