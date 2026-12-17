import { describe, expect, it } from 'vitest';
import type { PlaneBasis } from '@openzcad/geometry';
import {
  KERNEL_ARC_END_TOLERANCE,
  PATH_ARC_END_TOLERANCE_MM,
  circlePathSeamAngle,
  drawnPathCloses,
  pathArcSpan,
  pathJoinTolerance,
  planRoundLineCorners,
  roundLineCorners,
  sampledSweepPathRuns,
  type RoundedPathPiece
} from './exact-sweep-path';

const rad = (degrees: number) => (degrees * Math.PI) / 180;

describe('sweep path arc span', () => {
  const open = (start: number, end: number, radius = 20) => {
    const span = pathArcSpan(start, end, radius);
    if (span.kind !== 'open')
      throw new Error(`Expected open, got ${span.kind}`);
    return span.sweep;
  };

  it('keeps an ordinary arc as drawn, an end below the start one turn on', () => {
    expect(open(0, 90)).toBeCloseTo(rad(90), 12);
    expect(open(180, 450)).toBeCloseTo(rad(270), 12);
    expect(open(270, 90)).toBeCloseTo(rad(180), 12);
    expect(open(180, 539)).toBeCloseTo(rad(359), 12);
    expect(open(-90, -180)).toBeCloseTo(rad(270), 12);
  });

  it('reads exactly one turn forward as a closed path', () => {
    for (const [start, end] of [
      [180, 540],
      [0, 360],
      [-90, 270],
      [-360, 0]
    ]) {
      expect(pathArcSpan(start!, end!, 20)).toEqual({ kind: 'closed' });
      expect(pathArcSpan(start!, end!, 100_000)).toEqual({ kind: 'closed' });
    }
  });

  it('has no arc between two equal angles, or one turn backwards', () => {
    expect(pathArcSpan(180, 180, 20)).toEqual({ kind: 'none' });
    expect(pathArcSpan(0, 0, 20)).toEqual({ kind: 'none' });
    // The sketch wraps −360° to a sweep of nothing and draws no arc.
    expect(pathArcSpan(540, 180, 20)).toEqual({ kind: 'none' });
    expect(pathArcSpan(360, 0, 20)).toEqual({ kind: 'none' });
  });

  it('refuses a span past one turn before it could wrap to something else', () => {
    // Wrapped first, these were a 1° elbow, a ring, and a ring.
    expect(pathArcSpan(180, 541, 20)).toEqual({ kind: 'over' });
    expect(pathArcSpan(180, 900, 20)).toEqual({ kind: 'over' });
    expect(pathArcSpan(900, 180, 20)).toEqual({ kind: 'over' });
    expect(pathArcSpan(0, 360.000001, 20)).toEqual({ kind: 'over' });
    expect(pathArcSpan(0, -360.000001, 20)).toEqual({ kind: 'over' });
  });

  it('keeps a nearly full arc open while its ends stand apart at its radius', () => {
    // 1e-8° of a 100 m circle is 0.0000175 mm: two ends, two caps.
    expect(open(180, 539.99999999, 100_000)).toBeCloseTo(rad(359.99999999), 12);
    expect(open(180, 179.99999999, 100_000)).toBeCloseTo(rad(359.99999999), 12);
    // The same angle at radius 20 is 3.5e-9 mm: one point, a closed circle.
    expect(pathArcSpan(180, 539.99999999, 20)).toEqual({ kind: 'closed' });
    expect(pathArcSpan(180, 179.99999999, 20)).toEqual({ kind: 'closed' });
  });

  it('closes or drops an arc by the gap between its ends, either side of the tolerance', () => {
    const degreesFor = (gap: number, radius: number) =>
      (2 * Math.asin(gap / (2 * radius)) * 180) / Math.PI;
    for (const radius of [20, 1_000, 100_000]) {
      const inside = degreesFor(PATH_ARC_END_TOLERANCE_MM * 0.9, radius);
      const outside = degreesFor(PATH_ARC_END_TOLERANCE_MM * 1.1, radius);
      expect(pathArcSpan(180, 540 - inside, radius).kind).toBe('closed');
      expect(pathArcSpan(180, 540 - outside, radius).kind).toBe('open');
      // The same gap from the other side is an arc too short to be one.
      expect(pathArcSpan(180, 180 + inside, radius).kind).toBe('none');
      expect(pathArcSpan(180, 180 + outside, radius).kind).toBe('open');
    }
  });

  // Review of #2455: what closes an arc is the gap between its ends, and
  // only where one kernel edge carries the arc.
  it('keeps a sampled sweep’s nearly full arc open, in quarter turns', () => {
    // 180° to 539.99999° at radius 20: ends 0.0000035 mm apart. Split into
    // quarters the kernel sees four ordinary arcs, as it did before the
    // exact sweep could follow a closed path.
    for (const [start, end, degrees] of [
      [180, 539.99999, 359.99999],
      [180, 539.99999999, 359.99999999],
      [180, 179.99999999, 359.99999999]
    ] as const) {
      const span = pathArcSpan(start, end, 20, { oneEdge: false });
      expect(span).toMatchObject({ kind: 'open', pieces: 4 });
      expect(span.kind === 'open' && span.sweep).toBeCloseTo(rad(degrees), 12);
      // The exact sweep's one edge would have its ends merged: it is the
      // closed circle.
      expect(pathArcSpan(start, end, 20)).toEqual({ kind: 'closed' });
    }
    expect(pathArcSpan(180, 450, 30, { oneEdge: false })).toEqual({
      kind: 'open',
      sweep: rad(270),
      pieces: 3
    });
    // A full turn is still closed, and refused by a sampled sweep by name.
    expect(pathArcSpan(180, 540, 20, { oneEdge: false })).toEqual({
      kind: 'closed'
    });
    // A sliver is one kernel edge in either sweep.
    expect(pathArcSpan(180, 180.00001, 20, { oneEdge: false })).toEqual({
      kind: 'none'
    });
  });

  it('reads the same arc the same in every document unit', () => {
    // An R 20 mm arc with ends 0.00015 mm, 0.00005 mm and 0.000005 mm apart,
    // drawn in each unit. The kernel measures in the document's unit, so in
    // inches the first gap is 0.0000059: one edge would be the whole circle.
    const degreesShort = (gapMm: number) =>
      (2 * Math.asin(gapMm / 40) * 180) / Math.PI;
    for (const [unit, millimetresPerUnit] of [
      ['mm', 1],
      ['cm', 10],
      ['inch', 25.4],
      ['m', 1000]
    ] as const) {
      const radius = 20 / millimetresPerUnit;
      const at = (gapMm: number, oneEdge = true) =>
        pathArcSpan(180, 540 - degreesShort(gapMm), radius, {
          oneEdge,
          millimetresPerUnit
        });
      for (const gapMm of [0.00015, 0.00005]) {
        const span = at(gapMm);
        // Open in every unit, a metre document's too: whether the kernel
        // can keep such ends apart there is the kernel's to say, and the
        // arc is not closed for it either way.
        expect(span.kind, `${unit}, ${gapMm} mm`).toBe('open');
        if (span.kind === 'open') {
          const gapInUnits = gapMm / millimetresPerUnit;
          expect(span.pieces).toBe(
            gapInUnits <= KERNEL_ARC_END_TOLERANCE ? 2 : 1
          );
        }
        expect(at(gapMm, false)).toMatchObject({ kind: 'open', pieces: 4 });
      }
      expect(at(0.000005).kind, unit).toBe('closed');
      expect(at(0.000005, false)).toMatchObject({ kind: 'open', pieces: 4 });
    }
    // In millimetres nothing changes: one edge, closed only within 0.00001.
    expect(pathArcSpan(180, 540 - degreesShort(0.0000101), 20)).toMatchObject({
      kind: 'open',
      pieces: 1
    });
  });

  // Review of #2455, round 4: an open arc has one reading, the arc as
  // drawn. A gap that is small beside the radius may be meant (a clip's
  // opening), so nothing marks such an arc as one to close.
  it('reads an arc with a small gap as the open arc alone', () => {
    const degreesFor = (gap: number, radius: number) =>
      (2 * Math.asin(gap / (2 * radius)) * 180) / Math.PI;
    // Exactly these keys: no mark of a second reading beside them.
    const openAlone = (
      span: ReturnType<typeof pathArcSpan>,
      pieces: number
    ) => {
      expect(span).toMatchObject({ kind: 'open', pieces });
      expect(Object.keys(span).sort()).toEqual(['kind', 'pieces', 'sweep']);
    };
    // A C-clip: radius 100, its ends 0.09 apart (0.0009 of the radius).
    const clip = 360 - degreesFor(0.09, 100);
    for (const millimetresPerUnit of [1, 10, 25.4, 1000]) {
      const span = pathArcSpan(180, 180 + clip, 100 / millimetresPerUnit, {
        millimetresPerUnit
      });
      openAlone(span, 1);
      expect(span.kind === 'open' && span.sweep).toBeCloseTo(rad(clip), 12);
    }
    // The split arc of an inch document, 0.00015 mm short: two edges and
    // nothing else. The span has no position to read, so it is the same arc
    // 200 m from the origin.
    const short = 360 - degreesFor(0.00015, 20);
    openAlone(
      pathArcSpan(180, 180 + short, 20 / 25.4, { millimetresPerUnit: 25.4 }),
      2
    );
  });

  it('leaves an arc with no radius to the kernel', () => {
    expect(pathArcSpan(0, 90, 0).kind).toBe('open');
    expect(pathArcSpan(0, 90, Number.NaN).kind).toBe('open');
    expect(pathArcSpan(0, Number.NaN, 20).kind).toBe('none');
  });
});

