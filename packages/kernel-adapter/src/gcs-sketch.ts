import type {
  EntityId,
  SketchConstraint,
  SketchConstraintData,
  SketchPointRef
} from '@openzcad/shared';
import {
  patternInstanceAt,
  placementMiss,
  placementTolerance,
  seedOffsetCopies,
  seedPatternInstances
} from './gcs-pattern';

/**
 * Document sketch → kernel GCS mapping.
 *
 * The kernel's constraint solver works on points, lines, circles, and arcs
 * addressed by dense per-sketch handles; the document stores self-contained
 * parametric objects addressed by `EntityId`. This module owns the mapping
 * between the two — deterministic per solve (objects are added in the
 * caller-supplied order), so constraint references never dangle within a
 * call, and rebuilt from scratch on every solve, so nothing here persists.
 *
 * Kept free of any kernel import so it can be exercised against a stub,
 * like `body-properties.ts`.
 */

/** The kernel surface a solve needs, narrowed for stubbing. */
export interface GcsKernelSurface {
  gcsNew(): number;
  gcsAddPoint(sketch: number, x: number, y: number, fixed: boolean): number;
  gcsAddLine(sketch: number, p1: number, p2: number): number;
  gcsAddCircle(sketch: number, center: number, radius: number): number;
  gcsAddArc(sketch: number, center: number, start: number, end: number): number;
  gcsAddEllipse(
    sketch: number,
    center: number,
    a: number,
    b: number,
    angle: number
  ): number;
  gcsEllipseParams(sketch: number, ellipse: number): Float64Array;
  gcsAddConstraint(sketch: number, json: string): number;
  gcsSolveDetailed(
    sketch: number,
    maxIterations: number,
    tolerance: number
  ): unknown;
  gcsPointPosition(sketch: number, point: number): Float64Array;
  gcsCircleRadius(sketch: number, circle: number): number;
  gcsDof(sketch: number): unknown;
}

/** A sketch object with every dimension resolved to a number. */
export type ResolvedSketchObject =
  | {
      objectId: EntityId;
      kind: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      objectId: EntityId;
      kind: 'circle';
      centerX: number;
      centerY: number;
      radius: number;
    }
  | {
      objectId: EntityId;
      kind: 'arc';
      centerX: number;
      centerY: number;
      radius: number;
      startAngleDeg: number;
      endAngleDeg: number;
    }
  | {
      /**
       * I01. Solved as the kernel's full ellipse, so an elliptical arc is
       * held by its centre and carrier; its parameter range rides along.
       */
      objectId: EntityId;
      kind: 'ellipse';
      centerX: number;
      centerY: number;
      radiusX: number;
      radiusY: number;
      rotationDeg: number;
    }
  | {
      /**
       * I01. Every fit or control point is a solver point; an open spline's
       * first and last points are its constrainable `start` and `end`. No
       * curve relation exists for spline points on the pinned kernel, so
       * points nothing constrains stay where they are.
       */
      objectId: EntityId;
      kind: 'spline';
      points: { x: number; y: number }[];
      closed: boolean;
    }
  | {
      /** I01 (schema v59). A lone solver point, named `center`. */
      objectId: EntityId;
      kind: 'point';
      x: number;
      y: number;
    };

/** Solved geometry read back from the kernel, same shapes as the input. */
export type SolvedSketchObject = ResolvedSketchObject;

export interface SketchDofSummary {
  dof: number;
  rank: number;
  numParams: number;
  numEquations: number;
}

export interface SketchSolveOutcome {
  classification: 'solved' | 'underConstrained' | 'redundant' | 'unsatisfied';
  converged: boolean;
  iterations: number;
  maxResidual: number;
  /** True when the kernel restored pre-solve geometry after a failed solve. */
  rolledBack: boolean;
  dof: SketchDofSummary;
  /** Worst residual per document constraint after the solve. */
  constraintResiduals: { constraintId: string; maxResidual: number }[];
  /**
   * Solved geometry, one entry per input object, in sketch-plane
   * coordinates. Meaningful when the solve converged; on a rolled-back
   * solve this reads back the restored pre-solve geometry.
   */
  objects: SolvedSketchObject[];
}

/**
 * Geometry a solve holds where it is: every point (and a circle's radius) of
 * each listed object, and each listed point alone. Used when a relation is
 * applied as it is added, so its first pick stays put; never persisted.
 */
export interface SketchSolveAnchor {
  objectIds?: readonly string[];
  points?: readonly SketchPointRef[];
}

interface ObjectHandles {
  kind: 'line' | 'circle' | 'arc' | 'ellipse' | 'spline' | 'point';
  /** The solver entity; −1 for a spline or a point, which are points only. */
  entity: number;
  points: Partial<Record<'start' | 'end' | 'center', number>>;
  /** A spline's every point, in order. */
  pointList?: number[];
}

const RADIANS_PER_DEGREE = Math.PI / 180;

function parseKernelJson(raw: unknown, what: string): Record<string, unknown> {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new Error(`The kernel returned an unreadable ${what} result.`);
  }
  return payload as Record<string, unknown>;
}

function requireNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`The kernel solve result is missing a numeric "${key}".`);
  }
  return value;
}

/** The size whose collapse means the solve degenerated the entity. */
function solvedEntitySize(object: ResolvedSketchObject): number {
  switch (object.kind) {
    case 'line':
      return Math.hypot(object.x2 - object.x1, object.y2 - object.y1);
    case 'circle':
    case 'arc':
      return object.radius;
    case 'ellipse':
      return Math.min(object.radiusX, object.radiusY);
    case 'point':
      // A point has no size to collapse.
      return 1;
    case 'spline': {
      const first = object.points[0];
      return first
        ? Math.max(
            ...object.points.map((point) =>
              Math.hypot(point.x - first.x, point.y - first.y)
            )
          )
        : 0;
    }
  }
}

/**
 * Runs one full add-solve-read cycle against a fresh kernel GCS sketch.
 *
 * `resolveValue` turns a constraint's `ParamValue` into a number against the
 * document's parameter scope — expressions stay in the document, only their
 * resolved values cross into the solver.
 */
