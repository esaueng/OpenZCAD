import { describe, expect, it } from 'vitest';
import {
  toBodyId,
  toEntityId,
  toFeatureId,
  toSketchId,
  type BodyRepresentation,
  type BodyTopology,
  type FaceTopologyReferenceV5
} from '@openzcad/shared';
import {
  buildModelingOperationSubmission,
  modelingFaceOptions,
  modelingFormValidation,
  modelingFormValidationReason,
  modelingOperationDisabledReason
} from './modelingOperations';

const bodyId = toBodyId('body_modeling');
const reference: FaceTopologyReferenceV5 = {
  kind: 'face',
  producingFeatureId: toFeatureId('feat_box'),
  lineageName: 'primitive.box.face.z-max',
  currentHash: 42,
  witnessVersion: 1,
  witness: {
    surfaceType: 'plane',
    perimeter: 120,
    centroid: [0, 0, 30_000_000],
    analytic: {
      kind: 'plane',
      normal: [0, 0, 1_000_000_000],
      offset: 30_000_000
    },
    closure: { u: 'open', v: 'open' }
  }
};
const topology: BodyTopology = {
  faces: [
    {
      topologyId: 'face:42',
      hash: 42,
      reference,
      triangleStart: 0,
      triangleCount: 2,
      geometry: {
        surfaceType: 'plane',
        area: 200,
        center: { x: 5, y: 10, z: 30 },
        normal: { x: 0, y: 0, z: 1 }
      }
    }
  ],
  edges: []
};

