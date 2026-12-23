import { describe, expect, it } from 'vitest';
import type { BodyClashVerdict } from '@openzcad/shared';
import { RemusKernel } from './remus-runtime';
import {
  combineClashVerdicts,
  exactBodyClash,
  exactSolidClash,
  nearPairwiseBodyClash,
  pairwiseBodyClash,
  rowMajorMatrix
} from './exact-body-clash';

/** Row-major rigid translation, matching `copyAndTransformSolid`. */
function translation(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
}

function moved(
  kernel: RemusKernel,
  solid: number,
  x: number,
  y: number,
  z: number
) {
  return kernel.copyAndTransformSolid(solid, translation(x, y, z));
}

/** A 20×20×10 plate with an r3 through-hole at (10, 10). */
function bored(kernel: RemusKernel): number {
  return kernel.cut(
    kernel.makeBox(20, 20, 10),
    moved(kernel, kernel.makeCylinder(3, 10), 10, 10, 0)
  );
}

function expectInside(
  kernel: RemusKernel,
  solids: number[],
  verdict: BodyClashVerdict
) {
  if (verdict.kind !== 'interference') throw new Error(verdict.kind);
  const point = verdict.point!;
  expect(point).not.toBeNull();
  for (const solid of solids) {
    expect(kernel.classifyPoint(solid, point.x, point.y, point.z, 1e-6)).toBe(
      'inside'
    );
  }
}

