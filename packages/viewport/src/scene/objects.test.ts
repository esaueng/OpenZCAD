import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createFatLine } from '../render/scene';
import {
  applyDisplayMode,
  applySectionPlane,
  sectionClippingPlane,
  updateSectionDisplayPlanes
} from './objects';
import { SECTION_CAP, sectionFaceInPlane } from './sectionCaps';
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

/**
 * The keep distance a face lying in the cut needs with the camera
 * `distance` away: headless Chromium on a 181 mm part needed 3e-4 mm at
 * 1 m and 1e-3 mm at 2 m, about 5e-7 of the distance.
 */
const neededKeep = (distance: number) => 5e-7 * distance;

/** A camera `distance` from `target`, looking at it obliquely. */
function cameraAt(target: THREE.Vector3, distance: number) {
  const camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100_000);
  const direction = new THREE.Vector3(-1, -0.6, 0.4).normalize();
  camera.position.copy(target).addScaledVector(direction, distance);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}

describe('a face lying in the section plane', () => {
  // The recording: Section on a part's end face with the slider at its end
  // put the plane exactly in that face. The GPU compared each fragment's
  // float32 position with the plane and kept a random part of its pixels,
  // a speckle that shimmered whenever the view moved.
  function part() {
    // 181 x 36 x 22.5 mm, spanning x = -147 to 34 as the recorded part did.
    const geometry = new THREE.BoxGeometry(181, 36, 22.5);
    geometry.translate(-56.5, 0, 11.25);
    const body = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial());
    body.userData.bodyId = 'part';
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
    ['cuts away all but it', -147, 400],
    ['cuts away all but it', -147, 2000],
    ['keeps the whole part', 34, 400],
    ['keeps the whole part', 34, 8000]
  ] as const)(
    'is kept whole by the GPU plane when the cut %s (camera %s mm away)',
    (_, x, distance) => {
      const { group, body, edges } = part();
      const plane = sectionClippingPlane({ plane: 'YZ', offset: x });
      expect(plane.distanceToPoint(new THREE.Vector3(x, 0, 0))).toBe(0);
      applySectionPlane(group, plane);
      updateSectionDisplayPlanes(
        group,
        cameraAt(new THREE.Vector3(x, 0, 11), distance)
      );
      const clip = body.material.clippingPlanes![0]!;
      // Body and edges clip with the same plane.
      expect(edges.material.clippingPlanes).toEqual([clip]);
      expect(clip.normal.toArray()).toEqual(plane.normal.toArray());
      // Kept by a margin the GPU's float32 rounding cannot cross: the face
      // sits inside the clip plane, not on it.
      for (const point of faceAt(body, x)) {
        expect(clip.distanceToPoint(point)).toBeGreaterThanOrEqual(
          neededKeep(distance + 200)
        );
      }
      // ...and only by a fraction of a pixel: the drawn cut stays put.
      expect(clip.constant - plane.constant).toBeLessThan(
        16 * neededKeep(distance + 200)
      );
      // At either end the face is the boundary, so no cap is drawn over it.
      expect(body.getObjectByName(SECTION_CAP)).toBeUndefined();
    }
  );

  it('cuts a body no face of which lies in the cut at the true plane', () => {
    const { group, body } = part();
    const plane = sectionClippingPlane({ plane: 'YZ', offset: -50 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 400));
    const cap = body.getObjectByName(SECTION_CAP) as THREE.Mesh | undefined;
    expect(cap).toBeDefined();
    const position = cap!.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(position, i);
      expect(Math.abs(plane.distanceToPoint(point))).toBeLessThan(1e-9);
    }
    // No face lies at x = -50, so nothing is kept past the cut.
    expect(body.material.clippingPlanes).toEqual([plane]);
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
    // Close enough to the shim to see it at all.
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 1000));
    const clip = shim.material.clippingPlanes![0]!;
    // Every point of the shim, x = 0.025 to 0.075, is cut away on the GPU.
    const nearest = new THREE.Vector3(0.025, 0, 0);
    expect(plane.distanceToPoint(nearest)).toBeLessThan(0);
    expect(clip.distanceToPoint(nearest)).toBeLessThan(0);
    // Neither has a face in the cut, so both are cut at the true plane.
    expect(clip).toBe(plane);
    expect(far.material.clippingPlanes![0]).toBe(plane);
  });

  it('keeps nothing past the cut of a thin body lying just beyond it', () => {
    // Re-check of the far-side view cap: a 4 m sheet at x = 0.003 to
    // 0.006 mm, cut at x = 0 and seen from 10 mm, kept 0.0078 mm past the
    // cut and so drew the whole sheet. It has no face in the cut.
    const group = new THREE.Group();
    const sheet = new THREE.Mesh(
      new THREE.BoxGeometry(0.003, 4000, 4000).translate(0.0045, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    sheet.userData.bodyId = 'sheet';
    group.add(sheet);
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 10));
    const clip = sheet.material.clippingPlanes![0]!;
    expect(clip.distanceToPoint(new THREE.Vector3(0.003, 0, 0))).toBeLessThan(
      0
    );
  });

  it('keeps a margin only for the body with a face in the cut', () => {
    const group = new THREE.Group();
    const touching = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(-5, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    touching.userData.bodyId = 'touching';
    const crossing = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(0, 50, 0),
      new THREE.MeshPhongMaterial()
    );
    crossing.userData.bodyId = 'crossing';
    group.add(touching, crossing);
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 400));
    const clip = touching.material.clippingPlanes![0]!;
    expect(clip.distanceToPoint(new THREE.Vector3())).toBeGreaterThanOrEqual(
      neededKeep(400)
    );
    expect(crossing.material.clippingPlanes).toEqual([plane]);
  });

  it("keeps a small body's face in the cut whole when seen from far off", () => {
    // Re-check of the per-body margin: two 10 mm cubes 1 m apart, cut in
    // the near cube's end face at x = 0 and seen from 2.6 m. A margin from
    // the cube's own size alone (2e-4 mm) let half that face speckle.
    const group = new THREE.Group();
    const near = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(-5, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    near.userData.bodyId = 'near';
    const other = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(-1000, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    other.userData.bodyId = 'other';
    group.add(near, other);
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 2600));
    const clip = near.material.clippingPlanes![0]!;
    expect(clip.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeGreaterThan(
      neededKeep(2600)
    );
    // Moving the camera in sizes the margin down with it, without a new cut.
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 100));
    expect(clip.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeLessThan(
      neededKeep(2600)
    );
  });
});

