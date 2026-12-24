import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { VIEWPORT_FIELD_OF_VIEW_BOUNDS } from '@openzcad/shared';
import type { CameraPose } from '../render/scene';
import {
  easeInOutCubic,
  orbitPivotForPoint,
  tweenDurationFor,
  screenUpForView,
  tweenOrientationFor,
  VIEW_DIRECTIONS,
  type CameraEase
} from './views';
import {
  pointerBindingsFor,
  shiftOrbitBindingsFor,
  type MiddleDragAction
} from '../input/bindings';
import type { OrbitMode, ProjectionMode } from '../types';
import {
  readWheelSample,
  WheelGestureClassifier,
  type PointerNavigationMode,
  type WheelDevice
} from '../input/wheelGesture';
import {
  initialZoomDynamics,
  normalizedWheelDelta,
  stepZoomDynamics,
  wheelNotches,
  type ZoomDynamicsState
} from './zoomDynamics';
import {
  advanceWheelZoom,
  applyAnchoredZoom,
  isPinchPacket,
  NOMINAL_ZOOM_FRAME_MS,
  PinchDecoder,
  pinchEncodingFor,
  createZoomProjectionScratch,
  wheelDeltaToLogScale
} from './wheelZoom';
import { cameraScreenFrame, installFreeOrbit, orbitUpFor } from './freeOrbit';
import {
  SIX_DOF_IDLE,
  sixDofIsIdle,
  type SixDofAxes
} from '../input/spaceMouse';
import {
  ORBIT_GLIDE_MAX_MS,
  orbitGlideElapsedMs,
  orbitGlideStepFraction
} from './orbitGlide';

/** A post-release orbit or pan glide in flight, timed on the render clock. */
interface OrbitGlide {
  /** `performance.now()` at release; the glide's clock runs from here. */
  releasedAt: number;
  /** Glide time played out by the last frame, in ms; null before the first. */
  elapsedMs: number | null;
  /** The settle timer already waited out the cap once for this glide. */
  settleDeferred: boolean;
}

/** A durable camera pose: what a reload restores. */
export interface ViewportCameraState {
  position: THREE.Vector3Tuple;
  target: THREE.Vector3Tuple;
  orthographicZoom: number;
  /** Vertical half-size of the orthographic frustum before zoom is applied. */
  orthographicHalfHeight?: number;
  /**
   * The perspective field of view the pose was framed at, in degrees.
   * Absent from poses saved before it was recorded, which read as framed at
   * whatever field of view is current.
   */
  fieldOfView?: number;
  /**
   * The up vector the camera held: world −Z for a view an orbit carried over
   * a pole (upside down), a sketch's roll, or the screen up of a view looking
   * straight up or down. Absent when it held world +Z — every pose saved
   * before it was recorded — which restores right way up.
   */
  up?: THREE.Vector3Tuple;
}

/** A recorded up as a unit vector, or null when absent or unusable. */
function recordedUp(value: unknown): THREE.Vector3 | null {
  if (!Array.isArray(value) || value.length !== 3) {
    return null;
  }
  const parts: unknown[] = value;
  if (
    !parts.every(
      (part): part is number =>
        typeof part === 'number' && Number.isFinite(part)
    )
  ) {
    return null;
  }
  const up = new THREE.Vector3().fromArray(parts);
  const length = up.length();
  return length > 1e-9 && Number.isFinite(length)
    ? up.divideScalar(length)
    : null;
}

/**
 * OrbitControls keeps easing after its `end` event when damping is on.
 * Persisting once the change stream settles makes a reload match the final
 * visible frame without writing storage on every frame.
 */
const VIEW_SETTLE_MS = 120;

/**
 * Two damping regimes, switched at the gesture boundary. While the pointer is
 * down the camera must track the hand nearly 1:1 — CAD framing is a precision
 * task, and heavier smoothing reads as the model swimming after the cursor —
 * so the drag factor is just enough to absorb pointer jitter. Release hands
 * the remaining velocity to a wall-clock glide (`orbitGlide.ts`): τ ≈ 75 ms,
 * at rest by 200 ms whatever the frame rate, monotone with no overshoot.
 * Decisive like a tool, not an instant halt, and never a coast past the
 * framing the user chose. The cap used to be 800 ms to spare low-frame-rate
 * devices; every audited scenario now holds the vsync floor, so the cap is set
 * by feel instead.
 */
const DRAG_DAMPING = 0.35;
/**
 * Longest frame interval a zoom step trusts; past it the loop idled or
 * stalled, and the interval says nothing about the display's frame rate.
 */
const ZOOM_FRAME_IDLE_MS = 100;

/**
 * OrbitControls' gesture states that turn the camera (ROTATE, TOUCH_ROTATE,
 * TOUCH_DOLLY_ROTATE). Its `state` is set before it dispatches `start`, and
 * is not part of the published typings.
 */
const ORBIT_ROTATE_STATES: ReadonlySet<number> = new Set([0, 3, 6]);

function orbitGestureRotates(orbit: OrbitControls<THREE.Camera>): boolean {
  const { state } = orbit as unknown as { state?: number };
  return state !== undefined && ORBIT_ROTATE_STATES.has(state);
}

/**
 * Removes OrbitControls' Control-key interceptors from `root`. It adds the
 * keydown one to the canvas's root node on connect, and the keyup one there
 * while Control is held; neither is part of the published typings.
 */
function releaseOrbitKeyInterceptors(
  orbit: OrbitControls<THREE.Camera>,
  root: Node
) {
  const { _interceptControlDown: down, _interceptControlUp: up } =
    orbit as unknown as {
      _interceptControlDown?: EventListener;
      _interceptControlUp?: EventListener;
    };
  if (down) {
    root.removeEventListener('keydown', down, { capture: true });
  }
  if (up) {
    root.removeEventListener('keyup', up, { capture: true });
  }
}

/**
 * How fast a fully deflected 3D mouse cap moves the view, per second. The
 * axes arrive already shaped (dead zone and response curve), so these are
 * top speeds: a turn of about 140°, a pan of one viewport height, and a zoom
 * by e^1.6 ≈ 5×.
 */
export const SIX_DOF_RATES = Object.freeze({
  rotationRadPerSecond: 2.4,
  panViewportHeightsPerSecond: 1,
  zoomLogScalePerSecond: 1.6
});

/**
 * The longest frame a 3D mouse step integrates over. A stalled or hidden tab
 * resumes with one ordinary step instead of a leap across the gap.
 */
const SIX_DOF_MAX_STEP_MS = 50;
/** The step a first frame assumes, with no previous frame to measure from. */
const SIX_DOF_FIRST_STEP_MS = 1000 / 60;
/**
 * How close to straight up or down a turntable's 3D mouse tilt may bring the
 * view, in radians: about 0.08°, short of the pole where world Z stops
 * fixing the roll.
 */
const TURNTABLE_POLE_MARGIN = Math.acos(1 - 1e-6);
/** How long the 3D mouse's quarter-turn roll key glides. */
const SIX_DOF_ROLL_MS = 260;

/** Orbit radius of the home pose on a fresh document, before any fit runs. */
const DEFAULT_ORBIT_RADIUS = 150;

/**
 * A glide is parameterized as orientation + orbit, not as two positions: the
 * quaternions slerp while the target and orbit radius lerp. A straight
 * position lerp degrades exactly where view changes are biggest — flipping to
 * the opposite face drives the camera through the model at the midpoint, and
 * near a pole the roll that `lookAt` derives from the interpolated position
 * snaps in the last few frames.
 */
/** Overrides the glide's default duration and easing per move kind. */
export interface CameraGlideStyle {
  durationMs?: number;
  ease?: CameraEase;
}

interface CameraTween {
  startTime: number;
  duration: number;
  ease: CameraEase;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromQuaternion: THREE.Quaternion;
  toQuaternion: THREE.Quaternion;
  fromDistance: number;
  toDistance: number;
  near: number;
  far: number;
  /** The roll the pose asked to hold on arrival, if any. */
  up: THREE.Vector3 | null;
  onComplete?: () => void;
}

