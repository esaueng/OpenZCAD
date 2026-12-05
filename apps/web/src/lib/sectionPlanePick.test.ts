import { describe, expect, it } from 'vitest';
import {
  addConfigurationColumn,
  addConfigurationRow,
  addDatumPlane,
  addSketchFeature,
  createConfigurations,
  createProjectDocument,
  documentForConfiguration,
  listParameters,
  renameNode,
  setConfigurationCell,
  setParameter
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureId,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import { sectionPlaneGeometry } from '@openzcad/viewport/section-plane';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { sectionLabel } from './sectionPlaneLabels';
import {
  SECTION_NOTHING_TO_CUT,
  sectionAxisOfOriginPlane,
  sectionCutOnDatum,
  sectionCutOnPlaneTarget,
  sectionCutOnSketch,
  sectionOnPlaneItemState
} from './sectionPlanePick';

// A 40 mm cube standing on the origin.
const cube = [
  {
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: 40 } },
    consumed: false
  }
];

const lidFrame = {
  origin: { x: 0, y: 0, z: 10 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 1, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
};

function withDatum(offset: number) {
  const planed = addDatumPlane(
    createProjectDocument('Section datum', toUserId('user_section_pick')),
    {
      name: 'Lid plane',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset
      }
    }
  );
  const resolved = (frame: typeof lidFrame | null): ProjectDocument => ({
    ...planed.document,
    derived: {
      ...planed.document.derived,
      datumFrames: frame ? { [planed.featureId]: frame } : {}
    }
  });
  return { featureId: planed.featureId, resolved };
}

describe('sectionAxisOfOriginPlane', () => {
  it('cuts each origin plane on its own axis, as its button does', () => {
    expect(sectionAxisOfOriginPlane('XY')).toBe('XY');
    expect(sectionAxisOfOriginPlane('XZ')).toBe('XZ');
    expect(sectionAxisOfOriginPlane('YZ')).toBe('YZ');
  });
});

describe('sectionCutOnDatum', () => {
  it('cuts on the resolved datum, named by it and by the ref a sketch stores', () => {
    const { featureId, resolved } = withDatum(10);
    const pick = sectionCutOnDatum(resolved(lidFrame), featureId, cube);
    expect(pick).toEqual({
      ok: true,
      section: {
        plane: 'XY',
        source: {
          kind: 'reference',
          ref: { type: 'datum', datumFeatureId: featureId },
          label: 'Lid plane'
        },
        basis: { origin: [0, 0, 10], normal: [0, 0, 1] },
        offset: 0
      }
    });
    if (!pick.ok) return;
    expect(sectionLabel(pick.section)).toBe('Lid plane');
  });

  it('starts in the middle of the model when the datum misses it', () => {
    const { featureId, resolved } = withDatum(60);
    const above = { ...lidFrame, origin: { x: 0, y: 0, z: 60 } };
    const pick = sectionCutOnDatum(resolved(above), featureId, cube);
    // The cube spans 60 to 20 below the plane: its middle is 40 below.
    expect(pick.ok && pick.section.offset).toBe(-40);
  });

  it('cuts at the datum itself when it only touches the model', () => {
    const { featureId, resolved } = withDatum(40);
    const onTop = { ...lidFrame, origin: { x: 0, y: 0, z: 40 } };
    const pick = sectionCutOnDatum(resolved(onTop), featureId, cube);
    // At the top face it would cut nothing.
    expect(pick.ok && pick.section.offset).toBe(-20);
  });

  it('moves into a body when the datum falls in a gap between two', () => {
    // Two boxes, Z 0–2 and Z 6–20: a datum at Z 4 lies inside their joint
    // span yet cuts neither.
    const { featureId, resolved } = withDatum(4);
    const gapFrame = { ...lidFrame, origin: { x: 0, y: 0, z: 4 } };
    const stacked = [
      {
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: 2 } },
        consumed: false
      },
      {
        bbox: { min: { x: 0, y: 0, z: 6 }, max: { x: 40, y: 40, z: 20 } },
        consumed: false
      }
    ];
    const pick = sectionCutOnDatum(resolved(gapFrame), featureId, stacked);
    // The middle of the model, Z 10, is 6 above the plane, in the upper box.
    expect(pick.ok && pick.section.offset).toBe(6);
  });

  it('moves into the nearest body when the middle falls in the gap too', () => {
    // Z 0–1 and Z 3–4 with a datum at Z 2: the middle of the model is the
    // datum itself, so the cut starts in the middle of a body instead.
    const { featureId, resolved } = withDatum(2);
    const gapFrame = { ...lidFrame, origin: { x: 0, y: 0, z: 2 } };
    const pair = [
      {
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: 1 } },
        consumed: false
      },
      {
        bbox: { min: { x: 0, y: 0, z: 3 }, max: { x: 40, y: 40, z: 4 } },
        consumed: false
      }
    ];
    const pick = sectionCutOnDatum(resolved(gapFrame), featureId, pair);
    expect(pick.ok).toBe(true);
    if (!pick.ok) return;
    // Both bodies are 1 mm from the plane; the first found, below it, at
    // Z 0.5.
    expect(pick.section.offset).toBe(-1.5);
  });

  it('refuses a datum between two bodies flat along its normal', () => {
    // Two single-triangle sheets at Z 0 and Z 4: the model spans them, but
    // neither has a thickness to cut through.
    const { featureId, resolved } = withDatum(2);
    const gapFrame = { ...lidFrame, origin: { x: 0, y: 0, z: 2 } };
    const sheets = [0, 4].map((z) => ({
      bbox: { min: { x: 0, y: 0, z }, max: { x: 40, y: 40, z } },
      consumed: false
    }));
    expect(sectionCutOnDatum(resolved(gapFrame), featureId, sheets)).toEqual({
      ok: false,
      reason: SECTION_NOTHING_TO_CUT
    });
  });

  it('stays at a datum that cuts one body of several', () => {
    const { featureId, resolved } = withDatum(10);
    const stacked = [
      cube[0]!,
      {
        bbox: { min: { x: 0, y: 0, z: 60 }, max: { x: 40, y: 40, z: 80 } },
        consumed: false
      }
    ];
    const pick = sectionCutOnDatum(resolved(lidFrame), featureId, stacked);
    expect(pick.ok && pick.section.offset).toBe(0);
  });

  it('refuses a datum that has not resolved', () => {
    const { featureId, resolved } = withDatum(10);
    expect(sectionCutOnDatum(resolved(null), featureId, cube)).toEqual({
      ok: false,
      reason: '"Lid plane" has not resolved, so there is no plane to cut on.'
    });
  });

  it('refuses a datum gone from History, and a cut with nothing on screen', () => {
    const { resolved, featureId } = withDatum(10);
    expect(
      sectionCutOnDatum(resolved(lidFrame), 'feat_gone' as FeatureId, cube).ok
    ).toBe(false);
    expect(sectionCutOnDatum(resolved(lidFrame), featureId, [])).toEqual({
      ok: false,
      reason: SECTION_NOTHING_TO_CUT
    });
  });
});

