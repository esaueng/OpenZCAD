/**
 * Semantic lineage construction for the proved subset: primitives, extrudes,
 * revolves, and the rederivations that keep direct-edited and modifier-chained
 * cylinders resolvable. Everything here builds ADR-013 lineage records from
 * live kernel handles; resolution of stored references lives in
 * `topology-lineage`, and the fail-closed hash-only fallback in
 * `remus-lineage`.
 */
import type { RemusKernel } from './remus-runtime';
import {
  listFeaturesInOrder,
  resolveParamValue
} from '@openzcad/document-core';
import type { ExactShape } from './exact-types';
import type {
  ImportedSolidBoundary,
  ImportedSolidDiagnosis
} from './imported-step-validation';
import {
  importedSolidValidation,
  validationErrorDescriptions
} from './kernel-validation';
import type { PlaneBasis, Vec2Like, Vec3 } from '@openzcad/geometry';
import type {
  BodyId,
  EdgeWitnessV1,
  FaceWitnessV1,
  FeatureId,
  FeatureNode,
  ProjectDocument,
  QuantizedTopologyPoint,
  SketchObjectData,
  UnitSystem
} from '@openzcad/shared';
import {
  createRemusSemanticLineage,
  mergeRemusLineageStates,
  remusHashOnlyLineage,
  type RemusLineageState,
  type RemusMoveFacesRelation,
  type RemusSemanticAssignment,
  type RemusTopologyCandidate
} from './remus-lineage';
import {
  topologyHashOfWitness,
  topologyWitnessesEqual
} from './topology-lineage';
import { canonicalDirection, quantizeCoordinate } from './topology-fingerprint';
import {
  edgeWitnessOf,
  faceWitnessOf,
  quantizedDirectionOf,
  quantizedPoint,
  registerSolidWitnesses
} from './exact-witnesses';
import { edgeToFaceMapOf } from './exact-sync-memo';
import { primitiveSphereFaceRoles } from './exact-sphere-patches';
import {
  pointAt,
  pointOnPlane,
  profilePoints,
  cross,
  dot,
  normalized,
  scale,
  subtract
} from './exact-math';

/**
 * Measure one imported solid for the K0.6 validator.
 *
 * Closure and manifoldness are read from the EXACT B-rep — `edgeToFaceMap`
 * lists one entry per face use of an edge, so a closed manifold shell uses
 * every edge exactly twice. This is deliberately not `meshQuality`, which
 * reports `isWatertight: false` for a valid analytic cone because the apex
 * does not weld; see `imported-step-validation.ts` for that measurement.
 *
 * The strict validator is used rather than the relaxed one because the
 * relaxation exists for booleans and blends, and an import has not been
 * through either — it is what the file declares.
 */
export function diagnoseImportedSolid(
  kernel: RemusKernel,
  solid: number,
  index: number
): ImportedSolidDiagnosis {
  const boundary = importedSolidBoundary(kernel, solid, index);
  const { strict, relaxedErrorCount } = importedSolidValidation(kernel, solid);
  const strictDescriptions = validationErrorDescriptions(strict);
  return {
    ...boundary,
    shellCount: kernel.getSolidShells(solid).length,
    strictErrorCount: strict.errorCount,
    relaxedErrorCount,
    ...(strictDescriptions.length > 0
      ? { strictIssues: strictDescriptions }
      : {})
  };
}

export function importedSolidBoundary(
  kernel: RemusKernel,
  solid: number,
  index: number
): ImportedSolidBoundary {
  const edgeToFaces = edgeToFaceMapOf(kernel, solid);
  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let edgeCount = 0;
  for (const uses of Object.values(edgeToFaces)) {
    edgeCount += 1;
    const count = Array.isArray(uses) ? uses.length : 0;
    if (count < 2) {
      openEdgeCount += 1;
    } else if (count > 2) {
      nonManifoldEdgeCount += 1;
    }
  }
  return {
    index,
    faceCount: kernel.getSolidFaces(solid).length,
    edgeCount,
    openEdgeCount,
    nonManifoldEdgeCount
  };
}

/**
 * Every face, then every edge, of `solid` with its exact witness. Inside a
 * sync memo each witness is measured once and shared, so an edit's source
 * (measured by the previous sync), its result and the measurement pass that
 * publishes the result all read the same records (see
 * `registerSolidWitnesses`).
 */
export function topologyCandidatesForSolid(
  kernel: RemusKernel,
  solid: number
): RemusTopologyCandidate[] {
  registerSolidWitnesses(kernel, solid);
  return [
    ...Array.from(kernel.getSolidFaces(solid), (handle) => ({
      handle,
      kind: 'face' as const,
      witness: faceWitnessOf(kernel, handle)
    })),
    ...Array.from(kernel.getSolidEdges(solid), (handle) => ({
      handle,
      kind: 'edge' as const,
      witness: edgeWitnessOf(kernel, handle)
    }))
  ];
}

/**
 * Face candidates only. A pattern carries face identity and nothing else, and
 * a hundred-instance pattern would otherwise measure every edge witness in the
 * body to throw them all away.
 */
export function faceCandidatesForSolid(
  kernel: RemusKernel,
  solid: number
): RemusTopologyCandidate[] {
  registerSolidWitnesses(kernel, solid);
  return Array.from(kernel.getSolidFaces(solid), (handle) => ({
    handle,
    kind: 'face' as const,
    witness: faceWitnessOf(kernel, handle)
  }));
}

/**
 * One `resolveOperationOutput` reply, reduced to the face it binds.
 *
 * `index` addresses the op's `index`-th face OUTPUT in the journal's event
 * order — events are sorted by subject, so this is result-face order. It
 * names no source face: output `i` is not, in general, what source face `i`
 * became. Only a reader that knows the kernel's output layout for that op
 * (see {@link patternJournalFaceClaims}) may read meaning into the index;
 * a source-to-result map comes from {@link journalFaceImages}.
 */
function boundFaceOutput(kernel: RemusKernel, op: number, index: number) {
  const decoded: unknown = JSON.parse(
    kernel.resolveOperationOutput(op, 'face', index)
  );
  if (!decoded || typeof decoded !== 'object') {
    return null;
  }
  const record = decoded as Record<string, unknown>;
  if (record.status !== 'bound' || !Array.isArray(record.entities)) {
    return null;
  }
  const entities = record.entities as Record<string, unknown>[];
  const handle = entities[0]?.handle;
  return entities.length === 1 &&
    entities[0]?.kind === 'face' &&
    Number.isSafeInteger(handle) &&
    (handle as number) >= 0
    ? (handle as number)
    : null;
}

/**
 * A journaled pattern's face outputs, read back as one source-to-result map
 * per instance.
 *
 * The kernel publishes the outputs as one flat list in journal event order,
 * which is result-face order: instance-major, and — because each copy is
 * built face by face from the seed — within an instance in the source solid's
 * own face order. Copies are journaled as `Generated` faces, which attribute
 * propagation does not follow, so unlike {@link moveFacesJournalFaceMap}
 * there is no event-driven read to use instead. That layout is therefore
 * CHECKED rather than assumed — the list has to be exactly one block per
 * instance, block zero has to be the source solid's faces in order (the
 * kernel leaves the seed in place, so it is literally the same handles), and
 * every other block has to be exactly the instance solid's own face set.
 * Anything else returns null, and the caller falls back to verifying the
 * instances by witness alone rather than trusting a layout it could not
 * confirm. The claim is candidate evidence either way: `remus-lineage`
 * publishes a name only where the witness agrees with it.
 */
