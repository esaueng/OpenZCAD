import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createFatLine } from '../render/scene';
import {
  applyDisplayMode,
  applySectionPlane,
  sectionClippingPlane
} from './objects';
import { SECTION_CAP } from './sectionCaps';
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
      // The fill clips with the very plane its body does.
      expect(selectedFace.material.clippingPlanes).toHaveLength(1);
      expect(selectedFace.material.clippingPlanes![0]).toBe(
        body.material.clippingPlanes![0]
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

describe('a face lying in the section plane', () => {
  // The recording: Section on a part's end face with the slider at its end
  // put the plane exactly in that face. The GPU compared each fragment's
  // float32 position with the plane and kept a random half of its pixels,
  // a speckle that shimmered whenever the view moved.
  function part() {
    // 181 x 36 x 22.5 mm, spanning x = -147 to 34 as the recorded part did.
    const geometry = new THREE.BoxGeometry(181, 36, 22.5);
    geometry.translate(-56.5, 0, 11.25);
    const body = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial());
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial()
    );
    body.add(edges);
    const group = new THREE.Group().add(body);
    return { group, body, edges };
  }
  /** Every vertex of the body's mesh on the face at `x`, in world space. */
  function faceAt(body: THREE.Mesh, x: number) {
    const position = body.geometry.getAttribute('position');
    const points: THREE.Vector3[] = [];
    for (let i = 0; i < position.count; i++) {
      const point = new THREE.Vector3()
        .fromBufferAttribute(position, i)
        .applyMatrix4(body.matrixWorld);
      if (point.x === x) points.push(point);
    }
    expect(points.length).toBeGreaterThan(0);
    return points;
  }
  // Each end of the YZ slider puts the plane in one end face: at -147 the
  // cut keeps only that face, at 34 it keeps the whole part.
  it.each([
    ['cuts away all but it', -147],
    ['keeps the whole part', 34]
  ] as const)('is kept whole by the GPU plane when the cut %s', (_, x) => {
    const { group, body, edges } = part();
    const plane = sectionClippingPlane({ plane: 'YZ', offset: x });
    expect(plane.distanceToPoint(new THREE.Vector3(x, 0, 0))).toBe(0);
    applySectionPlane(group, plane);
    const clip = body.material.clippingPlanes![0]!;
    // Body and edges clip with the same plane.
    expect(edges.material.clippingPlanes).toEqual([clip]);
    expect(clip.normal.toArray()).toEqual(plane.normal.toArray());
    // Kept by a margin the GPU's float32 rounding cannot cross: the face
    // sits inside the clip plane, not on it. Headless Chromium needed
    // 1e-3 mm for this part with the camera 2 m away.
    for (const point of faceAt(body, x)) {
      expect(clip.distanceToPoint(point)).toBeGreaterThanOrEqual(1e-3);
    }
    // ...and only by that hair: the drawn cut stays where it was put.
    expect(clip.constant - plane.constant).toBeLessThan(0.01);
    // At either end the face is the boundary, so no cap is drawn over it.
    expect(body.getObjectByName(SECTION_CAP)).toBeUndefined();
  });

  it('builds the cap on the true plane, not the GPU plane', () => {
    const { group, body } = part();
    const plane = sectionClippingPlane({ plane: 'YZ', offset: -50 });
    applySectionPlane(group, plane);
    const cap = body.getObjectByName(SECTION_CAP) as THREE.Mesh | undefined;
    expect(cap).toBeDefined();
    const position = cap!.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(position, i);
      expect(Math.abs(plane.distanceToPoint(point))).toBeLessThan(1e-9);
    }
    expect(body.material.clippingPlanes![0]!.constant).toBeGreaterThan(
      plane.constant
    );
  });
});

describe('the GPU plane of each body', () => {
  it('keeps a body far away from widening a thin one past the cut', () => {
    // Review of the fix: one margin for the whole model, set by a body
    // 10 m out, kept 0.1 mm past the cut and drew a 0.05 mm shim lying
    // wholly beyond it, visible but unpickable.
    const group = new THREE.Group();
    const shim = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 10, 10).translate(0.05, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    shim.userData.bodyId = 'shim';
    const far = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(10_000, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    far.userData.bodyId = 'far';
    group.add(shim, far);
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0 });
    applySectionPlane(group, plane);
    const clip = shim.material.clippingPlanes![0]!;
    // Every point of the shim, x = 0.025 to 0.075, is cut away on the GPU.
    const nearest = new THREE.Vector3(0.025, 0, 0);
    expect(plane.distanceToPoint(nearest)).toBeLessThan(0);
    expect(clip.distanceToPoint(nearest)).toBeLessThan(0);
    // The far body keeps the larger margin its coordinates need.
    expect(far.material.clippingPlanes![0]!.constant).toBeGreaterThan(
      clip.constant
    );
  });
});
