import {
  EXTRUDE_TO_FACE_UNRESOLVED,
  listFeaturesInOrder,
  resolveParamValue
} from '@openzcad/document-core';
import type { PlaneBasis, Vec3 } from '@openzcad/geometry';
import type { FeatureNode, ProjectDocument, SketchId } from '@openzcad/shared';

import type { RemusKernel } from './remus-runtime';
import type { ExactBuildResult, ExactShape } from './exact-types';
import {
  bodyName,
  faceAttachmentCandidatesForShape
} from './exact-shape-utils';
import { resolveRevolutionFace } from './face-attachment';
import { measureFaceGeometry } from './exact-measure';
import { facesOnPlane, hasFaceOnPlane, sameStartCaps } from './extrude-to-next';
import {
  resolveExtrudeStartOffset,
  resolveToFaceOffset
} from './extrude-options';
import { throughAllSpan, unionBounds } from './through-all';
import { remusHashOnlyLineage } from './remus-lineage';
import { buildSweep } from './exact-profile-builders';

type ExtrudeData = Extract<FeatureNode['data'], { featureKind: 'extrude' }>;

/** Why an extrude up to a curved face publishes hash-only references. */
export const CURVED_TO_FACE_HASH_ONLY_REASON =
  'An extrude up to a curved face is the part of a long sweep on the near side of the face’s surface, split out by an exact boolean of regions; Remus publishes no face evolution for that split, so the straight-wall extrude roles do not carry over.';

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const along = (p: Vec3, d: Vec3, t: number): Vec3 => ({
  x: p.x + d.x * t,
  y: p.y + d.y * t,
  z: p.z + d.z * t
});
const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const size = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const unit = (a: Vec3): Vec3 => {
  const length = size(a) || 1;
  return { x: a.x / length, y: a.y / length, z: a.z / length };
};
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
});
/** The part of `v` square to unit `a`. */
const radial = (v: Vec3, a: Vec3) => along(v, a, -dot(v, a));

function unresolved(detail: string): Error {
  return new Error(`${EXTRUDE_TO_FACE_UNRESOLVED} ${detail}`);
}

/**
 * F01: the exact surface an extrude up to a curved face stops on, already
 * moved by any offset from the face (toward the start). `point` is a
 * cylinder's axis point, a sphere's or torus's centre, or a cone's apex;
 * `axis` is unit (a cone's points from the apex into its opening); `angle`
 * is a cone's true half-angle from its axis, and `minor` a torus's tube
 * radius about its ring of radius `radius`.
 */
export type CurvedSurface =
  | { kind: 'cylinder'; point: Vec3; axis: Vec3; radius: number }
  | { kind: 'sphere'; point: Vec3; radius: number }
  | { kind: 'cone'; point: Vec3; axis: Vec3; angle: number }
  | {
      kind: 'torus';
      point: Vec3;
      axis: Vec3;
      radius: number;
      minor: number;
    };

/**
 * F01 (v131, cones, spheres and tori since): where an extrude up to a
 * curved face ends: the face's surface, which side of it the profile starts
 * on, the middle of the profile on the start plane, and the long sweep
 * (start plane, unit direction, length) that passes the face's surface.
 */
export interface CurvedToFace {
  surface: CurvedSurface;
  inside: boolean;
  middle: Vec3;
  start: Vec3;
  direction: Vec3;
  length: number;
}

/** Whether `p` lies inside the solid `surface` bounds. */
function insideOf(surface: CurvedSurface, p: Vec3): boolean {
  const v = sub(p, surface.point);
  switch (surface.kind) {
    case 'sphere':
      return size(v) < surface.radius;
    case 'cylinder':
      return size(radial(v, surface.axis)) < surface.radius;
    case 'cone': {
      const h = dot(v, surface.axis);
      return (
        h > 0 && size(radial(v, surface.axis)) < h * Math.tan(surface.angle)
      );
    }
    case 'torus': {
      const h = dot(v, surface.axis);
      const rho = size(radial(v, surface.axis));
      return Math.hypot(rho - surface.radius, h) < surface.minor;
    }
  }
}

