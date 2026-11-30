import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFatLine } from '../render/scene';
import {
  applyDisplayMode,
  applySectionPlane,
  SECTION_CLIP_CLEARANCE,
  sectionClippingPlane,
  sectionRenderPlane
} from './objects';
import { isViewerMesh } from '../pick/meshes';
import {
  EDGE_IDLE_COLOR,
  EDGE_IDLE_OPACITY,
  EDGE_WIREFRAME_COLOR
} from '../pick/edges';

function bodyWithEdges() {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshPhongMaterial()
  );
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(body.geometry),
    new THREE.LineBasicMaterial()
  );
  body.add(edges);
  group.add(body);
  return { group, body, edges };
}

describe('applyDisplayMode', () => {
  it('shows wireframe surfaces only while X-ray is active, including fills and caps', () => {
    const { group, body, edges } = bodyWithEdges();
    const surfaces = [body];
    for (const flag of ['ownColourFill', 'sectionCap', 'exactSection']) {
      const surface = new THREE.Mesh(
        body.geometry.clone(),
        body.material.clone()
      );
      surface.userData[flag] = true;
      if (flag === 'ownColourFill') surface.userData.selectionOverlay = true;
      body.add(surface);
      surfaces.push(surface);
    }
    for (const xray of [false, true, false, true]) {
      applyDisplayMode(group, 'wireframe', xray);
      for (const surface of surfaces) {
        expect(surface.visible).toBe(
          surface.userData.ownColourFill ? xray : true
        );
        expect(surface.material.visible).toBe(xray);
        expect(surface.material.wireframe).toBe(false);
      }
      expect(edges.visible).toBe(true);
      expect(edges.material.color.getHex()).toBe(EDGE_WIREFRAME_COLOR);
    }
    applyDisplayMode(group, 'shaded');
    expect(
      surfaces.every((surface) => surface.visible && surface.material.visible)
    ).toBe(true);
    expect(edges.visible).toBe(false);
  });

  it('restores a selected face made while its body was in wireframe', () => {
    const { group, body } = bodyWithEdges();
    applyDisplayMode(group, 'wireframe');
    const selectedFace = new THREE.Mesh(
      body.geometry.clone(),
      body.material.clone()
    );
    selectedFace.userData.selectionOverlay = true;
    selectedFace.userData.ownColourFill = true;
    body.add(selectedFace);
    expect(selectedFace.material.visible).toBe(false);

    for (const mode of [
      'wireframe',
      'shaded-edges',
      'wireframe',
      'shaded'
    ] as const) {
      applyDisplayMode(group, mode);
      expect(selectedFace.visible).toBe(mode !== 'wireframe');
      expect(selectedFace.material.visible).toBe(mode !== 'wireframe');
    }
  });

  it.each([
    ['shaded-edges', true, true],
    ['shaded', true, false],
    ['wireframe', false, true]
  ] as const)(
    'renders %s with faces=%s and topology edges=%s',
    (mode, facesVisible, edgesVisible) => {
      const { group, body, edges } = bodyWithEdges();

      applyDisplayMode(group, mode);

      expect(body.material.visible).toBe(facesVisible);
      expect(body.material.wireframe).toBe(false);
      expect(edges.visible).toBe(edgesVisible);
      expect(edges.material.color.getHex()).toBe(
        mode === 'wireframe' ? EDGE_WIREFRAME_COLOR : EDGE_IDLE_COLOR
      );
      expect(edges.material.opacity).toBe(
        mode === 'wireframe' ? 1 : EDGE_IDLE_OPACITY
      );
    }
  );
});

