/**
 * Descriptor fallback for hash-only direct-edit face picks (ADR-011,
 * December 2026 amendment).
 *
 * A face pick saved without a v5 reference resolves by its ADR-011
 * fingerprint alone, and one term of that fingerprint is the face's
 * perimeter: the summed exact length of its boundary edges. A kernel fix
 * that reshapes a boundary curve while leaving its vertices where they were
 * (Remus #2361 moved the contact edges at a filleted boss corner by up to
 * 6e-3 mm) changes that sum, so the same face gets a new hash and the stored
 * one names nothing.
 *
 * The direct edits below also record the picked face's own measurements,
 * which the edit already re-checks after a hash resolves. When the stored
 * hash names no face at all, those measurements are searched for instead,
 * and a face is accepted only when
 * 1. exactly one face of the body satisfies every pin, and
 * 2. that face's own fingerprint reproduces the stored hash with only its
 *    perimeter term moved, by at most perimeterDriftWindow (1e-4 of its
 *    perimeter, capped at 0.01 mm):
 *    same surface class, same analytic signature, same vertex centroid.
 * The second proof is what makes the face the SAME face rather than another
 * one that happens to share the recorded measurements (a post the size of a
 * frame's rim, the opposite quarter of a cylinder). Anything else leaves the
 * caller's refusal exactly as it was, and a missing hash in the legacy
 * positional range never gets here: a wrong silent match is far worse than
 * a refusal.
 *
 * Tolerances. Every recorded value is a full-precision float64 measurement,
 * so the same face measures to it within rounding; only a kernel change can
 * move it. The identifying pins are therefore held at the fingerprint's own
 * quanta, the drift the hash itself would have tolerated:
 * - lengths and positions (a cylinder's radius and axis ends, a plane's
 *   vertex-mean centre) within GEOMETRY_LINEAR_TOLERANCE (1e-6 mm);
 * - a plane's unit normal within 1e-9, the 1000x finer direction quantum.
 *   Either sign is accepted, as the edit's own orientation check accepts it;
 *   the centre and area already fix which side of the body the face is on.
 * A plane's area is a sanity pin, not an identity: the corrected boundary
 * curves that changed the hash move the area of the faces they bound, by an
 * amount the edit's existing measurement guard (1e-5 relative) accepts. The
 * fallback holds the area to that same guard, so it never accepts a face the
 * edit would then refuse as drifted. A cylinder's radius is an analytic
 * surface parameter, and its axis ends are the face's parametric extent, so
 * a boundary correction that keeps the vertices leaves them in place.
 *
 * The fallback never writes back to the document: the stored hash, and any
 * v5 reference repair keyed on it, stay as they are.
 */
import { GEOMETRY_LINEAR_TOLERANCE, type Vec3 } from '@openzcad/geometry';
import type {
  DirectEditOperation,
  OffsetFaceSnapshot,
  Vector3
} from '@openzcad/shared';
import type { RemusKernel } from './remus-runtime';
import { isBlendFace } from './exact-brep';
import { measureFaceGeometry } from './exact-measure';
import { finiteVec3, normalized, subtract, dot, length } from './exact-math';
import { surfaceTypeOf } from './exact-sync-memo';
import { faceFingerprintSample } from './exact-witnesses';
import { faceFingerprintWithinPerimeterWindow } from './topology-fingerprint';

/** Position and radius pins: the fingerprint's coordinate quantum. */
export const DESCRIPTOR_LINEAR_TOLERANCE = GEOMETRY_LINEAR_TOLERANCE;
/** Unit-normal pin: the fingerprint's direction quantum. */
export const DESCRIPTOR_DIRECTION_TOLERANCE = GEOMETRY_LINEAR_TOLERANCE / 1000;
/** Area sanity pin: the planar offset's own measurement guard. */
export const DESCRIPTOR_RELATIVE_AREA_TOLERANCE = 1e-5;
/** The window's relative size: a fraction of the face's own perimeter. */
export const PERIMETER_DRIFT_RELATIVE = 1e-4;
/** The window's absolute cap, in document units. */
export const PERIMETER_DRIFT_CAP = 0.01;

