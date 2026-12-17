import { findFeature, listFeaturesInOrder } from '@openzcad/document-core';
import { geometryTolerance } from '@openzcad/geometry';
import { supportsBlendGroupEdits } from '../kernelBuild';
import { ownEntry } from '@openzcad/shared';
import type {
  DerivedBodyRepresentation,
  BodyId,
  DirectEditOperation,
  FaceGeometry,
  FaceTopology,
  FaceTopologyReferenceV5,
  FeatureNode,
  FeatureId,
  GeometryReadyState,
  ProjectDocument,
  TopologySelection,
  Vector3
} from '@openzcad/shared';

const FILLET_FACE_LINEAGE_PREFIX = 'modifier.fillet.face.band-between.';

/** Re-edit only an inferred network's own latest resize, retaining its pins.
 * An isolated band or downstream feature keeps ordinary append history.
 */
export function revisableBlendResize(
  document: ProjectDocument,
  bodyId: string,
  featureId: string | undefined,
  reference:
    | Pick<FaceTopologyReferenceV5, 'producingFeatureId' | 'lineageName'>
    | undefined
): {
  featureId: FeatureId;
  operation: Extract<DirectEditOperation, { kind: 'resize-blend' }>;
} | null {
  const feature = listFeaturesInOrder(document).at(-1);
  const bands = ownEntry(
    document.derived.bodyRepresentations,
    bodyId as BodyId
  )?.topology?.faces.filter((f) => f.geometry?.featureType === 'blend');
  return (bands?.length ?? 0) > 1 &&
    reference?.lineageName === 'direct-edit.resize-blend.band' &&
    reference.producingFeatureId === featureId &&
    featureId &&
    feature?.featureId === featureId &&
    feature.data.featureKind === 'direct-edit' &&
    feature.data.targetBodyId === bodyId &&
    feature.data.operation.kind === 'resize-blend' &&
    feature.data.operation.surfaceClass === 'cylinder'
    ? { featureId: feature.featureId, operation: feature.data.operation }
    : null;
}

function length(vector: Vector3): number {
  return Math.hypot(vector.x, vector.y, vector.z);
}

function normalized(vector: Vector3): Vector3 | null {
  const magnitude = length(vector);
  if (
    !Number.isFinite(magnitude) ||
    magnitude <= geometryTolerance(magnitude)
  ) {
    return null;
  }
  return {
    x: vector.x / magnitude,
    y: vector.y / magnitude,
    z: vector.z / magnitude
  };
}

function subtract(left: Vector3, right: Vector3): Vector3 {
  return {
    x: left.x - right.x,
    y: left.y - right.y,
    z: left.z - right.z
  };
}

function addScaled(point: Vector3, direction: Vector3, scale: number): Vector3 {
  return {
    x: point.x + direction.x * scale,
    y: point.y + direction.y * scale,
    z: point.z + direction.z * scale
  };
}

function dot(left: Vector3, right: Vector3): number {
  return left.x * right.x + left.y * right.y + left.z * right.z;
}

/** A point's distance from the line through `axisPoint` along `axisDirection`. */
export function distanceToAxis(
  point: Vector3,
  axisPoint: Vector3,
  axisDirection: Vector3
): number {
  const axis = normalized(axisDirection);
  if (!axis) {
    return Infinity;
  }
  const offset = subtract(point, axisPoint);
  return length(subtract(point, addScaled(axisPoint, axis, dot(offset, axis))));
}

function hasFilletFaceEvolutionLineage(face: FaceTopology): boolean {
  const reference = face.reference;
  return Boolean(
    reference &&
    reference.lineageName.startsWith(FILLET_FACE_LINEAGE_PREFIX) &&
    reference.lineageName.length > FILLET_FACE_LINEAGE_PREFIX.length
  );
}

function hasSameLineage(left: FaceTopology, right: FaceTopology): boolean {
  return Boolean(
    left.reference &&
    right.reference &&
    left.reference.producingFeatureId === right.reference.producingFeatureId &&
    left.reference.lineageName === right.reference.lineageName
  );
}

