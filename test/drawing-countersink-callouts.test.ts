import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  holeBody,
  type HoleInput
} from '@openzcad/document-core';
import {
  frameForPlaneRef,
  projectFaceSilhouette,
  silhouetteFaceFromTopology
} from '@openzcad/geometry';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingEdgeRef,
  type EdgeTopology,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import {
  readCountersink,
  resolveDrawingAnnotation
} from '../apps/web/src/lib/drawing/annotations';
import { pickableFaces } from '../apps/web/src/lib/drawing/annotationPicking';
import {
  auditDrawingDimensions,
  readDimensionState
} from '../apps/web/src/lib/drawing/dimensionAudit';
import {
  bevelledBarOperations,
  buildPart,
  frontId,
  sheetOf,
  topId
} from './helpers/drawing-dimension-fixtures';
import {
  autoDimension,
  drawnViews
} from './helpers/drawing-auto-dimension-harness';

/**
 * #3162: Remus publishes a cone's `halfAngle` from the radial plane to its
 * generator, so a countersink's included angle is 2 × (90° − halfAngle),
 * and a cone's radius grows by 1 / tan(halfAngle) per unit along its axis.
 * A 90° countersink reads the same either way; these use others.
 *
 * #3165: a countersink's cones are its own, not a chamfer group's shared
 * with another hole's countersink or an exterior chamfer of equal size.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
type Bodies = Record<string, BodyRepresentation>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const DEG = Math.PI / 180;

async function synced(document: ProjectDocument) {
  const result = await adapter.syncDocument(document);
  expect(result.warnings).toEqual([]);
  return result.bodyRepresentations;
}

/**
 * `document`'s last body drilled from its highest up-facing plane, at its
 * centroid or, given `y`, on the centroid's x at `y` (the face's u runs
 * along −y).
 */
async function drilledFromTop(
  document: ProjectDocument,
  hole: Partial<HoleInput>,
  y?: number
) {
  const bodyId = document.bodyOrder.at(-1)!;
  const top = (await synced(document))
    [bodyId]!.topology!.faces.filter(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        (face.geometry.normal?.z ?? 0) > 0.999
    )
    .sort((a, b) => b.geometry!.center.z - a.geometry!.center.z)[0]!;
  return holeBody(document, {
    name: 'Hole',
    targetBodyId: bodyId,
    faceHash: top.hash,
    ...(top.reference ? { faceReference: top.reference } : {}),
    style: 'countersink',
    diameter: 6,
    depthMode: 'through',
    position: { u: y === undefined ? 0 : top.geometry!.centroid!.y - y, v: 0 },
    positionAnchor: 'centroid',
    ...hole
  }).document;
}

const plate = (depth: number, height = 30) =>
  addPrimitiveFeature(createProjectDocument('Plate', toUserId('test')), {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height, depth }
  });

/** A 20 plate with a Ø6 × 8 Hole from the top, countersunk Ø12 × `angle`. */
async function countersunk(angle: number) {
  const document = await drilledFromTop(plate(20), {
    depthMode: 'blind',
    depth: 8,
    countersinkDiameter: 12,
    countersinkAngleDeg: angle
  });
  const bodyId = document.bodyOrder.at(-1)!;
  return { bodyId, bodies: await synced(document) };
}

const ref = (bodyId: BodyId, edge: EdgeTopology): DrawingEdgeRef => ({
  bodyId,
  hash: edge.hash,
  ...(edge.reference ? { reference: edge.reference } : {})
});

/** The highest circle of `radius` on the body. */
function topCircle(bodies: Bodies, bodyId: BodyId, radius: number) {
  const edge = bodies[bodyId]!.topology!.edges.filter(
    (candidate) =>
      Math.abs((candidate.curve?.circle?.radius ?? -1) - radius) < 1e-6
  ).sort((a, b) => b.curve!.circle!.center.z - a.curve!.circle!.center.z)[0];
  expect(edge, `a Ø${2 * radius} circle`).toBeDefined();
  return edge!;
}

/** The hole's diameter with the countersink's outer rim as its callout. */
function callout(
  bodies: Bodies,
  bodyId: BodyId,
  holeRadius: number,
  rimRadius: number
): DrawingAnnotation {
  return {
    annotationId: 'dann_csk' as DrawingAnnotationId,
    kind: 'diameter',
    viewId: topId,
    edge: ref(bodyId, topCircle(bodies, bodyId, holeRadius)),
    countersink: ref(bodyId, topCircle(bodies, bodyId, rimRadius)),
    placementMm: { x: 20, y: 20 }
  };
}

