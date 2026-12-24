/**
 * Pure logic behind the sketch rail's constraint tools: what each tool needs
 * picked, and how a completed pick sequence becomes persisted
 * `SketchConstraintData`. No React, no document mutation — App owns the
 * picking flow and command execution, tests own this file.
 */
import type {
  EntityId,
  ParamValue,
  SketchConstraintData,
  SketchNode,
  SketchObjectData,
  SketchPointRef
} from '@openzcad/shared';
import type { ProjectDocument } from '@openzcad/shared';
import { resolvedSketchDocument } from '@openzcad/document-core';
import { sketchObjectLabels, sketchPointNamer } from './objectLabels';
// Type-only on purpose: a value import would pull the WASM-bearing module
// into the main bundle and fail the build's bundle-size check.
import type {
  SketchSolveAnchor,
  SketchSolveOutcome
} from '@openzcad/kernel-adapter/exact';
import type { SnapTargetKind, UnreferencedSnap } from './session';

/** Constraint tools exposed by the sketch rail. */
export type PendingConstraintKind =
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'equal'
  | 'tangent'
  | 'concentric'
  | 'coincident'
  | 'midpoint'
  | 'radius'
  | 'distance'
  | 'angle'
  | 'symmetric'
  | 'point-on-object'
  | 'lock'
  | 'disconnect';

export type DrivingDimensionKind = Extract<
  PendingConstraintKind,
  'distance' | 'angle'
>;

export type ConstraintPick =
  | { kind: 'object'; objectId: string }
  | { kind: 'point'; objectId: string; point: 'start' | 'end' | 'center' };

export interface ConstraintToolSpec {
  kind: PendingConstraintKind;
  label: string;
  /** How many picks complete the constraint. */
  picks: 1 | 2 | 3;
  /** What each pick consumes, in order. */
  pickKinds:
    | readonly ['object']
    | readonly ['point']
    | readonly ['object', 'object']
    | readonly ['point', 'point']
    | readonly ['point', 'object']
    | readonly ['either']
    | readonly ['either', 'either', 'object'];
  /** A completed pick sequence waits for a canvas placement before entry. */
  placement?: true;
  /** Instruction shown while the tool is armed. */
  hint: string;
}

export const CONSTRAINT_TOOL_SPECS: readonly ConstraintToolSpec[] = [
  {
    kind: 'horizontal',
    label: 'Horizontal',
    picks: 1,
    pickKinds: ['object'],
    hint: 'Click a line to make it horizontal.'
  },
  {
    kind: 'vertical',
    label: 'Vertical',
    picks: 1,
    pickKinds: ['object'],
    hint: 'Click a line to make it vertical.'
  },
  {
    kind: 'parallel',
    label: 'Parallel',
    picks: 2,
    pickKinds: ['object', 'object'],
    hint: 'Click two lines to make them parallel.'
  },
  {
    kind: 'perpendicular',
    label: 'Perpendicular',
    picks: 2,
    pickKinds: ['object', 'object'],
    hint: 'Click two lines to make them perpendicular.'
  },
  {
    kind: 'equal',
    label: 'Equal',
    picks: 2,
    pickKinds: ['object', 'object'],
    hint: 'Click two lines for equal length, or two circles/arcs for equal radius.'
  },
  {
    kind: 'tangent',
    label: 'Tangent',
    picks: 2,
    pickKinds: ['object', 'object'],
    hint: 'Click a line and a circle or arc, or two circles or arcs, to make them tangent.'
  },
  {
    kind: 'concentric',
    label: 'Concentric',
    picks: 2,
    pickKinds: ['object', 'object'],
    hint: 'Click two circles or arcs to share a center.'
  },
  {
    kind: 'coincident',
    label: 'Coincident',
    picks: 2,
    pickKinds: ['point', 'point'],
    hint: 'Click two snap points (endpoints or centers) to join them.'
  },
  {
    kind: 'midpoint',
    label: 'Midpoint',
    picks: 2,
    pickKinds: ['point', 'object'],
    hint: 'Click a snap point, then the line whose midpoint it should occupy.'
  },
  {
    kind: 'radius',
    label: 'Radius',
    picks: 1,
    pickKinds: ['object'],
    hint: 'Click a circle or arc to pin its current radius; click its value to edit it or switch it to a diameter.'
  },
  {
    kind: 'distance',
    label: 'Distance',
    picks: 2,
    pickKinds: ['point', 'point'],
    placement: true,
    hint: 'Click two endpoints or centers, then place the distance value.'
  },
  {
    kind: 'angle',
    label: 'Angle',
    picks: 2,
    pickKinds: ['object', 'object'],
    placement: true,
    hint: 'Click two lines, then place the angle value.'
  },
  {
    kind: 'symmetric',
    label: 'Symmetric',
    picks: 3,
    // Two snap points, or two whole entities of one kind: the first pick
    // decides which, and the second follows it.
    pickKinds: ['either', 'either', 'object'],
    hint: 'Click two snap points, or two lines, circles or arcs away from their points, then the line they mirror about.'
  },
  {
    kind: 'point-on-object',
    label: 'Point on curve',
    picks: 2,
    pickKinds: ['point', 'object'],
    hint: 'Click a snap point, then the line, circle or arc it should lie on.'
  },
  {
    kind: 'lock',
    label: 'Lock',
    picks: 1,
    // A snap point locks that point; a line, circle or arc picked away
    // from its points locks the whole entity.
    pickKinds: ['either'],
    hint: 'Click a snap point, or a line, circle or arc away from its points, to lock it where it is; click it again to unlock it.'
  },
  {
    kind: 'disconnect',
    label: 'Disconnect',
    picks: 1,
    pickKinds: ['point'],
    hint: 'Click a joined point to remove its coincident, midpoint and on-curve relations.'
  }
] as const;

export function constraintToolSpec(
  kind: PendingConstraintKind
): ConstraintToolSpec {
  const spec = CONSTRAINT_TOOL_SPECS.find((entry) => entry.kind === kind);
  if (!spec) {
    throw new Error(`Unknown constraint tool "${kind}".`);
  }
  return spec;
}

function sketchObjectData(
  document: ProjectDocument,
  sketch: SketchNode,
  objectId: string
): SketchObjectData | null {
  if (!sketch.objectIds.includes(objectId as EntityId)) {
    return null;
  }
  const node = resolvedSketchDocument(document).nodes[objectId as EntityId];
  return node?.kind === 'sketch-object' ? node.data : null;
}

function samePick(a: ConstraintPick, b: ConstraintPick): boolean {
  if (a.kind !== b.kind || a.objectId !== b.objectId) {
    return false;
  }
  return a.kind === 'object' || a.point === (b as { point: string }).point;
}

/**
 * A completed relation. `also` holds the relations added with `data` in the
 * same edit when one pick sequence states several (two entities mirrored
 * about a line).
 */
export type BuildConstraintResult =
  | { data: SketchConstraintData; also?: SketchConstraintData[] }
  | { error: string };

/**
 * What the next pick of an armed tool must be. A tool that takes either a
 * point or an object at one step lets its first such pick decide, and every
 * later `either` step follows that pick's kind; `either` is returned only
 * when nothing has decided yet. Undefined once every pick is in.
 */
export function constraintPickKind(
  kind: PendingConstraintKind,
  existing: readonly ConstraintPick[]
): 'point' | 'object' | 'either' | undefined {
  const expected = constraintToolSpec(kind).pickKinds[existing.length];
  if (expected !== 'either') {
    return expected;
  }
  return existing[0]?.kind ?? 'either';
}

/**
 * Validate one pick against the armed tool, before it is accepted into the
 * pending sequence. Returns the refusal to show, or null when the pick is
 * legal. Duplicate picks are refused here so a double-click cannot complete
 * a two-pick tool against a single entity.
 */
