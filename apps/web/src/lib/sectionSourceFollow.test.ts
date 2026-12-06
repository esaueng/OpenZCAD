import { describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  findFeature,
  listFeaturesInOrder,
  updateFeature
} from '@openzcad/document-core';
import {
  edgeAngleDatumPlane,
  midDatumPlane,
  offsetDatumPlane,
  parallelDatumPlane
} from '@openzcad/geometry';
import type {
  DatumPlaneDefinition,
  FaceTopology,
  GeometryBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import type {
  SectionPlaneSource,
  SectionViewSettings
} from '@openzcad/viewport/types';
import {
  bodyId,
  box,
  built,
  onFaces,
  owner,
  pickedTop,
  topFace
} from '../test/sectionSourceFixture';
import {
  sectionCutOnDatum,
  sectionCutOnSketch,
  strictPlaneOffset
} from './sectionPlanePick';
import { resolvedSketchPlaneBasis } from './sketch/planeBasis';
import { isStoredSectionView } from './storedSectionView';
import { scaledSectionView } from './storedUnitView';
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
  it('turns the cut over with a datum turned past square', () => {
    // An edit turns the datum's authored normal from +Z to -Z: the cut
    // stays on the side its signed offset names, of the datum as it is.
    const { featureId, document } = withDatum(10);
    const pick = sectionCutOnDatum(document, featureId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    const turned = {
      ...document,
      derived: {
        ...document.derived,
        datumFrames: {
          [featureId]: {
            ...lidFrame(10),
            v: { x: 0, y: -1, z: 0 },
            normal: { x: 0, y: 0, z: -1 }
          }
        }
      }
    };
    const follow = followSectionSource(pick.section, onFaces(turned), cube);
    expect(follow?.kind).toBe('moved');
    if (follow?.kind !== 'moved') return;
    expect(follow.section.basis).toEqual({
      origin: [0, 0, 10],
      normal: [0, 0, -1]
    });
    expect(follow.section.offset).toBe(pick.section.offset);
  });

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

/** The face source a pick on the box's top makes, as a test rewrites it. */
function faceSource(section: SectionViewSettings) {
  const source = section.source;
  if (source?.kind !== 'reference' || source.ref.type !== 'face') {
    throw new Error('Not a face pick.');
  }
  return { source, ref: source.ref };
}

describe('followSectionSource on a fixed frame', () => {
  it('leaves the cut a unit conversion rescaled where it is', () => {
    // A face picked without lineage keeps the frame it was picked on, in
    // the unit of then: the view converts the cut, never that frame.
    const picked = pickedTop(10);
    const { source, ref } = faceSource(picked);
    const { faceReference: _lineage, ...unnamed } = ref;
    const fixedSources: SectionPlaneSource[] = [
      { ...source, ref: unnamed },
      { ...source, ref: { type: 'frame', frame: ref.frame } }
    ];
    const inch = 1 / 25.4;
    const inches = [
      {
        consumed: false,
        bbox: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 20 * inch, y: 20 * inch, z: 10 * inch }
        }
      }
    ] as GeometryBodyRepresentation[];
    for (const fixed of fixedSources) {
      const converted = scaledSectionView({ ...picked, source: fixed }, inch);
      expect(
        followSectionSource(converted, onFaces(built([])), inches)
      ).toBeNull();
    }
  });
});

/**
 * The box's top face turned `degrees` about +Y, as a rotated body builds it:
 * its lineage (and witness) as before, its exact plane turned.
 */
function turnedTop(degrees: number): GeometryBodyRepresentation {
  const radians = (degrees * Math.PI) / 180;
  const top = topFace(10);
  const face: FaceTopology = {
    ...top,
    geometry: {
      ...top.geometry!,
      normal: { x: Math.sin(radians), y: 0, z: Math.cos(radians) }
    }
  };
  return { ...box(10), topology: { faces: [face], edges: [] } };
}

