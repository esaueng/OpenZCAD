import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  addSketchFeature,
  createProjectDocument,
  findSketch
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type EntityId,
  type SketchConstraintData,
  type SketchObjectData
} from '@openzcad/shared';
import {
  buildConstraint,
  CONSTRAINT_TOOL_SPECS,
  constraintPickKind,
  constraintReferencesObject,
  constraintToolsForObject,
  definedPointKey,
  describeConstraint,
  fullyDefinedIds,
  isSketchCollapse,
  measureDrivingDimension,
  planConstraintFromSelection,
  refusePick,
  residualConstraintObjectIds,
  sketchDefinedState,
  topResidualConstraints,
  unreferencedSnapRefusal,
  type PendingConstraintKind,
  type ConstraintPick
} from './constraints';
import { snapTargetsForObject } from './session';

function fixture() {
  const { document, sketchId } = addSketchFeature(
    createProjectDocument('Constraints', toUserId('user_sketch')),
    {
      name: 'Profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 2 },
        { objectKind: 'line', x1: 0, y1: 5, x2: 10, y2: 6 },
        { objectKind: 'circle', radius: 'r', centerX: 20, centerY: 0 },
        { objectKind: 'circle', radius: 3, centerX: 24, centerY: 4 },
        {
          objectKind: 'arc',
          radius: 2,
          centerX: 28,
          centerY: 0,
          startAngleDeg: 0,
          endAngleDeg: 90
        },
        {
          objectKind: 'rectangle',
          width: 4,
          height: 4,
          centerX: 30,
          centerY: 0
        }
      ]
    }
  );
  const sketch = findSketch(document, sketchId)!;
  const [lineA, lineB, circle, circleB, arc, rectangle] =
    sketch.objectIds as string[];
  return {
    document,
    sketch,
    lineA: lineA!,
    lineB: lineB!,
    circle: circle!,
    circleB: circleB!,
    arc: arc!,
    rectangle: rectangle!
  };
}

const object = (objectId: string): ConstraintPick => ({
  kind: 'object',
  objectId
});
const point = (
  objectId: string,
  pointName: 'start' | 'end' | 'center'
): ConstraintPick => ({ kind: 'point', objectId, point: pointName });

