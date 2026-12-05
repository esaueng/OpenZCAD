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
  SketchConstraintData,
  SketchId,
  SketchObjectData
} from '@openzcad/shared';
import { affectedFeatureTargets } from '../affectedFeatureTargets';
import { formatDocumentLength } from '../displayUnits';
import {
  FeatureBuildError,
  validatedFeatureRejection
} from '../featureValidation';
import {
  solvedSketchCommands,
  solvedSketchUpdates,
  solveStatusLabel
} from './applySolve';
import {
  SKETCH_DRAG_RELATION_NAMES,
  sketchRelationStated,
  type SketchDragRelationKind
} from './dragRelations';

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

/** What a single entity's drag commits, and how the status line names it. */
export interface SketchDragMovePlan {
  commands: AnyCommand[];
  /** The relation the drag added, for showing its glyph (S08 visibility). */
  constraintIds: string[];
  /** The status line when a relation was asked for; null otherwise. */
  status: string | null;
}

const DRAG_RELATION_KINDS: Partial<
  Record<SketchConstraintData['constraintKind'], SketchDragRelationKind>
> = {
  coincident: 'coincident',
  midpoint: 'midpoint',
  'point-on-object': 'on-curve'
};

/**
 * S07: a single entity dragged and released onto a snap, with the relation
 * that snap means (`sketchDragRelation`), as one edit and one undo step. The
 * relation is not added when the sketch already states it, or when the
 * solver finds it redundant with what the sketch already holds (the same
 * settling a drawing commit's inferred relations get). A relation the solve
 * cannot keep is left out and named, and the move lands as a plain move:
 * the drag is never lost to the relation it suggested. With no relation
 * this is `sketchEntityEditCommands`.
 */
export async function sketchDragMoveCommands(
  base: ProjectDocument,
  sketchId: SketchId,
  objectId: EntityId,
  data: SketchObjectData,
  relation: SketchConstraintData | undefined,
  solve: (
    document: ProjectDocument,
    sketchId: SketchId,
    anchor?: SketchSolveAnchor
  ) => Promise<SketchSolveOutcome>
): Promise<SketchDragMovePlan> {
  const plain = () =>
    sketchEntityEditCommands(base, sketchId, objectId, data, solve);
  const kind = relation && DRAG_RELATION_KINDS[relation.constraintKind];
  if (!relation || !kind) {
    return { commands: await plain(), constraintIds: [], status: null };
  }
  const name = SKETCH_DRAG_RELATION_NAMES[kind];
  const moved = `Moved ${data.objectKind}`;
  const holds = async () => ({
    commands: await plain(),
    constraintIds: [],
    status: `${moved}. The sketch already holds it there, so no ${name} relation was added.`
  });
  if (
    sketchRelationStated(
      findSketch(base, sketchId)?.constraints ?? [],
      relation
    )
  )
    return holds();
  const label = `Move ${data.objectKind}`;
  const add = commandFactories.addSketchConstraint(
    { sketchId, constraint: relation },
    label
  );
  const { settleOptionalRelations } = await import('./modify');
  const settled = await settleOptionalRelations(
    base,
    sketchId,
    [commandFactories.updateSketchObject({ sketchId, objectId, data }, label)],
    [add],
    solve
  );
  if (!settled.includes(add)) return holds();
  try {
    const commands = await sketchEntitiesEditCommands(
      base,
      sketchId,
      [{ objectId, data }],
      solve,
      label,
      [add]
    );
    return {
      commands,
      constraintIds: [String(add.payload.ids!.constraintId)],
      status: `${moved}. Added ${name}: select its glyph and press Delete to remove it.`
    };
  } catch (error) {
    const commands = await plain();
    const reason = error instanceof Error ? ` ${error.message}` : '';
    return {
      commands,
      constraintIds: [],
      status: `${moved}. The ${name} relation could not be kept, so none was added.${reason}`
    };
  }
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
  relations: readonly AnyCommand[] = []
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
  const firstMiss = unkeptRequest(prospective, solved, updates, befores);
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
    const heldMiss = unkeptRequest(prospective, followed, updates, befores);
    if (!heldMiss) return [...commands, ...followed];
    miss = heldMiss;
  }
  throw new Error(unkeptRequestMessage(prospective, miss));
}

