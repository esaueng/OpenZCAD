import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from '../packages/kernel-adapter/src/boolean-result-validation';
import { toUserId } from '@openzcad/shared';
import type { BodyId, ProjectDocument } from '@openzcad/shared';

/**
 * The invariant this file exists to pin: adopting the kernel's boolean
 * entity-evolution payload changes PROVENANCE ONLY.
 *
 * On this pin `cutWithEntityEvolution` / `fuseWithEntityEvolution` /
 * `intersectWithEntityEvolution` are a different boolean implementation from
 * the plain entry points, and routing production geometry through them broke
 * five things at once: cuts and intersections that worked stopped building,
 * booleans the kernel's exact-only policy refuses started shipping a body,
 * a named refusal became a raw internal assertion, and a union's face count
 * moved. Each case below is one of those, asserted against what the plain
 * pipeline does.
 */

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => {
  adapter.dispose();
});

const user = toUserId('user_boolean_geometry');

interface Operand {
  readonly name: string;
  readonly primitive:
    | { kind: 'box'; width: number; height: number; depth: number }
    | { kind: 'cylinder'; radius: number; height: number }
    | { kind: 'sphere'; radius: number };
  readonly at?: { x: number; y: number; z: number };
}

function operandDocument(
  title: string,
  operands: readonly Operand[],
  operation: 'union' | 'subtract' | 'intersect'
): { document: ProjectDocument; bodyId: BodyId; operandIds: BodyId[] } {
  let document = createProjectDocument(title, user);
  const bodyIds: BodyId[] = [];
  for (const operand of operands) {
    document = addPrimitiveFeature(document, {
      name: operand.name,
      primitiveKind: operand.primitive.kind,
      dimensions:
        operand.primitive.kind === 'box'
          ? {
              width: operand.primitive.width,
              height: operand.primitive.height,
              depth: operand.primitive.depth
            }
          : operand.primitive.kind === 'cylinder'
            ? {
                radius: operand.primitive.radius,
                height: operand.primitive.height
              }
            : { radius: operand.primitive.radius }
    });
    const bodyId = document.bodyOrder.at(-1)!;
    if (operand.at) {
      document = transformBody(document, {
        name: `Place ${operand.name}`,
        targetBodyId: bodyId,
        translation: operand.at
      }).document;
    }
    bodyIds.push(bodyId);
  }
  const combined = booleanBodies(document, {
    name: 'Combine',
    operation,
    targetBodyIds: bodyIds
  });
  return {
    document: combined.document,
    bodyId: combined.bodyId,
    operandIds: bodyIds
  };
}

