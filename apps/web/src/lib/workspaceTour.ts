/**
 * The modeling guide: a first-model tour over the live workspace.
 *
 * Four steps, one per leg of the modeling loop: make a shape, select to
 * edit, the history, export. It is offered once per device, in a project
 * that OPENS empty, and the step reached is kept per device, so a second
 * empty project picks up where the first left off (13 November review I16).
 *
 * The empty stage already invites the first step (WorkspaceEmptyState:
 * Box, Sketch, Import), so the guide's card never shares the stage with
 * it: it waits for the first shape, made or imported, and opens on the step
 * after it, with the first already ticked (`showsWorkspaceTour`). Its first
 * card used to say "click Box" over an invitation saying the same thing,
 * stood over that invitation's Box on a short stage, and kept saying it
 * while a STEP file was coming in (owner review, December 2026). The first
 * step stays in the list (Help's copy of it, the progress) as the one the
 * user has done by the time the card arrives.
 *
 * Every step completes itself the moment the user does the thing, and a
 * step already done is passed over: a tour that advances on real actions
 * teaches the workspace; one that only pages through text teaches the
 * tour. Next moves on from any step by hand.
 *
 * Kept pure: the component owns rendering and the index; App owns the
 * signals; this module owns what the steps are, when one is done and when
 * the guide shows at all.
 */

export type WorkspaceTourStepId = 'create' | 'inspect' | 'history' | 'export';

/** What the workspace can observe about the user's progress. */
export interface WorkspaceTourSignals {
  featureCount: number;
  /** A face, edge, or body is currently selected in the viewport. */
  hasSelection: boolean;
  /** The History panel is on screen, docked or floating. */
  historyOpen: boolean;
  /** The export dialog has been opened at least once this session. */
  exportSeen: boolean;
}

/** A command's live key as shown, or undefined when it is unbound. */
export type TourKeyLabel = (commandId: string) => string | undefined;

/**
 * A step's words: the compact workspace's own wording where it has one
 * (`compact`, U12), where there is no rail; otherwise the touch wording on
 * a device that only takes touch (`touch`), where there is no key to press
 * or button to right-click.
 */
export function tourStepBody(
  step: WorkspaceTourStep,
  keyLabel: TourKeyLabel,
  touch = false,
  frame: 'phone' | 'tablet' | null = null
): string {
  if (frame === 'tablet' && step.tabletBody) return step.tabletBody;
  if (frame && step.compactBody) return step.compactBody;
  if (touch) return step.touchBody;
  return typeof step.body === 'function' ? step.body(keyLabel) : step.body;
}

export interface WorkspaceTourStep {
  id: WorkspaceTourStepId;
  title: string;
  /**
   * One or two short sentences: the card stands over the stage, and every
   * word of it is read instead of the model. A body that names a key takes
   * the live label (`useKeymap`), so a remap is what the guide teaches; read
   * it through `tourStepBody`.
   */
  body: string | ((keyLabel: TourKeyLabel) => string);
  /**
   * The same lesson for a finger: tap rather than click, a held row rather
   * than a right-click (I12).
   */
  touchBody: string;
  /**
   * The lesson in the compact workspace (U12 slice 5), for a step whose
   * chrome is not there: it has no rail, and its panels open in a sheet.
   */
  compactBody?: string;
  /** The same where the tablet frame puts that chrome somewhere else. */
  tabletBody?: string;
  /**
   * The one control the step needs, marked while the step is up (null for
   * none). A control, never a region: ringing the whole tool rail and its
   * More tools button read as a drop zone round half the screen (owner
   * review), and the panel History opens needs no ring to be seen.
   */
  targetSelector: string | null;
  /**
   * The same control in the compact workspace (U12), where the desktop's
   * History button and File menu are not drawn: ringing those hidden ones
   * gave the visible History tab and More no cue (preview check on #2605).
   * Absent where the step marks nothing there either.
   */
  compactTargetSelector?: string;
  /**
   * For a step whose action reveals what it talks about: once the signals
   * show that action done (`done`), the step stays up with its tips, until
   * Next, and marks `targetSelector` (null for nothing) instead. Advancing
   * the moment History opened took its tips away with it, as the panel was
   * still arriving (13 November review I16).
   */
  holdAfter?: {
    done(signals: WorkspaceTourSignals): boolean;
    targetSelector: string | null;
  };
  /** True when the signals show the user already did this step's action. */
  isComplete(signals: WorkspaceTourSignals): boolean;
  /**
   * True when the change from `before` to `after` is this step's action,
   * done while the step is the one showing. For a step whose lesson is not
   * its action alone: a state that merely holds when the step comes up
   * (History left open earlier) does not skip what the step has to say.
   */
  completesOn?(
    before: WorkspaceTourSignals,
    after: WorkspaceTourSignals
  ): boolean;
}

