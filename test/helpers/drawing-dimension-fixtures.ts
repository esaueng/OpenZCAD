import { expect } from 'vitest';
import { parseCadPatchProposal } from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandsForCadPatch,
  composeCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  getLatestBodyId,
  getLatestSketchId,
  holeBody,
  importStepBody
} from '@openzcad/document-core';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DocumentNode,
  type DrawingAnnotation,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';

/**
 * D06 fixture parts, built from in-app features on the exact kernel, and
 * the two-view sheet that draws them. Shared by the dimension check and
 * the Auto-dimension generator, so both are measured on the same parts.
 */

const S = Math.SQRT2;

/** The turned foot of the D06 plan, as one revolved profile on XZ. */
export function footProfile() {
  const line = (x1: number, y1: number, x2: number, y2: number) => ({
    objectKind: 'line',
    x1,
    y1,
    x2,
    y2
  });
  const arc = (
    centerX: number,
    centerY: number,
    startAngleDeg: number,
    endAngleDeg: number
  ) => ({
    objectKind: 'arc',
    centerX,
    centerY,
    radius: 4,
    startAngleDeg,
    endAngleDeg
  });
  const h = 4 * S;
  return [
    line(0, 0, 16, 0),
    line(16, 0, 16 + h / 2, h / 2),
    arc(16, h, -45, 0),
    line(20, h, 20, 29 - h),
    arc(16, 29 - h, 0, 45),
    line(16 + h / 2, 29 - h / 2, 20.5 - h / 2, 24.5 + h / 2),
    arc(20.5, 24.5 + h, 180, 225),
    line(16.5, 24.5 + h, 16.5, 50),
    line(16.5, 50, 12.5, 50),
    line(12.5, 50, 12.5, 9),
    line(12.5, 9, 0, 9),
    line(0, 9, 0, 0)
  ];
}

/**
 * A revolve proposal turns the sketch's first object; the foot's profile is
 * a chain of lines and arcs, so point its revolve at every object, as the
 * Revolve tool does for a picked region.
 */
export function revolveWholeSketches(
  document: ProjectDocument
): ProjectDocument {
  const nodes = { ...document.nodes } as Record<string, DocumentNode>;
  for (const [key, node] of Object.entries(nodes)) {
    const data = (
      node as { data?: { featureKind?: string; sketchId?: SketchId } }
    ).data;
    if (data?.featureKind !== 'revolve' || !data.sketchId) continue;
    const sketch = findSketch(document, data.sketchId)!;
    nodes[key] = {
      ...node,
      data: {
        ...data,
        profile: { all: true, sourceEntityIds: [...sketch.objectIds] }
      }
    } as DocumentNode;
  }
  return { ...document, nodes };
}

export async function buildPart(
  adapter: ExactKernelAdapter,
  operations: unknown[]
) {
  const manager = new CommandManager(
    createProjectDocument('Audit', toUserId('user_audit'))
  );
  manager.execute(
    composeCommands(
      'Build',
      commandsForCadPatch(
        manager.document,
        parseCadPatchProposal({
          proposalId: 'proposal_audit',
          summary: 'Build a test part.',
          assumptions: [],
          operations
        })
      )
    )
  );
  const document = revolveWholeSketches(manager.document);
  const synced = await adapter.syncDocument(document);
  expect(synced.warnings).toEqual([]);
  const bodies = synced.bodyRepresentations;
  const bodyId = document.bodyOrder.at(-1)!;
  return { document, bodies, bodyId, body: bodies[bodyId]! };
}

export const footOperations = () => [
  {
    kind: 'add_sketch',
    name: 'Profile',
    plane: 'XZ',
    offset: 0,
    objects: footProfile(),
    localId: '$profile'
  },
  {
    kind: 'add_revolve',
    name: 'Foot',
    localId: '$foot',
    sketchId: '$profile',
    axis: 'vertical',
    angleDeg: null
  }
];

export const frontId = 'dvw_front' as DrawingViewId;
export const topId = 'dvw_top' as DrawingViewId;

export function sheetOf(
  bodyId: BodyId,
  annotations: DrawingAnnotation[] = [],
  orientations: DrawingView['orientation'][] = ['front', 'top']
): DrawingSheet {
  const ids: Partial<Record<DrawingView['orientation'], DrawingViewId>> = {
    front: frontId,
    top: topId
  };
  return {
    sheetId: 'dsht_audit' as DrawingSheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: orientations.map((orientation, index) => ({
      viewId: ids[orientation] ?? (`dvw_${orientation}` as DrawingViewId),
      orientation,
      bodyIds: [bodyId],
      centerMm: { x: 100, y: 100 + 100 * index },
      hiddenLines: false
    })),
    ...(annotations.length > 0 ? { annotations } : {})
  };
}

