import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  CameraController,
  SIX_DOF_RATES,
  type CameraControllerOptions
} from './CameraController';
import { updateCameraClipping } from './depthRange';
import { computeFitPose } from '../render/scene';
import type { OrbitMode } from '../types';

function fakeElement(width: number, height: number): HTMLElement {
  const root = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };
  const ownerDocument = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };
  return {
    clientWidth: width,
    clientHeight: height,
    style: {},
    ownerDocument,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    getRootNode: () => root
  } as unknown as HTMLElement;
}

interface FakeWheelEvent {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  buttons: number;
  clientX: number;
  clientY: number;
  preventDefault: ReturnType<typeof vi.fn>;
  stopImmediatePropagation: ReturnType<typeof vi.fn>;
}

/** One notch of a physical wheel, in the pixel units browsers report. */
const WHEEL_NOTCH_DELTA = 120;
/** The exact log-scale one notch queues at OrbitControls' base speed. */
const NOTCH_LOG_SCALE = -Math.log(0.95) * 1.2;

function createController(
  reducedMotion = true,
  orbitMode?: () => OrbitMode,
  extra: Partial<CameraControllerOptions> = {}
) {
  const requestRender = vi.fn();
  const onViewChange = vi.fn();
  const onViewSettled = vi.fn();
  const host = fakeElement(800, 600);
  const controller = new CameraController({
    host,
    domElement: fakeElement(800, 600),
    requestRender,
    onViewChange,
    onViewSettled,
    reducedMotion: () => reducedMotion,
    zoomToCursor: () => true,
    middleDrag: () => 'pan',
    ...(orbitMode ? { orbitMode } : {}),
    ...extra
  });
  const wheelListener = (
    host.addEventListener as unknown as ReturnType<typeof vi.fn>
  ).mock.calls.find((call) => call[0] === 'wheel')?.[1] as
    ((event: FakeWheelEvent) => void) | undefined;
  /** Delivers one wheel packet the way the capture listener receives it. */
  const wheel = (overrides: Partial<FakeWheelEvent> = {}): FakeWheelEvent => {
    const event: FakeWheelEvent = {
      deltaX: 0,
      deltaY: -WHEEL_NOTCH_DELTA,
      deltaMode: 0,
      ctrlKey: false,
      buttons: 0,
      clientX: 560,
      clientY: 210,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      ...overrides
    };
    expect(wheelListener).toBeDefined();
    wheelListener?.(event);
    return event;
  };
  return { controller, requestRender, onViewChange, onViewSettled, wheel };
}

/**
 * Wheel packets normally spaced far apart, so the velocity-adaptive speed
 * stays at base and every notch queues exactly `NOTCH_LOG_SCALE`.
 */
function isolatedNotchClock() {
  let at = 0;
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => at);
  return {
    next() {
      at += 10_000;
    },
    restore() {
      spy.mockRestore();
    }
  };
}

function orbitDistance(controller: CameraController): number {
  return controller.activeCamera.position.distanceTo(
    controller.controls.target
  );
}

/** Steps the zoom until it settles, returning the distance after each frame. */
function drainZoom(controller: CameraController, frameMs = 1000 / 60) {
  const distances: number[] = [];
  let now = 1_000;
  for (let frame = 0; frame < 600; frame += 1) {
    const zooming = controller.stepZoom(now);
    distances.push(orbitDistance(controller));
    if (!zooming) {
      break;
    }
    now += frameMs;
  }
  return distances;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});

describe('assembly depth after restoring or switching projection', () => {
  it.each(['perspective', 'orthographic'] as const)(
    'draws every cabinet corner after a saved %s view reopens',
    (projection) => {
      const object = new THREE.Mesh(new THREE.BoxGeometry(2362.2, 762, 2100));
      const bounds = new THREE.Box3().setFromObject(object);
      const first = createController().controller;
      first.startTween(computeFitPose(first.perspective, [object]));
      first.applyProjection(projection);
      const saved = first.capture();
      first.dispose();

      const reopened = createController().controller;
      reopened.restore(saved, projection);
      for (const mode of [projection, 'perspective', 'orthographic'] as const) {
        reopened.applyProjection(mode);
        updateCameraClipping(reopened.activeCamera, bounds);
        for (const x of [bounds.min.x, bounds.max.x])
          for (const y of [bounds.min.y, bounds.max.y])
            for (const z of [bounds.min.z, bounds.max.z]) {
              const point = new THREE.Vector3(x, y, z).project(
                reopened.activeCamera
              );
              expect(point.z).toBeGreaterThan(-1);
              expect(point.z).toBeLessThan(1);
            }
      }
      reopened.dispose();
      object.geometry.dispose();
    }
  );
});