export function patternJournalFaceClaims(
  kernel: RemusKernel,
  op: number,
  sourceFaces: readonly number[],
  instanceSolids: readonly number[]
): (ReadonlyMap<number, number> | undefined)[] | null {
  const stride = sourceFaces.length;
  if (stride === 0 || instanceSolids.length === 0) {
    return null;
  }
  try {
    const total = stride * instanceSolids.length;
    const outputs: number[] = [];
    for (let index = 0; index < total; index += 1) {
      const handle = boundFaceOutput(kernel, op, index);
      if (handle === null) {
        return null;
      }
      outputs.push(handle);
    }
    // The op must have produced exactly these and no more, or the blocking
    // below is reading a layout that is not the one the kernel wrote.
    if (boundFaceOutput(kernel, op, total) !== null) {
      return null;
    }
    return instanceSolids.map((solid, instance) => {
      const block = outputs.slice(instance * stride, (instance + 1) * stride);
      const faces = new Set(kernel.getSolidFaces(solid));
      if (
        faces.size !== stride ||
        new Set(block).size !== stride ||
        block.some((handle) => !faces.has(handle)) ||
        (instance === 0 &&
          block.some((handle, index) => handle !== sourceFaces[index]))
      ) {
        throw new Error('pattern journal block does not match its instance');
      }
      return new Map(
        sourceFaces.map((source, index) => [source, block[index]!] as const)
      );
    });
  } catch {
    return null;
  }
}

/**
 * A complete construction-origin edge-output census for a grid, partitioned
 * by actual member solid. Output order carries no source-edge meaning: the
 * public resolver exposes subjects and provenance, not Generated.sources.
 * Known document transforms and independent edge witnesses establish roles.
 */
const MAX_GRID_BOUNDARY_LINEAGE_EVENT_VISITS = 4_000_000;

export interface PatternJournalBoundaryOutputs {
  readonly edges: ReadonlySet<number>[];
  readonly vertices: ReadonlySet<number>[] | null;
  readonly vertexUnavailableReason:
    'event-budget' | 'journal-unavailable' | null;
}

export interface PatternJournalBoundarySource {
  readonly op: number;
  readonly instanceSolids: readonly number[];
}

interface PatternJournalBoundaryPlan {
  readonly op: number;
  readonly edges: ReadonlySet<number>[];
  readonly edgeSet: ReadonlySet<number>;
  readonly vertices: ReadonlySet<number>[];
  readonly vertexSet: ReadonlySet<number>;
  readonly edgeVisits: number;
  readonly combinedVisits: number;
}

function patternJournalRecord(
  value: unknown
): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Existing edge-only callers retain exactly their original work allowance. */
export function patternJournalEdgeOutputs(
  kernel: RemusKernel,
  op: number,
  instanceSolids: readonly number[]
): ReadonlySet<number>[] | null {
  return (
    patternJournalBoundaryOutputs(kernel, op, instanceSolids, false)?.edges ??
    null
  );
}

/**
 * Preflight both lanes before ANY ordinal call. A vertex lane that cannot fit
 * the existing combined cap leaves all existing face/edge behavior intact.
 */
export function patternJournalBoundaryOutputs(
  kernel: RemusKernel,
  op: number,
  instanceSolids: readonly number[],
  includeVertices = true,
  expectedKind: 'grid_pattern' | 'linear_pattern' = 'grid_pattern'
): PatternJournalBoundaryOutputs | null {
  return (
    patternJournalBoundaryOutputsForSources(
      kernel,
      [{ op, instanceSolids }],
      includeVertices,
      expectedKind
    )[0] ?? null
  );
}

/**
 * Every source retains its own operation and actual members. Plan all work
 * before reading either subject census so the same allowance covers every
 * operation, both sentinels, and both lanes regardless of source order.
 */
export function patternJournalBoundaryOutputsForSources(
  kernel: RemusKernel,
  sources: readonly PatternJournalBoundarySource[],
  includeVertices = true,
  expectedKind: 'grid_pattern' | 'linear_pattern' = 'linear_pattern'
): (PatternJournalBoundaryOutputs | null)[] {
  const unavailable = () => sources.map(() => null);
  try {
    if (expectedKind !== 'grid_pattern' && expectedKind !== 'linear_pattern')
      return unavailable();
    const solids = sources.flatMap((source) => [...source.instanceSolids]);
    if (
      new Set(sources.map((source) => source.op)).size !== sources.length ||
      sources.some(
        (source) =>
          !Number.isSafeInteger(source.op) ||
          source.op < 0 ||
          source.instanceSolids.length === 0
      ) ||
      new Set(solids).size !== solids.length ||
      solids.some((solid) => !Number.isSafeInteger(solid) || solid < 0)
    )
      return unavailable();
    const summary: unknown = JSON.parse(kernel.journalSummary());
    if (!Array.isArray(summary)) return unavailable();
    const entries = summary.filter(patternJournalRecord);
    const plans: PatternJournalBoundaryPlan[] = [];
    for (const source of sources) {
      const edgeGroups = source.instanceSolids.map((solid) =>
        Array.from(kernel.getSolidEdges(solid))
      );
      const vertexGroups = source.instanceSolids.map((solid) =>
        Array.from(kernel.getSolidVertices(solid))
      );
      const edges = edgeGroups.map((group) => new Set(group));
      const vertices = vertexGroups.map((group) => new Set(group));
      const edgeHandles = edgeGroups.flat();
      const vertexHandles = vertexGroups.flat();
      const faceHandles = source.instanceSolids.flatMap((solid) =>
        Array.from(kernel.getSolidFaces(solid))
      );
      for (const handles of [edgeHandles, vertexHandles, faceHandles]) {
        if (
          new Set(handles).size !== handles.length ||
          handles.some((handle) => !Number.isSafeInteger(handle) || handle < 0)
        )
          return unavailable();
      }
      const eventCount =
        edgeHandles.length + vertexHandles.length + faceHandles.length;
      if (edgeHandles.length === 0 || !Number.isSafeInteger(eventCount))
        return unavailable();
      const matching = entries.filter((entry) => entry.op === source.op);
      if (matching.length !== 1) return unavailable();
      const entry = matching[0]!;
      const detail = entry.detail;
      if (
        entry.kind !== expectedKind ||
        entry.type !== 'evolution' ||
        !patternJournalRecord(detail) ||
        detail.origin !== 'construction' ||
        !Number.isSafeInteger(detail.events) ||
        detail.events !== eventCount
      )
        return unavailable();
      plans.push({
        op: source.op,
        edges,
        edgeSet: new Set(edgeHandles),
        vertices,
        vertexSet: new Set(vertexHandles),
        edgeVisits: (edgeHandles.length + 1) * eventCount,
        combinedVisits:
          (edgeHandles.length + vertexHandles.length + 2) * eventCount
      });
    }
    const edgeVisits = plans.reduce((sum, plan) => sum + plan.edgeVisits, 0);
    if (
      !Number.isSafeInteger(edgeVisits) ||
      edgeVisits > MAX_GRID_BOUNDARY_LINEAGE_EVENT_VISITS
    )
      return unavailable();
    const combinedVisits = plans.reduce(
      (sum, plan) => sum + plan.combinedVisits,
      0
    );
    const canReadVertices =
      includeVertices &&
      plans.every((plan) => plan.vertexSet.size > 0) &&
      Number.isSafeInteger(combinedVisits) &&
      combinedVisits <= MAX_GRID_BOUNDARY_LINEAGE_EVENT_VISITS;
    const read = (
      op: number,
      kind: 'edge' | 'vertex',
      expected: ReadonlySet<number>
    ): boolean => {
      try {
        const outputs = new Set<number>();
        for (let index = 0; index <= expected.size; index += 1) {
          const decoded: unknown = JSON.parse(
            kernel.resolveOperationOutput(op, kind, index)
          );
          if (!patternJournalRecord(decoded)) return false;
          const row = decoded;
          if (index === expected.size)
            return (
              row.status === 'noMatch' &&
              (row.entities === undefined ||
                (Array.isArray(row.entities) && row.entities.length === 0))
            );
          if (
            row.status !== 'bound' ||
            row.provenance !== 'construction' ||
            !Array.isArray(row.entities) ||
            row.entities.length !== 1
          )
            return false;
          const entity: unknown = row.entities[0];
          if (!patternJournalRecord(entity)) return false;
          const { kind: actualKind, handle } = entity;
          if (
            actualKind !== kind ||
            typeof handle !== 'number' ||
            !Number.isSafeInteger(handle) ||
            handle < 0 ||
            !expected.has(handle) ||
            outputs.has(handle)
          )
            return false;
          outputs.add(handle);
        }
        return false;
      } catch {
        return false;
      }
    };
    return plans.map<PatternJournalBoundaryOutputs | null>((plan) => {
      if (!read(plan.op, 'edge', plan.edgeSet)) return null;
      if (!canReadVertices)
        return {
          edges: plan.edges,
          vertices: null,
          vertexUnavailableReason: includeVertices ? 'event-budget' : null
        };
      if (!read(plan.op, 'vertex', plan.vertexSet))
        return {
          edges: plan.edges,
          vertices: null,
          vertexUnavailableReason: 'journal-unavailable'
        };
      return {
        edges: plan.edges,
        vertices: plan.vertices,
        vertexUnavailableReason: null
      };
    });
  } catch {
    return unavailable();
  }
}

