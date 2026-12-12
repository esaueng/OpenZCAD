import type {
  EdgeTopologyReferenceV5,
  EdgeWitnessV1,
  FaceTopologyReferenceV5,
  FaceWitnessV1,
  FeatureId,
  QuantizedTopologyPoint,
  TopologyReferenceV5
} from '@openzcad/shared';
import type { FaceEvolutionPayloadV1 } from './remus-runtime';
import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';
import {
  edgeLiesOnFaceCarriers,
  importedStepLineageName,
  orderPiecesAroundCylinderSeam,
  straightEdgePositionOnSource,
  inspectTopologyWitness,
  topologyHashOfWitness,
  topologyWitnessKey,
  topologyWitnessesEqual,
  topologyWitnessesNearlyEqual,
  verifyTopologyEvolution,
  sameSphereCarrier,
  type QuantizedSphereCarrier,
  type TopologyKind,
  type TopologyLineageOperation,
  type TopologyWitnessV1
} from './topology-lineage';

const DIRECTION_SCALE = 1_000_000_000;
const MATRIX_EPSILON = 1e-9;

export type RemusLineageDiagnosticCode =
  | 'hash-only'
  | 'invalid-semantic-witness'
  | 'ambiguous-semantic-role'
  | 'transform-deleted'
  | 'transform-split'
  | 'transform-merge'
  | 'invalid-transform'
  | 'invalid-evolution-payload'
  | 'boolean-shared-carrier'
  | 'boolean-split-carrier'
  | 'pattern-instance-unverified'
  | 'invalid-pattern-journal'
  | 'pattern-kernel-declined'
  | 'boolean-split-source'
  | 'boolean-evolution-unverified'
  | 'boolean-evolution-disagreement'
  | 'boolean-edge-unresolved'
  | 'boolean-evidence-carry';

export interface RemusLineageDiagnostic {
  readonly code: RemusLineageDiagnosticCode;
  readonly operation: TopologyLineageOperation;
  readonly message: string;
  readonly topologyKind?: TopologyKind;
  readonly lineageName?: string;
  readonly sourceHandle?: number;
  readonly resultHandles?: readonly number[];
}

export interface RemusLineageState {
  readonly faceReferences: Map<number, FaceTopologyReferenceV5>;
  readonly edgeReferences: Map<number, EdgeTopologyReferenceV5>;
  readonly diagnostics: RemusLineageDiagnostic[];
}

export interface RemusTopologyCandidate {
  readonly handle: number;
  readonly kind: TopologyKind;
  readonly witness: TopologyWitnessV1;
}

/**
 * Settles a witness tie: given a source sub-shape and the several result
 * sub-shapes its exact witness matched, names the one that is provably its
 * image, or null. Implementations must decide from exact kernel predicates
 * (see `exact-sphere-patches`), never by proximity or order; null keeps the
 * fail-closed split.
 */
export type WitnessTieResolver = (
  kind: TopologyKind,
  sourceHandle: number,
  resultHandles: readonly number[]
) => number | null;

export interface RemusSemanticAssignment extends RemusTopologyCandidate {
  readonly lineageName: string;
}

function emptyLineageState(): RemusLineageState {
  return {
    faceReferences: new Map(),
    edgeReferences: new Map(),
    diagnostics: []
  };
}

function semanticReference(
  producingFeatureId: FeatureId,
  assignment: RemusSemanticAssignment
): TopologyReferenceV5 {
  if (assignment.kind === 'edge') {
    const witness = assignment.witness as EdgeWitnessV1;
    return {
      kind: 'edge',
      producingFeatureId,
      lineageName: assignment.lineageName,
      currentHash: topologyHashOfWitness('edge', witness),
      witnessVersion: 1,
      witness
    };
  }
  const witness = assignment.witness as FaceWitnessV1;
  return {
    kind: 'face',
    producingFeatureId,
    lineageName: assignment.lineageName,
    currentHash: topologyHashOfWitness('face', witness),
    witnessVersion: 1,
    witness
  };
}

/**
 * Publishes semantic construction names only when both the name and handle
 * are unique and the exact witness satisfies ADR-013.
 */
export function createRemusSemanticLineage(
  producingFeatureId: FeatureId,
  operation:
    | 'primitive'
    | 'sweep'
    | 'imported-step'
    | 'pattern'
    | 'boolean'
    | 'fillet'
    | 'chamfer'
    | 'direct-edit',
  assignments: readonly RemusSemanticAssignment[]
): RemusLineageState {
  const state = emptyLineageState();
  const roleCounts = new Map<string, number>();
  const handleCounts = new Map<string, number>();
  for (const assignment of assignments) {
    const roleKey = `${assignment.kind}:${assignment.lineageName}`;
    const handleKey = `${assignment.kind}:${assignment.handle}`;
    roleCounts.set(roleKey, (roleCounts.get(roleKey) ?? 0) + 1);
    handleCounts.set(handleKey, (handleCounts.get(handleKey) ?? 0) + 1);
  }

  for (const assignment of assignments) {
    const roleKey = `${assignment.kind}:${assignment.lineageName}`;
    const handleKey = `${assignment.kind}:${assignment.handle}`;
    if (
      assignment.lineageName.trim().length === 0 ||
      roleCounts.get(roleKey) !== 1 ||
      handleCounts.get(handleKey) !== 1
    ) {
      state.diagnostics.push({
        code: 'ambiguous-semantic-role',
        operation,
        topologyKind: assignment.kind,
        lineageName: assignment.lineageName,
        sourceHandle: assignment.handle,
        message: `Semantic role ${assignment.lineageName || '<empty>'} is not one-to-one.`
      });
      continue;
    }
    const inspection =
      assignment.kind === 'edge'
        ? inspectTopologyWitness('edge', assignment.witness as EdgeWitnessV1)
        : inspectTopologyWitness('face', assignment.witness as FaceWitnessV1);
    if (inspection.status !== 'supported') {
      state.diagnostics.push({
        code: 'invalid-semantic-witness',
        operation,
        topologyKind: assignment.kind,
        lineageName: assignment.lineageName,
        sourceHandle: assignment.handle,
        message: `Semantic role ${assignment.lineageName} has an ${inspection.status} witness: ${inspection.reason}`
      });
      continue;
    }
    const reference = semanticReference(producingFeatureId, assignment);
    if (reference.kind === 'edge') {
      state.edgeReferences.set(assignment.handle, reference);
    } else {
      state.faceReferences.set(assignment.handle, reference);
    }
  }
  return state;
}

/** The quantized analytic surface a face lies on, as a comparable key. */
function analyticCarrierKey(witness: FaceWitnessV1): string | null {
  return carrierKeyOf(witness.analytic);
}

function carrierKeyOf(analytic: FaceWitnessV1['analytic']): string | null {
  if (analytic.kind === 'plane') {
    return `plane:${analytic.normal.join(',')}:${analytic.offset}`;
  }
  if (analytic.kind === 'cylinder') {
    return `cylinder:${analytic.axis.join(',')}:${analytic.axisFoot.join(',')}:${analytic.radius}`;
  }
  return null;
}

/**
 * Boolean lineage by unique analytic carrier — the subset ADR-013's boolean
 * row allows: "analytic results may be derived only when exact carrier
 * grouping is unique". A result face inherits an operand face's identity when
 * that face is the only named operand face on the same quantized plane or
 * cylinder AND the only result face on it. A carrier two operand faces share
 * (flush caps fused into one), or one the boolean cut into several result
 * faces (a slot through a top), publishes nothing and says why. New faces
 * with no named source — the walls a tool leaves inside a pocket come from
 * the tool's own lineage, so they usually do have one — stay hash-only.
 *
 * The operand references are re-verified against the operand's own exact
 * witnesses before they are trusted, so a stale reference cannot propagate.
 * Edges are not carried: a boolean rewrites too many of them for a carrier
 * rule to be honest, and nothing downstream attaches to a boolean's edges
 * by name yet.
 */
export function deriveRemusBooleanCarrierLineage(input: {
  readonly producingFeatureId: FeatureId;
  readonly operands: ReadonlyArray<{
    readonly lineage: RemusLineageState | undefined;
    readonly candidates: readonly RemusTopologyCandidate[];
    /**
     * For an add/cut extrude: which operand is the body being edited and
     * which is the swept tool. A tool cap that lies on the target's own plane
     * is the attachment face by construction — it is fused into (or cut out
     * of) the target and never survives as itself — so on that one carrier
     * the target face is the identity the result carries. This is read from
     * the operation's structure, never from where the faces ended up.
     */
    readonly role?: 'target' | 'tool';
  }>;
  readonly resultCandidates: readonly RemusTopologyCandidate[];
}): RemusLineageState {
  type SourceEntry = {
    reference: FaceTopologyReferenceV5;
    role: 'target' | 'tool' | undefined;
    /** Operand slot in the command, so the name never carries a document id. */
    slot: string;
  };
  const sources = new Map<string, SourceEntry[]>();
  input.operands.forEach((operand, index) => {
    const slot = operand.role ?? `operand.${index}`;
    const byHandle = new Map(
      operand.candidates
        .filter((candidate) => candidate.kind === 'face')
        .map((candidate) => [candidate.handle, candidate] as const)
    );
    for (const [handle, reference] of operand.lineage?.faceReferences ?? []) {
      if (!referenceMatchesCandidate(reference, byHandle.get(handle))) {
        continue;
      }
      const key = analyticCarrierKey(reference.witness);
      if (key === null) {
        continue;
      }
      sources.set(key, [
        ...(sources.get(key) ?? []),
        { reference, role: operand.role, slot }
      ]);
    }
  });
  const toolCapOnTargetPlane = (
    entries: ReadonlyArray<SourceEntry>
  ): SourceEntry[] => {
    const targets = entries.filter((entry) => entry.role === 'target');
    const toolCaps = entries.filter(
      (entry) =>
        entry.role === 'tool' &&
        /\.face\.cap\.(start|end)\b/.test(entry.reference.lineageName)
    );
    return targets.length === 1 &&
      targets.length + toolCaps.length === entries.length
      ? [targets[0]!]
      : [...entries];
  };
  const results = new Map<string, RemusTopologyCandidate[]>();
  for (const candidate of input.resultCandidates) {
    if (candidate.kind !== 'face') {
      continue;
    }
    const key = analyticCarrierKey(candidate.witness as FaceWitnessV1);
    if (key === null) {
      continue;
    }
    results.set(key, [...(results.get(key) ?? []), candidate]);
  }
  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageDiagnostic[] = [];
  for (const [key, candidates] of results) {
    const entries = sources.get(key);
    if (!entries) {
      continue;
    }
    const sourcesOnCarrier = toolCapOnTargetPlane(entries);
    if (sourcesOnCarrier.length !== 1) {
      diagnostics.push({
        code: 'boolean-shared-carrier',
        operation: 'boolean',
        topologyKind: 'face',
        resultHandles: candidates.map((candidate) => candidate.handle),
        message: `Boolean result carrier ${key} is shared by ${sourcesOnCarrier.length} named operand faces.`
      });
      continue;
    }
    const { reference, slot } = sourcesOnCarrier[0]!;
    if (candidates.length !== 1) {
      diagnostics.push({
        code: 'boolean-split-carrier',
        operation: 'boolean',
        topologyKind: 'face',
        lineageName: reference.lineageName,
        resultHandles: candidates.map((candidate) => candidate.handle),
        message: `Boolean split lineage ${reference.lineageName} into ${candidates.length} result faces.`
      });
      continue;
    }
    assignments.push({
      ...candidates[0]!,
      lineageName: `boolean.face.${slot}.${reference.lineageName}`
    });
  }
  const state = createRemusSemanticLineage(
    input.producingFeatureId,
    'boolean',
    assignments
  );
  state.diagnostics.push(...diagnostics);
  return state;
}

/** The `{solid, op}` record a journaled kernel move-faces returns. */
export interface RemusMoveFacesJournal {
  readonly solid: number;
  readonly op: number;
  /**
   * How a journaled wall resize reached its result, where the kernel says:
   * `local` rebuilt the wall in place, `group` removed its blend group,
   * resized the sharp wall and rebuilt the group. Absent from kernels that
   * do not report it, and from every other journaled move.
   */
  readonly route?: 'local' | 'group';
}

