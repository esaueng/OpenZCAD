import { describe, expect, it } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  addSketchFeature,
  createProjectDocument,
  findSketch
} from '@openzcad/document-core';
import {
  toUserId,
  toSketchReferenceAnnotationId,
  type SketchConstraintData,
  type SketchObjectData
} from '@openzcad/shared';
import {
  referenceLengthText,
  sketchDimensionAnnotations
} from './dimensionAnnotations';

function fixture(
  objects: SketchObjectData[],
  constraint: (ids: ReturnType<typeof findSketch> & {}) => SketchConstraintData
) {
  const added = addSketchFeature(
    createProjectDocument('Dimensions', toUserId('user_test')),
    {
      name: 'Sketch',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects
    }
  );
  const sketch = findSketch(added.document, added.sketchId)!;
  const doc = commandFactories
    .addSketchConstraint({
      sketchId: added.sketchId,
      constraint: constraint(sketch)
    })
    .apply(added.document);
  const constrained = findSketch(doc, added.sketchId)!;
  const entries = constrained.objectIds.map((id) => ({
    id,
    data: objects[constrained.objectIds.indexOf(id)]!
  }));
  return { entries, constraints: constrained.constraints! };
}
const resolve = (value: number | string) =>
  typeof value === 'number' ? value : value === 'length' ? 5 : undefined;
const line: SketchObjectData = {
  objectKind: 'line',
  x1: 0,
  y1: 0,
  x2: 3,
  y2: 4
};