/** Scratch face names {@link journalFaceImages} tags its sources with. */
const JOURNAL_SOURCE_TAG = '\u0000openzcad.journal-source:';
let journalSourceTagSerial = 0;

/**
 * What the kernel journaled each source face of `op` becoming, read through
 * the kernel's own event records rather than through output positions.
 *
 * The public resolver cannot answer this: `resolveOperationOutput(op,
 * 'face', i)` is the op's `i`-th result face in journal event order, which is
 * result order, and reports no source at all. Reading output `i` as source
 * face `i` — what the move-face reader did — is right only while the kernel
 * happens to rebuild faces in source order. A filleted body's face move or a
 * boss resize does not, and every face whose witness changed then took
 * another face's name. The one public operation that follows each event's
 * own `from` is attribute propagation, so each source face is tagged with a
 * unique scratch name, `propagateAttributesForOp` carries the tags along the
 * journaled `Preserved`/`Modified` events, and the result faces' tags are
 * read back. `Generated` and `Unresolved` results receive nothing; a
 * `Merged` result of two tagged sources is a counted conflict and receives
 * nothing either. Every face's previous name is restored before returning,
 * on every path (attribute writes are not model mutations, so the journal
 * stays continuous).
 *
 * An op the kernel journaled from geometry (`origin: "geometry"`, read back
 * as `provenance: "inferred"`) is refused with `inferred`: the propagation is
 * asked not to carry inferred history, so the refusal is the kernel's own
 * report, not a second reading of the journal summary.
 */
export function journalFaceImages(
  kernel: RemusKernel,
  op: number,
  sourceFaces: readonly number[],
  resultFaces: readonly number[]
):
  | {
      readonly status: 'construction';
      /** Source face → every result face the journal carried it to. */
      readonly images: ReadonlyMap<number, readonly number[]>;
      /** Results the journal merged from several of the sources. */
      readonly mergeConflicts: number;
      /** Only a complete record can distinguish generated from unresolved faces. */
      readonly fullyResolved: boolean;
    }
  | { readonly status: 'inferred' } {
  const faces = [...new Set([...sourceFaces, ...resultFaces])];
  const previous = faces.map((face) => kernel.getFaceName(face) ?? null);
  const prefix = `${JOURNAL_SOURCE_TAG}${(journalSourceTagSerial += 1)}:`;
  try {
    sourceFaces.forEach((face, index) =>
      kernel.setFaceName(face, `${prefix}${index}`)
    );
    const report: unknown = JSON.parse(
      kernel.propagateAttributesForOp(op, false)
    );
    if (!report || typeof report !== 'object') {
      throw new Error('Journal attribute propagation returned no report.');
    }
    const { refusedInferred, mergeConflicts, unresolvedOutputs } =
      report as Record<string, unknown>;
    if (refusedInferred === true) {
      return { status: 'inferred' };
    }
    if (
      refusedInferred !== false ||
      typeof mergeConflicts !== 'number' ||
      !Number.isSafeInteger(mergeConflicts) ||
      mergeConflicts < 0
    ) {
      throw new Error('Journal attribute propagation returned no report.');
    }
    const images = new Map<number, number[]>();
    for (const result of resultFaces) {
      const name = kernel.getFaceName(result);
      if (!name?.startsWith(prefix)) continue;
      const index = Number(name.slice(prefix.length));
      const source = sourceFaces[index];
      if (!Number.isSafeInteger(index) || source === undefined) {
        throw new Error('Journal attribute propagation returned a bad tag.');
      }
      images.set(source, [...(images.get(source) ?? []), result]);
    }
    return {
      status: 'construction',
      images,
      mergeConflicts,
      fullyResolved: unresolvedOutputs === 0
    };
  } finally {
    faces.forEach((face, index) => kernel.setFaceName(face, previous[index]));
  }
}

/**
 * A fitted resize deletes the old band and generates fresh patches. Name the
 * new faces by their own measured witnesses, scoped to this edit. Never pair
 * patches across the resize. The complement is the new band only when every
 * other input has one image and the journal accounts for the whole result.
 */
