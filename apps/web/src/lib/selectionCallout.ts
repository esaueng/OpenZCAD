import type {
  SelectionActionId,
  SelectionCapability
} from './interaction/capabilities';
import type { CommandDiagnostic, OperationPhase } from './interaction/machine';
import type { LabelSegment } from './topologyLabels';
import {
  TOOL_META,
  toolDisabledReason,
  toolTitle,
  type ToolAvailability,
  type ToolId
} from './tools';
import { activeKeymap, toolCommandId } from './keymap';

/**
 * What answers "what did I pick, and what can I do with it": the pick's
 * name and key measurement, read at the head of the bar's guidance line,
 * and the verbs that act on that kind of pick, which take over the verb
 * rail while it is picked (components/SelectionRail).
 *
 * A pick that arms an operation (a face's offset or resize, an edge's
 * fillet) also carries that operation: its phase on the rail, its refusal
 * in the notice lane (design review F11).
 *
 * This module chooses what is said; `selectionCalloutView` builds the
 * viewport's own name label where a pick has no rail (it is a CSS2D label
 * the viewer positions every frame).
 */

/**
 * A verb is a selection action the tool card also offers, a tool, or
 * `edit-face`: an imported face's own edits (resize a hole, remove a
 * blend), which have no History step to open them from.
 */
export type SelectionCalloutVerbId =
  | `action:${SelectionActionId}`
  | `tool:${ToolId}`
  | 'edit-face'
  | 'text-on-face'
  | 'offset-faces';

/**
 * Text on a flat face, in one step: a sketch on the face with the text card
 * open and the word pinned where the face was picked. It shares the Sketch
 * verb's availability, since it is a sketch on the same face.
 */
function textOnFaceVerb(
  sketch: SelectionCalloutVerb,
  note: string | undefined
): SelectionCalloutVerb {
  const title = 'Sketch text on this face, centered where you picked it';
  return {
    id: 'text-on-face',
    label: 'Text',
    // What Sketch says about where its sketch will lie (a fixed plane on a
    // face a rebuild cannot find again) holds for the text's sketch too.
    title: sketch.disabled ? sketch.title : note ? `${title}. ${note}` : title,
    disabled: sketch.disabled,
    pressed: false
  };
}

/** `verbs` with Text after the face's Sketch verb, when it has one. */
function withTextAfterSketch(
  verbs: SelectionCalloutVerb[],
  sketchNote?: string
): SelectionCalloutVerb[] {
  const at = verbs.findIndex(
    (verb) => verb.id === 'tool:sketch' || verb.id === 'action:sketch-on-face'
  );
  return at < 0
    ? verbs
    : [
        ...verbs.slice(0, at + 1),
        textOnFaceVerb(verbs[at]!, sketchNote),
        ...verbs.slice(at + 1)
      ];
}

/**
 * An imported face with no edit of its own (a blind hole, a boss, a pocket):
 * its card still says what recognition found, or why it declined. Reading
 * needs no edit access, so it is never disabled.
 */
export function faceDetailsVerb(open: boolean): SelectionCalloutVerb {
  return {
    id: 'edit-face',
    label: 'Face details',
    title: 'What this imported face was recognized as, with its dimensions',
    disabled: false,
    pressed: open
  };
}

/**
 * The imported face's edit verb, drawn pressed while its card is open, and
 * disabled with the reason while the project cannot be edited here.
 */
export function editFaceVerb(
  open: boolean,
  disabledReason: string | null = null
): SelectionCalloutVerb {
  return {
    id: 'edit-face',
    label: 'Edit face',
    title:
      disabledReason ??
      'Resize a hole or remove a fillet on this imported face',
    disabled: disabledReason !== null,
    pressed: open
  };
}

export interface SelectionCalloutVerb {
  id: SelectionCalloutVerbId;
  label: string;
  /** Tooltip: what the verb does, or why it cannot run. */
  title: string;
  disabled: boolean;
  /** The verb is the operation already armed on the pick. */
  pressed: boolean;
}

