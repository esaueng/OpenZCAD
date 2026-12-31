import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSEMBLY_SHEET_MEDIA } from '../components/assembly/AssemblyFloat';

/**
 * A touch phone held upright (phone-stage.css). happy-dom computes no
 * layout, so the live stage is measured by `test/e2e/phone-stage.spec.ts`;
 * these pin what that layout rests on and a refactor could quietly undo.
 */
const stylesDir = resolve(__dirname);
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const css = stripComments(
  readFileSync(join(stylesDir, 'components', 'phone-stage.css'), 'utf8')
);
const PHONE =
  '(pointer: coarse) and (max-width: 520px) and (min-height: 541px)';

/** The body of the first `@media` block whose prelude is exactly `query`. */
function mediaBlock(query: string): string {
  const at = css.indexOf(`@media ${query} {`);
  if (at < 0) throw new Error(`No @media ${query}`);
  let depth = 0;
  for (let index = css.indexOf('{', at); index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    if (css[index] === '}' && --depth === 0) {
      return css.slice(css.indexOf('{', at) + 1, index);
    }
  }
  throw new Error(`Unclosed @media ${query}`);
}

describe('the phone stage', () => {
  it('puts no tool away itself, and leaves every rail one column', () => {
    // What a short stage has no height for goes behind the rail's "…" by
    // name (useRailMore, target-size.css). A rule here that hid a tool
    // or gave a rail columns would leave it with no way back.
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/-rail\b|\.view-mode-bar|\.sketch-relations/.test(selector!))
        continue;
      expect(body, selector).not.toMatch(/display:\s*(?:none|grid)/);
      expect(body, selector).not.toMatch(/grid-template-columns/);
    }
  });

  it('applies to a phone and nothing else', () => {
    // A rule outside these would reach a tablet or a desktop, whose stage
    // has the room these take back.
    const queries = [...css.matchAll(/@media ([^{]+)\{/g)].map((match) =>
      match[1]!.trim()
    );
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      // Its width, held upright; its height, on its side.
      if (query === '(max-width: 520px)') continue;
      if (query === '(max-height: 540px)') continue;
      // Assemble's sheet, whatever points at it.
      if (query === ASSEMBLY_SHEET_MEDIA) continue;
      // The same phone under a finger, from 541px tall or a taller band.
      const height =
        /^\(pointer: coarse\) and \(max-width: 520px\) and \(min-height: (\d+)px\)/.exec(
          query
        )?.[1];
      expect(Number(height), query).toBeGreaterThanOrEqual(541);
    }
    const outside = css.replace(/@media[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
    expect(outside.trim()).toBe('');
  });

  it('follows target-size.css, whose rail widths its lanes start from', () => {
    const app = readFileSync(join(stylesDir, 'app.css'), 'utf8');
    const order = [
      ...app.matchAll(/@import '\.\/components\/([\w-]+)\.css'/g)
    ].map((match) => match[1]!);
    expect(order.indexOf('phone-stage')).toBeGreaterThan(
      order.indexOf('target-size')
    );
    expect(order.indexOf('phone-stage')).toBeGreaterThan(
      order.indexOf('quiet-stage')
    );
  });

  it('stands the Panels hidden pill on the stage where App.tsx renders it there', () => {
    // App.tsx moves the pill out of the rail under this query; the stage's
    // copy has no place but the one these rules give it.
    const app = readFileSync(resolve(stylesDir, '..', 'App.tsx'), 'utf8');
    expect(app).toContain(
      'ONE_COLUMN_PHONE_STAGE_MEDIA = `(pointer: coarse) and (max-width: ${PANEL_LANE_REST_MAX_WIDTH}px) and (min-height: 541px)`'
    );
    // One of the one-column blocks (the first is the rail's own).
    expect(css).toMatch(
      /@media \(pointer: coarse\) and \(max-width: 520px\) and \(min-height: 541px\) \{\s*\.viewer-area > \.panels-hidden-pill\.is-on-stage \{[^}]*position:\s*absolute/
    );
  });

  it('keeps what opens over the bar between the two one-column rails', () => {
    const block = mediaBlock(PHONE);
    // A pick's card: from the tool rail to the instrument rail, not on to
    // the window's edge under the rail's foot.
    expect(block).toMatch(
      /\.command-bar-lane > :is\(\.workspace-hint\.is-selection, \.workspace-notice\) \{[^}]*width:\s*calc\(\s*100vw - var\(--column-w\) - var\(--island-gap\) \* 2 - var\(--lane-end\)\s*\)/
    );
    // An empty project's actions: a row, which ends above the cube.
    expect(block).toMatch(
      /\.stage-empty-actions \{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/
    );
    // The bar's help, between the rails the workspace draws (re-check of
    // #2546): after the tool column only where there is one, and short of
    // the instrument rail only where its one-column foot reaches the bar.
    // Less a 180px sidebar Draw does not have, its text stood 16px wide.
    expect(block).toMatch(
      /\.workspace-hint-help > p \{[^}]*--help-start:\s*calc\(var\(--island-gap\) \+ 8px\);[^}]*--help-end:\s*0px;[^}]*right:\s*var\(--help-end\);[^}]*width:\s*min\(\s*360px,\s*calc\(100vw - var\(--island-gap\) - var\(--help-end\) - var\(--help-start\)\)/
    );
    expect(block).toMatch(
      /\.workspace\.has-column \.workspace-hint-help > p \{\s*--help-start:\s*calc\(var\(--column-w\) \+ var\(--island-gap\) \* 2 \+ 8px\)/
    );
    expect(block).toMatch(
      /\.viewer-area:has\(\.instrument-rail\) \.workspace-hint-help > p \{\s*--help-end:\s*calc\(var\(--rail-w\) \+ 8px\)/
    );
  });

  it("shows one list at a time: the search bar's, not the drawer under it", () => {
    expect(mediaBlock('(max-width: 520px)')).toMatch(
      /\.workspace:has\(\.command-bar\.open\) \.command-flyout \{\s*visibility: hidden;/
    );
  });

  it('starts the search bar at one place in every mode', () => {
    // View, Assemble and Draw kept the 200px sidebar's lane with no sidebar:
    // the bar was 180px of a 390px screen and read "Search comm".
    const block = mediaBlock('(max-width: 520px)');
    expect(block).toMatch(/--column-w:\s*var\(--rail-w\)/);
    expect(block).toMatch(
      /--lane-start:\s*calc\(\s*max\(var\(--rail-w\), var\(--readout-min-w\)\) \+ var\(--island-gap\) \* 2\s*\)/
    );
  });

  it('gives Assemble’s sheet the place Tweak’s has', () => {
    // The class is the component's, the place this file's: one query.
    const block = mediaBlock(ASSEMBLY_SHEET_MEDIA);
    expect(block).toMatch(
      /--assembly-sheet-h:\s*min\(\s*440px,\s*46dvh,\s*calc\(\s*var\(--rail-stage\) - var\(--assembly-sheet-foot\) -\s*var\(--assembly-rail-least, 126px\)/
    );
    const tweak = readFileSync(
      join(stylesDir, 'components', 'target-size.css'),
      'utf8'
    );
    expect(tweak).toMatch(
      /--tweak-sheet-h:\s*min\(\s*440px,\s*46dvh,\s*calc\(\s*var\(--rail-stage\) - var\(--lane-base\) - 36px -\s*var\(--tweak-rail-least, 126px\)/
    );
    // A finger's three buttons of the rail, over either.
    expect(tweak).toMatch(/--tweak-rail-least:\s*168px/);
    expect(css).toMatch(/--assembly-rail-least:\s*168px/);
  });
});
