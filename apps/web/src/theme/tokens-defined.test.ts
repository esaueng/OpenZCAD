import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A `var(--x)` whose token nobody defines is not an error anywhere: the
 * property is simply dropped, or the fallback quietly becomes the value. That
 * is how the inspector's overflow menu shipped reading `--z-popover` and
 * `--shadow-popover` that had never existed. Every custom property a
 * stylesheet reads must be declared in a stylesheet, or set at runtime from a
 * component (the panel widths, the scale bar, the dimension label pose).
 */
const root = resolve(__dirname, '..');

function walk(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(path, keep));
    } else if (keep(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

const stylesheets = walk(root, (name) => name.endsWith('.css'));
const sources = walk(
  root,
  (name) => /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)
);

describe('custom properties', () => {
  it('are declared in a stylesheet or set at runtime before any stylesheet reads them', () => {
    const declared = new Set<string>();
    const used = new Map<string, string[]>();
    for (const sheet of stylesheets) {
      const css = readFileSync(sheet, 'utf8');
      for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:/g)) {
        declared.add(match[1]!);
      }
      for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
        const list = used.get(match[1]!) ?? [];
        list.push(sheet.slice(root.length + 1));
        used.set(match[1]!, list);
      }
    }
    const runtime = new Set<string>();
    for (const source of sources) {
      const code = readFileSync(source, 'utf8');
      for (const match of code.matchAll(/['"`](--[a-z0-9-]+)['"`:]/g)) {
        runtime.add(match[1]!);
      }
    }
    const undefinedTokens = [...used]
      .filter(([name]) => !declared.has(name) && !runtime.has(name))
      .map(([name, sheets]) => `${name} (${[...new Set(sheets)].join(', ')})`);
    expect(undefinedTokens).toEqual([]);
  });
});

/**
 * Whether a selector can select the compact shell. A rule that only
 * excludes it, with exactly `:not([data-shell='compact'])` and not inside
 * another negation, is the regular workspace's own; any other mention of
 * the attribute (a positive match, another value, a nested negation)
 * still counts.
 */
