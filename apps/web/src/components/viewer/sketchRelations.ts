import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { PlaneBasis } from '@openzcad/geometry';
import { clearGroup } from '@openzcad/viewport';
import type { SketchRelationGlyphChip } from '../../lib/sketch/relationGlyphs';
import {
  RELATION_KEEP_OUT_PX,
  RELATION_CHIP_MAX_SWING,
  RELATION_CHIP_SWINGS,
  RELATION_GLYPH_PX,
  RelationGlyphLayout,
  relationChipWidth
} from '../../lib/sketch/relationGlyphLayout';
import { VIEWPORT_OBSTACLE_SELECTOR } from './sketchDimensions';
import { FILLET_CORNER_REACH } from './sketchFilletHud';
import {
  SKETCH_GRAB_RADIUS_PX,
  SKETCH_ROTATE_RING_BAND_PX,
  SKETCH_ROTATE_RING_RADIUS_PX
} from '../../lib/sketch/session';

/**
 * Where the selected object's move handles are drawn this frame, in screen
 * pixels: the grab dot and, for text, the rotation ring around it. Glyphs
 * keep off both, as the handles take their presses.
 */
export interface SketchHandleSpot {
  shown: boolean;
  x: number;
  y: number;
  /** The text rotation ring is drawn around the dot. */
  ring: boolean;
}

/**
 * How often the viewport controls glyphs avoid are re-measured while glyphs
 * are up. Measuring runs on its own timer, not in the draw, so a flyout that
 * opens or a panel that moves while the scene is idle still moves the glyphs.
 */
export const OBSTACLE_REFRESH_MS = 250;
/** Viewport controls measured; more are ignored. */
const MAX_OBSTACLES = 32;
/**
 * What glyphs keep out from under: the viewport controls dimension labels
 * avoid, plus the right lane's command card and inspector and the tool
 * palette, which float over the stage too (the keypad avoids the same).
 */
const GLYPH_OBSTACLE_SELECTOR = `${VIEWPORT_OBSTACLE_SELECTOR}, .command-float, .inspector-float, .palette-float`;

/** The sketch dimension labels, which glyphs keep out of every frame. */
export interface SketchLabelBoxes {
  labelCount: number;
  writeLabelBoxes(
    out: Float64Array,
    at: number,
    camera: THREE.Camera,
    width: number,
    height: number
  ): number;
}

/**
 * The sides a chip offset by `dx`, `dy` px stands off its geometry to: "up"
 * over a level line, "up left" off a corner. Along an axis its box still
 * straddles the anchor on (sideways, over that line) it stands to neither.
 */