describe('sketch constraint picking', () => {
  it('enumerates the solver-ready constraints and driving dimensions', () => {
    expect(CONSTRAINT_TOOL_SPECS.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining([
        'perpendicular',
        'equal',
        'concentric',
        'midpoint',
        'distance',
        'angle',
        'symmetric',
        'point-on-object',
        'lock',
        'disconnect'
      ])
    );
    expect(CONSTRAINT_TOOL_SPECS).toHaveLength(16);
  });

  it('S07: symmetry takes two points and a separate axis line', () => {
    const { document, sketch, lineA, lineB, circle, arc } = fixture();
    expect(
      refusePick(document, sketch, 'symmetric', [], point(lineA, 'start'))
    ).toBeNull();
    expect(
      refusePick(document, sketch, 'symmetric', [], point(lineA, 'center'))
    ).toMatch(/start or end/);
    const two = [point(lineA, 'start'), point(circle, 'center')];
    expect(refusePick(document, sketch, 'symmetric', two, object(arc))).toMatch(
      /axis must be a line/
    );
    // An axis that owns one of the mirrored points is refused.
    expect(
      refusePick(document, sketch, 'symmetric', two, object(lineA))
    ).toMatch(/cannot be a line whose point/);
    const built = buildConstraint(document, sketch, 'symmetric', [
      ...two,
      object(lineB)
    ]);
    expect(built).toEqual({
      data: {
        constraintKind: 'symmetric',
        a: { objectId: lineA, point: 'start' },
        b: { objectId: circle, point: 'center' },
        axis: lineB
      }
    });
  });

  it('S07: symmetry also mirrors two whole entities of one kind', () => {
    const { document, sketch, lineA, lineB, circle, circleB, arc, rectangle } =
      fixture();
    // Nothing decides the first pick's kind; the first pick decides the
    // second's; the axis is always an object.
    expect(constraintPickKind('symmetric', [])).toBe('either');
    expect(constraintPickKind('symmetric', [object(circle)])).toBe('object');
    expect(constraintPickKind('symmetric', [point(lineA, 'end')])).toBe(
      'point'
    );
    expect(
      constraintPickKind('symmetric', [object(circle), object(circleB)])
    ).toBe('object');
    expect(refusePick(document, sketch, 'symmetric', [], object(circle))).toBe(
      null
    );
    expect(
      refusePick(document, sketch, 'symmetric', [], object(rectangle))
    ).toBe('Symmetric mirrors two lines, two circles or two arcs.');
    expect(
      refusePick(document, sketch, 'symmetric', [object(circle)], object(arc))
    ).toBe('Symmetric needs another circle to mirror the first.');
    // A point after an entity, or an entity after a point, is refused.
    expect(
      refusePick(
        document,
        sketch,
        'symmetric',
        [object(circle)],
        point(circleB, 'center')
      )
    ).toMatch(/not a point/);
    expect(
      refusePick(
        document,
        sketch,
        'symmetric',
        [point(lineA, 'start')],
        object(lineB)
      )
    ).toMatch(/not a whole object/);
    expect(
      refusePick(
        document,
        sketch,
        'symmetric',
        [object(lineA), object(lineB)],
        object(lineA)
      )
    ).toBe('That pick is already part of this constraint.');
    expect(
      buildConstraint(document, sketch, 'symmetric', [
        object(circle),
        object(circleB),
        object(lineA)
      ])
    ).toEqual({
      data: {
        constraintKind: 'symmetric',
        a: { objectId: circle, point: 'center' },
        b: { objectId: circleB, point: 'center' },
        axis: lineA
      },
      also: [{ constraintKind: 'equal', a: circle, b: circleB }]
    });
  });

  it('S07: an either step still names an unreferenced snap it cannot use', () => {
    const { document, sketch } = fixture();
    // The App shows this when an either step's click hits no entity.
    expect(
      unreferencedSnapRefusal(document, sketch, 'symmetric', { kind: 'origin' })
    ).toMatch(/^Symmetric can't use the sketch origin/);
  });

  it('S07: Lock takes a snap point or a whole line, circle or arc', () => {
    const { document, sketch, lineA, circle, arc, rectangle } = fixture();
    expect(constraintPickKind('lock', [])).toBe('either');
    expect(refusePick(document, sketch, 'lock', [], object(lineA))).toBeNull();
    expect(refusePick(document, sketch, 'lock', [], object(arc))).toBeNull();
    expect(refusePick(document, sketch, 'lock', [], object(rectangle))).toBe(
      'Lock holds a whole line, circle or arc; lock any other entity by its points.'
    );
    const resolve = (value: unknown) =>
      value === 'r' ? 1.5 : typeof value === 'number' ? value : undefined;
    expect(
      buildConstraint(
        document,
        sketch,
        'lock',
        [object(circle)],
        undefined,
        resolve
      )
    ).toEqual({
      data: {
        constraintKind: 'lock-entity',
        objectId: circle,
        at: [20, 0, 1.5]
      }
    });
    expect(
      buildConstraint(
        document,
        sketch,
        'lock',
        [object(arc)],
        undefined,
        resolve
      )
    ).toEqual({
      data: {
        constraintKind: 'lock-entity',
        objectId: arc,
        at: [28, 0, 2, 0, 90]
      }
    });
    // A radius that does not resolve cannot be recorded.
    expect(
      buildConstraint(
        document,
        sketch,
        'lock',
        [object(circle)],
        undefined,
        () => undefined
      )
    ).toEqual({
      error: 'Lock needs a line, circle or arc whose dimensions resolve.'
    });
    expect(
      describeConstraint(
        { constraintKind: 'lock-entity', objectId: lineA as EntityId, at: [] },
        () => 'Line 1'
      )
    ).toBe('Lock · Line 1');
    expect(
      constraintReferencesObject(
        { constraintKind: 'lock-entity', objectId: lineA as EntityId, at: [] },
        lineA
      )
    ).toBe(true);
  });

  it('S07: two mirrored lines pair the ends nearest their images', () => {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Pairs', toUserId('user_sketch')),
      {
        name: 'Pairs',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 },
          { objectKind: 'line', x1: 2, y1: 1, x2: 6, y2: 5 },
          { objectKind: 'line', x1: -2, y1: 1, x2: -6, y2: 5 },
          { objectKind: 'line', x1: -6, y1: 5, x2: -2, y2: 1 }
        ]
      }
    );
    const sketch = findSketch(document, sketchId)!;
    const [axis, a, same, reversed] = sketch.objectIds as string[];
    const resolve = (value: unknown) => Number(value);
    const pairs = (b: string) => {
      const built = buildConstraint(
        document,
        sketch,
        'symmetric',
        [object(a!), object(b), object(axis!)],
        undefined,
        resolve
      );
      if ('error' in built) throw new Error(built.error);
      return [built.data, ...(built.also ?? [])].map((data) =>
        data.constraintKind === 'symmetric'
          ? `${data.a.point}-${data.b.point}`
          : data.constraintKind
      );
    };
    expect(pairs(same!)).toEqual(['start-start', 'end-end']);
    expect(pairs(reversed!)).toEqual(['start-end', 'end-start']);
  });

  it('S05: names a pattern relation and every entity it holds', () => {
    const names: Record<string, string> = {
      c1: 'Circle 1',
      c2: 'Circle 2',
      c3: 'Circle 3',
      l1: 'Line 1',
      h: 'Hub'
    };
    const nameOf = (id: EntityId) => names[id] ?? 'entity';
    const linear: SketchConstraintData = {
      constraintKind: 'pattern',
      source: 'c1' as EntityId,
      instances: [
        { objectId: 'c2' as EntityId, step: 1 },
        { objectId: 'c3' as EntityId, step: 2 }
      ],
      layout: { kind: 'linear', direction: 'l1' as EntityId, spacing: 5 }
    };
    expect(describeConstraint(linear, nameOf)).toBe(
      'Linear pattern 5 · Circle 1 ×3 along Line 1'
    );
    const circular: SketchConstraintData = {
      ...linear,
      layout: {
        kind: 'circular',
        pivot: { objectId: 'h' as EntityId, point: 'center' },
        stepDeg: 90,
        orientation: 'uniform'
      }
    };
    expect(describeConstraint(circular, nameOf)).toBe(
      'Circular pattern 90° · Circle 1 ×3 about center of Hub, uniform'
    );
    for (const id of ['c1', 'c3', 'l1']) {
      expect(constraintReferencesObject(linear, id)).toBe(true);
    }
    expect(constraintReferencesObject(circular, 'h')).toBe(true);
    expect(constraintReferencesObject(circular, 'l1')).toBe(false);
  });

  it('S07: a point goes on a line, circle or arc, never on its own object', () => {
    const { document, sketch, lineA, lineB, circle, arc, rectangle } =
      fixture();
    const first = [point(lineA, 'end')];
    for (const target of [lineB, circle, arc])
      expect(
        refusePick(document, sketch, 'point-on-object', first, object(target))
      ).toBeNull();
    expect(
      refusePick(document, sketch, 'point-on-object', first, object(lineA))
    ).toMatch(/different objects/);
    expect(
      refusePick(document, sketch, 'point-on-object', first, object(rectangle))
    ).toMatch(/line, circle, arc or ellipse/);
  });

  it('I01: an ellipse joins by its centre and an open spline by its ends', () => {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Curves', toUserId('user_sketch')),
      {
        name: 'Curves',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
          {
            objectKind: 'ellipse',
            centerX: 0,
            centerY: 20,
            radiusX: 8,
            radiusY: 3,
            rotationDeg: 0
          },
          {
            objectKind: 'ellipse',
            centerX: 30,
            centerY: 20,
            radiusX: 8,
            radiusY: 3,
            rotationDeg: 0
          },
          {
            objectKind: 'spline',
            method: 'fit',
            points: [
              { x: 0, y: -10 },
              { x: 5, y: -4 },
              { x: 10, y: -10 }
            ]
          },
          {
            objectKind: 'spline',
            method: 'fit',
            closed: true,
            points: [
              { x: 40, y: 0 },
              { x: 50, y: 0 },
              { x: 45, y: 8 }
            ]
          }
        ]
      }
    );
    const sketch = findSketch(document, sketchId)!;
    const [edge, ellipse, ellipseB, open, closed] =
      sketch.objectIds as string[];
    const at = [point(edge!, 'start')];
    expect(
      refusePick(document, sketch, 'coincident', at, point(ellipse!, 'center'))
    ).toBeNull();
    expect(
      refusePick(document, sketch, 'lock', [], point(ellipse!, 'start'))
    ).toMatch(/only its center/);
    expect(
      refusePick(document, sketch, 'coincident', at, point(open!, 'end'))
    ).toBeNull();
    expect(
      refusePick(document, sketch, 'coincident', at, point(closed!, 'start'))
    ).toMatch(/closed spline has no end/);
    expect(
      refusePick(document, sketch, 'point-on-object', at, object(ellipse!))
    ).toBeNull();
    expect(
      refusePick(document, sketch, 'point-on-object', at, object(open!))
    ).toMatch(/line, circle, arc or ellipse/);
    expect(
      refusePick(document, sketch, 'equal', [object(ellipse!)], object(edge!))
    ).toMatch(/another ellipse/);
    expect(
      refusePick(
        document,
        sketch,
        'equal',
        [object(ellipse!)],
        object(ellipseB!)
      )
    ).toBeNull();
    expect(
      refusePick(document, sketch, 'concentric', [], object(ellipse!))
    ).toBeNull();
    expect(
      constraintToolsForObject('ellipse').map((spec) => spec.kind)
    ).toEqual(['equal', 'concentric']);
    expect(constraintToolsForObject('spline')).toEqual([]);
    expect(
      measureDrivingDimension(
        document,
        sketch,
        'distance',
        [point(ellipse!, 'center'), point(open!, 'end')],
        (value) => Number(value)
      )
    ).toEqual({ value: Math.hypot(10, 30) });
  });

  it('S07: lock records the resolved position and refuses without one', () => {
    const { document, sketch, circle } = fixture();
    expect(
      buildConstraint(document, sketch, 'lock', [point(circle, 'center')])
    ).toEqual({
      error: 'Lock needs a snap point with a resolvable position.'
    });
    expect(
      buildConstraint(
        document,
        sketch,
        'lock',
        [point(circle, 'center')],
        undefined,
        (value) => Number(value)
      )
    ).toEqual({
      data: {
        constraintKind: 'lock',
        point: { objectId: circle, point: 'center' },
        x: 20,
        y: 0
      }
    });
    expect(
      buildConstraint(document, sketch, 'disconnect', [point(circle, 'center')])
    ).toEqual({ error: 'Disconnect removes relations; it adds none.' });
  });

  it('accepts legal picks and refuses the wrong entity kinds', () => {
    const { document, sketch, lineA, circle, rectangle } = fixture();
    expect(refusePick(document, sketch, 'horizontal', [], object(lineA))).toBe(
      null
    );
    expect(
      refusePick(document, sketch, 'horizontal', [], object(circle))
    ).toMatch(/applies to lines/);
    expect(refusePick(document, sketch, 'radius', [], object(circle))).toBe(
      null
    );
    expect(
      refusePick(document, sketch, 'radius', [], object(rectangle))
    ).toMatch(/circles and arcs/);
    expect(
      refusePick(document, sketch, 'coincident', [], object(lineA))
    ).toMatch(/snap point/);
    expect(
      refusePick(document, sketch, 'coincident', [], point(lineA, 'start'))
    ).toBe(null);
    // A circle joins by its center only.
    expect(
      refusePick(document, sketch, 'coincident', [], point(circle, 'center'))
    ).toBe(null);
  });

  it('refuses duplicate picks and foreign objects', () => {
    const { document, sketch, lineA } = fixture();
    expect(
      refusePick(document, sketch, 'parallel', [object(lineA)], object(lineA))
    ).toMatch(/already part/);
    expect(
      refusePick(document, sketch, 'parallel', [], object('ent_nowhere'))
    ).toMatch(/not part of this sketch/);
  });

  it('builds each stage-1 constraint from completed picks', () => {
    const { document, sketch, lineA, lineB, circle, circleB } = fixture();
    expect(
      buildConstraint(document, sketch, 'horizontal', [object(lineA)])
    ).toEqual({
      data: { constraintKind: 'horizontal', objectId: lineA }
    });
    expect(
      buildConstraint(document, sketch, 'parallel', [
        object(lineA),
        object(lineB)
      ])
    ).toEqual({
      data: { constraintKind: 'parallel', a: lineA, b: lineB }
    });
    expect(
      buildConstraint(document, sketch, 'coincident', [
        point(lineA, 'end'),
        point(lineB, 'start')
      ])
    ).toEqual({
      data: {
        constraintKind: 'coincident',
        a: { objectId: lineA, point: 'end' },
        b: { objectId: lineB, point: 'start' }
      }
    });
    // The pinned radius keeps the object's stored value VERBATIM, so an
    // expression stays an expression.
    expect(
      buildConstraint(document, sketch, 'radius', [object(circle)])
    ).toEqual({
      data: { constraintKind: 'radius', objectId: circle, value: 'r' }
    });
    expect(
      buildConstraint(document, sketch, 'parallel', [object(lineA)])
    ).toEqual({ error: 'Parallel needs 2 pick(s).' });
    expect(
      buildConstraint(document, sketch, 'perpendicular', [
        object(lineA),
        object(lineB)
      ])
    ).toEqual({
      data: { constraintKind: 'perpendicular', a: lineA, b: lineB }
    });
    expect(
      buildConstraint(document, sketch, 'equal', [
        object(circle),
        object(circleB)
      ])
    ).toEqual({
      data: { constraintKind: 'equal', a: circle, b: circleB }
    });
    expect(
      buildConstraint(document, sketch, 'concentric', [
        object(circle),
        object(circleB)
      ])
    ).toEqual({
      data: { constraintKind: 'concentric', a: circle, b: circleB }
    });
    expect(
      buildConstraint(document, sketch, 'midpoint', [
        point(lineA, 'end'),
        object(lineB)
      ])
    ).toEqual({
      data: {
        constraintKind: 'midpoint',
        point: { objectId: lineA, point: 'end' },
        line: lineB
      }
    });
    expect(
      buildConstraint(
        document,
        sketch,
        'distance',
        [point(lineA, 'start'), point(lineB, 'end')],
        'span'
      )
    ).toEqual({
      data: {
        constraintKind: 'distance',
        a: { objectId: lineA, point: 'start' },
        b: { objectId: lineB, point: 'end' },
        value: 'span'
      }
    });
    expect(
      buildConstraint(
        document,
        sketch,
        'angle',
        [object(lineA), object(lineB)],
        45
      )
    ).toEqual({
      data: {
        constraintKind: 'angle',
        a: lineA,
        b: lineB,
        valueDeg: 45
      }
    });
    expect(
      buildConstraint(document, sketch, 'distance', [
        point(lineA, 'start'),
        point(lineB, 'end')
      ])
    ).toEqual({ error: 'Distance needs a driving value.' });
  });

  it('pins both sides of the new tools applicability boundaries', () => {
    const { document, sketch, lineA, lineB, circle, circleB, arc, rectangle } =
      fixture();

    expect(
      refusePick(document, sketch, 'perpendicular', [], object(lineA))
    ).toBe(null);
    expect(
      refusePick(document, sketch, 'perpendicular', [], object(circle))
    ).toMatch(/applies to lines/);

    expect(refusePick(document, sketch, 'equal', [], object(lineA))).toBe(null);
    expect(
      refusePick(document, sketch, 'equal', [object(lineA)], object(circle))
    ).toMatch(/another line/);
    expect(refusePick(document, sketch, 'equal', [], object(circle))).toBe(
      null
    );
    expect(
      refusePick(document, sketch, 'equal', [object(circle)], object(arc))
    ).toBe(null);
    expect(
      refusePick(document, sketch, 'equal', [], object(rectangle))
    ).toMatch(/two lines, two circles\/arcs or two ellipses/);

    expect(refusePick(document, sketch, 'concentric', [], object(circle))).toBe(
      null
    );
    expect(
      refusePick(
        document,
        sketch,
        'concentric',
        [object(circle)],
        object(circleB)
      )
    ).toBe(null);
    expect(
      refusePick(document, sketch, 'concentric', [], object(lineA))
    ).toMatch(/circles, arcs and ellipses/);

    expect(
      refusePick(document, sketch, 'midpoint', [], point(lineA, 'end'))
    ).toBe(null);
    expect(
      refusePick(
        document,
        sketch,
        'midpoint',
        [point(lineA, 'end')],
        object(lineB)
      )
    ).toBe(null);
    expect(
      refusePick(
        document,
        sketch,
        'midpoint',
        [point(lineA, 'end')],
        point(lineB, 'start')
      )
    ).toMatch(/Pick an object/);
    expect(
      refusePick(
        document,
        sketch,
        'midpoint',
        [point(lineA, 'end')],
        object(lineA)
      )
    ).toMatch(/different objects/);

    expect(
      refusePick(document, sketch, 'distance', [], point(lineA, 'start'))
    ).toBe(null);
    expect(
      refusePick(document, sketch, 'distance', [], point(circle, 'center'))
    ).toBe(null);
    expect(refusePick(document, sketch, 'distance', [], object(lineA))).toMatch(
      /snap point/
    );
    expect(
      refusePick(document, sketch, 'distance', [], point(lineA, 'center'))
    ).toMatch(/start or end/);
    expect(
      refusePick(document, sketch, 'distance', [], point(rectangle, 'center'))
    ).toMatch(/line and arc points/);

    expect(refusePick(document, sketch, 'angle', [], object(lineA))).toBe(null);
    expect(
      refusePick(document, sketch, 'angle', [object(lineA)], object(lineB))
    ).toBe(null);
    expect(refusePick(document, sketch, 'angle', [], object(circle))).toMatch(
      /applies to two lines/
    );
  });

  it('prefills dimensions from independent closed-form geometry', () => {
    const { document, sketch, lineA, lineB } = fixture();
    const resolve = (value: number | string) =>
      typeof value === 'number' ? value : value === 'r' ? 3 : undefined;
    expect(
      measureDrivingDimension(
        document,
        sketch,
        'distance',
        [point(lineA, 'start'), point(lineB, 'end')],
        resolve
      )
    ).toEqual({ value: Math.hypot(10, 6) });
    const angle = measureDrivingDimension(
      document,
      sketch,
      'angle',
      [object(lineA), object(lineB)],
      resolve
    );
    expect(angle).toHaveProperty('value');
    if ('value' in angle) {
      const a = Math.atan2(2, 10);
      const b = Math.atan2(1, 10);
      expect(angle.value).toBeCloseTo(Math.abs(((a - b) * 180) / Math.PI), 10);
    }
  });

  it('guides tangent to a line with a circle or arc, or two curves, in either order', () => {
    const { document, sketch, lineA, lineB, circle, rectangle } = fixture();
    expect(refusePick(document, sketch, 'tangent', [], object(lineA))).toBe(
      null
    );
    expect(refusePick(document, sketch, 'tangent', [], object(circle))).toBe(
      null
    );
    expect(refusePick(document, sketch, 'tangent', [], object(rectangle))).toBe(
      'Tangent applies to lines, circles and arcs.'
    );
    // The second pick must complete the pair, whichever side came first.
    expect(
      refusePick(document, sketch, 'tangent', [object(lineA)], object(lineB))
    ).toBe('Tangent needs a circle or arc with a line.');
    expect(
      refusePick(document, sketch, 'tangent', [object(circle)], object(circle))
    ).toMatch(/already part/);
    expect(
      refusePick(document, sketch, 'tangent', [object(circle)], object(lineA))
    ).toBe(null);
    expect(
      buildConstraint(document, sketch, 'tangent', [
        object(circle),
        object(lineA)
      ])
    ).toEqual({
      data: { constraintKind: 'tangent', a: circle, b: lineA }
    });
  });

  it('describes constraints with entity names', () => {
    const names: Record<string, string> = { a: 'Left edge', b: 'Right edge' };
    const nameOf = (objectId: EntityId) => names[String(objectId)] ?? 'entity';
    expect(
      describeConstraint(
        { constraintKind: 'parallel', a: 'a' as EntityId, b: 'b' as EntityId },
        nameOf
      )
    ).toBe('Parallel · Left edge ∥ Right edge');
    expect(
      describeConstraint(
        { constraintKind: 'radius', objectId: 'a' as EntityId, value: 12 },
        nameOf
      )
    ).toBe('Radius 12 · Left edge');
    expect(
      describeConstraint(
        {
          constraintKind: 'radius',
          objectId: 'a' as EntityId,
          value: 'bore',
          diameter: true
        },
        nameOf
      )
    ).toBe('Diameter bore · Left edge');
  });
});

