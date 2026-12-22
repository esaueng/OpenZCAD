import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The right edge of the stage in short windows: the instrument rail, the
 * orientation cube under it and the status row beside the cube. happy-dom
 * computes no layout, so these read the declarations that keep each one
 * clickable (viewer chrome review, 8 Oct 2026). The live layouts are covered
 * by the e2e reach specs; this pins the rules they depend on.
 */
const components = resolve(__dirname, 'components');

function sheet(name: string): string {
  return readFileSync(join(components, name), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
}

/** The body of the block that opens right after `at`, braces balanced. */
function blockAfter(css: string, at: number): string {
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, index);
    }
  }
  throw new Error('Unbalanced block');
}

/** Every top-level (or in-block) rule whose selector list is exactly this. */
function rules(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`,
    'g'
  );
  return Array.from(css.matchAll(pattern), (match) => match[1]!);
}

function media(css: string, query: string): string {
  const at = css.indexOf(`@media ${query}`);
  if (at < 0) {
    throw new Error(`No @media ${query}`);
  }
  return blockAfter(css, at);
}

const CUBE =
  '.workspace.column-layout .viewer-rail-stack,\n  .workspace.column-layout .viewer-area.has-inspector .viewer-rail-stack';

describe('the instrument rail over the cube', () => {
  const css = sheet('quiet-stage.css');

  it('lets only its islands take the pointer, never the box around them', () => {
    // Side by side at 540px and shorter, the box's empty corner under the
    // Model panels island sat on the cube and swallowed every facet's click.
    expect(rules(css, '.instrument-rail').join('\n')).toMatch(
      /pointer-events:\s*none/
    );
    expect(rules(css, '.instrument-rail > *').join('\n')).toMatch(
      /pointer-events:\s*auto/
    );
  });

  it('lifts off the bottom-right corner instead of staying centred on it', () => {
    const rail = rules(css, '.workspace.column-layout .instrument-rail')[0]!;
    expect(rail).toMatch(/--rail-band-room:[^;]*var\(--stage-corner-h\)/);
    // Centred while it fits (-50%), lifted past that, never above the top
    // islands (the max() clamp on the stage's top) or the sketch readout
    // that stands over the rail's head.
    expect(rail).toMatch(
      /transform:\s*translateY\(\s*max\(\s*calc\(\s*\(var\(--stage-top\)[^;]*var\(--rail-head, 0px\)[\s\S]*min\(-50%,\s*calc\(var\(--rail-band-room\) - 100%\)\)/
    );
  });

  it('steps the cube left past the rail where even the lifted rail reaches it', () => {
    const block = media(
      css,
      '(max-width: 960px) and (max-height: 657px),\n  (max-width: 520px) and (max-height: 703px)'
    );
    expect(block).toContain(CUBE);
    expect(block).toMatch(/right:\s*var\(--lane-end\)/);
  });

  it('stands the cube above the status row wherever the row runs under it', () => {
    // On a phone the row spans the width; the toast took the bottom facet.
    const phone = media(css, '(max-width: 520px)');
    expect(phone).toMatch(/--stage-corner-h:[^;]*var\(--status-row-h\)/);
    const phoneCube = phone.slice(phone.indexOf(CUBE));
    expect(phoneCube).toMatch(/bottom:[^;]*var\(--status-row-h\)/);
    // And above a pick's guidance card, which the row itself stands on
    // there: four lines of it covered all but the cube's top facet.
    expect(phoneCube).toMatch(
      /bottom:[^;]*var\(--workspace-guidance-h, 0px\)[^;]*var\(--status-row-h\)/
    );
    // On an iPad held upright the card hid all but the cube's top edge.
    const narrow = media(css, '(min-width: 521px) and (max-width: 960px)');
    expect(narrow).toMatch(/--stage-corner-h:[^;]*var\(--status-row-h\)/);
    expect(narrow.slice(narrow.indexOf(CUBE))).toMatch(
      /bottom:[^;]*var\(--workspace-guidance-h, 0px\)[^;]*var\(--status-row-h\)/
    );
  });
});

describe('the first-run tour', () => {
  it('outlines its target inside the edge, where no overflow clips it', () => {
    // The tool rail is exactly as large as its scrollers; an outline drawn
    // outside it was clipped away.
    expect(rules(sheet('tour.css'), '.tour-target').join('\n')).toMatch(
      /outline-offset:\s*-\d/
    );
  });
});

describe('the notice lane keeps the search bar’s centre', () => {
  it('hands a narrow Sketch’s and Draw’s centred bar to the Undo toast', () => {
    // Both draw the bar across the stage on a phone (island gap to island
    // gap); the Undo toast read the ordinary lanes and stood 53px right of
    // it in a 390 × 844 sketch (re-check on #2605).
    const stage = sheet('quiet-stage.css');
    for (const selector of [
      '.workspace.column-layout:has(.sketch-rail) .viewer-area .toast',
      '.workspace:has(.drawing-workspace) .viewer-area .toast'
    ]) {
      const body = rules(stage, selector).join('\n');
      expect(body, selector).toMatch(
        /--notice-bar-start:\s*var\(--island-gap\)/
      );
      expect(body, selector).toMatch(/--notice-bar-end:\s*var\(--island-gap\)/);
    }
  });

  it('scopes the centring to the stage, leaving the compact sheet’s Undo its own place', () => {
    // Read from outside the stage, the lanes cut the compact workspace's
    // Undo to 16px over a half sheet held landscape (re-check on #2605).
    const stage = sheet('quiet-stage.css');
    expect(stage).toMatch(
      /\.viewer-area :is\(\.workspace-toast, \.activity-lane, \.toast\) \{[^}]*--notice-left:/
    );
    expect(stage).not.toMatch(/(^|[}\s])\.toast \{[^}]*--notice-left:/);
  });
});

describe('the instrument rail island', () => {
  it('draws the hairline before the panels rail whatever stands between', () => {
    // While sketching the relations sit between the viewer bar and the
    // panels' buttons in the markup, so an adjacent-sibling `+` never
    // matched and the merged rail lost its divider.
    const css = sheet('quiet-stage.css');
    expect(
      rules(css, '.instrument-rail > .viewer-rail ~ .viewer-rail').join('\n')
    ).toMatch(/border-top:/);
    expect(css).not.toMatch(/\.viewer-rail\s*\+\s*\.viewer-rail/);
  });
});

describe('menus over the passive overlays (F013)', () => {
  const css = sheet('quiet-stage.css');

  it('stands the point-relations menu over the Panels hidden pill', () => {
    // Both are absolute children of the instrument rail, and the pill comes
    // later: at one level it covered the menu's Disconnect row.
    const menu = rules(css, '.sketch-point-relations').join('\n');
    expect(menu).toMatch(/position:\s*absolute/);
    expect(Number(menu.match(/z-index:\s*(\d+)/)?.[1])).toBeGreaterThan(0);
    expect(
      rules(css, '.instrument-rail > .panels-hidden-pill').join('\n')
    ).not.toMatch(/z-index/);
  });

  it('stands the first-run tour aside while a command shows its options', () => {
    expect(
      rules(
        css,
        '.viewer-area:has(.in-place-command-options[open]) .workspace-tour'
      ).join('\n')
    ).toMatch(/visibility:\s*hidden/);
  });

  it('stands the first-run tour aside while the exact-entry keypad is up', () => {
    // Its card covered the keypad's lower keys on an iPad's first Extrude.
    expect(
      rules(css, '.viewer-area:has(.numeric-keypad) .workspace-tour').join('\n')
    ).toMatch(/visibility:\s*hidden/);
  });
});

describe('the exact-entry keypad on a short stage', () => {
  it('stands over a command card in the right lane', () => {
    // The preview check on #2451: at an iPad's keyboard height the Extrude
    // card (z-panel-float + 8) covered the keypad's Apply.
    const keypad = rules(sheet('edit-control.css'), '.numeric-keypad').join(
      '\n'
    );
    const lane = rules(
      sheet('quiet-stage.css'),
      '.stage-right:has(> :is(.command-float, .inspector-float))'
    ).join('\n');
    const offset = (css: string) =>
      Number(
        /z-index:\s*calc\(var\(--z-panel-float\) \+ (\d+)\)/.exec(css)?.[1]
      );
    expect(offset(keypad)).toBeGreaterThan(offset(lane));
  });
});

describe('a refusal in the command strip (F014)', () => {
  const css = sheet('quiet-stage.css');

  it('wraps to three lines rather than clipping its recovery', () => {
    const refused = rules(
      css,
      '.in-place-command.refused .in-place-command-hint'
    ).join('\n');
    expect(refused).toMatch(/white-space:\s*normal/);
    expect(refused).toMatch(/-webkit-line-clamp:\s*3/);
    // Ordinary guidance also stays complete when the command strip is narrow.
    expect(rules(css, '.in-place-command-hint').join('\n')).toMatch(
      /white-space:\s*normal/
    );
  });

  // The bar was one wrapping row: a long hint, or a third tool beside
  // Options, dropped Done to a second row, at another place on screen.
  it('keeps the buttons on a row of their own, Done at its end', () => {
    expect(rules(css, '.in-place-command').join('\n')).toMatch(
      /flex-direction:\s*column/
    );
    const actions = rules(css, '.in-place-command-actions').join('\n');
    expect(actions).toMatch(/display:\s*flex/);
    expect(actions).not.toMatch(/flex-wrap/);
    expect(rules(css, '.in-place-command-finish').join('\n')).toMatch(
      /margin-left:\s*auto/
    );
    // One width for every step, so its end does not travel with the words.
    expect(rules(css, '.in-place-command').join('\n')).toMatch(
      /(^|\s)width:\s*min\(/
    );
  });
});

describe('a refusal in the bottom lane', () => {
  // Preview review at 390px: the Why opened 400px wide from where the line
  // started, 51px past the window's edge, and the rim's two choices stood
  // over "Choice required" in a row that never wrapped.
  it('keeps a phone-width explanation and rim choice inside the card', () => {
    const css = sheet('edit-control.css');
    const card = ':is(.workspace-hint.is-selection, .workspace-notice)';
    expect(
      rules(css, `${card}\n  .edit-refusal.is-bar\n  .edit-refusal-row`).join(
        '\n'
      )
    ).toMatch(/flex-wrap:\s*wrap/);
    const phone = media(css, '(max-width: 520px)');
    expect(rules(phone, `${card} .edit-refusal.is-bar`).join('\n')).toMatch(
      /flex:\s*1 1 100%/
    );
    const why = rules(
      phone,
      `${card}\n    .edit-refusal.is-bar\n    .edit-refusal-card`
    ).join('\n');
    expect(why).toMatch(/right:\s*0/);
    expect(why).toMatch(/width:\s*auto/);
    expect(
      rules(
        phone,
        `${card}\n    .edit-refusal.is-bar[data-status='choice-required']\n    .edit-refusal-line`
      ).join('\n')
    ).toMatch(/flex-basis:\s*100%/);
  });

  it('lets the explanation extend above the guidance row', () => {
    expect(
      rules(sheet('edit-control.css'), '.workspace-notice').join('\n')
    ).toMatch(/overflow:\s*visible/);
  });

  it('takes its own clicks, while the lane lets the stage take the rest', () => {
    // With no control open the refusal stands in the guidance row with its
    // remedies (Keep, Try, Why?); the lane passes clicks to the stage, and
    // the canvas under it took every press meant for Keep.
    expect(
      rules(sheet('quiet-stage.css'), '.command-bar-lane').join('\n')
    ).toMatch(/pointer-events:\s*none/);
    expect(
      rules(sheet('edit-control.css'), '.edit-refusal.is-bar').join('\n')
    ).toMatch(/pointer-events:\s*auto/);
  });
});

describe('the empty stage while a file comes in', () => {
  it('caps its column at the stage, so a long file name ends in an ellipsis', () => {
    // An `auto` column sized to the name's unwrapped width: between a
    // phone's rails "Importing parametric-bracket.step" ran under the right
    // rail with no ellipsis (preview review of #2594).
    const css = sheet('stage-empty.css');
    expect(rules(css, '.stage-empty.is-incoming').join('\n')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/
    );
    expect(rules(css, '.stage-empty-file').join('\n')).toMatch(
      /text-overflow:\s*ellipsis/
    );
    expect(rules(css, '.stage-empty-file').join('\n')).toMatch(
      /min-width:\s*0/
    );
  });
});

describe('the notice lane beside the cube (#2608)', () => {
  it('gives a line of text the room up to the cube, on the bar’s centre', () => {
    // The card's lane keeps 44px from the cube; at 1280px that left a status
    // 248px, and "Parameter Depth was not changed." lost its last words.
    const css = sheet('quiet-stage.css');
    const at = css.search(
      /\.viewer-area :is\(\.workspace-toast, \.toast\) \{\s*--notice-end:\s*max\(\s*var\(--lane-right\),\s*calc\(\s*var\(--lane-end\) - var\(--right-peek-w, 0px\) \+ var\(--cube-size\) \+ 12px\s*\)\s*\)/
    );
    expect(at).toBeGreaterThan(-1);
    const query = css.lastIndexOf('@media', at);
    expect(css.slice(query, css.indexOf('{', query))).toBe(
      '@media (min-width: 961px) '
    );
    // After the rule that works the lane out, whose specificity it shares.
    expect(at).toBeGreaterThan(css.indexOf('--notice-centred-left: max('));
  });

  it('ends the lane before the corner cube past 960px, keeping its centre', () => {
    // The import card, wider than the search bar, ran over the cube's
    // top-front-left corner at 1024 × 768. The lane's end takes the cube's
    // corner as a floor; the start gives way alike through
    // --notice-centred-left, so the rows stay on the bar's centre.
    const css = sheet('quiet-stage.css');
    const at = css.search(
      /--notice-end:\s*max\(\s*var\(--lane-right\),\s*calc\(var\(--stage-corner-w\) \+ var\(--right-dock-w, 0px\)\)\s*\)/
    );
    expect(at).toBeGreaterThan(-1);
    const query = css.lastIndexOf('@media', at);
    expect(css.slice(query, css.indexOf('{', query))).toBe(
      '@media (min-width: 961px) '
    );
    expect(css.slice(css.indexOf('{', query) + 1, at).trim()).toBe(
      '.workspace.column-layout {'
    );
    expect(css).toMatch(
      /--notice-centred-left:\s*max\(\s*var\(--notice-start, 12px\),[\s\S]*?var\(--notice-end, 12px\)/
    );
  });

  it('lifts the cube over the notice stack where it stands above the bar', () => {
    // At 960px and below the lane runs the stage's width and the cube stands
    // just above the status row; the taller card took the taps at the
    // Front and Right faces at 390 × 844. The cube rises over its measured
    // height, the Undo over it and a command's card under it, left of the
    // rail, never under the top bar, and never in the compact shell, whose
    // cube keeps the stage's top corner (review of #2624).
    // Whitespace collapsed, so the formatter's line breaks do not matter.
    const all = sheet('workspace-column.css').replace(/\s+/g, ' ');
    const lifted =
      ".app-shell:not([data-shell='compact']) .workspace.column-layout .viewer-area:has(.activity-lane > .activity-pill)";
    const at = all.indexOf(`${lifted} .viewer-rail-stack`);
    expect(at).toBeGreaterThan(-1);
    const base = blockAfter(all, at);
    expect(base).toMatch(/right: var\(--lane-end\)/);
    expect(base).toMatch(
      /bottom: min\( calc\(var\(--lane-base\) \+ var\(--activity-pill-live-h, 58px\) \+ 10px\), calc\(100% - var\(--stage-top\) - var\(--cube-size\) - 8px\) \)/
    );
    const variants = [
      [
        ':has(.toast:not(.closing)) .viewer-rail-stack',
        /var\(--activity-pill-live-h, 58px\) \+ 66px/
      ],
      [
        ':has(.in-place-command) .viewer-rail-stack',
        /var\(--in-place-command-h, 38px\) \+ var\(--activity-pill-live-h, 58px\) \+ 20px/
      ],
      [
        ':has( .in-place-command ):has(.toast:not(.closing)) .viewer-rail-stack',
        /var\(--in-place-command-h, 38px\) \+ var\(--activity-pill-live-h, 58px\) \+ 76px/
      ]
    ] as const;
    for (const [suffix, room] of variants) {
      const index = all.indexOf(`${lifted}${suffix}`);
      expect(index, suffix).toBeGreaterThan(-1);
      expect(blockAfter(all, index)).toMatch(room);
      // Every step stays under the top bar.
      expect(blockAfter(all, index)).toContain(
        'calc(100% - var(--stage-top) - var(--cube-size) - 8px)'
      );
    }
    // All inside the 960px range: past it the cube keeps its corner.
    const query = all.lastIndexOf('@media', at);
    expect(all.slice(query, all.indexOf('{', query))).toBe(
      '@media (max-width: 960px) '
    );
    expect(at - query).toBeLessThan(40);
    const range = blockAfter(all, query);
    expect(range.split('.viewer-rail-stack {').length - 1).toBe(5);
  });

  it('keeps a refusal short enough for the cube over it in a short window', () => {
    const short = media(sheet('activity-pill.css'), '(max-height: 500px)');
    expect(
      rules(short, '.activity-pill.needs-attention .activity-pill-name').join(
        '\n'
      )
    ).toMatch(/-webkit-line-clamp:\s*2/);
  });
});

describe('the notice stack in a very short window (#2783)', () => {
  it('ends the notice rows clear of the rail where its foot reaches them', () => {
    // At 844 × 390 the rail, lifted to the top islands, covered a wrapped
    // refusal's Dismiss. In the band where the cube already steps left past
    // the rail, the rows end there too, and keep a width that holds the
    // card's Dismiss on its line.
    const band = media(
      sheet('quiet-stage.css'),
      '(min-width: 521px) and (max-width: 960px) and (max-height: 657px)'
    );
    expect(band.replace(/\s+/g, ' ')).toMatch(
      /--notice-end: max\(var\(--lane-right\), var\(--lane-end\)\)/
    );
    expect(band.replace(/\s+/g, ' ')).toMatch(
      /\.workspace\.column-layout \.viewer-area :is\(\.workspace-toast, \.activity-lane, \.toast\) \{ --notice-least-w: 240px; \}/
    );
  });

  it('keeps the compact cube in a window 500px tall or less', () => {
    const short = media(
      sheet('quiet-stage.css'),
      '(min-width: 521px) and (max-width: 960px) and (max-height: 500px)'
    );
    expect(rules(short, '.workspace.column-layout').join('\n')).toMatch(
      /--cube-size:\s*88px/
    );
  });

  it('caps a refusal below the lifted cube, its reason scrolling inside', () => {
    // An Undo over a refusal grew the stack past the lift's cap under the
    // top bar and took the cube's corner at 768 × 350. The card's lane
    // starts below the room the lift reserves: the cube, its 8px and
    // 10px of clearance, and the Undo's 66px while one is up.
    const all = sheet('workspace-column.css').replace(/\s+/g, ' ');
    const lane =
      ".app-shell:not([data-shell='compact']) .workspace.column-layout .activity-lane:has(> .activity-pill.needs-attention)";
    const at = all.indexOf(`${lane} {`);
    expect(at).toBeGreaterThan(-1);
    expect(blockAfter(all, at)).toMatch(
      /top: calc\(var\(--stage-top\) \+ var\(--cube-size\) \+ 18px\); align-items: flex-end;/
    );
    const withUndo = all.indexOf(
      ".app-shell:not([data-shell='compact']) .workspace.column-layout .viewer-area:has(.toast:not(.closing)) .activity-lane:has(> .activity-pill.needs-attention) {"
    );
    expect(withUndo).toBeGreaterThan(-1);
    expect(blockAfter(all, withUndo)).toMatch(
      /top: calc\(var\(--stage-top\) \+ var\(--cube-size\) \+ 74px\)/
    );
    const card =
      ".app-shell:not([data-shell='compact']) .workspace.column-layout .activity-lane > .activity-pill.needs-attention";
    expect(blockAfter(all, all.indexOf(`${card} {`))).toMatch(
      /max-height: 100%/
    );
    // Only while Dismiss stands on the words' row: in a lane 220px wide or
    // less it wraps under them, and the cap clipped it at 320 × 390.
    const row = all.lastIndexOf('@container', all.indexOf(`${card} {`));
    expect(row).toBeGreaterThan(at);
    expect(all.slice(row, all.indexOf('{', row))).toBe(
      '@container activity-lane (min-width: 221px) '
    );
    expect(blockAfter(all, row)).toContain(`${card} .activity-pill-main {`);
    expect(
      blockAfter(all, all.indexOf(`${card} .activity-pill-main {`))
    ).toMatch(/align-self: stretch; min-height: 0; overflow-y: auto;/);
    // At 960px and below only, where the cube stands over the stack.
    const query = all.lastIndexOf('@media', at);
    expect(all.slice(query, all.indexOf('{', query))).toBe(
      '@media (max-width: 960px) '
    );
  });
});

describe('a running command beside the open Tools drawer (#3060)', () => {
  const css = sheet('quiet-stage.css');
  const offset = (block: string) =>
    Number(
      /z-index:\s*calc\(var\(--z-panel-float\) \+ (\d+)\)/.exec(block)?.[1]
    );

  it('stands its bar and its own panel over the drawer', () => {
    // With the model panels docked at 820 x 1180 the drawer's column stood
    // over the left of Bend's table, which the lane has no room to clear.
    const drawer = rules(
      css,
      '.viewer-area .workspace-column-float:has(.command-flyout)'
    ).join('\n');
    // Wrapped in :where(), so it is no more specific than the Options rule
    // below and leaves that popover's layer alone.
    const lane = rules(
      css,
      ':where(.viewer-area:has(.command-flyout))\n  .command-bar-lane:has(.in-place-command)'
    ).join('\n');
    // Level with the drawer's column, which comes before the lane in the
    // viewer area (the e2e reach spec holds that order), and under the
    // rail's popovers in the same stacking context.
    expect(offset(lane)).toBe(offset(drawer));
    const railPopover = rules(
      css,
      '.viewer-area:has(.command-flyout) .instrument-rail:has([data-rail-flyout])'
    ).join('\n');
    expect(offset(lane)).toBeLessThan(offset(railPopover));
    expect(
      rules(css, '.command-bar-lane:has(.in-place-command-options[open])').join(
        '\n'
      )
    ).toMatch(/z-index:\s*var\(--z-popover\)/);
  });
});