describe('restoring a pose while already orthographic', () => {
  it('scales position, target and span together and keeps the direction (I03)', () => {
    // Front, orthographic, in millimetres.
    const { controller } = createController();
    controller.restore(
      {
        position: [20, -300, 10],
        target: [20, 0, 10],
        orthographicZoom: 1.5,
        orthographicHalfHeight: 60
      },
      'orthographic'
    );
    const before = controller.capture();
    const direction = (state: typeof before) =>
      new THREE.Vector3(...state.position)
        .sub(new THREE.Vector3(...state.target))
        .normalize();
    // A conversion to inches lands the same view, every length times k.
    const k = 1 / 25.4;
    controller.restore(
      {
        ...before,
        position: before.position.map((value) => value * k) as [
          number,
          number,
          number
        ],
        target: before.target.map((value) => value * k) as [
          number,
          number,
          number
        ],
        orthographicHalfHeight: before.orthographicHalfHeight! * k
      },
      'orthographic'
    );
    const after = controller.capture();
    expect(controller.activeCamera).toBe(controller.orthographic);
    for (const axis of [0, 1, 2] as const) {
      expect(after.position[axis]).toBeCloseTo(before.position[axis] * k, 9);
      expect(after.target[axis]).toBeCloseTo(before.target[axis] * k, 9);
    }
    expect(after.orthographicHalfHeight).toBeCloseTo(
      before.orthographicHalfHeight! * k,
      9
    );
    expect(after.orthographicZoom).toBe(1.5);
    expect(direction(after).angleTo(direction(before))).toBeLessThan(1e-9);
    // The ortho camera looks along that direction too: straight on stays
    // straight on.
    const looking = new THREE.Vector3(0, 0, -1).applyQuaternion(
      controller.orthographic.quaternion
    );
    expect(looking.angleTo(direction(after).negate())).toBeLessThan(1e-6);
    controller.dispose();
  });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CameraController external orbit lifecycle', () => {
  it.each(['perspective', 'orthographic'] as const)(
    'keeps %s camera matrices current after an orbit step',
    (projection) => {
      const { controller } = createController();
      controller.applyProjection(projection);
      controller.beginOrbitDrag();
      controller.orbitByPixels(28, -16);
      controller.stepOrbit(performance.now());

      const camera = controller.activeCamera;
      const anchor = new THREE.Vector3(12, -7, 5);
      const projectedBeforeMatrixRefresh = anchor.clone().project(camera);
      camera.updateMatrixWorld(true);
      const projectedAfterMatrixRefresh = anchor.clone().project(camera);

      expect(
        projectedBeforeMatrixRefresh.distanceTo(projectedAfterMatrixRefresh)
      ).toBeLessThan(1e-10);
      controller.dispose();
    }
  );

  it.each(['perspective', 'orthographic'] as const)(
    'preserves target, finite distance, and %s projection',
    (projection) => {
      const { controller } = createController();
      controller.controls.target.set(7, -3, 2);
      controller.controls.update();
      controller.applyProjection(projection);
      const before = controller.capture();
      const beforeDistance = controller.activeCamera.position.distanceTo(
        new THREE.Vector3(...before.target)
      );

      controller.beginOrbitDrag();
      controller.orbitByPixels(28, -16);
      controller.endOrbitDrag();

      const after = controller.capture();
      const afterDistance = controller.activeCamera.position.distanceTo(
        new THREE.Vector3(...after.target)
      );
      expect(controller.projection).toBe(projection);
      after.target.forEach((value, index) => {
        expect(value).toBeCloseTo(before.target[index] ?? Number.NaN, 10);
      });
      expect(after.position.every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(afterDistance)).toBe(true);
      expect(afterDistance).toBeCloseTo(beforeDistance, 10);
      expect(after.orthographicZoom).toBeCloseTo(before.orthographicZoom, 10);

      controller.dispose();
    }
  );

  it('does not run a stale damping settle in the middle of a new drag', () => {
    const { controller, onViewSettled } = createController(false);
    controller.beginOrbitDrag();
    controller.orbitByPixels(20, 10);
    controller.endOrbitDrag();

    controller.beginOrbitDrag();
    controller.orbitByPixels(-8, 4);
    const settlesWhileActive = onViewSettled.mock.calls.length;
    vi.advanceTimersByTime(120);
    expect(onViewSettled).toHaveBeenCalledTimes(settlesWhileActive);

    controller.endOrbitDrag();
    // With no frames drawn, the settle waits out the glide's cap once.
    vi.advanceTimersByTime(120 + 200);
    expect(onViewSettled.mock.calls.length).toBeGreaterThan(settlesWhileActive);
    controller.dispose();
  });

  it('publishes a gesture pose immediately but persists only its settled frame', () => {
    const { controller, onViewChange, onViewSettled } = createController(false);
    controller.beginOrbitDrag();
    controller.orbitByPixels(24, -12);

    expect(onViewChange).toHaveBeenCalled();
    expect(onViewChange).toHaveBeenLastCalledWith(controller.capture());
    expect(onViewSettled).not.toHaveBeenCalled();

    // A fixed-delay writer would fire here even though the pointer is held.
    vi.advanceTimersByTime(120);
    expect(onViewSettled).not.toHaveBeenCalled();

    controller.endOrbitDrag();
    // Not while the release glide could still be in flight…
    vi.advanceTimersByTime(120);
    expect(onViewSettled).not.toHaveBeenCalled();
    // …but once its cap has passed, even with no frames drawn.
    vi.advanceTimersByTime(200);

    expect(onViewSettled).toHaveBeenCalledTimes(1);
    expect(onViewSettled).toHaveBeenLastCalledWith(controller.capture());
    controller.dispose();
  });

  it('keeps a re-pivot live during a hold and persists it after release', () => {
    const { controller, onViewChange, onViewSettled } = createController();
    controller.beginOrbitDrag();
    controller.pivotOn(new THREE.Vector3(12, -4, 5));
    const held = controller.capture();

    expect(onViewChange).toHaveBeenLastCalledWith(held);
    expect(onViewSettled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(120);
    expect(onViewSettled).not.toHaveBeenCalled();

    controller.endOrbitDrag();
    vi.advanceTimersByTime(120);
    expect(onViewSettled).toHaveBeenCalledTimes(1);
    expect(onViewSettled).toHaveBeenLastCalledWith(controller.capture());
    controller.dispose();
  });

  it('does not persist an intermediate programmatic glide pose', () => {
    const { controller, onViewSettled } = createController(false);
    const start = performance.now();
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(5, 2, 1),
      near: 0.1,
      far: 4000
    });
    controller.stepTween(start + 200);
    vi.advanceTimersByTime(120);
    expect(onViewSettled).not.toHaveBeenCalled();

    controller.stepTween(start + 10_000);
    vi.advanceTimersByTime(120);
    expect(onViewSettled).toHaveBeenCalledTimes(1);
    expect(onViewSettled).toHaveBeenLastCalledWith(controller.capture());
    controller.dispose();
  });

  // Under load a frame due before the glide began is drawn after it: the
  // iPad review caught a panel's opening throwing the model to twice its
  // size for one frame, then gliding from where it had been.
  it('starts a glide from the view it is on, at a frame due before it', () => {
    const { controller } = createController(false);
    const from = controller.perspective.position.clone();
    const start = performance.now();
    controller.startTween({
      position: new THREE.Vector3(0, 0, 900),
      target: new THREE.Vector3(5, 2, 1),
      near: 0.1,
      far: 4000
    });
    controller.stepTween(start - 180);
    expect(controller.perspective.position.distanceTo(from)).toBeLessThan(1e-6);
    controller.dispose();
  });

  it('keeps orbiting world-up after a projection switch mid-glide', () => {
    const { controller } = createController(false);
    const start = performance.now();
    controller.startTween({
      position: new THREE.Vector3(0, 0.015, -150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    controller.stepTween(start + 260);
    // Premise: the glide is mid-flight with a slerped, non-world up.
    expect(controller.hasActiveTween).toBe(true);
    expect(
      controller.perspective.up.distanceTo(new THREE.Vector3(0, 0, 1))
    ).toBeGreaterThan(0.01);

    controller.applyProjection('orthographic');
    controller.stepTween(start + 10_000);

    const camera = controller.activeCamera;
    expect(controller.hasActiveTween).toBe(false);
    expect(camera.up.distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(
      1e-12
    );

    // A purely horizontal orbit spins about the up axis the rebound controls
    // captured, so the camera's height over the target must not change; a
    // tilted snapshot would bleed it into Z.
    const heightBefore = camera.position.z - controller.controls.target.z;
    controller.beginOrbitDrag();
    controller.orbitByPixels(40, 0);
    controller.stepOrbit(performance.now());
    controller.endOrbitDrag();
    const heightAfter = camera.position.z - controller.controls.target.z;
    expect(heightAfter).toBeCloseTo(heightBefore, 6);
    controller.dispose();
  });

  it('holds a sketch roll through the ortho switch and hands it back on exit', () => {
    const { controller } = createController(false);
    // A top face's stored sketch frame: u along world -Y, v along world +X.
    const u = new THREE.Vector3(0, -1, 0);
    const v = new THREE.Vector3(1, 0, 0);
    const start = performance.now();
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: v
    });
    controller.stepTween(start + 10_000);
    controller.applyProjection('orthographic');
    controller.controls.update();

    const screenAxes = (camera: THREE.Camera) => {
      camera.updateMatrixWorld(true);
      return {
        right: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0),
        up: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
      };
    };
    const sketchView = screenAxes(controller.activeCamera);
    expect(sketchView.right.dot(u)).toBeCloseTo(1, 6);
    expect(sketchView.up.dot(v)).toBeCloseTo(1, 6);

    // Leaving the sketch: back to perspective, then a world-up return glide.
    controller.applyProjection('perspective');
    controller.startTween({
      position: new THREE.Vector3(90, -90, 80),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    controller.stepTween(performance.now() + 10_000);
    const camera = controller.activeCamera;
    expect(camera.up.distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(
      1e-12
    );
    // The controls rebuilt while the roll was held must still orbit about
    // world Z: a horizontal orbit keeps the camera's height.
    const heightBefore = camera.position.z - controller.controls.target.z;
    controller.beginOrbitDrag();
    controller.orbitByPixels(40, 0);
    controller.stepOrbit(performance.now());
    controller.endOrbitDrag();
    const heightAfter = camera.position.z - controller.controls.target.z;
    expect(heightAfter).toBeCloseTo(heightBefore, 6);
    controller.dispose();
  });

  it('reports a camera gesture as held from its start until its release', () => {
    // A reframe asked for mid-pan waits on this (preview check on #1969).
    const { controller } = createController(false);
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }> & { state: number };
    expect(controller.gestureHeld).toBe(false);
    orbit.state = 2; // PAN
    orbit.dispatchEvent({ type: 'start' });
    expect(controller.gestureHeld).toBe(true);
    orbit.dispatchEvent({ type: 'end' });
    orbit.state = -1;
    expect(controller.gestureHeld).toBe(false);
  });

  it('counts every hand on the camera, held or not, but no glide started in code', () => {
    // Review on #2710: a deferred lift outran a trackpad pan that cut a View
    // Cube glide short, since a swipe never holds the camera.
    const { controller, wheel } = createController(false, undefined, {
      pointerNavigation: () => 'trackpad'
    });
    const pose = (x: number) => ({
      position: new THREE.Vector3(x, -120, 80),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    let serial = controller.inputSerial;
    // A glide started, or replaced, in code is not the user's.
    controller.startTween(pose(40));
    controller.startTween(pose(-40));
    expect(controller.inputSerial).toBe(serial);
    // A trackpad pan cuts it short and counts.
    wheel({ deltaX: 4, deltaY: 10 });
    expect(controller.hasActiveTween).toBe(false);
    expect(controller.gestureHeld).toBe(false);
    expect(controller.inputSerial).toBeGreaterThan(serial);
    serial = controller.inputSerial;
    // So does a pan with no glide to cut, and a pinch zoom.
    wheel({ deltaX: 4, deltaY: 10 });
    expect(controller.inputSerial).toBeGreaterThan(serial);
    serial = controller.inputSerial;
    wheel({ ctrlKey: true, deltaY: -10 });
    expect(controller.inputSerial).toBeGreaterThan(serial);
    serial = controller.inputSerial;
    // A packet that moves nothing takes nothing (re-check on #2710: a
    // trackpad's zero-delta packet kept a handle under the sheet).
    controller.startTween(pose(40));
    wheel({ deltaX: 0, deltaY: 0 });
    expect(controller.hasActiveTween).toBe(true);
    expect(controller.inputSerial).toBe(serial);
    controller.stepTween(performance.now() + 60_000);
    // The user's projection toggle counts, glide or not; a switch made in
    // code (sketch entry's orthographic) does not.
    controller.applyProjection('orthographic', { userInput: true });
    expect(controller.inputSerial).toBeGreaterThan(serial);
    serial = controller.inputSerial;
    controller.applyProjection('orthographic', { userInput: true });
    expect(controller.inputSerial).toBe(serial);
    controller.applyProjection('perspective');
    expect(controller.inputSerial).toBe(serial);
    // A held orbit counts from its start.
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }> & { state: number };
    orbit.state = 0; // ROTATE
    orbit.dispatchEvent({ type: 'start' });
    expect(controller.inputSerial).toBeGreaterThan(serial);
    orbit.dispatchEvent({ type: 'end' });
    orbit.state = -1;
    serial = controller.inputSerial;
    // Anything else that cuts a glide short counts; with none running it
    // cuts nothing.
    controller.cancelTween();
    expect(controller.inputSerial).toBe(serial);
    controller.startTween(pose(40));
    controller.cancelTween();
    expect(controller.inputSerial).toBeGreaterThan(serial);
    serial = controller.inputSerial;
    // A glide run to its end is not cut short.
    controller.startTween(pose(-40));
    controller.stepTween(performance.now() + 60_000);
    expect(controller.hasActiveTween).toBe(false);
    expect(controller.inputSerial).toBe(serial);
    controller.dispose();
  });

  it('lands a held roll when its glide is interrupted, and releases it to an orbit', () => {
    const { controller } = createController(false);
    const v = new THREE.Vector3(1, 0, 0);
    const start = performance.now();
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: v
    });
    controller.stepTween(start + 100);
    controller.cancelTween();
    expect(controller.perspective.up.distanceTo(v)).toBeLessThan(1e-9);

    // Pan and zoom keep the roll; only a rotate gesture releases it. The
    // controls set `state` before they dispatch `start`.
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }> & { state: number };
    orbit.state = 2; // PAN
    orbit.dispatchEvent({ type: 'start' });
    orbit.dispatchEvent({ type: 'end' });
    expect(controller.perspective.up.distanceTo(v)).toBeLessThan(1e-9);
    orbit.state = 0; // ROTATE
    orbit.dispatchEvent({ type: 'start' });
    orbit.dispatchEvent({ type: 'end' });
    orbit.state = -1;
    expect(
      controller.perspective.up.distanceTo(new THREE.Vector3(0, 0, 1))
    ).toBeLessThan(1e-12);

    // The view cube orbits even with canvas rotation off, so it releases too:
    // a front view rolled a quarter turn goes back on world up.
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: v
    });
    controller.stepTween(performance.now() + 10_000);
    expect(controller.perspective.up.distanceTo(v)).toBeLessThan(1e-9);
    controller.beginOrbitDrag();
    expect(
      controller.perspective.up.distanceTo(new THREE.Vector3(0, 0, 1))
    ).toBeLessThan(1e-12);
    controller.endOrbitDrag();
    controller.dispose();
  });

  it('notes when the user last took the camera, and not for a glide started in code', () => {
    // Review of #2712: a move wanted when a sheet opened and handed over once
    // it settled must see a wheel or trackpad turned while it rose.
    const { controller, wheel } = createController(false, undefined, {
      pointerNavigation: () => 'trackpad'
    });
    const now = vi.spyOn(performance, 'now');
    try {
      expect(controller.inputAt).toBe(-Infinity);
      now.mockReturnValue(1000);
      controller.startTween({
        position: new THREE.Vector3(40, -120, 80),
        target: new THREE.Vector3(0, 0, 0),
        near: 0.1,
        far: 4000
      });
      expect(controller.inputAt).toBe(-Infinity);
      now.mockReturnValue(1200);
      wheel({ deltaX: 4, deltaY: 10 });
      expect(controller.inputAt).toBe(1200);
      now.mockReturnValue(1300);
      wheel({ ctrlKey: true, deltaY: -10 });
      expect(controller.inputAt).toBe(1300);
      now.mockReturnValue(1400);
      controller.beginOrbitDrag();
      expect(controller.inputAt).toBe(1400);
      now.mockReturnValue(1500);
      controller.endOrbitDrag();
      expect(controller.inputAt).toBe(1400);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('notes a held gesture moving the camera, without counting it again', () => {
    // Re-check of #2712: a View Cube drag begun before a sheet opened and
    // carried on while it rose read as input from before it, so the sheet's
    // clearance ran over the view the drag chose once it let go.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      controller.beginOrbitDrag();
      const serial = controller.inputSerial;
      expect(controller.inputAt).toBe(1000);
      now.mockReturnValue(1500);
      controller.orbitByPixels(30, -12);
      expect(controller.inputAt).toBe(1500);
      expect(controller.inputSerial).toBe(serial);
      // Let go: the release itself moves nothing of the user's.
      now.mockReturnValue(1600);
      controller.endOrbitDrag();
      expect(controller.inputAt).toBe(1500);
      // A pinch carried on pans and zooms the same way.
      now.mockReturnValue(2000);
      controller.beginPinchDrag();
      now.mockReturnValue(2400);
      controller.panByPixels(20, 8);
      expect(controller.inputAt).toBe(2400);
      // Held still, nothing more is noted.
      now.mockReturnValue(2800);
      controller.endOrbitDrag();
      expect(controller.inputAt).toBe(2400);
      expect(controller.inputSerial).toBe(serial + 1);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('notes a pinch that only zooms, orthographic, while it is held', () => {
    // Re-check of #2712: an orthographic zoom changes no pose the controls
    // report, so a spread with the midpoint still went unnoticed.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    try {
      controller.applyProjection('orthographic');
      now.mockReturnValue(1000);
      controller.beginPinchDrag();
      now.mockReturnValue(1500);
      controller.zoomByPinch(1.25, 400, 300);
      expect(controller.inputAt).toBe(1500);
      // A pinch held still notes nothing.
      now.mockReturnValue(1800);
      controller.zoomByPinch(1, 400, 300);
      controller.panByPixels(0, 0);
      expect(controller.inputAt).toBe(1500);
      controller.endOrbitDrag();
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('notes nothing for a glide that moves the camera under a hand held still', () => {
    // Re-check of #2712: an automatic Fit gliding while the user rested a
    // finger on the camera read as the user moving it.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }> & { state: number };
    try {
      now.mockReturnValue(1000);
      orbit.state = 2; // PAN
      orbit.dispatchEvent({ type: 'start' });
      expect(controller.gestureHeld).toBe(true);
      expect(controller.inputAt).toBe(1000);
      controller.startTween({
        position: new THREE.Vector3(60, -140, 90),
        target: new THREE.Vector3(5, 0, 0),
        near: 0.1,
        far: 4000
      });
      for (let frame = 1; frame <= 30; frame += 1) {
        now.mockReturnValue(1000 + frame * 16);
        controller.stepTween(1000 + frame * 16);
        controller.stepOrbit(1000 + frame * 16);
      }
      expect(controller.inputAt).toBe(1000);
      orbit.dispatchEvent({ type: 'end' });
      orbit.state = -1;
      expect(controller.gestureHeld).toBe(false);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('notes a held canvas pointer once it travels past its slop', () => {
    const { controller } = createController(false);
    const canvas = (
      controller.controls as unknown as { domElement: HTMLElement }
    ).domElement;
    const listener = (type: string) =>
      (
        canvas.addEventListener as unknown as ReturnType<typeof vi.fn>
      ).mock.calls.find(
        (call) => call[0] === type && typeof call[2] === 'object'
      )?.[1] as (event: { clientX: number; clientY: number }) => void;
    const press = listener('pointerdown');
    const move = listener('pointermove');
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }>;
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      press({ clientX: 100, clientY: 100 });
      orbit.dispatchEvent({ type: 'start' });
      // A hand resting on the canvas jitters within the slop.
      now.mockReturnValue(1200);
      move({ clientX: 101, clientY: 101 });
      expect(controller.inputAt).toBe(1000);
      now.mockReturnValue(1300);
      move({ clientX: 110, clientY: 100 });
      expect(controller.inputAt).toBe(1300);
      // Past it, every move counts.
      now.mockReturnValue(1400);
      move({ clientX: 111, clientY: 100 });
      expect(controller.inputAt).toBe(1400);
      orbit.dispatchEvent({ type: 'end' });
      // Released, a move is no hand on the camera.
      now.mockReturnValue(1500);
      move({ clientX: 140, clientY: 100 });
      expect(controller.inputAt).toBe(1400);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('ends a held pointer gesture when the projection switch retires its controls', () => {
    // Re-check of #2712: the retired controls never report the release, so
    // the camera stayed held and a move waiting on the hand never ran.
    const { controller, onViewSettled } = createController(false);
    const orbit = controller.controls as unknown as THREE.EventDispatcher<{
      start: object;
      end: object;
    }> & { state: number };
    orbit.state = 2; // PAN
    orbit.dispatchEvent({ type: 'start' });
    expect(controller.gestureHeld).toBe(true);
    controller.applyProjection('orthographic');
    expect(controller.gestureHeld).toBe(false);
    onViewSettled.mockClear();
    vi.runOnlyPendingTimers();
    expect(onViewSettled).toHaveBeenCalled();
    // Another input still holding the camera keeps it held.
    controller.beginOrbitDrag();
    controller.applyProjection('perspective');
    expect(controller.gestureHeld).toBe(true);
    controller.endOrbitDrag();
    expect(controller.gestureHeld).toBe(false);
    controller.dispose();
  });

  it('counts a glide cut by a field-of-view change without timing it as input', () => {
    // Re-check of #2712: adopting an account's settings changes the field of
    // view on its own; cutting a glide that way is no hand on the camera.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      controller.beginOrbitDrag();
      controller.startTween({
        position: new THREE.Vector3(60, -140, 90),
        target: new THREE.Vector3(5, 0, 0),
        near: 0.1,
        far: 4000
      });
      const serial = controller.inputSerial;
      now.mockReturnValue(1600);
      controller.setFieldOfView(controller.perspective.fov + 10);
      expect(controller.inputSerial).toBe(serial + 1);
      expect(controller.inputAt).toBe(1000);
      controller.endOrbitDrag();
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('starts an orbit from a view straight down without snapping its roll', () => {
    const { controller } = createController(false);
    // Exactly on the pole, world Z is the view axis and fixes no roll, so
    // releasing to it would spin the picture at the first touch.
    const v = new THREE.Vector3(1, 0, 0);
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: v
    });
    controller.stepTween(performance.now() + 10_000);
    const before = controller.activeCamera.quaternion.clone();
    controller.beginOrbitDrag();
    controller.controls.update();
    expect(controller.activeCamera.quaternion.angleTo(before)).toBeLessThan(
      1e-5
    );
    controller.endOrbitDrag();
    controller.dispose();
  });

  it('orbits over the top without stopping at the pole', () => {
    const { controller } = createController(true);
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    const camera = controller.activeCamera;
    const height = Math.max(
      (controller.controls.domElement as HTMLElement).clientHeight,
      1
    );
    // A downward drag worth 135° in OrbitControls' scale: up past the top
    // view and down the far side.
    const pixels = ((3 * Math.PI) / 4) * (height / (2 * Math.PI));
    controller.beginOrbitDrag();
    for (let step = 0; step < 30; step += 1) {
      controller.orbitByPixels(0, pixels / 30);
    }
    controller.endOrbitDrag();
    const offset = camera.position.clone().sub(controller.controls.target);
    const distance = offset.length();
    expect(distance).toBeCloseTo(150, 6);
    // From the front (−Y), 135° over the top lands behind (+Y) and above.
    expect(offset.y / distance).toBeCloseTo(Math.SQRT1_2, 6);
    expect(offset.z / distance).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Math.abs(offset.x)).toBeLessThan(1e-9);
    // Over the top, the view is upside down: screen up points at world −Z.
    const screenUp = new THREE.Vector3(0, 1, 0).applyQuaternion(
      camera.quaternion
    );
    expect(screenUp.z).toBeLessThan(-0.5);
    expect(camera.up.z).toBe(-1);

    // Keep going the whole way round: back to the front view, right way up.
    controller.beginOrbitDrag();
    const rest = ((5 * Math.PI) / 4) * (height / (2 * Math.PI));
    for (let step = 0; step < 50; step += 1) {
      controller.orbitByPixels(0, rest / 50);
    }
    controller.endOrbitDrag();
    const back = camera.position.clone().sub(controller.controls.target);
    expect(
      back.normalize().distanceTo(new THREE.Vector3(0, -1, 0))
    ).toBeLessThan(1e-6);
    expect(
      new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).z
    ).toBeCloseTo(1, 6);
    controller.dispose();
  });

  it('keeps a horizontal drag moving the model with the hand when upside down', () => {
    const { controller } = createController(true);
    const camera = controller.activeCamera;
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    const screenX = (point: THREE.Vector3) => {
      camera.updateMatrixWorld(true);
      return point.clone().project(camera).x;
    };
    // A point on the near side of the target, toward the camera.
    const marker = () =>
      camera.position
        .clone()
        .sub(controller.controls.target)
        .setZ(0)
        .setLength(10);
    const dragRight = () => {
      controller.beginOrbitDrag();
      controller.orbitByPixels(20, 0);
      controller.endOrbitDrag();
    };
    let point = marker();
    let before = screenX(point);
    dragRight();
    const uprightShift = screenX(point) - before;
    expect(uprightShift).toBeGreaterThan(0);

    // Over the top to an upside-down view from behind.
    const height = Math.max(
      (controller.controls.domElement as HTMLElement).clientHeight,
      1
    );
    controller.beginOrbitDrag();
    for (let step = 0; step < 30; step += 1) {
      controller.orbitByPixels(
        0,
        (((3 * Math.PI) / 4) * (height / (2 * Math.PI))) / 30
      );
    }
    controller.endOrbitDrag();
    expect(
      new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).z
    ).toBeLessThan(0);
    point = marker();
    before = screenX(point);
    dragRight();
    expect(screenX(point) - before).toBeGreaterThan(0);
    controller.dispose();
  });

  it('holds a requested roll with reduced motion too', () => {
    const { controller } = createController(true);
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: new THREE.Vector3(1, 0, 0)
    });
    const camera = controller.activeCamera;
    camera.updateMatrixWorld(true);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    expect(up.x).toBeCloseTo(1, 6);
    controller.dispose();
  });

  it('keeps canvas rotation locked through a projection switch (sketch mode)', () => {
    const { controller } = createController(false);
    // Sketch entry locks rotation, then its glide lands by switching to
    // orthographic, which rebuilds the orbit controls.
    controller.setRotationLocked(true);
    expect(controller.controls.enableRotate).toBe(false);
    controller.applyProjection('orthographic');
    expect(controller.controls.enableRotate).toBe(false);
    controller.applyProjection('perspective');
    expect(controller.controls.enableRotate).toBe(false);
    // Leaving the sketch hands rotation back, and later rebuilds keep it.
    controller.setRotationLocked(false);
    expect(controller.controls.enableRotate).toBe(true);
    controller.applyProjection('orthographic');
    expect(controller.controls.enableRotate).toBe(true);
    controller.dispose();
  });

  it('cancels an active external orbit and pending settle on dispose', () => {
    const { controller, requestRender, onViewChange, onViewSettled } =
      createController(false);
    controller.beginOrbitDrag();
    controller.orbitByPixels(12, -6);
    const rendersAtDispose = requestRender.mock.calls.length;
    const changesAtDispose = onViewChange.mock.calls.length;
    const settlesAtDispose = onViewSettled.mock.calls.length;

    expect(() => controller.dispose()).not.toThrow();
    vi.runOnlyPendingTimers();
    controller.endOrbitDrag();
    controller.orbitByPixels(12, -6);

    expect(controller.stepOrbit(performance.now() + 1_000)).toBe(false);
    expect(requestRender).toHaveBeenCalledTimes(rendersAtDispose);
    expect(onViewChange).toHaveBeenCalledTimes(changesAtDispose);
    expect(onViewSettled).toHaveBeenCalledTimes(settlesAtDispose);
    expect(() => controller.dispose()).not.toThrow();
  });
});

/**
 * One clock for the frame timestamps handed to `stepOrbit`, the
 * `performance.now()` the controller reads at release, and its settle timer,
 * as in the browser: a slow frame lets that timer fire between frames.
 */
function frameClock(start = 5_000) {
  let at = start;
  vi.spyOn(performance, 'now').mockImplementation(() => at);
  return {
    tick(ms: number) {
      at += ms;
      vi.advanceTimersByTime(ms);
      return at;
    }
  };
}

/**
 * Drags the external orbit through the same 240 px over 200 ms of frames,
 * releases it, and replays the render loop at `hz` until the controller
 * reports idle. Times are ms from release, which follows the last drag frame.
 */
function flickAndRelease(hz: number) {
  const { controller, onViewSettled } = createController(false);
  const clock = frameClock();
  const frameMs = 1000 / hz;
  controller.beginOrbitDrag();
  const dragFrames = Math.max(1, Math.round(hz * 0.2));
  let now = 0;
  for (let frame = 0; frame < dragFrames; frame += 1) {
    now = clock.tick(frameMs);
    controller.orbitByPixels(240 / dragFrames, 0);
    controller.stepOrbit(now);
  }
  const releasedAt = now;
  controller.endOrbitDrag();
  const azimuths: number[] = [controller.controls.getAzimuthalAngle()];
  let lastMoveAt = releasedAt;
  let idleFrames = 0;
  for (let frame = 0; frame < 600 && idleFrames < 10; frame += 1) {
    now = clock.tick(frameMs);
    const moving = controller.stepOrbit(now);
    const azimuth = controller.controls.getAzimuthalAngle();
    if (moving) {
      // Once idle, the loop stays idle: no late landing wakes it.
      expect(idleFrames).toBe(0);
      lastMoveAt = now;
      azimuths.push(azimuth);
    } else {
      idleFrames += 1;
      expect(azimuth).toBeCloseTo(azimuths.at(-1) ?? Number.NaN, 12);
    }
  }
  const steps = azimuths.slice(1).map((value, index) => {
    return value - (azimuths[index] ?? value);
  });
  return {
    controller,
    onViewSettled,
    frameMs,
    settleMs: lastMoveAt - releasedAt,
    restingPosition: controller.activeCamera.position.clone(),
    steps
  };
}

/** The last persisted pose sits at `position`, to floating-point rounding. */
function expectLastPersistedAt(
  onViewSettled: ReturnType<typeof vi.fn>,
  position: THREE.Vector3
) {
  const persisted = onViewSettled.mock.lastCall?.[0] as
    { position: THREE.Vector3Tuple } | undefined;
  expect(persisted).toBeDefined();
  expect(
    new THREE.Vector3(...(persisted?.position ?? [NaN, NaN, NaN])).distanceTo(
      position
    )
  ).toBeLessThan(1e-9);
}

describe('CameraController turntable orbit', () => {
  /** Pixels of vertical drag OrbitControls turns into `radians`. */
  const pixelsFor = (radians: number) => (radians * 600) / (2 * Math.PI);

  function frontView(controller: CameraController) {
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
  }

  function dragDown(controller: CameraController, radians: number) {
    controller.beginOrbitDrag();
    for (let step = 0; step < 30; step += 1) {
      controller.orbitByPixels(0, pixelsFor(radians) / 30);
    }
    controller.endOrbitDrag();
  }

  function viewDirection(controller: CameraController) {
    return controller.activeCamera.position
      .clone()
      .sub(controller.controls.target)
      .normalize();
  }

  function screenUpZ(camera: THREE.Camera) {
    return new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).z;
  }

  it('stops a vertical drag at the top view, right way up', () => {
    const { controller } = createController(true, () => 'turntable');
    frontView(controller);
    dragDown(controller, (3 * Math.PI) / 4);
    // 135° from the front would carry a free orbit 45° past the top; the
    // turntable parks on it.
    expect(viewDirection(controller).z).toBeCloseTo(1, 9);
    expect(controller.activeCamera.up.toArray()).toEqual([0, 0, 1]);
    expect(controller.capture()).not.toHaveProperty('up');
    controller.dispose();
  });

  it('turns an upside-down view right way up as an orbit starts', () => {
    let mode: OrbitMode = 'free';
    const { controller } = createController(true, () => mode);
    const camera = controller.activeCamera;
    frontView(controller);
    dragDown(controller, (3 * Math.PI) / 4);
    expect(screenUpZ(camera)).toBeLessThan(-0.5);

    // Switched live, with no rebuild: the next orbit takes the view back on
    // world up, looking the same way, and it then stops at the pole.
    mode = 'turntable';
    const looking = viewDirection(controller);
    controller.beginOrbitDrag();
    controller.controls.update();
    expect(camera.up.toArray()).toEqual([0, 0, 1]);
    expect(screenUpZ(camera)).toBeGreaterThan(0.5);
    expect(viewDirection(controller).distanceTo(looking)).toBeLessThan(1e-9);
    controller.endOrbitDrag();
    dragDown(controller, -Math.PI);
    expect(viewDirection(controller).z).toBeCloseTo(-1, 9);
    expect(screenUpZ(camera)).toBeGreaterThan(0);

    // And switched back, a drag tumbles straight over the pole again.
    mode = 'free';
    frontView(controller);
    dragDown(controller, (3 * Math.PI) / 4);
    expect(viewDirection(controller).y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(screenUpZ(camera)).toBeLessThan(-0.5);
    controller.dispose();
  });
});

describe('CameraController orbit release glide', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('settles within 200 ms of release at 60 Hz, then reports idle', () => {
    const { controller, onViewSettled, settleMs, steps } = flickAndRelease(60);
    // Premise: the release carried residual velocity into a visible glide.
    expect(steps.length).toBeGreaterThan(3);
    expect(settleMs).toBeLessThanOrEqual(200 + 1e-6);
    // The idle frames replayed past the settle delay, so the landed pose is
    // already persisted. Idle frames still run OrbitControls' update, which
    // re-derives the pose from spherical coordinates, so compare to rounding.
    const rest = controller.activeCamera.position.clone();
    expectLastPersistedAt(onViewSettled, rest);
    // Idle: further frames neither move nor wake the loop.
    expect(controller.stepOrbit(20_000)).toBe(false);
    expect(controller.stepOrbit(20_016)).toBe(false);
    expect(controller.activeCamera.position.distanceTo(rest)).toBeLessThan(
      1e-9
    );
    controller.dispose();
  });

  it('decays monotonically with no overshoot', () => {
    const { controller, steps } = flickAndRelease(60);
    const direction = Math.sign(steps[0] ?? 0);
    expect(direction).not.toBe(0);
    steps.forEach((step, index) => {
      expect(Math.sign(step)).toBe(direction);
      if (index > 0) {
        expect(Math.abs(step)).toBeLessThan(Math.abs(steps[index - 1] ?? 0));
      }
    });
    controller.dispose();
  });

  it.each([5, 10, 30, 120, 144])(
    'lands on the first frame at or past 200 ms, on the same pose, at %i Hz',
    (hz) => {
      const reference = flickAndRelease(60);
      const run = flickAndRelease(hz);
      // Wall-clock from release: a slow first frame does not push it later.
      expect(run.settleMs).toBeGreaterThanOrEqual(200 - 1e-6);
      expect(run.settleMs).toBeLessThan(200 + run.frameMs - 1e-6);
      // The same drag leaves the same residue, and the glide plays all of it
      // out, so the resting pose does not depend on the frame rate.
      expect(
        run.restingPosition.distanceTo(reference.restingPosition)
      ).toBeLessThan(1e-6);
      reference.controller.dispose();
      run.controller.dispose();
    }
  );

  it('keeps the settle timer from landing a frame-starved glide early', () => {
    const reference = flickAndRelease(60);
    const { controller, onViewSettled } = createController(false);
    const clock = frameClock();
    controller.beginOrbitDrag();
    controller.orbitByPixels(240, 0);
    controller.stepOrbit(clock.tick(200));
    controller.endOrbitDrag();
    const released = controller.activeCamera.position.clone();
    const settlesAtRelease = onViewSettled.mock.calls.length;
    // 5 Hz: the settle delay passes before the next frame. No jump, and
    // nothing is persisted mid-glide.
    clock.tick(120);
    expect(controller.activeCamera.position.distanceTo(released)).toBe(0);
    expect(onViewSettled).toHaveBeenCalledTimes(settlesAtRelease);
    // The first frame at the cap lands the glide on the curve's end.
    expect(controller.stepOrbit(clock.tick(80))).toBe(true);
    expect(
      controller.activeCamera.position.distanceTo(reference.restingPosition)
    ).toBeLessThan(1e-6);
    const landed = controller.capture();
    // Persisted once the landing settles, and not before.
    clock.tick(120);
    expect(onViewSettled).toHaveBeenCalledTimes(settlesAtRelease + 1);
    expectLastPersistedAt(onViewSettled, new THREE.Vector3(...landed.position));
    expect(controller.stepOrbit(clock.tick(16))).toBe(false);
    reference.controller.dispose();
    controller.dispose();
  });

  it('lands a glide that gets no frames once the cap has passed', () => {
    const { controller, onViewSettled } = createController(false);
    const clock = frameClock();
    controller.beginOrbitDrag();
    controller.orbitByPixels(240, 0);
    controller.stepOrbit(clock.tick(16));
    controller.endOrbitDrag();
    const released = controller.activeCamera.position.clone();
    // A hidden tab draws nothing; the settle path lands it after the cap.
    clock.tick(150);
    expect(controller.activeCamera.position.distanceTo(released)).toBe(0);
    clock.tick(200);
    expect(
      controller.activeCamera.position.distanceTo(released)
    ).toBeGreaterThan(0);
    expect(onViewSettled).toHaveBeenLastCalledWith(controller.capture());
    expect(controller.stepOrbit(clock.tick(16))).toBe(false);
    controller.dispose();
  });

  it('hands a grab mid-glide back to tight tracking with no late landing', () => {
    const { controller } = createController(false);
    const clock = frameClock();
    const frameMs = 1000 / 60;
    controller.beginOrbitDrag();
    for (let frame = 0; frame < 12; frame += 1) {
      controller.orbitByPixels(20, 0);
      controller.stepOrbit(clock.tick(frameMs));
    }
    controller.endOrbitDrag();
    expect(controller.stepOrbit(clock.tick(frameMs))).toBe(true);
    // Held still, the residue drains on the drag regime's steady decay; a
    // glide left armed would land it all in one jump at the 200 ms cap.
    controller.beginOrbitDrag();
    let previous = controller.controls.getAzimuthalAngle();
    let previousStep = Infinity;
    for (let frame = 0; frame < 30; frame += 1) {
      controller.stepOrbit(clock.tick(frameMs));
      const azimuth = controller.controls.getAzimuthalAngle();
      const step = Math.abs(azimuth - previous);
      expect(step).toBeLessThanOrEqual(previousStep + 1e-12);
      previous = azimuth;
      previousStep = step;
    }
    controller.endOrbitDrag();
    controller.dispose();
  });
});

describe('CameraController wheel device detection', () => {
  it('zooms an accelerated slow notch instead of panning it', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel, onViewChange } = createController();
    const target = controller.controls.target.clone();
    const distance = orbitDistance(controller);
    clock.next();
    // macOS acceleration: a slow wheel notch reaches the page as a few
    // pixels, finer than the old classifier's notch threshold.
    const event = wheel({ deltaY: -4 });
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    // No pan: the target stays put and nothing was published synchronously.
    expect(controller.controls.target).toEqual(target);
    expect(onViewChange).not.toHaveBeenCalled();
    // A zoom was queued instead, and it moves the camera in.
    controller.stepZoom(1_000);
    expect(orbitDistance(controller)).toBeLessThan(distance);
    clock.restore();
    controller.dispose();
  });

  it('pans a remembered trackpad and reports a newly proved one', () => {
    const memory = { read: vi.fn(() => null), write: vi.fn() };
    const onWheelDeviceLearned = vi.fn();
    const host = fakeElement(800, 600);
    const controller = new CameraController({
      host,
      domElement: fakeElement(800, 600),
      requestRender: vi.fn(),
      onViewChange: vi.fn(),
      onViewSettled: vi.fn(),
      reducedMotion: () => true,
      zoomToCursor: () => true,
      middleDrag: () => 'pan',
      wheelDeviceMemory: memory,
      onWheelDeviceLearned
    });
    const listener = (
      host.addEventListener as unknown as ReturnType<typeof vi.fn>
    ).mock.calls.find((call) => call[0] === 'wheel')?.[1] as (
      event: FakeWheelEvent
    ) => void;
    const packet = (overrides: Partial<FakeWheelEvent>): FakeWheelEvent => ({
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      buttons: 0,
      clientX: 400,
      clientY: 300,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      ...overrides
    });
    expect(memory.read).toHaveBeenCalledTimes(1);

    let at = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    // A diagonal swipe proves the trackpad once, and only once.
    listener(packet({ deltaX: 2, deltaY: -9 }));
    at += 16;
    listener(packet({ deltaX: 1, deltaY: -12 }));
    expect(memory.write).toHaveBeenCalledTimes(1);
    expect(memory.write).toHaveBeenCalledWith('trackpad');
    expect(onWheelDeviceLearned).toHaveBeenCalledTimes(1);

    // The next gesture pans on vertical motion rather than zooming.
    at += 1_000;
    const target = controller.controls.target.clone();
    listener(packet({ deltaY: -6 }));
    expect(controller.controls.target).not.toEqual(target);
    expect(controller.stepZoom(at)).toBe(false);
    controller.dispose();
  });
});

describe('CameraController wheel zoom', () => {
  it('reports a buttonless pan only when the wheel input is accepted as pan', () => {
    const onTrackpadPan = vi.fn();
    const { controller, wheel } = createController(false, undefined, {
      onTrackpadPan,
      pointerNavigation: () => 'trackpad'
    });
    wheel({ ctrlKey: true });
    wheel({ deltaX: 4, deltaY: 10, buttons: 1 });
    expect(onTrackpadPan).not.toHaveBeenCalled();
    wheel({ deltaX: 4, deltaY: 10 });
    expect(onTrackpadPan).toHaveBeenCalledOnce();
    expect(controller.gestureHeld).toBe(false);
    controller.controls.enablePan = false;
    wheel({ deltaX: 4, deltaY: 10 });
    expect(onTrackpadPan).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it('keeps trackpad pan inert while controls or panning are disabled', () => {
    const { controller, wheel } = createController(false);
    const before = controller.capture();
    controller.controls.enabled = false;
    wheel({ deltaX: 4, deltaY: 10 });
    expect(controller.capture()).toEqual(before);
    controller.controls.enabled = true;
    controller.controls.enablePan = false;
    const disabledPan = wheel({ deltaX: 4, deltaY: 10 });
    expect(disabledPan.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(controller.capture()).toEqual(before);
    controller.dispose();
    wheel({ deltaX: 4, deltaY: 10 });
    expect(controller.capture()).toEqual(before);
  });

  it('swallows trackpad pan while a modeling button or external orbit is held', () => {
    const { controller, wheel } = createController(false);
    const before = controller.capture();
    const held = wheel({ deltaX: 4, deltaY: 10, buttons: 1 });
    expect(held.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(controller.capture()).toEqual(before);
    controller.beginOrbitDrag();
    const orbit = wheel({ deltaX: 4, deltaY: 10 });
    expect(orbit.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(controller.capture()).toEqual(before);
    controller.endOrbitDrag();
    controller.dispose();
  });

  it('swallows a wheel packet while an external orbit or a button is held', () => {
    const { controller, wheel } = createController(false);
    const before = controller.capture();

    controller.beginOrbitDrag();
    const duringOrbit = wheel();
    // Claimed, so OrbitControls' own handler cannot dolly it in one frame.
    expect(duringOrbit.preventDefault).toHaveBeenCalledTimes(1);
    expect(duringOrbit.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(controller.stepZoom(1_000)).toBe(false);
    controller.endOrbitDrag();

    const withButton = wheel({ buttons: 1 });
    expect(withButton.preventDefault).toHaveBeenCalledTimes(1);
    expect(withButton.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(controller.stepZoom(1_016)).toBe(false);

    expect(controller.capture()).toEqual(before);
    controller.dispose();
  });

  it('spreads a burst across bounded frames even with reduced motion on', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    const start = orbitDistance(controller);
    const notches = 10;
    for (let notch = 0; notch < notches; notch += 1) {
      clock.next();
      expect(wheel().stopImmediatePropagation).toHaveBeenCalledTimes(1);
    }

    const frameMs = 1000 / 60;
    const distances = drainZoom(controller, frameMs);
    // The burst asked for ~46% closer; one frame may bring at most ~10%.
    expect(distances.length).toBeGreaterThan(1);
    let previous = start;
    for (const distance of distances) {
      expect(distance).toBeLessThanOrEqual(previous);
      expect(Math.log(previous / distance)).toBeLessThanOrEqual(
        6 * (frameMs / 1000) + 1e-9
      );
      previous = distance;
    }
    expect(distances.at(-1)).toBeCloseTo(
      start * Math.exp(-notches * NOTCH_LOG_SCALE),
      8
    );
    clock.restore();
    controller.dispose();
  });

  it('reverses mid-zoom without overshoot and lands on the net framing', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(false);
    const start = orbitDistance(controller);
    for (let notch = 0; notch < 4; notch += 1) {
      clock.next();
      wheel({ deltaY: -WHEEL_NOTCH_DELTA });
    }
    // Part way in: the first frames have to be moving closer.
    let now = 1_000;
    const frameMs = 1000 / 60;
    for (let frame = 0; frame < 3; frame += 1) {
      expect(controller.stepZoom(now)).toBe(true);
      now += frameMs;
    }
    const atReversal = orbitDistance(controller);
    expect(atReversal).toBeLessThan(start);

    for (let notch = 0; notch < 6; notch += 1) {
      clock.next();
      wheel({ deltaY: WHEEL_NOTCH_DELTA });
    }
    const distances: number[] = [];
    for (let frame = 0; frame < 600; frame += 1) {
      const zooming = controller.stepZoom(now);
      distances.push(orbitDistance(controller));
      if (!zooming) {
        break;
      }
      now += frameMs;
    }
    // Reversal takes effect on the very next frame and never doubles back.
    let previous = atReversal;
    for (const distance of distances) {
      expect(distance).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(Math.log(distance / previous)).toBeLessThanOrEqual(
        8 * (frameMs / 1000) + 1e-9
      );
      previous = distance;
    }
    // Four notches in, six out: the same framing as two notches out.
    expect(distances.at(-1)).toBeCloseTo(
      start * Math.exp(2 * NOTCH_LOG_SCALE),
      8
    );
    clock.restore();
    controller.dispose();
  });

  it('follows a trackpad pinch 1:1 on the next frame, without acceleration', () => {
    let at = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => at);
    const { controller, wheel } = createController(false);
    const start = orbitDistance(controller);
    let now = 1_000;
    const frameMs = 1000 / 60;
    // A steady pinch: each 60 Hz frame spreads the fingers by e^0.05.
    for (let frame = 1; frame <= 20; frame += 1) {
      at += frameMs;
      const packet = wheel({ ctrlKey: true, deltaY: -5 });
      expect(packet.preventDefault).toHaveBeenCalledTimes(1);
      // Settles within the frame that follows the packet: no queued tail.
      expect(controller.stepZoom(now)).toBe(false);
      now += frameMs;
      // Packet n always lands at e^(-0.05 n): the rate never compounds.
      expect(orbitDistance(controller)).toBeCloseTo(
        start * Math.exp(-0.05 * frame),
        8
      );
    }
    spy.mockRestore();
    controller.dispose();
  });

  it('keeps a wheel burst bounded when a pinch lands beside it', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    const start = orbitDistance(controller);
    clock.next();
    wheel();
    clock.next();
    wheel();
    // The pinch arrives last, before any frame has drawn the notches.
    wheel({ ctrlKey: true, deltaY: -2 });
    const frameMs = 1000 / 60;
    const distances = drainZoom(controller, frameMs);
    // First frame: the whole pinch, but the notches only at their own
    // reduced-motion ramp, never the pinch's.
    expect(Math.log(start / distances[0]!)).toBeCloseTo(
      0.02 + 6 * (frameMs / 1000),
      9
    );
    expect(distances.length).toBeGreaterThan(1);
    expect(distances.at(-1)).toBeCloseTo(
      start * Math.exp(-2 * NOTCH_LOG_SCALE - 0.02),
      8
    );
    clock.restore();
    controller.dispose();
  });

  it.each([
    [120, -15, 2, true],
    [120, -15, 2, false],
    // Below 60 Hz a packet after a settled or empty frame takes at most a
    // nominal frame (0.2), spilling one frame; it never exceeds the bound.
    [20, -25, 2, true],
    [20, -25, 2, false]
  ])(
    'bounds a pinch by the measured %d Hz frame (delta %d, %d frames, settled first: %s)',
    (hz, deltaY, frames, settledFirst) => {
      const { controller, wheel } = createController(false);
      const frameMs = 1000 / hz;
      // A steady loop at this rate; the last frame either settles a pinch
      // packet or draws nothing.
      let now = 1_000;
      expect(controller.stepZoom(now)).toBe(false);
      now += frameMs;
      if (settledFirst) wheel({ ctrlKey: true, deltaY: -5 });
      expect(controller.stepZoom(now)).toBe(false);
      // The next packet arrives before the following frame.
      const before = orbitDistance(controller);
      wheel({ ctrlKey: true, deltaY });
      const steps: number[] = [];
      let previous = before;
      for (let frame = 0; frame < 10; frame += 1) {
        now += frameMs;
        const zooming = controller.stepZoom(now);
        const distance = orbitDistance(controller);
        steps.push(Math.log(previous / distance));
        previous = distance;
        if (!zooming) break;
      }
      expect(steps).toHaveLength(frames);
      for (const step of steps) {
        expect(step).toBeLessThanOrEqual(12 * (frameMs / 1000) + 1e-9);
      }
      expect(Math.log(before / previous)).toBeCloseTo(-deltaY / 100, 9);
      controller.dispose();
    }
  );

  it('gives a wheel burst after any idle frames a nominal first step', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    const start = orbitDistance(controller);
    // Empty frames 80 ms apart look like a 12.5 Hz display, but they are not
    // presenting zoom, so the burst after them cannot spend that interval.
    expect(controller.stepZoom(1_000)).toBe(false);
    expect(controller.stepZoom(1_080)).toBe(false);
    clock.next();
    wheel();
    clock.next();
    wheel();
    expect(controller.stepZoom(1_160)).toBe(true);
    expect(Math.log(start / orbitDistance(controller))).toBeCloseTo(0.1, 9);
    clock.restore();
    controller.dispose();
  });

  it('gives input after a cancelled zoom a nominal first step', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    for (let notch = 0; notch < 3; notch += 1) {
      clock.next();
      wheel();
    }
    expect(controller.stepZoom(1_000)).toBe(true);
    // The projection switch drops the rest; no frame draws for 80 ms.
    controller.applyProjection('orthographic');
    const zoom = controller.orthographic.zoom;
    clock.next();
    wheel();
    clock.next();
    wheel();
    expect(controller.stepZoom(1_080)).toBe(true);
    expect(Math.log(controller.orthographic.zoom / zoom)).toBeCloseTo(0.1, 9);
    clock.restore();
    controller.dispose();
  });

  it('measures a slow loop while it presents a wheel burst', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    const start = orbitDistance(controller);
    for (let notch = 0; notch < 4; notch += 1) {
      clock.next();
      wheel();
    }
    // At 20 Hz: a nominal first frame, then the measured 50 ms per frame.
    expect(controller.stepZoom(1_000)).toBe(true);
    expect(Math.log(start / orbitDistance(controller))).toBeCloseTo(0.1, 9);
    expect(controller.stepZoom(1_050)).toBe(false);
    expect(orbitDistance(controller)).toBeCloseTo(
      start * Math.exp(-4 * NOTCH_LOG_SCALE),
      8
    );
    clock.restore();
    controller.dispose();
  });

  it('gives a wheel burst after zoom settled and idled a nominal first step', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    // A notch lands at 60 Hz, then the loop idles 80 ms.
    expect(controller.stepZoom(1_000 - 1000 / 60)).toBe(false);
    clock.next();
    wheel();
    expect(controller.stepZoom(1_000)).toBe(false);
    const start = orbitDistance(controller);
    clock.next();
    wheel();
    clock.next();
    wheel();
    expect(controller.stepZoom(1_080)).toBe(true);
    // One 60 Hz frame of reduced motion's ramp, not the idle stretch.
    expect(Math.log(start / orbitDistance(controller))).toBeCloseTo(0.1, 9);
    clock.restore();
    controller.dispose();
  });

  it('gives a wheel burst after an idle frame a nominal first step', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(true);
    const start = orbitDistance(controller);
    // An idle frame, then two notches just before a frame 80 ms later.
    expect(controller.stepZoom(1_000)).toBe(false);
    clock.next();
    wheel();
    clock.next();
    wheel();
    expect(controller.stepZoom(1_080)).toBe(true);
    // Reduced motion's ramp over one nominal frame, not the idle gap.
    expect(Math.log(start / orbitDistance(controller))).toBeCloseTo(0.1, 9);
    // The rest follows on the next frame.
    expect(controller.stepZoom(1_096)).toBe(false);
    expect(orbitDistance(controller)).toBeCloseTo(
      start * Math.exp(-2 * NOTCH_LOG_SCALE),
      8
    );
    clock.restore();
    controller.dispose();
  });

  it('drops the remainder on a projection switch and zooms the new camera', () => {
    const clock = isolatedNotchClock();
    const { controller, wheel } = createController(false);
    clock.next();
    wheel();
    expect(controller.stepZoom(1_000)).toBe(true);

    controller.applyProjection('orthographic');
    const afterSwitch = controller.capture();
    expect(controller.stepZoom(1_016)).toBe(false);
    expect(controller.capture()).toEqual(afterSwitch);

    clock.next();
    wheel();
    const zooms: number[] = [];
    let now = 2_000;
    for (let frame = 0; frame < 600; frame += 1) {
      const zooming = controller.stepZoom(now);
      zooms.push(controller.orthographic.zoom);
      if (!zooming) {
        break;
      }
      now += 1000 / 60;
    }
    expect(zooms.length).toBeGreaterThan(1);
    let previous = afterSwitch.orthographicZoom;
    for (const zoom of zooms) {
      expect(zoom).toBeGreaterThanOrEqual(previous);
      previous = zoom;
    }
    // One notch in on the orthographic camera is the same ratio as in
    // perspective, applied to zoom instead of distance.
    expect(zooms.at(-1)).toBeCloseTo(
      afterSwitch.orthographicZoom * Math.exp(NOTCH_LOG_SCALE),
      8
    );
    clock.restore();
    controller.dispose();
  });
});

