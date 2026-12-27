import type { ExtrudeChoice } from '../extrudeInference';
import type {
  BlendRefusalAdvice,
  ParamValue,
  BoundaryProvenance,
  SketchPlaneRef,
  SketchProjectionMode,
  TextAlign,
  TextFontStyle,
  TopologySelection
} from '@openzcad/shared';
import {
  preferredCapability,
  selectionCapabilities,
  type FaceCapabilityTarget,
  type SelectionActionId
} from './capabilities';
import { activeKeymap, keyHint } from '../keymap';
import type { DimensionMode } from '../keypad';

/**
 * The selection-first interaction machine.
 *
 * Per-frame drag values stay in the viewport's imperative layer. The reducer
 * owns semantic lifecycle only, including exact validation and recoverable
 * failure.
 */

export interface FaceTarget extends FaceCapabilityTarget {
  bodyId: string;
  topologyId: string;
  /** World-space click point captured at selection. */
  point: [number, number, number];
  /** Outward face normal at the click point. */
  normal: [number, number, number];
  /** Frozen exact face center used to re-resolve planar preview topology. */
  surfaceCenter?: [number, number, number];
  /** Fixed world-space axis snapshot for a cylindrical radius gesture. */
  axisStart?: [number, number, number];
  axisEnd?: [number, number, number];
  axialLength?: number;
  radialDirection?: [number, number, number];
  /**
   * A picked fillet's arrow, off the corner it rounds
   * (`blendPullPlacement`). Absent, it stands on the pick along
   * `radialDirection`.
   */
  blendPull?: {
    origin: [number, number, number];
    direction: [number, number, number];
    reach: number;
  };
  concavity?: 'hole' | 'boss';
  /** Semantic exact-surface role needed to choose the matching edit op. */
  featureType?: 'through-hole' | 'blend';
  diameter?: number;
  /** Latest replayable edit that owns an imported blend band. */
  directEditFeatureId?: string;
  /** Local band edit on native geometry, rather than its generating Fillet. */
  nativeBlendDirectEdit?: boolean;
  /**
   * The one-sided extrude whose far cap this face is. Its drags edit that
   * feature's distance, and the card says Extrude rather than Offset Face:
   * this is how an extrude stays open after it lands.
   */
  extrudeFeatureId?: string;
  /** The source box whose dimension this gesture must continue to edit. */
  resizeBodyFeatureId?: string;
  /** Explicit local extrusion instead of the default source-body resize. */
  localFaceOffset?: boolean;
  /**
   * The other faces of a picked face set that move with this one (M07): set
   * only by the face set's Offset verb, which arms the one shared handle on
   * the last-picked face. The offset is then a single `offset-faces` edit of
   * every face together, never a primitive resize or a one-face move.
   */
  offsetFaceSet?: OffsetFaceSetMember[];
  /**
   * The face this one is, moved: set only when a committed face offset
   * re-selects the face it moved (which renumbers it), so what the chip was
   * switched to on that face carries over to it, and to no other face.
   */
  movedFrom?: string;
  blendSurfaceClass?: 'torus' | 'cylinder';
  blendCenter?: [number, number, number];
  blendAxis?: [number, number, number];
}

/** A face of a picked face set, as the face set's Offset carries it. */
export interface OffsetFaceSetMember {
  topologyId: string;
  hash: number;
}

/** The faces a face target's set offset names, as a key fragment. */
function offsetFaceSetKey(target: FaceTarget): string {
  return target.offsetFaceSet
    ? target.offsetFaceSet.map((face) => face.topologyId).join(',')
    : '';
}

export interface RegionTarget {
  sketchId: string;
  regionFingerprint: number;
  samplePoint: { x: number; y: number };
  area: number;
  /**
   * Entities whose curves bound this region. Carried so the drag-to-extrude
   * path can store an entity-wide reference for text regions — a fingerprint
   * reference to a glyph breaks the moment the string is edited, which is
   * exactly the edit text exists to support.
   */
  sourceEntityIds: string[];
  sourceBoundaryLoops?: BoundaryProvenance;
}

export type SketchToolId =
  | 'select'
  | 'line'
  | 'arc'
  | 'circle'
  | 'rectangle'
  | 'polygon'
  | 'ellipse'
  | 'spline'
  | 'text'
  /** I01: pick model edges or faces to project into the sketch. */
  | 'project'
  /** I01: a straight slot from its two end centres and a radius. */
  | 'slot'
  /** I01: a sketch point. */
  | 'point';

/**
 * The curve slot's types (I01): the Ellipse tool draws a full ellipse or an
 * elliptical arc, the Spline tool a fit or a control-point spline.
 */
export type SketchCurveMode =
  'ellipse' | 'elliptical-arc' | 'fit-spline' | 'control-spline';

/** The curve types in the order the rail's strip shows them. */
export const SKETCH_CURVE_MODES: readonly SketchCurveMode[] = [
  'ellipse',
  'elliptical-arc',
  'fit-spline',
  'control-spline'
];

/** Which tool draws a curve type. */
export function sketchCurveModeTool(
  mode: SketchCurveMode
): 'ellipse' | 'spline' {
  return mode === 'ellipse' || mode === 'elliptical-arc' ? 'ellipse' : 'spline';
}

/**
 * The curve type a tool draws: the session's when it belongs to that tool,
 * otherwise the tool's first type. The key pressed again steps between a
 * tool's two types.
 */
export function sketchCurveModeFor(
  tool: 'ellipse' | 'spline',
  mode: SketchCurveMode | undefined
): SketchCurveMode {
  if (mode && sketchCurveModeTool(mode) === tool) {
    return mode;
  }
  return tool === 'ellipse' ? 'ellipse' : 'fit-spline';
}

/** The other type of the same tool. */
export function nextSketchCurveMode(mode: SketchCurveMode): SketchCurveMode {
  switch (mode) {
    case 'ellipse':
      return 'elliptical-arc';
    case 'elliptical-arc':
      return 'ellipse';
    case 'fit-spline':
      return 'control-spline';
    case 'control-spline':
      return 'fit-spline';
  }
}

/** How the Rectangle tool places its shape (S04: drawn as held lines). */
export type SketchRectangleMode = 'corner' | 'center' | 'three-point';

/** The rectangle types in the order the rail's strip shows them and R cycles. */
export const SKETCH_RECTANGLE_MODES: readonly SketchRectangleMode[] = [
  'corner',
  'center',
  'three-point'
];

/** The type after `mode` in the strip's order, wrapping round. */
export function nextSketchRectangleMode(
  mode: SketchRectangleMode
): SketchRectangleMode {
  const index = SKETCH_RECTANGLE_MODES.indexOf(mode);
  return SKETCH_RECTANGLE_MODES[(index + 1) % SKETCH_RECTANGLE_MODES.length]!;
}

/** The polygon tool's starting side count: a hexagon. */
export const DEFAULT_SKETCH_POLYGON_SIDES = 6;

/** Construction method used by the shared Circle tool. */
export type SketchCircleMode =
  'center-radius' | 'two-point-diameter' | 'three-point';

/** The circle types in the order the rail's strip shows them and C cycles. */
export const SKETCH_CIRCLE_MODES: readonly SketchCircleMode[] = [
  'center-radius',
  'two-point-diameter',
  'three-point'
];

/** The type after `mode` in the strip's order, wrapping round. */
export function nextSketchCircleMode(mode: SketchCircleMode): SketchCircleMode {
  const index = SKETCH_CIRCLE_MODES.indexOf(mode);
  return SKETCH_CIRCLE_MODES[(index + 1) % SKETCH_CIRCLE_MODES.length]!;
}

/** Constraint tools exposed by the sketch rail. */
export type SketchConstraintToolKind =
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'equal'
  | 'tangent'
  | 'concentric'
  | 'coincident'
  | 'midpoint'
  | 'radius'
  | 'distance'
  | 'angle'
  | 'symmetric'
  | 'point-on-object'
  | 'lock'
  | 'disconnect';

/** Modify tools exposed by the sketch rail. */
export type SketchEditToolKind =
  | 'fillet'
  | 'chamfer'
  | 'offset'
  | 'trim'
  | 'extend'
  | 'mirror'
  | 'linear-pattern'
  | 'circular-pattern';

export type SketchConstraintPick =
  | { kind: 'object'; objectId: string }
  | { kind: 'point'; objectId: string; point: 'start' | 'end' | 'center' };

/** An armed constraint tool collecting viewport picks. */
export interface PendingSketchConstraint {
  kind: SketchConstraintToolKind;
  picks: SketchConstraintPick[];
}

/**
 * An armed modify tool collecting entity picks. The modify tools take whole
 * entities rather than snap points: a fillet replaces the corner between two
 * lines, so what it needs is the lines, not one of their ends.
 */
export interface PendingSketchEdit {
  kind: SketchEditToolKind;
  picks: string[];
  /**
   * Mirror or a pattern armed over a selection: these entities are the
   * sources, so the one pick left is the axis, the direction line or the
   * pivot. Absent for the pick-the-source flow.
   */
  sources?: readonly string[];
}

/** How the Offset tool closes the corner where two offsets part. */
export type SketchOffsetJoin = 'miter' | 'round';

/**
 * The Offset tool's settings: the corner join, and whether a pick offsets
 * the whole run of joined curves or only the picked one.
 */
export interface SketchOffsetOptions {
  join: SketchOffsetJoin;
  chain: boolean;
}

/**
 * What a linear pattern's typed distance means: the step between neighbouring
 * instances, or the extent from the source to the last instance.
 */
export type SketchPatternSpacing = 'spacing' | 'extent';

/**
 * How a circular pattern places each instance: turned with the pattern, or
 * kept in the source's orientation and only carried round the pivot.
 */
export type SketchPatternOrientation = 'rotate' | 'uniform';

