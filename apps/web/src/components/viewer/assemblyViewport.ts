import type * as THREE from 'three';
import {
  normalForTriangle,
  type FatLineResolution,
  type HudLayer,
  type PickCandidate,
  type PickService
} from '@openzcad/viewport';
import {
  dragSpecFor,
  frameInWorld,
  invertTransform,
  rotateVector,
  solveAssembly,
  transformPoint,
  type BodyId,
  type GeometryBodyRepresentation,
  type Vector3
} from '@openzcad/shared';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  studyKeysPose,
  type AssemblyRuntimeState
} from '../../lib/assembly/assemblyRuntime';
import {
  pickedAssemblyBody,
  type AssemblyViewModel
} from '../../lib/assembly/assemblyView';
import {
  beginAssemblyDrag,
  formatAssemblyDragValue,
  readAssemblyDrag,
  type AssemblyDragReading,
  type AssemblyDragSession
} from '../../lib/assembly/assemblyDrag';
import {
  deriveJointFrame,
  type FramePickResult
} from '../../lib/assembly/framePick';
import {
  assemblyLengthScale,
  dofLabel,
  viewDragDofChoices
} from '../../lib/assembly/assemblyUi';
import { loopDragAnchored, loopStudyPose } from '../../lib/assembly/loopDrive';
import {
  beginExplodeDrag,
  formatExplodeDragValue,
  readExplodeDrag,
  type ExplodeDragReading,
  type ExplodeDragSession
} from '../../lib/assembly/explodeDrag';
import { AssemblyFollow, type AssemblyFollowDeps } from './assemblyFollow';
import { AssemblyGlyphLayer, ASSEMBLY_GLYPH_COLORS } from './assemblyGlyphs';

/**
 * The viewport side of the Assemble workspace (AS02/AS06): poses component
 * bodies by their solved rigid transforms, draws the joint glyphs, drags a
 * component through its joint, and picks joint frames for the joint tool.
 *
 * Posing writes each body object's `matrix` with `matrixAutoUpdate` off, so
 * the selection, hover and edge overlays parented under a body travel with
 * it and nothing re-tessellates; restoring the identity hands the object
 * back to the ordinary position/rotation fields the Move gizmo uses.
 *
 * While a view is active this owns the primary button over the canvas: its
 * listeners sit on the host in the capture phase and stop the events they
 * take, so none of the Build gestures (face drags, box select, picks) see
 * them. Right and middle buttons, Shift-orbit and the wheel pass through to
 * the camera as always.
 */

export interface AssemblyViewportDeps {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  objectsByBodyId: ReadonlyMap<string, THREE.Object3D>;
  /** A picker that ignores the selection filter: frames need exact topology. */
  picker: PickService;
  camera(): THREE.Camera;
  bodies(): readonly GeometryBodyRepresentation[];
  worldPerPixelAt(point: THREE.Vector3): number;
  resolution(): FatLineResolution;
  requestRender(): void;
  refreshShadowMap(): void;
  /** Drops the Build hover highlight when Assemble takes the pointer. */
  clearHover(): void;
  /** Stops a running camera glide where it is. */
  cancelCameraTween(): void;
  hud: HudLayer;
  /** Keeps the part being moved in view above a phone's sheet. */
  follow?: Pick<AssemblyFollowDeps, 'mayMove' | 'viewStands' | 'frame'>;
}

interface Press {
  pointerId: number;
  startX: number;
  startY: number;
  componentId: string | null;
  grabPoint: Vector3 | null;
  /** The pointer ray at the press: a drag measures from here, not from the threshold. */
  ray: THREE.Ray;
  /**
   * Set once the press turned out to have nothing to drag: `'joint'` when
   * the part has no joint the drag can move, `'view'` when it has one but
   * this view sees its turn plane edge-on or its slide axis end-on (#2378).
   */
  blocked: false | 'joint' | 'view';
}

