/**
 * Build-time expansion of compound-leading `:is()` selector lists.
 *
 * The stylesheets name long lists of hosts once, inside `:is()`: every on
 * button, every selected row (see `styles/components/on-state.css`). That
 * reads well, but a browser cannot index such a rule. Blink files a rule
 * under the id, class or tag of its rightmost compound and tries only the
 * rules filed under an element's own; a multi-argument `:is()` has none of
 * those, so the rule is tried against every element on every style
 * recalculation. Where the `:is()` is an ancestor (`:is(…) *`), the
 * ancestor Bloom filter cannot reject it either, so each element walks its
 * whole ancestor chain trying every argument. On the workspace's ~3,000
 * elements a handful of such rules made one style recalculation take
 * 100-150 ms, the bulk of the long tasks while a large project opens.
 *
 * This rewrites `:is(A, B) rest` as `A rest, B rest`, which the browser can
 * index and filter, while keeping what the rule means:
 *
 * - **Matching** is unchanged: an element matches `:is(A, B) rest` exactly
 *   when it matches `A rest` or `B rest`. Only an `:is()` that starts a
 *   compound is expanded (one with no other key), and the simple selectors
 *   after it in its compound join each argument's last compound.
 * - **Specificity** is unchanged: an `:is()` weighs as its heaviest argument
 *   whichever one matched, so each lighter argument is padded up to that
 *   weight with no-op `:not()` selectors naming a class and an element that
 *   nothing uses ({@link SPECIFICITY_PAD}). An argument heavier than the
 *   heaviest in some column cannot be padded down; those stay together in
 *   a smaller `:is()` with the heaviest argument, which keeps the weight.
 * - **Validity** is unchanged: `:is()` forgives an argument the browser does
 *   not support, while a plain selector list drops the whole rule. Only
 *   arguments built from well-supported selectors are expanded.
 *
 * Anything this does not fully understand (escapes, namespaces, nesting,
 * unknown pseudo-classes) is left exactly as written.
 */

export type Specificity = readonly [
  ids: number,
  classes: number,
  types: number
];

/** A class and an element name that no markup uses, for `:not()` padding. */
export const SPECIFICITY_PAD = 'oz-sp';

/** At most this many selectors come out of one written selector. */
const MAX_EXPANSIONS = 512;

/** Pseudo-classes every supported browser (Chromium, Safari 17) parses. */
const SAFE_PSEUDO_CLASSES = new Set([
  'active',
  'checked',
  'default',
  'disabled',
  'empty',
  'enabled',
  'first-child',
  'first-of-type',
  'focus',
  'focus-visible',
  'focus-within',
  'hover',
  'indeterminate',
  'invalid',
  'last-child',
  'last-of-type',
  'link',
  'only-child',
  'only-of-type',
  'optional',
  'placeholder-shown',
  'read-only',
  'read-write',
  'required',
  'root',
  'target',
  'valid',
  'visited'
]);
const SAFE_FUNCTIONAL_PSEUDO_CLASSES = new Set([
  'is',
  'where',
  'not',
  'has',
  'nth-child',
  'nth-last-child',
  'nth-of-type',
  'nth-last-of-type'
]);
const LEGACY_PSEUDO_ELEMENTS = new Set([
  'before',
  'after',
  'first-line',
  'first-letter'
]);

/** A selector outside what the readers here understand. */
export class Unsupported extends Error {}

function isIdentChar(char: string): boolean {
  return /[A-Za-z0-9_-]/.test(char) || char.charCodeAt(0) > 0x7f;
}

/** Index just past the `)` or `]` closing the group opened at `open`. */
export function closeGroup(text: string, open: number): number {
  const stack: string[] = [];
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '\\') throw new Unsupported('escape');
    if (char === '"' || char === "'") {
      const end = text.indexOf(char, index + 1);
      if (end < 0) throw new Unsupported('unterminated string');
      index = end;
    } else if (char === '(' || char === '[') {
      stack.push(char === '(' ? ')' : ']');
    } else if (char === ')' || char === ']') {
      if (stack.pop() !== char) throw new Unsupported('unbalanced');
      if (stack.length === 0) return index + 1;
    }
  }
  throw new Unsupported('unbalanced');
}

