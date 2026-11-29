/**
 * Carries a hash-only fillet or chamfer selection across an upstream
 * parameter edit.
 *
 * An edge pick that the lineage publisher could not name is stored as its
 * ADR-011 witness hash, and that hash is a fingerprint of the edge's
 * geometry: its endpoints, its length. Resizing a Box that a later Chamfer
 * breaks moves those edges, so the hash no longer matches anything and the
 * Chamfer refuses with "A selected edge no longer exists" — although every
 * selected edge is still there, on the same faces, only longer or shifted.
 *
 * What survives such an edit is the structure, read in a frame that the edit
 * did not move. Each successful resolution labels the input solid's faces and
 * edges by surface and curve type, a plane's outward normal, a cylinder's
 * axis and a straight edge's direction, refined over face/edge incidence a
 * fixed number of rounds. It records, for that input:
 *
 * - the label of every edge, keyed by the edge's own witness hash;
 * - the label of every selected edge, keyed by its stored hash;
 * - the offsets of the planes facing each direction.
 *
 * A later rebuild whose stored hash no longer resolves may take the edge with
 * the recorded label only when all of these hold:
 *
 * 1. The new input has exactly the same label layout, and exactly one edge
 *    carries the label. A symmetric twin fails closed.
 * 2. The frame is fixed. At least one edge that is not being carried still
 *    resolves by its own hash, and every edge that resolves by its own hash
 *    (selected or not) keeps its recorded label. A resize keeps the fixed
 *    side or a cylinder rim where it was; a rotation or mirror moves every
 *    such anchor, or turns it so that its neighbours read differently.
 * 3. The edit stretched along a single line. Planes moved only along one
 *    normal direction (both senses allowed). Turning a 30 × 18 part 90°
 *    about its own centre keeps a centred rim fixed, but it moves the x and
 *    y planes together, so it is refused.
 *
 * 4. The edit is a pure dimension edit (`exact-carry-edit-gate.ts`, an
 *    explicit allow-list). A rotation can satisfy 1–3: a rim keeps its hash
 *    under a turn about its own axis, and a turned off-centre boss can look
 *    exactly like a moved one. Only the edit tells them apart.
 * 5. Each carried edge's own hash names it alone, so storing that hash
 *    rebuilds the same edge.
 * 6. The carried edge comes from the same upstream features as the edge
 *    that was picked. 1–5 establish which edge plays the same ROLE in the
 *    finished solid, but two upstream features can trade that role: two
 *    bosses whose positions a parameter swaps leave the same layout, the
 *    same fixed anchors and the same plane offsets, and the role-matching
 *    edge is on the other boss. So each selected edge also records its
 *    provenance (see {@link edgeProvenance}): the identity the body's
 *    lineage publishes for each adjacent face, or, for an adjacent face it
 *    publishes none for, the identities of the named faces bordering it.
 *    The target must read exactly the same, and every face whose role is
 *    unique and named on both builds must keep its producer. An adjacent
 *    face with neither its own name nor a named neighbour is no evidence,
 *    and refuses.
 *
 * A rigid Move is the one other edit that may carry (#2274). When the only
 * upstream difference is the placement of one in-place Move
 * (`rigidMoveEditDelta`), the motion it applied is known exactly, so no
 * structural comparison is needed to say where an edge went. The carry then
 * requires, against the most recent record that admits that delta:
 *
 * a. The whole input moved with it. Every recorded edge, moved by the delta,
 *    matches exactly one edge of the new input by exact witness, no two
 *    recorded edges claim the same one, and the new input has no other
 *    edges. A later feature that combined the moved body with one that
 *    stayed fails this, since the edges that stayed do not follow the delta.
 * b. Each picked edge, moved by the delta, matches exactly one edge; none,
 *    or two, refuses. A pick whose stored hash still resolves must resolve
 *    to the edge the delta takes it to. That holds even when nothing needs
 *    carrying (`directPicksAcrossRigidMove`): a Move can bring another edge
 *    under the stored hash, and the pick then refuses rather than move.
 * c. 5 and 6 above: the target's own hash names it alone, and it reads as
 *    the picked edge did, from the same named faces.
 *
 * Anything else — no record for this input, a changed structure, a stored
 * hash that resolves to an edge whose label disagrees with the record —
 * refuses exactly as before. Every refusal names its
 * {@link CarryRefusalReason}, which travels as the `reference_missing`
 * refusal's `reason`.
 *
 * A carry is a proposal, never a silent build input. Only a build that asks
 * for one (`proposeCarry`: an edit's preview or validation) may carry, and
 * it reports the new hashes so the app writes them in the edit's own
 * revision. A plain build of a document never consults the records, so it
 * produces exactly what a fresh adapter does for that document; recording
 * on any build changes no output. Records are adapter state, cleared with
 * the adapter. A hash that still resolves is never overridden.
 */
