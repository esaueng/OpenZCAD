import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  composeCommands,
  type AnyCommand
} from '@openzcad/command-system';
import { createProjectDocument, findSketch } from '@openzcad/document-core';
import {
  toUserId,
  type EntityId,
  type ParamValue,
  type SketchConstraintData,
  type SketchObjectData
} from '@openzcad/shared';
import {
  advanceSketchEdit,
  advanceSketchEditPick,
  runSketchEdit,
  type SketchEditHost
} from './edits';
import {
  curveCrossings,
  planSketchCircularPattern,
  planSketchExtend,
  planSketchLinearPattern,
  planSketchMirror,
  planSketchConstructionSet,
  planSketchMirrorSet,
  planSketchPatternSet,
  planSketchTrim,
  resolvePatternPivot,
  settleOptionalRelations,
  type SketchModifyPlan
} from './modify';

const resolve = (value: ParamValue) =>
  typeof value === 'number' ? value : Number(value);

function sketchWith(objects: SketchObjectData[]) {
  const manager = new CommandManager(
    createProjectDocument('Modify', toUserId('user_modify'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Modify',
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
  const sketch = () => findSketch(manager.document, sketchId)!;
  const object = (id: string) => {
    const node = manager.document.nodes[id as EntityId];
    if (node?.kind !== 'sketch-object') throw new Error(`no object ${id}`);
    return node.data;
  };
  /** Commit a plan the way the app does: one transaction, one undo step. */
  const commit = (plan: SketchModifyPlan) => {
    if (plan.status !== 'commands') throw new Error(plan.reason);
    manager.execute(composeCommands(plan.label, plan.commands));
    return plan;
  };
  return { manager, sketchId, ids, constrain, sketch, object, commit };
}

const kinds = (constraints: readonly { data: SketchConstraintData }[]) =>
  constraints.map((constraint) => constraint.data.constraintKind).sort();

function expectClose(actual: Record<string, unknown>, expected: object) {
  for (const [key, value] of Object.entries(expected)) {
    expect(actual[key] as number, key).toBeCloseTo(value as number, 9);
  }
}

describe('curve crossings', () => {
  it('finds line, circle and arc crossings bounded to both curves', () => {
    const line = {
      kind: 'line' as const,
      a: { x: -10, y: 0 },
      b: { x: 10, y: 0 }
    };
    expect(
      curveCrossings(line, { kind: 'circle', c: { x: 0, y: 0 }, r: 5 })
    ).toHaveLength(2);
    // A tangent touch is one crossing at the foot of the perpendicular.
    const tangent = curveCrossings(line, {
      kind: 'circle',
      c: { x: 3, y: 5 },
      r: 5
    });
    expect(tangent).toHaveLength(1);
    expect(tangent[0]!.x).toBeCloseTo(3, 9);
    // An upper half-arc misses the line's y=0 crossings only at its ends.
    const upper = {
      kind: 'arc' as const,
      c: { x: 0, y: 1 },
      r: 2,
      start: 0,
      sweep: Math.PI
    };
    expect(curveCrossings(line, upper)).toEqual([]);
    // Segments that would cross only on an extension do not cross.
    expect(
      curveCrossings(line, {
        kind: 'line',
        a: { x: 20, y: -5 },
        b: { x: 20, y: 5 }
      })
    ).toEqual([]);
    expect(
      curveCrossings(
        { kind: 'circle', c: { x: 0, y: 0 }, r: 5 },
        { kind: 'circle', c: { x: 8, y: 0 }, r: 5 }
      ).map((p) => Math.abs(p.y))
    ).toEqual([3, 3]);
  });
});

describe('Trim', () => {
  // A horizontal line from 0 to 30 crossed at x=10 and x=20, with a tail
  // line joined to its right end.
  function crossed() {
    const fixture = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 30, y2: 0 },
      { objectKind: 'line', x1: 10, y1: -5, x2: 10, y2: 5 },
      { objectKind: 'line', x1: 20, y1: -5, x2: 20, y2: 5 },
      { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: 8 }
    ]);
    const [target, left, right, tail] = fixture.ids as [
      string,
      string,
      string,
      string
    ];
    return { ...fixture, target, left, right, tail };
  }

  it('splits a line between two crossings and moves the far end’s relations to the new piece', () => {
    const { manager, sketchId, sketch, object, commit, constrain, ...ids } =
      crossed();
    constrain({ constraintKind: 'horizontal', objectId: ids.target as never });
    constrain({
      constraintKind: 'coincident',
      a: { objectId: ids.target as never, point: 'end' },
      b: { objectId: ids.tail as never, point: 'start' }
    });
    constrain({
      constraintKind: 'equal',
      a: ids.target as never,
      b: ids.tail as never
    });
    const before = { sketch: sketch(), nodes: manager.document.nodes };
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids.target,
        { x: 15, y: 0.1 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Trim split the line in two. Dropped 1 relation on the removed part.'
    );
    expectClose(object(ids.target), { x1: 0, y1: 0, x2: 10, y2: 0 });
    const piece = sketch().objectIds.map(String).at(-1)!;
    expectClose(object(piece), { x1: 20, y1: 0, x2: 30, y2: 0 });
    const constraints = sketch().constraints ?? [];
    // Horizontal stays; equal length goes; the tail joint moved to the
    // piece; the piece is held collinear; each cut end sits on its cutter.
    expect(kinds(constraints)).toEqual([
      'coincident',
      'horizontal',
      'parallel',
      'point-on-object',
      'point-on-object',
      'point-on-object'
    ]);
    const joint = constraints.find(
      (c) => c.data.constraintKind === 'coincident'
    )!.data;
    expect(joint).toMatchObject({
      a: { objectId: piece, point: 'end' },
      b: { objectId: ids.tail, point: 'start' }
    });
    const onCutters = constraints
      .map((c) => c.data)
      .filter(
        (data) =>
          data.constraintKind === 'point-on-object' &&
          data.objectId !== ids.target
      );
    expect(onCutters).toEqual([
      expect.objectContaining({
        point: { objectId: ids.target, point: 'end' },
        objectId: ids.left
      }),
      expect.objectContaining({
        point: { objectId: piece, point: 'start' },
        objectId: ids.right
      })
    ]);
    // One undo step restores the document exactly.
    manager.undo();
    expect({ sketch: sketch(), nodes: manager.document.nodes }).toEqual(before);
  });

  it('shortens a line from the end the click is on, dropping relations there', () => {
    const { manager, sketchId, sketch, object, commit, constrain, ...ids } =
      crossed();
    constrain({
      constraintKind: 'coincident',
      a: { objectId: ids.target as never, point: 'end' },
      b: { objectId: ids.tail as never, point: 'start' }
    });
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids.target,
        { x: 25, y: 0 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Trim shortened the line. Dropped 1 relation on the removed part.'
    );
    expectClose(object(ids.target), { x1: 0, y1: 0, x2: 20, y2: 0 });
    expect(sketch().constraints).toEqual([
      expect.objectContaining({
        data: {
          constraintKind: 'point-on-object',
          point: { objectId: ids.target, point: 'end' },
          objectId: ids.right
        }
      })
    ]);
    // The start end is untouched, so a trim from that side keeps x2.
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids.target,
        { x: 3, y: 0 },
        resolve
      )
    );
    expectClose(object(ids.target), { x1: 10, y1: 0, x2: 20, y2: 0 });
  });

  it('refuses a trim that would move an end a reference dimension measures', () => {
    const { manager, sketchId, sketch, ...ids } = crossed();
    manager.execute(
      commandFactories.addSketchReferenceDimension({
        sketchId,
        data: {
          dimensionKind: 'distance',
          a: { objectId: ids.target as never, point: 'end' },
          b: { objectId: ids.tail as never, point: 'end' }
        }
      })
    );
    const trim = (x: number) =>
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids.target,
        { x, y: 0 },
        resolve
      );
    const refusal = {
      status: 'refuse',
      reason:
        'A reference dimension measures the end this trim would move. Delete the dimension first.'
    };
    // Splitting would hand the measured end to a new piece; shortening from
    // that side would move it.
    const span = (from: number, to: number) => ({
      kind: 'line',
      a: { x: from, y: 0 },
      b: { x: to, y: 0 }
    });
    expect(trim(15)).toEqual({ ...refusal, span: span(10, 20) });
    expect(trim(25)).toEqual({ ...refusal, span: span(20, 30) });
    // The start end is not measured, so trimming there still works.
    expect(trim(5)).toMatchObject({ status: 'commands' });
  });

  it('keeps expressions on the end it did not move', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: '0', y1: '0', x2: 30, y2: 0 },
      { objectKind: 'line', x1: 20, y1: -5, x2: 20, y2: 5 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 25, y: 0 },
        resolve
      )
    );
    expect(object(ids[0]!)).toMatchObject({ x1: '0', y1: '0', x2: 20 });
  });

  it('hands the far end’s expressions to the piece a split creates', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: '30', y2: '0' },
      { objectKind: 'line', x1: 10, y1: -5, x2: 10, y2: 5 },
      { objectKind: 'line', x1: 20, y1: -5, x2: 20, y2: 5 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 15, y: 0 },
        resolve
      )
    );
    expect(object(sketch().objectIds.map(String).at(-1)!)).toMatchObject({
      x1: 20,
      x2: '30',
      y2: '0'
    });
  });

  it('deletes an entity nothing crosses, and refuses composites', () => {
    const { manager, sketchId, ids, sketch, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'rectangle', width: 4, height: 4, centerX: 5, centerY: 0 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        { x: 7, y: 2 },
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason:
        'A rectangle is one object with no point identity. Draw it as lines to trim part of it.'
    });
    // The rectangle's edges cut the line at x=3 and x=7.
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 5, y: 0 },
        resolve
      )
    );
    expect(sketch().objectIds).toHaveLength(3);
    const lone = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    ]);
    const plan = lone.commit(
      planSketchTrim(
        lone.manager.document,
        lone.sketch(),
        lone.sketchId,
        lone.ids[0]!,
        { x: 5, y: 0 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Trim removed the whole line: nothing crosses it.'
    );
    expect(lone.sketch().objectIds).toEqual([]);
  });

  it('cuts against a polygon’s edges', () => {
    // A square-on-its-corner polygon (4 sides, top vertex at (0, 5)) whose
    // left and right corners sit at x = ±5 on the line y = 0.
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: -20, y1: 1, x2: 20, y2: 1 },
      { objectKind: 'polygon', sides: 4, radius: 5, centerX: 0, centerY: 0 }
    ]);
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 1 },
        resolve
      )
    );
    expect(plan.message).toBe('Trim split the line in two.');
    expectClose(object(ids[0]!), { x1: -20, x2: -4 });
    expectClose(object(sketch().objectIds.map(String).at(-1)!), {
      x1: 4,
      x2: 20
    });
  });

  it('ignores a polygon the profile builder would reject', () => {
    const { manager, sketchId, ids, sketch, commit } = sketchWith([
      { objectKind: 'line', x1: -20, y1: 1, x2: 20, y2: 1 },
      { objectKind: 'polygon', sides: 1e9, radius: 5, centerX: 0, centerY: 0 }
    ]);
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 1 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Trim removed the whole line: nothing crosses it.'
    );
  });

  it('turns a circle into the arc outside two crossings, carrying its relations', () => {
    const { manager, sketchId, ids, sketch, object, commit, constrain } =
      sketchWith([
        { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
        // A vertical chord at x=3 crosses at (3, ±4).
        { objectKind: 'line', x1: 3, y1: -10, x2: 3, y2: 10 },
        { objectKind: 'line', x1: -9, y1: 0, x2: -9, y2: 9 }
      ]);
    const [circle, chord, other] = ids as [string, string, string];
    constrain({
      constraintKind: 'radius',
      objectId: circle as never,
      value: 5
    });
    const radiusId = sketch().constraints!.at(-1)!.constraintId;
    constrain({
      constraintKind: 'tangent',
      a: other as never,
      b: circle as never
    });
    constrain({
      constraintKind: 'lock',
      point: { objectId: circle as never, point: 'center' },
      x: 0,
      y: 0
    });
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        circle,
        { x: 5, y: 0 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Trim turned the circle into an arc. Dropped 1 relation on the removed part.'
    );
    expect(sketch().objectIds.map(String)).not.toContain(circle);
    const arc = sketch().objectIds.map(String).at(-1)!;
    const data = object(arc);
    expect(data.objectKind).toBe('arc');
    if (data.objectKind !== 'arc') return;
    // The kept arc runs counter-clockwise from (3, 4) round to (3, -4).
    expect(data.startAngleDeg as number).toBeCloseTo(53.13010235, 6);
    expect(data.endAngleDeg as number).toBeCloseTo(306.86989765, 6);
    const constraints = (sketch().constraints ?? []).map((c) => c.data);
    expect(constraints).toEqual(
      expect.arrayContaining([
        { constraintKind: 'radius', objectId: arc, value: 5 },
        {
          constraintKind: 'lock',
          point: { objectId: arc, point: 'center' },
          x: 0,
          y: 0
        },
        {
          constraintKind: 'point-on-object',
          point: { objectId: arc, point: 'start' },
          objectId: chord
        }
      ])
    );
    // Restated relations keep their identity, so placed labels stay put.
    expect(
      (sketch().constraints ?? []).find(
        (c) => c.data.constraintKind === 'radius'
      )!.constraintId
    ).toBe(radiusId);
    // The point-free tangent cannot name a contact point on the new arc.
    expect(constraints.some((c) => c.constraintKind === 'tangent')).toBe(false);
  });

  it('moves an arc tangent at the split far end onto the new piece', () => {
    const { manager, sketchId, ids, sketch, commit, constrain } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 10,
        startAngleDeg: 0,
        endAngleDeg: 180
      },
      { objectKind: 'line', x1: -5, y1: 0, x2: -5, y2: 20 },
      { objectKind: 'line', x1: 5, y1: 0, x2: 5, y2: 20 },
      // Tangent to the arc at its end, (-10, 0).
      { objectKind: 'line', x1: -10, y1: 0, x2: -10, y2: -8 }
    ]);
    const [arc, , , leg] = ids as [string, string, string, string];
    constrain({
      constraintKind: 'tangent',
      a: leg as never,
      b: arc as never,
      at: { objectId: arc as never, point: 'end' }
    });
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        arc,
        { x: 0, y: 10 },
        resolve
      )
    );
    const piece = sketch().objectIds.map(String).at(-1)!;
    expect(
      (sketch().constraints ?? [])
        .map((c) => c.data)
        .find((data) => data.constraintKind === 'tangent')
    ).toEqual({
      constraintKind: 'tangent',
      a: leg,
      b: piece,
      at: { objectId: piece, point: 'end' }
    });
  });

  it('keeps a trimmed arc’s angles in the turn they were stored in', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 10,
        startAngleDeg: 400,
        endAngleDeg: 500
      },
      // A ray from the centre through 90°.
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        // Near 45°, the start side of the crossing.
        { x: 7.07, y: 7.07 },
        resolve
      )
    );
    const arc = object(ids[0]!) as {
      startAngleDeg: number;
      endAngleDeg: number;
    };
    expect(arc.startAngleDeg).toBeCloseTo(450, 9);
    expect(arc.endAngleDeg).toBe(500);
  });

  it('cuts at a cutter that stops within the profile tolerance', () => {
    // The vertical ends 5e-7 short of the line; the profile builder still
    // joins them at its 1e-6 tolerance, so Trim must cut there.
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 5, y1: 5e-7, x2: 5, y2: 5 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 8, y: 0 },
        resolve
      )
    );
    expect(object(ids[0]!)).toMatchObject({ x1: 0, x2: 5 });
  });

  it('keeps a construction cutter’s own ends exact in a large sketch', () => {
    // A 2e10 profile line makes the profile tolerance ~2; a guide stopping
    // 1 unit short of the target must still not cut it.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 5, y1: 1, x2: 5, y2: 5, construction: true },
      { objectKind: 'line', x1: -1e10, y1: 50, x2: 1e10, y2: 50 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 8, y: 0 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('does not cut at a circle the line only nearly touches', () => {
    // 5e-7 clear of a radius-5 circle: inside the profile tolerance as a
    // gap, but no intersection to the profile builder.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -10, y1: 5.0000005, x2: 10, y2: 5.0000005 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 5, y: 5 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('treats a crossing within the profile tolerance of an end as that end', () => {
    // The vertical crosses 5e-7 from the line's start: cutting there would
    // leave a fragment the profile builder calls degenerate.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 5e-7, y1: -5, x2: 5e-7, y2: 5 }
    ]);
    const plan = planSketchTrim(
      manager.document,
      sketch(),
      sketchId,
      ids[0]!,
      { x: 5, y: 0 },
      resolve
    );
    expect(plan).toMatchObject({
      status: 'commands',
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('trims a construction guide at its own scale, not the profile’s', () => {
    // A 2e10 profile line puts the profile tolerance near 2; the guide's
    // crossings at x = 1 and x = 9 must still cut it.
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0, construction: true },
      { objectKind: 'line', x1: 1, y1: -5, x2: 1, y2: 5 },
      { objectKind: 'line', x1: 9, y1: -5, x2: 9, y2: 5 },
      { objectKind: 'line', x1: -1e10, y1: 50, x2: 1e10, y2: 50 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 5, y: 0 },
        resolve
      )
    );
    expect(object(ids[0]!)).toMatchObject({ x1: 0, x2: 1 });
  });

  it('trims a full-sweep arc like a circle, across its seam', () => {
    // A full arc with its seam at 0°, cut by a vertical chord through the
    // centre (crossings at 90° and 270°); clicking by the seam removes the
    // right half, so 90°–270° remains.
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 360
      },
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 }
    ]);
    const plan = commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 5, y: 0.1 },
        resolve
      )
    );
    expect(plan.message).toBe('Trim opened the full arc.');
    const arc = object(ids[0]!) as {
      startAngleDeg: number;
      endAngleDeg: number;
    };
    expect(arc.startAngleDeg).toBeCloseTo(90, 9);
    expect(arc.endAngleDeg).toBeCloseTo(270, 9);
    // One tangent touch is no segment to trim, wherever the seam is.
    const touched = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 360
      },
      { objectKind: 'line', x1: -10, y1: 5, x2: 10, y2: 5 }
    ]);
    expect(
      planSketchTrim(
        touched.manager.document,
        touched.sketch(),
        touched.sketchId,
        touched.ids[0]!,
        { x: 5, y: 0 },
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });

  it('refuses a click exactly on a crossing', () => {
    const reason =
      'That click is on a crossing. Click the part of the curve you want to remove.';
    const line = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 4, y1: -5, x2: 4, y2: 5 }
    ]);
    expect(
      planSketchTrim(
        line.manager.document,
        line.sketch(),
        line.sketchId,
        line.ids[0]!,
        { x: 4, y: 0 },
        resolve
      )
    ).toEqual({ status: 'refuse', reason, span: null });
    const circle = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 }
    ]);
    expect(
      planSketchTrim(
        circle.manager.document,
        circle.sketch(),
        circle.sketchId,
        circle.ids[0]!,
        { x: 0, y: 5 },
        resolve
      )
    ).toEqual({ status: 'refuse', reason, span: null });
  });

  it('keeps profile cutters exact against a construction target in a large sketch', () => {
    // A 2e10 profile line puts the profile tolerance near 2; a profile
    // cutter stopping 1 unit short of the guide must not cut it.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0, construction: true },
      { objectKind: 'line', x1: 5, y1: 1, x2: 5, y2: 5 },
      { objectKind: 'line', x1: -1e10, y1: 50, x2: 1e10, y2: 50 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 8, y: 0 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('bounds an arc cutter by its angle, not a scaled length', () => {
    // Scale 1e8 gives a 0.01 profile tolerance, ~0.002 rad on a radius-5
    // arc; the line crosses the arc's circle 0.001 rad past its end.
    const past = (90 + (0.001 * 180) / Math.PI) * (Math.PI / 180);
    const x = 5 * Math.cos(past);
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: x, y1: 0, x2: x, y2: 10 },
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 90
      },
      { objectKind: 'line', x1: -5e7, y1: 50, x2: 5e7, y2: 50 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x, y: 2 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('sees no crossing between near-concentric rounds, as the profile builder does', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      { objectKind: 'circle', centerX: 5e-7, centerY: 0, radius: 5 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 5 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole circle: nothing crosses it.'
    });
  });

  it('moves a point held on the far side of a split onto the new piece', () => {
    const { manager, sketchId, ids, sketch, commit, constrain } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 30, y2: 0 },
      { objectKind: 'line', x1: 10, y1: -5, x2: 10, y2: 5 },
      { objectKind: 'line', x1: 20, y1: -5, x2: 20, y2: 5 },
      // Two free lines whose start points rest on the target: one on each
      // side of the span the trim removes.
      { objectKind: 'line', x1: 5, y1: 0, x2: 5, y2: -8 },
      { objectKind: 'line', x1: 25, y1: 0, x2: 25, y2: -8 }
    ]);
    const [target, , , near, far] = ids as [
      string,
      string,
      string,
      string,
      string
    ];
    for (const leg of [near, far]) {
      constrain({
        constraintKind: 'point-on-object',
        point: { objectId: leg as never, point: 'start' },
        objectId: target as never
      });
    }
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        target,
        { x: 15, y: 0 },
        resolve
      )
    );
    const piece = sketch().objectIds.map(String).at(-1)!;
    const holds = (sketch().constraints ?? [])
      .map((c) => c.data)
      .filter(
        (
          data
        ): data is Extract<
          typeof data,
          { constraintKind: 'point-on-object' }
        > =>
          data.constraintKind === 'point-on-object' &&
          (data.point.objectId === near || data.point.objectId === far)
      );
    expect(
      Object.fromEntries(
        holds.map((data) => [data.point.objectId, data.objectId])
      )
    ).toEqual({ [near]: target, [far]: piece });
  });

  it('finds a shallow crossing between a long target and a short cutter', () => {
    // A 1e6 guide crossed by a 1-unit guide at 5e-7 rad.
    const angle = 5e-7;
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 1e6, y2: 0, construction: true },
      {
        objectKind: 'line',
        x1: 500000 - 0.5 * Math.cos(angle),
        y1: -0.5 * Math.sin(angle),
        x2: 500000 + 0.5 * Math.cos(angle),
        y2: 0.5 * Math.sin(angle),
        construction: true
      }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 900000, y: 0 },
        resolve
      )
    );
    expect((object(ids[0]!) as { x2: number }).x2).toBeCloseTo(500000, 3);
  });

  it('ignores a cutter the profile builder discards as degenerate', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 5, y1: -2.5e-7, x2: 5, y2: 2.5e-7 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 8, y: 0 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('uses the profile builder’s parallel cutoff between tiny profile lines', () => {
    // Two 3e-6 lines crossing at 0.1 rad: |denom| ≈ 9e-13 < (1e-6)², so the
    // profile builder sees no crossing, and Trim must not either.
    const a = 0.1;
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 3e-6, y2: 0 },
      {
        objectKind: 'line',
        x1: 1.5e-6 - 1.5e-6 * Math.cos(a),
        y1: -1.5e-6 * Math.sin(a),
        x2: 1.5e-6 + 1.5e-6 * Math.cos(a),
        y2: 1.5e-6 * Math.sin(a)
      }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 2.5e-6, y: 0 },
        resolve
      )
    ).toMatchObject({
      message: 'Trim removed the whole line: nothing crosses it.'
    });
  });

  it('refuses a circle only one curve touches', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      { objectKind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 }
    ]);
    expect(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: -5, y: 0 },
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });

  it('splits an arc into two concentric pieces of equal radius', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 10,
        startAngleDeg: 0,
        endAngleDeg: 180
      },
      { objectKind: 'line', x1: -5, y1: 0, x2: -5, y2: 20 },
      { objectKind: 'line', x1: 5, y1: 0, x2: 5, y2: 20 }
    ]);
    commit(
      planSketchTrim(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 10 },
        resolve
      )
    );
    expect(object(ids[0]!)).toMatchObject({ startAngleDeg: 0 });
    expect(
      (object(ids[0]!) as { endAngleDeg: number }).endAngleDeg
    ).toBeCloseTo(60, 9);
    const piece = sketch().objectIds.map(String).at(-1)!;
    expect(
      (object(piece) as { startAngleDeg: number }).startAngleDeg
    ).toBeCloseTo(120, 9);
    expect(object(piece)).toMatchObject({ endAngleDeg: 180, radius: 10 });
    expect(kinds(sketch().constraints ?? [])).toEqual([
      'concentric',
      'equal',
      'point-on-object',
      'point-on-object'
    ]);
  });
});