/** A blend is editable only when one evolution identity names a live Fillet. */
export function editableFilletFeature(
  document: ProjectDocument,
  face: FaceTopology,
  faces: readonly FaceTopology[]
): FeatureNode | null {
  const producingFeatureId = face.reference?.producingFeatureId;
  if (
    face.geometry?.featureType !== 'blend' ||
    face.geometry.blendRadius === undefined ||
    !Number.isFinite(face.geometry.blendRadius) ||
    face.geometry.blendRadius <= 0 ||
    !producingFeatureId ||
    !hasFilletFaceEvolutionLineage(face) ||
    faces.filter((candidate) => hasSameLineage(candidate, face)).length !== 1
  ) {
    return null;
  }
  const feature = findFeature(document, producingFeatureId);
  return feature?.data.featureKind === 'fillet' ? feature : null;
}

/**
 * The imported-body defeature fallback is honest only when removing this
 * blend leaves the kernel's currently supported all-planar face set.
 */
export function canRemoveImportedBlendFace(
  body: DerivedBodyRepresentation,
  face: FaceTopology
): boolean {
  return (
    body.source === 'imported-step' &&
    face.geometry?.featureType === 'blend' &&
    (body.topology?.faces ?? []).every(
      (candidate) =>
        candidate.topologyId === face.topologyId ||
        candidate.geometry?.surfaceType === 'plane'
    )
  );
}

export const IMPORTED_BLEND_REMOVABLE_NOTICE =
  'Imported blend: the radius is read-only. Remove it, then add a native Fillet. Undo restores it.';

export const IMPORTED_BLEND_READ_ONLY_NOTICE =
  'Imported blend: the radius is read-only. Recreate it as a native Fillet to edit it.';

export const IMPORTED_BLEND_EDITABLE_NOTICE =
  'The exact kernel can resize this imported blend. Unsupported shapes are refused.';

export interface ImportedBlendSnapshot {
  surfaceClass: 'torus' | 'cylinder';
  radius: number;
  center: Vector3;
  axis: Vector3;
}

/** Exact carrier data required by the replayable imported-blend edit. */
export function importedBlendSnapshot(
  face: FaceTopology
): ImportedBlendSnapshot | null {
  const geometry = face.geometry;
  if (
    geometry?.featureType !== 'blend' ||
    geometry.blendRadius === undefined ||
    !Number.isFinite(geometry.blendRadius) ||
    geometry.blendRadius <= 0
  ) {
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
      center: addScaled(
        geometry.axisStart,
        subtract(geometry.axisEnd, geometry.axisStart),
        0.5
      ),
      axis
    };
  }
  return null;
}

/** A measured native band may be edited locally without inventing Fillet lineage.
 * Older kernels retain their verified native-feature gate; imported bands keep
 * their existing exact direct-edit path and its fail-closed validation.
 */
export function directBlendSnapshot(
  body: Pick<DerivedBodyRepresentation, 'source'>,
  face: FaceTopology,
  kernelVersion: string
): ImportedBlendSnapshot | null {
  return body.source === 'imported-step' ||
    supportsBlendGroupEdits(kernelVersion)
    ? importedBlendSnapshot(face)
    : null;
}

function sameBlendCarrier(
  left: ImportedBlendSnapshot,
  right: ImportedBlendSnapshot
): boolean {
  const tolerance = Math.max(left.radius * 1e-5, 1e-6);
  return (
    left.surfaceClass === right.surfaceClass &&
    Math.abs(left.radius - right.radius) <= tolerance &&
    Math.abs(dot(left.axis, right.axis)) >= 1 - 1e-6 &&
    (left.surfaceClass === 'torus'
      ? length(subtract(left.center, right.center)) <= tolerance
      : distanceToAxis(left.center, right.center, right.axis) <= tolerance)
  );
}

