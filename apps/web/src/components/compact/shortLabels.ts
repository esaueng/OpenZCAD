import { compactToolLabel } from '../../lib/compactTray';
import { TOOL_META, type ToolId } from '../../lib/tools';

/**
 * The phone's short names for shared commands. The command bar and the
 * regular menus keep the full wording (it is what a search matches); a
 * phone row has the room for a word or two, and its icon and its place
 * (File, Export) say the rest.
 */
const SHORT_LABELS: Readonly<Record<string, string>> = {
  'Save revision': 'Save',
  'Save revision as': 'Save as',
  'Duplicate project': 'Duplicate',
  'Import CAD files': 'Import CAD',
  'Export face outline as DXF': 'Export face DXF',
  'Export CNC cut layout (DXF)': 'Export CNC DXF',
  'Archive local sources': 'Archive sources',
  'Account storage': 'Storage'
};

/** A shared command's label as a phone row shows it: no trailing "…". */
export function shortLabel(label: string): string {
  const bare = label.replace(/\s*(…|\.\.\.)$/, '');
  // Every unit, in either spelling: "Show lengths in millimeters" → "Use
  // millimeters".
  const unit = /^Show lengths in (.+)$/.exec(bare);
  if (unit) return `Use ${unit[1]}`;
  return SHORT_LABELS[bare] ?? bare;
}

/**
 * The word a phone tray shows under its icon (owner decision, 5 Dec 2026):
 * one short word, two at most, so five fit side by side on a 360pt-wide
 * phone. The button's accessible name and title keep the full name; only
 * the names too long for that get an entry here.
 */
const TRAY_WORDS: Readonly<Record<string, string>> = {
  // View, Assemble and Tweak.
  'Section view': 'Section',
  'Display mode': 'Display',
  'Standard views': 'Views',
  'Exploded view': 'Explode',
  Configuration: 'Configs',
  // A pick's own edits in Build (`capabilities.ts`, `selectionCallout.ts`):
  // the pick says what is edited, the icon which edit.
  'Edit Fillet': 'Edit',
  'Remove Fillet': 'Remove',
  'Remove All Fillets': 'Remove all',
  'Remove Blend': 'Remove',
  'Fillet edges': 'Fillet',
  'Chamfer edges': 'Chamfer',
  'Chamfer whole outline': 'Outline',
  'Face details': 'Details',
  'Edit face': 'Edit'
};

/** The word under a tray icon named `label`. */
export function trayLabel(label: string): string {
  return TRAY_WORDS[label] ?? label;
}

/**
 * The word under one of a pick's verbs in Build's tray. A tool the pick
 * offers under its palette name takes the All tools grid's word for it
 * ("Linear", "Frame"); one the pick already shortened keeps that.
 */
export function trayVerbLabel(verb: { id: string; label: string }): string {
  if (verb.id.startsWith('tool:')) {
    const tool = verb.id.slice('tool:'.length) as ToolId;
    if (TOOL_META[tool]?.label === verb.label) return compactToolLabel(tool);
  }
  return trayLabel(verb.label);
}
