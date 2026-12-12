/**
 * Incremental prefix rebuild cache: digests, snapshots, and the checkpoint
 * table types behind `syncDocument`'s restore-and-replay path.
 *
 * `syncDocument` used to rebuild the whole history in a throwaway kernel on
 * every call. The adapter now keeps ONE long-lived history kernel and takes a
 * kernel checkpoint plus a JS-state snapshot at selected feature prefixes,
 * up to the retention limit. The next sync digests the eligible prefix,
 * restores the longest checkpoint whose entire prefix still matches, and replays
 * the remaining suffix. The kernel
 * preserves still-live prefix handles after `restore`; handles allocated
 * after it are permanently retired, never reused for a different entity.
 * Retirement before the checkpoint barrier is not undone, so prefix handles
 * are probed before replay and every measurement hit needs a live witness.
 *
 * Export, mesh-quality and imported-face recognition share this history
 * kernel and restore its last retained prefix after operating. Sketch solves
 * use a separate kernel. Scratch checkpoints must be restored and discarded
 * before returning so the kernel stack and adapter table remain aligned.
 */
import {
  documentPrintClearance,
  expressionIdentifiers,
  featureReadsPrintClearance,
  findSketch,
  getParameterScope,
  historyForkMessages,
  parameterKindsOf,
  keyableImportedNodeData
} from '@openzcad/document-core';
import {
  importedSourceReferenceOf,
  isFeatureRollbackSuppressed,
  type FeatureNode,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import type { BodyId, GeometryBodyRepresentation } from '@openzcad/shared';
import type {
  ExactBuildResult,
  ExactShape,
  ImportedStepDiagnostics,
  MeasuredShape,
  MeasurementWitness
} from './exact-types';
import { bezierProfileEdgesEnabled } from './profile-bezier-edges';
import {
  booleanEvolutionProbeNeeded,
  isBooleanEvolutionProbeEligible,
  type BooleanLineageDemand
} from './exact-boolean-evolution';
import type { RemusKernel } from './remus-runtime';
import type { IdleLineageView } from './exact-idle-lineage-view';
import type { AxialExtentCertificate } from './exact-axial-extent';
import { featureProfileAwaitsFonts } from './feature-profile-dependencies';

/**
 * Retained checkpoints are full `Topology` arena clones (the kernel
 * copy-on-writes the arena at the first mutation after each checkpoint), so
 * the cap bounds their COUNT, not their bytes or the kernel's lifetime arena
 * allocation. Later checkpoints are spaced geometrically to cover longer
 * histories within the same count. Suppressed and failed features participate
 * in the digest spans, preserving their build state and attributed warnings.
 */
export const MAX_HISTORY_CHECKPOINTS = 32;

/** Accounted topology storage; excludes allocator/session/cache/GPU overhead. */
export const MAX_HISTORY_CHECKPOINT_ESTIMATED_BYTES = 128 * 1024 * 1024;

/** Rebuild the kernel before retired replay allocations grow without bound. */
export const MAX_HISTORY_REPLAY_WORK = 512;

/**
 * Arena retention (H02 whole-worker retention). A checkpoint restore retires
 * every later slot as a tombstone that keeps its value, and slots are never
 * reused, so each edit leaves its replay's entities behind: a feature that
 * is cheap to count (one fillet) can retire ten thousand slots. Every
 * checkpoint copy and every copy-on-write after one clones those tombstones
 * too, so a long session grows the worker's memory and slows each edit even
 * while {@link MAX_HISTORY_REPLAY_WORK} is far off. Once retired slots reach
 * {@link HISTORY_ARENA_COMPACT_RETIRED_SLOTS} and outnumber the live ones
 * {@link HISTORY_ARENA_RETIRED_PER_LIVE} times over, the kernel is worn: idle
 * work replays the history into a fresh kernel and swaps it in. A session
 * that never idles is recycled before its next build at
 * {@link HISTORY_ARENA_RECYCLE_RETIRED_SLOTS}.
 */
export const HISTORY_ARENA_COMPACT_RETIRED_SLOTS = 65_536;
export const HISTORY_ARENA_RECYCLE_RETIRED_SLOTS = 262_144;
export const HISTORY_ARENA_RETIRED_PER_LIVE = 4;

export interface HistoryArenaRetentionLimits {
  compactRetiredSlots?: number;
  recycleRetiredSlots?: number;
}

/** How worn a history kernel's arena is, from its checkpoint memory stats. */
export function historyArenaWear(
  memory: Pick<CheckpointMemoryStats, 'allocatedSlots' | 'retiredSlots'>,
  limits: HistoryArenaRetentionLimits = {}
): 'fresh' | 'worn' | 'exhausted' {
  const retired = memory.retiredSlots;
  const live = Math.max(0, memory.allocatedSlots - retired);
  if (retired < HISTORY_ARENA_RETIRED_PER_LIVE * live) return 'fresh';
  if (
    retired >=
    (limits.recycleRetiredSlots ?? HISTORY_ARENA_RECYCLE_RETIRED_SLOTS)
  )
    return 'exhausted';
  if (
    retired >=
    (limits.compactRetiredSlots ?? HISTORY_ARENA_COMPACT_RETIRED_SLOTS)
  )
    return 'worn';
  return 'fresh';
}

/**
 * Stable feature positions for retained checkpoints. A position cannot depend
 * on document length: appending a feature must not invalidate earlier kernel
 * checkpoints. Keep short histories dense, spend four slots at the first
 * sparse spacing, then two at each doubling. This retains prefixes 32 and 80
 * without spending 80 full snapshots. Each sync adds one tail checkpoint
 * (see `tailCheckpointIndices`), so only features after it replay.
 */
export function historyCheckpointIndices(
  featureCount: number,
  limit: number
): number[] {
  if (limit === Number.POSITIVE_INFINITY) {
    return Array.from({ length: featureCount }, (_, index) => index);
  }
  const budget = Number.isNaN(limit)
    ? 0
    : Math.min(featureCount, Math.max(0, Math.floor(limit)));
  const indices: number[] = [];
  const dense = Math.min(16, budget);
  for (let index = 0; index < dense; index += 1) indices.push(index);
  let next = dense;
  let spacing = 2;
  let firstSparseBand = true;
  while (indices.length < budget && next < featureCount) {
    const slots = firstSparseBand ? 4 : 2;
    for (let slot = 0; slot < slots && indices.length < budget; slot += 1) {
      next += spacing;
      if (next > featureCount) break;
      indices.push(next - 1);
    }
    firstSparseBand = false;
    spacing *= 2;
  }
  return indices;
}

/**
 * Where the checkpoint schedule ends: the feature before the first
 * rollback-paused one (the rollback marker), or the last feature when
 * nothing is paused (-1 when the first feature is paused).
 *
 * A feature added while History is rolled back is committed at the marker
 * (`applyRollbackPlacement`), while its drag frames and release check build
 * the command applied to the document, which appends it after the paused
 * tail. Both restore the checkpoint at the marker: the committed document
 * builds only the edit there, the candidate the paused tail and the edit. A
 * paused feature runs no kernel work (it records only its "Suppressed"
 * warning), so replaying the tail costs nothing. Ending every schedule at
 * the marker keeps the table one aligned run of source and result, as an
 * edit appended to an unpaused history keeps it, so each commit coalesces
 * the previous pair instead of replaying from the last sparse checkpoint.
 */
export function activeHistoryEnd(features: readonly FeatureNode[]): number {
  const paused = features.findIndex(isFeatureRollbackSuppressed);
  return paused < 0 ? features.length - 1 : paused - 1;
}

/**
 * A sync's checkpoint positions: the stable ones before `tail`, then `tail`.
 *
 * A complete sync's tail is its last feature, except that a terminal face
 * offset keeps its source in complete builds and previews alike. The edit's
 * own digest changes on every tick. Appending a feature, or starting a drag,
 * then restores the
 * previous sync's tail and replays only what follows it, however sparse the
 * stable positions are. Every other body keeps its handles, so its
 * measurement is reused and a prepared face move can engage. The commit
 * after a drag restores the drag's tail without replacing the checked source.
 *
 * A schedule already at `limit` gives up its latest position before the
 * tail, so the count stays within the limit. A tail that later syncs no
 * longer schedule is the last retained checkpoint; the next sync restores
 * it when its digests still match, then discards it (see `buildHistory`).
 */
export function tailCheckpointIndices(
  indices: readonly number[],
  tail: number,
  limit: number
): number[] {
  if (indices.length === 0 || tail < 0) return [...indices];
  const kept = indices.filter((index) => index < tail);
  // The same count semantics as `historyCheckpointIndices`: 2.5 allows two.
  const count = Math.floor(limit);
  if (kept.length >= count) kept.length = Math.max(0, count - 1);
  kept.push(tail);
  return kept;
}

/**
 * A complete (checked) build of a terminal face edit keeps its result as
 * well as its source: `indices` (ending at the source) plus `terminal`, when
 * that is free. The next drag, which appends another edit, then restores the
 * result instead of replaying it, and the follow-up sync of the same document
 * restores it instead of replaying it checked again. Without that slot the
 * drag's first frame replays the result checked (only the dragged edit is
 * built display-only), so its release still restores what the drag built.
 *
 * A full schedule keeps the source for the next value of the same edit.
 * If an append drops the source from the schedule, the restore coalesces
 * the consecutive source/result pair at the checked result. The
 * entry is admitted against the byte budget like any other, and is never
 * preferred over the source when the budget is short.
 */
export function withTerminalResultCheckpoint(
  indices: readonly number[],
  terminal: number,
  limit: number
): number[] {
  const last = indices.at(-1);
  return last === undefined ||
    last >= terminal ||
    indices.length >= Math.floor(limit)
    ? [...indices]
    : [...indices, terminal];
}

/**
 * Deterministic serializer for history-cache digests: keys sorted,
 * `undefined`-valued properties dropped. The same canonical form the
 * worker's whole-document rebuild cache uses, with the same accepted
 * non-injectivity: `{a: undefined}` and `{}` digest identically, which
 * matches how optional feature fields are read.
 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(record).sort()) {
        if (record[key] !== undefined) {
          sorted[key] = record[key];
        }
      }
      return sorted;
    }
    return entry;
  });
}

/**
 * Every SketchId mentioned anywhere in a feature's data, at any depth. Sweep
 * paths, loft sections, and region profiles all carry `sketchId` keys, so a
 * structural walk stays correct when a new feature kind adds one.
 */
function collectSketchIds(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectSketchIds(entry, into);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'sketchId' && typeof entry === 'string') {
        into.add(entry);
      } else {
        collectSketchIds(entry, into);
      }
    }
  }
}

