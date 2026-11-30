import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every layout paints one palette (U13 slice 1): the softened colours,
 * shadows, weights and sentence-case eyebrows live on the regular :root and
 * its theme blocks, and a shell (`[data-shell='compact']`, later
 * `[data-shell='medium']`) re-declares only shape and type size. A shell
 * that re-declared a colour would paint a palette contrast.test.ts never
 * measures, and a shell token re-declared elsewhere would move the regular
 * workspace.
 */
const root = resolve(__dirname, '..');
const tokens = readFileSync(resolve(__dirname, './tokens.css'), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

const stylesheets = walk(root).map((path) => ({
  name: path.slice(root.length + 1),
  css: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
}));

/** Every innermost rule: the selector list and its declarations. */
function rules(css: string): { selector: string; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim(),
    body: m[2]!
  }));
}

/** A selector list split at its top-level commas, not those inside :not(). */
function selectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(selector.slice(start, index));
      start = index + 1;
    }
  }
  return [...parts, selector.slice(start)];
}

function declarations(selector: string, from = 0): Record<string, string> {
  const start = tokens.indexOf(selector, from);
  const open = tokens.indexOf('{', start);
  const block = tokens
    .slice(open + 1, tokens.indexOf('}', open))
    .replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [
      m[1]!,
      m[2]!.replace(/\s+/g, ' ').trim()
    ])
  );
}

