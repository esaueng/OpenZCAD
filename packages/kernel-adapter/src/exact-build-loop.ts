import type { PatternOverlapWorkers } from './pattern-overlap-workers';
import type { EdgeSelectionMemory } from './exact-edge-selection-transport';
import type { ImportedMeshStore } from './exact-imported-mesh-cache';
import { OperationCancellationToken, type RemusKernel } from './remus-runtime';
import {
  isBuildCancelled,
  throwIfBuildCancelled,
  type BuildCancellation,
  type BuildCancellationSignal
} from './exact-cancellation';
import {
  getParameterScope,
  historyForkMessage,
  historyForks,
  typedParameterMisuse,
  listFeaturesInOrder,
  type HistoryFork
} from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  type ArtifactId,
  type BodyId,
  type FeatureId,
  type FeatureNode,
  type FeatureWarning,
  type ImportedSourceReference,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import type { ExactBuildResult, ImportedStepDiagnostics } from './exact-types';
import { assertFeatureSketchProjectionsValid } from './exact-sketch-projection-failures';
import type {
  StrictUnionVerdict as BooleanHelperStrictUnionVerdict,
  UnionVerdictsWithMeshBudget
} from './exact-boolean-helpers';
import {
  buildFeature,
  completePreparedFeatureLineage
} from './exact-feature-builders';
import {
  IdleLineageViewBuilder,
  type IdleLineageView
} from './exact-idle-lineage-view';
import { kernelRefusalRecordOf } from './kernel-refusal';
import type {
  StepReaderKind,
  StepTranslation,
  StepTranslationKey
} from './kernel-step-import';
import { blendAdviceOf } from './exact-edge-modifiers';
import { noteReferenceRecaptureFeature } from './reference-recapture-slot';
import {
  captureFeatureEntryState,
  firstManualSuppressionIndex,
  passFailedFeatureThrough,
  passSuppressedFeatureThrough,
  withholdReferenceRepairs
} from './exact-suppression';

/**
 * A parsed STEP import held for reuse: the translator's exact arena document
 * plus the diagnostics the parse produced, so a cache hit reports what the
 * original parse reported rather than a silently emptier set.
 */
export interface CachedImportedStep {
  document: Uint8Array;
  /**
   * Accepted roots' zero-based indices in the file's declared order, so a
   * cache restore excludes rejected roots before applying subset selection.
   */
  acceptedDeclaredIndices: number[];
  diagnostics: ImportedStepDiagnostics;
}

/**
 * Adapter-owned cache of parsed imports. The build loop only reads and
 * writes through this seam; retention and eviction stay with the owner.
 */
export interface ImportedStepStore {
  /**
   * Converted imported-mesh payloads, shared across rebuilds the same way
   * and cleared with this store (see `ImportedMeshCache`).
   */
  readonly meshes?: ImportedMeshStore;
  lookup(checksum: string): CachedImportedStep | undefined;
  store(
    checksum: string,
    document: Uint8Array,
    acceptedDeclaredIndices: number[],
    diagnostics: ImportedStepDiagnostics,
    pinned: ReadonlySet<string>
  ): 'cached' | 'budget-exceeded' | 'rejected-roots';
  /**
   * A translation the device-local store held for `key`, found by the
   * prefetch that produced `sources` (the build's own source map). Such an
   * import's source bytes were deliberately not read.
   */
  heldTranslation?(
    sources: ReadonlyMap<string, Uint8Array>,
    key: StepTranslationKey
  ): StepTranslation | undefined;
  /**
   * The translator ran for a reference-form import of the build that uses
   * `sources`, and its result adopted: the store keeps it, and the rest of
   * that build (every other body of a multi-body import) adopts it rather
   * than translating the same bytes again.
   */
  translated?(
    sources: ReadonlyMap<string, Uint8Array>,
    key: StepTranslationKey,
    translation: StepTranslation
  ): void;
  /**
   * A held translation refused to adopt; see `heldTranslation`. It is not
   * offered again.
   */
  rejectedTranslation?(key: StepTranslationKey): void;
  /**
   * Reads the source of an import whose held translation refused to adopt,
   * which the prefetch deliberately skipped, so the same build translates
   * it instead of failing the body. Undefined when it cannot be read; never
   * rejects.
   */
  recoverSource?(
    ref: ImportedSourceReference,
    context: {
      artifactId: ArtifactId;
      sourceName: string;
      cancellation?: BuildCancellationSignal;
    }
  ): Promise<Uint8Array | undefined>;
}

export type { StepReaderKind };

