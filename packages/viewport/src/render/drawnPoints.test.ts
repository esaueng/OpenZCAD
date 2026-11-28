import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { forEachDrawnPoint } from './drawnPoints';

function mesh(points: number[], index?: number[]) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(points, 3)
  );
  if (index) geometry.setIndex(index);
  return new THREE.Mesh(geometry);
}

/** A fat-line batch of `capacity` segments, `active` of them drawn. */
function fatLines(segments: number[], capacity: number, active: number) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, 2, 0, 1, 2, 0], 3)
  );
  const storage = new Float32Array(capacity * 6);
  storage.set(segments);
  const buffer = new THREE.InstancedInterleavedBuffer(storage, 6, 1);
  geometry.setAttribute(
    'instanceStart',
    new THREE.InterleavedBufferAttribute(buffer, 3, 0)
  );
  geometry.setAttribute(
    'instanceEnd',
    new THREE.InterleavedBufferAttribute(buffer, 3, 3)
  );
  geometry.instanceCount = active;
  return new THREE.Mesh(geometry);
}

function drawn(root: THREE.Object3D) {
  const points: number[][] = [];
  const at = new THREE.Vector3();
  forEachDrawnPoint(root, (attribute, index) => {
    at.fromBufferAttribute(attribute, index);
    points.push([at.x, at.y, at.z]);
  });
  return points;
}

describe('forEachDrawnPoint', () => {
  it('skips hidden children, and everything under a hidden ancestor', () => {
    const group = new THREE.Group();
    const shown = mesh([1, 2, 3]);
    const hidden = mesh([0, 0, 0]);
    hidden.visible = false;
    group.add(shown, hidden);
    expect(drawn(group)).toEqual([[1, 2, 3]]);
    const parent = new THREE.Group();
    parent.add(group);
    parent.visible = false;
    expect(drawn(group)).toEqual([]);
  });

  it('reads a fat line’s active segment ends only, never its quad or idle capacity', () => {
    // An idle batch: zero-filled and drawing nothing.
    expect(drawn(fatLines([], 4, 0))).toEqual([]);
    // One segment drawn out of four slots: the zero-filled tail stays out.
    expect(drawn(fatLines([20, 0, 0, 30, 0, 0], 4, 1))).toEqual([
      [20, 0, 0],
      [30, 0, 0]
    ]);
  });

  it('keeps to the draw range, once per indexed vertex', () => {
    const strip = mesh([0, 0, 0, 1, 0, 0, 2, 0, 0, 9, 9, 9]);
    strip.geometry.setDrawRange(1, 2);
    expect(drawn(strip)).toEqual([
      [1, 0, 0],
      [2, 0, 0]
    ]);
    const indexed = mesh(
      [0, 0, 0, 1, 0, 0, 2, 0, 0, 9, 9, 9],
      [0, 1, 2, 2, 1, 0]
    );
    expect(drawn(indexed)).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0]
    ]);
  });
});
