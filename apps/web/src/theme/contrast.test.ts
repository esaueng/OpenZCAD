import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The palette is measured, not eyeballed.
 *
 * The dark theme was already sound; the light one cleared only its lightest
 * surface, so a label's readability depended on which surface it happened to
 * land on. These check every text token against every surface it can sit on,
 * in both themes, so a future colour edit cannot quietly reintroduce that.
 */
const tokens = readFileSync(resolve(__dirname, './tokens.css'), 'utf8');
const onState = readFileSync(
  resolve(__dirname, '../styles/components/on-state.css'),
  'utf8'
);

/** A selector list split at its top-level commas. */
function topLevel(selector: string): string[] {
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

function rules(css: string): { selector: string; body: string }[] {
  return [
    ...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)
  ].map((m) => ({ selector: m[1]!.replace(/\s+/g, ' ').trim(), body: m[2]! }));
}

function tokenBlock(selector: string): Record<string, string> {
  const start = tokens.indexOf(selector);
  const open = tokens.indexOf('{', start);
  const close = tokens.indexOf('}', open);
  const block = tokens.slice(open + 1, close);
  return Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [
      m[1]!,
      m[2]!.toLowerCase()
    ])
  );
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) =>
    channel(Number.parseInt(hex.slice(i, i + 2), 16))
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** `color-mix(in srgb, a weight, b)`: a straight blend of the encoded channels. */
function mix(a: string, b: string, weight: number): string {
  return `#${[1, 3, 5]
    .map((i) => {
      const value =
        Number.parseInt(a.slice(i, i + 2), 16) * weight +
        Number.parseInt(b.slice(i, i + 2), 16) * (1 - weight);
      return Math.round(value).toString(16).padStart(2, '0');
    })
    .join('')}`;
}

const SURFACES = [
  '--color-bg',
  '--color-surface',
  '--color-surface-2',
  '--color-surface-hover'
];
const FOREGROUNDS = [
  '--color-text',
  '--color-text-muted',
  '--color-text-subtle',
  '--color-accent',
  '--color-error-text',
  '--color-warning',
  '--color-success'
];

