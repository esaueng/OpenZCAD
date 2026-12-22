import {
  commandSessionFor,
  commitParksRefusal,
  escapeTarget,
  isOperationState,
  isStaleSelectionError,
  refusalRulesOutSize,
  type CommandDiagnostic,
  type InteractionState
} from './machine';
import { activeKeymap, keyHint } from '../keymap';
import type { DimensionMode, EditControlState } from '../keypad';
import { refusalSummary } from '../refusalSummary';

/**
 * What the workspace should be telling you to do right now.
 *
 * Direct modeling is modal whether or not it admits to being modal: an armed
 * face, a drag in flight, and open exact entry all take the same keys and
 * mean different things by them. The one key that has to stay predictable is
 * Escape, because it is what you press when you are lost — and the ladder it
 * climbs already exists in `escapeTarget`. This turns that ladder into
 * something the user can read before pressing it, from the same source, so
 * the two cannot drift apart.
 */
export interface CommandPrompt {
  /** The next move, in the imperative. */
  step: string;
  /**
   * The same move as the stage's step chip says it: about five words. The
   * full step stays the status line's (and the chip's ⓘ) for assistive
   * technology. Null where the chip has nothing to add.
   */
  short: string | null;
  /**
   * What Escape leaves from here, phrased to complete "Esc ___". Null when
   * Escape is deliberately inert, so nothing promises an exit that is not
   * there.
   */
  escape: string | null;
}

/** What the workspace knows that the interaction state alone does not. */
export interface CommandPromptContext {
  /**
   * The refusal is already on screen (on the edit control, or as the
   * guidance row's compact "Not built · Why?"), with its ways out, so the
   * prompt says only which keys do what instead of repeating it.
   */
  refusalShown?: boolean;
  /**
   * The edit control is open at the pick: the prompt is its key hints, true
   * to what Enter and Escape do in its present state.
   */
  editor?: {
    state: EditControlState;
    /** An explanation is open, which Escape closes first. */
    explaining: boolean;
  };
  /**
   * How the picked edges read when they are not a plain count — a rim the
   * boolean split into four arcs is the one "closed edge" the user clicked.
   */
  edgeNoun?: string;
  /** The Slot has two placed centers before its size controls are offered. */
  slotStage?: 'radius' | 'exact' | 'keypad';
  /**
   * Whether the armed face offset's tag offers Total beside Offset. A face
   * with no span to read (none opposite it, or not yet measured) offers only
   * Offset, and the step names only that. Unknown, it names both.
   */
  offsetTotalOffered?: boolean;
}

/** How each rung of the Escape ladder reads to someone about to press it. */
const ESCAPE_LABELS: Record<ReturnType<typeof escapeTarget>, string | null> = {
  'close-keypad': 'closes exact entry',
  'cancel-drag': 'cancels the drag',
  'cancel-move': 'cancels the move',
  'end-drawing': 'ends the chain',
  'cancel-constraint': 'cancels the constraint',
  'cancel-edit': 'cancels the modify tool',
  'exit-drawing-tool': 'returns to selection',
  'clear-sketch-selection': 'deselects',
  'clear-selection': 'clears the selection',
  // Pressed twice: the first press asks (I43, sketchExitConfirm.ts).
  'exit-sketch': 'twice leaves the sketch',
  none: null
};

/** Each sketch tool's step as the step chip says it. */
const SKETCH_TOOL_SHORT: Record<string, string> = {
  select: 'Pick an entity',
  line: 'Click to start a line',
  arc: 'Click the center',
  circle: 'Drag out the radius',
  rectangle: 'Drag corner to corner',
  slot: 'Pick the first center'
};

const SKETCH_TOOL_STEPS: Record<string, string> = {
  select: 'Click an entity to edit it, or pick a draw tool',
  line: 'Click to start a line, then click each point',
  arc: 'Click the center, then the start and end of the arc',
  circle: 'Drag from the center to set the radius',
  rectangle: 'Click or drag from one corner to the other',
  slot: 'Pick the first center'
};