/** An L section on XZ: steps at z = 10 and x = 10, extruded 8 along Y. */
export const stepOperations = () => [
  {
    kind: 'add_sketch',
    name: 'Step',
    plane: 'XZ',
    offset: 0,
    objects: [
      [0, 0, 30, 0],
      [30, 0, 30, 10],
      [30, 10, 10, 10],
      [10, 10, 10, 20],
      [10, 20, 0, 20],
      [0, 20, 0, 0]
    ].map(([x1, y1, x2, y2]) => ({ objectKind: 'line', x1, y1, x2, y2 })),
    localId: '$step'
  },
  {
    kind: 'add_extrude',
    name: 'Step',
    localId: '$stepBody',
    sketchId: '$step',
    distance: 8,
    samplePoint: { x: 5, y: 5 }
  }
];

/** A plain 30 × 20 × 12 box on XZ, extruded along Y. */
export const boxOperations = () => [
  {
    kind: 'add_sketch',
    name: 'Box',
    plane: 'XZ',
    offset: 0,
    objects: [
      {
        objectKind: 'rectangle',
        width: 30,
        height: 12,
        centerX: 15,
        centerY: 6
      }
    ],
    localId: '$box'
  },
  {
    kind: 'add_extrude',
    name: 'Box',
    localId: '$boxBody',
    sketchId: '$box',
    distance: 20,
    samplePoint: { x: 2, y: 2 }
  }
];

/** A 40 × 20 plate, 6 thick, with Ø6 holes at each `holes` centre. */
export const plateOperations = (
  holes: [number, number][] = [
    [10, 10],
    [30, 10]
  ]
) => [
  {
    kind: 'add_sketch',
    name: 'Plate',
    plane: 'XZ',
    offset: 0,
    objects: [
      {
        objectKind: 'rectangle',
        width: 40,
        height: 20,
        centerX: 20,
        centerY: 10
      },
      ...holes.map(([centerX, centerY]) => ({
        objectKind: 'circle',
        radius: 3,
        centerX,
        centerY
      }))
    ],
    localId: '$plate'
  },
  {
    kind: 'add_extrude',
    name: 'Plate',
    localId: '$plateBody',
    sketchId: '$plate',
    distance: 6,
    samplePoint: { x: 2, y: 2 }
  }
];

/** A 40 square flange with a Ø12 bore and 4× Ø3 on a Ø20 bolt circle. */
export const flangeOperations = () => {
  const hole = (centerX: number, centerY: number) => ({
    objectKind: 'circle',
    radius: 1.5,
    centerX,
    centerY
  });
  return [
    {
      kind: 'add_sketch',
      name: 'Flange',
      plane: 'XZ',
      offset: 0,
      objects: [
        {
          objectKind: 'rectangle',
          width: 40,
          height: 40,
          centerX: 20,
          centerY: 20
        },
        { objectKind: 'circle', radius: 6, centerX: 20, centerY: 20 },
        hole(30, 20),
        hole(20, 30),
        hole(10, 20),
        hole(20, 10)
      ],
      localId: '$flange'
    },
    {
      kind: 'add_extrude',
      name: 'Flange',
      localId: '$flangeBody',
      sketchId: '$flange',
      distance: 5,
      samplePoint: { x: 2, y: 2 }
    }
  ];
};

/** A 30 × 20 block, 8 deep, with an R5 round on one corner. */
export const roundedOperations = () => [
  {
    kind: 'add_sketch',
    name: 'Rounded',
    plane: 'XZ',
    offset: 0,
    objects: [
      { objectKind: 'line', x1: 0, y1: 0, x2: 30, y2: 0 },
      { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: 15 },
      {
        objectKind: 'arc',
        centerX: 25,
        centerY: 15,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 90
      },
      { objectKind: 'line', x1: 25, y1: 20, x2: 0, y2: 20 },
      { objectKind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 }
    ],
    localId: '$rounded'
  },
  {
    kind: 'add_extrude',
    name: 'Rounded',
    localId: '$roundedBody',
    sketchId: '$rounded',
    distance: 8,
    samplePoint: { x: 5, y: 5 }
  }
];

