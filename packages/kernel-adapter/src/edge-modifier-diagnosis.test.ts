import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  filletEdges
} from '@openzcad/document-core';
import { toUserId, type BodyId } from '@openzcad/shared';
import { createExactKernelAdapter } from './exact';
import { RemusKernel } from './remus-runtime';
import {
  acceptedBlendRadiusProbe,
  acceptedEdgeModifierProbe,
  applyEdgeModifier,
  blendSubsetRemedy,
  blendCliffLimit,
  chamferLadderAim,
  edgeModifierFailureMessage,
  EDGE_MODIFIER_PROBE_RATIOS,
  refineAcceptedEdgeModifierSize
} from './exact-edge-modifiers';
import { edgeSampleOf, MEASUREMENT_DEFLECTION } from './exact-witnesses';

/**
 * A kernel whose `fillet` returns what its `chamfer` returns: a real, valid,
 * in-envelope solid that is bevelled rather than rounded. This is what Remus
 * used to do when no blend engine could round a selection, and it is the one
 * failure the acceptance rules above the surfaces cannot see.
 */
function bevellingKernel(kernel: RemusKernel): RemusKernel {
  return new Proxy(kernel, {
    get(target, property) {
      if (property === 'filletDetailed') {
        return (solid: number, edges: Uint32Array, size: number) => ({
          status: 'ok',
          code: null,
          category: null,
          details: { engine: 'planarBevel', quality: 'exact' },
          value: target.chamfer(solid, edges, size)
        });
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    }
  });
}

/** Records every size `filletDetailed` is called at, to count kernel round-trips. */
function countingKernel(kernel: RemusKernel, sizes: number[]): RemusKernel {
  return new Proxy(kernel, {
    get(target, property) {
      if (property === 'filletDetailed') {
        return (
          solid: number,
          edges: Uint32Array,
          size: number,
          exactOnly?: boolean | null
        ) => {
          sizes.push(size);
          return target.filletDetailed(solid, edges, size, exactOnly);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    }
  });
}

const user = toUserId('user_blend');

/**
 * A blend refusal has to name a cause the user can act on, and the causes are
 * not guessable from the selection: every edge of a plain box meets another at
 * a corner and they all round together, so "these edges touch" cannot be what
 * makes a selection refuse. Only the kernel knows which vertex its blend
 * engines gave up on, so these tests pin that its account survives to the
 * message instead of being replaced by an inference.
 */
describe('edge modifier failure diagnosis', { timeout: 60_000 }, () => {
  it('rounds every edge of a plain box, corners and all', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      let doc = addPrimitiveFeature(createProjectDocument('Box', user), {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      });
      const bodyId = doc.bodyOrder[0] as BodyId;
      const built = await adapter.syncDocument(doc);
      const edges = built.bodyRepresentations[bodyId]?.topology?.edges ?? [];
      expect(edges.length).toBe(12);

      doc = filletEdges(doc, {
        name: 'Round all',
        targetBodyId: bodyId,
        edgeHashes: edges.map((edge) => edge.hash),
        size: 2
      }).document;
      const derived = await adapter.syncDocument(doc);
      expect(derived.warnings).toEqual([]);
    } finally {
      adapter.dispose();
    }
  });

  it('reports the failed combination without blaming untested edge subsets', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      let doc = addPrimitiveFeature(createProjectDocument('Notched', user), {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      });
      const boxId = doc.bodyOrder[0] as BodyId;
      doc = addPrimitiveFeature(doc, {
        name: 'Cylinder',
        primitiveKind: 'cylinder',
        dimensions: { radius: 14, height: 28 }
      });
      const cylId = doc.bodyOrder[1] as BodyId;
      const cut = booleanBodies(doc, {
        name: 'Notch',
        operation: 'subtract',
        targetBodyIds: [boxId, cylId]
      });
      doc = cut.document;
      const built = await adapter.syncDocument(doc);
      const edges =
        built.bodyRepresentations[cut.bodyId]?.topology?.edges ?? [];
      expect(edges.length).toBeGreaterThan(12);

      doc = filletEdges(doc, {
        name: 'Round all',
        targetBodyId: cut.bodyId,
        edgeHashes: edges.map((edge) => edge.hash),
        size: 2
      }).document;
      const derived = await adapter.syncDocument(doc);
      const failure = derived.warnings.join(' ');

      expect(failure).toMatch(/could not build/);
      expect(failure).toMatch(/separate fillet features/);
      expect(failure).not.toMatch(/round on their own|deselect those \d+/);

      // The claim a plain box disproves must not come back.
      expect(failure).not.toMatch(
        /Edges that meet at a shared corner cannot be/
      );
      expect(failure).not.toMatch(/at any radius/);
    } finally {
      adapter.dispose();
    }
  });

  it('does not turn a legacy planar-filter count into a promise about either subset', () => {
    const reported =
      'edges-not-blended: blend: 2 of the edges named were not blended ([Id(35), Id(26)]): the blend engines refused the whole selection (blend: unsupported vertex blend at Id(18): 2 stripes meet); the 1 edge(s) between planar faces would round on their own, but returning that subset would drop the rest without saying so';
    const remedy = blendSubsetRemedy(reported, 'fillet');
    expect(remedy).toContain('could not build these edges together');
    expect(remedy).not.toMatch(
      /cannot be blended|round on their own|deselect|other 1/
    );
  });

  /**
   * Remus B23 made fillet one cascade — the walking engine, then a guarded
   * rolling-ball rebuild — and a radius the rolling ball cannot fit now comes
   * back as a typed `cliff-encountered` refusal carrying the ceiling the
   * kernel measured from the support faces. Before B23 the same request could
   * come back as a flat planar bevel, which passes closure, validity, bounds
   * and volume alike.
   */
  it('refuses an unfittable radius with the ceiling the kernel measured', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(30, 18, 24);
    const edge = Array.from(kernel.getSolidEdges(box))[0]!;

    let reported: string | null = null;
    const refused = applyEdgeModifier(
      kernel,
      box,
      [edge],
      'fillet',
      30,
      (message) => {
        reported = message;
      }
    );
    expect(refused).toBeNull();
    expect(reported).toMatch(/^cliff-encountered:/);

    // The limit is read out of the kernel's own sentence, never re-derived:
    // this edge is 30 long, and half of that is not the answer.
    const limit = blendCliffLimit(reported);
    expect(limit).toBe(18);
    expect(kernel.edgeLength(edge)).toBe(30);

    // The ceiling is not a radius to repeat back: it is measured on one face,
    // so the message must quote a probed size as the thing that works. Here it
    // is the real limit. Just past it the kernel refuses, and at 18 itself the
    // 18-wide support face rounds away entirely: refused up to Remus 2026.3.41,
    // built since remus#2932. At it and just under it the round is a valid
    // closed solid inside the input's box that removes exactly
    // (1 - pi/4) r^2 x 30. Before Remus #926 the bounds guard refused r17.999,
    // because the round's cylinder face reported a full-circle box reaching
    // 36 across an 18 x 24 section; that refusal was false.
    expect(() =>
      kernel.fillet(box, Uint32Array.from([edge]), limit! + 1e-3)
    ).toThrow();
    const nearCeiling = limit! - 1e-3;
    const rounded = applyEdgeModifier(
      kernel,
      box,
      [edge],
      'fillet',
      nearCeiling
    );
    expect(rounded).not.toBeNull();
    expect(kernel.validateSolid(rounded!)).toBe(0);
    expect(Array.from(kernel.boundingBox(rounded!))).toEqual(
      Array.from(kernel.boundingBox(box))
    );
    expect(
      kernel.volume(box, MEASUREMENT_DEFLECTION) -
        kernel.volume(rounded!, MEASUREMENT_DEFLECTION)
    ).toBeCloseTo((1 - Math.PI / 4) * nearCeiling ** 2 * 30, 6);
    for (const radius of [limit!, nearCeiling, 15]) {
      const accepted = applyEdgeModifier(kernel, box, [edge], 'fillet', radius);
      expect(accepted).not.toBeNull();
      expect(kernel.validateSolid(accepted!)).toBe(0);
      expect(Array.from(kernel.boundingBox(accepted!))).toEqual([
        0, 0, 0, 30, 18, 24
      ]);
      const expected = 30 * 18 * 24 - 30 * (1 - Math.PI / 4) * radius ** 2;
      expect(
        Math.abs(kernel.volume(accepted!, MEASUREMENT_DEFLECTION) - expected)
      ).toBeLessThan(1e-9);
    }
    expect(
      acceptedEdgeModifierProbe(kernel, box, [edge], 'fillet', 30, limit)
    ).toBe(9);

    const message = edgeModifierFailureMessage(
      kernel,
      box,
      [edge],
      'fillet',
      30,
      false,
      reported
    );
    expect(message).toContain(
      'Fillet could not be created on 1 selected edge with radius 30.'
    );
    // The ladder's rung (9) is raised toward the request over round sizes:
    // 15 builds and 20 refuses; a finer pass in the same six-call budget
    // then finds that 17.5 and 18, the whole face, build. A single pass used
    // to stop at 15 with calls to spare (QA 2026-11-14). 18 is quoted because
    // it was built, not because the kernel named it: on other bodies its
    // ceiling is not even a bound — see the plate test below.
    expect(message).toContain('Try a smaller radius: radius 18 builds here.');
    // The structural claims must not be reached: this edge rounds fine.
    expect(message).not.toMatch(/Closed rim edges|partial revolve/);
  });

  /**
   * The kernel's `available radius` is measured against whichever support
   * face its cascade stopped on FIRST, so it moves with the requested size
   * and is not an upper bound on what works. A 50x50x2 plate is the case
   * that proves it: r60 is refused with `available radius 50` and r30 on the
   * same edge with `available radius 2`. So the message may quote only a size
   * the ladder actually built.
   */
  it('never quotes a ceiling the kernel has not proved', () => {
    const kernel = new RemusKernel();
    const plate = kernel.makeBox(50, 50, 2);
    const edge = Array.from(kernel.getSolidEdges(plate))[0]!;

    const refusalAt = (radius: number): string | null => {
      let reported: string | null = null;
      applyEdgeModifier(kernel, plate, [edge], 'fillet', radius, (message) => {
        reported = message;
      });
      return reported;
    };

    const atSixty = refusalAt(60);
    expect(blendCliffLimit(atSixty)).toBe(50);
    // Not monotone, and not a bound: the same edge reports a 25x smaller
    // ceiling one size down. That one is the plate's thickness and builds
    // since remus#2932, taking the whole side face; anything past it refuses.
    expect(blendCliffLimit(refusalAt(30))).toBe(2);
    expect(applyEdgeModifier(kernel, plate, [edge], 'fillet', 40)).toBeNull();
    expect(applyEdgeModifier(kernel, plate, [edge], 'fillet', 5)).toBeNull();
    expect(
      applyEdgeModifier(kernel, plate, [edge], 'fillet', 2.001)
    ).toBeNull();
    const whole = applyEdgeModifier(kernel, plate, [edge], 'fillet', 2);
    expect(whole).not.toBeNull();
    expect(kernel.validateSolid(whole!)).toBe(0);
    expect(
      Math.abs(
        kernel.volume(whole!, MEASUREMENT_DEFLECTION) -
          (50 * 50 * 2 - 50 * (1 - Math.PI / 4) * 2 ** 2)
      )
    ).toBeLessThan(1e-9);

    const message = edgeModifierFailureMessage(
      kernel,
      plate,
      [edge],
      'fillet',
      60,
      false,
      atSixty
    );
    expect(message).toContain(
      'Fillet could not be created on 1 selected edge with radius 60.'
    );
    expect(message).not.toContain('50');
    expect(message).not.toContain('support face');

    // Whatever size the sentence does name, the same selection must build at
    // it. This is the property the ceiling failed.
    const quoted = /radius ([0-9.eE+-]+) builds here/.exec(message);
    expect(quoted).not.toBeNull();
    expect(
      applyEdgeModifier(kernel, plate, [edge], 'fillet', Number(quoted![1]))
    ).not.toBeNull();
  });

  /**
   * What the ceiling is for: aiming the ladder. These counts are the saving
   * the branch claims, pinned so the claim cannot drift — including the case
   * where there is no saving at all, because an uncorroborated ceiling seeds
   * a ladder that still has to walk all the way down.
   */
  it('spends fewer kernel round-trips only where the ceiling is close', () => {
    const kernel = new RemusKernel();
    const calls: number[] = [];
    const counting = countingKernel(kernel, calls);

    const ladderCalls = (
      target: number,
      edge: number,
      size: number,
      seeded: boolean
    ): number[] => {
      let reported: string | null = null;
      applyEdgeModifier(kernel, target, [edge], 'fillet', size, (message) => {
        reported = message;
      });
      calls.length = 0;
      if (seeded) {
        acceptedEdgeModifierProbe(
          counting,
          target,
          [edge],
          'fillet',
          size,
          blendCliffLimit(reported)
        );
      } else {
        // The pre-branch ladder: fractions of the REFUSED size, stopping at
        // the first one accepted.
        EDGE_MODIFIER_PROBE_RATIOS.some(
          (ratio) =>
            applyEdgeModifier(
              counting,
              target,
              [edge],
              'fillet',
              size * ratio
            ) !== null
        );
      }
      return [...calls];
    };

    // The 18-wide support face makes 18 the real limit on this edge. A
    // request of 40 halves to 20, still past it, so the blind ladder needs a
    // second rung; the kernel's ceiling of 18 lands the first one inside.
    const box = kernel.makeBox(30, 18, 24);
    const boxEdge = Array.from(kernel.getSolidEdges(box))[0]!;
    expect(ladderCalls(box, boxEdge, 40, false)).toEqual([20, 5]);
    expect(ladderCalls(box, boxEdge, 40, true)).toEqual([9]);
    // A request of 30 halves to 15, which builds, so there the ceiling saves
    // nothing — and costs nothing either.
    expect(ladderCalls(box, boxEdge, 30, false)).toEqual([15]);
    expect(ladderCalls(box, boxEdge, 30, true)).toEqual([9]);

    const plate = kernel.makeBox(50, 50, 2);
    const plateEdge = Array.from(kernel.getSolidEdges(plate))[0]!;
    expect(ladderCalls(plate, plateEdge, 30, false)).toHaveLength(3);
    expect(ladderCalls(plate, plateEdge, 30, true)).toEqual([1]);
    // The ceiling reported at r60 is 50, far above what builds, so the
    // seeded ladder spends the same three round-trips as the blind one.
    expect(ladderCalls(plate, plateEdge, 60, false)).toHaveLength(3);
    expect(ladderCalls(plate, plateEdge, 60, true)).toHaveLength(3);
  });

  /**
   * The acceptance rules are the single definition of "the edit worked", and
   * the size probe runs through them too, so a bevel accepted here would both
   * ship a chamfer under a fillet's name and certify "try a smaller radius" as
   * advice that silently produces the wrong shape.
   */
  it('refuses a bevel offered as a fillet, and will not probe one', () => {
    const kernel = new RemusKernel();
    const bevelling = bevellingKernel(kernel);
    const box = kernel.makeBox(30, 18, 24);
    const edge = Array.from(kernel.getSolidEdges(box))[0]!;

    // The same solid is a perfectly good chamfer, so nothing above the
    // surfaces can tell it apart.
    expect(applyEdgeModifier(kernel, box, [edge], 'chamfer', 2)).not.toBeNull();
    expect(applyEdgeModifier(kernel, box, [edge], 'fillet', 2)).not.toBeNull();

    let reported: string | null = null;
    expect(
      applyEdgeModifier(bevelling, box, [edge], 'fillet', 2, (message) => {
        reported = message;
      })
    ).toBeNull();
    expect(reported).toContain('bevelled rather than rounded');

    // Every rung of the ladder is bevelled too, so none of them may be read
    // as evidence that a smaller radius works.
    expect(
      acceptedEdgeModifierProbe(bevelling, box, [edge], 'fillet', 30)
    ).toBeNull();
    expect(
      acceptedEdgeModifierProbe(kernel, box, [edge], 'fillet', 30)
    ).not.toBeNull();
  });

  it('never recommends an approximate blend even when scalar guards accept it', () => {
    const kernel = new RemusKernel();
    try {
      const box = kernel.makeBox(30, 18, 24);
      const edge = Array.from(kernel.getSolidEdges(box))[0]!;
      const exactOnlyCalls: Array<boolean | null | undefined> = [];
      const approximate = new Proxy(kernel, {
        get(target, property) {
          if (property === 'filletDetailed') {
            return (
              solid: number,
              edges: Uint32Array,
              size: number,
              exactOnly?: boolean | null
            ) => {
              exactOnlyCalls.push(exactOnly);
              const result = target.filletDetailed(solid, edges, size);
              return result.status === 'ok'
                ? {
                    ...result,
                    details: { ...result.details, quality: 'approximate' }
                  }
                : result;
            };
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        }
      });

      // Preserve the requested edit's established approximation policy, but
      // decline approximate advice even when the scalar guards accept it.
      expect(
        applyEdgeModifier(approximate, box, [edge], 'fillet', 2)
      ).not.toBeNull();
      expect(exactOnlyCalls).toEqual([undefined]);
      exactOnlyCalls.length = 0;
      expect(
        acceptedEdgeModifierProbe(approximate, box, [edge], 'fillet', 30)
      ).toBeNull();
      expect(exactOnlyCalls).toHaveLength(3);
      expect(exactOnlyCalls.every((value) => value === true)).toBe(true);

      // The ladder's independently established exact seed must not be
      // raised to a size whose typed result discloses approximation.
      exactOnlyCalls.length = 0;
      expect(
        refineAcceptedEdgeModifierSize(approximate, box, [edge], 'fillet', 1, 5)
      ).toBe(1);
      expect(exactOnlyCalls.length).toBeGreaterThan(0);
      expect(exactOnlyCalls.every((value) => value === true)).toBe(true);
      expect(
        edgeModifierFailureMessage(approximate, box, [edge], 'fillet', 30, true)
      ).toContain('This body is a partial revolve');
    } finally {
      kernel.free();
    }
  });

  /**
   * A chamfer carries an angle, and the ladder has to carry it too. Without
   * it the probe proves the SYMMETRIC chamfer and the sentence reports the
   * proof as if it were the angled one: on this box distance 10 builds at
   * 45° and is refused at 80°, so `distance 10 builds here` was advice that
   * refused again, and again at 5, and again at 2.5.
   */
  it('quotes a chamfer distance proved at the angle that was asked for', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(30, 18, 24);
    const edge = Array.from(kernel.getSolidEdges(box))[0]!;
    const angle = (80 * Math.PI) / 180;

    let reported: string | null = null;
    expect(
      applyEdgeModifier(
        kernel,
        box,
        [edge],
        'chamfer',
        20,
        (message) => {
          reported = message;
        },
        undefined,
        angle
      )
    ).toBeNull();

    // The size a symmetric probe would have returned, and the reason it may
    // not be quoted under an angled request.
    expect(
      applyEdgeModifier(kernel, box, [edge], 'chamfer', 10)
    ).not.toBeNull();
    expect(
      applyEdgeModifier(
        kernel,
        box,
        [edge],
        'chamfer',
        10,
        undefined,
        undefined,
        angle
      )
    ).toBeNull();

    const message = edgeModifierFailureMessage(
      kernel,
      box,
      [edge],
      'chamfer',
      20,
      false,
      reported,
      angle
    );
    expect(message).toContain(
      'Chamfer could not be created on 1 selected edge with distance 20.'
    );
    expect(message).not.toContain('distance 10 builds here');

    // Whatever distance the sentence names must build AT THIS ANGLE.
    const quoted = /distance ([0-9.eE+-]+) builds here/.exec(message);
    expect(quoted).not.toBeNull();
    expect(
      applyEdgeModifier(
        kernel,
        box,
        [edge],
        'chamfer',
        Number(quoted![1]),
        undefined,
        undefined,
        angle
      )
    ).not.toBeNull();
  });

  /**
   * Threading the angle alone would trade a false size for a false cause: an
   * angled chamfer cuts `distance × tan(angle)` off the second face, so at
   * 88° every rung of a ladder measured from the distance is still 28x too
   * deep, the ladder comes back empty and the message reaches for a
   * structural cause that is not there. {@link chamferLadderAim} measures the
   * ladder from the setback instead; the rungs are still proved by the
   * kernel, so aiming can cost a rung and never a claim.
   */
  it('aims an angled chamfer ladder at the setback, not the distance', () => {
    const kernel = new RemusKernel();
    const cylinder = kernel.makeCylinder(10, 20);
    const rim = Array.from(kernel.getSolidEdges(cylinder)).sort(
      (a, b) => kernel.edgeLength(b) - kernel.edgeLength(a)
    )[0]!;
    const angle = (88 * Math.PI) / 180;

    let reported: string | null = null;
    expect(
      applyEdgeModifier(
        kernel,
        cylinder,
        [rim],
        'chamfer',
        40,
        (message) => {
          reported = message;
        },
        undefined,
        angle
      )
    ).toBeNull();

    // Every rung of a ladder measured from the refused distance fails here.
    for (const ratio of EDGE_MODIFIER_PROBE_RATIOS) {
      expect(
        applyEdgeModifier(
          kernel,
          cylinder,
          [rim],
          'chamfer',
          40 * ratio,
          undefined,
          undefined,
          angle
        )
      ).toBeNull();
    }
    // The aim is what the kernel's own setback arithmetic says it should be.
    expect(chamferLadderAim(40, angle)).toBeCloseTo(40 / Math.tan(angle), 12);
    expect(chamferLadderAim(40, Math.PI / 4)).toBe(40);
    expect(chamferLadderAim(40, undefined)).toBe(40);

    const message = edgeModifierFailureMessage(
      kernel,
      cylinder,
      [rim],
      'chamfer',
      40,
      false,
      reported,
      angle
    );
    // A rim that chamfers at a smaller distance is not a rim that cannot be
    // chamfered.
    expect(message).not.toContain('Closed rim edges');
    const quoted = /distance ([0-9.eE+-]+) builds here/.exec(message);
    expect(quoted).not.toBeNull();
    expect(
      applyEdgeModifier(
        kernel,
        cylinder,
        [rim],
        'chamfer',
        Number(quoted![1]),
        undefined,
        undefined,
        angle
      )
    ).not.toBeNull();
  });

  /**
   * The same property end to end, because the angle has to survive the
   * builder as well as the probe: the distance the warning names, set back
   * into the same feature at the same angle, has to build.
   */
  it('names an angled chamfer distance that then builds in the document', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      const base = addPrimitiveFeature(
        createProjectDocument('Angled chamfer', user),
        {
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 18, depth: 24 }
        }
      );
      const bodyId = base.bodyOrder[0] as BodyId;
      const built = await adapter.syncDocument(base);
      const edgeHash =
        built.bodyRepresentations[bodyId]?.topology?.edges[0]?.hash;
      expect(edgeHash).toBeTypeOf('number');

      const refused = chamferEdges(base, {
        name: 'Steep chamfer',
        targetBodyId: bodyId,
        edgeHashes: [edgeHash!],
        size: 20,
        angleDeg: 80
      }).document;
      const refusedDerived = await adapter.syncDocument(refused);
      expect(refusedDerived.warnings).toHaveLength(1);
      expect(refusedDerived.warnings[0]).toContain(
        'Chamfer could not be created on 1 selected edge with distance 20.'
      );
      const quoted = /distance ([0-9.eE+-]+) builds here/.exec(
        refusedDerived.warnings[0]!
      );
      expect(quoted).not.toBeNull();

      const retried = chamferEdges(base, {
        name: 'Steep chamfer',
        targetBodyId: bodyId,
        edgeHashes: [edgeHash!],
        size: Number(quoted![1]),
        angleDeg: 80
      }).document;
      const retriedDerived = await adapter.syncDocument(retried);
      expect(retriedDerived.warnings).toEqual([]);
    } finally {
      adapter.dispose();
    }
  });
});