/**
 * The modify tools' settings that outlive one arming: Offset's corner join
 * and chain, and the patterns' spacing and orientation. Absent pattern
 * settings are a step spacing and rotated instances, as before they existed.
 */
export interface SketchModifyOptions extends SketchOffsetOptions {
  patternSpacing?: SketchPatternSpacing;
  patternOrientation?: SketchPatternOrientation;
}

/**
 * How a selected sketch object is being dragged: `translate` by its grab
 * point (circle, rectangle and polygon centre, text baseline origin, or any
 * point on a line or arc), `rotate` by the ring around a text origin.
 */
export type SketchMoveHandle = 'translate' | 'rotate';

/**
 * A drag-move of the selected sketch object. Only the lifecycle lives here;
 * the per-frame position stays in the viewport so a drag costs no React
 * render, exactly like the direct-edit handles.
 */
export interface SketchMoveSession {
  objectId: string;
  handle: SketchMoveHandle;
}

/**
 * What the text card holds while the text tool composes: everything a text
 * object needs except where it goes. The string starts empty — the card is
 * typed into before anything is placed, so the document never carries a
 * placeholder the user then has to overwrite.
 */
export interface SketchTextDraft {
  text: string;
  fontFamily: string;
  fontStyle: TextFontStyle;
  /** Em size: the layout scales the face by `size / unitsPerEm`. */
  size: ParamValue;
  align: TextAlign;
  /**
   * Where a text started from a face pick goes: the picked point in the
   * plane's coordinates. The outline stays on it while the pointer travels
   * to the card, and Place puts the text there; a click on the plane still
   * places it where clicked. Absent, the outline follows the pointer.
   */
  anchor?: { x: number; y: number };
}

/**
 * A fresh, empty draft in the default face (Open Sans) at em size 10. With
 * an anchor (text started from a face pick) the word is centred on it, so it
 * grows evenly about the point that was picked.
 */
export function newSketchTextDraft(anchor?: {
  x: number;
  y: number;
}): SketchTextDraft {
  return {
    text: '',
    fontFamily: 'open-sans',
    fontStyle: 'regular',
    size: 10,
    align: anchor ? 'center' : 'left',
    ...(anchor ? { anchor } : {})
  };
}

export interface SketchSessionState {
  /** Null until the first entity commit creates the sketch node. */
  sketchId: string | null;
  plane: SketchPlaneRef;
  tool: SketchToolId;
  circleMode: SketchCircleMode;
  /** The Rectangle tool's type; absent is `corner`. */
  rectangleMode?: SketchRectangleMode;
  /** The Polygon tool's side count; absent is {@link DEFAULT_SKETCH_POLYGON_SIDES}. */
  polygonSides?: number;
  /** The curve slot's type (I01); read through `sketchCurveModeFor`. */
  curveMode?: SketchCurveMode;
  /** True while a drawing gesture (drag or line/arc chain) is in flight. */
  drawing: boolean;
  /** Stable document id of the entity selected for editing. */
  selectedObjectId: string | null;
  /**
   * The whole entity selection when several are picked (box, Shift or
   * Cmd/Ctrl-click). It always contains `selectedObjectId`, the primary;
   * read it through {@link sketchSelectedObjectIds}, which treats a list
   * that has lost its primary as stale and falls back to the primary alone.
   */
  selectedObjectIds?: readonly string[];
  /**
   * The relation picked from its viewport glyph; Delete removes it. It sits
   * beside the entity selection rather than replacing it, so a relation
   * picked from the selected entity's glyphs keeps that entity's glyphs up.
   * Absent is none.
   */
  selectedConstraintId?: string | null;
  /** Armed constraint tool, if any; picking routes here instead of select. */
  pendingConstraint: PendingSketchConstraint | null;
  /** Armed modify tool, if any; picking routes here instead of select. */
  pendingEdit: PendingSketchEdit | null;
  /** The modify tools' settings; absent is a mitered chain and step-spaced, rotated patterns. */
  modifyOptions?: SketchModifyOptions;
  /**
   * I01: whether the Project tool keeps what it projects linked to its edge
   * or copies it once; absent is linked.
   */
  projectMode?: SketchProjectionMode;
  /**
   * The selected object's drag-move, while the pointer holds it. Absent
   * otherwise; a release commits it and Escape cancels it, and neither
   * clears the selection.
   */
  moving?: SketchMoveSession;
  /**
   * The text card's pending object while the text tool composes. Nothing is
   * written to the document until a click places it; read it through
   * `composingTextDraft`, which ignores a draft left behind by another tool.
   */
  textDraft?: SketchTextDraft | null;
}

export type OperationPhase =
  'armed' | 'dragging' | 'exact-entry' | 'validating' | 'failed';

/**
 * A refusal, in the pieces a user can act on.
 *
 * The kernel's own sentence is the whole of what a rejection used to be, shown
 * as a red paragraph with nothing to do about it. Splitting it lets the cause
 * lead, the machinery wait behind a disclosure, and — where the refusal names
 * an existing feature — the way out be a button rather than a suggestion.
 */
export interface CommandDiagnostic {
  /** One plain sentence naming the cause. */
  message: string;
  /** Specific, structured validation copy to show without opening Why. */
  headline?: string;
  /** Kernel text, shown only on request. */
  detail?: string;
  /**
   * The existing feature whose rebuild refused, when the failure names one.
   * A new fillet that cannot be built beside an older one fails as the older
   * one, and that feature is where the user has to go.
   */
  culprit?: {
    featureId: string;
    featureName: string;
    /**
     * A later feature the edit only rebuilt, not the feature being edited or
     * created: its refusal is about what the change did to it.
     */
    dependent?: boolean;
  };
  /**
   * The exact kernel's own classification of the refusal, when the rebuild
   * recorded one. `message` is copy and may be reworded; this is the field a
   * card branches on to tell "the engine will not do this" from "the body
   * came back malformed".
   */
  category?: string;
  /**
   * The kernel's or adapter's refusal code, when the rebuild typed one:
   * `reference_missing` for a saved edge or face that no longer resolves.
   * Branch on this, never on `message`.
   */
  code?: string;
  /**
   * What the adapter's size ladder proved about a refused fillet or chamfer:
   * a size that builds, or that smaller ones failed too. The control's short
   * headline and its one-click remedy read this, never the sentence.
   */
  advice?: BlendRefusalAdvice;
  /**
   * Where the refusal begins, signed like the operation's value, when the
   * kernel named one: a face offset past which a neighbouring face would
   * collapse. The value itself refuses. The value chip shows it, and the
   * way out at release offers the nearest value inside it.
   */
  limit?: number;
}

export type RadiusPreviewStatus = 'unchecked' | 'checking' | 'built';

interface OperationLifecycle {
  /** Only a settled check for the radius under the hand earns an apply prompt. */
  radiusPreview?: RadiusPreviewStatus;
  phase: OperationPhase;
  /** Last submitted value, retained when exact validation fails. */
  lastValue: number | null;
  /**
   * Exact-kernel failure. Present in the failed phase, and while dragging
   * when the frame under the hand was refused (`preview-refused`): the
   * gesture keeps its phase, and releasing it there lands in `failed`.
   */
  error: CommandDiagnostic | null;
  /**
   * While dragging: the refusal the hand last met, kept once the hand has
   * left the refused value (`preview-left`) until a later value builds
   * (`drag-engage`). The value under the hand is unchecked meanwhile, so the
   * prompt keeps naming the refusal and says the release checks the value,
   * rather than promising an apply and flipping back when the next value is
   * refused too. Never read for anything a release does.
   */
  priorRefusal?: CommandDiagnostic;
  /**
   * While dragging a chained face set (`FaceTarget.offsetFaceSet`): the value
   * under the hand (`drag-hand`). Its coarse whole-chain preview can lag the
   * hand, so a held refusal may belong to an older value, and whether a
   * release parks it depends on the hand (`commitParksRefusal`).
   */
  handValue?: number;
  /**
   * The commit being checked, or refused, was the keypad's, not the hand's
   * (`validation-start`): refused, it leaves the committed model on screen
   * (`sizeHeldByHand`). Each check says its own source, so an open keypad
   * or a drag before it decides nothing; a drag, its release, or a refusal
   * outside a commit drops it.
   */
  typed?: boolean;
}

export type InteractionState =
  | { mode: 'idle'; boxSelectProfiles?: true }
  | ({
      mode: 'face';
      target: FaceTarget;
      op:
        | 'offset-face'
        | 'resize-cylinder-radius'
        | 'edit-fillet'
        | 'remove-face-feature';
    } & OperationLifecycle)
  | ({
      mode: 'edges';
      edges: TopologySelection[];
      op: 'fillet' | 'chamfer';
    } & OperationLifecycle)
  | ({
      mode: 'region';
      /**
       * The anchor: the region picked last, which a command that needs one
       * region (the default arrow, the form's sketch) reads. Always one of
       * `targets`.
       */
      target: RegionTarget;
      /**
       * Every selected region, in pick order. One drag extrudes them all by
       * the same value; each draws its own arrow.
       */
      targets: RegionTarget[];
      extrudeChoice?: ExtrudeChoice;
      /** An explicit Extrude launch gives sweeps to profiles. */
      boxSelectProfiles?: true;
    } & OperationLifecycle)
  | { mode: 'sketch'; session: SketchSessionState };