describe('CameraController view direction', () => {
  const liveDirection = (controller: CameraController) =>
    controller.activeCamera.position
      .clone()
      .sub(controller.controls.target)
      .normalize();

  it('keeps the perspective master on an orthographic orbit', () => {
    // Fit reads its direction from the perspective master and every glide
    // starts from it; an ortho orbit used to leave it on the old view.
    const { controller } = createController();
    controller.applyProjection('orthographic');
    const halfHeight = controller.orthographic.top;
    controller.beginOrbitDrag();
    controller.orbitByPixels(200, -40);
    controller.endOrbitDrag();

    const ortho = liveDirection(controller);
    const master = controller.perspective.position
      .clone()
      .sub(controller.controls.target)
      .normalize();
    expect(master.distanceTo(ortho)).toBeLessThan(1e-9);
    expect(controller.viewDirection().distanceTo(ortho)).toBeLessThan(1e-9);

    // Re-mirroring the master reproduces the same ortho picture.
    const zoom = controller.orthographic.zoom;
    controller.syncOrthographic(false);
    expect(controller.orthographic.top).toBeCloseTo(halfHeight, 9);
    expect(controller.orthographic.zoom).toBe(zoom);
    expect(liveDirection(controller).distanceTo(ortho)).toBeLessThan(1e-9);
    controller.dispose();
  });

  it('starts an orthographic glide from the live view, not a stale one', () => {
    const { controller } = createController(false);
    controller.applyProjection('orthographic');
    controller.beginOrbitDrag();
    controller.orbitByPixels(240, 0);
    controller.endOrbitDrag();
    // Let the damping tail settle, so the glide's start is the view now.
    vi.advanceTimersByTime(2_000);
    const before = liveDirection(controller);
    const target = controller.controls.target.clone();
    controller.startTween({
      position: target.clone().addScaledVector(before, 300),
      target,
      near: 0.1,
      far: 4000
    });
    controller.stepTween(performance.now());
    expect(liveDirection(controller).distanceTo(before)).toBeLessThan(1e-6);
    controller.dispose();
  });

  it('reports the destination of a glide in flight', () => {
    const { controller } = createController(false);
    const front = new THREE.Vector3(0, -1, 0);
    controller.startTween({
      position: front.clone().multiplyScalar(200),
      target: new THREE.Vector3(),
      near: 0.1,
      far: 4000
    });
    expect(controller.viewDirection().distanceTo(front)).toBeLessThan(1e-9);
    controller.cancelTween();
    expect(
      controller.viewDirection().distanceTo(liveDirection(controller))
    ).toBeLessThan(1e-9);
    controller.dispose();
  });
});

