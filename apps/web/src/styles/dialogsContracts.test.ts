import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Dialog layout and focus rules the happy-dom suite cannot see by rendering:
 * it computes no layout, so these read modals.css for the declarations that
 * fixed each defect (dialog review, 8 Oct 2026).
 */
const css = readFileSync(
  join(resolve(__dirname, 'components'), 'modals.css'),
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

describe('dialog layout', () => {
  it.each(['.conflict-dialog', '.cloud-deletion-dialog'])(
    'bounds %s to the window and scrolls it, so its actions stay reachable',
    (selector) => {
      const declarations = rule(selector);
      expect(declarations).toMatch(/max-height:\s*calc\(100dvh/);
      expect(declarations).toMatch(/overflow-y:\s*auto/);
    }
  );

  it.each(['.save-revision-dialog', '.export-dialog-group', '.palette-list'])(
    'clamps the %s track so unbroken text cannot widen it past its box',
    (selector) => {
      expect(rule(selector)).toMatch(
        /grid-template-columns:\s*minmax\(0, 1fr\)/
      );
    }
  );
});

describe('project properties actions', () => {
  /**
   * The shared rule that rests a dialog's secondary actions bare left Close,
   * the properties dialog's only action, as stray text in the corner.
   */
  it('keeps Close a whole button at rest', () => {
    const bare = css.indexOf(
      '\n.modal-backdrop .secondary:not(.danger, :hover:not(:disabled), :focus-visible) {'
    );
    const close = css.indexOf(
      '\n.modal-backdrop\n  .project-properties-actions\n  > .secondary:not(:hover:not(:disabled), :focus-visible) {'
    );
    expect(bare).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(-1);
    const declarations = css.slice(
      css.indexOf('{', close) + 1,
      css.indexOf('}', close)
    );
    expect(declarations).toMatch(/background:\s*var\(--color-surface-2\)/);
    expect(declarations).toMatch(
      /border-color:\s*var\(--color-border-strong\)/
    );
  });
});

describe('dialog focus', () => {
  it('draws a focus indicator on the borderless sharing invite field', () => {
    // The input is bare; its box takes the shared field ring
    // (primitives.css), and nothing here may take it away again.
    const primitives = readFileSync(
      resolve(__dirname, './components/primitives.css'),
      'utf8'
    );
    const box =
      /:is\(([^)]*\.sharing-invite[^)]*)\):has\(:is\(input, select\):focus\)\s*\{([^}]*)\}/.exec(
        primitives
      );
    expect(box?.[2]).toMatch(/border-color:\s*var\(--color-accent\)/);
    expect(box?.[2]).toMatch(/box-shadow:\s*var\(--field-focus-ring\)/);
    expect(css).not.toMatch(/\.sharing-invite:focus/);
  });
});