/** Construction-derived face evolution for moves that change topology. */
export function decodeMoveFaceEvolution(
  value: unknown,
  sourceFaces: readonly number[],
  resultFaces: readonly number[]
): RemusMoveFacesRelation {
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const invalid = () =>
    new Error('Face move returned incomplete construction history.');
  if (
    !record(value) ||
    value.origin !== 'construction' ||
    !record(value.modified) ||
    !record(value.generated) ||
    !record(value.unresolved) ||
    Object.keys(value.unresolved).length !== 0 ||
    !Array.isArray(value.deleted)
  )
    throw invalid();
  const sources = new Set(sourceFaces);
  const results = new Set(resultFaces);
  if (
    sources.size !== sourceFaces.length ||
    results.size !== resultFaces.length
  )
    throw invalid();
  const coveredSources = new Set<number>();
  const coveredResults = new Set<number>();
  const claimants = new Map<number, number[]>();
  const faceMap = new Map<number, number>();
  const conflictedSources = new Set<number>();
  for (const [key, images] of Object.entries(value.modified)) {
    const source = Number(key);
    if (
      !Number.isSafeInteger(source) ||
      String(source) !== key ||
      !sources.has(source) ||
      !Array.isArray(images) ||
      images.length === 0 ||
      new Set(images).size !== images.length
    )
      throw invalid();
    coveredSources.add(source);
    for (const image of images) {
      if (
        typeof image !== 'number' ||
        !Number.isSafeInteger(image) ||
        !results.has(image)
      )
        throw invalid();
      coveredResults.add(image);
      claimants.set(image, [...(claimants.get(image) ?? []), source]);
    }
    if (images.length === 1) faceMap.set(source, images[0] as number);
    else conflictedSources.add(source);
  }
  for (const [key, images] of Object.entries(value.generated)) {
    const source = Number(key);
    if (
      !Number.isSafeInteger(source) ||
      String(source) !== key ||
      !sources.has(source) ||
      !Array.isArray(images) ||
      images.length === 0 ||
      new Set(images).size !== images.length
    )
      throw invalid();
    for (const image of images) {
      if (
        typeof image !== 'number' ||
        !Number.isSafeInteger(image) ||
        !results.has(image) ||
        claimants.has(image)
      )
        throw invalid();
      coveredResults.add(image);
    }
  }
  for (const source of value.deleted) {
    if (
      typeof source !== 'number' ||
      !Number.isSafeInteger(source) ||
      !sources.has(source) ||
      coveredSources.has(source)
    )
      throw invalid();
    coveredSources.add(source);
    conflictedSources.add(source);
  }
  if (
    coveredSources.size !== sources.size ||
    coveredResults.size !== results.size
  )
    throw invalid();
  for (const parents of claimants.values()) {
    if (parents.length > 1)
      parents.forEach((source) => conflictedSources.add(source));
  }
  for (const source of conflictedSources) faceMap.delete(source);
  return { faceMap, conflictedSources };
}

/**
 * Strict decoder for a journaled move-faces result. A malformed record is a
 * refusal, never an empty map: the caller must fall back to the unjournaled
 * entry point deliberately rather than inherit a silent blank.
 */
export function decodeRemusMoveFacesJournal(
  value: unknown
): RemusMoveFacesJournal {
  try {
    if (typeof value !== 'string') {
      throw new Error('Move-faces journal must be JSON text.');
    }
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Move-faces journal root must be an object.');
    }
    const root = decoded as Record<string, unknown>;
    const { solid, op } = root;
    if (
      !Number.isSafeInteger(solid) ||
      (solid as number) < 0 ||
      !Number.isSafeInteger(op) ||
      (op as number) < 0
    ) {
      throw new Error('Move-faces journal must name a solid and a journal op.');
    }
    const { route } = root;
    return {
      solid: solid as number,
      op: op as number,
      ...(route === 'local' || route === 'group' ? { route } : {})
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid payload';
    throw new Error(`Remus move-faces journal rejected: ${message}`, {
      cause: error
    });
  }
}

/** The `{compound, op}` record a journaled kernel pattern returns. */
export interface RemusPatternJournal {
  readonly compound: number;
  readonly op: number;
}

/**
 * Strict decoder for a journaled pattern's JSON. A malformed record is a
 * refusal, never an empty journal: the caller must fall back to the
 * unjournaled entry point deliberately rather than inherit a silent blank.
 */
export function decodeRemusPatternJournal(value: unknown): RemusPatternJournal {
  try {
    if (typeof value !== 'string') {
      throw new Error('Pattern journal must be JSON text.');
    }
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Pattern journal root must be an object.');
    }
    const root = decoded as Record<string, unknown>;
    const { compound, op } = root;
    if (
      !Number.isSafeInteger(compound) ||
      (compound as number) < 0 ||
      !Number.isSafeInteger(op) ||
      (op as number) < 0
    ) {
      throw new Error('Pattern journal must name a compound and a journal op.');
    }
    return { compound: compound as number, op: op as number };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid payload';
    throw new Error(`Remus pattern journal rejected: ${message}`, {
      cause: error
    });
  }
}

export interface RemusPatternInstance {
  /**
   * This instance's identity within the pattern, and the segment the lineage
   * name carries: `0` is the seed the kernel leaves in place, `1..` the
   * copies, and a grid's instances are `<column>-<row>` so a name does not
   * move when the other axis's count changes.
   */
  readonly instance: string;
  /** Row-major rigid transform carrying the source body to this instance. */
  readonly matrix: readonly number[];
  readonly candidates: readonly RemusTopologyCandidate[];
  /**
   * The kernel journal's claim for this instance: source face handle to
   * instance face handle. Absent where the entry point publishes no journal
   * (the circular arm uses `circularPattern` without a journal).
   */
  readonly claimedFaces?: ReadonlyMap<number, number>;
  /** Complete public grid edge-output census; contains no source relation. */
  readonly journalEdges?: ReadonlySet<number>;
}

/**
 * Pattern lineage, one instance at a time.
 *
 * A patterned instance is a rigid copy, so the evidence is the same pair the
 * transform row uses: the source face's own witness, re-verified against the
 * source solid so a stale reference cannot travel, and that witness carried
 * through the instance transform, which must match exactly one measured face
 * on the instance. Where the kernel journals the operation its claimed face
 * map is read as candidate evidence and has to pick the SAME face; a
 * disagreement publishes nothing and says so. Nothing is placed by proximity
 * or by traversal order.
 *
 * Names carry the instance ordinal — `pattern.face.instance.2.<source name>` —
 * so a sketch pinned to the third instance's top face is distinguishable from
 * the first's, and survives a count change that leaves that instance where it
 * was. Grid edges additionally inherit named source roles through the same
 * known transform, after checking the public journal's complete
 * construction-origin edge subject set. Resolver output positions are never
 * interpreted as source-edge relations.
 */
export function deriveRemusPatternInstanceLineage(input: {
  readonly producingFeatureId: FeatureId;
  readonly sourceLineage: RemusLineageState | undefined;
  readonly sourceCandidates: readonly RemusTopologyCandidate[];
  readonly instances: readonly RemusPatternInstance[];
}): RemusLineageState {
  const diagnostics: RemusLineageDiagnostic[] = [];
  const assignments: RemusSemanticAssignment[] = [];
  const sourceByHandle = new Map(
    input.sourceCandidates
      .filter((candidate) => candidate.kind === 'face')
      .map((candidate) => [candidate.handle, candidate] as const)
  );
  const sources = [...(input.sourceLineage?.faceReferences ?? [])].filter(
    ([handle, reference]) =>
      referenceMatchesCandidate(reference, sourceByHandle.get(handle))
  );
  const sourceEdges = new Map(
    input.sourceCandidates
      .filter((candidate) => candidate.kind === 'edge')
      .map((candidate) => [candidate.handle, candidate] as const)
  );
  const edgeSources = [...(input.sourceLineage?.edgeReferences ?? [])].filter(
    ([handle, reference]) =>
      edgeReferenceMatchesCandidate(reference, sourceEdges.get(handle)) &&
      inspectTopologyWitness('edge', reference.witness).status === 'supported'
  );

  for (const instance of input.instances) {
    if (!matrixIsRigid(instance.matrix)) {
      diagnostics.push({
        code: 'invalid-transform',
        operation: 'pattern',
        message: `Pattern instance ${instance.instance} is not a finite, right-handed rigid transform.`
      });
      continue;
    }
    const results = instance.candidates.filter(
      (candidate) => candidate.kind === 'face'
    );
    for (const [handle, reference] of sources) {
      const expected = transformRemusWitness(
        'face',
        reference.witness,
        instance.matrix
      );
      if (!expected) {
        diagnostics.push({
          code: 'pattern-instance-unverified',
          operation: 'pattern',
          topologyKind: 'face',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          message: `Pattern instance ${instance.instance} could not carry ${reference.lineageName} through its transform.`
        });
        continue;
      }
      const matches = results.filter((candidate) =>
        // Near-equality, not exact: a rotated instance's expected witness
        // carries quantization noise a measured one does not. Uniqueness
        // below is what keeps the band fail-closed.
        topologyWitnessesNearlyEqual('face', expected, candidate.witness)
      );
      if (matches.length !== 1) {
        diagnostics.push({
          code: 'pattern-instance-unverified',
          operation: 'pattern',
          topologyKind: 'face',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          resultHandles: matches.map((candidate) => candidate.handle),
          message: `Pattern instance ${instance.instance} matched ${matches.length} faces for ${reference.lineageName}.`
        });
        continue;
      }
      const match = matches[0]!;
      const claimed = instance.claimedFaces?.get(handle);
      if (claimed !== undefined && claimed !== match.handle) {
        diagnostics.push({
          code: 'invalid-pattern-journal',
          operation: 'pattern',
          topologyKind: 'face',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          resultHandles: [claimed, match.handle],
          message: `The pattern journal claimed a different result face for ${reference.lineageName} than its exact witness matched.`
        });
        continue;
      }
      const verification = verifyTopologyEvolution({
        operation: 'pattern',
        kind: 'face',
        sourceWitness: reference.witness,
        resultWitness: match.witness,
        relation: { kind: 'known-transform', expectedResultWitness: expected }
      });
      if (verification.status !== 'verified') {
        diagnostics.push({
          code: 'pattern-instance-unverified',
          operation: 'pattern',
          topologyKind: 'face',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          resultHandles: [match.handle],
          message: `Pattern instance ${instance.instance} failed exact witness verification for ${reference.lineageName}.`
        });
        continue;
      }
      assignments.push({
        ...match,
        lineageName: `pattern.face.instance.${instance.instance}.${reference.lineageName}`
      });
    }
    if (instance.journalEdges === undefined) continue;
    const edges = instance.candidates.filter(
      (candidate) => candidate.kind === 'edge'
    );
    if (
      edges.length !== instance.journalEdges.size ||
      new Set(edges.map((candidate) => candidate.handle)).size !==
        edges.length ||
      edges.some((candidate) => !instance.journalEdges!.has(candidate.handle))
    ) {
      diagnostics.push({
        code: 'invalid-pattern-journal',
        operation: 'pattern',
        topologyKind: 'edge',
        message: `Pattern instance ${instance.instance} has no complete checked edge-output census.`
      });
      continue;
    }
    for (const [handle, reference] of edgeSources) {
      const expected = transformRemusWitness(
        'edge',
        reference.witness,
        instance.matrix
      );
      const matches = expected
        ? edges.filter((candidate) =>
            topologyWitnessesNearlyEqual('edge', expected, candidate.witness)
          )
        : [];
      if (matches.length !== 1) {
        diagnostics.push({
          code: 'pattern-instance-unverified',
          operation: 'pattern',
          topologyKind: 'edge',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          resultHandles: matches.map((candidate) => candidate.handle),
          message: `Pattern instance ${instance.instance} matched ${matches.length} edges for ${reference.lineageName}.`
        });
        continue;
      }
      const match = matches[0]!;
      const verification = verifyTopologyEvolution({
        operation: 'pattern',
        kind: 'edge',
        sourceWitness: reference.witness,
        resultWitness: match.witness,
        relation: { kind: 'known-transform', expectedResultWitness: expected! }
      });
      if (verification.status !== 'verified') {
        diagnostics.push({
          code: 'pattern-instance-unverified',
          operation: 'pattern',
          topologyKind: 'edge',
          lineageName: reference.lineageName,
          sourceHandle: handle,
          resultHandles: [match.handle],
          message: `Pattern instance ${instance.instance} failed exact edge witness verification for ${reference.lineageName}.`
        });
        continue;
      }
      assignments.push({
        ...match,
        lineageName: `pattern.edge.instance.${instance.instance}.${reference.lineageName}`
      });
    }
  }

  const state = createRemusSemanticLineage(
    input.producingFeatureId,
    'pattern',
    assignments
  );
  state.diagnostics.push(...diagnostics);
  return state;
}

/**
 * Publishes schema-v5 references for an imported STEP body (K0.6).
 *
 * Imported topology has no feature contract to name it, so every candidate is
 * named by its own exact witness (see `importedStepLineageName`) and handed to
 * the same one-to-one, witness-inspected publisher modelled geometry uses.
 * Nothing is loosened for imports: an ambiguous name, a duplicate handle, or a
 * closed B-spline face publishes no reference and the topology stays hash-only,
 * exactly as ADR-013 requires.
 */
export function createRemusImportedStepLineage(
  producingFeatureId: FeatureId,
  candidates: readonly RemusTopologyCandidate[]
): RemusLineageState {
  return createRemusSemanticLineage(
    producingFeatureId,
    'imported-step',
    candidates.map((candidate) => ({
      ...candidate,
      lineageName: importedStepLineageName(
        candidate.kind,
        candidate.kind === 'edge'
          ? topologyHashOfWitness('edge', candidate.witness as EdgeWitnessV1)
          : topologyHashOfWitness('face', candidate.witness as FaceWitnessV1)
      )
    }))
  );
}

/**
 * Carries only source identities whose exact witnesses survive unchanged.
 * Moved, split, merged, or otherwise altered topology stays hash-only.
 */
export function propagateRemusUnchangedDirectEditLineage(
  source: RemusLineageState | undefined,
  results: readonly RemusTopologyCandidate[]
): RemusLineageState | undefined {
  return carryRemusUnchangedLineage(source, results, 'direct-edit');
}

