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

  it('skips what a hidden material keeps from being drawn', () => {
    // Review of #2469: the viewer hides its tangent-edge batch through its
    // material, and a point of it past the cut read as hidden geometry.
    const group = new THREE.Group();
    const shown = mesh([1, 2, 3]);
    const tangent = mesh([500, 0, 0]);
    (tangent.material as THREE.Material).visible = false;
    group.add(shown, tangent);
    expect(drawn(group)).toEqual([[1, 2, 3]]);
    // A hidden fat-line material, too.
    const lines = fatLines([20, 0, 0, 30, 0, 0], 1, 1);
    (lines.material as THREE.Material).visible = false;
    expect(drawn(lines)).toEqual([]);
  });

  it('reads only the groups whose material is shown', () => {
    const grouped = mesh([
      0, 0, 0, 1, 0, 0, 2, 0, 0, 7, 0, 0, 8, 0, 0, 9, 0, 0
    ]);
    grouped.geometry.addGroup(0, 3, 0);
    grouped.geometry.addGroup(3, 3, 1);
    const hidden = new THREE.MeshBasicMaterial();
    hidden.visible = false;
    grouped.material = [new THREE.MeshBasicMaterial(), hidden];
    expect(drawn(grouped)).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0]
    ]);
    // A material per group with no groups draws nothing.
    const ungrouped = mesh([5, 5, 5]);
    ungrouped.material = [new THREE.MeshBasicMaterial()];
    expect(drawn(ungrouped)).toEqual([]);
  });

  it('skips objects on none of the camera’s layers, when given them', () => {
    const group = new THREE.Group();
    const shown = mesh([1, 2, 3]);
    const elsewhere = mesh([400, 0, 0]);
    elsewhere.layers.set(3);
    group.add(shown, elsewhere);
    const camera = new THREE.Camera();
    const points: number[][] = [];
    const at = new THREE.Vector3();
    forEachDrawnPoint(
      group,
      (attribute, index) => {
        at.fromBufferAttribute(attribute, index);
        points.push([at.x, at.y, at.z]);
      },
      { layers: camera.layers }
    );
    expect(points).toEqual([[1, 2, 3]]);
    // Without the camera every layer counts.
    expect(drawn(group)).toHaveLength(2);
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