import type { EdgeWitnessV1 } from '@openzcad/shared';
import type { RemusKernel } from './remus-runtime';
import { faceWitnessOf } from './exact-witnesses';
import {
  onlyDimensionEdits,
  rigidMoveEditDelta,
  sameUpstream,
  type UpstreamSnapshot
} from './exact-carry-edit-gate';
import { transformRemusWitness } from './remus-lineage';
import { topologyWitnessesNearlyEqual } from './topology-lineage';

/** Refinement rounds: enough to separate a part's sides by what they meet. */
const ROUNDS = 6;
/** Layouts per feature: a drag can pass through a different topology. */
const LAYOUTS_PER_FEATURE = 4;
const FEATURES = 512;
/** Plane offsets compare at 1 µm; finer noise reads as a move and refuses. */
const OFFSET_QUANTUM = 1e-3;
/** Distinct tokens for offsets that could not be measured. */
let unmeasured = 0;

/** One edge of the input solid, measured once by the resolver. */
export interface LayoutEdge {
  handle: number;
  witness: EdgeWitnessV1;
  /** The edge's own ADR-011 witness hash. */
  hash: number;
}

/**
 * Why a carry was refused. Each is a `reason` of the `reference_missing`
 * refusal the build raises, so the card and analytics can branch on it.
 *
 * - `carry_no_record`: no earlier build of this input structure (or of the
 *   features before it) was recorded, so there is nothing to carry from.
 * - `carry_not_dimension_edit`: the edit was not a pure dimension edit.
 * - `carry_label_changed`: a selected edge that still resolves by its own
 *   hash now plays a different role.
 * - `carry_ambiguous`: the picked edge's role is shared by several edges,
 *   before or after the edit, so no one edge can be named.
 * - `carry_hash_not_unique`: the target's own hash names more than it.
 * - `carry_frame_moved`: no fixed anchor, or an anchor changed role.
 * - `carry_multi_axis`: planes moved along more than one line.
 * - `carry_provenance_unavailable`: the lineage gives no evidence of which
 *   upstream feature the picked or target edge comes from.
 * - `carry_provenance_changed`: the edge in the picked edge's role comes
 *   from a different upstream feature than the one picked, or a named face
 *   changed producer.
 * - `carry_rigid_mismatch`: the edit was a rigid Move, but the input did not
 *   follow it as a whole: a recorded edge has no image, or a stored hash
 *   that still resolves names an edge the Move did not take it to.
 */
export type CarryRefusalReason =
  | 'carry_no_record'
  | 'carry_not_dimension_edit'
  | 'carry_label_changed'
  | 'carry_ambiguous'
  | 'carry_hash_not_unique'
  | 'carry_frame_moved'
  | 'carry_multi_axis'
  | 'carry_provenance_unavailable'
  | 'carry_provenance_changed'
  | 'carry_rigid_mismatch';

export type CarryResult =
  | { carried: Map<number, number>; refused?: undefined }
  | { carried?: undefined; refused: CarryRefusalReason };

/**
 * The published lineage identity of a face (producing feature and lineage
 * name), or undefined when the body names none for it.
 */
export type FaceIdentity = (face: number) => string | undefined;

/** The input solid's structure, independent of where anything sits. */
export interface EdgeTopologyLayout {
  signature: string;
  /** Final structural label per edge handle. */
  labels: Map<number, string>;
  /** How many edges carry each label. */
  counts: Map<string, number>;
  /** Final structural label per face handle. */
  faceLabels: Map<number, string>;
  /** How many faces carry each label. */
  faceCounts: Map<string, number>;
  /** Faces bounded by each edge, and edges bounding each face. */
  facesOfEdge: Map<number, number[]>;
  edgesOfFace: Map<number, number[]>;
  /** Oriented plane normal → sorted, quantised plane offsets. */
  planes: Map<string, string>;
}

export interface SelectionRecord {
  /** Witness hash → label, for every edge whose hash is unique. */
  edgeLabels: Map<number, string>;
  /** Stored selection hash → label, for selected edges with unique labels. */
  selected: Map<number, string>;
  /**
   * Stored selection hash → {@link edgeProvenance}, for selected edges whose
   * adjacent faces the lineage gives evidence for.
   */
  provenance: Map<number, string>;
  /** Face label → published identity, for named faces with unique labels. */
  faceIdentities: Map<string, string>;
  planes: Map<string, string>;
  /** Cheap identity of the input: its sorted edge witness hashes. */
  hashSet: string;
  /** The selection the record was made for. */
  selection: string;
  /** The features up to the modifier on the build that recorded this. */
  upstream: UpstreamSnapshot;
  /**
   * Every edge's witness on that build, and which of them each stored hash
   * resolved to there, for a rigid Move's carry (#2274). Absent on a record
   * restored from a session saved before it was kept, which a rigid carry
   * then refuses.
   */
  witnesses?: { edges: EdgeWitnessV1[]; picked: Map<number, number> };
}

