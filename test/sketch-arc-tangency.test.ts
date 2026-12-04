import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  assertDocumentContentCommandSchema,
  createProjectDocument,
  findSketch,
  normalizeDocument
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type EntityId,
  type ProjectDocument,
  type SketchConstraintData,
  type SketchObjectData
} from '@openzcad/shared';
import {
  buildConstraint,
  diameterDimension,
  refusePick
} from '../apps/web/src/lib/sketch/constraints';

/**
 * S07 arc tangency and the diameter dimension (schema v159), solved by the
 * pinned kernel and checked against closed form: a line held tangent to an
 * arc's circle, two curves touching from outside (centres rA + rB apart) and
 * from inside (|rA − rB|), the side chosen from the geometry as it is and
 * kept by the solve, the joined (endpoint) forms, and a diameter that holds
 * half its value as the radius.
 */

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);
afterAll(() => adapter.dispose());

const resolve = (value: number | string) =>
  typeof value === 'number' ? value : undefined;

function sketchWith(objects: SketchObjectData[]) {
  const manager = new CommandManager(
    createProjectDocument('Arc tangency', toUserId('user_arc_tangency'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Tangency',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects
    })
  );
  const sketchId = manager.document.sketchOrder[0]!;
  const ids = findSketch(manager.document, sketchId)!.objectIds;
  const constrain = (constraint: SketchConstraintData) =>
    manager.execute(
      commandFactories.addSketchConstraint({ sketchId, constraint })
    );
  const sketch = () => findSketch(manager.document, sketchId)!;
  return { manager, sketchId, ids, constrain, sketch };
}

const lockEntity = (
  objectId: EntityId,
  at: number[]
): SketchConstraintData => ({
  constraintKind: 'lock-entity',
  objectId,
  at
});

function round(outcome: SketchSolveOutcome, index: number) {
  const object = outcome.objects[index]!;
  if (object.kind !== 'circle' && object.kind !== 'arc') {
    throw new Error('expected a circle or arc');
  }
  return object;
}

function centreDistance(outcome: SketchSolveOutcome, i: number, j: number) {
  const a = round(outcome, i);
  const b = round(outcome, j);
  return Math.hypot(b.centerX - a.centerX, b.centerY - a.centerY);
}

const quarterArc = (
  centerX: number,
  centerY: number,
  radius: number,
  startAngleDeg = 0,
  endAngleDeg = 90
): SketchObjectData => ({
  objectKind: 'arc',
  centerX,
  centerY,
  radius,
  startAngleDeg,
  endAngleDeg
});