/**
 * The plan's corpus bracket: a 60 × 30 plate on XZ, 6 thick, its two top
 * corners rounded R6, with a 20 long, 8 wide slot through it (centres at
 * x = 20 and 40, z = 12).
 */
export const bracketOperations = () => {
  const line = (x1: number, y1: number, x2: number, y2: number) => ({
    objectKind: 'line',
    x1,
    y1,
    x2,
    y2
  });
  const arc = (
    centerX: number,
    centerY: number,
    radius: number,
    startAngleDeg: number,
    endAngleDeg: number
  ) => ({
    objectKind: 'arc',
    centerX,
    centerY,
    radius,
    startAngleDeg,
    endAngleDeg
  });
  return [
    {
      kind: 'add_sketch',
      name: 'Bracket',
      plane: 'XZ',
      offset: 0,
      objects: [
        line(0, 0, 60, 0),
        line(60, 0, 60, 24),
        arc(54, 24, 6, 0, 90),
        line(54, 30, 6, 30),
        arc(6, 24, 6, 90, 180),
        line(0, 24, 0, 0),
        // The slot.
        line(20, 8, 40, 8),
        arc(40, 12, 4, -90, 90),
        line(40, 16, 20, 16),
        arc(20, 12, 4, 90, 270)
      ],
      localId: '$bracket'
    },
    {
      kind: 'add_extrude',
      name: 'Bracket',
      localId: '$bracketBody',
      sketchId: '$bracket',
      distance: 6,
      samplePoint: { x: 5, y: 3 }
    }
  ];
};

/**
 * #2214: a Cone primitive, a frustum whose one conical wall runs from end
 * cap to end cap. 13 → 12 over 32 is 1:16 on diameter, arctan(1/32) ≈
 * 1.79° to the axis; Remus publishes its complement, 88.21°.
 */
export const frustumOperations = (
  bottomRadius: number,
  topRadius: number,
  height = 32
) => [
  {
    kind: 'add_primitive',
    name: 'Cone',
    localId: '$cone',
    primitiveKind: 'cone',
    dimensions: {
      width: null,
      height,
      depth: null,
      radius: null,
      bottomRadius,
      topRadius,
      majorRadius: null,
      minorRadius: null
    }
  }
];

const profileLine = (x1: number, y1: number, x2: number, y2: number) => ({
  objectKind: 'line',
  x1,
  y1,
  x2,
  y2
});

/** One revolved profile on XZ, a closed chain of lines through `points`. */
function revolvedPolygon(points: [number, number][]) {
  return [
    {
      kind: 'add_sketch',
      name: 'Profile',
      plane: 'XZ',
      offset: 0,
      objects: points.map(([x, z], index) => {
        const [x2, z2] = points[(index + 1) % points.length]!;
        return profileLine(x, z, x2, z2);
      }),
      localId: '$profile'
    },
    {
      kind: 'add_revolve',
      name: 'Turned',
      localId: '$turned',
      sketchId: '$profile',
      axis: 'vertical',
      angleDeg: null
    }
  ];
}

/**
 * #2214: a stepped BSPT-like sleeve, Ø12 bore. Its 1:16 (on diameter)
 * taper runs Ø20 → Ø21 from the end face at z = 0 to the shoulder at
 * z = 16, then Ø28 to z = 30.
 */
export const taperSleeveOperations = () =>
  revolvedPolygon([
    [6, 0],
    [10, 0],
    [10.5, 16],
    [14, 16],
    [14, 30],
    [6, 30]
  ]);

/**
 * A Ø40 × 30 turned bar whose bottom edge is chamfered 2 radially by 4
 * along the axis: 4 × 26.57° to the axis (arctan(2/4)), not 45°, so the
 * angle's basis shows.
 */
export const bevelledBarOperations = () =>
  revolvedPolygon([
    [0, 0],
    [18, 0],
    [20, 4],
    [20, 30],
    [0, 30]
  ]);

/**
 * A 30 × 20 block on XZ whose top-right corner is a 45° slope, rounded R5
 * into the right face: the arc is tangent to x = 30 and to the slope, so
 * its centre (25, 10) follows from them and its radius.
 */