export type InteractionEvent =
  | { type: 'select-face'; target: FaceTarget }
  | { type: 'select-edge'; selection: TopologySelection; additive: boolean }
  | { type: 'pick-extrude-profiles' }
  | {
      type: 'select-region';
      target: RegionTarget;
      /**
       * Shift: add the pick to the regions already selected in the same
       * sketch, or remove it when it is already one of them — the rule faces
       * and edges follow. Plain: the pick replaces the selection.
       */
      additive?: boolean;
      /**
       * The regions this pick stands for, `target` among them. A glyph of a
       * text object is built with every other glyph of that object, so a
       * pick of one selects, arms and previews all of them; a plain region
       * stands for itself alone.
       */
      group?: RegionTarget[];
      boxSelectProfiles?: true;
    }
  | { type: 'set-extrude-choice'; choice: ExtrudeChoice }
  | { type: 'drag-engage' }
  /**
   * The hand took a face's offset or radius handle again while its release
   * was still validating. The host set that release aside first (it neither
   * commits nor reports a refusal), so the gesture resumes from the value it
   * was let go at, against the same target.
   */
  | { type: 'drag-retake' }
  | { type: 'drag-release' }
  | { type: 'radius-preview'; status: RadiusPreviewStatus }
  /**
   * The hand moved a chained face set's handle to `value` (see
   * `OperationLifecycle.handValue`). Ignored for anything else.
   */
  | { type: 'drag-hand'; value: number }
  /**
   * The hand left a refused value for one not yet checked. The refusal stops
   * being held (the chip and the release no longer answer to it) but stays
   * as the drag's `priorRefusal` until a value builds.
   */
  | { type: 'preview-left' }
  | { type: 'set-face-offset-mode'; local: boolean }
  | { type: 'set-edge-op'; op: 'fillet' | 'chamfer' }
  | { type: 'toggle-edge-op' }
  | { type: 'keypad-open' }
  | { type: 'keypad-close' }
  /** `typed`: the value came from the keypad, not the hand. */
  | { type: 'validation-start'; value: number; typed?: boolean }
  /** A commit's refusal keeps its check's source (`typed`). */
  | {
      type: 'validation-failed';
      diagnostic: CommandDiagnostic;
      value?: number;
    }
  /**
   * A live preview frame refused while the hand is still on the handle. The
   * gesture stays `dragging` — Escape and the held rail belong to the drag
   * until it is released — and the value chip turns to its warning. The
   * prompt keeps to the drag too, but says the release will not apply.
   * Outside a drag it is a `validation-failed`.
   */
  | {
      type: 'preview-refused';
      diagnostic: CommandDiagnostic;
      value: number;
    }
  | { type: 'recover' }
  /**
   * Brings back a failed edit the selection left: the operation, its value
   * and its refusal exactly as they were, so its card, Why and choices
   * return. Refused unless the machine is at rest (`interactionAtRest`),
   * and for anything but a failed operation.
   */
  | { type: 'reopen-refusal'; state: InteractionState }
  | { type: 'reset-value' }
  /** The check of the release under the hand was cancelled: it re-arms. */
  | { type: 'validation-cancelled' }
  | { type: 'enter-sketch'; plane: SketchPlaneRef; sketchId?: string }
  | {
      type: 'sketch-tool';
      tool: SketchToolId;
      /** Text only: a new draft pinned here (see `SketchTextDraft.anchor`). */
      textAnchor?: { x: number; y: number };
    }
  | { type: 'sketch-circle-mode'; mode: SketchCircleMode }
  | { type: 'sketch-rectangle-mode'; mode: SketchRectangleMode }
  | { type: 'sketch-polygon-sides'; sides: number }
  | { type: 'sketch-curve-mode'; mode: SketchCurveMode }
  | { type: 'sketch-created'; sketchId: string }
  | { type: 'sketch-drawing'; drawing: boolean }
  | {
      type: 'sketch-select-object';
      objectId: string | null;
      /** Shift or Cmd/Ctrl-click: add the entity, or drop it if held. */
      toggle?: boolean;
    }
  /** A box sweep: replace the selection, or add to it (`additive`). */
  | {
      type: 'sketch-select-objects';
      objectIds: readonly string[];
      additive?: boolean;
    }
  | { type: 'sketch-select-constraint'; constraintId: string | null }
  | {
      type: 'sketch-constraint-tool';
      kind: SketchConstraintToolKind | null;
    }
  | { type: 'sketch-constraint-pick'; pick: SketchConstraintPick }
  | { type: 'sketch-edit-tool'; kind: SketchEditToolKind | null }
  | { type: 'sketch-modify-options'; options: SketchModifyOptions }
  | { type: 'sketch-project-mode'; mode: SketchProjectionMode }
  | { type: 'sketch-edit-pick'; objectId: string }
  | {
      type: 'sketch-move-start';
      objectId: string;
      handle: SketchMoveHandle;
    }
  | { type: 'sketch-move-commit' }
  | { type: 'sketch-move-cancel' }
  | { type: 'sketch-text-draft'; patch: Partial<SketchTextDraft> }
  | { type: 'exit-sketch' }
  | { type: 'escape' }
  | { type: 'clear' }
  | { type: 'commit-complete' };

/**
 * Whether the event puts a sketch tool in hand, Select or the one already
 * armed included, and so ends a modify tool still asking for its value.
 * `sketch-edit-tool` without a kind only puts a tool down: a modify tool's
 * own picks end that way as its value opens.
 */
export function choosesSketchTool(event: InteractionEvent): boolean {
  switch (event.type) {
    case 'sketch-tool':
    case 'sketch-circle-mode':
    case 'sketch-rectangle-mode':
    case 'sketch-polygon-sides':
    case 'sketch-curve-mode':
    case 'sketch-project-mode':
      return true;
    case 'sketch-edit-tool':
    case 'sketch-constraint-tool':
      return event.kind !== null;
    default:
      return false;
  }
}

export const IDLE: InteractionState = { mode: 'idle' };

const ARMED: OperationLifecycle = {
  phase: 'armed',
  lastValue: null,
  error: null
};

/**
 * A drag's memory of the refusal it left and of the hand, dropped, with any
 * mark of a typed value (`typed`): the size is the hand's again.
 */
function withoutDragMemory<T extends OperationLifecycle>(state: T): T {
  const {
    priorRefusal: _prior,
    radiusPreview: _radius,
    handValue: _hand,
    typed: _typed,
    ...rest
  } = state;
  return rest as T;
}

function withoutPriorRefusal<T extends OperationLifecycle>(state: T): T {
  const { priorRefusal: _prior, ...rest } = state;
  return rest as T;
}

/**
 * Whether a command surface is showing this state's lifecycle. Callers use it
 * to decide who owns a diagnostic: a command that can display its own failure
 * must not also push it into the workspace status line.
 */
export function isOperationState(
  state: InteractionState
): state is Exclude<InteractionState, { mode: 'idle' } | { mode: 'sketch' }> {
  return state.mode !== 'idle' && state.mode !== 'sketch';
}

/**
 * What an operation acts on, independent of its phase or value: the same key
 * means the same face, edges or regions under the same command. A result that
 * arrives after the selection moved on belongs to the key it was asked for,
 * not to whatever is selected when it lands.
 */
export function operationSelectionKey(state: InteractionState): string | null {
  switch (state.mode) {
    case 'face':
      return JSON.stringify([
        state.mode,
        state.op,
        state.target.bodyId,
        state.target.topologyId,
        Boolean(state.target.localFaceOffset),
        offsetFaceSetKey(state.target)
      ]);
    case 'edges':
      return JSON.stringify([state.mode, state.op, state.edges]);
    case 'region':
      return JSON.stringify([
        state.mode,
        state.targets.map((target) => [
          target.sketchId,
          target.regionFingerprint
        ])
      ]);
    default:
      return null;
  }
}

/**
 * The text card's draft while the text tool is composing, else null. A draft
 * only means something under the text tool: leaving it by any route (a rail
 * tool, a constraint, a selection) ends the composition.
 */
export function composingTextDraft(
  state: InteractionState
): SketchTextDraft | null {
  return state.mode === 'sketch' && state.session.tool === 'text'
    ? (state.session.textDraft ?? null)
    : null;
}

/**
 * Whether the sketch's single-key shortcuts are held off: the tool letters
 * (V, L, A, C, R, T) and E, which starts an extrude and leaves the sketch.
 * While text is being composed a letter is text, not a command: before the
 * card has mounted (a cold chunk load) or with focus on one of its buttons, a
 * stray key would otherwise switch tools or exit the sketch and throw the
 * typed draft away. Escape and the rail are the explicit exits.
 */
/**
 * Every selected sketch entity, primary last. A list that no longer holds
 * the primary was left behind by a reducer that only knows the single
 * selection, so it reads as the primary alone.
 */
export function sketchSelectedObjectIds(
  session: Pick<SketchSessionState, 'selectedObjectId' | 'selectedObjectIds'>
): readonly string[] {
  const primary = session.selectedObjectId;
  if (!primary) {
    return [];
  }
  const all = session.selectedObjectIds;
  return all && all.length > 1 && all.includes(primary) ? all : [primary];
}

/** The session with `ids` selected; the last becomes the primary. */
function withSketchSelection(
  session: SketchSessionState,
  ids: readonly string[]
): SketchSessionState {
  const unique = [...new Set(ids)];
  const { selectedObjectIds: _previous, ...rest } = session;
  return {
    ...rest,
    selectedObjectId: unique.at(-1) ?? null,
    ...(unique.length > 1 ? { selectedObjectIds: unique } : {})
  };
}

export function sketchToolKeysSuspended(state: InteractionState): boolean {
  return composingTextDraft(state) !== null;
}

/**
 * Whether a relation or modify tool is armed and waiting for picks. Its
 * instruction on the status line ("Click a line to make it vertical.")
 * describes that wait, so it has to go when this turns false — Escape,
 * another tool, a second click on the armed one — or it reads as a
 * complaint about whatever the user does next.
 */
export function sketchPickArmed(state: InteractionState): boolean {
  return (
    state.mode === 'sketch' &&
    (state.session.pendingConstraint !== null ||
      state.session.pendingEdit !== null)
  );
}

/**
 * I01: whether an armed projection re-pick still holds. A re-pick replaces a
 * linked projection's source, so it lives only while Project is armed in
 * linked mode: leaving the tool, or stepping to Unlinked from the strip or
 * the project key, disarms it, and the next pick then does what the strip
 * shows.
 */
