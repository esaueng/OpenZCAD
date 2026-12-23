/**
 * Face and body measurement over live kernel handles: area provenance,
 * face-geometry summaries for selection labels, and the through-hole
 * classification that gates validated direct edits. Read-only over the
 * kernel; the write half (resize/fill) stays with the adapter's direct-edit
 * methods.
 */
import type { RemusKernel } from './remus-runtime';
import type { Vec3 } from '@openzcad/geometry';
import type { FaceAreaProvenance, FaceGeometry } from '@openzcad/shared';
import { MEASUREMENT_DEFLECTION, faceWitnessOf } from './exact-witnesses';
import { faceVertexCentroid, isBlendFace } from './exact-brep';
import { cylinderAreaOf, surfaceTypeOf } from './exact-sync-memo';
import {
  planarFaceCentroid,
  planarFaceOuterCentroid
} from './exact-face-centroid';
import { topologyHashOfWitness } from './topology-lineage';
import {
  DIRECT_EDIT_TOLERANCE,
  FULL_REVOLUTION,
  GEOMETRY_EPSILON,
  add,
  cross,
  dot,
  finiteVec3,
  length,
  normalized,
  positiveFinite,
  scale,
  subtract
} from './exact-math';

/** Best-effort analytic measurements surfaced to the UI as FaceGeometry. */
/**
 * Analytic surface classes whose area comes back as a closed form.
 *
 * Measured against closed forms on the pinned build rather than assumed from
 * the presence of a deflection parameter: cylinder, sphere, cone and torus all
 * return at machine precision (rel ~1e-16). Anything not listed here is left
 * unclassified rather than guessed at, because a surface class this build has
 * not been measured on must not be advertised as exact.
 */
export const CLOSED_FORM_SURFACES = new Set([
  'cylinder',
  'sphere',
  'cone',
  'torus'
]);

/**
 * Planar boundary curves the kernel integrates exactly (Green's theorem over
 * the boundary, inner wires included). Ellipse, hyperbola and NURBS
 * boundaries keep the fixed 256-sample polygon fallback that no deflection
 * improves, so they stay 'sampled'.
 */
const EXACT_PLANAR_BOUNDARIES = new Set(['LINE', 'CIRCLE', 'PARABOLA']);

/**
 * Whether the face's area is exact.
 *
 * For a plane the answer is decided by its boundary: lines, circles and
 * parabolas integrate exactly, convex or not, while anything else is
 * inscribed with a fixed 256-point polygon. The check therefore stops at the
 * first boundary curve outside the exact set, and only planes pay for it at
 * all.
 */
export function measureAreaProvenance(
  kernel: RemusKernel,
  face: number,
  surfaceType: string
): FaceAreaProvenance | undefined {
  if (CLOSED_FORM_SURFACES.has(surfaceType)) {
    return 'exact';
  }
  if (surfaceType !== 'plane') {
    return undefined;
  }
  try {
    for (const edge of kernel.getFaceEdges(face)) {
      // getEdgeCurveType reports the analytic curve a NURBS edge represents,
      // but the kernel's exact integrator only runs on concrete curves, so
      // the storage has to agree before the area is called exact.
      if (
        !EXACT_PLANAR_BOUNDARIES.has(kernel.getEdgeCurveType(edge)) ||
        kernel.getEdgeNurbsData(edge) !== null
      ) {
        return 'sampled';
      }
    }
  } catch {
    // A face whose boundary cannot be walked is not one to make claims about.
    return undefined;
  }
  return 'exact';
}

/**
 * Face geometry already measured inside one {@link withFaceGeometryMemo}
 * scope. One body measurement used to read each face up to three times — its
 * published geometry, the imported-feature query's surface read, and the
 * opening inventory — and `faceArea` dominates each read.
 *
 * Only the listed handles are memoized: the faces of the solids being
 * measured, which exist before the scope opens and are never mutated in
 * place. Anything a recognizer allocates inside the scope (slab pieces,
 * probe results, handles a checkpoint restore may hand out again) is always
 * measured afresh, so a handle can never answer with another entity's
 * geometry.
 */