/** `surface` moved `offset` toward the start (`inside` says which way). */
function offsetSurface(
  surface: CurvedSurface,
  offset: number,
  inside: boolean
): CurvedSurface {
  const toward = inside ? -offset : offset;
  const closes = () =>
    new Error(
      `Offset from face ${offset} closes the ${surface.kind} up; make it smaller.`
    );
  switch (surface.kind) {
    case 'cylinder':
    case 'sphere': {
      const radius = surface.radius + toward;
      if (!(radius > 0)) throw closes();
      return { ...surface, radius };
    }
    case 'torus': {
      const minor = surface.minor + toward;
      if (!(minor > 0)) throw closes();
      if (!(minor < surface.radius)) {
        throw new Error(
          `Offset from face ${offset} makes the torus's tube cross its own axis; make it smaller.`
        );
      }
      return { ...surface, minor };
    }
    case 'cone':
      // The surface a distance δ off a cone is the cone with its apex moved
      // δ / sin α along the axis: inward (into the opening) to shrink it.
      return {
        ...surface,
        point: along(
          surface.point,
          surface.axis,
          -toward / Math.sin(surface.angle)
        )
      };
  }
}

/**
 * The face's exact surface, read off the kernel's analytic parameters. Any
 * other carrier (a B-spline surface among them) is not qualified and reads
 * as unresolved by type, as a planar face does here.
 */
function curvedSurfaceOf(
  kernel: RemusKernel,
  face: ReturnType<typeof resolveRevolutionFace>
): { surface: CurvedSurface; middle: Vec3 } {
  const geometry =
    typeof face.value === 'number'
      ? measureFaceGeometry(kernel, face.value)
      : undefined;
  const type = (
    geometry?.surfaceType ?? face.witness.surfaceType
  ).toLowerCase();
  const unreadable = () =>
    unresolved(`the ${type}'s exact geometry could not be read.`);
  const middle = geometry?.center;
  if (!geometry || !middle) throw unreadable();
  if (type === 'cylinder') {
    const radius = geometry.radius;
    if (face.revolution?.kind !== 'cylinder' || !(radius! > 0)) {
      throw unreadable();
    }
    return {
      surface: {
        kind: 'cylinder',
        point: face.revolution.point,
        axis: unit(face.revolution.direction),
        radius: radius!
      },
      middle
    };
  }
  if (type === 'sphere') {
    if (!geometry.sphereCenter || !(geometry.radius! > 0)) throw unreadable();
    return {
      surface: {
        kind: 'sphere',
        point: geometry.sphereCenter,
        radius: geometry.radius!
      },
      middle: geometry.sphereCenter
    };
  }
  if (type === 'cone') {
    // Remus measures a cone's halfAngle from the radial plane to the
    // generator; the angle from the axis is its complement.
    const angle = Math.PI / 2 - (geometry.halfAngle ?? NaN);
    if (!geometry.apex || !geometry.axis || !(angle > 1e-6)) {
      throw unreadable();
    }
    return {
      surface: {
        kind: 'cone',
        point: geometry.apex,
        axis: unit(geometry.axis),
        angle
      },
      middle
    };
  }
  if (type === 'torus') {
    const { torusCenter, axis, majorRadius, minorRadius } = geometry;
    if (!torusCenter || !axis || !(majorRadius! > minorRadius!)) {
      throw unreadable();
    }
    return {
      surface: {
        kind: 'torus',
        point: torusCenter,
        axis: unit(axis),
        radius: majorRadius!,
        minor: minorRadius!
      },
      middle: torusCenter
    };
  }
  throw unresolved(
    `the face is a ${type === 'bspline' ? 'B-spline surface' : type}; an extrusion reaches a cylinder, cone, sphere or torus face only.`
  );
}

/**
 * The plan for a curved target, re-found by its lineage at this history
 * position. A cylinder's axis must not run along the extrusion (whose wall a
 * straight extrusion could never meet). The way the extrusion runs is the
 * side the face's middle lies on (a cylinder's axis where it passes the
 * profile, a sphere's or torus's centre, a cone face's middle); whether it
 * starts inside or outside the surface is read at the start plane, where
 * the profile's own bounds sit.
 */