/**
 * Strict verdicts the union gate established while producing a solid, keyed
 * by kernel handle, handed to the same sync's measurement pass so it does
 * not validate the same handle again. Scoped to one sync: handles are never
 * mutated in place after their feature ran, and the map dies with the sync.
 */
export type StrictUnionVerdicts = UnionVerdictsWithMeshBudget;

/**
 * What the union gate learned about a solid while producing it, so the
 * later checks on the same handle (the union refusal, the strict
 * measurement pass) reuse the verdict instead of validating a NURBS-heavy
 * body again. `meshClosed` stays undefined when it was never needed: a
 * solid whose strict validation already failed is refused without
 * tessellating it.
 */
export type StrictUnionVerdict = BooleanHelperStrictUnionVerdict;

/**
 * Everything a per-feature builder may touch: the kernel, the document and
 * its parameter scope, the accumulating build result, and the import seams.
 * One shared shape keeps the 21 builders' signatures uniform.
 */
export interface FeatureBuildContext {
  /** Build-local alternate metadata, never another kernel or geometry cache. */
  idleLineageView?: IdleLineageViewBuilder;
  /** Only the terminal face drag may defer output naming for a disposable mesh. */
  deferredDirectEditFeatureId?: FeatureId;
  kernel: RemusKernel;
  document: ProjectDocument;
  scope: Record<string, number>;
  result: ExactBuildResult;
  importSources: ReadonlyMap<string, Uint8Array>;
  pinnedImports: ReadonlySet<string>;
  /**
   * Transient lineage demand for this rebuild: body ids whose producing
   * booleans must probe. UI state only, never persisted; threaded into
   * `booleanEvolutionProbeNeeded` alongside the persisted gate.
   */
  lineageDemand?: ReadonlySet<BodyId>;
  importedSteps?: ImportedStepStore;
  /**
   * Strict verdicts the union gate established on the solids it produced,
   * keyed by kernel handle, for the measurement pass of the same sync.
   * Scoped to one sync: handles are never mutated in place after their
   * feature ran, and the map is dropped before the next sync builds
   * anything.
   */
  strictVerdicts?: StrictUnionVerdicts;
  /**
   * The linear display deflection a body was last meshed at, if the adapter
   * holds one (see `heldDisplayTessellation`). The union gate meshes its
   * result at that value when the body's size stays close, so the projection
   * it retains for measurement is the one measurement asks for and the
   * kernel's per-face mesh reuse applies to it.
   */
  heldDisplayDeflection?: (bodyId: BodyId) => number | undefined;
  /**
   * This rebuild's cancellation state. Always set by the loop itself (one
   * shared kernel token per build); builders read the token for the
   * cancellable booleans and the signal for their own probes. Optional only
   * so a directly constructed context still compiles.
   */
  cancellation?: BuildCancellation;
  /**
   * The adapter's memory of hash-only edge selections, which lets a fillet
   * or chamfer follow its edges across an upstream resize
   * (`exact-edge-selection-transport.ts`). Absent, nothing is carried.
   */
  edgeSelections?: EdgeSelectionMemory;
  /**
   * This build is an edit's preview or validation and may propose carrying
   * a hash-only selection (reported in `edgeHashRepairs`). A plain build
   * never carries, so its result depends on the document alone.
   */
  proposeCarry?: boolean;
  /**
   * Told when a hash-only edge pick no longer resolves as stored: the only
   * point at which a carry-proposing build and a plain build of the same
   * document can differ. Observation only.
   */
  onUnresolvedEdgeHash?: () => void;
}

/** The narrowed data payload for one feature kind (or a union of kinds). */
export type FeatureDataOf<K extends FeatureNode['data']['featureKind']> =
  Extract<FeatureNode['data'], { featureKind: K }>;

export interface PrimitiveReuse {
  restore(
    index: number,
    feature: FeatureNode,
    result: ExactBuildResult
  ): boolean;
  store(index: number, feature: FeatureNode, result: ExactBuildResult): void;
}