async function solveWithConstraint(
  objects: SketchObjectData[],
  kind: PendingConstraintKind,
  picksFor: (ids: string[]) => ConstraintPick[],
  value?: number | string
) {
  const { document, sketchId } = addSketchFeature(
    createProjectDocument('Constraint oracle', toUserId('user_oracle')),
    {
      name: 'Oracle profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects
    }
  );
  const sketch = findSketch(document, sketchId)!;
  const ids = sketch.objectIds.map(String);
  const built = buildConstraint(document, sketch, kind, picksFor(ids), value);
  if ('error' in built) {
    throw new Error(built.error);
  }
  const command = commandFactories.addSketchConstraint({
    sketchId,
    constraint: built.data
  });
  command.validate(document);
  const constrained = command.apply(document);
  const adapter = await createExactKernelAdapter();
  try {
    return await adapter.solveSketch(constrained, sketchId);
  } finally {
    adapter.dispose();
  }
}

function solvedObject(
  outcome: Awaited<ReturnType<typeof solveWithConstraint>>,
  index: number
) {
  const object = outcome.objects[index];
  if (!object) {
    throw new Error(`Missing solved object ${index}.`);
  }
  return object;
}

describe('solver-ready constraint command oracles', () => {
  it('solves a driving point distance to the closed-form length', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'line', x1: 0, y1: 0, x2: 3, y2: 1 },
        { objectKind: 'line', x1: 4, y1: 6, x2: 9, y2: 8 }
      ],
      'distance',
      ([a, b]) => [point(a!, 'start'), point(b!, 'end')],
      12
    );
    const a = solvedObject(outcome, 0);
    const b = solvedObject(outcome, 1);
    if (a.kind !== 'line' || b.kind !== 'line') {
      throw new Error('Distance oracle expected two solved lines.');
    }
    expect(outcome.converged).toBe(true);
    expect(outcome.rolledBack).toBe(false);
    expect(Math.hypot(b.x2 - a.x1, b.y2 - a.y1)).toBeCloseTo(12, 8);
    expect([a.x1, a.y1, b.x2, b.y2]).not.toEqual([0, 0, 9, 8]);
  });

  it('solves a driving line angle to the requested degrees', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'line', x1: 0, y1: 0, x2: 8, y2: 1 },
        { objectKind: 'line', x1: 1, y1: 3, x2: 7, y2: 9 }
      ],
      'angle',
      ([a, b]) => [object(a!), object(b!)],
      60
    );
    const a = solvedObject(outcome, 0);
    const b = solvedObject(outcome, 1);
    if (a.kind !== 'line' || b.kind !== 'line') {
      throw new Error('Angle oracle expected two solved lines.');
    }
    const ax = a.x2 - a.x1;
    const ay = a.y2 - a.y1;
    const bx = b.x2 - b.x1;
    const by = b.y2 - b.y1;
    const cosine = Math.max(
      -1,
      Math.min(1, (ax * bx + ay * by) / Math.hypot(ax, ay) / Math.hypot(bx, by))
    );
    expect(outcome.converged).toBe(true);
    expect((Math.acos(cosine) * 180) / Math.PI).toBeCloseTo(60, 8);
    expect([a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2]).not.toEqual([
      0, 0, 8, 1, 1, 3, 7, 9
    ]);
  });

  it('binds a driving dimension to a named parameter', async () => {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Parameter dimension', toUserId('user_parameter')),
      {
        name: 'Parameter profile',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          { objectKind: 'line', x1: 0, y1: 0, x2: 2, y2: 0 },
          { objectKind: 'line', x1: 4, y1: 0, x2: 8, y2: 0 }
        ]
      }
    );
    const parameter = commandFactories.setParameter({
      name: 'span',
      expression: '15'
    });
    parameter.validate(document);
    const parameterized = parameter.apply(document);
    const sketch = findSketch(parameterized, sketchId)!;
    const [a, b] = sketch.objectIds;
    const dimension = commandFactories.addSketchConstraint({
      sketchId,
      constraint: {
        constraintKind: 'distance',
        a: { objectId: a!, point: 'start' },
        b: { objectId: b!, point: 'end' },
        value: 'span'
      }
    });
    dimension.validate(parameterized);
    const constrained = dimension.apply(parameterized);
    const adapter = await createExactKernelAdapter();
    try {
      const outcome = await adapter.solveSketch(constrained, sketchId);
      const first = solvedObject(outcome, 0);
      const second = solvedObject(outcome, 1);
      if (first.kind !== 'line' || second.kind !== 'line') {
        throw new Error('Parameter oracle expected two solved lines.');
      }
      expect(outcome.converged).toBe(true);
      expect(
        Math.hypot(second.x2 - first.x1, second.y2 - first.y1)
      ).toBeCloseTo(15, 8);

      const retarget = commandFactories.setParameter({
        name: 'span',
        expression: '6'
      });
      retarget.validate(constrained);
      const retargeted = retarget.apply(constrained);
      const updated = await adapter.solveSketch(retargeted, sketchId);
      const updatedFirst = solvedObject(updated, 0);
      const updatedSecond = solvedObject(updated, 1);
      if (updatedFirst.kind !== 'line' || updatedSecond.kind !== 'line') {
        throw new Error('Parameter retarget oracle expected two solved lines.');
      }
      expect(updated.converged).toBe(true);
      expect(
        Math.hypot(
          updatedSecond.x2 - updatedFirst.x1,
          updatedSecond.y2 - updatedFirst.y1
        )
      ).toBeCloseTo(6, 8);
    } finally {
      adapter.dispose();
    }
  });

  it('solves perpendicular lines to a right angle', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'line', x1: 0, y1: 0, x2: 8, y2: 1 },
        { objectKind: 'line', x1: 1, y1: 3, x2: 7, y2: 9 }
      ],
      'perpendicular',
      ([a, b]) => [object(a!), object(b!)]
    );
    const a = solvedObject(outcome, 0);
    const b = solvedObject(outcome, 1);
    expect(a.kind).toBe('line');
    expect(b.kind).toBe('line');
    if (a.kind !== 'line' || b.kind !== 'line') {
      return;
    }
    const ax = a.x2 - a.x1;
    const ay = a.y2 - a.y1;
    const bx = b.x2 - b.x1;
    const by = b.y2 - b.y1;
    const cosine =
      (ax * bx + ay * by) / Math.hypot(ax, ay) / Math.hypot(bx, by);
    expect(outcome.converged).toBe(true);
    expect(outcome.rolledBack).toBe(false);
    expect(Math.abs(cosine)).toBeLessThan(1e-8);
    expect([a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2]).not.toEqual([
      0, 0, 8, 1, 1, 3, 7, 9
    ]);
  });

  it('solves equal line length', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { objectKind: 'line', x1: 0, y1: 4, x2: 4, y2: 4 }
      ],
      'equal',
      ([a, b]) => [object(a!), object(b!)]
    );
    const a = solvedObject(outcome, 0);
    const b = solvedObject(outcome, 1);
    if (a.kind !== 'line' || b.kind !== 'line') {
      throw new Error('Equal-length oracle expected two solved lines.');
    }
    expect(outcome.converged).toBe(true);
    expect(Math.hypot(a.x2 - a.x1, a.y2 - a.y1)).toBeCloseTo(
      Math.hypot(b.x2 - b.x1, b.y2 - b.y1),
      8
    );
    expect(Math.hypot(b.x2 - b.x1, b.y2 - b.y1)).not.toBeCloseTo(4, 8);
  });

  it('solves circles to a shared center', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'circle', centerX: 0, centerY: 0, radius: 3 },
        { objectKind: 'circle', centerX: 8, centerY: 5, radius: 2 }
      ],
      'concentric',
      ([a, b]) => [object(a!), object(b!)]
    );
    const a = solvedObject(outcome, 0);
    const b = solvedObject(outcome, 1);
    if (a.kind !== 'circle' || b.kind !== 'circle') {
      throw new Error('Concentric oracle expected two solved circles.');
    }
    expect(outcome.converged).toBe(true);
    expect(a.centerX).toBeCloseTo(b.centerX, 9);
    expect(a.centerY).toBeCloseTo(b.centerY, 9);
    expect([a.centerX, a.centerY, b.centerX, b.centerY]).not.toEqual([
      0, 0, 8, 5
    ]);
  });

  it('solves a point onto another lines midpoint', async () => {
    const outcome = await solveWithConstraint(
      [
        { objectKind: 'line', x1: -3, y1: -2, x2: 2, y2: 8 },
        { objectKind: 'line', x1: 4, y1: 1, x2: 12, y2: 5 }
      ],
      'midpoint',
      ([pointLine, targetLine]) => [
        point(pointLine!, 'end'),
        object(targetLine!)
      ]
    );
    const pointLine = solvedObject(outcome, 0);
    const targetLine = solvedObject(outcome, 1);
    if (pointLine.kind !== 'line' || targetLine.kind !== 'line') {
      throw new Error('Midpoint oracle expected two solved lines.');
    }
    expect(outcome.converged).toBe(true);
    expect(pointLine.x2).toBeCloseTo((targetLine.x1 + targetLine.x2) / 2, 9);
    expect(pointLine.y2).toBeCloseTo((targetLine.y1 + targetLine.y2) / 2, 9);
    expect([pointLine.x2, pointLine.y2]).not.toEqual([2, 8]);
  });

  it('returns typed unsatisfied diagnostics for conflicting driving dimensions', async () => {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Constraint conflict', toUserId('user_conflict')),
      {
        name: 'Conflict profile',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
          { objectKind: 'line', x1: 8, y1: 0, x2: 10, y2: 0 }
        ]
      }
    );
    const [a, b] = findSketch(document, sketchId)!.objectIds;
    const first = commandFactories.addSketchConstraint({
      sketchId,
      constraint: {
        constraintKind: 'distance',
        a: { objectId: a!, point: 'start' },
        b: { objectId: b!, point: 'end' },
        value: 8
      }
    });
    first.validate(document);
    const onceConstrained = first.apply(document);
    const second = commandFactories.addSketchConstraint({
      sketchId,
      constraint: {
        constraintKind: 'distance',
        a: { objectId: a!, point: 'start' },
        b: { objectId: b!, point: 'end' },
        value: 12
      }
    });
    second.validate(onceConstrained);
    const conflicted = second.apply(onceConstrained);
    const adapter = await createExactKernelAdapter();
    try {
      const outcome = await adapter.solveSketch(conflicted, sketchId);
      expect(outcome.classification).toBe('unsatisfied');
      expect(outcome.converged).toBe(false);
      expect(outcome.rolledBack).toBe(true);
      expect(outcome.constraintResiduals).toHaveLength(2);
      expect(
        outcome.constraintResiduals.some(({ maxResidual }) => maxResidual > 1)
      ).toBe(true);
    } finally {
      adapter.dispose();
    }
  });
});

