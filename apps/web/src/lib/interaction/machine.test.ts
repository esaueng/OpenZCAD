import { describe, expect, it } from 'vitest';
import {
  IDLE,
  choosesSketchTool,
  commandSessionFor,
  composingTextDraft,
  editedFeatureIdFor,
  faceOffsetPlanKey,
  isDependentReferenceError,
  isStaleReferenceError,
  isStaleSelectionError,
  sketchToolKeysSuspended,
  sketchSelectedObjectIds,
  sketchPickArmed,
  projectionRepickHolds,
  radialFaceOperationName,
  escapeTarget,
  holdsRefusal,
  isParkableRefusal,
  interactionAtRest,
  startsEditAttempt,
  workspaceAtRestForReopen,
  type WorkspaceEditSurfaces,
  refusalCancelledInPlace,
  movedOnFromRefusal,
  refusalSubjectKey,
  refusalDiscardedByHistoryStep,
  interactionReducer,
  isOperationState,
  nextSketchCircleMode,
  operationSelectionKey,
  pendingHistoryStepFor,
  sizeHeldByHand,
  toolCardFor,
  type FaceTarget,
  type InteractionEvent,
  type InteractionState,
  type RegionTarget,
  SKETCH_CURVE_MODES,
  nextSketchCurveMode,
  sketchCurveModeFor,
  sketchCurveModeTool
} from './machine';
import { commandPrompt } from './prompt';
import { selectionRailHeld } from '../selectionRailHold';
import type {
  FaceTopologyReferenceV5,
  FeatureId,
  SketchPlaneRef,
  TopologySelection
} from '@openzcad/shared';
import { UNSTABLE_FACE_OFFSET_REASON } from '../directEdit';
import { UNSTABLE_FACE_SKETCH_REASON } from '../faceSketchAttachment';
import {
  textDraftPlaceable,
  textObjectFromPoint
} from '../sketch/textPlacement';

const faceReference: FaceTopologyReferenceV5 = {
  kind: 'face',
  producingFeatureId: 'feature_box' as FeatureId,
  lineageName: 'primitive.box.face.z-max',
  currentHash: 3,
  witnessVersion: 1,
  witness: {
    surfaceType: 'plane',
    perimeter: 40,
    centroid: [0, 0, 5],
    analytic: { kind: 'plane', normal: [0, 0, 1], offset: 5 },
    closure: { u: 'open', v: 'open' }
  }
};

const face = (overrides: Partial<FaceTarget> = {}): FaceTarget => ({
  bodyId: 'body_1',
  topologyId: 'face:3',
  hash: 3,
  point: [1, 2, 3],
  normal: [0, 0, 1],
  surfaceType: 'planar',
  reference: faceReference,
  ...overrides
});

const edge = (hash: number): TopologySelection =>
  ({
    bodyId: 'body_1',
    kind: 'edge',
    topologyId: `edge:${hash}`,
    hash
  }) as TopologySelection;

const region: RegionTarget = {
  sketchId: 'sketch_1',
  regionFingerprint: 42,
  samplePoint: { x: 1, y: 2 },
  sourceEntityIds: [],
  area: 100
};

const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 0 };

