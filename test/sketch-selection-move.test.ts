import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  composeCommands
} from '@openzcad/command-system';
import { createProjectDocument, findSketch } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type SketchSolveAnchor
} from '@openzcad/kernel-adapter/exact';
import {
  ownEntry,
  toUserId,
  type EntityId,
  type SketchConstraintData,
  type SketchObjectData
} from '@openzcad/shared';
import {
  SketchEditUnkeptError,
  sketchSelectionMoveCommands
} from '../apps/web/src/lib/sketch/editing';
import { translateSketchObject } from '../apps/web/src/lib/sketch/session';

/**
 * S05 multi-selection drag on the pinned kernel's solver: the selection
 * moves by one rigid offset through the single-entity edit path (one solve,
 * one transaction). Checked against closed-form geometry.
 */

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => {
  adapter.dispose();
});

const resolve = (value: unknown) =>
  typeof value === 'number' ? value : Number(value);

const point = (objectId: string, which: 'start' | 'end' | 'center') => ({
  objectId: objectId as EntityId,
  point: which
});

/** A 20 × 10 rectangle at the origin, a circle tangent inside its base, and a free tail line off one corner. */
function rectangleSketch() {
  const manager = new CommandManager(
    createProjectDocument('S05 drag', toUserId('user_s05_drag'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Drag',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        { objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
        { objectKind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
        { objectKind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
        { objectKind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
        { objectKind: 'circle', centerX: 10, centerY: 4, radius: 4 },
        { objectKind: 'line', x1: 30, y1: 20, x2: 20, y2: 10 }
      ]
    })
  );
  const sketchId = manager.document.sketchOrder[0]!;
  const ids = findSketch(manager.document, sketchId)!.objectIds.map(String);
  const [bottom, right, top, left, circle, tail] = ids as [
    string,
    string,
    string,
    string,
    string,
    string
  ];
  const constrain = (constraint: SketchConstraintData) =>
    manager.execute(
      commandFactories.addSketchConstraint({ sketchId, constraint })
    );
  constrain({
    constraintKind: 'coincident',
    a: point(bottom, 'end'),
    b: point(right, 'start')
  });
  constrain({
    constraintKind: 'coincident',
    a: point(right, 'end'),
    b: point(top, 'start')
  });
  constrain({
    constraintKind: 'coincident',
    a: point(top, 'end'),
    b: point(left, 'start')
  });
  constrain({
    constraintKind: 'coincident',
    a: point(left, 'end'),
    b: point(bottom, 'start')
  });
  constrain({ constraintKind: 'horizontal', objectId: bottom as EntityId });
  constrain({ constraintKind: 'horizontal', objectId: top as EntityId });
  constrain({ constraintKind: 'vertical', objectId: right as EntityId });
  constrain({ constraintKind: 'vertical', objectId: left as EntityId });
  constrain({
    constraintKind: 'distance',
    a: point(bottom, 'start'),
    b: point(bottom, 'end'),
    value: 20
  });
  constrain({
    constraintKind: 'distance',
    a: point(right, 'start'),
    b: point(right, 'end'),
    value: 10
  });
  constrain({
    constraintKind: 'tangent',
    a: bottom as EntityId,
    b: circle as EntityId
  });
  constrain({
    constraintKind: 'radius',
    objectId: circle as EntityId,
    value: 4
  });
  // The tail is not selected: it hangs off the top-right corner.
  constrain({
    constraintKind: 'coincident',
    a: point(tail, 'end'),
    b: point(right, 'end')
  });
  const data = (id: string): SketchObjectData => {
    const node = ownEntry(manager.document.nodes, id as EntityId);
    if (node?.kind !== 'sketch-object') throw new Error(`no object ${id}`);
    return node.data;
  };
  const numbers = (id: string) => data(id) as unknown as Record<string, number>;
  const solve = (
    document: typeof manager.document,
    id: typeof sketchId,
    anchor?: SketchSolveAnchor
  ) => adapter.solveSketch(document, id, anchor ? { anchor } : undefined);
  const moved = (selection: string[], dx: number, dy: number) =>
    selection.map((objectId) => ({
      objectId: objectId as EntityId,
      data: translateSketchObject(data(objectId), dx, dy, resolve)
    }));
  return {
    manager,
    sketchId,
    ids: { bottom, right, top, left, circle, tail },
    constrain,
    data,
    numbers,
    solve,
    moved
  };
}

const EPS = 1e-6;

/**
 * Every numeric field within the rigid move's tolerance of the requested
 * value: the model tolerance, or 64 ulps of the magnitude where coarser
 * (the documented approximation in `sketchSelectionMoveCommands`).
 */
function expectMovedWithin(
  actual: SketchObjectData,
  requested: SketchObjectData
) {
  expect(actual.objectKind).toBe(requested.objectKind);
  const got = actual as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(
    requested as unknown as Record<string, unknown>
  )) {
    if (typeof value !== 'number') {
      expect(got[key]).toEqual(value);
      continue;
    }
    const landed = Number(got[key]);
    const tolerance = Math.max(
      EPS,
      64 * Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(landed))
    );
    expect(Math.abs(landed - value), key).toBeLessThanOrEqual(tolerance);
  }
}

