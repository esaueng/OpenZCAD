import {
  assignCarrierFace,
  carryAnalyticFaces,
  withBoundaryEdgeLineage
} from './exact-operation-lineage';
import {
  cylinderCarrier,
  moveFacesJournalFaceMap,
  planeCarrier,
  retiredPositionalFaceMap,
  resizedFilletLineage,
  sameAnalyticCarrier
} from './exact-lineage-builders';
import type { RemusKernel } from './remus-runtime';
import {
  PreviewFaceGeometryCache,
  faceContentDigestsOf
} from './preview-face-geometry-cache';

import { resizeCylindricalFaceTyped } from './exact-direct-edit-refusal';
import { KernelRefusal } from './kernel-refusal';
import { AdapterRefusal } from './adapter-refusal';
import {
  kernelRefusalCategoryOf,
  kernelRefusalRecordOf
} from './kernel-refusal';
import { resolveParamValue } from '@openzcad/document-core';
import { axisFaceDirection, type Vec3 } from '@openzcad/geometry';
import { kernelRefusedMovingFace } from './exact-offset-set-refusal';
import {
  type DirectEditOperation,
  type FaceGeometry,
  type RecordedBlendCarrier,
  type RemovedFaceSnapshot,
  type FaceWitnessV1,
  type FaceTopologyReferenceV5,
  type FeatureId,
  type Vector3
} from '@openzcad/shared';
import type { DxfFaceSelector, ExactShape } from './exact-types';
import { topologyCandidatesForSolid } from './exact-lineage-builders';
import {
  blendCarrierSnapshot,
  classifyThroughHoleFace,
  measureBlendRegion,
  measureFaceGeometry,
  measureOwnedFaceGeometry,
  requireBlendRegion,
  requireThroughHole,
  type ThroughHoleGeometry
} from './exact-measure';
import {
  coaxialCylinderRadii,
  cylinderAlongAxis,
  drillHole,
  fillThroughHole,
  tryExactAnalyticCylinderCapOffset
} from './exact-cylinder-ops';
import { applyEdgeModifier } from './exact-edge-modifiers';
import { analyticSurfaceRecord, brepEdgeCurve } from './exact-brep';
import { recognizeImportedFeatureOnSolid } from './imported-feature-query';
import type {
  BlindCylindricalHoleProof,
  CounterboreProof,
  CountersinkProof,
  ImportedFeatureProof
} from './imported-feature-recognition';
import { collapseShape } from './exact-boolean-helpers';
import { assertDirectEditOperation } from './exact-direct-edit-guards';
import {
  faceHandlesByFingerprint,
  faceResolutionCandidate,
  faceWitnessOf,
  registerSolidWitnesses
} from './exact-witnesses';
import { referenceRecaptureHooks } from './reference-recapture-slot';
import { legacyBossMatches } from './legacy-boss-contact';
import {
  joinedBallFaces,
  joinedBallMatches,
  recordsBallFace
} from './joined-ball-face';
import { surfaceTypeOf } from './exact-sync-memo';
import {
  DIRECT_EDIT_TOLERANCE,
  GEOMETRY_EPSILON,
  add,
  cross,
  dot,
  finiteVec3,
  length,
  normalized,
  scale,
  subtract
} from './exact-math';
import {
  censusOfSolids,
  directEditFacetFallbackWarning
} from './boolean-result-validation';
import {
  exactBooleanRefusalReason,
  exactCut,
  exactFuse
} from './exact-boolean-refusal';
import {
  requireValidSolid,
  unifyAndRequireValidSolid
} from './kernel-validation';
import {
  ambiguousReferenceError,
  quantizeCoordinate,
  unresolvedReferenceError
} from './topology-fingerprint';
import {
  createRemusSemanticLineage,
  createRemusModifierEvolutionLineage,
  decodeRemusMoveFacesJournal,
  deriveRemusMoveFacesDirectEditLineage,
  deriveRemusPredictedCarrierDirectEditLineage,
  mergeRemusLineageStates,
  propagateRemusUnchangedDirectEditLineage,
  type RemusMoveFacesJournal,
  type RemusMoveFacesRelation,
  type RemusLineageState,
  type RemusTopologyCandidate
} from './remus-lineage';
import {
  importedStepLineageName,
  lineageAvailabilityFor,
  resolveTopologyReference,
  type TopologyResolutionCandidate
} from './topology-lineage';
import {
  composeMoveFacesRelations,
  journaledMove,
  measuredOpposingPlanarFacePair,
  rebuildFaceDistance
} from './exact-face-distance';
import { preparedFaceMove } from './exact-prepared-face-move';
import { curvedCarrierKeys } from './exact-curved-carrier';
import {
  holeChamferNotCarriedRefusal,
  holeChamferRefusalOf,
  holeMouthRims,
  holeMouthRimsCarried
} from './exact-offset-face-hole-mouth';
import {
  detachedSupportCarry,
  detachedSupportCarryRefusal
} from './exact-offset-face-detached-carry';
import {
  offsetBlendMoveRefusalOf,
  offsetFaceRefusalOf
} from './exact-offset-face-refusal';
import { modelingOperationRefusal } from './remus-operation-refusal';
import {
  isNonadjacentFaceCollision,
  sweepFaceIntoBody
} from './exact-face-sweep-fill';
import {
  preparedGroupEdit,
  releasePreparedGroupEdit
} from './exact-prepared-group-edit';
import { tryExactChamferedCylinderCapOffset } from './exact-chamfered-cylinder';
import { tryExactLocalChamferCapOffset } from './exact-local-chamfer-cap';
import {
  guardUncarriedChamferBand,
  tryCarryChamferRim,
  type ChamferSetback
} from './exact-chamfer-rim-carry';
import { resizeChamferedThroughHole } from './exact-chamfered-hole';
import { assertWallResizeAccepted } from './result-acceptance';
import {
  recognizeWallBlends,
  resizeWallThroughBlends,
  sameBlendCarrier
} from './exact-direct-edit-reblend';
import { withResizeBlendRefusal } from './exact-resize-blend-refusal';
import { editImportedFeature } from './exact-imported-feature';

// The restored drag source is immutable. Exact face digests keep its costly
// area/domain measurement reusable without trusting recycled handle numbers.
const previewSources = new WeakMap<RemusKernel, PreviewFaceGeometryCache>();
function previewSourceGeometry(kernel: RemusKernel, face: number) {
  let cache = previewSources.get(kernel);
  if (!cache) {
    cache = new PreviewFaceGeometryCache();
    previewSources.set(kernel, cache);
  }
  return cache.describe(
    kernel,
    face,
    faceContentDigestsOf(kernel, Uint32Array.of(face))?.[0],
    faceWitnessOf
  ).geometry;
}

type DirectEditFacePick = Pick<
  DxfFaceSelector,
  'faceHash' | 'faceReference'
> & {
  kind?: string;
  concavity?: 'boss' | 'hole';
};

/**
 * Reference-first per ADR-013, exactly like fillet/chamfer edges: a stored
 * face hash embeds radius-dependent measurements (a cap's perimeter, a
 * wall's radius), so only the lineage identity survives an upstream
 * parametric edit. Operations saved without a v5 reference keep the hash
 * resolver, including its historical aliases; a v5 lineage failure is
 * terminal while lineage is available. Without lineage, fallback still
 * requires a unique complete witness; a hash alone cannot vouch for a v5 pick.
 */
export function resolveDirectEditFace(
  kernel: RemusKernel,
  target: ExactShape,
  solid: number,
  operation: DirectEditFacePick
): { face: number; viaLineage: boolean } {
  return resolveDirectEditFaceInSolids(
    kernel,
    [solid],
    operation,
    target.solids.length === 1 ? target.lineage : undefined
  );
}

function resolveDirectEditFaceInSolids(
  kernel: RemusKernel,
  solids: readonly number[],
  operation: DirectEditFacePick,
  lineage: RemusLineageState | undefined
): { face: number; viaLineage: boolean } {
  const reference = operation.faceReference;
  if (!reference) {
    // Include the legacy fingerprint aliases, and require uniqueness across
    // the entire body rather than taking the first solid with a match.
    let matches = solids.flatMap(
      (solid) =>
        faceHandlesByFingerprint(kernel, solid).get(operation.faceHash) ?? []
    );
    // Hash-only histories predating the smooth boss corner. The resize
    // still checks the recorded radius and both ends of the cylinder axis.
    if (
      matches.length === 0 &&
      operation.kind === 'resize-cylindrical-face' &&
      operation.concavity === 'boss'
    ) {
      matches = solids.flatMap((solid) =>
        legacyBossMatches(kernel, solid, operation.faceHash)
      );
      if (matches.length === 1) {
        referenceRecaptureHooks()?.noteFaceAlias?.(
          operation.faceHash,
          faceWitnessOf(kernel, matches[0]!)
        );
      }
    }
    // Or picked on a ball whose halves are kept apart now. No one face stands
    // for the pick, so a change of stored units refuses it by name.
    if (matches.length === 0) {
      matches = solids.flatMap((solid) =>
        joinedBallMatches(kernel, solid, operation.faceHash)
      );
    }
    if (matches.length === 0) {
      throw unresolvedReferenceError(
        'face',
        operation.faceHash,
        solids.reduce(
          (count, solid) => count + kernel.getSolidFaces(solid).length,
          0
        )
      );
    }
    if (matches.length !== 1) throw ambiguousReferenceError('face');
    return { face: matches[0]!, viaLineage: false };
  }
  const candidates: TopologyResolutionCandidate[] = solids.flatMap((solid) => {
    registerSolidWitnesses(kernel, solid);
    return Array.from(kernel.getSolidFaces(solid), (handle) =>
      faceResolutionCandidate(
        kernel,
        handle,
        lineage?.faceReferences.get(handle)
      )
    );
  });
  const resolution = resolveTopologyReference(
    reference,
    candidates,
    lineage
      ? lineageAvailabilityFor('face', candidates)
      : { status: 'unsupported', operation: 'direct-edit' }
  );
  if (resolution.status === 'failed') {
    const message = `Direct-edit face is stale: ${resolution.message}`;
    // A name the body no longer publishes is a lost reference, the same
    // verdict a vanished hash gets; the card branches on the code.
    throw resolution.reason === 'lineage-not-found'
      ? new AdapterRefusal('reference_missing', message)
      : new Error(message);
  }
  if (typeof resolution.candidate.value !== 'number') {
    throw new Error(
      'The selected face could not be found on the rebuilt body.'
    );
  }
  return {
    face: resolution.candidate.value,
    viaLineage: resolution.via === 'lineage'
  };
}

/** Slice handle-bound references without re-matching untouched geometry. */
function lineageForSolids(
  kernel: RemusKernel,
  source: RemusLineageState,
  solids: readonly number[],
  includeDiagnostics: boolean
): RemusLineageState {
  const faces = new Set(
    solids.flatMap((solid) => [...kernel.getSolidFaces(solid)])
  );
  const edges = new Set(
    solids.flatMap((solid) => [...kernel.getSolidEdges(solid)])
  );
  return {
    faceReferences: new Map(
      [...source.faceReferences].filter(([handle]) => faces.has(handle))
    ),
    edgeReferences: new Map(
      [...source.edgeReferences].filter(([handle]) => edges.has(handle))
    ),
    diagnostics: includeDiagnostics ? [...source.diagnostics] : []
  };
}

/** A compound import is one document body, not an instruction to fuse it. */
function offsetCompoundFace(
  kernel: RemusKernel,
  target: ExactShape,
  operation: Extract<DirectEditOperation, { kind: 'offset-face' }>,
  scope: Record<string, number>,
  onAdvisory: ((message: string) => void) | undefined,
  chamferSetbacks: readonly ChamferSetback[],
  chamferInput?: readonly number[]
): ExactShape {
  if (operation.faceReference && !target.lineage) {
    throw new Error(
      'Direct-edit face is stale: the body has no verified face references.'
    );
  }
  const { face } = resolveDirectEditFaceInSolids(
    kernel,
    target.solids,
    operation,
    target.lineage
  );
  const ownerIndex = target.solids.findIndex((solid) =>
    kernel.getSolidFaces(solid).includes(face)
  );
  const owner = target.solids[ownerIndex]!;
  const ownerLineage = target.lineage
    ? lineageForSolids(kernel, target.lineage, [owner], true)
    : undefined;
  // Reuse the single-solid path and all of its measurement, validity and
  // exact-surface guards. Nothing is published until those checks succeed.
  const edited = applyDirectEdit(
    kernel,
    {
      solids: [owner],
      ...(ownerLineage ? { lineage: ownerLineage } : {})
    },
    operation,
    scope,
    undefined,
    false,
    onAdvisory,
    chamferSetbacks,
    chamferInput
  );
  const solids = target.solids.flatMap((solid, index) =>
    index === ownerIndex ? edited.solids : [solid]
  );
  if (!target.lineage) return { solids };
  const preserved = lineageForSolids(
    kernel,
    target.lineage,
    target.solids.filter((_, index) => index !== ownerIndex),
    false
  );
  // An edit with no construction history names its output by predicted
  // carrier even without a producing feature; otherwise only unchanged
  // witnesses cross.
  const changed = edited.lineageByPredictedCarrier
    ? edited.lineage
    : propagateRemusUnchangedDirectEditLineage(
        ownerLineage,
        edited.solids.flatMap((solid) =>
          topologyCandidatesForSolid(kernel, solid)
        )
      );
  return {
    solids,
    lineage: mergeRemusLineageStates([preserved, ...(changed ? [changed] : [])])
  };
}

export function resolveFaceByFingerprint(
  kernel: RemusKernel,
  solid: number,
  faceHash: number
): number {
  const matches = faceHandlesByFingerprint(kernel, solid).get(faceHash) ?? [];
  if (matches.length === 0) {
    throw unresolvedReferenceError(
      'face',
      faceHash,
      kernel.getSolidFaces(solid).length
    );
  }
  if (matches.length > 1) {
    throw ambiguousReferenceError('face');
  }
  return matches[0]!;
}

/**
 * Replace a through-hole's bore with one at the requested diameter.
 *
 * OpenCascade plugs the bore and then cuts the new one through the closed
 * body. That is `(body ∪ bore) \ newBore`, and because the bore is void in
 * `body` and the extension past each end sits outside it, the same set is
 * reached with a single boolean: cutting the new bore straight through when
 * it is wider, or fusing the annulus between the two radii when it is
 * narrower. Both forms are exact and produce identical volumes — see the
 * cross-kernel agreement test — but the single boolean skips the plug fuse,
 * which Remus frequently declines to do analytically. The extension past
 * both ends is OpenCascade's, so a hole through a slanted opening is trimmed
 * identically on either kernel.
 */
/**
 * The ends of a bore's wall that a wider cutter must stop on exactly.
 *
 * The cutter runs past both ends of the wall, and past an internal step that
 * cuts the material beyond it: a counterbore's shoulder sank by the cutter's
 * overtravel (#2135). An end is held only when the exact topology positively
 * identifies a flat step there: every face across the wall's circular rim at
 * that end is a plane square to the axis, and one of them is
 * - a shoulder, facing into the wall's span (a counterbore's or a blind
 *   stepped bore's shoulder, with material just past the end), or
 * - the ceiling of a coaxial pocket: facing away from the wall, and bounded
 *   by a full circle of a coaxial cylinder wider than the wall that runs on
 *   past its plane, to a far rim of any shape. A full circle bounding the plane
 *   face around the rim is that face's outer loop, so the cylinder is a
 *   pocket's concave wall; a raised pad's convex arc is not one.
 * An end is also held when every face across its rim is either such a
 * shoulder or a coaxial cone or torus that turns in from the rim and lies,
 * whole, inside the wall's radius and past its end (#2794): a conical step
 * down to a narrower bore, a bead fused into the bore, or a round on the
 * concave corner of a shoulder. The material just past such an end sits at
 * the wall's own radius, so any overtravel would cut into the feature.
 * Every other end (an open mouth, a countersink, a slanted or outward-rounded
 * end, a groove, anything ambiguous) is left to the cut `main` always made.
 * `steps` lists the held pockets' radii, which a wider cut is staged through.
 */
