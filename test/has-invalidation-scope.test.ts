import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * W01: an applied edit on a 100-step history spent about 100 ms of its main
 * thread restyling the ~3,400 elements under `.viewer-area`, once for each
 * element the edit added or removed anywhere in the workspace (the command
 * rail swapping its verbs, the edit card closing).
 *
 * Chromium keeps one invalidation set for every `:has()` that is not in a
 * selector's subject (`.a:has(.b) .c`). When an element is inserted or
 * removed and the `:has()` state of an ancestor may have changed, it
 * restyles that ancestor's descendants named by the set: here `.c`. A
 * subject with no class, id or attribute (`.a:has(.b) *`,
 * `.a:has(.b) > :not(.d)`) turns the set into "the whole subtree", for every
 * such `:has()` in the stylesheets at once. With several `:has()` arguments
 * that any element can affect, every insertion under the viewer then
 * restyled all of it: 108 ms on the measuring laptop, against about 17 ms
 * with the subjects named
 * (docs/performance/2026-12-04-isolated-edit-has-invalidation.md).
 *
 * This keeps each subject named: in every complex selector with a `:has()`
 * outside its last compound, that compound (and each alternative of an
 * `:is()` or `:where()` in it) must carry a tag, class, id or attribute of
 * its own outside `:not()`: what the invalidation set can name.
 */

const ROOT = join(import.meta.dirname, '..');
const SOURCE = join(ROOT, 'apps/web/src');

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.css') ? [path] : [];
  });
}

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Every style rule's selector with the at-rules around it (`@media …`), and
 * the selectors of style rules nested in another, which this scan does not
 * combine with their parent's and so refuses.
 */
function styleRules(css: string): {
  rules: Array<{ selector: string; context: string }>;
  nested: string[];
} {
  const rules: Array<{ selector: string; context: string }> = [];
  const nested: string[] = [];
  const open: Array<{ prelude: string; style: boolean }> = [];
  let prelude = '';
  // A brace or semicolon in a quoted value (`content: "}"`) is text.
  let quote: string | null = null;
  let escaped = false;
  for (const character of stripComments(css)) {
    if (escaped) {
      // An escaped character (`\"`, `\{`) is text, in a string or not.
      escaped = false;
      prelude += character;
    } else if (character === '\\') {
      escaped = true;
      prelude += character;
    } else if (quote) {
      prelude += character;
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
      prelude += character;
    } else if (character === '{') {
      const text = normalize(prelude);
      const style = !text.startsWith('@');
      if (style && open.some((block) => block.style)) nested.push(text);
      else if (style)
        rules.push({
          selector: text,
          context: open.map((block) => block.prelude).join(' ')
        });
      open.push({ prelude: text, style });
      prelude = '';
    } else if (character === '}') {
      open.pop();
      prelude = '';
    } else if (character === ';') {
      prelude = '';
    } else {
      prelude += character;
    }
  }
  return { rules, nested };
}

/** `text` split at `separator` outside parentheses and brackets. */
function splitTop(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const character of text) {
    if (character === '(' || character === '[') depth += 1;
    else if (character === ')' || character === ']') depth -= 1;
    if (depth === 0 && separator.test(character)) {
      parts.push(current);
      current = '';
    } else {
      current += character;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

const alternatives = (list: string) => splitTop(list, /,/);
const compounds = (complex: string) => splitTop(complex, /[\s>+~]/);

/** Each `:name(arguments)` in `compound`, outermost only. */
function functional(compound: string): Array<{ name: string; body: string }> {
  const found: Array<{ name: string; body: string }> = [];
  const pattern = /:([\w-]+)\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(compound))) {
    let depth = 1;
    let at = match.index + match[0].length;
    const start = at;
    for (; at < compound.length && depth > 0; at += 1) {
      if (compound[at] === '(') depth += 1;
      else if (compound[at] === ')') depth -= 1;
    }
    found.push({ name: match[1]!, body: compound.slice(start, at - 1) });
    pattern.lastIndex = at;
  }
  return found;
}

/** `compound` without its functional pseudo-classes and pseudo-elements. */
function bare(compound: string): string {
  let text = compound.replace(/::?[\w-]+$/, (pseudo) =>
    pseudo.startsWith('::') || /^:(before|after)$/.test(pseudo) ? '' : pseudo
  );
  for (const { name, body } of functional(text)) {
    text = text.replace(`:${name}(${body})`, '');
  }
  return text.replace(/::[\w-]+/g, '');
}

