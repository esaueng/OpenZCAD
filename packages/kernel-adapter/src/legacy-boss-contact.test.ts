import { expect, it, vi } from 'vitest';
import { resolveDirectEditFace } from './exact-direct-edit-ops';
import { claimReferenceRecapture } from './reference-recapture-slot';
import {
  faceFingerprint,
  faceFingerprintAtPerimeter,
  faceWitnessOf
} from './exact-witnesses';
import type { RemusKernel } from './remus-runtime';

// Independent of the installed kernel. Sample the closed-form rolling
// contact of the R17.5 boss and R2 round from feature 17. The expected
// lengths below were measured on the two real kernel versions.
function contact(t: number, offset: number) {
  const angle = ((t - 1) * Math.PI) / 2;
  const y = ((2 + 4 * Math.sin(angle)) * 17.5) / 19.5;
  return [offset + Math.sqrt(17.5 ** 2 - y ** 2), y, 4 * Math.cos(angle)];
}

function fixture(offset = 0) {
  const stations = Array.from({ length: 9 }, (_, i) => i / 8);
  const multiplicities = stations.map((t) => (t === 0 || t === 1 ? 4 : 2));
  const knots = stations.flatMap((t, i) =>
    Array<number>(multiplicities[i]!).fill(t)
  );
  const points = Array.from({ length: 18 }, (_, i) => contact(i / 17, offset));
  const weights = points.map(() => 1);
  // CircSection::half_angle uses the chord after world placement.
  const opposite = [offset + Math.sqrt(19.5 ** 2 - 4), 2, 2];
  const chord = Math.hypot(...points.at(-1)!.map((v, i) => v - opposite[i]!));
  const endWeight = Math.cos(Math.asin(chord / 4));
  const patch = {
    degreeU: 2,
    degreeV: 3,
    distinctKnotsU: [0, 1],
    distinctKnotsV: stations,
    multiplicitiesV: multiplicities,
    knotsV: knots,
    weights: [
      weights,
      weights.map((_, i) => (i === 0 ? 0.8 : endWeight)),
      weights
    ],
    controlPoints: [points, points, [...points.slice(0, -1), opposite]]
  };
  const faces = [1, 2];
  const span = [0, 1];
  const kernel = {
    getSolidFaces: () => Uint32Array.from(faces),
    getSurfaceType: (face: number) => (face === 2 ? 'bspline' : 'cylinder'),
    getFaceVertices: () => new Uint32Array(),
    faceArea: () => 10,
    getAnalyticSurfaceParams: () =>
      JSON.stringify({ origin: [offset, 0, 0], axis: [0, 0, 1], radius: 17.5 }),
    getFaceEdges: (face: number) =>
      face === 2 ? Uint32Array.of(11, 13) : Uint32Array.of(face + 10),
    getEdgeCurveType: () => 'BSPLINE_CURVE',
    getEdgeParamSpan: () => span,
    getNurbsCurveData: () =>
      JSON.stringify({ degree: 3, knots, weights, controlPoints: points }),
    getNurbsSurfaceData: () => JSON.stringify(patch),
    edgeLength: () => 5.9697173034584265,
    evaluateEdgeCurve: (_edge: number, t: number) => contact(t, offset)
  } as unknown as RemusKernel;
  const pick = {
    kind: 'resize-cylindrical-face',
    concavity: 'boss' as const,
    faceHash: faceFingerprintAtPerimeter(kernel, 1, 5.969687216084531)
  };
  const resolve = (
    overrides: Partial<Parameters<typeof resolveDirectEditFace>[3]> = {}
  ) =>
    resolveDirectEditFace(kernel, { solids: [7] }, 7, {
      ...pick,
      ...overrides
    });
  return { kernel, faces, patch, span, pick, resolve };
}

it('matches only the exact historical hash for a boss resize without changing current fingerprints', () => {
  const { kernel, pick, resolve } = fixture();
  const current = faceFingerprint(kernel, 1);
  expect(current).not.toBe(pick.faceHash);
  expect(resolve()).toEqual({ face: 1, viaLineage: false });
  expect(faceFingerprint(kernel, 1)).toBe(current);
  expect(resolve({ faceHash: current })).toEqual({
    face: 1,
    viaLineage: false
  });
  expect(() => resolve({ faceHash: pick.faceHash + 1 })).toThrow(
    /no longer exists/
  );
  expect(() => resolve({ kind: 'offset-face' })).toThrow(/no longer exists/);
  expect(() => resolve({ concavity: 'hole' })).toThrow(/no longer exists/);
});

it('rejects indistinguishable historical boss matches', () => {
  const { faces, resolve } = fixture();
  faces.push(3);
  expect(() => resolve()).toThrow(/ambiguous/);
});

it('does not borrow the perimeter of a subspan, seam fit or unrelated patch', () => {
  const { span, patch, resolve } = fixture();
  span[1] = 0.75;
  expect(() => resolve()).toThrow(/no longer exists/);
  span[1] = 1;
  patch.distinctKnotsV[1] = 0.1;
  expect(() => resolve()).toThrow(/no longer exists/);
  patch.distinctKnotsV[1] = 0.125;
  patch.weights[1]![0] = 1;
  expect(() => resolve()).toThrow(/no longer exists/);
  patch.weights[1]![0] = 0.8;
  patch.controlPoints[0] = [[2, 0, 0]];
  expect(() => resolve()).toThrow(/no longer exists/);
});

it('rejects a shared cubic whose neighboring patch no longer ends in a quarter circle', () => {
  const { patch, resolve } = fixture();
  patch.weights[1]![17] = 0.6;
  expect(() => resolve()).toThrow(/no longer exists/);
});

it('reports the current face witness under the historical hash for unit conversion', async () => {
  const { kernel, pick, resolve, faces } = fixture();
  const claim = claimReferenceRecapture()!;
  const noteFaceAlias = vi.fn();
  try {
    await claim.build(
      {
        fingerprintMap: (map) => map,
        resolveTopology: (reference, _candidates, _availability, resolve) =>
          resolve(reference),
        resolveProfile: (reference, _profiles, resolve) => resolve(reference),
        noteFaceAlias
      },
      async () => {
        resolve();
        expect(noteFaceAlias).toHaveBeenCalledWith(
          pick.faceHash,
          faceWitnessOf(kernel, 1)
        );
        faces.push(3);
        expect(() => resolve()).toThrow(/ambiguous/);
        expect(noteFaceAlias).toHaveBeenCalledTimes(1);
      }
    );
  } finally {
    claim.release();
  }
});

it('allows the endpoint chord rounding of a boss built 4096 units away', () => {
  const { patch, resolve } = fixture(4096);
  expect(patch.weights[1]!.at(-1)).toBeCloseTo(0.7071067811864846, 14);
  expect(resolve()).toEqual({ face: 1, viaLineage: false });
  patch.weights[1]![17] = 0.6;
  expect(() => resolve()).toThrow(/no longer exists/);
});