/**
 * The same unchanged-witness carry, labelled with the operation that asks for
 * it.
 *
 * The boolean path uses it twice, and for the same reason both times: the body
 * a name is PROVED on is not the body the name has to land on. Provenance is
 * read from a probe of the kernel's entity-evolution entry point, run on
 * copies, so its handles are the copies' and its faces are the raw
 * pre-unification ones; the shipped body comes from the plain entry point and
 * has been through face unification, which merges adjacent coplanar faces and
 * renames handles wherever it does. Carrying by exact witness is what moves a
 * name across both steps without ever matching by handle or by position — and
 * a merged face, whose witness necessarily differs from either parent's, drops
 * back to hash-only rather than inheriting one of the two names.
 */
export function carryRemusUnchangedLineage(
  source: RemusLineageState | undefined,
  results: readonly RemusTopologyCandidate[],
  operation: TopologyLineageOperation,
  omittedCode: RemusLineageDiagnosticCode = 'hash-only',
  resolveTie?: WitnessTieResolver
): RemusLineageState | undefined {
  if (!source) {
    return undefined;
  }
  const output = emptyLineageState();
  output.diagnostics.push(...source.diagnostics);
  const claimedResults = new Set<string>();
  let omitted = 0;
  const references: [number, TopologyReferenceV5][] = [
    ...source.faceReferences.entries(),
    ...source.edgeReferences.entries()
  ];
  const matching = {
    face: witnessMatcher(
      'face',
      results.filter((candidate) => candidate.kind === 'face')
    ),
    edge: witnessMatcher(
      'edge',
      results.filter((candidate) => candidate.kind === 'edge')
    )
  };
  for (const [sourceHandle, reference] of references) {
    let matches = matching[reference.kind](reference.witness);
    if (matches.length > 1 && resolveTie) {
      const chosen = resolveTie(
        reference.kind,
        sourceHandle,
        matches.map((candidate) => candidate.handle)
      );
      matches = matches.filter((candidate) => candidate.handle === chosen);
    }
    if (matches.length !== 1) {
      omitted += 1;
      continue;
    }
    const match = matches[0]!;
    const key = `${match.kind}:${match.handle}`;
    if (claimedResults.has(key)) {
      omitted += 1;
      continue;
    }
    claimedResults.add(key);
    const inherited = transformedReference(reference, match.witness);
    if (inherited.kind === 'edge') {
      output.edgeReferences.set(match.handle, inherited);
    } else {
      output.faceReferences.set(match.handle, inherited);
    }
  }
  if (omitted > 0) {
    output.diagnostics.push({
      code: omittedCode,
      operation,
      message: `${operation} retained ${references.length - omitted} unchanged semantic references; ${omitted} changed or ambiguous references remain hash-only.`
    });
  }
  return output;
}

export interface RemusMoveFacesRelation {
  /**
   * Verified source-face → result-face entries read from the move journal
   * against the actual resulting geometry: every bound handle was checked to
   * be a face of the solid the production path actually built.
   */
  readonly faceMap: ReadonlyMap<number, number>;
  /**
   * Sources the journal merged into a shared result face. These are never
   * carried and never fall back to witness matching: neither piece is "the"
   * original, so publishing either would be a guess.
   */
  readonly conflictedSources: ReadonlySet<number>;
  /**
   * The kernel journaled the op from geometry, not construction, so the map
   * is empty by refusal rather than because nothing was bound.
   */
  readonly inferred?: true;
  /**
   * The retired positional reading of the journal, for an inferred journal
   * and for a group-route wall resize, which the kernel journaled by
   * inference until it proved the same pairs from its own records. A name is
   * withheld from a face this reading disputes ({@link retiredReaderDisputes}).
   */
  readonly retiredPlacements?: ReadonlyMap<number, number>;
}

/**
 * The M07 protection (ADR-013). From 2026-11-03 to 2026-11-12 the move-face
 * reader published each name where the positional reading of the journal put
 * it, and documents saved then store some names together with another face's
 * witness. Given that retired reading (`retired`: source face to result
 * face), the returned test says whether it disputes publishing a name on
 * result face `handle`: it put that name on a different face, or another
 * name on this one. A disputed name is withheld, so a saved reference to it
 * keeps its exact-witness fallback instead of resolving onto the name's
 * real owner. The reading never supplies a name.
 *
 * The test is by name, over every source face that carries it. Two source
 * faces can carry one name; a saved reference holds only the name, so
 * wherever the retired reading put either of them disputes any other face.
 */
function retiredReaderDisputes(
  sourceReferences: ReadonlyMap<number, FaceTopologyReferenceV5>,
  retired: ReadonlyMap<number, number>
): (handle: number, reference: FaceTopologyReferenceV5) => boolean {
  const nameOf = (reference: FaceTopologyReferenceV5) =>
    `${reference.producingFeatureId}:${reference.lineageName}`;
  const placements = new Map<string, Set<number>>();
  // `retiredPositionalFaceMap` gives each result face to one source at most.
  const claimants = new Map<number, string>();
  for (const [sourceHandle, resultHandle] of retired) {
    const reference = sourceReferences.get(sourceHandle);
    if (!reference) continue;
    const name = nameOf(reference);
    placements.set(
      name,
      (placements.get(name) ?? new Set<number>()).add(resultHandle)
    );
    claimants.set(resultHandle, name);
  }
  return (handle, reference) => {
    const name = nameOf(reference);
    const placed = placements.get(name);
    const claimant = claimants.get(handle);
    return (
      (placed !== undefined && (placed.size !== 1 || !placed.has(handle))) ||
      (claimant !== undefined && claimant !== name)
    );
  };
}

/**
 * Looks up the candidates whose witness equals a given one under
 * `topologyWitnessesEqual(kind, …)`, in candidate order. That equality is
 * key equality, so the candidates are indexed once (on the first lookup)
 * instead of compared with every reference: on a 160-face, 386-edge body the
 * pairwise scan rebuilt the same signature strings ~350 000 times per edit.
 */
export function witnessMatcher(
  kind: TopologyKind,
  candidates: Iterable<RemusTopologyCandidate>
): (witness: TopologyWitnessV1) => readonly RemusTopologyCandidate[] {
  let index: Map<string, RemusTopologyCandidate[]> | null = null;
  return (witness) => {
    if (!index) {
      index = new Map();
      for (const candidate of candidates) {
        const key = topologyWitnessKey(kind, candidate.witness);
        const group = index.get(key);
        if (group) group.push(candidate);
        else index.set(key, [candidate]);
      }
    }
    if (index.size === 0) return [];
    return index.get(topologyWitnessKey(kind, witness)) ?? [];
  };
}

function sameLineageName(
  left: FaceTopologyReferenceV5,
  right: FaceTopologyReferenceV5
): boolean {
  return (
    left.producingFeatureId === right.producingFeatureId &&
    left.lineageName === right.lineageName
  );
}

/** A face reference rebound to its measured result witness. */
function transformedFaceReference(
  reference: FaceTopologyReferenceV5,
  witness: FaceWitnessV1
): FaceTopologyReferenceV5 {
  return {
    ...reference,
    currentHash: topologyHashOfWitness('face', witness),
    witness
  };
}

/**
 * Direct-edit (face-distance) lineage from the kernel's own move-faces
 * construction history (roadmap K05).
 *
 * A face-distance move re-limits the neighbours of the faces it moves, so the
 * moved faces' exact witnesses change and the unchanged-witness carry
 * ({@link propagateRemusUnchangedDirectEditLineage}) drops every one of them —
 * along with each downstream reference that names them. The journaled entry
 * point records, per source face, which result face it became; that claim is
 * candidate evidence, not the answer, and is held to the same standard as the
 * boolean evolution payload:
 *
 * 1. The source reference has to re-verify against the source solid's own
 *    measured witness, so a reference its own build had already invalidated
 *    cannot travel.
 * 2. The claimed result face must be a measured face of the result solid, and
 *    its stored witness is refreshed from that measurement — a carried
 *    reference always matches the exact face it is bound to.
 * 3. The journal-independent unchanged-witness derivation runs alongside, and
 *    a result face the two name DIFFERENTLY publishes neither name. Kernel
 *    history is the claim, the measured geometry is the witness, and a
 *    disagreement is a refusal rather than a silent overwrite.
 *
 * Sources the journal merged into one result, sources it left unbound, and
 * references whose witnesses changed without a journal claim stay hash-only,
 * exactly as before. Nothing is placed by proximity or traversal order.
 *
 * A relation that carries `retiredPlacements` (a group-route wall resize)
 * keeps the M07 protection its inferred journal had: a journal-mapped name
 * the retired positional reading disputes is withheld
 * ({@link retiredReaderDisputes}). A face whose exact witness survived is
 * not affected, and a name more than one source face carries is not
 * published, both as on the predicted-carrier route.
 */
export function deriveRemusMoveFacesDirectEditLineage(input: {
  readonly source: RemusLineageState | undefined;
  readonly sourceCandidates: readonly RemusTopologyCandidate[];
  readonly resultCandidates: readonly RemusTopologyCandidate[];
  readonly relation: RemusMoveFacesRelation;
}): RemusLineageState | undefined {
  const { source } = input;
  if (!source) {
    return undefined;
  }
  const output = emptyLineageState();
  output.diagnostics.push(...source.diagnostics);
  const sourceFaces = new Map<number, RemusTopologyCandidate>();
  for (const candidate of input.sourceCandidates) {
    if (candidate.kind === 'face') {
      sourceFaces.set(candidate.handle, candidate);
    }
  }
  const resultFaces = new Map<number, RemusTopologyCandidate>();
  const resultEdges = new Map<number, RemusTopologyCandidate>();
  for (const candidate of input.resultCandidates) {
    (candidate.kind === 'edge' ? resultEdges : resultFaces).set(
      candidate.handle,
      candidate
    );
  }

  interface FaceClaim {
    readonly reference: FaceTopologyReferenceV5;
  }
  // Journal claims, after source re-verification. A result face two sources
  // claim is a merge the reader should already have reported; dropping both
  // here as well keeps a mis-composed relation fail-closed.
  const journalClaims = new Map<number, FaceClaim>();
  const journalConflicted = new Set<number>();
  for (const [sourceHandle, resultHandle] of input.relation.faceMap) {
    if (input.relation.conflictedSources.has(sourceHandle)) {
      continue;
    }
    const reference = source.faceReferences.get(sourceHandle);
    const origin = sourceFaces.get(sourceHandle);
    const result = resultFaces.get(resultHandle);
    if (!reference || !origin || !result) {
      continue;
    }
    if (!referenceMatchesCandidate(reference, origin)) {
      continue;
    }
    if (
      inspectTopologyWitness('face', result.witness as FaceWitnessV1).status !==
      'supported'
    ) {
      continue;
    }
    if (journalClaims.has(resultHandle)) {
      journalClaims.delete(resultHandle);
      journalConflicted.add(resultHandle);
      continue;
    }
    if (journalConflicted.has(resultHandle)) {
      continue;
    }
    journalClaims.set(resultHandle, { reference });
  }
  // The independent derivation: exact witness equality, unique match only.
  const unchangedClaims = new Map<number, FaceClaim>();
  const unchangedTaken = new Set<string>();
  const resultFacesMatching = witnessMatcher('face', resultFaces.values());
  for (const reference of source.faceReferences.values()) {
    const matches = resultFacesMatching(reference.witness);
    if (matches.length !== 1) {
      continue;
    }
    const match = matches[0]!;
    const key = `face:${match.handle}`;
    if (unchangedTaken.has(key)) {
      continue;
    }
    unchangedTaken.add(key);
    if (!unchangedClaims.has(match.handle)) {
      unchangedClaims.set(match.handle, { reference });
    }
  }

  const publishedIdentities = new Set<string>();
  const identityKey = (reference: FaceTopologyReferenceV5) =>
    `${reference.producingFeatureId}:${reference.lineageName}`;
  const conflictedIdentities = new Set<string>();
  for (const sourceHandle of input.relation.conflictedSources) {
    const reference = source.faceReferences.get(sourceHandle);
    if (reference) {
      conflictedIdentities.add(identityKey(reference));
    }
  }
  const disputed = input.relation.retiredPlacements
    ? retiredReaderDisputes(
        source.faceReferences,
        input.relation.retiredPlacements
      )
    : null;
  // Under the protection a name more than one source face carries is not
  // published at all, by the journal or by an unchanged witness, exactly as
  // on the predicted-carrier route these resizes took before. A saved
  // reference holds only the name: published on one twin's face, it would
  // draw a reference saved on the other's.
  // Keyed by the pair itself: joined with a separator, two different names
  // can read as one.
  const exactIdentity = (reference: FaceTopologyReferenceV5) =>
    JSON.stringify([reference.producingFeatureId, reference.lineageName]);
  const sharedIdentities = new Set<string>();
  if (disputed) {
    const seen = new Set<string>();
    for (const reference of source.faceReferences.values()) {
      const key = exactIdentity(reference);
      (seen.has(key) ? sharedIdentities : seen).add(key);
    }
  }
  const shared = (claim: FaceClaim | undefined) =>
    claim !== undefined && sharedIdentities.has(exactIdentity(claim.reference));
  let carriedJournal = 0;
  let carriedUnchanged = 0;
  let withheld = 0;
  let withheldShared = 0;
  for (const handle of new Set([
    ...journalClaims.keys(),
    ...unchangedClaims.keys()
  ])) {
    const journal = journalClaims.get(handle);
    const unchanged = unchangedClaims.get(handle);
    // A face the two name differently is refused below, with its own
    // diagnostic, whichever name is shared.
    const namedDifferently =
      journal !== undefined &&
      unchanged !== undefined &&
      !sameLineageName(journal.reference, unchanged.reference);
    if (!namedDifferently && (shared(journal) || shared(unchanged))) {
      withheldShared += 1;
      continue;
    }
    if (journal && unchanged) {
      if (!sameLineageName(journal.reference, unchanged.reference)) {
        output.diagnostics.push({
          code: 'hash-only',
          operation: 'direct-edit',
          topologyKind: 'face',
          lineageName: journal.reference.lineageName,
          resultHandles: [handle],
          message: `Direct-edit construction history named a result face ${journal.reference.lineageName} where the measured witnesses named it ${unchanged.reference.lineageName}; neither is published.`
        });
        continue;
      }
      const result = resultFaces.get(handle)!;
      output.faceReferences.set(
        handle,
        transformedFaceReference(
          journal.reference,
          result.witness as FaceWitnessV1
        )
      );
      publishedIdentities.add(identityKey(journal.reference));
      carriedJournal += 1;
      continue;
    }
    if (journal) {
      // Only the journal names this face, so the retired reading can
      // dispute it. A face the unchanged witness names as well was
      // published above: that witness proves it whatever a journal says.
      if (disputed?.(handle, journal.reference)) {
        withheld += 1;
        continue;
      }
      const result = resultFaces.get(handle)!;
      output.faceReferences.set(
        handle,
        transformedFaceReference(
          journal.reference,
          result.witness as FaceWitnessV1
        )
      );
      publishedIdentities.add(identityKey(journal.reference));
      carriedJournal += 1;
      continue;
    }
    const claim = unchangedClaims.get(handle)!;
    // An unchanged match for a CONFLICTED source would republish a name the
    // journal refused, so conflicted sources never ride the fallback.
    if (conflictedIdentities.has(identityKey(claim.reference))) {
      continue;
    }
    output.faceReferences.set(
      handle,
      transformedFaceReference(
        claim.reference,
        resultFaces.get(handle)!.witness as FaceWitnessV1
      )
    );
    publishedIdentities.add(identityKey(claim.reference));
    carriedUnchanged += 1;
  }
  // Edges keep the unchanged-witness carry: the move journal's edge history
  // is out of scope for dimension-edit references, and an edge whose exact
  // witness survived is the same edge by measurement.
  const claimedEdges = new Set<string>();
  const resultEdgesMatching = witnessMatcher('edge', resultEdges.values());
  for (const reference of source.edgeReferences.values()) {
    const matches = resultEdgesMatching(reference.witness);
    if (matches.length !== 1) {
      continue;
    }
    const match = matches[0]!;
    const key = `edge:${match.handle}`;
    if (claimedEdges.has(key)) {
      continue;
    }
    claimedEdges.add(key);
    const inherited = transformedReference(reference, match.witness);
    if (inherited.kind !== 'edge') {
      continue;
    }
    output.edgeReferences.set(match.handle, inherited);
    publishedIdentities.add(
      `${reference.producingFeatureId}:${reference.lineageName}`
    );
    carriedUnchanged += 1;
  }

  const totalReferences =
    source.faceReferences.size + source.edgeReferences.size;
  const omitted = totalReferences - publishedIdentities.size;
  if (omitted > 0) {
    output.diagnostics.push({
      code: 'hash-only',
      operation: 'direct-edit',
      message: `Direct-edit carried ${publishedIdentities.size} semantic references through move-faces construction history (${carriedJournal} journal-mapped, ${carriedUnchanged} unchanged${
        withheld > 0
          ? `, ${withheld} withheld where the retired positional reader placed them differently`
          : ''
      }${
        withheldShared > 0
          ? `, ${withheldShared} withheld because more than one source face carries the name`
          : ''
      }); ${omitted} changed, conflicting or ambiguous references remain hash-only.`
    });
  }
  return output;
}

