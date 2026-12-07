import type { SketchProfileDiagnostic } from '@openzcad/geometry';

export interface ExtrudeSketchState {
  name: string;
  /** Whether the sketch has at least one closed profile to extrude. */
  closed: boolean;
  /**
   * Why an unclosed sketch has no profile, when its analysis can say more
   * than "not closed" (see `extrudeProfileProblem`).
   */
  problem?: string | null;
}

/** Names shown before the rest are counted, so the lane line stays whole. */
const LISTED_NAMES = 3;

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > LISTED_NAMES) {
    const rest = names.length - LISTED_NAMES;
    return `${names.slice(0, LISTED_NAMES).join(', ')} and ${rest} more`;
  }
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The reason a sketch with no closed profile has none, as a clause, when the
 * profile analysis names one: an error that voids the boundary, or a gap just
 * outside the healing tolerance. A merely open outline returns null, which
 * the guidance already says as "not closed".
 */
export function extrudeProfileProblem(
  diagnostics: readonly Pick<SketchProfileDiagnostic, 'code' | 'severity'>[]
): string | null {
  const codes = new Set(
    diagnostics
      .filter(
        (diagnostic) =>
          diagnostic.severity === 'error' ||
          diagnostic.code === 'gap-within-tolerance'
      )
      .map((diagnostic) => diagnostic.code)
  );
  if (codes.has('self-intersection')) return 'an outline crosses itself';
  if (codes.has('degenerate-entity'))
    return 'it has a zero-length or zero-radius entity';
  if (codes.has('unresolved-parameter')) return 'a dimension does not resolve';
  if (codes.has('unresolved-outline')) return 'a text outline is not ready';
  if (codes.has('gap-within-tolerance'))
    return 'two endpoints almost meet — join them';
  return null;
}

/**
 * The lane sentence for Extrude when no sketch could be chosen for it.
 *
 * "Click a shaded closed sketch profile to arm it" was the only answer, even
 * when no sketch had a closed profile to shade: an open outline read as a
 * dead tool. The sentence names the open sketch and what to do about it.
 *
 * `sketches` are the sketches the viewport shows — the only ones a profile
 * can be clicked in. Sketches a feature consumed hide themselves; calling
 * them "not closed" was false and pushed the sketch that mattered off the
 * end of the line. `hidden` counts them, for when nothing is shown.
 */
export function extrudeSketchGuidance(
  sketches: readonly ExtrudeSketchState[],
  hidden = 0
): string {
  const open = sketches.filter((sketch) => !sketch.closed);
  const openNames = open.map((s) => s.name);
  const closed = sketches.filter((sketch) => sketch.closed).map((s) => s.name);
  if (sketches.length === 0) {
    return hidden > 0
      ? 'Extrude: every sketch is hidden — show one from History to extrude its profiles.'
      : 'Extrude: draw a sketch with a closed outline first.';
  }
  const only = open.length === 1 ? open[0]! : null;
  if (only?.problem) {
    const why = `Extrude: ${only.name} has no closed profile — ${only.problem}.`;
    return closed.length === 0
      ? why
      : `${why} Click a shaded profile in ${listNames(closed)} instead.`;
  }
  if (closed.length === 0) {
    return only
      ? `Extrude: ${only.name} is not closed — close its outline to extrude it.`
      : `Extrude: ${listNames(openNames)} are not closed — close an outline to extrude it.`;
  }
  if (open.length > 0) {
    return `Extrude: ${listNames(openNames)} ${open.length === 1 ? 'is' : 'are'} not closed — click a shaded profile in ${listNames(closed)}, or close the outline.`;
  }
  return 'Extrude: click a shaded profile in the sketch to extrude it.';
}

/**
 * Extrude's view of the part's sketches: the shown ones, with whether each
 * has a closed profile and why not, plus how many are hidden. Only shown
 * sketches have profiles to click; a consumed sketch hides itself and is
 * neither "not closed" nor the sole sketch Extrude should pick.
 */
export function extrudeSketchStates<Id extends string>(
  options: readonly { sketchId: Id; name: string }[],
  shown: (sketchId: Id) => boolean,
  viewOf: (
    sketchId: Id
  ) =>
    | { regions: readonly unknown[]; profileProblem?: string | null }
    | undefined
): {
  sketches: (ExtrudeSketchState & { sketchId: Id })[];
  hidden: number;
} {
  const visible = options.filter((option) => shown(option.sketchId));
  return {
    sketches: visible.map((option) => {
      const view = viewOf(option.sketchId);
      return {
        sketchId: option.sketchId,
        name: option.name,
        closed: Boolean(view?.regions.length),
        problem: view?.profileProblem ?? null
      };
    }),
    hidden: options.length - visible.length
  };
}
