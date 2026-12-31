import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The compact panel sheet's density and the panel bar held landscape (the
 * owner's design review on a 440 × 956 pt phone, findings N8, N10 and N11):
 * sizes happy-dom cannot lay out. `test/e2e/compact-panel-density.spec.ts`
 * measures the same in a browser.
 */
const sheet = (file: string) =>
  readFileSync(join(resolve(__dirname), 'components', file), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
const css = sheet('compact-shell.css');
const surfaces = sheet('compact-surfaces.css');

/** The declarations of every rule whose selector list is exactly `selector`. */
function rules(source: string, selector: string): string[] {
  const found: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of source.matchAll(pattern)) {
    const selectors = match[1]!.trim().replace(/\s+/g, ' ');
    if (selectors === selector) found.push(match[2]!);
  }
  return found;
}

/** Every selector list (normalised) that the rule `declaration` sits in. */
function selectorsWith(source: string, declaration: RegExp): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (declaration.test(match[2]!)) {
      found.push(match[1]!.trim().replace(/\s+/g, ' '));
    }
  }
  return found;
}

/** The bodies of every `@media` block whose prelude is exactly `query`. */
function mediaBlocks(source: string, query: string): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(`@media ${query} {`, from);
    if (at < 0) return blocks;
    const open = source.indexOf('{', at);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
      if (source[index] === '{') depth += 1;
      if (source[index] === '}' && --depth === 0) {
        blocks.push(source.slice(open + 1, index));
        from = index;
        break;
      }
    }
  }
}

const sideSheet = mediaBlocks(
  css,
  '(orientation: landscape) and (max-height: 500px)'
).find((block) => /--compact-side-sheet-w:/.test(block));

describe('compact panel sheet density', () => {
  it('starts a sheet’s group titles on its own title’s left edge', () => {
    // They stood 4px left of it in one sheet and 4px right in another.
    for (const [source, selector] of [
      [css, '.compact-tool-group-title'],
      [surfaces, '.compact-sheet-group-title']
    ] as const)
      expect(rules(source, selector).join(), selector).toMatch(
        /padding:\s*0 var\(--compact-text-inset\)/
      );
  });

  it('sizes the disclosure chevron as a glyph, not a 44px target (N8)', () => {
    // The chevron is an icon inside the toggle; the toggle is the target.
    for (const selector of selectorsWith(
      css,
      /min-width:\s*var\(--compact-target\)/
    )) {
      expect(selector).not.toMatch(
        /(^|,\s*)\.compact-panel-list \.disclosure-chevron\b/
      );
    }
    const glyphs = selectorsWith(css, /width:\s*20px/).join('\n');
    expect(glyphs).toContain(
      '.compact-panel-list.is-objects .disclosure-chevron'
    );
    expect(glyphs).toContain(
      '.compact-panel-list.is-objects :is(.feature-icon, .row-visibility) svg'
    );
    expect(
      rules(css, '.compact-panel-list.is-objects .consumed-toggle').join('')
    ).toMatch(/font-size:\s*var\(--fs-sm\)/);
  });

  it('lets a step’s value give way before its name (N10)', () => {
    const value = rules(css, '.compact-row-value').join('');
    expect(value).toMatch(/flex:\s*1 1 0;/);
    expect(value).toMatch(/max-width:\s*max-content/);
    expect(rules(css, '.compact-row-text').join('')).toMatch(
      /flex:\s*0 1 auto;/
    );
  });
});

