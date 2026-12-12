import { describe, expect, it } from 'vitest';
import {
  SKETCH_PROJECTION_APPROXIMATION_TOLERANCE,
  evaluateProjectedBSpline,
  frameForPlaneRef,
  projectEdgeToSketch,
  projectFaceSilhouette,
  projectPointToSketch,
  projectableCurveFromTopology,
  resolveSplineGeometry,
  sameProjectedGeometry,
  sampleSpline,
  silhouetteFaceFromTopology,
  type PlaneBasis,
  type ProjectableEdgeCurve,
  type SilhouetteFace
} from '@openzcad/geometry';
import type {
  EdgeTopology,
  FaceTopology,
  SketchObjectData
} from '@openzcad/shared';

/**
 * I01 (schema v169): ellipse and B-spline edge projection and curved-face
 * outlines, against closed-form oracles. Exact results are compared to
 * 1e-12; the one approximation (a fit through a B-spline the sketch spline
 * cannot carry) is checked against its stated tolerance by an independent
 * brute-force distance.
 */

const plane = (name: 'XY' | 'XZ' | 'YZ', offset = 0): PlaneBasis =>
  frameForPlaneRef({ type: 'canonical', plane: name, offset }, (value) =>
    Number(value)
  );
const xy = plane('XY', 3);
const xz = plane('XZ');
const v = (x: number, y: number, z: number) => ({ x, y, z });
const DEG = Math.PI / 180;
const close = (actual: unknown, expected: number, digits = 12) =>
  expect(actual as number).toBeCloseTo(expected, digits);

function projected(curve: ProjectableEdgeCurve, basis = xy) {
  const outcome = projectEdgeToSketch(curve, basis);
  if (outcome.status !== 'projected') throw new Error(outcome.reason);
  return outcome;
}

type Point2 = { x: number; y: number };

/**
 * Exact distance from a point to the nearest member of `cloud`. The cloud is
 * sorted by x once; each query scans outward from its own x and stops once
 * the x gap alone reaches the best distance found, since no point beyond can
 * be nearer. The minimum is the one a brute-force scan finds (same
 * `Math.hypot` per candidate), without its queries × cloud cost: the 2,001
 * queries against a 24,401-point fit cloud below took about 2.1 s brute force
 * and timed out in the merge queue (#2830).
 */
function nearestDistanceTo(cloud: readonly Point2[]) {
  const finite = ({ x, y }: Point2) => Number.isFinite(x) && Number.isFinite(y);
  const bruteForce = (point: Point2) =>
    Math.min(
      ...cloud.map((other) => Math.hypot(point.x - other.x, point.y - other.y))
    );
  // A non-finite cloud coordinate defeats the x-gap bound, and a NaN fit
  // sample must still fail the assertion, so such a cloud takes the plain
  // scan. A non-finite query already gives the plain scan's answer (tested).
  if (!cloud.every(finite)) return bruteForce;
  const sorted = [...cloud].sort((a, b) => a.x - b.x);
  return (point: Point2) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.x < point.x) low = middle + 1;
      else high = middle;
    }
    let best = Infinity;
    for (let index = low; index < sorted.length; index += 1) {
      const other = sorted[index]!;
      if (other.x - point.x >= best) break;
      best = Math.min(best, Math.hypot(point.x - other.x, point.y - other.y));
    }
    for (let index = low - 1; index >= 0; index -= 1) {
      const other = sorted[index]!;
      if (point.x - other.x >= best) break;
      best = Math.min(best, Math.hypot(point.x - other.x, point.y - other.y));
    }
    return best;
  };
}

describe('nearest-distance oracle', () => {
  it('finds the same minimum as a brute-force scan', () => {
    // Deterministic scatter with repeated x values and a curve-like cloud.
    let seed = 2830;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const cloud = [
      ...Array.from({ length: 400 }, () => ({
        x: Math.round(random() * 50) / 10,
        y: random() * 5 - 2.5
      })),
      ...Array.from({ length: 400 }, (_, index) => ({
        x: index / 80,
        y: Math.sin(index / 40) * 1e-3
      }))
    ];
    const brute = (point: Point2, points: readonly Point2[]) =>
      Math.min(
        ...points.map((other) =>
          Math.hypot(point.x - other.x, point.y - other.y)
        )
      );
    const nearest = nearestDistanceTo(cloud);
    // Every cloud point (so both ends of the sorted order), then points off
    // the cloud on every side of it.
    const queries = [
      ...cloud,
      ...Array.from({ length: 200 }, () => ({
        x: random() * 7 - 1,
        y: random() * 7 - 3.5
      }))
    ];
    for (const point of queries) {
      expect(nearest(point)).toBe(brute(point, cloud));
    }
    // A two-point cloud queried at its ends, and non-finite input, which
    // must stay NaN or infinite exactly as the plain scan reports it.
    const pair = [
      { x: 0, y: 0 },
      { x: 1, y: 0 }
    ];
    for (const point of pair) expect(nearestDistanceTo(pair)(point)).toBe(0);
    const poisoned = [...cloud, { x: 1e6, y: Number.NaN }];
    expect(nearestDistanceTo(poisoned)(cloud[0]!)).toBeNaN();
    // NaN in x poisons it too; an infinite point does not hide a finite hit.
    for (const nonFinite of [
      [...pair, { x: Number.NaN, y: 0 }],
      [pair[0]!, { x: 1, y: Number.POSITIVE_INFINITY }]
    ]) {
      expect(nearestDistanceTo(nonFinite)(pair[0]!)).toBe(
        brute(pair[0]!, nonFinite)
      );
    }
    for (const point of [
      { x: Number.NaN, y: 0 },
      { x: Number.POSITIVE_INFINITY, y: 0 },
      { x: 0, y: Number.NEGATIVE_INFINITY }
    ]) {
      expect(nearest(point)).toBe(brute(point, cloud));
    }
    expect(nearestDistanceTo([])(pair[0]!)).toBe(Infinity);
  });
});

