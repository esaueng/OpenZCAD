/**
 * The status line after a command lands. Command labels are imperative
 * because they name what Undo will undo (the menu's "Undo Add box"); shown alone as the
 * outcome they read as a menu item — "Add box", "Drill hole", "Transform
 * body" — next to sentences like "Created Cozy Gecko." This turns the label
 * into the sentence the user would expect, leaving the label itself alone.
 */

import type { WorkspaceMode } from './panelState';
import { UNDO_FLOOR_TRIMMED_REASON } from './toasts';

export const PAST_TENSE: Readonly<Record<string, string>> = {
  add: 'Added',
  chamfer: 'Chamfered',
  configure: 'Configured',
  delete: 'Deleted',
  describe: 'Described',
  draft: 'Drafted',
  drill: 'Drilled',
  edit: 'Edited',
  extrude: 'Extruded',
  fillet: 'Filleted',
  hide: 'Hid',
  import: 'Imported',
  loft: 'Lofted',
  mirror: 'Mirrored',
  move: 'Moved',
  offset: 'Offset',
  remove: 'Removed',
  rename: 'Renamed',
  reorder: 'Reordered',
  resume: 'Resumed',
  revolve: 'Revolved',
  roll: 'Rolled',
  rotate: 'Rotated',
  scale: 'Scaled',
  set: 'Set',
  shell: 'Shelled',
  show: 'Showed',
  split: 'Split',
  suppress: 'Suppressed',
  sweep: 'Swept',
  thicken: 'Thickened',
  transform: 'Moved',
  update: 'Updated'
};

/** The past tense of `word`, read only from the table's own entries. */
function pastTense(word: string): string | undefined {
  const key = word.toLowerCase();
  return Object.hasOwn(PAST_TENSE, key) ? PAST_TENSE[key] : undefined;
}

export function commandOutcomeMessage(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return trimmed;
  const [verb, ...rest] = trimmed.split(/\s+/);
  if (/[.!?]$/.test(trimmed)) {
    // A sentence ("Filleted 1 edge at 1 mm.") already says what happened.
    // A label still led by one of the table's imperative verbs is a command
    // whose name ends in punctuation ("Reorder Offset vent!", #3055): it
    // takes the past tense, and the name's own mark ends the sentence.
    const past = pastTense(verb!);
    return past && rest.length > 0 ? `${past} ${rest.join(' ')}` : trimmed;
  }
  // "Boolean subtract": the operation is the second word.
  if (verb!.toLowerCase() === 'boolean' && rest.length > 0) {
    const operation = rest[0]!.toLowerCase();
    if (operation === 'subtract') return 'Subtracted bodies.';
    if (operation === 'intersect') return 'Intersected bodies.';
    return 'United bodies.';
  }
  // "Helical sweep profile": what it adds is a coil, not a profile.
  if (/^helical sweep\b/i.test(trimmed)) return 'Coiled the profile.';
  // A scaled transform's label ("Move and scale body", "Move, rotate and
  // scale body"): every verb of the list takes the past tense. Only those
  // exact labels, so a feature name inside another label ("Rename and
  // Rotate to Bracket") is never read as a verb.
  const list =
    /^(Move|Rotate|Scale)((?:, (?:rotate|scale))*) and (rotate|scale) body$/.exec(
      trimmed
    );
  if (list) {
    const others = [...list[2]!.split(', ').filter(Boolean), list[3]!].map(
      (word) => pastTense(word)!.toLowerCase()
    );
    const phrase = `${[pastTense(list[1]!)!, ...others.slice(0, -1)].join(', ')} and ${others[others.length - 1]}`;
    return `${phrase} body.`;
  }
  const past = pastTense(verb!);
  if (past && rest.length > 0) {
    return `${past} ${rest.join(' ')}.`;
  }
  if (past) {
    return `${past}.`;
  }
  // "Union", "Linear pattern": a feature named by what it is, not a verb.
  return `${trimmed} added.`;
}

/**
 * The status after Undo or Redo: what happened, not the command to do it.
 * "Undo Add box" in the toast read as an instruction (13 November review
 * I22); it says "Undid Add box." instead.
 */
export function historyStepMessage(
  step: 'undo' | 'redo',
  label: string | null | undefined,
  /** What a parameter's row calls it ("Hole radius" for `hole_r`). */
  parameterLabel: (name: string) => string = (name) => name
): string {
  const verb = step === 'undo' ? 'Undid' : 'Redid';
  const trimmed = label?.trim().replace(/[.!?]+$/, '') ?? '';
  // A label with a setting in it is not a noun: "Undid Set parameter width."
  const parameter = /^Set parameter (\S+)$/.exec(trimmed)?.[1];
  if (parameter) return `${verb} the ${parameterLabel(parameter)} change.`;
  const units = /^Show lengths in (.+)$/.exec(trimmed)?.[1];
  if (units) return `${verb} the change to ${units}.`;
  return trimmed ? `${verb} ${trimmed}.` : `${verb} the last change.`;
}

/**
 * Undo or Redo pressed with no step left: nothing happened, and it says so.
 * `floorTrimmed`: older steps were dropped, so there was something to undo.
 */
export function nothingToStepMessage(
  step: 'undo' | 'redo',
  floorTrimmed = false
): string {
  return floorTrimmed ? `${UNDO_FLOOR_TRIMMED_REASON}.` : `Nothing to ${step}.`;
}

/**
 * Undo or Redo pressed over a failed edit discards the failure and leaves
 * history alone; the status says both, so nobody hunts for a reverted step.
 */
export function discardedRefusalMessage(
  step: 'undo' | 'redo',
  title: string
): string {
  return `Discarded the failed ${title} · nothing was ${step === 'undo' ? 'undone' : 'redone'}.`;
}

/** The CommandManager getters `historyStepElsewhere` reads. */
export type HistoryStepSource = Record<
  | 'canUndo'
  | 'canRedo'
  | `${'undo' | 'redo'}Is${'Drawing' | 'Assembly' | 'Parameter' | 'DisplayUnits'}Only`,
  boolean
> &
  Record<'undoLabel' | 'redoLabel', string | null>;

/**
 * #2114: Draw and Assemble step only their own history entries, and Tweak
 * only parameter edits, so an entry made elsewhere hides every step behind
 * it. Names that entry and the workspace that steps it, or null when this
 * workspace can step it, nothing is left to step, or that workspace is
 * `locked` here (a seat cannot be sent where it cannot go).
 */
export function historyStepElsewhere(
  step: 'undo' | 'redo',
  mode: WorkspaceMode,
  source: HistoryStepSource,
  locked: (owner: WorkspaceMode) => boolean = () => false
): string | null {
  if (
    !source[step === 'undo' ? 'canUndo' : 'canRedo'] ||
    source[`${step}IsDisplayUnitsOnly`]
  )
    return null;
  const [owner, noun, place]: [WorkspaceMode, string, string] = source[
    `${step}IsDrawingOnly`
  ]
    ? ['drawing', 'drawing', 'Draw']
    : source[`${step}IsAssemblyOnly`]
      ? ['assemble', 'assembly', 'Assemble']
      : source[`${step}IsParameterOnly`]
        ? ['tweak', 'model', 'Tweak']
        : ['build', 'model', 'Build'];
  // Build steps every entry; View steps none and says so itself.
  if (mode === owner || mode === 'build' || mode === 'view' || locked(owner))
    return null;
  const label = source[`${step}Label`]?.trim().replace(/[.!?]+$/, '');
  return `${step === 'undo' ? 'Undo' : 'Redo'} the ${noun}'s ${label || 'last change'} in ${place} first`;
}
