import { expect, it } from 'vitest';
import { resolveDirectEditFace } from './exact-direct-edit-ops';
import { faceFingerprint, faceFingerprintAtPerimeter } from './exact-witnesses';
import type { RemusKernel } from './remus-runtime';

// Isolate the lookup from the kernel version installed by CI. A straight
// unit-speed probe makes every one of the historical chords exactly 1/512.
function fixture() {
  const stations = Array.from({ length: 9 }, (_, i) => i / 8);
  const multiplicities = stations.map((t) => (t === 0 || t === 1 ? 4 : 2));
  const knots = stations.flatMap((t, i) =>
    Array<number>(multiplicities[i]!).fill(t)
  );
  const points = Array.from({ length: 18 }, (_, i) => [1, 0, i / 17]);
  const weights = points.map(() => 1);
  const patch = {
    degreeU: 2,
    degreeV: 3,
    distinctKnotsU: [0, 1],
    distinctKnotsV: stations,
    multiplicitiesV: multiplicities,
    knotsV: knots,
    weights: [
      weights,
      weights.map((_, i) => (i === 0 ? 0.8 : Math.SQRT1_2)),
      weights
    ],
    controlPoints: [points, points, points]
  };
  const faces = [1, 2];
  const span = [0, 1];
  const kernel = {
    getSolidFaces: () => Uint32Array.from(faces),
    getSurfaceType: (face: number) => (face === 2 ? 'bspline' : 'cylinder'),
    getFaceVertices: () => new Uint32Array(),
    faceArea: () => 10,
    getAnalyticSurfaceParams: () =>
      '{"origin":[0,0,0],"axis":[0,0,1],"radius":1}',
    getFaceEdges: (face: number) =>
      face === 2 ? Uint32Array.of(11, 13) : Uint32Array.of(face + 10),
    getEdgeCurveType: () => 'BSPLINE_CURVE',
    getEdgeParamSpan: () => span,
    getNurbsCurveData: () =>
      JSON.stringify({ degree: 3, knots, weights, controlPoints: points }),
    getNurbsSurfaceData: () => JSON.stringify(patch),
    edgeLength: () => 1.00003,
    evaluateEdgeCurve: (_edge: number, t: number) => [1, 0, t]
  } as unknown as RemusKernel;
  const pick = {
    kind: 'resize-cylindrical-face',
    concavity: 'boss' as const,
    faceHash: faceFingerprintAtPerimeter(kernel, 1, 1)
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