export const slopedOperations = () => {
  const c = 5 / Math.SQRT2;
  const end = { x: 25 + c, z: 10 + c };
  return [
    {
      kind: 'add_sketch',
      name: 'Sloped',
      plane: 'XZ',
      offset: 0,
      objects: [
        { objectKind: 'line', x1: 0, y1: 0, x2: 30, y2: 0 },
        { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: 10 },
        {
          objectKind: 'arc',
          centerX: 25,
          centerY: 10,
          radius: 5,
          startAngleDeg: 0,
          endAngleDeg: 45
        },
        {
          objectKind: 'line',
          x1: end.x,
          y1: end.z,
          x2: end.x - (20 - end.z),
          y2: 20
        },
        { objectKind: 'line', x1: end.x - (20 - end.z), y1: 20, x2: 0, y2: 20 },
        { objectKind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 }
      ],
      localId: '$sloped'
    },
    {
      kind: 'add_extrude',
      name: 'Sloped',
      localId: '$slopedBody',
      sketchId: '$sloped',
      distance: 8,
      samplePoint: { x: 5, y: 5 }
    }
  ];
};

/**
 * A 40 × 30 × 8 plate drilled from its top face with two Ø6 through holes,
 * each countersunk Ø12 × 90°, 20 apart, by the Hole feature.
 */
export async function countersunkPlate(adapter: ExactKernelAdapter) {
  const base = addPrimitiveFeature(
    createProjectDocument('Countersunk plate', toUserId('user_audit')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 8 }
    }
  );
  let bodyId = base.bodyOrder[0]!;
  let document = base;
  // Hole centres at y = 7.5 and 22.5 on the plate's centre line x = 20:
  // the feature places each from the top face's area centroid, which the
  // first hole moves, along the face's u, which runs along −y.
  for (const y of [7.5, 22.5]) {
    const synced = await adapter.syncDocument(document);
    const top = synced.bodyRepresentations[bodyId]!.topology!.faces.find(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        (face.geometry.normal?.z ?? 0) > 0.5
    )!;
    const u = top.geometry!.centroid!.y - y;
    const drilled = holeBody(document, {
      name: 'Hole',
      targetBodyId: bodyId,
      faceHash: top.hash,
      ...(top.reference ? { faceReference: top.reference } : {}),
      style: 'countersink',
      diameter: 6,
      depthMode: 'through',
      countersinkDiameter: 12,
      countersinkAngleDeg: 90,
      position: { u, v: 0 },
      positionAnchor: 'centroid'
    });
    document = drilled.document;
    bodyId = drilled.bodyId;
  }
  const synced = await adapter.syncDocument(document);
  expect(synced.warnings).toEqual([]);
  return { document, bodies: synced.bodyRepresentations, bodyId };
}

/**
 * D06 slice D: a part as a history-less import. Exports `bodyId` of the
 * built `document` as STEP through the kernel and imports it back, so the
 * body carries only what the file does: faces and edges, no features.
 */
export async function importAsStep(
  adapter: ExactKernelAdapter,
  document: ProjectDocument,
  bodyId: BodyId
) {
  const source = { ...document, derived: await adapter.syncDocument(document) };
  const stepText = await adapter.exportStep(source, [bodyId]);
  let imported = importStepBody(
    createProjectDocument('Imported', toUserId('user_import')),
    {
      name: 'Imported part',
      artifactId: 'artifact_d06_import',
      sourceName: 'part.step',
      stepText
    }
  ).document;
  const synced = await adapter.syncDocument(imported);
  expect(synced.warnings).toEqual([]);
  imported = { ...imported, derived: synced };
  const importedId = imported.bodyOrder[0]!;
  const bodies = synced.bodyRepresentations;
  return {
    document: imported,
    bodies,
    bodyId: importedId,
    body: bodies[importedId]!
  };
}

/**
 * A 40 × 30 × 8 plate with two counterbored holes on its top face: Ø6
 * through, Ø11 × 3 deep, at x = 10 and 30 on y = 15.
 */
export function counterboredPlateDocument(): {
  document: ProjectDocument;
  bodyId: BodyId;
} {
  let document = addPrimitiveFeature(
    createProjectDocument('Counterbored plate', toUserId('user_audit')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 8 }
    }
  );
  let bodyId = document.bodyOrder[0]!;
  for (const [radius, depth] of [
    [5.5, 3],
    [3, 8]
  ] as const)
    for (const centerX of [10, 30]) {
      const sketched = addSketchFeature(document, {
        name: 'Hole',
        plane: 'XY',
        offset: 8,
        object: { objectKind: 'circle', radius, centerX, centerY: 15 }
      }).document;
      document = extrudeSketch(sketched, {
        name: 'Cut',
        sketchId: getLatestSketchId(sketched)!,
        distance: -depth,
        operation: 'cut',
        targetBodyId: bodyId
      }).document;
      bodyId = getLatestBodyId(document)!;
    }
  return { document, bodyId };
}
