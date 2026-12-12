import { describe, expect, it } from 'vitest';
import type {
  FaceTopologyReferenceV5,
  FeatureId,
  FeatureNode
} from '@openzcad/shared';
import { toSketchId, toEntityId } from '@openzcad/shared';
import {
  modelingFeatureIsEditable,
  modelingFeatureEditReferences,
  buildModelingOperationSubmission,
  type ModelingProfileOption,
  type ModelingPathOption,
  type EditableModelingFeatureData,
  type ModelingFaceOption,
  modelingFeatureUpdate,
  modelingFormStateFromFeature,
  type ModelingOperationSubmission
} from './modelingOperations';

const hole: Extract<FeatureNode['data'], { featureKind: 'hole' }> = {
  featureKind: 'hole',
  targetBodyId: 'body_plate' as never,
  faceHash: 3697740096,
  style: 'counterbore',
  diameter: 'd',
  depthMode: 'blind',
  depth: 10,
  counterboreDiameter: 11,
  counterboreDepth: 3,
  position: { u: 30, v: -20 }
};

describe('editing a modeling feature through its creation form', () => {
  it('lifts stored hole data into the form, expressions as written', () => {
    expect(modelingFormStateFromFeature('Bolt hole', hole)).toEqual({
      operation: 'hole',
      value: {
        name: 'Bolt hole',
        targetBodyId: 'body_plate',
        faceHash: 3697740096,
        style: 'counterbore',
        diameter: 'd',
        depthMode: 'blind',
        depth: '10',
        counterboreDiameter: '11',
        counterboreDepth: '3',
        countersinkDiameter: '12',
        countersinkAngleDeg: '90',
        position: { u: '30', v: '-20' }
      }
    });
  });

  it('turns a submission into a patch of exactly the stored keys', () => {
    const submission: ModelingOperationSubmission = {
      operation: 'hole',
      input: {
        name: 'Bolt hole',
        targetBodyId: 'body_plate' as never,
        faceHash: 3697740096,
        style: 'simple',
        diameter: 8,
        depthMode: 'through',
        position: { u: 30, v: -20 },
        positionAnchor: 'centroid'
      }
    };
    expect(modelingFeatureUpdate('feat_hole' as FeatureId, submission)).toEqual(
      {
        featureId: 'feat_hole',
        name: 'Bolt hole',
        data: {
          featureKind: 'hole',
          targetBodyId: 'body_plate',
          faceHash: 3697740096,
          style: 'simple',
          diameter: 8,
          depthMode: 'through',
          position: { u: 30, v: -20 }
        },
        // A face picked without a lineage name drops the saved one's.
        clearData: ['faceReference']
      }
    );
    expect(modelingFeatureIsEditable('hole')).toBe(true);
    expect(modelingFeatureIsEditable('primitive')).toBe(false);
  });

  it('lifts and patches the plane and face kinds through the same seam', () => {
    expect(
      modelingFormStateFromFeature('Mirror', {
        featureKind: 'mirror',
        targetBodyId: 'body_arm' as never,
        plane: {
          origin: { x: 0, y: 'w / 2', z: 0 },
          normal: { x: 1, y: 0, z: 0 }
        }
      })
    ).toEqual({
      operation: 'mirror',
      value: {
        name: 'Mirror',
        targetBodyId: 'body_arm',
        origin: { x: '0', y: 'w / 2', z: '0' },
        normal: { x: '1', y: '0', z: '0' }
      }
    });
    expect(
      modelingFeatureUpdate('feat_shell' as FeatureId, {
        operation: 'shell',
        input: {
          name: 'Shell',
          targetBodyId: 'body_cup' as never,
          openingFaceHashes: [7, 9],
          thickness: 1.5
        }
      })
    ).toEqual({
      featureId: 'feat_shell',
      name: 'Shell',
      data: {
        featureKind: 'shell',
        targetBodyId: 'body_cup',
        openingFaceHashes: [7, 9],
        thickness: 1.5
      },
      clearData: ['openingFaceReferences']
    });
    expect(modelingFeatureIsEditable('mirror')).toBe(true);
    expect(modelingFeatureIsEditable('primitive')).toBe(false);
  });
});

