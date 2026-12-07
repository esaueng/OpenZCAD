import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';

/**
 * #2463, #2825: a Cylinder of radius `r` (5 in Narrow, the active row; 0
 * in Wide, where the Cylinder fails with “The radius must be greater than
 * zero”) beside an independent 40 × 40 × 2 Plate at z 30, and a part for
 * the Cylinder pinned to Wide. Shared by the exact-kernel test and the
 * browser test, so both export the same model.
 */
export function pinnedFailingRowModel(owner = 'user_pinned_failing_row'): {
  document: ProjectDocument;
  cylinder: BodyId;
  plate: BodyId;
} {
  let model = createProjectDocument('Cylinder beside plate', toUserId(owner));
  model = setParameter(model, { name: 'r', expression: '5' });
  model = addPrimitiveFeature(model, {
    name: 'Cylinder',
    bodyName: 'Cylinder',
    primitiveKind: 'cylinder',
    dimensions: { radius: 'r', height: 10 }
  });
  const cylinder = model.bodyOrder.at(-1)!;
  model = addPrimitiveFeature(model, {
    name: 'Plate',
    bodyName: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 40, depth: 2 }
  });
  const plate = model.bodyOrder.at(-1)!;
  model = transformBody(model, {
    name: 'Plate placement',
    targetBodyId: plate,
    translation: { x: 0, y: 0, z: 30 }
  }).document;
  const parameterId = listParameters(model).find(
    (entry) => entry.name === 'r'
  )!.parameterId;
  model = createConfigurations(model, { rowId: 'narrow', name: 'Narrow' });
  model = addConfigurationColumn(model, {
    column: { kind: 'parameter', parameterId }
  });
  model = addConfigurationRow(model, { rowId: 'wide', name: 'Wide' });
  model = setConfigurationCell(model, {
    rowId: 'wide',
    column: { kind: 'parameter', parameterId },
    value: '0'
  });
  let document = addAssemblyComponents(model, {
    components: [
      {
        componentId: 'c_cylinder',
        name: 'Cylinder part',
        bodyId: cylinder,
        grounded: true
      }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_cylinder',
    configurationId: 'wide'
  });
  return { document, cylinder, plate };
}

/** What every export of the model owes for the Cylinder, as STEP says it. */
export const PINNED_CYLINDER_NOTE =
  'Cylinder part not exported: “Cylinder” in Wide failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in that configuration to export it.';
