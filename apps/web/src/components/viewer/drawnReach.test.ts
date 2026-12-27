import { buildLinearHandle, buildMoveGizmoParts } from '@openzcad/viewport';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { drawnScreenReach } from './drawnReach';

/** Looks level along +Y at a canvas 10 px per unit, its middle at y 400. */
function level() {
  const camera = new THREE.OrthographicCamera(-20, 20, 40, -40, 0.1, 200);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -100, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { camera, canvas: { top: 0, height: 800 } };
}

describe('drawnScreenReach', () => {
  it('measures a length handle by its arrow, not the volume that takes a press', () => {
    const { camera, canvas } = level();
    const rig = buildLinearHandle({
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
      value: 10
    });
    rig.group.scale.setScalar(5);
    const reach = drawnScreenReach([rig.group], camera, canvas)!;
    // The cone is 0.36 long at a scale of 5, centred on the tip at z 10.
    expect(reach.top).toBeCloseTo(400 - 100 - 9, 3);
    expect(reach.bottom).toBeCloseTo(400 - 100 + 9, 3);
    // Its press sphere reaches three times as far.
    const box = new THREE.Box3().setFromObject(rig.group);
    expect((box.max.z - box.min.z) * 10).toBeGreaterThan(50);
    rig.dispose();
  });

  it('measures the move gizmo with its arrows and rings', () => {
    const { camera, canvas } = level();
    const gizmo = new THREE.Group();
    gizmo.add(...buildMoveGizmoParts(10));
    const reach = drawnScreenReach([gizmo], camera, canvas)!;
    // Up to the Z arrow's tip (1.08 + half its 0.22 head), down to a ring.
    expect(reach.top).toBeCloseTo(400 - 119, 0);
    expect(reach.bottom).toBeCloseTo(400 + 87, 0);
  });

  it('counts nothing for a group that is hidden or empty', () => {
    const { camera, canvas } = level();
    const gizmo = new THREE.Group();
    expect(drawnScreenReach([gizmo], camera, canvas)).toBeNull();
    gizmo.add(...buildMoveGizmoParts(10));
    gizmo.visible = false;
    expect(drawnScreenReach([gizmo], camera, canvas)).toBeNull();
  });
});
