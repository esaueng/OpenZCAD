import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SHADOW_KEY_DIRECTION,
  createShadowCatcher,
  fitShadowRig,
  shadowCasterBounds,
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
    // The floor too: a 1400-unit minimum left a metre part's catcher
    // thousands of shadow texels across, and the interpolated shadow
    // coordinates lost more precision than a texel (preview review of #2600).
    expect(m.catcher.scale.x * scale).toBeCloseTo(mm.catcher.scale.x, 6);
    expect(m.catcher.position.x * scale).toBeCloseTo(mm.catcher.position.x, 6);
  });

  /**
   * Asserts every corner of `box`, and where its shadow lands on the floor,
   * is inside the light's shadow camera, by three's own matrices.
   */
  function expectCovered(
    light: THREE.DirectionalLight,
    catcher: THREE.Object3D,
    box: THREE.Box3
  ) {
    light.updateMatrixWorld();
    light.shadow.updateMatrices(light);
    const { camera } = light.shadow;
    const catcherHalf = (1400 * catcher.scale.x) / 2;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const corner = new THREE.Vector3(x, y, z);
          const shadow = corner
            .clone()
            .addScaledVector(
              SHADOW_KEY_DIRECTION,
              -Math.max(z, 0) / SHADOW_KEY_DIRECTION.z
            );
          for (const point of [corner, shadow]) {
            const ndc = point.clone().project(camera);
            expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1);
            expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1);
            expect(Math.abs(ndc.z)).toBeLessThanOrEqual(1);
          }
          // The invisible floor reaches every shadow it has to catch.
          expect(Math.abs(shadow.x - catcher.position.x)).toBeLessThan(
            catcherHalf
          );
          expect(Math.abs(shadow.y - catcher.position.y)).toBeLessThan(
            catcherHalf
          );
        }
      }
    }
  }

  it('keeps the millimetre tuning for a part of the size it was tuned on', () => {
    // A ~60 mm part: the ratios reproduce the constants the rig held before.
    const { light, catcher } = rig([-60, -60, 0], [60, 60, 120]);
    const extent = light.shadow.camera.right;
    expect(extent).toBeCloseTo(96, 1);
    expect(light.shadow.normalBias).toBeCloseTo(0.0192, 4);
    expect(catcher.position.z).toBeCloseTo(-0.048, 4);
    expect(light.shadow.bias).toBe(-0.0002);
    // Along the same direction, beyond the part's bounding sphere.
    const center = new THREE.Vector3(0, 0, 60);
    expect(
      light.position
        .clone()
        .sub(center)
        .normalize()
        .angleTo(new THREE.Vector3(90, -100, 140).normalize())
    ).toBeCloseTo(0, 6);
    expect(light.position.distanceTo(center)).toBeGreaterThan(104);
    expect(light.target.position.toArray()).toEqual(center.toArray());
  });

  it.each([
    ['a large part far from the origin', [4000, 4000, 0], [4400, 4300, 900]],
    // The light used to stand 194 units from the centre whatever the size,
    // inside a part this big, so the parts nearest it cast nothing.
    [
      'a part larger than the old fixed light distance',
      [-400, -300, 0],
      [400, 300, 600]
    ],
    // Review of #2600: a frustum fitted to the part alone dropped the
    // shadow of a small part raised off the grid.
    ['a small part raised off the grid', [-2.5, -2.5, 20], [2.5, 2.5, 25]],
    ['a large part raised off the grid', [-100, -100, 300], [100, 100, 500]],
    ['a part in metres', [-0.15, -0.1, 0], [0.15, 0.1, 0.3]],
    ['a thin plate', [-100, -100, 0], [100, 100, 2]]
  ] as const)(
    'keeps %s and the floor it shades inside the light frustum',
    (_label, min, max) => {
      const box = new THREE.Box3(
        new THREE.Vector3(...min),
        new THREE.Vector3(...max)
      );
      const { light, catcher } = rig([...min], [...max]);
      expectCovered(light, catcher, box);
    }
  );

  it('leaves the rig alone with nothing to cast', () => {
    const light = new THREE.DirectionalLight();
    const catcher = createShadowCatcher();
    tuneShadowFrustum(light, 120);
    light.position.set(1, 2, 3);
    fitShadowRig(light, catcher, new THREE.Box3(), 3072);
    expect(light.position.toArray()).toEqual([1, 2, 3]);
    expect(light.shadow.camera.right).toBeCloseTo(192, 6);
  });
});

describe('shadowCasterBounds', () => {
  it('bounds only the visible meshes that cast, posed where they are now', () => {
    // A move's preview poses the body away from where it was built; the
    // refit around the casters has to see it there.
    const root = new THREE.Group();
    const cube = () =>
      new THREE.Mesh(
        new THREE.BoxGeometry(10, 10, 10),
        new THREE.MeshBasicMaterial()
      );
    const moved = cube();
    moved.castShadow = true;
    moved.position.set(25, 0, 5);
    const translucent = cube();
    translucent.position.set(-500, 0, 5);
    const hidden = cube();
    hidden.castShadow = true;
    hidden.visible = false;
    hidden.position.set(0, 500, 5);
    root.add(moved, translucent, hidden);
    root.updateMatrixWorld(true);
    const box = shadowCasterBounds(root);
    expect(box.min.toArray()).toEqual([20, -5, 0]);
    expect(box.max.toArray()).toEqual([30, 5, 10]);
    expect(shadowCasterBounds(new THREE.Group()).isEmpty()).toBe(true);
  });
});

describe('the shadow catcher', () => {
  it('stays within a few shadow-frustum widths of a tiny part', () => {
    // A 3 cm box in a metre project: the catcher's corners feed every
    // fragment's interpolated shadow coordinate, so they must stay near
    // the frustum, not 1400 units out.
    const light = new THREE.DirectionalLight();
    const catcher = createShadowCatcher();
    fitShadowRig(
      light,
      catcher,
      new THREE.Box3(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0.03, 0.018, 0.024)
      ),
      3072
    );
    const halfWidth = (1400 * catcher.scale.x) / 2;
    expect(halfWidth / light.shadow.camera.right).toBeLessThan(10);
  });
});
