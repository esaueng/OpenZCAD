import {
  SECTION_APPROXIMATE_NOTE,
  textWidthMm,
  type SheetText
} from './sheetPage';

/** How far a view's on-screen name sits over a note it would cover (mm). */
const VIEW_LABEL_NOTE_GAP_MM = 0.5;

/**
 * #2439: the baseline, on the paper (y up), of a view's name in the editor
 * ("Section A-A"): `pad` over the view's box, or else over every
 * approximate-section note it would cover there. The name is drawn on
 * screen only, at a size that follows the zoom, while the note is printed
 * where the export prints it (`composeSheetPage`); so the name, not the
 * note, gives way, and the sheet on screen keeps showing the note where the
 * file has it. `widthMm` and `sizeMm`: the name's, at the zoom on screen.
 */
export function viewLabelBaselineMm(input: {
  box: { x: number; y: number; width: number; height: number };
  pad: number;
  sizeMm: number;
  widthMm: number;
  texts: readonly SheetText[];
}): number {
  const { box, pad, sizeMm, widthMm } = input;
  // A name's glyphs, about its baseline: descenders under, capitals over.
  const descent = 0.25 * sizeMm;
  const ascent = 0.8 * sizeMm;
  const notes = input.texts.flatMap((text) => {
    if (text.text !== SECTION_APPROXIMATE_NOTE) return [];
    const width = textWidthMm(text.text, text.sizeMm, text.bold);
    const minX =
      text.x -
      (text.align === 'middle' ? width / 2 : text.align === 'end' ? width : 0);
    return [
      {
        minX,
        maxX: minX + width,
        minY: text.y - 0.25 * text.sizeMm,
        maxY: text.y + text.sizeMm
      }
    ];
  });
  let baseline = box.y + box.height + pad;
  // Each move lifts it past one note for good, so this ends.
  for (let moved = 0; moved <= notes.length; moved += 1) {
    const covered = notes.find(
      (note) =>
        note.minX < box.x + widthMm &&
        box.x < note.maxX &&
        note.minY < baseline + ascent &&
        baseline - descent < note.maxY
    );
    if (!covered) break;
    baseline = covered.maxY + VIEW_LABEL_NOTE_GAP_MM + descent;
  }
  return baseline;
}
