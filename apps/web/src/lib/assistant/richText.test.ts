import { describe, expect, it } from 'vitest';
import {
  parseInlineSpans,
  parseRichText,
  withoutTableStart,
  type RichTextBlock
} from './richText';

describe('assistant rich text emphasis', () => {
  it('leaves snake_case parameter names and arithmetic as plain text', () => {
    const line =
      'Set hole_inset to 10 and plate_length to 80, then plate_width - 2*hole_inset gives 2*3*4 = 24.';
    expect(parseInlineSpans(line)).toEqual([{ text: line }]);
  });

  it('still reads real *emphasis* and _emphasis_', () => {
    expect(parseInlineSpans('a *thin* plate and a _thick_ one')).toEqual([
      { text: 'a ' },
      { text: 'thin', italic: true },
      { text: ' plate and a ' },
      { text: 'thick', italic: true },
      { text: ' one' }
    ]);
    expect(parseInlineSpans('*Note:* keep it')).toEqual([
      { text: 'Note:', italic: true },
      { text: ' keep it' }
    ]);
  });

  it('does not italicise up to the next star from an unclosed bold', () => {
    expect(parseInlineSpans('**bold then 2*3 = 6')).toEqual([
      { text: '**bold then 2*3 = 6' }
    ]);
  });
});

describe('assistant rich text numbered lists', () => {
  it('keeps a loose list (blank lines between items) as one list', () => {
    expect(
      parseRichText('1. Sketch the plate\n\n2. Draw the holes\n\n3. Cut them')
    ).toEqual([
      {
        kind: 'list',
        ordered: true,
        items: [
          [{ text: 'Sketch the plate' }],
          [{ text: 'Draw the holes' }],
          [{ text: 'Cut them' }]
        ]
      }
    ]);
  });

  it('keeps the source number of a list that does not start at 1', () => {
    expect(
      parseRichText('First:\n\n1. Sketch\n\nThen:\n\n2. Draw\n3. Cut')
    ).toEqual([
      { kind: 'paragraph', spans: [{ text: 'First:' }] },
      { kind: 'list', ordered: true, items: [[{ text: 'Sketch' }]] },
      { kind: 'paragraph', spans: [{ text: 'Then:' }] },
      {
        kind: 'list',
        ordered: true,
        start: 2,
        items: [[{ text: 'Draw' }], [{ text: 'Cut' }]]
      }
    ]);
  });

  it('still ends a list at a paragraph and at a change of list kind', () => {
    expect(parseRichText('- a\n\n1. b\n\nafter')).toEqual([
      { kind: 'list', ordered: false, items: [[{ text: 'a' }]] },
      { kind: 'list', ordered: true, items: [[{ text: 'b' }]] },
      { kind: 'paragraph', spans: [{ text: 'after' }] }
    ]);
  });
});

/** A table as plain strings: what each cell says, whatever its formatting. */
function table(source: string) {
  const block = parseRichText(source).find(
    (each): each is Extract<RichTextBlock, { kind: 'table' }> =>
      each.kind === 'table'
  );
  const said = (cells: { text: string }[][]) =>
    cells.map((spans) => spans.map((span) => span.text).join(''));
  return (
    block && {
      align: block.align,
      header: said(block.header),
      rows: block.rows.map(said)
    }
  );
}

