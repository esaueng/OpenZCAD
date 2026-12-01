import { describe, expect, it } from 'vitest';
import {
  OPENZCAD_THREE_MF_NAMESPACE,
  THREE_MF_SUBSTITUTION_METADATA,
  recordIgesStartLines,
  recordThreeMfRowSubstitution
} from './row-substitution-records';
import {
  PinnedRowRefusalError,
  asciiRecord,
  asciiRecordPieces,
  overrideFor,
  rowSubstitutionLines,
  rowSubstitutionList,
  substitutableOf,
  type RowSubstitution
} from './row-substitution';

const BS = String.fromCharCode(92);

const boss: RowSubstitution = {
  componentId: 'c_boss',
  componentName: 'Boss <A&B>',
  rowId: 'row_large',
  rowName: 'Large',
  activeRowName: 'Small',
  kind: 'failed',
  reason: 'Distance is over-constrained.'
};
const peg: RowSubstitution = {
  ...boss,
  componentId: 'c_peg',
  componentName: 'Peg',
  rowId: 'row_wide',
  rowName: 'Wide',
  kind: 'stand-in'
};

describe('#2463: the substitution record', () => {
  it('names each part, its pinned row and the active row', () => {
    expect(rowSubstitutionLines([])).toEqual([]);
    expect(rowSubstitutionLines([boss, peg]).slice(1)).toEqual([
      'Boss <A&B>: pinned to configuration "Large", which cannot be built; exported using the active configuration "Small".',
      'Peg: pinned to configuration "Wide", where a feature failed to rebuild; exported using the active configuration "Small".'
    ]);
    expect(rowSubstitutionList([boss, peg])).toBe(
      'Boss <A&B> (Large) and Peg (Wide)'
    );
    expect(overrideFor([boss, peg])).toEqual([
      { componentId: 'c_boss', rowId: 'row_large' },
      { componentId: 'c_peg', rowId: 'row_wide' }
    ]);
  });

  it('carries the parts a refusal offers, and none for any other error', () => {
    const error = new PinnedRowRefusalError('Export refused: …', [boss]);
    expect(substitutableOf(error)).toEqual([boss]);
    expect(substitutableOf(new Error('Export refused: …'))).toEqual([]);
    expect(substitutableOf(null)).toEqual([]);
    // As the worker hands it back: a plain error with the parts attached.
    expect(
      substitutableOf(
        Object.assign(new Error('x'), { substitutable: [peg] })
      )
    ).toEqual([peg]);
  });
});

describe('#2463: an ASCII record loses nothing (review P2)', () => {
  it('escapes every character outside printable ASCII, and a backslash', () => {
    const name = 'B\u00f8ss \u2713 \u{1F527} a' + String.fromCharCode(92) + 'b';
    const said = asciiRecord(name);
    expect(said).toMatch(/^[\x20-\x7e]*$/);
    expect(said).toBe(
      'B' + BS + 'u00F8ss ' + BS + 'u2713 ' + BS + 'uD83D' + BS + 'uDD27 a' + BS + BS + 'b'
    );
    // As JSON reads it back: the name, whole.
    expect(JSON.parse(`"${said}"`)).toBe(name);
  });
});

describe('#2463: 3MF metadata', () => {
  const model =
    '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources></resources>\n <build/>\n</model>';

  it('records the lines as one escaped metadata entry ahead of the resources', () => {
    const lines = rowSubstitutionLines([boss]);
    const out = recordThreeMfRowSubstitution(model, lines);
    expect(out).toContain(`xmlns:openzcad="${OPENZCAD_THREE_MF_NAMESPACE}"`);
    const entry = new RegExp(
      `<metadata name="${THREE_MF_SUBSTITUTION_METADATA}" preserve="1">([^<]*)</metadata>`
    ).exec(out);
    expect(entry).not.toBeNull();
    expect(entry![1]).toContain('Boss &lt;A&amp;B&gt;');
    expect(entry![1]!.split('&#10;')).toHaveLength(lines.length);
    expect(out.indexOf('<metadata')).toBeLessThan(out.indexOf('<resources'));
  });

  it('leaves a model with no substitution as it is, and refuses a clash', () => {
    expect(recordThreeMfRowSubstitution(model, [])).toBe(model);
    expect(() =>
      recordThreeMfRowSubstitution(
        model.replace('<model ', '<model xmlns:openzcad="x" '),
        ['a']
      )
    ).toThrow(/openzcad: namespace/);
  });
});

