/**
 * A running command's Options, open on a phone's stage, stand over the
 * lane the model panels share above the bar (#2472). A panel asked for
 * there gives them way, as the Tools drawer does: they fold, and their
 * summary (the bar's operation or Options button) opens them again. The
 * values they show are the command's own state, not the disclosure's, so
 * folding loses nothing typed or chosen.
 */
const OPEN_COMMAND_OPTIONS =
  '.in-place-command > details.in-place-command-parameters[open]';

/** Folds the open Options of any command bar in `root`; true if one was. */
export function foldCommandOptions(
  root: ParentNode | null | undefined
): boolean {
  if (!root) return false;
  const open = root.querySelectorAll<HTMLDetailsElement>(OPEN_COMMAND_OPTIONS);
  for (const details of open) details.open = false;
  return open.length > 0;
}