export interface SelectionCalloutContent {
  /**
   * The name to show. Null keeps the viewer's own name for the pick (the
   * body, and the face or edge on it).
   */
  label: readonly LabelSegment[] | null;
  /**
   * What is picked, as an identity: two picks with one name (two upward
   * faces of a stepped body are both "Top face") still differ here.
   */
  pickKey?: string;
  /** The bodies the pick acts on: a held pick gives way once one is gone. */
  bodyIds?: readonly string[];
  /** The key measurement: area or diameter, length, or overall size. */
  detail?: string;
  /** When `detail` is a diameter, its value, so a drag can rewrite it live. */
  /** `scale` (I03): document to printed units, absent when they match. */
  detailDiameter?:
    { diameter: number; units: string; scale?: number } | undefined;
  verbs: readonly SelectionCalloutVerb[];
  /**
   * Where the chip hangs: over the selected body, or over the geometry a
   * History row brought into focus when no body is selected.
   */
  anchor: 'selection' | 'focus';
  onVerb(id: SelectionCalloutVerbId): void;
  /** Clears the selection; absent where there is nothing to clear. */
  onClear?: (() => void) | undefined;
  /** The operation the pick has armed, when it has armed one. */
  operation?: SelectionCalloutOperation | undefined;
}

/**
 * What the column-top operation chip used to say, said on the pick instead:
 * which phase the operation is in, why it refused and how to recover. Its
 * Fillet/Chamfer or Resize/Offset switch is the chip's own pressed verbs.
 */
export interface SelectionCalloutOperation {
  /** "Resize Body": the chip is announced as the "Resize Body operation". */
  title: string;
  phase?: OperationPhase | undefined;
  /** Context behind a named marker, such as a hash-anchored offset. */
  badge?: { label: string; detail: string } | undefined;
  error?: CommandDiagnostic | undefined;
  /** "Use 4 mm": commits the value the last passing preview showed. */
  keepLastValidLabel?: string | undefined;
  /** What the preview a refusal keeps on the stage shows (`shownSizeLabel`). */
  shownSizeLabel?: string | undefined;
  /** Edges on the body, when not all of them are picked yet. */
  selectAllEdgesCount?: number | undefined;
  onEditCulprit(featureId: string): void;
  onViewDetails(): void;
  /** Present only while a refused rebuild is held to save as a reproduction. */
  onSaveReproduction?: (() => void) | undefined;
  onChooseRim?: (choice: 'chamfer' | 'draft') => void;
  onKeepLastValid(): void;
  onSelectAllEdges(): void;
}

export type SelectionCalloutKind =
  'face' | 'faces' | 'edges' | 'body' | 'bodies' | 'region' | 'regions';

export interface SelectionCalloutVerbInput {
  kind: SelectionCalloutKind;
  /**
   * The face's own capabilities while the interaction machine holds the
   * face (the same list the tool card draws its actions from). Absent when
   * the machine is not on the face, so only tools can be offered.
   */
  faceCapabilities?: readonly SelectionCapability[] | null;
  /** The machine holds the picked edges, so Fillet/Chamfer switch its op. */
  edgesArmed?: boolean;
  /**
   * A single edge pick lies on a smooth outline of one flat face, so the
   * whole outline can be taken in one step.
   */
  chamferChainAvailable?: boolean;
  /**
   * The picked face is bounded by edges a fillet or chamfer can take, and
   * picking them arms the edge handle (direct manipulation is on). Offers
   * Fillet edges and Chamfer edges on the face itself.
   */
  faceEdgesAvailable?: boolean;
  /**
   * The face's body can be resized from it (a primitive's face), which is
   * the edit a face drag makes first; Offset then moves the face alone.
   */
  resizeBody?: boolean;
  /** The selection action already armed, drawn pressed. */
  pressedAction?: SelectionActionId | null;
  /**
   * A face set's Offset (M07): offered on two or more picked faces, disabled
   * with the reason when the set cannot move together (faces on several
   * bodies, a curved face), and drawn pressed while its handle is armed.
   */
  faceSetOffset?: { disabledReason: string | null; pressed: boolean };
  /**
   * Why the pick cannot be a datum's source (Plane on a flat face, Axis on
   * a round face or an edge): a face or edge with no identity a rebuild can
   * find again, or a curved edge. The datum verb is then disabled with it.
   */
  datumRefusal?: string | null;
  /**
   * The picked face's kind, read from its topology: what the tools are
   * chosen by when the machine does not hold the face (direct manipulation
   * off). Absent, a face is offered the tools any face takes a start from.
   * A cone turns about an axis as a cylinder does, but takes no thread.
   */
  faceSurface?: 'planar' | 'cylindrical' | 'conical' | 'other';
  availability: ToolAvailability;
}

