import { beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  getLatestBodyId,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  exceedsTolerance,
  tighterMeshDeflection,
  worstMeshCheck
} from '../apps/web/src/lib/meshTolerance';

/**
 * What a mesh export's tolerances buy, measured rather than trusted
 * (ZC-200). An R10 cylinder is the closed-form case: every point the export
 * writes on the side wall must lie within the chord tolerance of radius 10,
 * a tighter tolerance must add triangles, and the measured deviation the
 * dialog reports must stay inside the tolerance it was asked for.
 */

const RADIUS = 10;

/** Binary STL facets: count, and the largest gap below radius 10. */
function readBinaryStl(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const facets = view.getUint32(80, true);
  expect(bytes.byteLength).toBe(84 + facets * 50);
  let maxGap = 0;
  for (let facet = 0; facet < facets; facet += 1) {
    const base = 84 + facet * 50 + 12;
    const corners = [0, 1, 2].map((k) => [
      view.getFloat32(base + k * 12, true),
      view.getFloat32(base + k * 12 + 4, true),
      view.getFloat32(base + k * 12 + 8, true)
    ]);
    // Side-wall facets only (the caps are planar and exact). A wall facet
    // spans the height: its corners sit on both rims, never all on one.
    const zs = corners.map(([, , z]) => z!);
    if (Math.max(...zs) - Math.min(...zs) > 1e-4) {
      for (const [a, b] of [
        [0, 1],
        [1, 2],
        [2, 0]
      ] as const) {
        const mx = (corners[a]![0]! + corners[b]![0]!) / 2;
        const my = (corners[a]![1]! + corners[b]![1]!) / 2;
        maxGap = Math.max(maxGap, RADIUS - Math.hypot(mx, my));
      }
    }
  }
  return { facets, maxGap };
}

describe('mesh export tolerance on an R10 cylinder', () => {
  let adapter: ExactKernelAdapter;
  let document: ProjectDocument;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    const base = addPrimitiveFeature(
      createProjectDocument('Cylinder', toUserId('user_tolerance')),
      {
        name: 'Cylinder',
        primitiveKind: 'cylinder',
        dimensions: { radius: RADIUS, height: 20 }
      }
    );
    document = { ...base, derived: await adapter.syncDocument(base) };
  });

  const bodyIds = () => [...document.derived.exportableBodyIds];

  it('measures a deviation within each chord tolerance, and more triangles at the finer one', async () => {
    const coarse = await adapter.meshQuality(document, bodyIds(), 0.1);
    const fine = await adapter.meshQuality(document, bodyIds(), 0.01);
    expect(coarse.watertight).toBe(true);
    expect(fine.watertight).toBe(true);
    expect(coarse.maxDeviation).toBeGreaterThan(0);
    expect(coarse.maxDeviation).toBeLessThanOrEqual(0.1);
    expect(fine.maxDeviation).toBeLessThanOrEqual(0.01);
    expect(fine.maxDeviation).toBeLessThan(coarse.maxDeviation);
    expect(fine.triangleCount).toBeGreaterThan(coarse.triangleCount);
    expect(coarse.sampled).toBe(false);
  });

  it('writes the file the check measured: same triangle count, side wall within tolerance', async () => {
    for (const deflection of [0.1, 0.01]) {
      const report = await adapter.meshQuality(document, bodyIds(), deflection);
      const stl = readBinaryStl(
        await adapter.exportMesh(document, bodyIds(), {
          format: 'stl-binary',
          deflection
        })
      );
      expect(stl.facets).toBe(report.triangleCount);
      // Float32 positions: allow their rounding on a 10 mm radius. Above
      // zero proves the wall was found around the axis being measured.
      expect(stl.maxGap).toBeGreaterThan(deflection / 10);
      expect(stl.maxGap).toBeLessThanOrEqual(deflection + 1e-5);
    }
  });

  it('checks in the unit the writer meshes in: an inch export is the inch-checked mesh', async () => {
    for (const units of ['inch', 'cm'] as const) {
      const report = await adapter.meshQuality(document, bodyIds(), 0.01, {
        units
      });
      const bytes = await adapter.exportMesh(document, bodyIds(), {
        format: 'stl-binary',
        deflection: 0.01,
        units
      });
      const facets = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      ).getUint32(80, true);
      expect(facets).toBe(report.triangleCount);
      // Still millimetres: the same 0.01 mm chord, whatever unit it is in.
      expect(report.maxDeviation).toBeGreaterThan(0.001);
      expect(report.maxDeviation).toBeLessThanOrEqual(0.01 + 1e-5);
    }
  });

  it('adds facets for a tighter angle where the chord tolerance alone would not', async () => {
    const angle = (5 * Math.PI) / 180;
    const chordOnly = await adapter.meshQuality(document, bodyIds(), 0.1);
    const angled = await adapter.meshQuality(document, bodyIds(), 0.1, {
      angularTolerance: angle
    });
    expect(angled.triangleCount).toBeGreaterThan(chordOnly.triangleCount);
    expect(angled.maxDeviation).toBeLessThan(chordOnly.maxDeviation);
    // 5° per facet around a full turn is at least 72 wall segments.
    const stl = readBinaryStl(
      await adapter.exportMesh(document, bodyIds(), {
        format: 'stl-binary',
        deflection: 0.1,
        angularTolerance: angle
      })
    );
    expect(stl.facets).toBe(angled.triangleCount);
    expect(stl.facets).toBeGreaterThanOrEqual(72 * 2);
    // Each wall chord spans at most 5°: sagitta R(1 − cos 2.5°).
    expect(stl.maxGap).toBeGreaterThan(0);
    expect(stl.maxGap).toBeLessThanOrEqual(
      RADIUS * (1 - Math.cos(angle / 2)) + 1e-5
    );
  });

  it('keeps the default angle on the writers’ own path, byte for byte', async () => {
    const plain = await adapter.exportMesh(document, bodyIds(), {
      format: '3mf',
      deflection: 0.08
    });
    const explicitDefault = await adapter.exportMesh(document, bodyIds(), {
      format: '3mf',
      deflection: 0.08,
      angularTolerance: 0.35
    });
    expect(explicitDefault).toEqual(plain);
  });

  it('measures planar facets too: float32 corners of a tilted, distant plane miss it', async () => {
    let far = addPrimitiveFeature(
      createProjectDocument('Far plate', toUserId('user_tolerance')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    far = transformBody(far, {
      name: 'Tilt and send far away',
      targetBodyId: far.bodyOrder.at(-1)!,
      rotationDeg: { x: 31, y: 17, z: 23 },
      translation: { x: 250_000, y: -180_000, z: 90_000 }
    }).document;
    far = { ...far, derived: await adapter.syncDocument(far) };
    const report = await adapter.meshQuality(
      far,
      [...far.derived.exportableBodyIds],
      0.08
    );
    // All planes, so no chord error: what remains is float32 rounding at a
    // quarter of a kilometre (an ulp there is 1/64 mm), and it is reported.
    expect(report.maxDeviation).toBeGreaterThan(0);
    expect(report.maxDeviation).toBeLessThan(0.05);
    expect(report.bodies[0]!.sampledTriangles).toBe(12);
    // Written in inches, the float32 corners round on another grid: the
    // check measures that file's corners, not the millimetre ones.
    const inch = await adapter.meshQuality(
      far,
      [...far.derived.exportableBodyIds],
      0.08,
      { units: 'inch' }
    );
    expect(inch.maxDeviation).toBeGreaterThan(0);
    expect(inch.maxDeviation).not.toBe(report.maxDeviation);
  });

  it('refuses an angle that is not a usable tolerance', async () => {
    await expect(
      adapter.exportMesh(document, bodyIds(), {
        format: 'obj',
        deflection: 0.08,
        angularTolerance: 0
      })
    ).rejects.toThrow(/positive/);
    await expect(
      adapter.meshQuality(document, bodyIds(), 0.08, {
        angularTolerance: Math.PI
      })
    ).rejects.toThrow(/90°/);
  });
});