function throughHoleHeldEnds(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: ThroughHoleGeometry,
  tolerance: number
): { start: boolean; end: boolean; steps: number[]; across: number[] } {
  const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
  if (!axis) throw new Error('The selected face has a degenerate axis.');
  const steps: number[] = [];
  const heldAcross: number[] = [];
  const facesOfEdge = new Map<number, number[]>();
  for (const candidate of kernel.getSolidFaces(solid))
    for (const edge of kernel.getFaceEdges(candidate)) {
      const owners = facesOfEdge.get(edge);
      if (owners) owners.push(candidate);
      else facesOfEdge.set(edge, [candidate]);
    }
  const across = (edge: number, except: number) =>
    (facesOfEdge.get(edge) ?? []).filter((owner) => owner !== except);
  // A coaxial circle edge running a full revolution, not an arc of one.
  const circleOf = (edge: number) => {
    const circle = coaxialEdgeCircle(
      kernel,
      edge,
      geometry.axisStart,
      axis,
      tolerance
    );
    return circle &&
      Math.abs(kernel.edgeLength(edge) - 2 * Math.PI * circle.radius) <=
        2 * Math.PI * tolerance
      ? circle
      : null;
  };
  // Coaxial circles or arcs of them, grouped by axial position and radius;
  // only groups whose arcs together run a full revolution are kept. A
  // boolean can leave a rim split into pieces.
  const fullRings = (edges: Iterable<number>, match: number) => {
    const rings: {
      at: number;
      radius: number;
      edges: number[];
      run: number;
    }[] = [];
    const strays: number[] = [];
    for (const edge of edges) {
      const circle = coaxialEdgeCircle(
        kernel,
        edge,
        geometry.axisStart,
        axis,
        tolerance
      );
      if (!circle) {
        strays.push(edge);
        continue;
      }
      let ring = rings.find(
        (entry) =>
          Math.abs(entry.at - circle.at) <= match &&
          Math.abs(entry.radius - circle.radius) <= match
      );
      if (!ring) {
        ring = { ...circle, edges: [], run: 0 };
        rings.push(ring);
      }
      ring.edges.push(edge);
      ring.run += kernel.edgeLength(edge);
    }
    return {
      rings: rings.filter(
        (ring) =>
          Math.abs(ring.run - 2 * Math.PI * ring.radius) <=
          2 * Math.PI * tolerance
      ),
      partial: rings.filter(
        (ring) =>
          Math.abs(ring.run - 2 * Math.PI * ring.radius) >
          2 * Math.PI * tolerance
      ),
      strays
    };
  };
  const squarePlane = (candidate: number) => {
    const measured = measureFaceGeometry(kernel, candidate);
    return measured?.surfaceType === 'plane' &&
      measured.normal !== undefined &&
      Math.abs(Math.abs(dot(measured.normal, axis)) - 1) <= 1e-9
      ? measured.normal
      : null;
  };
  // A pocket's concave wall: a cylinder of `radius` across the ceiling's full
  // circle at `ceiling`, lying wholly past it and running on past it. The
  // full circle lies on it, so it is coaxial. Its far rim may be any curve:
  // a pocket can exit through a slanted face, where that rim is an ellipse,
  // not a circle (#2800). Its reach is read at 65 points along each edge's
  // exact curve, which find an elliptical arc's deepest point between its
  // ends to within about 0.1% of its depth; neither the arc's vertices nor
  // the kernel's domain (read from them) show it. Every such point lies on
  // the wall, so a wall found to run on does. Its outward normal must point
  // toward the axis: a raised pad's convex wall is not a pocket's, even
  // where it stays past the bore's end. A value the kernel cannot read
  // throws, and is refused.
  const pocketWall = (
    candidate: number,
    radius: number,
    ceiling: number,
    outward: number
  ) => {
    const measured = measureFaceGeometry(kernel, candidate);
    if (
      measured?.surfaceType !== 'cylinder' ||
      !(Math.abs(measured.radius! - radius) <= tolerance)
    )
      return false;
    const vector = (values: ArrayLike<number>) =>
      finiteVec3(Array.from(values))!;
    // The offset of a point from `axisStart`.
    const offset = (values: ArrayLike<number>) =>
      subtract(vector(values), geometry.axisStart);
    try {
      let deepest = 0;
      for (const edge of kernel.getFaceEdges(candidate)) {
        const [from, to] = kernel.getEdgeParamSpan(edge);
        // 1/64 is exact, so the last step lands on the end.
        for (let step = 0; step <= 1; step += 1 / 64) {
          const reach =
            (dot(
              offset(
                kernel.evaluateEdgeCurve(edge, from! + (to! - from!) * step)
              ),
              axis
            ) -
              ceiling) *
            outward;
          if (reach < -tolerance) return false;
          deepest = Math.max(deepest, reach);
        }
      }
      // A cylinder's normal is square to its own axis, so against a point's
      // offset from that axis it reads the radial direction exactly, at any
      // point of the surface and however the wall is tilted.
      const [u, , v] = kernel.getSurfaceDomain(candidate);
      return (
        deepest > DIRECT_EDIT_TOLERANCE &&
        dot(
          vector(kernel.evaluateSurfaceNormal(candidate, u!, v!)),
          subtract(
            vector(kernel.evaluateSurface(candidate, u!, v!)),
            measured.axisStart!
          )
        ) < 0
      );
    } catch {
      return false;
    }
  };
  // A coaxial cone or torus across the rim at `at` that runs from the rim
  // inward and past the end, never wider than the wall nor back along it.
  // Its boundary must be two full coaxial circles (the rim and one more,
  // each possibly split into arcs) and seams; every tessellation vertex must
  // lie on its profile in the axial half-plane, which confirms the surface
  // is coaxial. A torus's two circles split its profile into two arcs, and a
  // vertex picks which one is the face; the arc's extremes are then exact.
  // Radial and profile comparisons use a tolerance scaled by the wall's
  // radius, not its length: on a long bore the rim tolerance would pass a
  // shallow groove as a step in, or miss a shallow step.
  // A boolean or a STEP file can split the surface into several faces (two
  // half-cones, say) that meet along edges of their own: `faces` are judged
  // together as one face, bounded by the edges no two of them share.
  const fine = Math.max(DIRECT_EDIT_TOLERANCE, geometry.radius * 1e-6);
  const turnsInward = (faces: number[], at: number, outward: number) => {
    const type = surfaceTypeOf(kernel, faces[0]!);
    if (
      (type !== 'cone' && type !== 'torus') ||
      faces.some((candidate) => surfaceTypeOf(kernel, candidate) !== type)
    )
      return false;
    const group = new Set(faces);
    const owners = (edge: number) => facesOfEdge.get(edge) ?? [];
    const boundary = new Set<number>();
    for (const candidate of faces)
      for (const edge of kernel.getFaceEdges(candidate))
        if (owners(edge).filter((owner) => group.has(owner)).length < 2)
          boundary.add(edge);
    const { rings, partial, strays } = fullRings(boundary, fine);
    if (
      partial.length > 0 ||
      strays.some((edge) => owners(edge).some((owner) => !group.has(owner)))
    )
      return false;
    const rimIndex = rings.findIndex(
      (ring) =>
        Math.abs(ring.at - at) <= tolerance &&
        Math.abs(ring.radius - geometry.radius) <= fine
    );
    if (rings.length !== 2 || rimIndex < 0) return false;
    const other = rings[1 - rimIndex]!;
    const past = (position: number) => (position - at) * outward >= -fine;
    const profile: { at: number; radius: number }[] = [];
    try {
      for (const candidate of faces) {
        const mesh = kernel.tessellateFace(
          candidate,
          Math.max(fine, geometry.radius * 1e-3)
        );
        try {
          const positions = mesh.positions;
          for (let index = 0; index + 2 < positions.length; index += 3) {
            const offset = subtract(
              {
                x: positions[index]!,
                y: positions[index + 1]!,
                z: positions[index + 2]!
              },
              geometry.axisStart
            );
            const along = dot(offset, axis);
            profile.push({
              at: along,
              radius: length(subtract(offset, scale(axis, along)))
            });
          }
        } finally {
          mesh.free();
        }
      }
    } catch {
      return false;
    }
    if (profile.length === 0) return false;
    if (type === 'cone') {
      // A cone's radius runs linearly along it, so its two circles are its
      // extremes: one narrower than the wall, past the end.
      const span = {
        at: other.at - at,
        radius: other.radius - geometry.radius
      };
      const reach = Math.hypot(span.at, span.radius);
      return (
        other.radius < geometry.radius - fine &&
        (other.at - at) * outward > fine &&
        profile.every(
          (vertex) =>
            Math.abs(
              (vertex.at - at) * span.radius -
                (vertex.radius - geometry.radius) * span.at
            ) /
              reach <=
            fine
        )
      );
    }
    // Every face's vertices are checked against this one face's profile.
    const record = analyticSurfaceRecord(kernel, faces[0]!);
    const centre = finiteVec3(record?.center);
    const major = record?.majorRadius;
    const minor = record?.minorRadius;
    if (
      !centre ||
      typeof major !== 'number' ||
      typeof minor !== 'number' ||
      !(minor > fine)
    )
      return false;
    const centreAt = dot(subtract(centre, geometry.axisStart), axis);
    const angleOf = (point: { at: number; radius: number }) =>
      Math.atan2(point.at - centreAt, point.radius - major);
    const onProfile = (point: { at: number; radius: number }) =>
      Math.abs(Math.hypot(point.at - centreAt, point.radius - major) - minor) <=
      fine;
    if (!rings.every(onProfile) || !profile.every(onProfile)) return false;
    // Angles counter-clockwise from `from`, in [0, 2π).
    const turn = (from: number, to: number) =>
      (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const start = angleOf(rings[rimIndex]!);
    const sweep = turn(start, angleOf(other));
    // An angle closer than the tolerance's to either end of the arc does not
    // tell the two arcs apart.
    const margin = (4 * fine) / minor;
    const sample = profile
      .map((vertex) => turn(start, angleOf(vertex)))
      .find(
        (angle) =>
          Math.abs(angle - sweep) > margin &&
          angle > margin &&
          angle < 2 * Math.PI - margin
      );
    if (sample === undefined) return false;
    // The face is the arc from the rim to the other circle that holds the
    // sample, running counter-clockwise or the other way round.
    const forward = sample < sweep;
    const contains = (angle: number) => {
      const offset = turn(start, angle);
      return forward ? offset <= sweep : offset === 0 || offset >= sweep;
    };
    const widest = contains(0)
      ? major + minor
      : Math.max(geometry.radius, other.radius);
    return (
      widest <= geometry.radius + fine &&
      past(other.at) &&
      (!contains(Math.PI / 2) || past(centreAt + minor)) &&
      (!contains(-Math.PI / 2) || past(centreAt - minor))
    );
  };
  const rims = fullRings(kernel.getFaceEdges(face), tolerance).rings.flatMap(
    (ring) =>
      Math.abs(ring.radius - geometry.radius) <= tolerance
        ? ring.edges.map((edge) => ({ edge, at: ring.at }))
        : []
  );
  const held = (at: number, outward: number) => {
    const rim = new Set(
      rims
        .filter((entry) => Math.abs(entry.at - at) <= tolerance)
        .map((entry) => entry.edge)
    );
    const planes = [...new Set([...rim].flatMap((edge) => across(edge, face)))];
    if (planes.length === 0) return false;
    const normals = planes.map(squarePlane);
    if (normals.some((normal) => normal === null)) {
      // Curved faces that meet one another are pieces of one surface.
      const curved = new Set(planes.filter((_, index) => !normals[index]));
      const groups: number[][] = [];
      const grouped = new Set<number>();
      for (const first of curved) {
        if (grouped.has(first)) continue;
        const group = [first];
        grouped.add(first);
        for (let index = 0; index < group.length; index++)
          for (const edge of kernel.getFaceEdges(group[index]!))
            for (const next of across(edge, group[index]!))
              if (curved.has(next) && !grouped.has(next)) {
                grouped.add(next);
                group.push(next);
              }
        groups.push(group);
      }
      const isHeld =
        normals.every(
          (normal) => normal === null || dot(normal, axis) * outward < 0
        ) && groups.every((group) => turnsInward(group, at, outward));
      if (isHeld) heldAcross.push(...planes);
      return isHeld;
    }
    // A rim split into arcs can meet several planes, all in the rim's plane.
    // All of them shoulders: held. A shoulder beside a plane facing away is
    // half an open mouth: not held. All facing away: held only when the
    // connected coplanar region they belong to is a pocket's ceiling, bounded
    // by a full circle of the pocket's wall (a ceiling can be split into
    // faces only one of which reaches that wall).
    const into = normals.map((normal) => dot(normal!, axis) * outward < 0);
    if (into.every(Boolean)) return true;
    if (into.some(Boolean)) return false;
    // In the rim's plane: both the face's boundary and its own analytic
    // plane, over that boundary, lie within the radius-scaled part of the rim
    // tolerance of the rim's plane. Checking both admits a ceiling whose seam
    // or plane sits off Z by an edge-tolerance sliver. The full rim tolerance
    // scales with the wall's length and would let the search climb a shallow
    // ramp.
    const level = Math.max(DIRECT_EDIT_TOLERANCE, geometry.radius * 1e-5);
    const coplanar = (candidate: number) => {
      const normal = squarePlane(candidate);
      if (normal === null || dot(normal, axis) * outward <= 0) return false;
      const record = analyticSurfaceRecord(kernel, candidate);
      const raw = finiteVec3(record?.normal);
      const scale = raw === null ? 0 : Math.hypot(raw.x, raw.y, raw.z);
      if (
        raw === null ||
        !(scale > 0) ||
        typeof record?.d !== 'number' ||
        !Number.isFinite(record.d)
      )
        return false;
      const unit = { x: raw.x / scale, y: raw.y / scale, z: raw.z / scale };
      const offset = record.d / scale;
      return Array.from(kernel.getFaceEdges(candidate)).every((edge) => {
        const points = kernel.tessellateEdge(edge, tolerance);
        for (let index = 0; index + 2 < points.length; index += 3) {
          const point = {
            x: points[index]!,
            y: points[index + 1]!,
            z: points[index + 2]!
          };
          const off = dot(unit, point) - offset;
          const onPlane = {
            x: point.x - off * unit.x,
            y: point.y - off * unit.y,
            z: point.z - off * unit.z
          };
          const height = (value: Vec3) =>
            Math.abs(dot(subtract(value, geometry.axisStart), axis) - at);
          if (height(point) > level || height(onPlane) > level) return false;
        }
        return points.length >= 3;
      });
    };
    const region = new Set(planes);
    const pending = [...planes];
    while (pending.length > 0) {
      const plane = pending.pop()!;
      for (const edge of kernel.getFaceEdges(plane)) {
        if (rim.has(edge)) continue;
        for (const next of across(edge, plane))
          if (!region.has(next) && coplanar(next)) {
            region.add(next);
            pending.push(next);
          }
      }
    }
    const found: number[] = [];
    for (const plane of region)
      for (const edge of kernel.getFaceEdges(plane)) {
        if (rim.has(edge)) continue;
        const circle = circleOf(edge);
        if (
          circle !== null &&
          Math.abs(circle.at - at) <= tolerance &&
          circle.radius > geometry.radius + tolerance &&
          across(edge, plane).some((wall) =>
            pocketWall(wall, circle.radius, circle.at, outward)
          )
        )
          found.push(circle.radius);
      }
    steps.push(...found);
    return found.length > 0;
  };
  return {
    start: held(0, -1),
    end: held(geometry.axialLength, 1),
    steps,
    across: heldAcross
  };
}

/**
 * Thrown when the wider bore cannot be cut exactly without moving another
 * feature (a held end's step, or material beyond an open end); shown as
 * written.
 */
class HeldEndCutRefused extends Error {}

/** Thrown when a widened bore cannot stop short of material beyond it. */
class SparedCutRefused extends HeldEndCutRefused {
  constructor(radius: number) {
    super(
      `Through-hole diameter ${formatSize(radius * 2)} would cut into ` +
        'material along the hole’s axis beyond the selected wall, with no ' +
        'gap to stop in before it, so the resize was not applied.'
    );
  }
}

/**
 * The part of `span` (axial positions from `axisStart`) that a cutter of
 * `radius` may run along without reaching material beyond the selected wall.
 *
 * Past an end that is not held, the cutter runs on: through a countersunk
 * mouth to the body's full depth, or by its overtravel. Whatever lay along
 * the axis beyond the end, inside the new radius, was cut with it: a second
 * plate's narrower coaxial bore was widened across an empty gap (#2793).
 * The material the cutter takes is split exactly into its disconnected
 * regions. The hole's own is the region against the selected wall, found by
 * points just outside the wall at its mid-span; every region that lies along
 * the axis wholly beyond it is spared by stopping the cutter halfway across
 * the empty gap before it, where its cap meets no face. A region beside the
 * wall's own reach is in the new bore's way and is cut as always. One that
 * reaches past the wall's region with no gap along the axis between them
 * cannot be spared by a square cap, so the resize is refused.
 *
 * The regions' reach is read from their tessellation, which is exact on a
 * plane square to the axis but can fall short of a curved boundary's
 * extreme, so a gap narrower than that error could put the cap inside a
 * spared region, or short of the end of one it must cut. So the shortened
 * cutter, and the original cutter's run past each of its caps, are split into
 * regions again: the shortened cutter must meet exactly the regions it does
 * not spare, and each run past a cap exactly the regions spared on that side.
 * A cap inside any region splits it and adds a sliver to one count or the
 * other. The check is topological; the body's volume is not compared, since
 * Remus may measure a body with a NURBS-trimmed quadric face on its mesh.
 *
 * `span` itself comes back, with `shortened` false, when there is nothing to
 * spare, or when the regions cannot be computed or the wall's region not
 * found; the cut then runs exactly as it always has.
 */
function sparedSpan(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: ThroughHoleGeometry,
  axis: Vec3,
  radius: number,
  span: [number, number],
  cylinder: (span: [number, number], radius: number) => number
): { span: [number, number]; shortened: boolean } {
  // The regions' reach is read from tessellations to this deflection.
  const deflection = Math.max(DIRECT_EDIT_TOLERANCE, geometry.radius * 1e-4);
  const unchanged = { span, shortened: false };
  const tool = cylinder(span, radius);
  let regions: number[];
  try {
    regions = Array.from(
      kernel.getCompoundSolids(kernel.booleanRegions('intersect', tool, solid))
    );
  } catch {
    return unchanged;
  } finally {
    kernel.deleteSolid(tool);
  }
  // The regions stay owned by the kernel's region compound, which has no
  // release call: they are left to the build's arena, never deleted.
  if (regions.length < 2) return unchanged;
  const along = (point: Vec3) => dot(subtract(point, geometry.axisStart), axis);
  // Just outside the wall at its mid-span, in each direction the wall faces.
  const nudge = Math.min(
    (radius - geometry.radius) / 2,
    Math.max(DIRECT_EDIT_TOLERANCE * 10, geometry.radius * 1e-3)
  );
  const directions: Vec3[] = [];
  try {
    const mesh = kernel.tessellateFace(face, geometry.radius * 1e-2);
    try {
      const positions = mesh.positions;
      for (let index = 0; index + 2 < positions.length; index += 3) {
        const offset = subtract(
          {
            x: positions[index]!,
            y: positions[index + 1]!,
            z: positions[index + 2]!
          },
          geometry.axisStart
        );
        const radial = normalized(
          subtract(offset, scale(axis, dot(offset, axis)))
        );
        if (
          radial &&
          directions.length < 16 &&
          directions.every((seen) => dot(seen, radial) < Math.cos(0.2))
        )
          directions.push(radial);
      }
    } finally {
      mesh.free();
    }
  } catch {
    return unchanged;
  }
  const middle = add(geometry.axisStart, scale(axis, geometry.axialLength / 2));
  const witnesses = directions.map((radial) =>
    add(middle, scale(radial, geometry.radius + nudge))
  );
  const wall = regions.filter((region) =>
    witnesses.some(
      (point) =>
        kernel.classifyPoint(
          region,
          point.x,
          point.y,
          point.z,
          nudge * 1e-3
        ) === 'inside'
    )
  );
  if (wall.length === 0 || wall.length === regions.length) return unchanged;
  // Each region's reach along the axis, from its tessellation.
  const reachOf = (region: number): [number, number] => {
    const mesh = kernel.tessellateSolid(region, deflection);
    try {
      let low = Infinity;
      let high = -Infinity;
      const positions = mesh.positions;
      for (let index = 0; index + 2 < positions.length; index += 3) {
        const at = along({
          x: positions[index]!,
          y: positions[index + 1]!,
          z: positions[index + 2]!
        });
        low = Math.min(low, at);
        high = Math.max(high, at);
      }
      return [low, high];
    } finally {
      mesh.free();
    }
  };
  let reaches: [number, number][];
  try {
    reaches = regions.map(reachOf);
  } catch {
    return unchanged;
  }
  if (reaches.some((reach) => !reach.every(Number.isFinite))) return unchanged;
  let low = Infinity;
  let high = -Infinity;
  regions.forEach((region, index) => {
    if (!wall.includes(region)) return;
    low = Math.min(low, reaches[index]![0]);
    high = Math.max(high, reaches[index]![1]);
  });
  let [from, to] = span;
  for (const [index, region] of regions.entries()) {
    if (wall.includes(region)) continue;
    const [start, end] = reaches[index]!;
    if (start > high) to = Math.min(to, (high + start) / 2);
    else if (end < low) from = Math.max(from, (end + low) / 2);
    else if (start < low || end > high) throw new SparedCutRefused(radius);
  }
  if (from === span[0] && to === span[1]) return unchanged;
  const shortened: [number, number] = [from, to];
  // How many regions the cutter over `part` meets: through the cylinder, or
  // (where a cap in a groove's hollow is refused, as the cut itself may be)
  // through the annulus outside the old bore. Null when both are refused.
  const regionsOver = (part: [number, number]): number | null => {
    const tools = [
      () => cylinder(part, radius),
      () =>
        exactCut(
          kernel,
          cylinder(part, radius),
          cylinder([part[0] - 1, part[1] + 1], geometry.radius)
        )
    ];
    for (const make of tools) {
      let check: number | null = null;
      try {
        check = make();
        return kernel.getCompoundSolids(
          kernel.booleanRegions('intersect', check, solid)
        ).length;
      } catch {
        // Try the next tool.
      } finally {
        if (check !== null) kernel.deleteSolid(check);
      }
    }
    return null;
  };
  const count = (keep: (reach: [number, number]) => boolean) =>
    reaches.filter(keep).length;
  if (
    regionsOver(shortened) !==
      count(([start, end]) => start <= high && end >= low) ||
    (to < span[1] &&
      regionsOver([to, span[1]]) !== count(([start]) => start > high)) ||
    (from > span[0] &&
      regionsOver([span[0], from]) !== count(([, end]) => end < low))
  )
    throw new SparedCutRefused(radius);
  return { span: shortened, shortened: true };
}

/**
 * Cut the wider bore. At a chamfered mouth the cutter must clear the body's
 * whole extent along the axis, not just the straight wall. A short cutter can
 * succeed while leaving its end cap inside the cone: a shelf and a hidden
 * pocket beneath the unchanged chamfer. Run through the mouth so the cone
 * meets the new bore, keeping its carrier until the bore consumes it.
 * Other holes retain the bounded cut and its existing full-depth fallback.
 *
 * Both cuts stop exactly on an end `throughHoleHeldEnds` holds and run
 * past every other end exactly as they always have. When a held end's cut
 * is refused, the annulus between the two radii over the wall's span is cut
 * instead: the same solid, since the old bore is empty, and one the kernel
 * accepts where the new wall lies close to the old one (#2790). A wall
 * widened past held pockets' radii is cut in stages, first to a pocket's
 * radius (or through each in turn) and then the annulus beyond it, which the
 * kernel accepts where the new wall lies close to a pocket's.
 */
function enlargeThroughHole(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: ThroughHoleGeometry,
  radius: number,
  newBore: number,
  extension: number,
  held: { start: boolean; end: boolean; steps: number[]; across: number[] }
): { solid: number; boundedCutter: boolean } {
  const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
  if (!axis) throw new Error('The selected face has a degenerate axis.');
  const boreEdges = new Set(kernel.getFaceEdges(face));
  // A cone across a held end is a step in, not a countersunk mouth: the
  // cutter stops on its rim, and it must not send the other end full depth.
  const hasConicalMouth = [...kernel.getSolidFaces(solid)].some(
    (candidate) =>
      !held.across.includes(candidate) &&
      surfaceTypeOf(kernel, candidate) === 'cone' &&
      [...kernel.getFaceEdges(candidate)].some((edge) => boreEdges.has(edge))
  );
  const along = (point: Vec3) => dot(subtract(point, geometry.axisStart), axis);
  // Axial positions (from axisStart) between which the cutter runs.
  const fullDepth = (): [number, number] => {
    const bounds = kernel.boundingBox(solid);
    if (bounds.length !== 6 || !bounds.every(Number.isFinite))
      throw new Error('The through-hole’s full depth could not be measured.');
    const reach: number[] = [];
    for (const x of [bounds[0]!, bounds[3]!])
      for (const y of [bounds[1]!, bounds[4]!])
        for (const z of [bounds[2]!, bounds[5]!])
          reach.push(along({ x, y, z }));
    const margin = Math.max(1, radius);
    return [
      held.start ? 0 : Math.min(...reach) - margin,
      held.end ? geometry.axialLength : Math.max(...reach) + margin
    ];
  };
  const bounded = (): [number, number] => [
    held.start ? 0 : -extension,
    held.end ? geometry.axialLength : geometry.axialLength + extension
  ];
  const cylinder = ([from, to]: [number, number], r: number) =>
    cylinderAlongAxis(
      kernel,
      add(geometry.axisStart, scale(axis, from)),
      add(geometry.axisStart, scale(axis, to)),
      r
    );
  const cut = (span: [number, number]) =>
    exactCut(kernel, solid, cylinder(span, radius));
  // Cut through each of `radii` in turn, then the ring from the last (or
  // the old wall) out to the new radius; the bore inside is empty.
  const staged =
    (radii: number[]) =>
    (span: [number, number]): number => {
      let current = solid;
      for (const r of radii)
        current = exactCut(kernel, current, cylinder(span, r));
      const inner = radii[radii.length - 1] ?? geometry.radius;
      return exactCut(
        kernel,
        current,
        exactCut(
          kernel,
          cylinder(span, radius),
          cylinder([span[0] - 1, span[1] + 1], inner)
        )
      );
    };
  const steps = [...new Set(held.steps)]
    .filter((r) => r < radius - DIRECT_EDIT_TOLERANCE)
    .sort((x, y) => y - x);
  // The plain cut; the annulus; staged through each held pocket's radius
  // alone, widest first; then through all of them, narrowest first.
  const attempts = [
    cut,
    staged([]),
    ...steps.map((r) => staged([r])),
    ...(steps.length > 1 ? [staged([...steps].reverse())] : [])
  ];
  // Stop short of material along the axis beyond the wall (#2793).
  const spared = (span: [number, number]) =>
    sparedSpan(kernel, solid, face, geometry, axis, radius, span, cylinder);
  if (!held.start && !held.end) {
    // Neither end is a step: the cut this function always made, stopped
    // short of anything beyond the wall. A cutter stopped in a gap can end
    // inside a groove's hollow, where the kernel may refuse the plain cut
    // and accept the annulus.
    const sparedCut = (spare: ReturnType<typeof sparedSpan>) => {
      try {
        return cut(spare.span);
      } catch {
        return staged([])(spare.span);
      }
    };
    const fullDepthCut = () => {
      const spare = spared(fullDepth());
      return {
        solid: spare.shortened ? sparedCut(spare) : cut(spare.span),
        boundedCutter: false
      };
    };
    if (hasConicalMouth) return fullDepthCut();
    const near = spared(bounded());
    try {
      return {
        solid: near.shortened
          ? sparedCut(near)
          : exactCut(kernel, solid, newBore),
        boundedCutter: true
      };
    } catch {
      return fullDepthCut();
    }
  }
  const spans = hasConicalMouth ? [fullDepth] : [bounded, fullDepth];
  for (const reach of spans) {
    const spare = spared(reach());
    for (const attempt of attempts) {
      try {
        return {
          solid: attempt(spare.span),
          boundedCutter: !hasConicalMouth && reach === spans[0]
        };
      } catch {
        // Try the next construction.
      }
    }
  }
  throw new HeldEndCutRefused(
    `Through-hole diameter ${formatSize(radius * 2)} could not be cut exactly ` +
      'where the hole steps to another diameter. Cutting past that step would ' +
      'move it, so the resize was not applied. A different diameter may ' +
      'succeed.'
  );
}

/**
 * Where a circular edge sits on the hole axis — its axial distance from
 * `origin` and its radius — or `null` unless the kernel proves it lies on a
 * circle centred on that axis in a plane square to it. Arcs count: a boolean
 * can leave a rim split into pieces.
 */
function coaxialEdgeCircle(
  kernel: RemusKernel,
  edge: number,
  origin: Vec3,
  axis: Vec3,
  tolerance: number
): { at: number; radius: number } | null {
  const circle = brepEdgeCurve(
    kernel,
    edge,
    Array.from(kernel.tessellateEdge(edge, tolerance))
  )?.circle;
  if (!circle || Math.abs(Math.abs(dot(circle.axis, axis)) - 1) > 1e-6) {
    return null;
  }
  const offset = subtract(circle.center, origin);
  const at = dot(offset, axis);
  if (length(subtract(offset, scale(axis, at))) > tolerance) return null;
  return { at, radius: circle.radius };
}

/**
 * A fillet rounding one end of a through-hole: a torus coaxial with the
 * bore, running from the bore's end circle out onto an end face (a mouth),
 * or in onto the shoulder of a stepped bore (#2785).
 */
interface ThroughHoleRimFillet {
  /** Axial distance from `axisStart` of the face the fillet runs onto. */
  faceAt: number;
  radius: number;
  /**
   * Set for a round that runs inward onto a shoulder: the radius of the
   * shoulder's inner edge, which the round must stay outside of to have a
   * shoulder to run onto.
   */
  shoulderInnerRadius?: number;
}

/** The radius of the circle where a rim fillet meets the face it runs onto. */
function rimFilletFaceRadius(
  fillet: ThroughHoleRimFillet,
  boreRadius: number
): number {
  return fillet.shoulderInnerRadius === undefined
    ? boreRadius + fillet.radius
    : boreRadius - fillet.radius;
}

/**
 * The inner radius of the planar shoulder a round runs onto along `edge`, or
 * `null` unless that shoulder is a coaxial annulus whose inner boundary the
 * kernel proves to be circles on the axis.
 */
function shoulderInnerRadius(
  kernel: RemusKernel,
  solid: number,
  edge: number,
  origin: Vec3,
  axis: Vec3,
  outer: { at: number; radius: number },
  tolerance: number
): number | null {
  const shoulders = Array.from(kernel.getSolidFaces(solid)).filter(
    (face) =>
      surfaceTypeOf(kernel, face) === 'plane' &&
      kernel.getFaceEdges(face).includes(edge)
  );
  if (shoulders.length !== 1) return null;
  let inner: number | null = null;
  for (const boundary of kernel.getFaceEdges(shoulders[0]!)) {
    const circle = coaxialEdgeCircle(kernel, boundary, origin, axis, tolerance);
    if (!circle || Math.abs(circle.at - outer.at) > tolerance) return null;
    if (Math.abs(circle.radius - outer.radius) <= tolerance) continue;
    if (circle.radius > outer.radius) return null;
    inner = Math.max(inner ?? 0, circle.radius);
  }
  return inner;
}

/**
 * The fillets on a through-hole's ends: mouths rounded onto an end face and
 * shoulders rounded where a stepped bore narrows. A torus touching the bore
 * that cannot be read as one makes the answer `null`, and the plain resize
 * runs as it always has. Chamfered mouths are not listed: a countersink keeps
 * its diameter when the bore under it changes.
 */
function throughHoleRimFillets(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: ThroughHoleGeometry,
  tolerance: number
): ThroughHoleRimFillet[] | null {
  const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
  if (!axis) return null;
  const boreEdges = new Set(kernel.getFaceEdges(face));
  const fillets: ThroughHoleRimFillet[] = [];
  for (const neighbour of kernel.getSolidFaces(solid)) {
    if (
      neighbour === face ||
      surfaceTypeOf(kernel, neighbour) !== 'torus' ||
      !kernel.getFaceEdges(neighbour).some((edge) => boreEdges.has(edge))
    ) {
      continue;
    }
    const circles = Array.from(kernel.getFaceEdges(neighbour))
      .map((edge) => ({
        edge,
        bore: boreEdges.has(edge),
        circle: coaxialEdgeCircle(
          kernel,
          edge,
          geometry.axisStart,
          axis,
          tolerance
        )
      }))
      .filter((entry) => entry.circle !== null);
    const inner = circles.find((entry) => entry.bore)?.circle;
    const outerEntry = circles.find((entry) => !entry.bore);
    const outer = outerEntry?.circle;
    if (!inner || !outerEntry || !outer) return null;
    const boreEnd =
      Math.abs(inner.at) <= tolerance
        ? 0
        : Math.abs(inner.at - geometry.axialLength) <= tolerance
          ? geometry.axialLength
          : null;
    // Outward onto an end face for a mouth; inward onto a shoulder (#2785).
    const shoulder = outer.radius < geometry.radius;
    const radius = Math.abs(outer.radius - geometry.radius);
    if (
      boreEnd === null ||
      Math.abs(inner.radius - geometry.radius) > tolerance ||
      radius <= tolerance ||
      // Beyond the bore's end, never back along the wall.
      (boreEnd === 0 ? outer.at >= 0 : outer.at <= geometry.axialLength) ||
      // A quarter round: as far down the bore as it reaches across the face.
      Math.abs(Math.abs(outer.at - boreEnd) - radius) > tolerance
    ) {
      return null;
    }
    if (!shoulder) {
      fillets.push({ faceAt: outer.at, radius });
      continue;
    }
    const innerRadius = shoulderInnerRadius(
      kernel,
      solid,
      outerEntry.edge,
      geometry.axisStart,
      axis,
      outer,
      tolerance
    );
    if (innerRadius === null) return null;
    fillets.push({
      faceAt: outer.at,
      radius,
      shoulderInnerRadius: innerRadius
    });
  }
  return fillets;
}

/**
 * Resize a through-hole whose mouths are filleted, keeping each fillet's
 * radius on the new rim.
 *
 * The plain resize only rebuilds the bore wall, so a narrower bore left the
 * old fillet standing at the old diameter as a groove around it, and a fuse
 * that met the fillet could refuse outright ("does not fit this body"). A
 * filleted shoulder of a stepped bore kept its old round with a flat ledge
 * beside it (#2785). The fillets are removed first, which leaves a sharp
 * hole that runs face to face or down to its shoulder; that hole is resized
 * the plain way, which keeps the shoulder plane (#2135), and its new rims are
 * filleted again at their original radii.
 */
function resizeFilletedThroughHole(
  kernel: RemusKernel,
  solid: number,
  geometry: ThroughHoleGeometry,
  fillets: ThroughHoleRimFillet[],
  operation: Extract<DirectEditOperation, { kind: 'resize-through-hole' }>,
  scope: Record<string, number>,
  radius: number,
  tolerance: number
): number {
  const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart))!;
  const doesNotFit = (fillet: ThroughHoleRimFillet) =>
    new Error(
      `The hole’s R${formatSize(fillet.radius)} ${
        fillet.shoulderInnerRadius === undefined
          ? 'rim fillet'
          : 'shoulder round'
      } does not fit a Ø${formatSize(radius * 2)} hole.`
    );
  for (const fillet of fillets) {
    // A shoulder round needs the shoulder to reach past it. Narrower, the
    // new rim would sit over the bore beyond the shoulder, or the round would
    // turn over a convex corner the original never had.
    if (
      fillet.shoulderInnerRadius !== undefined &&
      radius - fillet.radius < fillet.shoulderInnerRadius + tolerance
    ) {
      throw doesNotFit(fillet);
    }
  }
  // Remus removes one connected blend region per call, so the two mouths go
  // one at a time, each found again on the solid the last removal returned.
  let sharp = solid;
  for (const fillet of fillets) {
    const torus = Array.from(kernel.getSolidFaces(sharp)).find(
      (candidate) =>
        surfaceTypeOf(kernel, candidate) === 'torus' &&
        Array.from(kernel.getFaceEdges(candidate)).some((edge) => {
          const circle = coaxialEdgeCircle(
            kernel,
            edge,
            geometry.axisStart,
            axis,
            tolerance
          );
          return (
            circle !== null &&
            Math.abs(circle.at - fillet.faceAt) <= tolerance &&
            Math.abs(
              circle.radius - rimFilletFaceRadius(fillet, geometry.radius)
            ) <= tolerance
          );
        })
    );
    if (torus === undefined) {
      throw new Error('The hole’s rim fillet could not be found again.');
    }
    try {
      sharp = (
        JSON.parse(
          kernel.removeBlendsJournaled(sharp, Uint32Array.from([torus]))
        ) as { solid: number }
      ).solid;
    } catch (error) {
      throw new Error(
        `The hole’s rim fillet could not be set aside to resize the hole: ${
          error instanceof Error ? error.message : String(error)
        }.`,
        { cause: error }
      );
    }
  }
  const bore = Array.from(kernel.getSolidFaces(sharp)).find((candidate) => {
    const measured = measureFaceGeometry(kernel, candidate);
    if (
      measured?.surfaceType !== 'cylinder' ||
      measured.axisStart === undefined ||
      measured.axisEnd === undefined
    ) {
      return false;
    }
    // The selected wall itself, not another wall of the same size on the
    // axis (the far recess of a part bored to one diameter from each end):
    // setting a round aside only lengthens the wall, so it still overlaps
    // the span it had and still runs through its middle. (The middle, not
    // an overlap beyond the tolerance: a wall left only a sliver long by a
    // large-radius round can be shorter than the radius-scaled tolerance.)
    const ends = [measured.axisStart, measured.axisEnd].map((point) =>
      dot(subtract(point, geometry.axisStart), axis)
    );
    const middle = geometry.axialLength / 2;
    return (
      measured.radius !== undefined &&
      Math.min(...ends) <= middle &&
      Math.max(...ends) >= middle &&
      Math.abs(measured.radius - geometry.radius) <= tolerance &&
      classifyThroughHoleFace(kernel, sharp, candidate, measured).status ===
        'through-hole' &&
      length(
        subtract(
          subtract(measured.axisStart, geometry.axisStart),
          scale(
            axis,
            dot(subtract(measured.axisStart, geometry.axisStart), axis)
          )
        )
      ) <= tolerance
    );
  });
  if (bore === undefined) {
    throw new Error(
      'Setting the rim fillet aside did not leave a through-hole to resize.'
    );
  }
  let output = resizeThroughHole(
    kernel,
    sharp,
    bore,
    operation,
    scope,
    true
  ).solid;

  for (const size of new Set(fillets.map((fillet) => fillet.radius))) {
    const sized = fillets.filter((fillet) => fillet.radius === size);
    // Read after every pass: a fillet replaces the solid and its handles.
    const rims = Array.from(kernel.getSolidEdges(output)).filter((edge) => {
      const circle = coaxialEdgeCircle(
        kernel,
        edge,
        geometry.axisStart,
        axis,
        tolerance
      );
      return (
        circle !== null &&
        Math.abs(circle.radius - radius) <= tolerance &&
        sized.some((fillet) => Math.abs(circle.at - fillet.faceAt) <= tolerance)
      );
    });
    const rounded =
      rims.length > 0
        ? applyEdgeModifier(
            kernel,
            output,
            rims,
            'fillet',
            size,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            true
          )
        : null;
    if (rounded === null) {
      throw doesNotFit(
        sized.find((fillet) => fillet.shoulderInnerRadius === undefined) ??
          sized[0]!
      );
    }
    output = rounded;
  }
  return output;
}