describe('followSectionSource keeps the side it cuts away', () => {
  function faceDatum(
    definitionFor: (
      face: Extract<DatumPlaneDefinition, { kind: 'offset' }>['source']
    ) => DatumPlaneDefinition
  ) {
    const { ref } = faceSource(pickedTop(10));
    const { faceReference, sourceCentroid } = ref;
    if (!faceReference || !sourceCentroid)
      throw new Error('Expected a qualified face.');
    const definition = definitionFor({ ...ref, faceReference, sourceCentroid });
    const { document, featureId } = addDatumPlane(
      { ...built([]), bodyOrder: [bodyId] },
      { name: 'Face datum', definition }
    );
    const at = (frame: ReturnType<typeof lidFrame>, next = definition) => {
      const model =
        next === definition
          ? document
          : updateFeature(document, {
              featureId,
              data: { featureKind: 'datum-plane', definition: next }
            });
      return {
        ...model,
        derived: { ...model.derived, datumFrames: { [featureId]: frame } }
      };
    };
    const pickAt = (frame: ReturnType<typeof lidFrame>) => {
      const picked = sectionCutOnDatum(at(frame), featureId, cube);
      if (!picked.ok) throw new Error(picked.reason);
      return picked.section;
    };
    return { definition, at, pickAt };
  }

  it.each([false, true])(
    'honors an authored reversal on a face offset (previously reversed: %s)',
    (reverseNormal) => {
      const { at, definition, pickAt } = faceDatum((source) => ({
        kind: 'offset',
        source,
        offset: 2,
        reverseNormal
      }));
      const section = pickAt(offsetDatumPlane(lidFrame(10), 2, reverseNormal));
      const reversed = at(offsetDatumPlane(lidFrame(10), 2, !reverseNormal), {
        ...definition,
        reverseNormal: !reverseNormal
      });
      expect(
        followSectionSource(section, onFaces(reversed), cube)
      ).toMatchObject({
        kind: 'moved',
        section: {
          basis: { origin: [0, 0, 12], normal: [0, 0, reverseNormal ? 1 : -1] },
          offset: section.offset
        }
      });
    }
  );

  it('records the face direction of a legacy view while keeping its cut in place', () => {
    const { at, definition, pickAt } = faceDatum((source) => ({
      kind: 'offset',
      source,
      offset: 2
    }));
    const frame = offsetDatumPlane(lidFrame(10), 2);
    const { datumFaceNormal: _legacy, ...section } = pickAt(frame);
    expect(isStoredSectionView(section)).toBe(true);
    const restored = followSectionSource(section, onFaces(at(frame)), cube);
    expect(restored).toEqual({
      kind: 'moved',
      section: { ...section, datumFaceNormal: [0, 0, 1] }
    });
    if (restored?.kind !== 'moved')
      throw new Error('Expected the face direction to be recorded.');
    const stored: unknown = JSON.parse(JSON.stringify(restored.section));
    if (!isStoredSectionView(stored))
      throw new Error('Expected a storable cut.');
    expect(scaledSectionView(stored, 2).datumFaceNormal).toEqual([0, 0, 1]);
    const reversed = at(offsetDatumPlane(lidFrame(10), 2, true), {
      ...definition,
      reverseNormal: true
    });
    expect(followSectionSource(stored, onFaces(reversed), cube)).toMatchObject({
      kind: 'moved',
      section: { basis: { normal: [0, 0, -1] } }
    });
  });

  it.each(['parallel-point', 'midplane'] as const)(
    'keeps the side on a face-backed %s and still honors Reverse',
    (kind) => {
      const point = { x: 0, y: 0, z: 5 };
      const other = lidFrame(0);
      const { at, definition, pickAt } = faceDatum((source) =>
        kind === 'parallel-point'
          ? { kind, source, point: { type: 'point', point } }
          : {
              kind,
              sources: [source, { type: 'canonical', plane: 'XY', offset: 0 }]
            }
      );
      const frame = (face: ReturnType<typeof lidFrame>, reverse = false) =>
        kind === 'parallel-point'
          ? parallelDatumPlane(face, point, reverse)
          : midDatumPlane(face, other, reverse);
      const face = lidFrame(10);
      const guessed = offsetDatumPlane(face, 0, true);
      const section = pickAt(frame(face));
      expect(
        followSectionSource(section, onFaces(at(frame(guessed))), cube)
      ).toEqual({ kind: 'unchanged' });
      expect(
        followSectionSource(
          section,
          onFaces(
            at(frame(guessed, true), {
              ...definition,
              reverseNormal: true
            })
          ),
          cube
        )
      ).toMatchObject({
        kind: 'moved',
        section: { basis: { normal: [0, 0, -1] } }
      });
    }
  );

  it('marks a midplane that takes its spacing from a face', () => {
    const first = lidFrame(0);
    const { at, pickAt } = faceDatum((source) => ({
      kind: 'midplane',
      sources: [{ type: 'canonical', plane: 'XY', offset: 0 }, source]
    }));
    const frame = midDatumPlane(first, lidFrame(10));
    const section = pickAt(frame);
    if (section.source?.kind !== 'reference')
      throw new Error('Expected a datum pick.');
    expect(
      resolveSectionSource(section.source, onFaces(at(frame)))
    ).toMatchObject({ onFace: true });
    const guessed = midDatumPlane(
      first,
      offsetDatumPlane(lidFrame(10), 0, true)
    );
    expect(followSectionSource(section, onFaces(at(guessed)), cube)).toEqual({
      kind: 'unchanged'
    });
  });

  it('keeps the face side through an authored edge-angle edit past square', () => {
    const { at, definition, pickAt } = faceDatum((reference) => ({
      kind: 'edge-angle',
      reference,
      angleDeg: 0,
      edge: {
        type: 'edge',
        bodyId,
        edgeReference: {
          kind: 'edge',
          producingFeatureId: topFace(10).reference!.producingFeatureId,
          lineageName: 'edge:top',
          currentHash: 1,
          witnessVersion: 1,
          witness: {
            curveType: 'LINE',
            length: 10,
            closed: false,
            endpoints: [
              [0, 0, 0],
              [10e6, 0, 0]
            ],
            midpoint: [5e6, 0, 0]
          }
        }
      }
    }));
    if (definition.kind !== 'edge-angle')
      throw new Error('Expected an edge angle.');
    const face = lidFrame(0);
    const frame = (reference: typeof face, angle: number) =>
      edgeAngleDatumPlane(face.origin, { x: 10, y: 0, z: 0 }, reference, angle);
    const section = pickAt(frame(face, 0));
    const angleDeg = 150;
    const expected = frame(face, angleDeg).normal;
    const guessed = offsetDatumPlane(face, 0, true);
    const follow = followSectionSource(
      section,
      onFaces(
        at(frame(guessed, angleDeg), {
          ...definition,
          angleDeg: `${angleDeg} deg`
        })
      ),
      cube
    );
    expect(follow).toMatchObject({ kind: 'moved' });
    if (follow?.kind !== 'moved') throw new Error('Expected the cut to turn.');
    const normal = follow.section.basis!.normal;
    expect(normal[0]).toBeCloseTo(expected.x);
    expect(normal[1]).toBeCloseTo(expected.y);
    expect(normal[2]).toBeCloseTo(expected.z);
  });

  it.each([false, true])(
    'when a datum is offset from a face turning past square (reversed: %s)',
    (reverseNormal) => {
      const { ref } = faceSource(pickedTop(10));
      const { faceReference, sourceCentroid } = ref;
      if (!faceReference || !sourceCentroid) {
        throw new Error('The datum needs a qualified face.');
      }
      const { document, featureId } = addDatumPlane(
        { ...built([]), bodyOrder: [bodyId] },
        {
          name: 'Offset from top',
          definition: {
            kind: 'offset',
            source: { ...ref, faceReference, sourceCentroid },
            offset: 2,
            reverseNormal
          }
        }
      );
      // Resolve and offset the attachment as the exact datum builder does.
      const at = (degrees: number) => {
        const body = turnedTop(degrees);
        const model = {
          ...document,
          derived: {
            ...document.derived,
            bodyRepresentations: built([body]).derived.bodyRepresentations
          }
        };
        const frame = offsetDatumPlane(
          resolvedSketchPlaneBasis(model, ref, strictPlaneOffset(model), 'Top'),
          2,
          reverseNormal
        );
        model.derived.datumFrames = { [featureId]: frame };
        return { model, frame, body };
      };
      const before = at(89);
      const after = at(91);
      expect(before.frame.normal.x * after.frame.normal.x).toBeLessThan(-0.99);
      const pick = sectionCutOnDatum(before.model, featureId, [before.body]);
      if (!pick.ok) throw new Error(pick.reason);
      const kept = { ...pick.section, offset: -1, flipped: true };
      const follow = followSectionSource(kept, onFaces(after.model), [
        after.body
      ]);
      expect(follow).toMatchObject({
        kind: 'moved',
        section: {
          basis: {
            origin: [
              after.frame.origin.x,
              after.frame.origin.y,
              after.frame.origin.z
            ],
            normal: [-after.frame.normal.x, 0, -after.frame.normal.z]
          },
          offset: kept.offset,
          flipped: kept.flipped
        }
      });
    }
  );

  it('when the face turns past square to where it was picked', () => {
    const picked = pickedTop(10);
    const at89 = turnedTop(89);
    const first = followSectionSource(picked, onFaces(built([at89])), [at89]);
    if (first?.kind !== 'moved') throw new Error('The face did not move.');
    const at91 = turnedTop(91);
    const second = followSectionSource(first.section, onFaces(built([at91])), [
      at91
    ]);
    if (second?.kind !== 'moved') throw new Error('The face did not move.');
    const [a, b] = [first.section.basis!.normal, second.section.basis!.normal];
    // Two degrees apart, so the same side of the plane is kept.
    expect(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).toBeCloseTo(
      Math.cos((2 * Math.PI) / 180),
      9
    );
    expect(second.section.flipped).toBe(first.section.flipped);
  });

  it('when a face a sketch is drawn on turns past square', () => {
    // A sketch attached to the box top by the face's own reference: its
    // plane is found again by the same face resolver, sign and all.
    const picked = pickedTop(10);
    const { ref } = faceSource(picked);
    const onTurned = (degrees: number) => {
      const turned = turnedTop(degrees);
      const { document, sketchId } = addSketchFeature(built([turned]), {
        name: 'Lid sketch',
        planeRef: ref
      });
      return { document, sketchId, turned };
    };
    const at89 = onTurned(89);
    const cut: SectionViewSettings = {
      ...picked,
      source: { kind: 'sketch', sketchId: at89.sketchId, label: 'Lid sketch' }
    };
    const first = followSectionSource(cut, onFaces(at89.document), [
      at89.turned
    ]);
    if (first?.kind !== 'moved') throw new Error('The sketch did not move.');
    const at91 = onTurned(91);
    const second = followSectionSource(
      {
        ...first.section,
        source: { kind: 'sketch', sketchId: at91.sketchId, label: 'Lid sketch' }
      },
      onFaces(at91.document),
      [at91.turned]
    );
    if (second?.kind !== 'moved') throw new Error('The sketch did not move.');
    const [a, b] = [first.section.basis!.normal, second.section.basis!.normal];
    expect(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).toBeCloseTo(
      Math.cos((2 * Math.PI) / 180),
      9
    );
  });

  it('and reads a face found reversed as the plane it was', () => {
    const picked = pickedTop(10);
    const { source, ref } = faceSource(picked);
    // The same face, with the cut's own normal turned the other way: the
    // plane is unchanged, so nothing is rewritten.
    const reversed: SectionViewSettings = {
      ...picked,
      source,
      basis: { origin: [10, 10, 10], normal: [0, 0, -1] },
      offset: 0.05
    };
    expect(ref.faceReference).toBeDefined();
    expect(
      followSectionSource(reversed, onFaces(built([box(10)])), [box(10)])
    ).toEqual({ kind: 'unchanged' });
  });
});