/**
 * #2080: watertight is not within tolerance. The issue's pump housing (a
 * Ø120 flange, a Ø76 hub and a Ø14 radial port) checked watertight at Fine
 * yet measured 0.027 mm against the 0.02 mm allowed. The same shape does
 * here, at Draft to keep the suite quick (0.214 mm of 0.2; Fine measures
 * 0.0269 mm of 0.02): the mesher takes its chord deviation as a target, and
 * on the hub wall the port trims it overshoots. The measurement is right (an
 * analytic distance to the hub cylinder alone already exceeds the limit),
 * and remeshing at the tighter deviation Refine asks for brings the mesh
 * within it.
 */
describe(
  'a watertight mesh over its limit (#2080)',
  { timeout: 120_000 },
  () => {
    const LIMIT = 0.2;
    let adapter: ExactKernelAdapter;
    let document: ProjectDocument;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      const manager = new CommandManager(
        createProjectDocument('Pump housing', toUserId('user_tolerance'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Flange',
          primitiveKind: 'cylinder',
          dimensions: { radius: '60', height: '14' }
        })
      );
      const flange = getLatestBodyId(manager.document)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Hub',
          primitiveKind: 'cylinder',
          dimensions: { radius: '38', height: '30' }
        })
      );
      const hub = getLatestBodyId(manager.document)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Raise hub',
          targetBodyId: hub,
          translation: { x: 0, y: 0, z: 12 }
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Flange + hub',
          operation: 'union',
          targetBodyIds: [flange, hub]
        })
      );
      const housing = getLatestBodyId(manager.document)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Port',
          primitiveKind: 'cylinder',
          dimensions: { radius: '7', height: '100' }
        })
      );
      const port = getLatestBodyId(manager.document)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Radial port',
          targetBodyId: port,
          rotationDeg: { x: 0, y: 90, z: 0 },
          translation: { x: -50, y: 0, z: 23 }
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Cut port',
          operation: 'subtract',
          targetBodyIds: [housing, port]
        })
      );
      document = {
        ...manager.document,
        derived: await adapter.syncDocument(manager.document)
      };
    }, 120_000);

    const bodyIds = () => [...document.derived.exportableBodyIds];

    it('checks watertight while measuring over the limit, and the measurement holds', async () => {
      expect(document.derived.warnings).toEqual([]);
      expect(bodyIds()).toHaveLength(1);
      const report = await adapter.meshQuality(document, bodyIds(), LIMIT);
      expect(report.watertight).toBe(true);
      expect(report.bodies[0]!.boundaryEdges).toBe(0);
      expect(report.bodies[0]!.nonManifoldEdges).toBe(0);
      // Two results, not one: closed, and over the limit asked for.
      expect(exceedsTolerance(report.maxDeviation, LIMIT)).toBe(true);
      expect(report.sampled).toBe(false);

      // Independently: the written hub-wall facets' edge midpoints and
      // centroids against the exact Ø76 cylinder are over the limit too, and
      // the check (which measures every face) found at least that much.
      const bytes = await adapter.exportMesh(document, bodyIds(), {
        format: 'stl-binary',
        deflection: LIMIT
      });
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      const facets = view.getUint32(80, true);
      expect(facets).toBe(report.triangleCount);
      const offHub = (p: readonly number[]) => Math.hypot(p[0]!, p[1]!) - 38;
      let hubWorst = 0;
      for (let facet = 0; facet < facets; facet += 1) {
        const base = 84 + facet * 50 + 12;
        const c = [0, 1, 2].map((k) => [
          view.getFloat32(base + k * 12, true),
          view.getFloat32(base + k * 12 + 4, true),
          view.getFloat32(base + k * 12 + 8, true)
        ]);
        const zs = c.map((p) => p[2]!);
        if (Math.max(...zs) - Math.min(...zs) < 1e-4) continue;
        if (!c.every((p) => Math.abs(offHub(p)) < 1e-3)) continue;
        const samples = [
          [0, 1],
          [1, 2],
          [2, 0]
        ].map(([a, b]) => c[a!]!.map((v, i) => (v + c[b!]![i]!) / 2));
        samples.push(c[0]!.map((v, i) => (v + c[1]![i]! + c[2]![i]!) / 3));
        for (const p of samples) hubWorst = Math.max(hubWorst, -offHub(p));
      }
      expect(exceedsTolerance(hubWorst, LIMIT)).toBe(true);
      expect(hubWorst).toBeLessThanOrEqual(report.maxDeviation + 1e-6);
    });

    it('comes within the limit at the tighter deviation Refine asks for, and writes that mesh', async () => {
      const first = await adapter.meshQuality(document, bodyIds(), LIMIT);
      const tighter = tighterMeshDeflection(LIMIT, LIMIT, first.maxDeviation)!;
      expect(tighter).toBeLessThan(LIMIT);
      const refined = await adapter.meshQuality(document, bodyIds(), tighter);
      expect(refined.watertight).toBe(true);
      expect(exceedsTolerance(refined.maxDeviation, LIMIT)).toBe(false);
      expect(refined.triangleCount).toBeGreaterThan(first.triangleCount);
      // The export at that deviation is the mesh the refine checked.
      const bytes = await adapter.exportMesh(document, bodyIds(), {
        format: 'stl-binary',
        deflection: tighter
      });
      expect(
        new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength
        ).getUint32(80, true)
      ).toBe(refined.triangleCount);
    });
  }
);