describe('persistent sketch dimensions', () => {
  it.each(['horizontal', 'vertical'] as const)(
    'draws %s reference witnesses along the measured axis',
    (distanceMode) => {
      const objectId = 'ent_projected' as never;
      const [annotation] = sketchDimensionAnnotations(
        [{ id: objectId, data: line }],
        [],
        resolve,
        'mm',
        undefined,
        [
          {
            annotationId: toSketchReferenceAnnotationId('sref_projected'),
            data: {
              dimensionKind: 'distance',
              distanceMode,
              a: { objectId, point: 'start' },
              b: { objectId, point: 'end' }
            }
          }
        ]
      );
      const horizontal = distanceMode === 'horizontal';
      expect(annotation?.label).toBe(horizontal ? '(H 3 mm)' : '(V 4 mm)');
      expect(annotation?.distanceMode).toBe(distanceMode);
      const { start, end } = annotation!.span!;
      expect(horizontal ? start.y : start.x).toBe(horizontal ? end.y : end.x);
      expect(horizontal ? [start.x, end.x] : [start.y, end.y]).toEqual(
        horizontal ? [0, 3] : [0, 4]
      );
      expect(annotation!.lines.map((points) => points[0])).toEqual([
        { x: 0, y: 0 },
        { x: 3, y: 4 }
      ]);
    }
  );

  it('labels zero projected distance without a false Euclidean span', () => {
    const objectId = 'ent_zero' as never;
    const [annotation] = sketchDimensionAnnotations(
      [{ id: objectId, data: { ...line, x2: 0 } }],
      [],
      resolve,
      'mm',
      undefined,
      [
        {
          annotationId: toSketchReferenceAnnotationId('sref_zero'),
          data: {
            dimensionKind: 'distance',
            distanceMode: 'horizontal',
            a: { objectId, point: 'start' },
            b: { objectId, point: 'end' }
          }
        }
      ]
    );
    expect(annotation?.label).toBe('(H 0 mm)');
    expect(annotation?.span).toBeUndefined();
    expect(annotation?.lines).toHaveLength(2);
  });
  it('tags reference identities, measures current geometry and places an arc radius on the arc', () => {
    const arcId = 'ent_arc' as never;
    const lineId = 'ent_line' as never;
    const objects = [
      {
        id: lineId,
        data: { objectKind: 'line' as const, x1: 0, y1: 0, x2: 3, y2: 4 }
      },
      {
        id: arcId,
        data: {
          objectKind: 'arc' as const,
          centerX: 0,
          centerY: 0,
          radius: 'r',
          startAngleDeg: 180,
          endAngleDeg: 270
        }
      }
    ];
    const refs = [
      {
        annotationId: toSketchReferenceAnnotationId('sref_distance'),
        data: {
          dimensionKind: 'distance' as const,
          a: { objectId: lineId, point: 'start' as const },
          b: { objectId: lineId, point: 'end' as const }
        }
      },
      {
        annotationId: toSketchReferenceAnnotationId('sref_radius'),
        data: { dimensionKind: 'radius' as const, objectId: arcId }
      }
    ];
    const before = JSON.stringify(objects);
    const annotations = sketchDimensionAnnotations(
      objects,
      [],
      (value) =>
        value === 'r' ? 2 : typeof value === 'number' ? value : undefined,
      'mm',
      { sref_distance: { x: 1, y: 2 } },
      refs
    );
    expect(annotations).toHaveLength(2);
    expect(annotations[0]).toMatchObject({
      identity: { kind: 'reference', annotationId: 'sref_distance' },
      label: '(5 mm)',
      labelOffset: { x: 1, y: 2 }
    });
    expect(annotations[1]!.span!.end.x).toBeCloseTo(-Math.sqrt(2), 12);
    expect(annotations[1]!.span!.end.y).toBeCloseTo(-Math.sqrt(2), 12);
    const updated = sketchDimensionAnnotations(
      objects,
      [],
      (value) =>
        value === 'r' ? 4 : typeof value === 'number' ? value : undefined,
      'mm',
      undefined,
      refs
    );
    expect(updated[1]).toMatchObject({ id: 'sref_radius', label: '(R 4 mm)' });
    expect(JSON.stringify(objects)).toBe(before);
  });

  it('shows reference lengths in the chosen display unit and leaves driving labels alone', () => {
    const { entries, constraints } = fixture([line], (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 50.8
    }));
    const lineId = entries[0]!.id;
    const refs = [
      {
        annotationId: toSketchReferenceAnnotationId('sref_inches'),
        data: {
          dimensionKind: 'distance' as const,
          distanceMode: 'horizontal' as const,
          a: { objectId: lineId as never, point: 'start' as const },
          b: { objectId: lineId as never, point: 'end' as const }
        }
      }
    ];
    const resolve = (value: number | string) =>
      typeof value === 'number' ? value : undefined;
    const shown = (unit: 'document' | 'mm' | 'cm' | 'm' | 'inch') =>
      sketchDimensionAnnotations(
        entries,
        constraints,
        resolve,
        'mm',
        undefined,
        refs,
        [],
        unit
      ).map((annotation) => annotation.label);
    const driving = shown('document')[0]!;
    expect(shown('document')[1]).toMatch(/^\(H [\d.]+ mm\)$/);
    const millimetres = Number(/H ([\d.]+) mm/.exec(shown('document')[1]!)![1]);
    expect(shown('inch')).toEqual([
      driving,
      `(H ${referenceLengthText(millimetres, 'mm', 'inch')})`
    ]);
    expect(shown('mm')).toEqual(shown('document'));
    // Display only: 25.4 mm reads 1 in and 2.54 cm; the document is untouched.
    expect(referenceLengthText(25.4, 'mm', 'inch')).toBe('1 in');
    expect(referenceLengthText(25.4, 'mm', 'cm')).toBe('2.54 cm');
    expect(referenceLengthText(1, 'inch', 'mm')).toBe('25.4 mm');
    expect(referenceLengthText(1500, 'mm', 'm')).toBe('1.5 m');
    expect(referenceLengthText(3, 'inch', 'document')).toBe('3 in');
    // An unknown document unit is shown as it is, never converted.
    expect(referenceLengthText(3, 'furlong', 'mm')).toBe('3 furlong');
  });
  it('labels driving and following reference lengths in the display unit (I03)', () => {
    const { entries, constraints } = fixture([line], (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 50.8
    }));
    const lineId = entries[0]!.id;
    const refs = [
      {
        annotationId: toSketchReferenceAnnotationId('sref_display'),
        data: {
          dimensionKind: 'distance' as const,
          a: { objectId: lineId as never, point: 'start' as const },
          b: { objectId: lineId as never, point: 'end' as const }
        }
      }
    ];
    const labels = (
      displayUnits: 'mm' | 'inch' | undefined,
      reference: 'document' | 'cm' = 'document'
    ) =>
      sketchDimensionAnnotations(
        entries,
        constraints,
        (value) => (typeof value === 'number' ? value : undefined),
        'mm',
        undefined,
        refs,
        [],
        reference,
        displayUnits
      ).map((annotation) => annotation.label);
    // The stored 50.8 mm reads 2 in; the 3-4-5 line measures 5 mm.
    expect(labels('inch')).toEqual([
      '2 in',
      `(${referenceLengthText(5, 'mm', 'inch')})`
    ]);
    // A reference unit chosen in Settings still wins over the document's.
    expect(labels('inch', 'cm')[1]).toBe(
      `(${referenceLengthText(5, 'mm', 'cm')})`
    );
    // Shown in its own unit, or with none given, nothing changes.
    expect(labels('mm')).toEqual(labels(undefined));
    expect(labels(undefined)).toEqual(['50.8 mm', '(5 mm)']);
  });
  it('keeps a stored label offset as geometry and parameters change', () => {
    const { entries, constraints } = fixture([line], (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 5
    }));
    const id = String(constraints[0]!.constraintId);
    const [placed] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'mm',
      { [id]: { x: 2, y: -1 } }
    );
    expect(placed?.baseAnchor?.x).toBeCloseTo(0.9, 12);
    expect(placed?.baseAnchor?.y).toBeCloseTo(2.45, 12);
    expect(placed?.labelOffset).toEqual({ x: 2, y: -1 });
    expect(placed?.anchor?.x).toBeCloseTo(2.9, 12);
    expect(placed?.anchor?.y).toBeCloseTo(1.45, 12);

    const [afterParameterEdit] = sketchDimensionAnnotations(
      entries.map((entry) => ({
        ...entry,
        data: { ...entry.data, x2: 6, y2: 8 }
      })),
      constraints,
      resolve,
      'mm',
      { [id]: { x: 2, y: -1 } }
    );
    expect(afterParameterEdit?.labelOffset).toEqual({ x: 2, y: -1 });
    expect(afterParameterEdit?.anchor?.x).toBeCloseTo(3.8, 12);
    expect(afterParameterEdit?.anchor?.y).toBeCloseTo(3.9, 12);
  });

  it('uses a commanded constraint identity and a 3-4-5 span with in-plane witnesses', () => {
    const { entries, constraints } = fixture([line], (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 'length'
    }));
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'mm'
    );
    expect(annotation?.id).toBe(constraints[0]!.constraintId);
    expect(annotation?.label).toBe('length = 5 mm');
    expect(
      sketchDimensionAnnotations(
        entries,
        constraints,
        (value) => (value === 'length' ? 0.0001 : resolve(value)),
        'mm'
      )[0]?.label
    ).toBe('length = 1.000e-4 mm');

    expect(annotation?.span?.start.x).toBeCloseTo(-0.6, 12);
    expect(annotation?.span?.start.y).toBeCloseTo(0.45, 12);
    expect(annotation?.span?.end.x).toBeCloseTo(2.4, 12);
    expect(annotation?.span?.end.y).toBeCloseTo(4.45, 12);
    expect(annotation?.lines[0]?.[0]).toEqual({ x: 0, y: 0 });
    expect(annotation?.lines[1]?.[0]).toEqual({ x: 3, y: 4 });
    expect(
      sketchDimensionAnnotations(entries, constraints, () => undefined, 'mm')
    ).toEqual([]);
    expect(sketchDimensionAnnotations([], constraints, resolve, 'mm')).toEqual(
      []
    );
    expect(sketchDimensionAnnotations(entries, [], resolve, 'mm')).toEqual([]);
  });

  it('places the arc for directed perpendicular lines about their intersection', () => {
    const { entries, constraints } = fixture(
      [
        { objectKind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 },
        { objectKind: 'line', x1: 0, y1: -10, x2: 0, y2: 10 }
      ],
      (sketch) => ({
        constraintKind: 'angle',
        a: sketch.objectIds[0]!,
        b: sketch.objectIds[1]!,
        valueDeg: 90
      })
    );
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'in'
    );
    expect(annotation?.label).toBe('90°');
    expect(annotation?.lines[0]).toEqual([
      { x: 0, y: 0 },
      { x: 6, y: 0 }
    ]);
    expect(annotation?.anchor.x).toBeCloseTo(6 / Math.sqrt(2));
    expect(annotation?.anchor.y).toBeCloseTo(6 / Math.sqrt(2));
    expect(annotation?.span).toBeUndefined();
  });

  it('resolves arc endpoints and circle centers without inventing point identity', () => {
    const { entries, constraints } = fixture(
      [
        {
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 5,
          startAngleDeg: 0,
          endAngleDeg: 90
        },
        { objectKind: 'circle', centerX: 0, centerY: 10, radius: 2 }
      ],
      (sketch) => ({
        constraintKind: 'distance',
        a: { objectId: sketch.objectIds[0]!, point: 'end' },
        b: { objectId: sketch.objectIds[1]!, point: 'center' },
        value: 5
      })
    );
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'mm'
    );
    expect(annotation?.lines[0]?.[0]?.x).toBeCloseTo(0);
    expect(annotation?.lines[0]?.[0]?.y).toBeCloseTo(5);
    expect(annotation?.lines[1]?.[0]).toEqual({ x: 0, y: 10 });
    const invalid = constraints.map((entry) => ({
      ...entry,
      data: {
        ...entry.data,
        b: { objectId: entries[1]!.id, point: 'start' as const }
      } as SketchConstraintData
    }));
    expect(sketchDimensionAnnotations(entries, invalid, resolve, 'mm')).toEqual(
      []
    );
  });

  it('omits nonfinite and degenerate geometry instead of placing labels at the origin', () => {
    const { entries, constraints } = fixture([line], (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 5
    }));
    expect(
      sketchDimensionAnnotations(entries, constraints, () => NaN, 'mm')
    ).toEqual([]);
    expect(
      sketchDimensionAnnotations(
        [{ ...entries[0]!, data: { ...line, x2: 0, y2: 0 } }],
        constraints,
        resolve,
        'mm'
      )
    ).toEqual([]);
  });
  it('draws a circle radius from its center to its actual rim, while labeling the driving target', () => {
    const { entries, constraints } = fixture(
      [{ objectKind: 'circle', centerX: 10, centerY: 20, radius: 4 }],
      (sketch) => ({
        constraintKind: 'radius',
        objectId: sketch.objectIds[0]!,
        value: 'length'
      })
    );
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'in'
    );
    expect(annotation?.kind).toBe('radius');
    expect(annotation?.label).toBe('R length = 5 in');
    expect(annotation?.span?.start).toEqual({ x: 10, y: 20 });
    expect(annotation?.span?.end.x).toBeCloseTo(10 + 4 / Math.sqrt(2), 12);
    expect(annotation?.span?.end.y).toBeCloseTo(20 + 4 / Math.sqrt(2), 12);
    expect(annotation?.id).toBe(constraints[0]!.constraintId);
    expect(
      sketchDimensionAnnotations(entries, constraints, () => undefined, 'mm')
    ).toEqual([]);
    expect(sketchDimensionAnnotations([], constraints, resolve, 'mm')).toEqual(
      []
    );
  });

  it('draws a diameter across the circle through its center, labelled Ø with its expression', () => {
    const { entries, constraints } = fixture(
      [{ objectKind: 'circle', centerX: 10, centerY: 20, radius: 4 }],
      (sketch) => ({
        constraintKind: 'radius',
        objectId: sketch.objectIds[0]!,
        value: 'length',
        diameter: true
      })
    );
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'in'
    );
    expect(annotation?.kind).toBe('diameter');
    expect(annotation?.label).toBe('Ø length = 5 in');
    const h = 4 / Math.sqrt(2);
    expect(annotation?.span?.start.x).toBeCloseTo(10 - h, 12);
    expect(annotation?.span?.start.y).toBeCloseTo(20 - h, 12);
    expect(annotation?.span?.end.x).toBeCloseTo(10 + h, 12);
    expect(annotation?.span?.end.y).toBeCloseTo(20 + h, 12);
    expect(annotation?.identity).toEqual({
      kind: 'constraint',
      constraintId: constraints[0]!.constraintId
    });
  });

  it('places an arc radius on the counter-clockwise sweep across zero degrees', () => {
    const { entries, constraints } = fixture(
      [
        {
          objectKind: 'arc',
          centerX: 2,
          centerY: 3,
          radius: 5,
          startAngleDeg: 300,
          endAngleDeg: 60
        }
      ],
      (sketch) => ({
        constraintKind: 'radius',
        objectId: sketch.objectIds[0]!,
        value: 5
      })
    );
    const [annotation] = sketchDimensionAnnotations(
      entries,
      constraints,
      resolve,
      'mm'
    );
    expect(annotation?.span?.end.x).toBeCloseTo(7, 12);
    expect(annotation?.span?.end.y).toBeCloseTo(3, 12);
    for (const [startAngleDeg, endAngleDeg] of [
      [0, 0],
      [0, 720],
      [NaN, 60]
    ]) {
      expect(
        sketchDimensionAnnotations(
          [
            {
              ...entries[0]!,
              data: {
                objectKind: 'arc',
                centerX: 2,
                centerY: 3,
                radius: 5,
                startAngleDeg: startAngleDeg!,
                endAngleDeg: endAngleDeg!
              }
            }
          ],
          constraints,
          resolve,
          'mm'
        )
      ).toEqual([]);
    }
    expect(
      sketchDimensionAnnotations(
        [{ ...entries[0]!, data: line }],
        constraints,
        resolve,
        'mm'
      )
    ).toEqual([]);
  });
});

it('does not expose promotion-owned distances as editable driving labels', () => {
  const f = fixture(
    [{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }],
    (sketch) => ({
      constraintKind: 'distance',
      a: { objectId: sketch.objectIds[0]!, point: 'start' },
      b: { objectId: sketch.objectIds[0]!, point: 'end' },
      value: 10
    })
  );
  const owned = f.constraints.map((constraint) => ({
    ...constraint,
    origin: 'promotion-structure' as const,
    promotionId: 'spr_test'
  }));
  expect(sketchDimensionAnnotations(f.entries, owned, resolve, 'mm')).toEqual(
    []
  );
  expect(
    sketchDimensionAnnotations(f.entries, f.constraints, resolve, 'mm')
  ).toHaveLength(1);
  expect(owned).toHaveLength(1);
});