function* buildDocumentHistorySteps(
  workers: PatternOverlapWorkers | undefined,
  kernel: RemusKernel,
  document: ProjectDocument,
  importSources: ReadonlyMap<string, Uint8Array> = new Map(),
  /** Import checksums this build reads; see {@link ImportedStepStore}. */
  pinnedImports: ReadonlySet<string> = new Set(importSources.keys()),
  /**
   * Prefix-restore continuation: the kernel already holds the state after
   * feature `startIndex - 1` and `initial` is that point's JS state, so
   * the loop replays only `startIndex..end`. The scope errors seeded into
   * fresh warnings below are already inside `initial`.
   */
  resume?: {
    startIndex: number;
    initial: ExactBuildResult;
    idleLineageView?: IdleLineageView;
    idleLineageIsCurrent?: boolean;
  },
  /** Parsed imported-STEP results shared across rebuilds, keyed by checksum. */
  importedSteps?: ImportedStepStore,
  /** Runs after every feature index this call executed, failed included. */
  onFeature?: (
    index: number,
    result: ExactBuildResult,
    idleView?: IdleLineageView
  ) => void,
  /** Diagnostic hook before synchronous feature work begins. */
  onFeatureStart?: (index: number) => void,
  /** Receives the union gate's verdicts; see {@link FeatureBuildContext}. */
  strictVerdicts?: StrictUnionVerdicts,
  primitiveReuse?: PrimitiveReuse,
  /**
   * Cooperative cancel for a superseded rebuild. Checked at each feature
   * boundary; a fired signal throws the typed `cancelled` refusal instead of
   * returning, so a cancelled build commits nothing. Absent, the loop runs
   * exactly as before.
   */
  signal?: BuildCancellationSignal,
  /**
   * Transient lineage demand for this rebuild. Threaded into the context so
   * `buildBooleanFeature` probes demanded bodies; the history digest carries
   * the same bit so a carrier-only checkpoint is never reused once demanded.
   */
  lineageDemand?: ReadonlySet<BodyId> | readonly BodyId[],
  /** See {@link FeatureBuildContext.heldDisplayDeflection}. */
  heldDisplayDeflection?: (bodyId: BodyId) => number | undefined,
  deferredDirectEditFeatureId?: FeatureId,
  trackIdleLineageViews = false,
  /** See {@link FeatureBuildContext.edgeSelections}. */
  edgeSelections?: EdgeSelectionMemory,
  /** See {@link FeatureBuildContext.proposeCarry}. */
  proposeCarry = false,
  /** See {@link FeatureBuildContext.onUnresolvedEdgeHash}. */
  onUnresolvedEdgeHash?: () => void
): Generator<void | Promise<void>, ExactBuildResult> {
  const { scope, errors } = getParameterScope(document);
  // F05: a feature fed a typed parameter as the wrong quantity (a length as
  // a revolve angle) is refused by name rather than built from the number.
  const misuse = new Map<string, string>();
  for (const entry of typedParameterMisuse(document)) {
    if (entry.featureId && !misuse.has(entry.featureId)) {
      misuse.set(entry.featureId, entry.message);
    }
  }
  const result: ExactBuildResult = resume?.initial ?? {
    shapes: new Map(),
    sketchBases: new Map(),
    datumFrames: new Map(),
    datumAxes: new Map(),
    datumPoints: new Map(),
    datumCsys: new Map(),
    consumed: new Set(),
    importedStepDiagnostics: new Map(),
    meshBodies: new Set(),
    partialRevolveBodies: new Set(),
    warnings: [...errors],
    featureWarnings: [],
    referenceRepairs: []
  };
  const startIndex = resume?.startIndex ?? 0;
  const features = listFeaturesInOrder(document);
  // Features after this index build on a model with a step left out; see
  // `withholdReferenceRepairs`. Read from the document, not from this run, so
  // a prefix-restored build draws the same line as a full one.
  const firstSuppressed = firstManualSuppressionIndex(features);
  // The same line after a failed feature, which passes its input through
  // too. A failure is known only by running, so a prefix-restored build reads
  // it from the restored attribution, which records every earlier failure.
  let downstreamOfFailure = result.featureWarnings.some(
    (warning) => warning.kind === 'build-failed'
  );
  // ADR-025: a feature that builds on a body an earlier step already
  // replaced says so. Read from the document, so a prefix-restored build
  // reports the same branches as a full one; geometry is untouched.
  const forks = new Map<FeatureId, HistoryFork[]>();
  for (const fork of historyForks(document)) {
    forks.set(fork.featureId, [...(forks.get(fork.featureId) ?? []), fork]);
  }
  const normalizedDemand =
    lineageDemand === undefined
      ? undefined
      : lineageDemand instanceof Set
        ? lineageDemand
        : new Set(lineageDemand);
  // One shared token per build: it latches on the first observed cancel, so
  // every later boolean in the same superseded build refuses at the kernel.
  const cancellation: BuildCancellation | undefined =
    signal === undefined
      ? undefined
      : { signal, token: new OperationCancellationToken() };
  const idleLineageView = trackIdleLineageViews
    ? new IdleLineageViewBuilder(
        document,
        result,
        resume?.idleLineageView,
        resume === undefined || resume.idleLineageIsCurrent === true
      )
    : undefined;
  const ctx: FeatureBuildContext = {
    idleLineageView,
    deferredDirectEditFeatureId,
    kernel,
    // A prefix-restored build resumes with the re-projected geometry its
    // earlier sketches already published.
    document: withSketchObjectOverrides(document, result.sketchObjectOverrides),
    scope,
    result,
    importSources,
    pinnedImports,
    ...(normalizedDemand !== undefined
      ? { lineageDemand: normalizedDemand }
      : {}),
    importedSteps,
    strictVerdicts,
    ...(heldDisplayDeflection === undefined ? {} : { heldDisplayDeflection }),
    ...(cancellation === undefined ? {} : { cancellation }),
    ...(edgeSelections === undefined ? {} : { edgeSelections }),
    ...(proposeCarry ? { proposeCarry: true } : {}),
    ...(onUnresolvedEdgeHash ? { onUnresolvedEdgeHash } : {})
  };

  try {
    for (let index = startIndex; index < features.length; index += 1) {
      const feature = features[index]!;
      // A superseded rebuild stops at the next feature boundary: the
      // in-flight WASM call still runs to completion, everything after it
      // does not start.
      throwIfBuildCancelled(signal);
      idleLineageView?.begin(result);
      onFeatureStart?.(index);
      noteReferenceRecaptureFeature(feature.featureId);
      if (isFeatureSuppressed(feature)) {
        const message = `Feature "${feature.name}": Suppressed; skipped during exact rebuild.`;
        result.warnings.push(message);
        // Suppression is a status, not a failure. It reads identically to the
        // catch below once it is a string, which is why the attribution has to
        // be recorded rather than parsed back out.
        attribute(result, feature, message, 'suppressed');
        // A skipped step that replaced one body leaves that body, unchanged,
        // where its dependents look for the result (F1 follow-up).
        passSuppressedFeatureThrough(result, feature);
        noteReferenceRecaptureFeature(null);
        onFeature?.(index, result, idleLineageView?.finish(feature, result));
        yield;
        continue;
      }
      const withheld =
        downstreamOfFailure ||
        (firstSuppressed >= 0 && index > firstSuppressed);
      const entry = captureFeatureEntryState(result, feature);
      try {
        const wrongQuantity = misuse.get(feature.featureId);
        if (wrongQuantity) throw new Error(wrongQuantity);
        assertFeatureSketchProjectionsValid(result, feature.data);
        // Downstream of a failure nothing the build learns is written back
        // (`withholdReferenceRepairs`), so a hash-only pick is not carried
        // there either: a carry it could not store would build geometry the
        // saved document cannot rebuild. A manual suppression is different:
        // the pick was recorded on the very model the build shows, with that
        // step left out, and the dimension-edit gate refuses any change to
        // which steps are suppressed. The carried hashes therefore name the
        // same edges in the same model, and are stored with the edit.
        if (downstreamOfFailure) {
          delete ctx.edgeSelections;
        } else if (edgeSelections !== undefined) {
          ctx.edgeSelections = edgeSelections;
        }
        if (!primitiveReuse?.restore(index, feature, result)) {
          const pending = buildFeature(ctx, feature, workers);
          if (pending) {
            yield pending.ready;
            throwIfBuildCancelled(signal);
            pending.finish();
          }
          primitiveReuse?.store(index, feature, result);
        } else {
          completePreparedFeatureLineage(ctx, feature);
        }
        if (feature.data.featureKind === 'sketch') {
          // I01: every later feature reads this sketch's linked projections
          // where the build just re-projected them.
          ctx.document = withSketchObjectOverrides(
            document,
            result.sketchObjectOverrides
          );
        }
        if (withheld) {
          withholdReferenceRepairs(result, feature, {
            keepCarries: !downstreamOfFailure
          });
        }
      } catch (error) {
        idleLineageView?.abandon();
        // Cancellation is not a feature verdict: recording it as a warning
        // would continue the build it exists to stop, and commit a partial
        // result as if the remaining features had run.
        if (isBuildCancelled(error)) {
          throw error;
        }
        const reason =
          error instanceof Error ? error.message : 'exact geometry failed';
        const message = `Feature "${feature.name}": ${reason}`;
        result.warnings.push(message);
        // A refused kernel operation carries its category with it, however
        // deeply the builder wrapped the error. Recording it here is what lets
        // downstream code tell "the engine will not do this pair" from "the
        // body came back malformed" without matching on the sentence.
        attribute(
          result,
          feature,
          message,
          'build-failed',
          kernelRefusalRecordOf(error),
          blendAdviceOf(error)
        );
        // ADR-017 November 2026: a failed step that replaced one body leaves
        // that body, unchanged, where its dependents look for the result —
        // as a suppressed one does — instead of failing every one of them.
        passFailedFeatureThrough(result, feature, entry);
        downstreamOfFailure = true;
      }
      for (const fork of forks.get(feature.featureId) ?? []) {
        const message = `Feature "${feature.name}": ${historyForkMessage(document, fork)}`;
        result.warnings.push(message);
        attribute(result, feature, message, 'history-fork');
      }
      noteReferenceRecaptureFeature(null);
      onFeature?.(index, result, idleLineageView?.finish(feature, result));
      yield;
    }
    return result;
  } finally {
    noteReferenceRecaptureFeature(null);
    cancellation?.token.free();
  }
}

