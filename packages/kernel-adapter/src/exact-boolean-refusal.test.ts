import { describe, expect, it } from 'vitest';
import { RemusKernel } from './remus-runtime';
import {
  censusOfSolids,
  countFaceConnectedComponents
} from './boolean-result-validation';
import {
  ExactBooleanRefusal,
  exactBooleanOutcome,
  exactBooleanRefusalOf,
  exactBooleanRefusalReason,
  exactCut,
  exactFuse,
  exactFuseAll,
  exactIntersect,
  EMPTY_INTERSECTION_CODE
} from './exact-boolean-refusal';
import { exactIntersectWithCancellation } from './exact-cancellation';

/** Row-major rigid translation, matching `copyAndTransformSolid`. */
function translation(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
}

/**
 * Two unit spheres offset off-axis by (0.5, 0.3, 0.2): the curved-curved
 * contact the exact pipeline declines. Measured against the pin, `fuse`
 * throws and `fuseDetailed` answers `exact_only_unattainable` /
 * `quality_refused`. Remus 2026.3.25 builds the on-axis pair (0.5, 0, 0)
 * these tests used before; it is held to its closed form in
 * `test/boolean-evolution-geometry-invariant.test.ts`.
 */
function offsetSpheres(kernel: RemusKernel): [number, number] {
  return [
    kernel.makeSphere(1.0, 24),
    kernel.copyAndTransformSolid(
      kernel.makeSphere(1.0, 24),
      translation(0.5, 0.3, 0.2)
    )
  ];
}

/**
 * A ~1 µm sliver overlap: a 20×20×10 plate and an r3 h10 boss whose base
 * sits 1 µm below the plate's top face. Measured on the pin, BOTH `fuse` and
 * `cut` refuse this pair with `exact_only_unattainable` / `quality_refused` —
 * which is why the refusal copy no longer sends a refused union to subtract.
 */
function sliverContact(kernel: RemusKernel): [number, number] {
  return [
    kernel.makeBox(20, 20, 10),
    kernel.copyAndTransformSolid(
      kernel.makeCylinder(3, 10),
      translation(10, 10, 9.999999)
    )
  ];
}

/**
 * Remus B21 refuses severing booleans instead of silently approximating them.
 * The e2e STEP export test previously asserted the old faceted-cut warning
 * for an r=14 cylinder severing an 18-deep box; the kernel then declined
 * that cut outright (through Remus 8d9ff1a), so the happy-path test uses the
 * clean r=6 tool. From Remus 2b99337 through 2026.3.8 the exact pipeline
 * built the r=14 cut. From 2026.3.22 it refuses r=12 and r=14 again while
 * the tool's cap is coplanar with the box's bottom face (esaueng/remus#2786),
 * so the closed-form check runs on r=10, which severs the box too.
 */
