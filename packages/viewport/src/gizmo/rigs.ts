import * as THREE from 'three';
import {
  HANDLE_COLOR,
  HANDLE_RENDER_ORDER,
  addHandleParts,
  createHitMesh,
  disposeRigGroups,
  handleMaterial,
  toVector3,
  type DragRig,
  type HandleVec3
} from './DragRig';
import { createDimensionGraphic } from '../annotation/dimensionGraphic';
import { ANALYTIC_GHOST_COLOR } from '../selection/analyticCylinderGhost';
import { createLevelRing } from './levelRing';
import { easeToward, fadeStepMs, hasSettled } from '../motion';
import { SELECTION_SEMANTICS } from '../render/semantics';

const ARROW_HEAD_LENGTH = 0.22;
const ARROW_HALF_LENGTH = 0.5;
const ARROW_HIT_RADIUS = 0.34;
const GHOST_OPACITY = 0.28;
export const HANDLE_WARNING_COLOR = SELECTION_SEMANTICS.handle.invalid;
/** The handle under the pointer, so "grabbable" is visible before pressing. */
const HANDLE_HOT_COLOR = SELECTION_SEMANTICS.handle.hot;
/**
 * The eased presence and hover state every drag rig shares.
 *
 * A rig used to appear at full strength on the frame it armed, and looked
 * identical whether or not the pointer was over it — so nothing said it could
 * be grabbed until it was already being dragged. Both are ramps now, stepped
 * by the render loop.
 *
 * The entrance is opacity only. Scaling a rig in would also scale its hit
 * mesh, so the handle's grab target would be smaller than it looks for the
 * length of the animation — a press landing just outside it would do nothing,
 * or worse, select the face behind it.
 */
function createRigPresence(roots: readonly THREE.Object3D[]) {
  const materials = new Map<THREE.Material, number>();
  for (const root of roots) {
    root.traverse((child) => {
      const material = (child as THREE.Mesh).material;
      if (material && !Array.isArray(material)) {
        if (!materials.has(material)) {
          material.transparent = true;
          materials.set(material, material.opacity);
        }
      }
    });
  }
  let presence = 0;
  let presenceTarget = 1;
  let hot = 0;
  let hotTarget = 0;
  // Each ramp's first step after a new target is capped (see fadeStepMs), so
  // an entrance or a hover change is seen to begin on a slow frame.
  let presenceFirstStep = true;
  let hotFirstStep = false;
  const apply = () => {
    for (const [material, baseOpacity] of materials) {
      material.opacity = baseOpacity * presence;
    }
  };
  apply();
  return {
    /** Advances both ramps. True while either is still moving. */
    step(dtMs: number): boolean {
      const moving =
        !hasSettled(presence, presenceTarget) || !hasSettled(hot, hotTarget);
      if (!moving) {
        return false;
      }
      presence = easeToward(
        presence,
        presenceTarget,
        fadeStepMs(dtMs, presenceFirstStep)
      );
      hot = easeToward(hot, hotTarget, fadeStepMs(dtMs, hotFirstStep));
      presenceFirstStep = false;
      hotFirstStep = false;
      apply();
      return true;
    },
    /** Skips the entrance ramp: the rig is fully shown from its first frame. */
    showNow() {
      if (presenceTarget === 0) return;
      presence = presenceTarget;
      presenceFirstStep = false;
      apply();
    },
    /** Starts the rig leaving; it stops being hot on the way out. */
    beginExit() {
      presenceFirstStep ||= presenceTarget !== 0;
      hotFirstStep ||= hotTarget !== 0;
      presenceTarget = 0;
      hotTarget = 0;
    },
    /** True once an exiting rig has finished leaving and can be disposed. */
    isGone(): boolean {
      return presenceTarget === 0 && hasSettled(presence, 0);
    },
    setHot(next: boolean) {
      const target = next ? 1 : 0;
      hotFirstStep ||= target !== hotTarget;
      hotTarget = target;
    },
    hotness(): number {
      return hot;
    },
    /**
     * Re-reads a material's base opacity and applies it at the current
     * presence at once, so a change made between animation frames shows.
     */
    rebase(material: THREE.Material, opacity: number) {
      materials.set(material, opacity);
      material.opacity = opacity * presence;
    }
  };
}

const PIN_HALO_OPACITY = 0.16;
/**
 * How far short of the handle's centre a dimension line stops, in rig
 * units: the arrow's half-length plus a little air, so the line's own white
 * head never sits under the blue arrow.
 */