describe('S05 multi-selection drag on the pinned kernel', () => {
  it('a selected rectangle translated by (dx, dy) stays the same rectangle, one undo step', async () => {
    const fixture = rectangleSketch();
    const { bottom, right, top, left, circle, tail } = fixture.ids;
    const selection = [bottom, right, top, left, circle];
    const before = Object.fromEntries(
      [...selection, tail].map((id) => [id, { ...fixture.numbers(id) }])
    );
    const constraintList = findSketch(
      fixture.manager.document,
      fixture.sketchId
    )!.constraints;
    const constraintsBefore = JSON.stringify(constraintList);
    const constraintCount = constraintList?.length ?? 0;
    const [dx, dy] = [7.5, -3.25];
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved(selection, dx, dy),
      fixture.solve
    );
    expect(label).toBe('Move 5 entities');
    fixture.manager.execute(composeCommands(label, commands));

    // Every selected point moved by exactly (dx, dy): corners, sides and
    // the tangent circle keep their shape and their relations.
    for (const id of [bottom, right, top, left]) {
      const was = before[id]!;
      const now = fixture.numbers(id);
      expect(now.x1).toBeCloseTo(was.x1! + dx, 9);
      expect(now.y1).toBeCloseTo(was.y1! + dy, 9);
      expect(now.x2).toBeCloseTo(was.x2! + dx, 9);
      expect(now.y2).toBeCloseTo(was.y2! + dy, 9);
    }
    const ring = fixture.numbers(circle);
    expect(ring.centerX).toBeCloseTo(10 + dx, 9);
    expect(ring.centerY).toBeCloseTo(4 + dy, 9);
    expect(ring.radius).toBeCloseTo(4, 9);
    // Still a 20 × 10 rectangle, its base tangent to the circle.
    const base = fixture.numbers(bottom);
    const side = fixture.numbers(right);
    expect(Math.hypot(base.x2! - base.x1!, base.y2! - base.y1!)).toBeCloseTo(
      20,
      9
    );
    expect(Math.hypot(side.x2! - side.x1!, side.y2! - side.y1!)).toBeCloseTo(
      10,
      9
    );
    expect(Math.abs(ring.centerY! - base.y1!)).toBeCloseTo(ring.radius!, 9);

    // The unselected tail follows the corner it is held on.
    const tailNow = fixture.numbers(tail);
    expect(Math.abs(tailNow.x2! - (20 + dx))).toBeLessThan(EPS);
    expect(Math.abs(tailNow.y2! - (10 + dy))).toBeLessThan(EPS);

    // Driving dimensions are respected, never rewritten.
    expect(
      JSON.stringify(
        findSketch(fixture.manager.document, fixture.sketchId)!.constraints
      )
    ).toBe(constraintsBefore);

    // One undo restores the pre-drag state exactly.
    fixture.manager.undo();
    for (const id of [...selection, tail]) {
      expect(fixture.numbers(id)).toEqual(before[id]);
    }
    fixture.manager.undo();
    // The undo before it removes a constraint, not a second move step.
    expect(
      findSketch(fixture.manager.document, fixture.sketchId)!.constraints
        ?.length
    ).toBe(constraintCount - 1);
  });

  it('a selection containing a fixed point holds and is refused whole', async () => {
    const fixture = rectangleSketch();
    const { bottom, right, top, left } = fixture.ids;
    fixture.constrain({
      constraintKind: 'lock',
      point: point(bottom, 'start'),
      x: 0,
      y: 0
    });
    const document = fixture.manager.document;
    await expect(
      sketchSelectionMoveCommands(
        document,
        fixture.sketchId,
        fixture.moved([bottom, right, top, left], 5, 5),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
    await expect(
      sketchSelectionMoveCommands(
        document,
        fixture.sketchId,
        fixture.moved([bottom, right, top, left], 5, 5),
        fixture.solve
      )
    ).rejects.toThrow(/holds part of the selection/);
    // Nothing moved: the corner did not leave its lock and no side tore off.
    expect(fixture.manager.document).toBe(document);
    expect(fixture.numbers(bottom).x1).toBe(0);
    expect(fixture.numbers(right).x1).toBe(20);
  });

  it('a selection held by a dimension to locked geometry outside it holds', async () => {
    const fixture = rectangleSketch();
    const { bottom, right, top, left, tail } = fixture.ids;
    // The tail's far end is locked and its length driven, so the corner it
    // hangs off cannot travel far from where it is.
    fixture.constrain({
      constraintKind: 'lock',
      point: point(tail, 'start'),
      x: 30,
      y: 20
    });
    fixture.constrain({
      constraintKind: 'distance',
      a: point(tail, 'start'),
      b: point(tail, 'end'),
      value: Math.hypot(10, 10)
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([bottom, right, top, left], -6, 4),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('an unconstrained selection moves exactly, without a solve', async () => {
    const fixture = rectangleSketch();
    const manager = new CommandManager(
      createProjectDocument('S05 free', toUserId('user_s05_free'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Free',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          { objectKind: 'point', x: 1, y: 2 },
          {
            objectKind: 'spline',
            method: 'fit',
            points: [
              { x: 0, y: 0 },
              { x: 3, y: 4 },
              { x: 6, y: 0 }
            ],
            closed: false
          }
        ]
      })
    );
    const sketchId = manager.document.sketchOrder[0]!;
    const ids = findSketch(manager.document, sketchId)!.objectIds;
    let solves = 0;
    const updates = ids.map((objectId) => {
      const node = ownEntry(manager.document.nodes, objectId);
      if (node?.kind !== 'sketch-object') throw new Error('missing');
      return {
        objectId,
        data: translateSketchObject(node.data, 2, -1, resolve)
      };
    });
    const { commands } = await sketchSelectionMoveCommands(
      manager.document,
      sketchId,
      updates,
      async (...args) => {
        solves += 1;
        return fixture.solve(...args);
      }
    );
    manager.execute(composeCommands('Move 2 entities', commands));
    expect(solves).toBe(0);
    const [lone, spline] = ids.map((id) => {
      const node = ownEntry(manager.document.nodes, id);
      if (node?.kind !== 'sketch-object') throw new Error('missing');
      return node.data;
    });
    expect(lone).toMatchObject({ x: 3, y: 1 });
    expect(spline).toMatchObject({
      points: [
        { x: 2, y: -1 },
        { x: 5, y: 3 },
        { x: 8, y: -1 }
      ]
    });
  });

  /** A sketch of loose objects, for the review's regression cases. */
  function looseSketch(objects: SketchObjectData[]) {
    const manager = new CommandManager(
      createProjectDocument('S05 loose', toUserId('user_s05_loose'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Loose',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects
      })
    );
    const sketchId = manager.document.sketchOrder[0]!;
    const ids = findSketch(manager.document, sketchId)!.objectIds.map(String);
    const constrain = (constraint: SketchConstraintData) =>
      manager.execute(
        commandFactories.addSketchConstraint({ sketchId, constraint })
      );
    const data = (id: string): SketchObjectData => {
      const node = ownEntry(manager.document.nodes, id as EntityId);
      if (node?.kind !== 'sketch-object') throw new Error(`no object ${id}`);
      return node.data;
    };
    const moved = (selection: string[], dx: number, dy: number) =>
      selection.map((objectId) => ({
        objectId: objectId as EntityId,
        data: translateSketchObject(data(objectId), dx, dy, resolve)
      }));
    const solve = (
      document: typeof manager.document,
      id: typeof sketchId,
      anchor?: SketchSolveAnchor
    ) => adapter.solveSketch(document, id, anchor ? { anchor } : undefined);
    return { manager, sketchId, ids, constrain, data, moved, solve };
  }

  it('refuses a member that would slide along an axis the drag left alone', async () => {
    // A point 5 from a locked origin and an unrelated line, dragged by
    // (-3, 0): the point can only stay 5 away by also changing its Y, which
    // would break the selection's one offset. The move is refused whole.
    const fixture = looseSketch([
      { objectKind: 'point', x: 0, y: 0 },
      { objectKind: 'point', x: 3, y: 4 },
      { objectKind: 'line', x1: 10, y1: 0, x2: 14, y2: 0 }
    ]);
    const [origin, pointId, lineId] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(origin, 'center'),
      x: 0,
      y: 0
    });
    fixture.constrain({
      constraintKind: 'distance',
      a: point(origin, 'center'),
      b: point(pointId, 'center'),
      value: 5
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([pointId, lineId], -3, 0),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('a selected spline carries an unselected point held on its start', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'spline',
        method: 'fit',
        points: [
          { x: 0, y: 0 },
          { x: 3, y: 4 },
          { x: 6, y: 0 }
        ],
        closed: false
      },
      { objectKind: 'line', x1: 10, y1: 0, x2: 14, y2: 0 },
      { objectKind: 'point', x: 0, y: 0 }
    ]);
    const [splineId, lineId, follower] = fixture.ids as [
      string,
      string,
      string
    ];
    fixture.constrain({
      constraintKind: 'coincident',
      a: point(splineId, 'start'),
      b: point(follower, 'center')
    });
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([splineId, lineId], 2, 1),
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const spline = fixture.data(splineId);
    if (spline.objectKind !== 'spline') throw new Error('not a spline');
    expect(spline.points.map(({ x, y }) => [resolve(x), resolve(y)])).toEqual([
      [2, 1],
      [5, 5],
      [8, 1]
    ]);
    expect(fixture.data(lineId)).toMatchObject({
      x1: 12,
      y1: 1,
      x2: 16,
      y2: 1
    });
    const moved = fixture.data(follower) as unknown as Record<string, number>;
    expect(Math.abs(moved.x! - 2)).toBeLessThan(EPS);
    expect(Math.abs(moved.y! - 1)).toBeLessThan(EPS);
  });

  it('solver roundoff on a field the drag left alone does not refuse the move', async () => {
    // Far from the origin an arc's angles come back from its solved points
    // with roundoff; an unrelated lock makes the edit solve at all.
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 999_999,
        centerY: 1_000_000,
        radius: 1,
        startAngleDeg: 30,
        endAngleDeg: 120
      },
      {
        objectKind: 'line',
        x1: 999_990,
        y1: 999_990,
        x2: 999_992,
        y2: 999_990
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 5, y2: 0 }
    ]);
    const [arcId, lineId, lockedId] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(lockedId, 'start'),
      x: 0,
      y: 0
    });
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([arcId, lineId], 1, 0),
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const arc = fixture.data(arcId) as unknown as Record<string, number>;
    expect(arc.centerX).toBeCloseTo(1_000_000, 6);
    expect(arc.centerY).toBeCloseTo(1_000_000, 6);
    expect(arc.radius).toBeCloseTo(1, 6);
    expect(arc.startAngleDeg).toBeCloseTo(30, 5);
    expect(arc.endAngleDeg).toBeCloseTo(120, 5);
  });

  it('a huge arc may not swing its end off by a visible distance', async () => {
    // A radius-1,000,000 arc with its start locked, dragged with a free line
    // by (0, 0.01): keeping the start where the lock holds it turns the
    // start angle by under a micro-degree, yet the end point misses its
    // requested place by 0.01. The move is refused whole.
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 1_000_000,
        startAngleDeg: 0,
        endAngleDeg: 10
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 }
    ]);
    const [arcId, lineId] = fixture.ids as [string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(arcId, 'start'),
      x: 1_000_000,
      y: 0
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([arcId, lineId], 0, 0.01),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('a lock missed by ten times the model tolerance is caught, though the angle that would miss it is under a nano-degree', async () => {
    // As above with (0, 0.00001): the solve corrects the start angle by
    // about 5.7e-10 degrees, under the solve-to-command cutoff, yet the
    // start would sit 1e-5 off its lock. The solve itself is checked.
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 1_000_000,
        startAngleDeg: 0,
        endAngleDeg: 10
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 }
    ]);
    const [arcId, lineId] = fixture.ids as [string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(arcId, 'start'),
      x: 1_000_000,
      y: 0
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([arcId, lineId], 0, 0.00001),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('read-back roundoff ten billion units out does not refuse a free move', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 9_999_999_999,
        centerY: 10_000_000_000,
        radius: 1_000,
        startAngleDeg: 30.693,
        endAngleDeg: 149.307
      },
      {
        objectKind: 'line',
        x1: 9_999_999_000,
        y1: 10_000_000_000,
        x2: 9_999_999_010,
        y2: 10_000_000_000
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 5, y2: 0 }
    ]);
    const [arcId, lineId, lockedId] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(lockedId, 'start'),
      x: 0,
      y: 0
    });
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([arcId, lineId], 1, 0),
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const arc = fixture.data(arcId) as unknown as Record<string, number>;
    expect(arc.centerX).toBe(10_000_000_000);
    expect(arc.centerY).toBe(10_000_000_000);
  });

  it('a short arc with a locked end holds rather than flipping into a near-full circle', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 1,
        startAngleDeg: 0,
        endAngleDeg: 0.00001
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 }
    ]);
    const [arcId, lineId] = fixture.ids as [string, string];
    const end = (0.00001 * Math.PI) / 180;
    fixture.constrain({
      constraintKind: 'lock',
      point: point(arcId, 'end'),
      x: Math.cos(end),
      y: Math.sin(end)
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([arcId, lineId], 0, 4e-7),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('a locked arc start ten billion units out holds against a move beyond float resolution', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 10_000_000_000,
        centerY: 0,
        radius: 1_000_000,
        startAngleDeg: 0,
        endAngleDeg: 90
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 }
    ]);
    // At this magnitude a double resolves about 1e-4 (64 ulps), so the
    // rigid check is held to that there: a documented approximation. A
    // 0.001 miss is well beyond it and is refused.
    const [arcId, lineId] = fixture.ids as [string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(arcId, 'start'),
      x: 10_001_000_000,
      y: 0
    });
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        fixture.moved([arcId, lineId], 0, 0.001),
        fixture.solve
      )
    ).rejects.toBeInstanceOf(SketchEditUnkeptError);
  });

  it('a free radius-1e10 arc with an end near the origin moves exactly', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 9998282243.534307,
        centerY: 185343353.34728286,
        radius: 10_000_000_000,
        startAngleDeg: 101.062,
        endAngleDeg: 181.062
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 },
      { objectKind: 'line', x1: 0, y1: 50, x2: 5, y2: 50 }
    ]);
    const [arcId, lineId, lockedId] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(lockedId, 'start'),
      x: 0,
      y: 50
    });
    const updates = fixture.moved([arcId, lineId], 1, 0);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    // Through the free fallback, members take the solve's values: within
    // the rigid tolerance of the move (64 ulps at this magnitude).
    expectMovedWithin(fixture.data(arcId), updates[0]!.data);
    expectMovedWithin(fixture.data(lineId), updates[1]!.data);
  });

  it('an elliptical arc in the selection is written as moved, never turned', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'ellipse',
        centerX: 0,
        centerY: 1000,
        radiusX: 1,
        radiusY: 1000,
        rotationDeg: 0,
        startParamDeg: 0,
        endParamDeg: 180
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 },
      { objectKind: 'point', x: 0, y: 0 }
    ]);
    const [ellipseId, lineId, pin] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(pin, 'center'),
      x: 0,
      y: 0
    });
    fixture.constrain({
      constraintKind: 'point-on-object',
      point: point(pin, 'center'),
      objectId: ellipseId as EntityId
    });
    // The held solve may not turn or reshape a member: whatever the solve
    // does around it, the ellipse lands exactly as moved. (Whether the
    // pinned point then counts as on the carrier is the kernel's own
    // point-on-ellipse tolerance, the same for a single-entity drag.)
    const updates = fixture.moved([ellipseId, lineId], 0.00001, 0);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    expect(fixture.data(ellipseId)).toEqual(updates[0]!.data);
    expect(fixture.data(lineId)).toEqual(updates[1]!.data);
  });

  it('a line Horizontal left within the write-back cutoff still moves as a group', async () => {
    // Horizontal solved, but the 5e-10 correction is under the write-back
    // cutoff, so the stored end stays as drawn. Holding the line exactly
    // cannot absorb that; the move falls back to the free solve.
    const fixture = looseSketch([
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 + 5e-10 },
      { objectKind: 'point', x: 0, y: 0 }
    ]);
    const [lineId, pointId] = fixture.ids as [string, string];
    fixture.constrain({
      constraintKind: 'horizontal',
      objectId: lineId as EntityId
    });
    const updates = fixture.moved([lineId, pointId], 2, -1);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    // The fallback writes the solve's 5e-10 correction: the line is now
    // exactly horizontal, and every coordinate is where the move put it
    // within the rigid tolerance.
    const line = fixture.data(lineId) as unknown as Record<string, number>;
    expect(line.y2).toBe(line.y1);
    expectMovedWithin(fixture.data(lineId), updates[0]!.data);
    expect(fixture.data(pointId)).toEqual(updates[1]!.data);
  });

  it('roundoff that rolls back the held solve falls back and moves exactly', async () => {
    // A radius-1e6 arc moved by 1e6: its held end points round apart, so
    // the held solve rolls back; the free solve keeps every point.
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 1_000_000,
        startAngleDeg: 20,
        endAngleDeg: 90
      },
      { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 },
      { objectKind: 'line', x1: 0, y1: -50, x2: 5, y2: -50 }
    ]);
    const [arcId, lineId, lockedId] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(lockedId, 'start'),
      x: 0,
      y: -50
    });
    const updates = fixture.moved([arcId, lineId], 1_000_000, 0);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    expectMovedWithin(fixture.data(arcId), updates[0]!.data);
  });

  for (const long of ['x', 'y'] as const) {
    it(`an ellipse the solve turns along its long ${long} axis is refused`, async () => {
      // Semiaxes 1e9 and 1e4 with a locked point on the carrier: the solve
      // satisfies it by turning the ellipse under a nano-degree, which
      // moves the long axis tip by about 0.01. Both axis tips are checked.
      const [radiusX, radiusY] = long === 'x' ? [1e9, 1e4] : [1e4, 1e9];
      const [pinX, pinY] = long === 'x' ? [8e8, 6000] : [6000, 8e8];
      const fixture = looseSketch([
        {
          objectKind: 'ellipse',
          centerX: 0,
          centerY: 0,
          radiusX,
          radiusY,
          rotationDeg: 0,
          startParamDeg: 0,
          endParamDeg: 180
        },
        { objectKind: 'line', x1: 10, y1: 10, x2: 20, y2: 10 },
        { objectKind: 'point', x: pinX, y: pinY }
      ]);
      const [ellipseId, lineId, pin] = fixture.ids as [string, string, string];
      fixture.constrain({
        constraintKind: 'lock',
        point: point(pin, 'center'),
        x: pinX,
        y: pinY
      });
      fixture.constrain({
        constraintKind: 'point-on-object',
        point: point(pin, 'center'),
        objectId: ellipseId as EntityId
      });
      const [dx, dy] = long === 'x' ? [0, 0.01] : [0.01, 0];
      await expect(
        sketchSelectionMoveCommands(
          fixture.manager.document,
          fixture.sketchId,
          fixture.moved([ellipseId, lineId], dx, dy),
          fixture.solve
        )
      ).rejects.toBeInstanceOf(SketchEditUnkeptError);
    });
  }

  it('the free fallback keeps the correction a relation outside the selection needed', async () => {
    // A unit line with a point locked 10,000 out on its extension. Dragged
    // up by 0.001 with an unrelated point, the free solve keeps the point on
    // the line by tilting it 1e-7, within the rigid tolerance. That tilt is
    // written, so the locked point stays on the saved line.
    const fixture = looseSketch([
      { objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
      { objectKind: 'point', x: 5, y: 5 },
      { objectKind: 'point', x: 10_000, y: 0 }
    ]);
    const [lineId, freeId, pin] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(pin, 'center'),
      x: 10_000,
      y: 0
    });
    fixture.constrain({
      constraintKind: 'point-on-object',
      point: point(pin, 'center'),
      objectId: lineId as EntityId
    });
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([lineId, freeId], 0, 0.001),
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const line = fixture.data(lineId) as unknown as Record<string, number>;
    // The pin at (10000, 0) lies on the saved line through its two ends.
    const cross =
      (line.x2! - line.x1!) * (0 - line.y1!) -
      (line.y2! - line.y1!) * (10_000 - line.x1!);
    const length = Math.hypot(line.x2! - line.x1!, line.y2! - line.y1!);
    expect(Math.abs(cross / length)).toBeLessThan(1e-6);
    // Still the selection's move, within the rigid tolerance.
    expect(Math.abs(line.y1! - 0.001)).toBeLessThan(1e-6);
    expect(Math.abs(line.y2! - 0.001)).toBeLessThan(1e-6);
  });

  it('a near-full arc that reads back as a full turn moves', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 10,
        startAngleDeg: 0,
        endAngleDeg: 359.9999999999
      },
      { objectKind: 'line', x1: 30, y1: 30, x2: 40, y2: 30 },
      { objectKind: 'point', x: -50, y: -50 }
    ]);
    const [arcId, lineId, pin] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(pin, 'center'),
      x: -50,
      y: -50
    });
    const updates = fixture.moved([arcId, lineId], 0, 1_000_000);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    expect(fixture.data(arcId)).toEqual(updates[0]!.data);
  });

  it('the free fallback keeps a member correction under the write-back cutoff', async () => {
    // As above, dragged by only 5e-6: the free solve lowers the line's far
    // end by about 5e-10, under the 1e-9 write-back cutoff. A member's
    // correction is written whatever its size, so the pin stays on the line.
    const fixture = looseSketch([
      { objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
      { objectKind: 'point', x: 5, y: 5 },
      { objectKind: 'point', x: 10_000, y: 0 }
    ]);
    const [lineId, freeId, pin] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(pin, 'center'),
      x: 10_000,
      y: 0
    });
    fixture.constrain({
      constraintKind: 'point-on-object',
      point: point(pin, 'center'),
      objectId: lineId as EntityId
    });
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([lineId, freeId], 0, 5e-6),
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const line = fixture.data(lineId) as unknown as Record<string, number>;
    const cross =
      (line.x2! - line.x1!) * (0 - line.y1!) -
      (line.y2! - line.y1!) * (10_000 - line.x1!);
    const length = Math.hypot(line.x2! - line.x1!, line.y2! - line.y1!);
    expect(Math.abs(cross / length)).toBeLessThan(1e-7);
  });

  it('a degenerate arc a few femto-degrees long moves', async () => {
    const fixture = looseSketch([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 10,
        startAngleDeg: 0,
        endAngleDeg: 2.5e-14
      },
      { objectKind: 'point', x: 5, y: 5 },
      { objectKind: 'point', x: -50, y: -50 }
    ]);
    const [arcId, freeId, pin] = fixture.ids as [string, string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(pin, 'center'),
      x: -50,
      y: -50
    });
    const updates = fixture.moved([arcId, freeId], 0, 32);
    const { label, commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      updates,
      fixture.solve
    );
    fixture.manager.execute(composeCommands(label, commands));
    const arc = fixture.data(arcId) as unknown as Record<string, number>;
    expect(arc.centerY).toBeCloseTo(32, 9);
  });

  it('a move that changes nothing records no command', async () => {
    const fixture = rectangleSketch();
    const { bottom, right, top, left } = fixture.ids;
    const { commands } = await sketchSelectionMoveCommands(
      fixture.manager.document,
      fixture.sketchId,
      fixture.moved([bottom, right, top, left], 0, 0),
      fixture.solve
    );
    expect(commands).toEqual([]);
  });

  it('a relation anchored on a spline end still lets that end move', async () => {
    // Relation apply holds its first pick by point. A spline start held
    // that way stays free, so Coincident onto a line whose far end is
    // locked moves the spline start rather than collapsing the line.
    const fixture = looseSketch([
      {
        objectKind: 'spline',
        method: 'fit',
        points: [
          { x: 10, y: 0 },
          { x: 13, y: 4 },
          { x: 16, y: 0 }
        ],
        closed: false
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    ]);
    const [splineId, lineId] = fixture.ids as [string, string];
    fixture.constrain({
      constraintKind: 'lock',
      point: point(lineId, 'end'),
      x: 10,
      y: 0
    });
    fixture.constrain({
      constraintKind: 'coincident',
      a: point(splineId, 'start'),
      b: point(lineId, 'start')
    });
    const outcome = await fixture.solve(
      fixture.manager.document,
      fixture.sketchId,
      { points: [point(splineId, 'start')] }
    );
    expect(outcome.converged).toBe(true);
    expect(outcome.rolledBack).toBe(false);
    const line = outcome.objects.find(
      (o) => o.objectId === lineId
    ) as unknown as Record<string, number>;
    expect(
      Math.hypot(line.x2! - line.x1!, line.y2! - line.y1!)
    ).toBeGreaterThan(1);
  });

  it('refuses geometry that is no longer in the sketch', async () => {
    const fixture = rectangleSketch();
    await expect(
      sketchSelectionMoveCommands(
        fixture.manager.document,
        fixture.sketchId,
        [
          {
            objectId: 'ent_missing' as EntityId,
            data: { objectKind: 'point', x: 0, y: 0 }
          }
        ],
        fixture.solve
      )
    ).rejects.toThrow(/no longer available/);
  });
});