/** Splits on `separator` outside parentheses, brackets and strings. */
export function splitTopLevel(text: string, separator = ','): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '\\') throw new Unsupported('escape');
    if (char === '(' || char === '[' || char === '"' || char === "'") {
      index =
        char === '"' || char === "'"
          ? text.indexOf(char, index + 1)
          : closeGroup(text, index) - 1;
      if (index < 0) throw new Unsupported('unterminated string');
    } else if (char === separator) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim());
}

export function readIdent(text: string, start: number): number {
  let index = start;
  while (index < text.length && isIdentChar(text[index]!)) index += 1;
  if (index === start) throw new Unsupported(`identifier at ${start}`);
  return index;
}

function maxSpecificity(list: readonly Specificity[]): Specificity {
  return list.reduce<Specificity>(
    (best, next) => (compareSpecificity(next, best) > 0 ? next : best),
    [0, 0, 0]
  );
}

export function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function add(a: Specificity, b: Specificity): Specificity {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** Specificity of a selector list argument; a relative one may lead with a combinator. */
function listSpecificity(list: string, relative: boolean): Specificity {
  return maxSpecificity(
    splitTopLevel(list).map((selector) =>
      complexSpecificity(
        relative ? selector.replace(/^[>+~]\s*/, '') : selector
      )
    )
  );
}

/** Specificity of one complex selector (Selectors Level 4). */
function complexSpecificity(selector: string): Specificity {
  let total: Specificity = [0, 0, 0];
  let index = 0;
  const text = selector.trim();
  if (text === '') throw new Unsupported('empty selector');
  while (index < text.length) {
    const char = text[index]!;
    if (/\s|[>+~]/.test(char)) {
      index += 1;
    } else if (char === '#') {
      index = readIdent(text, index + 1);
      total = add(total, [1, 0, 0]);
    } else if (char === '.') {
      index = readIdent(text, index + 1);
      total = add(total, [0, 1, 0]);
    } else if (char === '[') {
      index = closeGroup(text, index);
      total = add(total, [0, 1, 0]);
    } else if (char === '*') {
      index += 1;
    } else if (char === ':' && text[index + 1] === ':') {
      const end = readIdent(text, index + 2);
      if (text[end] === '(') throw new Unsupported('functional pseudo-element');
      index = end;
      total = add(total, [0, 0, 1]);
    } else if (char === ':') {
      const end = readIdent(text, index + 1);
      const name = text.slice(index + 1, end).toLowerCase();
      if (text[end] === '(') {
        const close = closeGroup(text, end);
        const inner = text.slice(end + 1, close - 1);
        if (name === 'where') {
          // Weightless by definition.
        } else if (name === 'is' || name === 'not') {
          total = add(total, listSpecificity(inner, false));
        } else if (name === 'has') {
          total = add(total, listSpecificity(inner, true));
        } else if (name.startsWith('nth-')) {
          const of = /\sof\s/i.exec(inner);
          total = add(total, [0, 1, 0]);
          if (of)
            total = add(
              total,
              listSpecificity(inner.slice(of.index + of[0].length), false)
            );
        } else {
          total = add(total, [0, 1, 0]);
        }
        index = close;
      } else {
        index = end;
        total = add(
          total,
          LEGACY_PSEUDO_ELEMENTS.has(name) ? [0, 0, 1] : [0, 1, 0]
        );
      }
    } else if (isIdentChar(char)) {
      index = readIdent(text, index);
      if (text[index] === '|') throw new Unsupported('namespace');
      total = add(total, [0, 0, 1]);
    } else {
      throw new Unsupported(`character ${char}`);
    }
  }
  return total;
}

/** Specificity of a selector list's heaviest selector, or null when unsure. */
export function selectorSpecificity(selector: string): Specificity | null {
  try {
    return listSpecificity(selector, false);
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
}

/**
 * A character `\s` and `trim()` read as whitespace but CSS does not (a
 * no-break space, for one): to CSS it is part of an identifier or an error.
 * Every reader here splits on `\s`, so a selector holding one is left as
 * written rather than cut where a browser would not cut it.
 */
export const NON_CSS_SPACE = /[^\S \t\n\r\f]/;

/**
 * Whether `argument` uses only selectors every supported browser parses, so
 * that taking it out of a forgiving `:is()` cannot invalidate its rule.
 */
function wellSupported(argument: string): boolean {
  if (/::|&|\||\\/.test(argument)) return false;
  if (NON_CSS_SPACE.test(argument)) return false;
  try {
    return validComplex(argument, false, true);
  } catch (error) {
    if (error instanceof Unsupported) return false;
    throw error;
  }
}

/** A CSS identifier: not starting with a digit, nor `-` and a digit. */
const IDENT = /^(?:--|-?[A-Za-z_\u0080-\uffff])[\w\u0080-\uffff-]*$/;
const NTH = /^\s*(?:odd|even|[+-]?\d*n(?:\s*[+-]\s*\d+)?|[+-]?\d+)\s*$/i;
// Only the `i` flag: Safari 17 rejects `s`, which would drop the whole
// expanded list where `:is()` only dropped that argument.
const ATTRIBUTE =
  /^\[\s*-?[A-Za-z_][\w-]*\s*(?:[~^$*]?=\s*(?:"[^"]*"|'[^']*'|-?[A-Za-z_][\w-]*)\s*(?:[iI]\s*)?)?\]$/;

/**
 * Whether `selector` is one complex selector every supported browser
 * accepts, checked to the grammar rather than by shape: a plain selector
 * list drops its whole rule for one invalid item, where `:is()` only drops
 * that argument, so an argument is expanded only when it is certainly
 * valid. `relative` admits a leading combinator (inside `:has()`); `has`
 * whether a `:has()` may appear (never inside another).
 */
function validComplex(
  selector: string,
  relative: boolean,
  has: boolean
): boolean {
  const text = selector.trim();
  let index = 0;
  const skipSpace = () => {
    while (index < text.length && /\s/.test(text[index]!)) index += 1;
  };
  if (relative && /^[>+~]/.test(text)) {
    index = 1;
    skipSpace();
  }
  for (;;) {
    const end = compoundEnd(text, index);
    if (end === index || !validCompound(text.slice(index, end), has))
      return false;
    index = end;
    skipSpace();
    if (index === text.length) return true;
    if (/[>+~]/.test(text[index]!)) {
      index += 1;
      skipSpace();
    }
  }
}

/** Index just past the compound selector starting at `start`. */
function compoundEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length && !/\s|[>+~]/.test(text[index]!)) {
    const char = text[index]!;
    if (char === '(' || char === '[') index = closeGroup(text, index);
    else if (char === '"' || char === "'") throw new Unsupported('string');
    else index += 1;
  }
  return index;
}

/** Whether `compound` is a valid compound selector of supported parts. */
function validCompound(compound: string, has: boolean): boolean {
  let index = 0;
  if (compound[0] === '*') index = 1;
  else if (/[A-Za-z_-]/.test(compound[0] ?? '')) {
    const end = readIdent(compound, 0);
    if (!IDENT.test(compound.slice(0, end))) return false;
    index = end;
  }
  while (index < compound.length) {
    const char = compound[index]!;
    if (char === '.' || char === '#') {
      const end = readIdent(compound, index + 1);
      if (!IDENT.test(compound.slice(index + 1, end))) return false;
      index = end;
    } else if (char === '[') {
      const end = closeGroup(compound, index);
      if (!ATTRIBUTE.test(compound.slice(index, end))) return false;
      index = end;
    } else if (char === ':') {
      const end = readIdent(compound, index + 1);
      const name = compound.slice(index + 1, end).toLowerCase();
      if (compound[end] !== '(') {
        if (!SAFE_PSEUDO_CLASSES.has(name)) return false;
        index = end;
        continue;
      }
      if (!SAFE_FUNCTIONAL_PSEUDO_CLASSES.has(name)) return false;
      const close = closeGroup(compound, end);
      const inner = compound.slice(end + 1, close - 1);
      const valid = name.startsWith('nth-')
        ? NTH.test(inner)
        : name === 'has'
          ? has &&
            splitTopLevel(inner).every((part) =>
              validComplex(part, true, false)
            )
          : splitTopLevel(inner).every((part) =>
              validComplex(part, false, has)
            );
      if (!valid) return false;
      index = close;
    } else return false;
  }
  return index > 0;
}

/** Whether a selector combines compounds (descendant, `>`, `+` or `~`). */
function hasTopLevelCombinator(selector: string): boolean {
  const text = selector.trim();
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '(' || char === '[') index = closeGroup(text, index) - 1;
    else if (char === '"' || char === "'")
      index = text.indexOf(char, index + 1);
    else if (/\s|[>+~]/.test(char)) return true;
  }
  return false;
}

