/**
 * What an exact (STEP or IGES) export says about the shells it wrote: one
 * sentence per body with a shell in separate parts that share no edge (two
 * lumps in one solid, a stray facet from a mesh file, separate cavities
 * filed as one inner shell). The file is
 * written; the person exporting it is told which body, since some programs
 * repair or reject a shell that is not connected.
 */

/** The status line's note: the sentences themselves; null when there are none. */
export function exportShellNote(warnings: readonly string[]): string | null {
  return warnings.length > 0 ? warnings.join(' ') : null;
}

/** The activity card's clause: "1 body with a shell in separate parts". */
export function exportShellClause(warnings: readonly string[]): string | null {
  if (warnings.length === 0) return null;
  return warnings.length === 1
    ? '1 body with a shell in separate parts'
    : `${warnings.length} bodies with a shell in separate parts`;
}