/**
 * The step while a shape is half drawn. Only a line or spline is a chain;
 * the rectangle used to show the line's "Esc ends the chain" (I46).
 */
const SKETCH_DRAWING_STEPS: Record<string, string> = {
  rectangle: 'Click the opposite corner · type a width, Tab, a height',
  polygon: 'Click to set the size',
  circle: 'Click to set the size',
  ellipse: 'Click to set the next radius',
  arc: 'Click the next point of the arc'
};

/** Each half-drawn shape's step as the step chip says it. */
const SKETCH_DRAWING_SHORT: Record<string, string> = {
  rectangle: 'Click the opposite corner',
  polygon: 'Click to set the size',
  circle: 'Click to set the size',
  ellipse: 'Click the next radius',
  arc: 'Click the next point'
};

/** The armed step as the step chip says it. */
function armedShort(
  state: InteractionState,
  dimensionMode: DimensionMode
): string {
  if (state.mode === 'face') {
    switch (state.op) {
      case 'resize-cylinder-radius':
        return `Drag or type the ${dimensionMode}`;
      case 'edit-fillet':
        return 'Drag or type a radius';
      case 'remove-face-feature':
        return 'Remove the blend';
      case 'offset-face':
        return state.target.resizeBodyFeatureId && !state.target.localFaceOffset
          ? 'Drag to resize'
          : 'Push or pull the face';
    }
  }
  if (state.mode === 'edges') return `Drag to set the ${state.op}`;
  if (state.mode === 'region') {
    return state.targets.length > 1 ? 'Drag an arrow' : 'Drag to extrude';
  }
  return 'Pick geometry';
}

/** The drag's step as the step chip says it. */
function draggingShort(state: InteractionState): string {
  if (isOperationState(state)) {
    const refusal = state.error ?? state.priorRefusal;
    if (refusal) {
      return commitParksRefusal(state)
        ? 'Release won’t apply'
        : 'Release checks this';
    }
  }
  return 'Release to apply';
}

/** The armed step for an operation, before any drag has begun. */
function armedStep(
  state: InteractionState,
  dimensionMode: DimensionMode,
  edgeNoun?: string,
  offsetTotalOffered?: boolean
): string {
  if (state.mode === 'face') {
    switch (state.op) {
      case 'resize-cylinder-radius':
        return `Drag the radial handle, or type the ${dimensionMode}`;
      case 'edit-fillet':
        return 'Drag the arrow, or type a radius · R0 removes it';
      case 'remove-face-feature':
        return 'Remove this proven imported blend, or pick another face';
      case 'offset-face': {
        // The modes the chip's tag offers: Total only beside a span.
        const modes =
          offsetTotalOffered === false ? 'Offset' : 'Offset or Total';
        if (state.target.resizeBodyFeatureId && !state.target.localFaceOffset) {
          return `Drag to resize, or type its ${modes} · the far side stays put`;
        }
        // The key is the user's: a remap is named, an unbound one omitted.
        // Kept short: the lane is one line, and at a common bar width the
        // longer wording ellipsized the Escape rung off its end.
        // A typed number is what the chip's tag names — the signed Offset
        // the face moves (the default), or the Total size it leaves — never
        // "a distance" whatever the tag says (QA 2026-11-14 finding #9).
        return [
          `Drag the arrow to push or pull the face, or type its ${modes}`,
          keyHint(activeKeymap(), 'view-normal-to-face', 'views it head-on')
        ]
          .filter(Boolean)
          .join(' · ');
      }
    }
  }
  if (state.mode === 'edges') {
    const count = state.edges.length;
    const noun = edgeNoun ?? (count === 1 ? 'edge' : `${count} edges`);
    const value = state.op === 'fillet' ? 'radius' : 'distance';
    return `Drag the arrow to set the ${state.op} on ${noun}, or type a ${value}`;
  }
  if (state.mode === 'region') {
    return state.targets.length > 1
      ? `Drag any of the ${state.targets.length} arrows to extrude them together`
      : 'Drag the arrow off the plane to extrude the profile';
  }
  return 'Pick a body, face, or edge';
}

