import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { SELECTION_SEMANTICS } from '../render/semantics';
import { disposeMaterial } from '../render/programRetention';

export { keepProgram } from '../render/programRetention';

/**
 * Selection-first drag handles.
 *
 * Every rig is built the same way, and the viewport drives them all through
 * this one contract: arm a rig, rescale its `group` per frame, drag or type a
 * value, read it back on release. Adding an affordance — a radius handle on a
 * cylinder, an angle handle for a revolve, spacing for a pattern — means
 * implementing `DragRig`, not teaching the viewport a new shape.
 *
 * The split between the two groups is the part that is easy to get wrong.
 * `group` sits at a world anchor but its children are in pixel-ish local
 * units and it is rescaled every frame to stay screen-constant, exactly like
 * the move gizmo. `worldGroup` holds true world-space geometry — leaders,
 * ghosts — and must never be rescaled.
 */
export interface DragRig {
  /** Identifies the affordance; also tagged onto the hit mesh. */
  readonly kind: string;
  /** Screen-constant part (visuals + hit target); rescaled per frame. */
  readonly group: THREE.Group;
  /** World-space part; never rescaled. Empty when a rig needs none. */
  readonly worldGroup: THREE.Group;
  /** Where the gesture started, in world space. */
  readonly origin: THREE.Vector3;
  /** Unit direction a positive drag travels along. */
  readonly direction: THREE.Vector3;
  /** Drives the preview; also called by exact numeric entry. */
  setValue(value: number): void;
  value(): number;
  /** Optional invalid-preview treatment for rigs that can rebuild exactly. */
  setWarning?(warning: boolean): void;
  /** World point the value chip should track, given the rig's frame scale. */
  chipAnchor(gizmoScale: number): THREE.Vector3;
  /**
   * The dimension line the chip rides, when the rig draws one: the viewport
   * lays the label along it on screen. Null when there is no line to ride.
   */
  chipLine?(): { start: THREE.Vector3; end: THREE.Vector3 } | null;
  /**
   * What a radial rig's dimension line measures: rim to rim through the axis
   * for a diameter, axis to rim for a radius. Rigs without one omit it.
   */
  setSpanMode?(mode: 'diameter' | 'radius'): void;
  /**
   * The value a pointer ray names, for rigs whose value is not a distance
   * along `direction` (an angle swept about an axis). `previous` is the
   * value before this move, so a rig can stay continuous across a wrap.
   * Null when the ray names nothing (parallel to the rig's plane). Linear
   * rigs omit it and the viewport projects the pointer onto `direction`.
   */
  valueFromRay?(
    ray: THREE.Ray,
    previous: number,
    /**
     * A step to snap to, before the range clamps: a drag past an end that
     * is no multiple of the step (a 12.04 face) still reaches that end.
     * Rigs that omit it are snapped by the viewport after their clamp.
     */
    snap?: number,
    /**
     * How the handle was taken hold of. A rig that can read the pointer more
     * than one way picks the way from it, so a drag that crosses the view
     * where they part is read the same way to its end.
     */
    grab?: HandleGrab
  ): number | null;
  /**
   * Hides the rig's reference/sweep ghost while the body preview shows the
   * geometry change itself.
   */
  setChangeShownByBody?(shown: boolean): void;
  /**
   * Advances the rig's own eased state — its entrance, and whether the
   * pointer is over it. Returns true while something is still moving, so the
   * render loop knows to keep drawing. Rigs without eased state omit it.
   */
  step?(dtMs: number): boolean;
  /** Marks the rig as the thing under the pointer, before any press. */
  setHot?(hot: boolean): void;
  /**
   * Turns a screen-space rig to face the camera. Called once per frame after
   * the rescale, so a flat handle keeps its drawn shape from every angle
   * instead of foreshortening with the face normal.
   */
  orient?(camera: THREE.Camera): void;
  /**
   * Skips the entrance: shows the rig at once, for a rig that takes over
   * from one already on screen (a handle re-armed on the face it just moved),
   * where fading in would read as the handle blinking out and back.
   */
  appear?(): void;
  /**
   * Starts the rig leaving. Disarming disposes immediately without this; with
   * it the caller keeps stepping the rig until `isGone()`, then disposes.
   */
  beginExit?(): void;
  isGone?(): boolean;
  dispose(): void;
}

/** The press that took hold of a handle: its ray, and the value it held. */
export interface HandleGrab {
  ray: THREE.Ray;
  value: number;
}

export interface HandleVec3 {
  x: number;
  y: number;
  z: number;
}

export const HANDLE_COLOR = SELECTION_SEMANTICS.handle.idle;

/** Handles draw over the model so the target is never buried in geometry. */
export const HANDLE_RENDER_ORDER = 30;

/** Local distance past the handle where the value chip floats. */
export const CHIP_ANCHOR_LOCAL_DISTANCE = 1.3;

export function toVector3(value: HandleVec3): THREE.Vector3 {
  return new THREE.Vector3(value.x, value.y, value.z);
}

/** The opaque orange every handle shares. */
export function handleMaterial(opacity = 0.95): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: HANDLE_COLOR,
    transparent: true,
    opacity,
    depthTest: false
  });
}

/**
 * The invisible fat volume pointer picks test against. Kept well larger than
 * the visible handle so the affordance is reachable without precision aiming.
 */
export function createHitMesh(
  geometry: THREE.BufferGeometry,
  kind: string
): THREE.Mesh {
  const hit = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hit.userData.directHandle = true;
  hit.userData.handleKind = kind;
  return hit;
}

/** Adds children at the shared render order. */
export function addHandleParts(group: THREE.Group, parts: THREE.Object3D[]) {
  for (const part of parts) {
    part.renderOrder = HANDLE_RENDER_ORDER;
    group.add(part);
  }
}

/** Detaches and frees every geometry and material a rig owns. */
export function disposeRigGroups(...groups: THREE.Group[]) {
  for (const group of groups) {
    group.removeFromParent();
    group.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof Line2) {
        (child.geometry as THREE.BufferGeometry).dispose();
        disposeMaterial(child.material as THREE.Material);
      }
    });
  }
}

/**
 * Takes a rig off screen: fades it out when it can leave, or disposes it.
 *
 * A rig showing the refused warning is disposed at once. Its face is no
 * longer selected and the value it warned about is gone with the pick, so
 * an orange handle fading over that face read as a failure still standing
 * there.
 */
export function retireRig(rig: DragRig, retiring: DragRig[]): void {
  if (
    !rig.beginExit ||
    !rig.isGone ||
    rig.group.userData.previewWarning === true
  ) {
    rig.dispose();
    return;
  }
  rig.beginExit();
  retiring.push(rig);
}

/** Disposes faded-out rigs, and reports whether any are still leaving. */
export function stepRetiringRigs(retiring: DragRig[], dtMs: number): boolean {
  let animating = false;
  for (let index = retiring.length - 1; index >= 0; index -= 1) {
    const rig = retiring[index]!;
    const moved = rig.step?.(dtMs) ?? false;
    // A leaving rig that reports no motion will never report gone either;
    // holding it would pin the loop and leave a half-faded ghost on screen.
    if (rig.isGone?.() || !moved) {
      rig.dispose();
      retiring.splice(index, 1);
    } else {
      animating = true;
    }
  }
  return animating;
}
