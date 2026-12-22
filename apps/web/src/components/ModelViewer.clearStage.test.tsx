import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import type * as Three from 'three';
import type * as FitFrame from '../lib/fitFrame';
import type { ModelViewerProps } from './ModelViewer';
import type { RequestClearStage } from '../lib/autoCamera';

/**
 * The clear-stage request (a side sheet risen over the model, say) against
 * the real viewer and the request store App keeps, mounted in happy-dom
 * over a stand-in for WebGLRenderer, with frames run by hand.
 *
 * Review of #2712: the guard deciding when the reframe yields
 * (`autoCameraMove`) was tested alone, so dropping the viewer's own wiring
 * (Fit's stamp, the wheel's, App's withdrawal) left every test green.
 */
const gl = vi.hoisted(() => {
  class StubRenderer {
    domElement: HTMLCanvasElement;
    shadowMap = { enabled: false, autoUpdate: true, needsUpdate: false };
    info = {
      render: { triangles: 0, calls: 0 },
      memory: { textures: 0, geometries: 0 }
    };
    outputColorSpace = '';
    localClippingEnabled = false;
    toneMapping = 0;
    toneMappingExposure = 1;
    constructor() {
      this.domElement = document.createElement('canvas');
    }
    setSize() {}
    setPixelRatio() {}
    getPixelRatio() {
      return 1;
    }
    setClearColor() {}
    getRenderTarget() {
      return null;
    }
    setRenderTarget() {}
    clear() {}
    getClearColor(target: unknown) {
      return target;
    }
    getClearAlpha() {
      return 1;
    }
    setClearAlpha() {}
    setScissorTest() {}
    setScissor() {}
    setViewport() {}
    render() {}
    getContext() {
      return { isContextLost: () => false, getExtension: () => null };
    }
    dispose() {}
    forceContextLoss() {}
    compile() {}
  }
  class StubPmrem {
    fromScene() {
      return { texture: { dispose() {} } };
    }
    dispose() {}
  }
  return { StubRenderer, StubPmrem };
});

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof Three>();
  return {
    ...actual,
    WebGLRenderer: gl.StubRenderer,
    PMREMGenerator: gl.StubPmrem
  };
});

// happy-dom lays nothing out: stand in a clear stage left of a sheet, with
// the model reading as covered, so a request the guard lets through glides.
vi.mock('../lib/fitFrame', async (importOriginal) => {
  const actual = await importOriginal<typeof FitFrame>();
  return {
    ...actual,
    measureClearStageRequestFrame: () => ({
      minX: -1,
      maxX: 0.2,
      minY: -1,
      maxY: 1
    }),
    cornersClearOfStage: () => false
  };
});

const { CameraController } = await import('@openzcad/viewport');
const { SPACE_MOUSE_BUTTON } = await import('@openzcad/viewport/space-mouse');
const { spaceMouse } = await import('../lib/spaceMouse');
const { ModelViewer } = await import('./ModelViewer');
const { useClearStageRequests } =
  await import('../hooks/useClearStageRequests');

const CALLBACKS = [
  'onViewChange',
  'onViewSettled',
  'onGeometryPresented',
  'onBodiesDrawnElsewhere',
  'onWheelDeviceLearned',
  'onSelectTopology',
  'onSelectEdgeChain',
  'onBoxSelect',
  'onOffsetPreview',
  'onOffsetCommit',
  'onOffsetCancel',
  'onOpenOffsetKeypad',
  'onCylinderDimensionModeChange',
  'onCylinderRadiusPreview',
  'onCylinderRadiusCommit',
  'onCylinderRadiusCancel',
  'onOpenCylinderRadiusKeypad',
  'onEdgeRadiusPreview',
  'onEdgeCommit',
  'onEdgeCancel',
  'onOpenEdgeKeypad',
  'onDirectManipulationChange',
  'onSelectRegion',
  'onHoverRegion',
  'onPickPlane',
  'onMeasurePreview',
  'onPointPick',
  'onSketchCommit',
  'onEditSketchDimension',
  'onMoveSketchDimension',
  'onSketchDrawingChange',
  'onSketchMoveChange',
  'onSketchMoveCommit',
  'onSketchSelectObject',
  'onSelectSketchProfile',
  'onResizePrimitiveFace',
  'onMovePreviewChange',
  'onContextMenu'
];

