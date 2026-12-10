import { describe, expect, it } from 'vitest';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { resizeThroughHole } from '../packages/kernel-adapter/src/exact-direct-edit-ops';
import {
  measureFaceGeometry,
  requireThroughHole
} from '../packages/kernel-adapter/src/exact-measure';

// #2793: widening a bore wall runs the cutter past each end that is not held
// on a step: through a countersunk mouth to the body's full depth, or by a
// short overtravel. Both ran on into anything coaxial further along the axis,
// so a second plate's narrower bore beyond the gap was widened too. Only the
// selected wall (and the countersink it meets) may change.
const PLATE_RADIUS = 13;
const BORE = 10.9;
const WIDER = 12.5;
const UPPER_BORE = 7.5;
/** A 90° countersink from Ø14 at the lower plate's underside. */
const SINK = 14;

const moved = (x: number, z: number) =>
  new Float64Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1]);

const cylinder = (
  kernel: RemusKernel,
  diameter: number,
  z0: number,
  z1: number
) =>
  kernel.copyAndTransformSolid(
    kernel.makeCylinder(diameter / 2, z1 - z0),
    moved(0, z0)
  );

/**
 * Two Ø26 plates, the lower Z=0–`lower` and the upper `gap` above it and
 * 4 thick, joined by an outboard bracket that meets the lower plate below its
 * top face. The lower plate has a Ø10.9 bore (countersunk from below when
 * `countersunk`), the upper one a coaxial Ø7.5 bore.
 */
function plates(
  kernel: RemusKernel,
  {
    lower,
    gap,
    countersunk
  }: { lower: number; gap: number; countersunk: boolean }
) {
  const upperFrom = lower + gap;
  let solid = kernel.fuse(
    kernel.fuse(
      kernel.makeCylinder(PLATE_RADIUS, lower),
      kernel.copyAndTransformSolid(
        kernel.makeCylinder(PLATE_RADIUS, 4),
        moved(0, upperFrom)
      )
    ),
    kernel.copyAndTransformSolid(
      kernel.makeBox(5, 4, upperFrom + 4 - (lower - 1)),
      moved(10, lower - 1)
    )
  );
  solid = kernel.cut(solid, cylinder(kernel, BORE, -1, lower + gap / 2));
  solid = kernel.cut(
    solid,
    cylinder(kernel, UPPER_BORE, lower + gap / 2, upperFrom + 5)
  );
  if (countersunk) {
    const depth = (SINK - BORE) / 2;
    solid = kernel.cut(
      solid,
      kernel.copyAndTransformSolid(
        kernel.makeCone(SINK / 2 + 1, BORE / 2, depth + 1),
        moved(0, -1)
      )
    );
  }
  expect(kernel.validateSolid(solid)).toBe(0);
  return solid;
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

function cylinders(kernel: RemusKernel, solid: number): string[] {
  return Array.from(kernel.getSolidFaces(solid))
    .map((face) => measureFaceGeometry(kernel, face)!)
    .filter(
      (g) => g.surfaceType === 'cylinder' && g.diameter! < 2 * PLATE_RADIUS - 1
    )
    .map((g) => {
      const [from, to] = [g.axisStart!.z, g.axisEnd!.z]
        .sort((a, b) => a - b)
        .map(round);
      return `Ø${round(g.diameter!)} ${from}–${to}`;
    })
    .sort();
}

function widen(kernel: RemusKernel, solid: number, diameter = WIDER) {
  const face = Array.from(kernel.getSolidFaces(solid)).find((candidate) => {
    const g = measureFaceGeometry(kernel, candidate);
    return g?.surfaceType === 'cylinder' && Math.abs(g.diameter! - BORE) < 1e-6;
  })!;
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
      diameter
    },
    {}
  );
  expect(resized.changed).toBe(true);
  expect(kernel.validateSolid(resized.solid)).toBe(0);
  return resized.solid;
}