export function refusePick(
  document: ProjectDocument,
  sketch: SketchNode,
  kind: PendingConstraintKind,
  existing: readonly ConstraintPick[],
  pick: ConstraintPick
): string | null {
  const spec = constraintToolSpec(kind);
  const expectedPickKind = constraintPickKind(kind, existing);
  if (!expectedPickKind) {
    return `${spec.label} already has all of its picks.`;
  }
  if (expectedPickKind !== 'either' && pick.kind !== expectedPickKind) {
    return expectedPickKind === 'point'
      ? 'Pick a snap point (endpoint or center), not a whole object.'
      : 'Pick an object, not a point.';
  }
  if (existing.some((entry) => samePick(entry, pick))) {
    return 'That pick is already part of this constraint.';
  }
  const data = sketchObjectData(document, sketch, pick.objectId);
  if (!data) {
    return 'That object is not part of this sketch.';
  }
  // I01: a sketch point is one solver point, named `center`. Every tool
  // that takes a point takes it; nothing else applies to it.
  if (data.objectKind === 'point') {
    return pick.kind === 'point' && pick.point === 'center'
      ? null
      : `${spec.label} needs a line, arc or circle, not a point.`;
  }
  switch (kind) {
    case 'horizontal':
    case 'vertical':
    case 'parallel':
    case 'perpendicular':
      return data.objectKind === 'line'
        ? null
        : 'This constraint applies to lines.';
    case 'equal': {
      if (
        data.objectKind !== 'line' &&
        data.objectKind !== 'circle' &&
        data.objectKind !== 'arc' &&
        data.objectKind !== 'ellipse'
      ) {
        return 'Equal applies to two lines, two circles/arcs or two ellipses.';
      }
      const first = existing[0];
      if (first) {
        const firstData = sketchObjectData(document, sketch, first.objectId);
        const group = (kind: SketchObjectData['objectKind'] | undefined) =>
          kind === 'line' ? 'line' : kind === 'ellipse' ? 'ellipse' : 'round';
        if (
          firstData &&
          group(firstData.objectKind) !== group(data.objectKind)
        ) {
          return firstData.objectKind === 'ellipse'
            ? 'Equal needs another ellipse.'
            : 'Equal needs another line, or another circle/arc.';
        }
      }
      return null;
    }
    case 'tangent': {
      if (
        data.objectKind !== 'line' &&
        data.objectKind !== 'circle' &&
        data.objectKind !== 'arc'
      ) {
        return 'Tangent applies to lines, circles and arcs.';
      }
      const first = existing[0];
      if (first) {
        const firstData = sketchObjectData(document, sketch, first.objectId);
        if (firstData?.objectKind === 'line' && data.objectKind === 'line') {
          return 'Tangent needs a circle or arc with a line.';
        }
        if (
          (sketch.constraints ?? []).some(
            ({ data: existing }) =>
              existing.constraintKind === 'tangent' &&
              ((existing.a === first.objectId &&
                existing.b === pick.objectId) ||
                (existing.b === first.objectId && existing.a === pick.objectId))
          )
        ) {
          return 'Those two are already tangent.';
        }
      }
      return null;
    }
    case 'radius':
      return data.objectKind === 'circle' || data.objectKind === 'arc'
        ? null
        : 'A radius constraint applies to circles and arcs.';
    case 'concentric':
      return data.objectKind === 'circle' ||
        data.objectKind === 'arc' ||
        data.objectKind === 'ellipse'
        ? null
        : 'Concentric applies to circles, arcs and ellipses.';
    case 'coincident': {
      if (data.objectKind === 'line' || data.objectKind === 'arc') {
        return null;
      }
      if (data.objectKind === 'ellipse' || data.objectKind === 'spline') {
        return curvePointRefusal(data, pick);
      }
      if (data.objectKind === 'circle') {
        return pick.kind === 'point' && pick.point === 'center'
          ? null
          : 'A circle joins by its center.';
      }
      return 'Coincident applies to line and arc points and circle centers.';
    }
    case 'midpoint': {
      if (existing.length === 0) {
        if (data.objectKind === 'line' || data.objectKind === 'arc') {
          return null;
        }
        if (data.objectKind === 'circle') {
          return pick.kind === 'point' && pick.point === 'center'
            ? null
            : 'A circle contributes only its center point.';
        }
        if (data.objectKind === 'ellipse' || data.objectKind === 'spline') {
          return curvePointRefusal(data, pick);
        }
        return 'Midpoint starts from a line/arc point or a circle center.';
      }
      if (data.objectKind !== 'line') {
        return 'The midpoint target must be a line.';
      }
      return existing[0]?.objectId === pick.objectId
        ? 'The point and midpoint target must be different objects.'
        : null;
    }
    case 'distance': {
      if (data.objectKind === 'line') {
        return pick.kind === 'point' && pick.point !== 'center'
          ? null
          : 'A line contributes its start or end point.';
      }
      if (data.objectKind === 'arc') {
        return null;
      }
      if (data.objectKind === 'circle') {
        return pick.kind === 'point' && pick.point === 'center'
          ? null
          : 'A circle contributes only its center point.';
      }
      if (data.objectKind === 'ellipse' || data.objectKind === 'spline') {
        return curvePointRefusal(data, pick);
      }
      return 'Distance applies to line and arc points and circle centers.';
    }
    case 'angle':
      return data.objectKind === 'line'
        ? null
        : 'An angle dimension applies to two lines.';
    case 'symmetric': {
      if (existing.length === 2) {
        if (data.objectKind !== 'line') {
          return 'The symmetry axis must be a line.';
        }
        // A whole entity picked again is refused above as a repeat pick.
        return existing.some((entry) => entry.objectId === pick.objectId)
          ? 'The axis cannot be a line whose point it mirrors.'
          : null;
      }
      if (pick.kind === 'point') {
        return pointPickRefusal(data, pick, 'Symmetric');
      }
      if (
        data.objectKind !== 'line' &&
        data.objectKind !== 'circle' &&
        data.objectKind !== 'arc'
      ) {
        return 'Symmetric mirrors two lines, two circles or two arcs.';
      }
      const first = existing[0];
      if (first) {
        const firstData = sketchObjectData(document, sketch, first.objectId);
        if (firstData && firstData.objectKind !== data.objectKind) {
          return `Symmetric needs another ${firstData.objectKind} to mirror the first.`;
        }
      }
      return null;
    }
    case 'point-on-object': {
      if (existing.length === 0) {
        return pointPickRefusal(data, pick, 'Point on curve');
      }
      if (
        data.objectKind !== 'line' &&
        data.objectKind !== 'circle' &&
        data.objectKind !== 'arc' &&
        data.objectKind !== 'ellipse'
      ) {
        return 'A point can lie on a line, circle, arc or ellipse.';
      }
      return existing[0]?.objectId === pick.objectId
        ? 'The point and the curve must be different objects.'
        : null;
    }
    case 'lock':
      if (pick.kind === 'object') {
        return data.objectKind === 'line' ||
          data.objectKind === 'circle' ||
          data.objectKind === 'arc'
          ? null
          : 'Lock holds a whole line, circle or arc; lock any other entity by its points.';
      }
      return pointPickRefusal(data, pick, 'Lock');
    case 'disconnect':
      return pointPickRefusal(data, pick, constraintToolSpec(kind).label);
  }
}

const STORED_POINT_RECOVERY =
  'Pick a line or arc endpoint, or a circle or arc center.';

/**
 * Why a point-taking tool cannot use the snap under the cursor. The hover
 * marker already named a point ("Endpoint", "Center"), so repeating the tool
 * hint reads as an ignored click (project review UX-2). Null for snaps that
 * name no point (grid, horizontal, vertical); the caller keeps the hint.
 */
