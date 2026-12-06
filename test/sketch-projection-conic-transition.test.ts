import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  transformBody
} from '@openzcad/document-core';
import {
  conicKindChange,
  followingConic,
  frameForPlaneRef
} from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type EntityId,
  type ProjectDocument,
  type SketchObjectData,
  type SketchPlaneRef
} from '@openzcad/shared';
import {
  projectionFromPick,
  projectionWriteBackCommand
} from '../apps/web/src/lib/sketch/projection';

/**
 * #2249: a linked projection of a circular rim follows its source whether
 * the rim is seen square-on (a circle or arc) or at a slant (an ellipse or
 * elliptical arc), as the same sketch object, so the solid built from it
 * keeps building. Driven on the exact kernel the way the workspace does:
 * the Transform is edited, the build re-projects, and the app writes the
 * moved projection back (`projectionWriteBackCommand`).
 */

const DEG = Math.PI / 180;
const R = 13;
const H = 16;

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => {
  adapter.dispose();
});

/** The face whose every edge lies in the tilted cap plane, `H` out. */
function upperCap(derived: DerivedState, bodyId: BodyId, tilt: number) {
  const normal = [0, -Math.sin(tilt * DEG), Math.cos(tilt * DEG)] as const;
  const topology = derived.bodyRepresentations[bodyId]!.topology!;
  const cap = topology.faces.find((face) => {
    const edges = topology.edges.filter(
      (edge) =>
        edge.displayRole !== 'seam' &&
        (edge.adjacentFaceHashes ?? []).includes(face.hash)
    );
    return (
      edges.length > 0 &&
      edges.every((edge) => {
        for (let i = 0; i < edge.points.length; i += 3) {
          const along =
            normal[0] * edge.points[i]! +
            normal[1] * edge.points[i + 1]! +
            normal[2] * edge.points[i + 2]!;
          if (Math.abs(along - H) > 1e-6) return false;
        }
        return true;
      })
    );
  });
  if (!cap) throw new Error('Expected the tilted upper cap.');
  return cap;
}

/**
 * An R13 × 16 mm cylinder, or an R13 sector from −35° to 55° extruded
 * 16 mm, tilted `tilt` about world X through the origin, with its upper cap
 * projected linked into a fixed XY sketch at `z` and extruded 8 mm as a new
 * body. `related` adds a relation to the curved object (a fixed radius on
 * the cylinder's rim).
 */