describe('CameraController teardown', () => {
  /** What the controller's Control-key handlers test events against. */
  class ControlKeyEvent {
    constructor(readonly key: string) {}
  }

  /** A root node that keeps the listeners still registered on it. */
  function trackingRoot() {
    const live: { type: string; listener: unknown; capture: boolean }[] = [];
    const captureOf = (options: unknown) =>
      typeof options === 'boolean'
        ? options
        : Boolean((options as { capture?: boolean } | undefined)?.capture);
    const find = (type: string, listener: unknown, options: unknown) =>
      live.findIndex(
        (entry) =>
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === captureOf(options)
      );
    return {
      live,
      addEventListener(type: string, listener: unknown, options?: unknown) {
        if (find(type, listener, options) < 0) {
          live.push({ type, listener, capture: captureOf(options) });
        }
      },
      removeEventListener(type: string, listener: unknown, options?: unknown) {
        const index = find(type, listener, options);
        if (index >= 0) {
          live.splice(index, 1);
        }
      }
    };
  }

  it('leaves no key listener on the document after its canvas is detached', () => {
    // The viewer is torn down after React has detached its canvas, when the
    // canvas is its own root node. OrbitControls removes its Control-key
    // interceptors from that root, so they stayed on the document and kept
    // every retired viewer's canvas and WebGL context reachable.
    vi.stubGlobal('KeyboardEvent', ControlKeyEvent);
    const root = trackingRoot();
    const canvas = fakeElement(800, 600);
    let attached = true;
    canvas.getRootNode = () => (attached ? root : canvas) as unknown as Node;
    const controller = new CameraController({
      host: fakeElement(800, 600),
      domElement: canvas,
      requestRender: vi.fn(),
      onViewChange: vi.fn(),
      onViewSettled: vi.fn(),
      reducedMotion: () => true,
      zoomToCursor: () => true,
      middleDrag: () => 'pan'
    });
    // Control is down at teardown, so OrbitControls' keyup interceptor is
    // registered as well.
    for (const { type, listener } of [...root.live]) {
      if (type === 'keydown') {
        (listener as (event: unknown) => void)(new ControlKeyEvent('Control'));
      }
    }
    expect(root.live.map((entry) => entry.type).sort()).toEqual([
      'keydown',
      'keydown',
      'keyup',
      'keyup'
    ]);

    attached = false;
    controller.dispose();
    expect(root.live).toEqual([]);
  });
});

