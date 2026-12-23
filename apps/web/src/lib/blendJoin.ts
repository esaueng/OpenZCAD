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
import { resolveEdge } from './topologyResolution';

/** A body as far as joining needs it. */
type JoinBody = Parameters<typeof resolveEdge>[0];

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
    // The clicked arc's samples, measured in the candidate's frame and
    // unwrapped continuously along the clicked arc, so an arc that crosses
    // the candidate's missing sector leaves its range instead of wrapping
    // back into it sample by sample.
    const frame: EdgeTopology = {
      ...candidate,
      points: [...candidate.points.slice(0, 3), ...clicked.points]
    };
    const measured = arcAngles(frame);
    if (!measured || measured.length < 3) return false;
    const sweep = span.at(-1)!;
    if (Math.abs(sweep) <= ANGLE_TOLERANCE) return false;
    // Counted the way the candidate runs, from its start at zero.
    const direction = Math.sign(sweep);
    const reach = Math.abs(sweep);
    const turn = 2 * Math.PI;
    // A whole circle holds every arc of itself, across its sampling seam too.
    if (reach >= turn - ANGLE_TOLERANCE) return true;
    const own = measured.slice(1).map((angle) => angle * direction);
    const shift = turn * Math.floor((own[0]! + ANGLE_TOLERANCE) / turn);
    return own.every((angle) => {
      const value = angle - shift;
      return value >= -ANGLE_TOLERANCE && value <= reach + ANGLE_TOLERANCE;
    });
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
 * Joins only when:
 * - the blend is the last step that touches its body (nothing later in
 *   History names the body, so the edit cannot break a later feature or
 *   reach past a Move that reshaped it);
 * - every edge the blend rounds still resolves on its input;
 * - every picked edge is on the blend's result body and can be named on the
 *   blend's input (unchanged there, by fingerprint, or cut short from
 *   exactly one input line or arc);
 * - and at least one of them meets an edge the blend rounds there.
 * Otherwise null, and the pick makes a new feature as before.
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
  // Nothing else may name the body: a feature that uses its edges or faces
  // (a datum on an edge), a sketch on one of its faces or an edge projected
  // into a sketch is not re-judged by the blend's edit, and an in-place step
  // (a Move) leaves the picked edges where the blend's input does not have
  // them. The body exists only from this blend on, so anything naming it
  // comes later. Sketches keep their plane on the sketch and their linked
  // edges on its objects, not on the sketch's feature, so those are read too.
  const namesBody = Object.values(document.nodes).some((node) => {
    if (node.kind === 'feature') {
      return (
        node.featureId !== feature.featureId &&
        (node.bodyId === bodyId || JSON.stringify(node.data).includes(bodyId))
      );
    }
    if (node.kind === 'sketch') {
      return JSON.stringify(node).includes(bodyId);
    }
    if (node.kind === 'sketch-object') {
      // An unlinked copy keeps its source only as provenance; nothing reads
      // it in a rebuild, so it does not tie the sketch to the body.
      const { projection, ...rest } = node.data;
      return JSON.stringify({
        ...node,
        data: projection?.mode === 'unlinked' ? rest : node.data
      }).includes(bodyId);
    }
    return false;
  });
  if (namesBody) return null;
  const resultBody = bodies[bodyId];
  const inputBody = bodies[data.targetBodyId];
  const result = resultBody?.topology;
  const input = inputBody?.topology;
  if (!result || !input) return null;

  // The edges the blend rounds, as its build resolves them: by lineage name
  // first, then fingerprint, so an upstream edit that moved their hashes
  // still finds them.
  const named = data.edgeReferences?.length === data.edgeHashes.length;
  const rounded: EdgeTopology[] = [];
  for (const [index, hash] of data.edgeHashes.entries()) {
    const reference =
      data.edgeReferences?.find((entry) => entry.currentHash === hash) ??
      (named ? data.edgeReferences![index] : undefined);
    const found = resolveEdge(inputBody, {
      hash,
      ...(reference ? { reference } : {})
    });
    if (!found.ok) return null;
    rounded.push(found.entry);
  }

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
  const roundedVertices = new Set<number>();
  for (const edge of rounded) {
    edge.vertexIds?.forEach((vertex) => roundedVertices.add(vertex));
  }
  const touches = mapped.some((edge) =>
    edge.vertexIds?.some((vertex) => roundedVertices.has(vertex))
  );
  if (!touches) return null;

  const roundedHashes = new Set(rounded.map((edge) => edge.hash));
  const fresh = mapped.filter(
    (edge, index) =>
      !roundedHashes.has(edge.hash) &&
      mapped.findIndex((other) => other.hash === edge.hash) === index
  );
  if (fresh.length === 0) return null;
  // Stored by the fingerprints the edges have now: an upstream edit can move
  // a stored hash onto another edge (a square turned a quarter turn), and
  // storing the old one beside that edge's own would name it twice. Names go
  // with them when every edge has one, each as the edge publishes it now.
  const edges = [...rounded, ...fresh];
  const edgeHashes = edges.map((edge) => edge.hash);
  if (new Set(edgeHashes).size !== edgeHashes.length) return null;
  const edgeReferences = edges.map((edge) => edge.reference);
  const keepNames =
    named && edgeReferences.every((reference) => reference !== undefined);
  return {
    feature,
    targetBodyId: data.targetBodyId,
    size: data.featureKind === 'fillet' ? data.radius : data.distance,
    edgeHashes,
    ...(keepNames ? { edgeReferences: edgeReferences } : {}),
    added: fresh.length
  };
}