describe('exact-only severing boolean refusal', () => {
  it('cuts cleanly with the default r=6 tool', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(60, 18, 24);
    const tool = kernel.copyAndTransformSolid(
      kernel.makeCylinder(6, 28),
      translation(30, 9, 0)
    );
    const cut = kernel.cut(box, tool);
    expect(kernel.validateSolid(cut)).toBe(0);
    expect(censusOfSolids(kernel, [cut]).curvedFaces).toBeGreaterThan(0);
  });

  it('cuts the r=10 severing tool exactly, leaving the two ends apart', () => {
    const R = 10;
    const kernel = new RemusKernel();
    const box = kernel.makeBox(60, 18, 24);
    const tool = kernel.copyAndTransformSolid(
      kernel.makeCylinder(R, 28),
      translation(30, 9, 0)
    );
    const cut = kernel.cut(box, tool);
    expect(kernel.validateSolid(cut)).toBe(0);
    // The disc r=R about (30, 9) clipped to the box's 18 mm, |t| <= 9 of
    // its centre, times the 24 mm height, out of the 60 x 18 x 24 box.
    const segment = (t: number) =>
      (t * Math.sqrt(R * R - t * t) + R * R * Math.asin(t / R)) / 2;
    expect(kernel.volume(cut, 0.0005)).toBeCloseTo(
      60 * 18 * 24 - 24 * 2 * (segment(9) - segment(-9)),
      6
    );
    // Exact cylinder walls, not facets: every curved face is the tool's
    // r=R cylinder, and together they are both walls whole, each the arc
    // across the box's 18 mm (2 asin(9/R) of the circle) times 24 mm. Every
    // flat face is one of the box's six planes.
    expect(censusOfSolids(kernel, [cut]).curvedFaces).toBeGreaterThan(0);
    let wall = 0;
    for (const face of kernel.getSolidFaces(cut)) {
      const surface = JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
        type: string;
        radius?: number;
        axis?: number[];
        origin?: number[];
        normal?: number[];
        d?: number;
      };
      if (surface.type === 'cylinder') {
        expect(surface.radius).toBeCloseTo(R, 9);
        expect(Math.abs(surface.axis![2]!)).toBeCloseTo(1, 9);
        expect(surface.origin![0]).toBeCloseTo(30, 9);
        expect(surface.origin![1]).toBeCloseTo(9, 9);
        wall += kernel.faceArea(face, 0.0005);
      } else {
        expect(surface.type).toBe('plane');
        const axis = surface.normal!.findIndex((n) => Math.abs(n) > 0.999);
        expect(axis).toBeGreaterThanOrEqual(0);
        expect([0, [60, 18, 24][axis]]).toContainEqual(
          Math.round(Math.abs(surface.d!) * 1e9) / 1e9
        );
      }
    }
    expect(wall).toBeCloseTo(2 * 24 * R * 2 * Math.asin(9 / R), 3);
    // Two separate ends: the tool is wider than the box is deep.
    expect(
      countFaceConnectedComponents(
        kernel.getSolidFaces(cut),
        JSON.parse(kernel.edgeToFaceMap(cut)) as Record<string, number[]>
      )
    ).toBe(2);
    const material = (x: number, y: number) =>
      kernel.classifyPoint(cut, x, y, 12, 1e-7);
    expect(material(5, 9)).toBe('inside');
    expect(material(55, 9)).toBe('inside');
    expect(material(19.5, 9)).toBe('inside');
    expect(material(40.5, 9)).toBe('inside');
    expect(material(30, 9)).toBe('outside');
    expect(material(20.5, 9)).toBe('outside');
    expect(material(25.5, 0.2)).toBe('outside');
    expect(material(34.5, 17.8)).toBe('outside');
    // Either side of each wall, 0.05 mm off the circle, across the strip.
    for (const y of [0.5, 4, 9, 14, 17.5]) {
      const half = Math.sqrt(R * R - (y - 9) ** 2);
      for (const side of [-1, 1]) {
        expect(material(30 + side * (half + 0.05), y)).toBe('inside');
        expect(material(30 + side * (half - 0.05), y)).toBe('outside');
      }
    }
  });

  // esaueng/remus#2786: refused from Remus 2026.3.22. When the kernel builds
  // it again, this fails; move it back under the closed-form test above.
  it.each([12, 14])(
    'refuses the r=%i severing tool with a coplanar cap as exact-only (remus#2786)',
    (radius) => {
      const kernel = new RemusKernel();
      const box = kernel.makeBox(60, 18, 24);
      const tool = kernel.copyAndTransformSolid(
        kernel.makeCylinder(radius, 28),
        translation(30, 9, 0)
      );
      const outcome = exactBooleanOutcome(kernel, 'cut', box, tool);
      expect(outcome.status).toBe('refused');
      if (outcome.status !== 'refused') return;
      expect(outcome.refusal.category).toBe('quality_refused');
      expect(outcome.refusal.kernelCode).toBe('exact_only_unattainable');
    }
  );
});