/** Document units, so no unit suffix: the same numbers the user typed. */
function formatSize(value: number): string {
  return String(Number(value.toFixed(4)));
}

export function resizeThroughHole(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: Extract<DirectEditOperation, { kind: 'resize-through-hole' }>,
  scope: Record<string, number>,
  viaLineage = false
): {
  solid: number;
  changed: boolean;
  boundedCutter?: boolean;
  held?: { start: boolean; end: boolean };
} {
  const geometry = requireThroughHole(
    kernel,
    solid,
    face,
    viaLineage ? undefined : operation.sourceDiameter,
    viaLineage ? undefined : operation.sourceAxisStart,
    viaLineage ? undefined : operation.sourceAxisEnd
  );
  const diameter = resolveParamValue(
    operation.diameter,
    scope,
    'through-hole diameter'
  );
  if (!Number.isFinite(diameter) || diameter <= DIRECT_EDIT_TOLERANCE) {
    throw new Error('Through-hole diameter must be greater than zero.');
  }
  const radius = diameter / 2;
  const radiusTolerance = Math.max(
    DIRECT_EDIT_TOLERANCE,
    geometry.radius * 1e-6
  );
  if (Math.abs(radius - geometry.radius) <= radiusTolerance) {
    if (operation.parameterBinding) {
      return { solid, changed: false };
    }
    throw new Error(
      'Through-hole diameter must differ from its current diameter.'
    );
  }
  const extension = Math.max(
    DIRECT_EDIT_TOLERANCE * 10,
    geometry.axialLength * 0.02,
    diameter * 0.01
  );
  const rimTolerance = Math.max(
    DIRECT_EDIT_TOLERANCE,
    geometry.axialLength * 1e-5,
    geometry.radius * 1e-5
  );
  const rimFillets =
    throughHoleRimFillets(kernel, solid, face, geometry, rimTolerance) ?? [];
  let output: number;
  let boundedCutter = false;
  let held = { start: false, end: false };
  if (rimFillets.length > 0) {
    output = resizeFilletedThroughHole(
      kernel,
      solid,
      geometry,
      rimFillets,
      operation,
      scope,
      radius,
      rimTolerance
    );
  } else {
    const newBore = cylinderAlongAxis(
      kernel,
      geometry.axisStart,
      geometry.axisEnd,
      radius,
      extension
    );
    try {
      let chamfered: number | null = null;
      try {
        chamfered = resizeChamferedThroughHole(
          kernel,
          solid,
          face,
          geometry,
          radius,
          rimTolerance
        );
      } catch (error) {
        // Shrinks have no safe generic fallback through a conical mouth.
        // Wider cuts can rebuild changed topology through the full body.
        if (radius < geometry.radius) throw error;
      }
      if (chamfered !== null) {
        output = chamfered;
      } else if (radius > geometry.radius) {
        const ends = throughHoleHeldEnds(
          kernel,
          solid,
          face,
          geometry,
          rimTolerance
        );
        held = ends;
        const cut = enlargeThroughHole(
          kernel,
          solid,
          face,
          geometry,
          radius,
          newBore,
          extension,
          ends
        );
        output = cut.solid;
        boundedCutter = cut.boundedCutter;
      } else {
        output = exactFuse(
          kernel,
          solid,
          exactCut(
            kernel,
            cylinderAlongAxis(
              kernel,
              geometry.axisStart,
              geometry.axisEnd,
              geometry.radius
            ),
            newBore
          )
        );
      }
    } catch (error) {
      if (error instanceof HeldEndCutRefused) throw error;
      throw new Error(
        `Through-hole diameter ${diameter} does not fit this body: ${
          exactBooleanRefusalReason(error) ??
          (error instanceof Error
            ? error.message
            : 'the kernel rejected the cut')
        }.`,
        { cause: error }
      );
    }
  }
  unifyAndRequireValidSolid(
    kernel,
    output,
    `Resizing the through-hole to diameter ${diameter} does not produce a valid solid.`
  );
  // The kernel can clear its own gates and still hand back a degraded
  // result: a boolean that meets a coaxial cylindrical face may return the
  // untouched original, and the mesh fallback encloses the right space with
  // a wall of triangles instead of a cylinder. Read the bore back and insist
  // it is an analytic cylinder at the new radius, so either failure surfaces
  // as a failed feature rather than a gesture that looked like it worked.
  const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
  if (!axis) {
    throw new Error('The selected face has a degenerate axis.');
  }
  const axisTolerance = Math.max(
    DIRECT_EDIT_TOLERANCE,
    geometry.axialLength * 1e-5,
    geometry.radius * 1e-5
  );
  const radiiOf = (candidate: number) =>
    coaxialCylinderRadii(
      kernel,
      candidate,
      geometry.axisStart,
      axis,
      axisTolerance
    );
  const hasRadius = (radii: number[], candidate: number): boolean =>
    radii.some((measured) => Math.abs(measured - candidate) <= radiusTolerance);
  let coaxialRadii = radiiOf(output);
  // The annulus fuse meets the bore wall exactly, and on some bodies (the
  // demo flange's patterned bolt holes) Remus answers that coincident fuse
  // with the untouched body, so every shrink was refused. The kernel's own
  // cylindrical-face resize narrows the wall in place; take it only when the
  // boolean demonstrably kept the old bore, and hold it to the same gates.
  if (
    rimFillets.length === 0 &&
    radius < geometry.radius &&
    !hasRadius(coaxialRadii, radius) &&
    hasRadius(coaxialRadii, geometry.radius)
  ) {
    const resized = kernel.resizeCylindricalFace(solid, face, radius);
    if (kernel.validateSolidRelaxed(resized) === 0) {
      const resizedRadii = radiiOf(resized);
      if (hasRadius(resizedRadii, radius)) {
        output = resized;
        coaxialRadii = resizedRadii;
      }
    }
  }
  if (!hasRadius(coaxialRadii, radius)) {
    throw new Error(
      hasRadius(coaxialRadii, geometry.radius)
        ? `The hole kept its original diameter instead of resizing to Ø${diameter}.`
        : `The hole could not be resized to Ø${diameter} exactly; its wall would become an approximation.`
    );
  }
  return { solid: output, changed: true, boundedCutter, held };
}