describe('a face set an edit submits replaces the saved references (#3245, #3264)', () => {
  const named = (hash: number, lineageName: string) =>
    ({
      kind: 'face',
      producingFeatureId: 'feat_box',
      lineageName,
      currentHash: hash
    }) as unknown as FaceTopologyReferenceV5;
  const face = (
    hash: number,
    reference?: FaceTopologyReferenceV5
  ): ModelingFaceOption => ({
    hash,
    topologyId: `face_${hash}`,
    label: `Face ${hash}`,
    surfaceType: 'plane',
    ...(reference ? { reference } : {}),
    hasCentroid: true,
    hasOuterCentroid: true
  });
  const top = named(11, 'top');
  const options = [face(11, top), face(12), face(13, named(99, 'later'))];
  const body = 'body_a' as never;

  it('sends the reference of each face that has one, beside an unnamed face', () => {
    const shell = buildModelingOperationSubmission(
      {
        operation: 'shell',
        value: {
          name: 'Shell',
          targetBodyId: body,
          thickness: '2',
          openingFaceHashes: [11, 12]
        }
      },
      options
    );
    expect(shell.input).toMatchObject({
      openingFaceHashes: [11, 12],
      openingFaceReferences: [top]
    });
    const draft = buildModelingOperationSubmission(
      {
        operation: 'draft',
        value: {
          name: 'Draft',
          targetBodyId: body,
          faceHashes: [12, 11],
          pullDirection: { x: '0', y: '0', z: '1' },
          neutralPoint: { x: '0', y: '0', z: '0' },
          angleDeg: '3'
        }
      },
      options
    );
    expect(draft.input).toMatchObject({
      faceHashes: [12, 11],
      faceReferences: [top]
    });
    // A reference saved at another hash says nothing about this face.
    const stray = buildModelingOperationSubmission(
      {
        operation: 'shell',
        value: {
          name: 'Shell',
          targetBodyId: body,
          thickness: '2',
          openingFaceHashes: [12, 13]
        }
      },
      options
    );
    expect(stray.input).not.toHaveProperty('openingFaceReferences');
  });

  it('clears each kind’s saved references when the submission sends none', () => {
    const update = (submission: ModelingOperationSubmission) =>
      modelingFeatureUpdate('feat' as FeatureId, submission)!;
    const base = { name: 'F', targetBodyId: body };
    const draft = {
      ...base,
      faceHashes: [12],
      pullDirection: { x: 0, y: 0, z: 1 },
      neutralPoint: { x: 0, y: 0, z: 0 },
      angleDeg: 3
    };
    const hole = {
      ...base,
      faceHash: 12,
      style: 'simple' as const,
      diameter: 5,
      depthMode: 'through' as const,
      position: { u: 0, v: 0 }
    };
    const shell = { ...base, openingFaceHashes: [12], thickness: 2 };
    const thicken = { ...base, faceHash: 12, thickness: 2 };
    expect(update({ operation: 'shell', input: shell }).clearData).toEqual([
      'openingFaceReferences'
    ]);
    expect(update({ operation: 'draft', input: draft }).clearData).toEqual([
      'faceReferences'
    ]);
    expect(update({ operation: 'hole', input: hole }).clearData).toEqual([
      'faceReference'
    ]);
    expect(update({ operation: 'thicken', input: thicken }).clearData).toEqual([
      'faceReference'
    ]);
    // Sent, a set's references replace the saved ones: nothing to clear.
    for (const kept of [
      update({
        operation: 'shell',
        input: { ...shell, openingFaceReferences: [top] }
      }),
      update({
        operation: 'draft',
        input: { ...draft, faceReferences: [top] }
      }),
      update({ operation: 'hole', input: { ...hole, faceReference: top } }),
      update({
        operation: 'thicken',
        input: { ...thicken, faceReference: top }
      })
    ]) {
      expect(kept).not.toHaveProperty('clearData');
      expect(JSON.stringify(kept.data)).toContain('"lineageName":"top"');
    }
    // Nothing saved to clear: an edit writes no clearing at all.
    const without = modelingFeatureUpdate(
      'feat' as FeatureId,
      { operation: 'shell', input: shell },
      { featureKind: 'shell', ...shell }
    );
    expect(without).not.toHaveProperty('clearData');
    expect(
      modelingFeatureUpdate(
        'feat' as FeatureId,
        { operation: 'thicken', input: thicken },
        { featureKind: 'thicken', ...thicken, faceReference: top }
      )!.clearData
    ).toEqual(['faceReference']);
    expect(
      update({
        operation: 'solid-offset',
        input: { ...base, distance: 1 }
      })
    ).not.toHaveProperty('clearData');
  });
});