/**
 * The plain entry points still throw kernel prose, which is the reason this
 * adapter goes through the typed twins: a bare `Error` saying "exact-only
 * policy: …" is not something a product can show or branch on.
 */
describe('the untyped contract the adapter no longer uses', () => {
  it('throws a bare error with no category on the offset spheres', () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    let thrown: unknown;
    try {
      kernel.fuse(a, b);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(ExactBooleanRefusal);
    expect(exactBooleanRefusalOf(thrown)).toBeNull();
  });

  /**
   * The explicit fallback now builds this pair, but discloses approximation.
   * It must never substitute for the typed exact-only refusal above.
   */
  it('discloses approximation when the caller explicitly drops exact-only policy', { timeout: 30_000 }, () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    const outcome = kernel.booleanWithQuality('fuse', a, b, false);
    expect(outcome.quality).toBe('approximate');
    expect(outcome.deflection).toBe(0.1);
    expect(kernel.validateSolid(outcome.solid)).toBe(0);
  });
});

describe('typed boolean refusal', () => {
  it('names the operation, the bodies and the kernel category', () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    let thrown: unknown;
    try {
      exactFuse(kernel, a, b, ['Ball', 'Ball 2']);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ExactBooleanRefusal);
    const refusal = thrown as ExactBooleanRefusal;
    expect(refusal.operation).toBe('fuse');
    expect(refusal.category).toBe('quality_refused');
    expect(refusal.kernelCode).toBe('exact_only_unattainable');

    // Plain language, naming the operation and the bodies — not a stack
    // trace and not the kernel's own sentence.
    const sentence = refusal.message.split('\n')[0]!;
    expect(sentence).toContain('Union refused');
    expect(sentence).toContain('"Ball" and "Ball 2"');
    expect(sentence).toContain('could not be combined exactly');
    expect(sentence).not.toContain('exact-only policy');

    // The kernel's own code and prose stay behind the detail split, where
    // the feature cards already hide census-style detail.
    const detail = refusal.message.slice(refusal.message.indexOf('\n') + 1);
    expect(detail).toContain('exact_only_unattainable');
    expect(detail).toContain('quality_refused');
  });

  it('stays neutral when the caller has no names to give', () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    const outcome = exactBooleanOutcome(kernel, 'fuse', a, b);
    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') return;
    expect(outcome.refusal.message).toContain(
      'these bodies could not be combined exactly'
    );
  });

  it('reports a refusal as data, without throwing, for the probes', () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    expect(() => exactBooleanOutcome(kernel, 'fuse', a, b)).not.toThrow();
  });

  it('survives a caller that wraps it with its own heading', () => {
    const kernel = new RemusKernel();
    const [a, b] = offsetSpheres(kernel);
    let wrapped: unknown;
    try {
      try {
        exactFuse(kernel, a, b);
      } catch (error) {
        throw new Error(
          `Filling the through-hole failed: ${exactBooleanRefusalReason(error)}.`,
          { cause: error }
        );
      }
    } catch (error) {
      wrapped = error;
    }
    expect((wrapped as Error).message).toBe(
      'Filling the through-hole failed: these bodies could not be combined ' +
        'exactly, and an approximate result was declined.'
    );
    // The category survives the wrapping, which is the whole point of
    // walking the cause chain rather than matching the sentence.
    expect(exactBooleanRefusalOf(wrapped)?.category).toBe('quality_refused');
  });

  // QA 2026-11-14 finding #18: subtracting a box from an identical box was
  // reported as "the exact modeling engine failed internally". Nothing
  // failed; the answer is that no body would be left.
  it.each([
    ['an identical box', [40, 40, 20], 0, 'Cut of identical solids'],
    [
      'a tool that encloses the body',
      [50, 50, 30],
      -5,
      'Cut with target fully contained in tool'
    ]
  ] as const)(
    'says a cut by %s would remove the whole body',
    (_label, [width, depth, height], shift, kernelWords) => {
      const kernel = new RemusKernel();
      const target = kernel.makeBox(40, 40, 20);
      const tool = kernel.copyAndTransformSolid(
        kernel.makeBox(width, depth, height),
        translation(shift, shift, shift)
      );
      const outcome = exactBooleanOutcome(kernel, 'cut', target, tool, [
        'Box 1',
        'Box 2'
      ]);
      expect(outcome.status).toBe('refused');
      if (outcome.status !== 'refused') return;
      const [sentence, detail] = outcome.refusal.message.split('\n');
      expect(sentence).toBe(
        'Subtract refused: subtracting "Box 1" and "Box 2" would leave ' +
          'nothing, because the tool covers the whole body. Make the tool ' +
          'smaller or move it so part of the body remains.'
      );
      // The kernel's verdict is kept, and its category is not rewritten.
      expect(detail).toBe(
        `Kernel refusal operation_failed (internal): empty result: ${kernelWords}`
      );
      expect(outcome.refusal.category).toBe('internal');
    }
  );

  it('reports an invalid handle as invalid_input rather than throwing', () => {
    const kernel = new RemusKernel();
    const outcome = exactBooleanOutcome(kernel, 'cut', 999_999, 999_998);
    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') return;
    expect(outcome.refusal.category).toBe('invalid_input');
  });
});