type ImportedBlindHoleOperation = Extract<
  DirectEditOperation,
  { kind: 'resize-imported-blind-hole' }
>;
type ImportedCounterboreOperation = Extract<
  DirectEditOperation,
  { kind: 'resize-imported-counterbore' }
>;
type ImportedCountersinkOperation = Extract<
  DirectEditOperation,
  { kind: 'resize-imported-countersink' }
>;
type ImportedHoleOperation =
  | ImportedBlindHoleOperation
  | ImportedCounterboreOperation
  | ImportedCountersinkOperation;

function importedProofTolerance(...dimensions: number[]): number {
  return Math.max(
    DIRECT_EDIT_TOLERANCE,
    ...dimensions.map((dimension) => Math.abs(dimension) * 1e-6)
  );
}

function requireImportedProofKind<K extends ImportedFeatureProof['kind']>(
  kernel: RemusKernel,
  solid: number,
  face: number,
  kind: K
): Extract<ImportedFeatureProof, { kind: K }> {
  const recognition = recognizeImportedFeatureOnSolid(kernel, solid, face);
  if (recognition.status !== 'recognized' || recognition.proof.kind !== kind) {
    throw new Error(
      recognition.status === 'unsupported'
        ? `The imported feature can no longer be proved: ${recognition.message}`
        : `The selected face now proves a ${recognition.proof.kind}, not a ${kind}.`
    );
  }
  return recognition.proof as Extract<ImportedFeatureProof, { kind: K }>;
}

function requireImportedHoleFrame(
  openingPoint: Vec3,
  directionIntoBody: Vec3,
  sourceOpeningPoint: Vec3,
  sourceAxisDirection: Vec3,
  tolerance: number
): void {
  if (length(subtract(openingPoint, sourceOpeningPoint)) > tolerance) {
    throw new Error(
      'The imported hole no longer matches its recorded opening point.'
    );
  }
  const sourceDirection = normalized(sourceAxisDirection);
  const rebuiltDirection = normalized(directionIntoBody);
  if (
    !sourceDirection ||
    !rebuiltDirection ||
    dot(sourceDirection, rebuiltDirection) < 1 - 1e-6
  ) {
    throw new Error('The imported hole no longer matches its recorded axis.');
  }
}

function requireRecordedDimension(
  actual: number,
  expected: number,
  label: string,
  tolerance: number
): void {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(
      `The imported hole no longer matches its recorded ${label}.`
    );
  }
}

export function requireImportedBlindHole(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: ImportedBlindHoleOperation
): BlindCylindricalHoleProof {
  const proof = requireImportedProofKind(
    kernel,
    solid,
    face,
    'blind-cylindrical-hole'
  );
  const tolerance = importedProofTolerance(
    operation.sourceDiameter,
    operation.sourceDepth
  );
  requireImportedHoleFrame(
    {
      x: proof.openingPoint[0],
      y: proof.openingPoint[1],
      z: proof.openingPoint[2]
    },
    {
      x: proof.directionIntoBody[0],
      y: proof.directionIntoBody[1],
      z: proof.directionIntoBody[2]
    },
    operation.sourceOpeningPoint,
    operation.sourceAxisDirection,
    tolerance
  );
  requireRecordedDimension(
    proof.diameter,
    operation.sourceDiameter,
    'diameter',
    tolerance
  );
  requireRecordedDimension(
    proof.depth,
    operation.sourceDepth,
    'depth',
    tolerance
  );
  return proof;
}

export function requireImportedCounterbore(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: ImportedCounterboreOperation
): CounterboreProof {
  const proof = requireImportedProofKind(kernel, solid, face, 'counterbore');
  const tolerance = importedProofTolerance(
    operation.sourceBoreDiameter,
    operation.sourceCounterboreDiameter,
    operation.sourceCounterboreDepth,
    operation.sourceTotalDepth
  );
  requireImportedHoleFrame(
    {
      x: proof.openingPoint[0],
      y: proof.openingPoint[1],
      z: proof.openingPoint[2]
    },
    {
      x: proof.directionIntoBody[0],
      y: proof.directionIntoBody[1],
      z: proof.directionIntoBody[2]
    },
    operation.sourceOpeningPoint,
    operation.sourceAxisDirection,
    tolerance
  );
  requireRecordedDimension(
    proof.innerDiameter,
    operation.sourceBoreDiameter,
    'bore diameter',
    tolerance
  );
  requireRecordedDimension(
    proof.outerDiameter,
    operation.sourceCounterboreDiameter,
    'counterbore diameter',
    tolerance
  );
  requireRecordedDimension(
    proof.counterboreDepth,
    operation.sourceCounterboreDepth,
    'counterbore depth',
    tolerance
  );
  requireRecordedDimension(
    proof.totalDepth,
    operation.sourceTotalDepth,
    'total depth',
    tolerance
  );
  if (
    (proof.entryChamferFaceId !== undefined) !==
    operation.sourceEntryChamfered
  ) {
    throw new Error(
      'The imported counterbore no longer matches its recorded entry chamfer.'
    );
  }
  return proof;
}

export function requireImportedCountersink(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: ImportedCountersinkOperation
): CountersinkProof {
  const proof = requireImportedProofKind(kernel, solid, face, 'countersink');
  const tolerance = importedProofTolerance(
    operation.sourceBoreDiameter,
    operation.sourceSinkDiameter,
    operation.sourceCountersinkDepth,
    operation.sourceTotalDepth
  );
  requireImportedHoleFrame(
    {
      x: proof.openingPoint[0],
      y: proof.openingPoint[1],
      z: proof.openingPoint[2]
    },
    {
      x: proof.directionIntoBody[0],
      y: proof.directionIntoBody[1],
      z: proof.directionIntoBody[2]
    },
    operation.sourceOpeningPoint,
    operation.sourceAxisDirection,
    tolerance
  );
  requireRecordedDimension(
    proof.holeDiameter,
    operation.sourceBoreDiameter,
    'bore diameter',
    tolerance
  );
  requireRecordedDimension(
    proof.openingDiameter,
    operation.sourceSinkDiameter,
    'sink diameter',
    tolerance
  );
  requireRecordedDimension(
    proof.angleRadians,
    operation.sourceAngleRadians,
    'included angle',
    Math.max(1e-10, Math.abs(operation.sourceAngleRadians) * 1e-9)
  );
  requireRecordedDimension(
    proof.countersinkDepth,
    operation.sourceCountersinkDepth,
    'countersink depth',
    tolerance
  );
  requireRecordedDimension(
    proof.totalDepth,
    operation.sourceTotalDepth,
    'total depth',
    tolerance
  );
  return proof;
}

function fillImportedHole(
  kernel: RemusKernel,
  solid: number,
  openingPoint: Vec3,
  axisDirection: Vec3,
  totalDepth: number,
  maximumRadius: number
): number {
  const end = {
    x: openingPoint.x + axisDirection.x * totalDepth,
    y: openingPoint.y + axisDirection.y * totalDepth,
    z: openingPoint.z + axisDirection.z * totalDepth
  };
  const facesBefore = kernel.getSolidFaces(solid).length;
  let filled: number;
  try {
    filled = exactFuse(
      kernel,
      solid,
      cylinderAlongAxis(kernel, openingPoint, end, maximumRadius)
    );
  } catch (error) {
    throw new Error(
      `Filling the imported hole before resizing failed: ${
        exactBooleanRefusalReason(error) ??
        (error instanceof Error
          ? error.message
          : 'the kernel rejected the fuse')
      }.`,
      { cause: error }
    );
  }
  unifyAndRequireValidSolid(
    kernel,
    filled,
    'Filling the imported hole before resizing did not produce a valid solid.'
  );
  if (kernel.getSolidFaces(filled).length >= facesBefore) {
    throw new Error(
      'This imported hole cannot be resized exactly: filling it would need an approximate operation.'
    );
  }
  return filled;
}

function positiveImportedDimension(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= GEOMETRY_EPSILON) {
    throw new Error(`${label} must be greater than zero.`);
  }
  return value;
}

function applyImportedHoleEdit(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: ImportedHoleOperation,
  scope: Record<string, number>
): { solid: number; changed: boolean } {
  if (operation.kind === 'resize-imported-blind-hole') {
    const proof = requireImportedBlindHole(kernel, solid, face, operation);
    const diameter = positiveImportedDimension(
      resolveParamValue(
        operation.diameter,
        scope,
        'imported blind-hole diameter'
      ),
      'Imported blind-hole diameter'
    );
    const depth = positiveImportedDimension(
      resolveParamValue(operation.depth, scope, 'imported blind-hole depth'),
      'Imported blind-hole depth'
    );
    const tolerance = importedProofTolerance(proof.diameter, proof.depth);
    if (Math.abs(depth - proof.depth) > tolerance) {
      throw new Error(
        'Changing an imported blind-hole depth is not yet supported; its diameter can be edited.'
      );
    }
    if (Math.abs(diameter - proof.diameter) <= tolerance) {
      if (operation.parameterBinding) {
        return { solid, changed: false };
      }
      throw new Error(
        'Imported blind-hole diameter must differ from its current diameter.'
      );
    }
    const filled = fillImportedHole(
      kernel,
      solid,
      operation.sourceOpeningPoint,
      operation.sourceAxisDirection,
      proof.depth,
      proof.diameter / 2
    );
    return {
      solid: drillHole(kernel, filled, {
        surfacePoint: operation.sourceOpeningPoint,
        axis: operation.sourceAxisDirection,
        radius: diameter / 2,
        depth: proof.depth,
        style: 'simple',
        entryExtension: Math.max(
          DIRECT_EDIT_TOLERANCE * 10,
          proof.depth * 0.02,
          diameter * 0.01
        ),
        exitExtension: 0
      }),
      changed: true
    };
  }

  if (operation.kind === 'resize-imported-counterbore') {
    const proof = requireImportedCounterbore(kernel, solid, face, operation);
    const boreDiameter = positiveImportedDimension(
      resolveParamValue(
        operation.boreDiameter,
        scope,
        'imported counterbore bore diameter'
      ),
      'Imported counterbore bore diameter'
    );
    const counterboreDiameter = positiveImportedDimension(
      resolveParamValue(
        operation.counterboreDiameter,
        scope,
        'imported counterbore diameter'
      ),
      'Imported counterbore diameter'
    );
    const counterboreDepth = positiveImportedDimension(
      resolveParamValue(
        operation.counterboreDepth,
        scope,
        'imported counterbore depth'
      ),
      'Imported counterbore depth'
    );
    if (!(counterboreDiameter > boreDiameter)) {
      throw new Error(
        'Imported counterbore diameter must be larger than its bore diameter.'
      );
    }
    const tolerance = importedProofTolerance(
      proof.innerDiameter,
      proof.outerDiameter,
      proof.counterboreDepth
    );
    if (Math.abs(counterboreDepth - proof.counterboreDepth) > tolerance) {
      throw new Error(
        'Changing an imported counterbore depth is not yet supported; its bore and counterbore diameters can be edited.'
      );
    }
    if (
      Math.abs(boreDiameter - proof.innerDiameter) <= tolerance &&
      Math.abs(counterboreDiameter - proof.outerDiameter) <= tolerance
    ) {
      if (operation.parameterBinding) {
        return { solid, changed: false };
      }
      throw new Error('Imported counterbore dimensions must change.');
    }
    if (proof.entryChamferFaceId !== undefined) {
      throw new Error(
        'Changing diameters on an imported counterbore with a chamfered entry is not yet supported; its grouped parameter binding remains geometry-preserving.'
      );
    }
    const filled = fillImportedHole(
      kernel,
      solid,
      operation.sourceOpeningPoint,
      operation.sourceAxisDirection,
      proof.totalDepth,
      proof.outerDiameter / 2
    );
    return {
      solid: drillHole(kernel, filled, {
        surfacePoint: operation.sourceOpeningPoint,
        axis: operation.sourceAxisDirection,
        radius: boreDiameter / 2,
        depth: proof.totalDepth,
        style: 'counterbore',
        counterboreRadius: counterboreDiameter / 2,
        counterboreDepth: proof.counterboreDepth,
        entryExtension: Math.max(
          DIRECT_EDIT_TOLERANCE * 10,
          proof.totalDepth * 0.02,
          counterboreDiameter * 0.01
        ),
        exitExtension: 0
      }),
      changed: true
    };
  }

  const proof = requireImportedCountersink(kernel, solid, face, operation);
  const boreDiameter = positiveImportedDimension(
    resolveParamValue(
      operation.boreDiameter,
      scope,
      'imported countersink bore diameter'
    ),
    'Imported countersink bore diameter'
  );
  const sinkDiameter = positiveImportedDimension(
    resolveParamValue(
      operation.sinkDiameter,
      scope,
      'imported countersink diameter'
    ),
    'Imported countersink diameter'
  );
  const angleRadians = resolveParamValue(
    operation.angleRadians,
    scope,
    'imported countersink included angle'
  );
  if (!(sinkDiameter > boreDiameter)) {
    throw new Error(
      'Imported countersink diameter must be larger than its bore diameter.'
    );
  }
  if (!(angleRadians > 0 && angleRadians < Math.PI)) {
    throw new Error(
      'Imported countersink included angle must be strictly between 0 and pi radians.'
    );
  }
  const tolerance = importedProofTolerance(
    proof.holeDiameter,
    proof.openingDiameter,
    proof.countersinkDepth
  );
  if (
    Math.abs(angleRadians - proof.angleRadians) >
    Math.max(1e-10, proof.angleRadians * 1e-9)
  ) {
    throw new Error(
      'Changing an imported countersink angle is not yet supported; its bore and sink diameters can be edited.'
    );
  }
  if (
    Math.abs(boreDiameter - proof.holeDiameter) <= tolerance &&
    Math.abs(sinkDiameter - proof.openingDiameter) <= tolerance
  ) {
    if (operation.parameterBinding) {
      return { solid, changed: false };
    }
    throw new Error('Imported countersink dimensions must change.');
  }
  const filled = fillImportedHole(
    kernel,
    solid,
    operation.sourceOpeningPoint,
    operation.sourceAxisDirection,
    proof.totalDepth,
    proof.openingDiameter / 2
  );
  return {
    solid: drillHole(kernel, filled, {
      surfacePoint: operation.sourceOpeningPoint,
      axis: operation.sourceAxisDirection,
      radius: boreDiameter / 2,
      depth: proof.totalDepth,
      style: 'countersink',
      countersinkRadius: sinkDiameter / 2,
      countersinkAngle: proof.angleRadians,
      entryExtension: Math.max(
        DIRECT_EDIT_TOLERANCE * 10,
        proof.totalDepth * 0.02,
        sinkDiameter * 0.01
      ),
      exitExtension: 0
    }),
    changed: true
  };
}