export function planCurvedToFace(
  kernel: RemusKernel,
  document: ProjectDocument,
  feature: FeatureNode,
  data: ExtrudeData,
  basis: PlaneBasis,
  sketchBases: ReadonlyMap<SketchId, PlaneBasis>,
  result: Pick<ExactBuildResult, 'shapes' | 'consumed'>,
  scope: Record<string, number>
): {
  sweep: FeatureNode;
  curved: CurvedToFace;
  /** A shorter plan, when the full sweep cannot be built (a closing draft). */
  fallback?: { sweep: FeatureNode; curved: CurvedToFace };
} {
  const target = data.toSurface!;
  if (!document.bodyOrder.includes(target.bodyId)) {
    throw unresolved('the body that carried the face was deleted.');
  }
  const owner = bodyName(document, target.bodyId);
  if (result.consumed.has(target.bodyId)) {
    throw unresolved(
      `${owner}, which carried the face, was consumed earlier in history.`
    );
  }
  const shape = result.shapes.get(target.bodyId);
  if (!shape) {
    throw unresolved(
      `${owner}, which carried the face, is not available at this point in history.`
    );
  }
  const source = listFeaturesInOrder(document).find(
    (candidate) =>
      candidate.featureId === target.faceReference.producingFeatureId
  );
  let face;
  try {
    face = resolveRevolutionFace({
      reference: target.faceReference,
      candidates: faceAttachmentCandidatesForShape(kernel, shape),
      datumName: feature.name,
      sourceFeatureName:
        source?.name ?? String(target.faceReference.producingFeatureId)
    });
  } catch (error) {
    throw unresolved(error instanceof Error ? error.message : String(error));
  }
  const { surface: picked, middle: faceMiddle } = curvedSurfaceOf(kernel, face);
  const n = basis.normal;
  if (picked.kind === 'cylinder' && Math.abs(dot(picked.axis, n)) > 1 - 1e-6) {
    throw unresolved(
      'the extrusion runs along the cylinder’s axis, so it never meets its wall; pick a face it runs toward.'
    );
  }
  const start = along(
    basis.origin,
    n,
    resolveExtrudeStartOffset(data, scope, document)
  );
  const {
    endCondition: _endCondition,
    toSurface: _toSurface,
    toFaceOffset: _toFaceOffset,
    ...rest
  } = data;
  // Where the profile starts: the middle of a unit probe sweep's exact
  // bounds, moved back onto the start plane.
  const { draftAngleDeg: _draft, ...straight } = rest;
  const probe = buildSweep(
    kernel,
    document,
    { ...feature, data: { ...straight, distance: 1 } },
    scope,
    sketchBases,
    () => {}
  );
  const boxes = probe.solids.map((solid) => kernel.boundingBox(solid));
  for (const solid of probe.solids) kernel.deleteSolid(solid);
  const bounds = unionBounds(boxes);
  const box = {
    x: (bounds[0]! + bounds[3]!) / 2,
    y: (bounds[1]! + bounds[4]!) / 2,
    z: (bounds[2]! + bounds[5]!) / 2
  };
  const middle = along(box, n, -dot(sub(box, start), n));
  const inside = insideOf(picked, middle);
  // The way to the face: from outside, toward the face's middle (for a
  // cylinder, its axis where it passes the profile, never the face's seam,
  // which a turn about the axis moves); from inside, either way meets the
  // wall, so the stored distance's sign (the direction the editor's
  // Reverse sets) decides, as it does when the middle is level with the
  // start.
  let sign: 1 | -1;
  const aim =
    picked.kind === 'cylinder'
      ? along(
          picked.point,
          picked.axis,
          dot(sub(middle, picked.point), picked.axis)
        )
      : faceMiddle;
  const toward = dot(sub(aim, start), n);
  const scale =
    picked.kind === 'cone'
      ? size(sub(faceMiddle, picked.point))
      : picked.radius;
  if (!inside && Math.abs(toward) > 1e-9 * Math.max(1, scale)) {
    sign = toward < 0 ? -1 : 1;
  } else {
    const distance = resolveParamValue(
      data.distance,
      scope,
      'distance',
      document.units
    );
    if (!Number.isFinite(distance) || distance === 0) {
      throw unresolved(
        'which way to reach the curved face from here is unclear; reverse the direction to choose.'
      );
    }
    sign = distance < 0 ? -1 : 1;
  }
  const direction = { x: n.x * sign, y: n.y * sign, z: n.z * sign };
  const surface = offsetSurface(
    picked,
    resolveToFaceOffset(data, scope, document),
    inside
  );
  let reach = 0;
  try {
    reach = throughAllSpan(
      unionBounds(shape.solids.map((solid) => kernel.boundingBox(solid))),
      start,
      direction,
      'forward'
    ).forward;
  } catch {
    // Handled below: nothing of the face's body lies ahead.
  }
  if (!(reach > 0)) {
    // The surface's extension may lie ahead, but the named face does not:
    // never build to a surface the user did not pick.
    throw new Error(
      `${owner}, which carries the curved face, lies entirely behind where the extrusion starts; move the start or pick another face.`
    );
  }
  const footprint = Math.hypot(
    bounds[3]! - bounds[0]!,
    bounds[4]! - bounds[1]!,
    bounds[5]! - bounds[2]!
  );
  // How far along the way the surface's centre lies from the start.
  const ahead = dot(sub(surface.point, start), direction);
  let bound: number;
  if (surface.kind === 'cylinder') {
    // A line from the start plane within the footprint meets the reached
    // cylinder within (ρ + R′ + footprint) / sin φ, φ the angle between
    // the axis and the extrusion: the sweep reaches past that and the body.
    const rho = size(radial(sub(middle, surface.point), surface.axis));
    const sine = Math.sqrt(Math.max(0, 1 - dot(surface.axis, n) ** 2));
    bound = Math.max(reach, (rho + surface.radius + footprint) / sine);
  } else if (surface.kind === 'sphere') {
    // From outside every line that meets the sphere enters it before the
    // centre's level, so the sweep ends half a radius past that, inside the
    // sphere short of its far pole (a sweep through both poles is not
    // qualified); from inside every line leaves it within a radius of it.
    // Its floor follows the radius too, so a sphere a few micrometres across
    // is not swept through.
    bound = Math.max(
      ahead + (inside ? surface.radius : surface.radius / 2),
      surface.radius * 1e-3
    );
  } else if (surface.kind === 'torus') {
    bound = Math.max(ahead + surface.radius + surface.minor, 1e-3);
  } else {
    // A cone is reached within the reach of the face's body and the
    // profile's own size; a line that meets its surface only farther away
    // passes it by.
    bound = reach + footprint;
  }
  // A sphere's bound already stands half a radius past the centre, so its
  // margin is a twentieth of the radius and nothing more: a margin that
  // followed the distance from the start put a far sphere's sweep end where
  // the profile's corners leave the sphere again (corner slivers the kernel
  // may refuse to cut), and beyond about ten radii past the sphere
  // altogether; a 1e-3 floor did the same to a sphere a micrometre across.
  // From outside the end then stays 0.45 radius short of the far pole.
  const length =
    bound +
    (surface.kind === 'sphere'
      ? surface.radius * 0.05
      : Math.max(bound * 0.05, 1e-3));
  // The body's own reach, shorter, for a narrowing draft that would close
  // up before the full bound: tried only when the full sweep is refused.
  const short = reach + Math.max(reach * 0.05, 1e-3);
  const plan = (span: number) => ({
    sweep: { ...feature, data: { ...rest, distance: sign * span } },
    curved: { surface, inside, middle, start, direction, length: span }
  });
  return {
    ...plan(length),
    ...(short < length ? { fallback: plan(short) } : {})
  };
}

