/**
 * The status line after a command lands. Command labels are imperative
 * because they name what Undo will undo (the menu's "Undo Add box"); shown alone as the
 * outcome they read as a menu item — "Add box", "Drill hole", "Transform
 * body" — next to sentences like "Created Cozy Gecko." This turns the label
 * into the sentence the user would expect, leaving the label itself alone.
 */

const PAST_TENSE: Record<string, string> = {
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
  resume: 'Resumed',
  revolve: 'Revolved',
  roll: 'Rolled',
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

export function commandOutcomeMessage(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return trimmed;
  if (/[.!?]$/.test(trimmed)) return trimmed;
  const [verb, ...rest] = trimmed.split(/\s+/);
  // "Boolean subtract": the operation is the second word.
  if (verb!.toLowerCase() === 'boolean' && rest.length > 0) {
    const operation = rest[0]!.toLowerCase();
    if (operation === 'subtract') return 'Subtracted bodies.';
    if (operation === 'intersect') return 'Intersected bodies.';
    return 'United bodies.';
  }
  // "Helical sweep profile": what it adds is a coil, not a profile.
  if (/^helical sweep\b/i.test(trimmed)) return 'Coiled the profile.';
  const past = PAST_TENSE[verb!.toLowerCase()];
  // "Move and scale body": both verbs take the past tense.
  const second =
    rest[0]?.toLowerCase() === 'and' && rest[1]
      ? PAST_TENSE[rest[1].toLowerCase()]
      : undefined;
  if (past && second) {
    const object = rest.slice(2).join(' ');
    return `${past} and ${second.toLowerCase()}${object ? ` ${object}` : ''}.`;
  }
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
  label: string | null | undefined
): string {
  const verb = step === 'undo' ? 'Undid' : 'Redid';
  const trimmed = label?.trim().replace(/[.!?]+$/, '') ?? '';
  return trimmed ? `${verb} ${trimmed}.` : `${verb} the last change.`;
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
