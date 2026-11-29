import {
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchFeature,
  createConfigurations,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';

/**
 * A model whose configuration row "Broken" fails two features the active
 * row "Sound" builds: parameter `h` is 3 in Sound and 0 in Broken, and a
 * zero extrusion builds nothing.
 *
 * - Base: a box no feature touches. Sound in both rows.
 * - Stock, cut by "Pocket" (a slot `h` deep): in Broken the cut fails and
 *   the uncut Stock stands under the Pocket's result id.
 * - "Pad": a new body `h` tall. In Broken nothing is built for it.
 *
 * Shared by the exact-kernel test and the browser test, so both read the
 * same row.
 */
export function rowExportScopeModel(
  /** The project's owner: the signed-in user, where a session opens it. */
  owner = 'user_row_scope'
): {
  document: ProjectDocument;
  base: BodyId;
  /** The Pocket's result: the cut Stock, or the uncut one standing in. */
  pocket: BodyId;
  pad: BodyId;
} {
  let document = createProjectDocument('Row scope', toUserId(owner));
  document = setParameter(document, { name: 'h', expression: '3' });
  document = addPrimitiveFeature(document, {
    name: 'Base',
    bodyName: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 6, height: 6, depth: 6 }
  });
  const base = document.bodyOrder.at(-1)!;
  document = transformBody(document, {
    name: 'Base placement',
    targetBodyId: base,
    translation: { x: 0, y: 0, z: 40 }
  }).document;
  document = addPrimitiveFeature(document, {
    name: 'Stock',
    bodyName: 'Stock',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 6 }
  });
  const stock = document.bodyOrder.at(-1)!;
  // A slot across the Stock, wider than it is, about the XY plane.
  const slot = addSketchFeature(document, {
    name: 'Slot',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects: [
      { objectKind: 'rectangle', width: 4, height: 40, centerX: 0, centerY: 0 }
    ]
  });
  const pocket = extrudeSketch(slot.document, {
    name: 'Pocket',
    sketchId: slot.sketchId,
    distance: 'h',
    symmetric: true,
    operation: 'cut',
    targetBodyId: stock,
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(slot.document, slot.sketchId)!.objectIds
        ]
      }
    ]
  });
  const outline = addSketchFeature(pocket.document, {
    name: 'Pad outline',
    planeRef: { type: 'canonical', plane: 'XY', offset: 80 },
    objects: [
      { objectKind: 'rectangle', width: 4, height: 4, centerX: 0, centerY: 0 }
    ]
  });
  const pad = extrudeSketch(outline.document, {
    name: 'Pad',
    sketchId: outline.sketchId,
    distance: 'h',
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(outline.document, outline.sketchId)!.objectIds
        ]
      }
    ]
  });
  document = pad.document;
  const parameterId = listParameters(document).find(
    (entry) => entry.name === 'h'
  )!.parameterId;
  document = createConfigurations(document, { rowId: 'sound', name: 'Sound' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId }
  });
  document = addConfigurationRow(document, { rowId: 'broken', name: 'Broken' });
  document = setConfigurationCell(document, {
    rowId: 'broken',
    column: { kind: 'parameter', parameterId },
    value: '0'
  });
  return { document, base, pocket: pocket.bodyId, pad: pad.bodyId };
}
