import { beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  extrudeSketch,
  extrudeToFaceUnresolved,
  listFeaturesInOrder,
  updateFeature
} from '@openzcad/document-core';
import { commandFactories } from '@openzcad/command-system';
import { buildDocumentHistory } from '../packages/kernel-adapter/src/exact-build-loop';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type ExtrudeToSurfaceTarget,
  type PrimitiveKind,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';

/**
 * F01: extrude up to a cone, sphere or torus face, on the exact replay path
 * a cylinder takes (`extrude-to-surface.ts`): the sweep is split by an exact
 * solid the face's surface bounds and the near regions kept.
 *
 * Oracles:
 * - Sphere: a 2a × 2b rectangle centred under a sphere of radius R at height
 *   zc grows to zc − √(R² − x² − y²), so its volume is 4ab·zc − 4·S(a, b, R),
 *   with S the closed form of ∫₀ᵃ∫₀ᵇ √(R² − x² − y²) dy dx below.
 * - Cone: a 45° cone with its apex at z = 20 opening upward is reached at
 *   z = 20 + ρ, so a rectangle off its axis grows 20·A + ∫∫ρ dA, with the
 *   closed form P below for ∫∫ √(x² + y²).
 * - Torus: no closed form over a square; an independent 2-D Gauss–Legendre
 *   quadrature of the tube's underside (an approximation, good to ~1e-9 on
 *   this smooth integrand) is the oracle.
 *
 * Volumes of trimmed spheres and tori come from the kernel's own volume
 * quadrature, which reads them 5e-6 to 1.3e-5 high whatever the deflection, so
 * those compare to 2e-5 relative (`nearly`). The sphere's exact geometry is
 * pinned separately by its surface area against a closed form to 1e-9.
 * Planar and conical results compare to 1e-5 mm³.
 */
function nearly(actual: number | undefined, expected: number) {
  expect(Math.abs(actual! - expected)).toBeLessThan(2e-5 * expected);
}

/** ∫ √(r² − x²) dx from −h to h. */
function chordArea(r: number, h: number): number {
  return h * Math.sqrt(r * r - h * h) + r * r * Math.asin(h / r);
}

/**
 * The surface area of the 2a × 2a post under a sphere of radius R at height
 * zc: its foot, four walls, and the spherical patch, whose quadrant is
 * R·[a·asin(a/√(R² − a²))·2 − R·atan(a²/(R·s))], s = √(R² − 2a²).
 */
function postArea(a: number, R: number, zc: number): number {
  const s = Math.sqrt(R * R - 2 * a * a);
  const walls = 4 * (2 * a * zc - chordArea(Math.sqrt(R * R - a * a), a));
  const patch =
    4 *
    R *
    (2 * a * Math.asin(a / Math.sqrt(R * R - a * a)) -
      R * Math.atan((a * a) / (R * s)));
  return 4 * a * a + walls + patch;
}
function S(a: number, b: number, R: number): number {
  const s = Math.sqrt(R * R - a * a - b * b);
  return (
    (a * b * s) / 3 +
    ((a * (3 * R * R - a * a)) / 6) * Math.atan(b / s) +
    ((b * (3 * R * R - b * b)) / 6) * Math.atan(a / s) -
    (R ** 3 / 3) * Math.atan((a * b) / (R * s))
  );
}

/** ∫∫ √(x² + y²) over [x0, x1] × [y0, y1] (x0 > 0), in closed form. */
function P(x0: number, x1: number, y0: number, y1: number): number {
  const G = (x: number, y: number) => {
    const r = Math.hypot(x, y);
    return (
      (2 * x * y * r + x ** 3 * Math.log(y + r) + y ** 3 * Math.log(x + r)) / 6
    );
  };
  return G(x1, y1) - G(x0, y1) - G(x1, y0) + G(x0, y0);
}

