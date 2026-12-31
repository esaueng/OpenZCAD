import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Dialog layout and focus rules the happy-dom suite cannot see by rendering:
 * it computes no layout, so these read modals.css for the declarations that
 * fixed each defect (dialog review, 8 Oct 2026).
 */
const sheet = (name: string) =>
  readFileSync(
    join(resolve(__dirname, 'components'), `${name}.css`),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
const modals = sheet('modals');
const primitives = sheet('primitives');

/** The declarations of the first top-level rule for exactly `selector`. */
function rule(selector: string, css: string = modals): string {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) {
    throw new Error(`No rule for ${selector}`);
  }
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

/** Every modal card's component, relative to components/. */
const DIALOGS = [
  'ConfirmDialog',
  'ImportStorageDialog',
  'DeleteFeatureDialog',
  'DeleteDependentsDialog',
  'SuppressFeatureDialog',
  'ResumeHistoryDialog',
  'UnappliedCardDialog',
  'SaveRevisionDialog',
  'ResumeSessionDialog',
  'SharedLinkCopyDialog',
  'SaveStateCompareDialog',
  'HistoryTextDialog',
  'ExportDialog',
  'ExportDialogBoundary',
  'ImageExportDialog',
  'ConvertUnitsDialog',
  'ImportUnitsDialog',
  'RowOverrideDialog',
  'FlatPatternDialog',
  'ShaprImportDialog',
  'ProjectConflictDialog',
  'CloudDataDeletionDialog',
  'EncryptedPinReset',
  'FolderCoverDialog',
  'ProjectPropertiesDialog',
  'AboutDialog',
  'ShortcutsOverlay',
  'encryption/EncryptionDialog',
  'assistant/AssistantConsentDialog',
  'agent/LiveAgentConsentDialog',
  'agent/LiveAgentConnect',
  'assembly/MotionStudyExport'
];
/** These answer with a choice in the body, or only show something. */
const NO_FOOTER = [
  'SaveStateCompareDialog',
  'FolderCoverDialog',
  'ProjectPropertiesDialog',
  'AboutDialog',
  'ShortcutsOverlay',
  'EncryptedPinReset'
];

describe('dialog layout', () => {
  it.each(DIALOGS)('%s is the shared dialog', (name) => {
    const source = readFileSync(
      resolve(__dirname, `../components/${name}.tsx`),
      'utf8'
    );
    expect(source).toMatch(/\boz-dialog\b(?!-)/);
    if (!NO_FOOTER.includes(name)) {
      expect(source).toMatch(/\boz-dialog-footer\b/);
    }
  });

  it('bounds a dialog to the window and scrolls it under a pinned footer, so its actions stay reachable', () => {
    const dialog = rule('.oz-dialog', primitives);
    expect(dialog).toMatch(
      /max-height:\s*calc\(100dvh - var\(--modal-top\) - var\(--modal-bottom\)\)/
    );
    expect(dialog).toMatch(/overflow-y:\s*auto/);
    const footer = rule('.oz-dialog-footer', primitives);
    expect(footer).toMatch(/position:\s*sticky/);
    expect(footer).toMatch(/background:\s*var\(--color-surface\)/);
  });

  it('fades a framed dialog’s body while more lies below, and at its end not', () => {
    // It has no footer to fade into, so its last row looked like the whole
    // card. Without scroll-driven animation the fade stays out of the way.
    const fade = rule('.is-framed > .oz-dialog-scroll::after', primitives);
    expect(fade).toMatch(/position:\s*sticky/);
    expect(fade).toMatch(/opacity:\s*0/);
    expect(fade).toMatch(/pointer-events:\s*none/);
    expect(primitives).toMatch(
      /@supports \(animation-timeline: scroll\(\)\) \{\s*\.is-framed > \.oz-dialog-scroll::after \{[^}]*animation:\s*dialog-more/
    );
    expect(
      readFileSync(
        resolve(__dirname, '../components/ProjectPropertiesDialog.tsx'),
        'utf8'
      )
    ).toMatch(/project-properties-body oz-dialog-scroll/);
  });

  it('keeps a dialog clear of the status bar and the home indicator', () => {
    const phone = primitives.slice(primitives.indexOf('(max-width: 480px)'));
    expect(phone).toMatch(/--modal-top:[^;]*env\(safe-area-inset-top\)/);
    expect(phone).toMatch(/--modal-bottom:[^;]*env\(safe-area-inset-bottom\)/);
  });

  it('leaves the surface, the title and the scroll to the shared dialog', () => {
    // Ten dialogs each restated them, and drifted: 15 and 17px titles, three
    // radii, and actions below the fold in the tallest one.
    const cards =
      /^\.(?:[\w-]+-dialog|shortcuts-card|live-agent-card)(?: h2)?$/;
    const restated = [
      'modals',
      'about',
      'assistant',
      'encryption',
      'agent-connect'
    ]
      .flatMap((name) => [...sheet(name).matchAll(/([^{}]+)\{([^{}]*)\}/g)])
      .filter(
        ([, selector, body]) =>
          selector!.split(',').some((part) => cards.test(part.trim())) &&
          /(^|;)\s*(background|border-radius|box-shadow|padding|overflow|font-size|font-weight):?/.test(
            body!
          )
      )
      .map(([, selector]) => selector!.trim());
    expect(restated).toEqual([]);
  });

  it.each(['.export-dialog-group', '.palette-list', '.sharing-list'])(
    'clamps the %s track so unbroken text cannot widen it past its box',
    (selector) => {
      expect(rule(selector)).toMatch(
        /grid-template-columns:\s*minmax\(0, 1fr\)/
      );
    }
  );

  it('rests only a footer’s secondary bare', () => {
    // A bare action in the body or the title row (Copy, Check watertightness)
    // read as stray text: nothing beside it says it is a button.
    const bare = [...modals.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(
        ([, selector, body]) =>
          /\.secondary(?![\w-])/.test(selector!) &&
          /background:\s*transparent/.test(body!)
      )
      .map(([, selector]) => selector!.trim().replace(/\s+/g, ' '));
    expect(bare).toEqual([
      '.oz-dialog-footer .secondary:not(.danger, :hover:not(:disabled), :focus-visible)'
    ]);
  });
});

describe('dialog scroll edge', () => {
  it('fades a control above the footer instead of cutting it with a line', () => {
    // A 28px fade over a hairline sliced through a 44px field.
    const fade = rule('.oz-dialog-footer::before', primitives);
    expect(Number(/height:\s*(\d+)px/.exec(fade)?.[1])).toBeGreaterThan(44);
    expect(fade).not.toMatch(/border/);
  });
});

describe('dialog fields', () => {
  it('sets every named field in one column, each as wide as the rest', () => {
    // Each field started where its own name ended and took its value's
    // width, so a long sketch name pushed the select out of the dialog.
    const fields = rule('.dialog-fields');
    expect(fields).toMatch(/display:\s*grid/);
    expect(fields).toMatch(/grid-template-columns:.*minmax\(0, 1fr\)/);
    expect(rule('.dialog-fields > label')).toMatch(/display:\s*contents/);
    expect(rule('.dialog-fields :is(input, select)')).toMatch(/width:\s*100%/);
    for (const name of [
      'ExportDialog',
      'ImageExportDialog',
      'FlatPatternDialog'
    ]) {
      expect(
        readFileSync(resolve(__dirname, `../components/${name}.tsx`), 'utf8')
      ).toMatch(/\bdialog-fields\b/);
    }
  });

  it('sets a field and its name in one size, 16px on touch', () => {
    // touch.css holds a field at 16px; its name stayed at 13px beside it.
    expect(rule('.dialog-fields')).toMatch(
      /font-size:\s*var\(--dialog-control-fs\)/
    );
    const touch = modals.slice(modals.indexOf('@media (pointer: coarse)'));
    expect(touch).toMatch(
      /^@media \(pointer: coarse\) \{\s*:is\(\.oz-dialog, \.sharing-popover\) \{[^}]*--dialog-control-fs:\s*16px/
    );
  });
});

describe('export footer', () => {
  it('gives its progress and errors a line of their own on a phone', () => {
    // Beside Cancel they fitted at 390px and left Export alone below.
    expect(modals).toMatch(
      /@media \(max-width: 480px\) \{\s*\.oz-dialog-footer > \.export-dialog-status \{\s*flex-basis:\s*100%/
    );
  });
});

describe('help sheet', () => {
  it('fades its list while more lies below', () => {
    const fade = rule('.shortcuts-card[data-more]::after');
    expect(fade).toMatch(/position:\s*absolute/);
    expect(fade).toMatch(/pointer-events:\s*none/);
    expect(rule('.shortcuts-card')).toMatch(/position:\s*relative/);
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
    expect(modals).not.toMatch(/\.sharing-invite:focus/);
  });
});
