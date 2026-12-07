import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { StrictMode, createElement } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import type * as Three from 'three';
import type * as Viewport from '@openzcad/viewport';
import type { ModelViewerProps } from './ModelViewer';
import type { FrameSample } from '../lib/frameStats';
import { StationaryDrawTimer } from './viewer/stationaryDrawTimer';

/**
 * The viewer's mount/unmount lifecycle, with the real ModelViewer mounted in
 * happy-dom over a counting stand-in for WebGLRenderer.
 *
 * ViewerShell keys the viewer by project, so every project open builds a
 * fresh one and retires the last. A retired viewer that stays reachable keeps
 * its WebGL context and the GPU memory behind it, until the page reaches the
 * browser's cap on live contexts and the browser starts losing the oldest.
 */
const gl = vi.hoisted(() => {
  const state = {
    created: 0,
    disposed: 0,
    contextsLost: 0,
    shadowLightsDisposed: 0,
    /** The parameters and last pixel ratio of each renderer made. */
    renderers: [] as {
      parameters: Record<string, unknown> | undefined;
      ratio: () => number;
    }[],
    /** Scene draws, so a test can tell a drawn frame from a skipped one. */
    draws: 0
  };
  class CountingRenderer {
    domElement: HTMLCanvasElement;
    shadowMap = {
      enabled: false,
      autoUpdate: true,
      needsUpdate: false,
      type: 0
    };
    info = {
      render: { triangles: 0, calls: 0 },
      memory: { textures: 0, geometries: 0 }
    };
    outputColorSpace = '';
    localClippingEnabled = false;
    toneMapping = 0;
    toneMappingExposure = 1;
    contextLost = false;
    private ratio = 1;
    constructor(parameters?: Record<string, unknown>) {
      state.created += 1;
      state.renderers.push({ parameters, ratio: () => this.ratio });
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
    render() {
      state.draws += 1;
    }
    getContext() {
      return {
        isContextLost: () => this.contextLost,
        getExtension: () => null
      };
    }
    dispose() {
      state.disposed += 1;
    }
    forceContextLoss() {
      state.contextsLost += 1;
      this.contextLost = true;
    }
    compile() {}
  }
  class StubPmrem {
    fromScene() {
      return { texture: { dispose() {} } };
    }
    dispose() {}
  }
  return { state, CountingRenderer, StubPmrem };
});

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof Three>();
  class CountingDirectionalLight extends actual.DirectionalLight {
    override dispose() {
      if (this.castShadow) {
        gl.state.shadowLightsDisposed += 1;
      }
      super.dispose();
    }
  }
  return {
    ...actual,
    DirectionalLight: CountingDirectionalLight,
    WebGLRenderer: gl.CountingRenderer,
    PMREMGenerator: gl.StubPmrem
  };
});

const rigEvents = vi.hoisted(() => [] as string[]);
/** Every cylinder radius rig the viewer built, in order. */
const cylinderRigs = vi.hoisted(
  () => [] as ReturnType<typeof Viewport.buildCylinderRadiusHandle>[]
);
/** Every label element the viewer made, in order, to find the pick chip. */
const madeLabels = vi.hoisted(() => [] as HTMLElement[]);
/** The section overlap passes the viewer ran, by when (fake-clock ms). */
const overlapPasses = vi.hoisted(() => [] as number[]);
/** Each section cut the viewer made: whether it found the overlap with it. */
const sectionCuts = vi.hoisted(() => [] as boolean[]);
vi.mock('@openzcad/viewport', async (importOriginal) => {
  const actual = await importOriginal<typeof Viewport>();
  const track = (rig: ReturnType<typeof actual.buildOffsetFaceHandle>) => {
    const exit = rig.beginExit!;
    rig.beginExit = () => {
      rigEvents.push(`exit:${rig.kind}`);
      exit();
    };
    const dispose = rig.dispose;
    rig.dispose = () => {
      rigEvents.push(`dispose:${rig.kind}`);
      dispose();
    };
    return rig;
  };
  return {
    ...actual,
    applySectionPlane: (
      ...args: Parameters<typeof actual.applySectionPlane>
    ) => {
      if (args[1]) sectionCuts.push(args[3]?.overlaps !== false);
      return actual.applySectionPlane(...args);
    },
    applySectionOverlaps: (
      ...args: Parameters<typeof actual.applySectionOverlaps>
    ) => {
      overlapPasses.push(Date.now());
      return actual.applySectionOverlaps(...args);
    },
    makeLabel: (...args: Parameters<typeof actual.makeLabel>) => {
      const label = actual.makeLabel(...args);
      madeLabels.push(label.element);
      return label;
    },
    buildOffsetFaceHandle: (
      ...args: Parameters<typeof actual.buildOffsetFaceHandle>
    ) => {
      rigEvents.push('build:offset-face');
      return track(actual.buildOffsetFaceHandle(...args));
    },
    buildCylinderRadiusHandle: (
      ...args: Parameters<typeof actual.buildCylinderRadiusHandle>
    ) => {
      rigEvents.push('build:cylinder-radius');
      const rig = track(actual.buildCylinderRadiusHandle(...args));
      cylinderRigs.push(rig);
      return rig;
    }
  };
});
const THREE = await import('three');
const { SettledAmbientOcclusion, projectToScreen, screenDragAxis } =
  await import('@openzcad/viewport');

const { ModelViewer } = await import('./ModelViewer');
const { prepareBody } = await import('./viewer/prepareBody');
const { preparedBodies } =
  await import('../../../../packages/viewport/src/render/preparedBody');
const { BODY_PREPARATION_TRIANGLES } =
  await import('./viewer/bodyPreparationPolicy');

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
  'onSketchSelectionMoveCommit',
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

/** Every prop the viewer reads, at its idle value: an empty project. */
function idleProps(): ModelViewerProps {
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
  for (const name of CALLBACKS) {
    props[name] = vi.fn(() => false);
  }
  for (const name of REFS) {
    props[name] = { current: null };
  }
  return props as unknown as ModelViewerProps;
}