export function resizedFilletLineage(
  kernel: RemusKernel,
  source: number,
  result: number,
  band: { op: number; sources: readonly number[] },
  producer: FeatureId,
  carried: RemusLineageState
): RemusLineageState {
  const before = Array.from(kernel.getSolidFaces(source));
  const after = Array.from(kernel.getSolidFaces(result));
  const inputs = new Set(before);
  const removed = new Set(band.sources);
  if (
    !removed.size ||
    inputs.size !== before.length ||
    new Set(after).size !== after.length ||
    removed.size !== band.sources.length ||
    band.sources.some(
      (face) => !inputs.has(face) || kernel.getSurfaceType(face) !== 'bspline'
    )
  )
    return carried;
  let journal;
  try {
    journal = journalFaceImages(kernel, band.op, before, after);
  } catch {
    // A missing history cannot name the new patches. Keep the validated solid.
    return carried;
  }
  if (
    journal.status !== 'construction' ||
    !journal.fullyResolved ||
    journal.mergeConflicts !== 0
  )
    return carried;
  const survivors = new Set<number>();
  for (const face of before) {
    const images = journal.images.get(face) ?? [];
    if (removed.has(face)) {
      if (images.length) return carried;
    } else {
      if (images.length !== 1 || survivors.has(images[0]!)) return carried;
      survivors.add(images[0]!);
    }
  }
  const patches = after.filter((face) => !survivors.has(face));
  if (
    patches.length !== removed.size ||
    patches.some(
      (face) =>
        carried.faceReferences.has(face) ||
        kernel.getSurfaceType(face) !== 'bspline'
    )
  )
    return carried;
  const named = createRemusSemanticLineage(
    producer,
    'direct-edit',
    patches.map((handle) => {
      const witness = faceWitnessOf(kernel, handle);
      return {
        kind: 'face',
        handle,
        witness,
        lineageName: `direct-edit.fillet.patch.${topologyHashOfWitness('face', witness)}`
      };
    })
  );
  return named.faceReferences.size === patches.length
    ? mergeRemusLineageStates([carried, named])
    : carried;
}

/**
 * A journaled move-faces op's face outputs, read back as one source-to-result
 * map.
 *
 * The pairs are the kernel's own journaled events ({@link
 * journalFaceImages}), never output positions. Each bound handle is a face of
 * the actual result solid by construction of the read. A source the journal
 * split across several result faces is excluded (neither piece is "the"
 * original). When the journal merged sources into one result, every source
 * left without an image is excluded too: the merge report does not say which
 * sources merged, and a merged source must not ride the unchanged-witness
 * fallback. Otherwise a source with no recorded image keeps that fallback.
 * Only construction history counts: an op the kernel journaled from geometry
 * (a boss cylinder resize) reports no pairs at all, so every source keeps the
 * fallback (see ADR-013's M07 amendments for why correctly paired inferred
 * history is still refused). Anything the map cannot prove stays hash-only
 * downstream; nothing is placed by proximity or traversal order.
 */
export function moveFacesJournalFaceMap(
  kernel: RemusKernel,
  op: number,
  sourceFaces: readonly number[],
  resultFaces: readonly number[]
): RemusMoveFacesRelation | null {
  if (sourceFaces.length === 0 || resultFaces.length === 0) {
    return null;
  }
  if (
    new Set(sourceFaces).size !== sourceFaces.length ||
    new Set(resultFaces).size !== resultFaces.length
  ) {
    return null;
  }
  try {
    const read = journalFaceImages(kernel, op, sourceFaces, resultFaces);
    const faceMap = new Map<number, number>();
    const conflictedSources = new Set<number>();
    if (read.status === 'inferred') {
      return {
        faceMap,
        conflictedSources,
        inferred: true,
        retiredPlacements: retiredPositionalFaceMap(
          kernel,
          op,
          sourceFaces,
          resultFaces
        )
      };
    }
    for (const source of sourceFaces) {
      const images = read.images.get(source);
      if (images?.length === 1) {
        faceMap.set(source, images[0]!);
      } else if (images || read.mergeConflicts > 0) {
        conflictedSources.add(source);
      }
    }
    return { faceMap, conflictedSources };
  } catch {
    return null;
  }
}

/**
 * Where the retired move-face reader (2026-11-03 to 2026-11-12) put each
 * source face's name: output `i` read as source face `i`, inferred bindings
 * included. It is NOT history and never names anything. A document saved in
 * that window may store a name together with the witness of the face that
 * reader put it on, so a predicted-carrier name is withheld wherever this
 * reading disagrees with it (ADR-013, H01/M07 amendment). Empty when that
 * reader would have published no relation at all.
 */
export function retiredPositionalFaceMap(
  kernel: RemusKernel,
  op: number,
  sourceFaces: readonly number[],
  resultFaces: readonly number[]
): ReadonlyMap<number, number> {
  const faceMap = new Map<number, number>();
  try {
    if (boundFaceOutput(kernel, op, sourceFaces.length) !== null) {
      return faceMap;
    }
    const results = new Set(resultFaces);
    const claimants = new Map<number, number[]>();
    sourceFaces.forEach((source, index) => {
      const handle = boundFaceOutput(kernel, op, index);
      if (handle !== null && results.has(handle))
        claimants.set(handle, [...(claimants.get(handle) ?? []), source]);
    });
    for (const [result, sources] of claimants) {
      if (sources.length === 1) faceMap.set(sources[0]!, result);
    }
  } catch {
    faceMap.clear();
  }
  return faceMap;
}

export function samePoint(
  left: QuantizedTopologyPoint,
  right: QuantizedTopologyPoint
): boolean {
  return left[0] === right[0] && left[1] === right[1] && left[2] === right[2];
}

export function sameAnalyticCarrier(
  left: FaceWitnessV1['analytic'],
  right: FaceWitnessV1['analytic']
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === 'none' || right.kind === 'none') {
    return left.kind === right.kind;
  }
  if (left.kind === 'plane' && right.kind === 'plane') {
    return samePoint(left.normal, right.normal) && left.offset === right.offset;
  }
  if (left.kind === 'cylinder' && right.kind === 'cylinder') {
    return (
      samePoint(left.axis, right.axis) &&
      samePoint(left.axisFoot, right.axisFoot) &&
      left.radius === right.radius
    );
  }
  return false;
}

export function addUniqueSemanticAssignment(
  candidates: readonly RemusTopologyCandidate[],
  kind: 'edge' | 'face',
  lineageName: string,
  predicate: (candidate: RemusTopologyCandidate) => boolean,
  assignments: RemusSemanticAssignment[],
  diagnostics: RemusLineageState[],
  operation: 'primitive' | 'sweep' | 'fillet' | 'chamfer'
) {
  const matches = candidates.filter(
    (candidate) => candidate.kind === kind && predicate(candidate)
  );
  if (matches.length !== 1) {
    diagnostics.push(
      remusHashOnlyLineage(
        operation,
        `Semantic role ${lineageName} matched ${matches.length} exact candidates.`
      )
    );
    return;
  }
  assignments.push({ ...matches[0]!, lineageName });
}

export function primitiveBoxEdgeRole(
  witness: EdgeWitnessV1,
  bounds: {
    min: QuantizedTopologyPoint;
    max: QuantizedTopologyPoint;
  }
): string | null {
  if (witness.closed) {
    return null;
  }
  const deltas = witness.endpoints[0].map(
    (value, axis) => witness.endpoints[1][axis]! - value
  );
  const varyingAxes = deltas
    .map((delta, axis) => ({ delta, axis }))
    .filter(({ delta }) => delta !== 0);
  if (varyingAxes.length !== 1) {
    return null;
  }
  const axis = varyingAxes[0]!.axis;
  const labels = ['x', 'y', 'z'] as const;
  const fixed: string[] = [];
  for (let fixedAxis = 0; fixedAxis < 3; fixedAxis += 1) {
    if (fixedAxis === axis) {
      continue;
    }
    const coordinate = witness.endpoints[0][fixedAxis]!;
    const bound =
      coordinate === bounds.min[fixedAxis]
        ? 'min'
        : coordinate === bounds.max[fixedAxis]
          ? 'max'
          : null;
    if (!bound || witness.endpoints[1][fixedAxis] !== coordinate) {
      return null;
    }
    fixed.push(`${labels[fixedAxis]}-${bound}`);
  }
  return `primitive.box.edge.${labels[axis]}.${fixed.join('.')}`;
}