/**
 * The faces a removal's recorded pick deletes, after re-checking the pick on
 * the rebuilt body: same surface class, same area and same vertex centroid.
 * A ball kept in parts goes as a whole, since no part of it can be healed
 * over while the rest stands, and a hash-only pick may have recorded it as
 * the single face it used to be (`joined-ball-face.ts`).
 */
function recordedRemovedFaces(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: FaceGeometry | undefined,
  snapshot: Pick<
    RemovedFaceSnapshot,
    'faceReference' | 'sourceSurfaceType' | 'sourceArea' | 'sourceCenter'
  >,
  subject: 'Selected face' | 'A selected face'
): number[] {
  if (geometry?.surfaceType !== snapshot.sourceSurfaceType) {
    throw new Error(`${subject} no longer matches its recorded surface.`);
  }
  // Face area comes from Remus's bounded-deflection integration rather
  // than an exact surface integral, so it is compared at the same relative
  // tolerance the planar offset uses. The centre is a vertex centroid and
  // is exact, so it keeps the direct-edit tolerance.
  const tolerance = {
    area: Math.max(snapshot.sourceArea * 1e-5, 1e-9),
    center: Math.max(
      DIRECT_EDIT_TOLERANCE,
      Math.sqrt(Math.max(snapshot.sourceArea, 1)) * 1e-6
    )
  };
  const faces = joinedBallFaces(kernel, solid, face);
  const asPicked =
    Math.abs(geometry.area - snapshot.sourceArea) <= tolerance.area &&
    length(subtract(geometry.center, snapshot.sourceCenter)) <=
      tolerance.center;
  if (
    !asPicked &&
    !recordsBallFace(
      kernel,
      // A name is one face's own, so a named pick never recorded the others.
      snapshot.faceReference ? [face] : faces,
      { area: snapshot.sourceArea, center: snapshot.sourceCenter },
      tolerance
    )
  ) {
    throw new Error(`${subject} no longer matches its recorded geometry.`);
  }
  return faces;
}

/**
 * Remove the feature the selected face belongs to.
 *
 * A through-hole is closed by fusing a plug of its own radius, exactly as
 * OpenCascade does. Anything else goes to Remus's `defeature`, which extends
 * the faces around the removed one until they close again. It decides for
 * itself whether that neighbourhood can be extended exactly and refuses by
 * name when it cannot, as it does for {@link removeFaces}: a body that also
 * carries cylinders, cones or fillets elsewhere is no reason to refuse (the
 * all-planar precondition this path once had predates that kernel). The
 * result is still held to strict solid validation, because a defeature's
 * failure mode is a closed-looking body with the wrong walls.
 */
export function removeFaceFeature(
  kernel: RemusKernel,
  solid: number,
  face: number,
  geometry: FaceGeometry | undefined,
  operation: Extract<DirectEditOperation, { kind: 'remove-face-feature' }>
): number {
  const removed = recordedRemovedFaces(
    kernel,
    solid,
    face,
    geometry,
    operation,
    'Selected face'
  );

  const isThroughHole =
    classifyThroughHoleFace(kernel, solid, face, geometry).status ===
    'through-hole';
  if (isThroughHole) {
    return fillThroughHole(
      kernel,
      solid,
      requireThroughHole(
        kernel,
        solid,
        face,
        operation.sourceDiameter,
        operation.sourceAxisStart,
        operation.sourceAxisEnd
      )
    );
  }

  if (kernel.getSolidFaces(solid).length - removed.length < 4) {
    throw new Error(
      'Removing the selected face would leave too few faces to bound a solid.'
    );
  }
  let output: number;
  try {
    output = kernel.defeature(solid, Uint32Array.from(removed));
  } catch (error) {
    throw new Error(
      `Removing the selected face failed: ${
        error instanceof Error
          ? error.message
          : 'the kernel rejected the defeature'
      }.`,
      { cause: error }
    );
  }
  unifyAndRequireValidSolid(
    kernel,
    output,
    'Removing the selected face did not produce a valid solid.'
  );
  return output;
}

/**
 * Delete several faces of one body and heal the gap.
 *
 * Remus's `defeature` extends the faces around the removed patch until they
 * close again, so the four walls of a window through a plate come back as
 * the plate, and the five faces of a blind pocket as the block it was cut
 * from. It decides for itself whether the neighbourhood is one it can
 * extend exactly and refuses by name when it is not (three walls of a
 * four-walled window, say); the strict validation afterwards is defence in
 * depth. Unlike the single-face path there is no all-planar precondition:
 * the kernel heals a planar patch on a body that also carries fillets or
 * bosses elsewhere, which is the common case for a hole to close.
 */
function removeFaces(
  kernel: RemusKernel,
  target: ExactShape,
  solid: number,
  face: number,
  operation: Extract<DirectEditOperation, { kind: 'remove-faces' }>
): number {
  const recorded = (
    handle: number,
    snapshot: Omit<RemovedFaceSnapshot, 'faceHash'>
  ) =>
    recordedRemovedFaces(
      kernel,
      solid,
      handle,
      measureFaceGeometry(kernel, handle),
      snapshot,
      'A selected face'
    );
  const picked = [face];
  const removed = new Set(recorded(face, operation));
  for (const snapshot of operation.additionalFaces) {
    const { face: handle } = resolveDirectEditFace(
      kernel,
      target,
      solid,
      snapshot
    );
    for (const other of recorded(handle, snapshot)) removed.add(other);
    picked.push(handle);
  }
  if (new Set(picked).size !== picked.length) {
    throw new Error('Two of the selected faces resolve to the same face.');
  }
  const handles = [...removed];
  const facesBefore = kernel.getSolidFaces(solid).length;
  if (facesBefore - handles.length < 4) {
    throw new Error(
      'Removing the selected faces would leave too few faces to bound a solid.'
    );
  }
  let output: number;
  try {
    output = kernel.defeature(solid, Uint32Array.from(handles));
  } catch (error) {
    // `defeature` extends only planar neighbours. Remus's general face-set
    // delete also closes gaps between curved faces (a pipe tee's seam
    // fillet back to its two walls). It runs only where `defeature`
    // refused, so an edit that built before builds the same body now.
    const closed = deleteFacesFallback(kernel, solid, handles);
    if (closed !== undefined) {
      // The face-set delete already merges the faces of one carrier across
      // the gap. Unifying again is not only redundant: on a pipe tee whose
      // walls are split into patches, the kernel's face unification merges
      // them into a body with open edges and half the volume that still
      // validates strictly (Remus 2026.3.31). Validate only.
      requireValidSolid(
        kernel,
        closed,
        'Removing the selected faces did not produce a valid solid.'
      );
      return closed;
    } else {
      const detail =
        error instanceof Error
          ? error.message
          : 'the kernel rejected the defeature';
      throw new Error(
        `Removing the ${picked.length} selected faces failed: ${detail}. To close an opening, select every face around it.`,
        { cause: error }
      );
    }
  }
  unifyAndRequireValidSolid(
    kernel,
    output,
    'Removing the selected faces did not produce a valid solid.'
  );
  return output;
}

/**
 * Remus's general face-set delete (`deleteFaces`, Remus 2026.3.31), or
 * `undefined` when the kernel has no such binding or refuses too. The kernel
 * checks its own result (both validators, a closed mesh, the volume change
 * the wound edges call for) and rolls back on a refusal.
 */
function deleteFacesFallback(
  kernel: RemusKernel,
  solid: number,
  handles: readonly number[]
): number | undefined {
  const deleteFaces = (
    kernel as unknown as {
      deleteFaces?: (
        solid: number,
        faces: Uint32Array,
        options?: string | null
      ) => string;
    }
  ).deleteFaces;
  if (typeof deleteFaces !== 'function') return undefined;
  try {
    const result = JSON.parse(
      deleteFaces.call(kernel, solid, Uint32Array.from(handles), null)
    ) as { solid?: unknown };
    return typeof result.solid === 'number' ? result.solid : undefined;
  } catch {
    return undefined;
  }
}

/** Cosine within which two face normals count as the same direction. */
const OFFSET_SET_PARALLEL = 1 - 1e-6;

/**
 * Largest sine between the measured normals of two faces the chain counts as
 * facing one way. Faces within it are grouped by plane and moved leading
 * plane first; faces beyond it face different directions and each moves
 * along its own normal in a step of its own. The replay cosine above is far
 * too loose for this (a 0.05° tilt passes it), and one `moveFaces` group is
 * held to coplanarity by the kernel, so two planes merged into one direction
 * must be parallel to construction precision.
 */
const OFFSET_SET_CHAIN_PARALLEL_SINE = 1e-9;

/**
 * Two direction components closer than this compare equal when the chain
 * orders its direction classes, so rounding noise on a zero component never
 * decides the order.
 */
const OFFSET_SET_DIRECTION_ORDER_TOLERANCE = 1e-9;

/**
 * The refusal for a face set two of whose faces point opposite ways, such as
 * a top and the bottom under it. It names the guard and nothing more: every
 * face of a set moves along its own outward normal, so one positive offset
 * would move a top and a bottom both outward, not thin either (#2320). The
 * workspace refuses such a set up front in these words
 * (`OFFSET_SET_OPPOSITE_NORMALS`, pinned to this by
 * `test/offset-faces-workspace.test.ts`).
 */
export const OFFSET_FACES_OPPOSITE_NORMALS =
  'Offset Faces cannot edit faces that point in opposite directions together. Offset them separately.';

/** Face N (1-based, N ≥ 2) of an offset set no longer resolves as picked. */
function offsetSetFaceDrifted(index: number, cause?: unknown): Error {
  return new Error(
    `Face ${index} of the offset set no longer matches the body. Select the faces again.`,
    cause === undefined ? undefined : { cause }
  );
}

/**
 * A later step of the chained move refused: the faces would collide.
 *
 * The faces are named as the Inspector lists an offset set's faces: by their
 * place in the stored set ("face 1") and, when they face along an axis, by
 * the direction name a picked face of that orientation reads by ("Back
 * face"). Both come from the stored set, never from the body: the stored
 * order need not be the order the faces were picked, so a number alone
 * pointed at nothing the user could see (#2377). `faces` are the faces the
 * refusal can be pinned on: the one the kernel named when it named one in
 * the step, otherwise every face the step moved.
 */
function offsetSetStepRefused(
  faces: readonly OffsetSetFace[],
  cause?: unknown
): Error {
  const labels = faces.map((face) => face.label).sort((a, b) => a - b);
  const directions = new Set(
    faces.map((face) => axisFaceDirection(face.recordedNormal))
  );
  const [direction] = directions;
  const several = labels.length > 1;
  const numbers = several
    ? `faces ${labels.slice(0, -1).join(', ')} and ${labels.at(-1)!}`
    : `face ${labels[0]!}`;
  const name =
    directions.size === 1 && direction
      ? `${numbers} (${direction} face${several ? 's' : ''})`
      : numbers;
  return new Error(
    `Offsetting ${name} after the others would change the body's topology. Offset fewer faces, or a smaller distance.`,
    cause === undefined ? undefined : { cause }
  );
}

/**
 * The faces of a refused step to name: the moving face the kernel's refusal
 * blames, when the refusal can be trusted to name it
 * (`kernelRefusedMovingFace`) and it is one of the step's faces, otherwise
 * all of them. A step moves every face on one plane, and the face that
 * collides need not be the first in the set, so naming only the first would
 * blame a face that may move cleanly.
 */
function refusedStepFaces(
  group: readonly OffsetSetFace[],
  handleOf: (face: OffsetSetFace) => number | undefined,
  error?: unknown
): readonly OffsetSetFace[] {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  const handle = kernelRefusedMovingFace(message);
  if (handle !== undefined) {
    const face = group.filter((entry) => handleOf(entry) === handle);
    if (face.length === 1) return face;
  }
  return group;
}

/** A face the chained move must still move has no exact image to move. */
function offsetSetFaceLost(index: number): Error {
  return new Error(
    `Face ${index} could not be followed through the earlier moves. Select the faces again.`
  );
}

/** One resolved face of an offset set, as the chained move carries it. */
interface OffsetSetFace {
  /** 1-based position in the operation: the first face is 1. */
  readonly label: number;
  /** Its handle on the source solid. */
  readonly source: number;
  readonly center: Vector3;
  /** Its measured outward unit normal. */
  readonly normal: Vector3;
  /** The outward normal the operation recorded for it, which names it. */
  readonly recordedNormal: Vector3;
}

/**
 * The faces of an offset set grouped by the plane they lie on, in the order
 * the chained move takes them. A group is moved by one `moveFaces` call.
 *
 * The order depends only on the body's current geometry, never on the order
 * the faces were picked or stored, nor on the normals recorded when they
 * were picked (those may lag the body within the replay tolerance), so a
 * shuffled set rebuilds the same solid.
 *
 * 1. Direction classes. Faces whose measured normals are parallel to
 *    construction precision (`OFFSET_SET_CHAIN_PARALLEL_SINE`) face one way.
 *    The classes are taken in descending order of their normal's z, then y,
 *    then x component (components within
 *    `OFFSET_SET_DIRECTION_ORDER_TOLERANCE` compare equal): tops before side
 *    walls before bottoms-facing faces. Opposite normals were refused before.
 * 2. Planes within a class. The planes are ordered by offset along the
 *    class's normal, with the plane the move leads with first: the outermost
 *    for a positive offset, the innermost for a negative one. A face
 *    therefore moves into room the face ahead of it has already left, and a
 *    stepped top offset by more than its step height still rebuilds.
 *
 * Every step rebuilds the edges a moved face shares with its neighbours from
 * the neighbours' current surfaces, so when every step succeeds two moved
 * faces that meet end on the edge where both moved planes meet, whatever the
 * class order. The order can decide only whether a middle step refuses.
 *
 * Planes are told apart by a fixed distance, not one scaled by how far the
 * body sits from the origin: translating a body must not merge two planes
 * the kernel would see as distinct.
 */
function offsetSetGroups(
  faces: readonly OffsetSetFace[],
  offset: number
): OffsetSetFace[][] {
  // Seed the classes in a geometry-only order so their membership never
  // depends on the stored order.
  const seeded = faces
    .slice()
    .sort(
      (a, b) =>
        compareVectors(a.normal, b.normal) ||
        compareVectors(a.center, b.center) ||
        a.source - b.source
    );
  const classes: OffsetSetFace[][] = [];
  for (const face of seeded) {
    const home = classes.find(
      (members) =>
        length(cross(members[0]!.normal, face.normal)) <=
          OFFSET_SET_CHAIN_PARALLEL_SINE &&
        dot(members[0]!.normal, face.normal) > 0
    );
    if (home) home.push(face);
    else classes.push([face]);
  }
  const directions = classes.map((members) => {
    const axis = normalized(
      members
        .map((face) => face.normal)
        .reduce((sum, normal) => add(sum, normal), { x: 0, y: 0, z: 0 })
    );
    if (!axis) throw new Error(OFFSET_FACES_OPPOSITE_NORMALS);
    return { axis, members };
  });
  directions.sort((a, b) => compareDirections(a.axis, b.axis));
  const groups: OffsetSetFace[][] = [];
  for (const { axis, members } of directions) {
    const height = (face: OffsetSetFace) => dot(axis, face.center);
    const sorted = members
      .slice()
      .sort((a, b) => height(a) - height(b) || a.source - b.source);
    const planes: OffsetSetFace[][] = [];
    for (const face of sorted) {
      const last = planes.at(-1);
      if (
        last &&
        Math.abs(height(face) - height(last.at(-1)!)) <= DIRECT_EDIT_TOLERANCE
      ) {
        last.push(face);
      } else {
        planes.push([face]);
      }
    }
    // Leading plane first.
    if (offset > 0) planes.reverse();
    for (const plane of planes) plane.sort((a, b) => a.source - b.source);
    groups.push(...planes);
  }
  return groups;
}

/**
 * Descending by z, then y, then x, with components within
 * `OFFSET_SET_DIRECTION_ORDER_TOLERANCE` equal.
 */
function compareDirections(a: Vector3, b: Vector3): number {
  for (const key of ['z', 'y', 'x'] as const) {
    const difference = b[key] - a[key];
    if (Math.abs(difference) > OFFSET_SET_DIRECTION_ORDER_TOLERANCE) {
      return difference;
    }
  }
  return 0;
}

/**
 * Refuses by name when any two of the normals point opposite ways. Each is
 * normalized first, so a stored normal's length within the guard's slack
 * never decides the refusal, nor makes it depend on which face is first.
 */
function requireNoOppositeNormals(normals: readonly Vector3[]): void {
  const units = normals.map((normal) => normalized(normal) ?? normal);
  for (const [index, a] of units.entries()) {
    for (const b of units.slice(index + 1)) {
      if (dot(a, b) <= -OFFSET_SET_PARALLEL) {
        throw new Error(OFFSET_FACES_OPPOSITE_NORMALS);
      }
    }
  }
}

function compareVectors(a: Vector3, b: Vector3): number {
  return a.x - b.x || a.y - b.y || a.z - b.z;
}

/**
 * Push or pull a set of planar faces of one body together, by one signed
 * distance along each face's own outward normal. The faces may sit on
 * parallel planes at different heights and may face different directions,
 * including faces that meet at an edge (a pocket's walls, a boss's sides);
 * no two may face opposite ways.
 *
 * The faces are grouped by the plane they lie on. A group on one plane is
 * the kernel's coherent planar group move — the one Set Face Distance makes
 * — so its faces' neighbours are re-limited once, together. Remus refuses
 * one `moveFaces` call on faces that are not coplanar, so a set that spans
 * several planes is a chain: one exact journaled move per plane, in the
 * order `offsetSetGroups` gives. Each move rebuilds a moved face's edges
 * from its neighbours' current surfaces, so an edge two moved faces share
 * ends where both moved planes meet. The later groups' faces are carried
 * to each intermediate solid through that step's exact journal face map,
 * never by matching geometry or hashes on the intermediate; a step without
 * an exact map for a face still to move refuses. Only the final solid is
 * validated and checked for faceted fallbacks: the intermediates are never
 * published.
 *
 * The first face is pinned exactly as an `offset-face` pins its face (a
 * re-pick repairs it). Every other face is resolved on the same source solid
 * and checked against its recorded surface, normal, area and centre; one
 * that has drifted refuses and asks for the faces again rather than moving
 * a different face. Faces that face opposite ways are refused by name
 * before the kernel is asked. None of the single-face special cases
 * (analytic cylinder caps, hole-mouth carry, the sweep past a collision)
 * apply: a one-face set is an `offset-face`.
 */