/** Mounts one viewer per project, retiring each as the next opens. */
function openProjects(count: number) {
  const viewer = (index: number) =>
    createElement(ModelViewer, { key: `project-${index}`, ...idleProps() });
  const view = render(viewer(0));
  for (let index = 1; index < count; index += 1) {
    view.rerender(viewer(index));
  }
  return view;
}

/** Key listeners still registered on `window` and `document`. */
function trackKeyListeners() {
  const live: {
    target: EventTarget;
    type: string;
    listener: unknown;
    capture: boolean;
  }[] = [];
  const restore: (() => void)[] = [];
  const captureOf = (options: unknown) =>
    typeof options === 'boolean'
      ? options
      : Boolean((options as { capture?: boolean } | undefined)?.capture);
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    target.addEventListener = function (type, listener, options) {
      if (type === 'keydown' || type === 'keyup') {
        live.push({ target, type, listener, capture: captureOf(options) });
      }
      return add.call(this, type, listener, options);
    };
    target.removeEventListener = function (type, listener, options) {
      const index = live.findIndex(
        (entry) =>
          entry.target === target &&
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === captureOf(options)
      );
      if (index >= 0) {
        live.splice(index, 1);
      }
      return remove.call(this, type, listener, options);
    };
    restore.push(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  }
  return { live, restore: () => restore.forEach((undo) => undo()) };
}

const LAYOUT_KEYS = [
  ['clientWidth', 800],
  ['offsetWidth', 800],
  ['clientHeight', 600],
  ['offsetHeight', 600]
] as const;
const layoutDescriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  // happy-dom lays nothing out; give the host a size to frame.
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

afterEach(() => {
  vi.unstubAllGlobals();
  madeLabels.length = 0;
  overlapPasses.length = 0;
  sectionCuts.length = 0;
  rigEvents.length = 0;
  cylinderRigs.length = 0;
  gl.state.created = 0;
  gl.state.disposed = 0;
  gl.state.renderers.length = 0;
  gl.state.contextsLost = 0;
  gl.state.shadowLightsDisposed = 0;
  gl.state.draws = 0;
});

