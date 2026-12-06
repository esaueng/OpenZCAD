import type { DrawingSheet, ProjectDocument } from '@openzcad/shared';

/**
 * #2805: whether a sheet reads the assembly's BOM: a parts list, or a
 * balloon that numbers a part from it.
 */
export function sheetListsParts(
  sheet: Pick<DrawingSheet, 'annotations'> | null | undefined
): boolean {
  return (sheet?.annotations ?? []).some(
    (annotation) =>
      annotation.kind === 'bom-table' || annotation.kind === 'balloon'
  );
}

/**
 * #2805: whether any of the project's sheets reads the assembly's BOM. Draw
 * then has each assembly part's own configuration row built (as Assemble
 * does), so its parts lists and balloons list each part as that row shows
 * it. Kept apart from the drawing code, which App loads only in Draw.
 */
export function drawingsListParts(document: ProjectDocument | null): boolean {
  return (document?.drawings?.sheets ?? []).some(sheetListsParts);
}
