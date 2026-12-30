import { describe, expect, it } from 'vitest';
import {
  CAD_PATCH_JSON_SCHEMA,
  type CadPatchOperation
} from '@openzcad/ai-contracts';
import { toFeatureId, toSketchId } from '@openzcad/shared';
import { describeOperation, summarizeOperations } from './describe';

type OperationKind = CadPatchOperation['kind'];
type OperationOf<Kind extends OperationKind> = Extract<
  CadPatchOperation,
  { kind: Kind }
>;

/** Nested measurement records the descriptions never read in full. */
function measured<T>(value: NoInfer<Partial<T>>): T {
  return value as T;
}

const zero = { x: 0, y: 0, z: 0 };

/**
 * One operation of every kind the contract's type allows. A complete record
 * over the kind union, so a kind added to the contract fails the typecheck
 * here until it has a sample — and with it a description.
 */
const SAMPLES: { [Kind in OperationKind]: OperationOf<Kind> } = {
  add_raised_feature_control: {
    kind: 'add_raised_feature_control',
    targetBodyId: 'body_1',
    parameter: 'show_details',
    selection: measured({})
  },
  use_edit_candidate: {
    kind: 'use_edit_candidate',
    candidateId: 'candidate_1',
    targetBodyId: '$plate',
    parameterNames: [],
    analysis: null
  },
  bind_dimension: {
    kind: 'bind_dimension',
    dimension: 'd3',
    name: 'hole_diameter',
    value: null,
    source: {
      key: 'k',
      scope: { bodyIds: ['body_1'], analysis: null },
      label: 'Diameter of 4 equal through holes',
      value: 5.5,
      unit: 'mm',
      count: 4
    }
  },
  set_sketch_relation: {
    kind: 'set_sketch_relation',
    sketchId: toSketchId('sketch_1'),
    constraintId: null,
    relation: measured({ constraintKind: 'distance' })
  },
  set_parameter: { kind: 'set_parameter', name: 'wall', expression: '2.4' },
  rename_parameter: {
    kind: 'rename_parameter',
    name: 'wall',
    newName: 'wall_t'
  },
  delete_parameter: { kind: 'delete_parameter', name: 'wall_t' },
  set_feature_dimension: {
    kind: 'set_feature_dimension',
    featureId: toFeatureId('feat_1'),
    field: 'depth',
    value: 12
  },
  set_sketch_dimension: {
    kind: 'set_sketch_dimension',
    sketchId: toSketchId('sketch_1'),
    objectId: 'circle_1',
    field: 'radius',
    value: 4
  },
  add_primitive: {
    kind: 'add_primitive',
    name: 'Plate',
    localId: 'plate',
    primitiveKind: 'box',
    dimensions: {
      width: 80,
      height: 60,
      depth: 6,
      radius: null,
      bottomRadius: null,
      topRadius: null,
      majorRadius: null,
      minorRadius: null
    }
  },
  delete_feature: { kind: 'delete_feature', featureId: toFeatureId('feat_2') },
  rename_feature: {
    kind: 'rename_feature',
    featureId: toFeatureId('feat_3'),
    name: 'Lid'
  },
  update_feature: {
    kind: 'update_feature',
    featureId: toFeatureId('feat_3'),
    data: { distance: 'width / 2' },
    clearData: ['symmetric']
  },
  add_custom_feature: {
    kind: 'add_custom_feature',
    name: 'Tray',
    targetBodyId: 'body_1',
    script: {
      id: 'acme/tray',
      version: '1.0.0',
      api: 1,
      source: 'script "acme/tray" "1.0.0" api 1 {}',
      digest: '0'
    },
    inputs: {}
  },
  reorder_feature: {
    kind: 'reorder_feature',
    featureId: toFeatureId('feat_3'),
    toIndex: 0
  },
  update_sketch_object: {
    kind: 'update_sketch_object',
    sketchId: toSketchId('sketch_1'),
    objectId: 'ent_1',
    data: { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 }
  },
  add_sketch: {
    kind: 'add_sketch',
    name: 'Profile',
    localId: 'profile',
    plane: 'XY',
    offset: 0,
    objects: []
  },
  add_extrude: {
    kind: 'add_extrude',
    name: 'Body',
    localId: null,
    sketchId: toSketchId('$profile'),
    distance: 10,
    samplePoint: null
  },
  add_revolve: {
    kind: 'add_revolve',
    name: 'Shaft',
    localId: null,
    sketchId: toSketchId('$profile'),
    axis: 'horizontal'
  },
  add_growing_holder_recipe: {
    kind: 'add_growing_holder_recipe',
    name: 'Grow',
    localId: null,
    targetBodyId: 'body_1',
    parameter: 'opening',
    opening: measured({ sourceOpening: 44, axis: 'x' })
  },
  add_growing_holder_hole_control: {
    kind: 'add_growing_holder_hole_control',
    name: 'Bores',
    targetBodyId: 'body_1',
    parameter: 'bore',
    holes: [measured({ sourceDiameter: 4.5 })]
  },
  add_imported_opening_recipe: {
    kind: 'add_imported_opening_recipe',
    editedWidth: 50,
    name: 'Widen',
    localId: null,
    targetBodyId: 'body_1',
    sourceWidth: 40,
    width: 'slot_w',
    axis: 'y',
    regions: [
      { min: zero, max: zero },
      { min: zero, max: zero }
    ]
  },
  add_boolean: {
    kind: 'add_boolean',
    name: 'Box',
    localId: null,
    operation: 'subtract',
    targetBodyIds: ['$outer', '$cavity']
  },
  add_transform: {
    kind: 'add_transform',
    name: 'Place',
    targetBodyId: '$cavity',
    translation: { x: 0, y: 0, z: 5 },
    rotationDeg: zero
  },
  add_direct_edit: {
    kind: 'add_direct_edit',
    name: 'Resize hole',
    targetBodyId: 'body_1',
    operation: measured({ kind: 'resize-through-hole' })
  },
  add_face_sketch: {
    kind: 'add_face_sketch',
    name: 'Top sketch',
    localId: null,
    planeRef: measured({
      faceReference: measured({ lineageName: 'top cap' })
    }),
    objects: []
  },
  add_multi_profile_extrude: {
    kind: 'add_multi_profile_extrude',
    name: 'Bosses',
    localId: null,
    sketchId: toSketchId('$profile'),
    distance: 3,
    samplePoints: [
      { x: 0, y: 0 },
      { x: 10, y: 0 }
    ]
  },
  add_mirror: {
    kind: 'add_mirror',
    name: 'Mirror',
    localId: null,
    targetBodyId: '$plate',
    plane: { origin: zero, normal: { x: 1, y: 0, z: 0 } }
  },
  add_datum_plane: {
    kind: 'add_datum_plane',
    name: 'Lid plane',
    localId: 'lid',
    definition: {
      kind: 'offset',
      source: { type: 'canonical', plane: 'XY', offset: 0 },
      offset: 'box_ht'
    }
  },
  add_datum_plane_v2: {
    kind: 'add_datum_plane_v2',
    name: 'Point plane',
    localId: 'point_plane',
    definition: {
      kind: 'three-point',
      points: [
        { type: 'point', point: zero },
        { type: 'point', point: { x: 'width', y: 0, z: 0 } },
        { type: 'point', point: { x: 0, y: 10, z: 0 } }
      ],
      reverseNormal: true
    }
  },
  update_datum_plane: {
    kind: 'update_datum_plane',
    featureId: '$lid',
    definition: {
      kind: 'parallel-point',
      source: { type: 'datum', datum: '$point_plane' },
      point: { type: 'point', point: { x: 0, y: 0, z: 'height' } }
    }
  },
  add_datum_axis: {
    kind: 'add_datum_axis',
    name: 'Spin axis',
    localId: 'spin',
    definition: {
      kind: 'two-point',
      points: [
        { type: 'point', point: zero },
        { type: 'point', point: { x: 0, y: 0, z: 10 } }
      ],
      reverseDirection: true
    }
  },
  update_datum_axis: {
    kind: 'update_datum_axis',
    featureId: '$spin',
    definition: {
      kind: 'plane-intersection',
      sources: [
        { type: 'canonical', plane: 'XZ', offset: 0 },
        { type: 'canonical', plane: 'YZ', offset: 0 }
      ]
    }
  },
  add_datum_revolve: {
    kind: 'add_datum_revolve',
    name: 'Turned profile',
    localId: 'turned',
    sketchId: '$profile',
    datum: '$spin',
    angleDeg: 'turn_angle'
  },
  add_datum_pattern: {
    kind: 'add_datum_pattern',
    name: 'Ring',
    localId: 'ring',
    targetBodyId: '$plate',
    datum: '$spin',
    count: 4,
    angleDeg: 360
  },
  add_datum_transform: {
    kind: 'add_datum_transform',
    name: 'Turn',
    targetBodyId: '$plate',
    datum: '$spin',
    angleDeg: 90,
    translation: zero
  },
  add_datum_sketch: {
    kind: 'add_datum_sketch',
    name: 'Lid sketch',
    localId: null,
    datum: '$lid',
    objects: [{ objectKind: 'circle', centerX: 0, centerY: 0, radius: 3 }]
  },
  add_datum_mirror: {
    kind: 'add_datum_mirror',
    name: 'Mirror across lid',
    localId: null,
    targetBodyId: '$plate',
    datum: '$lid'
  },
  add_datum_split: {
    kind: 'add_datum_split',
    name: 'Split at lid',
    localId: null,
    targetBodyId: '$plate',
    datum: '$lid'
  },
  add_shell: {
    kind: 'add_shell',
    name: 'Shell',
    localId: null,
    targetBodyId: 'body_1',
    openingFaceHashes: [7],
    openingFaceReferences: [],
    thickness: 2
  },
  add_hole: {
    kind: 'add_hole',
    name: 'Hole',
    localId: null,
    targetBodyId: 'body_1',
    faceHash: 7,
    faceReference: measured({ lineageName: 'top cap' }),
    diameter: 6,
    depthMode: 'blind',
    depth: 'hole_depth',
    position: { u: 0, v: 2 }
  },
  add_solid_offset: {
    kind: 'add_solid_offset',
    name: 'Offset',
    localId: null,
    targetBodyId: 'body_1',
    distance: 0.5
  },
  add_edge_modifier: {
    kind: 'add_edge_modifier',
    name: 'Round',
    localId: null,
    modifier: 'fillet',
    targetBodyId: 'body_1',
    edgeSelector: null,
    edgeHashes: [1, 2],
    size: 1
  },
  add_pattern: {
    kind: 'add_pattern',
    name: 'Holes',
    localId: null,
    targetBodyId: 'body_1',
    patternKind: 'linear',
    count: 4,
    axis: 'x',
    spacing: 20,
    angleDeg: 0
  },
  add_drawing_annotations: {
    kind: 'add_drawing_annotations',
    sheetId: 'dsht_1',
    annotations: [
      {
        annotationKind: 'diameter',
        viewId: 'dvw_1',
        direction: null,
        from: null,
        to: null,
        edgeRefs: ['v1:e1'],
        text: null,
        placementMm: { x: 10, y: 10 },
        decimals: null
      }
    ]
  },
  remove_drawing_annotations: {
    kind: 'remove_drawing_annotations',
    sheetId: 'dsht_1',
    annotationIds: ['dann_1', 'dann_2']
  },
  auto_dimension_drawing: {
    kind: 'auto_dimension_drawing',
    sheetId: 'dsht_1',
    viewIds: ['dvw_front'],
    dimensionKinds: ['linear', 'diameter']
  }
};

