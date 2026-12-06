import { RemusKernel } from './remus-runtime';
import {
  getParameterScope,
  listFeaturesInOrder,
  resolveParamValue
} from '@openzcad/document-core';
import {
  solveDocumentSketchWithGcs,
  sketchDataFromSolvedObject
} from './gcs-sketch-document';
import {
  bsplineFromPublished,
  followingConic,
  orientLikeStored,
  projectEdgeToSketch,
  projectFaceSilhouette,
  type SilhouetteFace,
  type SilhouetteSurface,
  sameProjectedGeometry,
  type PlaneBasis,
  type ProjectableEdgeCurve,
  type SketchProjectionOutcome,
  type Vec3
} from '@openzcad/geometry';
import type {
  BodyId,
  FeatureNode,
  ProjectDocument,
  SketchNode,
  SketchObjectData,
  SketchProjectionState,
  SketchProjectionSource
} from '@openzcad/shared';
import {
  isSilhouetteProjectionSource,
  projectionSourceReference
} from '@openzcad/shared';
import type { ExactBuildResult, ExactShape } from './exact-types';
import {
  brepEdgeBSpline,
  brepEdgeCircle,
  brepEdgeDisplayRole,
  brepEdgeEllipse
} from './exact-brep';
import {
  edgeWitnessOf,
  faceWitnessOf,
  MEASUREMENT_DEFLECTION
} from './exact-witnesses';
import { edgeToFaceMapOf } from './exact-sync-memo';
import { isClosedEdge } from './topology-fingerprint';
import {
  resolveTopologyReference,
  topologyHashOfWitness,
  type EdgeTopologyResolutionCandidate,
  type FaceTopologyResolutionCandidate
} from './topology-lineage';
import { raiseFeatureWarning } from './exact-feature-warnings';
import { adapterRefusalRecord } from './adapter-refusal';

/**
 * Broken states whose source edge is gone, as opposed to one that projects
 * differently: their warning carries the typed `reference_missing` code, so
 * the card reads it as a lost pick, the way it reads a vanished fillet edge.
 */
const MISSING_SOURCE = new WeakSet<SketchProjectionState>();

/**
 * I01: how a linked source's body stands at the sketch's place in the build:
 * consumed by a feature before the sketch, not built yet (a later feature
 * makes it, or the feature that would pass it through is suppressed), or
 * the shape a source edge is re-found on. `resolveOne` refuses the first
 * two; `sketchProjectionBodies` lists the third, from this same lookup.
 */
function sourceBodyAtHistory(
  result: Pick<ExactBuildResult, 'shapes' | 'consumed'>,
  bodyId: BodyId
): ExactShape | 'consumed' | 'unavailable' {
  if (result.consumed.has(bodyId)) return 'consumed';
  return result.shapes.get(bodyId) ?? 'unavailable';
}

/**
 * I01: the bodies a linked projection of a sketch built here can follow,
 * sorted: every body `sourceBodyAtHistory` finds a shape for. Published per
 * sketch as `derived.sketchProjectionBodies`, so the browser's Project hover
 * refuses a body the build would not find at the sketch, and stays dark for
 * a sketch the build did not reach (rolled back, suppressed, paused, failed).
 */
export function sketchProjectionBodies(
  result: Pick<ExactBuildResult, 'shapes' | 'consumed'>
): BodyId[] {
  return [...result.shapes.keys()]
    .filter((bodyId) => typeof sourceBodyAtHistory(result, bodyId) === 'object')
    .sort();
}

/**
 * F06 (#2464): `solveDocumentSketchWithGcs` of a sketch with linked
 * projections, each attempt on a scratch kernel of its own. A solve that
 * throws is tried once more; a second throw is reported to `onFault` (the
 * solver's message) and rethrown. A solve that returns, settled or not,
 * is the sketch's answer.
 */
function solveProjectedSketch(
  document: ProjectDocument,
  sketch: SketchNode,
  onFault: (message: string) => void
): ReturnType<typeof solveDocumentSketchWithGcs> {
  for (let attempt = 0; ; attempt += 1) {
    const solver = new RemusKernel();
    try {
      return solveDocumentSketchWithGcs(solver, document, sketch);
    } catch (error) {
      if (attempt >= 1) {
        onFault(error instanceof Error ? error.message : String(error));
        throw error;
      }
    } finally {
      solver.free();
    }
  }
}

