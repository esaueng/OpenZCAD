import type {
  ProjectDocument,
  SketchNode,
  SketchObjectData
} from '@openzcad/shared';
import type { PendingSketchEdit } from '../interaction/machine';
import {
  planSketchEdit,
  sketchEditValueSteps,
  type ResolveParam,
  type SketchEditAnswers
} from './edits';
import { curveObject, curveParam, type Curve2, type Point2 } from './modify';

/**
 * What a sketch modify tool is about to do, drawn before the click or the
 * tick that does it. Nothing here reaches the document: it is the planner's
 * own answer, read for its geometry.
 */
export interface SketchEditPreview {
  /** What the tool acts on: picked already, or under the pointer. */
  sources: readonly string[];
  /** The geometry the edit adds or moves, drawn dashed. */
  added: readonly SketchObjectData[];
  /** The span Trim cuts out, drawn as going. */
  removed: SketchObjectData | null;
}

/** A tool's picks as object ids: a pivot carries its point, a leg its side. */
const objectIdOf = (pick: string) => pick.split(/[#@]/, 1)[0]!;

/** The sketch geometry a plan's commands would write. */
function writtenObjects(
  commands: readonly { kind: string; payload: unknown }[]
): SketchObjectData[] {
  return commands.flatMap(({ kind, payload }) =>
    kind === 'sketch.object.add'
      ? (payload as { objects: SketchObjectData[] }).objects
      : kind === 'sketch.object.update'
        ? [(payload as { data: SketchObjectData }).data]
        : []
  );
}

/**
 * The result of the value being typed: offsets and pattern copies, as the
 * tick would add them. A step still to come is read at its own prefill, so
 * the spacing shows three copies before the count has been asked for. A
 * value the planner refuses, or one the kernel has to answer (Chamfer),
 * leaves the picks lit and draws nothing else.
 */
export function sketchEditValuePreview(
  document: ProjectDocument,
  sketch: SketchNode,
  draft: {
    kind: PendingSketchEdit['kind'];
    picks: readonly string[];
  } & Partial<SketchEditAnswers>,
  typed: { value: number; raw: string } | null,
  resolve: ResolveParam
): SketchEditPreview {
  const { kind, picks, offset, pattern, sources } = draft;
  const shown: SketchEditPreview = {
    sources: [...new Set([...picks.map(objectIdOf), ...(sources ?? [])])],
    added: [],
    removed: null
  };
  if (!typed || !Number.isFinite(typed.value)) return shown;
  const steps = sketchEditValueSteps(
    document,
    sketch,
    kind,
    picks,
    resolve,
    offset,
    pattern
  );
  if ('error' in steps) return shown;
  const values = [...(draft.values ?? []), typed.value];
  const raws = [...(draft.raws ?? []), typed.raw];
  for (const step of steps.slice(values.length)) {
    values.push(step.initial);
    raws.push(String(step.initial));
  }
  const plan = planSketchEdit(
    document,
    sketch,
    sketch.sketchId,
    kind,
    picks,
    values,
    raws,
    resolve,
    undefined,
    offset,
    pattern,
    sources
  );
  return plan.status === 'commands'
    ? { ...shown, added: writtenObjects(plan.commands) }
    : shown;
}

/** Whether `at` falls beside this span, so the last answer still holds. */
function besideSpan(curve: Curve2, at: Point2): boolean {
  const param = curveParam(curve, at);
  return (
    curve.kind === 'circle' ||
    (param >= 0 && param <= (curve.kind === 'line' ? 1 : curve.sweep))
  );
}

/**
 * What a click would take, for the pointer resting on the sketch. The tools
 * that collect entities light the one under it; Trim shows the span it would
 * cut and Extend the curve it would leave. One reader per armed state: it
 * remembers the last span, because planning a trim reads the whole sketch
 * and the pointer spends most of its moves inside the same one.
 */
export function sketchEditHover(
  document: ProjectDocument,
  sketch: SketchNode,
  pending: PendingSketchEdit,
  resolve: ResolveParam
): (objectId: string | null, at: Point2 | null) => SketchEditPreview | null {
  const taken = [...pending.picks.map(objectIdOf), ...(pending.sources ?? [])];
  const cuts = pending.kind === 'trim';
  let last: {
    objectId: string;
    curve: Curve2;
    preview: SketchEditPreview;
  } | null = null;
  return (objectId, at) => {
    const idle: SketchEditPreview | null =
      taken.length > 0 ? { sources: taken, added: [], removed: null } : null;
    if (!objectId) return idle;
    if (!cuts && pending.kind !== 'extend') {
      return {
        sources: [...new Set([...taken, objectId])],
        added: [],
        removed: null
      };
    }
    if (!at) return idle;
    if (last?.objectId === objectId && besideSpan(last.curve, at)) {
      return last.preview;
    }
    last = null;
    const plan = planSketchEdit(
      document,
      sketch,
      sketch.sketchId,
      pending.kind,
      [objectId],
      [],
      [],
      resolve,
      at
    );
    if (plan.status !== 'commands') return idle;
    if (!cuts) {
      return {
        sources: [],
        added: writtenObjects(plan.commands),
        removed: null
      };
    }
    if (!plan.removed) return idle;
    const preview: SketchEditPreview = {
      sources: [],
      added: [],
      removed: curveObject(plan.removed, {})
    };
    last = { objectId, curve: plan.removed, preview };
    return preview;
  };
}
