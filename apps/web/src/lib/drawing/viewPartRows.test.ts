import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  transformBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  IDENTITY_PLACEMENT,
  drawingViewOrientationLabel,
  toUserId,
  type AssemblyComponent,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingView,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import { viewPartRowMismatches } from './viewPartRows';

/**
 * #2840: a view that draws a part in another configuration than the one the
 * assembly shows it in is named, where the sheet speaks of the assembly: an
 * exploded view, or any view on a sheet with a parts list or a balloon.
 */
const plate = 'body_plate' as BodyId;
const pin = 'body_pin' as BodyId;

/** Wide (active), Narrow and Third rows; the parts as `parts` pin them. */
function project(
  parts: Partial<Record<'plate' | 'pin', string | undefined>>
): ProjectDocument {
  let document = createConfigurations(
    createProjectDocument('Rig', toUserId('test')),
    { rowId: 'wide', name: 'Wide' }
  );
  document = addConfigurationRow(document, { rowId: 'narrow', name: 'Narrow' });
  document = addConfigurationRow(document, { rowId: 'third', name: 'Third' });
  const part = (
    id: string,
    name: string,
    bodyId: BodyId,
    rowId: string | undefined
  ): AssemblyComponent => ({
    id,
    name,
    bodyId,
    grounded: true,
    placement: IDENTITY_PLACEMENT,
    ...(rowId ? { configurationId: rowId } : {})
  });
  return {
    ...document,
    bodyOrder: [plate, pin],
    assembly: {
      components: [
        part('c_plate', 'Plate', plate, parts.plate),
        part('c_pin', 'Pin', pin, parts.pin),
        part('c_pin2', 'Pin 2', pin, parts.pin)
      ],
      joints: [],
      positions: [],
      studies: []
    }
  };
}

const front = (over: Partial<DrawingView> = {}): DrawingView => ({
  viewId: 'dvw_front' as DrawingViewId,
  orientation: 'front',
  bodyIds: [plate, pin],
  centerMm: { x: 100, y: 100 },
  hiddenLines: false,
  ...over
});

const list: DrawingAnnotation = {
  annotationId: 'dann_list' as DrawingAnnotationId,
  kind: 'bom-table',
  placementMm: { x: 20, y: 20 },
  columns: ['item', 'quantity', 'part']
};

function sheet(
  views: DrawingView[],
  annotations: DrawingAnnotation[] = [list]
): Pick<DrawingSheet, 'views' | 'annotations'> {
  return { views, annotations };
}

const mismatches = (
  document: ProjectDocument,
  on: Pick<DrawingSheet, 'views' | 'annotations'>
) => viewPartRowMismatches(on, document, drawingViewOrientationLabel);