describe('S07 arc tangency on the pinned kernel', () => {
  it('holds a line tangent to an arc’s circle with no contact point, on the side it started', async () => {
    // A locked arc of radius 5 about the origin; a horizontal line above
    // it at y = 7. Tangent moves the line to y = 5 — not through to y = −5.
    const { manager, sketchId, ids, constrain, sketch } = sketchWith([
      quarterArc(0, 0, 5, 30, 150),
      { objectKind: 'line', x1: -10, y1: 7, x2: 10, y2: 7 }
    ]);
    const [arc, line] = ids as [EntityId, EntityId];
    constrain(lockEntity(arc, [0, 0, 5, 30, 150]));
    constrain({ constraintKind: 'horizontal', objectId: line });
    const built = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [
        { kind: 'object', objectId: line },
        { kind: 'object', objectId: arc }
      ],
      undefined,
      resolve
    );
    if ('error' in built) throw new Error(built.error);
    // Nothing joins them, so it is the point-free form: no `at`, no side.
    expect(built.data).toEqual({ constraintKind: 'tangent', a: line, b: arc });
    constrain(built.data);
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    expect(outcome.classification).not.toBe('redundant');
    const solved = outcome.objects[1]!;
    if (solved.kind !== 'line') throw new Error('expected a line');
    expect(solved.y1).toBeCloseTo(5, 9);
    expect(solved.y2).toBeCloseTo(5, 9);
    const held = round(outcome, 0);
    expect(held.centerX).toBeCloseTo(0, 9);
    expect(held.radius).toBeCloseTo(5, 9);
  });

  it('touches an arc and a circle from outside: centres rA + rB apart', async () => {
    // Circle r = 3 locked at the origin; an arc r = 2 (dimensioned) at
    // (7, 0), a gap of 2 from outside. Outside it stays: d = 5.
    const { manager, sketchId, ids, constrain, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 3 },
      quarterArc(7, 0, 2, 100, 260)
    ]);
    const [circle, arc] = ids as [EntityId, EntityId];
    constrain(lockEntity(circle, [0, 0, 3]));
    constrain({ constraintKind: 'radius', objectId: arc, value: 2 });
    const built = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [
        { kind: 'object', objectId: circle },
        { kind: 'object', objectId: arc }
      ],
      undefined,
      resolve
    );
    if ('error' in built) throw new Error(built.error);
    expect(built.data).toEqual({
      constraintKind: 'tangent',
      a: circle,
      b: arc,
      side: 'external'
    });
    constrain(built.data);
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    expect(outcome.classification).not.toBe('redundant');
    expect(centreDistance(outcome, 0, 1)).toBeCloseTo(5, 9);
    expect(round(outcome, 1).radius).toBeCloseTo(2, 9);
    // The relation took exactly one freedom: the arc may still slide round.
    expect(outcome.dof.dof).toBeGreaterThan(0);
  });

  it('touches two arcs from inside when that is nearer: centres |rA − rB| apart', async () => {
    // A locked arc r = 10 and a free arc r = 3 (dimensioned) whose centre is
    // 5 from it: inside is 2 away (|10 − 3| = 7), outside 8 (13). Inside
    // it is, and the small arc ends 7 from the big one's centre.
    const { manager, sketchId, ids, constrain, sketch } = sketchWith([
      quarterArc(0, 0, 10, -60, 60),
      quarterArc(5, 0, 3, -45, 45)
    ]);
    const [big, small] = ids as [EntityId, EntityId];
    constrain(lockEntity(big, [0, 0, 10, -60, 60]));
    constrain({ constraintKind: 'radius', objectId: small, value: 3 });
    const built = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [
        { kind: 'object', objectId: small },
        { kind: 'object', objectId: big }
      ],
      undefined,
      resolve
    );
    if ('error' in built) throw new Error(built.error);
    expect(built.data).toMatchObject({ side: 'internal' });
    expect('at' in built.data).toBe(false);
    constrain(built.data);
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    expect(outcome.classification).not.toBe('redundant');
    expect(centreDistance(outcome, 0, 1)).toBeCloseTo(7, 9);
    expect(round(outcome, 1).radius).toBeCloseTo(3, 9);
  });

  it('touches two circles from outside, sizes free, and moves no locked one', async () => {
    const { manager, sketchId, ids, constrain } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      { objectKind: 'circle', centerX: 0, centerY: 9, radius: 3 }
    ]);
    const [a, b] = ids as [EntityId, EntityId];
    constrain(lockEntity(a, [0, 0, 4]));
    constrain({
      constraintKind: 'tangent',
      a,
      b,
      side: 'external'
    });
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    const fixed = round(outcome, 0);
    const moved = round(outcome, 1);
    expect([fixed.centerX, fixed.centerY, fixed.radius]).toEqual([
      expect.closeTo(0, 9),
      expect.closeTo(0, 9),
      expect.closeTo(4, 9)
    ]);
    expect(centreDistance(outcome, 0, 1)).toBeCloseTo(4 + moved.radius, 9);
  });

  it('reports a solve that settles on the other side as unsatisfied', async () => {
    // Both circles locked touching from inside (d = 7 = 10 − 3). A relation
    // recorded as touching from outside meets every equation at the inside
    // contact, so only the side read-back can tell: it must not pass.
    const { manager, sketchId, ids, constrain } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 10 },
      { objectKind: 'circle', centerX: 7, centerY: 0, radius: 3 }
    ]);
    const [a, b] = ids as [EntityId, EntityId];
    constrain(lockEntity(a, [0, 0, 10]));
    constrain(lockEntity(b, [7, 0, 3]));
    constrain({ constraintKind: 'tangent', a, b, side: 'external' });
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(false);
    expect(outcome.classification).toBe('unsatisfied');
    const tangentId = findSketch(manager.document, sketchId)!.constraints!.at(
      -1
    )!.constraintId;
    const residual = outcome.constraintResiduals.find(
      (entry) => entry.constraintId === tangentId
    );
    expect(residual?.maxResidual).toBeGreaterThan(1);
    // The same pair recorded as inside is satisfied as it stands.
    const inside = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 10 },
      { objectKind: 'circle', centerX: 7, centerY: 0, radius: 3 }
    ]);
    const [c, d] = inside.ids as [EntityId, EntityId];
    inside.constrain(lockEntity(c, [0, 0, 10]));
    inside.constrain(lockEntity(d, [7, 0, 3]));
    inside.constrain({
      constraintKind: 'tangent',
      a: c,
      b: d,
      side: 'internal'
    });
    const ok = await adapter.solveSketch(
      inside.manager.document,
      inside.sketchId
    );
    expect(ok.converged).toBe(true);
  });

  it('states the joined (endpoint) forms at the shared arc end', async () => {
    // A line ending on an arc's start, and a second arc starting at the
    // first arc's end: each pick sequence names that arc end.
    const { manager, sketchId, ids, constrain, sketch } = sketchWith([
      quarterArc(0, 0, 5, 0, 90),
      { objectKind: 'line', x1: 5, y1: -6, x2: 5, y2: 0 },
      quarterArc(0, 8, 3, 300, 360)
    ]);
    const [arc, line, second] = ids as [EntityId, EntityId, EntityId];
    constrain(lockEntity(arc, [0, 0, 5, 0, 90]));
    constrain({
      constraintKind: 'coincident',
      a: { objectId: line, point: 'end' },
      b: { objectId: arc, point: 'start' }
    });
    constrain({
      constraintKind: 'coincident',
      a: { objectId: second, point: 'start' },
      b: { objectId: arc, point: 'end' }
    });
    const pick = (objectId: EntityId) => ({
      kind: 'object' as const,
      objectId
    });
    const lineTangent = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [pick(line), pick(arc)],
      undefined,
      resolve
    );
    if ('error' in lineTangent) throw new Error(lineTangent.error);
    expect(lineTangent.data).toEqual({
      constraintKind: 'tangent',
      a: line,
      b: arc,
      at: { objectId: arc, point: 'start' }
    });
    const arcTangent = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [pick(arc), pick(second)],
      undefined,
      resolve
    );
    if ('error' in arcTangent) throw new Error(arcTangent.error);
    // The second arc's centre (0, 8) lies 3 from the joint (0, 5) on the far
    // side from the first arc's: outside, d = 8 = 5 + 3.
    expect(arcTangent.data).toEqual({
      constraintKind: 'tangent',
      a: arc,
      b: second,
      at: { objectId: arc, point: 'end' },
      side: 'external'
    });
    constrain(lineTangent.data);
    constrain(arcTangent.data);
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    expect(outcome.classification).not.toBe('redundant');
    const solvedLine = outcome.objects[1]!;
    if (solvedLine.kind !== 'line') throw new Error('expected a line');
    // Tangent at (5, 0) to a circle about the origin: vertical there.
    expect(solvedLine.x1).toBeCloseTo(5, 9);
    expect(solvedLine.x2).toBeCloseTo(5, 9);
    expect(solvedLine.y2).toBeCloseTo(0, 9);
    const solvedSecond = round(outcome, 2);
    expect(centreDistance(outcome, 0, 2)).toBeCloseTo(
      5 + solvedSecond.radius,
      9
    );
  });

  it('refuses concentric curves, two lines and a repeated pair by name', () => {
    const { manager, ids, constrain, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      quarterArc(0, 0, 2),
      { objectKind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
      { objectKind: 'line', x1: 0, y1: 1, x2: 1, y2: 1 },
      {
        objectKind: 'ellipse',
        centerX: 9,
        centerY: 0,
        radiusX: 2,
        radiusY: 1,
        rotationDeg: 0
      } as SketchObjectData
    ]);
    const [circle, arc, l1, l2, ellipse] = ids as EntityId[];
    const pick = (objectId: EntityId) => ({
      kind: 'object' as const,
      objectId
    });
    const concentric = buildConstraint(
      manager.document,
      sketch(),
      'tangent',
      [pick(circle!), pick(arc!)],
      undefined,
      resolve
    );
    expect(concentric).toEqual({
      error:
        'Concentric curves cannot touch: move one off the other’s centre first.'
    });
    expect(
      refusePick(manager.document, sketch(), 'tangent', [pick(l1!)], pick(l2!))
    ).toBe('Tangent needs a circle or arc with a line.');
    expect(
      refusePick(manager.document, sketch(), 'tangent', [], pick(ellipse!))
    ).toBe('Tangent applies to lines, circles and arcs.');
    constrain({ constraintKind: 'tangent', a: l1!, b: circle! });
    expect(
      refusePick(
        manager.document,
        sketch(),
        'tangent',
        [pick(circle!)],
        pick(l1!)
      )
    ).toBe('Those two are already tangent.');
  });
});

