import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  ribBody,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import type { FeatureUpdateInput } from '@openzcad/document-core';
import type {
  BodyId,
  EdgeTopology,
  EdgeTopologyReferenceV5,
  EntityId,
  FaceTopologyReferenceV5,
  FeatureData,
  FeatureId,
  FeatureNode,
  SketchId
} from '@openzcad/shared';
import {
  withFeatureBuilt,
  featureEditsInPlace,
  inPlaceEditBodyBox,
  inPlaceEditLineage,
  keepAbsentHoleSteps,
  inPlaceEditMovedBodies,
  inPlaceEditFacePick,
  inPlaceEditObjects,
  inPlaceEditDrawnHiddenBodyIds,
  inPlaceEditOwnRefusal,
  inPlaceEditOperandRefusal,
  inPlaceEditRestDocument,
  inPlaceEditUnbuiltTarget,
  inPlaceEditSourceSketchIds,
  inPlaceToolForFeature,
  laterDirectEdit,
  laterInPlaceSteps,
  laterStepsOnBody
} from './editedFeature';
import {
  inPlaceEditSeed,
  inPlaceFeatureUpdate,
  type InPlaceEditContext
} from './edit';
import {
  IN_PLACE_TOOL_SPECS,
  filletEdgeRuns,
  type FacePick,
  type InPlaceContext,
  type ResolvedInPlaceRequest,
  type InPlaceSlots,
  panelValueText,
  resolveNewAxis
} from './tools';
import { inPlacePanelSections, inPlacePanelState } from './panel';
import { edgePickOf, refreshedEdgePicks } from './edgePick';
import { refreshEdgeFormReferencesForCommit } from '../topologyResolution';

const BODY = 'body_a' as BodyId;
const SKETCH = 'sketch_1' as SketchId;
const TOP: FacePick = {
  bodyId: BODY,
  hash: 11,
  topologyId: 'f11',
  surfaceType: 'plane',
  normal: { x: 0, y: 0, z: 1 },
  centroid: { x: 10, y: 5, z: 4 },
  center: { x: 10, y: 5, z: 4 }
};

const EDIT_CTX: InPlaceEditContext = {
  evaluate: (value) =>
    typeof value === 'number' ? value : value === 'wall' ? 2.5 : null,
  profile: (sketchId, reference) => ({
    sketchId,
    reference,
    regionFingerprint: 7
  }),
  firstRegion: () => 7,
  face: (bodyId, hash) => (hash === 11 ? { ...TOP, bodyId } : null),
  anyFace: (bodyId) => ({ ...TOP, bodyId }),
  edge: (bodyId, hash) =>
    hash === 21 || hash === 22
      ? {
          bodyId,
          hash,
          topologyId: `e${hash}`,
          // The live body's own name, which an edit must not swap in.
          reference: { kind: 'edge', currentHash: hash } as never,
          middle: { x: 5, y: 0, z: 4 },
          outward: { x: 0, y: -1, z: 1 },
          // Where the live edge's drawn polyline ends.
          end: { x: 10, y: 0, z: 0 }
        }
      : null,
  curve: (_sketchId, entityId) => entityId !== 'gone',
  body: (bodyId) => ({
    bodyId,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 20, y: 10, z: 4 }
  })
};

function feature(data: FeatureData, bodyId?: BodyId): FeatureNode {
  return {
    id: 'node_1',
    kind: 'feature',
    featureId: 'feat_1' as FeatureId,
    name: 'Stored',
    data,
    ...(bodyId ? { bodyId } : {})
  } as unknown as FeatureNode;
}

/**
 * The request the seeded command would commit, untouched, or after the user
 * sets `changed` (the tool's defaults fill the rest, as the hook's do).
 */
function untouched(
  node: FeatureNode,
  changed: Record<string, number> = {},
  editContext: InPlaceEditContext = EDIT_CTX,
  chosen: Record<string, string> = {}
): ResolvedInPlaceRequest | null {
  const armed = inPlaceEditSeed(node, editContext)!;
  const spec = IN_PLACE_TOOL_SPECS[armed.tool];
  const axis =
    armed.seed.axes.find(
      (candidate) => candidate.id === armed.seed.slots.axisId
    ) ??
    (armed.seed.slots.axisId === 'datum:axis_1'
      ? {
          id: 'datum:axis_1',
          label: 'Axis 1',
          origin: { x: 0, y: 0, z: 0 },
          direction: { x: 0, y: 0, z: 1 },
          choice: { datumFeatureId: 'axis_1' as FeatureId }
        }
      : armed.seed.slots.axisId === 'sketch-vertical'
        ? {
            id: 'sketch-vertical',
            label: 'Sketch vertical axis',
            origin: { x: 0, y: 0, z: 0 },
            direction: { x: 0, y: 0, z: 1 },
            choice: { axis: 'vertical' as const }
          }
        : null);
  const slots: InPlaceSlots = {
    profiles: armed.seed.slots.profiles,
    axis,
    path: armed.seed.slots.path,
    guide: armed.seed.slots.guide,
    faces: armed.seed.slots.faces,
    bodies: armed.seed.slots.bodies,
    plane: armed.seed.slots.plane,
    edges: armed.seed.slots.edges,
    refs: armed.seed.slots.refs ?? [],
    image: null,
    ...(armed.seed.slots.splitTools
      ? { splitTools: armed.seed.slots.splitTools }
      : {})
  };
  const ctx: InPlaceContext = {
    sketchViews: [],
    datumAxes: undefined,
    datumLabel: () => 'Axis',
    saved: node.data,
    evaluate: EDIT_CTX.evaluate,
    touched: [...armed.seed.touched, ...Object.keys(changed)]
  };
  const numbers: Record<string, number> = {
    ...armed.seed.values,
    ...changed
  };
  const touched = new Set([...armed.seed.touched, ...Object.keys(changed)]);
  for (const [id, value] of Object.entries(
    spec.defaults?.(slots, ctx, numbers) ?? {}
  )) {
    if (!touched.has(id)) numbers[id] = value;
  }
  const values: Record<string, number | string> = { ...numbers };
  for (const [id, raw] of Object.entries(armed.seed.raws)) {
    if (!(id in changed)) values[id] = raw;
  }
  const request = spec.request(
    slots,
    values,
    { ...armed.seed.options, ...chosen },
    ctx,
    numbers
  );
  return request && resolveNewAxis(request, null);
}

const EMPTY_SLOTS_FOR_EDIT: InPlaceSlots = {
  profiles: [],
  axis: null,
  path: [],
  guide: [],
  faces: [],
  bodies: [],
  plane: null,
  edges: [],
  refs: [],
  image: null
};

describe('which in-place command edits a stored feature', () => {
  it('maps kinds, booleans by operation and patterns by kind', () => {
    expect(
      inPlaceToolForFeature({
        featureKind: 'boolean',
        operation: 'subtract',
        targetBodyIds: []
      })
    ).toBe('subtract');
    expect(
      inPlaceToolForFeature({
        featureKind: 'pattern',
        targetBodyId: BODY,
        patternKind: 'grid',
        count: 2,
        axis: 'x',
        spacing: 5,
        angleDeg: 0
      })
    ).toBe('grid-pattern');
  });

  it('leaves a Move to its own editor; a pure scale or datum turn is in place', () => {
    const transform = (
      extra: Partial<Extract<FeatureData, { featureKind: 'transform' }>>,
      translation = { x: 0, y: 0, z: 0 }
    ): FeatureData => ({
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation,
        rotationDeg: { x: 0, y: 0, z: 0 },
        ...(extra.transform ?? {})
      },
      ...(extra.axisRotation ? { axisRotation: extra.axisRotation } : {})
    });
    expect(inPlaceToolForFeature(transform({}, { x: 5, y: 0, z: 0 }))).toBe(
      null
    );
    expect(
      inPlaceToolForFeature(
        transform({
          transform: {
            translation: { x: 0, y: 0, z: 0 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            scale: 2
          }
        })
      )
    ).toBe('scale');
    expect(
      inPlaceToolForFeature(
        transform({
          axisRotation: {
            axis: { type: 'datum-axis', datumFeatureId: 'axis_1' as FeatureId },
            angleDeg: 30
          }
        })
      )
    ).toBe('axis-rotate');
  });

  it('says which History rows re-arm a command rather than open a card', () => {
    const node = (data: unknown) => feature(data as FeatureData);
    expect(
      featureEditsInPlace(
        node({ featureKind: 'fillet', targetBodyId: BODY, edges: [] })
      )
    ).toBe(true);
    // An extrude re-arms the in-place Extrude, which has no tool id here.
    expect(featureEditsInPlace(node({ featureKind: 'extrude' }))).toBe(true);
    expect(
      featureEditsInPlace(node({ featureKind: 'primitive', primitive: 'box' }))
    ).toBe(false);
  });
});