const profiles: ModelingProfileOption[] = ['lower', 'upper', 'other'].map(
  (id, i) => ({
    id: `option_${id}`,
    label: id,
    section: {
      sketchId: toSketchId(`sketch_${id}`),
      profile: {
        profileId: `profile_${id}`,
        regionFingerprint: i + 1,
        sourceArea: 4,
        samplePoint: { x: 0, y: 0 },
        sourceEntityIds: [`entity_${id}`]
      }
    }
  })
);
const paths: ModelingPathOption[] = [
  {
    id: 'path',
    label: 'Path',
    path: {
      sketchId: toSketchId('path_sketch'),
      entityIds: ['first', 'second', 'unused'].map(toEntityId)
    }
  },
  {
    id: 'rail',
    label: 'Rail',
    path: {
      sketchId: toSketchId('rail_sketch'),
      entityIds: ['rail_first'].map(toEntityId)
    }
  }
];
const loft = {
  featureKind: 'loft',
  sections: [profiles[1]!.section, profiles[0]!.section],
  mode: 'smooth'
} satisfies EditableModelingFeatureData;
const apexLoft = {
  featureKind: 'loft',
  sections: [profiles[1]!.section, profiles[0]!.section],
  mode: 'ruled',
  endPoint: { x: 1, y: 2, z: 'top + 3' }
} satisfies EditableModelingFeatureData;
const sweep = {
  featureKind: 'sweep',
  profile: profiles[1]!.section,
  path: {
    sketchId: paths[0]!.path.sketchId,
    entityIds: ['second', 'first'].map(toEntityId)
  },
  mode: 'smooth'
} satisfies EditableModelingFeatureData;
const guidedSweep = {
  featureKind: 'sweep',
  profile: profiles[1]!.section,
  path: {
    sketchId: paths[0]!.path.sketchId,
    entityIds: ['second', 'first'].map(toEntityId)
  },
  mode: 'standard',
  guide: paths[1]!.path
} satisfies EditableModelingFeatureData;
const helix = {
  featureKind: 'helical-sweep',
  profile: profiles[1]!.section,
  axisOrigin: { x: 'origin / 2', y: 0, z: 'height' },
  axisDirection: { x: 0, y: 'tilt', z: 1 },
  radius: 'r + 2',
  pitch: 'pitch / 2',
  turns: 'n'
} satisfies EditableModelingFeatureData;
const inPlaceHelix = {
  ...helix,
  construction: 'in-place'
} satisfies EditableModelingFeatureData;

function roundTrip(data: EditableModelingFeatureData, live = profiles) {
  const initial = modelingFormStateFromFeature('Authored', data, live, paths);
  const options = modelingFeatureEditReferences(data, live, paths);
  return modelingFeatureUpdate(
    'feature_authored' as FeatureId,
    buildModelingOperationSubmission(
      initial,
      [],
      options.profiles,
      options.paths
    )
  );
}

/**
 * Absent optional data an edit has to be able to get back to. A patch skips
 * undefined values, so a round trip of a feature without an apex point or a
 * guide rail names those keys in `clearData` rather than leaving a stale one
 * behind.
 */
const CLEARED_ON_ROUND_TRIP: Partial<Record<string, readonly string[]>> = {
  loft: ['endPoint'],
  sweep: ['guide']
};