describe('interactionReducer', () => {
  it('names a face set offset and keys it apart from its last face alone', () => {
    const single = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ localFaceOffset: true })
    });
    const set = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({
        localFaceOffset: true,
        offsetFaceSet: [{ topologyId: 'face:7', hash: 7 }]
      })
    });
    expect(set.mode === 'face' && set.op).toBe('offset-face');
    expect(toolCardFor(set)?.title).toBe('Offset Faces');
    expect(toolCardFor(single)?.title).toBe('Offset Face');
    // A preview or plan made for the face alone says nothing about the set.
    expect(faceOffsetPlanKey(set)).not.toBe(faceOffsetPlanKey(single));
    expect(faceOffsetPlanKey(set)).toContain('face:7');
    expect(operationSelectionKey(set)).not.toBe(operationSelectionKey(single));
  });

  it('distinguishes body resize from an explicitly chosen face extrusion', () => {
    const resize = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ resizeBodyFeatureId: 'feature_box' })
    });
    expect(toolCardFor(resize)?.title).toBe('Resize Body');
    expect(toolCardFor(resize)?.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'resize-body', active: true }),
        expect.objectContaining({ id: 'offset-face', active: false })
      ])
    );
    const local = interactionReducer(resize, {
      type: 'set-face-offset-mode',
      local: true
    });
    expect(toolCardFor(local)?.title).toBe('Offset Face');
    expect(toolCardFor(local)?.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'resize-body', active: false }),
        expect.objectContaining({ id: 'offset-face', active: true })
      ])
    );
    expect(
      interactionReducer(local, { type: 'set-face-offset-mode', local: false })
    ).toMatchObject({
      mode: 'face',
      phase: 'armed',
      lastValue: null,
      target: { resizeBodyFeatureId: 'feature_box', localFaceOffset: false }
    });
  });

  it('arms offset-face for planar faces and radius resize for measured cylinders', () => {
    const planar = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(planar.mode).toBe('face');
    expect(planar.mode === 'face' && planar.op).toBe('offset-face');

    const bore = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ surfaceType: 'cylindrical', radius: 4 })
    });
    expect(bore.mode === 'face' && bore.op).toBe('resize-cylinder-radius');

    // Cylindrical without a measurable diameter has no safe direct action.
    const boss = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ surfaceType: 'cylindrical' })
    });
    expect(boss).toEqual(IDLE);
  });

  it('arms producing-feature fillet edits before cylindrical resize', () => {
    const state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({
        surfaceType: 'cylindrical',
        radius: 2,
        blendRadius: 2,
        filletFeatureId: 'feature_fillet' as FeatureId
      })
    });

    expect(state).toMatchObject({ mode: 'face', op: 'edit-fillet' });
    expect(toolCardFor(state)?.title).toBe('Edit Fillet');
  });

  it('accumulates edges additively and toggles them off when re-picked', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    state = interactionReducer(state, {
      type: 'select-edge',
      selection: edge(2),
      additive: true
    });
    expect(state.mode === 'edges' && state.edges).toHaveLength(2);

    // Additive re-pick removes; removing the last edge clears the mode.
    state = interactionReducer(state, {
      type: 'select-edge',
      selection: edge(2),
      additive: true
    });
    expect(state.mode === 'edges' && state.edges).toHaveLength(1);
    state = interactionReducer(state, {
      type: 'select-edge',
      selection: edge(1),
      additive: true
    });
    expect(state).toEqual(IDLE);
  });

  it('replaces the edge set on non-additive pick', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    state = interactionReducer(state, {
      type: 'select-edge',
      selection: edge(2),
      additive: false
    });
    expect(state.mode === 'edges' && state.edges.map((e) => e.hash)).toEqual([
      2
    ]);
  });

  it('preserves the fillet/chamfer choice across additive picks', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    state = interactionReducer(state, { type: 'toggle-edge-op' });
    expect(state.mode === 'edges' && state.op).toBe('chamfer');
    state = interactionReducer(state, {
      type: 'select-edge',
      selection: edge(2),
      additive: true
    });
    expect(state.mode === 'edges' && state.op).toBe('chamfer');
  });

  it('runs the semantic lifecycle and clears only after successful commit', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'drag-engage' });
    expect(state.mode === 'face' && state.phase).toBe('dragging');
    state = interactionReducer(state, { type: 'drag-release' });
    expect(state.mode === 'face' && state.phase).toBe('armed');
    state = interactionReducer(state, {
      type: 'validation-start',
      value: 8
    });
    expect(state.mode === 'face' && state.phase).toBe('validating');
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'Face would self-intersect.' }
    });
    expect(state.mode === 'face' && state.phase).toBe('failed');
    expect(state.mode === 'face' && state.lastValue).toBe(8);
    state = interactionReducer(state, { type: 'recover' });
    expect(state.mode === 'face' && state.phase).toBe('armed');
    state = interactionReducer(state, { type: 'commit-complete' });
    expect(state).toEqual(IDLE);
  });

  it("holds the hand's size through a refused drag or release, not a refused typed size", () => {
    const refusal = { message: 'Radius would collapse the wall.' };
    const target = face({ surfaceType: 'cylindrical', radius: 4 });
    const selected = interactionReducer(IDLE, { type: 'select-face', target });
    expect(sizeHeldByHand(selected)).toBe(false);
    const step = (state: InteractionState, ...events: InteractionEvent[]) =>
      events.reduce(
        (current, event) => interactionReducer(current, event),
        state
      );
    // The exact check of a commit and its refusal. The check says where its
    // value came from: App tags the keypad's commit (`typed`), nothing else.
    const check = (state: InteractionState, value: number, typed = false) =>
      step(
        state,
        { type: 'validation-start', value, ...(typed ? { typed } : {}) },
        { type: 'validation-failed', diagnostic: refusal, value }
      );
    // What a release dispatches (ModelViewer, then the commit it starts).
    const release = (state: InteractionState, value: number) =>
      check(step(state, { type: 'drag-release' }), value);
    // What a typed size dispatches: the keypad closes, its commit is checked.
    const submit = (state: InteractionState, value: number) =>
      check(step(state, { type: 'keypad-close' }), value, true);
    const keypad = (state: InteractionState) =>
      step(state, { type: 'keypad-open' });
    const drag = (state: InteractionState) =>
      step(state, { type: 'drag-engage' });
    const refusedFrame = (state: InteractionState, value: number) =>
      step(state, { type: 'preview-refused', diagnostic: refusal, value });
    const failedWithHand = (state: InteractionState) => {
      expect(state.mode === 'face' && state.phase).toBe('failed');
      return sizeHeldByHand(state);
    };

    // A typed size refused at commit, from rest: the committed model stays
    // on screen.
    expect(failedWithHand(submit(keypad(selected), 9))).toBe(false);
    // The same after a drag with the keypad open: dragged back to the start
    // and let go (no commit, the gesture cancelled), then typed (#2865
    // re-check: the drag dropped a mark the keypad had set).
    let state = step(
      drag(keypad(selected)),
      { type: 'drag-release' },
      { type: 'reset-value' }
    );
    expect(failedWithHand(submit(state, 9))).toBe(false);
    // Let go on a frame the kernel refused: the refused size is still the
    // hand's, its frame held, through the release's own check.
    expect(failedWithHand(release(refusedFrame(drag(selected), 9), 9))).toBe(
      true
    );
    // Let go on a frame that built, at a size the exact check refuses: the
    // release still holds the hand's size (#2780).
    expect(failedWithHand(release(drag(selected), 10))).toBe(true);
    // The same with the keypad open: the release is the hand's, not typed.
    expect(
      failedWithHand(release(refusedFrame(drag(keypad(selected)), 9), 9))
    ).toBe(true);
    expect(failedWithHand(release(drag(keypad(selected)), 10))).toBe(true);
    // ...and after a typed refusal, whose mark the drag drops, whether its
    // release is checked or let go on the refused frame.
    const typedRefusal = submit(keypad(selected), 9);
    state = drag(
      step(typedRefusal, { type: 'recover' }, { type: 'keypad-open' })
    );
    expect(failedWithHand(release(state, 10))).toBe(true);
    expect(
      failedWithHand(step(refusedFrame(state, 11), { type: 'drag-release' }))
    ).toBe(true);
    // A typed size refused after a refused release's card: the card's
    // keypad, a value that builds (recover), then the submit.
    state = release(refusedFrame(drag(selected), 9), 9);
    state = step(state, { type: 'recover' }, { type: 'keypad-open' });
    expect(failedWithHand(submit(state, 8))).toBe(false);
    // A refusal outside a commit (a preview's, the keypad's included) is
    // no typed commit's, and drops the mark of one before it.
    const preview = (state: InteractionState) =>
      step(state, {
        type: 'validation-failed',
        diagnostic: refusal,
        value: 12
      });
    expect(failedWithHand(preview(keypad(selected)))).toBe(true);
    expect(failedWithHand(preview(typedRefusal))).toBe(true);
    expect(failedWithHand(refusedFrame(typedRefusal, 11))).toBe(true);
  });

  it('arms Line for a new sketch and Select for a re-opened one (I36)', () => {
    const fresh = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    expect(fresh.mode === 'sketch' && fresh.session.tool).toBe('line');
    const reopened = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane,
      sketchId: 'sketch_1'
    });
    expect(reopened.mode === 'sketch' && reopened.session.tool).toBe('select');
  });

  it('ignores 3D selection while sketching', () => {
    const sketching = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane
    });
    const after = interactionReducer(sketching, {
      type: 'select-face',
      target: face()
    });
    expect(after).toBe(sketching);
    const afterRegion = interactionReducer(sketching, {
      type: 'select-region',
      target: region
    });
    expect(afterRegion).toBe(sketching);
  });

  it('tracks the sketch session lifecycle', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    expect(state.mode === 'sketch' && state.session.sketchId).toBeNull();
    state = interactionReducer(state, {
      type: 'sketch-created',
      sketchId: 'sketch_9'
    });
    expect(state.mode === 'sketch' && state.session.sketchId).toBe('sketch_9');
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'circle' });
    expect(state.mode === 'sketch' && state.session.tool).toBe('circle');
    expect(state.mode === 'sketch' && state.session.circleMode).toBe(
      'center-radius'
    );
    state = interactionReducer(state, {
      type: 'sketch-circle-mode',
      mode: 'three-point'
    });
    expect(state.mode === 'sketch' && state.session.circleMode).toBe(
      'three-point'
    );
    expect(state.mode === 'sketch' && state.session.tool).toBe('circle');
    state = interactionReducer(state, { type: 'exit-sketch' });
    expect(state).toEqual(IDLE);
  });

  it('arms the rectangle by type and keeps the polygon’s side count as a setting', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-rectangle-mode',
      mode: 'three-point'
    });
    expect(state.mode === 'sketch' && state.session.tool).toBe('rectangle');
    expect(state.mode === 'sketch' && state.session.rectangleMode).toBe(
      'three-point'
    );
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'polygon' });
    state = interactionReducer(state, {
      type: 'sketch-drawing',
      drawing: true
    });
    state = interactionReducer(state, {
      type: 'sketch-polygon-sides',
      sides: 8
    });
    // A side count never ends the polygon being drawn.
    expect(state.mode === 'sketch' && state.session.drawing).toBe(true);
    expect(state.mode === 'sketch' && state.session.polygonSides).toBe(8);
    expect(state.mode === 'sketch' && state.session.tool).toBe('polygon');
  });

  it('arms the ellipse and spline tools by curve type (I01)', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'spline' });
    expect(state.mode === 'sketch' && state.session.tool).toBe('spline');
    expect(state.mode === 'sketch' && state.session.curveMode).toBe(
      'fit-spline'
    );
    state = interactionReducer(state, {
      type: 'sketch-curve-mode',
      mode: 'elliptical-arc'
    });
    expect(state.mode === 'sketch' && state.session.tool).toBe('ellipse');
    expect(state.mode === 'sketch' && state.session.curveMode).toBe(
      'elliptical-arc'
    );
    // Re-arming the ellipse keeps its type; the spline falls back to fit.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'ellipse' });
    expect(state.mode === 'sketch' && state.session.curveMode).toBe(
      'elliptical-arc'
    );
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'spline' });
    expect(state.mode === 'sketch' && state.session.curveMode).toBe(
      'fit-spline'
    );
    expect(nextSketchCurveMode('fit-spline')).toBe('control-spline');
    expect(nextSketchCurveMode('control-spline')).toBe('fit-spline');
    expect(nextSketchCurveMode('ellipse')).toBe('elliptical-arc');
    expect(sketchCurveModeFor('ellipse', 'control-spline')).toBe('ellipse');
    expect(SKETCH_CURVE_MODES.map(sketchCurveModeTool)).toEqual([
      'ellipse',
      'ellipse',
      'spline',
      'spline'
    ]);
  });

  it("keeps Offset's settings without disarming it or dropping a pick", () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-edit-tool',
      kind: 'offset'
    });
    state = interactionReducer(state, {
      type: 'sketch-modify-options',
      options: { join: 'round', chain: false }
    });
    expect(state.mode === 'sketch' && state.session.pendingEdit).toEqual({
      kind: 'offset',
      picks: []
    });
    // A setting of the tool: it outlives this arming.
    state = interactionReducer(state, { type: 'sketch-edit-tool', kind: null });
    expect(state.mode === 'sketch' && state.session.modifyOptions).toEqual({
      join: 'round',
      chain: false
    });
  });

  it('tells a tool taken up from one put down, whose value may be opening', () => {
    const takesUp: InteractionEvent[] = [
      { type: 'sketch-tool', tool: 'line' },
      // Chosen again it is still a choice: nothing else is left open.
      { type: 'sketch-tool', tool: 'select' },
      { type: 'sketch-circle-mode', mode: 'three-point' },
      { type: 'sketch-project-mode', mode: 'linked' },
      { type: 'sketch-edit-tool', kind: 'trim' },
      { type: 'sketch-constraint-tool', kind: 'parallel' }
    ];
    expect(takesUp.map(choosesSketchTool)).toEqual(takesUp.map(() => true));
    const leaves: InteractionEvent[] = [
      // How Offset's picks end as its value opens.
      { type: 'sketch-edit-tool', kind: null },
      { type: 'sketch-constraint-tool', kind: null },
      {
        type: 'sketch-modify-options',
        options: { join: 'round', chain: true }
      },
      { type: 'keypad-close' },
      { type: 'sketch-select-object', objectId: null }
    ];
    expect(leaves.map(choosesSketchTool)).toEqual(leaves.map(() => false));
  });

  it('arms Project with its linked or unlinked choice, which outlives the tool (I01)', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'ent_a'
    });
    state = interactionReducer(state, {
      type: 'sketch-project-mode',
      mode: 'unlinked'
    });
    expect(state.mode === 'sketch' && state.session).toMatchObject({
      tool: 'project',
      projectMode: 'unlinked',
      selectedObjectId: null,
      pendingEdit: null
    });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    expect(state.mode === 'sketch' && state.session).toMatchObject({
      tool: 'line',
      projectMode: 'unlinked'
    });
  });

  it('holds a projection re-pick only while Project is armed linked (I01)', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    expect(projectionRepickHolds(state)).toBe(false);
    // Re-pick arms Project in Linked, the only mode a re-pick commits.
    state = interactionReducer(state, {
      type: 'sketch-project-mode',
      mode: 'linked'
    });
    expect(projectionRepickHolds(state)).toBe(true);
    // The project key on Project steps to Unlinked through the same event
    // as the strip: the re-pick must not survive it, or the next pick would
    // rewrite the existing entity's source while the strip shows Unlinked.
    state = interactionReducer(state, {
      type: 'sketch-project-mode',
      mode: 'unlinked'
    });
    expect(state.mode === 'sketch' && state.session.tool).toBe('project');
    expect(projectionRepickHolds(state)).toBe(false);
    state = interactionReducer(state, {
      type: 'sketch-project-mode',
      mode: 'linked'
    });
    expect(projectionRepickHolds(state)).toBe(true);
    // Leaving the tool disarms it too.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    expect(projectionRepickHolds(state)).toBe(false);
  });

  it('steps the circle type in the strip order, wrapping round', () => {
    expect(nextSketchCircleMode('center-radius')).toBe('two-point-diameter');
    expect(nextSketchCircleMode('two-point-diameter')).toBe('three-point');
    expect(nextSketchCircleMode('three-point')).toBe('center-radius');
  });

  it('collects constraint picks and clears them on tool changes', () => {
    let state = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane
    });
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'parallel'
    });
    expect(state.mode === 'sketch' && state.session.tool).toBe('select');
    expect(state.mode === 'sketch' && state.session.pendingConstraint).toEqual({
      kind: 'parallel',
      picks: []
    });
    state = interactionReducer(state, {
      type: 'sketch-constraint-pick',
      pick: { kind: 'object', objectId: 'ent_a' }
    });
    expect(
      state.mode === 'sketch' && state.session.pendingConstraint?.picks
    ).toEqual([{ kind: 'object', objectId: 'ent_a' }]);
    // Arming a drawing tool abandons the pick sequence.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    expect(
      state.mode === 'sketch' && state.session.pendingConstraint
    ).toBeNull();
    // Picks without an armed tool are ignored.
    const untouched = interactionReducer(state, {
      type: 'sketch-constraint-pick',
      pick: { kind: 'object', objectId: 'ent_b' }
    });
    expect(untouched).toBe(state);
  });

  it('collects modify picks, and the two armed tools exclude each other', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'parallel'
    });
    state = interactionReducer(state, {
      type: 'sketch-edit-tool',
      kind: 'fillet'
    });
    expect(state.mode === 'sketch' && state.session.tool).toBe('select');
    expect(
      state.mode === 'sketch' && state.session.pendingConstraint
    ).toBeNull();
    expect(state.mode === 'sketch' && state.session.pendingEdit).toEqual({
      kind: 'fillet',
      picks: []
    });
    state = interactionReducer(state, {
      type: 'sketch-edit-pick',
      objectId: 'ent_a'
    });
    expect(state.mode === 'sketch' && state.session.pendingEdit?.picks).toEqual(
      ['ent_a']
    );
    // Arming a constraint tool abandons the modify sequence, and vice versa.
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'parallel'
    });
    expect(state.mode === 'sketch' && state.session.pendingEdit).toBeNull();
    const untouched = interactionReducer(state, {
      type: 'sketch-edit-pick',
      objectId: 'ent_b'
    });
    expect(untouched).toBe(state);
  });
});

