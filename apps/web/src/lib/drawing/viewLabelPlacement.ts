import { textWidthMm, type SheetText } from './sheetPage';

/** How far a view's on-screen name sits from a text it would cover (mm). */
const VIEW_LABEL_NOTE_GAP_MM = 0.5;
/** The least room between the top of a view's name and the paper's (mm). */
const VIEW_LABEL_TOP_MM = 2;

/**
 * #2439: the baseline, on the paper (y up), of a view's name in the editor
 * ("Section A-A"): `pad` over the view's box, or else over every text of
 * the sheet it would cover there (`texts`: an approximate section's note,
 * an inspection note, a dimension's value, the title block). The name is
 * drawn on screen only, at a size that follows the zoom, while the texts
 * are printed where the export prints them (`composeSheetPage`); so the
 * name, not the text, gives way, and the sheet on screen keeps showing each
 * where the file has it. `widthMm` and `sizeMm`: the name's, at the zoom on
 * screen.
 *
 * The name stays on the paper: its baseline at most `sizeMm` plus
 * `VIEW_LABEL_TOP_MM` under the paper's top (`paperHeightMm`), which is
 * where the editor draws it, so the place chosen is the place drawn. Where
 * that edge would push it back over a text, it goes under the view instead,
 * likewise clear of the texts there, and over a text only when neither
 * side has room.
 */
export function viewLabelBaselineMm(input: {
  box: { x: number; y: number; width: number; height: number };
  pad: number;
  sizeMm: number;
  widthMm: number;
  texts: readonly SheetText[];
  paperHeightMm: number;
}): number {
  const { box, pad, sizeMm, widthMm } = input;
  // A name's glyphs, about its baseline: descenders under, capitals over.
  const descent = 0.25 * sizeMm;
  const ascent = 0.8 * sizeMm;
  const notes = input.texts.flatMap((text) => {
    if (text.text.length === 0) return [];
    // The text's box, descenders to capitals, turned as the page turns it
    // (a vertical dimension's value), and the upright box around that.
    const width = textWidthMm(text.text, text.sizeMm, text.bold);
    const shift =
      text.align === 'middle' ? width / 2 : text.align === 'end' ? width : 0;
    const radians = ((text.angleDeg ?? 0) * Math.PI) / 180;
    const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
    const xs: number[] = [];
    const ys: number[] = [];
    for (const along of [-shift, width - shift])
      for (const up of [-0.25 * text.sizeMm, text.sizeMm]) {
        xs.push(text.x + cos * along - sin * up);
        ys.push(text.y + sin * along + cos * up);
      }
    return [
      {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys)
      }
    ];
  });
  const covered = (baseline: number) =>
    notes.find(
      (note) =>
        note.minX < box.x + widthMm &&
        box.x < note.maxX &&
        note.minY < baseline + ascent &&
        baseline - descent < note.maxY
    );
  const highest = input.paperHeightMm - sizeMm - VIEW_LABEL_TOP_MM;
  let over = box.y + box.height + pad;
  // Each move lifts it past one note for good, so this ends.
  for (let moved = 0; moved <= notes.length; moved += 1) {
    const note = covered(over);
    if (!note) break;
    over = note.maxY + VIEW_LABEL_NOTE_GAP_MM + descent;
  }
  const kept = Math.min(over, highest);
  if (!covered(kept)) return kept;
  // Under the view, each move lowering it past one note for good.
  let under = box.y - pad - ascent;
  for (let moved = 0; moved <= notes.length; moved += 1) {
    const note = covered(under);
    if (!note) break;
    under = note.minY - VIEW_LABEL_NOTE_GAP_MM - ascent;
  }
  return under - descent >= 0 && !covered(under) ? under : kept;
}
