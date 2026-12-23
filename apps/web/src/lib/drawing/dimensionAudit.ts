import {
  analysedTopology,
  drawingViewFrame,
  isDrawingDimension,
  type BodyId,
  type BoundingBox,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingView,
  type DrawingViewId,
  type EdgeTopology,
  type FaceTopology,
  type UnitSystem,
  type Vector3,
  drawingViewHasOwnFrame
} from '@openzcad/shared';
import {
  annotationBody,
  annotationModelReading,
  rowViewBodyKey,
  sectionBodyKey,
  sheetMarkLookup,
  readCounterbore,
  readCountersink,
  resolveDrawingAnnotation,
  defaultDimensionDecimals,
  formatDrawingNumber,
  type AnnotationBodies,
  type AnnotationModelReading,
  type HoleCalloutLookup
} from './annotations';
import { edgeRefFor } from './annotationPicking';
import {
  chamferCorner,
  chamferEnds,
  coneAngleToAxis,
  readChamfer,
  type ChamferReading
} from './surfaceSharps';

/**
 * D06 slice A: does a sheet's dimension set state every size and location
 * of the part once, and no more?
 *
 * The part is read as requirements. Along each model axis, the positions a
 * machinist must be told are the planar faces square to that axis and the
 * axes of holes, bosses and other turned surfaces; one is the datum, and
 * every other must be linked to it by dimensions. A linear dimension links
 * two positions, so the positions are a graph: a dimension between two
 * already-linked positions closes a chain (50 = 41 + 9) and is redundant,
 * and positions still apart are missing a dimension. Sizes are grouped by
 * radius — one dimension states a whole group, "4× Ø6" — so a second one
 * on the same group repeats it.
 *
 * A blend's position is fixed by its radius and the faces it is tangent to,
 * so a dimension to where it meets a face states a value the part already
 * derives. Geometry no dimension can state yet (a revolved fillet's
 * radius, a taper, a sloped face) is reported as such, never counted as
 * satisfied.
 *
 * Slice B (schema v48) makes more of a turned part satisfiable: a rim's
 * silhouette marks a position along its axis, a linear Ø span across a
 * turned surface or a bolt circle states its diameter, and a chamfer
 * dimension states a chamfer — grouped by size and angle, so "2× 4 × 45°"
 * is one requirement.
 *
 * Slice D (schema v49) reads a history-less import the way its designer
 * drew it. A chamfer is located at its virtual sharp, never where a blend
 * meets it; a step chamfer running from one diameter into another, with an
 * end chamfer of equal angle on the same diameter, is that same chamfer
 * ("2× 4 × 45°"), located at the corner it cut (the foot's 29), and its
 * length to the smaller diameter is derived. Revolved blends are stated by
 * radius, grouped by count ("3× R4"), and a circle where a chamfer or blend
 * meets the next face is derived (the foot's Ø32). On an import, a planar
 * face no feature explains — not the part's envelope, not a recognized
 * feature's face, not the floor or shoulder of a turned surface — is raw
 * geometry, and its position is marked so (decision 2).
 *
 * A section view (D03) measures its cut body's edges, so a position inside
 * the part — a bore's floor, an internal step — that no outside view shows
 * visible is stated there, not on hidden lines (slice F).
 *
 * Everything is read from the current model, as dimensions are; nothing is
 * stored. See docs/plans/drawing-auto-dimensioning-plan.md.
 */

export type AuditAxis = 'x' | 'y' | 'z';

export interface AuditRequirement {
  bodyId: string;
  message: string;
}

export type AuditRedundancyReason =
  'duplicate-size' | 'closed-chain' | 'derived';

export interface AuditRedundancy {
  annotationId: DrawingAnnotationId;
  reason: AuditRedundancyReason;
  message: string;
  /** The dimensions that already state this value. */
  statedBy: DrawingAnnotationId[];
}

export interface DrawingAudit {
  /** Requirements a dimension on this sheet could state but none does. */
  missing: AuditRequirement[];
  redundant: AuditRedundancy[];
  /** Requirements no dimension on this sheet can state yet. */
  unmeasurable: AuditRequirement[];
  /** Dimensions this check cannot relate to a requirement. */
  unchecked: { annotationId: DrawingAnnotationId; message: string }[];
  /** How many requirements the sheet's dimensions state. */
  stated: number;
  /** How many requirements the part has that this check reads. */
  required: number;
  /**
   * F06: views the check has not read, each with why: one that draws a
   * configuration row whose geometry is not in (still building, or it could
   * not be built). Nothing such a view draws is in `required`, so the sheet
   * is not complete while any is listed. Absent when every view was read.
   */
  uncheckedViews?: { viewId: DrawingViewId; message: string }[];
}

/**
 * F06: the views of a sheet whose configuration row's geometry is not in,
 * each with why, which the check reports instead of reading.
 */
export type UncheckedViews = ReadonlyMap<DrawingViewId, string>;

const AXES: readonly AuditAxis[] = ['x', 'y', 'z'];
const UNIT: Readonly<Record<AuditAxis, Vector3>> = {
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 }
};

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: Vector3, b: Vector3): Vector3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const length = (a: Vector3) => Math.hypot(a.x, a.y, a.z);
const scaleVector = (a: Vector3, k: number): Vector3 => ({
  x: a.x * k,
  y: a.y * k,
  z: a.z * k
});

/** Same length within the kernel's relative tolerance. */
export function same(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
}

/** The model axis `direction` runs along, if it runs along one. */
export function axisOf(direction: Vector3): AuditAxis | null {
  const n = length(direction);
  if (n < 1e-12) return null;
  for (const axis of AXES) {
    if (Math.abs(Math.abs(direction[axis]) / n - 1) <= 1e-9) return axis;
  }
  return null;
}

/**
 * A point no edge marks, where a dimension ends on a v48/v49 virtual point:
 * a step chamfer's corner sized like its sibling, or its virtual sharp with
 * the larger diameter when it has no sibling.
 */
export type VirtualMark =
  | { kind: 'corner'; face: FaceTopology; like: FaceTopology }
  | { kind: 'sharp'; faces: [FaceTopology, FaceTopology] };

/** A position on one model axis that a dimension may have to state. */
export interface Position {
  value: number;
  label: string;
  /** Where a dimension can end on it when no edge does. */
  mark?: VirtualMark;
  /** On an import: a face no recognized feature explains (decision 2). */
  basis?: 'geometry';
}

/** One body's requirements, as positions per axis and size groups. */
export interface BodyRequirements {
  positions: Record<AuditAxis, Position[]>;
  /** Positions a blend's radius already fixes, per axis. */
  derived: Record<AuditAxis, Position[]>;
  sizes: SizeGroup[];
  chamfers: ChamferGroup[];
  /** Revolved blends (tori) of one radius, stated once with a count. */
  blends: BlendGroup[];
  boltCircles: BoltCircle[];
  /** Sloped planes square to one axis, each stated by an angle. */
  slopes: SlopeGroup[];
  /** Holes whose every copy is counterbored alike: one callout states them. */
  counterbores: CounterboreGroup[];
  /** Holes whose every copy is countersunk alike: one callout states them. */
  countersinks: CountersinkGroup[];
  /**
   * Circles where a chamfer or blend meets the next face, bounding no hole
   * or boss: the feature's own size fixes them.
   */
  derivedCircles: { center: Vector3; axis: Vector3; radius: number }[];
  /** Requirements no dimension can state yet, already worded. */
  unmeasurable: string[];
}

/**
 * Faces in one sloped plane square to a model axis (mirrored copies of a
 * slope share it): one angle states them all.
 */
export interface SlopeGroup {
  /** Unit normal, signed so its first non-zero component is positive. */
  normal: Vector3;
  /** normal · x = offset on the plane. */
  offset: number;
  /** The axis the plane runs along: the view along it sees its angle. */
  along: AuditAxis;
  /** The axis its angle is read from in labels. */
  from: AuditAxis;
  /** The acute angle between the plane's line and `from`, in degrees. */
  angleDeg: number;
  faces: FaceTopology[];
}

/**
 * A hole size group whose every axis carries a bore of one larger size
 * opening onto it: a counterbore. Per copy, along its axis: where the bore
 * opens, its floor, and the hole's far end.
 */
export interface CounterboreGroup {
  hole: SizeGroup;
  bore: SizeGroup;
  instances: {
    along: AuditAxis;
    opening: number;
    floor: number;
    end: number;
    through: boolean;
  }[];
}

/**
 * A hole size group whose every axis carries a cone of one chamfer group
 * opening onto it: a countersink. Per copy, along its axis: where it opens
 * and the hole's far end.
 */
export interface CountersinkGroup {
  hole: SizeGroup;
  chamfer: ChamferGroup;
  instances: {
    along: AuditAxis;
    opening: number;
    end: number;
    through: boolean;
  }[];
}

/** Like revolved blends: one radius, stated once with a count. */
export interface BlendGroup {
  radius: number;
  faces: FaceTopology[];
  axes: Vector3[];
}

/** What a body's reading needs beyond its faces and edges. */
interface BodyContext {
  /** A history-less import, whose raw geometry is marked (decision 2). */
  imported: boolean;
  /** Faces of the import's recognized features. */
  recognized: ReadonlySet<number>;
  bbox?: BoundingBox;
  /**
   * The body's mesh, where it has one: a countersink is read from it as
   * its callout reads it, so a hole ends where material first crosses its
   * bore (#3049).
   */
  mesh?: { vertices: Float32Array; indices: Uint32Array };
}

