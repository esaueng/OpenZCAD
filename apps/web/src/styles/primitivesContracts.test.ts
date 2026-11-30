import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICON_STROKE_WIDTH } from '../lib/iconStroke';

/**
 * Shared primitives (U13 slice 2): the controls every layout repeats take
 * their paint from primitives.css, so the phone, the iPad and the desktop
 * cannot drift apart again. Four segmented controls had four tracks (the
 * page ground with a hairline, the raised surface, the surface, the recessed
 * surface) and three selected colours.
 */
const src = resolve(__dirname, '..');
const components = resolve(__dirname, 'components');

function strip(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function rules(css: string): { selector: string; body: string }[] {
  return [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.replace(/\s+/g, ' ').trim(),
    body: m[2]!
  }));
}

const sheets = readdirSync(components)
  .filter((name) => name.endsWith('.css'))
  .map((name) => ({
    name,
    css: readFileSync(join(components, name), 'utf8')
  }));

/**
 * Rules in every stylesheet whose selector matches `target` and that give
 * it any transition other than exactly `none`.
 */
function easing(target: RegExp): string[] {
  return sheets.flatMap(({ name, css }) =>
    rules(css)
      .filter(
        ({ selector, body }) =>
          target.test(selector) &&
          [...body.matchAll(/transition(?:-property)?\s*:\s*([^;]+)/g)].some(
            (m) => m[1]!.trim() !== 'none'
          )
      )
      .map(({ selector }) => `${name}: ${selector}`)
  );
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** Each segmented control: its source, and the class that hosts its items. */
const SEGMENTED = [
  {
    file: 'components/settingsControls.tsx',
    track: 'settings-segmented',
    item: '.settings-segmented'
  },
  {
    file: 'components/compact/CompactPanelSheet.tsx',
    track: 'compact-segments',
    item: '.compact-segment'
  },
  {
    file: 'components/compact/CompactLibrary.tsx',
    track: 'compact-segmented',
    item: '.compact-segment'
  },
  {
    file: 'components/CommandCard.tsx',
    track: 'command-flyout-filter',
    item: '.command-flyout-filter'
  },
  {
    file: 'components/assembly/AssemblyExplodedSection.tsx',
    track: 'assembly-segmented',
    item: '.assembly-segmented'
  },
  {
    file: 'components/assembly/MotionSetupCard.tsx',
    track: 'assembly-segmented',
    item: '.assembly-segmented'
  },
  {
    file: 'components/ToolCard.tsx',
    track: 'tool-card-submode',
    item: '.tool-card-submode'
  }
] as const;

describe('shared segmented control', () => {
  it.each(SEGMENTED)('$file renders the shared track and items', (host) => {
    const source = readFileSync(join(src, host.file), 'utf8');
    const track = new RegExp(
      `className=[{"\`'][^>]*\\b${host.track}\\b[^>]*\\boz-segmented\\b`
    );
    expect(source).toMatch(track);
    // Every item, not just one: a button left without the class keeps
    // neither the shared selection nor the focus ring. The track's element
    // ends at the first closing tag back at its opening line's indent
    // (the sources are Prettier-formatted).
    const lines = source.split('\n');
    const at = lines.findIndex((line) =>
      new RegExp(`\\b${host.track}\\b`).test(line)
    );
    let open = at;
    while (open > 0 && !/<(div|span)\b/.test(lines[open]!)) open -= 1;
    const indent = /^\s*/.exec(lines[open]!)![0];
    const close = lines.findIndex(
      (line, index) =>
        index > open && new RegExp(`^${indent}</(div|span)>`).test(line)
    );
    expect(close, 'track element closes').toBeGreaterThan(open);
    const region = lines.slice(open, close).join('\n');
    // Each button, up to the next one, must name the item class itself.
    const [, ...buttons] = region.split(/<button\b/);
    expect(
      buttons.filter((button) => !/\boz-segment\b(?!-)/.test(button)),
      'buttons without oz-segment'
    ).toEqual([]);
    expect(region).toMatch(/\boz-segment\b(?!-)/);
  });

  it('paints selection only in primitives.css', () => {
    // A host may size and shape its items, but a selected item's colours
    // come from the primitive, the accent fill the contrast test measures.
    const selected =
      /(\[aria-(pressed|selected|checked)='true'\]|:checked|\.(is-)?active\b)/;
    const repainted = sheets
      .filter(({ name }) => name !== 'primitives.css')
      .flatMap(({ name, css }) =>
        rules(css)
          .filter(
            ({ selector, body }) =>
              SEGMENTED.some((host) => selector.includes(host.item)) &&
              selected.test(selector) &&
              // Custom properties too: a host that reset the fill token
              // would erase the tint without naming a colour property.
              /(^|;)\s*(color|background(-color)?|box-shadow|border-color|--[\w-]+)\s*:/.test(
                body
              )
          )
          .map(({ selector }) => `${name}: ${selector}`)
      );
    expect(repainted).toEqual([]);
  });

  it("lets no host move or recolour a segment's focus ring", () => {
    // A host ring 2px outside an item ran into a chosen neighbour's accent
    // fill (the phone's shelves); the primitive keeps it inside.
    const moved = sheets
      .filter(({ name }) => name !== 'primitives.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          selector
            .split(',')
            .map((part) => part.trim())
            .filter(
              (part) =>
                part.includes(':focus') &&
                SEGMENTED.some((host) => part.includes(host.item)) &&
                /(^|;)\s*outline[\w-]*\s*:/.test(body)
            )
            .map((part) => `${name}: ${part}`)
        )
      );
    expect(moved).toEqual([]);
  });

  it("lets no host repaint an item's secondary text", () => {
    // The detail takes the selected text on a chosen item; a host colour
    // would undo that (a subtle count read 4.43:1 on the dark fill).
    const painted = sheets
      .filter(({ name }) => name !== 'primitives.css')
      .flatMap(({ name, css }) =>
        rules(css)
          .filter(
            ({ selector, body }) =>
              /\.compact-segment-count|\.oz-segment-detail/.test(selector) &&
              /(^|;)\s*color\s*:/.test(body)
          )
          .map(({ selector }) => `${name}: ${selector}`)
      );
    expect(painted).toEqual([]);
    const inherit = rules(
      readFileSync(join(components, 'primitives.css'), 'utf8')
    ).find(({ selector }) =>
      selector.includes('input:checked + .oz-segment .oz-segment-detail')
    );
    expect(inherit?.body).toMatch(/color:\s*inherit/);
  });

  it('draws the selection as the solid accent, with the tested label', () => {
    // Owner decision, 2026-11-30: a tint stood 1.2:1 from its track, under
    // the 3:1 a state needs. contrast.test.ts measures the accent on every
    // surface (3:1) and --color-on-accent on the accent (4.5:1).
    const css = readFileSync(join(components, 'primitives.css'), 'utf8');
    const primitive = rules(css).find(({ selector }) =>
      selector.includes('input:checked + .oz-segment')
    );
    expect(primitive?.body).toMatch(/color:\s*var\(--color-on-accent\)/);
    expect(primitive?.body).toMatch(/background:\s*var\(--color-accent\)/);
    // The ring stays inside its item, clear of a chosen neighbour's fill,
    // and on a chosen item takes the label colour measured on the accent.
    const focus = rules(css).find(({ selector }) =>
      /^\.oz-segment:focus-visible\s*,/.test(selector)
    );
    expect(focus?.body).toMatch(/outline-offset:\s*-2px/);
    const chosenFocus = rules(css).find(({ selector }) =>
      selector.includes('input:checked:focus-visible + .oz-segment')
    );
    expect(chosenFocus?.body).toMatch(
      /outline-color:\s*var\(--color-on-accent\)/
    );
    // No fade between the chosen and unchosen colours.
    const item = rules(css).find(({ selector }) => selector === '.oz-segment');
    // motion.css eases every button's colours by default, so the item has
    // to opt out explicitly.
    expect(item?.body).toMatch(/transition:\s*none/);
    const held = rules(css).find(
      ({ selector }) =>
        selector ===
        '.oz-segment *, .oz-segment *::before, .oz-segment *::after'
    );
    expect(held?.body).toMatch(/transition-property:\s*none/);
    // In any stylesheet: a segment, its contents, or a host's item parts.
    expect(
      easing(/\.oz-segment|\.compact-segment-count|\.compact-segment-label/)
    ).toEqual([]);
  });
});