const DIMENSION_CLEARANCE = ARROW_HALF_LENGTH + 0.18;
/** Solid arrow proportions, in rig units the viewer rescales per frame. */
const PIN_SHAFT_RADIUS = 0.05;
const PIN_HEAD_RADIUS = 0.17;
/** The ring lying in the face plane around the pick point. */
const PIN_RING_INNER = 0.13;
const PIN_RING_OUTER = 0.17;
const PIN_RING_OPACITY = 0.95;
/**
 * The ring fades in as the view turns to look down the normal: below this
 * much of the normal lying across the screen it is fully shown, and it is
 * gone once twice this much lies across.
 */
const PIN_RING_FADE_START = 0.25;

/** The lit lavender every handle shares; shading does the outlining. */
function pinMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: HANDLE_COLOR,
    emissive: HANDLE_COLOR,
    emissiveIntensity: 0.18,
    roughness: 0.55,
    metalness: 0.05,
    transparent: true,
    opacity: 1,
    depthTest: false
  });
}

/**
 * The pin: a solid double-headed arrow standing on the face normal — a
 * shaft with a cone at each end, lit by the scene so it reads as an object
 * from any angle without an outline — and a ring lying in the face plane
 * that fades in as the view turns to look down the normal, where the arrow
 * is only a cone tip.
 *
 * It draws over the model (no depth test), so its three solids are ordered
 * by distance to the camera every frame (`orderByDepth`): the far cone must
 * not paint over the near end of the shaft.
 */
function solidPinParts(kind: string): {
  arrow: THREE.Mesh[];
  /** The shaft and the two cones, for per-frame depth ordering. */
  solids: THREE.Mesh[];
  halo: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  ringMaterial: THREE.MeshBasicMaterial;
  hit: THREE.Mesh;
} {
  const material = pinMaterial();
  const shaftLength = 2 * (ARROW_HALF_LENGTH - ARROW_HEAD_LENGTH);
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(
      PIN_SHAFT_RADIUS,
      PIN_SHAFT_RADIUS,
      shaftLength,
      24
    ),
    material
  );
  const headOut = new THREE.Mesh(
    new THREE.ConeGeometry(PIN_HEAD_RADIUS, ARROW_HEAD_LENGTH, 32),
    material
  );
  headOut.position.y = ARROW_HALF_LENGTH - ARROW_HEAD_LENGTH / 2;
  const headIn = new THREE.Mesh(
    new THREE.ConeGeometry(PIN_HEAD_RADIUS, ARROW_HEAD_LENGTH, 32),
    material
  );
  headIn.rotation.z = Math.PI;
  headIn.position.y = -(ARROW_HALF_LENGTH - ARROW_HEAD_LENGTH / 2);
  // Local +Y is the normal, so the face plane is local XZ. The ring has its
  // own material because it fades with the view angle while the arrow does
  // not; it starts hidden and the rig's `orient` brings it up.
  const ringMaterial = handleMaterial(PIN_RING_OPACITY);
  ringMaterial.side = THREE.DoubleSide;
  ringMaterial.opacity = 0;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(PIN_RING_INNER, PIN_RING_OUTER, 40),
    ringMaterial
  );
  ring.rotation.x = -Math.PI / 2;
  // The hover halo keeps the resting colour: the arrow itself darkens under
  // the pointer, and a dark halo would read as a shadow, not a glow.
  const halo = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 32),
    new THREE.MeshBasicMaterial({
      color: HANDLE_COLOR,
      transparent: true,
      opacity: 0,
      depthTest: false,
      side: THREE.DoubleSide
    })
  );
  const hit = createHitMesh(
    new THREE.CylinderGeometry(
      ARROW_HIT_RADIUS,
      ARROW_HIT_RADIUS,
      2 * ARROW_HALF_LENGTH + 0.3,
      8
    ),
    kind
  );
  return {
    arrow: [shaft, headOut, headIn, ring],
    solids: [shaft, headOut, headIn],
    halo,
    ringMaterial,
    hit
  };
}

/**
 * Draws the farthest solid first. Without a depth test the draw order is
 * the only thing keeping a cone behind the shaft from painting over it.
 */
function orderByDepth(solids: THREE.Mesh[], camera: THREE.Camera): void {
  const position = new THREE.Vector3();
  const byDistance = solids
    .map((mesh) => ({
      mesh,
      distance: mesh.getWorldPosition(position).distanceTo(camera.position)
    }))
    .sort((a, b) => b.distance - a.distance);
  byDistance.forEach(({ mesh }, index) => {
    mesh.renderOrder = HANDLE_RENDER_ORDER + index;
  });
}

/**
 * Keeps local +Y on `direction` and rolls the pin about it so its flat face
 * turns toward the camera. The arrow therefore stays on the face normal from
 * every viewpoint; only its roll follows the view. Looking straight down the
 * normal there is no roll to prefer, and any one will do: the arrow is a
 * point then and the ring carries the affordance.
 *
 * Returns how much of the normal lies across the screen, 0 when the view
 * looks straight down it and 1 when it lies flat in the screen plane.
 */