describe('Extend', () => {
  it('runs a line on from the clicked end to the first curve in its way', () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 7, y1: -5, x2: 7, y2: 5 },
      { objectKind: 'line', x1: 12, y1: -5, x2: 12, y2: 5 }
    ]);
    const [line, near] = f.ids as [string, string, string];
    const plan = f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        line,
        { x: 3.5, y: 0.1 },
        resolve
      )
    );
    expect(plan).toMatchObject({
      label: 'Extend',
      message: 'Extend lengthened the line to the nearest boundary.'
    });
    // Same object, same start; the end reaches x = 7 and is held there.
    expectClose(f.object(line), { x1: 0, y1: 0, x2: 7, y2: 0 });
    expect(f.sketch().objectIds.map(String)).toEqual(f.ids);
    expect(f.sketch().constraints!.map((c) => c.data)).toEqual([
      {
        constraintKind: 'point-on-object',
        point: { objectId: line, point: 'end' },
        objectId: near
      }
    ]);
    // One undo step restores the line.
    f.manager.undo();
    expectClose(f.object(line), { x2: 4 });
    expect(f.sketch().constraints ?? []).toEqual([]);
  });

  it('reaches a nearby boundary however far away an unrelated guide sits (review #1559)', () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 7, y1: -5, x2: 7, y2: 5 },
      {
        objectKind: 'line',
        x1: 1e9,
        y1: 100,
        x2: 1e9,
        y2: 101,
        construction: true
      }
    ]);
    const [line] = f.ids as [string, string, string];
    f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        line,
        { x: 3.9, y: 0 },
        resolve
      )
    );
    expect(Number((f.object(line) as { x2: number }).x2)).toBeCloseTo(7, 6);
  });

  it('extends the start backwards when the click is nearer it', () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 2, y1: 2, x2: 6, y2: 6 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 }
    ]);
    const [line, circle] = f.ids as [string, string];
    f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        line,
        { x: 2.2, y: 2.2 },
        resolve
      )
    );
    const r = Math.SQRT1_2;
    expectClose(f.object(line), { x1: r, y1: r, x2: 6, y2: 6 });
    expect(f.sketch().constraints!.map((c) => c.data)).toEqual([
      {
        constraintKind: 'point-on-object',
        point: { objectId: line, point: 'start' },
        objectId: circle
      }
    ]);
  });

  it('runs an arc round its circle to the first crossing', () => {
    const f = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 45
      },
      { objectKind: 'line', x1: -10, y1: 3, x2: 10, y2: 3 },
      { objectKind: 'line', x1: -1, y1: -10, x2: -1, y2: 10 }
    ]);
    const [arc] = f.ids as [string];
    const endPoint = {
      x: 5 * Math.cos(Math.PI / 4),
      y: 5 * Math.sin(Math.PI / 4)
    };
    // The end at 45° is past y = 3 already; the next crossing round the
    // circle is the vertical x = -1 above the axis.
    f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        arc,
        endPoint,
        resolve
      )
    );
    const expectedEnd = (Math.acos(-1 / 5) * 180) / Math.PI;
    expectClose(f.object(arc), {
      startAngleDeg: 0,
      endAngleDeg: expectedEnd
    });
    // Clockwise from the start, x = -1 at -101.5° comes before y = 3 at
    // 143.1° (-216.9°).
    f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        arc,
        { x: 5, y: -0.1 },
        resolve
      )
    );
    expectClose(f.object(arc), {
      startAngleDeg: -expectedEnd,
      endAngleDeg: expectedEnd
    });
  });

  it("drops the moved end's relations and says so", () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 4, y1: 0, x2: 4, y2: 3 },
      { objectKind: 'line', x1: 9, y1: -5, x2: 9, y2: 5 }
    ]);
    const [line, joined] = f.ids as [string, string, string];
    f.constrain({
      constraintKind: 'coincident',
      a: { objectId: line as EntityId, point: 'end' },
      b: { objectId: joined as EntityId, point: 'start' }
    });
    f.constrain({ constraintKind: 'horizontal', objectId: line as EntityId });
    const plan = f.commit(
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        line,
        { x: 3.9, y: 0 },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Extend lengthened the line to the nearest boundary. Dropped 1 relation on the moved end.'
    );
    expect(kinds(f.sketch().constraints!)).toEqual([
      'horizontal',
      'point-on-object'
    ]);
  });

  it('refuses what it cannot extend, changing nothing', () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'circle', centerX: 20, centerY: 20, radius: 1 },
      {
        objectKind: 'rectangle',
        width: 2,
        height: 2,
        centerX: -20,
        centerY: -20
      }
    ]);
    const [line, circle, rectangle] = f.ids as [string, string, string];
    const refuse = (objectId: string, at: { x: number; y: number }) =>
      planSketchExtend(
        f.manager.document,
        f.sketch(),
        f.sketchId,
        objectId,
        at,
        resolve
      );
    expect(refuse(line, { x: 4, y: 0 })).toEqual({
      status: 'refuse',
      reason:
        'Nothing lies beyond that end to extend to. Draw a boundary curve for it to reach first.'
    });
    const reason = (plan: SketchModifyPlan) =>
      plan.status === 'refuse' ? plan.reason : '';
    expect(reason(refuse(circle, { x: 21, y: 20 }))).toContain(
      'A circle is closed'
    );
    expect(reason(refuse(rectangle, { x: -19, y: -20 }))).toContain(
      'to extend part of it'
    );
  });

  it('refuses to move an end a reference dimension measures', () => {
    const f = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 7, y1: -5, x2: 7, y2: 5 }
    ]);
    const [line] = f.ids as [string, string];
    const measured = {
      ...f.sketch(),
      referenceDimensions: [
        {
          dimensionId: 'ref1',
          data: {
            dimensionKind: 'distance',
            a: { objectId: line, point: 'start' },
            b: { objectId: line, point: 'end' }
          }
        }
      ]
    } as never;
    const plan = planSketchExtend(
      f.manager.document,
      measured,
      f.sketchId,
      line,
      { x: 4, y: 0 },
      resolve
    );
    expect(plan.status).toBe('refuse');
    expect(plan.status === 'refuse' ? plan.reason : '').toContain(
      'reference dimension'
    );
  });
});

