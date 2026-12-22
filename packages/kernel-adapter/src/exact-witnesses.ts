/**
 * ADR-011 identity sampling over live Remus handles: edge/face fingerprints,
 * kernel-neutral witnesses, and fingerprint-indexed handle lookup. These are
 * the read-only bridge between kernel handles and the persisted topology
 * identity contracts in `topology-fingerprint`.
 */
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import type { RemusKernel } from './remus-runtime';
import type { Vec3 } from '@openzcad/geometry';
import type {
  EdgeWitnessV1,
  FaceWitnessV1,
  QuantizedTopologyPoint
} from '@openzcad/shared';
import {
  canonicalizeDirection,
  cylinderAnalyticSignature,
  edgeFingerprintOf,
  faceFingerprintOf,
  isClosedEdge,
  planeAnalyticSignature,
  quantizeCoordinate,
  type EdgeSample
} from './topology-fingerprint';
import { faceVertexCentroid } from './exact-brep';
import {
  cross,
  dot,
  finiteVec3,
  normalized,
  pointAt,
  quantizeEdgeCoordinate,
  scale,
  subtract
} from './exact-math';
import { canonicalDirection } from './topology-fingerprint';
import {
  topologyHashOfWitness,
  type FaceTopologyResolutionCandidate,
  type TopologyLineageIdentity
} from './topology-lineage';
import {
  nurbsSurfaceParityOf,
  surfaceTypeOf,
  syncReadMemoFor
} from './exact-sync-memo';
import { referenceRecaptureHooks } from './reference-recapture-slot';
import { formerAxisCornerMean } from './legacy-axis-corner';

/** Chord tolerance for identity sampling; mirrors the display default. */
export { MEASUREMENT_DEFLECTION };

/**
 * Sample the ADR-011 edge identity quantities from a Remus edge.
 *
 * The sampling below deliberately reads the RAW curve domain via
 * `getEdgeCurveParameters`, not the trimmed `getEdgeParamSpan`. These
 * samples feed the persisted FNV-1a edge identity, so switching domains
 * would change stored hashes and break existing references. Pinned by
 * `exact-witnesses.test.ts`; do not "fix" this call site without a
 * persisted-format migration.
 */
export function edgeSampleOf(kernel: RemusKernel, edge: number): EdgeSample {
  const vertices = Array.from(kernel.getEdgeVertices(edge));
  const start = pointAt(vertices, 0);
  const end = pointAt(vertices, 3);
  const curveType = kernel.getEdgeCurveType(edge);
  const length = kernel.edgeLength(edge);
  const domain = Array.from(kernel.getEdgeCurveParameters(edge));
  const first = domain[0] ?? 0;
  const span = (domain[1] ?? 1) - first;
  if (!isClosedEdge(start, end)) {
    return {
      closed: false,
      curveType,
      length,
      endpoints: [start, end],
      midpoint: pointAt(
        Array.from(kernel.evaluateEdgeCurve(edge, first + span / 2)),
        0
      )
    };
  }
  const center = { x: 0, y: 0, z: 0 };
  for (let sample = 0; sample < 4; sample += 1) {
    const point = Array.from(
      kernel.evaluateEdgeCurve(edge, first + (span * sample) / 4)
    );
    center.x += (point[0] ?? 0) / 4;
    center.y += (point[1] ?? 0) / 4;
    center.z += (point[2] ?? 0) / 4;
  }
  const tangentA = pointAt(
    Array.from(kernel.evaluateEdgeCurveD1(edge, first)),
    3
  );
  const tangentB = pointAt(
    Array.from(kernel.evaluateEdgeCurveD1(edge, first + span / 4)),
    3
  );
  const axis = normalized(cross(tangentA, tangentB));
  return {
    closed: true,
    curveType,
    length,
    center,
    axis: axis ? canonicalDirection(axis) : null
  };
}

export function edgeFingerprint(kernel: RemusKernel, edge: number): number {
  return edgeFingerprintOf(edgeSampleOf(kernel, edge));
}

/**
 * The pre-ADR-011 Remus scheme: closed curves hashed their seam vertex and
 * mid-parameter point, both of which depend on Remus's parameterization
 * phase. Persisted documents still hold these values, so resolution maps
 * register them alongside the kernel-neutral fingerprint. (For open edges the
 * two schemes produce identical signatures.)
 *
 * The midpoint below deliberately reads the RAW curve domain via
 * `getEdgeCurveParameters`, not the trimmed `getEdgeParamSpan`, for the same
 * reason: the signature is persisted, so the domain is frozen. Pinned by
 * `exact-witnesses.test.ts`; do not "fix" this call site without a
 * persisted-format migration.
 */
