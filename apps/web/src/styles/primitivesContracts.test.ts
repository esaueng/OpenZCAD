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

/** Rail buttons whose panel is open (owner decision 10). */
const PANEL_OPEN = [
  '.rail-button.panel-open',
  '.view-rail > button.panel-open',
  '.tweak-rail button.panel-open'
];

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
  },
  {
    file: 'components/SectionToolbox.tsx',
    track: 'rail-section-planes',
    item: '.rail-section-plane'
  },
  {
    file: 'components/ExportDialog.tsx',
    track: 'export-dialog-presets',
    item: '.export-dialog-presets'
  },
  {
    file: 'components/ImageExportDialog.tsx',
    track: 'export-dialog-presets',
    item: '.export-dialog-presets'
  },
  // The File menu's and the phone project sheet's Units: an outline stood
  // for the chosen unit (N6).
  {
    file: 'components/TopBar.tsx',
    track: 'topbar-units',
    item: '.topbar-units'
  },
  // The phone's pick filter: a grey pill stood for the chosen kind (N6).
  {
    file: 'components/compact/CompactSelectionPage.tsx',
    track: 'compact-filter',
    item: '.compact-filter'
  }
] as const;

/**
 * The phone's on controls (N6, the pass U13 left for them): a tray button,
 * tool tile, selection verb, choice, relation chip or menu row that is on,
 * and the current mode in the mode menu. Each was the accent-dim tint.
 */
const COMPACT_ON = [
  '.compact-tray-button.active',
  ".compact-tray-button[aria-pressed='true']",
  ".compact-tray-button[aria-checked='true']",
  '.compact-tool-tile.active',
  ".compact-verb[aria-pressed='true']",
  '.compact-mode-item.active',
  ".compact-choice[aria-pressed='true']",
  ".compact-choice[aria-checked='true']",
  ".compact-relation-chip[aria-pressed='true']",
  ".compact-menu-row[aria-pressed='true']"
] as const;

/** Each host of an on/off switch, and the class it was painted under. */
const SWITCHES = [
  ['components/settingsControls.tsx', '.settings-toggle'],
  ['components/SectionToolbox.tsx', '.rail-section-switch'],
  ['components/ParameterRows.tsx', '.param-toggle'],
  ['components/compact/CompactTweakTray.tsx', '.compact-tweak-switch'],
  ['components/ShareLinkCard.tsx', '.share-link-switch']
] as const;