let faceGeometryMemo: {
  kernel: RemusKernel;
  faces: ReadonlySet<number>;
  measured: Map<number, FaceGeometry | undefined>;
} | null = null;

/**
 * Runs `measure` with {@link measureFaceGeometry} memoized for `faces` of
 * `kernel`. The scope is synchronous and closes on return or throw, so a
 * memo never outlives the measurement that opened it.
 */
export function withFaceGeometryMemo<T>(
  kernel: RemusKernel,
  faces: Iterable<number>,
  measure: () => T,
  measured = new Map<number, FaceGeometry | undefined>()
): T {
  const previous = faceGeometryMemo;
  faceGeometryMemo = { kernel, faces: new Set(faces), measured };
  try {
    return measure();
  } finally {
    faceGeometryMemo = previous;
  }
}

/**
 * The axis of a torus face, read off the surface when the kernel's analytic
 * parameters leave it out (the pinned build reports only centre and radii).
 *
 * Every point of a torus sits one minor radius along its normal from the
 * spine circle, and that circle lies in the plane square to the axis through
 * the centre. Sampled spine points therefore span that plane, and the axis
 * is their cross product. The sign is fixed so the largest component is
 * positive; callers compare axes up to sign. A patch too narrow to span the
 * plane, or any sample off the stated torus, leaves the axis unproven.
 */
function torusAxisFromSurface(
  kernel: RemusKernel,
  face: number,
  center: Vec3,
  majorRadius: number,
  minorRadius: number
): Vec3 | null {
  const tolerance = Math.max(majorRadius, minorRadius) * 1e-6;
  const spine: Vec3[] = [];
  try {
    const [uMin, uMax, vMin, vMax] = Array.from(kernel.getSurfaceDomain(face));
    if (![uMin, uMax, vMin, vMax].every(Number.isFinite)) return null;
    for (const s of [0.1, 0.5, 0.9]) {
      for (const t of [0.1, 0.5, 0.9]) {
        const u = uMin! + (uMax! - uMin!) * s;
        const v = vMin! + (vMax! - vMin!) * t;
        const point = finiteVec3(
          Array.from(kernel.evaluateSurface(face, u, v))
        );
        const rawNormal = finiteVec3(
          Array.from(kernel.evaluateSurfaceNormal(face, u, v))
        );
        const normal = rawNormal ? normalized(rawNormal) : null;
        if (!point || !normal) return null;
        // The normal's orientation follows the face, so try both sides.
        const onSpine = [1, -1]
          .map((sign) => add(point, scale(normal, sign * minorRadius)))
          .find(
            (candidate) =>
              Math.abs(length(subtract(candidate, center)) - majorRadius) <=
              tolerance
          );
        if (!onSpine) return null;
        spine.push(subtract(onSpine, center));
      }
    }
  } catch {
    return null;
  }
  let best: Vec3 | null = null;
  let bestLength = 0;
  for (let i = 0; i < spine.length; i++) {
    for (let j = i + 1; j < spine.length; j++) {
      const candidate = cross(spine[i]!, spine[j]!);
      const candidateLength = length(candidate);
      if (candidateLength > bestLength) {
        best = candidate;
        bestLength = candidateLength;
      }
    }
  }
  // Spine samples less than ~0.5° apart do not fix the plane well enough.
  if (!best || bestLength < majorRadius * majorRadius * 1e-2) return null;
  const axis = normalized(best)!;
  if (
    spine.some(
      (offset) => Math.abs(dot(offset, axis)) > Math.max(tolerance, 1e-9)
    )
  ) {
    return null;
  }
  const dominant = [axis.x, axis.y, axis.z].reduce((left, right) =>
    Math.abs(right) > Math.abs(left) ? right : left
  );
  return dominant < 0 ? scale(axis, -1) : axis;
}