async function linkedCap(
  kind: 'cylinder' | 'sector',
  tilt: number,
  z: number,
  related = false
) {
  let document: ProjectDocument = createProjectDocument(
    'Conic transition',
    toUserId('user_conic_transition')
  );
  let stockId: BodyId;
  if (kind === 'cylinder') {
    document = addPrimitiveFeature(document, {
      name: 'Post',
      primitiveKind: 'cylinder',
      dimensions: { radius: R, height: H }
    });
    stockId = document.bodyOrder.at(-1)!;
  } else {
    const a = -35 * DEG;
    const b = 55 * DEG;
    const sector = addSketchFeature(document, {
      name: 'Sector',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'line',
          x1: 0,
          y1: 0,
          x2: R * Math.cos(a),
          y2: R * Math.sin(a)
        },
        {
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: R,
          startAngleDeg: -35,
          endAngleDeg: 55
        },
        {
          objectKind: 'line',
          x1: R * Math.cos(b),
          y1: R * Math.sin(b),
          x2: 0,
          y2: 0
        }
      ]
    });
    const stock = extrudeSketch(sector.document, {
      name: 'Stock',
      sketchId: sector.sketchId,
      distance: H,
      profiles: [
        {
          all: true,
          sourceEntityIds: [
            ...findSketch(sector.document, sector.sketchId)!.objectIds
          ]
        }
      ]
    });
    document = stock.document;
    stockId = stock.bodyId;
  }
  document = transformBody(document, {
    name: 'Tilt',
    targetBodyId: stockId,
    translation: { x: 0, y: 0, z: 0 },
    rotationDeg: { x: tilt, y: 0, z: 0 }
  }).document;
  const derived = await adapter.syncDocument(document);
  const cap = upperCap(derived, stockId, tilt);
  const planeRef: SketchPlaneRef = {
    type: 'canonical',
    plane: 'XY',
    offset: z
  };
  const pick = projectionFromPick({
    document: { ...document, derived },
    sketch: null,
    selection: {
      bodyId: stockId,
      kind: 'face',
      topologyId: cap.topologyId,
      hash: cap.hash
    },
    basis: frameForPlaneRef(planeRef, Number),
    mode: 'linked',
    construction: false
  });
  const linked = addSketchFeature(document, {
    name: 'Linked cap',
    planeRef,
    objects: pick.objects
  });
  const objectIds = [
    ...findSketch(linked.document, linked.sketchId)!.objectIds
  ] as EntityId[];
  const curveId = objectIds.find((id) => {
    const node = linked.document.nodes[id];
    return node?.kind === 'sketch-object' && node.data.objectKind !== 'line';
  })!;
  const manager = new CommandManager(linked.document);
  if (related) {
    manager.execute(
      commandFactories.addSketchConstraint({
        sketchId: linked.sketchId,
        constraint: { constraintKind: 'radius', objectId: curveId, value: R }
      })
    );
  }
  manager.execute(
    commandFactories.extrudeSketch({
      name: 'Pad',
      sketchId: linked.sketchId,
      distance: 8,
      profiles: [{ all: true, sourceEntityIds: objectIds }]
    })
  );
  const padId = manager.document.bodyOrder.at(-1)!;
  const built = await adapter.syncDocument(manager.document);
  expect(built.warnings).toEqual([]);
  return {
    manager,
    stockId,
    padId,
    curveId,
    lineIds: objectIds.filter((id) => id !== curveId),
    tiltId: listFeaturesInOrder(manager.document).find(
      (feature) => feature.name === 'Tilt'
    )!.featureId
  };
}

type Fixture = Awaited<ReturnType<typeof linkedCap>>;

/**
 * Edits the Transform to `tilt`, rebuilds, writes moved projections back as
 * the app does, and rebuilds once more. Returns the build after write-back.
 */
async function retilt(f: Fixture, tilt: number) {
  f.manager.execute(
    commandFactories.updateFeature(
      {
        featureId: f.tiltId,
        data: {
          featureKind: 'transform',
          targetBodyId: f.stockId,
          transform: {
            translation: { x: 0, y: 0, z: 0 },
            rotationDeg: { x: tilt, y: 0, z: 0 }
          }
        }
      },
      'Edit Tilt'
    )
  );
  const built = await adapter.syncDocument(f.manager.document);
  const writeBack = projectionWriteBackCommand(f.manager.document, built);
  if (writeBack) f.manager.execute(writeBack);
  const settled = await adapter.syncDocument(f.manager.document);
  return { built, settled };
}

function curve(f: Fixture): SketchObjectData {
  const node = f.manager.document.nodes[f.curveId];
  if (node?.kind !== 'sketch-object') throw new Error('Curve object lost.');
  return node.data;
}

function padVolume(derived: DerivedState, f: Fixture): number {
  const body = requireExactBody(derived.bodyRepresentations[f.padId]);
  if (!body) throw new Error('The pad built no exact body.');
  return body.volume;
}

/**
 * The pad's exact volume against its closed form. Remus integrates the
 * mass properties of an elliptic face to about 1e-5 relative (2123.697 for
 * the 13 × 6.5 × 8 mm prism, π·13·6.5·8 = 2123.717), so volumes are
 * compared to 1e-4 relative; the profile itself is compared to 1e-9 mm.
 */
function expectPadVolume(derived: DerivedState, f: Fixture, expected: number) {
  const volume = padVolume(derived, f);
  expect(Math.abs(volume - expected) / expected).toBeLessThan(1e-4);
}

/** The rim's centre in the sketch, and its minor semi-axis, at `tilt`. */
function rim(tilt: number) {
  return {
    centerY: -H * Math.sin(tilt * DEG),
    minor: R * Math.abs(Math.cos(tilt * DEG))
  };
}