/**
 * What a refusal names, on the pinned kernel's own residuals: it meets two
 * directions at once by shrinking a line to a point, so the relation in the
 * way reads as satisfied and an innocent length takes all the strain.
 */
describe('what a refused relation is said to conflict with', () => {
  let adapter: Awaited<ReturnType<typeof createExactKernelAdapter>>;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 60_000);
  afterAll(() => adapter.dispose());

  const line = (x1: number, y1: number, x2: number, y2: number) => ({
    objectKind: 'line' as const,
    x1,
    y1,
    x2,
    y2
  });
  const circle = (centerX: number, radius: number) => ({
    objectKind: 'circle' as const,
    centerX,
    centerY: 0,
    radius
  });
  const length = (objectId: EntityId, value: number): SketchConstraintData => ({
    constraintKind: 'distance',
    a: { objectId, point: 'start' },
    b: { objectId, point: 'end' },
    value
  });
  const horizontal = (objectId: EntityId): SketchConstraintData => ({
    constraintKind: 'horizontal',
    objectId
  });
  const vertical = (objectId: EntityId): SketchConstraintData => ({
    constraintKind: 'vertical',
    objectId
  });

  async function culpritsOf(
    objects: SketchObjectData[],
    relations: (ids: EntityId[]) => SketchConstraintData[]
  ) {
    const added = addSketchFeature(
      createProjectDocument('Refusal', toUserId('user_refusal')),
      {
        name: 'Refusal',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects
      }
    );
    const { sketchId } = added;
    let document = added.document;
    for (const constraint of relations(
      findSketch(document, sketchId)!.objectIds
    )) {
      document = commandFactories
        .addSketchConstraint({ sketchId, constraint })
        .apply(document);
    }
    const sketch = findSketch(document, sketchId)!;
    const outcome = await adapter
      .solveSketch(document, sketchId)
      .catch((error: unknown) => {
        // The other way it refuses: with no outcome at all.
        expect(isSketchCollapse(error)).toBe(true);
        return null;
      });
    if (outcome) expect(outcome.converged).toBe(false);
    return topResidualConstraints(
      document,
      sketch,
      outcome?.constraintResiduals ?? [],
      2,
      new Set([String(sketch.constraints!.at(-1)!.constraintId)])
    );
  }

  it('names Horizontal for a refused Vertical, not the length beside it', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0)], ([a]) => [
        horizontal(a!),
        length(a!, 50),
        vertical(a!)
      ])
    ).toEqual(['Horizontal · Line']);
  });

  it('names it where the solver gives no residuals at all', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0)], ([a]) => [
        horizontal(a!),
        vertical(a!)
      ])
    ).toEqual(['Horizontal · Line']);
  });

  it('follows a direction through the lines that carry it', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0), line(0, 20, 40, 20)], ([a, b]) => [
        horizontal(a!),
        { constraintKind: 'parallel', a: a!, b: b! },
        length(a!, 50),
        length(b!, 40),
        vertical(b!)
      ])
    ).toEqual(['Parallel · Line 1 ∥ Line 2', 'Horizontal · Line 1']);
  });

  it('names Parallel for a refused Perpendicular', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0), line(0, 20, 50, 25)], ([a, b]) => [
        { constraintKind: 'parallel', a: a!, b: b! },
        length(a!, 50),
        length(b!, 40),
        { constraintKind: 'perpendicular', a: a!, b: b! }
      ])
    ).toEqual(['Parallel · Line 1 ∥ Line 2']);
  });

  it('names both directions a refused angle would change', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0), line(50, 0, 50, 30)], ([a, b]) => [
        horizontal(a!),
        vertical(b!),
        length(a!, 50),
        length(b!, 30),
        { constraintKind: 'angle', a: a!, b: b!, valueDeg: 60 }
      ])
    ).toEqual(['Horizontal · Line 1', 'Vertical · Line 2']);
  });

  it('names a relation on the same curves beside the worst dimension', async () => {
    const culprits = await culpritsOf(
      [circle(0, 10), circle(30, 20)],
      ([a, b]) => [
        { constraintKind: 'radius', objectId: a!, value: 10 },
        { constraintKind: 'radius', objectId: b!, value: 20 },
        { constraintKind: 'concentric', a: a!, b: b! },
        { constraintKind: 'tangent', a: a!, b: b!, side: 'external' }
      ]
    );
    expect(culprits).toEqual([
      expect.stringMatching(/^Radius/),
      expect.stringMatching(/^Concentric/)
    ]);
  });

  it('still names the length a refused length fights', async () => {
    expect(
      await culpritsOf([line(0, 0, 50, 0)], ([a]) => [
        horizontal(a!),
        length(a!, 50),
        length(a!, 60)
      ])
    ).toEqual([expect.stringMatching(/^Distance 50/)]);
  });
});

