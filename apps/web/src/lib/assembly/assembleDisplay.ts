import type { ProjectDocument } from '@openzcad/shared';

/**
 * AS09 slice 4: the document Assemble's panel shows for the document it
 * edits: the model's own, with the bodies parts pinned to other rows add
 * once those rows are built (F06). Null while no panel shows one.
 *
 * Kept apart from the loop solver: the geometry worker client reads it in
 * the entry chunk, at the moment an export captures its document, and hands
 * it to the lazy loop check (`exportLoopRefusal`).
 */
let shown: { document: ProjectDocument; display: ProjectDocument } | null =
  null;

export function showAssembleDisplay(
  next: { document: ProjectDocument; display: ProjectDocument } | null
): void {
  shown = next;
}

/**
 * What Assemble shows for `document`: its display document while the panel
 * shows that very object, or `document` itself. Matched by identity, never
 * by project or content, and read when the export captures `document`, so
 * nothing registered later changes the answer.
 */
export function assembleDisplayFor(document: ProjectDocument): ProjectDocument {
  return shown && shown.document === document ? shown.display : document;
}