describe('modeling operation form contracts', () => {
  it('preserves expression-valued mirror fields in the command input', () => {
    const submission = buildModelingOperationSubmission({
      operation: 'mirror',
      value: {
        name: ' Mirror copy ',
        targetBodyId: bodyId,
        origin: { x: 'width / 2', y: '0', z: '0' },
        normal: { x: '1', y: '0', z: '0' }
      }
    });

    expect(submission).toEqual({
      operation: 'mirror',
      input: {
        name: 'Mirror copy',
        targetBodyId: bodyId,
        plane: {
          origin: { x: 'width / 2', y: 0, z: 0 },
          normal: { x: 1, y: 0, z: 0 }
        }
      }
    });
  });

  it('projects semantic topology labels and complete shell references', () => {
    const faces = modelingFaceOptions(topology);
    expect(faces[0]?.label).toBe('Plane face box · face · z max · #0000002a');
    // With a body to resolve against, the viewport's name leads and the
    // lineage moves to the tooltip.
    const named = modelingFaceOptions(topology, {
      topology
    } as unknown as BodyRepresentation);
    expect(named[0]?.label).toBe('Top face');
    expect(named[0]?.detail).toBe('Plane face box · face · z max · #0000002a');
    expect(
      buildModelingOperationSubmission(
        {
          operation: 'shell',
          value: {
            name: 'Open top',
            targetBodyId: bodyId,
            thickness: 'wall / 2',
            openingFaceHashes: [42]
          }
        },
        faces
      )
    ).toEqual({
      operation: 'shell',
      input: {
        name: 'Open top',
        targetBodyId: bodyId,
        openingFaceHashes: [42],
        openingFaceReferences: [reference],
        thickness: 'wall / 2'
      }
    });
  });

  describe('a saved face an upstream edit renamed (#2131, #2117)', () => {
    // The stock grew: the top the shell opened is now hash 77, and the
    // lineage the shell saved names it.
    const live = (hash: number, lineageName = reference.lineageName) => ({
      topologyId: `face:${hash}`,
      hash,
      reference: { ...reference, lineageName, currentHash: hash },
      triangleStart: 0,
      triangleCount: 2,
      geometry: {
        surfaceType: 'plane',
        area: 200,
        center: { x: 5, y: 10, z: 33 },
        normal: { x: 0, y: 0, z: 1 }
      }
    });
    const options = (...faces: ReturnType<typeof live>[]) =>
      modelingFaceOptions({ faces, edges: [] });
    const shell = (
      hashes: number[],
      references: (FaceTopologyReferenceV5 | null)[] | undefined,
      faces: ReturnType<typeof modelingFaceOptions>
    ) =>
      buildModelingOperationSubmission(
        {
          operation: 'shell',
          value: {
            name: 'Shell',
            targetBodyId: bodyId,
            thickness: '2.5',
            openingFaceHashes: hashes,
            ...(references ? { openingFaceReferences: references } : {})
          }
        },
        faces
      );

    it('binds the face its lineage names and keeps the saved pair', () => {
      expect(
        shell(
          [42],
          [reference],
          options(live(77), live(78, 'primitive.box.face.z-min'))
        )
      ).toMatchObject({
        input: { openingFaceHashes: [42], openingFaceReferences: [reference] }
      });
      const hole = buildModelingOperationSubmission(
        {
          operation: 'hole',
          value: {
            name: 'Hole',
            targetBodyId: bodyId,
            faceHash: 42,
            faceReference: reference,
            style: 'simple',
            diameter: '5',
            depthMode: 'through',
            depth: '10',
            counterboreDiameter: '9',
            counterboreDepth: '3',
            countersinkDiameter: '10',
            countersinkAngleDeg: '90',
            position: { u: '0', v: '0' }
          }
        },
        options(live(77))
      );
      expect(hole).toMatchObject({
        input: { faceHash: 42, faceReference: reference }
      });
    });

    it('still refuses a hash alone, a lineage two faces share, or a removed face', () => {
      // Without its reference the renamed hash names nothing.
      expect(() => shell([42], undefined, options(live(77)))).toThrow(
        'Face hash 42 did not resolve uniquely.'
      );
      // A split top: both pieces carry the saved lineage, so neither is it.
      expect(() =>
        shell([42], [reference], options(live(77), live(79)))
      ).toThrow('Face hash 42 did not resolve uniquely.');
      // The face is gone: another lineage is not a substitute.
      expect(() =>
        shell([42], [reference], options(live(77, 'primitive.box.face.y-max')))
      ).toThrow('Face hash 42 did not resolve uniquely.');
      // A reference that is not this hash's is not used to rebind it.
      expect(() =>
        shell([42], [{ ...reference, currentHash: 43 }], options(live(77)))
      ).toThrow('Face hash 42 did not resolve uniquely.');
    });

    it('refuses a lineage two faces share even when the hash picks one', () => {
      // Replay refuses the shared name too (`ambiguous-lineage`).
      const picked = { ...reference, currentHash: 79 };
      expect(() => shell([79], [picked], options(live(77), live(79)))).toThrow(
        'Face hash 79 did not resolve uniquely.'
      );
    });

    it('binds a saved pair on a hash two faces share by its lineage, and refuses a click', () => {
      // A sphere's hemispheres: one hash, two names. A click is its hash
      // alone (the workspace resolves it to the first face with the hash),
      // so it refuses; a saved pair resolves by its name, as replay does.
      const upper = live(80, 'primitive.sphere.face.upper');
      const lower = {
        ...live(80, 'primitive.sphere.face.lower'),
        topologyId: 'face:80b'
      };
      expect(() => shell([80], undefined, options(upper, lower))).toThrow(
        'Face hash 80 did not resolve uniquely.'
      );
      const bound = shell([80], [lower.reference], options(upper, lower));
      expect(bound).toMatchObject({
        input: {
          openingFaceHashes: [80],
          openingFaceReferences: [lower.reference]
        }
      });
    });

    it('falls back from a lineage that is gone only to an unnamed face', () => {
      // As replay: the saved name is gone, and the hash is now a face
      // published under another name, or one published under none.
      const renamed = live(42, 'primitive.box.face.y-max');
      expect(() => shell([42], [reference], options(renamed))).toThrow(
        'Face hash 42 did not resolve uniquely.'
      );
      const { reference: _name, ...unnamed } = live(42);
      expect(
        shell(
          [42],
          [reference],
          modelingFaceOptions({ faces: [unnamed], edges: [] })
        )
      ).toMatchObject({
        input: { openingFaceHashes: [42], openingFaceReferences: [reference] }
      });
    });

    it('refuses two openings that land on one face', () => {
      const stale = { ...reference, currentHash: 41 };
      expect(() =>
        shell([42, 41], [reference, stale], options(live(77)))
      ).toThrow('Face hash 41 did not resolve uniquely.');
    });
  });

  it('tells a missing choice apart from a value that does not resolve', () => {
    expect(
      modelingFormValidation(
        {
          operation: 'thicken',
          value: {
            name: 'Thicken',
            targetBodyId: bodyId,
            faceHash: null,
            thickness: '2'
          }
        },
        {}
      )
    ).toEqual({
      kind: 'missing',
      reason:
        'Click the face to thicken in the viewport, or select it in the list.'
    });
    expect(
      modelingFormValidation(
        {
          operation: 'thicken',
          value: {
            name: 'Thicken',
            targetBodyId: bodyId,
            faceHash: 42,
            thickness: 'wall'
          }
        },
        {}
      )
    ).toMatchObject({ kind: 'invalid' });
  });

  it('validates positive values and a non-zero mirror normal', () => {
    expect(
      modelingFormValidationReason(
        {
          operation: 'mirror',
          value: {
            name: 'Mirror',
            targetBodyId: bodyId,
            origin: { x: '0', y: '0', z: '0' },
            normal: { x: 'axis', y: '0', z: '0' }
          }
        },
        { axis: 0 }
      )
    ).toBe('Mirror plane normal must be non-zero.');
    expect(
      modelingFormValidationReason(
        {
          operation: 'solid-offset',
          value: {
            name: 'Offset',
            targetBodyId: bodyId,
            distance: '-wall'
          }
        },
        { wall: 2 }
      )
    ).toBe('Solid offset distance must resolve to a positive value.');
  });

  it('does not read a stored position on sketch points (M01 review)', () => {
    const hole = (points?: { sketchId: string; pointIds: string[] }) =>
      modelingFormValidationReason(
        {
          operation: 'hole',
          value: {
            name: 'Hole',
            targetBodyId: bodyId,
            faceHash: 42,
            style: 'simple',
            diameter: '6',
            depthMode: 'through',
            depth: '10',
            counterboreDiameter: '11',
            counterboreDepth: '3',
            countersinkDiameter: '12',
            countersinkAngleDeg: '90',
            // A parameter deleted since the hole was moved onto points.
            position: { u: 'gone', v: '0' },
            ...(points ? { points: points as never } : {})
          }
        },
        {}
      );
    expect(hole()).toBe('Hole fields must be valid expressions.');
    expect(hole({ sketchId: 'sketch_a', pointIds: ['p_a'] })).toBeNull();
  });

  it('names every combination a guide rail or an apex point cannot take', () => {
    const sweep = (guideId: string, mode: 'standard' | 'smooth') =>
      modelingFormValidationReason(
        {
          operation: 'sweep',
          value: {
            name: 'Sweep',
            profileId: 'profile',
            pathId: 'path',
            mode,
            guideId
          }
        },
        {}
      );
    expect(sweep('', 'smooth')).toBeNull();
    expect(sweep('rail', 'standard')).toBeNull();
    expect(sweep('path', 'standard')).toMatch(
      /must be a different path from the sweep path/
    );
    // `guidedSweep` takes no surface-mode control, so the adapter refuses this
    // rather than rebuilding the body at a surfacing nobody asked for. The
    // form has to say so before the edit is saved.
    expect(sweep('rail', 'smooth')).toMatch(/needs Standard surface mode/);
    expect(
      modelingFormValidationReason(
        {
          operation: 'loft',
          value: {
            name: 'Loft',
            sectionIds: ['lower', 'upper'],
            mode: 'smooth',
            endPoint: { x: '0', y: '0', z: '15' }
          }
        },
        {}
      )
    ).toMatch(/needs Ruled mode/);
  });

  it('rejects helical sweeps above the bounded turn count', () => {
    expect(
      modelingFormValidationReason(
        {
          operation: 'helical-sweep',
          value: {
            name: 'Helix',
            profileId: 'profile',
            axisOrigin: { x: '0', y: '0', z: '0' },
            axisDirection: { x: '0', y: '0', z: '1' },
            radius: '2',
            pitch: '1',
            turns: '101'
          }
        },
        {}
      )
    ).toMatch(/must not exceed 100/);
  });

  /**
   * K0.6 gave imported bodies persistent references, and their lineage name IS
   * the fingerprint because an import has no feature contract to name faces
   * from. Spelling it out would read "Plane face import · step · face ·
   * 3f2a1b7c · #3f2a1b7c", so an imported face keeps the positional label.
   */
  it('does not render a content-addressed import name as an identity', () => {
    const imported = modelingFaceOptions({
      ...topology,
      faces: [
        {
          ...topology.faces[0]!,
          reference: {
            ...reference,
            lineageName: 'import.step.face.0000002a'
          }
        }
      ]
    });
    expect(imported[0]?.label).toBe('Plane face 1 · #0000002a');
  });

  it('allows solid offset on any ready body with one kernel', () => {
    // The OpenCascade convex-planar refusal used to answer here. Z5 deleted
    // the kernel that needed it, so a ready body with a live target is now
    // simply offsettable; the assertion is that nothing refuses it silently.
    expect(
      modelingOperationDisabledReason('solid-offset', {
        exactState: 'ready',
        hasTargetBody: true
      })
    ).toBeNull();
  });

  it('preserves ordered loft sections and parametric helical inputs', () => {
    const profiles = ['lower', 'upper'].map((name, index) => ({
      id: name,
      label: name,
      section: {
        sketchId: toSketchId(`sketch_${name}`),
        profile: {
          profileId: `profile_${name}`,
          regionFingerprint: index + 1,
          samplePoint: { x: 0, y: 0 },
          sourceArea: 10 + index
        }
      }
    }));
    expect(
      buildModelingOperationSubmission(
        {
          operation: 'loft',
          value: {
            name: ' Loft ',
            sectionIds: ['upper', 'lower'],
            mode: 'smooth',
            endPoint: null
          }
        },
        [],
        profiles
      )
    ).toEqual({
      operation: 'loft',
      input: {
        name: 'Loft',
        sections: [profiles[1]!.section, profiles[0]!.section],
        mode: 'smooth'
      }
    });
    expect(
      buildModelingOperationSubmission(
        {
          operation: 'helical-sweep',
          value: {
            name: 'Helix',
            profileId: 'lower',
            axisOrigin: { x: '0', y: '0', z: 'base' },
            axisDirection: { x: '0', y: '0', z: '1' },
            radius: 'coil_radius',
            pitch: '-5',
            turns: '3'
          }
        },
        [],
        profiles
      )
    ).toMatchObject({
      operation: 'helical-sweep',
      input: {
        axisOrigin: { x: 0, y: 0, z: 'base' },
        radius: 'coil_radius',
        pitch: -5,
        turns: 3
      }
    });
  });

  it('builds sweep paths and face modifiers with persistent references', () => {
    const profile = {
      id: 'profile',
      label: 'Profile',
      section: {
        sketchId: toSketchId('sketch_profile'),
        profile: {
          profileId: 'profile_1',
          regionFingerprint: 1,
          samplePoint: { x: 0, y: 0 },
          sourceArea: 4
        }
      }
    };
    const path = {
      id: 'path',
      label: 'Path',
      path: {
        sketchId: toSketchId('sketch_path'),
        entityIds: [toEntityId('entity_path')]
      }
    };
    expect(
      buildModelingOperationSubmission(
        {
          operation: 'sweep',
          value: {
            name: 'Sweep',
            profileId: 'profile',
            pathId: 'path',
            mode: 'standard',
            guideId: ''
          }
        },
        [],
        [profile],
        [path]
      )
    ).toEqual({
      operation: 'sweep',
      input: {
        name: 'Sweep',
        profile: profile.section,
        path: path.path,
        mode: 'standard',
        // #2841: a sampled sweep chains its path from the profile's end.
        pathOrder: 'chained'
      }
    });
    expect(
      buildModelingOperationSubmission(
        {
          operation: 'draft',
          value: {
            name: 'Draft',
            targetBodyId: bodyId,
            faceHashes: [42],
            pullDirection: { x: '0', y: '0', z: '1' },
            neutralPoint: { x: '0', y: '0', z: '0' },
            angleDeg: '3'
          }
        },
        modelingFaceOptions(topology)
      )
    ).toMatchObject({
      operation: 'draft',
      input: { faceHashes: [42], faceReferences: [reference], angleDeg: 3 }
    });
  });

  it('marks a new hole as measured from the entry face centroid', () => {
    const holeState = (faceHash: number) =>
      ({
        operation: 'hole',
        value: {
          name: 'Bore',
          targetBodyId: bodyId,
          faceHash,
          style: 'simple',
          diameter: '6',
          depthMode: 'through',
          depth: '10',
          counterboreDiameter: '11',
          counterboreDepth: '3',
          countersinkDiameter: '12',
          countersinkAngleDeg: '90',
          position: { u: '0', v: '0' }
        }
      }) as Parameters<typeof buildModelingOperationSubmission>[0];

    // A face that reports an area centroid anchors the hole on it, so that
    // (0, 0) means the middle of the face rather than its vertex mean.
    const centred: BodyTopology = {
      ...topology,
      faces: [
        {
          ...topology.faces[0]!,
          geometry: {
            ...topology.faces[0]!.geometry!,
            centroid: { x: 4, y: 9, z: 30 }
          }
        }
      ]
    };
    expect(
      buildModelingOperationSubmission(
        holeState(42),
        modelingFaceOptions(centred)
      )
    ).toMatchObject({
      operation: 'hole',
      input: { faceHash: 42, positionAnchor: 'centroid' }
    });

    // M01 (schema v150): a face that also reports its outer boundary's own
    // centroid anchors the hole there, which other holes never move.
    const outlined: BodyTopology = {
      ...centred,
      faces: [
        {
          ...centred.faces[0]!,
          geometry: {
            ...centred.faces[0]!.geometry!,
            outerCentroid: { x: 5, y: 9, z: 30 }
          }
        }
      ]
    };
    expect(
      buildModelingOperationSubmission(
        holeState(42),
        modelingFaceOptions(outlined)
      )
    ).toMatchObject({
      operation: 'hole',
      input: { faceHash: 42, positionAnchor: 'outer-centroid' }
    });

    // A face that cannot report one keeps the old anchor, and says so by
    // leaving the marker off — the rebuild reads its absence, not its value.
    const submission = buildModelingOperationSubmission(
      holeState(42),
      modelingFaceOptions(topology)
    );
    expect(submission.input).not.toHaveProperty('positionAnchor');
  });
});

