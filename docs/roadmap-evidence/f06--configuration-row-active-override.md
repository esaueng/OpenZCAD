---
row: F06
---

An export refused because a part is pinned to a configuration row that
cannot be built (it fails, or stands in for a failed feature) can be written
once more using the active configuration for exactly those parts, when the
user explicitly chooses it: never by default, and never remembered past that
export. The refusal opens one dialog, shared by STEP, IGES, the mesh formats
and drawing sheets, that names each part (or view), its pinned row and the
active row, with an unticked choice and Cancel focused. The kernel
substitutes only the parts the choice names that would still refuse
(`ExactExportTarget.activeRowFor`), and the file records each: STEP in its
header's FILE_DESCRIPTION, IGES in its Start section, 3MF as an
`openzcad:ConfigurationSubstitution` metadata entry, and a drawing as a note
on the sheet plus the PDF subject, SVG description or DXF comments. STL, OBJ,
glTF and PLY have nowhere a reader keeps such a record, so they refuse the
substitution. The interference check and the mass readout are unchanged
(#2463, `configuration-row-active-override.test.ts`,
`drawing-row-substitution.test.ts`, `RowOverrideDialog.test.tsx`,
`configuration-row-active-override.spec.ts`).
