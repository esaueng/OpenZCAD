import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { VIEW_DIRECTIONS } from '../camera/views';
import {
  pointerAxisTravel,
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

describe('pointerAxisTravel', () => {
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
  const toClient = (point: THREE.Vector3, view: THREE.Camera = camera) => {
    const ndc = point.clone().project(view);
    return {
      x: ((ndc.x + 1) / 2) * VIEWPORT.width,
      y: ((1 - ndc.y) / 2) * VIEWPORT.height
    };
  };
  const travelAt = (
    pointer: { x: number; y: number },
    grab: number,
    view: THREE.Camera = camera,
    line: { origin: THREE.Vector3; direction: THREE.Vector3 } = {
      origin,
      direction
    },
    scale = headOn
  ) =>
    pointerAxisTravel(
      pointer,
      view,
      VIEWPORT,
      line.origin,
      line.direction,
      screenDragAxis(line.origin, line.direction, view, VIEWPORT, scale),
      grab
    );

  it('keeps a handle under the pointer where the screen scale drifts', () => {
    const axis = screenDragAxis(origin, direction, camera, VIEWPORT, headOn);
    const press = toClient(origin);
    const grab = travelAt(press, 0)!;
    expect(grab).toBeCloseTo(0, 6);
    // The pointer lands where the handle drawn at +40 mm sits on screen.
    const held = toClient(origin.clone().addScaledVector(direction, 40));
    expect(travelAt(held, grab)).toBeCloseTo(40, 4);
    // The press-time linearisation reads the same pointer differently: the
    // handle it placed stood visibly off the pointer.
    const linear = screenDragValue(axis, held.x - press.x, held.y - press.y);
    expect(Math.abs(linear - 40)).toBeGreaterThan(4);
  });

  it('keeps the offset the hand grabbed the handle at', () => {
    // Pressed 5 mm along from the handle, which stood at +10 mm.
    const pressed = travelAt(
      toClient(origin.clone().addScaledVector(direction, 15)),
      0
    )!;
    const travel = travelAt(
      toClient(origin.clone().addScaledVector(direction, 35)),
      pressed - 10
    );
    expect(travel).toBeCloseTo(30, 4);
  });

  it('reads no travel from motion across the line on screen', () => {
    // Review of #2781: the ray's nearest approach moved the radius 10.5
    // units for a drag straight across a horizontal handle line.
    const view = new THREE.PerspectiveCamera(50, 2, 0.1, 5000);
    view.updateMatrixWorld(true);
    const line = {
      origin: new THREE.Vector3(0, 0, -100),
      direction: new THREE.Vector3(0.6, 0, 0.8)
    };
    const press = toClient(line.origin, view);
    const base = travelAt(press, 0, view, line)!;
    const axis = screenDragAxis(
      line.origin,
      line.direction,
      view,
      VIEWPORT,
      headOn
    );
    // Perpendicular to the projected line, 150 px.
    const across = {
      x: press.x - axis.directionY * 150,
      y: press.y + axis.directionX * 150
    };
    expect(travelAt(across, 0, view, line)).toBeCloseTo(base, 6);
    // Along it still moves the value, with the pointer on the handle.
    const ahead = toClient(
      line.origin.clone().addScaledVector(line.direction, 20),
      view
    );
    expect(travelAt(ahead, 0, view, line)).toBeCloseTo(20, 4);
  });

  it('names nothing past the line’s vanishing point', () => {
    // Review of #2781: a line running toward the camera. Past its vanishing
    // point the nearest approach lies behind the eye, which flipped a shrink
    // into a growth of +11 000 units.
    const view = new THREE.PerspectiveCamera(50, 2, 0.1, 5000);
    view.updateMatrixWorld(true);
    const line = {
      origin: new THREE.Vector3(0, 0, -100),
      direction: new THREE.Vector3(0.6, 0, 0.8)
    };
    // The vanishing point of a line toward the eye sits at the far end
    // (t → −∞): direction −d projected.
    const far = toClient(
      line.origin.clone().addScaledVector(line.direction, -1e7),
      view
    );
    const axis = screenDragAxis(
      line.origin,
      line.direction,
      view,
      VIEWPORT,
      headOn
    );
    const short = {
      x: far.x + axis.directionX * 4,
      y: far.y + axis.directionY * 4
    };
    const past = {
      x: far.x - axis.directionX * 8,
      y: far.y - axis.directionY * 8
    };
    const before = travelAt(short, 0, view, line);
    expect(before).not.toBeNull();
    expect(before!).toBeLessThan(-1000);
    expect(travelAt(past, 0, view, line)).toBeNull();
  });

  it('leaves a line too foreshortened to read to the floored screen mapping', () => {
    const towardCamera = camera.position.clone().sub(origin).normalize();
    expect(
      travelAt(toClient(origin), 0, camera, {
        origin,
        direction: towardCamera
      })
    ).toBeNull();
  });

  it('leaves a nearly head-on orthographic line to the vertical fallback', () => {
    // Review of #2781: the vertical fallback reports the head-on scale, which
    // passed for a readable projection, so a drag up read zero and a drag
    // right read +10.
    const view = new THREE.OrthographicCamera(-60, 60, 40, -40, 0.1, 5000);
    view.position.set(0, 0, 500);
    view.lookAt(0, 0, 0);
    view.updateMatrixWorld(true);
    view.updateProjectionMatrix();
    const scale = VIEWPORT.height / 80; // 10 px per unit
    const line = {
      origin: new THREE.Vector3(0, 0, 0),
      direction: new THREE.Vector3(0.1, 0, Math.sqrt(0.99))
    };
    const axis = screenDragAxis(
      line.origin,
      line.direction,
      view,
      VIEWPORT,
      scale
    );
    expect(axis.readsFromPointer).toBe(false);
    const press = toClient(line.origin, view);
    expect(
      travelAt({ x: press.x, y: press.y - 10 }, 0, view, line, scale)
    ).toBeNull();
    // The caller's linear mapping then reads the vertical fallback.
    expect(screenDragValue(axis, 0, -10)).toBeCloseTo(1, 6);
    expect(screenDragValue(axis, 10, 0)).toBeCloseTo(0, 6);
  });
});