function orientPin(
  group: THREE.Group,
  direction: THREE.Vector3,
  camera: THREE.Camera
): number {
  const toCamera = new THREE.Vector3();
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    camera.getWorldDirection(toCamera).negate();
  } else {
    toCamera.copy(camera.position).sub(group.position).normalize();
  }
  const up = direction.clone().normalize();
  const facing = toCamera.clone().addScaledVector(up, -up.dot(toCamera));
  const across = facing.length();
  if (across < 1e-3) {
    const seed =
      Math.abs(up.z) < 0.9
        ? new THREE.Vector3(0, 0, 1)
        : new THREE.Vector3(1, 0, 0);
    facing.crossVectors(up, seed);
  }
  facing.normalize();
  const right = new THREE.Vector3().crossVectors(up, facing).normalize();
  group.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(right, up, facing)
  );
  return across;
}

/** 1 looking down the normal, 0 once it lies well across the screen. */
function ringPresenceFor(across: number): number {
  return THREE.MathUtils.clamp(
    (2 * PIN_RING_FADE_START - across) / PIN_RING_FADE_START,
    0,
    1
  );
}

/** Pure: where the offset arrow sits and points for a face pick. */
export function offsetHandlePlacement(
  point: HandleVec3,
  normal: HandleVec3
): { origin: HandleVec3; direction: HandleVec3 } {
  const magnitude = Math.hypot(normal.x, normal.y, normal.z) || 1;
  return {
    origin: { x: point.x, y: point.y, z: point.z },
    direction: {
      x: normal.x / magnitude,
      y: normal.y / magnitude,
      z: normal.z / magnitude
    }
  };
}

export interface OffsetFaceRigParams {
  origin: HandleVec3;
  direction: HandleVec3;
  /** World-space triangles of the face, kept as the original-position reference. */
  ghostGeometry: THREE.BufferGeometry | null;
  /**
   * A profile to sweep along the drag direction instead of a flat ghost. The
   * rig extrudes it by the current value every frame, so the volume the
   * gesture adds or removes tracks the hand while the exact kernel catches up.
   */
  sweep?: SweepGhostParams;
}

export interface SweepGhostParams {
  /** World-space cap triangulation lying on the profile's plane. */
  cap: { positions: ArrayLike<number>; indices: ArrayLike<number> };
  /**
   * World-space boundary loops — outer first, then holes — each an ordered
   * closed polyline without a repeated end point. They become the walls.
   */
  loops: HandleVec3[][];
}

/**
 * Pure: vertex layout for a swept profile. Base copies first, then every
 * vertex again for the moving end, so an update only rewrites the top half.
 */
export function sweepGhostLayout(params: SweepGhostParams): {
  base: Float32Array;
  indices: number[];
  /** For each moving vertex, its index and the index of the base vertex it follows. */
  moving: Array<{ top: number; base: number }>;
} {
  const capCount = Math.floor(params.cap.positions.length / 3);
  const ringTotal = params.loops.reduce((sum, loop) => sum + loop.length, 0);
  const vertexCount = capCount * 2 + ringTotal * 2;
  const base = new Float32Array(vertexCount * 3);
  const indices: number[] = [];
  const moving: Array<{ top: number; base: number }> = [];

  for (let i = 0; i < capCount * 3; i += 1) {
    base[i] = params.cap.positions[i] ?? 0;
    base[capCount * 3 + i] = params.cap.positions[i] ?? 0;
  }
  for (let i = 0; i < capCount; i += 1) {
    moving.push({ top: capCount + i, base: i });
  }
  for (let i = 0; i < params.cap.indices.length; i += 1) {
    indices.push(params.cap.indices[i] ?? 0);
  }
  for (let i = 0; i < params.cap.indices.length; i += 1) {
    indices.push((params.cap.indices[i] ?? 0) + capCount);
  }

  let cursor = capCount * 2;
  for (const loop of params.loops) {
    const count = loop.length;
    if (count < 2) {
      continue;
    }
    for (let k = 0; k < count; k += 1) {
      const point = loop[k]!;
      const baseIndex = cursor + k;
      const topIndex = cursor + count + k;
      base[baseIndex * 3] = point.x;
      base[baseIndex * 3 + 1] = point.y;
      base[baseIndex * 3 + 2] = point.z;
      base[topIndex * 3] = point.x;
      base[topIndex * 3 + 1] = point.y;
      base[topIndex * 3 + 2] = point.z;
      moving.push({ top: topIndex, base: baseIndex });
    }
    for (let k = 0; k < count; k += 1) {
      const a = cursor + k;
      const b = cursor + ((k + 1) % count);
      const c = cursor + count + k;
      const d = cursor + count + ((k + 1) % count);
      indices.push(a, b, d, a, d, c);
    }
    cursor += count * 2;
  }
  return { base, indices, moving };
}