describe('S07 diameter dimension on the pinned kernel', () => {
  it('holds half its value as the radius, as a number or an expression', async () => {
    const { manager, sketchId, ids, constrain, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      quarterArc(20, 0, 3)
    ]);
    const [circle, arc] = ids as [EntityId, EntityId];
    const pinned = diameterDimension(manager.document, sketch(), circle);
    expect(pinned).toEqual({
      data: {
        constraintKind: 'radius',
        objectId: circle,
        value: 8,
        diameter: true
      }
    });
    constrain({
      constraintKind: 'radius',
      objectId: circle,
      value: 12,
      diameter: true
    });
    constrain({
      constraintKind: 'radius',
      objectId: arc,
      value: '20 / 2',
      diameter: true
    });
    const outcome = await adapter.solveSketch(manager.document, sketchId);
    expect(outcome.converged).toBe(true);
    expect(round(outcome, 0).radius).toBeCloseTo(6, 9);
    expect(round(outcome, 1).radius).toBeCloseTo(5, 9);
  });

  it('refuses a diameter of zero or less by name', () => {
    const { constrain, ids } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 }
    ]);
    expect(() =>
      constrain({
        constraintKind: 'radius',
        objectId: ids[0]!,
        value: 0,
        diameter: true
      })
    ).toThrow('Diameter must be a positive number.');
  });

  it('refuses an expression that evaluates to zero or less at the solve', async () => {
    // Review: an arc's radius is a centre-to-start distance, which the
    // kernel would meet at |value| — a diameter of −2 must not draw r = 1.
    for (const diameter of [true, undefined]) {
      const { manager, sketchId, ids, constrain } = sketchWith([
        quarterArc(0, 0, 4)
      ]);
      constrain({
        constraintKind: 'radius',
        objectId: ids[0]!,
        value: '0 - 2',
        ...(diameter ? { diameter } : {})
      });
      await expect(
        adapter.solveSketch(manager.document, sketchId)
      ).rejects.toThrow(
        `${diameter ? 'A diameter' : 'A radius'} dimension must evaluate to more than zero.`
      );
    }
  });

  it('refuses a second size dimension on one curve by name', () => {
    const { manager, ids, constrain, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      { objectKind: 'circle', centerX: 9, centerY: 0, radius: 2 }
    ]);
    const [radial, diametral] = ids as [EntityId, EntityId];
    constrain({ constraintKind: 'radius', objectId: radial, value: 4 });
    constrain({
      constraintKind: 'radius',
      objectId: diametral,
      value: 4,
      diameter: true
    });
    expect(diameterDimension(manager.document, sketch(), radial)).toEqual({
      error:
        'That curve already has a radius dimension: click its value to edit it or switch it to a diameter.'
    });
    expect(diameterDimension(manager.document, sketch(), diametral)).toEqual({
      error:
        'That curve already has a diameter dimension: click its value to edit it.'
    });
  });
});

