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
      /\/Subject \(Configuration substitution: [^)]*\) \/Keywords \(configuration substitution\)/
    );
    expect(pdf).toContain(FRONT_LINE.slice(0, 40));
    const dxf = sheetPageToDxf(substituted);
    expect(dxf.startsWith(`999\r\n${lines[0]}\r\n999\r\n${FRONT_LINE}\r\n`)).toBe(
      true
    );
    // The note is on the sheet's text layer too.
    expect(dxf).toContain('Front view: pinned to configuration');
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