/**
 * I01 (schema v33): re-project every linked projection of `sketch` at the
 * sketch's history position.
 *
 * Each source edge is re-found solely through verified schema-v5 lineage on
 * the body as it stands at this point of the build; a hash match is not
 * accepted, and no edge is chosen by proximity. A resolved edge that now
 * projects elsewhere overrides the stored geometry for every later feature
 * of this build (`result.sketchObjectOverrides`) and is reported `moved`, so
 * the app can write it back. A conic that turns face-on or away from it
 * follows as the same object (`followingConic`, #2249). An edge that cannot
 * be re-found, or that no longer projects to a curve the object can follow,
 * is reported `broken`: the
 * stored geometry — the last valid projection — keeps building, and the
 * sketch carries an advisory naming the object until the user re-picks or
 * unlinks it.
 */
export function resolveSketchProjectionsAtHistory(
  kernel: RemusKernel,
  document: ProjectDocument,
  sketch: SketchNode,
  feature: Pick<FeatureNode, 'featureId' | 'name'>,
  basis: PlaneBasis,
  result: ExactBuildResult
): void {
  const candidatesByBody = new Map<string, EdgeTopologyResolutionCandidate[]>();
  const faceCandidatesByBody = new Map<
    string,
    FaceTopologyResolutionCandidate[]
  >();
  const states = new Map<string, SketchProjectionState>();
  const overrides = new Map<string, SketchObjectData>();
  const linked = new Set<string>();
  const related = sketchRelationObjectIds(sketch);
  // Taken before anything here can fail; recorded only once it all held.
  const bodies = sketchProjectionBodies(result);
  try {
    for (const objectId of sketch.objectIds) {
      const node = document.nodes[objectId];
      if (node?.kind !== 'sketch-object') continue;
      const projection = node.data.projection;
      if (projection?.mode !== 'linked') continue;
      linked.add(objectId);
      const state = resolveOne(
        kernel,
        document,
        node.data,
        projection.source,
        basis,
        result,
        candidatesByBody,
        faceCandidatesByBody,
        related.has(objectId)
      );
      states.set(objectId, state);
      if (state.status === 'moved') {
        overrides.set(objectId, state.data);
      }
    }
    // Write-back normalizes only linked entities. Their ordinary constrained
    // neighbours must therefore be solved on cold/current builds as well.
    if (linked.size > 0 && (sketch.constraints?.length ?? 0) > 0) {
      const nodes = { ...document.nodes };
      for (const [objectId, data] of overrides) {
        const node = nodes[objectId];
        if (node?.kind === 'sketch-object') nodes[objectId] = { ...node, data };
      }
      const projected = { ...document, nodes };
      // GCS sketches live until their kernel is freed; keep scratch out of the
      // retained history kernel and its checkpoints. F06 (#2464): a solver
      // that throws says nothing of the sketch: once more on a fresh kernel,
      // then the failure is this moment's (`sketchSolverFaults`).
      const solved = solveProjectedSketch(projected, sketch, (fault) =>
        (result.sketchSolverFaults ??= new Map()).set(sketch.sketchId, fault)
      );
      if (
        !solved.converged ||
        solved.rolledBack ||
        solved.classification === 'unsatisfied'
      )
        throw new Error(
          'Persistent sketch relations cannot follow the linked projections. No projected geometry was applied.'
        );
      const { scope } = getParameterScope(projected);
      for (const object of solved.objects) {
        if (linked.has(object.objectId)) continue;
        const node = nodes[object.objectId];
        if (node?.kind !== 'sketch-object') continue;
        const data = sketchDataFromSolvedObject(
          node.data,
          object,
          (value, label) =>
            resolveParamValue(value, scope, label, document.units)
        );
        if (data !== node.data) overrides.set(object.objectId, data);
      }
    }
  } catch (error) {
    for (const objectId of sketch.objectIds) {
      result.sketchObjectOverrides?.delete(objectId);
      result.sketchProjections?.delete(objectId);
    }
    result.sketchProjectionBodies?.delete(sketch.sketchId);
    (result.sketchProjectionFailures ??= new Map()).set(
      sketch.sketchId,
      error instanceof Error
        ? error.message
        : 'Linked sketch projections could not be solved.'
    );
    throw error;
  }
  result.sketchProjectionFailures?.delete(sketch.sketchId);
  result.sketchSolverFaults?.delete(sketch.sketchId);
  (result.sketchProjectionBodies ??= new Map()).set(sketch.sketchId, bodies);
  for (const objectId of sketch.objectIds) {
    const data = overrides.get(objectId);
    if (data) (result.sketchObjectOverrides ??= new Map()).set(objectId, data);
    else result.sketchObjectOverrides?.delete(objectId);
    const state = states.get(objectId);
    if (!state) continue;
    (result.sketchProjections ??= new Map()).set(objectId, state);
    if (state.status === 'broken') {
      const node = document.nodes[objectId];
      raiseFeatureWarning(
        result,
        feature,
        `Projected ${node?.kind === 'sketch-object' ? node.data.objectKind : 'entity'} ${objectId} is broken: ${state.reason} The sketch keeps its last projected position until the edge is re-picked or the projection is unlinked.`,
        'advisory',
        MISSING_SOURCE.has(state)
          ? adapterRefusalRecord('reference_missing')
          : undefined
      );
    }
  }
}