describe('exact body clash (M09, shared by AS04)', () => {
  it('measures overlapping boxes exactly, with the shared box and an interior witness', () => {
    const kernel = new RemusKernel();
    const a = kernel.makeBox(10, 10, 10);
    const b = moved(kernel, kernel.makeBox(10, 10, 10), 5, 5, 5);
    const verdict = exactSolidClash(kernel, a, b);
    expect(verdict).toMatchObject({
      kind: 'interference',
      proof: 'intersect',
      complete: true,
      bounds: { min: { x: 5, y: 5, z: 5 }, max: { x: 10, y: 10, z: 10 } }
    });
    if (verdict.kind !== 'interference') return;
    expect(verdict.volume).toBeCloseTo(125, 6);
    expect(verdict.point).toEqual({ x: 7.5, y: 7.5, z: 7.5 });
    expectInside(kernel, [a, b], verdict);
  });

  it('reports face contact as touching, not as interference', () => {
    const kernel = new RemusKernel();
    const a = kernel.makeBox(10, 10, 10);
    const b = moved(kernel, kernel.makeBox(10, 10, 10), 10, 0, 0);
    expect(exactSolidClash(kernel, a, b)).toMatchObject({
      kind: 'clear',
      touching: true,
      distance: 0
    });
  });

  it('reports a certified clearance with its two closest points', () => {
    const kernel = new RemusKernel();
    const a = kernel.makeBox(10, 10, 10);
    const b = moved(kernel, kernel.makeBox(10, 10, 10), 12, 0, 0);
    const verdict = exactSolidClash(kernel, a, b);
    expect(verdict).toMatchObject({
      kind: 'clear',
      touching: false,
      distance: 2,
      atLeast: 2
    });
    if (verdict.kind !== 'clear') return;
    const [p, q] = verdict.closest!;
    expect(p.x).toBeCloseTo(10, 9);
    expect(q.x).toBeCloseTo(12, 9);
  });

  it('proves a pin clear of its clearance hole where the kernel declines the empty intersection', () => {
    const kernel = new RemusKernel();
    const plate = bored(kernel);
    const pin = moved(kernel, kernel.makeCylinder(2.9, 20), 10, 10, -5);
    // The intersection itself is declined on the pin…
    expect(kernel.intersectDetailed(plate, pin).status).not.toBe('ok');
    // …so the exact difference answers instead, and there is no guess.
    expect(exactSolidClash(kernel, plate, pin)).toMatchObject({
      kind: 'clear',
      // Curved faces carry no certified distance, so contact stays unknown.
      touching: null,
      distance: null
    });
  });

  it('treats a line-to-line fit as no interference', () => {
    const kernel = new RemusKernel();
    const plate = bored(kernel);
    const pin = moved(kernel, kernel.makeCylinder(3, 20), 10, 10, -5);
    expect(exactSolidClash(kernel, plate, pin).kind).toBe('clear');
  });

  it('measures an off-axis pin that cuts into the hole wall', () => {
    const kernel = new RemusKernel();
    const plate = bored(kernel);
    const pin = moved(kernel, kernel.makeCylinder(2, 20), 11.5, 10, -5);
    const verdict = exactSolidClash(kernel, plate, pin);
    expect(verdict.kind).toBe('interference');
    if (verdict.kind !== 'interference') return;
    // Cross-checked against the exact difference: pin − (pin − plate).
    const rest = kernel.volume(kernel.cut(pin, plate), 0.01);
    expect(verdict.volume).toBeCloseTo(kernel.volume(pin, 0.01) - rest, 6);
    expect(verdict.volume!).toBeGreaterThan(13);
    expectInside(kernel, [plate, pin], verdict);
  });

  it('measures a sphere sunk into a box face', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(10, 10, 10);
    const ball = moved(kernel, kernel.makeSphere(3, 24), 10, 5, 5);
    const verdict = exactSolidClash(kernel, box, ball);
    expect(verdict.kind).toBe('interference');
    if (verdict.kind !== 'interference') return;
    // Half of a radius-3 ball.
    expect(verdict.volume).toBeCloseTo((2 / 3) * Math.PI * 27, 6);
    expectInside(kernel, [box, ball], verdict);
  });

  describe('#2298: complete spheres off every box axis', () => {
    /** Row-major rotation about Z by arctan(4/3), as an assembly pose. */
    const turn = Float64Array.of(
      0.6,
      -0.8,
      0,
      0,
      0.8,
      0.6,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1
    );
    function pair(
      kernel: RemusKernel,
      at: readonly [number, number, number],
      rotated = false
    ) {
      const a = kernel.makeSphere(5, 24);
      const b = moved(kernel, kernel.makeSphere(5, 24), ...at);
      return rotated
        ? [
            kernel.copyAndTransformSolid(a, turn),
            kernel.copyAndTransformSolid(b, turn)
          ]
        : [a, b];
    }
    const cases = [
      ['axial', [10, 0, 0], false],
      ['oblique', [6, 8, 0], false],
      ['rotated about Z', [10, 0, 0], true]
    ] as const;

    it.each(cases)(
      'reports tangent r5 spheres as touching (%s)',
      (_name, at, rotated) => {
        const kernel = new RemusKernel();
        const [a, b] = pair(kernel, at, rotated);
        const verdict = exactSolidClash(kernel, a!, b!);
        expect(verdict).toMatchObject({ kind: 'clear', touching: true });
        if (verdict.kind !== 'clear') return;
        expect(verdict.distance).toBeCloseTo(0, 9);
        const [p, q] = verdict.closest!;
        const contact = rotated
          ? { x: 3, y: 4 }
          : { x: at[0] / 2, y: at[1] / 2 };
        for (const point of [p, q]) {
          expect(point.x).toBeCloseTo(contact.x, 9);
          expect(point.y).toBeCloseTo(contact.y, 9);
          expect(point.z).toBeCloseTo(0, 9);
        }
      }
    );

    it.each(cases)(
      'reports r5 spheres 0.002 apart as clear at that distance (%s)',
      (_name, at, rotated) => {
        const kernel = new RemusKernel();
        const scale = 10.002 / 10;
        const [a, b] = pair(
          kernel,
          [at[0] * scale, at[1] * scale, at[2] * scale],
          rotated
        );
        const verdict = exactSolidClash(kernel, a!, b!);
        expect(verdict).toMatchObject({ kind: 'clear', touching: false });
        if (verdict.kind !== 'clear') return;
        expect(verdict.distance).toBeCloseTo(0.002, 9);
        // Remus 2026.3.41 settles the oblique pairs itself, and that path
        // gives the exact distance without a separate lower bound.
        expect(verdict.atLeast ?? verdict.distance).toBeCloseTo(0.002, 9);
        const [p, q] = verdict.closest!;
        expect(Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z)).toBeCloseTo(
          0.002,
          9
        );
      }
    );

    it('never certifies a sub-tolerance oblique overlap the booleans decline as clear', () => {
      // 1e-12 mm of overlap: below the pair's length tolerance (≈ 2.6e-8)
      // but far above the rounding of the centres, and Remus declines both
      // the intersection and the cuts here. It is not clearance.
      const kernel = new RemusKernel();
      const f = (10 - 1e-12) / 10;
      const [a, b] = pair(kernel, [6 * f, 8 * f, 0]);
      expect(exactSolidClash(kernel, a!, b!).kind).not.toBe('clear');
    });

    it('still measures overlapping oblique spheres and a ball nested in another', () => {
      const kernel = new RemusKernel();
      const [a, b] = pair(kernel, [5.4, 7.2, 0]);
      const lens = exactSolidClash(kernel, a!, b!);
      expect(lens.kind).toBe('interference');
      // Two r5 balls 9 apart share π(2r − d)²(d + 4r)/12; the kernel
      // measures the curved lens at its measurement deflection.
      if (lens.kind === 'interference') {
        expect(lens.volume).toBeCloseTo((Math.PI * 1 * 29) / 12, 3);
      }
      // The kernel's distance between these boundaries is 4, never proof of
      // clearance: the small ball is wholly inside the large one.
      const nested = exactSolidClash(
        kernel,
        kernel.makeSphere(5, 24),
        moved(kernel, kernel.makeSphere(1, 24), 0.6, 0.8, 0)
      );
      expect(nested.kind).toBe('interference');
    });
  });

  it('counts a small part sunk whole into a much larger one', () => {
    // A floor scaled to the pair's diagonal (≈ 1000 mm³ here) once called
    // this 1 mm³ cube clear: the floor follows the smaller body.
    const kernel = new RemusKernel();
    const beam = kernel.makeBox(10000, 10, 10);
    const cube = moved(kernel, kernel.makeBox(1, 1, 1), 5000, 4.5, 4.5);
    for (const verdict of [
      exactSolidClash(kernel, beam, cube),
      exactSolidClash(kernel, cube, beam)
    ]) {
      expect(verdict.kind).toBe('interference');
      if (verdict.kind !== 'interference') continue;
      expect(verdict.volume).toBeCloseTo(1, 6);
      expectInside(kernel, [beam, cube], verdict);
    }
  });

  it('counts a micrometre overlap of kilometre bars at the overlap’s own scale', () => {
    // Scaled to either bar, 0.1 mm³ rounds away; scaled to the region the
    // kernel built (0.001 × 10 × 10) it is plainly real.
    const kernel = new RemusKernel();
    const a = kernel.makeBox(1_000_000, 10, 10);
    const b = moved(
      kernel,
      kernel.makeBox(1_000_000, 10, 10),
      999_999.999,
      0,
      0
    );
    const verdict = exactSolidClash(kernel, a, b);
    expect(verdict.kind).toBe('interference');
    if (verdict.kind !== 'interference') return;
    expect(verdict.volume).toBeCloseTo(0.1, 3);
    // Butted end to end instead, the same bars only touch.
    const butted = moved(
      kernel,
      kernel.makeBox(1_000_000, 10, 10),
      1_000_000,
      0,
      0
    );
    expect(exactSolidClash(kernel, a, butted)).toMatchObject({
      kind: 'clear',
      touching: true
    });
  });

  it('counts a small pin sunk into a long bar where only the difference answers', () => {
    // A curved pin inside a long bar: whichever boolean measures it, a
    // sunk part is never reported clear.
    const kernel = new RemusKernel();
    const bar = kernel.makeBox(10000, 20, 20);
    const pin = moved(kernel, kernel.makeCylinder(0.5, 1), 5000, 10, 10);
    const verdict = exactSolidClash(kernel, bar, pin);
    expect(verdict.kind).toBe('interference');
    if (verdict.kind !== 'interference') return;
    expect(verdict.volume).toBeCloseTo(Math.PI * 0.25, 6);
  });

  it('separates boxes by their gap without any boolean', () => {
    const kernel = new RemusKernel();
    const a = kernel.makeBox(10, 10, 10);
    const b = moved(kernel, kernel.makeCylinder(3, 10), 30, 30, 0);
    expect(exactSolidClash(kernel, a, b)).toMatchObject({
      kind: 'clear',
      touching: false,
      atLeast: 17
    });
  });

  it('sums every solid pair of multi-solid bodies', () => {
    const kernel = new RemusKernel();
    const left = [
      kernel.makeBox(10, 10, 10),
      moved(kernel, kernel.makeBox(10, 10, 10), 30, 0, 0)
    ];
    const right = [
      moved(kernel, kernel.makeBox(10, 10, 10), 5, 0, 0),
      moved(kernel, kernel.makeBox(10, 10, 10), 35, 0, 0)
    ];
    const verdict = exactBodyClash(kernel, left, right);
    expect(verdict.kind).toBe('interference');
    if (verdict.kind !== 'interference') return;
    expect(verdict.volume).toBeCloseTo(1000, 6);
    expect(verdict.bounds).toEqual({
      min: { x: 5, y: 0, z: 0 },
      max: { x: 40, y: 10, z: 10 }
    });
  });

  it('reports every unordered pair in input order', () => {
    const kernel = new RemusKernel();
    const pairs = pairwiseBodyClash(kernel, [
      { id: 'a', solids: [kernel.makeBox(10, 10, 10)] },
      { id: 'b', solids: [moved(kernel, kernel.makeBox(10, 10, 10), 5, 0, 0)] },
      { id: 'c', solids: [moved(kernel, kernel.makeBox(10, 10, 10), 50, 0, 0)] }
    ]);
    expect(pairs.map((p) => `${p.a}${p.b}:${p.verdict.kind}`)).toEqual([
      'ab:interference',
      'ac:clear',
      'bc:clear'
    ]);
  });

  it('keeps every pair of an operand with no geometry to hand, as unknown', () => {
    const kernel = new RemusKernel();
    const unknown = {
      kind: 'unknown' as const,
      reason: 'configuration_unavailable',
      message: 'the Wide configuration of Plate could not be built'
    };
    const pairs = pairwiseBodyClash(kernel, [
      { id: 'a', solids: [kernel.makeBox(10, 10, 10)] },
      { id: 'b', unknown },
      { id: 'c', solids: [moved(kernel, kernel.makeBox(10, 10, 10), 50, 0, 0)] }
    ]);
    // Far apart or not, a pair with the undecided part is never clear.
    expect(pairs).toEqual([
      { a: 'a', b: 'b', verdict: unknown },
      expect.objectContaining({ a: 'a', b: 'c' }),
      { a: 'b', b: 'c', verdict: unknown }
    ]);
    expect(pairs[1]!.verdict.kind).toBe('clear');
  });
});

