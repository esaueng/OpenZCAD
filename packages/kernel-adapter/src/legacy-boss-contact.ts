import type { RemusKernel } from './remus-runtime';
import { surfaceTypeOf } from './exact-sync-memo';
import { faceFingerprintAtPerimeter } from './exact-witnesses';

interface Contact {
  degree: number;
  knots: number[];
  weights: number[];
  controlPoints: number[][];
}

interface Corner {
  degreeU: number;
  degreeV: number;
  weights: number[][];
  controlPoints: number[][][];
  knotsV: number[];
  multiplicitiesV: number[];
  distinctKnotsU: number[];
  distinctKnotsV: number[];
}

// Remus computes cos(asin(chord / diameter)) from the placed endpoints.
// Near a quarter turn the absolute weight error is about 1/sqrt(2)
// times the relative chord error. Allow for rounding both coordinates
// before subtraction, capped so poorly resolved sections fail closed.
function endsInQuarterCircle(patch: Corner): boolean {
  const a = patch.controlPoints[0]!.at(-1)!;
  const b = patch.controlPoints[2]!.at(-1)!;
  const chord = Math.hypot(...a.map((x, i) => x - b[i]!));
  if (!(chord > 0)) return false;
  const scale = Math.max(Math.hypot(...a), Math.hypot(...b));
  const uncertainty = Number.EPSILON * (64 + 8 * (scale / chord));
  const weight = patch.weights[1]!.at(-1)!;
  return (
    Math.abs(weight - Math.SQRT1_2) <=
    Math.min(uncertainty, Math.sqrt(Number.EPSILON))
  );
}

/**
 * Remus #2361 replaced the 513-station linear boss contact with a cubic.
 * Only recognize the full first row of the adjacent smooth corner, with
 * the eight initial spans and their dyadic subdivisions. A split edge or
 * an extra seam station cannot use the old uniform parameterization.
 */
function isBossContact(
  kernel: RemusKernel,
  edge: number,
  neighbor: number
): boolean {
  if (kernel.getEdgeCurveType(edge) !== 'BSPLINE_CURVE') return false;
  const [a, b] = kernel.getEdgeParamSpan(edge);
  if (a !== 0 || b !== 1) return false;
  const curve = JSON.parse(kernel.getNurbsCurveData(edge)) as Contact;
  if (curve.degree !== 3 || !curve.weights.every((w) => w === 1)) return false;
  const patch = JSON.parse(kernel.getNurbsSurfaceData(neighbor)) as Corner;
  const m = patch.multiplicitiesV;
  const stations = patch.distinctKnotsV;
  return (
    patch.degreeU === 2 &&
    patch.degreeV === 3 &&
    patch.controlPoints.length === 3 &&
    patch.distinctKnotsU.join(',') === '0,1' &&
    m.length >= 9 &&
    m[0] === 4 &&
    m.at(-1) === 4 &&
    m.slice(1, -1).every((n) => n === 2) &&
    stations[0] === 0 &&
    stations.at(-1) === 1 &&
    stations.slice(1).every((t, i) => {
      const span = t - stations[i]!;
      return (
        span > 0 &&
        span <= 1 / 8 &&
        span === 2 ** Math.round(Math.log2(span)) &&
        Number.isInteger(t / span)
      );
    }) &&
    patch.weights[0]!.every((w) => w === 1) &&
    // The rational sections turn from a minor arc to a quarter circle.
    endsInQuarterCircle(patch) &&
    patch.weights[1]![0]! > patch.weights[1]!.at(-1)! &&
    patch.weights[1]![0]! < 1 &&
    patch.weights[2]!.every((w) => w === 1) &&
    JSON.stringify(curve.knots) === JSON.stringify(patch.knotsV) &&
    JSON.stringify(curve.controlPoints) ===
      JSON.stringify(patch.controlPoints[0])
  );
}

// Approximate the old lookup value only. The old edgeLength integrated
// the piecewise-linear speed by Simpson's rule over 50 intervals. Read
// the 512 chords it sampled from the cubic, leaving the actual edge intact.
function sampledLength(kernel: RemusKernel, edge: number): number {
  function speed(t: number): number {
    const i = Math.min(511, Math.floor(t * 512));
    const p = kernel.evaluateEdgeCurve(edge, i / 512);
    const q = kernel.evaluateEdgeCurve(edge, (i + 1) / 512);
    return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) * 512;
  }
  let length = 0;
  const h = 1 / 50;
  for (let i = 0; i < 50; i++) {
    const a = i * h;
    const b = a + h;
    length += (h / 6) * (speed(a) + 4 * speed((a + b) / 2) + speed(b));
  }
  return length;
}

export function legacyBossMatches(
  kernel: RemusKernel,
  solid: number,
  hash: number
): number[] {
  const faces = kernel.getSolidFaces(solid);
  const neighbors = new Map<number, number>();
  for (const face of faces) {
    if (surfaceTypeOf(kernel, face) !== 'bspline') continue;
    for (const edge of kernel.getFaceEdges(face)) neighbors.set(edge, face);
  }
  if (!neighbors.size) return [];
  const matches: number[] = [];
  for (const face of faces) {
    if (surfaceTypeOf(kernel, face) !== 'cylinder') continue;
    let perimeter = 0;
    let changed = false;
    for (const edge of kernel.getFaceEdges(face)) {
      const neighbor = neighbors.get(edge);
      if (neighbor !== undefined && isBossContact(kernel, edge, neighbor)) {
        perimeter += sampledLength(kernel, edge);
        changed = true;
      } else perimeter += kernel.edgeLength(edge);
    }
    if (
      changed &&
      Number.isFinite(perimeter) &&
      faceFingerprintAtPerimeter(kernel, face, perimeter) === hash
    )
      matches.push(face);
  }
  return matches;
}