describe('sweep path join tolerance', () => {
  it('is the kernel’s: a millionth of a unit, or a billionth of the reach', () => {
    expect(pathJoinTolerance(0)).toBe(1e-6);
    expect(pathJoinTolerance(999)).toBe(1e-6);
    // Two 10 m legs: the far end stands 10000·√2 from the origin.
    expect(pathJoinTolerance(Math.hypot(10_000, 10_000))).toBeCloseTo(
      1.4142e-5,
      9
    );
  });
});

describe('a path closed as drawn', () => {
  const line = (x1: number, y1: number, x2: number, y2: number) => ({
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 }
  });
  const TOLERANCE = PATH_ARC_END_TOLERANCE_MM;

  it('is a curve that closes on itself, or nothing with an end', () => {
    expect(drawnPathCloses([null], TOLERANCE)).toBe(true);
  });

  it('reads a lone curve by the distance between its own two ends', () => {
    // A 0.05 mm opening is open wherever it stands: 100 km out the kernel
    // joins those ends, and this is what says they were drawn apart.
    expect(
      drawnPathCloses([line(100_000_000, 0, 100_000_000, 0.05)], TOLERANCE)
    ).toBe(false);
    expect(drawnPathCloses([line(0, 0, 0, TOLERANCE * 1.01)], TOLERANCE)).toBe(
      false
    );
    expect(drawnPathCloses([line(0, 0, 0, TOLERANCE * 0.99)], TOLERANCE)).toBe(
      true
    );
  });

  it('closes a chain only when every end meets an end of another curve', () => {
    const square = [
      line(0, 0, 10, 0),
      line(10, 0, 10, 10),
      line(10, 10, 0, 10),
      line(0, 10, 0, 0)
    ];
    expect(drawnPathCloses(square, TOLERANCE)).toBe(true);
    // In any order, and drawn either way round.
    expect(
      drawnPathCloses(
        [square[2]!, line(10, 0, 0, 0), square[3]!, square[1]!],
        TOLERANCE
      )
    ).toBe(true);
    // The last line stops 0.05 short of the first: two free ends.
    expect(
      drawnPathCloses([...square.slice(0, 3), line(0, 10, 0, 0.05)], TOLERANCE)
    ).toBe(false);
    expect(drawnPathCloses(square.slice(0, 3), TOLERANCE)).toBe(false);
  });

  it('leaves a path open while any curve has a free end', () => {
    // A lone open line beside a circle stays open, and so does a chain
    // with a curve standing apart from it.
    expect(drawnPathCloses([null, line(0, 0, 10, 0)], TOLERANCE)).toBe(false);
    expect(
      drawnPathCloses(
        [line(0, 0, 10, 0), line(10, 0, 10, 10), line(20, 0, 20, 5)],
        TOLERANCE
      )
    ).toBe(false);
  });

  it('measures in the unit it is given', () => {
    // 0.00015 mm in inches is 0.0000059: apart by the inch document's
    // tolerance (0.00001 mm in inches), one point by a millimetre's number.
    const gap = 0.00015 / 25.4;
    expect(
      drawnPathCloses([line(0, 0, 0, gap)], PATH_ARC_END_TOLERANCE_MM / 25.4)
    ).toBe(false);
    expect(
      drawnPathCloses([line(0, 0, 0, gap)], PATH_ARC_END_TOLERANCE_MM)
    ).toBe(true);
  });
});

