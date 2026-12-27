/**
 * A running command's Options, open on a phone's stage, stand over the
 * lane the model panels share above the bar (#2472). A panel asked for
 * there gives them way, as the Tools drawer does: they fold, and their
 * summary (the bar's operation or Options button) opens them again. The
 * values they show are the command's own state, not the disclosure's, so
 * folding loses nothing chosen or applied.
 *
 * An entry still being typed is the field's own until it is left: leaving
 * applies it, or drops it when refused. Folding the Options under it would
 * take the focus away and end it, so Options with focus inside a field
 * holding an entry in progress (marked by the field) stay open: a Ctrl chord such
 * as Ctrl+\ reaches the workspace from a field. A tap on a panel's button
 * has already left the field.
 */
const OPEN_COMMAND_OPTIONS =
  '.in-place-command details.in-place-command-parameters[open]';

/**
 * Marks a value field (with its define offer) holding an entry not yet
 * applied, or refused.
 */
export const ENTRY_PENDING_ATTRIBUTE = 'data-entry-pending';

/**
 * Folds the open Options of any command bar in `root`, except those holding
 * an entry in progress; true if any folded.
 */
export function foldCommandOptions(
  root: ParentNode | null | undefined,
  /** Set on each folded disclosure first: why it closes, for its toggle. */
  reason?: string
): boolean {
  if (!root) return false;
  const focused =
    typeof document === 'undefined' ? null : document.activeElement;
  let folded = false;
  for (const details of root.querySelectorAll<HTMLDetailsElement>(
    OPEN_COMMAND_OPTIONS
  )) {
    if (
      focused?.closest(`[${ENTRY_PENDING_ATTRIBUTE}]`) &&
      details.contains(focused)
    ) {
      continue;
    }
    if (reason) details.setAttribute(reason, '');
    details.open = false;
    folded = true;
  }
  return folded;
}

/**
 * Where the open Options of a command bar over `canvas` stand: its value
 * chips in the model come out from under them, as from any panel's.
 */
export function openCommandOptionsRects(canvas: Element): DOMRect[] {
  return [
    ...(canvas
      .closest('.workspace')
      ?.querySelectorAll(
        '.command-bar-lane details[open] > .in-place-command-options-panel'
      ) ?? [])
  ].map((panel) => panel.getBoundingClientRect());
}