interface Drag {
  pointerId: number;
  jointId: string;
  unit: 'deg' | 'mm';
  /** The motion's name before its value on the chip, where the user chose it. */
  label: string | null;
  session: AssemblyDragSession;
  startValue: number;
  /**
   * The edit layer before the drag took over (its values, drivers and what
   * the user moved), restored whole if the drag is cancelled. Taken from
   * the edit layer, so a player preview is never part of it (AS06).
   */
  previousOverrides: AssemblyRuntimeState['editOverrides'];
  previousDrivers: AssemblyRuntimeState['editDrivers'];
  previousMoved: AssemblyRuntimeState['moved'];
  /** The loop notice shown before the drag, put back with the pose. */
  previousNotice: AssemblyRuntimeState['loopNotice'];
  last: AssemblyDragReading | null;
}

/** AS03: a part dragged in the exploded view, along one world axis. */
interface ExplodeDrag {
  pointerId: number;
  componentId: string;
  session: ExplodeDragSession;
  startX: number;
  startY: number;
  last: ExplodeDragReading | null;
}

/** Pointer travel, CSS px, before a press on a component becomes a drag. */
const DRAG_THRESHOLD_PX = 3;
/** Vertex, centroid and axis-end snaps reach this far from the hit, CSS px. */
const SNAP_RADIUS_PX = 8;
/**
 * Drag value steps unless Shift asks for the free value (as command rigs): a
 * degree, or the length slider's step in the document's unit.
 */
function dragStep(unit: 'deg' | 'mm', view: AssemblyViewModel | null): number {
  return unit === 'deg' ? 1 : assemblyLengthScale(view?.lengthUnit).step;
}
/** Assemble's value chip reuses the Move readout's look. */
const CHIP_CLASS = 'move-gizmo-hud';
const ACCENT_CSS = `#${ASSEMBLY_GLYPH_COLORS.selected.toString(16).padStart(6, '0')}`;
const WARNING_CSS = `#${ASSEMBLY_GLYPH_COLORS.unsolved.toString(16).padStart(6, '0')}`;

function vec(v: THREE.Vector3): Vector3 {
  return { x: v.x, y: v.y, z: v.z };
}

/** What blocks a drag on a component, for the hint chip. */
function blockedHint(
  view: AssemblyViewModel,
  componentId: string,
  blocked: 'joint' | 'view'
): string {
  // The joint moves; only this view cannot read the pointer along it.
  if (blocked === 'view') return 'Edge-on — orbit or switch views';
  const role = view.solution.roles.get(componentId);
  if (role === 'grounded') return 'Grounded';
  if (role === 'free') return 'Not jointed — add a joint to move it';
  return 'No movable joint';
}

export class AssemblyViewport {
  private readonly deps: AssemblyViewportDeps;
  private readonly glyphs: AssemblyGlyphLayer;
  private readonly chip: HTMLDivElement;
  /** The live view, which also owns the pointer; null at rest. */
  private view: AssemblyViewModel | null = null;
  /** What the parts are drawn at: the live view, or the saved pose at rest. */
  private pose: AssemblyViewModel | null = null;
  private posed = new Set<string>();
  private press: Press | null = null;
  private drag: Drag | null = null;
  private explodeDrag: ExplodeDrag | null = null;
  /** Where the held pointer last was, to re-hover after a cancel (#2319). */
  private pressEvent: PointerEvent | null = null;
  /**
   * A cancelled drag's pointer, hovered again once the viewer draws the
   * restored pose: the parts under it move back after the cancel (#2319).
   */
  private cancelHover: PointerEvent | null = null;
  private hoverEvent: PointerEvent | null = null;
  private hoverFrame: number | null = null;
  private readonly follow: AssemblyFollow | null;

