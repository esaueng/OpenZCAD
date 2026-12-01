import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchConstraint,
  addSketchFeature,
  createConfigurations,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  getNode,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  computeSketchRegions,
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type EntityId,
  type SketchConstraintData
} from '@openzcad/shared';
import { resolverFor } from './driven-sketches';

/**
 * A box `w` wide, and above it a sketch whose linked projection follows the
 * box's x = w edge. A construction line from a locked origin ends on that
 * edge's projected endpoint and is dimensioned `w`; a circle sits at the
 * line's end and is extruded. Rows Narrow (w 20) and Wide (w 32).
 *
 * With `lockCircle` the circle is also locked at x = 20, where Narrow has
 * it: the rebuild cannot solve the sketch against Wide's moved edge.
 */
export async function projectedEdgeDocument(
  adapter: ExactKernelAdapter,
  options: { lockCircle?: boolean } = {}
) {
  let document = setParameter(
    createProjectDocument('Projected edge', toUserId('user_projected_edge')),
    { name: 'w', expression: '20' }
  );
  document = addPrimitiveFeature(document, {
    name: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 'w', height: 10, depth: 5 }
  });
  const blockId = document.bodyOrder.at(-1)!;
  const derived = await adapter.syncDocument(document);
  const edge = (derived.bodyRepresentations[blockId]?.topology?.edges ?? [])
    .filter((candidate) => {
      const n = candidate.points.length;
      return (
        Math.abs(candidate.points[0]! - 20) < 1e-9 &&
        Math.abs(candidate.points[n - 3]! - 20) < 1e-9 &&
        Math.abs(candidate.points[2]! - 5) < 1e-9 &&
        Math.abs(candidate.points[n - 1]! - 5) < 1e-9
      );
    })
    .at(0);
  if (!edge?.reference) throw new Error('no x = w top edge');
  const plane = { type: 'canonical', plane: 'XY', offset: 8 } as const;
  const projected = projectEdgeToSketch(
    projectableCurveFromTopology(edge),
    frameForPlaneRef(plane, (value) => Number(value))
  );
  if (projected.status !== 'projected') throw new Error(projected.reason);
  const line = projected.data;
  if (line.objectKind !== 'line') throw new Error('not a line');
  const endAtOrigin = Math.abs(Number(line.y1)) < 1e-9 ? 'start' : 'end';
  const sketched = addSketchFeature(document, {
    name: 'Above',
    planeRef: plane,
    objects: [
      {
        ...line,
        construction: true,
        projection: {
          mode: 'linked',
          source: { bodyId: blockId, edgeReference: edge.reference }
        }
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 0, construction: true },
      { objectKind: 'circle', centerX: 20, centerY: 0, radius: 2 }
    ]
  });
  document = sketched.document;
  const [edgeId, armId, circleId] = findSketch(document, sketched.sketchId)!
    .objectIds as [EntityId, EntityId, EntityId];
  const constraints: SketchConstraintData[] = [
    {
      constraintKind: 'lock',
      point: { objectId: armId, point: 'start' },
      x: 0,
      y: 0
    },
    { constraintKind: 'horizontal', objectId: armId },
    {
      constraintKind: 'coincident',
      a: { objectId: armId, point: 'end' },
      b: { objectId: edgeId, point: endAtOrigin }
    },
    {
      constraintKind: 'coincident',
      a: { objectId: armId, point: 'end' },
      b: { objectId: circleId, point: 'center' }
    },
    { constraintKind: 'radius', objectId: circleId, value: 2 },
    {
      constraintKind: 'distance',
      a: { objectId: armId, point: 'start' },
      b: { objectId: armId, point: 'end' },
      value: 'w'
    }
  ];
  if (options.lockCircle)
    constraints.push({
      constraintKind: 'lock',
      point: { objectId: circleId, point: 'center' },
      x: 20,
      y: 0
    });
  for (const constraint of constraints)
    document = addSketchConstraint(document, {
      sketchId: sketched.sketchId,
      constraint
    }).document;
  const objects = findSketch(document, sketched.sketchId)!.objectIds.map(
    (id) => {
      const node = getNode(document, id);
      if (node?.kind !== 'sketch-object') throw new Error('no object');
      return { id: String(id), data: node.data };
    }
  );
  const region = computeSketchRegions(objects, (value) =>
    Number(resolverFor(document)(value))
  ).find(
    (candidate) =>
      candidate.sourceEntityIds.length === 1 &&
      String(candidate.sourceEntityIds[0]) === String(circleId)
  );
  if (!region) throw new Error('no circle region');
  const extruded = extrudeSketch(document, {
    name: 'Peg',
    sketchId: sketched.sketchId,
    distance: 3,
    profiles: [
      {
        profileId: region.profileId,
        regionFingerprint: region.regionFingerprint,
        samplePoint: region.samplePoint,
        sourceArea: region.area,
        sourceEntityIds: region.sourceEntityIds
      }
    ]
  });
  document = createConfigurations(extruded.document, {
    rowId: 'row_narrow',
    name: 'Narrow'
  });
  const column = {
    kind: 'parameter' as const,
    parameterId: listParameters(document).find((p) => p.name === 'w')!
      .parameterId
  };
  document = addConfigurationColumn(document, { column });
  document = addConfigurationRow(document, { rowId: 'row_wide', name: 'Wide' });
  document = setConfigurationCell(document, {
    rowId: 'row_wide',
    column,
    value: '32'
  });
  return {
    document,
    blockId,
    pegId: extruded.bodyId,
    sketchId: sketched.sketchId,
    circleId,
    edgeId
  };
}

/**
 * `projectedEdgeDocument` assembled: a Block part following the model and
 * a Peg part pinned to Wide.
 */
export async function pinnedPegDocument(
  adapter: ExactKernelAdapter,
  options: { lockCircle?: boolean } = {}
) {
  const fixture = await projectedEdgeDocument(adapter, options);
  let document = addAssemblyComponents(fixture.document, {
    components: [
      {
        componentId: 'c_block',
        name: 'Block',
        bodyId: fixture.blockId,
        grounded: true
      },
      {
        componentId: 'c_peg',
        name: 'Peg',
        bodyId: fixture.pegId,
        grounded: true
      }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_peg',
    configurationId: 'row_wide'
  });
  return { ...fixture, document };
}
