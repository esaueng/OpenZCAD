import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import type { SplitInput } from '@openzcad/document-core';
import {
  allSplitSides,
  toBodyId,
  createId,
  type BodyId,
  type FeatureId,
  type ModelingPlaneReference,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * M11 (schema v169): which pieces a Split by several tools cuts a body into
 * is known only once the kernel has cut it, but the Split stores its pieces
 * (one body each) when it is made. So a Split request first stores every
 * cell its tools could cut (or the cells a build of the same tools last
 * found), and a build that finds other pieces refuses with
 * `split_pieces_changed` and the pieces it found. The preview remembers them
 * here and builds again with them, so the frame Done commits stores exactly
 * the pieces the body fills.
 */
const found = new Map<string, readonly string[]>();
/** Enough for every Split a session previews; the oldest go first. */
const MAX_REMEMBERED = 64;

function key(
  targetBodyId: BodyId,
  plane: ModelingPlaneReference,
  tools: readonly ModelingPlaneReference[]
): string {
  return JSON.stringify([targetBodyId, plane, tools]);
}

/** The pieces to store for these tools: the last build's, else every cell. */
export function knownSplitSides(
  targetBodyId: BodyId,
  plane: ModelingPlaneReference,
  tools: readonly ModelingPlaneReference[]
): string[] {
  return [
    ...(found.get(key(targetBodyId, plane, tools)) ??
      allSplitSides(tools.length + 1))
  ];
}

/** Remembers the pieces a build of these tools found. */
export function rememberSplitSides(
  targetBodyId: BodyId,
  plane: ModelingPlaneReference,
  tools: readonly ModelingPlaneReference[],
  sides: readonly string[]
): void {
  const at = key(targetBodyId, plane, tools);
  found.delete(at);
  found.set(at, [...sides]);
  while (found.size > MAX_REMEMBERED) {
    found.delete(found.keys().next().value!);
  }
}

/**
 * The pieces a build found for Split `featureId` when they differ from the
 * ones it stores, else null.
 */
export function splitPiecesFound(
  derived: ProjectDocument['derived'],
  featureId: FeatureId
): string[] | null {
  const warning = derived.featureWarnings?.find(
    (entry) =>
      entry.featureId === featureId &&
      entry.kernelRefusal?.code === 'split_pieces_changed' &&
      Array.isArray(entry.kernelRefusal.pieces)
  );
  return warning?.kernelRefusal?.pieces
    ? [...warning.kernelRefusal.pieces]
    : null;
}

/**
 * A new Split's command again, storing `sides` instead of the cells it
 * guessed. Its feature, its first two bodies and as many further pieces as
 * still exist keep their ids, so the frame built from it is judged against
 * the same result body the first build named (and Done commits that frame).
 */
export function splitCommandWithSides(
  command: AnyCommand,
  sides: readonly string[]
): AnyCommand {
  const payload = command.payload as SplitInput;
  if (command.kind !== 'feature.split' || !payload.ids) {
    throw new Error('Only a new Split stores its pieces again.');
  }
  const had = payload.ids.moreBodyIds ?? [];
  const more = Array.from(
    { length: Math.max(sides.length - 2, 0) },
    (_, index) => had[index] ?? toBodyId(createId('body'))
  );
  const { moreBodyIds: _more, ...ids } = payload.ids;
  return commandFactories.splitBody({
    ...payload,
    pieceSides: [...sides],
    ids: { ...ids, ...(more.length ? { moreBodyIds: more } : {}) }
  });
}

/** Forgets every remembered build (tests). */
export function forgetSplitSides(): void {
  found.clear();
}
