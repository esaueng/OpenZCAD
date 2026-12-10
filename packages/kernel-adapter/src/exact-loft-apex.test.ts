import { describe, expect, it } from 'vitest';
import type { PlaneBasis } from '@openzcad/geometry';
import { RemusKernel } from './remus-runtime';
import {
  apexCapSpan,
  apexCapWarning,
  endsInApexVertex,
  sewLoftApex
} from './exact-loft-apex';

type Point3 = [number, number, number];

function square(
  kernel: RemusKernel,
  side: number,
  cx: number,
  cy: number,
  z: number
): number {
  const h = side / 2;
  return kernel.makePolygon(
    Float64Array.from([
      cx - h,
      cy - h,
      z,
      cx + h,
      cy - h,
      z,
      cx + h,
      cy + h,
      z,
      cx - h,
      cy + h,
      z
    ])
  );
}

function xyPlane(z: number): PlaneBasis {
  return {
    origin: { x: 0, y: 0, z },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 1, z: 0 },
    normal: { x: 0, y: 0, z: 1 }
  };
}

/** The #2326 reproduction: three offset squares, ruled, ending at a point. */
function issueSections(kernel: RemusKernel): Uint32Array {
  return Uint32Array.from([
    square(kernel, 32, 0, 0, 0),
    square(kernel, 24, 5, -4, 20),
    square(kernel, 16, 10, -8, 40)
  ]);
}

const APEX: Point3 = [13, -7, 54];

describe('loft apex vertex (#2326)', () => {
  it('measures the flat cap the pinned kernel leaves around the apex', () => {
    const kernel = new RemusKernel();
    const apexed = kernel.loftWithOptions(
      issueSections(kernel),
      JSON.stringify({ ruled: true, endPoint: APEX })
    );
    // The kernel rings the point with a 1e-6 mm square and has no vertex at
    // it, so the adapter must not take this build as a true apex.
    expect(endsInApexVertex(kernel, apexed, APEX)).toBe(false);
    expect(apexCapSpan(kernel, apexed, APEX)).toBeCloseTo(2e-6, 9);
  });

  it('sews the plain loft and exact triangles into a single apex vertex', () => {
    const kernel = new RemusKernel();
    const sections = issueSections(kernel);
    const plain = kernel.loft(sections);
    const plainVolume = kernel.volume(plain, 0.001);
    const sewn = sewLoftApex(
      kernel,
      plain,
      plainVolume,
      sections[2]!,
      xyPlane(40),
      APEX
    );
    expect(sewn).not.toBeNull();
    expect(endsInApexVertex(kernel, sewn!, APEX)).toBe(true);
    expect(apexCapSpan(kernel, sewn!, APEX)).toBe(0);
    // 13 faces: the start cap, 8 band faces and 4 triangles to the point.
    expect(kernel.getSolidFaces(sewn!)).toHaveLength(13);
    // The analytic point-ended control the issue cites.
    expect(kernel.volume(sewn!, 0.001)).toBeCloseTo(25_088, 6);
  });

  it('declines the rebuild when the closing section is not a face of the loft', () => {
    const kernel = new RemusKernel();
    const sections = issueSections(kernel);
    const plain = kernel.loft(sections);
    const stranger = square(kernel, 10, 0, 0, 40);
    expect(
      sewLoftApex(
        kernel,
        plain,
        kernel.volume(plain, 0.001),
        stranger,
        xyPlane(40),
        APEX
      )
    ).toBeNull();
  });

  it('says what the kernel cap is and how big', () => {
    expect(apexCapWarning(2e-6)).toContain('a flat cap 2.0e-6 mm across');
    expect(apexCapWarning(2e-6)).toContain('STEP export');
    expect(apexCapWarning(null)).toContain('with a flat cap around the point');
  });
});