describe('#2463: the IGES start section', () => {
  const line = (data: string, section: string, n: number, pad = '0') =>
    `${data.padEnd(72)}${section}${String(n).padStart(7, pad)}`;

  for (const pad of ['0', ' '])
    it(`appends wrapped lines, renumbered, with the Terminate count (${pad === '0' ? 'zero' : 'space'}-padded)`, () => {
      const iges = [
        line('OpenZCAD IGES export', 'S', 1, pad),
        line('1H,,1H;;', 'G', 1, pad),
        line('', 'D', 1, pad),
        line('', 'P', 1, pad),
        `S${String(1).padStart(7, pad)}G${String(1).padStart(7, pad)}D${String(1).padStart(7, pad)}P${String(1).padStart(7, pad)}`.padEnd(
          72
        ) + `T${String(1).padStart(7, pad)}`,
        ''
      ].join('\r\n');
      const long = `${'word '.repeat(30)}end — é`;
      const out = recordIgesStartLines(iges, ['Short line.', long]);
      const lines = out.split('\r\n');
      expect(lines.at(-1)).toBe('');
      const records = lines.slice(0, -1);
      expect(records.every((record) => record.length === 80)).toBe(true);
      const start = records.filter((record) => record[72] === 'S');
      // One line, then 157 characters wrapped to three of 72 columns.
      expect(start.length).toBe(5);
      start.forEach((record, index) =>
        expect(Number(record.slice(73))).toBe(index + 1)
      );
      expect(start[1]!.slice(0, 72).trimEnd()).toBe('Short line.');
      // Wrapped at a space, printable ASCII only.
      expect(
        start
          .slice(2)
          .map((record) => record.slice(0, 72).trimEnd())
          .join('')
      ).toBe(`${'word '.repeat(30)}end \\u2014 \\u00E9`);
      // The Start section stays ahead of the Global section.
      expect(records.findIndex((record) => record[72] === 'G')).toBe(5);
      const terminate = records.find((record) => record[72] === 'T')!;
      expect(terminate.slice(0, 8)).toBe(`S${String(5).padStart(7, pad)}`);
      expect(terminate.slice(8, 16)).toBe(`G${String(1).padStart(7, pad)}`);
    });

  it('keeps every space and never splits an escape (re-check P2)', () => {
    const iges = [
      line('OpenZCAD IGES export', 'S', 1),
      line('', 'G', 1),
      `S${String(1).padStart(7, '0')}G${String(1).padStart(7, '0')}`.padEnd(72) +
        `T${String(1).padStart(7, '0')}`,
      ''
    ].join('\n');
    const startData = (text: string) =>
      text
        .split('\n')
        .filter((record) => record[72] === 'S')
        .slice(1)
        .map((record) => record.slice(0, 72));
    // Two names one internal space apart record differently.
    const one = startData(recordIgesStartLines(iges, ['Boss  Plate: x']));
    const two = startData(recordIgesStartLines(iges, ['Boss Plate: x']));
    expect(one).not.toEqual(two);
    // A long run of escapes across the 72-column edge: none is split, no
    // piece ends in a space, and the pieces joined are the escaped record.
    const name = `${'a'.repeat(69)}${'\u00e9'.repeat(10)} ${' '.repeat(80)}z`;
    const pieces = startData(recordIgesStartLines(iges, [name])).map((piece) =>
      piece.trimEnd()
    );
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(72);
      expect(piece.endsWith(' ')).toBe(false);
      // Every backslash starts a whole escape within the piece.
      expect(piece).toMatch(/^(?:[^\\]|\\\\|\\u[0-9A-F]{4})*$/);
    }
    // Read back: the escapes undone, the name whole.
    expect(
      pieces
        .join('')
        .replace(/\\(u[0-9A-F]{4}|\\)/g, (_, escape: string) =>
          escape === BS ? BS : String.fromCharCode(parseInt(escape.slice(1), 16))
        )
    ).toBe(name);
    expect(asciiRecordPieces(name, 72)).toEqual(pieces);
  });

  it('refuses a piece too narrow for an escape (dc45055 re-check P3)', () => {
    for (const width of [0, 1, 5, Number.NaN])
      expect(() => asciiRecordPieces('B\u00f8ss', width)).toThrow(RangeError);
    // Six holds an escape whole: nothing is replaced.
    expect(asciiRecordPieces('\u00f8 x', 6).join('')).toBe(
      asciiRecord('\u00f8 x')
    );
  });

  it('refuses a file with no Start or Terminate section', () => {
    expect(() => recordIgesStartLines('nonsense\n', ['a'])).toThrow(
      /no Start or Terminate section/
    );
    expect(recordIgesStartLines('nonsense\n', [])).toBe('nonsense\n');
  });
});
