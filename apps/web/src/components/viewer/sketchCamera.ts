import * as THREE from 'three';
import type { Vector3 } from '@openzcad/shared';
import {
  computeNormalToFacePose,
  type CameraPose,
  type NdcFrame
} from '@openzcad/viewport';

/** Presentation-only: a view within one degree already faces this plane. */
export function alreadyFacesSketch(
  camera: THREE.Camera,
  normal: Vector3
): boolean {
  const direction = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (direction.lengthSq() < 1e-12) return false;
  return (
    camera.getWorldDirection(new THREE.Vector3()).dot(direction.normalize()) <
    -Math.cos(Math.PI / 180)
  );
}

/** The visible roll, including a held plane roll rather than world up. */
export function sketchReturnUp(camera: THREE.Camera): THREE.Vector3 {
  return new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
}

/**
 * The view on screen as a pose a glide can go back to. An orthographic zoom
 * is no distance of the perspective camera's, so it is turned into one:
 * without that, a sketch zoomed by the wheel came back at its first size.
 */
export function drawnPose(view: {
  camera: THREE.PerspectiveCamera;
  orthographic: THREE.OrthographicCamera;
  projection: 'perspective' | 'orthographic';
  controls: { target: THREE.Vector3 };
}): CameraPose {
  const { camera, orthographic, controls } = view;
  const flat = view.projection === 'orthographic';
  const seen: THREE.Camera = flat ? orthographic : camera;
  const target = controls.target.clone();
  const offset = seen.position.clone().sub(target);
  if (flat && offset.lengthSq() > 1e-12) {
    offset.setLength(
      Math.abs(orthographic.top) /
        (Math.max(orthographic.zoom, 1e-4) *
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
    );
  }
  return {
    position: target.clone().add(offset),
    target,
    up: sketchReturnUp(seen),
    near: camera.near,
    far: camera.far
  };
}

/** A box's corners and `origin`, the points a sketch on a plane is drawn by. */
function sketchReach(model: THREE.Box3, origin: THREE.Vector3) {
  return [
    origin,
    ...Array.from(
      { length: 8 },
      (_, index) =>
        new THREE.Vector3(
          index & 1 ? model.max.x : model.min.x,
          index & 2 ? model.max.y : model.min.y,
          index & 4 ? model.max.z : model.min.z
        )
    )
  ];
}

/**
 * Where a touch stage opens a new sketch on a plane, when `pose` (head-on
 * over its origin, at the distance the camera had) would leave the model or
 * the origin under something: both framed in `stage`, what is left clear.
 * On an iPad held upright, with a panel docked and the sketch's rails up,
 * the origin stood in the middle of the canvas and the part to sketch on
 * wholly behind them (the iPad review, J7).
 *
 * Null keeps `pose`: nothing to frame, or nothing in the way of it.
 */
export function clearSketchPose(
  camera: THREE.PerspectiveCamera,
  pose: Pick<CameraPose, 'position' | 'target' | 'up'>,
  {
    origin,
    normal,
    up,
    model
  }: {
    origin: THREE.Vector3;
    normal: THREE.Vector3;
    up: THREE.Vector3 | null;
    model: THREE.Box3;
  },
  stage: NdcFrame | undefined,
  isClear: (corners: THREE.Vector3[]) => boolean
): CameraPose | null {
  if (model.isEmpty() || !stage) return null;
  const points = sketchReach(model, origin);
  const there = camera.clone();
  there.position.copy(pose.position);
  if (pose.up) there.up.copy(pose.up);
  else there.up.set(0, 0, 1);
  there.lookAt(pose.target);
  there.updateMatrixWorld();
  if (isClear(points.map((point) => point.clone().project(there)))) return null;
  const center = new THREE.Box3()
    .setFromPoints(points)
    .getCenter(new THREE.Vector3());
  return computeNormalToFacePose(camera, points, center, normal, up, stage);
}

/**
 * How far the camera travels for what it draws at `anchor` to move by
 * (`dx`, `dy`) across the canvas, in normalized device coordinates, without
 * turning or changing size.
 */
export function screenSlide(
  camera: THREE.Camera,
  anchor: THREE.Vector3,
  dx: number,
  dy: number
): THREE.Vector3 {
  const moved = anchor.clone().project(camera);
  moved.set(moved.x + dx, moved.y + dy, moved.z);
  return anchor.clone().sub(moved.unproject(camera));
}

/**
 * `pose`, head-on over a new sketch's origin, slid sideways so the origin
 * stands midway across `stage`: in the middle of the canvas it was up
 * against the relations rail with a panel docked at 1024 px, with no room
 * for the first shape beside it.
 */
export function centredSketchPose(
  camera: THREE.PerspectiveCamera,
  pose: CameraPose,
  origin: THREE.Vector3,
  stage: NdcFrame | undefined
): CameraPose {
  if (!stage) return pose;
  const there = camera.clone();
  there.position.copy(pose.position);
  if (pose.up) there.up.copy(pose.up);
  else there.up.set(0, 0, 1);
  there.lookAt(pose.target);
  there.updateMatrixWorld();
  const slide = screenSlide(
    there,
    origin,
    (stage.minX + stage.maxX) / 2 - origin.clone().project(there).x,
    0
  );
  return {
    ...pose,
    position: pose.position.clone().add(slide),
    target: pose.target.clone().add(slide)
  };
}

/** The relations rail and its gap, beside the instrument rail. */
const RELATIONS_LANE_PX = 50;

/**
 * `stage` as a sketch leaves it: short of the relations rail, which stands
 * inside the instrument rail the stage is measured to. The first sketch's is
 * loaded after its view is set, so until it is there its lane is taken off.
 */
export function withRelationsLane(
  canvas: HTMLElement,
  stage: NdcFrame | undefined
): NdcFrame | undefined {
  const shell = canvas.closest('.app-shell');
  const { left, width } = canvas.getBoundingClientRect();
  if (
    !stage ||
    !shell ||
    width <= 0 ||
    shell.getAttribute('data-shell') === 'compact'
  )
    return stage;
  const rail = shell
    .querySelector('.sketch-relations')
    ?.getBoundingClientRect();
  const maxX = rail?.width
    ? Math.min(stage.maxX, ((rail.left - left) / width) * 2 - 1)
    : stage.maxX - (2 * RELATIONS_LANE_PX) / width;
  return maxX > stage.minX ? { ...stage, maxX } : stage;
}

/**
 * How far to slide something drawn at `corners` for it to stand in `stage`,
 * in normalized device coordinates: along each axis it runs out of, to that
 * axis's middle. Null when it is in the stage already.
 */
export function slideIntoStage(
  corners: readonly { x: number; y: number }[],
  stage: NdcFrame
): { dx: number; dy: number } | null {
  const along = (values: number[], min: number, max: number) => {
    const low = Math.min(...values);
    const high = Math.max(...values);
    return low >= min && high <= max ? 0 : (min + max) / 2 - (low + high) / 2;
  };
  const dx = along(
    corners.map(({ x }) => x),
    stage.minX,
    stage.maxX
  );
  const dy = along(
    corners.map(({ y }) => y),
    stage.minY,
    stage.maxY
  );
  return dx === 0 && dy === 0 ? null : { dx, dy };
}

/** The least of its own size the planes are drawn at: still a finger's. */
const PLANES_MIN_SIZE = 0.6;

/**
 * The most of its own size something drawn at `corners` (in normalized
 * device coordinates) can keep and still stand in `stage`'s height. On a
 * phone held sideways the planes are taller than what the chooser and the
 * command bar leave, and one of them stood behind the bar.
 */
export function sizeForStage(
  corners: readonly { y: number }[],
  stage: NdcFrame
): number {
  const ys = corners.map(({ y }) => y);
  const room = (stage.maxY - stage.minY) / (Math.max(...ys) - Math.min(...ys));
  return room >= 1 ? 1 : Math.max(PLANES_MIN_SIZE, room * 0.98);
}

/**
 * Where to look from the same place for something drawn at `corners` to
 * stand in `stage`: past it, to the side the sheet is on. A phone's sheet
 * takes half the screen, and slid that far over (`slideIntoStage`) the
 * planes were seen from the side, Front edge-on. `corners` is asked for them
 * at a share of their size: they are drawn at the most of it, `size`, that a
 * stage shorter than they are has room for. No `direction` when they stand
 * there already, and, unless they are `alone`, where a part beside them
 * leaves no room even at the least.
 */
export function lookIntoStage(
  camera: THREE.PerspectiveCamera,
  corners: (size: number) => THREE.Vector3[],
  stage: NdcFrame,
  alone: boolean
): { direction: THREE.Vector3 | null; size: number } {
  const eye = camera.clone();
  let size = 1;
  let turned = false;
  // Off to the side everything is drawn larger, so each look tells the next.
  for (let look = 0; look < 12; look += 1) {
    eye.updateMatrixWorld();
    const drawn = corners(size).map((corner) => corner.project(eye));
    const { min, max } = new THREE.Box3().setFromPoints(drawn);
    const room = Math.min(
      (stage.maxX - stage.minX) / (max.x - min.x),
      (stage.maxY - stage.minY) / (max.y - min.y)
    );
    if (room < 1 && size > PLANES_MIN_SIZE) {
      size = Math.max(PLANES_MIN_SIZE, size * room * 0.98);
      continue;
    }
    if (room < 1 && !alone) return { direction: null, size };
    const slide = slideIntoStage(drawn, stage);
    if (!slide) break;
    turned = true;
    eye.lookAt(new THREE.Vector3(-slide.dx, -slide.dy, 0.5).unproject(eye));
  }
  return {
    direction: turned ? eye.getWorldDirection(new THREE.Vector3()) : null,
    size
  };
}

export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether two readings of a sketch hold the same objects, unedited. */
export function sameSketchObjects(
  a: readonly { id: string; data: unknown }[] | undefined,
  b: readonly { id: string; data: unknown }[] | undefined
): boolean {
  if (!a || !b) return a === b;
  return (
    a.length === b.length &&
    a.every(({ id, data }, i) => b[i]!.id === id && b[i]!.data === data)
  );
}

/** The room kept between a sketch's shape and what stands beside it. */
const SKETCH_CLEAR_MARGIN_PX = 24;

/**
 * How a sketch's view moves for the shape its card edits, in CSS pixels:
 * off the card and off the relations rail, whichever hides it, and midway
 * between them when they leave less room than it takes; `scale` is what
 * would make it fit there.
 *
 * Only a shape they actually hide moves the view: enough of it under them
 * that an end or a corner cannot be taken hold of. One beside them, or
 * merely touching, stays where the user put it, so a press that follows
 * lands where it was aimed. Null leaves the view alone. With `moving`, the
 * view is on its way already (backed off to fit) and the shape is placed
 * whether or not it is still hidden.
 */
export function sketchClearMove(
  shape: ScreenBox,
  cards: ScreenBox,
  rail: ScreenBox | null,
  stageRight: number,
  moving = false
): { deltaX: number; scale: number } | null {
  // A straight line's box is given some depth to measure.
  const pad = 4;
  const hiddenBy = (cover: ScreenBox) =>
    Math.min(shape.right + pad, cover.right) -
      Math.max(shape.left - pad, cover.left) >=
      pad + 12 &&
    Math.min(shape.bottom + pad, cover.bottom) -
      Math.max(shape.top - pad, cover.top) >=
      pad;
  const underCards = hiddenBy(cards);
  // Past the rail is the docked panel beside it, at any height.
  const underRail =
    rail !== null && (hiddenBy(rail) || shape.right > rail.right + pad);
  if (!underCards && !underRail && !moving) return null;
  const freeLeft = cards.right + SKETCH_CLEAR_MARGIN_PX;
  const freeRight = (rail ? rail.left : stageRight) - SKETCH_CLEAR_MARGIN_PX;
  if (freeRight <= freeLeft) return null;
  const width = shape.right - shape.left;
  const fits = width <= freeRight - freeLeft;
  const deltaX = !fits
    ? (freeLeft + freeRight) / 2 - (shape.left + shape.right) / 2
    : underCards
      ? freeLeft - shape.left
      : freeRight - shape.right;
  return { deltaX, scale: fits ? 1 : (freeRight - freeLeft) / width };
}