/**
 * The distinct analytic blend carriers on a body, in face order. A band the
 * kernel split across several faces is one carrier, removed once.
 */
export function importedBlendCarriers(
  faces: readonly FaceTopology[]
): ImportedBlendSnapshot[] {
  const carriers: ImportedBlendSnapshot[] = [];
  for (const face of faces) {
    const snapshot = importedBlendSnapshot(face);
    if (
      snapshot &&
      !carriers.some((carrier) => sameBlendCarrier(carrier, snapshot))
    ) {
      carriers.push(snapshot);
    }
  }
  return carriers;
}

/** Re-select a resized imported band by analytic carrier identity, never hash. */
export function resolveImportedBlendFace(
  faces: readonly FaceTopology[],
  source: FaceTopology,
  directEditFeatureId?: string
): FaceTopology | null {
  const snapshot = importedBlendSnapshot(source);
  const carrierMatches = (face: FaceTopology): boolean => {
    const candidate = importedBlendSnapshot(face);
    if (
      !snapshot ||
      !candidate ||
      candidate.surfaceClass !== snapshot.surfaceClass
    ) {
      return false;
    }
    const tolerance = Math.max(snapshot.radius * 1e-5, 1e-6);
    return (
      (snapshot.surfaceClass === 'torus'
        ? length(subtract(candidate.center, snapshot.center)) <= tolerance
        : distanceToAxis(candidate.center, snapshot.center, snapshot.axis) <=
            tolerance &&
          distanceToAxis(snapshot.center, candidate.center, candidate.axis) <=
            tolerance) &&
      Math.abs(dot(candidate.axis, snapshot.axis)) >= 1 - 1e-6
    );
  };
  if (directEditFeatureId) {
    const lineageMatches = faces.filter(
      (face) =>
        face.geometry?.featureType === 'blend' &&
        face.geometry.blendRadius !== undefined &&
        (face.reference?.lineageName === 'direct-edit.resize-blend.band' ||
          face.reference?.lineageName?.startsWith(
            'direct-edit.resize-blend.band.'
          )) &&
        (String(face.reference.producingFeatureId) === directEditFeatureId ||
          source.reference?.lineageName === face.reference.lineageName)
    );
    const carrierLineageMatches = lineageMatches.filter(carrierMatches);
    if (carrierLineageMatches.length === 1) {
      return carrierLineageMatches[0]!;
    }
    if (lineageMatches.length === 1) {
      return lineageMatches[0]!;
    }
  }
  if (!snapshot) {
    return null;
  }
  const matches = faces.filter(carrierMatches);
  return matches.length === 1 ? matches[0]! : null;
}

/** Actionable copy for an imported blend without inventing feature history. */
export function importedBlendEditNotice(
  body: DerivedBodyRepresentation,
  face: FaceTopology
): string | null {
  if (
    body.source !== 'imported-step' ||
    face.geometry?.featureType !== 'blend' ||
    face.geometry.blendRadius === undefined
  ) {
    return null;
  }
  if (importedBlendSnapshot(face)) {
    return IMPORTED_BLEND_EDITABLE_NOTICE;
  }
  return canRemoveImportedBlendFace(body, face)
    ? IMPORTED_BLEND_REMOVABLE_NOTICE
    : IMPORTED_BLEND_READ_ONLY_NOTICE;
}

