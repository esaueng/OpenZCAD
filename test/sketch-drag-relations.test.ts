import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument, findSketch } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type EntityId,
  type ProjectDocument,
  type SketchConstraintData,
  type SketchId,
  type SketchObjectData
} from '@openzcad/shared';
import { sketchDragMoveCommands } from '../apps/web/src/lib/sketch/editing';
import {
  sketchDragRelation,
  type SketchDragGrab,
  type SketchDragSnap
} from '../apps/web/src/lib/sketch/dragRelations';
import { translateSketchObject } from '../apps/web/src/lib/sketch/session';

/**
 * S07 drag-to-create relations on the pinned kernel: a single entity
 * dragged by one of its points and released on another entity's point,
 * midpoint or curve keeps that relation, added with the move as one
 * undoable edit. The solved geometry is checked against where the drop put
 * it, a relation the sketch already states or the solver finds redundant is
 * not added, and a relation the solve cannot keep leaves a plain move.
 */

let kernel: ExactKernelAdapter;

beforeAll(async () => {
  kernel = await createExactKernelAdapter();
}, 60_000);

afterAll(() => kernel.dispose());

const resolve = (value: unknown) =>
  typeof value === 'number' ? value : Number(value);

function sketchWith(objects: SketchObjectData[]) {
  const manager = new CommandManager(
    createProjectDocument('Drag relations', toUserId('user_s07_drag'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Relations',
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
  return { manager, sketchId, ids, constrain };
}

const lockAt = (
  objectId: string,
  point: 'start' | 'end' | 'center',
  x: number,
  y: number
): SketchConstraintData => ({
  constraintKind: 'lock',
  point: { objectId: objectId as EntityId, point },
  x,
  y
});

const solve = (document: ProjectDocument, sketchId: SketchId) =>
  kernel.solveSketch(document, sketchId);

/**
 * Drags `movedId` by `(dx, dy)`, held by `grab`, onto `snap`, and commits
 * the plan as one transaction, as the viewport's release does.
 */
async function drop(
  fixture: ReturnType<typeof sketchWith>,
  movedId: string,
  grab: SketchDragGrab,
  dx: number,
  dy: number,
  snap: SketchDragSnap
) {
  const { manager, sketchId } = fixture;
  const base = manager.document;
  const objects = findSketch(base, sketchId)!.objectIds.map((id) => {
    const node = base.nodes[id]!;
    if (node.kind !== 'sketch-object') throw new Error('not an object');
    return { id: String(id), data: node.data };
  });
  const moved = objects.find((object) => object.id === movedId)!;
  const relation = sketchDragRelation(movedId, grab, snap, objects);
  expect(relation).not.toBeNull();
  const plan = await sketchDragMoveCommands(
    base,
    sketchId,
    movedId as EntityId,
    translateSketchObject(moved.data, dx, dy, resolve),
    relation!.data,
    (document, id, anchor) =>
      kernel.solveSketch(document, id, anchor ? { anchor } : undefined)
  );
  manager.runTransaction(`Move ${moved.data.objectKind}`, plan.commands);
  return { base, plan, relation: relation! };
}

const constraintsOf = (fixture: ReturnType<typeof sketchWith>) =>
  (
    findSketch(fixture.manager.document, fixture.sketchId)!.constraints ?? []
  ).map(({ data }) => data);

function solvedLine(outcome: SketchSolveOutcome, index: number) {
  const object = outcome.objects[index]!;
  if (object.kind !== 'line') throw new Error('expected a line');
  return object;
}

describe('S07 drag-to-create relations on the pinned kernel', () => {
  it('joins a dragged line end to another end, as one undoable edit', async () => {
    const fixture = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 20, y1: 5, x2: 30, y2: 5 }
    ]);
    const [held, dragged] = fixture.ids as [string, string];
    fixture.constrain(lockAt(held, 'start', 0, 0));
    fixture.constrain(lockAt(held, 'end', 10, 0));
    const { base, plan, relation } = await drop(
      fixture,
      dragged,
      'start',
      -10,
      -5,
      { kind: 'endpoint', sourceId: held, pointRef: 'end' }
    );
    expect(relation.data).toEqual({
      constraintKind: 'coincident',
      a: { objectId: held, point: 'end' },
      b: { objectId: dragged, point: 'start' }
    });
    expect(plan.constraintIds).toHaveLength(1);
    expect(plan.status).toBe(
      'Moved line. Added coincident: select its glyph and press Delete to remove it.'
    );
    expect(constraintsOf(fixture)).toContainEqual(relation.data);
    const outcome = await solve(fixture.manager.document, fixture.sketchId);
    expect(outcome.converged).toBe(true);
    expect(outcome.classification).not.toBe('unsatisfied');
    // The joint is where the drop put it; the line moved rigidly.
    const line = solvedLine(outcome, 1);
    expect(line.x1).toBeCloseTo(10, 9);
    expect(line.y1).toBeCloseTo(0, 9);
    expect(line.x2).toBeCloseTo(20, 9);
    expect(line.y2).toBeCloseTo(0, 9);
    // One undo takes the move and the relation together.
    fixture.manager.undo();
    expect(fixture.manager.document.nodes).toEqual(base.nodes);
    expect(constraintsOf(fixture)).not.toContainEqual(relation.data);
  });

  it('holds a dragged end at a line’s midpoint', async () => {
    const fixture = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 7, y1: 6, x2: 7, y2: 12 }
    ]);
    const [held, dragged] = fixture.ids as [string, string];
    fixture.constrain(lockAt(held, 'start', 0, 0));
    fixture.constrain(lockAt(held, 'end', 10, 0));
    const { relation } = await drop(fixture, dragged, 'start', -2, -6, {
      kind: 'midpoint',
      sourceId: held
    });
    expect(relation.kind).toBe('midpoint');
    expect(constraintsOf(fixture)).toContainEqual({
      constraintKind: 'midpoint',
      point: { objectId: dragged, point: 'start' },
      line: held
    });
    const outcome = await solve(fixture.manager.document, fixture.sketchId);
    expect(outcome.converged).toBe(true);
    const line = solvedLine(outcome, 1);
    expect(line.x1).toBeCloseTo(5, 9);
    expect(line.y1).toBeCloseTo(0, 9);
  });

  it('holds a point dropped on a circle on that circle', async () => {
    const fixture = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      { objectKind: 'point', x: 8, y: 9 }
    ]);
    const [circle, point] = fixture.ids as [string, string];
    fixture.constrain(lockAt(circle, 'center', 0, 0));
    fixture.constrain({
      constraintKind: 'radius',
      objectId: circle as EntityId,
      value: 5
    });
    const { relation } = await drop(fixture, point, 'center', -5, -5, {
      kind: 'on-curve',
      sourceId: circle
    });
    expect(relation.data).toEqual({
      constraintKind: 'point-on-object',
      point: { objectId: point, point: 'center' },
      objectId: circle
    });
    const outcome = await solve(fixture.manager.document, fixture.sketchId);
    expect(outcome.converged).toBe(true);
    const solved = outcome.objects[1]!;
    if (solved.kind !== 'point') throw new Error('expected a point');
    // (3, 4) is on the radius-5 circle: the relation holds without moving it.
    expect(solved.x).toBeCloseTo(3, 9);
    expect(solved.y).toBeCloseTo(4, 9);
    expect(Math.hypot(solved.x, solved.y)).toBeCloseTo(5, 9);
  });

  it('holds a point at the midpoint of a line dragged by its midpoint', async () => {
    const fixture = sketchWith([
      { objectKind: 'point', x: 4, y: 3 },
      { objectKind: 'line', x1: 10, y1: 10, x2: 14, y2: 10 }
    ]);
    const [point, dragged] = fixture.ids as [string, string];
    fixture.constrain(lockAt(point, 'center', 4, 3));
    const { relation } = await drop(fixture, dragged, 'midpoint', -8, -7, {
      kind: 'endpoint',
      sourceId: point,
      pointRef: 'center'
    });
    expect(relation.data).toEqual({
      constraintKind: 'midpoint',
      point: { objectId: point, point: 'center' },
      line: dragged
    });
    const outcome = await solve(fixture.manager.document, fixture.sketchId);
    const line = solvedLine(outcome, 1);
    expect((line.x1 + line.x2) / 2).toBeCloseTo(4, 9);
    expect((line.y1 + line.y2) / 2).toBeCloseTo(3, 9);
  });

  it('adds no second copy of a relation the sketch already states', async () => {
    const fixture = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      { objectKind: 'point', x: 5, y: 0 }
    ]);
    const [circle, point] = fixture.ids as [string, string];
    const onCircle: SketchConstraintData = {
      constraintKind: 'point-on-object',
      point: { objectId: point as EntityId, point: 'center' },
      objectId: circle as EntityId
    };
    fixture.constrain(onCircle);
    const { plan } = await drop(fixture, point, 'center', -5, 5, {
      kind: 'on-curve',
      sourceId: circle
    });
    expect(plan.constraintIds).toEqual([]);
    expect(plan.status).toBe(
      'Moved point. The sketch already holds it there, so no point on curve relation was added.'
    );
    expect(
      constraintsOf(fixture).filter(
        (data) => data.constraintKind === 'point-on-object'
      )
    ).toEqual([onCircle]);
  });

  it('adds no relation the solver finds redundant, and still moves', async () => {
    // A horizontal line whose end already lies on a locked horizontal line:
    // its start is on that line too, so holding it there adds no rank.
    const fixture = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
      { objectKind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 }
    ]);
    const [held, dragged] = fixture.ids as [string, string];
    fixture.constrain(lockAt(held, 'start', 0, 0));
    fixture.constrain(lockAt(held, 'end', 40, 0));
    fixture.constrain({
      constraintKind: 'horizontal',
      objectId: dragged as EntityId
    });
    fixture.constrain({
      constraintKind: 'point-on-object',
      point: { objectId: dragged as EntityId, point: 'end' },
      objectId: held as EntityId
    });
    const before = constraintsOf(fixture).length;
    const { plan } = await drop(fixture, dragged, 'start', 5, 0, {
      kind: 'on-curve',
      sourceId: held
    });
    expect(plan.constraintIds).toEqual([]);
    expect(constraintsOf(fixture)).toHaveLength(before);
    const outcome = await solve(fixture.manager.document, fixture.sketchId);
    expect(outcome.dof.rank).toBe(outcome.dof.numEquations);
    const line = solvedLine(outcome, 1);
    expect(line.x1).toBeCloseTo(15, 9);
    expect(line.x2).toBeCloseTo(25, 9);
  });

  it('keeps the move and names the relation when the solve cannot keep it', async () => {
    const fixture = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 20, y1: 5, x2: 30, y2: 5 }
    ]);
    const [held, dragged] = fixture.ids as [string, string];
    const base = fixture.manager.document;
    const relation: SketchConstraintData = {
      constraintKind: 'coincident',
      a: { objectId: held as EntityId, point: 'end' },
      b: { objectId: dragged as EntityId, point: 'start' }
    };
    // A solve that refuses any sketch holding a coincidence stands in for
    // one that cannot settle the relation.
    const refusing = async (document: ProjectDocument, id: SketchId) => {
      const outcome = await kernel.solveSketch(document, id);
      const joined = findSketch(document, id)!.constraints?.some(
        ({ data }) => data.constraintKind === 'coincident'
      );
      return joined ? { ...outcome, converged: false } : outcome;
    };
    const plan = await sketchDragMoveCommands(
      base,
      fixture.sketchId,
      dragged as EntityId,
      { objectKind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
      relation,
      refusing
    );
    expect(plan.constraintIds).toEqual([]);
    expect(plan.status).toMatch(
      /^Moved line\. The coincident relation could not be kept, so none was added\./
    );
    fixture.manager.runTransaction('Move line', plan.commands);
    expect(constraintsOf(fixture)).toEqual([]);
    const node = fixture.manager.document.nodes[dragged as EntityId]!;
    expect(node.kind === 'sketch-object' && node.data).toMatchObject({
      x1: 10,
      y1: 0
    });
  });
});