/** Shorter names for actions whose tool-card label repeats the pick. */
const ACTION_LABELS: Partial<Record<SelectionActionId, string>> = {
  'resize-body': 'Resize',
  'offset-face': 'Offset',
  'sketch-on-face': 'Sketch'
};

/**
 * A cylinder's own edit is named by the quantity its drag and keypad enter:
 * Diameter by default, Radius once the value chip is switched to R.
 */
function radialFaceLabel(capability: SelectionCapability): string {
  return capability.valueKind === 'radius' ? 'Radius' : 'Diameter';
}

function actionVerb(
  capability: SelectionCapability,
  pressedAction: SelectionActionId | null | undefined
): SelectionCalloutVerb {
  return {
    id: `action:${capability.action}`,
    label:
      capability.action === 'resize-radial-face'
        ? radialFaceLabel(capability)
        : (ACTION_LABELS[capability.action] ?? capability.label),
    title: capability.disabledReason ?? capability.note ?? capability.label,
    disabled: !capability.enabled,
    pressed: pressedAction === capability.action
  };
}

/** Shorter names for tools whose palette label is long for a pick's card. */
const TOOL_VERB_LABELS: Partial<Record<ToolId, string>> = {
  'axis-rotate': 'Rotate',
  'linear-pattern': 'Pattern',
  'datum-plane': 'Plane',
  'datum-axis': 'Axis'
};

function toolVerb(
  tool: ToolId,
  availability: ToolAvailability
): SelectionCalloutVerb {
  return {
    id: `tool:${tool}`,
    label: TOOL_VERB_LABELS[tool] ?? TOOL_META[tool].label,
    title: toolTitle(
      tool,
      availability,
      activeKeymap().label(toolCommandId(tool)) ?? null
    ),
    disabled: toolDisabledReason(tool, availability) !== null,
    pressed: false
  };
}

/**
 * Fillet or chamfer every edge around the picked face. Picking a face and
 * asking for its edges is how a whole rim is taken in one step, instead of
 * shift-clicking each line and arc a filleted outline is stored as.
 */
function faceEdgeVerbs(
  input: SelectionCalloutVerbInput
): SelectionCalloutVerb[] {
  if (!input.faceEdgesAvailable) return [];
  const ids = {
    fillet: 'action:fillet-face-edges',
    chamfer: 'action:chamfer-face-edges'
  } as const;
  return (['fillet', 'chamfer'] as const).map((op): SelectionCalloutVerb => {
    const reason = toolDisabledReason(op, input.availability);
    return {
      id: ids[op],
      label: `${TOOL_META[op].label} edges`,
      title: reason ?? `${TOOL_META[op].label} every edge around this face`,
      disabled: reason !== null,
      pressed: false
    };
  });
}

function edgeVerb(
  op: 'fillet' | 'chamfer',
  input: SelectionCalloutVerbInput
): SelectionCalloutVerb {
  if (!input.edgesArmed) {
    return toolVerb(op, input.availability);
  }
  return {
    id: `action:${op}`,
    label: TOOL_META[op].label,
    title: TOOL_META[op].hint,
    disabled: false,
    pressed: input.pressedAction === op
  };
}

/**
 * The verbs for a pick, in the order they are usually reached for (U09 §5):
 * a face offers its own edit (Resize and Offset on a primitive, Offset, or
 * Radius on a cylinder) and the tools that take it — Sketch, Text, Hole, Shell,
 * Draft, Thicken and Plane for a flat face, Thread, Axis and Shell for a
 * cylinder, Axis and Shell for a cone;
 * several faces (a box sweep or Shift picks) Offset, Shell and Draft; edges Fillet, Chamfer and
 * Axis; a body Move, Rotate, Scale, Mirror, Split, Pattern and Solid
 * offset; several bodies the booleans and Move; a sketch region Extrude,
 * Revolve, Sweep and Loft. The verb rail shows them all, in this order.
 */