const COMPACT = "[data-shell='compact'] {";
/** The shells a selector may name (U12 compact; U13 adds medium). */
const SHELL = /\[data-shell=(['"])(compact|medium)\1\]/;

describe('shell token scope', () => {
  it('scopes every selector that names the shell to a known shell', () => {
    const loose: string[] = [];
    for (const { name, css } of stylesheets) {
      for (const { selector } of rules(css)) {
        if (!selector.includes('data-shell')) continue;
        for (const part of selectorList(selector)) {
          if (!SHELL.test(part)) loose.push(`${name}: ${part.trim()}`);
        }
      }
    }
    expect(loose).toEqual([]);
  });

  it('keeps the shell blocks out of the regular :root blocks', () => {
    for (const selector of [
      ':root {',
      ":root[data-theme='light'] {",
      ":root[data-theme='system'] {"
    ]) {
      const start = tokens.indexOf(selector);
      const block = tokens.slice(start, tokens.indexOf('}', start));
      expect(block, selector).not.toContain('data-shell');
    }
    // The compact block follows the regular ones, so the regular light and
    // system lookups (systemTheme.test.ts, contrast.test.ts) find theirs.
    expect(tokens.indexOf(COMPACT)).toBeGreaterThan(
      tokens.indexOf(":root[data-theme='system'] {")
    );
  });

  it('declares every compact token only under a shell', () => {
    // Any rule outside a shell scope that re-declared one of these would
    // move the regular workspace.
    const compactTokens = new Set(Object.keys(declarations(COMPACT)));
    const outside: string[] = [];
    for (const { name, css } of stylesheets) {
      for (const { selector, body } of rules(css)) {
        if (selector.includes('data-shell')) continue;
        if (/^:root(\[data-theme='(light|system)'\])?$/.test(selector)) {
          continue;
        }
        for (const m of body.matchAll(/(--[\w-]+)\s*:/g)) {
          if (compactTokens.has(m[1]!)) {
            outside.push(`${name}: ${selector} ${m[1]}`);
          }
        }
      }
    }
    expect(outside).toEqual([]);
  });

  it('re-declares no colour, shadow, weight or eyebrow token on a shell', () => {
    // One palette for every layout: a shell changes shape and size only.
    const painted: string[] = [];
    for (const { name, css } of stylesheets) {
      for (const { selector, body } of rules(css)) {
        if (!SHELL.test(selector)) continue;
        for (const m of body.matchAll(
          /(--(?:color|shadow|border|fw|ls|tt)-[\w-]+)\s*:/g
        )) {
          painted.push(`${name}: ${selector} ${m[1]}`);
        }
      }
    }
    expect(painted).toEqual([]);
  });

  it('sets the shared radius, weight and eyebrow scale at desktop density', () => {
    const regular = declarations(':root {');
    expect(regular).toMatchObject({
      '--radius-sm': '6px',
      '--radius-md': '8px',
      '--radius-lg': '12px',
      '--radius-xl': '16px',
      // Desktop density keeps its type sizes.
      '--fs-mini': '12px',
      '--fs-xs': '12px',
      '--fs-sm': '13px',
      '--fs-base': '14px',
      '--fs-md': '15px',
      // Two weights in effect.
      '--fw-regular': '400',
      '--fw-medium': '600',
      '--fw-semibold': '600',
      '--fw-bold': '600',
      // Sentence case, no tracking.
      '--ls-eyebrow': '0',
      '--tt-eyebrow': 'none',
      '--ls-eyebrow-scale': '0'
    });
    // No later plain `:root` rule anywhere may re-declare them either.
    for (const { name, css } of stylesheets) {
      for (const { selector, body } of rules(css)) {
        if (selector !== ':root') continue;
        for (const m of body.matchAll(
          /(--(?:radius|fs|fw|ls|tt)-[\w-]+)\s*:\s*([^;]+);/g
        )) {
          if (m[1]! in regular) {
            expect(m[2]!.trim(), `${name}: ${m[1]}`).toBe(regular[m[1]!]);
          }
        }
      }
    }
    // A theme repaints; it never reshapes or resizes.
    for (const selector of [
      ":root[data-theme='light'] {",
      ":root[data-theme='system'] {"
    ]) {
      expect(
        Object.keys(declarations(selector)).filter((name) =>
          /^--(radius|fs|fw|ls|tt)-/.test(name)
        ),
        selector
      ).toEqual([]);
    }
  });

  it('rounds the compact shell a step further and sets its type larger', () => {
    expect(declarations(COMPACT)).toMatchObject({
      '--radius-sm': '8px',
      '--radius-md': '12px',
      '--radius-lg': '16px',
      '--radius-xl': '24px',
      '--fs-base': '17px',
      '--fs-sm': '15px',
      '--fs-xs': '13px',
      '--fs-mini': '13px'
    });
  });

  it('leaves viewport lookdev and construction colours to U10', () => {
    // No shell may touch them (the colour check above covers that); the
    // regular :root keeps owning them.
    const owned =
      /^--(color-(viewport|stage|cube|handle)-|color-(select|preselect|preview|construction|datum)$|stage-|thumbnail-)/;
    expect(
      Object.keys(declarations(COMPACT)).filter((name) => owned.test(name))
    ).toEqual([]);
    expect(
      Object.keys(declarations(':root {')).filter((name) => owned.test(name))
        .length
    ).toBeGreaterThan(0);
  });
});

describe('token reach', () => {
  // Literal radii and eyebrow capitals do not follow the tokens, so neither
  // the shared scale nor a shell's override would reach them.
  it('draws corners on the radius scale from the radius tokens', () => {
    // A whole-value literal equal to a token's regular or compact value, or
    // to the old near-square scale. Mixed corners (the comment bubbles'
    // tails) stay as they are.
    const literal = stylesheets.flatMap(({ name, css }) =>
      [...css.matchAll(/border-radius:\s*([^;]+);/g)]
        .filter((m) => /^(2|3|4|6|8|12|16|24)px$/.test(m[1]!.trim()))
        .map((m) => `${name}: ${m[1]}`)
    );
    expect(literal).toEqual([]);
  });

  it('draws no outline or dashed boundary from the melted selection edge', () => {
    // --color-accent-border melts into the selected fill (about 1.2:1 on
    // the light surfaces), so a focus ring, a drop target or an empty slot
    // drawn from it all but vanishes; those draw from --color-accent. The
    // dash may be set in a different declaration from the colour.
    const faint = stylesheets.flatMap(({ name, css }) =>
      rules(css).flatMap(({ selector, body }) => {
        const drawn = [
          ...body.matchAll(/(border[\w-]*|outline[\w-]*)\s*:\s*([^;]+);/g)
        ].filter((m) => m[2]!.includes('var(--color-accent-border)'));
        const dashed = /\b(dashed|dotted)\b/.test(body);
        return drawn
          .filter((m) => dashed || m[1]!.startsWith('outline'))
          .map((m) => `${name}: ${selector.replace(/\s+/g, ' ')} ${m[1]}`);
      })
    );
    expect(faint).toEqual([]);
  });

  // Focus states that also draw the melted edge but carry a ring of their
  // own, with the reason.
  const FOCUS_RING_ELSEWHERE: Record<string, string> = {
    '.demo-card:focus-visible': 'keeps the global 2px accent outline',
    // Not on a picked tile: a picked list row is the solid accent, and
    // on-state.css rings it inside in the on-accent.
    '.start-tile-project:not(.is-selected):has(.start-tile-open:focus-visible)':
      'draws a 2px accent box-shadow in the rule after it, which the compact hover rule keeps (startScreenContracts.test.ts)'
  };

  it('marks keyboard focus with more than the melted selection edge', () => {
    // A field whose focus shows only as a border drawn from it reads about
    // 1.2:1 against its idle border, also when the rule shares the border
    // with :hover.
    const seen = new Set<string>();
    const faint = stylesheets.flatMap(({ name, css }) =>
      rules(css)
        .filter(({ body }) =>
          /(border[\w-]*|outline[\w-]*)\s*:[^;]*var\(--color-accent-border\)/.test(
            body
          )
        )
        .flatMap(({ selector }) =>
          selectorList(selector)
            .map((part) => part.replace(/\s+/g, ' ').trim())
            .filter((part) => part.includes(':focus'))
            .filter((part) => {
              if (part in FOCUS_RING_ELSEWHERE) {
                seen.add(part);
                return false;
              }
              return true;
            })
            .map((part) => `${name}: ${part}`)
        )
    );
    expect(faint).toEqual([]);
    // An allowance that no longer matches is stale.
    expect(
      Object.keys(FOCUS_RING_ELSEWHERE).filter((part) => !seen.has(part))
    ).toEqual([]);
  });

  it('sets tracked capitals through the eyebrow tokens', () => {
    // Headers are sentence case (U13): any capitals or capitalised words
    // set by CSS, start screen included, go through --tt-eyebrow and
    // --ls-eyebrow, so the layouts cannot drift apart. What is left is set
    // in capitals for its content, with the reason, or makes a sentence
    // start with one.
    const ALLOWED: Record<string, string> = {
      'color-picker.css: .color-picker-hex': 'a hex value',
      'topbar.css: .channel-tag': 'the Dev build tag',
      'modals.css: .sharing-avatar': "a member's initials",
      'view-mode.css: .measurement-quality, .measurement-status':
        'a status tag on a reading (its words come lower case from the model)',
      'viewer.css: .topology-pick-list-row small':
        'a face, edge or vertex tag, lower case in the model',
      "compact-surfaces.css: .start-screen[data-shell='compact'] .start-learn-head .start-section-note::first-letter":
        'starts a sentence with a capital',
      'direct-manipulation.css: .sketch-entity-editor header > div > strong::first-letter':
        "starts the entity's kind with a capital"
    };
    const seen = new Set<string>();
    const literal = stylesheets.flatMap(({ name, css }) =>
      rules(css)
        .filter(({ body }) => {
          const transform = /text-transform:\s*([^;]+)/.exec(body)?.[1];
          return (
            (transform !== undefined &&
              /uppercase|capitalize/.test(transform)) ||
            /font-variant(-caps)?:[^;]*small-caps/.test(body)
          );
        })
        .map(
          ({ selector }) =>
            `${name.replace(/^styles\/components\//, '')}: ${selector.replace(/\s+/g, ' ')}`
        )
        .filter((entry) => {
          if (entry in ALLOWED) {
            seen.add(entry);
            return false;
          }
          return true;
        })
    );
    expect(literal).toEqual([]);
    expect(Object.keys(ALLOWED).filter((entry) => !seen.has(entry))).toEqual(
      []
    );
  });

  it('lifts a surface with the elevation tokens', () => {
    // A literal shadow ignores the light theme's softer elevation (U13
    // slice 1): the chrome's cards, popovers, flyouts and toasts lift with
    // --shadow-1, -2, -3 or -popover. Left: what stands on the stage over
    // the model, dark in both themes, whose shadow parts it from geometry,
    // and a switch's thumb.
    const STAGE =
      'a chip or HUD on the stage, over the model, in the stage colours of both themes';
    const ALLOWED: Record<string, string> = {
      'comments.css: .comment-pin': STAGE,
      'direct-manipulation.css: .handle-value-chip': STAGE,
      "direct-manipulation.css: .handle-value-chip[data-state='warning']":
        STAGE,
      "direct-manipulation.css: .handle-value-chip[data-variant='line'], .handle-label-chip[data-variant='line']":
        STAGE,
      'direct-manipulation.css: .handle-label-chip': STAGE,
      'direct-manipulation.css: .touch-loupe': STAGE,
      'direct-manipulation.css: .axis-pick-label': STAGE,
      'pmi.css: .pmi-label-frame': STAGE,
      'viewer.css: .selection-callout.direct-edit-callout': STAGE,
      'viewer.css: .selection-callout.measurement-callout': STAGE,
      'viewer.css: .selection-callout.measurement-callout.selected': STAGE,
      'viewer.css: .direct-edit-hud': STAGE,
      'viewer.css: .move-gizmo-hud': STAGE,
      'viewer.css: .move-gizmo-hud.is-active': STAGE,
      'workspace-column.css: .workspace.column-layout .sketch-dim-label': STAGE,
      "workspace-column.css: .workspace.column-layout .sketch-dim-label[data-editing='true']":
        STAGE,
      'settings.css: .settings-toggle span::after': "a switch's thumb"
    };
    const seen = new Set<string>();
    const literal = stylesheets.flatMap(({ name, css }) =>
      rules(css)
        .filter(({ body }) =>
          [...body.matchAll(/box-shadow:\s*([^;]+)/g)].some((m) =>
            // A shadow with a blur, outside a token's fallback.
            m[1]!
              .replace(/var\([^()]*(\([^()]*\)[^()]*)*\)/g, '')
              .split(/,(?![^(]*\))/)
              .some(
                (layer) =>
                  /^\s*(inset\s+)?-?[\d.]+(px)?\s+-?[\d.]+(px)?\s+[1-9][\d.]*px/.test(
                    layer
                  ) &&
                  // Black: an elevation, not an accent glow or a ring.
                  /rgba?\(\s*0[\s,]+0[\s,]+0\b/.test(layer)
              )
          )
        )
        .map(
          ({ selector }) =>
            `${name.replace(/^styles\/components\//, '')}: ${selector.replace(/\s+/g, ' ')}`
        )
        .filter((entry) => {
          if (entry in ALLOWED) {
            seen.add(entry);
            return false;
          }
          return true;
        })
    );
    expect(literal).toEqual([]);
    expect(Object.keys(ALLOWED).filter((entry) => !seen.has(entry))).toEqual(
      []
    );
  });

  it('separates a lifted surface by tone and shadow, not a hard edge', () => {
    // A card, popover, menu or dialog that lifts with an elevation token
    // keeps the hairline (--border-thin), as the islands do; the strong
    // edge is a control's (a field, a pressed button, a hover).
    const ALLOWED: Record<string, string> = {
      "viewer.css: .rail-section-plane[aria-pressed='true']":
        'a pressed control, not a surface'
    };
    const seen = new Set<string>();
    const lifts = /box-shadow:[^;]*var\(--shadow-(1|2|3|popover)\)/;
    const strong =
      /border(-(top|right|bottom|left))?(-color)?:\s*[^;]*(--border-strong|--color-border-strong)/;
    // A surface lifted in one rule and given a strong edge in another (the
    // detached command list's bottom edge in a container query) counts too.
    const lifted = new Set(
      stylesheets.flatMap(({ css }) =>
        rules(css)
          .filter(({ body }) => lifts.test(body))
          .flatMap(({ selector }) =>
            selectorList(selector).map((part) =>
              part.replace(/\s+/g, ' ').trim()
            )
          )
      )
    );
    const hard = stylesheets.flatMap(({ name, css }) =>
      rules(css)
        .filter(
          ({ selector, body }) =>
            strong.test(body) &&
            (lifts.test(body) ||
              selectorList(selector).some((part) =>
                lifted.has(part.replace(/\s+/g, ' ').trim())
              )) &&
            !/:hover|:focus|:active|\[open\]|is-dragging/.test(selector)
        )
        .map(
          ({ selector }) =>
            `${name.replace(/^styles\/components\//, '')}: ${selector.replace(/\s+/g, ' ')}`
        )
        .filter((entry) => {
          if (entry in ALLOWED) {
            seen.add(entry);
            return false;
          }
          return true;
        })
    );
    expect(hard).toEqual([]);
    expect(Object.keys(ALLOWED).filter((entry) => !seen.has(entry))).toEqual(
      []
    );
  });

  it('rounds every corner from the radius tokens or as a mark', () => {
    // Beyond the token values above: any whole-value length but a 1px mark
    // or a pill. The phone's own literals wait for its pass.
    const ALLOWED: Record<string, string> = {
      'compact-shell.css: 11px': 'the phone pass',
      'compact-shell.css: 22px': 'the phone pass',
      'tokens.css: 5px':
        "the scrollbar thumb, rounded to half its track's width"
    };
    const literal = stylesheets.flatMap(({ name, css }) =>
      [...css.matchAll(/border-radius:\s*([^;]+);/g)]
        .map((m) => m[1]!.trim())
        .filter(
          (value) =>
            /^\d+(\.\d+)?px$/.test(value) && !/^(1|999|9999)px$/.test(value)
        )
        .map(
          (value) =>
            `${name.replace(/^(styles\/components|theme)\//, '')}: ${value}`
        )
        .filter((entry) => !(entry in ALLOWED))
    );
    expect(literal).toEqual([]);
  });
});