describe('ModelViewer lifecycle', () => {
  it('breaks frame continuity across browser visibility pauses and resumes it during animation', () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    const request = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        callbacks.set(++next, callback);
        return next;
      });
    const cancel = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        callbacks.delete(id);
      });
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    const samples: FrameSample[] = [];
    const props = idleProps();
    props.viewRequest = { view: 'top', nonce: 1 };
    props.frameStatsRef = { current: (sample) => samples.push(sample) };
    const view = render(createElement(ModelViewer, props));
    let at = performance.now();
    const step = () => {
      const entry = callbacks.entries().next().value;
      expect(entry).toBeDefined();
      callbacks.delete(entry![0]);
      act(() => entry![1]((at += 16)));
    };
    try {
      step();
      step();
      expect(samples.at(-1)?.continuous).toBe(true);
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      step();
      expect(samples.at(-1)?.continuous).toBe(false);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      step();
      expect(samples.at(-1)?.continuous).toBe(false);
      step();
      expect(samples.at(-1)?.continuous).toBe(true);
    } finally {
      view.unmount();
      request.mockRestore();
      cancel.mockRestore();
      visibility.mockRestore();
    }
  });

  it('draws nothing for a hover that changes nothing, and draws one that changes the hover target', () => {
    // Sweeping the pointer over empty space used to draw every frame, as
    // much work as an orbit, with nothing new on screen.
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    const request = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        callbacks.set(++next, callback);
        return next;
      });
    const cancel = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        callbacks.delete(id);
      });
    // One square body across the origin, where the camera looks; its
    // corners leave empty space toward the canvas corners.
    const props = {
      ...idleProps(),
      bodies: [
        {
          bodyId: 'plate',
          name: 'Plate',
          source: 'primitive',
          color: '#334455',
          faceCount: 1,
          consumed: false,
          exportableStep: true,
          bbox: { min: { x: -20, y: -20, z: 0 }, max: { x: 20, y: 20, z: 0 } },
          mesh: {
            kind: 'mesh',
            vertices: Float32Array.of(
              -20,
              -20,
              0,
              20,
              -20,
              0,
              20,
              20,
              0,
              -20,
              20,
              0
            ),
            indices: Uint32Array.of(0, 1, 2, 0, 2, 3)
          }
        }
      ]
    } as unknown as ModelViewerProps;
    const view = render(createElement(ModelViewer, props));
    const canvas = view.container.querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    let at = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
    const step = () => {
      const [id, callback] = callbacks.entries().next().value!;
      callbacks.delete(id);
      act(() => callback((at += 16)));
    };
    /** Runs frames until the loop sleeps; returns how many ran. */
    const settle = () => {
      let frames = 0;
      while (callbacks.size > 0) {
        expect(frames).toBeLessThan(500);
        step();
        frames += 1;
      }
      return frames;
    };
    const hover = (clientX: number, clientY: number) =>
      fireEvent(
        canvas,
        new PointerEvent('pointermove', {
          clientX,
          clientY,
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true
        })
      );
    try {
      settle();
      const idle = gl.state.draws;
      expect(idle).toBeGreaterThan(0);
      // Empty space: the hover frame runs, and draws nothing.
      hover(6, 6);
      expect(settle()).toBe(1);
      hover(12, 9);
      expect(settle()).toBe(1);
      expect(gl.state.draws).toBe(idle);
      // Onto the body: preselection lights it, and the very frame that
      // applies the hover draws it, not some later one.
      hover(400, 300);
      step();
      expect(gl.state.draws).toBe(idle + 1);
      settle();
      const lit = gl.state.draws;
      // Along the same body: nothing new, so nothing drawn.
      hover(404, 303);
      expect(settle()).toBe(1);
      expect(gl.state.draws).toBe(lit);
      hover(6, 6);
      settle();
      // A camera glide schedules its own next draw. While its full-size
      // frame is still on the GPU, empty hovers must leave that draw queued.
      view.rerender(
        createElement(ModelViewer, {
          ...props,
          viewRequest: { view: 'top', nonce: 1 }
        })
      );
      step();
      const gliding = gl.state.draws;
      const busy = vi
        .spyOn(StationaryDrawTimer.prototype, 'waitingForFullSize')
        .mockReturnValue(true);
      try {
        for (const x of [9, 12, 15]) {
          hover(x, 6);
          step();
          expect(gl.state.draws).toBe(gliding);
        }
        hover(400, 300);
        step();
        expect(gl.state.draws).toBe(gliding + 1);
      } finally {
        busy.mockRestore();
      }
    } finally {
      view.unmount();
      request.mockRestore();
      clock.mockRestore();
      cancel.mockRestore();
    }
  });

  it.each(['cylinder', 'offset'] as const)(
    'lights nothing on the part while a released %s drag is checked',
    (kind) => {
      // After release the body on screen is the let-go preview, waiting on
      // its exact check. Hover lit it as the pointer crossed the part, so
      // the waiting cylinder brightened and dimmed (user recording, 2026-12).
      const callbacks = new Map<number, FrameRequestCallback>();
      let next = 0;
      const request = vi
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation((callback) => {
          callbacks.set(++next, callback);
          return next;
        });
      const cancel = vi
        .spyOn(window, 'cancelAnimationFrame')
        .mockImplementation((id) => {
          callbacks.delete(id);
        });
      // The handle stands off in a corner of the plate, clear of the
      // pointer at the plate's centre.
      const cylinder = {
        bodyId: 'plate',
        topologyId: 'wall',
        point: { x: 18, y: 18, z: 0 },
        radialDirection: { x: 1, y: 0, z: 0 },
        originalRadius: 10,
        axisStart: { x: 8, y: 18, z: 0 },
        axisEnd: { x: 8, y: 18, z: 5 },
        smoothPreview: false
      };
      const offset = {
        bodyId: 'plate',
        topologyId: 'top',
        point: { x: 18, y: 18, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      };
      const handles = (locked: boolean) =>
        kind === 'cylinder'
          ? {
              cylinderRadiusHandle: {
                ...cylinder,
                ...(locked ? { locked: true } : {})
              }
            }
          : {
              offsetHandle: { ...offset, ...(locked ? { locked: true } : {}) },
              offsetDragTarget: offset
            };
      const props = {
        ...idleProps(),
        bodies: [
          {
            bodyId: 'plate',
            name: 'Plate',
            source: 'primitive',
            color: '#334455',
            faceCount: 1,
            consumed: false,
            exportableStep: true,
            bbox: {
              min: { x: -20, y: -20, z: 0 },
              max: { x: 20, y: 20, z: 0 }
            },
            mesh: {
              kind: 'mesh',
              vertices: Float32Array.of(
                -20,
                -20,
                0,
                20,
                -20,
                0,
                20,
                20,
                0,
                -20,
                20,
                0
              ),
              indices: Uint32Array.of(0, 1, 2, 0, 2, 3)
            }
          }
        ]
      } as unknown as ModelViewerProps;
      const view = render(
        createElement(ModelViewer, { ...props, ...handles(true) })
      );
      const canvas = view.container.querySelector('canvas')!;
      canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      let at = performance.now();
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
      // The rested view's occlusion pass needs a real render target.
      const occlusion = vi
        .spyOn(SettledAmbientOcclusion.prototype, 'beforeRender')
        .mockReturnValue({ animating: false, computedMs: null, state: 'off' });
      const settle = () => {
        let frames = 0;
        while (callbacks.size > 0) {
          expect(frames).toBeLessThan(500);
          const [id, callback] = callbacks.entries().next().value!;
          callbacks.delete(id);
          act(() => callback((at += 16)));
          frames += 1;
        }
      };
      const hover = (clientX: number, clientY: number) =>
        fireEvent(
          canvas,
          new PointerEvent('pointermove', {
            clientX,
            clientY,
            pointerId: 1,
            pointerType: 'mouse',
            bubbles: true
          })
        );
      try {
        // A lit body offers its click: the hover writes `pointer`.
        settle();
        hover(400, 300);
        settle();
        hover(404, 303);
        settle();
        expect(canvas.style.cursor).not.toBe('pointer');
        // Once the check lands the handle is live again, and the same
        // point lights the plate: the pointer was on it all along.
        view.rerender(
          createElement(ModelViewer, { ...props, ...handles(false) })
        );
        settle();
        hover(400, 300);
        settle();
        expect(canvas.style.cursor).toBe('pointer');
      } finally {
        view.unmount();
        request.mockRestore();
        clock.mockRestore();
        cancel.mockRestore();
        occlusion.mockRestore();
      }
    }
  );

  it('starts a retaken radius drag with the solid and readout at the release being checked', () => {
    // A handle let go at one size is taken again while that release is
    // checked. The handle stood at the let-go size, but the press put the
    // solid and the readout back at the document's size until the hand named
    // another radius; past the line's vanishing point it names none, so they
    // disagreed for the whole drag.
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    const request = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        callbacks.set(++next, callback);
        return next;
      });
    const cancel = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        callbacks.delete(id);
      });
    let camera: Three.Camera | null = null;
    const aimRay = THREE.Raycaster.prototype.setFromCamera;
    const aim = vi
      .spyOn(THREE.Raycaster.prototype, 'setFromCamera')
      .mockImplementation(function (this: Three.Raycaster, coords, used) {
        camera = used;
        return aimRay.call(this, coords, used);
      });
    const cylinder = {
      bodyId: 'plate',
      topologyId: 'wall',
      point: { x: 18, y: 18, z: 0 },
      radialDirection: { x: 1, y: 0, z: 0 },
      originalRadius: 10,
      axisStart: { x: 8, y: 18, z: 0 },
      axisEnd: { x: 8, y: 18, z: 5 },
      smoothPreview: true
    };
    const labels: (number | null)[] = [];
    const commits: number[] = [];
    const retakes: number[] = [];
    const base = idleProps();
    const props = {
      ...base,
      bodies: [
        {
          bodyId: 'plate',
          name: 'Plate',
          source: 'primitive',
          color: '#334455',
          faceCount: 1,
          consumed: false,
          exportableStep: true,
          bbox: {
            min: { x: -20, y: -20, z: 0 },
            max: { x: 20, y: 20, z: 0 }
          },
          mesh: {
            kind: 'mesh',
            vertices: Float32Array.of(
              -20,
              -20,
              0,
              20,
              -20,
              0,
              20,
              20,
              0,
              -20,
              20,
              0
            ),
            indices: Uint32Array.of(0, 1, 2, 0, 2, 3)
          }
        }
      ],
      cylinderRadiusLabelSetterRef: {
        current: (radius: number | null) => labels.push(radius)
      },
      onCylinderRadiusCommit: vi.fn((radius: number) => {
        commits.push(radius);
        return true;
      }),
      onRetakeLockedHandle: vi.fn(() => {
        retakes.push(retakes.length);
        return true;
      })
    } as unknown as ModelViewerProps;
    const view = render(
      createElement(ModelViewer, { ...props, cylinderRadiusHandle: cylinder })
    );
    const canvas = view.container.querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    let at = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
    const occlusion = vi
      .spyOn(SettledAmbientOcclusion.prototype, 'beforeRender')
      .mockReturnValue({ animating: false, computedMs: null, state: 'off' });
    const settle = () => {
      let frames = 0;
      while (callbacks.size > 0) {
        expect(frames).toBeLessThan(500);
        const [id, callback] = callbacks.entries().next().value!;
        callbacks.delete(id);
        act(() => callback((at += 16)));
        frames += 1;
      }
    };
    let pressed = false;
    const pointer = (type: string, clientX: number, clientY: number) => {
      if (type === 'pointerdown') pressed = true;
      if (type === 'pointerup') pressed = false;
      return fireEvent(
        canvas,
        new PointerEvent(type, {
          clientX,
          clientY,
          button: 0,
          buttons: pressed ? 1 : 0,
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true
        })
      );
    };
    /** Where the handle is drawn now, and the way it drags on screen. */
    const handle = () => {
      const rig = cylinderRigs.at(-1)!;
      expect(camera).not.toBeNull();
      const scale = (rig.group.userData.gizmoScale as number | undefined) ?? 1;
      const center = rig.group.position
        .clone()
        .addScaledVector(rig.direction, 0.4 * scale);
      const at = projectToScreen(center, camera!, 800, 600)!;
      const axis = screenDragAxis(
        rig.group.position,
        rig.direction,
        camera!,
        { width: 800, height: 600 },
        1
      );
      return { ...at, dx: axis.directionX, dy: axis.directionY };
    };
    const proxyRadius = () => canvas.dataset.e2eCylinderProxyRadius;
    try {
      settle();
      // Any pointer move aims the picking ray, which names the camera.
      pointer('pointermove', 5, 5);
      settle();
      // Drag the wall out and let go: the check of that size starts.
      let grip = handle();
      pointer('pointerdown', grip.x, grip.y);
      for (let step = 1; step <= 4; step += 1)
        pointer(
          'pointermove',
          grip.x + grip.dx * 15 * step,
          grip.y + grip.dy * 15 * step
        );
      settle();
      pointer('pointerup', grip.x + grip.dx * 60, grip.y + grip.dy * 60);
      settle();
      expect(commits).toHaveLength(1);
      const letGo = commits[0]!;
      expect(letGo).toBeGreaterThan(cylinder.originalRadius);
      expect(proxyRadius()).toBe(String(letGo));
      // Checking: the same handle comes back locked, where it was let go.
      view.rerender(
        createElement(ModelViewer, {
          ...props,
          cylinderRadiusHandle: { ...cylinder, locked: true }
        })
      );
      settle();
      expect(cylinderRigs.at(-1)!.value()).toBe(letGo);
      // Take it again and hold still: the solid and the readout stay at the
      // let-go size with the handle.
      labels.length = 0;
      grip = handle();
      pointer('pointerdown', grip.x, grip.y);
      settle();
      expect(retakes).toHaveLength(1);
      expect(cylinderRigs.at(-1)!.value()).toBe(letGo);
      expect(proxyRadius()).toBe(String(letGo));
      expect(labels.at(-1)).toBe(letGo);
      // Motion across the radial line names no other radius: still there.
      pointer('pointermove', grip.x - grip.dy * 30, grip.y + grip.dx * 30);
      settle();
      expect(cylinderRigs.at(-1)!.value()).toBe(letGo);
      expect(proxyRadius()).toBe(String(letGo));
      expect(labels.at(-1)).toBe(letGo);
    } finally {
      view.unmount();
      request.mockRestore();
      cancel.mockRestore();
      clock.mockRestore();
      occlusion.mockRestore();
      aim.mockRestore();
    }
  });

  /**
   * A wall only the exact preview draws (no viewport proxy), dragged out and
   * let go, then shown locked while that release is checked. The host's
   * cancel answers true, as when a retaken release lands as it was let go.
   */
  function exactOnlyRadiusRetake() {
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    const request = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        callbacks.set(++next, callback);
        return next;
      });
    const cancel = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        callbacks.delete(id);
      });
    let camera: Three.Camera | null = null;
    const aimRay = THREE.Raycaster.prototype.setFromCamera;
    const aim = vi
      .spyOn(THREE.Raycaster.prototype, 'setFromCamera')
      .mockImplementation(function (this: Three.Raycaster, coords, used) {
        camera = used;
        return aimRay.call(this, coords, used);
      });
    // No smooth or profile preview: the exact frames alone draw the wall.
    const cylinder = {
      bodyId: 'plate',
      topologyId: 'wall',
      point: { x: 18, y: 18, z: 0 },
      radialDirection: { x: 1, y: 0, z: 0 },
      originalRadius: 10,
      axisStart: { x: 8, y: 18, z: 0 },
      axisEnd: { x: 8, y: 18, z: 5 },
      smoothPreview: false
    };
    const labels: (number | null)[] = [];
    const commits: number[] = [];
    const previews: [number, boolean | undefined][] = [];
    const cancels: (boolean | undefined)[] = [];
    const props = {
      ...idleProps(),
      bodies: [
        {
          bodyId: 'plate',
          name: 'Plate',
          source: 'primitive',
          color: '#334455',
          faceCount: 1,
          consumed: false,
          exportableStep: true,
          bbox: {
            min: { x: -20, y: -20, z: 0 },
            max: { x: 20, y: 20, z: 0 }
          },
          mesh: {
            kind: 'mesh',
            vertices: Float32Array.of(
              -20,
              -20,
              0,
              20,
              -20,
              0,
              20,
              20,
              0,
              -20,
              20,
              0
            ),
            indices: Uint32Array.of(0, 1, 2, 0, 2, 3)
          }
        }
      ],
      cylinderRadiusLabelSetterRef: {
        current: (radius: number | null) => labels.push(radius)
      },
      onCylinderRadiusPreview: vi.fn((radius: number, exact?: boolean) => {
        previews.push([radius, exact]);
      }),
      onCylinderRadiusCommit: vi.fn((radius: number) => {
        commits.push(radius);
        return true;
      }),
      onCylinderRadiusCancel: vi.fn((atOriginal?: boolean) => {
        cancels.push(atOriginal);
        return true;
      }),
      onRetakeLockedHandle: vi.fn(() => true)
    } as unknown as ModelViewerProps;
    const view = render(
      createElement(ModelViewer, { ...props, cylinderRadiusHandle: cylinder })
    );
    const canvas = view.container.querySelector('canvas')!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    let at = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
    const occlusion = vi
      .spyOn(SettledAmbientOcclusion.prototype, 'beforeRender')
      .mockReturnValue({ animating: false, computedMs: null, state: 'off' });
    const settle = () => {
      let frames = 0;
      while (callbacks.size > 0) {
        expect(frames).toBeLessThan(500);
        const [id, callback] = callbacks.entries().next().value!;
        callbacks.delete(id);
        act(() => callback((at += 16)));
        frames += 1;
      }
    };
    let pressed = false;
    const pointer = (type: string, clientX: number, clientY: number) => {
      if (type === 'pointerdown') pressed = true;
      if (type === 'pointerup' || type === 'pointercancel') pressed = false;
      return fireEvent(
        canvas,
        new PointerEvent(type, {
          clientX,
          clientY,
          button: 0,
          buttons: pressed ? 1 : 0,
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true
        })
      );
    };
    const rig = () => cylinderRigs.at(-1)!;
    /** Where the handle is drawn now, and the way it drags on screen. */
    const handle = () => {
      expect(camera).not.toBeNull();
      const scale =
        (rig().group.userData.gizmoScale as number | undefined) ?? 1;
      const center = rig()
        .group.position.clone()
        .addScaledVector(rig().direction, 0.4 * scale);
      const point = projectToScreen(center, camera!, 800, 600)!;
      const axis = screenDragAxis(
        rig().group.position,
        rig().direction,
        camera!,
        { width: 800, height: 600 },
        1
      );
      return { ...point, dx: axis.directionX, dy: axis.directionY };
    };
    settle();
    // Any pointer move aims the picking ray, which names the camera.
    pointer('pointermove', 5, 5);
    settle();
    // Drag the wall out and let go: the check of that size starts.
    const grip = handle();
    pointer('pointerdown', grip.x, grip.y);
    for (let step = 1; step <= 4; step += 1)
      pointer(
        'pointermove',
        grip.x + grip.dx * 15 * step,
        grip.y + grip.dy * 15 * step
      );
    settle();
    pointer('pointerup', grip.x + grip.dx * 60, grip.y + grip.dy * 60);
    settle();
    expect(commits).toHaveLength(1);
    const letGo = commits[0]!;
    expect(letGo).toBeGreaterThan(cylinder.originalRadius);
    // Checking: the same handle comes back locked, where it was let go.
    view.rerender(
      createElement(ModelViewer, {
        ...props,
        cylinderRadiusHandle: { ...cylinder, locked: true }
      })
    );
    settle();
    expect(rig().value()).toBe(letGo);
    return {
      props,
      letGo,
      labels,
      previews,
      cancels,
      rig,
      handle,
      pointer,
      settle,
      restore() {
        view.unmount();
        request.mockRestore();
        cancel.mockRestore();
        clock.mockRestore();
        occlusion.mockRestore();
        aim.mockRestore();
      }
    };
  }

  it('asks for the let-go exact frame when a release without one is retaken', () => {
    // Let go before the exact frame of that radius landed: the check stopped
    // it, so the wall still showed the committed radius. Taking the handle
    // again only moved the readout; held still, the wall stayed at the
    // committed radius beside the handle at the let-go one for the whole
    // retake.
    const retake = exactOnlyRadiusRetake();
    try {
      retake.previews.length = 0;
      retake.labels.length = 0;
      const grip = retake.handle();
      retake.pointer('pointerdown', grip.x, grip.y);
      retake.settle();
      expect(retake.rig().value()).toBe(retake.letGo);
      expect(retake.labels.at(-1)).toBe(retake.letGo);
      expect(retake.previews).toEqual([[retake.letGo, true]]);
    } finally {
      retake.restore();
    }
  });

  it.each(['pointercancel', 'escape', 'still press'] as const)(
    'ends an exact-only retake by %s with the handle at the landing release',
    (ending) => {
      // The set-aside release lands as it was let go, and the host keeps
      // its frame on screen. A cancelled pointer put the handle and readout
      // back at the committed radius beside it, where Escape and a press
      // that stayed put both leave them at the let-go radius.
      const retake = exactOnlyRadiusRetake();
      try {
        const grip = retake.handle();
        retake.pointer('pointerdown', grip.x, grip.y);
        if (ending !== 'still press') {
          // Further out, to a radius of the retake's own.
          retake.pointer(
            'pointermove',
            grip.x + grip.dx * 40,
            grip.y + grip.dy * 40
          );
          retake.settle();
          expect(retake.rig().value()).toBeGreaterThan(retake.letGo);
        }
        retake.labels.length = 0;
        if (ending === 'pointercancel')
          retake.pointer(
            'pointercancel',
            grip.x + grip.dx * 40,
            grip.y + grip.dy * 40
          );
        else if (ending === 'escape')
          act(() => {
            retake.props.cancelDirectManipulationRef.current?.();
          });
        else retake.pointer('pointerup', grip.x, grip.y);
        retake.settle();
        expect(retake.cancels).toHaveLength(1);
        expect(retake.rig().value()).toBe(retake.letGo);
        expect(retake.labels.at(-1)).toBe(retake.letGo);
      } finally {
        retake.restore();
      }
    }
  );

  it('retires the cylinder handle before building a planar handle in the same commit', () => {
    const props = idleProps();
    props.cylinderRadiusHandle = {
      bodyId: 'body_1',
      topologyId: 'wall',
      point: { x: 10, y: 0, z: 5 },
      radialDirection: { x: 1, y: 0, z: 0 },
      originalRadius: 10,
      axisStart: { x: 0, y: 0, z: 0 },
      axisEnd: { x: 0, y: 0, z: 10 },
      smoothPreview: false
    };
    const view = render(createElement(ModelViewer, props));
    rigEvents.length = 0;
    const planar = {
      bodyId: 'body_1',
      topologyId: 'cap',
      point: { x: 0, y: 0, z: 10 },
      normal: { x: 0, y: 0, z: 1 }
    };
    view.rerender(
      createElement(ModelViewer, {
        ...props,
        cylinderRadiusHandle: null,
        offsetHandle: planar,
        offsetDragTarget: planar
      })
    );
    // The exiting cylinder can fade, but it must relinquish the active slot
    // before the planar handle claims it (and the shared chip).
    expect(rigEvents).toEqual(['exit:cylinder-radius', 'build:offset-face']);
    rigEvents.length = 0;
    view.rerender(
      createElement(ModelViewer, { ...props, cylinderRadiusHandle: null })
    );
    expect(rigEvents).toEqual(['exit:offset-face']);
    view.unmount();
  });

  it('keeps the entry rig while the chip input changes, and swaps a refused validation without fading', () => {
    const props = idleProps();
    const handle = {
      bodyId: 'body_1',
      topologyId: 'cap',
      point: { x: 0, y: 0, z: 10 },
      normal: { x: 0, y: 0, z: 1 },
      initialValue: 5
    };
    props.offsetDragTarget = handle;
    props.offsetHandle = { ...handle, entry: true, inputValue: -40 };
    const view = render(createElement(ModelViewer, props));
    rigEvents.length = 0;
    view.rerender(
      createElement(ModelViewer, {
        ...props,
        offsetHandle: { ...handle, entry: true, inputValue: 3 }
      })
    );
    expect(rigEvents).toEqual([]);
    view.rerender(
      createElement(ModelViewer, {
        ...props,
        offsetHandle: { ...handle, locked: true }
      })
    );
    rigEvents.length = 0;
    view.rerender(
      createElement(ModelViewer, {
        ...props,
        offsetHandle: { ...handle, inputValue: -40 }
      })
    );
    expect(rigEvents).toEqual(['dispose:offset-face', 'build:offset-face']);
    view.unmount();
  });

  it.each(['body', 'face', 'deselect'] as const)(
    'preserves a drag through a transient null handle, then cancels a changed %s',
    (changed) => {
      const props = idleProps();
      const handle = {
        bodyId: 'body_1',
        topologyId: 'cap',
        point: { x: 0, y: 0, z: 10 },
        normal: { x: 0, y: 0, z: 1 }
      };
      props.offsetHandle = handle;
      props.offsetDragTarget = handle;
      const view = render(createElement(ModelViewer, props));
      const hit = new THREE.Mesh();
      hit.userData.directHandle = true;
      const raycast = vi
        .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
        .mockReturnValue([
          { object: hit, distance: 1, point: new THREE.Vector3() }
        ]);
      try {
        fireEvent.pointerDown(view.container.querySelector('canvas')!, {
          button: 0,
          pointerId: 7,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 300
        });
        expect(props.onDirectManipulationChange).toHaveBeenLastCalledWith(true);
        rigEvents.length = 0;
        view.rerender(
          createElement(ModelViewer, { ...props, offsetHandle: null })
        );
        expect(props.onOffsetCancel).not.toHaveBeenCalled();
        expect(props.onDirectManipulationChange).toHaveBeenCalledTimes(1);
        expect(rigEvents).toEqual([]);
        view.rerender(createElement(ModelViewer, props));
        expect(props.onOffsetCancel).not.toHaveBeenCalled();
        const target =
          changed === 'deselect'
            ? null
            : {
                ...handle,
                ...(changed === 'body'
                  ? { bodyId: 'body_2' }
                  : { topologyId: 'other-cap' })
              };
        view.rerender(
          createElement(ModelViewer, {
            ...props,
            offsetHandle: null,
            offsetDragTarget: target
          })
        );
        expect(props.onOffsetCancel).toHaveBeenCalledOnce();
        expect(props.onDirectManipulationChange).toHaveBeenLastCalledWith(
          false
        );
      } finally {
        raycast.mockRestore();
        view.unmount();
      }
    }
  );

  it('never lights the held frame’s chip with the live frame’s label flag while a dense commit prepares', () => {
    // The commit's dense body prepares off the main thread, so the viewer
    // keeps drawing the validating frame: its body, its pick and its chip
    // content. The App shows the chip only without a card (`pickLabel`).
    // A neutral commit drops the card and the pick together, so the live
    // flag turns on as the live chip goes away. Read live, that flag lit
    // the held frame's chip (verbs, "Validating") over the model.
    const workers: {
      postMessage: ReturnType<typeof vi.fn>;
      onmessage?: (event: MessageEvent) => void;
    }[] = [];
    vi.stubGlobal(
      'Worker',
      class {
        postMessage = vi.fn();
        terminate = vi.fn();
        onmessage?: (event: MessageEvent) => void;
        constructor() {
          workers.push(this);
        }
      }
    );
    let revision = 0;
    const dense = () => ({
      bodyId: 'part',
      name: 'Part',
      source: 'primitive',
      color: '#334455',
      faceCount: 1,
      consumed: false,
      exportableStep: true,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      mesh: {
        kind: 'mesh',
        vertices: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, ++revision),
        indices: Uint32Array.from(
          { length: (BODY_PREPARATION_TRIANGLES + 1) * 3 },
          (_, index) => index % 3
        )
      }
    });
    const chip = {
      label: null,
      detail: '600 mm²',
      verbs: [],
      anchor: 'selection' as const,
      onVerb: vi.fn(),
      operation: {
        title: 'Resize Body',
        phase: 'validating' as const,
        onEditCulprit: vi.fn(),
        onViewDetails: vi.fn(),
        onKeepLastValid: vi.fn(),
        onSelectAllEdges: vi.fn()
      }
    } as unknown as ModelViewerProps['selectionCallout'];
    const chipShown = () =>
      madeLabels.some((element) =>
        element.classList.contains('selection-callout-chip')
      );
    const validating = {
      ...idleProps(),
      bodies: [dense()],
      selectedBodyIds: ['part'],
      selectedTopology: { bodyId: 'part', kind: 'body' },
      selectionCallout: chip,
      pickLabel: false
    } as unknown as ModelViewerProps;
    // Answers the newest posted chunk, as the preparation worker would.
    const answer = () => {
      const { id, chunk, bodies } = workers[0]!.postMessage.mock
        .lastCall![0] as {
        id: number;
        chunk: number;
        bodies: Parameters<typeof prepareBody>[0][];
      };
      act(() =>
        workers[0]!.onmessage?.({
          data: { id, chunk, prepared: bodies.map((body) => prepareBody(body)) }
        } as MessageEvent)
      );
    };
    const view = render(createElement(ModelViewer, validating));
    try {
      // The opening frame is prepared off the main thread too.
      answer();
      expect(chipShown()).toBe(false);
      const committed = [dense()];
      view.rerender(
        createElement(ModelViewer, {
          ...validating,
          bodies: committed,
          selectedBodyIds: [],
          selectedTopology: null,
          selectionCallout: null,
          pickLabel: true
        } as unknown as ModelViewerProps)
      );
      // Still on the validating frame: its chip stays unlit.
      expect(workers).toHaveLength(1);
      expect(chipShown()).toBe(false);
      expect(workers[0]!.postMessage).toHaveBeenCalledTimes(2);
      answer();
      expect(chipShown()).toBe(false);
      // The probe does see a chip the live frame asks for.
      view.rerender(
        createElement(ModelViewer, {
          ...validating,
          bodies: committed,
          pickLabel: true
        } as unknown as ModelViewerProps)
      );
      expect(chipShown()).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('opens on the solids, not a sketch, while every solid is still in the preparation worker', () => {
    // A dense solid away from the origin and a sketch outline at it, with
    // no remembered view: the opening camera frames the solid, as it did
    // when the solid was prepared on the main thread and drawn at once.
    const dense = {
      bodyId: 'far',
      name: 'Far',
      source: 'primitive',
      color: '#334455',
      faceCount: 1,
      consumed: false,
      exportableStep: true,
      bbox: { min: { x: 200, y: 200, z: 0 }, max: { x: 260, y: 240, z: 30 } },
      // A fan of distinct triangles over the box, one more than the
      // preparation threshold.
      mesh: {
        kind: 'mesh',
        vertices: Float32Array.from(
          { length: (BODY_PREPARATION_TRIANGLES + 1) * 9 },
          (_, index) => {
            const triangle = Math.floor(index / 9);
            const corner = Math.floor(index / 3) % 3;
            const along = triangle / BODY_PREPARATION_TRIANGLES;
            return [
              [200, 260, 200 + 60 * along][corner]!,
              [200, 200, 240][corner]!,
              [0, 0, 30 * along][corner]!
            ][index % 3]!;
          }
        ),
        indices: Uint32Array.from(
          { length: (BODY_PREPARATION_TRIANGLES + 1) * 3 },
          (_, index) => index
        )
      }
    };
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 }
    ];
    const preparedAlready = { ...dense };
    preparedBodies.set(
      preparedAlready as never,
      prepareBody(preparedAlready as never)
    );
    const props = (solid: typeof dense) =>
      ({
        ...idleProps(),
        bodies: [solid],
        sketches: [
          {
            sketchId: 'outline',
            name: 'Outline',
            selected: false,
            profile: square,
            normal: { x: 0, y: 0, z: 1 },
            points: square.map(({ x, y }) => ({ x, y, z: 0 }))
          }
        ]
      }) as unknown as ModelViewerProps;
    const openingView = (solid: typeof dense, answer: () => void) => {
      const opened = props(solid);
      const view = render(createElement(ModelViewer, opened));
      try {
        answer();
        const settled = vi.mocked(opened.onViewSettled);
        expect(settled).toHaveBeenCalled();
        return settled.mock.lastCall![0];
      } finally {
        view.unmount();
      }
    };
    const workers: {
      postMessage: ReturnType<typeof vi.fn>;
      onmessage?: (event: MessageEvent) => void;
    }[] = [];
    vi.stubGlobal(
      'Worker',
      class {
        postMessage = vi.fn();
        terminate = vi.fn();
        onmessage?: (event: MessageEvent) => void;
        constructor() {
          workers.push(this);
        }
      }
    );
    const drawnAtOnce = openingView(preparedAlready, () => undefined);
    expect(workers).toHaveLength(0);
    const prepared = openingView(dense, () => {
      const { id, chunk, bodies } = workers[0]!.postMessage.mock
        .lastCall![0] as {
        id: number;
        chunk: number;
        bodies: Parameters<typeof prepareBody>[0][];
      };
      act(() =>
        workers[0]!.onmessage?.({
          data: { id, chunk, prepared: bodies.map((body) => prepareBody(body)) }
        } as MessageEvent)
      );
    });
    expect(prepared).toEqual(drawnAtOnce);
  });

  it('renders a high-DPI desktop without MSAA at a 2x backing store', () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      'devicePixelRatio'
    );
    const mountAt = (ratio: number) => {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get: () => ratio
      });
      const view = render(createElement(ModelViewer, idleProps()));
      const renderer = gl.state.renderers.at(-1)!;
      const result = {
        antialias: renderer.parameters?.antialias,
        ratio: renderer.ratio()
      };
      view.unmount();
      return result;
    };
    try {
      expect(mountAt(1)).toEqual({ antialias: true, ratio: 1 });
      expect(mountAt(1.5)).toEqual({ antialias: true, ratio: 1.5 });
      expect(mountAt(2)).toEqual({ antialias: false, ratio: 2 });
      expect(mountAt(3)).toEqual({ antialias: false, ratio: 2 });
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'devicePixelRatio', descriptor);
      } else {
        delete (window as { devicePixelRatio?: number }).devicePixelRatio;
      }
    }
  });

  it('keeps the default export size at the display ratio after a supersampled view moves to 1x', () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      'devicePixelRatio'
    );
    let ratio = 2;
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      get: () => ratio
    });
    try {
      const imageRef: {
        current: { viewSize(): { width: number; height: number } } | null;
      } = { current: null };
      const view = render(
        createElement(ModelViewer, {
          ...idleProps(),
          viewportImageRef: imageRef as ModelViewerProps['viewportImageRef']
        })
      );
      const source = imageRef.current!;
      expect(source.viewSize()).toEqual({ width: 1600, height: 1200 });
      // Dragged to a 1x display: the canvas stays 2x, the export does not.
      ratio = 1;
      expect(gl.state.renderers.at(-1)!.ratio()).toBe(2);
      expect(source.viewSize()).toEqual({ width: 800, height: 600 });
      view.unmount();
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'devicePixelRatio', descriptor);
      } else {
        delete (window as { devicePixelRatio?: number }).devicePixelRatio;
      }
    }
  });

  it('leaves the overlap to the rest when bodies land with the first held step', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const props = idleProps();
    const plate = {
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
        vertices: Float32Array.of(-20, -20, -1, 20, -20, 1, 20, 20, 1),
        indices: Uint32Array.of(0, 1, 2)
      }
    } as unknown as ModelViewerProps['bodies'][number];
    // One settings object per position, as the app keeps it.
    const settings = new Map<number, ModelViewerProps['settings']>();
    const at = (
      offset: number,
      sectionMoving: boolean,
      bodies: ModelViewerProps['bodies']
    ) => {
      if (!settings.has(offset)) {
        settings.set(offset, {
          ...props.settings,
          sectionView: { plane: 'XY', offset }
        });
      }
      return createElement(ModelViewer, {
        ...props,
        bodies,
        settings: settings.get(offset)!,
        sectionMoving
      });
    };
    const view = render(at(0, false, []));
    try {
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(overlapPasses).toHaveLength(1);
      sectionCuts.length = 0;
      // A rebuild landing in the same commit as the drag's first step: the
      // body pass runs before the section effect sees the plane move.
      view.rerender(at(0.5, true, [plate]));
      expect(sectionCuts.length).toBeGreaterThan(0);
      expect(sectionCuts).not.toContain(true);
      act(() => {
        vi.advanceTimersByTime(999);
      });
      expect(overlapPasses).toHaveLength(1);
      view.rerender(at(0.5, false, [plate]));
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(overlapPasses).toHaveLength(2);
      expect(sectionCuts).not.toContain(true);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('finds the section overlap once the plane rests, and not while a gesture still moves it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const props = idleProps();
    // One settings object per position, as the app keeps it: ending a
    // gesture changes whether it moves, not the cut.
    const settings = new Map<number, ModelViewerProps['settings']>();
    const at = (offset: number, sectionMoving: boolean) => {
      if (!settings.has(offset)) {
        settings.set(offset, {
          ...props.settings,
          sectionView: { plane: 'XY', offset }
        });
      }
      return createElement(ModelViewer, {
        ...props,
        settings: settings.get(offset)!,
        sectionMoving
      });
    };
    const view = render(at(0, false));
    const start = Date.now();
    const passes = () => overlapPasses.map((time) => time - start);
    try {
      // A plane let go of rests SECTION_OVERLAP_SETTLE_MS (150 ms).
      act(() => {
        vi.advanceTimersByTime(149);
      });
      expect(passes()).toEqual([]);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(passes()).toEqual([150]);
      // Mid-drag: a pause past the settle time is not the plane at rest.
      view.rerender(at(1, true));
      act(() => {
        vi.advanceTimersByTime(500);
      });
      view.rerender(at(2, true));
      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(passes()).toEqual([150]);
      // The slider let go: the plane rests from now.
      view.rerender(at(2, false));
      act(() => {
        vi.advanceTimersByTime(149);
      });
      expect(passes()).toEqual([150]);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(passes()).toEqual([150, 1700]);
      // A gesture that never ends (the panel closed under the pointer) still
      // settles, after SECTION_OVERLAP_HELD_MS (1 s) without a move.
      view.rerender(at(3, true));
      act(() => {
        vi.advanceTimersByTime(999);
      });
      expect(passes()).toEqual([150, 1700]);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(passes()).toEqual([150, 1700, 2700]);
      // A gesture ending with no pass waiting starts none.
      view.rerender(at(3, false));
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(passes()).toEqual([150, 1700, 2700]);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('leaves no key listener behind on the document for a retired viewer', () => {
    // OrbitControls removed its capture keydown listener from the canvas's
    // root node as that read at teardown — after React had detached the
    // canvas — so the document kept one per retired viewer, and through it
    // the viewer's canvas and context.
    const keys = trackKeyListeners();
    try {
      const view = openProjects(6);
      view.unmount();
      expect(gl.state.created).toBe(6);
      expect(keys.live).toEqual([]);
    } finally {
      keys.restore();
    }
  });

  it('releases the context and shadow map of every viewer it retires', () => {
    const view = openProjects(11);
    view.unmount();
    expect(gl.state.created).toBe(11);
    expect(gl.state.disposed).toBe(11);
    // dispose() leaves the context to the garbage collector; it is let go
    // explicitly instead.
    expect(gl.state.contextsLost).toBe(11);
    expect(gl.state.shadowLightsDisposed).toBe(11);
  });

  it('keeps one live canvas through the development double mount', async () => {
    // StrictMode runs the scene effect, its cleanup, and the effect again.
    // The first scene's context is released; the second must stay live.
    const view = render(
      createElement(StrictMode, null, createElement(ModelViewer, idleProps()))
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(view.container.querySelectorAll('canvas')).toHaveLength(1);
    expect(view.container.querySelectorAll('.viewer-label-layer')).toHaveLength(
      1
    );
    expect(gl.state.created).toBe(2);
    expect(gl.state.contextsLost).toBe(1);
    view.unmount();
    expect(gl.state.contextsLost).toBe(2);
  });
});
