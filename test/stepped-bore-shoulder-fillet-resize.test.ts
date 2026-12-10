import { describe, expect, it } from 'vitest';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { resizeThroughHole } from '../packages/kernel-adapter/src/exact-direct-edit-ops';
import {
  measureFaceGeometry,
  requireThroughHole
} from '../packages/kernel-adapter/src/exact-measure';

// The part from #2785: the #2135 stepped bore (Ø26 × 16 stock, a coaxial
// Ø7.5 through outlet and a Ø10.9 recess down to a planar shoulder at Z=4)
// with the concave corner between the recess wall and the shoulder rounded
// by R0.6. Resizing the recess wall used to rebuild only the wall: the round
// stayed at the old diameter with a flat ledge at Z=4.6 beside it.
const STOCK = { radius: 13, height: 16 };
const OUTLET = 7.5;
const RECESS = 10.9;
const SHOULDER = 4;
const ROUND = 0.6;

function cylinder(
  kernel: RemusKernel,
  diameter: number,
  z0: number,
  z1: number
) {
  return kernel.copyAndTransformSolid(
    kernel.makeCylinder(diameter / 2, z1 - z0),
    new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z0, 0, 0, 0, 1])
  );
}

/** The edges whose every tessellated point lies on the circle (z, r). */
function circleEdges(kernel: RemusKernel, solid: number, z: number, r: number) {
  return Array.from(kernel.getSolidEdges(solid)).filter((edge) => {
    const points = Array.from(kernel.tessellateEdge(edge, 1e-3));
    for (let i = 0; i < points.length; i += 3) {
      if (
        Math.abs(points[i + 2]! - z) > 1e-6 ||
        Math.abs(Math.hypot(points[i]!, points[i + 1]!) - r) > 1e-6
      ) {
        return false;
      }
    }
    return points.length > 0;
  });
}

function filletedStep(kernel: RemusKernel, roundedMouth = false) {
  let solid = kernel.makeCylinder(STOCK.radius, STOCK.height);
  solid = kernel.cut(solid, cylinder(kernel, OUTLET, -1, STOCK.height + 1));
  solid = kernel.cut(
    solid,
    cylinder(kernel, RECESS, SHOULDER, STOCK.height + 1)
  );
  const rims = [[SHOULDER, RECESS / 2]];
  if (roundedMouth) rims.push([STOCK.height, RECESS / 2]);
  for (const [z, r] of rims) {
    const rim = circleEdges(kernel, solid, z!, r!);
    expect(rim.length).toBeGreaterThan(0);
    solid = kernel.fillet(solid, Uint32Array.from(rim), ROUND);
  }
  expect(kernel.validateSolid(solid)).toBe(0);
  return solid;
}