/**
 * Everything outside a feature's own node that `build` reads for it and that
 * is not already part of the scope digest: the parameter values and referenced sketch nodes
 * (objects, constraints, and the plane ref that may attach to an upstream
 * face). Upstream body state needs no digesting — it is determined by the
 * earlier features, whose own digests guard it.
 */
export function historyFeatureDigest(
  document: ProjectDocument,
  feature: FeatureNode,
  index: number,
  scope: Record<string, number> = getParameterScope(document).scope,
  lineageDemand?: BooleanLineageDemand
): string {
  const sketchIds = new Set<string>();
  collectSketchIds(feature.data, sketchIds);
  const sketches = [...sketchIds].sort().map((sketchId) => {
    const sketch = findSketch(document, sketchId as SketchId);
    if (!sketch) {
      return null;
    }
    // The objects live in their own nodes: `objectIds` alone would keep a
    // radius edit invisible to the digest and serve stale geometry.
    const {
      referenceDimensions: _references,
      dimensionLabelPositions: _positions,
      // S04 composite records group lines; the lines and relations are the
      // geometry, so grouping alone must not invalidate a cached build.
      composites: _composites,
      ...geometrySketch
    } = sketch;
    return {
      sketch: geometrySketch,
      objects: sketch.objectIds.map(
        (objectId) => document.nodes[objectId] ?? null
      )
    };
  });
  // The feature node of an imported mesh or STEP carries its whole payload
  // inline, so this used to serialise it in full on every cache miss —
  // measured at 100,000 triangles, 111 ms for a 7.5-million-character digest,
  // and 243 ms at the 200,000 import cap. The same reduction the rebuild
  // cache's key uses keeps the digest exactly as content-sensitive at
  // constant size, and sharing it is what keeps the two from drifting apart.
  return stableJson({
    index,
    feature: {
      ...feature,
      data: keyableImportedNodeData(feature.data)
    },
    sketches,
    // Read only resolved values named by the explicitly audited expression
    // fields. Other builders conservatively depend on the whole scope.
    scope: digestScope(feature, scope),
    // L09: a thread or gear without its own clearance builds from the
    // document's print clearance, which no feature node carries.
    ...(featureReadsPrintClearance(feature.data)
      ? { printClearance: printClearanceDigest(document, scope) }
      : {}),
    // Whether this boolean ran the entity-evolution probe depends on the
    // features AFTER it, so appending a referencing feature changes this
    // boolean's own digest and the prefix cache rebuilds it with the probe
    // instead of serving the carrier-only snapshot to the new consumer.
    // A transient lineage demand flips the same bit: a cached carrier-only
    // checkpoint is never reused once its body (or a descendant) is demanded,
    // and the rebuild re-runs only that boolean and what follows it.
    ...(isBooleanEvolutionProbeEligible(feature)
      ? {
          booleanEvolutionProbe:
            lineageDemand === undefined ||
            booleanEvolutionProbeNeeded(document, feature, lineageDemand)
        }
      : {}),
    // The build reports this feature's history forks (ADR-025), and a later
    // union that rejoins two branches makes them a construction, not a fork
    // (`historyForks`). Resuming or pausing it, or appending it, changes the
    // warnings a checkpoint here recorded, so they are part of its digest.
    // None (`undefined`, dropped) leaves an unforked digest as it was.
    forks: historyForkMessages(document).get(feature.featureId)
  });
}

