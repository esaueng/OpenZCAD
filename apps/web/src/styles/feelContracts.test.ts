import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitTopLevel } from '../../build/expandIsSelectors';

/**
 * What every control does under a hand or a keyboard, whatever it looks like
 * at rest: its press, its focus ring, its size under a finger, and how it
 * reads in a contrast theme. happy-dom applies none of this CSS, so the
 * rules are read as text; test/e2e/touch-targets.spec.ts measures the ones a
 * browser has to lay out.
 */
const styles = resolve(__dirname);
const read = (path: string) =>
  readFileSync(join(styles, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const sheet = (name: string) => read(`components/${name}`);

/** Every rule as its selector list, its body and the at-rules around it. */
function rules(css: string) {
  const found: { selectors: string[]; body: string; media: string[] }[] = [];
  const open: string[] = [];
  let from = 0;
  for (let at = 0; at < css.length; at += 1) {
    if (css[at] === '{') {
      open.push(css.slice(from, at).replace(/\s+/g, ' ').trim());
      from = at + 1;
    } else if (css[at] === '}') {
      const selector = open.pop()!;
      if (!selector.startsWith('@')) {
        found.push({
          selectors: splitTopLevel(selector).map((part) => part.trim()),
          body: css.slice(from, at),
          media: [...open]
        });
      }
      from = at + 1;
    }
  }
  return found;
}

const app = read('app.css');
const order = (name: string) => app.indexOf(`./components/${name}`);

describe('a pressed control', () => {
  const pressed = sheet('pressed.css');

  it('is painted after every layout, so no resting look outranks it', () => {
    for (const earlier of [
      'buttons.css',
      'touch-targets.css',
      'compact-shell.css',
      'compact-surfaces.css',
      'touch-workspace.css',
      'on-state.css'
    ]) {
      expect(order('pressed.css'), earlier).toBeGreaterThan(order(earlier));
    }
  });

  it('answers in one fill, token-driven, at once and without moving', () => {
    const fill = rules(pressed).find(({ body }) =>
      body.includes('--color-surface-pressed')
    )!;
    expect(fill.body).toMatch(
      /background-color:\s*var\(\s*--pressed-fill,\s*var\(--color-surface-pressed\)\s*\) !important/
    );
    expect(fill.body).toMatch(/transition-duration:\s*0s/);
    expect(pressed).not.toMatch(/transform|translate|scale\(/);
  });

  it('reaches every kind of control the design review found silent', () => {
    for (const host of [
      '.rail-button',
      'button.command-rail',
      '.view-mode-button',
      '.mode-switch-option',
      '.context-menu-item',
      '.feature-row-main',
      '.icon-button',
      '.model-panel-action',
      '.compact-tab',
      '.compact-tray-button'
    ]) {
      expect(pressed, host).toMatch(
        new RegExp(`\\n\\s+${host.replace(/[.-]/g, '\\$&')},?\\n`)
      );
    }
  });

  it('is the only sheet that nudges or tints a press', () => {
    for (const name of [
      'motion.css',
      'topbar.css',
      'touch-workspace.css',
      'compact-surfaces.css'
    ]) {
      const own = rules(sheet(name)).filter(
        ({ selectors, body }) =>
          // The control itself: a grip inside one may answer in its own way.
          selectors.some((selector) => /:active\b\S*$/.test(selector)) &&
          /transform:\s*translateY\((?!0)|background(-color)?:/.test(body)
      );
      expect(
        own.map(({ selectors }) => selectors.join(', ')),
        name
      ).toEqual([]);
    }
  });
});

describe('the focus ring', () => {
  it('is drawn from the tokens for every control', () => {
    const tokens = read('../theme/tokens.css');
    const ring = rules(tokens).find(({ selectors }) =>
      selectors.includes('button:focus-visible')
    )!;
    expect(ring.body).toMatch(/outline:\s*var\(--focus-ring\)/);
    expect(ring.body).toMatch(
      /outline-offset:\s*var\(--focus-ring-inset,\s*var\(--focus-ring-offset\)\)/
    );
  });

  it('is drawn inside controls that fill a box that clips', () => {
    for (const [name, host] of [
      ['settings.css', '.settings-nav nav'],
      ['quiet-stage.css', '.model-panel-header'],
      ['quiet-stage.css', '.panel-column-foot']
    ] as const) {
      const body = rules(sheet(name)).find(
        ({ selectors, media }) =>
          media.length === 0 && selectors.length === 1 && selectors[0] === host
      )?.body;
      expect(body, host).toMatch(/--focus-ring-inset:\s*-2px/);
    }
  });

  it('takes the box around a bare field, not the field inside it', () => {
    const primitives = rules(sheet('primitives.css'));
    const box = primitives.find(
      ({ selectors }) =>
        selectors[0]!.includes('.object-filter') &&
        selectors[0]!.endsWith(':has(:is(input, select):focus)')
    )!;
    expect(box.body).toMatch(/border-color:\s*var\(--color-accent\)/);
    expect(box.body).toMatch(/box-shadow:\s*var\(--field-focus-ring\)/);
  });
});

describe('a finger on a tablet in the regular workspace', () => {
  const coarse = rules(sheet('touch-targets.css')).filter(({ media }) =>
    media.some((query) => query.includes('(pointer: coarse)'))
  );
  const declares = (host: string, declaration: RegExp) =>
    coarse.some(
      ({ selectors, body }) =>
        selectors.some((selector) => selector.includes(host)) &&
        declaration.test(body)
    );

  it.each([
    ['.primary', /min-height:\s*44px/],
    ['.secondary', /min-height:\s*44px/],
    ['.start-model-library', /min-height:\s*44px/],
    ['.context-menu-item', /min-height:\s*44px/],
    ['.motion-track-menu-item', /min-height:\s*44px/],
    ['.model-panel-header', /height:\s*44px/],
    ['.model-panel-action', /width:\s*44px/],
    ['button.model-panel-grip', /width:\s*44px/],
    ['.param-row', /min-height:\s*44px/],
    ['.row-more', /width:\s*44px/],
    ['.drawing-sheet-tab', /min-height:\s*44px/],
    ['.drawing-zoom-button', /width:\s*44px/],
    ['.sketch-relation', /width:\s*44px/],
    ['.modal-backdrop .icon-button', /width:\s*44px/],
    ['button.settings-nav-match', /min-height:\s*44px/],
    ['.configuration-pick', /width:\s*44px/]
  ])('gives %s its 44 px', (host, declaration) => {
    expect(declares(host, declaration)).toBe(true);
  });
});

describe('what only a hover used to show', () => {
  it.each([
    ['view-mode.css', '.view-mode-rail-action'],
    ['motion-study.css', '.assembly-study-action'],
    ['motion-study.css', '.motion-track-remove'],
    ['assistant.css', '.assistant-turn-time']
  ])('%s shows %s where nothing hovers', (name, host) => {
    const shown = rules(sheet(name)).find(
      ({ selectors, media }) =>
        media.includes('@media (hover: none)') && selectors.includes(host)
    );
    expect(shown?.body).toMatch(/opacity:\s*1/);
  });
});

describe('touch behaviour the browser would add', () => {
  const touch = rules(sheet('touch.css'));

  it('flashes nothing over a tap, on any screen', () => {
    expect(
      touch.some(
        ({ selectors, body }) =>
          selectors.includes('html') &&
          /-webkit-tap-highlight-color:\s*transparent/.test(body)
      )
    ).toBe(true);
  });

  it('selects no label under a hold, and leaves fields their typing', () => {
    const labels = touch.find(
      ({ selectors, body }) =>
        selectors.includes('button') && /user-select:\s*none/.test(body)
    )!;
    expect(labels.selectors).toEqual(
      expect.arrayContaining(['summary', "[role='menuitem']", '.topbar'])
    );
    const fields = touch.find(
      ({ selectors, body }) =>
        selectors.includes('textarea') &&
        /user-select:\s*(text|auto)/.test(body)
    );
    expect(fields?.selectors).toContain('input');
  });
});

describe('a contrast theme', () => {
  const forcedIn = (name: string) =>
    rules(sheet(name)).filter(({ media }) =>
      media.includes('@media (forced-colors: active)')
    );

  it('tells the shared switch on from off without the app’s fills', () => {
    const body = (selector: string) =>
      forcedIn('primitives.css').find(({ selectors }) =>
        selectors.includes(selector)
      )?.body ?? '';
    expect(body('.oz-switch::before')).toMatch(
      /border:\s*1px solid CanvasText/
    );
    const on = ".oz-switch:is(:checked, [aria-checked='true'])";
    expect(body(`${on}::before`)).toMatch(/background:\s*Highlight/);
    expect(body(`${on}::after`)).toMatch(/background:\s*HighlightText/);
    // A row that is itself the switch holds the state its track cannot see.
    const row = "[role='switch'][aria-checked='true'] > .oz-switch";
    expect(body(`${row}::before`)).toMatch(/background:\s*Highlight/);
    expect(body(`${row}::after`)).toMatch(/background:\s*HighlightText/);
  });
});

describe('a switch under the pointer', () => {
  it('keeps the colour of on where its row holds the state', () => {
    // Both name three classes or states, so the later of the two is drawn.
    const all = rules(sheet('primitives.css'));
    const hover = all.findIndex(
      ({ selectors, media }) =>
        media.includes('@media (hover: hover)') &&
        selectors.some((part) => part.startsWith('.oz-switch:hover'))
    );
    const on = all.findIndex(
      ({ selectors, media }) =>
        media.length === 0 &&
        selectors.includes(
          "[role='switch'][aria-checked='true'] > .oz-switch::before"
        )
    );
    expect(hover).toBeGreaterThan(-1);
    expect(on).toBeGreaterThan(hover);
  });
});