/** Exact analytic radial direction for the on-face fillet handle. */
export function blendRadialDirection(
  geometry: FaceGeometry,
  point: Vector3,
  fallback: Vector3
): Vector3 | null {
  if (
    geometry.surfaceType === 'torus' &&
    geometry.torusCenter &&
    geometry.axis &&
    geometry.majorRadius !== undefined
  ) {
    const axis = normalized(geometry.axis);
    if (axis) {
      const fromCenter = subtract(point, geometry.torusCenter);
      const inRingPlane = addScaled(fromCenter, axis, -dot(fromCenter, axis));
      const ringDirection = normalized(inRingPlane);
      if (ringDirection) {
        const tubeCenter = addScaled(
          geometry.torusCenter,
          ringDirection,
          geometry.majorRadius
        );
        const radial = normalized(subtract(point, tubeCenter));
        if (radial) {
          return radial;
        }
      }
    }
  }
  if (
    geometry.surfaceType === 'cylinder' &&
    geometry.axisStart &&
    geometry.axisEnd
  ) {
    const axis = normalized(subtract(geometry.axisEnd, geometry.axisStart));
    if (axis) {
      const fromStart = subtract(point, geometry.axisStart);
      const onAxis = addScaled(geometry.axisStart, axis, dot(fromStart, axis));
      const radial = normalized(subtract(point, onAxis));
      if (radial) {
        return radial;
      }
    }
  }
  return normalized(fallback);
}

/**
 * Where a picked fillet's arrow stands and how it moves: the same pull the
 * arrow on a sharp edge gives (`edgePullPlacement`), read from the blend
 * itself.
 *
 * The arrow stands on the bisector of the corner the fillet rounds, out past
 * the sharp corner it replaced, and is pulled away from the material to grow
 * the radius: it stands `value · reach` from that corner, so at rest it sits
 * the radius off it, and the dashed leader runs from the middle of the arc to
 * the arrow. The radial line under the pick (the old frame) faces the camera
 * wherever the pick could see the face, so a pixel of drag read as a large
 * jump in radius and the double-headed arrow gave no hint which way grew it.
 */
export interface BlendPullPlacement {
  /** The sharp corner the fillet replaced, in the pick's cross-section. */
  origin: Vector3;
  /** Unit direction the hand pulls to grow the radius. */
  direction: Vector3;
  /**
   * Signed travel of the arc's middle along `direction` per unit radius:
   * negative on an outside fillet, which eats into the material.
   */
  travel: number;
  /** The arrow's travel along `direction` per unit radius. */
  reach: number;
}

/** Beyond this, a nearly flat blend puts its corner too far out to read. */
const MAX_BLEND_PULL_TRAVEL = 8;

const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };

interface BlendSection {
  /** The arc's centre in the pick's cross-section. */
  center: Vector3;
  /** Unit radial at the pick, and the axis that, with it, spans the plane. */
  radial: Vector3;
  across: Vector3;
  /** The arc's radius. */
  radius: number;
  /** A vertex's angle about its own cross-section's centre, from `radial`. */
  angleOf(vertex: Vector3): number | null;
}

function cross(left: Vector3, right: Vector3): Vector3 {
  return {
    x: left.y * right.z - left.z * right.y,
    y: left.z * right.x - left.x * right.z,
    z: left.x * right.y - left.y * right.x
  };
}

/** Some unit direction square to `axis`. */
function perpendicular(axis: Vector3): Vector3 | null {
  return normalized(
    cross(
      axis,
      Math.abs(axis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }
    )
  );
}

/**
 * The pick only seeds the section's frame: the arc's span and middle are
 * read from the mesh. A pick carried over a commit can land on the new
 * blend's axis (or tube circle), where it names no radial; any square
 * direction then serves.
 */