describe.each([
  ['dark', ':root {'],
  ['light', ":root[data-theme='light'] {"]
])('%s theme contrast', (_name, selector) => {
  const palette = tokenBlock(selector);

  it('reads every token from the stylesheet', () => {
    for (const name of [...SURFACES, ...FOREGROUNDS]) {
      expect(palette[name], `${name} missing`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('clears WCAG AA on every surface a label can land on', () => {
    const failures: string[] = [];
    for (const fg of FOREGROUNDS) {
      for (const bg of SURFACES) {
        const ratio = contrastRatio(palette[fg]!, palette[bg]!);
        if (ratio < 4.5) {
          failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps a label readable while its control is held down', () => {
    // pressed.css: only ever under the text and muted tones, for a moment,
    // and a visible step past the hover it follows.
    const pressed = palette['--color-surface-pressed']!;
    for (const fg of ['--color-text', '--color-text-muted']) {
      expect(contrastRatio(palette[fg]!, pressed), fg).toBeGreaterThanOrEqual(
        4.5
      );
    }
    expect(
      contrastRatio(pressed, palette['--color-surface-hover']!)
    ).toBeGreaterThanOrEqual(1.1);
  });

  it('keeps the focus ring visible against the surfaces it is drawn on', () => {
    // 2.4.11 wants the indicator to clear 3:1 against what it sits against.
    for (const bg of SURFACES) {
      expect(
        contrastRatio(palette['--color-accent']!, palette[bg]!)
      ).toBeGreaterThanOrEqual(3);
    }
  });
  it('keeps the History repair chip and the first-failure row legible on their warning tints', () => {
    // sidebar.css: the chip is --color-warning on a 13% warning mix of the
    // surface (its hover adds an edge, not a deeper tint, which the light
    // theme's warning would not clear); the first failure's row is a 9% mix
    // under its name and value.
    for (const [fg, weight] of [
      ['--color-warning', 0.13],
      ['--color-text', 0.09],
      ['--color-text-muted', 0.09]
    ] as const) {
      const tint = mix(
        palette['--color-warning']!,
        palette['--color-surface']!,
        weight
      );
      expect(
        contrastRatio(palette[fg]!, tint),
        `${fg} on ${weight * 100}% warning`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps numeric-entry and viewport labels legible on their actual surfaces', () => {
    expect(
      contrastRatio(
        palette['--color-text-muted']!,
        palette['--color-surface-2']!
      )
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(palette['--color-text-muted']!, palette['--color-surface']!)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(palette['--color-text']!, palette['--color-surface-2']!)
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(palette['--color-on-accent']!, palette['--color-accent']!)
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ['dark', ':root {'],
  ['light', ":root[data-theme='light'] {"]
])('%s stage', (_name, selector) => {
  // The stage re-themes with the chrome (lib/stagePalette.ts paints the
  // WebGL backdrop from these), and whatever is drawn straight on it — the
  // scale bar, the snap refusal — reads the stage ink, which must clear the
  // whole backdrop gradient.
  const palette = { ...tokenBlock(':root {'), ...tokenBlock(selector) };

  it('keeps the stage ink legible across the backdrop gradient', () => {
    for (const ground of [
      '--color-stage-top',
      '--color-viewport-bg',
      '--color-stage-bottom'
    ]) {
      expect(palette[ground], ground).toMatch(/^#[0-9a-f]{6}$/);
      expect(
        contrastRatio(palette['--color-stage-ink']!, palette[ground]!),
        ground
      ).toBeGreaterThanOrEqual(7);
      expect(
        contrastRatio(palette['--color-stage-ink-muted']!, palette[ground]!),
        ground
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('draws grid lines that separate from the stage', () => {
    for (const line of [
      '--color-stage-grid-minor',
      '--color-stage-grid-major'
    ]) {
      expect(
        contrastRatio(palette[line]!, palette['--color-viewport-bg']!),
        line
      ).toBeGreaterThanOrEqual(1.4);
    }
  });
});

describe.each([
  ['dark', ':root {'],
  ['light', ":root[data-theme='light'] {"]
])('%s selected fill', (_name, selector) => {
  // The selected fill is translucent, so the label is measured against the
  // fill laid over each surface a rail, the mode switch or a panel puts it
  // on.
  const block = tokens.slice(tokens.indexOf(selector));
  const palette = tokenBlock(selector);
  const fill =
    /--color-selected-fill:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(
      block
    );

  it('labels the selection at WCAG AA on every surface', () => {
    expect(fill).not.toBeNull();
    const [r, g, b, alpha] = fill!.slice(1).map(Number) as [
      number,
      number,
      number,
      number
    ];
    for (const surface of SURFACES) {
      const ground = palette[surface]!;
      const over = [r, g, b]
        .map((channel, index) => {
          const base = Number.parseInt(
            ground.slice(1 + index * 2, 3 + index * 2),
            16
          );
          return Math.round(channel * alpha + base * (1 - alpha))
            .toString(16)
            .padStart(2, '0');
        })
        .join('');
      expect(
        contrastRatio(palette['--color-selected-text']!, `#${over}`),
        surface
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('light theme coverage', () => {
  // A colour, shadow or stage value the light block forgets keeps its dark
  // value: a missing --shadow-3 would hang a 55% black shadow under every
  // light dialog, a missing --stage-shadow-opacity a dark slab under the
  // part. Only these are shared by both themes on purpose.
  const SHARED = new Set([
    // Composed from re-themed tokens, so they follow by themselves.
    '--color-surface-1',
    '--color-surface-raised',
    '--shadow-popover',
    // Destructive confirm, measured in both themes below.
    '--color-danger-fill',
    '--color-on-danger',
    // Viewport hues and HUD cards that keep their dark ground (U10).
    '--color-construction',
    '--color-handle-x',
    '--color-handle-y',
    '--color-handle-z',
    '--color-preselect',
    '--color-preview',
    '--color-select',
    '--color-viewport-border',
    '--color-viewport-text',
    '--color-viewport-text-muted',
    '--color-viewport-warning'
  ]);

  function names(selector: string): string[] {
    const start = tokens.indexOf(selector);
    const open = tokens.indexOf('{', start);
    const block = tokens
      .slice(open + 1, tokens.indexOf('}', open))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    return [
      ...block.matchAll(
        /(--(?:color|shadow|stage-shadow|thumbnail)-[\w-]+)\s*:/g
      )
    ].map((m) => m[1]!);
  }

  it('re-declares every themed colour, shadow and stage value for the light theme', () => {
    const light = new Set(names(":root[data-theme='light'] {"));
    expect(
      names(':root {').filter((name) => !SHARED.has(name) && !light.has(name))
    ).toEqual([]);
  });

  it('keeps the shared list to tokens the light theme really leaves alone', () => {
    const light = new Set(names(":root[data-theme='light'] {"));
    const regular = new Set(names(':root {'));
    expect(
      [...SHARED].filter((name) => light.has(name) || !regular.has(name))
    ).toEqual([]);
  });
});

describe('destructive confirm', () => {
  it('labels the danger fill at WCAG AA in both themes', () => {
    // Defined once on :root and not re-themed. White on the error red was
    // 3.8:1 on the delete-feature and cloud-deletion confirm buttons.
    const palette = tokenBlock(':root {');
    expect(palette['--color-on-danger']).toBeDefined();
    expect(
      contrastRatio(
        palette['--color-on-danger']!,
        palette['--color-danger-fill']!
      )
    ).toBeGreaterThanOrEqual(4.5);
    expect(tokenBlock(":root[data-theme='light'] {")).not.toHaveProperty(
      '--color-danger-fill'
    );
  });
});

/**
 * Every layout paints this one palette (U13 slice 1): the compact shell
 * re-declares shape and type only (compactTokens.test.ts), so the palette
 * the phone shipped is now the regular one, and its stricter checks hold
 * for every layout: dim text at 4.5:1, a quiet-to-loud order, the cut hue
 * and primary text on a selected row.
 */

function rgbaTokens(selector: string): Record<string, number[]> {
  const start = tokens.indexOf(selector);
  const open = tokens.indexOf('{', start);
  const block = tokens.slice(open + 1, tokens.indexOf('}', open));
  return Object.fromEntries(
    [
      ...block.matchAll(
        /(--[\w-]+):\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/g
      )
    ].map((m) => [m[1]!, m.slice(2, 6).map(Number)])
  );
}

/** An `rgba()` fill laid over an opaque ground. */
function over(fill: number[], ground: string): string {
  const [r, g, b, alpha] = fill as [number, number, number, number];
  return `#${[r, g, b]
    .map((value, index) => {
      const base = Number.parseInt(
        ground.slice(1 + index * 2, 3 + index * 2),
        16
      );
      return Math.round(value * alpha + base * (1 - alpha))
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
}

describe.each([
  ['dark', [':root {']],
  ['light', [':root {', ":root[data-theme='light'] {"]]
])('shared %s palette', (_name, selectors) => {
  // Later blocks win, as they do in the cascade.
  const palette = Object.fromEntries(
    selectors.flatMap((selector) => Object.entries(tokenBlock(selector)))
  );
  const fills = Object.fromEntries(
    selectors.flatMap((selector) => Object.entries(rgbaTokens(selector)))
  );
  const theme = tokenBlock(selectors.at(-1)!);

  it('declares every surface and text token it is measured on', () => {
    // The light checks must not quietly measure a dark value.
    for (const name of [
      ...SURFACES,
      ...FOREGROUNDS,
      '--color-text-dim',
      '--color-on-accent',
      '--color-selected-text',
      '--color-cut'
    ]) {
      expect(theme[name], `${name} not declared`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('labels an accent-tinted control at WCAG AA on every surface', () => {
    // About forty rules set an on or checked control as accent text on the
    // accent-dim fill (Settings' segmented choices, the rails' active
    // buttons, the plane chips), laid over whichever surface holds them.
    const dim = fills['--color-accent-dim'];
    expect(dim).toBeDefined();
    const failures: string[] = [];
    for (const surface of SURFACES) {
      const ratio = contrastRatio(
        palette['--color-accent']!,
        over(dim!, palette[surface]!)
      );
      if (ratio < 4.5) failures.push(`${surface}: ${ratio.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
  });

  it('clears WCAG AA for text on every surface', () => {
    // Dim is text here too (a suppressed History step's name and value), so
    // the palette holds it to 4.5:1, not the 3:1 of a mark.
    const failures: string[] = [];
    for (const fg of [...FOREGROUNDS, '--color-text-dim']) {
      for (const bg of SURFACES) {
        const ratio = contrastRatio(palette[fg]!, palette[bg]!);
        if (ratio < 4.5) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps dim quieter than muted, and muted quieter than text', () => {
    for (const bg of SURFACES) {
      const text = contrastRatio(palette['--color-text']!, palette[bg]!);
      const muted = contrastRatio(palette['--color-text-muted']!, palette[bg]!);
      const dim = contrastRatio(palette['--color-text-dim']!, palette[bg]!);
      expect(muted, bg).toBeLessThan(text);
      expect(dim, bg).toBeLessThan(muted);
    }
  });

  it('clears 3:1 for the focus ring, dim marks and the cut hue on every surface', () => {
    const failures: string[] = [];
    for (const fg of ['--color-accent', '--color-text-dim', '--color-cut']) {
      for (const bg of SURFACES) {
        const ratio = contrastRatio(palette[fg]!, palette[bg]!);
        if (ratio < 3) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('shows an off switch on every surface, and its knob on the track', () => {
    const failures: string[] = [];
    const track = theme['--color-switch-off'];
    expect(track, '--color-switch-off not declared').toBeDefined();
    for (const ground of SURFACES) {
      const ratio = contrastRatio(track!, palette[ground]!);
      if (ratio < 3) failures.push(`${ground}: ${ratio.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
  });

  it("draws a menu's chevron in the theme's own muted ink", () => {
    // A data URI cannot read a token, so the colour is repeated in it.
    const start = tokens.indexOf(selectors.at(-1)!);
    const block = tokens.slice(start, tokens.indexOf('\n}', start));
    expect(
      /--select-chevron:[^;]*?stroke='%23([0-9a-f]{6})'/.exec(block)?.[1]
    ).toBe(palette['--color-text-muted']!.slice(1));
  });

  it('labels the primary action and the tinted selection at WCAG AA', () => {
    expect(
      contrastRatio(palette['--color-on-accent']!, palette['--color-accent']!)
    ).toBeGreaterThanOrEqual(4.5);
    const fill = fills['--color-selected-fill'];
    expect(fill).toBeDefined();
    for (const surface of SURFACES) {
      expect(
        contrastRatio(
          palette['--color-selected-text']!,
          over(fill!, palette[surface]!)
        ),
        surface
      ).toBeGreaterThanOrEqual(4.5);
      // Primary text stays readable on a selected row too.
      expect(
        contrastRatio(palette['--color-text']!, over(fill!, palette[surface]!)),
        surface
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps what an on toggle holds legible on the accent', () => {
    // on-state.css, other on toggles: a log level's status dot sits on a
    // ring of the surface on its pressed chip, and a recommended joint
    // kind's badge inverts (the accent on the on-accent).
    const accent = palette['--color-accent']!;
    const on = palette['--color-on-accent']!;
    const surface = palette['--color-surface']!;
    const failures: string[] = [];
    const check = (label: string, ratio: number, floor: number) => {
      if (ratio < floor) failures.push(`${label}: ${ratio.toFixed(2)}`);
    };
    check('inverted badge', contrastRatio(accent, on), 4.5);
    check('dot ring on the accent', contrastRatio(surface, accent), 3);
    for (const dot of [
      '--color-success',
      '--color-accent',
      '--color-warning',
      '--color-error'
    ])
      check(`${dot} dot on its ring`, contrastRatio(palette[dot]!, surface), 3);
    expect(failures).toEqual([]);
  });

  it('keeps everything a selected list row holds legible on the accent', () => {
    // on-state.css: a selected row is the solid accent with on-accent text.
    const accent = palette['--color-accent']!;
    const on = palette['--color-on-accent']!;
    const surface = palette['--color-surface']!;
    const failures: string[] = [];
    const check = (label: string, ratio: number, floor: number) => {
      if (ratio < floor) failures.push(`${label}: ${ratio.toFixed(2)}`);
    };
    // Labels, and an on toggle inverted on the row (accent on on-accent).
    check('on-accent on the accent', contrastRatio(on, accent), 4.5);
    // A control's hover or open wash: 16% on-accent over the accent.
    check(
      'on-accent on the hover wash',
      contrastRatio(on, mix(on, accent, 0.16)),
      4.5
    );
    // Under the hover wash a quieter label takes the colour on-state.css
    // gives it there (the 80% mix read 3.5:1 light, 4.1:1 dark).
    // The colour of the last rule whose selector, read part by part, meets
    // a hovered hidden View-rail label in a chosen row as the markup has it.
    // The app's own colours, not the forced palette's.
    const hovered = rules(
      onState.slice(0, onState.indexOf('@media (forced-colors: active)'))
    )
      .filter(({ body }) => /(^|;)\s*color\s*:/.test(body))
      .filter(({ selector }) =>
        topLevel(selector).some((part) => {
          const match =
            /^:is\((.*)\):is\((.*)\)\s*:is\((.*)\):is\((.*)\)\s*:is\((.*)\)$/.exec(
              part
            );
          if (!match) return false;
          const [hosts, states, controls, open, labels] = match
            .slice(1)
            .map(topLevel);
          return (
            hosts!.includes('.view-mode-rail-row.selected') &&
            states!.includes('.hidden-body') &&
            controls!.includes('button') &&
            open!.includes(':hover') &&
            labels!.includes('.view-mode-rail-label')
          );
        })
      )
      .at(-1);
    // The last colour declaration is the one the browser uses.
    const used = [
      ...(hovered?.body ?? '').matchAll(/(?:^|;)\s*color:\s*([^;]+)/g)
    ]
      .at(-1)?.[1]
      ?.trim();
    check(
      'quiet label under the hover wash',
      used === 'var(--color-on-accent)'
        ? contrastRatio(on, mix(on, accent, 0.16))
        : contrastRatio(mix(on, accent, 0.8), mix(on, accent, 0.16)),
      4.5
    );
    // A step out of the build: the quieter on-accent.
    check(
      'quiet on-accent on the accent',
      contrastRatio(mix(on, accent, 0.8), accent),
      4.5
    );
    // A combined body's icon at 55% opacity is a mark.
    check(
      '55% on-accent icon on the accent',
      contrastRatio(mix(on, accent, 0.55), accent),
      3
    );
    // A warning or error mark's surface chip stands out from the row, and
    // its hue reads on the chip.
    check('surface chip on the accent', contrastRatio(surface, accent), 3);
    for (const fg of [
      '--color-warning',
      '--color-error-text',
      '--color-success',
      '--color-text-muted'
    ])
      check(`${fg} on its chip`, contrastRatio(palette[fg]!, surface), 4.5);
    check(
      '--color-error glyph on its chip',
      contrastRatio(palette['--color-error']!, surface),
      3
    );
    expect(failures).toEqual([]);
  });

  it('keeps the History repair chip and the first-failure row legible on their warning tints', () => {
    for (const [fg, weight] of [
      ['--color-warning', 0.13],
      ['--color-text', 0.09],
      ['--color-text-muted', 0.09]
    ] as const) {
      const tint = mix(
        palette['--color-warning']!,
        palette['--color-surface']!,
        weight
      );
      expect(
        contrastRatio(palette[fg]!, tint),
        `${fg} on ${weight * 100}% warning`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