describe('Mirror over a selection', () => {
  it('mirrors every selected entity about one line in one transaction', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'line', x1: 2, y1: 0, x2: 6, y2: 4 },
      { objectKind: 'circle', centerX: 5, centerY: -5, radius: 1 }
    ]);
    const [axis, line, circle] = ids as [string, string, string];
    const before = sketch().objectIds.length;
    // The axis sits in the selection too: it is skipped, not mirrored.
    const plan = commit(
      planSketchMirrorSet(
        manager.document,
        sketch(),
        sketchId,
        [axis, line, 'ent_gone', circle],
        axis,
        resolve
      )
    );
    expect(plan.message).toBe('Mirror added 2 linked entities.');
    const images = sketch().objectIds.map(String).slice(before);
    expect(images).toHaveLength(2);
    expectClose(object(images[0]!), { x1: -2, y1: 0, x2: -6, y2: 4 });
    expectClose(object(images[1]!), { centerX: -5, centerY: -5, radius: 1 });
    // One transaction: one undo takes both images away.
    manager.undo();
    expect(sketch().objectIds).toHaveLength(before);
  });

  it('leaves out what it cannot mirror and counts it', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'line', x1: 2, y1: 0, x2: 6, y2: 4 },
      // Already symmetric about the axis: its image is itself.
      { objectKind: 'circle', centerX: 0, centerY: 3, radius: 1 }
    ]);
    const [axis, line, round] = ids as [string, string, string];
    const plan = planSketchMirrorSet(
      manager.document,
      sketch(),
      sketchId,
      [line, round],
      axis,
      resolve
    );
    expect(plan.status).toBe('commands');
    expect(plan.status === 'commands' && plan.message).toBe(
      'Mirror added 1 linked entity. 1 could not be mirrored and was left out.'
    );
  });

  it('refuses a non-line axis once, and a selection of only the axis', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'circle', centerX: 5, centerY: -5, radius: 1 }
    ]);
    const [axis, circle] = ids as [string, string];
    expect(
      planSketchMirrorSet(
        manager.document,
        sketch(),
        sketchId,
        [axis],
        circle,
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason: 'Mirror reflects about a line. Pick a line as the mirror.'
    });
    expect(
      planSketchMirrorSet(
        manager.document,
        sketch(),
        sketchId,
        [axis],
        axis,
        resolve
      ).status
    ).toBe('refuse');
  });
});