describe('the GPU plane in an orthographic view', () => {
  /** An orthographic camera `distance` from `target`, `height` mm tall. */
  function orthoAt(target: THREE.Vector3, distance: number, height: number) {
    // As the viewer's: the frustum stays as built and the zoom narrows it,
    // without moving the camera in.
    const camera = new THREE.OrthographicCamera(-200, 200, 150, -150);
    camera.zoom = 300 / height;
    camera.updateProjectionMatrix();
    const direction = new THREE.Vector3(-1, -0.6, 0.4).normalize();
    camera.position.copy(target).addScaledVector(direction, distance);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    return camera;
  }
  function shim() {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 10, 10).translate(0.05, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    mesh.userData.bodyId = 'shim';
    group.add(mesh);
    return { group, mesh };
  }

  it('keeps under half a pixel past the cut at a tight zoom', () => {
    // Re-check of the camera-sized margin: zoomed to 12 mm tall with the
    // camera 40 m out, the margin was 0.125 mm, many pixels there. Cut in
    // the shim's near face at x = 0.025, the rest of it (to x = 0.075) is
    // cut away and must not be drawn.
    const { group, mesh } = shim();
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0.025 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, orthoAt(new THREE.Vector3(), 40_000, 12));
    const clip = mesh.material.clippingPlanes![0]!;
    expect(clip).not.toBe(plane);
    expect(clip.distanceToPoint(new THREE.Vector3(0.035, 0, 0))).toBeLessThan(
      0
    );
    // Under half a pixel of a 1000 pixel tall view.
    expect(clip.constant - plane.constant).toBeLessThanOrEqual(12 / 2000);
  });

  it('keeps a face in the cut whole at an ordinary orthographic zoom', () => {
    // 400 mm tall from 2 m away: the camera's distance decides, as in a
    // perspective view.
    const { group, mesh } = shim();
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0.025 });
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, orthoAt(new THREE.Vector3(), 2000, 400));
    const clip = mesh.material.clippingPlanes![0]!;
    expect(
      clip.distanceToPoint(new THREE.Vector3(0.025, 0, 0))
    ).toBeGreaterThanOrEqual(neededKeep(2000));
  });
});

describe('the GPU plane with the camera inside a body', () => {
  it('keeps a face in the cut across the body whole', () => {
    // Re-check of the view-height cap: with the camera at the centre of a
    // 1 m cube, the cap measured beside the lens came to 2.3e-6 mm, which
    // float32 rounds away, and the cut face 500 mm off speckled again.
    const group = new THREE.Group();
    const cube = new THREE.Mesh(
      new THREE.BoxGeometry(1000, 1000, 1000),
      new THREE.MeshPhongMaterial()
    );
    cube.userData.bodyId = 'cube';
    group.add(cube);
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 500 });
    applySectionPlane(group, plane);
    const camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100_000);
    camera.lookAt(new THREE.Vector3(10, 3, 4));
    camera.updateMatrixWorld();
    updateSectionDisplayPlanes(group, camera);
    const clip = cube.material.clippingPlanes![0]!;
    expect(
      clip.distanceToPoint(new THREE.Vector3(500, 0, 0))
    ).toBeGreaterThanOrEqual(neededKeep(1000));
  });
});

