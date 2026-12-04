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
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type DerivedState,
  type GeometryReadyState
} from '@openzcad/shared';
import type { CommandManager } from '@openzcad/command-system';
import { useProjectView } from '../hooks/useProjectView';
import { useGeometryWorker } from '../hooks/useGeometryWorker';
import { ProjectionSender } from '../lib/projectionStream';
import type { GeometryWorkerResult } from '../worker/geometryWorker';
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

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<GeometryWorkerResult>) => void) | null =
    null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.instances.push(this);
  }
  emit(message: GeometryWorkerResult) {
    this.onmessage?.({ data: message } as MessageEvent<GeometryWorkerResult>);
  }
}

/**
 * The app's wiring of a restore: the real `useGeometryWorker` asks
 * `useProjectView.restoredCamera` at receipt (`showRestoreProgressively`),
 * and a view reset withholds what was shown before the viewer remounts
 * without a camera (`App`'s `resetView`).
 */
function LiveWorkspace(props: {
  manager: CommandManager;
  resetRef: { current: (() => void) | null };
  shown: string[][];
}) {
  const document = props.manager.document;
  const projectId = document.projectId;
  const view = useProjectView(projectId);
  const [restored, setRestored] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [geometry, setGeometry] = useState<GeometryReadyState | null>(null);
  const [derived, setDerived] = useState<DerivedState | null>(null);
  const worker = useGeometryWorker({
    manager: () => props.manager,
    onDerived: setDerived,
    onGeometryReady: (next) => setGeometry(next),
    onError: () => {},
    showRestoreProgressively: (id) => view.restoredCamera(id)
  });
  useEffect(() => {
    view.restore(projectId, DEFAULTS, 'mm');
    worker.sync(document, [], {
      persistSession: true,
      progressiveRestore: view.restoredCamera(projectId)
    });
    setRestored(true);
    // Once, as an open does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  props.resetRef.current = () => {
    worker.withholdRestoreDisplay();
    view.forget();
    setGeneration((value) => value + 1);
  };
  if (!restored) return null;
  const bodies = Object.values(
    (derived ?? geometry)?.bodyRepresentations ?? {}
  );
  props.shown.push(bodies.map((body) => body.bodyId));
  return createElement(ModelViewer, {
    ...idleProps(),
    key: `view-${generation}`,
    bodies,
    initialView: view.initialView,
    geometryTrace: {
      projectId,
      version: document.version,
      analysis: derived ? 'ready' : 'pending'
    },
    onViewChange: (camera: ViewportCameraState) => {
      reports.push(camera);
      view.onCameraChange(projectId, camera);
    },
    onViewSettled: (camera: ViewportCameraState) => {
      settled.push(camera);
      view.onCameraSettled(projectId, camera);
    }
  } as unknown as ModelViewerProps);
}

describe('a restore whose remembered camera is reset while it is shown', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes back what it showed and frames only the complete model, once', () => {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    const document = createProjectDocument('Restore reset', toUserId('user'));
    const projectId = document.projectId;
    const savedView = () => loadProjectView(projectId)?.camera ?? null;
    saveProjectView(projectId, {
      camera: REMEMBERED,
      projection: 'perspective',
      settings: { showGrid: true, displayMode: 'shaded-edges' },
      hiddenBodyIds: [],
      units: 'mm'
    });
    const manager = { document } as CommandManager;
    const resetRef: { current: (() => void) | null } = { current: null };
    const shown: string[][] = [];
    const view = render(
      createElement(LiveWorkspace, { manager, resetRef, shown })
    );
    settle();
    const worker = FakeWorker.instances.at(-1)!;
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sync', progressiveRestore: true })
    );
    const sender = new ProjectionSender('restore-reset');
    const restorePacket = (bodies: unknown[]) =>
      act(() => {
        worker.emit({
          type: 'projection-delta',
          projectId,
          version: document.version,
          restore: true,
          packet: sender.encode(projectId, {
            bodyRepresentations: Object.fromEntries(
              bodies.map((body) => [(body as { bodyId: string }).bodyId, body])
            ),
            warnings: [],
            featureWarnings: [],
            updatedAt: document.derived.updatedAt,
            analysis: 'pending'
          } as GeometryReadyState)
        });
      });

    // Under the remembered camera the first body is shown at once.
    restorePacket([small]);
    settle();
    expect(shown.at(-1)).toEqual(['small']);
    expect(savedView()!.target).toEqual(REMEMBERED.target);

    // The user opens with the default view before the restore completes.
    const remembered = savedView();
    act(() => resetRef.current!());
    settle();
    expect(shown.at(-1)).toEqual([]);
    const reset = settled.length;
    restorePacket([small, large]);
    settle();
    // Held: no body, no fit, nothing saved until the complete model.
    expect(shown.at(-1)).toEqual([]);
    expect(settled.length).toBe(reset);
    expect(savedView()).toEqual(remembered);

    act(() => {
      worker.emit({
        type: 'projection-delta',
        projectId,
        version: document.version,
        packet: sender.encode(projectId, {
          ...document.derived,
          // A complete projection carries each body's measurements.
          bodyRepresentations: {
            small: { ...small, volume: 0 },
            large: { ...large, volume: 0 }
          }
        } as unknown as DerivedState)
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        stale: false,
        projectId,
        version: document.version
      });
    });
    settle();
    expect(shown.at(-1)).toEqual(['small', 'large']);
    const framed = settled.slice(reset);
    expect(framed.length).toBeGreaterThan(0);
    // Every pose saved since the reset frames the whole model.
    for (const pose of framed) expect(pose.target[0]).toBeGreaterThan(100);
    expect(savedView()!.target[0]).toBeGreaterThan(100);
    view.unmount();
  });
});