/** The front plane: sketch x along X, y along Z. */
const front: PlaneBasis = {
  origin: { x: 0, y: 0, z: 0 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 0, z: 1 },
  normal: { x: 0, y: -1, z: 0 }
};
const top = {
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
};

describe('circle path seam', () => {
  const turnBetween = (a: number, b: number) => {
    const turn = Math.abs(a - b) % (Math.PI * 2);
    return Math.min(turn, Math.PI * 2 - turn);
  };

  it('seams a circle where it crosses the profile plane, on the profile side', () => {
    // Centre (20, 0), radius 20: it crosses z = 0 at x = 0 and x = 40.
    const atOrigin = circlePathSeamAngle(front, { x: 20, y: 0 }, 20, top, {
      x: 1,
      y: 1,
      z: 0
    });
    expect(turnBetween(atOrigin, Math.PI)).toBeLessThan(1e-12);
    const atFar = circlePathSeamAngle(front, { x: 20, y: 0 }, 20, top, {
      x: 39,
      y: -2,
      z: 0
    });
    expect(turnBetween(atFar, 0)).toBeLessThan(1e-12);
  });

  it('lands the seam on the profile plane when the plane is off the centre', () => {
    const plane = { origin: { x: 0, y: 0, z: 10 }, normal: top.normal };
    const angle = circlePathSeamAngle(front, { x: 20, y: 0 }, 20, plane, {
      x: 2,
      y: 0,
      z: 10
    });
    expect(20 * Math.sin(angle)).toBeCloseTo(10, 12);
    expect(20 + 20 * Math.cos(angle)).toBeCloseTo(20 - Math.sqrt(300), 12);
  });

  it('falls back to the point nearest the profile when the circle misses its plane', () => {
    const plane = { origin: { x: 0, y: 0, z: 50 }, normal: top.normal };
    const angle = circlePathSeamAngle(front, { x: 20, y: 0 }, 20, plane, {
      x: 20,
      y: 0,
      z: 50
    });
    expect(turnBetween(angle, Math.PI / 2)).toBeLessThan(1e-12);
  });
});

const line = (id: string, x1: number, y1: number, x2: number, y2: number) => ({
  id,
  start: { x: x1, y: y1 },
  end: { x: x2, y: y2 }
});

/** #2330: up 25, across 30, up 18. */
const elbows = [
  line('a', 0, 0, 0, 25),
  line('b', 0, 25, 30, 25),
  line('c', 30, 25, 30, 43)
];

type ArcPiece = Extract<RoundedPathPiece, { kind: 'arc' }>;