  constructor(deps: AssemblyViewportDeps) {
    this.deps = deps;
    this.glyphs = new AssemblyGlyphLayer(deps.resolution);
    this.glyphs.group.visible = false;
    deps.scene.add(this.glyphs.group);
    this.chip = deps.hud.create(CHIP_CLASS, { ariaHidden: true });
    this.chip.dataset.testid = 'assembly-drag-value';
    const { host, follow } = deps;
    this.follow = follow
      ? new AssemblyFollow({
          ...deps,
          ...follow,
          // Under a finger the part stays where the finger has it.
          mayMove: (since) => (this.press ? 'wait' : follow.mayMove(since))
        })
      : null;
    host.addEventListener('pointerdown', this.onPointerDown, true);
    host.addEventListener('pointermove', this.onPointerMove, true);
    host.addEventListener('pointerup', this.onPointerUp, true);
    host.addEventListener('pointercancel', this.onPointerCancel, true);
    host.addEventListener('dblclick', this.onDoubleClick, true);
    deps.canvas.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  get active(): boolean {
    return this.view !== null;
  }

  /**
   * Shows a view (or none): poses every component body, restores bodies
   * that are no longer posed, and redraws the glyphs. Call it whenever the
   * view model or the drawn body objects change.
   */
  setView(next: AssemblyViewModel | null): void {
    const wasActive = this.view !== null;
    // At rest (View, Tweak) the parts stand at their saved pose, and
    // everything else is as with no view at all.
    const view = next?.atRest ? null : next;
    this.view = view;
    this.pose = next;
    if (view && !wasActive) this.deps.clearHover();
    // Leaving Assemble already dropped every transient value.
    if (!view) this.endGesture(false);
    const changed = this.applyPoses();
    const target = getAssemblyRuntime().jointTool?.pickComponentId;
    if (view && target) {
      const bodyId = view.renderBodyByComponent.get(target);
      if (!bodyId || !this.deps.objectsByBodyId.get(bodyId)?.visible)
        assemblyRuntime.updateJointTool({ pickComponentId: null });
    }
    this.glyphs.setGlyphs(view?.glyphs ?? []);
    this.glyphs.group.visible = view !== null;
    if (!view) {
      this.glyphs.setMarker(null);
      this.deps.hud.hide(this.chip);
      if (wasActive) this.deps.canvas.style.cursor = '';
    } else if (!this.toolPicking()) {
      this.glyphs.setMarker(null);
      if (!this.press) this.hideChip();
    }
    const rehover = this.cancelHover;
    if (!view || changed) this.cancelHover = null;
    if (view && changed && rehover && !this.press) this.hover(rehover);
    if (changed) this.deps.refreshShadowMap();
    this.follow?.setView(view);
    this.deps.requestRender();
  }

  /**
   * Each visible part by the id it is drawn and posed under
   * (`renderBodyByComponent`): a part sharing its source with another, or
   * drawn as its own row body (#2808), has its own, so a capture poses
   * each part rather than one of them twice.
   */
  visibleComponentBodies(): Map<string, BodyId> {
    const bodies = new Map<string, BodyId>();
    for (const [id, body] of this.pose?.renderBodyByComponent ?? []) {
      if (body && this.deps.objectsByBodyId.get(body)?.visible)
        bodies.set(id, body);
    }
    return bodies;
  }

  /**
   * The column-major pose a body is drawn at, for what reads the model where
   * it was modelled (a comment's pin, a box select over the meshes).
   */
  poseOf(bodyId: string): readonly number[] | undefined {
    return this.pose?.matrices.get(bodyId as BodyId);
  }

  /** The model's body a drawn one shows: its own, or a copy's source. */
  modelBodyOf(bodyId: string): BodyId {
    return pickedAssemblyBody(this.pose, bodyId as BodyId);
  }

  /** Whether a body at rest is a further occurrence, unknown to the model. */
  drawsCopy(bodyId: string): boolean {
    return this.modelBodyOf(bodyId) !== bodyId;
  }

  /** Per drawn frame, before rendering: keeps the glyphs screen-sized. */
  beforeRender(): void {
    if (this.view) this.glyphs.scaleToScreen(this.deps.worldPerPixelAt);
  }

  dispose(): void {
    const { host } = this.deps;
    host.removeEventListener('pointerdown', this.onPointerDown, true);
    host.removeEventListener('pointermove', this.onPointerMove, true);
    host.removeEventListener('pointerup', this.onPointerUp, true);
    host.removeEventListener('pointercancel', this.onPointerCancel, true);
    host.removeEventListener('dblclick', this.onDoubleClick, true);
    this.deps.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    window.removeEventListener('keydown', this.onKeyDown, true);
    if (this.hoverFrame !== null) cancelAnimationFrame(this.hoverFrame);
    this.follow?.dispose();
    this.view = null;
    this.pose = null;
    this.applyPoses();
    this.deps.scene.remove(this.glyphs.group);
    this.glyphs.dispose();
  }

  // ── Posing ────────────────────────────────────────────────────────────

  /** True when any body's drawn pose changed. */
  private applyPoses(): boolean {
    const matrices = this.pose?.matrices;
    let changed = false;
    const next = new Set<string>();
    for (const [bodyId, object] of this.deps.objectsByBodyId) {
      const matrix = matrices?.get(bodyId as BodyId);
      if (matrix) {
        next.add(bodyId);
        const elements = object.matrix.elements;
        const same =
          !object.matrixAutoUpdate &&
          matrix.every((value, index) => elements[index] === value);
        if (same) continue;
        object.matrixAutoUpdate = false;
        object.matrix.fromArray(matrix);
        object.matrixWorldNeedsUpdate = true;
        object.updateMatrixWorld(true);
        changed = true;
      } else if (this.posed.has(bodyId) || !object.matrixAutoUpdate) {
        object.matrixAutoUpdate = true;
        object.updateMatrix();
        object.updateMatrixWorld(true);
        changed = true;
      }
    }
    this.posed = next;
    return changed;
  }

  // ── Pointer ───────────────────────────────────────────────────────────

  private toolPicking(): boolean {
    const step = getAssemblyRuntime().jointTool?.step;
    return step === 'child' || step === 'parent';
  }

  private canvasPoint(event: PointerEvent | MouseEvent) {
    const rect = this.deps.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      width: rect.width,
      height: rect.height
    };
  }