export function unreferencedSnapRefusal(
  document: ProjectDocument,
  sketch: SketchNode,
  kind: PendingConstraintKind,
  snap: UnreferencedSnap
): string | null {
  const label = constraintToolSpec(kind).label;
  const data = snap.sourceId
    ? sketchObjectData(document, sketch, snap.sourceId)
    : null;
  if (data?.objectKind === 'rectangle') {
    const part =
      snap.kind === 'center'
        ? 'center'
        : snap.kind === 'midpoint'
          ? 'side midpoints'
          : 'corners';
    return `${label} can't use this rectangle's ${part}: it is one parametric shape, not four lines. Redraw it with the Rectangle tool to pick its corners.`;
  }
  if (data?.objectKind === 'polygon') {
    return `${label} can't use this polygon's center: it is one parametric shape. Redraw it with the Polygon tool, whose construction circle has a center to pick.`;
  }
  if (data?.objectKind === 'text') {
    return `${label} can't use a text origin. ${STORED_POINT_RECOVERY}`;
  }
  const point: Partial<Record<SnapTargetKind, string>> = {
    midpoint: 'a midpoint',
    quadrant: 'a quadrant',
    intersection: 'an intersection',
    origin: 'the sketch origin',
    endpoint: 'that point',
    center: 'that point'
  };
  const name = point[snap.kind];
  return name
    ? `${label} can't use ${name}: it is not a stored sketch point. ${STORED_POINT_RECOVERY}`
    : null;
}

/** A snap point the schema can address: line ends, arc points, circle centers. */
function pointPickRefusal(
  data: SketchObjectData,
  pick: ConstraintPick,
  label: string
): string | null {
  if (data.objectKind === 'line' || data.objectKind === 'arc') {
    return pick.kind === 'point' &&
      (data.objectKind === 'arc' || pick.point !== 'center')
      ? null
      : 'A line contributes its start or end point.';
  }
  if (data.objectKind === 'circle') {
    return pick.kind === 'point' && pick.point === 'center'
      ? null
      : 'A circle contributes only its center point.';
  }
  if (data.objectKind === 'ellipse' || data.objectKind === 'spline') {
    return curvePointRefusal(data, pick);
  }
  return `${label} applies to line and arc points and circle centers.`;
}

/**
 * I01 solver points: an ellipse (or elliptical arc) by its centre, an open
 * spline by its two end points. A closed spline has no end to hold.
 */
function curvePointRefusal(
  data: Extract<SketchObjectData, { objectKind: 'ellipse' | 'spline' }>,
  pick: ConstraintPick
): string | null {
  if (data.objectKind === 'ellipse') {
    return pick.kind === 'point' && pick.point === 'center'
      ? null
      : 'An ellipse contributes only its center point.';
  }
  if (data.closed === true) {
    return 'A closed spline has no end point to constrain.';
  }
  return pick.kind === 'point' && pick.point !== 'center'
    ? null
    : 'A spline contributes its start or end point.';
}

/**
 * Turn a completed pick sequence into constraint data. Assumes each pick
 * already passed {@link refusePick}; re-validates the count and the one rule
 * that spans picks. Dimensional callers provide the keypad's normalized raw
 * value, so named-parameter expressions remain parametric.
 */
export function buildConstraint(
  document: ProjectDocument,
  sketch: SketchNode,
  kind: PendingConstraintKind,
  picks: readonly ConstraintPick[],
  value?: number | string,
  resolve?: ResolveParam
): BuildConstraintResult {
  const spec = constraintToolSpec(kind);
  if (picks.length !== spec.picks) {
    return { error: `${spec.label} needs ${spec.picks} pick(s).` };
  }
  switch (kind) {
    case 'horizontal':
    case 'vertical': {
      const pick = picks[0]!;
      return {
        data: { constraintKind: kind, objectId: pick.objectId as EntityId }
      };
    }
    case 'tangent':
      return tangentRelation(
        document,
        sketch,
        picks[0]!.objectId,
        picks[1]!.objectId,
        resolve
      );
    case 'parallel':
    case 'perpendicular':
    case 'equal':
    case 'concentric': {
      const a = picks[0]!;
      const b = picks[1]!;
      return {
        data: {
          constraintKind: kind,
          a: a.objectId as EntityId,
          b: b.objectId as EntityId
        }
      };
    }
    case 'coincident': {
      const a = picks[0]!;
      const b = picks[1]!;
      if (a.kind !== 'point' || b.kind !== 'point') {
        return { error: 'Coincident needs two snap points.' };
      }
      const refA: SketchPointRef = {
        objectId: a.objectId as EntityId,
        point: a.point
      };
      const refB: SketchPointRef = {
        objectId: b.objectId as EntityId,
        point: b.point
      };
      return { data: { constraintKind: 'coincident', a: refA, b: refB } };
    }
    case 'radius': {
      const pick = picks[0]!;
      const data = sketchObjectData(document, sketch, pick.objectId);
      if (
        !data ||
        (data.objectKind !== 'circle' && data.objectKind !== 'arc')
      ) {
        return { error: 'A radius constraint applies to circles and arcs.' };
      }
      return {
        data: {
          constraintKind: 'radius',
          objectId: pick.objectId as EntityId,
          value: value ?? data.radius
        }
      };
    }
    case 'midpoint': {
      const point = picks[0]!;
      const line = picks[1]!;
      if (point.kind !== 'point' || line.kind !== 'object') {
        return { error: 'Midpoint needs a snap point followed by a line.' };
      }
      return {
        data: {
          constraintKind: 'midpoint',
          point: {
            objectId: point.objectId as EntityId,
            point: point.point
          },
          line: line.objectId as EntityId
        }
      };
    }
    case 'distance': {
      const a = picks[0]!;
      const b = picks[1]!;
      if (a.kind !== 'point' || b.kind !== 'point') {
        return { error: 'Distance needs two snap points.' };
      }
      if (value === undefined) {
        return { error: 'Distance needs a driving value.' };
      }
      return {
        data: {
          constraintKind: 'distance',
          a: { objectId: a.objectId as EntityId, point: a.point },
          b: { objectId: b.objectId as EntityId, point: b.point },
          value
        }
      };
    }
    case 'angle': {
      const a = picks[0]!;
      const b = picks[1]!;
      if (a.kind !== 'object' || b.kind !== 'object') {
        return { error: 'Angle needs two lines.' };
      }
      if (value === undefined) {
        return { error: 'Angle needs a driving value.' };
      }
      return {
        data: {
          constraintKind: 'angle',
          a: a.objectId as EntityId,
          b: b.objectId as EntityId,
          valueDeg: value
        }
      };
    }
    case 'symmetric': {
      const [a, b, axis] = picks;
      if (
        a?.kind === 'object' &&
        b?.kind === 'object' &&
        axis?.kind === 'object'
      ) {
        return entitySymmetry(
          document,
          sketch,
          a.objectId,
          b.objectId,
          axis.objectId,
          resolve
        );
      }
      if (
        a?.kind !== 'point' ||
        b?.kind !== 'point' ||
        axis?.kind !== 'object'
      ) {
        return { error: 'Symmetric needs two snap points and a line.' };
      }
      return {
        data: {
          constraintKind: 'symmetric',
          a: { objectId: a.objectId as EntityId, point: a.point },
          b: { objectId: b.objectId as EntityId, point: b.point },
          axis: axis.objectId as EntityId
        }
      };
    }
    case 'point-on-object': {
      const [point, target] = picks;
      if (point?.kind !== 'point' || target?.kind !== 'object') {
        return { error: 'Point on curve needs a snap point, then a curve.' };
      }
      return {
        data: {
          constraintKind: 'point-on-object',
          point: { objectId: point.objectId as EntityId, point: point.point },
          objectId: target.objectId as EntityId
        }
      };
    }
    case 'lock': {
      const pick = picks[0]!;
      if (pick.kind === 'object') {
        const at = resolve
          ? entityLockGeometry(document, sketch, pick.objectId, resolve)
          : null;
        return at
          ? {
              data: {
                constraintKind: 'lock-entity',
                objectId: pick.objectId as EntityId,
                at
              }
            }
          : {
              error:
                'Lock needs a line, circle or arc whose dimensions resolve.'
            };
      }
      const at = resolve
        ? pointPosition(document, sketch, pick, resolve)
        : null;
      if (pick.kind !== 'point' || !at) {
        return { error: 'Lock needs a snap point with a resolvable position.' };
      }
      return {
        data: {
          constraintKind: 'lock',
          point: { objectId: pick.objectId as EntityId, point: pick.point },
          x: at.x,
          y: at.y
        }
      };
    }
    case 'disconnect':
      return { error: 'Disconnect removes relations; it adds none.' };
  }
}