/** Like chamfers: one size and angle, stated once with a count. */
export interface ChamferGroup {
  size: number;
  angleDeg: number;
  faces: FaceTopology[];
  /** The cones' axes, to tell whether a view sees them side-on. */
  axes: Vector3[];
  /**
   * Where countersinks took cones of this size and angle apart (#3165):
   * how many there were together, which a counted dimension saved before
   * then states.
   */
  together?: number;
}

/** Holes of one size spaced equally round a turned axis. */
export interface BoltCircle {
  pitchRadius: number;
  holeRadius: number;
  count: number;
  center: Vector3;
  direction: Vector3;
}

export interface SizeGroup {
  radius: number;
  /** A blend is dimensioned by radius, a hole or boss by diameter. */
  blend: boolean;
  /** Distinct axes, so a split cylinder counts once. */
  axes: { point: Vector3; direction: Vector3 }[];
}

function format(value: number, units: UnitSystem): string {
  return formatDrawingNumber(value, defaultDimensionDecimals('linear', units));
}

/**
 * A taper on a stated basis: its half-angle to the axis, and its change in
 * diameter against length: "1.79° taper to the axis (1:16 on diameter)" for
 * BSPT. A taper whose diameter changes faster than its length reads the
 * other way round ("480:1"), so rounding never states a ratio of 0.
 */
function taperLabel(halfAngle: number | undefined, units: UnitSystem): string {
  if (halfAngle === undefined) return 'a taper';
  const toAxis = coneAngleToAxis(halfAngle);
  const angle = `${format((toAxis * 180) / Math.PI, units)}° taper to the axis`;
  // Diameter gained per unit of length.
  const diametral = 2 * Math.tan(toAxis);
  if (!(diametral > 0) || !Number.isFinite(diametral)) return angle;
  const ratio =
    diametral <= 1
      ? `1:${format(1 / diametral, units)}`
      : `${format(diametral, units)}:1`;
  return `${angle} (${ratio} on diameter)`;
}

/** Whether a circle is one of `group`'s: its radius, about one of its axes. */
export function circleInGroup(
  group: SizeGroup,
  circle: { center: Vector3; axis: Vector3; radius: number }
): boolean {
  return (
    same(group.radius, circle.radius) &&
    group.axes.some((axis) => {
      if (Math.abs(Math.abs(dot(axis.direction, circle.axis)) - 1) > 1e-6)
        return false;
      const between = sub(circle.center, axis.point);
      const along = dot(between, axis.direction);
      return (
        Math.sqrt(Math.max(0, dot(between, between) - along * along)) <=
        1e-6 * Math.max(1, group.radius)
      );
    })
  );
}

function addPosition(list: Position[], position: Position): void {
  if (!list.some((known) => same(known.value, position.value)))
    list.push(position);
}

/** Whether a cylinder of `radius` about `point`→`direction` is tangent to `plane`. */
function tangentTo(
  plane: FaceTopology,
  point: Vector3,
  direction: Vector3,
  radius: number
): boolean {
  const normal = plane.geometry?.normal;
  const offset = plane.geometry?.planeOffset;
  if (!normal || offset === undefined) return false;
  if (Math.abs(dot(normal, direction)) > 1e-6) return false;
  return same(Math.abs(dot(normal, point) - offset), radius);
}