export interface CameraControllerOptions {
  /** Sized element the cameras frame; supplies the aspect ratio. */
  host: HTMLElement;
  /** The element OrbitControls binds its pointer listeners to. */
  domElement: HTMLElement;
  /**
   * Boundary containing the canvas and any viewport chrome layered over it.
   * Descendants marked `data-viewport-wheel-ignore` keep their own wheel input.
   */
  wheelElement?: HTMLElement;
  /** Invalidates the viewport so the render loop draws another frame. */
  requestRender(): void;
  /** An accepted trackpad pan packet, which has no pointer down/up events. */
  onTrackpadPan?(): void;
  /**
   * Starting perspective field of view, degrees; 45 when absent. Given here
   * rather than set afterwards so a restored pose, saved at this field of
   * view, is not dollied as if it had been saved at another.
   */
  fieldOfView?: number;
  /** Immediate in-memory pose sink, including gesture-time camera changes. */
  onViewChange(state: ViewportCameraState): void;
  /** Durable pose sink, called only after a camera gesture or glide settles. */
  onViewSettled(state: ViewportCameraState): void;
  /** Read per call: the preference can change without rebuilding the scene. */
  reducedMotion(): boolean;
  /**
   * Whether the wheel zooms toward the pointer rather than the orbit target.
   * Read per call for the same reason.
   */
  zoomToCursor(): boolean;
  /** What a middle-button drag does. Read per call, like the others. */
  middleDrag(): MiddleDragAction;
  /**
   * How a rotate drag turns the view: `free` (the default) tumbles over the
   * poles without limit; `turntable` keeps world Z up and stops at the top
   * and bottom views. Read per call, like the others.
   */
  orbitMode?(): OrbitMode;
  /** How to read a wheel event: auto-detect, or force one device's meaning. */
  pointerNavigation?(): PointerNavigationMode;
  /**
   * Where auto-detection keeps the device it has proved, so a trackpad
   * user is misread at most once per browser rather than once per visit.
   */
  wheelDeviceMemory?: {
    read(): WheelDevice | null;
    write(device: WheelDevice): void;
  };
  /** Called once each time auto-detection proves a different device. */
  onWheelDeviceLearned?(device: WheelDevice): void;
  /**
   * The point a 3D mouse turns the model about, read as each motion starts:
   * the selection's or the model's centre. Null, or absent, turns about the
   * orbit target as a drag does.
   */
  sixDofPivot?(): THREE.Vector3 | null;
}

/**
 * What can hold the camera, each until its own release: a canvas pointer
 * gesture (OrbitControls), an external drag (the View Cube, a touch orbit,
 * pan or pinch) and a 3D mouse motion. They can overlap, and one let go
 * leaves the others held.
 */
type CameraHold = 'pointer' | 'drag' | 'six-dof';

/**
 * How far a held pointer travels, in CSS pixels, before it reads as moving
 * the view rather than resting on it, as a click's slop.
 */
const HELD_POINTER_SLOP_PX = 3;

/**
 * Owns the viewport's cameras, orbit controls, projection mode, and glides.
 *
 * Everything here is presentation: the controller never reads or writes
 * document state, and reports poses through `onViewChange` rather than
 * persisting them itself.
 */
export class CameraController {
  readonly perspective: THREE.PerspectiveCamera;
  readonly orthographic: THREE.OrthographicCamera;

  private options: CameraControllerOptions;
  private orbit: OrbitControls<THREE.Camera>;
  private mode: ProjectionMode = 'perspective';
  private active: THREE.Camera;
  private tween: CameraTween | null = null;
  private settleTimeout: number | null = null;
  private flushingSettle = false;
  private orbitGlide: OrbitGlide | null = null;
  /** Render-clock time of the previous `stepOrbit`, for frame gaps. */
  private lastOrbitStepAt: number | null = null;
  private gestureActive = false;
  /** See `inputSerial` and `inputAt`. */
  private inputTally = 0;
  private lastInputAt = -Infinity;
  /** What holds the camera now: the gesture lasts while any does. */
  private readonly holds = new Set<CameraHold>();
  /** Where the latest press on the canvas landed, for the pointer's slop. */
  private pointerPress: { x: number; y: number } | null = null;
  /** The held pointer has travelled past its slop. */
  private pointerTravelled = false;
  private externalOrbitActive = false;
  private disposed = false;
  private zoomDynamics: ZoomDynamicsState = initialZoomDynamics();
  /**
   * Queued zoom, kept per input kind so each keeps its own presentation: a
   * pinch landing never hurries a wheel burst past its bound, and a wheel
   * notch never eases a pinch behind the fingers.
   */
  private pendingNotchLogScale = 0;
  private pendingPinchLogScale = 0;
  /** The previous rendered frame, so a zoom step knows the real interval. */
  private zoomLastFrameAt: number | null = null;
  /**
   * Zoom was still queued after the previous frame, so the loop asked for
   * this one at once and the interval between them is the display's.
   */
  private zoomQueuedAfterLastFrame = false;
  private readonly pinchDecoder = new PinchDecoder(
    pinchEncodingFor(globalThis.navigator?.userAgent)
  );
  private readonly zoomPointerNdc = new THREE.Vector2();
  private readonly zoomScratch = createZoomProjectionScratch();
  private readonly controlRoot: Node;
  private readonly wheelElement: HTMLElement;
  private readonly wheelGesture: WheelGestureClassifier;
  private controlKeyActive = false;
  /** The 3D mouse's latest shaped axes; idle when nothing is held. */
  private sixDof: SixDofAxes = { ...SIX_DOF_IDLE };
  /** A 3D mouse motion owns the camera, as a drag does. */
  private sixDofActive = false;
  /** That motion has turned the view, so a held roll was released. */
  private sixDofRotated = false;
  private sixDofLastStepAt: number | null = null;
  private readonly sixDofZoomNdc = new THREE.Vector2(0, 0);
  /** What the current 3D mouse motion turns about; null is the target. */
  private sixDofPivot: THREE.Vector3 | null = null;
  /**
   * Canvas rotation is off (a sketch keeps the view on its plane). Held here
   * rather than only on the controls, because a projection switch builds
   * fresh OrbitControls, whose `enableRotate` starts out true.
   */
  private rotationLocked = false;

  constructor(options: CameraControllerOptions) {
    this.options = options;
    this.wheelGesture = new WheelGestureClassifier({
      device: options.wheelDeviceMemory?.read() ?? null
    });
    const aspect = this.aspect();

    this.perspective = new THREE.PerspectiveCamera(
      THREE.MathUtils.clamp(
        options.fieldOfView ?? VIEWPORT_FIELD_OF_VIEW_BOUNDS.default,
        VIEWPORT_FIELD_OF_VIEW_BOUNDS.min,
        VIEWPORT_FIELD_OF_VIEW_BOUNDS.max
      ),
      aspect,
      0.1,
      4000
    );
    // Z-up, matching the solid kernel: a part's vertical size is its `depth`,
    // and cylinders extrude along +Z. This must be set before OrbitControls is
    // constructed below — OrbitControls snapshots `object.up` into a quaternion
    // in its constructor and never refreshes it, so assigning `up` afterwards
    // leaves the orbit axis on +Y while `camera.up` reads (0,0,1).
    this.perspective.up.set(0, 0, 1);
    // Home pose: the shared iso direction, so a fresh document, the ISO view
    // preset, and the fit action all agree on one default orientation.
    this.perspective.position
      .copy(VIEW_DIRECTIONS.iso)
      .multiplyScalar(DEFAULT_ORBIT_RADIUS);

    this.orthographic = new THREE.OrthographicCamera(
      -90,
      90,
      90 / aspect,
      -90 / aspect,
      -2000,
      4000
    );
    // syncOrthographic copies position and quaternion but never `up`, and
    // rebinding can hand this camera to a fresh OrbitControls.
    this.orthographic.up.copy(this.perspective.up);
    this.orthographic.position.copy(this.perspective.position);

    this.active = this.perspective;
    // Read while the canvas is attached: teardown can run after the host has
    // detached it, when getRootNode() is the detached canvas instead.
    this.controlRoot = options.domElement.getRootNode();
    this.orbit = this.createOrbit(this.perspective);
    this.orbit.target.set(0, 0, 0);
    this.wheelElement = options.wheelElement ?? options.host;
    this.controlRoot.addEventListener('keydown', this.handleControlKeyDown, {
      passive: true,
      capture: true
    });
    this.controlRoot.addEventListener('keyup', this.handleControlKeyUp, {
      passive: true,
      capture: true
    });
    // Capture phase so this runs before OrbitControls' own pointerdown
    // handler reads the button mapping for the gesture.
    this.options.domElement.addEventListener(
      'pointerdown',
      this.applyRightButtonModifier,
      true
    );
    this.options.domElement.addEventListener(
      'pointerdown',
      this.notePointerPress,
      { capture: true, passive: true }
    );
    this.options.domElement.addEventListener(
      'pointermove',
      this.noteHeldPointerMove,
      { capture: true, passive: true }
    );
    // Own wheel input at the outer viewport boundary so chrome layered beside
    // the canvas cannot leak a notch into page scrolling or bypass the camera.
    this.wheelElement.addEventListener('wheel', this.handleWheel, {
      capture: true,
      passive: false
    });
  }