function expectEllipse(
  data: SketchObjectData,
  tilt: number,
  trimmed: boolean
): void {
  if (data.objectKind !== 'ellipse')
    throw new Error(`Expected an ellipse, got ${data.objectKind}.`);
  const { centerY, minor } = rim(tilt);
  expect(data.centerX as number).toBeCloseTo(0, 9);
  expect(data.centerY as number).toBeCloseTo(centerY, 9);
  const radii = [data.radiusX as number, data.radiusY as number].sort(
    (a, b) => b - a
  );
  expect(radii[0]).toBeCloseTo(R, 9);
  expect(radii[1]).toBeCloseTo(minor, 9);
  expect(data.startParamDeg !== undefined).toBe(trimmed);
  expect(data.projection?.mode).toBe('linked');
}

describe('#2249 a linked conic that turns face-on or away from it', () => {
  it('follows a closed rim 30° → 60° → 0° → 45° and keeps the edge-on refusal', async () => {
    const f = await linkedCap('cylinder', 30, 26);
    expectEllipse(curve(f), 30, false);

    const at60 = await retilt(f, 60);
    expect(at60.built.sketchProjections?.[f.curveId]?.status).toBe('moved');
    expectEllipse(curve(f), 60, false);
    expectPadVolume(at60.settled, f, Math.PI * R * 6.5 * 8);

    // Face-on: the same rim projects round, and the object stays an
    // ellipse with equal radii, the circle at (0, 0) of radius 13.
    const at0 = await retilt(f, 0);
    expect(at0.built.warnings).toEqual([]);
    expect(at0.built.sketchProjections?.[f.curveId]?.status).toBe('moved');
    expectEllipse(curve(f), 0, false);
    expect(at0.settled.sketchProjections?.[f.curveId]?.status).toBe('current');
    expectPadVolume(at0.settled, f, Math.PI * R * R * 8);
    expect(f.manager.document.nodes[f.curveId]?.kind).toBe('sketch-object');

    const at45 = await retilt(f, 45);
    expect(at45.built.warnings).toEqual([]);
    expectEllipse(curve(f), 45, false);
    expectPadVolume(at45.settled, f, Math.PI * R * R * Math.cos(45 * DEG) * 8);

    // Truly edge-on, it is still refused, and the last valid ellipse kept.
    const kept = curve(f);
    const at90 = await retilt(f, 90);
    const state = at90.built.sketchProjections?.[f.curveId];
    expect(state?.status).toBe('broken');
    expect(state?.status === 'broken' && state.reason).toMatch(/edge-on/);
    expect(curve(f)).toEqual(kept);
  }, 300_000);

  it('follows a trimmed rim 30° → 0° → 30° with its range, ends and id', async () => {
    const f = await linkedCap('sector', 30, 30);
    expectEllipse(curve(f), 30, true);
    const area = (tilt: number) =>
      (90 / 360) * Math.PI * R * R * Math.cos(tilt * DEG);

    const at0 = await retilt(f, 0);
    expect(at0.built.warnings).toEqual([]);
    const flat = curve(f);
    expectEllipse(flat, 0, true);
    if (flat.objectKind !== 'ellipse') throw new Error('unreachable');
    // With equal radii the range is the arc's polar range from the
    // rotation: −35° to 55° from +x.
    const rotation = flat.rotationDeg as number;
    const sweep =
      ((((flat.endParamDeg as number) - (flat.startParamDeg as number)) % 360) +
        360) %
      360;
    expect(sweep).toBeCloseTo(90, 9);
    const startPolar = (flat.startParamDeg as number) + rotation;
    expect(Math.cos(startPolar * DEG)).toBeCloseTo(Math.cos(-35 * DEG), 9);
    expect(Math.sin(startPolar * DEG)).toBeCloseTo(Math.sin(-35 * DEG), 9);
    expectPadVolume(at0.settled, f, area(0) * 8);

    const at30 = await retilt(f, 30);
    expect(at30.built.warnings).toEqual([]);
    expectEllipse(curve(f), 30, true);
    expectPadVolume(at30.settled, f, area(30) * 8);
  }, 300_000);

  it('follows a face-on circle and arc onto the ellipse they turn into, and back', async () => {
    const post = await linkedCap('cylinder', 0, 34);
    expect(curve(post).objectKind).toBe('circle');
    const tilted = await retilt(post, 60);
    expect(tilted.built.warnings).toEqual([]);
    // The same object, now the ellipse at (0, −13.856406) with 13 × 6.5.
    expectEllipse(curve(post), 60, false);
    expect(tilted.settled.sketchProjections?.[post.curveId]?.status).toBe(
      'current'
    );
    expectPadVolume(tilted.settled, post, Math.PI * R * 6.5 * 8);
    const back = await retilt(post, 0);
    expect(back.built.warnings).toEqual([]);
    expectEllipse(curve(post), 0, false);

    const sector = await linkedCap('sector', 0, 30);
    expect(curve(sector).objectKind).toBe('arc');
    const turned = await retilt(sector, 30);
    expect(turned.built.warnings).toEqual([]);
    expectEllipse(curve(sector), 30, true);
    for (const id of sector.lineIds)
      expect(turned.built.sketchProjections?.[id]?.status).toBe('moved');
    expectPadVolume(
      turned.settled,
      sector,
      (90 / 360) * Math.PI * R * R * Math.cos(30 * DEG) * 8
    );
  }, 300_000);

  it('keeps a circle a relation names, and says why the link broke', async () => {
    const f = await linkedCap('cylinder', 0, 34, true);
    const kept = curve(f);
    const tilted = await retilt(f, 60);
    const state = tilted.built.sketchProjections?.[f.curveId];
    expect(state?.status).toBe('broken');
    expect(state?.status === 'broken' && state.reason).toMatch(
      /now projects to an ellipse, and sketch relations name this circle/
    );
    expect(curve(f)).toEqual(kept);
  }, 300_000);
});

