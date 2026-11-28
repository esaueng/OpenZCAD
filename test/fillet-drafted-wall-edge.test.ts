import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  draftBody,
  filletEdges,
  listFeaturesInOrder,
  shellBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

/**
 * Issue #2116: an 84 x 56 x 30 box with its Y-min and X-max walls drafted 8°
 * about the base refused every fillet on the edge those two walls share,
 * although the same edge took a chamfer and the undrafted box took the
 * fillet.
 *
 * The kernel builds that fillet: an exact cylinder along the slanted edge,
 * tangent to both walls, ending on the floor and the top in two elliptical
 * arcs. The adapter then refused it. Remus boxes a cylinder face with
 * oblique ends past the face (0.028 mm below the floor at R0.5), which trips
 * the fillet's "stays inside the body's box" guard, and the certificate that
 * guard falls back on meshed the face with `tessellateFace`, which meshes
 * the untrimmed surface: 300 mm past a 30 mm band. The certificate now
 * proves a plane, cylinder or cone by its boundary instead
 * (`fillet-envelope.ts`).
 *
 * Each result is checked against the exact answer. The round removes a prism
 * along the edge whose section is the corner between the walls less the
 * circular sector: r² (tan(φ/2) − φ/2), with φ the angle between the walls'
 * outward normals, times the edge's length (the floor and the top are
 * parallel, so the oblique ends cancel).
 */

const user = toUserId('user_fillet_drafted_wall_edge');
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

/** Volume a radius-`radius` round removes from the shared edge at `angle`°. */
function roundVolume(angle: number, radius: number): number {
  const lean = (angle * Math.PI) / 180;
  // Outward normals (0, −cos, −sin) and (cos, 0, −sin) of the two walls.
  const between = Math.acos(Math.sin(lean) ** 2);
  const reach = 30 * Math.tan(lean);
  return (
    radius ** 2 *
    (Math.tan(between / 2) - between / 2) *
    Math.hypot(reach, reach, 30)
  );
}

function featureWarning(
  document: ProjectDocument,
  derived: DerivedState,
  name: string
) {
  const feature = listFeaturesInOrder(document).find(
    (candidate) => candidate.name === name
  )!;
  return (derived.featureWarnings ?? []).find(
    (warning) => warning.featureId === feature.featureId
  );
}