describe('profile feature editing', () => {
  it.each([loft, apexLoft, sweep, guidedSweep, helix, inPlaceHelix])(
    'round trips $featureKind without losing authored fields or references',
    (data) => {
      expect(modelingFeatureIsEditable(data.featureKind)).toBe(true);
      const cleared = (CLEARED_ON_ROUND_TRIP[data.featureKind] ?? []).filter(
        (key) => !(key in data)
      );
      expect(roundTrip(data)).toEqual({
        featureId: 'feature_authored',
        name: 'Authored',
        // #2841: an edited sampled sweep chains its path from the profile's
        // end; nothing else changes.
        data:
          data.featureKind === 'sweep' && !('construction' in data)
            ? { ...data, pathOrder: 'chained' }
            : data,
        ...(cleared.length === 0 ? {} : { clearData: cleared })
      });
    }
  );

  it('preserves loft section order and sweep mode and path selection', () => {
    expect(
      modelingFormStateFromFeature('Loft', loft, [...profiles].reverse())
    ).toEqual({
      operation: 'loft',
      value: {
        name: 'Loft',
        sectionIds: ['option_upper', 'option_lower'],
        mode: 'smooth',
        endPoint: null
      }
    });
    expect(
      modelingFormStateFromFeature('Sweep', sweep, profiles, paths)
    ).toEqual({
      operation: 'sweep',
      value: {
        name: 'Sweep',
        profileId: 'option_upper',
        pathId: 'path',
        mode: 'smooth',
        guideId: ''
      }
    });
  });

  it('lifts an apex point and a guide rail back into the form as written', () => {
    expect(
      modelingFormStateFromFeature('Loft', apexLoft, profiles, paths)
    ).toEqual({
      operation: 'loft',
      value: {
        name: 'Loft',
        sectionIds: ['option_upper', 'option_lower'],
        mode: 'ruled',
        endPoint: { x: '1', y: '2', z: 'top + 3' }
      }
    });
    expect(
      modelingFormStateFromFeature('Sweep', guidedSweep, profiles, paths)
    ).toEqual({
      operation: 'sweep',
      value: {
        name: 'Sweep',
        profileId: 'option_upper',
        pathId: 'path',
        mode: 'standard',
        guideId: 'rail'
      }
    });
  });

  it('recovers changed geometry only through a unique entity set and retains the saved reference', () => {
    const live = profiles.map((option) => ({
      ...option,
      section: {
        ...option.section,
        profile: {
          ...option.section.profile,
          profileId: 'changed',
          regionFingerprint: 99,
          sourceArea: 16,
          samplePoint: { x: 1, y: 1 }
        }
      }
    }));
    expect(roundTrip(loft, live)?.data).toEqual(loft);
  });

  it('resolves a legacy reference without promoting it to a new profile id', () => {
    const legacy = structuredClone(helix);
    if (
      legacy.featureKind !== 'helical-sweep' ||
      legacy.profile.profile.all === true
    )
      throw new Error('fixture');
    delete legacy.profile.profile.profileId;
    delete legacy.profile.profile.sourceEntityIds;
    expect(roundTrip(legacy)?.data).toEqual(legacy);
  });

  it('uses live references when the user explicitly selects another profile', () => {
    const state = modelingFormStateFromFeature('Sweep', sweep, profiles, paths);
    if (state.operation !== 'sweep') throw new Error('fixture');
    state.value.profileId = profiles[2]!.id;
    const options = modelingFeatureEditReferences(sweep, profiles, paths);
    expect(
      buildModelingOperationSubmission(
        state,
        [],
        options.profiles,
        options.paths
      ).input
    ).toMatchObject({ profile: profiles[2]!.section, path: sweep.path });
  });

  it('refuses missing, cross-sketch and ambiguous identities instead of choosing a default', () => {
    expect(() => roundTrip(helix, [profiles[0]!])).toThrow(
      /no longer resolves uniquely/
    );
    const foreign = {
      ...profiles[1]!,
      section: { ...profiles[1]!.section, sketchId: toSketchId('foreign') }
    };
    expect(() => roundTrip(helix, [foreign])).toThrow(
      /no longer resolves uniquely/
    );
    expect(() =>
      roundTrip(helix, [...profiles, { ...profiles[1]!, id: 'duplicate' }])
    ).toThrow(/no longer resolves uniquely/);
    const changed = {
      ...profiles[1]!,
      section: {
        ...profiles[1]!.section,
        profile: { ...profiles[1]!.section.profile, profileId: 'changed' }
      }
    };
    expect(() =>
      roundTrip(helix, [changed, { ...changed, id: 'duplicate' }])
    ).toThrow(/no longer resolves uniquely/);
  });

  it('refuses entity-wide and duplicate resolved loft sections', () => {
    expect(() =>
      roundTrip({
        ...helix,
        profile: {
          sketchId: profiles[1]!.section.sketchId,
          profile: { all: true, sourceEntityIds: ['entity_upper'] }
        }
      })
    ).toThrow(/Entity-wide/);
    expect(() =>
      roundTrip({
        ...loft,
        sections: [profiles[1]!.section, profiles[1]!.section]
      })
    ).toThrow(/same profile/);
  });

  it('refuses missing or duplicate path entities and ambiguous path options', () => {
    for (const livePaths of [
      [],
      [
        {
          ...paths[0]!,
          path: { ...paths[0]!.path, entityIds: [toEntityId('first')] }
        }
      ],
      [...paths, paths[0]!]
    ]) {
      expect(() =>
        modelingFeatureEditReferences(sweep, profiles, livePaths)
      ).toThrow(/Saved path entities/);
    }
    expect(() =>
      modelingFeatureEditReferences(
        {
          ...sweep,
          path: {
            ...sweep.path,
            entityIds: [toEntityId('first'), toEntityId('first')]
          }
        },
        profiles,
        paths
      )
    ).toThrow(/Saved path entities/);
  });
});