export function legacyEdgeFingerprint(kernel: RemusKernel, edge: number): number {
  const vertices = Array.from(kernel.getEdgeVertices(edge));
  const endpoints = [vertices.slice(0, 3), vertices.slice(3, 6)].sort(
    (a, b) => {
      for (let index = 0; index < 3; index += 1) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) {
          return difference;
        }
      }
      return 0;
    }
  );
  const domain = Array.from(kernel.getEdgeCurveParameters(edge));
  const midpoint = Array.from(
    kernel.evaluateEdgeCurve(edge, ((domain[0] ?? 0) + (domain[1] ?? 1)) / 2)
  );
  const signature = [
    kernel.getEdgeCurveType(edge),
    quantizeEdgeCoordinate(kernel.edgeLength(edge)),
    ...endpoints.flat().map(quantizeEdgeCoordinate),
    ...midpoint.map(quantizeEdgeCoordinate)
  ].join(':');
  let hash = 2166136261;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  return unsigned === 0 ? 1 : unsigned;
}

export function registerHandle(
  map: Map<number, number[]>,
  hash: number,
  handle: number
): void {
  const handles = map.get(hash) ?? [];
  handles.push(handle);
  map.set(hash, handles);
}

export function edgeHandlesByFingerprint(
  kernel: RemusKernel,
  solid: number
): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const edge of kernel.getSolidEdges(solid)) {
    // Three schemes, registered together because a persisted selection may
    // hold any of them. The witness hash is the one `BodyTopology` publishes
    // and therefore the one a user's selection actually stores; registering
    // it is not redundant with the fingerprint, because the two order an open
    // edge's endpoints by different keys — `edgeSignatureOf` sorts the raw
    // coordinates and `edgeWitnessOf` sorts the quantized ones. They agree
    // until two endpoints tie after quantization on the leading axis, which
    // is exactly what a partial revolve produces: its cut-plane edges sit at
    // a numerical zero of ~1e-16, so 2 of a 90 degree wedge's 12 edges hashed
    // one way when published and another way when resolved, and were
    // unselectable for every downstream feature.
    for (const hash of new Set([
      edgeFingerprint(kernel, edge),
      legacyEdgeFingerprint(kernel, edge),
      topologyHashOfWitness('edge', edgeWitnessOf(kernel, edge))
    ])) {
      registerHandle(result, hash, edge);
    }
  }
  const hooks = referenceRecaptureHooks();
  return hooks
    ? hooks.fingerprintMap(result, {
        kind: 'edge',
        witnessOf: (handle) => edgeWitnessOf(kernel, handle),
        hashOf: (scheme, handle) =>
          scheme === 'witness'
            ? topologyHashOfWitness('edge', edgeWitnessOf(kernel, handle))
            : scheme === 'fingerprint'
              ? edgeFingerprint(kernel, handle)
              : scheme === 'legacy'
                ? legacyEdgeFingerprint(kernel, handle)
                : undefined
      })
    : result;
}

export function analyticParamsSignature(kernel: RemusKernel, face: number): string {
  let parameters: unknown;
  try {
    parameters = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    return '';
  }
  if (!parameters || typeof parameters !== 'object') {
    return '';
  }
  const record = parameters as Record<string, unknown>;
  const parts: string[] = [];
  const origin = finiteVec3(record.origin);
  const axis = finiteVec3(record.axis);
  if (axis) {
    const unit = normalized(axis);
    if (unit) {
      // Canonical sign: a surface's axis may flip between rebuilds.
      const canonical = canonicalDirection(unit);
      parts.push(
        `ax${quantizeEdgeCoordinate(canonical.x * 1000)}` +
          `,${quantizeEdgeCoordinate(canonical.y * 1000)}` +
          `,${quantizeEdgeCoordinate(canonical.z * 1000)}`
      );
      if (origin) {
        // The axis foot (origin projected onto the axis-orthogonal plane
        // through zero) is stable even when the parametric origin slides
        // along the axis between rebuilds.
        const along =
          origin.x * canonical.x +
          origin.y * canonical.y +
          origin.z * canonical.z;
        parts.push(
          `ft${quantizeEdgeCoordinate(origin.x - along * canonical.x)}` +
            `,${quantizeEdgeCoordinate(origin.y - along * canonical.y)}` +
            `,${quantizeEdgeCoordinate(origin.z - along * canonical.z)}`
        );
      }
    }
  }
  for (const key of ['radius', 'majorRadius', 'minorRadius', 'semiAngle']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      parts.push(`${key[0]}${quantizeEdgeCoordinate(value)}`);
    }
  }
  return parts.join(':');
}