describe('#2116 fillet on the edge two drafted walls share', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  /** Box, the two walls drafted `angle`° about the base, optionally shelled. */
  async function drafted(angle: number, shellWall?: number) {
    let document = addPrimitiveFeature(createProjectDocument('Tub', user), {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 84, height: 56, depth: 30 }
    });
    let derived = await adapter.syncDocument(document);
    let body = derived.bodyRepresentations[last(document)]!;
    if (angle !== 0) {
      const walls = body.topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          ((face.geometry.normal?.y ?? 0) < -0.999 ||
            (face.geometry.normal?.x ?? 0) > 0.999)
      );
      expect(walls).toHaveLength(2);
      document = draftBody(document, {
        name: 'Draft',
        targetBodyId: last(document),
        faceHashes: walls.map((face) => face.hash),
        ...(walls.every((face) => face.reference)
          ? { faceReferences: walls.map((face) => face.reference!) }
          : {}),
        pullDirection: { x: 0, y: 0, z: 1 },
        neutralPoint: { x: 0, y: 0, z: 0 },
        angleDeg: angle
      }).document;
      derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      body = derived.bodyRepresentations[last(document)]!;
    }
    if (shellWall !== undefined) {
      const top = body.topology!.faces.find(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          (face.geometry.normal?.z ?? 0) > 0.999
      )!;
      document = shellBody(document, {
        name: 'Shell',
        targetBodyId: last(document),
        openingFaceHashes: [top.hash],
        ...(top.reference ? { openingFaceReferences: [top.reference] } : {}),
        thickness: shellWall
      }).document;
      derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      body = derived.bodyRepresentations[last(document)]!;
    }
    return { document, body };
  }

  /** The outer edge from (84, 0, 0) to the top, shared by the two walls. */
  function sharedEdge(body: BodyRepresentation, angle: number) {
    const reach = 30 * Math.tan((angle * Math.PI) / 180);
    const ends = [
      [84, 0, 0],
      [84 + reach, -reach, 30]
    ];
    const edges = body.topology!.edges.filter((edge) => {
      const points = edge.points;
      const first = [points[0]!, points[1]!, points[2]!];
      const final = points.slice(-3);
      const joins = (a: number[], b: number[]) =>
        a.every((value, index) => Math.abs(value - b[index]!) < 1e-6);
      return (
        (joins(first, ends[0]!) && joins(final, ends[1]!)) ||
        (joins(first, ends[1]!) && joins(final, ends[0]!))
      );
    });
    expect(edges).toHaveLength(1);
    return edges[0]!;
  }

  async function filleted(angle: number, radius: number, shellWall?: number) {
    const before = await drafted(angle, shellWall);
    const edge = sharedEdge(before.body, angle);
    const document = filletEdges(before.document, {
      name: 'Fillet',
      targetBodyId: last(before.document),
      edgeHashes: [edge.hash],
      ...(edge.reference ? { edgeReferences: [edge.reference] } : {}),
      size: radius
    }).document;
    const derived = await adapter.syncDocument(document);
    return { before, document, derived };
  }

  /** One closed, valid solid of `volume` after a STEP export and re-import. */
  async function expectStepRoundTrip(
    document: ProjectDocument,
    volume: number,
    radius: number
  ) {
    const step = await adapter.exportStep(document, [last(document)]);
    const io = await loadRemusTranslators();
    const kernel = new RemusKernel();
    try {
      const solids = kernel.deserializeSolids(
        io.importStep(
          typeof step === 'string' ? new TextEncoder().encode(step) : step
        )
      );
      expect(solids).toHaveLength(1);
      expect(kernel.validateSolid(solids[0]!)).toBe(0);
      expect(kernel.getSolidShells(solids[0]!)).toHaveLength(1);
      expect(Math.abs(kernel.volume(solids[0]!, 0.0005) - volume)).toBeLessThan(
        volume * 1e-7
      );
      // The round survives the exchange as an exact cylinder of the radius.
      const bands = [...kernel.getSolidFaces(solids[0]!)]
        .filter((face) => kernel.getSurfaceType(face) === 'cylinder')
        .map(
          (face) =>
            (
              JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
                radius: number;
              }
            ).radius
        );
      expect(bands).toHaveLength(1);
      expect(bands[0]).toBeCloseTo(radius, 9);
    } finally {
      kernel.free();
    }
  }

  it.each([
    [8, 0.5],
    [8, 2],
    [5, 0.5],
    // The undrafted control the issue compares against.
    [0, 0.5]
  ])(
    'rounds the shared edge of walls drafted %s° at R%s',
    async (angle, radius) => {
      const { before, document, derived } = await filleted(angle, radius);
      expect(featureWarning(document, derived, 'Fillet')).toBeUndefined();
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[last(document)]!;
      const volume = before.body.volume - roundVolume(angle, radius);
      expect(body.volume).toBeCloseTo(volume, 6);
      // One new face, a cylinder of the radius, tangent to both walls.
      const bands = body.topology!.faces.filter(
        (face) => face.geometry?.surfaceType === 'cylinder'
      );
      expect(bands).toHaveLength(1);
      expect(body.topology!.faces).toHaveLength(7);
      // The round stays between the floor and the top.
      expect(body.bbox.min.z).toBeCloseTo(0, 6);
      expect(body.bbox.max.z).toBeCloseTo(30, 6);
      await expectStepRoundTrip(document, volume, radius);
    },
    300_000
  );

  it.each([
    [8, 0.5],
    [5, 0.5]
  ])(
    'rounds it on the %s° tub shelled open through the top at 2.5 mm',
    async (angle, radius) => {
      const { before, document, derived } = await filleted(angle, radius, 2.5);
      expect(featureWarning(document, derived, 'Fillet')).toBeUndefined();
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[last(document)]!;
      // The outer edge still runs floor to rim, so the same prism comes off.
      // The kernel measures this body on its mesh (the reading moves with
      // the deflection: 1.5708 removed at 0.01, 1.5685 at 0.0001, against an
      // exact 1.5684), so it is held to a hundredth of a cubic millimetre.
      const volume = before.body.volume - roundVolume(angle, radius);
      expect(Math.abs(body.volume - volume)).toBeLessThan(0.01);
      expect(
        body.topology!.faces.filter(
          (face) => face.geometry?.surfaceType === 'cylinder'
        )
      ).toHaveLength(1);
      await expectStepRoundTrip(document, volume, radius);
    },
    300_000
  );
});