/**
 * How far (document units) a face's perimeter may have moved since its hash
 * was stored: 1e-4 of the face's measured perimeter, capped at 0.01 mm and
 * never under one quantum, so an exact match always counts.
 *
 * Relative, because an absolute window lets a different face through on a
 * small part: scaled down 2500x across, a frame top and the post inside it
 * share plane, centre and area, and their perimeters (0.0144 and 0.0048 mm)
 * both fit inside ±0.01 mm. Two distinct coplanar faces with the same
 * centroid and recorded measurements do not have perimeters within 0.01% of
 * each other. The cap bounds the search at 1e4 quanta either side, where an
 * unrelated hash lands with odds of about 5e-6, and only on a face that
 * already matched every recorded measurement.
 *
 * What it must cover: Remus #2361 moved individual contact edges at a
 * filleted boss corner by up to about 6e-3 mm, and the mixed-radius boss
 * wall's perimeter (331.79 mm) by 3.0e-5 mm, 9.0e-8 of it. The 0.01 mm cap
 * that applies there leaves a margin of more than 300x; the relative rule
 * alone would leave 1100x. A boundary a user edits moves a perimeter by
 * whole percent. Only the perimeter term may move: surface class, analytic
 * signature and vertex centroid must reproduce the stored hash exactly.
 */
export function perimeterDriftWindow(perimeter: number): number {
  return Math.max(
    GEOMETRY_LINEAR_TOLERANCE,
    Math.min(PERIMETER_DRIFT_CAP, PERIMETER_DRIFT_RELATIVE * perimeter)
  );
}

/** What a hash-only direct edit recorded about the face it picked. */
export type RecordedFacePin =
  | {
      surface: 'cylinder';
      radius: number;
      axisStart: Vector3;
      axisEnd: Vector3;
      concavity: 'hole' | 'boss';
    }
  | {
      surface: 'plane';
      normal: Vector3;
      center: Vector3;
      area: number;
    };

/** One live face, measured for comparison against a recorded pin. */
export type DescriptorCandidate =
  | {
      handle: number;
      surface: 'cylinder';
      radius: number;
      axisStart: Vec3;
      axisEnd: Vec3;
      /** Undefined when the face's orientation could not be read. */
      concavity: 'hole' | 'boss' | undefined;
      blend: boolean;
    }
  | {
      handle: number;
      surface: 'plane';
      normal: Vec3;
      center: Vec3;
      area: number;
    };

/** A plane pin from an offset's recorded face (the first or any other). */
export function planarFacePin(
  snapshot: Pick<
    OffsetFaceSnapshot,
    'sourceNormal' | 'sourceCenter' | 'sourceArea'
  >
): RecordedFacePin {
  return {
    surface: 'plane',
    normal: snapshot.sourceNormal,
    center: snapshot.sourceCenter,
    area: snapshot.sourceArea
  };
}

/**
 * The pin for the edits whose recorded measurements identify their face as
 * tightly as the fingerprint did; undefined for every other kind, which keeps
 * the plain hash refusal. Removals record no normal and a cylinder's axis
 * only optionally; imported-hole edits record the hole, not the picked
 * face; a blend's carrier may span several faces; a face-distance edit
 * records only the distance.
 */
export function recordedFacePinOf(
  operation: DirectEditOperation
): RecordedFacePin | undefined {
  switch (operation.kind) {
    case 'resize-cylindrical-face':
      return {
        surface: 'cylinder',
        radius: operation.sourceRadius,
        axisStart: operation.sourceAxisStart,
        axisEnd: operation.sourceAxisEnd,
        concavity: operation.concavity
      };
    case 'resize-through-hole':
      return {
        surface: 'cylinder',
        radius: operation.sourceDiameter / 2,
        axisStart: operation.sourceAxisStart,
        axisEnd: operation.sourceAxisEnd,
        concavity: 'hole'
      };
    case 'offset-face':
    case 'offset-faces':
      return planarFacePin(operation);
    default:
      return undefined;
  }
}

const within = (a: Vec3, b: Vec3, tolerance: number) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tolerance;

function matchesPin(
  pin: RecordedFacePin,
  candidate: DescriptorCandidate
): boolean {
  if (pin.surface === 'cylinder') {
    if (candidate.surface !== 'cylinder' || candidate.blend) return false;
    if (candidate.concavity !== pin.concavity) return false;
    if (Math.abs(candidate.radius - pin.radius) > DESCRIPTOR_LINEAR_TOLERANCE)
      return false;
    // The measured axis runs in the surface's own direction, which the
    // record does not fix: accept the segment either way round.
    return (
      (within(
        candidate.axisStart,
        pin.axisStart,
        DESCRIPTOR_LINEAR_TOLERANCE
      ) &&
        within(candidate.axisEnd, pin.axisEnd, DESCRIPTOR_LINEAR_TOLERANCE)) ||
      (within(candidate.axisStart, pin.axisEnd, DESCRIPTOR_LINEAR_TOLERANCE) &&
        within(candidate.axisEnd, pin.axisStart, DESCRIPTOR_LINEAR_TOLERANCE))
    );
  }
  if (candidate.surface !== 'plane') return false;
  const negated = { x: -pin.normal.x, y: -pin.normal.y, z: -pin.normal.z };
  if (
    !within(candidate.normal, pin.normal, DESCRIPTOR_DIRECTION_TOLERANCE) &&
    !within(candidate.normal, negated, DESCRIPTOR_DIRECTION_TOLERANCE)
  )
    return false;
  if (!within(candidate.center, pin.center, DESCRIPTOR_LINEAR_TOLERANCE))
    return false;
  return (
    Math.abs(candidate.area - pin.area) <=
    Math.max(pin.area * DESCRIPTOR_RELATIVE_AREA_TOLERANCE, 1e-9)
  );
}

