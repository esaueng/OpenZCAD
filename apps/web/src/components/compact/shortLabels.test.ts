import { describe, expect, it } from 'vitest';
import { compactToolLabel } from '../../lib/compactTray';
import { TOOL_META, type ToolId } from '../../lib/tools';
import { shortLabel, trayLabel, trayVerbLabel } from './shortLabels';

describe('the phone’s short command names', () => {
  it('shortens every unit row, in either spelling', () => {
    // The preview check found US spellings left long beside short ones.
    for (const unit of [
      'millimeters',
      'millimetres',
      'centimeters',
      'centimetres',
      'meters',
      'metres',
      'inches'
    ]) {
      expect(shortLabel(`Show lengths in ${unit}`)).toBe(`Use ${unit}`);
    }
  });

  it('drops a trailing ellipsis and maps the known long names', () => {
    expect(shortLabel('Save revision as…')).toBe('Save as');
    expect(shortLabel('Duplicate project')).toBe('Duplicate');
    expect(shortLabel('Export image…')).toBe('Export image');
    expect(shortLabel('Export STEP')).toBe('Export STEP');
  });
});

/**
 * The longest word a tray may show under an icon: ten characters, the
 * length of "Parameters" and "Properties", which the e2e check
 * (`compact-tray-labels.spec.ts`) shows fit five abreast on a 360pt-wide
 * phone without running into each other or being cut off.
 */
const TRAY_WORD_MAX = 10;

function expectTrayWord(word: string, from: string) {
  expect(word.length, `${from} → ${word}`).toBeLessThanOrEqual(TRAY_WORD_MAX);
  expect(word.split(/\s+/).length, `${from} → ${word}`).toBeLessThanOrEqual(2);
}

/**
 * The word is part of the button's accessible name (WCAG 2.5.3 Label in
 * Name), so a speech-input user can say what they see: "Click Config"
 * finds Configuration; "Configs" would not have.
 */
function expectWordInName(word: string, name: string) {
  expect(name.toLowerCase(), `${name} → ${word}`).toContain(word.toLowerCase());
}

describe('the word under a tray icon', () => {
  it('names every mode tray’s verbs in a short word', () => {
    const trays: Record<string, Record<string, string>> = {
      View: {
        Measure: 'Measure',
        'Section view': 'Section',
        'Display mode': 'Display',
        'Standard views': 'Views',
        Parts: 'Parts'
      },
      Tweak: {
        Parameters: 'Parameters',
        Configuration: 'Config',
        Export: 'Export'
      },
      Assemble: {
        Joints: 'Joints',
        Motion: 'Motion',
        'Exploded view': 'Explode',
        Parts: 'Parts',
        Player: 'Player'
      },
      Draw: {
        Annotate: 'Annotate',
        Views: 'Views',
        Sheets: 'Sheets',
        Properties: 'Properties',
        Export: 'Export'
      }
    };
    for (const [mode, verbs] of Object.entries(trays)) {
      for (const [label, word] of Object.entries(verbs)) {
        expect(trayLabel(label), `${mode}: ${label}`).toBe(word);
        expectTrayWord(trayLabel(label), `${mode}: ${label}`);
        expectWordInName(trayLabel(label), label);
      }
    }
  });

  it('gives every Build tool a short word, as All tools does', () => {
    for (const tool of Object.keys(TOOL_META) as ToolId[]) {
      expectTrayWord(compactToolLabel(tool), tool);
      expectWordInName(compactToolLabel(tool), TOOL_META[tool].label);
      // A pick offering the tool under its palette name shows the same.
      expect(
        trayVerbLabel({ id: `tool:${tool}`, label: TOOL_META[tool].label })
      ).toBe(compactToolLabel(tool));
    }
    expect(compactToolLabel('sketch')).toBe('Sketch');
    expect(compactToolLabel('cylinder')).toBe('Cylinder');
  });

  it('shortens a pick’s own edits and keeps a name the pick shortened', () => {
    const verbs: [string, string, string][] = [
      ['action:edit-fillet', 'Edit Fillet', 'Edit'],
      ['action:remove-fillet', 'Remove Fillet', 'Remove'],
      ['action:remove-all-fillets', 'Remove All Fillets', 'Remove all'],
      ['action:remove-face-feature', 'Remove Blend', 'Remove'],
      ['action:offset-face', 'Offset', 'Offset'],
      ['action:resize-body', 'Resize', 'Resize'],
      ['action:resize-radial-face', 'Diameter', 'Diameter'],
      ['action:sketch-on-face', 'Sketch', 'Sketch'],
      ['action:fillet', 'Fillet', 'Fillet'],
      ['action:chamfer', 'Chamfer', 'Chamfer'],
      ['action:chamfer-chain', 'Chamfer whole outline', 'Outline'],
      ['action:fillet-face-edges', 'Fillet edges', 'Fillet'],
      ['action:chamfer-face-edges', 'Chamfer edges', 'Chamfer'],
      ['action:extrude-region', 'Extrude', 'Extrude'],
      ['edit-face', 'Face details', 'Details'],
      ['edit-face', 'Edit face', 'Edit'],
      ['text-on-face', 'Text', 'Text'],
      ['offset-faces', 'Offset', 'Offset'],
      // Shortened by the pick's card already: kept.
      ['tool:linear-pattern', 'Pattern', 'Pattern'],
      ['tool:axis-rotate', 'Rotate', 'Rotate']
    ];
    for (const [id, label, word] of verbs) {
      expect(trayVerbLabel({ id, label }), label).toBe(word);
      expectTrayWord(word, label);
    }
  });
});
