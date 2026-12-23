import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  directEditBody,
  holeBody,
  importStepBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DirectEditOperation,
  type FaceGeometry,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  applyDirectEdit,
  resizeThroughHole
} from '../packages/kernel-adapter/src/exact-direct-edit-ops';
import { topologyCandidatesForSolid } from '../packages/kernel-adapter/src/exact-lineage-builders';
import { faceFingerprint } from '../packages/kernel-adapter/src/exact-witnesses';
import { createRemusSemanticLineage } from '../packages/kernel-adapter/src/remus-lineage';
import {
  measureFaceGeometry,
  requireThroughHole
} from '../packages/kernel-adapter/src/exact-measure';

// The part from #2135: a Ø26 × 16 stock with a coaxial Ø7.5 through outlet
// and a Ø10.9 recess cut from the top face down to a planar shoulder at Z=4.
// Resizing the recess wall used to run the new bore 2% of the wall's length
// past each end, so the shoulder sank to Z=3.76 (Z=3.70 on 19 mm stock).
const STOCK = { radius: 13, height: 16 };
const OUTLET = 7.5;
const RECESS = 10.9;
const SHOULDER = 4;

function at(z: number) {
  return new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1]);
}

function cylinder(
  kernel: RemusKernel,
  diameter: number,
  z0: number,
  z1: number
) {
  return kernel.copyAndTransformSolid(
    kernel.makeCylinder(diameter / 2, z1 - z0),
    at(z0)
  );
}

/** Bores as [diameter, from, to] from the bottom up; Z below 0 runs through. */
function bored(
  kernel: RemusKernel,
  bores: [number, number, number][],
  height = STOCK.height
) {
  let solid = kernel.makeCylinder(STOCK.radius, height);
  for (const [diameter, from, to] of bores)
    solid = kernel.cut(solid, cylinder(kernel, diameter, from, to));
  return solid;
}

const steppedBore = (kernel: RemusKernel, height = STOCK.height) =>
  bored(
    kernel,
    [
      [OUTLET, -1, height + 1],
      [RECESS, SHOULDER, height + 1]
    ],
    height
  );

function wallOf(kernel: RemusKernel, solid: number, diameter: number) {
  const faces = Array.from(kernel.getSolidFaces(solid)).filter((candidate) => {
    const g = measureFaceGeometry(kernel, candidate);
    return (
      g?.surfaceType === 'cylinder' && Math.abs(g.diameter! - diameter) < 1e-6
    );
  });
  expect(faces).toHaveLength(1);
  return faces[0]!;
}

function resize(
  kernel: RemusKernel,
  solid: number,
  diameter: number,
  to: number
) {
  const face = wallOf(kernel, solid, diameter);
  const source = requireThroughHole(kernel, solid, face);
  const resized = resizeThroughHole(
    kernel,
    solid,
    face,
    {
      kind: 'resize-through-hole',
      faceHash: 0,
      sourceDiameter: source.diameter,
      sourceAxisStart: source.axisStart,
      sourceAxisEnd: source.axisEnd,
      diameter: to
    },
    {}
  );
  expect(resized.changed).toBe(true);
  expect(kernel.validateSolid(resized.solid)).toBe(0);
  return resized.solid;
}

interface Profile {
  /** Heights of the planar faces square to the axis. */
  planes: number[];
  /** Each bore wall's diameter and axial span, bottom up. */
  bores: [number, number, number][];
}

function profileOf(faces: (FaceGeometry | undefined)[]): Profile {
  const planes: number[] = [];
  const bores: [number, number, number][] = [];
  for (const g of faces) {
    if (!g) continue;
    if (g.surfaceType === 'plane' && Math.abs(Math.abs(g.normal!.z) - 1) < 1e-9)
      planes.push(round(g.center.z));
    if (g.surfaceType === 'cylinder' && g.diameter! < 2 * STOCK.radius - 1e-6) {
      const [from, to] = [g.axisStart!.z, g.axisEnd!.z].sort((a, b) => a - b);
      bores.push([round(g.diameter!), round(from!), round(to!)]);
    }
  }
  return {
    planes: planes.sort((a, b) => a - b),
    bores: bores.sort((a, b) => a[1] - b[1])
  };
}

/** Exact to 1e-9 mm, so a sunk shoulder cannot round back to its plane. */
const round = (value: number) => Math.round(value * 1e9) / 1e9;

