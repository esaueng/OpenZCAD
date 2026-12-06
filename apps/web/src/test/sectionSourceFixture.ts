import { createProjectDocument } from '@openzcad/document-core';
import { topologyHashOfWitness } from '@openzcad/kernel-adapter/topology-lineage';
import {
  toUserId,
  type BodyId,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FeatureId,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { sectionRangeForBodies } from '../lib/sectionAxisRange';
import { sectionCutOnFace } from '../lib/sectionFacePick';

/**
 * A box whose top face a section is picked on and then rebuilt taller,
 * shorter or away, for the tests of a cut following its source.
 */

export const bodyId = 'body_box' as BodyId;
export const owner = toUserId('user_section_follow');

/**
 * The top face of a 20 × 20 box `height` tall, standing on the origin, named
 * by the box's lineage as an exact build names it.
 */
export function topFace(height: number): FaceTopology {
  const witness: FaceTopologyReferenceV5['witness'] = {
    surfaceType: 'plane',
    perimeter: 80,
    centroid: [10, 10, height],
    analytic: { kind: 'plane', normal: [0, 0, 1], offset: height },
    closure: { u: 'open', v: 'open' }
  };
  const hash = topologyHashOfWitness('face', witness);
  const reference: FaceTopologyReferenceV5 = {
    kind: 'face',
    producingFeatureId: 'feature_box' as FeatureId,
    lineageName: 'primitive.box.face.z-max',
    currentHash: hash,
    witnessVersion: 1,
    witness
  };
  return {
    topologyId: 'face:top',
    hash,
    reference,
    triangleStart: 0,
    triangleCount: 2,
    geometry: {
      surfaceType: 'plane',
      area: 400,
      center: { x: 10, y: 10, z: height },
      centroid: { x: 10, y: 10, z: height },
      normal: { x: 0, y: 0, z: 1 }
    }
  };
}

export function box(height: number): GeometryBodyRepresentation {
  return {
    bodyId,
    name: 'Body 1',
    consumed: false,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: height } },
    topology: { faces: [topFace(height)], edges: [] }
  } as unknown as GeometryBodyRepresentation;
}

/** A document whose derived state built `bodies`. */
export function built(bodies: GeometryBodyRepresentation[]): ProjectDocument {
  const document = createProjectDocument('Section follow', owner);
  return {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: Object.fromEntries(
        bodies.map((body) => [body.bodyId, body])
      ) as ProjectDocument['derived']['bodyRepresentations']
    }
  };
}

export function onFaces(document: ProjectDocument | null) {
  return { faces: document, datums: document, sketches: document };
}

/** The cut a click on the top face of a box `height` tall makes. */
export function pickedTop(height: number): SectionViewSettings {
  const body = box(height);
  const pick = sectionCutOnFace(
    {
      kind: 'face',
      bodyId,
      topologyId: 'face:top',
      hash: topFace(height).hash
    },
    body,
    (section) => sectionRangeForBodies(section, [body])
  );
  if (!pick.ok) throw new Error(pick.reason);
  return pick.section;
}