describe('selected face section display', () => {
  it.each([
    ['before', false],
    ['during', true]
  ] as const)(
    'keeps a fill created %s sectioning aligned with its body',
    (_when, createdDuringSection) => {
      const { group, body } = bodyWithEdges();
      const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
      if (createdDuringSection) applySectionPlane(group, plane);
      const selectedFace = new THREE.Mesh(
        body.geometry.clone(),
        body.material.clone()
      );
      selectedFace.userData.selectionOverlay = true;
      selectedFace.userData.ownColourFill = true;
      body.add(selectedFace);

      applySectionPlane(group, plane);
      expect(body.material.side).toBe(THREE.DoubleSide);
      expect(selectedFace.material.side).toBe(THREE.DoubleSide);
      // Clipped exactly as its body is: the section plane, cleared by the
      // same hair (sectionRenderPlane).
      expect(selectedFace.material.clippingPlanes).toEqual(
        body.material.clippingPlanes
      );
      expect(selectedFace.material.clippingPlanes![0]!.normal).toEqual(
        plane.normal
      );
      expect(isViewerMesh(selectedFace)).toBe(false);
      expect(selectedFace.children).toHaveLength(0);

      applyDisplayMode(group, 'wireframe');
      expect(selectedFace.visible).toBe(false);
      expect(selectedFace.material.visible).toBe(false);
      applySectionPlane(group, null);
      expect(body.material.side).toBe(THREE.FrontSide);
      expect(selectedFace.material.side).toBe(THREE.FrontSide);
      expect(selectedFace.material.clippingPlanes).toBeNull();
      expect(isViewerMesh(selectedFace)).toBe(false);
      expect(selectedFace.children).toHaveLength(0);

      applyDisplayMode(group, 'shaded');
      expect(selectedFace.visible).toBe(true);
      expect(selectedFace.material.visible).toBe(true);
    }
  );
});

describe('a hovered measurement highlight (M13)', () => {
  it('keeps its own colour and visibility through every display mode', () => {
    const group = new THREE.Group();
    const line = createFatLine(
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0)],
      { color: 0xbfcfff, linewidth: 4 }
    );
    line.userData.measureHighlight = true;
    group.add(line);
    for (const mode of ['shaded', 'wireframe', 'shaded-edges'] as const) {
      applyDisplayMode(group, mode);
      expect(line.visible).toBe(true);
      expect(line.material.color.getHex()).toBe(0xbfcfff);
    }
  });
});