/**
 * Direct-edit lineage by exact predicted carrier, for an edit that leaves no
 * construction history: the exact sleeve and blend-ladder wall resizes, the
 * analytic cap offsets, blend resizes and removals, and every move the kernel
 * journaled only by inference (ADR-013, H01/M07 amendment of 2026-11-12).
 *
 * The command determines where each analytic face ends up. A face it does
 * not touch stays on its own quantized plane or cylinder; a face it edits is
 * listed in `predicted` with the carrier the command constructs it on, or
 * with `null` when the command does not determine its surface. A named source
 * face's identity crosses only when
 *
 * 1. its reference re-verifies against the source solid's measured witness;
 * 2. no other source face, named or not, predicts the same carrier; and
 * 3. exactly one result face lies on that carrier.
 *
 * The carried reference records the result face's measured witness, never the
 * predicted one. Faces and edges whose exact witness survives unchanged and
 * unique keep the plain unchanged carry alongside; a result face the two
 * routes name differently, or one identity landing on two faces, publishes
 * nothing. A curved analytic face the witness does not encode (a cone, torus
 * or sphere) can be given its exact carrier in `curvedCarriers`; the same
 * three rules then apply, so a chamfer cone a blend removal re-trims keeps its
 * name. Other non-analytic surfaces have no carrier and cross only unchanged.
 * Nothing is matched by proximity or traversal order.
 */
export function deriveRemusPredictedCarrierDirectEditLineage(input: {
  readonly source: RemusLineageState | undefined;
  readonly sourceCandidates: readonly RemusTopologyCandidate[];
  readonly resultCandidates: readonly RemusTopologyCandidate[];
  readonly predicted: ReadonlyMap<number, FaceWitnessV1['analytic'] | null>;
  /**
   * Exact carrier keys, by handle, of the source and result faces whose
   * witness has no analytic term (`analytic.kind === 'none'`) but whose
   * surface is an exact cone, torus or sphere. A source face listed in
   * `predicted` ignores this: the command decides its carrier.
   */
  readonly curvedCarriers?: {
    readonly source: ReadonlyMap<number, string>;
    readonly result: ReadonlyMap<number, string>;
  };
  /**
   * For an inferred journal: where the retired positional reader placed each
   * source face's name. A name is withheld from a face unless that reading
   * agrees, so a saved reference to a misplaced name keeps its exact-witness
   * fallback instead of resolving onto the name's real owner.
   */
  readonly retiredPlacements?: ReadonlyMap<number, number>;
}): RemusLineageState | undefined {
  const { source } = input;
  if (!source) {
    return undefined;
  }
  const output = emptyLineageState();
  output.diagnostics.push(...source.diagnostics);
  const sourceFaces = new Map<number, RemusTopologyCandidate>();
  const predictedKeys = new Map<number, string>();
  const sourcesOnKey = new Map<string, number>();
  for (const candidate of input.sourceCandidates) {
    if (candidate.kind !== 'face') {
      continue;
    }
    sourceFaces.set(candidate.handle, candidate);
    const predicted = input.predicted.has(candidate.handle);
    const analytic = predicted
      ? input.predicted.get(candidate.handle)
      : (candidate.witness as FaceWitnessV1).analytic;
    const key =
      (analytic ? carrierKeyOf(analytic) : null) ??
      (predicted
        ? null
        : (input.curvedCarriers?.source.get(candidate.handle) ?? null));
    if (key === null) {
      continue;
    }
    predictedKeys.set(candidate.handle, key);
    sourcesOnKey.set(key, (sourcesOnKey.get(key) ?? 0) + 1);
  }
  const resultFaces = new Map<number, RemusTopologyCandidate>();
  const resultEdges: RemusTopologyCandidate[] = [];
  const resultsOnKey = new Map<string, number[]>();
  for (const candidate of input.resultCandidates) {
    if (candidate.kind === 'edge') {
      resultEdges.push(candidate);
      continue;
    }
    resultFaces.set(candidate.handle, candidate);
    const key =
      analyticCarrierKey(candidate.witness as FaceWitnessV1) ??
      input.curvedCarriers?.result.get(candidate.handle) ??
      null;
    if (key !== null) {
      resultsOnKey.set(key, [
        ...(resultsOnKey.get(key) ?? []),
        candidate.handle
      ]);
    }
  }
  const identityKey = (reference: TopologyReferenceV5) =>
    `${reference.kind}:${reference.producingFeatureId}:${reference.lineageName}`;
  const identityCounts = new Map<string, number>();
  for (const reference of source.faceReferences.values()) {
    const key = identityKey(reference);
    identityCounts.set(key, (identityCounts.get(key) ?? 0) + 1);
  }

  const claims = new Map<number, FaceTopologyReferenceV5[]>();
  const claim = (handle: number, reference: FaceTopologyReferenceV5) => {
    const existing = claims.get(handle) ?? [];
    if (!existing.some((other) => sameLineageName(other, reference))) {
      claims.set(handle, [...existing, reference]);
    }
  };
  let carrierClaims = 0;
  for (const [handle, reference] of source.faceReferences) {
    if (
      identityCounts.get(identityKey(reference)) !== 1 ||
      !referenceMatchesCandidate(reference, sourceFaces.get(handle))
    ) {
      continue;
    }
    const key = predictedKeys.get(handle);
    const results = key === undefined ? undefined : resultsOnKey.get(key);
    if (key === undefined || sourcesOnKey.get(key) !== 1) {
      continue;
    }
    if (results?.length !== 1) {
      continue;
    }
    claim(results[0]!, reference);
    carrierClaims += 1;
  }
  const resultFacesMatching = witnessMatcher('face', resultFaces.values());
  const unchanged = new Set<string>();
  for (const reference of source.faceReferences.values()) {
    if (identityCounts.get(identityKey(reference)) !== 1) {
      continue;
    }
    const matches = resultFacesMatching(reference.witness);
    if (matches.length === 1) {
      claim(matches[0]!.handle, reference);
      unchanged.add(`${matches[0]!.handle}:${identityKey(reference)}`);
    }
  }

  const handlesByIdentity = new Map<string, Set<number>>();
  for (const [handle, references] of claims) {
    for (const reference of references) {
      const key = identityKey(reference);
      handlesByIdentity.set(
        key,
        new Set([...(handlesByIdentity.get(key) ?? []), handle])
      );
    }
  }
  const disputed = input.retiredPlacements
    ? retiredReaderDisputes(source.faceReferences, input.retiredPlacements)
    : null;
  const vetoedByRetiredReader = (
    handle: number,
    reference: FaceTopologyReferenceV5
  ): boolean =>
    // An unchanged witness proves its face whatever any journal says.
    disputed !== null &&
    !unchanged.has(`${handle}:${identityKey(reference)}`) &&
    disputed(handle, reference);
  const published = new Set<string>();
  let vetoed = 0;
  for (const [handle, references] of claims) {
    const reference = references[0]!;
    if (references.length === 1 && vetoedByRetiredReader(handle, reference)) {
      vetoed += 1;
      continue;
    }
    if (
      references.length !== 1 ||
      handlesByIdentity.get(identityKey(reference))?.size !== 1
    ) {
      output.diagnostics.push({
        code: 'hash-only',
        operation: 'direct-edit',
        topologyKind: 'face',
        lineageName: reference.lineageName,
        resultHandles: [handle],
        message: `Direct-edit carrier and witness evidence disagree about ${references
          .map((other) => other.lineageName)
          .join(', ')}; none is published.`
      });
      continue;
    }
    output.faceReferences.set(
      handle,
      transformedFaceReference(
        reference,
        resultFaces.get(handle)!.witness as FaceWitnessV1
      )
    );
    published.add(identityKey(reference));
  }
  // Edges have no carrier rule: an edge whose exact witness survived, unique,
  // is the same edge by measurement.
  const claimedEdges = new Set<number>();
  const resultEdgesMatching = witnessMatcher('edge', resultEdges);
  for (const reference of source.edgeReferences.values()) {
    const matches = resultEdgesMatching(reference.witness);
    if (matches.length !== 1 || claimedEdges.has(matches[0]!.handle)) {
      continue;
    }
    const inherited = transformedReference(reference, matches[0]!.witness);
    if (inherited.kind !== 'edge') {
      continue;
    }
    claimedEdges.add(matches[0]!.handle);
    output.edgeReferences.set(matches[0]!.handle, inherited);
    published.add(identityKey(inherited));
  }
  const total = source.faceReferences.size + source.edgeReferences.size;
  if (published.size < total) {
    output.diagnostics.push({
      code: 'hash-only',
      operation: 'direct-edit',
      message: `Direct-edit has no construction history; it carried ${published.size} semantic references (${carrierClaims} face claims by exact predicted carrier, ${vetoed} withheld where the retired positional reader placed them differently), and ${total - published.size} changed, ambiguous or non-analytic references remain hash-only.`
    });
  }
  return output;
}

export function remusHashOnlyLineage(
  operation: TopologyLineageOperation,
  reason: string
): RemusLineageState {
  const state = emptyLineageState();
  state.diagnostics.push({
    code: 'hash-only',
    operation,
    message: `${operation} topology has no verified Remus lineage; ADR-011 hash fallback only. ${reason}`
  });
  return state;
}

export function mergeRemusLineageStates(
  states: readonly RemusLineageState[]
): RemusLineageState {
  const merged = emptyLineageState();
  for (const state of states) {
    for (const [handle, reference] of state.faceReferences) {
      merged.faceReferences.set(handle, reference);
    }
    for (const [handle, reference] of state.edgeReferences) {
      merged.edgeReferences.set(handle, reference);
    }
    merged.diagnostics.push(...state.diagnostics);
  }
  return merged;
}