/** 2-D Gauss–Legendre quadrature (n = 48 per axis, 8 panels) of `f`. */
function quadrature(
  f: (x: number, y: number) => number,
  x0: number,
  x1: number,
  y0: number,
  y1: number
): number {
  const n = 48;
  const nodes: number[] = [];
  const weights: number[] = [];
  for (let i = 1; i <= n; i += 1) {
    let x = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let dp = 0;
    for (let iteration = 0; iteration < 100; iteration += 1) {
      let p0 = 1;
      let p1 = x;
      for (let k = 2; k <= n; k += 1) {
        const p2 = ((2 * k - 1) * x * p1 - (k - 1) * p0) / k;
        p0 = p1;
        p1 = p2;
      }
      dp = (n * (x * p1 - p0)) / (x * x - 1);
      const dx = p1 / dp;
      x -= dx;
      if (Math.abs(dx) < 1e-15) break;
    }
    nodes.push(x);
    weights.push(2 / ((1 - x * x) * dp * dp));
  }
  const panels = 8;
  let total = 0;
  for (let px = 0; px < panels; px += 1) {
    const ax = x0 + ((x1 - x0) * px) / panels;
    const hx = (x1 - x0) / panels / 2;
    for (let py = 0; py < panels; py += 1) {
      const ay = y0 + ((y1 - y0) * py) / panels;
      const hy = (y1 - y0) / panels / 2;
      for (let i = 0; i < n; i += 1)
        for (let j = 0; j < n; j += 1)
          total +=
            weights[i]! *
            weights[j]! *
            hx *
            hy *
            f(ax + hx * (1 + nodes[i]!), ay + hy * (1 + nodes[j]!));
    }
  }
  return total;
}

const square = (
  width: number,
  height: number,
  centerX = 0,
  centerY = 0
): SketchObjectData => ({
  objectKind: 'rectangle',
  width,
  height,
  centerX,
  centerY
});

function project(name: string): ProjectDocument {
  return createProjectDocument(name, toUserId('user_curved_surfaces'));
}

/** A primitive raised by `z`; returns the document and its body. */
function solid(
  kind: PrimitiveKind,
  dimensions: Record<string, number>,
  z: number,
  document = project('Curved surfaces')
) {
  let made = addPrimitiveFeature(document, {
    name: 'Target',
    primitiveKind: kind,
    dimensions
  });
  const bodyId = made.bodyOrder.at(-1)!;
  made = commandFactories
    .transformBody({
      name: 'Raise',
      targetBodyId: bodyId,
      translation: { x: 0, y: 0, z }
    })
    .apply(made);
  return { document: made, bodyId };
}