describe('shared switch, fields and menus', () => {
  const css = readFileSync(join(components, 'primitives.css'), 'utf8');

  it.each(SWITCHES)('%s renders the shared switch', (file, host) => {
    // Five switches had five tracks: one an outline with its knob drawn by a
    // border, one the accent-dim tint, one with the words On and Off.
    expect(readFileSync(resolve(src, file), 'utf8')).toMatch(/\boz-switch\b/);
    const painted = sheets.flatMap(({ name, css: sheet }) =>
      name === 'primitives.css'
        ? []
        : rules(sheet)
            .filter(
              ({ selector, body }) =>
                new RegExp(`\\${host}(?![\\w-])`).test(selector) &&
                /(^|;)\s*(background|border-radius)/.test(body)
            )
            .map(({ selector }) => `${name}: ${selector}`)
    );
    expect(painted).toEqual([]);
  });

  it('rings and dims the switch from its own rule', () => {
    const body = (selector: string) =>
      rules(css).find((rule) => rule.selector === selector)?.body ?? '';
    expect(
      body('.oz-switch:focus-visible, input:focus-visible + .oz-switch')
    ).toMatch(/outline:\s*2px solid var\(--color-accent\)/);
    expect(body('.oz-switch:disabled, input:disabled + .oz-switch')).toMatch(
      /opacity:\s*var\(--opacity-disabled\)/
    );
  });

  it('takes the field edge whole, which is a border and not a colour', () => {
    // `1px solid var(--field-border)` is invalid: the field lost its edge.
    const broken = sheets.flatMap(({ name, css }) =>
      [
        ...css.matchAll(
          /(?:solid|dashed|border(?:-\w+)?-color:)\s*var\(--field-border\)/g
        )
      ].map(([found]) => `${name}: ${found}`)
    );
    expect(broken).toEqual([]);
    // The two boxes that spelled their own look: a value in a tool's
    // options, and the section's cut position.
    for (const host of [
      '.in-place-params-grid.is-compact > .in-place-param-value:not(.is-vector)',
      '.rail-section-value'
    ]) {
      const body = sheets
        .flatMap(({ css }) => rules(css))
        .find(({ selector }) => selector === host)?.body;
      expect(body).toMatch(/background:\s*var\(--field-bg\)/);
      expect(body).toMatch(/border:\s*var\(--field-border\)/);
    }
  });

  it('never lets a host paint over a menu’s chevron', () => {
    // The chevron is a background image: a host's `background` shorthand
    // drops it (the phone's section plane read as a plain button). A host
    // tints with `background-color`.
    const menus = new Set(
      walk(components.replace(/styles.components$/, 'components')).flatMap(
        (path) =>
          [
            ...readFileSync(path, 'utf8').matchAll(
              /<select\b[^>]*?className="([\w-]+)"/g
            )
          ].map((match) => match[1]!)
      )
    );
    expect(menus).toContain('inspect-section-plane');
    const covered = sheets.flatMap(({ name, css: sheet }) =>
      name === 'primitives.css'
        ? []
        : rules(sheet)
            .filter(
              ({ selector, body }) =>
                selector
                  .split(',')
                  .some(
                    (part) =>
                      /(^|[\s>])select(?![\w-])[^\s>]*$/.test(part.trim()) ||
                      [...menus].some((menu) =>
                        new RegExp(`\\.${menu}(?![\\w-])[^\\s>]*$`).test(
                          part.trim()
                        )
                      )
                  ) && /(^|;)\s*background\s*:/.test(body)
            )
            .map(({ selector }) => `${name}: ${selector}`)
    );
    expect(covered).toEqual([]);
  });

  it('draws the chevron of every menu once', () => {
    const drawn = sheets.flatMap(({ name, css: sheet }) =>
      rules(sheet)
        .filter(({ body }) => /--select-chevron|appearance:\s*auto/.test(body))
        .map(({ selector }) => `${name}: ${selector}`)
    );
    expect(drawn.every((entry) => entry.startsWith('primitives.css'))).toBe(
      true
    );
    expect(drawn.length).toBeGreaterThan(0);
  });
});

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
      new RegExp(`\\b${host.track}(?![\\w-])`).test(line)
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
      // pressed.css names the selected states only to leave them alone.
      .filter(({ name }) => !['primitives.css', 'pressed.css'].includes(name))
      .flatMap(({ name, css }) =>
        rules(css)
          .filter(
            ({ selector, body }) =>
              SEGMENTED.some((host) => selector.includes(host.item)) &&
              selected.test(selector) &&
              // An axis swatch keeps its own colour on a chosen plane, so
              // it is ringed off the accent.
              !selector.endsWith(' .rail-section-swatch') &&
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
    ['quiet-stage.css', 'button.command-rail.active'],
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
    ['quiet-stage.css', '.command-tile.active'],
    ...COMPACT_ON.map((on) => ['compact-shell.css', on] as const)
  ] as const;

  it.each(RAIL_ON)('%s %s is the solid accent', (file, selector) => {
    const body =
      rules(readFileSync(join(components, file), 'utf8')).find((entry) =>
        parts(entry.selector).includes(selector)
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

  const ON_TOKEN = /(\.active|\[aria-(pressed|checked)='true'\])$/;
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
    // What an on button holds takes its colour, but for the name that hangs
    // outside its button.
    const held = rules(css).find(({ selector }) =>
      selector.includes(':not(.sketch-relation-name')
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
                  !/\.active|aria-pressed|aria-checked/.test(part)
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

  it('keeps a button whose panel is open quieter than a tool that is on', () => {
    // Owner decision 10: five solid buttons in a row, which only said which
    // panels were open, outweighed everything else on the stage.
    const css = readFileSync(join(components, 'on-state.css'), 'utf8');
    const open = rules(css).find(
      ({ selector }) => parts(selector).join() === PANEL_OPEN.join()
    );
    expect(open?.body).toMatch(/(^|;)\s*color:\s*var\(--color-accent\)/);
    expect(open?.body).toMatch(/background:\s*var\(--color-surface-hover\)/);
    // Pointing at one must not take its accent icon: every rule that
    // recolours a hovered rail button leaves it out.
    const hosts = PANEL_OPEN.map((on) => on.replace('.panel-open', ''));
    const repainting = sheets.flatMap(({ name, css: sheet }) =>
      rules(sheet).flatMap(({ selector, body }) =>
        /(^|;)\s*color\s*:/.test(body)
          ? parts(selector)
              .filter(
                (part) =>
                  /:hover/.test(part) &&
                  hosts.some((host) => startsWithBase(part, host)) &&
                  !part.includes('.panel-open')
              )
              .map((part) => `${name}: ${part}`)
          : []
      )
    );
    expect(repainting).toEqual([]);
    // And it is never both: the solid accent is for a tool that is on.
    for (const file of [
      'App.tsx',
      'components/ViewModeRail.tsx',
      'components/TweakPanel.tsx'
    ]) {
      const source = readFileSync(join(src, file), 'utf8');
      expect(source, file).toMatch(/panel-open/);
      expect(source, file).not.toMatch(
        /(open|showing|showParameters) \? '? ?active'/
      );
    }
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

describe('toast close on touch', () => {
  // At 24 px it failed the workspace touch-target sweep
  // (test/e2e/touch-targets.spec.ts); drawn at 44 px it grew the card,
  // which then stood over a phone's parameter sheet
  // (deep-design-polish.spec.ts). It reaches 44 px without growing it.
  const css = readFileSync(join(components, 'primitives.css'), 'utf8');
  const coarse = rules(
    [...strip(css).matchAll(/@media \(pointer: coarse\)\s*\{([\s\S]*?)\n\}/g)]
      .map((m) => m[1]!)
      .join('\n')
  );
  const body = (selector: string) =>
    coarse.find((entry) => entry.selector === selector)?.body ?? '';

  it('reaches 44 px under a coarse pointer with an invisible ::after', () => {
    expect(body('.oz-toast-close')).toMatch(/position:\s*relative/);
    const reach = body('.oz-toast-close::after');
    expect(reach).toMatch(/content:\s*''/);
    expect(reach).toMatch(/position:\s*absolute/);
    expect(reach).toMatch(
      /inset:\s*min\(0px,\s*calc\(\(100% - 44px\) \/ 2\)\)/
    );
  });

  it('keeps the card its height: no drawn size on touch', () => {
    expect(body('.oz-toast-close')).not.toMatch(/(^|;)\s*(width|height):/);
  });

  it('stands clear of the action before it by the reach it adds', () => {
    // 10 px of reach each side; 10 px of margin plus the card's 6 px gap.
    expect(body('.oz-toast-close')).toMatch(/margin-left:\s*10px/);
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

describe('selected list rows', () => {
  // Owner decision 6: a chosen row in a list is the solid accent, the whole
  // row, with the on-accent text (not a tint, not a leading bar). The tints
  // stood 1.1–1.3:1 from the panel.
  const onState = readFileSync(join(components, 'on-state.css'), 'utf8');
  const onRules = rules(onState);

  /** Each row's host stylesheet and its selected rule, as painted. */
  const ROWS = [
    ['sidebar.css', '.feature-row.selected'],
    ['sidebar.css', '.object-row.selected'],
    ['sidebar.css', '.body-row.selected'],
    ['sidebar.css', '.history-timeline .feature-row.selected'],
    ['sidebar.css', '.history-timeline .feature-row.in-batch'],
    ['assembly.css', '.assembly-row.is-selected > .assembly-row-line'],
    ['inspector.css', '.pick-row.selected'],
    ['view-mode.css', '.measurement-row.active'],
    ['view-mode.css', '.view-mode-rail-row.selected'],
    ['drawing.css', '.drawing-sheet-item.active'],
    [
      'drawing.css',
      ".context-menu-item.drawing-sheet-list-item[aria-checked='true']"
    ],
    ['motion-study.css', '.assembly-study-row-selected'],
    ['motion-study.css', '.motion-track-label-selected'],
    ['compact-shell.css', '.compact-row.is-selected .compact-row-face'],
    [
      'start-screen.css',
      '.start-tile-grid.is-list .start-tile-project.is-selected'
    ]
  ] as const;
  const SELECTED = ROWS.map(([, selector]) => selector);

  /** Each row's host class and the classes that mark it chosen. */
  const HOSTS = [
    ['feature-row', /\.selected\b.*\.in-batch\b|\.in-batch\b.*\.selected\b/],
    ['object-row', /\.selected\b/],
    ['body-row', /\.selected\b/],
    ['assembly-row', /\.is-selected\b/],
    ['assembly-row-line', /\.is-selected\b/],
    ['pick-row', /\.selected\b/],
    ['measurement-row', /\.active\b/],
    ['view-mode-rail-row', /\.selected\b/],
    ['drawing-sheet-item', /\.active\b/],
    ['drawing-sheet-list-item', /\[aria-checked='true'\]/],
    ['compact-row', /\.is-selected\b/],
    ['compact-row-face', /\.is-selected\b/],
    ['assembly-study-row', /\.assembly-study-row-selected\b/],
    ['motion-track-label', /\.motion-track-label-selected\b/],
    ['start-tile-project', /\.is-selected\b/]
  ] as const;

  /** Parts of a selected row that keep their own ground and colours. */
  const OWN_GROUND = [
    'input',
    'select',
    'textarea',
    '.feature-flag.error',
    '.assembly-row-flag',
    '.assembly-interference-value.is-interference',
    '.compact-row-alert',
    '.compact-row-refused',
    '.measurement-quality',
    '.measurement-status',
    '.measurement-row-actions',
    '.measurement-row-editor',
    '.pmi-editor',
    '.start-tile-thumb',
    '.start-tile-badge',
    '.start-tile-copies',
    '.start-tile-action',
    '.start-tile-menu',
    '.start-tile-merge-hint',
    '.start-tile-select',
    '.start-tile-mark.is-plaintext',
    '.start-folder-rename-field',
    '.row-rollback.is-active',
    '.row-visibility.is-active'
  ];
  const ownClass = (part: string) =>
    OWN_GROUND.filter((own) => own.startsWith('.')).some((own) =>
      new RegExp(
        `${own.replace(/\./g, '\\.').replace(/\\\.([\w-]+)/g, '\\.$1(?![\\w-])')}`
      ).test(part)
    );

  /** What a row holds and paints itself: its labels, icons and controls. */
  const CONTENTS = [
    'feature-row-main',
    'body-row-main',
    'feature-row-grip',
    'feature-icon',
    'feature-name',
    'feature-flag',
    'row-suppression',
    'row-rollback',
    'row-more',
    'row-visibility',
    'history-row-value',
    'history-row-status',
    'history-dot',
    'object-folder-toggle',
    'object-color-swatch',
    'assembly-row-main',
    'assembly-row-name',
    'assembly-row-icon',
    'assembly-row-action',
    'assembly-row-pin',
    'assembly-row-item',
    'assembly-row-value',
    'pick-order',
    'measurement-row-main',
    'measurement-row-label',
    'measurement-row-value',
    'measurement-row-note',
    'measurement-row-user-note',
    'view-mode-rail-name',
    'view-mode-rail-label',
    'view-mode-rail-action',
    'compact-row-main',
    'compact-row-icon',
    'compact-row-name',
    'compact-row-value',
    'compact-row-more',
    'compact-icon-button',
    'start-tile-open',
    'start-tile-name',
    'start-tile-meta',
    'start-tile-when',
    'start-tile-mark',
    'start-tile-rev',
    'start-tile-size',
    'start-tile-purge',
    'start-tile-update',
    'assembly-study-select',
    'assembly-study-name',
    'assembly-study-duration',
    'assembly-study-action',
    'motion-track-name',
    'motion-track-value',
    'motion-track-remove'
  ];

  /** A selector list split at its top-level commas, not those in :is(). */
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

  /** `part` names `name` as a class, not a class that shares its prefix
   *  (.feature-row-main is not .feature-row). */
  const names = (part: string, name: string) =>
    new RegExp(`\\.${name}(?![\\w-])`).test(part);

  /** The last compound of a complex selector, past its combinators. */
  function subject(part: string): string {
    let depth = 0;
    let start = 0;
    for (let index = 0; index < part.length; index += 1) {
      const char = part[index]!;
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      else if (depth === 0 && /[\s>+~]/.test(char)) start = index + 1;
    }
    // Its own classes only, not those of a :has() or :not() argument.
    let compound = part.slice(start);
    while (/\([^()]*\)/.test(compound))
      compound = compound.replace(/\([^()]*\)/g, '');
    return compound;
  }

  /** [ids, classes, types] of one complex selector, as the cascade weighs
   *  it: :is/:not/:has take their heaviest argument, :where nothing. */
  function specificity(selector: string): [number, number, number] {
    const weight: [number, number, number] = [0, 0, 0];
    let index = 0;
    const add = (other: [number, number, number]) => {
      weight[0] += other[0];
      weight[1] += other[1];
      weight[2] += other[2];
    };
    const heaviest = (list: string) =>
      parts(list)
        .map(specificity)
        .reduce<[number, number, number]>(
          (max, next) => (compare(next, max) > 0 ? next : max),
          [0, 0, 0]
        );
    while (index < selector.length) {
      const char = selector[index]!;
      if (char === '#') {
        weight[0] += 1;
        index += 1;
        while (index < selector.length && /[\w-]/.test(selector[index]!))
          index += 1;
      } else if (char === '.') {
        weight[1] += 1;
        index += 1;
        while (index < selector.length && /[\w-]/.test(selector[index]!))
          index += 1;
      } else if (char === '[') {
        weight[1] += 1;
        index = selector.indexOf(']', index) + 1;
      } else if (char === ':') {
        const element = selector[index + 1] === ':';
        index += element ? 2 : 1;
        const start = index;
        while (index < selector.length && /[\w-]/.test(selector[index]!))
          index += 1;
        const name = selector.slice(start, index);
        if (selector[index] === '(') {
          let depth = 1;
          const open = index + 1;
          index += 1;
          while (depth > 0) {
            if (selector[index] === '(') depth += 1;
            else if (selector[index] === ')') depth -= 1;
            index += 1;
          }
          const inner = selector.slice(open, index - 1);
          if (name === 'where') continue;
          if (['is', 'not', 'has', 'matches'].includes(name)) {
            add(heaviest(inner));
            continue;
          }
        }
        if (element || name === 'before' || name === 'after') weight[2] += 1;
        else weight[1] += 1;
      } else if (/[a-zA-Z]/.test(char)) {
        weight[2] += 1;
        while (index < selector.length && /[\w-]/.test(selector[index]!))
          index += 1;
      } else {
        index += 1;
      }
    }
    return weight;
  }
  function compare(a: [number, number, number], b: [number, number, number]) {
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  }

  /** The on-state.css rule whose selector starts with `prefix`. */
  const onRule = (test: (selector: string) => boolean) =>
    onRules.find(({ selector }) => test(selector));

  it('weighs a selector as the cascade does', () => {
    expect(specificity(':is(.a .b.c, .d) :not(input, .e.f *)')).toEqual([
      0, 5, 0
    ]);
    expect(specificity(':where(.a) .b:hover::before')).toEqual([0, 2, 1]);
    expect(specificity("button.x[aria-pressed='true']:has(> .y .z)")).toEqual([
      0, 4, 1
    ]);
    expect(specificity(inherit!.selector)).toEqual([0, 6, 0]);
  });

  it.each(ROWS)('%s %s is the solid accent', (file, selector) => {
    const body =
      rules(readFileSync(join(components, file), 'utf8')).find((entry) =>
        parts(entry.selector).includes(selector)
      )?.body ?? '';
    expect(body).toMatch(/background:\s*var\(--color-accent\)/);
    expect(body).toMatch(/color:\s*var\(--color-on-accent\)/);
  });

  it('paints every selected row last, in on-state.css', () => {
    // Loaded after every layout's rules, so no host rule of equal weight
    // (the timeline's first failure, a stale measurement) repaints it.
    const paint = onRule((selector) =>
      parts(selector).includes('.feature-row.selected')
    );
    expect(paint).toBeDefined();
    for (const selected of SELECTED) {
      expect(parts(paint!.selector), selected).toContain(selected);
    }
    expect(paint!.body).toMatch(/background:\s*var\(--color-accent\)/);
    expect(paint!.body).toMatch(/color:\s*var\(--color-on-accent\)/);
  });

  const inherit = onRule(
    (selector) =>
      selector.startsWith(':is(') && /\)\s*:not\(\s*input,/.test(selector)
  );

  it('hands what a selected row holds the on-accent, but its own-ground parts', () => {
    expect(inherit?.body).toMatch(/color:\s*inherit/);
    const [hosts, excluded] = inherit!.selector
      .match(/^:is\((.*)\)\s*:not\((.*)\)$/)!
      .slice(1)
      .map(parts) as [string[], string[]];
    for (const selected of SELECTED)
      expect(hosts, selected).toContain(selected);
    for (const own of OWN_GROUND) {
      expect(excluded, own).toContain(own);
      // Its contents too, but for the fields (which hold nothing).
      if (
        own.startsWith('.') &&
        !/^\.(measurement-quality|measurement-status|assembly-interference-value)/.test(
          own
        )
      )
        expect(excluded, `${own} *`).toContain(`${own} *`);
    }
  });

  it('lets no host rule outweigh the inherited on-accent', () => {
    // The inherit rule weighs its heaviest host; a later host rule of equal
    // weight would lose to on-state.css's place in the cascade anyway.
    const limit = specificity(inherit!.selector);
    const heavier = sheets
      .filter(({ name }) => name !== 'on-state.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /(^|;)\s*color\s*:/.test(body)
            ? parts(selector)
                .filter(
                  (part) =>
                    CONTENTS.some((content) => names(part, content)) &&
                    !ownClass(part) &&
                    compare(specificity(part), limit) > 0
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
    expect(heavier).toEqual([]);
  });

  it('lets no hover, open or focus rule repaint a selected row', () => {
    // In any stylesheet and at any weight: each host's own hover rule names
    // the row it leaves alone.
    const painting = sheets
      .filter(({ name }) => name !== 'on-state.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /(^|;)\s*(color|background(-color)?)\s*:/.test(body)
            ? parts(selector)
                .filter((part) => {
                  if (
                    !/:hover|:focus-visible|:focus-within|\.open\b|aria-expanded/.test(
                      part
                    )
                  )
                    return false;
                  // The subject: the last compound, past any combinator.
                  if (ownClass(subject(part))) return false;
                  return HOSTS.some(
                    ([host, chosen]) => names(part, host) && !chosen.test(part)
                  );
                })
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
    expect(painting).toEqual([]);
    // What a row holds answers the pointer with an on-accent wash on a
    // selected row, heavier than any host's own hover.
    const wash = onRule((selector) =>
      /:is\(:hover, \[aria-expanded='true'\]\)$/.test(selector)
    );
    expect(wash?.body).toMatch(
      /background:\s*color-mix\(in srgb, var\(--color-on-accent\) 16%, transparent\)/
    );
    const washHosts = parts(
      wash!.selector.match(/^:is\((.*?)\)\s*:is\(button/)![1]!
    );
    for (const selected of SELECTED.filter(
      (selected) => !/pick-row|drawing-sheet-(list-)?item/.test(selected)
    ))
      expect(washHosts, selected).toContain(selected);
    const limit = specificity(wash!.selector);
    const heavier = sheets
      .filter(({ name }) => name !== 'on-state.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /(^|;)\s*background(-color)?\s*:/.test(body)
            ? parts(selector)
                .filter(
                  (part) =>
                    /:hover|aria-expanded/.test(part) &&
                    CONTENTS.some((content) => names(subject(part), content)) &&
                    !ownClass(subject(part)) &&
                    compare(specificity(part), limit) >= 0
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
    expect(heavier).toEqual([]);
  });

  it('lets no stylesheet tint a selected row again', () => {
    const tinted = sheets.flatMap(({ name, css }) =>
      rules(css).flatMap(({ selector, body }) =>
        /var\(--color-(selected-fill|accent-dim|selected-text)\)|inset 2px 0 0/.test(
          body
        )
          ? parts(selector)
              .filter((part) =>
                HOSTS.some(
                  ([host, chosen]) => names(part, host) && chosen.test(part)
                )
              )
              .filter((part) => !/:not\(\.(is-)?(selected|active)/.test(part))
              .map((part) => `${name}: ${part}`)
          : []
      )
    );
    expect(tinted).toEqual([]);
    // The timeline's gliding tint is retired: the row paints itself.
    const sidebar = rules(
      readFileSync(join(components, 'sidebar.css'), 'utf8')
    );
    expect(
      sidebar.find(({ selector }) => selector === '.history-highlight')?.body
    ).toMatch(/display:\s*none/);
    expect(
      sidebar.some(
        ({ selector, body }) =>
          selector === '.history-timeline .feature-row.selected' &&
          /transparent/.test(body)
      )
    ).toBe(false);
  });

  it('switches a row and what it holds at once', () => {
    // motion.css eases every button's colours and lists row parts by name;
    // reduced motion forces 0.01ms on every element. The opt-out is by
    // property, heavier than any easing of a row or its contents.
    const optOut = onRule((selector) =>
      /transition-property:\s*opacity, transform/.test(
        onRules.find((entry) => entry.selector === selector)!.body
      )
    );
    expect(optOut).toBeDefined();
    const listed = parts(optOut!.selector);
    expect(listed.length).toBe(4);
    expect(listed[1]).toMatch(/\)\s*\*$/);
    expect(listed[2]).toMatch(/\)\s*\*::before$/);
    expect(listed[3]).toMatch(/\)\s*\*::after$/);
    for (const [host] of HOSTS.filter(
      ([host]) => !/^(assembly-row|compact-row-face)$/.test(host)
    ))
      expect(listed[0], host).toMatch(new RegExp(`\\.${host}(?![\\w-])`));
    expect(optOut!.body).not.toMatch(/color|background|\ball\b/);
    const limit = specificity(listed[1]!);
    const easing = sheets
      .filter(({ name }) => name !== 'on-state.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          [...body.matchAll(/transition(?:-property)?\s*:\s*([^;]+)/g)].some(
            (m) => /color|background|\ball\b/.test(m[1]!)
          )
            ? parts(selector)
                .filter(
                  (part) =>
                    [...HOSTS.map(([host]) => host), ...CONTENTS].some((name) =>
                      names(part, name)
                    ) && compare(specificity(part), limit) > 0
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
    expect(easing).toEqual([]);
    // The timeline row keeps its staggered dim, as its only transition.
    const row = rules(
      readFileSync(join(components, 'sidebar.css'), 'utf8')
    ).find(({ selector }) => selector === '.history-timeline .feature-row');
    expect(row?.body).toMatch(
      /transition:\s*opacity var\(--dur-base\) var\(--ease-out\) var\(--history-delay, 0ms\);/
    );
  });

  it('keeps a warning or error mark on its own surface chip', () => {
    const chip = onRule((selector) =>
      /:is\(\s*\.feature-flag\.error,\s*\.assembly-row-flag/.test(selector)
    );
    for (const mark of [
      '.feature-flag.error',
      '.assembly-row-flag',
      '.assembly-interference-value.is-interference',
      '.compact-row-alert',
      '.compact-row-refused',
      '.measurement-quality',
      '.measurement-status',
      '.start-tile-mark.is-plaintext'
    ])
      expect(chip?.selector, mark).toContain(mark);
    expect(chip?.body).toMatch(/background:\s*var\(--color-surface\)/);
    expect(chip?.body).toMatch(/opacity:\s*1/);
    // The red that is text-grade on that surface.
    const red = onRule((selector) =>
      /\.measurement-status\.unresolved/.test(selector)
    );
    expect(red?.body).toMatch(/color:\s*var\(--color-error-text\)/);
  });

  it('inverts an on toggle inside a selected row', () => {
    // Accent on the accent-dim tint, on the accent fill, was 1:1.
    const inverted = onRule((selector) =>
      selector.includes(".start-tile-select[aria-checked='true']")
    );
    for (const toggle of [
      '.row-rollback.is-active',
      '.row-visibility.is-active'
    ])
      expect(inverted?.selector, toggle).toContain(toggle);
    expect(inverted?.body).toMatch(/color:\s*var\(--color-accent\)/);
    expect(inverted?.body).toMatch(/background:\s*var\(--color-on-accent\)/);
  });

  it('rings keyboard focus in the on-accent, inside the row', () => {
    const ring = onRule((selector) =>
      parts(selector).includes('.drawing-sheet-item.active:focus-visible')
    );
    expect(ring?.body).toMatch(/outline-color:\s*var\(--color-on-accent\)/);
    expect(ring?.selector).toContain(
      '.compact-row.is-selected .compact-row-face'
    );
    const inside = onRule((selector) =>
      parts(selector).includes('.pick-row:focus-visible')
    );
    expect(inside?.body).toMatch(/outline-offset:\s*-2px/);
    const tile = onRule(
      (selector) =>
        selector ===
        '.start-tile-grid.is-list .start-tile-project.is-selected:has(.start-tile-open:focus-visible)'
    );
    expect(tile?.body).toMatch(
      /box-shadow:\s*inset 0 0 0 2px var\(--color-on-accent\)/
    );
  });

  it('dims an out-of-build row in an on-accent that still reads', () => {
    const dim = onRule((selector) =>
      /:is\(\.consumed, \.suppressed, \.paused, \.hidden-body, \.is-sketch\)/.test(
        selector
      )
    );
    expect(dim?.body).toMatch(
      /color:\s*color-mix\(in srgb, var\(--color-on-accent\) 80%, var\(--color-accent\)\)/
    );
    // As heavy as the inherit rule, after it.
    expect(
      compare(
        specificity(parts(dim!.selector)[0]!),
        specificity(inherit!.selector)
      )
    ).toBeGreaterThanOrEqual(0);
    expect(onRules.indexOf(dim!)).toBeGreaterThan(onRules.indexOf(inherit!));
  });

  it("keeps Draw's current sheet painted under the menu's hover and focus", () => {
    // The All sheets menu's items are .context-menu-item rows; that rule's
    // hover and focus fill must not outweigh the current sheet's paint.
    const sheet =
      ".context-menu-item.drawing-sheet-list-item[aria-checked='true']";
    const limit = specificity(sheet);
    const heavier = sheets
      .filter(({ name }) => name !== 'on-state.css')
      .flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /(^|;)\s*(color|background(-color)?)\s*:/.test(body)
            ? parts(selector)
                .filter(
                  (part) =>
                    /:hover|:focus-visible/.test(part) &&
                    names(subject(part), 'context-menu-item') &&
                    !/\.danger|\.is-destructive/.test(part) &&
                    compare(specificity(part), limit) > 0
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
    expect(heavier).toEqual([]);
    const edge = onRule((selector) => selector.startsWith(`${sheet}:is(`));
    expect(edge?.body).toMatch(/box-shadow:\s*none/);
  });

  it('draws a kept reading’s actions in the on-accent where they lose their card', () => {
    // The strip keeps the panel's ground on a chosen row, so the accent's
    // rules leave it out. Touch lays it flat on the row: panel-grey icons on
    // the accent read 1.1:1 in both themes.
    const ruleOf = (name: string, selector: RegExp) =>
      sheets
        .filter((entry) => entry.name === name)
        .flatMap(({ css }) => rules(css))
        .filter((entry) => selector.test(entry.selector));
    for (const name of ['compact-shell.css', 'touch-targets.css']) {
      const flat = ruleOf(name, /(?:^|\s)\.measurement-row-actions$/);
      expect(flat.some(({ body }) => /background:\s*none/.test(body))).toBe(
        true
      );
      expect(
        flat.find(({ selector }) =>
          selector.includes('.measurement-row.active')
        )?.body
      ).toMatch(/color:\s*var\(--color-on-accent\)/);
      expect(
        ruleOf(
          name,
          /\.measurement-row\.active \.measurement-row-actions button:focus-visible$/
        )[0]?.body
      ).toMatch(/outline-color:\s*currentcolor/);
    }
    expect(
      ruleOf('view-mode.css', /^\.measurement-row-actions button$/)[0]?.body
    ).toMatch(/color:\s*inherit/);
  });

  it('rings an inverted toggle in the accent, inside it', () => {
    // An on-accent ring on the on-accent ground read 1:1.
    const ring = onRule((selector) =>
      /:is\(\s*\.row-rollback\.is-active,\s*\.row-visibility\.is-active\s*\):focus-visible$/.test(
        selector
      )
    );
    expect(ring?.selector).toContain(
      '.assembly-row.is-selected > .assembly-row-line'
    );
    const inverted = onRule(
      (selector) =>
        selector.includes(".start-tile-select[aria-checked='true']") &&
        selector.includes('.row-visibility.is-active')
    );
    expect(inverted?.selector).toContain(
      '.assembly-row.is-selected > .assembly-row-line'
    );
    expect(inverted?.body).toMatch(/background:\s*var\(--color-on-accent\)/);
    expect(ring?.body).toMatch(/outline-color:\s*var\(--color-accent\)/);
    expect(ring?.body).toMatch(/outline-offset:\s*-2px/);
    const onAccent = onRule((selector) =>
      /\)\s*:focus-visible:not\(/.test(selector)
    )!;
    expect(onRules.indexOf(ring!)).toBeGreaterThan(onRules.indexOf(onAccent));
    expect(
      compare(
        specificity(ring!.selector),
        specificity(parts(onAccent.selector)[0]!)
      )
    ).toBeGreaterThan(0);
  });

  it('washes the controls in a chosen row, never its name', () => {
    // The name is the row: washed under the pointer, or while the row it
    // opens was open, it was a second, paler box ending part way across.
    const wash = onRule((selector) =>
      /:is\(:hover, \[aria-expanded='true'\]\)$/.test(selector)
    );
    expect(wash?.body).toMatch(
      /background:\s*color-mix\(in srgb, var\(--color-on-accent\) 16%/
    );
    const left = parts(/:not\((.*)\):is\(:hover/.exec(wash!.selector)![1]!);
    // Each is the button that holds its row's label, so the quieter
    // on-accent of a step out of the build (80%) never sits on the wash,
    // where it read 3.5:1 (light) and 4.1:1 (dark).
    for (const name of [
      '.feature-row-main',
      '.body-row-main',
      '.assembly-row-main',
      '.measurement-row-main',
      '.view-mode-rail-name',
      '.assembly-study-select',
      '.motion-track-name',
      '.compact-row-main'
    ])
      expect(left).toContain(name);
  });

  it('shows a chosen History step at full strength at once', () => {
    // A rolled-back step's staggered dim held it at 45% for up to its delay
    // after it was chosen, then faded it in.
    const optOut = onRules.findIndex(({ body }) =>
      /transition-property:\s*opacity, transform/.test(body)
    );
    const now = onRules.findIndex(
      ({ selector }) =>
        selector ===
        '.history-timeline .feature-row:is(.selected, .in-batch):not(.is-dragging)'
    );
    expect(now).toBeGreaterThan(optOut);
    expect(onRules[now]!.body).toMatch(/transition-property:\s*none/);
    expect(
      compare(
        specificity(onRules[now]!.selector),
        specificity(parts(onRules[optOut]!.selector)[0]!)
      )
    ).toBeGreaterThan(0);
    expect(
      onRule(
        (selector) =>
          selector ===
          '.history-timeline .feature-row.paused:is(.selected, .in-batch)'
      )?.body
    ).toMatch(/opacity:\s*1/);
    // Picked up for a reorder, a chosen row still fades (motion.css), only
    // without the stagger: no rule stops its opacity easing.
    const drag = onRules.find(
      ({ selector }) =>
        selector ===
        '.history-timeline .feature-row:is(.selected, .in-batch).is-dragging'
    );
    expect(drag?.body).toMatch(/transition-delay:\s*0s/);
    expect(
      onRules.filter(
        ({ selector, body }) =>
          /\.feature-row/.test(selector) &&
          /transition(-property)?\s*:\s*none/.test(body) &&
          !/:not\(\.is-dragging\)/.test(selector) &&
          !/::?(before|after)|\s\*/.test(selector)
      )
    ).toEqual([]);
  });

  it('marks a rolled-back step on the phone in shape, not colour alone', () => {
    // Its status is spoken only, so the lean has to carry it, as a
    // suppressed step's strike does.
    const css = rules(
      readFileSync(join(components, 'compact-shell.css'), 'utf8')
    );
    expect(
      css.find(
        ({ selector }) =>
          selector ===
          '.compact-row.is-paused :is(.compact-row-name, .compact-row-value)'
      )?.body
    ).toMatch(/font-style:\s*italic/);
    expect(
      css.find(
        ({ selector }) =>
          selector === '.compact-row.is-suppressed .compact-row-name'
      )?.body
    ).toMatch(/text-decoration:\s*line-through/);
    // Nothing on a chosen row takes either away.
    expect(
      onRules.filter(({ body }) =>
        /font-style:\s*normal|text-decoration:\s*none/.test(body)
      )
    ).toEqual([]);
  });

  it('marks an armed drop on a picked Library row', () => {
    // The picked row's box-shadow: none removed the drop target's ring.
    const drop = onRule(
      (selector) =>
        selector ===
        '.start-tile-grid.is-list .start-tile-project.is-selected.is-drop-target'
    );
    expect(drop?.body).toMatch(
      /outline:\s*2px dashed var\(--color-on-accent\)/
    );
  });

  it('lets a chosen row arrive without the accent wash', () => {
    const arrival = onRule((selector) => /\)\.is-arrival$/.test(selector));
    expect(arrival?.body).toMatch(/animation:\s*oz-rise/);
    expect(arrival?.body).not.toMatch(/row-arrival/);
  });
  describe('phone on controls (N6)', () => {
    it('lets no host rule outweigh the on paint where the control is on', () => {
      // `.compact-tray.is-mode .compact-tray-button` (0,3,0) kept a mode
      // tray's on button bare over the (0,2,0) on paint. A rule naming the
      // control must exclude its on state, or weigh no more than the paint
      // (touch.css, loaded after on-state.css, not even that). A pseudo
      // element is its own box, and a button that is always the accent
      // (the tray's ✓) cannot hide the on paint.
      const paint = parts(onRules[0]!.selector);
      for (const on of COMPACT_ON) expect(paint, on).toContain(on);
      const heavier = sheets
        .filter(({ name }) => name !== 'on-state.css')
        .flatMap(({ name, css }) =>
          rules(css).flatMap(({ selector, body }) =>
            /(^|;)\s*(color|background(-color)?)\s*:/.test(body) &&
            !/background:\s*var\(--color-accent\)/.test(body)
              ? parts(selector)
                  .filter(
                    (part) =>
                      !part.includes('::') &&
                      COMPACT_ON.some((on) => {
                        const base = on.replace(
                          /(\.active|\[aria-(pressed|checked)='true'\])$/,
                          ''
                        );
                        if (!names(subject(part), base.slice(1))) return false;
                        if (/\.active|aria-pressed|aria-checked/.test(part))
                          return false;
                        const order = compare(
                          specificity(part),
                          specificity(on)
                        );
                        return (
                          order > 0 || (order === 0 && name === 'touch.css')
                        );
                      })
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
      expect(heavier).toEqual([]);
    });

    it("keeps the tray's ✓ the accent under hover", () => {
      // `.compact-tray.is-mode .compact-tray-button:hover:not(.active, …)`
      // (0,5,0) outweighed the ✓'s own (0,4,0) accent: hovered, Finish
      // spline's on-accent check sat on the hover grey (1.2:1).
      const confirm = '.compact-tray.is-mode .compact-tray-button.is-confirm';
      const shell = rules(
        readFileSync(join(components, 'compact-shell.css'), 'utf8')
      );
      const at = shell.findIndex(({ selector }) => selector === confirm);
      expect(shell[at]?.body).toMatch(/background:\s*var\(--color-accent\)/);
      const heavier = sheets.flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }, index) =>
          /(^|;)\s*(color|background(-color)?)\s*:/.test(body)
            ? parts(selector)
                .filter((part) => {
                  if (part.includes('::') || /is-confirm/.test(part))
                    return false;
                  if (!names(subject(part), 'compact-tray-button'))
                    return false;
                  const order = compare(
                    specificity(part),
                    specificity(confirm)
                  );
                  return (
                    order > 0 ||
                    (order === 0 &&
                      (name !== 'compact-shell.css' || index > at))
                  );
                })
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
      expect(heavier).toEqual([]);
    });

    it("keeps an on tray button's subject dot on its fill", () => {
      // The accent dot (a cut, hidden parts) vanished into the accent.
      const dot = onRule((selector) =>
        selector.startsWith('.compact-tray-button.is-on:is(')
      );
      expect(dot?.selector).toMatch(/::after$/);
      expect(dot?.body).toMatch(/background:\s*var\(--color-on-accent\)/);
    });

    it('leaves the mode pill and an open page tinted: triggers, not choices', () => {
      const shell = rules(
        readFileSync(join(components, 'compact-shell.css'), 'utf8')
      );
      const pill = shell.find(
        ({ selector }) => selector === '.compact-mode-button'
      );
      expect(pill?.body).toMatch(/background:\s*var\(--color-accent-dim\)/);
      const open = shell.find(({ selector }) =>
        selector.startsWith(".compact-tray-button[aria-expanded='true']:not(")
      );
      expect(open?.body).toMatch(/var\(--color-accent-dim\)/);
    });
  });

  describe('other on toggles', () => {
    // Owner decisions 5 and 6: a toggle that is on, a chosen chip or
    // option, the current tab, section or shelf is the solid accent with
    // on-accent content. The tints stood about 1.2:1 from their ground.
    const TOGGLES = [
      ['assembly.css', '.assembly-kind-option.is-active', '.is-active'],
      ['assistant.css', '.assistant-head-action.active', '.active'],
      [
        'direct-manipulation.css',
        ".sketch-constraint-targets button[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      [
        'direct-manipulation.css',
        '.text-style-toggles .toggle.active',
        '.active'
      ],
      [
        'direct-manipulation.css',
        ".secondary.sketch-entity-construction[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      ['edit-control.css', '.keypad-units button.active', '.active'],
      [
        'inspector.css',
        ".plane-chip[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      // A class, not `:has(input:checked)` (W01 has-invalidation scope);
      // `label` keeps the weight the `:has()` gave it.
      [
        'modals.css',
        'label.sharing-link-mode-option.is-checked',
        '.is-checked'
      ],
      [
        'motion-study.css',
        ".motion-toggle[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      ['settings.css', '.settings-nav nav button.active', '.active'],
      [
        'settings.css',
        ".activity-log-chip[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      [
        'sidebar.css',
        ".history-find-toggle[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      [
        'sidebar.css',
        ".history-find-related[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      [
        'sidebar.css',
        ".history-find-problems[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      [
        'sketch-mode.css',
        ".sketch-workflow-snaps button[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      ['view-mode.css', '.measurement-radial-toggle button.active', '.active'],
      ['view-mode.css', '.measurement-readings button.active', '.active'],
      ['sidebar.css', '.row-rollback.is-active', '.is-active'],
      ['viewport-overlays.css', '.row-visibility.is-active', '.is-active'],
      ['drawing.css', '.drawing-sheet-tab.active', '.active'],
      ['about.css', '.about-tabs button.is-active', '.is-active'],
      [
        'quiet-stage.css',
        ".tweak-sheet-tabs > button[aria-pressed='true']",
        "[aria-pressed='true']"
      ],
      ['start-screen.css', '.start-shelf-tabs button.is-active', '.is-active'],
      ['start-screen.css', '.start-folder-link.is-active', '.is-active'],
      [
        'viewer.css',
        ".analysis-segment[aria-checked='true']",
        "[aria-checked='true']"
      ]
    ] as const;
    const ON = TOGGLES.map(([, on]) => on);
    /** The control itself, without its on state (or .secondary, a shared
     *  button style the construction toggle also wears). */
    const BASES = TOGGLES.map(([, on, token]) =>
      on
        .slice(0, on.length - token.length)
        .replace(/^\.secondary|^\.assembly-row-action(?=\.)|^label(?=\.)/, '')
    );
    /** `part` names `base` itself, not a class sharing its prefix. */
    const namesBase = (part: string, base: string) => {
      let at = part.indexOf(base);
      while (at !== -1) {
        const after = part.slice(at + base.length);
        if (!/^[\w-]/.test(after)) return true;
        at = part.indexOf(base, at + 1);
      }
      return false;
    };

    it.each(TOGGLES)('%s %s is the solid accent', (file, on) => {
      const body =
        rules(readFileSync(join(components, file), 'utf8')).find(
          (entry) =>
            parts(entry.selector).includes(on) &&
            /(^|;)\s*background\s*:/.test(entry.body)
        )?.body ?? '';
      expect(body).toMatch(/background:\s*var\(--color-accent\)/);
      expect(body).toMatch(/color:\s*var\(--color-on-accent\)/);
    });

    const paint = onRules.find(({ selector }) =>
      parts(selector).includes('.assembly-kind-option.is-active')
    );

    it('paints every on toggle last, in on-state.css', () => {
      expect(paint).toBeDefined();
      expect(parts(paint!.selector).sort()).toEqual([...ON].sort());
      expect(paint!.body).toMatch(/background:\s*var\(--color-accent\)/);
      expect(paint!.body).toMatch(/color:\s*var\(--color-on-accent\)/);
      // The construction toggle is also .secondary, whose hover weighs two
      // classes and a pseudo-class.
      expect(
        compare(
          specificity(
            ".secondary.sketch-entity-construction[aria-pressed='true']"
          ),
          specificity('.secondary:hover:not(:disabled)')
        )
      ).toBeGreaterThanOrEqual(0);
    });

    it('hands what an on toggle holds the on-accent, but its own-ground parts', () => {
      const held = onRules.find(
        ({ selector }) =>
          selector.includes('.assembly-kind-option.is-active') &&
          /\)\s*:not\(input, select, textarea, \.assembly-kind-suggested\)$/.test(
            selector
          )
      );
      expect(held?.body).toMatch(/color:\s*inherit/);
      const hosts = parts(/^:is\((.*)\)\s*:not\(/.exec(held!.selector)![1]!);
      expect(hosts.sort()).toEqual([...ON].sort());
      // The recommended-kind badge inverts; a level's dot keeps a ring.
      expect(
        onRules.find(
          ({ selector }) =>
            selector ===
            '.assembly-kind-option.is-active .assembly-kind-suggested'
        )?.body
      ).toMatch(
        /color:\s*var\(--color-accent\);\s*background:\s*var\(--color-on-accent\)/
      );
      expect(
        onRules.find(
          ({ selector }) =>
            selector === ".activity-log-chip[aria-pressed='true'] > i"
        )?.body
      ).toMatch(/box-shadow:\s*0 0 0 2px var\(--color-surface\)/);
    });

    it('lets no hover, open, press or focus rule repaint an on toggle', () => {
      const painting = sheets
        .filter(({ name }) => name !== 'on-state.css')
        .flatMap(({ name, css }) =>
          rules(css).flatMap(({ selector, body }) =>
            /(^|;)\s*(color|background(-color)?)\s*:/.test(body)
              ? parts(selector)
                  .filter((part) =>
                    TOGGLES.some(
                      ([, , token], index) =>
                        /:hover|:focus-visible|:focus-within|:active|\.open\b|aria-expanded/.test(
                          part
                        ) &&
                        namesBase(part, BASES[index]!) &&
                        !part.includes(token)
                    )
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
      expect(painting).toEqual([]);
    });

    it('lets no stylesheet tint an on toggle again', () => {
      const tinted = sheets.flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /var\(--color-(selected-fill|accent-dim|selected-text)\)/.test(body)
            ? parts(selector)
                .filter((part) =>
                  TOGGLES.some(
                    ([, , token], index) =>
                      namesBase(part, BASES[index]!) &&
                      part.includes(token) &&
                      !part.includes(`:not(${token}`)
                  )
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
      expect(tinted).toEqual([]);
    });

    it('rings keyboard focus on an on toggle in the on-accent, inside it', () => {
      const ring = onRules.find(
        ({ selector, body }) =>
          /outline-color:\s*var\(--color-on-accent\)/.test(body) &&
          selector.includes('.assembly-kind-option.is-active')
      );
      expect(ring?.body).toMatch(/outline-offset:\s*-2px/);
      const [list, sharing] = parts(ring!.selector);
      expect(
        parts(/^:is\((.*)\):focus-visible$/.exec(list!)![1]!).sort()
      ).toEqual([...ON].sort());
      expect(sharing).toBe(
        'label.sharing-link-mode-option.is-checked:has(input:focus-visible)'
      );
      // Heavier than any host's own focus ring.
      const limit = specificity(list!);
      const heavier = sheets
        .filter(({ name }) => name !== 'on-state.css')
        .flatMap(({ name, css }) =>
          rules(css).flatMap(({ selector, body }) =>
            /(^|;)\s*outline[\w-]*\s*:/.test(body)
              ? parts(selector)
                  .filter(
                    (part) =>
                      part.includes(':focus-visible') &&
                      BASES.some((base) => namesBase(part, base)) &&
                      compare(specificity(part), limit) >= 0
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
      expect(heavier).toEqual([]);
    });

    it('switches an on toggle and its contents at once', () => {
      const optOut = onRules.find(
        ({ selector, body }) =>
          /transition-property:\s*opacity, transform/.test(body) &&
          selector.includes('.assembly-kind-option,')
      );
      expect(optOut).toBeDefined();
      const listed = parts(optOut!.selector);
      expect(listed.length).toBe(4);
      expect(parts(/^:is\((.*)\)$/.exec(listed[0]!)![1]!).sort()).toEqual(
        [...new Set(BASES)].sort()
      );
      expect(listed[1]).toMatch(/\)\s*\*$/);
      expect(listed[2]).toMatch(/\)\s*\*::before$/);
      expect(listed[3]).toMatch(/\)\s*\*::after$/);
      const limit = specificity(listed[0]!);
      const easing = sheets
        .filter(({ name }) => name !== 'on-state.css')
        .flatMap(({ name, css }) =>
          rules(css).flatMap(({ selector, body }) =>
            [...body.matchAll(/transition(?:-property)?\s*:\s*([^;]+)/g)].some(
              (m) => /color|background|\ball\b/.test(m[1]!)
            )
              ? parts(selector)
                  .filter(
                    (part) =>
                      BASES.some((base) => namesBase(part, base)) &&
                      compare(specificity(part), limit) > 0
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
      expect(easing).toEqual([]);
    });

    it('keeps the current sheet tab a drop target, and contrast themes their highlight', () => {
      expect(
        onRules.find(
          ({ selector }) =>
            selector === '.drawing-sheet-tab.active.is-drop-target'
        )?.body
      ).toMatch(/box-shadow:\s*inset 0 0 0 2px var\(--color-on-accent\)/);
    });

    it('keeps a pressed toggle filled beside a primary at rest', () => {
      // A secondary beside Apply rests bare; Construction is a secondary,
      // and its accent fill went with the bare rest, leaving on-accent text
      // on the panel at 1.3:1 (dark) and 1.1:1 (light).
      const limit = specificity(
        ".secondary.sketch-entity-construction[aria-pressed='true']"
      );
      const bare = sheets
        .filter(({ name }) => name !== 'on-state.css')
        .flatMap(({ name, css }) =>
          rules(css).flatMap(({ selector, body }) =>
            /(^|;)\s*background(-color)?\s*:\s*(transparent|none)/.test(body)
              ? parts(selector)
                  .filter(
                    (part) =>
                      /\.secondary(?![\w-])/.test(part) &&
                      !part.includes("[aria-pressed='true']") &&
                      // A dialog's footer holds no pressed secondary.
                      !part.startsWith('.oz-dialog-footer') &&
                      compare(specificity(part), limit) >= 0
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
      expect(bare).toEqual([]);
      // The Assemble row's own actions: a pressed pin keeps its fill.
      expect(
        rules(readFileSync(join(components, 'assembly.css'), 'utf8')).some(
          ({ selector }) =>
            selector === '.assembly-row-action:not(.is-on):hover:not(:disabled)'
        )
      ).toBe(true);
    });

    describe('in a forced palette', () => {
      // Forced colors drop the accent fill: the current About tab, a chosen
      // segment or a selected row looked like its neighbours.
      const at = onState.indexOf('@media (forced-colors: active)');
      const tidy = (selector: string) =>
        selector.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
      const forced = rules(onState.slice(at)).map(({ selector, body }) => ({
        selector: tidy(selector),
        body
      }));
      const RAILS = parts(onRules[0]!.selector);
      const SEGMENTS = [
        ".oz-segment:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'])",
        'input:checked + .oz-segment'
      ];
      const ALL = [
        ...RAILS,
        ...PANEL_OPEN,
        ...SEGMENTS,
        '.mode-switch-option.active',
        ...SELECTED,
        ...ON
      ];

      /** The class and attribute tokens of a selector's last compound,
       *  outside any :is()/:not()/:has() argument. */
      const tokens = (selector: string) =>
        (subject(tidy(selector)).match(
          /^[a-z]+|\.[\w-]+|\[[^\]]+\]|:checked/g
        ) ?? []) as string[];
      const paint = forced[0] ?? { selector: '', body: '' };
      const [list = '', thumb] = parts(paint.selector);
      const PAINTED = parts(/^:is\((.*)\)$/.exec(list)?.[1] ?? '');

      it('marks everything chosen or on with the system highlight', () => {
        expect(at).toBeGreaterThan(
          onState.indexOf('.assembly-kind-option.is-active,')
        );
        expect([...PAINTED].sort()).toEqual([...ALL].sort());
        expect(thumb).toBe('.mode-switch::before');
        expect(paint.body).toMatch(/color:\s*HighlightText/);
        expect(paint.body).toMatch(/background:\s*Highlight\b/);
      });

      it('keeps a chosen label off the forced backplate, and app colours out', () => {
        // Chromium paints a Canvas backplate behind text whose block still
        // adjusts; where HighlightText matches Canvas, Draw's current sheet,
        // a Settings section or a Library shelf showed a solid block. The
        // control and all it holds opt out, and every colour an app rule
        // could leave there is set in system colours, over any weight.
        expect(paint.body).toMatch(/forced-color-adjust:\s*none/);
        for (const declaration of [
          /color:\s*HighlightText !important/,
          /background:\s*Highlight !important/,
          /border-color:\s*Highlight !important/,
          /box-shadow:\s*none !important/
        ])
          expect(paint.body).toMatch(declaration);
        const inner = forced.find(({ selector }) =>
          /\)\s*\*:not\(\.view-mode-rail-swatch\)$/.test(parts(selector)[0]!)
        );
        // Every element it holds and every ::before and ::after, its own
        // included: the phone's pick box is a ::before, and kept the app's
        // accent behind a system-coloured check (1.2:1).
        const innerParts = parts(inner!.selector);
        const forms = [
          /^:is\((.*)\)\s*\*:not\(\.view-mode-rail-swatch\)$/,
          /^:is\((.*)\)\s*:not\(\.object-color-swatch\)::before$/,
          /^:is\((.*)\)\s*\*::after$/,
          /^:is\((.*)\)::before$/,
          /^:is\((.*)\)::after$/
        ];
        expect(innerParts.length).toBe(forms.length);
        forms.forEach((form, index) =>
          expect(
            parts(form.exec(innerParts[index]!)?.[1] ?? '').sort(),
            String(form)
          ).toEqual([...ALL].sort())
        );
        // Every colour property any stylesheet sets from an app colour is
        // set there, over any weight. fill and stroke are the exception:
        // forcing them would fill outline icons, and every app-coloured
        // fill or stroke is in a drawing, the view cube or a start-up mark,
        // none of which a chosen control holds (the list below).
        const appColour =
          /var\(--(color|border)|#[0-9a-f]{3,8}\b|rgba?\(|color-mix\(/i;
        const inUse = new Set<string>();
        const painted: string[] = [];
        for (const { name, css } of sheets) {
          const clean = strip(
            name === 'on-state.css'
              ? css.slice(0, css.indexOf('@media (forced-colors: active)'))
              : css
          );
          for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g))
            for (const d of m[2]!.matchAll(
              /(?:^|;)\s*([a-z-]+)\s*:\s*([^;]+)/g
            ))
              // A custom property only reaches the screen through one of these.
              if (!d[1]!.startsWith('--') && appColour.test(d[2]!)) {
                if (/^(fill|stroke)$/.test(d[1]!))
                  painted.push(m[1]!.replace(/\s+/g, ' ').trim());
                else inUse.add(d[1]!);
              }
        }
        const covers: Record<string, string> = {
          background: 'background-color',
          'background-color': 'background-color',
          'background-image': 'background-image',
          border: 'border-color',
          'border-color': 'border-color',
          'border-top': 'border-color',
          'border-right': 'border-color',
          'border-bottom': 'border-color',
          'border-left': 'border-color',
          'border-top-color': 'border-color',
          'border-right-color': 'border-color',
          'border-bottom-color': 'border-color',
          'border-left-color': 'border-color',
          outline: 'outline-color',
          'outline-color': 'outline-color',
          color: 'color',
          'text-decoration-color': 'text-decoration-color',
          'box-shadow': 'box-shadow',
          'text-shadow': 'text-shadow',
          'accent-color': 'accent-color',
          'scrollbar-color': 'scrollbar-color',
          filter: 'filter',
          'mask-image': 'mask-image'
        };
        const missing = [...inUse].filter((property) => {
          const target = covers[property];
          if (target === 'mask-image') return false; // a mask's colour is never seen
          return (
            !target ||
            !new RegExp(`(^|;)\\s*${target}\\s*:[^;]*!important`).test(
              inner!.body
            )
          );
        });
        expect(missing).toEqual([]);
        expect([...new Set(painted)].sort()).toEqual(
          [
            '.compact-tab.active svg',
            '.drawing-paper',
            '.drawing-strokes',
            '.drawing-strokes polygon.is-filled',
            '.drawing-texts',
            '.drawing-view-outline',
            '.drawing-view-label',
            '.drawing-view-hit:hover',
            '.drawing-view.is-selected .drawing-view-hit',
            '.drawing-view.is-selected .drawing-view-label',
            '.drawing-annotation-hit:hover',
            '.drawing-annotation-hit.is-selected, .drawing-annotation-broken.is-selected .drawing-annotation-hit',
            '.drawing-annotation-broken text',
            '.drawing-annotation-preview',
            '.drawing-annotation-preview .is-filled',
            '.drawing-annotation-preview text',
            '.drawing-pick-highlight',
            '.drawing-section-preview',
            '.drawing-sheet-image-pending',
            '.drawing-section-ghost',
            '.drawing-workspace.is-dark-paper .drawing-paper',
            '.drawing-workspace.is-dark-paper .drawing-strokes',
            '.drawing-workspace.is-dark-paper .drawing-strokes polygon.is-filled',
            '.drawing-workspace.is-dark-paper .drawing-texts',
            '.drawing-workspace.is-dark-paper .drawing-view-label',
            '.motion-curve polyline',
            '.command-bar-point-tip',
            '.startup-mark-ghost',
            '.startup-mark-sketch',
            '.cube-face, .cube-corner, .cube-corner-hit',
            '.cube-face, .cube-corner',
            '.cube-face:hover, .cube-corner-target:hover .cube-corner',
            '.cube-face:focus-visible, .cube-corner-target:has(.cube-corner-hit:focus-visible) .cube-corner',
            '.cube-face-label'
          ].sort()
        );
        for (const declaration of [
          /forced-color-adjust:\s*none/,
          /(^|;)\s*color:\s*inherit !important/,
          /background-color:\s*transparent !important/,
          /border-color:\s*currentColor !important/,
          /text-decoration-color:\s*currentColor !important/,
          /outline-color:\s*currentColor !important/,
          /box-shadow:\s*none !important/
        ])
          expect(inner!.body).toMatch(declaration);
        // Its own-ground parts take the palette's Canvas pair; inverted
        // parts and badges the highlight pair the other way; fill marks the
        // highlight text. Each outweighs the rule above.
        const own = forced.find(({ body }) =>
          /(^|;)\s*color:\s*CanvasText !important/.test(body)
        );
        expect(own?.body).toMatch(/background-color:\s*Canvas !important/);
        expect(
          parts(/\)\s*:is\((.*)\)$/.exec(own!.selector)![1]!).sort()
        ).toEqual(
          [
            'input',
            'select',
            'textarea',
            '.feature-flag.error',
            '.assembly-row-flag',
            '.assembly-interference-value.is-interference',
            '.compact-row-alert',
            '.compact-row-refused',
            '.measurement-quality',
            '.measurement-status',
            '.measurement-row-actions',
            '.measurement-row-editor',
            '.pmi-editor',
            '.start-tile-thumb',
            '.start-tile-badge',
            '.start-tile-copies',
            '.start-tile-action',
            '.start-tile-menu',
            '.start-tile-merge-hint',
            '.start-folder-rename-field'
          ].sort()
        );
        const innerAt = forced.indexOf(inner!);
        // Against the part that reaches the same kind of box: an element
        // against the element form, a ::before or ::after against the
        // heaviest pseudo-element form.
        const heaviest = (list: string[]) =>
          list
            .map(specificity)
            .reduce((max, next) => (compare(next, max) > 0 ? next : max));
        const pseudo = (part: string) => /::(before|after)$/.test(part);
        const heavier = (rule: { selector: string }) =>
          parts(rule.selector).every((part) => {
            const weight = heaviest(
              innerParts.filter((inner) => pseudo(inner) === pseudo(part))
            );
            const order = compare(specificity(part), weight);
            return (
              order > 0 ||
              (order === 0 &&
                forced.indexOf(rule as (typeof forced)[number]) > innerAt)
            );
          });
        expect(heavier(own!)).toBe(true);
        for (const marker of [
          /:is\(\.rail-count, \.assembly-kind-suggested\)/,
          // The phone's pick box (a ::before) and the current tab's
          // insertion bar.
          /\.start-tile-select\[aria-checked='true'\]::before$/,
          /:is\(\.drawing-sheet-tab\.is-drop-target\)::before$/,
          />\s*:is\(i, \.history-dot\)$/,
          /\.history-row-spinner$/,
          /:is\(\.is-sketch, \.is-built-on-failed, \.suppressed, \.paused\)\s*\.history-dot$/
        ]) {
          const rule = forced.find(({ selector }) => marker.test(selector));
          expect(rule, String(marker)).toBeDefined();
          expect(rule!.body, String(marker)).toMatch(/!important/);
          expect(heavier(rule!), String(marker)).toBe(true);
        }
        // No app colour anywhere in the block, and the opt-out only where
        // every colour is then set here, or on a swatch (content).
        expect(strip(onState.slice(at))).not.toMatch(/var\(--/);
        expect(
          forced
            .filter(({ body }) => /forced-color-adjust/.test(body))
            .map(({ selector }) => selector)
        ).toEqual([
          paint.selector,
          inner!.selector,
          '.object-color-swatch::before, .view-mode-rail-swatch'
        ]);
        expect(strip(onState.slice(0, at))).not.toMatch(/forced-color-adjust/);
        expect(
          readFileSync(join(components, 'modals.css'), 'utf8')
        ).not.toMatch(/forced-color-adjust:\s*none/);
      });

      it('keeps the highlight under a held open-panel button', () => {
        // View's Parts and Tweak's Parameters carry aria-expanded, not
        // aria-pressed, so the press fill's list still matched them: heavier
        // than the forced paint, it put an app colour behind HighlightText.
        const fill = rules(
          readFileSync(join(components, 'pressed.css'), 'utf8')
        ).find(({ body }) => body.includes('--color-surface-pressed'))!;
        const limit = specificity(list);
        const [generic = '', quiet = ''] = parts(tidy(fill.selector));
        expect(generic).toMatch(
          /:active:not\([^)]*'\], \.active, .*\.panel-open,/
        );
        expect(quiet).toContain('.panel-open');
        expect(fill.body).toMatch(/!important/);
        expect(compare(specificity(quiet), limit)).toBeLessThan(0);
      });

      it('outweighs every app rule that paints an on state', () => {
        // .rail-button.active.open (three classes) kept the app's blue fill
        // over a two-class forced paint.
        const limit = specificity(list);
        const heavier = sheets.flatMap(({ name, css }) =>
          rules(
            name === 'on-state.css'
              ? css.slice(0, css.indexOf('@media (forced-colors: active)'))
              : css
          ).flatMap(({ selector, body }) =>
            /(^|;)\s*(color|background(-color)?|border(-[\w-]+)?-color)\s*:/.test(
              body
            )
              ? parts(selector)
                  .filter((part) =>
                    ALL.some((on) => {
                      const want = tokens(on);
                      const have = tokens(part);
                      return (
                        want.length > 0 &&
                        want.every((token) => have.includes(token)) &&
                        compare(specificity(part), limit) > 0
                      );
                    })
                  )
                  .map((part) => `${name}: ${part}`)
              : []
          )
        );
        expect(heavier).toEqual([]);
      });

      it('rings focus inside the control, wherever the app draws its ring', () => {
        const ring = forced.find(
          ({ selector, body }) =>
            /outline-color:\s*HighlightText/.test(body) &&
            selector.includes('input:checked:focus-visible + .oz-segment')
        );
        expect(ring?.body).toMatch(/outline-offset:\s*-3px/);
        const ringParts = parts(ring!.selector);
        expect(
          parts(/^:is\((.*)\):focus-visible$/.exec(ringParts[0]!)![1]!).sort()
        ).toEqual([...ALL].sort());
        // Every app ring on an on state, matched as the app matches it: on
        // the control itself, or on a segment beside its focused input
        // (Interface density kept its app ring, 1.9:1).
        const appRings = sheets
          .filter(({ name }) => name !== 'on-state.css')
          .concat({ name: 'on-state.css', css: onState.slice(0, at) })
          .flatMap(({ css }) =>
            rules(css).flatMap(({ selector, body }) =>
              /outline-color:\s*var\(--color-on-accent\)/.test(body)
                ? parts(selector).map(tidy)
                : []
            )
          )
          .filter((part) => !/^:is\(/.test(part));
        const covered = (part: string) =>
          ringParts.includes(part) ||
          ALL.includes(part.replace(/:focus-visible$/, ''));
        expect(appRings.filter((part) => !covered(part))).toEqual([]);
        // Inside a highlighted row, a part's ring is inside it too.
        const inside = forced.find(
          ({ selector, body }) =>
            /\)\s*:focus-visible:not\(/.test(selector) &&
            /outline-color:\s*HighlightText/.test(body)
        );
        expect(inside?.body).toMatch(/outline-offset:\s*-2px/);
        expect(
          parts(
            /^:is\((.*)\)\s*:focus-visible:not\(/.exec(inside!.selector)![1]!
          ).sort()
        ).toEqual([...ALL].sort());
        // An inverted part (the Library pick box, rollback, isolate) rings in
        // the highlight, inside its own fill: outside it, the ring lay on the
        // row's highlight (1:1).
        const inverted = forced.find(
          ({ selector, body }) =>
            selector.includes(".start-tile-select[aria-checked='true']") &&
            /outline-color:\s*Highlight( !important)?;/.test(body)
        );
        expect(inverted?.body).toMatch(/outline-offset:\s*-3px/);
        expect(inverted?.selector).toContain('.row-visibility.is-active');
        // On the phone the pick box's 44px target is bare, so its ring lies
        // on the row's highlight: it takes the highlight text there (the
        // Highlight ring was 1.5:1), and comes after the inverted ring.
        const bareTarget = forced.findIndex(
          ({ selector, body }) =>
            selector.startsWith(".start-screen[data-shell='compact']") &&
            selector.endsWith(".start-tile-select[aria-checked='true']") &&
            /background-color:\s*transparent !important/.test(body)
        );
        const phoneRing = forced.findIndex(
          ({ selector, body }) =>
            selector.startsWith(".start-screen[data-shell='compact']") &&
            selector.endsWith(
              ".start-tile-select[aria-checked='true']:focus-visible"
            ) &&
            /outline-color:\s*HighlightText !important/.test(body)
        );
        expect(bareTarget).toBeGreaterThan(-1);
        expect(phoneRing).toBeGreaterThan(forced.indexOf(inverted!));
        // A rail's count and a recommended kind's badge: inverted.
        const badge = forced.find(({ selector }) =>
          /:is\(\.rail-count, \.assembly-kind-suggested\)$/.test(selector)
        );
        expect(badge?.body).toMatch(
          /color:\s*Highlight !important;\s*background-color:\s*HighlightText !important/
        );
      });

      it('gives every on-accent mark the highlight text instead', () => {
        // The quieter label, the rail dot, swatch rings, drop marks and the
        // picked Library row's focus ring were app colours on the highlight.
        // Each must be carried by a property a forced palette keeps: forced
        // colors drop box-shadow, so a shadow ring changed nothing on screen.
        const carries = (selector: string) =>
          forced
            .filter(({ selector: s }) => s.includes(selector))
            .flatMap(({ body }) =>
              [
                ...body.matchAll(
                  /(^|;)\s*([\w-]+)\s*:\s*[^;]*\b(HighlightText|Highlight|CanvasText)\b/g
                )
              ].map((m) => m[2]!)
            );
        for (const [mark, property] of [
          ['.history-dot', /^background(-color)?$/],
          ['.object-color-swatch::before', /^outline(-color)?$/],
          ['.view-mode-rail-swatch', /^outline(-color)?$/],
          ['.object-folder-row.selected.drop-target', /^outline(-color)?$/],
          [
            ':is(.drawing-sheet-tab.is-drop-target)::before',
            /^background-color$/
          ],
          [
            '.start-tile-project.is-selected.is-drop-target',
            /^outline(-color)?$/
          ],
          [
            '.start-tile-project.is-selected:has(.start-tile-open:focus-visible)',
            /^outline(-color)?$/
          ]
        ] as const)
          expect(
            carries(mark).some((name) => property.test(name)),
            mark
          ).toBe(true);
        // No cue in the block is a shadow; it may only clear one.
        expect(
          forced
            .filter(({ body }) =>
              [...body.matchAll(/box-shadow\s*:\s*([^;]+)/g)].some(
                (m) => m[1]!.replace('!important', '').trim() !== 'none'
              )
            )
            .map(({ selector }) => selector)
        ).toEqual([]);
        // A swatch's own fill is the model's colour; the app's shadow ring
        // would come back with it, so it is cleared there too.
        const swatch = forced.find(
          ({ selector }) =>
            selector === '.object-color-swatch::before, .view-mode-rail-swatch'
        );
        expect(swatch?.body).toMatch(/forced-color-adjust:\s*none/);
        expect(swatch?.body).toMatch(/box-shadow:\s*none/);
        expect(swatch?.body).toMatch(/outline:\s*1px solid CanvasText/);
        // Unselected tiles and tabs keep a focus ring and an insertion bar too.
        expect(
          forced.find(
            ({ selector }) =>
              selector ===
              '.start-tile-project:has(.start-tile-open:focus-visible)'
          )?.body
        ).toMatch(/outline:\s*2px solid CanvasText/);
        // Outside a grid card (its thumbnail covered an inset ring), inside
        // a list row.
        expect(
          forced.find(
            ({ selector }) =>
              selector ===
              '.start-tile-project:has(.start-tile-open:focus-visible)'
          )?.body
        ).toMatch(/outline-offset:\s*2px/);
        expect(
          forced.find(
            ({ selector }) =>
              selector ===
              '.start-tile-grid.is-list .start-tile-project:has(.start-tile-open:focus-visible)'
          )?.body
        ).toMatch(/outline-offset:\s*-2px/);
        expect(
          forced.find(
            ({ selector }) =>
              selector === '.drawing-sheet-tab.is-drop-target::before'
          )?.body
        ).toMatch(/background:\s*CanvasText/);
      });
    });

    it("inverts the phone's pick box itself on a selected row", () => {
      // The phone draws the box with ::before in a bare target; inverting
      // the target left an accent tick on the accent box (1:1).
      const css = readFileSync(join(components, 'on-state.css'), 'utf8');
      const list = rules(css.split('@media (forced-colors: active)')[0]!);
      const at = (selector: string) =>
        list.findIndex((entry) => entry.selector === selector);
      const box =
        ".start-screen[data-shell='compact'] .start-tile-grid.is-list .start-tile-project.is-selected .start-tile-select[aria-checked='true']::before";
      const target =
        ".start-screen[data-shell='compact'] .start-tile-grid.is-list .start-tile-project.is-selected .start-tile-select[aria-checked='true']";
      expect(list[at(box)]?.body).toMatch(
        /background:\s*var\(--color-on-accent\)/
      );
      expect(list[at(target)]?.body).toMatch(/background:\s*transparent/);
      // After the inverted-toggle rule it overrides.
      const inverted = list.findIndex(
        ({ selector, body }) =>
          selector.includes(".start-tile-select[aria-checked='true']") &&
          /background:\s*var\(--color-on-accent\)/.test(body) &&
          !selector.includes('::before')
      );
      expect(at(target)).toBeGreaterThan(inverted);
    });

    it('sweeps every stylesheet for another tinted on state', () => {
      // Left as they are, with reasons: the phone's own tray, tool tiles
      // and mode items (their own pass); an assembly wizard's current step
      // (progress, whose number is already the accent); the narrow Library
      // strip's parent shelf (where the open folder lives, not the place
      // itself); the activity log's newest entry (a marker, not a choice).
      const LEFT = [
        /^\.compact-/,
        /\.compact-(tray|tool-tile|mode-item|tab|choice|menu-row|relation-chip|verb|filter-option|icon-button)\b/,
        /^\.assembly-step\.is-active$/,
        /\.start-shelf-tabs button\.is-parent/,
        /^\.activity-log-entry\.current$/
      ];
      const ON_TOKEN =
        /\.(active|is-on|is-active|on|is-selected|selected|current)\b|\.[\w-]+-selected\b|\[aria-(pressed|checked|selected)='true'\]|:checked/;
      const tinted = sheets.flatMap(({ name, css }) =>
        rules(css).flatMap(({ selector, body }) =>
          /var\(--color-(selected-fill|accent-dim|selected-text)\)/.test(body)
            ? parts(selector)
                .filter(
                  (part) =>
                    ON_TOKEN.test(part.replace(/:not\([^)]*\)/g, '')) &&
                    !LEFT.some((left) => left.test(part))
                )
                .map((part) => `${name}: ${part}`)
            : []
        )
      );
      expect(tinted).toEqual([]);
    });
  });
});

describe('step chip (U13 owner decision 7)', () => {
  // One step in a few words, read where guidance stood as a sentence: the
  // phone's tray and the regular workspace's command bar share its look.
  const prim = rules(readFileSync(join(components, 'primitives.css'), 'utf8'));

  it('keeps the ⓘ with the whole step at every regular width', () => {
    // Review of #2546: under 361px the ⓘ was hidden, and with the sentence
    // off the stage a chip was all a 360px regular workspace could read.
    // No width query in the regular sheets hides it.
    for (const name of ['quiet-stage.css', 'phone-stage.css']) {
      const css = strip(readFileSync(join(components, name), 'utf8'));
      for (const [, query, block] of css.matchAll(
        /@media\s*\(max-width:\s*(\d+)px\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g
      )) {
        for (const { selector, body } of rules(block!)) {
          if (!/^\.workspace-hint-help$/.test(selector)) continue;
          expect(body, `${name} max-width ${query}px`).not.toMatch(
            /display:\s*none/
          );
        }
      }
    }
  });

  it('paints the chip once, in primitives.css', () => {
    const chip = prim.find(({ selector }) => selector === '.oz-step-chip');
    expect(chip?.body).toMatch(/background:\s*var\(--color-surface-2\)/);
    expect(chip?.body).toMatch(/color:\s*var\(--color-text\)/);
    expect(chip?.body).toMatch(/border-radius:\s*999px/);
    expect(chip?.body).toMatch(/font-weight:\s*var\(--fw-semibold\)/);
    expect(chip?.body).toMatch(/text-overflow:\s*ellipsis/);
    // A host sets the size, never the look (the phone's refused step keeps
    // its warning colour, which is the step's state).
    const repainted = sheets
      .filter(({ name }) => name !== 'primitives.css')
      .flatMap(({ name, css }) =>
        rules(css)
          .filter(
            ({ selector, body }) =>
              /\.(compact|workspace)-step-chip(?![\w-])|\.oz-step-chip/.test(
                selector
              ) &&
              !/\.refused/.test(selector) &&
              /(^|;)\s*(color|background(-color)?|border-radius|font-weight)\s*:/.test(
                body
              )
          )
          .map(({ selector }) => `${name}: ${selector}`)
      );
    expect(repainted).toEqual([]);
  });

  it('is the one chip every step chip in the markup wears', () => {
    const sources = walk(src).filter((path) =>
      /step-chip/.test(readFileSync(path, 'utf8'))
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const path of sources) {
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(
        /className=\{?["'`][^"'`]*step-chip[^"'`]*["'`]/g
      ))
        expect(match[0], path).toMatch(/\boz-step-chip\b/);
    }
  });

  it('keeps the phone chip the size it was', () => {
    // The look moved into the primitive; the phone keeps its 15px chip.
    const phone = rules(
      readFileSync(join(components, 'compact-shell.css'), 'utf8')
    ).find(({ selector }) => selector === '.compact-step-chip');
    expect(phone?.body).toMatch(/padding:\s*6px 12px/);
    expect(phone?.body).toMatch(/font-size:\s*var\(--fs-sm\)/);
  });
});

describe('toast (U13 owner decision 8)', () => {
  // One minimal look for every toast: the action notice (ToastHost) and the
  // stage's status card (WorkspaceReadout). One line on a soft card, a
  // glyph for a warning, a quiet action, a close shown on hover or focus.
  const primCss = readFileSync(join(components, 'primitives.css'), 'utf8');
  const prim = rules(primCss);
  const body = (selector: string) =>
    prim.find((entry) => entry.selector === selector)?.body ?? '';

  it('draws the card from the shared surface tokens, no heavier than a popover', () => {
    const card = body('.oz-toast');
    expect(card).toMatch(/border:\s*var\(--border-thin\)/);
    expect(card).toMatch(/border-radius:\s*var\(--radius-md\)/);
    expect(card).toMatch(/box-shadow:\s*var\(--shadow-(1|2)\)/);
    expect(card).toMatch(/white-space:\s*nowrap/);
    expect(body('.oz-toast-glyph')).toMatch(/color:\s*var\(--color-warning\)/);
    expect(body('.oz-toast-message')).toMatch(/text-overflow:\s*ellipsis/);
    const action = body('.oz-toast-action');
    expect(action).toMatch(/color:\s*var\(--color-accent\)/);
    expect(action).toMatch(/background:\s*none/);
    expect(body('.oz-toast-action:hover')).toMatch(
      /text-decoration:\s*underline/
    );
  });

  it('shows the close on hover or focus, and always on touch or in forced colours', () => {
    expect(body('.oz-toast-close')).toMatch(/opacity:\s*0/);
    expect(
      body(
        '.oz-toast:is(:hover, :focus-within) .oz-toast-close, .oz-toast-close:focus-visible'
      )
    ).toMatch(/opacity:\s*1/);
    expect(primCss).toMatch(
      /@media \(hover: none\), \(pointer: coarse\) \{\s*\.oz-toast-close \{\s*opacity:\s*1;/
    );
    // Forced colours drop the shadow: a system edge carries the card.
    expect(primCss).toMatch(
      /@media \(forced-colors: active\) \{\s*\.oz-toast \{\s*border-color:\s*CanvasText;/
    );
  });

  it('leaves the look to the primitive: no host repaints a toast', () => {
    // The old notice drew a strong edge and a 3px warning bar; the status
    // line's body and Undo drew pills of their own inside the card.
    const viewer = rules(readFileSync(join(components, 'viewer.css'), 'utf8'));
    for (const selector of ['.toast', '.toast.warning']) {
      const host = viewer.find((entry) => entry.selector === selector)?.body;
      expect(host, selector).toBeDefined();
      expect(host, selector).not.toMatch(
        /(^|;)\s*(background|border[\w-]*|box-shadow|color)\s*:/
      );
    }
    expect(
      viewer.some(({ selector }) =>
        /^\.toast-(action|dismiss|message)/.test(selector)
      )
    ).toBe(false);
    const column = rules(
      readFileSync(join(components, 'workspace-column.css'), 'utf8')
    );
    const inner = column.find(
      ({ selector }) =>
        selector ===
        '.workspace-toast .workspace-toast-pill .workspace-toast-body'
    )?.body;
    expect(inner).toMatch(/background:\s*none/);
    expect(inner).toMatch(/border:\s*0/);
    expect(inner).toMatch(/box-shadow:\s*none/);
    const undo = column.find(
      ({ selector }) =>
        selector ===
        '.workspace-toast .workspace-toast-pill .workspace-toast-undo'
    )?.body;
    expect(undo).toMatch(/background:\s*none/);
    expect(undo).toMatch(/box-shadow:\s*none/);
  });

  it('takes the unseen close out of the line where a pointer hovers', () => {
    // At rest it kept 30px of every line for a button nobody saw, and a card
    // without one stood off-centre in its padding.
    expect(body('.oz-toast')).toMatch(/padding:\s*0 10px/);
    const hover = primCss.slice(
      primCss.indexOf(
        '@media (hover: hover) and (pointer: fine) {\n  .oz-toast-close:where('
      )
    );
    const block = hover.slice(0, hover.indexOf('\n}\n'));
    expect(block).toMatch(
      /\.oz-toast-close:where\(:not\(\[data-shell='compact'\] \*\)\) \{[^}]*position:\s*absolute/
    );
    const column = rules(
      readFileSync(join(components, 'workspace-column.css'), 'utf8')
    );
    expect(
      column.find(({ selector }) => selector === '.workspace-toast-pill')?.body
    ).toMatch(/position:\s*relative/);
  });

  it('wraps a line its lane cannot hold past 960px, a refusal that Why? opens aside, and lifts the rows above', () => {
    const css = strip(
      readFileSync(join(components, 'workspace-column.css'), 'utf8')
    );
    expect(css).toMatch(
      /@media \(min-width: 961px\) \{\s*\.app-shell:not\(\[data-shell='compact'\]\)\s+\.workspace-toast:is\(:not\(\.is-refusal\), \.has-reason\)\s+\.workspace-toast-pill\s+\.workspace-toast-body\s*> span:not\(\.workspace-toast-more\) \{[^}]*white-space:\s*normal/
    );
    const stage = strip(
      readFileSync(join(components, 'quiet-stage.css'), 'utf8')
    );
    expect(stage).toMatch(
      /\.viewer-area:has\(\.workspace-toast:not\(\.hidden\)\) \.toast \{\s*--lane-status:\s*max\(\s*40px,\s*calc\(var\(--workspace-status-live-h, 28px\) \+ 12px\)\s*\)/
    );
  });

  it('keeps the stage card to one line up to 960px until Why? opens it', () => {
    // A phone wraps a bare status line (quiet-stage.css, max-width 720px);
    // wrapped in the card at 360 × 640 it stood over the instrument rail's
    // foot. The card's own rule is top level and outranks that one.
    const column = rules(
      readFileSync(join(components, 'workspace-column.css'), 'utf8')
    );
    const line = column.find(
      ({ selector }) =>
        selector ===
        '.workspace-toast:not(.is-expanded) .workspace-toast-pill .workspace-toast-body > span'
    )?.body;
    expect(line).toMatch(/white-space:\s*nowrap/);
    const opened = column.find(
      ({ selector }) =>
        selector === '.workspace-toast.is-expanded .workspace-toast-pill'
    )?.body;
    expect(opened).toMatch(/white-space:\s*normal/);
  });

  it('wears the classes in the markup', () => {
    const toast = readFileSync(join(src, 'components/Toast.tsx'), 'utf8');
    expect(toast).toMatch(/className=\{`toast oz-toast/);
    expect(toast).toMatch(/className="toast-action oz-toast-action"/);
    expect(toast).toMatch(/className="toast-dismiss oz-toast-close"/);
    expect(toast).toMatch(/<TriangleAlert\s+className="oz-toast-glyph"/);
    const readout = readFileSync(
      join(src, 'components/WorkspaceReadout.tsx'),
      'utf8'
    );
    expect(readout).toMatch(/className="oz-toast workspace-toast-pill"/);
    expect(readout).toMatch(/className="oz-toast-close"/);
    expect(readout).toMatch(/className="oz-toast-action workspace-toast-why"/);
  });
});

it('keeps state accents off the vertical edges of controls and notices', () => {
  const bars = sheets.flatMap(({ name, css }) =>
    rules(css)
      .filter(({ body }) =>
        /(?:border-(?:left|right|inline-start|inline-end)(?:-color)?:[^;]*var\(--color-(?:accent|on-accent|selected|warning|success|error)|inset\s+-?[1-9]\d*px\s+0\s+0\s+var\(--color-)/.test(
          body
        )
      )
      .map(({ selector }) => `${name}: ${selector}`)
  );
  expect(bars).toEqual([]);
});