export function difference(a: Specificity, b: Specificity): Specificity {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** The selector with each element name written `:where(name)`: no weight. */
function weightlessTypes(selector: string): string {
  let out = '';
  let compoundStart = true;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index]!;
    if (/\s|[>+~]/.test(char)) {
      compoundStart = true;
      out += char;
    } else if (char === '(' || char === '[') {
      const close = closeGroup(selector, index);
      out += selector.slice(index, close);
      index = close - 1;
      compoundStart = false;
    } else if (compoundStart && /[A-Za-z]/.test(char)) {
      const end = readIdent(selector, index);
      out += `:where(${selector.slice(index, end)})`;
      index = end - 1;
      compoundStart = false;
    } else {
      out += char;
      compoundStart = false;
    }
  }
  return out;
}

/** The no-op `:not()` selectors that raise a selector by `delta`. */
export function padding(delta: Specificity): string {
  return (
    `:not(#${SPECIFICITY_PAD})`.repeat(delta[0]) +
    `:not(.${SPECIFICITY_PAD})`.repeat(delta[1]) +
    `:not(${SPECIFICITY_PAD})`.repeat(delta[2])
  );
}

/**
 * The first compound that starts with a multi-argument `:is()`: its start,
 * the end of the `:is()`, and the end of the compound.
 */