  private glyphAt(event: PointerEvent | MouseEvent): string | null {
    const p = this.canvasPoint(event);
    return this.glyphs.pick(p.x, p.y, this.deps.camera(), p.width, p.height);
  }

  /** The component under the pointer, with the world hit. */
  private componentAt(
    event: PointerEvent | MouseEvent,
    onlyComponentId?: string | null
  ): {
    componentId: string;
    bodyId: string;
    candidate: PickCandidate;
  } | null {
    const view = this.view;
    if (!view) return null;
    const onlyBodyId = onlyComponentId
      ? view.renderBodyByComponent.get(onlyComponentId)
      : undefined;
    if (onlyComponentId && !onlyBodyId) return null;
    const candidate = this.deps.picker.pick(event, onlyBodyId);
    const bodyId = candidate?.selection?.bodyId;
    if (!candidate || !bodyId) return null;
    const componentId = view.componentByBody.get(bodyId);
    return componentId ? { componentId, bodyId, candidate } : null;
  }

  private showChip(
    event: { clientX: number; clientY: number },
    text: string,
    warning = false
  ) {
    this.chip.textContent = text;
    this.chip.style.setProperty(
      '--gizmo-axis-color',
      warning ? WARNING_CSS : ACCENT_CSS
    );
    this.chip.classList.toggle(
      'is-active',
      this.drag !== null || this.explodeDrag !== null
    );
    this.deps.hud.showAtPointer(this.chip, event, 16, -12);
  }

  private hideChip() {
    this.deps.hud.hide(this.chip);
    this.chip.classList.remove('is-active');
  }

  private setCursor(cursor: string) {
    if (this.deps.canvas.style.cursor !== cursor)
      this.deps.canvas.style.cursor = cursor;
  }