/** The resolved print clearance, or why it does not resolve. */
function printClearanceDigest(
  document: ProjectDocument,
  scope: Record<string, number>
): number | null | { error: string } {
  try {
    return documentPrintClearance(document, scope) ?? null;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Whether a feature's build waits on something this device may still
 * provide: a text face (or the font library itself) that has not loaded, or
 * an import source whose resolve failed and may yet succeed. Its failure
 * describes the moment, not the document, so it must never be retained as
 * the feature's checkpointed result — the digest has no input for it.
 * Callers skip the text walk for documents without text.
 */
export function featureAwaitsEnvironment(
  document: ProjectDocument,
  feature: FeatureNode,
  unresolvedSources: ReadonlySet<string>,
  hasText: boolean
): boolean {
  const { data } = feature;
  if (
    data.featureKind === 'imported-step' ||
    data.featureKind === 'imported-mesh'
  ) {
    return unresolvedSources.has(
      importedSourceReferenceOf(data)?.checksumSha256 ?? ''
    );
  }
  if (!hasText || data.featureKind === 'sketch') return false;
  const sketchIds = new Set<string>();
  collectSketchIds(data, sketchIds);
  return [...sketchIds].some((sketchId) => {
    const sketch = findSketch(document, sketchId as SketchId);
    return !!sketch && featureProfileAwaitsFonts(document, feature, sketch);
  });
}

/**
 * The part of the resolved scope a feature's build can read: nothing for a
 * literal-only feature, the named values for one whose expressions are all
 * visible right here, and the whole scope otherwise. Resolved values already
 * carry their transitive dependencies, so naming just the referenced
 * parameters keeps the digest exactly as change-sensitive as the build.
 */
function digestScope(
  feature: FeatureNode,
  scope: Record<string, number>
): Record<string, number | null> | undefined {
  const expressions = featureExpressions(feature);
  if (expressions) {
    const names = [
      ...new Set(
        expressions.flatMap((expression) => expressionIdentifiers(expression))
      )
    ].sort();
    if (!names.length) return undefined;
    return Object.fromEntries(names.map((name) => [name, scope[name] ?? null]));
  }
  return readsParameterScope(feature) ? scope : undefined;
}

/**
 * Every string in the payloads whose complete parameter-reading surface is
 * audited in the exact builders. Direct edit walks the entire operation so
 * fields such as `newRadius` cannot slip past an explicit list. Incidental
 * strings can only add dependencies, never hide them.
 */
function featureExpressions(feature: FeatureNode): string[] | null {
  const { data } = feature;
  let values: unknown;
  switch (data.featureKind) {
    case 'direct-edit':
      values = data.operation;
      break;
    case 'primitive':
      values = data.dimensions;
      break;
    case 'transform':
      values = data.transform;
      break;
    case 'split':
      // M11 (v170): every tool's numbers, the plane's first.
      values = data.tools ? [data.plane, ...data.tools] : data.plane;
      break;
    case 'boolean':
      values = data.activeWhen;
      break;
    default:
      return null;
  }
  const strings: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === 'string') strings.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object')
      Object.values(value as Record<string, unknown>).forEach(visit);
  };
  visit(values);
  return strings;
}