function createSweepGhost(
  params: SweepGhostParams,
  direction: THREE.Vector3
): {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  update(value: number): void;
} {
  const layout = sweepGhostLayout(params);
  const positions = new Float32Array(layout.base);
  const attribute = new THREE.BufferAttribute(positions, 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', attribute);
  geometry.setIndex(layout.indices);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      color: ANALYTIC_GHOST_COLOR,
      transparent: true,
      opacity: GHOST_OPACITY,
      depthTest: false,
      side: THREE.DoubleSide
    })
  );
  // The bounding sphere would need recomputing every frame; the ghost is
  // small and short-lived, so skip culling instead.
  mesh.frustumCulled = false;
  mesh.renderOrder = 28;
  mesh.visible = false;
  return {
    mesh,
    update(value: number) {
      for (const { top, base } of layout.moving) {
        positions[top * 3] = layout.base[base * 3]! + direction.x * value;
        positions[top * 3 + 1] =
          layout.base[base * 3 + 1]! + direction.y * value;
        positions[top * 3 + 2] =
          layout.base[base * 3 + 2]! + direction.z * value;
      }
      attribute.needsUpdate = true;
    }
  };
}

/**
 * The face-offset handle: a pin on the face normal that rides the face to its
 * new level, both ways, with a dashed white dimension on the same axis back
 * to the old level that the value label rides, a dashed ring at the old level
 * (coral when cutting). The body preview shows the geometry change itself.
 */