  private onPointerDown = (event: PointerEvent): void => {
    const view = this.view;
    if (!view || event.target !== this.deps.canvas) return;
    // Right and middle drags navigate; Shift+left orbits.
    if (event.button !== 0 || event.shiftKey) return;
    event.stopPropagation();
    event.preventDefault();
    // The canvas's own press does this (ModelViewer), and never hears of
    // this one: a glide went on under the finger, and the part with it.
    this.deps.cancelCameraTween();
    this.hideChip();
    this.cancelHover = null;
    const tool = getAssemblyRuntime().jointTool;
    if (tool) {
      if (tool.step !== 'review') this.pickFrame(event);
      return;
    }
    const jointId = this.glyphAt(event);
    if (jointId) {
      assemblyRuntime.selectJoint(jointId);
      return;
    }
    const hit = this.componentAt(event);
    if (hit && (event.ctrlKey || event.metaKey)) {
      assemblyRuntime.selectComponent(hit.componentId, true);
      return;
    }
    this.deps.picker.setRayFromEvent(event);
    this.press = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      componentId: hit?.componentId ?? null,
      grabPoint: hit ? vec(hit.candidate.hit.point) : null,
      ray: this.deps.picker.raycaster.ray.clone(),
      blocked: false
    };
    this.pressEvent = event;
    if (hit) assemblyRuntime.selectComponent(hit.componentId);
    try {
      this.deps.canvas.setPointerCapture(event.pointerId);
    } catch {
      // A synthetic or already-released pointer cannot be captured.
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    const view = this.view;
    if (!view) return;
    const press = this.press;
    if (press && event.pointerId === press.pointerId) {
      event.stopPropagation();
      event.preventDefault();
      this.pressEvent = event;
      if (!this.drag && !this.explodeDrag && !press.blocked) {
        const travel = Math.hypot(
          event.clientX - press.startX,
          event.clientY - press.startY
        );
        if (travel < DRAG_THRESHOLD_PX || !press.componentId) return;
        if (view.exploded) this.beginExplodeDrag(press, event);
        else this.beginDrag(press);
      }
      if (this.explodeDrag) this.continueExplodeDrag(event);
      else if (this.drag) this.continueDrag(event);
      else if (press.blocked && press.componentId)
        this.showChip(
          event,
          blockedHint(view, press.componentId, press.blocked),
          true
        );
      return;
    }
    // A button still held after Escape: the restored pose re-hovers here.
    if (this.cancelHover && event.target === this.deps.canvas)
      this.cancelHover = event;
    // Hover with no button: Build's preselection stays out of Assemble.
    if (event.buttons !== 0 || event.target !== this.deps.canvas) return;
    event.stopPropagation();
    this.cancelHover = null;
    this.hoverEvent = event;
    if (this.hoverFrame === null)
      this.hoverFrame = requestAnimationFrame(() => {
        this.hoverFrame = null;
        const pending = this.hoverEvent;
        this.hoverEvent = null;
        if (pending && this.view) this.hover(pending);
      });
  };

