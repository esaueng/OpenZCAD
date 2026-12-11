import { geometryTolerance } from '@openzcad/geometry';
import { ownEntry } from '@openzcad/shared';
import type { BodyId, FaceTopology, ProjectDocument } from '@openzcad/shared';
import { findResizedCylinderFace } from './cylinderRadius';
import type { FaceTarget } from './machine';
import { resolveOffsetPreviewFace } from './offsetPreview';

type Triple = [number, number, number];

const vector = (value: readonly number[]) => ({
  x: value[0]!,
  y: value[1]!,
  z: value[2]!
});
const triple = (value: { x: number; y: number; z: number }): Triple => [
  value.x,
  value.y,
  value.z
];

/**
 * The face a release was let go on, found again in a newer document: the
 * document a queued release applies to once the edits ahead of it landed.
 * Those edits renumber faces and can change a neighbour's hash, so the old
 * `topologyId` may now name another face; the face is found by its hash
 * when exactly one face still has it, else by its geometry (a plane by its
 * plane and centre, a cylinder by its axis and radius), as a committed edit
 * re-selects the face it moved. A plane is trusted only when it held this
 * face alone, in `base` (the document the release was let go on) and in
 * `document`: two pads with coplanar tops would otherwise let the one that
 * stayed answer for the one an earlier edit raised. Null when neither names
 * one face, and for a face set, whose every member would have to be found
 * again: the release is then refused, never applied to a guess.
 */
export function retargetFace(
  document: ProjectDocument,
  target: FaceTarget,
  base: ProjectDocument
): FaceTarget | null {
  if (target.offsetFaceSet) return null;
  const facesOf = (of: ProjectDocument) =>
    ownEntry(of.derived.bodyRepresentations, target.bodyId as BodyId)?.topology
      ?.faces;
  const faces = facesOf(document);
  if (!faces?.length) return null;
  const sameHash =
    target.hash === undefined
      ? []
      : faces.filter((face) => face.hash === target.hash);
  const face =
    sameHash.length === 1
      ? sameHash[0]!
      : target.surfaceType === 'planar' &&
          (facesOnPlane(faces, target) !== 1 ||
            facesOnPlane(facesOf(base) ?? [], target) !== 1)
        ? null
        : resolveByGeometry(faces, target);
  if (!face) return null;
  // The old reference named the face in the old document.
  const { reference: _stale, ...stable } = target;
  const geometry = face.geometry;
  return {
    ...stable,
    topologyId: face.topologyId,
    ...(face.hash === undefined ? {} : { hash: face.hash }),
    ...(face.reference ? { reference: face.reference } : {}),
    ...(geometry?.surfaceType === 'cylinder' &&
    geometry.axisStart &&
    geometry.axisEnd
      ? {
          surfaceCenter: triple(geometry.center),
          axisStart: triple(geometry.axisStart),
          axisEnd: triple(geometry.axisEnd),
          ...(geometry.axialLength === undefined
            ? {}
            : { axialLength: geometry.axialLength }),
          ...(geometry.diameter === undefined
            ? {}
            : { diameter: geometry.diameter })
        }
      : {})
  };
}

function resolveByGeometry(
  faces: readonly FaceTopology[],
  target: FaceTarget
): FaceTopology | null {
  if (target.surfaceType === 'planar')
    return resolveOffsetPreviewFace(
      faces,
      {
        point: vector(target.point),
        normal: vector(target.normal),
        ...(target.surfaceCenter
          ? { center: vector(target.surfaceCenter) }
          : {})
      },
      0
    );
  if (
    target.surfaceType === 'cylindrical' &&
    target.axisStart &&
    target.axisEnd &&
    target.radius !== undefined
  )
    return findResizedCylinderFace(
      faces,
      vector(target.axisStart),
      vector(target.axisEnd),
      target.radius
    );
  return null;
}

/** How many planar faces lie on the target face's plane, either way up. */
function facesOnPlane(
  faces: readonly FaceTopology[],
  target: FaceTarget
): number {
  const [nx, ny, nz] = target.normal;
  const size = Math.hypot(nx, ny, nz);
  if (!(size > 0)) return 0;
  const normal = { x: nx / size, y: ny / size, z: nz / size };
  const point = vector(target.point);
  // The tolerances `resolveOffsetPreviewFace` matches the plane with.
  const linear =
    geometryTolerance(Math.max(1, Math.hypot(point.x, point.y, point.z))) * 8;
  const angular = geometryTolerance(1) * 8;
  return faces.filter((face) => {
    const geometry = face.geometry;
    if (geometry?.surfaceType !== 'plane' || !geometry.normal) return false;
    const { x, y, z } = geometry.normal;
    const length = Math.hypot(x, y, z);
    if (!(length > 0)) return false;
    const alignment =
      Math.abs(x * normal.x + y * normal.y + z * normal.z) / length;
    if (1 - alignment > angular) return false;
    const offset =
      (geometry.center.x - point.x) * normal.x +
      (geometry.center.y - point.y) * normal.y +
      (geometry.center.z - point.z) * normal.z;
    return Math.abs(offset) <= linear;
  }).length;
}