describe('S07 v159 validation and schema boundary', () => {
  it('refuses a point-free curve pair without a side and a side on a line', () => {
    const { ids, constrain } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      { objectKind: 'circle', centerX: 9, centerY: 0, radius: 3 },
      { objectKind: 'line', x1: -5, y1: 6, x2: 5, y2: 6 }
    ]);
    const [a, b, line] = ids as EntityId[];
    expect(() =>
      constrain({ constraintKind: 'tangent', a: a!, b: b! })
    ).toThrow(/must say whether they touch from outside or inside/);
    expect(() =>
      constrain({
        constraintKind: 'tangent',
        a: line!,
        b: a!,
        side: 'internal'
      })
    ).toThrow(/A tangent with a line has no side/);
    expect(() =>
      constrain({
        constraintKind: 'tangent',
        a: a!,
        b: b!,
        side: 'sideways' as 'external'
      })
    ).toThrow(/side/);
  });

  it('refuses a replayed point-free line–arc tangent below v159 when the arc is known', () => {
    const { manager, ids, constrain } = sketchWith([
      quarterArc(0, 0, 5),
      { objectKind: 'line', x1: -5, y1: 6, x2: 5, y2: 6 }
    ]);
    const [arc, line] = ids as EntityId[];
    constrain({ constraintKind: 'tangent', a: line!, b: arc! });
    const carrier = {
      schemaVersion: 158 as ProjectDocument['schemaVersion'],
      commandLog: manager.document.commandLog
    };
    expect(() =>
      assertDocumentContentCommandSchema({
        ...carrier,
        nodes: manager.document.nodes
      })
    ).toThrow(/Arc tangency and diameter dimensions/);
  });

  it('round-trips v159 relations and refuses them below v159', () => {
    const { manager, ids, constrain } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 4 },
      quarterArc(9, 0, 3, 100, 260),
      { objectKind: 'line', x1: -5, y1: 6, x2: 5, y2: 6 }
    ]);
    const [circle, arc, line] = ids as EntityId[];
    constrain({
      constraintKind: 'tangent',
      a: circle!,
      b: arc!,
      side: 'external'
    });
    constrain({ constraintKind: 'tangent', a: line!, b: arc! });
    constrain({
      constraintKind: 'radius',
      objectId: circle!,
      value: 8,
      diameter: true
    });
    const saved = JSON.parse(
      JSON.stringify(manager.document)
    ) as ProjectDocument;
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(159);
    expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(normalizeDocument(saved)).toEqual(manager.document);
    const below = (constraints: number[]) => {
      const legacy = structuredClone(saved);
      const sketch = findSketch(legacy, legacy.sketchOrder[0]!)!;
      sketch.constraints = constraints.map(
        (index) => sketch.constraints![index]!
      );
      legacy.commandLog = [];
      delete legacy.editHistory;
      legacy.schemaVersion = 158 as typeof legacy.schemaVersion;
      return () => normalizeDocument(legacy);
    };
    // Each v159 relation alone needs v159.
    for (const index of [0, 1, 2]) {
      expect(below([index])).toThrow(/Arc tangency and diameter dimensions/);
    }
  });
});