  private handleControlKeyDown = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key === 'Control') {
      this.controlKeyActive = true;
    }
  };

  private handleControlKeyUp = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key === 'Control') {
      this.controlKeyActive = false;
    }
  };

  /** Queues zoom packets while preserving the existing trackpad-pan path. */
  private handleWheel = (event: WheelEvent) => {
    // This capture listener runs before a panel's own handlers. Leave its
    // wheel input alone, including at scroll limits, before learning a device
    // or cancelling the browser's native scrolling.
    if (
      event.target &&
      event.target instanceof Element &&
      event.target.closest('[data-viewport-wheel-ignore]')
    ) {
      return;
    }
    const { intent, learned } = this.wheelGesture.classify(
      readWheelSample(event, this.controlKeyActive),
      this.options.pointerNavigation?.() ?? 'auto',
      event.timeStamp ?? performance.now()
    );
    if (learned !== null) {
      this.options.wheelDeviceMemory?.write(learned);
      this.options.onWheelDeviceLearned?.(learned);
    }
    // Any other wheel input, a pan included, ends a pinch gesture.
    if (
      !isPinchPacket({
        ctrlKey: event.ctrlKey,
        controlKeyActive: this.controlKeyActive
      })
    ) {
      this.pinchDecoder.reset();
    }
    if (
      this.disposed ||
      !this.orbit.enabled ||
      (intent !== 'pan' && !this.orbit.enableZoom)
    ) {
      return;
    }
    if (this.gestureActive || event.buttons !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (intent === 'pan') {
      // Take the event away from OrbitControls entirely: its wheel handler
      // only ever dollies, so leaving it to run would zoom as well as pan.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!this.orbit.enablePan) return;
      // A packet that moves nothing (a trackpad's zero-delta start or end)
      // neither takes the camera nor cuts a glide short.
      if (event.deltaX === 0 && event.deltaY === 0) return;
      // A pan is the user taking over from any queued zoom or command glide.
      this.inputCount += 1;
      this.cancelZoom();
      this.cancelTween();
      // Content follows the fingers, the way a document does: a swipe that
      // scrolls a page down moves the model down.
      this.orbit.pan(-event.deltaX, -event.deltaY);
      this.orbit.update();
      this.options.onTrackpadPan?.();
      // Debounced rather than written per event — a pan is hundreds of wheel
      // events, and the durable pose only has to match the last one.
      this.scheduleSettledViewChange();
      this.options.requestRender();
      return;
    }
    const packet = {
      ctrlKey: event.ctrlKey,
      controlKeyActive: this.controlKeyActive
    };
    // A pinch follows the fingers 1:1. The OS already shapes its speed, so
    // spin acceleration would compound it into overshoot; it also starts a
    // later wheel spin from rest.
    const pinch = isPinchPacket(packet);
    let impulse: number;
    if (pinch) {
      this.zoomDynamics = initialZoomDynamics();
      impulse = this.pinchDecoder.decode(
        normalizedWheelDelta(event.deltaY, event.deltaMode),
        event.timeStamp ?? performance.now()
      );
    } else {
      const next = stepZoomDynamics(
        this.zoomDynamics,
        performance.now(),
        wheelNotches(event.deltaY, event.deltaMode)
      );
      this.zoomDynamics = next.state;
      impulse = wheelDeltaToLogScale({
        ...packet,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        zoomSpeed: next.speed
      });
    }
    if (impulse === 0) {
      return;
    }
    const rect = this.options.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.zoomPointerNdc.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    if (pinch) {
      this.pendingPinchLogScale += impulse;
    } else {
      this.pendingNotchLogScale += impulse;
    }
    this.orbitGlide = null;
    if (this.settleTimeout !== null) {
      window.clearTimeout(this.settleTimeout);
      this.settleTimeout = null;
    }
    this.inputCount += 1;
    this.cancelTween();
    this.options.requestRender();
  };

  /**
   * Ctrl (or ⌘) + right-drag orbits; a plain right-drag pans. Shift must NOT
   * be the orbit modifier: Firefox reserves shift+right-click as an escape
   * hatch that always opens the native context menu, page suppression
   * ignored.
   *
   * OrbitControls itself flips rotate↔pan whenever ANY modifier is held, so
   * the trick is to present the mapping whose flip lands on the intended
   * action: plain → pan stays pan; ctrl/⌘ → pan flips to rotate; shift alone
   * → present rotate so the flip lands back on pan.
   */
  private applyRightButtonModifier = (event: PointerEvent) => {
    if (event.button !== 2) {
      return;
    }
    const orbitModifier = event.ctrlKey || event.metaKey;
    this.orbit.mouseButtons.RIGHT =
      event.shiftKey && !orbitModifier ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  };

  get controls(): OrbitControls<THREE.Camera> {
    return this.orbit;
  }

  /**
   * Whether a hand holds the camera: an orbit, pan or zoom gesture from its
   * start until its release. A camera move asked for meanwhile waits.
   */
  get gestureHeld(): boolean {
    return this.gestureActive;
  }

  /**
   * Counts the user taking the camera: each wheel pan or zoom, each held
   * gesture (an orbit, a pan, a pinch, a 3D mouse motion), and anything
   * else that cuts a glide short. A glide started or replaced in code does
   * not count. A move that waits for the camera to come free compares it
   * across the wait: input that never holds the camera, such as a trackpad
   * swipe or a wheel notch, still says the user chose the view meanwhile.
   */
  get inputSerial(): number {
    return this.inputCount;
  }

  get activeCamera(): THREE.Camera {
    return this.active;
  }

  get projection(): ProjectionMode {
    return this.mode;
  }

  get hasActiveTween(): boolean {
    return this.tween !== null;
  }

  /**
   * When the user last moved the camera (`performance.now()`), or
   * `-Infinity`: when `inputSerial` last counted, or later, as a hand that
   * holds the camera moves it. A move wanted at some moment, and acted on
   * later, compares this with that moment: input made since it, even input
   * that never held the camera, came before the move was handed over, or
   * carried on a gesture begun before it, says the user chose the view.
   *
   * A held gesture is read where its input arrives (a pointer past its
   * slop, a drag's or pinch's travel, a 3D mouse's deflection), never from
   * the camera moving: a glide or a damping tail moves it while a hand
   * rests on it, and a pinch's zoom moves it without a change event. A
   * hand held still is not counted again, so releasing it lets the move run
   * (review of #2712).
   */
  get inputAt(): number {
    return this.lastInputAt;
  }

  /** A hand holding the camera moved it: time only, not another count. */
  private noteHeldInput() {
    this.lastInputAt = performance.now();
  }

  private notePointerPress = (event: PointerEvent) => {
    this.pointerPress = { x: event.clientX, y: event.clientY };
  };

  /** The canvas pointer's travel while it holds the camera, past its slop. */
  private noteHeldPointerMove = (event: PointerEvent) => {
    if (!this.holds.has('pointer') || !this.pointerPress) return;
    if (
      !this.pointerTravelled &&
      Math.hypot(
        event.clientX - this.pointerPress.x,
        event.clientY - this.pointerPress.y
      ) < HELD_POINTER_SLOP_PX
    ) {
      return;
    }
    this.pointerTravelled = true;
    this.noteHeldInput();
  };

  private beginPointerHold = () => {
    this.holds.add('pointer');
    this.pointerTravelled = false;
    this.beginGesture();
  };

  private endPointerHold = () => {
    this.holds.delete('pointer');
    this.settleDamping();
  };

  /** Each count also notes when it was made, for `inputAt`. */
  private get inputCount(): number {
    return this.inputTally;
  }

  private set inputCount(count: number) {
    this.inputTally = count;
    this.lastInputAt = performance.now();
  }

  hasTweenCompletion(onComplete: () => void): boolean {
    return this.tween?.onComplete === onComplete;
  }

  private aspect(): number {
    const { host } = this.options;
    return host.clientWidth / Math.max(host.clientHeight, 1);
  }

  private emitViewChange = () => {
    this.options.onViewChange(this.capture());
  };

  private emitSettledViewChange = () => {
    const state = this.capture();
    // Keep the in-memory pose exactly aligned with the durable final frame.
    this.options.onViewChange(state);
    this.options.onViewSettled(state);
  };

  /** Keeps the live pose current while parking durability on the settle path. */
  private handleOrbitChange = () => {
    this.followOrthographic();
    this.emitViewChange();
    if (!this.flushingSettle) {
      this.scheduleSettledViewChange();
    }
  };

  /** Restores tight tracking; a grab mid-glide folds the residue into it. */
  private beginGesture = () => {
    this.cancelZoom();
    // A held roll belongs to a head-on view; an orbit around a rolled up
    // would tumble, so a rotate hands roll back to world up. Pan and zoom
    // keep it, so a sketch stays right-way-up while it is navigated.
    if (orbitGestureRotates(this.orbit)) {
      this.releaseRoll();
    }
    this.gestureActive = true;
    this.inputCount += 1;
    this.orbitGlide = null;
    if (this.settleTimeout !== null) {
      window.clearTimeout(this.settleTimeout);
      this.settleTimeout = null;
    }
    this.orbit.dampingFactor = DRAG_DAMPING;
  };

  /**
   * Keeps frames flowing after a gesture ends so the damping residue decays
   * on screen — the ease-out glide — instead of being flushed in one step,
   * which reads as the camera slamming to a halt on release. The render loop
   * re-requests frames for as long as `update()` reports movement, so one
   * kick here is enough to play the whole glide out.
   */
  private settleDamping = () => {
    // Another input still holds the camera (a 3D mouse panning as the View
    // Cube lets go): the gesture ends, and its tail plays, with the last
    // one (re-check of #2712).
    if (this.holds.size > 0) return;
    this.gestureActive = false;
    if (this.options.reducedMotion()) {
      this.orbitGlide = null;
      this.orbit.enableDamping = false;
      this.orbit.update();
      this.orbit.enableDamping = true;
      this.orbit.dampingFactor = DRAG_DAMPING;
      this.emitViewChange();
      this.scheduleSettledViewChange();
      return;
    }
    // The glide sets the damping factor frame by frame from its own clock.
    this.orbitGlide = {
      releasedAt: performance.now(),
      elapsedMs: null,
      settleDeferred: false
    };
    this.options.requestRender();
    // The live pose is readable at release, while durable persistence remains
    // parked until the damping tail reaches this controller's settle path.
    this.emitViewChange();
    this.scheduleSettledViewChange();
  };

  private scheduleSettledViewChange = (delayMs = VIEW_SETTLE_MS) => {
    this.options.requestRender();
    if (this.settleTimeout !== null) {
      window.clearTimeout(this.settleTimeout);
    }
    this.settleTimeout = window.setTimeout(() => {
      this.settleTimeout = null;
      if (
        this.gestureActive ||
        this.sixDofActive ||
        this.tween ||
        this.zoomPending ||
        this.disposed
      ) {
        return;
      }
      const glide = this.orbitGlide;
      if (glide !== null && !glide.settleDeferred) {
        // Frames slower than this delay leave a glide in flight; flushing it
        // now would jump the residue ahead of its curve. Wait out the cap
        // once: a landing frame re-arms this as usual, and if no frame comes
        // (a hidden tab) the flush below lands it after the cap, where the
        // curve is at rest anyway. Two firings put this flush at least
        // 2 × VIEW_SETTLE_MS after release, past the cap.
        glide.settleDeferred = true;
        this.scheduleSettledViewChange(ORBIT_GLIDE_MAX_MS);
        return;
      }
      this.orbitGlide = null;
      // The glide has decayed below OrbitControls' movement epsilon by now,
      // but a sub-epsilon offset still sits frozen on the controls; thawed
      // mid-gesture it lands as a jump in whatever comes next — a pan
      // bleeding into an orbit. Flush it here, where it is invisible, so the
      // next gesture starts from rest.
      this.flushingSettle = true;
      try {
        this.orbit.enableDamping = false;
        this.orbit.update();
        this.orbit.enableDamping = true;
        this.orbit.dampingFactor = DRAG_DAMPING;
      } finally {
        this.flushingSettle = false;
      }
      this.emitSettledViewChange();
    }, delayMs);
  };

  private createOrbit(camera: THREE.Camera): OrbitControls<THREE.Camera> {
    // OrbitControls snapshots `up` as its orbit axis. A held sketch roll (or a
    // mid-glide up) must not become that axis, so present world up while the
    // controls are built and hand the held roll back afterwards; the next
    // update()'s lookAt reapplies it.
    const heldUp = camera.up.clone();
    camera.up.set(0, 0, 1);
    const orbit = new OrbitControls(camera, this.options.domElement);
    camera.up.copy(heldUp);
    orbit.enableDamping = true;
    orbit.dampingFactor = DRAG_DAMPING;
    orbit.enableRotate = !this.rotationLocked;
    // In free mode there is no polar clamp: an orbit carries straight over
    // the top and bottom. A turntable leaves the stock clamped rotation.
    installFreeOrbit(
      orbit,
      (up) => this.holdUp(up),
      () => this.orbitsFreely()
    );
    orbit.zoomToCursor = this.options.zoomToCursor();
    this.applyPointerBindings(orbit);
    orbit.addEventListener('start', this.beginPointerHold);
    orbit.addEventListener('end', this.endPointerHold);
    orbit.addEventListener('change', this.handleOrbitChange);
    return orbit;
  }

  private rebindControls(nextCamera: THREE.Camera) {
    const target = this.orbit.target.clone();
    // The retired controls' gesture ends with them: they never report its
    // release. With no other input holding the camera it ends as a release
    // would, minus the tail (the new controls carry no motion), so a move
    // waiting on the hand runs (re-check of #2712).
    this.holds.delete('pointer');
    if (this.holds.size === 0) {
      this.gestureActive = false;
      this.orbitGlide = null;
    }
    this.disposeOrbit();
    this.orbit = this.createOrbit(nextCamera);
    this.orbit.target.copy(target);
  }

  /**
   * OrbitControls' `disconnect` removes its Control-key interceptors from
   * `domElement.getRootNode()` as that reads at the time. The viewer is torn
   * down after its canvas has left the document, when that is the detached
   * canvas, so the document kept the keydown listener — and through it these
   * controls, the canvas and its WebGL context — for every retired viewer.
   * Remove them from the root read while the canvas was attached as well.
   */
  private disposeOrbit() {
    this.orbit.removeEventListener('start', this.beginPointerHold);
    this.orbit.removeEventListener('end', this.endPointerHold);
    this.orbit.removeEventListener('change', this.handleOrbitChange);
    this.orbit.dispose();
    releaseOrbitKeyInterceptors(this.orbit, this.controlRoot);
  }

  /**
   * The reverse of `syncOrthographic`, for the view direction only.
   * Orthographic navigation moves just the ortho camera, so without this
   * the perspective master — which every glide starts from and Fit reads
   * its direction from — kept the pose of the last sync: a glide after an
   * ortho orbit snapped back to that stale direction before it set off. The
   * master is re-seated on the ortho camera's live view axis, at the
   * distance whose perspective span equals the ortho frustum, so the next
   * `syncOrthographic(false)` draws the same picture. A glide owns the
   * master while it runs, so it is left alone then.
   */
  private followOrthographic() {
    if (this.mode !== 'orthographic' || this.tween) {
      return;
    }
    const { perspective, orthographic } = this;
    const offset = orthographic.position.clone().sub(this.orbit.target);
    const length = offset.length();
    const tan = Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2));
    if (!(length > 1e-9) || !(tan > 0)) {
      return;
    }
    perspective.position
      .copy(this.orbit.target)
      .addScaledVector(
        offset.divideScalar(length),
        Math.abs(orthographic.top) / tan
      );
    perspective.quaternion.copy(orthographic.quaternion);
    perspective.updateMatrixWorld();
  }

  /** Mirrors the perspective pose onto the ortho camera and its frustum. */
  syncOrthographic(resetZoom: boolean) {
    const { perspective, orthographic } = this;
    orthographic.position.copy(perspective.position);
    orthographic.quaternion.copy(perspective.quaternion);
    if (resetZoom) {
      orthographic.zoom = 1;
    }
    const distance = perspective.position.distanceTo(this.orbit.target);
    const halfHeight =
      distance * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2));
    const aspect = this.aspect();
    orthographic.left = -halfHeight * aspect;
    orthographic.right = halfHeight * aspect;
    orthographic.top = halfHeight;
    orthographic.bottom = -halfHeight;
    orthographic.updateProjectionMatrix();
  }

  /**
   * Switches projection, rebinding controls and syncing camera poses. A
   * switch the user asked for (`userInput`) counts in `inputSerial`, as the
   * user choosing the view; one made in code, such as sketch entry's, does
   * not.
   */
  applyProjection(
    mode: ProjectionMode,
    { userInput = false }: { userInput?: boolean } = {}
  ) {
    if (this.mode === mode) {
      return;
    }
    if (userInput) this.inputCount += 1;
    // The rebind below constructs fresh OrbitControls, which snapshot the
    // camera's `up` once (see the constructor). Mid-glide that up is the
    // slerped tween frame, not world up; cancel first so the snapshot — and
    // every orbit after it — stays on the world axis.
    this.cancelZoom();
    this.cancelTween();
    this.mode = mode;
    if (mode === 'orthographic') {
      this.syncOrthographic(true);
      this.active = this.orthographic;
    } else {
      // Bake the ortho dolly zoom back into a perspective distance so the
      // framing survives the switch.
      const direction = this.orthographic.position
        .clone()
        .sub(this.orbit.target)
        .normalize();
      const distance =
        Math.abs(this.orthographic.top) /
        (Math.max(this.orthographic.zoom, 0.0001) *
          Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)));
      this.perspective.position
        .copy(this.orbit.target)
        .addScaledVector(direction, distance);
      this.perspective.quaternion.copy(this.orthographic.quaternion);
      this.active = this.perspective;
    }
    this.rebindControls(this.active);
    this.orbit.update();
    this.emitViewChange();
    this.scheduleSettledViewChange();
    this.options.requestRender();
  }

  /**
   * Glides the active camera to a new pose instead of snapping. The tween
   * always animates the perspective master camera; in orthographic mode the
   * per-frame sync mirrors it into the ortho frustum, and any user input
   * cancels the glide immediately.
   */
  startTween(
    pose: CameraPose,
    onComplete?: () => void,
    glide?: CameraGlideStyle
  ) {
    this.cancelZoom();
    // Consume leftover damping inertia so the glide starts from rest.
    this.orbitGlide = null;
    this.orbit.dampingFactor = DRAG_DAMPING;
    this.orbit.update();
    this.followOrthographic();
    if (this.options.reducedMotion()) {
      this.tween = null;
      const offset = pose.position.clone().sub(pose.target);
      if (pose.up && offset.lengthSq() > 1e-18) {
        this.holdUp(screenUpForView(offset, pose.up));
      } else {
        this.restoreWorldUp();
      }
      this.perspective.position.copy(pose.position);
      this.orbit.target.copy(pose.target);
      this.perspective.near = pose.near;
      this.perspective.far = pose.far;
      this.perspective.updateProjectionMatrix();
      this.orbit.update();
      if (this.mode === 'orthographic') {
        this.syncOrthographic(false);
      }
      onComplete?.();
      this.emitViewChange();
      this.scheduleSettledViewChange();
      this.options.requestRender();
      return;
    }
    // Starting from wherever the camera is right now — mid-glide included —
    // is what lets one view request interrupt another without a jump. The
    // from-orientation is the camera's live quaternion for the same reason:
    // re-deriving it from the position would erase an in-flight roll.
    const fromPosition = this.perspective.position.clone();
    const fromTarget = this.orbit.target.clone();
    const toOffset = pose.position.clone().sub(pose.target);
    const toDistance = toOffset.length();
    // A pose that parks the camera on its own target has no view direction;
    // hold the current one and let the distance collapse express it.
    const toDirection =
      toDistance > 1e-9
        ? toOffset.divideScalar(toDistance)
        : new THREE.Vector3(0, 0, 1).applyQuaternion(
            this.perspective.quaternion
          );
    this.tween = {
      startTime: performance.now(),
      duration:
        glide?.durationMs ??
        tweenDurationFor(fromPosition, pose.position, fromTarget, pose.target),
      ease: glide?.ease ?? easeInOutCubic,
      fromTarget,
      toTarget: pose.target.clone(),
      fromQuaternion: this.perspective.quaternion.clone(),
      toQuaternion: tweenOrientationFor(toDirection, pose.up),
      fromDistance: Math.max(fromPosition.distanceTo(fromTarget), 1e-6),
      toDistance,
      near: pose.near,
      far: pose.far,
      up: pose.up ? screenUpForView(toDirection, pose.up) : null,
      onComplete
    };
    this.options.requestRender();
  }

  /**
   * The unit direction from the orbit target toward the camera that the
   * view is settling on: a glide's destination while one runs, else the
   * live view. Fit keeps this direction, so F pressed during a view change
   * fits the view being changed to rather than a frame of the glide.
   */
  viewDirection(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, 1).applyQuaternion(
      this.tween ? this.tween.toQuaternion : this.active.quaternion
    );
  }

  cancelTween() {
    const tween = this.tween;
    if (tween) {
      this.tween = null;
      this.inputCount += 1;
      this.settleRoll(tween);
    }
  }

  /**
   * Where a finished or interrupted glide leaves the roll: held on the up it
   * asked for, else back on world up. An interrupted sketch-entry glide still
   * lands its roll, so the sketch reads right-way-up from the first stroke.
   */
  private settleRoll(tween: CameraTween) {
    if (tween.up) {
      this.holdUp(tween.up);
    } else {
      // A glide from an upside-down view, cut short, is still upside down.
      this.releaseRoll();
    }
  }

  /** Keeps both cameras' `lookAt` on a requested screen-up. */
  private holdUp(up: THREE.Vector3) {
    this.perspective.up.copy(up);
    this.orthographic.up.copy(up);
  }

  private cancelZoom() {
    this.pendingNotchLogScale = 0;
    this.pendingPinchLogScale = 0;
    // Nothing is presenting now; the next frame may follow an idle stretch.
    this.zoomQueuedAfterLastFrame = false;
  }

  /**
   * Hands roll authority back to `lookAt`'s world-up projection once a glide
   * ends, or when a held roll is released. A world-up glide's final frame
   * was built from the same projection, so nothing moves — but leaving a
   * slerped up vector behind would roll every subsequent orbit.
   */
  private orbitsFreely(): boolean {
    return (this.options.orbitMode?.() ?? 'free') !== 'turntable';
  }

  private restoreWorldUp() {
    this.perspective.up.set(0, 0, 1);
    this.orthographic.up.copy(this.perspective.up);
  }

  /**
   * Drops a held roll for an orbit without turning the view over: a view
   * the orbit has carried past a pole stays upside down (world −Z up), and
   * one looking straight up or down keeps its screen up, where world Z would
   * be the view axis itself and `lookAt` would snap the roll. Anything else
   * goes back on world up exactly, as `restoreWorldUp` puts it.
   */
  private releaseRoll() {
    // A turntable orbits about world up and nothing else: an upside-down or
    // rolled view is turned back right way up as the orbit takes it.
    if (!this.orbitsFreely()) {
      this.restoreWorldUp();
      return;
    }
    const { viewDirection, screenUp } = cameraScreenFrame(this.active);
    const up = orbitUpFor(viewDirection, screenUp);
    if (up.z === 1) {
      this.restoreWorldUp();
    } else {
      this.holdUp(up);
    }
  }

  /**
   * Starts an orbit owned by an external viewport control such as the view
   * cube. This mirrors OrbitControls' pointer lifecycle without synthesizing
   * DOM events onto the canvas.
   */
  beginOrbitDrag() {
    if (this.disposed || this.externalOrbitActive) {
      return;
    }
    this.cancelTween();
    // The view cube orbits even while canvas rotation is off (a sketch), so
    // it always releases a held roll.
    this.releaseRoll();
    this.externalOrbitActive = true;
    this.holds.add('drag');
    this.beginGesture();
  }

  /**
   * Applies the same screen-space rotation scale OrbitControls uses for a
   * canvas drag. Keeping this conversion here makes cube and canvas orbiting
   * feel identical at every viewport size.
   */
  orbitByPixels(deltaX: number, deltaY: number) {
    if (
      this.disposed ||
      !this.externalOrbitActive ||
      !Number.isFinite(deltaX) ||
      !Number.isFinite(deltaY)
    ) {
      return;
    }
    if (deltaX !== 0 || deltaY !== 0) this.noteHeldInput();
    const height = Math.max(this.options.domElement.clientHeight, 1);
    this.orbit.rotateLeft((2 * Math.PI * deltaX) / height);
    this.orbit.rotateUp((2 * Math.PI * deltaY) / height);
    this.orbit.update();
    this.options.requestRender();
  }

  /**
   * Starts a two-finger pan and zoom owned by the viewport's touch layer,
   * ended by `endOrbitDrag`. Unlike an orbit it keeps a held roll, as wheel
   * pan and zoom do, so a sketch stays right-way-up while it is navigated.
   */
  beginPinchDrag() {
    if (this.disposed || this.externalOrbitActive) {
      return;
    }
    this.cancelTween();
    this.externalOrbitActive = true;
    this.holds.add('drag');
    this.beginGesture();
  }

  /**
   * Pans by a finger's screen travel during an external drag. Content
   * follows the finger, as the trackpad pan does: the point under it stays
   * under it at the orbit target's depth.
   */
  panByPixels(deltaX: number, deltaY: number) {
    if (
      this.disposed ||
      !this.externalOrbitActive ||
      !this.orbit.enablePan ||
      !Number.isFinite(deltaX) ||
      !Number.isFinite(deltaY)
    ) {
      return;
    }
    if (deltaX !== 0 || deltaY !== 0) this.noteHeldInput();
    this.orbit.pan(deltaX, deltaY);
    this.orbit.update();
    this.options.requestRender();
  }

  /**
   * Zooms by a pinch's change in finger spread (above 1 spreads apart, in)
   * about a client point, as the wheel zooms about the cursor. Applied at
   * once rather than queued: the fingers already move smoothly.
   */
  zoomByPinch(scale: number, clientX: number, clientY: number) {
    if (
      this.disposed ||
      !this.externalOrbitActive ||
      !this.orbit.enableZoom ||
      !Number.isFinite(scale) ||
      scale <= 0 ||
      !Number.isFinite(clientX) ||
      !Number.isFinite(clientY)
    ) {
      return;
    }
    const rect = this.options.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    this.zoomPointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    // Spreading the fingers apart brings the model closer: distance scales
    // by the inverse of the spread ratio.
    if (
      applyAnchoredZoom(
        this.active,
        this.orbit.target,
        this.zoomPointerNdc,
        -Math.log(scale),
        this.options.zoomToCursor(),
        this.zoomScratch
      )
    ) {
      // Zoom alone, orthographic above all, changes no pose the controls
      // report, so the spread is read here.
      this.noteHeldInput();
      this.orbit.update();
      this.options.requestRender();
    }
  }

  /** Releases an external orbit into the same short damping tail as canvas. */
  endOrbitDrag() {
    if (this.disposed || !this.externalOrbitActive) {
      return;
    }
    this.externalOrbitActive = false;
    this.holds.delete('drag');
    this.settleDamping();
  }

  /** Keeps screen-space projections in lockstep with OrbitControls' pose. */
  private updateOrbitForFrame(): boolean {
    const changed = this.orbit.update();
    this.active.updateMatrixWorld(true);
    return changed;
  }

  /**
   * Advances pointer-driven orbit damping; after release, plays the glide.
   *
   * OrbitControls applies damping per rendered frame, so the glide sets each
   * frame's factor from the wall-clock time since release (see
   * `orbitGlide.ts`): the curve is the same at any frame rate, the first frame
   * at or past 200 ms lands it, and a busy frame lands further along it
   * rather than stretching the coast. `now` is the frame timestamp, on the
   * same timeline as `performance.now()`.
   */
  stepOrbit(now: number): boolean {
    if (this.disposed) {
      return false;
    }
    const gapMs =
      this.lastOrbitStepAt === null ? Number.NaN : now - this.lastOrbitStepAt;
    this.lastOrbitStepAt = now;
    const glide = this.orbitGlide;
    if (glide === null) {
      return this.updateOrbitForFrame();
    }
    const fromMs = glide.elapsedMs ?? 0;
    glide.elapsedMs = orbitGlideElapsedMs(
      glide.elapsedMs,
      now - glide.releasedAt,
      gapMs
    );
    const fraction = orbitGlideStepFraction(fromMs, glide.elapsedMs);
    if (fraction >= 1) {
      this.orbitGlide = null;
      this.orbit.enableDamping = false;
      const changed = this.updateOrbitForFrame();
      this.orbit.enableDamping = true;
      this.orbit.dampingFactor = DRAG_DAMPING;
      this.emitViewChange();
      this.scheduleSettledViewChange();
      return changed;
    }
    if (fraction <= 0) {
      // A repeated timestamp advances nothing; keep the loop awake for the
      // next frame instead of reading "no movement" as the glide's end.
      return true;
    }
    this.orbit.dampingFactor = fraction;
    const changed = this.updateOrbitForFrame();
    if (!changed) {
      this.orbitGlide = null;
      this.orbit.dampingFactor = DRAG_DAMPING;
    }
    return changed;
  }

  private get zoomPending(): boolean {
    return this.pendingNotchLogScale !== 0 || this.pendingPinchLogScale !== 0;
  }

  /**
   * Advances accumulated wheel or pinch input by one rendered frame. Called
   * every frame, so a stream of packets that each settle in one frame is
   * still bounded by the real frame interval.
   */
  stepZoom(now: number): boolean {
    const gap =
      this.zoomLastFrameAt === null ? null : now - this.zoomLastFrameAt;
    const presenting = this.zoomQueuedAfterLastFrame;
    this.zoomLastFrameAt = now;
    this.zoomQueuedAfterLastFrame = false;
    if (this.disposed || !this.zoomPending) {
      return false;
    }
    // A step is bounded by the display's frame period. Only a frame that
    // follows one still presenting zoom measures it; any other frame may
    // follow an idle stretch, which input must not spend as one long frame,
    // so it takes at most a nominal frame. On a loop slower than that, a
    // packet arriving after zoom settled can spill into one more frame.
    const trusted =
      gap !== null && gap >= 0 && gap <= ZOOM_FRAME_IDLE_MS ? gap : null;
    const elapsed =
      trusted === null
        ? null
        : presenting
          ? trusted
          : Math.min(trusted, NOMINAL_ZOOM_FRAME_MS);
    const reducedMotion = this.options.reducedMotion();
    const notch = advanceWheelZoom(
      this.pendingNotchLogScale,
      elapsed,
      reducedMotion,
      'notch'
    );
    const pinch = advanceWheelZoom(
      this.pendingPinchLogScale,
      elapsed,
      reducedMotion,
      'continuous'
    );
    this.pendingNotchLogScale = notch.remainingLogScale;
    this.pendingPinchLogScale = pinch.remainingLogScale;
    const applied = applyAnchoredZoom(
      this.active,
      this.orbit.target,
      this.zoomPointerNdc,
      notch.appliedLogScale + pinch.appliedLogScale,
      this.options.zoomToCursor(),
      this.zoomScratch
    );
    // A reversal can net a frame to zero while either queue still moves.
    if (!applied && notch.appliedLogScale + pinch.appliedLogScale !== 0) {
      this.cancelZoom();
      return false;
    }
    this.zoomQueuedAfterLastFrame = this.zoomPending;
    return this.zoomPending;
  }

  /**
   * Takes the 3D mouse's latest shaped axes (see `input/spaceMouse.ts`). The
   * device reports only when a reading changes, so the camera keeps moving at
   * the held rate frame by frame in `stepSixDof` until idle axes arrive.
   */
  setSixDofInput(axes: SixDofAxes) {
    if (this.disposed) {
      return;
    }
    const finite = (value: number) => (Number.isFinite(value) ? value : 0);
    this.sixDof = {
      tx: finite(axes.tx),
      ty: finite(axes.ty),
      tz: finite(axes.tz),
      rx: finite(axes.rx),
      ry: finite(axes.ry),
      rz: finite(axes.rz)
    };
    // Wake the loop either way: a motion starts on its first frame, and an
    // idle reading ends one on the next.
    this.options.requestRender();
  }

  /** Whether a 3D mouse motion is moving the camera. */
  get sixDofMoving(): boolean {
    return this.sixDofActive;
  }

  /**
   * Advances a held 3D mouse motion by one rendered frame, ahead of
   * `stepOrbit`, which applies the queued rotation and pan. Returns true
   * while the motion continues, so the render loop keeps drawing.
   *
   * The motion is a gesture like a drag: it cancels a glide, tracks tightly
   * while held and hands off to the release glide when the cap comes back to
   * rest. With free orbiting (the default) all six axes act together, roll
   * included, as a 3D mouse does in any CAD tool; a turntable keeps the
   * model upright instead. Rotation stops wherever the controls forbid it
   * (a sketch); pan and zoom keep a held roll.
   */
  stepSixDof(now: number): boolean {
    if (this.disposed) {
      return false;
    }
    // Only the axes the controls allow count: with rotation off (a sketch) a
    // tilt is no input at all, so it neither starts a gesture nor cancels a
    // glide such as the sketch-entry one.
    const axes = this.allowedSixDof();
    if (sixDofIsIdle(axes)) {
      if (this.sixDofActive) {
        this.endSixDof();
      }
      return false;
    }
    if (this.tween) {
      // A view glide (a view key, Fit, the roll key, entering a sketch) runs
      // to its end before a held cap takes over: its completion may switch
      // projection or land a roll, which cancelling would skip.
      return true;
    }
    if (!this.sixDofActive) {
      this.sixDofActive = true;
      this.holds.add('six-dof');
      this.sixDofRotated = false;
      this.sixDofLastStepAt = null;
      this.cancelTween();
      this.beginGesture();
      // Chosen once per motion, so the model turns in place even as the
      // selection or the visible bodies change under a held cap.
      const pivot = this.options.sixDofPivot?.() ?? null;
      this.sixDofPivot =
        pivot && Number.isFinite(pivot.x + pivot.y + pivot.z)
          ? pivot.clone()
          : null;
    }
    const elapsed =
      this.sixDofLastStepAt === null
        ? SIX_DOF_FIRST_STEP_MS
        : Math.min(
            Math.max(now - this.sixDofLastStepAt, 0),
            SIX_DOF_MAX_STEP_MS
          );
    this.sixDofLastStepAt = now;
    const seconds = elapsed / 1000;
    if (seconds === 0) {
      return true;
    }
    let moved = false;
    const turning = axes.rx !== 0 || axes.ry !== 0 || axes.rz !== 0;
    if (turning) {
      const free = this.orbitsFreely();
      if (!free && !this.sixDofRotated) {
        // A turntable keeps world Z up, so a held roll is let go first.
        this.releaseRoll();
        this.sixDofRotated = true;
      }
      moved =
        this.turnSixDof(
          axes,
          SIX_DOF_RATES.rotationRadPerSecond * seconds,
          free
        ) || moved;
    }
    if (axes.tx !== 0 || axes.ty !== 0) {
      const pixels =
        Math.max(this.options.domElement.clientHeight, 1) *
        SIX_DOF_RATES.panViewportHeightsPerSecond *
        seconds;
      // OrbitControls pans along the camera matrix's axes; a pose set since
      // the last frame (a snapped view) has not refreshed it yet.
      this.active.updateMatrixWorld();
      // Content follows the cap: screen pixels grow downward.
      this.orbit.pan(axes.tx * pixels, -axes.ty * pixels);
      moved = true;
    }
    if (axes.tz !== 0) {
      // Pulling the cap toward you brings the model closer: a negative log
      // scale shortens the distance. Toward the pivot while it is on screen,
      // so the model stays put as it grows; else toward the view's centre.
      const towardPivot = this.sixDofPivotNdc(this.sixDofZoomNdc);
      moved =
        applyAnchoredZoom(
          this.active,
          this.orbit.target,
          this.sixDofZoomNdc,
          -axes.tz * SIX_DOF_RATES.zoomLogScalePerSecond * seconds,
          towardPivot,
          this.zoomScratch
        ) || moved;
    }
    if (moved) {
      // The cap deflected and the view moved: the user's hand, zoom alone
      // included.
      this.noteHeldInput();
      this.options.requestRender();
    }
    return true;
  }

  /**
   * Turns the model about the pivot by one frame of the cap's rotation.
   *
   * Free orbiting turns about the screen's own axes at once: tilt about
   * screen right, spin about screen up, roll about the view axis. A
   * turntable spins about world Z instead, gives no roll, and stops a tilt
   * short of the top and bottom views. Either way the camera and its orbit
   * target take the inverse turn rigidly about the pivot, so the target stays
   * on the view axis wherever the pivot is, and the camera's up is held at
   * the turned screen up for OrbitControls' `lookAt` to rebuild exactly this
   * orientation. Returns whether anything turned.
   */
  private turnSixDof(axes: SixDofAxes, angle: number, free: boolean): boolean {
    const camera = this.active;
    const turn = free
      ? this.freeTurn(axes, angle)
      : this.turntableTurn(axes, angle);
    if (!turn) {
      return false;
    }
    const pivot = (this.sixDofPivot ?? this.orbit.target).clone();
    camera.position.sub(pivot).applyQuaternion(turn).add(pivot);
    this.orbit.target.sub(pivot).applyQuaternion(turn).add(pivot);
    camera.quaternion.premultiply(turn).normalize();
    if (free) {
      this.holdUp(
        new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
      );
    } else {
      this.restoreWorldUp();
    }
    return true;
  }

  /** The camera's share of a free turn: the inverse of the model's. */
  private freeTurn(axes: SixDofAxes, angle: number): THREE.Quaternion | null {
    const axis = new THREE.Vector3(axes.rx, axes.ry, axes.rz).applyQuaternion(
      this.active.quaternion
    );
    const magnitude = axis.length();
    if (!(magnitude > 0)) {
      return null;
    }
    return new THREE.Quaternion().setFromAxisAngle(
      axis.divideScalar(magnitude),
      -magnitude * angle
    );
  }

  /**
   * The camera's share of a turntable turn: the tilt about the screen's
   * right, then the spin about world Z. Each on its own leaves the view
   * roll-free, so world up rebuilds it exactly; one combined axis would not.
   * A tilt that would pass the top or bottom view is dropped.
   */
  private turntableTurn(
    axes: SixDofAxes,
    angle: number
  ): THREE.Quaternion | null {
    const camera = this.active;
    let turned = false;
    const turn = new THREE.Quaternion();
    if (axes.rx !== 0) {
      // A roll-free view's right is level, so a tilt about it swings the view
      // direction within its vertical plane: the polar angle changes by
      // exactly the tilt. Clamp the tilt to the room left before the pole, so
      // one step can never land past it — an endpoint check alone lets a
      // step cross, and world up then flips the view a half turn.
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(
        camera.quaternion
      );
      const back = new THREE.Vector3(0, 0, 1).applyQuaternion(
        camera.quaternion
      );
      const polar = Math.acos(THREE.MathUtils.clamp(back.z, -1, 1));
      const tiltAngle = -axes.rx * angle;
      const towardTop =
        back.clone().applyAxisAngle(right, Math.sign(tiltAngle) * 1e-3).z >
        back.z;
      const room =
        (towardTop ? polar : Math.PI - polar) - TURNTABLE_POLE_MARGIN;
      const allowed = Math.min(Math.abs(tiltAngle), Math.max(room, 0));
      if (allowed > 0) {
        turn.setFromAxisAngle(right, Math.sign(tiltAngle) * allowed);
        turned = true;
      }
    }
    if (axes.ry !== 0) {
      // The sense that keeps the model moving with the cap upside down too.
      const screenUpZ = new THREE.Vector3(0, 1, 0).applyQuaternion(
        camera.quaternion
      ).z;
      turn.premultiply(
        new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 0, screenUpZ < 0 ? -1 : 1),
          -axes.ry * angle
        )
      );
      turned = true;
    }
    return turned ? turn : null;
  }

  /**
   * Writes the pivot's place on screen into `ndc` and returns true while it
   * is in view; otherwise leaves the view's centre there and returns false.
   */
  private sixDofPivotNdc(ndc: THREE.Vector2): boolean {
    ndc.set(0, 0);
    const pivot = this.sixDofPivot;
    if (!pivot) {
      return false;
    }
    this.active.updateMatrixWorld();
    const projected = pivot.clone().project(this.active);
    if (
      !Number.isFinite(projected.x) ||
      !Number.isFinite(projected.y) ||
      Math.abs(projected.x) > 1 ||
      Math.abs(projected.y) > 1 ||
      projected.z <= -1 ||
      projected.z >= 1
    ) {
      return false;
    }
    ndc.set(projected.x, projected.y);
    return true;
  }

  /**
   * Rolls the view a quarter turn about its own axis, the 3D mouse's roll
   * key: `1` turns the model clockwise on screen, `-1` anticlockwise. The
   * glide keeps the camera where it is and lands holding the new roll.
   */
  rollView(direction: 1 | -1) {
    if (this.disposed || !this.orbit.enabled || !this.orbit.enableRotate) {
      return;
    }
    // Land any in-flight glide's pose first, so the turn starts from what
    // is on screen.
    const camera = this.perspective;
    this.followOrthographic();
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
    // The screen up swings toward the old left: what was left is now on top,
    // so the picture turns clockwise.
    const up = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(camera.quaternion)
      .applyAxisAngle(back, (direction * Math.PI) / 2);
    this.startTween(
      {
        position: camera.position.clone(),
        target: this.orbit.target.clone(),
        near: camera.near,
        far: camera.far,
        up
      },
      undefined,
      { durationMs: SIX_DOF_ROLL_MS }
    );
  }

  /** The held axes the controls allow; all idle while they are off. */
  private allowedSixDof(): SixDofAxes {
    const axes = this.sixDof;
    const { enabled, enableRotate, enablePan, enableZoom } = this.orbit;
    const rotate = enabled && enableRotate;
    const pan = enabled && enablePan;
    return {
      tx: pan ? axes.tx : 0,
      ty: pan ? axes.ty : 0,
      tz: enabled && enableZoom ? axes.tz : 0,
      rx: rotate ? axes.rx : 0,
      ry: rotate ? axes.ry : 0,
      rz: rotate ? axes.rz : 0
    };
  }

  private endSixDof() {
    this.sixDofActive = false;
    this.holds.delete('six-dof');
    this.sixDofPivot = null;
    this.sixDofRotated = false;
    this.sixDofLastStepAt = null;
    this.settleDamping();
  }

  /**
   * Re-pivots the orbit onto a picked point's depth. The camera does not
   * move and does not turn, so nothing on screen shifts; only the centre of
   * the next rotation changes.
   */
  pivotOn(point: THREE.Vector3) {
    this.cancelZoom();
    const forward = new THREE.Vector3();
    this.active.getWorldDirection(forward);
    const pivot = orbitPivotForPoint(this.active.position, forward, point);
    if (!pivot) {
      return;
    }
    this.orbit.target.copy(pivot);
    this.orbit.update();
    this.followOrthographic();
    // OrbitControls only emits a change when the camera moves, which this
    // deliberately avoids. Publish the pivot to memory now; a press-and-hold
    // remains storage-free and its release re-arms this settle path.
    this.emitViewChange();
    this.scheduleSettledViewChange();
  }

  /**
   * Turns canvas rotation off or back on. The lock outlives a projection
   * switch, which rebuilds the controls; the view cube still orbits.
   */
  setRotationLocked(locked: boolean) {
    this.rotationLocked = locked;
    this.orbit.enableRotate = !locked;
  }

  /**
   * Re-reads the navigation preferences onto the live controls. Called when
   * the user changes them; a projection switch picks them up on its own,
   * because it builds fresh controls.
   */
  refreshNavigationPreferences() {
    this.cancelZoom();
    this.orbit.zoomToCursor = this.options.zoomToCursor();
    this.applyPointerBindings(this.orbit);
  }

  /**
   * OrbitControls normally turns Shift+left-drag into a pan. Temporarily
   * presenting the left button as pan makes its built-in modifier swap choose
   * rotate instead, without replacing or patching the third-party controls.
   */
  setShiftOrbitActive(active: boolean) {
    this.applyPointerBindings(this.orbit, active);
  }

  private applyPointerBindings(
    orbit: OrbitControls<THREE.Camera>,
    shiftOrbit = false
  ) {
    const middleDrag = this.options.middleDrag();
    const bindings = shiftOrbit
      ? shiftOrbitBindingsFor(middleDrag)
      : pointerBindingsFor(middleDrag);
    const toMouse = (action: string) =>
      action === 'orbit'
        ? THREE.MOUSE.ROTATE
        : action === 'pan'
          ? THREE.MOUSE.PAN
          : action === 'zoom'
            ? THREE.MOUSE.DOLLY
            : null;
    orbit.mouseButtons = {
      LEFT: toMouse(bindings.left),
      MIDDLE: toMouse(bindings.middle),
      RIGHT: toMouse(bindings.right)
    };
  }

  /** Advances an in-flight glide. Returns true while one is still running. */
  stepTween(now: number): boolean {
    const tween = this.tween;
    if (!tween) {
      return false;
    }
    // A frame's own time is when it was due, which on a busy main thread is
    // before a glide started from an event just ahead of it. Read as less
    // than nothing, the ease threw the camera the other way: for one drawn
    // frame an opened panel showed the model at twice its size.
    const t = THREE.MathUtils.clamp(
      (now - tween.startTime) / tween.duration,
      0,
      1
    );
    const eased = tween.ease(t);
    const quaternion = tween.fromQuaternion
      .clone()
      .slerp(tween.toQuaternion, eased);
    const target = new THREE.Vector3().lerpVectors(
      tween.fromTarget,
      tween.toTarget,
      eased
    );
    const distance = THREE.MathUtils.lerp(
      tween.fromDistance,
      tween.toDistance,
      eased
    );
    // The camera sits along its own view axis: local +Z, taken to world.
    this.perspective.position
      .copy(target)
      .addScaledVector(
        new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion),
        distance
      );
    this.perspective.quaternion.copy(quaternion);
    // OrbitControls' update() runs right after this and re-derives the
    // orientation with `lookAt`. Handing both cameras the slerped frame's own
    // up axis makes that lookAt reproduce the slerp exactly instead of
    // stomping its roll with a world-up projection of the mid-glide view.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
    this.perspective.up.copy(up);
    this.orthographic.up.copy(up);
    this.orbit.target.copy(target);
    if (this.mode === 'orthographic') {
      this.syncOrthographic(false);
    }
    if (t >= 1) {
      this.tween = null;
      this.settleRoll(tween);
      this.perspective.near = tween.near;
      this.perspective.far = tween.far;
      this.perspective.updateProjectionMatrix();
      tween.onComplete?.();
      this.emitViewChange();
      this.scheduleSettledViewChange();
    }
    return true;
  }

  capture(): ViewportCameraState {
    const position = this.active.position;
    const target = this.orbit.target;
    const up = this.active.up;
    // World up is the default a restore falls back to, so it is left out:
    // a right-way-up pose records exactly what it did before.
    const holdsWorldUp = up.x === 0 && up.y === 0 && up.z === 1;
    return {
      position: [position.x, position.y, position.z],
      target: [target.x, target.y, target.z],
      orthographicZoom: this.orthographic.zoom,
      orthographicHalfHeight: Math.abs(this.orthographic.top),
      fieldOfView: this.perspective.fov,
      ...(holdsWorldUp ? {} : { up: [up.x, up.y, up.z] })
    };
  }

  /**
   * Restores a durable pose. Returns after the perspective pose is in place;
   * the orthographic frustum is only rebuilt when that projection is asked
   * for, so a saved ortho framing survives the switch exactly.
   */
  restore(state: ViewportCameraState, projection: ProjectionMode) {
    this.cancelZoom();
    this.restoreWorldUp();
    this.perspective.position.fromArray(state.position);
    this.orbit.target.fromArray(state.target);
    // A pose framed at another field of view (the preference changed since
    // it was saved) is dollied as a live change would be, so it shows the
    // same span at the target rather than appearing zoomed in or out. Only an
    // angle the preference can hold counts: near 180° the tangent ratio would
    // throw the camera out of sight, so anything else restores as unrecorded.
    const savedFov = state.fieldOfView;
    if (
      savedFov !== undefined &&
      Number.isFinite(savedFov) &&
      savedFov >= VIEWPORT_FIELD_OF_VIEW_BOUNDS.min &&
      savedFov <= VIEWPORT_FIELD_OF_VIEW_BOUNDS.max &&
      Math.abs(savedFov - this.perspective.fov) > 1e-9
    ) {
      const ratio =
        Math.tan(THREE.MathUtils.degToRad(savedFov / 2)) /
        Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      this.perspective.position
        .sub(this.orbit.target)
        .multiplyScalar(ratio)
        .add(this.orbit.target);
      // The clipping range follows the dolly, as in `setFieldOfView`, but
      // only ever widens: these planes were not set for this pose, and a
      // restored camera counts as fitted, so a model pushed past `far` (a
      // 90° pose reopened at 15° stands about 7.6 times further back) would
      // stay clipped away.
      this.perspective.near = Math.min(
        this.perspective.near,
        this.perspective.near * ratio
      );
      this.perspective.far = Math.max(
        this.perspective.far,
        this.perspective.far * ratio
      );
      this.perspective.updateProjectionMatrix();
    }
    this.holdRecordedUp(state.up);
    this.perspective.lookAt(this.orbit.target);
    this.perspective.updateMatrixWorld(true);
    // Already orthographic, the controls drive the ortho camera, and
    // `applyProjection` below changes nothing: seat the ortho camera on the
    // restored pose before they update, or it keeps its old position under
    // the new target and frustum. A pose restored without a glide (I03 lands
    // a rescaled pose at once) tilted and shifted the view.
    if (this.mode === 'orthographic' && projection === 'orthographic') {
      this.orthographic.up.copy(this.perspective.up);
      this.syncOrthographic(false);
    }
    this.orbit.update();
    if (projection !== 'orthographic') {
      return;
    }
    this.applyProjection('orthographic');
    if (state.orthographicHalfHeight) {
      const aspect = this.aspect();
      const halfHeight = state.orthographicHalfHeight;
      this.orthographic.left = -halfHeight * aspect;
      this.orthographic.right = halfHeight * aspect;
      this.orthographic.top = halfHeight;
      this.orthographic.bottom = -halfHeight;
    }
    this.orthographic.zoom = state.orthographicZoom;
    this.orthographic.updateProjectionMatrix();
    this.orbit.update();
    this.emitViewChange();
    this.scheduleSettledViewChange();
  }

  /**
   * Puts a restored pose back on the up it was saved holding, so a view left
   * upside down reopens upside down. An up along the view axis fixes no roll,
   * and an absent or malformed one is a pose saved right way up: both stay
   * on world up.
   */
  private holdRecordedUp(value: unknown) {
    const up = recordedUp(value);
    if (!up) {
      return;
    }
    const offset = this.perspective.position.clone().sub(this.orbit.target);
    const length = offset.length();
    if (!(length > 0) || Math.abs(up.dot(offset) / length) > 1 - 1e-9) {
      return;
    }
    this.holdUp(up);
  }

  /**
   * Resizing changes only the horizontal span. The active orthographic pose,
   * vertical framing, and zoom are preserved exactly.
   */
  handleResize() {
    const aspect = this.aspect();
    this.perspective.aspect = aspect;
    this.perspective.updateProjectionMatrix();
    if (this.mode !== 'orthographic') {
      return;
    }
    const halfHeight = Math.max(Math.abs(this.orthographic.top), 0.0001);
    this.orthographic.left = -halfHeight * aspect;
    this.orthographic.right = halfHeight * aspect;
    this.orthographic.top = halfHeight;
    this.orthographic.bottom = -halfHeight;
    this.orthographic.updateProjectionMatrix();
  }

  /** The perspective camera's vertical field of view, in degrees. */
  get fieldOfView(): number {
    return this.perspective.fov;
  }

  /**
   * Widens or narrows the perspective view while keeping the framing: the
   * camera dollies along its view axis so the span at the orbit target —
   * distance × tan(fov / 2) — is unchanged, and the part stays the size it
   * was on screen while the depth cue changes. The orthographic frustum is
   * derived from that same span, so it is untouched. Near and far scale with
   * the distance so depth precision is what it was.
   */
  setFieldOfView(degrees: number) {
    const next = THREE.MathUtils.clamp(
      degrees,
      VIEWPORT_FIELD_OF_VIEW_BOUNDS.min,
      VIEWPORT_FIELD_OF_VIEW_BOUNDS.max
    );
    const current = this.perspective.fov;
    if (!Number.isFinite(next) || Math.abs(next - current) < 1e-9) {
      return;
    }
    this.cancelZoom();
    // The view's settings changing (an account's adopted on sign-in) cut the
    // glide, not the user: it still counts for `inputSerial`, but it is not
    // a hand on the camera for `inputAt` (re-check of #2712).
    const inputAt = this.lastInputAt;
    this.cancelTween();
    this.lastInputAt = inputAt;
    this.followOrthographic();
    const ratio =
      Math.tan(THREE.MathUtils.degToRad(current / 2)) /
      Math.tan(THREE.MathUtils.degToRad(next / 2));
    const { perspective } = this;
    perspective.position.sub(this.orbit.target).multiplyScalar(ratio);
    perspective.position.add(this.orbit.target);
    perspective.near *= ratio;
    perspective.far *= ratio;
    perspective.fov = next;
    perspective.updateProjectionMatrix();
    perspective.updateMatrixWorld();
    if (this.mode === 'orthographic') {
      // The controls drive the ortho camera, whose picture this does not
      // change; updating them would only re-derive its pose to the ulp.
      return;
    }
    this.orbit.update();
    this.emitViewChange();
    this.scheduleSettledViewChange();
    this.options.requestRender();
  }

  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.options.domElement.removeEventListener(
      'pointerdown',
      this.applyRightButtonModifier,
      true
    );
    this.options.domElement.removeEventListener(
      'pointerdown',
      this.notePointerPress,
      { capture: true }
    );
    this.options.domElement.removeEventListener(
      'pointermove',
      this.noteHeldPointerMove,
      { capture: true }
    );
    this.wheelElement.removeEventListener('wheel', this.handleWheel, {
      capture: true
    });
    this.controlRoot.removeEventListener('keydown', this.handleControlKeyDown, {
      capture: true
    });
    this.controlRoot.removeEventListener('keyup', this.handleControlKeyUp, {
      capture: true
    });
    this.cancelZoom();
    this.gestureActive = false;
    this.externalOrbitActive = false;
    this.holds.clear();
    this.sixDof = { ...SIX_DOF_IDLE };
    this.sixDofActive = false;
    this.orbitGlide = null;
    if (this.settleTimeout !== null) {
      window.clearTimeout(this.settleTimeout);
      this.settleTimeout = null;
    }
    this.disposeOrbit();
  }
}