describe('an untouched edit writes the feature back as stored', () => {
  it('gear: a new gear keeps its placement, pitch expression and form', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'external',
      sizing: 'module',
      pitch: 'wall',
      teeth: 24,
      faceWidth: 8,
      pressureAngleDeg: 25,
      origin: { x: 1, y: 2, z: 'wall' },
      axis: { x: 0, y: 0, z: 1 },
      xDirection: { x: 0, y: 1, z: 0 }
    };
    const node = feature(data, 'body_b' as BodyId);
    expect(inPlaceToolForFeature(data)).toBe('gear');
    const request = untouched(node)!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'external',
        sizing: 'module',
        pitch: 'wall',
        teeth: 24,
        faceWidth: 8,
        pressureAngleDeg: 25,
        origin: { x: 1, y: 2, z: 'wall' },
        axis: { x: 0, y: 0, z: 1 },
        xDirection: { x: 0, y: 1, z: 0 }
      }
    });
    if (request.tool !== 'gear') throw new Error('not a gear request');
    // Unset form fields stay unset: the kernel default, not a copy of it.
    expect(request.gear).not.toHaveProperty('profileShift');
    expect(request.gear).not.toHaveProperty('rimDiameter');
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update).not.toHaveProperty('clearData');
    // Dropping the stored pressure angle clears it rather than keeping it.
    const { pressureAngleDeg: _dropped, ...rest } = request.gear;
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        { tool: 'gear', gear: rest }
      )?.clearData
    ).toEqual(['pressureAngleDeg']);
  });

  it('gear: a worm and its wheel keep their starts and diameter factor', () => {
    const worm: FeatureData = {
      featureKind: 'gear',
      gearType: 'worm',
      sizing: 'module',
      pitch: 2,
      teeth: 2,
      diameterFactor: 'q',
      hand: 'left',
      faceWidth: 24,
      origin: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 }
    };
    const wheel: FeatureData = {
      ...worm,
      gearType: 'worm-wheel',
      teeth: 30,
      mateTeeth: 2,
      faceWidth: 12
    };
    for (const data of [worm, wheel]) {
      const node = feature(data, 'body_w' as BodyId);
      const armed = inPlaceEditSeed(node, EDIT_CTX)!;
      expect(armed.seed.options).toMatchObject({
        gearType: data.featureKind === 'gear' ? data.gearType : null,
        hand: 'left'
      });
      const request = untouched(node)!;
      if (request.tool !== 'gear') throw new Error('not a gear request');
      // An untouched edit writes the gear back as stored.
      expect(request.gear).toMatchObject({
        teeth: data.featureKind === 'gear' ? data.teeth : null,
        diameterFactor: 'q',
        hand: 'left'
      });
      const saved = { featureId: node.featureId, name: node.name, data };
      expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
        'clearData'
      );
    }
    // A wheel turned back into a spur gear drops what only a worm gear takes.
    const node = feature(wheel, 'body_w' as BodyId);
    const request = untouched(node)!;
    if (request.tool !== 'gear') throw new Error('not a gear request');
    const {
      mateTeeth: _mate,
      diameterFactor: _q,
      hand: _hand,
      ...spur
    } = request.gear;
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data: wheel },
        { tool: 'gear', gear: { ...spur, gearType: 'external' } }
      )?.clearData
    ).toEqual(['hand', 'mateTeeth', 'diameterFactor']);
  });

  it('gear: an enveloping worm keeps its starts and wheel teeth', () => {
    const enveloping: FeatureData = {
      featureKind: 'gear',
      gearType: 'enveloping-worm',
      sizing: 'module',
      pitch: 2,
      teeth: 2,
      mateTeeth: 40,
      diameterFactor: 10,
      hand: 'left',
      faceWidth: 30,
      origin: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 }
    };
    const node = feature(enveloping, 'body_e' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({
      gearType: 'enveloping-worm',
      hand: 'left'
    });
    const request = untouched(node)!;
    if (request.tool !== 'gear') throw new Error('not a gear request');
    expect(request.gear).toMatchObject({
      gearType: 'enveloping-worm',
      teeth: 2,
      mateTeeth: 40,
      diameterFactor: 10,
      hand: 'left'
    });
    const saved = {
      featureId: node.featureId,
      name: node.name,
      data: enveloping
    };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
  });

  it('gear: an enveloping wheel keeps its worm and outside diameter', () => {
    const wheel: FeatureData = {
      featureKind: 'gear',
      gearType: 'enveloping-wheel',
      sizing: 'module',
      pitch: 2,
      teeth: 30,
      mateTeeth: 1,
      diameterFactor: 10,
      wormLength: 24,
      outsideDiameter: 65,
      faceWidth: 8,
      origin: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 }
    };
    const node = feature(wheel, 'body_w' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({ gearType: 'enveloping-wheel' });
    const request = untouched(node)!;
    if (request.tool !== 'gear') throw new Error('not a gear request');
    expect(request.gear).toMatchObject({
      gearType: 'enveloping-wheel',
      teeth: 30,
      mateTeeth: 1,
      diameterFactor: 10,
      wormLength: 24,
      outsideDiameter: 65
    });
    expect(request.gear).not.toHaveProperty('throated');
    const saved = { featureId: node.featureId, name: node.name, data: wheel };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
  });

  it('gear: a throated wheel keeps its throat until made plain', () => {
    const wheel: FeatureData = {
      featureKind: 'gear',
      gearType: 'worm-wheel',
      sizing: 'module',
      pitch: 2,
      teeth: 30,
      mateTeeth: 2,
      diameterFactor: 10,
      throated: true,
      outsideDiameter: 65,
      faceWidth: 12,
      origin: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 }
    };
    const node = feature(wheel, 'body_w' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({
      gearType: 'worm-wheel',
      throat: 'throated'
    });
    const request = untouched(node)!;
    if (request.tool !== 'gear') throw new Error('not a gear request');
    expect(request.gear).toMatchObject({
      throated: true,
      outsideDiameter: 65
    });
    const saved = { featureId: node.featureId, name: node.name, data: wheel };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
    const {
      throated: _throated,
      outsideDiameter: _outside,
      ...plain
    } = request.gear;
    expect(
      inPlaceFeatureUpdate(saved, { tool: 'gear', gear: plain })?.clearData
    ).toEqual(['throated', 'outsideDiameter']);
  });

  it('gear: a bevel gear keeps its mate and shaft angle, and drops them as a spur', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'bevel',
      sizing: 'module',
      pitch: 2,
      teeth: 20,
      mateTeeth: 'mate',
      shaftAngleDeg: 70,
      faceWidth: 8,
      origin: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 }
    };
    const node = feature(data, 'body_b' as BodyId);
    expect(inPlaceToolForFeature(data)).toBe('gear');
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({ gearType: 'bevel' });
    const request = untouched(node)!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: { gearType: 'bevel', mateTeeth: 'mate', shaftAngleDeg: 70 }
    });
    if (request.tool !== 'gear') throw new Error('not a gear request');
    const saved = { featureId: node.featureId, name: node.name, data };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
    const { mateTeeth: _mate, shaftAngleDeg: _shaft, ...spur } = request.gear;
    expect(
      inPlaceFeatureUpdate(saved, {
        tool: 'gear',
        gear: { ...spur, gearType: 'external' }
      })?.clearData
    ).toEqual(['mateTeeth', 'shaftAngleDeg']);
  });

  it('gear: teeth on a body reopen on their face with the stored fit', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'internal',
      sizing: 'diametral-pitch',
      pitch: 16,
      teeth: 40,
      fit: 'module',
      targetBodyId: BODY,
      faceHash: 11
    };
    expect(inPlaceToolForFeature(data)).toBe('gear-teeth');
    const armed = inPlaceEditSeed(feature(data, BODY), EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({
      side: 'inside',
      fit: 'module',
      sizing: 'diametral-pitch'
    });
    expect(untouched(feature(data, BODY))).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'internal',
        sizing: 'diametral-pitch',
        pitch: 16,
        teeth: 40,
        fit: 'module',
        targetBodyId: BODY,
        faceHash: 11
      }
    });
  });

  it('gear: teeth over part of a face keep their span (v55)', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'external',
      sizing: 'module',
      teeth: 20,
      faceWidth: 6,
      offset: 'wall',
      anchor: 'end',
      targetBodyId: BODY,
      faceHash: 11
    };
    const node = feature(data, BODY);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.values).toMatchObject({ faceWidth: 6 });
    const request = untouched(node)!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: { faceWidth: 6, offset: 'wall', anchor: 'end' }
    });
    if (request.tool !== 'gear') throw new Error('not a gear request');
    const saved = { featureId: node.featureId, name: node.name, data };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
    // Back to the whole face: the span goes.
    const {
      faceWidth: _width,
      offset: _offset,
      anchor: _anchor,
      ...whole
    } = request.gear;
    expect(
      inPlaceFeatureUpdate(saved, { tool: 'gear', gear: whole })?.clearData
    ).toEqual(['faceWidth', 'offset', 'anchor']);
  });

  it('gear: a helical gear keeps its helix angle and hand', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'external',
      sizing: 'module',
      pitch: 2,
      teeth: 20,
      fit: 'module',
      helixAngleDeg: 'helix',
      hand: 'left',
      targetBodyId: BODY,
      faceHash: 11
    };
    const armed = inPlaceEditSeed(feature(data, BODY), EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({ hand: 'left' });
    const request = untouched(feature(data, BODY))!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: { helixAngleDeg: 'helix', hand: 'left' }
    });
    if (request.tool !== 'gear') throw new Error('not a gear request');
    expect(
      inPlaceFeatureUpdate(
        { featureId: 'feature_g' as FeatureId, name: 'Gear', data },
        request
      )
    ).not.toHaveProperty('clearData');
    // Back to a spur gear: the helix and its hand are cleared together.
    const { helixAngleDeg: _helix, hand: _hand, ...spur } = request.gear;
    expect(
      inPlaceFeatureUpdate(
        { featureId: 'feature_g' as FeatureId, name: 'Gear', data },
        { tool: 'gear', gear: spur }
      )?.clearData
    ).toEqual(['helixAngleDeg', 'hand']);
  });

  it('gear: reopening after a height change keeps the authored hash and reference together', () => {
    const reference = {
      kind: 'face',
      producingFeatureId: 'feat_blank',
      lineageName: 'primitive.cylinder.face.wall',
      currentHash: 99
    } as FaceTopologyReferenceV5;
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'external',
      sizing: 'module',
      teeth: 20,
      targetBodyId: BODY,
      faceHash: 99,
      faceReference: reference
    };
    const live = {
      ...TOP,
      // The wall moved, and later topology may name it under another feature.
      hash: 11,
      reference: { ...reference, producingFeatureId: 'feat_later' as FeatureId }
    };
    const ctx: InPlaceEditContext = {
      ...EDIT_CTX,
      face: (_bodyId, _hash, stored) => inPlaceEditFacePick(live, stored)
    };
    const request = untouched(feature(data, BODY), { teeth: 24 }, ctx)!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: { teeth: 24, faceHash: 99, faceReference: reference }
    });
    const pick = inPlaceEditFacePick(live, reference)!;
    expect(pick.topologyId).toBe(live.topologyId);
    expect(pick.centroid).toEqual(live.centroid);
    // The background placement refresh must use the same pairing as seeding.
    expect(
      inPlaceEditFacePick({ ...live, hash: 12 }, pick.reference)
    ).toMatchObject({ hash: 99, reference, topologyId: live.topologyId });
    expect(live.hash).toBe(11);
    expect(inPlaceEditFacePick(live, undefined)).toBe(live);
    expect(inPlaceEditFacePick(null, reference)).toBeNull();
  });

  it('gear: a herringbone gear reopens as one and returns to a single helix', () => {
    const data: FeatureData = {
      featureKind: 'gear',
      gearType: 'external',
      sizing: 'module',
      pitch: 2,
      teeth: 20,
      fit: 'module',
      helixAngleDeg: 25,
      herringbone: true,
      targetBodyId: BODY,
      faceHash: 11
    };
    const armed = inPlaceEditSeed(feature(data, BODY), EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({ helix: 'herringbone' });
    const request = untouched(feature(data, BODY))!;
    expect(request).toMatchObject({
      tool: 'gear',
      gear: { helixAngleDeg: 25, herringbone: true }
    });
    if (request.tool !== 'gear') throw new Error('not a gear request');
    const saved = { featureId: 'feature_g' as FeatureId, name: 'Gear', data };
    expect(inPlaceFeatureUpdate(saved, request)).not.toHaveProperty(
      'clearData'
    );
    const { herringbone: _herringbone, ...single } = request.gear;
    expect(
      inPlaceFeatureUpdate(saved, { tool: 'gear', gear: single })?.clearData
    ).toEqual(['herringbone']);
  });

  it('hole: its stored position, anchor, step and expressions', () => {
    const data: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'counterbore',
      diameter: 'bore',
      depthMode: 'blind',
      depth: 8,
      counterboreDiameter: 11,
      counterboreDepth: 'wall',
      position: { u: '-3', v: 'offset_v' }
    };
    const request = untouched(feature(data, 'body_b' as BodyId));
    expect(request).toMatchObject({
      tool: 'modeling',
      state: {
        operation: 'hole',
        value: {
          targetBodyId: BODY,
          faceHash: 11,
          style: 'counterbore',
          diameter: 'bore',
          depthMode: 'blind',
          depth: '8',
          counterboreDiameter: '11',
          counterboreDepth: 'wall',
          position: { u: '-3', v: 'offset_v' }
        }
      }
    });
  });

  it('draft: a typed pull and its hinge stay as stored', () => {
    const data: FeatureData = {
      featureKind: 'draft',
      targetBodyId: BODY,
      faceHashes: [11],
      pullDirection: { x: 0, y: 'tilt', z: 1 },
      neutralPoint: { x: 1, y: 2, z: 3 },
      angleDeg: 4
    };
    const armed = inPlaceEditSeed(feature(data), EDIT_CTX)!;
    expect(armed.seed.options).toMatchObject({
      pull: 'custom',
      neutral: 'custom'
    });
    expect(armed.seed.raws).toMatchObject({ pullY: 'tilt' });
    expect(untouched(feature(data))).toMatchObject({
      state: {
        value: {
          pullDirection: { x: '0', y: 'tilt', z: '1' },
          neutralPoint: { x: '1', y: '2', z: '3' },
          angleDeg: '4'
        }
      }
    });
    // A plain world pull is its preset.
    const preset = inPlaceEditSeed(
      feature({ ...data, pullDirection: { x: 0, y: 0, z: -1 } }),
      EDIT_CTX
    )!;
    expect(preset.seed.options.pull).toBe('-Z');
  });

  it('mirror: a datum plane it may no longer use is not restored', () => {
    const data: FeatureData = {
      featureKind: 'mirror',
      targetBodyId: BODY,
      plane: { type: 'datum', datumFeatureId: 'plane_1' as FeatureId }
    };
    const armed = inPlaceEditSeed(feature(data), {
      ...EDIT_CTX,
      datumPlaneUsable: () => false
    })!;
    expect(armed.seed.slots.plane).toBeNull();
    expect(armed.seed.notice).toMatch(/saved plane no longer resolves/);
    const usable = inPlaceEditSeed(feature(data), {
      ...EDIT_CTX,
      datumPlaneUsable: () => true
    })!;
    expect(usable.seed.slots.plane).toEqual({
      kind: 'datum',
      featureId: 'plane_1'
    });
    // #2348: reopened, the datum plane still has no slide to offer.
    expect(
      IN_PLACE_TOOL_SPECS[usable.tool].hint(
        { ...usable.seed.slots, axis: null, refs: [], image: null },
        usable.seed.options
      )
    ).toBe('Pick another plane, or edit the datum plane to move it');
  });

  it('mirror: a typed plane goes back as written', () => {
    const data: FeatureData = {
      featureKind: 'mirror',
      targetBodyId: BODY,
      plane: {
        origin: { x: 'wall', y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    };
    expect(untouched(feature(data))).toMatchObject({
      state: {
        value: {
          origin: { x: 'wall', y: '0', z: '0' },
          normal: { x: '1', y: '0', z: '0' }
        }
      }
    });
  });

  // M11 (schema v170): every tool but the last is held; the last is the
  // plane, and an untouched edit asks for the Split exactly as stored.
  it('split: a Split by several tools reopens with its tools held, in order', () => {
    const data: FeatureData = {
      featureKind: 'split',
      targetBodyId: BODY,
      plane: {
        origin: { x: 5, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      },
      secondBodyId: 'body_back' as BodyId,
      tools: [
        { type: 'datum', datumFeatureId: 'plane_1' as FeatureId },
        {
          origin: { x: 0, y: 0, z: 'depth / 2' },
          normal: { x: 0, y: 0, z: 1 }
        }
      ],
      pieces: []
    };
    const armed = inPlaceEditSeed(feature(data), {
      ...EDIT_CTX,
      datumPlaneUsable: () => true
    })!;
    expect(armed.seed.slots.splitTools?.map((tool) => tool.label)).toEqual([
      'X = 5',
      'Datum plane'
    ]);
    expect(armed.seed.options.planeMode).toBe('typed');
    expect(
      untouched(
        feature(data),
        {},
        { ...EDIT_CTX, datumPlaneUsable: () => true }
      )
    ).toMatchObject({
      state: {
        operation: 'split',
        value: {
          origin: { x: '5', y: '0', z: '0' },
          tools: [
            { datumFeatureId: 'plane_1' },
            {
              origin: { x: '0', y: '0', z: 'depth / 2' },
              normal: { x: '0', y: '0', z: '1' }
            }
          ]
        }
      }
    });
  });

  it('helical sweep: its typed axis is kept', () => {
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    const data: FeatureData = {
      featureKind: 'helical-sweep',
      profile: { sketchId: SKETCH, profile },
      axisOrigin: { x: 'wall', y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 },
      radius: 'wall',
      pitch: 4,
      turns: 3
    };
    expect(untouched(feature(data))).toEqual({
      tool: 'helical-sweep',
      profile: { sketchId: SKETCH, profile },
      axisOrigin: { x: 'wall', y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 },
      radius: 'wall',
      pitch: 4,
      turns: 3
    });
  });

  it('helical sweep: reopens sized by height, and writes an untouched pitch back as stored', () => {
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    const data: FeatureData = {
      featureKind: 'helical-sweep',
      profile: { sketchId: SKETCH, profile },
      axisOrigin: { x: 0, y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 },
      radius: 12,
      pitch: 0.1,
      turns: 7
    };
    const armed = inPlaceEditSeed(feature(data), EDIT_CTX)!;
    expect(armed.seed.options.size).toBe('height');
    expect(armed.seed.values.height).toBeCloseTo(0.7);
    // 0.1 × 7 ÷ 7 is not 0.1 in floating point; the stored 0.1 goes back.
    expect(untouched(feature(data))).toMatchObject({ pitch: 0.1, radius: 12 });
    // A new height spreads its turns over it.
    expect(untouched(feature(data), { height: 14 })).toMatchObject({
      pitch: 2,
      turns: 7
    });
  });

  it('sampled sweep: an untouched edit adds only the path order, once (#2841, #3018)', () => {
    const stored = {
      featureKind: 'sweep',
      profile: {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['a'] }
      },
      path: { sketchId: SKETCH, entityIds: ['p1'] },
      mode: 'standard'
    } as FeatureData;
    const update = (data: FeatureData) => {
      const node = feature(data, BODY);
      const request = untouched(node);
      if (request?.tool !== 'sweep') throw new Error('Expected a sweep.');
      return inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        request
      );
    };
    // Saved before #2841: the next edit, even an untouched one, chains its
    // path (#2949's owner decision) and changes nothing else.
    const migrated = update(stored);
    expect(migrated?.data).toEqual({ ...stored, pathOrder: 'chained' });
    expect(migrated?.clearData).toEqual(['guide']);
    // Already chained: an untouched edit writes it back exactly as stored.
    const chained = update(migrated!.data as FeatureData);
    expect(chained?.data).toEqual(migrated?.data);
    expect(chained?.clearData).toEqual(['guide']);
  });

  it('thread: whole-face and partial threads go back as stored, and its end drags', () => {
    // The boss as the edit finds it: a cylinder 12 long up +Z, not clicked.
    const boss: FacePick = {
      bodyId: BODY,
      hash: 31,
      topologyId: 'f31',
      surfaceType: 'cylinder',
      cylinder: {
        axisStart: { x: 0, y: 0, z: 0 },
        axisEnd: { x: 0, y: 0, z: 12 },
        radius: 3
      }
    };
    const ctx: InPlaceEditContext = {
      ...EDIT_CTX,
      face: (bodyId, hash) => (hash === 31 ? { ...boss, bodyId } : null)
    };
    const whole: FeatureData = {
      featureKind: 'thread',
      targetBodyId: BODY,
      faceHash: 31,
      profile: 'printable',
      clearance: 0.1,
      chamferStart: true,
      chamferEnd: true
    };
    const { featureKind: _w, ...wholeFields } = whole;
    expect(untouched(feature(whole), {}, ctx)).toEqual({
      tool: 'thread',
      thread: wholeFields
    });
    // Its end dragged 4 up from the bottom: a partial thread from the start,
    // which keeps its chamfer there and runs out where it stops.
    expect(untouched(feature(whole), { length: 4 }, ctx)).toEqual({
      tool: 'thread',
      thread: {
        targetBodyId: BODY,
        faceHash: 31,
        profile: 'printable',
        clearance: 0.1,
        length: 4,
        chamferStart: true,
        runoutEnd: true
      }
    });
    // A stored length that runs the whole face is held as given, and still
    // reaches both ends: both chamfers go back, from either end (review
    // #1390). Offset 2 and 10 long, it reaches only the far one.
    for (const anchor of ['start', 'end'] as const) {
      const held: FeatureData = { ...whole, length: 12, anchor };
      const { featureKind: _h, ...heldFields } = held;
      expect(untouched(feature(held), {}, ctx)).toEqual({
        tool: 'thread',
        thread: heldFields
      });
      const { chamferStart: _s, chamferEnd: _e, ...plain } = whole;
      const setOff: FeatureData = {
        ...plain,
        length: 10,
        offset: 2,
        anchor,
        ...(anchor === 'start' ? { chamferEnd: true } : { chamferStart: true })
      };
      const { featureKind: _o, ...setOffFields } = setOff;
      expect(untouched(feature(setOff), {}, ctx)).toEqual({
        tool: 'thread',
        thread: setOffFields
      });
    }
    // A partial thread from the far end, its length an expression: it goes
    // back as written, from that end.
    const partial: FeatureData = {
      featureKind: 'thread',
      targetBodyId: BODY,
      faceHash: 31,
      profile: 'iso-metric',
      majorDiameter: 6,
      pitch: 1,
      length: 'wall',
      offset: 2,
      anchor: 'end'
    };
    const armed = inPlaceEditSeed(feature(partial), ctx)!;
    expect(armed.seed.options.span).toBeUndefined();
    const { featureKind: _p, ...partialFields } = partial;
    expect(untouched(feature(partial), {}, ctx)).toEqual({
      tool: 'thread',
      thread: partialFields
    });
    // Dragged out to the face's end, it runs the rest of it from its offset.
    expect(untouched(feature(partial), { length: 10 }, ctx)).toEqual({
      tool: 'thread',
      thread: {
        targetBodyId: BODY,
        faceHash: 31,
        profile: 'iso-metric',
        majorDiameter: 6,
        pitch: 1,
        offset: 2,
        anchor: 'end'
      }
    });
    // Schema v57 (review #1458): a runout stored at an end of the face (a
    // thread against a shoulder, written by a command) goes back a runout,
    // though the panel would chamfer an end the span reaches. The probe's
    // Ø6 × 20 boss: an untouched edit used to store `chamferStart` instead.
    const shoulder: FeatureData = {
      featureKind: 'thread',
      targetBodyId: BODY,
      faceHash: 31,
      profile: 'iso-metric',
      length: 5,
      runoutStart: true
    };
    const { featureKind: _r, ...shoulderFields } = shoulder;
    expect(untouched(feature(shoulder), {}, ctx)).toEqual({
      tool: 'thread',
      thread: shoulderFields
    });
    // A chamfer stored at a stopped-short end (a v53 thread is never one,
    // but a command may write it) is one the build refuses: the edit
    // finishes that end as a runout instead.
    const stoppedChamfer: FeatureData = {
      ...shoulder,
      runoutStart: undefined,
      chamferEnd: true
    };
    expect(untouched(feature(stoppedChamfer), {}, ctx)).toEqual({
      tool: 'thread',
      thread: {
        targetBodyId: BODY,
        faceHash: 31,
        profile: 'iso-metric',
        length: 5,
        runoutEnd: true
      }
    });
    // A stored runout is valid wherever it stands: its extent edited, it
    // stays a runout.
    expect(untouched(feature(shoulder), { length: 4 }, ctx)).toEqual({
      tool: 'thread',
      thread: {
        targetBodyId: BODY,
        faceHash: 31,
        profile: 'iso-metric',
        length: 4,
        runoutStart: true
      }
    });
  });

  it('helical sweep: an edit keeps how the helix was built', () => {
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    const legacy: FeatureData = {
      featureKind: 'helical-sweep',
      profile: { sketchId: SKETCH, profile },
      axisOrigin: { x: 0, y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 },
      radius: 12,
      pitch: 4,
      turns: 3
    };
    const inPlace: FeatureData = { ...legacy, construction: 'in-place' };
    // A faceted helix stays faceted: nothing is written that it lacked.
    expect(untouched(feature(legacy))).not.toHaveProperty('construction');
    // One wound in place stays so, through the request and the update.
    const node = feature(inPlace);
    const request = untouched(node, { turns: 5 })!;
    expect(request).toMatchObject({ construction: 'in-place', turns: 5 });
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data: inPlace },
      request as Exclude<
        ResolvedInPlaceRequest,
        { tool: 'modeling' | 'edge-modifier' }
      >
    );
    expect(update?.data).toMatchObject({
      featureKind: 'helical-sweep',
      construction: 'in-place',
      turns: 5
    });
  });

  it('helical sweep: a typed or reversed pitch reopens as a pitch', () => {
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    const base = {
      featureKind: 'helical-sweep' as const,
      profile: { sketchId: SKETCH, profile },
      axisOrigin: { x: 0, y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 },
      radius: 12,
      turns: 3
    };
    for (const pitch of ['wall', -4] as const) {
      const data: FeatureData = { ...base, pitch };
      expect(inPlaceEditSeed(feature(data), EDIT_CTX)!.seed.options.size).toBe(
        'pitch'
      );
      expect(untouched(feature(data))).toMatchObject({ pitch });
    }
  });

  it('helical sweep: a coil saved growing down reopens on Down, and Down again leaves it', () => {
    // #2119: the saved −Z axis reopened under Grows: Up, so choosing Down,
    // the way the coil already ran, turned it round to grow upward.
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    for (const [stored, turned] of [
      [
        { x: 0, y: 0, z: -1 },
        { x: 0, y: 0, z: 1 }
      ],
      [
        { x: -0.6, y: 0, z: -0.8 },
        { x: 0.6, y: 0, z: 0.8 }
      ]
    ]) {
      const data: FeatureData = {
        featureKind: 'helical-sweep',
        profile: { sketchId: SKETCH, profile },
        axisOrigin: { x: 0, y: 0, z: 0 },
        axisDirection: stored!,
        radius: 12,
        pitch: 5.25,
        turns: 6.25,
        construction: 'in-place'
      };
      expect(
        inPlaceEditSeed(feature(data), EDIT_CTX)!.seed.options
      ).toMatchObject({ grow: 'down' });
      // Left alone, and with Down chosen again, the axis goes back as stored.
      expect(untouched(feature(data))).toMatchObject({ axisDirection: stored });
      expect(
        untouched(feature(data), {}, EDIT_CTX, { grow: 'down' })
      ).toMatchObject({ axisDirection: stored });
      // Up is the change: the coil turns to grow the other way, once.
      const up = untouched(feature(data), {}, EDIT_CTX, { grow: 'up' });
      expect(up).toEqual(expect.objectContaining({ axisDirection: turned }));
      // Saved that way it reopens on Up, and Down turns it back.
      const upward: FeatureData = { ...data, axisDirection: turned! };
      expect(
        inPlaceEditSeed(feature(upward), EDIT_CTX)!.seed.options
      ).toMatchObject({ grow: 'up' });
      expect(
        untouched(feature(upward), {}, EDIT_CTX, { grow: 'down' })
      ).toEqual(expect.objectContaining({ axisDirection: stored }));
    }
  });

  it('helical sweep: sized by height, a reversed pitch keeps its direction', () => {
    // #2191: an oblique one-turn coil saved at −4.2 mm, then switched to
    // Height & turns and applied, was written back at +4.2 mm.
    const profile = { all: true as const, sourceEntityIds: ['a'] };
    const spec = IN_PLACE_TOOL_SPECS['helical-sweep'];
    for (const stored of [-4.2, 4.2]) {
      const data: FeatureData = {
        featureKind: 'helical-sweep',
        profile: { sketchId: SKETCH, profile },
        axisOrigin: { x: 18, y: 0, z: -4 },
        axisDirection: { x: 0.6, y: 0, z: 0.8 },
        radius: 12,
        pitch: stored,
        turns: 1,
        construction: 'in-place'
      };
      const armed = inPlaceEditSeed(feature(data), EDIT_CTX)!;
      // The switch carries the height the coil has, as a size.
      const carried = spec.optionCarries!(
        'size',
        'height',
        inPlacePanelState(spec, armed.seed.options, armed.seed.values),
        {} as InPlaceContext
      )!;
      expect(carried.height!.value).toBeCloseTo(4.2);
      const height = carried.height!.value;
      // Untouched after the switch, the stored pitch goes back as it was.
      expect(
        untouched(feature(data), { height }, EDIT_CTX, { size: 'height' })
      ).toMatchObject({
        pitch: stored,
        turns: 1,
        axisOrigin: data.axisOrigin,
        axisDirection: data.axisDirection
      });
      // A new height stretches it the way it already runs.
      expect(
        untouched(feature(data), { height: 8.4 }, EDIT_CTX, { size: 'height' })
      ).toMatchObject({ pitch: stored * 2 });
      // Back to Pitch & turns, the row reads with its sign.
      expect(
        spec.optionCarries!(
          'size',
          'pitch',
          inPlacePanelState(
            spec,
            { ...armed.seed.options, size: 'height' },
            { ...armed.seed.values, height: 8.4 }
          ),
          {} as InPlaceContext
        )!.pitch!.value
      ).toBeCloseTo(stored * 2);
    }
  });

  it('revolve: a profile-less revolve stays profile-less; a full turn stays 360', () => {
    const data: FeatureData = {
      featureKind: 'revolve',
      sketchId: SKETCH,
      axis: 'vertical',
      angleDeg: 360
    };
    const node = feature(data, BODY);
    const request = untouched(node)!;
    expect(request).not.toHaveProperty('profile');
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request as Exclude<
        ResolvedInPlaceRequest,
        { tool: 'modeling' | 'edge-modifier' }
      >
    );
    expect(update).toEqual({
      featureId: 'feat_1',
      name: 'Stored',
      data: {
        featureKind: 'revolve',
        sketchId: SKETCH,
        axis: 'vertical',
        angleDeg: 360
      },
      clearData: ['axisRef']
    });
  });

  it('linear pattern: a stored direction is kept, and a world axis replaces it', () => {
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'linear',
      count: 'n',
      axis: 'x',
      spacing: 12,
      angleDeg: 0,
      direction: { x: 1, y: 1, z: 0 }
    };
    const node = feature(data, 'body_p' as BodyId);
    const request = untouched(node) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'pattern' }
    >;
    expect(request).toMatchObject({
      count: 'n',
      spacing: 12,
      direction: { x: 1, y: 1, z: 0 }
    });
    // The stored vector cannot be cleared: Y writes the Y axis as one.
    const { direction: _kept, ...along } = request;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      { ...along, axis: 'y' }
    );
    expect(update?.data).toMatchObject({
      axis: 'y',
      direction: { x: 0, y: 1, z: 0 }
    });
  });

  it('linear pattern: a stored vector opens as a custom one, each part editable', () => {
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'linear',
      count: 3,
      axis: 'x',
      spacing: 12,
      angleDeg: 0,
      direction: { x: 1, y: 'tilt', z: 0 }
    };
    const node = feature(data, 'body_p' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options.axis).toBe('custom');
    expect(armed.seed.raws.dirY).toBe('tilt');
    // A new Y part is stored as the vector's, the rest as stored.
    const request = untouched(node, { dirY: 2 }) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'pattern' }
    >;
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        request
      )?.data
    ).toMatchObject({ direction: { x: 1, y: 2, z: 0 } });
  });

  it('M02 feature pattern: a repeated feature with no face to show is kept (review)', () => {
    const boss = 'feat_boss' as FeatureId;
    const hole = 'feat_hole' as FeatureId;
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'linear',
      count: 3,
      axis: 'x',
      spacing: 12,
      angleDeg: 0,
      sourceFeatureIds: [boss, hole]
    };
    const node = feature(data, 'body_p' as BodyId);
    // A later cut removed the boss: the model shows only the hole's faces.
    const context: InPlaceEditContext = {
      ...EDIT_CTX,
      featureFace: (bodyId, featureId) =>
        featureId === hole
          ? { ...TOP, bodyId, feature: { featureId, name: 'Hole' } }
          : null
    };
    const armed = inPlaceEditSeed(node, context)!;
    expect(armed.seed.slots.faces).toHaveLength(1);
    expect(armed.seed.options.keepSources).toBe(boss);
    // A spacing change writes both back, not only the one on screen.
    const request = untouched(node, { spacing: 20 }, context) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'pattern' }
    >;
    expect(request.sourceFeatureIds).toEqual([hole, boss]);
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        request
      )?.data
    ).toMatchObject({ spacing: 20, sourceFeatureIds: [hole, boss] });
    // A feature picked on another body starts the set over there: the boss,
    // made on this body, is not carried to one it is not on (re-check).
    const elsewhere = IN_PLACE_TOOL_SPECS['linear-pattern'].request(
      {
        ...EMPTY_SLOTS_FOR_EDIT,
        faces: [
          {
            ...TOP,
            bodyId: 'body_other' as BodyId,
            feature: { featureId: 'feat_other' as FeatureId, name: 'Other' }
          }
        ]
      },
      { count: 3, spacing: 20 },
      { ...armed.seed.options },
      {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        saved: data
      },
      { count: 3, spacing: 20 }
    );
    expect(elsewhere).toMatchObject({
      targetBodyId: 'body_other',
      sourceFeatureIds: ['feat_other']
    });
  });

  it('M02 feature pattern: its features and skipped copies round-trip unchanged', () => {
    const hole = 'feat_hole' as FeatureId;
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'linear',
      count: 4,
      axis: 'x',
      spacing: 12,
      angleDeg: 0,
      sourceFeatureIds: [hole],
      skippedInstances: ['2']
    };
    const node = feature(data, 'body_p' as BodyId);
    const context: InPlaceEditContext = {
      ...EDIT_CTX,
      featureFace: (bodyId, featureId) => ({
        ...TOP,
        bodyId,
        feature: { featureId, name: 'Hole' }
      })
    };
    const armed = inPlaceEditSeed(node, context)!;
    expect(armed.tool).toBe('linear-pattern');
    expect(armed.seed.options).toMatchObject({
      repeat: 'features',
      skip: '2'
    });
    expect(armed.seed.slots.bodies).toEqual([]);
    const request = untouched(node, {}, context) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'pattern' }
    >;
    expect(request).toMatchObject({
      targetBodyId: BODY,
      sourceFeatureIds: [hole],
      skippedInstances: ['2']
    });
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).toMatchObject({
      sourceFeatureIds: [hole],
      skippedInstances: ['2']
    });
    expect(update).not.toHaveProperty('clearData');
    // Every copy brought back: the stored list is cleared, not left behind.
    const { skippedInstances: _skipped, ...kept } = request;
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        kept
      )?.clearData
    ).toEqual(['skippedInstances']);
  });

  it('M02 point pattern: its points reopen as picks and write back unchanged', () => {
    const SKETCH_P = 'sketch_points' as SketchId;
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'points',
      count: 3,
      axis: 'x',
      spacing: 10,
      angleDeg: 360,
      points: {
        sketchId: SKETCH_P,
        pointIds: ['p_ref', 'p_a', 'p_b'],
        referencePointId: 'p_ref'
      },
      skippedInstances: ['p_b']
    };
    const node = feature(data, 'body_p' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.tool).toBe('point-pattern');
    // The original's point stays the stored reference, not a pick.
    expect(armed.seed.slots.path).toEqual([
      { sketchId: SKETCH_P, entityId: 'p_a' },
      { sketchId: SKETCH_P, entityId: 'p_b' }
    ]);
    expect(armed.seed.options.skip).toBe('p_b');
    const spec = IN_PLACE_TOOL_SPECS[armed.tool];
    const request = spec.request(
      { ...armed.seed.slots, axis: null, refs: [], image: null },
      {},
      armed.seed.options,
      {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        saved: data,
        sketchPoints: () => [
          { id: 'p_ref', at: { x: 0, y: 0, z: 0 } },
          { id: 'p_a', at: { x: 30, y: 0, z: 0 } },
          { id: 'p_b', at: { x: 0, y: 30, z: 0 } }
        ]
      }
    ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).toMatchObject({
      patternKind: 'points',
      points: data.points,
      skippedInstances: ['p_b']
    });
    expect(update).not.toHaveProperty('clearData');
  });

  it('M02 path pattern: its curves reopen as picks and write back unchanged', () => {
    const SKETCH_P = 'sketch_path' as SketchId;
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'path',
      count: 3,
      axis: 'x',
      spacing: 25,
      angleDeg: 360,
      path: {
        sketchId: SKETCH_P,
        entityIds: ['l_b', 'l_a'],
        reversed: true,
        orientation: 'tangent'
      },
      skippedInstances: ['2']
    };
    const node = feature(data, 'body_p' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.tool).toBe('path-pattern');
    expect(armed.seed.slots.path).toEqual([
      { sketchId: SKETCH_P, entityId: 'l_b' },
      { sketchId: SKETCH_P, entityId: 'l_a' }
    ]);
    expect(armed.seed.options).toMatchObject({ skip: '2', orient: 'tangent' });
    // Start is read from the path once it reads, not opened on Near end
    // over a saved reversal (#2127).
    expect(armed.seed.options).not.toHaveProperty('start');
    expect(armed.seed.values).toMatchObject({ count: 3, spacing: 25 });
    const spec = IN_PLACE_TOOL_SPECS[armed.tool];
    const basis = {
      origin: { x: 0, y: 0, z: 0 },
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    };
    const request = spec.request(
      { ...armed.seed.slots, axis: null, refs: [], image: null },
      { count: 3, spacing: 25 },
      armed.seed.options,
      {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        saved: data,
        // No body box is published here, so the start the edit stored is
        // the one the tool keeps.
        bodyBounds: () => ({
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 1 }
        }),
        sketchPath: (_sketchId, entityIds) => ({
          basis,
          curves: entityIds.map((id) => ({
            kind: 'line' as const,
            id,
            start: id === 'l_a' ? { x: 0, y: 0 } : { x: 100, y: 0 },
            end: id === 'l_a' ? { x: 100, y: 0 } : { x: 100, y: 100 }
          }))
        })
      },
      { count: 3, spacing: 25 }
    ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).toMatchObject({
      patternKind: 'path',
      count: 3,
      spacing: 25,
      path: data.path,
      skippedInstances: ['2']
    });
    expect(update).not.toHaveProperty('clearData');
  });

  it('M02 mirror pattern: its plane reopens typed and writes back unchanged', () => {
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'mirror',
      count: 2,
      axis: 'x',
      spacing: 10,
      angleDeg: 360,
      mirrorPlane: {
        // An expression, and a number written otherwise than a number
        // prints: both come back as written (review).
        origin: { x: 'half', y: '50.0', z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    };
    const node = feature(data, 'body_m' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.tool).toBe('mirror-pattern');
    expect(armed.seed.options.planeMode).toBe('typed');
    expect(armed.seed.values).toMatchObject({ planeNX: 1 });
    const spec = IN_PLACE_TOOL_SPECS[armed.tool];
    const values = { ...armed.seed.values, planeOX: 'half', planeOY: '50.0' };
    const request = spec.request(
      { ...armed.seed.slots, axis: null, refs: [], image: null },
      values,
      armed.seed.options,
      {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        saved: data
      },
      { ...armed.seed.values, planeOX: 50, planeOY: 50 }
    ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).toMatchObject({
      patternKind: 'mirror',
      mirrorPlane: data.mirrorPlane
    });
    expect(update).not.toHaveProperty('clearData');
  });

  it('M02 (v163) uniform ring and third grid direction: reopen, write back unchanged, or clear', () => {
    const ctx = (data: FeatureData) => ({
      sketchViews: [],
      datumAxes: undefined,
      datumLabel: () => 'Axis',
      saved: data
    });
    const roundTrip = (
      data: FeatureData,
      change: {
        values?: Record<string, number>;
        options?: Record<string, string>;
      } = {}
    ) => {
      const node = feature(data, 'body_t' as BodyId);
      const armed = inPlaceEditSeed(node, EDIT_CTX)!;
      const spec = IN_PLACE_TOOL_SPECS[armed.tool];
      const slots = {
        ...armed.seed.slots,
        axis:
          armed.tool === 'circular-pattern'
            ? {
                id: 'world-z',
                label: 'Z axis',
                origin: { x: 0, y: 0, z: 0 },
                direction: { x: 0, y: 0, z: 1 },
                choice: { world: 'z' as const }
              }
            : null,
        refs: [],
        image: null
      };
      const values = { ...armed.seed.values, ...change.values };
      const request = spec.request(
        slots,
        values,
        { ...armed.seed.options, ...change.options },
        ctx(data),
        values
      ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
      return {
        armed,
        update: inPlaceFeatureUpdate(
          { featureId: node.featureId, name: node.name, data },
          request
        )
      };
    };
    const ring = (orientation?: 'rotated' | 'uniform'): FeatureData => ({
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'circular',
      count: 4,
      axis: 'z',
      spacing: 10,
      angleDeg: 360,
      ...(orientation ? { orientation } : {})
    });
    const uniform = roundTrip(ring('uniform'));
    expect(uniform.armed.seed.options.orientation).toBe('uniform');
    expect(uniform.update?.data).toMatchObject({ orientation: 'uniform' });
    // (A world-axis ring always clears the absent datum axis.)
    expect(uniform.update?.clearData ?? []).not.toContain('orientation');
    // A stored 'rotated' is kept while the copies stay turned.
    const rotated = roundTrip(ring('rotated'));
    expect(rotated.update?.data).toMatchObject({ orientation: 'rotated' });
    expect(rotated.update?.clearData ?? []).not.toContain('orientation');
    // Switched back to Turned, a uniform ring clears the field.
    expect(
      roundTrip(ring('uniform'), { options: { orientation: 'rotated' } }).update
        ?.clearData
    ).toContain('orientation');
    expect(roundTrip(ring()).update?.data).not.toHaveProperty('orientation');

    const grid: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'grid',
      count: 2,
      axis: 'x',
      spacing: 20,
      angleDeg: 360,
      axis2: 'y',
      spacing2: 20,
      count2: 2,
      axis3: 'z',
      count3: 3,
      spacing3: 40,
      spacingMode3: 'total',
      skippedInstances: ['1-1-2']
    };
    const layered = roundTrip(grid);
    expect(layered.armed.seed.options).toMatchObject({
      axis3: 'z',
      extent3: 'total'
    });
    expect(layered.armed.seed.values).toMatchObject({ count3: 3, total3: 40 });
    expect(layered.update?.data).toMatchObject({
      axis3: 'z',
      count3: 3,
      spacing3: 40,
      spacingMode3: 'total',
      skippedInstances: ['1-1-2']
    });
    expect(layered.update).not.toHaveProperty('clearData');
    // Back to one layer: the four fields and the layer's skip go.
    expect(
      roundTrip(grid, { options: { axis3: 'none' } }).update
    ).toMatchObject({
      clearData: [
        'skippedInstances',
        'axis3',
        'count3',
        'spacing3',
        'spacingMode3'
      ]
    });
  });

  it('M02 total-length pattern: reopens as Total and writes back unchanged, or clears', () => {
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'linear',
      count: 4,
      axis: 'x',
      spacing: 60,
      angleDeg: 360,
      spacingMode: 'total'
    };
    const node = feature(data, 'body_t' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.tool).toBe('linear-pattern');
    expect(armed.seed.options.extent).toBe('total');
    expect(armed.seed.values).toMatchObject({ total: 60, count: 4 });
    const spec = IN_PLACE_TOOL_SPECS[armed.tool];
    const ctx = {
      sketchViews: [],
      datumAxes: undefined,
      datumLabel: () => 'Axis',
      saved: data
    };
    const slots = { ...armed.seed.slots, axis: null, refs: [], image: null };
    const request = spec.request(
      slots,
      armed.seed.values,
      armed.seed.options,
      ctx,
      armed.seed.values
    ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).toMatchObject({ spacing: 60, spacingMode: 'total' });
    expect(update).not.toHaveProperty('clearData');
    // Switched to Between copies, the mode is cleared.
    const between = spec.request(
      slots,
      { ...armed.seed.values, spacing: 20 },
      { ...armed.seed.options, extent: 'spacing' },
      ctx,
      { ...armed.seed.values, spacing: 20 }
    ) as Extract<ResolvedInPlaceRequest, { tool: 'pattern' }>;
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        between
      )
    ).toMatchObject({ data: { spacing: 20 }, clearData: ['spacingMode'] });
  });

  it('loft: a stored apex opens as a point, each coordinate editable', () => {
    const data: FeatureData = {
      featureKind: 'loft',
      sections: [
        { sketchId: SKETCH, profile: { regionFingerprint: 7 } as never },
        { sketchId: SKETCH, profile: { regionFingerprint: 7 } as never }
      ],
      mode: 'ruled',
      endPoint: { x: 3, y: 'off', z: 40 }
    };
    const node = feature(data, 'body_l' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.options.end).toBe('point');
    expect(armed.seed.raws.apexY).toBe('off');
    const untouchedRequest = untouched(node) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'loft' }
    >;
    expect(untouchedRequest.endPoint).toEqual({ x: 3, y: 'off', z: 40 });
    const moved = untouched(node, { apexX: 9 }) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'loft' }
    >;
    expect(moved.endPoint).toEqual({ x: 9, y: 'off', z: 40 });
  });

  it('loft: a near-plane apex reopens as stored, not as the coplanar value (#2327)', () => {
    const data: FeatureData = {
      featureKind: 'loft',
      sections: [
        { sketchId: SKETCH, profile: { regionFingerprint: 7 } as never },
        { sketchId: SKETCH, profile: { regionFingerprint: 7 } as never }
      ],
      mode: 'ruled',
      endPoint: { x: 13, y: -40.000002, z: -7 }
    };
    const node = feature(data, 'body_l' as BodyId);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    expect(armed.seed.values.apexY).toBe(-40.000002);
    const apexY = IN_PLACE_TOOL_SPECS.loft.values.find(
      (value) => value.id === 'apexY'
    )!;
    // The field reads the stored value, and that text entered again is the
    // same value: reopening and pressing Enter changes nothing.
    const text = panelValueText(apexY, armed.seed.values.apexY!);
    expect(text).toBe('-40.000002');
    expect(Number(text)).toBe(data.endPoint!.y);
    const untouchedRequest = untouched(node) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'loft' }
    >;
    expect(untouchedRequest.endPoint).toEqual({ x: 13, y: -40.000002, z: -7 });
  });

  it('grid pattern: an absent second direction stays absent while it follows', () => {
    const data: FeatureData = {
      featureKind: 'pattern',
      targetBodyId: BODY,
      patternKind: 'grid',
      count: 3,
      axis: 'x',
      spacing: 12,
      angleDeg: 0
    };
    const node = feature(data, 'body_p' as BodyId);
    const request = untouched(node) as Extract<
      ResolvedInPlaceRequest,
      { tool: 'pattern' }
    >;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request
    );
    expect(update?.data).not.toHaveProperty('axis2');
    expect(update?.data).not.toHaveProperty('spacing2');
    expect(update?.data).not.toHaveProperty('count2');
    // A new first spacing or count carries the second along: still absent.
    const followed = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      untouched(node, { spacing: 15, count: 4 }) as Extract<
        ResolvedInPlaceRequest,
        { tool: 'pattern' }
      >
    );
    expect(followed?.data).toMatchObject({ spacing: 15, count: 4 });
    expect(followed?.data).not.toHaveProperty('spacing2');
    expect(followed?.data).not.toHaveProperty('count2');
    // Set to the first's value on purpose, it is written and stops following.
    const pinned = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      untouched(node, { spacing2: 12, count2: 3 }) as Extract<
        ResolvedInPlaceRequest,
        { tool: 'pattern' }
      >
    );
    expect(pinned?.data).toMatchObject({ spacing2: 12, count2: 3 });
    // Set apart from the first, it is written.
    expect(
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        { ...request, spacing2: 30 }
      )?.data
    ).toMatchObject({ spacing2: 30 });
  });

  it('scale: the pivot and the rest of the transform stay as stored', () => {
    const data: FeatureData = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: 2
      }
    };
    const node = feature(data);
    const armed = inPlaceEditSeed(node, EDIT_CTX)!;
    // The box the handle works on is the body before the scale, about the
    // origin an old scale (no pivot) turned about.
    expect(armed.seed.slots.bodies[0]).toMatchObject({
      max: { x: 10, y: 5, z: 2 }
    });
    expect(armed.seed.lockedOptions).toContain('copy');
    // It opens about the origin it scaled about, and stays so.
    expect(armed.seed.options.pivot).toBe('origin');
    expect(untouched(node)).not.toHaveProperty('pivot');
    const update = (pivot?: { x: number; y: number; z: number }) =>
      inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        {
          tool: 'transform',
          targetBodyId: BODY,
          translation: { x: 0, y: 0, z: 0 },
          scale: 3,
          ...(pivot ? { pivot } : {})
        }
      );
    expect(update()?.data).toEqual({
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: 3
      }
    });
    // A pivot chosen in the edit is written.
    expect(update({ x: 5, y: 2.5, z: 1 })?.data).toMatchObject({
      transform: { scale: 3, pivot: { x: 5, y: 2.5, z: 1 } }
    });
  });

  it('rotate about axis: the rig works on the body before the turn', () => {
    const data: FeatureData = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      },
      axisRotation: {
        axis: { type: 'datum-axis', datumFeatureId: 'axis_1' as FeatureId },
        angleDeg: 90
      }
    };
    // Shown turned a quarter about Z: the 20 × 10 × 4 box now runs 10 in x.
    const ctx: InPlaceEditContext = {
      ...EDIT_CTX,
      body: (bodyId) => ({
        bodyId,
        min: { x: -10, y: 0, z: 0 },
        max: { x: 0, y: 20, z: 4 }
      }),
      datumAxis: () => ({
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 }
      })
    };
    const armed = inPlaceEditSeed(feature(data), ctx)!;
    expect(armed.seed.slots.bodies[0]).toMatchObject({
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 10, z: 4 }
    });
  });

  it("scale: a copy's handle works on its source as it stands", () => {
    const data: FeatureData = {
      featureKind: 'transform',
      targetBodyId: BODY,
      copy: true,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: 2
      }
    };
    const armed = inPlaceEditSeed(feature(data), EDIT_CTX)!;
    // The source is live and unscaled: its box is not shrunk again.
    expect(armed.seed.slots.bodies[0]).toMatchObject({
      max: { x: 20, y: 10, z: 4 }
    });
  });

  it('a suppressed feature previews built, its document left as it is', () => {
    const node = {
      id: 'node_s',
      kind: 'feature',
      featureId: 'feat_s',
      name: 'Shell',
      data: {},
      metadata: { suppressed: true, colour: 'red' }
    };
    const document = {
      nodes: { node_s: node }
    } as unknown as ProjectDocument;
    const built = withFeatureBuilt(document, 'feat_s' as FeatureId);
    expect(built.nodes.node_s?.metadata).toEqual({ colour: 'red' });
    expect(node.metadata).toEqual({ suppressed: true, colour: 'red' });
    // A live feature, or another one, leaves the document alone.
    expect(withFeatureBuilt(built, 'feat_s' as FeatureId)).toBe(built);
    expect(withFeatureBuilt(document, 'feat_x' as FeatureId)).toBe(document);
  });
  it('hole: step sizes it never stored stay absent until they are set', () => {
    const saved: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'counterbore',
      diameter: 6,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    };
    const update = {
      featureId: 'feat_1' as FeatureId,
      data: {
        ...saved,
        counterboreDiameter: 11,
        counterboreDepth: 3
      }
    } as unknown as FeatureUpdateInput;
    expect(keepAbsentHoleSteps(update, saved, []).data).not.toHaveProperty(
      'counterboreDiameter'
    );
    expect(
      keepAbsentHoleSteps(update, saved, ['counterboreDepth']).data
    ).toMatchObject({ counterboreDepth: 3 });
    expect(
      keepAbsentHoleSteps(update, saved, ['counterboreDepth']).data
    ).not.toHaveProperty('counterboreDiameter');
  });

  it('hole on sketch points (M01): its points reopen as picks; moved off them, they clear', () => {
    const SKETCH_P = 'sketch_points' as SketchId;
    const saved: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'simple',
      diameter: 6,
      depthMode: 'through',
      position: { u: 0, v: 0 },
      points: { sketchId: SKETCH_P, pointIds: ['p_a', 'p_b'] }
    };
    const armed = inPlaceEditSeed(
      feature(saved, 'body_h' as BodyId),
      EDIT_CTX
    )!;
    expect(armed.tool).toBe('hole');
    expect(armed.seed.options.place).toBe('points');
    expect(armed.seed.slots.path).toEqual([
      { sketchId: SKETCH_P, entityId: 'p_a' },
      { sketchId: SKETCH_P, entityId: 'p_b' }
    ]);
    expect(untouched(feature(saved, 'body_h' as BodyId))).toMatchObject({
      tool: 'modeling',
      state: { value: { points: saved.points } }
    });
    // Kept on points, the patch clears nothing.
    const kept = {
      featureId: 'feat_1' as FeatureId,
      data: { ...saved }
    } as unknown as FeatureUpdateInput;
    expect(keepAbsentHoleSteps(kept, saved, [])).not.toHaveProperty(
      'clearData'
    );
    // Moved back to one position, the patch clears them.
    const { points: _points, ...single } = saved;
    const moved = {
      featureId: 'feat_1' as FeatureId,
      data: single
    } as unknown as FeatureUpdateInput;
    expect(keepAbsentHoleSteps(moved, saved, []).clearData).toEqual(['points']);
  });

  it('hole sized by a standard (M01): it reopens as chosen; set to Any, it clears', () => {
    const saved: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'simple',
      diameter: 0.196,
      depthMode: 'through',
      position: { u: 0, v: 0 },
      standard: { system: 'ansi', size: '#10', kind: 'clearance', fit: 'close' }
    };
    const armed = inPlaceEditSeed(
      feature(saved, 'body_h' as BodyId),
      EDIT_CTX
    )!;
    expect(armed.seed.options).toMatchObject({
      standard: 'ansi',
      ansiSize: '#10',
      holeFor: 'clearance',
      ansiFit: 'close'
    });
    expect(
      untouched(
        feature(saved, 'body_h' as BodyId),
        {},
        {
          ...EDIT_CTX
        }
      )
    ).toMatchObject({
      tool: 'modeling',
      state: { value: { standard: saved.standard } }
    });
    const { standard: _standard, ...plain } = saved;
    const update = {
      featureId: 'feat_1' as FeatureId,
      data: plain
    } as unknown as FeatureUpdateInput;
    expect(keepAbsentHoleSteps(update, saved, []).clearData).toEqual([
      'standard'
    ]);
  });

  it('tapped hole (M01): its thread reopens as stored; drilled only, it clears', () => {
    const saved: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'simple',
      diameter: 5,
      depthMode: 'blind',
      depth: 12,
      position: { u: 0, v: 0 },
      standard: { system: 'iso', size: 'M6', kind: 'tap-drill' },
      tapped: { length: 8, clearance: 0, hand: 'left' }
    };
    const armed = inPlaceEditSeed(
      feature(saved, 'body_h' as BodyId),
      EDIT_CTX
    )!;
    expect(armed.seed.options).toMatchObject({
      tap: 'tapped',
      tapForm: 'modeled',
      tapFit: 'exact',
      holeFor: 'tap-drill'
    });
    // A cosmetic thread reopens as one (M01, schema v67).
    expect(
      inPlaceEditSeed(
        feature({ ...saved, tapped: { cosmetic: true } }, 'body_h' as BodyId),
        EDIT_CTX
      )!.seed.options.tapForm
    ).toBe('cosmetic');
    expect(armed.seed.values.tapLength).toBe(8);
    // U01: a clearance of its own reopens on an "As saved" Thread fit chip,
    // not with no fit chosen, and goes back as stored.
    const ownFit = inPlaceEditSeed(
      feature(
        { ...saved, tapped: { ...saved.tapped, clearance: 0.1 } },
        'body_h' as BodyId
      ),
      EDIT_CTX
    )!;
    expect(ownFit.seed.options.tapFit).toBe('stored');
    expect(ownFit.seed.choices.tapFit).toEqual([
      { value: 'stored', label: 'As saved' }
    ]);
    expect(armed.seed.choices.tapFit).toBeUndefined();
    expect(
      untouched(
        feature(
          { ...saved, tapped: { ...saved.tapped, clearance: 0.1 } },
          'body_h' as BodyId
        )
      )
    ).toMatchObject({ state: { value: { tapped: { clearance: 0.1 } } } });
    expect(untouched(feature(saved, 'body_h' as BodyId))).toMatchObject({
      state: { value: { tapped: { length: '8', clearance: 0, hand: 'left' } } }
    });
    const { tapped: _tapped, ...drilled } = saved;
    const update = {
      featureId: 'feat_1' as FeatureId,
      data: drilled
    } as unknown as FeatureUpdateInput;
    expect(keepAbsentHoleSteps(update, saved, []).clearData).toEqual([
      'tapped'
    ]);
  });

  it('tapped through-hole (M01, U01): an untouched thread reopens as the whole bore', () => {
    const saved: FeatureData = {
      featureKind: 'hole',
      targetBodyId: BODY,
      faceHash: 11,
      style: 'simple',
      diameter: 6.8,
      depthMode: 'through',
      depth: 10,
      position: { u: 0, v: 0 },
      standard: { system: 'iso', size: 'M8', kind: 'tap-drill' },
      tapped: {}
    };
    const armed = inPlaceEditSeed(
      feature(saved, 'body_h' as BodyId),
      EDIT_CTX
    )!;
    // No stored length: the thread's value is not the user's, so its arrow
    // reads the whole bore (not the inactive 10 mm depth) on reopen…
    expect(armed.seed.touched).not.toContain('tapLength');
    // …and an untouched Done writes the whole bore back.
    const back = untouched(feature(saved, 'body_h' as BodyId));
    expect(back).toMatchObject({ state: { value: { tapped: {} } } });
    expect(back).not.toHaveProperty('state.value.tapped.length');
    // A stored length reopens as the user's, read as its number.
    const stopped = inPlaceEditSeed(
      feature({ ...saved, tapped: { length: 12 } }, 'body_h' as BodyId),
      EDIT_CTX
    )!;
    expect(stopped.seed.touched).toContain('tapLength');
    expect(stopped.seed.values.tapLength).toBe(12);
  });

  it('boolean: its bodies, operation and kept inputs', () => {
    const data: FeatureData = {
      featureKind: 'boolean',
      operation: 'subtract',
      targetBodyIds: [BODY, 'body_b' as BodyId],
      keepOriginals: 'tools'
    };
    expect(untouched(feature(data, 'body_r' as BodyId))).toEqual({
      tool: 'boolean',
      operation: 'subtract',
      targetBodyIds: [BODY, 'body_b'],
      keepOriginals: 'tools'
    });
  });

  it('fillet: its stored edge set and names, its end radius and law', () => {
    const references = [
      { kind: 'edge', currentHash: 21, stored: true },
      { kind: 'edge', currentHash: 22, stored: true }
    ] as never[];
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21, 22],
      edgeReferences: references,
      radius: 'r',
      endRadius: 3,
      radiusLaw: 'scurve'
    };
    expect(untouched(feature(data, 'body_f' as BodyId))).toEqual({
      tool: 'edge-modifier',
      kind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21, 22],
      edgeReferences: references,
      size: 'r',
      endRadius: 3,
      radiusLaw: 'scurve'
    });
    // A set stored hash-only stays hash-only, whatever the body names now.
    const { edgeReferences: _named, ...hashOnly } = data;
    expect(untouched(feature(hashOnly, 'body_f' as BodyId))).not.toHaveProperty(
      'edgeReferences'
    );
  });

  it('fillet: per-vertex radii round-trip through the corner values (M03, v151)', () => {
    const named = (hash: number, from: number[], to: number[]) => ({
      kind: 'edge',
      currentHash: hash,
      stored: true,
      witness: {
        curveType: 'LINE',
        length: 1,
        closed: false,
        endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
        midpoint: [0, 0, 0]
      }
    });
    const references = [
      named(21, [0, 0, 0], [10, 0, 0]),
      named(22, [10, 5, 0], [10, 0, 0])
    ] as never[];
    const vertexRadii = [
      { edge: 0, end: 0 as const, radius: 1 },
      { edge: 0, end: 1 as const, radius: 'r' },
      { edge: 1, end: 1 as const, radius: 'r' },
      { edge: 1, end: 0 as const, radius: 3 }
    ];
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21, 22],
      edgeReferences: references,
      radius: 2,
      endRadius: 2,
      radiusLaw: 'linear',
      vertexRadii,
      edgeRuns: [true, true]
    };
    expect(untouched(feature(data, 'body_f' as BodyId))).toMatchObject({
      tool: 'edge-modifier',
      kind: 'fillet',
      radiusLaw: 'linear',
      vertexRadii,
      edgeRuns: [true, true]
    });
  });

  it('fillet: an edge turned since its corners were set keeps its stored run (review)', () => {
    // Stored running end 1 → end 0; the live edge now ends at (10, 0, 0),
    // witness end 1, so it reads as running the other way.
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21],
      edgeReferences: [
        {
          kind: 'edge',
          currentHash: 21,
          stored: true,
          witness: {
            curveType: 'LINE',
            length: 1,
            closed: false,
            endpoints: [
              [0, 0, 0],
              [10e6, 0, 0]
            ],
            midpoint: [0, 0, 0]
          }
        }
      ] as never[],
      radius: 1,
      endRadius: 3,
      radiusLaw: 'linear',
      vertexRadii: [
        { edge: 0, end: 0, radius: 1 },
        { edge: 0, end: 1, radius: 3 }
      ],
      edgeRuns: [false]
    };
    // Done writes the stored run back, so the build refuses the turn by
    // name instead of taking a run that swaps the two corners' radii.
    expect(untouched(feature(data, 'body_f' as BodyId))).toMatchObject({
      vertexRadii: data.vertexRadii,
      edgeRuns: [false]
    });
  });

  it('fillet: a surviving edge keeps its own stored run when another is lost (review)', () => {
    const named = (hash: number, from: number[], to: number[]) => ({
      kind: 'edge',
      currentHash: hash,
      stored: true,
      witness: {
        curveType: 'LINE',
        length: 1,
        closed: false,
        endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
        midpoint: [0, 0, 0]
      }
    });
    // Edge 20 no longer resolves; edge 21 was stored running end 1 → end 0
    // and now reads the other way (its drawn end is witness end 1).
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [20, 21],
      // Stored in the other order: each edge keeps its own name (review).
      edgeReferences: [
        named(21, [0, 0, 0], [10, 0, 0]),
        named(20, [0, 5, 0], [10, 5, 0])
      ] as never[],
      radius: 1,
      endRadius: 2,
      radiusLaw: 'linear',
      radiusStations: [{ at: 0.25, radius: 3 }],
      edgeRuns: [true, false]
    };
    const request = untouched(feature(data, 'body_f' as BodyId)) as {
      edgeHashes?: number[];
      edgeRuns?: boolean[];
    };
    // Its own stored run, not the lost edge's in slot zero: the build then
    // refuses the reversal by name instead of placing the station at 25 %
    // from the wrong end.
    expect(request.edgeHashes).toEqual([21]);
    expect(request.edgeRuns).toEqual([false]);
    expect(
      (
        request as { edgeReferences?: { currentHash: number }[] }
      ).edgeReferences?.map((reference) => reference.currentHash)
    ).toEqual([21]);
  });

  it.each([
    {
      // An upstream resize has made the 10 mm edge 16 mm long, drawn from
      // (16, 0, 0) back to the origin: 62.5 % from witness end 0 is x = 10.
      label: 'grown and drawn back',
      start: 16,
      end: 0,
      run: false,
      at: 10
    },
    {
      // Shrunk past half its stored length, still drawn as stored: its far
      // end now sits nearer the stored witness end 0 (review).
      label: 'shrunk past half',
      start: 0,
      end: 4,
      run: true,
      at: 2.5
    }
  ])(
    'fillet: a reopened station stands on an edge $label where a fresh pick puts it (#2286)',
    ({ start, end, run, at }) => {
      const named = (from: number[], to: number[]) => ({
        kind: 'edge',
        currentHash: 21,
        stored: true,
        witness: {
          curveType: 'LINE',
          length: 1,
          closed: false,
          endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
          midpoint: [0, 0, 0]
        }
      });
      const current = named([0, 0, 0], [Math.max(start, end), 0, 0]);
      const resized: InPlaceEditContext = {
        ...EDIT_CTX,
        edge: (bodyId, hash) =>
          hash === 21
            ? {
                bodyId,
                hash,
                topologyId: 'e21',
                reference: current as never,
                middle: { x: (start + end) / 2, y: 0, z: 0 },
                outward: { x: 0, y: -1, z: 0 },
                start: { x: start, y: 0, z: 0 },
                end: { x: end, y: 0, z: 0 }
              }
            : null
      };
      // Stored on a 10 mm edge from the origin.
      const data: FeatureData = {
        featureKind: 'fillet',
        targetBodyId: BODY,
        edgeHashes: [21],
        edgeReferences: [named([0, 0, 0], [10, 0, 0])] as never[],
        radius: 1,
        endRadius: 3,
        radiusLaw: 'scurve',
        radiusStations: [{ at: 0.625, radius: 4 }],
        edgeRuns: [run]
      };
      const node = feature(data, 'body_f' as BodyId);
      const armed = inPlaceEditSeed(node, resized)!;
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const ctx: InPlaceContext = {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        evaluate: EDIT_CTX.evaluate
      };
      const station = (edges: InPlaceSlots['edges']) =>
        spec
          .handles(
            { ...EMPTY_SLOTS_FOR_EDIT, edges },
            armed.seed.values,
            ctx,
            armed.seed.options
          )
          .find((handle) => handle.valueId === 'midRadius')?.params;
      // The edit still writes the stored name back, and the edge's run.
      expect(armed.seed.slots.edges[0]?.reference).toEqual(
        data.edgeReferences![0]
      );
      expect(untouched(node, {}, resized)).toMatchObject({ edgeRuns: [run] });
      // 62.5 % of the edge as it is now from witness end 0, as the build
      // measures it, not of the 10 mm edge it was stored on.
      expect(station(armed.seed.slots.edges)).toMatchObject({
        origin: { x: at, y: 0, z: 0 },
        direction: { x: -0, y: 1, z: -0 }
      });
      // The same edge picked afresh, carrying the body's current name.
      const fresh = resized.edge(BODY, 21)!;
      expect(station([fresh])).toEqual(station(armed.seed.slots.edges));
    }
  );

  it('fillet: an edge an upstream edit turned keeps its stored run across the pick refresh (#2286 review)', () => {
    const named = (from: number[], to: number[]) => ({
      kind: 'edge',
      currentHash: 21,
      stored: true,
      witness: {
        curveType: 'LINE',
        length: 1,
        closed: false,
        endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
        midpoint: [0, 0, 0]
      }
    });
    // Stored drawn x = 0 → 10, witness end 0 to end 1; an upstream edit has
    // redrawn the same named edge from x = 16 back to x = 12.
    const turned = {
      topologyId: 'e21',
      hash: 21,
      curve: { type: 'LINE' },
      points: [16, 0, 0, 12, 0, 0],
      reference: named([12, 0, 0], [16, 0, 0])
    } as unknown as EdgeTopology;
    const live = (bodyId: string) =>
      edgePickOf(
        bodyId as BodyId,
        { topology: { edges: [turned], faces: [] } } as never,
        undefined,
        21,
        () => null
      )!;
    const context: InPlaceEditContext = {
      ...EDIT_CTX,
      edge: (bodyId, hash) => (hash === 21 ? live(bodyId) : null)
    };
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21],
      edgeReferences: [named([0, 0, 0], [10, 0, 0])] as never[],
      radius: 1,
      endRadius: 3,
      radiusLaw: 'scurve',
      radiusStations: [{ at: 0.625, radius: 4 }],
      edgeRuns: [true]
    };
    const node = feature(data, 'body_f' as BodyId);
    const armed = inPlaceEditSeed(node, context)!;
    // The refresh after a rebuild places the pick on the edge as drawn now.
    const { edges } = refreshedEdgePicks(
      armed.seed.slots.edges,
      { [BODY]: { topology: { edges: [turned] } } } as never,
      (bodyId) => live(bodyId)
    );
    expect(edges[0]).toMatchObject({
      start: { x: 16, y: 0, z: 0 },
      end: { x: 12, y: 0, z: 0 }
    });
    // Seeded and refreshed, the edge keeps the run it was stored with, so
    // Done writes it back and the build refuses the turned edge by name
    // rather than reading the station from the other end (37.5 %).
    expect(filletEdgeRuns(armed.seed.slots.edges)).toEqual([true]);
    expect(filletEdgeRuns(edges)).toEqual([true]);
    expect(untouched(node, {}, context)).toMatchObject({ edgeRuns: [true] });
    // Picked again, the edge reads the way it is drawn now.
    expect(filletEdgeRuns([live(BODY)])).toEqual([false]);
  });

  it.each([
    {
      // Turned 180 degrees about x: the same named edge now ends at
      // (1, -10, 0), drawn against the stored witness.
      label: 'turned',
      to: [1, -10, 0],
      builds: false,
      station: { x: 0.375, y: -3.75, z: 0 }
    },
    {
      // Stretched along its own line, drawn the way it was stored.
      label: 'stretched',
      to: [2, 20, 0],
      builds: true,
      station: { x: 1.25, y: 12.5, z: 0 }
    }
  ])(
    'fillet: an edge rebuilt $label under a new hash goes back with the name its run was set against (#2286 review)',
    ({ to, builds, station }) => {
      const named = (hash: number, end: number[]) => ({
        kind: 'edge',
        currentHash: hash,
        producingFeatureId: 'feat_box',
        lineageName: 'box.edge.7',
        witness: {
          curveType: 'LINE',
          length: 1,
          closed: false,
          endpoints: [[0, 0, 0], end.map((v) => v * 1e6)],
          midpoint: [0, 0, 0]
        }
      });
      // Stored drawn (0, 0, 0) to (1, 10, 0), witness end 0 to end 1.
      const stored = named(21, [1, 10, 0]);
      const rebuilt = {
        topologyId: 'e31',
        hash: 31,
        curve: { type: 'LINE' },
        points: [0, 0, 0, ...to],
        reference: named(31, to)
      } as unknown as EdgeTopology;
      const body = { topology: { edges: [rebuilt], faces: [] } };
      const live = (bodyId: string) =>
        edgePickOf(bodyId as BodyId, body as never, undefined, 31, () => ({
          min: { x: 0, y: -20, z: -1 },
          max: { x: 2, y: 20, z: 1 }
        }))!;
      const context: InPlaceEditContext = {
        ...EDIT_CTX,
        edge: (bodyId) => live(bodyId)
      };
      const data: FeatureData = {
        featureKind: 'fillet',
        targetBodyId: BODY,
        edgeHashes: [21],
        edgeReferences: [stored] as never[],
        radius: 1,
        endRadius: 3,
        radiusLaw: 'scurve',
        radiusStations: [{ at: 0.625, radius: 4 }],
        edgeRuns: [true]
      };
      const armed = inPlaceEditSeed(
        feature(data, 'body_f' as BodyId),
        context
      )!;
      // The refresh after a rebuild moves the pick to the edge's new hash.
      const { edges } = refreshedEdgePicks(
        armed.seed.slots.edges,
        { [BODY]: body } as never,
        (bodyId) => live(bodyId)
      );
      expect(edges[0]?.hash).toBe(31);
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const slots = { ...EMPTY_SLOTS_FOR_EDIT, edges };
      const ctx: InPlaceContext = {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        evaluate: EDIT_CTX.evaluate
      };
      const request = spec.request(
        slots,
        armed.seed.values,
        armed.seed.options,
        ctx,
        armed.seed.values
      ) as {
        edgeHashes: number[];
        edgeRuns?: boolean[];
        edgeReferences?: EdgeTopologyReferenceV5[];
      };
      // Done stores the edge back by its stored hash, so the commit keeps
      // the stored name beside the stored run rather than writing the
      // body's current name for the new hash.
      expect(request.edgeHashes).toEqual([21]);
      expect(request.edgeRuns).toEqual([true]);
      // A request without the runs (another Radius at), or without names (an
      // unnamed edge picked beside it), has no stored name to keep: each
      // edge goes by its hash now, as the build finds it (review).
      const hashes = (
        options: Record<string, string>,
        picked: InPlaceSlots['edges']
      ) =>
        (
          spec.request(
            { ...slots, edges: picked },
            armed.seed.values,
            options,
            ctx,
            armed.seed.values
          ) as { edgeHashes: number[] }
        ).edgeHashes;
      expect(hashes({ law: 'scurve', radiusAt: 'ends' }, edges)).toEqual([31]);
      expect(
        hashes({ law: 'constant' }, [
          ...edges,
          { bodyId: BODY, hash: 45, topologyId: 'e45' }
        ])
      ).toEqual([31, 45]);
      expect(
        refreshEdgeFormReferencesForCommit(
          body as never,
          request.edgeHashes,
          request.edgeReferences
        )
      ).toEqual([stored]);
      // The build reads the drawn direction against that name: a turned
      // edge disagrees with its stored run and is refused by name.
      expect(
        filletEdgeRuns([{ ...live(BODY), reference: stored as never }])
      ).toEqual([builds]);
      expect(
        spec
          .handles(slots, armed.seed.values, ctx, armed.seed.options)
          .find((handle) => handle.valueId === 'midRadius')?.params
      ).toMatchObject({ origin: station });
    }
  );

  it('fillet: an untouched sparse per-vertex fillet writes the same radii back (review)', () => {
    const named = (hash: number, from: number[], to: number[]) => ({
      kind: 'edge',
      currentHash: hash,
      stored: true,
      witness: {
        curveType: 'LINE',
        length: 1,
        closed: false,
        endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
        midpoint: [0, 0, 0]
      }
    });
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21],
      edgeReferences: [named(21, [0, 0, 0], [10, 0, 0])] as never[],
      radius: 1,
      endRadius: 4,
      radiusLaw: 'linear',
      // Only the kernel start (witness end 0, the edge runs 0 → 1) is set.
      vertexRadii: [{ edge: 0, end: 0, radius: 3 }],
      edgeRuns: [true]
    };
    const request = untouched(feature(data, 'body_f' as BodyId)) as {
      vertexRadii?: unknown[];
    };
    // The other corner keeps End R, 4, not R, 1: still R3 → R4.
    expect(request.vertexRadii).toEqual([
      { edge: 0, end: 0, radius: 3 },
      { edge: 0, end: 1, radius: 4 }
    ]);
  });

  it.each([
    {
      label: 'a cylinder rim',
      curveType: 'CIRCLE',
      hint: 'Use Constant on this circle: Linear and Eased need straight edges.',
      ready: false,
      handles: ['radius']
    },
    {
      label: 'a straight edge',
      curveType: 'LINE',
      hint: undefined,
      ready: true,
      handles: ['radius', 'endRadius']
    }
  ])(
    'fillet: a hash-only variable fillet reopened on $label is gated by the live curve (#3171)',
    ({ curveType, hint, ready, handles }) => {
      // The body names the edge now; the fillet was stored hash-only.
      const witness =
        curveType === 'CIRCLE'
          ? {
              curveType,
              length: 1,
              closed: true,
              center: [0, 0, 0],
              axis: null
            }
          : {
              curveType,
              length: 1,
              closed: false,
              endpoints: [
                [0, 0, 0],
                [10e6, 0, 0]
              ],
              midpoint: [5e6, 0, 0]
            };
      const edge = {
        topologyId: 'e21',
        hash: 21,
        curve: { type: curveType },
        points: [0, 0, 0, 5, 0, 0, 10, 0, 0],
        reference: {
          kind: 'edge',
          currentHash: 21,
          producingFeatureId: 'feat_cyl',
          lineageName: 'cylinder.edge.top',
          witness
        }
      } as unknown as EdgeTopology;
      const body = { topology: { edges: [edge], faces: [] } };
      const live = (bodyId: string) =>
        edgePickOf(bodyId as BodyId, body as never, undefined, 21, () => null);
      const context: InPlaceEditContext = {
        ...EDIT_CTX,
        edge: (bodyId, hash) => (hash === 21 ? live(bodyId) : null)
      };
      const data: FeatureData = {
        featureKind: 'fillet',
        targetBodyId: BODY,
        edgeHashes: [21],
        radius: 1,
        endRadius: 3,
        radiusLaw: 'linear'
      };
      const node = feature(data, 'body_f' as BodyId);
      const armed = inPlaceEditSeed(node, context)!;
      // The refresh after the rebuild finds the edge where it was and keeps
      // the seed.
      const { edges, moved } = refreshedEdgePicks(
        armed.seed.slots.edges,
        { [BODY]: body } as never,
        (bodyId) => live(bodyId)
      );
      expect(moved).toBe(false);
      // Stored back hash-only, as it was stored.
      expect(edges[0]).not.toHaveProperty('reference');
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const slots = { ...EMPTY_SLOTS_FOR_EDIT, edges };
      const ctx: InPlaceContext = {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        evaluate: EDIT_CTX.evaluate
      };
      expect(armed.seed.options.law).toBe('linear');
      expect(spec.ready(slots, armed.seed.options)).toBe(ready);
      if (hint) expect(spec.hint(slots, armed.seed.options)).toBe(hint);
      else
        expect(spec.hint(slots, armed.seed.options) ?? '').not.toMatch(
          /straight/
        );
      expect(
        spec
          .handles(slots, armed.seed.values, ctx, armed.seed.options)
          .map((handle) => handle.valueId)
      ).toEqual(handles);
      // An untouched edit still writes the stored set back, hash-only.
      expect(untouched(node, {}, context)).not.toHaveProperty('edgeReferences');
    }
  );

  it('fillet: an edge that no longer resolves is left for a new pick', () => {
    const data: FeatureData = {
      featureKind: 'fillet',
      targetBodyId: BODY,
      edgeHashes: [21, 99],
      radius: 1
    };
    const armed = inPlaceEditSeed(feature(data, 'body_f' as BodyId), EDIT_CTX)!;
    expect(armed.seed.slots.edges.map((edge) => edge.hash)).toEqual([21]);
    expect(armed.seed.notice).toMatch(/no longer resolves/);
  });

  describe('a feature whose target body is not built', () => {
    const missing = {
      family: 'reference' as const,
      category: 'invalid_input',
      code: 'target_body_unavailable'
    };
    const gone: InPlaceEditContext = {
      ...EDIT_CTX,
      face: () => null,
      anyFace: () => null,
      edge: () => null,
      body: () => null,
      ownRefusal: missing
    };
    const chamfer: FeatureData = {
      featureKind: 'chamfer',
      targetBodyId: BODY,
      edgeHashes: [21, 22],
      distance: 1.5
    };

    // A revision that keeps the geometry (an Objects folder, a display-unit
    // change rebinding sketch geometry) copies the derived container but
    // carries the rebuild's warning list, and so its typed records, over.
    it('reads the typed refusal across a copy of the same rebuild', () => {
      const id = 'feature_chamfer' as FeatureId;
      const rebuilt = {
        warnings: ['Feature "Chamfer": The target body is unavailable.']
      } as unknown as ProjectDocument['derived'];
      const attribution = {
        derived: rebuilt,
        featureWarnings: [
          {
            featureId: id,
            featureName: 'Chamfer',
            kind: 'refusal' as const,
            message: 'Feature "Chamfer": The target body is unavailable.',
            kernelRefusal: missing
          }
        ]
      };
      expect(inPlaceEditOwnRefusal(id, rebuilt, attribution)).toEqual(missing);
      expect(inPlaceEditOwnRefusal(id, { ...rebuilt }, attribution)).toEqual(
        missing
      );
      // Another rebuild's records are not read as this one's.
      expect(
        inPlaceEditOwnRefusal(
          id,
          { ...rebuilt, warnings: [...rebuilt.warnings] },
          attribution
        )
      ).toBeNull();
      expect(inPlaceEditOwnRefusal(id, rebuilt, null)).toBeNull();
    });

    it('chamfer: opens with its typed refusal and no pick to make', () => {
      const armed = inPlaceEditSeed(feature(chamfer, BODY), gone)!;
      expect(armed.tool).toBe('chamfer');
      expect(armed.seed.targetMissing).toEqual(missing);
      expect(armed.seed.slots.edges).toEqual([]);
      // No "pick it again" over a body that is not there.
      expect(armed.seed.notice).toBeNull();
      // The stored size still seeds its value.
      expect(armed.seed.values.distance).toBe(1.5);
    });

    it.each<[string, FeatureData]>([
      [
        'fillet',
        {
          featureKind: 'fillet',
          targetBodyId: BODY,
          edgeHashes: [21],
          radius: 1
        }
      ],
      [
        'hole',
        {
          featureKind: 'hole',
          targetBodyId: BODY,
          faceHash: 11,
          style: 'simple',
          diameter: 4,
          depthMode: 'through',
          position: { u: 0, v: 0 }
        }
      ],
      [
        'thread',
        {
          featureKind: 'thread',
          targetBodyId: BODY,
          faceHash: 31,
          profile: 'printable',
          clearance: 0.1
        }
      ],
      [
        'shell',
        {
          featureKind: 'shell',
          targetBodyId: BODY,
          openingFaceHashes: [11],
          thickness: 1
        }
      ],
      [
        'draft',
        {
          featureKind: 'draft',
          targetBodyId: BODY,
          faceHashes: [11],
          angleDeg: 3,
          pullDirection: { x: 0, y: 0, z: 1 },
          neutralPoint: { x: 0, y: 0, z: 0 }
        }
      ]
    ])('%s: is blocked the same way', (_kind, data) => {
      const armed = inPlaceEditSeed(feature(data, BODY), gone)!;
      expect(armed.seed.targetMissing).toEqual(missing);
      expect(armed.seed.slots.faces).toEqual([]);
      expect(armed.seed.slots.edges).toEqual([]);
      expect(armed.seed.notice).toBeNull();
    });

    // The features that work on one body they do not make: the body is the
    // pick (a Mirror's, a Split's, a Scale's, a pattern's) or carries every
    // pick (a thicken's face, a gear's or a wrap's cylinder). Picking another
    // body would make the feature about that body, not restore this one.
    const zero = { x: 0, y: 0, z: 0 };
    it.each<[string, FeatureData, string]>([
      [
        'mirror',
        {
          featureKind: 'mirror',
          targetBodyId: BODY,
          plane: { origin: zero, normal: { x: 1, y: 0, z: 0 } }
        },
        // A Mirror types its own absence.
        'mirror_source_unavailable'
      ],
      [
        'split',
        {
          featureKind: 'split',
          targetBodyId: BODY,
          plane: { origin: zero, normal: { x: 1, y: 0, z: 0 } },
          secondBodyId: 'body_back' as BodyId
        },
        'target_body_unavailable'
      ],
      [
        'thicken',
        {
          featureKind: 'thicken',
          targetBodyId: BODY,
          faceHash: 11,
          thickness: 1
        },
        'target_body_unavailable'
      ],
      [
        'solid-offset',
        { featureKind: 'solid-offset', targetBodyId: BODY, distance: 1 },
        'target_body_unavailable'
      ],
      [
        'scale',
        {
          featureKind: 'transform',
          targetBodyId: BODY,
          transform: { translation: zero, rotationDeg: zero, scale: 2 }
        },
        'target_body_unavailable'
      ],
      [
        'axis-rotate',
        {
          featureKind: 'transform',
          targetBodyId: BODY,
          transform: { translation: zero, rotationDeg: zero },
          axisRotation: {
            axis: { type: 'datum-axis', datumFeatureId: 'axis_1' as FeatureId },
            angleDeg: 30
          }
        },
        'target_body_unavailable'
      ],
      [
        'linear-pattern',
        {
          featureKind: 'pattern',
          targetBodyId: BODY,
          patternKind: 'linear',
          count: 3,
          axis: 'x',
          spacing: 12,
          angleDeg: 0
        },
        'target_body_unavailable'
      ],
      [
        'circular-pattern',
        {
          featureKind: 'pattern',
          targetBodyId: BODY,
          patternKind: 'circular',
          count: 4,
          axis: 'z',
          spacing: 0,
          angleDeg: 360
        },
        'target_body_unavailable'
      ],
      [
        'gear-teeth',
        {
          featureKind: 'gear',
          gearType: 'external',
          sizing: 'module',
          pitch: 1,
          teeth: 20,
          targetBodyId: BODY,
          faceHash: 11
        },
        'target_body_unavailable'
      ],
      [
        'wrap',
        {
          featureKind: 'wrap',
          targetBodyId: BODY,
          faceReference: { currentHash: 11 } as never,
          sketchId: 'sketch_w' as SketchId,
          profiles: [{ regionFingerprint: 7 } as never],
          depth: 0.5,
          mode: 'emboss'
        },
        'target_body_unavailable'
      ]
    ])('%s: is blocked on its typed missing body', (tool, data, code) => {
      const refusal = { ...missing, code };
      const armed = inPlaceEditSeed(feature(data, 'body_out' as BodyId), {
        ...gone,
        ownRefusal: refusal
      })!;
      expect(armed.tool).toBe(tool);
      expect(armed.seed.targetMissing).toEqual(refusal);
      // No placeholder for the body, so nothing stands for it in the slot.
      expect(armed.seed.slots.bodies).toEqual([]);
      expect(armed.seed.slots.faces).toEqual([]);
      expect(armed.seed.notice).toBeNull();
      // Without the typed record the edit opens as it did.
      const live = inPlaceEditSeed(feature(data, 'body_out' as BodyId), {
        ...EDIT_CTX,
        ownRefusal: null
      })!;
      expect(live.seed.targetMissing).toBeUndefined();
      expect(
        live.seed.slots.bodies.length + live.seed.slots.faces.length
      ).toBeGreaterThan(0);
    });

    it('a feature pattern of a missing body is blocked too', () => {
      const armed = inPlaceEditSeed(
        feature(
          {
            featureKind: 'pattern',
            targetBodyId: BODY,
            patternKind: 'linear',
            count: 3,
            axis: 'x',
            spacing: 12,
            angleDeg: 0,
            sourceFeatureIds: ['feat_boss' as FeatureId]
          },
          'body_out' as BodyId
        ),
        { ...gone, featureFace: () => null }
      )!;
      expect(armed.seed.targetMissing).toEqual(missing);
      expect(armed.seed.slots.faces).toEqual([]);
    });

    it("mirror's code blocks only a feature that works on one body", () => {
      // A boolean's operand is typed `target_body_unavailable`; Mirror's
      // own code never stands for it, so the re-pick stays as it was.
      const armed = inPlaceEditSeed(
        feature(
          {
            featureKind: 'boolean',
            operation: 'union',
            targetBodyIds: [BODY, 'body_b' as BodyId]
          },
          'body_r' as BodyId
        ),
        {
          ...EDIT_CTX,
          body: (bodyId) => (bodyId === BODY ? null : EDIT_CTX.body(bodyId)),
          bodyName: () => 'Block',
          ownRefusal: { ...missing, code: 'mirror_source_unavailable' }
        }
      )!;
      expect(armed.seed.targetMissing).toBeUndefined();
      expect(armed.seed.notice).toMatch(/no longer resolves/);
    });

    // A feature suppressed together with the feature that makes its body
    // never rebuilt, so it has no typed record: the model says the body is
    // not there, under the code the adapter would give.
    describe('read from the model for a feature that is not built', () => {
      const built = (bodyId: BodyId) => bodyId !== BODY;

      it('types a missing target body, and a Mirror its own code', () => {
        expect(
          inPlaceEditUnbuiltTarget(
            {
              featureKind: 'chamfer',
              targetBodyId: BODY,
              edgeHashes: [21],
              distance: 1
            },
            built
          )
        ).toEqual(missing);
        expect(
          inPlaceEditUnbuiltTarget(
            {
              featureKind: 'mirror',
              targetBodyId: BODY,
              plane: { origin: zero, normal: { x: 1, y: 0, z: 0 } }
            },
            built
          )?.code
        ).toBe('mirror_source_unavailable');
      });

      it('types a boolean with any operand not built', () => {
        const union = (ids: BodyId[]): FeatureData => ({
          featureKind: 'boolean',
          operation: 'union',
          targetBodyIds: ids
        });
        expect(
          inPlaceEditUnbuiltTarget(union(['body_b' as BodyId, BODY]), built)
        ).toEqual(missing);
        expect(
          inPlaceEditUnbuiltTarget(
            union(['body_b' as BodyId, 'body_c' as BodyId]),
            built
          )
        ).toBeNull();
      });

      it('says nothing when the body is built, or for a feature on none', () => {
        expect(
          inPlaceEditUnbuiltTarget(
            {
              featureKind: 'chamfer',
              targetBodyId: 'body_b' as BodyId,
              edgeHashes: [21],
              distance: 1
            },
            built
          )
        ).toBeNull();
        // A standalone gear makes its own body.
        expect(
          inPlaceEditUnbuiltTarget(
            {
              featureKind: 'gear',
              gearType: 'external',
              sizing: 'module',
              pitch: 1,
              teeth: 20
            },
            () => false
          )
        ).toBeNull();
      });

      it('blocks a chamfer seeded from it, as from the adapter', () => {
        const chamferData: FeatureData = {
          featureKind: 'chamfer',
          targetBodyId: BODY,
          edgeHashes: [21],
          distance: 1
        };
        const armed = inPlaceEditSeed(feature(chamferData, BODY), {
          ...gone,
          ownRefusal: inPlaceEditUnbuiltTarget(chamferData, built)
        })!;
        expect(armed.seed.targetMissing).toEqual(missing);
        expect(armed.seed.notice).toBeNull();
      });
    });

    describe('boolean: an operand that is not built', () => {
      const data: FeatureData = {
        featureKind: 'boolean',
        operation: 'subtract',
        targetBodyIds: [BODY, 'body_b' as BodyId, 'body_c' as BodyId]
      };
      const names: Record<string, string> = {
        [BODY]: 'Block',
        body_b: 'Peg',
        body_c: 'Rod'
      };

      it('keeps the re-pick, naming the body that is missing', () => {
        const armed = inPlaceEditSeed(feature(data, 'body_r' as BodyId), {
          ...EDIT_CTX,
          body: (bodyId) =>
            bodyId === 'body_b' ? null : EDIT_CTX.body(bodyId),
          bodyName: (bodyId) => names[bodyId] ?? null,
          ownRefusal: missing
        })!;
        // The list still takes bodies: nothing is blocked.
        expect(armed.seed.targetMissing).toBeUndefined();
        expect(armed.tool).toBe('subtract');
        expect(armed.seed.notice).toBe(
          "Stored: Peg isn't built at this point in the history · restore its feature in History, or pick its bodies again, in order."
        );
        // So a reseed that finds them later names them too.
        expect(armed.seed.missingOperands).toEqual(['body_b']);
      });

      it('names every missing operand, in stored order', () => {
        const armed = inPlaceEditSeed(feature(data, 'body_r' as BodyId), {
          ...EDIT_CTX,
          body: (bodyId) =>
            bodyId === 'body_b' ? EDIT_CTX.body(bodyId) : null,
          bodyName: (bodyId) => names[bodyId] ?? null,
          ownRefusal: missing
        })!;
        expect(armed.seed.notice).toBe(
          "Stored: Block and Rod aren't built at this point in the history · restore their features in History, or pick its bodies again, in order."
        );
      });

      it('a missing last operand is replaced alone', () => {
        const armed = inPlaceEditSeed(feature(data, 'body_r' as BodyId), {
          ...EDIT_CTX,
          body: (bodyId) =>
            bodyId === 'body_c' ? null : EDIT_CTX.body(bodyId),
          bodyName: (bodyId) => names[bodyId] ?? null,
          ownRefusal: missing
        })!;
        // The bodies before it stay picked.
        expect(armed.seed.slots.bodies.map((body) => body.bodyId)).toEqual([
          BODY,
          'body_b'
        ]);
        expect(armed.seed.notice).toBe(
          "Stored: Rod isn't built at this point in the history · restore its feature in History, or pick another body in its place."
        );
      });

      it('with no typed record, asks for the bodies as before', () => {
        const armed = inPlaceEditSeed(feature(data, 'body_r' as BodyId), {
          ...EDIT_CTX,
          body: (bodyId) =>
            bodyId === 'body_b' ? null : EDIT_CTX.body(bodyId),
          bodyName: (bodyId) => names[bodyId] ?? null,
          ownRefusal: null
        })!;
        expect(armed.seed.notice).toMatch(
          /saved body no longer resolves · pick its bodies again, in order/
        );
        expect(armed.seed.missingOperands).toBeUndefined();
      });
    });

    it('chamfer: another refusal code edits as before', () => {
      const armed = inPlaceEditSeed(feature(chamfer, BODY), {
        ...EDIT_CTX,
        ownRefusal: { ...missing, code: 'blend_failed' }
      })!;
      expect(armed.seed.targetMissing).toBeUndefined();
      expect(armed.seed.slots.edges.map((edge) => edge.hash)).toEqual([21, 22]);
    });

    it('chamfer: with no typed refusal a lost edge still asks for a pick', () => {
      const armed = inPlaceEditSeed(feature(chamfer, BODY), {
        ...gone,
        ownRefusal: null
      })!;
      expect(armed.seed.targetMissing).toBeUndefined();
      expect(armed.seed.notice).toMatch(/no longer resolves/);
    });
  });

  it('chamfer: a stored second distance is its shape', () => {
    const data: FeatureData = {
      featureKind: 'chamfer',
      targetBodyId: BODY,
      edgeHashes: [21],
      distance: 1,
      distance2: 'd2'
    };
    expect(untouched(feature(data, 'body_c' as BodyId))).toMatchObject({
      kind: 'chamfer',
      size: 1,
      distance2: 'd2'
    });
  });

  it('sweep edits keep the stored construction unless explicitly upgrading to exact', () => {
    const profile = {
      sketchId: SKETCH,
      profile: { all: true as const, sourceEntityIds: ['a'] }
    };
    const path = { sketchId: SKETCH, entityIds: ['p1'] as never[] };
    const guide = { sketchId: SKETCH, entityIds: ['rail1'] as never[] };
    const sampled = feature({
      featureKind: 'sweep',
      profile,
      path,
      guide,
      mode: 'standard'
    });
    const request = { tool: 'sweep', profile, path, mode: 'standard' } as const;

    const keepingSampled = inPlaceFeatureUpdate(sampled, request);
    expect(keepingSampled?.clearData).toEqual(['guide']);
    expect(keepingSampled?.data).not.toHaveProperty('construction');

    const keepingRail = inPlaceFeatureUpdate(sampled, { ...request, guide });
    expect(keepingRail).not.toHaveProperty('clearData');
    expect(keepingRail?.data).toHaveProperty('guide', guide);

    const exact = inPlaceFeatureUpdate(sampled, {
      ...request,
      construction: 'in-place'
    });
    expect(exact?.clearData).toEqual(['guide']);
    expect(exact?.data).toHaveProperty('construction', 'in-place');
  });

  it('loft: a picked guide line goes out as the loft guide, and an edit clears a removed one (M04, v133)', () => {
    const spec = IN_PLACE_TOOL_SPECS.loft;
    const pick = (fingerprint: number) => ({
      sketchId: SKETCH,
      reference: { all: true, sourceEntityIds: [`s${fingerprint}`] },
      regionFingerprint: fingerprint
    });
    const slots = {
      profiles: [pick(1), pick(2)],
      path: [{ sketchId: SKETCH, entityId: 'g1' }],
      guide: []
    } as unknown as InPlaceSlots;
    const request = spec.request(slots, {}, { shape: 'ruled' }, {} as never);
    expect(request).toMatchObject({
      tool: 'loft',
      mode: 'ruled',
      guides: [{ sketchId: SKETCH, entityIds: ['g1'] }]
    });
    const sections = [
      {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['s1'] }
      },
      {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['s2'] }
      }
    ];
    const saved = feature({
      featureKind: 'loft',
      sections,
      mode: 'ruled',
      guides: [{ sketchId: SKETCH, entityIds: ['g1'] as never[] }]
    });
    const cleared = inPlaceFeatureUpdate(saved, {
      tool: 'loft',
      sections,
      mode: 'ruled'
    });
    expect(cleared?.clearData).toEqual(['endPoint', 'guides']);
  });

  it('loft: stored connections stay with unchanged sections and clear when the sections are reordered (M04, v133)', () => {
    const sections = [
      {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['s1'] }
      },
      {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['s2'] }
      }
    ];
    const saved = feature({
      featureKind: 'loft',
      sections,
      mode: 'ruled',
      connections: [
        { kind: 'line-end', entityId: 's1', end: 'start' },
        { kind: 'line-end', entityId: 's2', end: 'start' }
      ] as never
    });
    const kept = inPlaceFeatureUpdate(saved, {
      tool: 'loft',
      sections,
      mode: 'ruled'
    });
    expect(kept?.clearData).toEqual(['endPoint']);
    const reordered = inPlaceFeatureUpdate(saved, {
      tool: 'loft',
      sections: [sections[1]!, sections[0]!],
      mode: 'ruled'
    });
    expect(reordered?.clearData).toEqual(['endPoint', 'connections']);
  });

  it('sweep: an exact edit reopens its twist and end scale, and clears them when set back to none (M04, v132)', () => {
    const profile = {
      sketchId: SKETCH,
      profile: { all: true as const, sourceEntityIds: ['a'] }
    };
    const path = { sketchId: SKETCH, entityIds: ['p1'] as never[] };
    const twisted = feature({
      featureKind: 'sweep',
      profile,
      path,
      mode: 'standard',
      construction: 'in-place',
      twistDeg: 'tw',
      endScale: 0.5
    });
    const opened = inPlaceEditSeed(twisted, EDIT_CTX)!;
    expect(opened.seed.raws.twist).toBe('tw');
    expect(opened.seed.values.endScale).toBe(0.5);
    expect(opened.seed.touched).toEqual(
      expect.arrayContaining(['twist', 'endScale'])
    );
    const request = {
      tool: 'sweep',
      profile,
      path,
      mode: 'standard',
      construction: 'in-place'
    } as const;
    const kept = inPlaceFeatureUpdate(twisted, {
      ...request,
      twistDeg: 'tw',
      endScale: 0.5
    });
    expect(kept?.data).toMatchObject({ twistDeg: 'tw', endScale: 0.5 });
    expect(kept?.clearData).toEqual(['guide']);
    const cleared = inPlaceFeatureUpdate(twisted, request);
    expect(cleared?.clearData).toEqual(['guide', 'twistDeg', 'endScale']);
  });

  it('sweep: a sampled edit chains its path from the profile, and a switch to Exact clears that (#2841)', () => {
    const profile = {
      sketchId: SKETCH,
      profile: { all: true as const, sourceEntityIds: ['a'] }
    };
    const path = { sketchId: SKETCH, entityIds: ['p2', 'p1'] as never[] };
    // Saved before the fix: no path order, so it replays as stored.
    const legacy = feature({
      featureKind: 'sweep',
      profile,
      path,
      mode: 'standard'
    });
    const spec = IN_PLACE_TOOL_SPECS.sweep;
    const slots = {
      profiles: [
        {
          sketchId: SKETCH,
          reference: { all: true, sourceEntityIds: ['a'] },
          regionFingerprint: 7
        }
      ],
      path: [
        { sketchId: SKETCH, entityId: 'p2' },
        { sketchId: SKETCH, entityId: 'p1' }
      ],
      guide: []
    } as unknown as InPlaceSlots;
    const sampled = spec.request(
      slots,
      {},
      { build: 'sampled', mode: 'standard' },
      {} as never
    );
    if (sampled?.tool !== 'sweep') throw new Error('Expected a sweep.');
    const edited = inPlaceFeatureUpdate(legacy, sampled);
    expect(edited?.data).toMatchObject({ pathOrder: 'chained' });
    expect(edited?.data).not.toHaveProperty('construction');
    const chained = feature({
      featureKind: 'sweep',
      profile,
      path,
      mode: 'standard',
      pathOrder: 'chained'
    });
    const exact = spec.request(slots, {}, { build: 'exact' }, {} as never);
    if (exact?.tool !== 'sweep') throw new Error('Expected a sweep.');
    const switched = inPlaceFeatureUpdate(chained, exact);
    expect(switched?.data).not.toHaveProperty('pathOrder');
    expect(switched?.clearData).toEqual(expect.arrayContaining(['pathOrder']));
  });

  it('sweep: the card writes a twist and end scale only when they are not none, on Exact only', () => {
    const spec = IN_PLACE_TOOL_SPECS.sweep;
    const slots = {
      profiles: [
        {
          sketchId: SKETCH,
          reference: { all: true, sourceEntityIds: ['a'] },
          regionFingerprint: 7
        }
      ],
      path: [{ sketchId: SKETCH, entityId: 'p1' }],
      guide: []
    } as unknown as InPlaceSlots;
    const ctx = {} as never;
    const exact = { build: 'exact' };
    expect(
      spec.request(slots, { twist: 0, endScale: 1 }, exact, ctx)
    ).not.toHaveProperty('twistDeg');
    expect(
      spec.request(slots, { twist: 0, endScale: 1 }, exact, ctx)
    ).not.toHaveProperty('endScale');
    expect(
      spec.request(slots, { twist: 'tw', endScale: 2 }, exact, ctx)
    ).toMatchObject({ twistDeg: 'tw', endScale: 2, construction: 'in-place' });
    const sampled = spec.request(
      slots,
      { twist: 30, endScale: 2 },
      { build: 'sampled', mode: 'standard' },
      ctx
    );
    expect(sampled).not.toHaveProperty('twistDeg');
    expect(sampled).not.toHaveProperty('endScale');
  });

  it('sweep: an exact sweep with a rail writes the rail, and a typed twist or scale beside it goes out to be refused (M04)', () => {
    const spec = IN_PLACE_TOOL_SPECS.sweep;
    const slots = {
      profiles: [
        {
          sketchId: SKETCH,
          reference: { all: true, sourceEntityIds: ['a'] },
          regionFingerprint: 7
        }
      ],
      path: [{ sketchId: SKETCH, entityId: 'p1' }],
      guide: [{ sketchId: SKETCH, entityId: 'rail1' }]
    } as unknown as InPlaceSlots;
    const request = spec.request(
      slots,
      { twist: 30, endScale: 2 },
      { build: 'exact' },
      {} as never
    );
    // The card never drops what was typed: validation refuses the pair.
    expect(request).toMatchObject({
      construction: 'in-place',
      guide: { sketchId: SKETCH, entityIds: ['rail1'] },
      twistDeg: 30,
      endScale: 2
    });
    const plain = spec.request(
      slots,
      { twist: 0, endScale: 1 },
      { build: 'exact' },
      {} as never
    );
    expect(plain).toMatchObject({
      guide: { sketchId: SKETCH, entityIds: ['rail1'] }
    });
    expect(plain).not.toHaveProperty('twistDeg');
    expect(plain).not.toHaveProperty('endScale');
    // Parallel beside a rail also goes out, so it is refused, not dropped.
    const parallel = spec.request(
      slots,
      { twist: 0, endScale: 1 },
      { build: 'exact', orientation: 'parallel' },
      {} as never
    );
    expect(parallel).toMatchObject({
      guide: { sketchId: SKETCH, entityIds: ['rail1'] },
      orientation: 'parallel'
    });
  });

  it('sweep: a round corner goes out beside a rail, to be refused rather than dropped, and Parallel hides it (M04, v135)', () => {
    const spec = IN_PLACE_TOOL_SPECS.sweep;
    const profile = {
      sketchId: SKETCH,
      reference: { all: true, sourceEntityIds: ['a'] },
      regionFingerprint: 7
    };
    const path = [{ sketchId: SKETCH, entityId: 'p1' }];
    const plain = { profiles: [profile], path, guide: [] };
    const railed = {
      ...plain,
      guide: [{ sketchId: SKETCH, entityId: 'rail1' }]
    };
    const round = (slots: unknown, orientation?: string) =>
      spec.request(
        slots as InPlaceSlots,
        { twist: 0, endScale: 1, cornerRadius: 3 },
        {
          build: 'exact',
          corner: 'round',
          ...(orientation ? { orientation } : {})
        },
        {} as never
      );
    expect(round(plain)).toMatchObject({ cornerRadius: 3 });
    // Parallel hides the Corners row, so its stale choice is not sent.
    const parallel = round(plain, 'parallel');
    expect(parallel).toMatchObject({ orientation: 'parallel' });
    expect(parallel).not.toHaveProperty('cornerRadius');
    expect(round(railed)).toMatchObject({
      guide: { sketchId: SKETCH, entityIds: ['rail1'] },
      cornerRadius: 3
    });
    // Beside a rail, Parallel still hides the Corners row: the stale round
    // choice is not sent, so validation names the rail, not the corner.
    const railParallel = round(railed, 'parallel');
    expect(railParallel).toMatchObject({ orientation: 'parallel' });
    expect(railParallel).not.toHaveProperty('cornerRadius');
    // Parallel hides the corner radius field too, so an unused value there
    // cannot hold Done back.
    const radius = spec.values.find((value) => value.id === 'cornerRadius')!;
    const state = (options: Record<string, string>) => ({
      options: { build: 'exact', corner: 'round', ...options },
      numbers: {}
    });
    expect(radius.when!(state({}))).toBe(true);
    expect(radius.when!(state({ orientation: 'parallel' }))).toBe(false);
    // A position chosen beside a rail goes out too, to be refused by name.
    expect(
      spec.request(
        railed as unknown as InPlaceSlots,
        { twist: 0, endScale: 1 },
        { build: 'exact', position: 'intersection' },
        {} as never
      )
    ).toMatchObject({ profilePosition: 'intersection' });
    // Parallel hides the Profile at row too, so its stale choice stays home.
    expect(
      spec.request(
        railed as unknown as InPlaceSlots,
        { twist: 0, endScale: 1 },
        { build: 'exact', orientation: 'parallel', position: 'intersection' },
        {} as never
      )
    ).not.toHaveProperty('profilePosition');
  });

  it('sweep: the card writes orientation, round corners and profile position on Exact, and an edit reopens and clears them (M04)', () => {
    const spec = IN_PLACE_TOOL_SPECS.sweep;
    const slots = {
      profiles: [
        {
          sketchId: SKETCH,
          reference: { all: true, sourceEntityIds: ['a'] },
          regionFingerprint: 7
        }
      ],
      path: [{ sketchId: SKETCH, entityId: 'p1' }],
      guide: []
    } as unknown as InPlaceSlots;
    const ctx = {} as never;
    expect(
      spec.request(slots, {}, { build: 'exact', orientation: 'parallel' }, ctx)
    ).toMatchObject({ orientation: 'parallel' });
    const rounded = spec.request(
      slots,
      { cornerRadius: 3 },
      { build: 'exact', corner: 'round', position: 'closest-point' },
      ctx
    );
    expect(rounded).toMatchObject({
      cornerRadius: 3,
      profilePosition: 'closest-point'
    });
    expect(rounded).not.toHaveProperty('orientation');
    // Parallel takes neither a round corner nor a position.
    const parallel = spec.request(
      slots,
      { cornerRadius: 3 },
      {
        build: 'exact',
        orientation: 'parallel',
        corner: 'round',
        position: 'auto'
      },
      ctx
    );
    expect(parallel).not.toHaveProperty('cornerRadius');
    expect(parallel).not.toHaveProperty('profilePosition');

    const profile = {
      sketchId: SKETCH,
      profile: { all: true as const, sourceEntityIds: ['a'] }
    };
    const path = { sketchId: SKETCH, entityIds: ['p1'] as never[] };
    const saved = feature({
      featureKind: 'sweep',
      profile,
      path,
      mode: 'standard',
      construction: 'in-place',
      cornerRadius: 'r',
      profilePosition: 'auto'
    });
    const opened = inPlaceEditSeed(saved, EDIT_CTX)!;
    expect(opened.seed.options).toMatchObject({
      corner: 'round',
      position: 'auto',
      orientation: 'normal'
    });
    expect(opened.seed.raws.cornerRadius).toBe('r');
    const cleared = inPlaceFeatureUpdate(saved, {
      tool: 'sweep',
      profile,
      path,
      mode: 'standard',
      construction: 'in-place'
    });
    expect(cleared?.clearData).toEqual([
      'guide',
      'cornerRadius',
      'profilePosition'
    ]);
  });

  it('sweep: a path curve the sketch no longer has is left out, and said', () => {
    const sweep = (entityIds: string[]): FeatureData => ({
      featureKind: 'sweep',
      profile: {
        sketchId: SKETCH,
        profile: { all: true, sourceEntityIds: ['a'] }
      },
      path: { sketchId: SKETCH, entityIds: entityIds as never[] },
      mode: 'standard'
    });
    // A lost last curve: the rest stays, and a new pick takes its place.
    const end = inPlaceEditSeed(
      feature(sweep(['p1', 'p2', 'gone'])),
      EDIT_CTX
    )!;
    expect(end.seed.slots.path.map((curve) => curve.entityId)).toEqual([
      'p1',
      'p2'
    ]);
    expect(end.seed.notice).toMatch(
      /saved path no longer resolves · pick it again/
    );
    // A lost middle one: a new pick would land last, so the whole path is
    // picked again, in order.
    const middle = inPlaceEditSeed(
      feature(sweep(['p1', 'gone', 'p2'])),
      EDIT_CTX
    )!;
    expect(middle.seed.slots.path).toEqual([]);
    expect(middle.seed.notice).toMatch(/pick its path again, in order/);
  });

  it('loft and subtract: a lost first entry clears the ordered list', () => {
    const loft = inPlaceEditSeed(
      feature({
        featureKind: 'loft',
        mode: 'ruled',
        sections: [
          {
            sketchId: 'gone' as SketchId,
            profile: { all: true, sourceEntityIds: ['a'] }
          },
          { sketchId: SKETCH, profile: { all: true, sourceEntityIds: ['a'] } }
        ]
      }),
      {
        ...EDIT_CTX,
        profile: (sketchId, reference) =>
          sketchId === 'gone' ? null : EDIT_CTX.profile(sketchId, reference)
      }
    )!;
    expect(loft.seed.slots.profiles).toEqual([]);
    expect(loft.seed.notice).toMatch(/pick its sections again, in order/);
    const subtract = inPlaceEditSeed(
      feature(
        {
          featureKind: 'boolean',
          operation: 'subtract',
          targetBodyIds: ['body_gone' as BodyId, BODY]
        },
        'body_r' as BodyId
      ),
      {
        ...EDIT_CTX,
        body: (bodyId) =>
          bodyId === 'body_gone' ? null : EDIT_CTX.body(bodyId)
      }
    )!;
    expect(subtract.seed.slots.bodies).toEqual([]);
    expect(subtract.seed.notice).toMatch(/pick its bodies again, in order/);
  });

  it('boolean: an input with no body left is left out to pick again', () => {
    const data: FeatureData = {
      featureKind: 'boolean',
      operation: 'union',
      targetBodyIds: [BODY, 'body_gone' as BodyId]
    };
    const armed = inPlaceEditSeed(feature(data, 'body_r' as BodyId), {
      ...EDIT_CTX,
      body: (bodyId) =>
        bodyId === 'body_gone'
          ? null
          : {
              bodyId,
              min: { x: 0, y: 0, z: 0 },
              max: { x: 1, y: 1, z: 1 }
            }
    })!;
    expect(armed.seed.slots.bodies.map((body) => body.bodyId)).toEqual([BODY]);
    expect(armed.seed.notice).toMatch(/saved body no longer resolves/);
  });

  it('finds a stored face by its lineage reference, as the rebuild does', () => {
    const reference = {
      kind: 'face',
      producingFeatureId: 'feat_box',
      lineageName: 'top',
      currentHash: 99
    } as unknown as FaceTopologyReferenceV5;
    const asked: unknown[] = [];
    const ctx: InPlaceEditContext = {
      ...EDIT_CTX,
      // An upstream edit changed the hash; the lineage still names the face.
      face: (bodyId, hash, ref) => {
        asked.push([hash, ref]);
        return ref === reference ? { ...TOP, bodyId } : null;
      }
    };
    const data: FeatureData = {
      featureKind: 'shell',
      targetBodyId: BODY,
      openingFaceHashes: [99],
      openingFaceReferences: [reference],
      thickness: 1
    };
    const armed = inPlaceEditSeed(feature(data), ctx)!;
    expect(asked).toEqual([[99, reference]]);
    expect(armed.seed.slots.faces).toHaveLength(1);
    expect(armed.seed.notice).toBeNull();
  });

  it('pairs each saved face with the reference saved at its hash, as replay does (#3245)', () => {
    // A set naming one face of two: the reference goes with its own hash,
    // wherever it stands, and the unnamed face is looked up by its hash.
    const reference = {
      kind: 'face',
      producingFeatureId: 'feat_box',
      lineageName: 'top',
      currentHash: 99
    } as unknown as FaceTopologyReferenceV5;
    const asked: unknown[] = [];
    const ctx: InPlaceEditContext = {
      ...EDIT_CTX,
      face: (bodyId, hash, ref) => {
        asked.push([hash, ref]);
        return { ...TOP, bodyId, hash };
      }
    };
    for (const data of [
      {
        featureKind: 'shell',
        targetBodyId: BODY,
        openingFaceHashes: [7, 99],
        openingFaceReferences: [reference],
        thickness: 1
      },
      {
        featureKind: 'draft',
        targetBodyId: BODY,
        faceHashes: [7, 99],
        faceReferences: [reference],
        pullDirection: { x: 0, y: 0, z: 1 },
        neutralPoint: { x: 0, y: 0, z: 0 },
        angleDeg: 3
      }
    ] satisfies FeatureData[]) {
      asked.length = 0;
      const armed = inPlaceEditSeed(feature(data), ctx)!;
      expect(asked).toEqual([
        [7, undefined],
        [99, reference]
      ]);
      expect(armed.seed.slots.faces).toHaveLength(2);
    }
    // Two references at one hash: replay keeps the last, and so does the
    // seed.
    const other = { ...reference, lineageName: 'bottom' };
    asked.length = 0;
    inPlaceEditSeed(
      feature({
        featureKind: 'draft',
        targetBodyId: BODY,
        faceHashes: [99],
        faceReferences: [reference, other],
        pullDirection: { x: 0, y: 0, z: 1 },
        neutralPoint: { x: 0, y: 0, z: 0 },
        angleDeg: 3
      }),
      ctx
    );
    expect(asked).toEqual([[99, other]]);
  });

  it('names what no longer resolves, and leaves that slot to pick again', () => {
    const data: FeatureData = {
      featureKind: 'shell',
      targetBodyId: BODY,
      openingFaceHashes: [99],
      thickness: 'wall'
    };
    const armed = inPlaceEditSeed(feature(data), EDIT_CTX)!;
    expect(armed.seed.slots.faces).toEqual([]);
    expect(armed.seed.notice).toMatch(/saved face no longer resolves/);
    expect(armed.seed.raws.thickness).toBe('wall');
    expect(armed.seed.values.thickness).toBe(2.5);
    expect(armed.seed.touched).toEqual(['thickness']);
  });
});