describe('CameraController field of view', () => {
  /** Half the height the perspective view spans at the orbit target. */
  function spanAtTarget(controller: CameraController) {
    const camera = controller.perspective;
    return (
      camera.position.distanceTo(controller.controls.target) *
      Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    );
  }

  it('restores a pose saved at another field of view with its framing', () => {
    const first = createController();
    const span = spanAtTarget(first.controller);
    const saved = first.controller.capture();
    expect(saved.fieldOfView).toBe(45);
    first.controller.dispose();

    // The preference changed while the project was closed.
    const { controller } = createController();
    controller.setFieldOfView(70);
    controller.restore(saved, 'perspective');
    expect(controller.fieldOfView).toBe(70);
    expect(spanAtTarget(controller)).toBeCloseTo(span, 9);
    expect(controller.controls.target.toArray()).toEqual(saved.target);
    controller.dispose();
  });

  it('widens the clipping range for a pose reopened at a narrower field of view', () => {
    const first = createController();
    first.controller.setFieldOfView(90);
    const saved = first.controller.capture();
    first.controller.dispose();

    const { controller } = createController();
    controller.setFieldOfView(15);
    const { near, far } = controller.perspective;
    controller.restore(saved, 'perspective');
    const distance = controller.perspective.position.distanceTo(
      controller.controls.target
    );
    expect(controller.perspective.far).toBeGreaterThan(far);
    expect(controller.perspective.far).toBeGreaterThan(distance * 1.5);
    expect(controller.perspective.near).toBe(near);

    // Back the other way the planes keep their range rather than shrink.
    const wide = createController();
    wide.controller.setFieldOfView(90);
    const before = { ...wide.controller.perspective };
    wide.controller.restore({ ...saved, fieldOfView: 15 }, 'perspective');
    expect(wide.controller.perspective.far).toBe(before.far);
    expect(wide.controller.perspective.near).toBeLessThan(before.near);
    wide.controller.dispose();
    controller.dispose();
  });

  it('restores a pose saved before the field of view was recorded as given', () => {
    const first = createController();
    const { fieldOfView: _unrecorded, ...legacy } = first.controller.capture();
    first.controller.dispose();
    const { controller } = createController();
    controller.setFieldOfView(70);
    controller.restore(legacy, 'perspective');
    controller.perspective.position.toArray().forEach((value, axis) => {
      expect(value).toBeCloseTo(legacy.position[axis]!, 9);
    });
    controller.dispose();
  });

  it('restores a pose with an out-of-range field of view as unrecorded', () => {
    const first = createController();
    const saved = first.controller.capture();
    first.controller.dispose();
    const { controller } = createController();
    controller.setFieldOfView(70);
    for (const fieldOfView of [179, 5, 120]) {
      controller.restore({ ...saved, fieldOfView }, 'perspective');
      controller.perspective.position.toArray().forEach((value, axis) => {
        expect(value).toBeCloseTo(saved.position[axis]!, 9);
      });
    }
    controller.dispose();
  });

  it('keeps the framing while the depth cue changes', () => {
    const { controller, onViewChange } = createController();
    const span = spanAtTarget(controller);
    const direction = controller.viewDirection();
    const near = controller.perspective.near;
    controller.setFieldOfView(25);
    expect(controller.fieldOfView).toBe(25);
    expect(spanAtTarget(controller)).toBeCloseTo(span, 9);
    // Along the same axis, and further out: a narrower view stands back.
    expect(controller.viewDirection().angleTo(direction)).toBeLessThan(1e-9);
    expect(orbitDistance(controller)).toBeGreaterThan(150);
    expect(controller.perspective.near).toBeGreaterThan(near);
    expect(onViewChange).toHaveBeenCalled();
    controller.dispose();
  });

  it('clamps to the preference bounds and ignores a repeat', () => {
    const { controller, onViewChange } = createController();
    controller.setFieldOfView(170);
    expect(controller.fieldOfView).toBe(90);
    onViewChange.mockClear();
    controller.setFieldOfView(90);
    expect(onViewChange).not.toHaveBeenCalled();
    controller.setFieldOfView(1);
    expect(controller.fieldOfView).toBe(15);
    controller.dispose();
  });

  it('leaves an orthographic view exactly as it was', () => {
    const { controller } = createController();
    controller.applyProjection('orthographic');
    const before = controller.capture();
    controller.setFieldOfView(70);
    // The picture is untouched; only the recorded field of view moves.
    expect(controller.capture()).toEqual({ ...before, fieldOfView: 70 });
    expect(controller.projection).toBe('orthographic');
    controller.dispose();
  });

  it.each([1, 2.5])(
    'preserves orthographic framing after a FOV change and projection round trip (zoom %s)',
    (zoom) => {
      const { controller } = createController();
      controller.applyProjection('orthographic');
      controller.orthographic.zoom = zoom;
      controller.orthographic.updateProjectionMatrix();
      const span = Math.abs(controller.orthographic.top) / zoom;
      controller.setFieldOfView(70);
      expect(
        Math.abs(controller.orthographic.top) / controller.orthographic.zoom
      ).toBeCloseTo(span, 9);
      controller.applyProjection('perspective');
      expect(spanAtTarget(controller)).toBeCloseTo(span, 9);
      controller.applyProjection('orthographic');
      expect(
        Math.abs(controller.orthographic.top) / controller.orthographic.zoom
      ).toBeCloseTo(span, 9);
      controller.dispose();
    }
  );
});