export function measureFaceGeometry(
  kernel: RemusKernel,
  face: number
): FaceGeometry | undefined {
  const memo = faceGeometryMemo;
  if (!memo || memo.kernel !== kernel || !memo.faces.has(face)) {
    return measureFaceGeometryOnce(kernel, face);
  }
  // Callers decorate the record they get (blend and through-hole roles,
  // region keys), so every caller receives its own copy and the memo keeps
  // an untouched one.
  if (memo.measured.has(face)) {
    return structuredClone(memo.measured.get(face));
  }
  const geometry = measureFaceGeometryOnce(kernel, face);
  memo.measured.set(face, structuredClone(geometry));
  return geometry;
}

function measureFaceGeometryOnce(
  kernel: RemusKernel,
  face: number
): FaceGeometry | undefined {
  const surfaceType = surfaceTypeOf(kernel, face);
  const centroid = faceVertexCentroid(kernel, face);
  const areaProvenance = measureAreaProvenance(kernel, face, surfaceType);
  const geometry: FaceGeometry = {
    surfaceType,
    area:
      surfaceType === 'cylinder'
        ? cylinderAreaOf(kernel, face)
        : kernel.faceArea(face, MEASUREMENT_DEFLECTION),
    ...(areaProvenance ? { areaProvenance } : {}),
    center: centroid ?? { x: 0, y: 0, z: 0 }
  };
  if (surfaceType === 'plane') {
    try {
      const normal = kernel.getFaceNormal(face);
      geometry.normal = {
        x: normal[0]!,
        y: normal[1]!,
        z: normal[2]!
      };
      // The plane's own equation, n·x = d, completed here because it is
      // arithmetic on two values already in hand rather than a kernel call.
      // `center` is the mean of the face's vertices and every one of them lies
      // on the plane, so any affine combination of them does too — which makes
      // this exact, and makes an exact point-to-plane distance computable
      // without a kernel round trip.
      geometry.planeOffset =
        geometry.normal.x * geometry.center.x +
        geometry.normal.y * geometry.center.y +
        geometry.normal.z * geometry.center.z;
      // Last, and never inside anything the fields above depend on: the
      // centroid is one optional measurement, and it must not be able to cost
      // this face its normal or its plane equation.
      const measured = planarFaceCentroid(kernel, face, geometry.normal);
      if (measured) {
        geometry.centroid = measured.centroid;
        geometry.centroidProvenance = measured.provenance;
      }
      // Measured on its own: an inner loop that cannot be walked blanks the
      // area centroid but must not cost a hole its anchor (M01, v150).
      const outerCentroid = planarFaceOuterCentroid(
        kernel,
        face,
        geometry.normal
      );
      if (outerCentroid) {
        geometry.outerCentroid = outerCentroid;
      }
    } catch {
      // NURBS-backed planes have no analytic normal; leave both unset. These
      // are exactly the imported-STEP faces a raw pick tends to land on, so
      // the absence is load-bearing rather than incidental.
    }
    return geometry;
  }
  if (
    surfaceType !== 'cylinder' &&
    surfaceType !== 'sphere' &&
    surfaceType !== 'torus' &&
    surfaceType !== 'cone'
  ) {
    return geometry;
  }
  let parameters: unknown;
  try {
    parameters = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    return geometry;
  }
  const record = (parameters ?? {}) as Record<string, unknown>;
  if (surfaceType === 'torus') {
    const center = finiteVec3(record.center);
    const rawAxis = finiteVec3(record.axis);
    const axis = rawAxis ? normalized(rawAxis) : null;
    const majorRadius = positiveFinite(
      record.majorRadius ?? record.major_radius
    );
    const minorRadius = positiveFinite(
      record.minorRadius ?? record.minor_radius
    );
    if (center && majorRadius !== null && minorRadius !== null) {
      geometry.torusCenter = center;
      geometry.majorRadius = majorRadius;
      geometry.minorRadius = minorRadius;
      const provenAxis =
        axis ??
        torusAxisFromSurface(kernel, face, center, majorRadius, minorRadius);
      if (provenAxis) {
        geometry.axis = provenAxis;
      }
    }
    return geometry;
  }
  if (surfaceType === 'cone') {
    const apex = finiteVec3(record.apex);
    const rawAxis = finiteVec3(record.axis);
    const axis = rawAxis ? normalized(rawAxis) : null;
    const halfAngle = positiveFinite(
      record.halfAngle ?? record.half_angle ?? record.semiAngle
    );
    if (apex && axis && halfAngle !== null && halfAngle < Math.PI / 2) {
      geometry.apex = apex;
      geometry.axis = axis;
      geometry.halfAngle = halfAngle;
    }
    return geometry;
  }
  const radius = positiveFinite(record.radius);
  if (surfaceType === 'sphere') {
    // The corner patch a vertex blend leaves behind is a sphere of the blend
    // radius. It has no axis, so the radius is all that carries over.
    if (radius !== null) {
      geometry.radius = radius;
      geometry.diameter = radius * 2;
      // I01: the exact centre, for tracing the sphere's outline.
      const sphereCenter = finiteVec3(record.center);
      if (sphereCenter) geometry.sphereCenter = sphereCenter;
    }
    return geometry;
  }
  const origin = finiteVec3(record.origin);
  const rawAxis = finiteVec3(record.axis);
  const axis = rawAxis ? normalized(rawAxis) : null;
  if (!origin || !axis || radius === null) {
    return geometry;
  }
  geometry.radius = radius;
  geometry.diameter = radius * 2;
  const domain = Array.from(kernel.getSurfaceDomain(face));
  if (domain.length === 4 && domain.every(Number.isFinite)) {
    const axialMin = Math.min(domain[2]!, domain[3]!);
    const axialMax = Math.max(domain[2]!, domain[3]!);
    geometry.axisStart = {
      x: origin.x + axis.x * axialMin,
      y: origin.y + axis.y * axialMin,
      z: origin.z + axis.z * axialMin
    };
    geometry.axisEnd = {
      x: origin.x + axis.x * axialMax,
      y: origin.y + axis.y * axialMax,
      z: origin.z + axis.z * axialMax
    };
    geometry.axialLength = axialMax - axialMin;
  }
  return geometry;
}