describe('viewPartRowMismatches (#2840)', () => {
  it('names the parts a view draws in another row, and offers the row they agree on', () => {
    const found = mismatches(project({ pin: 'narrow' }), sheet([front()]));
    expect(found).toHaveLength(1);
    expect(found[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide.'
    );
    expect(found[0]!.offer).toEqual({
      baseViewId: 'dvw_front',
      rowId: 'narrow',
      rowName: 'Narrow'
    });
  });

  it('says a view whose pinned parts name different rows needs splitting, with no offer', () => {
    const found = mismatches(
      project({ plate: 'third', pin: 'narrow' }),
      sheet([front()])
    );
    expect(found[0]!.reason).toBe(
      'Front: Plate shows Third and Pin and Pin 2 show Narrow in the assembly; this view draws Wide. One view draws one configuration: split it into a view for each.'
    );
    expect(found[0]!.offer).toBeNull();
    // A pinned part already drawn in the view's row still disagrees.
    const one = mismatches(
      project({ plate: 'wide', pin: 'narrow' }),
      sheet([front()])
    );
    expect(one[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. One view draws one configuration: split it into a view for each.'
    );
    expect(one[0]!.offer).toBeNull();
  });

  it('names an exploded view on a sheet with no parts list, and offers nothing', () => {
    const found = mismatches(
      project({ pin: 'narrow' }),
      sheet([front({ exploded: true })], [])
    );
    expect(found.map((entry) => [entry.reason, entry.offer])).toEqual([
      [
        'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. An exploded view draws the active configuration only.',
        null
      ]
    ]);
  });

  it('says nothing of a plain view on a sheet with no parts list or balloon', () => {
    expect(
      mismatches(project({ pin: 'narrow' }), sheet([front()], []))
    ).toEqual([]);
  });

  it('counts a balloon as listing the parts', () => {
    const balloon: DrawingAnnotation = {
      annotationId: 'dann_b' as DrawingAnnotationId,
      kind: 'balloon',
      viewId: 'dvw_front' as DrawingViewId,
      leader: { bodyId: pin, hash: 1 },
      componentId: 'c_pin',
      placementMm: { x: 10, y: 10 }
    };
    expect(
      mismatches(project({ pin: 'narrow' }), sheet([front()], [balloon]))
    ).toHaveLength(1);
  });

  it('says nothing of a view drawn in its parts’ row, of unpinned parts, or of a row the table no longer holds', () => {
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ configurationId: 'narrow' })])
      )
    ).toEqual([]);
    // Pinned to the active row: drawn as the view draws it.
    expect(mismatches(project({ pin: 'wide' }), sheet([front()]))).toEqual([]);
    expect(mismatches(project({}), sheet([front()]))).toEqual([]);
    expect(mismatches(project({ pin: 'gone' }), sheet([front()]))).toEqual([]);
    // A view that draws only the plate does not draw the pinned pin.
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ bodyIds: [plate] })])
      )
    ).toEqual([]);
  });

  it('names a view drawn in a row its pinned parts do not show', () => {
    const found = mismatches(
      project({ pin: 'wide' }),
      sheet([front({ configurationId: 'narrow' })])
    );
    expect(found[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Wide in the assembly; this view draws Narrow.'
    );
    expect(found[0]!.offer?.rowId).toBe('wide');
  });

  it('names a view made from another by the row of its source, and offers to set that source', () => {
    const top = front({
      viewId: 'dvw_top' as DrawingViewId,
      orientation: 'top',
      parentViewId: 'dvw_front' as DrawingViewId
    });
    const found = mismatches(
      project({ pin: 'narrow' }),
      sheet([front({ bodyIds: [plate] }), top])
    );
    expect(found.map((entry) => entry.view.viewId)).toEqual(['dvw_top']);
    expect(found[0]!.offer?.baseViewId).toBe('dvw_front');
    // Its source drawn in Narrow: so is the view.
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ bodyIds: [plate], configurationId: 'narrow' }), top])
      )
    ).toEqual([]);
  });

  it('offers a row only when every view made from the same base view shows it (review)', () => {
    // Front draws the plate in Wide, as it shows; Top, folded from Front,
    // draws the pin, which shows Narrow. Drawing Front in Narrow would only
    // move the mismatch to the plate.
    const top = front({
      viewId: 'dvw_top' as DrawingViewId,
      orientation: 'top',
      bodyIds: [pin],
      parentViewId: 'dvw_front' as DrawingViewId
    });
    const found = mismatches(
      project({ plate: 'wide', pin: 'narrow' }),
      sheet([front({ bodyIds: [plate], configurationId: 'wide' }), top])
    );
    expect(found.map((entry) => [entry.view.viewId, entry.offer])).toEqual([
      ['dvw_top', null]
    ]);
    expect(found[0]!.reason).toBe(
      'Top: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. The views made from Front draw one configuration together: draw these parts in a view of their own.'
    );
  });

  it('reads a row this export substitutes as the active row (review)', () => {
    // Drawn in Narrow, but Narrow cannot be built and this export draws the
    // active Wide in its place: as the part shows.
    const document = project({ pin: 'wide' });
    const pinned = sheet([front({ configurationId: 'narrow' })]);
    expect(mismatches(document, pinned)).toHaveLength(1);
    expect(
      viewPartRowMismatches(pinned, document, drawingViewOrientationLabel, {
        substituted: new Set(['narrow'])
      })
    ).toEqual([]);
  });

  it('follows a part to the live body made from its own once that is consumed (review)', () => {
    let document = createProjectDocument('Rig', toUserId('test'));
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const [original] = document.bodyOrder as [BodyId];
    const remade = transformBody(document, {
      name: 'Move',
      targetBodyId: original,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      bodyName: 'Plate moved'
    });
    document = createConfigurations(remade.document, {
      rowId: 'wide',
      name: 'Wide'
    });
    document = addConfigurationRow(document, {
      rowId: 'narrow',
      name: 'Narrow'
    });
    document = addAssemblyComponents(document, {
      components: [
        {
          componentId: 'c_plate',
          name: 'Plate',
          bodyId: original,
          grounded: true
        }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_plate',
      configurationId: 'narrow'
    });
    const representation = (bodyId: BodyId, consumed: boolean) =>
      ({ bodyId, name: bodyId, consumed }) as unknown as BodyRepresentation;
    // The original is consumed: the part stands for the body made from it.
    document = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [original]: representation(original, true),
          [remade.bodyId]: representation(remade.bodyId, false)
        }
      }
    };
    const found = mismatches(
      document,
      sheet([front({ bodyIds: [remade.bodyId] })])
    );
    expect(found.map((entry) => entry.reason)).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Wide.'
    ]);
  });

  it('follows a part to the body its own row shows it as, or while that row is not built to any made from its own (re-check)', () => {
    let document = createProjectDocument('Rig', toUserId('test'));
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const [original] = document.bodyOrder as [BodyId];
    const made = transformBody(document, {
      name: 'Move',
      targetBodyId: original,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      bodyName: 'Plate moved'
    });
    document = createConfigurations(made.document, {
      rowId: 'wide',
      name: 'Wide'
    });
    document = addConfigurationRow(document, {
      rowId: 'narrow',
      name: 'Narrow'
    });
    document = addConfigurationRow(document, { rowId: 'third', name: 'Third' });
    document = addAssemblyComponents(document, {
      components: [
        {
          componentId: 'c_plate',
          name: 'Plate',
          bodyId: original,
          grounded: true
        }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_plate',
      configurationId: 'narrow'
    });
    // The active row builds neither body; a view on Third draws the one
    // made from the plate.
    const onThird = sheet([
      front({ bodyIds: [made.bodyId], configurationId: 'third' })
    ]);
    expect(mismatches(document, onThird).map((entry) => entry.reason)).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Third.'
    ]);
    // Narrow, once built, shows the plate as that body, though it is the
    // source of another part: Assemble draws it for Plate there.
    const ownPart = addAssemblyComponents(document, {
      components: [
        {
          componentId: 'c_moved',
          name: 'Moved',
          bodyId: made.bodyId,
          grounded: true
        }
      ]
    });
    const shows = (bodyId: BodyId) =>
      new Map([
        [
          'c_plate',
          { rowId: 'narrow', rowName: 'Narrow', bodyId, document: ownPart }
        ]
      ]);
    const withRows = (bodyId: BodyId) =>
      viewPartRowMismatches(onThird, ownPart, drawingViewOrientationLabel, {
        rowParts: shows(bodyId)
      });
    expect(withRows(made.bodyId).map((entry) => entry.reason)).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Third.'
    ]);
    // Narrow shows the plate as its own body: the other body is Moved's.
    expect(withRows(original)).toEqual([]);
    // Until Narrow is built, any body made from the plate's may be it.
    expect(mismatches(ownPart, onThird)).toHaveLength(1);
  });

  it('searches past a body the part resolves to in the active row while its own row is not built (third re-check)', () => {
    let document = createProjectDocument('Rig', toUserId('test'));
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const [a] = document.bodyOrder as [BodyId];
    const toB = transformBody(document, {
      name: 'Move',
      targetBodyId: a,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      bodyName: 'B'
    });
    const toC = transformBody(toB.document, {
      name: 'Move again',
      targetBodyId: toB.bodyId,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      bodyName: 'C'
    });
    document = createConfigurations(toC.document, {
      rowId: 'wide',
      name: 'Wide'
    });
    document = addConfigurationRow(document, {
      rowId: 'narrow',
      name: 'Narrow'
    });
    document = addConfigurationRow(document, { rowId: 'third', name: 'Third' });
    document = addAssemblyComponents(document, {
      components: [
        { componentId: 'c_plate', name: 'Plate', bodyId: a, grounded: true }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_plate',
      configurationId: 'narrow'
    });
    const representation = (bodyId: BodyId, consumed: boolean) =>
      ({ bodyId, name: bodyId, consumed }) as unknown as BodyRepresentation;
    // Wide builds A consumed into B: the part resolves to B there.
    document = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [a]: representation(a, true),
          [toB.bodyId]: representation(toB.bodyId, false)
        }
      }
    };
    const found = mismatches(
      document,
      sheet([front({ bodyIds: [toC.bodyId], configurationId: 'third' })])
    );
    expect(found.map((entry) => entry.reason)).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Third.'
    ]);
  });

  it('resolves a part by the bodies a kept drawing drew, where given (third re-check)', () => {
    let document = createProjectDocument('Rig', toUserId('test'));
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const [a] = document.bodyOrder as [BodyId];
    const toB = transformBody(document, {
      name: 'Move',
      targetBodyId: a,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      bodyName: 'B'
    });
    document = createConfigurations(toB.document, {
      rowId: 'wide',
      name: 'Wide'
    });
    document = addConfigurationRow(document, {
      rowId: 'narrow',
      name: 'Narrow'
    });
    document = addAssemblyComponents(document, {
      components: [
        { componentId: 'c_plate', name: 'Plate', bodyId: a, grounded: true }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_plate',
      configurationId: 'narrow'
    });
    // The model now builds A alone; the kept Wide drawing drew A consumed
    // into B. Narrow shows the plate as A.
    document = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [a]: { bodyId: a, consumed: false } as unknown as BodyRepresentation
        }
      }
    };
    const rowParts = new Map([
      ['c_plate', { rowId: 'narrow', rowName: 'Narrow', bodyId: a, document }]
    ]);
    const onWide = sheet([front({ bodyIds: [toB.bodyId] })]);
    expect(
      viewPartRowMismatches(onWide, document, drawingViewOrientationLabel, {
        rowParts
      })
    ).toEqual([]);
    expect(
      viewPartRowMismatches(onWide, document, drawingViewOrientationLabel, {
        rowParts,
        bodies: { [a]: { consumed: true }, [toB.bodyId]: { consumed: false } }
      }).map((entry) => entry.reason)
    ).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Wide.'
    ]);
  });
});
