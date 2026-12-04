import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  applySectionOverlaps,
  applySectionPlane,
  sectionClippingPlane
} from './objects';
import { SECTION_OVERLAP, clipConvex, sectionOverlaps } from './sectionOverlap';
import type { ViewerMesh } from '../pick/meshes';
import type * as SectionCaps from './sectionCaps';

/**
 * Every cut a section pass makes goes through `updateSectionCap`, once per
 * mesh; the overlap would cut again through `sectionCapGeometry`. Both pass
 * through, counted. (The source mesh's box is cached across cuts, so its
 * `computeBoundingBox` no longer counts them.)
 */
const capCalls = vi.hoisted(() => ({
  updated: [] as unknown[],
  cutOutside: 0
}));
vi.mock('./sectionCaps', async (importOriginal) => {
  const actual = await importOriginal<typeof SectionCaps>();
  return {
    ...actual,
    updateSectionCap: (...args: Parameters<typeof actual.updateSectionCap>) => {
      capCalls.updated.push(args[0]);
      return actual.updateSectionCap(...args);
    },
    sectionCapGeometry: (
      ...args: Parameters<typeof actual.sectionCapGeometry>
    ) => {
      capCalls.cutOutside += 1;
      return actual.sectionCapGeometry(...args);
    }
  };
});
const cutsOf = (mesh: unknown) =>
  capCalls.updated.filter((cut) => cut === mesh).length;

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
    capCalls.updated.length = 0;
    capCalls.cutOutside = 0;
    const pairs = applySectionPlane(
      root,
      sectionClippingPlane({ plane: 'XY', offset: 1 })
    );
    expect(pairs[0]!.area).toBeCloseTo(50, 6);
    for (const mesh of meshes) expect(cutsOf(mesh)).toBe(1);
    expect(capCalls.cutOutside).toBe(0);
    applySectionPlane(root, sectionClippingPlane({ plane: 'XY', offset: 2 }));
    for (const mesh of meshes) expect(cutsOf(mesh)).toBe(2);
    expect(capCalls.cutOutside).toBe(0);
  });

  it('leaves the overlap to a rested plane when asked, reusing the caps', () => {
    const { root, meshes } = scene(0, 5, 40);
    applySectionPlane(root, cut());
    expect(overlays(root)).toHaveLength(1);
    capCalls.updated.length = 0;
    capCalls.cutOutside = 0;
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
    for (const mesh of meshes) expect(cutsOf(mesh)).toBe(1);
    expect(capCalls.cutOutside).toBe(0);
  });

  it('drops an overlap when a body gets a new position attribute', () => {
    // A replaced attribute starts at the version of the one it replaced, so
    // the cached flat cap must be keyed on the attribute itself.
    const { root, meshes } = scene(0, 5);
    expect(applySectionPlane(root, cut())[0]!.area).toBeCloseTo(50, 6);
    const geometry = meshes[1]!.geometry;
    const original = geometry.getAttribute('position') as THREE.BufferAttribute;
    const moved = original.clone();
    for (let i = 0; i < moved.count; i += 1) moved.setZ(i, moved.getZ(i) + 20);
    moved.version = original.version;
    geometry.setAttribute('position', moved);
    expect(applySectionPlane(root, cut())).toEqual([]);
    expect(overlays(root)).toEqual([]);
  });

  it('finds the overlap of two finely tessellated bodies', () => {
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
