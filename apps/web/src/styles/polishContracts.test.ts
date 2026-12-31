import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Layout rules the happy-dom suite cannot see by rendering: it computes no
 * layout, so these read the stylesheets for the declarations that fixed each
 * defect (UI polish pass, 4 Oct 2026).
 */
const components = resolve(__dirname, 'components');

function sheet(name: string): string {
  return readFileSync(join(components, name), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
}

/** The declarations of the first top-level rule for exactly `selector`. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) {
    throw new Error(`No rule for ${selector}`);
  }
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('start shelf grid', () => {
  it('stretches the tiles to fill their row, so no gutter is left beside the last column', () => {
    // A fixed 248px maximum left up to a tile's width of dead space beside
    // the grid (184px at a 1000px window), ragged against the search field.
    const columns = rule(sheet('start-screen.css'), '.start-tile-grid').match(
      /grid-template-columns:\s*([^;]+);/
    )?.[1];
    expect(columns).toMatch(/auto-fill/);
    expect(columns).toMatch(
      /minmax\(min\(100%, var\(--start-tile-min\)\), 1fr\)/
    );
  });

  it('lets no narrower rule pin the grid to a single full-width column', () => {
    // A phone rule forced `minmax(0, 1fr)`, doubling the tile at 560px.
    const css = sheet('start-screen.css');
    const overrides = css.match(/\.start-tile-grid\s*\{[^}]*\}/g) ?? [];
    expect(overrides).toHaveLength(1);
  });

  it('puts the part picture on a surface token, not the viewport stage', () => {
    const thumb = rule(sheet('start-screen.css'), '.start-tile-thumb');
    expect(thumb).toMatch(/background:\s*var\(--color-bg\)/);
    expect(thumb).not.toMatch(/--color-viewport-bg/);
  });
});

describe('chrome text floor', () => {
  it('sizes the File menu sublabels explicitly instead of inheriting "smaller"', () => {
    expect(rule(sheet('topbar.css'), '.topbar-menu-item small')).toMatch(
      /font-size:\s*var\(--fs-mini\)/
    );
  });
});

describe('the top bar and its File menu', () => {
  const topbar = sheet('topbar.css');

  it('keeps a drag across the bar from painting its labels, its fields aside', () => {
    expect(rule(topbar, '.topbar')).toMatch(/user-select:\s*none/);
    expect(rule(topbar, '.topbar :is(input, .topbar-menu-panel)')).toMatch(
      /user-select:\s*text/
    );
  });

  it('fades the last rows while there is more below', () => {
    // At 1280 × 720 the menu ended through the middle of a row. The named
    // timeline is what keeps the build from folding it into the shorthand.
    expect(topbar).toMatch(
      /\.file-menu > \.topbar-menu-panel::after \{[^}]*position:\s*sticky;[^}]*animation:\s*dialog-more linear both;\s*animation-timeline:\s*var\(--menu-scroll\)/
    );
  });

  it('says every mode’s name on an upright iPad', () => {
    // 760–879px showed five icons beside an empty half of bar. Later than the
    // three columns it changes, which quiet-stage.css sets.
    const css = sheet('quiet-stage.css');
    const at = css.indexOf('@media (min-width: 760px) and (max-width: 879px)');
    expect(at).toBeGreaterThan(-1);
    expect(sheet('view-mode.css')).not.toMatch(/max-width: 879px/);
  });
});

describe('the Tools drawer', () => {
  const css = sheet('quiet-stage.css');

  it('gives the pin its room on the name’s line, never the hint’s', () => {
    expect(css).toMatch(
      /@media \(hover: hover\) \{\s*\.command-tile-row:is\(\.is-pinned, :hover, :focus-within\) \.command-tile-name \{\s*padding-right:\s*22px/
    );
    // Out of the row's flow, so no row of either kind narrows its hint.
    expect(rule(css, '.command-tile-row .command-tile-pin')).toMatch(
      /position:\s*absolute/
    );
  });

  it('keeps the command rail in one column in every window', () => {
    // A short window once folded it into two and three; what does not fit
    // waits behind Tools now (useRailOverflow in CommandCard).
    expect(css).not.toContain('--tool-rail-columns');
    expect(css).not.toMatch(/div\.command-rail \{[^}]*grid-template-columns/);
  });
});

describe('keycaps', () => {
  it('never wraps inside a keycap on the Shortcuts page or in the overlay', () => {
    const page = rule(sheet('settings.css'), '.settings-control-keys kbd');
    const overlay = rule(sheet('modals.css'), '.shortcut-key-sequence kbd');
    for (const kbd of [page, overlay]) {
      expect(kbd).toMatch(/white-space:\s*nowrap/);
      expect(kbd).not.toMatch(/overflow-wrap:\s*anywhere/);
    }
  });

  it('aligns settings bindings and ends every reference row with its keys', () => {
    expect(rule(sheet('settings.css'), '.settings-control-group dl')).toMatch(
      /grid-template-columns:\s*max-content/
    );
    // The name keeps over half the row, whatever its keys need.
    expect(rule(sheet('modals.css'), '.shortcut-row')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+fit-content\(45%\)/
    );
  });
});

describe('the drawn sheet', () => {
  it('casts its shadow from the canvas, in screen pixels', () => {
    // On the paper it was cut to a straight line where the fitted sheet
    // meets the canvas, and scaled with the sheet's millimetres.
    const css = sheet('drawing.css');
    expect(rule(css, '.drawing-canvas')).toMatch(/filter:\s*drop-shadow\(/);
    expect(css).not.toMatch(/\.drawing-paper \{[^}]*filter/);
  });
});

describe('settings pages', () => {
  it('starts every page at one left edge, beside the sections', () => {
    const css = sheet('settings.css');
    expect(rule(css, '.settings-section')).toMatch(/margin:\s*0;/);
    // A wide page used to centre itself at its own width.
    expect(css).not.toMatch(/\.settings-section\.settings-section-wide\s*{/);
    expect(rule(css, '.settings-content')).toMatch(
      /scrollbar-gutter:\s*stable/
    );
  });
});

describe('theme switch', () => {
  it('turns transitions off while the palette changes', () => {
    expect(sheet('motion.css')).toMatch(
      /:root\[data-theme-switching\] \*[\s\S]*?transition:\s*none !important/
    );
  });

  it('never transitions every property', () => {
    for (const name of readdirSync(components)) {
      if (name.endsWith('.css')) {
        expect(sheet(name), name).not.toMatch(
          /transition(-property)?:\s*all\b/
        );
      }
    }
  });
});

describe('in-place Options panel sections', () => {
  it('hides a folded section, though its grid sets its own display', () => {
    // `.in-place-params-grid { display: grid }` beat the `hidden` attribute,
    // so a collapsed section (a gear's Tooth form) never folded shut.
    expect(
      rule(sheet('quiet-stage.css'), '.in-place-params-grid[hidden]')
    ).toMatch(/display:\s*none/);
  });
});
