import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createMesher,
  createSolver,
  type Mesh,
  type MeshOptions,
  type Mesher,
  type Solver
} from '@openfea/engine';
import {
  materialProperties,
  solverMaterial,
  type UnitSystem
} from '@openzcad/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  writeMesherBodies,
  type BodyEntry,
  type BodyFaceEntry
} from './support/mesher-bodies';
import { MESHER_BODY_RECIPES } from './support/mesher-body-recipes';

/**
 * The simulation engine against the kernel this repository pins (roadmap L16,
 * docs/simulation-engine.md). The engine reads bodies with a copy of Remus of
 * its own, so a kernel update can write what it cannot read, or bring the
 * faces in another order. Both would only show once somebody loads a part.
 */

/** Their threads and coils take most of the time of all bodies together. */
const SLOW = ['spring', 'tapped-block', 'threaded-rod'];
const NAMES = Object.keys(MESHER_BODY_RECIPES).filter(
  (name) => !SLOW.includes(name)
);

const MM_PER_UNIT: Record<UnitSystem, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  inch: 25.4
};

/** As a solve takes it: what the document's Steel is, for the engine. */
const STEEL = (() => {
  const steel = solverMaterial({ kind: 'preset', presetId: 'steel' });
  if (!steel.ok) throw new Error(steel.message);
  return steel.material;
})();

let directory: string;
let bodies: BodyEntry[];
let mesher: Mesher;
let solver: Solver;

beforeAll(async () => {
  const { resolve } = createRequire(import.meta.url);
  const wasm = (name: string) =>
    readFileSync(resolve(`@openfea/engine/${name}.wasm`));
  mesher = await createMesher(wasm('mesher'));
  solver = await createSolver(wasm('solver'));
  directory = mkdtempSync(join(tmpdir(), 'openzcad-simulation-engine-'));
  const report = await writeMesherBodies(MESHER_BODY_RECIPES, {
    directory,
    only: NAMES
  });
  expect(report.failed).toEqual([]);
  bodies = JSON.parse(
    readFileSync(join(directory, 'bodies.json'), 'utf8')
  ) as BodyEntry[];
}, 120_000);

afterAll(() => rmSync(directory, { recursive: true, force: true }));

function bodyNamed(name: string): BodyEntry {
  const body = bodies.find((entry) => entry.name === name);
  if (!body) throw new Error(`There is no body ${name}.`);
  return body;
}

const meshOf = ({ name, units }: BodyEntry, options: MeshOptions): Mesh =>
  mesher.mesh(
    { arena: readFileSync(join(directory, `${name}.arena.json`)), unit: units },
    options
  );

/** The number of the face that OpenZCAD calls `name`, or whose name ends so. */
function faceNamed(body: BodyEntry, name: string): number {
  const found = body.faces.flatMap((face, index) =>
    face.name?.endsWith(name) ? [index] : []
  );
  if (found.length !== 1)
    throw new Error(`${body.name} has ${found.length} faces ${name}.`);
  return found[0]!;
}

type Point = [number, number, number];
type Box = [...Point, ...Point];

/** Points of a triangle (r, s) whose mean is exact for a flat curved one. */
const SAMPLES = [
  [1 / 6, 1 / 6],
  [2 / 3, 1 / 6],
  [1 / 6, 2 / 3]
] as const;

/**
 * Area and area centre of each face of a mesh, in mm, over its curved
 * triangles: three corners, then the middles of the edges 01, 12 and 20.
 */
function measureFaces({ nodesMm, triangles, triangleFaces, faceCount }: Mesh) {
  const faces = Array.from({ length: faceCount }, () => ({
    area: 0,
    moment: [0, 0, 0] as Point
  }));
  triangleFaces.forEach((face, triangle) => {
    const nodes = triangles.subarray(6 * triangle, 6 * triangle + 6);
    const sum = (weights: readonly number[]) =>
      [0, 1, 2].map((axis) =>
        weights.reduce(
          (total, weight, at) =>
            total + weight * nodesMm[3 * nodes[at]! + axis]!,
          0
        )
      ) as Point;
    for (const [r, s] of SAMPLES) {
      const t = 1 - r - s;
      const at = sum([
        t * (2 * t - 1),
        r * (2 * r - 1),
        s * (2 * s - 1),
        4 * t * r,
        4 * r * s,
        4 * s * t
      ]);
      const u = sum([1 - 4 * t, 4 * r - 1, 0, 4 * (t - r), 4 * s, -4 * s]);
      const v = sum([1 - 4 * t, 0, 4 * s - 1, -4 * r, 4 * r, 4 * (t - s)]);
      const area =
        Math.hypot(
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0]
        ) / 6;
      faces[face]!.area += area;
      for (const axis of [0, 1, 2] as const)
        faces[face]!.moment[axis] += area * at[axis];
    }
  });
  return faces.map(({ area, moment }) => ({
    area,
    center: moment.map((value) => value / area) as Point
  }));
}

