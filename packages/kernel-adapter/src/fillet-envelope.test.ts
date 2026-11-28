import { describe, expect, it, vi } from 'vitest';
import type { RemusKernel } from './remus-runtime';
import { applyEdgeModifier } from './exact-edge-modifiers';
import { certifyFilletEnvelope } from './fillet-envelope';

function fixture(maxX = 30) {
  const bounds = [0, 0, 0, 30, 18, 28];
  const free = vi.fn();
  const kernel = {
    boundingBox: (solid: number) =>
      solid === 1 ? bounds : [0, 0, 0, 30.000261736, 18, 28],
    filletWithEvolution: () => ({ result: { solid: 2 } }),
    validateSolidRelaxed: () => 0,
    edgeLength: () => 13,
    volume: (solid: number): number => (solid === 1 ? 15205 : 15181),
    getSolidFaces: (solid: number) => Uint32Array.of(solid === 1 ? 10 : 11),
    getSurfaceType: (face: number) => (face === 10 ? 'plane' : 'bspline'),
    checkpoint: vi.fn(() => 5),
    restore: vi.fn(),
    discardCheckpoint: vi.fn(),
    makeSheetBody: vi.fn(() => 7),
    sheetBoundingBox: () => [0, 0, 0, 30.000261736, 18, 28],
    tessellateFace: vi.fn(() => ({
      positions: Float64Array.of(0, 0, 0, maxX, 18, 28, 0, 18, 0),
      free
    }))
  };
  const run = () =>
    applyEdgeModifier(
      kernel as unknown as RemusKernel,
      1,
      [9],
      'fillet',
      1.5,
      undefined,
      () => {}
    );
  return { kernel, run, free };
}

it('accepts a valid trimmed fillet whose control hull crosses the source box', () => {
  const { kernel, run, free } = fixture();
  expect(run()).toBe(2);
  expect(kernel.tessellateFace).toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
  expect(kernel.restore).toHaveBeenCalledWith(5);
  expect(kernel.discardCheckpoint).toHaveBeenCalledWith(5);
});
it('still refuses a surface that really extends beyond the envelope', () => {
  expect(fixture(30.01).run()).toBeNull();
});
it('fails closed and restores temporary sheets when certification exceeds the work limit', () => {
  const { kernel, run } = fixture();
  kernel.tessellateFace.mockImplementation(() => {
    throw Error('work limit');
  });
  expect(run()).toBeNull();
  expect(kernel.restore).toHaveBeenCalledWith(5);
});
it('retains the volume-duplication guard after bounds certification', () => {
  const { kernel, run } = fixture();
  kernel.volume = (solid) => (solid === 1 ? 15205 : 30410);
  expect(run()).toBeNull();
});
it('retains the blend-band guard after bounds certification', () => {
  const { kernel, run } = fixture();
  kernel.getSurfaceType = () => 'plane';
  expect(run()).toBeNull();
});
it('does not certify unavailable older bindings', () => {
  const { kernel, run } = fixture();
  Reflect.deleteProperty(kernel, 'makeSheetBody');
  expect(run()).toBeNull();
});

describe('a loose plane, cylinder or cone is certified by its boundary (#2116)', () => {
  // Remus boxes a cylinder band with oblique ends past the band, and
  // `tessellateFace` meshes its untrimmed surface, so neither can say the
  // band is inside the body. Its edges can: they bound faces that are.
  const bounds = [0, 0, 0, 30, 18, 28];
  const inside = [0, 0, 0, 30, 18, 28];
  const loose = [0, -0.004, -0.028, 30.004, 18, 28.028];
  function looseBand(options: {
    surfaceType?: string;
    bandEdges?: number[];
    neighbourBox?: number[];
  }) {
    const edges: Record<number, number[]> = {
      1: [10, 11, 20],
      2: options.bandEdges ?? [10, 11, 12, 13],
      3: [12, 13, 21]
    };
    const sheets = new Map<number, number>();
    const tessellateFace = vi.fn(() => ({
      // The untrimmed surface, far outside the body.
      positions: Float64Array.of(0, -90, -300, 170, 40, 650, 0, 0, 0),
      free: vi.fn()
    }));
    const kernel = {
      getSolidFaces: () => Uint32Array.of(1, 2, 3),
      getFaceEdges: (face: number) => Uint32Array.from(edges[face]!),
      getSurfaceType: (face: number) =>
        face === 2 ? (options.surfaceType ?? 'cylinder') : 'plane',
      makeSheetBody: (faces: Uint32Array) => {
        const sheet = 100 + faces[0]!;
        sheets.set(sheet, faces[0]!);
        return sheet;
      },
      sheetBoundingBox: (sheet: number) => {
        const face = sheets.get(sheet)!;
        if (face === 2) return loose;
        return face === 3 ? (options.neighbourBox ?? inside) : inside;
      },
      tessellateFace,
      checkpoint: vi.fn(() => 5),
      restore: vi.fn(),
      discardCheckpoint: vi.fn()
    };
    return {
      kernel,
      tessellateFace,
      certify: () =>
        certifyFilletEnvelope(kernel as unknown as RemusKernel, 9, bounds, 3e-5)
    };
  }

  it('accepts a loosely boxed cylinder whose every edge bounds a face inside the body', () => {
    const { kernel, certify, tessellateFace } = looseBand({});
    expect(certify()).toBe(true);
    expect(tessellateFace).not.toHaveBeenCalled();
    expect(kernel.restore).toHaveBeenCalledWith(5);
    expect(kernel.discardCheckpoint).toHaveBeenCalledWith(5);
  });

  it.each(['plane', 'cone'])(
    'accepts a loosely boxed %s the same way',
    (surfaceType) => {
      expect(looseBand({ surfaceType }).certify()).toBe(true);
    }
  );

  it('does not certify by boundary a face that can bulge past its edges', () => {
    for (const surfaceType of ['bspline', 'sphere', 'torus']) {
      const { certify, tessellateFace } = looseBand({ surfaceType });
      expect(certify()).toBe(false);
      expect(tessellateFace).toHaveBeenCalledOnce();
    }
  });

  it('does not certify by boundary a band with an edge no other face proves', () => {
    // A seam, used by the band alone.
    const { certify, tessellateFace } = looseBand({
      bandEdges: [10, 11, 12, 13, 14]
    });
    expect(certify()).toBe(false);
    expect(tessellateFace).toHaveBeenCalledOnce();
  });

  it('does not certify by boundary a band whose neighbour is itself outside the body', () => {
    const { certify, tessellateFace } = looseBand({
      neighbourBox: [0, 0, 0, 30.01, 18, 28]
    });
    expect(certify()).toBe(false);
    expect(tessellateFace).toHaveBeenCalled();
  });
});
