import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { render } from '@testing-library/react';
import type * as Three from 'three';
import type * as Css2d from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { BodyId } from '@openzcad/shared';
import type { AssemblyRuntimeState } from '../lib/assembly/assemblyRuntime';
import type { ModelViewerProps } from './ModelViewer';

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

// Every label the viewer makes, so a test can read where it put each one.
const labels = vi.hoisted(
  () =>
    [] as {
      name: string;
      parent: unknown;
      element: HTMLElement;
      position: Three.Vector3;
    }[]
);
vi.mock(
  'three/examples/jsm/renderers/CSS2DRenderer.js',
  async (importOriginal) => {
    const actual = await importOriginal<typeof Css2d>();
    class RecordedLabel extends actual.CSS2DObject {
      constructor(element: HTMLElement) {
        super(element);
        labels.push(this);
      }
    }
    return { ...actual, CSS2DObject: RecordedLabel };
  }
);

const { CommandManager, commandFactories } =
  await import('@openzcad/command-system');
const { createProjectDocument } = await import('@openzcad/document-core');
const { toUserId } = await import('@openzcad/shared');
const { assemblyViewParts, buildAssemblyView } =
  await import('../lib/assembly/assemblyView');
const { ModelViewer } = await import('./ModelViewer');

/**
 * #2263: model PMI in Assemble, against the real viewer mounted in
 * happy-dom over a stand-in for WebGLRenderer. Assemble draws a component
 * body by an object matrix; its PMI labels were left at their modelled
 * anchors, so a plate's datum and Position markers stayed put while the
 * plate turned on its joint.
 *
 * The joint pivots away from the origin, the child frame is off the plate's
 * origin and the grounded block itself is moved: an origin-only joint
 * would pass with the parent and child transforms composed in the wrong
 * order.
 */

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

function body(bodyId: string, name: string) {
  return {
    bodyId,
    name,
    source: 'primitive',
    color: '#334455',
    faceCount: 1,
    consumed: false,
    exportableStep: true,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 2 } },
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.of(0, 0, 2, 20, 0, 2, 20, 20, 2),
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
            center: { x: 10, y: 10, z: 2 }
          }
        }
      ],
      edges: [],
      vertices: []
    }
  } as unknown as ModelViewerProps['bodies'][number];
}

/**
 * A grounded block moved off the origin and an inspection plate hung on
 * it by a revolute joint about Z: the block's frame at (40, 5, 14), the
 * plate's at (6, 7, 0). With `copy`, a second, grounded plate stands at
 * (100, 0, 0); the parts in `own` are drawn from their own row (#2808).
 */
function inspectionAssembly({
  copy = false,
  own = []
}: { copy?: boolean; own?: string[] } = {}) {
  const manager = new CommandManager(
    createProjectDocument('Inspection', toUserId('user_pmi_pose'))
  );
  for (const name of ['Block', 'Plate'])
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 2 }
      })
    );
  const [block, plate] = manager.document.bodyOrder as [BodyId, BodyId];
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: [
        {
          componentId: 'comp_block',
          name: 'Block',
          bodyId: block,
          grounded: true,
          placement: {
            translation: { x: 0, y: 20, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 }
          }
        },
        {
          componentId: 'comp_plate',
          name: 'Plate',
          bodyId: plate,
          grounded: false,
          placement: {
            translation: { x: -30, y: 12, z: 5 },
            rotation: { x: 0, y: 0, z: 0, w: 1 }
          }
        },
        ...(copy
          ? [
              {
                componentId: 'comp_plate_copy',
                name: 'Plate 2',
                bodyId: plate,
                grounded: true,
                placement: {
                  translation: { x: 100, y: 0, z: 0 },
                  rotation: { x: 0, y: 0, z: 0, w: 1 }
                }
              }
            ]
          : [])
      ]
    })
  );
  manager.execute(
    commandFactories.addAssemblyJoint({
      joint: {
        id: 'joint_turn',
        name: 'Revolute 1',
        kind: 'revolute',
        parent: {
          componentId: 'comp_block',
          frame: {
            origin: { x: 40, y: 5, z: 14 },
            zAxis: { x: 0, y: 0, z: 1 },
            xAxis: { x: 1, y: 0, z: 0 }
          }
        },
        child: {
          componentId: 'comp_plate',
          frame: {
            origin: { x: 6, y: 7, z: 0 },
            zAxis: { x: 0, y: 0, z: 1 },
            xAxis: { x: 1, y: 0, z: 0 }
          }
        },
        values: [0],
        limits: [null]
      }
    })
  );
  const document = manager.document;
  // Built once, as the app memoizes them: playback frames share them.
  const parts = assemblyViewParts(
    document,
    () => true,
    own.length ? new Set(own) : undefined
  );
  const at = (deg: number) =>
    buildAssemblyView(
      document,
      {
        overrides: new Map([['joint_turn', [deg]]]),
        placementOverrides: new Map(),
        selectedJointId: null,
        jointTool: null
      } satisfies Pick<
        AssemblyRuntimeState,
        'overrides' | 'placementOverrides' | 'selectedJointId' | 'jointTool'
      >,
      () => true,
      parts
    )!;
  return { block, plate, at };
}

function pmiLabel(
  pmiId: string,
  bodyId: string,
  anchor: { x: number; y: number; z: number },
  selected = false
) {
  return {
    pmiId,
    bodyId,
    anchor,
    svg: '<svg width="20" height="12"></svg>',
    name: pmiId,
    broken: false,
    selected
  };
}