describe('Patterns over a selection', () => {
  it('repeats every selected entity with one pattern in one transaction', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -2, x2: 10, y2: -2 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 3, x2: 1, y2: 4 }
    ]);
    const [direction, circle, bar] = ids as [string, string, string];
    const before = sketch().objectIds.length;
    // The direction line sits in the selection too: it is skipped.
    const plan = commit(
      planSketchPatternSet(
        manager.document,
        sketch(),
        sketchId,
        [direction, circle, 'ent_gone', bar],
        {
          kind: 'linear-pattern',
          directionId: direction,
          distance: 8,
          count: 3,
          spacingMode: 'extent'
        },
        resolve
      )
    );
    expect(plan.message).toBe(
      'Linear pattern added 4 linked entities from 2 selected.'
    );
    const copies = sketch().objectIds.map(String).slice(before);
    expect(copies.map((id) => object(id))).toEqual([
      { objectKind: 'circle', centerX: 4, centerY: 0, radius: 1 },
      { objectKind: 'circle', centerX: 8, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 4, y1: 3, x2: 5, y2: 4 },
      { objectKind: 'line', x1: 8, y1: 3, x2: 9, y2: 4 }
    ]);
    // Each source holds its own instances.
    expect(kinds(sketch().constraints ?? [])).toEqual(['pattern', 'pattern']);
    manager.undo();
    expect(sketch().objectIds).toHaveLength(before);
  });

  it('plans each entity against the instances already planned, and counts what it leaves out', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -2, x2: 10, y2: -2 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      // A step ahead of the first circle: its instance would land on this
      // one, so the first circle is left out.
      { objectKind: 'circle', centerX: 5, centerY: 0, radius: 1 },
      { objectKind: 'point', x: 0, y: 5 }
    ]);
    const [direction, first, second, point] = ids as [
      string,
      string,
      string,
      string
    ];
    const plan = planSketchPatternSet(
      manager.document,
      sketch(),
      sketchId,
      [first, second, point],
      {
        kind: 'linear-pattern',
        directionId: direction,
        distance: 5,
        count: 2,
        spacingMode: 'spacing'
      },
      resolve
    );
    expect(plan.status === 'commands' && plan.message).toBe(
      'Linear pattern added 1 linked entity from 1 selected. 2 could not be repeated and were left out.'
    );
    expect(
      planSketchPatternSet(
        manager.document,
        sketch(),
        sketchId,
        [direction],
        {
          kind: 'linear-pattern',
          directionId: direction,
          distance: 5,
          count: 2,
          spacingMode: 'spacing'
        },
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason:
        'The direction line is the only thing selected. Select what to repeat, then pick the line.'
    });
  });

  it('refuses a construction instance that would duplicate existing geometry', () => {
    // Review case: two equal construction circles a step apart. The first's
    // instance would sit exactly on the second; the second's is clear.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -3, x2: 10, y2: -3 },
      {
        objectKind: 'circle',
        centerX: 0,
        centerY: 0,
        radius: 1,
        construction: true
      },
      {
        objectKind: 'circle',
        centerX: 5,
        centerY: 0,
        radius: 1,
        construction: true
      }
    ]);
    const [direction, first, second] = ids as [string, string, string];
    const plan = planSketchPatternSet(
      manager.document,
      sketch(),
      sketchId,
      [first, second],
      {
        kind: 'linear-pattern',
        directionId: direction,
        distance: 5,
        count: 2,
        spacingMode: 'spacing'
      },
      resolve
    );
    expect(plan.status === 'commands' && plan.message).toBe(
      'Linear pattern added 1 linked entity from 1 selected. 1 could not be repeated and was left out.'
    );
  });

  it('turns a selection round one pivot, uniform or rotated', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'circle', centerX: 10, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 9, y1: 2, x2: 11, y2: 2 }
    ]);
    const [circle, bar] = ids as [string, string];
    commit(
      planSketchPatternSet(
        manager.document,
        sketch(),
        sketchId,
        [circle, bar],
        {
          kind: 'circular-pattern',
          pivot: { x: 0, y: 0 },
          count: 2,
          totalDeg: 360,
          orientation: 'uniform'
        },
        resolve
      )
    );
    const [circleCopy, barCopy] = sketch().objectIds.map(String).slice(2);
    expectClose(object(circleCopy!), { centerX: -10, centerY: 0 });
    // Kept in the source's orientation: still horizontal, its midpoint
    // carried half a turn from (10, 2) to (-10, -2).
    expectClose(object(barCopy!), { x1: -11, y1: -2, x2: -9, y2: -2 });
  });
});

