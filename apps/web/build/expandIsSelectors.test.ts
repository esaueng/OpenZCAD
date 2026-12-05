import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SPECIFICITY_PAD,
  expandComplexSelector,
  expandIsSelectorList,
  expandIsSelectors,
  selectorSpecificity,
  splitTopLevel
} from './expandIsSelectors';

const pad = `:not(.${SPECIFICITY_PAD})`;

describe('selectorSpecificity', () => {
  it.each([
    ['*', [0, 0, 0]],
    ['.a', [0, 1, 0]],
    ['#x .a > b', [1, 1, 1]],
    ["[aria-pressed='true']:hover", [0, 2, 0]],
    ['a::before', [0, 0, 2]],
    ['.a:before', [0, 1, 1]],
    [':is(.a, #b) c', [1, 0, 1]],
    [':where(#a) .b', [0, 1, 0]],
    [':not(.a, b)', [0, 1, 0]],
    [':has(> .a .b)', [0, 2, 0]],
    [':nth-child(2n + 1)', [0, 1, 0]],
    [':nth-child(2n of .a.b)', [0, 3, 0]],
    ['.a, #b', [1, 0, 0]],
    [`.a${pad}`, [0, 2, 0]],
    [`.a:not(${SPECIFICITY_PAD})`, [0, 1, 1]]
  ] as const)('weighs %s as %j', (selector, weight) => {
    expect(selectorSpecificity(selector)).toEqual(weight);
  });

  it('declines what it cannot read', () => {
    expect(selectorSpecificity('.\\31 a')).toBeNull();
    expect(selectorSpecificity('svg|a')).toBeNull();
    expect(selectorSpecificity('& .a')).toBeNull();
  });
});

describe('expandIsSelectorList', () => {
  it('writes a leading list as one selector per host', () => {
    expect(expandIsSelectorList(':is(.a, .b) *')).toBe('.a *,\n.b *');
    expect(expandIsSelectorList(':is(.a, .b):hover::after')).toBe(
      '.a:hover::after,\n.b:hover::after'
    );
    expect(expandIsSelectorList(':is(.a, .b) :is(.c, .d)')).toBe(
      '.a .c,\n.a .d,\n.b .c,\n.b .d'
    );
    expect(expandIsSelectorList('.x > :is(.a, .b) .c')).toBe(
      '.x > .a .c,\n.x > .b .c'
    );
  });

  it('pads each lighter host to the heaviest, as the list weighed', () => {
    expect(expandIsSelectorList(':is(.a, .b.c, d) .e')).toBe(
      [`.a${pad} .e`, '.b.c .e', `:where(d)${pad}${pad} .e`].join(',\n')
    );
    expect(expandIsSelectorList(':is(.settings-nav nav button, .a .b) *')).toBe(
      [`.settings-nav :where(nav) :where(button)${pad} *`, '.a .b *'].join(
        ',\n'
      )
    );
  });

  it('keeps a combined host after another compound inside a smaller list', () => {
    // `.x :is(.a .b)` also matches `.a > .x > .b`, which `.x .a .b` does not.
    expect(expandIsSelectorList('.x :is(.a .b, .c, .d) .e')).toBe(
      [`.x .c${pad} .e`, `.x .d${pad} .e`, '.x :is(.a .b) .e'].join(',\n')
    );
  });

  it('leaves what it should not or cannot rewrite as written', () => {
    // Already indexed by its other selectors.
    expect(expandIsSelectorList('.x:is(.a, .b)')).toBeNull();
    expect(expandIsSelectorList(':is(.a) .b')).toBeNull();
    expect(expandIsSelectorList('.a .b')).toBeNull();
    // `:is()` forgives an argument a browser does not parse; a list would
    // drop the whole rule.
    expect(expandIsSelectorList(':is(.a, .b:popover-open) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, ::before)')).toBeNull();
    expect(expandIsSelectorList(':is(.\\31 a, .b) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, svg|b) .c')).toBeNull();
    // Malformed arguments `:is()` drops but a plain list would not survive:
    // a class starting with a digit, `:has()` inside `:has()`, a bad nth.
    expect(expandIsSelectorList(':is(.a, .1) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, #2b) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, .b:has(:has(.c)))')).toBeNull();
    expect(expandIsSelectorList(':is(.a, .b:nth-child(x)) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, .b >) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, > .b) .c')).toBeNull();
    expect(expandIsSelectorList(':is(.a, .b[=x]) .c')).toBeNull();
    // Safari 17 parses the `i` flag but not `s`.
    expect(expandIsSelectorList(':is(.a, [data-x="x" s])')).toBeNull();
    expect(expandIsSelectorList(':is(.a, [data-x="x" i])')).toBe(
      '.a,\n[data-x="x" i]'
    );
    // A no-break space is whitespace to `\s` but not to CSS.
    expect(expandIsSelectorList(':is(.a, [data-x="x" I\u00A0])')).toBeNull();
    expect(expandIsSelectorList(':is(.a, [x]\u00A0)')).toBeNull();
    expect(expandIsSelectorList('.host\u00A0:is(*, .b)')).toBeNull();
    expect(expandIsSelectorList(':is(.a, .b).tail\u00A0:is(*, .c)')).toBeNull();
    expect(expandComplexSelector('.host\u00A0:is(*, .b)')).toBeNull();
    expect(expandIsSelectorList(':is(.a,\t.b\n.c)')).not.toBeNull();
    // Well-formed functional arguments still expand.
    expect(
      expandIsSelectorList(
        ':is(.a:not(.b), .c:has(> .d), .e:nth-child(2n + 1)) .f'
      )
    ).not.toBeNull();
  });

  it('never flattens a combined host in a later list', () => {
    // `.a > .x > .b` matches `:is(.x, .w) :is(.a .b, .c)` through `.x` and
    // `.a .b`, but not `.x .a .b`: the later list keeps that argument whole.
    const expanded = expandIsSelectorList(':is(.x, .w) :is(.a .b, .c)')!;
    expect(expanded.split(',\n')).not.toContain('.x .a .b');
    expect(expanded).toContain(':is(.a .b');
  });

  it('still expands what follows a list it keeps', () => {
    expect(expandIsSelectorList(':is(.a, .b:open) :is(.c, .d)')).toBe(
      ':is(.a, .b:open) .c,\n:is(.a, .b:open) .d'
    );
  });
});