/** A cylindrical face the kernel has proven to be an open internal bore. */
export interface ThroughHoleGeometry extends FaceGeometry {
  radius: number;
  diameter: number;
  axisStart: Vec3;
  axisEnd: Vec3;
  axialLength: number;
  featureType: 'through-hole';
  editableDimension: 'diameter';
}

export type ThroughHoleClassification =
  { status: 'through-hole' } | { status: 'refused'; message: string };

/** Point-in-solid classification, treating any kernel failure as unknown. */
export function classifySolidPoint(
  kernel: RemusKernel,
  solid: number,
  point: Vec3
): 'inside' | 'outside' | 'boundary' | 'unknown' {
  let classification: string;
  try {
    classification = kernel.classifyPoint(
      solid,
      point.x,
      point.y,
      point.z,
      DIRECT_EDIT_TOLERANCE
    );
  } catch {
    return 'unknown';
  }
  return classification === 'inside' ||
    classification === 'outside' ||
    classification === 'boundary'
    ? classification
    : 'unknown';
}

/** Reuse one exact interior and one exterior axis witness per immutable solid. */
export function boreAxisMeasurement(kernel: RemusKernel, solid: number) {
  let interior: Vec3 | undefined;
  let exterior: Vec3 | undefined;
  const matches = (point: Vec3, previous: Vec3 | undefined) =>
    previous !== undefined &&
    Object.is(point.x, previous.x) &&
    Object.is(point.y, previous.y) &&
    Object.is(point.z, previous.z);

  return (center: Vec3) => {
    if (matches(center, interior)) return false;
    if (matches(center, exterior)) return true;
    const result = classifySolidPoint(kernel, solid, center);
    if (result === 'inside') interior = { ...center };
    if (result === 'outside') exterior = { ...center };
    return result === 'outside';
  };
}

/** An outward-facing cylinder is likely to fail a radial material witness. */
function facesAwayFromAxis(
  kernel: RemusKernel,
  face: number,
  domain: number[],
  center: Vec3
): boolean {
  try {
    const u = domain[0]!;
    const v = domain[2]! * 0.5 + domain[3]! * 0.5;
    const point = finiteVec3(Array.from(kernel.evaluateSurface(face, u, v)));
    const normal = finiteVec3(
      Array.from(kernel.evaluateSurfaceNormal(face, u, v))
    );
    return !!point && !!normal && dot(subtract(point, center), normal) > 0;
  } catch {
    return false;
  }
}

