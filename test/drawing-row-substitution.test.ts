import { describe, expect, it } from 'vitest';
import type { DrawingSheet, DrawingSheetId } from '@openzcad/shared';
import {
  rowSubstitutionLines,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import {
  composeSheetPage,
  textWidthMm,
  titleBlockBox
} from '../apps/web/src/lib/drawing/sheetPage';
import {
  sheetPageToDxf,
  sheetPageToPdf,
  sheetPageToSvg
} from '../apps/web/src/lib/drawing/sheetExport';

/**
 * #2463 (PR 4): a sheet exported with views drawn using the active
 * configuration, in place of a pinned row that cannot be built, says so on
 * the paper and in each file's metadata.
 */
const sheet: DrawingSheet = {
  sheetId: 'dsht_substituted' as DrawingSheetId,
  name: 'Sheet 1',
  paper: { size: 'A4', orientation: 'landscape' },
  scale: { numerator: 1, denominator: 1 },
  projectionAngle: 'third',
  titleBlock: {},
  source: { fingerprint: 'test' },
  views: []
};

const front: RowSubstitution = {
  componentId: 'v_front',
  componentName: 'Front view',
  rowId: 'row_large',
  rowName: 'Large',
  activeRowName: 'Small',
  kind: 'failed',
  reason: 'Distance is over-constrained.'
};
const BS = String.fromCharCode(92);
const lines = rowSubstitutionLines([front]);
const FRONT_LINE =
  'Front view: pinned to configuration "Large", which cannot be built; exported using the active configuration "Small".';

function page(substitution?: readonly string[]) {
  return composeSheetPage(sheet, [], {
    projectName: 'Bracket',
    units: 'mm',
    ...(substitution ? { substitution } : {})
  });
}

describe('a drawing sheet exported using the active configuration (#2463)', () => {
  it('prints the record on the sheet, clear of the title block', () => {
    const plain = page();
    const substituted = page(lines);
    expect(plain.substitution).toBeUndefined();
    expect(substituted.substitution).toEqual(lines);
    const added = substituted.texts.filter(
      (text) => !plain.texts.some((other) => other.text === text.text)
    );
    // Wrapped to the room beside the title block, read in order.
    expect(added.map((text) => text.text).join(' ')).toBe(lines.join(' '));
    const block = titleBlockBox(sheet);
    for (const text of added) {
      expect(text.x).toBeGreaterThan(10);
      expect(text.y).toBeGreaterThan(10);
      expect(text.x + textWidthMm(text.text, text.sizeMm, text.bold)).toBeLessThan(
        block.x
      );
    }
    // Top to bottom, the heading first and bold.
    expect(added[0]!.bold).toBe(true);
    expect(added.map((text) => text.y)).toEqual(
      [...added.map((text) => text.y)].sort((a, b) => b - a)
    );
  });

  it('keeps the record in the SVG description, the PDF subject and DXF comments', () => {
    const substituted = page(lines);
    const svg = sheetPageToSvg(substituted, sheet.name);
    expect(svg).toContain(
      `<desc>${lines.join('\n').replace(/"/g, '&quot;')}</desc>`
    );
    expect(svg).toContain('>Front view: pinned to configuration');
    const pdf = new TextDecoder('latin1').decode(
      sheetPageToPdf(substituted, sheet.name)
    );
    expect(pdf).toMatch(
      /\/Subject <FEFF[0-9A-F]+> \/Keywords \(configuration substitution\)/
    );
    expect(pdf).toContain(FRONT_LINE.slice(0, 40));
    const dxf = sheetPageToDxf(substituted);
    expect(dxf.startsWith(`999\r\n${lines[0]}\r\n999\r\n${FRONT_LINE}\r\n`)).toBe(
      true
    );
    // The note is on the sheet's text layer too.
    expect(dxf).toContain('Front view: pinned to configuration');
  });

  it('keeps a name the print font cannot set, in every file (review P2)', () => {
    const named = rowSubstitutionLines([
      { ...front, componentName: 'Fr\u00f6nt \u2713 view', rowName: '\u5927' }
    ]);
    const substituted = page(named);
    // SVG: the original text, as XML.
    const svg = sheetPageToSvg(substituted, sheet.name);
    const desc = /<desc>([^<]*)<\/desc>/.exec(svg)![1]!.replace(/&quot;/g, '"');
    expect(desc).toBe(named.join('\n'));
    // PDF: the subject as UTF-16BE, read back whole.
    const pdf = new TextDecoder('latin1').decode(
      sheetPageToPdf(substituted, sheet.name)
    );
    const hex = /\/Subject <FEFF([0-9A-F]*)>/.exec(pdf)![1]!;
    const units: number[] = [];
    for (let at = 0; at < hex.length; at += 4)
      units.push(parseInt(hex.slice(at, at + 4), 16));
    expect(String.fromCharCode(...units)).toBe(named.join(' '));
    // DXF: ASCII comments, escaped as JSON reads them back.
    const dxf = sheetPageToDxf(substituted);
    const comment = dxf.split('\r\n')[3]!;
    expect(comment).toMatch(/^[\x20-\x7e]*$/);
    const decoded = comment.replace(
      /\\(u[0-9A-F]{4}|\\)/g,
      (_, escape: string) =>
        escape === BS ? BS : String.fromCharCode(parseInt(escape.slice(1), 16))
    );
    expect(decoded).toBe(named[1]);
  });

  it('cuts a long DXF comment into groups of at most 255 characters (re-check P2)', () => {
    const named = rowSubstitutionLines([
      {
        ...front,
        componentName: `${'\u5927'.repeat(40)} view`,
        rowName: '\u00e9'.repeat(20)
      }
    ]);
    const dxf = sheetPageToDxf(page(named));
    const records = dxf.split('\r\n');
    const comments: string[] = [];
    for (let at = 0; records[at] === '999'; at += 2) comments.push(records[at + 1]!);
    expect(comments.length).toBeGreaterThan(named.length);
    for (const comment of comments) {
      expect(comment.length).toBeLessThanOrEqual(255);
      expect(comment).toMatch(/^[\x20-\x7e]*$/);
      expect(comment).toMatch(/^(?:[^\\]|\\\\|\\u[0-9A-F]{4})*$/);
    }
    // The pieces joined and read back are the record, whole.
    const decoded = comments
      .join('')
      .replace(/\\(u[0-9A-F]{4}|\\)/g, (_, escape: string) =>
        escape === BS ? BS : String.fromCharCode(parseInt(escape.slice(1), 16))
      );
    expect(decoded).toBe(named.join(''));
  });

  it('writes nothing of the kind without a substitution', () => {
    const plain = page();
    expect(sheetPageToSvg(plain, sheet.name)).not.toContain('<desc>');
    expect(
      new TextDecoder('latin1').decode(sheetPageToPdf(plain, sheet.name))
    ).not.toContain('/Subject');
    expect(sheetPageToDxf(plain).startsWith('0\r\nSECTION')).toBe(true);
  });
});