/**
 * Whether building an otherwise unenumerated feature can read a parameter.
 * Anything touching a sketch, a face reference or a derived profile stays
 * conservative until its complete parameter-reading surface is audited.
 */
function readsParameterScope(feature: FeatureNode): boolean {
  const { data } = feature;
  switch (data.featureKind) {
    case 'imported-step':
      return false;
    default:
      return true;
  }
}

/**
 * Anything that feeds every feature equally: the scope errors
 * (seeded into warnings before the first feature), the unit system, and the
 * one module-level build mode (`setBezierProfileEdges` flips how text
 * profiles convert without touching the document). Parameter values belong
 * in feature digests so parameter-independent imports can survive an edit.
 */
export function historyScopeDigest(document: ProjectDocument): string {
  const { scope, errors } = getParameterScope(document);
  return stableJson({
    units: document.units,
    errors,
    // F05: a quantity-only change leaves every value equal but can make a
    // feature's use of the parameter right or wrong; no checkpoint built
    // under the old kinds may be restored under the new ones.
    kinds: parameterKindsOf(scope),
    bezierProfileEdges: bezierProfileEdgesEnabled()
  });
}

/**
 * Structural copy of the JS half of a build. Container objects are copied;
 * leaf values (v5 references, witnesses, diagnostics, plane bases, import
 * diagnostics) are shared — every producer treats them as immutable, and the
 * lineage maps' number keys are kernel handles that the checkpoint contract
 * keeps valid for the prefix that produced them.
 */