/**
 * Decide whether a cylindrical face is a through-hole: an internal bore that
 * opens at both ends, as opposed to a blind pocket or an external wall.
 *
 * A hollow tube's bore and its outer wall can share an empty axis and two
 * open ends. The radial probes distinguish them by measuring material just
 * outside the cylindrical wall. Publication uses the oriented surface normal
 * to choose which probes to run first.
 *
 * A case that cannot be settled is refused by name rather than guessed at.
 */
export function classifyThroughHoleFace(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: FaceGeometry | undefined,
  publicationAxisTest?: (center: Vec3) => boolean
): ThroughHoleClassification {
  if (!geometry) {
    return refuseThroughHole('The selected face could not be measured.');
  }
  if (geometry.surfaceType !== 'cylinder') {
    return refuseThroughHole(
      `The selected face is a ${geometry.surfaceType} surface, not a cylindrical through-hole.`
    );
  }
  const { axisStart, axisEnd } = geometry;
  if (
    geometry.radius === undefined ||
    geometry.diameter === undefined ||
    !axisStart ||
    !axisEnd ||
    geometry.axialLength === undefined
  ) {
    return refuseThroughHole(
      'The selected cylindrical face has no analytic axis, so it cannot be measured as a through-hole.'
    );
  }
  const domain = Array.from(kernel.getSurfaceDomain(face));
  if (
    domain.length !== 4 ||
    !domain.every(Number.isFinite) ||
    Math.abs(Math.abs(domain[1]! - domain[0]!) - FULL_REVOLUTION) > 1e-5
  ) {
    return refuseThroughHole(
      'The selected face covers only part of its cylinder, so it is not a complete through-hole bore.'
    );
  }
  const axis = normalized(subtract(axisEnd, axisStart));
  if (!axis || geometry.axialLength <= GEOMETRY_EPSILON) {
    return refuseThroughHole(
      'The selected cylindrical face has a degenerate axis.'
    );
  }

  // The same probe distance OpenCascade uses to step off each end of the bore.
  const axialProbe = Math.max(
    DIRECT_EDIT_TOLERANCE * 10,
    geometry.radius * 0.02,
    geometry.axialLength * 0.01
  );
  const center = scale(add(axisStart, axisEnd), 0.5);
  const openAxis = publicationAxisTest
    ? publicationAxisTest(center)
    : classifySolidPoint(kernel, solid, center) === 'outside';
  if (!openAxis) {
    return refuseThroughHole(
      'The selected cylindrical face encloses material along its axis, so it is a boss rather than a hole.'
    );
  }
  const endsOpen = () =>
    classifySolidPoint(
      kernel,
      solid,
      subtract(axisStart, scale(axis, axialProbe))
    ) === 'outside' &&
    classifySolidPoint(
      kernel,
      solid,
      add(axisEnd, scale(axis, axialProbe))
    ) === 'outside';
  const closedEnd = () =>
    refuseThroughHole(
      'The selected cylindrical face does not open at both ends, so it is a blind pocket rather than a through-hole.'
    );
  // Orientation selects the order of independent publication probes. Only
  // exact point classifications decide whether this face is a through-hole.
  const wallFirst =
    publicationAxisTest && facesAwayFromAxis(kernel, face, domain, center);
  if (!wallFirst && !endsOpen()) return closedEnd();

  // Radial probe: far enough off the wall for the kernel to resolve which side
  // of it the point sits on, and small enough that any real wall still
  // contains it. Sampling four bearings rather than one keeps a single
  // intersecting feature from deciding the answer on its own.
  const radialProbe = Math.max(
    DIRECT_EDIT_TOLERANCE * 100,
    geometry.radius * 1e-3
  );
  const reference =
    Math.abs(axis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const bearingU = normalized(cross(reference, axis));
  if (!bearingU) {
    return refuseThroughHole(
      'The selected cylindrical face has no measurable radial direction.'
    );
  }
  const bearingV = cross(axis, bearingU);
  let insideCount = 0;
  let outsideCount = 0;
  for (const turn of [0, 0.25, 0.5, 0.75]) {
    const angle = turn * FULL_REVOLUTION;
    const offset = geometry.radius + radialProbe;
    const material = classifySolidPoint(
      kernel,
      solid,
      add(
        center,
        add(
          scale(bearingU, Math.cos(angle) * offset),
          scale(bearingV, Math.sin(angle) * offset)
        )
      )
    );
    if (material === 'inside') insideCount += 1;
    else if (publicationAxisTest) {
      // Publication only needs a positive proof. A single failed bearing
      // rules that out. Explicit edits still diagnose the whole wall below.
      return refuseThroughHole(
        'The cylindrical wall lacks material at a radial probe.'
      );
    } else if (material === 'outside') outsideCount += 1;
  }
  if (insideCount === 4) {
    if (wallFirst && !endsOpen()) return closedEnd();
    return { status: 'through-hole' };
  }
  if (outsideCount === 4) {
    return refuseThroughHole(
      'The selected cylindrical face has material only on its inside, so it is an external wall rather than a bore.'
    );
  }
  return refuseThroughHole(
    'The selected cylindrical face is not surrounded by material around its whole circumference, so it cannot be classified as a through-hole.'
  );
}

/** Face measurements plus the editable feature semantics the UI offers. */
export function measureOwnedFaceGeometry(
  kernel: RemusKernel,
  solid: number,
  face: number,
  onBlendRegion?: (region: BlendRegionMeasurement) => void,
  onMeasurement?: (geometry: FaceGeometry | undefined) => void,
  publicationAxisTest?: (center: Vec3) => boolean
): FaceGeometry | undefined {
  const geometry = measureFaceGeometry(kernel, face);
  onMeasurement?.(geometry);
  if (!geometry) {
    return undefined;
  }
  if (isBlendFace(kernel, solid, face)) {
    geometry.featureType = 'blend';
    const blendRadius =
      geometry.surfaceType === 'torus'
        ? geometry.minorRadius
        : geometry.surfaceType === 'cylinder'
          ? geometry.radius
          : undefined;
    if (blendRadius !== undefined) {
      geometry.blendRadius = blendRadius;
      const region = measureBlendRegion(kernel, solid, face);
      if (
        region &&
        Math.abs(region.radius - blendRadius) <=
          Math.max(blendRadius * 1e-5, 1e-9)
      ) {
        geometry.editableDimension = 'blendRadius';
        geometry.blendRegionFaceCount = region.faces.length;
        // The published `blendRegionKey` names the region by its members'
        // ADR-011 hashes, never by their kernel arena handles: a checkpoint
        // restore plus suffix replay allocates different handles than a cold
        // rebuild of identical geometry, and the fresh-build publication
        // oracle (H02) compares the two. Callers that publish or re-prove
        // the geometry own the key, because only they know every member's
        // stable hash; the region's member handles are handed back here.
        onBlendRegion?.(region);
      }
    }
  } else if (
    geometry.surfaceType === 'cylinder' &&
    classifyThroughHoleFace(kernel, solid, face, geometry, publicationAxisTest)
      .status === 'through-hole'
  ) {
    geometry.featureType = 'through-hole';
    geometry.editableDimension = 'diameter';
  }
  return geometry;
}

/**
 * How the kernel words a face integral it refuses to answer: the display
 * text of its `CheckError::IntegrationFailed`, for example "unresolved torus
 * band: a hole winds a period" (esaueng/remus#2854).
 */
const FACE_INTEGRATION_REFUSAL = 'check: integration did not converge: ';

/**
 * Whether `error` is the kernel saying it cannot measure a face, rather than
 * failing. The package gives this refusal no code, only its message, so it
 * is matched on a plain `Error` whose text starts with the kernel's own
 * wording for a failed integral. A stale or invalid handle, a freed kernel,
 * a bad argument, a WASM trap (`WebAssembly.RuntimeError`) and a cancelled
 * build all read differently and stay errors.
 */
export function isFaceMeasurementRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'Error' &&
    error.message.startsWith(FACE_INTEGRATION_REFUSAL)
  );
}