/**
 * S07: the tangent two picks state, chosen from what joins them now and
 * which way they touch now, so applying it moves them as little as it can:
 *
 * - a line and a circle: point-free, as before;
 * - a line and an arc: at the arc end a coincidence joins to an end of the
 *   line (the fillet form), otherwise point-free against the arc's circle;
 * - two curves: at the arc end a coincidence joins to an end of the other
 *   arc, otherwise anywhere along them. Either records `side`, the nearer of
 *   touching from outside (centres `rA + rB` apart) or inside
 *   (`|rA − rB|`), so the solve keeps the sketch on its side.
 *
 * Concentric curves have no contact direction and are refused by name, as
 * is an arc end joined to a curve that is not its pair.
 */
function tangentRelation(
  document: ProjectDocument,
  sketch: SketchNode,
  aId: string,
  bId: string,
  resolve: ResolveParam | undefined
): BuildConstraintResult {
  const a = sketchObjectData(document, sketch, aId);
  const b = sketchObjectData(document, sketch, bId);
  const curve = (kind: string | undefined) =>
    kind === 'circle' || kind === 'arc';
  const base = {
    constraintKind: 'tangent' as const,
    a: aId as EntityId,
    b: bId as EntityId
  };
  if (!a || !b) return { error: 'Tangent needs two entities of this sketch.' };
  if (a.objectKind === 'line' && b.objectKind === 'line') {
    return { error: 'Tangent needs a circle or arc with a line.' };
  }
  if (
    !(a.objectKind === 'line' || curve(a.objectKind)) ||
    !(b.objectKind === 'line' || curve(b.objectKind))
  ) {
    return { error: 'Tangent applies to lines, circles and arcs.' };
  }
  /** The arc end of `arcId` a coincidence joins to an end of `otherId`. */
  const joinedEnd = (arcId: string, otherId: string): SketchPointRef | null => {
    for (const { data } of sketch.constraints ?? []) {
      if (data.constraintKind !== 'coincident') continue;
      for (const [mine, theirs] of [
        [data.a, data.b],
        [data.b, data.a]
      ] as const) {
        if (
          mine.objectId === arcId &&
          mine.point !== 'center' &&
          theirs.objectId === otherId &&
          theirs.point !== 'center'
        ) {
          return mine;
        }
      }
    }
    return null;
  };
  if (a.objectKind === 'line' || b.objectKind === 'line') {
    const [lineId, roundId, round] =
      a.objectKind === 'line' ? [aId, bId, b] : [bId, aId, a];
    if (round.objectKind !== 'arc') return { data: base };
    const at = joinedEnd(roundId, lineId);
    return { data: at ? { ...base, at } : base };
  }
  const geometry = (data: SketchObjectData) => {
    if (data.objectKind !== 'circle' && data.objectKind !== 'arc') return null;
    const x = resolve?.(data.centerX);
    const y = resolve?.(data.centerY);
    const r = resolve?.(data.radius);
    return x === undefined || y === undefined || r === undefined
      ? null
      : { x, y, r };
  };
  const ga = geometry(a);
  const gb = geometry(b);
  if (!ga || !gb) {
    return { error: 'Tangent needs curves whose dimensions resolve.' };
  }
  const d = Math.hypot(gb.x - ga.x, gb.y - ga.y);
  if (!(d > 1e-9 * Math.max(1, ga.r + gb.r))) {
    return {
      error:
        'Concentric curves cannot touch: move one off the other’s center first.'
    };
  }
  // Touching from inside makes equal radii coincide, so they only touch
  // from outside; otherwise the side whose centre distance is nearer now.
  const outside = Math.abs(d - (ga.r + gb.r));
  const inside = Math.abs(d - Math.abs(ga.r - gb.r));
  const side =
    Math.abs(ga.r - gb.r) <= 1e-9 * Math.max(1, ga.r + gb.r) ||
    outside <= inside
      ? ('external' as const)
      : ('internal' as const);
  const at =
    a.objectKind === 'arc' && b.objectKind === 'arc'
      ? (joinedEnd(aId, bId) ?? joinedEnd(bId, aId))
      : null;
  return { data: at ? { ...base, at, side } : { ...base, side } };
}

/**
 * S07: a circle's or arc's driving diameter at its current size, as the
 * Dimension key states it for a circle. The value is twice the stored
 * radius, kept an expression when the radius is one.
 */
export function diameterDimension(
  document: ProjectDocument,
  sketch: SketchNode,
  objectId: string
): BuildConstraintResult {
  const data = sketchObjectData(document, sketch, objectId);
  if (!data || (data.objectKind !== 'circle' && data.objectKind !== 'arc')) {
    return { error: 'A diameter dimension applies to circles and arcs.' };
  }
  // One size, one dimension: a second would only repeat the first, and
  // editing either would then fight the other.
  const existing = (sketch.constraints ?? []).find(
    ({ data: held }) =>
      held.constraintKind === 'radius' && held.objectId === objectId
  )?.data;
  if (existing?.constraintKind === 'radius') {
    return {
      error: existing.diameter
        ? 'That curve already has a diameter dimension: click its value to edit it.'
        : 'That curve already has a radius dimension: click its value to edit it or switch it to a diameter.'
    };
  }
  return {
    data: {
      constraintKind: 'radius',
      objectId: objectId as EntityId,
      value:
        typeof data.radius === 'number'
          ? data.radius * 2
          : `2 * (${data.radius})`,
      diameter: true
    }
  };
}

/**
 * Two whole entities mirrored about a line, stated as the point symmetries
 * (and equal radius) that fix the second exactly once on the solver, so the
 * set adds no redundancy:
 *
 * - two lines: each end of the first mirrors the end of the second nearer
 *   its image (4 equations, a line's 4 freedoms);
 * - two circles: the centres mirror and the radii are equal (3 of 3);
 * - two arcs: reflection reverses an arc's direction, so the first's start
 *   mirrors the second's end and its end the second's start, and the radii
 *   are equal (5 of an arc's 5; the centre follows from the ends and the
 *   radius).
 */
