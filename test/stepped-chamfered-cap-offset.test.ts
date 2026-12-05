import { afterEach, describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import { createProjectDocument, importStepBody } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody, toUserId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { tryExactLocalChamferCapOffset } from '../packages/kernel-adapter/src/exact-local-chamfer-cap';
import { tryExactChamferedCylinderCapOffset } from '../packages/kernel-adapter/src/exact-chamfered-cylinder';
import { transformMatrix } from '../packages/kernel-adapter/src/exact-math';
import { OffsetFaceRefusal } from '../packages/kernel-adapter/src/exact-offset-face-refusal';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import { validatedFeatureRejection } from '../apps/web/src/lib/featureValidation';
import { GENERIC_REFUSAL } from '../apps/web/src/lib/refusalLanguage';
import {
  steppedArena,
  steppedChamferedCylinderSolid
} from './support/stepped-chamfered-cylinder';
import { chamferedCylinderSolid } from './support/chamfered-cylinder';

const adapters: Awaited<ReturnType<typeof createExactKernelAdapter>>[] = [];
afterEach(() => {
  for (const adapter of adapters.splice(0)) adapter.dispose();
});
const cap = (body: BodyRepresentation) =>
  body.topology!.faces.find(
    (face) => face.geometry?.surfaceType === 'plane' && face.geometry.area < 60
  )!;

describe('local chamfered end offsets on stepped imported bodies', () => {
  it.each([
    { sense: -1, offset: 105, mirrored: false, tilted: false },
    { sense: -1, offset: 105, mirrored: true, tilted: true },
    { sense: 1, offset: 20, mirrored: false, tilted: false },
    { sense: 1, offset: 20, mirrored: true, tilted: true },
    { sense: -1, offset: -10, mirrored: false, tilted: false }
  ])(
    'preserves every shoulder record and verifies exact export (%j)',
    async ({ sense, offset, mirrored, tilted }) => {
      const kernel = new RemusKernel();
      try {
        let source = steppedChamferedCylinderSolid(kernel);
        if (mirrored) source = kernel.mirror(source, 0, 0, 0, 0, 1, 0);
        if (tilted)
          source = kernel.copyAndTransformSolid(
            source,
            transformMatrix({ x: 30, y: -40, z: 50 }, { x: 30, y: 60, z: 15 })
          );
        const io = await loadRemusTranslators();
        const [solid] = kernel.deserializeSolids(
          io.importStep(io.exportStep(kernel.serializeSolid(source)))
        );
        expect(
          [...kernel.getSolidEdges(source)].some((edge) => {
            const span = kernel.getEdgeParamSpan(edge);
            return (
              kernel.getEdgeCurveType(edge) === 'CIRCLE' &&
              Math.abs(Math.abs(span[1]! - span[0]!) - Math.PI) < 1e-6
            );
          })
        ).toBe(true);
        const splitCap = [...kernel.getSolidFaces(source)].find(
          (face) =>
            kernel.getSurfaceType(face) === 'plane' &&
            kernel.faceArea(face, 0.001) < 60 === sense < 0
        )!;
        const splitResult = tryExactLocalChamferCapOffset(
          kernel,
          source,
          splitCap,
          offset
        );
        expect(splitResult).not.toBeNull();
        expect(kernel.validateSolid(splitResult!.solid)).toBe(0);
        const faces = [...kernel.getSolidFaces(solid!)];
        const planes = faces.filter(
          (face) => kernel.getSurfaceType(face) === 'plane'
        );
        const selected = planes.find(
          (face) => kernel.faceArea(face, 0.001) < 60 === sense < 0
        )!;
        const before = kernel.serializeSolid(solid!);
        const arena = steppedArena(kernel, solid!);
        expect(faces).toHaveLength(9);
        expect(arena.faces.filter((face) => face.surface.Nurbs)).toHaveLength(
          1
        );
        // The whole-cylinder specialization declines this fixture. Since
        // Remus 2026.1.146 (esaueng/remus#1808) the native move carries the
        // chamfer with the cap both ways, as the local construction below
        // does: the cap plane moves by the offset, the chamfer's cone moves
        // with it, and every other cone stays where it was.
        expect(
          tryExactChamferedCylinderCapOffset(kernel, solid!, selected, offset)
        ).toBeNull();
        const native = kernel.moveFaces(
          solid!,
          Uint32Array.of(selected),
          offset
        );
        expect(kernel.validateSolid(native)).toBe(0);
        expect(kernel.getSolidFaces(native).length).toBe(9);
        const cones = (shape: number) =>
          [...kernel.getSolidFaces(shape)]
            .filter((face) => kernel.getSurfaceType(face) === 'cone')
            .map(
              (face) =>
                JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
                  apex: number[];
                }
            );
        const capNormal = [...kernel.getFaceNormal(selected)];
        const sourceCones = cones(solid!);
        const nativeCones = cones(native);
        expect(nativeCones).toHaveLength(sourceCones.length);
        const carried = nativeCones.flatMap((cone, i) =>
          JSON.stringify(cone) === JSON.stringify(sourceCones[i]) ? [] : [i]
        );
        expect(carried).toHaveLength(1);
        const [carriedFrom, carriedTo] = [
          sourceCones[carried[0]!]!,
          nativeCones[carried[0]!]!
        ];
        expect({ ...carriedTo, apex: carriedFrom.apex }).toEqual(carriedFrom);
        carriedFrom.apex.forEach((value, i) =>
          expect(carriedTo.apex[i]).toBeCloseTo(
            value + capNormal[i]! * offset,
            7
          )
        );
        const beforeFrame = JSON.parse(
          kernel.getAnalyticSurfaceParams(selected)
        ) as { normal: number[]; d: number };
        const capAlignment = capNormal.reduce(
          (sum, value, i) => sum + value * beforeFrame.normal[i]!,
          0
        );
        const movedPlanes = [...kernel.getSolidFaces(native)]
          .filter((face) => kernel.getSurfaceType(face) === 'plane')
          .map(
            (face) =>
              JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
                normal: number[];
                d: number;
              }
          );
        expect(
          movedPlanes.some(
            (plane) =>
              plane.normal.every(
                (value, i) => Math.abs(value - beforeFrame.normal[i]!) < 1e-7
              ) &&
              Math.abs(plane.d - beforeFrame.d - offset * capAlignment) < 1e-7
          )
        ).toBe(true);
        const quality: unknown = kernel.meshQuality(native, 0.01);
        if (typeof quality !== 'string') {
          throw new Error('Mesh quality did not return its JSON payload.');
        }
        const report: unknown = JSON.parse(quality);
        expect(report).toMatchObject({ isWatertight: true });
        expect(kernel.serializeSolid(solid!)).toEqual(before);
        const result = tryExactLocalChamferCapOffset(
          kernel,
          solid!,
          selected,
          offset
        );
        expect(result).not.toBeNull();
        expect(kernel.validateSolid(result!.solid)).toBe(0);
        expect(result!.relation.faceMap.size).toBe(9);
        const edited = steppedArena(kernel, result!.solid);
        const changed = arena.faces.flatMap((face, i) =>
          JSON.stringify(face) === JSON.stringify(edited.faces[i]) ? [] : [i]
        );
        expect(changed).toHaveLength(2);
        expect(
          changed.map((i) => Object.keys(arena.faces[i]!.surface)[0]).sort()
        ).toEqual(['Cone', 'Plane']);
        // Stronger than a volume check: every rational control point, weight,
        // knot, torus, fixed rim and opposite end stays byte-identical.
        for (let i = 0; i < arena.faces.length; i++)
          if (!changed.includes(i))
            expect(edited.faces[i]).toEqual(arena.faces[i]);
        expect(edited.boundary_authority).toEqual(arena.boundary_authority);
        expect(edited.wires).toEqual(arena.wires);
        const moved = result!.relation.faceMap.get(selected)!;
        const normal = [...kernel.getFaceNormal(selected)];
        const oldPlane = JSON.parse(
          kernel.getAnalyticSurfaceParams(selected)
        ) as { d: number; normal: number[] };
        const newPlane = JSON.parse(
          kernel.getAnalyticSurfaceParams(moved)
        ) as typeof oldPlane;
        const alignment = normal.reduce(
          (s, n, i) => s + n * oldPlane.normal[i]!,
          0
        );
        expect(newPlane.d - oldPlane.d).toBeCloseTo(offset * alignment, 7);
        const coneIndex = changed.find((i) => arena.faces[i]!.surface.Cone)!;
        const oldCone = arena.faces[coneIndex]!.surface.Cone as {
          apex: number[];
        };
        const newCone = edited.faces[coneIndex]!.surface.Cone as typeof oldCone;
        expect({ ...newCone, apex: oldCone.apex }).toEqual(oldCone);
        oldCone.apex.forEach((value, i) =>
          expect(newCone.apex[i]).toBeCloseTo(value + normal[i]! * offset, 7)
        );
        const localEdges = new Set(
          changed.flatMap((i) =>
            arena.wires[arena.faces[i]!.outer_wire]!.edges.map((e) => e.edge)
          )
        );
        const localVertices = new Set(
          [...localEdges].flatMap((i) => [
            arena.edges[i]!.start,
            arena.edges[i]!.end
          ])
        );
        arena.vertices.forEach((vertex, i) => {
          if (!localVertices.has(i)) expect(edited.vertices[i]).toEqual(vertex);
          else
            vertex.point.forEach((value, axis) =>
              expect(edited.vertices[i]!.point[axis]).toBeCloseTo(
                value + normal[axis]! * offset,
                7
              )
            );
        });
        arena.edges.forEach((edge, i) => {
          const next = edited.edges[i]!;
          if (!localEdges.has(i)) expect(next).toEqual(edge);
          else if (edge.curve !== 'Line' && next.curve !== 'Line') {
            expect({
              ...next.curve.Circle,
              center: edge.curve.Circle.center
            }).toEqual(edge.curve.Circle);
            edge.curve.Circle.center.forEach((value, axis) =>
              expect(
                next.curve !== 'Line' && next.curve.Circle.center[axis]
              ).toBeCloseTo(value + normal[axis]! * offset, 7)
            );
          }
        });
        // Integrate the exact changed cylindrical section. Whole-body volume
        // uses sampled trim outlines on this family, so it is not an exact
        // oracle; the unchanged shoulder and rigid chamfer cancel above.
        const radius = sense < 0 ? 6 : 10;
        const wallIndex = arena.faces.findIndex(
          (f) =>
            Math.abs(
              ((f.surface.Cylinder as { radius?: number } | undefined)
                ?.radius ?? 0) - radius
            ) < 1e-7
        );
        const wallSpan = (shape: typeof arena) => {
          const positions = shape.wires[
            shape.faces[wallIndex]!.outer_wire
          ]!.edges.flatMap(({ edge }) => {
            const curve = shape.edges[edge]!.curve;
            return curve === 'Line'
              ? []
              : [
                  curve.Circle.center.reduce(
                    (sum, value, axis) => sum + value * normal[axis]!,
                    0
                  )
                ];
          });
          return Math.max(...positions) - Math.min(...positions);
        };
        expect(
          Math.PI * radius ** 2 * (wallSpan(edited) - wallSpan(arena))
        ).toBeCloseTo(Math.PI * radius ** 2 * offset, 7);
        expect(kernel.serializeSolid(solid!)).toEqual(before);
        const [reimported] = kernel.deserializeSolids(
          io.importStep(io.exportStep(kernel.serializeSolid(result!.solid)))
        );
        expect(kernel.validateSolid(reimported!)).toBe(0);
        expect(kernel.getSolidFaces(reimported!).length).toBe(9);
      } finally {
        kernel.free();
      }
    }
  );

  it('retains face names through a second edit and fresh JSON replay', async () => {
    const kernel = new RemusKernel();
    const io = await loadRemusTranslators();
    const stepText = new TextDecoder().decode(
      io.exportStep(
        kernel.serializeSolid(steppedChamferedCylinderSolid(kernel))
      )
    );
    kernel.free();
    const imported = importStepBody(
      createProjectDocument('Stepped rod', toUserId('user_test')),
      {
        name: 'Stepped rod',
        sourceName: 'stepped-rod.step',
        artifactId: 'artifact_stepped',
        stepText
      }
    );
    const adapter = await createExactKernelAdapter();
    adapters.push(adapter);
    const derived = await adapter.syncDocument(imported.document);
    expect(derived.warnings).toEqual([]);
    const document = { ...imported.document, derived };
    const before = derived.bodyRepresentations[imported.bodyId]!;
    const picked = cap(before);
    const manager = new CommandManager(document);
    for (const offset of [20, 5]) {
      const face = cap(
        requireExactBody(manager.document.derived.bodyRepresentations[imported.bodyId]!)
      );
      manager.execute(
        planFaceOffset({
          document: manager.document,
          bodyId: imported.bodyId,
          face,
          faceHash: face.hash,
          offset
        })!.command
      );
      const next = await adapter.syncDocument(manager.document);
      expect(next.warnings).toEqual([]);
      expect(
        cap(next.bodyRepresentations[imported.bodyId]!).reference?.lineageName
      ).toBe(picked.reference?.lineageName);
      manager.commitDerivedState(next);
    }
    const fresh = await createExactKernelAdapter();
    adapters.push(fresh);
    const replayed = await fresh.syncDocument(
      JSON.parse(JSON.stringify(manager.document)) as ProjectDocument
    );
    expect(replayed.warnings).toEqual([]);
    const after = replayed.bodyRepresentations[imported.bodyId]!;
    expect(after.faceCount).toBe(9);
    expect(cap(after).geometry!.center.z).toBeCloseTo(-25, 7);
    expect(
      after
        .topology!.faces.filter((f) => f.geometry?.surfaceType === 'bspline')
        .map((f) => f.geometry)
    ).toEqual(
      before
        .topology!.faces.filter((f) => f.geometry?.surfaceType === 'bspline')
        .map((f) => f.geometry)
    );
  });

  it('reports a cap move that consumes the wall as a typed refusal and keeps the body', async () => {
    const kernel = new RemusKernel();
    const io = await loadRemusTranslators();
    const stepText = new TextDecoder().decode(
      io.exportStep(
        kernel.serializeSolid(steppedChamferedCylinderSolid(kernel))
      )
    );
    kernel.free();
    const imported = importStepBody(
      createProjectDocument('Stepped rod', toUserId('user_test')),
      {
        name: 'Stepped rod',
        sourceName: 'stepped-rod.step',
        artifactId: 'artifact_stepped',
        stepText
      }
    );
    const adapter = await createExactKernelAdapter();
    adapters.push(adapter);
    const derived = await adapter.syncDocument(imported.document);
    expect(derived.warnings).toEqual([]);
    const before = derived.bodyRepresentations[imported.bodyId]!;
    const face = cap(before);
    const manager = new CommandManager({ ...imported.document, derived });
    manager.execute(
      planFaceOffset({
        document: manager.document,
        bodyId: imported.bodyId,
        face,
        faceHash: face.hash,
        offset: -43
      })!.command
    );
    const refused = await adapter.syncDocument(manager.document);
    const warning = refused.featureWarnings?.find(
      (w) => w.kind === 'build-failed' || w.kind === 'refusal'
    );
    expect(warning?.kernelRefusal).toMatchObject({
      family: 'direct-edit',
      operation: 'offset-face',
      category: 'invalid_topology',
      code: 'offset_face_collapses_chamfered_cylinder_wall'
    });
    expect(warning!.kernelRefusal!.limit).toBeLessThan(-42);
    expect(warning!.kernelRefusal!.limit).toBeGreaterThan(-43);
    const rejection = validatedFeatureRejection({
      featureName: warning!.featureName,
      featureId: warning!.featureId,
      bodyPresent: refused.bodyRepresentations[imported.bodyId] !== undefined,
      warnings: refused.warnings,
      featureWarnings: refused.featureWarnings,
      documentMoved: false
    });
    expect(rejection?.message).toBe(
      'That distance would leave no cylindrical wall before the shoulder.'
    );
    expect(rejection?.message).not.toBe(GENERIC_REFUSAL);
    // The refused edit keeps the last exact body.
    const kept = refused.bodyRepresentations[imported.bodyId]!;
    expect(kept.faceCount).toBe(before.faceCount);
    expect(kept.volume).toBe(before.volume);
    expect(cap(kept).geometry!.center).toEqual(face.geometry!.center);
  });

  it('refuses wall collapse and non-cap selections without mutating the source', () => {
    const kernel = new RemusKernel();
    try {
      const solid = steppedChamferedCylinderSolid(kernel);
      const face = [...kernel.getSolidFaces(solid)].find(
        (f) =>
          kernel.getSurfaceType(f) === 'plane' &&
          kernel.getFaceNormal(f)[2]! < -0.99
      )!;
      const source = kernel.serializeSolid(solid);
      // The wall before the shoulder runs between its two rims; the cap can
      // move in by that length and no further. Read independently of the
      // adapter from the r = 6 cylinder's rim circles.
      const arena = steppedArena(kernel, solid);
      const wallIndex = arena.faces.findIndex(
        (f) =>
          Math.abs(
            ((f.surface.Cylinder as { radius?: number } | undefined)?.radius ??
              0) - 6
          ) < 1e-7
      );
      const rimHeights = arena.wires[
        arena.faces[wallIndex]!.outer_wire
      ]!.edges.flatMap(({ edge }) => {
        const curve = arena.edges[edge]!.curve;
        return curve === 'Line' ? [] : [curve.Circle.center[2]];
      });
      const wallLength = Math.max(...rimHeights) - Math.min(...rimHeights);
      expect(wallLength).toBeGreaterThan(42);
      expect(wallLength).toBeLessThan(43);
      for (const offset of [-100, -43]) {
        let thrown: unknown;
        try {
          tryExactLocalChamferCapOffset(kernel, solid, face, offset);
        } catch (error) {
          thrown = error;
        }
        // A typed refusal, not a bare Error: the ledgers record it as
        // `typed-refusal`, analytics buckets it, and the chip offers the
        // value just inside the limit.
        expect(thrown).toBeInstanceOf(OffsetFaceRefusal);
        expect(thrown).toMatchObject({
          message:
            'That distance would leave no cylindrical wall before the shoulder.',
          family: 'direct-edit',
          category: 'invalid_topology',
          kernelCode: 'offset_face_collapses_chamfered_cylinder_wall',
          operation: 'offset-face'
        });
        expect((thrown as OffsetFaceRefusal).limit).toBeCloseTo(-wallLength, 7);
      }
      // A positive wall length alone cannot prove clearance to a rounded
      // shoulder. A move beyond its conservative support bound declines.
      expect(
        tryExactLocalChamferCapOffset(kernel, solid, face, -42)
      ).toBeNull();
      const wall = [...kernel.getSolidFaces(solid)].find(
        (f) => kernel.getSurfaceType(f) === 'cylinder'
      )!;
      expect(tryExactLocalChamferCapOffset(kernel, solid, wall, 10)).toBeNull();
      expect(kernel.serializeSolid(solid)).toEqual(source);
      const tube = kernel.cut(
        chamferedCylinderSolid(kernel),
        kernel.makeCylinder(1, 240)
      );
      const tubeCap = [...kernel.getSolidFaces(tube)].find(
        (f) => kernel.getSurfaceType(f) === 'plane'
      )!;
      const tubeBefore = kernel.serializeSolid(tube);
      expect(
        tryExactLocalChamferCapOffset(kernel, tube, tubeCap, 10)
      ).toBeNull();
      expect(kernel.serializeSolid(tube)).toEqual(tubeBefore);
    } finally {
      kernel.free();
    }
  });
});