describe('what counts as a face lying in the cut', () => {
  function sheetPast(group: THREE.Group, at: THREE.Matrix4, tagged = true) {
    // A 4 m sheet 3 µm thick, from 3 to 6 µm past the cut along its normal.
    const sheet = new THREE.Mesh(
      new THREE.BoxGeometry(0.003, 4000, 4000).translate(-0.0045, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    sheet.geometry.applyMatrix4(at);
    if (tagged) sheet.userData.bodyId = 'sheet';
    group.add(sheet);
    return sheet;
  }

  it.each([
    [
      'far from the origin',
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(10_000, 0, 0)
    ],
    [
      'on an oblique cut, along the plane',
      new THREE.Vector3(1, 1, 0).normalize(),
      new THREE.Vector3(5000, -5000, 0)
    ]
  ] as const)(
    'keeps a thin sheet just past the cut cut away %s',
    (_, normal, origin) => {
      // Re-check of the in-plane test: summed with the plane's constant, its
      // tolerance reached 0.01 mm at x = 10 m and took the sheet as lying in
      // the cut, then kept 0.031 mm past it from 10 mm away.
      const group = new THREE.Group();
      // The cut keeps the side its normal points to: n·(p - origin) >= 0.
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        normal,
        origin
      );
      const at = new THREE.Matrix4()
        .makeRotationFromQuaternion(
          new THREE.Quaternion().setFromUnitVectors(
            new THREE.Vector3(1, 0, 0),
            normal
          )
        )
        .setPosition(origin);
      const sheet = sheetPast(group, at);
      applySectionPlane(group, plane);
      updateSectionDisplayPlanes(group, cameraAt(origin, 10));
      const clip = sheet.material.clippingPlanes![0]!;
      expect(clip).toBe(plane);
      const nearest = origin.clone().addScaledVector(normal, -0.003);
      expect(clip.distanceToPoint(nearest)).toBeLessThan(0);
    }
  );

  it("finds a transformed body's face lying exactly in the cut", () => {
    // Re-check: carried into the body's frame, the plane's constant came to
    // 5.5e-16 mm, more than a tolerance near the local origin, and the face
    // went without a margin.
    const group = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(5, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    box.userData.bodyId = 'box';
    box.rotation.set(0.1, 0.2, 0.3);
    box.position.set(1.123, 2.456, 3.789);
    group.add(box);
    group.updateMatrixWorld(true);
    // The cut in the box's local x = 0 face, keeping the box.
    const normal = new THREE.Vector3(1, 0, 0).applyQuaternion(box.quaternion);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      normal,
      box.position
    );
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(box.position, 400));
    const clip = box.material.clippingPlanes![0]!;
    expect(clip).not.toBe(plane);
    expect(clip.distanceToPoint(box.position)).toBeGreaterThanOrEqual(
      neededKeep(400)
    );
  });

  it('gives an untagged mesh with a face in the cut no say over another', () => {
    // Re-check: meshes under no body shared one group, so a box touching
    // the cut kept 0.0078 mm past it for a sheet lying wholly beyond.
    const group = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(-5, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    group.add(box);
    const sheet = sheetPast(group, new THREE.Matrix4(), false);
    // YZ at 0 keeps x <= 0: the box's face lies in the cut.
    const plane = sectionClippingPlane({ plane: 'YZ', offset: 0 });
    // The sheet past it, at x = 0.003 to 0.006.
    sheet.geometry.scale(-1, 1, 1);
    applySectionPlane(group, plane);
    updateSectionDisplayPlanes(group, cameraAt(new THREE.Vector3(), 10));
    expect(box.material.clippingPlanes![0]).not.toBe(plane);
    const clip = sheet.material.clippingPlanes![0]!;
    expect(clip).toBe(plane);
    expect(clip.distanceToPoint(new THREE.Vector3(0.003, 0, 0))).toBeLessThan(
      0
    );
  });

  it('looks for a face in the cut without building a cap it will not draw', () => {
    // Re-check: a body whose cut is the exact section had its cap
    // triangulated again only to be thrown away, 13 ms on a dense sphere.
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10).translate(-5, 0, 0),
      new THREE.MeshPhongMaterial()
    );
    mesh.updateMatrixWorld(true);
    const triangulate = vi.spyOn(THREE.ShapeUtils, 'triangulateShape');
    try {
      expect(
        sectionFaceInPlane(
          mesh,
          sectionClippingPlane({ plane: 'YZ', offset: 0 })
        )
      ).toBe(true);
      expect(
        sectionFaceInPlane(
          mesh,
          sectionClippingPlane({ plane: 'YZ', offset: -5 })
        )
      ).toBe(false);
      expect(triangulate).not.toHaveBeenCalled();
    } finally {
      triangulate.mockRestore();
    }
  });
});