function label(annotation: DrawingAnnotation, bodyId: BodyId, bodies: Bodies) {
  const top = sheetOf(bodyId, [], ['top']).views[0]!;
  const resolved = resolveDrawingAnnotation(annotation, top, bodies, 'mm');
  return resolved.ok ? resolved.resolved.label : resolved.message;
}

function coneOf(bodies: Bodies, bodyId: BodyId): FaceTopology {
  const cones = bodies[bodyId]!.topology!.faces.filter(
    (face) => face.geometry?.surfaceType === 'cone'
  );
  expect(cones).toHaveLength(1);
  return cones[0]!;
}

describe('#3162 a countersink callout states the included angle', () => {
  for (const angle of [82, 90, 100, 120]) {
    it(`reads a ${angle}° countersink as ${angle}° (#3162)`, async () => {
      const { bodyId, bodies } = await countersunk(angle);
      const annotation = callout(bodies, bodyId, 3, 6);
      // On main an 82° countersink read "× 98°", a 120° one "× 60°".
      expect(label(annotation, bodyId, bodies)).toBe(
        `Ø6 × 8 DEEP, CSK Ø12 × ${angle}°`
      );
      // Dimension Check reads the callout it states.
      const audit = auditDrawingDimensions(
        sheetOf(bodyId, [annotation], ['front', 'top']),
        bodies,
        'mm'
      );
      expect(audit.unchecked).toEqual([]);
    }, 180_000);
  }
});

/** The widths across a cone's two side-on outline lines, at each end. */
function widths(lines: readonly (readonly [number, number][])[]) {
  expect(lines).toHaveLength(2);
  const [a, b] = lines;
  return [0, 1]
    .map((end) =>
      Math.hypot(a![end]![0] - b![end]![0], a![end]![1] - b![end]![1])
    )
    .sort((x, y) => x - y);
}

describe('#3162 a cone’s outline follows the cone', () => {
  it('outlines an 82° countersink’s cone between its rims in a drawing view', async () => {
    const { bodyId, bodies } = await countersunk(82);
    const cone = coneOf(bodies, bodyId);
    const sheet = sheetOf(bodyId, [], ['front']);
    const faces = pickableFaces(sheet, drawnViews(sheet, bodies), bodies, 'mm');
    const outline = faces.find(
      (entry) => entry.view.viewId === frontId && entry.face.hash === cone.hash
    );
    expect(outline).toBeDefined();
    // Side-on at 1:1, Ø6 where it meets the bore and Ø12 at its rim. On
    // main, Ø~5 and Ø~16: tan(49°) wide per unit of length, not tan(41°).
    const [narrow, wide] = widths(outline!.lines);
    expect(narrow).toBeCloseTo(6, 6);
    expect(wide).toBeCloseTo(12, 6);
  }, 180_000);

  it('projects a 120° countersink’s cone into a sketch by its side lines', async () => {
    const { bodyId, bodies } = await countersunk(120);
    const body = bodies[bodyId]!;
    const cone = coneOf(bodies, bodyId);
    const boundary = body.topology!.edges.filter(
      (edge) =>
        edge.displayRole !== 'seam' &&
        (edge.adjacentFaceHashes ?? []).includes(cone.hash)
    );
    const xz = frameForPlaneRef(
      { type: 'canonical', plane: 'XZ', offset: 0 },
      (value) => Number(value)
    );
    const outcome = projectFaceSilhouette(
      silhouetteFaceFromTopology(cone, boundary, body.mesh),
      xz
    );
    // On main it was refused: its rims missed a cone 3× too steep.
    expect(outcome.status).toBe('projected');
    if (outcome.status !== 'projected') return;
    const lines = outcome.parts.map((part) => {
      const line = part.data as {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      };
      return [
        [line.x1, line.y1],
        [line.x2, line.y2]
      ] as [number, number][];
    });
    // From the Ø12 rim on the top face to the Ø6 bore 3 / tan 60° below.
    const depth = 3 / Math.tan(60 * DEG);
    for (const line of lines) {
      const spans = line.map(([, y]) => y).sort((p, q) => p - q);
      expect(spans[1]! - spans[0]!).toBeCloseTo(depth, 6);
    }
    const ends = lines.map((line) => [...line].sort((p, q) => p[1] - q[1]));
    const [narrow, wide] = widths(ends);
    expect(narrow).toBeCloseTo(6, 6);
    expect(wide).toBeCloseTo(12, 6);
  }, 180_000);
});