/**
 * Geometric fingerprint of a face (ADR-011): surface class, quantized
 * boundary perimeter, canonical analytic parameters for planes and cylinders,
 * and the boundary vertex centroid — all exact quantities both kernels agree
 * on, unlike the tessellated area the previous scheme used. Stable across
 * identical rebuilds; any real geometry change moves it, so face-referencing
 * features fail closed instead of editing the wrong face (the same contract
 * ADR-008/ADR-010 establish for edges).
 */
export function faceFingerprint(kernel: RemusKernel, face: number): number {
  let perimeter = 0;
  for (const edge of kernel.getFaceEdges(face)) {
    perimeter += kernel.edgeLength(edge);
  }
  return faceFingerprintAtPerimeter(kernel, face, perimeter);
}

/** Reuse the entire ADR-011 signature for a historical perimeter reading. */
export function faceFingerprintAtPerimeter(
  kernel: RemusKernel,
  face: number,
  perimeter: number
): number {
  const surfaceType = surfaceTypeOf(kernel, face);
  let analytic = '';
  let parameters: unknown;
  try {
    parameters = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    parameters = null;
  }
  const record = (parameters ?? {}) as Record<string, unknown>;
  if (surfaceType === 'plane') {
    const rawNormal = finiteVec3(record.normal);
    const normal = rawNormal ? normalized(rawNormal) : null;
    const offset = record.d;
    if (normal && typeof offset === 'number' && Number.isFinite(offset)) {
      analytic = planeAnalyticSignature(normal, offset);
    }
  } else if (surfaceType === 'cylinder') {
    const origin = finiteVec3(record.origin);
    const rawAxis = finiteVec3(record.axis);
    const axis = rawAxis ? normalized(rawAxis) : null;
    const radius = record.radius;
    if (
      origin &&
      axis &&
      typeof radius === 'number' &&
      Number.isFinite(radius)
    ) {
      analytic = cylinderAnalyticSignature(origin, axis, radius);
    }
  }
  return faceFingerprintOf({
    surfaceType,
    perimeter,
    analytic,
    centroid: faceVertexCentroid(kernel, face)
  });
}

export function quantizedPoint(point: Vec3): QuantizedTopologyPoint {
  return [
    quantizeCoordinate(point.x),
    quantizeCoordinate(point.y),
    quantizeCoordinate(point.z)
  ];
}

export function quantizedDirectionOf(direction: Vec3): QuantizedTopologyPoint | null {
  const unit = normalized(direction);
  if (!unit) {
    return null;
  }
  const canonical = canonicalDirection(unit);
  return [
    quantizeCoordinate(canonical.x * 1000),
    quantizeCoordinate(canonical.y * 1000),
    quantizeCoordinate(canonical.z * 1000)
  ];
}

/**
 * The edge's ADR-011 witness. Inside a sync memo it is measured at most once
 * per handle and shared (see `exact-sync-memo.ts`); witnesses are immutable
 * values, so callers must not mutate the record they get.
 */
export function edgeWitnessOf(kernel: RemusKernel, edge: number): EdgeWitnessV1 {
  const memo = syncReadMemoFor(kernel);
  if (!memo) return measureEdgeWitness(kernel, edge);
  let witness = memo.edgeWitnesses.get(edge);
  if (!witness) {
    witness = measureEdgeWitness(kernel, edge);
    memo.recordEdgeWitness(edge, witness);
  }
  return witness;
}

