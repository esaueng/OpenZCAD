import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { alreadyFacesSketch, drawnPose, sketchReturnUp } from './sketchCamera';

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
