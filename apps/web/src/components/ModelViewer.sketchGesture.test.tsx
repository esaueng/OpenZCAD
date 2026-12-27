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
import { createElement, useLayoutEffect, useMemo, useState } from 'react';
import { act, render } from '@testing-library/react';
import type * as Three from 'three';
import type { SketchObjectData } from '@openzcad/shared';
import type { ModelViewerProps, SketchModeState } from './ModelViewer';

/**
 * A drawing tool's first press survives a commit that lands under it.
 *
 * Drawn entities commit asynchronously and the sketch renders again as its
 * rebuild answers, so a press often arrives between a render that says
 * "nothing is being drawn" and that render's passive effects. The effect
 * that ends a chain ran there: it cleared the anchor the press had just
 * placed, and the line, circle or arc was never drawn.
 *
 * The press is fired from a parent's layout effect: after the viewer's own
 * commit and before any passive effect, which is that moment exactly.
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
  'onSketchCommitComposite',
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

const LAYOUT_KEYS = [
  ['clientWidth', 800],
  ['offsetWidth', 800],
  ['clientHeight', 600],
  ['offsetHeight', 600]
] as const;
const layoutDescriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  // happy-dom lays nothing out; presses need a canvas to land on.
  vi.spyOn(
    HTMLCanvasElement.prototype,
    'getBoundingClientRect'
  ).mockReturnValue(new DOMRect(0, 0, 800, 600));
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
  vi.restoreAllMocks();
  for (const [key] of LAYOUT_KEYS) {
    const descriptor = layoutDescriptors.get(key);
    if (descriptor) {
      Object.defineProperty(HTMLElement.prototype, key, descriptor);
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    }
  }
});

/** The sketch state as the workspace hands it to the viewer. */
function sketchMode(
  tool: SketchModeState['tool'],
  drawing: boolean,
  objects: SketchModeState['objects'],
  extra: Partial<SketchModeState>
): SketchModeState {
  return {
    basis: BASIS,
    frame: null,
    tool,
    circleMode: 'center-radius',
    rectangleMode: 'corner',
    polygonSides: 6,
    snapStep: null,
    gridVisible: true,
    geometrySnapEnabled: false,
    inferenceEnabled: false,
    snapTolerancePx: 8,
    drawing,
    objects,
    profiles: [],
    selectedObjectId: null,
    parameterScope: {},
    diagnosticPoints: [],
    constraintDiagnosticObjectIds: [],
    definedObjectIds: [],
    dimensions: [],
    ...extra
  };
}

const BASIS: SketchModeState['basis'] = {
  origin: { x: 0, y: 0, z: 0 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 1, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
};

/** The line whose commit lands while the next entity is being started. */
const LANDED: SketchModeState['objects'] = [
  {
    id: 'landed',
    data: { objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 }
  }
];

const commits = vi.fn<(object: SketchObjectData) => void>();
const composites = vi.fn();
const props = idleProps();

function press(x: number, y: number) {
  const canvas = document.querySelector('canvas')!;
  for (const type of ['pointerdown', 'pointerup']) {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: x,
        clientY: y
      })
    );
  }
}

function Workspace({
  tool,
  objects,
  extra,
  pressAt
}: {
  tool: SketchModeState['tool'];
  objects: SketchModeState['objects'];
  extra: Partial<SketchModeState>;
  /** Pressed as this render commits. */
  pressAt?: readonly [number, number];
}) {
  const [drawing, setDrawing] = useState(false);
  const mode = useMemo(
    () => sketchMode(tool, drawing, objects, extra),
    [tool, drawing, objects, extra]
  );
  useLayoutEffect(() => {
    if (pressAt) press(...pressAt);
  }, [pressAt]);
  return createElement(ModelViewer, {
    ...props,
    sketchMode: mode,
    onSketchCommit: commits,
    onSketchCommitComposite: composites,
    onSketchDrawingChange: setDrawing
  } as unknown as ModelViewerProps);
}

