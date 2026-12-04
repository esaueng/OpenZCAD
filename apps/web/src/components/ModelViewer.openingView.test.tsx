import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import type * as Three from 'three';
import type { ViewportCameraState } from '@openzcad/viewport';
import type { ModelViewerProps } from './ModelViewer';
import { useProjectView } from '../hooks/useProjectView';
import { loadProjectView } from '../lib/workspaceSession';

/**
 * S4: a restored session shows its bodies one by one, so the automatic
 * opening fit of a project with no remembered camera first frames a part of
 * the model. That fit is provisional: no path that remembers the camera (the
 * live pose a reload flushes, the controller's settle, a settings write) may
 * keep it, and it follows the model until the projection is complete, then
 * is saved once. Anything the user does to the camera ends it.
 *
 * Driven through the real viewer and the real `useProjectView`, over a
 * stand-in for WebGLRenderer.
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
    private ratio = 1;
    constructor() {
      this.domElement = document.createElement('canvas');
    }
    setSize() {}
    setPixelRatio(value: number) {
      this.ratio = value;
    }
    getPixelRatio() {
      return this.ratio;
    }
    setClearColor() {}
    render() {}
    getContext() {
      return { isContextLost: () => false, getExtension: () => null };
    }
    dispose() {}
    forceContextLoss() {}
    compile() {}
    compileAsync() {
      return Promise.resolve();
    }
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

const { ModelViewer } = await import('./ModelViewer');

const PROJECT = 'opening-view';

/** A flat square body from `min` to `max` in X and Y. */
function plate(bodyId: string, min: number, max: number) {
  return {
    bodyId,
    name: bodyId,
    source: 'primitive',
    color: '#334455',
    faceCount: 1,
    consumed: false,
    exportableStep: true,
    bbox: { min: { x: min, y: min, z: 0 }, max: { x: max, y: max, z: 0 } },
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.of(
        min,
        min,
        0,
        max,
        min,
        0,
        max,
        max,
        0,
        min,
        max,
        0
      ),
      indices: Uint32Array.of(0, 1, 2, 0, 2, 3)
    }
  };
}

const small = plate('small', -1, 1);
const large = plate('large', 200, 400);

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

/** Every prop the viewer reads, at its idle value. */
function idleProps(): Record<string, unknown> {
  const props: Record<string, unknown> = {
    bodies: [],
    sketches: [],
    measurementAnnotations: [],
    selectedBodyIds: [],
    selectedTopology: null,
    previewFaceHighlights: [],
    selectedEdges: [],
    pickListEnabled: true,
    settings: { showGrid: true, displayMode: 'shaded-edges' },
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
    initialView: null,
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
  for (const name of CALLBACKS) props[name] = () => false;
  for (const name of REFS) props[name] = { current: null };
  return props;
}

/** Every pose the viewer reported, in order. */
const reports: ViewportCameraState[] = [];

/** The workspace's wiring: the viewer reports into the project's view. */
function Workspace(props: {
  bodies: unknown[];
  analysis: 'pending' | 'ready';
  version: number;
  projection?: 'perspective' | 'orthographic';
}) {
  const view = useProjectView(PROJECT);
  const base = idleProps();
  return createElement(ModelViewer, {
    ...base,
    bodies: props.bodies,
    projection: props.projection ?? 'perspective',
    geometryTrace: {
      projectId: PROJECT,
      version: props.version,
      analysis: props.analysis
    },
    onViewChange: (camera: ViewportCameraState) => {
      reports.push(camera);
      view.onCameraChange(PROJECT, camera);
    },
    onViewSettled: (camera: ViewportCameraState) =>
      view.onCameraSettled(PROJECT, camera)
  } as unknown as ModelViewerProps);
}

const savedCamera = () => loadProjectView(PROJECT)?.camera ?? null;

const LAYOUT_KEYS = [
  ['clientWidth', 800],
  ['offsetWidth', 800],
  ['clientHeight', 600],
  ['offsetHeight', 600]
] as const;
const layoutDescriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  for (const [key, value] of LAYOUT_KEYS) {
    layoutDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)
    );
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get: () => value
    });
  }
});

afterAll(() => {
  for (const [key] of LAYOUT_KEYS) {
    const descriptor = layoutDescriptors.get(key);
    if (descriptor) {
      Object.defineProperty(HTMLElement.prototype, key, descriptor);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    }
  }
});

beforeEach(() => {
  reports.length = 0;
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const settle = () =>
  act(() => {
    vi.advanceTimersByTime(3000);
  });

describe('the opening view of a model still arriving', () => {
  it('is never saved by the controller settle, and is saved framing the whole model once complete', () => {
    const view = render(
      createElement(Workspace, {
        bodies: [small],
        analysis: 'pending',
        version: 1
      })
    );
    settle();
    expect(savedCamera()).toBeNull();

    const both = [small, large];
    view.rerender(
      createElement(Workspace, {
        bodies: both,
        analysis: 'pending',
        version: 1
      })
    );
    settle();
    expect(savedCamera()).toBeNull();

    // The analysis completes without new bodies.
    view.rerender(
      createElement(Workspace, {
        bodies: both,
        analysis: 'ready',
        version: 1
      })
    );
    settle();
    const saved = savedCamera();
    expect(saved).not.toBeNull();
    // Framed on the whole model, whose centre is far from the first body's.
    expect(saved!.target[0]).toBeGreaterThan(100);
    view.unmount();
  });

  it('is never saved by the flush of a reload', () => {
    const view = render(
      createElement(Workspace, {
        bodies: [small],
        analysis: 'pending',
        version: 1
      })
    );
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(savedCamera()).toBeNull();
    settle();
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(savedCamera()).toBeNull();
    view.unmount();
  });

  it('is never refitted over an orthographic zoom made while the model arrives', () => {
    const view = render(
      createElement(Workspace, {
        bodies: [small],
        analysis: 'pending',
        version: 1,
        projection: 'orthographic'
      })
    );
    settle();
    const canvas = view.container.querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    // A mouse wheel notch at the centre: an orthographic zoom about the
    // target, which moves neither the camera nor the target.
    const notch = new WheelEvent('wheel', {
      deltaY: -3,
      deltaMode: 1,
      bubbles: true,
      cancelable: true,
      clientX: 400,
      clientY: 300
    });
    // happy-dom leaves a wheel event's buttons unset.
    Object.defineProperty(notch, 'buttons', { value: 0 });
    act(() => {
      canvas.dispatchEvent(notch);
    });
    settle();
    const zoomed = reports.length;

    for (const analysis of ['pending', 'ready'] as const) {
      view.rerender(
        createElement(Workspace, {
          bodies: [small, large],
          analysis,
          version: 1,
          projection: 'orthographic'
        })
      );
      settle();
    }
    // A refit would frame the large body, far from the small one.
    expect(reports.slice(zoomed).map((pose) => pose.target)).toEqual(
      reports.slice(zoomed).map(() => [0, 0, 0])
    );
    expect(savedCamera()?.target ?? [0, 0, 0]).toEqual([0, 0, 0]);
    view.unmount();
  });
});