export function buildOffsetFaceHandle(params: OffsetFaceRigParams): DragRig {
  const kind = 'offset-face';
  const origin = toVector3(params.origin);
  const direction = toVector3(params.direction).normalize();

  const group = new THREE.Group();
  group.name = `${kind}-handle`;
  group.position.copy(origin);
  group.quaternion.copy(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction
    )
  );

  const pin = solidPinParts(kind);
  const arrowParts = [...pin.arrow, pin.hit];
  addHandleParts(group, arrowParts);
  addHandleParts(group, [pin.halo]);
  pin.halo.renderOrder = HANDLE_RENDER_ORDER - 1;

  const worldGroup = new THREE.Group();
  worldGroup.name = `${kind}-handle-world`;

  // The change itself, measured: a dashed white dimension on the pin's axis
  // from the old level to the pin, heads at both ends.
  const changeArrow = createDimensionGraphic({
    color: SELECTION_SEMANTICS.change.arrow,
    linewidth: 1.8,
    opacity: 0.95,
    renderOrder: 29,
    dashed: true,
    keepProgram: true
  });
  changeArrow.object.name = 'offset-change-arrow';
  changeArrow.object.visible = false;
  worldGroup.add(changeArrow.object);
  const oldLevel = createLevelRing();
  oldLevel.object.position.copy(origin);
  oldLevel.object.quaternion.copy(group.quaternion);
  worldGroup.add(oldLevel.object);
  const sweep = params.sweep ? createSweepGhost(params.sweep, direction) : null;
  if (sweep) {
    worldGroup.add(sweep.mesh);
  }

  let ghost: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null =
    null;
  if (params.ghostGeometry) {
    ghost = new THREE.Mesh(
      params.ghostGeometry,
      new THREE.MeshBasicMaterial({
        color: ANALYTIC_GHOST_COLOR,
        transparent: true,
        opacity: GHOST_OPACITY,
        depthTest: false,
        side: THREE.DoubleSide
      })
    );
    ghost.renderOrder = 28;
    ghost.visible = false;
    worldGroup.add(ghost);
  }

  let current = 0;
  let warned = false;
  let bodyShowsChange = false;
  let line: { start: THREE.Vector3; end: THREE.Vector3 } | null = null;
  const presence = createRigPresence([group, worldGroup]);

  /**
   * Warning wins over hover: a value the kernel will refuse must not be
   * softened into looking merely interactive.
   */
  const paintArrows = () => {
    const color = warned
      ? new THREE.Color(HANDLE_WARNING_COLOR)
      : new THREE.Color(HANDLE_COLOR).lerp(
          new THREE.Color(HANDLE_HOT_COLOR),
          presence.hotness()
        );
    for (const part of arrowParts) {
      if (part.material instanceof THREE.MeshStandardMaterial) {
        part.material.color.copy(color);
        part.material.emissive.copy(color);
      } else if (
        part.material instanceof THREE.MeshBasicMaterial &&
        part.material.visible
      ) {
        part.material.color.copy(color);
      }
    }
    return color;
  };

  const rig: DragRig = {
    kind,
    group,
    worldGroup,
    origin,
    direction,
    step(dtMs: number) {
      if (!presence.step(dtMs)) {
        return false;
      }
      // The halo is hover feedback only: it grows with hotness and the
      // presence ramp then scales it with everything else.
      presence.rebase(pin.halo.material, PIN_HALO_OPACITY * presence.hotness());
      paintArrows();
      return true;
    },
    setHot(hot: boolean) {
      presence.setHot(hot);
    },
    orient(camera: THREE.Camera) {
      const across = orientPin(group, direction, camera);
      presence.rebase(
        pin.ringMaterial,
        PIN_RING_OPACITY * ringPresenceFor(across)
      );
      orderByDepth(pin.solids, camera);
      changeArrow.orient(camera);
    },
    appear() {
      presence.showNow();
      paintArrows();
    },
    beginExit() {
      presence.beginExit();
    },
    isGone() {
      return presence.isGone();
    },
    setValue(value: number) {
      current = value;
      const tip = origin.clone().addScaledVector(direction, value);
      const engaged = Math.abs(value) > 1e-9;
      const cutting = value < -1e-9;
      // The pin rides the face it drags, to the new level either way.
      group.position.copy(tip);
      const scale = (group.userData.gizmoScale as number | undefined) ?? 1;
      // The dimension runs from the old level towards the pin and stops
      // short of it, its head pointing at the handle rather than under it.
      const sense = cutting ? -1 : 1;
      const arrowEnd = tip
        .clone()
        .addScaledVector(direction, -sense * DIMENSION_CLEARANCE * scale);
      const room = arrowEnd.clone().sub(origin).dot(direction) * sense > 0;
      changeArrow.object.visible = engaged && room;
      line = engaged && room ? { start: origin.clone(), end: arrowEnd } : null;
      if (line) {
        changeArrow.update(line.start, line.end, scale);
      }
      oldLevel.object.visible = engaged;
      oldLevel.object.scale.setScalar(scale);
      oldLevel.setColor(
        cutting
          ? SELECTION_SEMANTICS.change.cut
          : SELECTION_SEMANTICS.change.oldLevel
      );
      if (ghost) {
        ghost.visible = engaged && !bodyShowsChange;
      }
      if (sweep) {
        sweep.mesh.visible = engaged && !bodyShowsChange;
        if (engaged) {
          sweep.update(value);
        }
      }
    },
    setChangeShownByBody(shown) {
      if (bodyShowsChange === shown) return;
      bodyShowsChange = shown;
      rig.setValue(current);
    },
    value() {
      return current;
    },
    setWarning(warning) {
      warned = warning;
      paintArrows();
      changeArrow.setColor(
        warning ? HANDLE_WARNING_COLOR : SELECTION_SEMANTICS.change.arrow
      );
      group.userData.previewWarning = warning;
    },
    chipAnchor() {
      // The pin's own centre: a label too long for its line hangs beside
      // the pin, and the viewport offsets it in screen pixels, so a
      // foreshortened direction can never fold it back onto the arrow head.
      return origin.clone().addScaledVector(direction, current);
    },
    chipLine() {
      return line ? { start: line.start.clone(), end: line.end.clone() } : null;
    },
    dispose() {
      changeArrow.dispose();
      disposeRigGroups(group, worldGroup);
    }
  };
  rig.setValue(0);
  return rig;
}

export interface CylinderRadiusRigParams {
  /** Pick point on the original cylindrical wall. */
  origin: HandleVec3;
  /** Outward radial unit direction at the pick point. */
  direction: HandleVec3;
  /** Absolute radius represented when the gesture begins. */
  originalRadius: number;
}

/**
 * A dedicated radial-radius handle.
 *
 * Unlike the planar offset rig, this carries no translated face ghost. The
 * exact preview owns the cylinder geometry; this affordance only moves the
 * handle by `newRadius - originalRadius` along the picked radial direction.
 */