describe('#3165 a countersink keeps its own cones', () => {
  /** Ø6 CSK Ø10 and Ø8 CSK Ø12 through a 20 plate: two 2 × 45° cones. */
  async function twoSizes() {
    let document = await drilledFromTop(
      plate(20),
      { countersinkDiameter: 10, countersinkAngleDeg: 90 },
      7.5
    );
    document = await drilledFromTop(
      document,
      { diameter: 8, countersinkDiameter: 12, countersinkAngleDeg: 90 },
      22.5
    );
    const bodyId = document.bodyOrder.at(-1)!;
    return { bodyId, bodies: await synced(document) };
  }

  it('calls out two hole sizes whose countersink cones are alike (#3165)', async () => {
    const { bodyId, bodies } = await twoSizes();
    const { requirements } = readDimensionState(
      sheetOf(bodyId, [], ['top', 'front']),
      bodies,
      'mm'
    ).bodies.get(bodyId)!;
    expect(
      requirements.countersinks
        .map((group) => [2 * group.hole.radius, group.chamfer.faces.length])
        .sort((a, b) => a[0]! - b[0]!)
    ).toEqual([
      [6, 1],
      [8, 1]
    ]);
    // No cone is left over as a chamfer of its own.
    expect(
      requirements.chamfers.every((group) =>
        requirements.countersinks.some((sink) => sink.chamfer === group)
      )
    ).toBe(true);
    const { plan, audit, views } = autoDimension(
      sheetOf(bodyId, [], ['top', 'front']),
      bodies
    );
    const top = views.find((entry) => entry.view.viewId === topId)!.view;
    // On main: plain Ø6 and Ø8 and a "2× 2 × 45°" chamfer.
    expect(
      plan.annotations
        .filter(
          (annotation) =>
            annotation.kind === 'diameter' &&
            annotation.countersink !== undefined
        )
        .map((annotation) => {
          const resolved = resolveDrawingAnnotation(
            annotation,
            top,
            bodies,
            'mm'
          );
          return resolved.ok ? resolved.resolved.label : resolved.message;
        })
        .sort()
    ).toEqual(['Ø6 THRU, CSK Ø10 × 90°', 'Ø8 THRU, CSK Ø12 × 90°']);
    expect(plan.annotations.map((annotation) => annotation.kind)).not.toContain(
      'chamfer'
    );
    expect(audit).toMatchObject({
      missing: [],
      redundant: [],
      unmeasurable: [],
      unchecked: []
    });
  }, 180_000);

  it('keeps a countersink callout checked when its cone matches an end chamfer (#3165)', async () => {
    // A Ø40 bar chamfered 2 radially by 4 along its axis at its foot, and
    // a Ø6 through hole down its axis countersunk to Ø10 at 2 × arctan(1/2):
    // the same 2 by 4 cone.
    const bar = await buildPart(adapter, bevelledBarOperations());
    const angle = (2 * Math.atan(0.5)) / DEG;
    const document = await drilledFromTop(bar.document, {
      countersinkDiameter: 10,
      countersinkAngleDeg: angle
    });
    const bodyId = document.bodyOrder.at(-1)!;
    const bodies = await synced(document);
    const annotation = callout(bodies, bodyId, 3, 5);
    expect(label(annotation, bodyId, bodies)).toBe('Ø6 THRU, CSK Ø10 × 53.1°');
    const sheet = sheetOf(bodyId, [annotation], ['front', 'top']);
    const state = readDimensionState(sheet, bodies, 'mm');
    const { requirements } = state.bodies.get(bodyId)!;
    expect(requirements.countersinks).toHaveLength(1);
    expect(requirements.countersinks[0]!.chamfer.faces).toHaveLength(1);
    // On main the callout was unchecked, its cone a "2×" chamfer's.
    expect(state.audit.unchecked).toEqual([]);
    // The end chamfer is still a chamfer of its own, unstated.
    expect(state.audit.missing.map((finding) => finding.message)).toContain(
      '4 × 26.6° chamfer.'
    );
  }, 180_000);

  it('reads no countersink from an end chamfer round a bore through a turned part (#3165)', async () => {
    // The bar's 2 by 4 foot chamfer, about a plain Ø6 hole down its axis:
    // a cone round the hole's lower end that spans all of it, never opening
    // onto its bore.
    const bar = await buildPart(adapter, bevelledBarOperations());
    const document = await drilledFromTop(bar.document, { style: 'simple' });
    const bodyId = document.bodyOrder.at(-1)!;
    const bodies = await synced(document);
    const foot = bodies[bodyId]!.topology!.edges.find(
      (edge) =>
        Math.abs((edge.curve?.circle?.radius ?? 0) - 20) < 1e-6 &&
        Math.abs(edge.curve!.circle!.center.z - 4) < 1e-6
    )!;
    const bottom = bodies[bodyId]!.topology!.edges.find(
      (edge) =>
        Math.abs((edge.curve?.circle?.radius ?? 0) - 3) < 1e-6 &&
        Math.abs(edge.curve!.circle!.center.z) < 1e-6
    )!;
    const annotation: DrawingAnnotation = {
      annotationId: 'dann_csk' as DrawingAnnotationId,
      kind: 'diameter',
      viewId: topId,
      edge: ref(bodyId, bottom),
      countersink: ref(bodyId, foot),
      placementMm: { x: 20, y: 20 }
    };
    // On main: "Ø6 THRU, CSK Ø40 × 126.9°".
    expect(label(annotation, bodyId, bodies)).not.toMatch(/^Ø/);
    const { requirements } = readDimensionState(
      sheetOf(bodyId, [], ['front', 'top']),
      bodies,
      'mm'
    ).bodies.get(bodyId)!;
    expect(requirements.countersinks).toEqual([]);
    expect(requirements.chamfers.map((group) => group.faces.length)).toEqual([
      1
    ]);
  }, 180_000);
  /** Its plain diameter on the circle of `radius` where its bore starts. */
  const plain = (
    bodies: Bodies,
    bodyId: BodyId,
    radius: number
  ): DrawingAnnotation => ({
    annotationId: `dann_d${radius}` as DrawingAnnotationId,
    kind: 'diameter',
    viewId: topId,
    edge: ref(bodyId, topCircle(bodies, bodyId, radius)),
    placementMm: { x: 20, y: 20 + radius }
  });

  /** "2× 2 × 45°" on the cone that opens to `rimRadius`. */
  function counted(
    bodies: Bodies,
    bodyId: BodyId,
    rimRadius: number,
    count = 2,
    annotationId = 'dann_chamfer'
  ): DrawingAnnotation {
    const { faces } = bodies[bodyId]!.topology!;
    const rim = topCircle(bodies, bodyId, rimRadius);
    const cone = faces.find(
      (face) =>
        face.geometry?.surfaceType === 'cone' &&
        (rim.adjacentFaceHashes ?? []).includes(face.hash)
    )!;
    expect(cone, `the cone at Ø${2 * rimRadius}`).toBeDefined();
    return {
      annotationId: annotationId as DrawingAnnotationId,
      kind: 'chamfer',
      viewId: frontId,
      face: {
        bodyId,
        hash: cone.hash,
        ...(cone.reference ? { reference: cone.reference } : {})
      },
      count,
      placementMm: { x: 40, y: 40 }
    };
  }

  const chamfersMissing = (audit: ReturnType<typeof auditDrawingDimensions>) =>
    audit.missing
      .map((finding) => finding.message)
      .filter((message) => /chamfer/.test(message));

  it('still credits a counted chamfer dimension saved over both holes’ cones (#3165 review)', async () => {
    // A drawing made before the fix: plain Ø6 and Ø8, and "2× 2 × 45°" on
    // one of the cones, which then stated both.
    const { bodyId, bodies } = await twoSizes();
    const audit = auditDrawingDimensions(
      sheetOf(
        bodyId,
        [
          plain(bodies, bodyId, 3),
          plain(bodies, bodyId, 4),
          counted(bodies, bodyId, 5)
        ],
        ['front', 'top']
      ),
      bodies,
      'mm'
    );
    expect(audit.unchecked).toEqual([]);
    expect(audit.redundant).toEqual([]);
    // Without it, the other hole's cone read as an unstated chamfer.
    expect(chamfersMissing(audit)).toEqual([]);
  }, 180_000);

  it('credits the counted chamfer’s other cone whichever annotation comes first (#3165 re-check)', async () => {
    // A Ø6 countersink callout states its own cone; the saved "2×" on that
    // cone still states the Ø8's, before or after it.
    const { bodyId, bodies } = await twoSizes();
    const csk = callout(bodies, bodyId, 3, 5);
    const d8 = plain(bodies, bodyId, 4);
    const chamfer = counted(bodies, bodyId, 5);
    const audits = [
      [csk, d8, chamfer],
      [chamfer, d8, csk]
    ].map((annotations) =>
      auditDrawingDimensions(
        sheetOf(bodyId, annotations, ['front', 'top']),
        bodies,
        'mm'
      )
    );
    for (const audit of audits) {
      expect(audit.unchecked).toEqual([]);
      expect(chamfersMissing(audit)).toEqual([]);
    }
    expect(audits[0]!.stated).toBe(audits[1]!.stated);
  }, 180_000);

  /**
   * Ø6 CSK Ø10, Ø8 CSK Ø12 and Ø11 CSK Ø15 on a 40 × 50 plate: three 2 ×
   * 45° cones that were one "3×" chamfer before, now one per hole.
   */
  async function threeHoles() {
    let document = plate(20, 50);
    for (const [diameter, countersinkDiameter, y] of [
      [6, 10, 10],
      [8, 12, 25],
      [11, 15, 40]
    ] as const)
      document = await drilledFromTop(
        document,
        { diameter, countersinkDiameter, countersinkAngleDeg: 90 },
        y
      );
    const bodyId = document.bodyOrder.at(-1)!;
    const bodies = await synced(document);
    const audit = (chamfers: DrawingAnnotation[]) =>
      auditDrawingDimensions(
        sheetOf(
          bodyId,
          [
            plain(bodies, bodyId, 3),
            plain(bodies, bodyId, 4),
            plain(bodies, bodyId, 5.5),
            ...chamfers
          ],
          ['front', 'top']
        ),
        bodies,
        'mm'
      );
    return { bodyId, bodies, audit };
  }

  it('credits no more cones than a counted chamfer dimension counts (#3165 re-check)', async () => {
    const { bodyId, bodies, audit } = await threeHoles();
    // "2×" on the Ø6's cone does not count as all three: it states its
    // own, not some other one as well.
    const others = ['2 × 45° chamfer.', '2 × 45° chamfer.'];
    expect(chamfersMissing(audit([counted(bodies, bodyId, 5)]))).toEqual(
      others
    );
    // Twice, the second repeats the first and states nothing more.
    const twice = audit([
      counted(bodies, bodyId, 5, 2, 'dann_first'),
      counted(bodies, bodyId, 5, 2, 'dann_second')
    ]);
    expect(chamfersMissing(twice)).toEqual(others);
    expect(twice.redundant.map((finding) => finding.annotationId)).toEqual([
      'dann_second'
    ]);
    // "3×", saved when they were one, states all three, before or after
    // the Ø8's countersink callout.
    const csk8 = callout(bodies, bodyId, 4, 6);
    for (const chamfers of [
      [counted(bodies, bodyId, 5, 3), csk8],
      [csk8, counted(bodies, bodyId, 5, 3)]
    ]) {
      const result = audit(chamfers);
      expect(result.unchecked).toEqual([]);
      expect(chamfersMissing(result)).toEqual([]);
    }
  }, 180_000);
});