export function cloneBuildState(result: ExactBuildResult): ExactBuildResult {
  const shapes = new Map<BodyId, ExactShape>();
  for (const [bodyId, shape] of result.shapes) {
    shapes.set(bodyId, {
      solids: [...shape.solids],
      ...(shape.referenceMesh ? { referenceMesh: shape.referenceMesh } : {}),
      ...(shape.rectangularStock !== undefined
        ? { rectangularStock: shape.rectangularStock }
        : {}),
      ...(shape.chamferSource ? { chamferSource: shape.chamferSource } : {}),
      ...(shape.sweepSource ? { sweepSource: shape.sweepSource } : {}),
      ...(shape.nativeVertices
        ? {
            nativeVertices: {
              bySolid: new Map(
                [...shape.nativeVertices.bySolid].map(([solid, references]) => [
                  solid,
                  new Map(
                    [...references].map(([handle, reference]) => [
                      handle,
                      {
                        ...reference,
                        witness: { position: [...reference.witness.position] }
                      }
                    ])
                  )
                ])
              ),
              withheldBySolid: new Map(
                [...shape.nativeVertices.withheldBySolid].map(
                  ([solid, reasons]) => [solid, new Map(reasons)]
                )
              )
            }
          }
        : {}),
      ...(shape.lineage
        ? {
            lineage: {
              faceReferences: new Map(shape.lineage.faceReferences),
              edgeReferences: new Map(shape.lineage.edgeReferences),
              diagnostics: [...shape.lineage.diagnostics]
            }
          }
        : {})
    });
  }
  return {
    shapes,
    sketchBases: new Map(result.sketchBases),
    datumFrames: new Map(result.datumFrames),
    ...(result.standardParts
      ? { standardParts: new Map(result.standardParts) }
      : {}),
    datumAxes: new Map(result.datumAxes),
    datumPoints: new Map(result.datumPoints ?? []),
    datumCsys: new Map(result.datumCsys ?? []),
    ...(result.datumFaceOutward
      ? { datumFaceOutward: new Map(result.datumFaceOutward) }
      : {}),
    consumed: new Set(result.consumed),
    importedStepDiagnostics: new Map(result.importedStepDiagnostics),
    meshBodies: new Set(result.meshBodies),
    partialRevolveBodies: new Set(result.partialRevolveBodies),
    warnings: [...result.warnings],
    // Copied with the warnings they attribute. A snapshot that carried the
    // strings without their attribution would leave every cached rebuild —
    // which is the common case — falling back to matching feature names, and
    // the gate would go on mistaking a suppression for a failure exactly
    // where it does most of its work.
    featureWarnings: result.featureWarnings.map((entry) => ({ ...entry })),
    referenceRepairs: [...result.referenceRepairs],
    ...(result.faceReferenceRepairs
      ? { faceReferenceRepairs: [...result.faceReferenceRepairs] }
      : {}),
    ...(result.edgeHashRepairs
      ? { edgeHashRepairs: [...result.edgeHashRepairs] }
      : {}),
    ...(result.sketchProjections
      ? { sketchProjections: new Map(result.sketchProjections) }
      : {}),
    ...(result.sketchProjectionBodies
      ? { sketchProjectionBodies: new Map(result.sketchProjectionBodies) }
      : {}),
    ...(result.sketchObjectOverrides
      ? { sketchObjectOverrides: new Map(result.sketchObjectOverrides) }
      : {}),
    ...(result.wrapFrames ? { wrapFrames: new Map(result.wrapFrames) } : {}),
    ...(result.builtRibs ? { builtRibs: new Set(result.builtRibs) } : {}),
    ...(result.blendEdgeWitnesses
      ? { blendEdgeWitnesses: new Map(result.blendEdgeWitnesses) }
      : {}),
    ...(result.sketchProjectionFailures
      ? { sketchProjectionFailures: new Map(result.sketchProjectionFailures) }
      : {}),
    ...(result.sketchSolverFaults
      ? { sketchSolverFaults: new Map(result.sketchSolverFaults) }
      : {})
  };
}

