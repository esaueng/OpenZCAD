import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import type * as Three from 'three';
import type { AutoFrameRequest } from '../lib/autoFrame';
import type * as FitFrame from '../lib/fitFrame';
import type { ModelViewerProps, SketchModeState } from './ModelViewer';
import type * as PlanePickerRig from './viewer/planePickerRig';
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

/**
 * Whether the stage reads as clear, the model covered by nothing, and what a
 * sheet leaves of it.
 */
const layout = vi.hoisted(() => {
  const stage = { minX: -1, maxX: 0.2, minY: -1, maxY: 1 };
  return { clear: false, stage, BESIDE_SHEET: stage };
});

// happy-dom lays nothing out: stand in a clear stage left of a sheet, with
// the model reading as covered, so a request the guard lets through glides.
vi.mock('../lib/fitFrame', async (importOriginal) => {
  const actual = await importOriginal<typeof FitFrame>();
  return {
    ...actual,
    measureClearStageRequestFrame: () => layout.stage,
    cornersClearOfStage: () => layout.clear
  };
});

/** The sketch planes' rigs, as the viewer builds them. */
const planes = vi.hoisted(() => ({
  rigs: [] as { size: number; disposed: boolean }[]
}));

vi.mock('./viewer/planePickerRig', async (importOriginal) => {
  const actual = await importOriginal<typeof PlanePickerRig>();
  return {
    ...actual,
    buildPlanePickerRig: (
      ...args: Parameters<typeof actual.buildPlanePickerRig>
    ) => {
      const rig = actual.buildPlanePickerRig(...args);
      const drawn = { size: 1, disposed: false };
      planes.rigs.push(drawn);
      const { setSize, dispose } = rig;
      return Object.assign(rig, {
        setSize: (size: number) => {
          drawn.size = size;
          setSize(size);
        },
        dispose: () => {
          drawn.disposed = true;
          dispose();
        }
      });
    }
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
    createElement(ModelViewer, { ...props, clearStageRequests: requests }),
    compact
      ? createElement('section', {
          className: 'compact-sheet',
          'data-detent': 'peek'
        })
      : null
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
  layout.clear = false;
  layout.stage = layout.BESIDE_SHEET;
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

  type StageUnderTest = Pick<ReturnType<typeof mount>, 'ask' | 'view'>;

  const setSheet = ({ view }: StageUnderTest, detent: 'peek' | 'half') =>
    view.container
      .querySelector('.compact-sheet')
      ?.setAttribute('data-detent', detent);

  /** A sheet risen to half, which `asks` for room or, a keypad, does not. */
  function openSheet(stage: StageUnderTest, asks = true) {
    const since = clock;
    setSheet(stage, 'half');
    if (asks) {
      act(() => {
        stage.ask.current!({ since });
      });
    }
    settle();
    return since;
  }

  function closeSheet(stage: StageUnderTest, since: number) {
    clock += 5;
    setSheet(stage, 'peek');
    act(() => {
      stage.ask.current!({ since, giveBack: true });
    });
    settle();
  }

  /** Opens a sheet, then closes it, `between` run while it is up. */
  function throughASheet(stage: StageUnderTest, between = () => {}) {
    const since = openSheet(stage);
    between();
    closeSheet(stage, since);
  }

  /** A stage narrower than a sketch's planes are drawn. */
  const NARROW = { minX: -1, maxX: -0.4, minY: -1, maxY: 1 };

  const UPRIGHT = { width: 393, height: 852 };
  const SIDEWAYS = { width: 852, height: 393 };

  /** A canvas of `UPRIGHT`'s size, until `turn` gives it another. */
  function measuredCanvas() {
    let size = UPRIGHT;
    vi.spyOn(
      HTMLCanvasElement.prototype,
      'getBoundingClientRect'
    ).mockImplementation(() => new DOMRect(0, 0, size.width, size.height));
    return (stage: StageUnderTest, next: typeof size) => {
      size = next;
      clock += 5;
      act(() => {
        stage.ask.current!({ since: clock, rescue: true });
      });
      settle();
    };
  }

  /** A sketch on the XY plane, framed on what is drawn at `points`. */
  const sketchOn = (
    origin: { x: number; y: number; z: number },
    points: { x: number; y: number; z: number }[] = []
  ): SketchModeState => ({
    basis: {
      origin,
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    },
    frame: points.length > 0 ? { kind: 'content', points } : null,
    tool: 'select',
    circleMode: 'center-radius',
    rectangleMode: 'corner',
    polygonSides: 6,
    snapStep: null,
    gridVisible: true,
    geometrySnapEnabled: false,
    inferenceEnabled: false,
    snapTolerancePx: 8,
    drawing: false,
    objects: [],
    profiles: [],
    selectedObjectId: null,
    parameterScope: {},
    diagnosticPoints: [],
    constraintDiagnosticObjectIds: [],
    definedObjectIds: [],
    dimensions: []
  });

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
      openSheet(stage);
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
      });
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

  // Front, tapped over a part just fitted, turned about a target the fit had
  // slid off the part's middle: it stood against the left edge, in view.
  it('fits a named view of a part nobody has moved since it was fitted', () => {
    layout.clear = true;
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      clock += 5;
      const top = { view: 'top' as const, nonce: 1, requestedAt: clock };
      stage.rerender({ ...props, fitSignal: 1, viewRequest: top });
      settle();
      const fitted = settled(stage.glides).at(-1)!;
      // Placed by hand since, it keeps its zoom and turns about its target.
      swipe(stage.view);
      clock += 5;
      const again = { view: 'top' as const, nonce: 2, requestedAt: clock };
      stage.rerender({ ...props, fitSignal: 1, viewRequest: again });
      settle();
      const turned = settled(stage.glides).at(-1)!;
      expect(turned.slice(0, 2)).not.toEqual(fitted.slice(0, 2));
    } finally {
      stage.view.unmount();
    }
  });

  // Top, chosen on the phone's Display page, stayed small in the top half of
  // the stage once the page had closed. Fit is the user placing the view: it
  // stays where they put it (compact-panel-density.spec.ts).
  it.each([
    ['a named view', 1],
    ['Fit', 0]
  ])('as the sheet closes, fits %s again %i times', (asked, times) => {
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      const since = openSheet(stage);
      clock += 5;
      stage.rerender(
        asked === 'Fit'
          ? { ...props, fitSignal: 1 }
          : {
              ...props,
              viewRequest: { view: 'top', nonce: 1, requestedAt: clock }
            }
      );
      settle();
      stage.glides.mockClear();
      closeSheet(stage, since);
      expect(stage.glides).toHaveBeenCalledTimes(times);
    } finally {
      stage.view.unmount();
    }
  });

  // Fitted upright, the model stood in the middle fifth of a screen turned
  // to landscape; one the user had placed stays as placed.
  it('fits again a turned view that was a fit, and only that', () => {
    const turn = measuredCanvas();
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      expect(stage.glides).toHaveBeenCalledTimes(1);
      turn(stage, SIDEWAYS);
      expect(stage.glides).toHaveBeenCalledTimes(2);
      layout.clear = true;
      swipe(stage.view);
      turn(stage, UPRIGHT);
      expect(stage.glides).toHaveBeenCalledTimes(2);
    } finally {
      stage.view.unmount();
    }
  });

  // The turn's refit kept the view from before it, measured as this
  // screen's: History, opened and closed after it, brought that back, and
  // the model stood tiny in the middle of the landscape stage.
  it('gives a sheet opened after a turn the turned view back', () => {
    const turn = measuredCanvas();
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      turn(stage, SIDEWAYS);
      const [upright, sideways] = settled(stage.glides);
      expect(sideways![0]).not.toBeCloseTo(upright![0]!, 1);
      throughASheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(4);
      near(settled(stage.glides).at(-1)!, sideways!);
    } finally {
      stage.view.unmount();
    }
  });

  // Fit pressed with the sheet up, then a turn: nothing earlier is held, and
  // the model was fitted beside a sheet that then goes.
  it('gives the room of a sheet turned under back as a fit', () => {
    const turn = measuredCanvas();
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      const since = openSheet(stage);
      clock += 5;
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      turn(stage, SIDEWAYS);
      const sideways = settled(stage.glides).at(-1)!;
      stage.glides.mockClear();
      closeSheet(stage, since);
      expect(stage.glides).toHaveBeenCalledTimes(1);
      near(settled(stage.glides)[0]!, sideways);
    } finally {
      stage.view.unmount();
    }
  });

  // The sheet's own reframe counted as the last fit, and still did once the
  // view the user had placed was back.
  it('leaves a placed view alone on a turn after a sheet came and went', () => {
    const turn = measuredCanvas();
    const stage = mount(viewerProps(), true);
    try {
      swipe(stage.view);
      clock += 5;
      throughASheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(2);
      layout.clear = true;
      turn(stage, SIDEWAYS);
      expect(stage.glides).toHaveBeenCalledTimes(2);
    } finally {
      stage.view.unmount();
    }
  });

  it('still fits again on that turn a view that was a fit', () => {
    const turn = measuredCanvas();
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      stage.rerender({ ...props, fitSignal: 1 });
      settle();
      throughASheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(3);
      layout.clear = true;
      turn(stage, SIDEWAYS);
      expect(stage.glides).toHaveBeenCalledTimes(4);
    } finally {
      stage.view.unmount();
    }
  });

  // With the body off the screen, every keypad or page that closed in a
  // sketch threw the camera back to it.
  it('stays on a sketch drawn away from the body as a sheet closes', () => {
    const at = { x: 600, y: 0, z: 0 };
    const stage = mount(
      {
        ...viewerProps(),
        sketchMode: sketchOn(at, [at, { x: 640, y: 30, z: 0 }])
      },
      true
    );
    try {
      closeSheet(stage, openSheet(stage, false));
      throughASheet(stage);
      expect(stage.glides).not.toHaveBeenCalled();
    } finally {
      stage.view.unmount();
    }
  });

  it('makes room in a sketch for the drawing as well as the body', () => {
    const room = (points: { x: number; y: number; z: number }[]) => {
      const stage = mount(
        {
          ...viewerProps(),
          // Already square to the plane, so the sketch keeps this framing.
          initialView: {
            position: [40, 0, 400],
            target: [40, 0, 0],
            orthographicZoom: 1
          },
          sketchMode: sketchOn({ x: 0, y: 0, z: 0 }, points)
        },
        true
      );
      try {
        openSheet(stage);
        expect(stage.glides).toHaveBeenCalledTimes(1);
        return stage.glides.mock.calls[0]![0];
      } finally {
        stage.view.unmount();
      }
    };
    const body = room([]);
    const both = room([
      { x: 60, y: 0, z: 0 },
      { x: 100, y: 10, z: 0 }
    ]);
    // From 40 mm of body to 120 mm of body and drawing.
    expect(both.position.distanceTo(both.target)).toBeGreaterThan(
      body.position.distanceTo(body.target) * 2
    );
  });

  it('makes room for a project’s first sketch, drawn with no body yet', () => {
    const stage = mount(
      {
        ...viewerProps(),
        bodies: [],
        initialView: {
          position: [40, 0, 400],
          target: [40, 0, 0],
          orthographicZoom: 1
        },
        sketchMode: sketchOn({ x: 0, y: 0, z: 0 }, [
          { x: 60, y: 0, z: 0 },
          { x: 100, y: 10, z: 0 }
        ])
      },
      true
    );
    try {
      openSheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(1);
    } finally {
      stage.view.unmount();
    }
  });

  // The plane prompt stands at half: the camera had made room for it, and
  // Finish came back to that, small in the top of a stage with no sheet.
  it('comes back from a sketch to the view from before its plane prompt', () => {
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      const since = openSheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(1);
      const sketching = {
        ...props,
        sketchMode: sketchOn({ x: 0, y: 0, z: 0 })
      };
      stage.rerender(sketching);
      settle();
      closeSheet(stage, since);
      stage.rerender(props);
      settle();
      near(settled(stage.glides).at(-1)!, [140, -160, 120, 0, 0, 0]);
      stage.glides.mockClear();
      // Moved with the prompt up, the view on screen is the one to keep.
      const again = openSheet(stage);
      swipe(stage.view);
      clock += 5;
      stage.rerender({ ...sketching });
      settle();
      closeSheet(stage, again);
      stage.rerender(props);
      settle();
      expect(settled(stage.glides).at(-1)![0]).not.toBeCloseTo(140, 0);
    } finally {
      stage.view.unmount();
    }
  });

  // A phone's sheet stood over the origin's planes in an empty project, all
  // but a sliver of them, while it said to tap one.
  describe('the planes of a sketch with nothing made yet', () => {
    const empty = () => ({ ...viewerProps(), bodies: [], initialView: null });
    const armed = () => ({ ...empty(), planePickerArmed: true });
    const from = (glides: ReturnType<typeof mount>['glides']) => {
      const [[pose]] = glides.mock.calls.slice(-1) as [
        [(typeof glides.mock.calls)[0][0]]
      ];
      return { at: pose.position.toArray(), to: pose.target.toArray() };
    };
    /** Sketch tapped: its planes armed, and its sheet up. */
    const opening = () => {
      const stage = mount(empty(), true);
      stage.rerender(armed());
      const since = openSheet(stage);
      return { stage, since };
    };

    it('are brought beside the sheet, and the view given back', () => {
      const { stage, since } = opening();
      try {
        expect(stage.glides).toHaveBeenCalledTimes(1);
        const beside = from(stage.glides);
        stage.rerender(empty());
        closeSheet(stage, since);
        expect(stage.glides).toHaveBeenCalledTimes(2);
        const back = from(stage.glides);
        // From the same place: the look past them is all that moved.
        near(back.at, beside.at);
        expect(back.to[0]).not.toBeCloseTo(beside.to[0], 1);
      } finally {
        stage.view.unmount();
      }
    });

    it('are brought into a turned screen, the first view still given back', () => {
      const turn = measuredCanvas();
      const { stage, since } = opening();
      try {
        const beside = from(stage.glides);
        turn(stage, SIDEWAYS);
        stage.rerender(empty());
        closeSheet(stage, since);
        near(from(stage.glides).at, beside.at);
        expect(from(stage.glides).to[0]).not.toBeCloseTo(beside.to[0], 1);
      } finally {
        stage.view.unmount();
      }
    });

    it('stay where a hand puts them', () => {
      const { stage, since } = opening();
      try {
        clock += 5;
        swipe(stage.view);
        stage.glides.mockClear();
        stage.rerender(empty());
        closeSheet(stage, since);
        expect(stage.glides).not.toHaveBeenCalled();
      } finally {
        stage.view.unmount();
      }
    });

    // Pulled down to look round, the sheet left them small and off to one
    // side of a stage with nothing on it.
    it('are full size again, and the view given back, as the sheet is pulled down', () => {
      layout.stage = { ...NARROW, maxX: -0.6 };
      const { stage, since } = opening();
      try {
        const beside = from(stage.glides);
        expect(planes.rigs.at(-1)!.size).toBeLessThan(1);
        closeSheet(stage, since);
        expect(planes.rigs.at(-1)).toEqual({ size: 1, disposed: false });
        expect(stage.glides).toHaveBeenCalledTimes(2);
        near(from(stage.glides).at, beside.at);
        expect(from(stage.glides).to[0]).not.toBeCloseTo(beside.to[0], 1);
        // Pulled up again they are brought beside it as before.
        openSheet(stage);
        expect(planes.rigs.at(-1)!.size).toBeLessThan(1);
        near(from(stage.glides).to, beside.to);
      } finally {
        stage.view.unmount();
      }
    });
  });

  describe('the planes of a sketch beside a part', () => {
    const armed = () => ({ ...viewerProps(), planePickerArmed: true });
    beforeEach(() => {
      layout.stage = NARROW;
    });
    const distances = (glides: ReturnType<typeof mount>['glides']) =>
      glides.mock.calls.map(([pose]) => pose.position.distanceTo(pose.target));

    it('are full size again as the sheet is pulled down', () => {
      const stage = mount(armed(), true);
      try {
        const since = openSheet(stage);
        expect(planes.rigs.at(-1)!.size).toBeLessThan(1);
        closeSheet(stage, since);
        expect(planes.rigs.at(-1)).toEqual({ size: 1, disposed: false });
        near(settled(stage.glides).at(-1)!, [140, -160, 120, 0, 0, 0]);
      } finally {
        stage.view.unmount();
      }
    });

    // Cancel tapped as the part glided clear of the sheet: a second turn
    // then brought planes no longer shown into view.
    it('are not looked for once the prompt has gone', () => {
      const run = (cancel: boolean) => {
        const stage = mount(armed(), true);
        try {
          const since = clock;
          setSheet(stage, 'half');
          act(() => {
            stage.ask.current!({ since });
          });
          while (stage.glides.mock.calls.length === 0) step();
          if (cancel) stage.rerender(viewerProps());
          settle();
          return stage.glides.mock.calls.length;
        } finally {
          stage.view.unmount();
        }
      };
      expect(run(false)).toBe(2);
      expect(run(true)).toBe(1);
    });

    // Turned with the prompt up, the part is fitted beside it. That view was
    // kept as the one from before it, and Cancel left the part small and to
    // one side of an empty stage.
    it.each(['perspective', 'orthographic'] as const)(
      'leave the part fitted to the freed stage after a turn and Cancel (%s)',
      (projection) => {
        const turn = measuredCanvas();
        const stage = mount({ ...armed(), projection }, true);
        try {
          // Both in plain view as the sheet rises: nothing is held.
          layout.clear = true;
          const since = openSheet(stage, false);
          stage.rerender({ ...armed(), projection, fitSignal: 1 });
          settle();
          layout.clear = false;
          stage.glides.mockClear();
          turn(stage, SIDEWAYS);
          // The part's fit, then the look past the planes.
          expect(stage.glides).toHaveBeenCalledTimes(2);
          const [beside] = distances(stage.glides);
          stage.glides.mockClear();
          layout.stage = layout.BESIDE_SHEET;
          stage.rerender({ ...viewerProps(), projection, fitSignal: 1 });
          closeSheet(stage, since);
          expect(stage.glides).toHaveBeenCalledTimes(1);
          expect(distances(stage.glides)[0]).toBeLessThan(beside! * 0.8);
        } finally {
          stage.view.unmount();
        }
      }
    );
  });

  // The sketch gives back the view from before it, and what that view was:
  // Fit pressed in the sketch had the next turn refit one the user placed.
  it.each([
    ['a fit', true],
    ['a placed view', false]
  ])('comes back from a sketch to %s as such', (_, fitted) => {
    const turn = measuredCanvas();
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      if (fitted) stage.rerender({ ...props, fitSignal: 1 });
      else swipe(stage.view);
      settle();
      const out = { ...props, fitSignal: fitted ? 1 : 0 };
      const sketch = { ...out, sketchMode: sketchOn({ x: 0, y: 0, z: 0 }) };
      stage.rerender(sketch);
      settle();
      if (fitted) swipe(stage.view);
      else stage.rerender({ ...sketch, fitSignal: 1 });
      settle();
      stage.rerender({ ...out, fitSignal: 1 });
      settle();
      stage.glides.mockClear();
      layout.clear = true;
      turn(stage, SIDEWAYS);
      expect(stage.glides).toHaveBeenCalledTimes(fitted ? 1 : 0);
    } finally {
      stage.view.unmount();
    }
  });

  /** A preview of `PLATE` grown to `half` wide each way by a typed value. */
  const grown = (half: number) => {
    const plate = {
      ...PLATE,
      bbox: {
        min: { x: -half, y: -half, z: -1 },
        max: { x: half, y: half, z: 1 }
      },
      mesh: {
        ...PLATE.mesh,
        vertices: Float32Array.of(
          -half,
          -half,
          1,
          half,
          -half,
          1,
          half,
          half,
          1
        )
      }
    } as unknown as ModelViewerProps['bodies'][number];
    return {
      bodies: [plate],
      creationFrame: {
        before: {},
        after: { plate },
        features: []
      } as unknown as AutoFrameRequest
    };
  };

  // A box typed 100 mm wide was framed as its keypad closed, then the camera
  // glided back to the view from before and the box ran off both sides.
  it.each([
    ['its keypad', false],
    ['a sheet the camera had made room for', true]
  ])('fits a typed size again in the room %s leaves', (_, asks) => {
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      const since = openSheet(stage, asks);
      stage.glides.mockClear();
      stage.rerender({ ...props, ...grown(200) });
      settle();
      expect(stage.glides).toHaveBeenCalledTimes(1);
      const framed = stage.glides.mock.calls[0]![0];
      closeSheet(stage, since);
      expect(stage.glides).toHaveBeenCalledTimes(2);
      const fitted = stage.glides.mock.calls[1]![0];
      // The same box, from as far back; the view before stood at 240.
      expect(framed.position.distanceTo(framed.target)).toBeGreaterThan(600);
      expect(fitted.position.distanceTo(fitted.target)).toBeGreaterThan(600);
    } finally {
      stage.view.unmount();
    }
  });

  it('fits what is being made there, not the whole project', () => {
    const props = viewerProps();
    const { bodies, creationFrame } = grown(200);
    const far = {
      ...PLATE,
      bodyId: 'far',
      mesh: {
        ...PLATE.mesh,
        vertices: PLATE.mesh.vertices.map((value, index) =>
          index % 3 === 0 ? value + 5000 : value
        )
      }
    } as unknown as ModelViewerProps['bodies'][number];
    const stage = mount({ ...props, bodies: [far] }, true);
    try {
      const since = openSheet(stage, false);
      stage.glides.mockClear();
      stage.rerender({
        ...props,
        bodies: [far, ...bodies],
        creationFrame: {
          ...creationFrame,
          before: { far } as never,
          after: { ...creationFrame.after, far } as never
        }
      });
      settle();
      closeSheet(stage, since);
      const fitted = stage.glides.mock.calls.at(-1)![0];
      expect(stage.glides).toHaveBeenCalledTimes(2);
      expect(Math.abs(fitted.target.x)).toBeLessThan(500);
    } finally {
      stage.view.unmount();
    }
  });

  // A preview slower than its keypad, or a pattern's first with no sheet up.
  it('owes the next sheet nothing for a frame made with none up', () => {
    const props = viewerProps();
    const stage = mount(props, true);
    try {
      stage.rerender({ ...props, ...grown(200) });
      settle();
      const framed = settled(stage.glides)[0]!;
      clock += 5;
      closeSheet(stage, openSheet(stage, false));
      expect(stage.glides).toHaveBeenCalledTimes(1);
      throughASheet(stage);
      expect(stage.glides).toHaveBeenCalledTimes(3);
      near(settled(stage.glides).at(-1)!, framed);
    } finally {
      stage.view.unmount();
    }
  });

  // A Linear pattern framed its copies as it opened, and cancelled it left
  // the box at 40% of its size.
  describe('a command cancelled after its preview was framed', () => {
    const framed = () => {
      const props = viewerProps();
      const stage = mount(props);
      stage.rerender({ ...props, ...grown(200) });
      settle();
      expect(stage.glides).toHaveBeenCalledTimes(1);
      return { props, stage };
    };

    it('gives back the view from before the framing', () => {
      const { props, stage } = framed();
      try {
        // Framed again as its direction changes: still the first view's.
        stage.rerender({ ...props, ...grown(900) });
        settle();
        expect(stage.glides).toHaveBeenCalledTimes(2);
        stage.rerender({ ...props, creationFrame: 'cancelled' });
        settle();
        const { position, target } = props.initialView!;
        near(settled(stage.glides).at(-1)!, [...position, ...target]);
        expect(stage.glides).toHaveBeenCalledTimes(3);
      } finally {
        stage.view.unmount();
      }
    });

    it('leaves a view the user has moved since', () => {
      const { props, stage } = framed();
      try {
        swipe(stage.view);
        stage.rerender({ ...props, creationFrame: 'cancelled' });
        settle();
        expect(stage.glides).toHaveBeenCalledTimes(1);
      } finally {
        stage.view.unmount();
      }
    });

    it('stays where the made body was framed once it is committed', () => {
      const { props, stage } = framed();
      try {
        stage.rerender({ ...props, bodies: grown(200).bodies });
        settle();
        stage.rerender({ ...props, creationFrame: 'cancelled' });
        settle();
        expect(stage.glides).toHaveBeenCalledTimes(1);
      } finally {
        stage.view.unmount();
      }
    });
  });

  describe('a zoom the screen was turned over', () => {
    const observers: ((entries: never[]) => void)[] = [];
    beforeEach(() => {
      observers.length = 0;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(run: (entries: never[]) => void) {
            observers.push(run);
          }
          observe() {}
          disconnect() {}
          unobserve() {}
        }
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const resizeTo = (width: number) => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(
        width
      );
      act(() => observers.forEach((run) => run([])));
      settle();
    };
    /** Close to one corner of the plate. */
    const close: ModelViewerProps['initialView'] = {
      position: [14, -16, 12],
      target: [10, 0, 0],
      orthographicZoom: 1
    };

    it('is what a sheet opened over it leaves alone', () => {
      const stage = mount({ ...viewerProps(), initialView: close }, true);
      try {
        resizeTo(700);
        openSheet(stage);
        expect(stage.glides).not.toHaveBeenCalled();
      } finally {
        stage.view.unmount();
      }
    });

    // Recorded in the sketch, it had History cover the model afterwards.
    it('is forgotten with the sketch it was made in', () => {
      const props = viewerProps();
      const stage = mount(props, true);
      try {
        const drawn = [
          { x: 0, y: 0, z: 0 },
          { x: 2, y: 2, z: 0 }
        ];
        stage.rerender({
          ...props,
          sketchMode: sketchOn({ x: 0, y: 0, z: 0 }, drawn)
        });
        settle();
        resizeTo(700);
        stage.rerender(props);
        settle();
        stage.glides.mockClear();
        openSheet(stage);
        expect(stage.glides).toHaveBeenCalledTimes(1);
      } finally {
        stage.view.unmount();
      }
    });

    it.each(['autoFrame', 'creationFrame'] as const)(
      'is forgotten once the app frames a new body (%s)',
      (prop) => {
        const props = { ...viewerProps(), initialView: close };
        const stage = mount(props, true);
        try {
          resizeTo(700);
          const { bodies, creationFrame } = grown(200);
          stage.rerender({ ...props, bodies, [prop]: creationFrame });
          settle();
          expect(stage.glides).toHaveBeenCalledTimes(1);
          openSheet(stage);
          expect(stage.glides).toHaveBeenCalledTimes(2);
        } finally {
          stage.view.unmount();
        }
      }
    );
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