const kernelProfile = (kernel: RemusKernel, solid: number) =>
  profileOf(
    Array.from(kernel.getSolidFaces(solid)).map((face) =>
      measureFaceGeometry(kernel, face)
    )
  );

const bodyProfile = (body: BodyRepresentation) =>
  profileOf(body.topology!.faces.map((face) => face.geometry));

/** Stock less each bore, exactly. */
function boredVolume(bores: [number, number, number][], height: number) {
  return (
    Math.PI * STOCK.radius ** 2 * height -
    bores.reduce(
      (sum, [diameter, from, to]) =>
        sum + Math.PI * (diameter / 2) ** 2 * (to - from),
      0
    )
  );
}

function expectBores(
  kernel: RemusKernel,
  solid: number,
  bores: [number, number, number][],
  height = STOCK.height
) {
  const planes = new Set([0, height]);
  for (const [, from, to] of bores) {
    if (from > 0) planes.add(from);
    if (to < height) planes.add(to);
  }
  expect(kernelProfile(kernel, solid)).toEqual({
    planes: [...planes].sort((a, b) => a - b),
    bores
  });
  expect(kernel.volume(solid, 1e-5)).toBeCloseTo(boredVolume(bores, height), 6);
}

describe('resizing one wall of a stepped bore keeps its shoulder (#2135)', () => {
  it.each([
    ['widens', 12.5, 16],
    ['widens', 12.5, 19],
    ['narrows', 9, 16],
    ['narrows below the outlet', 6, 16]
  ])(
    '%s the recess to Ø%s on %s mm stock with the shoulder on Z=4',
    (_verb, diameter, height) => {
      const kernel = new RemusKernel();
      try {
        const solid = steppedBore(kernel, height);
        expectBores(
          kernel,
          resize(kernel, solid, RECESS, diameter),
          [
            [OUTLET, 0, SHOULDER],
            [diameter, SHOULDER, height]
          ],
          height
        );
      } finally {
        kernel.free();
      }
    }
  );

  it('keeps the shoulder through a second resize of the same wall', () => {
    const kernel = new RemusKernel();
    try {
      const once = resize(kernel, steppedBore(kernel), RECESS, 12.5);
      expectBores(kernel, resize(kernel, once, 12.5, 14), [
        [OUTLET, 0, SHOULDER],
        [14, SHOULDER, STOCK.height]
      ]);
    } finally {
      kernel.free();
    }
  });

  it.each([
    ['inside the recess', 9],
    ['past the recess', 12.5]
  ])(
    'widens the outlet %s without grooving the recess above it',
    (_where, diameter) => {
      const kernel = new RemusKernel();
      try {
        // The outlet's top end opens onto the shoulder. Widened past the
        // recess, the shoulder turns over; the recess wall must not move.
        expectBores(
          kernel,
          resize(kernel, steppedBore(kernel), OUTLET, diameter),
          [
            [diameter, 0, SHOULDER],
            [RECESS, SHOULDER, STOCK.height]
          ]
        );
      } finally {
        kernel.free();
      }
    }
  );

  it('keeps the shoulder and the floor of a blind stepped bore', () => {
    const kernel = new RemusKernel();
    try {
      // The outlet stops at Z=2: the recess wall still opens at both ends
      // along its axis, so it resizes as a through bore over a blind pocket.
      const solid = bored(kernel, [
        [OUTLET, 2, SHOULDER + 1],
        [RECESS, SHOULDER, STOCK.height + 1]
      ]);
      expectBores(kernel, resize(kernel, solid, RECESS, 12.5), [
        [OUTLET, 2, SHOULDER],
        [12.5, SHOULDER, STOCK.height]
      ]);
    } finally {
      kernel.free();
    }
  });

  // The pinned Remus declines a cutter whose cap lies on the shoulder plane
  // when the new wall is close to the old one (#2790). The annulus between
  // the two walls is cut instead, which it accepts: still exact, and never a
  // moved shoulder or a grooved wall beyond it.
  it.each([
    ['widens the recess by 0.01', RECESS, 10.91, [OUTLET, 10.91]],
    ['widens the recess by 0.1', RECESS, 11, [OUTLET, 11]],
    ['widens the recess by 0.6', RECESS, 11.5, [OUTLET, 11.5]],
    [
      'widens the outlet just past the recess',
      OUTLET,
      10.904,
      [10.904, RECESS]
    ],
    ['widens the outlet a little past the recess', OUTLET, 11, [11, RECESS]]
  ] as const)('%s exactly', (_case, from, to, [lower, upper]) => {
    const kernel = new RemusKernel();
    try {
      expectBores(kernel, resize(kernel, steppedBore(kernel), from, to), [
        [lower, 0, SHOULDER],
        [upper, SHOULDER, STOCK.height]
      ]);
    } finally {
      kernel.free();
    }
  });

  it('still runs a widened bore out through a side wall', () => {
    const kernel = new RemusKernel();
    try {
      // A Ø4 bore 6 mm from a side of a 26 × 26 × 16 block, widened to Ø13:
      // the new wall breaks out of the side, which needs the cutter to run
      // past both flat mouths.
      const block = kernel.makeBox(26, 26, 16);
      const solid = kernel.cut(
        block,
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(2, 18),
          new Float64Array([1, 0, 0, 6, 0, 1, 0, 13, 0, 0, 1, -1, 0, 0, 0, 1])
        )
      );
      const widened = resize(kernel, solid, 4, 13);
      // The block less the part of the Ø13 bore inside it (x ≥ 0).
      const r = 6.5;
      const segment = r * r * Math.acos(-6 / r) + 6 * Math.sqrt(r * r - 36);
      expect(kernel.volume(widened, 1e-5)).toBeCloseTo(
        26 * 26 * 16 - segment * 16,
        6
      );
    } finally {
      kernel.free();
    }
  });

  it.each([2, 0.2])(
    'runs a breakout past mouths whose %s mm bosses stand clear of the cutter, as main does',
    (boss) => {
      const kernel = new RemusKernel();
      try {
        // The breakout block again, with Ø5 bosses at (18, 13) on its top and
        // bottom. They stand 3 mm outside the new Ø13 wall: neither mouth is a
        // step, so the cut runs past both, as main's always has.
        const place = (x: number, y: number, z: number) =>
          new Float64Array([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1]);
        let solid = kernel.makeBox(26, 26, 16);
        for (const z of [16, -boss])
          solid = kernel.fuse(
            solid,
            kernel.copyAndTransformSolid(
              kernel.makeCylinder(2.5, boss),
              place(18, 13, z)
            )
          );
        solid = kernel.cut(
          solid,
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(2, 18),
            place(6, 13, -1)
          )
        );
        const widened = resize(kernel, solid, 4, 13);
        const r = 6.5;
        const segment = r * r * Math.acos(-6 / r) + 6 * Math.sqrt(r * r - 36);
        expect(kernel.volume(widened, 1e-5)).toBeCloseTo(
          26 * 26 * 16 - segment * 16 + 2 * Math.PI * 2.5 ** 2 * boss,
          6
        );
      } finally {
        kernel.free();
      }
    }
  );

  it.each([45, 67])(
    'widens a bore slanted %s° through a plate as main does',
    (degrees) => {
      const kernel = new RemusKernel();
      try {
        // Slanted mouths have no circular rim, so neither end is a step and
        // the cut is main's. Main's result is the plate less the whole
        // slanted Ø13 cylinder.
        const angle = (degrees * Math.PI) / 180;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        const slanted = (r: number) =>
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(r, 60),
            new Float64Array([
              c,
              0,
              s,
              50 - s * 30,
              0,
              1,
              0,
              30,
              -s,
              0,
              c,
              5 - c * 30,
              0,
              0,
              0,
              1
            ])
          );
        const plate = kernel.makeBox(100, 60, 10);
        const widened = resize(kernel, kernel.cut(plate, slanted(2)), 4, 13);
        const expected = kernel.cut(plate, slanted(6.5));
        expect(kernel.volume(widened, 1e-5)).toBeCloseTo(
          kernel.volume(expected, 1e-5),
          6
        );
        const bores = (solid: number) =>
          Array.from(kernel.getSolidFaces(solid))
            .map((f) => measureFaceGeometry(kernel, f)!)
            .filter((g) => g.surfaceType === 'cylinder')
            .map((g) => [
              round(g.diameter!),
              round(Math.abs((g.axisEnd!.x - g.axisStart!.x) / g.axialLength!))
            ]);
        expect(bores(widened)).toEqual(bores(expected));
        expect(bores(widened)).toEqual([[13, round(s)]]);
      } finally {
        kernel.free();
      }
    }
  );

  it('keeps a shoulder thinner than the old overtravel', () => {
    const kernel = new RemusKernel();
    try {
      // A 0.02 mm outlet lip: every overtravel probe past it was outside.
      const solid = bored(kernel, [
        [OUTLET, -1, STOCK.height + 1],
        [RECESS, 0.02, STOCK.height + 1]
      ]);
      expectBores(kernel, resize(kernel, solid, RECESS, 12.5), [
        [OUTLET, 0, 0.02],
        [12.5, 0.02, STOCK.height]
      ]);
    } finally {
      kernel.free();
    }
  });

  it('names only the real shoulder, not a face on the old overtravel plane', () => {
    const kernel = new RemusKernel();
    try {
      // An unnamed Ø2 pocket 9 mm off axis with its floor on Z=3.76, the
      // plane the old overtravel moved the shoulder to. Lineage used to give
      // that floor the shoulder's name too, making the name ambiguous.
      let solid = steppedBore(kernel);
      solid = kernel.cut(
        solid,
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(1, 13),
          new Float64Array([1, 0, 0, 9, 0, 1, 0, 0, 0, 0, 1, 3.76, 0, 0, 0, 1])
        )
      );
      const wall = wallOf(kernel, solid, RECESS);
      const isShoulder = (handle: number) => {
        const g = measureFaceGeometry(kernel, handle);
        return (
          g?.surfaceType === 'plane' && Math.abs(g.center.z - SHOULDER) < 1e-9
        );
      };
      const lineage = createRemusSemanticLineage(
        'feature_hole' as FeatureId,
        'primitive',
        topologyCandidatesForSolid(kernel, solid)
          .filter(
            (c) =>
              c.kind === 'face' && (c.handle === wall || isShoulder(c.handle))
          )
          .map((c) => ({
            ...c,
            lineageName:
              c.handle === wall ? 'hole.face.counterbore' : 'hole.face.shoulder'
          }))
      );
      const source = requireThroughHole(kernel, solid, wall);
      const edited = applyDirectEdit(
        kernel,
        { solids: [solid], lineage },
        {
          kind: 'resize-through-hole',
          faceHash: faceFingerprint(kernel, wall),
          faceReference: lineage.faceReferences.get(wall)!,
          sourceDiameter: source.diameter,
          sourceAxisStart: source.axisStart,
          sourceAxisEnd: source.axisEnd,
          diameter: 12.5
        },
        {},
        'feature_resize' as FeatureId
      );
      const named = [...edited.lineage!.faceReferences].filter(
        ([, reference]) => reference.lineageName === 'hole.face.shoulder'
      );
      expect(named).toHaveLength(1);
      const g = measureFaceGeometry(kernel, named[0]![0])!;
      expect(g.surfaceType).toBe('plane');
      expect(g.center.z).toBeCloseTo(SHOULDER, 9);
    } finally {
      kernel.free();
    }
  });

  it('keeps the shoulder under a countersunk recess mouth', () => {
    const kernel = new RemusKernel();
    try {
      // A 90° countersink at the recess mouth sends the widening through the
      // full-depth cut, which used to run on through the shoulder and the
      // outlet beneath it.
      let solid = steppedBore(kernel);
      const sink = kernel.copyAndTransformSolid(
        kernel.makeCone(RECESS / 2 - 1, RECESS / 2 + 2, 3),
        at(STOCK.height - 2)
      );
      // The sink meets the recess wall at Z=15.
      solid = kernel.cut(solid, sink);
      const widened = resize(kernel, solid, RECESS, 12.5);
      const profile = kernelProfile(kernel, widened);
      expect(profile.planes).toEqual([0, SHOULDER, STOCK.height]);
      expect(profile.bores).toEqual([
        [OUTLET, 0, SHOULDER],
        [12.5, SHOULDER, expect.any(Number)]
      ]);
      // The 45° cone reaches the new Ø12.5 wall 1.8 above its Ø8.9 start.
      expect(profile.bores[1]![2]).toBeCloseTo(15.8, 9);
    } finally {
      kernel.free();
    }
  });

  it.each([
    ['a pocket ceiling', 2],
    ['the ceiling of a pocket thinner than the margin', 4.49995]
  ])('stops the countersunk cut at %s', (_where, floor) => {
    const kernel = new RemusKernel();
    try {
      // Under the countersunk wall a Ø14 pocket opens wider than the new
      // bore, so nothing lies just past the wall's lower end; the cut must
      // still stop on the pocket's ceiling and leave the outlet alone.
      let solid = bored(kernel, [
        [OUTLET, -1, STOCK.height + 1],
        [14, floor, 4.5],
        [RECESS, 4.5, STOCK.height + 1]
      ]);
      solid = kernel.cut(
        solid,
        kernel.copyAndTransformSolid(
          kernel.makeCone(RECESS / 2 - 1, RECESS / 2 + 2, 3),
          at(STOCK.height - 2)
        )
      );
      const profile = kernelProfile(
        kernel,
        resize(kernel, solid, RECESS, 12.5)
      );
      expect(profile.planes).toEqual([0, floor, 4.5, STOCK.height]);
      expect(profile.bores).toEqual([
        [OUTLET, 0, floor],
        [14, floor, 4.5],
        [12.5, 4.5, expect.any(Number)]
      ]);
      expect(profile.bores[2]![2]).toBeCloseTo(15.8, 9);
    } finally {
      kernel.free();
    }
  });

  it.each([
    ['Ø8', 8],
    ['Ø5', 5]
  ])(
    'stops a %s cut at the ceiling of a pocket that exits through a slanted face (#2800)',
    (_label, diameter) => {
      const kernel = new RemusKernel();
      try {
        // The stock's underside is the plane z = 1.043516 − 0.100335·x. A Ø6
        // pocket rises from it to a ceiling at Z=7 under a Ø4 through bore,
        // so the pocket wall's far rim is an ellipse, not a circle. The
        // ceiling is still the pocket's, and the cut must stop on it.
        const slope = 0.100335;
        const tilt = Math.atan(slope);
        const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
        const below = kernel.copyAndTransformSolid(
          kernel.copyAndTransformSolid(
            kernel.makeBox(100, 100, 100),
            new Float64Array([
              1, 0, 0, -50, 0, 1, 0, -50, 0, 0, 1, -100, 0, 0, 0, 1
            ])
          ),
          new Float64Array([
            c,
            0,
            s,
            0,
            0,
            1,
            0,
            0,
            -s,
            0,
            c,
            1.043516,
            0,
            0,
            0,
            1
          ])
        );
        let solid = kernel.cut(
          kernel.copyAndTransformSolid(kernel.makeCylinder(13, 12), at(-2)),
          below
        );
        solid = kernel.cut(solid, cylinder(kernel, 4, -3, 11));
        solid = kernel.cut(solid, cylinder(kernel, 6, -3, 7));
        const profile = kernelProfile(
          kernel,
          resize(kernel, solid, 4, diameter)
        );
        expect(profile.planes).toEqual([7, 10]);
        expect(profile.bores).toEqual([
          [6, expect.any(Number), 7],
          [diameter, 7, 10]
        ]);
        // The pocket wall reaches down to the slanted underside, unchanged.
        expect(profile.bores[0]![1]).toBeCloseTo(1.043516 - slope * 3, 6);
      } finally {
        kernel.free();
      }
    }
  );

  it('stops at the ceiling of a pocket whose far rim is two arcs meeting just below it (#2800)', () => {
    const kernel = new RemusKernel();
    try {
      // The underside is a roof, z = 7 − 0.00001 − |y|, so the Ø6 pocket's
      // far rim is two elliptical arcs that meet 10 µm below the ceiling, at
      // (±3, 0) where the wall's seam lies, and bow 3 mm down at y = ±3.
      const gap = 1e-5;
      const c = Math.SQRT1_2;
      const roof = kernel.copyAndTransformSolid(
        kernel.makeBox(60, 40, 40),
        new Float64Array([
          1,
          0,
          0,
          -30,
          0,
          c,
          -c,
          0,
          0,
          c,
          c,
          7 - gap - 80 * c,
          0,
          0,
          0,
          1
        ])
      );
      let solid = kernel.cut(
        cylinder(kernel, 2 * STOCK.radius, -20, 10),
        cylinder(kernel, 4, -30, 11)
      );
      solid = kernel.cut(solid, cylinder(kernel, 6, -30, 7));
      solid = kernel.cut(solid, roof);
      const profile = kernelProfile(kernel, resize(kernel, solid, 4, 8));
      expect(profile.planes).toEqual([7, 10]);
      expect(profile.bores).toEqual([
        [6, expect.any(Number), 7],
        [8, 7, 10]
      ]);
      expect(profile.bores[0]![1]).toBeCloseTo(4 - gap, 6);
    } finally {
      kernel.free();
    }
  });

  it.each([8.02, 8.4, 10])(
    'widens a bore between two Ø8 counterbores to Ø%s and keeps both shoulders',
    (diameter) => {
      const kernel = new RemusKernel();
      try {
        // The new wall runs past the counterbores' Ø8 walls. A single cut
        // that stops on both shoulders is refused, so it is staged through
        // the counterbores' radius.
        const solid = bored(kernel, [
          [4, -1, STOCK.height + 1],
          [8, -1, 4],
          [8, 12, STOCK.height + 1]
        ]);
        expectBores(kernel, resize(kernel, solid, 4, diameter), [
          [8, 0, 4],
          [diameter, 4, 12],
          [8, 12, STOCK.height]
        ]);
      } finally {
        kernel.free();
      }
    }
  );

  it.each([
    [7.99, 8, 8.05],
    [7.99, 8, 8.2],
    [7.99, 8, 9.1],
    [7.99, 8, 10],
    [7.9, 8.1, 8.2],
    [7.9, 8.1, 9.1],
    [7.9, 8.1, 10]
  ])(
    'widens a bore between Ø%s and Ø%s counterbores to Ø%s and keeps both shoulders',
    (lower, upper, diameter) => {
      const kernel = new RemusKernel();
      try {
        // Counterbores of two sizes. A cut staged through the wider one's
        // radius alone was refused; it is staged through each held pocket's
        // radius, then through all of them, until the kernel accepts it.
        const solid = bored(kernel, [
          [4, -1, STOCK.height + 1],
          [lower, -1, 4],
          [upper, 12, STOCK.height + 1]
        ]);
        expectBores(kernel, resize(kernel, solid, 4, diameter), [
          [lower, 0, 4],
          [diameter, 4, 12],
          [upper, 12, STOCK.height]
        ]);
      } finally {
        kernel.free();
      }
    }
  );

  it('refuses, rather than cut both counterbores away, where no staged cut is accepted', () => {
    const kernel = new RemusKernel();
    try {
      // The Ø8/Ø7.99 pair again, with the lower counterbore's seam turned
      // 90°. The kernel declines every staged cut; main would run Ø9.1
      // through the whole part and erase both shoulders (#2814).
      const turned = new Float64Array([
        0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 1
      ]);
      let solid = bored(kernel, [
        [4, -1, STOCK.height + 1],
        [7.99, 12, STOCK.height + 1]
      ]);
      solid = kernel.cut(
        solid,
        kernel.copyAndTransformSolid(kernel.makeCylinder(4, 5), turned)
      );
      const face = wallOf(kernel, solid, 4);
      const source = requireThroughHole(kernel, solid, face);
      expect(() =>
        resizeThroughHole(
          kernel,
          solid,
          face,
          {
            kind: 'resize-through-hole',
            faceHash: 0,
            sourceDiameter: source.diameter,
            sourceAxisStart: source.axisStart,
            sourceAxisEnd: source.axisEnd,
            diameter: 9.1
          },
          {}
        )
      ).toThrow(
        'Through-hole diameter 9.1 could not be cut exactly where the hole ' +
          'steps to another diameter. Cutting past that step would move it, ' +
          'so the resize was not applied. A different diameter may succeed.'
      );
    } finally {
      kernel.free();
    }
  });

  it('cuts away a raised pad beside the mouth as main does', () => {
    const kernel = new RemusKernel();
    try {
      // A 0.1 mm pad, the part of a coaxial Ø10 disk at x ≥ 3, stands on the
      // top face beside a Ø4 bore. Its arc is no pocket wall, so the mouth is
      // not a step and the Ø12 cut runs through the pad, as main's does.
      const pad = kernel.cut(
        cylinder(kernel, 10, STOCK.height, STOCK.height + 0.1),
        kernel.copyAndTransformSolid(
          kernel.makeBox(10, 20, 1),
          new Float64Array([
            1,
            0,
            0,
            -7,
            0,
            1,
            0,
            -10,
            0,
            0,
            1,
            STOCK.height - 0.5,
            0,
            0,
            0,
            1
          ])
        )
      );
      const solid = kernel.fuse(
        bored(kernel, [[4, -1, STOCK.height + 1]]),
        pad
      );
      expectBores(kernel, resize(kernel, solid, 4, 12), [
        [12, 0, STOCK.height]
      ]);
    } finally {
      kernel.free();
    }
  });
});