const REFS = [
  'orientationRef',
  'orientationDragRef',
  'scaleIndicatorRef',
  'sketchGridReadoutRef',
  'frameStatsRef',
  'keypadAnchorRef',
  'offsetSetterRef',
  'cylinderRadiusLabelSetterRef',
  'cancelDirectManipulationRef',
  'openExactEntryRef',
  'sketchTextAnchorRef',
  'moveValuesSetterRef'
];

/** A plate, its top face planar, so normal-to has a face to turn to. */
const PLATE = {
  bodyId: 'plate',
  name: 'Plate',
  source: 'primitive',
  color: '#334455',
  faceCount: 1,
  consumed: false,
  exportableStep: true,
  bbox: { min: { x: -20, y: -20, z: -1 }, max: { x: 20, y: 20, z: 1 } },
  mesh: {
    kind: 'mesh',
    vertices: Float32Array.of(-20, -20, 1, 20, -20, 1, 20, 20, 1),
    indices: Uint32Array.of(0, 1, 2)
  },
  topology: {
    faces: [
      {
        topologyId: 'top',
        triangleStart: 0,
        triangleCount: 1,
        geometry: {
          surfaceType: 'plane',
          normal: { x: 0, y: 0, z: 1 },
          center: { x: 0, y: 0, z: 1 }
        }
      }
    ],
    edges: [],
    vertices: []
  }
} as unknown as ModelViewerProps['bodies'][number];

/** A project opened on a saved view, so the viewer already owns its camera. */
function viewerProps(): ModelViewerProps {
  const props: Record<string, unknown> = {
    bodies: [PLATE],
    sketches: [],
    measurementAnnotations: [],
    selectedBodyIds: [],
    selectedTopology: null,
    previewFaceHighlights: [],
    selectedEdges: [],
    pickListEnabled: true,
    // Read as a trackpad, so a swipe pans rather than zooms.
    settings: {
      showGrid: true,
      displayMode: 'shaded-edges',
      pointerNavigation: 'trackpad'
    },
    exactSection: null,
    fitSignal: 0,
    viewRequest: null,
    normalToFaceRequest: null,
    units: 'mm',
    editableBodyIds: [],
    movePreview: null,
    moveCommitHold: null,
    appearancePreview: null,
    projection: 'perspective',
    initialView: {
      position: [140, -160, 120],
      target: [0, 0, 0],
      orthographicZoom: 1
    },
    selectionFilter: 'any',
    offsetHandle: null,
    offsetDragTarget: null,
    offsetPreviewInvalid: false,
    previewDeferred: false,
    cylinderRadiusHandle: null,
    cylinderDimensionMode: 'diameter',
    edgeHandle: null,
    sketchViews: [],
    selectedProfileIds: [],
    profileSelectionMode: false,
    planePickerArmed: false,
    planePickerOffset: 0,
    regionHandle: null,
    sketchMode: null
  };
  for (const name of CALLBACKS) props[name] = vi.fn(() => false);
  for (const name of REFS) props[name] = { current: null };
  return props as unknown as ModelViewerProps;
}

/**
 * The viewer fed by the store App keeps (`useClearStageRequests`), as App
 * wires it: the test asks and withdraws through `ask`, the way a sheet does.
 */
function Stage({
  props,
  ask,
  compact = false
}: {
  props: ModelViewerProps;
  ask: { current: RequestClearStage | null };
  compact?: boolean;
}): ReactElement {
  const [requests, request] = useClearStageRequests();
  ask.current = request;
  return createElement(
    'div',
    compact ? { className: 'app-shell', 'data-shell': 'compact' } : {},
    createElement(ModelViewer, { ...props, clearStageRequests: requests })
  );
}

let clock = 0;
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;

