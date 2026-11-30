import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFatLine } from '../render/scene';
import {
  applyDisplayMode,
  applySectionPlane,
  SECTION_END_INSET,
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
      expect(selectedFace.material.clippingPlanes).toEqual([plane]);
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
  function bodyOf(size: number, x = 0) {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(size, size, size),
      new THREE.MeshPhongMaterial()
    );
    // Bottom face at z = 0, top face at z = size.
    body.position.set(x, 0, size / 2);
    group.add(body);
    group.updateWorldMatrix(true, true);
    return { group, body };
  }

  it('leaves a plane inside the model as it is', () => {
    const { group } = bodyOf(10);
    for (const flipped of [false, true]) {
      const section = sectionClippingPlane({
        plane: 'XY',
        offset: 4.2,
        flipped
      });
      expect(sectionRenderPlane(section, group)).toBe(section);
    }
  });

  it.each([false, true])(
    'draws a plane at either end a hair further into the cut (flipped: %s)',
    (flipped) => {
      for (const [size, x] of [
        [0.01, 0],
        [30, 0],
        [47_000, 0],
        [30, 1_000_000]
      ]) {
        const { group } = bodyOf(size!, x);
        for (const offset of [0, size!]) {
          const section = sectionClippingPlane({
            plane: 'XY',
            offset,
            flipped
          });
          const drawn = sectionRenderPlane(section, group);
          const onFace = new THREE.Vector3(x, 0, offset);
          expect(section.distanceToPoint(onFace)).toBeCloseTo(0, 6);
          // The face on the plane is now cut away whole ...
          const inset = -drawn.distanceToPoint(onFace);
          const diagonal = Math.sqrt(3) * size!;
          expect(inset).toBeCloseTo(diagonal * SECTION_END_INSET, 6);
          expect(inset).toBeGreaterThan(0);
          // ... by a hair, and the plane only ever cuts more.
          expect(inset).toBeLessThan(diagonal * 1e-2);
          expect(drawn.constant).toBeLessThan(section.constant);
        }
      }
    }
  );

  it('clips materials and caps the body on the drawn plane at the top end', () => {
    const { group, body } = bodyOf(10);
    const section = sectionClippingPlane({ plane: 'XY', offset: 10 });
    applySectionPlane(group, section);
    const [clip] = body.material.clippingPlanes ?? [];
    expect(clip!.constant).toBeLessThan(section.constant);
    // A cap closes the cut just under the top face rather than leaving the
    // box open where its top was cut away.
    const caps = body.children.filter(
      (child) => child.userData.sectionCap === true
    );
    expect(caps).toHaveLength(1);
    expect(section.constant).toBe(10);
    applySectionPlane(group, null);
    expect(body.material.clippingPlanes).toBeNull();
  });
});