/** A circle about the z axis at height z, between the given faces. */
const circle = (
  hash: string,
  radius: number,
  z: number,
  faces: string[]
): EdgeTopology =>
  ({
    hash,
    adjacentFaceHashes: faces,
    curve: {
      circle: { center: { x: 0, y: 0, z }, axis: { x: 0, y: 0, z: 1 }, radius }
    },
    points: [radius, 0, z, -radius, 0, z]
  }) as unknown as EdgeTopology;

/** A 45° cone about the z axis, apex at z, narrowing downward to it. */
const coneFace = (hash: string, apexZ: number): FaceTopology =>
  ({
    hash,
    geometry: {
      surfaceType: 'cone',
      apex: { x: 0, y: 0, z: apexZ },
      axis: { x: 0, y: 0, z: 1 },
      halfAngle: Math.PI / 4,
      center: { x: 0, y: 0, z: apexZ + 4 }
    }
  }) as unknown as FaceTopology;

const plainFace = (hash: string): FaceTopology =>
  ({
    hash,
    geometry: { surfaceType: 'plane', center: { x: 0, y: 0, z: 0 } }
  }) as unknown as FaceTopology;

describe('#3165 review: where a countersink’s cone meets its bore', () => {
  it('reads a countersink a file splits into two patches along its length', () => {
    // A Ø6 bore from z 0 to 10 under a 90° countersink Ø12 at z 13, split
    // at Ø9: one cone surface (apex z 7) in two faces.
    const faces = [
      coneFace('mouth', 7),
      coneFace('throat', 7),
      plainFace('top'),
      plainFace('bore'),
      plainFace('bottom')
    ];
    const edges = [
      circle('rim', 6, 13, ['top', 'mouth']),
      circle('split', 4.5, 11.5, ['mouth', 'throat']),
      circle('neck', 3, 10, ['throat', 'bore']),
      circle('foot', 3, 0, ['bore', 'bottom'])
    ];
    const reading = readCountersink(edges[3]!, edges[0]!, edges, faces);
    expect(reading).toMatchObject({ ok: true, angleDeg: 90, holeDepth: 13 });
    // The join between its patches is no rim it opens from.
    expect(readCountersink(edges[3]!, edges[1]!, edges, faces)).toEqual({
      ok: false,
      reason: 'not-a-countersink'
    });
  });

  it('reads a countersink whole without another piece of its cone’s surface', () => {
    // A 90° countersink Ø12 at z 13 to a Ø6 blind bore at z 10 that ends
    // at z 9.5, and below it a boss on the same cone surface (apex z 7),
    // Ø4 at z 9 to Ø2 at z 8, joined to the countersink by no edge.
    const faces = [
      coneFace('sink', 7),
      coneFace('boss', 7),
      plainFace('top'),
      plainFace('bore'),
      plainFace('floor'),
      plainFace('under'),
      plainFace('tip')
    ];
    const edges = [
      circle('rim', 6, 13, ['top', 'sink']),
      circle('neck', 3, 10, ['sink', 'bore']),
      circle('end', 3, 9.5, ['bore', 'floor']),
      circle('bossFoot', 2, 9, ['under', 'boss']),
      circle('bossTip', 1, 8, ['boss', 'tip'])
    ];
    expect(readCountersink(edges[2]!, edges[0]!, edges, faces)).toMatchObject({
      ok: true,
      angleDeg: 90
    });
  });

  it('refuses an exterior chamfer that ends level with a counterbore’s floor', () => {
    // A turned tube: Ø12 counterbore from z 20 to its floor at z 15, a Ø6
    // bore on to z 0; outside, Ø40 down to z 18 and a 45° chamfer in to
    // Ø34 at z 15, then Ø34 down. The chamfer ends level with the floor
    // but on the Ø34 wall, not on it.
    const faces = [
      coneFace('chamfer', -2),
      plainFace('outer40'),
      plainFace('outer34'),
      plainFace('top'),
      plainFace('counterbore'),
      plainFace('floor'),
      plainFace('bore'),
      plainFace('bottom')
    ];
    const edges = {
      rim40: circle('rim40', 20, 20, ['top', 'outer40']),
      chamferTop: circle('chamferTop', 20, 18, ['outer40', 'chamfer']),
      chamferFoot: circle('chamferFoot', 17, 15, ['chamfer', 'outer34']),
      foot34: circle('foot34', 17, 0, ['outer34', 'bottom']),
      cbTop: circle('cbTop', 6, 20, ['top', 'counterbore']),
      cbFloor: circle('cbFloor', 6, 15, ['counterbore', 'floor']),
      boreTop: circle('boreTop', 3, 15, ['floor', 'bore']),
      boreFoot: circle('boreFoot', 3, 0, ['bore', 'bottom'])
    };
    // On main: "Ø6 THRU, CSK Ø40 × 90°".
    expect(
      readCountersink(
        edges.boreFoot,
        edges.chamferTop,
        Object.values(edges),
        faces
      )
    ).toEqual({ ok: false, reason: 'not-a-countersink' });
  });
});
