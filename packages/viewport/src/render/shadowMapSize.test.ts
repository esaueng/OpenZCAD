import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SHADOW_KEY_DIRECTION,
  createShadowCatcher,
  fitShadowRig,
  tuneShadowFrustum
} from './scene';

describe('tuneShadowFrustum', () => {
  it('keeps the tuned 3072 map by default and takes a smaller one when asked', () => {
    const desktop = new THREE.DirectionalLight();
    tuneShadowFrustum(desktop, 50);
    expect(desktop.shadow.mapSize.toArray()).toEqual([3072, 3072]);

    const touch = new THREE.DirectionalLight();
    tuneShadowFrustum(touch, 50, 2048);
    expect(touch.shadow.mapSize.toArray()).toEqual([2048, 2048]);
    // The frustum does not depend on the map size.
    expect(touch.shadow.camera.right).toBe(desktop.shadow.camera.right);
  });
});

describe('fitShadowRig', () => {
  function rig(min: [number, number, number], max: [number, number, number]) {
    const light = new THREE.DirectionalLight();
    const catcher = createShadowCatcher();
    fitShadowRig(
      light,
      catcher,
      new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)),
      3072
    );
    return { light, catcher };
  }

  it('fits a part in metres exactly as the same part in millimetres, scaled', () => {
    // A 0.3 m fixture is 0.3 world units in a metre document. The rig used
    // to floor its frustum at 40 units and sit its catcher 0.05 below the
    // grid with a 0.02 normal bias: a shadow a few texels wide, 5 cm under
    // the part and offset from it.
    const mm = rig([-150, -100, 0], [150, 100, 300]);
    const m = rig([-0.15, -0.1, 0], [0.15, 0.1, 0.3]);
    const scale = 1000;
    const { camera: mmCamera } = mm.light.shadow;
    const { camera: mCamera } = m.light.shadow;
    for (const key of [
      'left',
      'right',
      'top',
      'bottom',
      'near',
      'far'
    ] as const) {
      expect(mCamera[key] * scale).toBeCloseTo(mmCamera[key], 6);
    }
    expect(m.light.shadow.normalBias * scale).toBeCloseTo(
      mm.light.shadow.normalBias,
      9
    );
    expect(m.light.shadow.bias).toBe(mm.light.shadow.bias);
    expect(
      m.light.position
        .clone()
        .multiplyScalar(scale)
        .distanceTo(mm.light.position)
    ).toBeCloseTo(0, 6);
    expect(m.catcher.position.z * scale).toBeCloseTo(mm.catcher.position.z, 9);
  });

  it('keeps the millimetre tuning for a part of the size it was tuned on', () => {
    // A ~60 mm part: the ratios reproduce the constants the rig held before.
    const { light, catcher } = rig([-60, -60, 0], [60, 60, 120]);
    const extent = light.shadow.camera.right;
    expect(extent).toBeCloseTo(96, 6);
    expect(light.shadow.normalBias).toBeCloseTo(0.0192, 6);
    expect(catcher.position.z).toBeCloseTo(-0.048, 6);
    // The light stands where it did: about 194 units out along its direction.
    const center = new THREE.Vector3(0, 0, 60);
    expect(light.position.distanceTo(center)).toBeCloseTo(192, 6);
    expect(
      light.position
        .clone()
        .sub(center)
        .normalize()
        .angleTo(new THREE.Vector3(90, -100, 140).normalize())
    ).toBeCloseTo(0, 6);
    expect(light.target.position.toArray()).toEqual(center.toArray());
  });

  it('keeps every caster and the floor it shades inside the light frustum', () => {
    // A tall part far from the origin: the light used to stand 194 units
    // from its centre whatever its size, inside a large model, so the parts
    // nearer the light than its near plane cast nothing.
    const { light, catcher } = rig([4000, 4000, 0], [4400, 4300, 900]);
    light.updateMatrixWorld();
    light.shadow.camera.position.copy(light.position);
    light.shadow.camera.lookAt(light.target.position);
    light.shadow.camera.updateMatrixWorld();
    const { camera } = light.shadow;
    const toLight = camera.matrixWorldInverse;
    const corners = [];
    for (const x of [4000, 4400])
      for (const y of [4000, 4300])
        for (const z of [0, 900]) corners.push(new THREE.Vector3(x, y, z));
    for (const corner of corners) {
      const local = corner.clone().applyMatrix4(toLight);
      expect(-local.z).toBeGreaterThan(camera.near);
      expect(-local.z).toBeLessThan(camera.far);
      expect(Math.abs(local.x)).toBeLessThanOrEqual(camera.right);
      expect(Math.abs(local.y)).toBeLessThanOrEqual(camera.top);
      // Its shadow on the floor, along the light, is in depth range too.
      const down = SHADOW_KEY_DIRECTION.clone().negate();
      const floor = corner
        .clone()
        .addScaledVector(down, corner.z / -down.z)
        .applyMatrix4(toLight);
      expect(-floor.z).toBeLessThan(camera.far);
    }
    // The floor that catches it is under the model and reaches past it.
    expect(catcher.position.x).toBeCloseTo(4200, 6);
    expect(catcher.position.y).toBeCloseTo(4150, 6);
    expect(1400 * catcher.scale.x).toBeGreaterThan(400 + 2 * 900);
  });
});