export function buildCylinderRadiusHandle(
  params: CylinderRadiusRigParams
): DragRig {
  const kind = 'cylinder-radius';
  const origin = toVector3(params.origin);
  const direction = toVector3(params.direction).normalize();
  const originalRadius = params.originalRadius;

  const group = new THREE.Group();
  group.name = `${kind}-handle`;
  group.position.copy(origin);
  group.quaternion.copy(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction
    )
  );

  // The same flat pin as the offset rig, pointing along the radial direction
  // and turned to face the camera each frame.
  const pin = solidPinParts(kind);
  const cylinderArrowParts = [...pin.arrow, pin.hit];
  addHandleParts(group, cylinderArrowParts);
  addHandleParts(group, [pin.halo]);
  pin.halo.renderOrder = HANDLE_RENDER_ORDER - 1;

  // The measurement graphic is the dimension the chip names: a dashed line
  // with a small arrowhead at each end, rim to rim through the axis for a
  // diameter (the default) and axis to rim for a radius. It is visible for
  // the whole gesture — the line is what says what this drag edits, not just
  // where the delta went. A radius leader labelled "Diameter" read as a bug.
  //
  // Shared with the measurement tape rather than written twice. Witness lines
  // are off here: a radius is measured from an axis that has no edge to stand
  // a tick off, and drawing one would invent geometry.
  const worldGroup = new THREE.Group();
  worldGroup.name = `${kind}-handle-world`;
  const axisCenter = origin.clone().addScaledVector(direction, -originalRadius);
  const dimension = createDimensionGraphic();
  worldGroup.add(dimension.object);

  let currentRadius = originalRadius;
  let spanMode: 'diameter' | 'radius' = 'diameter';
  const presence = createRigPresence([group, worldGroup]);
  const paintParts = () => {
    const color = new THREE.Color(HANDLE_COLOR).lerp(
      new THREE.Color(HANDLE_HOT_COLOR),
      presence.hotness()
    );
    for (const part of cylinderArrowParts) {
      if (part.material instanceof THREE.MeshStandardMaterial) {
        part.material.color.copy(color);
        part.material.emissive.copy(color);
      } else if (
        part.material instanceof THREE.MeshBasicMaterial &&
        part.material.visible
      ) {
        part.material.color.copy(color);
      }
    }
  };

  const updateGraphic = () => {
    const radialDelta = currentRadius - originalRadius;
    const tip = origin.clone().addScaledVector(direction, radialDelta);
    group.position.copy(tip);
    // Match the screen-space sizing of the handle, whose scale the viewer
    // stamps on the group each frame.
    const scale = (group.userData.gizmoScale as number | undefined) ?? 1;
    // Stops short of the handle so the line's head stays clear of the arrow.
    const lineEnd = tip
      .clone()
      .addScaledVector(direction, -DIMENSION_CLEARANCE * scale);
    const lineStart =
      spanMode === 'diameter'
        ? axisCenter.clone().addScaledVector(direction, -currentRadius)
        : axisCenter;
    const room = lineEnd.clone().sub(lineStart).dot(direction) > 0;
    dimension.object.visible = room;
    if (room) {
      dimension.update(lineStart, lineEnd, scale);
    }
  };
  updateGraphic();

  return {
    kind,
    group,
    worldGroup,
    origin,
    direction,
    step(dtMs: number) {
      if (!presence.step(dtMs)) {
        return false;
      }
      presence.rebase(pin.halo.material, PIN_HALO_OPACITY * presence.hotness());
      paintParts();
      return true;
    },
    setHot(hot: boolean) {
      presence.setHot(hot);
    },
    orient(camera: THREE.Camera) {
      const across = orientPin(group, direction, camera);
      presence.rebase(
        pin.ringMaterial,
        PIN_RING_OPACITY * ringPresenceFor(across)
      );
      orderByDepth(pin.solids, camera);
      dimension.orient(camera);
    },
    appear() {
      presence.showNow();
      paintParts();
    },
    beginExit() {
      presence.beginExit();
    },
    isGone() {
      return presence.isGone();
    },
    setValue(radius: number) {
      currentRadius = radius;
      updateGraphic();
    },
    value() {
      return currentRadius;
    },
    setSpanMode(mode) {
      if (mode === spanMode) return;
      spanMode = mode;
      updateGraphic();
    },
    chipAnchor() {
      // The label hangs beside the handle, not on the line: inside a bore
      // the line crosses shading and the hole's own edges, and a label that
      // switched between riding it and hanging beside the pin as the hole
      // grew on screen was the jumpiest part of the gesture.
      return group.position.clone();
    },
    dispose() {
      dimension.dispose();
      disposeRigGroups(group, worldGroup);
    }
  };
}

/**
 * The fillet/chamfer glyph, in rig units the viewer rescales per frame (one
 * unit is about 57 px): a grip dot where the hand takes hold, and a short
 * open arrow out of it the way that grows the blend, about 22 px in all.
 * Local +Y is the drag axis, as on every pin; the dot sits on the origin.
 */
const GRIP_RADIUS = 0.08;
/** The arrow's stroke, half its width, and where its open head is. */
const ARROW_STROKE = 0.023;
const ARROW_START = 0.05;
const ARROW_TIP = 0.3;
const ARROW_ARM_BACK = 0.105;
const ARROW_ARM_SPREAD = 0.088;
/** The white keyline round every part, so it reads on any shading. */
const GLYPH_KEYLINE = 0.026;
/** The middle of the glyph, where the glow and the grab target centre. */
const GLYPH_MIDDLE = 0.12;
/** The hover glow behind the glyph. */
const GLYPH_HALO_RADIUS = 0.3;
/** How far short of the grip's centre its dimension stops. */
const GLYPH_CLEARANCE = GRIP_RADIUS + 0.08;
/** A thumb-sized grab target round a glyph drawn for a cursor. */
const GLYPH_HIT_RADIUS = 0.45;

