import * as THREE from 'three';
import type { Line2 } from 'three/examples/jsm/lines/Line2.js';
import {
  CURRENT_CANONICAL_BASIS_REVISION,
  canonicalPlaneBasis
} from '@openzcad/geometry';
import {
  createFatLine,
  DARK_STAGE_PALETTE,
  VIEWPORT_RENDER_ORDER,
  type FatLineResolution
} from '@openzcad/viewport';
import type { PlaneId } from '@openzcad/shared';
import { DATUM_HIDDEN_DASHED, DATUM_HIDDEN_WIDTH_PX } from './datumStyle';

/**
 * Scene-side rig for picking a sketch plane in the viewport: one panel per
 * principal plane, each covering only that plane's positive quadrant, so the
 * three meet along the positive axes like the inside corner of a box instead
 * of crossing. Each panel has chamfered, slightly filleted corners and its
 * name at the outer corner, turned to the camera. Armed while the Sketch tool
 * (or an in-place command) is waiting for a plane.
 *
 * A part built at the origin fills those same quadrants, so the panels draw
 * through it: the fill and label ignore depth, and the border's hidden part
 * is the datum rig's thin dashed line. Picking goes through the part too —
 * see `ghostPlaneTakesPick`.
 */

/**
 * Panel geometry in CSS pixels; the group's scale (world units per pixel)
 * turns it into world units, so the panels hold their size on screen.
 */
const EXTENT_PX = 150;
/** Keeps the fills off the axis lines so the axes stay crisp. */
const GAP_PX = 6;
/** 45° chamfer leg at each corner. */
const CHAMFER_PX = 16;
/** Trim of the small fillet on each chamfer vertex; under half a chamfer edge. */
const FILLET_PX = 5;
const FILLET_SEGMENTS = 8;
/**
 * The name is one of the stage's labels: the value chips' face, ink and
 * surface (`--hud-*`, which never re-theme), smaller than a chip because it
 * is not a control. Its border carries the plane's colour.
 */
const LABEL = {
  font: '500 12px "Geist Sans", system-ui, sans-serif',
  height: 20,
  padding: 6,
  /** Between the name and its axes. */
  gap: 4,
  radius: 6,
  background: 'rgba(16, 19, 22, 0.88)',
  ink: '#eaf1ff',
  axesInk: 'rgba(219, 227, 245, 0.72)'
} as const;
/** The label's canvas: its quad in CSS pixels, and canvas pixels to each. */
const LABEL_QUAD = { width: 128, height: 32, resolution: 4 } as const;
/**
 * Inset of the label from the two outer edges, chosen so its gap to the
 * chamfer equals its gap to the edges: (2m − c)/√2 = m.
 */
const LABEL_INSET_PX = CHAMFER_PX / (2 - Math.SQRT2);
/** Floor on the world size of one pixel, so a far-zoomed rig stays a target. */
const MIN_WORLD_PER_PIXEL = 1.5 / 220;

/** Screen size of a committed datum plane's unit quad (datumPlaneRig). */
const DATUM_SCREEN_EXTENT_PX = 170;

const BORDER_WIDTH_PX = 2;
const HOVER_BORDER_WIDTH_PX = 3;

interface PanelLook {
  fill: number;
  border: number;
  label: number;
}
/** Idle, hovered, and the other two while one is hovered. */
const IDLE: PanelLook = { fill: 0.09, border: 0.85, label: 0.95 };
const HOVER: PanelLook = { fill: 0.3, border: 1, label: 1 };
const DIMMED: PanelLook = { fill: 0.04, border: 0.3, label: 0.3 };
/** Hidden border opacity relative to the visible one. */
const HIDDEN_BORDER_SCALE = 0.45;

/** What each panel says: the plane chooser's own name for it, and its axes. */
const PLANE_LABEL: Record<PlaneId, string> = {
  XY: 'Top',
  XZ: 'Front',
  YZ: 'Right'
};

/** Axis colors, matching the viewport's origin axes. */
const PLANE_COLOR: Record<PlaneId, number> = {
  XY: 0x4da3ff,
  XZ: 0x4ade80,
  YZ: 0xf87171
};

/**
 * The world axes spanning each panel's positive quadrant, as the label reads
 * them: `right` then `up`, seen from the side `right × up` points to (Top
 * from +Z, Front from −Y, Right from +X).
 */
const PLANE_AXES: Record<PlaneId, { right: THREE.Vector3; up: THREE.Vector3 }> =
  {
    XY: { right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
    XZ: { right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 0, 1) },
    YZ: { right: new THREE.Vector3(0, 1, 0), up: new THREE.Vector3(0, 0, 1) }
  };