export function relationChipAway(dx: number, dy: number): string {
  const half = RELATION_GLYPH_PX / 2;
  return [
    dy < -half ? 'up' : dy > half ? 'down' : '',
    dx < -half ? 'left' : dx > half ? 'right' : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Relation glyphs as screen-space chips on the sketch plane. Each glyph is a
 * button that selects its relation (Delete then removes it). Chips stand off
 * the curve or point they describe, laid out every drawn frame so they never
 * cover that geometry or each other, which is what lets them take clicks;
 * the chip itself stays click-through between its glyphs. The constraint list
 * stays the keyboard surface for the same relations, so glyphs are not tab
 * stops.
 */
export function buildSketchRelationGlyphs(
  chips: readonly SketchRelationGlyphChip[],
  basis: PlaneBasis,
  select: (constraintId: string) => void = () => {},
  /**
   * The selected relation's glyph started or stopped being drawn: panned or
   * orbited off screen, behind the camera, or with nowhere clear to show
   * under a viewport control. Called on each change, first on the first
   * frame. Delete acts on the selection only while its glyph is drawn.
   */
  selectionShown: (constraintId: string, shown: boolean) => void = () => {},
  /**
   * The sketch's drawn curves as plane-local segments [x1, y1, x2, y2, …]
   * (`sketchRelationStrokes`): no glyph may sit over any of them.
   */
  strokes: Float64Array = new Float64Array(0),
  /**
   * Every pickable sketch point as plane-local pairs
   * (`sketchRelationKeepOuts`): no glyph may sit over one.
   */
  keepOuts: Float64Array = new Float64Array(0)
) {
  const group = new THREE.Group();
  group.name = 'sketch-relation-glyphs';
  const count = chips.length;
  // World anchor and world normal per chip, fixed for the overlay's life,
  // and its world directions to project each frame: a curve chip's tangent,
  // or a point chip's swing directions, built in the sketch plane so they
  // stay inside its gap however the plane is viewed.
  const anchors = new Float64Array(count * 3);
  const normals = new Float64Array(count * 3);
  // Per point chip: its swing directions, then its gap's two edges.
  const SWING_COUNT = RELATION_CHIP_SWINGS.length + 2;
  const directions = new Float64Array(count * SWING_COUNT * 3);
  const screenSwings = new Float64Array(SWING_COUNT * 2);
  // One chip keeps the selected relation in view: a relation on several
  // chips (parallel, equal, symmetric) pins only its first, so two pinned
  // fallbacks never land on each other.
  const pinnedIndex = chips.findIndex((chip) =>
    chip.glyphs.some((glyph) => glyph.selected)
  );
  const selectedId =
    pinnedIndex >= 0
      ? chips[pinnedIndex]!.glyphs.find((glyph) => glyph.selected)?.constraintId
      : undefined;
  // Every chip the selected relation shows on (a parallel or equal is on
  // two): it is in view while any of them is drawn.
  const selectedChips = chips.flatMap((chip, index) =>
    chip.glyphs.some((glyph) => glyph.selected) ? [index] : []
  );
  let selectionReported: boolean | null = null;
  const widths = new Float64Array(count);
  const elements: HTMLElement[] = [];
  // The last offset written per chip, so a still frame writes no style.
  const written = new Float64Array(count * 2).fill(Number.NaN);
  // Whether each chip was last drawn (1) or hidden for want of room (0).
  const writtenShown = new Int8Array(count).fill(-1);
  const layout = new RelationGlyphLayout(count);
  /**
   * The glyph a press landed nearest to. A finger's reach is wider than the
   * space between two chips, so one glyph's reach lies over its neighbour's
   * box: whichever is drawn on top would take the neighbour's tap.
   */
  const nearestMark = (event: MouseEvent, hit: HTMLElement): HTMLElement => {
    if (event.detail === 0) return hit;
    let nearest = hit;
    let least = Infinity;
    for (const element of elements) {
      if (element.style.visibility === 'hidden') continue;
      for (const mark of element.children) {
        const box = mark.getBoundingClientRect();
        if (box.width === 0) continue;
        const distance = Math.hypot(
          Math.max(box.left - event.clientX, 0, event.clientX - box.right),
          Math.max(box.top - event.clientY, 0, event.clientY - box.bottom)
        );
        if (distance < least) {
          least = distance;
          nearest = mark as HTMLElement;
        }
      }
    }
    return nearest;
  };
  const toWorld = (x: number, y: number, out: Float64Array, at: number) => {
    out[at] = basis.origin.x + basis.u.x * x + basis.v.x * y;
    out[at + 1] = basis.origin.y + basis.u.y * x + basis.v.y * y;
    out[at + 2] = basis.origin.z + basis.u.z * x + basis.v.z * y;
  };
  chips.forEach((chip, index) => {
    const element = document.createElement('span');
    element.className = 'sketch-relation-chip';
    element.dataset.placement = chip.placement;
    element.dataset.chipKey = chip.key;
    for (const glyph of chip.glyphs) {
      const mark = document.createElement('button');
      mark.type = 'button';
      mark.tabIndex = -1;
      mark.className = 'sketch-relation-glyph';
      mark.dataset.kind = glyph.kind;
      mark.dataset.constraintId = glyph.constraintId;
      if (glyph.conflicted) mark.dataset.conflicted = 'true';
      if (glyph.selected) mark.dataset.selected = 'true';
      mark.setAttribute('aria-pressed', glyph.selected ? 'true' : 'false');
      mark.setAttribute(
        'aria-label',
        `${glyph.label} relation${glyph.conflicted ? ' · solver residual' : ''}`
      );
      mark.title = `${glyph.label} · click to select, Delete removes it`;
      mark.textContent = glyph.symbol;
      // The canvas never sees a press on a glyph, but the host does: keep
      // the press and its double-click from reaching sketch gestures there.
      mark.addEventListener('pointerdown', (event) => event.stopPropagation());
      mark.addEventListener('dblclick', (event) => event.stopPropagation());
      mark.addEventListener('click', (event) => {
        event.stopPropagation();
        select(nearestMark(event, mark).dataset.constraintId!);
      });
      element.append(mark);
    }
    elements.push(element);
    widths[index] = relationChipWidth(chip.glyphs.length);
    toWorld(chip.anchor.x, chip.anchor.y, anchors, index * 3);
    const at = index * 3;
    normals[at] = basis.u.x * chip.normal.x + basis.v.x * chip.normal.y;
    normals[at + 1] = basis.u.y * chip.normal.x + basis.v.y * chip.normal.y;
    normals[at + 2] = basis.u.z * chip.normal.x + basis.v.z * chip.normal.y;
    const planeDirection = (x: number, y: number, entry: number) => {
      const d = (index * SWING_COUNT + entry) * 3;
      directions[d] = basis.u.x * x + basis.v.x * y;
      directions[d + 1] = basis.u.y * x + basis.v.y * y;
      directions[d + 2] = basis.u.z * x + basis.v.z * y;
    };
    if (chip.placement === 'point') {
      const swingStep = Math.min(
        RELATION_CHIP_MAX_SWING,
        0.5 * (chip.halfGap ?? Math.PI)
      );
      const halfGap = chip.halfGap ?? Math.PI;
      [
        ...RELATION_CHIP_SWINGS.map((fraction) => fraction * swingStep),
        -halfGap,
        halfGap
      ].forEach((angle, entry) => {
        planeDirection(
          chip.normal.x * Math.cos(angle) - chip.normal.y * Math.sin(angle),
          chip.normal.x * Math.sin(angle) + chip.normal.y * Math.cos(angle),
          entry
        );
      });
    } else {
      // The curve's tangent at its anchor: the normal turned a quarter.
      planeDirection(-chip.normal.y, chip.normal.x, 0);
    }
    const label = new CSS2DObject(element);
    // Under every other label: a finger's reach round a glyph never takes
    // the tap of a dimension beside it.
    label.renderOrder = -1;
    label.position.set(
      anchors[index * 3]!,
      anchors[index * 3 + 1]!,
      anchors[index * 3 + 2]
    );
    group.add(label);
  });
  group.traverse((child) => {
    child.raycast = () => undefined;
  });
  // The viewport controls, as last measured, and the scratch a measurement
  // is compared in; each frame copies them into `blockedBoxes` and adds
  // that frame's dimension label boxes after them.
  const obstacles = new Float64Array(MAX_OBSTACLES * 4);
  const measured = new Float64Array(MAX_OBSTACLES * 4);
  let obstacleCount = 0;
  let blockedBoxes = new Float64Array((MAX_OBSTACLES + 16) * 4);
  let watch: ReturnType<typeof setInterval> | null = null;
  /**
   * Re-measures the viewer area's floating controls against the label
   * layer, and says whether any moved, appeared or went.
   */
  const refreshObstacles = (layer: HTMLElement): boolean => {
    const root = layer.closest('.viewer-area') ?? layer.parentElement;
    const origin = layer.getBoundingClientRect();
    let found = 0;
    for (const element of root?.querySelectorAll<HTMLElement>(
      GLYPH_OBSTACLE_SELECTOR
    ) ?? []) {
      if (found === MAX_OBSTACLES) break;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const at = found * 4;
      measured[at] = Math.round(rect.left - origin.left);
      measured[at + 1] = Math.round(rect.top - origin.top);
      measured[at + 2] = Math.round(rect.right - origin.left);
      measured[at + 3] = Math.round(rect.bottom - origin.top);
      found += 1;
    }
    let changed = found !== obstacleCount;
    for (let index = 0; !changed && index < found * 4; index += 1) {
      changed = measured[index] !== obstacles[index];
    }
    if (changed) {
      obstacles.set(measured);
      obstacleCount = found;
    }
    return changed;
  };
  // Stroke ends in world space, fixed for the overlay's life, and their
  // screen segments, rewritten each frame.
  const strokeCount = Math.floor(strokes.length / 4);
  const strokeWorld = new Float64Array(strokeCount * 6);
  for (let index = 0; index < strokeCount; index += 1) {
    toWorld(
      strokes[index * 4]!,
      strokes[index * 4 + 1]!,
      strokeWorld,
      index * 6
    );
    toWorld(
      strokes[index * 4 + 2]!,
      strokes[index * 4 + 3]!,
      strokeWorld,
      index * 6 + 3
    );
  }
  const strokeScreen = new Float64Array(strokeCount * 4);
  const clip = new THREE.Vector4();
  const clipEnd = new THREE.Vector4();
  // Pickable points in world space, projected each frame into keep-out
  // squares after the controls and labels in `blockedBoxes`.
  const keepOutCount = Math.floor(keepOuts.length / 2);
  const keepOutWorld = new Float64Array(keepOutCount * 3);
  for (let index = 0; index < keepOutCount; index += 1) {
    toWorld(
      keepOuts[index * 2]!,
      keepOuts[index * 2 + 1]!,
      keepOutWorld,
      index * 3
    );
  }
  const step = new THREE.Vector4();
  return {
    group,
    /**
     * Lays the chips out for this frame's camera. CSS2DRenderer owns each
     * chip's `transform` and centres it on its anchor; the standoff rides
     * on the independent `translate` property, rewritten only when it moves.
     */
    layout(
      camera: THREE.Camera,
      width: number,
      height: number,
      /**
       * The dimension labels beside the glyphs. A driving dimension and a
       * relation on the same line both start at its middle; their boxes are
       * projected every frame (no DOM read) and kept clear.
       */
      dimensions?: SketchLabelBoxes | null,
      /** The selected object's move handles, as drawn this frame. */
      handle?: SketchHandleSpot | null,
      /** Fillet buttons are centered on their original sketch junctions. */
      filletTargets?: readonly { x: number; y: number }[]
    ) {
      if (count === 0) return;
      const labels = dimensions?.labelCount ?? 0;
      const capacity =
        (obstacleCount +
          labels +
          keepOutCount +
          1 +
          (filletTargets?.length ?? 0)) *
        4;
      if (blockedBoxes.length < capacity) {
        // A rare growth step, when a rebuild brings more labels or points.
        blockedBoxes = new Float64Array(capacity * 2);
      }
      for (let index = 0; index < obstacleCount * 4; index += 1) {
        blockedBoxes[index] = obstacles[index]!;
      }
      const labelBoxes =
        dimensions?.writeLabelBoxes(
          blockedBoxes,
          obstacleCount * 4,
          camera,
          width,
          height
        ) ?? 0;
      let blockedCount = obstacleCount + labelBoxes;
      for (let index = 0; index < keepOutCount; index += 1) {
        clip
          .set(
            keepOutWorld[index * 3]!,
            keepOutWorld[index * 3 + 1]!,
            keepOutWorld[index * 3 + 2]!,
            1
          )
          .applyMatrix4(camera.matrixWorldInverse)
          .applyMatrix4(camera.projectionMatrix);
        if (!(clip.w > 0) || Math.abs(clip.z / clip.w) > 1) continue;
        const x = (clip.x / clip.w) * 0.5 * width + 0.5 * width;
        const y = (-clip.y / clip.w) * 0.5 * height + 0.5 * height;
        const at = blockedCount * 4;
        blockedBoxes[at] = x - RELATION_KEEP_OUT_PX;
        blockedBoxes[at + 1] = y - RELATION_KEEP_OUT_PX;
        blockedBoxes[at + 2] = x + RELATION_KEEP_OUT_PX;
        blockedBoxes[at + 3] = y + RELATION_KEEP_OUT_PX;
        blockedCount += 1;
      }
      if (handle?.shown) {
        // The grab dot, or for text the whole rotation ring: its band takes
        // presses all round, and what it encloses is the selected text.
        const reach = handle.ring
          ? SKETCH_ROTATE_RING_RADIUS_PX + SKETCH_ROTATE_RING_BAND_PX
          : SKETCH_GRAB_RADIUS_PX;
        const at = blockedCount * 4;
        blockedBoxes[at] = handle.x - reach;
        blockedBoxes[at + 1] = handle.y - reach;
        blockedBoxes[at + 2] = handle.x + reach;
        blockedBoxes[at + 3] = handle.y + reach;
        blockedCount += 1;
      }
      if (filletTargets) {
        for (const { x, y } of filletTargets) {
          const at = blockedCount * 4;
          blockedBoxes[at] = x - FILLET_CORNER_REACH;
          blockedBoxes[at + 1] = y - FILLET_CORNER_REACH;
          blockedBoxes[at + 2] = x + FILLET_CORNER_REACH;
          blockedBoxes[at + 3] = y + FILLET_CORNER_REACH;
          blockedCount += 1;
        }
      }
      layout.setBlocked(blockedBoxes, blockedCount);
      // The screen direction of each normal is the projection's derivative
      // along it, taken exactly in clip space: no probe point, so nothing
      // can cross the eye plane and flip, however far the sketch sits from
      // the origin or however close the camera is.
      const view = camera.matrixWorldInverse;
      const projection = camera.projectionMatrix;
      for (let index = 0; index < count; index += 1) {
        const at = index * 3;
        clip
          .set(anchors[at]!, anchors[at + 1]!, anchors[at + 2]!, 1)
          .applyMatrix4(view)
          .applyMatrix4(projection);
        step
          .set(normals[at]!, normals[at + 1]!, normals[at + 2]!, 0)
          .applyMatrix4(view)
          .applyMatrix4(projection);
        const w = clip.w;
        const visible = w > 0 && Math.abs(clip.z / w) <= 1;
        // d(ndc) = (d·w − clip·dw) / w²; w² > 0 only scales it, so drop it.
        let nx = (step.x * w - clip.x * step.w) * width;
        let ny = -(step.y * w - clip.y * step.w) * height;
        const point = chips[index]!.placement === 'point';
        const d = index * SWING_COUNT * 3;
        if (point) {
          for (let entry = 0; entry < SWING_COUNT; entry += 1) {
            step
              .set(
                directions[d + entry * 3]!,
                directions[d + entry * 3 + 1]!,
                directions[d + entry * 3 + 2]!,
                0
              )
              .applyMatrix4(view)
              .applyMatrix4(projection);
            screenSwings[entry * 2] = (step.x * w - clip.x * step.w) * width;
            screenSwings[entry * 2 + 1] =
              -(step.y * w - clip.y * step.w) * height;
          }
        } else {
          // A curve chip stands off square to the curve as drawn: the
          // perpendicular of its projected tangent, on the side its
          // projected normal points to. On an oblique view the projected
          // normal itself is no longer square to the curve.
          step
            .set(directions[d]!, directions[d + 1]!, directions[d + 2]!, 0)
            .applyMatrix4(view)
            .applyMatrix4(projection);
          const tx = (step.x * w - clip.x * step.w) * width;
          const ty = -(step.y * w - clip.y * step.w) * height;
          if (Math.hypot(tx, ty) > 1e-9 * (Math.abs(nx) + Math.abs(ny) + 1)) {
            const sign = -ty * nx + tx * ny >= 0 ? 1 : -1;
            nx = -ty * sign;
            ny = tx * sign;
          }
        }
        layout.set(
          index,
          (clip.x / w) * 0.5 * width + 0.5 * width,
          (-clip.y / w) * 0.5 * height + 0.5 * height,
          nx,
          ny,
          widths[index]!,
          RELATION_GLYPH_PX,
          point,
          visible,
          chips[index]!.halfGap
        );
        if (point) layout.setSwings(index, screenSwings, 0);
        if (index === pinnedIndex) layout.pin(index);
      }
      // The drawn curves, projected. A segment crossing the near plane is
      // clipped to it in clip space first, as the renderer draws its visible
      // part; only one wholly behind the camera is dropped (marked
      // non-finite, which the layout skips).
      for (let index = 0; index < strokeCount; index += 1) {
        const w = index * 6;
        clip
          .set(strokeWorld[w]!, strokeWorld[w + 1]!, strokeWorld[w + 2]!, 1)
          .applyMatrix4(view)
          .applyMatrix4(projection);
        clipEnd
          .set(strokeWorld[w + 3]!, strokeWorld[w + 4]!, strokeWorld[w + 5]!, 1)
          .applyMatrix4(view)
          .applyMatrix4(projection);
        // Signed distance to the near plane in clip space (z = −w).
        const nearA = clip.z + clip.w;
        const nearB = clipEnd.z + clipEnd.w;
        const s4 = index * 4;
        if (nearA < 0 && nearB < 0) {
          strokeScreen[s4] = Number.NaN;
          continue;
        }
        if (nearA < 0) clip.lerp(clipEnd, nearA / (nearA - nearB));
        else if (nearB < 0) clipEnd.lerp(clip, nearB / (nearB - nearA));
        if (!(clip.w > 0) || !(clipEnd.w > 0)) {
          strokeScreen[s4] = Number.NaN;
          continue;
        }
        strokeScreen[s4] = (clip.x / clip.w) * 0.5 * width + 0.5 * width;
        strokeScreen[s4 + 1] = (-clip.y / clip.w) * 0.5 * height + 0.5 * height;
        strokeScreen[s4 + 2] =
          (clipEnd.x / clipEnd.w) * 0.5 * width + 0.5 * width;
        strokeScreen[s4 + 3] =
          (-clipEnd.y / clipEnd.w) * 0.5 * height + 0.5 * height;
      }
      layout.setStrokes(strokeScreen, strokeCount);
      layout.solve(count, width, height);
      if (selectedId !== undefined) {
        let drawn = false;
        for (const index of selectedChips) {
          if (layout.drawn(index)) drawn = true;
        }
        if (drawn !== selectionReported) {
          selectionReported = drawn;
          selectionShown(selectedId, drawn);
        }
      }
      const offset = layout.offset;
      const shown = layout.shown;
      for (let index = 0; index < count; index += 1) {
        if (writtenShown[index] !== shown[index]) {
          writtenShown[index] = shown[index]!;
          // `visibility`, not `display`: CSS2DRenderer owns `display` for
          // its frustum test. A hidden glyph takes no clicks either.
          elements[index]!.style.visibility = shown[index] ? '' : 'hidden';
        }
        const dx = Math.round(offset[index * 2]!);
        const dy = Math.round(offset[index * 2 + 1]!);
        if (written[index * 2] === dx && written[index * 2 + 1] === dy) {
          continue;
        }
        written[index * 2] = dx;
        written[index * 2 + 1] = dy;
        elements[index]!.style.setProperty('translate', `${dx}px ${dy}px`);
        // Which way a finger's reach may grow without covering the geometry
        // the chip stands off (sketch-mode.css).
        const away = relationChipAway(dx, dy);
        if (elements[index]!.dataset.away !== away)
          elements[index]!.dataset.away = away;
      }
    },
    refreshObstacles,
    /**
     * Keeps the viewport controls measured while the glyphs are up: now, and
     * then every {@link OBSTACLE_REFRESH_MS}, calling `changed` (to draw a
     * frame) only when a control moved, appeared or went. An idle scene
     * stays idle.
     */
    watchObstacles(layer: HTMLElement, changed: () => void) {
      if (watch !== null) clearInterval(watch);
      if (refreshObstacles(layer)) changed();
      watch = setInterval(() => {
        if (refreshObstacles(layer)) changed();
      }, OBSTACLE_REFRESH_MS);
    },
    dispose() {
      if (watch !== null) clearInterval(watch);
      watch = null;
      clearGroup(group);
    }
  };
}