/**
 * `measure()` for a face about to be published, or undefined where the
 * kernel refuses to measure that face: a face with no measurement is drawn,
 * picked and named as before, and must not cost the document its other
 * faces and bodies. Only for publishing or describing a face. Whoever needs
 * the measurement to decide something calls `measureFaceGeometry` and fails.
 */
export function publishableFaceGeometry(
  measure: () => FaceGeometry | undefined
): FaceGeometry | undefined {
  try {
    return measure();
  } catch (error) {
    if (isFaceMeasurementRefusal(error)) return undefined;
    throw error;
  }
}

export interface BlendCarrierSnapshot {
  surfaceClass: 'torus' | 'cylinder';
  radius: number;
  center: Vec3;
  axis: Vec3;
}

export interface BlendRegionMeasurement {
  faces: number[];
  radius: number;
}

/**
 * The published identity of a blend region: its member faces' ADR-011
 * hashes, sorted. Hashes are functions of the exact witnesses, so the key
 * is identical in every arena and every rebuild of the same geometry —
 * unlike kernel handles, which a checkpoint restore renumbers.
 */
export function blendRegionKeyOfHashes(hashes: readonly number[]): string {
  return `blend:${[...hashes].sort((left, right) => left - right).join(',')}`;
}

/**
 * Compute a region key straight from the kernel by measuring each member's
 * witness. The cold path (direct-edit reproof) uses this; the publication
 * path reuses the hashes the measurement loop already computed. Fails closed
 * to `null` when any member has no exact witness.
 */