/**
 * The objects of `sketch` that one of its relations names: a constraint, a
 * reference dimension, a drawn shape (composite) or a converted one
 * (promotion). Its objects' own list is not a relation.
 */
function sketchRelationObjectIds(sketch: SketchNode): Set<string> {
  const objects = new Set<string>(sketch.objectIds);
  const named = new Set<string>();
  const visit = (value: unknown) => {
    if (typeof value === 'string') {
      if (objects.has(value)) named.add(value);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object')
      Object.values(value).forEach(visit);
  };
  visit(sketch.constraints ?? []);
  visit(sketch.referenceDimensions ?? []);
  visit(sketch.composites ?? []);
  visit(sketch.promotions ?? []);
  return named;
}

function resolveOne(
  kernel: RemusKernel,
  document: ProjectDocument,
  stored: SketchObjectData,
  source: SketchProjectionSource,
  basis: PlaneBasis,
  result: ExactBuildResult,
  candidatesByBody: Map<string, EdgeTopologyResolutionCandidate[]>,
  faceCandidatesByBody: Map<string, FaceTopologyResolutionCandidate[]>,
  /** Whether a relation of the sketch names this object. */
  related: boolean
): SketchProjectionState {
  const reference = projectionSourceReference(source);
  const sourceFeatureName =
    listFeaturesInOrder(document).find(
      (candidate) => candidate.featureId === reference.producingFeatureId
    )?.name ?? String(reference.producingFeatureId);
  const what = isSilhouetteProjectionSource(source) ? 'face' : 'edge';
  const broken = (reason: string): SketchProjectionState => ({
    status: 'broken',
    reason
  });
  // A body a Boolean, transform or other feature has consumed is still in
  // `shapes`, but it is no longer part of the model at this point: its
  // edges are not projected.
  const shape = sourceBodyAtHistory(result, source.bodyId);
  if (shape === 'consumed') {
    return broken(
      `its source body was consumed by a feature before the sketch (source feature "${sourceFeatureName}"); re-pick the ${what} on the body that replaced it.`
    );
  }
  if (shape === 'unavailable') {
    return broken(
      `its source body is unavailable at the sketch's place in the history (source feature "${sourceFeatureName}").`
    );
  }
  let outcome: SketchProjectionOutcome;
  if (isSilhouetteProjectionSource(source)) {
    let candidates = faceCandidatesByBody.get(source.bodyId);
    if (!candidates) {
      candidates = faceCandidatesForShape(kernel, shape);
      faceCandidatesByBody.set(source.bodyId, candidates);
    }
    const resolution = resolveTopologyReference(
      source.faceReference,
      candidates
    );
    const failure = resolutionFailure(resolution, sourceFeatureName, 'face');
    if (failure) return failure;
    const face = (resolution as { candidate: { value: unknown } }).candidate
      .value as number;
    const traced = projectFaceSilhouette(
      silhouetteFaceOf(kernel, shape, face),
      basis
    );
    if (traced.status === 'refused') {
      return broken(
        `its source face from "${sourceFeatureName}": ${traced.reason}`
      );
    }
    const part = traced.parts.find(
      (candidate) => candidate.part === source.silhouettePart
    );
    if (!part) {
      return broken(
        `its source face from "${sourceFeatureName}" no longer has that outline piece from the sketch's direction.`
      );
    }
    outcome = { status: 'projected', data: part.data };
  } else {
    let candidates = candidatesByBody.get(source.bodyId);
    if (!candidates) {
      candidates = edgeCandidatesForShape(kernel, shape);
      candidatesByBody.set(source.bodyId, candidates);
    }
    const resolution = resolveTopologyReference(
      source.edgeReference,
      candidates
    );
    const failure = resolutionFailure(resolution, sourceFeatureName, 'edge');
    if (failure) return failure;
    const edge = (resolution as { candidate: { value: unknown } }).candidate
      .value as number;
    outcome = projectEdgeToSketch(projectableEdgeCurve(kernel, edge), basis);
    if (outcome.status === 'refused') {
      return broken(
        `its source edge from "${sourceFeatureName}": ${outcome.reason}`
      );
    }
  }
  // #2249: the same conic seen square-on or at a slant is followed as one
  // object: an ellipse stays one at equal radii, and a circle or arc
  // becomes the ellipse it now projects to.
  const following = followingConic(stored, outcome.data);
  if (!following) {
    return broken(
      `its source ${what} from "${sourceFeatureName}" now projects to ${article(outcome.data.objectKind)}, not ${article(stored.objectKind)}.`
    );
  }
  // A circle's or arc's relations (a radius, a tangency, an end point) do
  // not carry over to an ellipse, so a related one is not changed under them.
  if (following.objectKind !== stored.objectKind && related) {
    return broken(
      `its source ${what} from "${sourceFeatureName}" now projects to ${article(outcome.data.objectKind)}, and sketch relations name this ${stored.objectKind}; remove them or unlink the projection to let it follow.`
    );
  }
  const fresh = orientLikeStored(stored, following);
  const approximation = outcome.approximation;
  if (
    sameProjectedGeometry(stored, fresh) &&
    sameApproximation(stored.projection?.approximation, approximation)
  ) {
    return { status: 'current' };
  }
  const projection = stored.projection
    ? (() => {
        const { approximation: _old, ...rest } = stored.projection;
        return approximation ? { ...rest, approximation } : rest;
      })()
    : undefined;
  return {
    status: 'moved',
    data: {
      ...fresh,
      ...(stored.construction ? { construction: true } : {}),
      ...(projection ? { projection } : {})
    } as SketchObjectData
  };
}

/** Whether two approximation labels agree (both absent counts). */
function sameApproximation(
  a: { tolerance: number; maxDeviation: number } | undefined,
  b: { tolerance: number; maxDeviation: number } | undefined
): boolean {
  if (!a || !b) return a === b;
  return (
    a.tolerance === b.tolerance &&
    Math.abs(a.maxDeviation - b.maxDeviation) <= 1e-9
  );
}

/** A failed or fingerprint-only resolution as a broken state, or null. */
function resolutionFailure(
  resolution: ReturnType<typeof resolveTopologyReference>,
  sourceFeatureName: string,
  what: 'edge' | 'face'
): SketchProjectionState | null {
  if (resolution.status === 'failed') {
    if (
      resolution.reason === 'lineage-not-found' ||
      resolution.reason === 'hash-not-found'
    ) {
      const missing: SketchProjectionState = {
        status: 'broken',
        reason: `its source ${what} from "${sourceFeatureName}" was deleted or no longer exists.`
      };
      MISSING_SOURCE.add(missing);
      return missing;
    }
    return {
      status: 'broken',
      reason: `its source ${what} from "${sourceFeatureName}" cannot be re-found: ${resolution.message}`
    };
  }
  if (resolution.via !== 'lineage') {
    return {
      status: 'broken',
      reason: `its source ${what} from "${sourceFeatureName}" matched only by fingerprint; a linked projection follows verified lineage alone.`
    };
  }
  return null;
}

function faceCandidatesForShape(
  kernel: RemusKernel,
  shape: ExactShape
): FaceTopologyResolutionCandidate[] {
  return shape.solids.flatMap((solid) =>
    Array.from(kernel.getSolidFaces(solid), (handle) => {
      const witness = faceWitnessOf(kernel, handle);
      const reference = shape.lineage?.faceReferences.get(handle);
      return {
        kind: 'face' as const,
        currentHash: topologyHashOfWitness('face', witness),
        witnessVersion: 1 as const,
        witness,
        value: handle,
        ...(reference
          ? {
              lineage: {
                source: 'derived' as const,
                identity: {
                  producingFeatureId: reference.producingFeatureId,
                  lineageName: reference.lineageName
                }
              }
            }
          : {})
      };
    })
  );
}

function article(kind: string): string {
  return /^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`;
}

function edgeCandidatesForShape(
  kernel: RemusKernel,
  shape: ExactShape
): EdgeTopologyResolutionCandidate[] {
  return shape.solids.flatMap((solid) =>
    Array.from(kernel.getSolidEdges(solid), (handle) => {
      const witness = edgeWitnessOf(kernel, handle);
      const reference = shape.lineage?.edgeReferences.get(handle);
      return {
        kind: 'edge' as const,
        currentHash: topologyHashOfWitness('edge', witness),
        witnessVersion: 1 as const,
        witness,
        value: handle,
        ...(reference
          ? {
              lineage: {
                source: 'derived' as const,
                identity: {
                  producingFeatureId: reference.producingFeatureId,
                  lineageName: reference.lineageName
                }
              }
            }
          : {})
      };
    })
  );
}
function finitePoint(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as unknown[];
  return typeof x === 'number' &&
    typeof y === 'number' &&
    typeof z === 'number' &&
    [x, y, z].every(Number.isFinite)
    ? { x, y, z }
    : null;
}

/**
 * I01 (schema v169): one kernel face as a silhouette input, read the way the
 * browser reads the published face: its analytic surface, its boundary edges
 * other than seams (the same seam rule the topology publishes), and, for a
 * sphere, its tessellation's triangle centroids.
 */
export function silhouetteFaceOf(
  kernel: RemusKernel,
  shape: ExactShape,
  face: number
): SilhouetteFace {
  const surfaceType = kernel.getSurfaceType(face);
  let record: Record<string, unknown>;
  try {
    record = (JSON.parse(kernel.getAnalyticSurfaceParams(face)) ??
      {}) as Record<string, unknown>;
  } catch {
    record = {};
  }
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  let surface: SilhouetteSurface = { kind: 'unsupported', surfaceType };
  const origin = finitePoint(record.origin);
  const axis = finitePoint(record.axis);
  const apex = finitePoint(record.apex);
  const center = finitePoint(record.center);
  const radius = number(record.radius);
  const halfAngle = number(
    record.halfAngle ?? record.half_angle ?? record.semiAngle
  );
  if (surfaceType === 'cylinder' && origin && axis && radius !== null) {
    surface = { kind: 'cylinder', origin, axis, radius };
  } else if (surfaceType === 'cone' && apex && axis && halfAngle !== null) {
    surface = { kind: 'cone', apex, axis, halfAngle };
  } else if (surfaceType === 'sphere' && center && radius !== null) {
    surface = { kind: 'sphere', center, radius };
  } else if (
    surfaceType === 'cylinder' ||
    surfaceType === 'cone' ||
    surfaceType === 'sphere'
  ) {
    surface = { kind: 'unsupported', surfaceType: `unmeasured ${surfaceType}` };
  }
  const solid = shape.solids.find((candidate) =>
    Array.from(kernel.getSolidFaces(candidate)).includes(face)
  );
  const edgeToFaces = solid === undefined ? {} : edgeToFaceMapOf(kernel, solid);
  // A sphere is traced over all its patches in the solid, as the browser
  // reads the published faces (`sphereSiblingFaces`): the seams joining them
  // bound nothing. Any other face alone.
  const siblings =
    surface.kind === 'sphere' && solid !== undefined
      ? new Set(
          Array.from(kernel.getSolidFaces(solid)).filter((candidate) => {
            if (candidate === face) return true;
            if (kernel.getSurfaceType(candidate) !== 'sphere') return false;
            let other: Record<string, unknown>;
            try {
              other = (JSON.parse(kernel.getAnalyticSurfaceParams(candidate)) ??
                {}) as Record<string, unknown>;
            } catch {
              return false;
            }
            const otherCenter = finitePoint(other.center);
            const otherRadius = number(other.radius);
            const tolerance = surface.radius * 1e-6;
            return (
              otherCenter !== null &&
              otherRadius !== null &&
              Math.abs(otherRadius - surface.radius) <= tolerance &&
              Math.hypot(
                otherCenter.x - surface.center.x,
                otherCenter.y - surface.center.y,
                otherCenter.z - surface.center.z
              ) <= tolerance
            );
          })
        )
      : new Set([face]);
  // Only the patches a chain of seams joins to the face, as the browser's
  // `seamConnectedPatches` reads the published topology: two caps left by
  // cutting a band away are separate faces.
  const patches = [face];
  for (let index = 0; index < patches.length; index += 1) {
    for (const edge of kernel.getFaceEdges(patches[index]!)) {
      if (brepEdgeDisplayRole(kernel, edge, edgeToFaces) !== 'seam') continue;
      for (const owner of edgeToFaces[String(edge)] ?? []) {
        if (siblings.has(owner) && !patches.includes(owner))
          patches.push(owner);
      }
    }
  }
  const boundary = [
    ...new Set(
      patches.flatMap((patch) => Array.from(kernel.getFaceEdges(patch)))
    )
  ]
    .filter((edge) => brepEdgeDisplayRole(kernel, edge, edgeToFaces) !== 'seam')
    .map((edge) => projectableEdgeCurve(kernel, edge));
  const interior: Vec3[] = [];
  let area = 0;
  if (surface.kind === 'sphere') {
    for (const patch of patches) {
      // The published face area, from the same measurement (I01 cap side).
      area += kernel.faceArea(patch, MEASUREMENT_DEFLECTION);
      const mesh = kernel.tessellateFace(patch, MEASUREMENT_DEFLECTION);
      try {
        const { positions, indices } = mesh;
        for (let index = 0; index + 2 < indices.length; index += 3) {
          const corner = (k: number) => indices[index + k]! * 3;
          const mean = (axis: number) =>
            (positions[corner(0) + axis]! +
              positions[corner(1) + axis]! +
              positions[corner(2) + axis]!) /
            3;
          interior.push({ x: mean(0), y: mean(1), z: mean(2) });
        }
      } finally {
        mesh.free();
      }
    }
  }
  return {
    surface,
    boundary,
    interior,
    ...(surface.kind === 'sphere' ? { area } : {})
  };
}

function vec3(flat: ArrayLike<number>, index: number): Vec3 {
  return {
    x: flat[index * 3] ?? Number.NaN,
    y: flat[index * 3 + 1] ?? Number.NaN,
    z: flat[index * 3 + 2] ?? Number.NaN
  };
}

/**
 * One kernel edge's exact curve: its two vertices for a line; for a circle
 * the proven centre, axis and radius (checked against the edge's own
 * samples, as the published topology is), with the arc's ends and its span
 * midpoint. Other curve kinds are named, not approximated.
 */
export function projectableEdgeCurve(
  kernel: RemusKernel,
  edge: number
): ProjectableEdgeCurve {
  const curveType = kernel.getEdgeCurveType(edge);
  const vertices = kernel.getEdgeVertices(edge);
  const start = vec3(vertices, 0);
  const end = vec3(vertices, 1);
  if (curveType === 'LINE') {
    return { kind: 'line', start, end };
  }
  if (curveType === 'BSPLINE_CURVE') {
    const bspline = brepEdgeBSpline(kernel, edge);
    return bspline
      ? bsplineFromPublished(bspline, start, end)
      : {
          kind: 'unsupported',
          curveType,
          reason:
            "the B-spline edge's exact curve could not be read, or it has too many control points to project."
        };
  }
  if (curveType !== 'CIRCLE' && curveType !== 'ELLIPSE') {
    return { kind: 'unsupported', curveType };
  }
  const points = Array.from(kernel.sampleEdge(edge, MEASUREMENT_DEFLECTION));
  const exact: Extract<
    ProjectableEdgeCurve,
    { kind: 'circle' | 'ellipse' }
  > | null =
    curveType === 'CIRCLE'
      ? (() => {
          const circle = brepEdgeCircle(kernel, edge, points);
          return circle ? { kind: 'circle' as const, ...circle } : null;
        })()
      : (() => {
          const ellipse = brepEdgeEllipse(kernel, edge, points);
          return ellipse ? { kind: 'ellipse' as const, ...ellipse } : null;
        })();
  if (!exact) {
    return {
      kind: 'unsupported',
      curveType: curveType === 'CIRCLE' ? 'unproven circle' : 'unproven ellipse'
    };
  }
  if (isClosedEdge(start, end)) {
    return exact;
  }
  const span = Array.from(kernel.getEdgeParamSpan(edge));
  const middle = ((span[0] ?? 0) + (span[1] ?? 0)) / 2;
  const inside = vec3(kernel.evaluateEdgeCurve(edge, middle), 0);
  return { ...exact, arc: { start, end, inside } };
}
