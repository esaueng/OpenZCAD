import { describe, expect, it } from 'vitest';
import type { SketchConstraintData, SketchObjectData } from '@openzcad/shared';
import {
  nearestSketchCurveSnap,
  sketchDragGrab,
  sketchDragRelation,
  sketchRelationStated
} from './dragRelations';
import { snapTargetsForObject } from './session';

const resolve = (value: unknown) => Number(value);

const objects: { id: string; data: SketchObjectData }[] = [
  { id: 'l1', data: { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 } },
  { id: 'l2', data: { objectKind: 'line', x1: 20, y1: 5, x2: 30, y2: 5 } },
  {
    id: 'c1',
    data: { objectKind: 'circle', centerX: 0, centerY: 20, radius: 5 }
  },
  {
    id: 'a1',
    data: {
      objectKind: 'arc',
      centerX: 40,
      centerY: 0,
      radius: 5,
      startAngleDeg: 0,
      endAngleDeg: 90
    }
  },
  { id: 'p1', data: { objectKind: 'point', x: 50, y: 50 } },
  {
    id: 'r1',
    data: {
      objectKind: 'rectangle',
      centerX: -20,
      centerY: -20,
      width: 4,
      height: 2
    }
  }
];

const snapOf = (id: string, index: number) =>
  snapTargetsForObject(
    objects.find((object) => object.id === id)!.data,
    resolve,
    id
  )[index]!;