/** Every operation kind the model's structured-output schema offers. */
function schemaOperationKinds(): string[] {
  return CAD_PATCH_JSON_SCHEMA.properties.operations.items.anyOf.map(
    (variant) => variant.properties.kind.const
  );
}

describe('patch operation descriptions', () => {
  it('describes every operation kind the proposal schema allows', () => {
    const kinds = schemaOperationKinds();
    // The schema must actually be read: a broken walk would pass vacuously.
    expect(kinds.length).toBeGreaterThan(20);
    for (const kind of kinds) {
      const sample = SAMPLES[kind as OperationKind] as
        CadPatchOperation | undefined;
      expect(sample, `no sample operation for ${kind}`).toBeDefined();
      const line = describeOperation(sample!);
      expect(line, kind).not.toBe('Unknown operation');
      expect(line.trim(), kind).not.toBe('');
    }
  });

  it('describes the app-compiled kinds the schema leaves out', () => {
    for (const sample of Object.values(SAMPLES)) {
      expect(describeOperation(sample), sample.kind).not.toBe(
        'Unknown operation'
      );
    }
  });

  it('reads the measured-edit and parameter kinds the way a reviewer would', () => {
    expect(describeOperation(SAMPLES.use_edit_candidate)).toBe(
      'Measured parameter controls on Plate, at their current values'
    );
    expect(describeOperation(SAMPLES.bind_dimension)).toBe(
      'hole_diameter = 5.5 mm — Diameter of 4 equal through holes'
    );
    expect(describeOperation({ ...SAMPLES.bind_dimension, value: '6' })).toBe(
      'hole_diameter = 6 (was 5.5 mm) — Diameter of 4 equal through holes'
    );
    expect(describeOperation(SAMPLES.rename_parameter)).toBe(
      'Rename parameter wall to wall_t'
    );
    expect(describeOperation(SAMPLES.delete_parameter)).toBe(
      'Delete parameter wall_t'
    );
    expect(describeOperation(SAMPLES.add_shell)).toBe(
      'Shell — shell body_1 at 2, 1 open face'
    );
    expect(describeOperation(SAMPLES.add_hole)).toBe(
      'Hole — drill a 6 hole hole_depth deep into body_1 at u 0, v 2 from the face centre'
    );
    expect(
      describeOperation({
        ...SAMPLES.add_hole,
        depthMode: 'through',
        depth: null
      })
    ).toBe(
      'Hole — drill a 6 through hole into body_1 at u 0, v 2 from the face centre'
    );
    expect(describeOperation(SAMPLES.add_mirror)).toBe(
      'Mirror — mirror Plate across the plane through 0, 0, 0, normal 1, 0, 0'
    );
    expect(describeOperation(SAMPLES.add_datum_plane)).toBe(
      'Lid plane — plane box_ht from XY'
    );
    expect(describeOperation(SAMPLES.add_datum_mirror)).toBe(
      'Mirror across lid — mirror Plate across Lid'
    );
    expect(describeOperation(SAMPLES.add_datum_split)).toBe(
      'Split at lid — split Plate in two at Lid'
    );
  });

  it('describes the history text operations (L15)', () => {
    expect(describeOperation(SAMPLES.update_feature)).toBe(
      'Edit distance, no symmetric on feat_3'
    );
    expect(describeOperation(SAMPLES.add_custom_feature)).toBe(
      'Tray — acme/tray 1.0.0 on body_1'
    );
    expect(describeOperation(SAMPLES.reorder_feature)).toBe(
      'Move feat_3 to step 1'
    );
    expect(describeOperation(SAMPLES.update_sketch_object)).toBe(
      'Edit sketch object ent_1'
    );
  });

  it('makes datum construction, direction, expressions and axis consumers reviewable', () => {
    expect(describeOperation(SAMPLES.add_datum_plane_v2)).toBe(
      'Point plane — plane through (0, 0, 0); (width, 0, 0); (0, 10, 0), normal flipped'
    );
    expect(describeOperation(SAMPLES.update_datum_plane)).toBe(
      'Update Lid — plane parallel to Point Plane, through (0, 0, height)'
    );
    expect(describeOperation(SAMPLES.add_datum_axis)).toBe(
      'Spin axis — axis through (0, 0, 0) and (0, 0, 10), direction flipped'
    );
    expect(describeOperation(SAMPLES.update_datum_axis)).toBe(
      'Update Spin — axis where XZ meets YZ'
    );
    expect(describeOperation(SAMPLES.add_datum_revolve)).toBe(
      'Turned profile — revolve Profile turn_angle° about Spin'
    );
    expect(describeOperation(SAMPLES.add_datum_pattern)).toBe(
      'Ring — circular pattern of Plate, 4 about Spin through 360°'
    );
    expect(describeOperation(SAMPLES.add_datum_transform)).toBe(
      'Turn — rotate Plate 90° about Spin'
    );
  });

  it('identifies the measured face, edge and endpoint instead of replacing sources with positions', () => {
    expect(
      describeOperation({
        ...SAMPLES.add_datum_plane_v2,
        definition: {
          kind: 'offset',
          source: measured({
            type: 'face',
            bodyId: 'body_plate',
            faceReference: measured({ lineageName: 'top cap' })
          }),
          offset: 'clearance'
        }
      })
    ).toBe('Point plane — plane clearance from face top cap on body_plate');
    expect(
      describeOperation({
        ...SAMPLES.add_datum_axis,
        definition: {
          kind: 'two-point',
          points: [
            {
              type: 'edge-vertex',
              bodyId: 'body_plate',
              edgeReference: measured({ lineageName: 'side edge' }),
              end: 1
            },
            { type: 'point', point: { x: 0, y: 0, z: 'height' } }
          ]
        }
      })
    ).toBe(
      'Spin axis — axis through vertex 2 of side edge on body_plate and (0, 0, height)'
    );
  });

  it('counts mirrors, shells, offsets and multi-region extrudes as solids', () => {
    expect(
      summarizeOperations([
        SAMPLES.add_mirror,
        SAMPLES.add_shell,
        SAMPLES.add_solid_offset,
        SAMPLES.add_multi_profile_extrude,
        SAMPLES.rename_parameter
      ])
    ).toEqual({ parameters: 0, bodies: 4, edits: 1 });
  });

  it('counts both halves of a datum split', () => {
    expect(
      summarizeOperations([SAMPLES.add_datum_plane, SAMPLES.add_datum_split])
    ).toEqual({ parameters: 0, bodies: 2, edits: 1 });
  });

  it('counts datum revolve and circular pattern as bodies, and datum Move as an edit', () => {
    expect(
      summarizeOperations([
        SAMPLES.add_datum_plane_v2,
        SAMPLES.update_datum_plane,
        SAMPLES.add_datum_axis,
        SAMPLES.update_datum_axis,
        SAMPLES.add_datum_revolve,
        SAMPLES.add_datum_pattern,
        SAMPLES.add_datum_transform
      ])
    ).toEqual({ parameters: 0, bodies: 2, edits: 5 });
  });
});