describe('CameraController span-encoded pinch', () => {
  it('ends a Gecko pinch gesture at a trackpad pan', () => {
    vi.stubGlobal('navigator', {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0'
    });
    let at = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    const { controller, wheel } = createController(false);
    let now = 1_000;
    // Gecko: deltaY = 100 x (previous - current) absolute scale, 1 to 2.
    const pinchToDouble = () => {
      const before = orbitDistance(controller);
      for (let packet = 0; packet < 10; packet += 1) {
        at += 16;
        wheel({ ctrlKey: true, deltaY: -10 });
        now += 16;
        controller.stepZoom(now);
      }
      for (let frame = 0; frame < 10 && controller.stepZoom(now); frame += 1) {
        now += 16;
      }
      return before / orbitDistance(controller);
    };
    expect(pinchToDouble()).toBeCloseTo(2, 8);
    // A pan inside the gesture gap, then the fingers pinch again.
    at += 16;
    wheel({ deltaX: 4, deltaY: 10 });
    expect(pinchToDouble()).toBeCloseTo(2, 8);
    controller.dispose();
  });
});

describe('CameraController touch pinch', () => {
  /** Lets the damping tail of an external gesture land. */
  function settle(controller: CameraController) {
    let now = 2_000;
    for (let frame = 0; frame < 600 && controller.stepOrbit(now); frame += 1) {
      now += 1000 / 60;
    }
  }

  it.each(['perspective', 'orthographic'] as const)(
    'zooms %s by the spread ratio about the midpoint, in for a spread',
    (projection) => {
      const { controller } = createController();
      controller.applyProjection(projection);
      const distance = orbitDistance(controller);
      const zoom = (controller.activeCamera as THREE.OrthographicCamera).zoom;
      controller.beginPinchDrag();
      // The canvas centre lies on the target, so the target stays put.
      controller.zoomByPinch(2, 400, 300);
      controller.zoomByPinch(1.5, 400, 300);
      controller.endOrbitDrag();
      if (projection === 'perspective') {
        expect(orbitDistance(controller)).toBeCloseTo(distance / 3, 9);
      } else {
        expect(
          (controller.activeCamera as THREE.OrthographicCamera).zoom
        ).toBeCloseTo(zoom * 3, 9);
      }
      controller.dispose();
    }
  );

  it('pans content with the finger and keeps the viewing distance', () => {
    const { controller } = createController();
    const target = controller.controls.target.clone();
    const distance = orbitDistance(controller);
    const right = new THREE.Vector3().setFromMatrixColumn(
      controller.activeCamera.matrixWorld,
      0
    );
    controller.beginPinchDrag();
    controller.panByPixels(40, 0);
    controller.endOrbitDrag();
    settle(controller);
    const moved = controller.controls.target.clone().sub(target);
    // Content moving right means the view moving left.
    expect(moved.dot(right)).toBeLessThan(0);
    expect(orbitDistance(controller)).toBeCloseTo(distance, 9);
    controller.dispose();
  });

  it('does nothing outside a pinch, or with panning or zoom turned off', () => {
    const { controller } = createController();
    const before = controller.capture();
    controller.panByPixels(40, 10);
    controller.zoomByPinch(2, 400, 300);
    expect(controller.capture()).toEqual(before);
    controller.beginPinchDrag();
    controller.controls.enablePan = false;
    controller.controls.enableZoom = false;
    controller.panByPixels(40, 10);
    controller.zoomByPinch(2, 400, 300);
    controller.zoomByPinch(Number.NaN, 400, 300);
    controller.endOrbitDrag();
    settle(controller);
    // The damping steps re-derive the pose, so compare within rounding.
    const after = controller.capture();
    after.position.forEach((value, index) =>
      expect(value).toBeCloseTo(before.position[index]!, 9)
    );
    after.target.forEach((value, index) =>
      expect(value).toBeCloseTo(before.target[index]!, 9)
    );
    expect(after.orthographicZoom).toBe(before.orthographicZoom);
    controller.dispose();
  });
});

