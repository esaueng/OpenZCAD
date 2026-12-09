import { describe, expect, it } from 'vitest';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { resizeThroughHole } from '../packages/kernel-adapter/src/exact-direct-edit-ops';
import {
  measureFaceGeometry,
  requireThroughHole
} from '../packages/kernel-adapter/src/exact-measure';

// #2794: widening one wall of a bore that ends on a bead, a conical step down
// to a narrower bore, or a round on a shoulder's concave corner ran the
// cutter past the wall's end by its overtravel, and the full-depth fallback
// (or, beside a cone, the only cut) widened the whole hole: the bead, the
// cone, the round and the far wall were all cut away. The wall now stops
// exactly at its rim and every other face is left as it was.
const STOCK = { radius: 13, height: 16 };
const BORE = 10.9;
const WIDER = 12.5;

const at = (z: number) =>
  new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1]);

const cylinder = (
  kernel: RemusKernel,
  diameter: number,
  z0: number,
  z1: number
) =>
  kernel.copyAndTransformSolid(
    kernel.makeCylinder(diameter / 2, z1 - z0),
    at(z0)
  );

const stock = (kernel: RemusKernel) =>
  kernel.makeCylinder(STOCK.radius, STOCK.height);

/** Ø10.9 through bore with an R1 bead fused round it at Z=4 (walls Z=0–3, 5–16). */
function beadedBore(kernel: RemusKernel) {
  const bored = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  return kernel.fuse(
    bored,
    kernel.copyAndTransformSolid(kernel.makeTorus(BORE / 2, 1, 64), at(4))
  );
}

/** Ø7.5 to Z=4, a cone out to Ø10.9 at Z=5, then Ø10.9 to the top. */
function conicalStep(kernel: RemusKernel) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, 7.5, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, BORE, 5, 17));
  return kernel.cut(
    solid,
    kernel.copyAndTransformSolid(kernel.makeCone(7.5 / 2, BORE / 2, 1), at(4))
  );
}

/** #2785's part: Ø7.5 outlet, Ø10.9 recess to Z=4, R0.6 shoulder round. */
function roundedShoulder(kernel: RemusKernel) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, 7.5, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, BORE, 4, 17));
  const corner = Array.from(kernel.getSolidEdges(solid)).filter((edge) => {
    const points = kernel.tessellateEdge(edge, 1e-3);
    return (
      Math.abs(kernel.edgeLength(edge) - Math.PI * BORE) < 1e-6 &&
      Math.abs(points[2]! - 4) < 1e-9
    );
  });
  expect(corner).toHaveLength(1);
  return kernel.fillet(solid, Uint32Array.from(corner), 0.6);
}

/** Ø10.9 through bore with an R1 groove cut round it at Z=4. */
function groovedBore(kernel: RemusKernel) {
  const bored = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  return kernel.cut(
    bored,
    kernel.copyAndTransformSolid(kernel.makeTorus(BORE / 2, 1, 64), at(4))
  );
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** Every face's class, size and placement, and its area, to 1e-6. */
function facesOf(kernel: RemusKernel, solid: number): string[] {
  return Array.from(kernel.getSolidFaces(solid))
    .map((face) => {
      const g = measureFaceGeometry(kernel, face)!;
      const span =
        g.axisStart && g.axisEnd
          ? [g.axisStart.z, g.axisEnd.z].sort((a, b) => a - b).map(round)
          : [];
      return [
        g.surfaceType,
        g.diameter === undefined ? '' : round(g.diameter),
        round(g.center.z),
        span.join('–'),
        round(kernel.faceArea(face, 1e-4))
      ].join(' ');
    })
    .sort();
}

function wallOf(
  kernel: RemusKernel,
  solid: number,
  diameter: number,
  from: number
) {
  const faces = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
    const g = measureFaceGeometry(kernel, face);
    return (
      g?.surfaceType === 'cylinder' &&
      Math.abs(g.diameter! - diameter) < 1e-6 &&
      Math.abs(Math.min(g.axisStart!.z, g.axisEnd!.z) - from) < 1e-6
    );
  });
  expect(faces).toHaveLength(1);
  return faces[0]!;
}

function resize(
  kernel: RemusKernel,
  solid: number,
  wall: { diameter: number; from: number },
  diameter: number
) {
  const face = wallOf(kernel, solid, wall.diameter, wall.from);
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
      diameter
    },
    {}
  );
}

const ring = (outer: number, inner: number) =>
  Math.PI * ((outer / 2) ** 2 - (inner / 2) ** 2);

describe('widening a bore wall stops at a bead, cone or round at its end (#2794)', () => {
  it.each([
    // [case, part, wall [from, to], the face across its far end]
    ['the upper wall above a bead', beadedBore, [5, 16], 'torus'],
    ['the lower wall below a bead', beadedBore, [0, 3], 'torus'],
    ['the wall above a conical step down', conicalStep, [5, 16], 'cone'],
    [
      'the recess wall above a rounded shoulder',
      roundedShoulder,
      [4.6, 16],
      'torus'
    ]
  ] as const)(
    'widens %s to Ø12.5 and leaves every other face',
    (_name, part, [from, to], across) => {
      const kernel = new RemusKernel();
      const solid = part(kernel);
      const before = facesOf(kernel, solid);
      expect(before.some((face) => face.startsWith(across))).toBe(true);
      const volume = kernel.volume(solid, 1e-5);

      const resized = resize(kernel, solid, { diameter: BORE, from }, WIDER);

      expect(resized.changed).toBe(true);
      expect(kernel.validateSolid(resized.solid)).toBe(0);
      const after = facesOf(kernel, resized.solid);
      const length = to - from;
      // The wall itself: Ø12.5, exactly over its old span.
      const wall = `cylinder ${WIDER} ${round((from + to) / 2)} ${from}–${to} ${round(
        Math.PI * WIDER * length
      )}`;
      expect(after).toContain(wall);
      // The mouth it opens onto loses the ring between the radii; a flat ledge
      // the same size closes the step at the wall's held end.
      const mouth = to === STOCK.height ? STOCK.height : 0;
      const ledge = to === STOCK.height ? from : to;
      const mouthBefore = before.find((face) =>
        face.startsWith(`plane  ${mouth} `)
      )!;
      const expected = [
        ...before.filter(
          (face) =>
            face !== mouthBefore &&
            !face.startsWith(
              `cylinder ${BORE} ${round((from + to) / 2)} ${from}–${to} `
            )
        ),
        wall,
        `plane  ${mouth}  ${round(ring(2 * STOCK.radius, WIDER))}`,
        `plane  ${ledge}  ${round(ring(WIDER, BORE))}`
      ].sort();
      expect(after).toEqual(expected);
      // Exactly the ring over the wall's span is removed: nothing past its ends.
      expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
        volume - ring(WIDER, BORE) * length,
        6
      );
    }
  );

  it('does not hold a wall end on a groove, which is not a step in', () => {
    // A groove's torus bulges out past the wall, so the material just past
    // the wall's end is not at the wall's radius: that end keeps main's cut.
    const kernel = new RemusKernel();
    const resized = resize(
      kernel,
      groovedBore(kernel),
      { diameter: BORE, from: 5 },
      WIDER
    );
    expect(resized.held).toEqual({ start: false, end: false, steps: [] });
  });
});