/**
 * The document as later features must read it: each moved linked sketch
 * projection (I01) carries its re-projected geometry in place of the stored
 * one. Without overrides it is the document itself.
 */
export function withSketchObjectOverrides(
  document: ProjectDocument,
  overrides: ReadonlyMap<string, SketchObjectData> | undefined
): ProjectDocument {
  if (!overrides || overrides.size === 0) return document;
  const nodes = { ...document.nodes };
  for (const [objectId, data] of overrides) {
    const node = nodes[objectId];
    if (node?.kind === 'sketch-object') {
      nodes[objectId] = { ...node, objectKind: data.objectKind, data };
    }
  }
  return { ...document, nodes };
}

type HistoryInputs =
  Parameters<typeof buildDocumentHistorySteps> extends [
    unknown,
    ...infer Inputs
  ]
    ? Inputs
    : never;

/** Synchronous replay for callers that do not need worker message delivery. */
export function buildDocumentHistory(...args: HistoryInputs): ExactBuildResult {
  const steps = buildDocumentHistorySteps(undefined, ...args);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * Same ordered replay, with optional task-level yields between features. The
 * generator owns the cancellation token; closing it also frees the token when
 * the scheduler throws. Kernel calls and checkpoint commits remain indivisible.
 */
export async function buildDocumentHistoryAsync(
  controls: {
    yieldControl?: () => Promise<void> | void;
    /** Open synchronous read scopes only while advancing the generator. */
    runStep?: <T>(step: () => T) => T;
  },
  ...args: HistoryInputs
): Promise<ExactBuildResult> {
  const steps = buildDocumentHistorySteps(undefined, ...args);
  const runStep = controls.runStep ?? ((step) => step());
  try {
    let step = runStep(() => steps.next());
    while (!step.done) {
      const pending = controls.yieldControl?.();
      if (pending) await pending;
      step = runStep(() => steps.next());
    }
    return step.value;
  } catch (error) {
    // Throwing into the suspended loop runs its token-owning finally block.
    runStep(() => steps.throw(error));
    throw error;
  }
}

/**
 * Records who a loop-raised warning belongs to, alongside the string itself.
 *
 * The list is session-only — `attachDerivedState` strips it — so it never
 * reaches a saved or replayed document, and nothing downstream may treat it
 * as model state.
 */
function attribute(
  result: { warnings: string[]; featureWarnings: FeatureWarning[] },
  feature: { featureId: FeatureId; name: string },
  message: string,
  kind: FeatureWarning['kind'],
  kernelRefusal?: FeatureWarning['kernelRefusal'],
  blendAdvice?: FeatureWarning['blendAdvice']
): void {
  result.featureWarnings.push({
    featureId: feature.featureId,
    featureName: feature.name,
    message,
    kind,
    ...(kernelRefusal ? { kernelRefusal } : {}),
    ...(blendAdvice ? { blendAdvice } : {})
  });
}

/** Advance each feature inside its memo scope, yielding only after closing it. */
export async function buildDocumentHistoryCooperatively(
  scheduling: {
    run<T>(work: () => T): T;
    checkpoint(): Promise<void>;
    patternWorkers?: PatternOverlapWorkers;
  },
  ...args: HistoryInputs
): Promise<ExactBuildResult> {
  const steps = buildDocumentHistorySteps(scheduling.patternWorkers, ...args);
  try {
    while (true) {
      const step = scheduling.run(() => steps.next());
      if (step.done) return step.value;
      if (step.value) await step.value;
      else await scheduling.checkpoint();
    }
  } catch (error) {
    // Close the generator's transaction/cancellation token even if yielding
    // itself fails. The generator's finally runs before the error propagates.
    scheduling.run(() => steps.throw(error));
    throw error;
  }
}
