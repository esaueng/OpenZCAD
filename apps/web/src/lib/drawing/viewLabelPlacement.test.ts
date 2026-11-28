import { describe, expect, it } from 'vitest';
import { viewLabelBaselineMm } from './viewLabelPlacement';
import {
  SECTION_APPROXIMATE_NOTE,
  textWidthMm,
  type SheetText
} from './sheetPage';

describe('a view’s name on screen, clear of an approximation note (#2439)', () => {
  // Landscape A4 fitted to 330 px across: an 11 px name is 9.9 mm of paper.
  const paperHeightMm = 210;
  const sizeMm = (11 * 297) / 330;
  const name = 'Section A-A';
  const widthMm = textWidthMm(name, sizeMm);
  // A 30 x 20 mm approximate section about (90, 178), its note over it.
  const box = { x: 75, y: 168, width: 30, height: 20 };
  const note: SheetText = {
    x: 90,
    y: 196.5,
    sizeMm: 2.5,
    text: SECTION_APPROXIMATE_NOTE,
    align: 'middle'
  };
  const baseline = (texts: readonly SheetText[], height = paperHeightMm) =>
    viewLabelBaselineMm({
      box,
      pad: 3,
      sizeMm,
      widthMm,
      texts,
      paperHeightMm: height
    });
  /** Whether the name's glyphs at `at` and the note's overlap. */
  const overNote = (at: number) => {
    const half = textWidthMm(note.text, note.sizeMm) / 2;
    return (
      note.x - half < box.x + widthMm &&
      box.x < note.x + half &&
      note.y - 0.25 * note.sizeMm < at + 0.8 * sizeMm &&
      at - 0.25 * sizeMm < note.y + note.sizeMm
    );
  };

  it('places it where the editor draws it: on the paper, and off the note', () => {
    const at = baseline([note]);
    // The top of the name stays 2 mm under the paper's top.
    expect(at).toBeLessThanOrEqual(paperHeightMm - sizeMm - 2 + 1e-9);
    expect(overNote(at)).toBe(false);
    // With no room over the note, under the view.
    expect(at).toBeLessThan(box.y);
  });

  it('keeps it over the view where the paper has room', () => {
    // On A3 the same spot has room above the note.
    const at = baseline([note], 297);
    expect(at).toBeGreaterThan(note.y + note.sizeMm);
    expect(overNote(at)).toBe(false);
    // And with no note, just over the view.
    expect(baseline([], 297)).toBe(box.y + box.height + 3);
  });

  it('holds a name with no note to the paper as it always was', () => {
    // A view against the top: the name is drawn 2 mm under it.
    expect(baseline([], 195)).toBeCloseTo(195 - sizeMm - 2);
  });
});
