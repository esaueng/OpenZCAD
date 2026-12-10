import type {
  DerivedBodyRepresentation,
  FaceTopology,
  Vector3
} from '@openzcad/shared';
import type {
  BorePreviewProfile,
  CylinderPreviewProfile
} from '@openzcad/viewport';
import { geometryTolerance } from '@openzcad/geometry';

const SNAP_MIN_PIXELS = 8;
const NICE_SNAP_FACTORS = [1, 2, 5, 10] as const;

export interface CylinderRadialFrame {
  axisOrigin: Vector3;
  axisDirection: Vector3;
  radialDirection: Vector3;
  radiusAtHit: number;
  concavity: 'hole' | 'boss';
}

function length(vector: Vector3): number {
  return Math.hypot(vector.x, vector.y, vector.z);
}

function normalized(vector: Vector3): Vector3 | null {
  const magnitude = length(vector);
  return magnitude > 1e-9
    ? {
        x: vector.x / magnitude,
        y: vector.y / magnitude,
        z: vector.z / magnitude
      }
    : null;
}

function dot(left: Vector3, right: Vector3): number {
  return left.x * right.x + left.y * right.y + left.z * right.z;
}

function pointDistance(left: Vector3, right: Vector3): number {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

/**
 * Matches the immutable world-space axis of two regenerated cylindrical
 * faces. Kernel topology IDs may change when the radius changes, but the axis
 * endpoints must not; accepting reversed endpoints handles equivalent kernel
 * orientation without accepting a translated or resized axis.
 */
export function sameCylinderAxis(
  firstStart: Vector3,
  firstEnd: Vector3,
  secondStart: Vector3,
  secondEnd: Vector3,
  relativeTolerance = 1e-7
): boolean {
  const scale = Math.max(
    1,
    length(firstStart),
    length(firstEnd),
    length(secondStart),
    length(secondEnd),
    pointDistance(firstStart, firstEnd),
    pointDistance(secondStart, secondEnd)
  );
  const tolerance = scale * relativeTolerance;
  const aligned =
    pointDistance(firstStart, secondStart) <= tolerance &&
    pointDistance(firstEnd, secondEnd) <= tolerance;
  const reversed =
    pointDistance(firstStart, secondEnd) <= tolerance &&
    pointDistance(firstEnd, secondStart) <= tolerance;
  return aligned || reversed;
}

/**
 * The cylindrical face a radius edit leaves on the same axis at the new
 * radius, overlapping the source wall's span along it. Keeps selection on the
 * bore during preview frames and after commit instead of falling back to the
 * whole body. A separate band of a stepped or grooved part can share the axis
 * and radius; the overlap keeps it out. Null when no face, or more than one,
 * fits.
 */
export function findResizedCylinderFace(
  faces: readonly FaceTopology[],
  axisStart: Vector3,
  axisEnd: Vector3,
  radius: number
): FaceTopology | null {
  const axis = normalized({
    x: axisEnd.x - axisStart.x,
    y: axisEnd.y - axisStart.y,
    z: axisEnd.z - axisStart.z
  });
  if (!axis) return null;
  const scale = Math.max(1, radius, pointDistance(axisStart, axisEnd));
  const tolerance = scale * 1e-6;
  const along = (point: Vector3) =>
    dot(
      {
        x: point.x - axisStart.x,
        y: point.y - axisStart.y,
        z: point.z - axisStart.z
      },
      axis
    );
  const sourceEnd = along(axisEnd);
  const offAxis = (point: Vector3) => {
    const relative = {
      x: point.x - axisStart.x,
      y: point.y - axisStart.y,
      z: point.z - axisStart.z
    };
    const axial = dot(relative, axis);
    return Math.hypot(
      relative.x - axis.x * axial,
      relative.y - axis.y * axial,
      relative.z - axis.z * axial
    );
  };
  const matches = faces.filter((face) => {
    const geometry = face.geometry;
    if (
      geometry?.surfaceType !== 'cylinder' ||
      geometry.radius === undefined ||
      !geometry.axisStart ||
      !geometry.axisEnd ||
      Math.abs(geometry.radius - radius) > tolerance
    ) {
      return false;
    }
    const direction = normalized({
      x: geometry.axisEnd.x - geometry.axisStart.x,
      y: geometry.axisEnd.y - geometry.axisStart.y,
      z: geometry.axisEnd.z - geometry.axisStart.z
    });
    const start = along(geometry.axisStart);
    const end = along(geometry.axisEnd);
    return (
      direction !== null &&
      1 - Math.abs(dot(direction, axis)) <= 1e-9 &&
      offAxis(geometry.axisStart) <= tolerance &&
      offAxis(geometry.axisEnd) <= tolerance &&
      Math.max(Math.min(start, end), Math.min(0, sourceEnd)) <=
        Math.min(Math.max(start, end), Math.max(0, sourceEnd)) + tolerance
    );
  });
  return matches.length === 1 ? matches[0]! : null;
}

/** History can change the radius too. Restore only a unique inward wall. */
export function findHistoryBoreFace(
  body: DerivedBodyRepresentation,
  axisStart: Vector3,
  axisEnd: Vector3
): FaceTopology | null {
  const { mesh } = body;
  const vertex = (index: number): Vector3 => ({
    x: mesh.vertices[index * 3]!,
    y: mesh.vertices[index * 3 + 1]!,
    z: mesh.vertices[index * 3 + 2]!
  });
  const matches = (body.topology?.faces ?? []).filter((face) => {
    const radius = face.geometry?.radius;
    if (
      radius === undefined ||
      findResizedCylinderFace([face], axisStart, axisEnd, radius) !== face
    )
      return false;
    // Mesh winding distinguishes the bore from a coaxial outer boss, even
    // when history changes both radius and chamfer endpoints. Never re-arm a
    // deleted hole on the outside of its stock cylinder.
    for (
      let t = face.triangleStart;
      t < face.triangleStart + face.triangleCount;
      t++
    ) {
      const a = vertex(mesh.indices[t * 3]!);
      const b = vertex(mesh.indices[t * 3 + 1]!);
      const c = vertex(mesh.indices[t * 3 + 2]!);
      const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
      const normal = normalized({
        x: ab.y * ac.z - ab.z * ac.y,
        y: ab.z * ac.x - ab.x * ac.z,
        z: ab.x * ac.y - ab.y * ac.x
      });
      if (!normal) continue;
      const point = {
        x: (a.x + b.x + c.x) / 3,
        y: (a.y + b.y + c.y) / 3,
        z: (a.z + b.z + c.z) / 3
      };
      return (
        cylinderRadialFrame(point, normal, axisStart, axisEnd)?.concavity ===
        'hole'
      );
    }
    return false;
  });
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Whether scaling the whole disposable body projection is a faithful radius
 * preview. A standalone analytic cylinder has one cylindrical wall and two
 * planar caps; holes, blends, booleans, and other result bodies deliberately
 * stay on the exact-kernel preview path.
 */
export function supportsRadialCylinderPreview(
  body: DerivedBodyRepresentation | undefined,
  axisStart: Vector3,
  axisEnd: Vector3
): boolean {
  const faces = body?.topology?.faces;
  if (!faces || faces.length !== 3) {
    return false;
  }

  const axis = {
    x: axisEnd.x - axisStart.x,
    y: axisEnd.y - axisStart.y,
    z: axisEnd.z - axisStart.z
  };
  const axisLength = Math.hypot(axis.x, axis.y, axis.z);
  if (axisLength <= geometryTolerance(axisLength)) {
    return false;
  }

  let cylinderCount = 0;
  let planeCount = 0;
  for (const face of faces) {
    const geometry = face.geometry;
    if (geometry?.surfaceType === 'plane' && geometry.normal) {
      const normalLength = Math.hypot(
        geometry.normal.x,
        geometry.normal.y,
        geometry.normal.z
      );
      const parallel =
        normalLength > geometryTolerance(normalLength) &&
        1 -
          Math.abs(
            (axis.x * geometry.normal.x +
              axis.y * geometry.normal.y +
              axis.z * geometry.normal.z) /
              (axisLength * normalLength)
          ) <=
          geometryTolerance(1);
      if (!parallel) {
        return false;
      }
      planeCount += 1;
      continue;
    }
    if (
      geometry?.surfaceType === 'cylinder' &&
      geometry.axisStart &&
      geometry.axisEnd &&
      sameCylinderAxis(axisStart, axisEnd, geometry.axisStart, geometry.axisEnd)
    ) {
      cylinderCount += 1;
      continue;
    }
    return false;
  }

  return cylinderCount === 1 && planeCount === 2;
}

/**
 * Resolves the fixed cylinder axis and outward radial direction at a picked
 * point. Axis endpoints and hit points are already world-space exact-kernel
 * measurements, so this works unchanged after arbitrary body transforms.
 */
export function cylinderRadialFrame(
  hitPoint: Vector3,
  surfaceNormal: Vector3,
  axisStart: Vector3,
  axisEnd: Vector3
): CylinderRadialFrame | null {
  const axisDirection = normalized({
    x: axisEnd.x - axisStart.x,
    y: axisEnd.y - axisStart.y,
    z: axisEnd.z - axisStart.z
  });
  if (!axisDirection) {
    return null;
  }
  const fromAxisOrigin = {
    x: hitPoint.x - axisStart.x,
    y: hitPoint.y - axisStart.y,
    z: hitPoint.z - axisStart.z
  };
  const axialDistance = dot(fromAxisOrigin, axisDirection);
  const axisOrigin = {
    x: axisStart.x + axisDirection.x * axialDistance,
    y: axisStart.y + axisDirection.y * axialDistance,
    z: axisStart.z + axisDirection.z * axialDistance
  };
  const radial = {
    x: hitPoint.x - axisOrigin.x,
    y: hitPoint.y - axisOrigin.y,
    z: hitPoint.z - axisOrigin.z
  };
  const radiusAtHit = length(radial);
  const radialDirection = normalized(radial);
  if (!radialDirection) {
    return null;
  }
  return {
    axisOrigin,
    axisDirection,
    radialDirection,
    radiusAtHit,
    concavity: dot(surfaceNormal, radialDirection) < 0 ? 'hole' : 'boss'
  };
}

/** The smallest meaningful positive radius at the scale of this edit. */
export function cylinderRadiusTolerance(scale: number): number {
  return Number.isFinite(scale) ? geometryTolerance(Math.abs(scale)) : Infinity;
}

/** Which edit a cylinder radius drag produces; each has its own no-op gate. */
export type CylinderRadiusEdit =
  'through-hole' | 'cylindrical-face' | 'primitive-parameter';

/**
 * A radius that would make no edit. A through-hole resize refuses within
 * 1e-6 (or a millionth of the radius) and a direct cylindrical-face resize
 * within 1e-5 of the radius (floored at 1e-9); a guard tighter than those
 * sends a value the kernel refuses as Failed. A primitive's radius parameter
 * has no such gate and rebuilds any change, so only an equal value (to
 * rounding) is no edit there; a looser guard would swallow a real change.
 */
export function isUnchangedCylinderRadius(
  radius: number,
  sourceRadius: number,
  edit: CylinderRadiusEdit
): boolean {
  const scale = Math.abs(sourceRadius);
  const tolerance =
    edit === 'through-hole'
      ? Math.max(1e-6, scale * 1e-6)
      : edit === 'cylindrical-face'
        ? Math.max(1e-9, scale * 1e-5)
        : Math.max(1e-12, scale * 1e-12);
  return Math.abs(radius - sourceRadius) <= tolerance;
}

/**
 * Reject radii that are non-finite, inverted, or indistinguishable from zero
 * at the scale of the edit. There is deliberately no model-size ceiling:
 * exact-kernel validation decides whether a finite positive radius produces a
 * valid B-rep.
 */
export function isValidCylinderRadius(
  radius: number,
  referenceScale = radius
): boolean {
  const scale = Math.max(Math.abs(radius), Math.abs(referenceScale));
  return (
    Number.isFinite(radius) &&
    Number.isFinite(referenceScale) &&
    radius > cylinderRadiusTolerance(scale)
  );
}

/**
 * The direct-edit invariant: only radius changes. Invalid candidates are
 * withheld from preview instead of being silently replaced with an unrelated
 * fixed minimum or maximum.
 */
export function radiusFromRadialDelta(
  originalRadius: number,
  radialDelta: number
): number | null {
  if (!Number.isFinite(originalRadius) || !Number.isFinite(radialDelta)) {
    return null;
  }
  const radius = originalRadius + radialDelta;
  const editScale = Math.max(
    Math.abs(originalRadius),
    Math.abs(radialDelta),
    Math.abs(radius)
  );
  return isValidCylinderRadius(radius, editScale) ? radius : null;
}

/**
 * The radial delta a radius drag reads now, or null to leave the handle and
 * its value exactly where they stand.
 *
 * A drag the pointer's screen position places (`readsFromPointer`) answers
 * only with what the pointer names: past the radial line's vanishing point it
 * names nothing in front of the camera, and the drag holds instead of falling
 * to the press-time linear mapping, which would reach a radius the pointer
 * never named (review of #2781). Drags too foreshortened to read that way
 * keep the linear mapping.
 */
export function cylinderDragRadialDelta(drag: {
  readsFromPointer: boolean;
  pointerTravel: number | null;
  linearDelta: number;
}): number | null {
  return drag.readsFromPointer ? drag.pointerTravel : drag.linearDelta;
}

/**
 * Reads a pointer-placed radius drag against its grab. `named` is the travel
 * along the handle's radial line that the pointer names now
 * (`pointerAxisTravel` with no grab), or null past the line's vanishing
 * point. `heldDelta` is the radial delta the handle stands at now.
 *
 * The first reading that names a point fixes the grab (`grabTravel`, where
 * the pointer named less the delta the handle stood at), so taking the handle
 * never moves it. That reading is usually the press. A press past the
 * vanishing point names nothing: this happens when a handle let go far out
 * along its line is taken again while that release is checked. The drag then
 * holds the handle where it stands until a move names a point, and the grab
 * is fixed there. Before, a press that named nothing left the whole drag on
 * the press-time linear mapping, which past the vanishing point reached
 * radii the pointer never named.
 *
 * The move that fixes the grab still holds (`pointerTravel` null), as the
 * press does: the radius it names is the one the handle stands at, and
 * reading it put that radius through the drag's snap, so a handle let go
 * off the grid (Shift) jumped to it the moment the pointer came back.
 */
export function cylinderDragPointerReading(
  grabTravel: number | null,
  named: number | null,
  heldDelta: number
): { grabTravel: number | null; pointerTravel: number | null } {
  if (named === null) return { grabTravel, pointerTravel: null };
  if (grabTravel === null)
    return { grabTravel: named - heldDelta, pointerTravel: null };
  return { grabTravel, pointerTravel: named - grabTravel };
}

/**
 * Unbounded zoom-adaptive radius snapping. The generic move gizmo intentionally
 * uses a finite table, but radius editing must remain usable for cylinders
 * below 0.01 units and above 1,000,000 units.
 */
export function cylinderRadiusSnapStep(worldPerPixel: number): number {
  if (!Number.isFinite(worldPerPixel) || worldPerPixel <= 0) {
    return 1;
  }
  const minimumStep = worldPerPixel * SNAP_MIN_PIXELS;
  const magnitude = 10 ** Math.floor(Math.log10(minimumStep));
  return (
    NICE_SNAP_FACTORS.map((factor) => factor * magnitude).find(
      (candidate) => candidate >= minimumStep
    ) ?? magnitude * 10
  );
}

/**
 * Snap the dimension the chip shows, not the radius underneath it. Snapping
 * the radius to 0.02 lands a diameter drag on Ø 10.32; in diameter mode the
 * same zoom-adaptive step is taken in diameter units, so the value reads
 * Ø 10.3 rather than an odd hundredth.
 */
export function snapCylinderRadius(
  radius: number,
  worldPerPixel: number,
  mode: 'diameter' | 'radius'
): number {
  const factor = mode === 'diameter' ? 2 : 1;
  const step = cylinderRadiusSnapStep(worldPerPixel);
  return (Math.round((radius * factor) / step) * step) / factor;
}

/** Recognized round-rim profile; history eligibility is checked by the caller. */
export function cylinderPreviewProfile(
  body: DerivedBodyRepresentation | undefined
): CylinderPreviewProfile | null {
  const faces = body?.topology?.faces;
  if (!faces || faces.length < 3 || faces.length > 5) return null;
  const walls = faces.filter(
    (face) => face.geometry?.surfaceType === 'cylinder'
  );
  const wall = walls[0]?.geometry;
  if (walls.length !== 1 || !wall?.axisStart || !wall.axisEnd || !wall.radius)
    return null;
  const { axisStart, axisEnd, radius } = wall;
  const difference = {
    x: axisEnd.x - axisStart.x,
    y: axisEnd.y - axisStart.y,
    z: axisEnd.z - axisStart.z
  };
  const span = length(difference);
  const tolerance = Math.max(radius, span, 1) * 1e-6;
  const axis = normalized(difference);
  if (
    !axis ||
    !Number.isFinite(span) ||
    span <= tolerance ||
    !Number.isFinite(radius) ||
    radius <= tolerance
  )
    return null;
  let caps = 0;
  let coreRadius = radius;
  const rims = new Set<number>();
  for (const face of faces) {
    const geometry = face.geometry;
    if (geometry === wall) continue;
    if (geometry?.surfaceType === 'plane' && geometry.normal) {
      const normal = normalized(geometry.normal);
      if (!normal || Math.abs(dot(normal, axis)) < 1 - 1e-6) return null;
      caps += 1;
    } else if (
      geometry?.surfaceType === 'torus' &&
      geometry.featureType === 'blend' &&
      geometry.torusCenter &&
      geometry.majorRadius &&
      geometry.minorRadius
    ) {
      const center = {
        x: geometry.torusCenter.x - axisStart.x,
        y: geometry.torusCenter.y - axisStart.y,
        z: geometry.torusCenter.z - axisStart.z
      };
      const axial = dot(center, axis);
      const end =
        Math.abs(axial) <= tolerance
          ? 0
          : Math.abs(axial - span) <= tolerance
            ? 1
            : null;
      const radial = {
        x: center.x - axis.x * axial,
        y: center.y - axis.y * axial,
        z: center.z - axis.z * axial
      };
      if (
        end === null ||
        rims.has(end) ||
        length(radial) > tolerance ||
        !Number.isFinite(geometry.majorRadius + geometry.minorRadius) ||
        Math.abs(geometry.majorRadius + geometry.minorRadius - radius) >
          tolerance ||
        geometry.majorRadius <= tolerance ||
        geometry.minorRadius <= tolerance
      )
        return null;
      rims.add(end);
      coreRadius = Math.min(coreRadius, geometry.majorRadius);
    } else return null;
  }
  return caps === 2 ? { axisStart, axisEnd, radius, coreRadius } : null;
}

/**
 * The bore a hole-wall drag reshapes in the viewport: its wall and the width
 * of a round on either rim. A rim round is a coaxial torus centred at the
 * wall's end whose tube sits outside the bore (major − minor = radius); the
 * exact resize carries it outward with the wall, so the projection does too.
 * Chamfers use the exact preview instead: their bore intersections also move
 * along the axis, which this radial-only projection cannot represent.
 */
export function borePreviewProfile(
  body: DerivedBodyRepresentation | undefined,
  wall: { axisStart: Vector3; axisEnd: Vector3; radius: number }
): BorePreviewProfile | null {
  const { axisStart, axisEnd, radius } = wall;
  const difference = {
    x: axisEnd.x - axisStart.x,
    y: axisEnd.y - axisStart.y,
    z: axisEnd.z - axisStart.z
  };
  const span = length(difference);
  const axis = normalized(difference);
  const tolerance = Math.max(radius, span, 1) * 1e-6;
  if (!axis || !(radius > tolerance) || !(span > tolerance)) return null;
  const faces = body?.topology?.faces ?? [];
  const walls = new Set(
    faces
      .filter(
        ({ geometry }) =>
          geometry?.surfaceType === 'cylinder' &&
          geometry.radius !== undefined &&
          Math.abs(geometry.radius - radius) <= tolerance &&
          geometry.axisStart &&
          geometry.axisEnd &&
          sameCylinderAxis(
            geometry.axisStart,
            geometry.axisEnd,
            axisStart,
            axisEnd
          )
      )
      .map((face) => face.hash)
  );
  const cones = new Set(
    faces
      .filter((face) => face.geometry?.surfaceType === 'cone')
      .map((face) => face.hash)
  );
  if (
    body?.topology?.edges.some(
      (edge) =>
        edge.adjacentFaceHashes?.some((hash) => walls.has(hash)) &&
        edge.adjacentFaceHashes.some((hash) => cones.has(hash))
    )
  )
    return null;
  let rimStart = 0;
  let rimEnd = 0;
  for (const face of body?.topology?.faces ?? []) {
    const geometry = face.geometry;
    if (
      geometry?.surfaceType !== 'torus' ||
      !geometry.torusCenter ||
      !geometry.majorRadius ||
      !geometry.minorRadius ||
      Math.abs(geometry.majorRadius - geometry.minorRadius - radius) > tolerance
    ) {
      continue;
    }
    const center = {
      x: geometry.torusCenter.x - axisStart.x,
      y: geometry.torusCenter.y - axisStart.y,
      z: geometry.torusCenter.z - axisStart.z
    };
    const axial = dot(center, axis);
    const offAxis = length({
      x: center.x - axis.x * axial,
      y: center.y - axis.y * axial,
      z: center.z - axis.z * axial
    });
    if (offAxis > tolerance) continue;
    if (Math.abs(axial) <= tolerance) {
      rimStart = Math.max(rimStart, geometry.minorRadius);
    } else if (Math.abs(axial - span) <= tolerance) {
      rimEnd = Math.max(rimEnd, geometry.minorRadius);
    }
  }
  return { axisStart, axisEnd, radius, rimStart, rimEnd };
}

/**
 * Where a bore's radius handle sits: on the rim of the end the camera looks
 * into, at the azimuth that was picked. The pick itself lies somewhere down
 * the wall; a handle left there sat inside the visible rim, and since the
 * drag is scaled at the handle's depth the rim nearer the camera outran the
 * hand.
 */
export function boreRimAnchor(
  wall: {
    point: Vector3;
    radialDirection: Vector3;
    axisStart: Vector3;
    axisEnd: Vector3;
    originalRadius: number;
  },
  eye: Vector3
): Vector3 {
  const axis = normalized({
    x: wall.axisEnd.x - wall.axisStart.x,
    y: wall.axisEnd.y - wall.axisStart.y,
    z: wall.axisEnd.z - wall.axisStart.z
  });
  if (!axis) return wall.point;
  const along = dot(wall.radialDirection, axis);
  const radial = normalized({
    x: wall.radialDirection.x - axis.x * along,
    y: wall.radialDirection.y - axis.y * along,
    z: wall.radialDirection.z - axis.z * along
  });
  if (!radial) return wall.point;
  const facing = (end: Vector3, sign: number) =>
    sign * dot({ x: eye.x - end.x, y: eye.y - end.y, z: eye.z - end.z }, axis);
  const end =
    facing(wall.axisEnd, 1) >= facing(wall.axisStart, -1)
      ? wall.axisEnd
      : wall.axisStart;
  return {
    x: end.x + radial.x * wall.originalRadius,
    y: end.y + radial.y * wall.originalRadius,
    z: end.z + radial.z * wall.originalRadius
  };
}