describe('CameraController saved up', () => {
  /** Orbits a fresh front view `radians` over the top in one drag. */
  function orbitOverTop(controller: CameraController, radians: number) {
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
    const height = 600;
    controller.beginOrbitDrag();
    for (let step = 0; step < 30; step += 1) {
      controller.orbitByPixels(0, (radians * height) / (2 * Math.PI) / 30);
    }
    controller.endOrbitDrag();
  }

  function screenUp(camera: THREE.Camera) {
    camera.updateMatrixWorld(true);
    return new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  }

  it('leaves the up out of a right-way-up pose', () => {
    const { controller } = createController();
    expect(controller.capture()).not.toHaveProperty('up');
    controller.dispose();
  });

  it.each(['perspective', 'orthographic'] as const)(
    'reopens an upside-down view upside down (%s)',
    (projection) => {
      const first = createController();
      orbitOverTop(first.controller, (3 * Math.PI) / 4);
      first.controller.applyProjection(projection);
      const saved = first.controller.capture();
      expect(saved.up).toEqual([0, 0, -1]);
      const expected = first.controller.activeCamera.quaternion.clone();
      first.controller.dispose();

      const { controller } = createController();
      controller.restore(saved, projection);
      const camera = controller.activeCamera;
      expect(camera.quaternion.angleTo(expected)).toBeLessThan(1e-9);
      expect(screenUp(camera).z).toBeLessThan(-0.5);
      // And it stays upside down for the next gesture: a pan keeps it, and
      // an orbit starts from it rather than flipping the picture first.
      controller.beginOrbitDrag();
      controller.controls.update();
      expect(camera.quaternion.angleTo(expected)).toBeLessThan(1e-9);
      controller.endOrbitDrag();
      controller.dispose();
    }
  );

  it('restores a pose saved before the up was recorded right way up', () => {
    const first = createController();
    orbitOverTop(first.controller, (3 * Math.PI) / 4);
    const { up: _unrecorded, ...legacy } = first.controller.capture();
    first.controller.dispose();
    const { controller } = createController();
    controller.restore(legacy, 'perspective');
    expect(controller.perspective.up.toArray()).toEqual([0, 0, 1]);
    expect(screenUp(controller.perspective).z).toBeGreaterThan(0.5);
    controller.dispose();
  });

  it('ignores an unusable up', () => {
    const first = createController();
    const saved = first.controller.capture();
    first.controller.dispose();
    for (const up of [
      [0, 0, 0],
      [Number.NaN, 0, 1],
      // Along the view axis: it fixes no roll.
      saved.position.map(
        (value, axis) => value - saved.target[axis]!
      ) as THREE.Vector3Tuple
    ]) {
      const { controller } = createController();
      controller.restore(
        { ...saved, up: up as THREE.Vector3Tuple },
        'perspective'
      );
      expect(controller.perspective.up.toArray()).toEqual([0, 0, 1]);
      controller.dispose();
    }
  });
});