describe(
  'a counterbore recess resized in the document (#2135)',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    });
    afterAll(() => adapter.dispose());

    async function counterbore() {
      let document = createProjectDocument(
        'Stepped bore resize',
        toUserId('local')
      );
      document = addPrimitiveFeature(document, {
        name: 'Stock',
        primitiveKind: 'cylinder',
        dimensions: { radius: STOCK.radius, height: STOCK.height }
      });
      const blank = document.bodyOrder[0]!;
      const cap = (await adapter.syncDocument(document)).bodyRepresentations[
        blank
      ]!.topology!.faces.find(
        (f) => f.reference?.lineageName === 'primitive.cylinder.face.cap.end'
      )!;
      return holeBody(document, {
        name: 'Stepped bore',
        targetBodyId: blank,
        faceHash: cap.hash,
        faceReference: cap.reference,
        style: 'counterbore',
        diameter: OUTLET,
        depthMode: 'through',
        counterboreDiameter: RECESS,
        counterboreDepth: STOCK.height - SHOULDER,
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid'
      });
    }

    const stepped = (diameter: number): Profile => ({
      planes: [0, SHOULDER, STOCK.height],
      bores: [
        [OUTLET, 0, SHOULDER],
        [diameter, SHOULDER, STOCK.height]
      ]
    });

    async function profile(document: ProjectDocument, id: BodyId) {
      const derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      return bodyProfile(derived.bodyRepresentations[id]!);
    }

    it('keeps the shoulder through Apply, a second resize, undo, redo, reopen and STEP', async () => {
      const { document, bodyId } = await counterbore();
      expect(await profile(document, bodyId)).toEqual(stepped(RECESS));
      const wall = (await adapter.syncDocument(document)).bodyRepresentations[
        bodyId
      ]!.topology!.faces.find(
        (f) =>
          f.geometry?.surfaceType === 'cylinder' &&
          Math.abs(f.geometry.diameter! - RECESS) < 1e-6
      )!;
      expect(wall.geometry!.featureType).toBe('through-hole');
      const operation: Extract<
        DirectEditOperation,
        { kind: 'resize-through-hole' }
      > = {
        kind: 'resize-through-hole',
        faceHash: wall.hash,
        ...(wall.reference ? { faceReference: wall.reference } : {}),
        sourceDiameter: wall.geometry!.diameter!,
        sourceAxisStart: wall.geometry!.axisStart!,
        sourceAxisEnd: wall.geometry!.axisEnd!,
        diameter: 12.5
      };
      const manager = new CommandManager(document);
      manager.execute(
        commandFactories.directEditBody({
          name: 'Resize Through Hole',
          targetBodyId: bodyId,
          operation
        })
      );
      expect(await profile(manager.document, bodyId)).toEqual(stepped(12.5));

      // A second drag of the same wall rewrites the feature in place.
      const featureId = manager.document.featureOrder.at(-1) as FeatureId;
      manager.execute(
        commandFactories.updateFeature(
          {
            featureId,
            data: {
              featureKind: 'direct-edit',
              operation: { ...operation, diameter: 14 }
            }
          },
          'Resize Through Hole'
        )
      );
      expect(await profile(manager.document, bodyId)).toEqual(stepped(14));

      manager.undo();
      expect(await profile(manager.document, bodyId)).toEqual(stepped(12.5));
      manager.undo();
      expect(await profile(manager.document, bodyId)).toEqual(stepped(RECESS));
      manager.redo();
      manager.redo();
      expect(await profile(manager.document, bodyId)).toEqual(stepped(14));

      const fresh = await createExactKernelAdapter();
      try {
        const reopened = JSON.parse(
          JSON.stringify(manager.document)
        ) as ProjectDocument;
        const replay = await fresh.syncDocument(reopened);
        expect(replay.warnings).toEqual([]);
        expect(bodyProfile(replay.bodyRepresentations[bodyId]!)).toEqual(
          stepped(14)
        );
        const step = await fresh.exportStep(reopened, [bodyId]);
        const imported = importStepBody(
          createProjectDocument('Round trip', toUserId('local')),
          {
            name: 'Stepped bore',
            artifactId: 'stepped-bore-step',
            sourceName: 'stepped-bore.step',
            stepText: step
          }
        );
        const roundTrip = await fresh.syncDocument(imported.document);
        expect(roundTrip.warnings).toEqual([]);
        const exported = bodyProfile(
          roundTrip.bodyRepresentations[imported.bodyId]!
        );
        // STEP carries the geometry in text, so it is held to 1e-6 mm.
        const expected = stepped(14);
        expect(exported.planes).toHaveLength(expected.planes.length);
        exported.planes.forEach((z, i) =>
          expect(z).toBeCloseTo(expected.planes[i]!, 6)
        );
        expect(exported.bores).toHaveLength(expected.bores.length);
        exported.bores.forEach((bore, i) =>
          bore.forEach((value, j) =>
            expect(value).toBeCloseTo(expected.bores[i]![j]!, 6)
          )
        );
      } finally {
        fresh.dispose();
      }
    });

    it('names only the real shoulder after widening, so a later edit of it resolves', async () => {
      const bored = await counterbore();
      // An unrelated Ø2 pocket 9 mm off axis whose floor lies on Z=3.76, the
      // plane the old overtravel moved the shoulder to. Lineage used to name
      // whatever face sat there as the shoulder, alongside the real one.
      const top = (
        await adapter.syncDocument(bored.document)
      ).bodyRepresentations[bored.bodyId]!.topology!.faces.find(
        (f) =>
          f.geometry?.surfaceType === 'plane' &&
          Math.abs(f.geometry.center.z - STOCK.height) < 1e-9
      )!;
      const pocketed = holeBody(bored.document, {
        name: 'Drain pocket',
        targetBodyId: bored.bodyId,
        faceHash: top.hash,
        faceReference: top.reference,
        style: 'simple',
        diameter: 2,
        depthMode: 'blind',
        depth: STOCK.height - 3.76,
        position: { u: 9, v: 0 },
        positionAnchor: 'centroid'
      });
      const bodyId = pocketed.bodyId;
      const before = (await adapter.syncDocument(pocketed.document))
        .bodyRepresentations[bodyId]!;
      const shoulderOf = (body: BodyRepresentation) =>
        body.topology!.faces.filter(
          (f) =>
            f.geometry?.surfaceType === 'plane' &&
            Math.abs(f.geometry.center.z - SHOULDER) < 1e-9 &&
            Math.abs(f.geometry.center.x) < 1e-6
        );
      const shoulder = shoulderOf(before)[0]!;
      expect(shoulder.reference?.lineageName).toBeDefined();
      const wall = before.topology!.faces.find(
        (f) =>
          f.geometry?.surfaceType === 'cylinder' &&
          Math.abs(f.geometry.diameter! - RECESS) < 1e-6
      )!;
      let document = directEditBody(pocketed.document, {
        name: 'Resize Through Hole',
        targetBodyId: bodyId,
        operation: {
          kind: 'resize-through-hole',
          faceHash: wall.hash,
          ...(wall.reference ? { faceReference: wall.reference } : {}),
          sourceDiameter: wall.geometry!.diameter!,
          sourceAxisStart: wall.geometry!.axisStart!,
          sourceAxisEnd: wall.geometry!.axisEnd!,
          diameter: 12.5
        }
      }).document;
      const widened = await adapter.syncDocument(document);
      expect(widened.warnings).toEqual([]);
      const named = widened.bodyRepresentations[bodyId]!.topology!.faces.filter(
        (f) =>
          f.reference?.producingFeatureId ===
            shoulder.reference!.producingFeatureId &&
          f.reference?.lineageName === shoulder.reference!.lineageName
      );
      expect(named).toHaveLength(1);
      expect(named[0]!.geometry!.center.z).toBeCloseTo(SHOULDER, 9);

      // A later depth edit of the shoulder, held by that reference.
      const g = named[0]!.geometry!;
      document = directEditBody(document, {
        name: 'Recess depth',
        targetBodyId: bodyId,
        operation: {
          kind: 'offset-face',
          faceHash: named[0]!.hash,
          faceReference: named[0]!.reference,
          sourceSurfaceType: 'plane',
          sourceArea: g.area,
          sourceCenter: g.center,
          sourceNormal: g.normal!,
          offset: 0.5
        }
      }).document;
      const deepened = await adapter.syncDocument(document);
      expect(deepened.warnings).toEqual([]);
      const planes = bodyProfile(deepened.bodyRepresentations[bodyId]!).planes;
      expect(planes).toContain(3.76);
      expect(planes).not.toContain(SHOULDER);
    });
  }
);