export const PLANE_PICKER_ORDER: readonly PlaneId[] = ['XY', 'XZ', 'YZ'];

export interface PlanePickerRigOptions {
  resolution?: FatLineResolution;
  /**
   * The stage colour behind the panels (`--color-viewport-bg`). Borders are
   * dimmed toward it rather than made translucent; see `paint`.
   */
  backdrop?: THREE.ColorRepresentation;
}

export interface PlanePickerRig {
  group: THREE.Group;
  /** Panels to raycast; the hit object carries `userData.pickPlane`. */
  targets(): THREE.Object3D[];
  /**
   * Highlights one plane and dims the others, or clears it with null.
   * Returns whether that changed anything, so a hover frame can skip a draw.
   */
  setHover(plane: PlaneId | null): boolean;
  /** Re-dims the borders against a new stage colour, for a theme change. */
  setBackdrop(color: THREE.ColorRepresentation): void;
  /**
   * Keeps the panels a stable size on screen. `worldPerPixel` is measured at
   * the origin, so the rig reads the same at any zoom — the same trick the
   * gizmos use.
   */
  setScale(worldPerPixel: number): void;
  /**
   * Slides each panel along its own normal, so the ghost sits where the
   * sketch it starts will actually land rather than always at the origin.
   */
  setOffset(offset: number): void;
  /**
   * Draws the panels at `size` of their own, for a stage shorter than they
   * are. Their names give way half as much, to stay readable.
   */
  setSize(size: number): void;
  /** The panels' outer corners in the world, drawn at `size` of their own. */
  corners(size?: number): THREE.Vector3[];
  /**
   * World points on a panel that a ray from `camera` picks over any other
   * panel (see preferredGhostHit), from the outer corner inward. For tests that click a ghost
   * plane.
   */
  exposedPoints(plane: PlaneId, camera: THREE.Camera): THREE.Vector3[];
  dispose(): void;
}

/**
 * Whether a ghost-plane hit takes the click (or hover) from the model pick
 * under the same pointer. The panels sit where a part at the origin usually
 * is, so they win through faces (or whole-body hits) in front of them.
 * They do not win over edges, vertices, axes or sketch regions, which are
 * thin targets a click means precisely, nor over a face lying in the
 * ghost's own plane: that face is the same plane with real lineage, so it is
 * the better pick.
 */
export function ghostPlaneTakesPick(
  ghostDistance: number,
  model: { kind: string; distance: number } | null | undefined
): boolean {
  if (!model) return true;
  // A whole-body hit is a surface hit too (what a body-level filter returns).
  if (model.kind !== 'face' && model.kind !== 'body') {
    return ghostDistance < model.distance;
  }
  // Coplanar: both rays end on the same point. Relative tolerance, since the
  // distance is in world units and the pick depth buffer is not exact.
  const tolerance = Math.max(1e-6, 1e-4 * ghostDistance);
  return Math.abs(model.distance - ghostDistance) > tolerance;
}

/**
 * Which of the ghost panels under one ray the pointer means. From the usual
 * viewing octant the panels overlap on screen — the upright XZ panel stands
 * in front of much of XY — so the nearest hit would make the farther panel
 * hard to reach. Instead each hit is scored by how far inside its own panel
 * it lands (distance to the nearest panel edge, in panel pixels) and the
 * deepest wins; ties go to the nearer hit. Where XZ covers XY, the ray
 * crosses XZ just above its bottom edge while landing well inside XY, so XY
 * takes most of its own area back and XZ keeps its body.
 */
export function preferredGhostHit<
  T extends { object: THREE.Object3D; point: THREE.Vector3; distance: number }
>(hits: readonly T[]): T | undefined {
  let best: T | undefined;
  let bestDepth = -Infinity;
  const local = new THREE.Vector3();
  for (const hit of hits) {
    if (!hit.object.userData.pickPlane) continue;
    hit.object.worldToLocal(local.copy(hit.point));
    const depth = Math.min(
      local.x - GAP_PX,
      local.y - GAP_PX,
      EXTENT_PX - local.x,
      EXTENT_PX - local.y
    );
    // Strictly deeper by more than a pixel, so near-equal hits keep the
    // nearer one (hits arrive nearest first).
    if (depth > bestDepth + 1) {
      best = hit;
      bestDepth = depth;
    }
  }
  return best;
}

