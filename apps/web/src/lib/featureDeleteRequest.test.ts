import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addDatumCsys,
  addDatumPlane,
  createProjectDocument,
  deleteFeature,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { featureDeleteRequest } from './featureDeleteRequest';

const XY = { type: 'canonical', plane: 'XY', offset: 0 } as const;

function systemWithPlane() {
  const system = addDatumCsys(
    createProjectDocument('Frame', toUserId('user_delete_request')),
    { name: 'Three-point frame', definition: { kind: 'plane', source: XY } }
  );
  const plane = addDatumPlane(system.document, {
    name: 'Plane 1',
    definition: {
      kind: 'offset',
      source: {
        type: 'datum-csys',
        datumFeatureId: system.featureId,
        plane: 'XY'
      },
      offset: 3
    }
  });
  return { document: plane.document, systemId: system.featureId };
}

describe('featureDeleteRequest (#2338)', () => {
  it('refuses a coordinate system something reads instead of confirming it', () => {
    const { document, systemId } = systemWithPlane();
    const request = featureDeleteRequest(document, systemId, true);
    expect(request).toEqual({
      kind: 'refused',
      reason:
        'Cannot delete coordinate system "Three-point frame": Plane 1 uses it. Delete those or move them to another coordinate system first.'
    });
    // The words are the command's: the delete it stands in for refuses alike.
    expect(() => deleteFeature(document, { featureId: systemId })).toThrow(
      request.kind === 'refused' ? request.reason : ''
    );
    // Without the confirmation setting it is refused all the same.
    expect(featureDeleteRequest(document, systemId, false).kind).toBe(
      'refused'
    );
  });

  it('deletes a coordinate system nothing reads', () => {
    const system = addDatumCsys(
      createProjectDocument('Frame', toUserId('user_delete_request')),
      { name: 'Frame', definition: { kind: 'plane', source: XY } }
    );
    expect(
      featureDeleteRequest(system.document, system.featureId, true)
    ).toEqual({ kind: 'delete', dependentCount: 0 });
  });

  it('still confirms a load-bearing delete that can run', () => {
    const manager = new CommandManager(
      createProjectDocument('Plate', toUserId('user_delete_request'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Profile',
        plane: 'XY',
        offset: 0,
        object: {
          objectKind: 'rectangle',
          width: 40,
          height: 20,
          centerX: 0,
          centerY: 0
        }
      })
    );
    const sketchId = manager.document.sketchOrder[0]!;
    manager.execute(
      commandFactories.extrudeSketch({ name: 'Plate', sketchId, distance: 8 })
    );
    manager.execute(
      commandFactories.filletEdges({
        name: 'Round corners',
        targetBodyId: manager.document.bodyOrder[0]!,
        edgeHashes: [123],
        size: 1
      })
    );
    const plate = listFeaturesInOrder(manager.document).find(
      (feature) => feature.name === 'Plate'
    )!;
    const request = featureDeleteRequest(
      manager.document,
      plate.featureId,
      true
    );
    expect(request.kind).toBe('confirm');
    expect(request.kind === 'confirm' ? request.dependents : []).toContain(
      'Round corners'
    );
    expect(
      featureDeleteRequest(manager.document, plate.featureId, false)
    ).toMatchObject({ kind: 'delete' });
  });
});