export function projectionRepickHolds(state: InteractionState): boolean {
  return (
    state.mode === 'sketch' &&
    state.session.tool === 'project' &&
    (state.session.projectMode ?? 'linked') === 'linked'
  );
}

/**
 * What the next Escape press does.
 *
 * Inside a sketch Escape climbs a ladder, innermost state first: the chain
 * being drawn, a pick sequence, the drawing tool, the entity selection, and
 * only then the sketch itself.
 *
 * Outside a sketch there is no ladder to count. One press from any direct
 * edit or command returns to nothing selected — a refused value, its preview
 * and its card go with it — so nobody has to learn how many presses reach a
 * clean workspace. Two inner rungs survive because they own the keyboard
 * while they are up: open exact entry closes first, and a drag still held by
 * the pointer is cancelled in place (the viewport takes that key before the
 * workspace sees it). A value being validated stays locked: the commit owns
 * the model until it answers, except a region extrude, which can be dropped.
 */
export function escapeTarget(
  state: InteractionState
):
  | 'close-keypad'
  | 'cancel-drag'
  | 'cancel-move'
  | 'end-drawing'
  | 'exit-drawing-tool'
  | 'cancel-constraint'
  | 'cancel-edit'
  | 'clear-sketch-selection'
  | 'clear-selection'
  | 'exit-sketch'
  | 'none' {
  if (state.mode === 'idle') {
    return state.boxSelectProfiles ? 'clear-selection' : 'none';
  }
  if (state.mode === 'sketch') {
    // A held object drag is the innermost rung of all: one press drops the
    // drag and keeps the object selected, like a held handle elsewhere.
    if (state.session.moving) {
      return 'cancel-move';
    }
    if (state.session.drawing) {
      return 'end-drawing';
    }
    // A pick sequence in flight is the innermost sketch state: Escape must
    // abandon it, never fall through and exit the sketch mid-pick.
    if (state.session.pendingConstraint) {
      return 'cancel-constraint';
    }
    if (state.session.pendingEdit) {
      return 'cancel-edit';
    }
    if (state.session.tool !== 'select') {
      return 'exit-drawing-tool';
    }
    return state.session.selectedObjectId || state.session.selectedConstraintId
      ? 'clear-sketch-selection'
      : 'exit-sketch';
  }
  if (state.phase === 'validating') {
    return state.mode === 'region' ? 'clear-selection' : 'none';
  }
  if (state.phase === 'exact-entry') {
    return 'close-keypad';
  }
  if (state.phase === 'dragging') {
    return 'cancel-drag';
  }
  // Armed or failed alike: a refusal is not a rung of its own.
  return 'clear-selection';
}

function sameRegion(a: RegionTarget, b: RegionTarget): boolean {
  return (
    a.sketchId === b.sketchId && a.regionFingerprint === b.regionFingerprint
  );
}

/** The pick and the regions built with it, the pick always among them. */
function regionPickGroup(
  target: RegionTarget,
  group: readonly RegionTarget[] | undefined
): RegionTarget[] {
  const members = (group ?? []).filter(
    (member) =>
      member.sketchId === target.sketchId &&
      selectionCapabilities({ kind: 'region', area: member.area }).length > 0
  );
  return members.some((member) => sameRegion(member, target))
    ? members
    : [...members, target];
}

/**
 * Applies one region pick to the current set: a pick whose regions are all
 * already selected removes them, anything else adds what is missing. With an
 * empty current set this is a plain replace.
 */
function nextRegionTargets(
  current: readonly RegionTarget[],
  group: readonly RegionTarget[]
): RegionTarget[] {
  const selected = (candidate: RegionTarget) =>
    current.some((member) => sameRegion(member, candidate));
  if (current.length > 0 && group.every(selected)) {
    return current.filter(
      (member) => !group.some((candidate) => sameRegion(candidate, member))
    );
  }
  const added: RegionTarget[] = [];
  for (const candidate of group) {
    if (
      !selected(candidate) &&
      !added.some((member) => sameRegion(member, candidate))
    ) {
      added.push(candidate);
    }
  }
  return [...current, ...added];
}

export function interactionReducer(
  state: InteractionState,
  event: InteractionEvent
): InteractionState {
  return settleSketchMove(reduceInteraction(state, event));
}

/**
 * A sketch move belongs to the selected object under the Select tool. Any
 * event that leaves that state — another tool, another selection, a pick
 * sequence, a drawing gesture — ends the move with it, so a stale move can
 * never outlive the selection it was dragging.
 */
function settleSketchMove(state: InteractionState): InteractionState {
  if (state.mode !== 'sketch' || !state.session.moving) {
    return state;
  }
  const session = state.session;
  if (
    session.tool === 'select' &&
    !session.drawing &&
    !session.pendingConstraint &&
    !session.pendingEdit &&
    session.selectedObjectId === session.moving?.objectId
  ) {
    return state;
  }
  const { moving: _ended, ...rest } = session;
  return { ...state, session: rest };
}