/** The panel outline in its own (right, up) pixel coordinates, CCW, closed. */
function panelOutline(): THREE.Vector2[] {
  const lo = GAP_PX;
  const hi = EXTENT_PX;
  const c = CHAMFER_PX;
  const corners: [number, number][] = [
    [lo + c, lo],
    [hi - c, lo],
    [hi, lo + c],
    [hi, hi - c],
    [hi - c, hi],
    [lo + c, hi],
    [lo, hi - c],
    [lo, lo + c]
  ];
  const outline: THREE.Vector2[] = [];
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    const p = new THREE.Vector2(...corners[i]!);
    const a = new THREE.Vector2(...corners[(i + n - 1) % n]!);
    const b = new THREE.Vector2(...corners[(i + 1) % n]!);
    const start = p.clone().add(a.sub(p).setLength(FILLET_PX));
    const end = p.clone().add(b.sub(p).setLength(FILLET_PX));
    const curve = new THREE.QuadraticBezierCurve(start, p, end);
    outline.push(...curve.getPoints(FILLET_SEGMENTS));
  }
  return outline;
}

interface PanelLabel {
  texture: THREE.CanvasTexture;
  /** The label's own width on its canvas, in CSS pixels. */
  width: number;
  /** Called when the web font has changed `width`. */
  onRedraw?: () => void;
}

/** The label, centred on its canvas, as a texture. */
function labelTexture(plane: PlaneId): PanelLabel | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_QUAD.width * LABEL_QUAD.resolution;
  canvas.height = LABEL_QUAD.height * LABEL_QUAD.resolution;
  let context: CanvasRenderingContext2D | null;
  try {
    context = canvas.getContext('2d');
  } catch {
    // jsdom-style environments throw instead of returning null.
    context = null;
  }
  if (!context || typeof context.measureText !== 'function') return null;
  const g = context;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const result: PanelLabel = { texture, width: 0 };
  const name = PLANE_LABEL[plane];
  const draw = () => {
    const { resolution } = LABEL_QUAD;
    g.setTransform(resolution, 0, 0, resolution, 0, 0);
    g.clearRect(0, 0, LABEL_QUAD.width, LABEL_QUAD.height);
    g.font = LABEL.font;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const nameWidth = g.measureText(name).width;
    const axes = g.measureText(plane);
    const width = nameWidth + LABEL.gap + axes.width + LABEL.padding * 2;
    const left = (LABEL_QUAD.width - width) / 2;
    const top = (LABEL_QUAD.height - LABEL.height) / 2;
    g.beginPath();
    g.roundRect(
      left + 0.5,
      top + 0.5,
      width - 1,
      LABEL.height - 1,
      LABEL.radius
    );
    g.fillStyle = LABEL.background;
    g.fill();
    g.lineWidth = 1;
    g.strokeStyle = `#${PLANE_COLOR[plane].toString(16).padStart(6, '0')}`;
    g.stroke();
    // Centred on the capitals, so the "p" of Top does not lift that name.
    const baseline =
      (LABEL_QUAD.height + (axes.actualBoundingBoxAscent ?? 9)) / 2;
    g.fillStyle = LABEL.ink;
    g.fillText(name, left + LABEL.padding, baseline);
    g.fillStyle = LABEL.axesInk;
    g.fillText(plane, left + LABEL.padding + nameWidth + LABEL.gap, baseline);
    result.width = width;
    texture.needsUpdate = true;
  };
  draw();
  // Repaint once the web font arrives; the first pass may use the fallback.
  void document.fonts?.load?.(LABEL.font).then(
    () => {
      draw();
      result.onRedraw?.();
    },
    () => undefined
  );
  return result;
}

