/**
 * #2463: how a file records the parts an export wrote using the active
 * configuration in place of their pinned row (`rowSubstitutionLines`).
 * STEP says it in its header's FILE_DESCRIPTION (`finishStepExport`); the
 * formats here carry it as follows:
 *
 * - 3MF: one namespaced `<metadata>` entry on the model part, which the
 *   core specification lets any reader keep (`preserve="1"`) or skip.
 * - IGES: the Start section, the format's free-text prologue for people.
 *
 * STL and the other single-mesh formats have no place a reader keeps for
 * it, so an export with a substitution refuses them (see the app's
 * override dialog).
 */

import type { MeshExportFormat } from './exact-shape-utils';

import { asciiRecord } from './row-substitution';

export { rowSubstitutionLines } from './row-substitution';

const MESH_FORMAT_NAMES: Record<MeshExportFormat, string> = {
  '3mf': '3MF',
  'stl-ascii': 'STL',
  'stl-binary': 'STL',
  obj: 'OBJ',
  glb: 'glTF',
  ply: 'PLY'
};

/** Why a mesh format that keeps no record refuses a substitution. */
export function unrecordedSubstitutionRefusal(format: MeshExportFormat): string {
  return `Export refused: ${MESH_FORMAT_NAMES[format]} files cannot record which parts were exported using the active configuration. Export 3MF, STEP or IGES to substitute them.`;
}

/** The namespace of OpenZCAD's own 3MF metadata. */
export const OPENZCAD_THREE_MF_NAMESPACE = 'https://openzcad.app/ns/3mf/2026';

/** The 3MF metadata entry that holds a substitution record. */
export const THREE_MF_SUBSTITUTION_METADATA = 'openzcad:ConfigurationSubstitution';

function escapeXmlText(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '&#10;');
}

/**
 * A 3MF model part with `lines` recorded as one metadata entry, the lines
 * joined by line feeds, first in the model as the core schema orders it.
 * `model` unchanged without lines.
 */
export function recordThreeMfRowSubstitution(
  model: string,
  lines: readonly string[]
): string {
  if (lines.length === 0) return model;
  const root = /<model\b[^>]*>/.exec(model);
  if (!root) {
    throw new Error('Mesh export produced a 3MF model part without <model>.');
  }
  if (/\bxmlns:openzcad=/.test(root[0])) {
    throw new Error(
      'The 3MF writer already declared the openzcad: namespace; export refused.'
    );
  }
  const tag = root[0].endsWith('/>')
    ? null
    : `${root[0].slice(0, -1)} xmlns:openzcad="${OPENZCAD_THREE_MF_NAMESPACE}">`;
  if (!tag) throw new Error('Mesh export produced an empty 3MF model part.');
  const entry = `\n <metadata name="${THREE_MF_SUBSTITUTION_METADATA}" preserve="1">${escapeXmlText(lines.join('\n'))}</metadata>`;
  return model.replace(root[0], () => `${tag}${entry}`);
}

/** IGES lines: 72 columns of data, the section letter, then 7 of sequence. */
const IGES_DATA_COLUMNS = 72;

/**
 * An IGES file with `lines` appended to its Start section, each wrapped to
 * the section's 72 columns, in printable ASCII (a character IGES cannot
 * carry is written `?`). The Start lines are numbered again and the
 * Terminate section's Start count follows them. `text` unchanged without
 * lines; refused if it has no Start or Terminate section to extend.
 */
export function recordIgesStartLines(
  text: string,
  lines: readonly string[]
): string {
  if (lines.length === 0) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const records = text.split(/\r?\n/);
  const trailing = records.at(-1) === '' ? records.pop() : undefined;
  const section = (line: string) => line.charAt(IGES_DATA_COLUMNS);
  const starts = records.filter((line) => section(line) === 'S');
  const terminate = records.findIndex((line) => section(line) === 'T');
  const first = starts[0];
  if (!first || terminate < 0 || first.length < 80) {
    throw new Error(
      'The IGES writer produced no Start or Terminate section; export refused.'
    );
  }
  // The writer's own sequence style: zero-padded or space-padded.
  const zeroPadded = first.slice(73, 80).startsWith('0');
  const number = (value: number) =>
    String(value).padStart(7, zeroPadded ? '0' : ' ');
  const wrapped = lines.flatMap((line) => {
    const ascii = asciiRecord(line);
    const out: string[] = [];
    let rest = ascii;
    while (rest.length > IGES_DATA_COLUMNS) {
      const cut = rest.lastIndexOf(' ', IGES_DATA_COLUMNS);
      const at = cut > 0 ? cut : IGES_DATA_COLUMNS;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trimStart();
    }
    out.push(rest);
    return out;
  });
  const added = wrapped.map(
    (data, index) =>
      `${data.padEnd(IGES_DATA_COLUMNS)}S${number(starts.length + index + 1)}`
  );
  const lastStart = records.lastIndexOf(starts.at(-1)!);
  const count = starts.length + added.length;
  const out = [
    ...records.slice(0, lastStart + 1),
    ...added,
    ...records.slice(lastStart + 1)
  ];
  const at = terminate + added.length;
  const end = out[at]!;
  // The Terminate record's first field: `S`, then the Start count in seven
  // columns, read by position as the format lays it out.
  const startCount = end.slice(1, 8).trim();
  if (
    end.charAt(0) !== 'S' ||
    startCount === '' ||
    ![...startCount].every((digit) => digit >= '0' && digit <= '9')
  ) {
    throw new Error(
      'The IGES writer produced a Terminate section without a Start count; export refused.'
    );
  }
  out[at] = `S${number(count)}${end.slice(8)}`;
  return [...out, ...(trailing !== undefined ? [trailing] : [])].join(eol);
}
