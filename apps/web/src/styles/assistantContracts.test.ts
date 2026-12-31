import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ASSISTANT_BAR_WIDTH_QUERY } from '../lib/assistant/barWidthStage';

/**
 * Layout rules of the assistant stream the happy-dom suite cannot see by
 * rendering: it computes no layout, so these read the stylesheet for the
 * declarations that fixed each defect (assistant UI review, 8 Oct 2026).
 */
const css = readFileSync(
  join(resolve(__dirname, 'components'), 'assistant.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first top-level rule for exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) {
    throw new Error(`No rule for ${selector}`);
  }
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('assistant stream width', () => {
  it('holds the panel and its footer to one column the panel’s own width', () => {
    // An implicit auto column sized to the old foot line's min-content
    // (332px) overflowed a 292px panel at 1024px, and clipped "hide".
    for (const selector of ['.assistant-panel', '.assistant-actions']) {
      expect(rule(selector), selector).toMatch(
        /grid-template-columns:\s*minmax\(0, 1fr\)/
      );
    }
  });
});

describe('the assistant on a tablet and in a desktop window', () => {
  it('holds the stream’s width and the cube’s step to the range the press reads', () => {
    // AssistantPanel leaves the stream open for a press on the cube in the
    // same windows the sheet moves the cube in.
    const at = css.indexOf(
      `@media ${ASSISTANT_BAR_WIDTH_QUERY.replace('), (', '),\n  (')} {`
    );
    expect(at).toBeGreaterThan(-1);
    const range = css.slice(at, css.indexOf('\n@media', at + 1));
    expect(range).toMatch(/max-width:\s*var\(--stream-w\)/);
    expect(range).toMatch(/\.viewer-rail-stack\s*\{\s*top:/);
    expect(css.slice(0, at)).not.toContain('--stream-w');
    // The cube moves at once, so the stream's height and the bar's width do
    // too: eased, one ran over the cube and the other fell short of the
    // stream for 200ms.
    for (const width of ['max-width', 'width']) {
      expect(range).toMatch(
        new RegExp(
          `\\{\\s*${width}:\\s*var\\(--stream-w\\);[^}]*transition:\\s*none;`
        )
      );
    }
    // The compact workspace places the assistant and the cube itself.
    for (const [head] of css.slice(at).matchAll(/^ {2}\.[^{]*\{/gm)) {
      for (const selector of head.split(/,\n {2}(?=\S)/)) {
        expect(selector).toContain(":not([data-shell='compact'])");
      }
    }
  });
});

describe('a block of code or a table in a reply', () => {
  it('has no fill of its own for a scroll to leave behind', () => {
    for (const selector of ['.assistant-prose pre', '.assistant-table']) {
      expect(rule(selector), selector).toMatch(/overflow-x:\s*auto/);
      expect(rule(selector), selector).not.toMatch(/background/);
    }
  });
});

describe('jump to latest', () => {
  it('stands on the thread’s own foot, not a fixed offset over the footer', () => {
    // `bottom: 48px` from the panel put it on the verified recipes whenever
    // the footer held more than the foot line.
    expect(rule('.assistant-head')).toMatch(/grid-area:\s*1 \/ 1/);
    expect(rule('.assistant-thread')).toMatch(/grid-area:\s*2 \/ 1/);
    expect(rule('.assistant-actions')).toMatch(/grid-area:\s*3 \/ 1/);
    const jump = rule('.assistant-jump');
    expect(jump).toMatch(/grid-area:\s*2 \/ 1/);
    expect(jump).toMatch(/align-self:\s*end/);
    expect(jump).not.toMatch(/position:\s*absolute/);
  });
});

describe('one surface with the bar', () => {
  it('stands on the bar in its surface and border, with no dissolve', () => {
    // The stream was the stage colour under a fade mask, with older turns
    // fading by age: it read as text dissolving into the model rather than
    // as the bar's own surface (toolbar refinement, Oct 2026).
    const panel = rule('.assistant-panel');
    expect(panel).toMatch(/background:\s*var\(--color-surface\)/);
    // The soft card's hairline, which the bar under it takes too (U13
    // slice 3: elevation and tone separate it, not a hard edge).
    expect(panel).toMatch(/border:\s*var\(--border-thin\)/);
    expect(
      rule('.workspace.with-assistant .command-bar.open:not(.listing)')
    ).toMatch(/border-color:\s*var\(--color-border\)/);
    expect(panel).toMatch(/border-bottom:\s*0/);
    expect(css).not.toMatch(/mask-image/);
    expect(css).not.toMatch(/\.age-[123]/);
  });
});

describe('focus on a decided proposal', () => {
  it('keeps a visible ring when the keyboard lands on the card', () => {
    // Apply and Reject move focus to the tabIndex=-1 card; a bare
    // `:focus { outline: none }` left keyboard users no indicator.
    expect(css).not.toMatch(/\.assistant-card\.proposal:focus\s*\{/);
    expect(rule('.assistant-card.proposal:focus-visible')).toMatch(
      /outline:\s*2px solid/
    );
  });
});

describe('ask hint beside the stream', () => {
  it('hides only the ask hint, not an empty command result', () => {
    // Picked out by the absence of a result list, the rule also hid "No
    // matching command." for a slash query with no matches.
    expect(
      rule('.workspace.with-assistant .command-bar-float.command-bar-ask')
    ).toMatch(/display:\s*none/);
    expect(css).not.toMatch(
      /\.command-bar-float:not\(:has\(\.palette-list\)\)/
    );
  });
});

describe('assistant card actions on touch', () => {
  it('gives Apply and Retry a finger’s height', () => {
    // The mouse's 26px outweighed touch-targets.css's 44px.
    expect(css).toMatch(
      /@media \(pointer: coarse\) \{\s*\.assistant-card\.proposal \.assistant-card-actions button,\s*\.assistant-card\.message\.error \.assistant-card-actions button \{\s*min-height:\s*44px/
    );
  });
});