describe('the engine reads what the pinned kernel writes', () => {
  it('covers every kind of surface and every document unit', () => {
    const types = bodies.flatMap(({ faces }) => faces.map(({ type }) => type));
    expect([...new Set(types)].sort()).toEqual([
      'bspline',
      'cone',
      'cylinder',
      'plane',
      'sphere',
      'torus'
    ]);
    expect(new Set(bodies.map(({ units }) => units))).toEqual(
      new Set(Object.keys(MM_PER_UNIT))
    );
  });

  it(
    'meshes every body, with each face where the kernel has it',
    { timeout: 120_000 },
    () => {
      const wrong: string[] = [];
      for (const body of bodies) {
        const perUnit = MM_PER_UNIT[body.units];
        const [x, y, z, toX, toY, toZ] = body.box as Box;
        const longest = Math.max(toX - x, toY - y, toZ - z) * perUnit;
        let mesh: Mesh;
        try {
          mesh = meshOf(body, { sizeMm: longest / 10 });
        } catch (error) {
          wrong.push(`${body.name}: ${String(error)}`);
          continue;
        }
        expect(mesh.faceCount, body.name).toBe(body.faces.length);
        // Where the mesher had to leave an edge straight it says so. On a small
        // face with a round side that is a good part of the face.
        const coarse = new Set(
          mesh.straightEdges.flatMap(({ faces }) => faces)
        );
        measureFaces(mesh).forEach(({ area, center }, index) => {
          /** How far off the kernel's face is, as a share of its own size. */
          const deviation = (face: BodyFaceEntry) => {
            const size = Math.sqrt(face.area) * perUnit;
            const distance = Math.hypot(
              ...center.map(
                (value, axis) => value - face.center[axis]! * perUnit
              )
            );
            return Math.max(Math.abs(area / size ** 2 - 1), distance / size);
          };
          const own = deviation(body.faces[index]!);
          // The two sides of a thin wall lie within the tolerance of each
          // other, so no other face may fit as well. NaN fails both.
          const isNearest = body.faces.every(
            (face, other) => other === index || deviation(face) > own
          );
          if (!(own <= (coarse.has(index) ? 0.15 : 0.02)) || !isNearest)
            wrong.push(
              `${body.name}: face ${index} (${body.faces[index]!.name ?? body.faces[index]!.type}) is ${own} off${isNearest ? '' : ', and another face fits as well'}`
            );
        });
      }
      expect(wrong).toEqual([]);
    }
  );
});

describe('the engine solves OpenZCAD bodies', () => {
  it.each(Object.keys(MM_PER_UNIT))(
    'a beam in %s bends as theory says',
    (units) => {
      const [length, side, load] = [200, 20, 1000];
      const { youngsModulusMPa: E, poissonsRatio } = STEEL;
      const shear = (5 / 6) * (E / (2 * (1 + poissonsRatio))) * side ** 2;
      const theory =
        (load * length ** 3) / (3 * E * (side ** 4 / 12)) +
        (load * length) / shear;

      const body = bodyNamed(`beam-${units}`);
      const { summary } = solver.solve(meshOf(body, { sizeMm: 10 }), {
        type: 'static',
        material: STEEL,
        supports: [{ type: 'fixed', faces: [faceNamed(body, 'x-min')] }],
        loads: [
          {
            type: 'force',
            faces: [faceNamed(body, 'x-max')],
            forceN: [0, 0, -load]
          }
        ]
      });
      const tip = summary.maxDisplacementMm;
      expect(Math.abs(tip.value / theory - 1)).toBeLessThan(0.03);
      expect(tip.atMm[0]).toBeCloseTo(length, 6);
      expect(summary.reactionForceN[2]).toBeCloseTo(load, 3);
    }
  );

  it('names a missing value as the document does', () => {
    const body = bodyNamed('beam-mm');
    const mesh = meshOf(body, { sizeMm: 10 });
    const study = (material: typeof STEEL) => () =>
      solver.solve(mesh, {
        type: 'static',
        material,
        supports: [{ type: 'fixed', faces: [faceNamed(body, 'x-min')] }],
        loads: [
          {
            type: 'force',
            faces: [faceNamed(body, 'x-max')],
            forceN: [0, 0, -1000]
          }
        ]
      });
    const known = materialProperties({ kind: 'preset', presetId: 'steel' });
    for (const name of Object.keys(STEEL) as (keyof typeof STEEL)[]) {
      const { [name]: _property, ...properties } = known;
      const { [name]: _value, ...rest } = STEEL;
      expect(
        solverMaterial({ kind: 'custom', densityKgPerM3: 7850, properties })
      ).toMatchObject({ ok: false, missing: [name] });
      expect(study(rest as typeof STEEL)).toThrow(
        expect.objectContaining({
          code: 'missing-material-value',
          details: expect.objectContaining({ property: name }) as unknown
        })
      );
    }
  });

  it.each(['plate-hole', 'plate-hole-m', 'plate-hole-inch'])(
    '%s has the published stress at its hole',
    { timeout: 30_000 },
    (name) => {
      const [width, thickness, hole, load] = [100, 4, 20, 10_000];
      // Heywood's fit for a round hole in a flat plate under tension, over the
      // stress of the section that is left beside the hole.
      const theory =
        ((2 + (1 - hole / width) ** 3) * load) / ((width - hole) * thickness);

      const body = bodyNamed(name);
      const bore = faceNamed(body, 'hole.face.bore');
      const mesh = meshOf(body, {
        sizeMm: 10,
        faceSizes: [{ face: bore, sizeMm: 2 }]
      });
      const { surface, vonMisesMPa } = solver.solve(mesh, {
        type: 'static',
        material: STEEL,
        supports: [{ type: 'fixed', faces: [faceNamed(body, 'x-min')] }],
        loads: [
          {
            type: 'force',
            faces: [faceNamed(body, 'x-max')],
            forceN: [load, 0, 0]
          }
        ]
      });
      let peak = 0;
      surface.triangles.forEach((node, at) => {
        if (surface.triangleFaces[Math.floor(at / 3)] === bore)
          peak = Math.max(peak, vonMisesMPa[node]!);
      });
      expect(Math.abs(peak / theory - 1)).toBeLessThan(0.03);
    }
  );
});
