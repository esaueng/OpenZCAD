import type {
  BodyId,
  EdgeCurve,
  EdgeTopology,
  TopologySelection
} from '@openzcad/shared';

/**
 * Selecting a whole run of edges from one of them.
 *
 * Filleting or chamfering a rim means selecting every edge around it, and a
 * rounded rim is rarely one edge — a filleted box corner turns each rim into
 * an alternating run of lines and arcs. Picking eight edges by hand to round
 * one lip is the most tedious thing in the fillet workflow, so a double click
 * walks the run instead.
 *
 * Two separate questions decide a run, and they are answered from different
 * places:
 *
 * - **Do these two edges meet?** Topology answers it. `EdgeTopology.vertexIds`
 *   names the kernel's own vertices, so two edges meet when they name the same
 *   vertex — not when two sampled polyline ends land near each other. That is
 *   what makes the walk scale-free and what keeps it inside one solid.
 * - **Does the run continue there?** Geometry answers it, inside a 50 degree
 *   cone, for the product reason recorded on `TANGENT_TOLERANCE_DEG` below.
 *
 * Edges that predate `vertexIds` — a `derived` payload restored from IndexedDB,
 * or an edge the kernel refused — fall back to welding polyline ends, the way
 * the whole walk used to. The fallback is scale-relative rather than absolute,
 * so it is not silently wrong on a part a hundred thousand times smaller than
 * the one it was tuned on; see `RELATIVE_WELD_TOLERANCE`.
 *
 * **`adjacentFaceHashes` is deliberately not consulted**, and that is a
 * measured decision rather than an oversight. Requiring two edges to share a
 * face before they can continue each other sounds obviously right and is
 * obviously wrong: on the app's own default body — a 30x18x24 box with all
 * twelve edges filleted — every one of the 336 consecutive pairs across its
 * forty-eight runs shares no face at all. Those runs are the tangent-continuous
 * loops that thread *across* the fillet patches, meeting four-valent vertices
 * where the continuing edge is the diagonally opposite one. A face-continuity
 * requirement would reject every join those runs are made of, and
 * `test/e2e/viewport.spec.ts` is asserting the eight they add up to. The
 * measurement is pinned in `test/edge-chain-characterization.test.ts` so the
 * rule cannot be added back as a cleanup.
 */

/**
 * How far apart two polyline ends may be, as a fraction of the body's extent,
 * and still be welded into one vertex — for edges that publish no `vertexIds`.
 *
 * Relative, because the tolerance it replaces was absolute. At 1e-4 world
 * units, a 2e-4 metre part — `UnitSystem` includes metres, so it is
 * representable — had every corner of the body inside one weld radius, and a
 * filleted rim of eight came back as sixteen edges wandering off the rim.
 *
 * 1e-6 of the extent is two orders looser than the ADR-011 quantum and eight
 * orders tighter than any feature: the kernel evaluates both edges at the same
 * vertex, so genuine ends agree to roughly 1e-15 relative, and nothing that
 * should stay apart is anywhere near this close.
 */
const RELATIVE_WELD_TOLERANCE = 1e-6;

/**
 * Degrees two directions may differ and still count as continuing.
 *
 * This used to be justified by chord error: the claim was that the kernel
 * hands the viewport a fillet arc as a two-point polyline, so an arc's end
 * direction is its chord, a full 45 degrees off the true tangent. That is
 * false and was measured to be false. At the app's display deflection a
 * quarter arc arrives with 28 points, and it stays 28 across three decades of
 * radius because the deflection is size-relative. End directions here are
 * within a couple of degrees of the real tangent — and for circular edges the
 * walk now takes the tangent from `EdgeCurve.circle` instead, so there is no
 * chord error left at all.
 *
 * 50 is still load-bearing, for a different reason. A chamfer is not tangent
 * to anything: a 20x20x10 box chamfered 3 mm on its four vertical edges has a
 * top rim whose worst kink is exactly 45.000000 degrees, a real corner. At a
 * 45 degree tolerance that rim collapses from eight edges to one, while the UI
 * promises "Fillet or chamfer applies to all of them". So tightening this
 * toward true tangency would silently remove chamfer-band selection.
 *
 * Whether a chamfer band should count as one run is a product question, not a
 * refactor. Do not tighten this as a cleanup. Both numbers are pinned in
 * `test/edge-chain-characterization.test.ts`, along with the two cases that
 * cannot be changed without changing this one: a regular polygon boss rim and
 * the top rim of a sheared box present the walk with a join that is congruent
 * to the chamfer's, down to the same 45.000000 degrees.
 */
