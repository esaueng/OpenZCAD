import { describe, expect, it } from 'vitest';
import type { PlaneBasis } from '@openzcad/geometry';
import {
  circlePathSeamAngle,
  isFullTurn,
  pathArcSweep,
  roundLineCorners,
  type RoundedPathPiece
} from './exact-sweep-path';

const rad = (degrees: number) => (degrees * Math.PI) / 180;

describe('sweep path arc sweep', () => {
  it('keeps an ordinary arc as drawn, wrapping past 360°', () => {
    expect(pathArcSweep(rad(0), rad(90))).toBeCloseTo(rad(90), 12);
    expect(pathArcSweep(rad(180), rad(450))).toBeCloseTo(rad(270), 12);
    expect(pathArcSweep(rad(270), rad(90))).toBeCloseTo(rad(180), 12);
    expect(isFullTurn(pathArcSweep(rad(180), rad(539))!)).toBe(false);
  });

  it('reads a whole number of turns as one full turn', () => {
    for (const [start, end] of [
      [180, 540],
      [0, 360],
      [540, 180],
      [-90, 270]
    ]) {
      const sweep = pathArcSweep(rad(start!), rad(end!));
      expect(sweep).toBe(Math.PI * 2);
      expect(isFullTurn(sweep!)).toBe(true);
    }
  });

  it('still has no arc between two equal angles', () => {
    expect(pathArcSweep(rad(180), rad(180))).toBeNull();
    expect(pathArcSweep(0, 0)).toBeNull();
    expect(pathArcSweep(rad(45), rad(45) + 1e-12)).toBeNull();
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
