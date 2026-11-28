import { describe, expect, it, vi } from 'vitest';
import type { RemusKernel } from './remus-runtime';
import { applyEdgeModifier } from './exact-edge-modifiers';
import { certifyFilletEnvelope } from './fillet-envelope';

function fixture(maxX = 30) {
  const bounds = [0, 0, 0, 30, 18, 28];
  const free = vi.fn();
  const kernel = {
    boundingBox: (solid: number) =>
      solid === 1 ? bounds : [0, 0, 0, 30.000261736, 18, 28],
    filletWithEvolution: () => ({ result: { solid: 2 } }),
    validateSolidRelaxed: () => 0,
    edgeLength: () => 13,
    volume: (solid: number): number => (solid === 1 ? 15205 : 15181),
    getSolidFaces: (solid: number) => Uint32Array.of(solid === 1 ? 10 : 11),
    getSurfaceType: (face: number) => (face === 10 ? 'plane' : 'bspline'),
    checkpoint: vi.fn(() => 5),
    restore: vi.fn(),
    discardCheckpoint: vi.fn(),
    makeSheetBody: vi.fn(() => 7),
    sheetBoundingBox: () => [0, 0, 0, 30.000261736, 18, 28],
    tessellateFace: vi.fn(() => ({
      positions: Float64Array.of(0, 0, 0, maxX, 18, 28, 0, 18, 0),
      free
    }))
  };
  const run = () =>
    applyEdgeModifier(
      kernel as unknown as RemusKernel,
      1,
      [9],
      'fillet',
      1.5,
      undefined,
      () => {}
    );
  return { kernel, run, free };
}

it('accepts a valid trimmed fillet whose control hull crosses the source box', () => {
  const { kernel, run, free } = fixture();
  expect(run()).toBe(2);
  expect(kernel.tessellateFace).toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
  expect(kernel.restore).toHaveBeenCalledWith(5);
  expect(kernel.discardCheckpoint).toHaveBeenCalledWith(5);
});
it('still refuses a surface that really extends beyond the envelope', () => {
  expect(fixture(30.01).run()).toBeNull();
});
it('fails closed and restores temporary sheets when certification exceeds the work limit', () => {
  const { kernel, run } = fixture();
  kernel.tessellateFace.mockImplementation(() => {
    throw Error('work limit');
  });
  expect(run()).toBeNull();
  expect(kernel.restore).toHaveBeenCalledWith(5);
});
it('retains the volume-duplication guard after bounds certification', () => {
  const { kernel, run } = fixture();
  kernel.volume = (solid) => (solid === 1 ? 15205 : 30410);
  expect(run()).toBeNull();
});
it('retains the blend-band guard after bounds certification', () => {
  const { kernel, run } = fixture();
  kernel.getSurfaceType = () => 'plane';
  expect(run()).toBeNull();
});
it('does not certify unavailable older bindings', () => {
  const { kernel, run } = fixture();
  Reflect.deleteProperty(kernel, 'makeSheetBody');
  expect(run()).toBeNull();
});