export function buildPrimitiveLineage(
  kernel: RemusKernel,
  solid: number,
  feature: FeatureNode
): RemusLineageState {
  if (feature.data.featureKind !== 'primitive') {
    return remusHashOnlyLineage(
      'primitive',
      'Feature is not a primitive construction.'
    );
  }
  const candidates = topologyCandidatesForSolid(kernel, solid);
  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageState[] = [];
  const faces = candidates.filter((candidate) => candidate.kind === 'face');
  const edges = candidates.filter((candidate) => candidate.kind === 'edge');
  const boundsValues = kernel.boundingBox(solid);
  const bounds = {
    min: quantizedPoint({
      x: boundsValues[0]!,
      y: boundsValues[1]!,
      z: boundsValues[2]!
    }),
    max: quantizedPoint({
      x: boundsValues[3]!,
      y: boundsValues[4]!,
      z: boundsValues[5]!
    })
  };

  switch (feature.data.primitiveKind) {
    case 'box': {
      const faceRoles = new Map<number, string>();
      for (const candidate of faces) {
        const normal = Array.from(kernel.getFaceNormal(candidate.handle));
        const unit = normalized(pointAt(normal, 0));
        if (!unit) {
          continue;
        }
        const direction = [
          Math.round(unit.x),
          Math.round(unit.y),
          Math.round(unit.z)
        ];
        const role =
          direction[0] === -1
            ? 'x-min'
            : direction[0] === 1
              ? 'x-max'
              : direction[1] === -1
                ? 'y-min'
                : direction[1] === 1
                  ? 'y-max'
                  : direction[2] === -1
                    ? 'z-min'
                    : direction[2] === 1
                      ? 'z-max'
                      : null;
        if (role) {
          faceRoles.set(candidate.handle, role);
        }
      }
      for (const role of [
        'x-min',
        'x-max',
        'y-min',
        'y-max',
        'z-min',
        'z-max'
      ]) {
        addUniqueSemanticAssignment(
          faces,
          'face',
          `primitive.box.face.${role}`,
          (candidate) => faceRoles.get(candidate.handle) === role,
          assignments,
          diagnostics,
          'primitive'
        );
      }
      const edgeRoles = new Map<number, string>();
      for (const candidate of edges) {
        const role = primitiveBoxEdgeRole(
          candidate.witness as EdgeWitnessV1,
          bounds
        );
        if (role) {
          edgeRoles.set(candidate.handle, role);
        }
      }
      const expectedEdgeRoles = ['x', 'y', 'z'].flatMap((varyingAxis) => {
        const fixedAxes = ['x', 'y', 'z'].filter(
          (axis) => axis !== varyingAxis
        );
        return ['min', 'max'].flatMap((firstBound) =>
          ['min', 'max'].map(
            (secondBound) =>
              `primitive.box.edge.${varyingAxis}.${fixedAxes[0]}-${firstBound}.${fixedAxes[1]}-${secondBound}`
          )
        );
      });
      for (const role of expectedEdgeRoles) {
        addUniqueSemanticAssignment(
          edges,
          'edge',
          role,
          (candidate) => edgeRoles.get(candidate.handle) === role,
          assignments,
          diagnostics,
          'primitive'
        );
      }
      break;
    }
    case 'cylinder':
    case 'cone': {
      const kind = feature.data.primitiveKind;
      addUniqueSemanticAssignment(
        faces,
        'face',
        `primitive.${kind}.face.wall`,
        (candidate) =>
          (candidate.witness as FaceWitnessV1).surfaceType === kind,
        assignments,
        diagnostics,
        'primitive'
      );
      for (const [role, coordinate] of [
        ['start', bounds.min[2]],
        ['end', bounds.max[2]]
      ] as const) {
        addUniqueSemanticAssignment(
          faces,
          'face',
          `primitive.${kind}.face.cap.${role}`,
          (candidate) => {
            const witness = candidate.witness as FaceWitnessV1;
            return (
              witness.surfaceType === 'plane' &&
              witness.centroid?.[2] === coordinate
            );
          },
          assignments,
          diagnostics,
          'primitive'
        );
        addUniqueSemanticAssignment(
          edges,
          'edge',
          `primitive.${kind}.edge.rim.${role}`,
          (candidate) => {
            const witness = candidate.witness as EdgeWitnessV1;
            return witness.closed && witness.center[2] === coordinate;
          },
          assignments,
          diagnostics,
          'primitive'
        );
      }
      break;
    }
    case 'torus':
      addUniqueSemanticAssignment(
        faces,
        'face',
        'primitive.torus.face.shell',
        (candidate) =>
          (candidate.witness as FaceWitnessV1).surfaceType === 'torus',
        assignments,
        diagnostics,
        'primitive'
      );
      diagnostics.push(
        remusHashOnlyLineage(
          'primitive',
          'Torus seam edges are parameterization artifacts.'
        )
      );
      break;
    case 'sphere': {
      // The two hemispheres share one exact witness, so no witness predicate
      // can separate them. Each is named instead by the pole its trimmed face
      // contains, which the kernel answers exactly (see
      // `exact-sphere-patches`); anything short of one pole per face names
      // neither. The equator edges stay hash-only: they are
      // parameterization segments of one smooth seam.
      const roles = primitiveSphereFaceRoles(kernel, solid);
      if (!roles) {
        diagnostics.push(
          remusHashOnlyLineage(
            'primitive',
            'Remus sphere hemispheres could not each be proved to hold exactly one pole.'
          )
        );
        break;
      }
      for (const role of ['z-max', 'z-min'] as const) {
        addUniqueSemanticAssignment(
          faces,
          'face',
          `primitive.sphere.face.${role}`,
          (candidate) => roles.get(candidate.handle) === role,
          assignments,
          diagnostics,
          'primitive'
        );
      }
      break;
    }
  }

  return mergeRemusLineageStates([
    createRemusSemanticLineage(feature.featureId, 'primitive', assignments),
    ...diagnostics
  ]);
}

/**
 * A direct edit reports no output relation, so its result normally drops to
 * hash-only lineage — which is what makes every downstream reference brittle
 * under parametric edits. When the edited body is still the single solid of a
 * primitive whose semantic roles are purely geometric (a capped cylinder
 * keeps its wall/cap/rim roles across a cap offset or wall resize), those
 * roles re-identify the topology exactly, published under the ORIGINAL
 * producing feature so stored references keep matching. A role that is no
 * longer one-to-one publishes nothing (`createRemusSemanticLineage` keeps
 * that fail-closed), and a shape with no recognizable role at all stays
 * hash-only as before.
 */