export const WORKSPACE_TOUR_STEPS: readonly WorkspaceTourStep[] = [
  {
    id: 'create',
    title: 'Make a shape',
    // Done before the card can show (it waits for a shape); Help lists it,
    // and it names the invitation in the middle of the stage, not the rail.
    body: (keyLabel) => {
      const key = (id: string, name: string) => {
        const chord = keyLabel(id);
        return chord ? `${name} (${chord})` : name;
      };
      return `Start in the middle of the stage: ${key('tool-box', 'Box')}, ${key('tool-sketch', 'Sketch')}, or import a file.`;
    },
    touchBody:
      'Start in the middle of the stage: Box, Sketch, or import a file.',
    targetSelector: null,
    isComplete: (signals) => signals.featureCount > 0
  },
  {
    id: 'inspect',
    title: 'Select to edit',
    body: 'Click a face or an edge. Its card edits it exactly: drag the handle, or click a value to type one.',
    touchBody:
      'Tap a face or an edge. Its card edits it exactly: drag the handle, or tap a value to type one.',
    targetSelector: null,
    isComplete: (signals) => signals.hasSelection
  },
  {
    id: 'history',
    title: 'The history is the model',
    body: 'History lists every feature in build order. Drag a grip to reorder, right-click a row for actions, or roll back with its clock.',
    touchBody:
      'History lists every feature in build order. Drag a grip to reorder, touch and hold a row for actions, or roll back with its clock.',
    compactBody:
      'History, on the bottom bar, lists every feature in build order. Tap a step to edit it, swipe it for more, drag its grip to reorder.',
    tabletBody:
      'History, on the left rail, lists every feature in build order. Tap a step to edit it, swipe it for more, drag its grip to reorder.',
    // History's button in the rail, while the panel is closed; the compact
    // workspace's History tab on its panel bar.
    targetSelector: '.rail-panels [aria-label="History panel"]',
    compactTargetSelector: '.compact-tabs [aria-label="History"]',
    // Never done ahead of time: the step is how the user learns the history
    // is the model, so it is always shown. The tips stay over the open panel
    // until Next, whether it opened by default or through the rail.
    isComplete: () => false,
    holdAfter: {
      done: (signals) => signals.historyOpen,
      targetSelector: null
    }
  },
  {
    id: 'export',
    title: 'Take it with you',
    body: 'File › Export writes STEP, STL, 3MF and DXF. Your project autosaves on this device.',
    touchBody:
      'File › Export writes STEP, STL, 3MF and DXF. Your project autosaves on this device.',
    compactBody:
      'More › Project & file › Export writes STEP, STL, 3MF and DXF. Your project autosaves on this device.',
    // File, at the top bar's start: the step named Export but showed where
    // to find it nowhere (I16). The compact header keeps File under More.
    targetSelector: '.file-menu > summary',
    compactTargetSelector: '.compact-actions > [aria-label="More"]',
    isComplete: (signals) => signals.exportSeen
  }
];

/**
 * The first step at or after `index` the user has NOT already completed —
 * `WORKSPACE_TOUR_STEPS.length` when everything from `index` on is done.
 * Only forward: a selection that is later cleared does not send the tour
 * backwards to re-teach selecting.
 */
export function advanceThroughCompleted(
  index: number,
  signals: WorkspaceTourSignals
): number {
  let next = index;
  while (
    next < WORKSPACE_TOUR_STEPS.length &&
    WORKSPACE_TOUR_STEPS[next]!.isComplete(signals)
  ) {
    next += 1;
  }
  return next;
}

/**
 * Where the tour stands after the signals change from `before` to `after`:
 * past the step at `index` when the change is the action that step asks for
 * (`completesOn`), then past every step the user has already done.
 */
export function advanceOnSignals(
  index: number,
  before: WorkspaceTourSignals,
  after: WorkspaceTourSignals
): number {
  const acted = WORKSPACE_TOUR_STEPS[index]?.completesOn?.(before, after);
  return advanceThroughCompleted(acted ? index + 1 : index, after);
}

/**
 * What the step at `index` marks under these signals: what its action
 * revealed once that is done, otherwise its own target — the compact
 * workspace's own control there (`compact`), never a hidden desktop one.
 */
export function tourStepTarget(
  index: number,
  signals: WorkspaceTourSignals,
  compact = false
): string | null {
  const step = WORKSPACE_TOUR_STEPS[index];
  if (!step) return null;
  if (step.holdAfter?.done(signals)) return step.holdAfter.targetSelector;
  return compact ? (step.compactTargetSelector ?? null) : step.targetSelector;
}

/** What decides whether the guide's card is on the stage at all. */
export interface WorkspaceTourGate {
  /** The project opened empty on this device, or the guide was asked for. */
  eligible: boolean;
  /** Finished or closed on this device. */
  dismissed: boolean;
  /**
   * Bodies on the stage: the first shape, made or imported. Not features:
   * a finished sketch is a History step with no face or edge to select,
   * and the guide opened on "Select to edit" over it (review on #2605).
   */
  bodyCount: number;
  /** A file is on its way into this project (an import or a restore). */
  incoming: boolean;
  /** Editing is locked (a viewer, a read-only revision). */
  locked: boolean;
  /** A sketch is open: the guide's lessons are about the solid. */
  sketching: boolean;
}

/**
 * Whether the guide's card shows. Only once the project has a body: until
 * then the empty stage's invitation is the first step, and a card repeating
 * it, covering it, or contradicting a file on its way in is noise. Opened
 * by hand on an empty project, it waits for that shape the same way (App
 * says so). A file coming in hides it whatever the step: the import is the
 * user's task then, and its progress has the stage's foot.
 */
export function showsWorkspaceTour(gate: WorkspaceTourGate): boolean {
  return (
    gate.eligible &&
    !gate.dismissed &&
    !gate.locked &&
    !gate.sketching &&
    !gate.incoming &&
    gate.bodyCount > 0
  );
}
