import type { BodyId } from '@openzcad/shared';

/** What is read of a cut body here: whether the plane crosses it. */
interface CutBody {
  /** The faces lying in the plane, where it crosses the body exactly. */
  cutFaces?: readonly number[];
  /** Why the body is cut from its mesh, where the kernel cut it inexactly. */
  approximate?: string;
  /** Whether the kernel says the plane crosses it (`DrawingSectionBody`). */
  crossed?: true;
}

/**
 * A section plane's cut as the view's row (the active row, or the view's
 * own Configuration) answered it: its cut bodies, or why it has none.
 * `missed` says the plane crosses none of the bodies asked of it, as
 * opposed to a cut that failed.
 */
export type SectionPlaneCut<B extends CutBody = CutBody> =
  { bodies: Readonly<Record<string, B>> } | { refusal: string; missed?: true };

/** #2840 (PR 3): a pinned part's body cut in its own row's build. */
export interface SectionPartCut<B extends CutBody = CutBody> {
  rowKey: string;
  body: B;
}

/** One body of a section view as drawn: from its own row's cut, or not. */
export interface SectionViewBody<B extends CutBody = CutBody> {
  body: B;
  /** The part row it is cut in; absent when the view's row cuts it. */
  rowKey?: string;
}

/**
 * Whether the plane crosses a cut body: as the kernel says, or as a face in
 * the plane or an approximate cut (always of a crossed body) shows.
 */
function crossed(body: CutBody): boolean {
  return (
    body.crossed === true ||
    (body.cutFaces?.length ?? 0) > 0 ||
    body.approximate !== undefined
  );
}

/**
 * The bodies a section view draws, each from its pinned part's own cut
 * where it has one and otherwise from the plane's cut, or why it is not
 * drawn. A body the plane's cut does not hold is left out of the map: the
 * caller refuses to draw a view that would miss one.
 *
 * #2900: where the plane misses every body the view's row cuts (it crosses
 * none of them, nothing failed), a view whose every body is cut in its own
 * part row, at least one of them crossed, is drawn from those cuts alone:
 * the plane's cut held nothing the view draws. Any other refusal, or a
 * body left to the view's row, keeps the view refused: what lies behind
 * the plane is not known of a miss.
 */
export function sectionViewCut<B extends CutBody>(
  bodyIds: readonly BodyId[],
  plane: SectionPlaneCut<B> | undefined,
  parts: ReadonlyMap<BodyId, SectionPartCut<B>> | undefined
): { bodies: Map<BodyId, SectionViewBody<B>> } | { refusal: string } {
  if (plane && 'bodies' in plane) {
    const bodies = new Map<BodyId, SectionViewBody<B>>();
    for (const id of bodyIds) {
      const part = parts?.get(id);
      const body = part?.body ?? plane.bodies[id];
      if (body) bodies.set(id, part ? { body, rowKey: part.rowKey } : { body });
    }
    return { bodies };
  }
  if (
    plane?.missed === true &&
    bodyIds.length > 0 &&
    bodyIds.every((id) => parts?.has(id)) &&
    bodyIds.some((id) => crossed(parts!.get(id)!.body))
  )
    return {
      bodies: new Map(
        bodyIds.map((id) => {
          const { body, rowKey } = parts!.get(id)!;
          return [id, { body, rowKey }];
        })
      )
    };
  return { refusal: plane?.refusal || 'The section could not be cut.' };
}