function reduceInteraction(
  state: InteractionState,
  event: InteractionEvent
): InteractionState {
  switch (event.type) {
    case 'select-face': {
      if (state.mode === 'sketch') {
        return state;
      }
      const preferred = preferredCapability(
        selectionCapabilities({ kind: 'face', target: event.target })
      );
      if (!preferred) {
        return IDLE;
      }
      return {
        mode: 'face',
        target: event.target,
        op:
          preferred.action === 'resize-radial-face'
            ? 'resize-cylinder-radius'
            : preferred.action === 'edit-fillet'
              ? 'edit-fillet'
              : preferred.action === 'remove-face-feature'
                ? 'remove-face-feature'
                : 'offset-face',
        ...ARMED
      };
    }
    case 'select-edge': {
      if (state.mode === 'sketch') {
        return state;
      }
      const existing =
        state.mode === 'edges' && event.additive ? state.edges : [];
      const already = existing.some(
        (edge) => edge.hash === event.selection.hash
      );
      const edges = already
        ? existing.filter((edge) => edge.hash !== event.selection.hash)
        : [...existing, event.selection];
      if (edges.length === 0) {
        return IDLE;
      }
      const sameBody = edges.every((edge) => edge.bodyId === edges[0]?.bodyId);
      if (
        selectionCapabilities({
          kind: 'edges',
          count: edges.length,
          sameBody
        }).length === 0
      ) {
        return IDLE;
      }
      return {
        mode: 'edges',
        edges,
        op: state.mode === 'edges' ? state.op : 'fillet',
        ...ARMED
      };
    }
    case 'pick-extrude-profiles':
      return state.mode === 'sketch'
        ? state
        : { mode: 'idle', boxSelectProfiles: true };
    case 'select-region': {
      if (state.mode === 'sketch') {
        return state;
      }
      if (
        selectionCapabilities({ kind: 'region', area: event.target.area })
          .length === 0
      ) {
        return IDLE;
      }
      const sameSketch =
        state.mode === 'region' &&
        state.target.sketchId === event.target.sketchId;
      const boxSelectProfiles =
        event.boxSelectProfiles ||
        ((state.mode === 'idle' || state.mode === 'region') &&
          state.boxSelectProfiles);
      const targets = nextRegionTargets(
        event.additive && sameSketch ? state.targets : [],
        regionPickGroup(event.target, event.group)
      );
      if (targets.length === 0) {
        return IDLE;
      }
      return {
        mode: 'region',
        target:
          targets.find((target) => sameRegion(target, event.target)) ??
          targets[targets.length - 1]!,
        targets,
        ...(boxSelectProfiles ? { boxSelectProfiles } : {}),
        ...(sameSketch ? { extrudeChoice: state.extrudeChoice } : {}),
        ...ARMED
      };
    }
    case 'set-extrude-choice':
      return state.mode === 'region' && state.phase !== 'validating'
        ? { ...state, extrudeChoice: event.choice, phase: 'armed', error: null }
        : state;
    case 'drag-engage':
      // Re-engaging a drag in place (a value built) keeps the hand's value;
      // a new drag starts without either memory.
      return isOperationState(state) && state.phase !== 'validating'
        ? {
            ...(state.phase === 'dragging'
              ? withoutPriorRefusal(state)
              : withoutDragMemory(state)),
            phase: 'dragging',
            error: null
          }
        : state;
    case 'radius-preview':
      if (
        state.mode !== 'face' ||
        state.op !== 'resize-cylinder-radius' ||
        state.phase !== 'dragging'
      )
        return state;
      // A different size must not keep the previous size's Why or Save.
      return state.radiusPreview === event.status &&
        !state.error &&
        !state.priorRefusal
        ? state
        : {
            ...withoutPriorRefusal(state),
            radiusPreview: event.status,
            error: null
          };
    case 'drag-retake':
      return state.mode === 'face' &&
        (state.op === 'offset-face' || state.op === 'resize-cylinder-radius') &&
        state.phase === 'validating'
        ? { ...withoutDragMemory(state), phase: 'dragging', error: null }
        : state;
    case 'drag-release':
      // Keep a held refusal on the card after release. A radius can
      // already show Why while the drag still owns the handle and Escape.
      return isOperationState(state) && state.phase === 'dragging'
        ? {
            ...withoutDragMemory(state),
            phase: state.error ? 'failed' : 'armed'
          }
        : state;
    case 'drag-hand':
      return state.mode === 'face' &&
        state.op === 'offset-face' &&
        state.target.offsetFaceSet &&
        state.phase === 'dragging' &&
        state.handValue !== event.value
        ? { ...state, handValue: event.value }
        : state;
    case 'preview-left':
      return isOperationState(state) &&
        state.phase === 'dragging' &&
        state.error
        ? { ...state, error: null, priorRefusal: state.error }
        : state;
    case 'set-face-offset-mode':
      return state.mode === 'face' &&
        state.op === 'offset-face' &&
        state.target.resizeBodyFeatureId &&
        state.phase !== 'validating'
        ? {
            ...state,
            ...ARMED,
            target: { ...state.target, localFaceOffset: event.local }
          }
        : state;
    case 'set-edge-op':
      return state.mode === 'edges'
        ? { ...state, op: event.op, ...ARMED }
        : state;
    case 'toggle-edge-op':
      return state.mode === 'edges'
        ? {
            ...state,
            op: state.op === 'fillet' ? 'chamfer' : 'fillet',
            ...ARMED
          }
        : state;
    case 'keypad-open':
      return isOperationState(state) && state.phase !== 'validating'
        ? { ...state, phase: 'exact-entry', error: null }
        : state;
    case 'keypad-close':
      return isOperationState(state) && state.phase === 'exact-entry'
        ? { ...state, phase: 'armed' }
        : state;
    case 'validation-start':
      return isOperationState(state)
        ? {
            ...state,
            phase: 'validating',
            lastValue: event.value,
            error: null,
            typed: event.typed
          }
        : state;
    case 'validation-failed':
      return isOperationState(state)
        ? {
            ...state,
            phase: 'failed',
            lastValue: event.value ?? state.lastValue,
            error: event.diagnostic,
            typed: state.phase === 'validating' && state.typed
          }
        : state;
    case 'preview-refused':
      if (!isOperationState(state)) return state;
      return state.phase === 'dragging'
        ? {
            ...withoutPriorRefusal(state),
            lastValue: event.value,
            error: event.diagnostic
          }
        : {
            ...withoutDragMemory(state),
            phase: 'failed',
            lastValue: event.value,
            error: event.diagnostic
          };
    case 'reopen-refusal':
      return isParkableRefusal(event.state) && interactionAtRest(state)
        ? event.state
        : state;
    case 'recover':
      return isOperationState(state) && state.phase === 'failed'
        ? { ...state, phase: 'armed', error: null }
        : state;
    case 'validation-cancelled':
      // Nothing of the release reached the document: the handle re-arms on
      // the committed geometry, as a cancelled gesture does.
      return isOperationState(state) && state.phase === 'validating'
        ? { ...withoutDragMemory(state), ...ARMED }
        : state;
    case 'reset-value':
      // A cancelled gesture forgets its value and any refusal of it, so the
      // handle re-arms from the committed geometry rather than from the
      // value that was just abandoned.
      return isOperationState(state) && state.phase !== 'validating'
        ? { ...withoutDragMemory(state), ...ARMED }
        : state;
    case 'enter-sketch':
      return {
        mode: 'sketch',
        session: {
          sketchId: event.sketchId ?? null,
          plane: event.plane,
          // A new sketch arms Line to draw; a re-opened one starts in Select,
          // so the first drag on its geometry selects rather than adding a
          // stray line.
          tool: event.sketchId ? 'select' : 'line',
          circleMode: 'center-radius',
          drawing: false,
          selectedObjectId: null,
          selectedConstraintId: null,
          pendingConstraint: null,
          pendingEdit: null
        }
      };
    case 'sketch-circle-mode':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          tool: 'circle',
          circleMode: event.mode,
          drawing: false,
          selectedObjectId: null,
          selectedConstraintId: null,
          pendingConstraint: null,
          pendingEdit: null
        }
      };
    case 'sketch-curve-mode':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          tool: sketchCurveModeTool(event.mode),
          curveMode: event.mode,
          drawing: false,
          selectedObjectId: null,
          selectedConstraintId: null,
          pendingConstraint: null,
          pendingEdit: null,
          textDraft: null
        }
      };
    case 'sketch-rectangle-mode':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          tool: 'rectangle',
          rectangleMode: event.mode,
          drawing: false,
          selectedObjectId: null,
          selectedConstraintId: null,
          pendingConstraint: null,
          pendingEdit: null,
          textDraft: null
        }
      };
    case 'sketch-polygon-sides':
      if (state.mode !== 'sketch') {
        return state;
      }
      // A side count is a setting of the tool, not a gesture: it never ends
      // a drawing in flight, so a polygon being dragged picks it up live.
      return {
        ...state,
        session: { ...state.session, polygonSides: event.sides }
      };
    case 'sketch-tool':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          tool: event.tool,
          ...(event.tool === 'ellipse' || event.tool === 'spline'
            ? {
                curveMode: sketchCurveModeFor(
                  event.tool,
                  state.session.curveMode
                )
              }
            : {}),
          drawing: false,
          selectedObjectId:
            event.tool === 'select' ? state.session.selectedObjectId : null,
          selectedObjectIds:
            event.tool === 'select'
              ? state.session.selectedObjectIds
              : undefined,
          selectedConstraintId: null,
          pendingConstraint: null,
          pendingEdit: null,
          // The text tool opens its card at once with an empty string; the
          // key again keeps what is being typed. Any other tool drops it.
          textDraft:
            event.tool === 'text'
              ? event.textAnchor
                ? newSketchTextDraft(event.textAnchor)
                : (composingTextDraft(state) ?? newSketchTextDraft())
              : null
        }
      };
    case 'sketch-constraint-tool':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          // Picking rides the select tool's hit-testing, so arming a
          // constraint always lands there; re-arming the same kind restarts
          // its pick sequence.
          tool: 'select',
          drawing: false,
          pendingConstraint: event.kind
            ? { kind: event.kind, picks: [] }
            : null,
          pendingEdit: null,
          selectedConstraintId: null
        }
      };
    case 'sketch-constraint-pick':
      if (state.mode !== 'sketch' || !state.session.pendingConstraint) {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          pendingConstraint: {
            ...state.session.pendingConstraint,
            picks: [...state.session.pendingConstraint.picks, event.pick]
          }
        }
      };
    case 'sketch-edit-tool':
      if (state.mode !== 'sketch') {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          // Picking rides the select tool's hit-testing, exactly like the
          // constraint tools; arming a modify tool always lands there.
          tool: 'select',
          drawing: false,
          pendingConstraint: null,
          pendingEdit: event.kind
            ? {
                kind: event.kind,
                picks: [],
                // Mirror or a pattern over a selection asks only for the
                // axis, direction or pivot.
                ...((event.kind === 'mirror' ||
                  event.kind === 'linear-pattern' ||
                  event.kind === 'circular-pattern') &&
                sketchSelectedObjectIds(state.session).length > 0
                  ? { sources: sketchSelectedObjectIds(state.session) }
                  : {})
              }
            : null,
          selectedConstraintId: null
        }
      };
    case 'sketch-project-mode':
      // Choosing linked or unlinked arms the Project tool, like a circle type
      // arms the Circle tool.
      return state.mode === 'sketch'
        ? {
            ...state,
            session: {
              ...state.session,
              tool: 'project',
              projectMode: event.mode,
              drawing: false,
              selectedObjectId: null,
              pendingConstraint: null,
              pendingEdit: null,
              textDraft: null
            }
          }
        : state;
    case 'sketch-modify-options':
      // A setting of the tool, like the polygon's side count: it never
      // disarms the tool or drops a pick.
      return state.mode === 'sketch'
        ? {
            ...state,
            session: { ...state.session, modifyOptions: event.options }
          }
        : state;
    case 'sketch-edit-pick':
      if (state.mode !== 'sketch' || !state.session.pendingEdit) {
        return state;
      }
      return {
        ...state,
        session: {
          ...state.session,
          pendingEdit: {
            ...state.session.pendingEdit,
            picks: [...state.session.pendingEdit.picks, event.objectId]
          }
        }
      };
    case 'sketch-text-draft': {
      const draft = composingTextDraft(state);
      return state.mode === 'sketch' && draft
        ? {
            ...state,
            session: {
              ...state.session,
              textDraft: { ...draft, ...event.patch }
            }
          }
        : state;
    }
    case 'sketch-created':
      return state.mode === 'sketch'
        ? {
            ...state,
            session: { ...state.session, sketchId: event.sketchId }
          }
        : state;
    case 'sketch-drawing':
      return state.mode === 'sketch'
        ? {
            ...state,
            session: { ...state.session, drawing: event.drawing }
          }
        : state;
    case 'sketch-select-object': {
      if (state.mode !== 'sketch') {
        return state;
      }
      const held = sketchSelectedObjectIds(state.session);
      const ids = !event.toggle
        ? event.objectId
          ? [event.objectId]
          : []
        : !event.objectId
          ? held
          : held.includes(event.objectId)
            ? held.filter((id) => id !== event.objectId)
            : [...held, event.objectId];
      return {
        ...state,
        session: {
          ...withSketchSelection(state.session, ids),
          tool: 'select',
          drawing: false,
          selectedConstraintId: null
        }
      };
    }
    case 'sketch-select-objects': {
      if (state.mode !== 'sketch' || state.session.moving) {
        return state;
      }
      const held = event.additive ? sketchSelectedObjectIds(state.session) : [];
      return {
        ...state,
        session: {
          ...withSketchSelection(state.session, [...held, ...event.objectIds]),
          tool: 'select',
          drawing: false,
          selectedConstraintId: null
        }
      };
    }
    case 'sketch-select-constraint':
      // A glyph click is a plain selection: it lands on Select and ends any
      // armed pick tool, but keeps the selected entity (see the field).
      return state.mode === 'sketch' && !state.session.moving
        ? {
            ...state,
            session: {
              ...state.session,
              tool: 'select',
              drawing: false,
              pendingConstraint: null,
              pendingEdit: null,
              textDraft: null,
              selectedConstraintId: event.constraintId
            }
          }
        : state;
    case 'sketch-move-start': {
      if (state.mode !== 'sketch') {
        return state;
      }
      const session = state.session;
      // Only the selected object, under Select, with nothing else in flight:
      // a press anywhere else keeps meaning what it meant before.
      if (
        session.tool !== 'select' ||
        session.drawing ||
        session.pendingConstraint ||
        session.pendingEdit ||
        session.moving ||
        session.selectedObjectId !== event.objectId
      ) {
        return state;
      }
      return {
        ...state,
        session: {
          ...session,
          moving: { objectId: event.objectId, handle: event.handle }
        }
      };
    }
    case 'sketch-move-commit':
    case 'sketch-move-cancel': {
      // Both end the drag and keep the selection: the commit itself runs
      // through the entity-edit path, and a cancel restores in the viewport.
      if (state.mode !== 'sketch' || !state.session.moving) {
        return state;
      }
      const { moving: _ended, ...session } = state.session;
      return { ...state, session };
    }
    case 'exit-sketch':
      return state.mode === 'sketch' ? IDLE : state;
    case 'escape': {
      switch (escapeTarget(state)) {
        case 'close-keypad':
          return interactionReducer(state, { type: 'keypad-close' });
        case 'cancel-drag':
          return interactionReducer(state, { type: 'reset-value' });
        case 'cancel-move':
          return interactionReducer(state, { type: 'sketch-move-cancel' });
        case 'end-drawing':
          return interactionReducer(state, {
            type: 'sketch-drawing',
            drawing: false
          });
        case 'cancel-constraint':
          return interactionReducer(state, {
            type: 'sketch-constraint-tool',
            kind: null
          });
        case 'cancel-edit':
          return interactionReducer(state, {
            type: 'sketch-edit-tool',
            kind: null
          });
        case 'exit-drawing-tool':
          return interactionReducer(state, {
            type: 'sketch-tool',
            tool: 'select'
          });
        case 'clear-sketch-selection':
          return interactionReducer(state, {
            type: 'sketch-select-object',
            objectId: null
          });
        case 'clear-selection':
        case 'exit-sketch':
          return IDLE;
        case 'none':
          return state;
      }
      return state;
    }
    case 'clear':
      return state.mode === 'sketch' ? state : IDLE;
    case 'commit-complete':
      return state.mode === 'sketch' ? state : IDLE;
  }
}