describe('sectionRenderPlane', () => {
  function bodyOf(size: number) {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(size, size, size),
      new THREE.MeshPhongMaterial()
    );
    // Bottom face at z = 0, top face at z = size.
    body.position.set(0, 0, size / 2);
    group.add(body);
    group.updateWorldMatrix(true, true);
    return { group, body };
  }

  it.each([false, true])(
    'keeps a face lying in the plane whole (flipped: %s)',
    (flipped) => {
      for (const size of [0.01, 30, 47_000]) {
        const { group } = bodyOf(size);
        for (const offset of [0, size]) {
          const section = sectionClippingPlane({
            plane: 'XY',
            offset,
            flipped
          });
          const render = sectionRenderPlane(section, group);
          const onPlane = new THREE.Vector3(size / 4, -size / 4, offset);
          // The section plane passes through the face; the plane the GPU
          // clips with stands clear of it on the kept side, by a margin
          // that scales with the model.
          expect(section.distanceToPoint(onPlane)).toBeCloseTo(0, 9);
          const margin = render.distanceToPoint(onPlane);
          const diagonal = Math.sqrt(3) * size;
          expect(margin).toBeCloseTo(diagonal * SECTION_CLIP_CLEARANCE, 9);
          // Still a hair: nothing visibly past the cut comes back.
          expect(margin).toBeLessThan(diagonal * 1e-3);
        }
      }
    }
  );

  it('clips materials with the clear plane and caps on the section plane', () => {
    const { group, body } = bodyOf(10);
    const section = sectionClippingPlane({ plane: 'XY', offset: 10 });
    applySectionPlane(group, section);
    const [clip] = body.material.clippingPlanes ?? [];
    expect(clip).toBeDefined();
    expect(clip!.normal).toEqual(section.normal);
    expect(clip!.constant).toBeGreaterThan(section.constant);
    // The section plane itself is left as it was.
    expect(section.constant).toBe(10);
    applySectionPlane(group, null);
    expect(body.material.clippingPlanes).toBeNull();
  });

  it('leaves the plane alone when no face lies in it', () => {
    const { group } = bodyOf(10);
    const section = sectionClippingPlane({ plane: 'XY', offset: 4.2 });
    const render = sectionRenderPlane(section, group);
    expect(render).not.toBe(section);
    expect(render.equals(section)).toBe(true);
  });

  it.each([
    [0, 0],
    [100_000, 0],
    [0, 1_000_000]
  ])(
    'never keeps geometry that lies wholly past the cut (cut at z = %s, x = %s)',
    (z, x) => {
      // A 1000 x 1000 x 20 mm plate with its top face on the cut, and a
      // 0.05 mm sheet floating 0.025 mm above it: past the cut, so clipped.
      const group = new THREE.Group();
      const plate = new THREE.Mesh(
        new THREE.BoxGeometry(1000, 1000, 20),
        new THREE.MeshPhongMaterial()
      );
      plate.position.set(x, 0, z - 10);
      const sheet = new THREE.Mesh(
        new THREE.BoxGeometry(100, 100, 0.05),
        new THREE.MeshPhongMaterial()
      );
      sheet.position.set(x, 0, z + 0.05);
      group.add(plate, sheet);
      group.updateWorldMatrix(true, true);
      const section = sectionClippingPlane({ plane: 'XY', offset: z });
      const render = sectionRenderPlane(section, group);
      const clearance = render.constant - section.constant;
      // The plate's top face is kept whole ...
      expect(clearance).toBeGreaterThan(0);
      // ... and the sheet's nearest face (z = 0.025) is still cut away.
      expect(
        render.distanceToPoint(new THREE.Vector3(0, 0, z + 0.025))
      ).toBeLessThan(0);
      expect(clearance).toBeCloseTo(0.0125, 6);
    }
  );

  it('clips a sheet a few float32 steps past a cut far from the origin', () => {
    // At 100 m a float32 step is 1/128 mm: the sheet's faces sit two and
    // three steps past the cut, so they are geometry, not rounding.
    const z = 100_000;
    const step = 2 ** -7;
    const group = new THREE.Group();
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(1000, 1000, 20),
      new THREE.MeshPhongMaterial()
    );
    plate.position.set(0, 0, z - 10);
    const sheet = new THREE.Mesh(
      new THREE.BoxGeometry(100, 100, step),
      new THREE.MeshPhongMaterial()
    );
    sheet.position.set(0, 0, z + 2.5 * step);
    group.add(plate, sheet);
    group.updateWorldMatrix(true, true);
    const section = sectionClippingPlane({ plane: 'XY', offset: z });
    const render = sectionRenderPlane(section, group);
    expect(render.constant).toBeGreaterThan(section.constant);
    expect(
      render.distanceToPoint(new THREE.Vector3(0, 0, z + 2 * step))
    ).toBeLessThan(0);
  });

  it('keeps a rotated face lying in the cut whose float32 corners round past it', () => {
    // A plate whose top, z = x - 0.02 in its own frame, is turned 45 degrees
    // about Y onto world z = 0. Far from its origin (x near 1e6) float32
    // rounds each corner's z up to x, 0.0141 mm past the cut: rounding, so
    // the face is still on the plane and is kept.
    const top = [1_000_000, 1_000_100];
    const positions: number[] = [];
    for (const x of top) {
      for (const y of [0, 100]) positions.push(x, y, x - 0.02);
    }
    for (const x of top) {
      for (const y of [0, 100]) positions.push(x, y, x - 50);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Float32Array.from(positions), 3)
    );
    geometry.setIndex([0, 1, 2, 1, 3, 2, 4, 6, 5, 5, 6, 7]);
    const plate = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial());
    plate.rotation.y = Math.PI / 4;
    plate.position.set(0, 0, 0.02 * Math.SQRT1_2);
    const group = new THREE.Group();
    group.add(plate);
    group.updateWorldMatrix(true, true);
    const section = sectionClippingPlane({ plane: 'XY', offset: 0 });
    const render = sectionRenderPlane(section, group);
    const corner = new THREE.Vector3();
    for (let i = 0; i < 4; i++) {
      corner.fromBufferAttribute(geometry.getAttribute('position'), i);
      corner.applyMatrix4(plate.matrixWorld);
      expect(render.distanceToPoint(corner)).toBeGreaterThan(0);
    }
  });
});