describe('assistant rich text tables', () => {
  it('reads a header, its alignment row and the rows under it', () => {
    expect(
      table(
        '| Part | Width | Fit | Note |\n|:---|---:|:-:|---|\n| Plate | 80 | H7 | flat |\n| Boss | 12 | g6 | |'
      )
    ).toEqual({
      align: ['left', 'right', 'center', null],
      header: ['Part', 'Width', 'Fit', 'Note'],
      rows: [
        ['Plate', '80', 'H7', 'flat'],
        ['Boss', '12', 'g6', '']
      ]
    });
  });

  it('needs no pipes at the ends of a line, and one column is enough', () => {
    expect(table('A | B\n- | -\n1 | 2')).toMatchObject({
      header: ['A', 'B'],
      rows: [['1', '2']]
    });
    expect(table('| A |\n| - |\n| 1 |')).toMatchObject({
      header: ['A'],
      rows: [['1']]
    });
  });

  it('stands between the prose, the list and the code around it', () => {
    const kinds = (source: string) =>
      parseRichText(source).map((block) => block.kind);
    const rows = '| A | B |\n|---|---|\n| 1 | 2 |';
    expect(kinds(`The sizes:\n${rows}\nAll in mm.`)).toEqual([
      'paragraph',
      'table',
      'paragraph'
    ]);
    expect(kinds(`1. Sizes\n   ${rows}\n2. Next`)).toEqual([
      'list',
      'table',
      'list'
    ]);
    expect(kinds(`${rows}\n- a | b`)).toEqual(['table', 'list']);
    expect(kinds(`${rows}\n\n| 3 | 4 |`)).toEqual(['table', 'paragraph']);
    expect(kinds(`\`\`\`\n${rows}\n\`\`\``)).toEqual(['code']);
    expect(kinds(`${rows}\n\`\`\`\nx | y`)).toEqual(['table', 'code']);
  });

  it('keeps an escaped pipe in its cell, in a code span too', () => {
    expect(
      parseRichText('| A | B |\n|---|---|\n| x \\| y | `a \\| b` |')
    ).toEqual([
      {
        kind: 'table',
        align: [null, null],
        header: [[{ text: 'A' }], [{ text: 'B' }]],
        rows: [[[{ text: 'x | y' }], [{ text: 'a | b', code: true }]]]
      }
    ]);
    // A backslash of its own escapes no pipe after it.
    expect(table('| A | B |\n|---|---|\n| x \\\\| y |')).toMatchObject({
      rows: [['x \\\\', 'y']]
    });
    expect(table('| A \\| B |\n|---|---|')).toBeUndefined();
  });

  it('reads formatting inside a cell and not across two', () => {
    expect(
      parseRichText('| **A** | `b` |\n|---|---|\n| *c* | **d |\n| e** | f |')
    ).toEqual([
      {
        kind: 'table',
        align: [null, null],
        header: [[{ text: 'A', bold: true }], [{ text: 'b', code: true }]],
        rows: [
          [[{ text: 'c', italic: true }], [{ text: '**d' }]],
          [[{ text: 'e**' }], [{ text: 'f' }]]
        ]
      }
    ]);
  });

  it('keeps a short row short and loses nothing of a long one', () => {
    expect(
      table('| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |')
    ).toMatchObject({ rows: [['1'], ['1', '2 | 3 | 4']] });
  });

  it('leaves text that merely has pipes in it as text', () => {
    for (const source of [
      'Use A | B as you need',
      '| not | a table |',
      '|x| is the size of x\nand so on',
      'A | B\nC | D',
      '| A | B |\n|---|',
      '| A | B |\n| -- | no |',
      '| A | B |\n\n|---|---|',
      'A heading\n---',
      '|\n|-|'
    ]) {
      expect(
        parseRichText(source).map((block) => block.kind),
        source
      ).not.toContain('table');
    }
    expect(parseRichText('A | B\nC | D')).toEqual([
      { kind: 'paragraph', spans: [{ text: 'A | B C | D' }] }
    ]);
  });

  it('is a table at every length once the rule under its header is whole', () => {
    const head = 'Sizes:\n| Part | Width |\n|---|---:|';
    const whole = `${head}\n| Plate | **80** |\n| Boss | 12 |`;
    for (let length = head.length; length <= whole.length; length += 1) {
      const blocks = parseRichText(whole.slice(0, length));
      expect(
        blocks.map((block) => block.kind),
        whole.slice(0, length)
      ).toEqual(['paragraph', 'table']);
    }
    // A lone pipe is the next row's first character, not an empty row.
    expect(table(`${head}\n| Plate | 80 |\n|`)?.rows).toHaveLength(1);
  });

  // Well under a second in all. The limit leaves a busy machine room, and
  // still fails work that grows with the square of the length.
  it('reads long hostile text in time that grows with its length', () => {
    const many = 30_000;
    const wide = '|a'.repeat(many);
    for (const source of [
      '|'.repeat(many),
      '\\'.repeat(many),
      '\\|'.repeat(many),
      '|\n'.repeat(many),
      'a|b\n'.repeat(many),
      '|-'.repeat(many) + '\n' + '|-'.repeat(many) + 'x',
      `| ${' '.repeat(many)}x\n|${' '.repeat(many)}- ${' '.repeat(many)}x`,
      `${wide}|\n${'|-'.repeat(many)}|\n${'|b\n'.repeat(many)}`,
      `|a|\n|-|\n${wide}`
    ]) {
      parseRichText(source);
      withoutTableStart(source);
    }
  }, 20_000);

  it('makes no cell a reply did not write', () => {
    // Filled in, 2,000 bare rows under 2,000 columns would be 4,000,000.
    const block = parseRichText(
      `${'|a'.repeat(2000)}|\n${'|-'.repeat(2000)}|\n${'|b\n'.repeat(2000)}`
    )[0] as Extract<RichTextBlock, { kind: 'table' }>;
    expect(block.rows).toHaveLength(2000);
    expect(block.rows.flat()).toHaveLength(2000);
  });
});

describe('a reply that is still being written', () => {
  it('holds back a line that may yet be a table’s header', () => {
    for (const pending of [
      '|',
      '| Part',
      '| Part | Width |',
      '| Part | Width |\n',
      '| Part | Width |\n|',
      '| Part | Width |\n|---',
      '| Part | Width |\n|---|'
    ]) {
      expect(withoutTableStart(`Sizes:\n${pending}`), pending).toBe('Sizes:');
    }
  });

  it('holds back only the rule under a header with no opening pipe', () => {
    for (const rule of ['-', '---', '--- ', '--- |', '---\n', ':--']) {
      expect(
        withoutTableStart(`Sizes:\nPart | Width\n${rule}`),
        JSON.stringify(rule)
      ).toBe('Sizes:\nPart | Width');
    }
    expect(withoutTableStart('Sizes:\n| Part | Width |\n---')).toBe('Sizes:');
  });

  it('lets go of it once it is a table, or is plainly text', () => {
    for (const source of [
      'Sizes:\nPart | Width\n--- | ---',
      'Sizes:\nPart | Width\n--- | ---\nPlate | 8',
      'Use A | B\n- and so on',
      '```\na | b\n---',
      'Sizes:\n| Part | Width |\n|---|---|',
      'Sizes:\n| Part | Width |\n|---|---|\n| Pl',
      'Sizes:\n| Part | Width |\n\n',
      'Sizes:\n| Part | Width |\nand so on',
      'Use A | B',
      '```\n| a',
      ''
    ]) {
      expect(withoutTableStart(source), source).toBe(source);
    }
  });
});
