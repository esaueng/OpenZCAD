import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * L02 slice 1 (docs/plans/ipad-touch-plan-2026-11-05.md): screen scaling and
 * touch sizing rules that happy-dom cannot see, since it computes no layout.
 */
const stylesDir = resolve(__dirname);
const componentsDir = join(stylesDir, 'components');
const srcDir = resolve(__dirname, '..');

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (path: string) => stripComments(readFileSync(path, 'utf8'));

function filesUnder(dir: string, extension: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path, extension);
    return entry.name.endsWith(extension) && !entry.name.includes('.test.')
      ? [path]
      : [];
  });
}

const stylesheets = [
  ...filesUnder(stylesDir, '.css'),
  ...filesUnder(join(srcDir, 'theme'), '.css')
].map((path) => ({ path, css: read(path) }));

/** The body of the first `@media` block whose prelude is exactly `query`. */
function mediaBlock(css: string, query: string): string {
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

/** Leaf rules as [selector, declarations]; at-rule preludes are skipped. */
function leafRules(css: string): Array<[string, string]> {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => [
    match[1]!.replace(/@media[^{]*$/, '').trim(),
    match[2]!
  ]);
}

type Sheet = { path: string; css: string };

/**
 * The stylesheets as the regular workspace sees them: rules scoped to the
 * compact shell (U12, `[data-shell='compact']`) never apply there.
 */
const regularStylesheets = stylesheets.map(({ path, css }) => ({
  path,
  css: css.replace(/[^{}]*\[data-shell=(['"])compact\1\][^{}]*\{[^{}]*\}/g, '')
}));

/** Every px value a custom property is given anywhere in `sheets`. */
function customPropertyPx(
  name: string,
  sheets: Sheet[],
  seen = new Set<string>()
): number[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const pattern = new RegExp(`${name}:\\s*([^;]+);`, 'g');
  return sheets.flatMap(({ css }) =>
    [...css.matchAll(pattern)].flatMap((match) =>
      fontSizePx(match[1]!, sheets, seen)
    )
  );
}

function fontSizePx(
  value: string,
  sheets: Sheet[],
  seen = new Set<string>()
): number[] {
  const px = /^(\d+(?:\.\d+)?)px$/.exec(value.trim());
  if (px) return [Number(px[1])];
  const variable = /^var\((--[\w-]+)\)$/.exec(value.trim());
  return variable ? customPropertyPx(variable[1]!, sheets, seen) : [];
}

/** Class names given to a text field in the components. */
function fieldClassNames(): Set<string> {
  const names = new Set<string>();
  const sources = [
    ...filesUnder(join(srcDir, 'components'), '.tsx'),
    join(srcDir, 'App.tsx')
  ];
  for (const path of sources) {
    const source = readFileSync(path, 'utf8');
    for (const field of source.matchAll(
      /<(?:input|textarea|select)\b([^>]*?)>/gs
    )) {
      const className = /className=\{?["'`]([^"'`]+)/.exec(field[1]!);
      for (const name of className?.[1]?.split(/\s+/) ?? []) {
        if (/^[a-z][\w-]*$/.test(name)) names.add(name);
      }
    }
  }
  return names;
}

describe('screen scaling', () => {
  it('sizes to the dynamic viewport, which Safari keeps clear of its toolbars', () => {
    const large = stylesheets
      .filter(({ css }) => /\b100vh\b/.test(css))
      .map(({ path }) => path);
    expect(large).toEqual([]);
  });
});

describe('touch targets', () => {
  const targetSize = read(join(componentsDir, 'target-size.css'));

  it('draws coarse-pointer rail, command and Done/Cancel targets at 44 px', () => {
    const block = mediaBlock(targetSize, '(pointer: coarse)');
    const sizes = [
      ...block.matchAll(/(?:min-)?(?:width|height):\s*(\d+)px/g)
    ].map((match) => Number(match[1]));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBe(44);
    expect(block).toMatch(/--rail-w:\s*52px/);
  });

  it('keeps every rail one column, at any size and with any pointer', () => {
    // Owner, 30 Dec 2026: "I don't like how it makes two columns." A rail
    // that runs out of height puts tools behind its "…" instead.
    const rail =
      /(?:\.instrument-rail|\.viewer-rail|\.command-rail|\.command-rail-(?:pins|group)|\.rail-group|\.sketch-rail|\.sketch-relations|\.view-mode-bar|\.view-mode-group|\.tweak-rail|\.drawing-rail-group)(?::[\w-]+(?:\([^)]*\)+)?)*$/;
    const folded = regularStylesheets.flatMap(({ path, css }) =>
      leafRules(css)
        .filter(([selector]) =>
          selector.split(/,\s*\n\s*/).some((part) => rail.test(part.trim()))
        )
        .filter(([, body]) =>
          /grid-template-columns:(?!\s*(?:none|44px|minmax\(0, 1fr\));)|grid-auto-flow:\s*column|flex-wrap:\s*wrap(?!-)|flex-direction:\s*row|(?:^|[^-])columns:/.test(
            body
          )
        )
        .map(([selector]) => `${path.split('/').at(-1)}: ${selector}`)
    );
    expect(folded).toEqual([]);
  });

  it('never shrinks a rail’s 44 px targets to fit a short window', () => {
    // A phone on its side drew them at 40 px, three abreast.
    for (const { path, css } of regularStylesheets) {
      for (const match of css.matchAll(
        /@media ([^{]*pointer: coarse[^{]*)\{((?:[^{}]|\{[^{}]*\})*)\}/g
      )) {
        for (const [selector, body] of leafRules(match[2]!)) {
          if (
            !/\.rail-button|button\.command-rail|\.sketch-rail button(?! svg)/.test(
              selector
            )
          )
            continue;
          for (const size of body.matchAll(
            /(?:^|[\s;])(?:min-)?(?:width|height):\s*(\d+)px/g
          ))
            expect(
              Number(size[1]),
              `${path}: ${match[1]} ${selector}`
            ).toBeGreaterThanOrEqual(44);
        }
      }
    }
  });

  it('draws the start screen storage readout 44 px tall on touch', () => {
    // 14 Nov 2026: the readout is one button under its line, 34 px tall on a
    // phone between the column's foot and the launch row.
    const block = mediaBlock(
      read(join(componentsDir, 'touch-targets.css')),
      '(pointer: coarse)'
    );
    expect(block).toMatch(/\.start-account-head\s*\{[^}]*min-height:\s*44px/);
  });

  it('gives every control in the Assemble panel a 44 px line', () => {
    // An iPad in the default layout draws the desktop's panel: its links,
    // fields, joint types and segments were 24 to 40 px tall.
    const css = read(join(componentsDir, 'touch-targets.css'));
    const query = '(pointer: coarse) and (min-height: 541px)';
    const block = mediaBlock(
      css.slice(css.lastIndexOf(`@media ${query} {`)),
      query
    );
    // One list with the panel's rows, buttons and checks.
    const panel =
      /\.assembly-panel\s*:is\(([\s\S]*?)\n\s*\),([^{]*)\{([^}]*)\}/.exec(
        block
      );
    expect(panel?.[3]).toMatch(/min-height:\s*44px/);
    for (const control of [
      '.assembly-link-button',
      '.assembly-kind-option',
      '.assembly-position-apply',
      '.assembly-study-action',
      '.oz-segment',
      'select',
      'summary'
    ])
      expect(panel?.[1]).toContain(control);
  });

  it('gives the × of an Assemble row a finger’s width at any height', () => {
    // 22 and 24 px wide beside 44 px targets, and on a phone held sideways.
    const css = read(join(componentsDir, 'touch-targets.css'));
    const wide = leafRules(
      css
        .split('@media (pointer: coarse) {')
        .slice(1)
        .map((rest) =>
          mediaBlock(`@media (pointer: coarse) {${rest}`, '(pointer: coarse)')
        )
        .join('\n')
    ).filter(([, declarations]) => /(^|[\s;])width:\s*44px/.test(declarations));
    for (const control of [
      '.assembly-study-action',
      '.assembly-position-delete'
    ])
      expect(wide.some(([selector]) => selector.includes(control))).toBe(true);
  });
});

describe('touch browser behaviour', () => {
  const touch = read(join(componentsDir, 'touch.css'));
  const coarse = mediaBlock(touch, '(pointer: coarse)');

  it('loads after every sizing rule', () => {
    const app = read(join(stylesDir, 'app.css'));
    const imports = [
      ...app.matchAll(/@import '\.\/components\/([\w-]+)\.css'/g)
    ].map((match) => match[1]);
    expect(imports.at(-1)).toBe('touch');
  });

  it('stops the page rubber-banding under a gesture', () => {
    expect(touch).toMatch(/html,\s*body\s*\{\s*overscroll-behavior:\s*none;/);
  });

  it('keeps press-and-hold on the model from selecting text, and fields editable', () => {
    expect(coarse).toMatch(
      /\.viewer-host\s*\{[^}]*-webkit-touch-callout:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*user-select:\s*none;/
    );
    expect(coarse).toMatch(
      /\.viewer-host\s*:is\(input, textarea,[^)]*\)\)?\s*\{[^}]*-webkit-user-select:\s*text;/
    );
  });

  it('draws touch fields at 16 px, the size iOS does not zoom into', () => {
    expect(coarse).toMatch(
      /input:not\([^)]*\),\s*select,\s*textarea\s*\{\s*font-size:\s*16px !important;/
    );
  });

  it("sets the search bar's resting line and completion at its field's 16 px", () => {
    // At 13px over a 16px field, "fillet" was completed in smaller letters
    // than it was typed in.
    const target = read(join(componentsDir, 'target-size.css'));
    expect(target).toMatch(
      /@media \(pointer: coarse\) \{\s*\.workspace\.column-layout \{\s*--rail-w: 52px;\s*--command-bar-fs: 16px;/
    );
  });

  it("gives the hidden search key's room back to the words, and rests on whole rows", () => {
    const targets = read(join(componentsDir, 'touch-targets.css'));
    const touchOnly = mediaBlock(
      targets,
      '(hover: none) and (pointer: coarse)'
    );
    expect(touchOnly).toMatch(
      /\.command-bar > kbd,\s*\.command-bar-lane\.command-bar-lane \.command-bar:not\(\.open\) > kbd,/
    );
    expect(touchOnly).toMatch(
      /\.workspace-hint-text\.workspace-hint-text \{\s*margin-right: 0;/
    );
    expect(targets).toMatch(
      /\.command-bar-float \.palette-list \{\s*max-height: calc\(round\(down, min\(322px, 55vh - 38px\), 45px\) \+ 7px\);/
    );
  });

  const fieldClasses = [...fieldClassNames()];
  const fieldRule = (selector: string) =>
    /(?:^|[\s,>+~(])(?:input|select|textarea)\b/.test(selector) ||
    fieldClasses.some((name) =>
      new RegExp(`\\.${name}(?![\\w-])`).test(selector)
    );
  /** Field rules in `sheets` drawn larger than `floor` px. */
  const fieldsAbove = (sheets: Sheet[], floor: number) =>
    sheets.flatMap(({ path, css }) =>
      leafRules(css).flatMap(([selector, declarations]) => {
        const size = /font-size:\s*([^;!]+)/.exec(declarations)?.[1];
        if (!size || !fieldRule(selector)) return [];
        return fontSizePx(size, sheets).some((px) => px > floor)
          ? [`${path}: ${selector} (${size.trim()})`]
          : [];
      })
    );

  it('only ever raises a field: no field rule is drawn above 16 px', () => {
    expect(fieldClasses.length).toBeGreaterThan(0);
    expect(fieldsAbove(regularStylesheets, 16)).toEqual([]);
  });

  it('draws compact touch fields at the compact body size, and only raises them too', () => {
    // The compact shell's body type is 17 px (U12), so its touch fields are
    // drawn at 17 px rather than lowered to the regular 16 px floor.
    expect(coarse).toMatch(
      /\[data-shell='compact'\]\s+input:not\([^)]*\),\s*\[data-shell='compact'\]\s+select,\s*\[data-shell='compact'\]\s+textarea\s*\{\s*font-size:\s*17px !important;/
    );
    expect(fieldsAbove(stylesheets, 17)).toEqual([]);
  });
});