function bodyRequirements(
  faces: readonly FaceTopology[],
  edges: readonly EdgeTopology[],
  units: UnitSystem,
  context: BodyContext = { imported: false, recognized: new Set() }
): BodyRequirements {
  const positions: BodyRequirements['positions'] = { x: [], y: [], z: [] };
  const derived: BodyRequirements['derived'] = { x: [], y: [], z: [] };
  const sizes: SizeGroup[] = [];
  const chamfers: ChamferGroup[] = [];
  const blends: BlendGroup[] = [];
  const cones: {
    face: FaceTopology;
    reading: Extract<ChamferReading, { ok: true; kind: 'cone' }>;
  }[] = [];
  const boltCircles: BoltCircle[] = [];
  const unmeasurable = new Map<string, number>();
  const note = (message: string) =>
    unmeasurable.set(message, (unmeasurable.get(message) ?? 0) + 1);

  // Faces by hash and their neighbours, from the kernel's edge-to-face map.
  const neighbours = new Map<number, Set<number>>();
  for (const edge of edges) {
    const hashes = edge.adjacentFaceHashes ?? [];
    for (const a of hashes)
      for (const b of hashes)
        if (a !== b) {
          if (!neighbours.has(a)) neighbours.set(a, new Set());
          neighbours.get(a)!.add(b);
        }
  }
  const byHash = new Map(faces.map((face) => [face.hash, face]));

  /**
   * Whether a feature explains a planar face square to `along` at `value`:
   * the part's envelope there, a recognized feature's face, or the floor,
   * end or shoulder of a turned surface about that axis.
   */
  const explainedPlane = (
    face: FaceTopology,
    along: AuditAxis,
    value: number
  ): boolean => {
    const bbox = context.bbox;
    if (bbox && (same(bbox.min[along], value) || same(bbox.max[along], value)))
      return true;
    if (context.recognized.has(face.hash)) return true;
    return [...(neighbours.get(face.hash) ?? [])].some((hash) => {
      const g = byHash.get(hash)?.geometry;
      if (!g || g.featureType === 'blend') return false;
      const type = g.surfaceType.toLowerCase();
      const direction = type.includes('cylind')
        ? g.axisStart && g.axisEnd
          ? sub(g.axisEnd, g.axisStart)
          : null
        : type.includes('cone')
          ? (g.axis ?? null)
          : null;
      return direction !== null && axisOf(direction) === along;
    });
  };

  const addSize = (
    radius: number,
    blend: boolean,
    point: Vector3,
    direction: Vector3
  ) => {
    let group = sizes.find(
      (known) => known.blend === blend && same(known.radius, radius)
    );
    if (!group) {
      group = { radius, blend, axes: [] };
      sizes.push(group);
    }
    const coaxial = group.axes.some((axis) => {
      if (Math.abs(Math.abs(dot(axis.direction, direction)) - 1) > 1e-9)
        return false;
      const between = sub(point, axis.point);
      const along = dot(between, axis.direction);
      return (
        Math.sqrt(Math.max(0, dot(between, between) - along * along)) <=
        1e-6 * Math.max(1, radius)
      );
    });
    if (!coaxial) group.axes.push({ point, direction });
  };

  /**
   * Axes of holes and bosses, placed once the bolt circles among them are
   * known, and every turned axis a bolt circle could be centred on.
   */
  const holeAxes: { point: Vector3; along: AuditAxis; radius: number }[] = [];
  const turnedAxes: { point: Vector3; direction: Vector3 }[] = [];

  /** The positions a turned surface's axis fixes across it. */
  const addAxisPositions = (
    point: Vector3,
    direction: Vector3,
    what: string,
    into: BodyRequirements['positions']
  ) => {
    const along = axisOf(direction);
    turnedAxes.push({ point, direction });
    for (const axis of AXES) {
      if (axis === along) continue;
      addPosition(into[axis], {
        value: point[axis],
        label: `the ${what} axis at ${axis} = ${format(point[axis], units)}`
      });
    }
  };

  const slopeFaces: { face: FaceTopology; along: AuditAxis }[] = [];
  for (const face of faces) {
    const geometry = face.geometry;
    if (!geometry) {
      note('a face the kernel published no exact surface for');
      continue;
    }
    const type = geometry.surfaceType.toLowerCase();
    if (type.includes('plane')) {
      const normal = geometry.normal;
      const along = normal ? axisOf(normal) : null;
      if (!normal || geometry.planeOffset === undefined) {
        note('a face the kernel published no exact surface for');
      } else if (!along) {
        // A slope square to one model axis draws as a line, true to its
        // angle, in the view along that axis; any other is compound.
        const parallel = AXES.filter((axis) => Math.abs(normal[axis]) <= 1e-9);
        if (parallel.length === 1)
          slopeFaces.push({ face, along: parallel[0]! });
        else
          note(
            'a compound sloped face, which needs angles this check does not read yet'
          );
      } else {
        const value = geometry.planeOffset * normal[along];
        addPosition(positions[along], {
          value,
          label: `the face at ${along} = ${format(value, units)}`,
          ...(context.imported && !explainedPlane(face, along, value)
            ? { basis: 'geometry' as const }
            : {})
        });
      }
    } else if (
      type.includes('cylind') &&
      geometry.radius !== undefined &&
      geometry.axisStart &&
      geometry.axisEnd
    ) {
      const direction = sub(geometry.axisEnd, geometry.axisStart);
      const along = axisOf(direction);
      if (!along) {
        note(
          'a cylinder off the model axes, which this check does not read yet'
        );
        continue;
      }
      const unit = UNIT[along];
      // A blend is tangent to the faces it rounds: its axis follows from
      // them and its radius, so it is positioned by nothing but that radius.
      const tangentPlanes = [...(neighbours.get(face.hash) ?? [])]
        .map((hash) => byHash.get(hash))
        .filter(
          (other): other is FaceTopology =>
            other !== undefined &&
            tangentTo(other, geometry.axisStart!, unit, geometry.radius!)
        );
      const blend =
        geometry.featureType === 'blend' || tangentPlanes.length > 0;
      addSize(geometry.radius, blend, geometry.axisStart, unit);
      if (!blend) {
        holeAxes.push({
          point: geometry.axisStart,
          along,
          radius: geometry.radius
        });
        turnedAxes.push({ point: geometry.axisStart, direction: unit });
        continue;
      }
      const fixedBy = new Set(
        tangentPlanes.map((plane) => axisOf(plane.geometry!.normal!))
      );
      // Tangent to two planes that are not parallel (a sloped one counts),
      // the axis is fixed across the section: none of its positions, nor
      // where it meets those planes, needs a dimension of its own.
      const pinned = tangentPlanes.some((p, i) =>
        tangentPlanes
          .slice(i + 1)
          .some(
            (q) =>
              Math.abs(dot(p.geometry!.normal!, q.geometry!.normal!)) < 1 - 1e-6
          )
      );
      const label = `the R${format(geometry.radius, units)} blend`;
      if (pinned)
        for (const plane of tangentPlanes) {
          const normal = plane.geometry!.normal!;
          const side = Math.sign(
            dot(normal, geometry.axisStart) - plane.geometry!.planeOffset!
          );
          for (const axis of AXES)
            if (axis !== along)
              addPosition(derived[axis], {
                value:
                  geometry.axisStart[axis] -
                  side * geometry.radius * normal[axis],
                label
              });
        }
      for (const axis of AXES) {
        if (axis === along) continue;
        const value = geometry.axisStart[axis];
        if (pinned && !fixedBy.has(axis)) {
          addPosition(derived[axis], { value, label });
        } else if (fixedBy.has(axis)) {
          // Where the blend meets the face it rounds, and its axis: both
          // follow from the face and the radius.
          for (const side of [-1, 1])
            addPosition(derived[axis], {
              value: value + side * geometry.radius,
              label
            });
          addPosition(derived[axis], { value, label });
        } else {
          addPosition(positions[axis], {
            value,
            label: `the R${format(geometry.radius, units)} blend axis at ${axis} = ${format(value, units)}`
          });
        }
      }
    } else if (
      type.includes('tor') &&
      geometry.torusCenter &&
      geometry.axis &&
      geometry.minorRadius !== undefined
    ) {
      addAxisPositions(
        geometry.torusCenter,
        geometry.axis,
        'turned',
        positions
      );
      // v49 states its radius off its tube, side-on.
      let group = blends.find((known) =>
        same(known.radius, geometry.minorRadius!)
      );
      if (!group) {
        group = { radius: geometry.minorRadius, faces: [], axes: [] };
        blends.push(group);
      }
      group.faces.push(face);
      group.axes.push(geometry.axis);
    } else if (type.includes('cone') && geometry.apex && geometry.axis) {
      addAxisPositions(geometry.apex, geometry.axis, 'turned', positions);
      // A chamfer runs between virtual sharps with the faces either side;
      // a cone that does not, a frustum's wall from one end face to the
      // other among them, is a taper, which nothing states yet.
      const chamfer = readChamfer(face, faces, edges);
      if (chamfer.ok && chamfer.kind === 'cone') {
        // Grouped once every cone is read: a step chamfer takes its size
        // from a sibling end chamfer.
        cones.push({ face, reading: chamfer });
      } else {
        note(
          `${taperLabel(geometry.halfAngle, units)}: its size and position need a dimension this check does not read yet`
        );
      }
    } else {
      note(
        `a ${geometry.surfaceType} face, which this check does not read yet`
      );
    }
  }

  // Slopes: one angle per plane (mirrored copies share it), and one corner
  // to locate it from. A slope's line needs two numbers; its angle is one,
  // so where it meets one face square to an axis is the other, and where it
  // meets any other follows. A real corner (an edge) is preferred to a
  // virtual sharp through a blend, then x before y before z.
  const slopes: SlopeGroup[] = [];
  for (const { face, along } of slopeFaces) {
    const g = face.geometry!;
    const unit = scaleVector(g.normal!, 1 / length(g.normal!));
    let offset = g.planeOffset! / length(g.normal!);
    // One sign per plane, so a face and its mirror image group.
    const lead = AXES.find((axis) => Math.abs(unit[axis]) > 1e-9)!;
    const sign = unit[lead] < 0 ? -1 : 1;
    const normal = scaleVector(unit, sign);
    offset *= sign;
    let group = slopes.find(
      (known) =>
        known.along === along &&
        length(sub(known.normal, normal)) <= 1e-9 &&
        same(known.offset, offset)
    );
    if (!group) {
      const [p, q] = AXES.filter((axis) => axis !== along) as [
        AuditAxis,
        AuditAxis
      ];
      group = {
        normal,
        offset,
        along,
        from: p,
        // The line runs along (−n_q, n_p) in (p, q): its angle from p.
        angleDeg:
          (Math.atan2(Math.abs(normal[p]), Math.abs(normal[q])) * 180) /
          Math.PI,
        faces: []
      };
      slopes.push(group);
    }
    group.faces.push(face);
  }
  for (const group of slopes) {
    const label = slopeLabel(group, units);
    const corners: {
      axis: AuditAxis;
      value: number;
      mark?: VirtualMark;
    }[] = [];
    const corner = (
      slope: FaceTopology,
      plane: FaceTopology,
      virtual: boolean
    ) => {
      const n = plane.geometry?.normal;
      const a = n ? axisOf(n) : null;
      if (
        !n ||
        !a ||
        a === group.along ||
        plane.geometry!.planeOffset === undefined
      )
        return;
      const at = plane.geometry!.planeOffset * n[a];
      const b = AXES.find((axis) => axis !== a && axis !== group.along)!;
      if (Math.abs(group.normal[b]) <= 1e-9) return;
      const value = (group.offset - group.normal[a] * at) / group.normal[b];
      if (corners.some((known) => known.axis === b && same(known.value, value)))
        return;
      corners.push({
        axis: b,
        value,
        ...(virtual
          ? {
              mark: {
                kind: 'sharp' as const,
                faces: [slope, plane] as [FaceTopology, FaceTopology]
              }
            }
          : {})
      });
    };
    for (const face of group.faces)
      for (const hash of neighbours.get(face.hash) ?? []) {
        const other = byHash.get(hash);
        const og = other?.geometry;
        if (!other || !og) continue;
        const type = og.surfaceType.toLowerCase();
        if (type.includes('plane')) corner(face, other, false);
        else if (
          type.includes('cylind') &&
          og.radius !== undefined &&
          og.axisStart &&
          og.axisEnd &&
          axisOf(sub(og.axisEnd, og.axisStart)) === group.along &&
          tangentTo(face, og.axisStart, UNIT[group.along], og.radius)
        )
          // Rounded into its neighbour: the virtual sharp with the plane
          // the blend also touches.
          for (const next of neighbours.get(other.hash) ?? []) {
            const plane = byHash.get(next);
            if (
              plane &&
              plane !== face &&
              tangentTo(plane, og.axisStart, UNIT[group.along], og.radius)
            )
              corner(face, plane, true);
          }
      }
    corners.sort(
      (p, q) =>
        Number(p.mark !== undefined) - Number(q.mark !== undefined) ||
        AXES.indexOf(p.axis) - AXES.indexOf(q.axis) ||
        p.value - q.value
    );
    const [first, ...rest] = corners;
    if (!first) {
      note(`${label}: it meets no face square to an axis to locate it from`);
      continue;
    }
    addPosition(positions[first.axis], {
      value: first.value,
      label: `the corner of the ${label} at ${first.axis} = ${format(first.value, units)}`,
      ...(first.mark ? { mark: first.mark } : {})
    });
    for (const other of rest)
      addPosition(derived[other.axis], {
        value: other.value,
        label: `where the ${label} meets the next face`
      });
  }

  // Chamfers by size and angle. An end chamfer's size is its own; a step
  // chamfer between two diameters is sized like an end chamfer of equal
  // angle on its larger diameter when there is one, and located at the
  // corner that chamfer would cut, so "2× 4 × 45°" and the 29 state it.
  // Without one it is located at its virtual sharp with the larger
  // diameter. Either way its own ends are derived.
  const ends = cones.map(({ reading }) => chamferEnds(reading));
  cones.forEach(({ face, reading }, index) => {
    const shape = ends[index];
    let size = reading.size;
    let corner: { like: FaceTopology; at: Vector3 } | null = null;
    if (shape?.kind === 'step')
      for (const [other, otherShape] of cones.map(
        (cone, j) => [cone, ends[j]] as const
      )) {
        if (otherShape?.kind !== 'end') continue;
        const found = chamferCorner(face, other.face, faces, edges);
        if (!found.ok) continue;
        size = found.size;
        corner = { like: other.face, at: found.circle.center };
        break;
      }
    let group = chamfers.find(
      (known) =>
        same(known.size, size) && same(known.angleDeg, reading.angleDeg)
    );
    if (!group) {
      group = { size, angleDeg: reading.angleDeg, faces: [], axes: [] };
      chamfers.push(group);
    }
    group.faces.push(face);
    group.axes.push(reading.axis);
    const along = axisOf(reading.axis);
    if (!along || !shape) return;
    const named = `the ${format(size, units)} × ${formatDrawingNumber(reading.angleDeg, defaultDimensionDecimals('angle', units))}° chamfer`;
    const end = { label: `the end of ${named}` };
    if (shape.kind === 'end') {
      // Its end face is a position already; its end on the diameter follows.
      addPosition(derived[along], {
        value: reading.ends[shape.diameter].center[along],
        ...end
      });
      return;
    }
    if (corner) {
      const value = corner.at[along];
      addPosition(positions[along], {
        value,
        label: `${named}'s corner at ${along} = ${format(value, units)}`,
        mark: { kind: 'corner', face, like: corner.like }
      });
      for (const circle of reading.ends)
        addPosition(derived[along], { value: circle.center[along], ...end });
      return;
    }
    const sharp = reading.ends[shape.larger];
    const value = sharp.center[along];
    addPosition(positions[along], {
      value,
      label: `${named}'s virtual sharp at ${along} = ${format(value, units)}`,
      mark: { kind: 'sharp', faces: [face, reading.endFaces[shape.larger]] }
    });
    addPosition(derived[along], {
      value: reading.ends[shape.larger === 0 ? 1 : 0].center[along],
      ...end
    });
  });

  // Three or more holes of one size at one distance from another turned
  // axis are a bolt circle: its pitch diameter and the count state them,
  // not each hole's position.
  const onBoltCircle = new Set<SizeGroup['axes'][number]>();
  for (const group of sizes) {
    if (group.blend || group.axes.length < 3) continue;
    const direction = group.axes[0]!.direction;
    for (const parent of turnedAxes) {
      if (Math.abs(Math.abs(dot(parent.direction, direction)) - 1) > 1e-9)
        continue;
      const pitch = group.axes.map((axis) => {
        const between = sub(axis.point, parent.point);
        const along = dot(between, direction);
        return Math.sqrt(Math.max(0, dot(between, between) - along * along));
      });
      if (pitch[0]! <= 1e-6 || !pitch.every((r) => same(r, pitch[0]!)))
        continue;
      for (const axis of group.axes) onBoltCircle.add(axis);
      boltCircles.push({
        pitchRadius: pitch[0]!,
        holeRadius: group.radius,
        count: group.axes.length,
        center: parent.point,
        direction
      });
      break;
    }
  }
  for (const hole of holeAxes) {
    const group = sizes.find(
      (known) => !known.blend && same(known.radius, hole.radius)
    )!;
    const member = group.axes.find((axis) => {
      const between = sub(hole.point, axis.point);
      const along = dot(between, axis.direction);
      return (
        Math.sqrt(Math.max(0, dot(between, between) - along * along)) <=
        1e-6 * Math.max(1, hole.radius)
      );
    });
    if (member && onBoltCircle.has(member)) continue;
    for (const axis of AXES) {
      if (axis === hole.along) continue;
      addPosition(positions[axis], {
        value: hole.point[axis],
        label: `the Ø${format(2 * hole.radius, units)} axis at ${axis} = ${format(hole.point[axis], units)}`
      });
    }
  }

  // Counterbored holes: a hole size whose every axis carries a larger bore
  // opening onto it is one callout's, "2× Ø5 THRU, CBORE Ø8 × 1.5 DEEP".
  const counterbores: CounterboreGroup[] = [];
  for (const hole of sizes) {
    if (hole.blend) continue;
    for (const bore of sizes) {
      if (bore.blend || bore === hole || bore.radius <= hole.radius) continue;
      if (bore.axes.length !== hole.axes.length) continue;
      const instances: CounterboreGroup['instances'] = [];
      for (const axis of hole.axes) {
        const along = axisOf(axis.direction);
        const holeEdge = edges.find(
          (edge) =>
            edge.curve?.circle &&
            circleInGroup({ ...hole, axes: [axis] }, edge.curve.circle)
        );
        const boreEdge = edges.find(
          (edge) =>
            edge.curve?.circle &&
            circleInGroup({ ...bore, axes: [axis] }, edge.curve.circle)
        );
        if (!along || !holeEdge || !boreEdge) break;
        const reading = readCounterbore(holeEdge, boreEdge, edges, faces);
        if (!reading.ok) break;
        instances.push({
          along,
          opening: reading.opening[along],
          floor: reading.floor[along],
          end: reading.end[along],
          through: reading.through
        });
      }
      if (instances.length === hole.axes.length && instances.length > 0)
        counterbores.push({ hole, bore, instances });
    }
  }

  // Countersunk holes: a hole size whose every axis carries a cone of one
  // chamfer group opening onto it is one callout's, "2× Ø6 THRU, CSK Ø12 ×
  // 90°", which states the cone instead of a chamfer dimension. Its cones
  // leave the group for one of their own: any others of that size and
  // angle, another hole's countersink or an exterior chamfer, stay a
  // chamfer group of fewer (#3165).
  const countersinks: CountersinkGroup[] = [];
  const claimed = new Set<FaceTopology>();
  for (const hole of sizes) {
    if (hole.blend) continue;
    for (const chamfer of [...chamfers]) {
      if (chamfer.faces.length < hole.axes.length) continue;
      const instances: CountersinkGroup['instances'] = [];
      const used = new Set<FaceTopology>();
      for (const axis of hole.axes) {
        const along = axisOf(axis.direction);
        // Every rim of the size on this axis: a separate coaxial bore's
        // rims are on it too, and the countersink opens onto none of them
        // (#3049).
        const holeEdges = edges.filter(
          (edge) =>
            edge.curve?.circle &&
            circleInGroup({ ...hole, axes: [axis] }, edge.curve.circle)
        );
        // The cone's outer rim: its widest circle.
        let reading: ReturnType<typeof readCountersink> | null = null;
        for (const cone of chamfer.faces) {
          if (used.has(cone) || claimed.has(cone) || holeEdges.length === 0)
            continue;
          const rim = edges
            .filter(
              (edge) =>
                edge.curve?.circle &&
                (edge.adjacentFaceHashes ?? []).includes(cone.hash)
            )
            .sort(
              (a, b) => b.curve!.circle!.radius - a.curve!.circle!.radius
            )[0];
          if (!rim) continue;
          // Read as the callout reads it, with the body's mesh (#3049).
          for (const holeEdge of holeEdges) {
            const found = readCountersink(
              holeEdge,
              rim,
              edges,
              faces,
              context.mesh
            );
            if (found.ok && found.cone === cone) {
              reading = found;
              break;
            }
          }
          if (reading) {
            used.add(cone);
            break;
          }
        }
        if (!along || !reading?.ok) break;
        instances.push({
          along,
          opening: reading.opening[along],
          end: reading.end[along],
          through: reading.through
        });
      }
      if (instances.length !== hole.axes.length || instances.length === 0)
        continue;
      for (const cone of used) claimed.add(cone);
      countersinks.push({
        hole,
        chamfer: splitChamfer(chamfers, chamfer, used),
        instances
      });
    }
  }

  // Where a revolved blend meets the next surface: closed circles that are
  // no face's position along their axis.
  for (const edge of edges) {
    const circle = edge.curve?.circle;
    const along = circle ? axisOf(circle.axis) : null;
    if (!circle || !along) continue;
    const value = circle.center[along];
    if (!positions[along].some((known) => same(known.value, value)))
      addPosition(derived[along], {
        value,
        label: `where a blend or chamfer meets the next face`
      });
  }

  // A circle bounding a chamfer or a blend and no hole or boss: Ø32, where
  // the foot's chamfer meets its contact face, follows from Ø40 and 4 × 45°.
  const shaping = new Set([
    ...chamfers.flatMap((group) => group.faces.map((face) => face.hash)),
    ...blends.flatMap((group) => group.faces.map((face) => face.hash))
  ]);
  const derivedCircles: BodyRequirements['derivedCircles'] = [];
  for (const edge of edges) {
    const circle = edge.curve?.circle;
    if (
      !circle ||
      !(edge.adjacentFaceHashes ?? []).some((hash) => shaping.has(hash)) ||
      sizes.some((group) => circleInGroup(group, circle))
    )
      continue;
    derivedCircles.push(circle);
  }

  return {
    positions,
    derived,
    sizes,
    chamfers,
    blends,
    derivedCircles,
    boltCircles,
    slopes,
    counterbores,
    countersinks,
    unmeasurable: [...unmeasurable].map(([message, count]) =>
      count > 1 ? `${count}× ${message}` : message
    )
  };
}