function selectsCompactShell(selector: string): boolean {
  const kept = selector.replace(
    /:not\(\[data-shell=(['"])compact\1\]\)/g,
    (exclusion, _quote, at: number) => {
      // Only outside every other parenthesis: inside one (a nested `:not`,
      // `:is`, `:has`) the exclusion can still select the compact shell.
      let depth = 0;
      for (const char of selector.slice(0, at)) {
        if (char === '(') depth += 1;
        if (char === ')') depth -= 1;
      }
      return depth === 0 ? '' : exclusion;
    }
  );
  return kept.includes('data-shell');
}

describe('compact shell selectors', () => {
  it('skips only a plain exclusion of the compact shell', () => {
    expect(
      selectsCompactShell(".app-shell:not([data-shell='compact']) .viewer-area")
    ).toBe(false);
    expect(selectsCompactShell(".app-shell[data-shell='compact'] .x")).toBe(
      true
    );
    expect(
      selectsCompactShell(
        ".app-shell:not([data-shell='compact']) .x,\n.app-shell[data-shell='compact'] .y"
      )
    ).toBe(true);
    expect(
      selectsCompactShell(".app-shell:not(:not([data-shell='compact'])) .x")
    ).toBe(true);
    expect(
      selectsCompactShell(".app-shell:not([data-shell='desktop']) .x")
    ).toBe(true);
    expect(selectsCompactShell('.app-shell:not([data-shell-preview]) .x')).toBe(
      true
    );
    expect(
      selectsCompactShell(".app-shell:not(.x, :not([data-shell='compact'])) .y")
    ).toBe(true);
    expect(
      selectsCompactShell(
        ".a:has(.b):not([data-shell='compact']) .viewer-area:has(.c > .d) .e"
      )
    ).toBe(false);
  });
});

describe('compact workspace tokens', () => {
  // The compact shell (U12) re-declares tokens under [data-shell='compact'].
  // A token it reads or re-declares that the regular :root lacks would work
  // on a phone and silently drop out on the desktop, or the reverse.
  const tokensCss = readFileSync(
    join(root, 'theme', 'tokens.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const rootStart = tokensCss.indexOf(':root {');
  const rootBlock = tokensCss.slice(
    rootStart,
    tokensCss.indexOf('}', rootStart)
  );
  const regular = new Set(
    [...rootBlock.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!)
  );
  const compactRules = stylesheets.flatMap((sheet) =>
    [
      ...readFileSync(sheet, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/([^{}]+)\{([^{}]*)\}/g)
    ]
      .filter((m) => selectsCompactShell(m[1]!))
      .map((m) => ({ sheet: sheet.slice(root.length + 1), body: m[2]! }))
  );

  it('finds the compact blocks', () => {
    expect(compactRules.length).toBeGreaterThanOrEqual(3);
  });

  it('re-declares only design tokens the regular workspace defines on :root', () => {
    // The compact theme blocks in tokens.css; a compact layout rule elsewhere
    // may still keep a private token of its own.
    const extra = compactRules
      .filter(({ sheet }) => sheet === join('theme', 'tokens.css'))
      .flatMap(({ sheet, body }) =>
        [...body.matchAll(/(--[a-z0-9-]+)\s*:/g)]
          .map((m) => m[1]!)
          .filter((name) => !regular.has(name))
          .map((name) => `${name} (${sheet})`)
      );
    expect(extra).toEqual([]);
  });

  it('reads only tokens that are defined for the compact shell', () => {
    // Declared on :root, in a compact block, or set at runtime from a
    // component (a sheet's live height, say).
    const compactDeclared = new Set(
      compactRules.flatMap(({ body }) =>
        [...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!)
      )
    );
    const runtime = new Set(
      sources.flatMap((source) =>
        [
          ...readFileSync(source, 'utf8').matchAll(/['"`](--[a-z0-9-]+)['"`:]/g)
        ].map((m) => m[1]!)
      )
    );
    const missing = compactRules.flatMap(({ sheet, body }) =>
      [...body.matchAll(/var\(\s*(--[a-z0-9-]+)/g)]
        .map((m) => m[1]!)
        .filter(
          (name) =>
            !regular.has(name) &&
            !compactDeclared.has(name) &&
            !runtime.has(name)
        )
        .map((name) => `${name} (${sheet})`)
    );
    expect(missing).toEqual([]);
  });
});

/**
 * Values the tokens already name, written out again (design review, system).
 * Each list below is what is left on purpose; anything new takes a token.
 */
describe('literals the tokens replace', () => {
  const css = new Map(
    stylesheets.map((sheet) => [
      basename(sheet),
      readFileSync(sheet, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    ])
  );
  const found = (pattern: RegExp, names = [...css.keys()]) =>
    names
      .filter((name) => name !== 'tokens.css')
      .flatMap((name) =>
        [...css.get(name)!.matchAll(pattern)].map(
          (match) => `${name}: ${match[0].replace(/\s+/g, ' ')}`
        )
      );

  it('sizes the compact shell’s type from its own scale', () => {
    // 12, 14 and 16px are off the scale on purpose: a badge, a chip, and the
    // floor under which iOS zooms a focused field.
    expect(
      found(/font-size:\s*(11|13|15|17|20|24)px/g, [
        'compact-shell.css',
        'compact-surfaces.css',
        'touch-workspace.css'
      ])
    ).toEqual([]);
  });

  it('times and eases the compact shell’s motion from the tokens', () => {
    const css = found(/(?:transition|animation):[^;]*;/g, [
      'compact-shell.css'
    ]).filter(
      (entry) =>
        /\b\d+ms\b|cubic-bezier/.test(entry) && !/: 0ms|infinite/.test(entry)
    );
    expect(css).toEqual([]);
  });

  it('paints the model’s own chips from the HUD tokens', () => {
    expect(
      found(
        /#(?:eaf1ff|dbe3f5|1c2026|fff4dc|101316)\b|rgba\((?:16, 19, 22|18, 21, 24|15, 17, 20|26, 30, 36|252, 253, 255)/gi
      )
    ).toEqual([]);
  });

  it('sets nothing under the type scale but the figures inside a mark', () => {
    // Two marks 14 and 22px tall, where the scale's smallest step does not
    // fit, and three drawn labels, sized in their drawing's own units. Then
    // the tool tray's words on the narrowest phone, where 11px cut one off.
    const small = [...css].flatMap(([name, text]) =>
      [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , rules]) =>
          /font-size:\s*(?:\d|10)(?:\.\d+)?px/.test(rules!)
        )
        .map(([, selector]) => `${name}: ${selector!.trim()}`)
    );
    expect(small).toEqual([
      'compact-shell.css: .compact-tray-caption',
      'drawing.css: .drawing-annotation-broken text',
      'quiet-stage.css: .rail-badge',
      'quiet-stage.css: .workspace-column .sketch-rail .sketch-dof-chip',
      'viewport-overlays.css: .cube-face-label',
      'viewport-overlays.css: .orientation-axis-label'
    ]);
    const tray = css.get('compact-shell.css')!;
    const before = tray.slice(0, tray.search(/font-size:\s*10px/));
    const phone = before.slice(before.lastIndexOf('@media'));
    expect(phone).toMatch(/^@media \(max-width: 340px\)/);
    // Still inside that block: it and the rule itself are open.
    expect(phone.split('{').length - phone.split('}').length).toBe(2);
  });

  it('dims what is disabled by the one token', () => {
    // A corner a fillet cannot take stays readable against the sketch.
    const allowed = ['sketch-mode.css: .sketch-fillet-corner:disabled'];
    const dims = [...css].flatMap(([name, text]) =>
      [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(
          ([, selector, rules]) =>
            /:disabled|aria-disabled|\[inert\]/.test(
              selector!.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
            ) && /(?<![-\w])opacity:\s*(?:0?\.\d+|[1-9]\d?%)/.test(rules!)
        )
        .map(([, selector]) => `${name}: ${selector!.trim()}`)
    );
    expect(dims.filter((entry) => !allowed.includes(entry))).toEqual([]);
  });

  it('weighs type with the two weights the tokens name', () => {
    // The HUD's typed-prefix letter and a refusal's headline sit between.
    expect(found(/font-weight:\s*(?:500|700)\b/g)).toEqual([]);
  });

  it('stacks by name past the shell’s own few layers', () => {
    expect(found(/z-index:\s*\d{3,}/g)).toEqual([]);
  });
});