  private onPointerUp = (event: PointerEvent): void => {
    const press = this.press;
    if (!press || event.pointerId !== press.pointerId) {
      // A primary click over the canvas belongs to Assemble even when the
      // press found nothing to hold.
      if (
        this.view &&
        event.button === 0 &&
        !event.shiftKey &&
        event.target === this.deps.canvas
      )
        event.stopPropagation();
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const explodeDrag = this.explodeDrag;
    if (explodeDrag) {
      const moved =
        explodeDrag.last !== null &&
        Math.abs(explodeDrag.last.distance) > 1e-12;
      if (moved) assemblyRuntime.commitExplodeOverrides();
      else assemblyRuntime.clearExplodeOverrides();
    }
    const drag = this.drag;
    if (drag) {
      const moved =
        drag.last !== null &&
        Math.abs(drag.last.value - drag.startValue) > 1e-12;
      if (moved) assemblyRuntime.commitOverrides();
      else this.restoreDrag(drag);
    } else if (!press.componentId && !press.blocked) {
      // A click on empty space (or a body outside the assembly) clears.
      assemblyRuntime.selectComponent(null);
      assemblyRuntime.selectJoint(null);
    }
    this.endGesture(false);
    this.hover(event);
  };

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.press && event.pointerId === this.press.pointerId) {
      event.stopPropagation();
      this.endGesture(true);
    }
  };

  private onPointerLeave = (): void => {
    if (!this.view || this.press) return;
    this.hoverEvent = null;
    this.cancelHover = null;
    this.glyphs.setMarker(null);
    this.hideChip();
    this.deps.requestRender();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || (!this.drag && !this.explodeDrag)) return;
    event.stopPropagation();
    event.preventDefault();
    this.endGesture(true);
  };

  private onDoubleClick = (event: MouseEvent): void => {
    // Double-click on a part would select it as a Build body; empty space
    // still frames the view.
    if (!this.view || event.target !== this.deps.canvas) return;
    if (this.componentAt(event) || this.glyphAt(event)) event.stopPropagation();
  };

  /**
   * Ends a press or drag; `cancel` puts a dragged joint back and, since no
   * release or move follows to do it (#2319), swaps the grabbing cursor for
   * what the pointer now hovers, again once the restored pose is drawn.
   */
  private endGesture(cancel: boolean) {
    const at = this.pressEvent;
    const drag = this.drag;
    if (drag && cancel) this.restoreDrag(drag);
    if (this.explodeDrag && cancel) assemblyRuntime.clearExplodeOverrides();
    if (this.press) {
      try {
        if (this.deps.canvas.hasPointerCapture(this.press.pointerId))
          this.deps.canvas.releasePointerCapture(this.press.pointerId);
      } catch {
        // Already released.
      }
    }
    this.press = null;
    this.pressEvent = null;
    this.drag = null;
    this.explodeDrag = null;
    this.hideChip();
    if (cancel && this.view) {
      this.cancelHover = at;
      if (at) this.hover(at);
      else this.setCursor('');
    }
  }

  /**
   * Puts the edit values, and who drives, back as they were before the
   * drag. Never from what is shown now: that may be a player preview,
   * which restoring would turn into edit values a later commit saves.
   */
  private restoreDrag(drag: Drag) {
    assemblyRuntime.setOverrides(
      drag.previousOverrides,
      drag.previousDrivers,
      drag.previousMoved,
      drag.previousNotice
    );
  }

  private beginDrag(press: Press) {
    const view = this.view;
    if (!view || !press.componentId || !press.grabPoint) return;
    // Motion playing owns the values; a drag takes them over from rest. So
    // does the player's preview, which is never saved (AS06). Both stop
    // only once a drag has started: a press the drag refuses leaves them,
    // and the pose they show, as they were (#3012).
    const runtime = getAssemblyRuntime();
    const stopping = runtime.playback !== null || runtime.previewId !== null;
    // With a study open the drag is keyed at the playhead, so it builds on
    // the pose the study shows there (its loops closed), as the joint's
    // slider does: from rest it would key the joint's other motions back
    // to their saved values, and read a ball turn's axis where the user
    // never saw it (#3034).
    // Only where the release is keyed: a study selected with no timeline
    // to key it would have its pose saved as the rest pose.
    const study =
      runtime.selectedStudyId && studyKeysPose()
        ? view.set.studies.find((s) => s.id === runtime.selectedStudyId)
        : undefined;
    const studyPose =
      stopping && study
        ? loopStudyPose(
            view.set,
            study,
            Math.min(runtime.studyTimeS, study.durationS)
          )
        : null;
    // The drag builds on the edit layer only, never on a preview's pose;
    // stopping clears that layer, so a drag that stops starts from rest,
    // or from the open study's pose.
    const editOverrides: ReadonlyMap<string, readonly number[]> = stopping
      ? (studyPose?.overrides ?? new Map())
      : runtime.editOverrides;
    const editDrivers = stopping
      ? (studyPose?.drivers ?? [])
      : runtime.editDrivers;
    const moved = stopping ? [] : runtime.moved;
    const notice = stopping ? (studyPose?.notice ?? null) : runtime.loopNotice;
    const solution = solveAssembly(
      view.set,
      editOverrides,
      editDrivers,
      view.staleComponents
    );
    // #2379: a ball drags the turn its details chose.
    const spec = dragSpecFor(
      view.set,
      solution,
      press.componentId,
      runtime.dragDofs
    );
    const joint = spec
      ? view.set.joints.find((j) => j.id === spec.jointId)
      : null;
    if (!spec || !joint) {
      press.blocked = 'joint';
      return;
    }
    // AS09: in a closed loop only a joint on a fixed axis drags (the axis
    // the drag reads stays still while the loop moves); a follower's value
    // is set by name in its details.
    const below = [...solution.links].find(
      ([, link]) => link.jointId === joint.id
    );
    const upstreamId = below
      ? below[1].forward
        ? joint.parent.componentId
        : joint.child.componentId
      : null;
    if (
      upstreamId &&
      !loopDragAnchored(
        view.set,
        joint.id,
        upstreamId,
        view.loops,
        view.staleComponents
      )
    ) {
      press.blocked = 'joint';
      return;
    }
    const session = beginAssemblyDrag(
      spec,
      {
        kind: joint.kind,
        values: solution.values.get(joint.id) ?? joint.values
      },
      press.ray,
      press.grabPoint
    );
    if (!session) {
      press.blocked = 'view';
      return;
    }
    if (studyPose && runtime.playback?.kind === 'study')
      // Paused where it shows, as a slider step pauses it (#2985): the
      // timeline then keeps the drag shown until its release keys it.
      assemblyRuntime.pauseStudyForEdit(
        studyPose.overrides,
        studyPose.drivers,
        studyPose.notice
      );
    else if (stopping) {
      assemblyRuntime.stop();
      if (studyPose)
        assemblyRuntime.setOverrides(
          studyPose.overrides,
          studyPose.drivers,
          [],
          studyPose.notice
        );
    }
    this.drag = {
      pointerId: press.pointerId,
      jointId: joint.id,
      unit: spec.unit,
      label: viewDragDofChoices(joint.kind)
        ? dofLabel(joint.kind, spec.dof)
        : null,
      session,
      startValue: spec.startValue,
      previousOverrides: editOverrides,
      previousDrivers: editDrivers,
      previousMoved: moved,
      previousNotice: notice,
      last: null
    };
    this.glyphs.setMarker(null);
    this.setCursor('grabbing');
  }

  private continueDrag(event: PointerEvent) {
    const drag = this.drag;
    if (!drag) return;
    this.deps.picker.setRayFromEvent(event);
    const reading = readAssemblyDrag(
      drag.session,
      this.deps.picker.raycaster.ray,
      event.shiftKey ? 0 : dragStep(drag.unit, this.view)
    );
    if (reading) {
      const previous = drag.last;
      drag.last = reading;
      // AS09: a closed loop moves with the joint, or holds its last
      // closed pose (a gesture is never refused outright).
      if (!previous || previous.value !== reading.value)
        assemblyRuntime.setOverride(
          drag.jointId,
          reading.values,
          drag.session.spec.dof
        );
    }
    const shown = drag.last;
    if (shown) {
      // AS09: a closed loop may hold short of the pointer; show where it is.
      const runtime = getAssemblyRuntime();
      const held = runtime.loopNotice
        ? (runtime.editOverrides.get(drag.jointId)?.[drag.session.spec.dof] ??
          drag.startValue)
        : undefined;
      this.showChip(
        event,
        (drag.label ? `${drag.label} ` : '') +
          formatAssemblyDragValue(
            held ?? shown.value,
            drag.unit,
            held !== undefined ? null : shown.atLimit,
            this.view?.lengthUnit
          ) +
          (held !== undefined ? ' · stopped' : ''),
        shown.atLimit !== null || held !== undefined
      );
    }
  }

  /**
   * AS03: in the exploded view a part slides along the world axis that
   * best matches the pointer's first travel; any part can be pulled out,
   * grounded or not, and its joints are left as they are.
   */
  private beginExplodeDrag(press: Press, event: PointerEvent) {
    const view = this.view;
    if (!view || !press.componentId || !press.grabPoint) return;
    const p = this.canvasPoint(event);
    const grab = press.grabPoint;
    const session = beginExplodeDrag(
      grab,
      this.deps.camera(),
      { width: p.width, height: p.height },
      this.deps.worldPerPixelAt,
      { dx: event.clientX - press.startX, dy: event.clientY - press.startY },
      view.explodeOffsets.get(press.componentId) ?? { x: 0, y: 0, z: 0 }
    );
    if (!session) {
      press.blocked = 'joint';
      return;
    }
    this.explodeDrag = {
      pointerId: press.pointerId,
      componentId: press.componentId,
      session,
      startX: press.startX,
      startY: press.startY,
      last: null
    };
    this.setCursor('grabbing');
  }

  private continueExplodeDrag(event: PointerEvent) {
    const drag = this.explodeDrag;
    if (!drag) return;
    const reading = readExplodeDrag(
      drag.session,
      event.clientX - drag.startX,
      event.clientY - drag.startY,
      assemblyLengthScale(this.view?.lengthUnit).step,
      event.shiftKey
    );
    const previous = drag.last;
    drag.last = reading;
    if (!previous || previous.distance !== reading.distance)
      assemblyRuntime.setExplodeOverride(drag.componentId, reading.offset);
    this.showChip(
      event,
      formatExplodeDragValue(
        drag.session.axis,
        reading.distance,
        this.view?.lengthUnit
      )
    );
  }

  // ── Hover and frame picking ───────────────────────────────────────────

  private hover(event: PointerEvent) {
    const view = this.view;
    if (!view || this.drag || this.explodeDrag || this.press) return;
    if (this.toolPicking()) {
      const found = this.framePickAt(event);
      if (found) {
        const pose = view.solution.poses.get(found.componentId);
        this.glyphs.setMarker(
          pose ? frameInWorld(pose, found.pick.frame) : null,
          found.pick.source.kind
        );
        this.showChip(event, found.pick.source.label);
        this.setCursor('crosshair');
      } else {
        this.glyphs.setMarker(null);
        this.hideChip();
        this.setCursor('');
      }
      this.deps.requestRender();
      return;
    }
    if (getAssemblyRuntime().jointTool) {
      this.setCursor('');
      return;
    }
    if (this.glyphAt(event)) {
      this.setCursor('pointer');
      return;
    }
    const hit = this.componentAt(event);
    if (!hit) {
      this.setCursor('');
      return;
    }
    const draggable =
      view.exploded ||
      dragSpecFor(
        view.set,
        view.solution,
        hit.componentId,
        getAssemblyRuntime().dragDofs
      ) !== null;
    this.setCursor(draggable ? 'grab' : 'pointer');
  }

  private pickFrame(event: PointerEvent) {
    const found = this.framePickAt(event);
    if (!found) return;
    assemblyRuntime.pickJointFrame({
      componentId: found.componentId,
      bodyId:
        this.view?.bodyByComponent.get(found.componentId) ??
        (found.bodyId as BodyId),
      frame: found.pick.frame,
      source: found.pick.source
    });
    this.glyphs.setMarker(null);
    this.hideChip();
    this.deps.requestRender();
  }

  /**
   * The joint frame under the pointer, in its component's modelled
   * coordinates: the world hit is taken back through the component's pose
   * before the exact topology is read.
   */
  private framePickAt(event: PointerEvent): {
    componentId: string;
    bodyId: string;
    pick: FramePickResult;
  } | null {
    const view = this.view;
    const tool = getAssemblyRuntime().jointTool;
    if (!view || !tool) return null;
    const hit = this.componentAt(event, tool.pickComponentId);
    if (!hit) return null;
    // The moving end and the target must be different components.
    if (tool.step === 'parent' && tool.child?.componentId === hit.componentId)
      return null;
    const pose = view.solution.poses.get(hit.componentId);
    if (!pose) return null;
    const toLocal = invertTransform(pose);
    const { candidate } = hit;
    const onLine = (candidate.hit as { pointOnLine?: THREE.Vector3 })
      .pointOnLine;
    const worldPoint = onLine ?? candidate.hit.point;
    const point = transformPoint(toLocal, vec(worldPoint));
    const body = this.deps.bodies().find((b) => b.bodyId === hit.bodyId);
    let normal: Vector3 | undefined;
    if (candidate.kind === 'face' && body) {
      // The body mesh is uploaded in modelled coordinates, so its triangle
      // normal is already local.
      const triangle =
        typeof candidate.hit.faceIndex === 'number'
          ? normalForTriangle(body, candidate.hit.faceIndex)
          : null;
      if (triangle) normal = vec(triangle);
    }
    if (!normal && candidate.faceNormal) {
      const world = candidate.faceNormal
        .clone()
        .transformDirection(candidate.hit.object.matrixWorld);
      normal = rotateVector(toLocal.q, vec(world));
    }
    const selection = candidate.selection;
    const kind =
      selection?.kind === 'face' || selection?.kind === 'edge'
        ? selection.kind
        : 'body';
    const snapTolerance =
      this.deps.worldPerPixelAt(worldPoint) * SNAP_RADIUS_PX;
    const pick = deriveJointFrame(
      body?.topology,
      {
        kind,
        ...(selection?.topologyId ? { topologyId: selection.topologyId } : {}),
        point,
        ...(normal ? { normal } : {})
      },
      { snapTolerance }
    );
    return pick
      ? { componentId: hit.componentId, bodyId: hit.bodyId, pick }
      : null;
  }
}