describe('armed pick tools', () => {
  // App retires the armed tool's instruction when this turns false, so every
  // way of putting the tool down has to read as disarmed here.
  const sketch = interactionReducer(IDLE, { type: 'enter-sketch', plane });
  const vertical = interactionReducer(sketch, {
    type: 'sketch-constraint-tool',
    kind: 'vertical'
  });
  const fillet = interactionReducer(sketch, {
    type: 'sketch-edit-tool',
    kind: 'fillet'
  });

  it('reads armed while a relation or modify tool waits for picks', () => {
    expect(sketchPickArmed(sketch)).toBe(false);
    expect(sketchPickArmed(vertical)).toBe(true);
    expect(sketchPickArmed(fillet)).toBe(true);
    // A pick on the way keeps it armed.
    expect(
      sketchPickArmed(
        interactionReducer(fillet, { type: 'sketch-edit-pick', objectId: 'a' })
      )
    ).toBe(true);
    expect(sketchPickArmed(IDLE)).toBe(false);
  });

  it('reads disarmed after Escape, another tool, or the tool clicked off', () => {
    for (const armed of [vertical, fillet]) {
      expect(
        sketchPickArmed(interactionReducer(armed, { type: 'escape' }))
      ).toBe(false);
      expect(
        sketchPickArmed(
          interactionReducer(armed, { type: 'sketch-tool', tool: 'line' })
        )
      ).toBe(false);
      expect(
        sketchPickArmed(interactionReducer(armed, { type: 'exit-sketch' }))
      ).toBe(false);
    }
    expect(
      sketchPickArmed(
        interactionReducer(vertical, {
          type: 'sketch-constraint-tool',
          kind: null
        })
      )
    ).toBe(false);
    expect(
      sketchPickArmed(
        interactionReducer(fillet, { type: 'sketch-edit-tool', kind: null })
      )
    ).toBe(false);
  });
});

describe('text tool composing', () => {
  const composing = () =>
    interactionReducer(
      interactionReducer(IDLE, { type: 'enter-sketch', plane }),
      {
        type: 'sketch-tool',
        tool: 'text'
      }
    );

  it('opens the card with an empty draft the moment the tool arms', () => {
    const state = composing();
    expect(state.mode === 'sketch' && state.session.tool).toBe('text');
    expect(composingTextDraft(state)).toEqual({
      text: '',
      fontFamily: 'open-sans',
      fontStyle: 'regular',
      size: 10,
      align: 'left'
    });
  });

  it('takes each edit into the draft without touching the rest', () => {
    let state = composing();
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { text: 'B' }
    });
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { text: 'Boa', fontStyle: 'bold' }
    });
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { size: 8, align: 'center' }
    });
    expect(composingTextDraft(state)).toEqual({
      text: 'Boa',
      fontFamily: 'open-sans',
      fontStyle: 'bold',
      size: 8,
      align: 'center'
    });
    // Pressing T again keeps what is being typed.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'text' });
    expect(composingTextDraft(state)?.text).toBe('Boa');
  });

  it('a text started from a face pick is pinned there and centred', () => {
    const sketching = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    let state = interactionReducer(sketching, {
      type: 'sketch-tool',
      tool: 'text',
      textAnchor: { x: 12, y: -4 }
    });
    expect(composingTextDraft(state)).toMatchObject({
      text: '',
      align: 'center',
      anchor: { x: 12, y: -4 }
    });
    // Typing keeps the pin; T again keeps the draft, pin and all.
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { text: 'Boa' }
    });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'text' });
    expect(composingTextDraft(state)).toMatchObject({
      text: 'Boa',
      anchor: { x: 12, y: -4 }
    });
    // A plain T starts the usual unpinned, left-aligned draft.
    expect(
      composingTextDraft(
        interactionReducer(sketching, { type: 'sketch-tool', tool: 'text' })
      )
    ).not.toHaveProperty('anchor');
  });

  it('ignores draft edits when no card is open', () => {
    const sketching = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    expect(
      interactionReducer(sketching, {
        type: 'sketch-text-draft',
        patch: { text: 'stray' }
      })
    ).toBe(sketching);
    expect(
      interactionReducer(IDLE, {
        type: 'sketch-text-draft',
        patch: { text: 'stray' }
      })
    ).toBe(IDLE);
  });

  it('Escape closes the card, drops the draft and keeps the sketch', () => {
    let state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Boa' }
    });
    expect(escapeTarget(state)).toBe('exit-drawing-tool');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode).toBe('sketch');
    expect(state.mode === 'sketch' && state.session.tool).toBe('select');
    expect(state.mode === 'sketch' && state.session.textDraft).toBeNull();
    expect(composingTextDraft(state)).toBeNull();
    // The next T starts over rather than reviving the abandoned string.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'text' });
    expect(composingTextDraft(state)?.text).toBe('');
  });

  it('another tool ends the composition', () => {
    let state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Boa' }
    });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    expect(composingTextDraft(state)).toBeNull();
    // A constraint tool lands on Select: the draft no longer reads as live
    // even though that route does not clear it.
    state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Boa' }
    });
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'horizontal'
    });
    expect(composingTextDraft(state)).toBeNull();
  });

  it('an unresolved size makes the draft unplaceable until it resolves', () => {
    let state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Boa', size: 'h' }
    });
    const draft = () => composingTextDraft(state);
    // What the plane click asks, with the parameter scope as it is now.
    expect(textDraftPlaceable(draft(), { h: 8 })).toBe(true);
    // `h` changes to 0 in the Parameters panel; the card is not touched and
    // the draft is the same, but a click now places nothing.
    expect(textDraftPlaceable(draft(), { h: 0 })).toBe(false);
    // Or `h` is deleted and the expression no longer resolves at all.
    expect(textDraftPlaceable(draft(), {})).toBe(false);
    // The card typing 0 into Em size writes it to the draft.
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { size: 0 }
    });
    expect(textDraftPlaceable(draft(), { h: 8 })).toBe(false);
    state = interactionReducer(state, {
      type: 'sketch-text-draft',
      patch: { size: 12 }
    });
    expect(textDraftPlaceable(draft(), {})).toBe(true);
  });

  it('holds off the tool letters while composing, so they cannot discard the draft', () => {
    let state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Bo' }
    });
    // The workspace's key handler: a tool letter dispatches only when the
    // keys are not suspended. Before the card mounts, or with focus off its
    // field, these letters would otherwise switch tools.
    for (const tool of [
      'select',
      'line',
      'arc',
      'circle',
      'rectangle'
    ] as const) {
      if (!sketchToolKeysSuspended(state)) {
        state = interactionReducer(state, { type: 'sketch-tool', tool });
      }
    }
    expect(state.mode === 'sketch' && state.session.tool).toBe('text');
    expect(composingTextDraft(state)?.text).toBe('Bo');
    // Outside a composition the letters work as before.
    const drawing = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    expect(sketchToolKeysSuspended(drawing)).toBe(false);
    // Escape still leaves the text tool, and the keys come back.
    state = interactionReducer(state, { type: 'escape' });
    expect(sketchToolKeysSuspended(state)).toBe(false);
  });

  it('places exactly the typed object, then hands over to Select', () => {
    let state = interactionReducer(composing(), {
      type: 'sketch-text-draft',
      patch: { text: 'Boa', size: 8 }
    });
    const draft = composingTextDraft(state)!;
    const placed = textObjectFromPoint({ x: 12, y: -3 }, draft);
    expect(placed).toEqual({
      objectKind: 'text',
      text: 'Boa',
      fontFamily: 'open-sans',
      fontStyle: 'regular',
      size: 8,
      x: 12,
      y: -3
    });
    // The workspace commits it, then selects the new object for the editor.
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'select' });
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'ent_text'
    });
    expect(state.mode === 'sketch' && state.session.selectedObjectId).toBe(
      'ent_text'
    );
    expect(composingTextDraft(state)).toBeNull();
  });
});