function blendSection(
  geometry: FaceGeometry,
  point: Vector3
): BlendSection | null {
  const radius = geometry.blendRadius;
  if (radius === undefined || !Number.isFinite(radius) || radius <= 0) {
    return null;
  }
  if (
    geometry.surfaceType === 'cylinder' &&
    geometry.axisStart &&
    geometry.axisEnd
  ) {
    const axisStart = geometry.axisStart;
    const axis = normalized(subtract(geometry.axisEnd, axisStart));
    if (!axis) return null;
    const onAxis = (vertex: Vector3) =>
      addScaled(axisStart, axis, dot(subtract(vertex, axisStart), axis));
    const center = onAxis(point);
    const radial = normalized(subtract(point, center)) ?? perpendicular(axis);
    if (!radial) return null;
    const across = cross(axis, radial);
    return {
      center,
      radial,
      across,
      radius,
      angleOf(vertex) {
        const offset = subtract(vertex, onAxis(vertex));
        return length(offset) > 0
          ? Math.atan2(dot(offset, across), dot(offset, radial))
          : null;
      }
    };
  }
  if (
    geometry.surfaceType === 'torus' &&
    geometry.torusCenter &&
    geometry.axis &&
    geometry.majorRadius !== undefined
  ) {
    const torusCenter = geometry.torusCenter;
    const majorRadius = geometry.majorRadius;
    const axis = normalized(geometry.axis);
    if (!axis) return null;
    // Each vertex's own meridian: its ring direction and the axis. Angles
    // measured in the meridian carry over to the pick's, the tube being the
    // same circle swept round.
    const meridian = (vertex: Vector3) => {
      const fromCenter = subtract(vertex, torusCenter);
      const ring = normalized(
        addScaled(fromCenter, axis, -dot(fromCenter, axis))
      );
      return ring
        ? { ring, tube: addScaled(torusCenter, ring, majorRadius) }
        : null;
    };
    const fallbackRing = perpendicular(axis);
    const picked =
      meridian(point) ??
      (fallbackRing
        ? {
            ring: fallbackRing,
            tube: addScaled(torusCenter, fallbackRing, majorRadius)
          }
        : null);
    if (!picked) return null;
    const offset = subtract(point, picked.tube);
    const radial = normalized(offset) ?? picked.ring;
    const pickAngle = Math.atan2(dot(radial, axis), dot(radial, picked.ring));
    // `across` turns the way the angle grows from the pick.
    const across = addScaled(
      addScaled(ORIGIN, picked.ring, -Math.sin(pickAngle)),
      axis,
      Math.cos(pickAngle)
    );
    return {
      center: picked.tube,
      radial,
      across,
      radius,
      angleOf(vertex) {
        const frame = meridian(vertex);
        if (!frame) return null;
        const local = subtract(vertex, frame.tube);
        return Math.atan2(dot(local, axis), dot(local, frame.ring)) - pickAngle;
      }
    };
  }
  return null;
}

/**
 * Pure. See {@link BlendPullPlacement}. The arc's span is read from the
 * face's display mesh, whose vertices lie on the exact surface: its end
 * vertices sit on the two tangent lines. Null, for the caller to keep the
 * radial frame, on a surface it cannot section, an arc it cannot span, or a
 * blend nearly flat enough to put its corner out of reach.
 */
export function blendPullPlacement(
  geometry: FaceGeometry,
  mesh: { vertices: ArrayLike<number>; indices: ArrayLike<number> },
  face: Pick<FaceTopology, 'triangleStart' | 'triangleCount'>,
  point: Vector3,
  normal: Vector3
): BlendPullPlacement | null {
  const section = blendSection(geometry, point);
  if (!section) return null;
  let low = Infinity;
  let high = -Infinity;
  let reference: number | null = null;
  const end = Math.min(
    (face.triangleStart + face.triangleCount) * 3,
    mesh.indices.length
  );
  for (let slot = face.triangleStart * 3; slot < end; slot += 1) {
    const index = mesh.indices[slot]!;
    const vertex = {
      x: mesh.vertices[index * 3]!,
      y: mesh.vertices[index * 3 + 1]!,
      z: mesh.vertices[index * 3 + 2]!
    };
    const raw = section.angleOf(vertex);
    if (raw === null || !Number.isFinite(raw)) continue;
    // About a vertex of the arc itself: an arc under a half turn unwraps
    // into one run either side of it. Not about the pick, which after a
    // commit is the old blend's and may lie off the new arc altogether.
    reference ??= raw;
    const turn = raw - reference;
    const angle = reference + Math.atan2(Math.sin(turn), Math.cos(turn));
    low = Math.min(low, angle);
    high = Math.max(high, angle);
  }
  const span = high - low;
  if (!Number.isFinite(span) || span < 1e-3 || span >= Math.PI) return null;
  const half = span / 2;
  // θ/2 off a corner whose faces turn θ: the arc's middle sits r/cos − r in
  // from the corner along the bisector.
  const travel = 1 / Math.cos(half) - 1;
  if (!Number.isFinite(travel) || travel > MAX_BLEND_PULL_TRAVEL) return null;
  const middleAngle = (low + high) / 2;
  const middle = normalized(
    addScaled(
      addScaled(ORIGIN, section.radial, Math.cos(middleAngle)),
      section.across,
      Math.sin(middleAngle)
    )
  );
  if (!middle) return null;
  const corner = addScaled(
    section.center,
    middle,
    section.radius / Math.cos(half)
  );
  // Outward normal leaning with the arc's middle: the arc's centre is in the
  // material, an outside corner. Otherwise it stands in the air of an inside
  // one. Read against the middle rather than the radial under the pick: the
  // pick and its normal may be the old blend's, carried over a commit that
  // moved the centre (a shrink takes it past the old pick), while a blend
  // stays outside or inside and every normal on its arc leans the same way.
  const convex = dot(normal, middle) >= 0;
  return {
    origin: corner,
    direction: convex ? middle : { x: -middle.x, y: -middle.y, z: -middle.z },
    travel: convex ? -travel : travel,
    reach: convex ? 1 : Math.max(1, travel)
  };
}