function lengthOf(pieces: readonly RoundedPathPiece[]): number {
  let total = 0;
  for (const piece of pieces) {
    if (piece.kind === 'line') {
      total += Math.hypot(
        piece.end.x - piece.start.x,
        piece.end.y - piece.start.y
      );
      continue;
    }
    const radius = Math.hypot(
      piece.start.x - piece.center.x,
      piece.start.y - piece.center.y
    );
    const from = Math.atan2(
      piece.start.y - piece.center.y,
      piece.start.x - piece.center.x
    );
    const to = Math.atan2(
      piece.end.y - piece.center.y,
      piece.end.x - piece.center.x
    );
    const turn = piece.ccw ? to - from : from - to;
    total += radius * (((turn % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2));
  }
  return total;
}

describe('round corners on a path of lines', () => {
  it('keeps a piece of the middle line while the rounds leave one', () => {
    const { pieces, consumedLines } = roundLineCorners(elbows, 14.9)!;
    expect(consumedLines).toBe(0);
    expect(pieces.map((piece) => piece.kind)).toEqual([
      'line',
      'arc',
      'line',
      'arc',
      'line'
    ]);
    expect(lengthOf(pieces)).toBeCloseTo(10.1 + 0.2 + 3.1 + 14.9 * Math.PI, 9);
  });

  it('joins two rounds that exactly consume the line between them', () => {
    const { pieces, consumedLines } = roundLineCorners(elbows, 15)!;
    expect(consumedLines).toBe(1);
    expect(pieces.map((piece) => piece.kind)).toEqual([
      'line',
      'arc',
      'arc',
      'line'
    ]);
    const first = pieces[1] as ArcPiece;
    const second = pieces[2] as ArcPiece;
    // The issue's matched control: centres (15, 10) and (15, 40), meeting
    // at (15, 25), the first turning clockwise and the second back.
    expect(first.center.x).toBeCloseTo(15, 12);
    expect(first.center.y).toBeCloseTo(10, 12);
    expect(second.center.x).toBeCloseTo(15, 12);
    expect(second.center.y).toBeCloseTo(40, 12);
    expect(first.ccw).toBe(false);
    expect(second.ccw).toBe(true);
    expect(first.end).toEqual(second.start);
    expect(first.end.x).toBeCloseTo(15, 12);
    expect(first.end.y).toBeCloseTo(25, 12);
    expect(lengthOf(pieces)).toBeCloseTo(10 + 3 + 15 * Math.PI, 9);
  });

  it('refuses rounds that pass each other', () => {
    expect(roundLineCorners(elbows, 15.000001)).toBeNull();
    expect(roundLineCorners(elbows, 15.1)).toBeNull();
    // The last line is 18 long: a round of 18.5 runs off its end.
    expect(
      roundLineCorners([line('a', 0, 0, 0, 60), line('b', 0, 60, 18, 60)], 18.5)
    ).toBeNull();
  });

  /** #2330 a thousand times larger: a 30 m straight between the corners. */
  const farElbows = [
    line('a', 0, 0, 0, 25_000),
    line('b', 0, 25_000, 30_000, 25_000),
    line('c', 30_000, 25_000, 30_000, 43_000)
  ];

  it('joins tangent points only as far apart as the arithmetic could put them', () => {
    // A radius δ too large overlaps the rounds by 2δ. The middle line's
    // end coordinates, its length and its two trims sum to 140 m, and the
    // arithmetic is good to 16 × 2⁻⁵² of that, 5e-10 mm: inside it the
    // rounds meet, outside it they overlap and the path is refused.
    expect(roundLineCorners(farElbows, 15_000)!.consumedLines).toBe(1);
    expect(roundLineCorners(farElbows, 15_000 + 1e-10)!.consumedLines).toBe(1);
    expect(roundLineCorners(farElbows, 15_000 + 1e-9)).toBeNull();
    expect(roundLineCorners(farElbows, 15_000.00001)).toBeNull();
    // On the 30 mm straight: 5e-13 mm.
    expect(roundLineCorners(elbows, 15 + 1e-13)!.consumedLines).toBe(1);
    expect(roundLineCorners(elbows, 15 + 1e-12)).toBeNull();
    expect(roundLineCorners(elbows, 15.00000001)).toBeNull();
  });

  it('keeps a sliver of the straight a radius just too small leaves', () => {
    // 2e-7 mm of the 30 m straight is left: a line, not a meeting point, so
    // this is not a path only the adapter can round.
    const rounded = roundLineCorners(farElbows, 15_000 - 1e-7)!;
    expect(rounded.consumedLines).toBe(0);
    expect(rounded.pieces.map((piece) => piece.kind)).toEqual([
      'line',
      'arc',
      'line',
      'arc',
      'line'
    ]);
  });

  it('refuses a real overlap wherever the path stands', () => {
    // Review of #2455: two rounds of 15.000002 overlap by 0.000004 mm on the
    // 30 mm straight. Moved 10 km along x and y the coordinates are 1e7,
    // and what they can lose (1.4e-7 mm) is still far below that overlap.
    for (const offset of [0, 1_000_000, 10_000_000]) {
      const moved = elbows.map((entry) =>
        line(
          entry.id,
          entry.start.x + offset,
          entry.start.y + offset,
          entry.end.x + offset,
          entry.end.y + offset
        )
      );
      expect(roundLineCorners(moved, 15)!.consumedLines, `${offset}`).toBe(1);
      expect(roundLineCorners(moved, 15.000002), `${offset}`).toBeNull();
      expect(roundLineCorners(moved, 15.00001), `${offset}`).toBeNull();
    }
  });

  // Review of #2455, round 3. Up 25, across 30.2, up 18: rounds of 15.1
  // exactly consume the middle line. 10 km along x its ends are stored to
  // the nearest 1.9e-9 mm, so the line reads 7.45e-10 mm from 30.2; a
  // tolerance of 1e-12 of the line (3e-11 mm) took that for an overlap.
  it('joins rounds that meet as drawn where the coordinates cannot say so exactly', () => {
    for (const offset of [0, 200_000, 10_000_000]) {
      const path = [
        line('a', offset, 0, offset, 25),
        line('b', offset, 25, offset + 30.2, 25),
        line('c', offset + 30.2, 25, offset + 30.2, 43)
      ];
      const rounded = roundLineCorners(path, 15.1);
      expect(rounded, `${offset}`).not.toBeNull();
      expect(rounded!.consumedLines, `${offset}`).toBe(1);
      expect(rounded!.pieces.map((piece) => piece.kind)).toEqual([
        'line',
        'arc',
        'arc',
        'line'
      ]);
      // A real overlap there is still one: 0.000004 mm against 7e-8.
      expect(roundLineCorners(path, 15.100002), `${offset}`).toBeNull();
    }
  });

  // Review of #2455, round 3. Three 100 mm lines turning 0.000001 rad at
  // each joint, rounded at 100 km: each round takes 50 mm off the lines
  // beside it. A tolerance that grew with the radius (1e-12 of it, 0.0001
  // mm) read rounds overlapping by 0.000025 mm as meeting.
  it('does not let a large radius hide an overlap the lines can show', () => {
    const radius = 1e8;
    const turn = 2 * Math.atan(50 / radius);
    const shallow = (middle: number) => {
      const bend = {
        x: middle * Math.cos(turn),
        y: middle * Math.sin(turn)
      };
      return [
        line('a', -100, 0, 0, 0),
        line('b', 0, 0, bend.x, bend.y),
        line(
          'c',
          bend.x,
          bend.y,
          bend.x + 100 * Math.cos(2 * turn),
          bend.y + 100 * Math.sin(2 * turn)
        )
      ];
    };
    expect(roundLineCorners(shallow(100 - 2.5e-5), radius)).toBeNull();
    expect(roundLineCorners(shallow(100 - 1e-6), radius)).toBeNull();
    // With room to spare the rounds simply fit, a piece of each line kept.
    const fits = roundLineCorners(shallow(101), radius)!;
    expect(fits.consumedLines).toBe(0);
    expect(fits.pieces.map((piece) => piece.kind)).toEqual([
      'line',
      'arc',
      'line',
      'arc',
      'line'
    ]);
  });

  it('uses the fused world tangent dot at the rounding threshold, even with a reversed line', () => {
    // Normalized world directions of 100 mm runs in XZ at 0.114 rad
    // and 0.114 + t. The middle line is stored backwards.
    const outer = { x: 0.113753236401576, y: 0, z: 0.9935090342861344 };
    const plan = (t: number, x: number, z: number) => {
      const dx = 100 * Math.sin(t);
      const dy = 100 * Math.cos(t);
      return planRoundLineCorners(
        [
          line('a', 0, -100, 0, 0),
          line('b', dx, dy, 0, 0),
          line('c', dx, dy, dx, dy + 100)
        ],
        1.1e8,
        1e-6,
        (id) => {
          const tangent = id === 'b' ? { x: -x, y: 0, z: -z } : outer;
          return { start: { x: 0, y: 0, z: 0 }, end: tangent, tangent };
        }
      );
    };
    // Fused cosine 0.9999999999995001, unfused 0.9999999999995.
    expect(
      plan(1.00001e-6, 0.11375422992048848, 0.9935089205312636)
    ).toBeNull();
    expect(plan(1.00005e-6, 0.11375422996022883, 0.9935089205267135)).toEqual({
      overlap: 1
    });
  });

  /** Rounds of 6000 exactly consume the 12 m straight. */
  const gapped = (gap: number) => [
    line('a', 0, 0, 0, 10_000 - gap),
    line('b', 0, 10_000, 12_000, 10_000),
    line('c', 12_000, 10_000, 12_000, 17_200)
  ];

  it('rounds only lines that meet within the join tolerance it is given', () => {
    // 0.009 mm is one chain to the pattern tools' chaining, not the kernel.
    expect(roundLineCorners(gapped(0), 6_000)!.consumedLines).toBe(1);
    expect(roundLineCorners(gapped(0.009), 6_000)).toBeNull();
    expect(roundLineCorners(gapped(0.009), 6_000, 1e-5)).toBeNull();
    // Either side of the tolerance, the default and a given one.
    expect(roundLineCorners(gapped(0.9e-6), 6_000)).not.toBeNull();
    expect(roundLineCorners(gapped(1.1e-6), 6_000)).toBeNull();
    expect(roundLineCorners(gapped(0.9e-5), 6_000, 1e-5)).not.toBeNull();
    expect(roundLineCorners(gapped(1.1e-5), 6_000, 1e-5)).toBeNull();
  });

  it('distinguishes a real overlap from one created by snapping a joint', () => {
    const shortened = (length: number) => [
      line('a', 0, 0, 0, 25),
      line('b', 0, 25, length, 25),
      line('c', 30 - 5e-8, 25, 30 - 5e-8, 43)
    ];
    // A snapped joint alone leaves a short straight. The drawn line
    // still fits two R15 rounds, so defer to the kernel.
    expect(planRoundLineCorners(shortened(30), 15, 1e-6)).toBeNull();
    // A shorter drawn line cannot fit even after closing the gap.
    expect(planRoundLineCorners(shortened(30 - 6e-8), 15, 1e-6)).toEqual({
      overlap: 1
    });
  });

  it('checks the joint that closes a loop of lines as well', () => {
    const square = (gap: number) => [
      line('a', 0, 0, 10, 0),
      line('b', 10, 0, 10, 10),
      line('c', 10, 10, 0, 10),
      line('d', 0, 10, 0, gap)
    ];
    expect(roundLineCorners(square(0), 2)).not.toBeNull();
    expect(roundLineCorners(square(5e-6), 2)).toBeNull();
  });

  it('rounds the same path whatever order and direction its lines were drawn in', () => {
    const shuffled = [
      line('c', 30, 43, 30, 25),
      line('a', 0, 0, 0, 25),
      line('b', 30, 25, 0, 25)
    ];
    const { pieces } = roundLineCorners(shuffled, 15)!;
    expect(lengthOf(pieces)).toBeCloseTo(10 + 3 + 15 * Math.PI, 9);
  });

  it('starts on an arc when a round consumes the whole first line', () => {
    const { pieces, consumedLines } = roundLineCorners(
      [line('a', 0, 0, 0, 5), line('b', 0, 5, 20, 5)],
      5
    )!;
    expect(consumedLines).toBe(1);
    expect(pieces.map((piece) => piece.kind)).toEqual(['arc', 'line']);
    expect(pieces[0]!.start.x).toBeCloseTo(0, 12);
    expect(pieces[0]!.start.y).toBeCloseTo(0, 12);
  });

  it('rounds every corner of a closed square, down to a circle', () => {
    const square = [
      line('a', 0, 0, 10, 0),
      line('b', 10, 0, 10, 10),
      line('c', 10, 10, 0, 10),
      line('d', 0, 10, 0, 0)
    ];
    const { pieces } = roundLineCorners(square, 2)!;
    expect(pieces.filter((piece) => piece.kind === 'arc')).toHaveLength(4);
    expect(lengthOf(pieces)).toBeCloseTo(4 * 6 + 2 * Math.PI * 2, 9);
    // Radius 5 consumes every side: four quarter arcs, a circle.
    const rounded = roundLineCorners(square, 5)!;
    expect(rounded.consumedLines).toBe(4);
    const circle = rounded.pieces;
    expect(circle.map((piece) => piece.kind)).toEqual([
      'arc',
      'arc',
      'arc',
      'arc'
    ]);
    expect(lengthOf(circle)).toBeCloseTo(2 * Math.PI * 5, 9);
    for (let index = 0; index < circle.length; index += 1) {
      expect(circle[index]!.end).toEqual(
        circle[(index + 1) % circle.length]!.start
      );
    }
  });

  it('leaves a straight joint alone and refuses a path that turns back', () => {
    const straight = roundLineCorners(
      [line('a', 0, 0, 0, 10), line('b', 0, 10, 0, 20)],
      3
    )!;
    expect(straight.consumedLines).toBe(0);
    expect(straight.pieces.map((piece) => piece.kind)).toEqual([
      'line',
      'line'
    ]);
    expect(
      roundLineCorners([line('a', 0, 0, 0, 10), line('b', 0, 10, 0.001, 2)], 1)
    ).toBeNull();
  });

  it('refuses lines that are not one chain', () => {
    expect(
      roundLineCorners([line('a', 0, 0, 0, 10), line('b', 5, 5, 9, 9)], 1)
    ).toBeNull();
  });
});

describe('sampled sweep path runs (#2841)', () => {
  const runsOf = (
    curves: Parameters<typeof sampledSweepPathRuns>[0],
    nearness: Parameters<typeof sampledSweepPathRuns>[1]
  ) => sampledSweepPathRuns(curves, nearness, pathJoinTolerance(0));
  const line = (id: string, x1: number, y1: number, x2: number, y2: number) =>
    ({
      kind: 'line',
      id,
      start: { x: x1, y: y1 },
      end: { x: x2, y: y2 }
    }) as const;
  /** Nearness to a profile at the sketch origin, in the sketch's plane. */
  const fromOrigin = (point: { x: number; y: number }) =>
    [0, Math.hypot(point.x, point.y)] as const;

  it('chains an open path from the end nearer the profile, each curve the way it runs', () => {
    // Drawn from the far end, and listed out of order.
    expect(
      runsOf([line('a', 0, 20, 0, 7), line('b', 0, 7, 0, 0)], fromOrigin)
    ).toEqual([
      { id: 'b', forward: false },
      { id: 'a', forward: false }
    ]);
  });

  it('prefers the end nearer the profile plane, then the profile itself', () => {
    const curves = [line('a', 0, 0, 10, 0), line('b', 10, 0, 20, 0)];
    // Both ends on the plane: the nearer one to the profile point leads.
    expect(runsOf(curves, (point) => [0, Math.abs(point.x - 20)])).toEqual([
      { id: 'b', forward: false },
      { id: 'a', forward: false }
    ]);
    // Off the plane counts first, however near the point.
    expect(
      runsOf(curves, (point) => [
        point.x === 20 ? 1 : 0,
        Math.abs(point.x - 20)
      ])
    ).toEqual([
      { id: 'a', forward: true },
      { id: 'b', forward: true }
    ]);
  });

  it('settles a tie by where the ends lie, never by how the curves were entered', () => {
    const tie = () => [0, 0] as const;
    expect(
      runsOf([line('a', 0, 0, 10, 0), line('b', 10, 0, 20, 0)], tie)
    ).toEqual([
      { id: 'a', forward: true },
      { id: 'b', forward: true }
    ]);
    // Listed and drawn the other way: the end with the smaller x still leads.
    expect(
      runsOf([line('b', 20, 0, 10, 0), line('a', 10, 0, 0, 0)], tie)
    ).toEqual([
      { id: 'a', forward: false },
      { id: 'b', forward: false }
    ]);
    // A lone line through the profile, equally far from both ends.
    expect(runsOf([line('a', 0, 10, 0, -10)], tie)).toEqual([
      { id: 'a', forward: false }
    ]);
    expect(runsOf([line('a', 0, -10, 0, 10)], tie)).toEqual([
      { id: 'a', forward: true }
    ]);
  });

  it('runs a closed path counter-clockwise from the joint nearest the profile', () => {
    const near = (point: { x: number; y: number }) =>
      [0, Math.hypot(point.x - 30, point.y - 20)] as const;
    // Drawn clockwise: up, across, down, back.
    const loop = [
      line('a', 0, 0, 0, 20),
      line('b', 0, 20, 30, 20),
      line('c', 30, 20, 30, 0),
      line('d', 30, 0, 0, 0)
    ];
    expect(runsOf(loop, near)).toEqual([
      { id: 'b', forward: false },
      { id: 'a', forward: false },
      { id: 'd', forward: false },
      { id: 'c', forward: false }
    ]);
    // One side drawn the other way, and listed in another order: the same.
    expect(
      runsOf([loop[2]!, line('a', 0, 20, 0, 0), loop[3]!, loop[1]!], near)
    ).toEqual([
      { id: 'b', forward: false },
      { id: 'a', forward: true },
      { id: 'd', forward: false },
      { id: 'c', forward: false }
    ]);
  });

  const arc = (
    id: string,
    cx: number,
    cy: number,
    r: number,
    startDeg: number,
    sweepDeg: number
  ) =>
    ({
      kind: 'arc',
      id,
      center: { x: cx, y: cy },
      radius: r,
      startAngle: (startDeg * Math.PI) / 180,
      sweep: (sweepDeg * Math.PI) / 180
    }) as const;
  const level = () => [0, 0] as const;
  /** Which way a closed run goes round: the ids in order, rotated to `a`. */
  const round = (runs: ReturnType<typeof runsOf>) => {
    const ids = runs!.map((run) => run.id);
    const at = ids.indexOf('a');
    return [...ids.slice(at), ...ids.slice(0, at)];
  };

  it('runs a loop with an arc counter-clockwise by its true area, however the arc is split', () => {
    // The upper half of a circle of radius 10, closed under it through
    // (−7, 7), (0, 9.9) and (7, 7): counter-clockwise from (10, 0).
    const closers = [
      line('c', -10, 0, -7, 7),
      line('d', -7, 7, 0, 9.9),
      line('e', 0, 9.9, 7, 7),
      line('f', 7, 7, 10, 0)
    ];
    const whole = runsOf([arc('a', 0, 0, 10, 0, 180), ...closers], level);
    expect(round(whole)).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(whole!.find((run) => run.id === 'a')!.forward).toBe(true);
    const split = runsOf(
      [arc('a', 0, 0, 10, 0, 90), arc('b', 0, 0, 10, 90, 90), ...closers],
      level
    );
    expect(round(split)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('keeps its choices far from the sketch origin', () => {
    const far = 1e10;
    const loop = (first: ReturnType<typeof line>) => [
      first,
      line('b', far, far + 20, far + 30, far + 20),
      line('c', far + 30, far + 20, far + 30, far),
      line('d', far + 30, far, far, far)
    ];
    const drawn = runsOf(loop(line('a', far, far, far, far + 20)), level);
    const back = runsOf(loop(line('a', far, far + 20, far, far)), level);
    expect(round(drawn)).toEqual(['a', 'd', 'c', 'b']);
    expect(round(back)).toEqual(['a', 'd', 'c', 'b']);
    // A line through a profile far out, equally near both ends.
    const centre = (point: { x: number; y: number }) =>
      [0, Math.abs(point.y - far)] as const;
    expect(runsOf([line('a', 0, far - 4, 0, far + 4)], centre)).toEqual([
      { id: 'a', forward: true }
    ]);
    expect(runsOf([line('a', 0, far + 4, 0, far - 4)], centre)).toEqual([
      { id: 'a', forward: false }
    ]);
  });

  it('chains a curve far shorter than its neighbours, as the kernel joins it', () => {
    const sliver = [
      line('c', 0, 7.00001, 0, 20),
      line('b', 0, 7, 0, 7.00001),
      line('a', 0, 0, 0, 7)
    ];
    expect(runsOf(sliver, fromOrigin)).toEqual([
      { id: 'a', forward: true },
      { id: 'b', forward: true },
      { id: 'c', forward: true }
    ]);
  });

  it('chains far from the origin at the kernel’s own join distance', () => {
    // At 1,000,000 out the kernel joins ends 0.001 apart, twice the middle
    // line's length: each end still joins the end that meets it.
    const out = 1e6;
    const tolerance = pathJoinTolerance(Math.hypot(out, 20));
    expect(tolerance).toBeGreaterThan(0.0005);
    const sliver = [
      line('a', out, 0, out, 7),
      line('b', out, 7, out, 7.0005),
      line('c', out, 7.0005, out, 20)
    ];
    const near = (point: { x: number; y: number }) =>
      [0, Math.hypot(point.x - out, point.y)] as const;
    const along = [
      { id: 'a', forward: true },
      { id: 'b', forward: true },
      { id: 'c', forward: true }
    ];
    expect(sampledSweepPathRuns(sliver, near, tolerance)).toEqual(along);
    expect(
      sampledSweepPathRuns([...sliver].reverse(), near, tolerance)
    ).toEqual(along);
    // A line 8 long at 1e10 is shorter than the join distance there (10),
    // but one line never closes on itself: it runs from the smaller y.
    const far = 1e10;
    const level = () => [0, 0] as const;
    const farTolerance = pathJoinTolerance(far);
    expect(farTolerance).toBeGreaterThan(8);
    for (const drawn of [
      line('a', 0, far - 4, 0, far + 4),
      line('a', 0, far + 4, 0, far - 4)
    ]) {
      const runs = sampledSweepPathRuns([drawn], level, farTolerance);
      expect(runs).toHaveLength(1);
      const start = runs![0]!.forward ? drawn.start : drawn.end;
      expect(start.y).toBe(far - 4);
    }
  });

  it('settles equally near joints by curve, never by the order they come in', () => {
    // Two pairs of ends equally far apart: the pairing does not follow the
    // listing.
    const pieces = [
      line('a', 0, 0, 10, 0),
      line('b', 10, 0, 20, 0),
      line('c', 20, 0, 30, 0)
    ];
    const level = () => [0, 0] as const;
    const tolerance = pathJoinTolerance(0);
    const expected = sampledSweepPathRuns(pieces, level, tolerance);
    for (const order of [
      [2, 0, 1],
      [1, 2, 0],
      [2, 1, 0]
    ]) {
      expect(
        sampledSweepPathRuns(
          order.map((index) => pieces[index]!),
          level,
          tolerance
        )
      ).toEqual(expected);
    }
  });

  it('reads a loop’s direction the same from whichever curve is listed first', () => {
    // At 1e10 the kernel closes this loop across a gap of 4; the area
    // counts that gap, so the direction does not turn with the listing.
    const far = 1e10;
    const loop = [
      line('a', far, 0, far + 12, 0),
      line('b', far + 12, 0, far + 6, 1),
      line('c', far + 6, 1, far, 4)
    ];
    const level = () => [0, 0] as const;
    const tolerance = pathJoinTolerance(far);
    const directions = [
      [0, 1, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0]
    ].map((order) => {
      const runs = sampledSweepPathRuns(
        order.map((index) => loop[index]!),
        level,
        tolerance
      )!;
      return runs.map((run) => `${run.id}${run.forward ? '+' : '-'}`);
    });
    for (const direction of directions)
      expect(direction).toEqual(directions[0]);
  });

  it('takes a junction of three curves as no chain, whatever the curves are called', () => {
    // A tail into a triangle's corner: three ends meet at the origin.
    for (const [tail, ...sides] of [
      ['t', 'a', 'b', 'c'],
      ['a', 'b', 'c', 'd']
    ]) {
      const curves = [
        line(tail!, -5, 0, 0, 0),
        line(sides[0]!, 0, 0, 5, 0),
        line(sides[1]!, 5, 0, 5, 5),
        line(sides[2]!, 5, 5, 0, 0)
      ];
      expect(runsOf(curves, fromOrigin)).toBeNull();
    }
  });

  it('takes a branch at an inner joint as no chain, and a figure of eight too', () => {
    const triangle = [
      line('a', 0, 0, 5, 0),
      line('b', 5, 0, 5, 5),
      line('c', 5, 5, 0, 0)
    ];
    // Two tails into one corner: four ends meet there.
    expect(
      runsOf(
        [line('t', -5, 0, 0, 0), ...triangle, line('u', 0, 0, 0, -5)],
        fromOrigin
      )
    ).toBeNull();
    // Two loops through one point.
    expect(
      runsOf(
        [
          ...triangle,
          line('d', 0, 0, -5, 0),
          line('e', -5, 0, -5, -5),
          line('f', -5, -5, 0, 0)
        ],
        fromOrigin
      )
    ).toBeNull();
  });

  it('joins a short curve far out whose own ends lie nearer each other than the joint', () => {
    // At 1e10 the join distance is 10: a (1 long) joins b across a gap of 2.
    const far = 1e10;
    const curves = [line('a', far, 0, far, 1), line('b', far, 3, far, 30)];
    const near = (point: { x: number; y: number }) =>
      [0, Math.abs(point.y)] as const;
    const along = [
      { id: 'a', forward: true },
      { id: 'b', forward: true }
    ];
    const tolerance = pathJoinTolerance(far);
    expect(sampledSweepPathRuns(curves, near, tolerance)).toEqual(along);
    expect(
      sampledSweepPathRuns([...curves].reverse(), near, tolerance)
    ).toEqual(along);
  });

  it('does not count an end against a joint when it is joined more closely elsewhere', () => {
    // At 1e10 (join distance 10): a joins b across √17, and b's end meets
    // c's start exactly, within √17 of both ends of the first joint.
    const far = 1e10;
    const curves = [
      line('a', far - 20, -20, far, 0),
      line('b', far + 4, 1, far + 2, 2),
      line('c', far + 2, 2, far + 20, 20)
    ];
    const level = () => [0, 0] as const;
    const tolerance = pathJoinTolerance(far);
    const along = [
      { id: 'a', forward: true },
      { id: 'b', forward: true },
      { id: 'c', forward: true }
    ];
    for (const order of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0]
    ]) {
      expect(
        sampledSweepPathRuns(
          order.map((index) => curves[index]!),
          level,
          tolerance
        )
      ).toEqual(along);
    }
  });

  it('chains a long unbranched path within the search limit', () => {
    const curves = Array.from({ length: 300 }, (_, index) =>
      line(`s${String(index).padStart(3, '0')}`, index, 0, index + 1, 0)
    );
    const runs = sampledSweepPathRuns(
      [...curves].reverse(),
      fromOrigin,
      pathJoinTolerance(300)
    );
    expect(runs).toEqual(
      curves.map((curve) => ({ id: curve.id, forward: true }))
    );
  });

  it('finds the run through every curve when the nearest ends would not make one', () => {
    // At a join distance of 1, a's end is nearest b's end (0.41), but only
    // a → b → c (gaps of 0.76) runs through all three.
    const curves = [
      line('a', -10, 0, 0, 0),
      line('b', -0.75, 0.1, 0.4, 0.1),
      line('c', 1.15, 0, 10, 0)
    ];
    const level = () => [0, 0] as const;
    const along = [
      { id: 'a', forward: true },
      { id: 'b', forward: true },
      { id: 'c', forward: true }
    ];
    expect(sampledSweepPathRuns(curves, level, 1)).toEqual(along);
    expect(sampledSweepPathRuns([...curves].reverse(), level, 1)).toEqual(
      along
    );
  });

  it('chains a path drawn joined in few steps, however many of its ends lie within the join distance', () => {
    // At 1,000,000 out the join distance is 0.001: every end of the ten
    // 0.00009 lines in the middle lies within it of every other.
    const out = 1e6;
    const stations = [
      0,
      ...Array.from({ length: 11 }, (_, index) => 7 + index * 0.00009),
      20
    ];
    const curves = stations
      .slice(1)
      .map((to, index) =>
        line(
          `s${String(index).padStart(2, '0')}`,
          out,
          stations[index]!,
          out,
          to
        )
      );
    const near = (point: { x: number; y: number }) =>
      [0, Math.hypot(point.x - out, point.y)] as const;
    const tolerance = pathJoinTolerance(Math.hypot(out, 20));
    const along = curves.map((curve) => ({ id: curve.id, forward: true }));
    expect(sampledSweepPathRuns(curves, near, tolerance)).toEqual(along);
    expect(
      sampledSweepPathRuns([...curves].reverse(), near, tolerance)
    ).toEqual(along);
  });

  it('settles a tie between equal gaps by where the curve is entered, not how it was drawn', () => {
    // At a join distance of 10, a's end is 5 from both ends of b.
    const a = line('a', 0, -20, 0, 0);
    const near = (point: { x: number; y: number }) =>
      [0, Math.hypot(point.x, point.y + 20)] as const;
    const entered = (b: ReturnType<typeof line>) => {
      const runs = sampledSweepPathRuns([a, b], near, 10)!;
      const run = runs.find((each) => each.id === 'b')!;
      return run.forward ? b.start : b.end;
    };
    expect(entered(line('b', -4, 3, 4, 3))).toEqual(
      entered(line('b', 4, 3, -4, 3))
    );
  });

  it('starts a closed path at the same joint whichever way a side was drawn', () => {
    // Three joints within rounding of each other in distance from the
    // profile's plane: the start must not follow the traversal.
    const quad = (first: ReturnType<typeof line>) => [
      first,
      line('b', 0.0001, 20.000000015, 0.0002, 20),
      line('c', 0.0002, 20, 0.0002, 30),
      line('d', 0.0002, 30, 0, 20.00000003)
    ];
    const near = (point: { x: number; y: number }) =>
      [Math.abs(point.y), Math.hypot(point.x, point.y)] as const;
    const startOf = (curves: ReturnType<typeof quad>) => {
      const runs = sampledSweepPathRuns(curves, near, pathJoinTolerance(30))!;
      const first = curves.find((curve) => curve.id === runs[0]!.id)!;
      return runs[0]!.forward ? first.start : first.end;
    };
    expect(
      startOf(quad(line('a', 0, 20.00000003, 0.0001, 20.000000015)))
    ).toEqual(startOf(quad(line('a', 0.0001, 20.000000015, 0, 20.00000003))));
  });

  it('searches every joint the kernel would make when the drawn-joined run branches', () => {
    // At a join distance of 1, the near joints give A → B → D → C, where
    // D's end sits on the A–B joint; the closed run through every curve,
    // A reversed, does not branch.
    const curves = [
      line('A', -0.75, 0, 0.05, 0),
      line('B', -0.05, 0, 0, 10),
      line('D', 0, 10, 0, 0.05),
      line('C', 0, 0.2, 0.75, 0)
    ];
    const level = () => [0, 0] as const;
    const runs = sampledSweepPathRuns(curves, level, 1);
    expect(runs).not.toBeNull();
    expect(runs!.map((run) => run.id).sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(sampledSweepPathRuns([...curves].reverse(), level, 1)).toEqual(runs);
  });

  it('leaves a path that is not one chain to be taken as stored', () => {
    expect(
      runsOf([line('a', 0, 0, 10, 0), line('b', 20, 0, 30, 0)], fromOrigin)
    ).toBeNull();
  });
});
