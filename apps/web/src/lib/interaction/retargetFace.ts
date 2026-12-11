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
 * re-selects the face it moved. Null when neither names one face, and for a
 * face set, whose every member would have to be found again: the release is
 * then refused, never applied to a guess.
 */
export function retargetFace(
  document: ProjectDocument,
  target: FaceTarget
): FaceTarget | null {
  if (target.offsetFaceSet) return null;
  const faces = ownEntry(
    document.derived.bodyRepresentations,
    target.bodyId as BodyId
  )?.topology?.faces;
  if (!faces?.length) return null;
  const sameHash =
    target.hash === undefined
      ? []
      : faces.filter((face) => face.hash === target.hash);
  const face =
    sameHash.length === 1 ? sameHash[0]! : resolveByGeometry(faces, target);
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