describe('Mirror of construction guides', () => {
  it('still mirrors a guide onto an equal one, as before (review case)', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      {
        objectKind: 'circle',
        centerX: -4,
        centerY: 0,
        radius: 1,
        construction: true
      },
      {
        objectKind: 'circle',
        centerX: 4,
        centerY: 0,
        radius: 1,
        construction: true
      }
    ]);
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        ids[0]!,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });
});

describe('Construction over a selection', () => {
  it('makes a mixed selection construction, then regular, one undo step each', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'circle', centerX: 0, centerY: 5, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 2, x2: 4, y2: 2, construction: true }
    ]);
    const plan = commit(
      planSketchConstructionSet(manager.document, sketch(), sketchId, ids)
    );
    expect(plan.label).toBe('Make construction');
    // The one already construction is left as it is.
    expect(plan.commands).toHaveLength(2);
    expect(plan.message).toBe(
      '2 entities are construction geometry now; they no longer bound a profile.'
    );
    expect(ids.map((id) => object(id).construction)).toEqual([
      true,
      true,
      true
    ]);
    const back = commit(
      planSketchConstructionSet(manager.document, sketch(), sketchId, ids)
    );
    expect(back.label).toBe('Make regular');
    expect(ids.map((id) => object(id).construction)).toEqual([
      undefined,
      undefined,
      undefined
    ]);
    manager.undo();
    expect(ids.map((id) => object(id).construction)).toEqual([
      true,
      true,
      true
    ]);
    expect(
      planSketchConstructionSet(manager.document, sketch(), sketchId, [
        'ent_gone'
      ])
    ).toEqual({
      status: 'refuse',
      reason: 'The selected entities are no longer in this sketch.'
    });
  });
});

describe('Mirror', () => {
  it('mirrors a line about an axis with symmetric relations, coincident on the axis', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'line', x1: 0, y1: 2, x2: 6, y2: 5, construction: true }
    ]);
    const [axis, source] = ids as [string, string];
    const plan = commit(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        source,
        axis,
        resolve
      )
    );
    expect(plan.message).toBe('Mirror added a linked line.');
    const image = sketch().objectIds.map(String).at(-1)!;
    expectClose(object(image), { x1: 0, y1: 2, x2: -6, y2: 5 });
    expect(object(image).construction).toBe(true);
    expect((sketch().constraints ?? []).map((c) => c.data)).toEqual([
      {
        constraintKind: 'coincident',
        a: { objectId: source, point: 'start' },
        b: { objectId: image, point: 'start' }
      },
      {
        constraintKind: 'symmetric',
        a: { objectId: source, point: 'end' },
        b: { objectId: image, point: 'end' },
        axis
      }
    ]);
    // Holding the joint on the axis is left to a solve to confirm.
    expect(plan.optional).toHaveLength(1);
    manager.execute(composeCommands('Hold', plan.optional!));
    expect(sketch().constraints?.at(-1)?.data).toEqual({
      constraintKind: 'point-on-object',
      point: { objectId: source, point: 'start' },
      objectId: axis
    });
  });

  it('keeps an optional relation only when leaving it out loses no rank', async () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'line', x1: 0, y1: 2, x2: 6, y2: 5 }
    ]);
    const plan = planSketchMirror(
      manager.document,
      sketch(),
      sketchId,
      ids[1]!,
      ids[0]!,
      resolve
    );
    if (plan.status !== 'commands') throw new Error(plan.reason);
    const optional = plan.optional!;
    // A stand-in solver: the relation adds an equation and, when `ranked`,
    // the rank to go with it.
    const settle = (ranked: boolean | 'throws') =>
      settleOptionalRelations(
        manager.document,
        sketchId,
        plan.commands,
        optional,
        async (document) => {
          if (ranked === 'throws') throw new Error('no kernel here');
          const held = (findSketch(document, sketchId)!.constraints ?? [])
            .length;
          return {
            dof: {
              numEquations: held,
              rank: ranked ? held : 2
            }
          };
        }
      );
    expect(await settle(true)).toEqual([...plan.commands, ...optional]);
    expect(await settle(false)).toEqual(plan.commands);
    // A solve that fails keeps the joint on the axis.
    expect(await settle('throws')).toEqual([...plan.commands, ...optional]);
  });

  it('reverses an arc’s sweep and links its ends crosswise with an equal radius', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      {
        objectKind: 'arc',
        centerX: 5,
        centerY: 0,
        radius: 2,
        startAngleDeg: 0,
        endAngleDeg: 90
      }
    ]);
    const [axis, source] = ids as [string, string];
    commit(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        source,
        axis,
        resolve
      )
    );
    const image = sketch().objectIds.map(String).at(-1)!;
    // Reflected about x=0: the quarter from 0° to 90° becomes 90° to 180°.
    expectClose(object(image), {
      centerX: -5,
      centerY: 0,
      radius: 2,
      startAngleDeg: 90,
      endAngleDeg: 180
    });
    expect((sketch().constraints ?? []).map((c) => c.data)).toEqual([
      {
        constraintKind: 'symmetric',
        a: { objectId: source, point: 'start' },
        b: { objectId: image, point: 'end' },
        axis
      },
      {
        constraintKind: 'symmetric',
        a: { objectId: source, point: 'end' },
        b: { objectId: image, point: 'start' },
        axis
      },
      { constraintKind: 'equal', a: source, b: image }
    ]);
  });

  it('refuses a mirror image that overlaps part of its source', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 },
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 3,
        startAngleDeg: 0,
        endAngleDeg: 270
      },
      // Crosses the axis off-centre: its image shares the span 0 < y < 2.
      { objectKind: 'line', x1: 5, y1: -2, x2: 5, y2: 6 }
    ]);
    const [axis, arc, line] = ids as [string, string, string];
    for (const source of [arc, line]) {
      expect(
        planSketchMirror(
          manager.document,
          sketch(),
          sketchId,
          source,
          axis,
          resolve
        )
      ).toEqual({
        status: 'refuse',
        reason:
          'The mirror image would overlap part of its source. Trim the entity at the mirror line first.'
      });
    }
  });

  it('lets a construction mirror overlap part of its source', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: 5, y1: -2, x2: 5, y2: 6, construction: true }
    ]);
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        ids[0]!,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });

  it('mirrors a full-sweep arc as a circle linked through its centre', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      {
        objectKind: 'arc',
        centerX: 5,
        centerY: 2,
        radius: 1,
        startAngleDeg: 30,
        endAngleDeg: 390
      }
    ]);
    const [axis, source] = ids as [string, string];
    const plan = commit(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        source,
        axis,
        resolve
      )
    );
    expect(plan.message).toBe('Mirror added a linked circle.');
    const image = sketch().objectIds.map(String).at(-1)!;
    // A circle has no seam the next solve could open.
    expect(object(image)).toMatchObject({ objectKind: 'circle', radius: 1 });
    expect((sketch().constraints ?? []).map((c) => c.data)).toEqual([
      {
        constraintKind: 'symmetric',
        a: { objectId: source, point: 'center' },
        b: { objectId: image, point: 'center' },
        axis
      },
      { constraintKind: 'equal', a: source, b: image }
    ]);
  });

  it('refuses a full-sweep arc mirrored about a line through its centre', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 3,
        radius: 2,
        startAngleDeg: 30,
        endAngleDeg: 390
      }
    ]);
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        ids[0]!,
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });

  it('refuses a mirror or pattern that lands on existing geometry', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'circle', centerX: 4, centerY: 0, radius: 1 },
      // Already where the mirror image and the second instance would go.
      { objectKind: 'circle', centerX: -4, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 4, y1: 0, x2: 12, y2: 0 },
      { objectKind: 'circle', centerX: 12, centerY: 0, radius: 1 }
    ]);
    const [axis, circle, , direction] = ids as [string, string, string, string];
    const refusal = {
      status: 'refuse',
      reason: 'The result would lie on top of geometry already in the sketch.'
    };
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        circle,
        axis,
        resolve
      )
    ).toEqual(refusal);
    const linear = (spacing: number) =>
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        circle,
        direction,
        spacing,
        3,
        resolve
      );
    expect(linear(4)).toEqual(refusal);
    expect(linear(3)).toMatchObject({ status: 'commands' });
    expect(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        circle,
        { x: 0, y: 0 },
        2,
        360,
        resolve
      )
    ).toEqual(refusal);
  });

  it('lets mirror and pattern copies lie on construction guides', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'circle', centerX: 4, centerY: 0, radius: 1 },
      {
        objectKind: 'circle',
        centerX: -4,
        centerY: 0,
        radius: 1,
        construction: true
      },
      { objectKind: 'line', x1: 4, y1: 0, x2: 12, y2: 0 },
      // A construction source may land on profile geometry.
      {
        objectKind: 'circle',
        centerX: 20,
        centerY: 0,
        radius: 1,
        construction: true
      },
      { objectKind: 'circle', centerX: -20, centerY: 0, radius: 1 }
    ]);
    const [axis, circle, , , guide] = ids as [
      string,
      string,
      string,
      string,
      string
    ];
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        circle,
        axis,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        guide,
        axis,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });

  it('refuses an entity that is its own mirror image, and a non-line mirror', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
      { objectKind: 'circle', centerX: 0, centerY: 3, radius: 2 },
      { objectKind: 'line', x1: -4, y1: 0, x2: 4, y2: 0 }
    ]);
    const [axis, circle, across] = ids as [string, string, string];
    for (const source of [circle, across]) {
      expect(
        planSketchMirror(
          manager.document,
          sketch(),
          sketchId,
          source,
          axis,
          resolve
        )
      ).toEqual({
        status: 'refuse',
        reason:
          'That entity is already symmetric about the line; its mirror image is itself.'
      });
    }
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        across,
        circle,
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });
});

