import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  conservativeEdgeBounds,
  type Box,
  type EdgeBoundsKernel
} from './edge-bounds';
import { RemusKernel } from './remus-runtime';

/**
 * The bounds are held against the real kernel's own curves: every point of
 * an edge the kernel can evaluate must lie inside its box, and where the
 * curve is a line or a conic the box must be the edge's true box, not merely
 * a box around it.
 */
describe('conservative edge bounds on the pinned kernel', () => {
  let kernel: RemusKernel;
  beforeEach(() => {
    kernel = new RemusKernel();
  });
  afterEach(() => {
    kernel.free();
  });

  const SAMPLES = 4096;
  /** The box of a dense sampling of the edge over its own span. */
  function sampledBox(edge: number): Box {
    const [from, to] = kernel.getEdgeParamSpan(edge) as unknown as [
      number,
      number
    ];
    const box: Box = [
      Infinity,
      Infinity,
      Infinity,
      -Infinity,
      -Infinity,
      -Infinity
    ];
    for (let step = 0; step <= SAMPLES; step += 1) {
      const point = kernel.evaluateEdgeCurve(
        edge,
        from + ((to - from) * step) / SAMPLES
      );
      for (let axis = 0; axis < 3; axis += 1) {
        box[axis] = Math.min(box[axis]!, point[axis]!);
        box[axis + 3] = Math.max(box[axis + 3]!, point[axis]!);
      }
    }
    return box;
  }
  /** Contains every sample, and stands within `slack` of the sampled box. */
  function expectTightBox(edge: number, slack: number): Box {
    const box = conservativeEdgeBounds(kernel, edge);
    expect(box).not.toBeNull();
    const sampled = sampledBox(edge);
    for (let axis = 0; axis < 3; axis += 1) {
      expect(box![axis]).toBeLessThanOrEqual(sampled[axis]!);
      expect(box![axis + 3]).toBeGreaterThanOrEqual(sampled[axis + 3]!);
      expect(sampled[axis]! - box![axis]!).toBeLessThan(slack);
      expect(box![axis + 3]! - sampled[axis + 3]!).toBeLessThan(slack);
    }
    return box!;
  }
  const curved = (solid: number, type: string): number[] =>
    Array.from(kernel.getSolidEdges(solid)).filter(
      (edge) => kernel.getEdgeCurveType(edge) === type
    );
  /** A rectangle r 4..10, z 0..5 in the plane y = 0, turned 110° about z. */
  const sector = (): number =>
    kernel.revolve(
      kernel.makePolygon(Float64Array.of(4, 0, 0, 10, 0, 0, 10, 0, 5, 4, 0, 5)),
      0,
      0,
      0,
      0,
      0,
      1,
      110
    );

  it('bounds a line by its ends', () => {
    const box = kernel.makeBox(3, 4, 5);
    for (const edge of kernel.getSolidEdges(box)) {
      expect(kernel.getEdgeCurveType(edge)).toBe('LINE');
      const ends = kernel.getEdgeVertices(edge);
      const bounds = conservativeEdgeBounds(kernel, edge)!;
      for (let axis = 0; axis < 3; axis += 1) {
        expect(bounds[axis]).toBeCloseTo(
          Math.min(ends[axis]!, ends[axis + 3]!),
          11
        );
        expect(bounds[axis + 3]).toBeCloseTo(
          Math.max(ends[axis]!, ends[axis + 3]!),
          11
        );
      }
    }
  });

  it('finds the extreme of a stored arc between its ends (the 110° sector)', () => {
    // The revolve stores each arc as a rational quadratic, split at 55°:
    // the second half of the outer arc crosses the y axis, where it reaches
    // y = 10 between ends at y = 8.19 and y = 9.40.
    const arcs = curved(sector(), 'CIRCLE');
    expect(arcs).toHaveLength(8);
    let crossing = 0;
    for (const edge of arcs) {
      expect(typeof kernel.getEdgeNurbsData(edge)).toBe('string');
      const box = expectTightBox(edge, 1e-6);
      const ends = kernel.getEdgeVertices(edge);
      if (Math.abs(box[4] - 10) < 1e-9) {
        crossing += 1;
        expect(Math.max(ends[1]!, ends[4]!)).toBeLessThan(9.4);
      }
    }
    expect(crossing).toBe(2);
  });

  it('bounds a whole analytic circle by its centre and radius', () => {
    const cylinder = kernel.makeCylinder(14, 26);
    const circles = curved(cylinder, 'CIRCLE');
    expect(circles).toHaveLength(2);
    for (const edge of circles) {
      expect(kernel.getEdgeNurbsData(edge)).toBeNull();
      const box = expectTightBox(edge, 1e-4);
      expect(box[0]).toBeCloseTo(-14, 10);
      expect(box[1]).toBeCloseTo(-14, 10);
      expect(box[3]).toBeCloseTo(14, 10);
      expect(box[4]).toBeCloseTo(14, 10);
    }
  });

  it('finds the extreme of an analytic arc inside its angular span', () => {
    // A box turned 30° about x, then rounded along an edge parallel to x:
    // the quarter arcs lie in planes x = const and are tangent to faces
    // that are no longer axis-aligned, so each has an extreme in y or z
    // strictly between its ends.
    const box = kernel.makeBox(20, 12, 8);
    const turn = Math.PI / 6;
    kernel.transformSolid(
      box,
      Float64Array.of(
        1,
        0,
        0,
        0,
        0,
        Math.cos(turn),
        -Math.sin(turn),
        0,
        0,
        Math.sin(turn),
        Math.cos(turn),
        0,
        0,
        0,
        0,
        1
      )
    );
    const along = Array.from(kernel.getSolidEdges(box)).filter((edge) => {
      const ends = kernel.getEdgeVertices(edge);
      return Math.abs(Math.abs(ends[3]! - ends[0]!) - 20) < 1e-9;
    });
    expect(along).toHaveLength(4);
    let interior = 0;
    for (const edge of along) {
      const rounded = kernel.fillet(box, Uint32Array.of(edge), 2);
      const arcs = curved(rounded, 'CIRCLE');
      expect(arcs).toHaveLength(2);
      for (const arc of arcs) {
        expect(kernel.getEdgeNurbsData(arc)).toBeNull();
        const bounds = expectTightBox(arc, 1e-6);
        const ends = kernel.getEdgeVertices(arc);
        for (const axis of [1, 2]) {
          if (
            bounds[axis]! < Math.min(ends[axis]!, ends[axis + 3]!) - 1e-3 ||
            bounds[axis + 3]! > Math.max(ends[axis]!, ends[axis + 3]!) + 1e-3
          )
            interior += 1;
        }
      }
    }
    // Every one of the eight arcs turns past an axis direction.
    expect(interior).toBe(8);
  });

  it('bounds the elliptical ends of a round between drafted walls (#2116)', () => {
    const box = kernel.makeBox(84, 56, 30);
    const wall = (normal: readonly number[]) =>
      Array.from(kernel.getSolidFaces(box)).find((face) =>
        Array.from(kernel.getFaceNormal(face)).every(
          (value, axis) => Math.abs(value - normal[axis]!) < 1e-9
        )
      )!;
    const drafted = kernel.draft(
      box,
      Uint32Array.of(wall([0, -1, 0]), wall([1, 0, 0])),
      0,
      0,
      1,
      0,
      0,
      0,
      8
    );
    const shared = Array.from(kernel.getSolidEdges(drafted)).filter((edge) => {
      const ends = kernel.getEdgeVertices(edge);
      const low = ends[2]! < ends[5]! ? 0 : 3;
      return (
        Math.abs(ends[low]! - 84) < 1e-9 &&
        Math.abs(ends[low + 1]!) < 1e-9 &&
        Math.abs(ends[low + 2]!) < 1e-9 &&
        Math.abs(ends[5 - low]! - 30) < 1e-9
      );
    });
    expect(shared).toHaveLength(1);
    const rounded = kernel.fillet(drafted, Uint32Array.from(shared), 0.5);
    const ellipses = curved(rounded, 'ELLIPSE');
    expect(ellipses).toHaveLength(2);
    const target = kernel.boundingBox(drafted);
    for (const edge of ellipses) {
      const bounds = expectTightBox(edge, 1e-6);
      // Each lies flat in the floor or the top, and inside the body's box,
      // where the kernel's own box of the band does not (z = -0.028).
      expect(bounds[5] - bounds[2]).toBeLessThan(1e-9);
      for (let axis = 0; axis < 3; axis += 1) {
        expect(bounds[axis]).toBeGreaterThan(target[axis]! - 1e-9);
        expect(bounds[axis + 3]).toBeLessThan(target[axis + 3]! + 1e-9);
      }
    }
  });

  it('bounds a spline edge by the control points that act on it', () => {
    const edge = kernel.makeNurbsEdge(
      0,
      0,
      0,
      9,
      0,
      3,
      3,
      Float64Array.of(0, 0, 0, 0, 1, 1, 1, 1),
      Float64Array.of(0, 0, 0, 2, 6, 1, 7, -4, 2, 9, 0, 3),
      Float64Array.of(1, 1, 1, 1)
    );
    const box = conservativeEdgeBounds(kernel, edge)!;
    const sampled = sampledBox(edge);
    for (let axis = 0; axis < 3; axis += 1) {
      expect(box[axis]).toBeLessThanOrEqual(sampled[axis]!);
      expect(box[axis + 3]).toBeGreaterThanOrEqual(sampled[axis + 3]!);
    }
    // The hull, which a cubic does not fill: y runs -4..6 for a curve that
    // stays within -1.2..1.8.
    expect(box[1]).toBeCloseTo(-4, 10);
    expect(box[4]).toBeCloseTo(6, 10);
    expect(sampled[4]).toBeLessThan(2);
  });
});

