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
import { createElement, useEffect, useState } from 'react';
import { act, render } from '@testing-library/react';
import type * as Three from 'three';
import type { ViewportCameraState } from '@openzcad/viewport';
import type { ModelViewerProps } from './ModelViewer';
import { useProjectView } from '../hooks/useProjectView';
import { loadProjectView, saveProjectView } from '../lib/workspaceSession';

/**
 * S4: a restored kernel session is shown body by body only for a project
 * whose viewer opens on a remembered camera (`progressiveRestore`, decided
 * by `useProjectView.restoredCamera`). That viewer never moves or saves its
 * camera as bodies arrive, or when a refused restore withdraws them. A
 * project with none is sent its complete model once, and the viewer frames
 * and saves it once, as any open does.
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
const settled: ViewportCameraState[] = [];

const DEFAULTS = {
  projection: 'perspective' as const,
  showGrid: true,
  displayMode: 'shaded-edges' as const,
  reducedMotion: false,
  zoomToCursor: true,
  middleDrag: 'pan' as const,
  orbitMode: 'free' as const,
  pointerNavigation: 'auto' as const
};

/**
 * The workspace's wiring: the project's view is restored before its viewer
 * mounts (as opening a project does), and the viewer reports into it.
 */
function Workspace(props: {
  bodies: unknown[];
  analysis: 'pending' | 'ready';
  onRestored?: (progressive: boolean) => void;
}) {
  const view = useProjectView(PROJECT);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    view.restore(PROJECT, DEFAULTS, 'mm');
    props.onRestored?.(view.restoredCamera(PROJECT));
    setRestored(true);
    // Once, as an open does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!restored) return null;
  return createElement(ModelViewer, {
    ...idleProps(),
    bodies: props.bodies,
    initialView: view.initialView,
    geometryTrace: { projectId: PROJECT, version: 1, analysis: props.analysis },
    onViewChange: (camera: ViewportCameraState) => {
      reports.push(camera);
      view.onCameraChange(PROJECT, camera);
    },
    onViewSettled: (camera: ViewportCameraState) => {
      settled.push(camera);
      view.onCameraSettled(PROJECT, camera);
    }
  } as unknown as ModelViewerProps);
}

const savedCamera = () => loadProjectView(PROJECT)?.camera ?? null;

const REMEMBERED: ViewportCameraState = {
  position: [30, -40, 25],
  target: [1, 2, 0],
  orthographicZoom: 1,
  orthographicHalfHeight: 20
};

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
  settled.length = 0;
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

const workspace = (
  bodies: unknown[],
  analysis: 'pending' | 'ready',
  onRestored?: (progressive: boolean) => void
) => createElement(Workspace, { bodies, analysis, onRestored });

describe('a restored model under a remembered camera', () => {
  it.each([
    ['arriving body by body', [[small], [small, large]]],
    // A refused restore withdraws what it showed; the replay follows.
    ['withdrawn and replayed', [[small], [], [small, large]]]
  ])('never moves or saves the camera, %s', (_case, steps) => {
    saveProjectView(PROJECT, {
      camera: REMEMBERED,
      projection: 'perspective',
      settings: { showGrid: true, displayMode: 'shaded-edges' },
      hiddenBodyIds: [],
      units: 'mm'
    });
    let progressive: boolean | undefined;
    const view = render(
      workspace([], 'pending', (value) => (progressive = value))
    );
    settle();
    expect(progressive).toBe(true);
    // Opened on the remembered pose (as the viewer reports it back).
    const opened = savedCamera()!;
    opened.position.forEach((value, axis) =>
      expect(value).toBeCloseTo(REMEMBERED.position[axis]!, 6)
    );
    expect(opened.target).toEqual(REMEMBERED.target);
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    const shown = reports.length;
    const saved = settled.length;
    for (const bodies of steps) {
      view.rerender(workspace(bodies, 'pending'));
      settle();
    }
    view.rerender(workspace([small, large], 'ready'));
    settle();
    expect(reports.length).toBe(shown);
    expect(settled.length).toBe(saved);
    expect(writes).not.toHaveBeenCalled();
    expect(savedCamera()).toEqual(opened);
    writes.mockRestore();
    view.unmount();
  });
});

describe('a restored model with no remembered camera', () => {
  it('is framed whole and saved, from the one complete projection it is sent', () => {
    let progressive: boolean | undefined;
    const view = render(
      workspace([], 'pending', (value) => (progressive = value))
    );
    settle();
    // Not shown body by body: the worker sends the complete model only.
    expect(progressive).toBe(false);
    expect(savedCamera()).toBeNull();
    view.rerender(workspace([small, large], 'ready'));
    settle();
    expect(settled.length).toBeGreaterThan(0);
    // Every pose it saved frames the whole model, far from the first body.
    for (const pose of settled) expect(pose.target[0]).toBeGreaterThan(100);
    expect(savedCamera()!.target[0]).toBeGreaterThan(100);
    view.unmount();
  });
});
