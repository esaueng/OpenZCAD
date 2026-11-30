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
  'Show lengths in millimetres': 'Use millimetres',
  'Show lengths in centimetres': 'Use centimetres',
  'Show lengths in metres': 'Use metres',
  'Show lengths in meters': 'Use meters',
  'Show lengths in inches': 'Use inches',
  'Archive local sources': 'Archive sources',
  'Account storage': 'Storage'
};

/** A shared command's label as a phone row shows it: no trailing "…". */
export function shortLabel(label: string): string {
  const bare = label.replace(/\s*(…|\.\.\.)$/, '');
  return SHORT_LABELS[bare] ?? bare;
}