/** Whether the subject compound names its elements (tag, class, id, attribute). */
function named(compound: string): boolean {
  if (/^[a-zA-Z]|[.#[]/.test(bare(compound))) return true;
  // An `:is()` or `:where()` names them when every alternative does.
  return functional(compound).some(
    ({ name, body }) =>
      (name === 'is' || name === 'where') &&
      alternatives(body).every((alternative) =>
        named(compounds(alternative).at(-1)!)
      )
  );
}

/** Complex selectors in `selector` whose subject a non-subject `:has()` widens. */
function unnamedUnderHas(selector: string): string[] {
  return alternatives(selector).flatMap((complex) => {
    const parts = compounds(complex);
    const subject = parts.at(-1)!;
    const nested = functional(subject)
      .filter(({ name }) => name === 'is' || name === 'where')
      .flatMap(({ body }) => unnamedUnderHas(body));
    const hasAbove = parts.slice(0, -1).some((part) => part.includes(':has('));
    return hasAbove && !named(subject) ? [complex, ...nested] : nested;
  });
}

/**
 * Rules that still widen the set, each keyed with the phone media query it
 * sits in: moved out of it, a rule no longer matches its entry and fails. Naming their subjects needs
 * the rail's markup enumerated; they are W01 follow-up work. An entry that
 * stops matching fails as stale.
 */
const ALLOWED = new Map<string, string>([
  [
    'quiet-stage.css @media (max-width: 600px): .workspace.column-layout .viewer-area .instrument-rail:has(> .sketch-relations) > .viewer-rail > :not(.rail-group[aria-label="Edit"])',
    'The sketch rail below 600px wide.'
  ],
  [
    'quiet-stage.css @media (max-width: 600px): .workspace.column-layout .viewer-area .instrument-rail:has(> .sketch-relations) .rail-group[aria-label="Edit"] > :not([aria-label="Undo"], [aria-label="Redo"])',
    'The sketch rail below 600px wide.'
  ],
  [
    'phone-stage.css @media (pointer: coarse) and (max-width: 520px) and (min-height: 541px): .instrument-rail:not(:has(.rail-more-toggle[aria-expanded="true"])) .rail-group[aria-label="View"] > :not([aria-label^="Fit view"])',
    'The short viewer bar on a phone.'
  ],
  [
    'phone-stage.css @media (pointer: coarse) and (max-width: 520px) and (min-height: 541px): .instrument-rail:not(:has(.rail-more-toggle[aria-expanded="true"])) .rail-panels > .rail-divider ~ *',
    'The short viewer bar on a phone.'
  ]
]);

const stylesheets = walk(SOURCE);

function offenders(): string[] {
  return stylesheets.flatMap((path) => {
    const name = relative(SOURCE, path).split('/').at(-1)!;
    return styleRules(readFileSync(path, 'utf8')).rules.flatMap(
      ({ selector, context }) =>
        unnamedUnderHas(selector.replace(/'/g, '"')).map(
          (complex) => `${name}${context ? ` ${context}` : ''}: ${complex}`
        )
    );
  });
}

describe('`:has()` invalidation scope (W01)', () => {
  it('reads the selectors this test reasons about', () => {
    expect(unnamedUnderHas('.a:has(.b) *')).toEqual(['.a:has(.b) *']);
    expect(unnamedUnderHas('.a:has(.b) > :not(.c)')).toEqual([
      '.a:has(.b) > :not(.c)'
    ]);
    expect(unnamedUnderHas(':is(.a:has(.b), .c) :not(input)')).toEqual([
      ':is(.a:has(.b), .c) :not(input)'
    ]);
    expect(unnamedUnderHas('.a:not(:has(.b)) .c ~ *')).toEqual([
      '.a:not(:has(.b)) .c ~ *'
    ]);
    expect(unnamedUnderHas('.a:has(.b) :is(.c, .c *)')).toEqual([
      '.a:has(.b) :is(.c, .c *)'
    ]);
    expect(unnamedUnderHas('.a:has(.b) :not(.c)::before')).toEqual([
      '.a:has(.b) :not(.c)::before'
    ]);
    // Named subjects, and `:has()` in the subject itself, are fine.
    expect(unnamedUnderHas('.a:has(.b) .c')).toEqual([]);
    expect(unnamedUnderHas('.a:has(.b) .c button')).toEqual([]);
    expect(unnamedUnderHas('.a:has(.b) .c > :is(.d, .e)')).toEqual([]);
    expect(unnamedUnderHas('.a:has(.b) :is(.c, .c > :is(.d, .e))')).toEqual([]);
    expect(unnamedUnderHas('.a:has(.b) [data-x]:not(.c)')).toEqual([]);
    expect(unnamedUnderHas('.a .b:has(.c) ')).toEqual([]);
    expect(unnamedUnderHas('.a :not(.b)')).toEqual([]);
  });

  it('reads each rule with its media query, and nesting as nesting', () => {
    expect(
      styleRules(
        '@media (max-width: 600px) { .a:has(.b) * { color: red; } } .c { d: e }'
      )
    ).toEqual({
      rules: [
        { selector: '.a:has(.b) *', context: '@media (max-width: 600px)' },
        { selector: '.c', context: '' }
      ],
      nested: []
    });
    expect(
      styleRules('.a:has(.b) { color: red; .c * { pointer-events: none; } }')
        .nested
    ).toEqual(['.c *']);
    // Quoted braces and semicolons do not end a rule (re-check of review).
    expect(
      styleRules('.a:has(.b) { --mark: "};"; .c * { color: red; } }').nested
    ).toEqual(['.c *']);
    // An escaped quote or brace outside a string starts nothing.
    expect(
      styleRules('.x\\" { color: red; } .a:has(.b) { .c * { color: red; } }')
        .nested
    ).toEqual(['.c *']);
    expect(
      styleRules('.x\\{ { color: red; } .a:has(.b) { .c * { color: red; } }')
        .nested
    ).toEqual(['.c *']);
    expect(
      styleRules(
        ".x { content: '}'; } [data-a='{'] .a:has(.b) * { color: red; }"
      ).rules.map(({ selector }) => selector)
    ).toEqual(['.x', "[data-a='{'] .a:has(.b) *"]);
  });

  it('finds no nested style rule, which it could not combine with its parent', () => {
    expect(
      stylesheets.flatMap((path) =>
        styleRules(readFileSync(path, 'utf8')).nested.map(
          (selector) => `${relative(SOURCE, path)}: ${selector}`
        )
      )
    ).toEqual([]);
  });

  it('names the subject of every selector with a `:has()` above it', () => {
    const found = offenders();
    expect(found.filter((entry) => !ALLOWED.has(entry))).toEqual([]);
  });

  it('allows no stale exception', () => {
    const found = new Set(offenders());
    expect([...ALLOWED.keys()].filter((entry) => !found.has(entry))).toEqual(
      []
    );
  });
});