describe('escape chain', () => {
  it('closes exact entry, then clears everything in one more press', () => {
    let state: InteractionState = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'drag-engage' });
    state = interactionReducer(state, { type: 'keypad-open' });

    expect(escapeTarget(state)).toBe('close-keypad');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'face' && state.phase).toBe('armed');

    expect(escapeTarget(state)).toBe('clear-selection');
    state = interactionReducer(state, { type: 'escape' });
    expect(state).toEqual(IDLE);
    expect(escapeTarget(state)).toBe('none');
  });

  it('returns to idle in one press from any settled operation phase', () => {
    // Outside a sketch there is no ladder to count: armed and failed alike
    // go straight to nothing selected, for every kind of command.
    const settled: InteractionState[] = [];
    const armedFace = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    settled.push(armedFace);
    settled.push(
      interactionReducer(
        interactionReducer(armedFace, { type: 'validation-start', value: -10 }),
        {
          type: 'validation-failed',
          diagnostic: { message: 'Offset removes the face.' }
        }
      )
    );
    const armedEdges = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    settled.push(armedEdges);
    settled.push(
      interactionReducer(armedEdges, {
        type: 'validation-failed',
        diagnostic: { message: 'Radius too large.' },
        value: 40
      })
    );
    const armedRegion = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    settled.push(armedRegion);
    for (const state of settled) {
      expect(isOperationState(state), JSON.stringify(state)).toBe(true);
      expect(escapeTarget(state), JSON.stringify(state)).toBe(
        'clear-selection'
      );
      expect(interactionReducer(state, { type: 'escape' })).toEqual(IDLE);
    }
  });

  it('retakes a validating offset or radius handle from the value let go at', () => {
    for (const target of [
      face(),
      face({ surfaceType: 'cylindrical', radius: 4 })
    ]) {
      let state = interactionReducer(IDLE, { type: 'select-face', target });
      state = interactionReducer(state, { type: 'drag-engage' });
      state = interactionReducer(state, { type: 'drag-release' });
      state = interactionReducer(state, { type: 'validation-start', value: 6 });
      // An ordinary engage still waits for the validation to answer.
      expect(interactionReducer(state, { type: 'drag-engage' })).toBe(state);
      const retaken = interactionReducer(state, { type: 'drag-retake' });
      expect(retaken).toMatchObject({
        mode: 'face',
        target,
        phase: 'dragging',
        lastValue: 6,
        error: null
      });
      // The engage the viewport sends next changes nothing more.
      expect(interactionReducer(retaken, { type: 'drag-engage' })).toEqual(
        retaken
      );
    }
  });

  it('retakes nothing that is not a validating face handle', () => {
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(interactionReducer(armed, { type: 'drag-retake' })).toBe(armed);
    expect(interactionReducer(IDLE, { type: 'drag-retake' })).toBe(IDLE);
  });

  it('cancels a held drag in place, forgetting its value and refusal', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'drag-engage' });
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'Offset removes the face.' },
      value: -10
    });
    state = interactionReducer(state, { type: 'recover' });
    state = interactionReducer(state, { type: 'drag-engage' });
    expect(state.mode === 'face' && state.lastValue).toBe(-10);

    expect(escapeTarget(state)).toBe('cancel-drag');
    state = interactionReducer(state, { type: 'escape' });
    // Clean armed: no value to re-arm the handle at, no error on the card.
    expect(state).toMatchObject({
      mode: 'face',
      phase: 'armed',
      lastValue: null,
      error: null
    });
  });

  it('resets a cancelled value without touching a validation in flight', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'Radius too large.' },
      value: 40
    });
    state = interactionReducer(state, { type: 'reset-value' });
    expect(state).toMatchObject({
      mode: 'edges',
      phase: 'armed',
      lastValue: null,
      error: null
    });
    const validating = interactionReducer(state, {
      type: 'validation-start',
      value: 3
    });
    expect(interactionReducer(validating, { type: 'reset-value' })).toBe(
      validating
    );
    expect(interactionReducer(IDLE, { type: 'reset-value' })).toBe(IDLE);
  });

  it('re-arms a cancelled check, and leaves anything else alone', () => {
    const armed = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    const validating = interactionReducer(armed, {
      type: 'validation-start',
      value: 3,
      typed: true
    });
    const cancelled = interactionReducer(validating, {
      type: 'validation-cancelled'
    });
    expect(cancelled).toMatchObject({
      mode: 'edges',
      phase: 'armed',
      lastValue: null,
      error: null
    });
    expect(cancelled).not.toHaveProperty('typed');
    // A check that already answered is not taken back by a late cancel.
    const failed = interactionReducer(validating, {
      type: 'validation-failed',
      diagnostic: { message: 'Radius too large.' },
      value: 3
    });
    expect(interactionReducer(failed, { type: 'validation-cancelled' })).toBe(
      failed
    );
    expect(interactionReducer(IDLE, { type: 'validation-cancelled' })).toBe(
      IDLE
    );
  });

  it('ends the drawing chain before exiting sketch mode', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-drawing',
      drawing: true
    });
    expect(escapeTarget(state)).toBe('end-drawing');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'sketch' && state.session.drawing).toBe(false);
    expect(escapeTarget(state)).toBe('exit-drawing-tool');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'sketch' && state.session.tool).toBe('select');
    expect(escapeTarget(state)).toBe('exit-sketch');
    state = interactionReducer(state, { type: 'escape' });
    expect(state).toEqual(IDLE);
  });

  it('exits an armed drawing tool before leaving the sketch', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'circle' });

    expect(escapeTarget(state)).toBe('exit-drawing-tool');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'sketch' && state.session.tool).toBe('select');
    expect(escapeTarget(state)).toBe('exit-sketch');
  });

  it('cancels a modify pick sequence before anything exits the sketch', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-edit-tool',
      kind: 'chamfer'
    });
    state = interactionReducer(state, {
      type: 'sketch-edit-pick',
      objectId: 'ent_a'
    });

    expect(escapeTarget(state)).toBe('cancel-edit');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'sketch' && state.session.pendingEdit).toBeNull();
    expect(escapeTarget(state)).toBe('exit-sketch');
  });

  it('cancels a constraint pick sequence before anything exits the sketch', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'coincident'
    });
    state = interactionReducer(state, {
      type: 'sketch-constraint-pick',
      pick: { kind: 'point', objectId: 'ent_a', point: 'end' }
    });
    expect(escapeTarget(state)).toBe('cancel-constraint');
    state = interactionReducer(state, { type: 'escape' });
    expect(
      state.mode === 'sketch' && state.session.pendingConstraint
    ).toBeNull();
    expect(state.mode).toBe('sketch');
    expect(escapeTarget(state)).toBe('exit-sketch');
  });

  it('clears an entity selection before exiting sketch mode', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'entity_1'
    });
    expect(escapeTarget(state)).toBe('clear-sketch-selection');
    state = interactionReducer(state, { type: 'escape' });
    expect(
      state.mode === 'sketch' && state.session.selectedObjectId
    ).toBeNull();
    expect(escapeTarget(state)).toBe('exit-sketch');
  });

  it('selects a relation from its glyph beside the entity selection, and clears both in one press', () => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'entity_1'
    });
    state = interactionReducer(state, {
      type: 'sketch-constraint-tool',
      kind: 'parallel'
    });
    state = interactionReducer(state, {
      type: 'sketch-select-constraint',
      constraintId: 'cons_1'
    });
    if (state.mode !== 'sketch') throw new Error('expected sketch mode');
    expect(state.session.selectedConstraintId).toBe('cons_1');
    // The entity whose glyphs were showing stays selected; the armed pick
    // tool gives way to Select.
    expect(state.session.selectedObjectId).toBe('entity_1');
    expect(state.session.pendingConstraint).toBeNull();
    expect(state.session.tool).toBe('select');
    expect(escapeTarget(state)).toBe('clear-sketch-selection');
    state = interactionReducer(state, { type: 'escape' });
    if (state.mode !== 'sketch') throw new Error('expected sketch mode');
    expect(state.session.selectedConstraintId).toBeNull();
    expect(state.session.selectedObjectId).toBeNull();
    expect(escapeTarget(state)).toBe('exit-sketch');
  });

  it('drops a glyph-picked relation when an entity, a tool or a pick tool is chosen', () => {
    const picked = () => {
      const entered = interactionReducer(IDLE, { type: 'enter-sketch', plane });
      return interactionReducer(entered, {
        type: 'sketch-select-constraint',
        constraintId: 'cons_1'
      });
    };
    const constraintOf = (state: ReturnType<typeof picked>) =>
      state.mode === 'sketch'
        ? (state.session.selectedConstraintId ?? null)
        : 'not sketch';
    expect(
      constraintOf(
        interactionReducer(picked(), {
          type: 'sketch-select-object',
          objectId: 'entity_2'
        })
      )
    ).toBeNull();
    expect(
      constraintOf(
        interactionReducer(picked(), { type: 'sketch-tool', tool: 'line' })
      )
    ).toBeNull();
    expect(
      constraintOf(
        interactionReducer(picked(), {
          type: 'sketch-constraint-tool',
          kind: 'equal'
        })
      )
    ).toBeNull();
    expect(
      constraintOf(
        interactionReducer(picked(), {
          type: 'sketch-circle-mode',
          mode: 'three-point'
        })
      )
    ).toBeNull();
    // Outside a sketch there is no relation to pick.
    expect(
      interactionReducer(IDLE, {
        type: 'sketch-select-constraint',
        constraintId: 'cons_1'
      })
    ).toBe(IDLE);
  });

  it('keeps validating face operations locked, then clears a refusal in one press', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, {
      type: 'validation-start',
      value: 24
    });
    expect(escapeTarget(state)).toBe('none');
    expect(interactionReducer(state, { type: 'escape' })).toBe(state);
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'Self-intersection.' }
    });
    // A refusal is not a rung of its own: the failed card, its value and
    // the selection all go with the one press.
    expect(escapeTarget(state)).toBe('clear-selection');
    expect(interactionReducer(state, { type: 'escape' })).toEqual(IDLE);
  });

  it('lets a region extrude be dropped mid-validation', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, { type: 'validation-start', value: 5 });
    expect(escapeTarget(state)).toBe('clear-selection');
    expect(interactionReducer(state, { type: 'escape' })).toEqual(IDLE);
  });
});