describe('S07 drag relations', () => {
  it('reads the grabbed point from the entity’s own snap', () => {
    const line = objects[0]!.data;
    expect(sketchDragGrab(line, snapOf('l1', 0))).toBe('start');
    expect(sketchDragGrab(line, snapOf('l1', 1))).toBe('end');
    expect(sketchDragGrab(line, snapOf('l1', 2))).toBe('midpoint');
    // An arc's midpoint and a rectangle's corner have no relation of their own.
    expect(sketchDragGrab(objects[3]!.data, snapOf('a1', 2))).toBeNull();
    expect(sketchDragGrab(objects[5]!.data, snapOf('r1', 0))).toBeNull();
    expect(sketchDragGrab(objects[2]!.data, snapOf('c1', 0))).toBe('center');
    expect(sketchDragGrab(line, null)).toBeNull();
  });

  it('maps each snap to its relation', () => {
    expect(sketchDragRelation('l2', 'start', snapOf('l1', 1), objects)).toEqual(
      {
        kind: 'coincident',
        data: {
          constraintKind: 'coincident',
          a: { objectId: 'l1', point: 'end' },
          b: { objectId: 'l2', point: 'start' }
        }
      }
    );
    expect(
      sketchDragRelation('p1', 'center', snapOf('c1', 0), objects)?.data
    ).toEqual({
      constraintKind: 'coincident',
      a: { objectId: 'c1', point: 'center' },
      b: { objectId: 'p1', point: 'center' }
    });
    expect(sketchDragRelation('l2', 'end', snapOf('l1', 2), objects)).toEqual({
      kind: 'midpoint',
      data: {
        constraintKind: 'midpoint',
        point: { objectId: 'l2', point: 'end' },
        line: 'l1'
      }
    });
    // A circle's quadrant and a curve snap both hold the point on the curve.
    expect(
      sketchDragRelation('p1', 'center', snapOf('c1', 1), objects)?.data
    ).toEqual({
      constraintKind: 'point-on-object',
      point: { objectId: 'p1', point: 'center' },
      objectId: 'c1'
    });
    expect(
      sketchDragRelation(
        'p1',
        'center',
        { kind: 'on-curve', sourceId: 'a1' },
        objects
      )?.kind
    ).toBe('on-curve');
    // A line held by its midpoint takes the point it is dropped on.
    expect(
      sketchDragRelation('l2', 'midpoint', snapOf('p1', 0), objects)?.data
    ).toEqual({
      constraintKind: 'midpoint',
      point: { objectId: 'p1', point: 'center' },
      line: 'l2'
    });
  });

  it('relates nothing a relation cannot hold', () => {
    // A press between points, the entity's own snap, an arc's midpoint, a
    // rectangle's corner, a grid or origin snap, and a midpoint on a midpoint.
    expect(sketchDragRelation('l2', null, snapOf('l1', 0), objects)).toBeNull();
    expect(
      sketchDragRelation('l1', 'start', snapOf('l1', 1), objects)
    ).toBeNull();
    expect(
      sketchDragRelation('l2', 'start', snapOf('a1', 2), objects)
    ).toBeNull();
    expect(
      sketchDragRelation('l2', 'start', snapOf('r1', 0), objects)
    ).toBeNull();
    expect(
      sketchDragRelation('l2', 'start', { kind: 'origin' }, objects)
    ).toBeNull();
    expect(
      sketchDragRelation('l2', 'midpoint', snapOf('l1', 2), objects)
    ).toBeNull();
    expect(
      sketchDragRelation(
        'l2',
        'start',
        { kind: 'on-curve', sourceId: 'gone' },
        objects
      )
    ).toBeNull();
  });

  it('snaps a dragged point to the nearest curve within tolerance', () => {
    const none = new Set<string>();
    // Above the first line, between its ends.
    expect(
      nearestSketchCurveSnap({ x: 4, y: 0.3 }, objects, resolve, 0.5, none)
    ).toMatchObject({ kind: 'on-curve', sourceId: 'l1', x: 4, y: 0 });
    // Beyond a segment's end is not on it.
    expect(
      nearestSketchCurveSnap({ x: 10.4, y: 0.1 }, objects, resolve, 0.2, none)
    ).toBeNull();
    // On the circle, radially.
    const onCircle = nearestSketchCurveSnap(
      { x: 0, y: 25.3 },
      objects,
      resolve,
      0.5,
      none
    );
    expect(onCircle?.sourceId).toBe('c1');
    expect(onCircle?.x).toBeCloseTo(0, 12);
    expect(onCircle?.y).toBeCloseTo(25, 12);
    // Inside the arc's sweep, and outside it on its circle.
    expect(
      nearestSketchCurveSnap(
        { x: 40 + 5.2 * Math.SQRT1_2, y: 5.2 * Math.SQRT1_2 },
        objects,
        resolve,
        0.5,
        none
      )?.sourceId
    ).toBe('a1');
    expect(
      nearestSketchCurveSnap({ x: 40, y: -5.1 }, objects, resolve, 0.5, none)
    ).toBeNull();
    // The dragged entity never snaps to itself; the nearest curve wins.
    expect(
      nearestSketchCurveSnap(
        { x: 4, y: 0.3 },
        objects,
        resolve,
        0.5,
        new Set(['l1'])
      )
    ).toBeNull();
  });

  it('knows a relation the sketch already states, in either order', () => {
    const joined: SketchConstraintData = {
      constraintKind: 'coincident',
      a: { objectId: 'l1' as never, point: 'end' },
      b: { objectId: 'l2' as never, point: 'start' }
    };
    const constraints = [{ data: joined }];
    expect(
      sketchRelationStated(constraints, {
        constraintKind: 'coincident',
        a: joined.b,
        b: joined.a
      })
    ).toBe(true);
    expect(
      sketchRelationStated(constraints, {
        constraintKind: 'coincident',
        a: joined.a,
        b: { objectId: 'l2' as never, point: 'end' }
      })
    ).toBe(false);
    expect(
      sketchRelationStated(
        [
          {
            data: {
              constraintKind: 'midpoint',
              point: joined.b,
              line: 'l1' as never
            }
          }
        ],
        { constraintKind: 'midpoint', point: joined.b, line: 'l1' as never }
      )
    ).toBe(true);
    expect(
      sketchRelationStated(constraints, {
        constraintKind: 'point-on-object',
        point: joined.b,
        objectId: 'l1' as never
      })
    ).toBe(false);
  });
});