/**
 * A rigid placement taking the kernel's local frame (axis +Z, seam toward
 * +X) to `axis` at `point`, with the seam turned to the side of the axis
 * away from `middle` so it never runs through the profile when it need not.
 */
function placement(point: Vec3, axis: Vec3, middle: Vec3): Float64Array {
  let seam = radial(sub(point, middle), axis);
  if (size(seam) < 1e-9) {
    seam = radial(
      Math.abs(axis.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 },
      axis
    );
  }
  const e1 = unit(seam);
  const e2 = cross(axis, e1);
  return Float64Array.of(
    e1.x,
    e2.x,
    axis.x,
    point.x,
    e1.y,
    e2.y,
    axis.y,
    point.y,
    e1.z,
    e2.z,
    axis.z,
    point.z,
    0,
    0,
    0,
    1
  );
}

/** An exact solid bounded by the plan's surface, holding `boxes`. */
function solidOf(
  kernel: RemusKernel,
  plan: CurvedToFace,
  boxes: readonly ArrayLike<number>[]
): number {
  const surface = plan.surface;
  // How far along the axis the boxes reach from the surface's point.
  const span = (axis: Vec3) => {
    let low = Infinity;
    let high = -Infinity;
    for (const box of boxes) {
      for (const x of [0, 3])
        for (const y of [1, 4])
          for (const z of [2, 5]) {
            const t = dot(
              sub({ x: box[x]!, y: box[y]!, z: box[z]! }, surface.point),
              axis
            );
            low = Math.min(low, t);
            high = Math.max(high, t);
          }
    }
    return { low, high, margin: Math.max(1, (high - low) * 0.1) };
  };
  if (surface.kind === 'cylinder') {
    const { low, high, margin } = span(surface.axis);
    const base = along(surface.point, surface.axis, low - margin);
    const edge = kernel.makeCircleEdge(
      base.x,
      base.y,
      base.z,
      surface.axis.x,
      surface.axis.y,
      surface.axis.z,
      surface.radius
    );
    const face = kernel.makePlanarFaceFromWire(
      kernel.makeWire(Uint32Array.of(edge), true)
    );
    return kernel.extrude(
      face,
      surface.axis.x,
      surface.axis.y,
      surface.axis.z,
      high - low + 2 * margin
    );
  }
  let solid: number;
  let axis: Vec3;
  if (surface.kind === 'sphere') {
    // Poles along the extrusion: the far one lies past the sweep's end.
    solid = kernel.makeSphere(surface.radius, 32);
    axis = plan.direction;
  } else if (surface.kind === 'torus') {
    solid = kernel.makeTorus(surface.radius, surface.minor, 32);
    axis = surface.axis;
  } else {
    // From the apex to past everything the sweep holds.
    const { high, margin } = span(surface.axis);
    const height = Math.max(high, 0) + margin;
    solid = kernel.makeCone(0, height * Math.tan(surface.angle), height);
    axis = surface.axis;
  }
  kernel.transformSolid(solid, placement(surface.point, axis, plan.middle));
  return solid;
}