describe('compact Assemble page', () => {
  // motion-study.css sizes the player's buttons for a finger under a coarse
  // pointer only; the compact layout can be chosen with a mouse too, where
  // Loop stood at 26px beside a 44px Play.
  it('gives every button of the player the compact target', () => {
    const player = readFileSync(
      resolve(__dirname, '../components/assembly/AssemblyPlayer.tsx'),
      'utf8'
    );
    const buttons = [
      ...player.matchAll(/<button\b[^]*?className="([\w-]+)/g)
    ].map((match) => match[1]!);
    expect(buttons).toContain('assembly-player-loop');
    const targets = selectorsWith(
      css,
      /min-width:\s*var\(--compact-target\);\s*min-height:\s*var\(--compact-target\)/
    ).filter((selector) => selector.startsWith('.compact-assemble-page'));
    for (const name of buttons) {
      expect(targets.join('\n')).toMatch(new RegExp(`\\.${name}\\b(?!-)`));
    }
  });
});

describe('compact stage status', () => {
  // A size chip (at most three over the viewer's overlay layer) lay across
  // the words of a refusal: the only word on why a value went back.
  it('stands over the model’s own labels, under what floats on the stage', () => {
    const status =
      /\.workspace\.column-layout\s+:is\(\.workspace-toast, \.activity-lane\) \{([^{}]*top: var\(--compact-notice-top\);[^{}]*)\}/.exec(
        css
      );
    expect(status).not.toBeNull();
    expect(status![1]).toMatch(/z-index:\s*calc\(var\(--z-panel-float\) - 1\)/);
  });
});

describe('compact landscape (N11)', () => {
  it('keeps the panel bar to one 44px row', () => {
    expect(sideSheet).toBeDefined();
    expect(sideSheet).toMatch(/--compact-tabs-h:\s*var\(--compact-target\)/);
    expect(
      rules(sideSheet!, ".app-shell[data-shell='compact'] .compact-tab").join(
        ''
      )
    ).toMatch(/flex-direction:\s*row/);
  });

  // Review of #2712: at 360 × 320 with Comments in the bar each tab was
  // about 70px, and "Parameters" beside its icon ran past its button.
  it('never lets a panel’s name spill past its tab', () => {
    const label = rules(
      sideSheet!,
      ".app-shell[data-shell='compact'] .compact-tab-label"
    ).join('');
    expect(label).toMatch(/overflow:\s*hidden/);
    expect(label).toMatch(/text-overflow:\s*ellipsis/);
    expect(label).toMatch(/white-space:\s*nowrap/);
    expect(
      rules(sideSheet!, ".app-shell[data-shell='compact'] .compact-tab").join(
        ''
      )
    ).toMatch(/container:\s*compact-tab \/ inline-size/);
    const narrow =
      /@container compact-tab \(max-width: [\d.]+px\) \{([^{}]*\{[^{}]*\})\s*\}/.exec(
        sideSheet!
      );
    expect(narrow).not.toBeNull();
    expect(
      rules(
        narrow![1]!,
        ".app-shell[data-shell='compact'] .compact-tab-label"
      ).join('')
    ).toMatch(/display:\s*none/);
  });

  it('draws the phone’s 88px cube beside the side sheet', () => {
    expect(sideSheet).toMatch(/--cube-size:\s*88px/);
  });
});

// Safari's keyboard covers the page rather than shortening it, and the shell
// undoes the pan that would show what is under it (watchShellKeyboard): what
// is fixed to the screen's foot has to end at the keyboard itself.
describe('what is fixed to the screen over the on-screen keyboard', () => {
  const declared = (source: string, selector: string, property: string) =>
    new RegExp(`(?:^|;)\\s*${property}:([^;]*);`)
      .exec(rules(source, selector).join(''))?.[1]
      ?.replace(/\s+/g, ' ')
      .trim() ?? '';
  const foot = 'max(env(safe-area-inset-bottom), var(--keyboard-inset, 0px))';

  it('ends the search’s rows above it', () => {
    const shell = ".app-shell[data-shell='compact']";
    expect(
      declared(
        surfaces,
        `${shell} .command-bar.open .command-bar-float`,
        'inset'
      )
    ).toContain(` ${foot} `);
    expect(
      declared(
        surfaces,
        `${shell} .command-bar-lane:has(.command-bar.open)`,
        'padding'
      )
    ).toContain(` ${foot} `);
  });

  it('says a refused side count above the sheet, wherever that stands', () => {
    expect(
      declared(css, '.compact-sketch-types .sketch-type-sides-error', 'bottom')
    ).toBe(
      'calc( var(--shell-safe-bottom) + var(--keyboard-inset, 0px) + var(--compact-sheet-h, 0px) + var(--sp-2) )'
    );
  });
});

describe('compact All tools search', () => {
  it('scrolls away with the tools instead of pinning to the sheet', () => {
    const search = rules(css, '.compact-search');
    expect(search).toHaveLength(1);
    expect(search[0]).not.toMatch(/position\s*:\s*(sticky|fixed)/);
  });
});

/** The iPhone polish pass: fewer surfaces, one voice, accent for what is on. */
describe('compact polish', () => {
  const touch = readFileSync(
    join(resolve(__dirname), 'components', 'touch-workspace.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  it('shows a closed revision as its name and time, its actions once opened', () => {
    expect(
      rules(
        css,
        '.compact-panel-list .revision-row:not(.is-open) .revision-actions'
      ).join('')
    ).toMatch(/display:\s*none/);
    // Opened, nothing hides them: they are named in words (I82).
    expect(
      selectorsWith(css, /display:\s*none/).filter((selector) =>
        /\.revision-row\.is-open[^,]*\.revision-actions/.test(selector)
      )
    ).toEqual([]);
  });

  it('keeps a held row and the sheet it opens from selecting text, fields editable', () => {
    const held = rules(css, '.compact-row-face, .compact-action-sheet').join(
      ''
    );
    expect(held).toMatch(/-webkit-touch-callout:\s*none/);
    expect(held).toMatch(/-webkit-user-select:\s*none/);
    expect(held).toMatch(/(^|[^-])user-select:\s*none/);
    expect(
      rules(css, '.compact-row-face :is(input, textarea)').join('')
    ).toMatch(/-webkit-user-select:\s*text/);
  });

  it('draws a step’s value in the row’s type with even digits', () => {
    expect(rules(css, '.compact-row-value').join('')).toMatch(
      /font-variant-numeric:\s*tabular-nums/
    );
  });

  it('keeps the tool row and the panel bar one surface', () => {
    const tabs = rules(css, '.compact-tabs').join('');
    expect(tabs).toMatch(/background:\s*var\(--color-surface\)/);
    expect(tabs).not.toMatch(/border-top/);
  });

  it('draws the folded inspection palette as a quiet button, not accent', () => {
    const folded = rules(
      touch,
      '.inspect-palette.is-collapsed .inspect-palette-grip'
    ).join('');
    expect(folded).not.toMatch(/--color-accent/);
    expect(folded).not.toMatch(/background:/);
  });

  it('draws every Comments field at the no-zoom size on the phone', () => {
    for (const selector of [
      '.compact-panel-body .comment-composer textarea',
      '.compact-panel-body .comments-visitor-name input'
    ]) {
      const field = rules(css, selector).join('');
      expect(field, selector).toMatch(/font-size:\s*16px/);
      expect(field, selector).toMatch(/min-height:\s*var\(--compact-target\)/);
    }
  });

  it('leads every sheet with its title, the grip centred above', () => {
    expect(rules(css, '.compact-sheet-grip').join('')).toMatch(/left:\s*50%/);
    expect(rules(css, '.compact-sheet-title').join('')).toMatch(
      /font-size:\s*var\(--fs-lg\)/
    );
    // One head: only a page over another one makes room for Back.
    expect(css).not.toMatch(/\.compact-sheet-head\.is-top-level/);
    expect(rules(css, '.compact-sheet-head.has-back').join('')).toMatch(
      /grid-template-columns:\s*auto minmax\(0, 1fr\)/
    );
    // Close keeps a finger's 44px target around its 30px disc.
    const close = rules(css, '.compact-sheet-close').join('');
    expect(close).toMatch(/padding:\s*7px/);
    expect(close).toMatch(/background-clip:\s*content-box/);
  });
});
