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
import {
  curveObject,
  curveParam,
  evaluateCurve,
  nearerEnd,
  planSketchExtend,
  planSketchTrim,
  sketchObject,
  type Curve2,
  type Point2
} from './modify';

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
 * remembers its last answer, refusals too, because planning an edit reads
 * the whole sketch and the pointer spends most of its moves where the
 * answer is the same. The same object comes back meanwhile, so the viewport
 * keeps the lines it drew.
 */
export function sketchEditHover(
  document: ProjectDocument,
  sketch: SketchNode,
  pending: PendingSketchEdit,
  resolve: ResolveParam
): (objectId: string | null, at: Point2 | null) => SketchEditPreview | null {
  const { kind } = pending;
  const taken = [...pending.picks.map(objectIdOf), ...(pending.sources ?? [])];
  const idle: SketchEditPreview | null =
    taken.length > 0 ? { sources: taken, added: [], removed: null } : null;
  type Answer = {
    preview: SketchEditPreview | null;
    /** Whether the pointer, on the same entity, still gets this answer. */
    holds(at: Point2): boolean;
  };
  const always = () => true;

  const trimAnswer = (objectId: string, at: Point2): Answer => {
    const plan = planSketchTrim(
      document,
      sketch,
      sketch.sketchId,
      objectId,
      at,
      resolve
    );
    const span = plan.status === 'commands' ? plan.removed : plan.span;
    return {
      preview:
        span && plan.status === 'commands'
          ? { sources: [], added: [], removed: curveObject(span, {}) }
          : idle,
      holds: span
        ? (next) => besideSpan(span, next)
        : span === null
          ? () => false
          : always
    };
  };

  const extendAnswer = (objectId: string, at: Point2): Answer => {
    const plan = planSketchExtend(
      document,
      sketch,
      sketch.sketchId,
      objectId,
      at,
      resolve
    );
    const data = sketchObject(document, sketch, objectId);
    const curve = data && evaluateCurve(data, resolve);
    const end = curve && curve.kind !== 'circle' && nearerEnd(curve, at);
    return {
      preview:
        plan.status === 'commands'
          ? {
              sources: [],
              added: writtenObjects(plan.commands),
              removed: null
            }
          : idle,
      holds: end ? (next) => nearerEnd(curve, next) === end : always
    };
  };

  let last: (Answer & { objectId: string }) | null = null;
  return (objectId, at) => {
    const planned = kind === 'trim' || kind === 'extend';
    if (!objectId || (planned && !at)) return idle;
    if (last?.objectId === objectId && (!planned || last.holds(at!))) {
      return last.preview;
    }
    const answer = !planned
      ? {
          preview: {
            sources: [...new Set([...taken, objectId])],
            added: [],
            removed: null
          },
          holds: always
        }
      : kind === 'trim'
        ? trimAnswer(objectId, at!)
        : extendAnswer(objectId, at!);
    last = { ...answer, objectId };
    return answer.preview;
  };
}