// ---------------------------------------------------------------------------
// Tool card
// ---------------------------------------------------------------------------

export type ToolCardIcon =
  'offset-face' | 'resize-cylinder-radius' | 'fillet' | 'extrude' | 'sketch';

export interface ToolCardAction {
  id: SelectionActionId;
  label: string;
  active: boolean;
  enabled: boolean;
  disabledReason?: string;
  /** Shown as the action's title while it stays enabled. */
  note?: string;
}

/**
 * Which CARD_EYEBROWS word the card's header carries: a command that adds a
 * feature, one that edits a feature in history, or a direct edit of the shape.
 */
export type ToolCardEyebrow = 'create' | 'edit' | 'direct';

export interface ToolCardModel {
  icon: ToolCardIcon;
  title: string;
  eyebrow: ToolCardEyebrow;
  actions?: ToolCardAction[];
  /** Compact disclosure for context that would make the live hint overflow. */
  badge?: { label: string; detail: string };
  hint: string;
  phase?: OperationPhase;
  error?: CommandDiagnostic;
}

/** Stable identity of the command a selection has armed. */
export type CommandId =
  | 'offset-face'
  | 'resize-cylinder-radius'
  | 'edit-fillet'
  | 'remove-face-feature'
  | 'fillet'
  | 'chamfer'
  | 'extrude-region'
  | 'sketch';

/**
 * Names a radial face edit after the thing being edited.
 *
 * "Resize Cylinder Radius" described the kernel's view — a cylindrical surface
 * and the parameter that defines it — while the value beside it was labelled
 * Diameter, so the command and its own number disagreed about what was being
 * set. Naming the object instead removes the disagreement rather than keeping
 * two labels in step: the chip owns the quantity, and switching Ø/R cannot
 * make the title wrong.
 *
 * Used for the command surface and for the feature this edit writes into
 * history, so the operation is called the same thing while it runs and
 * afterwards.
 *
 * Only the inward-facing case is named specifically. `concavity` comes from
 * the surface normal, so it reports 'boss' for the outer wall of a plain
 * cylinder just as it does for a raised boss, and nothing published
 * distinguishes them — "Resize Cylinder" is true of both, where "Resize Boss"
 * would be wrong half the time.
 */
export function radialFaceOperationName(
  target: Pick<FaceTarget, 'featureType' | 'concavity'>
): string {
  return target.featureType === 'through-hole' || target.concavity === 'hole'
    ? 'Resize Hole'
    : 'Resize Cylinder';
}

interface CommandIdentity {
  id: CommandId;
  icon: ToolCardIcon;
  title: string;
  eyebrow: ToolCardEyebrow;
}

/**
 * The one place a running command gets its name.
 *
 * Every surface that names the active command reads this, so the tool card,
 * the inspector, and a diagnostic cannot disagree about which command is
 * running. Adding a second label here is the defect this function exists to
 * prevent.
 */
function commandIdentityFor(state: InteractionState): CommandIdentity | null {
  switch (state.mode) {
    case 'idle':
      return null;
    case 'face':
      switch (state.op) {
        case 'edit-fillet':
          return {
            id: 'edit-fillet',
            icon: 'fillet',
            title: 'Edit Fillet',
            eyebrow: 'edit'
          };
        case 'remove-face-feature':
          return {
            id: 'remove-face-feature',
            icon: 'fillet',
            title: 'Blend Face',
            eyebrow: 'direct'
          };
        case 'resize-cylinder-radius':
          return {
            id: 'resize-cylinder-radius',
            icon: 'resize-cylinder-radius',
            title: radialFaceOperationName(state.target),
            eyebrow: 'direct'
          };
        case 'offset-face':
          return state.target.extrudeFeatureId
            ? {
                id: 'offset-face',
                icon: 'extrude',
                title: 'Extrude',
                eyebrow: 'edit'
              }
            : {
                id: 'offset-face',
                icon: 'offset-face',
                title: state.target.offsetFaceSet
                  ? 'Offset Faces'
                  : state.target.resizeBodyFeatureId &&
                      !state.target.localFaceOffset
                    ? 'Resize Body'
                    : 'Offset Face',
                eyebrow: 'direct'
              };
      }
      break;
    case 'edges':
      return state.op === 'fillet'
        ? { id: 'fillet', icon: 'fillet', title: 'Fillet', eyebrow: 'create' }
        : {
            id: 'chamfer',
            icon: 'fillet',
            title: 'Chamfer',
            eyebrow: 'create'
          };
    case 'region':
      return {
        id: 'extrude-region',
        icon: 'extrude',
        title: 'Extrude',
        eyebrow: 'create'
      };
    case 'sketch':
      return { id: 'sketch', icon: 'sketch', title: 'Sketch', eyebrow: 'edit' };
  }
  return null;
}

/** What the running command is acting on. */
export interface CommandTarget {
  kind: 'face' | 'edges' | 'region' | 'sketch';
  count: number;
}

/**
 * The active command, as every surface outside the viewport sees it.
 *
 * Deliberately carries no per-frame drag value: those stay in the viewport's
 * imperative layer so a pointer move costs no React render. What lives here is
 * the semantic lifecycle — which command, on what, in which phase, with which
 * rejection — and it is read, never mirrored into a second piece of state.
 */
export interface CommandSession {
  id: CommandId;
  title: string;
  target: CommandTarget;
  /** Null in sketch mode, which has no value lifecycle of its own. */
  phase: OperationPhase | null;
  /** Exact-kernel rejection owned by this command; cleared when it re-arms. */
  error: CommandDiagnostic | null;
}

export function commandSessionFor(
  state: InteractionState
): CommandSession | null {
  const identity = commandIdentityFor(state);
  if (!identity) {
    return null;
  }
  const target: CommandTarget =
    state.mode === 'edges'
      ? { kind: 'edges', count: state.edges.length }
      : state.mode === 'face'
        ? { kind: 'face', count: 1 }
        : state.mode === 'region'
          ? { kind: 'region', count: state.targets.length }
          : { kind: 'sketch', count: 0 };
  return {
    id: identity.id,
    title: identity.title,
    target,
    phase: isOperationState(state) ? state.phase : null,
    error: isOperationState(state) ? state.error : null
  };
}

/**
 * Identifies the face-offset command a plan was built for: the same face,
 * operation and local/feature mode. A plan recorded for another selection
 * says nothing about this one.
 */
export function faceOffsetPlanKey(state: InteractionState): string | null {
  if (state.mode !== 'face' || state.op !== 'offset-face') return null;
  const set = offsetFaceSetKey(state.target);
  return `${state.op}:${state.target.bodyId}:${state.target.topologyId}:${Boolean(state.target.localFaceOffset)}${set ? `:${set}` : ''}`;
}

/** What the latest face-offset plan for a selection does to history. */
export interface FaceOffsetPlanEdit {
  /** `faceOffsetPlanKey` of the selection the plan was built for. */
  key: string;
  /** The feature it edits in place, or null when it appends a step. */
  editedFeatureId: string | null;
}

/**
 * The existing feature a running face command edits rather than adding a
 * step after it: Resize Body changes its source Box, a cap drag its Extrude,
 * Cylinder or Gear. Null for a command that will append its own step (Offset
 * Face, a local push/pull), so the history can tell "editing Box" from
 * "adding a step".
 *
 * The plan decides, when one was built for this selection: the same face can
 * edit its source one way and append a local offset the other (a blended
 * cylinder cap dragged down), and only the plan knows which. Before any plan
 * the target's own source is the answer.
 */
export function editedFeatureIdFor(
  state: InteractionState,
  plan?: FaceOffsetPlanEdit | null
): string | null {
  const key = faceOffsetPlanKey(state);
  if (key === null || state.mode !== 'face') return null;
  if (plan && plan.key === key) return plan.editedFeatureId;
  if (state.target.localFaceOffset) return null;
  return (
    state.target.extrudeFeatureId ?? state.target.resizeBodyFeatureId ?? null
  );
}