describe('boolean geometry is the plain pipeline, not the evolution one', () => {
  it('cuts a sphere out of a cylinder, which the evolution cut cannot do', async () => {
    // `cutWithEntityEvolution` throws `assembly failed: closed hole shell is
    // not contained by any growth region` on exactly this input.
    const { document, bodyId } = operandDocument(
      'Cylinder less sphere',
      [
        {
          name: 'Cylinder',
          primitive: { kind: 'cylinder', radius: 10, height: 20 }
        },
        {
          name: 'Sphere',
          primitive: { kind: 'sphere', radius: 8 },
          at: { x: 0, y: 0, z: 10 }
        }
      ],
      'subtract'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId];
    expect(body, 'the cut body').toBeDefined();
    expect(body!.faceCount).toBe(5);
    // Exact circular equators in Remus 2026.1.62, and the 2026.1.69
    // measurement, change this numerical reading at the adapter's
    // unchanged measurement deflection; 2026.1.69 moved it toward the
    // closed form 2000π − 2048π/3 ≈ 4138.4952.
    expect(body!.volume).toBeCloseTo(4137.468689, 4);
  }, 120_000);

  it('intersects a sphere with a box, which the evolution intersect cannot do', async () => {
    // `intersectWithEntityEvolution` throws `assembly failed: no outer shell
    // found (all shells classified as holes)` on exactly this input.
    const { document, bodyId } = operandDocument(
      'Sphere meets box',
      [
        { name: 'Sphere', primitive: { kind: 'sphere', radius: 10 } },
        {
          name: 'Box',
          primitive: { kind: 'box', width: 10, height: 10, depth: 10 },
          at: { x: 0, y: 0, z: 5 }
        }
      ],
      'intersect'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId];
    expect(body, 'the intersection body').toBeDefined();
    expect(body!.faceCount).toBe(4);
    expect(
      body!.topology!.faces.map((face) => face.geometry?.surfaceType).sort()
    ).toEqual(['plane', 'plane', 'plane', 'sphere']);
    // A quarter of the cap 5 deep on a sphere R10: 625π/12. Remus 1c7415d
    // reads the sphere face's sampled trim on curved limits (esaueng/remus
    // #2253) and lands within 6e-6 of it, where chords read 163.623753.
    const quarterCapVolume = (625 * Math.PI) / 12;
    expect(body!.volume).toBeCloseTo(quarterCapVolume, 4);
    expect(Math.abs(body!.volume - quarterCapVolume)).toBeLessThan(
      Math.abs(163.597068 - quarterCapVolume)
    );
  }, 120_000);

  it('builds the cylinder ∩ sphere the exact pipeline now answers exactly', async () => {
    // Before Remus 2026.1.142 the plain intersect refused this by the
    // exact-only policy while `intersectWithEntityEvolution` already
    // returned a two-face body. 1.142 builds it on the plain pipeline too:
    // the sphere (r 8 at z 5) less the 3 mm cap the cylinder's end plane
    // cuts off, closed by a planar disc, exactly
    // 4/3·π·8³ − π·3²·(3·8 − 3)/3 = 2048π/3 − 63π mm³. The part is taller
    // than the radius, so it keeps the sphere's equator seam: two sphere
    // patches and the disc.
    const { document, bodyId } = operandDocument(
      'Cylinder meets sphere',
      [
        {
          name: 'Cylinder',
          primitive: { kind: 'cylinder', radius: 10, height: 20 }
        },
        {
          name: 'Sphere',
          primitive: { kind: 'sphere', radius: 8 },
          at: { x: 0, y: 0, z: 5 }
        }
      ],
      'intersect'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId];
    expect(body, 'the intersection body').toBeDefined();
    expect(body!.faceCount).toBe(3);
    expect(
      body!.topology!.faces.map((face) => face.geometry?.surfaceType).sort()
    ).toEqual(['plane', 'sphere', 'sphere']);
    expect(body!.volume).toBeCloseTo((2048 * Math.PI) / 3 - 63 * Math.PI, 6);
  }, 120_000);

  it('builds the exact union the evolution fuse would answer with one operand', async () => {
    // `fuseWithEntityEvolution` answers this with the sphere alone —
    // 4188.790205 mm^3, the cylinder gone. The plain fuse refused it up to
    // Remus 2026.1.145; since 2026.1.146 it builds the exact body: the
    // cylinder and the half ball standing on its top cap.
    const { document, bodyId } = operandDocument(
      'Cylinder and ball',
      [
        {
          name: 'Cylinder',
          primitive: { kind: 'cylinder', radius: 10, height: 20 }
        },
        {
          name: 'Sphere',
          primitive: { kind: 'sphere', radius: 8 },
          at: { x: 0, y: 0, z: 20 }
        }
      ],
      'union'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId]!;
    expect(body.faceCount).toBe(4);
    expect(
      body.topology!.faces.map((face) => face.geometry?.surfaceType).sort()
    ).toEqual(['cylinder', 'plane', 'plane', 'sphere']);
    expect(body.volume).toBeCloseTo(
      Math.PI * 100 * 20 + (2 / 3) * Math.PI * 512,
      6
    );
    expect(body.bbox.max.z).toBeCloseTo(28, 6);
  }, 120_000);

  it('fuses a curved-curved union exactly, with no internal assertion', async () => {
    // The canonical curved-curved case: two spheres offset by a quarter of
    // their diameter. `fuseWithEntityEvolution` answers with a four-face
    // body and an internal face/edge assertion. The plain fuse refused by
    // the exact-only policy through Remus 2026.3.8 (ADR-017, November
    // 2026), and on 2026.3.22 built the 2650.7182 mm^3 lens instead of the
    // union; since 2026.3.25 it builds the exact union: two balls less
    // their lens, pi(4r+d)(2r-d)^2/12 with r = 10 and d = 5.
    const { document, bodyId } = operandDocument(
      'Two balls',
      [
        { name: 'Left', primitive: { kind: 'sphere', radius: 10 } },
        {
          name: 'Right',
          primitive: { kind: 'sphere', radius: 10 },
          at: { x: 5, y: 0, z: 0 }
        }
      ],
      'union'
    );
    const derived = await adapter.syncDocument(document);
    const warnings = derived.warnings.join('\n');
    expect(warnings).not.toMatch(/reverse use of edge/);
    expect(warnings).not.toMatch(/assembly failed/);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId]!;
    const ball = (4 / 3) * Math.PI * 1000;
    const lens = (Math.PI * 45 * 15 ** 2) / 12;
    expect(body.volume).toBeCloseTo(2 * ball - lens, 2);
    expect(body.exportableStep).toBe(true);
    // One closed body spanning both balls: x from -10 to 15, y and z +/-10.
    expect(
      isClosedConsistentlyOrientedMesh(
        inspectTriangleMeshClosure(body.mesh.vertices, body.mesh.indices)
      )
    ).toBe(true);
    const { min, max } = body.bbox;
    expect(
      [min.x, min.y, min.z, max.x, max.y, max.z].map((v) => +v.toFixed(5))
    ).toEqual([-10, -10, -10, 15, 10, 10]);
    expect(
      body.topology!.faces.every(
        (face) => face.geometry?.surfaceType === 'sphere'
      )
    ).toBe(true);
  }, 120_000);

  it('cuts the ball from the top face exactly, with no internal assertion', async () => {
    // The evolution cut throws `algo: assembly failed: copied face Id(49)
    // does not contain exactly one reverse use of edge Id(276)` — an
    // internal assertion that must never reach a warning. The plain cut
    // refused it by the exact-only policy up to Remus 2026.1.145; since
    // 2026.1.146 (esaueng/remus#1813, a sphere's equator in a box face) it
    // builds the exact body: the box less the half ball below its top.
    const { document, bodyId } = operandDocument(
      'Box with a corner ball',
      [
        {
          name: 'Box',
          primitive: { kind: 'box', width: 20, height: 20, depth: 20 }
        },
        {
          name: 'Sphere',
          primitive: { kind: 'sphere', radius: 8 },
          at: { x: 10, y: 10, z: 20 }
        }
      ],
      'subtract'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId]!;
    expect(body.faceCount).toBe(7);
    expect(
      body.topology!.faces.filter(
        (face) => face.geometry?.surfaceType === 'sphere'
      )
    ).toHaveLength(1);
    expect(body.volume).toBeCloseTo(8000 - (2 / 3) * Math.PI * 512, 6);
  }, 120_000);

  it('ships the merged topology on a stepped cylinder union', async () => {
    // This case once pinned six faces as "the plain fuse" topology against
    // the evolution fuse's five. The six were not a different body but a
    // defective one: `fuseAll` joined the two cylinders cap to cap without
    // a boolean, keeping the base's full top disc and the post's bottom
    // disc as an internal wall (QA 2026-11-14 finding #1). The union gate
    // now refolds that result with the pairwise fuse, so the shipped body
    // is the merged one: base bottom, base wall, the top annulus, the post
    // wall and the post top. See `test/touching-cylinder-union.test.ts`.
    const { document, bodyId } = operandDocument(
      'Stepped shaft',
      [
        {
          name: 'Base',
          primitive: { kind: 'cylinder', radius: 20, height: 5 }
        },
        {
          name: 'Post',
          primitive: { kind: 'cylinder', radius: 5, height: 20 },
          at: { x: 0, y: 0, z: 5 }
        }
      ],
      'union'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId];
    expect(body, 'the union body').toBeDefined();
    expect(body!.faceCount).toBe(5);
    expect(body!.volume).toBeCloseTo(7853.981634, 4);
    const planes = body!
      .topology!.faces.filter((face) => face.geometry?.surfaceType === 'plane')
      .map((face) => face.geometry!.area)
      .sort((left, right) => left - right);
    // Post top π·5², base top annulus π·(20² − 5²), base bottom π·20².
    expect(planes).toHaveLength(3);
    expect(planes[0]).toBeCloseTo(25 * Math.PI, 6);
    expect(planes[1]).toBeCloseTo(375 * Math.PI, 6);
    expect(planes[2]).toBeCloseTo(400 * Math.PI, 6);
  }, 120_000);

  it('keeps the plain intersect value where the evolution intersect moves it', async () => {
    // Plain: 523.545492 mm^3 (523.553418 since Remus 2026.1.69, nearer the
    // closed-form octant 500π/3 ≈ 523.5988). Evolution: 523.528813 mm^3 — a silent
    // geometric change on a path advertised as changing provenance only.
    //
    // Since Remus 2026.1.125 the measured volume is 523.592254 mm^3 for both
    // entry points. The body did not change: the kernel's deflection-free
    // `massProperties` integral was already 523.5922535 for the plain and
    // the evolution result on 2026.1.124. Only `volume(solid, 0.08)` moved,
    // from a polyline-biased mesh reading (523.553418 plain, 523.539600
    // evolution) to that integral.
    //
    // Since Remus 2026.1.210 (esaueng/remus#2308) the sphere octant's
    // meridian-trimmed face is read on its exact trim, and the volume is the
    // closed-form octant 500π/3 (523.59877559 against 523.59877560), so the
    // case pins the closed form.
    const { document, bodyId } = operandDocument(
      'Ball corner',
      [
        { name: 'Sphere', primitive: { kind: 'sphere', radius: 10 } },
        {
          name: 'Box',
          primitive: { kind: 'box', width: 10, height: 10, depth: 10 }
        }
      ],
      'intersect'
    );
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bodyId];
    expect(body, 'the intersection body').toBeDefined();
    expect(body!.faceCount).toBe(4);
    expect(body!.volume).toBeCloseTo((500 * Math.PI) / 3, 6);
  }, 120_000);
});