/** {@link EdgeSelectionMemory.exportProject}: key, layouts, latest layout. */
export type EdgeSelectionMemoryState = [
  key: string,
  layouts: [signature: string, record: SelectionRecord][],
  latest: string | null
][];

/**
 * Per-adapter memory of hash-only selections, keyed by project and feature.
 * Bounded, and cleared when the adapter is disposed, so a fresh adapter (a
 * reload) starts with nothing to carry from.
 */
export class EdgeSelectionMemory {
  private readonly records = new Map<string, Map<string, SelectionRecord>>();
  /** Signature of the most recent record per key. */
  private readonly latest = new Map<string, string>();

  get size(): number {
    return this.records.size;
  }

  clear(): void {
    this.records.clear();
    this.latest.clear();
  }

  forget(key: string): void {
    this.records.delete(key);
    this.latest.delete(key);
  }

  lookup(key: string, signature: string): SelectionRecord | undefined {
    return this.records.get(key)?.get(signature);
  }

  /** Every layout recorded for one feature, oldest first. */
  recordsFor(key: string): SelectionRecord[] {
    return [...(this.records.get(key)?.values() ?? [])];
  }

  latestRecord(key: string): SelectionRecord | undefined {
    const signature = this.latest.get(key);
    return signature === undefined
      ? undefined
      : this.records.get(key)?.get(signature);
  }

  /**
   * One project's records, oldest first, for a persisted history session
   * (`exact-session-snapshot.ts`): a reopened session that restores instead
   * of replaying would otherwise start with nothing to carry from, unlike a
   * replay that resolves each selection again.
   */
  exportProject(projectId: string): EdgeSelectionMemoryState {
    const prefix = edgeSelectionKey(projectId, '');
    const state: EdgeSelectionMemoryState = [];
    for (const [key, byLayout] of this.records) {
      if (!key.startsWith(prefix)) continue;
      state.push([key, [...byLayout], this.latest.get(key) ?? null]);
    }
    return state;
  }

  /** Re-records an exported project's selections, keeping the bounds. */
  importProject(projectId: string, state: EdgeSelectionMemoryState): void {
    const prefix = edgeSelectionKey(projectId, '');
    for (const [key, layouts, latest] of state) {
      if (!key.startsWith(prefix)) continue;
      for (const [signature, record] of layouts)
        this.store(key, signature, record);
      if (latest !== null && this.records.get(key)?.has(latest))
        this.latest.set(key, latest);
    }
  }

  store(key: string, signature: string, record: SelectionRecord): void {
    const byLayout =
      this.records.get(key) ?? new Map<string, SelectionRecord>();
    byLayout.delete(signature);
    byLayout.set(signature, record);
    while (byLayout.size > LAYOUTS_PER_FEATURE) {
      byLayout.delete(byLayout.keys().next().value!);
    }
    this.records.delete(key);
    this.records.set(key, byLayout);
    this.latest.set(key, signature);
    while (this.records.size > FEATURES) {
      const oldest = this.records.keys().next().value!;
      this.forget(oldest);
    }
  }
}

export function edgeSelectionKey(projectId: string, featureId: string): string {
  return `${projectId}\u0000${featureId}`;
}