describe('near pairwise clash (#2367)', () => {
  /** The kernel, counting every query but the bounding box. */
  function counting(kernel: RemusKernel) {
    const calls: string[] = [];
    const proxy = new Proxy(kernel, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (key !== 'boundingBox') calls.push(String(key));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
    });
    return { kernel: proxy, calls };
  }

  it('queries no pair of bodies whose boxes are apart', () => {
    const real = new RemusKernel();
    const operands = Array.from({ length: 40 }, (_, index) => ({
      id: index,
      solids: [
        moved(
          real,
          real.makeBox(1, 1, 1),
          (index % 8) * 3,
          Math.floor(index / 8) * 3,
          0
        )
      ]
    }));
    const { kernel, calls } = counting(real);
    expect(nearPairwiseBodyClash(kernel, operands)).toEqual([]);
    // 780 pairs, every one apart: no boolean and no distance query.
    expect(calls).toEqual([]);
    // Each pair is held to its own scale: a body a million kilometres off
    // does not widen the grid's tolerance to a metre and pull its pairs in.
    const outlier = {
      id: 40,
      solids: [moved(real, real.makeBox(1, 1, 1), 1e12, 0, 0)]
    };
    const spread = counting(real);
    expect(
      nearPairwiseBodyClash(spread.kernel, [...operands, outlier])
    ).toEqual([]);
    expect(spread.calls).toEqual([]);
  });

  it('answers the pairs that meet as the full pairwise query does, in input order', () => {
    const kernel = new RemusKernel();
    const operands = [
      { id: 'far', solids: [moved(kernel, kernel.makeBox(2, 2, 2), 50, 0, 0)] },
      { id: 'low', solids: [kernel.makeBox(4, 6, 1)] },
      { id: 'high', solids: [moved(kernel, kernel.makeBox(4, 6, 1), 0, 0, 1)] },
      {
        id: 'sunk',
        solids: [moved(kernel, kernel.makeBox(4, 6, 1.5), 0, 0, -1)]
      },
      {
        id: 'scan',
        unknown: { kind: 'unknown' as const, reason: 'r', message: 'm' }
      },
      { id: 'empty', solids: [] }
    ];
    const near = nearPairwiseBodyClash(kernel, operands);
    const full = pairwiseBodyClash(kernel, operands);
    const isNear = ({ a, b }: { a: string; b: string }) =>
      near.some((pair) => pair.a === a && pair.b === b);
    expect(near).toEqual(full.filter(isNear));
    expect(near.map(({ a, b, verdict }) => [a, b, verdict.kind])).toEqual([
      ['far', 'scan', 'unknown'],
      ['low', 'high', 'clear'],
      ['low', 'sunk', 'interference'],
      ['low', 'scan', 'unknown'],
      ['high', 'scan', 'unknown'],
      ['sunk', 'scan', 'unknown'],
      ['scan', 'empty', 'unknown']
    ]);
    expect(near[1]!.verdict).toMatchObject({ touching: true });
    // Every pair it leaves out is apart and not touching in the full query.
    for (const pair of full) {
      if (isNear(pair)) continue;
      expect(pair.verdict).toMatchObject({ kind: 'clear', touching: false });
    }
  });
});

