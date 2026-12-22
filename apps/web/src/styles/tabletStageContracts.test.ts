import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The tablet's stage on an iPad (the iOS simulator review of the floating
 * touch controls): where the grid ends and where Undo rests while a
 * command runs. happy-dom computes no layout and Chromium reports no
 * safe-area insets, so these pin the declarations that do it.
 * `test/e2e/compact-panel-density.spec.ts` measures the rest in a browser.
 */
const css = readFileSync(
  join(resolve(__dirname), 'components', 'touch-workspace.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of every rule whose selector list is exactly `selector`. */
function rules(source: string, selector: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1]!.trim().replace(/\s+/g, ' ') === selector) {
      found.push(match[2]!);
    }
  }
  return found;
}

/** The selector list (normalised) of every rule setting `declaration`. */
function selectorsWith(source: string, declaration: RegExp): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (declaration.test(match[2]!)) {
      found.push(match[1]!.trim().replace(/\s+/g, ' '));
    }
  }
  return found;
}

describe('the tablet stage on an iPad', () => {
  // The home indicator's inset was the shell's bottom row, left bare under
  // the grid in every iPad capture.
  it('runs the grid to the bottom edge, under the home indicator', () => {
    const tablet = rules(
      css,
      '.app-shell[data-tablet][data-floating-header] > .workspace'
    ).join('\n');
    expect(tablet).toMatch(/grid-row:\s*1\s*\/\s*4/);
    // The phone's panel bar still owns its row.
    expect(
      rules(css, '.app-shell[data-floating-header] > .workspace').join('\n')
    ).toMatch(/grid-row:\s*1\s*\/\s*3/);
  });

  it('keeps the canvas down to the docked sheet, which stands above the inset', () => {
    const docked = rules(
      css,
      ".app-shell[data-tablet]:has(.compact-sheet[data-detent='half']) > .workspace"
    ).join('\n');
    expect(docked).toMatch(
      /margin-bottom:\s*calc\(\s*var\(--tablet-foot\)\s*\+\s*var\(--shell-safe-bottom\)\s*\)/
    );
  });

  // Fillet's row lifted Undo over it, away from the thumb that used it.
  it('leaves Undo in the bottom row while a command row stands in for the tray', () => {
    const lowered = selectorsWith(
      css,
      /bottom:\s*calc\(var\(--tablet-gap\)\s*\+\s*10px\)/
    );
    // The sketch's plane row, wider, keeps it only on a wide screen.
    expect(lowered).toHaveLength(2);
    expect(lowered[1]).toContain('.sketch-plane-prompt');
    expect(lowered[0]).toContain('.compact-tray-verbs');
    expect(lowered[0]).toContain('.compact-tray.is-mode.is-icon-only');
    expect(lowered[0]).toContain(
      '.compact-command-row .in-place-command.is-tray'
    );
    // Still its own line for a selection chip or a stage tray.
    expect(lowered[0]).toContain('.compact-selection-chip');
    expect(lowered[0]).toContain('.compact-stage-tray:not(:empty)');
  });
});