describe('toolCardFor', () => {
  it.each(['diameter', 'radius'] as const)(
    'matches a hole’s %s control in its help text',
    (mode) => {
      const state = interactionReducer(IDLE, {
        type: 'select-face',
        target: face({
          surfaceType: 'cylindrical',
          radius: 4,
          diameter: 8,
          featureType: 'through-hole',
          concavity: 'hole'
        })
      });
      const card = toolCardFor(state, mode);
      expect(card?.title).toBe('Resize Hole');
      expect(card?.hint).toBe(
        `Drag the radial handle or click the value to set the ${mode}.`
      );
    }
  );

  it('names a far-cap offset after the extrude it edits', () => {
    const state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ extrudeFeatureId: 'feature_boss' })
    });
    expect(state.mode === 'face' && state.op).toBe('offset-face');
    const card = toolCardFor(state);
    expect(card?.title).toBe('Extrude');
    expect(card?.icon).toBe('extrude');
    expect(card?.hint).toMatch(/depth/);
    expect(
      toolCardFor(
        interactionReducer(IDLE, { type: 'select-face', target: face() })
      )?.title
    ).toBe('Offset Face');
  });

  it('describes each mode', () => {
    expect(toolCardFor(IDLE)).toBeNull();
    const faceCard = toolCardFor(
      interactionReducer(IDLE, { type: 'select-face', target: face() })
    );
    expect(faceCard?.title).toBe('Offset Face');
    expect(faceCard?.hint).toContain('Space views it head-on');
    expect(faceCard?.actions?.map((action) => action.label)).toEqual([
      'Offset Face',
      'Sketch'
    ]);
    expect(faceCard?.actions?.every((action) => action.enabled)).toBe(true);
    const holeCard = toolCardFor(
      interactionReducer(IDLE, {
        type: 'select-face',
        target: face({ surfaceType: 'cylindrical', radius: 4 })
      })
    );
    // A bare cylindrical face is neither a hole nor a boss, so it is named
    // for what it is rather than for the parameter that defines it.
    expect(holeCard?.title).toBe('Resize Cylinder');
    expect(holeCard?.hint).toContain('diameter');
    let edges = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(1),
      additive: false
    });
    expect(
      toolCardFor(edges)?.actions?.find((action) => action.active)?.id
    ).toBe('fillet');
    edges = interactionReducer(edges, { type: 'toggle-edge-op' });
    expect(toolCardFor(edges)?.title).toBe('Chamfer');
    expect(
      toolCardFor(
        interactionReducer(IDLE, { type: 'select-region', target: region })
      )?.title
    ).toBe('Extrude');
  });

  it('discloses geometry-only anchoring without lengthening the live hint', () => {
    const hashOnly = toolCardFor(
      interactionReducer(IDLE, {
        type: 'select-face',
        target: face({ reference: undefined })
      })
    );
    expect(hashOnly?.hint).not.toContain(UNSTABLE_FACE_OFFSET_REASON);
    expect(hashOnly?.badge).toEqual({
      label: 'Geometry-anchored',
      detail: UNSTABLE_FACE_OFFSET_REASON
    });
    expect(
      hashOnly?.actions?.find((action) => action.id === 'offset-face')?.note
    ).toBe(UNSTABLE_FACE_OFFSET_REASON);

    const referenced = toolCardFor(
      interactionReducer(IDLE, { type: 'select-face', target: face() })
    );
    expect(referenced?.hint).not.toContain(UNSTABLE_FACE_OFFSET_REASON);
    expect(referenced?.badge).toBeUndefined();
    expect(referenced?.hint).toContain('Space views it head-on');
  });

  it('keeps sketch offered on a hash-only planar face and says how it will be placed', () => {
    const card = toolCardFor(
      interactionReducer(IDLE, {
        type: 'select-face',
        target: face({ reference: undefined })
      })
    );
    const sketch = card?.actions?.find(
      (action) => action.id === 'sketch-on-face'
    );
    expect(sketch).toMatchObject({ enabled: true });
    expect(sketch?.disabledReason).toBeUndefined();
    // Compare against the constant, not a phrase from it: the wording is
    // user-facing copy and has already been rewritten once underneath these
    // assertions.
    expect(sketch?.note).toBe(UNSTABLE_FACE_SKETCH_REASON);
  });
});

describe('command session', () => {
  const cylinderFace = face({
    surfaceType: 'cylindrical',
    radius: 7.5,
    concavity: 'hole',
    axisStart: [0, 0, 0],
    axisEnd: [0, 0, 10],
    featureType: 'through-hole',
    diameter: 15
  });

  const states: InteractionState[] = [
    interactionReducer(IDLE, { type: 'select-face', target: face() }),
    interactionReducer(IDLE, { type: 'select-face', target: cylinderFace }),
    interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(11),
      additive: false
    }),
    interactionReducer(
      interactionReducer(IDLE, {
        type: 'select-edge',
        selection: edge(11),
        additive: false
      }),
      { type: 'toggle-edge-op' }
    ),
    interactionReducer(IDLE, { type: 'select-region', target: region })
  ];

  it('gives every surface the same name for the running command', () => {
    // The acceptance criterion the recorded defect broke: one command, one
    // name, wherever it is shown. Both readers derive from one identity, so a
    // new command cannot be added to only one of them.
    for (const state of states) {
      expect(commandSessionFor(state)?.title).toBe(toolCardFor(state)?.title);
    }
    expect(states.map((state) => commandSessionFor(state)?.title)).toEqual([
      'Offset Face',
      'Resize Hole',
      'Fillet',
      'Chamfer',
      'Extrude'
    ]);
  });

  it('has no session while nothing is selected', () => {
    expect(commandSessionFor(IDLE)).toBeNull();
    expect(toolCardFor(IDLE)).toBeNull();
  });

  it('reports what the command is acting on', () => {
    const twoEdges = interactionReducer(
      interactionReducer(IDLE, {
        type: 'select-edge',
        selection: edge(11),
        additive: false
      }),
      { type: 'select-edge', selection: edge(12), additive: true }
    );
    expect(commandSessionFor(twoEdges)?.target).toEqual({
      kind: 'edges',
      count: 2
    });
  });

  it('carries the rejection the command must show, and drops it on re-arm', () => {
    const armed = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(11),
      additive: false
    });
    const failed = interactionReducer(armed, {
      type: 'validation-failed',
      diagnostic: { message: 'Fillet could not be created.' },
      value: 4.8
    });
    expect(commandSessionFor(failed)).toMatchObject({
      phase: 'failed',
      error: { message: 'Fillet could not be created.' }
    });
    // A stale diagnostic beside a value that has since moved is the failure
    // this clears: dragging again re-arms the command and the message goes.
    const dragging = interactionReducer(failed, { type: 'drag-engage' });
    expect(commandSessionFor(dragging)).toMatchObject({
      phase: 'dragging',
      error: null
    });
  });

  it('has no value lifecycle in a sketch session', () => {
    const sketching = interactionReducer(IDLE, {
      type: 'enter-sketch',
      plane
    });
    expect(commandSessionFor(sketching)).toMatchObject({
      id: 'sketch',
      phase: null,
      error: null
    });
  });
});

describe('radialFaceOperationName', () => {
  it('names the object being resized, not the kernel parameter', () => {
    // The command used to be "Resize Cylinder Radius" while its own value was
    // labelled Diameter. Naming the object leaves nothing to disagree with.
    expect(
      radialFaceOperationName(
        face({
          surfaceType: 'cylindrical',
          radius: 4,
          featureType: 'through-hole'
        })
      )
    ).toBe('Resize Hole');
    expect(
      radialFaceOperationName(
        face({ surfaceType: 'cylindrical', radius: 4, concavity: 'hole' })
      )
    ).toBe('Resize Hole');
    // `concavity` is read off the surface normal, so a plain cylinder's outer
    // wall reports 'boss' exactly like a raised boss does. Both are cylinders.
    expect(
      radialFaceOperationName(
        face({ surfaceType: 'cylindrical', radius: 4, concavity: 'boss' })
      )
    ).toBe('Resize Cylinder');
    expect(
      radialFaceOperationName(face({ surfaceType: 'cylindrical', radius: 4 }))
    ).toBe('Resize Cylinder');
  });
});

describe('extrusion intent lifecycle', () => {
  it('keeps an explicit Cut while adding profiles and retrying, then resets for a different sketch', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'set-extrude-choice',
      choice: { operation: 'cut' }
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: { ...region, regionFingerprint: 12345 }
    });
    expect(state).toMatchObject({ extrudeChoice: { operation: 'cut' } });
    state = interactionReducer(state, { type: 'validation-start', value: -8 });
    expect(
      interactionReducer(state, {
        type: 'set-extrude-choice',
        choice: { operation: 'add' }
      })
    ).toBe(state);
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'No intersection' }
    });
    state = interactionReducer(state, { type: 'recover' });
    expect(state).toMatchObject({
      extrudeChoice: { operation: 'cut' },
      lastValue: -8
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: { ...region, sketchId: 'another-sketch' }
    });
    expect(state).not.toHaveProperty('extrudeChoice');
  });
});

describe('sketch object move', () => {
  const selected = (objectId = 'circle_1'): InteractionState => {
    let state = interactionReducer(IDLE, { type: 'enter-sketch', plane });
    state = interactionReducer(state, {
      type: 'sketch-created',
      sketchId: 's'
    });
    return interactionReducer(state, {
      type: 'sketch-select-object',
      objectId
    });
  };
  const moving = (state: InteractionState) =>
    state.mode === 'sketch' ? state.session.moving : undefined;

  it('starts on the selected object under Select', () => {
    const state = interactionReducer(selected(), {
      type: 'sketch-move-start',
      objectId: 'circle_1',
      handle: 'translate'
    });
    expect(moving(state)).toEqual({
      objectId: 'circle_1',
      handle: 'translate'
    });
    expect(escapeTarget(state)).toBe('cancel-move');
    expect(toolCardFor(state)?.hint).toMatch(/^Release to place/);
    expect(commandPrompt(state)?.escape).toBe('cancels the move');
  });

  it('a press off the selected object changes nothing', () => {
    const base = selected();
    // Another object, no selection, a drawing tool, an armed pick tool and a
    // chain in flight all keep the press meaning what it meant before.
    const refusals: InteractionState[] = [
      interactionReducer(base, {
        type: 'sketch-select-object',
        objectId: null
      }),
      interactionReducer(base, { type: 'sketch-tool', tool: 'circle' }),
      interactionReducer(base, {
        type: 'sketch-constraint-tool',
        kind: 'coincident'
      }),
      interactionReducer(base, { type: 'sketch-edit-tool', kind: 'fillet' }),
      interactionReducer(base, { type: 'sketch-drawing', drawing: true }),
      interactionReducer(IDLE, { type: 'select-region', target: region }),
      IDLE
    ];
    for (const state of refusals) {
      expect(
        interactionReducer(state, {
          type: 'sketch-move-start',
          objectId: 'circle_1',
          handle: 'translate'
        }),
        JSON.stringify(state)
      ).toBe(state);
    }
    expect(
      interactionReducer(base, {
        type: 'sketch-move-start',
        objectId: 'another_object',
        handle: 'translate'
      })
    ).toBe(base);
  });

  it('a move in progress cannot be started twice', () => {
    const started = interactionReducer(selected(), {
      type: 'sketch-move-start',
      objectId: 'circle_1',
      handle: 'rotate'
    });
    expect(
      interactionReducer(started, {
        type: 'sketch-move-start',
        objectId: 'circle_1',
        handle: 'translate'
      })
    ).toBe(started);
    expect(toolCardFor(started)?.hint).toMatch(/^Release to set the rotation/);
  });

  it('commit and cancel both end the move and keep the selection', () => {
    const started = interactionReducer(selected(), {
      type: 'sketch-move-start',
      objectId: 'circle_1',
      handle: 'translate'
    });
    for (const type of ['sketch-move-commit', 'sketch-move-cancel'] as const) {
      const ended = interactionReducer(started, { type });
      expect(moving(ended)).toBeUndefined();
      expect(ended.mode === 'sketch' && ended.session.selectedObjectId).toBe(
        'circle_1'
      );
      expect(ended).toEqual(selected());
    }
    // Ending a move that is not running is a no-op.
    const idle = selected();
    expect(interactionReducer(idle, { type: 'sketch-move-commit' })).toBe(idle);
    expect(interactionReducer(idle, { type: 'sketch-move-cancel' })).toBe(idle);
  });

  it('one Escape cancels the drag only, and the next deselects', () => {
    let state = interactionReducer(selected(), {
      type: 'sketch-move-start',
      objectId: 'circle_1',
      handle: 'translate'
    });
    state = interactionReducer(state, { type: 'escape' });
    expect(moving(state)).toBeUndefined();
    expect(state.mode === 'sketch' && state.session.selectedObjectId).toBe(
      'circle_1'
    );
    expect(escapeTarget(state)).toBe('clear-sketch-selection');
    state = interactionReducer(state, { type: 'escape' });
    expect(state.mode === 'sketch' && state.session.selectedObjectId).toBe(
      null
    );
  });

  it('does not outlive the selection or the Select tool', () => {
    const started = interactionReducer(selected(), {
      type: 'sketch-move-start',
      objectId: 'circle_1',
      handle: 'translate'
    });
    expect(
      moving(
        interactionReducer(started, {
          type: 'sketch-select-object',
          objectId: 'line_2'
        })
      )
    ).toBeUndefined();
    expect(
      moving(interactionReducer(started, { type: 'sketch-tool', tool: 'line' }))
    ).toBeUndefined();
    expect(
      moving(
        interactionReducer(started, {
          type: 'sketch-constraint-tool',
          kind: 'distance'
        })
      )
    ).toBeUndefined();
    expect(interactionReducer(started, { type: 'exit-sketch' })).toEqual(IDLE);
    // Re-selecting the same object keeps the drag it is already under.
    expect(
      moving(
        interactionReducer(started, {
          type: 'sketch-select-object',
          objectId: 'circle_1'
        })
      )
    ).toEqual({ objectId: 'circle_1', handle: 'translate' });
  });
});