describe('a saved conical Wrap reopens with Depth, Turn and Along (#2195)', () => {
  // A 30 mm frustum on Z, R12 at the bottom and R6 at the top: its apex at
  // Z60, its half-angle (radial plane to generator) atan(60 / 12).
  const apex = { x: 0, y: 0, z: 60 };
  const halfAngle = Math.atan(5);
  const wall = (center: FacePick['center']): FacePick => ({
    bodyId: BODY,
    hash: 11,
    topologyId: 'f11',
    surfaceType: 'cone',
    reference: { currentHash: 11 } as never,
    // A stored face resolves with no click, and a curved face publishes no
    // centroid: only its vertex mean, off the surface.
    ...(center ? { center } : {}),
    cone: { apex, axis: { x: 0, y: 0, z: 1 }, halfAngle }
  });
  const saved = feature({
    featureKind: 'wrap',
    targetBodyId: BODY,
    faceReference: { currentHash: 11 } as never,
    sketchId: 'sketch_w' as SketchId,
    profiles: [7, 8, 9].map((regionFingerprint) => ({
      regionFingerprint
    })) as never,
    depth: 1.2,
    rotationDeg: 30,
    axialOffset: 1.5,
    mode: 'emboss'
  });
  const spec = IN_PLACE_TOOL_SPECS.wrap;
  const reopen = (center: FacePick['center']) => {
    const armed = inPlaceEditSeed(saved, {
      ...EDIT_CTX,
      face: (bodyId, hash) => (hash === 11 ? { ...wall(center), bodyId } : null)
    })!;
    const slots: InPlaceSlots = {
      profiles: armed.seed.slots.profiles,
      axis: null,
      path: [],
      guide: [],
      faces: armed.seed.slots.faces,
      bodies: [],
      plane: null,
      edges: [],
      refs: [],
      image: null
    };
    const ctx: InPlaceContext = {
      sketchViews: [],
      datumAxes: undefined,
      datumLabel: () => 'Axis',
      saved: saved.data
    };
    return {
      armed,
      handles: spec.handles(slots, armed.seed.values, ctx, armed.seed.options),
      slots,
      ctx
    };
  };
  const onCone = (point: { x: number; y: number; z: number }) =>
    Math.hypot(point.x, point.y) - (apex.z - point.z) / Math.tan(halfAngle);

  it('restores its values and stands its handles on the cone', () => {
    for (const center of [
      { x: 0.4, y: 3, z: 14 },
      // A vertex mean on the axis still finds a side of the cone.
      { x: 0, y: 0, z: 15 }
    ]) {
      const { armed, handles } = reopen(center);
      expect(armed.tool).toBe('wrap');
      expect(armed.seed.values).toMatchObject({
        depth: 1.2,
        rotation: 30,
        offset: 1.5
      });
      expect(handles.map((handle) => handle.valueId)).toEqual([
        'depth',
        'rotation',
        'offset'
      ]);
      for (const handle of handles) {
        for (const entry of Object.values(handle.params) as unknown[]) {
          const numbers =
            typeof entry === 'object' && entry !== null
              ? Object.values(entry as Record<string, unknown>)
              : [entry];
          for (const component of numbers)
            expect(Number.isFinite(component)).toBe(true);
        }
      }
      const depth = handles[0]!.params as {
        origin: { x: number; y: number; z: number };
        direction: { x: number; y: number; z: number };
      };
      expect(onCone(depth.origin)).toBeCloseTo(0, 9);
      // Emboss stands out of the wall: away from the axis, and up as the
      // cone narrows.
      expect(
        depth.direction.x * depth.origin.x + depth.direction.y * depth.origin.y
      ).toBeGreaterThan(0);
      expect(depth.direction.z).toBeGreaterThan(0);
    }
  });

  it('offers each value in Options, with or without its handle', () => {
    const { armed, handles } = reopen({ x: 0.4, y: 3, z: 14 });
    const state = inPlacePanelState(
      spec,
      armed.seed.options,
      armed.seed.values
    );
    const rows = (handled: ReadonlySet<string>) =>
      inPlacePanelSections(spec, state, handled).flatMap((section) =>
        section.rows.flatMap((row) =>
          row.kind === 'value' ? [row.id] : row.kind === 'option' ? [] : row.ids
        )
      );
    expect(rows(new Set(handles.map((handle) => handle.valueId)))).toEqual([
      'depth',
      'rotation',
      'offset'
    ]);
    // Keyboard entry never waits on a handle.
    expect(rows(new Set())).toEqual(['depth', 'rotation', 'offset']);
  });

  it('writes back each changed value', () => {
    const live: InPlaceEditContext = {
      ...EDIT_CTX,
      face: (bodyId, hash) =>
        hash === 11 ? { ...wall({ x: 0.4, y: 3, z: 14 }), bodyId } : null
    };
    expect(untouched(saved, {}, live)).toMatchObject({
      tool: 'wrap',
      depth: 1.2,
      rotationDeg: 30,
      axialOffset: 1.5,
      mode: 'emboss'
    });
    expect(
      untouched(saved, { depth: 2, rotation: 45, offset: -1 }, live)
    ).toMatchObject({
      depth: 2,
      rotationDeg: 45,
      axialOffset: -1
    });
  });
});

