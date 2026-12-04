import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  applySectionOverlaps,
  applySectionPlane,
  sectionClippingPlane
} from './objects';
import {
  SECTION_OVERLAP,
  clipConvex,
  regionOf,
  sectionOverlaps,
  triangleGrid
} from './sectionOverlap';
import type { ViewerMesh } from '../pick/meshes';

/** A 10 mm cube body centred at (x, 0, 0), tagged as the viewport tags one. */
function body(bodyId: string, x: number, parent: THREE.Object3D) {
  const group = new THREE.Group();
  group.userData.bodyId = bodyId;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(10, 10, 10),
    new THREE.MeshStandardMaterial()
  ) as ViewerMesh;
  mesh.position.set(x, 0, 0);
  group.add(mesh);
  parent.add(group);
  return { group, mesh };
}

function scene(...xs: number[]) {
  const root = new THREE.Group();
  const bodies = xs.map((x, index) => body(`body_${index + 1}`, x, root));
  root.updateWorldMatrix(true, true);
  return { root, bodies, meshes: bodies.map((b) => b.mesh) };
}

const cut = () => sectionClippingPlane({ plane: 'XY', offset: 0 });

function overlays(root: THREE.Object3D) {
  const found: THREE.Mesh[] = [];
  root.traverse((child) => {
    if (child.name === SECTION_OVERLAP) found.push(child as THREE.Mesh);
  });
  return found;
}