/**
 * `faces` of `group` as a chamfer group of their own, placed before it in
 * `chamfers`, with the rest left in `group`; `group` itself when they are
 * all of it.
 */
function splitChamfer(
  chamfers: ChamferGroup[],
  group: ChamferGroup,
  faces: ReadonlySet<FaceTopology>
): ChamferGroup {
  if (faces.size === group.faces.length) return group;
  group.together ??= group.faces.length;
  const own: ChamferGroup = { ...group, faces: [], axes: [] };
  const rest: ChamferGroup = { ...group, faces: [], axes: [] };
  group.faces.forEach((face, index) => {
    const into = faces.has(face) ? own : rest;
    into.faces.push(face);
    into.axes.push(group.axes[index]!);
  });
  group.faces = rest.faces;
  group.axes = rest.axes;
  chamfers.splice(chamfers.indexOf(group), 0, own);
  return own;
}

/** Union-find over one axis's positions. */
export class Links {
  private readonly parent: number[];
  /** Accepted dimensions as edges between positions. */
  readonly edges: { a: number; b: number; id: DrawingAnnotationId }[] = [];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index);
  }
  find(index: number): number {
    while (this.parent[index] !== index) {
      this.parent[index] = this.parent[this.parent[index]!]!;
      index = this.parent[index]!;
    }
    return index;
  }
  link(a: number, b: number, id: DrawingAnnotationId): void {
    this.parent[this.find(a)] = this.find(b);
    this.edges.push({ a, b, id });
  }
  /** The dimensions on the path from `a` to `b`. */
  path(a: number, b: number): DrawingAnnotationId[] {
    const previous = new Map<
      number,
      { from: number; id: DrawingAnnotationId }
    >();
    const queue = [a];
    const seen = new Set([a]);
    while (queue.length > 0) {
      const at = queue.shift()!;
      if (at === b) break;
      for (const edge of this.edges) {
        const next = edge.a === at ? edge.b : edge.b === at ? edge.a : null;
        if (next === null || seen.has(next)) continue;
        seen.add(next);
        previous.set(next, { from: at, id: edge.id });
        queue.push(next);
      }
    }
    const ids: DrawingAnnotationId[] = [];
    for (let at = b; previous.has(at); at = previous.get(at)!.from)
      ids.push(previous.get(at)!.id);
    return ids.reverse();
  }
}