export function blendRegionKeyOfFaces(
  kernel: RemusKernel,
  members: readonly number[]
): string | null {
  if (members.length === 0) {
    return null;
  }
  const hashes: number[] = [];
  for (const member of members) {
    try {
      hashes.push(topologyHashOfWitness('face', faceWitnessOf(kernel, member)));
    } catch {
      return null;
    }
  }
  return blendRegionKeyOfHashes(hashes);
}

/** Read one exact kernel grouping proof without trusting JS-side adjacency. */
export function measureBlendRegion(
  kernel: RemusKernel,
  solid: number,
  face: number
): BlendRegionMeasurement | null {
  try {
    const value: unknown = JSON.parse(kernel.getBlendRegion(solid, face));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    const candidate = value as { faces?: unknown; radius?: unknown };
    if (
      !Array.isArray(candidate.faces) ||
      candidate.faces.length === 0 ||
      typeof candidate.radius !== 'number' ||
      !Number.isFinite(candidate.radius) ||
      candidate.radius <= 0
    ) {
      return null;
    }
    const faces = candidate.faces.filter(
      (handle): handle is number =>
        typeof handle === 'number' &&
        Number.isSafeInteger(handle) &&
        handle >= 0 &&
        handle <= 0xffff_ffff
    );
    if (
      faces.length !== candidate.faces.length ||
      new Set(faces).size !== faces.length ||
      !faces.includes(face)
    ) {
      return null;
    }
    faces.sort((left, right) => left - right);
    return { faces, radius: candidate.radius };
  } catch {
    // Older pins and unsupported analytic regions both fail closed here.
    return null;
  }
}

/** Exact analytic identity used to authorize and re-check a blend edit. */
export function blendCarrierSnapshot(
  geometry: FaceGeometry | undefined
): BlendCarrierSnapshot | null {
  if (geometry?.featureType !== 'blend' || geometry.blendRadius === undefined) {
    return null;
  }
  if (
    geometry.surfaceType === 'torus' &&
    geometry.torusCenter &&
    geometry.axis
  ) {
    return {
      surfaceClass: 'torus',
      radius: geometry.blendRadius,
      center: geometry.torusCenter,
      axis: geometry.axis
    };
  }
  if (
    geometry.surfaceType === 'cylinder' &&
    geometry.axisStart &&
    geometry.axisEnd
  ) {
    const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
    if (!axis) {
      return null;
    }
    return {
      surfaceClass: 'cylinder',
      radius: geometry.blendRadius,
      center: scale(add(geometry.axisStart, geometry.axisEnd), 0.5),
      axis
    };
  }
  return null;
}