function draggingStep(state: InteractionState): string {
  // Once the drag has met a refusal, the step names it in the refusal
  // card's own short words until a value builds: a refused frame still
  // held, or one the hand has left for a value not yet checked. What it
  // says of the release is what the release does (`commitParksRefusal`),
  // so the step never flips to "Release to apply" and back while the next
  // value is checked.
  if (isOperationState(state)) {
    const refusal = state.error ?? state.priorRefusal;
    if (refusal) {
      return refusedDragStep(
        refusal,
        commitParksRefusal(state),
        commandSessionFor(state)?.title
      );
    }
  }
  if (state.mode === 'face') {
    return 'Release to apply · type to enter an exact value instead';
  }
  if (state.mode === 'edges') {
    return `Release to apply the ${state.op} · type to enter an exact value`;
  }
  return 'Release to apply · type to enter an exact value instead';
}

/**
 * The step while the drag has met a refusal. The release either parks the
 * refusal ("won't apply") or asks the kernel about the value let go at
 * ("checks this value"); never "apply", which only a built value earns.
 * "Drag back" is offered only when another value could build, as
 * `failedStep` offers another value.
 */
function refusedDragStep(
  error: CommandDiagnostic,
  releaseParks: boolean,
  operationTitle = 'Edit'
): string {
  const { headline } = refusalSummary(error, operationTitle);
  const sizeHelps =
    !isStaleSelectionError(error) && !refusalRulesOutSize(error);
  return [
    headline,
    releaseParks ? 'Release won’t apply' : 'Release checks this value',
    sizeHelps ? 'drag back or type a value' : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The prompt for the current state, or null while nothing is armed.
 *
 * Null rather than a generic string: with no operation in flight the
 * workspace's own tool hint is the better thing to be showing, and this
 * should not push it aside to say nothing.
 *
 * An open feature form no longer changes the Escape line: closing the form
 * and clearing the selection are one press, so "clears the selection" is
 * true whether or not a panel is up.
 */
export function commandPrompt(
  state: InteractionState,
  dimensionMode: DimensionMode = 'diameter',
  context: CommandPromptContext = {}
): CommandPrompt | null {
  const escape = ESCAPE_LABELS[escapeTarget(state)];
  if (state.mode === 'idle') {
    return null;
  }
  if (state.mode === 'sketch') {
    // A value prompt open in the sketch (a dimension, a fillet radius, an
    // offset) takes Escape first; its hints said "Esc leaves the sketch"
    // while Escape only closed the prompt (I43).
    if (context.editor) {
      return editorHints(context.editor);
    }
    if (state.session.moving) {
      const rotate = state.session.moving.handle === 'rotate';
      return {
        step: rotate
          ? 'Release to set the rotation · Enter sets it here'
          : 'Release to place · Enter places it here',
        short: rotate ? 'Release to rotate' : 'Release to place',
        escape
      };
    }
    if (state.session.drawing) {
      if (state.session.tool === 'slot') {
        if (context.slotStage === 'keypad') {
          return {
            step: 'Enter an exact size',
            short: 'Enter a size',
            escape: 'closes exact entry'
          };
        }
        if (context.slotStage === 'exact') {
          return {
            step: 'Tab switches size · Enter places',
            short: 'Enter places',
            escape: 'closes exact entry'
          };
        }
        const radius = context.slotStage === 'radius';
        return {
          step: radius
            ? 'Pick the radius · or type center spacing, Tab, radius'
            : 'Pick the second center',
          short: radius ? 'Pick the radius' : 'Pick the second center',
          escape: 'cancels the slot'
        };
      }
      const shapeStep = SKETCH_DRAWING_STEPS[state.session.tool];
      return shapeStep
        ? {
            step: shapeStep,
            short:
              SKETCH_DRAWING_SHORT[state.session.tool] ??
              'Click the next point',
            escape: 'cancels the shape'
          }
        : {
            step: 'Click the next point · Enter finishes',
            short: 'Click the next point',
            escape
          };
    }
    if (state.session.pendingConstraint) {
      return {
        step: 'Pick geometry for the constraint',
        short: 'Pick geometry',
        escape
      };
    }
    return {
      step:
        SKETCH_TOOL_STEPS[state.session.tool] ??
        'Draw on the plane, or pick an entity to edit',
      short: SKETCH_TOOL_SHORT[state.session.tool] ?? 'Draw on the plane',
      escape
    };
  }
  if (context.editor) {
    return editorHints(context.editor);
  }
  if (state.phase === 'validating') {
    return { step: 'Checking the exact result…', short: 'Checking…', escape };
  }
  if (state.phase === 'failed') {
    // Shown, the refusal is its own row (Not built · Why?): no chip.
    return {
      step: failedStep(state.error, context.refusalShown),
      short: context.refusalShown ? null : 'Try another value',
      escape
    };
  }
  if (state.phase === 'exact-entry') {
    return {
      step: 'Type a value · Enter applies',
      short: 'Type a value',
      escape
    };
  }
  if (state.phase === 'dragging') {
    if (
      state.mode === 'face' &&
      state.op === 'resize-cylinder-radius' &&
      !state.error &&
      !state.priorRefusal &&
      state.radiusPreview !== 'built'
    ) {
      const checking = state.radiusPreview === 'checking';
      return {
        step: checking
          ? 'Checking this size… · release to finish or type an exact value'
          : 'Release to check this size · or type an exact value',
        short: checking ? 'Checking this size…' : 'Release to check',
        escape
      };
    }
    return { step: draggingStep(state), short: draggingShort(state), escape };
  }
  return {
    step: armedStep(
      state,
      dimensionMode,
      context.edgeNoun,
      context.offsetTotalOffered
    ),
    short: armedShort(state, dimensionMode),
    escape
  };
}

/**
 * The edit control's keys, as they act in its state: Enter applies only a
 * value that built, and Escape climbs its ladder (the explanation, then the
 * edit; the selection is the rung after the control closes).
 */
function editorHints(
  editor: NonNullable<CommandPromptContext['editor']>
): CommandPrompt {
  if (editor.explaining) return { step: '', short: null, escape: 'close' };
  switch (editor.state) {
    case 'ready':
      return { step: 'Enter apply', short: 'Enter applies', escape: 'cancel' };
    case 'checking':
      return { step: 'Checking…', short: 'Checking…', escape: 'cancel' };
    default:
      return { step: '', short: null, escape: 'cancel' };
  }
}

/**
 * The next move after a refused value. "Try another value" is offered only
 * when a different value could build: a stale selection fails at every value,
 * and so does a refusal whose size ladder already failed all the way down.
 */
function failedStep(
  error: CommandDiagnostic | null,
  refusalShown = false
): string {
  if (!error) return 'That value did not build. Try another.';
  const stale = isStaleSelectionError(error);
  const sizeRuledOut = refusalRulesOutSize(error);
  // Shown, the refusal carries its own ways out: the prompt keeps to keys.
  if (refusalShown) return '';
  return stale || sizeRuledOut
    ? error.message
    : `${error.message} Try another value.`;
}

/** The prompt as one line, ready for the status bar. */
export function commandPromptText(
  state: InteractionState,
  dimensionMode: DimensionMode = 'diameter',
  context: CommandPromptContext = {}
): string | null {
  const prompt = commandPrompt(state, dimensionMode, context);
  if (!prompt) {
    return null;
  }
  if (!prompt.escape) return prompt.step;
  return prompt.step
    ? `${prompt.step} · Esc ${prompt.escape}`
    : `Esc ${prompt.escape}`;
}

/**
 * The prompt as the stage's step chip says it (U13 owner decision 7): about
 * five words, or null while nothing is armed or the chip has nothing to add.
 * The full line (`commandPromptText`) stays the status summary's and the
 * chip's ⓘ.
 */
export function commandPromptChip(
  state: InteractionState,
  dimensionMode: DimensionMode = 'diameter',
  context: CommandPromptContext = {}
): string | null {
  return commandPrompt(state, dimensionMode, context)?.short ?? null;
}