export function rederivePrimitiveDirectEditLineage(
  kernel: RemusKernel,
  shape: ExactShape,
  producer: FeatureNode | undefined
): RemusLineageState | null {
  if (
    !producer ||
    producer.data.featureKind !== 'primitive' ||
    shape.solids.length !== 1
  ) {
    return null;
  }
  const lineage = buildPrimitiveLineage(kernel, shape.solids[0]!, producer);
  return lineage.faceReferences.size > 0 || lineage.edgeReferences.size > 0
    ? lineage
    : null;
}

/**
 * True when the modifier chain roots at a cylinder primitive — the one shape
 * whose fillet/chamfer result the role recognizer below can name. Anything
 * else in the producer chain (booleans, patterns, transforms with their own
 * result bodies) keeps the modifier hash-only.
 */
/**
 * The primitive kind an uninterrupted fillet/chamfer chain descends from, or
 * null when the chain crosses any other feature. Only these two primitives
 * have a modifier role vocabulary to republish.
 */
export function modifierChainRootPrimitive(
  document: ProjectDocument,
  targetBodyId: BodyId
): 'box' | 'cylinder' | null {
  const features = listFeaturesInOrder(document);
  const producerByBodyId = new Map(
    features.flatMap((feature) =>
      feature.bodyId ? [[feature.bodyId, feature] as const] : []
    )
  );
  const seen = new Set<BodyId>();
  let bodyId = targetBodyId;
  while (!seen.has(bodyId)) {
    seen.add(bodyId);
    const producer = producerByBodyId.get(bodyId);
    if (!producer) {
      return null;
    }
    if (producer.data.featureKind === 'primitive') {
      return producer.data.primitiveKind === 'cylinder' ||
        producer.data.primitiveKind === 'box'
        ? producer.data.primitiveKind
        : null;
    }
    if (
      producer.data.featureKind !== 'fillet' &&
      producer.data.featureKind !== 'chamfer'
    ) {
      return null;
    }
    bodyId = producer.data.targetBodyId;
  }
  return null;
}

export function modifierChainRootsAtCylinder(
  document: ProjectDocument,
  targetBodyId: BodyId
): boolean {
  return modifierChainRootPrimitive(document, targetBodyId) === 'cylinder';
}

const BOX_AXES = ['x', 'y', 'z'] as const;
const BOX_MODIFIER_SURFACES = new Set([
  'plane',
  'cylinder',
  'torus',
  'cone',
  'sphere'
]);

/**
 * The box counterpart of {@link rederiveCylinderModifierLineage}: a filleted
 * or chamfered box keeps six axis-aligned planar faces on its bounding box,
 * one per side, and those are the faces a dimension edit moves. Publishing
 * `modifier.box.face.<axis>-<min|max>` for them is what lets a face drag on
 * the modified body resolve back to the primitive dimension instead of
 * push-pulling the trimmed remainder and leaving a step in the blend rim.
 *
 * Blend and chamfer faces get no role here: chamfer planes are tilted off the
 * axes and blends are not planar, so neither can match a side predicate. A
 * side with no unique planar face — a fillet wide enough to consume it —
 * publishes nothing for that side; a foreign surface type returns null and
 * the body stays hash-only.
 */
export function rederiveBoxModifierLineage(
  kernel: RemusKernel,
  solid: number,
  feature: FeatureNode
): RemusLineageState | null {
  if (
    feature.data.featureKind !== 'fillet' &&
    feature.data.featureKind !== 'chamfer'
  ) {
    return null;
  }
  const operation = feature.data.featureKind;
  const faces = topologyCandidatesForSolid(kernel, solid).filter(
    (candidate) => candidate.kind === 'face'
  );
  const witnessOf = (candidate: RemusTopologyCandidate): FaceWitnessV1 =>
    candidate.witness as FaceWitnessV1;
  if (
    faces.some(
      (candidate) =>
        !BOX_MODIFIER_SURFACES.has(witnessOf(candidate).surfaceType)
    )
  ) {
    return null;
  }
  const boundsValues = kernel.boundingBox(solid);
  const min = quantizedPoint({
    x: boundsValues[0]!,
    y: boundsValues[1]!,
    z: boundsValues[2]!
  });
  const max = quantizedPoint({
    x: boundsValues[3]!,
    y: boundsValues[4]!,
    z: boundsValues[5]!
  });
  if (BOX_AXES.some((_axis, index) => min[index]! >= max[index]!)) {
    return null;
  }

  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageState[] = [];
  const sideFace = (
    candidate: RemusTopologyCandidate,
    axisIndex: number,
    bound: number
  ): boolean => {
    const witness = witnessOf(candidate);
    if (witness.surfaceType !== 'plane' || witness.analytic.kind !== 'plane') {
      return false;
    }
    // The witness normal is canonicalised (it may point either way) and
    // quantized (not unit length), so axis alignment is "only this component
    // is non-zero", and the side is read from the centroid sitting on the
    // bound rather than from the normal's sign.
    const normal = witness.analytic.normal;
    return (
      normal.every((component, index) =>
        index === axisIndex ? component !== 0 : component === 0
      ) &&
      witness.centroid !== null &&
      witness.centroid[axisIndex] === bound
    );
  };
  for (const [axisIndex, axis] of BOX_AXES.entries()) {
    for (const side of ['min', 'max'] as const) {
      const bound = side === 'min' ? min[axisIndex]! : max[axisIndex]!;
      const lineageName = `modifier.box.face.${axis}-${side}`;
      if (!faces.some((candidate) => sideFace(candidate, axisIndex, bound))) {
        continue;
      }
      addUniqueSemanticAssignment(
        faces,
        'face',
        lineageName,
        (candidate) => sideFace(candidate, axisIndex, bound),
        assignments,
        diagnostics,
        operation
      );
    }
  }
  if (assignments.length === 0) {
    return null;
  }
  return mergeRemusLineageStates([
    createRemusSemanticLineage(feature.featureId, operation, assignments),
    ...diagnostics
  ]);
}

/**
 * Fillet/chamfer results report no output relation, so they dropped to
 * hash-only lineage — which meant nothing stacked on a filleted body could
 * re-resolve across an upstream parametric edit. For a capped-cylinder chain
 * the modified topology is still fully role-recognizable: one Z-up
 * cylindrical wall, planar caps at the axial extremes, blend surfaces
 * between them, and closed circles classified by height. Republishing those
 * roles under the modifier feature keeps downstream picks resolvable. Every
 * predicate is radius-independent; a role that is not one-to-one publishes
 * nothing (fail-closed in `createRemusSemanticLineage`), a role with no
 * candidate is simply absent, and an unrecognizable shape — a tilted axis, a
 * foreign surface type, a vanished wall — returns null and stays hash-only.
 */