function measureEdgeWitness(kernel: RemusKernel, edge: number): EdgeWitnessV1 {
  const sample = edgeSampleOf(kernel, edge);
  if (sample.closed) {
    return {
      curveType: sample.curveType,
      length: quantizeCoordinate(sample.length),
      closed: true,
      center: quantizedPoint(sample.center),
      axis: sample.axis ? quantizedDirectionOf(sample.axis) : null
    };
  }
  const endpoints = sample.endpoints.map(quantizedPoint).sort((left, right) => {
    for (let index = 0; index < 3; index += 1) {
      const difference = left[index]! - right[index]!;
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  }) as [QuantizedTopologyPoint, QuantizedTopologyPoint];
  return {
    curveType: sample.curveType,
    length: quantizeCoordinate(sample.length),
    closed: false,
    endpoints,
    midpoint: quantizedPoint(sample.midpoint)
  };
}

export function remusFaceClosure(
  kernel: RemusKernel,
  face: number,
  surfaceType: string
): FaceWitnessV1['closure'] {
  switch (surfaceType) {
    case 'plane':
      return { u: 'open', v: 'open' };
    case 'cylinder':
    case 'cone':
    case 'sphere':
      return { u: 'closed', v: 'open' };
    case 'torus':
      return { u: 'closed', v: 'closed' };
    case 'bspline':
    case 'nurbs': {
      try {
        const decoded = nurbsSurfaceParityOf(kernel, face);
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
          return { u: 'unknown', v: 'unknown' };
        }
        const record = decoded as Record<string, unknown>;
        return {
          u:
            typeof record.isPeriodicU === 'boolean'
              ? record.isPeriodicU
                ? 'closed'
                : 'open'
              : 'unknown',
          v:
            typeof record.isPeriodicV === 'boolean'
              ? record.isPeriodicV
                ? 'closed'
                : 'open'
              : 'unknown'
        };
      } catch {
        return { u: 'unknown', v: 'unknown' };
      }
    }
    default:
      return { u: 'unknown', v: 'unknown' };
  }
}

/**
 * The face's ADR-011 witness. Inside a sync memo it is measured at most once
 * per handle and shared (see `exact-sync-memo.ts`); witnesses are immutable
 * values, so callers must not mutate the record they get.
 */
export function faceWitnessOf(kernel: RemusKernel, face: number): FaceWitnessV1 {
  const memo = syncReadMemoFor(kernel);
  if (!memo) return measureFaceWitness(kernel, face);
  let witness = memo.faceWitnesses.get(face);
  if (!witness) {
    witness = measureFaceWitness(kernel, face);
    memo.recordFaceWitness(face, witness);
  }
  return witness;
}

/** Semantic lookup filters by name before it needs any geometric evidence. */
export function faceResolutionCandidate(
  kernel: RemusKernel,
  face: number,
  reference?: TopologyLineageIdentity
): FaceTopologyResolutionCandidate {
  let witness: FaceWitnessV1 | undefined;
  let hash: number | undefined;
  return {
    kind: 'face',
    witnessVersion: 1,
    value: face,
    ...(reference && {
      lineage: {
        source: 'semantic',
        identity: {
          producingFeatureId: reference.producingFeatureId,
          lineageName: reference.lineageName
        }
      }
    }),
    get witness() {
      return (witness ??= faceWitnessOf(kernel, face));
    },
    get currentHash() {
      return (hash ??= topologyHashOfWitness('face', this.witness));
    }
  };
}

function measureFaceWitness(kernel: RemusKernel, face: number): FaceWitnessV1 {
  const surfaceType = surfaceTypeOf(kernel, face);
  const lengths = syncReadMemoFor(kernel)?.edgeLengths;
  let perimeter = 0;
  for (const edge of kernel.getFaceEdges(face)) {
    let length = lengths?.get(edge);
    if (length === undefined) {
      length = kernel.edgeLength(edge);
      lengths?.set(edge, length);
    }
    perimeter += length;
  }
  let analytic: FaceWitnessV1['analytic'] = { kind: 'none' };
  let parameters: unknown;
  try {
    parameters = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    parameters = null;
  }
  const record = (parameters ?? {}) as Record<string, unknown>;
  if (surfaceType === 'plane') {
    const rawNormal = finiteVec3(record.normal);
    const unit = rawNormal ? normalized(rawNormal) : null;
    const rawOffset = record.d;
    if (unit && typeof rawOffset === 'number' && Number.isFinite(rawOffset)) {
      const { direction: normal, flipped } = canonicalizeDirection(unit);
      analytic = {
        kind: 'plane',
        normal: quantizedDirectionOf(normal)!,
        offset: quantizeCoordinate(flipped ? -rawOffset : rawOffset)
      };
    }
  } else if (surfaceType === 'cylinder') {
    const origin = finiteVec3(record.origin);
    const rawAxis = finiteVec3(record.axis);
    const unit = rawAxis ? normalized(rawAxis) : null;
    const radius = record.radius;
    if (
      origin &&
      unit &&
      typeof radius === 'number' &&
      Number.isFinite(radius)
    ) {
      const axis = canonicalDirection(unit);
      const along = dot(origin, axis);
      analytic = {
        kind: 'cylinder',
        axis: quantizedDirectionOf(axis)!,
        axisFoot: quantizedPoint(subtract(origin, scale(axis, along))),
        radius: quantizeCoordinate(radius)
      };
    }
  }
  const centroid = faceVertexCentroid(kernel, face);
  return {
    surfaceType,
    perimeter: quantizeCoordinate(perimeter),
    centroid: centroid ? quantizedPoint(centroid) : null,
    analytic,
    closure: remusFaceClosure(kernel, face, surfaceType)
  };
}

