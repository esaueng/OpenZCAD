import { describe, expect, it } from 'vitest';
import {
  computeSketchRegions,
  ellipsePoint,
  resolveEllipseGeometry,
  resolveSplineGeometry,
  splineDomain,
  splinePoint
} from '@openzcad/geometry';
import {
  createProjectDocument,
  findSketch,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { CommandManager } from '@openzcad/command-system';
import { toUserId, type SketchObjectData } from '@openzcad/shared';
import {
  DxfImportError,
  dxfSketchImportPlan,
  importDxfSketch,
  inspectDxfUnits
} from '../apps/web/src/lib/dxfImport';

/**
 * D04: DXF ELLIPSE and SPLINE import onto the sketch's exact ellipse and
 * control-spline objects. Each imported curve is compared point for point
 * with the curve the file describes, evaluated here from the DXF definition.
 */

function dxf(entities: (string | number)[], insunits?: number): string {
  const header =
    insunits === undefined
      ? []
      : ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', insunits];
  return [
    ...header,
    ...(insunits === undefined ? [] : ['0', 'ENDSEC']),
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    ...entities,
    '0',
    'ENDSEC',
    '0',
    'EOF'
  ]
    .map(String)
    .join('\n');
}

type P = [number, number];

function ellipseEntity(options: {
  center: P;
  major: P;
  ratio: number;
  start?: number;
  end?: number;
  normalZ?: number;
}): (string | number)[] {
  return [
    0,
    'ELLIPSE',
    10,
    options.center[0],
    20,
    options.center[1],
    30,
    0,
    11,
    options.major[0],
    21,
    options.major[1],
    31,
    0,
    ...(options.normalZ === undefined
      ? []
      : [210, 0, 220, 0, 230, options.normalZ]),
    40,
    options.ratio,
    41,
    options.start ?? 0,
    42,
    options.end ?? 2 * Math.PI
  ];
}

function splineEntity(options: {
  degree: number;
  knots: number[];
  controls: P[];
  weights?: number[];
  flags?: number;
}): (string | number)[] {
  return [
    0,
    'SPLINE',
    70,
    options.flags ?? 8,
    71,
    options.degree,
    72,
    options.knots.length,
    73,
    options.controls.length,
    74,
    0,
    ...options.knots.flatMap((knot) => [40, knot]),
    ...(options.weights ?? []).flatMap((weight) => [41, weight]),
    ...options.controls.flatMap(([x, y]) => [10, x, 20, y, 30, 0])
  ];
}

function line(from: P, to: P): (string | number)[] {
  return [0, 'LINE', 10, from[0], 20, from[1], 11, to[0], 21, to[1]];
}

/** The DXF's own ellipse: C + cos t·M + sin t·ratio·(N × M). */
function dxfEllipsePoint(
  center: P,
  major: P,
  ratio: number,
  normalZ: 1 | -1,
  t: number
): P {
  // N × M for N = (0, 0, ±1).
  const minor: P = [-normalZ * major[1] * ratio, normalZ * major[0] * ratio];
  return [
    center[0] + Math.cos(t) * major[0] + Math.sin(t) * minor[0],
    center[1] + Math.cos(t) * major[1] + Math.sin(t) * minor[1]
  ];
}

/** De Boor evaluation of a non-rational B-spline over its own knots. */
function deBoor(degree: number, knots: number[], controls: P[], u: number): P {
  let span = degree;
  while (span < controls.length - 1 && u >= knots[span + 1]!) span += 1;
  const d = Array.from({ length: degree + 1 }, (_, j) => [
    ...controls[j + span - degree]!
  ]) as P[];
  for (let r = 1; r <= degree; r += 1) {
    for (let j = degree; j >= r; j -= 1) {
      const i = j + span - degree;
      const denominator = knots[i + degree - r + 1]! - knots[i]!;
      const alpha = denominator === 0 ? 0 : (u - knots[i]!) / denominator;
      d[j] = [
        (1 - alpha) * d[j - 1]![0] + alpha * d[j]![0],
        (1 - alpha) * d[j - 1]![1] + alpha * d[j]![1]
      ];
    }
  }
  return d[degree]!;
}

const resolve = (value: unknown) => Number(value);

function only<K extends SketchObjectData['objectKind']>(
  objects: SketchObjectData[],
  kind: K
): Extract<SketchObjectData, { objectKind: K }> {
  expect(objects).toHaveLength(1);
  expect(objects[0]!.objectKind).toBe(kind);
  return objects[0] as Extract<SketchObjectData, { objectKind: K }>;
}

function regionsOf(objects: SketchObjectData[]) {
  return computeSketchRegions(
    objects.map((data, index) => ({ id: `o${index}`, data })),
    resolve
  );
}

describe('DXF ELLIPSE import (D04)', () => {
  it('reads a rotated full ellipse onto the sketch ellipse, point for point', () => {
    const center: P = [5, 3];
    const major: P = [3, 4];
    const { objects, refused } = importDxfSketch(
      dxf(ellipseEntity({ center, major, ratio: 0.5 })),
      'mm'
    );
    expect(refused).toEqual({});
    const ellipse = only(objects, 'ellipse');
    expect(ellipse.startParamDeg).toBeUndefined();
    expect(ellipse).toMatchObject({ centerX: 5, centerY: 3, radiusX: 5 });
    expect(Number(ellipse.radiusY)).toBe(2.5);
    const geometry = resolveEllipseGeometry(ellipse, resolve);
    for (let step = 0; step < 16; step += 1) {
      const t = (step / 16) * 2 * Math.PI;
      const sketch = ellipsePoint(geometry, t);
      const file = dxfEllipsePoint(center, major, 0.5, 1, t);
      expect(sketch.x).toBeCloseTo(file[0], 12);
      expect(sketch.y).toBeCloseTo(file[1], 12);
    }
    // The prompt sizes a unitless file by its extent: 2a by 2b, rotated.
    const extent = inspectDxfUnits(
      dxf(ellipseEntity({ center, major, ratio: 0.5 }))
    ).extent!;
    expect(extent[0]).toBeCloseTo(2 * Math.hypot(5 * 0.6, 2.5 * 0.8), 3);
  });

  it('closes a half ellipse with its diameter into one region of area πab/2', () => {
    const { objects } = importDxfSketch(
      dxf([
        ...ellipseEntity({
          center: [0, 0],
          major: [10, 0],
          ratio: 0.4,
          start: 0,
          end: Math.PI
        }),
        ...line([-10, 0], [10, 0])
      ]),
      'mm'
    );
    expect(objects[0]).toMatchObject({
      objectKind: 'ellipse',
      startParamDeg: 0,
      endParamDeg: 180
    });
    const regions = regionsOf(objects);
    expect(regions).toHaveLength(1);
    expect(regions[0]!.area).toBeCloseTo((Math.PI * 10 * 4) / 2, 6);
  });

  it('runs a -Z elliptical arc the other way, matching the file from +Z', () => {
    const center: P = [2, 1];
    const major: P = [0, 6];
    const start = Math.PI / 6;
    const end = (4 * Math.PI) / 3;
    const { objects } = importDxfSketch(
      dxf(
        ellipseEntity({ center, major, ratio: 0.5, start, end, normalZ: -1 })
      ),
      'mm'
    );
    const ellipse = only(objects, 'ellipse');
    const geometry = resolveEllipseGeometry(ellipse, resolve);
    expect(geometry.sweep).toBeCloseTo(end - start, 12);
    // The sketch arc runs from the file's end to its start.
    const first = ellipsePoint(geometry, geometry.start);
    const last = ellipsePoint(geometry, geometry.start + geometry.sweep);
    const fileStart = dxfEllipsePoint(center, major, 0.5, -1, start);
    const fileEnd = dxfEllipsePoint(center, major, 0.5, -1, end);
    expect(first.x).toBeCloseTo(fileEnd[0], 12);
    expect(first.y).toBeCloseTo(fileEnd[1], 12);
    expect(last.x).toBeCloseTo(fileStart[0], 12);
    expect(last.y).toBeCloseTo(fileStart[1], 12);
    // And between them it is the file's curve.
    for (let step = 1; step < 8; step += 1) {
      const t = start + ((end - start) * step) / 8;
      const sketch = ellipsePoint(geometry, -t);
      const file = dxfEllipsePoint(center, major, 0.5, -1, t);
      expect(sketch.x).toBeCloseTo(file[0], 12);
      expect(sketch.y).toBeCloseTo(file[1], 12);
    }
  });

  it('reads a range of a whole turn as the full ellipse, and converts units', () => {
    const { objects, sourceUnit } = importDxfSketch(
      dxf(
        ellipseEntity({
          center: [1, 0],
          major: [2, 0],
          ratio: 0.5,
          start: 1,
          end: 1 + 2 * Math.PI
        }),
        1
      ),
      'mm'
    );
    expect(sourceUnit).toBe('inches');
    const ellipse = only(objects, 'ellipse');
    expect(ellipse.startParamDeg).toBeUndefined();
    expect(ellipse).toMatchObject({
      centerX: 25.4,
      radiusX: 50.8,
      radiusY: 25.4
    });
  });

  it.each([
    [
      'a zero sweep',
      ellipseEntity({
        center: [0, 0],
        major: [1, 0],
        ratio: 0.5,
        start: 1,
        end: 1
      }),
      /elliptical arc too short/
    ],
    [
      // A range under 1e-9 rad is a tiny arc, never the closed ellipse.
      'a sweep too short to represent',
      ellipseEntity({
        center: [0, 0],
        major: [1000000, 0],
        ratio: 0.5,
        start: 0,
        end: 5e-10
      }),
      /elliptical arc too short/
    ],
    [
      'a zero axis ratio',
      ellipseEntity({ center: [0, 0], major: [1, 0], ratio: 0 }),
      /axis ratio of 0/
    ],
    [
      'no major axis',
      ellipseEntity({ center: [0, 0], major: [0, 0], ratio: 0.5 }),
      /no usable major axis/
    ]
  ])('refuses an ELLIPSE with %s', (_, entity, message) => {
    expect(() => importDxfSketch(dxf(entity), 'mm')).toThrow(DxfImportError);
    expect(() => importDxfSketch(dxf(entity), 'mm')).toThrow(message);
  });

  it('counts an ellipse off the XY plane instead of flattening it', () => {
    const tilted = ellipseEntity({ center: [0, 0], major: [1, 0], ratio: 0.5 });
    tilted[tilted.indexOf(31) + 1] = 1;
    const result = importDxfSketch(
      dxf([...tilted, ...line([0, 0], [1, 1])]),
      'mm'
    );
    expect(result.refused).toEqual({ 'ELLIPSE off the XY plane': 1 });
    expect(result.objects).toHaveLength(1);
  });
});

describe('DXF SPLINE import (D04)', () => {
  const controls: P[] = [
    [0, 0],
    [2, 5],
    [6, 6],
    [9, 2],
    [12, 0]
  ];

  it('reads a clamped uniform cubic as a control spline over the same points', () => {
    // Knots 0…10, not 0…1: an affine change of parameter is the same curve.
    const knots = [0, 0, 0, 0, 5, 10, 10, 10, 10];
    const { objects, refused } = importDxfSketch(
      dxf(splineEntity({ degree: 3, knots, controls })),
      'mm'
    );
    expect(refused).toEqual({});
    const spline = only(objects, 'spline');
    expect(spline).toMatchObject({ method: 'control', degree: 3 });
    expect(spline.closed).toBeUndefined();
    expect(spline.points).toEqual(controls.map(([x, y]) => ({ x, y })));
    const geometry = resolveSplineGeometry(spline, resolve);
    const [low, high] = splineDomain(geometry);
    for (let step = 0; step <= 20; step += 1) {
      const u = (10 * step) / 20;
      const file = deBoor(3, knots, controls, Math.min(u, 10 - 1e-12));
      const sketch = splinePoint(geometry, low + ((high - low) * u) / 10);
      expect(sketch.x).toBeCloseTo(file[0], 10);
      expect(sketch.y).toBeCloseTo(file[1], 10);
    }
  });

  it('takes decimal knots that are uniform to the writer’s rounding, and equal weights', () => {
    const knots = [0, 0, 0, 0.333333333333, 0.666666666667, 1, 1, 1];
    const { objects, refused } = importDxfSketch(
      dxf(
        splineEntity({
          degree: 2,
          knots,
          controls,
          weights: [2, 2, 2, 2, 2],
          flags: 12
        })
      ),
      'mm'
    );
    expect(refused).toEqual({});
    expect(only(objects, 'spline')).toMatchObject({ degree: 2 });
  });

  it('reads a periodic spline as the sketch’s closed spline, one region', () => {
    const ring: P[] = [
      [0, -5],
      [5, -4],
      [6, 3],
      [0, 6],
      [-6, 2]
    ];
    const wrapped = [...ring, ...ring.slice(0, 3)];
    const knots = Array.from({ length: wrapped.length + 4 }, (_, i) => i - 3);
    const { objects, refused } = importDxfSketch(
      dxf(splineEntity({ degree: 3, knots, controls: wrapped, flags: 11 })),
      'mm'
    );
    expect(refused).toEqual({});
    const spline = only(objects, 'spline');
    expect(spline).toMatchObject({ closed: true, degree: 3 });
    expect(spline.points).toHaveLength(5);
    const geometry = resolveSplineGeometry(spline, resolve);
    const [low, high] = splineDomain(geometry);
    // The file's domain is [knots[3], knots[8]] = [0, 5].
    for (let step = 0; step <= 20; step += 1) {
      const u = (5 * step) / 20;
      const file = deBoor(3, knots, wrapped, Math.min(u, 5 - 1e-12));
      const sketch = splinePoint(geometry, low + ((high - low) * u) / 5);
      expect(sketch.x).toBeCloseTo(file[0], 10);
      expect(sketch.y).toBeCloseTo(file[1], 10);
    }
    expect(regionsOf(objects)).toHaveLength(1);
  });

  it.each([
    [
      'two spans',
      3,
      [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
      [
        [0, 0],
        [10, -4],
        [14, 6],
        [4, 10],
        [0, 0]
      ] as P[]
    ],
    [
      'one span',
      3,
      [0, 0, 0, 0, 1, 1, 1, 1],
      [
        [0, 0],
        [12, -6],
        [12, 6],
        [0, 0]
      ] as P[]
    ],
    [
      'three quadratic spans',
      2,
      [0, 0, 0, 1, 2, 3, 3, 3],
      [
        [0, 0],
        [8, -3],
        [10, 6],
        [2, 8],
        [0, 0]
      ] as P[]
    ]
  ])(
    'splits a clamped spline that starts where it ends (%s) into two that close a region',
    (_, degree, knots, loop) => {
      const { objects } = importDxfSketch(
        dxf(splineEntity({ degree, knots, controls: loop, flags: 9 })),
        'mm'
      );
      expect(objects).toHaveLength(2);
      const [left, right] = objects.map((object) => {
        if (object.objectKind !== 'spline') throw new Error('not a spline');
        expect(object).toMatchObject({ method: 'control', degree });
        return resolveSplineGeometry(object, resolve);
      });
      // Together the halves are the file's curve, point for point.
      const low = knots[0]!;
      const high = knots.at(-1)!;
      // Split at the middle interior knot, or mid-span when there is none.
      const spans = loop.length - degree;
      const at =
        spans >= 2 ? knots[degree + Math.floor(spans / 2)]! : (low + high) / 2;
      const middle = left!.controls.at(-1)!;
      const split = right!.controls[0]!;
      expect(split).toEqual(middle);
      for (let step = 0; step <= 40; step += 1) {
        const u = low + ((high - low) * step) / 40;
        const file = deBoor(degree, knots, loop, Math.min(u, high - 1e-12));
        // Each half is the file's curve over its share of the parameter.
        const half = u <= at ? left! : right!;
        const [from, to] = u <= at ? [low, at] : [at, high];
        const [a, b] = splineDomain(half);
        const sketch = splinePoint(
          half,
          a + ((b - a) * (u - from)) / (to - from)
        );
        expect(sketch.x).toBeCloseTo(file[0], 9);
        expect(sketch.y).toBeCloseTo(file[1], 9);
      }
      const regions = regionsOf(objects);
      expect(regions).toHaveLength(1);
    }
  );

  /** Boehm insertion of `u` once, generic over any knot vector. */
  function insertKnot(
    degree: number,
    knots: number[],
    controls: P[],
    u: number
  ): { knots: number[]; controls: P[] } {
    let span = degree;
    while (knots[span + 1]! <= u) span += 1;
    const next: P[] = [];
    for (let i = 0; i <= controls.length; i += 1) {
      if (i <= span - degree) next.push(controls[i]!);
      else if (i > span) next.push(controls[i - 1]!);
      else {
        const a = (u - knots[i]!) / (knots[i + degree]! - knots[i]!);
        next.push([
          a * controls[i]![0] + (1 - a) * controls[i - 1]![0],
          a * controls[i]![1] + (1 - a) * controls[i - 1]![1]
        ]);
      }
    }
    return {
      knots: [...knots.slice(0, span + 1), u, ...knots.slice(span + 1)],
      controls: next
    };
  }

  /**
   * A closed uniform B-spline over `ring` written both ways a DXF carries
   * it: wrapped (the first `degree` controls appended, uniform knots) and
   * seam-clamped (the same curve with its period's ends inserted to full
   * multiplicity, so `ring.length + degree` controls whose ends coincide).
   */
  function closedEncodings(degree: number, ring: P[]) {
    const m = ring.length;
    const wrapped = [...ring, ...ring.slice(0, degree)];
    const wrappedKnots = Array.from(
      { length: wrapped.length + degree + 1 },
      (_, i) => i - degree
    );
    // Inserting at the period's end needs it inside the domain: one more
    // period's worth of controls past the wrapped form's.
    const longer = Array.from(
      { length: m + 2 * degree },
      (_, i): P => ring[i % m]!
    );
    let form = {
      knots: Array.from(
        { length: longer.length + degree + 1 },
        (_, i) => i - degree
      ),
      controls: longer
    };
    for (let r = 1; r < degree; r += 1) {
      form = insertKnot(degree, form.knots, form.controls, 0);
      form = insertKnot(degree, form.knots, form.controls, m);
    }
    const first = form.knots.indexOf(0);
    const clamped = form.controls.slice(first - 1, first - 1 + m + degree);
    const clampedKnots = [
      ...Array<number>(degree + 1).fill(0),
      ...Array.from({ length: m - 1 }, (_, i) => i + 1),
      ...Array<number>(degree + 1).fill(m)
    ];
    // The two encodings are one curve: check the generator itself.
    for (let step = 0; step <= 4 * m; step += 1) {
      const u = Math.min((m * step) / (4 * m), m - 1e-12);
      const a = deBoor(degree, wrappedKnots, wrapped, u);
      const b = deBoor(degree, clampedKnots, clamped, u);
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-12);
    }
    return { wrapped, wrappedKnots, clamped, clampedKnots };
  }

  const ringOf = (count: number): P[] =>
    Array.from({ length: count }, (_, i): P => {
      const t = (2 * Math.PI * i) / count;
      return [40 * Math.cos(t), 25 * Math.sin(t) + 3 * Math.cos(3 * t)];
    });

  it.each([
    ['cubic, 62 controls (#2245)', 3, 62],
    ['cubic at the 64-control limit', 3, 64],
    ['quadratic, 62 controls', 2, 62],
    ['small cubic', 3, 5]
  ])(
    'reads a seam-clamped closed spline (%s) as the closed spline its wrapped form gives',
    (_, degree, count) => {
      const ring = ringOf(count);
      const { wrapped, wrappedKnots, clamped, clampedKnots } = closedEncodings(
        degree,
        ring
      );
      expect(clamped).toHaveLength(count + degree);
      expect(clamped[0]).toEqual(clamped.at(-1));
      const fromWrapped = importDxfSketch(
        dxf(
          splineEntity({
            degree,
            knots: wrappedKnots,
            controls: wrapped,
            flags: 11
          })
        ),
        'mm'
      );
      // Scaled knots: an affine change of parameter is the same curve.
      const fromClamped = importDxfSketch(
        dxf(
          splineEntity({
            degree,
            knots: clampedKnots.map((knot) => knot / count),
            controls: clamped,
            flags: 9
          })
        ),
        'mm'
      );
      expect(fromWrapped.refused).toEqual({});
      expect(fromClamped.refused).toEqual({});
      const expected = only(fromWrapped.objects, 'spline');
      const spline = only(fromClamped.objects, 'spline');
      expect(spline).toMatchObject({
        method: 'control',
        degree,
        closed: true
      });
      expect(spline.points).toHaveLength(count);
      spline.points.forEach((point, index) => {
        const want = expected.points[index]!;
        expect(Number(point.x)).toBeCloseTo(Number(want.x), 12);
        expect(Number(point.y)).toBeCloseTo(Number(want.y), 12);
      });
      // And the imported curve is the clamped file's, point for point.
      const geometry = resolveSplineGeometry(spline, resolve);
      const [low, high] = splineDomain(geometry);
      for (let step = 0; step <= 4 * count; step += 1) {
        const u = (count * step) / (4 * count);
        const file = deBoor(
          degree,
          clampedKnots,
          clamped,
          Math.min(u, count - 1e-12)
        );
        const sketch = splinePoint(geometry, low + ((high - low) * u) / count);
        expect(sketch.x).toBeCloseTo(file[0], 10);
        expect(sketch.y).toBeCloseTo(file[1], 10);
      }
      expect(regionsOf(fromClamped.objects)).toHaveLength(1);
    }
  );

  it('still refuses a seam-clamped closed spline of 65 distinct controls', () => {
    const { clamped, clampedKnots } = closedEncodings(3, ringOf(65));
    const result = importDxfSketch(
      dxf(
        splineEntity({
          degree: 3,
          knots: clampedKnots,
          controls: clamped,
          flags: 9
        })
      ),
      'mm'
    );
    expect(result.refused).toEqual({
      'SPLINE (more than 64 control points)': 1
    });
    expect(result.objects).toEqual([]);
  });

  it('keeps splitting a clamped loop whose seam is a corner, not a periodic join', () => {
    // Smooth everywhere but the seam: one control moved off the periodic
    // curve's clamped form by far more than the 1e-9 conversion tolerance.
    const { clamped, clampedKnots } = closedEncodings(3, ringOf(8));
    const cornered = clamped.map((point, index): P =>
      index === 1 ? [point[0] + 1e-3, point[1]] : point
    );
    const { objects, refused } = importDxfSketch(
      dxf(
        splineEntity({
          degree: 3,
          knots: clampedKnots,
          controls: cornered,
          flags: 9
        })
      ),
      'mm'
    );
    expect(refused).toEqual({});
    expect(objects).toHaveLength(2);
    expect(
      objects.every(
        (object) => object.objectKind === 'spline' && !object.closed
      )
    ).toBe(true);
  });

  describe('converts a clamped loop only when it is exactly periodic', () => {
    const knots = [0, 0, 0, 1, 2, 3, 3, 3];
    const shape = (objects: SketchObjectData[]) =>
      objects.map((object) =>
        object.objectKind === 'spline'
          ? { closed: object.closed ?? false, points: object.points.length }
          : object.objectKind
      );

    it('leaves an open curve with a gap at its ends open', () => {
      // 2.5e-5 mm apart: within 1e-9 of the extent, still not a loop.
      const { objects, refused } = importDxfSketch(
        dxf(
          splineEntity({
            degree: 2,
            knots,
            controls: [
              [10000, 0],
              [20000, 0],
              [10000, 20000],
              [0, 0],
              [10000.000025, 0]
            ]
          })
        ),
        'mm'
      );
      expect(refused).toEqual({});
      expect(shape(objects)).toEqual([{ closed: false, points: 5 }]);
    });

    it('measures the seam match as a distance, not per coordinate', () => {
      // Each coordinate 2.5e-9 off the periodic seam (1, 0): within the
      // 2.83e-9 tolerance alone, 3.54e-9 away together.
      const end: P = [1.0000000025, 0.0000000025];
      const { objects } = importDxfSketch(
        dxf(
          splineEntity({
            degree: 2,
            knots,
            controls: [end, [2, 0], [1, 2], [0, 0], end],
            flags: 9
          })
        ),
        'mm'
      );
      expect(shape(objects)).toEqual([
        { closed: false, points: 3 },
        { closed: false, points: 4 }
      ]);
    });

    it('does not let an overflowing extent drop out-of-range ends', () => {
      const end: P = [1.3e308, -1.3e308];
      expect(() =>
        importDxfSketch(
          dxf(
            splineEntity({
              degree: 2,
              knots,
              controls: [end, [2, 0], [1, 2], [0, 0], end],
              flags: 9
            })
          ),
          'mm'
        )
      ).toThrow(DxfImportError);
    });

    it('still refuses a 65-entry clamped spline with every control at one point', () => {
      const { objects, refused } = importDxfSketch(
        dxf(
          splineEntity({
            degree: 3,
            knots: [
              ...Array<number>(4).fill(0),
              ...Array.from({ length: 61 }, (_, i) => i + 1),
              ...Array<number>(4).fill(62)
            ],
            controls: Array.from({ length: 65 }, (): P => [0, 0]),
            flags: 9
          })
        ),
        'mm'
      );
      expect(refused).toEqual({ 'SPLINE (more than 64 control points)': 1 });
      expect(objects).toEqual([]);
    });
  });

  it('reads a degree-1 spline as the lines through its control points', () => {
    const { objects } = importDxfSketch(
      dxf(
        splineEntity({
          degree: 1,
          knots: [0, 0, 0.3, 0.5, 1, 1],
          controls: [
            [0, 0],
            [4, 0],
            [4, 3],
            [0, 0]
          ]
        })
      ),
      'mm'
    );
    expect(objects.map((object) => object.objectKind)).toEqual([
      'line',
      'line',
      'line'
    ]);
    expect(regionsOf(objects)[0]!.area).toBeCloseTo(6, 9);
  });

  it.each([
    [
      'unequal weights',
      splineEntity({
        degree: 2,
        knots: [0, 0, 0, 0.5, 1, 1, 1],
        controls: controls.slice(0, 4),
        weights: [1, 2, 1, 1],
        flags: 12
      }),
      'SPLINE (rational)'
    ],
    [
      'non-uniform knots',
      splineEntity({
        degree: 3,
        knots: [0, 0, 0, 0, 0.3, 1, 1, 1, 1],
        controls
      }),
      'SPLINE (non-uniform knots)'
    ],
    [
      'unclamped knots that do not wrap',
      splineEntity({
        degree: 2,
        knots: [0, 1, 2, 3, 4, 5, 6, 7],
        controls
      }),
      'SPLINE (non-uniform knots)'
    ],
    [
      'degree 5',
      splineEntity({
        degree: 5,
        knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
        controls: [...controls, [14, 1]]
      }),
      'SPLINE (degree 5)'
    ],
    [
      'more control points than a sketch spline holds',
      splineEntity({
        degree: 2,
        knots: [0, 0, ...Array.from({ length: 64 }, (_, i) => i / 63), 1, 1],
        controls: Array.from({ length: 65 }, (_, i): P => [i, (i * i) % 7])
      }),
      'SPLINE (more than 64 control points)'
    ],
    [
      'fit points only',
      [0, 'SPLINE', 71, 3, 74, 3, 11, 0, 21, 0, 11, 1, 21, 2, 11, 3, 21, 0],
      'SPLINE (fit points only)'
    ]
  ])(
    'counts a spline with %s instead of approximating it',
    (_, entity, why) => {
      const result = importDxfSketch(
        dxf([...entity, ...line([0, 0], [1, 0])]),
        'mm'
      );
      expect(result.refused).toEqual({ [why]: 1 });
      expect(result.objects).toHaveLength(1);
    }
  );

  it.each([
    [
      'a control count that does not match its list',
      [
        ...splineEntity({
          degree: 2,
          knots: [0, 0, 0, 1, 1, 1],
          controls: controls.slice(0, 3)
        })
      ].map((value, index, all) => (all[index - 1] === 73 ? 4 : value)),
      /declares 4 control points but lists 3/
    ],
    [
      'too few knots',
      splineEntity({
        degree: 2,
        knots: [0, 0, 1, 1, 1],
        controls: controls.slice(0, 3)
      }),
      /degree 2 has 3 control points and 5 knots/
    ],
    [
      'decreasing knots',
      splineEntity({
        degree: 2,
        knots: [0, 0, 0, 0.6, 0.4, 1, 1, 1],
        controls
      }),
      /decreasing knots/
    ],
    [
      'a zero weight',
      splineEntity({
        degree: 2,
        knots: [0, 0, 0, 1, 1, 1],
        controls: controls.slice(0, 3),
        weights: [1, 0, 1]
      }),
      /unusable weights/
    ],
    [
      'a control point missing its Y',
      [
        0,
        'SPLINE',
        71,
        2,
        40,
        0,
        40,
        0,
        40,
        0,
        40,
        1,
        40,
        1,
        40,
        1,
        10,
        0,
        20,
        0,
        10,
        1,
        20,
        1,
        10,
        2
      ],
      /incomplete point list/
    ]
  ])('refuses a SPLINE with %s as malformed', (_, entity, message) => {
    expect(() => importDxfSketch(dxf(entity), 'mm')).toThrow(message);
  });

  it('counts a spline off the XY plane', () => {
    const entity = splineEntity({
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controls: controls.slice(0, 3)
    });
    entity[entity.lastIndexOf(30) + 1] = 2;
    expect(
      importDxfSketch(dxf([...entity, ...line([0, 0], [1, 0])]), 'mm').refused
    ).toEqual({
      'SPLINE off the XY plane': 1
    });
  });

  it('imports a drawing of an ellipse and a spline as one undoable sketch', () => {
    const base = createProjectDocument('Curves', toUserId('test'));
    const plan = dxfSketchImportPlan(
      base,
      'cam.dxf',
      dxf(
        [
          ...ellipseEntity({ center: [0, 0], major: [1, 0], ratio: 0.5 }),
          ...splineEntity({
            degree: 3,
            knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            controls: controls.map(([x, y]): P => [x / 10, y / 10])
          })
        ],
        1
      ),
      (name) => name
    );
    expect(plan.status).toBe(
      'Imported 2 curves from cam.dxf as sketch "cam", converted from inches.'
    );
    const manager = new CommandManager(base);
    manager.execute(plan.command);
    const feature = listFeaturesInOrder(manager.document).at(-1)!;
    if (feature.data.featureKind !== 'sketch') throw new Error('not a sketch');
    const sketch = findSketch(manager.document, feature.data.sketchId)!;
    const data = sketch.objectIds.map((id) => {
      const node = manager.document.nodes[id];
      if (node?.kind !== 'sketch-object') throw new Error('not an object');
      return node.data;
    });
    expect(data.map((object) => object.objectKind)).toEqual([
      'ellipse',
      'spline'
    ]);
    const spline = data[1]!;
    if (spline.objectKind !== 'spline') throw new Error('not a spline');
    expect(Number(spline.points[4]!.x)).toBeCloseTo(30.48, 12);
    expect(Number(spline.points[4]!.y)).toBe(0);
    manager.undo();
    expect(listFeaturesInOrder(manager.document)).toHaveLength(
      listFeaturesInOrder(base).length
    );
  });
});