describe('a loose plane, cylinder or cone is certified by its boundary (#2116)', () => {
  // Remus boxes a cylinder band with oblique ends past the band, and
  // `tessellateFace` meshes its untrimmed surface, so neither can say the
  // band is inside the body. Its edges can, bounded from their own curves.
  const bounds = [0, 0, 0, 30, 18, 28];
  const inside = [0, 0, 0, 30, 18, 28];
  const loose = [0, -0.004, -0.028, 30.004, 18, 28.028];
  type Point = [number, number, number];
  type Curve =
    | { type: 'LINE'; ends: [Point, Point] }
    | {
        type: 'CIRCLE' | 'ELLIPSE' | 'HYPERBOLA';
        centre: Point;
        a: Point;
        b: Point;
        span: [number, number];
      }
    | {
        type: 'CIRCLE' | 'BSPLINE_CURVE';
        ends: [Point, Point];
        nurbs: {
          degree: number;
          knots: number[];
          controlPoints: number[];
          weights: number[];
        };
      };
  type Conic = Extract<Curve, { centre: Point }>;
  const conic = (curve: Conic, t: number) =>
    curve.centre.map(
      (value, axis) =>
        value + curve.a[axis]! * Math.cos(t) + curve.b[axis]! * Math.sin(t)
    ) as Point;
  /** An arc of radius `radius` about `centre` in the plane z = `z`. */
  const arc = (
    centre: [number, number],
    radius: number,
    z: number,
    span: [number, number]
  ): Conic => ({
    type: 'CIRCLE',
    centre: [centre[0], centre[1], z],
    a: [radius, 0, 0],
    b: [0, radius, 0],
    span
  });
  const line = (from: Point, to: Point): Curve => ({
    type: 'LINE',
    ends: [from, to]
  });
  // A quarter round of radius 2 in the corner x = 30, y = 0, floor to top:
  // tangent to both walls, so it stays inside the box.
  const quarter: [number, number] = [-Math.PI / 2, 0];
  const band: Record<number, Curve> = {
    10: arc([28, 2], 2, 0, quarter),
    11: arc([28, 2], 2, 28, quarter),
    12: line([28, 0, 0], [28, 0, 28]),
    13: line([30, 2, 0], [30, 2, 28])
  };
  function looseBand(options: {
    surfaceType?: string;
    curves?: Record<number, Curve>;
    apex?: Point | null;
    /** Kernel boxes by face; the band (2) is loose unless given. */
    boxes?: Record<number, number[]>;
    /** Surface types by face, over the default planes around the band. */
    surfaces?: Record<number, string>;
    edges?: Record<number, number[]>;
    mesh?: number[];
  }) {
    const curves = { ...band, ...options.curves };
    const edges: Record<number, number[]> = options.edges ?? {
      1: [10, 12, 20],
      2: [10, 11, 12, 13],
      3: [11, 13, 21]
    };
    const all: Record<number, Curve> = {
      20: line([0, 0, 0], [28, 0, 0]),
      21: line([0, 0, 28], [28, 0, 28]),
      ...curves
    };
    const sheets = new Map<number, number>();
    const tessellateFace = vi.fn((_face: number) => ({
      // The untrimmed surface, far outside the body.
      positions: Float64Array.from(
        options.mesh ?? [0, -90, -300, 170, 40, 650, 0, 0, 0]
      ),
      free: vi.fn()
    }));
    const kernel = {
      getSolidFaces: () => Uint32Array.of(1, 2, 3),
      getFaceEdges: (face: number) => Uint32Array.from(edges[face]!),
      getSurfaceType: (face: number) =>
        options.surfaces?.[face] ??
        (face === 2 ? (options.surfaceType ?? 'cylinder') : 'plane'),
      getAnalyticSurfaceParams: () =>
        JSON.stringify(
          options.apex === null
            ? { type: 'cone' }
            : { type: 'cone', apex: options.apex ?? [28, 2, 14] }
        ),
      getEdgeCurveType: (edge: number) => all[edge]!.type,
      getEdgeNurbsData: (edge: number) => {
        const curve = all[edge]!;
        return 'nurbs' in curve ? JSON.stringify(curve.nurbs) : null;
      },
      getEdgeVertices: (edge: number) => {
        const curve = all[edge]!;
        return Float64Array.from(
          'ends' in curve
            ? curve.ends.flat()
            : [...conic(curve, curve.span[0]), ...conic(curve, curve.span[1])]
        );
      },
      getEdgeParamSpan: (edge: number) => {
        const curve = all[edge]!;
        return Float64Array.from('span' in curve ? curve.span : [0, 1]);
      },
      evaluateEdgeCurve: (edge: number, t: number) => {
        const curve = all[edge]!;
        if (!('centre' in curve)) throw new Error('not evaluated');
        // A curve the kernel does not parameterise by angle.
        return Float64Array.from(
          curve.type === 'HYPERBOLA'
            ? [curve.centre[0] + t, curve.centre[1] + t * t, curve.centre[2]]
            : conic(curve, t)
        );
      },
      makeSheetBody: (faces: Uint32Array) => {
        const sheet = 100 + faces[0]!;
        sheets.set(sheet, faces[0]!);
        return sheet;
      },
      sheetBoundingBox: (sheet: number) => {
        const face = sheets.get(sheet)!;
        return options.boxes?.[face] ?? (face === 2 ? loose : inside);
      },
      tessellateFace,
      checkpoint: vi.fn(() => 5),
      restore: vi.fn(),
      discardCheckpoint: vi.fn()
    };
    return {
      kernel,
      tessellateFace,
      certify: () =>
        certifyFilletEnvelope(kernel as unknown as RemusKernel, 9, bounds, 3e-5)
    };
  }

  it('accepts a loosely boxed cylinder whose every edge stays inside the body', () => {
    const { kernel, certify, tessellateFace } = looseBand({});
    expect(certify()).toBe(true);
    expect(tessellateFace).not.toHaveBeenCalled();
    expect(kernel.restore).toHaveBeenCalledWith(5);
    expect(kernel.discardCheckpoint).toHaveBeenCalledWith(5);
  });

  it.each(['plane', 'cone'])(
    'accepts a loosely boxed %s the same way',
    (surfaceType) => {
      const { certify, tessellateFace } = looseBand({ surfaceType });
      expect(certify()).toBe(true);
      expect(tessellateFace).not.toHaveBeenCalled();
    }
  );

  it('counts the apex of a cone, which no edge of the face may reach', () => {
    for (const apex of [[28, 2, 28.5] as Point, null]) {
      const { certify, tessellateFace } = looseBand({
        surfaceType: 'cone',
        apex
      });
      expect(certify()).toBe(false);
      expect(tessellateFace).toHaveBeenCalledOnce();
    }
  });

  it('does not certify by boundary a face that can bulge past its edges', () => {
    for (const surfaceType of ['bspline', 'sphere', 'torus']) {
      const { certify, tessellateFace } = looseBand({ surfaceType });
      expect(certify()).toBe(false);
      expect(tessellateFace).toHaveBeenCalledOnce();
    }
  });

  describe('an arc is bounded by its own extreme, not by its ends or its neighbours (review of #2457)', () => {
    // The 110° sector of the review: an arc of radius 10 whose ends, and
    // the kernel's sampled boxes of the caps it bounds, are inside the
    // envelope while the arc itself passes y = 18 between them.
    const overshoot: [number, number] = [
      (35 * Math.PI) / 180,
      (145 * Math.PI) / 180
    ];
    const bulge = (z: number) => arc([15, 8.5], 10, z, overshoot);

    it('refuses a band whose analytic arc passes the envelope between its ends', () => {
      const top = bulge(28);
      // Both ends are inside, and so is every neighbour's kernel box.
      expect(conic(top, overshoot[0])[1]).toBeLessThan(15);
      const { certify, tessellateFace } = looseBand({
        curves: { 10: bulge(0), 11: top }
      });
      expect(certify()).toBe(false);
      expect(tessellateFace).toHaveBeenCalled();
    });

    it('accepts the same arc where the envelope holds its extreme', () => {
      // Radius 9.4 peaks at y = 17.9.
      const { certify, tessellateFace } = looseBand({
        curves: {
          10: arc([15, 8.5], 9.4, 0, overshoot),
          11: arc([15, 8.5], 9.4, 28, overshoot)
        }
      });
      expect(certify()).toBe(true);
      expect(tessellateFace).not.toHaveBeenCalled();
    });

    it('refuses it stored as a rational quadratic, as a revolve stores its arcs', () => {
      // 55° of radius 10 about (15, 8.5), from 62.5° to 117.5°: the ends
      // reach y = 17.37, the arc y = 18.5, and its control point y = 19.77.
      const half = (27.5 * Math.PI) / 180;
      const at = (angle: number, radius: number, z: number): Point => [
        15 + radius * Math.cos(angle),
        8.5 + radius * Math.sin(angle),
        z
      ];
      const stored = (radius: number, z: number): Curve => {
        const ends: [Point, Point] = [
          at(Math.PI / 2 - half, radius, z),
          at(Math.PI / 2 + half, radius, z)
        ];
        return {
          type: 'CIRCLE',
          ends,
          nurbs: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [
              ...ends[0],
              ...at(Math.PI / 2, radius / Math.cos(half), z),
              ...ends[1]
            ],
            weights: [1, Math.cos(half), 1]
          }
        };
      };
      const refused = looseBand({
        curves: { 10: stored(10, 0), 11: stored(10, 28) }
      });
      expect(refused.certify()).toBe(false);
      expect(refused.tessellateFace).toHaveBeenCalled();
      // Bounded by the arc and not by its control point: radius 9.4 peaks
      // at y = 17.9, inside, though its control point stands at y = 19.1.
      const accepted = looseBand({
        curves: { 10: stored(9.4, 0), 11: stored(9.4, 28) }
      });
      expect(accepted.certify()).toBe(true);
      expect(accepted.tessellateFace).not.toHaveBeenCalled();
    });

    it('bounds a spline edge by its control points', () => {
      const spline = (peak: number, z: number): Curve => ({
        type: 'BSPLINE_CURVE',
        ends: [
          [5, 10, z],
          [25, 10, z]
        ],
        nurbs: {
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [5, 10, z, 10, peak, z, 20, peak, z, 25, 10, z],
          weights: [1, 1, 1, 1]
        }
      });
      // The curve peaks at y = 16.75 for a control height of 19: inside,
      // but a hull proves nothing short of its control points.
      expect(
        looseBand({
          curves: { 10: spline(19, 0), 11: spline(19, 28) }
        }).certify()
      ).toBe(false);
      const held = looseBand({
        curves: { 10: spline(17.5, 0), 11: spline(17.5, 28) }
      });
      expect(held.certify()).toBe(true);
      expect(held.tessellateFace).not.toHaveBeenCalled();
    });

    it('does not certify by boundary a band with an edge it cannot read', () => {
      for (const unread of [
        // A curve type with no exact reading.
        { ...bulge(0), type: 'HYPERBOLA' as const },
        // A spline with a weight that takes it out of its control hull.
        {
          type: 'BSPLINE_CURVE' as const,
          ends: [
            [28, 0, 0],
            [30, 2, 0]
          ] as [Point, Point],
          nurbs: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [28, 0, 0, 30, 0, 0, 30, 2, 0],
            weights: [1, -0.7, 1]
          }
        }
      ]) {
        const { certify, tessellateFace } = looseBand({
          curves: { 10: unread }
        });
        expect(certify()).toBe(false);
        expect(tessellateFace).toHaveBeenCalledOnce();
      }
    });

    it('does not take a planar face as inside on its sampled kernel box', () => {
      // Every kernel box is inside, the band's included, but the cap's arc
      // passes the envelope: the cap goes to the mesh, which decides.
      const curves = { 10: bulge(0), 11: bulge(28) };
      const boxes = { 2: inside };
      const edges = { 1: [10, 20], 2: [12, 13], 3: [11, 21] };
      const outside = looseBand({ curves, boxes, edges });
      expect(outside.certify()).toBe(false);
      expect(outside.tessellateFace.mock.calls.map(([face]) => face)).toEqual([
        1
      ]);
      // Where the mesh shows the face inside after all, it is accepted.
      const within = looseBand({
        curves,
        boxes,
        edges,
        mesh: [0, 0, 0, 30, 17.9, 28, 0, 17.9, 0]
      });
      expect(within.certify()).toBe(true);
      expect(within.tessellateFace.mock.calls.map(([face]) => face)).toEqual([
        1, 3
      ]);
    });
  });
});