describe('inPlaceEditMovedBodies', () => {
  it('names the copies a later move made of the edited body, and what is built on them', () => {
    let document = createProjectDocument('Moved', toUserId('user_test'));
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    });
    document = addPrimitiveFeature(document, {
      name: 'Post',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 40 }
    });
    const [block, post] = listFeaturesInOrder(document).flatMap((feature) =>
      feature.bodyId ? [feature.bodyId] : []
    );
    const drilled = holeBody(document, {
      name: 'Hole',
      targetBodyId: block!,
      faceHash: 1,
      style: 'simple',
      diameter: 4,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
    document = drilled.document;
    const hole = listFeaturesInOrder(document).at(-1)!.featureId;
    const copy = transformBody(document, {
      name: 'Copy',
      targetBodyId: drilled.bodyId,
      translation: { x: 60, y: 0, z: 0 },
      copy: true
    });
    document = copy.document;
    const joined = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [copy.bodyId, post!]
    });
    document = joined.document;
    const moved = inPlaceEditMovedBodies(document, hole);
    expect(moved.has(copy.bodyId)).toBe(true);
    expect(moved.has(joined.bodyId)).toBe(true);
    // The drilled body itself stands where the hole was made.
    expect(moved.has(drilled.bodyId)).toBe(false);
    // A suppressed copy moved nothing, nor did what is built on it.
    const copyNode = Object.values(document.nodes).find(
      (node) => node.kind === 'feature' && node.name === 'Copy'
    )!;
    const suppressed: ProjectDocument = {
      ...document,
      nodes: {
        ...document.nodes,
        [copyNode.id]: {
          ...copyNode,
          metadata: {
            ...copyNode.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    };
    expect(inPlaceEditMovedBodies(suppressed, hole).has(copy.bodyId)).toBe(
      false
    );
    // Nor did a copy written to change nothing.
    const still = transformBody(drilled.document, {
      name: 'Still copy',
      targetBodyId: drilled.bodyId,
      translation: { x: 0, y: 0, z: 0 },
      copy: true
    });
    expect(inPlaceEditMovedBodies(still.document, hole).has(still.bodyId)).toBe(
      false
    );
    // An Align to a coordinate system moves the body by its datums even
    // with zero offsets (review of #3115: the edge remap took it as still).
    const stillNode = Object.values(still.document.nodes).find(
      (node) => node.kind === 'feature' && node.name === 'Still copy'
    )!;
    const aligned = {
      ...still.document,
      nodes: {
        ...still.document.nodes,
        [stillNode.id]: {
          ...stillNode,
          data: {
            ...(stillNode as { data: FeatureData }).data,
            csysAlign: {
              to: {
                type: 'datum-csys',
                datumFeatureId: 'feat_frame' as FeatureId
              }
            }
          }
        }
      }
    } as ProjectDocument;
    expect(inPlaceEditMovedBodies(aligned, hole).has(still.bodyId)).toBe(true);
  });
});

