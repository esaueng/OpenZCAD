import type {
  EdgePick,
  HandleSpec,
  InPlacePanelState,
  InPlaceSlots
} from './tools';

/**
 * #2273: which face each setback of a two-distance chamfer lands on. The
 * kernel puts Distance on the first face it lists for an edge and Second
 * distance on the second (`EdgePick.faces`). `both` when every picked edge
 * names the same two; otherwise `each` edge's first face, where known.
 */
export function chamferSetbackFaces(
  edges: readonly Pick<EdgePick, 'faces'>[],
  shape: string | undefined
): { both?: readonly [string, string]; each?: (string | undefined)[] } {
  if (shape !== 'two') return {};
  const both = edges[0]?.faces;
  return both &&
    edges.every(({ faces }) => faces?.[0] === both[0] && faces[1] === both[1])
    ? { both }
    : { each: edges.map(({ faces }) => faces?.[0]) };
}

/**
 * A chamfer's handles, its two distances named by the faces they are measured
 * on when every picked edge agrees on them: Distance reads "Right face" and
 * Second distance "Top face". The face is the name, not an addition to it:
 * the Options panel sets two values to a row, and a longer name is cut off
 * just where the face is. The chip, keypad and Options row all read a
 * handle's label, and Swap the two faces trades only the numbers, so each
 * name stays with its face.
 */
export function chamferSetbackLabels(
  handles: HandleSpec[],
  edges: readonly Pick<EdgePick, 'faces'>[],
  shape: string | undefined
): HandleSpec[] {
  const faces = chamferSetbackFaces(edges, shape).both;
  if (!faces) return handles;
  return handles.map((handle) =>
    handle.valueId === 'distance'
      ? { ...handle, label: faces[0] }
      : handle.valueId === 'distance2'
        ? { ...handle, label: faces[1] }
        : handle
  );
}

/**
 * Where each edge's Distance lands, by its number in the edge list, when the
 * edges disagree and the values cannot be named: "Distance per edge: 1 on
 * Right face · 2 on Top face". Second distance takes each edge's other face.
 */
export function chamferSetbackSummary(
  state: InPlacePanelState,
  _units: unknown,
  slots?: InPlaceSlots
): string | null {
  const each = chamferSetbackFaces(
    slots?.edges ?? [],
    state.options.shape
  ).each?.flatMap((face, index) => (face ? [`${index + 1} on ${face}`] : []));
  return each?.length ? `Distance per edge: ${each.join(' · ')}` : null;
}