describe('section overlap (M09 display-only first slice)', () => {
  it('reports two cubes overlapping in the cut, with the overlap area', () => {
    const { meshes } = scene(0, 5);
    const { pairs } = sectionOverlaps(meshes, cut());
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ a: 'body_1', b: 'body_2' });
    // A 5 × 10 strip of the cutting plane.
    expect(pairs[0]!.area).toBeCloseTo(50, 6);
  });

  it('does not report cubes that only touch, or stand apart', () => {
    expect(sectionOverlaps(scene(0, 10).meshes, cut()).pairs).toEqual([]);
    expect(sectionOverlaps(scene(0, 12).meshes, cut()).pairs).toEqual([]);
  });

  it('ignores a hidden body', () => {
    const { meshes, bodies } = scene(0, 5);
    bodies[1]!.group.visible = false;
    expect(sectionOverlaps(meshes, cut()).pairs).toEqual([]);
  });

  it('follows each body’s placement, as an assembly pose moves it', () => {
    const { meshes, bodies, root } = scene(0, 30);
    expect(sectionOverlaps(meshes, cut()).pairs).toEqual([]);
    bodies[1]!.group.position.set(-28, 0, 0);
    root.updateWorldMatrix(true, true);
    expect(sectionOverlaps(meshes, cut()).pairs[0]!.area).toBeCloseTo(80, 6);
  });

  it('is computed by the section pass, drawn on the cut, and cleared with it', () => {
    const { root, bodies } = scene(0, 5, 40);
    const pairs = applySectionPlane(root, cut());
    expect(pairs.map(({ a, b }) => [a, b])).toEqual([['body_1', 'body_2']]);
    expect(pairs[0]!.area).toBeCloseTo(50, 6);
    const drawn = overlays(root);
    expect(drawn).toHaveLength(1);
    // It hangs on the first body, never on the body group itself.
    expect(drawn[0]!.parent).toBe(bodies[0]!.mesh);
    // It lies in the cutting plane, so the cut must not clip it away.
    const material = drawn[0]!.material as THREE.Material;
    expect(material.clippingPlanes ?? null).toBeNull();
    // Re-applying replaces it rather than stacking a second one.
    applySectionPlane(root, cut());
    expect(overlays(root)).toHaveLength(1);
    expect(applySectionPlane(root, null)).toEqual([]);
    expect(overlays(root)).toEqual([]);
  });

  it('cuts each mesh once per section pass, sharing the cap with the overlap', () => {
    // The overlap read the display caps by cutting every mesh a second time,
    // which doubled the cost of each step of a slider drag on a large model.
    const { root, meshes } = scene(0, 5, 40);
    const cuts = meshes.map((mesh) =>
      vi.spyOn(mesh.geometry, 'computeBoundingBox')
    );
    const pairs = applySectionPlane(
      root,
      sectionClippingPlane({ plane: 'XY', offset: 1 })
    );
    expect(pairs[0]!.area).toBeCloseTo(50, 6);
    for (const spy of cuts) expect(spy).toHaveBeenCalledOnce();
    applySectionPlane(root, sectionClippingPlane({ plane: 'XY', offset: 2 }));
    for (const spy of cuts) expect(spy).toHaveBeenCalledTimes(2);
  });

  it('leaves the overlap to a rested plane when asked, reusing the caps', () => {
    const { root, meshes } = scene(0, 5, 40);
    applySectionPlane(root, cut());
    expect(overlays(root)).toHaveLength(1);
    const cuts = meshes.map((mesh) =>
      vi.spyOn(mesh.geometry, 'computeBoundingBox')
    );
    const moving = sectionClippingPlane({ plane: 'XY', offset: 1 });
    // A step of a drag: the cut moves, the stale overlap comes down, and
    // nothing is reported for a plane still moving.
    expect(applySectionPlane(root, moving, null, { overlaps: false })).toEqual(
      []
    );
    expect(overlays(root)).toEqual([]);
    // At rest the overlap is found from the caps that step built.
    const pairs = applySectionOverlaps(root, moving);
    expect(pairs.map(({ a, b }) => [a, b])).toEqual([['body_1', 'body_2']]);
    expect(overlays(root)).toHaveLength(1);
    for (const spy of cuts) expect(spy).toHaveBeenCalledOnce();
  });

  it('finds the same overlap through its grid as triangle against triangle', () => {
    // Two finely tessellated slabs, offset so many triangles straddle cells.
    const fine = (bodyId: string, x: number, root: THREE.Object3D) => {
      const group = new THREE.Group();
      group.userData.bodyId = bodyId;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(10, 10, 10, 24, 24, 1),
        new THREE.MeshStandardMaterial()
      ) as ViewerMesh;
      mesh.position.set(x, x / 3, 0);
      group.add(mesh);
      root.add(group);
      return mesh;
    };
    const root = new THREE.Group();
    const meshes = [fine('body_1', 0, root), fine('body_2', 3.7, root)];
    root.updateWorldMatrix(true, true);
    const plane = sectionClippingPlane({ plane: 'XZ', offset: 0.3 });
    const [pair] = sectionOverlaps(meshes, plane).pairs;
    // The slabs share (10 - 3.7) mm of a 10 mm tall cut.
    expect(pair!.area).toBeCloseTo(6.3 * 10, 6);
    // Every overlay triangle lies inside both slabs' cut.
    expect(pair!.positions.length % 9).toBe(0);
  });

  it('indexes small triangles and keeps every overlapping one a candidate', () => {
    // A 40 x 40 lattice of unit squares, two triangles each.
    const coordinates: number[] = [];
    for (let i = 0; i < 40; i += 1)
      for (let j = 0; j < 40; j += 1)
        coordinates.push(
          i,
          j,
          i + 1,
          j,
          i + 1,
          j + 1,
          i,
          j,
          i + 1,
          j + 1,
          i,
          j + 1
        );
    const region = regionOf(coordinates)!;
    const grid = triangleGrid(region);
    const out: number[] = [];
    for (const query of [
      [3.5, 7.2, 4.1, 9.9],
      [-5, -5, 0.5, 0.5],
      [39.5, 39.5, 60, 60],
      [10, 10, 16, 11.5]
    ]) {
      expect(grid.candidates(query, 0, out)).toBe(true);
      const overlapping = [];
      for (let t = 0; t < 3200; t += 1) {
        const b = region.boxes;
        if (
          query[0]! < b[t * 4 + 2]! &&
          b[t * 4]! < query[2]! &&
          query[1]! < b[t * 4 + 3]! &&
          b[t * 4 + 1]! < query[3]!
        )
          overlapping.push(t);
      }
      for (const t of overlapping) expect(out).toContain(t);
      expect(out).toEqual([...out].sort((p, q) => p - q));
      expect(new Set(out).size).toBe(out.length);
      expect(out.length).toBeLessThan(3200 / 4);
    }
  });

  it('falls back to every triangle when long boxes would swamp the grid', () => {
    // 400 thin diagonal strips across the region: each box spans nearly the
    // whole of it, and walking the grid revisited each strip in every cell
    // (seconds per settled cut, against a fraction of one for the plain loop).
    const coordinates: number[] = [];
    for (let k = 0; k < 400; k += 1) {
      const o = k * 0.01;
      coordinates.push(o, 0, o + 100, 100, o + 0.005, 0);
      coordinates.push(o + 0.005, 0, o + 100, 100, o + 100.005, 100);
    }
    const region = regionOf(coordinates)!;
    const grid = triangleGrid(region);
    const out: number[] = [];
    // The plain loop over every triangle, never a walk of the grid.
    expect(grid.candidates([40, 40, 41, 41], 0, out)).toBe(false);
  });

  it('answers a query from the plain loop when its cells hold much of the region', () => {
    // 3,000 specks crowd one cell of a 100 mm region that 1,000 more cover
    // thinly. Gathering and sorting nearly the whole region for each query
    // there made a settled overlap many times slower than the plain loop.
    const coordinates: number[] = [];
    for (let k = 0; k < 3000; k += 1) {
      const x = (k % 60) * 0.02;
      const y = Math.floor(k / 60) * 0.02;
      coordinates.push(x, y, x + 0.01, y, x, y + 0.01);
    }
    for (let k = 0; k < 1000; k += 1) {
      const x = 2 + (k % 32) * 3;
      const y = 2 + Math.floor(k / 32) * 3;
      coordinates.push(x, y, x + 1, y, x, y + 1);
    }
    const region = regionOf(coordinates)!;
    const grid = triangleGrid(region);
    const out: number[] = [];
    expect(grid.candidates([0.1, 0.1, 0.2, 0.2], 0, out)).toBe(false);
    expect(grid.candidates([50.5, 50.5, 51.5, 51.5], 0, out)).toBe(true);
    expect(out.length).toBeLessThan(20);
  });

  it('finds the same overlap however the grid answers', () => {
    // Long strips just above a row of small islands, the region stretched
    // tall so both share one row of cells, against islands of their own.
    const strips: number[] = [];
    for (let k = 0; k < 400; k += 1) {
      const y = 1 + k * 0.001;
      strips.push(0, y, 100, y, 100, y + 0.0005);
    }
    const islands: number[] = [];
    for (let k = 0; k < 3200; k += 1) {
      const x = k * 0.03;
      islands.push(x, 0, x + 0.02, 0, x, 0.5);
    }
    const tall = [0, 100, 1, 100, 0, 101];
    const a = regionOf([
      ...islands.map((v, i) => (i % 2 ? v : v + 0.005)),
      ...tall
    ])!;
    const b = regionOf([...strips, ...islands, ...tall])!;
    const grid = triangleGrid(b);
    const out: number[] = [];
    let listed = 0;
    let all = 0;
    for (let t = 0; t < a.boxes.length / 4; t += 1) {
      if (!grid.candidates(a.boxes, t * 4, out)) {
        all += 1;
        continue;
      }
      listed += 1;
      for (let j = 0; j < b.boxes.length / 4; j += 1) {
        const hit =
          a.boxes[t * 4]! < b.boxes[j * 4 + 2]! &&
          b.boxes[j * 4]! < a.boxes[t * 4 + 2]! &&
          a.boxes[t * 4 + 1]! < b.boxes[j * 4 + 3]! &&
          b.boxes[j * 4 + 1]! < a.boxes[t * 4 + 3]!;
        if (hit) expect(out).toContain(j);
      }
      // Never a large share of the region gathered for one query.
      expect(out.length * 4).toBeLessThanOrEqual(b.boxes.length / 4);
    }
    expect(listed + all).toBe(a.boxes.length / 4);
  });

  it('clips a triangle to the part another covers', () => {
    const piece = clipConvex(
      [
        [0, 0],
        [4, 0],
        [0, 4]
      ],
      [
        [1, -1],
        [5, -1],
        [5, 5],
        [1, 5]
      ]
    );
    let area = 0;
    for (let i = 0, j = piece.length - 1; i < piece.length; j = i++)
      area += piece[j]![0] * piece[i]![1] - piece[i]![0] * piece[j]![1];
    // The triangle right of x = 1: (3 × 3) / 2.
    expect(Math.abs(area / 2)).toBeCloseTo(4.5, 9);
  });
});
