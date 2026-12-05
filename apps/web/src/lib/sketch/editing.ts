import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  findSketch,
  getParameterScope,
  listFeaturesInOrder,
  resolveParamValue
} from '@openzcad/document-core';
import type {
  SketchSolveAnchor,
  SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import { MODEL_LENGTH_TOLERANCE, ownEntry } from '@openzcad/shared';
import type {
  EntityId,
  ParamValue,
  ProjectDocument,
  SketchId,
  SketchObjectData
} from '@openzcad/shared';
import { affectedFeatureTargets } from '../affectedFeatureTargets';
import { formatDocumentLength } from '../displayUnits';
import {
  FeatureBuildError,
  validatedFeatureRejection
} from '../featureValidation';
import { solvedSketchCommands, solveStatusLabel } from './applySolve';

function apply(document: ProjectDocument, commands: AnyCommand[]) {
  return commands.reduce((current, command) => {
    command.validate(current);
    return command.apply(current);
  }, document);
}

export interface SketchEditValidation {
  isCurrent(): boolean;
  checkCandidate(document: ProjectDocument): Promise<void>;
}

/** Check the same exact downstream branch that a sketch edit will rebuild. */
export async function checkSketchEdit(
  base: ProjectDocument,
  sketchId: SketchId,
  commands: AnyCommand[],
  derive: (document: ProjectDocument) => Promise<ProjectDocument['derived']>,
  checkCandidate?: (document: ProjectDocument) => Promise<void>
) {
  const document = apply(base, commands);
  if (checkCandidate) await checkCandidate(document);
  const source = listFeaturesInOrder(document).find(
    (feature) =>
      feature.data.featureKind === 'sketch' &&
      feature.data.sketchId === sketchId
  );
  const targets = source
    ? affectedFeatureTargets(document, source.featureId)
    : [];
  if (!targets.length) return undefined;
  const derived = await derive(document);
  for (const target of targets) {
    const refusal = validatedFeatureRejection({
      ...target,
      warnings: derived.warnings,
      featureWarnings: derived.featureWarnings,
      bodyPresent: Boolean(
        ownEntry(derived.bodyRepresentations, target.resultBodyId)
      ),
      documentMoved: false,
      unit: document
    });
    if (refusal)
      throw new FeatureBuildError(
        `${target.featureName}: ${refusal.message} The sketch edit was not saved.`,
        target.featureId,
        target.featureName
      );
  }
  return derived;
}

/** The live interaction state re-read after an async validate. Only the sketch branch carries a session. */
export type SketchEditSession = {
  mode: string;
  session?: {
    sketchId: string | null;
    selectedObjectId: string | null;
  };
};

/**
 * The race guard in `commitSketchEdit` (App.tsx): after validation awaits a
 * worker round-trip, the edit applies only when the live document and sketch
 * session still match the validated base. Returns the user-facing message
 * when the edit must be refused, or null when it may proceed. Nothing is
 * committed either way — the message is the whole point, so a typed edit can
 * never vanish silently.
 *
 * The parameter shape is structural on purpose: the live interaction state is
 * a wide union, and only the sketch branch carries a session.
 */
export function sketchEditRaceRefusal(
  base: { projectId: string; version: number },
  sketchId: SketchId,
  live: { projectId: string; version: number } | null | undefined,
  current: SketchEditSession,
  objectId?: string
): string | null {
  if (
    !live ||
    live.projectId !== base.projectId ||
    live.version !== base.version ||
    current.mode !== 'sketch' ||
    current.session?.sketchId !== sketchId ||
    (objectId !== undefined && current.session?.selectedObjectId !== objectId)
  ) {
    return 'The sketch changed while applying the edit; no change was saved. Retry.';
  }
  return null;
}

/** Solve an entity edit without silently replacing the values the user entered. */
export async function sketchEntityEditCommands(
  base: ProjectDocument,
  sketchId: SketchId,
  objectId: EntityId,
  data: SketchObjectData,
  solve: (
    document: ProjectDocument,
    sketchId: SketchId,
    anchor?: SketchSolveAnchor
  ) => Promise<SketchSolveOutcome>
): Promise<AnyCommand[]> {
  return sketchEntitiesEditCommands(
    base,
    sketchId,
    [{ objectId, data }],
    solve
  );
}

/**
 * Several objects' new data as one edit, solved together: a composite's
 * resize moves all its sides and helpers at once, so no intermediate state
 * (one side moved, its neighbours not) ever reaches the solver. Every value
 * the caller asked for must survive the solve, as for a single edit.
 */
export async function sketchEntitiesEditCommands(
  base: ProjectDocument,
  sketchId: SketchId,
  updates: readonly { objectId: EntityId; data: SketchObjectData }[],
  solve: (
    document: ProjectDocument,
    sketchId: SketchId,
    anchor?: SketchSolveAnchor
  ) => Promise<SketchSolveOutcome>,
  label?: string,
  /** Relation changes that ride the same edit, applied before the solve. */
  relations: readonly AnyCommand[] = [],
  /**
   * S05: every position field must land as asked, including the ones the
   * edit left as they were. A rigid move of several entities is broken
   * just as much by a member sliding along an axis the drag did not move.
   */
  options: { everyField?: boolean } = {}
): Promise<AnyCommand[]> {
  const befores = updates.map(({ objectId }) => {
    const before = ownEntry(base.nodes, objectId);
    if (before?.kind !== 'sketch-object')
      throw new Error('The selected geometry is no longer available.');
    return before;
  });
  const commands = [
    ...updates.map(({ objectId, data }) =>
      commandFactories.updateSketchObject(
        { sketchId, objectId, data },
        label ?? `Edit ${data.objectKind}`
      )
    ),
    ...relations
  ];
  const prospective = apply(base, commands);
  if (!findSketch(prospective, sketchId)?.constraints?.length) return commands;
  const outcome = await solve(prospective, sketchId);
  if (!outcome.converged || outcome.rolledBack) {
    throw new Error(
      `${solveStatusLabel(outcome)}. Edit or remove the listed constraints before changing this geometry.`
    );
  }
  const solved = solvedSketchCommands(prospective, sketchId, outcome);
  const everyField = options.everyField === true;
  const firstMiss = unkeptRequest(
    prospective,
    solved,
    updates,
    befores,
    everyField
  );
  if (!firstMiss) return [...commands, ...solved];
  // A free solve settled by moving what the user changed, say a pattern's
  // source back toward its instances. Hold the edited entities where they
  // were put and let the rest follow; refuse only if that cannot settle.
  const held = await solve(prospective, sketchId, {
    objectIds: updates.map(({ objectId }) => objectId)
  });
  let miss = firstMiss;
  if (held.converged && !held.rolledBack) {
    const followed = solvedSketchCommands(prospective, sketchId, held);
    const heldMiss = unkeptRequest(
      prospective,
      followed,
      updates,
      befores,
      everyField
    );
    if (!heldMiss) return [...commands, ...followed];
    miss = heldMiss;
  }
  throw new SketchEditUnkeptError(unkeptRequestMessage(prospective, miss));
}

/**
 * Thrown when the solve cannot keep a value the edit asked for: a
 * constraint holds it where it was. Nothing is committed.
 */
export class SketchEditUnkeptError extends Error {
  override name = 'SketchEditUnkeptError';
}

/**
 * S05: a multi-selection dragged by one rigid offset, as one edit. Every
 * member's moved data is solved together through the single-entity edit
 * path (one solve, no second solver path), so relations among the members
 * hold by construction, geometry outside the selection follows, and
 * driving dimensions stay as written. When a lock or a dimension to
 * geometry that cannot follow holds any member, the whole selection holds
 * and the refusal says so; nothing is torn apart or committed.
 */
export async function sketchSelectionMoveCommands(
  base: ProjectDocument,
  sketchId: SketchId,
  updates: readonly { objectId: EntityId; data: SketchObjectData }[],
  solve: (
    document: ProjectDocument,
    sketchId: SketchId,
    anchor?: SketchSolveAnchor
  ) => Promise<SketchSolveOutcome>
): Promise<{ label: string; commands: AnyCommand[] }> {
  if (!updates.length) throw new Error('Nothing is selected to move.');
  const sketch = findSketch(base, sketchId);
  for (const { objectId } of updates) {
    if (!sketch?.objectIds.includes(objectId))
      throw new Error('The selected geometry is no longer available.');
  }
  const label = `Move ${updates.length} entities`;
  try {
    return {
      label,
      commands: await sketchEntitiesEditCommands(
        base,
        sketchId,
        updates,
        solve,
        label,
        [],
        { everyField: true }
      )
    };
  } catch (error) {
    if (error instanceof SketchEditUnkeptError) {
      throw new SketchEditUnkeptError(
        'A constraint holds part of the selection where it is (a lock, or a dimension to geometry that cannot follow). Remove or edit it to move the selection; nothing was moved.'
      );
    }
    throw error;
  }
}

/** A requested value the solve did not keep, and where it landed. */
interface UnkeptRequest {
  /** `Point 1 Y` for a spline point; absent for a top-level field. */
  label?: string;
  requested: number;
  /** Absent when the solve left no such point at all. */
  actual?: number;
}

function unkeptRequestMessage(
  document: ProjectDocument,
  miss: UnkeptRequest
): string {
  if (!miss.label) {
    return 'A constraint controls a value you changed. Edit its dimension below or remove that constraint; no change was saved.';
  }
  const requested = formatDocumentLength(document, miss.requested);
  const landed =
    miss.actual === undefined
      ? undefined
      : formatDocumentLength(document, miss.actual);
  // Two values that print alike would read as a contradiction: name the
  // point and axis without the pair.
  const where =
    landed === undefined
      ? `${requested} was not kept`
      : landed === requested
        ? 'the requested value was not kept'
        : `it stays at ${landed}, not the requested ${requested}`;
  return `A constraint controls ${miss.label}: ${where}. Edit or remove that constraint; no change was saved.`;
}

/**
 * The first value the edit asked for that the solve's commands did not
 * keep, or undefined when every one survives. Spline points are compared
 * one coordinate at a time: a solve that restores one constrained point
 * while keeping the others has still discarded part of the edit (#2173).
 */
function unkeptRequest(
  prospective: ProjectDocument,
  solved: AnyCommand[],
  updates: readonly { objectId: EntityId; data: SketchObjectData }[],
  befores: readonly { data: SketchObjectData }[],
  everyField = false
): UnkeptRequest | undefined {
  const after = apply(prospective, solved);
  const scope = getParameterScope(prospective).scope;
  const resolve = (value: ParamValue) =>
    resolveParamValue(value, scope, undefined, prospective.units);
  for (const [index, { objectId, data }] of updates.entries()) {
    const before = befores[index]!;
    const result = ownEntry(after.nodes, objectId);
    if (result?.kind !== 'sketch-object') continue;
    for (const [key, requested] of Object.entries(data)) {
      const previous = (before.data as unknown as Record<string, unknown>)[key];
      const actual = (result.data as unknown as Record<string, unknown>)[key];
      if (
        key === 'points' &&
        data.objectKind === 'spline' &&
        result.data.objectKind === 'spline'
      ) {
        const miss = unkeptSplinePoint(
          data.points,
          before.data.objectKind === 'spline' && !everyField
            ? before.data.points
            : [],
          result.data.points,
          resolve
        );
        if (miss) return miss;
        continue;
      }
      if (
        (requested === previous && !everyField) ||
        requested === actual ||
        !(typeof requested === 'number' || typeof requested === 'string') ||
        !(typeof actual === 'number' || typeof actual === 'string')
      )
        continue;
      // Match the solve-to-command boundary's tolerance. Expressions which
      // resolve to the requested result remain valid driving inputs.
      const wanted = resolve(requested);
      const landed = resolve(actual);
      if (requested !== previous) {
        if (Math.abs(wanted - landed) > 1e-9) {
          return { requested: wanted, actual: landed };
        }
        continue;
      }
      // A field the edit left alone, checked only for a rigid move, may
      // carry solver roundoff (an arc's angles rebuilt from its points far
      // from the origin). It is held to the model's length tolerance in
      // model units: an angle by how far it moves the point it places, so a
      // huge arc cannot swing its end off by a visible distance unnoticed.
      const drift = key.endsWith('Deg')
        ? Math.abs(wanted - landed) *
          (Math.PI / 180) *
          angleReach(result.data, resolve)
        : Math.abs(wanted - landed);
      if (!(drift <= MODEL_LENGTH_TOLERANCE)) {
        return { requested: wanted, actual: landed };
      }
    }
  }
  return undefined;
}

/**
 * How far from its centre an object's angle fields place a point, in model
 * units: the radius an arc's end angles turn, an ellipse's larger radius,
 * half a rectangle's diagonal, a text's run. One unit when none applies.
 */
function angleReach(
  data: SketchObjectData,
  resolve: (value: ParamValue) => number
): number {
  const size = (() => {
    switch (data.objectKind) {
      case 'arc':
      case 'circle':
      case 'polygon':
        return Math.abs(resolve(data.radius));
      case 'ellipse':
        return Math.max(
          Math.abs(resolve(data.radiusX)),
          Math.abs(resolve(data.radiusY))
        );
      case 'rectangle':
        return Math.hypot(resolve(data.width), resolve(data.height)) / 2;
      case 'text':
        return Math.abs(resolve(data.size)) * Math.max(1, data.text.length);
      default:
        return 1;
    }
  })();
  return Number.isFinite(size) && size > 1 ? size : 1;
}

/**
 * The first spline coordinate the user changed that did not land within the
 * model's length tolerance. A coordinate the user left alone may follow the
 * solve; a point count the solve changed keeps nothing that was asked for.
 */
function unkeptSplinePoint(
  requested: readonly { x: ParamValue; y: ParamValue }[],
  previous: readonly { x: ParamValue; y: ParamValue }[],
  actual: readonly { x: ParamValue; y: ParamValue }[],
  resolve: (value: ParamValue) => number
): UnkeptRequest | undefined {
  for (const [index, point] of requested.entries()) {
    for (const axis of ['x', 'y'] as const) {
      const wanted = point[axis];
      if (wanted === previous[index]?.[axis]) continue;
      const landed = actual[index]?.[axis];
      const label = `Point ${index + 1} ${axis.toUpperCase()}`;
      const wantedValue = resolve(wanted);
      if (landed === undefined) return { label, requested: wantedValue };
      if (wanted === landed) continue;
      const landedValue = resolve(landed);
      if (!(Math.abs(wantedValue - landedValue) <= MODEL_LENGTH_TOLERANCE)) {
        return { label, requested: wantedValue, actual: landedValue };
      }
    }
  }
  return undefined;
}