/** A stroke from `from` to `to` with round ends, `half` its half width. */
function roundStroke(
  from: THREE.Vector2,
  to: THREE.Vector2,
  half: number
): THREE.ShapeGeometry {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const shape = new THREE.Shape();
  shape.absarc(to.x, to.y, half, angle - Math.PI / 2, angle + Math.PI / 2);
  shape.absarc(
    from.x,
    from.y,
    half,
    angle + Math.PI / 2,
    angle + (3 * Math.PI) / 2
  );
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 8);
}

/** The glyph's parts at `grow` past their drawn size: the keyline's. */
function glyphGeometries(grow: number): {
  grip: THREE.BufferGeometry;
  strokes: THREE.BufferGeometry[];
} {
  const half = ARROW_STROKE + grow;
  const tip = new THREE.Vector2(0, ARROW_TIP);
  return {
    grip: new THREE.CircleGeometry(GRIP_RADIUS + grow, 24),
    strokes: [
      roundStroke(new THREE.Vector2(0, ARROW_START), tip, half),
      roundStroke(
        new THREE.Vector2(-ARROW_ARM_SPREAD, ARROW_TIP - ARROW_ARM_BACK),
        tip,
        half
      ),
      roundStroke(
        new THREE.Vector2(ARROW_ARM_SPREAD, ARROW_TIP - ARROW_ARM_BACK),
        tip,
        half
      )
    ]
  };
}

/**
 * Turns the glyph flat to the camera with its arrow along `direction` as
 * the screen shows it. Unlike a pin it never stands on end: a drag axis
 * pointing at the camera still shows the whole glyph, lying along the way
 * the axis leans on screen, which is the way the drag reads.
 */
function orientGlyph(
  group: THREE.Group,
  direction: THREE.Vector3,
  camera: THREE.Camera
): void {
  const toCamera = new THREE.Vector3();
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    camera.getWorldDirection(toCamera).negate();
  } else {
    toCamera.copy(camera.position).sub(group.position).normalize();
  }
  const up = direction
    .clone()
    .addScaledVector(toCamera, -direction.dot(toCamera));
  if (up.length() < 1e-6) {
    // Straight at the camera: no lean to follow, so screen-up will do.
    up.copy(camera.up).addScaledVector(toCamera, -camera.up.dot(toCamera));
    if (up.length() < 1e-6) up.set(1, 0, 0);
  }
  up.normalize();
  const right = new THREE.Vector3().crossVectors(up, toCamera).normalize();
  group.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(right, up, toCamera)
  );
}

export interface EdgeRadiusRigParams {
  origin: HandleVec3;
  /** The way the hand pulls to grow the value; the arrow points along it. */
  direction: HandleVec3;
  /** The arrow's travel along `direction` per unit of value; default 1. */
  reach?: number;
  /**
   * The value the arrow stands on `origin` at: an existing fillet's radius,
   * picked on its face. Default 0, a sharp edge.
   */
  baseValue?: number;
}

/**
 * The fillet/chamfer arrow: a small flat glyph lying in the screen along the
 * drag, a grip dot with an arrow out of it the way that grows the blend, standing on the edge along the faces' bisector, or off a picked
 * fillet's corner. It is pulled away from the material to grow the blend and
 * follows the hand there, and a dashed dimension runs back from it to where
 * the edge was, so the line the value labels is the pull that set it.
 *
 * It is drawn for the hand rather than as a solid in the scene: the pin the
 * face and cylinder rigs stand on a normal turned end-on as the view turned,
 * and was a large lit object sitting over the very corner being rounded.
 */
