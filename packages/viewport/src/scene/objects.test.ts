import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFatLine } from '../render/scene';
import {
  applyDisplayMode,
  applySectionPlane,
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
  function plateOf(width: number, thickness: number, x = 0) {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(width, width, thickness),
      new THREE.MeshPhongMaterial()
    );
    // Bottom face at z = 0, top face at z = thickness.
    body.position.set(x, 0, thickness / 2);
    group.add(body);
    group.updateWorldMatrix(true, true);
    return { group, body };
  }

  it('leaves a plane inside the model as it is', () => {
    const { group } = plateOf(10, 10);
    for (const flipped of [false, true]) {
      const section = sectionClippingPlane({
        plane: 'XY',
        offset: 4.2,
        flipped
      });
      expect(sectionRenderPlane(section, group)).toBe(section);
    }
  });

  it.each([
    [10, 10, 0],
    [100, 0.2, 0],
    [47_000, 47_000, 0],
    [30, 30, 1_000_000]
  ])(
    'clips nothing where the cut keeps everything (%s wide, %s thick, x = %s)',
    (width, thickness, x) => {
      const { group } = plateOf(width, thickness, x);
      // Unflipped XY keeps what is below the plane: its top end keeps all;
      // flipped keeps what is above: its bottom end keeps all.
      for (const [offset, flipped] of [
        [thickness, false],
        [0, true]
      ] as const) {
        const section = sectionClippingPlane({ plane: 'XY', offset, flipped });
        expect(sectionRenderPlane(section, group)).toBeNull();
      }
    }
  );

  it.each([
    [10, 10, 0],
    [100, 0.2, 0],
    [47_000, 47_000, 0],
    [30, 30, 1_000_000]
  ])(
    'cuts the end face away where the cut takes everything (%s wide, %s thick, x = %s)',
    (width, thickness, x) => {
      const { group } = plateOf(width, thickness, x);
      for (const [offset, flipped] of [
        [0, false],
        [thickness, true]
      ] as const) {
        const section = sectionClippingPlane({ plane: 'XY', offset, flipped });
        const drawn = sectionRenderPlane(section, group)!;
        const onFace = new THREE.Vector3(x, 0, offset);
        expect(section.distanceToPoint(onFace)).toBeCloseTo(0, 6);
        // Only ever cuts more: the end face is now cut away.
        expect(drawn.constant).toBeLessThan(section.constant);
        expect(drawn.distanceToPoint(onFace)).toBeLessThan(0);
      }
    }
  );

  it('treats a cut a little inside an end as an ordinary cut', () => {
    const { group } = plateOf(1000, 10);
    const section = sectionClippingPlane({ plane: 'XY', offset: 9.99995 });
    expect(sectionRenderPlane(section, group)).toBe(section);
  });

  it('finds the end of a turned mesh from its vertices, not its box', () => {
    // A right prism in XZ, (0,0), (100,0), (0,100), turned -45 degrees about
    // Y: its flat face lies at world z = 70.71, well under its turned box.
    const geometry = new THREE.BufferGeometry();
    const corners: number[] = [];
    for (const y of [0, 10]) {
      corners.push(0, y, 0, 100, y, 0, 0, y, 100);
    }
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Float32Array.from(corners), 3)
    );
    geometry.setIndex([
      0, 1, 2, 3, 5, 4, 0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 2, 5, 0, 0, 5, 3
    ]);
    const prism = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial());
    prism.rotation.y = -Math.PI / 4;
    const group = new THREE.Group();
    group.add(prism);
    group.updateWorldMatrix(true, true);
    const top = new THREE.Vector3(100, 0, 0).applyMatrix4(prism.matrixWorld).z;
    expect(top).toBeCloseTo(70.711, 3);
    const section = sectionClippingPlane({ plane: 'XY', offset: top });
    expect(sectionRenderPlane(section, group)).toBeNull();
  });

  it('draws whole, with no cap, at the end that keeps everything', () => {
    const { group, body } = plateOf(100, 0.2);
    const section = sectionClippingPlane({ plane: 'XY', offset: 0.2 });
    applySectionPlane(group, section);
    expect(body.material.clippingPlanes).toBeNull();
    expect(
      body.children.filter((child) => child.userData.sectionCap === true)
    ).toHaveLength(0);
    applySectionPlane(group, null);
    expect(body.material.clippingPlanes).toBeNull();
  });

  it('caps a cut through the model on the section plane itself', () => {
    const { group, body } = plateOf(10, 10);
    const section = sectionClippingPlane({ plane: 'XY', offset: 6 });
    applySectionPlane(group, section);
    expect(body.material.clippingPlanes).toEqual([section]);
    const caps = body.children.filter(
      (child) => child.userData.sectionCap === true
    ) as THREE.Mesh[];
    expect(caps).toHaveLength(1);
    const box = new THREE.Box3().setFromObject(caps[0]!);
    expect(box.min.z).toBeCloseTo(6, 6);
    expect(box.max.z).toBeCloseTo(6, 6);
  });
});