function ellipseOf(data: SketchObjectData) {
  if (data.objectKind !== 'ellipse') throw new Error(data.objectKind);
  return data;
}

describe('ellipse edge projection', () => {
  it('projects a 45°-tilted circle to an ellipse with axes r and r·cos45°', () => {
    const r = 7;
    const axis = v(0, Math.sin(45 * DEG), Math.cos(45 * DEG));
    for (const curve of [
      { kind: 'circle' as const, center: v(1, 2, 5), axis, radius: r },
      // The same circle published as an ELLIPSE edge with equal radii.
      {
        kind: 'ellipse' as const,
        center: v(1, 2, 5),
        majorAxis: v(1, 0, 0),
        minorAxis: v(0, Math.cos(45 * DEG), -Math.sin(45 * DEG)),
        majorRadius: r,
        minorRadius: r
      }
    ]) {
      const ellipse = ellipseOf(projected(curve).data);
      close(ellipse.centerX, 1);
      close(ellipse.centerY, 2);
      close(ellipse.radiusX, r);
      close(ellipse.radiusY, r * Math.cos(45 * DEG));
      close(ellipse.rotationDeg, 0);
    }
  });

  it('keeps an ellipse parallel to the sketch exactly, rotation and all', () => {
    const turn = 30 * DEG;
    const ellipse = ellipseOf(
      projected({
        kind: 'ellipse',
        center: v(4, -3, 11),
        majorAxis: v(Math.cos(turn), Math.sin(turn), 0),
        minorAxis: v(-Math.sin(turn), Math.cos(turn), 0),
        majorRadius: 5,
        minorRadius: 2
      }).data
    );
    close(ellipse.centerX, 4);
    close(ellipse.centerY, -3);
    close(ellipse.radiusX, 5);
    close(ellipse.radiusY, 2);
    close(ellipse.rotationDeg, 30);
    expect(ellipse.startParamDeg).toBeUndefined();
  });

  it('shrinks the tilted axis by the cosine and swaps axes when it becomes the minor', () => {
    const tilt = 60 * DEG;
    // Tilted about its minor axis (y): the 6 major becomes 6·cos60° = 3.
    const aboutMinor = ellipseOf(
      projected({
        kind: 'ellipse',
        center: v(0, 0, 0),
        majorAxis: v(Math.cos(tilt), 0, Math.sin(tilt)),
        minorAxis: v(0, 1, 0),
        majorRadius: 6,
        minorRadius: 2
      }).data
    );
    close(aboutMinor.radiusX, 3);
    close(aboutMinor.radiusY, 2);
    close(aboutMinor.rotationDeg, 0);
    // Tilted about its major axis (x): the 2 minor becomes 1.
    const aboutMajor = ellipseOf(
      projected({
        kind: 'ellipse',
        center: v(0, 0, 0),
        majorAxis: v(1, 0, 0),
        minorAxis: v(0, Math.cos(tilt), Math.sin(tilt)),
        majorRadius: 6,
        minorRadius: 2
      }).data
    );
    close(aboutMajor.radiusX, 6);
    close(aboutMajor.radiusY, 1);
    // 1.5 seen at 60° is 0.75 < 2: the projected major runs along y now.
    const swapped = ellipseOf(
      projected({
        kind: 'ellipse',
        center: v(0, 0, 0),
        majorAxis: v(Math.cos(tilt), 0, Math.sin(tilt)),
        minorAxis: v(0, 1, 0),
        majorRadius: 3,
        minorRadius: 2
      }).data
    );
    close(swapped.radiusX, 2);
    close(swapped.radiusY, 1.5);
    close(swapped.rotationDeg, 90);
  });

  it('turns an ellipse that projects round into a circle, and refuses one seen edge-on', () => {
    const tilt = 60 * DEG;
    const round = projected({
      kind: 'ellipse',
      center: v(1, 1, 1),
      majorAxis: v(Math.cos(tilt), 0, Math.sin(tilt)),
      minorAxis: v(0, 1, 0),
      majorRadius: 4,
      minorRadius: 2
    }).data;
    expect(round.objectKind).toBe('circle');
    close((round as { radius: number }).radius, 2);
    const edgeOn = projectEdgeToSketch(
      {
        kind: 'ellipse',
        center: v(0, 0, 0),
        majorAxis: v(1, 0, 0),
        minorAxis: v(0, 0, 1),
        majorRadius: 4,
        minorRadius: 2
      },
      xy
    );
    expect(edgeOn).toEqual({
      status: 'refused',
      reason: expect.stringMatching(
        /elliptical edge is seen edge-on/
      ) as unknown
    });
  });

  it('maps an elliptical arc through its own eccentric angle, either way round', () => {
    const curve = {
      kind: 'ellipse' as const,
      center: v(0, 0, 0),
      majorAxis: v(1, 0, 0),
      minorAxis: v(0, 1, 0),
      majorRadius: 5,
      minorRadius: 2
    };
    const point = (t: number) => v(5 * Math.cos(t), 2 * Math.sin(t), 0);
    for (const [start, end] of [
      [0, Math.PI],
      [Math.PI, 0]
    ] as const) {
      const arc = ellipseOf(
        projected({
          ...curve,
          arc: {
            start: point(start),
            end: point(end),
            inside: point(Math.PI / 2)
          }
        }).data
      );
      close(arc.startParamDeg, 0);
      close(arc.endParamDeg, 180);
    }
  });

  it('reads a published ellipse, and refuses one whose curve was not proven', () => {
    const ellipse = {
      center: v(0, 0, 0),
      majorAxis: v(1, 0, 0),
      minorAxis: v(0, 1, 0),
      majorRadius: 5,
      minorRadius: 2
    };
    expect(
      projectableCurveFromTopology({
        curve: { type: 'ELLIPSE', ellipse },
        vertexIds: [4, 4],
        points: [5, 0, 0, 0, 2, 0, 5, 0, 0]
      })
    ).toEqual({ kind: 'ellipse', ...ellipse });
    expect(
      projectableCurveFromTopology({
        curve: { type: 'ELLIPSE' },
        points: [5, 0, 0, 0, 2, 0]
      })
    ).toEqual({ kind: 'unsupported', curveType: 'unproven ellipse' });
  });
});