describe('followSectionSource between disconnected bodies', () => {
  it('moves a cut that lands in the gap into the nearer body', () => {
    const slab = (min: number, max: number) =>
      ({
        consumed: false,
        bbox: { min: { x: 0, y: 0, z: min }, max: { x: 20, y: 20, z: max } }
      }) as GeometryBodyRepresentation;
    const bodies = [slab(0, 10), slab(100, 110)];
    const { featureId, document } = withDatum(5);
    const pick = sectionCutOnDatum(document, featureId, bodies);
    if (!pick.ok) throw new Error(pick.reason);
    expect(pick.section.offset).toBe(0);
    // The datum rises to 50, halfway up the gap: the span of both bodies
    // (-50..60 along it) holds 0, yet no body does.
    const follow = followSectionSource(
      pick.section,
      onFaces({
        ...document,
        derived: {
          ...document.derived,
          datumFrames: { [featureId]: lidFrame(50) }
        }
      }),
      bodies
    );
    // The lower body (-50..-40) is nearer: one step (1) in from its top.
    expect(follow).toMatchObject({
      kind: 'moved',
      section: { basis: { origin: [0, 0, 50] }, offset: -41 }
    });
  });
});

describe('followSectionSource on a face whose feature built nothing', () => {
  it('did not resolve, rather than being gone, while it is in History', () => {
    // A cylinder whose height evaluates to 0 fails its build: still in
    // History, with no body built from it.
    const document = addPrimitiveFeature(built([]), {
      name: 'Cylinder 1',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5, height: 0 }
    });
    const feature = listFeaturesInOrder(document).find(
      (candidate) => candidate.data.featureKind === 'primitive'
    )!;
    const picked = pickedTop(10);
    const { source, ref } = faceSource(picked);
    const onCylinder: SectionViewSettings = {
      ...picked,
      source: {
        ...source,
        ref: {
          ...ref,
          bodyId: feature.bodyId!,
          faceReference: {
            ...ref.faceReference!,
            producingFeatureId: feature.featureId
          }
        }
      }
    };
    expect(followSectionSource(onCylinder, onFaces(document), [])).toEqual({
      kind: 'lost',
      reason: 'unresolved',
      note: sectionSourceLostNote('Face 1 · Body 1', 'unresolved')
    });
    // Deleted from History, it is gone.
    const deleted = deleteFeature(document, { featureId: feature.featureId });
    expect(followSectionSource(onCylinder, onFaces(deleted), [])).toMatchObject(
      { kind: 'lost', reason: 'gone' }
    );
  });
});