describe('an intersection that leaves no material', () => {
  // The kernel answers these with an empty solid rather than a refusal, and
  // an empty solid's box and measures throw an untyped "solid has no
  // vertices" that took the whole document sync down.
  function disjointBoxes(kernel: RemusKernel): [number, number] {
    const a = kernel.makeBox(10, 10, 10);
    const b = kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(20, 0, 0)
    );
    return [a, b];
  }

  it.each([
    ['exactIntersect', exactIntersect],
    [
      'exactIntersectWithCancellation',
      (kernel: RemusKernel, a: number, b: number, names: string[]) =>
        exactIntersectWithCancellation(kernel, a, b, undefined, names)
    ]
  ] as const)('%s refuses it by name', (_label, intersect) => {
    const kernel = new RemusKernel();
    const [a, b] = disjointBoxes(kernel);
    let thrown: unknown;
    try {
      intersect(kernel, a, b, ['Box 1', 'Box 2']);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ExactBooleanRefusal);
    const refusal = thrown as ExactBooleanRefusal;
    const [sentence, detail] = refusal.message.split('\n');
    expect(sentence).toBe(
      'Intersect refused: "Box 1" and "Box 2" do not overlap, so nothing ' +
        'would be left. Move the bodies so they overlap, then try again.'
    );
    expect(detail).toBe(
      `Kernel refusal ${EMPTY_INTERSECTION_CODE} (invalid_input): empty result: the operands share no volume`
    );
    expect(refusal.category).toBe('invalid_input');
  });

  it('still answers the probe with the empty solid', () => {
    // The clash probe reads an empty intersection as "no shared volume".
    const kernel = new RemusKernel();
    const [a, b] = disjointBoxes(kernel);
    const outcome = exactBooleanOutcome(kernel, 'intersect', a, b);
    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    expect(kernel.getSolidFaces(outcome.solid)).toHaveLength(0);
  });

  it('returns an overlapping intersection unchanged', () => {
    const kernel = new RemusKernel();
    const a = kernel.makeBox(10, 10, 10);
    const b = kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(5, 0, 0)
    );
    const solid = exactIntersect(kernel, a, b);
    expect(kernel.volume(solid, 0.08)).toBeCloseTo(500, 9);
  });
});