function viewerProps(
  bodies: ModelViewerProps['bodies'],
  pmiLabels: ModelViewerProps['pmiLabels']
): ModelViewerProps {
  const props: Record<string, unknown> = {
    bodies,
    pmiLabels,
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
    sketchMode: null,
    assemblyView: null
  };
  for (const name of CALLBACKS) props[name] = vi.fn(() => false);
  for (const name of REFS) props[name] = { current: null };
  return props as unknown as ModelViewerProps;
}

/**
 * Where the PMI labels the viewer shows now sit, by name: one point per
 * label, sorted, so a body drawn twice shows its entry twice.
 */
function shownAnchors() {
  const anchors: Record<string, [number, number, number][]> = {};
  for (const label of labels) {
    // A label cleared from the scene is no longer shown.
    if (label.name !== 'pmi-label' || !label.parent) continue;
    const name = label.element.getAttribute('aria-label') ?? '';
    const { x, y, z } = label.position;
    (anchors[name] ??= []).push(
      [x, y, z].map((value) => Math.round(value * 1e6) / 1e6 + 0) as [
        number,
        number,
        number
      ]
    );
  }
  for (const points of Object.values(anchors))
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return anchors;
}

beforeEach(() => {
  labels.length = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ModelViewer model PMI in Assemble (#2263)', () => {
  it('draws each label through its component body’s solved joint pose', () => {
    const { block, plate, at } = inspectionAssembly();
    const bodies = [body(block, 'Block'), body(plate, 'Plate')];
    const pmi = [
      pmiLabel('Datum A', plate, { x: 10, y: 7, z: 2 }),
      pmiLabel('Position', plate, { x: 6, y: 15, z: 1 }),
      pmiLabel('Block datum', block, { x: 1, y: 2, z: 3 })
    ];
    const props = viewerProps(bodies, pmi);
    const view = render(createElement(ModelViewer, props));
    try {
      // Build: every label where it is modelled.
      expect(shownAnchors()).toEqual({
        'Datum A': [[10, 7, 2]],
        Position: [[6, 15, 1]],
        'Block datum': [[1, 2, 3]]
      });

      // Assemble at 0°: the block's frame lands at (40, 25, 14) and the
      // plate's (6, 7, 0) on it, so a plate point p sits at
      // p − (6, 7, 0) + (40, 25, 14); the block moves by its placement.
      view.rerender(
        createElement(ModelViewer, { ...props, assemblyView: at(0) })
      );
      expect(shownAnchors()).toEqual({
        'Datum A': [[44, 25, 16]],
        Position: [[40, 33, 15]],
        'Block datum': [[1, 22, 3]]
      });

      // 90°: the plate turns about the pivot's Z, (x, y) → (−y, x) about it.
      const turned = at(90);
      view.rerender(
        createElement(ModelViewer, { ...props, assemblyView: turned })
      );
      const atNinety = {
        'Datum A': [[40, 29, 16]],
        Position: [[32, 25, 15]],
        'Block datum': [[1, 22, 3]]
      };
      expect(shownAnchors()).toEqual(atNinety);

      // Labels rebuilt under the same view (a selection change) keep the
      // pose: nothing but the labels changed.
      const reselected = pmi.map((entry) =>
        entry.pmiId === 'Position' ? { ...entry, selected: true } : entry
      );
      view.rerender(
        createElement(ModelViewer, {
          ...props,
          pmiLabels: reselected,
          assemblyView: turned
        })
      );
      expect(shownAnchors()).toEqual(atNinety);

      // Back to Build: every label where it is modelled again.
      view.rerender(
        createElement(ModelViewer, {
          ...props,
          pmiLabels: reselected,
          assemblyView: null
        })
      );
      expect(shownAnchors()).toEqual({
        'Datum A': [[10, 7, 2]],
        Position: [[6, 15, 1]],
        'Block datum': [[1, 2, 3]]
      });
    } finally {
      view.unmount();
    }
  });

  // Review of #3139: a body two parts stand for is drawn twice, the second
  // under a copy's id; each copy carries its labels. A part drawn from its
  // own row (#2808) is another build — absent while it builds, or not drawn
  // — that the entry's face was never resolved on, so it carries none.
  it.each([
    [
      'a copy',
      [],
      [
        [40, 29, 16],
        [110, 7, 2]
      ]
    ],
    ['a part drawn from its own row', ['comp_plate'], [[110, 7, 2]]],
    [
      'parts each drawn from their own row',
      ['comp_plate', 'comp_plate_copy'],
      null
    ]
  ] as const)('labels each part drawing the body, with %s', (_, own, shown) => {
    const { block, plate, at } = inspectionAssembly({
      copy: true,
      own: [...own]
    });
    const props = viewerProps(
      [body(block, 'Block'), body(plate, 'Plate')],
      [pmiLabel('Datum A', plate, { x: 10, y: 7, z: 2 })]
    );
    const view = render(
      createElement(ModelViewer, { ...props, assemblyView: at(90) })
    );
    try {
      // The jointed plate at 90°, and the grounded copy at (100, 0, 0).
      expect(shownAnchors()).toEqual(shown ? { 'Datum A': shown } : {});
      view.rerender(createElement(ModelViewer, props));
      expect(shownAnchors()).toEqual({ 'Datum A': [[10, 7, 2]] });
    } finally {
      view.unmount();
    }
  });
});