describe('Patterns', () => {
  it('repeats a circle along a direction line, held by one pattern relation', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 }
    ]);
    const [circle, direction] = ids as [string, string];
    const plan = commit(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        circle,
        direction,
        5,
        3,
        resolve
      )
    );
    expect(plan.message).toBe('Linear pattern added 2 linked circles.');
    const copies = sketch().objectIds.map(String).slice(2);
    expect(copies.map((id) => object(id))).toEqual([
      { objectKind: 'circle', centerX: 0, centerY: 5, radius: 1 },
      { objectKind: 'circle', centerX: 0, centerY: 10, radius: 1 }
    ]);
    expect((sketch().constraints ?? []).map((c) => c.data)).toEqual([
      {
        constraintKind: 'pattern',
        source: circle,
        instances: copies.map((objectId, index) => ({
          objectId,
          step: index + 1
        })),
        layout: { kind: 'linear', direction, spacing: 5 }
      }
    ]);
    manager.undo();
    expect(sketch().objectIds).toHaveLength(2);
  });

  it('holds pattern lines with one relation, not separate links', () => {
    const { manager, sketchId, ids, sketch, commit } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    ]);
    commit(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        2,
        2,
        resolve
      )
    );
    expect(kinds(sketch().constraints ?? [])).toEqual(['pattern']);
  });

  it('refuses a linear pattern whose lines overlap along the direction, but lets them touch', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 0, y1: -5, x2: 10, y2: -5 }
    ]);
    const plan = (spacing: number) =>
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        spacing,
        3,
        resolve
      );
    expect(plan(3)).toMatchObject({
      status: 'refuse',
      reason:
        'Some instances would overlap others. Use a spacing at least as long as the entity along the direction.'
    });
    expect(plan(4)).toMatchObject({ status: 'commands' });
  });

  it('lets construction pattern instances overlap, but not duplicate', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0, construction: true },
      { objectKind: 'line', x1: 0, y1: -5, x2: 10, y2: -5 }
    ]);
    const [guide, direction] = ids as [string, string];
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        guide,
        direction,
        5,
        3,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
    // Half a turn about the midpoint puts the guide back on itself.
    expect(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        guide,
        { x: 5, y: 0 },
        2,
        360,
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });

  it('refuses a circular pattern of arcs whose sweeps overlap', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 180
      }
    ]);
    const plan = (count: number) =>
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        count,
        360,
        resolve
      );
    expect(plan(4)).toMatchObject({ status: 'refuse' });
    expect(plan(2)).toMatchObject({ status: 'commands' });
  });

  it('judges overlap with the profile builder’s tolerance, not a tighter one', () => {
    // A copy 5e-7 off the existing line: distinct at 1e-7, one line to the
    // profile builder's 1e-6.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
      { objectKind: 'line', x1: 0, y1: 5.0000005, x2: 4, y2: 5.0000005 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        -5,
        2,
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason: 'The result would lie on top of geometry already in the sketch.'
    });
  });

  it('leaves construction geometry out of the tolerance scale', () => {
    // A 2e6-long guide would raise the tolerance to 2e-4 and merge a copy
    // 5e-5 off the existing line; the profile builder never sees the guide.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
      { objectKind: 'line', x1: 0, y1: 5.00005, x2: 4, y2: 5.00005 },
      {
        objectKind: 'line',
        x1: -1e6,
        y1: 50,
        x2: 1e6,
        y2: 50,
        construction: true
      }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        -5,
        2,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });

  it('leaves generated construction copies out of the tolerance scale', () => {
    // A 2e10 guide patterned 1 unit sideways: scaled by its own copies the
    // tolerance would reach ~2 and call the copy a duplicate.
    const { manager, sketchId, ids, sketch } = sketchWith([
      {
        objectKind: 'line',
        x1: -1e10,
        y1: 0,
        x2: 1e10,
        y2: 0,
        construction: true
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 1 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        1,
        2,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });

  it('compares construction copies at their own scale, not the profile’s', () => {
    // A 2e10 profile line would put the profile tolerance near 2; a small
    // construction line patterned 1 unit sideways is still distinct.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -1e10, y1: 50, x2: 1e10, y2: 50 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0, construction: true },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 1 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        ids[2]!,
        1,
        2,
        resolve
      )
    ).toMatchObject({ status: 'commands' });
  });

  it('defers to the profile classifier for duplicates its buckets merge', () => {
    // The copy sits 1.2e-6 off a 45° line — outside the 1e-6 tolerance as a
    // distance — but each coordinate moves 0.85e-6 and stays in the same
    // rounding bucket, so the profile builder would call it a duplicate.
    const x0 = 0.4e-6;
    const y0 = -0.4e-6;
    const d = 0.85e-6;
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: x0, y1: y0, x2: x0 + 4, y2: y0 + 4 },
      {
        objectKind: 'line',
        x1: x0 - d,
        y1: y0 + d - 10,
        x2: x0 - d + 4,
        y2: y0 + d - 6
      },
      { objectKind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[1]!,
        ids[2]!,
        10,
        2,
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason: 'The result would lie on top of geometry already in the sketch.'
    });
  });

  it('refuses a result so far away that small geometry turns degenerate', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: -10, x2: 10, y2: -10 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        2e10,
        2,
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason:
        'The result would reach so far that existing geometry becomes too small or too close together to keep at that scale.'
    });
  });

  it('refuses a far result that merges two existing lines at the new scale', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 10 },
      { objectKind: 'line', x1: 0, y1: -20, x2: 10, y2: -20 },
      // Two parallel lines 0.5 apart: distinct now, merged at ~2 tolerance.
      { objectKind: 'line', x1: 30, y1: 0, x2: 40, y2: 0 },
      { objectKind: 'line', x1: 30, y1: 0.5, x2: 40, y2: 0.5 }
    ]);
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        2e10,
        2,
        resolve
      )
    ).toEqual({
      status: 'refuse',
      reason:
        'The result would reach so far that existing geometry becomes too small or too close together to keep at that scale.'
    });
  });

  it('refuses to copy a zero-length line, construction or not', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 2, y1: 2, x2: 2, y2: 2, construction: true },
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'line', x1: -5, y1: -10, x2: -5, y2: 10 }
    ]);
    const reason =
      'That line has no length, so there is nothing to copy. Give it a length first.';
    expect(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        5,
        3,
        resolve
      )
    ).toEqual({ status: 'refuse', reason });
    expect(
      planSketchMirror(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[2]!,
        resolve
      )
    ).toEqual({ status: 'refuse', reason });
  });

  it('refuses fractional, too small and too large counts, and zero spacing', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 }
    ]);
    const plan = (spacing: number, count: number) =>
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        spacing,
        count,
        resolve
      );
    expect(plan(5, 2.5)).toEqual({
      status: 'refuse',
      reason: 'A pattern count is a whole number of instances.'
    });
    expect(plan(5, 1)).toMatchObject({ status: 'refuse' });
    expect(plan(5, 101)).toMatchObject({ status: 'refuse' });
    expect(plan(0, 3)).toEqual({
      status: 'refuse',
      reason: 'Pattern spacing must be a non-zero distance.'
    });
  });

  it('turns a line about a pivot: a full turn spaces evenly, a partial one ends on the angle', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 5, y1: 0, x2: 8, y2: 0 }
    ]);
    commit(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        4,
        360,
        resolve
      )
    );
    const copies = sketch().objectIds.map(String).slice(1);
    expect(copies).toHaveLength(3);
    expectClose(object(copies[0]!), { x1: 0, y1: 5, x2: 0, y2: 8 });
    expectClose(object(copies[1]!), { x1: -5, y1: 0, x2: -8, y2: 0 });
    expectClose(object(copies[2]!), { x1: 0, y1: -5, x2: 0, y2: -8 });
    const partial = sketchWith([
      {
        objectKind: 'arc',
        centerX: 5,
        centerY: 0,
        radius: 1,
        startAngleDeg: 0,
        endAngleDeg: 90
      }
    ]);
    partial.commit(
      planSketchCircularPattern(
        partial.manager.document,
        partial.sketch(),
        partial.sketchId,
        partial.ids[0]!,
        { x: 0, y: 0 },
        3,
        90,
        resolve
      )
    );
    const last = partial.sketch().objectIds.map(String).at(-1)!;
    // The last instance sits at 90°, and an arc turns with the pattern.
    expectClose(partial.object(last), {
      centerX: 0,
      centerY: 5,
      startAngleDeg: 90,
      endAngleDeg: 180
    });
  });

  it('refuses a pattern whose instances land on each other', () => {
    // A line through the pivot maps onto itself after half a turn.
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -4, y1: 0, x2: 4, y2: 0 }
    ]);
    const plan = (count: number) =>
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        count,
        360,
        resolve
      );
    for (const count of [2, 4]) {
      expect(plan(count)).toEqual({
        status: 'refuse',
        reason:
          'Some instances would overlap others. Change the count or the angle, or move the pivot off the entity.'
      });
    }
    expect(plan(3)).toMatchObject({ status: 'commands' });
  });

  it('turns a partial arc about its own centre into distinct quadrants', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 90
      }
    ]);
    commit(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        4,
        360,
        resolve
      )
    );
    const copies = sketch().objectIds.map(String).slice(1);
    expect(
      copies.map((id) =>
        Math.round((object(id) as { startAngleDeg: number }).startAngleDeg)
      )
    ).toEqual([90, 180, 270]);
  });

  it('refuses a round centred on the pivot', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 }
    ]);
    expect(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        4,
        360,
        resolve
      )
    ).toMatchObject({ status: 'refuse' });
  });

  it('spreads a linear pattern over its total extent', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 }
    ]);
    const [circle, direction] = ids as [string, string];
    const plan = commit(
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        circle,
        direction,
        12,
        4,
        resolve,
        'extent'
      )
    );
    expect(plan.message).toBe('Linear pattern added 3 linked circles.');
    // The last instance lies the extent from the source: steps of 12 / 3.
    expect(
      sketch()
        .objectIds.map(String)
        .slice(2)
        .map((id) => object(id))
    ).toEqual([
      { objectKind: 'circle', centerX: 0, centerY: 4, radius: 1 },
      { objectKind: 'circle', centerX: 0, centerY: 8, radius: 1 },
      { objectKind: 'circle', centerX: 0, centerY: 12, radius: 1 }
    ]);
    manager.undo();
    expect(sketch().objectIds).toHaveLength(2);
  });

  it('refuses a zero extent, and an extent too short for its steps, by name', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
      { objectKind: 'line', x1: 0, y1: -5, x2: 10, y2: -5 }
    ]);
    const plan = (extent: number, count: number) =>
      planSketchLinearPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        ids[1]!,
        extent,
        count,
        resolve,
        'extent'
      );
    expect(plan(0, 3)).toEqual({
      status: 'refuse',
      reason: 'A pattern extent must be a non-zero distance.'
    });
    // Steps of 3 overlap a line 4 long; steps of 4 just touch.
    expect(plan(6, 3)).toMatchObject({
      status: 'refuse',
      reason:
        'Some instances would overlap others. Use a longer extent or fewer instances, so each step is at least as long as the entity along the direction.'
    });
    expect(plan(8, 3)).toMatchObject({ status: 'commands' });
  });

  it('carries uniform circular instances round the pivot without turning them', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      { objectKind: 'line', x1: 9, y1: -1, x2: 11, y2: 1 }
    ]);
    const plan = commit(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        4,
        360,
        resolve,
        'uniform'
      )
    );
    expect(plan.message).toBe('Circular pattern added 3 linked lines.');
    // Each midpoint is the source's (10, 0) turned a quarter at a time; each
    // instance keeps the source's 45° direction and length.
    const copies = sketch().objectIds.map(String).slice(1);
    const expected = [
      [0, 10],
      [-10, 0],
      [0, -10]
    ];
    copies.forEach((id, index) => {
      const [mx, my] = expected[index]!;
      expectClose(object(id), {
        x1: mx! - 1,
        y1: my! - 1,
        x2: mx! + 1,
        y2: my! + 1
      });
    });
    // Moved without turning, a line stays parallel to its source as well as
    // equal to it.
    expect(kinds(sketch().constraints ?? [])).toEqual([
      'equal',
      'equal',
      'equal',
      'parallel',
      'parallel',
      'parallel'
    ]);
  });

  it('keeps a uniform arc instance in the source orientation', () => {
    const { manager, sketchId, ids, sketch, object, commit } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 10,
        centerY: 0,
        radius: 2,
        startAngleDeg: 0,
        endAngleDeg: 90
      }
    ]);
    commit(
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        2,
        180,
        resolve,
        'uniform'
      )
    );
    const copy = object(sketch().objectIds.map(String)[1]!);
    expectClose(copy, {
      centerX: -10,
      centerY: 0,
      radius: 2
    });
    // A rotated copy would start at 180°; a uniform one keeps 0°–90°.
    expect(copy).toMatchObject({ objectKind: 'arc' });
    const arc = copy as Extract<SketchObjectData, { objectKind: 'arc' }>;
    expect(arc.startAngleDeg).toBeCloseTo(0, 9);
    expect(arc.endAngleDeg).toBeCloseTo(90, 9);
    expect(kinds(sketch().constraints ?? [])).toEqual(['equal']);
  });

  it('refuses a uniform pattern of an entity anchored on the pivot', () => {
    const { manager, sketchId, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: -1, y1: -1, x2: 1, y2: 1 }
    ]);
    const plan = (orientation: 'rotate' | 'uniform') =>
      planSketchCircularPattern(
        manager.document,
        sketch(),
        sketchId,
        ids[0]!,
        { x: 0, y: 0 },
        4,
        360,
        resolve,
        orientation
      );
    expect(plan('uniform')).toEqual({
      status: 'refuse',
      reason:
        'That entity is centered on the pivot, so kept in its orientation every instance would land on it.'
    });
  });

  it('resolves the pivot from a circle centre or a snapped line end', () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 3, centerY: 4, radius: 1 },
      { objectKind: 'line', x1: 1, y1: 2, x2: 7, y2: 9 }
    ]);
    const pivot = (pick: string) =>
      resolvePatternPivot(manager.document, sketch(), pick, resolve);
    expect(pivot(ids[0]!)).toEqual({
      pivot: { x: 3, y: 4 },
      ref: { objectId: ids[0], point: 'center' }
    });
    expect(pivot(`${ids[1]!}#end`)).toEqual({
      pivot: { x: 7, y: 9 },
      ref: { objectId: ids[1], point: 'end' }
    });
    expect('error' in pivot(ids[1]!)).toBe(true);
  });
});

