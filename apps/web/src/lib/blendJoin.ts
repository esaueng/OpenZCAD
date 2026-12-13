import { findFeature } from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  type BodyId,
  type EdgeTopology,
  type EdgeTopologyReferenceV5,
  type FeatureNode,
  type ParamValue,
  type ProjectDocument,
  type TopologySelection,
  type Vector3
} from '@openzcad/shared';
import { blendInputPredecessor } from './inPlace/blendEdgeRemap';

/** A body as far as joining needs it: its published edges. */
interface JoinBody {
  topology?: {
    edges: readonly EdgeTopology[];
  };
}

/**
 * A new fillet (or chamfer) whose edges touch the blend that made their body,
 * folded into that blend instead: its feature and the stored edge set it
 * builds with the new edges added.
 */
export interface BlendJoin {
  feature: FeatureNode;
  /** The body the blend rounds, which its stored edges name. */
  targetBodyId: BodyId;
  /** The blend's own stored size (radius or distance). */
  size: ParamValue;
  edgeHashes: number[];
  /** Present only when every edge in the set carries a reference. */
  edgeReferences?: EdgeTopologyReferenceV5[];
  /** How many of `edgeHashes` the new picks added. */
  added: number;
}

/** Radians: arcs on the same circle are compared by angle, not chord. */
const ANGLE_TOLERANCE = 1e-6;
/** mm: two circles are the same circle within this. */
const CIRCLE_TOLERANCE = 1e-6;

const sub = (a: Vector3, b: Vector3): Vector3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vector3, b: Vector3): Vector3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
});
const norm = (a: Vector3) => Math.hypot(a.x, a.y, a.z);

function samePlaneCircle(a: EdgeTopology, b: EdgeTopology): boolean {
  const ca = a.curve?.circle;
  const cb = b.curve?.circle;
  if (!ca || !cb) return false;
  return (
    Math.abs(ca.radius - cb.radius) <= CIRCLE_TOLERANCE &&
    norm(sub(ca.center, cb.center)) <= CIRCLE_TOLERANCE &&
    norm(cross(ca.axis, cb.axis)) <= 1e-9
  );
}

/** Each sample's angle about the circle, unwrapped along the polyline. */
function arcAngles(edge: EdgeTopology): number[] | null {
  const circle = edge.curve?.circle;
  const points = edge.points;
  if (!circle || points.length < 6) return null;
  const axis = circle.axis;
  const first = sub(
    { x: points[0]!, y: points[1]!, z: points[2]! },
    circle.center
  );
  const u = first;
  const uLength = norm(u);
  if (uLength === 0) return null;
  const e1 = { x: u.x / uLength, y: u.y / uLength, z: u.z / uLength };
  const e2 = cross(axis, e1);
  const angles: number[] = [];
  let previous = 0;
  for (let index = 0; index < points.length; index += 3) {
    const p = sub(
      { x: points[index]!, y: points[index + 1]!, z: points[index + 2]! },
      circle.center
    );
    let angle = Math.atan2(dot(p, e2), dot(p, e1));
    while (angle - previous > Math.PI) angle -= 2 * Math.PI;
    while (angle - previous < -Math.PI) angle += 2 * Math.PI;
    angles.push(angle);
    previous = angle;
  }
  return angles;
}

/**
 * The one input arc a blend's result arc was cut from: the arc on the same
 * circle whose angular span holds the clicked arc's ends and middle. Null
 * when none does, and when more than one does, rather than guessing.
 */
export function blendInputArcPredecessor(
  clicked: EdgeTopology,
  input: readonly EdgeTopology[]
): EdgeTopology | null {
  if (clicked.curve?.type !== 'CIRCLE' || !clicked.curve.circle) return null;
  const holders = input.filter((candidate) => {
    if (
      candidate.curve?.type !== 'CIRCLE' ||
      !samePlaneCircle(clicked, candidate)
    )
      return false;
    const span = arcAngles(candidate);
    if (!span) return false;
    // The clicked arc's samples, measured in the candidate's frame.
    const frame: EdgeTopology = {
      ...candidate,
      points: [...candidate.points.slice(0, 3), ...clicked.points]
    };
    const measured = arcAngles(frame);
    if (!measured) return false;
    const low = Math.min(span[0]!, span.at(-1)!) - ANGLE_TOLERANCE;
    const high = Math.max(span[0]!, span.at(-1)!) + ANGLE_TOLERANCE;
    const turn = 2 * Math.PI;
    const inside = (angle: number) =>
      [angle, angle - turn, angle + turn].some(
        (value) => value >= low && value <= high
      );
    const own = measured.slice(1);
    return (
      own.length >= 2 &&
      inside(own[0]!) &&
      inside(own.at(-1)!) &&
      inside(own[Math.floor(own.length / 2)]!)
    );
  });
  return holders.length === 1 ? holders[0]! : null;
}