/** 53-bit string hash (cyrb53); labels are compared, never decoded. */
function digest(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * A direction as text, rounded to 1e-3. An unoriented direction (a line, an
 * axis) takes the sign that makes its leading non-zero *rounded* component
 * positive, so near-axis noise can never pick a different sign than the one
 * printed, and a mirror twin always reads the same way on every build.
 */
export function direction(
  vector: readonly number[],
  oriented: boolean
): string | null {
  const length = Math.hypot(...vector);
  if (!(length > 0) || vector.some((value) => !Number.isFinite(value))) {
    return null;
  }
  const rounded = vector.map((component) => {
    const value = Math.round((component / length) * 1000) / 1000;
    return value === 0 ? 0 : value;
  });
  const lead = rounded.find((component) => component !== 0) ?? 1;
  const sign = !oriented && lead < 0 ? -1 : 1;
  return rounded
    .map((component) => {
      const value = sign * component;
      return (value === 0 ? 0 : value).toFixed(3);
    })
    .join(',');
}

/**
 * What a resize cannot change about an edge: a straight edge's direction,
 * a closed curve's axis. Other curves are held by their type and neighbours.
 */
export function edgeHeading(witness: EdgeWitnessV1): string {
  if (witness.closed) {
    return `${witness.curveType}@${witness.axis ? direction(witness.axis, false) : '-'}`;
  }
  if (witness.curveType.toUpperCase() !== 'LINE') return witness.curveType;
  const [start, end] = witness.endpoints;
  return `LINE:${direction(
    [end[0] - start[0], end[1] - start[1], end[2] - start[2]],
    false
  )}`;
}

interface FaceReading {
  label: string;
  /** Oriented normal and quantised offset, planes only. */
  plane?: { normal: string; offset: string };
}

function readFace(kernel: RemusKernel, face: number): FaceReading {
  const witness = faceWitnessOf(kernel, face);
  if (witness.surfaceType === 'plane') {
    try {
      const normal = Array.from(kernel.getFaceNormal(face)).slice(0, 3);
      const key = direction(normal, true);
      const centroid = witness.centroid;
      const offset =
        centroid && key !== null
          ? Math.round(
              (normal[0]! * centroid[0] +
                normal[1]! * centroid[1] +
                normal[2]! * centroid[2]) /
                Math.hypot(normal[0]!, normal[1]!, normal[2]!) /
                OFFSET_QUANTUM
            )
          : null;
      return {
        label: `plane:${key}`,
        ...(key !== null
          ? {
              plane: {
                normal: key,
                // An unmeasurable offset never compares equal to itself.
                offset:
                  offset === null
                    ? `?${(unmeasured += 1)}`
                    : String(offset || 0)
              }
            }
          : {})
      };
    } catch {
      return { label: 'plane' };
    }
  }
  if (witness.analytic.kind === 'cylinder') {
    return { label: `cylinder:${direction(witness.analytic.axis, false)}` };
  }
  return { label: witness.surfaceType };
}

/**
 * Labels the input solid. `edges` are the resolver's own measurements, so
 * no edge witness is read twice.
 */
export function edgeTopologyLayout(
  kernel: RemusKernel,
  solid: number,
  edges: readonly LayoutEdge[]
): EdgeTopologyLayout {
  const faces = Array.from(kernel.getSolidFaces(solid));
  const facesOfEdge = new Map<number, number[]>(
    edges.map((edge) => [edge.handle, []])
  );
  const edgesOfFace = new Map<number, number[]>();
  for (const face of faces) {
    const bounding = [...new Set(kernel.getFaceEdges(face))];
    edgesOfFace.set(face, bounding);
    for (const edge of bounding) facesOfEdge.get(edge)?.push(face);
  }
  const readings = new Map(faces.map((face) => [face, readFace(kernel, face)]));
  const planeOffsets = new Map<string, string[]>();
  for (const { plane } of readings.values()) {
    if (!plane) continue;
    const offsets = planeOffsets.get(plane.normal) ?? [];
    offsets.push(plane.offset);
    planeOffsets.set(plane.normal, offsets);
  }
  let faceLabels = new Map(
    faces.map((face) => [face, readings.get(face)!.label])
  );
  let edgeLabels = new Map(
    edges.map((edge) => [edge.handle, edgeHeading(edge.witness)])
  );
  for (let round = 0; round < ROUNDS; round += 1) {
    const nextFaces = new Map<number, string>();
    for (const face of faces) {
      const around = (edgesOfFace.get(face) ?? [])
        .map((edge) => edgeLabels.get(edge) ?? '?')
        .sort();
      nextFaces.set(
        face,
        digest(`${faceLabels.get(face)}|${around.join(',')}`)
      );
    }
    const nextEdges = new Map<number, string>();
    for (const { handle } of edges) {
      const around = (facesOfEdge.get(handle) ?? [])
        .map((face) => faceLabels.get(face)!)
        .sort();
      nextEdges.set(
        handle,
        digest(`${edgeLabels.get(handle)}|${around.join(',')}`)
      );
    }
    faceLabels = nextFaces;
    edgeLabels = nextEdges;
  }
  const counts = new Map<string, number>();
  for (const label of edgeLabels.values()) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const faceCounts = new Map<string, number>();
  for (const label of faceLabels.values()) {
    faceCounts.set(label, (faceCounts.get(label) ?? 0) + 1);
  }
  return {
    signature: digest(
      `${[...faceLabels.values()].sort().join(',')}|${[...edgeLabels.values()]
        .sort()
        .join(',')}`
    ),
    labels: edgeLabels,
    counts,
    faceLabels,
    faceCounts,
    facesOfEdge,
    edgesOfFace,
    planes: new Map(
      [...planeOffsets].map(([normal, offsets]) => [
        normal,
        offsets.sort().join(',')
      ])
    )
  };
}

/**
 * Which upstream features an edge comes from, as far as the body's lineage
 * says: one token per adjacent face, sorted. A named face reads as its own
 * identity. A face the lineage names nothing for (a fused or trimmed face,
 * a side the publisher could not tell apart) reads as the identities of the
 * named faces it shares an edge with: a boss's unnamed cap reads as the
 * boss's named sides, which another boss's cap in the same role does not.
 * Null when an adjacent face has neither, so there is no evidence to compare.
 */
export function edgeProvenance(
  layout: EdgeTopologyLayout,
  edge: number,
  identity: FaceIdentity
): string | null {
  const faces = [...new Set(layout.facesOfEdge.get(edge) ?? [])];
  if (faces.length === 0) return null;
  const tokens: string[] = [];
  for (const face of faces) {
    const own = identity(face);
    if (own !== undefined) {
      tokens.push(`=${own}`);
      continue;
    }
    const around = new Set<string>();
    for (const bounding of layout.edgesOfFace.get(face) ?? []) {
      for (const neighbour of layout.facesOfEdge.get(bounding) ?? []) {
        if (neighbour === face) continue;
        const named = identity(neighbour);
        if (named !== undefined) around.add(named);
      }
    }
    if (around.size === 0) return null;
    tokens.push(`~${[...around].sort().join('\u0002')}`);
  }
  return tokens.sort().join('\u0001');
}

/** Face label → identity, for the named faces whose label is unique. */
function uniqueFaceIdentities(
  layout: EdgeTopologyLayout,
  identity: FaceIdentity
): Map<string, string> {
  const identities = new Map<string, string>();
  for (const [face, label] of layout.faceLabels) {
    if (layout.faceCounts.get(label) !== 1) continue;
    const named = identity(face);
    if (named !== undefined) identities.set(label, named);
  }
  return identities;
}

function hashSetOf(edges: readonly LayoutEdge[]): string {
  return edges
    .map((edge) => edge.hash)
    .sort((left, right) => left - right)
    .join(',');
}

function selectionOf(requested: readonly number[]): string {
  return [...requested].sort((left, right) => left - right).join(',');
}

/** Witness hash → handle for every hash exactly one edge carries. */
function uniqueHashes(edges: readonly LayoutEdge[]): Map<number, number> {
  const seen = new Map<number, number | null>();
  for (const { hash, handle } of edges) {
    seen.set(hash, seen.has(hash) ? null : handle);
  }
  const unique = new Map<number, number>();
  for (const [hash, handle] of seen) {
    if (handle !== null) unique.set(hash, handle);
  }
  return unique;
}

/**
 * Remember a selection that resolved by its stored hashes alone.
 *
 * Skips the layout when the input is the one already recorded for this exact
 * selection (a drag downstream, a repeated sync), so a steady document pays
 * one sorted hash list per resolution and no refinement.
 *
 * A stored hash that resolves directly to an edge whose label disagrees with
 * the record for the same structure means the record cannot be trusted to
 * name that edge; the feature's records are dropped, so any later carry
 * fails closed until a consistent build records again.
 */
export function rememberEdgeSelection(
  memory: EdgeSelectionMemory,
  key: string,
  kernel: RemusKernel,
  solid: number,
  edges: readonly LayoutEdge[],
  selected: readonly { storedHash: number; handle: number }[],
  upstream: () => UpstreamSnapshot | null,
  identity: FaceIdentity,
  layout?: EdgeTopologyLayout
): void {
  const hashSet = hashSetOf(edges);
  const selection = selectionOf(selected.map((entry) => entry.storedHash));
  const latest = memory.latestRecord(key);
  if (
    !layout &&
    latest &&
    latest.hashSet === hashSet &&
    latest.selection === selection
  ) {
    return;
  }
  const current = layout ?? edgeTopologyLayout(kernel, solid, edges);
  const previous = memory.lookup(key, current.signature);
  // Labels read directions, so a rigid Move turns them: after one (the build
  // a rigid carry made, #2274) a same-structure record may label the moved
  // pick differently without saying anything about whom it names.
  const turned = (record: SelectionRecord) => {
    const now = upstream();
    return now !== null && rigidMoveEditDelta(record.upstream, now) !== null;
  };
  if (previous && !turned(previous)) {
    for (const { storedHash, handle } of selected) {
      const recorded = previous.selected.get(storedHash);
      if (recorded !== undefined && recorded !== current.labels.get(handle)) {
        memory.forget(key);
        return;
      }
    }
  }
  // A stored hash names geometry, not a feature: when another feature's
  // edge comes to sit exactly where the pick was (two bosses swapped at the
  // same height), the hash resolves to it directly. Recording that would
  // replace the pick's provenance with the other feature's and let a later
  // edit carry onward from there, so a pick that reads as a different
  // feature than any earlier record drops the records instead.
  const earlier = memory.recordsFor(key);
  for (const { storedHash, handle } of selected) {
    const origin = edgeProvenance(current, handle, identity);
    if (origin === null) continue;
    for (const record of earlier) {
      const recorded = record.provenance.get(storedHash);
      if (recorded !== undefined && recorded !== origin) {
        memory.forget(key);
        return;
      }
    }
  }
  const edgeLabels = new Map<number, string>();
  for (const [hash, handle] of uniqueHashes(edges)) {
    edgeLabels.set(hash, current.labels.get(handle)!);
  }
  const selectedLabels = new Map<number, string>();
  const provenance = new Map<number, string>();
  for (const { storedHash, handle } of selected) {
    const label = current.labels.get(handle);
    // A label two edges share cannot name one of them later.
    if (label === undefined || current.counts.get(label) !== 1) continue;
    selectedLabels.set(storedHash, label);
    const origin = edgeProvenance(current, handle, identity);
    if (origin !== null) provenance.set(storedHash, origin);
  }
  const snapshot = upstream();
  if (!snapshot) {
    memory.forget(key);
    return;
  }
  memory.store(key, current.signature, {
    edgeLabels,
    selected: selectedLabels,
    provenance,
    faceIdentities: uniqueFaceIdentities(current, identity),
    planes: current.planes,
    hashSet,
    selection,
    upstream: snapshot,
    witnesses: {
      edges: edges.map((edge) => edge.witness),
      picked: new Map(
        selected.map(({ storedHash, handle }) => [
          storedHash,
          edges.findIndex((edge) => edge.handle === handle)
        ])
      )
    }
  });
}

/**
 * The edges stored hashes named on an earlier build of this same input
 * structure, or the reason the carry is refused when anything fails to prove
 * each one in a fixed frame and from the same upstream features.
 *
 * `direct` holds the selected hashes that still resolve by themselves; each
 * must keep its recorded label. `missing` are the hashes to carry.
 */
export function carryEdgeSelection(
  memory: EdgeSelectionMemory,
  key: string,
  layout: EdgeTopologyLayout,
  edges: readonly LayoutEdge[],
  direct: readonly { storedHash: number; handle: number }[],
  missing: readonly number[],
  upstream: UpstreamSnapshot | null,
  identity: FaceIdentity
): CarryResult {
  const refuse = (reason: CarryRefusalReason): CarryResult => ({
    refused: reason
  });
  const record = memory.lookup(key, layout.signature);
  if (!upstream) return refuse('carry_no_record');
  // Only a dimension edit may be carried across: a turn or a mirror can
  // leave a solid no comparison tells from a resize (`exact-carry-edit-gate`).
  // A rigid Move is the exception, because its motion is known exactly.
  if (!record || !onlyDimensionEdits(record.upstream, upstream)) {
    return (
      carryAcrossRigidMove(
        memory,
        key,
        layout,
        edges,
        direct,
        missing,
        upstream,
        identity
      ) ?? refuse(record ? 'carry_not_dimension_edit' : 'carry_no_record')
    );
  }

  for (const { storedHash, handle } of direct) {
    const recorded = record.selected.get(storedHash);
    if (recorded !== undefined && recorded !== layout.labels.get(handle)) {
      return refuse('carry_label_changed');
    }
  }

  const carried = new Map<number, number>();
  for (const hash of missing) {
    const label = record.selected.get(hash);
    if (label === undefined || layout.counts.get(label) !== 1) {
      return refuse('carry_ambiguous');
    }
    let target: number | null = null;
    for (const [handle, candidate] of layout.labels) {
      if (candidate === label) target = handle;
    }
    if (target === null) return refuse('carry_ambiguous');
    carried.set(hash, target);
  }
  const targets = new Set(carried.values());
  // The carry is a proposal to store each target's own hash. That hash must
  // name exactly that edge, or the stored document would not rebuild it.
  const unique = uniqueHashes(edges);
  const ownHash = new Map(edges.map((edge) => [edge.handle, edge.hash]));
  for (const target of targets) {
    if (unique.get(ownHash.get(target)!) !== target) {
      return refuse('carry_hash_not_unique');
    }
  }

  // A fixed frame: an edge that kept its own hash keeps its label, and at
  // least one such edge is not one of the edges being carried.
  let anchors = 0;
  for (const [hash, handle] of unique) {
    const recorded = record.edgeLabels.get(hash);
    if (recorded === undefined) continue;
    if (recorded !== layout.labels.get(handle)) {
      return refuse('carry_frame_moved');
    }
    if (!targets.has(handle)) anchors += 1;
  }
  if (anchors === 0) return refuse('carry_frame_moved');

  // A stretch along one line: the planes that moved all face one way or
  // its opposite.
  const moved = new Set<string>();
  for (const normal of new Set([
    ...record.planes.keys(),
    ...layout.planes.keys()
  ])) {
    if (record.planes.get(normal) === layout.planes.get(normal)) continue;
    const line = direction(normal.split(',').map(Number), false);
    if (line === null) return refuse('carry_multi_axis');
    moved.add(line);
  }
  if (moved.size > 1) return refuse('carry_multi_axis');

  // The same upstream features: no named face in a unique role changed
  // producer, and each target reads as its picked edge did.
  for (const [label, named] of uniqueFaceIdentities(layout, identity)) {
    const recorded = record.faceIdentities.get(label);
    if (recorded !== undefined && recorded !== named) {
      return refuse('carry_provenance_changed');
    }
  }
  const provenance = provenanceRefusal(record, layout, carried, identity);
  return provenance ? refuse(provenance) : { carried };
}

/** Each carried edge reads as its picked edge did, from the same faces. */
function provenanceRefusal(
  record: SelectionRecord,
  layout: EdgeTopologyLayout,
  carried: ReadonlyMap<number, number>,
  identity: FaceIdentity
): CarryRefusalReason | null {
  for (const [hash, target] of carried) {
    const recorded = record.provenance.get(hash);
    const current = edgeProvenance(layout, target, identity);
    if (recorded === undefined || current === null) {
      return 'carry_provenance_unavailable';
    }
    if (recorded !== current) return 'carry_provenance_changed';
  }
  return null;
}

/**
 * The newest record of this feature that the current upstream differs from
 * only by a new placement of one Move, and that motion; null when none does.
 */
function rigidMoveRecord(
  memory: EdgeSelectionMemory,
  key: string,
  upstream: UpstreamSnapshot
): {
  record: SelectionRecord;
  witnesses: NonNullable<SelectionRecord['witnesses']>;
  matrix: number[];
} | null {
  for (const record of memory.recordsFor(key).reverse()) {
    // The current upstream already built and recorded: whatever Move edit
    // led here has been settled by that build, so there is none to follow.
    if (sameUpstream(record.upstream, upstream)) return null;
    if (!record.witnesses) continue;
    const delta = rigidMoveEditDelta(record.upstream, upstream);
    if (delta) {
      return { record, witnesses: record.witnesses, matrix: Array.from(delta) };
    }
  }
  return null;
}

/**
 * The carry across a rigid Move (conditions a–c in the module comment), or
 * null when no record of this feature admits one, so the caller refuses as
 * it did before.
 */
function carryAcrossRigidMove(
  memory: EdgeSelectionMemory,
  key: string,
  layout: EdgeTopologyLayout,
  edges: readonly LayoutEdge[],
  direct: readonly { storedHash: number; handle: number }[],
  missing: readonly number[],
  upstream: UpstreamSnapshot,
  identity: FaceIdentity
): CarryResult | null {
  const found = rigidMoveRecord(memory, key, upstream);
  if (!found) return null;
  const { record, witnesses: recorded, matrix } = found;
  const refusal = ((): CarryRefusalReason | Map<number, number> => {
    const moved = rigidEdgeImages(recorded.edges, edges, matrix);
    if (moved.refused !== undefined) return moved.refused;
    // The recorded edge a stored hash resolved to on the recording build.
    // That build may itself have carried it, so its own hash need not be
    // this one.
    const imageOf = (hash: number) => {
      const index = recorded.picked.get(hash) ?? -1;
      return index < 0 ? undefined : moved.images[index];
    };
    for (const { storedHash, handle } of direct) {
      const image = imageOf(storedHash);
      if (image === undefined) return 'carry_ambiguous';
      if (image !== handle) return 'carry_rigid_mismatch';
    }
    const carried = new Map<number, number>();
    for (const hash of missing) {
      const image = imageOf(hash);
      if (image === undefined) return 'carry_ambiguous';
      carried.set(hash, image);
    }
    // The carry is a proposal to store each target's own hash, which must
    // name exactly that edge.
    const unique = uniqueHashes(edges);
    const ownHash = new Map(edges.map((edge) => [edge.handle, edge.hash]));
    for (const target of carried.values()) {
      if (unique.get(ownHash.get(target)!) !== target) {
        return 'carry_hash_not_unique';
      }
    }
    return provenanceRefusal(record, layout, carried, identity) ?? carried;
  })();
  return typeof refusal === 'string'
    ? { refused: refusal }
    : { carried: refusal };
}

/**
 * Whether hash-only picks that still resolve by their stored hash are still
 * the edges that were picked, after an edit that re-placed one Move
 * (#2274, review). A stored hash names a place, and a Move can bring a
 * different edge to it: turning a symmetric part 180° about its centre puts
 * the opposite edge exactly where the pick was, under the same hash, while
 * the picked edge goes elsewhere. Building there, or naming that edge from
 * the resolution, would move the pick.
 *
 * Against the newest record that admits the Move's motion, each such pick
 * must either be the one edge the motion took the picked edge to, or, where
 * the motion took the picked edge nowhere on this input (the Move moved
 * something else, such as a tool), not be where the motion took any other
 * recorded edge. Null when every pick passes, or when no record admits a
 * rigid Move; otherwise the refusal.
 */
export function directPicksAcrossRigidMove(
  memory: EdgeSelectionMemory,
  key: string,
  edges: readonly LayoutEdge[],
  direct: readonly { storedHash: number; handle: number }[],
  upstream: UpstreamSnapshot | null
): CarryRefusalReason | null {
  if (direct.length === 0 || !upstream) return null;
  const found = rigidMoveRecord(memory, key, upstream);
  if (!found) return null;
  const { witnesses, matrix } = found;
  const matches = recordedEdgeMatches(witnesses.edges, edges, matrix);
  if (!matches) return 'carry_rigid_mismatch';
  for (const { storedHash, handle } of direct) {
    const index = witnesses.picked.get(storedHash);
    // Not picked on the recording build: no witness says where it went.
    if (index === undefined || index < 0) return 'carry_rigid_mismatch';
    const image = matches[index]!;
    if (image.length > 1) return 'carry_ambiguous';
    if (image.length === 1) {
      if (image[0] !== handle) return 'carry_rigid_mismatch';
      continue;
    }
    // The picked edge did not move with the Move. The edge its hash names
    // must not be one that did.
    if (
      matches.some(
        (others, other) => other !== index && others.includes(handle)
      )
    ) {
      return 'carry_rigid_mismatch';
    }
  }
  return null;
}

/** Points within the transform slack share a cell or a neighbouring one. */
const MATCH_CELL = 16;

function representativePoint(witness: EdgeWitnessV1): readonly number[] {
  return witness.closed ? witness.center : witness.midpoint;
}

/**
 * Every edge of the new input whose exact witness matches each recorded
 * witness moved by `matrix`, by the near-equality the transform lineage uses
 * (`propagateRemusRigidTransformLineage`). Indexed by position, so a large
 * input is not compared pairwise. Null when a witness cannot be moved.
 */
function recordedEdgeMatches(
  recorded: readonly EdgeWitnessV1[],
  edges: readonly LayoutEdge[],
  matrix: readonly number[]
): number[][] | null {
  const cells = new Map<string, LayoutEdge[]>();
  const cellOf = (point: readonly number[]) =>
    point.map((value) => Math.floor(value / MATCH_CELL));
  for (const edge of edges) {
    const key = cellOf(representativePoint(edge.witness)).join(',');
    const bucket = cells.get(key) ?? [];
    bucket.push(edge);
    cells.set(key, bucket);
  }
  const matches: number[][] = [];
  for (const witness of recorded) {
    const expected = transformRemusWitness('edge', witness, matrix);
    if (!expected) return null;
    const [x, y, z] = cellOf(representativePoint(expected as EdgeWitnessV1));
    const found: number[] = [];
    for (let dx = -1; dx <= 1; dx += 1)
      for (let dy = -1; dy <= 1; dy += 1)
        for (let dz = -1; dz <= 1; dz += 1)
          for (const edge of cells.get(`${x! + dx},${y! + dy},${z! + dz}`) ??
            [])
            if (topologyWitnessesNearlyEqual('edge', expected, edge.witness))
              found.push(edge.handle);
    matches.push(found);
  }
  return matches;
}

/**
 * Where a rigid motion took each recorded edge: the one edge of the new
 * input whose exact witness matches the recorded witness moved by
 * `matrix`. Refuses unless that is a one-to-one correspondence onto every
 * edge of the new input: two edges matching one recorded edge, or one edge
 * claimed twice, is ambiguous; a recorded edge with no match, or a count
 * that differs, is not this motion.
 */
export function rigidEdgeImages(
  recorded: readonly EdgeWitnessV1[],
  edges: readonly LayoutEdge[],
  matrix: readonly number[]
):
  | { images: number[]; refused?: undefined }
  | { images?: undefined; refused: CarryRefusalReason } {
  if (recorded.length !== edges.length) {
    return { refused: 'carry_rigid_mismatch' };
  }
  const matches = recordedEdgeMatches(recorded, edges, matrix);
  if (!matches) return { refused: 'carry_rigid_mismatch' };
  const images: number[] = [];
  const claimed = new Set<number>();
  for (const found of matches) {
    if (found.length > 1) return { refused: 'carry_ambiguous' };
    if (found.length === 0) return { refused: 'carry_rigid_mismatch' };
    const handle = found[0]!;
    if (claimed.has(handle)) return { refused: 'carry_ambiguous' };
    claimed.add(handle);
    images.push(handle);
  }
  return { images };
}
