import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { VIEW_DIRECTIONS } from '../camera/views';
import {
  rayAxisTravel,
  screenDragAxis,
  screenDragValue
} from './screenDragAxis';

/**
 * The face-offset arrow's drag sign, pinned against real three.js cameras in
 * the app's Z-up frame. A design review reported a screen-upward drag on the
 * demo bracket's base-plate top face reading −10 mm; these prove the mapping
 * itself reads that drag as a positive (outward) offset for a +Z face seen
 * from above, and that only a −Z face (the plate's underside, one depth-cycle
 * click behind the top face at the same pixel) reads it as negative.
 */

const VIEWPORT = { width: 1200, height: 800 };
// The bracket's base-plate top face: (0..80) × (0..32) at z = 8.
const TOP_FACE_POINT = new THREE.Vector3(41, 17.3, 8);
const UP = new THREE.Vector3(0, 0, 1);
const DOWN = new THREE.Vector3(0, 0, -1);

function perspectiveFrom(direction: THREE.Vector3): THREE.PerspectiveCamera {
  const target = new THREE.Vector3(40, 20, 20);
  const camera = new THREE.PerspectiveCamera(
    45,
    VIEWPORT.width / VIEWPORT.height,
    0.1,
    2000
  );
  camera.up.set(0, 0, 1);
  camera.position
    .copy(target)
    .addScaledVector(direction.clone().normalize(), 220);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  return camera;
}

function orthographicFrom(direction: THREE.Vector3): THREE.OrthographicCamera {
  const target = new THREE.Vector3(40, 20, 20);
  const camera = new THREE.OrthographicCamera(-75, 75, 50, -50, 0.1, 2000);
  camera.up.set(0, 0, 1);
  camera.position
    .copy(target)
    .addScaledVector(direction.clone().normalize(), 220);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  return camera;
}

function headOnScale(camera: THREE.Camera, point: THREE.Vector3): number {
  if (camera instanceof THREE.PerspectiveCamera) {
    const distance = camera.position.distanceTo(point);
    return (
      VIEWPORT.height /
      (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * distance)
    );
  }
  const ortho = camera as THREE.OrthographicCamera;
  return (VIEWPORT.height * ortho.zoom) / (ortho.top - ortho.bottom);
}

/** An upward pointer drag of 50 CSS pixels: clientY decreases. */
function upwardDrag(camera: THREE.Camera, normal: THREE.Vector3): number {
  const axis = screenDragAxis(
    TOP_FACE_POINT,
    normal,
    camera,
    VIEWPORT,
    headOnScale(camera, TOP_FACE_POINT)
  );
  return screenDragValue(axis, 0, -50);
}

describe('screenDragAxis', () => {
  const views: Array<[string, () => THREE.Camera]> = [
    [
      'perspective from the +X+Y+Z octant',
      () => perspectiveFrom(new THREE.Vector3(1, 1, 0.9))
    ],
    [
      'perspective from the home isometric',
      () => perspectiveFrom(VIEW_DIRECTIONS.iso)
    ],
    [
      'orthographic from the +X+Y+Z octant',
      () => orthographicFrom(new THREE.Vector3(1, 1, 0.9))
    ],
    [
      'orthographic from the home isometric',
      () => orthographicFrom(VIEW_DIRECTIONS.iso)
    ]
  ];

  it.each(views)(
    'reads an upward drag on a +Z face as an outward offset (%s)',
    (_name, make) => {
      const camera = make();
      const value = upwardDrag(camera, UP);
      expect(value).toBeGreaterThan(0);
      // And the axis points up the screen, so the arrow is drawn upward.
      const axis = screenDragAxis(
        TOP_FACE_POINT,
        UP,
        camera,
        VIEWPORT,
        headOnScale(camera, TOP_FACE_POINT)
      );
      expect(axis.directionY).toBeLessThan(-0.5);
    }
  );

  it.each(views)(
    'reads the same upward drag on a −Z face as an inward offset (%s)',
    (_name, make) => {
      expect(upwardDrag(make(), DOWN)).toBeLessThan(0);
    }
  );

  it('falls back to screen-up for a head-on normal', () => {
    const camera = perspectiveFrom(new THREE.Vector3(0, -0.0001, 1));
    const axis = screenDragAxis(
      TOP_FACE_POINT,
      UP,
      camera,
      VIEWPORT,
      headOnScale(camera, TOP_FACE_POINT)
    );
    expect(axis.directionX).toBe(0);
    expect(axis.directionY).toBe(-1);
    expect(screenDragValue(axis, 0, -50)).toBeGreaterThan(0);
  });

  it('never reads a foreshortened axis finer than 60% of head-on', () => {
    const camera = perspectiveFrom(new THREE.Vector3(1, 1, 0.9));
    const scale = headOnScale(camera, TOP_FACE_POINT);
    const axis = screenDragAxis(TOP_FACE_POINT, UP, camera, VIEWPORT, scale);
    expect(axis.pixelsPerUnit).toBeGreaterThanOrEqual(scale * 0.6);
    // 50 px at no less than 60% of the head-on scale.
    expect(screenDragValue(axis, 0, -50)).toBeLessThanOrEqual(
      50 / (scale * 0.6) + 1e-9
    );
  });
});