export function rederiveCylinderModifierLineage(
  kernel: RemusKernel,
  solid: number,
  feature: FeatureNode
): RemusLineageState | null {
  if (
    feature.data.featureKind !== 'fillet' &&
    feature.data.featureKind !== 'chamfer'
  ) {
    return null;
  }
  const operation = feature.data.featureKind;
  const candidates = topologyCandidatesForSolid(kernel, solid);
  const faces = candidates.filter((candidate) => candidate.kind === 'face');
  const edges = candidates.filter((candidate) => candidate.kind === 'edge');
  const surfaceOf = (candidate: RemusTopologyCandidate): string =>
    (candidate.witness as FaceWitnessV1).surfaceType;
  const walls = faces.filter(
    (candidate) => surfaceOf(candidate) === 'cylinder'
  );
  const knownSurfaces = new Set(['cylinder', 'plane', 'torus', 'cone']);
  const wallAnalytic = (walls[0]?.witness as FaceWitnessV1 | undefined)
    ?.analytic;
  if (
    walls.length !== 1 ||
    wallAnalytic?.kind !== 'cylinder' ||
    wallAnalytic.axis[0] !== 0 ||
    wallAnalytic.axis[1] !== 0 ||
    faces.some((candidate) => !knownSurfaces.has(surfaceOf(candidate)))
  ) {
    return null;
  }
  const boundsValues = kernel.boundingBox(solid);
  const zMin = quantizedPoint({
    x: boundsValues[0]!,
    y: boundsValues[1]!,
    z: boundsValues[2]!
  })[2];
  const zMax = quantizedPoint({
    x: boundsValues[3]!,
    y: boundsValues[4]!,
    z: boundsValues[5]!
  })[2];
  if (zMin >= zMax) {
    return null;
  }
  const zMid = (zMin + zMax) / 2;

  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageState[] = [];
  const addRole = (
    kind: 'edge' | 'face',
    lineageName: string,
    predicate: (candidate: RemusTopologyCandidate) => boolean
  ) => {
    const pool = kind === 'face' ? faces : edges;
    // A role with no candidate is legitimately absent (a single-rim fillet
    // has one blend); only present-but-ambiguous roles should diagnose.
    if (!pool.some(predicate)) {
      return;
    }
    addUniqueSemanticAssignment(
      pool,
      kind,
      lineageName,
      predicate,
      assignments,
      diagnostics,
      operation
    );
  };
  const planeAtZ = (candidate: RemusTopologyCandidate, z: number): boolean => {
    const witness = candidate.witness as FaceWitnessV1;
    return witness.surfaceType === 'plane' && witness.centroid?.[2] === z;
  };
  const blendInHalf = (
    candidate: RemusTopologyCandidate,
    lower: boolean
  ): boolean => {
    const witness = candidate.witness as FaceWitnessV1;
    if (witness.surfaceType !== 'torus' && witness.surfaceType !== 'cone') {
      return false;
    }
    const z = witness.centroid?.[2];
    return z !== undefined && z !== null && (lower ? z < zMid : z >= zMid);
  };
  const circleAt = (
    candidate: RemusTopologyCandidate,
    matches: (z: number) => boolean
  ): boolean => {
    const witness = candidate.witness as EdgeWitnessV1;
    return witness.closed && matches(witness.center[2]);
  };

  addRole(
    'face',
    'modifier.cylinder.face.wall',
    (candidate) => surfaceOf(candidate) === 'cylinder'
  );
  addRole('face', 'modifier.cylinder.face.cap.start', (candidate) =>
    planeAtZ(candidate, zMin)
  );
  addRole('face', 'modifier.cylinder.face.cap.end', (candidate) =>
    planeAtZ(candidate, zMax)
  );
  addRole('face', 'modifier.cylinder.face.blend.start', (candidate) =>
    blendInHalf(candidate, true)
  );
  addRole('face', 'modifier.cylinder.face.blend.end', (candidate) =>
    blendInHalf(candidate, false)
  );
  addRole('edge', 'modifier.cylinder.edge.rim.start', (candidate) =>
    circleAt(candidate, (z) => z === zMin)
  );
  addRole('edge', 'modifier.cylinder.edge.rim.end', (candidate) =>
    circleAt(candidate, (z) => z === zMax)
  );
  addRole('edge', 'modifier.cylinder.edge.tangent.start', (candidate) =>
    circleAt(candidate, (z) => z > zMin && z < zMid)
  );
  addRole('edge', 'modifier.cylinder.edge.tangent.end', (candidate) =>
    circleAt(candidate, (z) => z >= zMid && z < zMax)
  );

  if (assignments.length === 0) {
    return null;
  }
  return mergeRemusLineageStates([
    createRemusSemanticLineage(feature.featureId, operation, assignments),
    ...diagnostics
  ]);
}

export function planeCarrier(
  normal: Vec3,
  point: Vec3
): Extract<FaceWitnessV1['analytic'], { kind: 'plane' }> | null {
  const unit = normalized(normal);
  if (!unit) {
    return null;
  }
  const canonical = canonicalDirection(unit);
  return {
    kind: 'plane',
    normal: quantizedDirectionOf(canonical)!,
    offset: quantizeCoordinate(dot(canonical, point))
  };
}

export function cylinderCarrier(
  axisPoint: Vec3,
  axisDirection: Vec3,
  radius: number
): Extract<FaceWitnessV1['analytic'], { kind: 'cylinder' }> | null {
  const unit = normalized(axisDirection);
  if (!unit) {
    return null;
  }
  const axis = canonicalDirection(unit);
  const along = dot(axisPoint, axis);
  return {
    kind: 'cylinder',
    axis: quantizedDirectionOf(axis)!,
    axisFoot: quantizedPoint(subtract(axisPoint, scale(axis, along))),
    radius: quantizeCoordinate(radius)
  };
}

export function expectedLineWitness(start: Vec3, end: Vec3): EdgeWitnessV1 {
  const endpoints = [quantizedPoint(start), quantizedPoint(end)].sort(
    (left, right) => {
      for (let index = 0; index < 3; index += 1) {
        const difference = left[index]! - right[index]!;
        if (difference !== 0) {
          return difference;
        }
      }
      return 0;
    }
  ) as [QuantizedTopologyPoint, QuantizedTopologyPoint];
  return {
    curveType: 'LINE',
    length: quantizeCoordinate(
      Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
    ),
    closed: false,
    endpoints,
    midpoint: quantizedPoint({
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
      z: (start.z + end.z) / 2
    })
  };
}

export function expectedCircleWitness(
  center: Vec3,
  axis: Vec3,
  radius: number
): EdgeWitnessV1 {
  return {
    curveType: 'CIRCLE',
    length: quantizeCoordinate(Math.PI * 2 * radius),
    closed: true,
    center: quantizedPoint(center),
    axis: quantizedDirectionOf(axis)
  };
}

export function addFaceCarrierRole(
  candidates: readonly RemusTopologyCandidate[],
  carrier: FaceWitnessV1['analytic'] | null,
  lineageName: string,
  assignments: RemusSemanticAssignment[],
  diagnostics: RemusLineageState[]
) {
  if (!carrier) {
    diagnostics.push(
      remusHashOnlyLineage(
        'sweep',
        `Semantic role ${lineageName} has no exact analytic carrier.`
      )
    );
    return;
  }
  addUniqueSemanticAssignment(
    candidates,
    'face',
    lineageName,
    (candidate) =>
      sameAnalyticCarrier(
        (candidate.witness as FaceWitnessV1).analytic,
        carrier
      ),
    assignments,
    diagnostics,
    'sweep'
  );
}