describe('constraints from the selection dock', () => {
  it('offers only the tools whose first pick is the selected object', () => {
    expect(constraintToolsForObject('line').map(({ kind }) => kind)).toEqual([
      'horizontal',
      'vertical',
      'parallel',
      'perpendicular',
      'equal',
      'tangent',
      'angle'
    ]);
    expect(constraintToolsForObject('circle').map(({ kind }) => kind)).toEqual([
      'equal',
      'tangent',
      'concentric',
      'radius'
    ]);
    expect(constraintToolsForObject('arc').map(({ kind }) => kind)).toEqual([
      'equal',
      'tangent',
      'concentric',
      'radius'
    ]);
    expect(constraintToolsForObject('rectangle')).toEqual([]);
    expect(constraintToolsForObject('text')).toEqual([]);
  });

  it('finishes a single-pick tool from the selection at once', () => {
    const { document, sketch, lineA } = fixture();
    const plan = planConstraintFromSelection(
      document,
      sketch,
      'horizontal',
      lineA
    );
    expect(plan).toEqual({
      action: 'add',
      label: 'Horizontal',
      data: { constraintKind: 'horizontal', objectId: lineA }
    });
  });

  it('arms a two-pick tool with the selection already taken as pick 1', () => {
    const { document, sketch, circle } = fixture();
    expect(
      planConstraintFromSelection(document, sketch, 'tangent', circle)
    ).toEqual({
      action: 'arm',
      label: 'Tangent',
      picks: 2,
      pick: { kind: 'object', objectId: circle }
    });
  });

  it("refuses with the rail's own reasons", () => {
    const { document, sketch, circle, lineA } = fixture();
    const horizontalCircle = planConstraintFromSelection(
      document,
      sketch,
      'horizontal',
      circle
    );
    expect(horizontalCircle.action).toBe('refuse');
    // Point-first tools never start from a whole-object selection.
    const midpoint = planConstraintFromSelection(
      document,
      sketch,
      'midpoint',
      lineA
    );
    expect(midpoint.action).toBe('refuse');
  });

  it('finds the constraints that mention an object, as a whole or by a point', () => {
    const { lineA, lineB, circle } = fixture();
    expect(
      constraintReferencesObject(
        { constraintKind: 'horizontal', objectId: lineA as EntityId },
        lineA
      )
    ).toBe(true);
    expect(
      constraintReferencesObject(
        {
          constraintKind: 'tangent',
          a: lineA as EntityId,
          b: circle as EntityId
        },
        circle
      )
    ).toBe(true);
    expect(
      constraintReferencesObject(
        {
          constraintKind: 'coincident',
          a: { objectId: lineA as EntityId, point: 'end' },
          b: { objectId: lineB as EntityId, point: 'start' }
        },
        lineB
      )
    ).toBe(true);
    expect(
      constraintReferencesObject(
        {
          constraintKind: 'midpoint',
          point: { objectId: circle as EntityId, point: 'center' },
          line: lineA as EntityId
        },
        lineB
      )
    ).toBe(false);
  });
});

