import { describe, expect, it } from 'vitest';
import { RemusKernel } from './remus-runtime';
import {
  apexCapWarning,
  apexVertices,
  endsInApex,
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

/** The #2326 reproduction: three offset squares, ruled, ending at a point. */
function issueSections(kernel: RemusKernel): Uint32Array {
  return Uint32Array.from([
    square(kernel, 32, 0, 0, 0),
    square(kernel, 24, 5, -4, 20),
    square(kernel, 16, 10, -8, 40)
  ]);
}

const APEX: Point3 = [13, -7, 54];

function sew(kernel: RemusKernel, sections: Uint32Array, apex: Point3) {
  const plain = kernel.loft(sections);
  const sewn = sewLoftApex(
    kernel,
    plain,
    kernel.volume(plain, 0.001),
    sections[sections.length - 1]!,
    apex
  );
  return { plain, sewn };
}

describe('loft apex vertex (#2326)', () => {
  it('measures the flat cap the pinned kernel leaves around the apex', () => {
    const kernel = new RemusKernel();
    const sections = issueSections(kernel);
    const apexed = kernel.loftWithOptions(
      sections,
      JSON.stringify({ ruled: true, endPoint: APEX })
    );
    // The kernel rings the point with a 1e-6 mm square and has no vertex at
    // it, so the adapter must not take this build as a true apex.
    const near = apexVertices(kernel, apexed, kernel.loft(sections), APEX);
    expect(near).toHaveLength(4);
    expect(endsInApex(near, APEX)).toBe(false);
    expect(apexCapWarning(near)).toContain('a flat cap 2.0e-6 mm across');
    expect(apexCapWarning([])).toContain('a flat cap instead of a vertex');
  });

  it('sews the plain loft and exact triangles into a single apex vertex', () => {
    const kernel = new RemusKernel();
    const { plain, sewn } = sew(kernel, issueSections(kernel), APEX);
    expect(sewn).not.toBeNull();
    expect(endsInApex(apexVertices(kernel, sewn!, plain, APEX), APEX)).toBe(
      true
    );
    // 13 faces: the start cap, 8 band faces and 4 triangles to the point.
    expect(kernel.getSolidFaces(sewn!)).toHaveLength(13);
    // The analytic point-ended control the issue cites.
    expect(kernel.volume(sewn!, 0.001)).toBeCloseTo(25_088, 6);
  });

  it('tells the apex apart from a section corner just beneath it', () => {
    // The closing 8 x 8 square has a corner at (4, 4, 10), 5e-5 mm under the
    // point: inside the cap search radius, but a corner, not the apex.
    const kernel = new RemusKernel();
    const apex: Point3 = [4, 4, 10.00005];
    const sections = Uint32Array.from([
      square(kernel, 4, 0, 0, 0),
      square(kernel, 8, 0, 0, 10)
    ]);
    const { plain, sewn } = sew(kernel, sections, apex);
    expect(sewn).not.toBeNull();
    expect(apexVertices(kernel, sewn!, plain, apex)).toHaveLength(1);
    const apexed = kernel.loftWithOptions(
      sections,
      JSON.stringify({ ruled: true, endPoint: apex })
    );
    expect(apexCapWarning(apexVertices(kernel, apexed, plain, apex))).toContain(
      'a flat cap 2.0e-6 mm across'
    );
  });

  it('declines an apex behind the closing face', () => {
    // A 2e-6 mm thick run with the point far below it: the triangles would
    // pass back through the body, and an unsigned volume cannot tell.
    const kernel = new RemusKernel();
    const sections = Uint32Array.from([
      square(kernel, 8, 0, 0, 0),
      square(kernel, 4, 0, 0, 0.000002)
    ]);
    expect(sew(kernel, sections, [0, 0, -500_000]).sewn).toBeNull();
  });

  it('declines the rebuild when the closing section is not a face of the loft', () => {
    const kernel = new RemusKernel();
    const sections = issueSections(kernel);
    const stranger = square(kernel, 10, 0, 0, 40);
    const plain = kernel.loft(sections);
    expect(
      sewLoftApex(kernel, plain, kernel.volume(plain, 0.001), stranger, APEX)
    ).toBeNull();
  });
});