export function buildEdgeRadiusHandle(params: EdgeRadiusRigParams): DragRig {
  const kind = 'edge-radius';
  const origin = toVector3(params.origin);
  const direction = toVector3(params.direction).normalize();
  const reach = params.reach ?? 1;
  const baseValue = params.baseValue ?? 0;

  const group = new THREE.Group();
  group.name = `${kind}-handle`;
  group.position.copy(origin);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const worldGroup = new THREE.Group();
  worldGroup.name = `${kind}-handle-world`;
  // The same dashed dimension the cylinder radius and the measuring tape
  // draw, without witness ticks: the blend has no edge to stand one off.
  const leader = createDimensionGraphic();
  leader.object.name = 'edge-radius-leader';
  worldGroup.add(leader.object);

  // One material for every blue part and one for every white one: opaque
  // at rest, so where strokes overlap at the tip they read as one shape.
  const blue = handleMaterial(1);
  const white = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1,
    depthTest: false
  });
  const drawn = glyphGeometries(0);
  const keyed = glyphGeometries(GLYPH_KEYLINE);
  const grip = new THREE.Mesh(drawn.grip, blue);
  grip.name = 'edge-radius-grip';
  const strokes = drawn.strokes.map((geometry) => {
    const stroke = new THREE.Mesh(geometry, blue);
    stroke.name = 'edge-radius-arrow';
    return stroke;
  });
  const keyline = [keyed.grip, ...keyed.strokes].map((geometry) => {
    const part = new THREE.Mesh(geometry, white);
    part.name = 'edge-radius-keyline';
    return part;
  });
  // The hover glow keeps the resting colour: the glyph itself darkens under
  // the pointer, and a dark glow would read as a shadow.
  const halo = new THREE.Mesh(
    new THREE.CircleGeometry(GLYPH_HALO_RADIUS, 32),
    new THREE.MeshBasicMaterial({
      color: HANDLE_COLOR,
      transparent: true,
      opacity: 0,
      depthTest: false
    })
  );
  halo.position.y = GLYPH_MIDDLE;
  const hit = createHitMesh(
    new THREE.CircleGeometry(GLYPH_HIT_RADIUS, 16),
    kind
  );
  hit.position.y = GLYPH_MIDDLE;
  // Painted once each: every blue part shares the one material.
  const arrowParts = [grip, hit];
  addHandleParts(group, [halo, ...keyline, grip, ...strokes, hit]);
  halo.renderOrder = HANDLE_RENDER_ORDER - 2;
  for (const part of keyline) part.renderOrder = HANDLE_RENDER_ORDER - 1;

  const presence = createRigPresence([group, worldGroup]);
  let warned = false;
  // Warning wins over hover, as on the offset rig: a radius the kernel refuses
  // must not read as merely interactive while the hand is still on it.
  const paintParts = () => {
    const color = warned
      ? new THREE.Color(HANDLE_WARNING_COLOR)
      : new THREE.Color(HANDLE_COLOR).lerp(
          new THREE.Color(HANDLE_HOT_COLOR),
          presence.hotness()
        );
    for (const part of arrowParts) {
      if (part.material instanceof THREE.MeshStandardMaterial) {
        part.material.color.copy(color);
        part.material.emissive.copy(color);
      } else if (
        part.material instanceof THREE.MeshBasicMaterial &&
        part.material.visible
      ) {
        part.material.color.copy(color);
      }
    }
  };

  let current = baseValue;
  const place = () => {
    const change = current - baseValue;
    group.position.copy(origin).addScaledVector(direction, change * reach);
    // Match the screen-space sizing of the handle, whose scale the viewer
    // stamps on the group each frame.
    const scale = (group.userData.gizmoScale as number | undefined) ?? 1;
    const span = group.position.clone().sub(origin);
    const length = span.length();
    // Stops short of the grip so the line's head stays clear of it, and
    // only shows once there is a line to draw: at a sharp edge the glyph
    // stands on the edge itself.
    const clearance = GLYPH_CLEARANCE * scale;
    const room = length > clearance * 1.5;
    leader.object.visible = room;
    if (room) {
      const end = group.position
        .clone()
        .addScaledVector(span, -clearance / length);
      leader.update(origin, end, scale);
    }
  };
  place();

  return {
    kind,
    group,
    worldGroup,
    origin,
    direction,
    step(dtMs: number) {
      if (!presence.step(dtMs)) {
        return false;
      }
      presence.rebase(halo.material, PIN_HALO_OPACITY * presence.hotness());
      paintParts();
      return true;
    },
    setHot(hot: boolean) {
      presence.setHot(hot);
    },
    orient(camera: THREE.Camera) {
      orientGlyph(group, direction, camera);
      place();
      leader.orient(camera);
    },
    appear() {
      presence.showNow();
      paintParts();
    },
    beginExit() {
      presence.beginExit();
    },
    isGone() {
      return presence.isGone();
    },
    setValue(value: number) {
      current = value;
      place();
    },
    value() {
      return current;
    },
    setWarning(warning) {
      warned = warning;
      paintParts();
      group.userData.previewWarning = warning;
    },
    chipAnchor() {
      return group.position.clone();
    },
    chipLine() {
      // From where the edge was, along the leader, to just past the arrow's
      // head: the viewer lays the value on from there, tilted to read along
      // it, so it never covers the glyph it labels.
      const scale = (group.userData.gizmoScale as number | undefined) ?? 1;
      return {
        start: origin.clone(),
        end: group.position
          .clone()
          .addScaledVector(direction, (ARROW_TIP + 0.2) * scale)
      };
    },
    dispose() {
      leader.dispose();
      disposeRigGroups(group, worldGroup);
    }
  };
}