/** {@link blendPullPlacement} for a face target's `blendPull`, or nothing. */
export function blendPullFields(
  geometry: FaceGeometry | undefined,
  body:
    | { mesh: { vertices: ArrayLike<number>; indices: ArrayLike<number> } }
    | undefined,
  face: Pick<FaceTopology, 'triangleStart' | 'triangleCount'> | undefined,
  point: Vector3,
  normal: Vector3
): {
  blendPull?: {
    origin: [number, number, number];
    direction: [number, number, number];
    reach: number;
  };
} {
  const pull =
    geometry && body && face
      ? blendPullPlacement(geometry, body.mesh, face, point, normal)
      : null;
  return pull
    ? {
        blendPull: {
          origin: [pull.origin.x, pull.origin.y, pull.origin.z],
          direction: [pull.direction.x, pull.direction.y, pull.direction.z],
          reach: pull.reach
        }
      }
    : {};
}

/**
 * Re-resolves a changed fillet face by its exact evolution identity. Hashes,
 * carrier type, and geometric proximity are deliberately not fallbacks: a
 * missing or duplicate identity leaves the edit unarmed.
 */
export function resolveFilletBlendFace(
  faces: readonly FaceTopology[],
  source: FaceTopology
): FaceTopology | null {
  if (!hasFilletFaceEvolutionLineage(source)) {
    return null;
  }
  const matches = faces.filter(
    (face) =>
      face.geometry?.featureType === 'blend' &&
      face.geometry.blendRadius !== undefined &&
      Number.isFinite(face.geometry.blendRadius) &&
      face.geometry.blendRadius > 0 &&
      hasSameLineage(face, source)
  );
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Computes creation-only cyan faces once, when an exact preview publishes —
 * a completed rebuild or a drag frame's geometry alike.
 */
export function newBlendFaceSelections(
  base: ProjectDocument,
  preview: Pick<GeometryReadyState, 'bodyRepresentations'>
): TopologySelection[] {
  const baseHashes = new Set(
    Object.values(base.derived.bodyRepresentations).flatMap((body) =>
      (body.topology?.faces ?? []).map((face) => face.hash)
    )
  );
  return Object.values(preview.bodyRepresentations).flatMap((body) =>
    body.consumed
      ? []
      : (body.topology?.faces ?? []).flatMap((face) =>
          face.geometry?.featureType === 'blend' && !baseHashes.has(face.hash)
            ? [
                {
                  bodyId: body.bodyId,
                  kind: 'face' as const,
                  topologyId: face.topologyId,
                  hash: face.hash,
                  ...(face.reference ? { reference: face.reference } : {})
                }
              ]
            : []
        )
  );
}
