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

  it('keeps it off every note of the sheet, not only the approximation (#2439)', () => {
    // An inspection note under the view, where the name would go once the
    // approximation note leaves no room over it.
    const inspection: SheetText = {
      x: 80,
      y: 161,
      sizeMm: 2.5,
      text: 'INSPECT 100%'
    };
    const overInspection = (at: number) =>
      inspection.x < box.x + widthMm &&
      box.x < inspection.x + textWidthMm(inspection.text, inspection.sizeMm) &&
      inspection.y - 0.25 * inspection.sizeMm < at + 0.8 * sizeMm &&
      at - 0.25 * sizeMm < inspection.y + inspection.sizeMm;
    expect(overInspection(baseline([note]))).toBe(true);
    const at = baseline([note, inspection]);
    expect(overNote(at)).toBe(false);
    expect(overInspection(at)).toBe(false);
    expect(at - 0.25 * sizeMm).toBeGreaterThanOrEqual(0);
    // And over the view, clear of a dimension's value there.
    const value: SheetText = { x: 90, y: 192, sizeMm: 3.5, text: '30' };
    const over = baseline([value], 297);
    expect(over).toBeGreaterThan(value.y + value.sizeMm);
  });

  it('keeps it off a vertical dimension’s value, measured as it is turned (#2439)', () => {
    // "100.00" turned upright, its baseline running up the view's left
    // edge: 2.5 mm across and some 11 mm tall, reaching over the view.
    const value: SheetText = {
      x: 78,
      y: 186,
      sizeMm: 3.5,
      text: '100.00',
      align: 'middle',
      angleDeg: 90
    };
    const tall = textWidthMm(value.text, value.sizeMm) / 2;
    const at = baseline([value], 297);
    // Its turned box: x from 78 - 3.5 to 78 + 0.875, y from 186 ± tall.
    const overValue =
      value.x - value.sizeMm < box.x + widthMm &&
      box.x < value.x + 0.25 * value.sizeMm &&
      value.y - tall < at + 0.8 * sizeMm &&
      at - 0.25 * sizeMm < value.y + tall;
    expect(overValue).toBe(false);
    expect(at).toBeGreaterThan(value.y + tall);
  });

  it('holds a name with no note to the paper as it always was', () => {
    // A view against the top: the name is drawn 2 mm under it.
    expect(baseline([], 195)).toBeCloseTo(195 - sizeMm - 2);
  });
});