/**
 * The edges `view` draws of `bodyId`, as dimensions measure them: a
 * section's cut body (D03), or the model body's. A section whose body was
 * cut from its tessellation has no cut edges, and so nothing to measure.
 */
export function viewEdges(
  bodies: AnnotationBodies,
  view: Pick<DrawingView, 'viewId' | 'section'>,
  bodyId: string
): readonly EdgeTopology[] {
  const body = annotationBody(bodies, view, bodyId);
  return body && !body.consumed ? (body.topology?.edges ?? []) : [];
}

/** Whether a view on the sheet measures along `axis` true size. */
export function viewsAlong(
  sheet: DrawingSheet,
  bodyId: string,
  axis: AuditAxis
) {
  return sheet.views.filter((view) => {
    if (
      view.orientation === 'iso' ||
      drawingViewHasOwnFrame(view) ||
      !view.bodyIds.includes(bodyId as never)
    )
      return false;
    const frame = drawingViewFrame(view);
    return axisOf(frame.x) === axis || axisOf(frame.up) === axis;
  });
}

/** Whether `view` looks straight along `axis` (a circle about it is round). */
function faceOn(view: DrawingView, axis: Vector3): boolean {
  return (
    Math.abs(Math.abs(dot(axis, drawingViewFrame(view).direction)) - 1) <= 1e-6
  );
}

/**
 * The views in which a dimension can land on `value` along `axis`: one that
 * measures `axis` and draws an open edge ending there, a circle centred
 * there face-on, or a rim about `axis` lying there, whose silhouette (v48)
 * it sees side-on. A section measures its cut body's edges, so a bore's
 * floor is a visible line there where every outside view sees only the
 * hidden silhouette of its rim.
 */
function anchoringViews(
  sheet: DrawingSheet,
  bodyId: string,
  bodies: AnnotationBodies,
  axis: AuditAxis,
  value: number,
  /** False: any edge, nameable by a dimension or not. */
  named = true
): DrawingView[] {
  const at = AXES.indexOf(axis);
  return viewsAlong(sheet, bodyId, axis).filter((view) =>
    viewEdges(bodies, view, bodyId).some((edge) => {
      if (
        edge.displayRole === 'seam' ||
        (named && !nameable(bodies, view, bodyId, edge))
      )
        return false;
      const circle = edge.curve?.circle;
      if (circle) {
        if (!same(circle.center[axis], value)) return false;
        if (Math.abs(Math.abs(circle.axis[axis]) - 1) <= 1e-9) return true;
        return faceOn(view, circle.axis);
      }
      const p = edge.points;
      if (p.length < 6) return false;
      const closed =
        edge.vertexIds !== undefined && edge.vertexIds[0] === edge.vertexIds[1];
      return (
        !closed && (same(p[at]!, value) || same(p[p.length - 3 + at]!, value))
      );
    })
  );
}

const hashCounts = new WeakMap<readonly EdgeTopology[], Map<number, number>>();

/**
 * Whether a dimension can name `edge`, as a pick or Auto-dimension would:
 * an edge whose hash another edge shares (a mirrored or patterned copy)
 * resolves only when its lineage reference tells them apart.
 */
function nameable(
  bodies: AnnotationBodies,
  view: DrawingView,
  bodyId: string,
  edge: EdgeTopology
): boolean {
  const edges = viewEdges(bodies, view, bodyId);
  let counts = hashCounts.get(edges);
  if (!counts) {
    counts = new Map();
    for (const other of edges)
      counts.set(other.hash, (counts.get(other.hash) ?? 0) + 1);
    hashCounts.set(edges, counts);
  }
  return (
    counts.get(edge.hash) === 1 ||
    edgeRefFor(bodies, bodyId as BodyId, edge, view) !== null
  );
}

/**
 * A sheet's requirements and what its dimensions already state, per body:
 * the positions each axis's dimensions link, and the size groups stated.
 * The checker reports from it and the Auto-dimension generator (slice C)
 * adds to it.
 */
export interface DimensionState {
  audit: DrawingAudit;
  bodies: Map<
    string,
    {
      requirements: BodyRequirements;
      links: Record<AuditAxis, Links>;
      statedSizes: ReadonlySet<SizeGroup>;
      statedChamfers: ReadonlySet<ChamferGroup>;
      statedBlends: ReadonlySet<BlendGroup>;
      statedBoltCircles: ReadonlySet<BoltCircle>;
      statedSlopes: ReadonlySet<SlopeGroup>;
    }
  >;
  /** The sheet and bodies the state was read from, keyed as it keys them. */
  geometry: AuditGeometry;
}

/**
 * F06: the sheet as the check reads it. A body a view on another
 * configuration row draws (`rowViewBodyKey`) stands apart from the active
 * row's under its own key, so its requirements come from the geometry that
 * view draws, and only dimensions in views of that geometry state them.
 * Views of one row share one key per body; the active row's views keep the
 * body's id. A sheet with no such view is read as it is.
 */
export interface AuditGeometry {
  sheet: DrawingSheet;
  bodies: AnnotationBodies;
  /** The key the check reads `bodyId` under in the view `viewId`. */
  keyOf: (viewId: DrawingViewId | undefined, bodyId: string) => string;
  /** The model body a key names. */
  bodyOf: (key: string) => string;
  /** Whether some body is keyed apart from its id. */
  keyed: boolean;
}

/** Separates a body id from its configuration geometry's index in a key. */
const ROW_GEOMETRY_SEPARATOR = '\u0002';

export function auditGeometry(
  sheet: DrawingSheet,
  bodies: AnnotationBodies
): AuditGeometry {
  const keys = new Map<string, string>();
  const named = new Map<string, string>();
  const extra: Record<string, AnnotationBodies[string]> = {};
  /** Per body, an index for each distinct geometry rows give it. */
  const geometries = new Map<string, Map<unknown, number>>();
  const has = (key: string) =>
    Object.prototype.hasOwnProperty.call(bodies, key);
  for (const view of sheet.views)
    for (const bodyId of view.bodyIds) {
      const rowKey = rowViewBodyKey(view.viewId, bodyId);
      if (!has(rowKey)) continue;
      const body = bodies[rowKey];
      let indices = geometries.get(bodyId);
      if (!indices)
        geometries.set(bodyId, (indices = new Map<unknown, number>()));
      // A row that does not build the body shares one key with no body.
      const identity = body ?? null;
      let index = indices.get(identity);
      if (index === undefined) indices.set(identity, (index = indices.size));
      const key = `${bodyId}${ROW_GEOMETRY_SEPARATOR}${index}`;
      keys.set(`${view.viewId}\u0000${bodyId}`, key);
      named.set(key, bodyId);
      extra[key] = body;
      const section = sectionBodyKey(view.viewId, bodyId);
      if (has(section))
        extra[sectionBodyKey(view.viewId, key)] = bodies[section];
    }
  if (keys.size === 0)
    return {
      sheet,
      bodies,
      keyOf: (_viewId, bodyId) => bodyId,
      bodyOf: (key) => key,
      keyed: false
    };
  const keyOf = (viewId: DrawingViewId | undefined, bodyId: string) =>
    (viewId !== undefined ? keys.get(`${viewId}\u0000${bodyId}`) : undefined) ??
    bodyId;
  return {
    sheet: {
      ...sheet,
      views: sheet.views.map((view) =>
        view.bodyIds.some((id) => keyOf(view.viewId, id) !== id)
          ? {
              ...view,
              bodyIds: view.bodyIds.map(
                (id) => keyOf(view.viewId, id) as BodyId
              )
            }
          : view
      )
    },
    bodies: { ...bodies, ...extra },
    keyOf,
    bodyOf: (key) => named.get(key) ?? key,
    keyed: true
  };
}

/** A reading's bodies, as `geometry` keys them in the view it is in. */
function keyedReading(
  reading: AnnotationModelReading,
  geometry: AuditGeometry,
  viewId: DrawingViewId
): AnnotationModelReading {
  if (!geometry.keyed) return reading;
  if ('bodyIds' in reading)
    return {
      ...reading,
      bodyIds: [
        geometry.keyOf(viewId, reading.bodyIds[0]),
        geometry.keyOf(viewId, reading.bodyIds[1])
      ]
    };
  return { ...reading, bodyId: geometry.keyOf(viewId, reading.bodyId) };
}