describe('CameraController 3D mouse motion', () => {
  const FRAME_MS = 1000 / 60;
  const IDLE = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };

  function frontView(controller: CameraController) {
    controller.startTween({
      position: new THREE.Vector3(0, -150, 0),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000
    });
  }

  /** Holds `axes` for `frames` frames, then releases the cap. */
  function hold(
    controller: CameraController,
    axes: Partial<typeof IDLE>,
    frames: number,
    start = 1_000
  ) {
    controller.setSixDofInput({ ...IDLE, ...axes });
    let now = start;
    for (let frame = 0; frame < frames; frame += 1) {
      expect(controller.stepSixDof(now)).toBe(true);
      controller.stepOrbit(now);
      now += FRAME_MS;
    }
    controller.setSixDofInput(IDLE);
    expect(controller.stepSixDof(now)).toBe(false);
    controller.stepOrbit(now);
    return now;
  }

  /** The drag-equivalent pixels of a held turn over `frames` frames. */
  function dragPixelsFor(axis: number, frames: number) {
    // The first frame assumes a 60 Hz step, so every frame is FRAME_MS.
    const radians =
      (axis * SIX_DOF_RATES.rotationRadPerSecond * (frames * FRAME_MS)) / 1000;
    return (radians * 600) / (2 * Math.PI);
  }

  it('turns a twist like a horizontal drag and a tilt like a vertical one', () => {
    for (const [axes, drag] of [
      [{ ry: 0.5 }, [dragPixelsFor(0.5, 20), 0]],
      [{ rx: -0.75 }, [0, dragPixelsFor(-0.75, 20)]]
    ] as const) {
      const device = createController();
      const mouse = createController();
      frontView(device.controller);
      frontView(mouse.controller);

      hold(device.controller, axes, 20);
      mouse.controller.beginOrbitDrag();
      mouse.controller.orbitByPixels(drag[0], drag[1]);
      mouse.controller.endOrbitDrag();

      expect(
        device.controller.activeCamera.position.distanceTo(
          mouse.controller.activeCamera.position
        )
      ).toBeLessThan(1e-6);
      expect(
        device.controller.activeCamera.quaternion.angleTo(
          mouse.controller.activeCamera.quaternion
        )
      ).toBeLessThan(1e-6);
      device.controller.dispose();
      mouse.controller.dispose();
    }
  });

  it('pans the model with the cap and keeps the view direction', () => {
    const { controller } = createController();
    frontView(controller);
    const before = controller.activeCamera.quaternion.clone();
    // Push right and lift: the model goes right and up, so the camera and
    // its target go left (−X) and down (−Z) from the front view.
    hold(controller, { tx: 1, ty: 1 }, 30);
    const target = controller.controls.target;
    expect(target.x).toBeLessThan(-1);
    expect(target.z).toBeLessThan(-1);
    expect(target.y).toBeCloseTo(0, 9);
    expect(orbitDistance(controller)).toBeCloseTo(150, 6);
    expect(controller.activeCamera.quaternion.angleTo(before)).toBeLessThan(
      1e-9
    );
    controller.dispose();
  });

  it.each(['perspective', 'orthographic'] as const)(
    'zooms in when the cap is pulled toward the user (%s)',
    (projection) => {
      const { controller } = createController();
      frontView(controller);
      controller.applyProjection(projection);
      const scale = () =>
        projection === 'perspective'
          ? 1 / orbitDistance(controller)
          : controller.orthographic.zoom;
      const start = scale();
      hold(controller, { tz: 1 }, 30);
      const zoomedIn = scale();
      expect(zoomedIn).toBeGreaterThan(start * 1.5);
      hold(controller, { tz: -1 }, 30, 5_000);
      expect(scale()).toBeCloseTo(start, 6);
      controller.dispose();
    }
  );

  it('rolls the view about its own axis, holding the roll', () => {
    const { controller } = createController();
    frontView(controller);
    const before = controller.capture();
    const frames = 20;
    hold(controller, { rz: 1 }, frames);
    const angle =
      (SIX_DOF_RATES.rotationRadPerSecond * frames * FRAME_MS) / 1000;
    const after = controller.capture();
    // The camera stays put and keeps looking at the target…
    after.position.forEach((value, axis) =>
      expect(value).toBeCloseTo(before.position[axis]!, 6)
    );
    expect(after.target).toEqual(before.target);
    // …while the picture turns anticlockwise: the screen up leans right
    // (world +X from the front view) by the held angle.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(
      controller.activeCamera.quaternion
    );
    expect(up.x).toBeCloseTo(Math.sin(angle), 6);
    expect(up.z).toBeCloseTo(Math.cos(angle), 6);
    expect(after.up?.[0]).toBeCloseTo(Math.sin(angle), 6);
    controller.dispose();
  });

  it('turns about all three screen axes at once and keeps the distance', () => {
    const { controller } = createController();
    frontView(controller);
    const start = controller.activeCamera.quaternion.clone();
    hold(controller, { rx: 0.6, ry: -0.8, rz: 0.4 }, 90);
    const camera = controller.activeCamera;
    expect(orbitDistance(controller)).toBeCloseTo(150, 6);
    expect(camera.quaternion.angleTo(start)).toBeGreaterThan(1);
    // Still aimed at the target.
    const toTarget = controller.controls.target
      .clone()
      .sub(camera.position)
      .normalize();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
      camera.quaternion
    );
    expect(forward.distanceTo(toTarget)).toBeLessThan(1e-9);
    controller.dispose();
  });

  it('keeps a turntable upright: no roll, and twist turns about world Z', () => {
    const { controller } = createController(true, () => 'turntable');
    frontView(controller);
    hold(controller, { rz: 1 }, 30);
    const screenUp = () =>
      new THREE.Vector3(0, 1, 0).applyQuaternion(
        controller.activeCamera.quaternion
      );
    expect(screenUp().z).toBeCloseTo(1, 9);
    hold(controller, { ry: 1 }, 30, 5_000);
    expect(screenUp().z).toBeCloseTo(1, 9);
    expect(Math.abs(controller.activeCamera.position.x)).toBeGreaterThan(10);
    expect(controller.activeCamera.position.z).toBeCloseTo(0, 6);
    controller.dispose();
  });

  /** Where `point` lands on screen, in normalized device coordinates. */
  function onScreen(controller: CameraController, point: THREE.Vector3) {
    controller.activeCamera.updateMatrixWorld();
    return point.clone().project(controller.activeCamera);
  }

  it.each(['free', 'turntable'] as const)(
    'turns the model in place about its own centre (%s)',
    (mode) => {
      // The model sits away from the orbit target, as the recorded bracket
      // sat beside the world origin.
      const centre = new THREE.Vector3(30, 10, 12);
      const { controller } = createController(true, () => mode, {
        sixDofPivot: () => centre
      });
      frontView(controller);
      const before = onScreen(controller, centre);
      hold(controller, { rx: 0.5, ry: 0.8 }, 40);
      const after = onScreen(controller, centre);
      // The centre stays where it was on screen while the view turned.
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
      expect(controller.activeCamera.position.distanceTo(centre)).toBeCloseTo(
        new THREE.Vector3(0, -150, 0).distanceTo(centre),
        6
      );
      // The orbit target is still straight ahead.
      const camera = controller.activeCamera;
      const toTarget = controller.controls.target
        .clone()
        .sub(camera.position)
        .normalize();
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
        camera.quaternion
      );
      expect(forward.distanceTo(toTarget)).toBeLessThan(1e-9);
      controller.dispose();
    }
  );

  it('zooms toward the model, which holds its place on screen', () => {
    const centre = new THREE.Vector3(30, 0, 12);
    const { controller } = createController(true, undefined, {
      sixDofPivot: () => centre
    });
    frontView(controller);
    const before = onScreen(controller, centre);
    const distance = controller.activeCamera.position.distanceTo(centre);
    hold(controller, { tz: 1 }, 30);
    const after = onScreen(controller, centre);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(controller.activeCamera.position.distanceTo(centre)).toBeLessThan(
      distance * 0.7
    );
    controller.dispose();
  });

  it('stops a turntable tilt at the top view and keeps spinning', () => {
    const { controller } = createController(true, () => 'turntable');
    frontView(controller);
    // Tilt the top toward the viewer far past the top view.
    hold(controller, { rx: 1 }, 120);
    const camera = controller.activeCamera;
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
    expect(back.z).toBeGreaterThan(0.999);
    expect(back.z).toBeLessThanOrEqual(1);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    hold(controller, { ry: 1 }, 30, 10_000);
    const spun = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    expect(spun.angleTo(up)).toBeGreaterThan(0.5);
    controller.dispose();
  });

  it('rolls a quarter turn on the roll key, clockwise or back', () => {
    const { controller } = createController();
    frontView(controller);
    const position = controller.activeCamera.position.clone();
    controller.rollView(1);
    // Clockwise: what was on the left (world −X from the front) is now on top.
    const up = () =>
      new THREE.Vector3(0, 1, 0).applyQuaternion(
        controller.activeCamera.quaternion
      );
    expect(up().distanceTo(new THREE.Vector3(-1, 0, 0))).toBeLessThan(1e-9);
    expect(controller.activeCamera.position.distanceTo(position)).toBeLessThan(
      1e-9
    );
    controller.rollView(-1);
    expect(up().distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-9);
    // Not while rotation is off (a sketch).
    controller.controls.enableRotate = false;
    controller.rollView(1);
    expect(up().distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-9);
    controller.dispose();
  });

  it('pans but does not turn while rotation is off, keeping a held roll', () => {
    const { controller } = createController();
    controller.startTween({
      position: new THREE.Vector3(0, 0, 150),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 4000,
      up: new THREE.Vector3(1, 0, 0)
    });
    const heldUp = controller.perspective.up.clone();
    const direction = controller.viewDirection();
    controller.controls.enableRotate = false;
    hold(controller, { rx: 1, ry: 1, tx: 1 }, 30);
    expect(controller.viewDirection().angleTo(direction)).toBeLessThan(1e-9);
    expect(controller.perspective.up.toArray()).toEqual(heldUp.toArray());
    expect(controller.controls.target.length()).toBeGreaterThan(1);
    controller.dispose();
  });

  it('notes a held cap moving the camera, without counting it again', () => {
    // Re-check of #2712: input carried on through a held gesture is input
    // made then.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      controller.setSixDofInput({ ...IDLE, tx: 1 });
      controller.stepSixDof(1_000);
      const serial = controller.inputSerial;
      now.mockReturnValue(1500);
      controller.stepSixDof(1_000 + FRAME_MS);
      expect(controller.inputAt).toBe(1500);
      expect(controller.inputSerial).toBe(serial);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('notes a held cap that only zooms', () => {
    // Re-check of #2712: a 3D mouse zoom moves the camera without a change
    // event from the controls.
    const { controller } = createController(false);
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1000);
      controller.setSixDofInput({ ...IDLE, tz: 1 });
      controller.stepSixDof(1_000);
      now.mockReturnValue(1500);
      controller.stepSixDof(1_000 + FRAME_MS);
      expect(controller.inputAt).toBe(1500);
    } finally {
      now.mockRestore();
      controller.dispose();
    }
  });

  it('stays held while a cap moves after the View Cube lets go', () => {
    // Re-check of #2712: letting go of the cube cleared the one held flag
    // while the cap still panned, and a waiting move ran over the pan.
    const { controller } = createController(false);
    controller.beginOrbitDrag();
    controller.setSixDofInput({ ...IDLE, tx: 1 });
    controller.stepSixDof(1_000);
    controller.endOrbitDrag();
    expect(controller.gestureHeld).toBe(true);
    controller.setSixDofInput(IDLE);
    controller.stepSixDof(1_000 + FRAME_MS);
    expect(controller.gestureHeld).toBe(false);
    controller.dispose();
  });

  it('lets a view glide land before a held cap takes over', () => {
    const { controller } = createController(false);
    const landed = vi.fn();
    controller.startTween(
      {
        position: new THREE.Vector3(0, -150, 0),
        target: new THREE.Vector3(0, 0, 0),
        near: 0.1,
        far: 4000
      },
      landed
    );
    controller.setSixDofInput({ ...IDLE, tx: 1 });
    // The cap keeps the loop awake but leaves the glide alone…
    expect(controller.stepSixDof(1_000)).toBe(true);
    expect(controller.hasActiveTween).toBe(true);
    expect(controller.sixDofMoving).toBe(false);
    // …which lands with its completion, then the cap moves the view.
    controller.stepTween(performance.now() + 10_000);
    expect(landed).toHaveBeenCalledTimes(1);
    const target = controller.controls.target.clone();
    controller.stepSixDof(2_000);
    controller.stepOrbit(2_000);
    expect(controller.sixDofMoving).toBe(true);
    expect(controller.controls.target.distanceTo(target)).toBeGreaterThan(0);
    controller.dispose();
  });

  it('ignores a tilt while rotation is off, so a sketch entry still lands', () => {
    const { controller } = createController(false);
    const landed = vi.fn();
    controller.startTween(
      {
        position: new THREE.Vector3(0, 0, 150),
        target: new THREE.Vector3(0, 0, 0),
        near: 0.1,
        far: 4000,
        up: new THREE.Vector3(0, 1, 0)
      },
      landed
    );
    controller.controls.enableRotate = false;
    controller.setSixDofInput({ ...IDLE, rx: 1, rz: 1 });
    expect(controller.stepSixDof(1_000)).toBe(false);
    expect(controller.sixDofMoving).toBe(false);
    expect(controller.hasActiveTween).toBe(true);
    controller.stepTween(performance.now() + 10_000);
    expect(landed).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('integrates at most 50 ms per frame', () => {
    const { controller } = createController();
    frontView(controller);
    controller.setSixDofInput({ ...IDLE, tx: 1 });
    controller.stepSixDof(1_000);
    controller.stepOrbit(1_000);
    controller.controls.enableDamping = false;
    controller.controls.update();
    const afterFirst = controller.controls.target.clone();
    // A ten-second stall moves the camera by one capped step, not ten seconds.
    controller.stepSixDof(11_000);
    controller.stepOrbit(11_000);
    controller.controls.update();
    const step = controller.controls.target.distanceTo(afterFirst);
    const firstStep = afterFirst.length();
    expect(step).toBeCloseTo(firstStep * (50 / FRAME_MS), 6);
    controller.dispose();
  });

  it('never steps a turntable tilt across the pole', () => {
    const { controller } = createController(true, () => 'turntable');
    frontView(controller);
    controller.setSixDofInput({ ...IDLE, rx: 1 });
    const camera = controller.activeCamera;
    let previous = camera.quaternion.clone();
    let now = 1_000;
    let largest = 0;
    for (let frame = 0; frame < 120; frame += 1) {
      controller.stepSixDof(now);
      controller.stepOrbit(now);
      largest = Math.max(largest, camera.quaternion.angleTo(previous));
      previous = camera.quaternion.clone();
      now += FRAME_MS;
    }
    // One frame turns about 0.04 rad; a crossing flips the view half a turn.
    expect(largest).toBeLessThan(0.1);
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
    expect(back.z).toBeGreaterThan(0.999);
    controller.dispose();
  });

  it('persists the pose once, after the cap comes to rest', () => {
    const { controller, onViewSettled } = createController();
    frontView(controller);
    vi.runAllTimers();
    onViewSettled.mockClear();
    controller.setSixDofInput({ ...IDLE, ry: 1 });
    let now = 1_000;
    for (let frame = 0; frame < 30; frame += 1) {
      controller.stepSixDof(now);
      controller.stepOrbit(now);
      now += FRAME_MS;
      // Far longer than the settle delay: a held cap is still a gesture.
      vi.advanceTimersByTime(FRAME_MS * 10);
    }
    expect(controller.sixDofMoving).toBe(true);
    expect(onViewSettled).not.toHaveBeenCalled();
    controller.setSixDofInput(IDLE);
    expect(controller.stepSixDof(now)).toBe(false);
    expect(controller.sixDofMoving).toBe(false);
    vi.runAllTimers();
    expect(onViewSettled).toHaveBeenCalledTimes(1);
    expect(onViewSettled).toHaveBeenLastCalledWith(controller.capture());
    controller.dispose();
  });

  it('ignores non-finite axes and input after dispose', () => {
    const { controller, requestRender } = createController();
    controller.setSixDofInput({ ...IDLE, tx: Number.NaN, ry: Infinity });
    expect(controller.stepSixDof(1_000)).toBe(false);
    controller.dispose();
    requestRender.mockClear();
    controller.setSixDofInput({ ...IDLE, tx: 1 });
    expect(requestRender).not.toHaveBeenCalled();
    expect(controller.stepSixDof(2_000)).toBe(false);
  });
});
