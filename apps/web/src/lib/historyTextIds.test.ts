import { describe, expect, it } from 'vitest';
import { historyTextIds } from './historyTextIds';

const WIDTH = 'param_b153ea44-9e0c-4d6e-8a7f-0123456789ab';
const DEPTH = 'param_b153ff00-1e0c-4d6e-8a7f-0123456789ab';
const BLOCK = 'feat_0a1b2c3d-9e0c-4d6e-8a7f-0123456789ab';
const TEXT = [
  `param #${WIDTH} width = \`80 mm\``,
  `param #${DEPTH} depth = \`40 mm\``,
  `primitive #${BLOCK} "Block" -> #body_plain { face: face(#${BLOCK}, "${BLOCK}:top") }`
].join('\n');

describe('history text ids', () => {
  it('draws each id by its shortest unique start and gives the text back whole', () => {
    const ids = historyTextIds(TEXT);
    const drawn = ids.shorten(TEXT);
    expect(drawn).toContain('param #b153e width');
    expect(drawn).toContain('param #b153f depth');
    expect(drawn).toContain('primitive #0a1b "Block"');
    // An id that was never generated is short already, and a lineage name
    // is a string, not an id.
    expect(drawn).toContain('-> #body_plain');
    expect(drawn).toContain(`"${BLOCK}:top"`);
    expect(ids.expand(drawn)).toBe(TEXT);
  });

  it('leaves an id it does not know, typed or pasted whole', () => {
    const ids = historyTextIds(TEXT);
    expect(ids.expand('param #b15 x')).toBe('param #b15 x');
    expect(ids.expand('param #b153ex x')).toBe('param #b153ex x');
    expect(ids.expand(`#${WIDTH}`)).toBe(`#${WIDTH}`);
  });

  it('leaves what is written inside quotes or a text block', () => {
    const text = [
      `primitive #${BLOCK} "Bracket #0a1b" // the "other #0a1b`,
      `script #${WIDTH} "a \\" #0a1b" """`,
      `  "pick #0a1b`,
      `""" -> #${DEPTH}`,
      `// Sketch #${DEPTH} "Old" is in no step`
    ].join('\n');
    const ids = historyTextIds(text);
    const drawn = ids.shorten(text);
    expect(drawn.split('\n')).toEqual([
      'primitive #0a1b "Bracket #0a1b" // the "other #0a1b',
      'script #b153e "a \\" #0a1b" """',
      '  "pick #0a1b',
      '""" -> #b153f',
      '// Sketch #b153f "Old" is in no step'
    ]);
    expect(ids.expand(drawn)).toBe(text);
    // Half typed, the string runs to the end of its line.
    expect(ids.expand('x "#0a1b\ny #0a1b')).toBe(`x "#0a1b\ny #${BLOCK}`);
  });

  it('gives a selection whole ids, wherever in the text it begins', () => {
    const ids = historyTextIds(TEXT);
    const drawn = 'primitive #0a1b "Bracket #0a1b" -> #b153e';
    const part = (words: string) => {
      const start = drawn.lastIndexOf(words);
      return ids.expandPart(drawn, start, start + words.length);
    };
    expect(part('#0a1b" -> #b153e')).toBe(`#0a1b" -> #${WIDTH}`);
    expect(part('primitive #0a1b "')).toBe(`primitive #${BLOCK} "`);
    expect(part('> #b15')).toBe('> #b15');
    expect(ids.expandPart(drawn, 0, drawn.length)).toBe(ids.expand(drawn));
  });

  it('never gives an id a name the text already uses', () => {
    const text = `primitive #${BLOCK} "Block"\nprimitive #0a1b "Other"`;
    const ids = historyTextIds(text);
    expect(ids.shorten(text)).toContain('#0a1b2 "Block"');
    expect(ids.expand(ids.shorten(text))).toBe(text);

    // One UUID behind two prefixes cannot be told apart by it, so stays.
    const twice = `param #${WIDTH} x\nsketch #${WIDTH.replace('param', 'sketch')} "S"`;
    expect(historyTextIds(twice).shorten(twice)).toBe(twice);
  });
});