/**
 * QA 2026-11-14 (P3): rounding all twelve edges of a 40 mm cube builds at
 * R19.6 and is refused at R19.7, yet a refusal at R20 offered "radius 15
 * builds here" — the refinement stopped once two round sizes 5 apart
 * bracketed the limit. It now refines again inside the same call budget.
 */
describe('fillet suggestion on a whole cube', () => {
  it('quotes a size near the real limit, not the first round bracket', () => {
    const kernel = new RemusKernel();
    const cube = kernel.makeBox(40, 40, 40);
    const edges = Array.from(kernel.getSolidEdges(cube));
    expect(edges).toHaveLength(12);
    expect(
      refineAcceptedEdgeModifierSize(kernel, cube, edges, 'fillet', 10, 20)
    ).toBeGreaterThan(19);
    const message = edgeModifierFailureMessage(
      kernel,
      cube,
      edges,
      'fillet',
      20,
      false,
      null
    );
    const quoted = Number(/radius ([\d.]+) builds here/.exec(message)?.[1]);
    expect(quoted).toBeGreaterThan(19);
    expect(quoted).toBeLessThan(20);
    const rounded = applyEdgeModifier(kernel, cube, edges, 'fillet', quoted);
    expect(rounded).not.toBeNull();
    expect(kernel.validateSolid(rounded!)).toBe(0);
  });
});

