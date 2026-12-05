import { describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addSketchFeature,
  createProjectDocument,
  renameNode
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureId,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import { sectionPlaneGeometry } from '@openzcad/viewport/section-plane';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { sectionRangeForBodies } from './sectionAxisRange';
import { sectionLabel } from './sectionPlaneLabels';
import {
  SECTION_NOTHING_TO_CUT,
  sectionAxisOfOriginPlane,
  sectionCutOnDatum,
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
const rangeOverCube = (section: SectionViewSettings) =>
  sectionRangeForBodies(section, cube);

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
    const pick = sectionCutOnDatum(
      resolved(lidFrame),
      featureId,
      rangeOverCube
    );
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
    const pick = sectionCutOnDatum(resolved(above), featureId, rangeOverCube);
    // The cube spans 60 to 20 below the plane: its middle is 40 below.
    expect(pick.ok && pick.section.offset).toBe(-40);
  });

  it('cuts at the datum itself when it only touches the model', () => {
    const { featureId, resolved } = withDatum(40);
    const onTop = { ...lidFrame, origin: { x: 0, y: 0, z: 40 } };
    const pick = sectionCutOnDatum(resolved(onTop), featureId, rangeOverCube);
    // At the top face it would cut nothing.
    expect(pick.ok && pick.section.offset).toBe(-20);
  });

  it('refuses a datum that has not resolved', () => {
    const { featureId, resolved } = withDatum(10);
    expect(sectionCutOnDatum(resolved(null), featureId, rangeOverCube)).toEqual(
      {
        ok: false,
        reason: '"Lid plane" has not resolved, so there is no plane to cut on.'
      }
    );
  });

  it('refuses a datum gone from History, and a cut with nothing on screen', () => {
    const { resolved, featureId } = withDatum(10);
    expect(
      sectionCutOnDatum(
        resolved(lidFrame),
        'feat_gone' as FeatureId,
        rangeOverCube
      ).ok
    ).toBe(false);
    expect(
      sectionCutOnDatum(resolved(lidFrame), featureId, () => null)
    ).toEqual({ ok: false, reason: SECTION_NOTHING_TO_CUT });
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
    const pick = sectionCutOnSketch(document, sketchId, rangeOverCube);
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
    const pick = sectionCutOnSketch(renamed, sketchId, rangeOverCube);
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
      rangeOverCube
    );
    expect(pick.ok && pick.section.basis).toEqual({
      origin: [0, 0, 10],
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
    expect(sectionCutOnSketch(unresolved, sketchId, rangeOverCube)).toEqual({
      ok: false,
      reason:
        'The plane of "Lid sketch" did not resolve, so there is nothing to cut on.'
    });
    expect(
      sectionCutOnSketch(document, 'sketch_gone' as SketchId, rangeOverCube).ok
    ).toBe(false);
  });
});

describe('a cut whose datum or sketch stops resolving', () => {
  it('stays on the basis it was picked on, under its label', () => {
    const { featureId, resolved } = withDatum(10);
    const pick = sectionCutOnDatum(
      resolved(lidFrame),
      featureId,
      rangeOverCube
    );
    if (!pick.ok) throw new Error(pick.reason);
    // The datum later fails to resolve: nothing re-reads it, so the stored
    // snapshot is the plane cut on, never the source's fallback axis.
    expect(sectionCutOnDatum(resolved(null), featureId, rangeOverCube).ok).toBe(
      false
    );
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