describe('multi-region selection', () => {
  const second: RegionTarget = { ...region, regionFingerprint: 43 };
  const third: RegionTarget = { ...region, regionFingerprint: 44 };
  const fingerprints = (state: InteractionState) =>
    state.mode === 'region'
      ? state.targets.map((target) => target.regionFingerprint)
      : [];

  it('gives sweeps to profiles only after an explicit Extrude launch', () => {
    const ordinary = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    expect(ordinary).not.toHaveProperty('boxSelectProfiles');
    const picking = interactionReducer(IDLE, { type: 'pick-extrude-profiles' });
    expect(picking).toEqual({ mode: 'idle', boxSelectProfiles: true });
    expect(interactionReducer(picking, { type: 'escape' })).toBe(IDLE);
    const chosen = interactionReducer(picking, {
      type: 'select-region',
      target: region
    });
    expect(chosen).toMatchObject({ mode: 'region', boxSelectProfiles: true });
    const toggled = interactionReducer(chosen, {
      type: 'select-region',
      target: region,
      additive: true
    });
    expect(toggled).toBe(IDLE);
  });

  it('adds a region on Shift and counts every selected one', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    expect(commandSessionFor(state)?.target).toEqual({
      kind: 'region',
      count: 1
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    expect(fingerprints(state)).toEqual([42, 43]);
    // The newest pick anchors the default arrow and the form.
    expect(state).toMatchObject({ target: { regionFingerprint: 43 } });
    expect(commandSessionFor(state)?.target).toEqual({
      kind: 'region',
      count: 2
    });
    expect(toolCardFor(state)?.hint).toContain('all 2 regions');
  });

  it('removes an already-selected region on Shift, and the last one clears', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    expect(fingerprints(state)).toEqual([42]);
    // The anchor falls back to a region that is still selected.
    expect(state).toMatchObject({ target: { regionFingerprint: 42 } });
    expect(
      interactionReducer(state, {
        type: 'select-region',
        target: region,
        additive: true
      })
    ).toBe(IDLE);
  });

  it('replaces the whole set on a plain click', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: third
    });
    expect(fingerprints(state)).toEqual([44]);
    expect(commandSessionFor(state)?.target.count).toBe(1);
  });

  it('never mixes sketches: Shift on another sketch starts a new set', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: { ...second, sketchId: 'sketch_2' },
      additive: true
    });
    expect(fingerprints(state)).toEqual([43]);
  });

  it('clears every region at once', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    expect(interactionReducer(state, { type: 'clear' })).toBe(IDLE);
    expect(interactionReducer(state, { type: 'escape' })).toBe(IDLE);
  });

  it('expands a text glyph to every region of its entity', () => {
    const glyph = (fingerprint: number): RegionTarget => ({
      ...region,
      regionFingerprint: fingerprint,
      sourceEntityIds: ['text_1']
    });
    const word = [glyph(1), glyph(2), glyph(3)];
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: word[1]!,
      group: word
    });
    expect(fingerprints(state)).toEqual([1, 2, 3]);
    expect(state).toMatchObject({ target: { regionFingerprint: 2 } });
    expect(commandSessionFor(state)?.target.count).toBe(3);
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    expect(fingerprints(state)).toEqual([1, 2, 3, 43]);
    // Shift on any glyph of the word removes the whole word: it cannot be
    // built in part.
    state = interactionReducer(state, {
      type: 'select-region',
      target: word[0]!,
      group: word,
      additive: true
    });
    expect(fingerprints(state)).toEqual([43]);
  });

  it('re-arms the same set when the pick repeats it as a group', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    state = interactionReducer(state, {
      type: 'select-region',
      target: second,
      additive: true
    });
    state = interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: { message: 'No' }
    });
    if (state.mode !== 'region') throw new Error('expected region');
    const rearmed = interactionReducer(state, {
      type: 'select-region',
      target: state.target,
      group: state.targets
    });
    expect(fingerprints(rearmed)).toEqual([42, 43]);
    expect(rearmed).toMatchObject({ phase: 'armed', error: null });
  });
});

describe('operationSelectionKey', () => {
  const selectFace = (target: FaceTarget) =>
    interactionReducer(IDLE, { type: 'select-face', target });

  it('names the same operation through every phase and value', () => {
    const armed = selectFace(face());
    const validating = interactionReducer(armed, {
      type: 'validation-start',
      value: 3
    });
    const failed = interactionReducer(validating, {
      type: 'validation-failed',
      diagnostic: { message: 'No.' },
      value: 3
    });
    expect(operationSelectionKey(validating)).toBe(
      operationSelectionKey(armed)
    );
    expect(operationSelectionKey(failed)).toBe(operationSelectionKey(armed));
    // The same face picked again at another point is the same operation.
    expect(operationSelectionKey(selectFace(face({ point: [4, 5, 6] })))).toBe(
      operationSelectionKey(armed)
    );
  });

  it('tells another face, body, local offset or edge set apart', () => {
    const key = operationSelectionKey(selectFace(face()));
    for (const other of [
      selectFace(face({ bodyId: 'body_2' })),
      selectFace(face({ topologyId: 'face:4' })),
      selectFace(face({ localFaceOffset: true })),
      interactionReducer(IDLE, {
        type: 'select-edge',
        selection: edge(7),
        additive: false
      })
    ]) {
      expect(operationSelectionKey(other)).not.toBe(key);
    }
    expect(operationSelectionKey(IDLE)).toBeNull();
  });
});

describe('stale reference verdicts', () => {
  const lost = {
    message: 'A selected edge no longer exists.',
    category: 'invalid_input',
    code: 'reference_missing'
  };

  it('reads a lost reference from the adapter code, never the sentence', () => {
    expect(isStaleReferenceError(lost)).toBe(true);
    expect(isStaleSelectionError(lost)).toBe(true);
    expect(
      isStaleReferenceError({ message: 'A selected edge no longer exists.' })
    ).toBe(false);
    expect(
      isStaleSelectionError({
        ...lost,
        code: 'reference_positional'
      })
    ).toBe(true);
    expect(
      isStaleReferenceError({ ...lost, code: 'edge_modifier_refused' })
    ).toBe(false);
  });

  it('tells a later feature stranded by the edit from a stale pick', () => {
    const stranded = {
      ...lost,
      culprit: {
        featureId: 'feat_chamfer',
        featureName: 'Chamfer',
        dependent: true
      }
    };
    expect(isStaleSelectionError(stranded)).toBe(false);
    expect(isDependentReferenceError(stranded)).toBe(true);
    // The edited feature's own stale reference is still the user's pick.
    expect(
      isStaleSelectionError({
        ...lost,
        culprit: { featureId: 'feat_fillet', featureName: 'Fillet' }
      })
    ).toBe(true);

    const resizing = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ resizeBodyFeatureId: 'feat_box' })
    });
    const refused = interactionReducer(
      interactionReducer(resizing, { type: 'validation-start', value: -7.5 }),
      { type: 'validation-failed', diagnostic: stranded, value: -7.5 }
    );
    expect(toolCardFor(refused)?.hint).toBe(
      'Try a smaller change, or edit “Chamfer” to pick its edges or faces again.'
    );
  });
});

describe('editedFeatureIdFor', () => {
  it('names the step a face command edits, and only that', () => {
    const select = (target: FaceTarget) =>
      interactionReducer(IDLE, { type: 'select-face', target });
    expect(
      editedFeatureIdFor(select(face({ resizeBodyFeatureId: 'feat_box' })))
    ).toBe('feat_box');
    expect(
      editedFeatureIdFor(select(face({ extrudeFeatureId: 'feat_extrude' })))
    ).toBe('feat_extrude');
    // An explicit local Offset Face adds its own step.
    expect(
      editedFeatureIdFor(
        select(face({ resizeBodyFeatureId: 'feat_box', localFaceOffset: true }))
      )
    ).toBeNull();
    expect(editedFeatureIdFor(select(face()))).toBeNull();
    expect(editedFeatureIdFor(IDLE)).toBeNull();
  });

  it('follows the plan: a blended cap dragged down appends a local offset', () => {
    const select = (target: FaceTarget) =>
      interactionReducer(IDLE, { type: 'select-face', target });
    const cap = select(face({ extrudeFeatureId: 'feat_extrude' }));
    const key = faceOffsetPlanKey(cap)!;
    expect(key).not.toBeNull();
    // Dragged down, the sampled shoulder cap is a local offset: a new step,
    // so the history shows the pending row instead of marking the Extrude.
    expect(editedFeatureIdFor(cap, { key, editedFeatureId: null })).toBeNull();
    // Dragged up, the same face edits its Extrude.
    expect(
      editedFeatureIdFor(cap, { key, editedFeatureId: 'feat_extrude' })
    ).toBe('feat_extrude');
    // A cylinder or gear cap carries no source id on its target, but its
    // plan edits the primitive or gear in place, like a Box.
    const cylinderCap = select(face());
    expect(
      editedFeatureIdFor(cylinderCap, {
        key: faceOffsetPlanKey(cylinderCap)!,
        editedFeatureId: 'feat_cylinder'
      })
    ).toBe('feat_cylinder');
    // A plan made for another selection says nothing about this one.
    expect(
      editedFeatureIdFor(cap, {
        key: `${key}:other`,
        editedFeatureId: null
      })
    ).toBe('feat_extrude');
    expect(
      editedFeatureIdFor(IDLE, { key, editedFeatureId: 'feat_extrude' })
    ).toBeNull();
  });
});