/**
 * The part of each long swept solid on the start side of the face's
 * surface: from inside, the regions of the sweep common with the solid the
 * surface bounds; from outside, the regions left when it is cut away. Either
 * way only the regions standing on the start plane are kept. None standing
 * (the profile does not start on that side) or one still reaching the far
 * end of the sweep (part of the profile passes the surface by) refuses by
 * name, as does a split the exact kernel cannot make (a cone's apex over the
 * profile, for one): the extrusion is never built partly.
 */
export function trimToCurvedFace(
  kernel: RemusKernel,
  extrusion: ExactShape,
  plan: CurvedToFace,
  label: string
): ExactShape {
  const kind = plan.surface.kind;
  const tolerance = 1e-7 * Math.max(1, plan.length);
  const far = along(plan.start, plan.direction, plan.length);
  const bounded = solidOf(
    kernel,
    plan,
    extrusion.solids.map((solid) => kernel.boundingBox(solid))
  );
  const solids = extrusion.solids.flatMap((solid) => {
    let regions: number[];
    try {
      regions = Array.from(
        kernel.getCompoundSolids(
          kernel.booleanRegions(
            plan.inside ? 'intersect' : 'cut',
            solid,
            bounded
          )
        )
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${label}: the exact kernel cannot end this profile on the curved face's ${kind} (${reason}). Move the profile, or use a distance.`,
        { cause: error }
      );
    }
    // The regions stay owned by the kernel's region compound, which has no
    // release call: they are left to the build's arena, never deleted.
    const kept = regions.filter((region) =>
      hasFaceOnPlane(kernel, region, plan.start, plan.direction, tolerance)
    );
    if (kept.length === 0) {
      throw new Error(
        `${label}: the profile does not start ${plan.inside ? 'inside' : 'outside'} the curved face's ${kind} all over; keep it to one side.`
      );
    }
    // The whole profile starts on the near side: the kept regions' faces on
    // the start plane are this solid's own start face, by exact area and
    // edge count. A profile straddling the surface loses some of it.
    const startTolerance = 1e-9 * Math.max(1, plan.length);
    const capsOf = (solids: readonly number[]) =>
      solids.flatMap((one) =>
        facesOnPlane(kernel, one, plan.start, plan.direction, startTolerance)
      );
    if (!sameStartCaps(kernel, capsOf(kept), capsOf([solid]))) {
      throw new Error(
        `${label}: part of the profile starts ${plan.inside ? 'outside' : 'inside'} the curved face's ${kind}; keep the whole profile to one side.`
      );
    }
    if (
      kept.some((region) =>
        hasFaceOnPlane(kernel, region, far, plan.direction, tolerance)
      )
    ) {
      throw new Error(
        `${label} does not meet the curved face everywhere: part of the profile passes its ${kind} by. Move the profile over the face, or use a distance.`
      );
    }
    return kept;
  });
  try {
    kernel.deleteSolid(bounded);
  } catch {
    // A scratch handle that could not be retired is a leak, not an error.
  }
  return {
    solids,
    lineage: remusHashOnlyLineage('sweep', CURVED_TO_FACE_HASH_ONLY_REASON)
  };
}
