import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Start screen layout rules the happy-dom suite cannot see by rendering: it
 * computes no layout and matches no media queries, so these read the
 * stylesheet for the declarations that fixed each defect (start screen
 * review, 8 Oct 2026).
 */
const css = readFileSync(
  join(resolve(__dirname, 'components'), 'start-screen.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first rule for exactly `selector`, at any depth. */
function rule(source: string, selector: string): string {
  const match = new RegExp(
    `(?:^|[}\\n])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`
  ).exec(source);
  if (!match) {
    throw new Error(`No rule for ${selector}`);
  }
  return match[1]!;
}

describe('start screen sync failures', () => {
  it('keeps every row, and its Retry, inside the list', () => {
    // An implicit auto column grew to the longest name's min-content, so the
    // list scrolled sideways and every Retry sat past its clip edge.
    expect(rule(css, '.start-sync-failures')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/
    );
  });
});

describe('start screen list names', () => {
  // F016 (production QA, 29 Oct 2026): fixed 170px and 160px Status and
  // Edited columns left the name 135px at a 1050px window, so parts that
  // differ only in their ends read as the same "QA-20261028-Profil…".
  it('lets the secondary columns give way to the name', () => {
    const columns = rule(
      css,
      '.start-tile-grid.is-list .start-tile-open'
    ).match(/grid-template-columns:\s*([^;]*);/)?.[1];
    expect(columns).toBeDefined();
    expect(columns).toMatch(/minmax\(0,\s*1fr\)/);
    expect(columns).not.toMatch(/\b170px\s+160px\b/);
    expect(columns!.match(/clamp\(/g)).toHaveLength(1);
    // Status is a column of its own only while a row has one to show.
    expect(columns).toContain('var(--start-list-status,)');
    expect(
      rule(css, '.start-body:has(.is-list .start-tile-flags:not(:empty))')
    ).toMatch(/--start-list-status:\s*clamp\(/);
  });

  it('gives the Size column back to the name on a narrower shelf', () => {
    const wide = rule(css, '.start-tile-grid.is-list .start-tile-open').match(
      /grid-template-columns:\s*([^;]*);/
    )?.[1];
    const block =
      /@container\s+start-section\s*\(max-width:\s*860px\)\s*\{([\s\S]*?\})\s*\}/.exec(
        css
      )?.[1];
    expect(block).toBeDefined();
    const narrow = /grid-template-columns:\s*([^;]*);/.exec(block!)?.[1];
    expect(narrow).toBeDefined();
    // One fixed column fewer, and the Size cells and heading leave with it.
    expect(narrow!.trim().split(/\s+(?![^(]*\))/)).toHaveLength(
      wide!.trim().split(/\s+(?![^(]*\))/).length - 1
    );
    expect(block).toMatch(
      /\.start-list-head \.start-list-head-size,\s*\.start-tile-grid\.is-list \.start-tile-size\s*\{[^}]*display:\s*none/
    );
  });

  it('wraps a long name to two lines instead of one clipped line', () => {
    const name = rule(css, '.start-tile-grid.is-list .start-tile-name');
    expect(name).toMatch(/-webkit-line-clamp:\s*2/);
    expect(name).toMatch(/white-space:\s*normal/);
    expect(name).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('gives a phone row the whole width for the name', () => {
    const block = /@media\s*\(max-width:\s*680px\)\s*\{([\s\S]*?\})\s*\}/.exec(
      css
    )?.[1];
    expect(block).toBeDefined();
    expect(rule(block!, '.start-tile-grid.is-list .start-tile-open')).toMatch(
      /grid-template-columns:\s*44px\s+minmax\(0,\s*1fr\);/
    );
  });
});

describe('start screen tile actions', () => {
  it('shows the tile actions where there is no hover to reveal them', () => {
    // On a phone the pin and ••• buttons stayed at opacity 0, and a tap on
    // the tile opened the part instead, so Archive and Trash were
    // unreachable.
    const block = /@media\s*\(hover:\s*none\)\s*\{([\s\S]*?\})\s*\}/.exec(
      css
    )?.[1];
    expect(block).toBeDefined();
    expect(rule(block!, '.start-tile-action')).toMatch(/opacity:\s*1/);
  });
});

describe('start screen shelf line and Settings', () => {
  // 29 Oct 2026: the shelf scrolled with its line, so cards slid under the
  // Settings button placed at the line's end.
  const slot = readFileSync(
    join(resolve(__dirname, 'components'), 'corner-slot.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  it('keeps the head separate from a bounded scrolling shelf', () => {
    // A sticky head bounced independently of page-anchored Settings on macOS.
    // The section now owns a fixed head row and a shrinkable scrolling body.
    expect(rule(css, '.start-stage')).toMatch(/grid-area:\s*body/);
    expect(rule(css, '.start-section')).toMatch(
      /grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)/
    );
    const body = rule(css, '.start-body');
    expect(body).toMatch(/min-height:\s*0/);
    expect(body).toMatch(/overflow-y:\s*auto/);
    expect(body).toMatch(/overflow-x:\s*hidden/);
    // Preview mounts must not undo wheel scrolling or reload restoration.
    expect(body).toMatch(/overflow-anchor:\s*none/);
  });

  it('ends Settings where the line and cards end, past any scrollbar', () => {
    // 29 Oct 2026: placed against the window, Settings sat on Firefox's
    // 15px shelf scrollbar and ran past the line's rule and the card grid.
    expect(rule(slot, '.corner-slot')).toMatch(
      /right:\s*calc\(var\(--island-gap\)\s*\+\s*var\(--corner-scrollbar-w/
    );
  });

  it('lets the last row scroll clear of the selection bar', () => {
    // 29 Oct 2026: the floating bar covered the shelf's last rows.
    expect(rule(css, '.start-screen.is-selecting .start-body')).toMatch(
      /padding-bottom:\s*calc\(/
    );
  });
});

describe('start screen column and shelf edge', () => {
  it('runs the column flush to the window edge, without an island gap', () => {
    // 31 Oct 2026: a 10px gap and a floating island framed the column.
    expect(rule(css, '.start-screen')).toMatch(
      /grid-template-columns:\s*var\(--start-column-w\)\s+minmax\(0,\s*1fr\)/
    );
    const panel = rule(css, '.start-screen::before');
    expect(panel).not.toMatch(/margin:/);
    expect(panel).not.toMatch(/border-radius:/);
    expect(panel).toMatch(/border-right:/);
  });

  it('fades cards out under the line once the shelf scrolls', () => {
    // 31 Oct 2026: cards were sliced off on a hard edge under the tabs.
    expect(
      rule(css, '.start-section[data-scrolled] .start-toolbar::after')
    ).toMatch(/opacity:\s*1/);
  });
});

describe('workspace reveal', () => {
  it('hides the loading workspace without taking it out of layout', () => {
    // 31 Oct 2026: `display: none` here left a new project's workspace
    // blank for good, since the ready state only restores visibility.
    for (const selector of [
      '.workspace-reveal',
      ".workspace-reveal[aria-hidden='true']"
    ]) {
      const declarations = rule(css, selector);
      expect(declarations).toMatch(/visibility:\s*hidden/);
      expect(declarations).not.toMatch(/display:\s*none/);
    }
  });
});

describe('start screen card names and flags', () => {
  // 5 Nov 2026 review: series names ("PRM-0401-2026-1…") were cut to one
  // line, so they read alike; a conflict and a failed save were a bare dot
  // told apart by colour alone.
  it('gives a card name two lines', () => {
    const name = rule(css, '.start-tile-name');
    expect(name).toMatch(/-webkit-line-clamp:\s*2/);
    expect(name).toMatch(/white-space:\s*normal/);
  });

  it('keeps the warning icon on a grid card that needs a decision', () => {
    expect(css).not.toMatch(
      /\.start-tile-grid:not\(\.is-list\)\s+\.start-tile-badge\.is-(?:conflict|sync-failed)\s+svg\s*\{[^}]*display:\s*none/
    );
    expect(
      rule(
        css,
        '.start-tile-grid:not(.is-list) .start-tile-badge.is-sync-failed'
      )
    ).not.toMatch(/width:\s*8px/);
  });
});

describe('start screen folder tab', () => {
  it('fills the tab in the folder edge colour, so it shows on the page', () => {
    // 14 Nov 2026: an outline in the card's own fill, 7px tall, all but
    // vanished; with the count chip gone it is what says "folder".
    const tab = rule(css, '.start-tile-folder::before');
    expect(tab).toMatch(/background:\s*var\(--start-folder-tab\)/);
    expect(tab).not.toMatch(/border:/);
    expect(Number(/height:\s*(\d+)px/.exec(tab)?.[1])).toBeGreaterThan(7);
    expect(rule(css, '.start-tile-folder')).toMatch(
      /--start-folder-tab:\s*var\(--color-border-strong\)/
    );
    expect(rule(css, '.start-tile-folder.is-drop-target')).toMatch(
      /--start-folder-tab:\s*var\(--color-accent\)/
    );
  });

  it('runs the tab straight into a square card corner, with a curved slope', () => {
    // 1 Dec 2026: the card's rounded top-left curved away under the tab and
    // left a notch, and the straight-cut slope read as jagged.
    expect(rule(css, '.start-tile-folder')).toMatch(
      /border-top-left-radius:\s*0;/
    );
    expect(rule(css, '.start-tile-folder .start-folder-thumb')).toMatch(
      /border-top-left-radius:\s*0;/
    );
    const tab = rule(css, '.start-tile-folder::before');
    expect(tab).toMatch(/mask-image:/);
    // A mask hides paint but still hit-tests: the clip-path keeps a drop in
    // the transparent corner beyond the slope from filing into the folder.
    expect(tab).toMatch(/clip-path:\s*polygon\(/);
    // Its corner turns vertical above the card: rounded by the card's full
    // radius, taller than the tab, it met the card edge in a notch.
    expect(tab).toMatch(
      /border-radius:\s*calc\(var\(--radius-lg\) \/ 2\) 0 0 0;/
    );
  });

  it('widens the tab over the 2px ring a drop target or focus draws', () => {
    // 1 Dec 2026: flush with the 1px border only, the 2px ring stepped out
    // below the tab's left side.
    const ring = Number(
      /box-shadow:\s*0 0 0 (\d+)px/.exec(
        rule(css, '.start-tile-project.is-drop-target')
      )?.[1]
    );
    const tab = rule(css, '.start-tile-folder::before');
    expect(tab).toMatch(/left:\s*calc\(-1px - var\(--start-folder-ring\)\)/);
    expect(tab).toMatch(/width:\s*calc\(40% \+ var\(--start-folder-ring\)\)/);
    expect(rule(css, '.start-tile-folder.is-drop-target')).toMatch(
      new RegExp(`--start-folder-ring:\\s*${ring}px`)
    );
    expect(
      rule(
        css,
        '.start-tile-folder:not(.is-selected):has(.start-tile-open:focus-visible)'
      )
    ).toMatch(new RegExp(`--start-folder-ring:\\s*${ring}px`));
  });
});

describe('start screen launch form', () => {
  it('marks the focused units inside the shared ring', () => {
    // 14 Nov 2026 review: tabbing from the name to the units kept the same
    // ring and only lost the caret.
    expect(
      rule(css, '.start-launch-field .start-field-units select:focus-visible')
    ).toMatch(/background-color:\s*var\(--color-surface-hover\)/);
  });

  it('packs New project and the name to the top of the launch row', () => {
    // 14 Nov 2026: on the first run the shelf spans the column's rows, and
    // its height opened gaps between New project and the name field.
    expect(rule(css, '.start-launch')).toMatch(/align-content:\s*start/);
    expect(rule(css, '.start-launch-form')).toMatch(/align-content:\s*start/);
  });
});

describe('start screen encryption mark', () => {
  it('draws the not-encrypted mark in the warning hue', () => {
    expect(rule(css, '.start-tile-mark.is-plaintext')).toMatch(
      /color:\s*var\(--color-warning\)/
    );
  });
});

describe('start screen shelf groups', () => {
  it('styles the Pinned and Projects labels as the column eyebrow', () => {
    // 5 Nov 2026: the groups were unlabelled, so a short Pinned row read as
    // a gap in the grid.
    const label = rule(css, '.start-group-label');
    expect(label).toMatch(/font-family:\s*var\(--font-ui\)/);
    // Case and tracking through the eyebrow tokens: sentence case since
    // U13 slice 1, like every eyebrow.
    expect(label).toMatch(/text-transform:\s*var\(--tt-eyebrow\)/);
    expect(label).toMatch(/letter-spacing:\s*var\(--ls-eyebrow\)/);
    // A negative bottom margin would put a folder's tab on the label.
    expect(label).toMatch(/margin:\s*0;/);
  });
});

describe('start screen shelf clip', () => {
  // 5 Nov 2026: the scroller clipped a first-row folder's tab, so a pinned
  // folder lost it, and the last column ran flush into the scrollbar.
  it('keeps a folder tab and focus rings inside the scroller', () => {
    const tab = rule(css, '.start-tile-folder::before');
    const tabHeight = Number(/height:\s*(\d+)px/.exec(tab)?.[1]);
    expect(tab).toMatch(new RegExp(`top:\\s*-${tabHeight}px`));
    const body = rule(css, '.start-body');
    const inset = Number(/--start-shelf-inset:\s*(\d+)px/.exec(body)?.[1]);
    const tabRoom = Number(
      /--start-folder-tab-room:\s*(\d+)px/.exec(body)?.[1]
    );
    // The tab, plus the 2px focus ring above the tile beside it.
    expect(tabRoom).toBeGreaterThanOrEqual(tabHeight + 2);
    expect(body).toMatch(/padding-top:\s*var\(--start-folder-tab-room\)/);
    expect(inset).toBeGreaterThanOrEqual(2);
    for (const side of ['right', 'left']) {
      expect(body).toMatch(
        new RegExp(`padding-${side}:\\s*var\\(--start-shelf-inset\\)`)
      );
    }
    // The left inset is cancelled so the cards keep the toolbar's line.
    expect(body).toMatch(
      /margin-left:\s*calc\(-1\s*\*\s*var\(--start-shelf-inset\)\)/
    );
  });
});

describe('start screen review follow-ups', () => {
  // 5 Nov 2026 review of the Projects page.
  it("clips a recovery copy's date before its time", () => {
    expect(rule(css, '.start-tile-meta time')).toMatch(
      /text-overflow:\s*ellipsis/
    );
    expect(rule(css, '.start-tile-clock')).toMatch(/flex:\s*none/);
  });

  it('does not dim a recovery copy as if it were disabled', () => {
    expect(css).not.toMatch(/\.is-recovery\s+\.start-tile-name\s*\{/);
  });

  it('draws the recovery-copies count as a chip, not accent text', () => {
    const chip = rule(css, '.start-tile-copies');
    expect(chip).toMatch(/border:/);
    expect(chip).not.toMatch(/color:\s*var\(--color-accent\)/);
  });

  it('keeps the Needs attention amber for a decision', () => {
    expect(
      rule(css, '.start-filter.is-attention.is-urgent .start-filter-count')
    ).toMatch(/color:\s*var\(--color-warning\)/);
    expect(css).not.toMatch(
      /\.start-filter\.is-attention\s+\.start-filter-count\s*\{/
    );
  });

  it("puts a folder's pin beside its count in the column", () => {
    expect(rule(css, '.start-folder-link-pin')).toMatch(/margin-left:\s*auto/);
  });
});

describe('start screen first-run polish', () => {
  // UI review, 12 Nov 2026, at 1440 x 900 with no projects.
  const demos = readFileSync(
    join(resolve(__dirname, 'components'), 'start-screen-demos.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  it("puts the demo cards on the shelf's own edges", () => {
    // The cards started 14px left of the Projects block and ended 8px right
    // of it: the island gap on both sides, where the shelf has the stage's
    // gutter on the left and its own inset inside the gap on the right.
    const stageLeft =
      /padding:\s*0\s+var\(--island-gap\)\s+0\s+(var\(--sp-\d\))/.exec(
        rule(css, '.start-stage')
      )?.[1];
    expect(stageLeft).toBeDefined();
    const inset = /--start-shelf-inset:\s*(\d+px)/.exec(
      rule(css, '.start-body')
    )?.[1];
    expect(inset).toBeDefined();
    const padding = /padding:\s*([^;]+);/.exec(
      rule(css, '.start-screen.is-fresh .start-learn')
    )?.[1];
    expect(padding?.replace(/\s+/g, ' ')).toBe(
      `var(--sp-4) calc(var(--island-gap) + ${inset}) var(--island-gap) ${stageLeft}`
    );
  });

  it('pins Open demo to the foot of every card', () => {
    // Scissors has no revision walk, so in a three-row grid its action sat
    // in the stretching middle row, mid-card.
    const card = rule(demos, '.demo-card');
    expect(card).toMatch(/display:\s*flex/);
    expect(card).toMatch(/flex-direction:\s*column/);
    expect(rule(demos, '.demo-card-cta')).toMatch(/margin-top:\s*auto/);
  });

  it('keeps a resting pin only where pinned and unpinned cards mix', () => {
    expect(
      rule(
        css,
        '.start-tile-grid:not(.is-all-pinned) .start-tile.is-pinned .start-tile-pin'
      )
    ).toMatch(/opacity:\s*1/);
    expect(css).not.toMatch(/^\.start-tile\.is-pinned \.start-tile-pin\s*\{/m);
  });
});

describe('start screen storage panel', () => {
  // PR review: below 901px the account card sits under the logo at the
  // page's top, and the panel rising from it opened 344px above the page.
  it('drops below the card in the one-column layout', () => {
    const narrow = [
      ...css.matchAll(
        /@media \(max-width: 900px\) \{\s*\.storage-panel \{([^}]*)\}/g
      )
    ].map((match) => match[1]!);
    expect(narrow).toHaveLength(1);
    expect(narrow[0]).toMatch(/top:\s*calc\(100% \+/);
    expect(narrow[0]).toMatch(/bottom:\s*auto/);
  });

  it('rises above the card beside the shelf', () => {
    expect(rule(css, '.storage-panel')).toMatch(/bottom:\s*calc\(100% \+/);
  });
});

describe('start screen folder navigation', () => {
  // 14 Nov 2026 recording: with a folder open, Projects kept its accent wash
  // beside the folder's, so two rows claimed to be the place shown.
  it('lights only the open folder beside the folder list', () => {
    expect(rule(css, '.start-shelf-tabs button.is-parent')).not.toMatch(
      /background/
    );
  });

  it('keeps Projects lit on the narrow strip, where no folder row shows', () => {
    const narrow = css
      .split(/@media\s*\(max-width:\s*900px\)/)
      .find((chunk) =>
        /\.start-folders-list\s*\{\s*display:\s*none/.test(chunk)
      );
    expect(narrow).toBeDefined();
    // The shared hover rules (here and in buttons.css) exclude only
    // .is-active and outrank a bare .is-parent, so hover keeps the wash at
    // the same weight as theirs.
    const lit =
      /(?:^|[}\n])\s*\.start-shelf-tabs button\.is-parent,\s*\.start-shelf-tabs button\.is-parent:hover:not\(\.is-active\)\s*\{([^}]*)\}/.exec(
        narrow!
      )?.[1];
    expect(lit).toBeDefined();
    expect(lit).toMatch(/background:\s*var\(--color-accent-dim\)/);
    expect(lit).toMatch(/box-shadow:\s*none/);
  });
});

describe('start screen keyboard focus', () => {
  const compact = readFileSync(
    join(resolve(__dirname, 'components'), 'compact-surfaces.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  it('rings a focused project tile with a 2px accent shadow', () => {
    // Its Open button sets outline: none, so this ring is the only mark.
    const ring = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (m) =>
        m[1]!.trim() ===
          '.start-tile-project:has(.start-tile-open:focus-visible)' &&
        /box-shadow:\s*0 0 0 2px var\(--color-accent\)/.test(m[2]!)
    );
    expect(ring).toHaveLength(1);
    expect(rule(css, '.start-tile-open:focus-visible')).toMatch(
      /outline:\s*none/
    );
  });

  it('keeps that ring on a phone shelf segment a card is dragged over', () => {
    // Archive and Trash light up under a dragged card with an inset edge;
    // an outline there took the place of the focused one's focus ring.
    const lit = [...compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
      m[1]!.includes('.is-drop-target')
    );
    expect(lit.length).toBeGreaterThan(0);
    for (const m of lit) {
      expect(m[2]!, m[1]!.trim()).not.toMatch(/outline/);
    }
  });

  it('marks a phone drop-target segment in a forced palette too', () => {
    // Forced colours drop the inset edge (a box-shadow); a frame drawn in
    // a system colour inside the segment marks it there instead, and
    // leaves the focus ring alone.
    const at = compact.indexOf('@media (forced-colors: active)');
    expect(at).toBeGreaterThan(-1);
    const forced = [
      ...compact.slice(at).matchAll(/([^{}]+)\{([^{}]*)\}/g)
    ].filter((m) => m[1]!.includes('.compact-segment.is-drop-target'));
    expect(
      forced.some(
        (m) => /border:[^;]*\bHighlight\b/.test(m[2]!) && !/outline/.test(m[2]!)
      )
    ).toBe(true);
  });

  it('keeps that ring while a phone row is hovered or pressed', () => {
    // The compact rows drop the hover lift's shadow, since a touch leaves
    // :hover standing; a rule that cleared every shadow on a hovered row
    // also wiped the focus ring, so a hovered row looked the same focused.
    const clearing = [...compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (m) =>
        m[1]!.includes('.start-tile-project') &&
        /:hover/.test(m[1]!) &&
        /box-shadow:\s*none/.test(m[2]!)
    );
    expect(clearing.length).toBeGreaterThan(0);
    for (const m of clearing) {
      expect(m[1]!.replace(/\s+/g, ''), m[1]!.trim()).toContain(
        ':not(:has(.start-tile-open:focus-visible))'
      );
    }
  });
});

describe('compact library head', () => {
  const compact = readFileSync(
    join(resolve(__dirname, 'components'), 'compact-surfaces.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');

  // 2 Dec 2026 recording: the name, search and shelves stayed pinned
  // together and held a third of a phone's screen over the cards.
  it('lets the name and search scroll away and pins only the shelves', () => {
    expect(rule(compact, '.compact-library-head')).not.toMatch(/position:/);
    const shelves = rule(compact, '.compact-library-shelves');
    expect(shelves).toMatch(/position:\s*sticky/);
    expect(shelves).toMatch(/top:\s*env\(safe-area-inset-top\)/);
    expect(shelves).toMatch(/background:\s*var\(--color-bg\)/);
    // The installed app's status bar keeps a ground the cards pass under.
    const scrim = rule(compact, '.compact-library-scrim');
    expect(scrim).toMatch(/position:\s*fixed/);
    expect(scrim).toMatch(/height:\s*env\(safe-area-inset-top\)/);
  });

  // Same recording: the details opened as a 300px popover that ran past
  // the page's end. On a phone they unfold in the page, full width.
  it('unfolds the storage details in the page, not as a popover', () => {
    const inline = rule(
      compact,
      ".start-screen[data-shell='compact'] .storage-panel.is-inline"
    );
    expect(inline).toMatch(/position:\s*static/);
    expect(inline).toMatch(/width:\s*auto/);
    expect(inline).toMatch(/max-height:\s*none/);
    // PR review: the popover's z-index: 20 still stacks a static grid item,
    // so in landscape the card rose over the pinned shelves and took taps.
    expect(inline).toMatch(/z-index:\s*auto/);
  });

  // Design review: the open shape keyed on the opener's state drew a card
  // cut open with nothing under it while the details' code loaded.
  it('draws the open card only once the details are there', () => {
    // (The details' fold is the card's lower half.)
    expect(compact).toMatch(
      /\.start-cloud:has\(> \.storage-fold\)\s*\.start-account \{[^}]*border-bottom-color:\s*transparent/
    );
    expect(compact).not.toMatch(
      /\.start-account\.is-open \{[^}]*border-bottom-color/
    );
  });

  // Design review: closing unmounted the details in a frame, and at the
  // page's end the readout jumped ~470px under the finger. The card folds
  // back into the readout instead, over the same span it unfolds.
  it('folds the details back into the readout instead of cutting them', () => {
    const fold = rule(
      compact,
      ".start-screen[data-shell='compact'] .storage-fold"
    );
    expect(fold).toMatch(/grid-template-rows:\s*1fr/);
    expect(fold).toMatch(/transition:\s*grid-template-rows var\(--dur-base\)/);
    expect(fold).toMatch(/animation:\s*oz-storage-unfold var\(--dur-base\)/);
    expect(
      rule(
        compact,
        ".start-screen[data-shell='compact'] .storage-fold.is-closing"
      )
    ).toMatch(/grid-template-rows:\s*0fr/);
    expect(
      rule(compact, ".start-screen[data-shell='compact'] .storage-fold-body")
    ).toMatch(/min-height:\s*0/);
  });

  // 4 Dec 2026 start page review: the order picker took its own row above
  // the first project. On a phone the toolbar's tools (search, order,
  // layout) are the head's and its ⋯ sheet's (StartScreen.compact.test),
  // so none of them is drawn in the shelf and their phone styles went with
  // them; the filters that remain keep to one line in landscape.
  it("leaves the shelf toolbar's tools to the head on a phone", () => {
    const wide = /@media \(min-width: 561px\) \{([\s\S]*?)\n\}/.exec(
      compact
    )?.[1];
    expect(wide).toBeDefined();
    expect(
      rule(wide!, ".start-screen[data-shell='compact'] .start-filters")
    ).toMatch(/flex:\s*1 1 auto/);
    expect(compact).not.toContain('.start-sort');
    expect(compact).not.toContain('.start-launch');
  });

  // Design review: the saved tone's green won over the chevron, so the
  // disclosure's glyph read as a status.
  it('keeps the readout tones off the disclosure chevron', () => {
    for (const tone of ['saved', 'warning', 'failed', 'busy']) {
      expect(css).toContain(
        `.start-account.is-${tone} .start-account-row > svg:not(.start-account-chevron)`
      );
    }
  });
});

describe('library notices', () => {
  const flat = css.replace(/\s+/g, ' ');

  it('stand in the safe area, over the selection bar at its measured height', () => {
    expect(rule(css, '.start-screen ~ .toast')).toMatch(
      /bottom:\s*calc\(env\(safe-area-inset-bottom\) \+ var\(--sp-4\)\)/
    );
    for (const selector of [
      '.start-screen.is-selecting ~ .toast',
      ".start-screen.is-selecting[data-shell='compact'] ~ .toast"
    ])
      expect(rule(css, selector)).toContain('var(--start-selection-bar-h');
  });

  it('are drawn a step larger than the stage’s, to be seen under a full shelf', () => {
    const card = rule(css, '.start-screen ~ .toast');
    expect(card).toMatch(/font-size:\s*var\(--fs-base\)/);
    expect(card).toMatch(/min-height:\s*40px/);
  });

  it('are as wide as their words, and wrap where the window is narrow', () => {
    // Held by its centre, a shrink-to-fit box stops at half the window.
    expect(rule(css, '.start-screen ~ .toast')).toMatch(/width:\s*max-content/);
    expect(flat).toMatch(
      /@media \(max-width: 900px\) \{ \.start-screen ~ \.toast \{[^}]*\} \.start-screen ~ \.toast \.oz-toast-message \{ white-space: normal; overflow-wrap: anywhere; \}/
    );
  });
});

describe('the examples column', () => {
  it('fades its last row only while there is more below', () => {
    // An iPad on its side cut the last example in half, with no sign that
    // the column scrolls.
    const column = rule(
      css,
      ".start-screen:not(.is-fresh, [data-shell='compact']) .start-learn"
    );
    expect(column).toMatch(/--learn-scroll:\s*scroll\(self block\)/);
    expect(column).toMatch(/animation-timeline:\s*var\(--learn-scroll\)/);
    // With no scroll there is no timeline, and this is the fade.
    expect(column).toMatch(/--start-learn-fade:\s*0px/);
  });
});

describe('Project properties counts', () => {
  it('go two by two up to the width four across need', () => {
    // At 507px (an iPad's narrow split view) "Parameters" was cut.
    const modals = readFileSync(
      join(resolve(__dirname, 'components'), 'modals.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(modals).toMatch(
      /@media \(max-width: 560px\) \{\s*\.project-properties-counts \{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/
    );
  });
});

describe('phone library cards', () => {
  it("keeps a card's name and date clear of its 44px ⋯ button", () => {
    // The regular card's 40px right edge let a long name run under the
    // phone's 44px button and its 4px margin (N16).
    const compact = readFileSync(
      join(resolve(__dirname, 'components'), 'compact-surfaces.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(
      rule(
        compact,
        ".start-screen[data-shell='compact'] .start-tile-menu-button"
      )
    ).toMatch(/margin:\s*0 4px 4px 0/);
    expect(
      rule(
        compact.replace(/\s+/g, ' '),
        ".start-screen[data-shell='compact'] .start-tile-grid:not(.is-list) .start-tile-body"
      )
    ).toMatch(
      /padding-right:\s*calc\(var\(--compact-target\) \+ 4px \+ var\(--sp-1\)\)/
    );
  });

  it('squares a preview only beside its swiped actions, at once', () => {
    // Squared at rest, held square by a delay, or squared on a card its clip
    // has let go of (dragged, renamed), the preview's corners showed wrong.
    const compact = readFileSync(
      join(resolve(__dirname, 'components'), 'compact-surfaces.css'),
      'utf8'
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ');
    const thumbs = [...compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
      m[1]!.trim().endsWith('.start-tile-thumb')
    );
    const squared = thumbs.filter((m) => /border-radius:\s*0;/.test(m[2]!));
    expect(squared.map((m) => m[1]!.trim())).toEqual([
      ".start-screen[data-shell='compact'] .start-tile-grid:not(.is-list) .start-tile-project:has(> .compact-swipe-actions):not( .is-dragging, :has(> .start-folder-rename-field) ) .start-tile-thumb"
    ]);
    expect(thumbs.filter((m) => /transition/.test(m[2]!))).toEqual([]);
  });
});