describe('rayAxisTravel', () => {
  // A cylinder wall picked on its camera side, its radial direction leaning
  // toward the viewer: the case where a grown handle drifted off the hand.
  const camera = perspectiveFrom(new THREE.Vector3(-1, -1.2, 0.8));
  const origin = new THREE.Vector3(30, 10, 20);
  const direction = new THREE.Vector3(-1, -0.25, 0).normalize();
  const headOn =
    VIEWPORT.height /
    (2 *
      Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) *
      camera.position.distanceTo(origin));
  const toClient = (point: THREE.Vector3) => {
    const ndc = point.clone().project(camera);
    return {
      x: ((ndc.x + 1) / 2) * VIEWPORT.width,
      y: ((1 - ndc.y) / 2) * VIEWPORT.height
    };
  };
  const rayAt = (client: { x: number; y: number }) => {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2(
        (client.x / VIEWPORT.width) * 2 - 1,
        1 - (client.y / VIEWPORT.height) * 2
      ),
      camera
    );
    return raycaster.ray;
  };

  it('keeps a handle under the pointer where the screen scale drifts', () => {
    const axis = screenDragAxis(origin, direction, camera, VIEWPORT, headOn);
    const press = toClient(origin);
    const grab = rayAxisTravel(rayAt(press), origin, direction, axis, 0)!;
    expect(grab).toBeCloseTo(0, 6);
    // The pointer lands where the handle drawn at +40 mm sits on screen.
    const held = toClient(origin.clone().addScaledVector(direction, 40));
    const travel = rayAxisTravel(rayAt(held), origin, direction, axis, grab);
    expect(travel).toBeCloseTo(40, 4);
    // The press-time linearisation reads the same pointer differently: the
    // handle it placed stood visibly off the pointer.
    const linear = screenDragValue(axis, held.x - press.x, held.y - press.y);
    expect(Math.abs(linear - 40)).toBeGreaterThan(4);
  });

  it('keeps the offset the hand grabbed the handle at', () => {
    const axis = screenDragAxis(origin, direction, camera, VIEWPORT, headOn);
    // Pressed 5 mm along from the handle, which stood at +10 mm.
    const pressed = rayAxisTravel(
      rayAt(toClient(origin.clone().addScaledVector(direction, 15))),
      origin,
      direction,
      axis,
      0
    )!;
    const grab = pressed - 10;
    const travel = rayAxisTravel(
      rayAt(toClient(origin.clone().addScaledVector(direction, 35))),
      origin,
      direction,
      axis,
      grab
    );
    expect(travel).toBeCloseTo(30, 4);
  });

  it('leaves a line too foreshortened to read to the floored screen mapping', () => {
    const towardCamera = camera.position.clone().sub(origin).normalize();
    const axis = screenDragAxis(origin, towardCamera, camera, VIEWPORT, headOn);
    expect(
      rayAxisTravel(rayAt(toClient(origin)), origin, towardCamera, axis, 0)
    ).toBeNull();
  });
});