export function addEdgeWitnessRole(
  candidates: readonly RemusTopologyCandidate[],
  witness: EdgeWitnessV1,
  lineageName: string,
  assignments: RemusSemanticAssignment[],
  diagnostics: RemusLineageState[]
) {
  addUniqueSemanticAssignment(
    candidates,
    'edge',
    lineageName,
    (candidate) => topologyWitnessesEqual('edge', candidate.witness, witness),
    assignments,
    diagnostics,
    'sweep'
  );
}

export function buildExtrudeLineage(
  kernel: RemusKernel,
  solid: number,
  feature: FeatureNode,
  objectId: string,
  data: SketchObjectData,
  basis: PlaneBasis,
  distance: number,
  scope: Record<string, number>,
  documentUnits: UnitSystem,
  /** Current editable vertices in authored edge order after explicit promotion. */
  profileVertices?: readonly Vec2Like[]
): RemusLineageState {
  const candidates = topologyCandidatesForSolid(kernel, solid);
  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageState[] = [];
  const startOrigin = basis.origin;
  const endOrigin = {
    x: basis.origin.x + basis.normal.x * distance,
    y: basis.origin.y + basis.normal.y * distance,
    z: basis.origin.z + basis.normal.z * distance
  };
  addFaceCarrierRole(
    candidates,
    planeCarrier(basis.normal, startOrigin),
    `sweep.face.cap.start.${objectId}`,
    assignments,
    diagnostics
  );
  addFaceCarrierRole(
    candidates,
    planeCarrier(basis.normal, endOrigin),
    `sweep.face.cap.end.${objectId}`,
    assignments,
    diagnostics
  );

  if (data.objectKind === 'circle') {
    const center = pointOnPlane(
      basis,
      {
        x: resolveParamValue(data.centerX, scope, 'center X', documentUnits),
        y: resolveParamValue(data.centerY, scope, 'center Y', documentUnits)
      },
      0
    );
    const radius = resolveParamValue(
      data.radius,
      scope,
      'radius',
      documentUnits
    );
    addFaceCarrierRole(
      candidates,
      cylinderCarrier(center, basis.normal, radius),
      `sweep.face.side.${objectId}.circle`,
      assignments,
      diagnostics
    );
    const endCenter = {
      x: center.x + basis.normal.x * distance,
      y: center.y + basis.normal.y * distance,
      z: center.z + basis.normal.z * distance
    };
    addEdgeWitnessRole(
      candidates,
      expectedCircleWitness(center, basis.normal, radius),
      `sweep.edge.cap.start.${objectId}.circle`,
      assignments,
      diagnostics
    );
    addEdgeWitnessRole(
      candidates,
      expectedCircleWitness(endCenter, basis.normal, radius),
      `sweep.edge.cap.end.${objectId}.circle`,
      assignments,
      diagnostics
    );
  } else {
    const localPoints =
      profileVertices ?? profilePoints(data, scope, documentUnits);
    const startPoints = localPoints.map((point) =>
      pointOnPlane(basis, point, 0)
    );
    const endPoints = startPoints.map((point) => ({
      x: point.x + basis.normal.x * distance,
      y: point.y + basis.normal.y * distance,
      z: point.z + basis.normal.z * distance
    }));
    const sweepDirection = scale(basis.normal, distance);
    for (let index = 0; index < startPoints.length; index += 1) {
      const next = (index + 1) % startPoints.length;
      const start = startPoints[index]!;
      const startNext = startPoints[next]!;
      const end = endPoints[index]!;
      const endNext = endPoints[next]!;
      const edgeDirection = subtract(startNext, start);
      addFaceCarrierRole(
        candidates,
        planeCarrier(cross(edgeDirection, sweepDirection), start),
        `sweep.face.side.${objectId}.${index}`,
        assignments,
        diagnostics
      );
      addEdgeWitnessRole(
        candidates,
        expectedLineWitness(start, startNext),
        `sweep.edge.cap.start.${objectId}.${index}`,
        assignments,
        diagnostics
      );
      addEdgeWitnessRole(
        candidates,
        expectedLineWitness(end, endNext),
        `sweep.edge.cap.end.${objectId}.${index}`,
        assignments,
        diagnostics
      );
      addEdgeWitnessRole(
        candidates,
        expectedLineWitness(start, end),
        `sweep.edge.side.${objectId}.vertex.${index}`,
        assignments,
        diagnostics
      );
    }
  }

  return mergeRemusLineageStates([
    createRemusSemanticLineage(feature.featureId, 'sweep', assignments),
    ...diagnostics
  ]);
}

export function buildRevolveLineage(
  kernel: RemusKernel,
  solid: number,
  feature: FeatureNode,
  objectId: string,
  data: SketchObjectData,
  basis: PlaneBasis,
  axisDirection: Vec3,
  axisPoint: Vec3,
  scope: Record<string, number>,
  documentUnits: UnitSystem,
  /** Current editable vertices in authored edge order after explicit promotion. */
  profileVertices?: readonly Vec2Like[]
): RemusLineageState {
  const candidates = topologyCandidatesForSolid(kernel, solid);
  const assignments: RemusSemanticAssignment[] = [];
  const diagnostics: RemusLineageState[] = [];
  if (data.objectKind === 'circle') {
    addUniqueSemanticAssignment(
      candidates,
      'face',
      `sweep.face.side.${objectId}.circle`,
      (candidate) =>
        (candidate.witness as FaceWitnessV1).surfaceType === 'torus',
      assignments,
      diagnostics,
      'sweep'
    );
  } else {
    const points = (
      profileVertices ?? profilePoints(data, scope, documentUnits)
    ).map((point) => pointOnPlane(basis, point, 0));
    const axis = normalized(axisDirection)!;
    const axisFoot = subtract(axisPoint, scale(axis, dot(axisPoint, axis)));
    const decomposition = (point: Vec3) => {
      const fromAxisPoint = subtract(point, axisPoint);
      const along = dot(fromAxisPoint, axis);
      const center = {
        x: axisPoint.x + axis.x * along,
        y: axisPoint.y + axis.y * along,
        z: axisPoint.z + axis.z * along
      };
      const radial = subtract(point, center);
      return {
        along,
        center,
        radial,
        radius: Math.hypot(radial.x, radial.y, radial.z)
      };
    };
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index]!;
      const next = points[(index + 1) % points.length]!;
      const a = decomposition(current);
      const b = decomposition(next);
      const sameRadial =
        samePoint(quantizedPoint(a.radial), quantizedPoint(b.radial)) &&
        quantizeCoordinate(a.radius) > 0;
      const sameAlong =
        quantizeCoordinate(a.along) === quantizeCoordinate(b.along);
      const carrier = sameRadial
        ? cylinderCarrier(axisFoot, axis, a.radius)
        : sameAlong
          ? planeCarrier(axis, a.center)
          : null;
      addFaceCarrierRole(
        candidates,
        carrier,
        `sweep.face.side.${objectId}.${index}`,
        assignments,
        diagnostics
      );
      if (quantizeCoordinate(a.radius) > 0) {
        addEdgeWitnessRole(
          candidates,
          expectedCircleWitness(a.center, axis, a.radius),
          `sweep.edge.profile.${objectId}.vertex.${index}`,
          assignments,
          diagnostics
        );
      }
    }
  }
  return mergeRemusLineageStates([
    createRemusSemanticLineage(feature.featureId, 'sweep', assignments),
    ...diagnostics
  ]);
}