describe('inPlaceEditSourceSketchIds', () => {
  it("names a sweep's profile, path and guide sketches from what it stores", () => {
    const path = 'sketch_path' as SketchId;
    const guide = 'sketch_guide' as SketchId;
    expect(
      inPlaceEditSourceSketchIds({
        featureKind: 'sweep',
        profile: { sketchId: SKETCH },
        path: { sketchId: path, entityIds: ['gone'] },
        guide: { sketchId: guide, entityIds: ['gone'] }
      } as unknown as FeatureData)
    ).toEqual([SKETCH, path, guide]);
    expect(
      inPlaceEditSourceSketchIds({
        featureKind: 'shell'
      } as unknown as FeatureData)
    ).toEqual([]);
    // M01: so does a hole drilled at them.
    expect(
      inPlaceEditSourceSketchIds({
        featureKind: 'hole',
        points: { sketchId: SKETCH, pointIds: ['a'] }
      } as unknown as FeatureData)
    ).toEqual([SKETCH]);
    // M02: a pattern along a path shows its sketch too.
    expect(
      inPlaceEditSourceSketchIds({
        featureKind: 'pattern',
        patternKind: 'path',
        path: { sketchId: SKETCH, entityIds: ['a'] }
      } as unknown as FeatureData)
    ).toEqual([SKETCH]);
    // M02: a pattern on sketch points shows its sketch, hidden or not.
    expect(
      inPlaceEditSourceSketchIds({
        featureKind: 'pattern',
        patternKind: 'points',
        points: {
          sketchId: SKETCH,
          pointIds: ['a', 'b'],
          referencePointId: 'a'
        }
      } as unknown as FeatureData)
    ).toEqual([SKETCH]);
  });
});