beforeEach(() => {
  clock = 10_000;
  frames.clear();
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs the frames queued now, `ms` on; outside `act` when `bare`. */
function step(ms = 16, bare = false) {
  clock += ms;
  const due = [...frames.entries()];
  frames.clear();
  const run = () => {
    for (const [, callback] of due) callback(clock);
  };
  if (bare) run();
  else act(run);
}

/** Frames enough for any glide to land and the request to be looked at. */
function settle() {
  for (let index = 0; index < 120; index += 1) step();
}

function mount(props = viewerProps(), compact = false) {
  const ask: { current: RequestClearStage | null } = { current: null };
  const glides = vi.spyOn(CameraController.prototype, 'startTween');
  // The 3D mouse's keys, as the viewer hears them.
  const buttons = vi.spyOn(spaceMouse, 'subscribeButtons');
  const view = render(createElement(Stage, { props, ask, compact }));
  settle();
  glides.mockClear();
  const rerender = (next: ModelViewerProps) =>
    view.rerender(createElement(Stage, { props: next, ask, compact }));
  /** Presses the 3D mouse's roll key. */
  const roll = () => {
    const listener = buttons.mock.calls.at(-1)?.[0];
    expect(listener).toBeDefined();
    act(() =>
      listener!({
        button: SPACE_MOUSE_BUTTON.rollClockwise,
        pressed: true,
        shift: false,
        control: false,
        alt: false
      })
    );
  };
  return { view, ask, glides, rerender, roll };
}

/**
 * A trackpad swipe, delivered where a wheel or trackpad lands: the
 * viewport's outer boundary.
 */
function swipe(view: ReturnType<typeof render>) {
  const host = view.container.querySelector('.viewer-host') as HTMLElement;
  const event = new WheelEvent('wheel', {
    deltaX: 6,
    deltaY: 14,
    bubbles: true,
    cancelable: true
  });
  // happy-dom leaves `buttons` unset; no button is held.
  Object.defineProperty(event, 'buttons', { value: 0 });
  fireEvent(host.parentElement ?? host, event);
  // The camera took it: the pan was not refused before it counted.
  expect(event.defaultPrevented).toBe(true);
}

describe('ModelViewer clear-stage request', () => {
  it('reframes the model once asked, the camera left alone', () => {
    const { view, ask, glides } = mount();
    try {
      act(() => {
        ask.current!({ since: clock });
      });
      settle();
      expect(glides).toHaveBeenCalledTimes(1);
      // Handled once: nothing more as frames go by.
      settle();
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  // Review of #2712: a trackpad pan while the sheet rose cancelled nothing
  // and held nothing, so the clearance ran on the next frame over the
  // user's framing.
  it('drops it for a trackpad pan made while the sheet rose', () => {
    const { view, ask, glides } = mount();
    try {
      const since = clock;
      clock += 5;
      swipe(view);
      clock += 100;
      // The sheet settles and hands its request over.
      act(() => {
        ask.current!({ since });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('still reframes for a pan made before the sheet opened', () => {
    const { view, ask, glides } = mount();
    try {
      swipe(view);
      clock += 5;
      act(() => {
        ask.current!({ since: clock });
      });
      settle();
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  // Review of #2712: Fit pressed while the sheet rose was replaced by the
  // clearance once its glide ended.
  it('drops it for Fit asked for while the sheet rose', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const since = clock;
      clock += 5;
      rerender({ ...props, fitSignal: 1 });
      expect(glides).toHaveBeenCalledTimes(1);
      clock += 5;
      act(() => {
        ask.current!({ since });
      });
      settle();
      // Fit's glide alone.
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  // Re-check of #2712: Fit is stamped as the user asked for it, not as the
  // viewer's effect saw it: one asked for before the sheet opened, its
  // effect run after, leaves the clearance to follow its glide.
  it('keeps it for Fit asked for before the sheet opened', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const requestedAt = clock;
      clock += 5;
      const since = clock;
      clock += 5;
      rerender({ ...props, fitSignal: 1, fitRequestedAt: requestedAt });
      act(() => {
        ask.current!({ since });
      });
      settle();
      // Fit's glide, then the clearance after it.
      expect(glides).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  });

  // Re-check of #2712: Fit with nothing yet to frame is still the view the
  // user asked for, and drops a clearance owed until the model arrives.
  it('drops it for Fit asked for with nothing to frame', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount({ ...props, bodies: [] });
    try {
      const since = clock;
      act(() => {
        ask.current!({ since });
      });
      settle();
      clock += 5;
      rerender({ ...props, bodies: [], fitSignal: 1 });
      settle();
      expect(glides).not.toHaveBeenCalled();
      // The model arrives: the clearance owed for it is the user's no longer.
      rerender({ ...props, fitSignal: 1 });
      settle();
      expect(glides).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('drops it for a normal-to asked for while the sheet rose', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const since = clock;
      clock += 5;
      rerender({
        ...props,
        normalToFaceRequest: { bodyId: 'plate', topologyId: 'top', nonce: 1 }
      });
      act(() => {
        ask.current!({ since });
      });
      settle();
      // The normal-to glide alone.
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('drops it for the 3D mouse roll key pressed while the sheet rose', () => {
    const { view, ask, glides, roll } = mount();
    try {
      const since = clock;
      clock += 5;
      roll();
      expect(glides).toHaveBeenCalledTimes(1);
      act(() => {
        ask.current!({ since });
      });
      settle();
      // The roll's glide alone.
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  // Re-check of #2712: a View Cube drag begun before the sheet opened and
  // carried on while it rose read as input from before it, so the clearance
  // ran over the view the drag chose once it let go.
  it('drops it for a drag carried on while the sheet rose', () => {
    const props = viewerProps();
    const { view, ask, glides } = mount(props);
    try {
      const drag = props.orientationDragRef.current!;
      drag.begin();
      clock += 5;
      const since = clock;
      clock += 5;
      drag.move(40, -16);
      act(() => {
        ask.current!({ since });
      });
      settle();
      drag.move(30, 10);
      settle();
      drag.end();
      settle();
      expect(glides).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  // A hand resting on the camera while the guide or sheet opens, moving
  // nothing, has chosen no view: the clearance follows its release
  // (preview check on #1969).
  it('reframes once a drag held still across the sheet lets go', () => {
    const props = viewerProps();
    const { view, ask, glides } = mount(props);
    try {
      const drag = props.orientationDragRef.current!;
      drag.begin();
      clock += 5;
      act(() => {
        ask.current!({ since: clock });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
      drag.end();
      settle();
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  // Re-check of #2712: switching projection retires the controls holding the
  // pointer's gesture, which never report its release, so the camera stayed
  // held and the next clearance waited on a hand no longer there.
  it('reframes after a projection switch retires the held pointer', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const canvas = view.container.querySelector('canvas')!;
      Object.assign(canvas, {
        setPointerCapture: () => {},
        releasePointerCapture: () => {},
        hasPointerCapture: () => false
      });
      // A right-button drag on the canvas: the controls' own pan.
      fireEvent.pointerDown(canvas, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        buttons: 2,
        clientX: 200,
        clientY: 200
      });
      // Held still, it holds the camera: a clearance waits on it.
      act(() => {
        ask.current!({ since: clock });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
      clock += 5;
      // The switch is the user's: that clearance goes. The next one runs
      // with no hand left holding the camera.
      rerender({ ...props, projection: 'orthographic' });
      settle();
      expect(glides).not.toHaveBeenCalled();
      clock += 5;
      act(() => {
        ask.current!({ since: clock });
      });
      settle();
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('drops it for a projection switched while the sheet rose', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const since = clock;
      clock += 5;
      rerender({ ...props, projection: 'orthographic' });
      clock += 5;
      act(() => {
        ask.current!({ since });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  // Review of #2712: a normal-to asked for before the sheet opened, waiting
  // for its face, was stamped as its glide started, after the sheet opened,
  // and so dropped the clearance.
  // Re-check of #2712: stamped as the user asked, so one asked for before
  // the sheet opened whose effect runs after it leaves the clearance.
  it('keeps it for a normal-to or a view asked for before the sheet opened', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount(props);
    try {
      const requestedAt = clock;
      clock += 5;
      const since = clock;
      clock += 5;
      rerender({
        ...props,
        normalToFaceRequest: {
          bodyId: 'plate',
          topologyId: 'top',
          nonce: 1,
          requestedAt
        }
      });
      act(() => {
        ask.current!({ since });
      });
      settle();
      expect(glides).toHaveBeenCalledTimes(2);
      glides.mockClear();
      const viewAt = clock;
      clock += 5;
      const again = clock;
      clock += 5;
      rerender({
        ...props,
        viewRequest: { view: 'top', nonce: 2, requestedAt: viewAt }
      });
      act(() => {
        ask.current!({ since: again });
      });
      settle();
      expect(glides).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  });

  // Re-check of #2712: requests are stamped with when they were asked for,
  // and an older one the viewer reaches later must not move the stamp back
  // past a newer one.
  it('keeps the newest request when an older one is seen after it', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount({ ...props, bodies: [] });
    try {
      const askedEarlier = clock;
      clock += 5;
      const since = clock;
      act(() => {
        ask.current!({ since });
      });
      clock += 5;
      // Fit after the sheet opened, with nothing yet to frame.
      rerender({ ...props, bodies: [], fitSignal: 1 });
      clock += 5;
      // Then a normal-to asked for before it opened reaches the viewer, its
      // face arriving with the model.
      rerender({
        ...props,
        fitSignal: 1,
        normalToFaceRequest: {
          bodyId: 'plate',
          topologyId: 'top',
          nonce: 1,
          requestedAt: askedEarlier
        }
      });
      settle();
      // The normal-to glide alone: Fit, the newer, still drops the clearance.
      expect(glides).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('keeps it for a normal-to asked for before the sheet opened', () => {
    const props = viewerProps();
    const { view, ask, glides, rerender } = mount({ ...props, bodies: [] });
    try {
      const request = { bodyId: 'plate', topologyId: 'top', nonce: 1 };
      rerender({ ...props, bodies: [], normalToFaceRequest: request });
      clock += 20;
      const since = clock;
      act(() => {
        ask.current!({ since });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
      // The face arrives: its glide runs, then the clearance after it.
      clock += 20;
      rerender({ ...props, normalToFaceRequest: request });
      settle();
      expect(glides).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  });

  // Review of #2712: App's withdrawal is what keeps a sheet turned upright
  // while an orbit held its request from reframing once the orbit let go.
  it('never reframes for a request withdrawn while an orbit held it', () => {
    const props = viewerProps();
    const { view, ask, glides } = mount(props);
    try {
      const drag = props.orientationDragRef.current!;
      drag.begin();
      clock += 5;
      let withdraw!: () => void;
      act(() => {
        withdraw = ask.current!({ since: clock });
      });
      settle();
      expect(glides).not.toHaveBeenCalled();
      act(() => withdraw());
      drag.end();
      settle();
      expect(glides).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  // Review of #2712: the list without a withdrawn request renders some
  // time after the withdrawal; a frame already queued with the old list ran
  // first, and reframed if the orbit let go in between.
  it('never reframes from a frame queued before a withdrawal renders', () => {
    const props = viewerProps();
    const { view, ask, glides } = mount(props);
    const reactAct = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = reactAct.IS_REACT_ACT_ENVIRONMENT;
    try {
      const drag = props.orientationDragRef.current!;
      drag.begin();
      clock += 5;
      let withdraw!: () => void;
      act(() => {
        withdraw = ask.current!({ since: clock });
      });
      settle();
      // Taken back outside React's turn, its re-render not yet run: the
      // queued frames run first.
      reactAct.IS_REACT_ACT_ENVIRONMENT = false;
      withdraw();
      drag.end();
      for (let index = 0; index < 4; index += 1) step(16, true);
      expect(glides).not.toHaveBeenCalled();
    } finally {
      reactAct.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
      view.unmount();
    }
  });
});

/**
 * The compact shell's own side of it (`lib/heldView.ts`): the view a sheet
 * moved the camera from is given back once it has gone.
 */
describe('ModelViewer compact stage', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  });

  const settled = (glides: ReturnType<typeof mount>['glides']) =>
    glides.mock.calls.map(([pose]) => [
      ...pose.position.toArray(),
      ...pose.target.toArray()
    ]);
  const near = (actual: number[], expected: readonly number[]) =>
    actual.forEach((value, index) =>
      expect(value).toBeCloseTo(expected[index]!, 3)
    );

  /** Opens a sheet, then closes it, `between` run while it is up. */
  function throughASheet(
    { ask }: Pick<ReturnType<typeof mount>, 'ask'>,
    between = () => {}
  ) {
    const since = clock;
    act(() => {
      ask.current!({ since });
    });
    settle();
    between();
    clock += 5;
    act(() => {
      ask.current!({ since, giveBack: true });
    });
    settle();
  }

  // The UI review: after Section, Parameters or the keypad closed, the model
  // stayed small in the top half of the stage, through every mode after it.
  it('gives back the very view the sheet moved the camera from', () => {
    const stage = mount(viewerProps(), true);
    try {
      throughASheet(stage);
      const glides = settled(stage.glides);
      expect(glides).toHaveLength(2);
      near(glides[1]!, [140, -160, 120, 0, 0, 0]);
    } finally {
      stage.view.unmount();
    }
  });

  it('leaves a view the user made with the sheet up', () => {
    const stage = mount(viewerProps(), true);
    try {
      throughASheet(stage, () => swipe(stage.view));
      expect(stage.glides).toHaveBeenCalledTimes(1);
    } finally {
      stage.view.unmount();
    }
  });

  // Two sheets, one after the other, still end where the first began.
  it('keeps the first view through a second sheet', () => {
    const stage = mount(viewerProps(), true);
    try {
      const since = clock;
      act(() => {
        stage.ask.current!({ since });
      });
      settle();
      throughASheet(stage);
      near(settled(stage.glides).at(-1)!, [140, -160, 120, 0, 0, 0]);
    } finally {
      stage.view.unmount();
    }
  });

  it('does not back out of a close look at part of the model', () => {
    const stage = mount(
      {
        ...viewerProps(),
        initialView: {
          position: [14, -16, 12],
          target: [10, 0, 0],
          orthographicZoom: 1
        }
      },
      true
    );
    try {
      throughASheet(stage);
      expect(stage.glides).not.toHaveBeenCalled();
    } finally {
      stage.view.unmount();
    }
  });

  // Top, tapped on a phone's cube over a part just fitted above the tray,
  // turned about a point beside it and cut a third of it off the screen.
  it('fits a named view that would turn the model out of the stage', () => {
    const props = viewerProps();
    const ask = (stage: ReturnType<typeof mount>) => {
      stage.glides.mockClear();
      stage.rerender({
        ...props,
        viewRequest: { view: 'top', nonce: 1, requestedAt: clock }
      } as ModelViewerProps);
      settle();
      expect(stage.glides).toHaveBeenCalledTimes(1);
      const [pose] = stage.glides.mock.calls[0]!;
      return {
        distance: pose.position.distanceTo(pose.target),
        target: pose.target.toArray()
      };
    };
    const before = Math.hypot(140, 160, 120);
    const compact = mount(props, true);
    const regular = mount(props);
    try {
      // The stage stands left of a sheet: the view slides right of it.
      const framed = ask(compact);
      expect(framed.target[0]).toBeGreaterThan(1);
      expect(framed.distance).not.toBeCloseTo(before, 1);
      // Elsewhere a named view keeps the zoom and turns about its target.
      const turned = ask(regular);
      expect(turned.target).toEqual([0, 0, 0]);
      expect(turned.distance).toBeCloseTo(before, 3);
    } finally {
      compact.view.unmount();
      regular.view.unmount();
    }
  });

  // Fitted upright, the model stood in the middle fifth of a screen turned
  // to landscape; one the user had placed stays as placed.
  it('fits again a turned view that was a fit, and only that', () => {
    let size = { width: 393, height: 852 };
    const measure = vi
      .spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect')
      .mockImplementation(
        () =>
          ({
            left: 0,
            top: 0,
            right: size.width,
            bottom: size.height,
            ...size
          }) as DOMRect
      );
    const props = viewerProps();
    const stage = mount(props, true);
    const turn = (next: typeof size) => {
      size = next;
      clock += 5;
      act(() => {
        stage.ask.current!({ since: clock, rescue: true });
      });
      settle();
    };
    try {
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      expect(stage.glides).toHaveBeenCalledTimes(1);
      turn({ width: 852, height: 393 });
      expect(stage.glides).toHaveBeenCalledTimes(2);
    } finally {
      stage.view.unmount();
      measure.mockRestore();
    }
  });

  it('gives nothing back in the regular workspace, whose panels stay', () => {
    const stage = mount();
    try {
      throughASheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(1);
    } finally {
      stage.view.unmount();
    }
  });
});
