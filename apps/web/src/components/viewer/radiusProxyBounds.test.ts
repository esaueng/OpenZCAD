import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { cylinderRadiusPreviewMatrix } from '@openzcad/viewport';
import {
  boxCorners,
  sectionHidesEditPoints
} from '../../lib/editSectionVisibility';
import {
  cylinderRadiusProxyBounds,
  drawnMeshBounds
} from './radiusProxyBounds';

/** A radius 1 wall about (0,0,0)→(10,10,0), as world-space vertices. */
function tiltedCylinder() {
  const axis = new THREE.Vector3(1, 1, 0).normalize();
  const across = new THREE.Vector3(1, -1, 0).normalize();
  const up = new THREE.Vector3(0, 0, 1);
  const points: number[] = [];
  for (const end of [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(10, 10, 0)
  ]) {
    for (let step = 0; step < 64; step += 1) {
      const angle = (step / 64) * Math.PI * 2;
      const at = end
        .clone()
        .addScaledVector(across, Math.cos(angle))
        .addScaledVector(up, Math.sin(angle));
      points.push(at.x, at.y, at.z);
    }
  }
  expect(axis.length()).toBeCloseTo(1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(points, 3)
  );
  return new THREE.Mesh(geometry);
}

/** The scaled-about-the-axis proxy, as the viewer installs it. */
function scaled(object: THREE.Object3D, scale: number) {
  const matrix = cylinderRadiusPreviewMatrix(
    { x: 0, y: 0, z: 0 },
    { x: 10, y: 10, z: 0 },
    scale
  )!;
  object.updateMatrix();
  const original = object.matrix.clone();
  object.matrixAutoUpdate = false;
  object.matrix.copy(matrix).multiply(original);
  object.matrixWorldNeedsUpdate = true;
  return object;
}

describe('cylinderRadiusProxyBounds', () => {
  it('bounds a tilted cylinder scaled from r 1 to r 2 by what it draws', () => {
    // Review of #2469: the box of the unscaled box, moved through the
    // tilted scale, reached x ≈ 16.4 and a cut at x = 13 read as hiding
    // a preview that is wholly in view (its points reach x ≈ 11.41).
    const object = scaled(tiltedCylinder(), 2);
    const bounds = cylinderRadiusProxyBounds({ object, atRest: false })!;
    expect(bounds.max.x).toBeCloseTo(10 + Math.SQRT2, 4);
    expect(bounds.min.x).toBeCloseTo(-Math.SQRT2, 4);
    expect(bounds.max.z).toBeCloseTo(2, 4);
    expect(
      sectionHidesEditPoints([boxCorners(bounds)], { plane: 'YZ', offset: 13 })
    ).toBe(false);
    expect(
      sectionHidesEditPoints([boxCorners(bounds)], { plane: 'YZ', offset: 11 })
    ).toBe(true);
  });

  it('draws nothing moved at rest', () => {
    const object = scaled(tiltedCylinder(), 1);
    expect(cylinderRadiusProxyBounds({ object, atRest: true })).toBeNull();
  });

  it('takes a profile proxy’s own box of what it moved', () => {
    const object = tiltedCylinder();
    const moved = { min: { x: 1, y: 2, z: 3 }, max: { x: 4, y: 5, z: 6 } };
    const profile = {
      apply: () => true,
      restore: () => undefined,
      cachedBytes: 0,
      movedBounds: () => moved
    };
    expect(
      cylinderRadiusProxyBounds({ object, profile, atRest: false })
    ).toEqual(moved);
    expect(
      cylinderRadiusProxyBounds({
        object,
        profile: { ...profile, movedBounds: () => null },
        atRest: false
      })
    ).toBeNull();
  });
});

describe('drawnMeshBounds', () => {
  it('reads fat lines by their segment ends, not their screen quad', () => {
    const group = new THREE.Group();
    const lines = new THREE.InstancedBufferGeometry();
    lines.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, 2, 0, 1, 2, 0], 3)
    );
    const segments = new THREE.InstancedInterleavedBuffer(
      new Float32Array([20, 0, 0, 30, 0, 0]),
      6,
      1
    );
    lines.setAttribute(
      'instanceStart',
      new THREE.InterleavedBufferAttribute(segments, 3, 0)
    );
    lines.setAttribute(
      'instanceEnd',
      new THREE.InterleavedBufferAttribute(segments, 3, 3)
    );
    group.add(new THREE.Mesh(lines));
    expect(drawnMeshBounds(group)).toEqual({
      min: { x: 20, y: 0, z: 0 },
      max: { x: 30, y: 0, z: 0 }
    });
    expect(drawnMeshBounds(new THREE.Group())).toBeNull();
  });
});
