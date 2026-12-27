import {
  NON_CSS_SPACE,
  Unsupported,
  closeGroup,
  difference,
  padding,
  readIdent,
  selectorSpecificity,
  splitTopLevel
} from './expandIsSelectors';

/**
 * Build-time guard that keeps `:hover` to pointers that hover.
 *
 * A tap on a touch screen leaves `:hover` standing on what was tapped until
 * the next tap somewhere else, so a rail button switched off kept the fill
 * of one that is on, and a closed menu's button stayed lit. The stylesheets
 * hold several hundred `:hover` rules, and one more written without a guard
 * would bring the fault back. So the guard is applied here, to every rule,
 * and the source goes on saying what it means: "under the pointer".
 *
 * A selector that needs `:hover` moves under `@media (any-hover: hover)`,
 * in the place of the rule it came from, so order and specificity (and with
 * them the cascade) stay as written. `any-hover` and not `hover`: an iPad
 * with a trackpad still calls the finger its primary pointer.
 *
 * - `.a:hover, .a:focus-visible` splits: only `.a:hover` is guarded.
 * - `.a:is(:hover, :focus-visible)` keeps `.a:is(:focus-visible)` for every
 *   device and guards the whole.
 * - `.a:not(:hover)`, a resting look, has the opposite fault: on touch it
 *   would lift from what was tapped last. It stays as written, and
 *   `@media (any-hover: none)` repeats it with the hover condition gone.
 *
 * A rule already inside a media query that asks about hover is left alone:
 * its author has answered the question. Where a selector loses a condition,
 * no-op `:not()` padding keeps its weight (see `expandIsSelectors`).
 * `guardHover.test.ts` runs the app's stylesheets through this and fails on
 * any `:hover` left unguarded.
 */

export const HOVER_QUERY = '(any-hover: hover)';
export const NO_HOVER_QUERY = '(any-hover: none)';

/** What a selector comes to on a device where nothing can be hovered. */
interface Still {
  /** The selector without its hover conditions; null when it cannot match. */
  selector: string | null;
  /** Whether a `:hover` had to hold somewhere for (part of) it to match. */
  wants: boolean;
  /** Whether a `:hover` had to be absent (`:not(:hover)`). */
  refuses: boolean;
}

const HOVER = /:hover(?![\w-])/i;

/** The no-op selectors that make `written` weigh what `original` did. */
function weightLost(original: string, written: string): string {
  const before = selectorSpecificity(original);
  const after = written === '' ? ([0, 0, 0] as const) : weigh(written);
  if (!before || !after) throw new Unsupported('weight');
  const delta = difference(before, after);
  if (delta.some((value) => value < 0)) throw new Unsupported('weight');
  return padding(delta);
}

function weigh(selector: string) {
  return selectorSpecificity(selector);
}

/** {@link Still} of one complex selector. */
export function withoutHover(complex: string): Still {
  let out = '';
  let wants = false;
  let refuses = false;
  let dead = false;
  for (let index = 0; index < complex.length; index += 1) {
    const char = complex[index]!;
    if (char === '[') {
      const end = closeGroup(complex, index);
      out += complex.slice(index, end);
      index = end - 1;
      continue;
    }
    if (char !== ':' || complex[index + 1] === ':') {
      // `::part` and its like are copied with both colons.
      out += char === ':' ? '::' : char;
      if (char === ':') index += 1;
      continue;
    }
    const end = readIdent(complex, index + 1);
    const name = complex.slice(index + 1, end).toLowerCase();
    if (complex[end] !== '(') {
      if (name === 'hover') {
        wants = true;
        dead = true;
      } else out += complex.slice(index, end);
      index = end - 1;
      continue;
    }
    const close = closeGroup(complex, end);
    const whole = complex.slice(index, close);
    index = close - 1;
    if (!HOVER.test(whole)) {
      out += whole;
      continue;
    }
    if (!['is', 'where', 'has', 'not'].includes(name))
      throw new Unsupported(`:hover inside :${name}()`);
    const parts = splitTopLevel(complex.slice(end + 1, close - 1)).map(
      withoutHover
    );
    for (const part of parts) {
      wants ||= name === 'not' ? part.refuses : part.wants;
      refuses ||= name === 'not' ? part.wants : part.refuses;
    }
    const kept = parts.flatMap((part) => part.selector ?? []);
    if (kept.length === 0) {
      // `:not()` of nothing holds for everything; the others for nothing.
      if (name === 'not') out += weightLost(whole, '');
      else dead = true;
      continue;
    }
    const written = `:${name}(${kept.join(', ')})`;
    out += written + (name === 'where' ? '' : weightLost(whole, written));
  }
  return { selector: dead ? null : out, wants, refuses };
}