beforeEach(() => {
  commits.mockClear();
  composites.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = () =>
  act(() => {
    vi.advanceTimersByTime(3000);
  });

const NONE: SketchModeState['objects'] = [];
const NO_EXTRA: Partial<SketchModeState> = {};
const THREE_POINT_CIRCLE: Partial<SketchModeState> = {
  circleMode: 'three-point'
};
const THREE_POINT_RECTANGLE: Partial<SketchModeState> = {
  rectangleMode: 'three-point'
};
const FIRST = [300, 200] as const;

describe('the first press of a drawing tool under a landing commit', () => {
  it.each([
    ['line', 'line', NO_EXTRA, [[500, 200]]],
    ['circle', 'circle', NO_EXTRA, [[400, 200]]],
    [
      'three-point circle',
      'circle',
      THREE_POINT_CIRCLE,
      [
        [500, 200],
        [400, 300]
      ]
    ],
    ['rectangle', 'rectangle', NO_EXTRA, [[500, 350]]],
    [
      'three-point rectangle',
      'rectangle',
      THREE_POINT_RECTANGLE,
      [
        [500, 200],
        [500, 350]
      ]
    ],
    ['polygon', 'polygon', NO_EXTRA, [[400, 200]]],
    [
      'arc',
      'arc',
      NO_EXTRA,
      [
        [400, 200],
        [300, 100]
      ]
    ],
    [
      'ellipse',
      'ellipse',
      NO_EXTRA,
      [
        [450, 200],
        [300, 260]
      ]
    ],
    [
      'slot',
      'slot',
      NO_EXTRA,
      [
        [500, 200],
        [500, 260]
      ]
    ]
  ] as const)('starts the %s it was meant to', (_name, tool, extra, rest) => {
    /** What these presses draw, the first one landing as `landing` says. */
    const drawn = (landing: boolean) => {
      commits.mockClear();
      composites.mockClear();
      const at = (
        objects: SketchModeState['objects'],
        pressAt?: readonly [number, number]
      ) => createElement(Workspace, { tool, objects, extra, pressAt });
      const view = render(at(NONE));
      settle();
      view.rerender(landing ? at(LANDED, FIRST) : at(LANDED));
      settle();
      if (!landing) act(() => press(...FIRST));
      for (const [x, y] of rest) {
        settle();
        act(() => press(x, y));
      }
      view.unmount();
      return [...commits.mock.calls, ...composites.mock.calls].map(
        ([entity]) => entity as unknown
      );
    };

    const expected = drawn(false);
    expect(expected).toHaveLength(1);
    // Real coordinates: JSON writes a NaN one as null.
    expect(JSON.stringify(expected)).not.toContain('null');
    expect(drawn(true)).toEqual(expected);
  });
});

/** One pointer event at a screen point, its time given for a touch stroke. */
function pointer(
  type: string,
  x: number,
  y: number,
  init: PointerEventInit = {},
  timeStamp?: number
) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    clientX: x,
    clientY: y,
    ...init
  });
  if (timeStamp !== undefined)
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  act(() => {
    document.querySelector('canvas')!.dispatchEvent(event);
  });
}

describe('an armed modify tool as the pointer leaves', () => {
  it('draws a frame without what was lit under the pointer', () => {
    const drawn = vi.spyOn(gl.StubRenderer.prototype, 'render');
    const lit = { sources: ['landed'], added: [], removed: null };
    const hover = vi.fn((objectId: string | null) => (objectId ? lit : null));
    const view = render(
      createElement(ModelViewer, {
        ...props,
        sketchMode: sketchMode('select', false, LANDED, {}),
        sketchEdit: { preview: null, hover }
      } as unknown as ModelViewerProps)
    );
    settle();
    pointer('pointermove', 400, 300);
    settle();
    expect(hover).toHaveBeenCalled();
    drawn.mockClear();
    settle();
    expect(drawn).not.toHaveBeenCalled();
    pointer('pointerleave', 900, 300);
    settle();
    expect(hover).toHaveBeenLastCalledWith(null, null);
    expect(drawn).toHaveBeenCalled();
    view.unmount();
  });
});

describe('a second finger during a footprint', () => {
  const touch = { pointerType: 'touch', button: 0, buttons: 1 };
  const second = { ...touch, pointerId: 2, isPrimary: false };

  /** The gestures reported for a stroke that a second finger joins. */
  function stroke(moves: readonly (readonly [number, number, number])[]) {
    const reported: string[] = [];
    const view = render(
      createElement(ModelViewer, {
        ...props,
        footprintPicker: { shape: 'rectangle', bodyIds: [], session: 1 },
        onFootprint: ({ phase }: { phase: string }) => reported.push(phase)
      } as unknown as ModelViewerProps)
    );
    settle();
    pointer('pointerdown', 400, 300, touch, 1000);
    for (const [x, y, at] of moves) pointer('pointermove', x, y, touch, at);
    const [x, y, at] = moves.at(-1)!;
    pointer('pointerdown', 520, 300, second, at + 10);
    pointer('pointerup', 520, 300, { ...second, buttons: 0 }, at + 40);
    pointer('pointerup', x, y, { ...touch, buttons: 0 }, at + 60);
    settle();
    view.unmount();
    return reported;
  }

  it('takes the stroke while nothing has followed it', () => {
    expect(
      stroke([
        [405, 303, 1100],
        [410, 305, 1400]
      ])
    ).toEqual([]);
  });

  it('leaves a footprint the model follows to its own finger, near its press or not', () => {
    // Back within reach of the press, the outline moved on alone and the
    // second finger dropped the footprint with no end.
    expect(
      stroke([
        [460, 340, 1400],
        [405, 303, 1500]
      ])
    ).toEqual(['move', 'move', 'move', 'end']);
  });
});