function entitySymmetry(
  document: ProjectDocument,
  sketch: SketchNode,
  aId: string,
  bId: string,
  axisId: string,
  resolve: ResolveParam | undefined
): BuildConstraintResult {
  const a = sketchObjectData(document, sketch, aId);
  const b = sketchObjectData(document, sketch, bId);
  if (!a || !b || a.objectKind !== b.objectKind) {
    return { error: 'Symmetric mirrors two entities of the same kind.' };
  }
  const axis = axisId as EntityId;
  const ref = (objectId: string, point: SketchPointRef['point']) => ({
    objectId: objectId as EntityId,
    point
  });
  const symmetric = (
    p: SketchPointRef,
    q: SketchPointRef
  ): SketchConstraintData => ({
    constraintKind: 'symmetric',
    a: p,
    b: q,
    axis
  });
  const equal: SketchConstraintData = {
    constraintKind: 'equal',
    a: aId as EntityId,
    b: bId as EntityId
  };
  if (a.objectKind === 'circle') {
    return {
      data: symmetric(ref(aId, 'center'), ref(bId, 'center')),
      also: [equal]
    };
  }
  if (a.objectKind === 'arc' && b.objectKind === 'arc') {
    // Two mirrored ends and a shared radius are met by two arcs: the true
    // image, and its complement swept the other way round from a centre
    // mirrored across their chord. The solver keeps whichever the second
    // arc starts nearer, so an arc nearer the complement is refused rather
    // than left as a 270° "mirror" of a 90° arc.
    const sweepOf = (data: typeof a) => {
      const start = resolve?.(data.startAngleDeg);
      const end = resolve?.(data.endAngleDeg);
      return start === undefined || end === undefined
        ? null
        : (((end - start) % 360) + 360) % 360;
    };
    const sa = sweepOf(a);
    const sb = sweepOf(b);
    if (
      sa !== null &&
      sb !== null &&
      Math.abs(sb - (360 - sa)) < Math.abs(sb - sa)
    ) {
      return {
        error: `The second arc sweeps ${Math.round(sb)}°, nearer the other way round than the ${Math.round(sa)}° of the first arc's mirror image. Pick an arc of matching sweep, or use Mirror to make the image.`
      };
    }
    return {
      data: symmetric(ref(aId, 'start'), ref(bId, 'end')),
      also: [symmetric(ref(aId, 'end'), ref(bId, 'start')), equal]
    };
  }
  if (a.objectKind !== 'line') {
    return { error: 'Symmetric mirrors two lines, two circles or two arcs.' };
  }
  // Pair the ends the way they already nearly lie, so the solve moves the
  // second line as little as it can and never crosses it over.
  const at = (objectId: string, point: 'start' | 'end') =>
    resolve
      ? pointPosition(
          document,
          sketch,
          { kind: 'point', objectId, point },
          resolve
        )
      : null;
  const axisData = sketchObjectData(document, sketch, axisId);
  const p = at(aId, 'start');
  const q0 = at(bId, 'start');
  const q1 = at(bId, 'end');
  const axisA = at(axisId, 'start');
  const axisB = at(axisId, 'end');
  let crossed = false;
  if (axisData?.objectKind === 'line' && p && q0 && q1 && axisA && axisB) {
    const dx = axisB.x - axisA.x;
    const dy = axisB.y - axisA.y;
    const length2 = dx * dx + dy * dy;
    if (length2 > 0) {
      const t = ((p.x - axisA.x) * dx + (p.y - axisA.y) * dy) / length2;
      const image = {
        x: 2 * (axisA.x + t * dx) - p.x,
        y: 2 * (axisA.y + t * dy) - p.y
      };
      crossed =
        Math.hypot(q1.x - image.x, q1.y - image.y) <
        Math.hypot(q0.x - image.x, q0.y - image.y);
    }
  }
  return {
    data: symmetric(ref(aId, 'start'), ref(bId, crossed ? 'end' : 'start')),
    also: [symmetric(ref(aId, 'end'), ref(bId, crossed ? 'start' : 'end'))]
  };
}

/**
 * The geometry an entity lock records: a line's ends, a circle's centre and
 * radius, an arc's centre, radius and angles, all resolved now.
 */
function entityLockGeometry(
  document: ProjectDocument,
  sketch: SketchNode,
  objectId: string,
  resolve: ResolveParam
): number[] | null {
  const data = sketchObjectData(document, sketch, objectId);
  const values =
    data?.objectKind === 'line'
      ? [data.x1, data.y1, data.x2, data.y2]
      : data?.objectKind === 'circle'
        ? [data.centerX, data.centerY, data.radius]
        : data?.objectKind === 'arc'
          ? [
              data.centerX,
              data.centerY,
              data.radius,
              data.startAngleDeg,
              data.endAngleDeg
            ]
          : null;
  if (!values) return null;
  const resolved = values.map((value) => resolve(value));
  return resolved.every(
    (value): value is number => value !== undefined && Number.isFinite(value)
  )
    ? resolved
    : null;
}

/**
 * The first whole-locked entity whose own dimensions resolve differently
 * under `after` than under `before` (say across a parameter edit); null when
 * the edit leaves every locked entity where it is. A parameter feeding a
 * locked entity's field would otherwise move it without a solve. Equal to
 * floating-point precision: any real change, however small, counts.
 */
export function movedEntityLock(
  document: ProjectDocument,
  sketch: SketchNode,
  before: ResolveParam,
  after: ResolveParam
): string | null {
  for (const { data } of sketch.constraints ?? []) {
    if (data.constraintKind !== 'lock-entity') continue;
    const was = entityLockGeometry(document, sketch, data.objectId, before);
    const now = entityLockGeometry(document, sketch, data.objectId, after);
    const moved =
      !was ||
      !now ||
      now.some(
        (value, index) =>
          Math.abs(value - was[index]!) >
          16 * Number.EPSILON * Math.max(1, Math.abs(value))
      );
    if (moved) return data.objectId;
  }
  return null;
}

/**
 * The values a parameter can drive in one stored relation: a dimension's
 * length, radius or angle, an offset's distance, and a pattern's spacing or
 * step. Every other relation holds no value.
 */
export function constraintDrivingValues(
  data: SketchConstraintData
): ParamValue[] {
  switch (data.constraintKind) {
    case 'distance':
    case 'radius':
    case 'offset':
      return [data.value];
    case 'angle':
      return [data.valueDeg];
    case 'pattern':
      return [
        data.layout.kind === 'linear'
          ? data.layout.spacing
          : data.layout.stepDeg
      ];
    default:
      return [];
  }
}

/**
 * The sketches a parameter edit has to solve again: those holding a relation
 * whose expression evaluates differently under `after` than under `before`.
 * Their stored geometry was solved under the old value, so it would
 * otherwise keep the old size or (for a pattern) the old copy positions
 * while the relation and its label read the new value.
 */
export function sketchesDrivenByParameterEdit(
  sketches: readonly SketchNode[],
  before: ResolveParam,
  after: ResolveParam
): SketchNode[] {
  return sketches.filter(
    (sketch) =>
      sketch.constraints?.some(({ data }) =>
        constraintDrivingValues(data).some(
          (value) => typeof value === 'string' && before(value) !== after(value)
        )
      ) ?? false
  );
}

/** Ids of the entity lock holding one whole entity (none or one). */
export function entityLockConstraintIds(
  sketch: SketchNode,
  objectId: string
): string[] {
  return (sketch.constraints ?? [])
    .filter(
      ({ data }) =>
        data.constraintKind === 'lock-entity' && data.objectId === objectId
    )
    .map(({ constraintId }) => constraintId);
}

/** Ids of the point locks on any point of one entity. */
export function entityPointLockConstraintIds(
  sketch: SketchNode,
  objectId: string
): string[] {
  return (sketch.constraints ?? [])
    .filter(
      ({ data }) =>
        data.constraintKind === 'lock' && data.point.objectId === objectId
    )
    .map(({ constraintId }) => constraintId);
}

/** Ids of the lock constraints holding one point. */
export function lockConstraintIds(
  sketch: SketchNode,
  ref: SketchPointRef
): string[] {
  return (sketch.constraints ?? [])
    .filter(
      ({ data }) =>
        data.constraintKind === 'lock' &&
        data.point.objectId === ref.objectId &&
        data.point.point === ref.point
    )
    .map(({ constraintId }) => constraintId);
}

/**
 * Ids of the relations that join one point to other geometry: coincidences
 * naming it on either side, a midpoint it sits on, and a curve it lies on.
 * Disconnect removes exactly these, leaving dimensions, locks and the
 * relations of every other point alone.
 */