const area = (diameter: number) => Math.PI * (diameter / 2) ** 2;

/** Material a Ø12.5 bore takes from under a 90° Ø14 countersink, Z=0–`lower`. */
function countersunkRemoval(lower: number) {
  const r = WIDER / 2;
  const tip = (SINK - BORE) / 2; // the cone meets the Ø10.9 bore here
  const meets = SINK / 2 - r; // and the Ø12.5 bore here
  // ∫ π(r² − u²) du over the cone's radius u from Ø10.9/2 to r.
  const cone =
    Math.PI * (r * r * (r - BORE / 2) - (r ** 3 - (BORE / 2) ** 3) / 3);
  expect(tip - meets).toBeCloseTo(r - BORE / 2, 12);
  return cone + (area(WIDER) - area(BORE)) * (lower - tip);
}

describe('widening a bore stops before coaxial features beyond its ends (#2793)', () => {
  it.each([
    ['4 mm', 4],
    ['0.15 mm', 0.15]
  ])(
    'leaves the upper plate’s bore alone across a %s gap past a countersunk mouth',
    (_label, gap) => {
      const kernel = new RemusKernel();
      const solid = plates(kernel, { lower: 4, gap, countersunk: true });
      const upper = `Ø${UPPER_BORE} ${round(4 + gap)}–${round(8 + gap)}`;
      expect(cylinders(kernel, solid)).toEqual([`Ø${BORE} 1.55–4`, upper]);
      const volume = kernel.volume(solid, 1e-5);

      const resized = widen(kernel, solid);

      expect(cylinders(kernel, resized)).toEqual([`Ø${WIDER} 0.75–4`, upper]);
      expect(kernel.volume(resized, 1e-5)).toBeCloseTo(
        volume - countersunkRemoval(4),
        6
      );
    }
  );

  it('leaves the upper plate’s bore alone across a gap shorter than the overtravel', () => {
    // A 10 mm wall overtravels 0.2 mm; the upper plate starts 0.1 mm above.
    const kernel = new RemusKernel();
    const solid = plates(kernel, { lower: 10, gap: 0.1, countersunk: false });
    const upper = `Ø${UPPER_BORE} 10.1–14.1`;
    expect(cylinders(kernel, solid)).toEqual([`Ø${BORE} 0–10`, upper]);
    const volume = kernel.volume(solid, 1e-5);

    const resized = widen(kernel, solid);

    expect(cylinders(kernel, resized)).toEqual([`Ø${WIDER} 0–10`, upper]);
    expect(kernel.volume(resized, 1e-5)).toBeCloseTo(
      volume - (area(WIDER) - area(BORE)) * 10,
      6
    );
  });

  it('stops in the gap beside an off-axis countersink that breaks through the wall', () => {
    // A Ø5 bore with a 90° Ø7 countersink 10.4 mm off axis breaks out of
    // the upper plate's rim: a quadric trimmed by a curve Remus may measure
    // on its mesh. The shortened cut is checked by its regions, not by the
    // body's volume, so it is not refused.
    const kernel = new RemusKernel();
    let solid = plates(kernel, { lower: 10, gap: 0.1, countersunk: false });
    solid = kernel.cut(
      solid,
      kernel.copyAndTransformSolid(
        kernel.makeCylinder(2.5, 6),
        moved(-10.4, 9.1)
      )
    );
    solid = kernel.cut(
      solid,
      kernel.copyAndTransformSolid(
        kernel.makeCone(2.5, 4.5, 2),
        moved(-10.4, 12.1)
      )
    );
    expect(kernel.validateSolid(solid)).toBe(0);
    const before = cylinders(kernel, solid);
    expect(before).toContain(`Ø${BORE} 0–10`);
    expect(before).toContain(`Ø${UPPER_BORE} 10.1–14.1`);

    const resized = widen(kernel, solid);

    const after = cylinders(kernel, resized);
    expect(after).toEqual(
      before
        .map((entry) => (entry === `Ø${BORE} 0–10` ? `Ø${WIDER} 0–10` : entry))
        .sort()
    );
  });

  it('stops in a gap narrower than the regions’ tessellation tolerance', () => {
    // A 0.5 µm gap; Ø14.5 takes the whole Ø14 countersink, so the cutter
    // runs the body's full depth and must stop inside that gap.
    const kernel = new RemusKernel();
    const gap = 0.0005;
    const solid = plates(kernel, { lower: 4, gap, countersunk: true });
    const upper = `Ø${UPPER_BORE} 4.0005–8.0005`;
    expect(cylinders(kernel, solid)).toEqual([`Ø${BORE} 1.55–4`, upper]);
    const volume = kernel.volume(solid, 1e-5);

    const resized = widen(kernel, solid, 14.5);

    expect(cylinders(kernel, resized)).toEqual(['Ø14.5 0–4', upper]);
    // The Ø14.5 ring over the plate, less the countersink's hollow in it.
    const sinkHollow =
      Math.PI *
      ((SINK / 2) ** 3 / 3 -
        (BORE / 2) ** 3 / 3 -
        (BORE / 2) ** 2 * (SINK / 2 - BORE / 2));
    expect(kernel.volume(resized, 1e-5)).toBeCloseTo(
      volume - ((area(14.5) - area(BORE)) * 4 - sinkHollow),
      6
    );
  });
});