function offsetFaces(
  kernel: RemusKernel,
  target: ExactShape,
  solid: number,
  face: number,
  geometry: FaceGeometry | undefined,
  viaLineage: boolean,
  operation: Extract<DirectEditOperation, { kind: 'offset-faces' }>,
  scope: Record<string, number>,
  producingFeatureId: FeatureId | undefined,
  deferOutputLineage: boolean
): ExactShape {
  if (geometry?.surfaceType !== 'plane' || !geometry.normal) {
    throw new Error('The selected face is no longer planar.');
  }
  const areaTolerance = Math.max(operation.sourceArea * 1e-5, 1e-9);
  if (
    !viaLineage &&
    Math.abs(geometry.area - operation.sourceArea) > areaTolerance
  ) {
    throw new Error(
      'The selected face no longer matches its recorded measurements.'
    );
  }
  if (Math.abs(dot(geometry.normal, operation.sourceNormal)) < 1 - 1e-6) {
    throw new Error(
      'The selected face no longer matches its recorded orientation.'
    );
  }
  const recordedNormal = normalized(operation.sourceNormal);
  if (!recordedNormal) {
    throw new Error(
      'The selected face no longer matches its recorded orientation.'
    );
  }
  // By name, from the recorded normals alone, before any face is resolved:
  // faces that point opposite ways never move together, whatever the body.
  requireNoOppositeNormals([
    recordedNormal,
    ...operation.additionalFaces.map((snapshot) => snapshot.sourceNormal)
  ]);
  const normal = geometry.normal;
  const setFaces: OffsetSetFace[] = [
    {
      label: 1,
      source: face,
      center: geometry.center,
      normal,
      recordedNormal: operation.sourceNormal
    }
  ];
  for (const [index, snapshot] of operation.additionalFaces.entries()) {
    const label = index + 2;
    let resolved: { face: number; viaLineage: boolean };
    try {
      resolved = resolveDirectEditFace(kernel, target, solid, snapshot);
    } catch (error) {
      throw offsetSetFaceDrifted(label, error);
    }
    const other = measureFaceGeometry(kernel, resolved.face);
    if (other?.surfaceType !== 'plane' || !other.normal) {
      throw offsetSetFaceDrifted(label);
    }
    if (!resolved.viaLineage) {
      // The same pins `remove-faces` holds each of its faces to.
      const tolerance = Math.max(snapshot.sourceArea * 1e-5, 1e-9);
      const centerTolerance = Math.max(
        DIRECT_EDIT_TOLERANCE,
        Math.sqrt(Math.max(snapshot.sourceArea, 1)) * 1e-6
      );
      if (
        Math.abs(other.area - snapshot.sourceArea) > tolerance ||
        length(subtract(other.center, snapshot.sourceCenter)) > centerTolerance
      ) {
        throw offsetSetFaceDrifted(label);
      }
    }
    if (Math.abs(dot(other.normal, snapshot.sourceNormal)) < 1 - 1e-6) {
      throw offsetSetFaceDrifted(label);
    }
    setFaces.push({
      label,
      source: resolved.face,
      center: other.center,
      normal: other.normal,
      recordedNormal: snapshot.sourceNormal
    });
  }
  const handles = setFaces.map((entry) => entry.source);
  if (new Set(handles).size !== handles.length) {
    throw new Error(
      'Two of the selected faces resolve to the same face. Select the faces again.'
    );
  }
  // And from the body's own normals, which a stored set may lag.
  requireNoOppositeNormals(setFaces.map((entry) => entry.normal));
  const offset = resolveParamValue(operation.offset, scope, 'offset');
  if (!Number.isFinite(offset) || Math.abs(offset) <= GEOMETRY_EPSILON) {
    throw new Error('Face offset must be a non-zero distance.');
  }
  const faceCensus = {
    getSolidFaces: (body: number) => kernel.getSolidFaces(body),
    getSurfaceType: (handle: number) => surfaceTypeOf(kernel, handle)
  };
  const sourceCandidates = deferOutputLineage
    ? []
    : topologyCandidatesForSolid(kernel, solid);
  const sourceCensus = censusOfSolids(faceCensus, [solid]);
  const groups = offsetSetGroups(setFaces, offset);
  // Each source face's handle on the current solid, carried step by step.
  const current = new Map(
    setFaces.map((entry) => [entry.source, entry.source])
  );
  let body = solid;
  let relation: RemusMoveFacesRelation | null = null;
  let last: ReturnType<typeof journaledMove> | undefined;
  for (const [step, group] of groups.entries()) {
    const faces = Uint32Array.from(
      group.map((entry) => current.get(entry.source)!)
    );
    let moved: ReturnType<typeof journaledMove>;
    try {
      moved = journaledMove(
        kernel,
        body,
        faces,
        offset,
        // A drag prepares the source's selection; a chain's later steps
        // move faces of solids the preparation never saw.
        deferOutputLineage &&
          groups.length === 1 &&
          operation.ambiguousRim === 'refuse'
          ? preparedFaceMove(kernel, body, faces)
          : null,
        // Exact only: a set never takes the sampled cap join a single
        // offset may disclose and keep; the kernel's exact refusal stands.
        false,
        operation.ambiguousRim ?? 'legacyReplay'
      );
    } catch (error) {
      if (error instanceof KernelRefusal) throw error;
      if (step > 0) {
        throw offsetSetStepRefused(
          refusedStepFaces(group, (entry) => current.get(entry.source), error),
          error
        );
      }
      // The first group uses the same blend-aware kernel move as a single face.
      const message = error instanceof Error ? error.message : String(error);
      throw (
        offsetFaceRefusalOf(error, offset) ??
        offsetBlendMoveRefusalOf(error) ??
        modelingOperationRefusal('offset_face', error, message, 'direct-edit')
      );
    }
    // Same guard as a single offset: no detached support may ride along.
    const carry = detachedSupportCarry(
      kernel,
      body,
      Array.from(faces),
      moved.solid,
      scale(group[0]!.normal, offset)
    );
    if (carry) throw detachedSupportCarryRefusal(offset, carry);
    const exactMap =
      moved.relation && !moved.relation.inferred ? moved.relation : null;
    // Carry the faces still to move through this step's journal face map.
    for (const later of groups.slice(step + 1).flat()) {
      const handle = current.get(later.source)!;
      const image =
        exactMap && !exactMap.conflictedSources.has(handle)
          ? exactMap.faceMap.get(handle)
          : undefined;
      const carried =
        image === undefined ? undefined : measureFaceGeometry(kernel, image);
      if (
        image === undefined ||
        carried?.surfaceType !== 'plane' ||
        !carried.normal ||
        dot(carried.normal, later.normal) < OFFSET_SET_PARALLEL
      ) {
        // A later step that leaves the body with a different number of faces
        // changed its topology itself: a back wall pushed exactly onto a
        // pocket's wall closes the wall between them and the kernel keeps
        // no journal of the move (#2377). That step's face is the one to
        // name, not the face the chain then lost track of.
        if (
          step > 0 &&
          kernel.getSolidFaces(moved.solid).length !==
            kernel.getSolidFaces(body).length
        ) {
          throw offsetSetStepRefused(group);
        }
        throw offsetSetFaceLost(later.label);
      }
      current.set(later.source, image);
    }
    relation =
      step === 0 ? exactMap : composeMoveFacesRelations(relation, exactMap);
    body = moved.solid;
    last = moved;
  }
  const output = body;
  if (kernel.validateSolidRelaxed(output) !== 0) {
    throw new Error(
      `Offsetting the ${handles.length} faces by ${offset} does not produce a valid solid.`
    );
  }
  const facetFallback = directEditFacetFallbackWarning({
    operands: sourceCensus,
    result: censusOfSolids(faceCensus, [output])
  });
  if (facetFallback) {
    throw new Error(facetFallback);
  }
  if (deferOutputLineage) return { solids: [output] };
  if (!relation) {
    // Each face moves along its own current outward normal — the direction
    // the kernel moves it — by the offset.
    return predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      output,
      new Map(
        setFaces.map((entry) => [
          entry.source,
          planeCarrier(
            entry.normal,
            add(entry.center, scale(entry.normal, offset))
          )
        ])
      ),
      producingFeatureId,
      groups.length === 1 ? last?.relation?.retiredPlacements : undefined
    );
  }
  const lineage = deriveRemusMoveFacesDirectEditLineage({
    source: target.lineage,
    sourceCandidates,
    resultCandidates: topologyCandidatesForSolid(kernel, output),
    relation
  });
  return {
    solids: [output],
    ...(lineage && producingFeatureId
      ? {
          lineage: withBoundaryEdgeLineage(
            kernel,
            output,
            producingFeatureId,
            lineage
          )
        }
      : {})
  };
}

function formatBlend(blend: RecordedBlendCarrier): string {
  return `R${Number(blend.radius.toPrecision(6))} ${blend.surfaceClass} blend`;
}

/**
 * Remove every recorded blend band, one region per kernel call, each found
 * again on the solid the previous removal returned. The seed face must be one
 * of them, which proves the edit still lands on the body it was authored for;
 * a recorded band that no longer exists refuses the whole edit rather than
 * quietly removing fewer than were asked for.
 */
function removeBlends(
  kernel: RemusKernel,
  solid: number,
  seed: number,
  operation: Extract<DirectEditOperation, { kind: 'remove-blends' }>
): number {
  const seedCarrier = requireBlendRegion(kernel, solid, seed);
  const seedIndex = operation.blends.findIndex((blend) =>
    sameBlendCarrier(seedCarrier, blend)
  );
  if (seedIndex < 0) {
    throw new Error('The selected blend is not one of the recorded blends.');
  }
  const pending = [
    operation.blends[seedIndex]!,
    ...operation.blends.filter((_, index) => index !== seedIndex)
  ];
  let output = solid;
  for (const blend of pending) {
    const matches = Array.from(kernel.getSolidFaces(output)).filter((face) => {
      if (surfaceTypeOf(kernel, face) !== blend.surfaceClass) return false;
      const carrier = blendCarrierSnapshot(
        measureOwnedFaceGeometry(kernel, output, face)
      );
      return carrier !== null && sameBlendCarrier(carrier, blend);
    });
    if (matches.length === 0) {
      throw new Error(
        `The ${formatBlend(blend)} could not be found on the body any more.`
      );
    }
    // One band split across several faces is one region: removing it from
    // any member removes them all.
    const region = requireBlendRegion(kernel, output, matches[0]!);
    try {
      output = withResizeBlendRefusal(() =>
        kernel.resizeBlend(output, matches[0]!, region.radius, 0)
      );
    } catch (error) {
      throw new Error(
        `Removing the ${formatBlend(blend)} failed: ${
          error instanceof Error ? error.message : String(error)
        }.`,
        { cause: error }
      );
    }
  }
  requireValidSolid(
    kernel,
    output,
    'Removing the blends does not produce a valid solid.'
  );
  return output;
}

function resolveFaceDistanceEndpoint(
  kernel: RemusKernel,
  target: ExactShape,
  solid: number,
  faceHash: number,
  faceReference: FaceTopologyReferenceV5 | undefined
): number {
  try {
    return resolveDirectEditFace(kernel, target, solid, {
      faceHash,
      faceReference
    }).face;
  } catch (error) {
    const followsFaceDistanceMove = target.lineage?.diagnostics.some(
      (diagnostic) => diagnostic.operation === 'direct-edit'
    );
    const analytic = faceReference?.witness.analytic;
    const canonicalImportedReference =
      faceReference?.lineageName ===
      importedStepLineageName('face', faceReference?.currentHash ?? -1);
    if (
      !followsFaceDistanceMove ||
      !canonicalImportedReference ||
      analytic?.kind !== 'plane'
    ) {
      throw error;
    }
    const matches = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
      const candidate = faceWitnessOf(kernel, face).analytic;
      return (
        candidate.kind === 'plane' &&
        candidate.offset === analytic.offset &&
        candidate.normal[0] === analytic.normal[0] &&
        candidate.normal[1] === analytic.normal[1] &&
        candidate.normal[2] === analytic.normal[2]
      );
    });
    if (matches.length === 0) {
      // Lost, not mis-sized: typed like every other vanished reference.
      throw new AdapterRefusal(
        'reference_missing',
        'Direct-edit face is stale: its exact planar carrier no longer exists after an upstream face-distance edit.',
        error
      );
    }
    if (matches.length !== 1) {
      throw new Error(
        'Direct-edit face is stale: its exact planar carrier is ambiguous after an upstream face-distance edit.',
        { cause: error }
      );
    }
    return matches[0]!;
  }
}

function setFaceDistance(
  kernel: RemusKernel,
  target: ExactShape,
  solid: number,
  face: number,
  operation: Extract<DirectEditOperation, { kind: 'set-face-distance' }>,
  scope: Record<string, number>
): ExactShape {
  const oppositeFace = resolveFaceDistanceEndpoint(
    kernel,
    target,
    solid,
    operation.oppositeFaceHash,
    operation.oppositeFaceReference
  );
  if (oppositeFace === face) {
    throw new Error('A face-distance edit requires two distinct faces.');
  }
  const proof = measuredOpposingPlanarFacePair(
    kernel,
    solid,
    face,
    oppositeFace
  );
  const sourceTolerance = Math.max(
    DIRECT_EDIT_TOLERANCE,
    operation.sourceDistance * 1e-6
  );
  if (Math.abs(proof.distance - operation.sourceDistance) > sourceTolerance) {
    throw new Error(
      'The selected face pair no longer matches its recorded source distance.'
    );
  }
  const distance = resolveParamValue(
    operation.distance,
    scope,
    'face distance'
  );
  if (!Number.isFinite(distance) || distance <= DIRECT_EDIT_TOLERANCE) {
    throw new Error('Face distance must be greater than zero.');
  }
  if (Math.abs(distance - proof.distance) <= sourceTolerance) {
    if (operation.parameterBinding) {
      return target;
    }
    throw new Error('Face distance must differ from its current distance.');
  }
  const sourceCandidates = topologyCandidatesForSolid(kernel, solid);
  const moved = rebuildFaceDistance(
    kernel,
    solid,
    proof,
    operation.moveMode,
    distance
  );
  const resultCandidates = topologyCandidatesForSolid(kernel, moved.solid);
  // A face-distance move re-limits the neighbours of the faces it moves, so
  // the moved faces' witnesses change and the unchanged carry below would
  // drop every downstream reference that names them. The journaled move
  // records which result face each source face became; the derivation
  // re-verifies each claim against the measured source and result solids and
  // refuses disagreements, while sources the journal could not trace keep
  // the unchanged carry they always had.
  const lineage = moved.relation
    ? deriveRemusMoveFacesDirectEditLineage({
        source: target.lineage,
        sourceCandidates,
        resultCandidates,
        relation: moved.relation
      })
    : propagateRemusUnchangedDirectEditLineage(
        target.lineage,
        resultCandidates
      );
  return { solids: [moved.solid], ...(lineage ? { lineage } : {}) };
}

/**
 * History-backed direct edits on the Remus path. Planar offsets and
 * cylindrical resizes are the kernel's own `moveFaces` and
 * `resizeCylindricalFace`; through-hole resizes and feature removals build
 * their own tools from the selected face's analytic geometry. Each derives
 * its tool from the selected face, merges the seams the boolean leaves
 * behind, and refuses any result whose shell is not closed or whose surfaces
 * are not the ones the edit is defined to produce. Every source measurement
 * is re-validated against the rebuilt body first, so a drifted rebuild fails
 * closed instead of editing the wrong face.
 */