describe('split keep-original (M11)', () => {
  const split: Extract<FeatureNode['data'], { featureKind: 'split' }> = {
    featureKind: 'split',
    targetBodyId: 'body_block' as never,
    plane: {
      origin: { x: 5, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 }
    },
    secondBodyId: 'body_back' as never
  };

  it('reopens a kept original and stores only `true`', () => {
    const state = modelingFormStateFromFeature('Split', {
      ...split,
      keepOriginal: true
    });
    expect(state).toMatchObject({
      operation: 'split',
      value: { keepOriginal: true }
    });
    const submission = buildModelingOperationSubmission(state);
    expect(submission).toMatchObject({
      operation: 'split',
      input: { keepOriginal: true }
    });
    expect(
      modelingFeatureUpdate('feat_split' as FeatureId, submission)
    ).toMatchObject({
      data: { featureKind: 'split', keepOriginal: true }
    });
  });

  it('clears the field, never storing `false`, when the box is unticked', () => {
    const state = modelingFormStateFromFeature('Split', split);
    expect(state.value).not.toHaveProperty('keepOriginal');
    const submission = buildModelingOperationSubmission({
      ...state,
      value: { ...state.value, keepOriginal: false }
    } as typeof state);
    expect(submission.input).not.toHaveProperty('keepOriginal');
    const update = modelingFeatureUpdate('feat_split' as FeatureId, submission);
    expect(update?.data).not.toHaveProperty('keepOriginal');
    expect(update?.clearData).toEqual(['keepOriginal']);
  });
});

it('refuses saved boundary mismatch before matching a section by profile id or source entities', () => {
  const saved = structuredClone(helix);
  if (
    saved.featureKind !== 'helical-sweep' ||
    saved.profile.profile.all === true
  )
    throw new Error('fixture');
  const loops = {
    outer: Array.from(
      { length: 4 },
      (_, i) => `b1/ent_rect/rectangle/1/4/e/${i}`
    ),
    holes: []
  };
  saved.profile.profile.sourceBoundaryLoops = loops;
  const live = profiles.map((option) => ({
    ...option,
    section: {
      ...option.section,
      profile:
        option.section.profile.all === true
          ? option.section.profile
          : {
              ...option.section.profile,
              sourceBoundaryLoops: {
                ...loops,
                outer: [...loops.outer, loops.outer[0]!]
              }
            }
    }
  }));
  expect(() =>
    modelingFormStateFromFeature('Helix', saved, live, paths)
  ).toThrow(/topology/);
  const matching = profiles.map((option) => ({
    ...option,
    section: {
      ...option.section,
      profile:
        option.section.profile.all === true
          ? option.section.profile
          : { ...option.section.profile, sourceBoundaryLoops: loops }
    }
  }));
  expect(roundTrip(saved, matching)?.data).toEqual(saved);
});