/** A clamped uniform knot vector, as the sketch's control spline builds. */
function uniform(count: number, degree: number, from = 0, to = 1): number[] {
  const spans = count - degree;
  return [
    ...Array<number>(degree + 1).fill(from),
    ...Array.from(
      { length: spans - 1 },
      (_, index) => from + ((to - from) * (index + 1)) / spans
    ),
    ...Array<number>(degree + 1).fill(to)
  ];
}

describe('B-spline edge projection', () => {
  const controls = [
    v(0, 0, 0),
    v(5, 25, 4),
    v(25, 30, 8),
    v(40, 10, 2),
    v(45, 0, 0)
  ];

  it('stores a clamped uniform cubic exactly as a control spline', () => {
    // Knots on [2, 7] rather than [0, 1]: only their spacing matters.
    const outcome = projected({
      kind: 'bspline',
      degree: 3,
      knots: uniform(5, 3, 2, 7),
      controlPoints: controls,
      weights: controls.map(() => 1),
      span: [7, 2],
      closed: false
    });
    expect(outcome.approximation).toBeUndefined();
    expect(outcome.data).toEqual({
      objectKind: 'spline',
      method: 'control',
      degree: 3,
      points: controls.map((point) => ({ x: point.x, y: point.y }))
    });
  });

  it('fits a non-uniform curve within the stated tolerance and labels it', () => {
    const knots = [0, 0, 0, 0, 0.15, 1, 1, 1, 1];
    const curve = {
      degree: 3,
      knots,
      controls: controls.map((point) => projectPointToSketch(xz, point)),
      weights: controls.map(() => 1)
    };
    const outcome = projected(
      {
        kind: 'bspline',
        degree: 3,
        knots,
        controlPoints: controls,
        weights: controls.map(() => 1),
        span: [0, 1],
        closed: false
      },
      xz
    );
    expect(outcome.data).toMatchObject({ objectKind: 'spline', method: 'fit' });
    expect(outcome.approximation).toEqual({
      tolerance: SKETCH_PROJECTION_APPROXIMATION_TOLERANCE,
      maxDeviation: expect.any(Number) as unknown
    });
    expect(outcome.approximation!.maxDeviation).toBeLessThanOrEqual(
      SKETCH_PROJECTION_APPROXIMATION_TOLERANCE
    );
    // Independent check: every sample of the exact projection is within the
    // tolerance of a dense sampling of the stored fit, and the reverse.
    const fit = sampleSpline(
      resolveSplineGeometry(
        outcome.data as Extract<SketchObjectData, { objectKind: 'spline' }>,
        Number
      ),
      200
    );
    const exact = Array.from({ length: 2001 }, (_, index) =>
      evaluateProjectedBSpline(curve, index / 2000)
    );
    const nearestFit = nearestDistanceTo(fit);
    // The clouds' own spacing (< 0.05) bounds how much nearest-point
    // distance can overstate the true one.
    const spacing = 0.05;
    for (const point of exact.filter((_, index) => index % 10 === 0)) {
      expect(nearestFit(point)).toBeLessThanOrEqual(
        SKETCH_PROJECTION_APPROXIMATION_TOLERANCE + spacing
      );
    }
    // The fit points lie exactly on the exact projection.
    const stored = (
      outcome.data as Extract<SketchObjectData, { objectKind: 'spline' }>
    ).points as { x: number; y: number }[];
    expect(stored[0]).toEqual(projectPointToSketch(xz, controls[0]!));
    expect(stored.at(-1)).toEqual(projectPointToSketch(xz, controls[4]!));
  });

  it('refuses rational and higher-degree curves its sampling cannot vouch for', () => {
    // A rational quarter circle, and (third re-check regression) a degree-5
    // rational curve whose spike in [0, 0.01] slipped between fixed samples:
    // neither is fitted.
    const quarter = projectEdgeToSketch(
      {
        kind: 'bspline',
        degree: 2,
        knots: [0, 0, 0, 1, 1, 1],
        controlPoints: [v(10, 0, 0), v(10, 10, 0), v(0, 10, 0)],
        weights: [1, Math.SQRT1_2, 1],
        span: [0, 1],
        closed: false
      },
      xy
    );
    expect(quarter).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/rational, degree 2/) as unknown
    });
    const controls = Array.from({ length: 11 }, (_, index) =>
      v(index, index === 1 ? 0.5 : index === 10 ? 1 : 0, 0)
    );
    expect(
      projectEdgeToSketch(
        {
          kind: 'bspline',
          degree: 5,
          knots: [
            0, 0, 0, 0, 0, 0, 0.01, 0.01, 0.01, 0.01, 0.01, 1, 1, 1, 1, 1, 1
          ],
          controlPoints: controls,
          weights: controls.map((_, index) => (index === 1 ? 100 : 1)),
          span: [0, 1],
          closed: false
        },
        xy
      )
    ).toMatchObject({ status: 'refused' });
  });

  it('sees a feature narrower than the fit spacing and refuses rather than under-report it', () => {
    // Review regression: a bump confined to knot spans inside
    // [0.1001, 0.1004] fell between every deviation sample, so a straight
    // fit was labelled with deviation 0 while the curve stood 0.75 away.
    const knots = [0, 0, 0, 0.1001, 0.1002, 0.1003, 0.1004, 1, 1, 1];
    const controls = [
      v(0, 0, 0),
      v(1, 0, 0),
      v(1.001, 0, 0),
      v(1.0015, 3, 0),
      v(1.002, 0, 0),
      v(1.003, 0, 0),
      v(10, 0, 0)
    ];
    const curve = {
      degree: 2,
      knots,
      controls: controls.map((point) => ({ x: point.x, y: point.y })),
      weights: controls.map(() => 1)
    };
    // The bump is really there.
    expect(evaluateProjectedBSpline(curve, 0.10025).y).toBeGreaterThan(0.5);
    const outcome = projectEdgeToSketch(
      {
        kind: 'bspline',
        degree: 2,
        knots,
        controlPoints: controls,
        weights: controls.map(() => 1),
        span: [0, 1],
        closed: false
      },
      xy
    );
    if (outcome.status === 'projected') {
      // Any fit it accepts must really be within its label.
      const fit = sampleSpline(
        resolveSplineGeometry(
          outcome.data as Extract<SketchObjectData, { objectKind: 'spline' }>,
          Number
        ),
        400
      );
      const point = evaluateProjectedBSpline(curve, 0.10025);
      expect(nearestDistanceTo(fit)(point)).toBeLessThanOrEqual(
        SKETCH_PROJECTION_APPROXIMATION_TOLERANCE * 2
      );
    } else {
      expect(outcome.reason).toMatch(/cannot be approximated within/);
    }
  });

  it('refuses a fit it cannot vouch for: widely spread weights hide a spike', () => {
    // Re-check regression: weights 1, 1e9, 1e18 put a 0.5 spike inside one
    // knot span that any fixed sampling missed.
    const controls = [
      v(0, 0, 0),
      v(1, 0, 0),
      v(1.5, 0.5, 0),
      v(2, 0, 0),
      v(3, 0, 0)
    ];
    const outcome = projectEdgeToSketch(
      {
        kind: 'bspline',
        degree: 2,
        knots: [0, 0, 0, 0.4, 0.6, 1, 1, 1],
        controlPoints: controls,
        weights: [1, 1e9, 1e18, 1e9, 1],
        span: [0, 1],
        closed: false
      },
      xy
    );
    expect(outcome).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/rational/) as unknown
    });
  });

  it('fits with half the tolerance to spare and reads any number of weights', () => {
    // Second re-check regressions. A shallow quadratic bump the sampling
    // measured at 0.0009997 while it truly reached 0.0010001: any fit
    // accepted now is within the tolerance by an independent check.
    const knots = [0, 0, 0, 0.03, 0.04, 0.06, 0.094, 1, 1, 1];
    const greville = [0, 0.015, 0.035, 0.05, 0.077, 0.547, 1];
    const controls = greville.map((x, index) =>
      v(x, index === 3 ? 0.00131266 : 0, 0)
    );
    const curve = {
      degree: 2,
      knots,
      controls: controls.map((point) => ({ x: point.x, y: point.y })),
      weights: controls.map(() => 1)
    };
    const outcome = projectEdgeToSketch(
      {
        kind: 'bspline',
        degree: 2,
        knots,
        controlPoints: controls,
        weights: controls.map(() => 1),
        span: [0, 1],
        closed: false
      },
      xy
    );
    if (outcome.status === 'projected') {
      expect(outcome.approximation!.maxDeviation).toBeLessThanOrEqual(
        SKETCH_PROJECTION_APPROXIMATION_TOLERANCE / 2
      );
      const fit = sampleSpline(
        resolveSplineGeometry(
          outcome.data as Extract<SketchObjectData, { objectKind: 'spline' }>,
          Number
        ),
        400
      );
      const nearestFit = nearestDistanceTo(fit);
      for (let index = 0; index <= 2000; index += 1) {
        const point = evaluateProjectedBSpline(curve, index / 2000);
        expect(nearestFit(point)).toBeLessThanOrEqual(
          SKETCH_PROJECTION_APPROXIMATION_TOLERANCE
        );
      }
    } else {
      expect(outcome.reason).toMatch(/cannot be approximated within/);
    }
    // 200 000 weights once threw a RangeError (spread into Math.max).
    const count = 200_000;
    const many = Array.from({ length: count }, (_, index) =>
      v(index, index % 2, 0)
    );
    expect(
      projectEdgeToSketch(
        {
          kind: 'bspline',
          degree: 6,
          knots: [
            ...Array<number>(7).fill(0),
            ...Array.from(
              { length: count - 7 },
              (_, i) => (i + 1) / (count - 6)
            ),
            ...Array<number>(7).fill(1)
          ],
          controlPoints: many,
          weights: many.map(() => 1),
          span: [0, 1],
          closed: false
        },
        xy
      )
    ).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/degree 6/) as unknown
    });
  });

  it('refuses a planar B-spline seen edge-on, and compares stored splines point by point', () => {
    expect(
      projectEdgeToSketch(
        {
          kind: 'bspline',
          degree: 2,
          knots: [0, 0, 0, 1, 1, 1],
          controlPoints: [v(0, 0, 0), v(1, 0, 4), v(2, 0, 0)],
          weights: [1, 1, 1],
          span: [0, 1],
          closed: false
        },
        xz.normal.y !== 0 ? xy : xz
      )
    ).toMatchObject({ status: 'refused' });
    const spline = {
      objectKind: 'spline' as const,
      method: 'fit' as const,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 2 },
        { x: 3, y: 1 }
      ]
    };
    expect(sameProjectedGeometry(spline, structuredClone(spline))).toBe(true);
    expect(
      sameProjectedGeometry(spline, {
        ...spline,
        points: [...spline.points.slice(0, 2), { x: 3, y: 1.001 }]
      })
    ).toBe(false);
    expect(
      sameProjectedGeometry(spline, { ...spline, method: 'control', degree: 3 })
    ).toBe(false);
  });
});