describe('the ordinary boolean is unchanged', () => {
  it('cuts a box with a cylinder and returns the same solid as before', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(60, 18, 24);
    const tool = kernel.copyAndTransformSolid(
      kernel.makeCylinder(6, 28),
      translation(30, 9, 0)
    );
    const outcome = exactBooleanOutcome(kernel, 'cut', box, tool);
    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    expect(kernel.validateSolid(outcome.solid)).toBe(0);
    expect(censusOfSolids(kernel, [outcome.solid]).curvedFaces).toBeGreaterThan(
      0
    );
    // The box less a bore of r=6 running its full 24 mm Z extent — the tool
    // is axis-origin and 28 long, so it clears both faces.
    expect(kernel.volume(outcome.solid, 0.01)).toBeCloseTo(
      60 * 18 * 24 - Math.PI * 36 * 24,
      3
    );
  });

  it('cuts through the typed wrapper with the same handle contract', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(60, 18, 24);
    const tool = kernel.copyAndTransformSolid(
      kernel.makeCylinder(6, 28),
      translation(30, 9, 0)
    );
    const solid = exactCut(kernel, box, tool, ['Plate', 'Bore']);
    expect(kernel.validateSolid(solid)).toBe(0);
    expect(kernel.volume(solid, 0.01)).toBeGreaterThan(0);
  });
});

describe('a refused cluster fuse names its member', () => {
  it('fuses an ordinary overlapping pair', () => {
    const kernel = new RemusKernel();
    const left = kernel.makeBox(10, 10, 10);
    const right = kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(5, 0, 0)
    );
    const fused = exactFuseAll(kernel, [left, right], ['Block', 'instance 2']);
    expect(kernel.validateSolid(fused)).toBe(0);
    expect(kernel.volume(fused, 0.01)).toBeCloseTo(1500, 3);
  });

  it('says which instance the exact engine declined', () => {
    const kernel = new RemusKernel();
    const [anchor, second] = offsetSpheres(kernel);
    let thrown: unknown;
    try {
      exactFuseAll(kernel, [anchor, second], ['the original', 'instance 2']);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ExactBooleanRefusal);
    const refusal = thrown as ExactBooleanRefusal;
    expect(refusal.operands).toEqual(['instance 2']);
    expect(refusal.message).toContain('"instance 2"');
    expect(refusal.category).toBe('quality_refused');
    // The kernel's own `fuseAll` throw is kept as the cause: the fold below
    // it is diagnosis, and the original refusal is still the reason.
    expect(refusal.cause).toBeInstanceOf(Error);
  });
});

/**
 * The remedy sentence is product advice, so it may only claim what the kernel
 * will actually honour. The inherited "subtract instead — the same operands
 * still cut exactly" came from the facet census, which fired on a result the
 * engine HAD built; a quality refusal is a wider trigger, and on a sliver
 * contact the subtract it recommended refuses too.
 */
describe('the refusal remedy promises nothing the kernel will not honour', () => {
  it('refuses the sliver contact for cut exactly as it does for fuse', () => {
    const kernel = new RemusKernel();
    const [plate, boss] = sliverContact(kernel);

    const union = exactBooleanOutcome(kernel, 'fuse', plate, boss);
    expect(union.status).toBe('refused');
    if (union.status !== 'refused') return;
    expect(union.refusal.category).toBe('quality_refused');
    expect(union.refusal.kernelCode).toBe('exact_only_unattainable');

    // The advice that used to be attached to that refusal, followed:
    const subtract = exactBooleanOutcome(kernel, 'cut', plate, boss);
    expect(subtract.status).toBe('refused');
    if (subtract.status !== 'refused') return;
    expect(subtract.refusal.kernelCode).toBe('exact_only_unattainable');
  });

  it('does not send a refused union to subtract', () => {
    const kernel = new RemusKernel();
    const [plate, boss] = sliverContact(kernel);
    const union = exactBooleanOutcome(kernel, 'fuse', plate, boss, [
      'Plate',
      'Boss'
    ]);
    expect(union.status).toBe('refused');
    if (union.status !== 'refused') return;
    const sentence = union.refusal.message.split('\n')[0]!;
    expect(sentence).toContain('Union refused');
    expect(sentence).toContain('Repositioning the overlap sometimes clears it');
    expect(sentence).not.toMatch(/subtract/i);
    expect(sentence).not.toMatch(/cut exactly/i);
  });

  it('offers a refused cut no advice about keeping bodies apart', () => {
    const kernel = new RemusKernel();
    const [plate, boss] = sliverContact(kernel);
    const subtract = exactBooleanOutcome(kernel, 'cut', plate, boss);
    expect(subtract.status).toBe('refused');
    if (subtract.status !== 'refused') return;
    const sentence = subtract.refusal.message.split('\n')[0]!;
    expect(sentence).toContain('Subtract refused');
    expect(sentence).toContain('Repositioning the overlap sometimes clears it');
    expect(sentence).not.toMatch(/keep the bodies separate/i);
  });
});