describe('modify tool picking', () => {
  function host(applied: { commands: AnyCommand[]; label: string }[]) {
    const log: string[] = [];
    const asked: string[] = [];
    const value: SketchEditHost = {
      setStatus: (message) => log.push(message),
      setError: () => {},
      setBusy: () => {},
      resolve,
      addPick: () => {},
      askValue: (kind, picks, label, initial, step) =>
        asked.push(
          `${kind} ${picks.length} ${label} ${initial} ${step?.unitKind} ${step?.values.join(',')}`
        ),
      disarm: () => log.push('disarm'),
      runOperation: () => Promise.reject(new Error('no kernel here')),
      solveSketch: () => Promise.reject(new Error('no kernel here')),
      commit: async (_sketchId, commands, label) => {
        applied.push({ commands, label });
        return true;
      },
      describeFailure: (_error, fallback) => fallback
    };
    return { host: value, log, asked };
  }

  it('arms a pattern over a selection: one pick, then the values, then one transaction', async () => {
    const { manager, ids, sketch, object } = sketchWith([
      { objectKind: 'line', x1: 0, y1: -3, x2: 10, y2: -3 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'circle', centerX: 0, centerY: 4, radius: 1 }
    ]);
    const [direction, a, b] = ids as [string, string, string];
    const applied: { commands: AnyCommand[]; label: string }[] = [];
    const { host: driver, log } = host(applied);
    const steps: unknown[] = [];
    driver.askValue = (_kind, picks, label, _initial, step) => {
      steps.push({ picks, label, sources: step?.sources });
    };
    const pending = {
      kind: 'linear-pattern' as const,
      picks: [],
      sources: [a, 'ent_gone', b]
    };
    // A click on nothing re-states the selection hint.
    advanceSketchEdit(driver, manager.document, sketch(), pending, null);
    expect(log.at(-1)).toBe(
      'Linear pattern: click a line for the direction to repeat 2 selected entities along. Then enter the spacing (or the extent) and the count.'
    );
    advanceSketchEdit(driver, manager.document, sketch(), pending, direction);
    // Only the entities still in the sketch ride along.
    expect(steps).toEqual([
      { picks: [a, direction], label: 'Pattern spacing', sources: [a, b] }
    ]);
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [a, direction],
      5,
      '5',
      { values: [], raws: [], sources: [a, b] }
    );
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [a, direction],
      2,
      '2',
      { values: [5], raws: ['5'], sources: [a, b] }
    );
    expect(applied).toHaveLength(1);
    expect(log.at(-1)).toBe(
      'Linear pattern added 2 linked entities from 2 selected.'
    );
    manager.execute(composeCommands('Linear pattern', applied[0]!.commands));
    expect(
      sketch()
        .objectIds.map(String)
        .slice(3)
        .map((id) => object(id))
    ).toEqual([
      { objectKind: 'circle', centerX: 5, centerY: 0, radius: 1 },
      { objectKind: 'circle', centerX: 5, centerY: 4, radius: 1 }
    ]);
  });

  it('lets a selected circle be the pivot the rest of the selection turns about', () => {
    // Review case: the circle is selected first, so it must not stand in
    // as the source pick that the pivot pick then repeats.
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 2 },
      { objectKind: 'line', x1: 6, y1: -1, x2: 8, y2: 1 }
    ]);
    const [hub, bar] = ids as [string, string];
    const applied: { commands: AnyCommand[]; label: string }[] = [];
    const { host: driver, log } = host(applied);
    const steps: unknown[] = [];
    driver.askValue = (_kind, picks, label, _initial, step) => {
      steps.push({ picks, label, sources: step?.sources });
    };
    advanceSketchEdit(
      driver,
      manager.document,
      sketch(),
      { kind: 'circular-pattern', picks: [], sources: [hub, bar] },
      hub
    );
    expect(log).toEqual([
      'Circular pattern: enter how many instances, the source included.'
    ]);
    expect(steps).toEqual([
      { picks: [bar, hub], label: 'Pattern count', sources: [hub, bar] }
    ]);
  });

  it('runs Trim at the click and needs no value', () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    ]);
    const pick = (at?: { x: number; y: number }) =>
      advanceSketchEditPick(
        manager.document,
        sketch(),
        'trim',
        [],
        ids[0]!,
        resolve,
        { at: at ?? null }
      );
    expect(pick()).toMatchObject({ status: 'hint' });
    expect(pick({ x: 5, y: 0 })).toEqual({ status: 'run', picks: [ids[0]] });
  });

  it('asks Mirror and Linear pattern for a line second, and lets a circular pivot snap to its own source', () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { objectKind: 'circle', centerX: 0, centerY: 5, radius: 1 }
    ]);
    const [line, circle] = ids as [string, string];
    const pick = (
      kind: 'mirror' | 'linear-pattern' | 'circular-pattern',
      existing: string[],
      objectId: string,
      snapPoint: { objectId: string; point: 'start' | 'end' } | null = null
    ) =>
      advanceSketchEditPick(
        manager.document,
        sketch(),
        kind,
        existing,
        objectId,
        resolve,
        { snapPoint }
      );
    expect(pick('mirror', [line], circle)).toEqual({
      status: 'refuse',
      reason: 'Mirror reflects about a line. Pick a line as the mirror.'
    });
    expect(pick('mirror', [circle], line)).toEqual({
      status: 'run',
      picks: [circle, line]
    });
    expect(pick('linear-pattern', [circle], line)).toMatchObject({
      status: 'value',
      label: 'Pattern spacing',
      unitKind: 'length',
      initial: 10
    });
    expect(pick('circular-pattern', [line], line)).toMatchObject({
      status: 'refuse'
    });
    expect(
      pick('circular-pattern', [line], line, { objectId: line, point: 'start' })
    ).toMatchObject({
      status: 'value',
      picks: [line, `${line}#start`],
      label: 'Pattern count',
      unitKind: 'count'
    });
  });

  it('takes a circular pivot from a centre snap that hit no curve', () => {
    const { manager, ids, sketch } = sketchWith([
      {
        objectKind: 'arc',
        centerX: 0,
        centerY: 0,
        radius: 5,
        startAngleDeg: 0,
        endAngleDeg: 90
      }
    ]);
    const arc = ids[0]!;
    expect(
      advanceSketchEditPick(
        manager.document,
        sketch(),
        'circular-pattern',
        [arc],
        null,
        resolve,
        { snapPoint: { objectId: arc, point: 'center' } }
      )
    ).toMatchObject({ status: 'value', picks: [arc, `${arc}#center`] });
  });

  it('prefers the active pivot snap over a curve the click also hit', () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 10, centerY: 0, radius: 1 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 },
      // A line through the hub's centre, under the same click.
      { objectKind: 'line', x1: -8, y1: 0, x2: 8, y2: 0 }
    ]);
    const [source, hub, line] = ids as [string, string, string];
    expect(
      advanceSketchEditPick(
        manager.document,
        sketch(),
        'circular-pattern',
        [source],
        line,
        resolve,
        { snapPoint: { objectId: hub, point: 'center' } }
      )
    ).toMatchObject({ status: 'value', picks: [source, `${hub}#center`] });
  });

  it('lets a line be its own linear-pattern direction', () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 }
    ]);
    const line = ids[0]!;
    expect(
      advanceSketchEditPick(
        manager.document,
        sketch(),
        'linear-pattern',
        [line],
        line,
        resolve
      )
    ).toMatchObject({ status: 'value', picks: [line, line], initial: 4 });
  });

  it('collects a pattern’s two values before committing one transaction', async () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 }
    ]);
    const applied: { commands: AnyCommand[]; label: string }[] = [];
    const { host: driver, asked, log } = host(applied);
    const picks = [ids[0]!, ids[1]!];
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      picks,
      6,
      '6',
      { values: [], raws: [] }
    );
    expect(asked).toEqual(['linear-pattern 2 Pattern count 3 count 6']);
    expect(applied).toEqual([]);
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      picks,
      4,
      '4',
      { values: [6], raws: ['6'] }
    );
    expect(applied).toHaveLength(1);
    expect(applied[0]!.label).toBe('Linear pattern');
    expect(log.at(-1)).toBe('Linear pattern added 3 linked circles.');
  });

  it('carries each pattern step’s typed text to the relation it writes', async () => {
    const { manager, ids, sketch } = sketchWith([
      { objectKind: 'circle', centerX: 4, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: -3, x2: 4, y2: -3 },
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 0.5 }
    ]);
    const [circle, line, pivot] = ids as [string, string, string];
    const layoutOf = (commands: AnyCommand[]) =>
      commands
        .filter((command) => command.kind === 'sketch.constraint.add')
        .map(
          (command) =>
            (command.payload as { constraint: SketchConstraintData }).constraint
        )
        .find((constraint) => constraint.constraintKind === 'pattern');
    // The keypad resolves the typed text; the relation keeps it. The stored
    // step is checked against the placed one, so its wrapper resolves too.
    const typed = (value: ParamValue) =>
      typeof value === 'number'
        ? value
        : { gap: 6, turn: 30, '(turn) / 2': 15 }[value];
    const applied: { commands: AnyCommand[]; label: string }[] = [];
    const { host: driver } = host(applied);
    driver.resolve = (value) =>
      typeof value === 'number' ? value : (typed(value) ?? Number(value));
    // Linear: spacing first, then the count.
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [circle, line],
      6,
      'gap',
      { values: [], raws: [] }
    );
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [circle, line],
      2,
      '2',
      { values: [6], raws: ['gap'] }
    );
    expect(layoutOf(applied[0]!.commands)).toMatchObject({
      layout: { kind: 'linear', spacing: 'gap' }
    });
    // Circular: the count first, then the total angle.
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'circular-pattern',
      [circle, pivot],
      30,
      'turn',
      { values: [3], raws: ['3'] }
    );
    expect(layoutOf(applied[1]!.commands)).toMatchObject({
      layout: { kind: 'circular', stepDeg: '(turn) / 2' }
    });
    // A plain numeral still stores the number it evaluated to.
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'circular-pattern',
      [circle, pivot],
      30,
      '30',
      { values: [3], raws: ['3'] }
    );
    const numeric = layoutOf(applied[2]!.commands);
    expect(numeric?.constraintKind === 'pattern' && numeric.layout).toEqual(
      expect.objectContaining({ kind: 'circular' })
    );
    const stepDeg =
      numeric?.constraintKind === 'pattern' &&
      numeric.layout.kind === 'circular'
        ? numeric.layout.stepDeg
        : null;
    expect(typeof stepDeg).toBe('number');
    expect(stepDeg as number).toBeCloseTo(15, 9);
  });

  it('reads the pattern setting when the picks complete and keeps it through the values', async () => {
    const { manager, ids, sketch, object } = sketchWith([
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: 1 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 }
    ]);
    const [circle, line] = ids as [string, string];
    const outcome = advanceSketchEditPick(
      manager.document,
      sketch(),
      'linear-pattern',
      [circle],
      line,
      resolve,
      { options: { join: 'miter', chain: true, patternSpacing: 'extent' } }
    );
    expect(outcome).toMatchObject({
      status: 'value',
      label: 'Pattern extent',
      initial: 4,
      pattern: { spacing: 'extent', orientation: 'rotate' }
    });
    // With no setting a pattern is step-spaced and rotated, as before.
    expect(
      advanceSketchEditPick(
        manager.document,
        sketch(),
        'circular-pattern',
        [circle],
        line,
        resolve,
        { snapPoint: { objectId: line, point: 'end' } }
      )
    ).toMatchObject({ pattern: { spacing: 'spacing', orientation: 'rotate' } });
    const applied: { commands: AnyCommand[]; label: string }[] = [];
    const { host: driver, asked } = host(applied);
    const pattern = { spacing: 'extent', orientation: 'rotate' } as const;
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [circle, line],
      8,
      '8',
      { values: [], raws: [], pattern }
    );
    expect(asked).toEqual(['linear-pattern 2 Pattern count 3 count 8']);
    await runSketchEdit(
      driver,
      manager.document,
      sketch(),
      'linear-pattern',
      [circle, line],
      3,
      '3',
      { values: [8], raws: ['8'], pattern }
    );
    expect(applied).toHaveLength(1);
    manager.execute(composeCommands('Linear pattern', applied[0]!.commands));
    expect(
      sketch()
        .objectIds.map(String)
        .slice(2)
        .map((id) => object(id))
    ).toEqual([
      { objectKind: 'circle', centerX: 4, centerY: 0, radius: 1 },
      { objectKind: 'circle', centerX: 8, centerY: 0, radius: 1 }
    ]);
  });
});