export interface HistoryCheckpointEntry {
  /** Checked prefix eligibility for extending a common axial prism. */
  axialExtent?: AxialExtentCertificate;
  /** Completed feature index, including every suppressed or failed feature. */
  featureIndex: number;
  /** Digests since the previous checkpoint, including this feature. */
  digests: string[];
  /** Opaque kernel checkpoint handle returned for this entry. */
  checkpointId: number;
  /** Post-feature JS state, isolated from later in-place mutation. */
  snapshot: ExactBuildResult;
  /**
   * Every hash-only edge pick up to and including this entry resolved as
   * stored, in this build and the prefix it restored, so a carry-proposing
   * build and a plain build of the document produce the same state here.
   * The digests are then the plain spelling and either build may restore
   * it. Absent, only an exact digest match restores it.
   */
  carryNeutral?: boolean;
  /** Probe signature actually represented by this snapshot's JS lineage. */
  lineageProbeKey?: string;
  /** Accounted probe key plus optional alternate provenance metadata. */
  lineageMetadataBytes?: number;
  /** Finalized alternate metadata on this same checkpoint's shipped handles. */
  idleLineageView?: {
    /** Full-prefix effective probe decisions, never just the last boolean. */
    digests: string[];
    state: IdleLineageView;
    estimatedBytes: number;
  };
}

/**
 * One body's cached measure-pass output, keyed by the solid handles that
 * produced it. Handle identity is a proof of unchanged geometry: the kernel
 * never reuses a retired handle for a different entity, and every adapter
 * path that changes a body's geometry allocates new solids (the single
 * `transformSolid` in-place mutation runs on a diagnostic-probe copy that
 * never reaches `result.shapes`). Same handles across syncs ⟹ same solids
 * ⟹ same measurement.
 *
 * The `MeasuredShape` alone is cached — never the warnings or the
 * `BodyRepresentation` wrapper. Names, colors, and diagnostics can change
 * without the geometry changing, so everything derived from them is
 * recomputed each sync from the cached measurement, which is the expensive
 * part.
 */
export interface MeasuredBodyCacheEntry {
  analysisKey?: string;
  /** Exact lineage and import diagnostics, independent of display metadata. */
  provenanceKey: string;
  /** Recounted handles and validation verdicts in the owning live kernel. */
  witness: MeasurementWitness;
  /** `shape.solids.join(',')` — the handle-identity key. */
  solidKey: string;
  /** Whether the cached measure ran with strict union validation. */
  strict: boolean;
  /** Whether exact imported-feature proofs were collected with the topology. */
  recognizedImportedFeatures: boolean;
  /**
   * Whether the opening was measured rather than published as unsupported.
   * It follows the document (only a rigidly placed import is measured), not
   * the solid, so the same handles can need either answer.
   */
  measuredOpening: boolean;
  /**
   * Total face-handle count at cache time. Recounted with exact handle sets
   * and validation verdicts before a hit; disagreement retires the arena.
   */
  faceHandleCount: number;
  /** Owned buffers plus serialized metadata/key/witness estimate. */
  bytes: number;
  measured: MeasuredShape;
  /**
   * Whether `measured`'s display mesh is closed and consistently oriented,
   * filled in the first time a hit asks. The retained buffers are never
   * mutated, so the verdict holds for the entry's lifetime.
   */
  displayMeshClosed?: boolean;
}

