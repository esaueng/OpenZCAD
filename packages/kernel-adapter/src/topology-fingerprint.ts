import { GEOMETRY_LINEAR_TOLERANCE, type Vec3 } from '@openzcad/geometry';
import { fingerprintOfTopologySignature as fingerprintOfSignature } from '@openzcad/shared';
import { AdapterRefusal } from './adapter-refusal';
export { fingerprintOfSignature };

/**
 * Kernel-neutral topology identity (ADR-011).
 *
 * Both exact kernels persist face and edge references as FNV-1a hashes of the
 * signature strings built here, so a hash written under one kernel resolves
 * under the other. Every signature input must therefore be an exact geometric
 * quantity both kernels agree on bit-for-bit after quantization: analytic
 * lengths, vertex positions, curve evaluations — never tessellated
 * measurements, traversal ordinals, or parameterization-phase-dependent
 * samples (kernels seam and phase closed curves differently).
 *
 * The open-edge signature is byte-identical to the scheme Remus has always
 * persisted, so existing open-edge references keep their values. Closed edges
 * and faces changed format; the Remus adapter keeps resolving their legacy
 * hashes by registering both generations in its lookup maps.
 */

/** Direction components are quantized 1000× finer than coordinates. */
const AXIS_SCALE = 1000;

export function quantizeCoordinate(value: number): number {
  const quantized = Math.round(value / GEOMETRY_LINEAR_TOLERANCE);
  return Object.is(quantized, -0) ? 0 : quantized;
}

function quantizedDirectionComponents(
  direction: Vec3
): [number, number, number] {
  return [
    quantizeCoordinate(direction.x * AXIS_SCALE),
    quantizeCoordinate(direction.y * AXIS_SCALE),
    quantizeCoordinate(direction.z * AXIS_SCALE)
  ];
}

function shouldFlipDirection(direction: Vec3): boolean {
  for (const component of quantizedDirectionComponents(direction)) {
    if (component < 0) {
      return true;
    }
    if (component > 0) {
      return false;
    }
  }
  return false;
}

export function canonicalizeDirection(direction: Vec3): {
  direction: Vec3;
  flipped: boolean;
} {
  const flipped = shouldFlipDirection(direction);
  return {
    direction: flipped
      ? { x: -direction.x, y: -direction.y, z: -direction.z }
      : direction,
    flipped
  };
}

/**
 * A direction's sign is not stable across rebuilds or kernels; pick the
 * lexicographically positive representative.
 */
export function canonicalDirection(direction: Vec3): Vec3 {
  return canonicalizeDirection(direction).direction;
}

function quantizedPoint(point: Vec3): string {
  return `${quantizeCoordinate(point.x)},${quantizeCoordinate(point.y)},${quantizeCoordinate(point.z)}`;
}

function quantizedDirection(direction: Vec3): string {
  return quantizedDirectionComponents(direction).join(',');
}

export interface OpenEdgeSample {
  closed: false;
  /** Remus's curve-type vocabulary: LINE, CIRCLE, ELLIPSE, BSPLINE_CURVE. */
  curveType: string;
  length: number;
  endpoints: [Vec3, Vec3];
  midpoint: Vec3;
}

export interface ClosedEdgeSample {
  closed: true;
  curveType: string;
  length: number;
  /**
   * Mean of four samples equally spaced across the parameter domain — for a
   * full circle or ellipse this is exactly the curve's centre, independent of
   * where each kernel seams the curve or which phase its parameterization
   * starts at.
   */
  center: Vec3;
  /** Curve plane normal, already canonicalized; null when degenerate. */
  axis: Vec3 | null;
}

export type EdgeSample = OpenEdgeSample | ClosedEdgeSample;