export function applyDirectEdit(
  kernel: RemusKernel,
  target: ExactShape,
  operation: DirectEditOperation,
  scope: Record<string, number>,
  producingFeatureId?: FeatureId,
  deferOutputLineage = false,
  onAdvisory?: (message: string) => void,
  /** Setbacks of the chamfers before this edit; see exact-chamfer-rim-carry. */
  chamferSetbacks: readonly ChamferSetback[] = [],
  chamferInput?: readonly number[]
): ExactShape {
  assertDirectEditOperation(operation);
  if (operation.kind === 'offset-face' && target.solids.length > 1) {
    return offsetCompoundFace(
      kernel,
      target,
      operation,
      scope,
      onAdvisory,
      chamferSetbacks,
      chamferInput
    );
  }
  if (operation.kind === 'offset-faces' && target.solids.length > 1) {
    throw new Error(
      'Offset moves a set of faces on a body made of one solid. Offset the faces one at a time.'
    );
  }
  const solid = collapseShape(kernel, target);
  const resolved =
    operation.kind === 'set-face-distance'
      ? {
          face: resolveFaceDistanceEndpoint(
            kernel,
            target,
            solid,
            operation.faceHash,
            operation.faceReference
          ),
          viaLineage: false
        }
      : resolveDirectEditFace(kernel, target, solid, operation);
  const { face, viaLineage } = resolved;
  if (operation.kind === 'resize-through-hole') {
    const resized = resizeThroughHole(
      kernel,
      solid,
      face,
      operation,
      scope,
      viaLineage
    );
    // Keeping only the same solid handle would still discard the imported
    // semantic face map and make the next no-op binding stale.
    if (!resized.changed) return target;
    const lineage = carryAnalyticFaces(
      kernel,
      solid,
      resized.solid,
      target.lineage
    );
    const verifiedSource = carryAnalyticFaces(
      kernel,
      solid,
      solid,
      target.lineage
    );
    const reference = verifiedSource.faceReferences.get(face);
    const geometry = measureFaceGeometry(kernel, face);
    if (reference && geometry?.axisStart && geometry.axisEnd) {
      assignCarrierFace(
        kernel,
        resized.solid,
        lineage,
        reference.producingFeatureId,
        reference.lineageName,
        cylinderCarrier(
          geometry.axisStart,
          subtract(geometry.axisEnd, geometry.axisStart),
          resolveParamValue(operation.diameter, scope, 'diameter') / 2
        )
      );
    }
    // The legacy wider-bore cut extends its cylinder at both ends. Where
    // one end meets a planar shoulder, the cutter's cap constructs the new
    // shoulder. Its carrier is determined by the exact tool, not proximity.
    if (
      resized.boundedCutter &&
      geometry?.axisStart &&
      geometry.axisEnd &&
      geometry.radius !== undefined
    ) {
      const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
      const diameter = resolveParamValue(operation.diameter, scope, 'diameter');
      if (axis && diameter > geometry.radius * 2) {
        const axialLength = length(
          subtract(geometry.axisEnd, geometry.axisStart)
        );
        const extension = Math.max(
          DIRECT_EDIT_TOLERANCE * 10,
          axialLength * 0.02,
          diameter * 0.01
        );
        const selectedEdges = new Set(kernel.getFaceEdges(face));
        // A held end stops the cutter on its own plane: nothing moves there.
        for (const endpoint of [
          { point: geometry.axisStart, sign: -1, held: resized.held?.start },
          { point: geometry.axisEnd, sign: 1, held: resized.held?.end }
        ]) {
          if (endpoint.held) continue;
          const carrier = planeCarrier(axis, endpoint.point);
          if (!carrier) continue;
          const supports = topologyCandidatesForSolid(kernel, solid).filter(
            (candidate) =>
              candidate.kind === 'face' &&
              sameAnalyticCarrier(
                (candidate.witness as FaceWitnessV1).analytic,
                carrier
              )
          );
          if (supports.length !== 1) continue;
          const handle = supports[0]!.handle;
          const support = verifiedSource.faceReferences.get(handle);
          if (
            !support ||
            ![...kernel.getFaceEdges(handle)].some((edge) =>
              selectedEdges.has(edge)
            )
          )
            continue;
          assignCarrierFace(
            kernel,
            resized.solid,
            lineage,
            support.producingFeatureId,
            support.lineageName,
            planeCarrier(
              axis,
              add(endpoint.point, scale(axis, extension * endpoint.sign))
            )
          );
        }
      }
    }
    return {
      solids: [resized.solid],
      lineage: producingFeatureId
        ? withBoundaryEdgeLineage(
            kernel,
            resized.solid,
            producingFeatureId,
            lineage
          )
        : lineage
    };
  }
  if (
    operation.kind === 'resize-imported-blind-hole' ||
    operation.kind === 'resize-imported-counterbore' ||
    operation.kind === 'resize-imported-countersink'
  ) {
    const sourceCandidates = target.lineage
      ? topologyCandidatesForSolid(kernel, solid)
      : [];
    const resized = applyImportedHoleEdit(
      kernel,
      solid,
      face,
      operation,
      scope
    );
    if (!resized.changed) return target;
    // The re-drilled blind bore is constructed on the recorded axis at the
    // new diameter; the hole's other faces keep or vacate their carriers.
    const selected = sourceCandidates.find(
      (candidate) => candidate.kind === 'face' && candidate.handle === face
    )?.witness as FaceWitnessV1 | undefined;
    return predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      resized.solid,
      new Map([
        [
          face,
          operation.kind === 'resize-imported-blind-hole' &&
          selected?.analytic.kind === 'cylinder'
            ? cylinderCarrier(
                operation.sourceOpeningPoint,
                operation.sourceAxisDirection,
                resolveParamValue(
                  operation.diameter,
                  scope,
                  'imported blind-hole diameter'
                ) / 2
              )
            : null
        ]
      ]),
      producingFeatureId
    );
  }
  if (operation.kind === 'set-face-distance') {
    return setFaceDistance(kernel, target, solid, face, operation, scope);
  }
  if (operation.kind === 'edit-feature') {
    // The kernel reads the feature again, checks the recorded expectation
    // and its own result. Faces it leaves on their carriers keep their
    // names; the resized or new ones are named by the edit.
    const sourceCandidates = target.lineage
      ? topologyCandidatesForSolid(kernel, solid)
      : [];
    const { solid: output, fittedBand } = editImportedFeature(
      kernel,
      solid,
      face,
      operation,
      scope
    );
    if (output === solid) return target;
    const edited = predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      output,
      new Map(),
      producingFeatureId
    );
    if (
      fittedBand &&
      producingFeatureId &&
      edited.lineage &&
      !deferOutputLineage
    ) {
      edited.lineage = resizedFilletLineage(
        kernel,
        solid,
        output,
        fittedBand,
        producingFeatureId,
        edited.lineage
      );
    }
    return edited;
  }

  const geometry =
    deferOutputLineage &&
    (operation.kind === 'resize-blend' ||
      operation.kind === 'resize-cylindrical-face')
      ? previewSourceGeometry(kernel, face)
      : measureFaceGeometry(kernel, face);

  if (
    operation.kind === 'remove-face-feature' ||
    operation.kind === 'remove-faces' ||
    operation.kind === 'remove-blends'
  ) {
    // A removal deletes the feature's faces and only re-limits the faces
    // around it, which keep their carriers.
    const sourceCandidates = target.lineage
      ? topologyCandidatesForSolid(kernel, solid)
      : [];
    const output =
      operation.kind === 'remove-blends'
        ? removeBlends(kernel, solid, face, operation)
        : operation.kind === 'remove-faces'
          ? removeFaces(kernel, target, solid, face, operation)
          : removeFaceFeature(kernel, solid, face, geometry, operation);
    return predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      output,
      new Map(),
      producingFeatureId
    );
  }

  if (operation.kind === 'offset-faces') {
    return offsetFaces(
      kernel,
      target,
      solid,
      face,
      geometry,
      viaLineage,
      operation,
      scope,
      producingFeatureId,
      deferOutputLineage
    );
  }

  if (operation.kind === 'offset-face') {
    if (geometry?.surfaceType !== 'plane' || !geometry.normal) {
      throw new Error('The selected face is no longer planar.');
    }
    // The recorded-area pin proves a hash-resolved face is really the one
    // the user picked. A cap's area scales with the primitive radius, so
    // under a lineage-resolved face — where identity is already proven by
    // role — the pin would only forbid the parametric edits this operation
    // is defined to survive.
    const areaTolerance = Math.max(operation.sourceArea * 1e-5, 1e-9);
    if (
      !viaLineage &&
      Math.abs(geometry.area - operation.sourceArea) > areaTolerance
    ) {
      throw new Error(
        'The selected face no longer matches its recorded measurements.'
      );
    }
    const alignment =
      geometry.normal.x * operation.sourceNormal.x +
      geometry.normal.y * operation.sourceNormal.y +
      geometry.normal.z * operation.sourceNormal.z;
    if (Math.abs(alignment) < 1 - 1e-6) {
      throw new Error(
        'The selected face no longer matches its recorded orientation.'
      );
    }
    const offset = resolveParamValue(operation.offset, scope, 'offset');
    if (!Number.isFinite(offset) || Math.abs(offset) <= GEOMETRY_EPSILON) {
      throw new Error('Face offset must be a non-zero distance.');
    }
    // `moveFaces` walks the face along the solid's own outward normal, which
    // is the direction the stored normal holds too — it came from the picked
    // triangle, not from the surface parameterization, so the sign carries
    // through unchanged even where the two disagree. Unlike `pushPullFace`,
    // this operation re-limits neighboring analytic supports and removes /
    // rebuilds a uniquely proven incident blend region. Unsupported or
    // ambiguous neighborhoods throw; never fall back to the old face-prism
    // construction, which leaves a fillet rim behind as a ledge.
    // Surface classes are read once per face per sync: the source's come
    // from the witnesses its last measurement recorded, and the result's
    // are shared with its candidates and the measurement that follows.
    const faceCensus = {
      getSolidFaces: (body: number) => kernel.getSolidFaces(body),
      getSurfaceType: (handle: number) => surfaceTypeOf(kernel, handle)
    };
    const sourceCandidates = deferOutputLineage
      ? []
      : topologyCandidatesForSolid(kernel, solid);
    const sourceCensus = censusOfSolids(faceCensus, [solid]);
    const analytic = tryExactAnalyticCylinderCapOffset(
      kernel,
      solid,
      geometry,
      offset
    );
    // A drag preview moves the same face of the same restored source every
    // frame, so it reuses the kernel's distance-independent analysis.
    const faces = new Uint32Array([face]);
    // Read before the move: the general move below re-cuts a hole's chamfer
    // on the moved face instead of carrying it (issue #1595).
    const mouthRims = holeMouthRims(kernel, solid, face, geometry.normal);
    // Set when the push was carried past a collision by the exact sweep.
    let sweptPastCollision = false;
    const moveFace = (): ReturnType<typeof journaledMove> => {
      try {
        return journaledMove(
          kernel,
          solid,
          faces,
          offset,
          deferOutputLineage && operation.ambiguousRim === 'refuse'
            ? preparedFaceMove(kernel, solid, faces)
            : null,
          true,
          operation.ambiguousRim ?? 'legacyReplay',
          bandGuard?.refusalAtEdge
        );
      } catch (error) {
        if (
          operation.ambiguousRim !== undefined &&
          error instanceof KernelRefusal
        )
          throw error;
        // Pushed outward into another part of the body — the bottom of a
        // window up to its top — the move closes what it runs into, which
        // an in-place move cannot. Where the push is a prism union it is
        // carried on past the collision; anything else keeps the refusal.
        if (isNonadjacentFaceCollision(error)) {
          const swept = sweepFaceIntoBody(
            kernel,
            solid,
            face,
            operation.sourceNormal,
            geometry.center,
            offset
          );
          if (swept !== null) {
            sweptPastCollision = true;
            return { solid: swept, relation: null };
          }
        }
        if (error instanceof KernelRefusal) throw error;
        // A neighbour that would collapse is a limit on the value, not an
        // internal failure: say so, and how far the face can go. Any other
        // refusal of the move (a face ringed by a blend loop the pin cannot
        // carry, esaueng/remus#1741) is typed from the kernel's error.
        throw (
          offsetFaceRefusalOf(error, offset) ??
          holeChamferRefusalOf(error, mouthRims, offset) ??
          offsetBlendMoveRefusalOf(error) ??
          modelingOperationRefusal(
            'offset_face',
            error,
            error instanceof Error ? error.message : String(error),
            'direct-edit'
          )
        );
      }
    };
    const exactCap =
      analytic === null
        ? (tryExactChamferedCylinderCapOffset(kernel, solid, face, offset) ??
          tryExactLocalChamferCapOffset(kernel, solid, face, offset) ??
          // A cap ringed by a chamfer the kernel's move would extend or
          // refuse instead of carrying (see exact-chamfer-rim-carry.ts).
          (operation.ambiguousRim === undefined || chamferInput?.length
            ? tryCarryChamferRim(
                kernel,
                solid,
                face,
                offset,
                chamferSetbacks,
                chamferInput
              )
            : null))
        : { solid: analytic, relation: null };
    // A chamfer-shaped band with no chamfer in the history (an import) may
    // be a draft, so it keeps the kernel's re-limiting move; what is wrong
    // whichever it is gets refused (see exact-chamfer-rim-carry.ts).
    const bandGuard =
      exactCap === null
        ? guardUncarriedChamferBand(kernel, solid, face, offset)
        : null;
    const moved = exactCap ?? moveFace();
    const output = moved.solid;
    if (kernel.validateSolidRelaxed(output) !== 0) {
      throw new Error(
        `Offsetting the face by ${offset} does not produce a valid solid.`
      );
    }
    // The sweep past a collision builds a prism, not a re-limit; the guard
    // reads the re-limit's failures.
    if (!sweptPastCollision) bandGuard?.validate(output);
    // The kernel validates a stretched hole chamfer as a clean solid, so it
    // is checked here: every hole-mouth rim must still be on the moved face,
    // about its own axis, at its own radius. The exact cap paths and the
    // sweep build their results another way and never take this move.
    if (
      exactCap === null &&
      !sweptPastCollision &&
      !holeMouthRimsCarried(
        kernel,
        output,
        mouthRims,
        // Where the face went: the kernel moves it along its CURRENT
        // outward normal. The recorded normal can point the other way (a
        // body turned over by an earlier Move), and the plane it names can
        // hold the hole's untouched far mouth.
        add(geometry.center, scale(geometry.normal, offset)),
        geometry.normal
      )
    ) {
      throw holeChamferNotCarriedRefusal(offset);
    }
    // The kernel can also return a clean, exact body that translated a
    // separate curved support (a boss joined to the face by a fillet) with
    // the face instead of re-solving the blend between them.
    if (exactCap === null && !sweptPastCollision) {
      const carry = detachedSupportCarry(
        kernel,
        solid,
        [face],
        output,
        scale(geometry.normal, offset)
      );
      if (carry) throw detachedSupportCarryRefusal(offset, carry);
    }
    // Closure and volume checks still accept Remus's triangulated fallback.
    // Preserve the last exact body instead of committing/exporting its facets.
    // The sweep is exact-only booleans and the kernel's defeature, neither
    // of which facets; the curvature it removes is the curvature it covers
    // (a closed window's rounded corners), which this census would misread
    // as `moveFaces` abandoning its exact surfaces.
    const facetFallback = sweptPastCollision
      ? null
      : directEditFacetFallbackWarning({
          operands: sourceCensus,
          result: censusOfSolids(faceCensus, [output])
        });
    if (facetFallback) {
      throw new Error(facetFallback);
    }
    if ('approximateCapJoin' in moved && moved.approximateCapJoin) {
      onAdvisory?.(
        'The upper rim was rebuilt with approximate corner surfaces.'
      );
    }
    // The exact operation, recorded-face guards, validation and analytic
    // carrier census above still run. Only naming the disposable output waits.
    if (deferOutputLineage) return { solids: [output] };
    if (!moved.relation || moved.relation.inferred) {
      // The face moves along its recorded outward normal by the offset.
      const direction = normalized(operation.sourceNormal);
      return predictedCarrierEdit(
        kernel,
        target,
        sourceCandidates,
        output,
        new Map([
          [
            face,
            direction
              ? planeCarrier(
                  geometry.normal,
                  add(geometry.center, scale(direction, offset))
                )
              : null
          ]
        ]),
        producingFeatureId,
        moved.relation?.retiredPlacements
      );
    }
    const lineage = deriveRemusMoveFacesDirectEditLineage({
      source: target.lineage,
      sourceCandidates,
      resultCandidates: topologyCandidatesForSolid(kernel, output),
      relation: moved.relation
    });
    return {
      solids: [output],
      ...(lineage && producingFeatureId
        ? {
            lineage: withBoundaryEdgeLineage(
              kernel,
              output,
              producingFeatureId,
              lineage
            )
          }
        : {})
    };
  }

  if (operation.kind === 'resize-blend') {
    // The recorded radius, carrier centre and axis prove that a hash-resolved
    // seed is the band the user picked. Under a lineage-resolved seed identity
    // is already proven by role, and those pins would only refuse the
    // upstream edits — a moved body, an earlier resize of the same band —
    // that "set this blend to radius R" is defined to survive; the band's
    // current radius is then what the kernel resizes from.
    const snapshot = requireBlendRegion(
      kernel,
      solid,
      face,
      viaLineage ? undefined : operation.recordedRadius
    );
    if (snapshot.surfaceClass !== operation.surfaceClass) {
      throw new Error(
        `The selected face is no longer an analytic ${operation.surfaceClass} blend.`
      );
    }
    const radiusTolerance = Math.max(snapshot.radius * 1e-5, 1e-9);
    if (!viaLineage) {
      const carrierTolerance = Math.max(operation.recordedRadius * 1e-5, 1e-6);
      if (
        length(subtract(snapshot.center, operation.recordedCenter)) >
        carrierTolerance
      ) {
        throw new Error(
          'The selected blend no longer matches its recorded carrier center.'
        );
      }
      const recordedAxis = normalized(operation.recordedAxis);
      if (
        !recordedAxis ||
        Math.abs(dot(snapshot.axis, recordedAxis)) < 1 - 1e-6
      ) {
        throw new Error(
          'The selected blend no longer matches its recorded carrier axis.'
        );
      }
    }
    const newRadius = resolveParamValue(
      operation.newRadius,
      scope,
      'blend radius'
    );
    if (!Number.isFinite(newRadius) || newRadius < 0) {
      throw new AdapterRefusal(
        'blend_radius_negative',
        'Blend radius must be zero or greater.'
      );
    }
    if (Math.abs(newRadius - snapshot.radius) <= radiusTolerance) {
      // A binding may start at the recorded radius, and an upstream edit may
      // already have brought a lineage-resolved band to the stored one; only
      // a gesture that lands on the current radius is a no-op worth refusing.
      if (operation.parameterBinding || viaLineage) {
        return target;
      }
      throw new Error('Blend radius must differ from its current radius.');
    }
    const sourceCandidates = deferOutputLineage
      ? []
      : topologyCandidatesForSolid(kernel, solid);
    const prepared =
      operation.surfaceClass === 'cylinder'
        ? preparedGroupEdit(
            kernel,
            solid,
            face,
            'blend',
            snapshot.radius,
            deferOutputLineage
          )
        : null;
    if (prepared && deferOutputLineage) {
      try {
        return { solids: [prepared.preview(newRadius)] };
      } catch {
        releasePreparedGroupEdit(kernel);
      }
    } else if (prepared) {
      // A release keeps what its frames showed and what replay rebuilds: the
      // group route (`resizeBlend`). The journaled prepared commit is
      // `resizeBlendJournaled`, which resizes only the seed band, so on a box
      // with every edge rounded it kept one corner's new radius while the
      // preview and a reopened document resized all twelve rounds.
      releasePreparedGroupEdit(kernel);
    }
    const evolution =
      operation.surfaceClass === 'cylinder'
        ? withResizeBlendRefusal(() =>
            kernel.resizeBlendWithEvolution(
              solid,
              face,
              snapshot.radius,
              newRadius
            )
          )
        : null;
    const output =
      evolution?.result.solid ??
      withResizeBlendRefusal(() =>
        kernel.resizeBlend(solid, face, snapshot.radius, newRadius)
      );
    requireValidSolid(
      kernel,
      output,
      `Resizing the blend to radius ${newRadius} does not produce a valid solid.`
    );
    let lineage: RemusLineageState | undefined;
    if (
      evolution?.evolution.provenance === 'construction' &&
      producingFeatureId
    ) {
      const resultCandidates = topologyCandidatesForSolid(kernel, output);
      const generatedBlendFaces = new Set(
        evolution.evolution.generated
          .flatMap((relation) => relation.results)
          .filter((handle) => {
            const geometry = measureFaceGeometry(kernel, handle);
            return geometry?.surfaceType === operation.surfaceClass;
          })
      );
      lineage = createRemusModifierEvolutionLineage({
        producingFeatureId,
        operation: 'direct-edit',
        payload: evolution,
        sourceSolid: solid,
        resultSolid: output,
        sourceCandidates,
        resultCandidates,
        sourceLineage: target.lineage,
        generatedBlendFaces
      });
    } else if (newRadius > GEOMETRY_EPSILON) {
      // An inferred blend-group journal is not construction history. Only
      // assign this edit's own semantic role to a unique measured output band.
      const candidates = topologyCandidatesForSolid(kernel, output);
      const matching = candidates.filter((candidate) => {
        if (candidate.kind !== 'face') {
          return false;
        }
        const rebuilt = measureFaceGeometry(kernel, candidate.handle);
        const rebuiltRadius =
          rebuilt?.surfaceType === 'torus'
            ? rebuilt.minorRadius
            : rebuilt?.surfaceType === 'cylinder'
              ? rebuilt.radius
              : undefined;
        return (
          rebuilt?.surfaceType === operation.surfaceClass &&
          rebuiltRadius !== undefined &&
          Math.abs(rebuiltRadius - newRadius) <=
            Math.max(newRadius * 1e-5, 1e-9)
        );
      });
      if (matching.length === 0) {
        throw new Error(
          `The blend could not be rebuilt exactly at radius ${newRadius}.`
        );
      }
      if (matching.length === 1 && producingFeatureId) {
        lineage = createRemusSemanticLineage(
          producingFeatureId,
          'direct-edit',
          [
            {
              ...matching[0]!,
              lineageName: 'direct-edit.resize-blend.band'
            }
          ]
        );
      }
    }
    if (
      !deferOutputLineage &&
      !(
        evolution?.evolution.provenance === 'construction' && producingFeatureId
      )
    ) {
      // The band's own faces get no carried name; the faces it rests on keep
      // their carriers, so their names cross by exact predicted carrier.
      const carried = predictedCarrierLineage(
        kernel,
        target,
        sourceCandidates,
        output,
        new Map(
          blendRegionFaces(kernel, solid, face).map((band) => [band, null])
        ),
        producingFeatureId
      );
      if (carried)
        lineage = mergeRemusLineageStates([
          carried,
          ...(lineage ? [lineage] : [])
        ]);
    }
    return { solids: [output], ...(lineage ? { lineage } : {}) };
  }

  // resize-cylindrical-face
  if (
    geometry?.surfaceType !== 'cylinder' ||
    geometry.radius === undefined ||
    !geometry.axisStart ||
    !geometry.axisEnd ||
    geometry.axialLength === undefined
  ) {
    throw new Error('The selected face is no longer cylindrical.');
  }
  const radiusTolerance = Math.max(operation.sourceRadius * 1e-5, 1e-9);
  const axisTolerance = Math.max(
    geometry.axialLength * 1e-5,
    geometry.radius * 1e-5,
    1e-6
  );
  // The recorded radius and axis prove that a hash-resolved face is really
  // the wall the user picked. Under a lineage-resolved face identity is
  // already proven by role, and those pins would only forbid the upstream
  // edits — a taller cylinder, a moved body, a re-sized source radius — that
  // "set this wall to radius R" is defined to survive.
  if (!viaLineage) {
    if (Math.abs(geometry.radius - operation.sourceRadius) > radiusTolerance) {
      throw new Error(
        'The selected face no longer matches its recorded radius.'
      );
    }
    const nearlyEqual = (a: Vec3, b: Vec3): boolean =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= axisTolerance;
    const sameAxis =
      (nearlyEqual(geometry.axisStart, operation.sourceAxisStart) &&
        nearlyEqual(geometry.axisEnd, operation.sourceAxisEnd)) ||
      (nearlyEqual(geometry.axisStart, operation.sourceAxisEnd) &&
        nearlyEqual(geometry.axisEnd, operation.sourceAxisStart));
    if (!sameAxis) {
      throw new Error('The selected face no longer matches its recorded axis.');
    }
  }
  const newRadius = resolveParamValue(operation.radius, scope, 'radius');
  if (!Number.isFinite(newRadius) || newRadius <= GEOMETRY_EPSILON) {
    throw new AdapterRefusal(
      'radius_not_positive',
      'Radius must be greater than zero.'
    );
  }
  if (Math.abs(newRadius - geometry.radius) <= radiusTolerance) {
    // A gesture that lands on the current radius is a no-op the user should
    // hear about; an upstream edit that happens to bring the wall to the
    // stored radius has simply already done this feature's work.
    if (viaLineage) {
      return target;
    }
    throw new Error('Radius must differ from the current radius.');
  }
  const axisVector = {
    x: geometry.axisEnd.x - geometry.axisStart.x,
    y: geometry.axisEnd.y - geometry.axisStart.y,
    z: geometry.axisEnd.z - geometry.axisStart.z
  };
  const axisDir = normalized(axisVector);
  if (!axisDir) {
    throw new Error('The selected face has a degenerate axis.');
  }
  // `resizeCylindricalFace` reads the concavity off the face's own
  // orientation and builds the sleeve between the two radii itself — a
  // plain cylinder when the wall sweeps outward, an annular tube when it
  // sweeps back through material — so growing and shrinking are the same
  // call. The recorded `concavity` is now only a record of what the gesture
  // meant, and shrinking no longer has to fail closed.
  const sourceCandidates = deferOutputLineage
    ? []
    : topologyCandidatesForSolid(kernel, solid);
  const sourceRadius = geometry.radius;
  const prepared = preparedGroupEdit(
    kernel,
    solid,
    face,
    'cylinder',
    sourceRadius,
    deferOutputLineage
  );
  if (prepared && deferOutputLineage) {
    try {
      return { solids: [prepared.preview(newRadius)] };
    } catch {
      releasePreparedGroupEdit(kernel);
    }
  }
  const axisStart = geometry.axisStart;
  const plainResize = (
    fromSolid: number,
    wall: number,
    journaled: boolean
  ): {
    output: number;
    journal: RemusMoveFacesJournal | null;
    approximate: boolean;
  } => {
    let journal: RemusMoveFacesJournal | null = null;
    // Set when the kernel rolled a freeform seam fillet back on at the
    // approximate quality it already had (see `resizeCylindricalFaceTyped`).
    let approximate = false;
    if (journaled) {
      try {
        journal = decodeRemusMoveFacesJournal(
          prepared && fromSolid === solid && wall === face
            ? prepared.commit(newRadius)
            : kernel.resizeCylindricalFaceJournaled(fromSolid, wall, newRadius)
        );
      } catch {
        // Older or unqualified resize constructions can still use the exact
        // sleeve route. That route makes no construction identity claim.
      }
    }
    const output =
      journal?.solid ??
      resizeCylindricalFaceExactly(
        kernel,
        fromSolid,
        wall,
        sourceRadius,
        newRadius,
        axisStart,
        axisDir,
        axisTolerance,
        operation.concavity,
        () => {
          approximate = true;
        }
      );
    if (kernel.validateSolidRelaxed(output) !== 0) {
      throw new Error(
        `Resizing the face to radius ${newRadius} does not produce a valid solid.`
      );
    }
    // The kernel gates on a closed shell and on the volume the resize is
    // defined to produce, and a degraded result can still clear both: a
    // boolean that meets a coaxial cylindrical face may hand back the
    // untouched original, and a mesh-boolean fallback encloses the right
    // space with a wall of triangles instead of a cylinder. Read the wall
    // back and insist it is an analytic cylinder at the new radius, so
    // either failure surfaces as a failed feature rather than a gesture that
    // looked like it worked.
    const coaxialRadii = coaxialCylinderRadii(
      kernel,
      output,
      axisStart,
      axisDir,
      axisTolerance
    );
    const atRadius = (radius: number): boolean =>
      coaxialRadii.some(
        (candidate) => Math.abs(candidate - radius) <= radiusTolerance
      );
    if (!atRadius(newRadius)) {
      throw new Error(
        atRadius(sourceRadius)
          ? `The wall kept its original radius instead of resizing to ${newRadius}.`
          : `The wall could not be resized to radius ${newRadius} exactly; it would become an approximation.`
      );
    }
    return { output, journal, approximate };
  };
  const acceptance = (output: number) => ({
    sourceSolid: solid,
    sourceWall: face,
    sourceRadius: sourceRadius,
    output,
    newRadius,
    axisPoint: axisStart,
    axisDirection: axisDir,
    axisTolerance,
    radiusTolerance
  });
  let output: number;
  let journal: RemusMoveFacesJournal | null;
  let approximate: boolean;
  try {
    ({ output, journal, approximate } = plainResize(
      solid,
      face,
      !deferOutputLineage
    ));
    // A wall under a seam blend can come back at the new radius, closed and
    // valid, with the blend left at the old size and capped off by a new
    // face (K10, box×cylinder seam fillet). Hash-only seam fillets route
    // here from `cylinderPrimitiveAncestry.ts`, so this is reachable in the
    // app.
    assertWallResizeAccepted(kernel, acceptance(output));
  } catch (error) {
    // The blend-group route already tried the supported resize strategies.
    // Keep its typed diameter limit, leaving older kernels' ladder unchanged.
    if (kernelRefusalRecordOf(error)?.code === 'cylinder-diameter-unbuildable')
      throw error;
    // WS6 ladder, step 2: remove the bands incident to the wall, resize the
    // sharp wall, rebuild the bands at their recognised radius. Only a wall
    // whose every curved neighbour is a proven band qualifies, and only a
    // result that passes every gate is accepted; otherwise the plain
    // route's refusal stands. The three kernel steps carry no single
    // construction journal, so names cross only by exact predicted carrier;
    // the rebuilt bands are constructed afresh and stay unnamed.
    const blends = recognizeWallBlends(kernel, solid, face);
    if (!blends) throw error;
    let rebuilt: number;
    try {
      rebuilt = resizeWallThroughBlends(kernel, {
        solid,
        blends,
        sourceRadius,
        newRadius,
        axisPoint: axisStart,
        axisDirection: axisDir,
        axisTolerance,
        radiusTolerance,
        // The ladder rebuilds only exact, recognised bands; its sharp wall
        // has no seam fillet, so this resize never takes the approximate
        // re-blend path.
        resize: (sharp, wall) => plainResize(sharp, wall, false).output
      });
      assertWallResizeAccepted(kernel, acceptance(rebuilt));
    } catch {
      throw error;
    }
    if (deferOutputLineage) return { solids: [rebuilt] };
    const predicted = resizedWallCarrier(sourceCandidates, face, newRadius);
    for (const band of curvedNeighbours(kernel, solid, face))
      predicted.set(band, null);
    return predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      rebuilt,
      predicted,
      producingFeatureId
    );
  }
  if (approximate) {
    // The owner's rule (kernel robustness plan, 2026-11-06): a re-fillet may
    // keep the approximate quality its band already had, disclosed.
    onAdvisory?.(APPROXIMATE_REBLEND_ADVISORY);
  }
  if (deferOutputLineage) return { solids: [output] };
  const relation = journal
    ? moveFacesJournalFaceMap(
        kernel,
        journal.op,
        Array.from(kernel.getSolidFaces(solid)),
        Array.from(kernel.getSolidFaces(output))
      )
    : null;
  // The exact sleeve route has no journal, and a resize the kernel journals
  // from geometry is not construction history (ADR-013, M07), so both carry
  // names by the carrier the resize constructs.
  if (!relation || relation.inferred) {
    return predictedCarrierEdit(
      kernel,
      target,
      sourceCandidates,
      output,
      resizedWallCarrier(sourceCandidates, face, newRadius),
      producingFeatureId,
      relation?.retiredPlacements
    );
  }
  const lineage = deriveRemusMoveFacesDirectEditLineage({
    source: target.lineage,
    sourceCandidates,
    resultCandidates: topologyCandidatesForSolid(kernel, output),
    // A resize through the wall's blend group was journaled by inference
    // until the kernel proved the same pairs from its own records. Its names
    // now cross by that history, and keep the protection the inferred
    // journal had: one the retired positional reading disputes is withheld
    // (ADR-013, amendment of 2026-12-06).
    relation:
      journal?.route === 'group'
        ? {
            ...relation,
            retiredPlacements: retiredPositionalFaceMap(
              kernel,
              journal.op,
              Array.from(kernel.getSolidFaces(solid)),
              Array.from(kernel.getSolidFaces(output))
            )
          }
        : relation
  });
  return {
    solids: [output],
    ...(lineage && producingFeatureId
      ? {
          lineage: withBoundaryEdgeLineage(
            kernel,
            output,
            producingFeatureId,
            lineage
          )
        }
      : {})
  };
}