describe('clash verdict combination', () => {
  const clear = (
    distance: number | null,
    atLeast: number | null,
    touching: boolean | null = false
  ): BodyClashVerdict => ({
    kind: 'clear',
    touching,
    distance,
    closest: null,
    atLeast
  });
  const unknown: BodyClashVerdict = {
    kind: 'unknown',
    reason: 'exact_only_unattainable',
    message: 'declined'
  };

  it('never reports an unknown pair as clear', () => {
    expect(combineClashVerdicts([clear(2, 2), unknown]).kind).toBe('unknown');
  });

  it('keeps an interference whose sibling pair is unknown, as a lower bound', () => {
    const verdict = combineClashVerdicts([
      {
        kind: 'interference',
        volume: 5,
        proof: 'intersect',
        point: { x: 0, y: 0, z: 0 },
        bounds: null,
        complete: true
      },
      unknown
    ]);
    expect(verdict).toMatchObject({
      kind: 'interference',
      volume: 5,
      complete: false
    });
  });

  it('reports the nearest certified distance only when every pair is certified', () => {
    expect(combineClashVerdicts([clear(3, 3), clear(1, 1)])).toMatchObject({
      distance: 1,
      atLeast: 1
    });
    expect(combineClashVerdicts([clear(3, 3), clear(null, 2)])).toMatchObject({
      distance: null,
      atLeast: 2
    });
    expect(
      combineClashVerdicts([clear(3, 3), clear(null, null, null)])
    ).toMatchObject({ distance: null, atLeast: null, touching: null });
  });
});

describe('component pose matrices', () => {
  it('transposes three.js column-major into the kernel row-major order', () => {
    const columnMajor = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1];
    expect(Array.from(rowMajorMatrix(columnMajor))).toEqual(
      Array.from(translation(7, 8, 9))
    );
    expect(() => rowMajorMatrix([1, 2, 3])).toThrow(/4×4/);
  });
});
