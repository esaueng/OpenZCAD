import { preparedBodies } from '../../../../packages/viewport/src/render/preparedBody';
import {
  ProjectionReceiver,
  projectionTransferables
} from '../lib/projectionStream';
import { GeometryWorkerError } from '../lib/workerRefusal';
import { sameLocalProjectContent } from '../lib/localProjectAutosave';
import { beginEditTrace, recordEditPhase } from '../lib/editTrace';
import type { GeometryReadyState } from '@openzcad/shared';
import type { EditAnalysisRequest } from '@openzcad/shared';
import type {
  AssemblyInterferenceOperand,
  AssemblyInterferenceReport,
  AssemblySweepComponent,
  AssemblySweepPosition,
  AssemblySweepWorkerReport,
  SurfaceAnalysisReport,
  SurfaceAnalysisRequest
} from '@openzcad/shared';
import {
  hasDraftDisplay as hasDraftBodies,
  hasPendingAnalysis,
  isExactDerivedState,
  type ExactDerivedState
} from '@openzcad/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { documentForWorker, documentForRebuild } from '../lib/meshTransport';
import { unpackReplyTopologies } from '../lib/topologyTransport';
import {
  geometryContentKey,
  lineageDemandCacheKey,
  rebindSketchGeometryForContent
} from '../worker/exactRebuildCache';
import {
  attachDerivedState,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { describeWorkerFailure } from '../lib/workerFailure';
import {
  createForegroundWork,
  isWorkerDown,
  workerOutage,
  workerQueuedOutage,
  type ForegroundWork
} from '../lib/backgroundWork';
import {
  observeWorker,
  trackOutOfMemory,
  trackWorkerFailure
} from '../lib/diagnosticSignal';
import { prefersSavingData } from '../lib/saveData';
import type {
  BodyId,
  FaceRecognitionSummary,
  ImportedFeatureReading,
  FeatureId,
  ProjectDocument,
  SketchId,
  StepProtocol,
  UnitSystem
} from '@openzcad/shared';
import type { CommandManager } from '@openzcad/command-system';
import { mark, measure, timed } from '../lib/perf';
import { measureWorkerReadiness } from '../lib/workerReadiness';
import { faceDragTraceEnabled, traceFaceDrag } from '../lib/faceDragTrace';
import { validationRebuilds } from '../lib/validationRebuild';
import type {
  DrawingBodyTessellation,
  DrawingSectionBody,
  DrawingSectionPlane,
  ExactSectionPlane,
  MeshQualityReport,
  MassPropertiesRead,
  DrawRowRequest,
  DrawRowResult,
  ExportBodySummary,
  ExactExportPlan,
  ExactExportTarget,
  SectionBoundaryReport,
  SectionOutlineReport,
  SheetMetalFlatPattern,
  SketchPlanarOperation,
  SketchPlanarResult,
  SketchSolveAnchor,
  SketchSolveOutcome,
  DxfFaceSelector,
  SheetMetalFoldPreview
} from '@openzcad/kernel-adapter/exact';
import type { ActiveRowOverride } from '@openzcad/kernel-adapter/row-substitution';
import type {
  GeometryBinaryExportFormat,
  GeometryExportFormat,
  GeometryExportResult,
  GeometryWorkerPhase,
  GeometryWorkerRequest,
  GeometryWorkerState,
  GeometryWorkerResult
} from '../worker/geometryWorker';
import type { SketchEntityFreedomReport } from '../lib/sketch/entityFreedom';

import {
  prepareStepWorker,
  warmImportWorker,
  type WarmImportWorker
} from '../lib/preparedStepWorker';
import type { LiveStall } from '../lib/liveStall';

function createGeometryWorker(): Worker {
  return observeWorker(
    new Worker(new URL('../worker/geometryWorker.ts', import.meta.url), {
      type: 'module'
    })
  );
}

type DerivedState = ProjectDocument['derived'];
type ExportSuccess = Extract<GeometryExportResult, { ok: true }>;

interface PendingRequest<T> {
  resolve(value: T): void;
  reject(error: Error): void;
  /** Drag tracing: when the request was posted, and the posting cost. */
  postedAt?: number;
  sendMs?: number;
}

/**
 * How long a worker may stay silent (no message of any kind) while the live
 * document sits in a non-terminal phase before it is judged wedged. A silent
 * worker used to stay wedged forever — the status line read "Starting
 * geometry worker" indefinitely and every build-dependent tool, extrude
 * included, quietly did nothing until a manual reload.
 *
 * `starting` must hand off to a kernel or rebuild phase quickly; the kernel
 * budget absorbs a slow first fetch of the multi-megabyte wasm; `rebuilding`
 * includes synchronous WASM booleans that cannot emit heartbeats. The imported
 * hammer replay takes about six minutes locally, so allow fifteen minutes
 * of silence here. This is still bounded crash recovery, not a progress claim.
 */
const RESPAWN_BUDGET_MS: Record<
  'starting' | 'loading-remus' | 'rebuilding',
  number
> = {
  starting: 15_000,
  'loading-remus': 90_000,
  rebuilding: 15 * 60_000
};

// Small edits already fit the text transport cache. Compact bytes keep
// hundreds of independent body topologies inside the same 8 MiB budget.
const UTF8_TOPOLOGY_MIN_BODIES = 256;
/** How often the watchdog samples worker silence. */
const WATCHDOG_TICK_MS = 1_000;

/**
 * The export formats that place each part a body shows where the assembly
 * solved it (AS04): STEP as product structure, the rest baked in.
 */
const PLACING_EXPORT_FORMATS: ReadonlySet<GeometryExportFormat> = new Set([
  'step',
  'iges',
  'stl',
  'stl-binary',
  '3mf',
  'obj',
  'glb',
  'ply'
]);

function respawnBudget(phase: GeometryWorkerPhase): number | null {
  return phase === 'ready' || phase === 'failed'
    ? null
    : RESPAWN_BUDGET_MS[phase];
}

/** One outstanding request-tagged job, as the watchdog sees it. */
interface RequestClock {
  /** Its silence is never measured from before it was posted. */
  postedAt: number;
  /** The phase the worker last announced for it; null while still queued. */
  phase: GeometryWorkerPhase | null;
}

/**
 * Shared posting discipline for broadcast syncs: dedupe per project/version
 * (+ lineage demand) so a rebuild storm cannot loop, and record the key so a
 * respawn can tell what the replacement worker still owes. Every post also
 * re-arms the watchdog.
 */
function postSync(
  worker: Worker,
  document: ProjectDocument,
  lastSyncedKey: { current: string | null },
  armed: { current: boolean },
  /** #3000: numbers each broadcast posted (`liveSequence`). */
  liveSequence: { current: number },
  // Sorted and unique, as `useLineageDemand` hands it over.
  lineageDemand: readonly BodyId[] = [],
  persistSession = false,
  progressiveRestore = false
): boolean {
  const syncKey = broadcastSyncKey(document, lineageDemand);
  if (lastSyncedKey.current === syncKey) {
    return false;
  }
  lastSyncedKey.current = syncKey;
  armed.current = true;
  // The idle broadcast always carries a demand (possibly empty): that is
  // what opts it into skipping the probe for booleans nothing references.
  beginEditTrace(document);
  const input = documentForRebuild(document);
  recordEditPhase(document, 'packed');
  worker.postMessage({
    type: 'sync',
    document: input,
    lineageDemand: [...lineageDemand],
    ...(persistSession ? { persistSession: true } : {}),
    ...(persistSession && progressiveRestore
      ? { progressiveRestore: true }
      : {}),
    liveSequence: ++liveSequence.current
  });
  return true;
}

/** The `persistSession` the app last gave a broadcast of this project. */
function persistSessionFor(
  last: { current: { projectId: string; persist: boolean } | null },
  document: ProjectDocument
): boolean {
  return last.current?.projectId === document.projectId && last.current.persist;
}

/**
 * What a broadcast is deduplicated by: the geometry it asks for. Not
 * `persistSession`, whose change alone (the owner resolved, a shared link
 * of the same revision opened) rebuilds nothing; `sync` tells the worker
 * with a `session-policy` message instead.
 */
function broadcastSyncKey(
  document: ProjectDocument,
  lineageDemand: readonly BodyId[]
): string {
  return `${document.projectId}:${document.version}:${lineageDemandCacheKey(document, lineageDemand)}`;
}

/** Cancellation rejection, named so callers can tell it from a failure. */
function abortError(message = 'Export cancelled.'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export interface GeometryWorkerHost {
  /**
   * The manager whose document a broadcast rebuild must match. Read at
   * message time, because results arrive after the document may have moved
   * on.
   */
  manager(): CommandManager | null;
  /** A rebuild arrived for the document currently on screen. */
  onDerived(derived: DerivedState): void;
  /**
   * `retainReadyGeometry` kept the live result for `document` (the same
   * project, geometry inputs and warnings as the revision it was built
   * for), whose `derived` is a new object. `live` is that worker result, so
   * its typed record (`featureWarnings`, which a committed document never
   * carries) still describes `document` and can be re-keyed onto it (#3149).
   */
  onRetained?(document: ProjectDocument, live: DerivedState): void;
  /** Ephemeral upstream display only. Never commits derived state or marks ready. */
  onProjection?(derived: DerivedState): void;
  onGeometryReady?(
    geometry: GeometryReadyState,
    projectId: string,
    version: number
  ): void;
  /**
   * Whether a restored session's display geometry may be shown body by
   * body now, as it arrives: the project still opens on a remembered
   * camera, which arriving bodies never move. Asked at receipt, so a view
   * reset during the restore holds the rest. Unset or false shows only the
   * complete model.
   */
  showRestoreProgressively?(projectId: string): boolean;
  /** A rebuild failed; the message is already human-readable. */
  onError(message: string): void;
}

/** The live document's worker state, as the workspace reads it. */
export type LiveGeometryState = GeometryWorkerState & {
  /**
   * While rebuilding: milliseconds since the live document entered the
   * rebuilding phase, taken on the main thread when this state arrived.
   */
  rebuildElapsedMs?: number;
};

export interface GeometryWorkerApi {
  /** Lifecycle for the broadcast document currently shown in the workspace. */
  state: LiveGeometryState;
  /**
   * #3000: the worker's last word on what the live model will never finish
   * by itself — its rebuild failed with no retry, its retries for a font or
   * a source ran out online, its draft display's refinement failed — or
   * that the worker is out of restarts. `stalledFor` reads it of a document
   * and of `liveSequence`, the broadcasts posted: one said of an earlier
   * broadcast, or taken back (an empty reason), reads as none. Whoever waits
   * for the model (Draw's export of every sheet) stops on it.
   */
  stall: LiveStall | null;
  liveSequence: number;
  /**
   * Counts the times a text face a geometry preview was built without has
   * since loaded in the worker, and (#2554) an import source a read failed
   * on for the moment has since been read. A preview kept past its request
   * (a configuration row) is worth asking for again when it changes.
   */
  fontsArrived: number;
  /**
   * F06 (#2463): the user's sketch solves under way. A configuration row's
   * background check yields to them (`solveSketch`'s `background`).
   */
  foregroundWork?: ForegroundWork;
  /**
   * The user is about to open a project: the worker starts loading the exact
   * kernel now rather than on the first rebuild. Once per worker, and never
   * when the browser asks to save data (a hover is not yet an open).
   */
  prepareKernel?(): void;
  /**
   * A first STEP import into this empty project has begun: start the worker
   * {@link prepareFirstStepImport} will validate it in, and its exact kernel,
   * now, so they load while the file is hashed, stored and inspected rather
   * than after. Undefined when the project is not empty. The returned release
   * discards the worker if no validation has taken it; an abort does too.
   */
  prewarmFirstStepImport(signal: AbortSignal): (() => void) | undefined;
  /** Isolate a first STEP import so an accepted build can warm the empty workspace. */
  prepareFirstStepImport(
    document: ProjectDocument,
    signal: AbortSignal
  ): Promise<DerivedState> | undefined;
  releasePreparedImport(signal: AbortSignal): void;
  isReadyFor(document: ProjectDocument | null): boolean;
  /**
   * Takes back the display geometry a restore has shown body by body, and
   * holds the rest of it until the complete model: for a view reset during
   * the restore, before the viewer opens without a camera and would frame
   * the part shown. Does nothing when no such geometry is on screen.
   */
  withholdRestoreDisplay(): void;
  /**
   * Posts a rebuild for the live document, at most once per model version
   * (+ lineage demand). Derived-state commits keep the same version, which
   * is what breaks the otherwise infinite post -> derive -> commit -> post
   * cycle. `lineageDemand` is transient UI state: body ids whose producing
   * booleans must probe. It never enters the document.
   */
  sync(
    document: ProjectDocument | null,
    lineageDemand?: readonly BodyId[],
    options?: {
      /**
       * The document is the current user's own local project, kept on this
       * device: only then may the worker persist its kernel session and
       * offer the stored one on reopen. Never for a shared link's model or
       * someone else's project. Unset means false.
       */
      persistSession?: boolean;
      /** On sync(null), the revision written under the departing tab's claim. */
      savedOnClose?: ProjectDocument | null;
      /**
       * A stored session the worker restores for this broadcast may be
       * shown body by body: the viewer opens on a remembered camera, which
       * arriving bodies never move. Unset shows only the complete model.
       */
      progressiveRestore?: boolean;
    }
  ): void;
  /**
   * One-off exact rebuild resolved by request id — used for seeding demo
   * documents, whose finishing features need exact edge ordinals before the
   * document is ever opened.
   */
  syncOnce(
    document: ProjectDocument,
    analysis?: EditAnalysisRequest,
    lineageDemand?: readonly BodyId[],
    /**
     * `proposeCarry`: this is an edit's validation, so a later hash-only
     * fillet/chamfer the edit stranded may be carried and reported in
     * `edgeHashRepairs`, for the commit to store in the same revision. Every
     * other rebuild leaves it unset and depends on the document alone.
     *
     * `signal`: aborting rejects with an `AbortError`-named error and asks
     * the worker to drop the job. A queued job is skipped; a running one
     * stops at its next feature boundary (a wasm call already under way
     * completes), and its result is discarded either way.
     */
    options?: {
      proposeCarry?: boolean;
      signal?: AbortSignal;
      prepareBodyId?: BodyId;
    }
  ): Promise<ExactDerivedState>;
  /** Exact display/validation only; cannot be used as an authoritative commit. */
  previewGeometry(
    document: ProjectDocument,
    options?: {
      signal?: AbortSignal;
      deferTopology?: boolean;
      prepareBodyId?: BodyId;
      /** An edit's live preview: see `syncOnce`. */
      proposeCarry?: boolean;
      /**
       * F06 (#2463): a configuration row's background check, which the
       * worker runs behind every other job (`GeometryWorkerQueue`).
       */
      background?: boolean;
    }
  ): Promise<GeometryReadyState>;
  releaseEditPreview?(document: ProjectDocument): void;
  /**
   * `onState` receives this request's own lifecycle states (kernel load,
   * rebuild) so a dialog can narrate progress. Aborting the `signal` rejects
   * with an `AbortError`-named error, discards the eventual worker result,
   * and — when the job has not started yet — skips it entirely.
   */
  exportModel(
    format: GeometryExportFormat,
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: {
      deflection?: number;
      /** Mesh formats: the largest facet angle on curved faces, radians. */
      angularTolerance?: number;
      /** The unit to write (STEP, DXF, STL, 3MF, OBJ, PLY); mm when unset. */
      units?: UnitSystem;
      /** One 'dxf' source: the planar face whose outline to export. */
      face?: DxfFaceSelector;
      /** The other 'dxf' source: the plane whose exact section to export. */
      section?: ExactSectionPlane;
      /** The third 'dxf' source, and the only 'svg' one: the saved sketch. */
      sketchId?: SketchId;
      /**
       * L09, the fourth 'dxf' source: the CNC-cut layout of `bodyIds` (or
       * every shown body), parts laid flat with their gap in millimetres.
       */
      cncLayout?: { gapMm?: number };
      /** 'svg' only: false paints a white background behind the curves. */
      transparent?: boolean;
      /** 'step' only: the name the file is saved under, for its header. */
      fileName?: string;
      /** I04, 'obj' only: return a ZIP of `<stem>.obj` and `<stem>.mtl`. */
      objMaterials?: { stem: string };
      /** 'step' only: the application protocol to state; AP214 when unset. */
      stepProtocol?: StepProtocol;
      /** 'step' only: `bodyIds` is the user's selection (#2258). */
      bodySelection?: boolean;
      /** F06: write every body the document shows, ignoring `bodyIds`. */
      allShownBodies?: boolean;
      /**
       * #2097, #2102, F06: another configuration row of `document`, which
       * the worker applies and writes: STEP, IGES and the cut layout as the
       * kernel plans it (`planExactExport`), a mesh format as the same row
       * build makes it (#2464).
       */
      rowId?: string;
      /**
       * #2463: the parts the user chose, for this export only, to write
       * using the active configuration (STEP, IGES and 3MF).
       */
      activeRowFor?: ActiveRowOverride[];
      signal?: AbortSignal;
      onState?(state: GeometryWorkerState): void;
    }
  ): Promise<ExportSuccess>;
  /**
   * #2097, #2102, F06: what STEP and IGES of `target` would write: the
   * kernel's plan, which the 'step' and 'iges' exports write.
   */
  planExactExport(
    document: ProjectDocument,
    target: ExactExportTarget
  ): Promise<ExactExportPlan>;
  /**
   * Pre-export check of the mesh the export would write: watertightness,
   * triangle count and measured deviation per body at the deflection (mm)
   * and angular tolerance (radians) the export would use, tessellated in the
   * unit the writer works in (`units`; millimetres when unset).
   */
  meshQuality(
    document: ProjectDocument,
    bodyIds: BodyId[],
    deflection: number,
    options?: {
      angularTolerance?: number;
      units?: UnitSystem;
      /** F06: check every body the document shows, ignoring `bodyIds`. */
      allShownBodies?: boolean;
      /**
       * #2860: the rest of the export's request (`exportModel`'s options),
       * so the check measures what it writes; the export's refusal rejects
       * with `exportRefusal` set.
       */
      rowId?: string;
      activeRowFor?: ActiveRowOverride[];
      formats?: (GeometryBinaryExportFormat | 'stl')[];
      perBody?: boolean;
      onState?(state: GeometryWorkerState): void;
    }
  ): Promise<MeshQualityReport>;
  /**
   * D01: each body's canonical drawing tessellation — meshed at its nominal
   * deflection in an order that depends only on the exact geometry, so the
   * same model always projects to the same lines (and export bytes), unlike
   * the display mesh, which holds its deflection through small edits.
   */
  drawingTessellation(
    document: ProjectDocument,
    bodyIds: BodyId[],
    options?: { signal?: AbortSignal }
  ): Promise<Record<BodyId, DrawingBodyTessellation>>;
  /**
   * D03: each body cut by a drawing section plane, keeping what lies behind
   * it, meshed like `drawingTessellation`, with its cut faces and edges.
   */
  drawingSection(
    document: ProjectDocument,
    bodyIds: BodyId[],
    plane: DrawingSectionPlane,
    options?: { signal?: AbortSignal }
  ): Promise<Record<BodyId, DrawingSectionBody>>;
  /**
   * W01 S3: something on screen wants the exact analysis (volume,
   * recognition) of these bodies of the live document, which shows them
   * pending: the worker's idle analysis runs them next. The exact bodies
   * arrive as the live projection's next publication, like any other.
   */
  demandAnalysis?(document: ProjectDocument, bodyIds: readonly BodyId[]): void;
  /** Queries live geometry; a stale derived-cache hit restores exact history first. */
  massProperties(
    document: ProjectDocument,
    bodyId: BodyId,
    options?: { signal?: AbortSignal }
  ): Promise<MassPropertiesRead>;
  /**
   * F06: the bodies an export of `document` writes, named and marked when
   * they are mesh references, for a configuration that is not shown.
   */
  exportBodies(document: ProjectDocument): Promise<ExportBodySummary[]>;
  /**
   * F06 (#2463): everything Draw reads of row `rowId`, from one build of it
   * (`drawConfigurationRow`). `signal` cancels it in the worker.
   */
  drawRow(
    document: ProjectDocument,
    rowId: string,
    request: DrawRowRequest,
    options?: {
      signal?: AbortSignal;
      /**
       * #2552: a configuration row's background check, which the worker
       * runs behind every other job (`GeometryWorkerQueue`).
       */
      background?: boolean;
    }
  ): Promise<DrawRowResult>;
  /**
   * Counts the geometry worker's respawns (a crash, a stall): what it
   * could not answer before is worth asking again when it changes.
   */
  workerSpawns: number;
  /**
   * M16: a sheet-metal feature folded to `fraction` of every bend (0 flat,
   * 1 as stored), as a view-only mesh; later features are not applied.
   */
  sheetMetalFoldPreview(
    document: ProjectDocument,
    featureId: FeatureId,
    fraction: number
  ): Promise<SheetMetalFoldPreview>;
  /**
   * The exact, kernel-computed section at one plane — section curves, not the
   * viewport's clipped preview. Asked for when the plane comes to rest.
   *
   * `bodyIds` is the viewport's own list of visible bodies. It is not
   * optional in practice: the document does not carry hide/isolate, so
   * leaving it out sections bodies that are not on screen.
   *
   * `signal` withdraws the request: one still queued in the worker is
   * skipped, one already running stops at its next safe point (a source
   * read or a feature of its build, or the next solid), and the promise
   * rejects.
   *
   * `deferBoundaryCheck` answers before the boundary is checked: regions
   * with curved faces come back `approximate` and `boundaryPending`, and
   * {@link sectionBoundary} settles them with the report's token.
   */
  sectionOutline(
    document: ProjectDocument,
    plane: ExactSectionPlane,
    bodyIds: BodyId[],
    options?: { signal?: AbortSignal; deferBoundaryCheck?: boolean }
  ): Promise<SectionOutlineReport>;
  /**
   * The boundary verdicts a `deferBoundaryCheck` section left pending, in
   * its regions' order; `null` when they can no longer be settled (a newer
   * section, a changed model). `signal` withdraws it as above; one already
   * running stops between two of its probes.
   */
  sectionBoundary(
    document: ProjectDocument,
    token: string,
    options?: { signal?: AbortSignal }
  ): Promise<SectionBoundaryReport>;
  /**
   * Solves one sketch's persisted constraints via the kernel's GCS and
   * returns solved geometry plus classification and DOF diagnostics.
   * `signal` drops the request: a queued solve is skipped in the worker, a
   * running one finishes unread. A `background` solve (a configuration
   * row's check) is not the user's: every other solve is, and counts as
   * `foregroundWork` until it settles.
   */
  solveSketch(
    document: ProjectDocument,
    sketchId: SketchId,
    options?: {
      anchor?: SketchSolveAnchor;
      signal?: AbortSignal;
      background?: boolean;
    }
  ): Promise<SketchSolveOutcome>;
  /**
   * S03: each named entity's remaining freedom, from held solves of the
   * sketch in the worker; null when the sketch itself does not settle.
   */
  sketchEntityFreedom(
    document: ProjectDocument,
    sketchId: SketchId,
    objectIds: string[]
  ): Promise<SketchEntityFreedomReport | null>;
  /**
   * AS04: exact pairwise interference between assembly components posed by
   * their matrices; the M09 clash query run on every unordered pair.
   */
  assemblyInterference(
    document: ProjectDocument,
    operands: AssemblyInterferenceOperand[]
  ): Promise<AssemblyInterferenceReport>;
  /**
   * AS04 through motion: the clash query at each position of a sweep, on
   * one build of the model. `sweep` names the sweep a request is one of, so
   * the worker builds the configuration rows its parts name once for all.
   */
  assemblyInterferenceSweep(
    document: ProjectDocument,
    components: AssemblySweepComponent[],
    positions: AssemblySweepPosition[],
    sweep?: string
  ): Promise<AssemblySweepWorkerReport>;
  /**
   * M09 analysis overlays: the exact per-face analysis of the named bodies,
   * sampled for the viewport (read-only).
   */
  surfaceAnalysis(
    document: ProjectDocument,
    bodyIds: BodyId[],
    analysis: SurfaceAnalysisRequest
  ): Promise<SurfaceAnalysisReport>;
  /**
   * Runs one planar sketch edit — corner fillet, corner chamfer, or closed
   * loop offset — on the kernel's 2D operations. Geometry only: the caller
   * decides which entities the answer replaces.
   */
  sketchPlanarOperation(
    document: ProjectDocument,
    operation: SketchPlanarOperation
  ): Promise<SketchPlanarResult>;
  /**
   * On-demand per-face recognition of one imported STEP face (Phase D of the
   * imported STEP edit plan). Resolves with the recognized kind + dimensions,
   * or the typed refusal reason — display-only, never a document edit.
   */
  recognizeImportedFace(input: {
    document: ProjectDocument;
    bodyId: BodyId;
    faceHash: number;
    topologyId?: string;
  }): Promise<FaceRecognitionSummary>;
  /**
   * The feature Remus's feature model reads at one face of an imported body
   * (`featureAt`): kind, dimensions, quality and deletability, or why it
   * could not read one. Display-only, never a document edit.
   */
  readImportedFeature(input: {
    document: ProjectDocument;
    bodyId: BodyId;
    faceHash: number;
    topologyId?: string;
  }): Promise<ImportedFeatureReading>;
  /**
   * M16: a sheet-metal feature's flat pattern, rebuilt from `document` —
   * display and export only, never a document edit.
   */
  sheetMetalFlatPattern(
    document: ProjectDocument,
    featureId: FeatureId
  ): Promise<SheetMetalFlatPattern>;
  /** Forces the next `sync` to post even if the version has not changed. */
  invalidate(): void;
  /** Retains a completed exact result across a bookkeeping-only adoption. */
  retainReadyGeometry(document: ProjectDocument): boolean;
  /**
   * The lineage demand the live document is built with. A validation that
   * passes it to `syncOnce` builds exactly what the broadcast that follows
   * its commit would, so `adoptValidatedResult` can answer that broadcast.
   */
  liveLineageDemand(): readonly BodyId[];
  /**
   * Accepts a `syncOnce` result as the live result for `document`, the
   * committed document it validated, instead of posting a broadcast that
   * would only rebuild and re-mesh the same exact result. That broadcast
   * re-ran the edit when its result was not checkpointed (a cylinder resize
   * took a second 1.2 s on a 34-feature part) and re-measured the edited
   * body, while the next edit's preview queued behind it.
   *
   * Only a result the broadcast would reproduce is adopted: the same
   * geometry content, the live lineage demand, no analysis request, no carry
   * proposed, no result that waited on a font or source, and a worker that
   * has finished the live document before it. Anything else returns false
   * and the ordinary broadcast runs. Adoption delivers the result through
   * the host's `onDerived`, exactly as a broadcast reply would.
   */
  adoptValidatedResult(
    document: ProjectDocument,
    derived: DerivedState
  ): boolean;
}

/**
 * Owns the geometry worker: its lifetime, the pending request maps, and the
 * routing of results back to whoever asked.
 *
 * Three kinds of message share one worker. Exports and one-off syncs are
 * request/response and resolve their own promise; a broadcast sync has no
 * request id and belongs to whatever document is on screen, so it is checked
 * against the live manager before being applied.
 */
export function useGeometryWorker(host: GeometryWorkerHost): GeometryWorkerApi {
  const workerRef = useRef<Worker | null>(null);
  const kernelPreparedFor = useRef<Worker | null>(null);
  const exportRequests = useRef(
    new Map<string, PendingRequest<ExportSuccess>>()
  );
  const meshQualityRequests = useRef(
    new Map<string, PendingRequest<MeshQualityReport>>()
  );
  const drawingTessellationRequests = useRef(
    new Map<
      string,
      PendingRequest<
        Record<BodyId, DrawingBodyTessellation | DrawingSectionBody>
      >
    >()
  );
  const massPropertiesRequests = useRef(
    new Map<string, PendingRequest<MassPropertiesRead>>()
  );
  const exportBodiesRequests = useRef(
    new Map<string, PendingRequest<ExportBodySummary[]>>()
  );
  const drawRowRequests = useRef(
    new Map<string, PendingRequest<DrawRowResult>>()
  );
  const exactExportPlanRequests = useRef(
    new Map<string, PendingRequest<ExactExportPlan>>()
  );
  const sheetMetalFoldRequests = useRef(
    new Map<string, PendingRequest<SheetMetalFoldPreview>>()
  );
  const solveSketchRequests = useRef(
    new Map<string, PendingRequest<SketchSolveOutcome>>()
  );
  const foreground = useRef<ReturnType<typeof createForegroundWork> | null>(
    null
  );
  foreground.current ??= createForegroundWork();
  const entityFreedomRequests = useRef(
    new Map<string, PendingRequest<SketchEntityFreedomReport | null>>()
  );
  const interferenceRequests = useRef(
    new Map<string, PendingRequest<AssemblyInterferenceReport>>()
  );
  const sweepRequests = useRef(
    new Map<string, PendingRequest<AssemblySweepWorkerReport>>()
  );
  const surfaceAnalysisRequests = useRef(
    new Map<string, PendingRequest<SurfaceAnalysisReport>>()
  );
  // Sections and their deferred boundary checks share one map and handler.
  const sectionRequests = useRef(
    new Map<
      string,
      PendingRequest<SectionOutlineReport | SectionBoundaryReport>
    >()
  );
  const sketchPlanarRequests = useRef(
    new Map<string, PendingRequest<SketchPlanarResult>>()
  );
  const recognizeImportedFaceRequests = useRef(
    new Map<string, PendingRequest<FaceRecognitionSummary>>()
  );
  const readImportedFeatureRequests = useRef(
    new Map<string, PendingRequest<ImportedFeatureReading>>()
  );
  const flatPatternRequests = useRef(
    new Map<string, PendingRequest<SheetMetalFlatPattern>>()
  );
  const syncRequests = useRef(new Map<string, PendingRequest<DerivedState>>());
  const geometryPreviewRequests = useRef(
    new Map<string, PendingRequest<GeometryReadyState>>()
  );
  // Callers who asked to watch their own request's lifecycle states.
  const stateSubscribers = useRef(
    new Map<string, (state: GeometryWorkerState) => void>()
  );
  const preparedImport = useRef<ReturnType<typeof prepareStepWorker> | null>(
    null
  );
  /** A first import's validation worker, started ahead of its document. */
  const warmImport = useRef<WarmImportWorker | null>(null);
  const replaceEmptyWorker = useRef<((worker: Worker) => void) | null>(null);
  const lastSyncedKey = useRef<string | null>(null);
  const broadcastDocument = useRef<ProjectDocument | null>(null);
  const readyDocument = useRef<ProjectDocument | null>(null);
  const readyDerived = useRef<DerivedState | null>(null);
  const retainedAnalysis = useRef<{
    fromVersion: number;
    document: ProjectDocument;
  } | null>(null);
  const lastDemandRef = useRef<readonly BodyId[] | null>(null);
  // The `persistSession` the app last gave `sync`, by project: what the
  // worker was told (with a broadcast or a `session-policy` message), and
  // what the re-posts a respawn or projection recovery make carry.
  const persistSessionRef = useRef<{
    projectId: string;
    persist: boolean;
  } | null>(null);
  // What built each `syncOnce` result, for `adoptValidatedResult`. Keyed by
  // the resolved object itself, so a copy or a different result never matches.
  const syncOrigins = useRef(
    new WeakMap<
      DerivedState,
      {
        document: ProjectDocument;
        lineageDemand: readonly BodyId[] | undefined;
        requestId: string;
        analysis: boolean;
      }
    >()
  );
  // The full-quality display of a draft result that arrived before that
  // result became live; the adoption that makes it live uses this instead.
  const refinedDisplay = useRef<{
    projectId: string;
    contentKey: string;
    derived: DerivedState;
  } | null>(null);
  // `syncOnce` results that waited on a font face or source: never cached by
  // the worker, so never adopted either.
  const transientSyncResults = useRef(new WeakSet<DerivedState>());
  const firstReadyMarkedRef = useRef(false);
  // True while work has been posted whose terminal state has not arrived.
  // An unarmed worker is legitimately idle and must never be judged silent
  // by the watchdog.
  const armedRef = useRef(false);
  // Request-tagged jobs in post order. Entries whose promise has settled or
  // been cancelled are pruned by the watchdog.
  const requestClocks = useRef(new Map<string, RequestClock>());
  const watchRequest = (requestId: string) => {
    armedRef.current = true;
    requestClocks.current.set(requestId, { postedAt: Date.now(), phase: null });
  };
  const [state, setState] = useState<LiveGeometryState>({
    type: 'state',
    phase: 'starting',
    stale: true
  });
  const [fontsArrived, setFontsArrived] = useState(0);
  const [workerSpawns, setWorkerSpawns] = useState(0);
  // #3000: the broadcasts posted, and the worker's last word on what will
  // not be built without an edit or a reload. `stalledFor` reads it only of
  // the broadcast last posted, so a later broadcast retires it.
  const liveSequence = useRef(0);
  const [stall, setStall] = useState<LiveStall | null>(null);

  // The host closes over React state that changes every render; reading it
  // through a ref keeps the worker from being torn down and rebuilt.
  const hostRef = useRef(host);
  hostRef.current = host;
  const prewarmFirstStepImport = useCallback(
    (signal: AbortSignal): (() => void) | undefined => {
      const current = hostRef.current.manager()?.document;
      if (
        signal.aborted ||
        !current ||
        current.featureOrder.length ||
        current.bodyOrder.length
      )
        return undefined;
      warmImport.current?.discard();
      let warm: WarmImportWorker;
      try {
        warm = warmImportWorker(
          createGeometryWorker(),
          current.projectId,
          signal
        );
      } catch {
        // Validation creates its own worker, and reports that failure.
        return undefined;
      }
      warmImport.current = warm;
      return () => {
        warm.discard();
        if (warmImport.current === warm) warmImport.current = null;
      };
    },
    []
  );
  // The restore whose geometry is on screen body by body, if any.
  const restoreOnScreen = useRef<{
    projectId: string;
    version: number;
  } | null>(null);
  /** Withdraws {@link restoreOnScreen}, as a refused restore does. */
  const withdrawRestoreDisplay = useCallback(() => {
    const shown = restoreOnScreen.current;
    restoreOnScreen.current = null;
    const document = hostRef.current.manager()?.document;
    if (
      !shown ||
      document?.projectId !== shown.projectId ||
      document.version !== shown.version
    )
      return;
    hostRef.current.onGeometryReady?.(
      {
        bodyRepresentations: {},
        warnings: [],
        featureWarnings: [],
        updatedAt: new Date().toISOString(),
        analysis: 'pending'
      },
      shown.projectId,
      shown.version
    );
  }, []);

  const pendingRequests = useCallback(
    (): Map<string, PendingRequest<never>>[] => [
      exportRequests.current,
      meshQualityRequests.current,
      drawingTessellationRequests.current,
      massPropertiesRequests.current,
      exportBodiesRequests.current,
      drawRowRequests.current,
      exactExportPlanRequests.current,
      sheetMetalFoldRequests.current,
      solveSketchRequests.current,
      entityFreedomRequests.current,
      interferenceRequests.current,
      sweepRequests.current,
      surfaceAnalysisRequests.current,
      sectionRequests.current,
      sketchPlanarRequests.current,
      recognizeImportedFaceRequests.current,
      readImportedFeatureRequests.current,
      flatPatternRequests.current,
      syncRequests.current,
      geometryPreviewRequests.current
    ],
    []
  );

  useEffect(() => {
    // A crashed worker used to stay installed as a corpse: outstanding
    // requests were rejected, but every LATER sync or export posted into the
    // dead worker and its promise never settled, and only a page reload
    // recovered. Supervise instead: terminate and respawn on error, with a
    // boot-loop cap so a worker that cannot start (missing chunk, wasm abort
    // on load) fails permanently and loudly rather than cycling forever. A
    // successful `ready` resets the budget — a crash after hours of editing
    // should not be charged against startup attempts.
    const RESPAWN_LIMIT = 3;
    let disposed = false;
    let respawnsSinceReady = 0;

    // Watchdog clocks. `quietBudgetUntil` extends the budget when a
    // request-tagged job (an export, a preview) is itself in a long phase
    // while the live document waits behind it in the job queue.
    let livePhase: GeometryWorkerPhase = 'starting';
    // The phase of the newest state message from any job, live or tagged.
    let workerPhase: GeometryWorkerPhase = 'starting';
    let lastWorkerMessageAt = 0;
    // When the live document's current run of rebuilding states began, and
    // the revision it belongs to: a rebuild the worker cancels on a project
    // switch or a newer edit emits no terminal state, so the clock restarts
    // whenever the rebuilding revision changes.
    let liveRebuildStartedAt: number | undefined;
    let liveRebuildKey: string | undefined;
    let quietBudgetPhase: 'loading-remus' | 'rebuilding' | null = null;
    let quietBudgetUntil = 0;

    const rejectOutstanding = (error: Error) => {
      // A request the worker had not said it started (its clock never left
      // null) was most likely still queued behind the job that took the
      // worker down: said so, as a hint (`isWorkerQueued`), but still
      // worker-down, so no bound on restarts depends on it (#2473). Said
      // more firmly when the newest state the worker sent was a job under
      // way (#2550): that job (a cancelled one too) was most likely the one
      // running. Still a hint, since a crash can be handled before the
      // worker's last messages: anything bounding restarts still counts it.
      const started =
        workerPhase === 'loading-remus' || workerPhase === 'rebuilding';
      const queued = isWorkerDown(error)
        ? workerQueuedOutage(error.message, started)
        : error;
      for (const pending of pendingRequests()) {
        for (const [requestId, request] of pending) {
          const clock = requestClocks.current.get(requestId);
          request.reject(clock && clock.phase === null ? queued : error);
        }
        pending.clear();
      }
      stateSubscribers.current.clear();
      requestClocks.current.clear();
    };

    const oldestOutstandingRequest = (): RequestClock | null => {
      for (const [requestId, clock] of requestClocks.current) {
        if (pendingRequests().some((pending) => pending.has(requestId))) {
          return clock;
        }
        requestClocks.current.delete(requestId); // Settled or cancelled.
      }
      return null;
    };

    let waitingForConnection = false;
    const respawnAndResync = () => {
      setState({ type: 'state', phase: 'starting', stale: true });
      spawn();
      setWorkerSpawns((count) => count + 1);
      // The replacement worker owes the visible document a rebuild: a
      // respawn used to sit idle at "starting" until the next edit
      // happened to post a sync again.
      const manager = hostRef.current.manager();
      const replacement = workerRef.current;
      if (manager && replacement) {
        broadcastDocument.current = manager.document;
        postSync(
          replacement,
          manager.document,
          lastSyncedKey,
          armedRef,
          liveSequence,
          lastDemandRef.current ?? undefined,
          persistSessionFor(persistSessionRef, manager.document)
        );
      }
    };
    const respawnOnline = () => {
      if (navigator.onLine === false) return;
      window.removeEventListener('online', respawnOnline);
      waitingForConnection = false;
      if (disposed || workerRef.current) return;
      respawnAndResync();
    };

    const failAndMaybeRespawn = (
      failed: Worker | null,
      message: string,
      reloadRequired = false
    ) => {
      if (failed && workerRef.current !== failed) {
        return; // A stale handler from an already-replaced worker.
      }
      // The failed worker's restore will not complete: what it showed body
      // by body is taken back, so no partial model stands while a
      // replacement starts (or waits for the connection) and rebuilds it.
      withdrawRestoreDisplay();
      rejectOutstanding(workerOutage(message, true));
      lastSyncedKey.current = null;
      readyDocument.current = null;
      readyDerived.current = null;
      broadcastDocument.current = null;
      retainedAnalysis.current = null;
      failed?.terminate();
      workerRef.current = null;
      if (!disposed && !reloadRequired && navigator.onLine === false) {
        // 13 November review I5: offline, the worker's script or kernel
        // cannot download, so three immediate respawns all failed and the
        // startup screen sat at "Building the model" after the connection
        // returned, with a reload as the only way out. Offline failures
        // cost no attempts: wait for the connection, then start again.
        setState({ type: 'state', phase: 'starting', stale: true });
        if (!waitingForConnection) {
          waitingForConnection = true;
          window.addEventListener('online', respawnOnline);
        }
        return;
      }
      if (!disposed && !reloadRequired && respawnsSinceReady < RESPAWN_LIMIT) {
        respawnsSinceReady += 1;
        hostRef.current.onError(
          `${message} Restarting the geometry worker (attempt ${respawnsSinceReady} of ${RESPAWN_LIMIT}).`
        );
        respawnAndResync();
      } else {
        armedRef.current = false;
        setState({
          type: 'state',
          phase: 'failed',
          stale: true,
          error: message
        });
        const reason = reloadRequired
          ? message
          : `${message} The geometry worker could not be restarted; reload the page to recover.`;
        // #3000: no worker is left to build any document, whatever an
        // edit's `invalidate` says of the phase.
        if (!disposed) setStall({ reason, liveSequence: liveSequence.current });
        hostRef.current.onError(reason);
      }
    };

    const spawn = (prepared?: Worker) => {
      mark('worker.requested');
      let worker: Worker;
      try {
        worker = prepared ?? timed('worker.create', createGeometryWorker);
      } catch (error) {
        // A blocked or unsupported worker environment throws synchronously.
        // Swallowing it used to leave workerRef null: every sync silently
        // no-oped and the UI sat at "Starting geometry worker" forever.
        trackWorkerFailure();
        failAndMaybeRespawn(
          null,
          `Geometry worker could not be started: ${
            error instanceof Error ? error.message : 'unknown error'
          }.`
        );
        return;
      }
      workerRef.current = worker;
      lastWorkerMessageAt = Date.now();
      livePhase = 'starting';
      workerPhase = 'starting';
      quietBudgetPhase = null;
      quietBudgetUntil = 0;

      const projectionReceiver = new ProjectionReceiver();
      let recoveringProjection: Pick<
        ProjectDocument,
        'projectId' | 'version'
      > | null = null;
      worker.onmessage = (event: MessageEvent<GeometryWorkerResult>) => {
        let message = event.data;
        // #2974: straight back, behind everything posted before it; the
        // worker starts a background job only once it reads this.
        if (message.type === 'message-barrier') {
          lastWorkerMessageAt = Date.now();
          worker.postMessage(message);
          return;
        }
        // #2554: a source a kept build waited on counts as a font does.
        if (
          message.type === 'fonts-arrived' ||
          message.type === 'sources-arrived'
        ) {
          setFontsArrived((count) => count + 1);
          return;
        }
        if (message.type === 'live-stalled') {
          setStall(message);
          return;
        }
        if (message.type === 'prepare-pattern-display') {
          const preview = message;
          void import('@openzcad/viewport')
            .then(({ preparePatternDisplay }) => {
              const doc = hostRef.current.manager()?.document;
              if (
                worker === workerRef.current &&
                doc?.projectId === preview.projectId &&
                (preview.requestId
                  ? syncRequests.current.has(preview.requestId)
                  : doc.version === preview.version)
              ) {
                preparePatternDisplay(preview);
              }
            })
            .catch(() => {
              /* The accepted frame can always prepare its own geometry. */
            });
          return;
        }
        if (
          message.type === 'sync' &&
          message.ok &&
          (message.topologyJson !== undefined ||
            message.topologyUndefined !== undefined)
        ) {
          try {
            unpackReplyTopologies(
              message.derived,
              message.topologyJson,
              message.topologyUndefined
            );
          } catch {
            // Use the existing request rejection path; never adopt a partial
            // graph or leave the caller waiting for a reply that already came.
            message = {
              type: 'sync',
              ok: false,
              projectId: message.projectId,
              version: message.version,
              requestId: message.requestId,
              error: 'Geometry worker returned an invalid topology encoding.'
            };
          }
        }
        if (
          (message.type === 'sync' && message.ok) ||
          message.type === 'display-refined'
        ) {
          const prepared = message.prepared;
          const body =
            prepared && message.derived.bodyRepresentations[prepared.bodyId];
          if (body && prepared) preparedBodies.set(body, prepared.data);
        }
        if (message.type === 'projection-delta') {
          // Even a result we will not show can be the next packet's base.
          const projection = projectionReceiver.apply(message.packet);
          let retainedDocument: ProjectDocument | null = null;
          if (message.analysisCompletion) {
            const current = hostRef.current.manager()?.document;
            if (
              current?.projectId !== message.projectId ||
              current.version !== message.version
            ) {
              // An idle completion may already be on the wire when a
              // presentation edit retains the same live geometry.
              const retained = retainedAnalysis.current;
              if (
                !current ||
                !retained ||
                retained.document !== readyDocument.current ||
                retained.document !== broadcastDocument.current ||
                retained.document.projectId !== message.projectId ||
                current.projectId !== message.projectId ||
                current.version !== retained.document.version ||
                message.version < retained.fromVersion ||
                message.version >= current.version
              )
                return;
              retainedDocument = retained.document;
              message = { ...message, version: retainedDocument.version };
            }
          }
          recordEditPhase(message, 'received', {
            ...message.packet.metrics,
            publication: message.packet.publication,
            changedBodies: Object.keys(message.packet.changes).length,
            transferredMeshBytes: projectionTransferables(
              message.packet
            ).reduce((sum, buffer) => sum + buffer.byteLength, 0)
          });
          if (!projection) {
            // The rebuild asked for below replaces this one; a restore it
            // was showing body by body is abandoned with it.
            withdrawRestoreDisplay();
            const document = hostRef.current.manager()?.document;
            if (
              document &&
              (recoveringProjection?.projectId !== document.projectId ||
                recoveringProjection.version !== document.version)
            ) {
              recoveringProjection = {
                projectId: document.projectId,
                version: document.version
              };
              readyDocument.current = null;
              readyDerived.current = null;
              retainedAnalysis.current = null;
              broadcastDocument.current = document;
              armedRef.current = true;
              livePhase = 'starting';
              lastWorkerMessageAt = Date.now();
              setState({
                type: 'state',
                phase: 'starting',
                stale: true,
                ...recoveringProjection
              });
              worker.postMessage({
                type: 'sync',
                document: documentForRebuild(document),
                lineageDemand: [...(lastDemandRef.current ?? [])],
                forceFull: true,
                ...(persistSessionFor(persistSessionRef, document)
                  ? { persistSession: true }
                  : {}),
                liveSequence: ++liveSequence.current
              });
            }
            return;
          }
          if (!('analysis' in projection) && recoveringProjection) {
            const document = hostRef.current.manager()?.document;
            if (
              document?.projectId === message.projectId &&
              document.version === message.version
            ) {
              recoveringProjection = null;
            }
          }
          message =
            'analysis' in projection
              ? {
                  type: 'geometry-ready',
                  projectId: message.projectId,
                  version: message.version,
                  ...(message.restore ? { restore: true } : {}),
                  geometry: projection
                }
              : {
                  type: 'sync',
                  ok: true,
                  projectId: message.projectId,
                  version: message.version,
                  ...(message.transient ? { transient: true } : {}),
                  derived: retainedDocument
                    ? rebindSketchGeometryForContent(
                        retainedDocument,
                        projection,
                        geometryContentKey(retainedDocument)
                      )
                    : projection
                };
        }
        // A broadcast's result replaces whatever a restore showed of it.
        if (message.type === 'sync' && !message.requestId)
          restoreOnScreen.current = null;
        lastWorkerMessageAt = Date.now();
        if (message.type === 'display-refined') {
          // The full-quality display of a draft result (see
          // `DerivedBodyRepresentation.displayQuality`). It replaces only what is on
          // screen and still a draft of the same content; otherwise it waits
          // for the adoption that makes that draft live.
          const document = hostRef.current.manager()?.document;
          if (
            document?.projectId === message.projectId &&
            hasDraftDisplay(document.derived) &&
            geometryContentKey(document) === message.contentKey
          ) {
            refinedDisplay.current = null;
            const refined = rebindSketchGeometryForContent(
              document,
              message.derived,
              message.contentKey
            );
            if (readyDerived.current && hasDraftDisplay(readyDerived.current))
              readyDerived.current = refined;
            hostRef.current.onDerived(refined);
          } else {
            refinedDisplay.current = {
              projectId: message.projectId,
              contentKey: message.contentKey,
              derived: message.derived
            };
          }
          return;
        }
        if (message.type === 'geometry-ready') {
          const document = hostRef.current.manager()?.document;
          if (
            document?.projectId === message.projectId &&
            document.version === message.version
          ) {
            if (message.restore) {
              // A restore shown body by body: only while its project still
              // opens on a remembered camera. Otherwise what it showed is
              // taken back and the rest waits for the complete model.
              if (
                hostRef.current.showRestoreProgressively?.(
                  message.projectId
                ) !== true
              ) {
                withdrawRestoreDisplay();
                return;
              }
              restoreOnScreen.current = {
                projectId: message.projectId,
                version: message.version
              };
            } else restoreOnScreen.current = null;
            recordEditPhase(message, 'geometry-ready');
            hostRef.current.onGeometryReady?.(
              message.geometry,
              message.projectId,
              message.version
            );
          }
          return;
        }
        if (message.type === 'projection') {
          const document = hostRef.current.manager()?.document;
          if (
            document?.projectId === message.projectId &&
            document.version === message.version
          ) {
            hostRef.current.onProjection?.(message.derived);
          }
          return;
        }
        if (message.type === 'state') {
          // This worker's first live result: its own steps, and how long
          // the message waited for this thread (`lib/workerReadiness.ts`).
          // Timing only: it never enters the workspace's state.
          if (message.readiness) {
            measureWorkerReadiness(message.readiness);
            const { readiness: _readiness, ...state } = message;
            message = state;
          }
          workerPhase = message.phase;
          const clock = requestClocks.current.get(message.requestId ?? '');
          if (clock) clock.phase = message.phase;
          // The rejected job queued ready before it received our recovery
          // request. Only an accepted completed projection can settle it.
          if (
            !message.requestId &&
            message.phase === 'ready' &&
            recoveringProjection
          ) {
            return;
          }
          if (!message.requestId && message.phase === 'failed') {
            recoveringProjection = null;
          }
          if (message.progress?.status === 'completed') {
            if (message.projectId && message.version !== undefined)
              recordEditPhase(
                { projectId: message.projectId, version: message.version },
                'progress',
                {
                  stage: message.progress.stage,
                  index: message.progress.index,
                  total: message.progress.total,
                  durationMs: message.progress.durationMs ?? 0
                }
              );
            // Keep each timing even when React batches adjacent phase updates.
            // Session-local only: no document contents or telemetry upload.
            console.debug(
              '[geometry rebuild]',
              JSON.stringify({
                projectId: message.projectId,
                version: message.version,
                requestId: message.requestId,
                ...message.progress
              })
            );
          }
          if (!message.requestId) {
            livePhase = message.phase;
            if (message.phase === 'starting') armedRef.current = true;
            if (message.phase === 'ready' || message.phase === 'failed') {
              armedRef.current = false;
            }
          } else if (
            message.phase === 'loading-remus' ||
            message.phase === 'rebuilding'
          ) {
            // A request-tagged job is itself in a long phase; extend the
            // budget so the watchdog does not kill a healthy-but-slow worker
            // while the live document waits behind it in the queue.
            quietBudgetPhase = message.phase;
            quietBudgetUntil = Date.now() + RESPAWN_BUDGET_MS[message.phase];
          }
          if (message.phase === 'loading-remus') {
            mark('kernel.loading');
          } else if (message.phase === 'ready') {
            respawnsSinceReady = 0;
            if (!firstReadyMarkedRef.current) {
              firstReadyMarkedRef.current = true;
              mark('worker.ready');
              measure('worker.firstReady', 'worker.requested', 'worker.ready');
              measure('kernel.ready', 'kernel.loading', 'worker.ready');
            }
          }
          // One-off previews and exports have their own promises and must not
          // make the live document look stale or ready out of order; their
          // states go to the caller that asked to watch them, or nowhere.
          if (message.requestId) {
            stateSubscribers.current.get(message.requestId)?.(message);
            return;
          }
          if (message.phase === 'rebuilding') {
            const now = performance.now();
            const key = `${message.projectId ?? ''}:${message.version ?? ''}`;
            if (key !== liveRebuildKey) {
              liveRebuildKey = key;
              liveRebuildStartedAt = now;
            }
            setState({
              ...message,
              rebuildElapsedMs: now - liveRebuildStartedAt!
            });
          } else {
            liveRebuildStartedAt = undefined;
            liveRebuildKey = undefined;
            setState(message);
          }
          if (message.phase === 'failed' && message.error) {
            hostRef.current.onError(
              `Geometry rebuild failed: ${message.error}`
            );
          }
          return;
        }
        // Opt-in probes consume their diagnostics independently of geometry.
        if (message.type === 'direct-edit-profile') return;
        if (message.type === 'preview-geometry') {
          const pending = geometryPreviewRequests.current.get(
            message.requestId
          );
          if (!pending) return;
          geometryPreviewRequests.current.delete(message.requestId);
          if (faceDragTraceEnabled()) {
            traceFaceDrag('reply', {
              ms: performance.now() - (pending.postedAt ?? performance.now()),
              detail: {
                ok: message.ok ? 1 : 0,
                ...(message.ok && message.timings ? message.timings : {}),
                ...(pending.sendMs === undefined
                  ? {}
                  : { sendMs: pending.sendMs })
              }
            });
          }
          if (message.ok) {
            const prepared = message.prepared;
            if (prepared) {
              const body =
                message.geometry.bodyRepresentations[prepared.bodyId];
              if (body) preparedBodies.set(body, prepared.data);
            }
            pending.resolve(message.geometry);
          } else
            pending.reject(
              new GeometryWorkerError(message.error, message.refusal)
            );
          return;
        }
        if (message.type === 'export') {
          const pending = exportRequests.current.get(message.requestId);
          if (!pending) {
            return; // Cancelled — the caller's promise is already rejected.
          }
          exportRequests.current.delete(message.requestId);
          stateSubscribers.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message);
          } else {
            // #2463: a refusal keeps the parts it offers to substitute.
            pending.reject(
              Object.assign(new Error(message.error), {
                substitutable: message.substitutable
              })
            );
          }
          return;
        }
        if (message.type === 'mesh-quality') {
          const pending = meshQualityRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          meshQualityRequests.current.delete(message.requestId);
          stateSubscribers.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.report);
          } else {
            // #2860: the export's refusal stays one across the boundary.
            pending.reject(
              Object.assign(
                new Error(message.error),
                message.exportRefusal ? { exportRefusal: true } : {}
              )
            );
          }
          return;
        }
        if (message.type === 'drawing-tessellation') {
          const pending = drawingTessellationRequests.current.get(
            message.requestId
          );
          if (!pending) return;
          drawingTessellationRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.bodies);
          // #2900: a section's miss stays one across the boundary.
          else
            pending.reject(
              Object.assign(
                new Error(message.error),
                message.missed ? { missed: true } : {}
              )
            );
          return;
        }
        if (message.type === 'export-bodies') {
          const pending = exportBodiesRequests.current.get(message.requestId);
          if (!pending) return;
          exportBodiesRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.bodies);
          else pending.reject(new Error(message.error));
          return;
        }
        if (message.type === 'draw-row') {
          const pending = drawRowRequests.current.get(message.requestId);
          if (!pending) return;
          drawRowRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.result);
          else pending.reject(new Error(message.error));
          return;
        }
        if (message.type === 'exact-export-plan') {
          const pending = exactExportPlanRequests.current.get(
            message.requestId
          );
          if (!pending) return;
          exactExportPlanRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.plan);
          else pending.reject(new Error(message.error));
          return;
        }
        if (message.type === 'mass-properties') {
          const pending = massPropertiesRequests.current.get(message.requestId);
          if (!pending) return;
          massPropertiesRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.result);
          else pending.reject(new Error(message.error));
          return;
        }
        if (message.type === 'sheet-metal-fold') {
          const pending = sheetMetalFoldRequests.current.get(message.requestId);
          if (!pending) return;
          sheetMetalFoldRequests.current.delete(message.requestId);
          if (message.ok) pending.resolve(message.preview);
          else pending.reject(new Error(message.error));
          return;
        }
        if (message.type === 'section' || message.type === 'section-boundary') {
          const pending = sectionRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          sectionRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.report);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'surface-analysis') {
          const pending = surfaceAnalysisRequests.current.get(
            message.requestId
          );
          if (!pending) {
            return;
          }
          surfaceAnalysisRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.report);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'assembly-interference') {
          const pending = interferenceRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          interferenceRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.report);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'assembly-interference-sweep') {
          const pending = sweepRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          sweepRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.report);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'solve-sketch') {
          const pending = solveSketchRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          solveSketchRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.outcome);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'sketch-entity-freedom') {
          const pending = entityFreedomRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          entityFreedomRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.freedom);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'sketch-2d-op') {
          const pending = sketchPlanarRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          sketchPlanarRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.result);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'recognize-imported-face') {
          const pending = recognizeImportedFaceRequests.current.get(
            message.requestId
          );
          if (!pending) {
            return;
          }
          recognizeImportedFaceRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.summary);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'read-imported-feature') {
          const pending = readImportedFeatureRequests.current.get(
            message.requestId
          );
          if (!pending) {
            return;
          }
          readImportedFeatureRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.reading);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'sheet-metal-flat-pattern') {
          const pending = flatPatternRequests.current.get(message.requestId);
          if (!pending) {
            return;
          }
          flatPatternRequests.current.delete(message.requestId);
          if (message.ok) {
            pending.resolve(message.pattern);
          } else {
            pending.reject(new Error(message.error));
          }
          return;
        }
        if (message.requestId) {
          const pending = syncRequests.current.get(message.requestId);
          if (pending) {
            syncRequests.current.delete(message.requestId);
            if (message.ok) {
              if (message.transient)
                transientSyncResults.current.add(message.derived);
              validationRebuilds.set(message.derived, message.rebuild);
              pending.resolve(message.derived);
            } else {
              // Keeps the refusal's code: a release refusal routes on it.
              pending.reject(
                new GeometryWorkerError(message.error, message.refusal)
              );
            }
          }
          return;
        }
        const manager = hostRef.current.manager();
        if (!manager) {
          return;
        }
        const result = message;
        // Ignore results for documents we are no longer showing.
        if (
          result.projectId !== manager.document.projectId ||
          result.version !== manager.document.version
        ) {
          return;
        }
        if (!result.ok) {
          lastSyncedKey.current = null;
          readyDocument.current = null;
          readyDerived.current = null;
          trackOutOfMemory(result.error);
          hostRef.current.onError(`Geometry rebuild failed: ${result.error}`);
          return;
        }
        recordEditPhase(result, 'analysis-ready');
        if (faceDragTraceEnabled())
          traceFaceDrag('settled', { detail: { adopted: 0 } });
        const submitted = broadcastDocument.current;
        readyDocument.current =
          !result.transient &&
          submitted?.projectId === result.projectId &&
          submitted.version === result.version
            ? submitted
            : null;
        readyDerived.current = readyDocument.current ? result.derived : null;
        if (
          retainedAnalysis.current &&
          (!readyDerived.current ||
            !hasPendingAnalysis(readyDerived.current.bodyRepresentations))
        )
          retainedAnalysis.current = null;
        hostRef.current.onDerived(result.derived);
      };

      worker.onerror = () => {
        void describeWorkerFailure('Geometry worker crashed.').then(
          ({ message, reloadRequired }) => {
            if (!disposed) failAndMaybeRespawn(worker, message, reloadRequired);
          }
        );
      };
      worker.onmessageerror = () => {
        failAndMaybeRespawn(
          worker,
          'Geometry worker returned an unreadable message.'
        );
      };
    };

    replaceEmptyWorker.current = (worker) => {
      const old = workerRef.current;
      if (old) {
        old.onmessage = old.onerror = old.onmessageerror = null;
        old.terminate();
      }
      spawn(worker);
      lastSyncedKey.current = null;
    };
    spawn();

    // The wedged-worker watchdog. A worker that boots, takes work, and then
    // goes silent — a stalled module fetch, a hung wasm compile, a crashed
    // boot the browser never reports — used to hold the UI at "Starting
    // geometry worker" until a manual reload. Silence longer than the
    // current phase's budget is treated as a crash: terminate, respawn, and
    // re-request the visible document's rebuild.
    const watchdog = setInterval(() => {
      const worker = workerRef.current;
      if (!worker) {
        return;
      }
      const now = Date.now();
      let phase = livePhase;
      let deadline = -Infinity;
      const budget = armedRef.current ? respawnBudget(livePhase) : null;
      if (budget !== null) {
        const floor =
          quietBudgetPhase !== null && now < quietBudgetUntil
            ? RESPAWN_BUDGET_MS[quietBudgetPhase]
            : 0;
        deadline = lastWorkerMessageAt + Math.max(budget, floor);
      }
      // A ready live document says nothing about a tagged job behind it: an
      // export, section or mass query wedged in one WASM call used to hold
      // the queue forever. Explicit jobs run one at a time in post order, so
      // the oldest outstanding one is running in the phase it announced, or
      // waits behind whatever job announced last.
      const request = oldestOutstandingRequest();
      if (request) {
        let requestPhase = request.phase ?? workerPhase;
        // The last job finished; the next one is about to announce itself.
        if (requestPhase === 'ready' || requestPhase === 'failed') {
          requestPhase = 'starting';
        }
        const requestDeadline =
          Math.max(lastWorkerMessageAt, request.postedAt) +
          RESPAWN_BUDGET_MS[requestPhase];
        if (requestDeadline > deadline) {
          deadline = requestDeadline;
          phase = requestPhase;
        }
      }
      if (deadline === -Infinity || now <= deadline) {
        return;
      }
      // A wedged worker stopped unexpectedly; its crash would have raised
      // `error` instead, which `observeWorker` already counts.
      trackWorkerFailure();
      failAndMaybeRespawn(
        worker,
        `The geometry worker stopped responding during "${phase}".`
      );
    }, WATCHDOG_TICK_MS);

    return () => {
      disposed = true;
      replaceEmptyWorker.current = null;
      preparedImport.current?.cancel();
      preparedImport.current = null;
      warmImport.current?.discard();
      warmImport.current = null;
      window.removeEventListener('online', respawnOnline);
      clearInterval(watchdog);
      const closed = workerOutage('Geometry worker closed.');
      rejectOutstanding(closed);
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [pendingRequests, withdrawRestoreDisplay]);

  /**
   * One-off request boilerplate shared by syncOnce, mesh-quality,
   * solve-sketch and recognize-imported-face: mint an id, register the
   * pending promise, arm the watchdog, and post. Returns the id alongside
   * the promise so callers with extra wiring (state subscribers) can name
   * their own request.
   */
  const postRequest = <T>(
    pending: Map<string, PendingRequest<T>>,
    message: Record<string, unknown>
  ): { ok: true; requestId: string; promise: Promise<T> } | { ok: false } => {
    const worker = workerRef.current;
    if (!worker) {
      return { ok: false };
    }
    const requestId = crypto.randomUUID();
    const promise = new Promise<T>((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
    });
    watchRequest(requestId);
    worker.postMessage({ ...message, requestId });
    return { ok: true, requestId, promise };
  };

  /**
   * `posted`'s answer, dropped once `signal` aborts: a queued job is skipped
   * in the worker, a running one finishes and its answer is dropped, so the
   * viewport's own rebuilds stop waiting behind it, and the promise rejects
   * with an `AbortError` saying `message`.
   */
  const dropOnAbort = <T>(
    pending: Map<string, PendingRequest<T>>,
    posted: { requestId: string; promise: Promise<T> },
    signal: AbortSignal | undefined,
    message: string
  ): Promise<T> => {
    if (!signal) return posted.promise;
    const onAbort = () => {
      const entry = pending.get(posted.requestId);
      if (!entry) return;
      pending.delete(posted.requestId);
      armedRef.current = true;
      workerRef.current?.postMessage({
        type: 'cancel',
        requestId: posted.requestId
      });
      entry.reject(abortError(message));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    return posted.promise.finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  };

  /**
   * A section or section-boundary request on the shared section map: skipped
   * once `signal` has aborted, withdrawn with {@link dropOnAbort} after.
   */
  const sectionRequest = (
    document: ProjectDocument,
    message: Record<string, unknown>,
    signal: AbortSignal | undefined,
    cancelled: string
  ): Promise<SectionOutlineReport | SectionBoundaryReport> => {
    if (signal?.aborted) return Promise.reject(abortError(cancelled));
    const posted = postRequest(sectionRequests.current, {
      ...message,
      document: documentForWorker(document)
    });
    return posted.ok
      ? dropOnAbort(sectionRequests.current, posted, signal, cancelled)
      : Promise.reject(new Error('Geometry worker is unavailable.'));
  };

  /** One drawing-tessellation request, cut by `section` when given (D03). */
  const drawingRequest = (
    document: ProjectDocument,
    bodyIds: BodyId[],
    section: DrawingSectionPlane | undefined,
    signal: AbortSignal | undefined
  ): Promise<Record<BodyId, DrawingBodyTessellation | DrawingSectionBody>> => {
    if (signal?.aborted)
      return Promise.reject(abortError('Drawing tessellation cancelled.'));
    const posted = postRequest(drawingTessellationRequests.current, {
      type: 'drawing-tessellation',
      document: documentForWorker(document),
      bodyIds,
      ...(section ? { section } : {})
    });
    if (!posted.ok)
      return Promise.reject(new Error('Geometry worker is unavailable.'));
    // Its only consumer left Draw.
    return dropOnAbort(
      drawingTessellationRequests.current,
      posted,
      signal,
      'Drawing tessellation cancelled.'
    );
  };

  /** Posts one export to the worker (see `exportModel`). */
  const postExport: GeometryWorkerApi['exportModel'] = (
    format,
    document,
    bodyIds,
    options
  ) => {
    const worker = workerRef.current;
    if (!worker) {
      return Promise.reject(new Error('Geometry worker is unavailable.'));
    }
    if (options?.signal?.aborted) {
      return Promise.reject(abortError());
    }
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!exportRequests.current.delete(requestId)) {
          return; // Already settled.
        }
        stateSubscribers.current.delete(requestId);
        // Best effort: the worker drops the job if it has not started; a
        // running wasm build cannot be interrupted, but its result finds
        // no pending request and is discarded.
        armedRef.current = true;
        workerRef.current?.postMessage({ type: 'cancel', requestId });
        reject(abortError());
      };
      exportRequests.current.set(requestId, {
        resolve: (value) => {
          options?.signal?.removeEventListener('abort', onAbort);
          resolve(value);
        },
        reject: (error) => {
          options?.signal?.removeEventListener('abort', onAbort);
          reject(error);
        }
      });
      if (options?.onState) {
        stateSubscribers.current.set(requestId, options.onState);
      }
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      watchRequest(requestId);
      worker.postMessage({
        type: 'export',
        requestId,
        document: documentForWorker(document),
        bodyIds,
        format,
        ...(options?.deflection !== undefined
          ? { deflection: options.deflection }
          : {}),
        ...(options?.angularTolerance !== undefined
          ? { angularTolerance: options.angularTolerance }
          : {}),
        ...(options?.units !== undefined ? { units: options.units } : {}),
        ...(options?.face !== undefined ? { face: options.face } : {}),
        ...(options?.section !== undefined ? { section: options.section } : {}),
        ...(options?.sketchId !== undefined
          ? { sketchId: options.sketchId }
          : {}),
        ...(options?.cncLayout ? { cncLayout: options.cncLayout } : {}),
        ...(options?.transparent !== undefined
          ? { transparent: options.transparent }
          : {}),
        ...(options?.fileName !== undefined
          ? { fileName: options.fileName }
          : {}),
        ...(options?.objMaterials
          ? { objMaterials: options.objMaterials }
          : {}),
        ...(options?.stepProtocol !== undefined
          ? { stepProtocol: options.stepProtocol }
          : {}),
        ...(options?.bodySelection ? { bodySelection: true } : {}),
        ...(options?.allShownBodies ? { allShownBodies: true } : {}),
        ...(options?.rowId !== undefined ? { rowId: options.rowId } : {}),
        ...(options?.activeRowFor ? { activeRowFor: options.activeRowFor } : {})
      });
    });
  };

  return {
    state,
    stall,
    liveSequence: liveSequence.current,
    fontsArrived,
    workerSpawns,
    foregroundWork: foreground.current.work,
    prepareKernel() {
      const worker = workerRef.current;
      if (
        !worker ||
        kernelPreparedFor.current === worker ||
        prefersSavingData()
      )
        return;
      kernelPreparedFor.current = worker;
      worker.postMessage({ type: 'prepare-kernel' });
    },
    withholdRestoreDisplay: withdrawRestoreDisplay,
    isReadyFor(document) {
      // A worker status reports its own progress, not receipt of its result.
      // Until the live projection is accepted, the displayed model may still
      // contain cached or staged geometry even when a ready status arrives.
      const completed = readyDocument.current;
      return Boolean(
        document &&
        completed &&
        readyDerived.current &&
        completed.projectId === document.projectId &&
        completed.version === document.version &&
        state.phase === 'ready' &&
        !state.stale &&
        state.projectId === document.projectId &&
        state.version === document.version
      );
    },
    sync(document, lineageDemand, options) {
      const worker = workerRef.current;
      if (!worker) {
        return;
      }
      if (!document) {
        retainedAnalysis.current = null;
        if (broadcastDocument.current) {
          const closing = broadcastDocument.current;
          worker.postMessage({
            type: 'cancel',
            ...(persistSessionFor(persistSessionRef, closing) &&
            options?.savedOnClose &&
            // Local save points retain the broadcast's geometry and version.
            sameLocalProjectContent(options.savedOnClose, {
              ...closing,
              checkpoints: options.savedOnClose.checkpoints
            })
              ? { saveSessionFor: closing.projectId }
              : {})
          } satisfies GeometryWorkerRequest);
          // Cancel recovery work without retiring a completed geometry witness.
          broadcastDocument.current = null;
          lastSyncedKey.current = null;
          armedRef.current = pendingRequests().some(
            (pending) => pending.size > 0
          );
        }
        return;
      }
      if (lineageDemand !== undefined) {
        lastDemandRef.current = lineageDemand;
      }
      const demand = lastDemandRef.current ?? [];
      const persistSession = options?.persistSession === true;
      // What the worker was told for this project: every change of it is
      // either carried by a broadcast below or sent on its own.
      const told = persistSessionRef.current;
      persistSessionRef.current = {
        projectId: document.projectId,
        persist: persistSession
      };
      if (lastSyncedKey.current !== broadcastSyncKey(document, demand)) {
        retainedAnalysis.current = null;
        broadcastDocument.current = document;
        readyDocument.current = null;
        readyDerived.current = null;
      }
      const posted = postSync(
        worker,
        document,
        lastSyncedKey,
        armedRef,
        liveSequence,
        lastDemandRef.current ?? undefined,
        persistSession,
        options?.progressiveRestore === true
      );
      // The geometry is already live (or on its way): a policy change alone
      // must not rebuild it, so it travels as its own message.
      if (
        !posted &&
        (told?.projectId !== document.projectId ||
          told.persist !== persistSession)
      )
        worker.postMessage({
          type: 'session-policy',
          projectId: document.projectId,
          persistSession
        } satisfies GeometryWorkerRequest);
    },
    syncOnce(document, analysis, lineageDemand, options) {
      const signal = options?.signal;
      if (signal?.aborted)
        return Promise.reject(abortError('Rebuild cancelled.'));
      // One-off rebuilds (previews, preflights, demo seeding, AI proposals)
      // read lineage straight from the result, so they get full lineage by
      // default. Only an explicit demand opts one into the idle skip.
      const posted = postRequest(syncRequests.current, {
        type: 'sync',
        topologyEncoding:
          document.bodyOrder.length >= UTF8_TOPOLOGY_MIN_BODIES
            ? 'utf8-v1'
            : 'json-v2',
        document: documentForRebuild(document),
        ...(analysis ? { analysis } : {}),
        ...(lineageDemand ? { lineageDemand: [...lineageDemand] } : {}),
        ...(options?.prepareBodyId
          ? { prepareBodyId: options.prepareBodyId }
          : {}),
        ...(options?.proposeCarry ? { proposeCarry: true } : {})
      });
      if (!posted.ok)
        return Promise.reject(new Error('Geometry worker unavailable.'));
      // A preview its command closed (Cancel, another tool) no longer holds
      // the worker: without this a large pattern's preview kept building for
      // a minute after its card was gone, and everything queued behind it.
      const onAbort = () => {
        const pending = syncRequests.current.get(posted.requestId);
        if (!pending) return;
        syncRequests.current.delete(posted.requestId);
        armedRef.current = true;
        workerRef.current?.postMessage({
          type: 'cancel',
          requestId: posted.requestId
        });
        pending.reject(abortError('Rebuild cancelled.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      return posted.promise
        .finally(() => signal?.removeEventListener('abort', onAbort))
        .then((derived) => {
          // A checked rebuild is exact (only the live broadcast defers
          // analysis, W01 S3); never hand a caller a provisional result as
          // one.
          if (!isExactDerivedState(derived))
            throw new Error('A checked rebuild left body analysis pending.');
          syncOrigins.current.set(derived, {
            requestId: posted.requestId,
            document,
            lineageDemand,
            analysis: analysis !== undefined
          });
          return derived;
        });
    },
    releaseEditPreview(document) {
      workerRef.current?.postMessage({
        type: 'release-edit-preview',
        requestId: crypto.randomUUID(),
        document: documentForRebuild(document)
      });
    },
    previewGeometry(document, options) {
      if (options?.signal?.aborted)
        return Promise.reject(abortError('Preview cancelled.'));
      const worker = workerRef.current;
      if (!worker)
        return Promise.reject(workerOutage('Geometry worker unavailable.'));
      const requestId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          if (!geometryPreviewRequests.current.delete(requestId)) return;
          workerRef.current?.postMessage({ type: 'cancel', requestId });
          reject(abortError('Preview cancelled.'));
        };
        const settle = () =>
          options?.signal?.removeEventListener('abort', onAbort);
        geometryPreviewRequests.current.set(requestId, {
          resolve: (value) => {
            settle();
            resolve(value);
          },
          reject: (error) => {
            settle();
            reject(error);
          }
        });
        options?.signal?.addEventListener('abort', onAbort, { once: true });
        watchRequest(requestId);
        const postedAt = performance.now();
        worker.postMessage({
          type: 'preview-geometry',
          requestId,
          document: documentForRebuild(document),
          ...(options?.deferTopology ? { deferTopology: true } : {}),
          ...(options?.prepareBodyId
            ? { prepareBodyId: options.prepareBodyId }
            : {}),
          ...(options?.proposeCarry ? { proposeCarry: true } : {}),
          ...(options?.background ? { background: true } : {})
        });
        const entry = geometryPreviewRequests.current.get(requestId);
        if (entry) {
          entry.postedAt = postedAt;
          entry.sendMs = performance.now() - postedAt;
        }
      });
    },
    exportModel(format, document, bodyIds, options) {
      // AS09 slice 4: an export that places the assembly's parts is refused
      // while a loop the solver drives is open (`exportLoopRefusal`), asked
      // from its own lazy chunk so the solver stays out of the entry chunk.
      // It judges the document handed here, the one the worker writes.
      if (
        PLACING_EXPORT_FORMATS.has(format) &&
        (document.assembly?.joints.length ?? 0) > 0
      )
        return import('../lib/assembly/loopExport').then(
          ({ exportLoopRefusal }) => {
            const refusal = exportLoopRefusal(
              document,
              options?.allShownBodies ? [] : bodyIds,
              options?.rowId
            );
            if (refusal) throw new Error(refusal);
            return postExport(format, document, bodyIds, options);
          }
        );
      return postExport(format, document, bodyIds, options);
    },
    meshQuality(document, bodyIds, deflection, options) {
      const posted = postRequest(meshQualityRequests.current, {
        type: 'mesh-quality',
        document: documentForWorker(document),
        bodyIds,
        deflection,
        ...(options?.angularTolerance !== undefined
          ? { angularTolerance: options.angularTolerance }
          : {}),
        ...(options?.units !== undefined ? { units: options.units } : {}),
        ...(options?.allShownBodies ? { allShownBodies: true } : {}),
        ...(options?.rowId !== undefined ? { rowId: options.rowId } : {}),
        ...(options?.activeRowFor
          ? { activeRowFor: options.activeRowFor }
          : {}),
        ...(options?.formats ? { formats: options.formats } : {}),
        ...(options?.perBody ? { perBody: true } : {})
      });
      if (!posted.ok) {
        return Promise.reject(new Error('Geometry worker is unavailable.'));
      }
      if (options?.onState) {
        stateSubscribers.current.set(posted.requestId, options.onState);
      }
      return posted.promise;
    },
    drawingTessellation(document, bodyIds, options) {
      return drawingRequest(document, bodyIds, undefined, options?.signal);
    },
    drawingSection(document, bodyIds, plane, options) {
      return drawingRequest(
        document,
        bodyIds,
        plane,
        options?.signal
      ) as Promise<Record<BodyId, DrawingSectionBody>>;
    },
    exportBodies(document) {
      const posted = postRequest(exportBodiesRequests.current, {
        type: 'export-bodies',
        document: documentForWorker(document)
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    drawRow(document, rowId, request, options) {
      if (options?.signal?.aborted)
        return Promise.reject(abortError('Row build cancelled.'));
      const posted = postRequest(drawRowRequests.current, {
        type: 'draw-row',
        document: documentForWorker(document),
        rowId,
        request,
        ...(options?.background ? { background: true } : {})
      });
      if (!posted.ok)
        return Promise.reject(workerOutage('Geometry worker unavailable.'));
      return dropOnAbort(
        drawRowRequests.current,
        posted,
        options?.signal,
        'Row build cancelled.'
      );
    },
    planExactExport(document, target) {
      const posted = postRequest(exactExportPlanRequests.current, {
        type: 'exact-export-plan',
        document: documentForWorker(document),
        target
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    demandAnalysis(document, bodyIds) {
      const worker = workerRef.current;
      if (!worker || bodyIds.length === 0) return;
      worker.postMessage({
        type: 'analysis-demand',
        projectId: document.projectId,
        version: document.version,
        bodyIds: [...bodyIds]
      } satisfies GeometryWorkerRequest);
    },
    massProperties(document, bodyId, options) {
      if (options?.signal?.aborted) {
        return Promise.reject(abortError('Mass measurement cancelled.'));
      }
      const posted = postRequest(massPropertiesRequests.current, {
        type: 'mass-properties',
        document: documentForWorker(document),
        bodyId
      });
      if (!posted.ok) {
        return Promise.reject(new Error('Geometry worker is unavailable.'));
      }
      return dropOnAbort(
        massPropertiesRequests.current,
        posted,
        options?.signal,
        'Mass measurement cancelled.'
      );
    },
    sheetMetalFoldPreview(document, featureId, fraction) {
      const posted = postRequest(sheetMetalFoldRequests.current, {
        type: 'sheet-metal-fold',
        document: documentForWorker(document),
        featureId,
        fraction
      });
      if (!posted.ok) {
        return Promise.reject(new Error('Geometry worker is unavailable.'));
      }
      return posted.promise;
    },
    sectionOutline(document, plane, bodyIds, options) {
      return sectionRequest(
        document,
        {
          type: 'section',
          plane,
          bodyIds,
          ...(options?.deferBoundaryCheck ? { deferBoundaryCheck: true } : {})
        },
        options?.signal,
        'Section cancelled.'
      ) as Promise<SectionOutlineReport>;
    },
    sectionBoundary(document, token, options) {
      return sectionRequest(
        document,
        { type: 'section-boundary', token },
        options?.signal,
        'Section check cancelled.'
      ) as Promise<SectionBoundaryReport>;
    },
    solveSketch(document, sketchId, options) {
      const signal = options?.signal;
      if (signal?.aborted)
        return Promise.reject(abortError('Sketch solve cancelled.'));
      // Before the post: background work cancels what it queued first, so
      // the worker reaches this solve without solving or building for it.
      const end = options?.background ? null : foreground.current!.begin();
      const posted = postRequest(solveSketchRequests.current, {
        type: 'solve-sketch',
        document: documentForWorker(document),
        sketchId,
        ...(options?.anchor ? { anchor: options.anchor } : {}),
        ...(options?.background ? { background: true } : {})
      });
      if (!posted.ok) {
        end?.();
        return Promise.reject(workerOutage('Geometry worker is unavailable.'));
      }
      const promise = dropOnAbort(
        solveSketchRequests.current,
        posted,
        signal,
        'Sketch solve cancelled.'
      );
      return end ? promise.finally(end) : promise;
    },
    sketchEntityFreedom(document, sketchId, objectIds) {
      const posted = postRequest(entityFreedomRequests.current, {
        type: 'sketch-entity-freedom',
        document: documentForWorker(document),
        sketchId,
        objectIds
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    assemblyInterference(document, operands) {
      const posted = postRequest(interferenceRequests.current, {
        type: 'assembly-interference',
        document: documentForWorker(document),
        operands
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    assemblyInterferenceSweep(document, components, positions, sweep) {
      const posted = postRequest(sweepRequests.current, {
        type: 'assembly-interference-sweep',
        document: documentForWorker(document),
        components,
        positions,
        ...(sweep === undefined ? {} : { sweep })
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    surfaceAnalysis(document, bodyIds, analysis) {
      const posted = postRequest(surfaceAnalysisRequests.current, {
        type: 'surface-analysis',
        document: documentForWorker(document),
        bodyIds,
        analysis
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    recognizeImportedFace(input) {
      const posted = postRequest(recognizeImportedFaceRequests.current, {
        type: 'recognize-imported-face',
        document: documentForWorker(input.document),
        bodyId: input.bodyId,
        faceHash: input.faceHash,
        ...(input.topologyId !== undefined
          ? { topologyId: input.topologyId }
          : {})
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    readImportedFeature(input) {
      const posted = postRequest(readImportedFeatureRequests.current, {
        type: 'read-imported-feature',
        document: documentForWorker(input.document),
        bodyId: input.bodyId,
        faceHash: input.faceHash,
        ...(input.topologyId !== undefined
          ? { topologyId: input.topologyId }
          : {})
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    sheetMetalFlatPattern(document, featureId) {
      const posted = postRequest(flatPatternRequests.current, {
        type: 'sheet-metal-flat-pattern',
        document: documentForWorker(document),
        featureId
      });
      return posted.ok
        ? posted.promise
        : Promise.reject(new Error('Geometry worker is unavailable.'));
    },
    sketchPlanarOperation(document, operation) {
      const worker = workerRef.current;
      if (!worker) {
        return Promise.reject(new Error('Geometry worker is unavailable.'));
      }
      const requestId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        sketchPlanarRequests.current.set(requestId, { resolve, reject });
        watchRequest(requestId);
        worker.postMessage({
          type: 'sketch-2d-op',
          requestId,
          document: documentForWorker(document),
          operation
        });
      });
    },
    invalidate() {
      retainedAnalysis.current = null;
      lastSyncedKey.current = null;
      readyDocument.current = null;
      readyDerived.current = null;
      setState((current) => ({
        ...current,
        phase: 'starting',
        stale: true,
        error: undefined
      }));
    },
    retainReadyGeometry(document) {
      const completed = readyDocument.current;
      if (
        !completed ||
        state.phase !== 'ready' ||
        state.stale ||
        state.projectId !== completed.projectId ||
        state.version !== completed.version ||
        completed.projectId !== document.projectId
      ) {
        return false;
      }
      const contentKey = geometryContentKey(completed);
      if (contentKey !== geometryContentKey(document)) return false;
      // Retarget the live result, not a stored mesh. Invalidation, crashes and
      // a new sync retire this witness; different projects/content still rebuild.
      const live = readyDerived.current;
      if (
        live?.sketchGeometry?.projectId === completed.projectId &&
        live.sketchGeometry.documentVersion === completed.version
      ) {
        const rebound = rebindSketchGeometryForContent(
          document,
          live,
          contentKey
        );
        // Replace the target's container, not the derived object shared with
        // its previous revision. Only this proven live result changes clocks.
        document.derived = attachDerivedState(document, {
          ...document.derived,
          sketchGeometry: rebound.sketchGeometry
        }).derived;
        readyDerived.current = rebound;
      }
      if (
        completed.version !== document.version &&
        live &&
        hasPendingAnalysis(live.bodyRepresentations)
      ) {
        const previous = retainedAnalysis.current;
        retainedAnalysis.current = {
          fromVersion:
            previous?.document === completed
              ? previous.fromVersion
              : completed.version,
          document
        };
        workerRef.current?.postMessage({
          type: 'live-content',
          projectId: document.projectId,
          contentKey,
          version: document.version
        } satisfies GeometryWorkerRequest);
      }
      readyDocument.current = document;
      broadcastDocument.current = document;
      lastSyncedKey.current = broadcastSyncKey(
        document,
        lastDemandRef.current ?? []
      );
      setState((current) => ({ ...current, version: document.version }));
      // The typed record annotates `warnings`: re-key it only onto the same
      // list, never onto a copy that arrived without it (a room echo).
      const retained = readyDerived.current;
      const warnings = document.derived.warnings;
      if (
        retained &&
        retained.warnings.length === warnings.length &&
        retained.warnings.every((warning, index) => warning === warnings[index])
      )
        hostRef.current.onRetained?.(document, retained);
      return true;
    },
    prewarmFirstStepImport,
    prepareFirstStepImport(document, signal) {
      const current = hostRef.current.manager()?.document;
      // Taken whatever follows: a warm worker serves this run once or never.
      const warm = warmImport.current;
      warmImport.current = null;
      if (
        !current ||
        current.projectId !== document.projectId ||
        current.featureOrder.length ||
        current.bodyOrder.length ||
        !document.featureOrder.length ||
        !listFeaturesInOrder(document).every(
          (node) => node.data.featureKind === 'imported-step'
        )
      ) {
        warm?.discard();
        return undefined;
      }
      preparedImport.current?.cancel();
      const prepared = prepareStepWorker(
        warm?.take(document.projectId, signal) ?? createGeometryWorker(),
        document,
        signal
      );
      preparedImport.current = prepared;
      return prepared.promise;
    },
    releasePreparedImport(signal) {
      if (warmImport.current?.signal === signal) {
        warmImport.current.discard();
        warmImport.current = null;
      }
      if (preparedImport.current?.signal !== signal) return;
      preparedImport.current.cancel();
      preparedImport.current = null;
    },
    liveLineageDemand() {
      return lastDemandRef.current ?? [];
    },
    adoptValidatedResult(document, derived) {
      const previous = readyDocument.current;
      if (
        previous?.projectId === document.projectId &&
        previous.featureOrder.length === 0 &&
        previous.bodyOrder.length === 0 &&
        broadcastDocument.current === previous &&
        hostRef.current.manager()?.document === document &&
        !armedRef.current &&
        !pendingRequests().some((requests) => requests.size) &&
        replaceEmptyWorker.current
      ) {
        const prepared = preparedImport.current?.take(document, derived);
        if (prepared) {
          replaceEmptyWorker.current(prepared);
          // The normal commit broadcast still verifies its content key, publishes its
          // projection and applies the project's ordinary session persistence policy.
          return false;
        }
      }
      const origin = syncOrigins.current.get(derived);
      const completed = readyDocument.current;
      if (
        !origin ||
        origin.analysis ||
        transientSyncResults.current.has(derived) ||
        // A carry rewrote a later feature's selection in the commit, and its
        // build state is not the plain build's.
        (derived.edgeHashRepairs?.length ?? 0) > 0 ||
        !workerRef.current ||
        // Still the document on screen: a normalization the commit wrote
        // (a projection write-back) moved it on, and a broadcast reply for
        // `document` would be dropped as stale too.
        hostRef.current.manager()?.document !== document ||
        // The worker must have finished the live document, with no newer
        // broadcast still running: its result would land after this one.
        !completed ||
        !readyDerived.current ||
        broadcastDocument.current !== completed ||
        state.phase !== 'ready' ||
        state.stale ||
        state.projectId !== completed.projectId ||
        state.version !== completed.version ||
        completed.projectId !== document.projectId ||
        origin.document.projectId !== document.projectId
      ) {
        return false;
      }
      const demand = lastDemandRef.current ?? [];
      const contentKey = geometryContentKey(origin.document);
      // The same canonical inputs the worker's own result cache keys by:
      // the broadcast would be answered by this very result.
      if (
        contentKey !== geometryContentKey(document) ||
        lineageDemandCacheKey(origin.document, origin.lineageDemand) !==
          lineageDemandCacheKey(document, demand)
      ) {
        return false;
      }
      // A refinement that overtook this adoption is the same result at full
      // display quality.
      const refined = refinedDisplay.current;
      refinedDisplay.current = null;
      const adopted = rebindSketchGeometryForContent(
        document,
        hasDraftDisplay(derived) &&
          refined?.projectId === document.projectId &&
          refined.contentKey === contentKey
          ? refined.derived
          : derived,
        contentKey
      );
      broadcastDocument.current = document;
      readyDocument.current = document;
      readyDerived.current = adopted;
      retainedAnalysis.current = null;
      lastSyncedKey.current = broadcastSyncKey(document, demand);
      // No broadcast follows: tell the worker what is live, so it refines
      // only a draft of this content and drops an older one.
      workerRef.current.postMessage({
        type: 'live-content',
        requestId: origin.requestId,
        projectId: document.projectId,
        contentKey
      } satisfies GeometryWorkerRequest);
      setState({
        type: 'state',
        phase: 'ready',
        stale: false,
        projectId: document.projectId,
        version: document.version
      });
      recordEditPhase(document, 'analysis-ready', { adopted: 1 });
      hostRef.current.onDerived(adopted);
      if (faceDragTraceEnabled())
        traceFaceDrag('settled', { detail: { adopted: 1 } });
      return true;
    }
  };
}

function hasDraftDisplay(derived: DerivedState): boolean {
  return hasDraftBodies(derived.bodyRepresentations);
}