/**
 * Thrown when a constraint holds geometry an edit moved, so the move cannot
 * be kept. Nothing is committed.
 */
export class SketchEditUnkeptError extends Error {
  override name = 'SketchEditUnkeptError';
}

/**
 * S05: a multi-selection dragged by one rigid offset, as one edit and one
 * undo step, through the same solver, anchor and free solve a single edit
 * uses (no second solver path). Geometry outside the selection follows;
 * driving dimensions stay as written.
 *
 * First every member is held where the drag put it as a whole object (each
 * point, a circle's radius, an ellipse's axes and turn, a spline's points).
 * When that solve does not settle (a deviation an earlier relation left
 * under the write-back cutoff, or roundoff on held points), the move falls
 * back to the free solve main's edit path starts with. Either solve is
 * accepted only when it converged with nothing unsatisfied and the solve's
 * own points for every member (`rigidMoveMiss`) are where the move asked.
 * After the held solve members are written exactly as moved and the rest
 * takes the solve's values; after the free solve everything takes the
 * solve's values, members within the rigid tolerance of where they were
 * put. When neither solve keeps the selection rigid, a lock or a
 * dimension to geometry that cannot follow holds it, and the whole move is
 * refused by name; nothing is torn apart.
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
    const node = ownEntry(base.nodes, objectId);
    if (!sketch?.objectIds.includes(objectId) || node?.kind !== 'sketch-object')
      throw new Error('The selected geometry is no longer available.');
  }
  const label = `Move ${updates.length} entities`;
  // A move that changes nothing (a drag brought back to its start) records
  // nothing at all.
  if (
    updates.every(({ objectId, data }) => {
      const node = ownEntry(base.nodes, objectId);
      return (
        node?.kind === 'sketch-object' &&
        JSON.stringify(node.data) === JSON.stringify(data)
      );
    })
  )
    return { label, commands: [] };
  const commands = updates.map(({ objectId, data }) =>
    commandFactories.updateSketchObject({ sketchId, objectId, data }, label)
  );
  const prospective = apply(base, commands);
  if (!findSketch(prospective, sketchId)?.constraints?.length)
    return { label, commands };
  const members = new Set<string>(updates.map(({ objectId }) => objectId));
  const keeps = (outcome: SketchSolveOutcome) =>
    outcome.converged &&
    !outcome.rolledBack &&
    outcome.classification !== 'unsatisfied' &&
    rigidMoveMiss(prospective, updates, outcome) === undefined;
  const followers = (outcome: SketchSolveOutcome) =>
    solvedSketchUpdates(prospective, sketchId, outcome)
      .filter((payload) => !members.has(payload.objectId))
      .map((payload) =>
        commandFactories.updateSketchObject(payload, 'Solve sketch')
      );
  const held = await solve(prospective, sketchId, {
    objectIds: [...members]
  });
  if (keeps(held))
    return { label, commands: [...commands, ...followers(held)] };
  // The free solve may settle a relation to outside geometry by moving a
  // member within the rigid tolerance (a 1e-7 tilt that keeps a point
  // 10,000 out on a line). Every such member correction is written,
  // however small: under the usual 1e-9 write-back cutoff a 5e-10 tilt
  // still swings a point 10,000 out by 5e-6. Geometry outside the
  // selection keeps the usual cutoff, so solver noise on what the move did
  // not touch records nothing. Only the held solve writes members exactly
  // as moved.
  const free = await solve(prospective, sketchId);
  if (keeps(free)) {
    const corrected = solvedSketchUpdates(prospective, sketchId, free, 0)
      .filter((payload) => members.has(payload.objectId))
      .map((payload) =>
        commandFactories.updateSketchObject(payload, 'Solve sketch')
      );
    return {
      label,
      commands: [...commands, ...corrected, ...followers(free)]
    };
  }
  throw new SketchEditUnkeptError(
    'A constraint holds part of the selection where it is (a lock, or a dimension to geometry that cannot follow). Remove or edit it to move the selection; nothing was moved.'
  );
}

/**
 * How far a solve may leave a sample from where the move asked and still
 * count as not moved: the model's length tolerance, or, where coarser, the
 * float resolution (64 ulps) of the values the sample is computed from. A
 * point placed on an arc is `centre + radius·(cos, sin)(angle)`, so its
 * resolution follows the centre, the radius and the angle, not the point
 * itself. That is an approximation by design: around 1e10 units a double
 * cannot resolve 1e-6, so geometry that far out is checked to about 1e-4.
 */