export function auditDrawingDimensions(
  sheet: DrawingSheet,
  bodies: AnnotationBodies,
  units: UnitSystem,
  /** F06: views whose configuration row's geometry is not in. */
  uncheckedViews?: UncheckedViews,
  /** #2169: the sheet's hole callouts, as it resolves its bores with. */
  holes?: HoleCalloutLookup
): DrawingAudit {
  const { audit, geometry } = readDimensionState(
    sheet,
    bodies,
    units,
    uncheckedViews,
    holes
  );
  if (!geometry.keyed) return audit;
  // Findings name the model body, whichever row's geometry they read.
  return {
    ...audit,
    missing: audit.missing.map((finding) => ({
      ...finding,
      bodyId: geometry.bodyOf(finding.bodyId)
    })),
    unmeasurable: audit.unmeasurable.map((finding) => ({
      ...finding,
      bodyId: geometry.bodyOf(finding.bodyId)
    }))
  };
}

/**
 * Dimension kinds the check has no model reading for: one that resolves
 * measures the model, but nothing here counts it toward a requirement.
 */
const outsideAuditMessage: Partial<Record<string, string>> = {
  'arc-angle':
    'It measures the angle an arc sweeps, which this check does not read.',
  'three-point-angle':
    'It measures an angle between three points, which this check does not read.',
  distance: 'It measures a distance this check does not read.'
};