describe('matching', () => {
  // The expected elements are written out: happy-dom's own `:is()` does not
  // honour combinators inside its arguments, so it cannot be the reference.
  const tree = `
    <div id="x1" class="x">
      <div id="a1" class="a"><span id="b1" class="b"><i id="c1" class="c"></i></span></div>
      <nav id="s1" class="settings-nav"><nav id="n1"><button id="d1" class="d"><b id="k1"></b></button></nav></nav>
      <div id="b2" class="b"><div id="x2" class="x"><span id="ce" class="c e"></span></div></div>
      <div id="a2" class="a"><div id="x3" class="x"><span id="be" class="b e"></span></div></div>
    </div>`;
  it.each([
    [':is(.a, .b) *', ['b1', 'c1', 'x2', 'ce', 'x3', 'be']],
    [':is(.a, .b.c, i) .c', ['c1']],
    [':is(.settings-nav nav button, .a .b) *', ['c1', 'k1']],
    [':is(.a, .b) :is(.c, .e)', ['c1', 'ce', 'be']],
    [':is(.a, .x) > :not(.b, .c)', ['a1', 's1', 'a2', 'x3']],
    ['.x > :is(.a, .b) .c', ['c1', 'ce']]
  ])('%s matches what it was written to', (selector, ids) => {
    document.body.innerHTML = tree;
    const expanded = expandIsSelectorList(selector);
    expect(expanded).not.toBeNull();
    expect(
      [...document.body.querySelectorAll(expanded!)].map(({ id }) => id)
    ).toEqual(ids);
  });
});

/** Every style rule's selector in a stylesheet, comments removed. */
function ruleSelectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '{') {
      const head = text.slice(start, index).trim();
      if (head && !head.startsWith('@')) selectors.push(head);
      start = index + 1;
    } else if (char === '}' || char === ';') {
      start = index + 1;
    }
  }
  return selectors;
}

function stylesheets(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

describe('the app stylesheets', () => {
  const sources = stylesheets(resolve(__dirname, '../src')).map((path) =>
    readFileSync(path, 'utf8')
  );
  const complexes = sources
    .flatMap(ruleSelectors)
    .filter((selector) => selector.includes(':is('))
    .flatMap((selector) => splitTopLevel(selector));

  it('keep every selector at the weight it was written with', () => {
    let expandedCount = 0;
    for (const complex of complexes) {
      const expansions = expandComplexSelector(complex);
      if (expansions === null) continue;
      const written = selectorSpecificity(complex);
      expect(written, complex).not.toBeNull();
      for (const expansion of expansions)
        expect(selectorSpecificity(expansion), expansion).toEqual(written);
      if (expansions.length > 1) expandedCount += 1;
    }
    // The on-state and primitive host lists are what this exists for.
    expect(expandedCount).toBeGreaterThan(100);
  });

  it('leave no long host list unindexed outside the forced-colors palette', () => {
    // The rules that made each style recalculation slow (on-state.css): a
    // compound-leading `:is()` of many hosts. What remains is the few hosts
    // that cannot be padded to the list's weight.
    const onState = readFileSync(
      resolve(__dirname, '../src/styles/components/on-state.css'),
      'utf8'
    );
    const outsideForcedColors = onState.slice(
      0,
      onState.indexOf('@media (forced-colors: active)')
    );
    for (const selector of ruleSelectors(outsideForcedColors)) {
      const expanded = expandIsSelectorList(selector) ?? selector;
      for (const complex of splitTopLevel(expanded)) {
        for (const list of complex.matchAll(/(?:^|[\s>+~]):is\(/g)) {
          const open = list.index + list[0].length - 1;
          let depth = 0;
          let close = open;
          for (; close < complex.length; close += 1) {
            if (complex[close] === '(') depth += 1;
            if (complex[close] === ')' && --depth === 0) break;
          }
          expect(
            splitTopLevel(complex.slice(open + 1, close)).length,
            complex
          ).toBeLessThanOrEqual(2);
        }
      }
    }
  });

  it('run as a PostCSS plugin once per rule', () => {
    const rules = [{ selector: ':is(.a, .b) *' }, { selector: '.c' }];
    const plugin = expandIsSelectors();
    plugin.Once({
      walkRules: (callback) => rules.forEach((rule) => callback(rule))
    });
    expect(rules.map((rule) => rule.selector)).toEqual(['.a *,\n.b *', '.c']);
    expect(plugin.postcssPlugin).toBe('openzcad-expand-is-selectors');
  });
});