export function disconnectConstraintIds(
  sketch: SketchNode,
  ref: SketchPointRef
): string[] {
  const at = (point: SketchPointRef) =>
    point.objectId === ref.objectId && point.point === ref.point;
  return (sketch.constraints ?? [])
    .filter(({ data }) => {
      switch (data.constraintKind) {
        case 'coincident':
          return at(data.a) || at(data.b);
        case 'midpoint':
        case 'point-on-object':
          return at(data.point);
        default:
          return false;
      }
    })
    .map(({ constraintId }) => constraintId);
}

export type MeasureDimensionResult = { value: number } | { error: string };

type ResolveParam = (value: number | string) => number | undefined;

function pointPosition(
  document: ProjectDocument,
  sketch: SketchNode,
  pick: ConstraintPick,
  resolve: ResolveParam
): { x: number; y: number } | null {
  if (pick.kind !== 'point') {
    return null;
  }
  const data = sketchObjectData(document, sketch, pick.objectId);
  if (!data) {
    return null;
  }
  if (data.objectKind === 'line') {
    if (pick.point === 'center') {
      return null;
    }
    const x = resolve(pick.point === 'start' ? data.x1 : data.x2);
    const y = resolve(pick.point === 'start' ? data.y1 : data.y2);
    return x === undefined || y === undefined ? null : { x, y };
  }
  if (data.objectKind === 'circle') {
    const x = resolve(data.centerX);
    const y = resolve(data.centerY);
    return x === undefined || y === undefined ? null : { x, y };
  }
  if (data.objectKind === 'arc') {
    const centerX = resolve(data.centerX);
    const centerY = resolve(data.centerY);
    if (centerX === undefined || centerY === undefined) {
      return null;
    }
    if (pick.point === 'center') {
      return { x: centerX, y: centerY };
    }
    const radius = resolve(data.radius);
    const angleDeg = resolve(
      pick.point === 'start' ? data.startAngleDeg : data.endAngleDeg
    );
    if (radius === undefined || angleDeg === undefined) {
      return null;
    }
    const angle = (angleDeg * Math.PI) / 180;
    return {
      x: centerX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle)
    };
  }
  if (data.objectKind === 'ellipse' && pick.point === 'center') {
    const x = resolve(data.centerX);
    const y = resolve(data.centerY);
    return x === undefined || y === undefined ? null : { x, y };
  }
  if (data.objectKind === 'point' && pick.point === 'center') {
    const x = resolve(data.x);
    const y = resolve(data.y);
    return x === undefined || y === undefined ? null : { x, y };
  }
  if (data.objectKind === 'spline' && pick.point !== 'center') {
    // An open spline passes through its first and last points.
    const point =
      pick.point === 'start'
        ? data.points[0]
        : data.points[data.points.length - 1];
    const x = point ? resolve(point.x) : undefined;
    const y = point ? resolve(point.y) : undefined;
    return x === undefined || y === undefined ? null : { x, y };
  }
  return null;
}

/** Current geometric value used to prefill a newly placed driving dimension. */
export function measureDrivingDimension(
  document: ProjectDocument,
  sketch: SketchNode,
  kind: DrivingDimensionKind,
  picks: readonly ConstraintPick[],
  resolve: ResolveParam
): MeasureDimensionResult {
  if (picks.length !== 2) {
    return {
      error: `${kind === 'distance' ? 'Distance' : 'Angle'} needs two picks.`
    };
  }
  if (kind === 'distance') {
    const a = pointPosition(document, sketch, picks[0]!, resolve);
    const b = pointPosition(document, sketch, picks[1]!, resolve);
    if (!a || !b) {
      return { error: 'The selected distance points could not be evaluated.' };
    }
    const value = Math.hypot(b.x - a.x, b.y - a.y);
    return value > 0
      ? { value }
      : { error: 'A driving distance needs two distinct points.' };
  }

  const lineVectors = picks.map((pick) => {
    if (pick.kind !== 'object') {
      return null;
    }
    const data = sketchObjectData(document, sketch, pick.objectId);
    if (!data || data.objectKind !== 'line') {
      return null;
    }
    const x1 = resolve(data.x1);
    const y1 = resolve(data.y1);
    const x2 = resolve(data.x2);
    const y2 = resolve(data.y2);
    return x1 === undefined ||
      y1 === undefined ||
      x2 === undefined ||
      y2 === undefined
      ? null
      : { x: x2 - x1, y: y2 - y1 };
  });
  const [a, b] = lineVectors;
  const denominator = a && b ? Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) : 0;
  if (!a || !b || denominator === 0) {
    return { error: 'The selected angle lines could not be evaluated.' };
  }
  const cosine = Math.max(
    -1,
    Math.min(1, (a.x * b.x + a.y * b.y) / denominator)
  );
  return { value: (Math.acos(cosine) * 180) / Math.PI };
}

/**
 * A pattern's spacing or step as its label reads it: the value it evaluates
 * to, rounded for reading, never the expression text it may be stored as.
 * An expression that no longer evaluates reads as a dash.
 */
function patternStepText(
  value: ParamValue,
  resolve?: (value: ParamValue) => number | undefined
): string {
  let evaluated: number | undefined;
  if (typeof value === 'number') {
    evaluated = value;
  } else {
    try {
      evaluated = resolve?.(value);
    } catch {
      evaluated = undefined;
    }
  }
  return evaluated !== undefined && Number.isFinite(evaluated)
    ? String(Math.round(evaluated * 1000) / 1000)
    : '—';
}

/**
 * Compact one-line description for the constraint list. `resolve` evaluates
 * the expression a pattern's spacing or step is stored as.
 */
export function describeConstraint(
  data: SketchConstraintData,
  nameOf: (objectId: EntityId) => string,
  pointName: (ref: SketchPointRef) => string = (ref) =>
    `${ref.point} of ${nameOf(ref.objectId)}`,
  resolve?: (value: ParamValue) => number | undefined
): string {
  const pair = (a: SketchPointRef, b: SketchPointRef, join: string) => {
    const first = pointName(a);
    const second = pointName(b);
    // A shape's own corner joins two of its sides at one named corner.
    return first === second ? first : `${first} ${join} ${second}`;
  };
  switch (data.constraintKind) {
    case 'horizontal':
    case 'vertical':
      return `${data.constraintKind === 'horizontal' ? 'Horizontal' : 'Vertical'} · ${nameOf(data.objectId)}`;
    case 'parallel':
      return `Parallel · ${nameOf(data.a)} ∥ ${nameOf(data.b)}`;
    case 'perpendicular':
      return `Perpendicular · ${nameOf(data.a)} ⊥ ${nameOf(data.b)}`;
    case 'equal':
      return `Equal · ${nameOf(data.a)} = ${nameOf(data.b)}`;
    case 'tangent':
      return `Tangent · ${nameOf(data.a)} ○ ${nameOf(data.b)}`;
    case 'concentric':
      return `Concentric · ${nameOf(data.a)} ◎ ${nameOf(data.b)}`;
    case 'coincident':
      return `Coincident · ${pair(data.a, data.b, '=')}`;
    case 'midpoint':
      return `Midpoint · ${pointName(data.point)} on ${nameOf(data.line)}`;
    case 'distance':
      return `Distance ${String(data.value)} · ${pair(data.a, data.b, '↔')}`;
    case 'radius':
      return `${data.diameter ? 'Diameter' : 'Radius'} ${String(data.value)} · ${nameOf(data.objectId)}`;
    case 'angle':
      return `Angle ${String(data.valueDeg)}° · ${nameOf(data.a)} ∠ ${nameOf(data.b)}`;
    case 'symmetric':
      return `Symmetric · ${pair(data.a, data.b, '↔')} about ${nameOf(data.axis)}`;
    case 'point-on-object':
      return `Point on curve · ${pointName(data.point)} on ${nameOf(data.objectId)}`;
    case 'lock':
      return `Lock · ${pointName(data.point)}`;
    case 'lock-entity':
      return `Lock · ${nameOf(data.objectId)}`;
    case 'pattern': {
      const count = data.instances.length + 1;
      return data.layout.kind === 'linear'
        ? `Linear pattern ${patternStepText(data.layout.spacing, resolve)} · ${nameOf(data.source)} ×${count} along ${nameOf(data.layout.direction)}`
        : `Circular pattern ${patternStepText(data.layout.stepDeg, resolve)}° · ${nameOf(data.source)} ×${count} about ${pointName(data.layout.pivot)}${data.layout.orientation === 'uniform' ? ', uniform' : ''}`;
    }
    case 'offset': {
      const first = data.pairs[0]!;
      const more = data.pairs.length - 1;
      return `Offset ${String(data.value)} · ${nameOf(first.copy)} from ${nameOf(first.source)}${more > 0 ? ` +${more}` : ''}`;
    }
  }
}