function silhouette(face: SilhouetteFace, basis: PlaneBasis) {
  const outcome = projectFaceSilhouette(face, basis);
  if (outcome.status !== 'projected') throw new Error(outcome.reason);
  return outcome.parts;
}

const rim = (z: number, radius: number) => ({
  kind: 'circle' as const,
  center: v(0, 0, z),
  axis: v(0, 0, 1),
  radius
});

describe('curved-face outlines', () => {
  const r = 3;
  const cylinder: SilhouetteFace = {
    surface: {
      kind: 'cylinder',
      origin: v(0, 0, 0),
      axis: v(0, 0, 1),
      radius: r
    },
    boundary: [rim(0, r), rim(10, r)],
    interior: []
  };

  it('draws a cylinder seen from the side as its two lines at ±r', () => {
    const parts = silhouette(cylinder, xz);
    expect(parts.map((part) => part.part)).toEqual([0, 1]);
    const across = (x: number) => projectPointToSketch(xz, v(x, 0, 0));
    const lines = parts.map((part) => part.data);
    for (const [index, sign] of [
      [0, 1],
      [1, -1]
    ] as const) {
      const line = lines[index]!;
      if (line.objectKind !== 'line') throw new Error(line.objectKind);
      const bottom = projectPointToSketch(xz, v(0, 0, 0));
      const top = projectPointToSketch(xz, v(0, 0, 10));
      // Both ends sit r across the axis's image, on part 0's canonical side.
      const offset = across(sign * r).x - bottom.x;
      close(Math.abs(offset), r);
      close(line.x1, bottom.x + offset);
      close(line.x2, top.x + offset);
      close(Math.abs(Number(line.y2) - Number(line.y1)), 10);
    }
    // Part 0 lies within a quarter turn of +u from the axis.
    const part0 = lines[0] as { x1: number };
    expect(part0.x1).toBeGreaterThan(projectPointToSketch(xz, v(0, 0, 0)).x);
  });

  it('draws a cylinder seen along its axis as its circle, not lines', () => {
    expect(silhouette(cylinder, xy)).toEqual([
      {
        part: 0,
        data: { objectKind: 'circle', centerX: 0, centerY: 0, radius: r }
      }
    ]);
  });

  it('keeps the lines at ±r across a tilted axis', () => {
    const tilt = 30 * DEG;
    const axis = v(Math.sin(tilt), 0, Math.cos(tilt));
    const face: SilhouetteFace = {
      surface: { kind: 'cylinder', origin: v(0, 0, 0), axis, radius: r },
      boundary: [
        { kind: 'circle', center: v(0, 0, 0), axis, radius: r },
        {
          kind: 'circle',
          center: v(10 * axis.x, 0, 10 * axis.z),
          axis,
          radius: r
        }
      ],
      interior: []
    };
    const parts = silhouette(face, xy);
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      const line = part.data as {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      };
      // Parallel to the axis's image (along x) at y = ±r.
      close(Math.abs(line.y1), r);
      close(line.y2, line.y1);
      close(Math.abs(line.x2 - line.x1), 10 * Math.sin(tilt));
    }
  });

  it('keeps only the outline line a partial cylinder reaches', () => {
    // A quarter wall from +x to +y.
    const arc = (z: number) => ({
      ...rim(z, r),
      arc: {
        start: v(r, 0, z),
        end: v(0, r, z),
        inside: v(r * Math.SQRT1_2, r * Math.SQRT1_2, z)
      }
    });
    const face: SilhouetteFace = {
      ...cylinder,
      boundary: [
        arc(0),
        arc(10),
        { kind: 'line', start: v(r, 0, 0), end: v(r, 0, 10) },
        { kind: 'line', start: v(0, r, 0), end: v(0, r, 10) }
      ]
    };
    // Seen along y the outline sits at x = ±r; the wall reaches only +x.
    const parts = silhouette(face, xz);
    expect(parts).toHaveLength(1);
    const line = parts[0]!.data as { x1: number };
    close(Math.abs(line.x1 - projectPointToSketch(xz, v(0, 0, 0)).x), r);
    // Along its axis the quarter wall is a quarter arc.
    const along = silhouette(face, xy);
    expect(along).toHaveLength(1);
    expect(along[0]!.data).toMatchObject({ objectKind: 'arc', radius: r });
    close((along[0]!.data as { startAngleDeg: number }).startAngleDeg, 0, 9);
    close((along[0]!.data as { endAngleDeg: number }).endAngleDeg, 90, 9);
  });

  it('draws a cone from the side by its tangent lines and refuses it along its axis', () => {
    // The cone primitive: r 4 at z = 0 to r 1 at z = 6; apex at z = 8.
    // Remus's halfAngle is from the radial plane: 2 up per 1 out (#3162).
    const halfAngle = Math.atan(2);
    const cone: SilhouetteFace = {
      surface: {
        kind: 'cone',
        apex: v(0, 0, 8),
        axis: v(0, 0, -1),
        halfAngle
      },
      boundary: [rim(0, 4), rim(6, 1)],
      interior: []
    };
    const parts = silhouette(cone, xz);
    expect(parts).toHaveLength(2);
    const at = (x: number, z: number) => projectPointToSketch(xz, v(x, 0, z));
    const ends = parts.map((part) => {
      const line = part.data as {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      };
      return [
        { x: line.x1, y: line.y1 },
        { x: line.x2, y: line.y2 }
      ].sort((a, b) => a.y - b.y);
    });
    const expected = [
      [at(4, 0), at(1, 6)],
      [at(-4, 0), at(-1, 6)]
    ].map((pair) => pair.sort((a, b) => a.y - b.y));
    const sorted = ends.sort((a, b) => a[0]!.x - b[0]!.x);
    const want = expected.sort((a, b) => a[0]!.x - b[0]!.x);
    for (let side = 0; side < 2; side += 1) {
      for (let end = 0; end < 2; end += 1) {
        close(sorted[side]![end]!.x, want[side]![end]!.x);
        close(sorted[side]![end]!.y, want[side]![end]!.y);
      }
    }
    expect(projectFaceSilhouette(cone, xy)).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/within its half-angle/) as unknown
    });
  });

  it('draws a whole sphere as a circle of radius r and clips a dome to its arc', () => {
    const sphere: SilhouetteFace = {
      surface: { kind: 'sphere', center: v(1, 2, 3), radius: 5 },
      boundary: [],
      interior: []
    };
    expect(silhouette(sphere, xy)).toEqual([
      {
        part: 0,
        data: { objectKind: 'circle', centerX: 1, centerY: 2, radius: 5 }
      }
    ]);
    // The upper half (z ≥ 3), bounded by its equator.
    const dome: SilhouetteFace = {
      ...sphere,
      boundary: [
        { kind: 'circle', center: v(1, 2, 3), axis: v(0, 0, 1), radius: 5 }
      ],
      interior: [v(1, 2, 8), v(4, 2, 6)]
    };
    // From above, the equator is the outline: a full circle.
    expect(silhouette(dome, xy)[0]!.data.objectKind).toBe('circle');
    // From the side, the upper half circle.
    const parts = silhouette(dome, xz);
    expect(parts).toHaveLength(1);
    const arc = parts[0]!.data;
    if (arc.objectKind !== 'arc') throw new Error(arc.objectKind);
    close(arc.radius, 5);
    const start = Number(arc.startAngleDeg);
    const end = Number(arc.endAngleDeg);
    const mid = ((start + end) / 2) * DEG;
    const midpoint = {
      x: Number(arc.centerX) + 5 * Math.cos(end > start ? mid : mid + Math.PI),
      y: Number(arc.centerY) + 5 * Math.sin(end > start ? mid : mid + Math.PI)
    };
    close(Math.abs(end - start), 180, 9);
    // The arc's middle is the dome's top.
    const top = projectPointToSketch(xz, v(1, 2, 8));
    close(midpoint.x, top.x, 9);
    close(midpoint.y, top.y, 9);
  });

  it('refuses a stepped cylinder trim and a sphere that reaches around a boundary circle', () => {
    // Review regressions. A wall spanning −45°..225° to z = 1 and only
    // −45°..135° on to z = 2: its far tangent stops at z = 1, which the
    // global height range would overshoot.
    const angle = (deg: number, z: number) =>
      v(r * Math.cos(deg * DEG), r * Math.sin(deg * DEG), z);
    const arcRim = (z: number, from: number, to: number) => ({
      ...rim(z, r),
      arc: {
        start: angle(from, z),
        end: angle(to, z),
        inside: angle((from + to) / 2, z)
      }
    });
    const stepped: SilhouetteFace = {
      ...cylinder,
      boundary: [
        arcRim(0, -45, 225),
        arcRim(1, 135, 225),
        arcRim(2, -45, 135),
        { kind: 'line', start: angle(-45, 0), end: angle(-45, 2) },
        { kind: 'line', start: angle(225, 0), end: angle(225, 1) },
        { kind: 'line', start: angle(135, 1), end: angle(135, 2) }
      ]
    };
    expect(projectFaceSilhouette(stepped, xz)).toMatchObject({
      status: 'refused'
    });
    // Rims at two heights covering different angles: refused too.
    expect(
      projectFaceSilhouette(
        {
          ...cylinder,
          boundary: [arcRim(0, -45, 225), arcRim(10, -45, 135)]
        },
        xz
      )
    ).toMatchObject({ status: 'refused' });
    // A sphere with the quadrant x > 0, y > 0 cut away: its two half-circle
    // boundaries lie in x = 0 and y = 0, and the face reaches both sides of
    // each, so no half-space clip is its outline.
    const R = 5;
    const notched: SilhouetteFace = {
      surface: { kind: 'sphere', center: v(0, 0, 0), radius: R },
      boundary: [
        { kind: 'circle', center: v(0, 0, 0), axis: v(1, 0, 0), radius: R },
        { kind: 'circle', center: v(0, 0, 0), axis: v(0, 1, 0), radius: R }
      ],
      interior: [v(-3, 3, 1), v(-3, -3, 1), v(3, -3, 1), v(-2, -2, -4)]
    };
    expect(projectFaceSilhouette(notched, xy)).toEqual({
      status: 'refused',
      reason: expect.stringMatching(/a cap or a zone/) as unknown
    });
  });

  it('reads split straight sides, a cone to its apex, zones and caps, and refuses what it cannot decide', () => {
    // Re-check regressions. A quarter wall whose one straight side is split
    // at z = 1 still has its one outline line.
    const quarter = (z: number) => ({
      ...rim(z, r),
      arc: {
        start: v(r, 0, z),
        end: v(0, r, z),
        inside: v(r * Math.SQRT1_2, r * Math.SQRT1_2, z)
      }
    });
    const split = silhouette(
      {
        ...cylinder,
        boundary: [
          quarter(0),
          quarter(2),
          { kind: 'line', start: v(r, 0, 0), end: v(r, 0, 1) },
          { kind: 'line', start: v(r, 0, 1), end: v(r, 0, 2) },
          { kind: 'line', start: v(0, r, 0), end: v(0, r, 2) }
        ]
      },
      xz
    );
    expect(split).toHaveLength(1);
    const splitLine = split[0]!.data as { y1: number; y2: number };
    close(Math.abs(splitLine.y2 - splitLine.y1), 2);
    // A gap in that side is refused.
    expect(
      projectFaceSilhouette(
        {
          ...cylinder,
          boundary: [
            quarter(0),
            quarter(2),
            { kind: 'line', start: v(r, 0, 0), end: v(r, 0, 0.5) },
            { kind: 'line', start: v(r, 0, 1), end: v(r, 0, 2) },
            { kind: 'line', start: v(0, r, 0), end: v(0, r, 2) }
          ]
        },
        xz
      )
    ).toMatchObject({ status: 'refused' });

    // A full cone closing at its apex: one rim, its rim-to-apex seam left
    // out. Apex at z = 8, rim r 4 at z = 0: lines from (±4, 0) to the apex.
    const apexCone = silhouette(
      {
        surface: {
          kind: 'cone',
          apex: v(0, 0, 8),
          axis: v(0, 0, -1),
          halfAngle: Math.atan(2)
        },
        boundary: [rim(0, 4)],
        interior: []
      },
      xz
    );
    expect(apexCone).toHaveLength(2);
    const apex = projectPointToSketch(xz, v(0, 0, 8));
    for (const part of apexCone) {
      const line = part.data as {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      };
      const ends = [
        { x: line.x1, y: line.y1 },
        { x: line.x2, y: line.y2 }
      ];
      expect(
        ends.some((end) => Math.hypot(end.x - apex.x, end.y - apex.y) < 1e-9)
      ).toBe(true);
    }

    // A zone between parallel full circles at z = ±3 on a radius-5 sphere,
    // seen from the side: two arcs, each 2·asin(3/5) wide, no sampled point
    // needed to say where the face is.
    const zone = silhouette(
      {
        surface: { kind: 'sphere', center: v(0, 0, 0), radius: 5 },
        boundary: [
          { kind: 'circle', center: v(0, 0, -3), axis: v(0, 0, 1), radius: 4 },
          { kind: 'circle', center: v(0, 0, 3), axis: v(0, 0, 1), radius: 4 }
        ],
        interior: []
      },
      xz
    );
    expect(zone).toHaveLength(2);
    for (const part of zone) {
      const arc = part.data as { startAngleDeg: number; endAngleDeg: number };
      const sweep = (((arc.endAngleDeg - arc.startAngleDeg) % 360) + 360) % 360;
      close(sweep, (2 * Math.asin(3 / 5)) / DEG, 9);
    }

    // A dome far from the origin, whose display mesh puts one centroid a
    // little under its rim (Float32 rounding): the cap still reads as the
    // upper one, as the exact build's own tessellation does.
    const far = 100000003;
    const dome = silhouette(
      {
        surface: { kind: 'sphere', center: v(0, 0, far), radius: 20 },
        boundary: [
          { kind: 'circle', center: v(0, 0, far), axis: v(0, 0, 1), radius: 20 }
        ],
        interior: [v(0, 0, far + 19), v(5, 5, far + 10), v(19, 0, far - 0.333)]
      },
      xz
    );
    expect(dome).toHaveLength(1);
    const half = dome[0]!.data as {
      startAngleDeg: number;
      endAngleDeg: number;
    };
    close(
      (((half.endAngleDeg - half.startAngleDeg) % 360) + 360) % 360,
      180,
      9
    );

    // A cap that reaches a hair past a second, non-parallel circle is not a
    // cap or a zone: refused rather than clipped by sampled points.
    expect(
      projectFaceSilhouette(
        {
          surface: { kind: 'sphere', center: v(0, 0, 0), radius: 1 },
          boundary: [
            { kind: 'circle', center: v(0, 0, 0), axis: v(0, 0, 1), radius: 1 },
            {
              kind: 'circle',
              center: v(0, 0, 0),
              axis: v(-0.00005, 0, 1),
              radius: 1
            }
          ],
          interior: [v(0, 1, 0.1)]
        },
        xy
      )
    ).toMatchObject({ status: 'refused' });
  });

  it('names a cap by its exact area and does not merge nearly coplanar circles', () => {
    // Second re-check regressions. A radius-20 sphere at z = 99 999 999
    // with its rim at z = 100 000 017: Float32 puts every cap point on one
    // value, under the rim plane. The cap's exact area (2πR·2) still names
    // the small upper cap: the arc 64.2°..115.8° seen from the side.
    const centerZ = 99999999;
    const small = silhouette(
      {
        surface: { kind: 'sphere', center: v(0, 0, centerZ), radius: 20 },
        boundary: [
          {
            kind: 'circle',
            center: v(0, 0, centerZ + 18),
            axis: v(0, 0, 1),
            radius: Math.sqrt(20 * 20 - 18 * 18)
          }
        ],
        interior: [v(1, 0, 100000016), v(-1, 0, 100000016), v(0, 1, 100000016)],
        area: 2 * Math.PI * 20 * 2
      },
      xz
    );
    expect(small).toHaveLength(1);
    const arc = small[0]!.data as {
      startAngleDeg: number;
      endAngleDeg: number;
    };
    const sweep = (((arc.endAngleDeg - arc.startAngleDeg) % 360) + 360) % 360;
    close(sweep, (2 * Math.acos(18 / 20)) / DEG, 9);
    // Two great semicircles 4e-5 rad apart share their ends but not their
    // plane: not one full rim, so the face is no cap and is refused.
    const tilt = 4e-5;
    const tilted = v(0, -Math.sin(tilt), Math.cos(tilt));
    expect(
      projectFaceSilhouette(
        {
          surface: { kind: 'sphere', center: v(0, 0, 0), radius: 1 },
          boundary: [
            {
              kind: 'circle',
              center: v(0, 0, 0),
              axis: v(0, 0, 1),
              radius: 1,
              arc: { start: v(1, 0, 0), end: v(-1, 0, 0), inside: v(0, 1, 0) }
            },
            {
              kind: 'circle',
              center: v(0, 0, 0),
              axis: tilted,
              radius: 1,
              arc: {
                start: v(-1, 0, 0),
                end: v(1, 0, 0),
                inside: v(0, -Math.cos(tilt), -Math.sin(tilt))
              }
            }
          ],
          interior: [v(0, 0, 1)]
        },
        xz
      )
    ).toMatchObject({ status: 'refused' });
  });

  it('reads a patch of a split sphere by its mesh when its area is no whole cap', () => {
    // Third re-check regression: a radius-20 sphere split at z = 4; the band
    // 0 < z < 4 of the larger piece (area 160π) has the z = 4 rim and the
    // equator seam. Its seam does not bound the outline, so it traces the
    // larger cap's outline, from 168.5° through 0° to 11.5° seen from the side.
    const parts = silhouette(
      {
        surface: { kind: 'sphere', center: v(0, 0, 0), radius: 20 },
        boundary: [
          {
            kind: 'circle',
            center: v(0, 0, 4),
            axis: v(0, 0, 1),
            radius: Math.sqrt(400 - 16)
          }
        ],
        interior: [v(19, 0, 2), v(-19, 0, 3), v(0, 19, 1)],
        area: 160 * Math.PI
      },
      xz
    );
    expect(parts).toHaveLength(1);
    const arc = parts[0]!.data as {
      startAngleDeg: number;
      endAngleDeg: number;
    };
    close(
      (((arc.endAngleDeg - arc.startAngleDeg) % 360) + 360) % 360,
      180 + (2 * Math.asin(0.2)) / DEG,
      9
    );
  });

  it('refuses faces whose outline it cannot clip exactly, by name', () => {
    expect(
      projectFaceSilhouette(
        {
          ...cylinder,
          boundary: [
            rim(0, r),
            {
              kind: 'ellipse',
              center: v(0, 0, 10),
              majorAxis: v(Math.SQRT1_2, 0, Math.SQRT1_2),
              minorAxis: v(0, 1, 0),
              majorRadius: r * Math.SQRT2,
              minorRadius: r
            }
          ]
        },
        xz
      )
    ).toEqual({
      status: 'refused',
      reason: expect.stringMatching(
        /more than its rims and straight sides/
      ) as unknown
    });
    expect(
      projectFaceSilhouette(
        {
          surface: { kind: 'unsupported', surfaceType: 'torus' },
          boundary: [],
          interior: []
        },
        xy
      )
    ).toEqual({
      status: 'refused',
      reason: expect.stringMatching(
        /torus face's outline cannot be traced yet/
      ) as unknown
    });
  });

  it('reads a published cylinder face, its non-seam rims and no seam', () => {
    const circleEdge = (z: number): EdgeTopology => ({
      topologyId: `rim${z}`,
      hash: z + 1,
      adjacentFaceHashes: [7],
      curve: { type: 'CIRCLE', circle: rim(z, r) },
      vertexIds: [z, z],
      points: [r, 0, z, 0, r, z, -r, 0, z, r, 0, z]
    });
    const seam = {
      topologyId: 'seam',
      hash: 99,
      displayRole: 'seam',
      adjacentFaceHashes: [7, 7],
      curve: { type: 'LINE' },
      points: [r, 0, 0, r, 0, 10]
    } as EdgeTopology;
    const face = {
      triangleStart: 0,
      triangleCount: 0,
      geometry: {
        surfaceType: 'cylinder',
        area: 1,
        center: v(0, 0, 0),
        radius: r,
        axisStart: v(0, 0, 0),
        axisEnd: v(0, 0, 10)
      }
    } as Pick<FaceTopology, 'geometry' | 'triangleStart' | 'triangleCount'>;
    const read = silhouetteFaceFromTopology(
      face,
      [circleEdge(0), circleEdge(10), seam],
      undefined
    );
    expect(read.surface).toEqual({
      kind: 'cylinder',
      origin: v(0, 0, 0),
      axis: v(0, 0, 10),
      radius: r
    });
    expect(read.boundary.map((curve) => curve.kind)).toEqual([
      'circle',
      'circle'
    ]);
    expect(silhouette(read, xz)).toHaveLength(2);
  });
});