const TANGENT_TOLERANCE_DEG = 50;

/**
 * How closely an exact circular tangent must agree with the sampled chord
 * before it is trusted.
 *
 * `EdgeCurve.circle.axis` is unoriented by contract, so crossing it with the
 * radius gives the tangent *line*, not a direction; the polyline picks which
 * of the two ways the edge actually runs. 20 degrees is far wider than the
 * couple of degrees of chord error a display polyline carries and far tighter
 * than a wrong answer, so disagreement means the record does not describe this
 * end and the chord is used instead.
 */
const EXACT_TANGENT_AGREEMENT = Math.cos((20 * Math.PI) / 180);

/**
 * Degrees two pieces may turn at a split vertex and still be one curve, for
 * `splitCurveFrom`.
 *
 * Much tighter than `TANGENT_TOLERANCE_DEG`, which deliberately admits a 45
 * degree chamfer kink into a double-click run. A single click is not asking
 * for a run, only for the curve that was cut: where a boolean or a STEP
 * exporter splits an intersection curve at a seam, the two pieces continue
 * each other to within the couple of degrees of chord error a display
 * polyline carries. A real corner, even a shallow one, stays a corner.
 */
const SPLIT_CURVE_TOLERANCE_DEG = 10;

type Vec3 = readonly [number, number, number];

export interface EdgeChainOptions {
  /**
   * Absolute world distance for welding polyline ends. Only reaches edges that
   * publish no `vertexIds`; edges that do are matched by vertex identity and
   * ignore this entirely. Defaults to `RELATIVE_WELD_TOLERANCE` of the extent
   * of the edges supplied, and is not computed at all when every edge names
   * its vertices.
   */
  weldTolerance?: number;
  tangentToleranceDeg?: number;
}