export function edgeSignatureOf(sample: EdgeSample): string {
  if (sample.closed) {
    return [
      sample.curveType,
      quantizeCoordinate(sample.length),
      'C',
      quantizedPoint(sample.center),
      sample.axis ? quantizedDirection(sample.axis) : 'na'
    ].join(':');
  }
  const endpoints = [sample.endpoints[0], sample.endpoints[1]]
    .map((point) => [point.x, point.y, point.z])
    .sort((a, b) => {
      for (let index = 0; index < 3; index += 1) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) {
          return difference;
        }
      }
      return 0;
    });
  return [
    sample.curveType,
    quantizeCoordinate(sample.length),
    ...endpoints.flat().map(quantizeCoordinate),
    quantizeCoordinate(sample.midpoint.x),
    quantizeCoordinate(sample.midpoint.y),
    quantizeCoordinate(sample.midpoint.z)
  ].join(':');
}

export function edgeFingerprintOf(sample: EdgeSample): number {
  return fingerprintOfSignature(edgeSignatureOf(sample));
}

/**
 * R01 edge-vertex sources: which exact endpoint `end` names. End 0 is the one
 * whose quantized coordinates sort first by x, then y, then z — integers both
 * kernels agree on, so neither raw-coordinate noise nor a kernel's edge
 * orientation decides it. The returned point is the exact endpoint.
 */
export function edgeEndPoint(
  endpoints: readonly [Vec3, Vec3],
  end: 0 | 1
): Vec3 {
  const key = (point: Vec3) =>
    [point.x, point.y, point.z].map(quantizeCoordinate);
  const [a, b] = endpoints.map(key) as [number[], number[]];
  let order = 0;
  for (let index = 0; index < 3 && order === 0; index += 1) {
    order = Math.sign(a[index]! - b[index]!);
  }
  const first = order <= 0 ? endpoints[0] : endpoints[1];
  const second = order <= 0 ? endpoints[1] : endpoints[0];
  return end === 0 ? first : second;
}

/** Endpoint coincidence after quantization decides closedness identically on both kernels. */
export function isClosedEdge(start: Vec3, end: Vec3): boolean {
  return (
    quantizeCoordinate(start.x) === quantizeCoordinate(end.x) &&
    quantizeCoordinate(start.y) === quantizeCoordinate(end.y) &&
    quantizeCoordinate(start.z) === quantizeCoordinate(end.z)
  );
}

export interface FaceSample {
  /** Shared lowercase vocabulary: plane, cylinder, cone, sphere, torus, bspline. */
  surfaceType: string;
  /** Sum of unique boundary edge lengths — exact on both kernels. */
  perimeter: number;
  /** Analytic surface signature; empty for types without a shared reading. */
  analytic: string;
  /** Mean of unique boundary vertex positions; null for vertex-free faces. */
  centroid: Vec3 | null;
}

export function faceSignatureOf(sample: FaceSample): string {
  return [
    sample.surfaceType,
    'P',
    quantizeCoordinate(sample.perimeter),
    sample.analytic,
    sample.centroid ? quantizedPoint(sample.centroid) : 'nc'
  ].join(':');
}

export function faceFingerprintOf(sample: FaceSample): number {
  return fingerprintOfSignature(faceSignatureOf(sample));
}

/** The most perimeter quanta either side a window search ever visits. */
export const MAX_PERIMETER_WINDOW_STEPS = 10_000;

/**
 * Whether `hash` is this face's fingerprint with only its perimeter term
 * moved by at most `window` (document units). Every other term — surface
 * class, analytic signature, vertex centroid — is the face's own, so a match
 * proves the stored hash was written for this very face, measured when its
 * boundary edges summed to a slightly different length. The signatures are
 * built from the quantized perimeter integers directly, one per quantum in
 * the window, with the same layout `faceSignatureOf` uses.
 *
 * The search has a fixed bound whatever the inputs: at most
 * {@link MAX_PERIMETER_WINDOW_STEPS} quanta either side, and none at all
 * (no match) when the window is not a finite non-negative length or the
 * quantized perimeter plus or minus the window is not a safe integer, where
 * consecutive quanta would no longer be distinct numbers.
 */