describe('a preview refused under a held handle', () => {
  // The Front face of a filleted block pushed in past the 6.4 flat its
  // neighbour keeps between two r8.8 rounds.
  const refusal = {
    message:
      'A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.',
    detail: 'move-face would change topology …',
    category: 'invalid_topology',
    limit: -6.4
  };
  function draggingOffset(): InteractionState {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'drag-engage' });
    expect(isOperationState(state) && state.phase).toBe('dragging');
    return state;
  }
  const railHeld = (state: InteractionState) =>
    selectionRailHeld({
      label: null,
      verbs: [],
      anchor: 'selection',
      onVerb: () => {},
      operation: {
        title: 'Offset Face',
        phase: commandSessionFor(state)?.phase ?? undefined,
        onEditCulprit: () => {},
        onViewDetails: () => {},
        onKeepLastValid: () => {},
        onSelectAllEdges: () => {}
      }
    });

  it('keeps the drag: phase, Escape, prompt and held rail', () => {
    const before = draggingOffset();
    const refused = interactionReducer(before, {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    expect(isOperationState(refused) && refused.phase).toBe('dragging');
    expect(isOperationState(refused) && refused.error).toEqual(refusal);
    expect(isOperationState(refused) && refused.lastValue).toBe(-9);
    expect(holdsRefusal(refused)).toBe(true);
    expect(escapeTarget(refused)).toBe('cancel-drag');
    expect(commandPrompt(refused, 'radius')?.escape).toBe(
      commandPrompt(before, 'radius')?.escape
    );
    // The step stays the drag's, but stops promising an apply the release
    // will not make: letting go here parks the refusal.
    expect(commandPrompt(refused, 'radius')?.step).toBe(
      'Can’t move this face here · Release won’t apply · drag back or type a value'
    );
    expect(railHeld(refused)).toBe(true);
  });

  it('shows no "not built" history row while the hand is down', () => {
    const refused = interactionReducer(draggingOffset(), {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    expect(pendingHistoryStepFor(commandSessionFor(refused))).toBeNull();
  });

  it('clears in place when a later frame builds, and stays a drag', () => {
    const refused = interactionReducer(draggingOffset(), {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    // recoverPreviewInteraction re-engages a refused drag in place.
    const recovered = interactionReducer(refused, { type: 'drag-engage' });
    expect(isOperationState(recovered) && recovered.phase).toBe('dragging');
    expect(isOperationState(recovered) && recovered.error).toBeNull();
    expect(holdsRefusal(recovered)).toBe(false);
    expect(commandPrompt(recovered, 'radius')?.step).toBe(
      commandPrompt(draggingOffset(), 'radius')?.step
    );
    expect(
      interactionReducer(recovered, { type: 'drag-release' })
    ).toMatchObject({ phase: 'armed', error: null });
  });

  it('becomes the refusal once released, with its row and its limit', () => {
    const refused = interactionReducer(draggingOffset(), {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    const released = interactionReducer(refused, { type: 'drag-release' });
    expect(released).toMatchObject({
      phase: 'failed',
      lastValue: -9,
      error: { limit: -6.4 }
    });
    expect(escapeTarget(released)).toBe('clear-selection');
    expect(railHeld(released)).toBe(false);
    expect(pendingHistoryStepFor(commandSessionFor(released))).toEqual({
      title: commandSessionFor(released)!.title,
      message: refusal.message
    });
  });

  it('lets Undo discard the refusal instead of stepping history (#1597)', () => {
    const refused = interactionReducer(draggingOffset(), {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    const released = interactionReducer(refused, { type: 'drag-release' });
    const title = commandSessionFor(released)!.title;
    expect(refusalDiscardedByHistoryStep(released)).toBe(title);
    // A refused frame still under the hand is held too.
    expect(refusalDiscardedByHistoryStep(refused)).toBe(title);
    // Nothing refused: Undo steps history as usual.
    expect(refusalDiscardedByHistoryStep(draggingOffset())).toBeNull();
    expect(
      refusalDiscardedByHistoryStep(
        interactionReducer(released, { type: 'recover' })
      )
    ).toBeNull();
    expect(refusalDiscardedByHistoryStep(IDLE)).toBeNull();
  });

  it('is a validation failure outside a drag', () => {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'keypad-open' });
    state = interactionReducer(state, {
      type: 'preview-refused',
      diagnostic: refusal,
      value: -9
    });
    expect(state).toMatchObject({ phase: 'failed', lastValue: -9 });
  });
  // A late refusal of an edit the user picked away from while it was being
  // checked is reported as that edit's, never as the new pick's.
  it('knows when the selection moved on from an edit being checked', () => {
    const failed = interactionReducer(draggingOffset(), {
      type: 'validation-failed',
      diagnostic: refusal,
      value: -9
    });
    expect(holdsRefusal(failed)).toBe(true);
    const key = refusalSubjectKey(failed);
    const movedOn = (state: InteractionState) =>
      movedOnFromRefusal(refusalSubjectKey(state), key);
    expect(movedOn(failed)).toBe(false);
    // A plain deselection has not moved on to anything.
    expect(movedOn(IDLE)).toBe(false);
    // Picking the refused face again is the same edit, even when the
    // refusal was made in local offset mode and the re-pick comes back in
    // the default one.
    expect(
      movedOn(interactionReducer(IDLE, { type: 'select-face', target: face() }))
    ).toBe(false);
    const local = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ localFaceOffset: true })
    });
    const repick = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(operationSelectionKey(local)).not.toBe(
      operationSelectionKey(repick)
    );
    expect(
      movedOnFromRefusal(refusalSubjectKey(repick), refusalSubjectKey(local))
    ).toBe(false);
    expect(
      movedOn(
        interactionReducer(IDLE, {
          type: 'select-face',
          target: face({ topologyId: 'face:7', hash: 7 })
        })
      )
    ).toBe(true);
    expect(
      movedOn(
        interactionReducer(IDLE, {
          type: 'select-edge',
          selection: edge(1),
          additive: false
        })
      )
    ).toBe(true);
    expect(
      movedOn(interactionReducer(IDLE, { type: 'enter-sketch', plane }))
    ).toBe(true);
    // A pick the machine does not hold (a face set, a History row)
    // is keyed by the workspace and moves on too.
    expect(movedOnFromRefusal('["faces",["face:3","face:7"]]', key)).toBe(true);
  });
});

// Recording review (beta, Chamfer 2 rim): a push/pull and a face Offset
// asked "Carry chamfer or Extend draft?", a body resize said "Not built ·
// Why?", and one click on empty space threw each away for good while the top
// bar kept "Edit not applied" with nothing behind it.
describe('a failed edit the selection leaves', () => {
  const rim = {
    message: 'Choose how the chamfered rim moves.',
    code: 'ambiguous_rim_chamfer'
  };
  function rimChoice(): InteractionState {
    let state = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    state = interactionReducer(state, { type: 'drag-engage' });
    state = interactionReducer(state, { type: 'drag-release' });
    state = interactionReducer(state, {
      type: 'validation-start',
      value: -8.5
    });
    return interactionReducer(state, {
      type: 'validation-failed',
      diagnostic: rim,
      value: -8.5
    });
  }

  it('is parked only once it has failed', () => {
    const failed = rimChoice();
    expect(isParkableRefusal(failed)).toBe(true);
    expect(isParkableRefusal(IDLE)).toBe(false);
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(isParkableRefusal(armed)).toBe(false);
    // A refused frame still under the hand is not the edit's verdict yet.
    const held = interactionReducer(
      interactionReducer(armed, { type: 'drag-engage' }),
      { type: 'preview-refused', diagnostic: rim, value: -9 }
    );
    expect(isParkableRefusal(held)).toBe(false);
    // Letting go of it is.
    expect(
      isParkableRefusal(interactionReducer(held, { type: 'drag-release' }))
    ).toBe(true);
  });

  it('comes back exactly as it failed after the selection was cleared', () => {
    const failed = rimChoice();
    const cleared = interactionReducer(failed, { type: 'clear' });
    expect(cleared).toEqual(IDLE);
    const reopened = interactionReducer(cleared, {
      type: 'reopen-refusal',
      state: failed
    });
    expect(reopened).toBe(failed);
    expect(reopened).toMatchObject({
      phase: 'failed',
      lastValue: -8.5,
      error: { code: 'ambiguous_rim_chamfer' }
    });
    // Its card offers the choice again, and History its "not built" row.
    expect(toolCardFor(reopened)).toMatchObject({
      phase: 'failed',
      error: { code: 'ambiguous_rim_chamfer' }
    });
    expect(pendingHistoryStepFor(commandSessionFor(reopened))).toEqual({
      title: 'Offset Face',
      message: rim.message
    });
    // Esc still cancels it.
    expect(interactionReducer(reopened, { type: 'escape' })).toEqual(IDLE);
  });

  it('replaces an armed pick of another face', () => {
    const failed = rimChoice();
    const other = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ topologyId: 'face:7', hash: 7 })
    });
    expect(interactionAtRest(other)).toBe(true);
    expect(
      interactionReducer(other, { type: 'reopen-refusal', state: failed })
    ).toBe(failed);
  });

  it('never takes over newer work in progress', () => {
    const failed = rimChoice();
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ topologyId: 'face:7', hash: 7 })
    });
    const busy = [
      interactionReducer(armed, { type: 'drag-engage' }),
      interactionReducer(armed, { type: 'keypad-open' }),
      interactionReducer(armed, { type: 'validation-start', value: 2 }),
      interactionReducer(IDLE, { type: 'enter-sketch', plane })
    ];
    for (const state of busy) {
      expect(interactionAtRest(state)).toBe(false);
      expect(
        interactionReducer(state, { type: 'reopen-refusal', state: failed })
      ).toBe(state);
    }
  });

  it('reopens nothing that is not a failed edit', () => {
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(
      interactionReducer(IDLE, { type: 'reopen-refusal', state: armed })
    ).toBe(IDLE);
  });

  it('is superseded by a new attempt, not by a pick', () => {
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ topologyId: 'face:7', hash: 7 })
    });
    expect(startsEditAttempt(IDLE)).toBe(false);
    expect(startsEditAttempt(armed)).toBe(false);
    expect(startsEditAttempt(rimChoice())).toBe(false);
    expect(
      startsEditAttempt(interactionReducer(armed, { type: 'drag-engage' }))
    ).toBe(true);
    expect(
      startsEditAttempt(interactionReducer(armed, { type: 'keypad-open' }))
    ).toBe(true);
    expect(
      startsEditAttempt(
        interactionReducer(armed, { type: 'validation-start', value: 1 })
      )
    ).toBe(true);
  });

  // Review: reopening from the chip closed an in-place command's keypad (a
  // typed Shell thickness) and cancelled the command, because only the
  // machine was asked and a running command leaves it idle.
  it('is not reopened over an edit in progress anywhere in the workspace', () => {
    const none: WorkspaceEditSurfaces = {
      keypadOpen: false,
      exactEntryQueued: false,
      commandRunning: false,
      toolOpen: false,
      featureEditOpen: false,
      moveOpen: false,
      repairPickOpen: false,
      modelPreviewShown: false
    };
    expect(workspaceAtRestForReopen(IDLE, none)).toBe(true);
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ topologyId: 'face:7', hash: 7 })
    });
    expect(workspaceAtRestForReopen(armed, none)).toBe(true);
    expect(
      workspaceAtRestForReopen(
        interactionReducer(armed, { type: 'drag-engage' }),
        none
      )
    ).toBe(false);
    for (const key of Object.keys(none) as (keyof WorkspaceEditSurfaces)[]) {
      expect(workspaceAtRestForReopen(IDLE, { ...none, [key]: true })).toBe(
        false
      );
      expect(workspaceAtRestForReopen(armed, { ...none, [key]: true })).toBe(
        false
      );
    }
    // A surface reported as anything but closed (one added and not yet
    // wired) keeps the refusal parked.
    expect(
      workspaceAtRestForReopen(IDLE, {
        ...none,
        newSurface: undefined
      } as unknown as WorkspaceEditSurfaces)
    ).toBe(false);
  });

  // Review: the chip reopened over an Extrude armed on a sketch profile with
  // its options changed, unmounting the Extrude and losing the draft; its
  // profile pick was cancelled too. At rest is an allow-list, so a region
  // and anything else not named stay untouched.
  it('is reopened only over a workspace at rest', () => {
    const failed = rimChoice();
    const armedFace = interactionReducer(IDLE, {
      type: 'select-face',
      target: face({ topologyId: 'face:7', hash: 7 })
    });
    const armedEdges = interactionReducer(IDLE, {
      type: 'select-edge',
      selection: edge(3),
      additive: false
    });
    expect(armedEdges.mode).toBe('edges');
    const otherRefusal = interactionReducer(armedFace, {
      type: 'preview-refused',
      diagnostic: { message: 'No.', code: 'refused' },
      value: 4
    });
    expect(isParkableRefusal(otherRefusal)).toBe(true);
    for (const state of [IDLE, armedFace, armedEdges, otherRefusal]) {
      expect(interactionAtRest(state), JSON.stringify(state)).toBe(true);
      expect(
        interactionReducer(state, { type: 'reopen-refusal', state: failed })
      ).toBe(failed);
    }

    const profilePick = interactionReducer(IDLE, {
      type: 'pick-extrude-profiles'
    });
    const armedRegion = interactionReducer(IDLE, {
      type: 'select-region',
      target: region
    });
    const regionWithOption = interactionReducer(armedRegion, {
      type: 'set-extrude-choice',
      choice: { operation: 'cut' }
    });
    // A face pick that recovered from a refused frame still holds the
    // value it was given: a value in progress, not a plain pick.
    const valued = interactionReducer(otherRefusal, { type: 'recover' });
    expect(valued).toMatchObject({ phase: 'armed', lastValue: 4 });
    const notAtRest: InteractionState[] = [
      profilePick,
      armedRegion,
      regionWithOption,
      interactionReducer(regionWithOption, {
        type: 'validation-failed',
        diagnostic: { message: 'No.', code: 'refused' },
        value: 3
      }),
      valued,
      interactionReducer(armedFace, { type: 'drag-engage' }),
      interactionReducer(armedFace, { type: 'keypad-open' }),
      interactionReducer(armedFace, { type: 'validation-start', value: 2 }),
      interactionReducer(IDLE, { type: 'enter-sketch', plane })
    ];
    for (const state of notAtRest) {
      expect(interactionAtRest(state), JSON.stringify(state)).toBe(false);
      expect(
        interactionReducer(state, { type: 'reopen-refusal', state: failed })
      ).toBe(state);
    }
  });

  it('refuses a state kind or phase it does not know by default', () => {
    const failed = rimChoice();
    const unknown = [
      { mode: 'assemble-joint' },
      { mode: 'idle', pickingSomethingNew: true },
      { ...armedFaceFor(), phase: 'measuring' }
    ] as unknown as InteractionState[];
    for (const state of unknown) {
      expect(interactionAtRest(state), JSON.stringify(state)).toBe(false);
      expect(
        interactionReducer(state, { type: 'reopen-refusal', state: failed })
      ).toBe(state);
    }
    function armedFaceFor(): InteractionState {
      return interactionReducer(IDLE, { type: 'select-face', target: face() });
    }
  });

  // Review: Esc in the reopened card's value entry re-armed the face and
  // took History's row, but the chip still brought the refusal back.
  it('ends when it is given up in place, not when the pick is cleared', () => {
    const failed = rimChoice();
    // Its value entry's Escape, or a drag cancelled over it.
    expect(
      refusalCancelledInPlace(
        failed,
        interactionReducer(failed, { type: 'reset-value' })
      )
    ).toBe(true);
    // The offset cancel re-selects the same face.
    expect(
      refusalCancelledInPlace(
        failed,
        interactionReducer(failed, { type: 'select-face', target: face() })
      )
    ).toBe(true);
    // A click on empty space parks it instead.
    expect(
      refusalCancelledInPlace(
        failed,
        interactionReducer(failed, { type: 'clear' })
      )
    ).toBe(false);
    // So does a pick of another face.
    expect(
      refusalCancelledInPlace(
        failed,
        interactionReducer(failed, {
          type: 'select-face',
          target: face({ topologyId: 'face:7', hash: 7 })
        })
      )
    ).toBe(false);
    // An armed pick that never failed has nothing to give up.
    const armed = interactionReducer(IDLE, {
      type: 'select-face',
      target: face()
    });
    expect(
      refusalCancelledInPlace(
        armed,
        interactionReducer(armed, { type: 'reset-value' })
      )
    ).toBe(false);
  });
});