export function readDimensionState(
  source: DrawingSheet,
  sourceBodies: AnnotationBodies,
  units: UnitSystem,
  /** F06: views whose configuration row's geometry is not in. */
  uncheckedViews?: UncheckedViews,
  /**
   * #2169: the sheet's hole callouts: a diameter with a thread class
   * resolves only against its tapped hole's callout, as on the sheet.
   */
  holes?: HoleCalloutLookup
): DimensionState {
  const geometry = auditGeometry(source, sourceBodies);
  const { sheet, bodies } = geometry;
  const audit: DrawingAudit = {
    missing: [],
    redundant: [],
    unmeasurable: [],
    unchecked: [],
    stated: 0,
    required: 0
  };
  // F06: a view whose row's geometry is not in has no body to read here
  // (never the active row's in its place), so what it draws would be left
  // out of every count and the sheet reported complete: said instead.
  const unread = source.views.flatMap((view) => {
    const message = uncheckedViews?.get(view.viewId);
    return message === undefined ? [] : [{ viewId: view.viewId, message }];
  });
  if (unread.length > 0) audit.uncheckedViews = unread;
  const bodyIds = [...new Set(sheet.views.flatMap((view) => view.bodyIds))];
  const requirements = new Map<string, BodyRequirements>();
  for (const bodyId of bodyIds) {
    const body = bodies[bodyId];
    if (!body || body.consumed || !body.topology) continue;
    requirements.set(
      bodyId,
      bodyRequirements(body.topology.faces, body.topology.edges, units, {
        imported: body.source === 'imported-step',
        // A body still awaiting its analysis (W01 S3) has no recognized
        // features yet; the audit is re-read when the exact body arrives.
        recognized: new Set(
          (analysedTopology(body)?.recognizedImportedFeatures ?? []).flatMap(
            (feature) => feature.participatingFaceHashes
          )
        ),
        bbox: body.bbox,
        ...(body.mesh ? { mesh: body.mesh } : {})
      })
    );
  }
  const links = new Map<string, Links>();
  const linksFor = (bodyId: string, axis: AuditAxis) => {
    const key = `${bodyId}:${axis}`;
    if (!links.has(key))
      links.set(
        key,
        new Links(requirements.get(bodyId)!.positions[axis].length)
      );
    return links.get(key)!;
  };
  const sizeStatedBy = new Map<SizeGroup, DrawingAnnotationId>();
  const chamferStatedBy = new Map<ChamferGroup, DrawingAnnotationId>();
  const blendStatedBy = new Map<BlendGroup, DrawingAnnotationId>();
  const boltStatedBy = new Map<BoltCircle, DrawingAnnotationId>();
  const slopeStatedBy = new Map<SlopeGroup, DrawingAnnotationId>();

  // Read against the sheet's own views, whose bodies its references name.
  const views = new Map(source.views.map((view) => [view.viewId, view]));
  // v73: a dimension may measure to a mark on its view.
  const marks = sheetMarkLookup(source);
  for (const annotation of sheet.annotations ?? []) {
    // Notes and v73 marks state no value.
    if (!isDrawingDimension(annotation)) continue;
    const id = annotation.annotationId;
    const read = annotationModelReading(
      annotation,
      views.get(annotation.viewId),
      sourceBodies,
      units,
      marks,
      holes
    );
    const reading = read && keyedReading(read, geometry, annotation.viewId);
    if (!reading) {
      // A kind this check has no reading for (#2288) still measures the
      // model when it resolves: said as outside the check, not as broken.
      const outside = outsideAuditMessage[annotation.kind];
      if (
        outside !== undefined &&
        resolveDrawingAnnotation(
          annotation,
          views.get(annotation.viewId),
          sourceBodies,
          units,
          holes,
          undefined,
          marks
        ).ok
      ) {
        // A reference dimension states no requirement to check.
        if (!annotation.reference)
          audit.unchecked.push({ annotationId: id, message: outside });
        continue;
      }
      audit.unchecked.push({
        annotationId: id,
        message: 'It does not measure anything in the current model.'
      });
      continue;
    }
    // A reference dimension (v48) repeats, for information, a value others
    // fix: it states no requirement, so it neither satisfies one nor makes
    // the driving dimension that does a repeat. One that no longer measures
    // anything is still listed above, for repair.
    if (annotation.reference) continue;
    if (reading.kind === 'chamfer') {
      const chamfers = requirements.get(reading.bodyId)?.chamfers ?? [];
      const group = chamfers.find((candidate) =>
        candidate.faces.includes(reading.face)
      );
      if (!group) {
        audit.unchecked.push({
          annotationId: id,
          message: 'It measures a chamfer this check does not read.'
        });
        continue;
      }
      // A step chamfer sized like its sibling reads, on its own face, only
      // as far as the smaller diameter cuts it: that length follows.
      if (!same(reading.size, group.size)) {
        audit.redundant.push({
          annotationId: id,
          reason: 'derived',
          message: `It measures this chamfer only to the diameter that cuts it, which that diameter and the ${chamferLabel(group, units)} already fix.`,
          statedBy: []
        });
        continue;
      }
      // A counted dimension made before countersinks took their cones
      // apart (#3165), "2× 2 × 45°" over two holes' cones, states them all
      // when it counts as many as there were together: the groups split
      // from one share its size and angle, which no two others do.
      const count = annotation.kind === 'chamfer' ? (annotation.count ?? 1) : 1;
      const states =
        group.together !== undefined && count === group.together
          ? chamfers.filter(
              (candidate) =>
                same(candidate.size, group.size) &&
                same(candidate.angleDeg, group.angleDeg)
            )
          : [group];
      const fresh = states.filter((stated) => !chamferStatedBy.has(stated));
      if (fresh.length === 0) {
        audit.redundant.push({
          annotationId: id,
          reason: 'duplicate-size',
          message: `Another dimension already states this ${chamferLabel(group, units)}.`,
          statedBy: [chamferStatedBy.get(group)!]
        });
        continue;
      }
      for (const stated of fresh) {
        chamferStatedBy.set(stated, id);
        audit.stated += 1;
      }
      continue;
    }
    if (reading.kind === 'linear') {
      const [fromBody, toBody] = reading.bodyIds;
      const body = requirements.get(fromBody);
      const axis = axisOf(reading.direction ?? sub(reading.to, reading.from));
      // A span across a turned surface or a bolt circle, symmetric about its
      // axis, states that diameter (shown Ø), not two positions.
      const across =
        body && fromBody === toBody && axis
          ? diameterAcross(body, reading.from, reading.to, axis)
          : null;
      if (across) {
        const stated = (
          across.kind === 'size' ? sizeStatedBy : boltStatedBy
        ) as Map<SizeGroup | BoltCircle, DrawingAnnotationId>;
        const earlier = stated.get(across.requirement);
        if (earlier) {
          audit.redundant.push({
            annotationId: id,
            reason: 'duplicate-size',
            message: `Another dimension already states this ${across.label(units)}.`,
            statedBy: [earlier]
          });
        } else {
          stated.set(across.requirement, id);
          audit.stated += 1;
        }
        continue;
      }
      if (!body || fromBody !== toBody || !axis) {
        audit.unchecked.push({
          annotationId: id,
          message: !axis
            ? 'It measures along no model axis, which is not checked yet.'
            : 'It measures between two bodies, which is not checked yet.'
        });
        continue;
      }
      const ends = [reading.from[axis], reading.to[axis]].map((value) => ({
        index: body.positions[axis].findIndex((known) =>
          same(known.value, value)
        ),
        derived: body.derived[axis].find((known) => same(known.value, value))
      }));
      const derivedEnd = ends.find((end) => end.index < 0 && end.derived);
      if (derivedEnd) {
        audit.redundant.push({
          annotationId: id,
          reason: 'derived',
          message: `It measures to ${derivedEnd.derived!.label}, which that feature's own size already fixes.`,
          statedBy: []
        });
        continue;
      }
      if (ends.some((end) => end.index < 0)) {
        audit.unchecked.push({
          annotationId: id,
          message: 'It ends at a point that is no face or axis position.'
        });
        continue;
      }
      const [a, b] = ends.map((end) => end.index) as [number, number];
      const graph = linksFor(fromBody, axis);
      if (graph.find(a) === graph.find(b)) {
        const statedBy = graph.path(a, b);
        audit.redundant.push({
          annotationId: id,
          reason: 'closed-chain',
          message:
            statedBy.length === 1
              ? 'Another dimension already states this distance.'
              : `The ${statedBy.length} dimensions it closes a chain with already state this distance.`,
          statedBy
        });
        continue;
      }
      graph.link(a, b, id);
      audit.stated += 1;
      continue;
    }
    if (reading.kind === 'angle') {
      const [fromBody, toBody] = reading.bodyIds;
      const body = requirements.get(fromBody);
      const slopeOf = (edge: EdgeTopology) =>
        body?.slopes.find((group) =>
          group.faces.some((face) =>
            (edge.adjacentFaceHashes ?? []).includes(face.hash)
          )
        );
      const direction = (edge: EdgeTopology) => {
        const p = edge.points;
        return axisOf({
          x: p[p.length - 3]! - p[0]!,
          y: p[p.length - 2]! - p[1]!,
          z: p[p.length - 1]! - p[2]!
        });
      };
      const [a, b] = reading.edges;
      const slopes = [slopeOf(a), slopeOf(b)];
      // One edge on the slope, the other along an axis in its plane.
      const index = slopes.findIndex(
        (group, i) =>
          group !== undefined &&
          (() => {
            const other = direction(reading.edges[1 - i]!);
            return other !== null && other !== group.along;
          })()
      );
      const group = index < 0 ? undefined : slopes[index];
      if (!body || fromBody !== toBody || !group) {
        audit.unchecked.push({
          annotationId: id,
          message:
            slopes[0] && slopes[1]
              ? 'It measures between two sloped faces, which is not checked yet.'
              : 'It measures an angle no sloped face needs.'
        });
        continue;
      }
      const earlier = slopeStatedBy.get(group);
      if (earlier) {
        audit.redundant.push({
          annotationId: id,
          reason: 'duplicate-size',
          message: `Another dimension already states this ${slopeLabel(group, units)}.`,
          statedBy: [earlier]
        });
        continue;
      }
      slopeStatedBy.set(group, id);
      audit.stated += 1;
      continue;
    }
    if (reading.kind === 'blend-radius') {
      const group = requirements
        .get(reading.bodyId)
        ?.blends.find((candidate) => candidate.faces.includes(reading.face));
      if (!group) {
        audit.unchecked.push({
          annotationId: id,
          message: 'It measures a blend this check does not read.'
        });
        continue;
      }
      const earlier = blendStatedBy.get(group);
      if (earlier) {
        audit.redundant.push({
          annotationId: id,
          reason: 'duplicate-size',
          message: `Another dimension already states this ${blendLabel(group, units)}.`,
          statedBy: [earlier]
        });
        continue;
      }
      blendStatedBy.set(group, id);
      audit.stated += 1;
      continue;
    }
    if (reading.kind === 'diameter' && reading.countersink) {
      const callout = reading.countersink;
      const body = requirements.get(reading.bodyId);
      const group = body?.countersinks.find(
        (candidate) =>
          circleInGroup(candidate.hole, reading.circle) &&
          candidate.chamfer.faces.includes(callout.cone)
      );
      if (!body || !group) {
        audit.unchecked.push({
          annotationId: id,
          message: 'It calls out a countersink this check does not read.'
        });
        continue;
      }
      // The hole's size, the cone's, and a blind hole's depth per copy.
      let states = 0;
      if (!sizeStatedBy.has(group.hole)) {
        sizeStatedBy.set(group.hole, id);
        states += 1;
      }
      if (!chamferStatedBy.has(group.chamfer)) {
        chamferStatedBy.set(group.chamfer, id);
        states += 1;
      }
      for (const copy of group.instances) {
        if (copy.through) continue;
        const graph = linksFor(reading.bodyId, copy.along);
        const index = (value: number) =>
          body.positions[copy.along].findIndex((known) =>
            same(known.value, value)
          );
        const a = index(copy.opening);
        const b = index(copy.end);
        if (a < 0 || b < 0 || graph.find(a) === graph.find(b)) continue;
        graph.link(a, b, id);
        states += 1;
      }
      if (states === 0)
        audit.redundant.push({
          annotationId: id,
          reason: 'duplicate-size',
          message:
            'Other dimensions already state everything this callout does.',
          statedBy: []
        });
      audit.stated += states;
      continue;
    }
    if (reading.kind === 'diameter' && reading.counterbore) {
      const callout = reading.counterbore;
      const body = requirements.get(reading.bodyId);
      const group = body?.counterbores.find(
        (candidate) =>
          circleInGroup(candidate.hole, reading.circle) &&
          circleInGroup(candidate.bore, callout.bore)
      );
      if (!body || !group) {
        audit.unchecked.push({
          annotationId: id,
          message: 'It calls out a counterbore this check does not read.'
        });
        continue;
      }
      // Both sizes, and per copy the bore's depth and a blind hole's.
      let states = 0;
      for (const size of [group.hole, group.bore])
        if (!sizeStatedBy.has(size)) {
          sizeStatedBy.set(size, id);
          states += 1;
        }
      for (const copy of group.instances) {
        const graph = linksFor(reading.bodyId, copy.along);
        const index = (value: number) =>
          body.positions[copy.along].findIndex((known) =>
            same(known.value, value)
          );
        const spans: [number, number][] = [[copy.opening, copy.floor]];
        if (!copy.through) spans.push([copy.floor, copy.end]);
        for (const [from, to] of spans) {
          const a = index(from);
          const b = index(to);
          if (a < 0 || b < 0 || graph.find(a) === graph.find(b)) continue;
          graph.link(a, b, id);
          states += 1;
        }
      }
      if (states === 0)
        audit.redundant.push({
          annotationId: id,
          reason: 'duplicate-size',
          message:
            'Other dimensions already state everything this callout does.',
          statedBy: []
        });
      audit.stated += states;
      continue;
    }
    const body = requirements.get(reading.bodyId);
    const circleAxis = axisOf(reading.circle.axis);
    const group = body?.sizes.find((candidate) =>
      circleInGroup(candidate, reading.circle)
    );
    const circle = reading.circle;
    if (
      !group &&
      body?.derivedCircles.some(
        (known) =>
          same(known.radius, circle.radius) &&
          Math.abs(Math.abs(dot(known.axis, circle.axis)) - 1) <= 1e-6 &&
          length(sub(known.center, circle.center)) <=
            1e-6 * Math.max(1, circle.radius)
      )
    ) {
      audit.redundant.push({
        annotationId: id,
        reason: 'derived',
        message:
          'It measures where a chamfer or blend meets the next face, which that feature and the diameter it shapes already fix.',
        statedBy: []
      });
      continue;
    }
    if (!group || !circleAxis) {
      audit.unchecked.push({
        annotationId: id,
        message:
          'It measures a circle that bounds no hole, boss or blend (the edge of a chamfer or a face), which is not checked yet.'
      });
      continue;
    }
    const earlier = sizeStatedBy.get(group);
    if (earlier) {
      audit.redundant.push({
        annotationId: id,
        reason: 'duplicate-size',
        message: `Another dimension already states this ${sizeLabel(group, units)}.`,
        statedBy: [earlier]
      });
      continue;
    }
    sizeStatedBy.set(group, id);
    audit.stated += 1;
  }

  for (const [bodyId, body] of requirements) {
    for (const message of body.unmeasurable)
      audit.unmeasurable.push({ bodyId, message: capitalized(message) });
    for (const group of body.sizes) {
      audit.required += 1;
      if (sizeStatedBy.has(group)) continue;
      const seen = sheet.views.some(
        (view) =>
          view.bodyIds.includes(bodyId as never) &&
          view.orientation !== 'iso' &&
          !drawingViewHasOwnFrame(view) &&
          group.axes.some((axis) => faceOn(view, axis.direction)) &&
          // A section states it only where its cut leaves one of the circles.
          (!view.section ||
            viewEdges(bodies, view, bodyId).some((edge) => {
              const circle = edge.curve?.circle;
              return circle !== undefined && circleInGroup(group, circle);
            }))
      );
      // A turned diameter is also stated across its outline, side-on.
      const sideOn =
        !group.blend &&
        sheet.views.some(
          (view) =>
            view.bodyIds.includes(bodyId as never) &&
            view.orientation !== 'iso' &&
            !drawingViewHasOwnFrame(view) &&
            group.axes.some(
              (axis) =>
                Math.abs(
                  dot(axis.direction, drawingViewFrame(view).direction)
                ) <= 1e-6
            )
        );
      const finding = { bodyId, message: `${sizeLabel(group, units)}.` };
      if (seen || sideOn) audit.missing.push(finding);
      else
        audit.unmeasurable.push({
          bodyId,
          message: `${sizeLabel(group, units)}: add a view that looks along its axis.`
        });
    }
    for (const group of body.chamfers) {
      audit.required += 1;
      if (chamferStatedBy.has(group)) continue;
      const sideOn = sheet.views.some(
        (view) =>
          view.bodyIds.includes(bodyId as never) &&
          view.orientation !== 'iso' &&
          !drawingViewHasOwnFrame(view) &&
          group.axes.some(
            (axis) =>
              Math.abs(dot(axis, drawingViewFrame(view).direction)) <= 1e-6
          )
      );
      const label = chamferLabel(group, units);
      if (sideOn) audit.missing.push({ bodyId, message: `${label}.` });
      else
        audit.unmeasurable.push({
          bodyId,
          message: `${label}: add a view that sees it side-on.`
        });
    }
    for (const group of body.blends) {
      audit.required += 1;
      if (blendStatedBy.has(group)) continue;
      const sideOn = sheet.views.some(
        (view) =>
          view.bodyIds.includes(bodyId as never) &&
          view.orientation !== 'iso' &&
          !drawingViewHasOwnFrame(view) &&
          !view.section &&
          group.axes.some(
            (axis) =>
              Math.abs(dot(axis, drawingViewFrame(view).direction)) <= 1e-6
          )
      );
      const label = blendLabel(group, units);
      if (sideOn) audit.missing.push({ bodyId, message: `${label}.` });
      else
        audit.unmeasurable.push({
          bodyId,
          message: `${label}: add a view that sees it side-on.`
        });
    }
    for (const group of body.slopes) {
      audit.required += 1;
      if (slopeStatedBy.has(group)) continue;
      // Seen true to its angle only along the axis it runs along.
      const seen = sheet.views.some(
        (view) =>
          view.bodyIds.includes(bodyId as never) &&
          view.orientation !== 'iso' &&
          !drawingViewHasOwnFrame(view) &&
          faceOn(view, UNIT[group.along])
      );
      const label = slopeLabel(group, units);
      if (seen) audit.missing.push({ bodyId, message: `${label}.` });
      else
        audit.unmeasurable.push({
          bodyId,
          message: `${label}: add a view that looks along ${group.along.toUpperCase()}.`
        });
    }
    for (const circle of body.boltCircles) {
      audit.required += 1;
      if (boltStatedBy.has(circle)) continue;
      const faceOn = sheet.views.some(
        (view) =>
          view.bodyIds.includes(bodyId as never) &&
          view.orientation !== 'iso' &&
          !drawingViewHasOwnFrame(view) &&
          Math.abs(
            Math.abs(dot(circle.direction, drawingViewFrame(view).direction)) -
              1
          ) <= 1e-6
      );
      const label = boltLabel(circle, units);
      if (faceOn) audit.missing.push({ bodyId, message: `${label}.` });
      else
        audit.unmeasurable.push({
          bodyId,
          message: `${label}: add a view that looks along its axis.`
        });
    }
    for (const axis of AXES) {
      const positions = body.positions[axis];
      if (positions.length < 2) continue;
      const graph = linksFor(bodyId, axis);
      audit.required += positions.length - 1;
      // The datum is the lowest position; every other group of linked
      // positions still needs one dimension to it or to another group.
      const order = positions
        .map((position, index) => ({ position, index }))
        .sort((p, q) => p.position.value - q.position.value);
      const datum = graph.find(order[0]!.index);
      const seen = new Set([datum]);
      // Sections the kernel would not cut exactly have no edges to measure.
      const approximate = sheet.views.flatMap((view) =>
        view.section &&
        view.bodyIds.includes(bodyId as never) &&
        annotationBody(bodies, view, bodyId) !== undefined &&
        viewEdges(bodies, view, bodyId).length === 0
          ? [`${view.section.label}-${view.section.label}`]
          : []
      );
      /** The views that can mark some position of a linked group. */
      const groupViews = (root: number) =>
        new Set(
          order.flatMap(({ position, index }) =>
            graph.find(index) !== root
              ? []
              : // A virtual point (v48/v49) marks a position in every
                // outside view that measures its axis; a section draws a
                // cut body whose faces are not the ones it names.
                position.mark !== undefined
                ? viewsAlong(sheet, bodyId, axis).filter(
                    (view) => !view.section
                  )
                : anchoringViews(sheet, bodyId, bodies, axis, position.value)
          )
        );
      const datumViews = groupViews(datum);
      for (const { position, index } of order) {
        const root = graph.find(index);
        if (seen.has(root)) continue;
        seen.add(root);
        const message = `${axis.toUpperCase()}: nothing locates ${position.label} from ${order[0]!.position.label}.`;
        const targetViews = groupViews(root);
        // Auto-dimension links a group to the datum within one view, so
        // only a view marking both makes it one a dimension can state.
        const shared = [...targetViews].filter((view) => datumViews.has(view));
        if (shared.length > 0) {
          // Only a section marks it: say where it can be stated.
          const sections = shared.filter((view) => view.section);
          audit.missing.push({
            bodyId,
            message:
              sections.length === shared.length
                ? `${message.slice(0, -1)}, which only section ${sections.map((view) => `${view.section!.label}-${view.section!.label}`).join(' or ')} shows.`
                : message
          });
          continue;
        }
        audit.unmeasurable.push({
          bodyId,
          message:
            viewsAlong(sheet, bodyId, axis).length === 0
              ? `${message.slice(0, -1)}: add a view that shows ${axis.toUpperCase()}.`
              : datumViews.size > 0 && targetViews.size > 0
                ? `${message.slice(0, -1)}: no one view marks both with an edge a dimension can name.`
                : position.mark === undefined &&
                    anchoringViews(
                      sheet,
                      bodyId,
                      bodies,
                      axis,
                      position.value,
                      false
                    ).length > 0
                  ? `${message.slice(0, -1)}: every edge that marks it shares its identity with another edge, so no dimension can name it.`
                  : approximate.length > 0
                    ? `${message.slice(0, -1)}: no edge or rim marks it in a view yet, and section ${approximate.join(' and ')} was cut from the tessellation, so its edges cannot be dimensioned.`
                    : `${message.slice(0, -1)}: no edge or rim marks it in a view yet.`
        });
      }
    }
  }
  const state: DimensionState['bodies'] = new Map();
  for (const [bodyId, body] of requirements)
    state.set(bodyId, {
      requirements: body,
      links: {
        x: linksFor(bodyId, 'x'),
        y: linksFor(bodyId, 'y'),
        z: linksFor(bodyId, 'z')
      },
      statedSizes: new Set(sizeStatedBy.keys()),
      statedChamfers: new Set(chamferStatedBy.keys()),
      statedBlends: new Set(blendStatedBy.keys()),
      statedBoltCircles: new Set(boltStatedBy.keys()),
      statedSlopes: new Set(slopeStatedBy.keys())
    });
  return { audit, bodies: state, geometry };
}