export function faceFingerprintWithinPerimeterWindow(
  sample: FaceSample,
  hash: number,
  window: number
): boolean {
  if (!Number.isFinite(window) || window < 0) return false;
  const measured = quantizeCoordinate(sample.perimeter);
  const steps = Math.min(
    MAX_PERIMETER_WINDOW_STEPS,
    Math.ceil(window / GEOMETRY_LINEAR_TOLERANCE)
  );
  if (
    !Number.isSafeInteger(measured - steps) ||
    !Number.isSafeInteger(measured + steps)
  )
    return false;
  const head = `${sample.surfaceType}:P:`;
  const tail = `:${sample.analytic}:${
    sample.centroid ? quantizedPoint(sample.centroid) : 'nc'
  }`;
  for (let offset = -steps; offset <= steps; offset += 1) {
    if (fingerprintOfSignature(`${head}${measured + offset}${tail}`) === hash)
      return true;
  }
  return false;
}

/** Plane as canonical (normal, signed offset); sign-flips cancel jointly. */
export function planeAnalyticSignature(
  unitNormal: Vec3,
  offset: number
): string {
  const { direction: normal, flipped } = canonicalizeDirection(unitNormal);
  return `pl${quantizedDirection(normal)};d${quantizeCoordinate(flipped ? -offset : offset)}`;
}

/**
 * Cylinder as canonical axis + axis foot + radius. The foot (the axis point
 * nearest the origin) is stable even when the parametric origin slides along
 * the axis between rebuilds or kernels.
 */
export function cylinderAnalyticSignature(
  axisPoint: Vec3,
  unitAxis: Vec3,
  radius: number
): string {
  const axis = canonicalDirection(unitAxis);
  const along =
    axisPoint.x * axis.x + axisPoint.y * axis.y + axisPoint.z * axis.z;
  const foot = {
    x: axisPoint.x - along * axis.x,
    y: axisPoint.y - along * axis.y,
    z: axisPoint.z - along * axis.z
  };
  return `cy${quantizedDirection(axis)};ft${quantizedPoint(foot)};r${quantizeCoordinate(radius)}`;
}

/**
 * A missing hash in [1, count] is almost certainly a 1-based traversal
 * ordinal persisted by the pre-ADR-011 OpenCascade adapter; nothing may
 * stand in for it, however well a face matches the pick's measurements.
 */
export function isLegacyPositionalHash(
  hash: number,
  candidateCount: number
): boolean {
  return Number.isInteger(hash) && hash >= 1 && hash <= candidateCount;
}

/**
 * Fail-closed diagnostics for unresolved references. Hashes in [1, count]
 * are almost certainly 1-based traversal ordinals persisted by the pre-ADR-011
 * OpenCascade adapter; interpreting them positionally is exactly the silent
 * wrong-geometry failure this contract exists to prevent.
 */
export function unresolvedReferenceError(
  kind: 'edge' | 'face',
  hash: number,
  candidateCount: number,
  /** Why an upstream edit's carry of the pick was refused, when one was. */
  carryRefusal?: string
): Error {
  if (isLegacyPositionalHash(hash, candidateCount)) {
    return new AdapterRefusal(
      'reference_positional',
      `A selected ${kind} was saved by an older version of OpenZCAD that ` +
        `recorded positions instead of geometry. Re-select the ${kind}` +
        `${kind === 'edge' ? 's' : '(s)'} and re-create this feature.`
    );
  }
  // This feature was saved without stable references, so no parameter value
  // can bring the orphaned hash back — say what actually repairs it.
  return new AdapterRefusal(
    'reference_missing',
    `A selected ${kind} no longer exists. Re-select the ${kind}${kind === 'edge' ? 's' : '(s)'} and re-create this feature.`,
    undefined,
    carryRefusal
  );
}

export function ambiguousReferenceError(kind: 'edge' | 'face'): Error {
  return new AdapterRefusal(
    'reference_ambiguous',
    `A selected ${kind} is geometrically ambiguous.`
  );
}