/** Adapter codes for a saved edge or face that no longer resolves. */
const STALE_REFERENCE_CODES: ReadonlySet<string> = new Set([
  'reference_missing',
  'reference_positional'
]);

/**
 * A saved edge or face reference no longer resolves on the rebuilt body —
 * the user's own pick, or one a later feature stored. Read from the
 * adapter's typed code, never from the sentence.
 */
export function isStaleReferenceError(
  error: CommandDiagnostic | null | undefined
): boolean {
  return error?.code !== undefined && STALE_REFERENCE_CODES.has(error.code);
}

/**
 * The history panel's "not built" row for the running command: only once a
 * refusal is the command's verdict. A refused frame under a held handle is
 * not one yet — the hand may still move back — so it shows no row.
 */
export function pendingHistoryStepFor(
  session: CommandSession | null
): { title: string; message: string } | null {
  return session?.phase === 'failed' && session.error
    ? { title: session.title, message: session.error.message }
    : null;
}

/**
 * Whether the size an operation shows is the hand's rather than the
 * model's: mid-drag, or let go on a size the kernel refused, in the drag
 * (its refused frame still held) or by the release's exact check. A typed
 * value's refusal is not: the model on screen is the committed one
 * (`typed`).
 */
export function sizeHeldByHand(state: InteractionState): boolean {
  return (
    isOperationState(state) &&
    (state.phase === 'dragging' || (state.phase === 'failed' && !state.typed))
  );
}

/**
 * A refusal the operation holds that has not been answered yet: the failed
 * phase, or a refused frame still under the hand. A release reads this
 * before its own `drag-release` has rendered.
 */
export function holdsRefusal(state: InteractionState): boolean {
  return (
    isOperationState(state) &&
    (state.phase === 'failed' ||
      (state.phase === 'dragging' && state.error !== null))
  );
}

/**
 * Whether committing `value` now parks the refusal the operation holds,
 * without asking the kernel again: the release of a refused drag, or Enter
 * on a refused face offset. The face offset's commit and the drag prompt
 * both read this, so the prompt never says a release won't apply when it
 * would go on to validate or apply.
 *
 * - A face offset (a body resize too) parks it, except a chained set
 *   released at another value than the refused one: its coarse lane can
 *   still hold an older value's refusal, and validation judges the value
 *   let go at.
 * - A new extrude's release only ends the drag, and lands in the refusal.
 * - A cylinder or hole resize, fillet or chamfer release validates its
 *   value whatever the preview said.
 *
 * `value` defaults to the hand's: the one a release would commit.
 */
export function commitParksRefusal(
  state: InteractionState,
  value: number | undefined = isOperationState(state)
    ? state.handValue
    : undefined
): boolean {
  if (!holdsRefusal(state)) return false;
  if (state.mode === 'region') return true;
  if (state.mode !== 'face' || state.op !== 'offset-face') return false;
  return !(
    state.target.offsetFaceSet &&
    value !== undefined &&
    state.lastValue !== value
  );
}

/**
 * What a preview's outcome says about the drag: a value under the hand
 * `built`, or the hand `left` a refused value for one not yet checked.
 */
export type PreviewSettlement = 'built' | 'left';

/**
 * A published success settles the drag as built only for the value under
 * the hand. The scheduler can publish a value the hand has already moved
 * past (to another refused one, say), and that success is no verdict on the
 * value held now. An unknown hand takes the success as before.
 */
export function builtPreviewSettlement(
  built: number,
  hand: number | null | undefined
): PreviewSettlement {
  return hand === null || hand === undefined || built === hand
    ? 'built'
    : 'left';
}

/**
 * A projected frame is never checked, so the hand has only left any
 * refusal; except at zero, where letting go ends the gesture with no commit
 * and nothing to check.
 */
export function projectedFrameSettlement(offset: number): PreviewSettlement {
  return Math.abs(offset) <= 1e-9 ? 'built' : 'left';
}

/**
 * The event a drag's settlement dispatches, or null for none. Either one
 * stops holding a refusal (the chip and the release no longer answer to
 * it); only `built` also forgets it as the drag's prior refusal.
 */
export function dragSettlementEvent(
  state: InteractionState,
  settled: PreviewSettlement
): InteractionEvent | null {
  if (!isOperationState(state) || state.phase !== 'dragging') return null;
  if (settled === 'left') return state.error ? { type: 'preview-left' } : null;
  return state.error || state.priorRefusal ? { type: 'drag-engage' } : null;
}

/**
 * What a refused edit was made on, for the top bar's "Edit not applied" chip:
 * the face (or face set), edges or regions, whatever command and offset mode
 * held them, since a re-pick of the same face rebuilds its target in the
 * default mode. Null when the machine holds nothing; a sketch is a subject of
 * its own.
 */
export function refusalSubjectKey(state: InteractionState): string | null {
  switch (state.mode) {
    case 'idle':
      return null;
    case 'sketch':
      return JSON.stringify(['sketch']);
    case 'face':
      return JSON.stringify([
        state.mode,
        state.target.bodyId,
        state.target.topologyId,
        offsetFaceSetKey(state.target)
      ]);
    default:
      return operationSelectionKey(state);
  }
}

/**
 * Whether the selection has moved on from an edit made on `refusedKey`
 * that is still being checked: `current` is the subject now picked
 * (`refusalSubjectKey`, or the workspace's own key for a pick the machine
 * does not hold), null when nothing is. Picking something else has, so a
 * late refusal of that edit is reported in the status line only, never as
 * the new pick's. A plain deselection has not, nor has re-picking the same
 * subject.
 *
 * A refusal that has already landed is not retired by any selection change:
 * it is parked with its operation and the top bar's "Edit not applied"
 * reopens it (`isParkableRefusal`).
 */
export function movedOnFromRefusal(
  current: string | null,
  refusedKey: string | null
): boolean {
  return current !== null && current !== refusedKey;
}

/**
 * The failed edit an Undo or Redo discards instead of stepping history: the
 * title of an operation that holds a refusal, or null. The failed edit was
 * never committed, so the top history entry is older, unrelated work; a user
 * who just saw "Not built" and presses Undo means the failure, and stepping
 * history there would revert that work behind the failure's back (#1597).
 */
export function refusalDiscardedByHistoryStep(
  state: InteractionState
): string | null {
  return holdsRefusal(state)
    ? (commandIdentityFor(state)?.title ?? 'edit')
    : null;
}

/**
 * A failed edit that can be set aside and brought back: an operation in its
 * failed phase, holding the refusal it failed with. That covers a release
 * the exact check refused, a frame refused under the hand and then let go,
 * and a rim the kernel needs a choice for.
 */
export function isParkableRefusal(state: InteractionState): state is Exclude<
  InteractionState,
  { mode: 'idle' } | { mode: 'sketch' }
> & {
  phase: 'failed';
  error: CommandDiagnostic;
} {
  return (
    isOperationState(state) && state.phase === 'failed' && state.error !== null
  );
}

/**
 * Whether the machine is at rest, so a parked refusal may replace what it
 * holds. An allow-list, not a list of what to protect: reviews kept finding
 * work a deny-list missed, so any state not named here (and any mode or phase
 * added later) keeps the refusal parked. At rest is only:
 *
 * - idle, with nothing being picked for a command (Extrude's profile pick
 *   sets `boxSelectProfiles`; any other flag on idle counts as work too);
 * - a plain pick of a face or edges: armed, with no value and no refusal;
 * - another refusal of a face or edges, which is only a selection.
 *
 * A region (Extrude on a sketch profile, with its options) is never at rest,
 * nor is a sketch, a gesture under the hand, a typed value or a check.
 */
export function interactionAtRest(state: InteractionState): boolean {
  switch (state.mode) {
    case 'idle':
      return Object.entries(state).every(
        ([key, value]) => key === 'mode' || value === undefined
      );
    case 'face':
    case 'edges':
      switch (state.phase) {
        case 'armed':
          return state.error === null && state.lastValue === null;
        case 'failed':
          return isParkableRefusal(state);
        default:
          return false;
      }
    default:
      return false;
  }
}

/**
 * The workspace's edit surfaces outside the machine, each true while it holds
 * work a reopen would tear down: an open value entry (keypad) or one queued
 * to open on the next frame, a running in-place command (Box, Shell, Hole…),
 * a tool panel, an extrude or modeling feature being edited, a Move, a face
 * or vertex pick that repairs a feature, and a model preview on the stage (an
 * Assistant proposal, a save state) that the reopen's panel close would
 * clear while its own control still says it is showing.
 */
export interface WorkspaceEditSurfaces {
  keypadOpen: boolean;
  exactEntryQueued: boolean;
  commandRunning: boolean;
  toolOpen: boolean;
  featureEditOpen: boolean;
  moveOpen: boolean;
  repairPickOpen: boolean;
  modelPreviewShown: boolean;
}

/**
 * Whether a parked refusal may be reopened now: the machine is at rest
 * (`interactionAtRest`) and every surface reports itself closed. A surface
 * reported as anything but `false` (one added and left undefined) keeps the
 * refusal parked, so a new surface is blocked until it is wired.
 */
export function workspaceAtRestForReopen(
  state: InteractionState,
  surfaces: Readonly<WorkspaceEditSurfaces>
): boolean {
  return (
    interactionAtRest(state) &&
    Object.values(surfaces).every((open) => open === false)
  );
}

/**
 * Whether `next` is the failed edit `previous` given up where it stands: the
 * same pick, re-armed with its refused value and refusal dropped. That is
 * how its value entry's Escape, a drag cancelled over it, or its card's
 * close leaves a refusal (`reset-value`, or re-selecting the same target),
 * so the parked failure ends with it. A clear (a click on empty space) goes
 * idle instead and keeps it, and a pick of something else is another
 * subject.
 */