export interface BlendRegionSnapshot extends BlendCarrierSnapshot {
  regionKey: string;
  faceCount: number;
}

/**
 * Re-prove a recorded blend seed, its carrier, and region — and, when a
 * source radius is given, that the band still has it. A lineage-resolved
 * seed passes no radius: its identity is proven by role, and the band's
 * current radius is what the edit then works from.
 */
export function requireBlendRegion(
  kernel: RemusKernel,
  solid: number,
  face: number,
  sourceRadius?: number
): BlendRegionSnapshot {
  let members: readonly number[] | null = null;
  const geometry = measureOwnedFaceGeometry(kernel, solid, face, (region) => {
    members = region.faces;
  });
  const carrier = blendCarrierSnapshot(geometry);
  // The key is recomputed from the members' exact witnesses, so a reproof in
  // any arena names the region exactly as the publication pass did.
  const regionKey = members ? blendRegionKeyOfFaces(kernel, members) : null;
  if (
    !carrier ||
    geometry?.editableDimension !== 'blendRadius' ||
    geometry.blendRegionFaceCount === undefined ||
    !regionKey ||
    members!.length !== geometry.blendRegionFaceCount
  ) {
    throw new Error(
      'Selected face is not a proven constant-radius analytic blend region.'
    );
  }
  if (
    sourceRadius !== undefined &&
    Math.abs(carrier.radius - sourceRadius) >
      Math.max(sourceRadius * 1e-5, 1e-9)
  ) {
    throw new Error(
      'The selected blend no longer matches its recorded radius.'
    );
  }
  return {
    ...carrier,
    regionKey,
    faceCount: geometry.blendRegionFaceCount
  };
}

/**
 * Re-validate that the resolved face is still the through-hole the operation
 * was recorded against. A rebuild that drifted must fail here rather than
 * resize whichever face happened to inherit the fingerprint.
 */
export function requireThroughHole(
  kernel: RemusKernel,
  solid: number,
  face: number,
  sourceDiameter?: number,
  sourceAxisStart?: Vec3,
  sourceAxisEnd?: Vec3
): ThroughHoleGeometry {
  const geometry = measureFaceGeometry(kernel, face);
  const classification = classifyThroughHoleFace(kernel, solid, face, geometry);
  if (classification.status !== 'through-hole' || !geometry) {
    throw new Error(
      classification.status === 'refused'
        ? classification.message
        : 'Selected face is not a complete through-hole cylinder.'
    );
  }
  geometry.featureType = 'through-hole';
  geometry.editableDimension = 'diameter';
  const hole = geometry as ThroughHoleGeometry;
  if (
    sourceDiameter !== undefined &&
    Math.abs(hole.diameter - sourceDiameter) >
      Math.max(DIRECT_EDIT_TOLERANCE, sourceDiameter * 1e-6)
  ) {
    throw new Error(
      'Selected face no longer matches its recorded source diameter.'
    );
  }
  if (sourceAxisStart && sourceAxisEnd) {
    const axisTolerance = Math.max(
      DIRECT_EDIT_TOLERANCE,
      hole.axialLength * 1e-6,
      hole.radius * 1e-6
    );
    const sameDirection =
      length(subtract(hole.axisStart, sourceAxisStart)) <= axisTolerance &&
      length(subtract(hole.axisEnd, sourceAxisEnd)) <= axisTolerance;
    const reversedDirection =
      length(subtract(hole.axisStart, sourceAxisEnd)) <= axisTolerance &&
      length(subtract(hole.axisEnd, sourceAxisStart)) <= axisTolerance;
    if (!sameDirection && !reversedDirection) {
      throw new Error(
        'Selected face no longer matches its recorded hole axis.'
      );
    }
  }
  return hole;
}
export function refuseThroughHole(message: string): ThroughHoleClassification {
  return { status: 'refused', message };
}