/**
 * The 1 October 2026 design review: a 100 × 60 × 6 plate refused r5 on its
 * front top edge and the message said "radius 2.5 builds here" — half the
 * request, the ladder's first rung — while r3 built. The quote is now raised
 * toward the refused size by bisection, so it is never the coarse rung when a
 * larger size is proved.
 *
 * That r5 refusal was itself false: the bounds guard read the round's
 * cylinder face as a full circle reaching below the plate, so every radius
 * over half the thickness was refused. Since Remus #926 bounds the face by
 * its arc, r5 builds, and the real limit is the 6 mm front face. The case
 * below is the same finding at a request that is genuinely too big.
 */
describe('fillet suggestion on a thin plate', () => {
  it('quotes the largest proved size between the ladder rung and the refused one', () => {
    const kernel = new RemusKernel();
    const plate = kernel.makeBox(100, 60, 6);
    // The front top edge: along X, at y = 0, z = 6.
    const edge = Array.from(kernel.getSolidEdges(plate)).find((candidate) => {
      const sample = edgeSampleOf(kernel, candidate);
      if (sample.closed) return false;
      const [start, end] = sample.endpoints;
      return (
        Math.abs(start.y) < 1e-6 &&
        Math.abs(end.y) < 1e-6 &&
        Math.abs(start.z - 6) < 1e-6 &&
        Math.abs(end.z - 6) < 1e-6
      );
    })!;
    expect(edge).toBeDefined();

    let reported: string | null = null;
    const refused = applyEdgeModifier(
      kernel,
      plate,
      [edge],
      'fillet',
      8,
      (m) => {
        reported = m;
      }
    );
    // The premise: 8 is refused, and so is anything past 6, where the round
    // has consumed the whole front face, while 5 builds, so the ladder's first
    // rung (half the kernel's ceiling of 6) is well short of what works.
    expect(refused).toBeNull();
    expect(blendCliffLimit(reported)).toBe(6);
    expect(
      applyEdgeModifier(kernel, plate, [edge], 'fillet', 6.001)
    ).toBeNull();
    expect(
      applyEdgeModifier(kernel, plate, [edge], 'fillet', 5)
    ).not.toBeNull();
    expect(
      acceptedEdgeModifierProbe(
        kernel,
        plate,
        [edge],
        'fillet',
        8,
        blendCliffLimit(reported)
      )
    ).toBe(3);

    const message = edgeModifierFailureMessage(
      kernel,
      plate,
      [edge],
      'fillet',
      8,
      false,
      reported
    );
    const quoted = Number(/radius ([\d.]+) builds here/.exec(message)?.[1]);
    // Up to Remus 2026.3.41 this stopped short of 6; the whole face builds now.
    expect(quoted).toBe(6);
    // And it is a size that was built, not an estimate.
    const rounded = applyEdgeModifier(kernel, plate, [edge], 'fillet', quoted);
    expect(rounded).not.toBeNull();
    expect(kernel.validateSolid(rounded!)).toBe(0);
    expect(Array.from(kernel.boundingBox(rounded!))).toEqual([
      0, 0, 0, 100, 60, 6
    ]);
    const expected = 100 * 60 * 6 - 100 * (1 - Math.PI / 4) * quoted ** 2;
    expect(
      Math.abs(kernel.volume(rounded!, MEASUREMENT_DEFLECTION) - expected)
    ).toBeLessThan(1e-9);
  });

  it('spends no kernel calls when there is no gap to close', () => {
    const untouchable = new Proxy({} as RemusKernel, {
      get() {
        throw new Error('the kernel must not be asked');
      }
    });
    expect(
      refineAcceptedEdgeModifierSize(untouchable, 1, [2], 'fillet', 4, 4)
    ).toBe(4);
    expect(
      refineAcceptedEdgeModifierSize(untouchable, 1, [2], 'fillet', 4, 3)
    ).toBe(4);
  });
});