/**
 * A rational quadratic piece with weights many orders of magnitude apart
 * puts its whole bulge within a sliver of the parameter beside one end,
 * where the power form of the piece cancels: the box must still hold every
 * point of it, read where the bulge actually is.
 */
describe('conservative bounds of a rational quadratic with extreme weights', () => {
  /** A one-piece quadratic edge as the kernel would report it. */
  function quadraticEdge(
    points: readonly (readonly [number, number, number])[],
    weights: readonly number[]
  ): EdgeBoundsKernel {
    return {
      getEdgeCurveType: () => 'BSPLINE',
      getEdgeNurbsData: () => ({
        degree: 2,
        knots: [0, 0, 0, 1, 1, 1],
        controlPoints: points.map((point) => [...point]),
        weights: [...weights]
      }),
      getEdgeVertices: () => Float64Array.of(...points[0]!, ...points[2]!),
      getEdgeParamSpan: () => Float64Array.of(0, 1),
      evaluateEdgeCurve: () => {
        throw new Error('A stored curve is read from its control points.');
      }
    };
  }
  /** The piece's point at `s / u`: the weighted average of its points. */
  function pointAt(
    points: readonly (readonly [number, number, number])[],
    weights: readonly number[],
    s: number,
    u: number
  ): [number, number, number] {
    const parts = [
      weights[0]! * u * u,
      2 * weights[1]! * s * u,
      weights[2]! * s * s
    ];
    const total = parts[0]! + parts[1]! + parts[2]!;
    return [0, 1, 2].map(
      (axis) =>
        (parts[0]! * points[0]![axis]! +
          parts[1]! * points[1]![axis]! +
          parts[2]! * points[2]![axis]!) /
        total
    ) as [number, number, number];
  }
  /**
   * Parameters packed toward both ends as well as spread across the piece,
   * as `[s, u]` pairs: every decade of `s / u` from 1e-16 to 1e16.
   */
  const PARAMETERS: [number, number][] = [];
  for (let step = 0; step <= 4000; step += 1) {
    const r = 10 ** (-16 + (32 * step) / 4000);
    PARAMETERS.push([r / (1 + r), 1 / (1 + r)]);
  }
  for (let step = 0; step <= 2000; step += 1) {
    PARAMETERS.push([step / 2000, 1 - step / 2000]);
  }
  function expectHolds(
    points: readonly (readonly [number, number, number])[],
    weights: readonly number[]
  ): Box {
    const box = conservativeEdgeBounds(quadraticEdge(points, weights), 0);
    expect(box).not.toBeNull();
    for (const [s, u] of PARAMETERS) {
      const point = pointAt(points, weights, s, u);
      for (let axis = 0; axis < 3; axis += 1) {
        if (!(box![axis]! <= point[axis]! && point[axis]! <= box![axis + 3]!)) {
          throw new Error(
            `The point at s/u = ${s / u} leaves the box along axis ${axis}: ${point[axis]} outside ${box![axis]}..${box![axis + 3]} (points ${JSON.stringify(points)}, weights ${JSON.stringify(weights)}).`
          );
        }
      }
    }
    return box!;
  }

  it('reaches y = 10 where the weights 1, 1e-6, 1e-12 put the bulge beside the far end', () => {
    const points = [
      [0, 0, 0],
      [5, 20, 0],
      [10, 0, 0]
    ] as const;
    const weights = [1, 1e-6, 1e-12];
    const box = expectHolds(points, weights);
    // y = 4e-5 u s / (u² + 2e-6 u s + 1e-12 s²), highest at u / s = 1e-6.
    expect(box[4]).toBeGreaterThanOrEqual(10);
    expect(box[4]).toBeLessThan(10 + 1e-9);
    expect(pointAt(points, weights, 1, 1e-6)[1]).toBeCloseTo(10, 12);
  });

  it('holds every point of the same piece on the pinned kernel', () => {
    const kernel = new RemusKernel();
    try {
      const edge = kernel.makeNurbsEdge(
        0,
        0,
        0,
        10,
        0,
        0,
        2,
        Float64Array.of(0, 0, 0, 1, 1, 1),
        Float64Array.of(0, 0, 0, 5, 20, 0, 10, 0, 0),
        Float64Array.of(1, 1e-6, 1e-12)
      );
      const box = conservativeEdgeBounds(kernel, edge)!;
      expect(box).not.toBeNull();
      let highest = -Infinity;
      for (let step = 0; step <= 2000; step += 1) {
        const t = 1 - 10 ** (-12 + (12 * step) / 2000);
        highest = Math.max(highest, kernel.evaluateEdgeCurve(edge, t)[1]!);
      }
      expect(highest).toBeGreaterThan(9.99999);
      expect(box[4]).toBeGreaterThanOrEqual(highest);
    } finally {
      kernel.free();
    }
  });

  it('holds every point for random positive weights over 24 decades', () => {
    // A fixed linear congruential sequence, so a failure reproduces.
    let seed = 0x2457;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const coordinate = () => (random() - 0.5) * 200;
    for (let trial = 0; trial < 400; trial += 1) {
      const points = [0, 1, 2].map(
        () => [coordinate(), coordinate(), coordinate()] as const
      );
      const weights = [0, 1, 2].map(() => 10 ** (-12 + 24 * random()));
      expectHolds(points, weights);
    }
  });

  it('falls back to the control points for weights too far apart to read', () => {
    const points = [
      [0, 0, 0],
      [5, 20, 0],
      [10, 0, 0]
    ] as const;
    const box = expectHolds(points, [1, 1e-120, 1e-240]);
    expect(box[4]).toBeGreaterThanOrEqual(20);
  });
});
