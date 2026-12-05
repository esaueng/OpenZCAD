import { describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  findFeature,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type {
  GeometryBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import {
  bodyId,
  box,
  built,
  onFaces,
  owner,
  pickedTop
} from '../test/sectionSourceFixture';
import { sectionCutOnDatum, sectionCutOnSketch } from './sectionPlanePick';
import {
  followSectionSource,
  resolveSectionSource,
  sectionSourceLostNote
} from './sectionSourceFollow';

const lidFrame = (z: number) => ({
  origin: { x: 0, y: 0, z },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 1, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
});

function withDatum(frameZ: number | null) {
  const planed = addDatumPlane(createProjectDocument('Section datum', owner), {
    name: 'Lid plane',
    definition: {
      kind: 'offset',
      source: { type: 'canonical', plane: 'XY', offset: 0 },
      offset: 10
    }
  });
  const document: ProjectDocument = {
    ...planed.document,
    derived: {
      ...planed.document.derived,
      datumFrames:
        frameZ === null ? {} : { [planed.featureId]: lidFrame(frameZ) }
    }
  };
  return { featureId: planed.featureId, document };
}

const cube = [box(40)];

describe('followSectionSource on a face', () => {
  it('follows the top face when a parameter edit makes the box taller', () => {
    const picked = pickedTop(10);
    // One slider step (0.05 on a 10 tall box) inside the face.
    expect(picked.offset).toBe(-0.05);
    // The box is rebuilt 16 tall: the face, found by its lineage, is higher.
    const taller = box(16);
    const follow = followSectionSource(picked, onFaces(built([taller])), [
      taller
    ]);
    expect(follow).toEqual({
      kind: 'moved',
      section: {
        ...picked,
        basis: { origin: [10, 10, 16], normal: [0, 0, 1] },
        // The same distance from the face.
        offset: -0.05
      }
    });
  });

  it('keeps the stored basis untouched when the face has not moved', () => {
    const picked = pickedTop(10);
    expect(
      followSectionSource(picked, onFaces(built([box(10)])), [box(10)])
    ).toEqual({ kind: 'unchanged' });
  });

  it('is lost when the face is deleted, and the cut is left alone', () => {
    const picked = pickedTop(10);
    const kept = structuredClone(picked);
    const follow = followSectionSource(picked, onFaces(built([])), []);
    expect(follow).toEqual({
      kind: 'lost',
      reason: 'gone',
      note: 'Face 1 · Body 1 is gone · the cut stays where it was.'
    });
    expect(picked).toEqual(kept);
  });

  it('names the body when it is built but no face matches the reference', () => {
    const picked = pickedTop(10);
    const bare = {
      ...box(10),
      topology: { faces: [], edges: [] }
    } as unknown as GeometryBodyRepresentation;
    expect(
      followSectionSource(picked, onFaces(built([bare])), [bare])
    ).toMatchObject({ kind: 'lost', reason: 'gone', bodyId });
  });

  it('brings a cut back inside when the face moved past it', () => {
    // A cut 30 below a datum lid at 40, through a 40 cube.
    const { featureId, document } = withDatum(40);
    const pick = sectionCutOnDatum(document, featureId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    const deep = { ...pick.section, offset: -30 };
    // The lid drops to 8 and the model is 10 tall: 30 below it is under the
    // model's floor.
    const shorter = [box(10)];
    const follow = followSectionSource(
      deep,
      onFaces({
        ...document,
        derived: {
          ...document.derived,
          datumFrames: { [featureId]: lidFrame(8) }
        }
      }),
      shorter
    );
    // The span along the normal is -8..2: one 0.05 step in from the floor.
    expect(follow).toMatchObject({
      kind: 'moved',
      section: { basis: { origin: [0, 0, 8] }, offset: -7.95 }
    });
  });
});

describe('followSectionSource on a datum', () => {
  it('follows the datum to its new frame', () => {
    const { featureId, document } = withDatum(10);
    const pick = sectionCutOnDatum(document, featureId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    const moved = {
      ...document,
      derived: {
        ...document.derived,
        datumFrames: { [featureId]: lidFrame(25) }
      }
    };
    expect(followSectionSource(pick.section, onFaces(moved), cube)).toEqual({
      kind: 'moved',
      section: {
        ...pick.section,
        basis: { origin: [0, 0, 25], normal: [0, 0, 1] }
      }
    });
  });

  it('is gone once deleted, and unresolved while it has no frame', () => {
    const { featureId, document } = withDatum(10);
    const pick = sectionCutOnDatum(document, featureId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    const deleted = deleteFeature(document, { featureId });
    expect(findFeature(deleted, featureId)).toBeUndefined();
    expect(
      followSectionSource(pick.section, onFaces(deleted), cube)
    ).toMatchObject({ kind: 'lost', reason: 'gone' });
    expect(
      followSectionSource(pick.section, onFaces(withDatum(null).document), cube)
    ).toMatchObject({ kind: 'lost', reason: 'gone' });
    const failing = {
      ...document,
      derived: { ...document.derived, datumFrames: {} }
    };
    expect(followSectionSource(pick.section, onFaces(failing), cube)).toEqual({
      kind: 'lost',
      reason: 'unresolved',
      note: 'Lid plane did not resolve · the cut stays where it was.'
    });
  });
});

describe('followSectionSource on a sketch', () => {
  function sketched(offset: number) {
    return addSketchFeature(createProjectDocument('Section sketch', owner), {
      name: 'Rib sketch',
      planeRef: { type: 'canonical', plane: 'YZ', offset }
    });
  }

  it('follows the sketch plane, and is lost once the sketch is deleted', () => {
    const { document, sketchId } = sketched(15);
    const pick = sectionCutOnSketch(document, sketchId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    expect(followSectionSource(pick.section, onFaces(document), cube)).toEqual({
      kind: 'unchanged'
    });

    const sketchFeature = listFeaturesInOrder(document).find(
      (feature) => feature.data.featureKind === 'sketch'
    )!;
    const deleted = deleteFeature(document, {
      featureId: sketchFeature.featureId
    });
    expect(followSectionSource(pick.section, onFaces(deleted), cube)).toEqual({
      kind: 'lost',
      reason: 'gone',
      note: sectionSourceLostNote('Rib sketch', 'gone')
    });
  });

  it('reads the sketch from the sketches document only', () => {
    const { document, sketchId } = sketched(15);
    const source = { kind: 'sketch', sketchId, label: 'Rib sketch' } as const;
    expect(
      resolveSectionSource(source, {
        faces: document,
        datums: document,
        sketches: null
      })
    ).toEqual({ status: 'lost', reason: 'gone' });
    expect(
      resolveSectionSource(source, {
        faces: null,
        datums: null,
        sketches: document
      })
    ).toEqual({
      status: 'resolved',
      basis: { origin: [15, 0, 0], normal: [1, 0, 0] }
    });
  });
});

describe('followSectionSource on an axis cut', () => {
  it('has nothing to follow', () => {
    const axis: SectionViewSettings = { plane: 'XZ', offset: 12.5 };
    const kept = structuredClone(axis);
    expect(followSectionSource(axis, onFaces(built([])), cube)).toBeNull();
    expect(
      followSectionSource(
        { ...axis, source: { kind: 'axis', plane: 'XZ' } },
        onFaces(null),
        cube
      )
    ).toBeNull();
    expect(axis).toEqual(kept);
  });
});