function pointTolerance(scale: number): number {
  return Math.max(
    MODEL_LENGTH_TOLERANCE,
    64 * Number.EPSILON * Math.max(1, scale)
  );
}

/** A sketch object in the solver's read-back shape, numbers resolved. */
type RigidShape = { kind: string } & Record<string, unknown>;

/** One sample: a point (or a size as one value) and the magnitude behind it. */
interface RigidSample {
  at: number[];
  scale: number;
}

/**
 * The points that fix an object's geometry, with sizes as one-value
 * samples: line ends; a point; a circle's centre and radius; an arc's
 * centre, both ends, the middle of its sweep (so a short arc that flips to
 * the long way round is caught) and radius; an ellipse's centre, both axis
 * tips (a turn shows on whichever axis is long) and radii; every spline
 * point. Null for a kind the solver does not carry.
 */
function rigidSamples(shape: RigidShape): RigidSample[] | null {
  const n = (value: unknown) => Number(value);
  const plain = (...at: number[]): RigidSample => ({
    at,
    scale: Math.max(...at.map(Math.abs))
  });
  const along = (
    cx: number,
    cy: number,
    r: number,
    radians: number
  ): RigidSample => ({
    at: [cx + r * Math.cos(radians), cy + r * Math.sin(radians)],
    scale:
      Math.max(Math.abs(cx), Math.abs(cy)) +
      Math.abs(r) * Math.max(1, Math.abs(radians))
  });
  const rad = (deg: number) => (deg * Math.PI) / 180;
  switch (shape.kind) {
    case 'line':
      return [plain(n(shape.x1), n(shape.y1)), plain(n(shape.x2), n(shape.y2))];
    case 'point':
      return [plain(n(shape.x), n(shape.y))];
    case 'circle':
      return [
        plain(n(shape.centerX), n(shape.centerY)),
        plain(n(shape.radius))
      ];
    case 'arc': {
      const [cx, cy, r] = [n(shape.centerX), n(shape.centerY), n(shape.radius)];
      const start = n(shape.startAngleDeg);
      // The sweep in (0, 360]: an arc whose ends round together reads back
      // as a full turn, not as no sweep at all. Normalised without adding
      // 360 to a positive sweep, which would round a femto-degree arc's
      // sweep away and read it as a full turn.
      let sweep = (n(shape.endAngleDeg) - start) % 360;
      if (sweep < 0) sweep += 360;
      if (sweep === 0) sweep = 360;
      return [
        plain(cx, cy),
        along(cx, cy, r, rad(start)),
        along(cx, cy, r, rad(start + sweep)),
        along(cx, cy, r, rad(start + sweep / 2)),
        plain(r)
      ];
    }
    case 'ellipse': {
      const [cx, cy] = [n(shape.centerX), n(shape.centerY)];
      const [rx, ry] = [n(shape.radiusX), n(shape.radiusY)];
      const turn = rad(n(shape.rotationDeg));
      return [
        plain(cx, cy),
        along(cx, cy, rx, turn),
        along(cx, cy, ry, turn + Math.PI / 2),
        plain(rx),
        plain(ry)
      ];
    }
    case 'spline':
      return (shape.points as { x: unknown; y: unknown }[]).map((p) =>
        plain(n(p.x), n(p.y))
      );
    default:
      return null;
  }
}