/**
 * The one candidate that satisfies every pin, or null when none or several
 * do. Kernel-free, so the uniqueness rule is testable on its own.
 */
export function uniqueDescriptorMatch(
  pin: RecordedFacePin,
  candidates: readonly DescriptorCandidate[]
): number | null {
  const matches = candidates.filter((candidate) => matchesPin(pin, candidate));
  return matches.length === 1 ? matches[0]!.handle : null;
}

/**
 * Hole or boss, from the face's own oriented normal: a cylinder's normal is
 * square to its axis, so against any surface point's offset from the axis it
 * reads the radial direction exactly. Outward is a boss, inward a hole.
 */
function cylinderConcavity(
  kernel: RemusKernel,
  face: number,
  axisStart: Vec3
): 'hole' | 'boss' | undefined {
  try {
    const [u, , v] = Array.from(kernel.getSurfaceDomain(face));
    if (!Number.isFinite(u) || !Number.isFinite(v)) return undefined;
    const point = finiteVec3(Array.from(kernel.evaluateSurface(face, u!, v!)));
    const rawNormal = finiteVec3(
      Array.from(kernel.evaluateSurfaceNormal(face, u!, v!))
    );
    const normal = rawNormal ? normalized(rawNormal) : null;
    if (!point || !normal) return undefined;
    const radial = subtract(point, axisStart);
    if (length(radial) <= DESCRIPTOR_LINEAR_TOLERANCE) return undefined;
    const reading = dot(normal, radial);
    if (Math.abs(reading) <= DESCRIPTOR_LINEAR_TOLERANCE) return undefined;
    return reading < 0 ? 'hole' : 'boss';
  } catch {
    return undefined;
  }
}

function descriptorCandidates(
  kernel: RemusKernel,
  solids: readonly number[],
  surface: RecordedFacePin['surface']
): DescriptorCandidate[] {
  const candidates: DescriptorCandidate[] = [];
  for (const solid of solids) {
    for (const handle of kernel.getSolidFaces(solid)) {
      if (surfaceTypeOf(kernel, handle) !== surface) continue;
      const geometry = measureFaceGeometry(kernel, handle);
      if (!geometry) continue;
      if (surface === 'plane') {
        if (!geometry.normal) continue;
        candidates.push({
          handle,
          surface,
          normal: geometry.normal,
          center: geometry.center,
          area: geometry.area
        });
        continue;
      }
      if (
        geometry.radius === undefined ||
        !geometry.axisStart ||
        !geometry.axisEnd
      )
        continue;
      candidates.push({
        handle,
        surface,
        radius: geometry.radius,
        axisStart: geometry.axisStart,
        axisEnd: geometry.axisEnd,
        concavity: cylinderConcavity(kernel, handle, geometry.axisStart),
        blend: isBlendFace(kernel, solid, handle)
      });
    }
  }
  return candidates;
}

/**
 * The single face of `solids` that matches what the edit recorded and whose
 * own fingerprint, with only its perimeter moved within
 * {@link perimeterDriftWindow}, is `storedHash`; null otherwise. Called
 * only after the stored hash named no face; the caller keeps its refusal on
 * null.
 */
export function resolveFaceByRecordedPin(
  kernel: RemusKernel,
  solids: readonly number[],
  pin: RecordedFacePin,
  storedHash: number
): number | null {
  const handle = uniqueDescriptorMatch(
    pin,
    descriptorCandidates(kernel, solids, pin.surface)
  );
  if (handle === null) return null;
  const sample = faceFingerprintSample(kernel, handle);
  return faceFingerprintWithinPerimeterWindow(
    sample,
    storedHash,
    perimeterDriftWindow(sample.perimeter)
  )
    ? handle
    : null;
}