/** What a drag preview publishes for an unchanged body. */
export interface PreviewDisplay {
  vertices: Float32Array;
  indices: Uint32Array;
  bbox: GeometryBodyRepresentation['bbox'];
  faceCount: number;
  /** Display faces only: NURBS face geometry and edges stay pending. */
  faces: NonNullable<GeometryBodyRepresentation['topology']>['faces'];
}

/**
 * A drag preview's own display projection of a body, kept so later previews
 * can publish it again. It has the same handle-identity key and live witness
 * check as {@link MeasuredBodyCacheEntry}, but it holds no volume, edges or
 * recognition, so it only ever serves previews, never a complete sync.
 */
export interface PreviewDisplayCacheEntry {
  provenanceKey: string;
  witness: MeasurementWitness;
  solidKey: string;
  strict: boolean;
  /** Owned buffers plus serialized faces/witness estimate. */
  bytes: number;
  display: PreviewDisplay;
  /**
   * Meshed at the disposable drag tessellation. Only another drag frame may
   * reuse it; a full-quality preview (the at-rest refinement) meshes again.
   */
  coarse?: boolean;
}

/** No hash or traversal-position substitution: compare the complete record. */
export function measurementWitness(
  kernel: RemusKernel,
  shape: ExactShape,
  strict: boolean
): MeasurementWitness {
  const handles = (values: Uint32Array) =>
    Array.from(values).sort((a, b) => a - b);
  return {
    solids: shape.solids.map((solid) => ({
      solid,
      faces: handles(kernel.getSolidFaces(solid)),
      edges: handles(kernel.getSolidEdges(solid)),
      vertices: handles(kernel.getSolidVertices(solid)),
      relaxedErrors: kernel.validateSolidRelaxed(solid),
      strictErrors: strict ? kernel.validateSolid(solid) : null
    }))
  };
}

export function measurementProvenanceKey(
  shape: ExactShape,
  importedDiagnostics: ImportedStepDiagnostics | undefined,
  encoding: 'canonical' | 'snapshot' = 'canonical'
): string {
  const lineage = shape.lineage;
  const native = shape.nativeVertices;
  const data = {
    importedDiagnostics,
    nativeVertices: native && {
      qualified: [...native.bySolid]
        .sort(([a], [b]) => a - b)
        .map(([solid, references]) => [
          solid,
          [...references].sort(([a], [b]) => a - b)
        ]),
      withheld: [...native.withheldBySolid]
        .sort(([a], [b]) => a - b)
        .map(([solid, reasons]) => [
          solid,
          [...reasons].sort(([a], [b]) => a - b)
        ])
    },
    lineage: lineage && {
      faces: [...lineage.faceReferences].sort(([a], [b]) => a - b),
      edges: [...lineage.edgeReferences].sort(([a], [b]) => a - b),
      diagnostics: lineage.diagnostics
    }
  };
  return encoding === 'snapshot' ? JSON.stringify(data) : measurementJson(data);
}

/** Live cache entries normally have identical property order. Snapshot every
 * value on each read (witnesses can mutate) and pay for canonical ordering
 * only if two JSON spellings could differ solely by object member order. */
export function sameMeasurementProvenance(
  left: string,
  right: string
): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      measurementJson(JSON.parse(left)) === measurementJson(JSON.parse(right)))
  );
}

/** Same canonical JSON, without a native-to-JS replacer call for every scalar. */
function measurementJson(value: unknown): string {
  let needsNativeJson = false;
  const ordered = (entry: unknown): unknown => {
    if (!entry || typeof entry !== 'object') return entry;
    // Provenance is plain JSON data. Preserve native custom-serialization
    // behavior as well, rather than silently dropping a future toJSON value.
    if (typeof (entry as { toJSON?: unknown }).toJSON === 'function') {
      needsNativeJson = true;
      return entry;
    }
    if (Array.isArray(entry)) return entry.map(ordered);
    const record = entry as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort())
      if (record[key] !== undefined) sorted[key] = ordered(record[key]);
    return sorted;
  };
  const result = ordered(value);
  return needsNativeJson ? stableJson(value) : JSON.stringify(result);
}