export function solveSketchWithGcs(
  kernel: GcsKernelSurface,
  inputObjects: ResolvedSketchObject[],
  constraints: SketchConstraint[],
  resolveValue: (value: number | string, label: string) => number,
  options: {
    maxIterations?: number;
    tolerance?: number;
    anchor?: SketchSolveAnchor;
    /**
     * S05: state an offset chain's every corner, even where two sources
     * start collinear; set on the retry when a skipped corner missed.
     */
    stateEveryCorner?: boolean;
  } = {}
): SketchSolveOutcome {
  const sketch = kernel.gcsNew();
  const handles = new Map<EntityId, ObjectHandles>();
  const anchoredObjects = new Set(options.anchor?.objectIds ?? []);
  const anchoredPoints = new Set(
    (options.anchor?.points ?? []).map((ref) => `${ref.objectId}:${ref.point}`)
  );
  const held = (objectId: string, point: 'start' | 'end' | 'center') =>
    anchoredObjects.has(objectId) || anchoredPoints.has(`${objectId}:${point}`);
  const objects = seedOffsetCopies(
    seedPatternInstances(
      inputObjects,
      constraints,
      resolveValue,
      (objectId) =>
        anchoredObjects.has(objectId) ||
        (['start', 'end', 'center'] as const).some((point) =>
          anchoredPoints.has(`${objectId}:${point}`)
        )
    ),
    constraints,
    resolveValue,
    (objectId) =>
      anchoredObjects.has(objectId) ||
      (['start', 'end', 'center'] as const).some((point) =>
        anchoredPoints.has(`${objectId}:${point}`)
      )
  );

  for (const object of objects) {
    if (handles.has(object.objectId)) {
      throw new Error(`Sketch object ${object.objectId} appears twice.`);
    }
    if (object.kind === 'line') {
      const start = kernel.gcsAddPoint(
        sketch,
        object.x1,
        object.y1,
        held(object.objectId, 'start')
      );
      const end = kernel.gcsAddPoint(
        sketch,
        object.x2,
        object.y2,
        held(object.objectId, 'end')
      );
      handles.set(object.objectId, {
        kind: 'line',
        entity: kernel.gcsAddLine(sketch, start, end),
        points: { start, end }
      });
    } else if (object.kind === 'circle') {
      const center = kernel.gcsAddPoint(
        sketch,
        object.centerX,
        object.centerY,
        held(object.objectId, 'center')
      );
      handles.set(object.objectId, {
        kind: 'circle',
        entity: kernel.gcsAddCircle(sketch, center, object.radius),
        points: { center }
      });
    } else if (object.kind === 'ellipse') {
      const center = kernel.gcsAddPoint(
        sketch,
        object.centerX,
        object.centerY,
        held(object.objectId, 'center')
      );
      handles.set(object.objectId, {
        kind: 'ellipse',
        entity: kernel.gcsAddEllipse(
          sketch,
          center,
          object.radiusX,
          object.radiusY,
          object.rotationDeg * RADIANS_PER_DEGREE
        ),
        points: { center }
      });
    } else if (object.kind === 'point') {
      handles.set(object.objectId, {
        kind: 'point',
        entity: -1,
        points: {
          center: kernel.gcsAddPoint(
            sketch,
            object.x,
            object.y,
            held(object.objectId, 'center')
          )
        }
      });
    } else if (object.kind === 'spline') {
      // A held spline holds every point; a held end, that end alone.
      const last = object.points.length - 1;
      const pointList = object.points.map((point, index) =>
        kernel.gcsAddPoint(
          sketch,
          point.x,
          point.y,
          anchoredObjects.has(object.objectId) ||
            (!object.closed &&
              ((index === 0 && held(object.objectId, 'start')) ||
                (index === last && held(object.objectId, 'end'))))
        )
      );
      handles.set(object.objectId, {
        kind: 'spline',
        entity: -1,
        points: object.closed
          ? {}
          : { start: pointList[0]!, end: pointList[pointList.length - 1]! },
        pointList
      });
    } else {
      const startAngle = object.startAngleDeg * RADIANS_PER_DEGREE;
      const endAngle = object.endAngleDeg * RADIANS_PER_DEGREE;
      const center = kernel.gcsAddPoint(
        sketch,
        object.centerX,
        object.centerY,
        held(object.objectId, 'center')
      );
      const start = kernel.gcsAddPoint(
        sketch,
        object.centerX + object.radius * Math.cos(startAngle),
        object.centerY + object.radius * Math.sin(startAngle),
        held(object.objectId, 'start')
      );
      const end = kernel.gcsAddPoint(
        sketch,
        object.centerX + object.radius * Math.cos(endAngle),
        object.centerY + object.radius * Math.sin(endAngle),
        held(object.objectId, 'end')
      );
      handles.set(object.objectId, {
        kind: 'arc',
        entity: kernel.gcsAddArc(sketch, center, start, end),
        points: { center, start, end }
      });
    }
  }

  const objectHandles = (objectId: EntityId): ObjectHandles => {
    const entry = handles.get(objectId);
    if (!entry) {
      throw new Error(
        `Constraint references object ${objectId}, which is not solvable sketch geometry.`
      );
    }
    return entry;
  };
  const pointHandle = (ref: SketchPointRef): number => {
    const points = objectHandles(ref.objectId).points;
    // Own entries only: a stored point name such as "__proto__" must not
    // reach an inherited member, and only a solver handle (a number) may be
    // sent to the kernel.
    const handle =
      typeof ref.point === 'string' && Object.hasOwn(points, ref.point)
        ? points[ref.point]
        : undefined;
    if (typeof handle !== 'number') {
      throw new Error(
        `Object ${ref.objectId} has no '${ref.point}' point to constrain.`
      );
    }
    return handle;
  };

  // One kernel constraint handle per document constraint, in order, so the
  // residual read-back below can be keyed by document constraint id.
  const kernelHandles: { constraintId: string; handle: number }[] = [];
  const arcEndLocks: {
    constraintId: string;
    handle: number;
    x: number;
    y: number;
    radius: number;
  }[] = [];
  const lockMisses = new Map<string, number>();
  const add = (constraintId: string, payload: Record<string, unknown>) => {
    kernelHandles.push({
      constraintId,
      handle: kernel.gcsAddConstraint(sketch, JSON.stringify(payload))
    });
  };

  // A circle's radius is a solver parameter, not a point, so a held circle
  // also gets a radius constraint at its current value. It has no document
  // id, so it never appears in the residuals read back below.
  for (const object of objects) {
    if (object.kind === 'circle' && anchoredObjects.has(object.objectId)) {
      kernel.gcsAddConstraint(
        sketch,
        JSON.stringify({
          type: 'circleRadius',
          circle: objectHandles(object.objectId).entity,
          value: object.radius
        })
      );
    }
    // A held ellipse keeps its two semiaxes and its rotation the same way:
    // its centre alone leaves its shape free to the other relations.
    if (object.kind === 'ellipse' && anchoredObjects.has(object.objectId)) {
      const ellipse = objectHandles(object.objectId).entity;
      for (const payload of [
        { type: 'ellipseAxisA', ellipse, value: object.radiusX },
        { type: 'ellipseAxisB', ellipse, value: object.radiusY },
        {
          type: 'ellipseAngle',
          ellipse,
          value: object.rotationDeg * RADIANS_PER_DEGREE
        }
      ]) {
        kernel.gcsAddConstraint(sketch, JSON.stringify(payload));
      }
    }
  }

  // S05 pattern relations. Every instance is stated against the source
  // directly (never against its neighbour), so an instance deleted leaves
  // the others exact, and each instance gets exactly its own freedoms:
  // two for where its anchor lies, the rest for its size and turn.
  const resolvedPoint = (ref: SketchPointRef): { x: number; y: number } => {
    const object = objects.find((entry) => entry.objectId === ref.objectId);
    if (object?.kind === 'line') {
      return ref.point === 'end'
        ? { x: object.x2, y: object.y2 }
        : { x: object.x1, y: object.y1 };
    }
    if (object?.kind === 'arc' && ref.point !== 'center') {
      const angle =
        (ref.point === 'start' ? object.startAngleDeg : object.endAngleDeg) *
        RADIANS_PER_DEGREE;
      return {
        x: object.centerX + object.radius * Math.cos(angle),
        y: object.centerY + object.radius * Math.sin(angle)
      };
    }
    if (object && 'centerX' in object) {
      return { x: object.centerX, y: object.centerY };
    }
    if (object?.kind === 'point') return { x: object.x, y: object.y };
    throw new Error(`Object ${ref.objectId} has no point to pattern about.`);
  };
  const helperLine = (a: number, b: number) => kernel.gcsAddLine(sketch, a, b);
  const addPatternRelation = (
    id: string,
    data: Extract<SketchConstraintData, { constraintKind: 'pattern' }>
  ) => {
    const source = objectHandles(data.source);
    const at = (objectId: EntityId, point: SketchPointRef['point']) =>
      pointHandle({ objectId, point });
    const layout = data.layout;
    // The point that carries an instance's position: a line's start, a
    // round's centre — or, for a turning pattern whose pivot sits on that
    // point, the next point along, which the turn does move.
    const pivotAt =
      layout.kind === 'circular' ? resolvedPoint(layout.pivot) : null;
    const candidates: SketchPointRef['point'][] =
      source.kind === 'line'
        ? ['start', 'end']
        : source.kind === 'arc'
          ? ['center', 'start']
          : ['center'];
    const anchor =
      candidates.find((point) => {
        if (!pivotAt) return true;
        const there = resolvedPoint({ objectId: data.source, point });
        return Math.hypot(there.x - pivotAt.x, there.y - pivotAt.y) > 1e-9;
      }) ?? candidates[0]!;
    // A uniform circular pattern carries a line round by its midpoint, as
    // the tool placed it: a helper point held there (two parameters, two
    // equations) stands in for the anchor.
    const midAnchors =
      source.kind === 'line' &&
      layout.kind === 'circular' &&
      layout.orientation === 'uniform';
    const midpointOf = (objectId: EntityId): number => {
      const line = objects.find((entry) => entry.objectId === objectId);
      if (line?.kind !== 'line') {
        throw new Error(`Pattern instance ${objectId} is not a line.`);
      }
      const point = kernel.gcsAddPoint(
        sketch,
        (line.x1 + line.x2) / 2,
        (line.y1 + line.y2) / 2,
        false
      );
      add(id, {
        type: 'midpoint',
        point,
        line: objectHandles(objectId).entity
      });
      return point;
    };
    const anchorOf = (objectId: EntityId): number =>
      midAnchors ? midpointOf(objectId) : at(objectId, anchor);
    const sourceAnchor = anchorOf(data.source);
    const pivot = layout.kind === 'circular' ? pointHandle(layout.pivot) : -1;
    const radial0 = pivot >= 0 ? helperLine(pivot, sourceAnchor) : -1;
    // Signed: a negative spacing runs against the direction line.
    const spacing =
      layout.kind === 'linear' ? resolveValue(layout.spacing, 'distance') : 0;
    const stepRad =
      layout.kind === 'circular'
        ? resolveValue(layout.stepDeg, 'angle') * RADIANS_PER_DEGREE
        : 0;
    for (const { objectId, step } of data.instances) {
      const instance = objectHandles(objectId);
      if (instance.kind !== source.kind) {
        throw new Error(
          `Pattern instance ${objectId} is not a ${source.kind} like its source.`
        );
      }
      const instanceAnchor = anchorOf(objectId);
      // Position: two equations. They also admit the source's other side;
      // the seed starts each free instance at its step and the read-back
      // after the solve refuses the mirror.
      if (layout.kind === 'linear') {
        add(id, {
          type: 'parallel',
          l1: helperLine(sourceAnchor, instanceAnchor),
          l2: objectHandles(layout.direction).entity
        });
        add(id, {
          type: 'distance',
          a: sourceAnchor,
          b: instanceAnchor,
          value: Math.abs(spacing * step)
        });
      } else {
        const radial = helperLine(pivot, instanceAnchor);
        add(id, { type: 'equalLength', l1: radial0, l2: radial });
        add(id, {
          type: 'angle',
          l1: radial0,
          l2: radial,
          value: stepRad * step
        });
      }
      // Size and turn: the entity's remaining freedoms.
      const turned =
        layout.kind === 'circular' && layout.orientation === 'rotate';
      const sameTurn = (l1: number, l2: number) =>
        add(
          id,
          turned
            ? { type: 'angle', l1, l2, value: stepRad * step }
            : { type: 'parallel', l1, l2 }
        );
      if (source.kind === 'line') {
        add(id, {
          type: 'equalLength',
          l1: source.entity,
          l2: instance.entity
        });
        sameTurn(source.entity, instance.entity);
      } else if (source.kind === 'circle') {
        add(id, {
          type: 'equalRadiusCircleCircle',
          circle1: source.entity,
          circle2: instance.entity
        });
      } else if (source.kind === 'arc') {
        add(id, {
          type: 'equalRadiusArcArc',
          arc1: source.entity,
          arc2: instance.entity
        });
        // The arc's turn and sweep: its centre-to-start and centre-to-end
        // directions, each turned (or kept) like the pattern.
        for (const end of ['start', 'end'] as const) {
          sameTurn(
            helperLine(at(data.source, 'center'), at(data.source, end)),
            helperLine(at(objectId, 'center'), at(objectId, end))
          );
        }
      } else {
        throw new Error(
          `A ${source.kind} cannot be patterned by a sketch pattern relation.`
        );
      }
    }
  };

  // S05 driving offset: each copy held `value` from its source, by exactly
  // one equation per freedom the offset fixes — two for a line (its
  // distance from the source line at both ends), one for a round (its
  // radius against the source's, measured along a ray from the source's
  // centre through two helper points that add as many equations as
  // parameters). Direction and concentricity stay with the optional links
  // the Offset tool keeps where they add rank.
  const radiusOf = (objectId: EntityId): number => {
    const object = objects.find((entry) => entry.objectId === objectId);
    return object && 'radius' in object ? object.radius : 0;
  };
  // Points joined by coincidences, so a chain's shared corner is one key.
  const joinedTo = new Map<string, string>();
  const joinKey = (ref: SketchPointRef): string => {
    let key = `${ref.objectId}:${ref.point}`;
    while (joinedTo.has(key)) key = joinedTo.get(key)!;
    return key;
  };
  for (const { data } of constraints) {
    if (data.constraintKind !== 'coincident') continue;
    const a = joinKey(data.a);
    const b = joinKey(data.b);
    if (a !== b) joinedTo.set(a, b);
  }
  const lineAt = (objectId: EntityId) => {
    const object = objects.find((entry) => entry.objectId === objectId);
    return object?.kind === 'line' ? object : null;
  };
  /** Whether two lines lie on one carrier, by their input geometry. */
  const collinear = (a: EntityId, b: EntityId): boolean => {
    const p = lineAt(a);
    const q = lineAt(b);
    if (!p || !q) return false;
    const length = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
    if (!(length > 0)) return false;
    const off = (x: number, y: number) =>
      Math.abs((p.x2 - p.x1) * (y - p.y1) - (p.y2 - p.y1) * (x - p.x1)) /
      length;
    const tolerance = 1e-9 * Math.max(1, length);
    return off(q.x1, q.y1) <= tolerance && off(q.x2, q.y2) <= tolerance;
  };
  /** Each offset copy as the solve must leave it, read back afterwards. */
  const offsetChecks: {
    constraintId: string;
    expected: number;
    read: () => number | null;
    /** Its equation was left out as a collinear corner's repeat. */
    skipped?: boolean;
  }[] = [];
  const addOffsetRelation = (
    id: string,
    data: Extract<SketchConstraintData, { constraintKind: 'offset' }>
  ) => {
    const value = resolveValue(data.value, 'distance');
    if (!(value > 0)) {
      throw new Error(
        'An offset distance is positive; its side stays with each copy.'
      );
    }
    // A chain's copies share their corners; where two sources lie on one
    // carrier, the shared corner's distance from it is stated once.
    const heldFrom = new Map<string, EntityId[]>();
    for (const { source, copy, side } of data.pairs) {
      const from = objectHandles(source);
      const to = objectHandles(copy);
      if (from.kind === 'line' && to.kind === 'line') {
        for (const end of ['start', 'end'] as const) {
          const key = joinKey({ objectId: copy, point: end });
          const earlier = heldFrom.get(key) ?? [];
          const point = pointHandle({ objectId: copy, point: end });
          const skipped =
            !options.stateEveryCorner &&
            earlier.some((other) => collinear(other, source));
          offsetChecks.push({
            constraintId: id,
            expected: side * value,
            skipped,
            read: () => {
              const line = solvedObjects.find(
                (entry) => entry.objectId === source
              );
              if (line?.kind !== 'line') return null;
              const at = readPoint(point);
              const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
              return length > 0
                ? ((line.x2 - line.x1) * (at.y - line.y1) -
                    (line.y2 - line.y1) * (at.x - line.x1)) /
                    length
                : null;
            }
          });
          if (skipped) continue;
          heldFrom.set(key, [...earlier, source]);
          add(id, {
            type: 'pointLineDistance',
            point: pointHandle({ objectId: copy, point: end }),
            line: from.entity,
            value: side * value
          });
        }
        continue;
      }
      if (
        (from.kind !== 'circle' && from.kind !== 'arc') ||
        (to.kind !== 'circle' && to.kind !== 'arc')
      ) {
        throw new Error(
          `Offset ${copy} of ${source} pairs a line with a round.`
        );
      }
      const centre = pointHandle({ objectId: source, point: 'center' });
      const centreAt = resolvedPoint({ objectId: source, point: 'center' });
      // P on the copy: an arc's start, or a helper held on the copy circle
      // at its rightmost point.
      let onCopy: number;
      if (to.kind === 'arc') {
        onCopy = pointHandle({ objectId: copy, point: 'start' });
      } else {
        const copyCentre = resolvedPoint({ objectId: copy, point: 'center' });
        onCopy = kernel.gcsAddPoint(
          sketch,
          copyCentre.x + radiusOf(copy),
          copyCentre.y,
          false
        );
        add(id, { type: 'pointOnCircle', point: onCopy, circle: to.entity });
        add(id, { type: 'horizontal', line: helperLine(centre, onCopy) });
      }
      const ray = helperLine(centre, onCopy);
      // Q on the source along the same ray, where the source's radius
      // meets it.
      const copyPoint =
        to.kind === 'arc'
          ? resolvedPoint({ objectId: copy, point: 'start' })
          : (() => {
              const copyCentre = resolvedPoint({
                objectId: copy,
                point: 'center'
              });
              return { x: copyCentre.x + radiusOf(copy), y: copyCentre.y };
            })();
      const dx = copyPoint.x - centreAt.x;
      const dy = copyPoint.y - centreAt.y;
      const reach = Math.hypot(dx, dy) || 1;
      const sourceRadius = radiusOf(source);
      const onSource = kernel.gcsAddPoint(
        sketch,
        centreAt.x + (dx / reach) * sourceRadius,
        centreAt.y + (dy / reach) * sourceRadius,
        false
      );
      if (from.kind === 'circle') {
        add(id, {
          type: 'pointOnCircle',
          point: onSource,
          circle: from.entity
        });
      } else {
        add(id, {
          type: 'equalLength',
          l1: helperLine(centre, onSource),
          l2: helperLine(
            centre,
            pointHandle({ objectId: source, point: 'start' })
          )
        });
      }
      add(id, {
        type: 'pointLineDistance',
        point: onSource,
        line: ray,
        value: 0
      });
      add(id, { type: 'distance', a: onSource, b: onCopy, value });
      // The ray runs both ways from the centre and the distance is
      // unsigned: read the copy's signed reach past the source's radius.
      offsetChecks.push({
        constraintId: id,
        expected: side * value,
        read: () => {
          const c = readPoint(centre);
          const p = readPoint(onCopy);
          const q = readPoint(onSource);
          const sourceAt = solvedObjects.find(
            (entry) => entry.objectId === source
          );
          if (!sourceAt || !('radius' in sourceAt)) return null;
          const sameSide =
            (p.x - c.x) * (q.x - c.x) + (p.y - c.y) * (q.y - c.y);
          if (!(sameSide > 0)) return Number.NaN;
          return Math.hypot(p.x - c.x, p.y - c.y) - sourceAt.radius;
        }
      });
    }
  };

  // S07 (v164): two curves recorded as touching from outside or inside,
  // read back after the solve. The equations hold either way round; one that
  // settled on the other side fails its relation rather than flip the sketch.
  const tangentChecks: {
    constraintId: string;
    a: EntityId;
    b: EntityId;
    side: 'external' | 'internal';
  }[] = [];
  const onCurve = (point: number, objectId: EntityId) => {
    const curve = objectHandles(objectId);
    return curve.kind === 'circle'
      ? { type: 'pointOnCircle', point, circle: curve.entity }
      : { type: 'pointOnArc', point, arc: curve.entity };
  };
  /**
   * S07: two curves tangent anywhere along them. A helper contact point T
   * lies on both and in line with both centres: three equations for T's two
   * parameters, so the relation adds one — the centre distance. T is seeded
   * where the recorded side puts it (between the centres from outside,
   * beyond the smaller from inside), so the solve starts on that side.
   */
  const addCurveTangent = (
    id: string,
    aId: EntityId,
    bId: EntityId,
    side: 'external' | 'internal'
  ) => {
    const ca = resolvedPoint({ objectId: aId, point: 'center' });
    const cb = resolvedPoint({ objectId: bId, point: 'center' });
    const ra = radiusOf(aId);
    const rb = radiusOf(bId);
    const d = Math.hypot(cb.x - ca.x, cb.y - ca.y);
    if (!(d > 1e-9 * Math.max(1, ra + rb))) {
      throw new Error(
        "Tangent curves cannot share a centre: move one off the other's centre first."
      );
    }
    const u = { x: (cb.x - ca.x) / d, y: (cb.y - ca.y) / d };
    // From outside, T is on A towards B. From inside, T is on the larger
    // circle, on the ray from its centre through the smaller one's.
    const seed =
      side === 'external' || ra >= rb
        ? { x: ca.x + ra * u.x, y: ca.y + ra * u.y }
        : { x: cb.x - rb * u.x, y: cb.y - rb * u.y };
    const contact = kernel.gcsAddPoint(sketch, seed.x, seed.y, false);
    add(id, onCurve(contact, aId));
    add(id, onCurve(contact, bId));
    add(id, {
      type: 'pointLineDistance',
      point: contact,
      line: helperLine(
        pointHandle({ objectId: aId, point: 'center' }),
        pointHandle({ objectId: bId, point: 'center' })
      ),
      value: 0
    });
    tangentChecks.push({ constraintId: id, a: aId, b: bId, side });
  };

  for (const constraint of constraints) {
    const data = constraint.data;
    const id = constraint.constraintId;
    switch (data.constraintKind) {
      case 'coincident':
        add(id, {
          type: 'coincident',
          a: pointHandle(data.a),
          b: pointHandle(data.b)
        });
        break;
      case 'horizontal':
        add(id, {
          type: 'horizontal',
          line: objectHandles(data.objectId).entity
        });
        break;
      case 'vertical':
        add(id, {
          type: 'vertical',
          line: objectHandles(data.objectId).entity
        });
        break;
      case 'parallel':
        add(id, {
          type: 'parallel',
          l1: objectHandles(data.a).entity,
          l2: objectHandles(data.b).entity
        });
        break;
      case 'perpendicular':
        add(id, {
          type: 'perpendicular',
          l1: objectHandles(data.a).entity,
          l2: objectHandles(data.b).entity
        });
        break;
      case 'equal': {
        const a = objectHandles(data.a);
        const b = objectHandles(data.b);
        if (a.kind === 'ellipse' && b.kind === 'ellipse') {
          add(id, {
            type: 'equalEllipseRadii',
            ellipse1: a.entity,
            ellipse2: b.entity
          });
        } else if (a.kind === 'line' && b.kind === 'line') {
          add(id, { type: 'equalLength', l1: a.entity, l2: b.entity });
        } else if (a.kind === 'circle' && b.kind === 'circle') {
          add(id, {
            type: 'equalRadiusCircleCircle',
            circle1: a.entity,
            circle2: b.entity
          });
        } else if (a.kind === 'arc' && b.kind === 'arc') {
          add(id, {
            type: 'equalRadiusArcArc',
            arc1: a.entity,
            arc2: b.entity
          });
        } else {
          const [arc, circle] = a.kind === 'arc' ? [a, b] : [b, a];
          add(id, {
            type: 'equalRadiusArcCircle',
            arc: arc.entity,
            circle: circle.entity
          });
        }
        break;
      }
      case 'tangent': {
        // Document validation guarantees one line and one circle or arc, or
        // two curves, in either order; the kernel constraint names its
        // sides. The arc-end form is stated at a contact point, which the
        // document carries as `at`.
        const a = objectHandles(data.a);
        const b = objectHandles(data.b);
        if (a.kind !== 'line' && b.kind !== 'line') {
          if (!data.at) {
            // S07: anywhere along both curves, on the recorded side.
            if (!data.side) {
              throw new Error(
                'A tangent between curves with no contact point must name its side.'
              );
            }
            addCurveTangent(id, data.a, data.b, data.side);
            break;
          }
          // S05: curve to curve at an arc end — a fillet against an arc or
          // a circle.
          const point = pointHandle(data.at);
          if (data.side) {
            tangentChecks.push({
              constraintId: id,
              a: data.a,
              b: data.b,
              side: data.side
            });
          }
          if (a.kind === 'arc' && b.kind === 'arc') {
            // Joined end to end (validation requires the coincidence), the
            // arcs touch tangentially exactly when the shared point is in
            // line with both centres — inside or outside alike. The kernel's
            // tangentArcArc holds one side only, and stating the point on
            // the other arc again would repeat the coincidence.
            add(id, {
              type: 'pointLineDistance',
              point,
              line: kernel.gcsAddLine(
                sketch,
                pointHandle({ objectId: data.a, point: 'center' }),
                pointHandle({ objectId: data.b, point: 'center' })
              ),
              value: 0
            });
            break;
          }
          // An arc touching a circle: the point is on the circle, and the
          // two centres and the point are in line — two equations, the
          // tangency the point-free line form also states as distances.
          const [circle, arcId] =
            a.kind === 'circle' ? [data.a, data.b] : [data.b, data.a];
          add(id, {
            type: 'pointOnCircle',
            point,
            circle: objectHandles(circle).entity
          });
          add(id, {
            type: 'pointLineDistance',
            point,
            line: kernel.gcsAddLine(
              sketch,
              pointHandle({ objectId: circle, point: 'center' }),
              pointHandle({ objectId: arcId, point: 'center' })
            ),
            value: 0
          });
          break;
        }
        const [line, curve] = a.kind === 'line' ? [a, b] : [b, a];
        if (curve.kind === 'arc') {
          if (!data.at) {
            // S07: point-free, against the arc's whole circle. A helper
            // circle on the arc's centre carries its radius (one parameter,
            // held equal by one equation), and the kernel's line-to-circle
            // tangency holds the line to it.
            const arcId = a.kind === 'line' ? data.b : data.a;
            const carrier = kernel.gcsAddCircle(
              sketch,
              pointHandle({ objectId: arcId, point: 'center' }),
              radiusOf(arcId)
            );
            add(id, {
              type: 'equalRadiusArcCircle',
              arc: curve.entity,
              circle: carrier
            });
            add(id, {
              type: 'tangentLineCircle',
              line: line.entity,
              circle: carrier
            });
            break;
          }
          add(id, {
            type: 'tangentLineArc',
            line: line.entity,
            arc: curve.entity,
            point: pointHandle(data.at)
          });
          break;
        }
        add(id, {
          type: 'tangentLineCircle',
          line: line.entity,
          circle: curve.entity
        });
        break;
      }
      case 'concentric': {
        const a = objectHandles(data.a);
        const b = objectHandles(data.b);
        if (a.kind === 'ellipse' || b.kind === 'ellipse') {
          const [ellipse, other] = a.kind === 'ellipse' ? [a, b] : [b, a];
          add(
            id,
            other.kind === 'ellipse'
              ? {
                  type: 'concentricEllipseEllipse',
                  ellipse1: ellipse.entity,
                  ellipse2: other.entity
                }
              : other.kind === 'circle'
                ? {
                    type: 'concentricEllipseCircle',
                    ellipse: ellipse.entity,
                    circle: other.entity
                  }
                : {
                    type: 'concentricEllipseArc',
                    ellipse: ellipse.entity,
                    arc: other.entity
                  }
          );
        } else if (a.kind === 'arc' && b.kind === 'arc') {
          add(id, {
            type: 'concentricArcArc',
            arc1: a.entity,
            arc2: b.entity
          });
        } else if (a.kind === 'circle' && b.kind === 'circle') {
          // The kernel has no circle-circle concentricity; coincident
          // centers is the same statement.
          add(id, {
            type: 'coincident',
            a: pointHandle({ objectId: data.a, point: 'center' }),
            b: pointHandle({ objectId: data.b, point: 'center' })
          });
        } else {
          const [arc, circle] =
            a.kind === 'arc' ? [data.a, data.b] : [data.b, data.a];
          add(id, {
            type: 'concentricArcCircle',
            arc: objectHandles(arc).entity,
            circle: objectHandles(circle).entity
          });
        }
        break;
      }
      case 'midpoint':
        add(id, {
          type: 'midpoint',
          point: pointHandle(data.point),
          line: objectHandles(data.line).entity
        });
        break;
      case 'distance':
        add(id, {
          type: 'distance',
          a: pointHandle(data.a),
          b: pointHandle(data.b),
          value: resolveValue(data.value, 'distance')
        });
        break;
      case 'radius': {
        const target = objectHandles(data.objectId);
        // S07: a diameter dimension stores the diameter; the solver holds
        // the radius, half of it.
        const value = data.diameter
          ? resolveValue(data.value, 'diameter') / 2
          : resolveValue(data.value, 'radius');
        // An expression can evaluate to zero or less after a parameter
        // edit. The arc form is a distance, which the kernel would meet at
        // the absolute value, so it is refused here for both forms.
        if (!(value > 0)) {
          throw new Error(
            `${data.diameter ? 'A diameter' : 'A radius'} dimension must evaluate to more than zero.`
          );
        }
        if (target.kind === 'circle') {
          add(id, { type: 'circleRadius', circle: target.entity, value });
        } else {
          // An arc's radius is its center-to-start distance; the kernel has
          // no direct arc-radius constraint.
          add(id, {
            type: 'distance',
            a: pointHandle({ objectId: data.objectId, point: 'center' }),
            b: pointHandle({ objectId: data.objectId, point: 'start' }),
            value
          });
        }
        break;
      }
      case 'angle':
        add(id, {
          type: 'angle',
          l1: objectHandles(data.a).entity,
          l2: objectHandles(data.b).entity,
          // The kernel residual is trigonometric in the raw value: radians.
          value: resolveValue(data.valueDeg, 'angle') * RADIANS_PER_DEGREE
        });
        break;
      case 'symmetric':
        add(id, {
          type: 'symmetric',
          a: pointHandle(data.a),
          b: pointHandle(data.b),
          axis: objectHandles(data.axis).entity
        });
        break;
      case 'point-on-object': {
        const target = objectHandles(data.objectId);
        const point = pointHandle(data.point);
        if (target.kind === 'line') {
          add(id, {
            type: 'pointLineDistance',
            point,
            line: target.entity,
            value: 0
          });
        } else if (target.kind === 'circle') {
          add(id, { type: 'pointOnCircle', point, circle: target.entity });
        } else if (target.kind === 'ellipse') {
          // An elliptical arc holds the point on its carrier ellipse.
          add(id, { type: 'pointOnEllipse', point, ellipse: target.entity });
        } else {
          add(id, { type: 'pointOnArc', point, arc: target.entity });
        }
        break;
      }
      case 'lock': {
        // Two kernel equations under one document constraint; the residual
        // read-back reports the worse of the two.
        const point = pointHandle(data.point);
        add(id, { type: 'fixX', point, value: data.x });
        add(id, { type: 'fixY', point, value: data.y });
        break;
      }
      case 'lock-entity': {
        // S07: the whole entity at its recorded geometry, as exactly as many
        // kernel equations as it has freedoms, so a lock is never redundant
        // with itself: a line's two ends (4), a circle's centre and radius
        // (3), an arc's centre and start (4) plus one coordinate of its end
        // (1; the arc's own centre–end tie fixes the other). That end
        // coordinate is the one the tie does not already pin, so the five
        // stay independent wherever the end lies.
        const target = objectHandles(data.objectId);
        const at = data.at;
        const expected =
          target.kind === 'line'
            ? 4
            : target.kind === 'circle'
              ? 3
              : target.kind === 'arc'
                ? 5
                : 0;
        if (
          expected > 0 &&
          (!Array.isArray(at) ||
            at.length !== expected ||
            !at.every(
              (value) => typeof value === 'number' && Number.isFinite(value)
            ))
        ) {
          throw new Error(
            `The lock on ${data.objectId} does not record its ${target.kind}'s ${expected} values. Unlock it and lock it again.`
          );
        }
        const fix = (ref: SketchPointRef, x: number, y: number) => {
          const point = pointHandle(ref);
          add(id, { type: 'fixX', point, value: x });
          add(id, { type: 'fixY', point, value: y });
        };
        const ref = (point: SketchPointRef['point']) => ({
          objectId: data.objectId,
          point
        });
        if (target.kind === 'line') {
          fix(ref('start'), at[0]!, at[1]!);
          fix(ref('end'), at[2]!, at[3]!);
        } else if (target.kind === 'circle') {
          fix(ref('center'), at[0]!, at[1]!);
          add(id, {
            type: 'circleRadius',
            circle: target.entity,
            value: at[2]!
          });
        } else if (target.kind === 'arc') {
          const [cx, cy, r, startDeg, endDeg] = at as [
            number,
            number,
            number,
            number,
            number
          ];
          const start = startDeg * RADIANS_PER_DEGREE;
          const end = endDeg * RADIANS_PER_DEGREE;
          fix(ref('center'), cx, cy);
          fix(ref('start'), cx + r * Math.cos(start), cy + r * Math.sin(start));
          const endPoint = pointHandle(ref('end'));
          // One coordinate and the radius tie leave the end two places on
          // the circle (its mirror across the fixed coordinate's axis, at
          // least r·√2 away); the read-back below refuses the mirror.
          arcEndLocks.push({
            constraintId: id,
            handle: endPoint,
            x: cx + r * Math.cos(end),
            y: cy + r * Math.sin(end),
            radius: r
          });
          if (Math.abs(Math.sin(end)) >= Math.abs(Math.cos(end))) {
            add(id, {
              type: 'fixX',
              point: endPoint,
              value: cx + r * Math.cos(end)
            });
          } else {
            add(id, {
              type: 'fixY',
              point: endPoint,
              value: cy + r * Math.sin(end)
            });
          }
        } else {
          throw new Error(
            `Object ${data.objectId} is not a line, circle or arc to lock.`
          );
        }
        break;
      }
      case 'pattern':
        addPatternRelation(id, data);
        break;
      case 'offset':
        addOffsetRelation(id, data);
        break;
    }
  }

  const diagnostics = parseKernelJson(
    kernel.gcsSolveDetailed(
      sketch,
      options.maxIterations ?? 100,
      options.tolerance ?? 1e-10
    ),
    'sketch solve'
  );
  const dofRecord = parseKernelJson(kernel.gcsDof(sketch), 'sketch DOF');

  const classificationRaw = diagnostics.classification;
  let classification:
    'solved' | 'underConstrained' | 'redundant' | 'unsatisfied' =
    classificationRaw === 'solved' ||
    classificationRaw === 'underConstrained' ||
    classificationRaw === 'redundant' ||
    classificationRaw === 'unsatisfied'
      ? classificationRaw
      : 'unsatisfied';

  const residualByHandle = new Map<number, number>();
  if (Array.isArray(diagnostics.constraintResiduals)) {
    for (const entry of diagnostics.constraintResiduals) {
      if (typeof entry === 'object' && entry !== null) {
        const record = entry as Record<string, unknown>;
        if (
          typeof record.constraint === 'number' &&
          typeof record.maxResidual === 'number'
        ) {
          residualByHandle.set(record.constraint, record.maxResidual);
        }
      }
    }
  }

  const readPoint = (handle: number): { x: number; y: number } => {
    const position = kernel.gcsPointPosition(sketch, handle);
    return { x: position[0] ?? 0, y: position[1] ?? 0 };
  };

  // A locked arc whose end settled on the mirror solution satisfies every
  // equation yet has a different sweep: report the lock as unsatisfied.
  for (const lock of arcEndLocks) {
    const at = readPoint(lock.handle);
    const miss = Math.hypot(at.x - lock.x, at.y - lock.y);
    // The mirror lies at least r·√2 away; the solve's own error is far
    // below a millionth of the radius.
    if (miss > 1e-6 * lock.radius) {
      classification = 'unsatisfied';
      lockMisses.set(
        lock.constraintId,
        Math.max(lockMisses.get(lock.constraintId) ?? 0, miss)
      );
    }
  }

  const solvedObjects: SolvedSketchObject[] = objects.map((object) => {
    const entry = objectHandles(object.objectId);
    if (entry.kind === 'line') {
      const start = readPoint(entry.points.start!);
      const end = readPoint(entry.points.end!);
      return {
        objectId: object.objectId,
        kind: 'line',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y
      };
    }
    if (entry.kind === 'circle') {
      const center = readPoint(entry.points.center!);
      return {
        objectId: object.objectId,
        kind: 'circle',
        centerX: center.x,
        centerY: center.y,
        radius: kernel.gcsCircleRadius(sketch, entry.entity)
      };
    }
    if (entry.kind === 'ellipse') {
      const center = readPoint(entry.points.center!);
      const params = kernel.gcsEllipseParams(sketch, entry.entity);
      return {
        objectId: object.objectId,
        kind: 'ellipse',
        centerX: center.x,
        centerY: center.y,
        radiusX: params[2] ?? 0,
        radiusY: params[3] ?? 0,
        rotationDeg: (params[4] ?? 0) / RADIANS_PER_DEGREE
      };
    }
    if (entry.kind === 'point') {
      const at = readPoint(entry.points.center!);
      return { objectId: object.objectId, kind: 'point', x: at.x, y: at.y };
    }
    if (entry.kind === 'spline') {
      return {
        objectId: object.objectId,
        kind: 'spline',
        points: entry.pointList!.map(readPoint),
        closed: object.kind === 'spline' && object.closed
      };
    }
    const center = readPoint(entry.points.center!);
    const start = readPoint(entry.points.start!);
    const end = readPoint(entry.points.end!);
    const startAngleDeg =
      Math.atan2(start.y - center.y, start.x - center.x) / RADIANS_PER_DEGREE;
    let endAngleDeg =
      Math.atan2(end.y - center.y, end.x - center.x) / RADIANS_PER_DEGREE;
    // Document arcs sweep counter-clockwise from start to end.
    while (endAngleDeg <= startAngleDeg) {
      endAngleDeg += 360;
    }
    return {
      objectId: object.objectId,
      kind: 'arc',
      centerX: center.x,
      centerY: center.y,
      radius: Math.hypot(start.x - center.x, start.y - center.y),
      startAngleDeg,
      endAngleDeg
    };
  });

  // GCS can report convergence after satisfying a direction relation with a
  // zero vector. Never publish that degeneration as solved document geometry.
  for (const [index, solved] of solvedObjects.entries()) {
    const original = objects[index]!;
    const numbers = Object.values(solved).filter(
      (value): value is number => typeof value === 'number'
    );
    const originalSize = solvedEntitySize(original);
    const solvedSize = solvedEntitySize(solved);
    if (solved.kind === 'spline') {
      numbers.push(...solved.points.flatMap((point) => [point.x, point.y]));
    }
    // Relative to the input entity and read-back precision, not project units.
    const floor = Math.max(
      originalSize * 1e-10,
      Number.EPSILON * Math.max(...numbers.map(Math.abs), originalSize) * 16
    );
    if (!numbers.every(Number.isFinite) || solvedSize <= floor) {
      throw new Error(
        'Sketch solve would collapse or invalidate an entity. No change was applied. Move the geometry or edit/remove a conflicting constraint, then try again.'
      );
    }
  }

  // S05: the pattern equations admit mirror branches; an instance that
  // settled anywhere but the source carried to its step fails its relation.
  const patternMisses = new Map<string, number>();
  for (const { constraintId, data } of constraints) {
    if (data.constraintKind !== 'pattern') continue;
    for (const { objectId, step } of data.instances) {
      const actual = solvedObjects.find((entry) => entry.objectId === objectId);
      const expected = patternInstanceAt(
        solvedObjects,
        data,
        step,
        resolveValue,
        objectId
      );
      const source = solvedObjects.find(
        (entry) => entry.objectId === data.source
      );
      if (!actual || !expected || !source) continue;
      const miss = placementMiss(expected, actual);
      if (miss > placementTolerance(expected, source)) {
        patternMisses.set(
          constraintId,
          Math.max(patternMisses.get(constraintId) ?? 0, miss)
        );
      }
    }
  }
  if (patternMisses.size > 0) classification = 'unsatisfied';

  // S05 offsets: the equations leave each copy's side free; a copy on the
  // wrong side, or at the wrong reach, fails its relation.
  let skippedCornerMissed = false;
  for (const check of offsetChecks) {
    const actual = check.read();
    if (actual === null) continue;
    const miss = Number.isNaN(actual)
      ? Infinity
      : Math.abs(actual - check.expected);
    // Never as loose as half the offset, so a wrong side always misses.
    const tolerance = Math.min(
      1e-7 * Math.max(1, Math.abs(check.expected)),
      Math.abs(check.expected) / 2
    );
    if (miss > tolerance) {
      if (check.skipped) skippedCornerMissed = true;
      patternMisses.set(
        check.constraintId,
        Math.max(
          patternMisses.get(check.constraintId) ?? 0,
          Number.isFinite(miss) ? miss : Math.abs(check.expected) * 2
        )
      );
    }
  }
  // S07: tangent curves on their recorded side. The other side's centre
  // distance differs by twice the smaller radius; the solve's own error is
  // far below the tolerance.
  for (const check of tangentChecks) {
    const a = solvedObjects.find((entry) => entry.objectId === check.a);
    const b = solvedObjects.find((entry) => entry.objectId === check.b);
    if (!a || !b || !('radius' in a) || !('radius' in b)) continue;
    const d = Math.hypot(b.centerX - a.centerX, b.centerY - a.centerY);
    const expected =
      check.side === 'external'
        ? a.radius + b.radius
        : Math.abs(a.radius - b.radius);
    const miss = Math.abs(d - expected);
    if (miss > 1e-7 * Math.max(1, a.radius + b.radius)) {
      patternMisses.set(
        check.constraintId,
        Math.max(patternMisses.get(check.constraintId) ?? 0, miss)
      );
    }
  }
  // Sources that started collinear moved apart during the solve, so the
  // corner left out is no longer a repeat: solve again stating it.
  if (skippedCornerMissed && !options.stateEveryCorner) {
    return solveSketchWithGcs(kernel, inputObjects, constraints, resolveValue, {
      ...options,
      stateEveryCorner: true
    });
  }
  if (patternMisses.size > 0) classification = 'unsatisfied';

  return {
    classification,
    converged:
      diagnostics.converged === true &&
      lockMisses.size === 0 &&
      patternMisses.size === 0,
    iterations: requireNumber(diagnostics, 'iterations'),
    maxResidual: Math.max(
      requireNumber(diagnostics, 'maxResidual'),
      ...lockMisses.values(),
      ...patternMisses.values()
    ),
    rolledBack: diagnostics.rolledBack === true,
    dof: {
      dof: requireNumber(dofRecord, 'dof'),
      rank: requireNumber(dofRecord, 'rank'),
      numParams: requireNumber(dofRecord, 'numParams'),
      numEquations: requireNumber(dofRecord, 'numEquations')
    },
    constraintResiduals: [
      ...kernelHandles
        .reduce((byConstraint, { constraintId, handle }) => {
          const residual = Math.max(
            residualByHandle.get(handle) ?? 0,
            lockMisses.get(constraintId) ?? 0,
            patternMisses.get(constraintId) ?? 0
          );
          byConstraint.set(
            constraintId,
            Math.max(byConstraint.get(constraintId) ?? 0, residual)
          );
          return byConstraint;
        }, new Map<string, number>())
        .entries()
    ].map(([constraintId, maxResidual]) => ({ constraintId, maxResidual })),
    objects: solvedObjects
  };
}
