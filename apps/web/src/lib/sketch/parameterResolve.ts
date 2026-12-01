/**
 * Re-solves the sketches a change of parameter values drives. The document
 * stores each sketch's solved coordinates and the rebuild extrudes from
 * them, so a relation whose value now reads differently (a dimension, an
 * offset, a pattern's spacing or step) leaves stale geometry behind unless
 * the sketch is solved again and the result stored with the change.
 *
 * Every path that moves parameter values runs this: a parameter set, a
 * configuration row switch or active-row cell, an assistant patch, and the
 * read-only documents built for another row (a share link's row, a view or
 * component on a row, a row's export). The returned commands are
 * `sketch.object.update`s marked as the re-solve's own out of band
 * (`parameterResolvedSketchUpdate`), so a recorded entry replays to the
 * same geometry without a solver and Tweak's undo can tell them from a
 * user's own sketch edit.
 */
import {
  parameterResolvedSketchUpdate,
  type AnyCommand
} from '@openzcad/command-system';
import {
  getParameterScope,
  listNodesByKind,
  resolveParamValue,
  updateSketchObjects,
  type SketchObjectUpdateInput
} from '@openzcad/document-core';
// Type-only on purpose: a value import would pull the WASM-bearing module
// into the main bundle and fail the build's bundle-size check.
import type {
  ConfigurationRowSketchSolve,
  SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import type {
  ParamValue,
  ProjectDocument,
  SketchId,
  SketchNode
} from '@openzcad/shared';
import { isFeatureSuppressed, ownEntry } from '@openzcad/shared';
import { solveStatusLabel, solvedSketchUpdates } from './applySolve';
import { sketchesDrivenByParameterEdit } from './constraints';

/**
 * Solves one sketch. `signal`, when given, drops the solve once the caller
 * has left (a configuration row's background check, cancelled): a solve
 * still queued in the worker never runs.
 */
export type SolveSketch = (
  document: ProjectDocument,
  sketchId: SketchId,
  options?: { signal?: AbortSignal }
) => Promise<SketchSolveOutcome>;

export type ParameterResolveOutcome =
  | {
      ok: true;
      /** `after` with every driven sketch's solved geometry stored. */
      document: ProjectDocument;
      /** The commands that store it, to run in the same history entry. */
      commands: AnyCommand[];
    }
  | { ok: false; sketch: SketchNode; reason: string };

/** A parameter value reader for one document's own scope and units. */
export function parameterValueReader(
  document: ProjectDocument
): (value: ParamValue) => number | undefined {
  const { scope } = getParameterScope(document);
  return (value) => {
    try {
      return resolveParamValue(value, scope, 'sketch value', document.units);
    } catch {
      return undefined;
    }
  };
}

/**
 * Whether a sketch holds a linked projection (I01). The solver pins such an
 * object where its model edge was last projected, but a value change can
 * move that edge: solving here would hold the old position against the new
 * values and refuse a valid change. The exact rebuild re-projects the edge
 * and solves the sketch's other objects against it on every build
 * (`resolveSketchProjectionsAtHistory`), so it is left to the rebuild.
 */
function hasLinkedProjection(
  document: ProjectDocument,
  sketch: SketchNode
): boolean {
  return sketch.objectIds.some((objectId) => {
    const node = ownEntry(document.nodes, objectId);
    return (
      node?.kind === 'sketch-object' && node.data.projection?.mode === 'linked'
    );
  });
}

/**
 * The sketches of `after` that `before` already had and whose relations
 * read differently under `after`'s parameter values. A sketch the change
 * itself adds was authored under the new values and has nothing stale; one
 * with a linked projection is solved by the rebuild instead.
 */
export function sketchesDrivenByValueChange(
  before: ProjectDocument,
  after: ProjectDocument
): SketchNode[] {
  return sketchesDrivenByParameterEdit(
    listNodesByKind(after, 'sketch').filter(
      (sketch) =>
        ownEntry(before.nodes, sketch.id)?.kind === 'sketch' &&
        !hasLinkedProjection(after, sketch)
    ),
    parameterValueReader(before),
    parameterValueReader(after)
  );
}

/**
 * Solves each sketch the change from `before` to `after` drives, in turn,
 * and stores the solved geometry. Refuses (naming the sketch) when a solve
 * does not converge or rolls back, so a caller commits nothing rather than
 * geometry the new values contradict. `isCurrent` lets a caller give up
 * between solves once its document has moved on.
 */
export async function resolveSketchesForValueChange(
  before: ProjectDocument,
  after: ProjectDocument,
  solve: SolveSketch,
  isCurrent: () => boolean = () => true
): Promise<ParameterResolveOutcome | null> {
  const solved = await solveDrivenSketches(
    sketchesDrivenByValueChange(before, after),
    after,
    solve,
    isCurrent
  );
  if (!solved) return null;
  if (!solved.ok)
    return { ok: false, sketch: solved.sketch, reason: solved.reason };
  return {
    ok: true,
    document: solved.document,
    commands: solved.updates.map((payload) =>
      parameterResolvedSketchUpdate(payload)
    )
  };
}

/**
 * Solves each of `sketches` in turn from `after`, each against the ones
 * before it solved, and stores what moved. A sketch's moved objects are
 * stored at once (`updateSketchObjects`): one document clone per sketch,
 * never one per object, which a patterned sketch has many of.
 */
async function solveDrivenSketches(
  sketches: readonly SketchNode[],
  after: ProjectDocument,
  solve: SolveSketch,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<
  | { ok: true; document: ProjectDocument; updates: SketchObjectUpdateInput[] }
  | { ok: false; sketch: SketchNode; reason: string; status: string }
  | null
> {
  let document = after;
  const updates: SketchObjectUpdateInput[] = [];
  for (const sketch of sketches) {
    if (!isCurrent()) return null;
    const outcome = await (signal
      ? solve(document, sketch.sketchId, { signal })
      : solve(document, sketch.sketchId));
    if (!isCurrent()) return null;
    if (!outcome.converged || outcome.rolledBack) {
      return {
        ok: false,
        sketch,
        reason: `${sketch.name} is ${solveStatusLabel(outcome)}.`,
        status: solveStatusLabel(outcome)
      };
    }
    const moved = solvedSketchUpdates(document, sketch.sketchId, outcome);
    document = updateSketchObjects(document, moved);
    updates.push(...moved);
  }
  return { ok: true, document, updates };
}

/**
 * The same, for a document that is only shown or exported (another row's
 * build): its geometry is solved but nothing is recorded, and a sketch that
 * does not settle refuses the build with the reason. Once `signal` aborts,
 * no further sketch is solved: the build rejects with an `AbortError`
 * before the next one, so a caller that left (a drawing closed while its
 * pinned rows were prepared) frees the geometry worker at once.
 */
export async function resolvedForDisplay(
  before: ProjectDocument,
  after: ProjectDocument,
  solve: SolveSketch,
  signal?: AbortSignal
): Promise<ProjectDocument> {
  return (await solvedConfigurationRow(before, after, solve, signal)).document;
}

/**
 * F06 (#2464): `resolvedForDisplay` as the exact kernel's builds of another
 * row run it (`ExactKernelAdapterOptions.solveConfigurationRowSketches`).
 * Beside the solved row it names every sketch the row may drive, and the
 * writes that solved it, so the adapter can tell a row whose build fails in
 * one of them, and store the solve for the row's next build.
 *
 * Those sketches are the ones solved here and every sketch with a linked
 * projection (`hasLinkedProjection`): the rebuild solves those against the
 * row's own edges, and a row that moves an edge can leave one unsolvable.
 *
 * A sketch whose own feature the row suppresses is neither: the exact
 * build skips a suppressed feature, so the row's build never reads it, and
 * suppressing a sketch that does not settle in a row is how that row is
 * exported without it (`isFeatureSuppressed`, as the build loop reads it).
 */
/** The sketches whose own sketch feature `document` suppresses. */
function suppressedSketchIds(document: ProjectDocument): Set<SketchId> {
  const ids = new Set<SketchId>();
  for (const feature of listNodesByKind(document, 'feature'))
    if (feature.data.featureKind === 'sketch' && isFeatureSuppressed(feature))
      ids.add(feature.data.sketchId);
  return ids;
}

export async function solvedConfigurationRow(
  before: ProjectDocument,
  after: ProjectDocument,
  solve: SolveSketch,
  signal?: AbortSignal
): Promise<ConfigurationRowSketchSolve> {
  if (after === before)
    return { document: after, drivenSketchIds: [], updates: [] };
  const suppressed = suppressedSketchIds(after);
  const built = (sketch: SketchNode) => !suppressed.has(sketch.sketchId);
  const solving = sketchesDrivenByValueChange(before, after).filter(built);
  const linked = listNodesByKind(after, 'sketch').filter(
    (sketch) =>
      ownEntry(before.nodes, sketch.id)?.kind === 'sketch' &&
      built(sketch) &&
      hasLinkedProjection(after, sketch)
  );
  const outcome = await solveDrivenSketches(
    solving,
    after,
    solve,
    () => !signal?.aborted,
    signal
  );
  if (signal?.aborted) {
    const aborted = new Error('The build was cancelled.');
    aborted.name = 'AbortError';
    throw aborted;
  }
  if (!outcome) return { document: after, drivenSketchIds: [], updates: [] };
  // The sketch is named on the error, so an export can name the part it
  // leaves out by that sketch (`ConfigurationRowSketchSolve`).
  if (!outcome.ok)
    throw Object.assign(new Error(outcome.reason), {
      sketchId: outcome.sketch.sketchId,
      status: outcome.status
    });
  return {
    document: outcome.document,
    drivenSketchIds: [...solving, ...linked].map((sketch) => sketch.sketchId),
    updates: outcome.updates
  };
}