/** The requested data in the solver's read-back shape. */
function requestedShape(
  data: SketchObjectData,
  resolve: (value: ParamValue) => number
): RigidShape | null {
  switch (data.objectKind) {
    case 'line':
      return {
        kind: 'line',
        x1: resolve(data.x1),
        y1: resolve(data.y1),
        x2: resolve(data.x2),
        y2: resolve(data.y2)
      };
    case 'point':
      return { kind: 'point', x: resolve(data.x), y: resolve(data.y) };
    case 'circle':
      return {
        kind: 'circle',
        centerX: resolve(data.centerX),
        centerY: resolve(data.centerY),
        radius: resolve(data.radius)
      };
    case 'arc':
      return {
        kind: 'arc',
        centerX: resolve(data.centerX),
        centerY: resolve(data.centerY),
        radius: resolve(data.radius),
        startAngleDeg: resolve(data.startAngleDeg),
        endAngleDeg: resolve(data.endAngleDeg)
      };
    case 'ellipse':
      return {
        kind: 'ellipse',
        centerX: resolve(data.centerX),
        centerY: resolve(data.centerY),
        radiusX: resolve(data.radiusX),
        radiusY: resolve(data.radiusY),
        rotationDeg: resolve(data.rotationDeg)
      };
    case 'spline':
      return {
        kind: 'spline',
        points: data.points.map((point) => ({
          x: resolve(point.x),
          y: resolve(point.y)
        }))
      };
    default:
      return null;
  }
}

/**
 * S05: the first member whose solved geometry is not where the move put
 * it, read from the solve itself, before the solve-to-command step drops
 * changes under its own cutoffs: a nano-degree turn of an arc a million
 * units across still moves its end by more than the model tolerance.
 * Undefined when every sample landed.
 */
function rigidMoveMiss(
  prospective: ProjectDocument,
  updates: readonly { objectId: EntityId; data: SketchObjectData }[],
  outcome: SketchSolveOutcome
): { objectId: EntityId } | undefined {
  const scope = getParameterScope(prospective).scope;
  const resolve = (value: ParamValue) =>
    resolveParamValue(value, scope, undefined, prospective.units);
  for (const { objectId, data } of updates) {
    const solvedObject = outcome.objects.find(
      (object) => object.objectId === objectId
    );
    const requested = requestedShape(data, resolve);
    // Geometry the solve does not carry (text, legacy composites) is
    // written as moved.
    if (!solvedObject || !requested) continue;
    const want = rigidSamples(requested);
    const got = rigidSamples(solvedObject);
    if (!want || !got || want.length !== got.length) return { objectId };
    for (const [index, sample] of want.entries()) {
      const landed = got[index]!;
      const gap = Math.hypot(
        ...sample.at.map(
          (value, axis) => value - (landed.at[axis] ?? Number.NaN)
        )
      );
      if (!(gap <= pointTolerance(Math.max(sample.scale, landed.scale)))) {
        return { objectId };
      }
    }
  }
  return undefined;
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
  befores: readonly { data: SketchObjectData }[]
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
          before.data.objectKind === 'spline' ? before.data.points : [],
          result.data.points,
          resolve
        );
        if (miss) return miss;
        continue;
      }
      if (
        requested === previous ||
        requested === actual ||
        !(typeof requested === 'number' || typeof requested === 'string') ||
        !(typeof actual === 'number' || typeof actual === 'string')
      )
        continue;
      // Match the solve-to-command boundary's tolerance. Expressions which
      // resolve to the requested result remain valid driving inputs.
      const wanted = resolve(requested);
      const landed = resolve(actual);
      if (Math.abs(wanted - landed) > 1e-9) {
        return { requested: wanted, actual: landed };
      }
    }
  }
  return undefined;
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