describe('inPlaceEditLineage', () => {
  it("tells the result's own reshapes from bodies another one joined", () => {
    let document = createProjectDocument('Lineage', toUserId('user_test'));
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    });
    document = addPrimitiveFeature(document, {
      name: 'Post',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 40 }
    });
    const [block, post] = listFeaturesInOrder(document).flatMap((feature) =>
      feature.bodyId ? [feature.bodyId] : []
    );
    const drilled = holeBody(document, {
      name: 'Hole',
      targetBodyId: block!,
      faceHash: 1,
      style: 'simple',
      diameter: 4,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
    document = drilled.document;
    const hole = listFeaturesInOrder(document).at(-1)!.featureId;
    const moved = transformBody(document, {
      name: 'Nudge',
      targetBodyId: drilled.bodyId,
      translation: { x: 1, y: 0, z: 0 }
    });
    document = moved.document;
    const joined = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [drilled.bodyId, post!]
    });
    document = joined.document;
    const lineage = inPlaceEditLineage(document, hole, []);
    // The hole's own result, moved in place, is still only its body.
    expect(lineage.pure.has(drilled.bodyId)).toBe(true);
    // The union carries the post's faces too.
    expect(lineage.mixed.has(joined.bodyId)).toBe(true);
    expect(lineage.pure.has(joined.bodyId)).toBe(false);
    // The post itself was never the hole's.
    expect(lineage.pure.has(post!)).toBe(false);
    expect(lineage.mixed.has(post!)).toBe(false);
  });
});