/**
 * The constraint tools the selection dock offers for one selected object:
 * those whose FIRST pick is that object. Point-first tools (coincident,
 * midpoint, distance) stay on the rail, where the pick sequence starts from
 * a snap point rather than from the selection.
 */
export function constraintToolsForObject(
  objectKind: SketchObjectData['objectKind']
): readonly ConstraintToolSpec[] {
  const kinds: readonly PendingConstraintKind[] =
    objectKind === 'line'
      ? [
          'horizontal',
          'vertical',
          'parallel',
          'perpendicular',
          'equal',
          'tangent',
          'angle'
        ]
      : objectKind === 'circle'
        ? ['equal', 'tangent', 'concentric', 'radius']
        : objectKind === 'arc'
          ? ['equal', 'tangent', 'concentric', 'radius']
          : objectKind === 'ellipse'
            ? ['equal', 'concentric']
            : [];
  return kinds.map(constraintToolSpec);
}

/** Stands for the sketch's own axes, which horizontal and vertical turn a line to. */
const SKETCH_AXES = 'axes';

/** The two things a relation holds at one angle to each other, if it does. */
function directionTie(data: SketchConstraintData): [string, string] | null {
  switch (data.constraintKind) {
    case 'horizontal':
    case 'vertical':
    case 'lock-entity':
      return [String(data.objectId), SKETCH_AXES];
    case 'parallel':
    case 'perpendicular':
    case 'angle':
      return [String(data.a), String(data.b)];
    default:
      return null;
  }
}

/**
 * The shortest chain of stored relations that already sets the direction a
 * refused one asks to change: Horizontal for a Vertical on the same line,
 * Horizontal and Parallel for a Vertical on the line beside it. Empty when
 * that direction was free, or the refused relation sets none.
 *
 * The residuals cannot say this. The solver meets both directions by
 * shrinking the line to a point, so the relation in the way reads as
 * satisfied and the line's length, which is in nobody's way, takes it all.
 */
function directionRivals(
  stored: readonly SketchConstraintData[],
  refused: SketchConstraintData
): SketchConstraintData[] {
  const [from, to] = directionTie(refused) ?? [];
  if (!from || !to) return [];
  const reached = new Map<
    string,
    { by: SketchConstraintData; from: string } | null
  >([[from, null]]);
  // A Map visits what is added to it on the way, so this walks outwards.
  for (const at of reached.keys()) {
    for (const by of stored) {
      const tie = directionTie(by);
      if (!tie?.includes(at)) continue;
      const next = tie[0] === at ? tie[1] : tie[0];
      if (!reached.has(next)) reached.set(next, { by, from: at });
    }
  }
  const chain: SketchConstraintData[] = [];
  for (let step = reached.get(to); step; step = reached.get(step.from)) {
    chain.unshift(step.by);
  }
  return chain;
}

/**
 * Human-readable names of the constraints a refused edit fights: the
 * relations that already set the direction it asks for, or else the ones
 * with the worst solve residuals. Pure lookup over the given sketch's stored
 * constraints; unknown ids are skipped, so a stale residual can never surface
 * a phantom culprit. `exclude` leaves out the constraint that was being
 * added: it is the refused value, not a culprit. `resolve` evaluates a
 * pattern's stored spacing or step for its label.
 */
export function topResidualConstraints(
  document: ProjectDocument,
  sketch: SketchNode | undefined,
  residuals: ReadonlyArray<{ constraintId: string; maxResidual: number }>,
  limit = 2,
  exclude: ReadonlySet<string> = new Set(),
  resolve?: (value: ParamValue) => number | undefined
): string[] {
  if (!sketch) return [];
  const labels = sketchObjectLabels(resolvedSketchDocument(document), sketch);
  const nameOf = (objectId: EntityId) =>
    labels.get(String(objectId)) ?? 'entity';
  const pointName = sketchPointNamer(sketch, labels);
  const byId = new Map(
    (sketch.constraints ?? []).map((constraint) => [
      String(constraint.constraintId),
      constraint.data
    ])
  );
  const describe = (data: SketchConstraintData) =>
    describeConstraint(data, nameOf, pointName, resolve);
  const stored = [...byId].flatMap(([id, data]) =>
    exclude.has(id) ? [] : [data]
  );
  const refused = [...exclude].flatMap((id) => byId.get(id) ?? []);
  const rivals = refused.flatMap((data) => directionRivals(stored, data));
  if (rivals.length > 0) return rivals.slice(0, limit).map(describe);
  const finite = residuals.filter(({ maxResidual }) =>
    Number.isFinite(maxResidual)
  );
  // A solve that failed stops short of its tolerance everywhere, so what is
  // a thousandth of the real miss is a leftover, not a part of the conflict.
  const leftover = Math.max(
    1e-10,
    ...finite.map(({ maxResidual }) => maxResidual * 1e-3)
  );
  const broken = finite
    .filter(({ maxResidual }) => maxResidual > leftover)
    .sort((a, b) => b.maxResidual - a.maxResidual)
    .flatMap(({ constraintId }) => {
      const data = byId.get(String(constraintId));
      return data && !exclude.has(String(constraintId)) ? [data] : [];
    });
  // Least squares spreads one conflict over every relation it runs through,
  // and a corner joint can take the most of it. The number someone typed is
  // what they can change, so the dimensions are named when there are any.
  // Beside the worst of them stands any relation on just what a refused
  // relation is on (Concentric, when Tangent was refused): its opposite.
  const isDimension = (data: SketchConstraintData) =>
    constraintDrivingValues(data).length > 0;
  const on = (data: SketchConstraintData) =>
    sketch.objectIds
      .filter((objectId) => constraintReferencesObject(data, String(objectId)))
      .join();
  const refusedOn = new Set(
    refused.filter((data) => !isDimension(data)).map(on)
  );
  const [worst, ...dimensions] = broken.filter(isDimension);
  const culprits = worst
    ? [
        worst,
        ...broken.filter(
          (data) =>
            !isDimension(data) &&
            data.constraintKind !== 'coincident' &&
            refusedOn.has(on(data))
        ),
        ...dimensions
      ]
    : broken;
  return culprits.slice(0, Math.max(0, limit)).map(describe);
}

/**
 * What a refused relation or dimension says: the refused value first, then
 * what it fights, once. The sketch is left as it was, so Undo still undoes
 * the step before the refusal.
 */
export function constraintRefusalMessage(
  refused: string,
  culprits: readonly string[]
): string {
  const against =
    culprits.length > 0
      ? `it conflicts with ${culprits.join('; ')}`
      : 'it conflicts with the existing constraints';
  return `${refused} was not added: ${against}. The sketch is unchanged; edit or remove a conflicting constraint to make room for it.`;
}