describe('followingConic', () => {
  const ellipse = {
    objectKind: 'ellipse' as const,
    centerX: 0,
    centerY: 0,
    radiusX: 5,
    radiusY: 3,
    rotationDeg: 30
  };
  it('keeps an ellipse an ellipse at equal radii, with its rotation', () => {
    expect(
      followingConic(ellipse, {
        objectKind: 'circle',
        centerX: 1,
        centerY: 2,
        radius: 4
      })
    ).toEqual({ ...ellipse, centerX: 1, centerY: 2, radiusX: 4, radiusY: 4 });
    expect(
      followingConic(
        { ...ellipse, startParamDeg: -10, endParamDeg: 80 },
        {
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 4,
          startAngleDeg: -170,
          endAngleDeg: 170
        }
      )
    ).toEqual({
      ...ellipse,
      radiusX: 4,
      radiusY: 4,
      startParamDeg: 160,
      endParamDeg: 140
    });
  });
  it('never crosses closed and trimmed, or leaves the conics', () => {
    const circle = {
      objectKind: 'circle' as const,
      centerX: 0,
      centerY: 0,
      radius: 4
    };
    const arc = {
      objectKind: 'arc' as const,
      centerX: 0,
      centerY: 0,
      radius: 4,
      startAngleDeg: 0,
      endAngleDeg: 90
    };
    const trimmed = { ...ellipse, startParamDeg: 0, endParamDeg: 90 };
    expect(
      followingConic({ ...ellipse, startParamDeg: 0, endParamDeg: 90 }, circle)
    ).toBeNull();
    expect(followingConic(ellipse, arc)).toBeNull();
    expect(followingConic(circle, trimmed)).toBeNull();
    expect(followingConic(arc, ellipse)).toBeNull();
    expect(followingConic(circle, ellipse)).toBe(ellipse);
    expect(followingConic(arc, trimmed)).toBe(trimmed);
    expect(
      followingConic({ objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 }, circle)
    ).toBeNull();
    expect(conicKindChange(circle, ellipse)).toBe(true);
    expect(conicKindChange(arc, trimmed)).toBe(true);
    expect(conicKindChange(circle, trimmed)).toBe(false);
    expect(conicKindChange(ellipse, circle)).toBe(false);
  });
});