describe('mode switch selection', () => {
  // The top bar's mode switch draws its choice as a sliding thumb, not as
  // a filled segment, but follows the same rule (owner decision 5).
  const css = readFileSync(join(components, 'view-mode.css'), 'utf8');
  const rule = (selector: string) =>
    rules(css).find((entry) => entry.selector === selector)?.body ?? '';

  it('slides a solid accent thumb under the chosen mode', () => {
    expect(rule('.mode-switch::before')).toMatch(
      /background:\s*var\(--color-accent\)/
    );
    expect(rule('.mode-switch-option.active')).toMatch(
      /color:\s*var\(--color-on-accent\)/
    );
  });

  it('rings a focused chosen mode in the label colour, inside the thumb', () => {
    expect(rule('.mode-switch-option.active:focus-visible')).toMatch(
      /outline-color:\s*var\(--color-on-accent\)/
    );
  });

  it('moves the thumb and the label together, at once', () => {
    // A sliding accent thumb left the chosen label, icon or focus ring on
    // the wrong ground mid-slide, under reduced motion and across a
    // relayout too. No rule may give the thumb, an option or anything in
    // it a transition, and all three opt out of the reduced-motion rule's
    // forced duration by property.
    // In any stylesheet, attribute-qualified thumbs included.
    expect(
      easing(/\.mode-switch(\[[^\]]*\])*::before|\.mode-switch-option/)
    ).toEqual([]);
    expect(
      rule(
        '.mode-switch::before, .mode-switch-option, .mode-switch-option *, .mode-switch-option *::before, .mode-switch-option *::after'
      )
    ).toMatch(/transition-property:\s*none/);
  });
});