/** The resized wall stays on its own axis, at the commanded radius. */
function resizedWallCarrier(
  sourceCandidates: readonly RemusTopologyCandidate[],
  wall: number,
  radius: number
): Map<number, FaceWitnessV1['analytic'] | null> {
  const source = sourceCandidates.find(
    (candidate) => candidate.kind === 'face' && candidate.handle === wall
  );
  const analytic = (source?.witness as FaceWitnessV1 | undefined)?.analytic;
  return new Map([
    [
      wall,
      analytic?.kind === 'cylinder'
        ? { ...analytic, radius: quantizeCoordinate(radius) }
        : null
    ]
  ]);
}

/** Non-planar faces sharing an edge with `face`: the bands a ladder rebuilds. */
function curvedNeighbours(
  kernel: RemusKernel,
  solid: number,
  face: number
): number[] {
  const edges = new Set(kernel.getFaceEdges(face));
  return Array.from(kernel.getSolidFaces(solid)).filter(
    (other) =>
      other !== face &&
      surfaceTypeOf(kernel, other) !== 'plane' &&
      kernel.getFaceEdges(other).some((edge) => edges.has(edge))
  );
}

/** The faces of the proven blend region `seed` belongs to. */
function blendRegionFaces(
  kernel: RemusKernel,
  solid: number,
  seed: number
): number[] {
  return measureBlendRegion(kernel, solid, seed)?.faces ?? [seed];
}

/**
 * Names for an edit with no construction history, by the carrier the command
 * constructs each face on (ADR-013, H01/M07 amendment): see
 * {@link deriveRemusPredictedCarrierDirectEditLineage}.
 */
function predictedCarrierLineage(
  kernel: RemusKernel,
  target: ExactShape,
  sourceCandidates: readonly RemusTopologyCandidate[],
  output: number,
  predicted: ReadonlyMap<number, FaceWitnessV1['analytic'] | null>,
  producingFeatureId: FeatureId | undefined,
  retiredPlacements?: ReadonlyMap<number, number>
): RemusLineageState | undefined {
  const resultCandidates = topologyCandidatesForSolid(kernel, output);
  const lineage = deriveRemusPredictedCarrierDirectEditLineage({
    source: target.lineage,
    sourceCandidates,
    resultCandidates,
    predicted,
    curvedCarriers: {
      source: curvedCarrierKeys(kernel, sourceCandidates),
      result: curvedCarrierKeys(kernel, resultCandidates)
    },
    ...(retiredPlacements ? { retiredPlacements } : {})
  });
  return lineage && producingFeatureId
    ? withBoundaryEdgeLineage(kernel, output, producingFeatureId, lineage)
    : lineage;
}

function predictedCarrierEdit(
  kernel: RemusKernel,
  target: ExactShape,
  sourceCandidates: readonly RemusTopologyCandidate[],
  output: number,
  predicted: ReadonlyMap<number, FaceWitnessV1['analytic'] | null>,
  producingFeatureId: FeatureId | undefined,
  retiredPlacements?: ReadonlyMap<number, number>
): ExactShape {
  const lineage = predictedCarrierLineage(
    kernel,
    target,
    sourceCandidates,
    output,
    predicted,
    producingFeatureId,
    retiredPlacements
  );
  if (!lineage) return { solids: [output] };
  return {
    solids: [output],
    lineage,
    ...(retiredPlacements ? {} : { lineageByPredictedCarrier: true as const })
  };
}

/**
 * The disclosure on a wall resize that rebuilt its freeform seam fillet. The
 * band was a NURBS fit before the edit and is one after it.
 */
export const APPROXIMATE_REBLEND_ADVISORY =
  'The fillet along this wall was rebuilt at its new size as an approximate surface, as it was before: a NURBS fit within modeling tolerance. Volume, measurements and STEP export use that approximate surface.';

/** Relative change below which the kernel's resize sleeve may be refused. */
const SLEEVE_BAND = 0.15;

/**
 * `resizeCylindricalFace`, reaching a size close to the current one by way of
 * a farther one.
 *
 * The kernel's sleeve boolean refuses any change smaller than roughly 8% of
 * the radius (measured on bored cylinders at r = 4, 8 and 12.25: the refused
 * band is the same fraction each time, with or without rim blends). Every
 * fine adjustment of a hole landed in that band. Two exact resizes — away
 * past the band, then back to the size asked for — each clear it and end on
 * the same analytic wall. A hole steps inward
 * first, a boss outward, since that direction only adds material and cannot
 * reach other geometry; the other direction is the fallback.
 */
function resizeCylindricalFaceExactly(
  kernel: RemusKernel,
  solid: number,
  face: number,
  fromRadius: number,
  toRadius: number,
  axisPoint: Vec3,
  axisDirection: Vec3,
  axisTolerance: number,
  concavity: 'hole' | 'boss',
  onApproximate?: () => void
): number {
  try {
    return resizeCylindricalFaceTyped(
      kernel,
      solid,
      face,
      toRadius,
      onApproximate
    );
  } catch (error) {
    // Only a change inside the band is worth a detour. The refusal is told
    // by size, not by its wording: the kernel reports it as an exact-only
    // refusal or, when the boolean hands back the untouched solid, through
    // its volume gate, and either sentence may change in any release.
    if (Math.abs(toRadius - fromRadius) > SLEEVE_BAND * fromRadius) throw error;
    // A refusal the kernel classifies as `unsupported` — a rim that meets a
    // sphere or a blend, a partial wall it cannot reverse — is a statement
    // about the geometry, not the size, so no waypoint can clear it.
    const refusal = kernelRefusalRecordOf(error);
    const exactOnlyReblend =
      refusal?.category === 'quality_refused' &&
      refusal.code === 'exact_only_unattainable' &&
      refusal.reason === 'approximate_reblend_not_permitted';
    // Changing the waypoint cannot make an approximate seam exact. Preserve
    // ordinary sleeve-quality retries while respecting this typed policy.
    // `cylinder-diameter-unbuildable` is the blend-cluster route's verdict
    // on the requested size: either the sharp wall would meet another face
    // there, or the group did not re-fillet in any stage order the kernel
    // planned. A detour ends on that same size, and each waypoint repeats
    // the group removal and re-fillet (seconds per call on a filleted boss)
    // only to be refused the same way. The caller keeps this verdict too,
    // rather than running its own WS6 ladder.
    if (
      kernelRefusalCategoryOf(error) === 'unsupported' ||
      exactOnlyReblend ||
      refusal?.code === 'cylinder-diameter-unbuildable'
    )
      throw error;
    const inward = [0.85, 0.7].map(
      (factor) => factor * Math.min(fromRadius, toRadius)
    );
    const outward = [1.15, 1.3].map(
      (factor) => factor * Math.max(fromRadius, toRadius)
    );
    const waypoints =
      concavity === 'hole' ? [...inward, ...outward] : [...outward, ...inward];
    for (const waypoint of waypoints) {
      try {
        const via = resizeCylindricalFaceTyped(
          kernel,
          solid,
          face,
          waypoint,
          onApproximate
        );
        const wall = Array.from(kernel.getSolidFaces(via)).filter((handle) => {
          const measured = measureFaceGeometry(kernel, handle);
          if (
            measured?.surfaceType !== 'cylinder' ||
            measured.radius === undefined ||
            !measured.axisStart ||
            Math.abs(measured.radius - waypoint) > axisTolerance
          ) {
            return false;
          }
          const toAxis = {
            x: measured.axisStart.x - axisPoint.x,
            y: measured.axisStart.y - axisPoint.y,
            z: measured.axisStart.z - axisPoint.z
          };
          const along =
            toAxis.x * axisDirection.x +
            toAxis.y * axisDirection.y +
            toAxis.z * axisDirection.z;
          return (
            Math.hypot(
              toAxis.x - axisDirection.x * along,
              toAxis.y - axisDirection.y * along,
              toAxis.z - axisDirection.z * along
            ) <= axisTolerance
          );
        });
        if (wall.length !== 1) continue;
        return resizeCylindricalFaceTyped(
          kernel,
          via,
          wall[0]!,
          toRadius,
          onApproximate
        );
      } catch {
        // This waypoint is blocked; the other direction may not be.
      }
    }
    throw error;
  }
}

/**
 * Total face handles across a body's solids — the measured-shape cache's
 * paranoia probe. One cheap kernel call per solid, against a stored count,
 * so an in-place mutation of a cached solid (which the handle-identity
 * invariant forbids) surfaces as a cache miss rather than a stale mesh.
 */
export function countFaceHandles(
  kernel: RemusKernel,
  solids: number[]
): number {
  let count = 0;
  for (const solid of solids) {
    count += kernel.getSolidFaces(solid).length;
  }
  return count;
}