/**
 * True for the solver's own refusal of a result that shrank an entity to
 * nothing. It comes as an error, without the residuals a refusal has.
 */
export function isSketchCollapse(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith('Sketch solve would collapse')
  );
}

/** True when the constraint mentions the object, as a whole or by a point. */
export function constraintReferencesObject(
  data: SketchConstraintData,
  objectId: string
): boolean {
  const refs = (value: unknown): string | null =>
    typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'objectId' in value
        ? String((value as SketchPointRef).objectId)
        : null;
  switch (data.constraintKind) {
    case 'horizontal':
    case 'vertical':
    case 'radius':
      return data.objectId === objectId;
    case 'midpoint':
      return refs(data.point) === objectId || data.line === objectId;
    case 'symmetric':
      return (
        refs(data.a) === objectId ||
        refs(data.b) === objectId ||
        data.axis === objectId
      );
    case 'point-on-object':
      return refs(data.point) === objectId || data.objectId === objectId;
    case 'lock':
      return refs(data.point) === objectId;
    case 'offset':
      return data.pairs.some(
        ({ source, copy }) => source === objectId || copy === objectId
      );
    case 'lock-entity':
      return data.objectId === objectId;
    case 'pattern':
      return (
        data.source === objectId ||
        data.instances.some((instance) => instance.objectId === objectId) ||
        (data.layout.kind === 'linear'
          ? data.layout.direction === objectId
          : data.layout.pivot.objectId === objectId)
      );
    default:
      return refs(data.a) === objectId || refs(data.b) === objectId;
  }
}

/**
 * Returns only sketch entities named by constraints with a measured residual.
 * The solver does not identify a unique culprit for rank redundancy, so this
 * deliberately leaves those cases unhighlighted instead of guessing.
 */
export function residualConstraintObjectIds(
  sketch: SketchNode | undefined,
  residuals: ReadonlyArray<{ constraintId: string; maxResidual: number }>,
  tolerance = 1e-10
): string[] {
  if (!sketch) return [];
  const byId = new Map(
    (sketch.constraints ?? []).map((constraint) => [
      String(constraint.constraintId),
      constraint.data
    ])
  );
  const ids = new Set<string>();
  for (const residual of residuals) {
    if (
      !Number.isFinite(residual.maxResidual) ||
      residual.maxResidual <= tolerance
    ) {
      continue;
    }
    const data = byId.get(String(residual.constraintId));
    if (!data) continue;
    for (const objectId of sketch.objectIds) {
      if (constraintReferencesObject(data, objectId)) ids.add(objectId);
    }
  }
  return [...ids];
}

/**
 * Sketch-wide defined state, derived from the solver's own evidence.
 *
 * The pinned GCS kernel reports one DOF scalar, one classification and
 * per-constraint residuals for the whole sketch (`GcsSolveDiagnostics` /
 * `GcsDofResult` in `remus-wasm`'s `.d.ts`): it never names a per-entity or
 * per-parameter freedom. So this state is all-or-nothing on purpose —
 * `fully-defined` paints every entity and every snap point, anything weaker
 * leaves geometry in its normal style rather than guessing which entity is
 * still free. `unknown` is "no solve has run yet", also normal style.
 */
export type SketchDefinedState =
  | 'fully-defined'
  | 'under-defined'
  | 'over-constrained'
  | 'conflict'
  | 'unknown';

export interface SketchDefinedSummary {
  state: SketchDefinedState;
  /** Sketch-wide DOF read from the outcome, or null when no solve ran. */
  dof: number | null;
  /**
   * True only when the solver proved the whole sketch fixed: converged, not
   * rolled back, classified solved, zero DOF. The only state that may paint
   * geometry in the fully-defined colour.
   */
  fullyDefined: boolean;
}

type DefinedStateOutcome = Pick<
  SketchSolveOutcome,
  'classification' | 'converged' | 'rolledBack' | 'dof'
>;

/** Reduces one solve outcome to the sketch-wide defined state. Pure. */
export function sketchDefinedState(
  outcome: DefinedStateOutcome | null | undefined
): SketchDefinedSummary {
  if (!outcome) {
    return { state: 'unknown', dof: null, fullyDefined: false };
  }
  if (
    !outcome.converged ||
    outcome.rolledBack ||
    outcome.classification === 'unsatisfied'
  ) {
    return {
      state: 'conflict',
      dof: outcome.dof.dof,
      fullyDefined: false
    };
  }
  if (outcome.classification === 'redundant') {
    return {
      state: 'over-constrained',
      dof: outcome.dof.dof,
      fullyDefined: false
    };
  }
  if (outcome.classification === 'solved' && outcome.dof.dof === 0) {
    return { state: 'fully-defined', dof: 0, fullyDefined: true };
  }
  // `underConstrained`, or a `solved` that still reports freedom: the sketch
  // is free somewhere, but the kernel will not say where, so no entity may
  // claim the under-defined colour either.
  return {
    state: 'under-defined',
    dof: outcome.dof.dof,
    fullyDefined: false
  };
}

/**
 * The entity (or snap-point) ids that may wear the fully-defined colour.
 * All-or-nothing by solver-evidence design: every id when the sketch proved
 * fully defined, none otherwise — so a caller can pass object ids, point
 * keys, or both, and agreement between the pill, the geometry and the
 * constraint list holds by construction.
 */
export function fullyDefinedIds(
  ids: readonly string[],
  summary: SketchDefinedSummary
): string[] {
  return summary.fullyDefined ? [...ids] : [];
}

/** Stable key for a constraint-schema snap point (`objectId.point`). */
export function definedPointKey(
  objectId: string,
  point: 'start' | 'end' | 'center'
): string {
  return `${objectId}.${point}`;
}

/**
 * What a relation holds while it is applied as it is added: the first pick,
 * so the later picks move to meet it (ZC-041). A point pick holds that point
 * alone, an object pick the whole object. A single-pick relation has nothing
 * to hold against, so it solves free.
 */
export function relationSolveAnchor(
  picks: readonly ConstraintPick[]
): SketchSolveAnchor | undefined {
  const first = picks[0];
  if (!first || picks.length < 2) return undefined;
  return first.kind === 'point'
    ? {
        points: [{ objectId: first.objectId as EntityId, point: first.point }]
      }
    : { objectIds: [first.objectId] };
}

export type SelectionConstraintPlan =
  | { action: 'refuse'; reason: string }
  /** Single-pick tool: the constraint is complete. */
  | { action: 'add'; data: SketchConstraintData; label: string }
  /** Two-pick tool: arm it with the selection already taken as pick 1. */
  | { action: 'arm'; pick: ConstraintPick; label: string; picks: 2 };

/**
 * What choosing a constraint tool from the selection dock should do: the
 * selected object is pick 1, so a single-pick tool finishes at once and a
 * two-pick tool arms with only the second pick left. Refusals are the same
 * ones the rail's picking gives.
 */
export function planConstraintFromSelection(
  document: ProjectDocument,
  sketch: SketchNode,
  kind: PendingConstraintKind,
  objectId: string
): SelectionConstraintPlan {
  const spec = constraintToolSpec(kind);
  if (spec.pickKinds[0] !== 'object') {
    return {
      action: 'refuse',
      reason: `${spec.label} starts from a snap point: use the rail. ${spec.hint}`
    };
  }
  const pick: ConstraintPick = { kind: 'object', objectId };
  const refusal = refusePick(document, sketch, kind, [], pick);
  if (refusal) {
    return { action: 'refuse', reason: refusal };
  }
  if (spec.picks === 1) {
    const built = buildConstraint(document, sketch, kind, [pick]);
    return 'error' in built
      ? { action: 'refuse', reason: built.error }
      : { action: 'add', data: built.data, label: spec.label };
  }
  return { action: 'arm', pick, label: spec.label, picks: 2 };
}