function pointAt(points: number[], index: number): Vec3 {
  return [
    points[index * 3] ?? 0,
    points[index * 3 + 1] ?? 0,
    points[index * 3 + 2] ?? 0
  ];
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normalize(from: Vec3, to: Vec3): Vec3 | null {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dy, dz);
  return length > 0 ? [dx / length, dy / length, dz / length] : null;
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function negate(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

/**
 * The exact tangent to a circular edge where it passes through `point`,
 * oriented to agree with `chord`.
 *
 * Null whenever the record does not clearly describe this end: no analytic
 * circle, a point on the axis, or a tangent that disagrees with the sampled
 * direction by more than `EXACT_TANGENT_AGREEMENT`. The caller then uses the
 * chord, which is what the walk did everywhere before.
 */
function exactCircularTangent(
  curve: EdgeCurve | undefined,
  point: Vec3,
  chord: Vec3
): Vec3 | null {
  const circle = curve?.type === 'CIRCLE' ? curve.circle : undefined;
  if (!circle) {
    return null;
  }
  const radial: Vec3 = [
    point[0] - circle.center.x,
    point[1] - circle.center.y,
    point[2] - circle.center.z
  ];
  const axis: Vec3 = [circle.axis.x, circle.axis.y, circle.axis.z];
  const raw = cross(axis, radial);
  const length = Math.hypot(raw[0], raw[1], raw[2]);
  if (length <= 0) {
    return null;
  }
  const tangent: Vec3 = [raw[0] / length, raw[1] / length, raw[2] / length];
  // The axis is unoriented, so this is the tangent line; the polyline says
  // which way along it the edge is drawn.
  const oriented = dot(tangent, chord) >= 0 ? tangent : negate(tangent);
  return dot(oriented, chord) >= EXACT_TANGENT_AGREEMENT ? oriented : null;
}

/**
 * One edge reduced to what the walk needs: which vertex it meets at each end,
 * where that end is in space for the fallback, and which way it is heading
 * there.
 *
 * Tangents come from the exact circle where one is published, and otherwise
 * from the first and last segment that has any length. A polyline can repeat a
 * point — a closed edge repeats its first point to draw the seam — and a
 * zero-length segment has no direction to offer.
 */
interface EdgeEnds {
  topologyId: string;
  start: Vec3;
  end: Vec3;
  /** Direction of travel leaving `start`. */
  startTangent: Vec3;
  /** Direction of travel arriving at `end`. */
  endTangent: Vec3;
  /** The kernel's vertex at each end, when the payload publishes them. */
  startVertex?: number;
  endVertex?: number;
  /**
   * Runs from one vertex back to itself: a cylinder rim, a bore rim, a torus's
   * degenerate poles. Such an edge is always a run of one — see `indexEdges`.
   */
  closed: boolean;
}

function edgeEnds(edge: EdgeTopology, weld: number): EdgeEnds | null {
  const count = Math.floor(edge.points.length / 3);
  if (count < 2) {
    return null;
  }
  const start = pointAt(edge.points, 0);
  const end = pointAt(edge.points, count - 1);
  let startChord: Vec3 | null = null;
  for (let index = 1; index < count && !startChord; index += 1) {
    startChord = normalize(start, pointAt(edge.points, index));
  }
  let endChord: Vec3 | null = null;
  for (let index = count - 2; index >= 0 && !endChord; index -= 1) {
    endChord = normalize(pointAt(edge.points, index), end);
  }
  if (!startChord || !endChord) {
    return null;
  }
  const [startVertex, endVertex] = edge.vertexIds ?? [undefined, undefined];
  return {
    topologyId: edge.topologyId,
    start,
    end,
    startTangent:
      exactCircularTangent(edge.curve, start, startChord) ?? startChord,
    endTangent: exactCircularTangent(edge.curve, end, endChord) ?? endChord,
    startVertex,
    endVertex,
    closed:
      startVertex !== undefined && endVertex !== undefined
        ? startVertex === endVertex
        : distance(start, end) <= weld
  };
}

/** An end of the run so far: the vertex it stands at, however that is known. */
interface Joint {
  vertex?: number;
  position: Vec3;
}

/** How the walk is traversing an edge, and where that leaves it. */
interface Step {
  edge: EdgeEnds;
  /** The vertex the walk arrives at after this edge. */
  joint: Joint;
  /** Direction of travel on arrival, for the tangent test at that vertex. */
  heading: Vec3;
}

function stepForward(edge: EdgeEnds): Step {
  return {
    edge,
    joint: { vertex: edge.endVertex, position: edge.end },
    heading: edge.endTangent
  };
}

function stepBackward(edge: EdgeEnds): Step {
  return {
    edge,
    joint: { vertex: edge.startVertex, position: edge.start },
    heading: negate(edge.startTangent)
  };
}

/**
 * Whether the walk standing at `joint` is standing at `end` of some candidate.
 *
 * Vertex identity wins wherever both sides publish it, and it is the whole
 * point: two solids that touch face to face — a linear pattern whose spacing
 * equals its extent — never share a vertex id even where their edges are
 * exactly coincident, so a run cannot walk from one body into the other.
 * Positions only decide it when one side has nothing to compare.
 */
function endsMeet(joint: Joint, end: Joint, weld: number): boolean {
  if (joint.vertex !== undefined && end.vertex !== undefined) {
    return joint.vertex === end.vertex;
  }
  return distance(joint.position, end.position) <= weld;
}

/**
 * Everything the walk indexed, arranged so a vertex lookup does not scan the
 * body.
 *
 * Closed edges are absent from all three: an edge that leaves a vertex and
 * returns to it is already the whole loop, and the payload cannot say which
 * way it leaves — a closed edge's polyline starts wherever the sampler chose,
 * a quarter turn from its own vertex on a cylinder rim, so its end chords are
 * not directions at the vertex at all. It is a run of one, entered only as a
 * seed.
 */
interface Incidence {
  byVertex: Map<number, EdgeEnds[]>;
  /** Edges with no `vertexIds`, reachable only by welding positions. */
  unkeyed: EdgeEnds[];
  open: EdgeEnds[];
}

function indexEdges(ends: EdgeEnds[]): Incidence {
  const byVertex = new Map<number, EdgeEnds[]>();
  const unkeyed: EdgeEnds[] = [];
  const open: EdgeEnds[] = [];
  for (const entry of ends) {
    if (entry.closed) {
      continue;
    }
    open.push(entry);
    if (entry.startVertex === undefined || entry.endVertex === undefined) {
      unkeyed.push(entry);
      continue;
    }
    for (const vertex of new Set([entry.startVertex, entry.endVertex])) {
      const bucket = byVertex.get(vertex);
      if (bucket) {
        bucket.push(entry);
      } else {
        byVertex.set(vertex, [entry]);
      }
    }
  }
  return { byVertex, unkeyed, open };
}

/**
 * The edges that could continue a run at `joint`.
 *
 * A joint that knows its vertex takes the edges naming that vertex, plus every
 * edge that publishes no vertex at all — those can still only be reached by
 * position, and a payload that mixes the two is exactly the half-migrated
 * `derived` record the fallback exists for.
 */
function candidateEdges(joint: Joint, index: Incidence): EdgeEnds[] {
  if (joint.vertex === undefined) {
    return index.open;
  }
  const keyed = index.byVertex.get(joint.vertex) ?? [];
  return index.unkeyed.length === 0 ? keyed : [...keyed, ...index.unkeyed];
}

/**
 * The edge that continues smoothly from `step`, or null at a sharp corner or
 * a dead end.
 *
 * Where several edges meet the vertex — the usual case, since a rim edge and
 * the wall edge below it share a corner — the straightest continuation wins.
 * That is a real fork rather than an error: the user asked for the smooth
 * run, and only one branch of it is smooth.
 */
function continuation(
  step: Step,
  index: Incidence,
  visited: Set<string>,
  weld: number,
  minDot: number
): Step | null {
  let best: Step | null = null;
  let bestDot = minDot;
  for (const candidate of candidateEdges(step.joint, index)) {
    if (visited.has(candidate.topologyId)) {
      continue;
    }
    // Meeting at the vertex by either end; traversing an edge backward is
    // ordinary, since edge direction is the kernel's choice, not the rim's.
    // `leaving` is the direction of travel out of the vertex either way.
    const joins: { step: Step; leaving: Vec3 }[] = [];
    if (
      endsMeet(
        step.joint,
        { vertex: candidate.startVertex, position: candidate.start },
        weld
      )
    ) {
      joins.push({ step: stepForward(candidate), leaving: candidate.startTangent });
    }
    if (
      endsMeet(
        step.joint,
        { vertex: candidate.endVertex, position: candidate.end },
        weld
      )
    ) {
      joins.push({
        step: stepBackward(candidate),
        leaving: negate(candidate.endTangent)
      });
    }
    for (const join of joins) {
      const alignment = dot(step.heading, join.leaving);
      if (alignment > bestDot) {
        bestDot = alignment;
        best = join.step;
      }
    }
  }
  return best;
}

/**
 * The distance scale of the edges supplied, for the fallback weld tolerance.
 *
 * The extent of every sampled point rather than of the edge ends alone, so an
 * arc contributes its whole sweep. Zero for a single point, which leaves the
 * weld tolerance at zero and welds only exactly coincident ends — the honest
 * answer when there is no scale to be relative to.
 */
function pointExtent(edges: EdgeTopology[]): number {
  const min: number[] = [Infinity, Infinity, Infinity];
  const max: number[] = [-Infinity, -Infinity, -Infinity];
  for (const edge of edges) {
    for (let index = 0; index < edge.points.length; index += 1) {
      const axis = index % 3;
      const value = edge.points[index]!;
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  }
  const spans = [0, 1, 2].map((axis) =>
    Number.isFinite(min[axis]!) && Number.isFinite(max[axis]!)
      ? max[axis]! - min[axis]!
      : 0
  );
  return Math.max(...spans);
}

/** One body's edges, indexed once for every walk that starts on them. */
interface RunIndex {
  /** The `weldTolerance` option this was built for. */
  requestedWeld: number | undefined;
  weld: number;
  /** The first walkable entry for each topology id, for finding the seed. */
  byId: Map<string, EdgeEnds>;
  /** Every non-seam edge, walkable or not. */
  visibleIds: Set<string>;
  incidence: Incidence;
  /**
   * How many visible edge ends meet at each kernel vertex. A closed edge
   * counts twice at its one vertex, like any edge that leaves and returns.
   */
  vertexDegree: Map<number, number>;
}

function buildRunIndex(
  edges: EdgeTopology[],
  weldTolerance: number | undefined
): RunIndex {
  const visibleEdges = edges.filter((edge) => edge.displayRole !== 'seam');
  // Zero unless something here has to be reached by position: a body whose
  // edges all name their vertices is walked without a length anywhere in it.
  const weld =
    weldTolerance ??
    (visibleEdges.some((edge) => edge.vertexIds === undefined)
      ? pointExtent(visibleEdges) * RELATIVE_WELD_TOLERANCE
      : 0);
  const ends = visibleEdges
    .map((edge) => edgeEnds(edge, weld))
    .filter((entry): entry is EdgeEnds => entry !== null);
  const byId = new Map<string, EdgeEnds>();
  for (const entry of ends) {
    if (!byId.has(entry.topologyId)) {
      byId.set(entry.topologyId, entry);
    }
  }
  const vertexDegree = new Map<number, number>();
  for (const edge of visibleEdges) {
    for (const vertex of edge.vertexIds ?? []) {
      vertexDegree.set(vertex, (vertexDegree.get(vertex) ?? 0) + 1);
    }
  }
  return {
    requestedWeld: weldTolerance,
    weld,
    byId,
    visibleIds: new Set(visibleEdges.map((edge) => edge.topologyId)),
    incidence: indexEdges(ends),
    vertexDegree
  };
}

/**
 * Each edge array's edges by topology id, built once: hover asks for the
 * whole curve under every newly hovered edge, inside the render frame, and
 * a map of a 100k-edge import rebuilt per hover cost milliseconds of it.
 * Like `runIndexes`, an array identifies its contents.
 */
const edgeMaps = new WeakMap<EdgeTopology[], Map<string, EdgeTopology>>();

function edgesById(edges: EdgeTopology[]): Map<string, EdgeTopology> {
  let byId = edgeMaps.get(edges);
  if (!byId) {
    byId = new Map();
    for (const edge of edges) {
      if (!byId.has(edge.topologyId)) byId.set(edge.topologyId, edge);
    }
    edgeMaps.set(edges, byId);
  }
  return byId;
}

/**
 * The last index built for each edge array. Hover walks the run under every
 * newly hovered edge, inside the render frame, and re-indexing a 20k-edge
 * import each time cost around 5 ms of it. A body's `topology.edges` is
 * replaced, never edited, when the body rebuilds, so the array identifies
 * its contents and a retired body's index goes with it.
 */
const runIndexes = new WeakMap<EdgeTopology[], RunIndex>();

function runIndexFor(
  edges: EdgeTopology[],
  weldTolerance: number | undefined
): RunIndex {
  let index = runIndexes.get(edges);
  if (!index || index.requestedWeld !== weldTolerance) {
    index = buildRunIndex(edges, weldTolerance);
    runIndexes.set(edges, index);
  }
  return index;
}

/**
 * Every edge on the same smooth run as `seedTopologyId`, in order along the
 * run, with the seed included.
 *
 * Returns just the seed when nothing continues from it — a lone edge is a run
 * of one, so callers need no separate empty case.
 *
 * `edges` must not be edited after the first call: the index built from it
 * is kept for as long as the array lives.
 */
export function edgeRunFrom(
  edges: EdgeTopology[],
  seedTopologyId: string,
  options: EdgeChainOptions = {}
): string[] {
  const minDot = Math.cos(
    ((options.tangentToleranceDeg ?? TANGENT_TOLERANCE_DEG) * Math.PI) / 180
  );
  const {
    weld,
    byId,
    visibleIds,
    incidence: index
  } = runIndexFor(edges, options.weldTolerance);
  const seed = byId.get(seedTopologyId);
  if (!seed) {
    return visibleIds.has(seedTopologyId) ? [seedTopologyId] : [];
  }
  if (seed.closed) {
    return [seed.topologyId];
  }

  const visited = new Set([seed.topologyId]);
  const forward: string[] = [];
  let step: Step | null = stepForward(seed);
  while (step) {
    step = continuation(step, index, visited, weld, minDot);
    if (step) {
      visited.add(step.edge.topologyId);
      forward.push(step.edge.topologyId);
    }
  }
  const backward: string[] = [];
  step = stepBackward(seed);
  while (step) {
    step = continuation(step, index, visited, weld, minDot);
    if (step) {
      visited.add(step.edge.topologyId);
      backward.push(step.edge.topologyId);
    }
  }
  // Ordered along the run so a caller can draw or measure it in sequence.
  return [...backward.reverse(), seed.topologyId, ...forward];
}

/**
 * The run from `seedTopologyId` as selections, carrying every identity an
 * edge publishes: `topologyId` for this build, `hash` for persistence, and
 * the v5 `reference` where the kernel proved one.
 *
 * The reference is not optional politeness. A closed edge's ADR-011 hash
 * embeds its circumference, so a hash-only modifier fails closed on the
 * first upstream parameter edit — and the create form persists references
 * only when every selected edge has one, so a single edge dropped here
 * silently downgrades the whole modifier to the fail-closed legacy path.
 */
export function edgeRunSelections(
  edges: EdgeTopology[],
  seedTopologyId: string,
  bodyId: BodyId,
  options: EdgeChainOptions = {}
): TopologySelection[] {
  const byId = new Map(edges.map((edge) => [edge.topologyId, edge]));
  return edgeRunFrom(edges, seedTopologyId, options).map((topologyId) => {
    const edge = byId.get(topologyId);
    return {
      bodyId,
      kind: 'edge' as const,
      topologyId,
      hash: edge?.hash,
      ...(edge?.reference ? { reference: edge.reference } : {})
    };
  });
}

/**
 * How far, relative to the radius, two edges' circles may differ and still be
 * the same circle — and how far a sampled point may sit off it.
 *
 * Display polylines are evaluated on the exact curve, so a true circle's
 * samples agree to ~1e-12; a STEP exporter's B-spline stand-in for one is
 * typically within 1e-6. 1e-4 admits both and nothing that is visibly a
 * different curve.
 */
const SAME_CIRCLE_TOLERANCE = 1e-4;

/** Fraction of the circumference the pieces may fall short by and still close. */
const CLOSED_LOOP_TOLERANCE = 0.01;

interface Circle {
  center: Vec3;
  /** Unit normal of the circle's plane; unoriented. */
  axis: Vec3;
  radius: number;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scaled(v: Vec3, factor: number): Vec3 {
  return [v[0] * factor, v[1] * factor, v[2] * factor];
}

function lengthOf(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

/**
 * The circle through three points, or null when they are (nearly) collinear:
 * centre = a + (|u|²(v × w) + |v|²(w × u)) / 2|w|², with u = b − a,
 * v = c − a and w = u × v.
 */
function circumcircle(a: Vec3, b: Vec3, c: Vec3): Circle | null {
  const u = sub(b, a);
  const v = sub(c, a);
  const w = cross(u, v);
  const wLengthSq = dot(w, w);
  const scale = Math.max(dot(u, u), dot(v, v));
  if (scale <= 0 || wLengthSq <= scale * scale * 1e-12) {
    return null;
  }
  const offset = scaled(
    add(scaled(cross(v, w), dot(u, u)), scaled(cross(w, u), dot(v, v))),
    1 / (2 * wLengthSq)
  );
  return {
    center: add(a, offset),
    axis: scaled(w, 1 / Math.sqrt(wLengthSq)),
    radius: lengthOf(offset)
  };
}

/**
 * The circle an edge lies on: the kernel's exact record where it publishes
 * one, otherwise the circle through the polyline's ends and middle — but only
 * if every sampled point lies on it, so a spline that merely bends is never
 * taken for an arc.
 */
function edgeCircle(edge: EdgeTopology): Circle | null {
  const exact = edge.curve?.type === 'CIRCLE' ? edge.curve.circle : undefined;
  if (exact && exact.radius > 0) {
    return {
      center: [exact.center.x, exact.center.y, exact.center.z],
      axis: [exact.axis.x, exact.axis.y, exact.axis.z],
      radius: exact.radius
    };
  }
  const count = Math.floor(edge.points.length / 3);
  if (count < 3) {
    return null;
  }
  const fitted = circumcircle(
    pointAt(edge.points, 0),
    pointAt(edge.points, Math.floor(count / 2)),
    pointAt(edge.points, count - 1)
  );
  if (!fitted) {
    return null;
  }
  const tolerance = fitted.radius * SAME_CIRCLE_TOLERANCE;
  for (let index = 0; index < count; index += 1) {
    const offset = sub(pointAt(edge.points, index), fitted.center);
    const height = dot(offset, fitted.axis);
    if (
      Math.abs(height) > tolerance ||
      Math.abs(lengthOf(offset) - fitted.radius) > tolerance
    ) {
      return null;
    }
  }
  return fitted;
}

function sameCircle(a: Circle, b: Circle): boolean {
  const tolerance = Math.max(a.radius, b.radius) * SAME_CIRCLE_TOLERANCE;
  return (
    Math.abs(a.radius - b.radius) <= tolerance &&
    lengthOf(sub(a.center, b.center)) <= tolerance &&
    1 - Math.abs(dot(a.axis, b.axis)) <= SAME_CIRCLE_TOLERANCE
  );
}

function polylineLength(points: readonly number[]): number {
  let total = 0;
  for (let index = 3; index + 2 < points.length; index += 3) {
    total += Math.hypot(
      points[index]! - points[index - 3]!,
      points[index + 1]! - points[index - 2]!,
      points[index + 2]! - points[index - 1]!
    );
  }
  return total;
}

/**
 * The pieces of a whole circle that `seedTopologyId` is one arc of, in order
 * around it — or just the seed when it is not.
 *
 * Many STEP exporters split every circle into two half arcs (a periodic curve
 * needs a seam vertex somewhere), and some write the halves as B-splines. On
 * screen that is still one round rim, and clicking it lit and selected half a
 * ring; a fillet would have rounded half the lip. So a click takes the whole
 * circle — but only a circle: every piece must lie on the seed's circle and
 * the pieces must go all the way round. A filleted box rim, also a smooth run,
 * is not one curve and still needs the deliberate double click.
 */
export function closedCircleLoopFrom(
  edges: EdgeTopology[],
  seedTopologyId: string
): string[] {
  const byId = edgesById(edges);
  const seed = byId.get(seedTopologyId);
  const circle = seed ? edgeCircle(seed) : null;
  if (!seed || !circle) {
    return seed ? [seedTopologyId] : [];
  }
  const pieces = edgeRunFrom(edges, seedTopologyId).filter((topologyId) => {
    const candidate = byId.get(topologyId);
    const candidateCircle = candidate ? edgeCircle(candidate) : null;
    return candidateCircle !== null && sameCircle(circle, candidateCircle);
  });
  if (pieces.length < 2) {
    return [seedTopologyId];
  }
  const swept = pieces.reduce((total, topologyId) => {
    const piece = byId.get(topologyId)!;
    return total + (piece.length ?? polylineLength(piece.points));
  }, 0);
  const circumference = 2 * Math.PI * circle.radius;
  return Math.abs(swept - circumference) <=
    circumference * CLOSED_LOOP_TOLERANCE
    ? pieces
    : [seedTopologyId];
}

/** `closedCircleLoopFrom` as selections; see `edgeRunSelections`. */
export function closedCircleLoopSelections(
  edges: EdgeTopology[],
  seedTopologyId: string,
  bodyId: BodyId
): TopologySelection[] {
  const byId = new Map(edges.map((edge) => [edge.topologyId, edge]));
  return closedCircleLoopFrom(edges, seedTopologyId).map((topologyId) => {
    const edge = byId.get(topologyId);
    return {
      bodyId,
      kind: 'edge' as const,
      topologyId,
      hash: edge?.hash,
      ...(edge?.reference ? { reference: edge.reference } : {})
    };
  });
}

/**
 * The pieces of one curve that `seedTopologyId` was cut from, in order along
 * it — or just the seed when it was not cut.
 *
 * A periodic surface needs a seam, and wherever a curve crosses one the
 * kernel puts a vertex: the saddle where a branch pipe meets the main pipe
 * is split into halves at the main pipe's seam, and its seam is hidden, so on
 * screen it is one unbroken line of which a click took half. A vertex like
 * that is recognisable from topology alone: once seams are set aside, only
 * the curve's own two pieces meet there. Where a third visible edge meets —
 * any real corner of the part, or the vertical tangent edge at a slot's
 * end — the curve has genuinely ended, so a filleted rim still needs the
 * deliberate double click of `edgeRunFrom`. The two pieces must also continue
 * each other within `SPLIT_CURVE_TOLERANCE_DEG`.
 *
 * Only edges that publish `vertexIds` are joined; without them there is no
 * way to tell a split point from a corner.
 */
export function splitCurveFrom(
  edges: EdgeTopology[],
  seedTopologyId: string
): string[] {
  const minDot = Math.cos((SPLIT_CURVE_TOLERANCE_DEG * Math.PI) / 180);
  const { weld, byId, visibleIds, incidence, vertexDegree } = runIndexFor(
    edges,
    undefined
  );
  const seed = byId.get(seedTopologyId);
  if (!seed) {
    return visibleIds.has(seedTopologyId) ? [seedTopologyId] : [];
  }
  if (seed.closed) {
    return [seed.topologyId];
  }
  const splitAt = (joint: Joint) =>
    joint.vertex !== undefined && vertexDegree.get(joint.vertex) === 2;
  // Joined through kernel vertices only. An edge without `vertexIds` is
  // reachable only by position, which cannot tell a split point from another
  // solid's edge that merely starts there.
  const keyed: Incidence = { ...incidence, unkeyed: [] };
  const visited = new Set([seed.topologyId]);
  const walk = (first: Step): string[] => {
    const found: string[] = [];
    let step: Step | null = first;
    while (step && splitAt(step.joint)) {
      step = continuation(step, keyed, visited, weld, minDot);
      if (step) {
        visited.add(step.edge.topologyId);
        found.push(step.edge.topologyId);
      }
    }
    return found;
  };
  const forward = walk(stepForward(seed));
  const backward = walk(stepBackward(seed));
  return [...backward.reverse(), seed.topologyId, ...forward];
}

/**
 * Everything a single click on `seedTopologyId` picks: the whole circle when
 * it is one arc of a circle held in pieces (`closedCircleLoopFrom`), otherwise
 * the whole curve it was split from (`splitCurveFrom`), and otherwise the edge
 * alone. Hover lights the same set, so the highlight never promises more or
 * less than the click takes.
 */
export function wholeEdgeFrom(
  edges: EdgeTopology[],
  seedTopologyId: string
): string[] {
  const loop = closedCircleLoopFrom(edges, seedTopologyId);
  return loop.length > 1 ? loop : splitCurveFrom(edges, seedTopologyId);
}

/** `wholeEdgeFrom` as selections; see `edgeRunSelections`. */
export function wholeEdgeSelections(
  edges: EdgeTopology[],
  seedTopologyId: string,
  bodyId: BodyId
): TopologySelection[] {
  const byId = edgesById(edges);
  return wholeEdgeFrom(edges, seedTopologyId).map((topologyId) => {
    const edge = byId.get(topologyId);
    return {
      bodyId,
      kind: 'edge' as const,
      topologyId,
      hash: edge?.hash,
      ...(edge?.reference ? { reference: edge.reference } : {})
    };
  });
}