describe('topResidualConstraints', () => {
  it('names the worst-residual constraints and skips unknown ids', () => {
    const { document, sketch, lineA, lineB } = fixture();
    const first = commandFactories.addSketchConstraint({
      sketchId: sketch.sketchId,
      constraint: {
        constraintKind: 'horizontal',
        objectId: lineA as EntityId
      }
    });
    const second = commandFactories.addSketchConstraint({
      sketchId: sketch.sketchId,
      constraint: { constraintKind: 'vertical', objectId: lineB as EntityId }
    });
    const withConstraints = second.apply(first.apply(document));
    const stored = findSketch(withConstraints, sketch.sketchId)!;
    const [idA, idB] = (stored.constraints ?? []).map((entry) =>
      String(entry.constraintId)
    );
    // Ghost ids never surface: unknown residuals are skipped BEFORE the
    // limit applies, so a stale entry cannot crowd out a real culprit.
    expect(
      topResidualConstraints(
        withConstraints,
        stored,
        [
          { constraintId: idB!, maxResidual: 9 },
          { constraintId: idA!, maxResidual: 1 },
          { constraintId: 'constraint_ghost', maxResidual: 99 }
        ],
        2
      )
    ).toEqual([
      expect.stringContaining('Vertical'),
      expect.stringContaining('Horizontal')
    ]);
    expect(
      topResidualConstraints(
        withConstraints,
        stored,
        [
          { constraintId: idB!, maxResidual: 9 },
          { constraintId: idA!, maxResidual: 1 }
        ],
        2
      )
    ).toEqual([
      expect.stringContaining('Vertical'),
      expect.stringContaining('Horizontal')
    ]);
    expect(
      topResidualConstraints(withConstraints, undefined, [
        { constraintId: idA!, maxResidual: 1 }
      ])
    ).toEqual([]);
  });

  it('highlights only entities named by measured residuals', () => {
    const { document, sketch, lineA, lineB } = fixture();
    const first = commandFactories.addSketchConstraint({
      sketchId: sketch.sketchId,
      constraint: {
        constraintKind: 'horizontal',
        objectId: lineA as EntityId
      }
    });
    const second = commandFactories.addSketchConstraint({
      sketchId: sketch.sketchId,
      constraint: { constraintKind: 'vertical', objectId: lineB as EntityId }
    });
    const withConstraints = second.apply(first.apply(document));
    const stored = findSketch(withConstraints, sketch.sketchId)!;
    const [idA, idB] = (stored.constraints ?? []).map((entry) =>
      String(entry.constraintId)
    );

    expect(
      residualConstraintObjectIds(stored, [
        { constraintId: idA!, maxResidual: 0 },
        { constraintId: idB!, maxResidual: 2 },
        { constraintId: 'ghost', maxResidual: 99 }
      ])
    ).toEqual([lineB]);
    expect(
      residualConstraintObjectIds(stored, [
        { constraintId: idA!, maxResidual: 1e-10 }
      ])
    ).toEqual([]);
    expect(
      residualConstraintObjectIds(stored, [
        { constraintId: idA!, maxResidual: 1e-9 }
      ])
    ).toEqual([lineA]);
  });
});