describe('rail buttons that are on', () => {
  // Owner decision 6: a rail button that is on (a view toggle, the armed
  // tool, a pressed selection verb) is the solid accent with the on-accent
  // icon, as a chosen segment is; the tint stood 1.2:1 from the island.
  const RAIL_ON = [
    ['drawing.css', '.drawing-rail-button.active'],
    ['quiet-stage.css', '.view-rail > button.active'],
    ['quiet-stage.css', 'button.command-rail.active'],
    ['quiet-stage.css', '.tweak-rail button.active'],
    ['quiet-stage.css', '.workspace-column .sketch-rail button.active'],
    [
      'selection-rail.css',
      "button.command-rail.selection-rail-verb[aria-pressed='true']"
    ],
    ['viewer.css', '.rail-button.active'],
    ['viewer.css', ".rail-section-flip[aria-pressed='true']"],
    // The View instrument rail and the flyouts and tiles that arm a tool.
    ['view-mode.css', '.view-mode-button.active'],
    ['quiet-stage.css', '.sketch-relation.active'],
    ['quiet-stage.css', '.sketch-point-relation.active'],
    ['quiet-stage.css', '.sketch-modify-item.active'],
    ['direct-manipulation.css', '.sketch-type-tile.active'],
    ['quiet-stage.css', '.command-tile.active']
  ] as const;

  it.each(RAIL_ON)('%s %s is the solid accent', (file, selector) => {
    const body =
      rules(readFileSync(join(components, file), 'utf8')).find(
        (entry) => entry.selector === selector
      )?.body ?? '';
    expect(body).toMatch(/background:\s*var\(--color-accent\)/);
    expect(body).toMatch(/color:\s*var\(--color-on-accent\)/);
  });

  /** A selector list split at its top-level commas, not those in :not(). */
  function parts(selector: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < selector.length; index += 1) {
      const char = selector[index];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      else if (char === ',' && depth === 0) {
        out.push(selector.slice(start, index).trim());
        start = index + 1;
      }
    }
    return [...out, selector.slice(start).trim()];
  }

  const ON_TOKEN = /(\.active|\[aria-pressed='true'\])$/;
  const bases = RAIL_ON.map(([, on]) => on.replace(ON_TOKEN, ''));
  /** `part` selects `base` itself, not a class that merely shares its
   *  prefix (.command-tile-pin is not .command-tile). */
  const startsWithBase = (part: string, base: string) => {
    // At the start or after a container (.sketch-modify-flyout .item).
    let at = part.indexOf(base);
    while (at !== -1) {
      const before = at === 0 ? ' ' : part[at - 1]!;
      const after = part.slice(at + base.length);
      if (/[\s>]/.test(before) && !/^[\w-]/.test(after)) return true;
      at = part.indexOf(base, at + 1);
    }
    return false;
  };

  it('paints every on button last, in on-state.css', () => {
    // Host rules of equal weight that came later (the modify flyout's own
    // item rule) repainted an armed item; on-state.css loads after every
    // layout's rules.
    const app = readFileSync(join(src, 'styles/app.css'), 'utf8');
    expect(app.indexOf("'./components/on-state.css'")).toBeGreaterThan(
      app.indexOf("'./components/compact-surfaces.css'")
    );
    const css = readFileSync(join(components, 'on-state.css'), 'utf8');
    const paint = rules(css)[0]!;
    for (const [, on] of RAIL_ON) {
      expect(parts(paint.selector), on).toContain(on);
    }
    expect(parts(paint.selector)).toContain(
      '.sketch-modify-flyout .sketch-modify-item.active'
    );
    expect(paint.body).toMatch(/background:\s*var\(--color-accent\)/);
    expect(paint.body).toMatch(/color:\s*var\(--color-on-accent\)/);
    // What an on button holds takes its colour, but for the two parts that
    // keep their own ground.
    const held = rules(css).find(({ selector }) =>
      selector.includes(':not(.rail-count, .sketch-relation-name')
    );
    expect(held?.body).toMatch(/color:\s*inherit/);
    // Every on host's contents, and the key caps of those that show one.
    for (const [, on] of RAIL_ON) {
      expect(held?.selector, on).toContain(on);
    }
    const caps = rules(css).find(({ selector }) => /\)\s*kbd$/.test(selector));
    for (const on of [
      '.command-tile.active',
      '.sketch-modify-item.active',
      '.sketch-type-tile.active'
    ]) {
      expect(caps?.selector, on).toContain(on);
    }
    expect(caps?.body).toMatch(/background:\s*transparent/);
  });

  it('lets no hover, open or focus rule repaint an on button', () => {
    // In any stylesheet and at any weight: a more specific hover rule
    // replaced an armed point relation's accent while the pointer was on
    // it, and one after the on rule did the same in Draw.
    const painting = sheets.flatMap(({ name, css }) =>
      rules(css).flatMap(({ selector, body }) =>
        /(^|;)\s*(color|background)\s*:/.test(body)
          ? parts(selector)
              .filter(
                (part) =>
                  /:hover|\.open\b|:focus-visible/.test(part) &&
                  bases.some((base) => startsWithBase(part, base)) &&
                  !/\.active|aria-pressed/.test(part)
              )
              .map((part) => `${name}: ${part}`)
          : []
      )
    );
    expect(painting).toEqual([]);
  });

  it('switches an on button at once, in every stylesheet', () => {
    // Colours that swap which is the lighter must not ease through equal
    // luminance. primitives.css opts these out; no later list may ease them
    // again, whether or not React leaves a class attribute on the button.
    const prim = readFileSync(join(components, 'primitives.css'), 'utf8');
    expect(prim).toMatch(
      /\.command-tile\s*\)\s*\{[^}]*transition-property:\s*box-shadow, opacity/
    );
    const easing = sheets
      .filter(({ name }) => name !== 'primitives.css')
      .flatMap(({ name, css: sheet }) =>
        rules(sheet)
          .filter(
            ({ selector, body }) =>
              /transition(-property)?\s*:/.test(body) &&
              parts(selector).some((part) =>
                bases.some(
                  (base) =>
                    part === base ||
                    part.startsWith(`${base}:`) ||
                    part.startsWith(`${base}.`) ||
                    part.startsWith(`${base}[`)
                )
              )
          )
          .map(({ selector }) => `${name}: ${selector}`)
      );
    expect(easing).toEqual([]);
  });

  it("keeps a sketch relation's outside name on its own surface", () => {
    const body =
      rules(readFileSync(join(components, 'quiet-stage.css'), 'utf8')).find(
        ({ selector }) =>
          selector === '.sketch-relation.active .sketch-relation-name'
      )?.body ?? '';
    expect(body).toMatch(/color:\s*var\(--color-accent\)/);
  });

  it('inverts the view rail count badge on an on button', () => {
    // Its own surface carried the on-accent digits at 1:1.
    const body =
      rules(readFileSync(join(components, 'quiet-stage.css'), 'utf8')).find(
        ({ selector }) => selector === '.view-rail > button.active .rail-count'
      )?.body ?? '';
    expect(body).toMatch(/color:\s*var\(--color-accent\)/);
    expect(body).toMatch(/background:\s*var\(--color-on-accent\)/);
  });

  it("lights Draw's Select only when it is pressed", () => {
    // With Detail or Auxiliary armed, Select stayed pressed and lit too.
    const source = readFileSync(
      join(src, 'components/DrawingWorkspace.tsx'),
      'utf8'
    );
    expect(source).toMatch(
      /const selectPressed =\s*!tool && !section\.active && !detail\.active && !auxiliary\.active;/
    );
    expect(source).toMatch(
      /className=\{`drawing-rail-button\$\{selectPressed \? ' active' : ''\}`\}\s*aria-label="Select"\s*aria-pressed=\{selectPressed\}/
    );
  });

  it('lets no stylesheet tint an on rail button again', () => {
    const tinted = sheets.flatMap(({ name, css }) =>
      rules(css)
        .filter(
          ({ selector, body }) =>
            RAIL_ON.some(([, on]) => selector.includes(on)) &&
            /var\(--color-(selected-fill|accent-dim|selected-text)\)/.test(body)
        )
        .map(({ selector }) => `${name}: ${selector}`)
    );
    expect(tinted).toEqual([]);
  });
});

describe('one icon stroke', () => {
  it('hands every lucide icon the shared stroke', () => {
    const main = readFileSync(join(src, 'main.tsx'), 'utf8');
    expect(main).toMatch(/<LucideProvider strokeWidth=\{ICON_STROKE_WIDTH\}>/);
    expect(ICON_STROKE_WIDTH).toBe(1.75);
  });

  it('draws no hand-made glyph at the stock 2px stroke', () => {
    // The glyphs drawn to sit among the lucide icons would read heavier.
    const heavy = walk(src)
      .filter((path) => !path.endsWith('iconStroke.ts'))
      .flatMap((path) => {
        const source = readFileSync(path, 'utf8');
        return /strokeWidth=\{2\}|strokeWidth="2"/.test(source)
          ? [path.slice(src.length + 1)]
          : [];
      });
    expect(heavy).toEqual([]);
  });
});