function sameHandleSet(
  actual: readonly number[],
  expected: ReadonlySet<number>
): boolean {
  return (
    actual.length === expected.size &&
    new Set(actual).size === actual.length &&
    actual.every((handle) => expected.has(handle))
  );
}

export function referenceMatchesCandidate(
  reference: FaceTopologyReferenceV5 | undefined,
  candidate: RemusTopologyCandidate | undefined
): reference is FaceTopologyReferenceV5 {
  if (!reference || !candidate || candidate.kind !== 'face') {
    return false;
  }
  const witness = candidate.witness as FaceWitnessV1;
  return (
    reference.currentHash === topologyHashOfWitness('face', witness) &&
    topologyWitnessesEqual('face', reference.witness, witness)
  );
}

/**
 * The same re-verification for an edge: a stored edge reference is trusted
 * only when the operand's own measured edge still carries that exact witness
 * and hash, so a reference its own build had already invalidated cannot
 * travel through a boolean.
 */
function edgeReferenceMatchesCandidate(
  reference: EdgeTopologyReferenceV5 | undefined,
  candidate: RemusTopologyCandidate | undefined
): reference is EdgeTopologyReferenceV5 {
  if (!reference || !candidate || candidate.kind !== 'edge') {
    return false;
  }
  const witness = candidate.witness as EdgeWitnessV1;
  return (
    reference.currentHash === topologyHashOfWitness('edge', witness) &&
    topologyWitnessesEqual('edge', reference.witness, witness)
  );
}

function evolutionPayloadMatches(
  payload: FaceEvolutionPayloadV1,
  sourceSolid: number,
  resultSolid: number,
  sourceFaces: ReadonlySet<number>,
  resultFaces: ReadonlySet<number>
): boolean {
  if (
    payload.schemaVersion !== 1 ||
    payload.source.solid !== sourceSolid ||
    payload.result.solid !== resultSolid ||
    payload.evolution.provenance !== 'construction' ||
    payload.evolution.unresolvedSources.length !== 0 ||
    payload.evolution.unresolvedResults.length !== 0 ||
    !sameHandleSet(payload.source.faces, sourceFaces) ||
    !sameHandleSet(payload.result.faces, resultFaces)
  ) {
    return false;
  }

  const modifiedSources = new Set<number>();
  const modifiedResults = new Set<number>();
  for (const relation of payload.evolution.modified) {
    if (
      modifiedSources.has(relation.source) ||
      !sourceFaces.has(relation.source) ||
      relation.results.length === 0 ||
      new Set(relation.results).size !== relation.results.length ||
      relation.results.some(
        (handle) => !resultFaces.has(handle) || modifiedResults.has(handle)
      )
    ) {
      return false;
    }
    modifiedSources.add(relation.source);
    relation.results.forEach((handle) => modifiedResults.add(handle));
  }

  const deleted = new Set(payload.evolution.deleted);
  if (
    deleted.size !== payload.evolution.deleted.length ||
    [...deleted].some(
      (handle) => !sourceFaces.has(handle) || modifiedSources.has(handle)
    ) ||
    new Set([...modifiedSources, ...deleted]).size !== sourceFaces.size
  ) {
    return false;
  }

  const generatedResults = new Set<number>();
  const generatedPairs = new Set<string>();
  for (const relation of payload.evolution.generated) {
    if (!sourceFaces.has(relation.source) || relation.results.length === 0) {
      return false;
    }
    for (const handle of relation.results) {
      const pair = `${relation.source}:${handle}`;
      if (
        !resultFaces.has(handle) ||
        modifiedResults.has(handle) ||
        generatedPairs.has(pair)
      ) {
        return false;
      }
      generatedPairs.add(pair);
      generatedResults.add(handle);
    }
  }
  return (
    new Set([...modifiedResults, ...generatedResults]).size ===
      resultFaces.size &&
    [...resultFaces].every(
      (handle) => modifiedResults.has(handle) || generatedResults.has(handle)
    )
  );
}

function supportIdentity(reference: FaceTopologyReferenceV5): string {
  return reference.lineageName;
}

/**
 * Convert construction-history claims into exact, handle-bound lineage.
 * Generated blend faces are named by their two verified support identities;
 * malformed, unresolved, or ambiguous evidence publishes no reference.
 */
export function createRemusModifierEvolutionLineage(input: {
  readonly producingFeatureId: FeatureId;
  readonly operation: 'fillet' | 'chamfer' | 'direct-edit';
  readonly payload: FaceEvolutionPayloadV1;
  readonly sourceSolid: number;
  readonly resultSolid: number;
  readonly sourceCandidates: readonly RemusTopologyCandidate[];
  readonly resultCandidates: readonly RemusTopologyCandidate[];
  readonly sourceLineage: RemusLineageState | undefined;
  readonly generatedBlendFaces: ReadonlySet<number>;
  /**
   * Re-trimmed supports (see below): carried with the rest (`include`, a
   * direct edit's default), left out (`exclude`, a fillet's or chamfer's
   * default) or returned alone (`only`). A fillet or chamfer builder merges
   * them `only`, beneath every other name it derives, so a primitive's own
   * modifier roles still win where both name a face.
   */
  readonly trimmedSupports?: 'include' | 'exclude' | 'only';
}): RemusLineageState {
  const trimmedMode =
    input.trimmedSupports ??
    (input.operation === 'direct-edit' ? 'include' : 'exclude');
  const sourceFaces = new Map(
    input.sourceCandidates
      .filter((candidate) => candidate.kind === 'face')
      .map((candidate) => [candidate.handle, candidate] as const)
  );
  const resultFaces = new Map(
    input.resultCandidates
      .filter((candidate) => candidate.kind === 'face')
      .map((candidate) => [candidate.handle, candidate] as const)
  );
  const payloadMatches = (() => {
    try {
      return evolutionPayloadMatches(
        input.payload,
        input.sourceSolid,
        input.resultSolid,
        new Set(sourceFaces.keys()),
        new Set(resultFaces.keys())
      );
    } catch {
      return false;
    }
  })();
  if (
    sourceFaces.size !==
      input.sourceCandidates.filter((candidate) => candidate.kind === 'face')
        .length ||
    resultFaces.size !==
      input.resultCandidates.filter((candidate) => candidate.kind === 'face')
        .length ||
    !payloadMatches
  ) {
    return remusHashOnlyLineage(
      input.operation,
      'The face-evolution payload did not match the exact production source and result domains.'
    );
  }

  const generatedSources = new Map<number, Set<number>>();
  for (const relation of input.payload.evolution.generated) {
    for (const result of relation.results) {
      const sources = generatedSources.get(result) ?? new Set<number>();
      sources.add(relation.source);
      generatedSources.set(result, sources);
    }
  }
  const assignments: RemusSemanticAssignment[] = [];
  for (const resultHandle of input.generatedBlendFaces) {
    const resultCandidate = resultFaces.get(resultHandle);
    const sources = [...(generatedSources.get(resultHandle) ?? [])];
    const requiredSourceCount = input.operation === 'direct-edit' ? 1 : 2;
    if (
      !resultCandidate ||
      sources.length < requiredSourceCount ||
      sources.length > 2
    ) {
      continue;
    }
    const references = sources.flatMap((handle) => {
      const reference = input.sourceLineage?.faceReferences.get(handle);
      return referenceMatchesCandidate(reference, sourceFaces.get(handle))
        ? [reference]
        : [];
    });
    const identities = references.map(supportIdentity).sort();
    if (
      references.length !== sources.length ||
      new Set(identities).size !== identities.length
    ) {
      continue;
    }
    assignments.push({
      ...resultCandidate,
      lineageName:
        input.operation === 'direct-edit'
          ? `direct-edit.resize-blend.band.${identities.join('|')}`
          : `modifier.${input.operation}.face.band-between.${identities.join('|')}`
    });
  }

  const sourceIdentityCounts = new Map<string, number>();
  const identityKey = (reference: FaceTopologyReferenceV5) =>
    `${reference.producingFeatureId}:${reference.lineageName}`;
  for (const reference of input.sourceLineage?.faceReferences.values() ?? []) {
    const key = identityKey(reference);
    sourceIdentityCounts.set(key, (sourceIdentityCounts.get(key) ?? 0) + 1);
  }

  // A blend or chamfer re-trims each support it rolls against, and a
  // resize-to-zero re-trims them back, yet every support stays a one-to-one
  // construction result. Carry its identity, re-witnessed, only when the
  // kernel's evolution names exactly one result and the stored source witness
  // still verifies; split, merge, stale and ambiguous claims stay hash-only.
  // Without this a chamfer band trimmed by a later fillet loses the name that
  // ties it to its Chamfer, so it can no longer be picked, edited or deleted.
  const trimmedSupports = new Map<
    number,
    { reference: FaceTopologyReferenceV5; candidate: RemusTopologyCandidate }
  >();
  const trimmedConflicted = new Set<number>();
  for (const relation of trimmedMode === 'exclude'
    ? []
    : input.payload.evolution.modified) {
    if (relation.results.length !== 1) continue;
    const reference = input.sourceLineage?.faceReferences.get(relation.source);
    const source = sourceFaces.get(relation.source);
    const candidate = resultFaces.get(relation.results[0]!);
    if (
      !reference ||
      !source ||
      !candidate ||
      !referenceMatchesCandidate(reference, source) ||
      sourceIdentityCounts.get(identityKey(reference)) !== 1 ||
      inspectTopologyWitness('face', candidate.witness as FaceWitnessV1)
        .status !== 'supported' ||
      trimmedSupports.has(candidate.handle) ||
      trimmedConflicted.has(candidate.handle)
    ) {
      if (candidate && trimmedSupports.has(candidate.handle)) {
        trimmedSupports.delete(candidate.handle);
        trimmedConflicted.add(candidate.handle);
      }
      continue;
    }
    trimmedSupports.set(candidate.handle, { reference, candidate });
  }
  if (trimmedMode === 'only') {
    const trimmed = emptyLineageState();
    for (const { reference, candidate } of trimmedSupports.values()) {
      trimmed.faceReferences.set(
        candidate.handle,
        transformedFaceReference(reference, candidate.witness as FaceWitnessV1)
      );
    }
    return trimmed;
  }

  const state = createRemusSemanticLineage(
    input.producingFeatureId,
    input.operation,
    assignments
  );
  for (const { reference, candidate } of trimmedSupports.values()) {
    state.faceReferences.set(
      candidate.handle,
      transformedFaceReference(reference, candidate.witness as FaceWitnessV1)
    );
  }
  // A later modifier must not steal an unchanged face from its original
  // feature. Construction history and the unchanged witness must both agree.
  for (const relation of input.payload.evolution.modified) {
    if (relation.results.length !== 1) continue;
    const handle = relation.results[0]!;
    const reference = input.sourceLineage?.faceReferences.get(relation.source);
    const candidate = resultFaces.get(handle);
    if (
      !referenceMatchesCandidate(reference, sourceFaces.get(relation.source)) ||
      !candidate ||
      !referenceMatchesCandidate(reference, candidate)
    )
      continue;
    if (sourceIdentityCounts.get(identityKey(reference)) !== 1) continue;
    state.faceReferences.set(handle, { ...reference });
  }
  return state;
}

export function matrixIsRigid(matrix: readonly number[]): boolean {
  if (
    matrix.length !== 16 ||
    matrix.some((value) => !Number.isFinite(value)) ||
    Math.abs(matrix[12]!) > MATRIX_EPSILON ||
    Math.abs(matrix[13]!) > MATRIX_EPSILON ||
    Math.abs(matrix[14]!) > MATRIX_EPSILON ||
    Math.abs(matrix[15]! - 1) > MATRIX_EPSILON
  ) {
    return false;
  }
  const columns = [
    [matrix[0]!, matrix[4]!, matrix[8]!],
    [matrix[1]!, matrix[5]!, matrix[9]!],
    [matrix[2]!, matrix[6]!, matrix[10]!]
  ];
  for (let index = 0; index < 3; index += 1) {
    const column = columns[index]!;
    const length = Math.hypot(...column);
    if (Math.abs(length - 1) > MATRIX_EPSILON) {
      return false;
    }
    for (let other = index + 1; other < 3; other += 1) {
      const candidate = columns[other]!;
      const dot =
        column[0]! * candidate[0]! +
        column[1]! * candidate[1]! +
        column[2]! * candidate[2]!;
      if (Math.abs(dot) > MATRIX_EPSILON) {
        return false;
      }
    }
  }
  const determinant =
    matrix[0]! * (matrix[5]! * matrix[10]! - matrix[6]! * matrix[9]!) -
    matrix[1]! * (matrix[4]! * matrix[10]! - matrix[6]! * matrix[8]!) +
    matrix[2]! * (matrix[4]! * matrix[9]! - matrix[5]! * matrix[8]!);
  return Math.abs(determinant - 1) <= MATRIX_EPSILON;
}

/** Uniform positive scale preserves analytic carriers; shear and reflection do not. */
function matrixUniformScale(matrix: readonly number[]): number | null {
  const scale = Math.hypot(
    matrix[0] ?? NaN,
    matrix[4] ?? NaN,
    matrix[8] ?? NaN
  );
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const rigid = [...matrix];
  for (const index of [0, 1, 2, 4, 5, 6, 8, 9, 10])
    rigid[index] = rigid[index]! / scale;
  return matrixIsRigid(rigid) ? scale : null;
}

