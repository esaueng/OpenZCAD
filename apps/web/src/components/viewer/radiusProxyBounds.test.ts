import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { cylinderRadiusPreviewMatrix } from '@openzcad/viewport';
import {
  boxCorners,
  sectionHidesEditPoints
} from '../../lib/editSectionVisibility';
import {
  cylinderRadiusProxyBounds,
  type RadiusProxyBoundsState
} from './radiusProxyBounds';

/** A radius 1 wall from `start` to `end`, as world-space vertices. */
function cylinder(start: THREE.Vector3, end: THREE.Vector3) {
  const axis = end.clone().sub(start).normalize();
  const across = new THREE.Vector3(0, 0, 1).cross(axis);
  if (across.lengthSq() < 1e-12) across.set(1, 0, 0);
  across.normalize();
  const other = axis.clone().cross(across).normalize();
  const points: number[] = [];
  for (const center of [start, end]) {
    for (let step = 0; step < 64; step += 1) {
      const angle = (step / 64) * Math.PI * 2;
      const at = center
        .clone()
        .addScaledVector(across, Math.cos(angle))
        .addScaledVector(other, Math.sin(angle));
      points.push(at.x, at.y, at.z);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(points, 3)
  );
  return new THREE.Mesh(geometry);
}

/** An idle edge batch: zero-filled capacity, no instance drawn, hidden. */
function idleEdges(capacity: number) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, 2, 0, 1, 2, 0], 3)
  );
  const buffer = new THREE.InstancedInterleavedBuffer(
    new Float32Array(capacity * 6),
    6,
    1
  );
  geometry.setAttribute(
    'instanceStart',
    new THREE.InterleavedBufferAttribute(buffer, 3, 0)
  );
  geometry.setAttribute(
    'instanceEnd',
    new THREE.InterleavedBufferAttribute(buffer, 3, 3)
  );
  geometry.instanceCount = 0;
  const lines = new THREE.Mesh(geometry);
  lines.visible = false;
  return lines;
}

/** The scaled-about-the-axis proxy, as the viewer installs it. */
function scaleAbout(
  object: THREE.Object3D,
  start: THREE.Vector3,
  end: THREE.Vector3,
  scale: number
) {
  const matrix = cylinderRadiusPreviewMatrix(start, end, scale)!;
  // A proxy already installed keeps its own matrix; only a part at rest
  // composes it from its transform.
  if (object.matrixAutoUpdate) object.updateMatrix();
  const original = object.matrix.clone();
  object.matrixAutoUpdate = false;
  object.matrix.copy(matrix).multiply(original);
  object.matrixWorldNeedsUpdate = true;
  return object;
}

function proxyAt(object: THREE.Object3D): RadiusProxyBoundsState {
  return { object, originalRadius: 1 };
}

describe('cylinderRadiusProxyBounds', () => {
  it('bounds a tilted cylinder scaled from r 1 to r 2 by what it draws', () => {
    // Review of #2469: the box of the unscaled box, moved through the
    // tilted scale, reached x ≈ 16.4 and a cut at x = 13 read as hiding
    // a preview that is wholly in view (its points reach x ≈ 11.41).
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(10, 10, 0);
    const object = scaleAbout(cylinder(start, end), start, end, 2);
    const bounds = cylinderRadiusProxyBounds(proxyAt(object), 2)!;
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

  it('leaves out an idle zero-filled edge batch the part does not draw', () => {
    // Review of #2469: a cylinder about x = -100 grown from r 1 to r 2
    // reaches x = -98; an idle batch's zeros, scaled with it, read as
    // x = 100, and a cut at x = -90 showed the note over a whole preview.
    const start = new THREE.Vector3(-100, 0, 0);
    const end = new THREE.Vector3(-100, 0, 10);
    const part = cylinder(start, end);
    part.add(idleEdges(16));
    const object = scaleAbout(part, start, end, 2);
    const bounds = cylinderRadiusProxyBounds(proxyAt(object), 2)!;
    expect(bounds.max.x).toBeCloseTo(-98, 4);
    expect(
      sectionHidesEditPoints([boxCorners(bounds)], { plane: 'YZ', offset: -90 })
    ).toBe(false);
  });

  it('draws nothing moved at rest', () => {
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(10, 10, 0);
    const object = cylinder(start, end);
    expect(cylinderRadiusProxyBounds(proxyAt(object), 1)).toBeNull();
  });

  it('takes a profile proxy’s own box of what it moved', () => {
    const start = new THREE.Vector3(0, 0, 0);
    const end = new THREE.Vector3(0, 0, 10);
    const object = cylinder(start, end);
    const moved = { min: { x: 1, y: 2, z: 3 }, max: { x: 4, y: 5, z: 6 } };
    const profile = {
      apply: () => true,
      restore: () => undefined,
      cachedBytes: 0,
      movedBounds: () => moved
    };
    expect(
      cylinderRadiusProxyBounds({ ...proxyAt(object), profile }, 2)
    ).toEqual(moved);
    expect(
      cylinderRadiusProxyBounds(
        {
          ...proxyAt(object),
          profile: { ...profile, movedBounds: () => null }
        },
        2
      )
    ).toBeNull();
  });
});