describe('sectionCutOnSketch', () => {
  function sketched(
    planeRef: Parameters<typeof addSketchFeature>[1]['planeRef']
  ) {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Section sketch', toUserId('user_section_pick')),
      { name: 'Rib sketch', planeRef }
    );
    return { document, sketchId };
  }

  it('cuts on a canonical sketch plane, offset along its own normal', () => {
    const { document, sketchId } = sketched({
      type: 'canonical',
      plane: 'YZ',
      offset: 15
    });
    const pick = sectionCutOnSketch(document, sketchId, cube);
    expect(pick).toEqual({
      ok: true,
      section: {
        plane: 'YZ',
        source: { kind: 'sketch', sketchId, label: 'Rib sketch' },
        basis: { origin: [15, 0, 0], normal: [1, 0, 0] },
        offset: 0
      }
    });
  });

  it('takes the History name of a renamed sketch step', () => {
    const { document, sketchId } = sketched({
      type: 'canonical',
      plane: 'XY',
      offset: 5
    });
    const feature = Object.values(document.nodes).find(
      (node) =>
        node.kind === 'feature' &&
        node.data.featureKind === 'sketch' &&
        node.data.sketchId === sketchId
    );
    const renamed = renameNode(document, {
      nodeId: feature!.id,
      name: 'Mid rib'
    });
    const pick = sectionCutOnSketch(renamed, sketchId, cube);
    expect(pick.ok && pick.section.source).toEqual({
      kind: 'sketch',
      sketchId,
      label: 'Mid rib'
    });
  });

  it('cuts on the frame of a sketch on a datum', () => {
    const { featureId, resolved } = withDatum(10);
    const { document, sketchId } = addSketchFeature(resolved(lidFrame), {
      name: 'Lid sketch',
      planeRef: { type: 'datum', datumFeatureId: featureId }
    });
    const pick = sectionCutOnSketch(
      { ...document, derived: resolved(lidFrame).derived },
      sketchId,
      cube
    );
    expect(pick.ok && pick.section.basis).toEqual({
      origin: [0, 0, 10],
      normal: [0, 0, 1]
    });
  });

  it('refuses a sketch whose offset names a missing parameter', () => {
    const { document, sketchId } = sketched({
      type: 'canonical',
      plane: 'XY',
      offset: 'lid_height'
    });
    expect(sectionCutOnSketch(document, sketchId, cube)).toEqual({
      ok: false,
      reason:
        'The plane of "Rib sketch" did not resolve, so there is nothing to cut on.'
    });
  });

  it('cuts at a sketch offset its parameters resolve', () => {
    const named = setParameter(
      createProjectDocument('Section sketch', toUserId('user_section_pick')),
      { name: 'lid_height', expression: '12' }
    );
    const { document, sketchId } = addSketchFeature(named, {
      name: 'Rib sketch',
      planeRef: { type: 'canonical', plane: 'XY', offset: 'lid_height' }
    });
    const pick = sectionCutOnSketch(document, sketchId, cube);
    expect(pick.ok && pick.section.basis).toEqual({
      origin: [0, 0, 12],
      normal: [0, 0, 1]
    });
  });

  it('refuses a sketch whose plane does not resolve, or that is gone', () => {
    const { featureId, resolved } = withDatum(10);
    const { document, sketchId } = addSketchFeature(resolved(lidFrame), {
      name: 'Lid sketch',
      planeRef: { type: 'datum', datumFeatureId: featureId }
    });
    const unresolved = { ...document, derived: resolved(null).derived };
    expect(sectionCutOnSketch(unresolved, sketchId, cube)).toEqual({
      ok: false,
      reason:
        'The plane of "Lid sketch" did not resolve, so there is nothing to cut on.'
    });
    expect(
      sectionCutOnSketch(document, 'sketch_gone' as SketchId, cube).ok
    ).toBe(false);
  });
});