/** Where each selector of a list belongs. */
export interface HoverSplit {
  /** For every device. */
  always: string[];
  /** For {@link HOVER_QUERY}. */
  hover: string[];
  /** For {@link NO_HOVER_QUERY}. */
  none: string[];
}

/** The split of a selector list, or null when it needs none (or is unread). */
export function splitHover(selector: string): HoverSplit | null {
  if (!HOVER.test(selector) || NON_CSS_SPACE.test(selector)) return null;
  const split: HoverSplit = { always: [], hover: [], none: [] };
  try {
    for (const complex of splitTopLevel(selector)) {
      const still = withoutHover(complex);
      if (!still.wants && !still.refuses) split.always.push(complex);
      else if (still.wants && !still.refuses) {
        // Matching less without hover, what is left is safe everywhere.
        if (still.selector !== null) split.always.push(still.selector);
        split.hover.push(complex);
      } else {
        (still.wants ? split.hover : split.always).push(complex);
        if (still.selector !== null) split.none.push(still.selector);
      }
    }
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
  return split;
}

/* The subset of PostCSS this plugin reads and writes; the package itself is
   Vite's dependency, not one of ours. */
interface Container {
  type: string;
  name?: string;
  params?: string;
  parent?: Container;
}
interface AtRule extends Container {
  append(node: unknown): unknown;
}
interface StyleRule extends Container {
  selector: string;
  prev(): Container | undefined;
  clone(overrides: { selector: string }): StyleRule;
  before(node: unknown): unknown;
  remove(): unknown;
}
interface Root {
  walkRules(callback: (rule: StyleRule) => void): void;
}
interface Helpers {
  AtRule: new (init: { name: string; params: string }) => AtRule;
}

/** Whether a media query around `node` already asks about hover. */
export function asksAboutHover(node: Container): boolean {
  for (let at = node.parent; at; at = at.parent)
    if (at.name === 'media' && /\bhover\s*[:)]/.test(at.params ?? ''))
      return true;
  return false;
}

/** PostCSS plugin applying {@link splitHover} to every unguarded rule. */
export function guardHover() {
  return {
    postcssPlugin: 'openzcad-guard-hover',
    Once(root: Root, { AtRule }: Helpers) {
      const rules: StyleRule[] = [];
      root.walkRules((rule) => rules.push(rule));
      const made = new WeakSet<Container>();
      for (const rule of rules) {
        if (asksAboutHover(rule)) continue;
        const split = splitHover(rule.selector);
        if (!split) continue;
        const guarded = (query: string, selectors: string[]) => {
          if (selectors.length === 0) return;
          const copy = rule.clone({ selector: selectors.join(',\n') });
          const last = rule.prev();
          // Neighbouring hover rules share one block, in their own order.
          if (last && made.has(last) && last.params === query) {
            (last as AtRule).append(copy);
            return;
          }
          const block = new AtRule({ name: 'media', params: query });
          made.add(block);
          block.append(copy);
          rule.before(block);
        };
        if (split.always.length > 0)
          rule.before(rule.clone({ selector: split.always.join(',\n') }));
        guarded(HOVER_QUERY, split.hover);
        guarded(NO_HOVER_QUERY, split.none);
        rule.remove();
      }
    }
  };
}