function transformCoordinatePoint(
  point: QuantizedTopologyPoint,
  matrix: readonly number[]
): QuantizedTopologyPoint {
  const x = point[0] * GEOMETRY_LINEAR_TOLERANCE;
  const y = point[1] * GEOMETRY_LINEAR_TOLERANCE;
  const z = point[2] * GEOMETRY_LINEAR_TOLERANCE;
  return [
    Math.round(
      (matrix[0]! * x + matrix[1]! * y + matrix[2]! * z + matrix[3]!) /
        GEOMETRY_LINEAR_TOLERANCE
    ),
    Math.round(
      (matrix[4]! * x + matrix[5]! * y + matrix[6]! * z + matrix[7]!) /
        GEOMETRY_LINEAR_TOLERANCE
    ),
    Math.round(
      (matrix[8]! * x + matrix[9]! * y + matrix[10]! * z + matrix[11]!) /
        GEOMETRY_LINEAR_TOLERANCE
    )
  ];
}

function canonicalDirection(direction: QuantizedTopologyPoint): {
  direction: QuantizedTopologyPoint;
  flipped: boolean;
} {
  const flipped =
    direction[0] < 0 ||
    (direction[0] === 0 &&
      (direction[1] < 0 || (direction[1] === 0 && direction[2] < 0)));
  return {
    direction: flipped
      ? [-direction[0], -direction[1], -direction[2]]
      : direction,
    flipped
  };
}

function rotateDirection(
  direction: QuantizedTopologyPoint,
  matrix: readonly number[]
) {
  const x = direction[0] / DIRECTION_SCALE;
  const y = direction[1] / DIRECTION_SCALE;
  const z = direction[2] / DIRECTION_SCALE;
  const scale = Math.hypot(matrix[0]!, matrix[4]!, matrix[8]!);
  return canonicalDirection([
    Math.round(
      ((matrix[0]! * x + matrix[1]! * y + matrix[2]! * z) / scale) *
        DIRECTION_SCALE
    ),
    Math.round(
      ((matrix[4]! * x + matrix[5]! * y + matrix[6]! * z) / scale) *
        DIRECTION_SCALE
    ),
    Math.round(
      ((matrix[8]! * x + matrix[9]! * y + matrix[10]! * z) / scale) *
        DIRECTION_SCALE
    )
  ]);
}

function transformFaceWitness(
  witness: FaceWitnessV1,
  matrix: readonly number[],
  scale: number
): FaceWitnessV1 {
  let analytic: FaceWitnessV1['analytic'];
  switch (witness.analytic.kind) {
    case 'none':
      analytic = witness.analytic;
      break;
    case 'plane': {
      const rotated = rotateDirection(witness.analytic.normal, matrix);
      const directionSign = rotated.flipped ? -1 : 1;
      const translationDot =
        directionSign *
        ((rotated.direction[0] / DIRECTION_SCALE) * matrix[3]! +
          (rotated.direction[1] / DIRECTION_SCALE) * matrix[7]! +
          (rotated.direction[2] / DIRECTION_SCALE) * matrix[11]!);
      const rawOffset =
        Math.round(witness.analytic.offset * scale) +
        Math.round(translationDot / GEOMETRY_LINEAR_TOLERANCE);
      analytic = {
        kind: 'plane',
        normal: rotated.direction,
        offset: rotated.flipped ? -rawOffset : rawOffset
      };
      break;
    }
    case 'cylinder': {
      const axis = rotateDirection(witness.analytic.axis, matrix).direction;
      const movedFoot = transformCoordinatePoint(
        witness.analytic.axisFoot,
        matrix
      );
      const alongNumerator =
        movedFoot[0] * axis[0] +
        movedFoot[1] * axis[1] +
        movedFoot[2] * axis[2];
      analytic = {
        kind: 'cylinder',
        axis,
        axisFoot: [
          Math.round(
            movedFoot[0] - (alongNumerator * axis[0]) / DIRECTION_SCALE ** 2
          ),
          Math.round(
            movedFoot[1] - (alongNumerator * axis[1]) / DIRECTION_SCALE ** 2
          ),
          Math.round(
            movedFoot[2] - (alongNumerator * axis[2]) / DIRECTION_SCALE ** 2
          )
        ],
        radius: Math.round(witness.analytic.radius * scale)
      };
      break;
    }
  }
  return {
    ...witness,
    perimeter: Math.round(witness.perimeter * scale),
    centroid: witness.centroid
      ? transformCoordinatePoint(witness.centroid, matrix)
      : null,
    analytic
  };
}

export function transformRemusWitness(
  kind: TopologyKind,
  witness: TopologyWitnessV1,
  matrix: readonly number[]
): TopologyWitnessV1 | null {
  const scale = matrixUniformScale(matrix);
  if (scale === null) return null;
  if (kind === 'face') {
    return transformFaceWitness(witness as FaceWitnessV1, matrix, scale);
  }
  const edge = witness as EdgeWitnessV1;
  if (edge.closed) {
    return {
      ...edge,
      length: Math.round(edge.length * scale),
      center: transformCoordinatePoint(edge.center, matrix),
      axis: edge.axis ? rotateDirection(edge.axis, matrix).direction : null
    };
  }
  const endpoints = edge.endpoints
    .map((point) => transformCoordinatePoint(point, matrix))
    .sort((left, right) => {
      for (let index = 0; index < 3; index += 1) {
        const difference = left[index]! - right[index]!;
        if (difference !== 0) {
          return difference;
        }
      }
      return 0;
    }) as [QuantizedTopologyPoint, QuantizedTopologyPoint];
  return {
    ...edge,
    length: Math.round(edge.length * scale),
    endpoints,
    midpoint: transformCoordinatePoint(edge.midpoint, matrix)
  };
}

function transformedReference(
  reference: TopologyReferenceV5,
  witness: TopologyWitnessV1
): TopologyReferenceV5 {
  return reference.kind === 'edge'
    ? {
        ...reference,
        currentHash: topologyHashOfWitness('edge', witness as EdgeWitnessV1),
        witness: witness as EdgeWitnessV1
      }
    : {
        ...reference,
        currentHash: topologyHashOfWitness('face', witness as FaceWitnessV1),
        witness: witness as FaceWitnessV1
      };
}

/**
 * Inherits transform lineage only through unique exact transformed witnesses.
 * Deletion, split, merge, and generated-result conditions are reported and
 * left unreferenced rather than repaired by proximity or traversal order.
 */
export function propagateRemusRigidTransformLineage(
  source: RemusLineageState,
  results: readonly RemusTopologyCandidate[],
  matrix: readonly number[],
  allowUniformScale = false,
  resolveTie?: WitnessTieResolver
): RemusLineageState {
  const output = emptyLineageState();
  output.diagnostics.push(...source.diagnostics);
  if (
    matrixUniformScale(matrix) === null ||
    (!allowUniformScale && !matrixIsRigid(matrix))
  ) {
    output.diagnostics.push({
      code: 'invalid-transform',
      operation: 'rigid-transform',
      message:
        'Transform lineage requires a finite, right-handed rigid or uniform-scale matrix.'
    });
    return output;
  }

  const claimed = new Map<
    string,
    { handle: number; reference: TopologyReferenceV5 }[]
  >();
  const sources: [number, TopologyReferenceV5][] = [
    ...source.faceReferences.entries(),
    ...source.edgeReferences.entries()
  ];
  for (const [sourceHandle, reference] of sources) {
    const expected = transformRemusWitness(
      reference.kind,
      reference.witness,
      matrix
    );
    if (!expected) {
      continue;
    }
    let matches = results.filter(
      (candidate) =>
        candidate.kind === reference.kind &&
        // Near-equality, not exact: the expected witness carries quantized
        // rotation noise. Uniqueness below keeps the band fail-closed.
        topologyWitnessesNearlyEqual(
          reference.kind,
          expected,
          candidate.witness
        )
    );
    if (matches.length > 1 && resolveTie) {
      const chosen = resolveTie(
        reference.kind,
        sourceHandle,
        matches.map((candidate) => candidate.handle)
      );
      const resolved = matches.filter(
        (candidate) => candidate.handle === chosen
      );
      if (resolved.length === 1) matches = resolved;
    }
    if (matches.length === 0) {
      output.diagnostics.push({
        code: 'transform-deleted',
        operation: 'rigid-transform',
        topologyKind: reference.kind,
        lineageName: reference.lineageName,
        message: `Transform result deleted lineage ${reference.lineageName}.`
      });
      continue;
    }
    if (matches.length > 1) {
      output.diagnostics.push({
        code: 'transform-split',
        operation: 'rigid-transform',
        topologyKind: reference.kind,
        lineageName: reference.lineageName,
        resultHandles: matches.map((candidate) => candidate.handle),
        message: `Transform lineage ${reference.lineageName} split into multiple exact results.`
      });
      continue;
    }
    const match = matches[0]!;
    const verification = verifyTopologyEvolution({
      operation: 'rigid-transform',
      kind: reference.kind,
      sourceWitness: reference.witness,
      resultWitness: match.witness,
      relation: { kind: 'known-transform', expectedResultWitness: expected }
    });
    if (verification.status !== 'verified') {
      output.diagnostics.push({
        code: 'invalid-transform',
        operation: 'rigid-transform',
        topologyKind: reference.kind,
        lineageName: reference.lineageName,
        resultHandles: [match.handle],
        message: `Transform lineage ${reference.lineageName} failed exact witness verification.`
      });
      continue;
    }
    const resultKey = `${reference.kind}:${match.handle}`;
    const claims = claimed.get(resultKey) ?? [];
    claims.push({
      handle: match.handle,
      reference: transformedReference(reference, match.witness)
    });
    claimed.set(resultKey, claims);
  }

  for (const claims of claimed.values()) {
    if (claims.length !== 1) {
      output.diagnostics.push({
        code: 'transform-merge',
        operation: 'rigid-transform',
        topologyKind: claims[0]!.reference.kind,
        resultHandles: [claims[0]!.handle],
        message: `Multiple source lineages merged into one transform result ${claims[0]!.reference.kind}.`
      });
      continue;
    }
    const claim = claims[0]!;
    if (claim.reference.kind === 'edge') {
      output.edgeReferences.set(claim.handle, claim.reference);
    } else {
      output.faceReferences.set(claim.handle, claim.reference);
    }
  }
  return output;
}

export interface RemusEvolutionPayload {
  readonly solid: number;
  readonly evolution: {
    readonly modified: ReadonlyMap<number, readonly number[]>;
    readonly generated: ReadonlyMap<number, readonly number[]>;
    readonly deleted: readonly number[];
  };
}

function decodeHandleArray(value: unknown, label: string): number[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (candidate) =>
        !Number.isSafeInteger(candidate) || (candidate as number) < 0
    )
  ) {
    throw new Error(`${label} must be an array of non-negative safe integers.`);
  }
  return value as number[];
}

function decodeHandleMap(value: unknown, label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  const result = new Map<number, number[]>();
  for (const [key, handles] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) {
      throw new Error(`${label} contains a non-handle key.`);
    }
    const handle = Number(key);
    if (!Number.isSafeInteger(handle) || result.has(handle)) {
      throw new Error(`${label} contains a duplicate or unsafe handle key.`);
    }
    result.set(handle, decodeHandleArray(handles, `${label}.${key}`));
  }
  return result;
}

function sameIntegerSet(left: ReadonlySet<number>, right: ReadonlySet<number>) {
  return (
    left.size === right.size && [...left].every((value) => right.has(value))
  );
}

/**
 * Strict decoder for the pinned runtime's undeclared deletion channel.
 *
 * A payload is accepted only when it names the actual production result and
 * proves complete, disjoint source and result partitions. Callers must not
 * downgrade a rejection to an empty deletion set.
 */
