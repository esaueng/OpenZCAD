/**
 * The adapter wiring of the detached-support guard.
 *
 * The pinned kernel re-solves the rounds where a moved face meets a filleted
 * boss (esaueng/remus#2039, #2042), so no real move reaches the guard any
 * more. This file puts the earlier kernel's answer back behind the adapter:
 * the face move returns the whole body translated with the face, boss and
 * all. The Offset Face feature must refuse it with the typed code, through
 * both the drag preview and the commit rebuild, and leave the boss where the
 * last good body had it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  directEditBody,
  filletEdges
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type FaceTopology,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';

import { RemusKernelAdapter } from './exact';
import type * as FaceDistance from './exact-face-distance';

/** Whether the face move should hand back a rigidly carried body. */
const carry = vi.hoisted(() => ({ on: false }));

vi.mock('./exact-face-distance', async (importOriginal) => {
  const actual = await importOriginal<typeof FaceDistance>();
  return {
    ...actual,
    journaledMove: (...args: Parameters<typeof actual.journaledMove>) => {
      if (!carry.on) return actual.journaledMove(...args);
      const [kernel, solid, , distance] = args;
      // The front face's outward normal is −y: the earlier kernel's result
      // was the whole body moved that far along it.
      const carried = kernel.copySolid(solid);
      kernel.transformSolid(
        carried,
        Float64Array.of(1, 0, 0, 0, 0, 1, 0, -distance, 0, 0, 1, 0, 0, 0, 0, 1)
      );
      return { solid: carried, relation: null };
    }
  };
});

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The r6 boss wall's axis foot, read from the face's exact witness. */
function bossAxisFoot(body: GeometryBodyRepresentation): number[] {
  const feet = body
    .topology!.faces.map((face) => face.reference?.witness.analytic)
    .flatMap((analytic) =>
      analytic?.kind === 'cylinder' && analytic.radius === 6_000_000
        ? [analytic.axisFoot.map((v) => v / 1e6)]
        : []
    );
  expect(feet.length, 'the boss wall').toBeGreaterThan(0);
  return feet[0]!;
}

describe('offset face guard in the adapter', { timeout: 180_000 }, () => {
  let adapter: RemusKernelAdapter;
  let document: ProjectDocument;
  let bodyId: BodyId;
  let front: FaceTopology;

  beforeAll(async () => {
    adapter = new RemusKernelAdapter();
    let doc = addPrimitiveFeature(
      createProjectDocument('Carried boss', toUserId('user_carried_boss')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      }
    );
    const box = doc.bodyOrder.at(-1)!;
    doc = addPrimitiveFeature(doc, {
      name: 'Cylinder',
      primitiveKind: 'cylinder',
      dimensions: { radius: 6, height: 28 }
    });
    const cylinder = doc.bodyOrder.at(-1)!;
    const fused = booleanBodies(doc, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [cylinder, box]
    });
    // The boss's vertical seam with the box's front face, rounded r1.
    const seam = (
      await adapter.syncDocument(fused.document)
    ).bodyRepresentations[fused.bodyId]!.topology!.edges.filter((edge) => {
      const p = edge.points;
      const n = p.length;
      // From (6, 0, 0) to (6, 0, 24), either way: not a closed arc there.
      return (
        [
          [p[0]!, p[1]!],
          [p[n - 3]!, p[n - 2]!]
        ].every(([x, y]) => near(x!, 6) && near(y!, 0)) &&
        near(Math.abs(p[n - 1]! - p[2]!), 24)
      );
    });
    expect(seam).toHaveLength(1);
    const rounded = filletEdges(fused.document, {
      name: 'Fillet',
      targetBodyId: fused.bodyId,
      size: 1,
      edgeHashes: seam.map((edge) => edge.hash),
      edgeReferences: seam.map((edge) => edge.reference!)
    });
    document = rounded.document;
    bodyId = rounded.bodyId;
    const derived = await adapter.syncDocument(document);
    // The fixture must really carry the r1 round: a failed fillet passes the
    // unrounded union through, and the guard would then be tested on that.
    expect(derived.featureWarnings ?? []).toEqual([]);
    const body = derived.bodyRepresentations[bodyId]!;
    expect(
      body.topology!.faces.some((face) => {
        const analytic = face.reference?.witness.analytic;
        return analytic?.kind === 'cylinder' && analytic.radius === 1_000_000;
      }),
      'the r1 seam round'
    ).toBe(true);
    expect(bossAxisFoot(body)).toEqual([0, 0, 0]);
    front = body
      .topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          face.geometry.normal!.y < -0.999 &&
          near(face.geometry.center.y, 0)
      )
      .sort((a, b) => b.geometry!.area - a.geometry!.area)[0]!;
    expect(front).toBeDefined();
  });

  afterAll(() => {
    carry.on = false;
    adapter.dispose();
  });

  it('refuses a move that carried the boss, typed', async () => {
    const candidate = directEditBody(document, {
      name: 'Offset Face',
      targetBodyId: bodyId,
      operation: {
        kind: 'offset-face',
        faceHash: front.hash,
        ...(front.reference ? { faceReference: front.reference } : {}),
        sourceSurfaceType: 'plane',
        sourceArea: front.geometry!.area,
        sourceCenter: front.geometry!.center,
        sourceNormal: front.geometry!.normal!,
        offset: 5,
        ambiguousRim: 'refuse'
      }
    }).document;
    carry.on = true;
    try {
      const built = [
        await adapter.previewGeometry(candidate, { deferTopology: true }),
        await adapter.syncDocument(candidate)
      ];
      for (const result of built) {
        const refusal = (result.featureWarnings ?? []).find(
          (warning) => warning.featureName === 'Offset Face'
        );
        expect(refusal?.kind).toBe('build-failed');
        expect(refusal?.kernelRefusal).toMatchObject({
          family: 'direct-edit',
          category: 'unsupported',
          code: 'offset_face_carried_detached_support'
        });
      }
      // Nothing carried was committed: the body keeps its boss on its axis.
      expect(bossAxisFoot(built[1]!.bodyRepresentations[bodyId]!)).toEqual([
        0, 0, 0
      ]);
    } finally {
      carry.on = false;
    }
  });
});