export function refusalCancelledInPlace(
  previous: InteractionState,
  next: InteractionState
): boolean {
  return (
    isParkableRefusal(previous) &&
    isOperationState(next) &&
    next.phase === 'armed' &&
    next.error === null &&
    refusalSubjectKey(next) === refusalSubjectKey(previous)
  );
}

/**
 * A new attempt at an edit has begun: a drag, a typed value, or a release
 * being checked. It supersedes any failed edit set aside earlier: whatever
 * it ends in (a commit, a refusal of its own, a cancel) replaces that
 * failure as the latest word on the model.
 */
export function startsEditAttempt(state: InteractionState): boolean {
  return (
    isOperationState(state) &&
    (state.phase === 'dragging' ||
      state.phase === 'exact-entry' ||
      state.phase === 'validating')
  );
}

/**
 * The command's OWN selection went stale. It fails at every value, so "try
 * again" advice would send the user in circles; the error text carries its
 * own repair guidance.
 *
 * A later feature that lost its saved pick because of this edit is not that:
 * the user's selection is fine, and a smaller change may keep what the later
 * feature needs (`isDependentReferenceError`).
 */
export function isStaleSelectionError(
  error: CommandDiagnostic | null | undefined
): boolean {
  return isStaleReferenceError(error) && !error?.culprit?.dependent;
}

/** A later feature lost a saved pick because of this edit. */
export function isDependentReferenceError(
  error: CommandDiagnostic | null | undefined
): boolean {
  return isStaleReferenceError(error) && Boolean(error?.culprit?.dependent);
}

/**
 * The refusal already proved a smaller value fails too (the kernel adapter
 * walks a size ladder before it says so), so "try another value" would send
 * the user round the same refusal at every size they type.
 */
export function refusalRulesOutSize(
  error: CommandDiagnostic | null | undefined
): boolean {
  // The adapter's own verdict when the refusal carries it; the sentence only
  // for a refusal from a path that does not (a rebuild that predates it).
  if (error?.advice) return error.advice.kind === 'structural';
  return /size is not the cause|different size is unlikely|Smaller (?:radii|distances) (?:were refused|failed)/.test(
    error?.message ?? ''
  );
}

function lifecycleHint(
  state: Extract<InteractionState, { mode: 'face' | 'edges' | 'region' }>,
  armedHint: string
): Pick<ToolCardModel, 'hint' | 'phase' | 'error'> {
  if (state.phase === 'validating') {
    return {
      phase: state.phase,
      hint: 'Checking geometry…'
    };
  }
  if (
    state.mode === 'face' &&
    state.op === 'resize-cylinder-radius' &&
    state.phase === 'dragging' &&
    state.error
  ) {
    return { phase: state.phase, hint: armedHint, error: state.error };
  }
  if (state.phase === 'failed') {
    return {
      phase: state.phase,
      hint: isStaleSelectionError(state.error)
        ? 'Esc closes the tool.'
        : isDependentReferenceError(state.error)
          ? `Try a smaller change, or edit “${state.error!.culprit!.featureName}” to pick its edges or faces again.`
          : refusalRulesOutSize(state.error)
            ? 'Pick a different edge or face, or Esc to close the tool.'
            : 'Adjust the value and try again.',
      error: state.error ?? {
        message: 'The exact operation was rejected.'
      }
    };
  }
  return { phase: state.phase, hint: armedHint };
}

export function toolCardFor(
  state: InteractionState,
  dimensionMode: DimensionMode = 'diameter'
): ToolCardModel | null {
  const identity = commandIdentityFor(state);
  if (!identity) {
    return null;
  }
  const { icon, title, eyebrow } = identity;
  switch (state.mode) {
    case 'face': {
      const capabilities = selectionCapabilities(
        { kind: 'face', target: state.target },
        dimensionMode
      );
      const actions = capabilities.map((capability) => ({
        id: capability.action,
        label: capability.label,
        enabled: capability.enabled,
        ...(capability.disabledReason
          ? { disabledReason: capability.disabledReason }
          : {}),
        ...(capability.note ? { note: capability.note } : {}),
        active:
          (state.op === 'offset-face' &&
            capability.action === 'offset-face' &&
            (!state.target.resizeBodyFeatureId ||
              state.target.localFaceOffset === true)) ||
          (state.op === 'resize-cylinder-radius' &&
            capability.action === 'resize-radial-face') ||
          (state.op === 'edit-fillet' && capability.action === 'edit-fillet') ||
          (state.op === 'remove-face-feature' &&
            capability.action === 'remove-face-feature')
      }));
      if (state.target.resizeBodyFeatureId) {
        actions.unshift({
          id: 'resize-body',
          label: 'Resize body',
          enabled: true,
          active: state.op === 'offset-face' && !state.target.localFaceOffset
        });
      }
      // A hash-only face carries the anchoring note on its offset action. Keep
      // the live hint short and put that durable caveat behind a named chip.
      const offsetNote = capabilities.find(
        (capability) => capability.action === 'offset-face'
      )?.note;
      const hint =
        state.op === 'edit-fillet'
          ? 'Drag the arrow or click R to edit · set R0 to remove.'
          : state.op === 'remove-face-feature'
            ? `R${state.target.blendRadius ?? '?'} is read-only; this imported blend can be removed.`
            : state.op === 'resize-cylinder-radius'
              ? `Drag the radial handle or click the value to set the ${dimensionMode}.`
              : state.target.extrudeFeatureId
                ? 'Drag the arrow to set the depth, or click the value · click away to finish.'
                : state.target.resizeBodyFeatureId &&
                    !state.target.localFaceOffset
                  ? 'Drag to resize · Click the value to type.'
                  : `${[
                      'Drag the arrow to offset the face, or click the value to type',
                      keyHint(
                        activeKeymap(),
                        'view-normal-to-face',
                        'views it head-on'
                      )
                    ]
                      .filter(Boolean)
                      .join(' · ')}.`;
      // Single-capability faces suppress the action row: one button that only
      // restates the title is noise on a card meant to stay out of the way.
      const alwaysShowActions =
        Boolean(state.target.resizeBodyFeatureId) ||
        state.op === 'edit-fillet' ||
        state.op === 'remove-face-feature';
      return {
        icon,
        title,
        eyebrow,
        ...(alwaysShowActions || actions.length > 1 ? { actions } : {}),
        ...(offsetNote
          ? {
              badge: {
                label: 'Geometry-anchored',
                detail: offsetNote
              }
            }
          : {}),
        ...lifecycleHint(state, hint)
      };
    }
    case 'edges': {
      const actions = selectionCapabilities({
        kind: 'edges',
        count: state.edges.length,
        sameBody: state.edges.every(
          (edge) => edge.bodyId === state.edges[0]?.bodyId
        )
      }).map((capability) => ({
        id: capability.action,
        label: capability.label,
        enabled: capability.enabled,
        ...(capability.disabledReason
          ? { disabledReason: capability.disabledReason }
          : {}),
        ...(capability.note ? { note: capability.note } : {}),
        active: capability.action === state.op
      }));
      return {
        icon,
        title,
        eyebrow,
        actions,
        ...lifecycleHint(
          state,
          state.edges.length > 1
            ? `Drag to finish ${state.edges.length} edges together.`
            : 'Drag the handle, or click the value to type.'
        )
      };
    }
    case 'region':
      return {
        icon,
        title,
        eyebrow,
        ...lifecycleHint(
          state,
          state.targets.length > 1
            ? `Drag any arrow to extrude all ${state.targets.length} regions.`
            : 'Drag the region to pull it into a solid.'
        )
      };
    case 'sketch':
      if (state.session.moving) {
        return {
          icon,
          title,
          eyebrow,
          hint:
            state.session.moving.handle === 'rotate'
              ? 'Release to set the rotation · Esc cancels the drag.'
              : 'Release to place · Shift frees snapping · Esc cancels the drag.'
        };
      }
      return {
        icon,
        title,
        eyebrow,
        hint: state.session.pendingConstraint
          ? 'Pick geometry for the constraint · Esc cancels.'
          : state.session.pendingEdit
            ? 'Pick the geometry to modify · Esc cancels.'
            : state.session.tool === 'select'
              ? 'Select an entity to edit its exact values.'
              : state.session.tool === 'circle'
                ? state.session.circleMode === 'center-radius'
                  ? 'Place a center, then the radius. Shift places freely.'
                  : state.session.circleMode === 'two-point-diameter'
                    ? 'Place both ends of a diameter. Tab cycles snaps.'
                    : 'Place three points on the circle.'
                : state.session.tool === 'rectangle'
                  ? (state.session.rectangleMode ?? 'corner') === 'center'
                    ? 'Place the center, then a corner.'
                    : state.session.rectangleMode === 'three-point'
                      ? 'Place one side’s two ends, then a third point for the height.'
                      : 'Place two opposite corners. Tab switches width and height.'
                  : state.session.tool === 'polygon'
                    ? 'Place the center, then a vertex.'
                    : state.session.tool === 'slot'
                      ? 'Place the two end centers, then a point for the radius.'
                      : state.session.tool === 'point'
                        ? 'Click to place a point; it snaps to sketch geometry.'
                        : state.session.tool === 'ellipse'
                          ? sketchCurveModeFor(
                              'ellipse',
                              state.session.curveMode
                            ) === 'elliptical-arc'
                            ? 'Place the center, an axis end, the other radius, then the arc’s start and end.'
                            : 'Place the center, an axis end, then the other radius.'
                          : state.session.tool === 'spline'
                            ? 'Click points. Enter finishes; the first point closes it.'
                            : 'Draw with exact geometry snaps. Esc ends a chain.'
      };
    case 'idle':
      return null;
  }
}