/**
 * The turned diameter or bolt circle a span across `axis` states: its two
 * ends either side of the circle's axis, each a radius from it.
 */
function diameterAcross(
  body: BodyRequirements,
  from: Vector3,
  to: Vector3,
  axis: AuditAxis
): {
  kind: 'size' | 'bolt';
  requirement: SizeGroup | BoltCircle;
  label: (units: UnitSystem) => string;
} | null {
  const symmetric = (center: Vector3, direction: Vector3, radius: number) => {
    if (Math.abs(direction[axis]) > 1e-9) return false;
    const a = from[axis] - center[axis];
    const b = to[axis] - center[axis];
    return a * b < 0 && same(Math.abs(a), radius) && same(Math.abs(b), radius);
  };
  for (const group of body.sizes) {
    if (group.blend) continue;
    if (
      group.axes.some((entry) =>
        symmetric(entry.point, entry.direction, group.radius)
      )
    )
      return {
        kind: 'size',
        requirement: group,
        label: (units) => sizeLabel(group, units)
      };
  }
  for (const circle of body.boltCircles)
    if (symmetric(circle.center, circle.direction, circle.pitchRadius))
      return {
        kind: 'bolt',
        requirement: circle,
        label: (units) => boltLabel(circle, units)
      };
  return null;
}

export function slopeLabel(group: SlopeGroup, units: UnitSystem): string {
  return `${formatDrawingNumber(group.angleDeg, defaultDimensionDecimals('angle', units))}° slope to ${group.from.toUpperCase()}`;
}

export function chamferLabel(group: ChamferGroup, units: UnitSystem): string {
  const count = group.faces.length > 1 ? `${group.faces.length}× ` : '';
  return `${count}${format(group.size, units)} × ${formatDrawingNumber(group.angleDeg, defaultDimensionDecimals('angle', units))}° chamfer`;
}

export function blendLabel(group: BlendGroup, units: UnitSystem): string {
  const count = group.faces.length > 1 ? `${group.faces.length}× ` : '';
  return `${count}R${format(group.radius, units)} blend radius`;
}

export function boltLabel(circle: BoltCircle, units: UnitSystem): string {
  return `Ø${format(2 * circle.pitchRadius, units)} pitch diameter of the ${circle.count}× Ø${format(2 * circle.holeRadius, units)} bolt circle`;
}

export function sizeLabel(group: SizeGroup, units: UnitSystem): string {
  const count = group.axes.length > 1 ? `${group.axes.length}× ` : '';
  return group.blend
    ? `${count}R${format(group.radius, units)} blend radius`
    : `${count}Ø${format(2 * group.radius, units)} diameter`;
}

function capitalized(text: string): string {
  return (
    text.charAt(0).toUpperCase() +
    text.slice(1) +
    (text.endsWith('.') ? '' : '.')
  );
}