/** Whether `feature` is a constant-size blend of `op`'s kind. */
function joinableBlend(feature: FeatureNode, op: 'fillet' | 'chamfer') {
  const data = feature.data;
  if (isFeatureSuppressed(feature)) return false;
  if (op === 'fillet') {
    return data.featureKind === 'fillet' && data.endRadius === undefined;
  }
  return (
    data.featureKind === 'chamfer' &&
    data.angleDeg === undefined &&
    data.distance2 === undefined
  );
}

/**
 * Whether new edges picked on a blend's result should join that blend.
 *
 * Two fillets that meet are not built one after the other: the second has to
 * end on the first one's band, and the kernel refuses that ("edges that end
 * on an existing fillet…"), whichever is made first. Built together, in one
 * feature, they meet in a blended corner. So a new fillet whose edges touch
 * the fillet that made their body becomes an edit of that fillet with the new
 * edges added, and a chamfer likewise for a chamfer.
 *
 * Joins only when every picked edge is on the blend's result body and can be
 * named on the blend's input (unchanged there, by fingerprint, or cut short
 * from exactly one input line or arc), and at least one of them meets an
 * edge the blend rounds there. Otherwise null, and the pick makes a new
 * feature as before.
 */
export function blendJoinFor(
  document: ProjectDocument,
  bodies: Partial<Record<BodyId, JoinBody | undefined>>,
  picks: readonly TopologySelection[],
  op: 'fillet' | 'chamfer'
): BlendJoin | null {
  const bodyId = picks[0]?.bodyId;
  if (!bodyId || picks.some((pick) => pick.bodyId !== bodyId)) return null;
  const node = Object.values(document.nodes).find(
    (candidate) => candidate.kind === 'body' && candidate.bodyId === bodyId
  );
  const featureId = node?.kind === 'body' ? node.featureId : undefined;
  const feature = featureId ? findFeature(document, featureId) : null;
  if (!feature || !joinableBlend(feature, op)) return null;
  const data = feature.data;
  if (data.featureKind !== 'fillet' && data.featureKind !== 'chamfer')
    return null;
  const result = bodies[bodyId]?.topology;
  const input = bodies[data.targetBodyId]?.topology;
  if (!result || !input) return null;

  const predecessorOf = (edge: EdgeTopology): EdgeTopology | null => {
    const same = input.edges.find((candidate) => candidate.hash === edge.hash);
    if (same) return same;
    const straight = blendInputPredecessor(
      { topologyId: edge.topologyId },
      [{ topology: result }],
      { topology: input }
    );
    if (straight === 'ambiguous') return null;
    return straight ?? blendInputArcPredecessor(edge, input.edges);
  };

  const clickedEdges: EdgeTopology[] = [];
  for (const pick of picks) {
    const edge = result.edges.find(
      (candidate) =>
        (pick.topologyId !== undefined &&
          candidate.topologyId === pick.topologyId) ||
        (pick.hash !== undefined && candidate.hash === pick.hash)
    );
    if (!edge) return null;
    clickedEdges.push(edge);
  }
  // Every pick must be an input edge, kept or cut short; an edge the blend
  // made has none, and is never joined.
  const mapped: EdgeTopology[] = [];
  for (const edge of clickedEdges) {
    const predecessor = predecessorOf(edge);
    if (!predecessor) return null;
    mapped.push(predecessor);
  }
  // It meets the blend when, on the body the blend rounds, it shares a vertex
  // with an edge the blend rounds. Read on the input, not the result: there
  // the blend has moved the meeting point onto its band, and sometimes past a
  // short new edge it made (a concave fillet extends the wall it rounds into).
  const blended = new Set(data.edgeHashes);
  const roundedVertices = new Set<number>();
  for (const edge of input.edges) {
    if (blended.has(edge.hash))
      edge.vertexIds?.forEach((vertex) => roundedVertices.add(vertex));
  }
  const touches = mapped.some((edge) =>
    edge.vertexIds?.some((vertex) => roundedVertices.has(vertex))
  );
  if (!touches) return null;

  const edgeHashes = [...data.edgeHashes];
  const references = data.edgeReferences ? [...data.edgeReferences] : null;
  let added = 0;
  for (const edge of mapped) {
    if (edgeHashes.includes(edge.hash)) continue;
    edgeHashes.push(edge.hash);
    references?.push(...(edge.reference ? [edge.reference] : []));
    added += 1;
  }
  if (added === 0) return null;
  return {
    feature,
    targetBodyId: data.targetBodyId,
    size: data.featureKind === 'fillet' ? data.radius : data.distance,
    edgeHashes,
    ...(references && references.length === edgeHashes.length
      ? { edgeReferences: references }
      : {}),
    added
  };
}
