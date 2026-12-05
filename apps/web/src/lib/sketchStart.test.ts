import type { FeatureNode, ProjectDocument } from '@openzcad/shared';
import { describe, expect, it, vi } from 'vitest';
import { IDLE, interactionReducer } from './interaction/machine';
import {
  SKETCH_START_WAIT,
  idleSketchStart,
  planIdleSketchStart,
  sketchReentryId,
  type IdleSketchContext
} from './sketchStart';

// The datums earlier than the tip: the document's own list, as stored here.
vi.mock('./datumPlaneDisplay', () => ({
  earlierDatumPlanes: (document: { datums: FeatureNode[] }) => document.datums
}));

describe('idleSketchStart', () => {
  it('starts on a picked planar face once the build is current', () => {
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: true,
        datum: null,
        exactReady: true
      })
    ).toEqual({ kind: 'face' });
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: true,
        datum: null,
        exactReady: false
      })
    ).toEqual({ kind: 'wait', reason: SKETCH_START_WAIT });
  });

  it('starts on a picked datum plane only when its frame is resolved', () => {
    const datum = { featureId: 'f-plane', name: 'Plane 1', resolved: true };
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: false,
        datum,
        exactReady: true
      })
    ).toEqual({
      kind: 'datum',
      featureId: 'f-plane',
      name: 'Plane 1',
      plane: { type: 'datum', datumFeatureId: 'f-plane' },
      status: 'Sketching on Plane 1 · Finish Sketch when done.'
    });
    for (const pick of [
      { datum: { ...datum, resolved: false }, exactReady: true },
      { datum, exactReady: false }
    ]) {
      expect(
        idleSketchStart({ commandRunning: false, planarFace: false, ...pick })
      ).toEqual({
        kind: 'wait',
        reason: 'Waiting for exact geometry before sketching on Plane 1.'
      });
    }
  });

  it('prefers the face and otherwise asks for a plane', () => {
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: true,
        datum: { featureId: 'f', name: 'Plane 1', resolved: true },
        exactReady: true
      })
    ).toEqual({ kind: 'face' });
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: false,
        datum: null,
        exactReady: true
      })
    ).toEqual({ kind: 'prompt' });
    expect(
      idleSketchStart({
        commandRunning: false,
        planarFace: false,
        datum: null,
        exactReady: false
      })
    ).toEqual({ kind: 'prompt' });
  });

  it('asks for a plane over a running command instead of taking its pick', () => {
    const datum = { featureId: 'f', name: 'Plane 1', resolved: true };
    for (const planarFace of [true, false]) {
      for (const exactReady of [true, false]) {
        expect(
          idleSketchStart({
            commandRunning: true,
            planarFace,
            datum,
            exactReady
          })
        ).toEqual({ kind: 'prompt' });
      }
    }
  });
});

describe('sketchReentryId', () => {
  it('re-opens the sketch under a double-clicked curve or region', () => {
    expect(sketchReentryId({ kind: 'sketch', sketchId: 's1' }, false)).toBe(
      's1'
    );
    expect(
      sketchReentryId({ kind: 'region', region: { sketchId: 's2' } }, false)
    ).toBe('s2');
  });

  it('keeps every other double-click meaning', () => {
    expect(sketchReentryId(null, false)).toBeNull();
    for (const kind of ['face', 'edge', 'body']) {
      expect(sketchReentryId({ kind }, false)).toBeNull();
    }
    // Inside a sketch the double-click is the open sketch's own.
    expect(
      sketchReentryId({ kind: 'sketch', sketchId: 's1' }, true)
    ).toBeNull();
    expect(
      sketchReentryId({ kind: 'region', region: { sketchId: 's2' } }, true)
    ).toBeNull();
  });
});

describe('the interaction machine entering from an idle pick', () => {
  it('enters a new sketch on a datum plane with Line armed', () => {
    const state = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane: { type: 'datum', datumFeatureId: 'f-plane' as never }
    });
    expect(state.mode).toBe('sketch');
    if (state.mode !== 'sketch') return;
    expect(state.session.sketchId).toBeNull();
    expect(state.session.tool).toBe('line');
    expect(state.session.plane).toEqual({
      type: 'datum',
      datumFeatureId: 'f-plane'
    });
  });

  it('re-enters a finished sketch in Select, as History does', () => {
    // A double-click re-entry dispatches the same event as History's.
    const state = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane: { type: 'canonical', plane: 'XY', offset: 0 },
      sketchId: 's1'
    });
    expect(state.mode).toBe('sketch');
    if (state.mode !== 'sketch') return;
    expect(state.session.sketchId).toBe('s1');
    expect(state.session.tool).toBe('select');
  });
});

describe('planIdleSketchStart', () => {
  const plane = {
    featureId: 'f-plane',
    name: 'Plane 1',
    data: { featureKind: 'datum-plane' }
  } as unknown as FeatureNode;
  const extrude = {
    featureId: 'f-extrude',
    name: 'Extrude 1',
    data: { featureKind: 'extrude' }
  } as unknown as FeatureNode;
  const document = {
    datums: [plane],
    derived: { datumFrames: { 'f-plane': {} } }
  } as unknown as ProjectDocument;
  const idle: IdleSketchContext = {
    tool: null,
    command: { active: false, editing: null },
    pinned: null,
    editing: null,
    document,
    planarFace: false,
    exactReady: true
  };

  it('takes a pinned datum plane, and asks for a plane otherwise', () => {
    expect(planIdleSketchStart({ ...idle, pinned: plane }).kind).toBe('datum');
    expect(planIdleSketchStart(idle)).toEqual({ kind: 'prompt' });
    expect(planIdleSketchStart({ ...idle, pinned: extrude })).toEqual({
      kind: 'prompt'
    });
    // A datum later than the tip (rolled back) is not offered.
    expect(
      planIdleSketchStart({
        ...idle,
        pinned: plane,
        document: { ...document, datums: [] } as unknown as ProjectDocument
      })
    ).toEqual({ kind: 'prompt' });
  });

  it("gives way to the datum's own edit card or in-place edit only", () => {
    expect(
      planIdleSketchStart({
        ...idle,
        pinned: plane,
        tool: 'datum-plane',
        editing: plane
      }).kind
    ).toBe('datum');
    expect(
      planIdleSketchStart({
        ...idle,
        pinned: plane,
        command: { active: true, editing: { featureId: 'f-plane' } }
      }).kind
    ).toBe('datum');
    expect(
      planIdleSketchStart({ ...idle, pinned: plane, tool: 'extrude' })
    ).toEqual({ kind: 'prompt' });
    expect(
      planIdleSketchStart({
        ...idle,
        planarFace: true,
        command: { active: true, editing: null }
      })
    ).toEqual({ kind: 'prompt' });
    expect(
      planIdleSketchStart({
        ...idle,
        planarFace: true,
        tool: 'datum-plane',
        editing: plane
      })
    ).toEqual({ kind: 'prompt' });
  });
});
