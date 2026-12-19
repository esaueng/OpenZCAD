import type { ProjectDocument, UserId } from '@openzcad/shared';

/**
 * The history a sketch opening started on: the ids of every undo and redo
 * entry the recording actor had when the sketch opened.
 *
 * A sketch takes over the workspace, so Undo and Redo inside it mean the
 * sketch's own work. Opening an empty sketch records nothing, so without a
 * boundary Undo there reverted whatever came before it, such as adding a
 * drawing sheet, out of sight (audit #6). Entry ids survive trimming and
 * normalization, so the boundary holds however the history is rewritten.
 */
export interface SketchHistoryBoundary {
  readonly entryIds: ReadonlySet<string>;
}

/** The `CommandManager` fields the boundary reads. */
export interface SketchHistorySource {
  readonly document: ProjectDocument;
  readonly actorUserId: UserId;
}

function actorHistory(source: SketchHistorySource) {
  const history = source.document.editHistory;
  return history?.actorUserId === source.actorUserId ? history : undefined;
}

/** The boundary for a sketch opening now, on the manager's history. */
export function sketchHistoryBoundary(
  source: SketchHistorySource | null | undefined
): SketchHistoryBoundary {
  const history = source ? actorHistory(source) : undefined;
  return {
    entryIds: new Set(history?.entries.map((entry) => entry.id) ?? [])
  };
}

/**
 * Whether the step Undo or Redo would take belongs to history from before
 * the sketch opened. Nothing to step is not a crossing: the spent command
 * says that itself.
 *
 * `announced` is the entry a notice's own Undo was offered for, taken when
 * it reported the step (`historyEntryToStep`): while that entry is still
 * the next to undo and was taken in the sketch (a History row deleted from
 * its menu, say), it is undone there, as the notice says it will be. A
 * later step in between, or history from before the sketch opened, keeps
 * the sketch's own rule.
 */
export function historyStepCrossesSketch(
  step: 'undo' | 'redo',
  source: SketchHistorySource | null | undefined,
  boundary: SketchHistoryBoundary | null,
  { announced = null }: { readonly announced?: string | null } = {}
): boolean {
  if (!source || !boundary) return false;
  const history = actorHistory(source);
  if (!history) return false;
  const entry =
    history.entries[step === 'undo' ? history.cursor - 1 : history.cursor];
  if (!entry) return false;
  if (boundary.entryIds.has(entry.id)) return true;
  if (announced !== null && entry.id === announced) return false;
  // Project controls remain available in a sketch. A later units change,
  // for example, still belongs to the project. Never skip over it. A
  // transaction can include a parameter alongside its sketch edit.
  return !entry.commandKinds?.some(
    (kind) =>
      kind.startsWith('sketch.') || kind.startsWith('reference-dimension.')
  );
}

/** The id of the entry Undo or Redo would step next, if any. */
export function historyEntryToStep(
  step: 'undo' | 'redo',
  source: SketchHistorySource | null | undefined
): string | null {
  const history = source ? actorHistory(source) : undefined;
  if (!history) return null;
  return (
    history.entries[step === 'undo' ? history.cursor - 1 : history.cursor]
      ?.id ?? null
  );
}

/** The refusal for a step that would leave the sketch's own history. */
export function sketchHistoryRefusal(step: 'undo' | 'redo'): string {
  return step === 'undo'
    ? 'Nothing to undo in this sketch · Finish it to undo earlier work'
    : 'Nothing to redo in this sketch · Finish it to redo earlier work';
}