describe('sketchDefinedState', () => {
  const solved = (
    overrides: Partial<{
      classification:
        'solved' | 'underConstrained' | 'redundant' | 'unsatisfied';
      converged: boolean;
      rolledBack: boolean;
      dof: number;
    }> = {}
  ) => ({
    classification: overrides.classification ?? ('solved' as const),
    converged: overrides.converged ?? true,
    rolledBack: overrides.rolledBack ?? false,
    dof: {
      dof: overrides.dof ?? 0,
      rank: 4,
      numParams: 4,
      numEquations: 4
    }
  });

  it('reports unknown before any solve runs', () => {
    expect(sketchDefinedState(null)).toEqual({
      state: 'unknown',
      dof: null,
      fullyDefined: false
    });
    expect(sketchDefinedState(undefined)).toEqual({
      state: 'unknown',
      dof: null,
      fullyDefined: false
    });
  });

  it('calls a converged zero-DOF solved sketch fully defined', () => {
    expect(sketchDefinedState(solved())).toEqual({
      state: 'fully-defined',
      dof: 0,
      fullyDefined: true
    });
  });

  it('leaves under-constrained sketches in the normal style', () => {
    // The kernel reports one sketch-wide DOF scalar and no per-entity
    // freedom, so the state names the sketch without painting any entity
    // as under-defined.
    expect(sketchDefinedState(solved({ dof: 3 }))).toEqual({
      state: 'under-defined',
      dof: 3,
      fullyDefined: false
    });
    expect(
      sketchDefinedState(solved({ classification: 'underConstrained', dof: 2 }))
    ).toEqual({ state: 'under-defined', dof: 2, fullyDefined: false });
  });

  it('never calls a sketch with remaining freedom fully defined', () => {
    // Defensive: a `solved` label with DOF > 0 must not paint green.
    expect(sketchDefinedState(solved({ dof: 1 })).fullyDefined).toBe(false);
  });

  it('keeps rank redundancy unattributed instead of fully defined', () => {
    expect(sketchDefinedState(solved({ classification: 'redundant' }))).toEqual(
      { state: 'over-constrained', dof: 0, fullyDefined: false }
    );
  });

  it('treats failed solves as conflicts, never as defined', () => {
    for (const outcome of [
      solved({ classification: 'unsatisfied' }),
      solved({ converged: false }),
      solved({ rolledBack: true })
    ]) {
      expect(sketchDefinedState(outcome)).toMatchObject({
        state: 'conflict',
        fullyDefined: false
      });
    }
  });
});