function leadingIs(
  selector: string
): { start: number; close: number; end: number } | null {
  let compoundStart = true;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index]!;
    if (/\s|[>+~]/.test(char)) {
      compoundStart = true;
      continue;
    }
    const startsIs =
      compoundStart && /^:is\(/i.test(selector.slice(index, index + 4));
    compoundStart = false;
    if (char === '(' || char === '[' || char === '"' || char === "'") {
      index =
        char === '"' || char === "'"
          ? selector.indexOf(char, index + 1)
          : closeGroup(selector, index) - 1;
      if (index < 0) throw new Unsupported('unterminated string');
      continue;
    }
    if (!startsIs) continue;
    const close = closeGroup(selector, index + 3);
    let end = close;
    while (end < selector.length && !/\s|[>+~]/.test(selector[end]!)) {
      const next = selector[end]!;
      end =
        next === '(' || next === '['
          ? closeGroup(selector, end)
          : next === '"' || next === "'"
            ? selector.indexOf(next, end + 1) + 1
            : end + 1;
      if (end <= 0) throw new Unsupported('unterminated string');
    }
    if (splitTopLevel(selector.slice(index + 4, close - 1)).length > 1)
      return { start: index, close, end };
    index = close - 1;
  }
  return null;
}

/** Expansions of one complex selector, each with the original's weight. */
export function expandComplexSelector(selector: string): string[] | null {
  if (NON_CSS_SPACE.test(selector)) return null;
  try {
    return expandComplex(selector);
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
}

/**
 * `leading` when `selector` starts the written complex selector: an
 * argument with its own combinator flattens only there.
 */
function expandComplex(selector: string, leading = true): string[] {
  const found = leadingIs(selector);
  if (!found) return [selector];
  const prefix = selector.slice(0, found.start);
  const rest = selector.slice(found.close, found.end);
  const suffix = selector.slice(found.end);
  const args = splitTopLevel(selector.slice(found.start + 4, found.close - 1));
  if (args.some((argument) => argument === '' || !wellSupported(argument))) {
    // An argument this cannot vouch for keeps the whole `:is()` as written;
    // what follows it may still expand.
    const head = selector.slice(0, found.end);
    return expandComplex(suffix, false).map((tail) => head + tail);
  }
  const weights = args.map((argument) => complexSpecificity(argument));
  const heaviest = maxSpecificity(weights);
  const heaviestArgument = args[weights.indexOf(heaviest)]!;
  const heads: string[] = [];
  const residual: string[] = [];
  args.forEach((argument, index) => {
    // `:is(.b .c)` after another compound is not `.b .c` there: in
    // `.a :is(.b .c)` the `.a` need not sit between `.b` and the subject.
    // An argument with its own combinator flattens only at the start.
    if ((!leading || prefix.trim() !== '') && hasTopLevelCombinator(argument)) {
      residual.push(argument);
      return;
    }
    // Padding only adds weight. An argument heavier than the heaviest in
    // some column (`nav button` beside `.a .b`) first has its element names
    // made weightless, `:where(button)`, which matches the same.
    let written = argument;
    let delta = difference(heaviest, weights[index]!);
    if (delta.some((value) => value < 0)) {
      written = weightlessTypes(argument);
      delta = difference(heaviest, complexSpecificity(written));
    }
    if (delta.some((value) => value < 0)) residual.push(argument);
    else heads.push(`${prefix}${written}${padding(delta)}${rest}`);
  });
  if (residual.length > 0)
    heads.push(
      `${prefix}:is(${[...new Set([...residual, heaviestArgument])].join(', ')})${rest}`
    );
  const tails = expandComplex(suffix, false);
  return heads.flatMap((head) => tails.map((tail) => head + tail));
}

/**
 * The selector list with every compound-leading multi-argument `:is()`
 * expanded, or null when nothing changes (or this cannot vouch for it).
 */
export function expandIsSelectorList(selector: string): string | null {
  if (!/:is\(/i.test(selector) || NON_CSS_SPACE.test(selector)) return null;
  try {
    const expanded = splitTopLevel(selector).flatMap((complex) => {
      const out = expandComplex(complex);
      if (out.length > MAX_EXPANSIONS) return [complex];
      return out;
    });
    const unique = [...new Set(expanded)];
    if (unique.length > MAX_EXPANSIONS) return null;
    const result = unique.join(',\n');
    return result === splitTopLevel(selector).join(',\n') ? null : result;
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
}

/** The subset of a PostCSS rule this plugin reads and writes. */
interface SelectorRule {
  selector: string;
}

/** PostCSS plugin applying {@link expandIsSelectorList} to every rule once. */
export function expandIsSelectors() {
  return {
    postcssPlugin: 'openzcad-expand-is-selectors',
    Once(root: { walkRules(callback: (rule: SelectorRule) => void): void }) {
      root.walkRules((rule) => {
        const expanded = expandIsSelectorList(rule.selector);
        if (expanded !== null) rule.selector = expanded;
      });
    }
  };
}
