import type {
  FaceTopologyReferenceV5,
  FaceWitnessV1,
  FeatureId
} from '@openzcad/shared';
import type { RemusKernel } from './remus-runtime';
import type { HoleToolSpec } from './exact-cylinder-ops';
import {
  cylinderCarrier,
  planeCarrier,
  sameAnalyticCarrier,
  topologyCandidatesForSolid
} from './exact-lineage-builders';
import {
  createRemusSemanticLineage,
  mergeRemusLineageStates,
  referenceMatchesCandidate,
  type RemusLineageState,
  type RemusSemanticAssignment,
  witnessMatcher
} from './remus-lineage';
import {
  faceWitnessName,
  topologyHashOfWitness,
  topologyWitnessesEqual
} from './topology-lineage';
import {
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
import { analyticSurfaceRecord, faceVertexCentroid } from './exact-brep';
import { curvedCarrierKey } from './exact-curved-carrier';
import { GEOMETRY_LINEAR_TOLERANCE, type Vec3 } from '@openzcad/geometry';

/**
 * Unique exact analytic carriers preserve face identity when only trims change.
 *
 * The carrier fallback counts faces by their measured carrier, so a face of
 * the same surface type whose carrier could not be read (`analytic.kind:
 * 'none'`) might sit on the very same one. Any such face, in the source or
 * the result, leaves every carrier match unproven: the fallback names nothing
 * rather than trust a count it cannot complete. An exact witness match is
 * unaffected, since an unreadable carrier is part of a different witness.
 *
 * Cones, tori and spheres have no analytic witness term; their carrier is
 * read from the kernel's exact surface ({@link curvedCarrierKey}) under the
 * same rule, so a chamfer cone a later edit re-trims keeps its name. A curved
 * face of that type whose exact surface cannot be read leaves the count
 * unproven in the same way.
 */
const CURVED_CARRIERS: ReadonlySet<string> = new Set([
  'cone',
  'torus',
  'sphere'
]);

/** Count all source references, including names attached to off-solid handles. */
function uniqueFaceIdentities(source: RemusLineageState): Map<number, string> {
  const handles = new Map<string, number | null>();
  for (const [handle, reference] of source.faceReferences) {
    const identity = identityOf(reference);
    handles.set(identity, handles.has(identity) ? null : handle);
  }
  const identities = new Map<number, string>();
  for (const [identity, handle] of handles) {
    if (handle !== null) identities.set(handle, identity);
  }
  return identities;
}

export function carryAnalyticFaces(
  kernel: RemusKernel,
  sourceSolid: number,
  resultSolid: number,
  source: RemusLineageState | undefined
): RemusLineageState {
  const state: RemusLineageState = {
    faceReferences: new Map(),
    edgeReferences: new Map(),
    diagnostics: []
  };
  if (!source) return state;
  const before = topologyCandidatesForSolid(kernel, sourceSolid).filter(
    (c) => c.kind === 'face'
  );
  const after = topologyCandidatesForSolid(kernel, resultSolid).filter(
    (c) => c.kind === 'face'
  );
  const identities = uniqueFaceIdentities(source);
  const sourceByHandle = new Map(before.map((face) => [face.handle, face]));
  const sourceMatches = witnessMatcher('face', before);
  const resultMatches = witnessMatcher('face', after);
  const unreadCarriers = new Set(
    [...before, ...after]
      .map((c) => c.witness as FaceWitnessV1)
      .filter((w) => w.analytic.kind === 'none')
      .map((w) => w.surfaceType)
  );
  const curvedKeys = new Map<number, string | null>();
  const curvedKeyOf = (handle: number) => {
    if (!curvedKeys.has(handle))
      curvedKeys.set(handle, curvedCarrierKey(kernel, handle));
    return curvedKeys.get(handle)!;
  };
  const unreadCurved = new Set(
    [...before, ...after]
      .filter(
        (c) =>
          CURVED_CARRIERS.has((c.witness as FaceWitnessV1).surfaceType) &&
          (c.witness as FaceWitnessV1).analytic.kind === 'none' &&
          curvedKeyOf(c.handle) === null
      )
      .map((c) => (c.witness as FaceWitnessV1).surfaceType)
  );
  for (const [handle, reference] of source.faceReferences) {
    if (
      !identities.has(handle) ||
      !referenceMatchesCandidate(reference, sourceByHandle.get(handle))
    )
      continue;
    let matches = resultMatches(reference.witness);
    if (sourceMatches(reference.witness).length !== 1 || matches.length !== 1) {
      if (
        reference.witness.analytic.kind === 'none' &&
        CURVED_CARRIERS.has(reference.witness.surfaceType)
      ) {
        const key = curvedKeyOf(handle);
        if (key === null || unreadCurved.has(reference.witness.surfaceType))
          continue;
        const matchesCurved = (c: (typeof before)[number]) =>
          curvedKeyOf(c.handle) === key;
        matches = after.filter(matchesCurved);
        if (before.filter(matchesCurved).length !== 1 || matches.length !== 1)
          continue;
        const candidate = matches[0]!;
        const witness = candidate.witness as FaceWitnessV1;
        state.faceReferences.set(candidate.handle, {
          ...reference,
          witness,
          currentHash: topologyHashOfWitness('face', witness)
        });
        continue;
      }
      if (
        reference.witness.analytic.kind !== 'plane' &&
        reference.witness.analytic.kind !== 'cylinder'
      )
        continue;
      if (unreadCarriers.has(reference.witness.surfaceType)) continue;
      const matchesCarrier = (c: (typeof before)[number]) =>
        sameAnalyticCarrier(
          (c.witness as FaceWitnessV1).analytic,
          reference.witness.analytic
        );
      matches = after.filter(matchesCarrier);
      if (before.filter(matchesCarrier).length !== 1 || matches.length !== 1)
        continue;
    }
    const candidate = matches[0]!;
    const witness = candidate.witness as FaceWitnessV1;
    state.faceReferences.set(candidate.handle, {
      ...reference,
      witness,
      currentHash: topologyHashOfWitness('face', witness)
    });
  }
  return state;
}

/** Name a constructed face only when its exact carrier is unique in the result. */
export function assignCarrierFace(
  kernel: RemusKernel,
  solid: number,
  state: RemusLineageState,
  producer: FeatureId,
  name: string,
  carrier: FaceWitnessV1['analytic'] | null
): boolean {
  if (!carrier || carrier.kind === 'none') return false;
  const matches = topologyCandidatesForSolid(kernel, solid).filter(
    (c) =>
      c.kind === 'face' &&
      sameAnalyticCarrier((c.witness as FaceWitnessV1).analytic, carrier)
  );
  if (matches.length !== 1 || state.faceReferences.has(matches[0]!.handle))
    return false;
  const proven = createRemusSemanticLineage(producer, 'boolean', [
    { ...matches[0]!, lineageName: name }
  ]);
  for (const [handle, reference] of proven.faceReferences)
    state.faceReferences.set(handle, reference);
  return proven.faceReferences.size > 0;
}

/** Most a cone's apex may sit off the expected one, in model units. */
const CONE_APEX_TOLERANCE = 4 * GEOMETRY_LINEAR_TOLERANCE;
/** Most a cone's axis may lean or its half-angle differ, in radians. */
const CONE_ANGLE_TOLERANCE = 1e-6;

/**
 * Name a constructed cone face only when exactly one face of the result lies
 * on the expected cone and the operation made it. A face is on the cone when
 * its exact surface has the same apex, the same axis line and the same
 * half-angle, compared within tolerance because the face witness has no cone
 * term to compare by quantized equality as {@link assignCarrierFace} does.
 *
 * A double cone has two nappes about one apex, so the face must also lie on
 * the expected one: its vertices on the `opening` side of the apex. And a
 * face on that cone already in `sourceSolid` was not made by the operation,
 * however the operation left it, so the cone names nothing then (#2510
 * review: a top countersink cleared by a pocket would otherwise claim a
 * bottom countersink on the same apex). A second face on the cone, or one
 * already named, names nothing either.
 */
export function assignConeFace(
  kernel: RemusKernel,
  sourceSolid: number,
  solid: number,
  state: RemusLineageState,
  producer: FeatureId,
  name: string,
  cone: { apex: Vec3; opening: Vec3; halfAngle: number }
): void {
  const opening = normalized(cone.opening);
  if (!opening || !(cone.halfAngle > 0) || !(cone.halfAngle < Math.PI / 2))
    return;
  const onCone = (face: number) => {
    const record = analyticSurfaceRecord(kernel, face);
    const apex = finiteVec3(record?.apex);
    const rawAxis = finiteVec3(record?.axis);
    const faceAxis = rawAxis ? normalized(rawAxis) : null;
    const halfAngle = positiveFinite(
      record?.halfAngle ?? record?.half_angle ?? record?.semiAngle
    );
    return (
      apex !== null &&
      faceAxis !== null &&
      halfAngle !== null &&
      length(subtract(apex, cone.apex)) <= CONE_APEX_TOLERANCE &&
      length(cross(faceAxis, opening)) <= CONE_ANGLE_TOLERANCE &&
      Math.abs(halfAngle - cone.halfAngle) <= CONE_ANGLE_TOLERANCE
    );
  };
  const cones = (of: number) =>
    topologyCandidatesForSolid(kernel, of).filter(
      (c) =>
        c.kind === 'face' &&
        (c.witness as FaceWitnessV1).surfaceType === 'cone' &&
        onCone(c.handle)
    );
  if (cones(sourceSolid).length > 0) return;
  const matches = cones(solid);
  if (matches.length !== 1 || state.faceReferences.has(matches[0]!.handle))
    return;
  const centroid = faceVertexCentroid(kernel, matches[0]!.handle);
  if (
    !centroid ||
    !(dot(subtract(centroid, cone.apex), opening) > CONE_APEX_TOLERANCE)
  )
    return;
  const proven = createRemusSemanticLineage(producer, 'boolean', [
    { ...matches[0]!, lineageName: name }
  ]);
  for (const [handle, reference] of proven.faceReferences)
    state.faceReferences.set(handle, reference);
}

/**
 * A unique boundary between two named faces has a stable construction role.
 * Seams and repeated boundaries between the same pair remain unnamed.
 */
export function withBoundaryEdgeLineage(
  kernel: RemusKernel,
  solid: number,
  producer: FeatureId,
  source: RemusLineageState
): RemusLineageState {
  const candidates = topologyCandidatesForSolid(kernel, solid);
  const identities = uniqueFaceIdentities(source);
  const verifiedFaces = new Map<number, string>();
  for (const face of candidates) {
    if (face.kind !== 'face') continue;
    const identity = identities.get(face.handle);
    if (
      identity !== undefined &&
      referenceMatchesCandidate(source.faceReferences.get(face.handle), face)
    ) {
      verifiedFaces.set(face.handle, identity);
    }
  }
  const facesByEdge = new Map<number, number[]>();
  for (const face of kernel.getSolidFaces(solid)) {
    for (const edge of new Set(kernel.getFaceEdges(face))) {
      const faces = facesByEdge.get(edge) ?? [];
      faces.push(face);
      facesByEdge.set(edge, faces);
    }
  }
  const assignments: RemusSemanticAssignment[] = [];
  for (const candidate of candidates) {
    if (candidate.kind !== 'edge') continue;
    const faces = facesByEdge.get(candidate.handle) ?? [];
    if (faces.length !== 2) continue;
    const first = verifiedFaces.get(faces[0]!);
    const second = verifiedFaces.get(faces[1]!);
    if (first === undefined || second === undefined || first === second)
      continue;
    assignments.push({
      ...candidate,
      lineageName: `boundary.edge.${JSON.stringify([first, second].sort())}`
    });
  }
  // The semantic publisher rejects every repeated role, rather than choosing
  // an edge by traversal order or proximity.
  return mergeRemusLineageStates([
    createRemusSemanticLineage(producer, 'boolean', assignments),
    source
  ]);
}

/**
 * A drilled hole's lineage: the faces it left alone keep their names, and
 * each bore is named by its role. A hole on sketch points (M01, schema v64)
 * names each bore by its point, `hole.face.at.<point id>.bore`; faces of
 * several bores that share one plane (their shoulders, their floors) match
 * more than one face and stay unnamed, as a pattern's copies do.
 */
export function holeLineage(
  kernel: RemusKernel,
  sourceSolid: number,
  resultSolid: number,
  source: RemusLineageState | undefined,
  producer: FeatureId,
  bores: readonly { spec: HoleToolSpec; pointId: string | null }[]
): RemusLineageState {
  const state = carryAnalyticFaces(kernel, sourceSolid, resultSolid, source);
  for (const { spec, pointId } of bores) {
    const role = pointId === null ? 'hole.face' : `hole.face.at.${pointId}`;
    assignCarrierFace(
      kernel,
      resultSolid,
      state,
      producer,
      `${role}.bore`,
      cylinderCarrier(spec.surfacePoint, spec.axis, spec.radius)
    );
    if (
      spec.style === 'counterbore' &&
      spec.counterboreRadius !== undefined &&
      spec.counterboreDepth !== undefined
    ) {
      assignCarrierFace(
        kernel,
        resultSolid,
        state,
        producer,
        `${role}.counterbore`,
        cylinderCarrier(spec.surfacePoint, spec.axis, spec.counterboreRadius)
      );
      assignCarrierFace(
        kernel,
        resultSolid,
        state,
        producer,
        `${role}.shoulder`,
        planeCarrier(
          spec.axis,
          add(spec.surfacePoint, scale(spec.axis, spec.counterboreDepth))
        )
      );
    }
    if (
      spec.style === 'countersink' &&
      spec.countersinkRadius !== undefined &&
      spec.countersinkAngle !== undefined
    ) {
      // The cone narrows into the hole and would close at its apex, on the
      // axis past the entry face by the countersink radius over the tangent
      // of the half-angle. Named, its rims are boundaries between named
      // faces and keep lineage: the bore's edge into the cone and the outer
      // rim on the entry face, which a hole callout's countersink is (#2510).
      const halfAngle = spec.countersinkAngle / 2;
      // It opens back out of the hole, against the drilling direction.
      assignConeFace(
        kernel,
        sourceSolid,
        resultSolid,
        state,
        producer,
        `${role}.countersink`,
        {
          apex: add(
            spec.surfacePoint,
            scale(spec.axis, spec.countersinkRadius / Math.tan(halfAngle))
          ),
          opening: scale(spec.axis, -1),
          halfAngle
        }
      );
    }
    if (spec.exitExtension === 0) {
      assignCarrierFace(
        kernel,
        resultSolid,
        state,
        producer,
        `${role}.floor`,
        planeCarrier(
          spec.axis,
          add(spec.surfacePoint, scale(spec.axis, spec.depth))
        )
      );
    }
  }
  return withBoundaryEdgeLineage(kernel, resultSolid, producer, state);
}

/**
 * The most faces either solid may have for Shell or Draft to name anything.
 *
 * Their naming is quadratic in faces: the carrier fallback, the
 * contention scan and the result uniqueness checks still compare faces in
 * pairs. On a mocked kernel the whole step took 76 ms at 200 planar faces,
 * 1.3 s at 1000 and 12 s at 3000, before the real kernel's witness reads.
 * Enclosures and housings, the parts these features shape, sit well under
 * 200. Above it the operation publishes no names: exactly the hash-only
 * lineage every Shell and Draft published before.
 */
export const SHELL_DRAFT_LINEAGE_FACE_LIMIT = 200;

function overLineageFaceLimit(
  kernel: RemusKernel,
  sourceSolid: number,
  resultSolid: number
): boolean {
  return (
    kernel.getSolidFaces(sourceSolid).length > SHELL_DRAFT_LINEAGE_FACE_LIMIT ||
    kernel.getSolidFaces(resultSolid).length > SHELL_DRAFT_LINEAGE_FACE_LIMIT
  );
}

/** A planar face read in its own orientation: outward normal and a point on it. */
interface OrientedPlane {
  normal: Vec3;
  point: Vec3;
}

/**
 * Sine of the largest angle two plane normals may differ by and still be one
 * carrier. Draft carriers are computed with a sine and cosine, so they cannot
 * match a quantised witness bit for bit; uniqueness, not closeness, names.
 */
const PARALLEL_SINE = 1e-9;

function orientedPlaneOf(
  kernel: RemusKernel,
  face: number
): OrientedPlane | null {
  try {
    const raw = kernel.getFaceNormal(face);
    const normal = normalized({
      x: Number(raw[0]),
      y: Number(raw[1]),
      z: Number(raw[2])
    });
    const point = faceVertexCentroid(kernel, face);
    if (
      !normal ||
      !point ||
      ![normal.x, normal.y, normal.z, point.x, point.y, point.z].every(
        Number.isFinite
      )
    )
      return null;
    return { normal, point };
  } catch {
    return null;
  }
}

function liesOnPlane(face: OrientedPlane, normal: Vec3, point: Vec3): boolean {
  return (
    length(cross(face.normal, normal)) <= PARALLEL_SINE &&
    Math.abs(dot(normal, subtract(face.point, point))) <=
      GEOMETRY_LINEAR_TOLERANCE
  );
}

/**
 * A source face's reference when it is evidence about that face: its stored
 * hash is its own witness's, the witness is the face's, and no other face in
 * the source carries the same identity.
 */
function verifiedSourceFace(
  source: RemusLineageState,
  handle: number,
  witness: FaceWitnessV1 | undefined
): FaceTopologyReferenceV5 | null {
  const reference = source.faceReferences.get(handle);
  if (
    !reference ||
    !witness ||
    reference.currentHash !==
      topologyHashOfWitness('face', reference.witness) ||
    !topologyWitnessesEqual('face', reference.witness, witness)
  )
    return null;
  let count = 0;
  for (const other of source.faceReferences.values()) {
    if (
      other.producingFeatureId === reference.producingFeatureId &&
      other.lineageName === reference.lineageName
    )
      count += 1;
  }
  return count === 1 ? reference : null;
}

function withoutFaces(
  source: RemusLineageState,
  handles: ReadonlySet<number>
): RemusLineageState {
  return {
    faceReferences: new Map(
      [...source.faceReferences].filter(([handle]) => !handles.has(handle))
    ),
    edgeReferences: new Map(),
    diagnostics: []
  };
}

function identityOf(reference: FaceTopologyReferenceV5): string {
  return JSON.stringify([reference.producingFeatureId, reference.lineageName]);
}

/**
 * Of several candidate carriers, the one result face that lies on exactly
 * one of them, or null. Any second match — a face on another candidate, or
 * two faces on the same one — leaves the face unnamed.
 */
function uniqueFaceOn(
  planes: ReadonlyMap<number, OrientedPlane>,
  carriers: readonly { normal: Vec3; point: Vec3 }[]
): number | null {
  const matches = new Set<number>();
  for (const carrier of carriers) {
    for (const [handle, plane] of planes) {
      if (liesOnPlane(plane, carrier.normal, carrier.point))
        matches.add(handle);
    }
  }
  return matches.size === 1 ? [...matches][0]! : null;
}

/**
 * Every planar result face, measured, or null when any one cannot be: an
 * unmeasured face may lie on a constructed carrier, so a match that looks
 * unique among the others proves nothing.
 */
function resultPlanes(
  kernel: RemusKernel,
  candidates: readonly { handle: number; kind: string; witness: unknown }[]
): Map<number, OrientedPlane> | null {
  const planes = new Map<number, OrientedPlane>();
  for (const candidate of candidates) {
    if (
      candidate.kind !== 'face' ||
      (candidate.witness as FaceWitnessV1).surfaceType !== 'plane'
    )
      continue;
    const plane = orientedPlaneOf(kernel, candidate.handle);
    if (!plane) return null;
    planes.set(candidate.handle, plane);
  }
  return planes;
}

/** A plane carrier: a normal (either sense) and a point on it. */
interface Carrier {
  normal: Vec3;
  point: Vec3;
}

function sameCarrier(left: Carrier, right: Carrier): boolean {
  return liesOnPlane(left, right.normal, right.point);
}

/**
 * Whether a source face other than `handle` — named or not — could produce a
 * result face on one of `carriers`. A constructed name is evidence only when
 * its source alone can land there: if a coplanar unnamed patch could too, an
 * upstream edit that removes the named patch's result while the other one
 * survives would hand the name to the wrong face, and a saved reference
 * would bind to it instead of refusing.
 */
function contested(
  handle: number,
  carriers: readonly Carrier[],
  claims: ReadonlyMap<number, readonly Carrier[]>
): boolean {
  for (const [other, claimed] of claims) {
    if (other === handle) continue;
    if (claimed.some((claim) => carriers.some((c) => sameCarrier(claim, c))))
      return true;
  }
  return false;
}

/** Every planar source face, measured once, named or not. */
function sourcePlanes(
  kernel: RemusKernel,
  witnesses: ReadonlyMap<number, FaceWitnessV1>
): Map<number, OrientedPlane> | null {
  const planes = new Map<number, OrientedPlane>();
  for (const [handle, witness] of witnesses) {
    if (witness.surfaceType !== 'plane') continue;
    const plane = orientedPlaneOf(kernel, handle);
    // A planar face that cannot be measured could land anywhere.
    if (!plane) return null;
    planes.set(handle, plane);
  }
  return planes;
}

/**
 * Shell: the faces the shell kept outside carry their identity by exact
 * witness or unique carrier, as a hole's do. Two kinds of face are new, and
 * take a name the shell owns only when one result face alone lies on the
 * carrier the operation constructs for it:
 *
 * - `shell.face.rim.<source>`: the band left on an opening face's plane;
 * - `shell.face.inner.<source>`: the wall one thickness inside a kept planar
 *   face. The side is not assumed — both offsets are tried, and a face on
 *   either one, or two faces, leave the wall unnamed.
 *
 * Neither is named when another source face, named or not, could land on
 * the same carrier (`contested`).
 *
 * Edges between two named faces then take boundary roles, so a later fillet
 * or chamfer on a shelled body follows an upstream dimension edit by name
 * instead of by a geometry hash the edit moves.
 */
export function shellLineage(
  kernel: RemusKernel,
  sourceSolid: number,
  resultSolid: number,
  source: RemusLineageState | undefined,
  producer: FeatureId,
  openingFaces: readonly number[],
  thickness: number
): RemusLineageState | null {
  if (
    !source ||
    !(Math.abs(thickness) > GEOMETRY_LINEAR_TOLERANCE) ||
    overLineageFaceLimit(kernel, sourceSolid, resultSolid)
  )
    return null;
  const openings = new Set(openingFaces);
  const carried = carryAnalyticFaces(
    kernel,
    sourceSolid,
    resultSolid,
    withoutFaces(source, openings)
  );
  const sourceWitnesses = new Map(
    topologyCandidatesForSolid(kernel, sourceSolid)
      .filter((c) => c.kind === 'face')
      .map((c) => [c.handle, c.witness as FaceWitnessV1])
  );
  const candidates = topologyCandidatesForSolid(kernel, resultSolid);
  // Every planar face counts against uniqueness, named or not; only an
  // unnamed one can take the constructed name.
  const planes = resultPlanes(kernel, candidates);
  const assignments: RemusSemanticAssignment[] = [];
  // An unmeasurable source or result plane could sit on any carrier: name
  // nothing new, but still publish what was carried.
  const measured = sourcePlanes(kernel, sourceWitnesses);
  // What each planar source face can become: an opening leaves a rim on
  // its own plane; a kept face stays on its plane and may grow a wall one
  // thickness to either side.
  const constructed = new Map<number, Carrier[]>();
  const claims = new Map<number, Carrier[]>();
  for (const [handle, plane] of measured ?? []) {
    const built = openings.has(handle)
      ? [plane]
      : [-thickness, thickness].map((step) => ({
          normal: plane.normal,
          point: add(plane.point, scale(plane.normal, step))
        }));
    constructed.set(handle, built);
    claims.set(handle, openings.has(handle) ? built : [plane, ...built]);
  }
  for (const handle of measured && planes ? source.faceReferences.keys() : []) {
    const witness = sourceWitnesses.get(handle);
    if (witness?.surfaceType !== 'plane') continue;
    const reference = verifiedSourceFace(source, handle, witness);
    const carriers = reference ? constructed.get(handle) : undefined;
    if (!reference || !carriers || contested(handle, carriers, claims))
      continue;
    const opening = openings.has(handle);
    const face = planes ? uniqueFaceOn(planes, carriers) : null;
    if (face === null || carried.faceReferences.has(face)) continue;
    const candidate = candidates.find(
      (c) => c.kind === 'face' && c.handle === face
    );
    if (!candidate) continue;
    assignments.push({
      ...candidate,
      lineageName: `shell.face.${opening ? 'rim' : 'inner'}.${identityOf(reference)}`
    });
  }
  return withBoundaryEdgeLineage(
    kernel,
    resultSolid,
    producer,
    mergeRemusLineageStates([
      createRemusSemanticLineage(producer, 'boolean', assignments),
      carried
    ])
  );
}

/**
 * Draft: undrafted faces carry their identity by exact witness or unique
 * carrier. A drafted planar face perpendicular to the pull direction turns
 * about its hinge — the line where it meets the neutral plane — by the draft
 * angle, toward or away from the pull. It takes `draft.face.<source>` only
 * when exactly one result face lies on either of those two constructed
 * carriers, and no other source face could land on either. A drafted
 * planar face the pull is not perpendicular to has no predictable carrier,
 * so its presence leaves every drafted face unnamed.
 */
export function draftLineage(
  kernel: RemusKernel,
  sourceSolid: number,
  resultSolid: number,
  source: RemusLineageState | undefined,
  producer: FeatureId,
  draftedFaces: readonly number[],
  pullDirection: Vec3,
  neutralPoint: Vec3,
  angleDegrees: number
): RemusLineageState | null {
  const pull = normalized(pullDirection);
  const angle = (angleDegrees * Math.PI) / 180;
  if (
    !source ||
    !pull ||
    !Number.isFinite(angle) ||
    angle === 0 ||
    overLineageFaceLimit(kernel, sourceSolid, resultSolid)
  )
    return null;
  const drafted = new Set(draftedFaces);
  const carried = carryAnalyticFaces(
    kernel,
    sourceSolid,
    resultSolid,
    withoutFaces(source, drafted)
  );
  const sourceWitnesses = new Map(
    topologyCandidatesForSolid(kernel, sourceSolid)
      .filter((c) => c.kind === 'face')
      .map((c) => [c.handle, c.witness as FaceWitnessV1])
  );
  const candidates = topologyCandidatesForSolid(kernel, resultSolid);
  // Every planar face counts against uniqueness, named or not; only an
  // unnamed one can take the constructed name.
  const planes = resultPlanes(kernel, candidates);
  const assignments: RemusSemanticAssignment[] = [];
  // An unmeasurable source or result plane could sit on any carrier: name
  // nothing new, but still publish what was carried.
  const measured = sourcePlanes(kernel, sourceWitnesses);
  // What each planar source face can become: an undrafted face stays on its
  // plane; a drafted one turns about its hinge either way. A drafted plane
  // the pull is not perpendicular to has no carrier this can predict, so it
  // could land on any, and no drafted face is named.
  const tilted = new Map<number, Carrier[]>();
  const claims = new Map<number, Carrier[]>();
  let unpredictable = !measured || !planes;
  for (const [handle, plane] of measured ?? []) {
    if (!drafted.has(handle)) {
      claims.set(handle, [plane]);
      continue;
    }
    if (Math.abs(dot(plane.normal, pull)) > PARALLEL_SINE) {
      unpredictable = true;
      continue;
    }
    const hinge = add(
      neutralPoint,
      scale(
        plane.normal,
        dot(plane.normal, subtract(plane.point, neutralPoint))
      )
    );
    const turned = [1, -1].map((sense) => ({
      normal: add(
        scale(plane.normal, Math.cos(angle)),
        scale(pull, sense * Math.sin(angle))
      ),
      point: hinge
    }));
    tilted.set(handle, turned);
    claims.set(handle, turned);
  }
  for (const handle of unpredictable ? [] : drafted) {
    const witness = sourceWitnesses.get(handle);
    if (witness?.surfaceType !== 'plane') continue;
    const reference = verifiedSourceFace(source, handle, witness);
    const carriers = reference ? tilted.get(handle) : undefined;
    if (!reference || !carriers || contested(handle, carriers, claims))
      continue;
    const face = planes ? uniqueFaceOn(planes, carriers) : null;
    if (face === null || carried.faceReferences.has(face)) continue;
    const candidate = candidates.find(
      (c) => c.kind === 'face' && c.handle === face
    );
    if (!candidate) continue;
    assignments.push({
      ...candidate,
      lineageName: `draft.face.${identityOf(reference)}`
    });
  }
  return withBoundaryEdgeLineage(
    kernel,
    resultSolid,
    producer,
    mergeRemusLineageStates([
      createRemusSemanticLineage(producer, 'boolean', assignments),
      carried
    ])
  );
}

/**
 * M02: names the faces a feature added to a body, after their exact
 * witness: `<prefix>.w<128-bit witness name>`. Only a face `state` left
 * unnamed whose surface the body before had no face on is the feature's own
 * (a face of the body the feature trimmed keeps its carrier and stays
 * unnamed); a cone, torus or sphere is read by its exact surface, as
 * `carryAnalyticFaces` reads one. A face whose surface cannot be read, or
 * whose witness another face of the result shares, stays unnamed too, and
 * an edit that reshapes a face renames it, so a reference to one never moves
 * to another.
 */
export function nameAddedFaces(
  kernel: RemusKernel,
  before: number,
  solid: number,
  state: RemusLineageState,
  producer: FeatureId,
  prefix: string
): void {
  const faces = (handle: number) =>
    topologyCandidatesForSolid(kernel, handle).filter(
      (candidate) => candidate.kind === 'face'
    );
  const witnessOf = (candidate: { witness: unknown }) =>
    candidate.witness as FaceWitnessV1;
  // A curved face with no analytic witness term is read by its exact
  // surface; one that cannot be read leaves its kind unprovable.
  const curvedKey = (candidate: { handle: number; witness: unknown }) =>
    CURVED_CARRIERS.has(witnessOf(candidate).surfaceType) &&
    witnessOf(candidate).analytic.kind === 'none'
      ? curvedCarrierKey(kernel, candidate.handle)
      : null;
  const earlier = faces(before);
  const earlierCarriers = earlier.map((c) => witnessOf(c).analytic);
  const earlierCurved = new Set(
    earlier.map((c) => curvedKey(c)).filter((key) => key !== null)
  );
  const unreadCurved = new Set(
    earlier
      .filter(
        (c) =>
          CURVED_CARRIERS.has(witnessOf(c).surfaceType) &&
          witnessOf(c).analytic.kind === 'none' &&
          curvedKey(c) === null
      )
      .map((c) => witnessOf(c).surfaceType)
  );
  const after = faces(solid);
  // Where each vertex stands, to a micron, in a fixed order: two trims of
  // one surface with the same perimeter and centre still differ here.
  const cornersOf = (face: number) =>
    Array.from(kernel.getFaceVertices(face), (vertex) =>
      Array.from(kernel.getVertexPosition(vertex), (value) =>
        Math.round(value * 1e6)
      ).join(',')
    )
      .sort()
      .join(';');
  const names = new Map(
    after.map((candidate) => [
      candidate.handle,
      faceWitnessName(witnessOf(candidate), cornersOf(candidate.handle))
    ])
  );
  const nameOf = (candidate: (typeof after)[number]) =>
    names.get(candidate.handle)!;
  const counts = new Map<string, number>();
  for (const candidate of after) {
    counts.set(nameOf(candidate), (counts.get(nameOf(candidate)) ?? 0) + 1);
  }
  const assignments: RemusSemanticAssignment[] = [];
  for (const candidate of after) {
    if (state.faceReferences.has(candidate.handle)) continue;
    const witness = witnessOf(candidate);
    if (witness.analytic.kind === 'none') {
      if (!CURVED_CARRIERS.has(witness.surfaceType)) continue;
      if (unreadCurved.has(witness.surfaceType)) continue;
      const key = curvedKey(candidate);
      if (key === null || earlierCurved.has(key)) continue;
    } else if (
      earlierCarriers.some((other) =>
        sameAnalyticCarrier(other, witness.analytic)
      )
    ) {
      continue;
    }
    const name = nameOf(candidate);
    if (counts.get(name) !== 1) continue;
    assignments.push({ ...candidate, lineageName: `${prefix}.w${name}` });
  }
  if (assignments.length === 0) return;
  const proven = createRemusSemanticLineage(producer, 'boolean', assignments);
  for (const [handle, reference] of proven.faceReferences)
    state.faceReferences.set(handle, reference);
}