describe('fullyDefinedIds', () => {
  it('paints every entity and point key, or nothing at all', () => {
    const { lineA, lineB } = (() => {
      const fixtureResult = fixture();
      return { lineA: fixtureResult.lineA, lineB: fixtureResult.lineB };
    })();
    const ids = [lineA, lineB, definedPointKey(lineA, 'start')];
    const defined = sketchDefinedState({
      classification: 'solved',
      converged: true,
      rolledBack: false,
      dof: { dof: 0, rank: 4, numParams: 4, numEquations: 4 }
    });
    expect(fullyDefinedIds(ids, defined)).toEqual(ids);
    // Anything weaker than proved fully-defined paints nothing: per-entity
    // under-defined claims would be guesses without solver evidence.
    const free = sketchDefinedState({
      classification: 'underConstrained',
      converged: true,
      rolledBack: false,
      dof: { dof: 2, rank: 2, numParams: 4, numEquations: 2 }
    });
    expect(fullyDefinedIds(ids, free)).toEqual([]);
    expect(fullyDefinedIds(ids, sketchDefinedState(null))).toEqual([]);
  });

  it('keys snap points as `objectId.point`', () => {
    expect(definedPointKey('ent_1', 'start')).toBe('ent_1.start');
    expect(definedPointKey('ent_1', 'center')).toBe('ent_1.center');
  });
});

describe('unreferencedSnapRefusal (UX-2)', () => {
  function legacyFixture() {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Legacy shapes', toUserId('user_sketch')),
      {
        name: 'Legacy',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'rectangle',
            width: 4,
            height: 2,
            centerX: 0,
            centerY: 0
          },
          {
            objectKind: 'polygon',
            sides: 6,
            radius: 3,
            centerX: 10,
            centerY: 0
          },
          {
            objectKind: 'text',
            text: 'A',
            fontFamily: 'open-sans',
            fontStyle: 'regular',
            size: 5,
            x: 20,
            y: 0
          },
          { objectKind: 'line', x1: 0, y1: 5, x2: 10, y2: 5 }
        ]
      }
    );
    const sketch = findSketch(document, sketchId)!;
    const [rectangle, polygon, text, line] = sketch.objectIds as string[];
    const targets = (objectId: string) => {
      const node = document.nodes[objectId as EntityId];
      if (node?.kind !== 'sketch-object') throw new Error('Missing object.');
      return snapTargetsForObject(
        node.data,
        (value) => Number(value),
        objectId
      );
    };
    return {
      document,
      sketch,
      rectangle: rectangle!,
      polygon: polygon!,
      text: text!,
      line: line!,
      targets
    };
  }

  it('names the parametric rectangle point the hover marker offered', () => {
    const { document, sketch, rectangle, targets } = legacyFixture();
    const snaps = targets(rectangle);
    // The precondition the refusal exists for: no rectangle snap carries a
    // constraint-schema point, so a point pick can never accept one.
    expect(snaps.every((snap) => snap.pointRef === undefined)).toBe(true);
    const corner = snaps.find((snap) => snap.kind === 'endpoint')!;
    expect(unreferencedSnapRefusal(document, sketch, 'distance', corner)).toBe(
      "Distance can't use this rectangle's corners: it is one parametric shape, not four lines. Redraw it with the Rectangle tool to pick its corners."
    );
    const center = snaps.find((snap) => snap.kind === 'center')!;
    expect(
      unreferencedSnapRefusal(document, sketch, 'coincident', center)
    ).toMatch(/^Coincident can't use this rectangle's center:/);
    const side = snaps.find((snap) => snap.kind === 'midpoint')!;
    expect(unreferencedSnapRefusal(document, sketch, 'lock', side)).toMatch(
      /^Lock can't use this rectangle's side midpoints:/
    );
  });

  it('names polygon centers and text origins', () => {
    const { document, sketch, polygon, text, targets } = legacyFixture();
    const [polygonCenter] = targets(polygon);
    expect(polygonCenter?.pointRef).toBeUndefined();
    expect(
      unreferencedSnapRefusal(document, sketch, 'distance', polygonCenter!)
    ).toMatch(/^Distance can't use this polygon's center: .*Polygon tool/);
    const [textOrigin] = targets(text);
    expect(textOrigin?.pointRef).toBeUndefined();
    expect(
      unreferencedSnapRefusal(document, sketch, 'symmetric', textOrigin!)
    ).toBe(
      "Symmetric can't use a text origin. Pick a line or arc endpoint, or a circle or arc center."
    );
  });

  it('names derived points and keeps the hint for snaps that name none', () => {
    const { document, sketch, line, targets } = legacyFixture();
    const lineSnaps = targets(line);
    // Line endpoints are addressable and never reach the refusal.
    expect(
      lineSnaps.filter((snap) => snap.pointRef).map((snap) => snap.pointRef)
    ).toEqual(['start', 'end']);
    const midpoint = lineSnaps.find((snap) => snap.kind === 'midpoint')!;
    expect(midpoint.pointRef).toBeUndefined();
    expect(
      unreferencedSnapRefusal(document, sketch, 'distance', midpoint)
    ).toBe(
      "Distance can't use a midpoint: it is not a stored sketch point. Pick a line or arc endpoint, or a circle or arc center."
    );
    expect(
      unreferencedSnapRefusal(document, sketch, 'distance', {
        kind: 'intersection'
      })
    ).toMatch(/^Distance can't use an intersection:/);
    expect(
      unreferencedSnapRefusal(document, sketch, 'point-on-object', {
        kind: 'origin'
      })
    ).toMatch(/^Point on curve can't use the sketch origin:/);
    for (const kind of ['grid', 'horizontal', 'vertical'] as const) {
      expect(
        unreferencedSnapRefusal(document, sketch, 'distance', { kind })
      ).toBeNull();
    }
  });
});