interface ArenaTrace {
  /** Solids the fold allocated by fusing. */
  created: number[];
  /** Solids it handed back to the arena. */
  released: number[];
}

/**
 * The kernel with `fuseDetailed` and `deleteSolid` under observation.
 *
 * `Object.create` puts the real kernel on the prototype chain, so every other
 * method — and the wasm pointer they read off `this` — resolves to the one
 * live instance; only the two methods below are shadowed.
 */
function tracingKernel(kernel: RemusKernel, trace: ArenaTrace): RemusKernel {
  const traced = Object.create(kernel) as RemusKernel;
  traced.fuseDetailed = (a: number, b: number) => {
    const result = kernel.fuseDetailed(a, b);
    if (result.status === 'ok') {
      trace.created.push(result.value);
    }
    return result;
  };
  traced.deleteSolid = (solid: number) => {
    trace.released.push(solid);
    kernel.deleteSolid(solid);
  };
  return traced;
}

/**
 * Three overlapping blocks and a sphere the exact engine will not take: the
 * fold gets two successful fuses in before it finds the culprit, so it
 * exercises both releases — the superseded accumulator mid-fold and the last
 * one on the way out.
 */
function clusterWithARefusedTail(kernel: RemusKernel): number[] {
  return [
    kernel.makeBox(10, 10, 10),
    kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(5, 0, 0)
    ),
    kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(10, 0, 0)
    ),
    kernel.copyAndTransformSolid(
      kernel.makeSphere(6, 24),
      translation(20, 5, 5)
    )
  ];
}

describe('the diagnosis fold leaves the arena as it found it', () => {
  it('retires every partial union it builds, and none of the inputs', () => {
    const kernel = new RemusKernel();
    const solids = clusterWithARefusedTail(kernel);
    const trace: ArenaTrace = { created: [], released: [] };
    const traced = tracingKernel(kernel, trace);

    expect(() =>
      exactFuseAll(traced, solids, [
        'Base',
        'instance 2',
        'instance 3',
        'instance 4'
      ])
    ).toThrowError(ExactBooleanRefusal);

    // The fold really did build scratch solids — otherwise this test would
    // pass for the wrong reason.
    expect(trace.created.length).toBeGreaterThan(1);
    const ascending = (a: number, b: number) => a - b;
    expect([...trace.released].sort(ascending)).toEqual(
      [...trace.created].sort(ascending)
    );

    // The caller still owns its operands, and they are still usable.
    for (const input of solids) {
      expect(trace.released).not.toContain(input);
      expect(kernel.volume(input, 0.1)).toBeGreaterThan(0);
    }
  });

  it('retires nothing on the success path', () => {
    const kernel = new RemusKernel();
    const left = kernel.makeBox(10, 10, 10);
    const right = kernel.copyAndTransformSolid(
      kernel.makeBox(10, 10, 10),
      translation(5, 0, 0)
    );
    const trace: ArenaTrace = { created: [], released: [] };
    const fused = exactFuseAll(tracingKernel(kernel, trace), [left, right]);

    expect(kernel.volume(fused, 0.01)).toBeCloseTo(1500, 3);
    // `fuseAll` answered, so the fold never ran: no extra fuses, no releases.
    expect(trace.created).toEqual([]);
    expect(trace.released).toEqual([]);
  });
});
