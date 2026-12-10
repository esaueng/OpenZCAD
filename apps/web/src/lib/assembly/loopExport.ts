import { bodySourceMap } from '@openzcad/document-core';
import {
  assemblyOpenLoopMessage,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { panelAssemblyView } from './assemblyView';
import { openLoopWarnings } from './loopDrive';

/**
 * AS09 slice 4: why an export cannot place the assembly's parts, or null.
 * An export writes each part a body shows at its solved pose from the
 * stored joint values (AS04). While Assemble warns that a loop of the
 * active configuration does not close at the saved values, the file would
 * describe it open: the export is refused instead, whole.
 *
 * Owner decision, option A: this is Assemble's own answer, not a guess at
 * the parts the exact writer builds. It builds the view Assemble's panel
 * builds (`panelAssemblyView`) of the document handed to the export, the
 * one the worker writes, at the saved values the export writes (a drag or
 * a scrubbed study frame is never written), and takes the loops it warns
 * about (`openLoopWarnings`, the warning on each of their joints). Where
 * Assemble shows no warning, the export goes through as on `main`.
 *
 * Not checked here: an assembly with a part pinned to another
 * configuration row. The panel draws that part from its row's build, which
 * this document does not hold, so the loops it shows cannot be known here;
 * a missing body can even turn a block the solver declines into an "open"
 * one. Nor is an export of another configuration row (#2897). The exact
 * writer checks both, and every other set it places, against the parts it
 * places itself (`exportOpenLoopRefusal` in the kernel adapter, #2898).
 *
 * Only an export that may write a part is refused: `bodyIds` empty means
 * every shown body, and a body a part's body was made into may stand for
 * that part.
 * Kept out of the exact kernel's chunks: the geometry worker client asks
 * this, from its own lazy chunk, before it sends the export.
 */
export function exportLoopRefusal(
  document: ProjectDocument,
  bodyIds: readonly BodyId[],
  rowId?: string | null
): string | null {
  const set = document.assembly;
  if (!set || set.components.length === 0 || set.joints.length === 0)
    return null;
  const table = document.configurations;
  // Another row as the writer takes one: a row of the table that is not
  // the active one. Any other id exports the active row.
  if (
    typeof rowId === 'string' &&
    rowId !== table?.activeRowId &&
    table?.rows.some((entry) => entry.id === rowId)
  )
    return null;
  // A part pinned to another row, as Assemble draws it
  // (`assemblyRowDrawnParts`): a row of the table that is not the active one.
  if (
    table &&
    set.components.some(
      (c) =>
        c.configurationId !== undefined &&
        c.configurationId !== table.activeRowId &&
        table.rows.some((entry) => entry.id === c.configurationId)
    )
  )
    return null;
  if (bodyIds.length > 0) {
    const parts = new Set<BodyId>(set.components.map((c) => c.bodyId));
    const sources = bodySourceMap(document);
    const ofPart = (bodyId: BodyId): boolean => {
      const seen = new Set<BodyId>();
      for (let at: BodyId | null = bodyId; at && !seen.has(at);) {
        if (parts.has(at)) return true;
        seen.add(at);
        at = sources.get(at) ?? null;
      }
      return false;
    };
    if (!bodyIds.some(ofPart)) return null;
  }
  const view = panelAssemblyView(document);
  const open = view && openLoopWarnings(view.loops)[0];
  return view && open
    ? `${assemblyOpenLoopMessage(view.set, open)} Close it in Assemble to export the assembly.`
    : null;
}