describe('inPlaceEditBodyBox', () => {
  const box = {
    bodyId: BODY,
    min: { x: 0, y: 0, z: 0 },
    max: { x: 20, y: 10, z: 4 }
  };
  const scale = (copy: boolean): FeatureData => ({
    featureKind: 'transform',
    targetBodyId: BODY,
    ...(copy ? { copy: true } : {}),
    transform: {
      translation: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      scale: 2
    }
  });

  it("gives an in-place scale's handle the body before the scale", () => {
    expect(inPlaceEditBodyBox(box, scale(false), EDIT_CTX).max).toEqual({
      x: 10,
      y: 5,
      z: 2
    });
  });

  it('takes a later in-place move of the body back first', () => {
    // Shown: the body scaled ×2 about the origin, then moved +10 in x.
    const shown = {
      bodyId: BODY,
      min: { x: 10, y: 0, z: 0 },
      max: { x: 30, y: 10, z: 4 }
    };
    const nudge = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 10, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      }
    } as FeatureData;
    expect(
      inPlaceEditBodyBox(shown, scale(false), EDIT_CTX, [nudge])
    ).toMatchObject({ min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 5, z: 2 } });
  });

  it("takes a copy's source back through its later steps alone", () => {
    // A copy never scaled its source; a later move did shift it +10 in x.
    const shown = {
      bodyId: BODY,
      min: { x: 10, y: 0, z: 0 },
      max: { x: 30, y: 10, z: 4 }
    };
    const nudge = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 10, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      }
    } as FeatureData;
    expect(
      inPlaceEditBodyBox(shown, scale(true), EDIT_CTX, [nudge])
    ).toMatchObject({ min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 4 } });
    // With no later step, the source is as shown.
    expect(inPlaceEditBodyBox(box, scale(true), EDIT_CTX)).toBe(box);
  });

  it('takes a later turn about an axis back too', () => {
    // Shown: scaled ×2 about the origin, then turned a quarter about Z.
    const shown = {
      bodyId: BODY,
      min: { x: -10, y: 0, z: 0 },
      max: { x: 0, y: 20, z: 4 }
    };
    const turn = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      },
      axisRotation: {
        axis: { type: 'datum-axis', datumFeatureId: 'axis_1' as FeatureId },
        angleDeg: 90
      }
    } as FeatureData;
    const ctx = {
      ...EDIT_CTX,
      datumAxis: () => ({
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 }
      })
    };
    expect(inPlaceEditBodyBox(shown, scale(false), ctx, [turn])).toMatchObject({
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 5, z: 2 }
    });
    // A Move's own turn, the same way.
    const moved = {
      ...turn,
      axisRotation: undefined,
      transform: {
        ...(turn as { transform: object }).transform,
        rotationDeg: { x: 0, y: 0, z: 90 }
      }
    } as unknown as FeatureData;
    expect(inPlaceEditBodyBox(shown, scale(false), ctx, [moved])).toMatchObject(
      {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 5, z: 2 }
      }
    );
  });

  it("takes a turn back from the body's own vertices, exactly", () => {
    // A 20 × 10 box turned 30° about Z: its turned box is larger than it.
    const turnBy = (degrees: number) => (x: number, y: number) => {
      const a = (degrees * Math.PI) / 180;
      return [
        x * Math.cos(a) - y * Math.sin(a),
        x * Math.sin(a) + y * Math.cos(a)
      ];
    };
    const corners = [
      [0, 0],
      [20, 0],
      [20, 10],
      [0, 10]
    ].map(([x, y]) => turnBy(30)(x!, y!));
    const vertices = corners.flatMap(([x, y]) => [x!, y!, 0, x!, y!, 4]);
    const shown = {
      bodyId: BODY,
      min: {
        x: Math.min(...corners.map((c) => c[0]!)),
        y: Math.min(...corners.map((c) => c[1]!)),
        z: 0
      },
      max: {
        x: Math.max(...corners.map((c) => c[0]!)),
        y: Math.max(...corners.map((c) => c[1]!)),
        z: 4
      }
    };
    const rotate = {
      featureKind: 'transform',
      targetBodyId: BODY,
      transform: {
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      },
      axisRotation: {
        axis: { type: 'datum-axis', datumFeatureId: 'axis_1' as FeatureId },
        angleDeg: 30
      }
    } as FeatureData;
    const box = inPlaceEditBodyBox(shown, rotate, {
      ...EDIT_CTX,
      datumAxis: () => ({
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 }
      }),
      bodyVertices: () => vertices
    });
    expect(box).toMatchObject({
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 10, z: 4 }
    });
  });

  it('leaves a suppressed scale out of what it takes back', () => {
    const box = {
      bodyId: BODY,
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 10, z: 4 }
    };
    // Suppressed, the body shown is the one before the scale already.
    expect(inPlaceEditBodyBox(box, scale(false), EDIT_CTX, [], false)).toEqual(
      box
    );
  });

  it('leaves a copy source, and any other body, as the model shows it', () => {
    expect(inPlaceEditBodyBox(box, scale(true), EDIT_CTX)).toBe(box);
    expect(
      inPlaceEditBodyBox(
        box,
        { featureKind: 'solid-offset', targetBodyId: BODY, distance: 1 },
        EDIT_CTX
      )
    ).toBe(box);
  });
});