export function decodeVerifiedRemusEvolution(
  value: unknown,
  expected: {
    readonly resultSolid: number;
    readonly sourceFaces: readonly number[];
    readonly resultFaces: readonly number[];
  }
): RemusEvolutionPayload {
  try {
    if (typeof value !== 'string') {
      throw new Error('Evolution payload must be JSON text.');
    }
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Evolution payload root must be an object.');
    }
    const root = decoded as Record<string, unknown>;
    if (root.solid !== expected.resultSolid) {
      throw new Error('Evolution payload does not name the production result.');
    }
    if (
      !root.evolution ||
      typeof root.evolution !== 'object' ||
      Array.isArray(root.evolution)
    ) {
      throw new Error('Evolution payload has no evolution record.');
    }
    const evolution = root.evolution as Record<string, unknown>;
    const modified = decodeHandleMap(evolution.modified, 'modified');
    const generated = decodeHandleMap(evolution.generated, 'generated');
    const deleted = decodeHandleArray(evolution.deleted, 'deleted');
    const sourceSet = new Set(expected.sourceFaces);
    const resultSet = new Set(expected.resultFaces);
    if (
      sourceSet.size !== expected.sourceFaces.length ||
      resultSet.size !== expected.resultFaces.length
    ) {
      throw new Error('Expected source/result faces must be unique.');
    }
    const modifiedSources = new Set(modified.keys());
    if (
      [...modified.values(), ...generated.values()].some(
        (handles) => handles.length === 0
      ) ||
      [...generated.keys()].some((handle) => !sourceSet.has(handle))
    ) {
      throw new Error(
        'Modified/generated channels must map source faces to non-empty outputs.'
      );
    }
    const deletedSet = new Set(deleted);
    if (deletedSet.size !== deleted.length) {
      throw new Error('Deleted faces must be unique.');
    }
    if (
      [...modifiedSources].some(
        (handle) => !sourceSet.has(handle) || deletedSet.has(handle)
      ) ||
      [...deletedSet].some((handle) => !sourceSet.has(handle)) ||
      !sameIntegerSet(new Set([...modifiedSources, ...deletedSet]), sourceSet)
    ) {
      throw new Error(
        'Modified and deleted channels do not partition sources.'
      );
    }
    const outputs = [
      ...[...modified.values()].flat(),
      ...[...generated.values()].flat()
    ];
    const outputSet = new Set(outputs);
    if (
      outputSet.size !== outputs.length ||
      outputs.some((handle) => !resultSet.has(handle)) ||
      !sameIntegerSet(outputSet, resultSet)
    ) {
      throw new Error(
        'Modified and generated channels do not partition results.'
      );
    }
    return {
      solid: expected.resultSolid,
      evolution: { modified, generated, deleted }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid payload';
    throw new Error(`Remus evolution rejected: ${message}`, { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Boolean entity evolution (K05)
// ---------------------------------------------------------------------------

/**
 * The kernel's boolean entity-evolution record, decoded.
 *
 * `cutWithEntityEvolution` / `fuseWithEntityEvolution` /
 * `intersectWithEntityEvolution` return
 * `{"solid", "evolution": {"faces", "edges", "vertices"}}`, where a face entry
 * is `{face, source}` and an edge entry carries one of four events:
 * `preserved` / `modified` (with the operand edge in `from`), `generated`
 * (with the two generating operand faces) and `unresolved`.
 *
 * `unresolved` is the kernel honestly declining, and is kept as its own set so
 * it can never be mistaken for evidence. Vertices are decoded away: nothing in
 * the document addresses a vertex by name.
 */
export interface RemusBooleanEdgeEvolution {
  /** Result edge handle to the operand edge it is unchanged from. */
  readonly preserved: ReadonlyMap<number, number>;
  /** Result edge handle to the operand edge it was cut down from. */
  readonly modified: ReadonlyMap<number, number>;
  /** Result edge handle to the two operand faces whose intersection made it. */
  readonly generated: ReadonlyMap<number, readonly [number, number]>;
  /** Result edges the kernel declined to trace. These stay hash-only. */
  readonly unresolved: ReadonlySet<number>;
}

export interface RemusBooleanEntityEvolution {
  readonly solid: number;
  /** Result face handle to the operand face it came from. */
  readonly faces: ReadonlyMap<number, number>;
  readonly edges: RemusBooleanEdgeEvolution;
}

function decodeHandleField(
  record: Record<string, unknown>,
  field: string,
  label: string
): number {
  const value = record[field];
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must name a non-negative ${field} handle.`);
  }
  return value as number;
}

/**
 * Strict decoder for the boolean entity-evolution payload.
 *
 * Every violation throws. An unrecognised edge event throws too: a kernel that
 * grows a fifth event must make the caller decline the whole payload and fall
 * back, not silently drop the entries it does not understand.
 */
export function decodeRemusBooleanEntityEvolution(
  value: unknown
): RemusBooleanEntityEvolution {
  try {
    if (typeof value !== 'string') {
      throw new Error('Boolean evolution payload must be JSON text.');
    }
    const decoded: unknown = JSON.parse(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Boolean evolution root must be an object.');
    }
    const root = decoded as Record<string, unknown>;
    const solid = decodeHandleField(root, 'solid', 'Boolean evolution');
    if (
      !root.evolution ||
      typeof root.evolution !== 'object' ||
      Array.isArray(root.evolution)
    ) {
      throw new Error('Boolean evolution has no evolution record.');
    }
    const evolution = root.evolution as Record<string, unknown>;
    if (!Array.isArray(evolution.faces) || !Array.isArray(evolution.edges)) {
      throw new Error('Boolean evolution must carry face and edge arrays.');
    }
    const faces = new Map<number, number>();
    for (const entry of evolution.faces) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('Boolean evolution face entry must be an object.');
      }
      const record = entry as Record<string, unknown>;
      const face = decodeHandleField(record, 'face', 'Face evolution entry');
      const source = decodeHandleField(
        record,
        'source',
        'Face evolution entry'
      );
      if (faces.has(face)) {
        throw new Error(`Face evolution names result face ${face} twice.`);
      }
      faces.set(face, source);
    }
    const preserved = new Map<number, number>();
    const modified = new Map<number, number>();
    const generated = new Map<number, readonly [number, number]>();
    const unresolved = new Set<number>();
    const seenEdges = new Set<number>();
    for (const entry of evolution.edges) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('Boolean evolution edge entry must be an object.');
      }
      const record = entry as Record<string, unknown>;
      const edge = decodeHandleField(record, 'edge', 'Edge evolution entry');
      if (seenEdges.has(edge)) {
        throw new Error(`Edge evolution names result edge ${edge} twice.`);
      }
      seenEdges.add(edge);
      switch (record.event) {
        case 'preserved':
          preserved.set(
            edge,
            decodeHandleField(record, 'from', 'Preserved edge')
          );
          break;
        case 'modified':
          modified.set(
            edge,
            decodeHandleField(record, 'from', 'Modified edge')
          );
          break;
        case 'generated':
          generated.set(edge, [
            decodeHandleField(record, 'faceA', 'Generated edge'),
            decodeHandleField(record, 'faceB', 'Generated edge')
          ]);
          break;
        case 'unresolved':
          unresolved.add(edge);
          break;
        default:
          throw new Error(
            `Edge evolution carries an unknown event ${JSON.stringify(record.event)}.`
          );
      }
    }
    return {
      solid,
      faces,
      edges: { preserved, modified, generated, unresolved }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid payload';
    throw new Error(`Remus boolean evolution rejected: ${message}`, {
      cause: error
    });
  }
}

/** Which operand slot an operand-side handle belongs to, and its evidence. */
interface OperandEntity {
  readonly slot: string;
  readonly candidate: RemusTopologyCandidate;
  readonly reference: TopologyReferenceV5 | undefined;
}

export interface RemusBooleanOperand {
  readonly lineage: RemusLineageState | undefined;
  readonly candidates: readonly RemusTopologyCandidate[];
  readonly role?: 'target' | 'tool';
}

function operandSlot(operand: RemusBooleanOperand, index: number): string {
  return operand.role ?? `operand.${index}`;
}

/**
 * Boolean lineage from the kernel's own entity evolution (roadmap K05).
 *
 * The kernel names, for every face of the result, the operand face it came
 * from — including the two cases the analytic-carrier rule
 * ({@link deriveRemusBooleanCarrierLineage}) has to decline because the
 * geometry alone cannot separate them: two named operand faces lying on one
 * quantized carrier (two bodies flush on the same plane), and one carrier
 * holding several result faces (two equal-height bosses whose caps share a
 * plane). That is the whole reason a face pick downstream of a boolean broke
 * on an upstream edit.
 *
 * The kernel's claim is candidate evidence, not the answer. Every published
 * name has to clear three independent checks:
 *
 * 1. The payload must name the actual production result and partition it: the
 *    reported result faces must be exactly the measured result faces. A
 *    payload that does not is refused whole, never used in part.
 * 2. The operand reference it carries has to re-verify against the operand's
 *    own measured witness, so a reference the operand's build had already
 *    invalidated cannot travel.
 * 3. The transition itself has to satisfy the ADR-013 boolean witness
 *    relation: the result face must lie on the same exact analytic carrier as
 *    its claimed source. A claim that fails publishes nothing and says so.
 *
 * A source the kernel maps to more than one result face is a genuine split —
 * a slot cut across a plate's top leaves two faces both honestly descended
 * from the top — and neither piece is "the" original, so nothing is published.
 * Faces with no analytic carrier (free-form surfaces) cannot be verified under
 * ADR-013 and stay hash-only, exactly as the carrier rule leaves them. A cone
 * face is carried only when its exact witness is unchanged: the boolean did
 * not touch it (a bore down a frustum's axis), so nothing needs a carrier.
 *
 * Edges are carried for the `preserved` and `modified` events, and only when
 * the result edge's witness is exactly the operand edge's: that is the kernel
 * naming the source and the measurement independently agreeing the boolean
 * left the edge's geometry alone. The kernel reports `modified` for an edge
 * whose neighbouring face it re-trimmed, which says nothing about the edge
 * itself; a `modified` edge whose witness did change stays hash-only, as the
 * event intends. `generated` edges have no source and `unresolved` is the
 * kernel declining, so both stay hash-only.
 */
export function deriveRemusBooleanEvolutionLineage(input: {
  readonly producingFeatureId: FeatureId;
  readonly evolution: RemusBooleanEntityEvolution;
  /**
   * The boolean the payload describes. A generated full circle is named only
   * when it is known, and the name carries it (#2510): the rim a cut leaves
   * where a bore meets a floor and the foot a fuse leaves where a post meets
   * that floor lie between the same two faces, with the same hash, and must
   * not share a name, or a Subtract edited into a Union would hand a hole
   * callout's bore rim to the post.
   */
  readonly operation?: 'cut' | 'fuse' | 'intersect';
  /** The solid the production path actually built, pre-unification. */
  readonly resultSolid: number;
  readonly operands: readonly RemusBooleanOperand[];
  readonly resultCandidates: readonly RemusTopologyCandidate[];
  /**
   * Exact spheres of the operand and result sphere faces, by handle. The
   * frozen face witness has no sphere term, so without these a sphere face
   * has no carrier to verify a claim against and stays unnamed.
   */
  readonly sphereCarriers?: ReadonlyMap<number, QuantizedSphereCarrier>;
}): RemusLineageState {
  const { evolution } = input;
  const sphereCarriers: ReadonlyMap<number, QuantizedSphereCarrier> =
    input.sphereCarriers ?? new Map();
  if (evolution.solid !== input.resultSolid) {
    return remusHashOnlyLineage(
      'boolean',
      'The boolean evolution payload does not name the production result.'
    );
  }
  const operandFaces = new Map<number, OperandEntity>();
  const operandEdges = new Map<number, OperandEntity>();
  input.operands.forEach((operand, index) => {
    const slot = operandSlot(operand, index);
    for (const candidate of operand.candidates) {
      const target = candidate.kind === 'edge' ? operandEdges : operandFaces;
      if (target.has(candidate.handle)) {
        // Two operands claiming one handle would make the slot a guess.
        target.set(candidate.handle, {
          slot,
          candidate,
          reference: undefined
        });
        continue;
      }
      target.set(candidate.handle, {
        slot,
        candidate,
        reference:
          candidate.kind === 'edge'
            ? operand.lineage?.edgeReferences.get(candidate.handle)
            : operand.lineage?.faceReferences.get(candidate.handle)
      });
    }
  });

  const resultFaces = new Map<number, RemusTopologyCandidate>();
  const resultEdges = new Map<number, RemusTopologyCandidate>();
  for (const candidate of input.resultCandidates) {
    (candidate.kind === 'edge' ? resultEdges : resultFaces).set(
      candidate.handle,
      candidate
    );
  }

  const domainsAgree =
    evolution.faces.size === resultFaces.size &&
    [...evolution.faces.keys()].every((handle) => resultFaces.has(handle)) &&
    [...evolution.faces.values()].every((handle) => operandFaces.has(handle));
  if (!domainsAgree) {
    return remusHashOnlyLineage(
      'boolean',
      'The boolean evolution payload did not partition the measured result faces over the measured operand faces.'
    );
  }

  const diagnostics: RemusLineageDiagnostic[] = [];
  const assignments: RemusSemanticAssignment[] = [];
  const sourceUse = new Map<number, number>();
  for (const source of evolution.faces.values()) {
    sourceUse.set(source, (sourceUse.get(source) ?? 0) + 1);
  }
  for (const [resultHandle, sourceHandle] of evolution.faces) {
    const result = resultFaces.get(resultHandle)!;
    const origin = operandFaces.get(sourceHandle)!;
    const reference = origin.reference;
    if (
      reference?.kind !== 'face' ||
      !referenceMatchesCandidate(reference, origin.candidate)
    ) {
      continue;
    }
    if (sourceUse.get(sourceHandle) !== 1) {
      diagnostics.push({
        code: 'boolean-split-source',
        operation: 'boolean',
        topologyKind: 'face',
        lineageName: reference.lineageName,
        sourceHandle,
        resultHandles: [...evolution.faces]
          .filter(([, source]) => source === sourceHandle)
          .map(([handle]) => handle),
        message: `Boolean split lineage ${reference.lineageName} into ${sourceUse.get(sourceHandle)} result faces.`
      });
      continue;
    }
    const verification = verifyTopologyEvolution({
      operation: 'boolean',
      kind: 'face',
      sourceWitness: reference.witness,
      resultWitness: result.witness,
      relation: { kind: 'analytic-carrier' }
    });
    // The same relation for a sphere face, held against the kernel's exact
    // sphere because the witness has no sphere term to compare.
    const sphereVerified =
      reference.witness.surfaceType === 'sphere' &&
      (result.witness as FaceWitnessV1).surfaceType === 'sphere' &&
      sameSphereCarrier(
        sphereCarriers.get(sourceHandle),
        sphereCarriers.get(resultHandle)
      );
    // A cone face, whose witness has no carrier term either, only when the
    // boolean left it exactly as it was: the bored frustum's wall (#2200).
    const coneUntouched =
      reference.witness.surfaceType === 'cone' &&
      verifyTopologyEvolution({
        operation: 'boolean',
        kind: 'face',
        sourceWitness: reference.witness,
        resultWitness: result.witness,
        relation: { kind: 'unchanged' }
      }).status === 'verified';
    if (
      verification.status !== 'verified' &&
      !sphereVerified &&
      !coneUntouched
    ) {
      diagnostics.push({
        code: 'boolean-evolution-unverified',
        operation: 'boolean',
        topologyKind: 'face',
        lineageName: reference.lineageName,
        sourceHandle,
        resultHandles: [resultHandle],
        message: `Boolean evolution claimed ${reference.lineageName} for a result face that does not share its exact analytic carrier.`
      });
      continue;
    }
    assignments.push({
      ...result,
      lineageName: `boolean.face.${origin.slot}.${reference.lineageName}`
    });
  }

  const reportedEdges = new Set([
    ...evolution.edges.preserved.keys(),
    ...evolution.edges.modified.keys(),
    ...evolution.edges.generated.keys(),
    ...evolution.edges.unresolved
  ]);
  const edgeDomainAgrees =
    reportedEdges.size === resultEdges.size &&
    [...reportedEdges].every((handle) => resultEdges.has(handle));
  if (!edgeDomainAgrees) {
    diagnostics.push({
      code: 'invalid-evolution-payload',
      operation: 'boolean',
      topologyKind: 'edge',
      message:
        'The boolean evolution payload did not cover the measured result edges; edge provenance stays hash-only.'
    });
  } else {
    // `preserved` and `modified` both name a source edge, and both are held
    // to the same unchanged-witness relation. The kernel says `modified` for
    // an edge whose neighbouring face it re-trimmed even when the edge's own
    // geometry is untouched — the front corners of an L-bracket's base plate
    // after the wall is fused onto its back — and an identical exact witness
    // is the measurement independently agreeing the edge is the same one. A
    // `modified` edge whose witness did change is exactly what the event is
    // for and stays hash-only, silently: unlike `preserved`, a changed
    // witness there is the kernel being right, not a claim to refuse. A
    // source named for more than one result edge is a split, and no piece is
    // the original.
    const sourceUse = new Map<number, number>();
    for (const events of [
      evolution.edges.preserved,
      evolution.edges.modified
    ]) {
      for (const source of events.values()) {
        sourceUse.set(source, (sourceUse.get(source) ?? 0) + 1);
      }
    }
    const carry = (
      resultHandle: number,
      sourceHandle: number,
      event: 'preserved' | 'modified'
    ) => {
      const result = resultEdges.get(resultHandle)!;
      const origin = operandEdges.get(sourceHandle);
      const reference = origin?.reference;
      if (
        reference?.kind !== 'edge' ||
        !edgeReferenceMatchesCandidate(reference, origin?.candidate) ||
        sourceUse.get(sourceHandle) !== 1
      ) {
        return;
      }
      const verification = verifyTopologyEvolution({
        operation: 'boolean',
        kind: 'edge',
        sourceWitness: reference.witness,
        resultWitness: result.witness,
        relation: { kind: 'unchanged' }
      });
      if (verification.status !== 'verified' && event === 'modified') {
        // Trimmed, not unchanged: the remainder of a straight source edge
        // (the plate's top side edge, cut back to the flange) keeps the
        // source's name when it still lies on the source's line.
        if (
          straightEdgePositionOnSource(
            result.witness as EdgeWitnessV1,
            reference.witness
          ) !== null
        ) {
          assignments.push({
            ...result,
            lineageName: `boolean.edge.${origin!.slot}.${reference.lineageName}`
          });
        }
        return;
      }
      if (verification.status !== 'verified') {
        if (event === 'preserved') {
          diagnostics.push({
            code: 'boolean-evolution-unverified',
            operation: 'boolean',
            topologyKind: 'edge',
            lineageName: reference.lineageName,
            sourceHandle,
            resultHandles: [resultHandle],
            message: `Boolean evolution called an edge preserved from ${reference.lineageName}, but its exact witness changed.`
          });
        }
        return;
      }
      assignments.push({
        ...result,
        lineageName: `boolean.edge.${origin!.slot}.${reference.lineageName}`
      });
    };
    for (const [resultHandle, sourceHandle] of evolution.edges.preserved) {
      carry(resultHandle, sourceHandle, 'preserved');
    }
    for (const [resultHandle, sourceHandle] of evolution.edges.modified) {
      carry(resultHandle, sourceHandle, 'modified');
    }
    // A straight source edge the boolean split into pieces (a plate's bottom
    // side edge, broken where a fused flange's corner lands on it) names
    // each piece by its order along the source's line AND the number of
    // pieces: `….piece.1.of.2`. No piece claims to be the original. The
    // count is what keeps it from rebinding silently: if a later edit splits
    // the source differently, the old name stops resolving instead of
    // landing on a different segment. Every piece must lie on the source's
    // line and every event for the source must be a `modified` piece, or
    // none is named.
    const piecesBySource = new Map<number, number[]>();
    for (const events of [
      evolution.edges.preserved,
      evolution.edges.modified
    ]) {
      for (const [resultHandle, sourceHandle] of events) {
        if ((sourceUse.get(sourceHandle) ?? 0) < 2) continue;
        const pieces = piecesBySource.get(sourceHandle) ?? [];
        pieces.push(
          events === evolution.edges.modified ? resultHandle : -1 - resultHandle
        );
        piecesBySource.set(sourceHandle, pieces);
      }
    }
    for (const [sourceHandle, pieces] of piecesBySource) {
      const origin = operandEdges.get(sourceHandle);
      const reference = origin?.reference;
      if (
        reference?.kind !== 'edge' ||
        !edgeReferenceMatchesCandidate(reference, origin?.candidate) ||
        pieces.some((handle) => handle < 0)
      ) {
        continue;
      }
      const placed = pieces.map((handle) => ({
        handle,
        at: straightEdgePositionOnSource(
          resultEdges.get(handle)!.witness as EdgeWitnessV1,
          reference.witness
        )
      }));
      if (placed.some((piece) => piece.at === null)) {
        continue;
      }
      placed.sort((left, right) => left.at! - right.at!);
      placed.forEach((piece, index) => {
        assignments.push({
          ...resultEdges.get(piece.handle)!,
          lineageName: `boolean.edge.${origin!.slot}.${reference.lineageName}.piece.${index}.of.${placed.length}`
        });
      });
    }
    // A `generated` edge is new — the seam where two operand faces now meet,
    // the inside corner of a plate fused to a flange — so it has no source
    // edge to inherit a name from. The kernel names the two operand faces
    // whose intersection made it, and when both carry names the edge is
    // named after that pair: "the edge between the plate's top and the
    // flange's front" survives a resize that moves every coordinate of it.
    // Held to the same standard as the carried names: both face references
    // re-verify against their operands, the measured edge lies on both
    // faces' exact carriers, and a pair that made more than one edge (a
    // slot's two walls meeting one floor) names none of them.
    const generatedPair = new Map<number, string>();
    const generatedPairFaces = new Map<string, FaceWitnessV1[]>();
    const pairUse = new Map<string, number>();
    for (const [resultHandle, [faceA, faceB]] of evolution.edges.generated) {
      const result = resultEdges.get(resultHandle);
      const sides = [faceA, faceB].map((handle) => {
        const origin = operandFaces.get(handle);
        const reference = origin?.reference;
        return reference?.kind === 'face' &&
          referenceMatchesCandidate(reference, origin!.candidate)
          ? {
              name: `${origin!.slot}.${reference.lineageName}`,
              reference,
              sphere: sphereCarriers.get(handle)
            }
          : null;
      });
      if (
        !result ||
        result.kind !== 'edge' ||
        !sides[0] ||
        !sides[1] ||
        sides[0].name === sides[1].name ||
        !edgeLiesOnFaceCarriers(
          result.witness as EdgeWitnessV1,
          [sides[0].reference.witness, sides[1].reference.witness],
          [sides[0].sphere, sides[1].sphere]
        )
      ) {
        continue;
      }
      // Closed edges had no generated names before #2510, so theirs can
      // carry the operation without renaming any saved open edge.
      const closed = (result.witness as EdgeWitnessV1).closed;
      if (closed && input.operation === undefined) continue;
      const pair =
        [sides[0].name, sides[1].name].sort().join('|') +
        (closed ? `.by.${input.operation}` : '');
      generatedPair.set(resultHandle, pair);
      generatedPairFaces.set(pair, [
        sides[0].reference.witness,
        sides[1].reference.witness
      ]);
      pairUse.set(pair, (pairUse.get(pair) ?? 0) + 1);
    }
    const piecesByPair = new Map<string, number[]>();
    for (const [resultHandle, pair] of generatedPair) {
      if (pairUse.get(pair) !== 1) {
        // Full circles are never pieces of one another: none is named.
        if ((resultEdges.get(resultHandle)!.witness as EdgeWitnessV1).closed)
          continue;
        piecesByPair.set(pair, [
          ...(piecesByPair.get(pair) ?? []),
          resultHandle
        ]);
        continue;
      }
      assignments.push({
        ...resultEdges.get(resultHandle)!,
        lineageName: `boolean.edge.between.${pair}`
      });
    }
    // A pair whose intersection the kernel cut into pieces around a cylinder
    // wall (a boss's foot on a sphere) names each piece by its place around
    // the wall, counted from the wall's seam, and by the number of pieces —
    // the `….piece.i.of.n` rule straight edges already follow. Only a pair
    // with exactly one cylinder side has a wall to count around; anything
    // `orderPiecesAroundCylinderSeam` cannot order stays unnamed.
    const allResultEdges = [...resultEdges.values()].map(
      (candidate) => candidate.witness as EdgeWitnessV1
    );
    for (const [pair, handles] of piecesByPair) {
      const faces = generatedPairFaces.get(pair);
      const walls = faces?.filter(
        (witness) => witness.analytic.kind === 'cylinder'
      );
      if (!walls || walls.length !== 1) continue;
      const order = orderPiecesAroundCylinderSeam(
        handles.map(
          (handle) => resultEdges.get(handle)!.witness as EdgeWitnessV1
        ),
        walls[0]!.analytic,
        allResultEdges
      );
      if (!order) continue;
      order.forEach((pieceIndex, position) => {
        assignments.push({
          ...resultEdges.get(handles[pieceIndex]!)!,
          lineageName: `boolean.edge.between.${pair}.piece.${position}.of.${order.length}`
        });
      });
    }
    if (evolution.edges.unresolved.size > 0) {
      diagnostics.push({
        code: 'boolean-edge-unresolved',
        operation: 'boolean',
        topologyKind: 'edge',
        resultHandles: [...evolution.edges.unresolved],
        message: `The kernel declined to resolve ${evolution.edges.unresolved.size} result edges; they stay hash-only.`
      });
    }
  }

  const state = createRemusSemanticLineage(
    input.producingFeatureId,
    'boolean',
    assignments
  );
  state.diagnostics.push(...diagnostics);
  return state;
}

/**
 * Reconcile the two independent boolean derivations.
 *
 * The analytic-carrier rule is the witness the kernel's evolution payload is
 * checked against, and it is not retired by it: both run, and a handle the two
 * name DIFFERENTLY publishes neither name. That is the architectural rule the
 * hard way — kernel history is candidate evidence, the derivation that does
 * not consult it is the witness, and a disagreement is a refusal rather than a
 * silent overwrite. Where only one of them has an answer, that answer stands:
 * the evolution reaches the shared and split carriers the geometry cannot
 * separate, and the carrier rule keeps everything it named before.
 */
export function reconcileRemusBooleanLineage(
  carrier: RemusLineageState,
  evolution: RemusLineageState
): RemusLineageState {
  const output = emptyLineageState();
  output.diagnostics.push(...carrier.diagnostics, ...evolution.diagnostics);
  for (const [handle, reference] of carrier.faceReferences) {
    output.faceReferences.set(handle, reference);
  }
  for (const [handle, reference] of carrier.edgeReferences) {
    output.edgeReferences.set(handle, reference);
  }
  for (const [handle, reference] of evolution.faceReferences) {
    const witnessed = carrier.faceReferences.get(handle);
    if (witnessed && witnessed.lineageName !== reference.lineageName) {
      output.faceReferences.delete(handle);
      output.diagnostics.push({
        code: 'boolean-evolution-disagreement',
        operation: 'boolean',
        topologyKind: 'face',
        lineageName: reference.lineageName,
        resultHandles: [handle],
        message: `Boolean evolution named a result face ${reference.lineageName} where the analytic carrier rule named it ${witnessed.lineageName}; neither is published.`
      });
      continue;
    }
    output.faceReferences.set(handle, reference);
  }
  for (const [handle, reference] of evolution.edgeReferences) {
    const witnessed = carrier.edgeReferences.get(handle);
    if (witnessed && witnessed.lineageName !== reference.lineageName) {
      output.edgeReferences.delete(handle);
      output.diagnostics.push({
        code: 'boolean-evolution-disagreement',
        operation: 'boolean',
        topologyKind: 'edge',
        lineageName: reference.lineageName,
        resultHandles: [handle],
        message: `Boolean evolution named a result edge ${reference.lineageName} where the analytic carrier rule named it ${witnessed.lineageName}; neither is published.`
      });
      continue;
    }
    output.edgeReferences.set(handle, reference);
  }
  return output;
}