describe('F01 to a cone, sphere or torus face', { timeout: 120_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  async function face(
    document: ProjectDocument,
    bodyId: BodyId,
    surfaceType: string,
    pick: (centroid: { x: number; y: number; z: number }) => number = (c) =>
      -c.z
  ): Promise<ExtrudeToSurfaceTarget> {
    const derived = await adapter.syncDocument(document);
    const faces = derived.bodyRepresentations[bodyId]!.topology!.faces.filter(
      (candidate) => candidate.geometry?.surfaceType === surfaceType
    );
    expect(faces.length).toBeGreaterThan(0);
    // The face facing the sketch: lowest middle first by default.
    const chosen = faces
      .map((candidate) => ({
        candidate,
        score: pick(candidate.geometry!.centroid ?? candidate.geometry!.center)
      }))
      .sort((a, b) => b.score - a.score)[0]!.candidate;
    return {
      type: 'surface',
      bodyId,
      faceReference: chosen.reference!,
      sourceCentroid: chosen.geometry!.centroid ?? chosen.geometry!.center
    };
  }

  async function extrudeUpTo(
    placed: { document: ProjectDocument; bodyId: BodyId },
    surfaceType: string,
    profile: SketchObjectData,
    patch: Record<string, unknown> = {},
    sketchZ = 0
  ) {
    const target = await face(placed.document, placed.bodyId, surfaceType);
    const sketched = addSketchFeature(placed.document, {
      name: 'Profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: sketchZ },
      objects: [profile]
    });
    const result = extrudeSketch(sketched.document, {
      name: 'Post',
      sketchId: sketched.sketchId,
      distance: 1,
      endCondition: 'to-face',
      toSurface: target,
      ...patch
    });
    const derived = await adapter.syncDocument(result.document);
    return { ...result, derived, target };
  }

  const sphere = (z = 30) => solid('sphere', { radius: 10 }, z);
  // A 45° frustum: radius 5 at its foot growing to 25, so its apex lies 5
  // below the foot. Raised 25, the apex is at z = 20.
  const cone = () =>
    solid('cone', { bottomRadius: 5, topRadius: 25, height: 20 }, 25);
  const torus = () => solid('torus', { majorRadius: 20, minorRadius: 5 }, 30);

  describe('sphere', () => {
    it('ends a 10 mm square on a sphere from outside (closed form)', async () => {
      const result = await extrudeUpTo(sphere(), 'sphere', square(10, 10));
      expect(result.derived.warnings).toEqual([]);
      const body = result.derived.bodyRepresentations[result.bodyId]!;
      nearly(body.volume, 100 * 30 - 4 * S(5, 5, 10));
      expect(body.bbox.min.z).toBeCloseTo(0, 9);
      // The exact geometry, independent of the volume quadrature.
      const kernel = new RemusKernel();
      try {
        const solids = buildDocumentHistory(kernel, result.document).shapes.get(
          result.bodyId
        )!.solids;
        expect(solids).toHaveLength(1);
        expect(kernel.validateSolid(solids[0]!)).toBe(0);
        expect(
          Math.abs(kernel.surfaceArea(solids[0]!, 1e-6) - postArea(5, 10, 30))
        ).toBeLessThan(1e-9 * postArea(5, 10, 30));
      } finally {
        kernel.free();
      }
    });

    it('stops short by an offset, and reaches the wall from inside', async () => {
      const short = await extrudeUpTo(sphere(), 'sphere', square(10, 10), {
        toFaceOffset: 2
      });
      expect(short.derived.warnings).toEqual([]);
      // 2 short of the sphere from outside: its radius grows to 12.
      nearly(
        short.derived.bodyRepresentations[short.bodyId]!.volume,
        100 * 30 - 4 * S(5, 5, 12)
      );
      // Sketched on the centre's plane, inside the sphere, growing up.
      const inside = await extrudeUpTo(
        sphere(),
        'sphere',
        square(10, 10),
        {},
        30
      );
      expect(inside.derived.warnings).toEqual([]);
      nearly(
        inside.derived.bodyRepresentations[inside.bodyId]!.volume,
        4 * S(5, 5, 10)
      );
    });

    it('follows the sphere when it moves, with nothing derived stored', async () => {
      const result = await extrudeUpTo(sphere(), 'sphere', square(10, 10));
      const raise = listFeaturesInOrder(result.document).find(
        (feature) => feature.name === 'Raise'
      )!;
      const moved = updateFeature(result.document, {
        featureId: raise.featureId,
        data: {
          transform: {
            translation: { x: 0, y: 0, z: 40 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            pivot: { x: 0, y: 0, z: 0 }
          }
        }
      });
      const derived = await adapter.syncDocument(moved);
      expect(derived.warnings).toEqual([]);
      nearly(
        derived.bodyRepresentations[result.bodyId]!.volume,
        100 * 40 - 4 * S(5, 5, 10)
      );
      expect(listFeaturesInOrder(moved).at(-1)!.data).toMatchObject({
        distance: 1
      });
    });

    it('ends on a sphere however far along the sweep it sits', async () => {
      // The sweep's end follows the sphere's size, not its distance: with a
      // 5 % margin of the whole run the end left the sphere past ten radii
      // (z = 200 refused on every kernel), and at z = 40 it stood where the
      // post's corners come out of the sphere again.
      for (const z of [40, 200, 4000]) {
        const result = await extrudeUpTo(sphere(z), 'sphere', square(10, 10));
        expect(result.derived.warnings, `z = ${z}`).toEqual([]);
        nearly(
          result.derived.bodyRepresentations[result.bodyId]!.volume,
          100 * z - 4 * S(5, 5, 10)
        );
      }
    });

    it('ends short of the far pole of a sphere a few micrometres across', async () => {
      // A margin of 1e-3 (1 µm) more than the bound put the end of a sweep
      // to an R1 µm sphere 3 µm away at 4.5 µm, past its far pole at 4 µm.
      // The post is the R10 case scaled down: R wide, the centre 3 R away.
      for (const radius of [0.001, 0.01]) {
        const z = 3 * radius;
        const result = await extrudeUpTo(
          solid('sphere', { radius }, z),
          'sphere',
          square(radius, radius)
        );
        expect(result.derived.warnings, `R = ${radius} mm`).toEqual([]);
        nearly(
          result.derived.bodyRepresentations[result.bodyId]!.volume,
          radius ** 2 * z - 4 * S(radius / 2, radius / 2, radius)
        );
      }
    });

    it('refuses a profile the sphere does not fully cover, by name', async () => {
      // Wholly beside the sphere: the sweep runs on past it.
      const beside = await extrudeUpTo(sphere(), 'sphere', square(4, 4, 14));
      expect(beside.derived.bodyRepresentations[beside.bodyId]).toBeUndefined();
      expect(beside.derived.warnings.join('\n')).toMatch(
        /Extrude "Post" does not meet the curved face everywhere: part of the profile passes its sphere by/
      );
      // Straddling its silhouette: refused by name, never built partly.
      const straddling = await extrudeUpTo(sphere(), 'sphere', square(4, 4, 9));
      expect(
        straddling.derived.bodyRepresentations[straddling.bodyId]
      ).toBeUndefined();
      expect(straddling.derived.warnings.join('\n')).toMatch(
        /Feature "Post": Extrude "Post"(: the exact kernel cannot end this profile on the curved face's sphere| does not meet the curved face everywhere)/
      );
    });

    it('reads a deleted sphere as unresolved', async () => {
      const result = await extrudeUpTo(sphere(), 'sphere', square(10, 10));
      const target = listFeaturesInOrder(result.document).find(
        (feature) => feature.name === 'Target'
      )!;
      const broken = deleteFeature(result.document, {
        featureId: target.featureId
      });
      const derived = await adapter.syncDocument(broken);
      expect(derived.bodyRepresentations[result.bodyId]).toBeUndefined();
      expect(derived.warnings.join('\n')).toMatch(
        /Feature "Post": Target face is unresolved/
      );
      expect(
        extrudeToFaceUnresolved(
          listFeaturesInOrder(result.document).at(-1)!,
          derived.featureWarnings ?? []
        )
      ).toBe(true);
    });
  });

  describe('cone', () => {
    it('ends a rectangle off the axis on a 45° cone (closed form)', async () => {
      const result = await extrudeUpTo(cone(), 'cone', square(10, 10, 10));
      expect(result.derived.warnings).toEqual([]);
      const body = result.derived.bodyRepresentations[result.bodyId]!;
      expect(body.volume).toBeCloseTo(20 * 100 + P(5, 15, -5, 5), 5);
    });

    it('stops short of the cone by an offset', async () => {
      // 2 short of a 45° cone from outside: its apex drops 2 / sin 45°.
      const result = await extrudeUpTo(cone(), 'cone', square(10, 10, 10), {
        toFaceOffset: 2
      });
      expect(result.derived.warnings).toEqual([]);
      expect(
        result.derived.bodyRepresentations[result.bodyId]!.volume
      ).toBeCloseTo((20 - 2 * Math.SQRT2) * 100 + P(5, 15, -5, 5), 5);
    });

    it('refuses a profile under the apex by name, never a partial extrusion', async () => {
      const result = await extrudeUpTo(cone(), 'cone', square(10, 10));
      expect(result.derived.bodyRepresentations[result.bodyId]).toBeUndefined();
      expect(result.derived.warnings.join('\n')).toMatch(
        /Feature "Post": Extrude "Post": the exact kernel cannot end this profile on the curved face's cone/
      );
    });
  });

  describe('torus', () => {
    it('ends a square under the tube on the torus (quadrature oracle)', async () => {
      const result = await extrudeUpTo(torus(), 'torus', square(4, 4, 20));
      expect(result.derived.warnings).toEqual([]);
      const expected = quadrature(
        (x, y) => 30 - Math.sqrt(25 - (Math.hypot(x, y) - 20) ** 2),
        18,
        22,
        -2,
        2
      );
      nearly(
        result.derived.bodyRepresentations[result.bodyId]!.volume,
        expected
      );
    });

    it('refuses a profile in the hole, which passes the torus by', async () => {
      const result = await extrudeUpTo(torus(), 'torus', square(4, 4));
      expect(result.derived.bodyRepresentations[result.bodyId]).toBeUndefined();
      expect(result.derived.warnings.join('\n')).toMatch(
        /part of the profile passes its torus by/
      );
    });
  });

  it('refuses a planar face named as a curved one by its type', async () => {
    const placed = solid('box', { width: 10, height: 10, depth: 10 }, 30);
    const result = await extrudeUpTo(placed, 'plane', square(4, 4, 5, 5));
    expect(result.derived.bodyRepresentations[result.bodyId]).toBeUndefined();
    expect(result.derived.warnings.join('\n')).toMatch(
      /Target face is unresolved: .*the face is a plane; an extrusion reaches a cylinder, cone, sphere or torus face only/
    );
  });
});
