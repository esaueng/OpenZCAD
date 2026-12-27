// @vitest-environment node
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { preprocessCSS, resolveConfig } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SPECIFICITY_PAD,
  expandIsSelectors,
  selectorSpecificity,
  splitTopLevel
} from './expandIsSelectors';
import {
  HOVER_QUERY,
  NO_HOVER_QUERY,
  guardHover,
  splitHover,
  withoutHover
} from './guardHover';

const pad = `:not(.${SPECIFICITY_PAD})`;

describe('splitHover', () => {
  it('guards a selector that needs hover', () => {
    expect(splitHover('.a:hover:not(:disabled)')).toEqual({
      always: [],
      hover: ['.a:hover:not(:disabled)'],
      none: []
    });
    expect(splitHover('.row:hover .action')?.hover).toEqual([
      '.row:hover .action'
    ]);
    expect(
      splitHover('.tile:has(> .open:hover:not(:disabled))')?.hover
    ).toEqual(['.tile:has(> .open:hover:not(:disabled))']);
  });

  it('leaves the other selectors of the list for every device', () => {
    expect(splitHover('.a:hover, .a:focus-visible, .a[open]')).toEqual({
      always: ['.a:focus-visible', '.a[open]'],
      hover: ['.a:hover'],
      none: []
    });
  });

  it('keeps the other states of an :is(), at the weight it had', () => {
    expect(splitHover('.a:is(:hover, :focus-visible):not(:disabled)')).toEqual({
      always: ['.a:is(:focus-visible):not(:disabled)'],
      hover: ['.a:is(:hover, :focus-visible):not(:disabled)'],
      none: []
    });
    expect(
      splitHover('.a:is(:hover:not(:disabled), :focus-visible)')?.always
    ).toEqual([`.a:is(:focus-visible)${pad}`]);
    expect(splitHover('.a:is(:hover)')?.always).toEqual([]);
    expect(splitHover('.a:where(:hover, .b)')?.always).toEqual([
      '.a:where(.b)'
    ]);
  });

  it('frees a resting look from hover where nothing can hover', () => {
    expect(splitHover('.a:not(:hover)')).toEqual({
      always: ['.a:not(:hover)'],
      hover: [],
      none: [`.a${pad}`]
    });
    expect(
      splitHover('.a:not(.on, :hover:not(:disabled), :focus-visible)')
    ).toEqual({
      always: ['.a:not(.on, :hover:not(:disabled), :focus-visible)'],
      hover: [],
      none: [`.a:not(.on, :focus-visible)${pad}`]
    });
  });

  it('guards both ways a selector that wants hover and refuses it', () => {
    expect(splitHover('.a:is(:hover, .on) .b:not(:hover)')).toEqual({
      always: [],
      hover: ['.a:is(:hover, .on) .b:not(:hover)'],
      none: [`.a:is(.on) .b${pad}`]
    });
  });

  it('leaves what needs nothing or cannot be read as written', () => {
    expect(splitHover('.a:focus-visible')).toBeNull();
    expect(splitHover('.a[data-pointer-hover]')).toBeNull();
    expect(splitHover("[title=':hover']:focus")?.hover ?? []).toEqual([]);
    expect(splitHover('.\\31 a:hover')).toBeNull();
    expect(splitHover('li:nth-child(2 of .a:hover)')).toBeNull();
  });
});

const appConfig = () =>
  resolveConfig(
    {
      configFile: false,
      root: resolve(__dirname, '..'),
      logLevel: 'silent',
      css: {
        postcss: { plugins: [expandIsSelectors(), guardHover()] as never }
      }
    },
    'build'
  );

/** Every style rule with the media queries around it. */
function styleRules(css: string): { selector: string; media: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: { selector: string; media: string }[] = [];
  const open: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '{') {
      const head = text.slice(start, index).trim();
      if (head && !head.startsWith('@'))
        rules.push({
          selector: head,
          media: open.filter((at) => at.startsWith('@media')).join(' ')
        });
      open.push(head);
      start = index + 1;
    } else if (char === '}') {
      open.pop();
      start = index + 1;
    } else if (char === ';') start = index + 1;
  }
  return rules;
}

describe('the plugin', () => {
  it('guards in place, sharing a block between neighbours', async () => {
    const { code } = await preprocessCSS(
      `.a { color: red }
       .a:hover { color: blue }
       .b:hover, .b:focus { color: green }
       .c:hover { color: tan }
       .d:hover { color: teal }
       @media (hover: hover) { .e:hover { color: pink } }`,
      'x.css',
      await appConfig()
    );
    expect(code.replace(/\s+/g, ' ').trim()).toBe(
      [
        '.a { color: red }',
        `@media ${HOVER_QUERY} { .a:hover { color: blue } }`,
        '.b:focus { color: green }',
        `@media ${HOVER_QUERY} { .b:hover { color: green }`,
        '.c:hover { color: tan }',
        '.d:hover { color: teal } }',
        '@media (hover: hover) { .e:hover { color: pink } }'
      ].join(' ')
    );
  });
});

describe('the app stylesheets', () => {
  let rules: ReturnType<typeof styleRules>;
  beforeAll(async () => {
    const config = await appConfig();
    const sheet = async (path: string) => {
      const file = resolve(__dirname, '../src', path);
      return (await preprocessCSS(readFileSync(file, 'utf8'), file, config))
        .code;
    };
    rules = styleRules(
      `${await sheet('theme/tokens.css')}\n${await sheet('styles/app.css')}`
    );
  }, 60_000);

  it('light nothing under a finger: every :hover is guarded', () => {
    const hovering = rules.filter(({ selector }) => /:hover\b/.test(selector));
    // The sheets are full of them; an empty walk would pass for nothing.
    expect(hovering.length).toBeGreaterThan(300);
    for (const { selector, media } of hovering) {
      if (/\bhover\s*:/.test(media)) continue;
      for (const complex of splitTopLevel(selector))
        expect(withoutHover(complex).wants, complex).toBe(false);
    }
  });

  it('keep every selector at the weight it was written with', () => {
    for (const { selector } of rules) {
      if (!/:hover\b/.test(selector)) continue;
      for (const complex of splitTopLevel(selector)) {
        const still = withoutHover(complex).selector;
        if (still === null) continue;
        expect(selectorSpecificity(still), complex).toEqual(
          selectorSpecificity(complex)
        );
      }
    }
  });

  it('let go of a resting look on touch as well', () => {
    const resting = rules.filter(({ media }) => media.includes(NO_HOVER_QUERY));
    expect(resting.some(({ selector }) => selector.includes('.primary'))).toBe(
      true
    );
    for (const { selector } of resting) expect(selector).not.toMatch(/:hover/);
  });
});

it('the build runs the guard after the selector expansion', () => {
  const config = readFileSync(resolve(__dirname, '../vite.config.ts'), 'utf8');
  expect(config).toMatch(/plugins: \[expandIsSelectors\(\), guardHover\(\)\]/);
});