describe('the steps after a copying transform', () => {
  it("are the source's later steps in history, which a copy is not upstream of", () => {
    let document = createProjectDocument(
      'Copy then move',
      toUserId('user_test')
    );
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    });
    const [block] = listFeaturesInOrder(document).flatMap((feature) =>
      feature.bodyId ? [feature.bodyId] : []
    );
    document = transformBody(document, {
      name: 'Copy',
      targetBodyId: block!,
      translation: { x: 0, y: 0, z: 0 },
      scale: 2,
      copy: true
    }).document;
    const copy = listFeaturesInOrder(document).at(-1)!;
    document = transformBody(document, {
      name: 'Nudge',
      targetBodyId: block!,
      translation: { x: 10, y: 0, z: 0 }
    }).document;
    const later = laterInPlaceSteps(document, copy);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({
      featureKind: 'transform',
      transform: { translation: { x: 10, y: 0, z: 0 } }
    });
    expect(laterDirectEdit(document, copy)).toBe(false);
    // A body an edit is retargeted to is taken back through its own later
    // steps, by history order.
    expect(laterStepsOnBody(document, copy, block!)).toEqual(later);
    // A later direct edit of the source, likewise not downstream of the copy.
    const edit = {
      ...copy,
      id: 'node_direct' as typeof copy.id,
      featureId: 'feature_direct' as typeof copy.featureId,
      name: 'Push face',
      data: { featureKind: 'direct-edit', targetBodyId: block! } as never
    };
    const withEdit: ProjectDocument = {
      ...document,
      nodes: { ...document.nodes, [edit.id]: edit },
      featureOrder: [...document.featureOrder, edit.featureId]
    };
    expect(laterDirectEdit(withEdit, copy)).toBe(true);
  });
});

/**
 * U11 (M11 decision D1): a Boolean's edit takes back the inputs it
 * consumed, as a new Boolean takes the bodies on screen, and never a body
 * another feature has used up. Synthetic bodies: Block and Post feed the
 * edited Subtract; Bolt and Nut an earlier Union; Pin a later Subtract of
 * the result; Spare stands free.
 */
describe('what a Boolean edit picks from', () => {
  function chain() {
    let document = createProjectDocument('Chain', toUserId('user_test'));
    for (const name of ['Block', 'Post', 'Bolt', 'Nut', 'Pin', 'Spare']) {
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      });
    }
    const [block, post, bolt, nut, pin, spare] = document.bodyOrder as [
      BodyId,
      BodyId,
      BodyId,
      BodyId,
      BodyId,
      BodyId
    ];
    const union = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [bolt, nut]
    });
    const cut = booleanBodies(union.document, {
      name: 'Subtract',
      operation: 'subtract',
      targetBodyIds: [block, post]
    });
    const later = booleanBodies(cut.document, {
      name: 'Notch',
      operation: 'subtract',
      targetBodyIds: [cut.bodyId, pin]
    });
    const features = listFeaturesInOrder(later.document);
    const edited = features.find((feature) => feature.name === 'Subtract')!;
    const edit = {
      featureId: edited.featureId,
      data: edited.data,
      ownBodyIds: [cut.bodyId]
    };
    return {
      document: later.document,
      edit,
      bodies: { block, post, bolt, nut, pin, spare },
      union: union.bodyId,
      result: cut.bodyId,
      notch: later.bodyId
    };
  }

  /** The committed model's consumed flags, as a successful build leaves them. */
  function builtConsumption(bodies: ReturnType<typeof chain>['bodies']) {
    return new Map<BodyId, boolean>([
      [bodies.block, true],
      [bodies.post, true],
      [bodies.bolt, true],
      [bodies.nut, true],
      [bodies.pin, true],
      [bodies.spare, false]
    ]);
  }

  it('takes back a body its own feature consumed, never one another feature consumed', () => {
    const { document, edit, bodies } = chain();
    const model = builtConsumption(bodies);
    const refusal = (bodyId: BodyId) => {
      const refused = inPlaceEditOperandRefusal(document, edit, bodyId, (id) =>
        model.get(id)
      );
      return refused ? (refused.consumer?.name ?? 'unnamed') : null;
    };
    // Its own operands, and a body nothing consumes.
    expect(refusal(bodies.block)).toBeNull();
    expect(refusal(bodies.post)).toBeNull();
    expect(refusal(bodies.spare)).toBeNull();
    // Used up by a feature before it, and by one after it.
    expect(refusal(bodies.bolt)).toBe('Union');
    expect(refusal(bodies.nut)).toBe('Union');
    expect(refusal(bodies.pin)).toBe('Notch');
    // The rule is the Boolean edit's: any other edit is not asked.
    const mirror = {
      featureId: edit.featureId,
      data: {
        featureKind: 'mirror',
        targetBodyId: bodies.pin,
        plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      } as FeatureData
    };
    expect(
      inPlaceEditOperandRefusal(document, mirror, bodies.pin, () => true)
    ).toBeNull();
  });

  it('goes by what the model consumed: a later feature that failed holds none of its tools', () => {
    const { document, edit, bodies } = chain();
    // Notch failed and passed its base through: Pin, its tool, is live.
    const model = builtConsumption(bodies);
    model.set(bodies.pin, false);
    expect(
      inPlaceEditOperandRefusal(document, edit, bodies.pin, (id) =>
        model.get(id)
      )
    ).toBeNull();
    // A body the model has consumed is refused even when no feature names
    // it, and with no model to read the stored history decides.
    model.set(bodies.spare, true);
    expect(
      inPlaceEditOperandRefusal(document, edit, bodies.spare, (id) =>
        model.get(id)
      )
    ).toEqual({ consumer: null });
    expect(
      inPlaceEditOperandRefusal(document, edit, bodies.pin, () => undefined)
        ?.consumer?.name
    ).toBe('Notch');
    expect(
      inPlaceEditOperandRefusal(document, edit, bodies.spare, () => undefined)
    ).toBeNull();
  });

  it('rests on the model before the Boolean: it and every later feature paused, nothing earlier', () => {
    const { document, edit } = chain();
    const rest = inPlaceEditRestDocument(document, edit)!;
    expect(rest).not.toBeNull();
    const paused = listFeaturesInOrder(rest)
      .filter(
        (feature) =>
          feature.metadata?.[FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY] === true
      )
      .map((feature) => feature.name);
    expect(paused).toEqual(['Subtract', 'Notch']);
    // The committed document is untouched.
    expect(
      listFeaturesInOrder(document).some(
        (feature) =>
          feature.metadata?.[FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY] === true
      )
    ).toBe(false);
    // Any other edit shows the model as it is; a feature gone, nothing.
    expect(
      inPlaceEditRestDocument(document, {
        featureId: edit.featureId,
        data: { featureKind: 'mirror' } as FeatureData
      })
    ).toBeNull();
    expect(
      inPlaceEditRestDocument(document, {
        featureId: 'feature_gone' as FeatureId,
        data: edit.data
      })
    ).toBeNull();
  });

  it('lists its own inputs as pick-only rows and not the result it rebuilds', () => {
    const { document, edit, bodies, union, result, notch } = chain();
    const row = (bodyId: BodyId, consumed: boolean) => ({ bodyId, consumed });
    const representations = {
      [bodies.block]: row(bodies.block, true),
      [bodies.post]: row(bodies.post, true),
      [bodies.bolt]: row(bodies.bolt, true),
      [bodies.nut]: row(bodies.nut, true),
      [bodies.pin]: row(bodies.pin, true),
      [bodies.spare]: row(bodies.spare, false),
      [union]: row(union, false),
      [result]: row(result, true),
      [notch]: row(notch, false)
    };
    const listed = inPlaceEditObjects(representations, document, edit)!;
    expect(
      Object.fromEntries(
        Object.entries(listed.representations).map(([id, body]) => [
          id,
          body.consumed
        ])
      )
    ).toEqual({
      [bodies.block]: false,
      [bodies.post]: false,
      // Consumed elsewhere: still a source, not a row to pick.
      [bodies.bolt]: true,
      [bodies.nut]: true,
      [bodies.pin]: true,
      [bodies.spare]: false,
      [union]: false,
      [notch]: false
    });
    // The restored inputs offer the pick alone: the committed model has
    // them consumed, so no row action may act on them.
    expect([...listed.pickOnly].sort()).toEqual(
      [bodies.block, bodies.post].sort()
    );
    // On the rest frame, a later result its producer is paused for is not
    // live either, nor is an input the edit's preview consumed.
    const rest = {
      [bodies.block]: row(bodies.block, false),
      [bodies.post]: row(bodies.post, false),
      [bodies.spare]: row(bodies.spare, false),
      [union]: row(union, false),
      [bodies.pin]: row(bodies.pin, false)
    };
    expect(
      [
        ...inPlaceEditObjects(representations, document, edit, rest)!.pickOnly
      ].sort()
    ).toEqual([bodies.block, bodies.post, notch].sort());
    // The committed map itself is left alone, and any other edit is not asked.
    expect(representations[bodies.block]!.consumed).toBe(true);
    const mirror = { ...edit, data: { featureKind: 'mirror' } as FeatureData };
    expect(inPlaceEditObjects(representations, document, mirror)).toBeNull();
  });
});

describe('editing a point offset from an earlier datum point (#2346)', () => {
  const EARLIER = 'point_1' as FeatureId;
  const stored: FeatureData = {
    featureKind: 'datum-point',
    definition: {
      kind: 'offset',
      from: { type: 'datum-point', datumFeatureId: EARLIER },
      offset: { x: 0, y: 'wall', z: 3.25 }
    }
  };
  const ctx: InPlaceEditContext = {
    ...EDIT_CTX,
    datumPoint: (featureId) =>
      featureId === EARLIER ? { x: 4, y: 5, z: 6 } : null
  };

  it('reopens the Point command, not an empty card', () => {
    expect(inPlaceToolForFeature(stored)).toBe('datum-point');
    expect(featureEditsInPlace(feature(stored))).toBe(true);
  });

  it('holds the earlier point as its pick and the offsets on X, Y and Z', () => {
    const armed = inPlaceEditSeed(feature(stored), ctx)!;
    expect(armed.tool).toBe('datum-point');
    expect(armed.seed.slots.refs).toEqual([
      {
        kind: 'point',
        key: `datum-point:${EARLIER}`,
        source: { type: 'datum-point', datumFeatureId: EARLIER },
        at: { x: 4, y: 5, z: 6 }
      }
    ]);
    expect(armed.seed.values).toMatchObject({ x: 0, y: 2.5, z: 3.25 });
    // A typed expression stays typed.
    expect(armed.seed.raws).toEqual({ y: 'wall' });
    expect(armed.seed.notice).toBeNull();
    // The handles stand on the earlier point.
    const handles = IN_PLACE_TOOL_SPECS['datum-point'].handles(
      { ...EMPTY_SLOTS_FOR_EDIT, refs: armed.seed.slots.refs! },
      armed.seed.values,
      {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        evaluate: EDIT_CTX.evaluate
      },
      {}
    );
    expect(
      handles.map((handle) => (handle.params as { origin?: unknown }).origin)
    ).toEqual([
      { x: 4, y: 5, z: 6 },
      { x: 4, y: 5, z: 6 },
      { x: 4, y: 5, z: 6 }
    ]);
  });

  it('writes an untouched edit back as stored', () => {
    const request = untouched(feature(stored), {}, ctx);
    expect(request).toEqual({
      tool: 'datum-point',
      definition: stored.definition
    });
  });

  it('commits a new height and keeps the source point', () => {
    const request = untouched(feature(stored), { z: 7.5 }, ctx)!;
    expect(request).toEqual({
      tool: 'datum-point',
      definition: {
        kind: 'offset',
        from: { type: 'datum-point', datumFeatureId: EARLIER },
        offset: { x: 0, y: 'wall', z: 7.5 }
      }
    });
    if (request.tool !== 'datum-point') throw new Error('not a point');
    expect(
      inPlaceFeatureUpdate(
        { featureId: 'feat_1' as FeatureId, name: 'Stored', data: stored },
        request
      )
    ).toEqual({
      featureId: 'feat_1',
      name: 'Stored',
      data: {
        featureKind: 'datum-point',
        definition: {
          kind: 'offset',
          from: { type: 'datum-point', datumFeatureId: EARLIER },
          offset: { x: 0, y: 'wall', z: 7.5 }
        }
      }
    });
  });

  it('keeps a source point that does not resolve now, and says so', () => {
    const armed = inPlaceEditSeed(feature(stored), EDIT_CTX)!;
    expect(armed.seed.slots.refs).toEqual([
      expect.objectContaining({
        kind: 'point',
        source: { type: 'datum-point', datumFeatureId: EARLIER }
      })
    ]);
    expect(armed.seed.notice).toBe(
      'Stored: its saved point no longer resolves · pick it again.'
    );
    expect(untouched(feature(stored), {}, EDIT_CTX)).toEqual({
      tool: 'datum-point',
      definition: stored.definition
    });
  });
});

describe('editing a stored rib (#2336)', () => {
  const ribData = (flip?: true): FeatureData => ({
    featureKind: 'rib',
    targetBodyId: BODY,
    profile: {
      sketchId: SKETCH,
      entityIds: ['line_1' as EntityId]
    },
    thickness: 2,
    thicknessSide: 'symmetric',
    direction: 'parallel',
    ...(flip ? { flip } : {})
  });
  type RibRequest = Extract<ResolvedInPlaceRequest, { tool: 'rib' }>;
  const request = (changes: Partial<RibRequest> = {}): RibRequest => ({
    tool: 'rib',
    targetBodyId: BODY,
    profile: { sketchId: SKETCH, entityIds: ['line_1'] },
    thickness: 2,
    thicknessSide: 'symmetric',
    direction: 'parallel',
    ...changes
  });
  const seed = (data: FeatureData) => ({
    featureId: 'feat_1' as FeatureId,
    name: 'Rib',
    data
  });

  /** A box with a rib on it, saved with or without the flip flag. */
  function savedRib(flip?: true) {
    let document = createProjectDocument('Rib edit', toUserId('user_rib'));
    document = addPrimitiveFeature(document, {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 5, depth: 20 }
    });
    const bodyId = document.bodyOrder.at(-1)!;
    const sketch = addSketchFeature(document, {
      name: 'Rib profile',
      plane: 'XY',
      offset: 10,
      objects: [{ objectKind: 'line', x1: 5, y1: 30, x2: 30, y2: 5 }]
    });
    const rib = ribBody(sketch.document, {
      name: 'Rib',
      targetBodyId: bodyId,
      profile: {
        sketchId: sketch.sketchId,
        entityIds: findSketch(sketch.document, sketch.sketchId)!.objectIds
      },
      thickness: 2,
      thicknessSide: 'symmetric',
      direction: 'parallel',
      ...(flip ? { flip } : {})
    });
    const node = listFeaturesInOrder(rib.document).at(-1)!;
    return { document: rib.document, node };
  }

  it('sends no clear for a rib saved without a flip', () => {
    const update = inPlaceFeatureUpdate(
      seed(ribData()),
      request({ thickness: 4 })
    );
    expect(update).not.toHaveProperty('clearData');
    expect(update?.data).not.toHaveProperty('flip');
  });

  it('clears a stored flip when Closing is chosen again', () => {
    expect(
      inPlaceFeatureUpdate(seed(ribData(true)), request())?.clearData
    ).toEqual(['flip']);
    const kept = inPlaceFeatureUpdate(
      seed(ribData(true)),
      request({ flip: true })
    );
    expect(kept).not.toHaveProperty('clearData');
    expect(kept?.data).toMatchObject({ flip: true });
  });

  it('commits a thickness or side edit to a saved Closing rib', () => {
    const { document, node } = savedRib();
    const data = node.data as Extract<FeatureData, { featureKind: 'rib' }>;
    for (const changes of [
      { thickness: 4 },
      { thicknessSide: 'first' as const }
    ]) {
      const update = inPlaceFeatureUpdate(
        { featureId: node.featureId, name: node.name, data },
        request({
          targetBodyId: data.targetBodyId,
          profile: data.profile,
          ...changes
        })
      )!;
      const edited = listFeaturesInOrder(updateFeature(document, update)).at(
        -1
      )!.data;
      expect(edited).toMatchObject(changes);
      expect(edited).not.toHaveProperty('flip');
    }
  });

  it('commits Closing again on a flipped rib', () => {
    const { document, node } = savedRib(true);
    const data = node.data as Extract<FeatureData, { featureKind: 'rib' }>;
    const update = inPlaceFeatureUpdate(
      { featureId: node.featureId, name: node.name, data },
      request({ targetBodyId: data.targetBodyId, profile: data.profile })
    )!;
    const edited = updateFeature(document, update);
    expect(listFeaturesInOrder(edited).at(-1)!.data).not.toHaveProperty('flip');
  });
});

describe('an open edit draws the bodies it rebuilds (#3024)', () => {
  const sweep = feature(
    {
      featureKind: 'sweep',
      profile: {
        sketchId: SKETCH,
        profile: { all: true as const, sourceEntityIds: ['a'] }
      },
      path: { sketchId: SKETCH, entityIds: ['p2', 'p1'] as never[] },
      mode: 'standard'
    },
    BODY
  );

  it('draws a hidden body while its own feature is being edited', () => {
    // A sampled sweep saved before #2841 is chained by an untouched Done:
    // its body must be on screen while the edit is open, hidden or not.
    const hidden = new Set<string>([BODY, 'body_other']);
    expect([...inPlaceEditDrawnHiddenBodyIds(hidden, sweep)]).toEqual([
      'body_other'
    ]);
    // The hidden set itself is not touched: the body is hidden again once
    // the edit ends.
    expect([...hidden]).toEqual([BODY, 'body_other']);
  });

  it('draws both halves of a hidden split', () => {
    const split = feature(
      {
        featureKind: 'split',
        targetBodyId: BODY,
        plane: { origin: { x: 5, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } },
        secondBodyId: 'body_back' as BodyId
      },
      BODY
    );
    const hidden = new Set<string>([BODY, 'body_back', 'body_other']);
    expect([...inPlaceEditDrawnHiddenBodyIds(hidden, split)]).toEqual([
      'body_other'
    ]);
  });

  it('keeps the hidden set as it is with no edit, or none of its bodies hidden', () => {
    const hidden = new Set<string>(['body_other']);
    expect(inPlaceEditDrawnHiddenBodyIds(hidden, null)).toBe(hidden);
    expect(inPlaceEditDrawnHiddenBodyIds(hidden, sweep)).toBe(hidden);
  });
});