export function selectionCalloutVerbs(
  input: SelectionCalloutVerbInput
): SelectionCalloutVerb[] {
  const { availability } = input;
  const tools = (...ids: ToolId[]) =>
    ids.map((tool) => {
      const verb = toolVerb(tool, availability);
      return (tool === 'datum-plane' || tool === 'datum-axis') &&
        input.datumRefusal
        ? { ...verb, disabled: true, title: input.datumRefusal }
        : verb;
    });
  switch (input.kind) {
    case 'face': {
      const capabilities = input.faceCapabilities ?? [];
      if (capabilities.length === 0) {
        const byKind = (() => {
          switch (input.faceSurface) {
            case 'planar':
              return withTextAfterSketch(
                tools(
                  'sketch',
                  'hole',
                  'shell',
                  'draft',
                  'thicken',
                  'datum-plane'
                )
              );
            case 'cylindrical':
              return tools('thread', 'datum-axis', 'shell');
            case 'conical':
              return tools('datum-axis', 'shell');
            case 'other':
              return tools('shell');
            default:
              return tools('sketch', 'hole', 'shell');
          }
        })();
        return [...byKind, ...faceEdgeVerbs(input)];
      }
      const verbs = withTextAfterSketch(
        capabilities.map((capability) =>
          actionVerb(capability, input.pressedAction)
        ),
        capabilities.find(
          (capability) => capability.action === 'sketch-on-face'
        )?.note
      );
      if (input.resizeBody) {
        // The switch the column-top chip carried as "Resize body | Offset
        // Face": pressed here, it is the one the drag will make.
        verbs.unshift({
          id: 'action:resize-body',
          label: ACTION_LABELS['resize-body']!,
          title: 'Resize the body from this face',
          disabled: false,
          pressed: input.pressedAction === 'resize-body'
        });
      }
      // The face's own edits, then its edges, then the tools it starts.
      verbs.push(...faceEdgeVerbs(input));
      // A face that takes a sketch is flat, and a flat face takes every tool
      // that starts from one.
      if (
        capabilities.some(
          (capability) => capability.action === 'sketch-on-face'
        )
      ) {
        verbs.push(
          ...tools('hole', 'shell', 'draft', 'thicken', 'datum-plane')
        );
      } else if (
        capabilities.some(
          (capability) => capability.action === 'resize-radial-face'
        )
      ) {
        // A shaft or bore is what Thread is for: it leads the tools.
        verbs.push(...tools('thread', 'datum-axis', 'shell'));
      }
      return verbs;
    }
    case 'faces':
      return [
        ...(input.faceSetOffset
          ? [
              {
                id: 'offset-faces' as const,
                label: 'Offset',
                title:
                  input.faceSetOffset.disabledReason ??
                  'Push or pull these faces together by one distance',
                disabled: input.faceSetOffset.disabledReason !== null,
                pressed: input.faceSetOffset.pressed
              }
            ]
          : []),
        ...tools('shell', 'draft')
      ];
    case 'edges':
      return [
        edgeVerb('fillet', input),
        edgeVerb('chamfer', input),
        ...(input.edgesArmed && input.chamferChainAvailable
          ? [
              {
                id: 'action:chamfer-chain' as const,
                label: 'Chamfer whole outline',
                title: 'Chamfer every edge of this smooth outline together',
                disabled: false,
                pressed: false
              }
            ]
          : []),
        ...tools('datum-axis')
      ];
    // No Shell: it starts from the faces it opens, so a face's card offers
    // it, and from a body it would have no body to keep.
    case 'body':
      return tools(
        'transform',
        'axis-rotate',
        'scale',
        'mirror',
        'split',
        'linear-pattern',
        'solid-offset'
      );
    case 'bodies':
      return tools('union', 'subtract', 'intersect', 'transform');
    // A region's tools that start from one profile; Loft takes it as its
    // first section and asks for the next (a pick never spans two
    // sketches, so two picked regions are never a loft's sections). Pattern
    // and Move take bodies: a sketch moves from its own History row.
    case 'region':
      return tools('extrude', 'revolve', 'sweep', 'loft');
    // Several regions of one sketch: only Extrude takes them together.
    case 'regions':
      return tools('extrude');
  }
}