describe('face option order', () => {
  const plane = (
    hash: number,
    normal: { x: number; y: number; z: number },
    center: { x: number; y: number; z: number }
  ): BodyTopology['faces'][number] => ({
    topologyId: `face:${hash}`,
    hash,
    triangleStart: 0,
    triangleCount: 2,
    geometry: { surfaceType: 'plane', area: 10, center, normal }
  });
  // A stepped part: two top faces at different heights, a bottom and a front.
  const faces = [
    plane(1, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 5 }),
    plane(2, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 0 }),
    plane(3, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 40 }),
    plane(4, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 2 })
  ];
  const optionsFor = (ordered: BodyTopology['faces']) => {
    const topology: BodyTopology = { faces: ordered, edges: [] };
    return modelingFaceOptions(topology, {
      topology
    } as unknown as BodyRepresentation).map((face) => [face.label, face.hash]);
  };

  it('keeps one order and one numbering whatever order the kernel reports', () => {
    const expected = [
      // Same-named faces numbered highest first.
      ['Top face (1)', 3],
      ['Top face (2)', 1],
      ['Bottom face', 2],
      ['Front face', 4]
    ];
    expect(optionsFor(faces)).toEqual(expected);
    expect(optionsFor([...faces].reverse())).toEqual(expected);
    expect(optionsFor([faces[2]!, faces[0]!, faces[3]!, faces[1]!])).toEqual(
      expected
    );
  });
});