describe('sketch entity multi-selection', () => {
  const plane = { type: 'canonical', plane: 'XY', offset: 0 } as const;
  const sketchSession = (state: InteractionState) => {
    if (state.mode !== 'sketch') throw new Error('not sketching');
    return state.session;
  };
  const selectA = () =>
    interactionReducer(
      interactionReducer(IDLE, { type: 'enter-sketch', plane }),
      { type: 'sketch-select-object', objectId: 'a' }
    );

  it('adds and drops entities with a toggle click, the last kept as primary', () => {
    let state = interactionReducer(selectA(), {
      type: 'sketch-select-object',
      objectId: 'b',
      toggle: true
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual(['a', 'b']);
    expect(sketchSession(state).selectedObjectId).toBe('b');
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'b',
      toggle: true
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual(['a']);
    expect(sketchSession(state).selectedObjectId).toBe('a');
    // A toggle on empty canvas keeps what is held.
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: null,
      toggle: true
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual(['a']);
  });

  it('replaces the set on a plain click, and clears it on Escape', () => {
    let state = interactionReducer(selectA(), {
      type: 'sketch-select-objects',
      objectIds: ['b', 'c'],
      additive: true
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual([
      'a',
      'b',
      'c'
    ]);
    state = interactionReducer(state, {
      type: 'sketch-select-object',
      objectId: 'b'
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual(['b']);
    state = interactionReducer(state, {
      type: 'sketch-select-objects',
      objectIds: ['c', 'd']
    });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual(['c', 'd']);
    state = interactionReducer(state, { type: 'escape' });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual([]);
  });

  it('reads a list that lost its primary as the primary alone', () => {
    expect(
      sketchSelectedObjectIds({
        selectedObjectId: 'z',
        selectedObjectIds: ['a', 'b']
      })
    ).toEqual(['z']);
  });

  it('arms Mirror over a selection with the entities as its sources', () => {
    let state = interactionReducer(selectA(), {
      type: 'sketch-select-object',
      objectId: 'b',
      toggle: true
    });
    state = interactionReducer(state, {
      type: 'sketch-edit-tool',
      kind: 'mirror'
    });
    expect(sketchSession(state).pendingEdit).toEqual({
      kind: 'mirror',
      picks: [],
      sources: ['a', 'b']
    });
    // Without a selection Mirror still picks its source first.
    state = interactionReducer(
      interactionReducer(IDLE, { type: 'enter-sketch', plane }),
      { type: 'sketch-edit-tool', kind: 'mirror' }
    );
    expect(sketchSession(state).pendingEdit).toEqual({
      kind: 'mirror',
      picks: []
    });
  });

  it('arms either pattern over a selection with the entities as its sources', () => {
    for (const kind of ['linear-pattern', 'circular-pattern'] as const) {
      let state = interactionReducer(selectA(), {
        type: 'sketch-select-object',
        objectId: 'b',
        toggle: true
      });
      state = interactionReducer(state, { type: 'sketch-edit-tool', kind });
      expect(sketchSession(state).pendingEdit).toEqual({
        kind,
        picks: [],
        sources: ['a', 'b']
      });
    }
  });

  it('drops the set with the tool when a drawing tool is armed', () => {
    let state = interactionReducer(selectA(), {
      type: 'sketch-select-object',
      objectId: 'b',
      toggle: true
    });
    state = interactionReducer(state, { type: 'sketch-tool', tool: 'line' });
    expect(sketchSelectedObjectIds(sketchSession(state))).toEqual([]);
  });
});