/** Serialized metadata estimate plus owned buffers; not a JS heap guarantee. */
export function measuredShapeBytes(measured: MeasuredShape): number {
  const { vertices, indices, ...metadata } = measured;
  return (
    vertices.byteLength +
    indices.byteLength +
    new TextEncoder().encode(JSON.stringify(metadata)).byteLength
  );
}

/** Telemetry for tests and tuning; not part of the derived state. */
/** Kernel allocation estimates; linear pages exclude host and GPU memory. */
export interface CheckpointMemoryStats {
  linearMemoryBytes: number | null;
  estimatedBytes: number;
  currentEstimatedBytes: number;
  nextMutationEstimatedBytes: number;
  uniqueNurbsBytes: number;
  uniqueTopologies: number;
  allocatedSlots: number;
  retiredSlots: number;
  checkpoints: number;
}

/**
 * Why a history build restored no checkpoint:
 * - `fresh-kernel`: this adapter held no history kernel (first build, a
 *   worker that just started, or a cache an earlier failure dropped);
 * - `recycle`: the old kernel was retired (see `recycleReason`);
 * - `scope-changed`: the retained checkpoints belong to another project or
 *   another parameter/configuration scope;
 * - `caching-disabled`: the history schedules no checkpoints;
 * - `checkpoint-ownership` / `checkpoint-restore`: the retained table failed
 *   its integrity check, or restoring it failed;
 * - `lineage-mode`: the retained checkpoints were built in another lineage
 *   probe mode and the suffix needs a fresh arena;
 * - `no-matching-prefix`: no retained checkpoint's digests match.
 */
export type HistoryReplayReason =
  | 'fresh-kernel'
  | 'recycle'
  | 'scope-changed'
  | 'caching-disabled'
  | 'checkpoint-ownership'
  | 'checkpoint-restore'
  | 'lineage-mode'
  | 'no-matching-prefix';

export interface RebuildCacheEvent {
  /** Opt-in allocation evidence, separate from process RSS. */
  checkpointMemory?: CheckpointMemoryStats;
  /** Opt-in session-local diagnostics; byte estimate includes payload metadata. */
  measurementCache?: {
    hits: number;
    misses: Record<string, number>;
    retainedBytes: number;
    resetReason:
      | 'measurement-proof'
      | 'checkpoint-ownership'
      | 'checkpoint-restore'
      | null;
  };
  kind: 'full-rebuild' | 'prefix-restore' | 'independent-reuse';
  /**
   * The persisted session offered to this sync: `restored` when its
   * projection matched and it was published; `rejected` when restoring it
   * failed for any reason but cancellation (damage, memory, the kernel,
   * its matching code failing to load) and this sync replayed the history
   * instead. The record is then not trusted as stored again: the caller
   * replaces it with a capture of the replay. Only ever reported by the
   * sync the session was offered to.
   */
  sessionRestore?: 'restored' | 'rejected';
  /**
   * The old history kernel was retired before this sync: it exhausted its
   * replay budget, or its arena held too many retired slots
   * ({@link HISTORY_ARENA_RECYCLE_RETIRED_SLOTS}).
   */
  recycleReason?: 'replay-budget' | 'arena-retention';
  /**
   * Why this sync restored no checkpoint and replayed every feature
   * (`full-rebuild` only). Diagnostics only: a slow edit check names the
   * path it took.
   */
  replayReason?: HistoryReplayReason;
  /** Features replayed by this sync (total on a full rebuild). */
  replayed: number;
  /** Features restored from the cache (0 on a full rebuild). */
  restored: number;
  /** Independent primitive features kept in the current kernel after the prefix. */
  reusedPrimitives?: number;
  /**
   * Of those, imported STEP bodies kept in the live arena (the H02 detached
   * Text cache): a fixed import after the edited suffix is not re-imported.
   */
  reusedImports?: number;
  /** Audited immutable transform/carving branches reused in the same arena. */
  reusedPreparedFeatures?: number;
  /** Checked prefix features reused by qualified axial extent transport. */
  reusedAxialFeatures?: number;
  /** Bodies tessellated and measured by this sync. */
  remeasured: number;
  /** Bodies whose measurement was served from the per-body cache. */
  reusedMeasurements: number;
  /**
   * Of the {@link remeasured} bodies, those a restored session served its
   * stored measurements for: tessellated, but not analysed again.
   */
  storedMeasurements?: number;
}