describe('widening one wall beside a groove (#2793)', () => {
  it('keeps the wall across the groove, which the wider bore does not reach', () => {
    // An R1 groove at Z=4 in a Ø10.9 bore through Ø26 × 16 stock bulges to
    // Ø12.9, past the new Ø12.5, so the material a Ø12.5 bore takes falls
    // into two regions: the selected upper wall's and the lower wall's. The
    // cutter stops inside the groove's hollow and the lower wall stays.
    const kernel = new RemusKernel();
    let solid = kernel.cut(
      kernel.makeCylinder(PLATE_RADIUS, 16),
      cylinder(kernel, BORE, -1, 17)
    );
    solid = kernel.cut(
      solid,
      kernel.copyAndTransformSolid(
        kernel.makeTorus(BORE / 2, 1, 64),
        moved(0, 4)
      )
    );
    expect(cylinders(kernel, solid)).toEqual([`Ø${BORE} 0–3`, `Ø${BORE} 5–16`]);
    const volume = kernel.volume(solid, 1e-5);
    const face = Array.from(kernel.getSolidFaces(solid)).find((candidate) => {
      const g = measureFaceGeometry(kernel, candidate);
      return (
        g?.surfaceType === 'cylinder' &&
        Math.abs(g.diameter! - BORE) < 1e-6 &&
        Math.abs(g.axisStart!.z - g.axisEnd!.z) > 10
      );
    })!;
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
        diameter: WIDER
      },
      {}
    );
    expect(kernel.validateSolid(resized.solid)).toBe(0);

    // The groove's profile meets the Ø12.5 wall where it is 0.8 from the bore.
    expect(cylinders(kernel, resized.solid)).toEqual([
      `Ø${BORE} 0–3`,
      `Ø${WIDER} 4.6–16`
    ]);
    // Simpson's rule over the groove's flank, Z=4.6–5, then the plain ring.
    const flank = (z: number) =>
      Math.PI *
      ((WIDER / 2) ** 2 - (BORE / 2 + Math.sqrt(1 - (z - 4) ** 2)) ** 2);
    const steps = 2000;
    const h = 0.4 / steps;
    let integral = flank(4.6) + flank(5);
    for (let index = 1; index < steps; index++)
      integral += (index % 2 ? 4 : 2) * flank(4.6 + index * h);
    integral *= h / 3;
    expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
      volume - integral - (area(WIDER) - area(BORE)) * 11,
      // The kernel integrates the torus to its 1e-5 tolerance.
      4
    );
  });
});