describe('sectionCutOnPlaneTarget', () => {
  it('cuts a sketch where the configuration on screen has it', () => {
    // The active row, Low, has the lid at 10; View shows High, at 30.
    let document = setParameter(
      createProjectDocument('Section rows', toUserId('user_section_pick')),
      { name: 'lid_height', expression: '10' }
    );
    const sketched = addSketchFeature(document, {
      name: 'Lid sketch',
      planeRef: { type: 'canonical', plane: 'XY', offset: 'lid_height' }
    });
    document = createConfigurations(sketched.document, {
      rowId: 'low',
      name: 'Low'
    });
    const height = {
      kind: 'parameter',
      parameterId: listParameters(document)[0]!.parameterId
    } as const;
    document = addConfigurationColumn(document, { column: height });
    document = addConfigurationRow(document, { rowId: 'high', name: 'High' });
    document = setConfigurationCell(document, {
      rowId: 'high',
      column: height,
      value: '30'
    });
    const target = { kind: 'sketch', sketchId: sketched.sketchId } as const;
    const shown = sectionCutOnPlaneTarget(
      target,
      {
        datums: document,
        sketches: documentForConfiguration(document, 'high')
      },
      cube
    );
    expect(shown.ok && shown.section.basis).toEqual({
      origin: [0, 0, 30],
      normal: [0, 0, 1]
    });
    const active = sectionCutOnPlaneTarget(
      target,
      { datums: document, sketches: document },
      cube
    );
    expect(active.ok && active.section.basis).toEqual({
      origin: [0, 0, 10],
      normal: [0, 0, 1]
    });
  });

  it('refuses a plane with no project open', () => {
    const { featureId } = withDatum(10);
    expect(
      sectionCutOnPlaneTarget(
        { kind: 'datum', featureId },
        { datums: null, sketches: null },
        cube
      )
    ).toEqual({ ok: false, reason: 'Open a project to cut it.' });
  });
});

describe('a cut whose datum or sketch stops resolving', () => {
  it('stays on the basis it was picked on, under its label', () => {
    const { featureId, resolved } = withDatum(10);
    const pick = sectionCutOnDatum(resolved(lidFrame), featureId, cube);
    if (!pick.ok) throw new Error(pick.reason);
    // The datum later fails to resolve: a new pick is refused, and the cut
    // already made keeps its stored snapshot (the follow after a rebuild
    // leaves a lost source's cut there), never the source's fallback axis.
    expect(sectionCutOnDatum(resolved(null), featureId, cube).ok).toBe(false);
    expect(sectionPlaneGeometry(pick.section)).toEqual({
      origin: [0, 0, 10],
      normal: [0, 0, 1]
    });
    expect(sectionLabel(pick.section)).toBe('Lid plane');

    const sketchCut: SectionViewSettings = {
      plane: 'YZ',
      source: {
        kind: 'sketch',
        sketchId: 'sketch_deleted' as SketchId,
        label: 'Rib sketch'
      },
      basis: { origin: [15, 0, 0], normal: [1, 0, 0] },
      offset: 2
    };
    expect(sectionPlaneGeometry(sketchCut)).toEqual({
      origin: [15, 0, 0],
      normal: [1, 0, 0]
    });
    expect(sectionLabel(sketchCut)).toBe('Rib sketch');
  });
});

describe('sectionOnPlaneItemState', () => {
  it('enables a cut, and disables a refusal with its reason', () => {
    expect(
      sectionOnPlaneItemState({
        ok: true,
        section: { plane: 'XY', offset: 0 }
      })
    ).toEqual({});
    expect(
      sectionOnPlaneItemState({ ok: false, reason: SECTION_NOTHING_TO_CUT })
    ).toEqual({ disabled: true, detail: SECTION_NOTHING_TO_CUT });
  });
});