export function buildPlanePickerRig(
  options: PlanePickerRigOptions = {}
): PlanePickerRig {
  const group = new THREE.Group();
  group.name = 'plane-picker';
  group.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_FILL;

  const outline = panelOutline();
  const fillGeometry = new THREE.ShapeGeometry(new THREE.Shape(outline));
  const outline3 = outline.map((p) => new THREE.Vector3(p.x, p.y, 0));
  const disposables: { dispose(): void }[] = [fillGeometry];

  interface Panel {
    holder: THREE.Group;
    fill: THREE.Mesh;
    fillMaterial: THREE.MeshBasicMaterial;
    border: Line2;
    hidden: Line2;
    labelMaterial: THREE.SpriteMaterial | null;
    /** Sizes the name, against the panel's own size, in its corner. */
    placeLabel?: (size: number) => void;
  }
  const panels = new Map<PlaneId, Panel>();

  for (const plane of PLANE_PICKER_ORDER) {
    const { right, up } = PLANE_AXES[plane];
    const holder = new THREE.Group();
    holder.name = `plane-picker-panel-${plane}`;
    holder.quaternion.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(
        right,
        up,
        new THREE.Vector3().crossVectors(right, up)
      )
    );

    const fillMaterial = new THREE.MeshBasicMaterial({
      color: PLANE_COLOR[plane],
      transparent: true,
      opacity: IDLE.fill,
      // Through the part: the panels sit where a part at the origin usually
      // is. Depth-written ghosts would also occlude each other at the shared
      // axes and flicker as the camera turns.
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const fill = new THREE.Mesh(fillGeometry, fillMaterial);
    fill.name = `plane-picker-${plane}`;
    fill.userData.pickPlane = plane;
    fill.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_FILL;

    const border = createFatLine(outline3, {
      color: PLANE_COLOR[plane],
      linewidth: BORDER_WIDTH_PX,
      resolution: options.resolution
    });
    border.name = `plane-picker-border-${plane}`;
    border.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_CURVE;
    // Behind the part: the same outline, thin and dashed, as on committed
    // datum planes. It draws only where something nearer has written depth
    // (GreaterDepth), never under the solid border: drawn depth-blind, its
    // dashes showed through the translucent border and made it look broken.
    const hidden = createFatLine(outline3, {
      color: PLANE_COLOR[plane],
      linewidth: DATUM_HIDDEN_WIDTH_PX,
      resolution: options.resolution
    });
    hidden.material.depthFunc = THREE.GreaterDepth;
    // The datum dash is sized on a unit quad drawn 170 px across; this
    // outline is already in pixels, so the same dash is that much longer.
    Object.assign(hidden.material, {
      dashed: true,
      dashSize: DATUM_HIDDEN_DASHED.dashSize * DATUM_SCREEN_EXTENT_PX,
      gapSize: DATUM_HIDDEN_DASHED.gapSize * DATUM_SCREEN_EXTENT_PX
    });
    hidden.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_FILL;
    for (const line of [border, hidden]) {
      line.raycast = () => undefined;
      line.frustumCulled = false;
      disposables.push(line.geometry, line.material);
    }
    disposables.push(fillMaterial);
    holder.add(fill, hidden, border);

    let labelMaterial: THREE.SpriteMaterial | null = null;
    let placeLabel: Panel['placeLabel'];
    const label = labelTexture(plane);
    if (label) {
      labelMaterial = new THREE.SpriteMaterial({
        map: label.texture,
        transparent: true,
        opacity: IDLE.label,
        depthTest: false,
        depthWrite: false
      });
      disposables.push(label.texture, labelMaterial);
      // A sprite: anchored in the panel's outer corner, drawn facing the
      // camera and upright. The name used to lie flat in the panel, so from
      // the default view "XY" was sheared along the floor until it read as
      // mirrored and "XZ" was squeezed to a sliver on a panel seen nearly
      // edge-on. Held to the corner, it still says which panel it names.
      const sprite = new THREE.Sprite(labelMaterial);
      sprite.name = `plane-picker-label-${plane}`;
      let placedAt = 1;
      const place = (size: number) => {
        placedAt = size;
        sprite.position.set(
          EXTENT_PX - LABEL_INSET_PX - (label.width / 2) * size,
          EXTENT_PX - LABEL_INSET_PX - (LABEL.height / 2) * size,
          0
        );
        sprite.scale.set(LABEL_QUAD.width * size, LABEL_QUAD.height * size, 1);
      };
      place(1);
      placeLabel = place;
      label.onRedraw = () => place(placedAt);
      sprite.renderOrder = VIEWPORT_RENDER_ORDER.SKETCH_CURVE;
      sprite.raycast = () => undefined;
      holder.add(sprite);
    }

    group.add(holder);
    panels.set(plane, {
      holder,
      fill,
      fillMaterial,
      border,
      hidden,
      labelMaterial,
      placeLabel
    });
  }

  let hovered: PlaneId | null = null;
  let offsetDistance = 0;
  let worldPerPx = 1;
  let drawnSize = 1;

  /** Where the sketch a panel starts will lie, from the origin. */
  const offsetOf = (plane: PlaneId) => {
    const { x, y, z } = canonicalPlaneBasis(
      plane,
      CURRENT_CANONICAL_BASIS_REVISION
    ).normal;
    return new THREE.Vector3(x, y, z).multiplyScalar(offsetDistance);
  };

  /**
   * Places each panel at the current offset. The group carries the
   * screen-size scale, so the world offset is divided back out of the child
   * positions — and because that scale changes every frame, this has to
   * re-run whenever either input moves, not once when the offset is set.
   */
  const applyOffset = () => {
    const scale = group.scale.x || 1;
    for (const [plane, panel] of panels) {
      // The basis a sketch started here is written with, so the offset
      // ghost lands where that sketch will.
      panel.holder.position.copy(offsetOf(plane)).divideScalar(scale);
    }
  };

  const backdrop = new THREE.Color(
    options.backdrop ?? DARK_STAGE_PALETTE.backdropMiddle
  );
  /**
   * Borders stay opaque and are dimmed by mixing their hue toward the stage
   * colour. A fat line is one quad per segment with round caps, so where two
   * segments meet the caps overlap: translucent, each overlap blends twice,
   * and the eight-segment fillets came out as bright beads on a border that
   * otherwise all but vanished. Opaque overlaps cannot stack.
   */
  const dimmed = (plane: PlaneId, strength: number) =>
    backdrop.clone().lerp(new THREE.Color(PLANE_COLOR[plane]), strength);

  const paint = () => {
    for (const [plane, panel] of panels) {
      const look = hovered === null ? IDLE : hovered === plane ? HOVER : DIMMED;
      panel.fillMaterial.opacity = look.fill;
      panel.border.material.color.copy(dimmed(plane, look.border));
      panel.border.material.linewidth =
        hovered === plane ? HOVER_BORDER_WIDTH_PX : BORDER_WIDTH_PX;
      panel.hidden.material.color.copy(
        dimmed(plane, look.border * HIDDEN_BORDER_SCALE)
      );
      if (panel.labelMaterial) panel.labelMaterial.opacity = look.label;
    }
  };

  paint();

  return {
    group,
    targets: () => [...panels.values()].map((panel) => panel.fill),
    setBackdrop(color) {
      backdrop.set(color);
      paint();
    },
    setHover(plane) {
      if (plane === hovered) {
        return false;
      }
      hovered = plane;
      paint();
      return true;
    },
    setOffset(offset) {
      offsetDistance = Number.isFinite(offset) ? offset : 0;
      applyOffset();
    },
    setScale(worldPerPixel) {
      worldPerPx = Math.max(worldPerPixel, MIN_WORLD_PER_PIXEL);
      group.scale.setScalar(worldPerPx * drawnSize);
      applyOffset();
    },
    setSize(size) {
      if (size === drawnSize) return;
      drawnSize = size;
      group.scale.setScalar(worldPerPx * size);
      applyOffset();
      for (const { placeLabel } of panels.values())
        placeLabel?.(1 / Math.sqrt(size));
    },
    corners(size = 1) {
      return [...panels].flatMap(([plane, { holder }]) =>
        [0, EXTENT_PX].flatMap((x) =>
          [0, EXTENT_PX].map((y) =>
            new THREE.Vector3(x, y, 0)
              .multiplyScalar(worldPerPx * size)
              .applyQuaternion(holder.quaternion)
              .add(offsetOf(plane))
          )
        )
      );
    },
    exposedPoints(plane, camera) {
      const exposed: THREE.Vector3[] = [];
      const panel = panels.get(plane)!;
      const fills = [...panels.values()].map((candidate) => candidate.fill);
      group.updateMatrixWorld(true);
      camera.updateMatrixWorld();
      const raycaster = new THREE.Raycaster();
      const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
      const orthographic = (camera as THREE.OrthographicCamera)
        .isOrthographicCamera;
      const forward = camera.getWorldDirection(new THREE.Vector3());
      // Inset from the chamfer and the gap; 12 px steps from the outer corner.
      const outer = EXTENT_PX - CHAMFER_PX;
      const inner = GAP_PX + 4;
      for (let a = outer; a >= inner; a -= 12) {
        for (let b = outer; b >= inner; b -= 12) {
          const point = new THREE.Vector3(a, b, 0).applyMatrix4(
            panel.holder.matrixWorld
          );
          if (orthographic) {
            raycaster.set(
              point.clone().addScaledVector(forward, -1e6),
              forward
            );
          } else {
            raycaster.set(eye, point.clone().sub(eye).normalize());
          }
          const hit = preferredGhostHit(
            raycaster.intersectObjects(fills, false)
          );
          if (hit?.object === panel.fill) exposed.push(point);
        }
      }
      return exposed;
    },
    dispose() {
      for (const item of disposables) {
        item.dispose();
      }
      group.clear();
    }
  };
}
