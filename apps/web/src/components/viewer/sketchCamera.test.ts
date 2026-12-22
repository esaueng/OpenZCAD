import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  alreadyFacesSketch,
  clearSketchPose,
  drawnPose,
  sketchReturnUp
} from './sketchCamera';

describe('sketch camera continuity', () => {
  it('keeps a face-on view regardless of its roll, but aligns an oblique view', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 100);
    camera.up.set(1, 0, 0);
    camera.lookAt(0, 0, 0);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 1 })).toBe(true);
    expect(
      sketchReturnUp(camera).distanceTo(new THREE.Vector3(1, 0, 0))
    ).toBeLessThan(1e-9);
    camera.position.set(0, -10, 100);
    camera.lookAt(0, 0, 0);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 1 })).toBe(false);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: -1 })).toBe(false);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 0 })).toBe(false);
  });

  it('reads a zoomed flat view as the distance that draws it the same size', () => {
    const camera = new THREE.PerspectiveCamera(90);
    camera.position.set(5, 0, 100);
    const orthographic = new THREE.OrthographicCamera(-160, 160, 100, -100);
    orthographic.position.set(5, 0, 100);
    orthographic.zoom = 4;
    const controls = { target: new THREE.Vector3(5, 0, 0) };
    const flat = drawnPose({
      camera,
      orthographic,
      projection: 'orthographic',
      controls
    });
    // Half the height seen is 100 / 4, and at 90 degrees that is the distance.
    expect(flat.position.toArray()).toEqual([5, 0, expect.closeTo(25, 9)]);
    expect(flat.target.toArray()).toEqual([5, 0, 0]);
    const deep = drawnPose({
      camera,
      orthographic,
      projection: 'perspective',
      controls
    });
    expect(deep.position.z).toBeCloseTo(100, 9);
  });
});

describe('clearSketchPose', () => {
  const camera = new THREE.PerspectiveCamera(45, 834 / 1194, 0.1, 4000);
  const origin = new THREE.Vector3();
  const normal = new THREE.Vector3(0, 0, 1);
  // The demo's bracket: its origin at one corner of it.
  const model = new THREE.Box3(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(80, 40, 40)
  );
  const pose = {
    position: new THREE.Vector3(0, -0.02, 260),
    target: new THREE.Vector3()
  };
  // The strip an iPad held upright leaves between its rail and its panel.
  const stage = { minX: -0.85, maxX: 0.1, minY: -0.8, maxY: 0.9 };
  const within = (corners: THREE.Vector3[]) =>
    corners.every(
      (corner) =>
        corner.x >= stage.minX &&
        corner.x <= stage.maxX &&
        corner.y >= stage.minY &&
        corner.y <= stage.maxY
    );
  const subject = { origin, normal, up: null, model };

  // The iPad review: the part ended up wholly under the panel and the rails.
  it('frames the origin and the model in what is left clear', () => {
    const framed = clearSketchPose(camera, pose, subject, stage, within)!;
    const there = camera.clone();
    there.position.copy(framed.position);
    there.up.set(0, 0, 1);
    there.lookAt(framed.target);
    there.updateMatrixWorld();
    const corners = [origin, model.min, model.max].map((point) =>
      point.clone().project(there)
    );
    expect(within(corners)).toBe(true);
    // Still head-on to the plane.
    expect(alreadyFacesSketch(there, normal)).toBe(true);
  });

  it('keeps the pose while nothing is in the way, or there is no model', () => {
    expect(
      clearSketchPose(camera, pose, subject, stage, () => true)
    ).toBeNull();
    expect(
      clearSketchPose(camera, pose, subject, undefined, within)
    ).toBeNull();
    expect(
      clearSketchPose(
        camera,
        pose,
        { ...subject, model: new THREE.Box3() },
        stage,
        within
      )
    ).toBeNull();
  });
});