/**
 * #2080 review round 1: a package of a glTF (meshed in millimetres) and an
 * STL in centimetres is two meshes, and they need not agree. On the far,
 * tilted plate the float32 corners round on a different grid in each unit:
 * at a 0.010 mm limit the glTF's mesh fits and the STL's does not, so the
 * check must measure both and hold the package on the worse.
 */
describe('a package meshed in two units (#2080)', { timeout: 60_000 }, () => {
  it('measures each unit, and the worse one decides', async () => {
    const adapter = await createExactKernelAdapter();
    let far = addPrimitiveFeature(
      createProjectDocument('Far plate', toUserId('user_tolerance')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    far = transformBody(far, {
      name: 'Tilt and send far away',
      targetBodyId: far.bodyOrder.at(-1)!,
      rotationDeg: { x: 31, y: 17, z: 23 },
      translation: { x: 250_000, y: -180_000, z: 90_000 }
    }).document;
    far = { ...far, derived: await adapter.syncDocument(far) };
    const ids = [...far.derived.exportableBodyIds];
    const LIMIT = 0.01;
    const mm = await adapter.meshQuality(far, ids, LIMIT);
    const cm = await adapter.meshQuality(far, ids, LIMIT, { units: 'cm' });
    expect(mm.watertight && cm.watertight).toBe(true);
    expect(exceedsTolerance(mm.maxDeviation, LIMIT)).toBe(false);
    expect(exceedsTolerance(cm.maxDeviation, LIMIT)).toBe(true);
    const { result, worstUnits } = worstMeshCheck([
      { units: 'mm', result: mm },
      { units: 'cm', result: cm }
    ]);
    expect(worstUnits).toBe('cm');
    expect(exceedsTolerance(result.maxDeviation, LIMIT)).toBe(true);
    adapter.dispose();
  });
});