describe('fillet suggestion beside an earlier, smaller round', () => {
  /**
   * Up to Remus 2026.1.145 this bottom edge refused r3 and the ladder alone
   * stopped at 0.375, so the suggestion quoted the earlier r1 round. Since
   * 2026.1.146 the kernel carries the bottom round onto the r1 band up to
   * the cliff it reports (radius 7): r3 builds, and a refused r8 is
   * suggested the ladder's size there. The earlier-round probe still finds
   * r1 between a low floor and a refused request, and only quotes a size
   * that builds.
   */
  it("finds the earlier round's radius, and suggests what builds at the cliff", () => {
    const kernel = new RemusKernel();
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    type Point = { x: number; y: number; z: number };
    const edgesWhere = (
      solid: number,
      keep: (start: Point, end: Point) => boolean
    ) =>
      Array.from(kernel.getSolidEdges(solid)).filter((candidate) => {
        const sample = edgeSampleOf(kernel, candidate);
        if (sample.closed) return false;
        const [start, end] = sample.endpoints;
        return keep(start, end);
      });
    // A 45 x 15 x 35 block: its top end edge rounded r8, then its top edges
    // r1. That r1 round follows its tangent chain around the r8 band and down
    // the block's sides to the bottom, so the bottom front edge's own chain
    // runs onto it, and no ball larger than r1 can follow.
    const block = kernel.makeBox(45, 15, 35);
    const endTop = edgesWhere(
      block,
      (a, b) => near(a.x, 45) && near(b.x, 45) && near(a.y, 15) && near(b.y, 15)
    );
    const ended = applyEdgeModifier(kernel, block, endTop, 'fillet', 8)!;
    expect(ended).not.toBeNull();
    const topEdges = edgesWhere(
      ended,
      (a, b) =>
        near(a.y, 15) && near(b.y, 15) && !(near(a.x, 37) && near(b.x, 37))
    );
    const body = applyEdgeModifier(kernel, ended, topEdges, 'fillet', 1)!;
    expect(body).not.toBeNull();
    const bottom = edgesWhere(
      body,
      (a, b) => near(a.y, 0) && near(b.y, 0) && near(a.z, 0) && near(b.z, 0)
    );
    expect(bottom).toHaveLength(1);

    // The bottom edge now carries r3: a valid body inside the block.
    const r3 = applyEdgeModifier(kernel, body, bottom, 'fillet', 3);
    expect(r3).not.toBeNull();
    expect(kernel.validateSolid(r3!)).toBe(0);
    expect(Array.from(kernel.boundingBox(r3!)).map((v) => v + 0)).toEqual(
      Array.from(kernel.boundingBox(body)).map((v) => v + 0)
    );
    // The earlier round is still found above a low floor, and it builds.
    expect(acceptedBlendRadiusProbe(kernel, body, bottom, 3, 0.375)).toBe(1);

    let reported: string | null = null;
    expect(
      applyEdgeModifier(kernel, body, bottom, 'fillet', 8, (m) => {
        reported = m;
      })
    ).toBeNull();
    expect(blendCliffLimit(reported)).toBe(7);
    const message = edgeModifierFailureMessage(
      kernel,
      body,
      bottom,
      'fillet',
      8,
      false,
      reported
    );
    expect(message).toContain('Try a smaller radius: radius 6.9 builds here.');
    // And it is a size that builds, exactly.
    const rounded = applyEdgeModifier(
      kernel,
      body,
      bottom,
      'fillet',
      6.9,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true
    );
    expect(rounded).not.toBeNull();
    expect(kernel.validateSolid(rounded!)).toBe(0);
  });
});