/**
 * Declares that `solid`'s face and edge witnesses are about to be read.
 * Inside a sync memo (see `exact-sync-memo.ts`) the witnesses an earlier sync
 * measured for this very solid are served again after the solid's face and
 * edge lists are rechecked, and whatever this sync measures for it is kept
 * for the next one: the next edit of a body starts from the body this sync
 * measured. Outside a memo it does nothing.
 */
export function registerSolidWitnesses(
  kernel: RemusKernel,
  solid: number
): void {
  syncReadMemoFor(kernel)?.registerSolid(solid);
}

/**
 * What a face at the axis of a partial revolve was identified by before
 * remus#2906 (`legacy-axis-corner.ts`), or null for any other face: the hash
 * then published and stored, and the vertex mean it was taken at.
 */
export function formerFaceIdentity(
  kernel: RemusKernel,
  face: number
): { hash: number; center: Vec3 } | null {
  const center = formerAxisCornerMean(kernel, face);
  return (
    center && {
      hash: topologyHashOfWitness('face', {
        ...faceWitnessOf(kernel, face),
        centroid: quantizedPoint(center)
      }),
      center
    }
  );
}

/**
 * The vertex mean `hash` was recorded at, when `hash` is an identity this
 * face had only before remus#2906; null when it names the face as it is now.
 * A position stored from that mean is still measured from there.
 */
export function faceCenterRecordedWith(
  kernel: RemusKernel,
  face: number,
  hash: number
): Vec3 | null {
  const former = formerFaceIdentity(kernel, face);
  return former &&
    (former.hash === hash ||
      legacyFaceFingerprint(kernel, face, former.center) === hash)
    ? former.center
    : null;
}

/** The pre-ADR-011 Remus face scheme, kept only for persisted references. */
export function legacyFaceFingerprint(
  kernel: RemusKernel,
  face: number,
  centroid: Vec3 | null = faceVertexCentroid(kernel, face)
): number {
  const signature = [
    surfaceTypeOf(kernel, face),
    quantizeEdgeCoordinate(
      Math.sqrt(Math.max(kernel.faceArea(face, MEASUREMENT_DEFLECTION), 0))
    ),
    analyticParamsSignature(kernel, face),
    centroid
      ? [centroid.x, centroid.y, centroid.z]
          .map(quantizeEdgeCoordinate)
          .join(',')
      : 'nc'
  ].join(':');
  let hash = 2166136261;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  return unsigned === 0 ? 1 : unsigned;
}

function formerHashOf(
  kernel: RemusKernel,
  face: number,
  scheme: 'former' | 'former-legacy'
): number | undefined {
  const former = formerFaceIdentity(kernel, face);
  if (!former) return undefined;
  return scheme === 'former'
    ? former.hash
    : legacyFaceFingerprint(kernel, face, former.center);
}

export function faceHandlesByFingerprint(
  kernel: RemusKernel,
  solid: number
): Map<number, number[]> {
  const result = new Map<number, number[]>();
  const former = new Map<number, number[]>();
  for (const face of kernel.getSolidFaces(solid)) {
    const hash = faceFingerprint(kernel, face);
    registerHandle(result, hash, face);
    const legacy = legacyFaceFingerprint(kernel, face);
    if (legacy !== hash) {
      registerHandle(result, legacy, face);
    }
    const identity = formerFaceIdentity(kernel, face);
    if (identity) {
      registerHandle(former, identity.hash, face);
      registerHandle(
        former,
        legacyFaceFingerprint(kernel, face, identity.center),
        face
      );
    }
  }
  // A former identity answers only where no current one does. Two faces that
  // share one stay ambiguous, as any other shared hash does.
  for (const [hash, faces] of former) {
    if (!result.has(hash)) result.set(hash, faces);
  }
  const hooks = referenceRecaptureHooks();
  return hooks
    ? hooks.fingerprintMap(result, {
        kind: 'face',
        witnessOf: (handle) => faceWitnessOf(kernel, handle),
        hashOf: (scheme, handle) =>
          scheme === 'witness'
            ? topologyHashOfWitness('face', faceWitnessOf(kernel, handle))
            : scheme === 'fingerprint'
              ? faceFingerprint(kernel, handle)
              : scheme === 'legacy'
                ? legacyFaceFingerprint(kernel, handle)
                : formerHashOf(kernel, handle, scheme)
      })
    : result;
}