function wallOf(kernel: RemusKernel, solid: number, diameter: number) {
  const faces = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
    const g = measureFaceGeometry(kernel, face);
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
  return resizeThroughHole(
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
}

const round = (value: number) => Math.round(value * 1e9) / 1e9;

/** Square-to-axis planes, bore walls bottom up, and tori, all exact. */
function profile(kernel: RemusKernel, solid: number) {
  const planes: number[] = [];
  const bores: [number, number, number][] = [];
  const tori: [number, number, number][] = [];
  for (const face of kernel.getSolidFaces(solid)) {
    const g = measureFaceGeometry(kernel, face);
    if (!g) continue;
    if (g.surfaceType === 'plane' && Math.abs(Math.abs(g.normal!.z) - 1) < 1e-9)
      planes.push(round(g.center.z));
    if (g.surfaceType === 'cylinder' && g.diameter! < 2 * STOCK.radius - 1e-6) {
      const [from, to] = [g.axisStart!.z, g.axisEnd!.z].sort((a, b) => a - b);
      bores.push([round(g.diameter!), round(from!), round(to!)]);
    }
    if (g.surfaceType === 'torus')
      tori.push([
        round(g.torusCenter!.z),
        round(g.majorRadius!),
        round(g.minorRadius!)
      ]);
  }
  return {
    planes: planes.sort((a, b) => a - b),
    bores: bores.sort((a, b) => a[1] - b[1]),
    tori
  };
}

/**
 * Material a concave round of size s adds in the corner of a radius-r wall
 * standing on a shoulder: the corner square less the quarter disc the
 * rolling ball sweeps, revolved about the axis (Pappus).
 */
function roundVolume(r: number, s: number) {
  const square = s * s * (r - s / 2);
  const quarter = ((Math.PI * s * s) / 4) * (r - s + (4 * s) / (3 * Math.PI));
  return 2 * Math.PI * (square - quarter);
}

/** Material a convex mouth round of size s takes off a radius-r bore's rim. */
function mouthVolume(r: number, s: number) {
  const square = s * s * (r + s / 2);
  const quarter = ((Math.PI * s * s) / 4) * (r + s - (4 * s) / (3 * Math.PI));
  return 2 * Math.PI * (square - quarter);
}

function expectedVolume(recess: number, outlet: number, roundedMouth: boolean) {
  return (
    Math.PI * STOCK.radius ** 2 * STOCK.height -
    Math.PI * (outlet / 2) ** 2 * SHOULDER -
    Math.PI * (recess / 2) ** 2 * (STOCK.height - SHOULDER) +
    roundVolume(recess / 2, ROUND) -
    (roundedMouth ? mouthVolume(recess / 2, ROUND) : 0)
  );
}

function expectFilletedStep(
  kernel: RemusKernel,
  solid: number,
  recess: number,
  { outlet = OUTLET, roundedMouth = false } = {}
) {
  expect(kernel.validateSolid(solid)).toBe(0);
  // The shoulder stays on Z=4 with no ledge at Z=4.6; the wall starts where
  // the round meets it, and the round keeps R0.6 on the new rim.
  const top = roundedMouth ? STOCK.height - ROUND : STOCK.height;
  const tori: [number, number, number][] = [
    [round(SHOULDER + ROUND), round(recess / 2 - ROUND), ROUND]
  ];
  if (roundedMouth) tori.push([round(top), round(recess / 2 + ROUND), ROUND]);
  const measured = profile(kernel, solid);
  measured.tori.sort((a, b) => a[0] - b[0]);
  expect(measured).toEqual({
    planes: [0, SHOULDER, STOCK.height],
    bores: [
      [outlet, 0, SHOULDER],
      [recess, round(SHOULDER + ROUND), round(top)]
    ],
    tori
  });
  expect(kernel.volume(solid, 1e-5)).toBeCloseTo(
    expectedVolume(recess, outlet, roundedMouth),
    6
  );
}

describe('resizing a stepped bore with a filleted shoulder (#2785)', () => {
  it('starts from the filleted stepped bore', () => {
    const kernel = new RemusKernel();
    try {
      expectFilletedStep(kernel, filletedStep(kernel), RECESS);
    } finally {
      kernel.free();
    }
  });

  it.each([
    ['widens', 12.5],
    ['widens', 11],
    ['narrows', 9]
  ])('%s the recess to Ø%s and keeps the R0.6 shoulder round', (_verb, to) => {
    const kernel = new RemusKernel();
    try {
      const resized = resize(kernel, filletedStep(kernel), RECESS, to);
      expect(resized.changed).toBe(true);
      expectFilletedStep(kernel, resized.solid, to);
    } finally {
      kernel.free();
    }
  });

  it('keeps the round through a second resize of the same wall', () => {
    const kernel = new RemusKernel();
    try {
      const once = resize(kernel, filletedStep(kernel), RECESS, 12.5).solid;
      expectFilletedStep(kernel, resize(kernel, once, 12.5, 14).solid, 14);
    } finally {
      kernel.free();
    }
  });

  it.each([12.5, 9])(
    'resizes a recess filleted at both its shoulder and its mouth to Ø%s',
    (to) => {
      const kernel = new RemusKernel();
      try {
        const solid = filletedStep(kernel, true);
        expectFilletedStep(kernel, solid, RECESS, { roundedMouth: true });
        const resized = resize(kernel, solid, RECESS, to);
        expectFilletedStep(kernel, resized.solid, to, { roundedMouth: true });
      } finally {
        kernel.free();
      }
    }
  );

  it('resizes the selected recess when a recess of the same size opens below', () => {
    const kernel = new RemusKernel();
    try {
      // A Ø10.9 counterbore from the bottom to Z=3 as well: after the round
      // is set aside both recess walls share the axis and the diameter, and
      // the lower one comes first in face order.
      let solid = filletedStep(kernel);
      solid = kernel.cut(solid, cylinder(kernel, RECESS, -1, 3));
      const walls = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
        const g = measureFaceGeometry(kernel, face);
        return (
          g?.surfaceType === 'cylinder' && Math.abs(g.diameter! - RECESS) < 1e-6
        );
      });
      expect(walls).toHaveLength(2);
      const upper = walls.find(
        (face) => measureFaceGeometry(kernel, face)!.center.z > SHOULDER
      )!;
      const source = requireThroughHole(kernel, solid, upper);
      const resized = resizeThroughHole(
        kernel,
        solid,
        upper,
        {
          kind: 'resize-through-hole',
          faceHash: 0,
          sourceDiameter: source.diameter,
          sourceAxisStart: source.axisStart,
          sourceAxisEnd: source.axisEnd,
          diameter: 12.5
        },
        {}
      );
      expect(kernel.validateSolid(resized.solid)).toBe(0);
      expect(profile(kernel, resized.solid)).toEqual({
        planes: [0, 3, SHOULDER, STOCK.height],
        bores: [
          [RECESS, 0, 3],
          [OUTLET, 3, SHOULDER],
          [12.5, round(SHOULDER + ROUND), STOCK.height]
        ],
        tori: [[round(SHOULDER + ROUND), round(12.5 / 2 - ROUND), ROUND]]
      });
    } finally {
      kernel.free();
    }
  });

  it('widens the outlet under the round without touching it', () => {
    const kernel = new RemusKernel();
    try {
      const resized = resize(kernel, filletedStep(kernel), OUTLET, 9);
      expectFilletedStep(kernel, resized.solid, RECESS, { outlet: 9 });
    } finally {
      kernel.free();
    }
  });

  it('refuses a recess too narrow to leave the round a shoulder to run onto', () => {
    const kernel = new RemusKernel();
    try {
      // Ø8: the round would need the shoulder out to Ø6.8, inside the Ø7.5
      // outlet, so there is no shoulder left for it.
      expect(() => resize(kernel, filletedStep(kernel), RECESS, 8)).toThrow(
        'R0.6 shoulder round does not fit a Ø8 hole'
      );
    } finally {
      kernel.free();
    }
  });
});
